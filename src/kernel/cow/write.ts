// CORE §2.1, §3.1 and §3.3. One lock, CAS and causal receipt for a complete mutation.
import type { TransactionSql } from "postgres";
import { materializeBranchSnapshot, snapshotWorker, type SnapshotOptions } from "./index";
import { atomic, branchHeader, effective, json, lineage, realityAt, scopeAt, storyRevisions,
  type Scope, type EntityState, type Cut, type Database } from "./read";
import { applyProjections, checkBlueprintUniqueKeys, type Delta, type Revision, type StoryHorizon } from "./projections";
import { projectPhysicalChanges } from "../conservation";
import { checkProtectedUnknowns, ProtectedUnknownLockedError } from "../entities/locks";
import { kernelValidators, type SovereigntyProfile } from "../types";

export interface WriteRequest extends Omit<Scope, "asOfTurnSeq" | "asOfStateSeq">, SnapshotOptions {
  expectedHeadSeq: number; literaryTurnSeq?: number | null; actorSeat: string; takeId?: string; beatIndex?: number;
  wordedSummary?: string; blueprintId?: string; blueprintSemver?: string;
  callerRole?: string; confirmProtectedUnlock?: boolean;
  scopeTags?: string[]; claimSummary?: string; sourceReceiptIds?: string[]; signal?: AbortSignal;
}
type StoryEdit = Pick<StoryHorizon, "horizonId" | "kind"> &
  Partial<Pick<StoryHorizon, "title" | "payload" | "dueClockMs" | "discoveredBySeatIds">>;
export type KernelMutation = WriteRequest & (
  | { opKind: string; entities: EntityState[]; targetPlaceId?: string }
  | { opKind: "story.create" | "story.update"; story: StoryEdit }
  | { opKind: "sovereignty"; sovereignty: SovereigntyProfile }
);
export interface MutationResult {
  receiptId: string; stateSeq: number; literaryTurnSeq: number | null; turnSeq: number; headSeq: number; realityId: string;
  story?: StoryHorizon;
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
  if (q.literaryTurnSeq != null && (!Number.isSafeInteger(q.literaryTurnSeq) || q.literaryTurnSeq < 0)) {
    throw new RangeError("Invalid literary turn");
  }
  await lockBranch(tx, q);
  const [row] = await tx`UPDATE rpe_v5.rpe_branch SET head_seq=head_seq+1,
    head_turn_seq=greatest(head_turn_seq,${q.literaryTurnSeq ?? null}::bigint),updated_at=${Date.now()}
    WHERE world_id=${q.worldId} AND branch_id=${q.branchId} AND head_seq=${q.expectedHeadSeq}
      AND disposition IN ('live','rehearsal') RETURNING *`;
  if (!row) throw new HeadSeqConflictError(q.expectedHeadSeq);
  return { ...scopeAt(branchHeader(row), { ...q, asOfStateSeq: undefined, asOfTurnSeq: undefined }), literaryTurnSeq: q.literaryTurnSeq ?? null };
}
interface Change {
  before?: Delta; after: Delta; targetEntityIds?: string[]; targetPlaceId?: string;
  supersedes?: string; clockMs?: number; wordedSummary?: string;
  blueprintId?: string; blueprintSemver?: string;
}
type Build = (tx: TransactionSql, cut: Cut, receiptId: string) => Promise<Change>;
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
    if (entity.collectiveMeta && entity.kind !== "collective") throw new Error("Invalid collective metadata");
    if (entity.physicalParent?.mode === "at_place" && entity.physicalParent.pose.realityId !== realityId) {
      throw new Error("Pose belongs to another reality");
    }
    revisions[i].entity = { ...entity, createdAtStateSeq: old?.createdAtStateSeq ?? c.headSeq,
      createdAtTurnSeq: old?.createdAtTurnSeq ?? c.headTurnSeq,
      isPublicBaseline: entity.isPublicBaseline ?? false };
    return { realityId, entity: old ?? { ...revisions[i].entity, deleted: true } };
  });
}

export async function mutate(sql: Database, q: WriteRequest, opKind: string, build: Build, journalId?: string): Promise<MutationResult> {
  const dispatch = snapshotWorker(sql, q);
  const { result, compact } = await atomic(sql, async tx => {
    q.signal?.throwIfAborted();
    const c = await advance(tx, q);
    // Shared world fence orders commits against world-wide lock creation and release.
    const lock = opKind === "unknown.create" || opKind === "unknown.release" || opKind === "undo";
    await tx`SELECT ${lock ? tx`pg_advisory_xact_lock` : tx`pg_advisory_xact_lock_shared`}(2,hashtext(${q.worldId}))`;
    const h = await realityAt(tx, c);
    if (!h) throw new Error("Unknown reality");
    const id = journalId ?? crypto.randomUUID(), n = c.headSeq;
    const change = await build(tx, c, id);
    const { after, before = {}, supersedes } = change;
    if (q.sourceReceiptIds?.length) {
      const ids = [...new Set(q.sourceReceiptIds)];
      const [sources] = await tx`WITH l AS (${lineage(tx, c)}) SELECT count(*)::int AS n
        FROM rpe_v5.rpe_kernel_receipt k JOIN l USING(branch_id) WHERE k.world_id=${c.worldId}
          AND k.state_seq<=l.max_seq AND k.receipt_id=ANY(${ids}::uuid[])`;
      if (sources.n !== ids.length) throw new Error("Source receipt is outside this branch");
      after.sourceReceiptIds = ids;
    }
    const revs = after.revisions ?? [];
    if (revs.length) before.revisions = await capture(tx, c, revs);
    const ids = [...new Set([...(change.targetEntityIds ?? []), ...revs.map(v => v.entity.entityId)])];
    if (!after.lock && !after.story?.deleted) {
      // Check the complete proposed text under the world fence, including
      // inherited fields on a partial edit and facts restored by Undo.
      const { summary, scopeTags } = after.story?.payload ?? {};
      const tags = Array.isArray(scopeTags) ? scopeTags.filter(tag => typeof tag === "string") : [];
      // Keep interrogative and speculative clauses separate from unrelated
      // statements. JSON keys and numeric metadata are never resolutions.
      const prose: string[] = [];
      JSON.stringify(after, (key,value) => {
        if (key !== "divergenceNote" && typeof value === "string") prose.push(value);
        return value;
      });
      const check = await checkProtectedUnknowns(tx, { ...c, scopeTags: [...q.scopeTags ?? [], ...tags],
        callerRole: q.callerRole ?? (q.actorSeat === "owner" ? "owner" : undefined),
        confirmProtectedUnlock: q.confirmProtectedUnlock, proposedName: after.story?.title,
        claimSummary: [typeof summary === "string" ? summary : "", q.claimSummary, change.wordedSummary ?? q.wordedSummary, ...prose].join("\n") }, c);
      if (check.verdict === "LOCKED_UNKNOWN") throw new ProtectedUnknownLockedError(check.lockId);
    }
    if (Buffer.byteLength(JSON.stringify([before, after])) > 4 * 1024 * 1024) throw new RangeError("Receipt too large");
    await tx`INSERT INTO rpe_v5.rpe_kernel_receipt(receipt_id,world_id,branch_id,reality_id,state_seq,literary_turn_seq,take_id,
      beat_index,world_clock_ms,actor_seat,op_kind,target_entity_ids,target_place_id,before_slice,after_slice,
      worded_summary,sovereignty_snapshot,blueprint_id,blueprint_semver,created_at)
      VALUES(${id},${c.worldId},${c.branchId},${c.realityId},${n},${c.literaryTurnSeq},${q.takeId ?? null},${q.beatIndex ?? 0},
        ${change.clockMs ?? h.clockEpochMs},${q.actorSeat},${opKind},${ids},${change.targetPlaceId ?? null},
        ${json(tx, before)},${json(tx, after)},${change.wordedSummary ?? q.wordedSummary ?? opKind},${json(tx, c.sovereigntyProfile)},
        ${change.blueprintId ?? q.blueprintId ?? null},${change.blueprintSemver ?? q.blueprintSemver ?? null},${Date.now()})`;
    if (revs.length) await projectPhysicalChanges(tx, c, revs, id);
    await applyProjections(tx, c, after,id);
    if (supersedes) await tx`UPDATE rpe_v5.rpe_kernel_receipt SET superseded_by_receipt_id=${id}
      WHERE receipt_id=${supersedes} AND world_id=${c.worldId} AND branch_id=${c.branchId}`;
    // A turn can emit several receipts. Probe at most 5,001 index entries,
    // independent of the number of turns or the age of the branch.
    const [due] = await tx`SELECT 1 FROM rpe_v5.rpe_kernel_receipt
      WHERE world_id=${c.worldId} AND branch_id=${c.branchId} AND state_seq>coalesce(
        (SELECT at_state_seq FROM rpe_v5.rpe_branch_snapshot WHERE snapshot_id=${c.baseSnapshotId}),0)
      ORDER BY state_seq DESC OFFSET 5000 LIMIT 1`;
    if (due && !dispatch) await materializeBranchSnapshot(tx, c, q.signal);
    q.signal?.throwIfAborted();
    return { result: { receiptId: id, headSeq: n, stateSeq: n, literaryTurnSeq: c.literaryTurnSeq, turnSeq: c.headTurnSeq, realityId: c.realityId,
      ...(after.story && { story: after.story }) }, compact: !!due };
  });
  if (compact && dispatch) await dispatch(q, result.headSeq, result.receiptId);
  return result;
}

async function storyChange(tx: TransactionSql, c: Cut, edit: StoryEdit, create: boolean): Promise<Change> {
  const { horizonId, kind } = edit;
  if (!horizonId) throw new Error("Missing horizon id");
  const [old] = await tx<StoryHorizon[]>`SELECT horizon_id AS "horizonId",kind,title,payload_jsonb AS payload,
      due_clock_ms AS "dueClockMs",discovered_by_seat_ids AS "discoveredBySeatIds",deleted
    FROM (${storyRevisions(tx, c, { horizonId })}) current WHERE NOT deleted LIMIT 1`;
  if (create && old) throw new Error("Identity already in use");
  if (!create && old?.kind !== kind) throw new Error("Story record not found");
  const title = edit.title ?? old?.title;
  if (!title?.trim()) throw new Error("Invalid story title");
  const story: StoryHorizon = { horizonId, kind, title, payload: { ...old?.payload, ...edit.payload },
    dueClockMs: edit.dueClockMs ?? old?.dueClockMs ?? null,
    discoveredBySeatIds: edit.discoveredBySeatIds ?? old?.discoveredBySeatIds ?? [], deleted: false };
  return { before: { story: old ?? { ...story, deleted: true } }, after: { story } };
}

export async function commitKernelMutation(sql: Database, q: KernelMutation) {
  if ("story" in q) {
    return await mutate(sql, q, q.opKind, async (tx, c) => await storyChange(tx, c, q.story, q.opKind === "story.create"));
  }
  if ("sovereignty" in q) {
    if (!kernelValidators.sovereigntyProfile.check(q.sovereignty)) throw new RangeError("Invalid sovereignty");
    return await mutate(sql, q, q.opKind, async (_, c) => ({
      before: { sovereignty: c.sovereigntyProfile }, after: { sovereignty: q.sovereignty },
    }));
  }
  if (!q.entities.length) throw new Error("Missing entity changes");
  return await mutate(sql, q, q.opKind, async (_, c) => ({
    after: { revisions: q.entities.map(entity => revision(c, entity)) }, targetPlaceId: q.targetPlaceId,
  }));
}

export function undoKernelReceipt(sql: Database, q: WriteRequest & { receiptId: string }) {
  return mutate(sql, q, "undo", async (tx, c) => {
    const [r] = await tx`SELECT * FROM rpe_v5.rpe_kernel_receipt WHERE receipt_id=${q.receiptId}
      AND world_id=${c.worldId} AND branch_id=${c.branchId} AND reality_id=${c.realityId}
      AND superseded_by_receipt_id IS NULL LIMIT 1 FOR UPDATE`;
    if (!r || !Object.keys(r.before_slice).length) throw new Error("No reversible receipt");
    const publication:Delta["ingestion"]=r.before_slice.ingestion;
    if (publication && (r.op_kind!=="ingestion.commit" || publication.jobId!==r.take_id ||
      Number(r.state_seq)!==q.expectedHeadSeq)) throw new Error("Receipt has downstream effects");
    const effects = r.after_slice as Delta;
    const blueprints = effects.blueprints?.map(({kind,key})=>({kind,key})) ?? [];
    const portals = (effects.portals ?? (effects.portal ? [effects.portal] : [])).map(p=>p.portalId);
    const horizons = (effects.horizons ?? (effects.story ? [effects.story] : [])).map(h=>h.horizonId);
    const [dependent] = await tx`SELECT 1 WHERE EXISTS (SELECT FROM rpe_v5.rpe_cast_episode
        WHERE source_receipt_ids @> ARRAY[${q.receiptId}]::uuid[]
          AND NOT (branch_id=${c.branchId} AND episode_id=ANY(${publication?.memoryIds ?? []}::uuid[])))
      OR EXISTS (SELECT FROM rpe_v5.rpe_kernel_receipt k WHERE k.world_id=${c.worldId} AND k.branch_id=${c.branchId}
        AND k.state_seq>${r.state_seq} AND k.superseded_by_receipt_id IS NULL AND (
          k.target_entity_ids && ${r.target_entity_ids}::text[] OR k.after_slice->'sourceReceiptIds' ? ${q.receiptId}
          OR EXISTS (SELECT 1 FROM jsonb_array_elements(coalesce(k.after_slice->'portals',jsonb_build_array(k.after_slice->'portal'))) b
            WHERE b->>'portalId'=ANY(${portals}::text[]))
          OR k.after_slice->'lock'->>'lockId'=${r.after_slice.lock?.lockId ?? null}
          OR (${!!r.after_slice.sovereignty} AND (k.after_slice ? 'sovereignty' OR
            (k.op_kind='wiki.toggle' AND k.before_slice->'profile' IS DISTINCT FROM k.after_slice->'profile')))
          OR EXISTS (SELECT 1 FROM jsonb_array_elements(${json(tx,blueprints)}) a
            CROSS JOIN jsonb_array_elements(k.after_slice->'blueprints') b
            WHERE a->'key'->>'blueprint_id'=b->'key'->>'blueprint_id'
              AND (a->>'kind'='mount' OR b->>'kind'='mount' OR (a->>'kind'=b->>'kind' AND a->'key'=b->'key')))
          OR EXISTS (SELECT 1 FROM jsonb_array_elements(coalesce(k.after_slice->'horizons',jsonb_build_array(k.after_slice->'story'))) b
            WHERE k.reality_id=${r.reality_id} AND b->>'horizonId'=ANY(${horizons}::text[]))
          OR k.target_place_id=${r.target_place_id}
          OR EXISTS (SELECT FROM jsonb_array_elements(${json(tx, r.after_slice.realities ?? [])}) h
            WHERE h->>'realityId'=k.reality_id OR EXISTS (SELECT FROM jsonb_array_elements(k.after_slice->'realities') later
              WHERE later->>'realityId'=h->>'realityId')))) LIMIT 1`;
    if (dependent) throw new Error("Receipt has downstream effects");
    if (r.before_slice.blueprints?.length) await checkBlueprintUniqueKeys(tx, c, r.before_slice.blueprints);
    return { before: r.after_slice, after: r.before_slice, targetEntityIds: r.target_entity_ids,
      blueprintId: r.blueprint_id, blueprintSemver: r.blueprint_semver,
      targetPlaceId: r.target_place_id, supersedes: q.receiptId };
  }).catch((error: unknown) => {
    // A collision can be found by the inherited-key check or while publishing
    // the restored pointers. Let the transaction roll back before mapping it.
    if (error instanceof Error && (error.message.startsWith("Blueprint unique_key conflict") ||
      "code" in error && error.code === "23505" && ("constraint_name" in error
        ? error.constraint_name === "rpe_bp_head_unique_key_idx" : error.message.includes("rpe_bp_head_unique_key_idx")))) {
      throw Object.assign(new Error("Another live record already uses this value.", { cause: error }),
        { status: 409, code: "blueprint_unique_key_conflict" });
    }
    throw error;
  });
}
