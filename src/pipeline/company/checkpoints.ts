// CORE `6.1–2. The persisted pointers cover silent seats too. Rewrites
// append desk and Promise versions in the transaction that installs the take.
import type { Sql,TransactionSql } from "postgres";
import type { SessionClient } from "rp-harness";
import { json,problem,type TakeRef,type TurnRef,type BranchRef } from "../phase-a/store";

export function runEpoch(ref:TakeRef,pathEpoch:number) {
  return ref.branchId+":"+ref.turnSeq+":"+ref.takeId+":e"+pathEpoch;
}
export interface Checkpoint {
  seats:Record<string,{conversationId:number;entryId:number}>;
  desks:Record<string,number>;
}
export async function checkpoint(sql:Sql,ref:BranchRef,sessionId:string,client:SessionClient):Promise<Checkpoint> {
  const actors=client.getSnapshot().actors;
  const [heads,desks]=await Promise.all([
    sql`SELECT c,coalesce((SELECT id FROM rph_entries WHERE session_id=${sessionId}
      AND conversation_id=c ORDER BY id DESC LIMIT 1),0) AS entry FROM unnest(${actors.map(a=>a.conversationId)}::bigint[]) c LIMIT ${actors.length}`,
    sql`SELECT coalesce(owner_seat_id,'') seat,max(state_seq) seq FROM rpe_v5.rpe_workspace_artifact
      WHERE world_id=${ref.worldId} AND branch_id=${ref.branchId} AND scope_kind='window_desk'
      AND (owner_seat_id IS NULL OR owner_seat_id=ANY(${actors.map(a=>a.id)}::text[]))
      GROUP BY owner_seat_id LIMIT ${actors.length+1}`]);
  const ids=new Map(heads.map(r=>[Number(r.c),Number(r.entry)]));
  return {seats:Object.fromEntries(actors.map(a=>[a.id,{conversationId:a.conversationId,entryId:ids.get(a.conversationId) ?? 0}])),
    desks:Object.fromEntries(desks.map(d=>[d.seat,Number(d.seq)]))};
}
export async function restoreTranscripts(sql:Sql,ref:TurnRef,old:string,sessionId:string,client:SessionClient,fresh:boolean) {
  const [row]=await sql`SELECT path_epoch,pre_draft_checkpoint_jsonb,pre_release_checkpoint_jsonb
    FROM rpe_v5.rpe_chronicle_take WHERE world_id=${ref.worldId} AND branch_id=${ref.branchId}
    AND turn_seq=${ref.turnSeq} AND take_id=${old} LIMIT 1`;
  if (!row) throw problem("missing_turn_checkpoint",409);
  const point:Checkpoint=fresh?row.pre_draft_checkpoint_jsonb:row.pre_release_checkpoint_jsonb;
  const stop=await client.abortEpoch({runEpochId:runEpoch({...ref,takeId:old},Number(row.path_epoch)),silent:true});
  if (!stop.ok) throw problem("target_changed",409);
  // Older turns have only beat_actor_entry_points. Their original per-seat
  // anchors are consumed by retell, never interpret a missing map as entry zero.
  if (!point.seats) return;
  await Promise.all(client.getSnapshot().actors.map(async actor=>{
    const pin=point.seats[actor.id];
    if (pin?.entryId) {
      const fork=await client.fork({conversationId:pin.conversationId,entryId:pin.entryId,
        rebindActorId:actor.id,actorName:actor.name,standing:true});
      point.seats[actor.id]={conversationId:fork.conversationId,entryId:pin.entryId};
      return;
    }
    let after=0;
    for (;;) {
      const suffix=await sql`SELECT id FROM rph_entries WHERE session_id=${sessionId}
        AND conversation_id=${actor.conversationId} AND id>${after} ORDER BY id LIMIT 128`;
      if (!suffix.length) break;
      const entryIds=suffix.map(e=>Number(e.id));
      if (!await client.excise({actorId:actor.id,conversationId:actor.conversationId,entryIds}))
        throw problem("target_changed",409);
      if (suffix.length<128) break;
      after=entryIds.at(-1)!;
    }
  }));
  return point;
}
export async function installRevision(tx:TransactionSql,ref:TakeRef,mode:string,stateSeq:number) {
  const {worldId,branchId,turnSeq,takeId}=ref;
  // Afresh has already archived the old suffix in this same transaction.
  const [previous]=await tx`SELECT k.take_id,k.pre_draft_checkpoint_jsonb,k.pre_release_checkpoint_jsonb,
    t.path_epoch,t.exclude_player_input,t.exclude_ai_reply,t.send_time_leave_out
    FROM rpe_v5.rpe_chronicle_turn t JOIN rpe_v5.rpe_chronicle_take k USING(world_id,branch_id,turn_seq)
    JOIN rpe_v5.rpe_branch b USING(world_id,branch_id)
    WHERE t.world_id=${worldId} AND t.turn_seq=${turnSeq} AND k.take_id<>${takeId} AND
      ${mode==="afresh"?tx`b.parent_branch_id=${branchId} AND b.disposition='archived' AND b.xmin::text=pg_current_xact_id()::text`:
        tx`t.branch_id=${branchId}`}
    ORDER BY (t.active_take_id=k.take_id) DESC,k.path_epoch DESC LIMIT 1`;
  if (!previous) return;
  const [t]=await tx`UPDATE rpe_v5.rpe_chronicle_turn SET path_epoch=${Number(previous.path_epoch)+1},
    exclude_player_input=${previous.exclude_player_input},exclude_ai_reply=${previous.exclude_ai_reply},
    send_time_leave_out=${previous.send_time_leave_out}
    WHERE world_id=${worldId} AND branch_id=${branchId} AND turn_seq=${turnSeq} RETURNING path_epoch`;
  if (!t) throw problem("target_changed",409);
  await tx`UPDATE rpe_v5.rpe_chronicle_take SET path_epoch=${t.path_epoch},
    pre_draft_checkpoint_jsonb=${json(tx,previous.pre_draft_checkpoint_jsonb)},
    pre_release_checkpoint_jsonb=${json(tx,previous.pre_release_checkpoint_jsonb)}
    WHERE world_id=${worldId} AND branch_id=${branchId} AND turn_seq=${turnSeq} AND take_id=${takeId}`;
  if (mode!=="another_telling") return;
  const point:Checkpoint=previous.pre_release_checkpoint_jsonb;
  if (point.desks) await tx`WITH current AS (
    SELECT DISTINCT ON (rel_path) * FROM rpe_v5.rpe_workspace_artifact
    WHERE world_id=${worldId} AND branch_id=${branchId} AND scope_kind='window_desk'
    ORDER BY rel_path,state_seq DESC
  ), marked AS (SELECT *,coalesce((${json(tx,point.desks)}::jsonb->>coalesce(owner_seat_id,''))::bigint,0) AS mark FROM current)
    INSERT INTO rpe_v5.rpe_workspace_artifact
    SELECT m.world_id,m.branch_id,m.scope_kind,m.rel_path,${stateSeq},m.owner_seat_id,m.visibility,
      coalesce(p.content_inline,''),p.cold_content_sha256,coalesce(p.byte_size,0),coalesce(p.is_cold_archive,false),false,
      coalesce(p.content_sha256,m.content_sha256),coalesce(p.metadata_jsonb,'{}'),coalesce(p.deleted,true),${Date.now()}
    FROM marked m LEFT JOIN LATERAL (SELECT * FROM rpe_v5.rpe_workspace_artifact a
      WHERE (a.world_id,a.branch_id,a.scope_kind,a.rel_path)=(m.world_id,m.branch_id,m.scope_kind,m.rel_path)
      AND a.state_seq<=m.mark ORDER BY a.state_seq DESC LIMIT 1) p ON true
    WHERE m.state_seq>m.mark AND NOT m.housekeeping_checkpoint`;
  await tx`INSERT INTO rpe_v5.rpe_promise_ledger SELECT world_id,branch_id,promise_id,${stateSeq},reality_id,
    literary_turn_seq,${takeId},beat_index,${t.path_epoch},kind,'promised',canonical_target_id,reconciliation_unit_key,
    depends_on_ids,public_title,spec_jsonb,'[]'::jsonb,'',sovereignty_pole,sovereignty_snapshot,affected_workspace_ids,
    witness_seat_ids,NULL,NULL,false,${Date.now()} FROM (
      SELECT DISTINCT ON (promise_id) * FROM rpe_v5.rpe_promise_ledger WHERE world_id=${worldId} AND branch_id=${branchId}
      AND literary_turn_seq=${turnSeq} ORDER BY promise_id,state_seq DESC) p
    WHERE NOT deleted AND take_id=${previous.take_id} AND status IN ('settled','landed_otherwise','claimed','promised')`;
}
