// API §§1, 9 and CORE §§1.3, 10. The owner alone may open omniscient
// drafts. Provision the same durable CoW sessions as other Shower rehearsals.
import { arr, int, map, obj, oneOf, opt, str, union, unknown } from "@earendil-works/pi-schema";
import { BACKGROUND_CONTEXT, CatalogContract } from "rp-harness";
import { executeBlueprintGuestOp } from "../../blueprints";
import { branch as readBranch } from "../../kernel/cow/read";
import { IngestionJobs, domains, depths, IntakeError, EpochForge, epochConfig, epochOp, epochResponse,
  Publication, rehearsalOp, Review, sourceSchema, spend } from "../../ingestion";
import { ApiFault, branch, branchKey, empty, id, key, page, ref, route, seq, world, type Context, type Route } from "../server/wire";

const jobs=world+"/ingestion/jobs",job=jobs+"/:jobId",epoch=branch+"/epoch";
const intake=(c:Context)=>new IngestionJobs(c.sql,c.signal);
const review=(c:Context)=>new Review(c.w,c.params.jobId);
const forge=(c:Context)=>new EpochForge(ref(c));
const worker=(c:Context)=>({...ref(c),connectionUrl:c.connectionUrl});
const options=(c:Context)=>({actorKey:c.b,signal:c.signal});
const category=oneOf(domains);
const submission=union([
  obj({sources:arr(sourceSchema,{minItems:1}),branchId:opt(id),spendCapUsd:opt(spend)}),
  obj({upload:obj({uploadId:opt(id),part:seq,content:str({minLength:1})})}),
]);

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
    intake(c).create(ref(c),q.sources,q.spendCapUsd),"terminal"),
  route("GET",jobs,"owner",obj({cursor:opt(id),limit:page.limit}),async(c,q)=>intake(c).list(c.w,q.cursor,q.limit)),
  route("GET",job,"owner",empty,async c=>intake(c).status(c.w,c.params.jobId)),
  ...(["start","resume"] as const).map(action=>route("POST",job+"/"+action,"owner",obj({spendCapUsd:opt(spend)}),
    async(c,q)=>intake(c).control(c.w,c.params.jobId,action,q.spendCapUsd),"terminal")),
  ...(["pause","cancel"] as const).map(action=>route("POST",job+"/"+action,"owner",empty,
    async c=>intake(c).control(c.w,c.params.jobId,action),"terminal")),
  route("GET",job+"/trays","owner",obj({reviewDepth:opt(oneOf(depths)),category:opt(category),
    cursor:opt(str({pattern:"^[0-9]{1,19}\\.[0-9]{1,19}$"})),limit:page.limit}),
    async(c,q)=>review(c).trays(c.sql,q)),
  route("POST",job+"/candidates/:candidateId/adjudicate","owner",obj({
    action:oneOf(["accept","edit","reject","keep_as_layer3_testimony"]),editedPayload:opt(map(unknown())),targetActorId:opt(id),
  }),async(c,q)=>review(c).adjudicate(c.sql,c.params.candidateId,q)),
  route("POST",job+"/approve-category","owner",obj({category}),async(c,q)=>review(c).approve(c.sql,q.category)),
  route("POST",job+"/relive-scene","owner",obj({actorId:id,sceneId:id}),
    async(c,q)=>review(c).relive(c.sql,q.actorId,q.sceneId,c.signal),"terminal"),
  route("POST",job+"/rehearse-first-beat","owner",obj({branchId:opt(id)}),async c=>
    rehearsal(c,"First beat",child=>c.supervisor.dispatch(rehearsalOp,{connectionUrl:c.connectionUrl,worldId:c.w,
      parentBranchId:c.b,jobId:c.params.jobId,...child},options(c))),"main"),
  route("POST",job+"/commit","owner",obj({expectedHeadSeq:opt(seq)}),async(c,q)=>
    new Publication(c.w,c.params.jobId).commit(c.sql,c.viewer,
      {execute:(call,opts)=>c.supervisor.dispatch(executeBlueprintGuestOp,call,{...opts,signal:c.signal})},c.signal,q.expectedHeadSeq)),
  route("POST",epoch+"/preflight","owner",epochConfig,async(c,q)=>forge(c).preflight(c.sql,q),"terminal"),
  route("POST",epoch+"/start","owner",epochConfig,async(c,config)=>c.supervisor.dispatch(epochOp,
    {...worker(c),config},options(c)),"blueprint"),
  route("POST",epoch+"/pause","owner",obj({runId:id}),async(c,q)=>forge(c).pause(c.sql,q.runId),"terminal"),
  route("POST",epoch+"/resume","owner",obj({runId:id}),async(c,q)=>c.supervisor.dispatch(epochOp,
    {...worker(c),runId:q.runId},options(c)),"blueprint"),
  route("GET",epoch+"/:runId","owner",empty,async c=>forge(c).status(c.sql,c.params.runId)),
  route("POST",epoch+"/:runId/interrupt","owner",epochResponse,async(c,answer)=>{
    const respond=(fork?:Fork)=>c.supervisor.dispatch(epochOp,{...worker(c),runId:c.params.runId,answer,fork},options(c));
    return answer.action==="zoom_in_rehearse" ? await rehearsal(c,"Epoch",respond):await respond();
  },"blueprint"),
].map(r=>({...r,async run(c:Context,q:unknown) {
  try { return await r.run(c,q); }
  catch (e) {
    if (e instanceof IntakeError) throw new ApiFault(e.code,e.message);
    throw e;
  }
}}));
