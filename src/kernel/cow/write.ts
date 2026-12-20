// CORE §2.1, §3.1 and §3.3. One lock, CAS and causal receipt for a complete mutation.
import type { TransactionSql } from "postgres";
import { materializeBranchSnapshot, snapshotWorker, type SnapshotOptions } from "./index";
import { atomic, branchHeader, effective, json, lineage, realityAt, scopeAt, type Scope, type EntityState, type Cut, type Database } from "./read";
import { applyProjections, type Delta, type Revision } from "./projections";
import { projectPhysicalChanges } from "../conservation";
import { checkProtectedUnknowns, ProtectedUnknownLockedError } from "../entities/locks";
import { kernelValidators } from "../types";

export interface WriteRequest extends Omit<Scope, "asOfTurnSeq">, SnapshotOptions {
  expectedHeadSeq: number; actorSeat: string; takeId?: string; beatIndex?: number;
  wordedSummary?: string; blueprintId?: string; blueprintSemver?: string;
  scopeTags?: string[]; claimSummary?: string; sourceReceiptIds?: string[]; signal?: AbortSignal;
}
export interface KernelMutation extends WriteRequest {
  opKind: string; entities: EntityState[]; targetPlaceId?: string;
}
export interface MutationResult {
  receiptId: string; turnSeq: number; headSeq: number; realityId: string;
}
export class HeadSeqConflictError extends Error {
  readonly status = 409;
  readonly code = "head_seq_conflict";
  constructor(readonly expectedHeadSeq: number) {
    super("The branch changed. Refresh it and try again.");
    this.name = "HeadSeqConflictError";
  }
}
export async function lockBranch(tx: TransactionSql, q: Pick<WriteRequest, "worldId" | "branchId">) {
  await tx`SELECT pg_advisory_xact_lock(hashtext(${q.worldId} || ':' || ${q.branchId}))`;
}
export async function advance(tx: TransactionSql, q: WriteRequest) {
  await lockBranch(tx, q);
  const [row] = await tx`UPDATE rpe_v5.rpe_branch SET head_seq=head_seq+1,updated_at=${Date.now()}
    WHERE world_id=${q.worldId} AND branch_id=${q.branchId} AND head_seq=${q.expectedHeadSeq}
      AND disposition IN ('live','rehearsal') RETURNING *`;
  if (!row) throw new HeadSeqConflictError(q.expectedHeadSeq);
  return scopeAt(branchHeader(row), { worldId: q.worldId, branchId: q.branchId, realityId: q.realityId });
}
interface Change {
  before?: Delta; after: Delta; targetEntityIds?: string[]; targetPlaceId?: string;
  supersedes?: string; clockMs?: number;
}
type Build = (tx: TransactionSql, cut: Cut) => Promise<Change>;
export const revision = (cut: Cut, entity: EntityState): Revision => ({ realityId: cut.realityId, entity });

function validate(state: EntityState) {
  const { physicalParent, physical, capacity, competence, place, presence, appearances, attributes, seatIds,
    mergedIntoEntityId, deleted, ...entity } = state;
  if (!entity.entityId || !entity.canonicalName.trim() || !kernelValidators.kernelEntity.check(entity) ||
    physicalParent && !kernelValidators.physicalParentEdge.check(physicalParent) ||
    physical && !kernelValidators.physicalScalars.check(physical) ||
    capacity && Object.values(capacity).some(n => !Number.isFinite(n) || n < 0) ||
    competence && (competence.entityId !== entity.entityId || !kernelValidators.competenceEnvelope.check(competence)) ||
    (place && entity.kind !== "place") || (presence && presence !== "present" && presence !== "away") ||
    (appearances !== undefined && (!Number.isInteger(appearances) || appearances < 0))) throw new TypeError("Invalid entity revision");
  if (physicalParent && (presence === "away" || !["person","vehicle","item","container"].includes(entity.kind))) {
    throw new Error("Invalid physical presence");
  }
  if (physicalParent) {
    const count = ["pose", "parentEntityId", "surfaceEntityId", "hostEntityId"].filter(k => k in physicalParent).length;
    if (count !== 1) throw new Error("Ambiguous physical parent");
  }
}

async function capture(tx: TransactionSql, c: Cut, revisions: Revision[]) {
  const keys = revisions.map(v => [v.realityId, v.entity.entityId]);
  if (new Set(keys.map(k => JSON.stringify(k))).size !== keys.length) throw new Error("Duplicate revision");
  const rows = await tx`SELECT e.state_json,e.reality_id,e.entity_id FROM (${effective(tx, c, true)}) e
    JOIN jsonb_array_elements(${json(tx, keys)}) k ON e.entity_id=k->>1 AND e.reality_id=k->>0 LIMIT ${keys.length}`;
  const byId = new Map(rows.map(r => [JSON.stringify([r.reality_id, r.entity_id]), r.state_json as EntityState]));
  return revisions.map(({ realityId, entity }, i) => {
    validate(entity);
    const old = byId.get(JSON.stringify(keys[i]));
    if (old && old.kind !== entity.kind) throw new Error("Entity kind cannot change");
    if (entity.physicalParent?.mode === "at_place" && entity.physicalParent.pose.realityId !== realityId) {
      throw new Error("Pose belongs to another reality");
    }
    return { realityId, entity: old ?? { ...entity, deleted: true } };
  });
}

export async function mutate(sql: Database, q: WriteRequest, opKind: string, build: Build): Promise<MutationResult> {
  const dispatch = snapshotWorker(sql, q);
  const { result, compact } = await atomic(sql, async tx => {
    q.signal?.throwIfAborted();
    const c = await advance(tx, q);
    // Shared world fence orders commits against world-wide lock creation and release.
    const lock = opKind === "unknown.create" || opKind === "unknown.release" || opKind === "undo";
    await tx`SELECT ${lock ? tx`pg_advisory_xact_lock` : tx`pg_advisory_xact_lock_shared`}(2,hashtext(${q.worldId}))`;
    const h = await realityAt(tx, c);
    if (!h) throw new Error("Unknown reality");
    const change = await build(tx, c);
    const { after, before = {}, supersedes } = change;
    if (q.sourceReceiptIds?.length) {
      const ids = [...new Set(q.sourceReceiptIds)];
      const [sources] = await tx`WITH l AS (${lineage(tx, c)}) SELECT count(*)::int AS n
        FROM rpe_v5.rpe_kernel_receipt k JOIN l USING(branch_id) WHERE k.world_id=${c.worldId}
          AND k.turn_seq<=l.max_seq AND k.receipt_id=ANY(${ids}::uuid[])`;
      if (sources.n !== ids.length) throw new Error("Source receipt is outside this branch");
      after.sourceReceiptIds = ids;
    }
    const revs = after.revisions ?? [];
    if (revs.length) before.revisions = await capture(tx, c, revs);
    const ids = [...new Set([...(change.targetEntityIds ?? []), ...revs.map(v => v.entity.entityId)])];
    if (!after.lock) {
      const check = await checkProtectedUnknowns(tx, { ...c, scopeTags: q.scopeTags,
        claimSummary: [q.claimSummary, q.wordedSummary, JSON.stringify(after)].join(" ") });
      if (check.verdict === "LOCKED_UNKNOWN") throw new ProtectedUnknownLockedError(check.lockId);
    }
    const id = crypto.randomUUID(), n = c.headSeq;
    if (Buffer.byteLength(JSON.stringify([before, after])) > 4 * 1024 * 1024) throw new RangeError("Receipt too large");
    await tx`INSERT INTO rpe_v5.rpe_kernel_receipt(receipt_id,world_id,branch_id,reality_id,turn_seq,take_id,
      beat_index,world_clock_ms,actor_seat,op_kind,target_entity_ids,target_place_id,before_slice,after_slice,
      worded_summary,sovereignty_snapshot,blueprint_id,blueprint_semver,created_at)
      VALUES(${id},${c.worldId},${c.branchId},${c.realityId},${n},${q.takeId ?? id},${q.beatIndex ?? 0},
        ${change.clockMs ?? h.clockEpochMs},${q.actorSeat},${opKind},${ids},${change.targetPlaceId ?? null},
        ${json(tx, before)},${json(tx, after)},${q.wordedSummary ?? opKind},${json(tx, c.sovereigntyProfile)},
        ${q.blueprintId ?? null},${q.blueprintSemver ?? null},${Date.now()})`;
    if (revs.length) await projectPhysicalChanges(tx, c, revs, id);
    await applyProjections(tx, c, after);
    if (supersedes) await tx`UPDATE rpe_v5.rpe_kernel_receipt SET superseded_by_receipt_id=${id}
      WHERE receipt_id=${supersedes} AND world_id=${c.worldId} AND branch_id=${c.branchId}`;
    // A turn can emit several receipts. Probe at most 5,001 index entries,
    // independent of the number of turns or the age of the branch.
    const [due] = await tx`SELECT 1 FROM rpe_v5.rpe_kernel_receipt
      WHERE world_id=${c.worldId} AND branch_id=${c.branchId} AND turn_seq>coalesce(
        (SELECT at_turn_seq FROM rpe_v5.rpe_branch_snapshot WHERE snapshot_id=${c.baseSnapshotId}),0)
      ORDER BY turn_seq DESC OFFSET 5000 LIMIT 1`;
    if (due && !dispatch) await materializeBranchSnapshot(tx, c, q.signal);
    q.signal?.throwIfAborted();
    return { result: { receiptId: id, headSeq: n, turnSeq: n, realityId: c.realityId }, compact: !!due };
  });
  if (compact && dispatch) await dispatch(q, result.headSeq, result.receiptId);
  return result;
}

export function commitKernelMutation(sql: Database, q: KernelMutation) {
  if (!q.entities.length) throw new Error("Missing entity changes");
  return mutate(sql, q, q.opKind, async (_, c) => ({
    after: { revisions: q.entities.map(entity => revision(c, entity)) }, targetPlaceId: q.targetPlaceId,
  }));
}

export function undoKernelReceipt(sql: Database, q: WriteRequest & { receiptId: string }) {
  return mutate(sql, q, "undo", async (tx, c) => {
    const [r] = await tx`SELECT * FROM rpe_v5.rpe_kernel_receipt WHERE receipt_id=${q.receiptId}
      AND world_id=${c.worldId} AND branch_id=${c.branchId} AND reality_id=${c.realityId}
      AND superseded_by_receipt_id IS NULL LIMIT 1 FOR UPDATE`;
    if (!r || !Object.keys(r.before_slice).length) throw new Error("No reversible receipt");
    const [dependent] = await tx`SELECT 1 WHERE EXISTS (SELECT FROM rpe_v5.rpe_cast_tier2_memory
        WHERE source_receipt_ids @> ARRAY[${q.receiptId}::uuid])
      OR EXISTS (SELECT FROM rpe_v5.rpe_kernel_receipt k WHERE k.world_id=${c.worldId} AND k.branch_id=${c.branchId}
        AND k.turn_seq>${r.turn_seq} AND k.superseded_by_receipt_id IS NULL AND (
          k.target_entity_ids && ${r.target_entity_ids}::text[] OR k.after_slice->'sourceReceiptIds' ? ${q.receiptId}
          OR k.after_slice->'portal'->>'portalId'=${r.after_slice.portal?.portalId ?? null}
          OR k.after_slice->'lock'->>'lockId'=${r.after_slice.lock?.lockId ?? null}
          OR k.target_place_id=${r.target_place_id}
          OR EXISTS (SELECT FROM jsonb_array_elements(${json(tx, r.after_slice.realities ?? [])}) h
            WHERE h->>'realityId'=k.reality_id OR EXISTS (SELECT FROM jsonb_array_elements(k.after_slice->'realities') later
              WHERE later->>'realityId'=h->>'realityId'))))`;
    if (dependent) throw new Error("Receipt has downstream effects");
    return { before: r.after_slice, after: r.before_slice, targetEntityIds: r.target_entity_ids,
      targetPlaceId: r.target_place_id, supersedes: q.receiptId };
  });
}
