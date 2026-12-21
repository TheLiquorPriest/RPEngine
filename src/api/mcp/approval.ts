// API §12.2, CORE §§7,12. Match the whole proposed action, grant and cut on a retry.
// Blueprint owner_confirm compares args_preview byte-for-byte. Keep its display fields separate.
import { invokeBlueprintVerbOp } from "../../blueprints";
import { changes, selectEntities } from "../server/blueprint";
import type { SeatRole } from "../../kernel/types";
import { conflict, denied, head, key, missing, one, ref, type Context } from "../server/wire";

export type Scope = {
  context:Context; principal:string; role?:SeatRole; writePolicy?:string; client?:string;
};
export type Presentation = { beforeAfterDiff:unknown; wordedPreview:string };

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
    const [found]=await tx`select request_id,status,args_preview->'result' as result from rpe_v5.rpe_pending_external_request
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

export async function resolveRequest(c:Context,approve:boolean) {
  return c.sql.begin(async tx=>{
    const [row]=await tx`select p.request_id,p.status,p.args_preview,b.head_seq,b.disposition,p.source_protocol,p.presentation,p.world_id,p.branch_id
      from rpe_v5.rpe_pending_external_request p left join rpe_v5.rpe_branch b using(world_id,branch_id)
      where p.request_id=${c.params.requestId} limit 1 for update of p`;
    if (!row) missing();
    const status=approve ? "approved":"denied";
    if (row.status===status) return {requestId:row.request_id,status};
    if (row.status!=="pending") conflict();
    const headSeq=row.source_protocol==="acp" ? row.presentation?.headSeq : row.args_preview.headSeq;
    if (approve && (row.disposition!=="live" && row.disposition!=="rehearsal" ||
      Number(row.head_seq)!==headSeq)) conflict();
    if (approve && (row.source_protocol==="mcp" || row.presentation?.client)) {
      const [g]=await tx`select 1 from rpe_v5.rpe_mcp_grant where grant_id=${row.args_preview.actorSeat}
        and world_id=${row.world_id} and branch_id=${row.branch_id} and revoked_at is null and write_policy='confirm_writes' limit 1`;
      if (!g) denied();
    }
    await tx`update rpe_v5.rpe_pending_external_request set status=${status},resolved_at=${Date.now()}
      where request_id=${row.request_id}`;
    return { requestId:row.request_id,status };
  });
}
