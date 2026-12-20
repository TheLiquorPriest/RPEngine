// CORE §3.3 and §7.2. Traverse the visible, time-valid relationship graph independently of location.
import { kernelValidators, type KernelRelation } from "../types";
import { effective, lineage, pageSize, readCut, realityAt, type Cut, type Database, type Scope } from "../cow/read";
import { mutate, type WriteRequest } from "../cow/write";

interface Filter {
  rootEntityIds?: string[]; types?: string[]; hops?: number; clockMs?: number; publicOnly?: boolean;
  cursor?: string; limit?: number; relationId?: string;
}
export async function relationsAt(sql: Database, c: Cut, q: Filter, allDates = false) {
  const hops = q.hops ?? 1;
  if (!Number.isSafeInteger(hops) || hops < 1) throw new Error("Invalid hop count");
  const clock = q.clockMs ?? (await realityAt(sql, c))?.clockEpochMs;
  if (clock == null) throw new Error("Unknown reality");
  const rows = await sql`WITH RECURSIVE l AS (${lineage(sql, c)}), latest AS (
    SELECT DISTINCT ON (relation_id) r.* FROM rpe_v5.rpe_entity_relation r JOIN l USING(branch_id)
      WHERE world_id=${c.worldId} AND reality_id=${c.realityId} AND r.turn_seq<=l.max_seq
      ${q.relationId ? sql`AND relation_id=${q.relationId}` : sql``}
      ORDER BY relation_id,l.ord DESC,turn_seq DESC
    ), edges AS (SELECT * FROM latest WHERE NOT deleted
      ${q.relationId || allDates ? sql`` : sql`AND valid_from_clock_ms<=${clock} AND (valid_until_clock_ms IS NULL OR valid_until_clock_ms>${clock})`}
      ${q.publicOnly ? sql`AND visibility='public'` : sql``}
      ${q.types ? sql`AND type=ANY(${q.types}::text[])` : sql``}),
    walk(frontier,visited,depth) AS (
      SELECT ${q.rootEntityIds ?? []}::text[],ARRAY[]::text[],0
      UNION ALL SELECT step.ids,w.visited||w.frontier,w.depth+1 FROM walk w
        CROSS JOIN LATERAL (SELECT ARRAY(SELECT DISTINCT id FROM edges e,
          LATERAL unnest(ARRAY[e.from_entity_id,e.to_entity_id]) id
          WHERE (e.from_entity_id=ANY(w.frontier) OR e.to_entity_id=ANY(w.frontier))
            AND NOT id=ANY(w.visited||w.frontier)) AS ids) step
        WHERE w.depth+1<${hops} AND cardinality(w.frontier)>0
    ) SELECT * FROM edges e WHERE relation_id>${q.cursor ?? ""}
      ${q.rootEntityIds ? sql`AND EXISTS(SELECT FROM walk w WHERE e.from_entity_id=ANY(w.frontier) OR e.to_entity_id=ANY(w.frontier))` : sql``}
      ORDER BY relation_id LIMIT ${pageSize(q.limit)}`;
  return rows.map((r): KernelRelation => ({
    relationId: r.relation_id, type: r.type, fromEntityId: r.from_entity_id, toEntityId: r.to_entity_id,
    attributes: r.attributes, visibility: r.visibility, validFromClockMs: r.valid_from_clock_ms,
    ...(r.valid_until_clock_ms != null && { validUntilClockMs: r.valid_until_clock_ms }),
  }));
}

export async function queryRelations(sql: Database, q: Scope & Filter) {
  return relationsAt(sql, await readCut(sql, q), q);
}

export function upsertRelation(sql: Database, q: WriteRequest & { relation: KernelRelation }) {
  return mutate(sql, q, "relation.upsert", async (tx, c) => {
    const e = q.relation;
    if (!kernelValidators.kernelRelation.check(e) || !e.relationId ||
        e.validUntilClockMs != null && e.validUntilClockMs <= e.validFromClockMs) throw new Error("Invalid relation");
    const ids = [...new Set([e.fromEntityId, e.toEntityId])];
    const rows = await tx`SELECT entity_id FROM (${effective(tx, c)}) e
      WHERE NOT deleted AND entity_id=ANY(${ids}::text[]) LIMIT ${ids.length}`;
    if (rows.length !== ids.length) throw new Error("Relation endpoint missing");
    const [old] = await relationsAt(tx, c, { relationId: e.relationId });
    return { before: { relations: [old ?? { ...e, deleted: true }] }, after: { relations: [e] },
      targetEntityIds: [...ids, ...(old ? [old.fromEntityId, old.toEntityId] : [])] };
  });
}
