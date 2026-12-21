// CORE §3.3 and §7.2. Traverse the visible, time-valid relationship graph independently of location.
import { arr, compile, num, obj, oneOf, opt, str } from "@earendil-works/pi-schema";
import { authorityGrantSchema, matchesAuthorityGrant, kernelValidators, type AuthorityGrant, type AuthorityGrantKind, type KernelRelation } from "../types";
import { effective, lineage, pageSize, readCut, realityAt, type Cut, type Database, type Scope } from "../cow/read";
import { mutate, type WriteRequest } from "../cow/write";

const office = compile(obj({
  officeTitle: str({ minLength: 1 }), authorityGrants: arr(authorityGrantSchema),
  delegatedFromEntityId: opt(str({ minLength: 1 })), validUntilClockMs: opt(num()),
}));
const borrowing = compile(obj({
  lenderEntityId: str({ minLength: 1 }), dueBackClockMs: opt(num()), permitScope: opt(oneOf(["all", "home_only"])),
}));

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
    SELECT DISTINCT ON (relation_id) r.* FROM rpe_v5.rpe_relation_rev r JOIN l USING(branch_id)
      WHERE world_id=${c.worldId} AND reality_id=${c.realityId} AND r.state_seq<=l.max_seq
      ${q.relationId ? sql`AND relation_id=${q.relationId}` : sql``}
      ${q.rootEntityIds && hops === 1 ? sql`AND relation_id IN (
        SELECT v.relation_id FROM rpe_v5.rpe_relation_rev v JOIN l s USING(branch_id)
          WHERE v.world_id=${c.worldId} AND v.reality_id=${c.realityId} AND v.state_seq<=s.max_seq
          AND (v.from_entity_id=ANY(${q.rootEntityIds}::text[]) OR v.to_entity_id=ANY(${q.rootEntityIds}::text[])))` : sql``}
      ORDER BY relation_id,l.ord DESC,state_seq DESC
    ), edges AS (SELECT * FROM latest WHERE NOT deleted
      ${q.relationId || allDates ? sql`` : sql`AND valid_from_clock_ms<=${clock} AND (valid_until_clock_ms IS NULL OR valid_until_clock_ms>${clock})`}
      ${q.publicOnly ? sql`AND visibility='public'` : sql``}
      ${q.types ? sql`AND relation_type=ANY(${q.types}::text[])` : sql``}),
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
    relationId: r.relation_id, type: r.relation_type, fromEntityId: r.from_entity_id, toEntityId: r.to_entity_id,
    attributes: r.attributes_jsonb, visibility: r.visibility, validFromClockMs: r.valid_from_clock_ms,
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
    const wiki = e.toEntityId.startsWith("wiki:");
    if (wiki && !/^wiki:[\p{L}\p{N}][\p{L}\p{N}._-]*$/u.test(e.toEntityId)) throw new Error("Invalid Wiki slug");
    const ids = [...new Set(wiki ? [e.fromEntityId] : [e.fromEntityId, e.toEntityId])];
    const rows = await tx`SELECT entity_id,kind FROM (${effective(tx, c)}) e
      WHERE NOT deleted AND entity_id=ANY(${ids}::text[]) LIMIT ${ids.length}`;
    if (rows.length !== ids.length) throw new Error("Relation endpoint missing");
    const kind = (id: string) => rows.find(x => x.entity_id === id)?.kind;
    const a = e.attributes;
    if (e.type === "holds_office_in" && (kind(e.fromEntityId) !== "person" || kind(e.toEntityId) !== "collective" ||
        !office.check(a) || !a.officeTitle.trim() || (a.validUntilClockMs != null && a.validUntilClockMs <= e.validFromClockMs))) {
      throw new Error("Invalid office or authority grants");
    }
    if (e.type === "borrowed_from" && (!["item", "vehicle"].includes(kind(e.fromEntityId)) || wiki ||
        !borrowing.check(a) || a.lenderEntityId !== e.toEntityId)) throw new Error("Invalid borrowing terms");
    const [old] = await relationsAt(tx, c, { relationId: e.relationId });
    return { before: { relations: [old ?? { ...e, deleted: true }] }, after: { relations: [e] },
      targetEntityIds: [...ids, ...(old ? [old.fromEntityId, old.toEntityId] : [])] };
  });
}

export async function listAuthorityGrantsForActor(sql: Database, cut: Cut, actorId: string, clockMs?: number) {
  const clock = clockMs ?? (await realityAt(sql, cut))?.clockEpochMs;
  if (clock == null) throw new Error("Unknown reality");
  const grants: AuthorityGrant[] = [];
  let cursor: string | undefined;
  for (;;) {
    const rows = await relationsAt(sql, cut, { rootEntityIds: [actorId], types: ["holds_office_in"], clockMs: clock, cursor, limit: 200 });
    for (const edge of rows) {
      const a = edge.attributes;
      if (edge.fromEntityId === actorId && office.check(a) && (a.validUntilClockMs == null || clock < a.validUntilClockMs)) {
        grants.push(...a.authorityGrants);
      }
    }
    if (rows.length < 200) return grants;
    cursor = rows.at(-1)!.relationId;
  }
}

export async function hasCollectiveAuthority(sql: Database, cut: Cut, actorId: string, grantKind: AuthorityGrantKind,
  scopeEntityId?: string, clockMs?: number) {
  const authorityGrants = await listAuthorityGrantsForActor(sql, cut, actorId, clockMs);
  return matchesAuthorityGrant({ authorityGrants }, grantKind, scopeEntityId);
}
