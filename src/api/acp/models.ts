// API §11.8, CONTRACT §§4,11, CORE §16.2. Pi owns model traits, auth, streaming and
// refusal classification. Public listings and refusal receipts never serialize transport options.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Api, Model } from "@earendil-works/pi-ai";
import type { HostModelResolved } from "rp-harness/contracts";
import { configFingerprint, discoverAcpModels, ensureAcpIsolatedDirs, type AcpModelDescriptor } from "rp-harness/acp";
import { builtinProviders, classifyProviderFailure, createCredentialStore, createRphModels,
  getSupportedThinkingLevels, personalizeOpenRouterCatalog, resolveModelInfo } from "rp-harness";
import { ApiFault, bytes, conflict, denied, invalid, key, missing, one, wire, type Context } from "../server/wire";
import { acpConfig, connection, type Connection, type Profile } from "./connections";
import { consent, consentRequired, credentials, hasConsent, readSecrets } from "./store";

export async function instruction(c:Context,name:"connection"|"format"|"persona"|"lowball"|"capabilities") {
  const body=await readFile(join(c.owner!.providers.workspace,"probes",name+".md"),{encoding:"utf8",signal:c.signal});
  return body.replace(/^---\r?\n[\s\S]*?\n---\r?\n/,"").trim() || invalid();
}
type CatalogModel=Model<Api>;
type Item=Record<string,unknown>;
function object(x:unknown):Item {
  return typeof x==="object" && x!==null && !Array.isArray(x) ? x as Item : {};
}
function number(x:unknown) {return typeof x==="number" && Number.isFinite(x) && x>=0 ? x : undefined;}
function rates(input:unknown) {
  return Object.fromEntries(Object.entries(object(input)).filter(([k,v])=>
    ["input","output","cacheRead","cacheWrite"].includes(k) && number(v)!=null));
}

async function port(c:Context,p:Profile|Connection,apiKey?:string) {
  const store="id" in p ? credentials(c,p.id,p.provider,p.revision) : createCredentialStore();
  if (apiKey) await store.modify(p.provider,async()=>({type:"api_key",key:apiKey}));
  const models=createRphModels({credentials:store});
  if (p.kind!=="openai_compatible") {
    const provider=builtinProviders().find(r=>r.id===p.provider) ?? invalid();
    models.setProvider(provider);
  } else if (!await store.read(p.provider)) {
    // Pi's OpenAI client requires a nonempty constructor key. Explicitly
    // remove its default Authorization header for a keyless local connection.
    const local=models.getProvider(p.provider)!;
    models.setProvider({...local,auth:{apiKey:{...local.auth.apiKey!,
      async resolve() {return {auth:{apiKey:"local",headers:{Authorization:null}},source:"none"};}
    }}});
  }
  return models;
}
async function remote(c:Context,p:Profile,models:Awaited<ReturnType<typeof port>>) {
  const auth=await models.getAuth(p.provider,{signal:c.signal});
  const url=p.baseUrl ?? auth?.auth.baseUrl ?? models.getProvider(p.provider)?.baseUrl;
  if (!url || !auth && !p.baseUrl) return;
  const headers=new Headers({accept:"application/json"});
  const anthropic=p.provider==="anthropic";
  if (auth?.auth.apiKey && auth.source!=="none") {
    if (anthropic) headers.set("x-api-key",auth.auth.apiKey);
    else headers.set("Authorization","Bearer "+auth.auth.apiKey);
  }
  if (anthropic) headers.set("anthropic-version","2023-06-01");
  const base=url.replace(/\/+$/,"");
  const path=anthropic && !base.endsWith("/v1") ? "/v1/models" : "/models";
  const response=await fetch(base+path,{headers,redirect:"error",signal:c.signal});
  const reader=response.body?.getReader();
  if (!reader || !response.ok) {await reader?.cancel();throw new Error("Catalog unavailable");}
  const parts:Uint8Array[]=[];
  let size=0;
  try {
    for (;;) {
      const part=await reader.read();
      if (part.done) break;
      if ((size+=part.value.length)>bytes) throw new Error("Catalog too large");
      parts.push(part.value);
    }
  } finally { await reader.cancel(); }
  const data=object(await new Response(Buffer.concat(parts)).json()).data;
  if (!Array.isArray(data)) throw new Error("Invalid catalog");
  return data.map(object).filter(item=>typeof item.id==="string" && item.id.length>0 && item.id.length<=512 &&
    ![item.id,item.name].some(x=>typeof x==="string" && auth?.auth.apiKey && auth.source!=="none" && x.includes(auth.auth.apiKey!)));
}

function merge(p:Profile,modelId:string,pi?:CatalogModel,live?:Item,fallbackBaseUrl?:string,fallbackApi?:Api) {
  const caps=object(live?.limits);
  const modalities=live?.input ?? object(live?.architecture).input_modalities;
  const saved=p.limits?.[modelId];
  const inputs=Array.isArray(modalities) ? modalities : pi?.input;
  const thinkingLevelMap=Object.fromEntries(Object.entries(object(live?.thinkingLevelMap))
    .filter(([,v])=>v===null || typeof v==="string"));
  const images=inputs?.includes("image") || caps.supportsImages===true || live?.supportsImages===true ||
    (!inputs && caps.supportsImages==null && live?.supportsImages==null && saved?.supportsImages===true);
  const own=p.prices?.[modelId] ?? (p.modelId && p.modelId!==modelId ? undefined : p.pricing);
  const price={...pi?.cost,...rates(live?.cost ?? live?.pricing),...own};
  const contextWindow=number(live?.contextWindow ?? live?.context_length ?? caps.contextWindow) ?? pi?.contextWindow ?? saved?.contextWindow;
  const maxTokens=number(live?.maxOutputTokens ?? live?.maxTokens ?? caps.maxOutputTokens ?? caps.maxTokens) ?? pi?.maxTokens ?? saved?.maxTokens;
  const model:CatalogModel={
    ...pi,id:modelId,name:typeof live?.name==="string" ? live.name.slice(0,512) : pi?.name ?? modelId,
    provider:p.provider,api:p.api ?? (p.kind==="openai_compatible" ? "openai-completions" :
      pi?.api ?? fallbackApi ?? (p.provider==="anthropic" ? "anthropic-messages" : "openai-completions")),
    baseUrl:p.baseUrl ?? pi?.baseUrl ?? fallbackBaseUrl ?? invalid(),contextWindow:contextWindow ?? 0,maxTokens:maxTokens ?? 0,
    input:images ? ["text","image"] : ["text"],
    thinkingLevelMap:{...pi?.thinkingLevelMap,...thinkingLevelMap},
    reasoning:typeof live?.reasoning==="boolean" ? live.reasoning : pi?.reasoning ?? false,
    cost:{...price,input:price.input ?? 0,output:price.output ?? 0,cacheRead:price.cacheRead ?? 0,cacheWrite:price.cacheWrite ?? 0},
  };
  const efforts=getSupportedThinkingLevels(model);
  const limits={contextWindow,maxOutputTokens:maxTokens,supportsImages:images,
    supportsAudio:inputs?.includes("audio") || caps.supportsAudio===true || live?.supportsAudio===true,
    supportsVideo:inputs?.includes("video") || caps.supportsVideo===true || live?.supportsVideo===true};
  const summary={id:modelId,modelId,name:model.name,provider:p.provider,efforts,limits,cost:price,pricing:price,
    source:own || !pi && !live ? "override" : live ? "provider":"catalog"};
  return {model,summary};
}
type CatalogPage={limit?:number;cursor?:string};
function modelPage<T extends {modelId:string}>(ids:Iterable<string>,page:CatalogPage,liveUnavailable:boolean,summary:(id:string)=>T) {
  const models:T[]=[];
  let size=1024,nextCursor:string|null=null,found=!page.cursor;
  for (const id of ids) {
    if (!found) {found=page.cursor===id;continue;}
    const row=summary(id);
    size+=Buffer.byteLength(JSON.stringify(row))+1;
    if (size>bytes || page.limit && models.length>=page.limit) {
      nextCursor=models.at(-1)?.modelId ?? invalid();
      break;
    }
    models.push(row);
  }
  if (!found) invalid("Refresh the model list.");
  return {models,liveUnavailable,nextCursor};
}
async function acpModels(c:Context,p:Connection,live:boolean,page:CatalogPage) {
  const dataDir=c.owner?.dataDir ?? c.dataDir ?? denied(),config=acpConfig(p,dataDir);
  using approval=await consent(dataDir,"acp-local-app",config);
  const catalog=new Map<string,AcpModelDescriptor>();
  let unavailable=false;
  if (live) {
    try {
      await ensureAcpIsolatedDirs(dataDir,p.id);
      const discovered=await discoverAcpModels({connectionId:p.id,rootDir:dataDir,gate:approval.gate,
        binaryPath:p.binaryPath,provider:p.provider,signal:c.signal});
      for (const d of discovered) catalog.set(d.id,d);
    } catch {
      c.signal.throwIfAborted();
      if (!approval.gate.enabled(config)) consentRequired();
      unavailable=true;
    }
    if ((await connection(c,p.id)).revision!==p.revision) conflict();
  }
  if (!catalog.size) {
    return modelPage(p.modelId ? [p.modelId] : [],page,unavailable,modelId=>{
      const saved=p.limits?.[modelId];
      return {id:modelId,modelId,name:modelId,provider:p.provider,efforts:p.effort ? [p.effort] : [],
        limits:{contextWindow:saved?.contextWindow,maxOutputTokens:saved?.maxTokens,
          supportsImages:saved?.supportsImages ?? false,supportsAudio:false,supportsVideo:false},
        cost:{},pricing:{},source:"override"};
    });
  }
  return modelPage(catalog.keys(),page,unavailable,modelId=>{
    const d=catalog.get(modelId)!;
    return {id:d.id,modelId:d.id,name:d.name,provider:p.provider,efforts:d.supportedThinkingLevels,
      limits:{contextWindow:d.contextWindow,maxOutputTokens:d.maxTokens,supportsImages:d.input.includes("image"),
        supportsAudio:false,supportsVideo:false},cost:d.cost,pricing:d.cost,source:"provider"};
  });
}
export async function enumerate(c:Context,p:Profile|Connection,live:boolean,apiKey?:string,page:CatalogPage={}) {
  if (p.kind==="antigravity_acp") {
    if (!("id" in p)) invalid("Save the connected app before discovering its models.");
    return acpModels(c,p,live,page);
  }
  const models=await port(c,p,apiKey);
  const provider=models.getProvider(p.provider)!;
  const builtins=models.getModels(p.provider);
  const fallbackBaseUrl=provider.baseUrl ?? builtins[0]?.baseUrl;
  const fallbackApi=builtins[0]?.api;
  const catalog=new Map(builtins.map(m=>[m.id,m]));
  const reported=new Map<string,Item>();
  let unavailable=false;
  if (live) {
    try {
      if (p.provider==="openrouter") {
        models.setProvider({...provider,baseUrl:p.baseUrl ?? provider.baseUrl,async refreshModels(ctx){
          const source=Array.from(catalog.values());
          const entries=await personalizeOpenRouterCatalog(source,ctx);
          if (entries===source) return;
          await ctx.publish({update:()=>{
            for (const m of entries) if ("contextWindow" in m && "maxTokens" in m)
              reported.set(m.id,{contextWindow:m.contextWindow,maxTokens:m.maxTokens,cost:m.cost});
          }});
        }});
      }
      if (models.getProvider(p.provider)?.refreshModels) {
        const result=await models.refresh({providers:[p.provider],signal:c.signal,allowNetwork:true,force:true});
        unavailable=result.errors.size>0;
        for (const model of models.getModels(p.provider)) catalog.set(model.id,model);
      } else if (p.baseUrl || (p.provider==="openai" || p.provider==="anthropic") && p.kind==="api_key") {
        for (const row of await remote(c,p,models) ?? []) reported.set(String(row.id),row);
      }
    } catch { c.signal.throwIfAborted();unavailable=true; }
  }
  const ids=new Set([...catalog.keys(),...reported.keys()]);
  if (p.baseUrl || fallbackBaseUrl) {
    if (p.modelId) ids.add(p.modelId);
    for (const id of Object.keys(p.limits ?? {})) ids.add(id);
    for (const id of Object.keys(p.prices ?? {})) ids.add(id);
  }
  return modelPage(ids,page,unavailable,id=>merge(p,id,catalog.get(id),reported.get(id),fallbackBaseUrl,fallbackApi).summary);
}
async function resolved(c:Context,p:Connection,modelId:string) {
  const models=await port(c,p);
  const pi=models.getModel(p.provider,modelId);
  const configured=p.modelId===modelId || [p.limits,p.prices].some(entries=>
    entries && Object.hasOwn(entries,modelId) && entries[modelId]);
  const provider=models.getProvider(p.provider);
  // Only borrow transport defaults for a catalog miss, never another model’s traits.
  const sample=pi ? undefined : models.getModels(p.provider)[0];
  const fallbackBaseUrl=provider?.baseUrl ?? sample?.baseUrl;
  const fallbackApi=sample?.api;
  if (!pi && p.kind!=="openai_compatible" && !p.baseUrl && !(configured && fallbackBaseUrl)) missing();
  const {model}=merge(p,modelId,pi,undefined,fallbackBaseUrl,fallbackApi);
  const entry=p.kind==="bedrock" || p.kind==="api_key"
    ? await credentials(c,p.id,p.provider,p.revision).read(p.provider) : undefined;
  const env=entry?.type==="api_key" ? entry.env : undefined;
  const options={signal:c.signal,env};
  const resolved=await models.resolveModelAuth(p.provider,options).catch(()=>undefined);
  const auth=resolved?.kind==="none" && env ? {kind:"env" as const,env} : resolved;
  if (!auth) invalid("Sign in or supply a valid provider key.");
  return {models,model,auth,env};
}
// HostModelsContract only. Never use this projection as a route response.
export async function resolveConnectionModel(c:Context,connectionId:string,modelId:string):Promise<HostModelResolved> {
  const p=await connection(c,connectionId);
  if (p.kind==="antigravity_acp") {
    const dataDir=c.owner?.dataDir ?? c.dataDir ?? denied();
    if (!await hasConsent(dataDir,"acp-local-app",configFingerprint(acpConfig(p,dataDir)))) consentRequired();
    const next=p.fallbackConnectionId && await connection(c,p.fallbackConnectionId);
    const limits=p.limits?.[modelId];
    return {provider:p.id,modelId,targetProvider:p.provider,connectionName:p.label,api:"acp",transport:"acp",
      acp:{connectionId:p.id,rootDir:dataDir,binaryPath:p.binaryPath,maxConcurrentPrompts:p.maxConcurrentAcpPrompts ?? 2},
      ...limits && {contextWindow:limits.contextWindow,maxTokens:limits.maxTokens,supportsImages:limits.supportsImages},
      ...next && next.modelId && {fallback:{provider:next.id,modelId:next.modelId}}};
  }
  const {model,auth}=await resolved(c,p,modelId);
  const next=p.fallbackConnectionId && await connection(c,p.fallbackConnectionId);
  return {...resolveModelInfo(model),provider:p.id,targetProvider:p.provider,connectionName:p.label,baseUrl:model.baseUrl,auth,
    ...next && next.modelId && {fallback:{provider:next.id,modelId:next.modelId}}};
}
export async function preserveRefusal(c:Context,p:Connection,modelId:string,payload:unknown,reason:"policy_refusal"|"rate_limited"="policy_refusal") {
  const secret=(await readSecrets(c))?.connections?.[p.id]?.credential;
  const values=secret ? Object.values(secret.type==="api_key" ? {...secret.env,key:secret.key} :
    {access:secret.access,refresh:secret.refresh,deviceId:secret.deviceId}) : [];
  const body=JSON.stringify(payload,(name,value)=>{
    if (/(?:token|password|secret|authorization|cookie|headers|api[_-]?key|^key$|^auth$|^env$|^acp$|^access$|^refresh$|credential|deviceId)/i.test(name)) return;
    if (typeof value!=="string") return value;
    let safe=value.replace(/\b(?:Bearer|Basic)\s+\S+|\bsk-[\w-]+|\beyJ[\w-]+\.[\w.-]+/gi,"[redacted]")
      .replace(/((?:api[_-]?key|token|password|secret)\s*[:=]\s*)[^\s&,]+/gi,"$1[redacted]");
    for (const token of values) if (typeof token==="string" && token) safe=safe.replaceAll(token,"[redacted]");
    return safe;
  });
  const requestId=key();
  await c.sql`insert into rpe_v5.rpe_connection_refusal(request_id,connection_id,model_id,reason,preserved_request,created_at)
    values (${requestId},${p.id},${modelId},${reason},${body}::text::jsonb,${Date.now()})`;
  return requestId;
}
export async function refused(c:Context) {
  if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(c.params.reqId)) missing();
  return wire(one(await c.sql`select * from rpe_v5.rpe_connection_refusal where request_id=${c.params.reqId} limit 1`));
}
export function formatResult(modelId:string,text:string) {
  const streamingTags=/^\s*<reply>\s*\S[\s\S]*<\/reply>\s*$/.test(text);
  return {connected:true,modelId,streamingTags,replyFormat:streamingTags ? "streaming_tags" : "two_step"};
}
export async function testProvider(c:Context,p:Connection,format:boolean,modelId=p.modelId ?? invalid("Choose a model.")) {
  const {model,models,env}=await resolved(c,p,modelId);
  const prompt=await instruction(c,format ? "format":"connection");
  const context={messages:[{role:"user" as const,content:prompt,timestamp:Date.now()}]};
  let payload:unknown=context;
  try {
    const stream=models.streamSimple(model,context,{env,signal:c.signal,onPayload:value=>{payload=value;}});
    let output="";
    for await (const event of stream) if (event.type==="text_delta") output+=event.delta;
    const result=await stream.result();
    if (result.stopReason!=="stop") throw result;
    if (!output.trim()) throw new Error("No text returned");
    return format ? formatResult(modelId,output) : {modelId,connected:true};
  } catch(e) {
    c.signal.throwIfAborted();
    const reason=classifyProviderFailure(e);
    if (reason==="policy_refusal" || reason==="rate_limited") {
      const preservedRequestId=await preserveRefusal(c,p,modelId,payload,reason);
      throw new ApiFault("provider_policy_refusal","The provider declined this call.",
        {reason,preservedRequestId,fallbackAvailable:!!p.fallbackConnectionId});
    }
    throw new ApiFault("seat_fault","The provider didn’t finish the test. Check the connection.",{code:reason,retryable:true});
  }
}
