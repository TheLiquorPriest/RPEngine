// CORE §10.2 and API ch. 2. Atomically settle a take without leaking its private history.
import type { TransactionSql } from "postgres";
import { kernelValidators, type CanonActivationRule } from "../types";
import { atomic, branch, json, realityAt, type Database, type BranchHeader } from "./read";
import { advance, HeadSeqConflictError, lockBranch, type WriteRequest } from "./write";
import { checkProtectedUnknowns, ProtectedUnknownLockedError } from "../entities/locks";

type Exit = WriteRequest & { expectedParentHeadSeq: number };
type Discoveries = Exit & {
  layer1Truths: { slug: string; title: string; markdownTemplate: string; entityId?: string; activationRule: CanonActivationRule }[];
  layer4Horizons: { horizonId: string; title: string; kind: "arc" | "thread" | "horizon" | "quest";
    payload: Record<string, unknown>; dueClockMs?: number }[];
};

async function rehearsal(tx: TransactionSql, q: WriteRequest) {
  await lockBranch(tx, q);
  const h = await branch(tx, q);
  if (h.disposition !== "rehearsal" || !h.parentBranchId) throw new Error("Not a rehearsal");
  if (h.headSeq !== q.expectedHeadSeq) throw new HeadSeqConflictError(q.expectedHeadSeq);
  return { ...h, parentBranchId: h.parentBranchId };
}

// Tables without world_id use the globally reserved branch id. Session grants
// are never transferred to the parent. Search vector rows cascade from chunks.
const append = ["rpe_chronicle_turn", "rpe_chronicle_take", "rpe_chronicle_beat", "rpe_kernel_receipt",
  "rpe_entity_rev", "rpe_entity_relation", "rpe_portal", "rpe_place_floor_plan", "rpe_story_horizon",
  "rpe_cast_tier2_memory", "rpe_cast_sensory_inbox", "rpe_media_binding", "rpe_growth_proposal",
  "rpe_cast_objection", "rpe_engine_friction", "rpe_search_chunk", "rpe_canon_proposal", "rpe_wiki_activation_state",
  "rpe_protected_unknown", "rpe_blueprint_tick_ledger"];
const projections: Record<string, string[]> = {
  rpe_blueprint_mount: ["blueprint_id"],
  rpe_kernel_head_ptr: ["reality_id", "entity_id"], rpe_reality: ["reality_id"],
  rpe_cast_tier1_slot: ["actor_id", "slot_id"], rpe_cast_tier3_self: ["actor_id"],
  rpe_cast_private_desk: ["actor_id", "doc_path"], rpe_blueprint_component: ["reality_id","blueprint_id","component_id","entity_id"],
  rpe_wiki_article: ["slug"], rpe_wiki_backlink: ["from_slug","to_slug","section_anchor"],
  rpe_wiki_collection: ["collection_id"], rpe_wiki_template: ["template_id"], rpe_branch_module: ["module_id"],
  rpe_secret_twin_hash: ["norm_sha256","source_ref"], rpe_blueprint_archetype: ["blueprint_id","archetype_id"],
};
async function settle(tx: TransactionSql, h: BranchHeader, parentId?: string) {
  const tables = [...append, ...Object.keys(projections)];
  for (const table of tables) {
    const name = tx("rpe_v5." + table);
    if (!parentId) {
      await tx`DELETE FROM ${name} WHERE branch_id=${h.branchId}`;
      continue;
    }
    if (projections[table]) {
      const equal = projections[table].map(key => tx`p.${tx(key)}=c.${tx(key)}`).reduce((a, b) => tx`${a} AND ${b}`);
      await tx`DELETE FROM ${name} p USING ${name} c WHERE p.branch_id=${parentId} AND c.branch_id=${h.branchId} AND ${equal}`;
    }
    await tx`UPDATE ${name} SET branch_id=${parentId} WHERE branch_id=${h.branchId}`;
  }
  for (const table of ["rpe_branch_snapshot", "rpe_seat_grant", "rpe_pending_external_request"]) {
    await tx`DELETE FROM ${tx("rpe_v5." + table)} WHERE branch_id=${h.branchId}`;
  }
  await tx`UPDATE rpe_v5.rpe_branch SET disposition=${parentId ? "promoted" : "discarded"},
    base_snapshot_id=NULL,ancestry='[]',updated_at=${Date.now()} WHERE world_id=${h.worldId} AND branch_id=${h.branchId}`;
  return { branchId: h.branchId, disposition: parentId ? "promoted" : "discarded" };
}

export function discardRehearsal(sql: Database, q: WriteRequest) {
  return atomic(sql, async tx => settle(tx, await rehearsal(tx, q)));
}
export function promoteRehearsalToCanon(sql: Database, q: Exit) {
  return atomic(sql, async tx => {
    const h = await rehearsal(tx, q);
    const parent = { worldId: h.worldId, branchId: h.parentBranchId };
    await lockBranch(tx, parent);
    const [updated] = await tx`UPDATE rpe_v5.rpe_branch SET head_seq=${h.headSeq},
      active_reality_id=${h.activeRealityId},updated_at=${Date.now()} WHERE world_id=${h.worldId}
      AND branch_id=${h.parentBranchId} AND disposition='live' AND head_seq=${q.expectedParentHeadSeq}
      AND head_seq=${h.forkTurnSeq} RETURNING head_seq`;
    if (!updated) throw new HeadSeqConflictError(q.expectedParentHeadSeq);
    const result = await settle(tx, h, h.parentBranchId);
    return { ...result, parentBranchId: h.parentBranchId, headSeq: Number(updated.head_seq) };
  });
}
export function keepDiscoveriesAndDiscardTake(sql: Database, q: Discoveries) {
  return atomic(sql, async tx => {
    const h = await rehearsal(tx, q);
    if (!q.layer1Truths.length && !q.layer4Horizons.length) throw new Error("Select a discovery");
    const p = await advance(tx, { ...q, branchId: h.parentBranchId, expectedHeadSeq: q.expectedParentHeadSeq });
    if (!await realityAt(tx, p)) throw new Error("Parent reality not found");
    if (q.layer1Truths.some(t => !kernelValidators.canonActivationRule.check(t.activationRule))) {
      throw new Error("Invalid activation rule");
    }
    await tx`SELECT pg_advisory_xact_lock_shared(2,hashtext(${p.worldId}))`;
    const hit = await checkProtectedUnknowns(tx, { ...p, claimSummary: JSON.stringify(q.layer1Truths) });
    if (hit.verdict === "LOCKED_UNKNOWN") throw new ProtectedUnknownLockedError(hit.lockId);
    if (q.layer1Truths.length) {
      await tx`INSERT INTO rpe_v5.rpe_wiki_article(world_id,branch_id,slug,title,entity_id,markdown_template,
        activation_rule,turn_seq,updated_at) SELECT ${p.worldId},${p.branchId},t->>'slug',t->>'title',t->>'entityId',
        t->>'markdownTemplate',t->'activationRule',${p.headSeq},${Date.now()}
        FROM jsonb_array_elements(${json(tx, q.layer1Truths)}) t`;
      await tx`UPDATE rpe_v5.rpe_world SET canon_rev=canon_rev+1,updated_at=${Date.now()} WHERE world_id=${p.worldId}`;
    }
    await tx`INSERT INTO rpe_v5.rpe_story_horizon(world_id,branch_id,reality_id,horizon_id,turn_seq,kind,title,
      payload_jsonb,due_clock_ms) SELECT ${p.worldId},${p.branchId},${p.realityId},t->>'horizonId',${p.headSeq},
        t->>'kind',t->>'title',t->'payload',(t->>'dueClockMs')::float8 FROM jsonb_array_elements(${json(tx, q.layer4Horizons)}) t`;
    return { ...await settle(tx, h), parentBranchId: p.branchId, headSeq: p.headSeq };
  });
}
