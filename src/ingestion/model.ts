// CORE §§1.2, 5, 10–11. The API resolves private bindings. Only the terminal
// worker sees credentials and only the addressed evidence enters a mind call.
import { join } from "node:path";
import type { Api, Model } from "@earendil-works/pi-ai";
import { arr, compile, int, map, num, obj, oneOf, opt, str, union, unknown, type Schema, type Static } from "@earendil-works/pi-schema";
import { tokens, builtinProviders, createCredentialStore, createRphModels, OPENAI_COMPATIBLE_PROVIDER,
  configOption, McpActionRegistry, McpDispatcher, mcpResult } from "rp-harness";
import { acpModelCatalog, AcpPromptSemaphore, AcpSeatDriver, configFingerprint, createAgyAcpConfig,
  ensureAcpIsolatedDirs, OwnerGate, type AcpSeatFault } from "rp-harness/acp";
import { McpError } from "rp-harness/mcp";
import { HostModelResolvedSchema, type HostModelResolved } from "rp-harness/contracts";
import type { Row, Sql } from "postgres";
import { mapParallel } from "pi-multiplex";
import { json } from "../kernel/cow/read";
import { flightLog } from "../kernel/log";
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

const seat=obj({revision:str(),resolved:HostModelResolvedSchema,acpFingerprint:opt(str())});
export const bindings=obj({workspace:str(),excavator:opt(seat),character:seat});
export type Bindings=Static<typeof bindings>;
export class SpendLimit extends IntakeError {
  constructor() { super("schema_invalid","Increase the spend cap to continue."); }
}
const digest=(s:string)=>new Bun.CryptoHasher("sha256").update(s).digest("hex");
const file=(dir:string,name:string)=>Bun.file(join(dir,name)).text();
const encoded=(value:object)=>JSON.stringify(value);

async function provider(info:HostModelResolved,approved?:string) {
  if (info.transport==="acp" || info.acp) {
    const acp=info.acp;
    if (!acp?.rootDir) return IntakeError.invalid("Check the connected app’s profile.");
    // Discovery uses zero token rates for the subscription. Pre-flight must
    // never start the app, create a session or read the CLI's credentials.
    return {acp:{...acp,rootDir:acp.rootDir},approved,effort:info.thinkingLevel ?? info.defaultEffort,
      model:{id:info.modelId,api:"acp",maxTokens:info.maxTokens || 4096,
        cost:info.cost ?? {input:0,output:0,cacheRead:0,cacheWrite:0}}};
  }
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
type AppProvider=Extract<Provider,{acp:object}>;
const prompts=new AcpPromptSemaphore();
const submit="submit_structured_output";
function forbidden():never { throw new McpError(-32601,"method_missing"); }

// An extraction has no conversation tools or resources. The sole operation
// accepts a typed result for this invocation and cannot access other evidence.
class ExtractionResult<T> extends McpActionRegistry {
  readonly validator;
  value?:T;
  constructor(readonly seatId:string,readonly schema:Schema<T>) {
    super({bootstrap:forbidden,guidance:forbidden,resume:forbidden,approvalStatus:forbidden,
      listResources:forbidden,readResource:forbidden});
    this.validator=compile(schema);
  }
  override inputSchema(name:string) { return name===submit ? this.schema as {type:"object"} : undefined; }
  override listTools(cursor?:string) {
    if (cursor!==undefined) throw new McpError(-32602,"invalid_cursor");
    return {tools:[{name:submit,inputSchema:this.inputSchema(submit)!}]};
  }
  override async callTool(...[name,args,call]:Parameters<McpActionRegistry["callTool"]>) {
    call.signal.throwIfAborted();
    if (name!==submit || call.principal!==this.seatId) forbidden();
    if (!this.validator.check(args)) throw new McpError(-32602,"schema_invalid");
    this.value=args;
    return mcpResult({accepted:true});
  }
  read(text:string) {
    if (this.value!==undefined) return this.value;
    let value:unknown;
    try { value=JSON.parse(text); } catch { return undefined; }
    return this.validator.check(value) ? value : undefined;
  }
}

async function selectModel(driver:AcpSeatDriver,{acp,model:{id},effort}:AppProvider) {
  const info=driver.sessionInfo,catalog=acpModelCatalog(info,{connectionId:acp.connectionId});
  const model=catalog.find(m=>m.id===id || Object.values(m.variantModelIds).includes(id));
  const variant=model && Object.entries(model.variantModelIds).find(([level])=>level===effort)?.[1];
  const invalidEffort=()=>IntakeError.invalid("Choose an effort offered by the connected model.");
  if (effort && model && Object.keys(model.variantModelIds).length && !variant) invalidEffort();
  const selector=configOption(info,"model");
  if (variant || !selector || model?.id!==id) await driver.setModel(variant ?? id);
  else {
    try { await driver.setConfigOption(selector.id,id); }
    catch (error) {
      if (!(error instanceof McpError) || error.code!==-32601) throw error;
      await driver.setModel(id);
    }
  }
  if (!effort || variant) return;
  const thought=configOption(driver.sessionInfo,"thought_level");
  if (!thought) {
    if (!model?.supportedThinkingLevels.some(level=>level===effort) && effort!=="off") invalidEffort();
    return;
  }
  const choices=thought.options.map(o=>o.value);
  const value=effort==="off" && choices.includes("none") ? "none" : effort;
  if (thought.currentValue===value) return;
  if (!choices.includes(value)) invalidEffort();
  await driver.setConfigOption(thought.id,value);
}

async function completeApp<T>(p:AppProvider,seat:Role<T>,content:string,signal:AbortSignal,jobId:string):Promise<T> {
  const {connectionId,rootDir,binaryPath,extraArgs,maxConcurrentPrompts}=p.acp;
  if (!p.approved) throw new IntakeError("owner_consent_required","Approve this connected app before importing.");
  await using cleanup=new AsyncDisposableStack();
  cleanup.defer(await prompts.acquire(connectionId,signal,maxConcurrentPrompts));
  const isolatedDirs=await ensureAcpIsolatedDirs(rootDir,connectionId);
  const config=createAgyAcpConfig({isolatedDirs,binaryPath,extraArgs}),gate=new OwnerGate();
  if (configFingerprint(config)!==p.approved)
    throw new IntakeError("owner_consent_required","The connected app’s configuration changed. Check its approval.");
  signal.throwIfAborted();
  gate.enable(config);
  cleanup.defer(()=>gate.revoke(config.name,p.approved));
  const startup=new AbortController(),cancel=()=>startup.abort(signal.reason);
  signal.addEventListener("abort",cancel,{once:true});
  cleanup.defer(()=>signal.removeEventListener("abort",cancel));
  const result=new ExtractionResult(seat.seatId,seat.schema);
  const trace={jobId,seatId:seat.seatId,connectionId,modelId:p.model.id,effort:p.effort};
  let output="",fault:AcpSeatFault|undefined;
  // RPH owns AcpClient, the empty jail, SeatMcp, permission denial and reaping.
  const driver=await AcpSeatDriver.mountSeat({seatId:seat.seatId,config,gate,runDir:isolatedDirs.baseDir,
    signal:startup.signal,dispatcher:new McpDispatcher(result),onFault(event) {
      fault=event;
      flightLog.warn({...trace,area:"seat",event:"ingestion.acp.fault",message:"Extraction interrupted",status:event.code});
    },callbacks:{onUpdate({update},replay) {
      const {content}=update;
      if (!replay && update.sessionUpdate==="agent_message_chunk" && content && typeof content==="object" &&
          "text" in content && typeof content.text==="string") output+=content.text;
    }}});
  cleanup.defer(()=>driver.close());
  await selectModel(driver,p);
  signal.removeEventListener("abort",cancel);
  flightLog.info({...trace,area:"seat",event:"ingestion.acp.ready",message:"Extraction model selected"});
  // CONTRACT §11.4. Allow one schema repair on the same private session.
  let prompt=[seat.systemPrompt,content];
  for (let attempt=0;attempt<2;attempt++) {
    output="";
    const stop=await driver.prompt(prompt.map(text=>({type:"text",text})),signal);
    signal.throwIfAborted();
    if (fault) throw fault;
    if (stop.stopReason!=="end_turn") throw new IntakeError("seat_fault","The connected app stopped before finishing the extraction.");
    const value=result.read(output);
    if (value!==undefined) return value;
    prompt=[encoded({code:"schema_invalid",tool:submit,inputSchema:seat.schema})];
  }
  return IntakeError.invalid("The connected app’s extraction did not match the required schema.");
}

async function role<T>(info:Bindings["character"],schema:Schema<T>,files:Promise<string>[],name:string) {
  const [p,texts]=await Promise.all([provider(info.resolved,info.acpFingerprint),Promise.all(files)]);
  const systemPrompt=texts.join("\n\n");
  const response_format={type:"json_schema",json_schema:{name,schema}};
  const identity=digest(encoded([info.revision,info.resolved.provider,p.model.id,p.model.cost.input,p.model.cost.output,
    p.model.cost.cacheRead,p.model.cost.cacheWrite,systemPrompt,...p.acp ? ["acp",p.effort] : []]));
  return {p,schema,systemPrompt,response_format,identity,seatId:name==="excavate" ? "corpus-excavator" : "character"};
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
type Role<T>=Awaited<ReturnType<typeof role<T>>>;
function price({cost}:Pick<Model<Api>,"cost">,input:number,output:number) {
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
    let output:T,cost=reservation,status:number|undefined;
    try {
      if (p.acp) output=await completeApp(p,seat,content,signal,j.job_id);
      else {
        const {models,model,...options}=p;
        const answer=await models.classify(model,{schema,context:{systemPrompt,messages:[{role:"user",content,timestamp:Date.now()}]}},
          {...options,signal,maxTokens:model.maxTokens,
            onPayload:payload=>native && payload && typeof payload==="object" ? {...payload,response_format}:undefined,
            onResponse:reply=>{ status=reply.status; },
            headers:{...options.headers,"Idempotency-Key":digest(j.job_id+":"+requestId)}});
        output=answer.output;
        if (answer.usage.cost.totalFromProvider || answer.usage.totalTokens) cost=answer.usage.cost.total;
      }
    } catch (error) {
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
      if (error instanceof IntakeError) throw error;
      throw new IntakeError("seat_fault","The connection did not return a valid extraction. Check the model and its settings.");
    }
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
