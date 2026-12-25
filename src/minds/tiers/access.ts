// CORE §§2.1, 5, 7.1 and API §§1, 5. Caller facts come from the bound seat or session,
// never a character tool argument. SQL primitives also run inside the kernel commit transaction.
import type { Fragment, Sql, TransactionSql } from "postgres";
import type { AuthPrincipal, SeatRole } from "../../kernel/types";
import { readCut } from "../../kernel/cow/read";
import { advance, lockBranch } from "../../kernel/cow/write";

export type MindSql = Sql | TransactionSql;
export interface BranchCut {
  worldId?: string;
  branchId: string;
  asOfTurnSeq?: number;
  asOfStateSeq?: number;
  realityId?: string;
  expectedHeadSeq?: number;
  stateSeq?: number;
  literaryTurnSeq?: number | null;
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
  takeId?: string;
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
  return isShowrunner(p) && veilState === "open";
}

export function isOwnSeat(p: AuthPrincipal, key: MindKey) {
  return p.authenticated && p.principalKind !== "hud_companion"
    && (p.principalKind === "owner" || (p.worldId === key.worldId && p.branchId === key.branchId))
    && (p.seatId === key.actorId || p.seatId === `character:${key.actorId}`);
}

export function authorizeProjection(key: MindKey & SeatCaller & Partial<Viewer>) {
  const p = key.callerPrincipal;
  if (p && !isOwnSeat(p,key) && !(p.authenticated && p.principalKind === "owner" && !p.seatId))
    throw new MembraneForbiddenError();
  if (key.callerSeatId && key.callerSeatId !== key.actorId && key.callerSeatId !== `character:${key.actorId}`
    && !(p && canInspect({ callerPrincipal:p, veilState:key.veilState ?? "down" }))) throw new MembraneForbiddenError();
}

export async function historical(sql: MindSql, key: MindKey) {
  if (key.realityId != null || key.asOfStateSeq == null && key.asOfTurnSeq == null) return key;
  const cut = await readCut(sql,key);
  return { ...key, asOfStateSeq: cut.seq, realityId: cut.realityId };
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

// A composed kernel mutation has already advanced the head. Standalone writes
// allocate exactly one revision under the same branch lock, including nested work.
export async function onBranch<T>(sql: MindSql, key: BranchCut & SeatCaller,
  fn: (tx: TransactionSql, head: number) => Promise<T>) {
  if (key.asOfStateSeq != null || key.asOfTurnSeq != null) throw new RangeError("Historical minds are read-only");
  return await atomic(sql, async tx => {
    const candidates = key.worldId ? [{ world_id: key.worldId }] :
      await tx`SELECT world_id FROM rpe_v5.rpe_branch WHERE branch_id=${key.branchId} LIMIT 2`;
    if (candidates.length !== 1) throw new MembraneForbiddenError();
    const branch = { worldId: String(candidates[0].world_id), branchId: key.branchId };
    await lockBranch(tx, branch);
    const [row] = await tx`SELECT head_seq FROM rpe_v5.rpe_branch
      WHERE world_id=${branch.worldId} AND branch_id=${branch.branchId} AND disposition IN ('live','rehearsal') LIMIT 1`;
    if (!row) throw new MembraneForbiddenError();
    let head = Number(row.head_seq);
    if (!("savepoint" in sql)) {
      const cut = await advance(tx, { ...branch, expectedHeadSeq: key.expectedHeadSeq ?? head,
        actorSeat: key.callerSeatId ?? key.callerRole ?? "Keeper", literaryTurnSeq: key.literaryTurnSeq });
      head = cut.headSeq;
    }
    if (key.stateSeq != null && key.stateSeq !== head) throw new RangeError("Wrong mind revision");
    return await fn(tx, head);
  });
}

// CORE §2.1. Resolve the active take against each frozen slice before capping
// projections. Collapsing the checkpoint overlap prevents duplicate episodes.
export function lineage(sql: MindSql, key: BranchCut) {
  if (key.asOfTurnSeq != null) checkTurn(key.asOfTurnSeq);
  if (key.asOfStateSeq != null) checkTurn(key.asOfStateSeq);
  return sql`directory AS (
    SELECT b.world_id,b.branch_id,b.head_seq,b.active_reality_id AS current_reality,
      coalesce(s.payload_jsonb->'slices','[]'::jsonb) || b.ancestry ||
        jsonb_build_object('branchId',b.branch_id,'fromStateSeq',coalesce(b.fork_state_seq,0),'maxStateSeq',b.head_seq) AS slices
    FROM rpe_v5.rpe_branch b LEFT JOIN rpe_v5.rpe_branch_snapshot s
      ON s.world_id=b.world_id AND s.snapshot_id=b.base_snapshot_id
    WHERE b.branch_id=${key.branchId} AND b.disposition <> 'discarded'
      ${key.worldId == null ? sql`AND NOT EXISTS (SELECT FROM rpe_v5.rpe_branch other
        WHERE other.branch_id=b.branch_id AND other.world_id<>b.world_id LIMIT 1)` : sql`AND b.world_id=${key.worldId}`} LIMIT 1
  ), slices AS (
    SELECT world_id AS wid,e->>'branchId' AS bid,n AS hop,(e->>'fromStateSeq')::bigint AS start_seq,
      (e->>'maxStateSeq')::bigint AS stop_seq FROM directory,
      jsonb_array_elements(slices) WITH ORDINALITY AS parts(e,n)
  ), cut AS (
    SELECT world_id,branch_id,coalesce(${key.realityId ?? null}::text,current_reality) AS rid,
      ${key.asOfStateSeq != null || key.asOfTurnSeq == null ? sql`least(head_seq,${key.asOfStateSeq ?? null}::bigint)` :
        key.asOfTurnSeq === 0 ? sql`0::bigint` :
        sql`(SELECT coalesce(nullif(k.post_turn_state_seq,0),t.committed_state_seq)
          FROM slices l JOIN rpe_v5.rpe_chronicle_turn t ON t.world_id=l.wid AND t.branch_id=l.bid
          LEFT JOIN rpe_v5.rpe_chronicle_take k ON k.world_id=t.world_id AND k.branch_id=t.branch_id
            AND k.turn_seq=t.turn_seq AND k.take_id=t.active_take_id
          WHERE t.turn_seq=${key.asOfTurnSeq} AND coalesce(nullif(k.post_turn_state_seq,0),t.committed_state_seq)<=l.stop_seq
          ORDER BY l.hop DESC LIMIT 1)`} AS at_seq FROM directory
  ), lineage AS MATERIALIZED (
    SELECT wid,bid,max(hop) AS hop,max(least(stop_seq,at_seq)) AS cap FROM slices,cut
    WHERE start_seq<=at_seq GROUP BY wid,bid
  )`;
}

export function seatRow(sql: MindSql, actor: Fragment) {
  return sql`SELECT * FROM (SELECT p.* FROM lineage l JOIN rpe_v5.rpe_cast_seat_config p
    ON p.world_id=l.wid AND p.branch_id=l.bid AND p.actor_id=${actor} AND p.state_seq<=l.cap
    ORDER BY l.hop DESC,p.state_seq DESC LIMIT 1) seat WHERE NOT deleted`;
}

type Domain = "seat" | "belief" | "desk" | "sensory" | "growth" | "objection" | "memory";
export interface MindChange {
  actorId: string;
  id?: string;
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
      (receipt_id,world_id,branch_id,reality_id,state_seq,literary_turn_seq,take_id,world_clock_ms,actor_seat,op_kind,
        target_entity_ids,before_slice,after_slice,worded_summary,sovereignty_snapshot,created_at)
    SELECT gen_random_uuid(),b.world_id,b.branch_id,coalesce(${key.realityId ?? null}::text,b.active_reality_id),b.head_seq,${key.literaryTurnSeq === undefined ? turn : key.literaryTurnSeq},${key.takeId ?? null}::text,
      coalesce(r.clock_epoch_ms,0),coalesce(${key.callerSeatId ?? key.callerRole ?? null}::text, change->>'actorId'),
      ${kind},ARRAY[change->>'actorId'],CASE WHEN ${domain === "belief"} THEN jsonb_build_object('belief',change->'previous') ELSE change-'next' END,
      CASE WHEN ${domain === "belief"} THEN jsonb_build_object('belief',change->'next') ELSE change-'previous' END,${kind},b.sovereignty_profile,
      greatest(${Date.now()}::bigint, (SELECT max(k.created_at)+1 FROM rpe_v5.rpe_kernel_receipt k
        WHERE k.world_id=b.world_id AND k.branch_id=b.branch_id AND k.state_seq=b.head_seq AND k.op_kind=${kind} LIMIT 1))
    FROM rpe_v5.rpe_branch b LEFT JOIN rpe_v5.rpe_reality r ON r.world_id=b.world_id
      AND r.branch_id=b.branch_id AND r.reality_id=coalesce(${key.realityId ?? null}::text,b.active_reality_id),
      jsonb_array_elements(${payload}::text::jsonb) AS change
    WHERE b.branch_id=${key.branchId} ${key.worldId == null ? tx`` : tx`AND b.world_id=${key.worldId}`}
    LIMIT ${changes.length} RETURNING receipt_id`;
  if (result.count !== changes.length) throw new MembraneForbiddenError();
  return String(result[0].receipt_id);
}

// A globally keyed record keeps its original UUID. Only the receipt changes on
// an inheriting branch. The first later before-image recovers a frozen local row.
// Actor lists join once per actor instead of searching every receipt per result.
// A GIN receipt lookup or a specific beat already filters the UUIDs at source.
type RevisionDomain = "memory" | "sensory" | "growth" | "objection";
export function revisions(sql: MindSql, domain: RevisionDomain, actor: Fragment, id?: Fragment) {
  return sql`SELECT DISTINCT ON (r.after_slice->>'id') (r.after_slice->>'id')::uuid AS id,r.state_seq,
      CASE WHEN r.state_seq<=v.cap THEN r.after_slice->'next' ELSE r.before_slice->'previous' END AS state
    FROM lineage v JOIN rpe_v5.rpe_kernel_receipt r ON r.world_id=v.wid AND r.branch_id=v.bid
    WHERE ${domain === "memory" ? sql`r.state_seq<=v.cap AND` : sql``} r.after_slice ? 'id' AND r.op_kind=${'mind.' + domain} AND r.target_entity_ids @> ARRAY[${actor}::text]
      AND (r.superseded_by_receipt_id IS NULL OR NOT EXISTS (SELECT FROM rpe_v5.rpe_kernel_receipt undo
        WHERE undo.receipt_id=r.superseded_by_receipt_id AND undo.state_seq<=v.cap LIMIT 1))
      ${id ? sql`AND r.after_slice->>'id'=${id}::text` : sql``}
    ORDER BY r.after_slice->>'id',v.hop DESC,(r.state_seq<=v.cap) DESC,
      CASE WHEN r.state_seq<=v.cap THEN r.state_seq ELSE -r.state_seq END DESC,
      CASE WHEN r.state_seq<=v.cap THEN r.created_at ELSE -r.created_at END DESC
      ${id ? sql`LIMIT 1` : sql``}`;
}

export function transition(sql: MindSql, domain: RevisionDomain, id: Fragment, actor: Fragment, actorId?: string) {
  if (actorId == null) return sql`LEFT JOIN LATERAL (${revisions(sql, domain, actor, id)}) revision ON true`;
  return sql`LEFT JOIN (${revisions(sql, domain, sql`${actorId}`)}) revision ON revision.id=${id}`;
}
