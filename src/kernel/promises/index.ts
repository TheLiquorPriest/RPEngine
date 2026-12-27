// CORE §§2.1–2.3, 6.6. Revisioned world promises and short-lived structural claims.
// The caller owns the release/settlement transaction and its branch head CAS.
import type { Fragment, Row, TransactionSql } from "postgres";
import { json, lineage, pageSize, readCut, type BranchKey, type Cut, type Database, type Scope } from "../cow/read";
import { HeadSeqConflictError, lockBranch } from "../cow/write";
import { kernelValidators, type HorizonTier, type OffscreenSpec, type SovereigntyProfile } from "../types";

export interface PromiseEpoch {
  turnSeq: number;
  takeId: string;
  pathEpoch: number;
}
export type PromiseStatus = "promised" | "claimed" | "settled" | "landed_otherwise" | "superseded" | "dropped";
export interface PromiseDraft extends PromiseEpoch {
  promiseId: string;
  beatIndex: number;
  realityId?: string;
  horizonTier?: HorizonTier;
  dueClockMs?: number;
  triggerConditionMd?: string;
  offscreenSpec?: OffscreenSpec;
  kind: "inventory_currency" | "spatial_travel" | "entity_detail" | "clock_obligation" | "consequence_ruling" | "offscreen_character_beat";
  canonicalTargetId?: string;
  reconciliationUnitKey?: string;
  dependsOnIds: readonly string[];
  publicTitle: string;
  spec: object;
  patches: readonly unknown[];
  proseAdditionsMd: string;
  sovereigntyPole: "cold_entropy" | "plausible_drama" | "story_defined";
  sovereigntySnapshot: SovereigntyProfile;
  affectedWorkspaceIds: readonly string[];
  witnessSeatIds: readonly string[];
}
export interface PromiseRecord extends PromiseDraft, BranchKey {
  horizonTier: HorizonTier;
  realityId: string;
  status: PromiseStatus;
  stateSeq: number;
  createdAt: number;
  landedOtherwise?: object;
  settledAtStateSeq?: number;
  deleted: boolean;
}

export type PromiseRevision = PromiseRecord;

export function validatePromiseHorizon(p:Pick<PromiseDraft,"kind"|"horizonTier"|"dueClockMs"|"triggerConditionMd"|"offscreenSpec">) {
  if (!kernelValidators.horizonTier.check(p.horizonTier ?? "turn") ||
    p.dueClockMs!==undefined && !Number.isFinite(p.dueClockMs) ||
    p.triggerConditionMd!==undefined && !p.triggerConditionMd.trim() ||
    (p.kind==="offscreen_character_beat" ? !kernelValidators.offscreenSpec.check(p.offscreenSpec) : p.offscreenSpec!==undefined))
    throw new TypeError("Invalid promise horizon or off-screen specification");
}

function revision(r: Row): PromiseRevision {
  return {
    worldId:r.world_id,branchId:r.branch_id,realityId:r.reality_id,promiseId:r.promise_id,
    stateSeq:Number(r.state_seq),turnSeq:Number(r.literary_turn_seq),takeId:r.take_id,
    horizonTier:r.horizon_tier,dueClockMs:r.due_clock_ms ?? undefined,triggerConditionMd:r.trigger_condition_md ?? undefined,
    offscreenSpec:r.offscreen_spec_jsonb ?? undefined,
    pathEpoch:r.path_epoch,beatIndex:r.beat_index,kind:r.kind,status:r.status,
    canonicalTargetId:r.canonical_target_id ?? undefined,reconciliationUnitKey:r.reconciliation_unit_key ?? undefined,
    dependsOnIds:r.depends_on_ids,publicTitle:r.public_title,spec:r.spec_jsonb,patches:r.patches_jsonb,
    proseAdditionsMd:r.prose_additions_md,sovereigntyPole:r.sovereignty_pole,sovereigntySnapshot:r.sovereignty_snapshot,
    affectedWorkspaceIds:r.affected_workspace_ids,witnessSeatIds:r.witness_seat_ids,
    landedOtherwise:r.landed_otherwise_jsonb ?? undefined,
    settledAtStateSeq:r.settled_at_state_seq == null ? undefined : Number(r.settled_at_state_seq),
    createdAt:Number(r.created_at),deleted:r.deleted,
  };
}

// Seek the winner for a single id first. A tombstone or settlement in a child
// must hide its parent's open revision even on an open-only page.
function latest(sql: Database, cut: Cut, id: Fragment) {
  return sql`select found.* from slices x cross join lateral (
    select * from rpe_v5.rpe_promise_ledger source where world_id=${cut.worldId} and branch_id=x.branch_id
      and promise_id=${id} and state_seq<=x.max_seq order by state_seq desc limit 1
  ) found order by x.ord desc limit 1`;
}

export async function readPromise(sql: Database, scope: Scope, promiseId: string) {
  const cut=await readCut(sql,scope);
  const [row]=await sql`with slices as (${lineage(sql,cut)})
    select * from (${latest(sql,cut,sql`${promiseId}`)}) p where not deleted and reality_id=${cut.realityId} limit 1`;
  return row && revision(row);
}

function ready(sql: Database, cut: Cut) {
  return sql`not exists (select from unnest(p.depends_on_ids) d(id)
    left join lateral (${latest(sql,cut,sql`d.id`)}) parent on true
    where parent.promise_id is null or parent.deleted or parent.status not in ('settled','landed_otherwise'))`;
}

export interface PromiseQuery extends Scope {
  epoch?: PromiseEpoch;
  kind?: PromiseDraft["kind"];
  horizonTier?: HorizonTier;
  dueClockMs?: number;
  status?: PromiseStatus;
  openOnly?: boolean;
  readyOnly?: boolean;
  cursor?: {turnSeq:number; promiseId:string};
  limit?: number;
}
export async function listPromises(sql: Database, q: PromiseQuery) {
  const cut=await readCut(sql,q), limit=pageSize(q.limit);
  const rows=await sql`with slices as materialized (${lineage(sql,cut)})
    select p.* from slices l join rpe_v5.rpe_promise_ledger p on p.world_id=${cut.worldId}
      and p.branch_id=l.branch_id and p.state_seq<=l.max_seq
    where not p.deleted and p.reality_id=${cut.realityId}
      ${q.kind ? sql`and p.kind=${q.kind}` : sql``}
      ${q.status ? sql`and p.status=${q.status}` : sql``}
      ${q.horizonTier ? sql`and p.horizon_tier=${q.horizonTier}` : sql``}
      ${q.dueClockMs!==undefined ? sql`and p.due_clock_ms<=${q.dueClockMs}` : sql``}
      ${q.epoch ? sql`and p.literary_turn_seq=${q.epoch.turnSeq} and p.take_id=${q.epoch.takeId}
        and p.path_epoch=${q.epoch.pathEpoch}` : sql``}
      ${q.readyOnly ? sql`and p.status='promised' and ${ready(sql,cut)}` :
        q.openOnly ? sql`and p.status in ('promised','claimed')` : sql``}
      ${q.cursor ? sql`and (p.literary_turn_seq,p.promise_id)>(${q.cursor.turnSeq},${q.cursor.promiseId})` : sql``}
      and exists (select from (${latest(sql,cut,sql`p.promise_id`)}) winner
        where winner.branch_id=p.branch_id and winner.state_seq=p.state_seq)
    order by p.literary_turn_seq,p.promise_id limit ${limit+1}`;
  const items=rows.slice(0,limit).map(revision), last=items.at(-1);
  return {items,nextCursor:rows.length>limit && last ? {turnSeq:last.turnSeq,promiseId:last.promiseId} : null};
}

export function nextPromiseWave(sql: Database, q: PromiseQuery & {epoch:PromiseEpoch}) {
  return listPromises(sql,{...q,readyOnly:true});
}

export async function isCurrentPromiseEpoch(tx: TransactionSql, key: BranchKey & PromiseEpoch) {
  await lockBranch(tx,key);
  const [row]=await tx`select 1 from rpe_v5.rpe_chronicle_turn where world_id=${key.worldId}
    and branch_id=${key.branchId} and turn_seq=${key.turnSeq} and active_take_id=${key.takeId}
    and path_epoch=${key.pathEpoch} limit 1`;
  return !!row;
}

async function append(tx: TransactionSql, c: Cut, p: PromiseDraft, status: PromiseStatus, created: number,
  otherwise?: object, deleted=false) {
  validatePromiseHorizon(p);
  if (p.realityId!==undefined && p.realityId!==c.realityId) throw new HeadSeqConflictError(c.seq);
  const settled=status==="settled" || status==="landed_otherwise";
  const [row]=await tx`insert into rpe_v5.rpe_promise_ledger(
    world_id,branch_id,promise_id,state_seq,reality_id,literary_turn_seq,take_id,beat_index,path_epoch,kind,status,
    canonical_target_id,reconciliation_unit_key,depends_on_ids,public_title,spec_jsonb,patches_jsonb,prose_additions_md,
    sovereignty_pole,sovereignty_snapshot,affected_workspace_ids,witness_seat_ids,landed_otherwise_jsonb,
    settled_at_state_seq,deleted,created_at,horizon_tier,due_clock_ms,trigger_condition_md,offscreen_spec_jsonb)
    values (${c.worldId},${c.branchId},${p.promiseId},${c.seq},${c.realityId},${p.turnSeq},${p.takeId},${p.beatIndex},
      ${p.pathEpoch},${p.kind},${status},${p.canonicalTargetId ?? null},${p.reconciliationUnitKey ?? null},
      ${[...p.dependsOnIds]}::text[],${p.publicTitle},${json(tx,p.spec)},${json(tx,p.patches)},${p.proseAdditionsMd},
      ${p.sovereigntyPole},${json(tx,p.sovereigntySnapshot)},${[...p.affectedWorkspaceIds]}::text[],${[...p.witnessSeatIds]}::text[],
      ${otherwise ? json(tx,otherwise) : null},${settled ? c.seq : null},${deleted},${created},${p.horizonTier ?? "turn"},
      ${p.dueClockMs ?? null},${p.triggerConditionMd ?? null},${p.offscreenSpec ? json(tx,p.offscreenSpec) : null}) returning *`;
  return revision(row);
}

async function checkCut(tx: TransactionSql, cut: Cut) {
  await lockBranch(tx,cut);
  const [current]=await tx`select 1 from rpe_v5.rpe_branch where world_id=${cut.worldId} and branch_id=${cut.branchId}
    and disposition in ('live','rehearsal') and head_seq=${cut.seq} limit 1`;
  if (!current || cut.historical) throw new HeadSeqConflictError(cut.seq);
}

// Insert parents first. Edges are immutable thereafter, so a cycle cannot
// enter even when several nodes share the same release transaction.
export function promisePole({master}:SovereigntyProfile):PromiseDraft["sovereigntyPole"] {
  return master<=0.33 ? "cold_entropy" : master>=0.67 ? "story_defined" : "plausible_drama";
}
export function promiseUnit(p:Pick<PromiseDraft,"reconciliationUnitKey"|"canonicalTargetId"|"kind"|"beatIndex">) {
  return p.reconciliationUnitKey ?? p.canonicalTargetId ?? p.kind+":"+p.beatIndex;
}
export async function createPromise(tx: TransactionSql, c: Cut, draft: Omit<PromiseDraft,"sovereigntyPole"> &
  {sovereigntyPole?:PromiseDraft["sovereigntyPole"]}) {
  const p={...draft,reconciliationUnitKey:promiseUnit(draft),sovereigntyPole:draft.sovereigntyPole ?? promisePole(c.sovereigntyProfile)};
  await checkCut(tx,c);
  if (!await isCurrentPromiseEpoch(tx,{...c,turnSeq:p.turnSeq,takeId:p.takeId,pathEpoch:p.pathEpoch})) return null;
  if (!p.promiseId?.trim()) throw new TypeError("promiseId must be non-empty");
  if (!p.publicTitle?.trim()) throw new TypeError("publicTitle must be non-empty");
  if (p.dependsOnIds.includes(p.promiseId)) throw new TypeError("dependsOnIds includes this promiseId");
  if (!p.reconciliationUnitKey.trim()) throw new TypeError("reconciliationUnitKey must be non-empty");
  const [conflict]=await tx`with slices as materialized (${lineage(tx,c)})
    select exists(select from (${latest(tx,c,tx`${p.promiseId}`)}) prev) as duplicate,
    exists(select from unnest(${[...p.dependsOnIds]}::text[]) d(id)
      left join lateral (${latest(tx,c,tx`d.id`)}) parent on true where parent.promise_id is null or parent.deleted
        or parent.status in ('superseded','dropped') or parent.reality_id<>${c.realityId}
        or parent.literary_turn_seq>${p.turnSeq} or (parent.literary_turn_seq=${p.turnSeq} and
          (parent.take_id<>${p.takeId} or parent.path_epoch<>${p.pathEpoch}))) as missing,
    exists(select from slices l join rpe_v5.rpe_promise_ledger a on a.branch_id=l.branch_id and a.state_seq<=l.max_seq
      where a.world_id=${c.worldId} and a.reality_id=${c.realityId} and a.literary_turn_seq=${p.turnSeq}
        and a.take_id=${p.takeId} and a.path_epoch=${p.pathEpoch} and
        (a.canonical_target_id=${p.canonicalTargetId ?? null} or a.reconciliation_unit_key=${p.reconciliationUnitKey ?? null})
        and exists (select from (${latest(tx,c,tx`a.promise_id`)}) w where not w.deleted
          and w.status not in ('superseded','dropped') and w.branch_id=a.branch_id and w.state_seq=a.state_seq)) as owned`;
  if (conflict.missing) throw new RangeError("dependsOnIds contains a missing or inactive promise");
  if (conflict.duplicate || conflict.owned) throw new HeadSeqConflictError(c.seq);
  return append(tx,c,p,"promised",Date.now());
}

export interface PromiseChange extends PromiseEpoch {
  promiseId:string;
  expectedStateSeq:number;
  status:Exclude<PromiseStatus,"promised">;
  patches?:readonly unknown[];
  proseAdditionsMd?:string;
  landedOtherwise?:object;
}
export async function updatePromise(tx:TransactionSql,c:Cut,change:PromiseChange,deleted=false) {
  await checkCut(tx,c);
  if (!await isCurrentPromiseEpoch(tx,{...c,...change})) return null;
  const [row]=await tx`with slices as materialized (${lineage(tx,c)})
    select p.*,${ready(tx,c)} as ready from (${latest(tx,c,tx`${change.promiseId}`)}) p limit 1`;
  if (!row || row.deleted || Number(row.state_seq)!==change.expectedStateSeq || row.reality_id!==c.realityId ||
      Number(row.literary_turn_seq)!==change.turnSeq || row.take_id!==change.takeId || row.path_epoch!==change.pathEpoch ||
      !["promised","claimed"].includes(row.status)) throw new HeadSeqConflictError(c.seq);
  if (change.status==="claimed" && row.status!=="promised" ||
      !row.ready && change.status!=="dropped" && change.status!=="superseded" ||
      (change.status==="landed_otherwise")!==!!change.landedOtherwise || deleted && change.status!=="dropped")
    throw new RangeError("Invalid promise transition");
  const old=revision(row);
  return append(tx,c,{...old,patches:change.patches ?? old.patches,proseAdditionsMd:change.proseAdditionsMd ?? old.proseAdditionsMd},
    change.status,old.createdAt,change.landedOtherwise,deleted);
}

export function deletePromise(tx:TransactionSql,c:Cut,key:Omit<PromiseChange,"status">) {
  return updatePromise(tx,c,{...key,status:"dropped"},true);
}

export type ClaimStage = "live_turn" | "clerk" | "keeper" | "castlife" | "build_further" | "external_mcp";
export interface ClaimHolder extends BranchKey {
  claimKey: string;
  holderRunId: string;
  holderSeat: string;
  holderStage: ClaimStage;
}
export interface StructuralClaimLease extends ClaimHolder {
  leaseEpoch: number;
  holderStatus: "active" | "paused" | "faulted";
  heartbeatAt: number;
  expiresAt: number;
}
function lease(r:Row):StructuralClaimLease {
  return {worldId:r.world_id,branchId:r.branch_id,claimKey:r.claim_key,holderRunId:r.holder_run_id,
    holderSeat:r.holder_seat,holderStage:r.holder_stage,leaseEpoch:Number(r.lease_epoch),
    holderStatus:r.holder_status,heartbeatAt:Number(r.heartbeat_at),expiresAt:Number(r.expires_at)};
}
export async function readClaimLeases(sql:Database,key:BranchKey,keys:readonly string[]) {
  const found=await sql`select * from rpe_v5.rpe_structural_claim_lease where world_id=${key.worldId}
    and branch_id=${key.branchId} and claim_key=any(${[...keys]}::text[])
    and (holder_status<>'active' or expires_at>floor(extract(epoch from clock_timestamp())*1000))
    order by claim_key limit ${keys.length}`;
  return found.map(lease);
}

function expires(ttlMs:number) {
  if (!Number.isSafeInteger(ttlMs) || ttlMs<1 || ttlMs>15000) throw new RangeError("Invalid lease TTL");
  return ttlMs;
}

// A losing INSERT locks the conflicting row until transaction end. Paused
// and faulted holders stay visible for the explicit contention decision.
export async function acquireClaimLease(tx:TransactionSql,h:ClaimHolder,ttlMs=15000) {
  const [row]=await tx`insert into rpe_v5.rpe_structural_claim_lease as old
    (world_id,branch_id,claim_key,holder_run_id,holder_seat,holder_stage,lease_epoch,heartbeat_at,expires_at)
    select ${h.worldId},${h.branchId},${h.claimKey},${h.holderRunId},${h.holderSeat},${h.holderStage},1,ms,ms+${expires(ttlMs)}
      from (select floor(extract(epoch from clock_timestamp())*1000)::bigint ms) stamp
    on conflict(world_id,branch_id,claim_key) do update set holder_run_id=excluded.holder_run_id,
      holder_seat=excluded.holder_seat,holder_stage=excluded.holder_stage,lease_epoch=old.lease_epoch+1,
      heartbeat_at=excluded.heartbeat_at,expires_at=excluded.expires_at,holder_status='active'
      where old.holder_status='active' and old.expires_at<=excluded.heartbeat_at returning *`;
  if (row) return {acquired:true as const,lease:lease(row)};
  const [prior]=await tx`select * from rpe_v5.rpe_structural_claim_lease where world_id=${h.worldId}
    and branch_id=${h.branchId} and claim_key=${h.claimKey} limit 1`;
  return {acquired:false as const,lease:lease(prior)};
}

function held(tx:TransactionSql,h:StructuralClaimLease) {
  return tx`world_id=${h.worldId} and branch_id=${h.branchId} and claim_key=${h.claimKey}
    and holder_run_id=${h.holderRunId} and holder_seat=${h.holderSeat} and holder_stage=${h.holderStage}
    and lease_epoch=${h.leaseEpoch} and holder_status=${h.holderStatus}`;
}
export async function renewClaimLease(tx:TransactionSql,h:StructuralClaimLease,
  status:StructuralClaimLease["holderStatus"]="active",ttlMs=15000) {
  const [r]=await tx`update rpe_v5.rpe_structural_claim_lease set heartbeat_at=ms,expires_at=ms+${expires(ttlMs)},
    holder_status=${status} from (select floor(extract(epoch from clock_timestamp())*1000)::bigint ms) stamp
    where ${held(tx,h)} and (holder_status<>'active' or expires_at>ms) returning *`;
  return r ? lease(r) : null;
}
export async function releaseClaimLease(tx:TransactionSql,h:StructuralClaimLease) {
  // Keep the counter after release. A delayed heartbeat can never regain an old epoch.
  const result=await tx`update rpe_v5.rpe_structural_claim_lease set holder_status='active',expires_at=0
    where ${held(tx,h)} and expires_at<>0`;
  return result.count===1;
}
