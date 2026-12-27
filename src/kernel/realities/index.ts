// CORE §3.2 and §3.3. Independent scene clocks and physical transit across diegetic realities.
import { kernelValidators, type CrossRealityPortal, type RealityHeader } from "../types";
import { lineage, effective, headers, readCut, readState, realityAt, type Database, type Scope, type Cut, pageSize } from "../cow/read";
import { HeadSeqConflictError, mutate, outsideUndoGroup, revision, type WriteRequest } from "../cow/write";
import { arrivalPose, portalAt, upsertPortal } from "../spatial";

type RealityInput = Omit<RealityHeader, "worldId" | "branchId">;
export function createReality(sql: Database, q: WriteRequest & { reality: RealityInput }) {
  return mutate(sql, q, "reality.create", async (tx, c) => {
    const h: RealityHeader = { ...q.reality, worldId: c.worldId, branchId: c.branchId };
    if (!kernelValidators.realityHeader.check(h) || !h.realityId || await realityAt(tx, { ...c, realityId: h.realityId })) {
      throw new Error("Invalid or duplicate reality");
    }
    const prior: (RealityHeader & { deleted?: boolean })[] = [{ ...h, deleted: true }], next = [h];
    if (h.activeScene) {
      const old = await realityAt(tx, { ...c, realityId: c.activeRealityId });
      if (!old) throw new Error("Missing active reality");
      prior.push(old);
      next.push({ ...old, activeScene: false });
    }
    return { before: { realities: prior }, after: { realities: next } };
  });
}

type SeatQuery = Scope & { viewerSeatId: string; cursor?: string; limit?: number };
function witnessed(sql: Database, c: Cut, seat: string) {
  const actor = seat.replace(/^(character|ensemble|understudy|player):/, "");
  return sql`SELECT DISTINCT reality_id FROM (${effective(sql, c, true)}) e WHERE NOT deleted
    AND kind='person' AND (entity_id=${actor} OR state_json->'seatIds' ? ${seat})
    AND (state_json->>'presence' IN ('present','away') OR physical_parent IS NOT NULL)`;
}
export async function listRealitiesForSeat(sql: Database, q: SeatQuery) {
  const c = await readCut(sql, q);
  const rows = await sql`SELECT header FROM (${headers(sql, c)}) h JOIN (${witnessed(sql, c, q.viewerSeatId)}) v
    USING(reality_id) WHERE reality_id>${q.cursor ?? ""} ORDER BY reality_id LIMIT ${pageSize(q.limit)}`;
  return rows.map(row => row.header as RealityHeader);
}
export async function canSeatObserveReality(sql: Database, q: SeatQuery) {
  const c = await readCut(sql, q);
  const [seen] = await sql`SELECT 1 FROM (${witnessed(sql, c, q.viewerSeatId)}) v WHERE reality_id=${c.realityId} LIMIT 1`;
  return !!seen;
}

type Patch = Partial<Pick<RealityHeader, "label" | "clockRateRatio" | "linkedWorldId" | "activeScene">>;
export function updateReality(sql: Database, q: WriteRequest & { changes: Patch }) {
  return mutate(sql, q, "reality.update", async (tx, c) => {
    const old = (await realityAt(tx, c))!;
    const updated = { ...old, ...q.changes };
    if (!kernelValidators.realityHeader.check(updated) || old.activeScene && !updated.activeScene) {
      throw new Error("Invalid reality change");
    }
    const prior = [old], next = [updated];
    if (!old.activeScene && updated.activeScene) {
      const active = (await realityAt(tx, { ...c, realityId: c.activeRealityId }))!;
      prior.push(active);
      next.push({ ...active, activeScene: false });
    }
    return { before: { realities: prior }, after: { realities: next } };
  });
}

// Seat identity follows a person across realities. Only this reality's
// presence contributes time. Undo copies just this operation's local rows.
export async function accrueLivedTime(sql:Database,c:Cut,delta:number) {
  if (!Number.isSafeInteger(delta) || delta<0) throw new RangeError("Invalid lived time");
  if (!delta) return;
  const reality=await realityAt(sql,c);
  if (!reality) throw new Error("Missing reality");
  if (reality.clockRateRatio!==0) await accrue(sql,c,delta);
}
async function accrue(sql:Database,c:Cut,delta:number) {
  // Seed unconfigured people from the same entity fields as their first
  // Cast settings edit. Let the table supply initial slots and halt triggers.
  await sql`with slices as (${lineage(sql,c)}), present as materialized (
    select e.entity_id,e.state_json,s.* from (${effective(sql,c,{kind:"person"})}) e
    left join lateral (select seat.* from slices l join rpe_v5.rpe_cast_seat_config seat
      on seat.world_id=${c.worldId} and seat.branch_id=l.branch_id and seat.actor_id=e.entity_id and seat.state_seq<=l.max_seq
      order by l.ord desc,seat.state_seq desc limit 1) s on not s.deleted
    where not e.deleted and e.reality_id=${c.realityId} and e.standing<>'retired'
      and e.state_json->>'presence' is distinct from 'away' and e.state_json#>>'{attributes,retired}' is distinct from 'true'
  ), seeded as (
    insert into rpe_v5.rpe_cast_seat_config
      (world_id,branch_id,actor_id,state_seq,seat_tier,understudy_mode,cast_line_trusted,
       competence_envelope,geological_self,speaker_color_oklch,lived_elapsed_ms)
    select ${c.worldId},${c.branchId},entity_id,${c.seq},'extra','off',false,
      coalesce(state_json->'competence','{}'::jsonb),coalesce(state_json#>'{attributes,tier3}','{}'::jsonb),
      state_json->>'speakerColor',${delta}::bigint from present where actor_id is null
  ) insert into rpe_v5.rpe_cast_seat_config
    (world_id,branch_id,actor_id,state_seq,seat_tier,ensemble_group_id,understudy_mode,cast_line_trusted,competence_envelope,
      player_persona,geological_self,working_slots,crystallized_at_state_seq,speaker_color_oklch,lived_elapsed_ms,spirit_hard_halt_triggers)
    select world_id,${c.branchId},actor_id,${c.seq},seat_tier,ensemble_group_id,understudy_mode,cast_line_trusted,competence_envelope,
      player_persona,geological_self,working_slots,crystallized_at_state_seq,speaker_color_oklch,lived_elapsed_ms+${delta}::bigint,spirit_hard_halt_triggers
    from present where actor_id is not null
    on conflict (world_id,branch_id,actor_id,state_seq) do update set lived_elapsed_ms=excluded.lived_elapsed_ms`;
}
export async function undoLivedTime(sql:Database,c:Cut,stateSeq:number,group?:string) {
  const [changed]=await sql`select from rpe_v5.rpe_cast_seat_config a join rpe_v5.rpe_cast_seat_config b
    using(world_id,branch_id,actor_id) where a.world_id=${c.worldId} and a.branch_id=${c.branchId}
      and a.state_seq=${stateSeq} and b.state_seq>a.state_seq
      and ${outsideUndoGroup(sql,c,sql`b.state_seq`,group)} limit 1`;
  if (changed) throw new HeadSeqConflictError(c.headSeq-1);
  // Restore the exact preceding image, including a previous tombstone. On
  // Undo of Undo the preceding cut holds the originally accrued seat.
  await sql`with slices as (${lineage(sql,{...c,seq:stateSeq-1})})
    insert into rpe_v5.rpe_cast_seat_config
    select (jsonb_populate_record(null::rpe_v5.rpe_cast_seat_config,
      (case when prior.actor_id is null then to_jsonb(a)||'{"deleted":true,"lived_elapsed_ms":0}'::jsonb
        else to_jsonb(prior) end) ||
      jsonb_build_object('branch_id',${c.branchId}::text,'state_seq',${c.seq}::bigint))).*
    from rpe_v5.rpe_cast_seat_config a left join lateral (
      select seat.* from slices l join rpe_v5.rpe_cast_seat_config seat on seat.world_id=a.world_id
        and seat.branch_id=l.branch_id and seat.actor_id=a.actor_id and seat.state_seq<=l.max_seq
      order by l.ord desc,seat.state_seq desc limit 1
    ) prior on true where a.world_id=${c.worldId} and a.branch_id=${c.branchId} and a.state_seq=${stateSeq}`;
}
export function advanceRealityClock(sql: Database, q: WriteRequest & { elapsedMs: number; direct?: boolean }) {
  return mutate(sql, q, "reality.clock", async (tx, c) => {
    const old = (await realityAt(tx, c))!;
    const elapsed=old.clockRateRatio===0 ? 0 : q.direct ? q.elapsedMs : q.elapsedMs*old.clockRateRatio;
    const clockEpochMs = old.clockEpochMs + elapsed;
    if (!(q.elapsedMs >= 0) || !Number.isFinite(clockEpochMs)) throw new RangeError("Invalid elapsed time");
    const livedDeltaMs=Math.round(elapsed);
    if (livedDeltaMs>0) await accrue(tx,c,livedDeltaMs);
    return {before:{realities:[old]},after:{realities:[{...old,clockEpochMs}],...{livedDeltaMs}},clockMs:clockEpochMs};
  });
}
export function createCrossRealityPortal(sql: Database, q: WriteRequest & { portal: CrossRealityPortal }) {
  if (q.portal.fromRealityId === q.portal.toRealityId) throw new Error("Expected two realities");
  return upsertPortal(sql, q);
}

export function transitCrossReality(sql: Database, q: WriteRequest & { portalId: string; entityId: string; activateDestination?:boolean }) {
  return mutate(sql, q, "reality.transit", async (tx, c) => {
    const p = await portalAt(tx, c, q.portalId);
    if (!p?.kind || p.fromRealityId===p.toRealityId || p.permeability.traversal.state !== "open" ||
        (p.transitRuleBlueprint && p.transitRuleBlueprint !== q.blueprintId)) throw new Error("Cannot traverse portal");
    const forward = c.realityId === p.fromRealityId;
    if (!forward && (!p.bidirectional || c.realityId !== p.toRealityId)) throw new Error("Wrong portal direction");
    const to = { ...c, realityId: forward ? p.toRealityId : p.fromRealityId };
    const e = await readState(tx, c, q.entityId);
    const destination=await realityAt(tx,to);
    if (e?.physicalParent?.mode !== "at_place" || e.physicalParent.pose.placeId !==
        (forward ? p.fromPlaceId : p.toPlaceId) || !destination) throw new Error("Not at portal");
    if ((e.physicalParent.pose.footprintM?.w ?? 0) > (p.permeability.traversal.clearanceM ?? Infinity)) {
      throw new Error("Insufficient clearance");
    }
    const placeId = forward ? p.toPlaceId : p.fromPlaceId;
    const pose = await arrivalPose(tx, to, e, { placeId, realityId: to.realityId }, p.portalId);
    const rows = await tx`WITH RECURSIVE src AS (${effective(tx, c)}), moved AS (
        SELECT entity_id,state_json FROM src WHERE entity_id=${q.entityId}
        UNION ALL SELECT e.entity_id,e.state_json FROM src e JOIN moved m ON m.entity_id=e.parent_entity_id WHERE NOT e.deleted
      ) SELECT m.*,d.state_json AS previous FROM moved m LEFT JOIN (${effective(tx, to)}) d
        ON d.entity_id=m.entity_id AND NOT d.deleted LIMIT 201`;
    if (rows.length > 200 || rows.some(r => r.previous && r.previous.presence !== "away")) {
      throw new Error("Transit exceeds the batch or conflicts with the destination");
    }
    // Switch on the final leg so every receipt in the conservation group
    // belongs to its source reality and Undo restores both scene headers.
    const source=q.activateDestination && c.realityId===c.activeRealityId && await realityAt(tx,c);
    return { targetPlaceId: placeId, before:source ? {realities:[source,destination]} : {},
      after: { ...source && {realities:[{...source,activeScene:false},{...destination,activeScene:true}]},revisions: rows.flatMap(r => [
      revision(c, { ...r.state_json, presence: "away", physicalParent: undefined }),
      revision(to, { ...r.state_json, presence: "present",
        ...(r.entity_id === q.entityId && { physicalParent: { mode: "at_place", pose } }) }),
    ]) } };
  });
}
