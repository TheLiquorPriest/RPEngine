// CORE §2.1 and §3.3. Typed reversible projections shared by commits and Undo.
import type { TransactionSql } from "postgres";
import type { KernelRelation, RealityHeader, ProtectedUnknownLock, SovereigntyProfile } from "../types";
import type { ParcelMap, Portal } from "../spatial";
import type { MediaBinding } from "../media";
import { json, type Cut, type EntityState } from "./read";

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
export interface Delta {
  sourceReceiptIds?: string[];
  revisions?: Revision[];
  relations?: (KernelRelation & { deleted?: boolean })[];
  portal?: Portal & { deleted?: boolean };
  floor?: { placeId: string; plan: ParcelMap | null };
  realities?: (RealityHeader & { deleted?: boolean })[];
  binding?: MediaBinding & { deleted?: boolean };
  story?: StoryHorizon;
  sovereignty?: SovereigntyProfile;
  lock?: ProtectedUnknownLock;
  proposal?: { proposalId: string; entityId: string; remove?: boolean };
}
export async function applyProjections(tx: TransactionSql, c: Cut, d: Delta) {
  const { worldId: w, branchId: b, realityId: r, headSeq: n } = c;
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
