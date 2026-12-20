// CORE §§2.1, 6.2, API ch. 3. Move the discarded suffix to an archived CoW branch for undo.
// Descendants that still need that history retain it. The live branch can reuse the sequence.
import { applyBlueprintDeltas, type BlueprintDelta } from "../../kernel/cow/projections";
import { effective, readCut } from "../../kernel/cow/read";
import type { Sql, TransactionSql } from "postgres";
import { json, lockBranch, problem, setClock, takeAt, type TurnRef } from "../phase-a/store";
import { detachMemories } from "./revisions";

// Restore the first local preimage of each mutable key. A null preimage
// means the branch had no override. A Tier 3 row without evidence of creation
// is never guessed to be new just because its timestamp falls in the suffix.
async function restoreMinds(tx: TransactionSql, { worldId,branchId,turnSeq }: TurnRef, undo: string, stateSeq: number) {
  const discarded = tx`r.world_id=${worldId} AND r.branch_id=${branchId}
    AND (r.turn_seq>=${stateSeq} OR (r.turn_seq>=${turnSeq} AND EXISTS (
      SELECT 1 FROM rpe_v5.rpe_chronicle_take t WHERE t.world_id=r.world_id AND t.branch_id=r.branch_id
        AND t.turn_seq>=${turnSeq} AND t.take_id=r.take_id LIMIT 1)))`;
  // These UUIDs name occurrences, not one slot per character. An inherited
  // occurrence has no local projection to roll back, only the suffix receipt.
  let cursor: { op_kind: string; id: string } | undefined;
  for (;;) {
    const [page]: { op_kind: string; id: string; size: number }[] = await tx`WITH first AS MATERIALIZED (
        SELECT DISTINCT ON (op_kind,before_slice->>'id') op_kind,(before_slice->>'id')::uuid AS id,
          before_slice->>'actorId' AS actor,before_slice->'previous' AS prior
        FROM rpe_v5.rpe_kernel_receipt r WHERE ${discarded}
          AND op_kind IN ('mind.sensory','mind.memory','mind.objection')
          ${cursor ? tx`AND (op_kind,before_slice->>'id')>(${cursor.op_kind},${cursor.id})` : tx``}
        ORDER BY op_kind,before_slice->>'id',turn_seq,created_at,receipt_id LIMIT 200
      ), perceptions AS (
        UPDATE rpe_v5.rpe_cast_sensory_inbox i SET encoding_state=f.prior->>'encodingState',
          tripped_stake_telemetry=f.prior->>'trippedStakeTelemetry'
        FROM first f WHERE f.op_kind='mind.sensory' AND i.sensory_id=f.id AND i.actor_id=f.actor
          AND i.branch_id=${branchId} AND i.turn_seq<${turnSeq}
      ), memories AS (
        UPDATE rpe_v5.rpe_cast_tier2_memory m SET subjective_text=f.prior->>'subjectiveText',provenance=f.prior->'provenance',
          emotional_charge=coalesce((f.prior->>'emotionalCharge')::float8,m.emotional_charge),
          retention=coalesce(f.prior->>'retention',m.retention)
        FROM first f WHERE f.op_kind='mind.memory' AND m.memory_id=f.id AND m.actor_id=f.actor
          AND m.world_id=${worldId} AND m.branch_id=${branchId} AND m.turn_seq<${stateSeq}
      ), objections AS (
        UPDATE rpe_v5.rpe_cast_objection o SET disposition=f.prior->>'disposition'
        FROM first f WHERE f.op_kind='mind.objection' AND o.objection_id=f.id AND o.actor_id=f.actor
          AND o.world_id=${worldId} AND o.branch_id=${branchId} AND o.turn_seq<${turnSeq}
      ) SELECT op_kind,id::text,count(*) OVER()::int AS size FROM first ORDER BY op_kind DESC,id::text DESC LIMIT 1`;
    if (!page || page.size < 200) break;
    cursor = page;
  }
  const changes = tx`WITH mutations AS (
    SELECT CASE WHEN op_kind='desk' THEN 'mind.desk' ELSE op_kind END AS kind,
      coalesce(before_slice->>'actorId',after_slice->>'actorId',before_slice->>'actor_id') AS actor,
      coalesce(before_slice->>'docPath',after_slice->>'docPath',before_slice->>'doc_path',
        before_slice->>'slotIndex',after_slice->>'slotIndex','') AS key,
      coalesce(before_slice->>'slotId',after_slice->>'slotId') AS slot,
      CASE WHEN op_kind='desk' AND before_slice ? 'content_md' THEN
        jsonb_build_object('contentMd',before_slice->>'content_md','updatedAtTurnSeq',before_slice->'updated_at_turn_seq')
        ELSE before_slice->'previous' END AS prior, turn_seq,created_at,receipt_id
    FROM rpe_v5.rpe_kernel_receipt r WHERE ${discarded}
      AND op_kind IN ('mind.tier1','mind.tier3','mind.desk','desk')
    ), first AS (
      SELECT DISTINCT ON (kind,actor,key) * FROM mutations
      ORDER BY kind,actor,key,turn_seq,created_at,receipt_id
    )`;
  await tx`${changes} UPDATE rpe_v5.rpe_cast_tier1_slot s SET branch_id=${undo}
    WHERE world_id=${worldId} AND branch_id=${branchId} AND (updated_at_turn_seq>=${stateSeq}
      OR EXISTS (SELECT 1 FROM first WHERE kind='mind.tier1' AND actor=s.actor_id AND key=s.slot_index::text))`;
  await tx`${changes} INSERT INTO rpe_v5.rpe_cast_tier1_slot
      (world_id,branch_id,actor_id,slot_id,slot_index,kind,text_vernacular,source_blueprint_id,updated_at_turn_seq)
    SELECT ${worldId},${branchId},actor,coalesce(prior->>'slotId',slot),key::int,prior->>'kind',
      prior->>'textVernacular',prior->>'sourceBlueprintId',(prior->>'updatedAtTurnSeq')::bigint
    FROM first WHERE kind='mind.tier1' AND jsonb_typeof(prior)='object'`;
  await tx`${changes} UPDATE rpe_v5.rpe_cast_tier3_self s SET branch_id=${undo} FROM first f
    WHERE s.branch_id=${branchId} AND f.kind='mind.tier3' AND s.actor_id=f.actor AND f.prior IS NOT NULL`;
  await tx`${changes} INSERT INTO rpe_v5.rpe_cast_tier3_self
      (branch_id,actor_id,seat_tier,ensemble_group_id,understudy_mode,cast_line_trusted,payload_jsonb,updated_at_turn_seq)
    SELECT ${branchId},actor,prior->>'seatTier',prior->>'ensembleGroupId',prior->>'understudyMode',
      (prior->>'castLineTrusted')::boolean,prior->'payloadJsonb',(prior->>'updatedAtTurnSeq')::bigint
    FROM first WHERE kind='mind.tier3' AND jsonb_typeof(prior)='object'`;
  await tx`${changes} UPDATE rpe_v5.rpe_cast_private_desk s SET branch_id=${undo}
    WHERE branch_id=${branchId} AND (updated_at_turn_seq>=${stateSeq}
      OR EXISTS (SELECT 1 FROM first WHERE kind='mind.desk' AND actor=s.actor_id AND key=s.doc_path))`;
  await tx`${changes} INSERT INTO rpe_v5.rpe_cast_private_desk (branch_id,actor_id,doc_path,content_md,updated_at_turn_seq)
    SELECT ${branchId},actor,key,prior->>'contentMd',(prior->>'updatedAtTurnSeq')::bigint
    FROM first WHERE kind='mind.desk' AND jsonb_typeof(prior)='object'`;
  await tx`UPDATE rpe_v5.rpe_growth_proposal SET status='pending',resolved_at=NULL,resolved_text=NULL,
      justification=CASE WHEN justification IS JSON OBJECT THEN (justification::jsonb-'decisionReason')::text ELSE justification END
    WHERE world_id=${worldId} AND branch_id=${branchId} AND turn_seq<${turnSeq} AND resolved_at>=${stateSeq}`;
}

async function restoreWiki(tx: TransactionSql,{ worldId,branchId }: TurnRef,undo: string,stateSeq: number) {
  // Only move the overwritten slugs and their derived keys. Kept versions
  // retain their original search chunks, including the exact visibility ACL.
  const scope = tx`world_id=${worldId} AND branch_id=${branchId}`;
  await tx`UPDATE rpe_v5.rpe_wiki_article SET branch_id=${undo} WHERE ${scope} AND turn_seq>=${stateSeq}`;
  const changed = tx`SELECT slug FROM rpe_v5.rpe_wiki_article WHERE world_id=${worldId} AND branch_id=${undo}`;
  await tx`UPDATE rpe_v5.rpe_secret_twin_hash SET branch_id=${undo}
    WHERE ${scope} AND source_ref LIKE 'wiki:%' AND substring(source_ref FROM 6) IN (${changed})`;
  await tx`UPDATE rpe_v5.rpe_wiki_backlink SET branch_id=${undo}
    WHERE ${scope} AND (from_slug IN (${changed}) OR from_slug IN (
      SELECT 'receipt:' || receipt_id FROM rpe_v5.rpe_kernel_receipt WHERE world_id=${worldId} AND branch_id=${undo}))`;
  await tx`WITH prior AS (
    SELECT DISTINCT ON (after_slice->>'slug') after_slice AS doc,turn_seq,created_at FROM rpe_v5.rpe_kernel_receipt
    WHERE ${scope} AND op_kind='wiki.article' AND after_slice->>'slug' IN (${changed})
      AND superseded_by_receipt_id IS NULL ORDER BY after_slice->>'slug',turn_seq DESC,created_at DESC
    ), links AS (
      INSERT INTO rpe_v5.rpe_wiki_backlink(world_id,branch_id,from_slug,to_slug,section_anchor)
      SELECT DISTINCT ${worldId}::text,${branchId}::text,doc->>'slug',link->>'target',link->>'section'
      FROM prior,jsonb_array_elements(doc->'parts') part,jsonb_array_elements(part->'links') link
    ), twins AS (
      INSERT INTO rpe_v5.rpe_secret_twin_hash(world_id,branch_id,norm_sha256,known_seat_ids,hidden_from_seat_ids,source_ref)
      SELECT ${worldId},${branchId},mark->>'hash',ARRAY(SELECT jsonb_array_elements_text(mark#>'{acl,knownSeatIds}')),
        CASE WHEN mark#>>'{acl,visibility}'='public' OR jsonb_array_length(mark#>'{acl,knownSeatIds}')>0
          THEN ARRAY(SELECT jsonb_array_elements_text(mark#>'{acl,hiddenFromSeatIds}')) ELSE '{}'::text[] END,
        'wiki:' || (doc->>'slug') FROM prior,jsonb_array_elements(doc->'secrets') mark
    ) INSERT INTO rpe_v5.rpe_wiki_article(world_id,branch_id,slug,collection_id,title,entity_id,human_handle,
        markdown_template,activation_rule,turn_seq,updated_at)
      SELECT ${worldId},${branchId},doc->>'slug',doc->>'collectionId',doc->>'title',doc->>'entityId',
        CASE WHEN NOT (doc->>'deleted')::boolean THEN doc->>'humanHandle' END,doc->>'markdownTemplate',
        doc->'activationRule',turn_seq,created_at FROM prior`;
}

// CORE §9.1. A suffix can contain repeated writes, amendments, and their Undo.
// Use the first local preimage per physical key, and keep the displaced rows
// on the archived branch so descendants still see the original timeline.
async function restoreBlueprints(tx: TransactionSql, ref: TurnRef, undo: string, stateSeq: number) {
  const { worldId, branchId, turnSeq } = ref;
  let cursor: unknown = null;
  for (;;) {
    const page: { entry: BlueprintDelta; cursor: unknown }[] = await tx`WITH changes AS (
      SELECT r.turn_seq,r.created_at,r.receipt_id,d AS entry
      FROM rpe_v5.rpe_kernel_receipt r CROSS JOIN LATERAL jsonb_array_elements(r.before_slice->'blueprints') d
      WHERE r.world_id=${worldId} AND r.branch_id=${branchId} AND r.turn_seq>=${turnSeq}
        AND (r.turn_seq>=${stateSeq} OR EXISTS (
          SELECT 1 FROM rpe_v5.rpe_chronicle_take t WHERE t.world_id=r.world_id AND t.branch_id=r.branch_id
            AND t.turn_seq>=${turnSeq} AND t.take_id=r.take_id LIMIT 1))
        AND r.op_kind IN ('blueprint.verb','blueprint.hook','blueprint.tick','blueprint.evolve',
          'blueprint.mount','blueprint.archetype','undo')
      UNION ALL
      SELECT coalesce((t.provenance->>'stateSeq')::bigint,r.turn_seq),r.created_at,r.receipt_id,
        jsonb_build_object('kind','component','key',jsonb_build_object('blueprint_id',r.blueprint_id,
          'entity_id',r.target_entity_ids[1],'reality_id',r.reality_id,'component_id',r.before_slice->>'componentId'),
          'value',CASE WHEN jsonb_typeof(r.before_slice->'data')<>'null' THEN
            jsonb_build_object('turn_seq',${stateSeq-1}::bigint,'semver',r.blueprint_semver,'data_jsonb',r.before_slice->'data') END)
      FROM rpe_v5.rpe_kernel_receipt r LEFT JOIN rpe_v5.rpe_chronicle_take t USING(world_id,branch_id,turn_seq,take_id)
      WHERE r.world_id=${worldId} AND r.branch_id=${branchId} AND r.turn_seq>=${turnSeq} AND r.op_kind='onClockTick'
    ), earliest AS (
      SELECT DISTINCT ON (k) k,entry FROM changes CROSS JOIN LATERAL
        (SELECT jsonb_build_array(entry->'kind',entry->'key') AS k) sort
      WHERE ${cursor == null ? tx`true` : tx`k>${json(tx,cursor)}`} ORDER BY k,turn_seq,created_at,receipt_id LIMIT 100
    ), sized AS (
      SELECT *,sum(octet_length(entry::text)) OVER (ORDER BY k) AS bytes FROM earliest
    ) SELECT k AS cursor,entry FROM sized WHERE bytes<=4194304 OR bytes=octet_length(entry::text) ORDER BY k LIMIT 100`;
    if (!page.length) break;
    await applyBlueprintDeltas(tx,ref,page.map(p => p.entry),undo);
    cursor = page.at(-1)!.cursor;
  }
  await tx`UPDATE rpe_v5.rpe_blueprint_tick_ledger l SET branch_id=${undo}
    FROM rpe_v5.rpe_kernel_receipt r WHERE r.receipt_id=l.receipt_id AND r.world_id=${worldId}
      AND r.branch_id=${branchId} AND r.turn_seq>=${turnSeq} AND r.op_kind='onClockTick'`;
}

export async function deleteTurnFromSeq(sql: Sql, ref: TurnRef & { expectedHeadSeq: number }) {
  const { worldId, branchId, turnSeq } = ref;
  if (!Number.isSafeInteger(turnSeq) || turnSeq < 1) throw problem("schema_invalid");
  const undoBranchId = crypto.randomUUID();
  return sql.begin(async tx => {
    const head = await lockBranch(tx, ref, ref.expectedHeadSeq);
    if (turnSeq > head.lastTurnSeq) throw problem("not_found",404);
    const first = await takeAt(tx,ref);
    const stateSeq = first.provenance.stateSeq ?? turnSeq;
    const headSeq = stateSeq - 1;
    const cut = await readCut(tx,{ worldId,branchId,realityId: first.provenance.realityId,asOfTurnSeq:headSeq });
    const pathLabel = "undo_" + undoBranchId.replaceAll("-", "");
    await tx`INSERT INTO rpe_v5.rpe_branch(world_id,branch_id,parent_branch_id,fork_turn_seq,lineage_path,ancestry,base_snapshot_id,
        disposition,label,head_seq,active_reality_id,sovereignty_profile,story_source_mode,
        context_horizon_turn_seq,rph_session_id,created_at,updated_at)
      SELECT world_id,${undoBranchId},branch_id,${headSeq},lineage_path || ${pathLabel}::ltree,
        ancestry || ${json(tx,[{branchId,fromSeq:0,maxSeq:headSeq}])},base_snapshot_id,'archived',label,head_seq,active_reality_id,
        sovereignty_profile,story_source_mode,context_horizon_turn_seq,rph_session_id,${Date.now()},${Date.now()}
      FROM rpe_v5.rpe_branch WHERE world_id=${worldId} AND branch_id=${branchId}`;
    await tx`INSERT INTO rpe_v5.rpe_reality SELECT world_id,${undoBranchId},reality_id,label,source_kind,source_world_id,
      source_revision_id,source_turn_seq,clock_epoch_ms,clock_rate_ratio,active_scene,linked_world_id
      FROM rpe_v5.rpe_reality WHERE world_id=${worldId} AND branch_id=${branchId}`;
    await tx`UPDATE rpe_v5.rpe_branch b SET ancestry=(
        SELECT jsonb_agg(slice ORDER BY ord,position)
        FROM jsonb_array_elements(b.ancestry) WITH ORDINALITY elems(x,ord)
        CROSS JOIN LATERAL jsonb_array_elements(
          CASE WHEN x->>'branchId'=${branchId} AND (x->>'maxSeq')::bigint>=${stateSeq}
            THEN jsonb_build_array(jsonb_set(x,'{maxSeq}',to_jsonb(${headSeq}::bigint)),
              jsonb_set(x,'{branchId}',to_jsonb(${undoBranchId}::text)))
            ELSE jsonb_build_array(x) END) WITH ORDINALITY segments(slice,position))
      WHERE b.world_id=${worldId} AND b.branch_id<>${undoBranchId}
        AND b.ancestry @> ${json(tx,[{branchId}])}`;
    await restoreMinds(tx,ref,undoBranchId,stateSeq);
    await restoreBlueprints(tx,ref,undoBranchId,stateSeq);
    const suffix = tx`world_id=${worldId} AND branch_id=${branchId} AND turn_seq>=${turnSeq}`;
    const physical = tx`world_id=${worldId} AND branch_id=${branchId} AND turn_seq>=${stateSeq}`;
    // Independent edits are dated by branch revision. Only take-owned events
    // (including older inline mind receipts) use the literary turn number.
    await tx`UPDATE rpe_v5.rpe_cast_tier2_memory SET branch_id=${undoBranchId} WHERE ${physical}`;
    const moved = await tx`UPDATE rpe_v5.rpe_kernel_receipt SET branch_id=${undoBranchId}
      WHERE ${suffix} AND (turn_seq>=${stateSeq} OR take_id IN (
        SELECT take_id FROM rpe_v5.rpe_chronicle_take WHERE ${suffix})) RETURNING receipt_id`;
    await tx`UPDATE rpe_v5.rpe_kernel_receipt SET superseded_by_receipt_id=NULL
      WHERE world_id=${worldId} AND branch_id=${branchId} AND superseded_by_receipt_id=ANY(${moved.map(r=>r.receipt_id)}::uuid[])`;
    await restoreWiki(tx,ref,undoBranchId,stateSeq);
    await detachMemories(tx,ref,moved.map(row => row.receipt_id));
    await tx`UPDATE rpe_v5.rpe_cast_sensory_inbox SET branch_id=${undoBranchId}
      WHERE branch_id=${branchId} AND turn_seq>=${turnSeq}`;
    await tx`UPDATE rpe_v5.rpe_media_binding SET branch_id=${undoBranchId}
      WHERE world_id=${worldId} AND branch_id=${branchId} AND (created_at_turn_seq>=${stateSeq} OR
        (target_kind='turn_picture' AND target_id IN (SELECT take_id FROM rpe_v5.rpe_chronicle_take WHERE ${suffix})))`;
    await tx`UPDATE rpe_v5.rpe_search_chunk SET branch_id=${undoBranchId}
      WHERE ${suffix} AND (source_kind NOT IN ('wiki','receipt') OR turn_seq>=${stateSeq}
        OR chunk_id=ANY(${moved.map(r=>r.receipt_id)}::uuid[]))`;
    for (const table of ["rpe_entity_rev","rpe_entity_relation","rpe_portal","rpe_place_floor_plan","rpe_canon_proposal","rpe_story_horizon"]) {
      await tx`UPDATE ${tx.identifier("rpe_v5",table)} SET branch_id=${undoBranchId} WHERE ${physical}`;
    }
    for (const table of ["rpe_chronicle_beat", "rpe_chronicle_take", "rpe_chronicle_turn",
      "rpe_engine_friction", "rpe_cast_objection", "rpe_growth_proposal","rpe_wiki_activation_state"]) {
      await tx`UPDATE ${tx.identifier("rpe_v5",table)} SET branch_id=${undoBranchId} WHERE ${suffix}`;
    }
    // Reconstruct the cut from immutable revisions, not from descendants'
    // cached location. An unmoved child follows every restored parent edge.
    await tx`UPDATE rpe_v5.rpe_kernel_head_ptr SET branch_id=${undoBranchId} WHERE ${physical}`;
    await tx`WITH RECURSIVE retained AS MATERIALIZED (${effective(tx,cut,true)}), locations AS (
        SELECT reality_id,entity_id,place_id FROM retained WHERE parent_entity_id IS NULL AND NOT deleted
        UNION ALL SELECT c.reality_id,c.entity_id,p.place_id FROM locations p JOIN retained c
          ON c.reality_id=p.reality_id AND c.parent_entity_id=p.entity_id WHERE NOT c.deleted
      ) INSERT INTO rpe_v5.rpe_kernel_head_ptr AS old
      (world_id,branch_id,reality_id,entity_id,turn_seq,receipt_id,kind,canonical_name,human_handle,standing,
       place_id,parent_entity_id,parent_mode,deleted)
      SELECT ${worldId},${branchId},r.reality_id,r.entity_id,r.turn_seq,r.receipt_id,r.kind,r.canonical_name,r.human_handle,
        r.standing,l.place_id,r.parent_entity_id,r.parent_mode,r.deleted
      FROM retained r LEFT JOIN locations l USING(reality_id,entity_id)
      WHERE r.source_branch=${branchId} OR EXISTS (SELECT 1 FROM rpe_v5.rpe_kernel_head_ptr p WHERE p.world_id=${worldId}
        AND p.branch_id IN (${branchId},${undoBranchId}) AND p.entity_id=r.entity_id AND p.reality_id=r.reality_id)
       ON CONFLICT (branch_id,reality_id,entity_id)
        DO UPDATE SET place_id=excluded.place_id WHERE old.place_id IS DISTINCT FROM excluded.place_id`;
    await setClock(tx,ref,first.provenance.realityId,first.provenance.startClock);
    const changed = await tx`UPDATE rpe_v5.rpe_branch SET head_seq=${headSeq},updated_at=${Date.now()},
      context_horizon_turn_seq=least(context_horizon_turn_seq,${headSeq})
      WHERE world_id=${worldId} AND branch_id=${branchId} AND head_seq=${ref.expectedHeadSeq}`;
    if (!changed.count) throw problem("head_seq_conflict",409);
    return { headSeq, undoBranchId, removedReceipts: moved.length };
  });
}
