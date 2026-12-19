// CORE §3.2 and §3.3. Independent scene clocks and physical transit across diegetic realities.
import { kernelValidators, type CrossRealityPortal, type RealityHeader } from "../types";
import { effective, headers, readCut, readState, realityAt, type Database, type Scope, type Cut, pageSize } from "../cow/read";
import { mutate, revision, type WriteRequest } from "../cow/write";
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
  const actor = seat.replace(/^(character|ensemble):/, "");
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

export function advanceRealityClock(sql: Database, q: WriteRequest & { elapsedMs: number }) {
  return mutate(sql, q, "reality.clock", async (tx, c) => {
    const old = (await realityAt(tx, c))!;
    const clockEpochMs = old.clockEpochMs + q.elapsedMs * old.clockRateRatio;
    if (!(q.elapsedMs >= 0) || !Number.isFinite(clockEpochMs)) throw new RangeError("Invalid elapsed time");
    return { before: { realities: [old] }, after: { realities: [{ ...old, clockEpochMs }] }, clockMs: clockEpochMs };
  });
}
export function createCrossRealityPortal(sql: Database, q: WriteRequest & { portal: CrossRealityPortal }) {
  if (q.portal.fromRealityId === q.portal.toRealityId) throw new Error("Expected two realities");
  return upsertPortal(sql, q);
}

export function transitCrossReality(sql: Database, q: WriteRequest & { portalId: string; entityId: string }) {
  return mutate(sql, q, "reality.transit", async (tx, c) => {
    const p = await portalAt(tx, c, q.portalId);
    if (!p?.kind || p.permeability.traversal.state !== "open" ||
        (p.transitRuleBlueprint && p.transitRuleBlueprint !== q.blueprintId)) throw new Error("Cannot traverse portal");
    const forward = c.realityId === p.fromRealityId;
    if (!forward && (!p.bidirectional || c.realityId !== p.toRealityId)) throw new Error("Wrong portal direction");
    const to = { ...c, realityId: forward ? p.toRealityId : p.fromRealityId };
    const e = await readState(tx, c, q.entityId);
    if (e?.physicalParent?.mode !== "at_place" || e.physicalParent.pose.placeId !==
        (forward ? p.fromPlaceId : p.toPlaceId) || !await realityAt(tx, to)) throw new Error("Not at portal");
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
    return { targetPlaceId: placeId, after: { revisions: rows.flatMap(r => [
      revision(c, { ...r.state_json, presence: "away", physicalParent: undefined }),
      revision(to, { ...r.state_json, presence: "present",
        ...(r.entity_id === q.entityId && { physicalParent: { mode: "at_place", pose } }) }),
    ]) } };
  });
}
