// CORE §§2.1, 7.1, 11 and API §11. The daemon owns sessions, submissions and
// ApprovalSignal. Passive metadata reads never open a session client.
import { arr, bool, map, obj, oneOf, opt, str, union, unknown, type Static } from "@earendil-works/pi-schema";
import { BACKGROUND_CONTEXT, createPostgresPool, openSessionClient, type HostToolsProvider } from "rp-harness";
import type { HostToolCall, HostToolSpec } from "rp-harness/contracts";
import type { Sql } from "postgres";
import { lockBranch, undoKernelReceipt } from "../../kernel/cow/write";
import { authPrincipalSchema } from "../../kernel/types";
import { SEAT_EPISTEMIC_MATRIX } from "../../pipeline/seats";
import { defineAsyncOp } from "../../supervisor";
import { undoEditorial } from "../routes/editorial-undo";
import { branchKey, conflict, denied, empty, id, invalid, key, label, missing, one, page, seq, shortId, slice, wire,
  type Context, type Route, type Viewer } from "../server/wire";
import { assistantBinding, assistantSeat } from "../acp/live";
import { opsRoute } from "./schema";
import { readScopedFile } from "./files";

const scope = oneOf(["story","general"]);
const context = {worldId:opt(id),branchId:opt(id)};
const pinnedContext = arr(union([label,map(unknown())]));
const base = "/assistant/threads",thread = base+"/:threadId";
const threadScope = {...context,scope:opt(scope),seatId:opt(id),viewerSeatId:opt(id),spoilerScope:opt(str())};
const threadAsk = obj({...threadScope,scope,title:opt(label),pinnedContext:opt(pinnedContext)});
const list = {cursor:page.cursor,limit:page.limit};
async function address(c:Context,q:{worldId?:string;branchId?:string;scope?:string}) {
  if (q.scope==="general") {
    if (q.worldId || q.branchId) invalid();
    return {worldId:"",branchId:""};
  }
  if (!q.worldId) invalid("Choose a world for this story.");
  const branchId = branchKey(q.worldId,q.branchId ?? "main");
  one(await c.sql`select 1 from rpe_v5.rpe_branch where world_id=${q.worldId} and branch_id=${branchId}
    and disposition in ('live','rehearsal') limit 1`);
  return {worldId:q.worldId,branchId};
}
function after(cursor?:string) {
  if (cursor && !/^\d+:[\w-]+$/.test(cursor)) invalid();
  return cursor?.split(":") ?? [String(Number.MAX_SAFE_INTEGER),"~"];
}
function threadInfo(row:Record<string,unknown>) {
  return {...wire(row),sessionId:row.thread_id};
}
function ownedThread({sql,viewer}:Context,q:Static<typeof threadFilter>) {
  const {principalKind,seatId,veilPolicy}=viewer;
  if (q.branchId && !q.worldId) invalid();
  return sql`principal_kind=${principalKind} and spoiler_scope=${veilPolicy}
    and ${seatId ? sql`seat_id=${seatId}` : sql`seat_id is null`}
    ${q.scope ? sql`and scope=${q.scope}` : sql``}
    ${q.worldId ? sql`and world_id=${q.worldId}` : sql``}
    ${q.branchId ? sql`and branch_id=${branchKey(q.worldId!,q.branchId)}` : sql``}`;
}
const threadFilter=obj(threadScope);
function visibleThread(c:Context,rows:Record<string,unknown>[]) {
  // A player cannot distinguish a missing thread from another seat's thread.
  if (!rows.length && c.viewer.principalKind==="seat_player") denied();
  return one(rows);
}
const threads:Route[] = [
  opsRoute("GET",base,obj({...list,...threadScope}),async (c,q)=>{
    const {sql}=c;
    const [at,last] = after(q.cursor),limit = q.limit ?? 50;
    const rows = await sql`select * from rpe_v5.rpe_system_assistant_thread where (updated_at,thread_id)<(${at},${last})
      and ${ownedThread(c,q)}
      order by updated_at desc,thread_id desc limit ${limit+1}`;
    return slice(rows.map(r=>wire({...r,session_id:r.thread_id})),limit,r=>r.updatedAt+":"+r.sessionId,0,"r1");
  }),
  opsRoute("POST",base,threadAsk,async (c,q)=>{
    const location = await address(c,q),catalog = c.owner!.daemon.catalog;
    const {seatId,principalKind,veilPolicy:spoilerScope}=c.viewer;
    const session = await catalog.createSession({kind:"assistant",title:q.title ?? "Assistant",
      scope:{...location,scope:q.scope,principalKind,spoilerScope,...seatId && {seatId}}});
    try {
      return threadInfo(one(await c.sql`insert into rpe_v5.rpe_system_assistant_thread
        (thread_id,scope,world_id,branch_id,title,pinned_context,created_at,updated_at,principal_kind,seat_id,spoiler_scope)
        values(${session.id},${q.scope},${location.worldId},${location.branchId},${session.title},
          ${JSON.stringify(q.pinnedContext ?? [])}::text::jsonb,${session.createdAt},${session.updatedAt},
          ${principalKind},${seatId ?? null},${spoilerScope}) returning *`));
    } catch (error) { await catalog.deleteSession(session.id);throw error; }
  }),
  opsRoute("GET",thread,threadFilter,async (c,q)=>threadInfo(visibleThread(c,await c.sql`
    select * from rpe_v5.rpe_system_assistant_thread where thread_id=${c.params.threadId} and ${ownedThread(c,q)} limit 1`))),
  opsRoute("PATCH",thread,obj({...threadScope,title:opt(label),pinnedContext:opt(pinnedContext)}),async (c,q)=>{
    if (!q.title && !q.pinnedContext) invalid();
    const {threadId} = c.params;
    const row = visibleThread(c,await c.sql`update rpe_v5.rpe_system_assistant_thread set updated_at=${Date.now()},
        title=coalesce(${q.title ?? null},title),
        pinned_context=coalesce(${q.pinnedContext ? JSON.stringify(q.pinnedContext) : null}::text::jsonb,pinned_context)
        where thread_id=${threadId} and ${ownedThread(c,q)} returning *`);
    if (q.title) await c.owner!.daemon.catalog.updateSession(threadId,{title:q.title});
    return threadInfo(row);
  }),
  opsRoute("DELETE",thread,threadFilter,async (c,q)=>{
    const {sql,params:{threadId},owner}=c,owned=ownedThread(c,q);
    visibleThread(c,await sql`select thread_id from rpe_v5.rpe_system_assistant_thread
      where thread_id=${threadId} and ${owned} limit 1`);
    await owner!.daemon.workers.stop(threadId,BACKGROUND_CONTEXT);
    if (!await owner!.daemon.catalog.deleteSession(threadId)) missing();
    await sql`delete from rpe_v5.rpe_system_assistant_thread where thread_id=${threadId} and ${owned}`;
    return {deleted:threadId};
  }),
];

// Used by the daemon's HostTools facet at worker initialization and on every
// invocation. The approved bit belongs to Pi's durable ApprovalSignal.
function policy(spec:HostToolSpec,scope:Record<string,string>) {
  const projected=spec.deferred && spec.name.includes(".");
  const read = projected ? !spec.requiresApproval : ["chronicle_search","chronicle_span","world_graph_query","canon_check","canon_read","macro_eval","file_read"].includes(spec.name);
  if (!projected && !SEAT_EPISTEMIC_MATRIX.Assistant.tools.includes(spec.name)) return;
  if (scope.principalKind==="seat_player" &&
      (scope.scope!=="story" || !scope.seatId || scope.spoilerScope!=="down")) return;
  if (scope.spoilerScope==="down" && scope.scope==="story") {
    if (!["chronicle_search","chronicle_span","world_graph_query","canon_read","macro_eval"].includes(spec.name)) return;
  } else if (scope.scope==="general" || scope.spoilerScope==="general") {
    if (!["file_read","file_write"].includes(spec.name)) return;
  } else if (scope.spoilerScope==="down") {
    // Without a granted POV identity a job cannot query hidden layers.
    if (spec.name!=="file_read") return;
  }
  return {...spec,requiresApproval:spec.requiresApproval || scope.askFirst==="true" || !read};
}
export async function systemToolDefinitions(catalog:NonNullable<Context["owner"]>["daemon"]["catalog"],
  sessionId:string,specs:Awaited<ReturnType<HostToolsProvider["definitions"]>>) {
  const session = await catalog.getSession(sessionId);
  if (!session || session.archived) denied();
  if (session.kind!=="job" && session.kind!=="assistant") return specs;
  return specs.flatMap(spec=>policy(spec,session.scope) ?? []);
}

// Only a persisted Desk or Job session can cross the branch
// session check. Keep the actual Chord caller throughout. A job mutation uses
// the returned takeId when invoking a receipt-producing kernel operation.
export async function systemToolAccess(sql:Sql,catalog:NonNullable<Context["owner"]>["daemon"]["catalog"],
  call:HostToolCall,spec:HostToolSpec) {
  const session = await catalog.getSession(call.sessionId);
  if (!session || session.archived || spec.name!==call.tool) denied();
  if (session.kind!=="assistant" && session.kind!=="job") return;
  const allowed = policy(spec,session.scope);
  if (!allowed || allowed.requiresApproval && !call.approved) denied();
  if (call.tool==="file_write" && (typeof call.args.path!=="string" ||
    !call.args.path.startsWith("drafts/") || call.args.path.split("/").includes(".."))) denied();
  const {worldId,branchId,jobId} = session.scope;
  let viewer:Viewer|undefined;
  if (session.kind==="job") {
    if (call.actorId!=="assistant" || !jobId) denied();
    const [row] = await sql`select ask_first,spoiler_scope from rpe_v5.rpe_system_job where job_id=${jobId}
      and session_id=${call.sessionId} and world_id=${worldId} and branch_id=${branchId} and status in ('starting','active') limit 1`;
    if (!row || row.spoiler_scope!==session.scope.spoilerScope || row.ask_first && !call.approved) denied();
  } else {
    if (call.actorId!=="assistant" && call.actorId!=="lead") denied();
    const [thread]=await sql`select principal_kind,seat_id,spoiler_scope from rpe_v5.rpe_system_assistant_thread
      where thread_id=${call.sessionId}
      and scope=${session.scope.scope} and world_id=${worldId} and branch_id=${branchId}
      and principal_kind=${session.scope.principalKind ?? "owner"} and spoiler_scope=${session.scope.spoilerScope ?? "open"}
      and seat_id is not distinct from ${session.scope.seatId ?? null} limit 1`;
    if (!thread || !["owner","seat_player"].includes(thread.principal_kind) ||
        !["open","down"].includes(thread.spoiler_scope)) denied();
    viewer={authenticated:true,principalKind:thread.principal_kind,seatId:thread.seat_id ?? undefined,
      veilPolicy:thread.spoiler_scope,worldId,branchId:shortId(branchId),
      allowedPostures:thread.principal_kind==="seat_player" ? ["table_player"] : ["play"]};
  }
  if (worldId && !(await sql`select 1 from rpe_v5.rpe_branch where world_id=${worldId} and branch_id=${branchId}
    and disposition in ('live','rehearsal') limit 1`).length) denied();
  return {sessionId:call.sessionId,actorSeat:"assistant",worldId,branchId,viewer,takeId:session.kind==="job" ? jobId : undefined};
}

const start = obj({...context,purpose:str({minLength:1,pattern:"\\S"}),askFirst:bool(),spoilerScope:oneOf(["open","down","story","general"])});
async function submit(c:Context,row:Record<string,any>,action:"start"|"cancel"|"resume"|"retry") {
  const {daemon,providers} = c.owner!;
  const session = await daemon.catalog.getSession(row.session_id);
  if (!session || session.archived || session.kind!=="job" || session.scope.jobId!==row.job_id) denied();
  await using open = new AsyncDisposableStack();
  const parent = await openSessionClient(daemon.hostInstance,session.id,BACKGROUND_CONTEXT,()=>session.scope);
  open.defer(()=>parent.close());
  const [agent] = await c.sql`select config from rpe_v5.rpe_seat_model_override where role='assistant' limit 1`;
  const binding=await assistantBinding(c);
  if (binding && !row.submission_id) {
    if (action==="cancel" || action==="resume") conflict();
    const {text,provenance}=await assistantSeat({...c,w:row.world_id,b:row.branch_id,session:session.id},binding,parent,row.purpose);
    const id="job-"+row.job_id;
    if (!parent.getSnapshot().rooms.some(room=>room.id===id))
      await parent.createChannel({id,archetype:"private",members:["lead","assistant"]});
    const room=await parent.openRoom(id);
    open.defer(()=>room.close());
    await room.postMessage({actorId:"assistant",text,delivery:"passive",to:"lead"});
    return {status:"done",id:null,answer:text,provenance};
  }
  const config = agent?.config;
  const model = config?.modelId ? {provider:config.connectionId,modelId:config.modelId} : providers.model;
  let seat = parent.getSnapshot().actors.find(a=>a.id==="assistant");
  if (!seat && (action==="start" || action==="retry" && !row.submission_id)) {
    const prompt = await readScopedFile(c,{path:".agents/assistant/system-prompt.md",full:true,
        ...row.world_id && {worldId:row.world_id,branchId:row.branch_id.slice(row.world_id.length+1)}});
    if (!prompt.content || prompt.off) invalid("Enable Assistant guidance to start a job.");
    seat = await parent.ensureActor({id:"assistant",name:"Assistant",standing:true,model,systemPrompt:prompt.content});
  }
  if (!seat) conflict();
  const client = await parent.openChild(seat.conversationId);
  open.defer(()=>client.close());
  if (action==="cancel") {
    if (!await client.abort({submissionId:Number(row.submission_id)})) conflict();
    return {status:"cancelled",id:row.submission_id};
  }
  const first = action==="start" || action==="retry" && !row.submission_id;
  if (first && model) await client.configure({model,thinkingLevel:config?.effort});
  const requestId = row.request_id;
  const result = first ? await client.submit({text:row.purpose,requestId,whenBusy:"reject",onAbort:"keep"})
    : await client.continueRun({requestId});
  return {status:"active",id:result.id};
}
async function launch(c:Context,q:Static<typeof start>) {
  const location = await address(c,{...q,scope:q.spoilerScope==="general" ? "general" : "story"});
  const jobId = key(),requestId = key(),catalog = c.owner!.daemon.catalog;
  const session = await catalog.createSession({kind:"job",title:q.purpose.slice(0,128),
    scope:{...location,jobId,spoilerScope:q.spoilerScope,askFirst:String(q.askFirst)}});
  let row;
  try {
    row = one(await c.sql`insert into rpe_v5.rpe_system_job values(${jobId},${session.id},${location.worldId},
      ${location.branchId},${q.purpose},${q.spoilerScope},${q.askFirst},'starting',${requestId},null,${Date.now()},${Date.now()})
      returning *`);
  } catch (e) { await catalog.deleteSession(session.id);throw e; }
  try {
    const result = await submit(c,row,"start");
    const saved=wire(one(await c.sql`update rpe_v5.rpe_system_job set status=${result.status},submission_id=${result.id},updated_at=${Date.now()}
      where job_id=${jobId} returning *`));
    return "answer" in result ? {...saved,answer:result.answer,provenance:result.provenance} : saved;
  } catch (e) {
    await c.sql`update rpe_v5.rpe_system_job set status='failed',updated_at=${Date.now()} where job_id=${jobId}`;
    throw e;
  }
}
async function control(c:Context,action:"cancel"|"retry"|"resume") {
  const {row,request}=await c.sql.begin(async tx=>{
    const row = one(await tx`select * from rpe_v5.rpe_system_job where job_id=${c.params.jobId} limit 1 for update`);
    const [submission] = await tx`select status from rph_submissions where session_id=${row.session_id}
      and id=${row.submission_id ?? null} limit 1`;
    if (row.status==="done" || row.status==="undone" || row.status==="starting" || submission?.status==="done" && row.status!=="cancelled") conflict();
    const busy = submission && ["queued","placed"].includes(submission.status);
    if (action==="cancel" ? !busy : busy || action==="resume" && row.status!=="cancelled" && submission?.status!=="unanswered") conflict();
    const request = row.submission_id ? key() : row.request_id;
    await tx`update rpe_v5.rpe_system_job set status='starting',request_id=${request},updated_at=${Date.now()}
      where job_id=${row.job_id}`;
    return {row,request};
  });
  try {
    const result = await submit(c,{...row,request_id:request},action);
    return wire(one(await c.sql`update rpe_v5.rpe_system_job set status=${result.status},
      submission_id=${result.id},updated_at=${Date.now()} where job_id=${row.job_id}
      and request_id=${request} and status='starting' returning *`));
  } catch (error) {
    await c.sql`update rpe_v5.rpe_system_job set status=${row.status},updated_at=${Date.now()}
      where job_id=${row.job_id} and request_id=${request} and status='starting'`;
    throw error;
  }
}
export const undoJobOp = defineAsyncOp({
  name:"system.undoJob",moduleUrl:import.meta.url,plane:"worker-actor",timeoutMs:120000,maxInputBytes:65536,memoryBudgetMiB:128,
  inputSchema:obj({jobId:id,connectionUrl:str(),expectedHeadSeq:opt(seq),viewer:authPrincipalSchema,workspace:opt(str())}),
  async fn({signal,dispatch},{connectionUrl,jobId,expectedHeadSeq,viewer,workspace}) {
    await using sql = createPostgresPool(connectionUrl,{max:1});
    return await sql.begin(async tx=>{
      const job = one(await tx`select * from rpe_v5.rpe_system_job where job_id=${jobId} limit 1 for update`);
      if (job.status==="undone" || job.status==="starting") conflict();
      if (job.status==="active" && (await tx`select 1 from rph_tasks where session_id=${job.session_id}
        and status<>'terminal' limit 1`).length) conflict();
      const scope = {worldId:job.world_id,branchId:job.branch_id};
      const c:Context={sql,connectionUrl,viewer,workspace,supervisor:{dispatch},params:{jobId},signal,
        w:scope.worldId,b:scope.branchId};
      await lockBranch(tx,scope);
      const header = one(await tx`select head_seq from rpe_v5.rpe_branch where world_id=${scope.worldId}
        and branch_id=${scope.branchId} limit 1`);
      let headSeq = Number(header.head_seq),undone = 0;
      if (expectedHeadSeq!==undefined && expectedHeadSeq!==headSeq) conflict();
      const group = key();
      let guidanceRevision:string|undefined;
      for (;;) {
        signal.throwIfAborted();
        const rows = await tx`select receipt_id,reality_id from rpe_v5.rpe_kernel_receipt
          where world_id=${scope.worldId} and branch_id=${scope.branchId} and superseded_by_receipt_id is null
          and state_seq<=${header.head_seq}
          and (after_slice->>'jobId'=${jobId} or take_id=${jobId})
          order by state_seq desc,beat_index desc,created_at desc,receipt_id desc limit 100 for update`;
        if (!rows.length) break;
        const reversed=new Set<string>();
        for (const row of rows) {
          if (reversed.has(row.receipt_id)) continue;
          const result = await undoKernelReceipt(tx,{...scope,receiptId:row.receipt_id,realityId:row.reality_id,
            expectedHeadSeq:headSeq,actorSeat:"owner",takeId:group,allowRevealEpisodes:true,signal});
          for (const id of result.undoneReceiptIds) reversed.add(id);
          const revision=await undoEditorial(tx,c,row.receipt_id,result.receiptId,group);
          if (revision!=null) guidanceRevision=revision;
          // An inverse within this group is not a new independent downstream edit.
          // Hide it and its child receipts only inside this transaction.
          await tx`update rpe_v5.rpe_kernel_receipt set superseded_by_receipt_id=${row.receipt_id}
            where world_id=${scope.worldId} and branch_id=${scope.branchId} and state_seq=${result.headSeq}
              and superseded_by_receipt_id is null`;
          headSeq = result.headSeq;
          undone++;
        }
      }
      if (!undone) throw new Error("No reversible job receipts");
      await tx`update rpe_v5.rpe_kernel_receipt set superseded_by_receipt_id=null where world_id=${scope.worldId}
        and branch_id=${scope.branchId} and state_seq>${header.head_seq} and state_seq<=${headSeq}`;
      await tx`update rpe_v5.rpe_system_job set status='undone',updated_at=${Date.now()} where job_id=${jobId}`;
      signal.throwIfAborted();
      return {jobId,undone,headSeq,guidanceRevision};
    });
  },
});
export const workRoutes:Route[] = [...threads,
  opsRoute("GET","/jobs",obj({...list,...context}),async ({sql},q)=>{
    const [at,last] = after(q.cursor),limit = q.limit ?? 50;
    if (q.branchId && !q.worldId) invalid();
    const rows = await sql`select j.*,s.status as submission_status from rpe_v5.rpe_system_job j
      left join rph_submissions s on s.session_id=j.session_id and s.id=j.submission_id
      where (j.updated_at,j.job_id)<(${at},${last})
        ${q.worldId ? sql`and j.world_id=${q.worldId}` : sql``}
        ${q.branchId ? sql`and j.branch_id=${branchKey(q.worldId!,q.branchId)}` : sql``}
      order by j.updated_at desc,j.job_id desc limit ${limit+1}`;
    const items = rows.map(r=>wire({...r,status:r.status==="active" ?
      ({done:"done",unanswered:"paused"} as Record<string,string>)[r.submission_status] ?? r.status : r.status}));
    return slice(items,limit,r=>r.updatedAt+":"+r.jobId,0,"r1");
  }),
  opsRoute("POST","/jobs",start,launch),
  ...(["cancel","resume","retry"] as const).map(action=>opsRoute("POST","/jobs/:jobId/"+action,empty,c=>control(c,action))),
  opsRoute("POST","/jobs/:jobId/undo",obj({expectedHeadSeq:opt(seq)}),curryUndo),
];
async function curryUndo(c:Context,q:{expectedHeadSeq?:number}) {
  const jobId = c.params.jobId;
  const {authenticated,principalKind,allowedPostures,veilPolicy,worldId,branchId,seatId}=c.viewer;
  const {guidanceRevision,...result}=await c.supervisor.dispatch(undoJobOp,{...q,jobId,connectionUrl:c.connectionUrl,
    workspace:c.owner?.providers.workspace ?? c.workspace,
    viewer:{authenticated,principalKind,allowedPostures,veilPolicy,worldId,branchId,seatId}},
    {signal:c.signal,actorKey:"job:"+jobId});
  if (guidanceRevision!=null) await c.owner?.providers.invalidateGuidance(guidanceRevision);
  return result;
}
