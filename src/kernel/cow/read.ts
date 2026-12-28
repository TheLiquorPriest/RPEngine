// CORE §2.1, §3.2–3.3 and API §1.3, 4. Read frozen branch cuts, never a parent's moving head.
import type { Sql, TransactionSql, Row, Fragment } from "postgres";
import { normalizeCharacterGender, type CharacterGender } from "../types";
import type { RealityHeader, VttTurnMode, CompetenceEnvelope, EntityKind, EntityStanding, KernelEntity, PhysicalParentEdge,
  PhysicalScalars, KeysetPageAsk, KeysetPageReply, SovereigntyProfile } from "../types";

export type Database = Sql | TransactionSql;
export function atomic<T>(sql: Database, fn: (tx: TransactionSql) => Promise<T>) {
  return "savepoint" in sql ? sql.savepoint(fn) : sql.begin(fn);
}
export interface BranchKey { worldId: string; branchId: string }
export interface Scope extends BranchKey { realityId?: string; asOfStateSeq?: number; asOfTurnSeq?: number }
export interface Slice { branchId: string; fromStateSeq: number; maxStateSeq: number }
export interface BranchHeader extends BranchKey {
  label: string; parentBranchId: string | null; forkStateSeq: number | null; forkTurnSeq: number | null;
  headSeq: number; headTurnSeq: number; contextHorizonTurnSeq: number;
  sceneFocalizerActorId: string | null; vttTurnMode: VttTurnMode;
  lineagePath: string; ancestry: Slice[]; baseSnapshotId: string | null; pinned: boolean;
  disposition: "live" | "rehearsal" | "promoted" | "archived" | "discarded";
  activeRealityId: string; sovereigntyProfile: SovereigntyProfile; rphSessionId: string;
}
export type PlaceLevel = "region" | "settlement" | "property" | "building" | "floor" | "room" | "zone";
export interface EntityState extends KernelEntity {
  physicalParent?: PhysicalParentEdge;
  physical?: PhysicalScalars;
  capacity?: { massKg?: number; volumeL?: number };
  competence?: CompetenceEnvelope;
  place?: { level: PlaceLevel; parentPlaceIds: string[]; mobileFrameEntityId?: string };
  presence?: "present" | "away";
  seatIds?: string[];
  appearances?: number;
  mergedIntoEntityId?: string;
  attributes?: Record<string, unknown>;
  deleted?: boolean;
}
export interface EntityHead extends EntityState {
  realityId: string; stateSeq: number; literaryTurnSeq: number | null; turnSeq: number; receiptId: string; placeId: string | null;
}
// CORE §17.4. The current field wins over stale legacy cues. Old archives
// and receipt preimages can re-enter circulation after startup hygiene.
export function storedCharacterGender(gender: unknown, legacy: unknown): CharacterGender {
  return gender === "male" || gender === "female" ? gender : normalizeCharacterGender(gender, legacy);
}
export function hydrateEntity(state: EntityState & { pronouns?: unknown }): EntityState {
  const { gender, kind } = state;
  const valid = gender === "male" || gender === "female";
  if (!("pronouns" in state) && (kind === "person" ? valid : !("gender" in state))) return state;
  const { pronouns, gender: raw, ...rest } = state;
  return kind === "person" ? { ...rest, gender: storedCharacterGender(raw, pronouns) } : rest;
}
export interface EntityQuery extends BranchKey, KeysetPageAsk {
  entityId?: string; kind?: EntityKind; standing?: EntityStanding; placeId?: string; q?: string;
}
export const json = (sql: Database, value: unknown) => sql`${JSON.stringify(value)}::text::jsonb`;
export function pageSize(limit = 50) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw new RangeError("Invalid page size");
  return limit;
}
export function branchHeader(row: Row): BranchHeader {
  return {
    worldId: row.world_id, branchId: row.branch_id, label: row.label, parentBranchId: row.parent_branch_id,
    forkStateSeq: row.fork_state_seq == null ? null : Number(row.fork_state_seq),
    headTurnSeq: Number(row.head_turn_seq), contextHorizonTurnSeq: Number(row.context_horizon_turn_seq),
    sceneFocalizerActorId: row.scene_focalizer_actor_id, vttTurnMode: row.vtt_turn_mode,
    forkTurnSeq: row.fork_turn_seq == null ? null : Number(row.fork_turn_seq), headSeq: Number(row.head_seq),
    lineagePath: row.lineage_path, ancestry: row.ancestry, baseSnapshotId: row.base_snapshot_id,
    disposition: row.disposition, activeRealityId: row.active_reality_id, pinned: row.pinned,
    sovereigntyProfile: row.sovereignty_profile, rphSessionId: row.rph_session_id,
  };
}
export async function branch(sql: Database, q: BranchKey) {
  const [row] = await sql`SELECT * FROM rpe_v5.rpe_branch WHERE world_id=${q.worldId}
    AND branch_id=${q.branchId} AND disposition <> 'discarded' LIMIT 1`;
  if (!row) throw new Error("Branch not found");
  return branchHeader(row);
}

export function scopeAt(header: BranchHeader, q: Scope) {
  const seq = q.asOfStateSeq ?? header.headSeq;
  const turn = q.asOfTurnSeq ?? header.headTurnSeq;
  if (!Number.isSafeInteger(seq) || seq < 0 || seq > header.headSeq) throw new RangeError("Invalid state");
  if (!Number.isSafeInteger(turn) || turn < 0) throw new RangeError("Invalid turn");
  return { ...header, seq, asOfStateSeq: seq, asOfTurnSeq: turn, literaryTurnSeq: null as number | null,
    realityId: q.realityId ?? header.activeRealityId, historical: q.asOfStateSeq !== undefined || q.asOfTurnSeq !== undefined };
}
export type Cut = ReturnType<typeof scopeAt>;

// Non-entity projections also need cuts predating a base. A snapshot retains its frozen
// slice directory, not copies of mutable projection rows.
export function lineage(sql: Database, cut: Cut) {
  return sql`SELECT elem->>'branchId' AS branch_id, max(LEAST((elem->>'maxStateSeq')::bigint, ${cut.seq})) AS max_seq,
      max(ord) AS ord FROM jsonb_array_elements(
        ${cut.baseSnapshotId ? sql`(SELECT payload_jsonb->'slices' FROM rpe_v5.rpe_branch_snapshot
          WHERE snapshot_id=${cut.baseSnapshotId}) ||` : sql``}
        ${json(sql, [...cut.ancestry, { branchId: cut.branchId, fromStateSeq: cut.forkStateSeq ?? 0, maxStateSeq: cut.seq }])}
      ) WITH ORDINALITY AS t(elem,ord) WHERE (elem->>'fromStateSeq')::bigint <= ${cut.seq}
      GROUP BY elem->>'branchId'`;
}

// A literary turn can be numbered well below the branch revision that
// committed it. Use the turn key for the seek and the take for the cutoff.
function turnInSlice(sql: Database, worldId: string, branchId: Fragment, stop: Fragment, turnSeq?: number) {
  return sql`SELECT t.branch_id,t.turn_seq,t.active_take_id,t.phase_b1_status,t.phase_b2_status,
      k.provenance->>'seat' AS seat,case
        when t.phase_b2_status='settled' and (k.provenance->>'settledStateSeq')::bigint<=${stop}
          and not exists (select 1 from rpe_v5.rpe_chronicle_turn n where n.world_id=t.world_id
            and n.branch_id=t.branch_id and n.turn_seq>t.turn_seq and n.committed_state_seq<=(k.provenance->>'settledStateSeq')::bigint)
        then greatest((k.provenance->>'settledStateSeq')::bigint,k.post_turn_state_seq,t.committed_state_seq)
        else coalesce(nullif(k.post_turn_state_seq,0),t.committed_state_seq) end AS state_seq
    FROM rpe_v5.rpe_chronicle_turn t LEFT JOIN rpe_v5.rpe_chronicle_take k
      ON k.world_id=t.world_id AND k.branch_id=t.branch_id AND k.turn_seq=t.turn_seq AND k.take_id=t.active_take_id
    WHERE t.world_id=${worldId} AND t.branch_id=${branchId}
      ${turnSeq == null ? sql`` : sql`AND t.turn_seq=${turnSeq}`}
      AND coalesce(nullif(k.post_turn_state_seq,0),t.committed_state_seq) IS NOT NULL
      AND coalesce(nullif(k.post_turn_state_seq,0),t.committed_state_seq)<=${stop}
    ORDER BY t.turn_seq DESC LIMIT 1`;
}

export function visibleTurn(sql: Database, c: Cut, turnSeq?: number) {
  return sql`SELECT candidate.* FROM (${lineage(sql, c)}) l CROSS JOIN LATERAL (
      ${turnInSlice(sql, c.worldId, sql`l.branch_id`, sql`l.max_seq`, turnSeq)}
    ) candidate ORDER BY candidate.turn_seq DESC,l.ord DESC LIMIT 1`;
}

// Resolve a horizon before filtering on kind, deletion or discovery. A child
// revision can withdraw a quest from a seat without revealing the old one.
export function storyRevisions(sql: Database, c: Cut, query: { cursor?: string; horizonId?: string } = {}) {
  return sql`SELECT DISTINCT ON (h.horizon_id) h.*
    FROM (${lineage(sql, c)}) l JOIN rpe_v5.rpe_story_horizon h USING(branch_id)
    WHERE h.world_id=${c.worldId} AND h.reality_id=${c.realityId} AND h.state_seq<=l.max_seq
      ${query.horizonId ? sql`AND h.horizon_id=${query.horizonId}` : sql`AND h.horizon_id>${query.cursor ?? ""}`}
    ORDER BY h.horizon_id,l.ord DESC,h.state_seq DESC`;
}

// If time precedes this checkpoint, use the directory of the last checkpoint
// at or before the requested time. No receipt replay or recursive snapshot walk.
export async function slicesAt(sql: Database, header: BranchHeader, seq: number) {
  const self = { branchId: header.branchId, fromStateSeq: header.forkStateSeq ?? 0, maxStateSeq: seq };
  let slices = [...header.ancestry, self], base = header.baseSnapshotId;
  if (base) {
    const [row] = await sql`SELECT at_state_seq, CASE WHEN at_state_seq > ${seq}
      THEN payload_jsonb->'slices' END AS earlier FROM rpe_v5.rpe_branch_snapshot WHERE snapshot_id=${base} LIMIT 1`;
    if (row.earlier) {
      slices = [...row.earlier, ...slices];
      const [previous] = await sql`SELECT snapshot_id, at_state_seq, branch_id FROM rpe_v5.rpe_branch_snapshot
        WHERE world_id=${header.worldId} AND branch_id IN (SELECT value->>'branchId' FROM jsonb_array_elements(${json(sql, slices)})
          WHERE (value->>'fromStateSeq')::bigint <= ${seq} AND at_state_seq <= (value->>'maxStateSeq')::bigint)
          AND at_state_seq <= ${seq} ORDER BY at_state_seq DESC, created_at DESC LIMIT 1`;
      base = previous?.snapshot_id ?? null;
      if (previous) slices = slices.slice(slices.findIndex(s => s.branchId === previous.branch_id));
    }
  }
  const directory = new Map<string, Slice>();
  for (const s of slices) {
    if (s.fromStateSeq <= seq) directory.set(s.branchId, { ...s, maxStateSeq: Math.min(s.maxStateSeq, seq) });
  }
  const ancestry = [...directory.values()];
  return { ancestry, base };
}

export async function readCut(sql: Database, q: Scope) {
  const header = await branch(sql, q);
  let asOfStateSeq = q.asOfStateSeq;
  if (q.asOfTurnSeq !== undefined && asOfStateSeq === undefined) {
    if (!Number.isSafeInteger(q.asOfTurnSeq) || q.asOfTurnSeq < 0) throw new RangeError("Invalid turn");
    const [turn] = await visibleTurn(sql, scopeAt(header, header), q.asOfTurnSeq);
    if (!turn && q.asOfTurnSeq !== 0) throw new RangeError("Invalid turn");
    asOfStateSeq = Number(turn?.state_seq ?? 0);
  }
  const c = scopeAt(header, { ...q, asOfStateSeq });
  if (c.seq !== header.headSeq && q.asOfTurnSeq == null) {
    const [turn] = await visibleTurn(sql, c);
    c.asOfTurnSeq = Number(turn?.turn_seq ?? 0);
  }
  if (c.historical && c.baseSnapshotId) {
    const { ancestry, base } = await slicesAt(sql, c, c.seq);
    c.ancestry = ancestry.filter(s => s.branchId !== c.branchId);
    c.baseSnapshotId = base;
  }
  if (c.historical && q.realityId == null && c.seq !== c.headSeq) c.realityId = await activeAt(sql, c);
  return c;
}

// Kind is immutable across revisions (capture in write.ts). Kind queries seek
// live pointers, but a fork's tombstones must still shadow its inherited keys.
export function effective(sql: Database, c: Cut, filter: boolean | { kind?: EntityKind } = false, onlyId?: string) {
  const allRealities = filter === true;
  const kind = typeof filter === "object" ? filter.kind : undefined;
  const reality = allRealities ? sql`` : sql`AND r.reality_id=${c.realityId}`;
  const entity = onlyId == null ? sql`` : sql`AND r.entity_id=${onlyId}`;
  const local = sql`SELECT p.reality_id,p.entity_id,p.state_seq,p.literary_turn_seq,p.alive_or_intact,p.receipt_id,p.kind,p.canonical_name,p.human_handle,
      p.standing,p.deleted,p.place_id,p.parent_entity_id,p.parent_mode,r.state_json,r.physical_parent,
      r.branch_id AS source_branch
    FROM rpe_v5.rpe_kernel_head_ptr p
    JOIN LATERAL (SELECT state_json,physical_parent,branch_id FROM rpe_v5.rpe_entity_rev r WHERE r.world_id=p.world_id AND r.receipt_id=p.receipt_id
      AND r.reality_id=p.reality_id AND r.entity_id=p.entity_id AND r.state_seq=p.state_seq LIMIT 1) r ON true
    WHERE p.branch_id=${c.branchId} AND p.world_id=${c.worldId}
      ${kind ? sql`AND p.kind=${kind} AND NOT p.deleted` : sql``}
      ${allRealities ? sql`` : sql`AND p.reality_id=${c.realityId}`}
      ${onlyId == null ? sql`` : sql`AND p.entity_id=${onlyId}`}`;
  if (!c.historical && !c.parentBranchId) return local;
  const slices = c.historical ? [...c.ancestry, { branchId: c.branchId, fromStateSeq: c.forkStateSeq ?? 0, maxStateSeq: c.seq }] : c.ancestry;
  const inherited = sql`WITH lineage AS (
      SELECT ord,elem->>'branchId' AS branch_id,LEAST((elem->>'maxStateSeq')::bigint,${c.seq}) AS max_seq
      FROM jsonb_array_elements(${json(sql, slices)}) WITH ORDINALITY AS t(elem,ord)
      WHERE (elem->>'fromStateSeq')::bigint <= ${c.seq}
    ), ranked AS (
      SELECT DISTINCT ON (r.entity_id,r.reality_id) r.* FROM (
        SELECT rev.*,l.ord FROM lineage l JOIN rpe_v5.rpe_entity_rev rev ON rev.world_id=${c.worldId}
          AND rev.branch_id=l.branch_id AND rev.state_seq<=l.max_seq
          ${kind ? sql`AND rev.kind=${kind}` : sql``}
          ${c.baseSnapshotId ? sql`AND rev.state_seq>(SELECT at_state_seq FROM rpe_v5.rpe_branch_snapshot
            WHERE snapshot_id=${c.baseSnapshotId})` : sql``}
        ${c.baseSnapshotId ? sql`UNION ALL
          SELECT rev.*,0::bigint FROM rpe_v5.rpe_branch_snapshot s,
            LATERAL jsonb_array_elements(s.payload_jsonb->'keys') AS j
            JOIN rpe_v5.rpe_entity_rev rev ON rev.world_id=${c.worldId} AND rev.branch_id=j->>0
              AND rev.reality_id=j->>1 AND rev.entity_id=j->>2 AND rev.state_seq=(j->>3)::bigint
              ${kind ? sql`AND rev.kind=${kind}` : sql``}
          WHERE s.snapshot_id=${c.baseSnapshotId} AND s.world_id=${c.worldId}` : sql``}
      ) r WHERE true ${reality} ${entity}
      ORDER BY r.entity_id,r.reality_id,r.ord DESC,r.state_seq DESC
    ) SELECT reality_id,entity_id,state_seq,literary_turn_seq,alive_or_intact,receipt_id,kind,canonical_name,human_handle,standing,deleted,
      physical_parent#>>'{pose,placeId}' AS place_id,
      COALESCE(physical_parent->>'parentEntityId',physical_parent->>'surfaceEntityId',physical_parent->>'hostEntityId')
        AS parent_entity_id,physical_parent->>'mode' AS parent_mode,state_json,physical_parent,branch_id AS source_branch
      FROM ranked ${kind ? sql`WHERE NOT deleted` : sql``}`;
  if (c.historical) return inherited;
  if (kind) return sql`${local} UNION ALL SELECT i.* FROM (${inherited}) i
    WHERE NOT EXISTS (SELECT FROM rpe_v5.rpe_kernel_head_ptr p WHERE p.world_id=${c.worldId}
      AND p.branch_id=${c.branchId} AND p.reality_id=i.reality_id AND p.entity_id=i.entity_id)`;
  return sql`WITH own AS (${local}) SELECT * FROM own UNION ALL SELECT i.* FROM (${inherited}) i
    WHERE NOT EXISTS (SELECT FROM own o WHERE o.entity_id=i.entity_id AND o.reality_id=i.reality_id)`;
}

export function located(sql: Database, c: Cut) {
  if (!c.parentBranchId && !c.historical) return effective(sql, c);
  return sql`WITH RECURSIVE e AS (${effective(sql, c)}), tree AS (
    SELECT entity_id,place_id FROM e WHERE parent_entity_id IS NULL AND NOT deleted
    UNION ALL SELECT e.entity_id,t.place_id FROM e JOIN tree t ON e.parent_entity_id=t.entity_id WHERE NOT e.deleted
  ) SELECT e.*,tree.place_id AS resolved_place_id FROM e LEFT JOIN tree USING(entity_id)`;
}

// In the common case the inherited pointers are still current. Mask every
// overridden id (including tombstones and moves out of the requested room)
// before selecting a page. Check all cutoffs in the same statement, so a
// concurrent parent edit can only force the frozen revision path.
function liveFork(sql: Database, c: Cut, q: EntityQuery) {
  const ids = [...c.ancestry.map(a => a.branchId), c.branchId];
  return sql`WITH layers AS (
    SELECT id,ord FROM unnest(${ids}::text[]) WITH ORDINALITY AS t(id,ord)
  ), changed AS (
    SELECT EXISTS(SELECT FROM jsonb_array_elements(${json(sql, c.ancestry)}) a
      JOIN rpe_v5.rpe_branch b ON b.world_id=${c.worldId} AND b.branch_id=a->>'branchId'
      WHERE b.head_seq>(a->>'maxStateSeq')::bigint) AS stale
  ), candidates AS (
    SELECT p.entity_id,p.state_seq,p.receipt_id,p.place_id,p.kind,p.standing,p.canonical_name,p.human_handle,l.ord
      FROM layers l JOIN rpe_v5.rpe_kernel_head_ptr p ON p.branch_id=l.id
      WHERE p.world_id=${c.worldId} AND p.reality_id=${c.realityId} AND NOT p.deleted
    ${c.baseSnapshotId ? sql`UNION ALL
      SELECT j->>2,(j->>3)::bigint,(j->>4)::uuid,j->>5,j->>6,j->>7,j->>8,j->>9,0::bigint
      FROM rpe_v5.rpe_branch_snapshot s, jsonb_array_elements(s.payload_jsonb->'keys') j
      WHERE s.snapshot_id=${c.baseSnapshotId} AND j->>1=${c.realityId}` : sql``}
  ), page AS (
    SELECT v.* FROM candidates v WHERE NOT (SELECT stale FROM changed) ${filters(sql, q)}
      AND NOT EXISTS(SELECT FROM layers newer JOIN rpe_v5.rpe_kernel_head_ptr n ON n.branch_id=newer.id
        WHERE newer.ord>v.ord AND n.reality_id=${c.realityId} AND n.entity_id=v.entity_id AND n.world_id=${c.worldId})
      ORDER BY v.entity_id LIMIT ${pageSize(q.limit) + 1}
  ) SELECT r.state_json,v.receipt_id,v.state_seq,r.literary_turn_seq,v.entity_id,v.place_id AS location,false AS stale
    FROM page v
    JOIN LATERAL (SELECT state_json,literary_turn_seq FROM rpe_v5.rpe_entity_rev er WHERE er.world_id=${c.worldId}
      AND er.receipt_id=v.receipt_id AND er.reality_id=${c.realityId} AND er.entity_id=v.entity_id
      AND er.state_seq=v.state_seq LIMIT 1) r ON true
    UNION ALL SELECT NULL,NULL,NULL,NULL,NULL,NULL,true WHERE (SELECT stale FROM changed)
    ORDER BY entity_id LIMIT ${pageSize(q.limit) + 1}`;
}

// A parent has moved past its fork point. Only pointers newer than their
// cutoff need an indexed predecessor lookup. Never refold the ancestor's
// receipt history or fetch full revision payloads for unselected entities.
// Children retain their revision key when carried, so derive their location
// from the winning parent edges, not the parent's current room.
function divergedFork(sql: Database, c: Cut, q: EntityQuery) {
  const slices = [...c.ancestry, { branchId: c.branchId, maxStateSeq: c.seq }];
  return sql`WITH RECURSIVE layers AS (
    SELECT a->>'branchId' AS id,(a->>'maxStateSeq')::bigint AS seq,ord
    FROM jsonb_array_elements(${json(sql, slices)}) WITH ORDINALITY AS t(a,ord)
  ), pointers AS (
    SELECT p.entity_id,p.state_seq,p.receipt_id,p.place_id,p.parent_entity_id,p.kind,p.standing,
      p.canonical_name,p.human_handle,p.deleted,l.ord,l.seq,l.id
    FROM layers l JOIN rpe_v5.rpe_kernel_head_ptr p ON p.branch_id=l.id
    WHERE p.world_id=${c.worldId} AND p.reality_id=${c.realityId}
  ), candidates AS (
    SELECT entity_id,state_seq,receipt_id,place_id,parent_entity_id,kind,standing,canonical_name,human_handle,deleted,ord
      FROM pointers WHERE state_seq<=seq
    UNION ALL
    SELECT r.entity_id,r.state_seq,r.receipt_id,r.physical_parent#>>'{pose,placeId}',
      coalesce(r.physical_parent->>'parentEntityId',r.physical_parent->>'surfaceEntityId',r.physical_parent->>'hostEntityId'),
      r.kind,r.standing,r.canonical_name,r.human_handle,r.deleted,p.ord
    FROM pointers p JOIN LATERAL (SELECT * FROM rpe_v5.rpe_entity_rev v
      WHERE v.world_id=${c.worldId} AND v.branch_id=p.id AND v.reality_id=${c.realityId}
        AND v.entity_id=p.entity_id AND v.state_seq<=p.seq ORDER BY v.state_seq DESC LIMIT 1) r ON true
    WHERE p.state_seq>p.seq
    ${c.baseSnapshotId ? sql`UNION ALL
      SELECT j->>2,(j->>3)::bigint,(j->>4)::uuid,j->>5,j->>10,j->>6,j->>7,j->>8,j->>9,false,0::bigint
      FROM rpe_v5.rpe_branch_snapshot s, jsonb_array_elements(s.payload_jsonb->'keys') j
      WHERE s.snapshot_id=${c.baseSnapshotId} AND j->>1=${c.realityId}` : sql``}
  ), latest AS (
    SELECT DISTINCT ON (entity_id) * FROM candidates ORDER BY entity_id,ord DESC
  ), nested AS (
    SELECT entity_id,place_id FROM latest WHERE parent_entity_id IS NULL AND NOT deleted
      ${q.placeId ? sql`AND place_id=${q.placeId}` : sql``}
    UNION ALL SELECT e.entity_id,p.place_id FROM latest e JOIN nested p ON e.parent_entity_id=p.entity_id
      WHERE e.parent_entity_id IS NOT NULL AND NOT e.deleted
  ), page AS (
    SELECT * FROM (SELECT e.*,n.place_id AS resolved_place_id
      FROM latest e JOIN nested n USING(entity_id)) v
    WHERE NOT deleted ${filters(sql, q, true)} ORDER BY entity_id LIMIT ${pageSize(q.limit) + 1}
  ) SELECT r.state_json,v.receipt_id,v.state_seq,r.literary_turn_seq,v.entity_id,v.resolved_place_id AS location,false AS stale
    FROM page v
    JOIN LATERAL (SELECT state_json,literary_turn_seq FROM rpe_v5.rpe_entity_rev er WHERE er.world_id=${c.worldId}
      AND er.receipt_id=v.receipt_id AND er.reality_id=${c.realityId} AND er.entity_id=v.entity_id
      AND er.state_seq=v.state_seq LIMIT 1) r ON true ORDER BY v.entity_id LIMIT ${pageSize(q.limit) + 1}`;
}

function filters(sql: Database, q: EntityQuery, transitive = false) {
  const query = q.q && "%" + q.q.replace(/[\\%_]/g, ch => "\\" + ch) + "%";
  return sql`${q.entityId == null ? sql`` : sql`AND entity_id=${q.entityId}`}
    ${q.cursor == null ? sql`` : sql`AND entity_id>${q.cursor}`}
    ${q.kind ? sql`AND kind=${q.kind}` : sql``}
    ${q.standing ? sql`AND standing=${q.standing}` : sql``}
    ${q.placeId ? sql`AND ${sql(transitive ? "resolved_place_id" : "place_id")}=${q.placeId}` : sql``}
    ${query ? sql`AND (canonical_name ILIKE ${query} OR human_handle ILIKE ${query})` : sql``}`;
}

// Bound the actual wire payload before the driver parses any JSON. The
// sentinel row only carries its key, and supplies the continuation cursor.
function bounded(sql: Database, limit: number, select: ReturnType<typeof liveFork>) {
  return sql`WITH page AS (${select}), sized AS (
    SELECT *,sum(octet_length(state_json::text)+128+coalesce(octet_length(location),0))
      OVER (ORDER BY entity_id) AS total FROM page
  ) SELECT receipt_id,state_seq,literary_turn_seq,entity_id,location,stale,
    CASE WHEN total <= 261120 THEN state_json END AS state_json FROM sized ORDER BY entity_id LIMIT ${limit + 1}`;
}

export function entityPage(sql: Database, q: EntityQuery): Promise<KeysetPageReply<EntityHead>> {
  // Bind the header, active reality and page to the same database snapshot.
  return "savepoint" in sql ? readPage(sql, q) : sql.begin("isolation level repeatable read read only", tx => readPage(tx, q));
}

async function readPage(sql: Database, q: EntityQuery): Promise<KeysetPageReply<EntityHead>> {
  const c = await readCut(sql, q);
  const limit = pageSize(q.limit);
  const fast = c.parentBranchId && !c.historical ? await bounded(sql, limit, liveFork(sql, c, q)) : undefined;
  const recursive = !!c.parentBranchId || c.historical;
  const rows = fast ? (fast[0]?.stale ? await bounded(sql, limit, divergedFork(sql, c, q)) : fast)
    : await bounded(sql, limit, sql`SELECT state_json,receipt_id,state_seq,literary_turn_seq,entity_id,
    ${sql(recursive ? "resolved_place_id" : "place_id")} AS location,false AS stale
    FROM (${located(sql, c)}) v WHERE NOT deleted ${filters(sql, q, recursive)}
    ORDER BY entity_id LIMIT ${limit + 1}`);
  const items: EntityHead[] = [];
  for (const r of rows) {
    if (items.length === limit) break;
    if (r.state_json == null) {
      if (!items.length) throw new RangeError("Entity exceeds the read plane budget");
      break;
    }
    const item = { ...hydrateEntity(r.state_json), placeId: r.location, realityId: c.realityId, stateSeq: Number(r.state_seq),
      literaryTurnSeq: r.literary_turn_seq == null ? null : Number(r.literary_turn_seq),
      turnSeq: Number(r.literary_turn_seq ?? 0), receiptId: r.receipt_id };
    items.push(item);
  }
  return { items, nextCursor: rows.length > items.length ? items.at(-1)!.entityId : null,
    asOfStateSeq: c.seq, asOfTurnSeq: c.asOfTurnSeq, realityId: c.realityId };
}

export async function resolveEntitiesAsOf(sql: Database, query: EntityQuery) {
  return (await entityPage(sql, query)).items;
}

export async function readState(sql: Database, cut: Cut, entityId: string): Promise<EntityState | undefined> {
  const [r] = await sql`SELECT state_json FROM (${effective(sql, cut, false, entityId)}) e WHERE NOT deleted LIMIT 1`;
  return r && hydrateEntity(r.state_json);
}

// Persona reads need only the character's identity, even for a large imported record.
export async function readCharacterGender(sql: Database, cut: Cut, entityId: string) {
  const [row] = await sql`SELECT state_json->>'gender' gender, state_json->'pronouns' legacy
    FROM (${effective(sql, cut, {kind:"person"}, entityId)}) e WHERE NOT deleted LIMIT 1`;
  if (!row) return;
  return storedCharacterGender(row.gender, row.legacy);
}

export function headers(sql: Database, c: Cut) {
  // Reality edits carry their preimage in receipts. A played turn advances
  // the active clock directly, so its startClock wins if it happened first.
  // Seek just past the last visible turn only when the source has moved.
  return sql`WITH l AS (${lineage(sql, c)}), candidates AS (
      SELECT DISTINCT ON (h.reality_id) h.reality_id,h.branch_id,l.max_seq,h.label,h.source_kind,h.source_world_id,
        h.source_revision_id,h.source_turn_seq,h.clock_epoch_ms,h.clock_rate_ratio,h.active_scene,h.linked_world_id
      FROM rpe_v5.rpe_reality h JOIN l USING(branch_id) WHERE h.world_id=${c.worldId}
      ORDER BY h.reality_id,l.ord DESC
    ) SELECT h.reality_id,coalesce(prior.value,jsonb_strip_nulls(jsonb_build_object(
        'realityId',h.reality_id,'label',h.label,'sourceKind',h.source_kind,'sourceWorldId',h.source_world_id,
        'sourceRevisionId',h.source_revision_id,'sourceTurnSeq',h.source_turn_seq,'clockEpochMs',h.clock_epoch_ms,
        'clockRateRatio',h.clock_rate_ratio,'activeScene',h.active_scene,'linkedWorldId',h.linked_world_id)))
        || CASE WHEN next_turn.reality_id=h.reality_id AND next_turn.start_clock IS NOT NULL
              AND (prior.state_seq IS NULL OR next_turn.state_seq<prior.state_seq)
            THEN jsonb_build_object('clockEpochMs',next_turn.start_clock) ELSE '{}'::jsonb END
        || jsonb_build_object('worldId',${c.worldId}::text,'branchId',${c.branchId}::text) AS header
      FROM candidates h LEFT JOIN LATERAL (
        SELECT value,k.state_seq FROM rpe_v5.rpe_kernel_receipt k, jsonb_array_elements(k.before_slice->'realities')
        WHERE k.world_id=${c.worldId} AND k.branch_id=h.branch_id AND k.state_seq>h.max_seq
          AND value->>'realityId'=h.reality_id ORDER BY k.state_seq LIMIT 1
      ) prior ON true LEFT JOIN LATERAL (
        SELECT k.provenance->>'realityId' AS reality_id,(k.provenance->>'startClock')::float8 AS start_clock,
          coalesce(nullif(k.post_turn_state_seq,0),t.committed_state_seq) AS state_seq
        FROM rpe_v5.rpe_chronicle_turn t JOIN rpe_v5.rpe_chronicle_take k USING(world_id,branch_id,turn_seq)
        WHERE t.world_id=${c.worldId} AND t.branch_id=h.branch_id AND k.take_id=t.active_take_id
          AND coalesce(nullif(k.post_turn_state_seq,0),t.committed_state_seq) IS NOT NULL
          AND h.max_seq<(SELECT head_seq FROM rpe_v5.rpe_branch
            WHERE world_id=${c.worldId} AND branch_id=h.branch_id LIMIT 1)
          AND t.turn_seq>coalesce((SELECT turn_seq FROM (
            ${turnInSlice(sql, c.worldId, sql`h.branch_id`, sql`h.max_seq`)}
          ) last_visible LIMIT 1),0)
        ORDER BY t.turn_seq LIMIT 1
      ) next_turn ON true WHERE prior.value->>'deleted' IS DISTINCT FROM 'true'`;
}
export async function activeAt(sql: Database, c: Cut): Promise<string> {
  const [active] = await sql`SELECT reality_id FROM (${headers(sql, c)}) h WHERE header->'activeScene'='true'::jsonb LIMIT 1`;
  if (!active) throw new Error("Missing active reality");
  return active.reality_id;
}
export async function realityAt(sql: Database, c: Cut): Promise<RealityHeader | undefined> {
  const [row] = await sql`SELECT header FROM (${headers(sql, c)}) h WHERE reality_id=${c.realityId} LIMIT 1`;
  return row?.header;
}

export async function betweenBeatReceipts(sql: Database, key: BranchKey,
  priorCommittedStateSeq: number, currentCommittedStateSeq: number) {
  const result: (Row & { receiptId:string; stateSeq:number; literaryTurnSeq:number|null })[] = [];
  let last: Row | undefined;
  do {
    const rows: Row[] = await sql`SELECT * FROM rpe_v5.rpe_kernel_receipt
      WHERE world_id=${key.worldId} AND branch_id=${key.branchId}
        AND state_seq > ${priorCommittedStateSeq} AND state_seq <= ${currentCommittedStateSeq}
        ${last ? sql`AND (state_seq,receipt_id)>(${last.state_seq},${last.receipt_id})` : sql``}
      ORDER BY state_seq,receipt_id LIMIT 100`;
    for (const r of rows) result.push({ ...r,receiptId:r.receipt_id,stateSeq:Number(r.state_seq),
      literaryTurnSeq:r.literary_turn_seq == null ? null : Number(r.literary_turn_seq) });
    last = rows.length === 100 ? rows.at(-1) : undefined;
  } while (last);
  return result;
}
