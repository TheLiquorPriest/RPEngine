// API §§12.2,13.2, CORE §§7,12,15. Match the whole proposed action, grant and cut on a retry.
// Blueprint owner_confirm compares args_preview byte-for-byte. Keep its display fields separate.
import { invokeBlueprintVerbOp } from "../../blueprints";
import { changes, selectEntities } from "../server/blueprint";
import { isDeepStrictEqual } from "node:util";
import { compile } from "@earendil-works/pi-schema";
import { conflict, denied, head, invalid, key, missing, one, ref, shortId, type Context } from "../server/wire";
import { checkPolicy, grantViewer, inverse, usingRoute, type Args, type Change, type Presentation, type Scope } from "./actions";

// The player-facing preview intentionally strips component values. Repeat only
// that approved dry run at the pinned cut, with the same actor selection. This
// diff goes only into the owner review, never into the player's MCP response.
export async function actorDiff(c:Context,actorSeat:string,proposal:{
  blueprintId:string;verb:string;args:Record<string,unknown>;expectedHeadSeq:number;realityId:string;
},properties:unknown) {
  const actor=c.viewer.seatId ?? denied();
  const {cut,n}=await head(c,proposal);
  if (n!==proposal.expectedHeadSeq) conflict();
  const args={...proposal.args};
  for (const k of ["actorId","entityId"]) if (properties && Object.hasOwn(properties,k)) args[k] ??= actor;
  const entityIds=await selectEntities(c,cut,args,actor);
  const result=await c.supervisor.dispatch(invokeBlueprintVerbOp,{
    ...proposal,...ref(c),connectionUrl:c.connectionUrl,actorSeat,entityIds,args,audience:"pov_actor",
    dryRun:true,approved:false,pauseOnFault:true,
  },{signal:c.signal});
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
      and args_preview->>'actorSeat'=${principal} and args_preview-'beforeAfterDiff'-'wordedPreview'-'result'=${tx.json(identity as never)}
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
    semver?:string;approvalPolicy?:string;result?:Args};
  presentation?:Partial<Presentation> & {client?:string;headSeq?:number;result?:Args;undo?:Args};
};

function bind(c:Context,row:RequestRow):Context {
  return {...c,w:row.world_id,b:row.branch_id,params:{worldId:row.world_id,branchId:shortId(row.branch_id)}};
}

// Return only receipt metadata to the requesting grant. The inverse may
// carry private prior text, so it belongs to the owner's response alone.
function receipt(c:Context,row:RequestRow,result:Args,n:number,plan?:Change) {
  const realityId=row.args_preview.realityId;
  const headSeq=Number(result.headSeq ?? result.stateSeq ?? n);
  const wordedSummary=result.wordedSummary || result.wordedStep || row.presentation?.wordedPreview ||
    row.args_preview.wordedPreview || row.action_name;
  const changeReceipt={receiptId:result.receiptId ?? row.request_id,headSeq,realityId,wordedSummary};
  const kernelUndo=row.action_name.startsWith("bp.") || row.action_name==="blueprints.upsert_map_pin" ||
    row.action_name==="wiki.bulk_triage_collection";
  const undo=plan?.undo?.(result,headSeq) ?? (kernelUndo && result.receiptId ?
    inverse(c,"/receipts/"+encodeURIComponent(String(result.receiptId))+"/undo","POST",{expectedHeadSeq:headSeq,realityId}) : undefined);
  const {proposalId,turnSeq,takeId,opId,pinId}=result;
  return {result:{...changeReceipt,proposalId,turnSeq,takeId,opId,pinId},undo};
}

async function applyRequest(s:Scope,row:RequestRow) {
  const {context:c}=s, a=row.args_preview;
  if (!c.owner) invalid("Open Pending External Requests in System to apply this request.");
  const h=await head(c,{realityId:a.realityId});
  if (h.n!==a.headSeq || h.r!==a.realityId) conflict();
  if (row.action_name.startsWith("bp.")) {
    const {active,verbs,invokeVerb}=await import("./blueprints");
    const target=verbs(s,await active(c)).find(t=>"bp."+t.name===row.action_name) ?? denied();
    if (target.m.semver!==a.semver || (target.m.verbApprovalPolicies[target.v.name] ??
      target.v.approvalPolicy)!==a.approvalPolicy) conflict();
    const result=await invokeVerb(s,target,a.args,{expectedHeadSeq:h.n,realityId:h.r},true);
    if (!result.ok || result.dryRun) conflict();
    return receipt(c,row,result,h.n);
  }
  const {routes}=await import("../server/operations");
  const {writes}=await import("./domains");
  const action=writes(s,routes).find(d=>d.name===row.action_name) ?? denied();
  if (!compile(action.schema).check(a.args) || a.args.expectedHeadSeq!=null && a.args.expectedHeadSeq!==h.n) conflict();
  const plan=await action.prepare(c,a.args,h);
  const reviewed={binding:a.binding,beforeAfterDiff:a.beforeAfterDiff,wordedPreview:a.wordedPreview};
  // Compare in the same JSON representation used in PostgreSQL. A Live
  // hand-back must still address the same take and beat even at a stable head.
  const comparable=JSON.parse(JSON.stringify({binding:plan.binding,beforeAfterDiff:plan.beforeAfterDiff,
    wordedPreview:plan.wordedPreview}));
  if (!isDeepStrictEqual(comparable,JSON.parse(JSON.stringify(reviewed)))) conflict();
  c.signal.throwIfAborted();
  const result=await plan.apply();
  if (result.ok===false || result.dryRun || result.pending) conflict();
  const n=result.headSeq ?? result.stateSeq ?? (await head(c,{})).n;
  return receipt(c,row,result,Number(n),plan);
}

export async function resolveRequest(c:Context,approve:boolean):Promise<Args> {
  const requestId=c.params.requestId, status=approve ? "approved":"denied";
  if (approve && !c.params.kind) {
    // Stage owns execution of SDK owner_confirm requests. Its inner call
    // marks consent before the SDK verifies its immutable args_preview.
    const [native]=await c.sql<RequestRow[]>`select request_id,world_id,branch_id,action_name,args_preview,presentation from rpe_v5.rpe_pending_external_request
      where request_id=${requestId} and source_protocol='blueprint_verb' and status='pending' limit 1`;
    if (native) {
      const {routes}=await import("../server/operations");
      const ctx=bind(c,native),a=native.args_preview;
      const applied=await usingRoute(routes,ctx,"/decisions/:kind/:id/resolve",
        {decision:"approve",expectedHeadSeq:a.headSeq,realityId:a.realityId},"POST",{kind:"external_request",id:requestId});
      if (!applied.ok || !applied.receiptId) conflict();
      const saved=receipt(ctx,native,applied,a.headSeq);
      await c.sql`update rpe_v5.rpe_pending_external_request set presentation=coalesce(presentation,'{}'::jsonb)
        || ${c.sql.json(saved as never)} where request_id=${requestId} and status='approved'`;
      c.owner?.notifyBranch?.(ctx.b);
      return {requestId,status,...saved.result,undo:saved.undo};
    }
  }

  return c.sql.begin(async tx=>{
    const [row]=await tx<(RequestRow & {status:string;head_seq:string;disposition:string})[]>`
      select p.request_id,p.action_name,p.status,p.args_preview,b.head_seq,b.disposition,p.source_protocol,p.presentation,p.world_id,p.branch_id
      from rpe_v5.rpe_pending_external_request p left join rpe_v5.rpe_branch b using(world_id,branch_id)
      where p.request_id=${requestId} limit 1 for update of p`;
    if (!row) missing();
    const a=row.args_preview;
    if (row.status===status) return {requestId,status,...row.presentation?.result ?? a.result,undo:row.presentation?.undo};
    if (row.status!=="pending") conflict();
    const headSeq=row.source_protocol==="acp" ? row.presentation?.headSeq : a.headSeq;
    if (approve && (row.disposition!=="live" && row.disposition!=="rehearsal" ||
      Number(row.head_seq)!==headSeq)) conflict();
    let saved:ReturnType<typeof receipt> | undefined;
    if (approve && row.source_protocol!=="acp") {
      const grantId=/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(a.actorSeat) ? a.actorSeat : null;
      const [g]=await tx`select grant_id,world_id,branch_id,seat_role,seat_id,write_policy,label,revoked_at
        from rpe_v5.rpe_mcp_grant where grant_id=${grantId} and world_id=${row.world_id}
        and branch_id=${row.branch_id} limit 1 for share`;
      if (g || row.source_protocol==="mcp" || row.presentation?.client) {
        if (!g || g.revoked_at!=null || g.write_policy!=="confirm_writes" || row.disposition!=="live") denied();
        const viewer=grantViewer({world_id:g.world_id,branch_id:g.branch_id,seat_id:g.seat_id,seat_role:g.seat_role});
        const s={context:{...bind(c,row),viewer},principal:g.grant_id,role:g.seat_role,writePolicy:g.write_policy,client:g.label};
        checkPolicy(s,a.args);
        if (row.source_protocol==="mcp") saved=await applyRequest(s,row);
      }
    }
    await tx`update rpe_v5.rpe_pending_external_request set status=${status},resolved_at=${Date.now()}
      ${saved ? tx`,presentation=coalesce(presentation,'{}'::jsonb)||${tx.json(saved as never)}` : tx``}
      where request_id=${requestId}`;
    if (saved) c.owner?.notifyBranch?.(row.branch_id);
    return {requestId,status,...saved?.result,undo:saved?.undo};
  });
}
