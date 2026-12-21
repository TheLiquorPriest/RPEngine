// CORE §3.3 primitives 2–5 and API ch. 4. Place DAG, map and portal revisions, and metric arrivals.
import { arr, compile, map, num, obj, oneOf, opt, str, unknown, type Static } from "@earendil-works/pi-schema";
import { discoverCustody } from "../conservation";
import { hasCollectiveAuthority } from "../entities/relations";
import { kernelValidators, spatialGeometryModeSchema, type CrossRealityPortal, type Pose } from "../types";
import { effective, lineage, pageSize, readState, readCut, type Cut, type Database,
  type EntityState, type Scope } from "../cow/read";
import { mutate, revision, type WriteRequest } from "../cow/write";
export * from "./sensory";

const levels = ["region", "settlement", "property", "building", "floor", "room", "zone"];
const xy = obj({ x: num(), y: num() });
const coord = obj({ x: num(), y: num(), z: num() });
const planSchema = obj({
  geometryMode: opt(spatialGeometryModeSchema), scaleMeters: oneOf([0.74, 1, 1.5, 3]),
  rooms: arr(map(unknown())), fixtures: arr(map(unknown())), walls: arr(obj({ from: xy, to: xy })),
  anchorZones: arr(obj({ name: str(), posM: coord, portalId: opt(str()) })),
});
const planValidator = compile(planSchema);
export type ParcelMap = Static<typeof planSchema>;
export type Portal = Omit<CrossRealityPortal, "kind"> & { kind?: CrossRealityPortal["kind"] };

function containment(sql: Database, c: Cut) {
  return sql`e AS (${effective(sql, c)}), edges AS (
    SELECT p.entity_id AS id,j.parent FROM e p CROSS JOIN LATERAL
      jsonb_array_elements_text(p.state_json#>'{place,parentPlaceIds}') AS j(parent) WHERE p.kind='place' AND NOT p.deleted
    UNION ALL SELECT p.entity_id,v.place_id FROM e p LEFT JOIN e v
      ON v.entity_id=p.state_json#>>'{place,mobileFrameEntityId}' AND v.kind='vehicle' AND NOT v.deleted
      WHERE p.kind='place' AND NOT p.deleted AND p.state_json->'place' ? 'mobileFrameEntityId'
  )`;
}

export async function validatePlaces(sql: Database, c: Cut, ids: string[]) {
  const [error] = await sql`WITH RECURSIVE ${containment(sql, c)}, paths AS (
    SELECT id,parent,ARRAY[id] AS path FROM edges WHERE id=ANY(${ids}::text[]) OR parent=ANY(${ids}::text[])
      OR id IN (SELECT entity_id FROM e WHERE state_json#>>'{place,mobileFrameEntityId}'=ANY(${ids}::text[]))
    UNION ALL SELECT p.id,e.parent,p.path||p.parent FROM paths p JOIN edges e ON e.id=p.parent
      WHERE NOT p.parent=ANY(p.path)
    ) SELECT p.id FROM paths p LEFT JOIN e a ON a.entity_id=p.parent
      WHERE p.parent=ANY(p.path) OR a.kind IS DISTINCT FROM 'place' OR a.deleted LIMIT 1`;
  if (error) throw new Error("Invalid place parent or cycle");
}
export function upsertPlace(sql: Database, q: WriteRequest & { entity: EntityState & { place: NonNullable<EntityState["place"]> } }) {
  return mutate(sql, q, "place.upsert", async (tx, c) => {
    const { place, kind, entityId } = q.entity;
    if (kind !== "place" || !levels.includes(place.level) || new Set(place.parentPlaceIds).size !== place.parentPlaceIds.length) {
      throw new Error("Invalid place");
    }
    const old = await readState(tx, c, entityId);
    return { after: { revisions: [revision(c, { ...old, ...q.entity, createdAtTurnSeq: old?.createdAtTurnSeq ?? c.headTurnSeq })] } };
  });
}
export async function listPlaceSubtree(sql: Database, q: Scope & { placeId: string; cursor?: string; limit?: number }) {
  const c = await readCut(sql, q);
  const rows = await sql`WITH RECURSIVE ${containment(sql, c)}, places(id) AS (
    SELECT ${q.placeId}::text UNION SELECT e.id FROM places p JOIN edges e ON e.parent=p.id
  ) SELECT e.state_json FROM places p JOIN e ON e.entity_id=p.id WHERE NOT e.deleted AND e.kind='place'
    AND p.id>${q.cursor ?? ""} ORDER BY p.id LIMIT ${pageSize(q.limit)}`;
  return rows.map(r => r.state_json as EntityState);
}

async function floorAt(sql: Database, c: Cut, placeId: string): Promise<ParcelMap | undefined> {
  const [row] = await sql`WITH l AS (${lineage(sql, c)}) SELECT * FROM rpe_v5.rpe_place_floor_plan p JOIN l USING(branch_id)
    WHERE world_id=${c.worldId} AND reality_id=${c.realityId} AND place_id=${placeId} AND state_seq<=max_seq
    ORDER BY ord DESC,state_seq DESC LIMIT 1`;
  if (row && !row.deleted) return { ...row.plan_jsonb, geometryMode: row.geometry_mode, scaleMeters: row.scale_meters };
}
export async function getPlaceFloorPlan(sql: Database, q: Scope & { placeId: string }) {
  return floorAt(sql, await readCut(sql, q), q.placeId);
}
async function requirePlace(sql: Database, c: Cut, id: string) {
  if ((await readState(sql, c, id))?.kind !== "place") throw new Error("Place not found");
}
export function savePlaceFloorPlan(sql: Database, q: WriteRequest & { placeId: string; plan: ParcelMap }) {
  return mutate(sql, q, "place.floor", async (tx, c) => {
    const { placeId, plan } = q;
    await requirePlace(tx, c, placeId);
    if (!planValidator.check(plan) || new Set(plan.anchorZones.map(z => z.name)).size !== plan.anchorZones.length) {
      throw new Error("Invalid floor plan");
    }
    return { before: { floor: { placeId, plan: await floorAt(tx, c, placeId) ?? null } },
      after: { floor: { placeId, plan } }, targetPlaceId: placeId, targetEntityIds: [placeId] };
  });
}

export async function portalAt(sql: Database, c: Cut, id: string): Promise<Portal | undefined> {
  const [r] = await sql`WITH l AS (${lineage(sql, c)}) SELECT * FROM rpe_v5.rpe_portal p JOIN l USING(branch_id)
    WHERE world_id=${c.worldId} AND portal_id=${id} AND state_seq<=max_seq ORDER BY ord DESC,state_seq DESC LIMIT 1`;
  if (r && !r.deleted) return { portalId: r.portal_id, fromRealityId: r.from_reality_id, fromPlaceId: r.from_place_id,
    toRealityId: r.to_reality_id, toPlaceId: r.to_place_id, bidirectional: r.bidirectional, permeability: {
      traversal: r.traversal_jsonb, visual: r.visual_jsonb, acoustic: { attenuationDb: r.attenuation_db },
    }, ...(r.cross_reality_kind && { kind: r.cross_reality_kind }), ...(r.transit_rule_blueprint && { transitRuleBlueprint: r.transit_rule_blueprint }) };
}
export function upsertPortal(sql: Database, q: WriteRequest & { portal: Portal }) {
  return mutate(sql, q, "portal.upsert", async (tx, c) => {
    const p = q.portal;
    if (!p.portalId || p.fromRealityId !== c.realityId || !kernelValidators.portalPermeability.check(p.permeability)
      || p.permeability.acoustic.attenuationDb < 0 ||
      (p.fromRealityId !== p.toRealityId && !kernelValidators.crossRealityPortal.check(p))) throw new Error("Invalid portal");
    await requirePlace(tx, c, p.fromPlaceId);
    await requirePlace(tx, { ...c, realityId: p.toRealityId }, p.toPlaceId);
    const old = await portalAt(tx, c, p.portalId);
    return { before: { portal: old ?? { ...p, deleted: true } }, after: { portal: p },
      targetEntityIds: [p.fromPlaceId, p.toPlaceId] };
  });
}
export function deletePortal(sql: Database, q: WriteRequest & { portalId: string }) {
  return mutate(sql, q, "portal.delete", async (tx, c) => {
    const portal = await portalAt(tx, c, q.portalId);
    if (!portal || c.realityId !== portal.fromRealityId) throw new Error("Portal not found");
    return { before: { portal }, after: { portal: { ...portal, deleted: true } },
      targetEntityIds: [portal.fromPlaceId, portal.toPlaceId] };
  });
}

export async function checkFootprint(sql: Database, c: Cut, entity: EntityState) {
  const pose = entity.physicalParent?.mode === "at_place" && entity.physicalParent.pose;
  if (!pose || !pose.posM || !pose.footprintM) return;
  const { x, y, z } = pose.posM, { w, d } = pose.footprintM;
  if (w <= 0 || d <= 0) throw new Error("Invalid footprint");
  const [hit] = await sql`SELECT 1 FROM (${effective(sql, c)}) e,
    LATERAL (SELECT physical_parent->'pose' AS p) v WHERE NOT deleted AND entity_id<>${entity.entityId}
      AND p->>'placeId'=${pose.placeId} AND (p#>>'{posM,z}')::float8=${z}
      AND abs((p#>>'{posM,x}')::float8-${x})*2 < (p#>>'{footprintM,w}')::float8+${w}
      AND abs((p#>>'{posM,y}')::float8-${y})*2 < (p#>>'{footprintM,d}')::float8+${d} LIMIT 1`;
  if (hit) throw new Error("Overlapping footprint");
}

export async function arrivalPose(sql: Database, c: Cut, e: EntityState, pose: Pose, portalId?: string,
  actorEntityId = e.entityId): Promise<Pose> {
  if (pose.realityId !== c.realityId) throw new Error("Wrong reality");
  const old = e.physicalParent?.mode === "at_place" ? e.physicalParent.pose : undefined;
  const same = old?.placeId === pose.placeId && old.realityId === pose.realityId;
  if (portalId) {
    const p = await portalAt(sql, c, portalId);
    const from = old && p && old.placeId === p.fromPlaceId && old.realityId === p.fromRealityId
      && pose.placeId === p.toPlaceId && pose.realityId === p.toRealityId;
    const reverse = old && p?.bidirectional && old.placeId === p.toPlaceId && old.realityId === p.toRealityId
      && pose.placeId === p.fromPlaceId && pose.realityId === p.fromRealityId;
    if (!p || !(from || reverse) || p.permeability.traversal.state !== "open" ||
        (pose.footprintM?.w ?? old?.footprintM?.w ?? 0) > (p.permeability.traversal.clearanceM ?? Infinity)) {
      throw new Error("Portal does not allow this arrival");
    }
    const required = p.permeability.traversal.requiredAuthorityGrant;
    if (required && !await hasCollectiveAuthority(sql, { ...c, realityId: old!.realityId }, actorEntityId, required, pose.placeId)) {
      throw new Error("Missing collective authority to enter this place");
    }
  }
  const plan = await floorAt(sql, c, pose.placeId);
  const landing = (portalId ? plan?.anchorZones.find(a => a.portalId === portalId) : undefined) ??
    plan?.anchorZones.find(a => a.name === (pose.anchorZone ?? "entrance")) ?? plan?.anchorZones[0];
  const posM = pose.posM ?? (same && !pose.anchorZone ? old.posM : undefined) ?? landing?.posM ?? (same ? old.posM : undefined);
  const anchorZone = pose.anchorZone ?? (same ? old.anchorZone : undefined) ?? landing?.name ?? "entrance";
  const result = { ...old, ...pose, anchorZone, posM };
  if (plan && posM && !same && !pose.posM) {
    const [cell] = await sql`WITH occupied AS (
      SELECT (physical_parent#>>'{pose,posM,x}')::float8 AS x FROM (${effective(sql, c)}) e
        WHERE NOT deleted AND entity_id<>${e.entityId} AND physical_parent#>>'{pose,placeId}'=${pose.placeId}
        AND (physical_parent#>>'{pose,posM,y}')::float8=${posM.y} AND (physical_parent#>>'{pose,posM,z}')::float8=${posM.z}
    ) SELECT x FROM (SELECT ${posM.x}::float8 AS x UNION ALL SELECT x+${plan.scaleMeters} FROM occupied) options
      WHERE x>=${posM.x} AND NOT EXISTS(SELECT FROM occupied o WHERE o.x=options.x) ORDER BY x LIMIT 1`;
    result.posM = { ...posM, x: cell.x };
  }
  return result;
}

export function setEntityPose(sql: Database, q: WriteRequest & { entityId: string; pose: Pose; portalId?: string; actorEntityId?: string }) {
  return mutate(sql, q, "pose.set", async (tx, c, receiptId) => {
    const e = await readState(tx, c, q.entityId);
    if (!e || e.presence === "away") throw new Error("Entity not present");
    const pose = await arrivalPose(tx, c, e, q.pose, q.portalId, q.actorEntityId);
    const moved: EntityState = { ...e, presence: "present", physicalParent: { mode: "at_place", pose } };
    await checkFootprint(tx, c, moved);
    if (e.kind === "person" && (e.physicalParent?.mode !== "at_place" || e.physicalParent.pose.placeId !== pose.placeId)) {
      await discoverCustody(tx,c,q,receiptId,{ actorId:e.entityId,action:"enter",placeId:pose.placeId });
    }
    return { after: { revisions: [revision(c, moved)] }, targetPlaceId: pose.placeId };
  });
}
