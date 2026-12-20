// CORE §3.3 primitives 3–5 and API ch. 4. Containment is a forest independent of legal relations.
import type { Row, TransactionSql } from "postgres";
import type { PhysicalParentEdge } from "../types";
import { branch, effective, json, readState, scopeAt, type Cut, type Database, type Scope } from "../cow/read";
import { mutate, revision, type WriteRequest } from "../cow/write";
import type { Revision } from "../cow/projections";
import { relationsAt } from "../entities/relations";
import { arrivalPose, checkFootprint, validatePlaces } from "../spatial";

// Parent and place checks need no revision payload on the main timeline.
function pointers(sql: Database, c: Cut) {
  return c.parentBranchId ? effective(sql, c) : sql`SELECT * FROM rpe_v5.rpe_kernel_head_ptr
    WHERE world_id=${c.worldId} AND branch_id=${c.branchId} AND reality_id=${c.realityId}`;
}

function ancestors(sql: Database, ids: string[], depth?: number) {
  return sql`SELECT e.entity_id AS root,e.entity_id,e.parent_entity_id,e.place_id,ARRAY[e.entity_id] AS path,false AS cycle
    FROM e WHERE e.entity_id=ANY(${ids}::text[]) AND NOT e.deleted
    UNION ALL SELECT a.root,p.entity_id,p.parent_entity_id,p.place_id,a.path||p.entity_id,p.entity_id=ANY(a.path)
      FROM ancestors a JOIN e p ON p.entity_id=a.parent_entity_id WHERE NOT a.cycle AND NOT p.deleted
      ${depth ? sql`AND cardinality(a.path)<${depth}` : sql``}`;
}
function loads(sql: Database) {
  return sql`contents AS (
      SELECT root,root AS id FROM containers
      UNION ALL SELECT c.root,e.entity_id FROM contents c JOIN e ON e.parent_entity_id=c.id WHERE NOT e.deleted
    ), totals AS (
      SELECT c.root,coalesce(sum((e.state_json#>>'{physical,massKg}')::float8 *
          (e.state_json#>>'{physical,quantity}')::float8),0) AS mass,
        coalesce(sum((e.state_json#>>'{physical,volumeL}')::float8 *
          (e.state_json#>>'{physical,quantity}')::float8),0) AS volume
        FROM contents c JOIN e ON e.entity_id=c.id WHERE c.root<>c.id GROUP BY c.root
    )`;
}

// First project all changed edges, then check the resulting graph (including
// multi-entity swaps). Any fault unwinds the enclosing receipt transaction.
export async function projectPhysicalChanges(tx: TransactionSql, cut: Cut, revisions: Revision[], receiptId: string) {
  await tx`WITH inserted AS (
    INSERT INTO rpe_v5.rpe_entity_rev(world_id,branch_id,reality_id,entity_id,turn_seq,receipt_id,kind,canonical_name,
      human_handle,standing,speaker_color,state_json,physical_parent,deleted)
    SELECT ${cut.worldId},${cut.branchId},v->>'realityId',e->>'entityId',${cut.headSeq},${receiptId},e->>'kind',
      e->>'canonicalName',e->>'humanHandle',e->>'standing',e->>'speakerColor',e,e->'physicalParent',
      coalesce((e->>'deleted')::boolean,false)
    FROM jsonb_array_elements(${json(tx, revisions)}) v CROSS JOIN LATERAL (SELECT v->'entity' AS e) s
    RETURNING *
  ) INSERT INTO rpe_v5.rpe_kernel_head_ptr(world_id,branch_id,reality_id,entity_id,turn_seq,receipt_id,kind,
    canonical_name,human_handle,standing,place_id,parent_entity_id,parent_mode,deleted)
    SELECT world_id,branch_id,reality_id,entity_id,turn_seq,receipt_id,kind,canonical_name,human_handle,standing,
      physical_parent#>>'{pose,placeId}',coalesce(physical_parent->>'parentEntityId',physical_parent->>'surfaceEntityId',
      physical_parent->>'hostEntityId'),physical_parent->>'mode',deleted FROM inserted
    ON CONFLICT(branch_id,reality_id,entity_id) DO UPDATE SET turn_seq=excluded.turn_seq,receipt_id=excluded.receipt_id,
      kind=excluded.kind,canonical_name=excluded.canonical_name,human_handle=excluded.human_handle,standing=excluded.standing,
      place_id=excluded.place_id,parent_entity_id=excluded.parent_entity_id,parent_mode=excluded.parent_mode,deleted=excluded.deleted
    WHERE rpe_kernel_head_ptr.world_id=excluded.world_id`;

  for (const [realityId, changes] of Object.entries(Object.groupBy(revisions, v => v.realityId))) {
    const c = { ...cut, realityId }, states = changes!.map(v => v.entity), ids = states.map(v => v.entityId);
    if (states.some(s => s.kind === "place" || s.kind === "vehicle")) await validatePlaces(tx, c, ids);
    const [fault] = await tx`WITH RECURSIVE e AS (${pointers(tx, c)}), ancestors AS (${ancestors(tx, ids)})
      SELECT 'Containment cycle' AS reason FROM ancestors WHERE cycle
      UNION ALL SELECT 'Invalid physical parent' FROM e child LEFT JOIN e p ON p.entity_id=child.parent_entity_id
        WHERE NOT child.deleted AND child.parent_entity_id IS NOT NULL
          AND (child.entity_id=ANY(${ids}::text[]) OR child.parent_entity_id=ANY(${ids}::text[]))
          AND (p.entity_id IS NULL OR p.deleted OR p.kind NOT IN ('person','item','container','vehicle'))
      UNION ALL SELECT 'Invalid physical place' FROM e child LEFT JOIN e p ON p.entity_id=child.place_id
        WHERE NOT child.deleted AND child.parent_mode='at_place'
          AND (child.entity_id=ANY(${ids}::text[]) OR child.place_id=ANY(${ids}::text[]))
          AND (p.entity_id IS NULL OR p.deleted OR p.kind<>'place') LIMIT 1`;
    if (fault) throw new Error(fault.reason);
    const [full] = await tx`WITH RECURSIVE e AS (${effective(tx, c)}), ancestors AS (${ancestors(tx, ids)}),
      containers AS (SELECT DISTINCT a.entity_id AS root FROM ancestors a JOIN e USING(entity_id)
        WHERE e.state_json ? 'capacity'), ${loads(tx)}
      SELECT root FROM totals JOIN e ON e.entity_id=root
        WHERE mass>(state_json#>>'{capacity,massKg}')::float8 OR volume>(state_json#>>'{capacity,volumeL}')::float8 LIMIT 1`;
    if (full) throw new Error("Container capacity exceeded");

    // Keep immutable revision keys on untouched children. Only a moved
    // subtree gets local pointer overrides, even if its root was inherited.
    await tx`WITH RECURSIVE e AS (${pointers(tx, c)}), ancestors AS (${ancestors(tx, ids)}),
      moved AS (
        SELECT root AS id,place_id FROM ancestors WHERE parent_entity_id IS NULL
        UNION SELECT e.entity_id,m.place_id FROM moved m JOIN e ON e.parent_entity_id=m.id WHERE NOT e.deleted
      ) INSERT INTO rpe_v5.rpe_kernel_head_ptr(world_id,branch_id,reality_id,entity_id,turn_seq,receipt_id,kind,
        canonical_name,human_handle,standing,place_id,parent_entity_id,parent_mode,deleted)
        SELECT ${c.worldId},${c.branchId},${realityId},e.entity_id,e.turn_seq,e.receipt_id,e.kind,e.canonical_name,
          e.human_handle,e.standing,m.place_id,e.parent_entity_id,e.parent_mode,false
        FROM moved m JOIN e ON e.entity_id=m.id WHERE e.place_id IS DISTINCT FROM m.place_id
        ON CONFLICT(branch_id,reality_id,entity_id) DO UPDATE SET place_id=excluded.place_id
        WHERE rpe_kernel_head_ptr.world_id=excluded.world_id`;
  }
}

export function transferPhysicalEntity(sql: Database, q: WriteRequest & {
  entityId: string; physicalParent: PhysicalParentEdge; portalId?: string;
}) {
  return mutate(sql, q, "physical.transfer", async (tx, c) => {
    const state = await readState(tx, c, q.entityId);
    if (!state || state.presence === "away" || !["person", "container", "vehicle", "item"].includes(state.kind)) throw new Error("Not a physical entity");
    const edge = q.physicalParent;
    const physicalParent = edge.mode === "at_place"
      ? { ...edge, pose: await arrivalPose(tx, c, state, edge.pose, q.portalId) } : edge;
    const updated = { ...state, presence: "present" as const, physicalParent };
    await checkFootprint(tx, c, updated);
    return { after: { revisions: [revision(c, updated)] },
      targetPlaceId: edge.mode === "at_place" ? edge.pose.placeId : undefined };
  });
}

type Inspection = Omit<Scope, "asOfTurnSeq"> & { entityId: string };

export function inspectConservation(sql: Database, q: Inspection) {
  return "savepoint" in sql ? inspect(sql, q) : sql.begin("isolation level repeatable read read only", tx => inspect(tx, q));
}

async function inspect(sql: TransactionSql, q: Inspection) {
  const c = scopeAt(await branch(sql, q), q);
  // The last parent is the next key. Bound the recursion before computing
  // rollups, and keep the same cut through the final place and legal edges.
  const size = 200, rows: Row[] = [];
  let next: string | null = q.entityId;
  do {
    const page: Row[] = await sql`WITH RECURSIVE e AS (${effective(sql, c)}), ancestors AS (${ancestors(sql, [next], size)}),
      containers AS (SELECT entity_id AS root FROM ancestors), ${loads(sql)}
      SELECT a.entity_id,a.parent_entity_id,e.canonical_name,e.physical_parent,e.state_json->'capacity' AS capacity,
        coalesce(t.mass,0) AS mass,coalesce(t.volume,0) AS volume,p.canonical_name AS place_name,a.place_id
        FROM ancestors a JOIN e USING(entity_id) LEFT JOIN totals t ON t.root=a.entity_id
        LEFT JOIN e p ON p.entity_id=a.place_id AND a.parent_entity_id IS NULL ORDER BY cardinality(a.path) LIMIT ${size}`;
    if (!page.length) throw new Error("Entity not found");
    rows.push(...page);
    next = page.at(-1)!.parent_entity_id;
  } while (next !== null);
  const last = rows.at(-1)!;
  const breadcrumb = rows.slice(1).map(x => ({ entityId: x.entity_id as string, name: x.canonical_name as string }));
  if (last.place_id) breadcrumb.push({ entityId: last.place_id, name: last.place_name });
  const rollups = rows.map(x => ({ entityId: String(x.entity_id), massKg: Number(x.mass),
    volumeL: Number(x.volume), capacity: x.capacity ?? undefined }));
  const legalRelations = await relationsAt(sql, c, { rootEntityIds: [q.entityId],
    types: ["owned_by", "held_in_trust", "leased_to", "granted_use", "home_place", "borrowed_from"] });
  return { breadcrumb, rollups, legalRelations, physicalParent: rows[0].physical_parent as PhysicalParentEdge | null,
    pose: (last.physical_parent as Extract<PhysicalParentEdge, { mode: "at_place" }> | null)?.pose };
}
