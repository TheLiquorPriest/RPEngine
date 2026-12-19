// CORE §§2.1, 6.2, API ch. 3. Move the discarded suffix to an archived CoW branch for undo.
// Descendants that still need that history retain it. The live branch can reuse the sequence.
import type { Sql } from "postgres";
import { json, lockBranch, problem, setClock, takeAt, type TurnRef } from "../phase-a/store";
import { detachMemories } from "./revisions";

export async function deleteTurnFromSeq(sql: Sql, ref: TurnRef & { expectedHeadSeq: number }) {
  const { worldId, branchId, turnSeq } = ref;
  if (!Number.isSafeInteger(turnSeq) || turnSeq < 1 || turnSeq > ref.expectedHeadSeq) throw problem("schema_invalid");
  const undoBranchId = crypto.randomUUID();
  const headSeq = turnSeq - 1;
  return sql.begin(async tx => {
    await lockBranch(tx, ref, ref.expectedHeadSeq);
    const first = await takeAt(tx,ref);
    const pathLabel = "undo_" + undoBranchId.replaceAll("-", "");
    await tx`INSERT INTO rpe_v5.rpe_branch(world_id,branch_id,parent_branch_id,fork_turn_seq,lineage_path,ancestry,
        disposition,label,head_seq,active_reality_id,sovereignty_profile,story_source_mode,
        context_horizon_turn_seq,rph_session_id,created_at,updated_at)
      SELECT world_id,${undoBranchId},branch_id,${headSeq},lineage_path || ${pathLabel}::ltree,
        ancestry || ${json(tx,[{branchId,maxSeq:headSeq}])},'archived',label,head_seq,active_reality_id,
        sovereignty_profile,story_source_mode,context_horizon_turn_seq,rph_session_id,${Date.now()},${Date.now()}
      FROM rpe_v5.rpe_branch WHERE world_id=${worldId} AND branch_id=${branchId}`;
    await tx`INSERT INTO rpe_v5.rpe_reality SELECT world_id,${undoBranchId},reality_id,label,source_kind,source_world_id,
      source_revision_id,source_turn_seq,clock_epoch_ms,clock_rate_ratio,active_scene,linked_world_id
      FROM rpe_v5.rpe_reality WHERE world_id=${worldId} AND branch_id=${branchId}`;
    await tx`UPDATE rpe_v5.rpe_branch b SET ancestry=(
        SELECT jsonb_agg(slice ORDER BY ord,position)
        FROM jsonb_array_elements(b.ancestry) WITH ORDINALITY elems(x,ord)
        CROSS JOIN LATERAL jsonb_array_elements(
          CASE WHEN x->>'branchId'=${branchId} AND (x->>'maxSeq')::bigint>=${turnSeq}
            THEN jsonb_build_array(jsonb_set(x,'{maxSeq}',to_jsonb(${headSeq}::bigint)),
              jsonb_set(x,'{branchId}',to_jsonb(${undoBranchId}::text)))
            ELSE jsonb_build_array(x) END) WITH ORDINALITY segments(slice,position))
      WHERE b.world_id=${worldId} AND b.branch_id<>${undoBranchId}
        AND b.ancestry @> ${json(tx,[{branchId}])}`;
    // Reverse the first posting for each affected component, including creation.
    const postings = await tx`SELECT DISTINCT ON (blueprint_id,target_entity_ids[1],before_slice->>'componentId',reality_id)
        blueprint_id,target_entity_ids[1] AS entity,reality_id,before_slice AS old
      FROM rpe_v5.rpe_kernel_receipt WHERE world_id=${worldId} AND branch_id=${branchId}
        AND turn_seq>=${turnSeq} AND op_kind='onClockTick'
      ORDER BY blueprint_id,target_entity_ids[1],before_slice->>'componentId',reality_id,turn_seq,created_at`;
    for (const p of postings) {
      const match = tx`branch_id=${branchId} AND reality_id=${p.reality_id} AND blueprint_id=${p.blueprint_id}
        AND entity_id=${p.entity} AND component_id=${p.old.componentId}`;
      if (p.old.data == null) await tx`DELETE FROM rpe_v5.rpe_blueprint_component WHERE ${match}`;
      else await tx`UPDATE rpe_v5.rpe_blueprint_component SET data_jsonb=${json(tx,p.old.data)},turn_seq=${headSeq} WHERE ${match}`;
    }
    await tx`UPDATE rpe_v5.rpe_blueprint_tick_ledger l SET branch_id=${undoBranchId}
      FROM rpe_v5.rpe_kernel_receipt r WHERE r.receipt_id=l.receipt_id AND r.world_id=${worldId}
        AND r.branch_id=${branchId} AND r.turn_seq>=${turnSeq}`;
    const suffix = tx`world_id=${worldId} AND branch_id=${branchId} AND turn_seq>=${turnSeq}`;
    await tx`UPDATE rpe_v5.rpe_cast_tier2_memory SET branch_id=${undoBranchId} WHERE ${suffix}`;
    const moved = await tx`UPDATE rpe_v5.rpe_kernel_receipt SET branch_id=${undoBranchId} WHERE ${suffix} RETURNING receipt_id`;
    await detachMemories(tx,ref,moved.map(row => row.receipt_id));
    await tx`UPDATE rpe_v5.rpe_cast_sensory_inbox SET branch_id=${undoBranchId}
      WHERE branch_id=${branchId} AND turn_seq>=${turnSeq}`;
    await tx`UPDATE rpe_v5.rpe_media_binding SET branch_id=${undoBranchId}
      WHERE world_id=${worldId} AND branch_id=${branchId} AND created_at_turn_seq>=${turnSeq}`;
    for (const table of ["rpe_chronicle_beat", "rpe_chronicle_take", "rpe_chronicle_turn", "rpe_search_chunk",
      "rpe_engine_friction", "rpe_cast_objection", "rpe_growth_proposal", "rpe_entity_rev", "rpe_entity_relation",
      "rpe_story_horizon", "rpe_portal", "rpe_place_floor_plan", "rpe_wiki_activation_state", "rpe_canon_proposal"]) {
      await tx`UPDATE ${tx.identifier("rpe_v5",table)} SET branch_id=${undoBranchId} WHERE ${suffix}`;
    }
    await tx`UPDATE rpe_v5.rpe_wiki_article SET turn_seq=${headSeq},updated_at=${Date.now()} WHERE ${suffix}`;
    // Restore just the entities whose pointer was in the removed interval.
    await tx`WITH removed AS (
      DELETE FROM rpe_v5.rpe_kernel_head_ptr WHERE ${suffix} RETURNING reality_id,entity_id
    ) INSERT INTO rpe_v5.rpe_kernel_head_ptr
      (world_id,branch_id,reality_id,entity_id,turn_seq,receipt_id,kind,canonical_name,human_handle,standing,
       place_id,parent_entity_id,parent_mode,deleted)
      SELECT r.world_id,${branchId},r.reality_id,r.entity_id,r.turn_seq,r.receipt_id,r.kind,r.canonical_name,r.human_handle,
        r.standing,r.physical_parent#>>'{pose,placeId}',coalesce(r.physical_parent->>'parentEntityId',
          r.physical_parent->>'surfaceEntityId',r.physical_parent->>'hostEntityId'),r.physical_parent->>'mode',r.deleted
      FROM removed p CROSS JOIN LATERAL (
        SELECT e.* FROM rpe_v5.rpe_branch b,
          jsonb_array_elements(b.ancestry || jsonb_build_object('branchId',b.branch_id,'maxSeq',${headSeq}::bigint))
            WITH ORDINALITY path(x,ord)
          JOIN rpe_v5.rpe_entity_rev e ON e.world_id=${worldId} AND e.branch_id=x->>'branchId'
            AND e.reality_id=p.reality_id AND e.entity_id=p.entity_id AND e.turn_seq<=(x->>'maxSeq')::bigint
        WHERE b.world_id=${worldId} AND b.branch_id=${branchId} ORDER BY ord DESC,e.turn_seq DESC LIMIT 1
      ) r`;
    await setClock(tx,ref,first.provenance.realityId,first.provenance.startClock);
    const changed = await tx`UPDATE rpe_v5.rpe_branch SET head_seq=${headSeq},updated_at=${Date.now()},
      context_horizon_turn_seq=least(context_horizon_turn_seq,${headSeq})
      WHERE world_id=${worldId} AND branch_id=${branchId} AND head_seq=${ref.expectedHeadSeq}`;
    if (!changed.count) throw problem("head_seq_conflict",409);
    return { headSeq, undoBranchId, removedReceipts: moved.length };
  });
}
