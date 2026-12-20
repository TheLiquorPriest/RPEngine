// CORE §§1.3, 11 and API §10. The server chooses provider addresses and
// credentials. Research records its source. Equal speech requests share a CAS blob.
import { join } from "node:path";
import { compile, int, obj, oneOf, opt, str, type Static } from "@earendil-works/pi-schema";
import { configFingerprint, createPostgresPool, OwnerGate } from "rp-harness";
import { storeMediaAsset } from "../../kernel/media";
import { BoundedLru, defineAsyncOp } from "../../supervisor";
import { ApiFault, branch, id, invalid, label, one, type Context, type Route } from "../server/wire";
import { requireSystemConsent } from "./rules";
import { opsRoute } from "./schema";

const config = obj({connectionId:id,url:str(),modelId:opt(label),voice:opt(label)});
const validate = compile(config);
type Config = Static<typeof config>;
const search = obj({query:label,connectionId:opt(id),limit:opt(int({minimum:1,maximum:200}))});
const speech = obj({text:str({minLength:1}),voice:opt(label),connectionId:opt(id)});
export function webSearchConnection(provider:Config) {
  return {...provider,name:provider.connectionId,transport:"http" as const};
}
async function connection(c:Context,kind:"webSearch"|"tts",connectionId?:string) {
  if (c.params.worldId) one(await c.sql`select 1 from rpe_v5.rpe_branch where world_id=${c.w} and branch_id=${c.b} limit 1`);
  const file = Bun.file(join(c.owner!.dataDir,"config.json"));
  const result = validate.validate((await file.exists()) && (await file.json())[kind]);
  if (!result.ok || connectionId && result.value.connectionId!==connectionId)
    invalid("Configure this provider on the server first.");
  return result.value;
}
async function read(response:Response,budget:number) {
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new ApiFault("provider_policy_refusal","The provider declined the request.");
  }
  const chunks:Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body) {
    if ((size+=chunk.length)>budget) invalid("The provider returned too much data.");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
export const mediaProviderOp = defineAsyncOp({
  name:"system.mediaProvider",plane:"worker-terminal",moduleUrl:import.meta.url,memoryBudgetMiB:192,
  timeoutMs:120000,maxInputBytes:256*1024,
  inputSchema:obj({config,kind:oneOf(["webSearch","tts"]),dataDir:str(),connectionUrl:str(),
    text:str(),voice:opt(label),limit:opt(int({minimum:1,maximum:200}))}),
  async fn({signal},q) {
    const web = q.kind==="webSearch",provider = q.config;
    const endpoint = new URL(provider.url);
    if (endpoint.username || endpoint.password || endpoint.protocol!=="https:" &&
      !(endpoint.protocol==="http:" && ["127.0.0.1","localhost","[::1]"].includes(endpoint.hostname))) invalid();
    const gate = new OwnerGate(),target = webSearchConnection(provider);
    const fingerprint = configFingerprint(target);
    await using sql = createPostgresPool(q.connectionUrl,{max:1});
    if (web) {
      await requireSystemConsent(sql,"web-search",fingerprint);
      gate.enable(target);
    }
    const secrets = Bun.file(join(q.dataDir,"secrets.json"));
    const token = await secrets.exists() && (await secrets.json())[provider.connectionId];
    const limit = q.limit ?? 10;
    const response = await fetch(endpoint,{method:"POST",redirect:"error",
      signal:web ? AbortSignal.any([signal,gate.require(target)]) : signal,
      headers:{"content-type":"application/json",...typeof token==="string" && {authorization:"Bearer "+token}},
      body:JSON.stringify(web ? {query:q.text,limit} : {input:q.text,voice:q.voice ?? provider.voice,model:provider.modelId})});
    if (web) {
      const data = JSON.parse((await read(response,1024*1024)).toString());
      await requireSystemConsent(sql,"web-search",fingerprint);
      const results = data.results ?? data.items ?? data.web?.results;
      if (!Array.isArray(results)) invalid("The search provider returned no results list.");
      const provenance = {connectionId:provider.connectionId,query:q.text,retrievedAt:Date.now(),fingerprint};
      const items = [];
      for (const r of results) {
        if (!r || typeof r.url!=="string" || !URL.canParse(r.url) || !/^https?:$/.test(new URL(r.url).protocol)) continue;
        items.push({url:r.url,title:String(r.title ?? r.url),snippet:String(r.snippet ?? r.description ?? "")});
        if (items.length===limit) break;
      }
      return {kind:"webSearch" as const,items,provenance};
    }
    const mimeType = response.headers.get("content-type")?.split(";")[0].trim();
    if (!mimeType || !/^audio\/[-a-z0-9+.]+$/.test(mimeType)) {
      await response.body?.cancel();
      invalid("The provider did not return audio.");
    }
    return {kind:"tts" as const,mimeType,bytes:new Uint8Array(await read(response,32*1024*1024))};
  },
});
async function research(c:Context,q:Static<typeof search>) {
  const config = await connection(c,"webSearch",q.connectionId);
  return await c.supervisor.dispatch(mediaProviderOp,{config,kind:"webSearch",text:q.query,limit:q.limit,
    connectionUrl:c.connectionUrl,dataDir:c.owner!.dataDir},{signal:c.signal});
}
const generating = new BoundedLru<string,Promise<{mediaSha256:string;mimeType:string;cached:boolean}>>({
  maxBytes:262144,maxEntries:128,sizeOf:(_,key)=>key.length*2+256,
});
async function synthesize(c:Context,q:Static<typeof speech>) {
  const config = await connection(c,"tts",q.connectionId),{dataDir,kernel} = c.owner!;
  const voice = q.voice ?? config.voice;
  const hash = configFingerprint({config,voice,text:q.text});
  const taskKey=dataDir+"/"+hash;
  const pending=generating.get(taskKey);
  const work=pending ?? (async()=>{
    const tx=c.sql;
    const [row] = await tx`select media_sha256,mime_type from rpe_v5.rpe_system_audio
      join rpe_v5.rpe_media_asset using(media_sha256) where request_hash=${hash} limit 1`;
    if (row && await Bun.file(join(dataDir,"media",row.media_sha256)).exists())
      return {cached:true,mediaSha256:row.media_sha256,mimeType:row.mime_type};
    const speech = await c.supervisor.dispatch(mediaProviderOp,{config,kind:"tts",text:q.text,voice,
      connectionUrl:c.connectionUrl,dataDir},{signal:c.signal});
    if (speech.kind!=="tts") invalid();
    const asset = await storeMediaAsset(tx,{dataDir,supervisor:kernel,bytes:speech.bytes,mimeType:speech.mimeType,signal:c.signal});
    await tx`insert into rpe_v5.rpe_system_audio values(${hash},${asset.mediaSha256},${Date.now()})
      on conflict(request_hash) do update set media_sha256=excluded.media_sha256,created_at=excluded.created_at`;
    return {...asset,cached:false};
  })();
  if (!pending) generating.set(taskKey,work);
  const result=await work.finally(()=>{if (generating.get(taskKey)===work) generating.delete(taskKey);});
  return new Response(Bun.file(join(dataDir,"media",result.mediaSha256)),{headers:{
    "content-type":result.mimeType,"x-media-sha256":result.mediaSha256,"x-cache":pending || result.cached ? "hit" : "miss",
    etag:'"'+result.mediaSha256+'"',"cache-control":"private, no-store",
  }});
}
export const mediaRoutes:Route[] = [
  opsRoute("POST","/connections/web/search",search,research),
  opsRoute("POST",branch+"/media/web-search",search,research),
  opsRoute("POST","/connections/tts/synthesize",speech,synthesize),
  opsRoute("POST",branch+"/media/tts",speech,synthesize),
];
