// CORE §2.1 and §3.3. Typed reversible projections shared by commits and Undo.
import type { TransactionSql } from "postgres";
import type { BlueprintGranularity, RuleBindingPolicy, KernelRelation, RealityHeader, ProtectedUnknownLock, SovereigntyProfile } from "../types";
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
type BlueprintTables = {
  mount: Projection<{}, {
    turn_seq: number; semver: string; granularity: BlueprintGranularity; rule_binding_policy: RuleBindingPolicy;
    verb_approval_policies: Record<string, "auto" | "preview_before_commit" | "owner_confirm">;
    paused_hooks: string[]; enabled: boolean; updated_at: number; bundle_jsonb: object | null;
  }>;
  component: Projection<{ reality_id: string; component_id: string; entity_id: string }, {
    turn_seq: number; semver: string; data_jsonb: unknown;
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

const projections = {
  mount: { keys: ["blueprint_id"], columns: ["turn_seq","semver","granularity","rule_binding_policy",
    "verb_approval_policies","paused_hooks","enabled","updated_at","bundle_jsonb"] },
  component: { keys: ["blueprint_id","reality_id","component_id","entity_id"], columns: ["turn_seq","semver","data_jsonb"] },
  archetype: { keys: ["blueprint_id","archetype_id"], columns: ["label","entity_kind","default_components","competence_tags"] },
  tick: { keys: ["blueprint_id","reality_id","schedule_id","entity_id","period_key"], columns: ["receipt_id","settled_at_clock_ms"] },
};
function table(sql: Database, kind: BlueprintKind) {
  return sql.identifier("rpe_v5", "rpe_blueprint_" + (kind === "tick" ? "tick_ledger" : kind));
}
function columns(sql: Database, names: string[], alias: string) {
  return names.map(k => sql`${sql.identifier(alias,k)}`).reduce((a,b) => sql`${a},${b}`);
}

// Seek the first mutation after each frozen slice. Include rows removed by Undo,
// and suppress creations before ranking. Filtering only the current table would
// lose the old key on deletion and expose a later parent value after an edit.
export function blueprintRows(sql: Database, c: Cut, kind: BlueprintKind, filter: {
  blueprintId?: string; entityIds?: readonly string[]; componentId?: string;
  archetypeId?: string; periodKey?: string; scheduleId?: string; allRealities?: boolean;
} = {}) {
  const { keys } = projections[kind], name = table(sql,kind);
  const scoped = kind === "tick" || kind === "component";
  const match = sql`${kind === "tick" ? sql`` : sql`AND p.world_id=${c.worldId}`}
    ${scoped && !filter.allRealities ? sql`AND p.reality_id=${c.realityId}` : sql``}
    ${filter.blueprintId ? sql`AND p.blueprint_id=${filter.blueprintId}` : sql``}
    ${filter.entityIds ? sql`AND p.entity_id=ANY(${[...filter.entityIds]}::text[])` : sql``}
    ${filter.componentId ? sql`AND p.component_id=${filter.componentId}` : sql``}
    ${filter.archetypeId ? sql`AND p.archetype_id=${filter.archetypeId}` : sql``}
    ${filter.periodKey ? sql`AND p.period_key=${filter.periodKey}` : sql``}
    ${filter.scheduleId ? sql`AND p.schedule_id=${filter.scheduleId}` : sql``}`;
  const local = sql`SELECT p.*, l.ord FROM slices l JOIN ${name} p USING(branch_id) WHERE true ${match}
    ${kind === "component" || kind === "mount" ? sql`AND p.turn_seq<=l.max_seq` : sql``}`;
  const prior = c.historical || c.parentBranchId || c.baseSnapshotId;
  const sort = columns(sql,keys,"v");
  return sql`WITH slices AS (${lineage(sql,c)}) ${prior ? sql`, old AS MATERIALIZED (
    SELECT DISTINCT ON (l.branch_id,d->'key') p AS record,l.branch_id,l.ord,
      (d->'value'='null'::jsonb OR (d ? 'inheritedFrom' AND d->>'inheritedFrom'<>l.branch_id)) AS absent
    FROM slices l JOIN rpe_v5.rpe_kernel_receipt r ON r.world_id=${c.worldId} AND r.branch_id=l.branch_id
      AND r.turn_seq>l.max_seq AND r.before_slice ? 'blueprints'
      ${filter.entityIds ? sql`AND r.target_entity_ids && ${[...filter.entityIds]}::text[]` : sql``}
    CROSS JOIN LATERAL jsonb_array_elements(r.before_slice->'blueprints') d
    CROSS JOIN LATERAL jsonb_populate_record(NULL::${name}, (d->'key') ||
      coalesce(nullif(d->'value','null'::jsonb),'{}') || jsonb_build_object('world_id',r.world_id,'branch_id',l.branch_id)) p
    WHERE d->>'kind'=${kind} ${match}
    ORDER BY l.branch_id,d->'key',r.turn_seq,r.created_at,r.receipt_id
  )` : sql``}
  SELECT DISTINCT ON (${sort}) v.* FROM (
    ${local}
    ${prior ? sql`AND NOT EXISTS (SELECT 1 FROM old o WHERE o.branch_id=p.branch_id AND
        (${keys.map(k=>sql`(o.record).${sql(k)}`).reduce((a,b)=>sql`${a},${b}`)})=(${columns(sql,keys,"p")}))
      UNION ALL SELECT (o.record).*,o.ord FROM old o WHERE NOT o.absent` : sql``}
  ) v ORDER BY ${sort},v.ord DESC`;
}

function byKind(changes: BlueprintDelta[]) {
  const groups = new Map<BlueprintKind, BlueprintDelta[]>();
  for (const d of changes) {
    if (!groups.has(d.kind)) groups.set(d.kind, []);
    groups.get(d.kind)!.push(d);
  }
  return groups;
}

function matching(sql: Database, kind: BlueprintKind) {
  return projections[kind].keys.map(k => sql`p.${sql(k)}=s.${sql(k)}`).reduce((a,b) => sql`${a} AND ${b}`);
}

// Read the visible preimage for previews, and the local preimage for storage.
// Each changed table takes one bounded query, even on a multi-entity amendment.
export async function captureBlueprintDeltas(tx: TransactionSql, c: Cut, changes: BlueprintDelta[]) {
  const local: BlueprintDelta[] = [], visible: BlueprintDelta[] = [], after: BlueprintDelta[] = [];
  for (const [kind, entries] of byKind(changes)) {
    const { keys } = projections[kind];
    const ids = [...new Set(entries.map(d=>d.key.blueprint_id))];
    const entityIds = [...new Set(entries.flatMap(d=>"entity_id" in d.key ? [d.key.entity_id] : []))];
    const filter = { allRealities:true,blueprintId:ids.length===1 ? ids[0] : undefined,
      entityIds:entityIds.length ? entityIds : undefined };
    const rows = await tx`WITH requested AS (
        SELECT key,ord FROM jsonb_array_elements(${json(tx,entries.map(d => d.key))}) WITH ORDINALITY j(key,ord)
      ) SELECT j.ord,p.branch_id,to_jsonb(p)-${[...keys,"ord","world_id","branch_id"]}::text[] AS value
        FROM requested j CROSS JOIN LATERAL jsonb_populate_record(NULL::${table(tx,kind)},j.key) s
        LEFT JOIN (${blueprintRows(tx,c,kind,filter)}) p ON ${matching(tx,kind)}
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

export async function applyBlueprintDeltas(tx: TransactionSql, c: Pick<Cut,"worldId" | "branchId">,
  changes: BlueprintDelta[], archiveBranchId?: string) {
  for (const [kind, entries] of byKind(changes)) {
    const name = table(tx,kind);
    const { keys, columns: fields } = projections[kind];
    const all = [...(kind === "tick" ? [] : ["world_id"]), "branch_id", ...keys, ...fields];
    // jsonb_populate_record maps a JSON null to SQL NULL. A nullable
    // component schema still stores a present JSON value in this column.
    const value = (k:string)=>k==="data_jsonb" ? tx`coalesce(s.data_jsonb,'null'::jsonb)` : tx`s.${tx(k)}`;
    const source = tx`SELECT s.*,
      (j->'value'='null'::jsonb OR (j ? 'inheritedFrom' AND j->>'inheritedFrom'<>s.branch_id)) AS absent
      FROM jsonb_array_elements(${json(tx,entries)}) j
      CROSS JOIN LATERAL jsonb_populate_record(NULL::${name}, (j->'key') ||
        coalesce(nullif(j->'value','null'::jsonb),'{}') ||
        jsonb_build_object('world_id',${c.worldId}::text,'branch_id',${c.branchId}::text)) s`;
    const match = tx`p.branch_id=s.branch_id AND ${matching(tx,kind)}`;
    if (archiveBranchId) {
      await tx`UPDATE ${name} p SET branch_id=${archiveBranchId} FROM (${source}) s WHERE ${match}`;
    }
    await tx`MERGE INTO ${name} p USING (${source}) s ON ${match}
      WHEN MATCHED AND s.absent THEN DELETE
      WHEN MATCHED THEN UPDATE SET ${fields.map(k=>tx`${tx(k)}=${value(k)}`).reduce((a,b)=>tx`${a},${b}`)}
      WHEN NOT MATCHED AND NOT s.absent THEN INSERT (${all.map(k=>tx`${tx(k)}`).reduce((a,b)=>tx`${a},${b}`)})
        VALUES (${all.map(value).reduce((a,b)=>tx`${a},${b}`)})`;
  }
}

// CORE §10.1. The publication receipt owns the complete inverse. The kernel
// knows projection keys and prior values, never an extractor or tray service.
type Prior={actorId:string;previousRow?:object|null};
export interface IngestionDelta {
  jobId:string;
  openings:string[];
  articles:{slug:string;previousRev:number|null}[];
  collections:{collectionId:string;existed:boolean}[];
  mindActorIds:string[];
  memoryIds:string[];
  sensoryIds:string[];
  tier1Keys:(Prior & {slotKey:string})[];
  tier3Keys:(Prior & {itemId:string})[];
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
  await tx`delete from rpe_v5.rpe_world_opening where world_id=${w} and opening_id=any(${d.openings}::text[])`;
  await tx`delete from rpe_v5.rpe_wiki_backlink where ${scope} and from_slug=any(${slugs}::text[])`;
  await tx`delete from rpe_v5.rpe_search_chunk where ${scope} and turn_seq=${turn}
    and source_kind='wiki' and source_id=any(${slugs}::text[])`;
  await tx`delete from rpe_v5.rpe_secret_twin_hash where ${scope} and source_ref=any(${slugs.map(k=>"wiki:"+k)}::text[])`;
  await tx`delete from rpe_v5.rpe_wiki_article where ${scope} and turn_seq=${turn} and slug=any(${slugs}::text[])`;
  const prior=d.articles.filter(a=>a.previousRev!=null).map(a=>a.slug);
  if (prior.length) await tx`insert into rpe_v5.rpe_wiki_article
    select (jsonb_populate_record(null::rpe_v5.rpe_wiki_article,before_slice->'previousRow')).*
    from rpe_v5.rpe_kernel_receipt where ${scope} and take_id=${d.jobId} and turn_seq=${turn}
      and op_kind='wiki.article' and after_slice->>'slug'=any(${prior}::text[]) limit ${prior.length}`;
  await tx`delete from rpe_v5.rpe_wiki_collection where ${scope}
    and collection_id=any(${d.collections.filter(a=>!a.existed).map(a=>a.collectionId)}::text[])`;
  await tx`delete from rpe_v5.rpe_cast_tier2_memory where ${scope} and memory_id=any(${d.memoryIds}::uuid[])`;
  await tx`delete from rpe_v5.rpe_cast_sensory_inbox where branch_id=${b} and sensory_id=any(${d.sensoryIds}::uuid[])`;
  const slots=new Map(d.tier1Keys.map(k=>[JSON.stringify([k.actorId,k.slotKey]),k]));
  const selves=new Map(d.tier3Keys.map(k=>[k.actorId,k]));
  let cursor="00000000-0000-0000-0000-000000000000";
  for (;;) {
    const rows=await tx`select receipt_id,before_slice,target_entity_ids from rpe_v5.rpe_kernel_receipt where ${scope}
      and op_kind='ingestion.mind' and take_id=${d.jobId} and receipt_id>${cursor} and turn_seq>${job.base_seq}
      and turn_seq<=${turn} and superseded_by_receipt_id is null order by receipt_id limit 32`;
    if (!rows.length) break;
    for (const row of rows) {
      cursor=row.receipt_id;
      const prev=row.before_slice.ingestion ?? row.before_slice;
      const actorId=prev.actorId ?? row.target_entity_ids[0];
      const prior=prev.previousRow ?? prev.tier3;
      for (const k of prev.tier3Keys ?? (actorId && prior ? [{actorId,previousRow:prior}] : [])) {
        if (selves.get(k.actorId)?.previousRow===undefined) selves.set(k.actorId,k);
      }
      for (const k of prev.tier1Keys ?? []) {
        const key=JSON.stringify([k.actorId,k.slotKey]);
        if (slots.get(key)?.previousRow===undefined) slots.set(key,k);
      }
    }
  }
  const keys=[...slots.values()];
  await tx`delete from rpe_v5.rpe_cast_tier1_slot s using jsonb_to_recordset(${json(tx,keys)})
    k("actorId" text,"slotKey" text) where s.world_id=${w} and s.branch_id=${b} and s.actor_id=k."actorId" and s.slot_id=k."slotKey"`;
  await tx`delete from rpe_v5.rpe_cast_tier3_self where branch_id=${b}
    and (actor_id=any(${[...selves.keys()]}::text[]) or updated_at_turn_seq=${turn} and actor_id=any(${d.mindActorIds}::text[]))`;
  const oldSlots=keys.flatMap(k=>k.previousRow ? [{...k.previousRow,world_id:w,branch_id:b,actor_id:k.actorId,slot_id:k.slotKey}] : []);
  const oldSelves=[...selves.values()].flatMap(k=>k.previousRow ? [{...k.previousRow,branch_id:b,actor_id:k.actorId}] : []);
  if (oldSlots.length) await tx`insert into rpe_v5.rpe_cast_tier1_slot select * from
    jsonb_populate_recordset(null::rpe_v5.rpe_cast_tier1_slot,${json(tx,oldSlots)}) limit ${oldSlots.length}`;
  if (oldSelves.length) await tx`insert into rpe_v5.rpe_cast_tier3_self select * from
    jsonb_populate_recordset(null::rpe_v5.rpe_cast_tier3_self,${json(tx,oldSelves)}) limit ${oldSelves.length}`;
  for (const table of ["rpe_chronicle_beat","rpe_chronicle_take","rpe_chronicle_turn"]) {
    if (d.sceneTurnSeqs.length) await tx`delete from ${tx.identifier("rpe_v5",table)} where ${scope}
      and turn_seq=any(${d.sceneTurnSeqs}::bigint[])`;
  }
  await tx`delete from rpe_v5.rpe_protected_unknown u using rpe_v5.rpe_ingestion_candidate r
    where u.world_id=${w} and u.branch_id=${b} and u.lock_id=r.candidate_id and u.locked_by='ingestion'
      and r.job_id=${d.jobId} and r.kind='unknown'`;
  await tx`update rpe_v5.rpe_kernel_receipt set superseded_by_receipt_id=${receiptId} where ${scope}
    and turn_seq>${job.base_seq} and turn_seq<=${turn} and take_id=${d.jobId} and superseded_by_receipt_id is null`;
  await tx`update rpe_v5.rpe_ingestion_job set status='review',base_seq=${n},generation=generation+1,
    scorecard=null,updated_at=${Date.now()} where job_id=${d.jobId}`;
  await tx`update rpe_v5.rpe_world set canon_rev=canon_rev+1,updated_at=${Date.now()} where world_id=${w}`;
}

export interface Delta {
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
  if (d.ingestion) {
    if (!receiptId) throw new Error("Missing undo receipt");
    await undoPublication(tx,c,d.ingestion,receiptId);
  }
  if (d.memory) {
    const {id,actorId,next,previous}=d.memory;
    await tx`insert into rpe_v5.rpe_kernel_receipt(receipt_id,world_id,branch_id,reality_id,turn_seq,take_id,
      world_clock_ms,actor_seat,op_kind,target_entity_ids,before_slice,after_slice,worded_summary,sovereignty_snapshot,created_at)
      select gen_random_uuid(),world_id,branch_id,reality_id,turn_seq,take_id,world_clock_ms,actor_seat,'mind.memory',
        target_entity_ids,${json(tx,{id,actorId,previous})},${json(tx,{id,actorId,next})},'mind.memory',sovereignty_snapshot,created_at
      from rpe_v5.rpe_kernel_receipt where receipt_id=${receiptId!} limit 1`;
  }
  if (d.blueprints?.length) await applyBlueprintDeltas(tx,c,d.blueprints);
  for (const story of d.horizons ?? []) await applyProjections(tx,c,{ story });
  for (const portal of d.portals ?? []) await applyProjections(tx,c,{ portal });
  if (d.story) {
    const s = d.story;
    await tx`INSERT INTO rpe_v5.rpe_story_horizon(world_id,branch_id,reality_id,horizon_id,turn_seq,kind,
      title,payload_jsonb,due_clock_ms,discovered_by_seat_ids,deleted)
      VALUES(${w},${b},${r},${s.horizonId},${n},${s.kind},${s.title},${json(tx, s.payload)},
        ${s.dueClockMs},${s.discoveredBySeatIds}::text[],${s.deleted})`;
  }
  if (d.sovereignty) {
    await tx`UPDATE rpe_v5.rpe_branch SET sovereignty_profile=${json(tx, d.sovereignty)}
      WHERE world_id=${w} AND branch_id=${b}`;
  }
  for (const e of d.relations ?? []) {
    await tx`INSERT INTO rpe_v5.rpe_entity_relation(world_id,branch_id,reality_id,relation_id,turn_seq,type,
      from_entity_id,to_entity_id,attributes,valid_from_clock_ms,valid_until_clock_ms,visibility,deleted)
      VALUES(${w},${b},${r},${e.relationId},${n},${e.type},${e.fromEntityId},${e.toEntityId},${json(tx, e.attributes)},
        ${e.validFromClockMs},${e.validUntilClockMs ?? null},${e.visibility},${e.deleted ?? false})`;
  }
  if (d.portal) {
    const p = d.portal;
    await tx`INSERT INTO rpe_v5.rpe_portal(world_id,branch_id,portal_id,turn_seq,from_reality_id,from_place_id,
      to_reality_id,to_place_id,kind,bidirectional,permeability,transit_rule_blueprint,deleted)
      VALUES(${w},${b},${p.portalId},${n},${p.fromRealityId},${p.fromPlaceId},${p.toRealityId},${p.toPlaceId},
        ${p.kind ?? null},${p.bidirectional},${json(tx, p.permeability)},${p.transitRuleBlueprint ?? null},${p.deleted ?? false})`;
  }
  if (d.floor) {
    // A JSON null in rooms is the tombstone for undoing initial authorship.
    const { placeId, plan } = d.floor;
    await tx`INSERT INTO rpe_v5.rpe_place_floor_plan(world_id,branch_id,reality_id,place_id,turn_seq,
      scale_meters,rooms,walls,fixtures,anchor_zones)
      VALUES(${w},${b},${r},${placeId},${n},${plan?.scaleMeters ?? 1},${json(tx, plan?.rooms ?? null)},
        ${json(tx, plan?.walls ?? [])},${json(tx, plan?.fixtures ?? [])},${json(tx, plan?.anchorZones ?? [])})`;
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
    if (m.deleted) {
      await tx`UPDATE rpe_v5.rpe_media_binding SET membrane_visibility=membrane_visibility ||
        jsonb_build_object('retiredAtTurnSeq',${n}::bigint) WHERE world_id=${w} AND branch_id=${b} AND binding_id=${m.bindingId}`;
    } else {
      await tx`INSERT INTO rpe_v5.rpe_media_binding(binding_id,world_id,branch_id,media_sha256,target_kind,
        target_id,expression_tag,picture_ledger_state,membrane_visibility,created_at_turn_seq)
        VALUES(${m.bindingId},${w},${b},${m.mediaSha256},${m.targetKind},${m.targetId},${m.expressionTag ?? null},
          ${m.pictureLedgerState ?? null},${json(tx, m.membraneVisibility)},${n})
        ON CONFLICT(binding_id) DO UPDATE SET membrane_visibility=excluded.membrane_visibility
        WHERE rpe_media_binding.world_id=excluded.world_id AND rpe_media_binding.branch_id=excluded.branch_id`;
    }
  }
  if (d.lock) {
    const l = d.lock;
    const changed = await tx`INSERT INTO rpe_v5.rpe_protected_unknown(lock_id,world_id,branch_id,subject,scope_tags,
      forbidden_resolution_claims,locked_by,status,released_at_turn_seq,created_at)
      VALUES(${l.lockId},${w},${l.branchId},${l.subject},${[...l.scopeTags]},${[...l.forbiddenResolutionClaims]},
        ${l.lockedBy},${l.status},${l.status === "released" ? n : null},${Date.now()})
      ON CONFLICT(lock_id) DO UPDATE SET status=excluded.status,released_at_turn_seq=excluded.released_at_turn_seq
      WHERE rpe_protected_unknown.world_id=excluded.world_id AND rpe_protected_unknown.branch_id IS NOT DISTINCT FROM excluded.branch_id
      RETURNING lock_id`;
    if (!changed.length) throw new Error("Conflicting lock scope");
  }
  if (d.proposal) {
    const p = d.proposal;
    if (p.remove) {
      const rows = await tx`DELETE FROM rpe_v5.rpe_canon_proposal WHERE world_id=${w} AND branch_id=${b}
        AND proposal_id=${p.proposalId} AND status='pending' RETURNING proposal_id`;
      if (!rows.length) throw new Error("Proposal already decided");
    } else {
      await tx`INSERT INTO rpe_v5.rpe_canon_proposal(world_id,branch_id,proposal_id,turn_seq,expected_canon_rev,
        before_slice,after_slice,created_at) SELECT world_id,${b},${p.proposalId},${n},canon_rev,
        ${json(tx, { entityId: p.entityId, standing: "established" })},${json(tx, { entityId: p.entityId, standing: "canon" })},
        ${Date.now()} FROM rpe_v5.rpe_world WHERE world_id=${w}`;
    }
  }
}
