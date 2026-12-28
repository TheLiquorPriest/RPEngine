// API §§12.2,13.2, CORE §§7,12,15. Match the whole proposed action, grant and cut on a retry.
// Blueprint owner_confirm compares args_preview byte-for-byte. Keep its display fields separate.
import { advance, lockBranch } from "../../kernel/cow/write";
import type { TransactionSql } from "postgres";
import { receipt as record } from "../../wiki/search/scope";
import { scope as wikiScope } from "../server/template";
import { asCharacter } from "../actions/projection";
import { dispatchVerb, invoke, bindPov, changes, selectEntities } from "../server/blueprint";
import { isDeepStrictEqual } from "node:util";
import { compile } from "@earendil-works/pi-schema";
import { conflict, denied, head, key, missing, one, ref, shortId, type Context, type Head } from "../server/wire";
import { checkPolicy, grantViewer, inverse, presentation, plain, verbWords, type Args, type Change, type Presentation, type Scope } from "../actions/actions";

// The player-facing preview intentionally strips component values. Repeat only
// that approved dry run at the pinned cut, with the same actor selection. This
// diff goes only into the owner review, never into the player's MCP response.
export async function actorDiff(c:Context,actorSeat:string,proposal:{
  blueprintId:string;verb:string;args:Record<string,unknown>;expectedHeadSeq:number;realityId:string;
  actingAsOfficeId?:string;
},spec:Parameters<typeof bindPov>[0]) {
  const actor=c.viewer.seatId ?? denied();
  const {cut,n}=await head(c,proposal);
  if (n!==proposal.expectedHeadSeq) conflict();
  const args=bindPov(spec,proposal.args,actor,proposal.actingAsOfficeId);
  const entityIds=await selectEntities(c,cut,args,actor);
  const result=await dispatchVerb(c,{
    ...proposal,...ref(c),actorSeat,entityIds,args,audience:"pov_actor",
    dryRun:true,approved:false,pauseOnFault:true,
  });
  if (!result.ok) conflict();
  return changes(result.beforeAfterDiff);
}

export async function park(scope:Scope,action:string,match:Record<string,unknown>,preview:Presentation) {
  const { context:c,principal,client }=scope;
  const identity={ ...match,actorSeat:principal };
  return c.sql.begin(async tx=>{
    await tx`select pg_advisory_xact_lock(hashtext(${JSON.stringify([c.w,c.b,principal,action])}))`;
    const [grant]=await tx`select 1 from rpe_v5.rpe_mcp_grant where grant_id=${principal} and revoked_at is null
      and world_id=${c.w} and branch_id=${c.b} and write_policy='confirm_writes' limit 1 for share`;
    if (!grant) denied();
    const [found]=await tx`select request_id,status,coalesce(presentation->'result',args_preview->'result') as result from rpe_v5.rpe_pending_external_request
      where world_id=${c.w} and branch_id=${c.b} and source_protocol='mcp' and action_name=${action}
      and args_preview->>'actorSeat'=${principal} and args_preview-'beforeAfterDiff'-'wordedPreview'-'counts'-'collisionNotes'-'result'=${tx.json(identity as never)}
      order by created_at desc limit 1 for update`;
    if (found) return found;
    return one(await tx`insert into rpe_v5.rpe_pending_external_request
      (request_id,world_id,branch_id,source_protocol,source_label,action_name,args_preview,created_at)
      values (${key()},${c.w},${c.b},'mcp',${client!},${action},
        ${tx.json({...identity,...preview} as never)},${Date.now()}) returning request_id,status`);
  });
}

type RequestRow = {
  world_id:string; branch_id:string; request_id:string; action_name:string; source_protocol:string;
  args_preview:Presentation & {actorSeat:string;headSeq:number;realityId:string;args:Args;binding?:Args;
    asActorId?:string;actingCharacterId?:string;actingAsOfficeId?:string;entityIds?:string[];expectedHeadSeq?:number;seed?:string;clockMs?:number;semver?:string;approvalPolicy?:string;result?:Args};
  presentation?:Partial<Presentation> & {client?:string;principal?:string;asActorId?:string;actingCharacterId?:string;actingAsOfficeId?:string;expectedHeadSeq?:number;approvalPolicy?:string;headSeq?:number;result?:Args;undo?:Args};
};

type RequestKey=Pick<RequestRow,"request_id"|"world_id"|"branch_id"|"action_name">;

function bind(c:Context,row:RequestKey):Context {
  return {...c,w:row.world_id,b:row.branch_id,params:{worldId:row.world_id,branchId:shortId(row.branch_id)}};
}

export function undoPath(c:Context,id:unknown,n:number,r:string) {
  return id ? inverse(c,"/receipts/"+encodeURIComponent(String(id))+"/undo","POST",{expectedHeadSeq:n,realityId:r}) : undefined;
}

export function transaction(c:Context,tx:TransactionSql):Context {
  // postgres.js exposes nested begin as a savepoint on the leased connection.
  return {...c,sql:tx as unknown as Context["sql"]};
}

export function withWriteGrant<T>(s:Scope,run:(ctx:Context)=>Promise<T>):Promise<T> {
  const {context:c}=s;
  return c.sql.begin(async tx=>{
    await lockBranch(tx,ref(c));
    const [grant]=await tx`select seat_role from rpe_v5.rpe_mcp_grant where grant_id=${s.principal}
      and revoked_at is null and write_policy='allow_writes' and world_id=${c.w} and branch_id=${c.b} for share`;
    if (!grant || grant.seat_role!==s.role) denied();
    return run(transaction(c,tx));
  }) as Promise<T>;
}

// Preserve a single Undo handle for routes with several editorial receipts.
// The receipt stores the inverse privately, never the approved client's token.
export async function applyPlan(c:Context,name:string,plan:Change,h:Head) {
  c.signal.throwIfAborted();
  const result=await plan.apply();
  if (result.ok===false || result.dryRun || result.pending) conflict();
  const wordedSummary=plain(String(result.wordedSummary || result.wordedStep || plan.wordedPreview));
  const realityId=h.r;
  let headSeq=Number(result.headSeq ?? result.stateSeq ?? (await head(c,{})).n);
  let receiptId=result.receiptId;
  let undo=plan.undo?.(result,headSeq);
  const editorial=name.startsWith("wiki.") && name!=="wiki.batch_triage_articles" && name!=="wiki.update_settings" || name.startsWith("cast_mind.") &&
    name!=="cast_mind.merge_duplicate_actor";
  if (!name.startsWith("turns.") && !name.startsWith("blueprints.upgrade_") && (editorial || !receiptId)) {
    const tx=c.sql as unknown as TransactionSql;
    if (headSeq===h.n) headSeq=(await advance(tx,{...ref(c),expectedHeadSeq:h.n,realityId,actorSeat:"owner"})).seq;
    const at={seq:headSeq,now:Date.now(),take:key(),clock:h.clock,sovereignty:h.cut.sovereigntyProfile};
    const [child]=name.startsWith("cast_mind.") ? await tx`select before_slice,after_slice from rpe_v5.rpe_kernel_receipt
      where world_id=${c.w} and branch_id=${c.b} and state_seq>${h.n} and state_seq<=${headSeq}
      and op_kind='entity.upsert' order by state_seq limit 1`:[];
    receiptId=await record(tx,wikiScope(c,h),at,"mcp.change",
      {name,startSeq:h.n+1,...name.startsWith("guidance.") && {undo},revisions:child?.before_slice.revisions},
      {name,wordedSummary,revisions:child?.after_slice.revisions},child?.after_slice.revisions?.map((r:{entity:{entityId:string}})=>r.entity.entityId));
    await tx`update rpe_v5.rpe_kernel_receipt set worded_summary=${wordedSummary} where receipt_id=${String(receiptId)}`;
    if (editorial && name!=="wiki.propose_canon" || name==="guidance.upsert_supplement" && Buffer.byteLength(JSON.stringify(undo))>32768) undo=undefined;
  }
  if (name.startsWith("guidance.") && typeof result.content==="string" && Buffer.byteLength(result.content)>32768)
    delete result.content;
  return {...result,receiptId,headSeq,realityId:result.realityId ?? realityId,wordedSummary,undo:undo ?? undoPath(c,receiptId,headSeq,realityId)};
}

function unchanged(review:Partial<Presentation>,next:Presentation,binding?:Args,prior?:Args) {
  const cut=(p:Partial<Presentation>,binding?:Args)=>JSON.parse(JSON.stringify({
    binding,wordedPreview:p.wordedPreview && plain(p.wordedPreview),
    before:Array.isArray(p.beforeAfterDiff) ? p.beforeAfterDiff.map(({field,entityId,componentId,before,beforeDigest})=>
      ({field,entityId,componentId,before,beforeDigest})) : p.beforeAfterDiff,
  }));
  if (!isDeepStrictEqual(cut(review,prior),cut(next,binding))) conflict();
}

async function applyRequest(s:Scope,row:RequestRow,native:boolean) {
  const a=row.args_preview;
  const member=a.actingCharacterId ?? row.presentation?.actingCharacterId;
  if (member || s.role && ["Principal Character","Understudy","Ensemble"].includes(s.role)) s=await asCharacter(s,member);
  const {context:c}=s;
  const h=await head(c,{realityId:a.realityId});
  const pin=a.expectedHeadSeq ?? row.presentation?.expectedHeadSeq ?? a.args.expectedHeadSeq;
  if (h.n<a.headSeq || h.r!==a.realityId || pin!=null && pin!==h.n) conflict();
  if (row.action_name.startsWith("bp.")) {
    const {active,verbs,invokeVerb}=await import("../actions/blueprints");
    const target=verbs(s,await active(c)).find(t=>"bp."+t.name===row.action_name) ?? conflict();
    const {m,v}=target;
    const policy=m.verbApprovalPolicies[v.name] ?? v.approvalPolicy;
    if (m.semver!==a.semver || policy!==(native?"owner_confirm":a.approvalPolicy)) conflict();
    const delegated=a.asActorId ?? row.presentation?.asActorId;
    const office=a.actingAsOfficeId ?? row.presentation?.actingAsOfficeId;
    const cut={expectedHeadSeq:h.n,realityId:h.r,asActorId:delegated,actingAsOfficeId:office},ask={...cut,blueprintId:m.blueprintId,verb:v.name,args:a.args};
    const reviewed=native ? row.presentation : a;
    const dry=await invoke(c,{...ask,dryRun:true},{seat:s.principal,role:s.role,expectedPolicy:policy});
    if (!dry.ok) conflict();
    if (reviewed?.wordedPreview) {
      const fields=c.viewer.principalKind==="seat_player" ? await actorDiff(c,s.role==="Ensemble" ? "player:"+c.viewer.seatId : s.principal,ask,v) :
        dry.beforeAfterDiff;
      unchanged(reviewed,presentation({wordedPreview:verbWords(v.title,dry.wordedPreview,a.args,dry.output),
        beforeAfterDiff:fields.length?fields:[{field:v.title,before:null,after:a.args}]}));
    } else if (h.n!==a.headSeq) conflict();
    if (native) {
      // The SDK matches this exact argument image and request under the
      // same lock. A failed posting also rolls back the consent transition.
      await c.sql`update rpe_v5.rpe_pending_external_request set status='approved',
        args_preview=jsonb_set(args_preview,'{headSeq}',to_jsonb(${h.n}::bigint)) where request_id=${row.request_id}`;
      if (delegated || member || s.role==="Ensemble") {
        const applied=await invoke(c,{...ask,approvalRequestId:row.request_id},{ownerConfirmed:true,seat:s.principal,role:s.role,expectedPolicy:policy});
        if (!applied.ok || !applied.receiptId || applied.dryRun) conflict();
        return {...applied,undo:undoPath(c,applied.receiptId,applied.headSeq,h.r)};
      }
      const result=await dispatchVerb(c,{...ref(c),...ask,approvalRequestId:row.request_id,audience:v.audience,
        actorSeat:a.actorSeat,entityIds:a.entityIds,clockMs:a.clockMs,...a.seed!=null && {seed:BigInt(a.seed)},pauseOnFault:true});
      if (!result.ok || result.dryRun || !result.receiptId) conflict();
      return {...result,wordedSummary:verbWords(v.title,result.wordedPreview,a.args,result.output),realityId:h.r,
        undo:undoPath(c,result.receiptId,result.headSeq,h.r)};
    }
    const result=await invokeVerb(s,target,a.args,cut,true);
    if (!result.ok || result.dryRun || !result.receiptId) conflict();
    return result;
  }
  const {routes}=await import("../server/operations");
  const {writes}=await import("../actions/registry");
  const action=writes(s,routes).find(d=>d.name===row.action_name) ?? denied();
  if (!compile(action.schema).check(a.args)) conflict();
  const plan=await action.prepare(c,a.args,h);
  unchanged(a,presentation(plan),plan.binding,a.binding);
  return applyPlan(c,row.action_name,plan,h);
}

async function resolveLocked(c:Context,tx:TransactionSql,request:RequestKey,approve:boolean,batch=false,pin?:number):Promise<Args> {
  const {request_id:requestId}=request;
  const status=approve?"approved":"denied";
  const [row]=await tx<(RequestRow & {status:string;head_seq:string;disposition:string})[]>`
    select p.request_id,p.action_name,p.status,p.args_preview,b.head_seq,b.disposition,p.source_protocol,p.presentation,p.world_id,p.branch_id
    from rpe_v5.rpe_pending_external_request p join rpe_v5.rpe_branch b using(world_id,branch_id)
    where p.request_id=${requestId} and p.world_id=${c.w} and p.branch_id=${c.b} for update of p`;
  if (!row) missing();
  if (request.action_name!==row.action_name) conflict();
  const a=row.args_preview;
  if (!batch && row.status===status) return {requestId,status,...row.presentation?.result ?? a.result,undo:row.presentation?.undo};
  if (row.status!=="pending" || pin!=null && pin!==Number(row.head_seq)) conflict();
  let saved:Args|undefined,guidanceRevision:unknown;
  if (approve && row.source_protocol==="acp") {
    if (Number(row.head_seq)!==row.presentation?.headSeq || !["live","rehearsal"].includes(row.disposition)) conflict();
  } else if (approve) {
    const native=row.source_protocol==="blueprint_verb";
    const principal=row.presentation?.principal ?? a.actorSeat;
    const grantId=/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(principal) ? principal : null;
    const [g]=await tx`select grant_id,world_id,branch_id,seat_role,seat_id,write_policy,label,revoked_at
      from rpe_v5.rpe_mcp_grant where grant_id=${grantId} and world_id=${c.w} and branch_id=${c.b} for share`;
    let s:Scope={context:c,principal};
    if (native && !g && /^(?:character|ensemble|understudy|player):/.test(principal)) {
      const seatId=principal.slice(principal.indexOf(":")+1);
      const role=row.presentation?.actingCharacterId ? "Ensemble" : principal.startsWith("understudy:") ? "Understudy" : "Principal Character";
      s={...s,role,context:{...c,viewer:{...c.viewer,seatId,veilPolicy:"down"}}};
    }
    if (g || !native || row.presentation?.client) {
      if (!g || g.revoked_at!=null || !(g.write_policy==="confirm_writes" || g.write_policy==="allow_writes") ||
        row.disposition!=="live") denied();
      const viewer=grantViewer({world_id:g.world_id,branch_id:g.branch_id,seat_id:g.seat_id,seat_role:g.seat_role});
      s={context:{...c,viewer},principal:g.grant_id,role:g.seat_role,writePolicy:g.write_policy,client:g.label};
      checkPolicy(s,a.args,row.action_name);
    }
    const applied:Args=await applyRequest(s,row,native).catch(error=>{
      if (error?.code==="not_found" || error?.code==="schema_invalid") conflict();
      throw error;
    });
    const {receiptId,headSeq,realityId,wordedSummary,proposalId,turnSeq,takeId,opId,pinId,undo}=applied;
    guidanceRevision=applied.guidanceRevision;
    saved={result:{receiptId,headSeq,realityId,wordedSummary,proposalId,turnSeq,takeId,opId,pinId},undo};
  }
  await tx`update rpe_v5.rpe_pending_external_request set status=${status},resolved_at=${Date.now()}
    ${saved ? tx`,presentation=coalesce(presentation,'{}'::jsonb)||${tx.json(saved as never)}` : tx``}
    where request_id=${requestId}`;
  return {requestId,status,...(saved?.result as Args),undo:saved?.undo,guidanceRevision};
}

async function resolveOne(c:Context,row:RequestKey,approve:boolean,batch=false,pin?:number) {
  const ctx=bind(c,row);
  return c.sql.begin(async tx=>{
    // Live controls run on the owner with its pool, without taking the
    // story lock or holding the actor worker needed to process the turn.
    const live=row.action_name.startsWith("turns.");
    if (approve && !live) await lockBranch(tx,ref(ctx));
    return resolveLocked(live?ctx:transaction(ctx,tx),tx,row,approve,batch,pin);
  });
}

export async function resolveRequest(c:Context,approve:boolean,pin?:number):Promise<Args> {
  const row=one(await c.sql<RequestKey[]>`select request_id,world_id,branch_id,action_name from rpe_v5.rpe_pending_external_request
    where request_id=${c.params.requestId}`);
  const result=await resolveOne(c,row,approve,false,pin);
  if (approve) {
    c.owner?.notifyBranch?.(row.branch_id);
    if (row.action_name.startsWith("blueprints.")) c.owner?.mcp?.changed(row.branch_id);
    if (result.guidanceRevision!=null) await c.owner?.providers.invalidateGuidance(String(result.guidanceRevision));
  }
  return result;
}

function batchConflict(c:Context,requestId:string,error:unknown) {
  c.signal.throwIfAborted();
  const message=error instanceof Error && "code" in error && ["seat_forbidden","head_seq_conflict","effort_locked",
    "player_agency_violation","schema_invalid","not_found"].includes(String(error.code)) ? plain(error.message) :
    "This change could not be applied. Review the request and try it individually.";
  return {requestId,status:"conflict",message};
}

export async function batchApprove(c:Context,requestIds:string[]) {
  const rows=await c.sql<RequestKey[]>`select request_id,world_id,branch_id,action_name from rpe_v5.rpe_pending_external_request
    where request_id=any(${requestIds.filter(id=>/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(id))}::uuid[]) limit ${requestIds.length}`;
  const byId=new Map(rows.map(r=>[r.request_id,r]));
  const results:Args[]=requestIds.map(requestId=>({requestId,status:"not_found",message:"Request not found."}));
  const found=requestIds.flatMap((id,i)=>byId.has(id)?[{i,row:byId.get(id)!}]:[]);
  const {live=[],edits=[]}=Object.groupBy(found,({row})=>row.action_name.startsWith("turns.")?"live":"edits");
  const groups=Map.groupBy(edits,({row})=>JSON.stringify([row.world_id,row.branch_id]));
  const modified:string[]=[];
  let guidanceRevision:string|undefined;
  for (const items of groups.values()) {
    const ctx=bind(c,items[0].row);
    await c.sql.begin(async tx=>{
      await lockBranch(tx,ref(ctx));
      for (const {i,row} of items) {
        c.signal.throwIfAborted();
        try {
          const {guidanceRevision:rev,...result}=await tx.savepoint(sub=>
            resolveLocked(transaction(ctx,sub),sub,row,true,true));
          results[i]=result;
          if (rev!=null) guidanceRevision=String(rev);
        } catch(error) {
          results[i]=batchConflict(c,row.request_id,error);
        }
      }
    });
    if (items.some(({i})=>results[i].status==="approved")) modified.push(ctx.b);
  }
  return {results,live,modified,guidanceRevision};
}

// For live controls the actor returns only request keys. Lock each request
// on the owner before invoking its control, including grant and target checks.
export async function finishBatch(c:Context,batch:Awaited<ReturnType<typeof batchApprove>>) {
  const {results,live,guidanceRevision}=batch;
  const modified=new Set(batch.modified);
  try {
    if (guidanceRevision!=null) await c.owner?.providers.invalidateGuidance(guidanceRevision);
    for (const {i,row} of live) {
      c.signal.throwIfAborted();
      try {
        const {guidanceRevision:_,...result}=await resolveOne(c,row,true,true);
        results[i]=result;
        modified.add(row.branch_id);
      } catch(error) {
        results[i]=batchConflict(c,row.request_id,error);
      }
    }
  } finally {
    for (const branch of modified) {
      c.owner?.notifyBranch?.(branch);
      c.owner?.mcp?.changed(branch);
    }
  }
  return {approvedCount:results.filter(r=>r.status==="approved").length,
    conflictCount:results.filter(r=>r.status==="conflict").length,results};
}
