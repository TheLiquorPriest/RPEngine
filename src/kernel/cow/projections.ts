// CORE §2.1 and §3.3. Typed reversible projections shared by commits and Undo.
import type { TransactionSql } from "postgres";
import type { CastBeliefRevision, BlueprintGranularity, RuleBindingPolicy, KernelRelation, RealityHeader, ProtectedUnknownLock, SovereigntyProfile } from "../types";
import type { ParcelMap, Portal } from "../spatial";
import type { MediaBinding } from "../media";
import { json, lineage, type Database, type Cut, type EntityState } from "./read";

export interface Revision { realityId: string; entity: EntityState }
export interface StoryHorizon {
  horizonId: string;
  kind: "arc" | "thread" | "horizon" | "quest";
  title: string;
  payload: Record<string, unknown>;
  dueClockMs: number | null;
  discoveredBySeatIds: string[];
  deleted: boolean;
}
// CORE §§2.1, 9.1. Keep an inherited preimage's owner as well as its exact
// value. Undo reveals that parent, or restores its row after rehearsal promotion.
type Id = { blueprint_id: string };
type Projection<K, V> = { key: Id & K; value: V | null; inheritedFrom?: string };
type RecordValue = {
  data_jsonb: unknown; deleted?: boolean; owner_entity_id?: string; target_entity_id?: string;
  parent_record_id?: string; place_id?: string; status_key?: string; num_a?: number; num_b?: number;
  text_a?: string; tags?: string[]; unique_key?: string; refs_jsonb?: object[];
};
type BlueprintTables = {
  record: Projection<{ reality_id: string; table_id: string; record_id: string }, RecordValue>;
  mount: Projection<{}, {
    turn_seq: number; semver: string; granularity: BlueprintGranularity; rule_binding_policy: RuleBindingPolicy;
    verb_approval_policies: Record<string, "auto" | "preview_before_commit" | "owner_confirm">;
    paused_hooks: string[]; enabled: boolean; updated_at: number; bundle_jsonb: object | null;
  }>;
  component: Projection<{ reality_id: string; component_id: string; entity_id: string }, RecordValue & {
    turn_seq: number; semver: string;
  }>;
  archetype: Projection<{ archetype_id: string }, {
    label: string; entity_kind: string; default_components: Record<string, unknown>; competence_tags: string[];
  }>;
  tick: Projection<{ reality_id: string; schedule_id: string; entity_id: string; period_key: string }, {
    receipt_id: string; settled_at_clock_ms: number;
  }>;
};
export type BlueprintKind = keyof BlueprintTables;
export type BlueprintDelta<K extends BlueprintKind = BlueprintKind> = {
  [T in K]: { kind: T } & BlueprintTables[T]
}[K];

const keysByKind = {
  mount: ["blueprint_id"],
  component: ["blueprint_id","reality_id","component_id","entity_id"],
  record: ["blueprint_id","reality_id","table_id","record_id"],
  archetype: ["blueprint_id","archetype_id"],
  tick: ["blueprint_id","reality_id","schedule_id","entity_id","period_key"],
};

function table(sql: Database, kind: BlueprintKind) {
  const suffix = kind === "record" || kind === "component" ? "record_rev" : kind === "tick" ? "tick_ledger" : kind;
  return sql.identifier("rpe_v5", "rpe_blueprint_" + suffix);
}

// Resolve immutable revisions before removing tombstones. For the main branch
// seek the partial indexes on pointers and hydrate only the selected revisions.
export function blueprintRows(sql: Database, c: Cut, kind: BlueprintKind, filter: {
  blueprintId?: string; entityIds?: readonly string[]; componentId?: string;
  archetypeId?: string; periodKey?: string; scheduleId?: string; allRealities?: boolean;
} = {}): ReturnType<typeof lineage> {
  const record = kind === "component" || kind === "record";
  const keys = keysByKind[record ? "record" : kind];
  const sort = keys.map(k => sql`${sql.identifier("p",k)}`).reduce((a,b) => sql`${a},${b}`);
  const match = sql`p.world_id=${c.worldId}
    ${(record || kind === "tick") && !filter.allRealities ? sql`AND p.reality_id=${c.realityId}` : sql``}
    ${filter.blueprintId ? sql`AND p.blueprint_id=${filter.blueprintId}` : sql``}
    ${filter.entityIds ? sql`AND p.${sql(record ? "record_id" : "entity_id")}=ANY(${[...filter.entityIds]}::text[])` : sql``}
    ${filter.componentId ? sql`AND p.table_id=${filter.componentId}` : sql``}
    ${filter.archetypeId ? sql`AND p.archetype_id=${filter.archetypeId}` : sql``}
    ${filter.periodKey ? sql`AND p.period_key=${filter.periodKey}` : sql``}
    ${filter.scheduleId ? sql`AND p.schedule_id=${filter.scheduleId}` : sql``}`;
  const latest = record && !c.parentBranchId && !c.historical
    ? sql`SELECT v.* FROM rpe_v5.rpe_blueprint_head_ptr p JOIN rpe_v5.rpe_blueprint_record_rev v USING(rev_id)
        WHERE p.branch_id=${c.branchId} AND NOT p.deleted AND ${match}`
    : sql`SELECT DISTINCT ON (${sort}) p.* FROM (${lineage(sql,c)}) l JOIN ${table(sql,kind)} p USING(branch_id)
        WHERE p.state_seq<=l.max_seq AND ${match} ORDER BY ${sort},l.ord DESC,p.state_seq DESC`;
  const columns = kind === "component" ? sql`,v.record_id AS entity_id,v.table_id AS component_id,
    v.state_seq AS turn_seq,m.semver` : kind === "archetype" ? sql`,v.default_records AS default_components`
    : kind === "mount" ? sql`,v.state_seq AS turn_seq` : sql``;
  return sql`SELECT v.*${columns} FROM (${latest}) v
    ${kind === "component" ? sql`LEFT JOIN (${blueprintRows(sql,c,"mount",{blueprintId:filter.blueprintId})}) m USING(blueprint_id)` : sql``}
    WHERE NOT v.deleted`;
}

function byKind(changes: BlueprintDelta[]) {
  const groups = new Map<BlueprintKind, BlueprintDelta[]>();
  for (const d of changes) {
    if (!groups.has(d.kind)) groups.set(d.kind, []);
    groups.get(d.kind)!.push(d);
  }
  return groups;
}

export async function captureBlueprintDeltas(tx: TransactionSql, c: Cut, changes: BlueprintDelta[]) {
  const local: BlueprintDelta[] = [], visible: BlueprintDelta[] = [], after: BlueprintDelta[] = [];
  for (const [kind, entries] of byKind(changes)) {
    const keys = keysByKind[kind];
    const ids = [...new Set(entries.map(d=>d.key.blueprint_id))];
    const entityIds = [...new Set(entries.flatMap(d=>"entity_id" in d.key ? [d.key.entity_id] :
      "record_id" in d.key ? [d.key.record_id] : []))];
    const filter = { allRealities:true,blueprintId:ids.length===1 ? ids[0] : undefined,
      entityIds:entityIds.length ? entityIds : undefined };
    const match = keys.map(k => tx`p.${tx(k)}=j.key->>${k}`).reduce((a,b) => tx`${a} AND ${b}`);
    const rows = await tx`WITH requested AS (
        SELECT key,ord FROM jsonb_array_elements(${json(tx,entries.map(d => d.key))}) WITH ORDINALITY j(key,ord)
      ) SELECT j.ord,p.branch_id,to_jsonb(p)-${[...keys,"world_id","branch_id","rev_id","state_seq","literary_turn_seq"]}::text[] AS value
        FROM requested j LEFT JOIN (${blueprintRows(tx,c,kind,filter)}) p ON ${match}
        ORDER BY j.ord LIMIT ${entries.length}`;
    for (const row of rows) {
      const d = entries[Number(row.ord) - 1];
      after.push(d);
      local.push({ ...d, value:row.value,
        ...(row.branch_id && row.branch_id!==c.branchId ? {inheritedFrom:row.branch_id} : {}) });
      visible.push({ ...d, value: row.value });
    }
  }
  return { local, visible, after };
}

function recordRows(changes: BlueprintDelta[]) {
  return changes.flatMap(d => {
    if (d.kind !== "component" && d.kind !== "record") return [];
    const key = d.kind === "component" ? { blueprint_id: d.key.blueprint_id, reality_id: d.key.reality_id,
      table_id: d.key.component_id, record_id: d.key.entity_id } : d.key;
    return [{ ...d.value, ...key, rev_id: crypto.randomUUID(), deleted: !d.value || !!d.value.deleted, unique_key: d.value?.unique_key,
      data_jsonb: d.value?.data_jsonb ?? null, refs_jsonb: d.value?.refs_jsonb ?? [], tags: d.value?.tags ?? [] }];
  });
}

// Match the rpe_bp_head_unique_key_idx predicate even across frozen parent slices.
// Replacing multiple records in one receipt can legitimately exchange keys.
export async function checkBlueprintUniqueKeys(tx: TransactionSql, c: Cut, changes: BlueprintDelta[]) {
  const rows = recordRows(changes);
  if (!rows.some(r => r.unique_key != null && !r.deleted)) return;
  const [collision] = await tx`WITH proposed AS (
      SELECT * FROM jsonb_populate_recordset(NULL::rpe_v5.rpe_blueprint_record_rev,${json(tx,rows)})
    ), current_keys AS (
      SELECT reality_id,blueprint_id,table_id,record_id,unique_key FROM rpe_v5.rpe_blueprint_head_ptr
        WHERE world_id=${c.worldId} AND branch_id=${c.branchId} AND unique_key IS NOT NULL AND NOT deleted
      ${c.parentBranchId ? tx`UNION ALL SELECT reality_id,blueprint_id,table_id,record_id,unique_key
        FROM (${blueprintRows(tx,c,"record",{allRealities:true})}) v WHERE unique_key IS NOT NULL` : tx``}
    ) SELECT 1 FROM proposed a JOIN current_keys p USING(reality_id,blueprint_id,table_id,unique_key)
      WHERE NOT a.deleted AND NOT EXISTS (SELECT FROM proposed b WHERE
        (b.reality_id,b.blueprint_id,b.table_id,b.record_id)=(p.reality_id,p.blueprint_id,p.table_id,p.record_id)) LIMIT 1`;
  if (collision) throw new Error("Blueprint unique_key conflict with a live record");
}

// Rewind supplies keys from the just-archived suffix. Each lookup is one
// descending index seek, including the last tombstone. A key with no local
// predecessor has already lost its pointer and inherits its frozen parent.
export async function projectBlueprintHeads(tx: TransactionSql, c: Cut,
  touchedKeys: { archivedBranch:string; archivedAfterSeq?:number } | { revIds:string[] }) {
  const keys = tx`SELECT DISTINCT reality_id,blueprint_id,table_id,record_id FROM rpe_v5.rpe_blueprint_record_rev
    WHERE world_id=${c.worldId} AND ${"archivedBranch" in touchedKeys
      ? tx`branch_id=${touchedKeys.archivedBranch} AND state_seq>${touchedKeys.archivedAfterSeq ?? c.seq}`
      : tx`branch_id=${c.branchId} AND rev_id=ANY(${touchedKeys.revIds}::uuid[])`}`;
  const selected = tx`SELECT latest.* FROM (${keys}) k CROSS JOIN LATERAL (
    SELECT r.* FROM rpe_v5.rpe_blueprint_record_rev r
    WHERE r.world_id=${c.worldId} AND r.branch_id=${c.branchId} AND r.state_seq<=${c.seq}
      AND (r.reality_id,r.blueprint_id,r.table_id,r.record_id)=(k.reality_id,k.blueprint_id,k.table_id,k.record_id)
    ORDER BY r.state_seq DESC LIMIT 1
  ) latest`;
  await tx`DELETE FROM rpe_v5.rpe_blueprint_head_ptr h USING (${selected}) r WHERE h.branch_id=r.branch_id
    AND (h.reality_id,h.blueprint_id,h.table_id,h.record_id)=(r.reality_id,r.blueprint_id,r.table_id,r.record_id)`;
  await tx`INSERT INTO rpe_v5.rpe_blueprint_head_ptr
    (world_id,branch_id,reality_id,blueprint_id,table_id,record_id,rev_id,state_seq,deleted,owner_entity_id,
     target_entity_id,parent_record_id,place_id,status_key,num_a,num_b,text_a,tags,unique_key)
    SELECT world_id,branch_id,reality_id,blueprint_id,table_id,record_id,rev_id,state_seq,deleted,owner_entity_id,
      target_entity_id,parent_record_id,place_id,status_key,num_a,num_b,text_a,tags,unique_key FROM (${selected}) r`;
  await tx`UPDATE rpe_v5.rpe_blueprint_ref_edge e SET deleted=true,rev_id=r.rev_id,state_seq=r.state_seq
    FROM (${selected}) r WHERE e.branch_id=r.branch_id AND
      (e.reality_id,e.from_bp,e.from_table,e.from_id)=(r.reality_id,r.blueprint_id,r.table_id,r.record_id)`;
  // A first edit in a fork can remove a field inherited from its frozen
  // parent. Carry that field's tombstone through promotion and rewind too.
  if (c.parentBranchId) await tx`WITH ancestors AS (${lineage(tx,c)})
    INSERT INTO rpe_v5.rpe_blueprint_ref_edge
      (world_id,branch_id,reality_id,from_bp,from_table,from_id,field_name,to_ns,to_id,on_delete,rev_id,state_seq,deleted)
    SELECT r.world_id,r.branch_id,r.reality_id,r.blueprint_id,r.table_id,r.record_id,coalesce(f->>'fieldName',f->>'field_name'),
      coalesce(f->>'toNs',f->>'to_ns'),coalesce(f->>'toId',f->>'to_id'),coalesce(f->>'onDelete',f->>'on_delete'),r.rev_id,r.state_seq,true
    FROM (${selected}) r CROSS JOIN LATERAL (
      SELECT p.refs_jsonb,p.deleted FROM ancestors l JOIN rpe_v5.rpe_blueprint_record_rev p USING(branch_id)
        WHERE p.world_id=r.world_id AND p.branch_id<>r.branch_id AND p.state_seq<=l.max_seq
        AND (p.reality_id,p.blueprint_id,p.table_id,p.record_id)=(r.reality_id,r.blueprint_id,r.table_id,r.record_id)
        ORDER BY l.ord DESC,p.state_seq DESC LIMIT 1
    ) prior CROSS JOIN LATERAL jsonb_array_elements(prior.refs_jsonb) f WHERE NOT prior.deleted
    ON CONFLICT DO NOTHING`;
  await tx`INSERT INTO rpe_v5.rpe_blueprint_ref_edge
      (world_id,branch_id,reality_id,from_bp,from_table,from_id,field_name,to_ns,to_id,on_delete,rev_id,state_seq)
    SELECT world_id,branch_id,reality_id,blueprint_id,table_id,record_id,coalesce(f->>'fieldName',f->>'field_name'),
      coalesce(f->>'toNs',f->>'to_ns'),coalesce(f->>'toId',f->>'to_id'),coalesce(f->>'onDelete',f->>'on_delete'),rev_id,state_seq
      FROM (${selected}) r CROSS JOIN LATERAL jsonb_array_elements(r.refs_jsonb) f WHERE NOT r.deleted
    ON CONFLICT(branch_id,reality_id,from_bp,from_table,from_id,field_name) DO UPDATE SET
      rev_id=excluded.rev_id,state_seq=excluded.state_seq,deleted=false,to_ns=excluded.to_ns,to_id=excluded.to_id,on_delete=excluded.on_delete`;
}

export async function applyBlueprintDeltas(tx: TransactionSql, c: Cut, changes: BlueprintDelta[], receiptId?: string) {
  const rows = recordRows(changes);
  if (rows.length) {
    await checkBlueprintUniqueKeys(tx,c,changes);
    await tx`INSERT INTO rpe_v5.rpe_blueprint_record_rev
      (rev_id,world_id,branch_id,reality_id,blueprint_id,table_id,record_id,state_seq,literary_turn_seq,deleted,
       owner_entity_id,target_entity_id,parent_record_id,place_id,status_key,num_a,num_b,text_a,tags,unique_key,refs_jsonb,data_jsonb)
      SELECT rev_id,${c.worldId},${c.branchId},reality_id,blueprint_id,table_id,record_id,${c.headSeq},${c.literaryTurnSeq},deleted,
        owner_entity_id,target_entity_id,parent_record_id,place_id,status_key,num_a,num_b,text_a,tags,unique_key,refs_jsonb,coalesce(data_jsonb,'null'::jsonb)
      FROM jsonb_populate_recordset(NULL::rpe_v5.rpe_blueprint_record_rev,${json(tx,rows)})`;
    await projectBlueprintHeads(tx,c,{revIds:rows.map(r=>r.rev_id)});
  }
  for (const [kind, entries] of byKind(changes)) {
    if (kind === "record" || kind === "component") continue;
    const name = table(tx,kind);
    const common = { world_id:c.worldId, branch_id:c.branchId, state_seq:c.headSeq, literary_turn_seq:c.literaryTurnSeq };
    if (kind === "tick" && !receiptId && entries.some(d => !d.value)) {
      throw new Error("Missing tick undo receipt");
    }
    const data = entries.map(d=>({
      ...(d.kind === "tick" && !d.value ? { receipt_id:receiptId,settled_at_clock_ms:0 } : {}),
      ...(kind === "mount" ? { semver:"",granularity:"off",rule_binding_policy:"log_and_reconcile",
        verb_approval_policies:{},paused_hooks:[],enabled:false,updated_at:Date.now() } : {}),
      ...(d.kind === "archetype" ? { label:"",entity_kind:"",default_records:d.value?.default_components ?? {},competence_tags:[] } : {}),
      ...d.value,...d.key,...common,deleted:!d.value,
    }));
    if (data.length) await tx`INSERT INTO ${name} SELECT * FROM jsonb_populate_recordset(NULL::${name},${json(tx,data)})`;
  }
}

// CORE §10.1. The publication receipt owns the complete inverse. The kernel
// knows projection keys and prior values, never an extractor or tray service.
export interface IngestionDelta {
  jobId:string;
  openings:string[];
  guidanceIds?:string[];
  articles:{slug:string;previousRev:number|null}[];
  collections:{collectionId:string;existed:boolean}[];
  mindActorIds:string[];
  memoryIds:string[];
  sensoryIds:string[];
  sceneTurnSeqs:number[];
}
async function undoPublication(tx:TransactionSql,c:Cut,d:IngestionDelta,receiptId:string) {
  const {worldId:w,branchId:b,headSeq:n}=c,turn=n-1;
  const [job]=await tx`select base_seq from rpe_v5.rpe_ingestion_job where job_id=${d.jobId}
    and world_id=${w} and branch_id=${b} and reality_id=${c.realityId} and status='committed'
    and not (preflight ? 'epoch') limit 1 for update`;
  if (!job || c.disposition!=="live") throw new Error("No reversible ingestion job");
  const scope=tx`world_id=${w} and branch_id=${b}`;
  const slugs=d.articles.map(a=>a.slug);
  if (d.guidanceIds?.length) await tx`delete from rpe_v5.rpe_guidance_artifact where ${scope}
    and layer='branch' and state_seq=${turn} and artifact_id=any(${d.guidanceIds}::uuid[])`;
  await tx`delete from rpe_v5.rpe_world_opening where world_id=${w} and opening_id=any(${d.openings}::text[])`;
  await tx`delete from rpe_v5.rpe_wiki_backlink where ${scope} and state_seq>${job.base_seq} and from_slug=any(${slugs}::text[])`;
  await tx`delete from rpe_v5.rpe_search_chunk where ${scope} and state_seq>${job.base_seq}
    and source_kind='wiki' and source_id=any(${slugs}::text[])`;
  await tx`delete from rpe_v5.rpe_secret_twin_hash where ${scope} and state_seq>${job.base_seq} and source_ref=any(${slugs.map(k=>"wiki:"+k)}::text[])`;
  await tx`delete from rpe_v5.rpe_wiki_article where ${scope} and state_seq>${job.base_seq} and slug=any(${slugs}::text[])`;
  await tx`delete from rpe_v5.rpe_wiki_collection where ${scope} and state_seq>${job.base_seq}
    and collection_id=any(${d.collections.map(a=>a.collectionId)}::text[])`;
  await tx`delete from rpe_v5.rpe_cast_episode where ${scope} and episode_id=any(${d.memoryIds}::uuid[])`;
  await tx`delete from rpe_v5.rpe_cast_sensory_inbox where ${scope} and sensory_id=any(${d.sensoryIds}::uuid[])`;
  await tx`delete from rpe_v5.rpe_cast_seat_config where ${scope} and state_seq>${job.base_seq}
    and actor_id=any(${d.mindActorIds}::text[])`;
  await tx`delete from rpe_v5.rpe_cast_belief where ${scope} and state_seq>${job.base_seq}
    and (actor_id=any(${d.mindActorIds}::text[]) or supporting_episode_ids && ${d.memoryIds}::uuid[])`;
  for (const table of ["rpe_chronicle_beat","rpe_chronicle_take","rpe_chronicle_turn"]) {
    if (d.sceneTurnSeqs.length) await tx`delete from ${tx.identifier("rpe_v5",table)} where ${scope}
      and turn_seq=any(${d.sceneTurnSeqs}::bigint[])`;
  }
  await tx`delete from rpe_v5.rpe_protected_unknown u using rpe_v5.rpe_ingestion_candidate r
    where u.world_id=${w} and u.branch_id=${b} and u.lock_id=r.candidate_id and u.locked_by='ingestion'
      and r.job_id=${d.jobId} and r.kind='unknown'`;
  await tx`update rpe_v5.rpe_kernel_receipt set superseded_by_receipt_id=${receiptId} where ${scope}
    and state_seq>${job.base_seq} and state_seq<=${turn} and take_id=${d.jobId} and superseded_by_receipt_id is null`;
  await tx`update rpe_v5.rpe_ingestion_job set status='review',base_seq=${n},generation=generation+1,
    scorecard=null,updated_at=${Date.now()} where job_id=${d.jobId}`;
  await tx`update rpe_v5.rpe_world set canon_rev=canon_rev+1,updated_at=${Date.now()} where world_id=${w}`;
}

export interface Custody {
  actorId: string; itemId: string; stance: "deceived" | "certain"; deleted?: boolean;
  claim: { lastContainerEntityId: string; lastSlot: string | null; lastKnownTurnSeq: number;
    takenAtTurnSeq?: number; plantedAtTurnSeq?:number; unawarePlanted?:boolean; lastCheckedTurnSeq?:number; missing?: boolean };
}
// CORE §5.1. Undo appends the prior facet at the new clock, including a
// tombstone when the original write was the first belief on that subject.
export async function projectBelief(tx: TransactionSql, x: CastBeliefRevision) {
  await tx`INSERT INTO rpe_v5.rpe_cast_belief (belief_rev_id,world_id,branch_id,reality_id,actor_id,
    subject_kind,subject_id,claim_facet,state_seq,literary_turn_seq,stance,claim_md,confidence_bps,epistemic_mode,
    supporting_episode_ids,derived_from_belief_rev_ids,warped_from_belief_rev_id,contradicts_refs,divergence_note,
    root_claim_id,retcon_fence_id,retcon_disposition,deleted)
    VALUES (${x.beliefRevId},${x.worldId},${x.branchId},${x.realityId},${x.actorId},${x.subjectKind},${x.subjectId},
      ${x.claimFacet},${x.stateSeq},${x.literaryTurnSeq},${x.stance},${x.claimMd},${x.confidenceBps},${x.epistemicMode},
      ${x.supportingEpisodeIds}::uuid[],${x.derivedFromBeliefRevIds}::uuid[],${x.warpedFromBeliefRevId ?? null},
      ${x.contradictsRefs}::text[],${x.divergenceNote ?? null},${x.rootClaimId ?? null},${x.retconFenceId ?? null},
      ${x.retconDisposition ?? null},${x.deleted})`;
}

export interface Delta {
  belief?: CastBeliefRevision;
  custody?: Custody;
  custodies?: Custody[];
  ingestion?: IngestionDelta;
  memory?: {id:string;actorId:string;previous:object;next:object};
  trial?: { notation:string;total:number;seed:string };
  blueprints?: BlueprintDelta[];
  blueprintCalls?: { blueprintId: string; semver: string; hookOrVerb: string; seed: string; envelope: object }[];
  journal?: { runId: string; callSeq: number; toolName: string; argsDigest: string; result: unknown };

  sourceReceiptIds?: string[];
  revisions?: Revision[];
  relations?: (KernelRelation & { deleted?: boolean })[];
  portal?: Portal & { deleted?: boolean };
  floor?: { placeId: string; plan: ParcelMap | null };
  realities?: (RealityHeader & { deleted?: boolean })[];
  binding?: MediaBinding & { deleted?: boolean };
  story?: StoryHorizon;
  horizons?: StoryHorizon[];
  portals?: Portal[];
  sovereignty?: SovereigntyProfile;
  lock?: ProtectedUnknownLock;
  proposal?: { proposalId: string; entityId: string; remove?: boolean };
}
export async function applyProjections(tx: TransactionSql, c: Cut, d: Delta, receiptId?:string) {
  const { worldId: w, branchId: b, realityId: r, headSeq: n } = c;
  if (d.belief) await projectBelief(tx, { ...d.belief, worldId: w, branchId: b, realityId: r,
    stateSeq: n, literaryTurnSeq: c.literaryTurnSeq, beliefRevId: crypto.randomUUID() });
  for (const x of d.custodies ?? (d.custody ? [d.custody] : [])) {
    await tx`INSERT INTO rpe_v5.rpe_cast_belief(belief_rev_id,world_id,branch_id,reality_id,actor_id,
      subject_kind,subject_id,claim_facet,state_seq,literary_turn_seq,stance,claim_md,confidence_bps,epistemic_mode,deleted)
      VALUES(gen_random_uuid(),${w},${b},${r},${x.actorId},'item',${x.itemId},'custody',${n},${c.literaryTurnSeq},
        ${x.stance},${JSON.stringify(x.claim)},${x.stance === "deceived" ? 9000 : 10000},'firsthand',${!!x.deleted})`;
  }
  if (d.ingestion) {
    if (!receiptId) throw new Error("Missing undo receipt");
    await undoPublication(tx,c,d.ingestion,receiptId);
  }
  if (d.memory) {
    const {id,actorId,next,previous}=d.memory;
    await tx`insert into rpe_v5.rpe_kernel_receipt(receipt_id,world_id,branch_id,reality_id,state_seq,literary_turn_seq,take_id,
      world_clock_ms,actor_seat,op_kind,target_entity_ids,before_slice,after_slice,worded_summary,sovereignty_snapshot,created_at)
      select gen_random_uuid(),world_id,branch_id,reality_id,state_seq,literary_turn_seq,take_id,world_clock_ms,actor_seat,'mind.memory',
        target_entity_ids,${json(tx,{id,actorId,previous})},${json(tx,{id,actorId,next})},'mind.memory',sovereignty_snapshot,created_at
      from rpe_v5.rpe_kernel_receipt where receipt_id=${receiptId!} limit 1`;
  }
  if (d.blueprints?.length) await applyBlueprintDeltas(tx,c,d.blueprints,receiptId);
  for (const story of d.horizons ?? []) await applyProjections(tx,c,{ story });
  for (const portal of d.portals ?? []) await applyProjections(tx,c,{ portal });
  if (d.story) {
    const s = d.story;
    await tx`INSERT INTO rpe_v5.rpe_story_horizon(world_id,branch_id,reality_id,horizon_id,state_seq,literary_turn_seq,kind,
      title,payload_jsonb,due_clock_ms,discovered_by_seat_ids,deleted)
      VALUES(${w},${b},${r},${s.horizonId},${n},${c.literaryTurnSeq},${s.kind},${s.title},${json(tx, s.payload)},
        ${s.dueClockMs},${s.discoveredBySeatIds}::text[],${s.deleted})`;
  }
  if (d.sovereignty) {
    await tx`UPDATE rpe_v5.rpe_branch SET sovereignty_profile=${json(tx, d.sovereignty)}
      WHERE world_id=${w} AND branch_id=${b}`;
  }
  for (const e of d.relations ?? []) {
    await tx`INSERT INTO rpe_v5.rpe_relation_rev(world_id,branch_id,reality_id,relation_id,state_seq,literary_turn_seq,receipt_id,relation_type,
      from_entity_id,to_entity_id,attributes_jsonb,valid_from_clock_ms,valid_until_clock_ms,visibility,deleted)
      VALUES(${w},${b},${r},${e.relationId},${n},${c.literaryTurnSeq},${receiptId!},${e.type},${e.fromEntityId},${e.toEntityId},${json(tx, e.attributes)},
        ${e.validFromClockMs},${e.validUntilClockMs ?? null},${e.visibility},${e.deleted ?? false})`;
  }
  if (d.portal) {
    const p = d.portal;
    await tx`INSERT INTO rpe_v5.rpe_portal(world_id,branch_id,portal_id,state_seq,from_reality_id,from_place_id,
      to_reality_id,to_place_id,cross_reality_kind,bidirectional,traversal_jsonb,visual_jsonb,attenuation_db,transit_rule_blueprint,deleted)
      VALUES(${w},${b},${p.portalId},${n},${p.fromRealityId},${p.fromPlaceId},${p.toRealityId},${p.toPlaceId},
        ${p.kind ?? null},${p.bidirectional},${json(tx, p.permeability.traversal)},${json(tx,p.permeability.visual)},
        ${p.permeability.acoustic.attenuationDb},${p.transitRuleBlueprint ?? null},${p.deleted ?? false})`;
  }
  if (d.floor) {
    const { placeId, plan } = d.floor;
    await tx`INSERT INTO rpe_v5.rpe_place_floor_plan(world_id,branch_id,reality_id,place_id,state_seq,
      geometry_mode,scale_meters,plan_jsonb,deleted)
      VALUES(${w},${b},${r},${placeId},${n},${plan?.geometryMode ?? "metric_grid"},${plan?.scaleMeters ?? 1},
        ${json(tx,plan ?? {})},${!plan})`;
  }
  for (const h of d.realities ?? []) {
    if (h.deleted) {
      await tx`DELETE FROM rpe_v5.rpe_reality WHERE world_id=${w} AND branch_id=${b} AND reality_id=${h.realityId}`;
      continue;
    }
    await tx`INSERT INTO rpe_v5.rpe_reality(world_id,branch_id,reality_id,label,source_kind,source_world_id,
      source_revision_id,source_turn_seq,clock_epoch_ms,clock_rate_ratio,active_scene,linked_world_id)
      VALUES(${w},${b},${h.realityId},${h.label},${h.sourceKind},${h.sourceWorldId},${h.sourceRevisionId ?? null},
        ${h.sourceTurnSeq ?? null},${h.clockEpochMs},${h.clockRateRatio},${h.activeScene},${h.linkedWorldId ?? null})
      ON CONFLICT(world_id,branch_id,reality_id) DO UPDATE SET label=excluded.label,clock_epoch_ms=excluded.clock_epoch_ms,
        clock_rate_ratio=excluded.clock_rate_ratio,active_scene=excluded.active_scene,linked_world_id=excluded.linked_world_id`;
    if (h.activeScene) await tx`UPDATE rpe_v5.rpe_branch SET active_reality_id=${h.realityId}
      WHERE world_id=${w} AND branch_id=${b}`;
  }
  if (d.binding) {
    const m = d.binding;
    await tx`INSERT INTO rpe_v5.rpe_media_binding(binding_id,world_id,branch_id,media_sha256,target_kind,
        target_id,expression_tag,picture_ledger_state,membrane_visibility,state_seq,deleted)
      VALUES(${m.bindingId},${w},${b},${m.mediaSha256},${m.targetKind},${m.targetId},${m.expressionTag ?? null},
        ${m.pictureLedgerState ?? null},${json(tx, m.membraneVisibility)},${n},${!!m.deleted})`;
  }
  if (d.lock) {
    const l = d.lock;
    await tx`INSERT INTO rpe_v5.rpe_protected_unknown(lock_id,world_id,branch_id,state_seq,lock_tier,subject,scope_tags,
      forbidden_resolution_claims,locked_by,status,released_at_state_seq,released_at_turn_seq,created_at)
      VALUES(${l.lockId},${w},${l.branchId ?? ""},${n},${l.lockTier ?? "hard_mystery_lock"},${l.subject},${[...l.scopeTags]},${[...l.forbiddenResolutionClaims]},
        ${l.lockedBy},${l.status},${l.status === "released" ? n : null},
        ${l.status === "released" ? c.headTurnSeq : null},${Date.now()})`;
  }
  if (d.proposal) {
    const p = d.proposal;
    if (p.remove) {
      const rows = await tx`DELETE FROM rpe_v5.rpe_canon_proposal WHERE world_id=${w} AND branch_id=${b}
        AND proposal_id=${p.proposalId} AND status='pending' RETURNING proposal_id`;
      if (!rows.length) throw new Error("Proposal already decided");
    } else {
      await tx`INSERT INTO rpe_v5.rpe_canon_proposal(world_id,branch_id,proposal_id,state_seq,literary_turn_seq,expected_canon_rev,
        before_slice,after_slice,created_at) SELECT world_id,${b},${p.proposalId},${n},${c.literaryTurnSeq},canon_rev,
        ${json(tx, { entityId: p.entityId, standing: "established" })},${json(tx, { entityId: p.entityId, standing: "canon" })},
        ${Date.now()} FROM rpe_v5.rpe_world WHERE world_id=${w}`;
    }
  }
}
