// CORE §2.1, §3.1 and §3.3. One lock, CAS and causal receipt for a complete mutation.
import type { Fragment, TransactionSql, Row } from "postgres";
import { materializeBranchSnapshot, storyTimeCut, snapshotWorker, type SnapshotOptions } from "./index";
import { atomic, branchHeader, effective, hydrateEntity, json, lineage, realityAt, scopeAt, storyRevisions,
  type Scope, type EntityState, type Cut, type Database } from "./read";
import { applyProjections, checkBlueprintUniqueKeys, type Delta, type Revision, type StoryHorizon } from "./projections";
import { relationsAt, upsertRelation } from "../entities/relations";
import { projectPhysicalChanges } from "../conservation";
import { checkProtectedUnknowns, ProtectedUnknownLockedError } from "../entities/locks";
import { kernelValidators, type SovereigntyProfile } from "../types";

export interface WriteRequest extends Omit<Scope, "asOfTurnSeq" | "asOfStateSeq">, SnapshotOptions {
  expectedHeadSeq: number; literaryTurnSeq?: number | null; actorSeat: string; takeId?: string; beatIndex?: number;
  wordedSummary?: string; blueprintId?: string; blueprintSemver?: string;
  conservationGroupId?:string;
  readVersionVector?:Readonly<Record<string,number>>;
  callerRole?: string; confirmProtectedUnlock?: boolean;
  scopeTags?: string[]; claimSummary?: string; sourceReceiptIds?: string[]; signal?: AbortSignal;
}
type StoryEdit = Pick<StoryHorizon, "horizonId" | "kind"> &
  Partial<Pick<StoryHorizon, "title" | "payload" | "dueClockMs" | "discoveredBySeatIds">>;
export type KernelMutation = WriteRequest & (
  | { opKind: string; entities: EntityState[]; targetPlaceId?: string }
  | { opKind: "story.create" | "story.update"; story: StoryEdit }
  | { opKind: "relation.upsert" | "relation.retire"; relations: NonNullable<Delta["relations"]> }
  | { opKind: "sovereignty"; sovereignty: SovereigntyProfile }
);
export interface MutationResult {
  receiptId: string; stateSeq: number; literaryTurnSeq: number | null; turnSeq: number; headSeq: number; realityId: string;
  story?: StoryHorizon;
}
export class HeadSeqConflictError extends Error {
  readonly status = 409;
  readonly code = "head_seq_conflict";
  constructor(readonly expectedHeadSeq: number,readonly details?:Record<string,unknown>) {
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

async function capture(tx: TransactionSql, c: Cut, revisions: Revision[],reads:Record<string,number>) {
  const keys = revisions.map(v => [v.realityId, v.entity.entityId]);
  if (new Set(keys.map(k => JSON.stringify(k))).size !== keys.length) throw new Error("Duplicate revision");
  const rows = await tx`SELECT e.state_json,e.reality_id,e.entity_id,e.state_seq FROM (${effective(tx, c, true)}) e
    JOIN jsonb_array_elements(${json(tx, keys)}) k ON e.entity_id=k->>1 AND e.reality_id=k->>0 LIMIT ${keys.length}`;
  for (const row of rows) reads["entity:"+row.reality_id+":"+row.entity_id] ??= Number(row.state_seq);
  const byId = new Map(rows.map(r => [JSON.stringify([r.reality_id, r.entity_id]), hydrateEntity(r.state_json)]));
  return revisions.map(({ realityId, entity: input }, i) => {
    const entity = hydrateEntity(input);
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

function vectorKeys(d:Delta) {
  return [
    ...d.revisions?.map(r=>"entity:"+r.realityId+":"+r.entity.entityId) ?? [],
    ...d.relations?.map(r=>"relation:"+r.relationId) ?? [],
    ...(d.custodies ?? (d.custody ? [d.custody] : [])).map(x=>"custody:"+x.actorId+":"+x.itemId),
    ...d.blueprints?.map(({kind,key})=>"store:"+kind+":"+JSON.stringify(Object.entries(key).sort(([a],[b])=>a.localeCompare(b)))) ?? [],
    ...d.realities?.map(r=>"clock:"+r.realityId) ?? [],
  ];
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
    let reads={...q.readVersionVector};
    if (revs.length) before.revisions = await capture(tx, c, revs,reads);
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
    const keys=vectorKeys(after);
    const conserved=revs.some(r=>r.entity.physicalParent || r.entity.physical) ||
      before.revisions?.some(r=>r.entity.physicalParent || r.entity.physical) || after.relations?.length ||
      after.custody || after.custodies?.length || after.blueprints?.some(b=>b.kind==="record") ||
      opKind==="physical.transfer" || opKind.startsWith("belongings.");
    const group=q.conservationGroupId ?? (conserved && !before.ingestion ? id : null);
    const writes=Object.fromEntries(keys.map(key=>[key,n]));
    if (q.sourceReceiptIds?.length) {
      const sources=await tx`select write_version_vector from rpe_v5.rpe_kernel_receipt
        where receipt_id=any(${q.sourceReceiptIds}::uuid[]) order by state_seq limit ${q.sourceReceiptIds.length}`;
      reads=Object.assign({},...sources.map(s=>s.write_version_vector),reads);
    }
    await tx`INSERT INTO rpe_v5.rpe_kernel_receipt(receipt_id,world_id,branch_id,reality_id,state_seq,literary_turn_seq,take_id,
      beat_index,world_clock_ms,actor_seat,op_kind,target_entity_ids,target_place_id,before_slice,after_slice,
      worded_summary,sovereignty_snapshot,blueprint_id,blueprint_semver,created_at,conservation_group_id,read_version_vector,write_version_vector)
      VALUES(${id},${c.worldId},${c.branchId},${c.realityId},${n},${c.literaryTurnSeq},${q.takeId ?? null},${q.beatIndex ?? 0},
        ${change.clockMs ?? h.clockEpochMs},${q.actorSeat},${opKind},${ids},${change.targetPlaceId ?? null},
        ${json(tx, before)},${json(tx, after)},${change.wordedSummary ?? q.wordedSummary ?? opKind},${json(tx, c.sovereigntyProfile)},
        ${change.blueprintId ?? q.blueprintId ?? null},${change.blueprintSemver ?? q.blueprintSemver ?? null},${Date.now()},${group},${json(tx,reads)},${json(tx,writes)})`;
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
  if ("relations" in q) {
    if (q.relations.length!==1) throw new RangeError("Choose one relation.");
    const [relation]=q.relations;
    if (q.opKind==="relation.upsert") return upsertRelation(sql,{...q,relation});
    return mutate(sql,q,q.opKind,async(tx,c)=>{
      const [old]=await relationsAt(tx,c,{relationId:relation.relationId},true);
      if (!old) throw new HeadSeqConflictError(q.expectedHeadSeq);
      return {before:{relations:[old]},after:{relations:[{...old,deleted:true}]},
        targetEntityIds:[old.fromEntityId,old.toEntityId]};
    });
  }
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

function conservationConflict(groupId:string,legs:Row[],beats:Row[],newer?:Row) {
  const changedBy=["Keeper","Clerk","Stage Director","keeper","clerk","stage-director"].includes(newer?.actor_seat)
    ? "settling_turn" : "newer_edit";
  const touched=new Set([...Object.keys(newer?.write_version_vector ?? {}),...Object.keys(newer?.read_version_vector ?? {})]);
  function targetId(leg:Row,key:string) {
    for (const item of (leg.after_slice as Delta).blueprints ?? []) {
      if (vectorKeys({blueprints:[item]})[0]!==key) continue;
      if (item.kind==="record") return item.key.record_id;
      if (item.kind==="component" || item.kind==="tick") return item.key.entity_id;
      return item.kind==="archetype" ? item.key.archetype_id : item.key.blueprint_id;
    }
    return key.replace(/^(?:entity|custody):[^:]+:|^(?:relation|clock):/,"");
  }
  const conflict=(leg:Row,key:string)=>({receiptId:leg.receipt_id,entityOrStoreId:targetId(leg,key),changedBy,
    ...newer?.literary_turn_seq!=null && {conflictingTurnSeq:Number(newer.literary_turn_seq)}});
  const all=legs.flatMap(leg=>{
    const keys=Object.keys(leg.write_version_vector);
    return (keys.length ? keys : leg.target_entity_ids.length ? leg.target_entity_ids : [leg.receipt_id])
      .map((key:string)=>({key,leg}));
  });
  const affected=all.filter(({key,leg})=>touched.has(key) || leg.superseded_by_receipt_id);
  const conflictingLegs=(affected.length ? affected : all).map(({key,leg})=>conflict(leg,key));
  const readByProseTurnSeqs=[...new Set(beats.map(b=>Number(b.turnSeq)))];
  return Object.assign(new Error("A conservation leg has changed."),{status:409,code:"conservation_undo_conflict",
    details:{conservationGroupId:groupId,conflictingLegs,readByProseTurnSeqs}});
}

// The first preimage and last postimage of each identity are the endpoints of
// the whole operation. Restore each identity once even when legs share a store.
function combine(legs:Row[],side:"before_slice"|"after_slice",groupId:string) {
  const out:Delta={};
  const seen=new Set<string>();
  for (const row of side==="before_slice" ? legs : legs.toReversed()) {
    const d=row[side] as Delta;
    for (const v of d.revisions ?? []) {
      const k=vectorKeys({revisions:[v]})[0];
      if (!seen.has(k)) (out.revisions ??= []).push(v);
      seen.add(k);
    }
    for (const v of d.relations ?? []) {
      const k=vectorKeys({relations:[v]})[0];
      if (!seen.has(k)) (out.relations ??= []).push(v);
      seen.add(k);
    }
    for (const v of d.blueprints ?? []) {
      const k=vectorKeys({blueprints:[v]})[0];
      if (!seen.has(k)) (out.blueprints ??= []).push(v);
      seen.add(k);
    }
    for (const v of d.custodies ?? (d.custody ? [d.custody] : [])) {
      const k=vectorKeys({custody:v})[0];
      if (!seen.has(k)) (out.custodies ??= []).push(v);
      seen.add(k);
    }
    for (const [key,value] of Object.entries(d)) {
      if (["revisions","relations","blueprints","custody","custodies","sourceReceiptIds","journal","blueprintCalls"].includes(key)) continue;
      if (Object.hasOwn(out,key)) throw conservationConflict(groupId,legs,[]);
      Object.assign(out,{[key]:value});
    }
  }
  return out;
}

async function reverseGroup(tx:TransactionSql,c:Cut,groupId:string,id:string,legs:Row[]) {
  for (;;) {
    const last=legs.at(-1);
    const page=await tx`select * from rpe_v5.rpe_kernel_receipt where world_id=${c.worldId}
    and branch_id=${c.branchId} and conservation_group_id=${groupId}
      ${last ? tx`and (state_seq,receipt_id)>(${last.state_seq},${last.receipt_id})` : tx``}
      order by state_seq,receipt_id limit 100 for update`;
    legs.push(...page);
    if (page.length<100) break;
  }
  const ids=legs.map(r=>r.receipt_id);
  const writes:Record<string,number>=Object.assign({},...legs.map(r=>r.write_version_vector));
  const keys=Object.keys(writes);
  const after=combine(legs,"after_slice",groupId);
  const before=combine(legs,"before_slice",groupId);
  const targets=[...new Set<string>(legs.flatMap(r=>r.target_entity_ids))];
  const [newer]=await tx`select actor_seat,literary_turn_seq,read_version_vector,write_version_vector from rpe_v5.rpe_kernel_receipt k where world_id=${c.worldId}
    and branch_id=${c.branchId} and state_seq>=${legs[0].state_seq} and receipt_id<>all(${ids}::uuid[])
    and (k.write_version_vector ?| ${keys}::text[] or k.read_version_vector ?| ${keys}::text[]
      or k.after_slice->'sourceReceiptIds' ?| ${ids}::text[])
    order by state_seq desc limit 1`;
  const beats:Row[]=[];
  for (;;) {
    const last=beats.at(-1);
    const page=await tx`select b.turn_seq::float8 as "turnSeq",b.take_id as "takeId",b.beat_index as "beatIndex"
    from rpe_v5.rpe_chronicle_beat b where b.world_id=${c.worldId} and b.branch_id=${c.branchId}
    and (b.receipt_ids && ${ids}::uuid[] or exists (select 1 from rpe_v5.rpe_kernel_receipt r
      where r.receipt_id=any(b.receipt_ids) and r.state_seq>=${legs[0].state_seq} and r.read_version_vector ?| ${keys}::text[]))
    ${last ? tx`and (b.turn_seq,b.take_id,b.beat_index)>(${last.turnSeq},${last.takeId},${last.beatIndex})` : tx``}
    order by b.turn_seq,b.take_id,b.beat_index limit 100`;
    beats.push(...page);
    if (page.length<100) break;
  }
  const [episode]=await tx`select 1 from rpe_v5.rpe_cast_episode where world_id=${c.worldId}
    and branch_id=${c.branchId} and source_receipt_ids && ${ids}::uuid[] limit 1`;
  const pointers=(after.blueprints ?? []).flatMap(v=>v.kind==="record" || v.kind==="component" ? [{
    bp:v.key.blueprint_id,reality:v.key.reality_id,tableId:v.kind==="record" ? v.key.table_id : v.key.component_id,
    recordId:v.kind==="record" ? v.key.record_id : v.key.entity_id,seq:writes[vectorKeys({blueprints:[v]})[0]]}] : []);
  const [moved]=await tx`select 1 where exists (
    select 1 from jsonb_array_elements(${json(tx,after.revisions ?? [])}) e
    left join rpe_v5.rpe_kernel_head_ptr h on h.branch_id=${c.branchId} and h.reality_id=e->>'realityId'
      and h.entity_id=e#>>'{entity,entityId}'
    where h.state_seq is distinct from (${json(tx,writes)}::jsonb->>('entity:'||(e->>'realityId')||':'||(e#>>'{entity,entityId}')))::bigint)
    or exists (select 1 from jsonb_array_elements(${json(tx,pointers)}) p
      left join rpe_v5.rpe_blueprint_head_ptr h on h.branch_id=${c.branchId} and h.reality_id=p->>'reality'
      and h.blueprint_id=p->>'bp' and h.table_id=p->>'tableId' and h.record_id=p->>'recordId'
      where h.state_seq is distinct from (p->>'seq')::bigint)
    or exists (select 1 from jsonb_array_elements(${json(tx,after.relations ?? [])}) p
      where (select max(state_seq) from rpe_v5.rpe_relation_rev where world_id=${c.worldId} and branch_id=${c.branchId}
        and reality_id=${c.realityId} and relation_id=p->>'relationId') is distinct from
        (${json(tx,writes)}::jsonb->>('relation:'||(p->>'relationId')))::bigint)
    or exists (select 1 from jsonb_array_elements(${json(tx,after.custodies ?? [])}) p
      where (select max(state_seq) from rpe_v5.rpe_cast_belief where world_id=${c.worldId} and branch_id=${c.branchId}
        and reality_id=${c.realityId} and actor_id=p->>'actorId' and subject_id=p->>'itemId'
        and subject_kind='item' and claim_facet='custody') is distinct from
        (${json(tx,writes)}::jsonb->>('custody:'||(p->>'actorId')||':'||(p->>'itemId')))::bigint)`;
  const preimages=new Set(vectorKeys(before));
  if (moved || newer || beats.length || episode || !keys.length || legs.some(r=>r.superseded_by_receipt_id ||
      r.reality_id!==c.realityId || vectorKeys(r.after_slice).some(k=>!preimages.has(k) || r.write_version_vector[k]!==Number(r.state_seq))))
    throw conservationConflict(groupId,legs,beats,newer);
  if (before.blueprints?.length) await checkBlueprintUniqueKeys(tx,c,before.blueprints);
  await tx`update rpe_v5.rpe_kernel_receipt set superseded_by_receipt_id=${id} where receipt_id=any(${ids}::uuid[])`;
  return {before:after,after:before,targetEntityIds:targets,undoneReceiptIds:ids as string[]};
}

// A job reverses newest first under one branch lock. In a physical revision
// history, skip both sides of pairs already reversed by this same job Undo.
export function outsideUndoGroup(sql:Database,c:Cut,state:Fragment,group?:string) {
  if (!group) return sql`true`;
  return sql`not exists (select from rpe_v5.rpe_kernel_receipt edit
    left join rpe_v5.rpe_kernel_receipt inverse on inverse.receipt_id=edit.superseded_by_receipt_id
    where edit.world_id=${c.worldId} and edit.branch_id=${c.branchId} and edit.state_seq=${state}
      and ((edit.op_kind='undo' and edit.take_id=${group} and edit.state_seq<${c.seq})
        or (inverse.op_kind='undo' and inverse.take_id=${group} and inverse.state_seq<${c.seq})))`;
}

export function undoKernelReceipt(sql: Database, q: WriteRequest & { receiptId: string; allowRevealEpisodes?: boolean }) {
  const legs:Row[]=[];
  let undoneReceiptIds=[q.receiptId],conservationGroupId:string|undefined;
  return mutate(sql, q, "undo", async (tx, c, id) => {
    const [r] = await tx`SELECT * FROM rpe_v5.rpe_kernel_receipt WHERE receipt_id=${q.receiptId}
      AND world_id=${c.worldId} AND branch_id=${c.branchId} AND reality_id=${c.realityId}
      LIMIT 1 FOR UPDATE`;
    if (r?.conservation_group_id) {
      conservationGroupId=r.conservation_group_id;
      const group=await reverseGroup(tx,c,r.conservation_group_id,id,legs);
      undoneReceiptIds=group.undoneReceiptIds;
      return group;
    }
    if (!r || r.superseded_by_receipt_id || !Object.keys(r.before_slice).length) throw new Error("No reversible receipt");
    const publication:Delta["ingestion"]=r.before_slice.ingestion;
    if (publication && (r.op_kind!=="ingestion.commit" || publication.jobId!==r.take_id ||
      Number(r.state_seq)!==q.expectedHeadSeq)) throw new Error("Receipt has downstream effects");
    const effects = r.after_slice as Delta;
    const blueprints = effects.blueprints?.map(({kind,key})=>({kind,key})) ?? [];
    const artifacts = (r.after_slice.artifacts ?? []).map(({artifactId,realityId}:{artifactId:string;realityId:string})=>
      ({artifactId,realityId}));
    const portals = (effects.portals ?? (effects.portal ? [effects.portal] : [])).map(p=>p.portalId);
    const horizons = (effects.horizons ?? (effects.story ? [effects.story] : [])).map(h=>h.horizonId);
    // Only editorial Undo strikes a reveal's own witnesses in this transaction.
    const ownReveal = q.allowRevealEpisodes === true && r.op_kind === "artifacts.reveal_artifact";
    const [dependent] = await tx`SELECT 1 WHERE EXISTS (SELECT FROM rpe_v5.rpe_cast_episode
        WHERE source_receipt_ids @> ARRAY[${q.receiptId}]::uuid[]
          AND NOT (branch_id=${c.branchId} AND episode_id=ANY(${publication?.memoryIds ?? []}::uuid[]))
          AND NOT (${ownReveal} AND world_id=${c.worldId} AND branch_id=${c.branchId}
            AND state_seq=${r.state_seq} AND source_receipt_ids=ARRAY[${q.receiptId}]::uuid[]
            AND source_artifact_id IS NOT NULL))
      OR EXISTS (SELECT FROM rpe_v5.rpe_kernel_receipt k WHERE k.world_id=${c.worldId} AND k.branch_id=${c.branchId}
        AND k.state_seq>${r.state_seq} AND k.state_seq<${c.seq} AND k.superseded_by_receipt_id IS NULL AND (
          k.target_entity_ids && ${r.target_entity_ids}::text[] OR k.after_slice->'sourceReceiptIds' ? ${q.receiptId}
          OR EXISTS (SELECT FROM jsonb_array_elements(${json(tx,artifacts)}) a
            CROSS JOIN jsonb_array_elements(k.after_slice->'artifacts') b
            WHERE a->>'artifactId'=b->>'artifactId' AND a->>'realityId'=b->>'realityId')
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
    if (dependent) throw new HeadSeqConflictError(q.expectedHeadSeq);
    if (r.before_slice.blueprints?.length) await checkBlueprintUniqueKeys(tx, c, r.before_slice.blueprints);
    return { before: r.after_slice, after: r.before_slice, targetEntityIds: r.target_entity_ids,
      blueprintId: r.blueprint_id, blueprintSemver: r.blueprint_semver,
      targetPlaceId: r.target_place_id, supersedes: q.receiptId };
  }).then(result=>({...result,undoneReceiptIds,conservationGroupId})).catch((error: unknown) => {
    // A collision can be found by the inherited-key check or while publishing
    // the restored pointers. Let the transaction roll back before mapping it.
    if (error instanceof Error && (error.message.startsWith("Blueprint unique_key conflict") ||
      "code" in error && error.code === "23505" && ("constraint_name" in error
        ? error.constraint_name === "rpe_bp_head_unique_key_idx" : error.message.includes("rpe_bp_head_unique_key_idx")))) {
      if (conservationGroupId) throw Object.assign(conservationConflict(conservationGroupId,legs,[]),{cause:error});
      throw Object.assign(new Error("Another live record already uses this value.", { cause: error }),
        { status: 409, code: "blueprint_unique_key_conflict" });
    }
    throw error;
  });
}

// A trial does not write a clock. The GM can commit exactly that span only
// between beats, under both its original head and original clock.
export function advanceStoryTime(sql:Database,q:WriteRequest & {
  trial:Awaited<ReturnType<typeof storyTimeCut>>;betweenBeats:boolean;
}) {
  const {trial}=q;
  if (!q.betweenBeats || q.actorSeat!=="GM" || q.expectedHeadSeq!==trial.expectedHeadSeq ||
      q.worldId!==trial.worldId || q.branchId!==trial.branchId || q.realityId && q.realityId!==trial.realityId)
    throw new HeadSeqConflictError(trial.expectedHeadSeq);
  return mutate(sql,{...q,realityId:trial.realityId,readVersionVector:{
    ...q.readVersionVector,["clock:"+trial.realityId]:trial.expectedHeadSeq}},"clock.advance",async(tx,c)=>{
    const old=await realityAt(tx,c);
    if (!old || old.clockEpochMs!==trial.fromClockMs) throw new HeadSeqConflictError(q.expectedHeadSeq);
    const span=await storyTimeCut(tx,c,old.clockEpochMs,trial.toClockMs);
    if (span.nextClockMs!==trial.nextClockMs) throw new HeadSeqConflictError(q.expectedHeadSeq);
    return {clockMs:span.nextClockMs,before:{realities:[old]},after:{realities:[{...old,clockEpochMs:span.nextClockMs}]}};
  });
}
