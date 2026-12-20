// CORE §§2.1, 5, 7.1 and API §§1, 5. Caller facts come from the bound seat or session,
// never a character tool argument. SQL primitives also run inside the kernel commit transaction.
import type { Fragment, Sql, TransactionSql } from "postgres";
import type { AuthPrincipal, SeatRole } from "../../kernel/types";

export type MindSql = Sql | TransactionSql;
export interface BranchCut {
  worldId?: string;
  branchId: string;
  asOfTurnSeq?: number;
}
export interface ActorKey extends BranchCut {
  actorId: string;
}
export interface MindKey extends ActorKey {
  worldId: string;
}
export interface SeatCaller {
  callerSeatId?: string;
  callerRole?: SeatRole;
  explicitShowrunnerEdit?: boolean;
  callerPrincipal?: AuthPrincipal;
}
export type MindWrite = MindKey & SeatCaller;

export class MembraneForbiddenError extends Error {
  readonly status = 403;
  readonly code = "membrane_forbidden";
  constructor() {
    super("This seat cannot access that record.");
    this.name = "MembraneForbiddenError";
  }
}

export class SeatForbiddenError extends Error {
  readonly status = 403;
  readonly code = "seat_forbidden";
  constructor() {
    super("This view is outside your seat.");
    this.name = "SeatForbiddenError";
  }
}

export function requireWriter(key: MindWrite) {
  if (key.callerPrincipal && !isOwnSeat(key.callerPrincipal, key)
    && !(isShowrunner(key.callerPrincipal) && key.explicitShowrunnerEdit === true)) throw new MembraneForbiddenError();
  if (!(key.actorId && key.callerSeatId === key.actorId) && key.callerRole !== "Keeper"
    && !(key.callerRole === "Author" && key.explicitShowrunnerEdit === true)) {
    throw new MembraneForbiddenError();
  }
}

export function isShowrunner(p: AuthPrincipal) {
  return p.authenticated && p.principalKind === "owner" && p.veilPolicy === "open" && !p.seatId;
}

export function requireAuthor(key: SeatCaller) {
  if (key.callerRole !== "Author" || (key.callerPrincipal && !isShowrunner(key.callerPrincipal))) {
    throw new MembraneForbiddenError();
  }
}

export interface Viewer {
  callerPrincipal: AuthPrincipal;
  veilState: "open" | "down";
}

export function canInspect({ callerPrincipal: p, veilState }: Viewer) {
  return p.authenticated && p.principalKind === "owner" && p.veilPolicy === "open" && veilState === "open";
}

export function isOwnSeat(p: AuthPrincipal, key: MindKey) {
  return p.authenticated && p.principalKind !== "hud_companion"
    && (p.principalKind === "owner" || (p.worldId === key.worldId && p.branchId === key.branchId))
    && (p.seatId === key.actorId || p.seatId === `character:${key.actorId}`);
}

export function pageSize(n = 50) {
  if (!Number.isInteger(n) || n < 1 || n > 200) throw new RangeError("Invalid page size");
  return n;
}

export function checkTurn(turnSeq: number) {
  if (!Number.isSafeInteger(turnSeq) || turnSeq < 0) throw new RangeError("Invalid turn");
}

export async function atomic<T>(sql: MindSql, fn: (tx: TransactionSql) => Promise<T>) {
  return await ("savepoint" in sql ? sql.savepoint(fn) : sql.begin(fn));
}

export async function onBranch<T>(sql: MindSql, key: BranchCut,
  fn: (tx: TransactionSql, head: number) => Promise<T>) {
  return await atomic(sql, async tx => {
    const worldId = key.worldId ?? (await tx`SELECT world_id FROM rpe_v5.rpe_branch
      WHERE branch_id=${key.branchId} LIMIT 1`)[0]?.world_id;
    if (!worldId) throw new MembraneForbiddenError();
    await tx`SELECT pg_advisory_xact_lock(hashtext(${worldId + ":" + key.branchId}))`;
    const [row] = await tx`SELECT head_seq FROM rpe_v5.rpe_branch
      WHERE world_id=${worldId} AND branch_id=${key.branchId} AND disposition IN ('live','rehearsal') LIMIT 1`;
    if (!row) throw new MembraneForbiddenError();
    return await fn(tx, Number(row.head_seq));
  });
}

// CORE §2.1. A checkpoint keeps the older slice directory. Its last entry can
// also be the first live slice. Collapse that overlap before joining any rows.
export function lineage(sql: MindSql, key: BranchCut) {
  if (key.asOfTurnSeq != null) checkTurn(key.asOfTurnSeq);
  return sql`cut AS (
    SELECT b.world_id, b.branch_id, b.fork_turn_seq, least(b.head_seq, ${key.asOfTurnSeq ?? null}::bigint) AS at_seq,
      coalesce(s.payload_jsonb->'slices','[]'::jsonb) || b.ancestry ||
        jsonb_build_object('branchId',b.branch_id,'fromSeq',coalesce(b.fork_turn_seq,0),'maxSeq',b.head_seq) AS slices
    FROM rpe_v5.rpe_branch b LEFT JOIN rpe_v5.rpe_branch_snapshot s
      ON s.world_id=b.world_id AND s.snapshot_id=b.base_snapshot_id
    WHERE b.branch_id=${key.branchId} AND b.disposition <> 'discarded'
      ${key.worldId == null ? sql`` : sql`AND b.world_id=${key.worldId}`} LIMIT 1
  ), lineage AS MATERIALIZED (
    SELECT world_id AS wid, e->>'branchId' AS bid, max(n) AS hop,
      max(least((e->>'maxSeq')::bigint,at_seq,CASE WHEN e->>'branchId'<>branch_id THEN fork_turn_seq END)) AS cap
    FROM cut, jsonb_array_elements(slices) WITH ORDINALITY AS parts(e,n)
    WHERE coalesce((e->>'fromSeq')::bigint,0)<=at_seq GROUP BY world_id,e->>'branchId'
    LIMIT (SELECT jsonb_array_length(slices) FROM cut)
  )`;
}

type Domain = "tier1" | "tier3" | "desk" | "sensory" | "growth" | "objection" | "memory";
export interface MindChange {
  actorId: string;
  id?: string;
  slotId?: string;
  slotIndex?: number;
  docPath?: string;
  previous: unknown;
  next: unknown;
}

// The caller owns the branch CAS. These writes share its transaction and never
// create an extra turn. The receipt is also the historical version of a replaced head.
export async function recordChanges(tx: TransactionSql, key: BranchCut & SeatCaller,
  domain: Domain, turn: number, changes: MindChange[]) {
  if (!changes.length) return;
  checkTurn(turn);
  const payload = JSON.stringify(changes);
  if (Buffer.byteLength(payload) > 4 * 1024 * 1024) throw new RangeError("Mind batch exceeds receipt budget");
  const kind = "mind." + domain;
  const result = await tx`INSERT INTO rpe_v5.rpe_kernel_receipt
      (receipt_id,world_id,branch_id,reality_id,turn_seq,take_id,world_clock_ms,actor_seat,op_kind,
        target_entity_ids,before_slice,after_slice,worded_summary,sovereignty_snapshot,created_at)
    SELECT gen_random_uuid(),b.world_id,b.branch_id,b.active_reality_id,${turn},'mind-' || gen_random_uuid()::text,
      coalesce(r.clock_epoch_ms,0),coalesce(${key.callerSeatId ?? key.callerRole ?? null}::text, change->>'actorId'),
      ${kind},ARRAY[change->>'actorId'],change-'next',change-'previous',${kind},b.sovereignty_profile,
      greatest(${Date.now()}::bigint, (SELECT max(k.created_at)+1 FROM rpe_v5.rpe_kernel_receipt k
        WHERE k.world_id=b.world_id AND k.branch_id=b.branch_id AND k.turn_seq=${turn} AND k.op_kind=${kind} LIMIT 1))
    FROM rpe_v5.rpe_branch b LEFT JOIN rpe_v5.rpe_reality r ON r.world_id=b.world_id
      AND r.branch_id=b.branch_id AND r.reality_id=b.active_reality_id,
      jsonb_array_elements(${payload}::text::jsonb) AS change
    WHERE b.branch_id=${key.branchId} ${key.worldId == null ? tx`` : tx`AND b.world_id=${key.worldId}`}
    LIMIT ${changes.length}`;
  if (result.count !== changes.length) throw new MembraneForbiddenError();
}

// Resolve one winner per fixed position, self or path. A null next value is a
// real deletion. Pick the winner before suppressing it or applying a page limit.
// The before image also covers imported projections without creation receipts.
export function versions(sql: MindSql, domain: "tier1" | "desk" | "tier3", actor: Fragment,
  projection: { source: Fragment; item: Fragment; value: Fragment }, limit: number, filter: Fragment = sql`true`) {
  const field = { tier1: "slotIndex", desk: "docPath", tier3: "actorId" }[domain];
  return sql`SELECT item, value FROM (
    SELECT DISTINCT ON (item) item, value FROM (
      SELECT ${projection.item},${projection.value},l.hop,p.updated_at_turn_seq,0::bigint
      FROM lineage l JOIN ${projection.source} p ON p.branch_id=l.bid
        ${domain === "tier1" ? sql`AND p.world_id=l.wid` : sql``}
      WHERE p.actor_id=${actor} AND p.updated_at_turn_seq<=l.cap
      UNION ALL
      SELECT r.after_slice->>${field}::text,
        CASE WHEN r.turn_seq<=l.cap THEN r.after_slice->'next' ELSE r.before_slice->'previous' END,
        l.hop, CASE WHEN r.turn_seq<=l.cap THEN r.turn_seq ELSE (r.before_slice#>>'{previous,updatedAtTurnSeq}')::bigint END,
        CASE WHEN r.turn_seq<=l.cap THEN r.created_at ELSE -r.created_at END
      FROM lineage l JOIN rpe_v5.rpe_kernel_receipt r ON r.world_id=l.wid AND r.branch_id=l.bid
      WHERE r.op_kind=${'mind.' + domain} AND r.target_entity_ids @> ARRAY[${actor}::text]
        AND r.after_slice->>'actorId'=${actor} AND r.superseded_by_receipt_id IS NULL
        AND (r.turn_seq<=l.cap OR (r.before_slice#>>'{previous,updatedAtTurnSeq}')::bigint<=l.cap)
    ) AS v(item,value,hop,seq,stamp) WHERE ${filter}
    ORDER BY item, hop DESC, seq DESC, stamp DESC
  ) winners WHERE value <> 'null'::jsonb ORDER BY item LIMIT ${limit}`;
}

// A globally keyed record keeps its original UUID. Only the receipt changes on
// an inheriting branch. The first later before-image recovers a frozen local row.
// Actor lists join once per actor instead of searching every receipt per result.
// A GIN receipt lookup or a specific beat already filters the UUIDs at source.
type RevisionDomain = "memory" | "sensory" | "growth" | "objection";
export function revisions(sql: MindSql, domain: RevisionDomain, actor: Fragment, id?: Fragment) {
  return sql`SELECT DISTINCT ON (r.after_slice->>'id') (r.after_slice->>'id')::uuid AS id,
      CASE WHEN r.turn_seq<=v.cap THEN r.after_slice->'next' ELSE r.before_slice->'previous' END AS state
    FROM lineage v JOIN rpe_v5.rpe_kernel_receipt r ON r.world_id=v.wid AND r.branch_id=v.bid
    WHERE r.op_kind=${'mind.' + domain} AND r.target_entity_ids @> ARRAY[${actor}::text]
      AND r.superseded_by_receipt_id IS NULL
      ${id ? sql`AND r.after_slice->>'id'=${id}::text` : sql``}
    ORDER BY r.after_slice->>'id',v.hop DESC,(r.turn_seq<=v.cap) DESC,
      CASE WHEN r.turn_seq<=v.cap THEN r.turn_seq ELSE -r.turn_seq END DESC,
      CASE WHEN r.turn_seq<=v.cap THEN r.created_at ELSE -r.created_at END DESC
      ${id ? sql`LIMIT 1` : sql``}`;
}

export function transition(sql: MindSql, domain: RevisionDomain, id: Fragment, actor: Fragment, actorId?: string) {
  if (actorId == null) return sql`LEFT JOIN LATERAL (${revisions(sql, domain, actor, id)}) revision ON true`;
  return sql`LEFT JOIN (${revisions(sql, domain, sql`${actorId}`)}) revision ON revision.id=${id}`;
}
