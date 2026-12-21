// API §§1, 9 and CORE §§1.3, 10. The owner alone may open omniscient
// drafts. Provision the same durable CoW sessions as other Shower rehearsals.
import { arr, bool, obj, oneOf, opt, str, union, type Static } from "@earendil-works/pi-schema";
import { BACKGROUND_CONTEXT, CatalogContract } from "rp-harness";
import { resolveConnectionModel } from "../acp/models";
import { executeBlueprintGuestOp } from "../../blueprints";
import { branch as readBranch } from "../../kernel/cow/read";
import { IngestionJobs, domains, depths, IntakeError, EpochForge, epochConfig, epochOp, epochResponse,
  decision, ingestionOp, epochPreviewOp, type Bindings, undoIngestionCommit, Publication, rehearsalOp, Review, sourceSchema, spend } from "../../ingestion";
import { ApiFault, branch, branchKey, empty, id, key, page, ref, route, seq, world, type Context, type Route } from "../server/wire";

const jobs=world+"/ingestion/jobs",job=jobs+"/:jobId",epoch=branch+"/epoch";
const intake=(c:Context)=>new IngestionJobs(c.sql,c.signal);
const review=(c:Context)=>new Review(c.w,c.params.jobId);
const forge=(c:Context)=>new EpochForge(ref(c));
const worker=(c:Context)=>({...ref(c),connectionUrl:c.connectionUrl});
const options=(c:Context)=>({actorKey:c.b,signal:c.signal});
const category=oneOf(domains);
const submission=union([
  obj({sources:arr(sourceSchema,{minItems:1}),branchId:opt(id),spendCapUsd:opt(spend),useDeterministicOnly:opt(bool())}),
  obj({upload:obj({uploadId:opt(id),part:seq,content:str({minLength:1})})}),
]);

// Only the owner process resolves the application's revision-fenced secrets.
async function resolveModels(c:Context,epochOnly=false):Promise<Bindings|undefined> {
  const {providers}=c.owner!;
  const rows=await c.sql`SELECT a.role,p.id,p.revision,coalesce(a.config->>'modelId',p.profile->>'modelId') AS model
    FROM rpe_v5.rpe_seat_model_override a JOIN rpe_v5.rpe_connection p ON p.id=a.config->>'connectionId'
    WHERE a.role IN ('character','corpus-excavator','workshop-architect','assistant','default')
      AND a.config->>'enabled' IS DISTINCT FROM 'false' AND p.profile->>'kind'<>'antigravity_acp'
      AND coalesce(a.config->>'modelId',p.profile->>'modelId') IS NOT NULL LIMIT 5`;
  const pick=(...roles:string[])=>roles.map(role=>rows.find(r=>r.role===role)).find(Boolean);
  const shared=pick("workshop-architect","assistant","default");
  const choice=pick("corpus-excavator") ?? shared ?? pick("character");
  const {workspace,model:target}=providers;
  const active=choice ?? (target && (await c.sql`SELECT id,revision,${target.modelId}::text AS model
    FROM rpe_v5.rpe_connection WHERE id=${target.provider} AND profile->>'kind'<>'antigravity_acp' LIMIT 1`)[0]);
  if (!active && target) {
    const resolved=await providers.hostModels.resolve({...target,sessionId:(await readBranch(c.sql,ref(c))).rphSessionId,
      scope:ref(c)},BACKGROUND_CONTEXT);
    if (resolved?.api==="faux") return;
    if (resolved) {
      const character={resolved,revision:target.provider};
      return {workspace,character,excavator:epochOnly ? undefined:character};
    }
  }
  const fallback=active ?? (await c.sql`SELECT id,revision,profile->>'modelId' AS model FROM rpe_v5.rpe_connection
    WHERE profile->>'kind'<>'antigravity_acp' AND profile->>'modelId' IS NOT NULL ORDER BY id LIMIT 1`)[0];
  if (!fallback) return;
  const person=pick("character") ?? shared ?? fallback;
  const bind=async (r:typeof fallback)=>({revision:r.revision,resolved:await resolveConnectionModel(c,r.id,r.model)});
  const character=await bind(person);
  const excavator=epochOnly ? undefined:person.id===fallback.id && person.model===fallback.model ? character:await bind(fallback);
  return {workspace,character,excavator};
}
async function bound(c:Context,jobId:string) {
  const j=await new Review(c.w,jobId).get(c.sql);
  return j.preflight.modelPlan ? resolveModels(c,!!j.preflight.epoch):undefined;
}
async function run(c:Context,request:Static<typeof ingestionOp.inputSchema>["request"]) {
  const models=request.action==="create" ? request.useDeterministicOnly ? undefined:await resolveModels(c):
    await bound(c,request.jobId);
  return c.supervisor.dispatch(ingestionOp,{...worker(c),models,request},options(c));
}
async function preview(c:Context,config:Static<typeof epochConfig>) {
  const models=config.useDeterministicOnly ? undefined:await resolveModels(c,true);
  return c.supervisor.dispatch(epochPreviewOp,{...worker(c),models,config},options(c));
}
async function advanceEpoch(c:Context,input:Omit<Static<typeof epochOp.inputSchema>,keyof ReturnType<typeof worker>>) {
  const r=await c.supervisor.dispatch(epochOp,{...worker(c),...input},options(c));
  return r.status==="running" ? run(c,{action:"settle",jobId:r.runId}):r;
}

type Fork={branchId:string;sessionId:string};
async function rehearsal(c:Context,label:string,run:(child:Fork)=>Promise<unknown>) {
  const parent=await readBranch(c.sql,ref(c));
  const daemon=c.owner!.daemon;
  const branchId=branchKey(c.w,key());
  const catalog=await daemon.hostInstance.get(CatalogContract,{},BACKGROUND_CONTEXT);
  try {
    const {id:sessionId}=await catalog.createSession({parentSessionId:parent.rphSessionId,
      fork:{mode:"cow",disposition:"rehearsal",label}},BACKGROUND_CONTEXT);
    try {
      await daemon.catalog.updateSession(sessionId,{scope:{worldId:c.w,branchId}});
      return await run({branchId,sessionId});
    } catch (error) {
      // A lost reply after commit must not delete a live rehearsal's session.
      const persisted=await readBranch(c.sql,{worldId:c.w,branchId}).catch(e=>{
        if (e.message==="Branch not found") return undefined;
        throw e;
      });
      if (!persisted) await daemon.catalog.deleteSession(sessionId);
      throw error;
    }
  } finally { catalog.release(); }
}

export const ingestionEpochRoutes:Route[]=[
  route("POST",jobs,"owner",submission,async(c,q)=>"upload" in q ?
    intake(c).upload(c.w,q.upload.part,q.upload.content,q.upload.uploadId):
    run(c,{action:"create",sources:q.sources,spendCapUsd:q.spendCapUsd,useDeterministicOnly:q.useDeterministicOnly}),"main"),
  route("GET",jobs,"owner",obj({cursor:opt(id),limit:page.limit}),async(c,q)=>intake(c).list(c.w,q.cursor,q.limit)),
  route("GET",job,"owner",empty,async c=>intake(c).status(c.w,c.params.jobId)),
  ...(["start","resume"] as const).map(action=>route("POST",job+"/"+action,"owner",obj({spendCapUsd:opt(spend)}),
    async(c,q)=>run(c,{action,jobId:c.params.jobId,...q}),"main")),
  ...(["pause","cancel"] as const).map(action=>route("POST",job+"/"+action,"owner",empty,
    async c=>intake(c).control(c.w,c.params.jobId,action),"terminal")),
  route("GET",job+"/trays","owner",obj({reviewDepth:opt(oneOf(depths)),category:opt(category),
    cursor:opt(str({pattern:"^[0-9]{1,19}\\.[0-9]{1,19}$"})),limit:page.limit}),
    async(c,q)=>review(c).trays(c.sql,q)),
  route("POST",job+"/candidates/:candidateId/adjudicate","owner",decision,
    async(c,q)=>run(c,{action:"adjudicate",jobId:c.params.jobId,candidateId:c.params.candidateId,decision:q}),"main"),
  route("POST",job+"/approve-category","owner",obj({category}),async(c,q)=>review(c).approve(c.sql,q.category)),
  route("POST",job+"/relive-scene","owner",obj({actorId:id,sceneId:id,requestId:opt(id)}),
    async(c,q)=>run(c,{action:"relive",jobId:c.params.jobId,...q}),"main"),
  route("POST",job+"/rehearse-first-beat","owner",obj({branchId:opt(id)}),async c=>
    rehearsal(c,"First beat",child=>c.supervisor.dispatch(rehearsalOp,{connectionUrl:c.connectionUrl,worldId:c.w,
      parentBranchId:c.b,jobId:c.params.jobId,...child},options(c))),"main"),
  route("POST",job+"/commit","owner",obj({expectedHeadSeq:opt(seq)}),async(c,q)=>
    new Publication(c.w,c.params.jobId).commit(c.sql,c.viewer,
      {execute:(call,opts)=>c.supervisor.dispatch(executeBlueprintGuestOp,call,{...opts,signal:c.signal})},c.signal,q.expectedHeadSeq)),
  route("POST",job+"/undo","owner",obj({expectedHeadSeq:opt(seq)}),async(c,q)=>
    undoIngestionCommit(c.sql,c.w,c.params.jobId,c.viewer,c.signal,q.expectedHeadSeq)),
  route("POST",epoch+"/preflight","owner",epochConfig,async(c,q)=>preview(c,q),"main"),
  route("POST",epoch+"/start","owner",epochConfig,async(c,config)=>{
    const {baseSeq,estimatedCalls,estimatedTokens,estimatedCostUsdBand,modelPlan,excavation,crystallization}=await preview(c,config);
    return advanceEpoch(c,{config:{...config,expectedHeadSeq:baseSeq},
      estimate:{estimatedCalls,estimatedTokens,estimatedCostUsdBand,modelPlan,excavation,crystallization}});
  },"blueprint"),
  route("POST",epoch+"/pause","owner",obj({runId:id}),async(c,q)=>forge(c).pause(c.sql,q.runId),"terminal"),
  route("POST",epoch+"/resume","owner",obj({runId:id,spendCapUsd:opt(spend)}),async(c,q)=>advanceEpoch(c,q),"blueprint"),
  route("POST",epoch+"/:epochRunId/cancel","owner",empty,async c=>forge(c).pause(c.sql,c.params.epochRunId,"cancelled"),"terminal"),
  route("GET",epoch+"/:runId","owner",empty,async c=>forge(c).status(c.sql,c.params.runId)),
  route("POST",epoch+"/:runId/interrupt","owner",epochResponse,async(c,answer)=>{
    const respond=(fork?:Fork)=>advanceEpoch(c,{runId:c.params.runId,answer,fork});
    return answer.action==="zoom_in_rehearse" ? await rehearsal(c,"Epoch",respond):await respond();
  },"blueprint"),
].map(r=>({...r,async run(c:Context,q:unknown) {
  try { return await r.run(c,q); }
  catch (e) {
    if (e instanceof IntakeError) throw new ApiFault(e.code,e.message);
    throw e;
  }
}}));
