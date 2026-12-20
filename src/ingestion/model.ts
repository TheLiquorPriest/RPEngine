// CORE §§1.2, 5, 10–11. The API resolves private bindings. Only the terminal
// worker sees credentials and only the addressed evidence enters a mind call.
import { join } from "node:path";
import type { Api, Model } from "@earendil-works/pi-ai";
import { arr, int, map, num, obj, oneOf, opt, str, union, unknown, type Schema, type Static } from "@earendil-works/pi-schema";
import { tokens, builtinProviders, createCredentialStore, createRphModels, OPENAI_COMPATIBLE_PROVIDER } from "rp-harness";
import { HostModelResolvedSchema, type HostModelResolved } from "rp-harness/contracts";
import type { Row, Sql } from "postgres";
import { mapParallel } from "pi-multiplex";
import { json } from "../kernel/cow/read";
import { cognitiveProvenanceSchema, eraAliasSchema } from "../kernel/types";
import { IntakeError, type Chunk, type Evidence, type Extraction, type Mind } from "./stage1/model";

const text=str({pattern:"\\S"});
const key=str({pattern:"^[a-zA-Z0-9_@.:-]{1,128}$"});
const strings=arr(text);
const report={from:text,to:text,message:text,spin:str(),hops:int({minimum:1})};
const excavation:Schema<Extraction>=obj({
  people:opt(arr(obj({name:text,actorId:opt(key),aliases:opt(arr(union([text,eraAliasSchema])))}))),
  places:opt(strings),events:opt(arr(obj({sceneId:text,text,place:opt(text),clockMs:opt(num()),causedBySceneId:opt(text)}))),
  attendanceGraph:opt(arr(obj({sceneId:text,witnesses:strings}))),
  rumorTransmissionGraph:opt(arr(obj({sceneId:text,...report}))),
  witnesses:opt(strings),rumors:opt(arr(obj(report))),
  claims:opt(arr(obj({subject:text,value:text,actorId:opt(key),
    severity:opt(oneOf(["none","soft","hard_contradiction","causal_break","protected_unknown_clash"]))}))),
  openThreads:opt(strings),protectedUnknowns:opt(strings),stats:opt(arr(map(unknown()))),
});
const crystallization:Schema<Mind>=obj({
  actorId:key,tier1:arr(obj({slotId:text,text,kind:oneOf(["scene_read","active_want","acute_fear","unspoken_subtext",
    "material_pressure","active_plan"])}),{minItems:1,maxItems:12}),
  tier2:arr(obj({sceneId:text,subjectiveText:text,worldClockMs:num(),retention:oneOf(["scar","oath","secret"]),
    emotionalCharge:num({minimum:0,maximum:1}),provenance:cognitiveProvenanceSchema}),{maxItems:20}),
  tier3:obj({voiceFingerprint:text,coreConvictions:strings,scarsAndTraumas:strings,instinctiveReflexes:strings,
    originLensIds:strings,standingGraph:map(obj({targetEntityId:text,trust:num({minimum:-1,maximum:1}),affection:num(),leverage:str(),
      summary:str(),updatedAtTurnSeq:int({minimum:0})}))}),
});

const seat=obj({revision:str(),resolved:HostModelResolvedSchema});
export const bindings=obj({workspace:str(),excavator:opt(seat),character:seat});
export type Bindings=Static<typeof bindings>;
export class SpendLimit extends IntakeError {
  constructor() { super("schema_invalid","Increase the spend cap to continue."); }
}
const digest=(s:string)=>new Bun.CryptoHasher("sha256").update(s).digest("hex");
const file=(dir:string,name:string)=>Bun.file(join(dir,name)).text();
const encoded=(value:object)=>JSON.stringify(value);

async function provider(info:HostModelResolved) {
  const target=info.targetProvider ?? info.provider, auth=info.auth;
  if (!info.api || !info.baseUrl || !info.cost || !auth) return IntakeError.invalid("Check this model connection.");
  const credentials=createCredentialStore();
  if (auth.kind==="oauth") {
    await credentials.modify(target,async()=>({type:"oauth",access:auth.accessToken,refresh:auth.refreshToken ?? "",
      expires:auth.expiresAt ?? Number.MAX_SAFE_INTEGER,accountId:auth.accountId,deviceId:auth.deviceId}));
  }
  const models=createRphModels({credentials});
  if (target!==OPENAI_COMPATIBLE_PROVIDER) {
    const p=builtinProviders().find(p=>p.id===target) ?? IntakeError.invalid("Choose a Pi model provider.");
    models.setProvider(p);
  }
  const local=target===OPENAI_COMPATIBLE_PROVIDER && auth.kind==="none";
  const model:Model<Api>={...models.getModel(target,info.modelId),id:info.modelId,provider:target,api:info.api,
    name:info.name ?? info.modelId,baseUrl:info.baseUrl,reasoning:!!info.reasoning,input:["text"],
    cost:info.cost,contextWindow:info.contextWindow || 128000,maxTokens:info.maxTokens || 4096};
  return {models,model,env:auth.kind==="env" ? auth.env:undefined,
    apiKey:auth.kind==="api_key" ? auth.apiKey:local ? "local":undefined,
    headers:{...info.headers,...local && {Authorization:null}}};
}

type Provider=Awaited<ReturnType<typeof provider>>;
async function role<T>(info:Bindings["character"],schema:Schema<T>,files:Promise<string>[],name:string) {
  const [p,texts]=await Promise.all([provider(info.resolved),Promise.all(files)]);
  const systemPrompt=texts.join("\n\n");
  const response_format={type:"json_schema",json_schema:{name,schema}};
  const identity=digest(encoded([info.revision,info.resolved.provider,p.model.id,p.model.cost.input,p.model.cost.output,
    p.model.cost.cacheRead,p.model.cost.cacheWrite,systemPrompt]));
  return {p,schema,systemPrompt,response_format,identity};
}
async function roles(b:Bindings) {
  const load=(name:string)=>file(b.workspace,name);
  const character=await role(b.character,crystallization,
    [load(".agents/character/system-prompt.md"),load(".rules/perceptions.md")],"crystallize");
  const excavator=b.excavator && await role(b.excavator,excavation,[load(".agents/corpus-excavator/system-prompt.md"),
    load(".agents/workshop-architect/system-prompt.md"),load(".skills/studio/rpe-lore-import/SKILL.md")],"excavate");
  return {character,excavator};
}
type Roles=Awaited<ReturnType<typeof roles>>;
type Role<T>={p:Provider;schema:Schema<T>;systemPrompt:string;response_format:object;identity:string};
function price({cost}:Model<Api>,input:number,output:number) {
  return (Math.max(cost.input,cost.cacheRead,cost.cacheWrite)*input+cost.output*output)/1e6;
}

// Let each admitted call reconcile its receipt before surfacing a sibling's
// failure. Cancelling the batch on the first budget refusal would lose replies.
export async function batch<T,U>(items:T[],signal:AbortSignal,run:(item:T,s:AbortSignal)=>Promise<U>) {
  const results=await mapParallel(items,async (item,_,s)=>{
    try { return {value:await run(item,s)}; } catch (error) { return {error}; }
  },{maxConcurrency:4,signal});
  return results.map(r=>{ if ("error" in r) throw r.error; return r.value; });
}

export class ModelExtractor {
  private constructor(readonly sql:Sql,private readonly seats:Roles,private readonly job?:Row) {}
  static async load(sql:Sql,b?:Bindings) {
    if (b) return new ModelExtractor(sql,await roles(b));
  }
  private get identity() { return [this.seats.excavator?.identity,this.seats.character.identity].join("."); }
  static bind(model:ModelExtractor|undefined,j:Row) {
    if (!j.preflight.modelPlan) return;
    if (!model) return IntakeError.invalid("Restore the pre-flight model connection.");
    if (j.preflight.modelPlan!==model.identity) IntakeError.invalid("Resume with the connection and model used at pre-flight.");
    return new ModelExtractor(model.sql,model.seats,j);
  }
  static estimate(model:ModelExtractor|undefined,chunks:number,cast:number,sourceTokens:number,epoch=false) {
    let estimatedCalls=0,estimatedTokens=0,min=0,max=0;
    function add(seat:Role<unknown>,calls:number,source:number) {
      const overhead=Buffer.byteLength(seat.systemPrompt)+Buffer.byteLength(encoded(seat.response_format))+512;
      const input=tokens(overhead)*calls+source;
      const output=calls*seat.p.model.maxTokens;
      estimatedCalls+=calls;
      estimatedTokens+=input+output;
      const rates=seat.p.model.cost;
      min+=(input*rates.input+calls*rates.output)/1e6;
      max+=price(seat.p.model,overhead*calls+Math.ceil(source*4),output);
    }
    if (model) {
      if (!epoch && model.seats.excavator) add(model.seats.excavator,chunks,sourceTokens);
      add(model.seats.character,cast,Math.min(20*cast*512,Math.max(sourceTokens,cast*128)));
    }
    return {estimatedCalls,estimatedTokens:estimatedTokens || sourceTokens,estimatedCostUsdBand:[min,max],
      modelPlan:model?.identity,excavation:!!model && !epoch,crystallization:!!model};
  }

  // A charge owns a request before network I/O. Keep the structured result
  // with it so a paused batch can resume without repeating a completed call.
  private async call<T>(seat:Role<T>,input:object,requestId:string,signal:AbortSignal,relive=false):Promise<T> {
    const j=this.job!,sql=this.sql;
    const {p,schema,systemPrompt,response_format}=seat;
    const native=p.model.api==="openai-completions";
    const content=encoded(native ? input:{...input,response_format});
    const fingerprint=digest(seat.identity+content);
    const bytes=Buffer.byteLength(content)+Buffer.byteLength(systemPrompt)+(native ? Buffer.byteLength(encoded(response_format)):0)+64;
    const reservation=price(p.model,bytes,p.model.maxTokens);
    const cached=await sql.begin(async tx=>{
      const [job]=await tx`SELECT * FROM rpe_v5.rpe_ingestion_job WHERE job_id=${j.job_id}
        AND generation=${j.generation} AND status=${j.status} LIMIT 1 FOR UPDATE`;
      if (!job) IntakeError.stale();
      const [charge]=await tx`SELECT result FROM rpe_v5.rpe_ingestion_charge
        WHERE job_id=${j.job_id} AND request_id=${requestId} LIMIT 1`;
      if (charge) {
        if (charge.result?.fingerprint!==fingerprint || !charge.result.output) IntakeError.stale();
        return charge.result.output as T;
      }
      const debit=await tx`UPDATE rpe_v5.rpe_ingestion_job SET spent_usd=spent_usd+${reservation}::numeric
        WHERE job_id=${j.job_id} AND (spend_cap_usd IS NULL OR spend_cap_usd>=spent_usd+${reservation}::numeric)
        RETURNING job_id`;
      if (!debit.length) throw new SpendLimit();
      await tx`INSERT INTO rpe_v5.rpe_ingestion_charge(job_id,request_id,reserved_usd,result)
        VALUES(${j.job_id},${requestId},${reservation},${json(tx,{fingerprint})})`;
    });
    if (cached) return cached;
    const {models,model,...options}=p;
    let answer,status:number|undefined;
    try {
      answer=await models.classify(model,{schema,context:{systemPrompt,messages:[{role:"user",content,timestamp:Date.now()}]}},
        {...options,signal,maxTokens:model.maxTokens,
          onPayload:payload=>native && payload && typeof payload==="object" ? {...payload,response_format}:undefined,
          onResponse:reply=>{ status=reply.status; },
          headers:{...options.headers,"Idempotency-Key":digest(j.job_id+":"+requestId)}});
    } catch {
      // A rejected HTTP request consumed no completion. Keep an ambiguous
      // debit, and never reuse a relive key when the reply may have been lost.
      if (status && status>=400) {
        await sql.begin(async tx=>{
          await tx`UPDATE rpe_v5.rpe_ingestion_job SET spent_usd=spent_usd-${reservation}::numeric WHERE job_id=${j.job_id}`;
          await tx`DELETE FROM rpe_v5.rpe_ingestion_charge WHERE job_id=${j.job_id} AND request_id=${requestId}`;
        });
      } else if (!relive) {
        await sql`UPDATE rpe_v5.rpe_ingestion_charge SET request_id=${requestId+":failed:"+crypto.randomUUID()}
          WHERE job_id=${j.job_id} AND request_id=${requestId}`;
      }
      signal.throwIfAborted();
      throw new IntakeError("seat_fault","The connection did not return a valid extraction. Check the model and its settings.");
    }
    const {usage,output}=answer;
    const cost=usage.cost.totalFromProvider || usage.totalTokens ? usage.cost.total:reservation;
    await sql.begin(async tx=>{
      await tx`UPDATE rpe_v5.rpe_ingestion_job SET spent_usd=spent_usd-${reservation}::numeric+${cost}::numeric
        WHERE job_id=${j.job_id}`;
      await tx`UPDATE rpe_v5.rpe_ingestion_charge SET reserved_usd=${cost},result=${json(tx,{fingerprint,output})}
        WHERE job_id=${j.job_id} AND request_id=${requestId}`;
    });
    return output;
  }
  excavate(c:Chunk,id:string,signal:AbortSignal) {
    const d=c.converted;
    return this.call(this.seats.excavator!,{kind:c.kind,authority:c.authority,citation:c.citation,
      passage:d.literal ?? d.stats ?? d.card?.description ?? "",actorId:d.actorId,name:d.name,
      witnesses:d.witnesses,sceneId:d.sceneId,clockMs:d.clockMs},id,signal);
  }
  crystallize(actorId:string,evidence:Evidence[],reliveSceneId:string|undefined,id:string,signal:AbortSignal) {
    return this.call(this.seats.character,{actorId,evidence,reliveSceneId},id,signal,!!reliveSceneId);
  }
}
