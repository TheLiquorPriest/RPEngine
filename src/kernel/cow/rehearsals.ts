// CORE §10.2 and API ch. 2. Atomically settle a take without leaking its private history.
import type { TransactionSql } from "postgres";
import { kernelValidators, type NativeCanonActivation, type CanonActivationRule } from "../types";
import { branchTables, pruneSearchVectors } from "../ddl/registry";
import { atomic, branch, json, realityAt, type Database, type BranchHeader } from "./read";
import { advance, HeadSeqConflictError, lockBranch, type WriteRequest } from "./write";
import { checkProtectedUnknowns, ProtectedUnknownLockedError } from "../entities/locks";

type Exit = WriteRequest & { expectedParentHeadSeq: number };
type Discoveries = Exit & {
  layer1Truths: { slug: string; title: string; markdownTemplate: string; entityId?: string; nativeActivation?: NativeCanonActivation; activationRule?: CanonActivationRule }[];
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

// The lifecycle registry is the sole authority on branch ownership. Overwrite
// by primary key before reparenting every pointer, including tombstones.
async function settle(tx: TransactionSql, h: BranchHeader, parentId?: string) {
  const { tables, vectors } = await branchTables(tx);
  if (!parentId) await pruneSearchVectors(tx, vectors, h.worldId, h.branchId);
  for (const t of tables) {
    const name = tx.identifier("rpe_v5",t.tableName);
    const own = tx`branch_id=${h.branchId} ${t.hasWorldId ? tx`AND world_id=${h.worldId}` : tx``}`;
    if (!parentId || t.scope === "branch_ephemeral") {
      await tx`DELETE FROM ${name} WHERE ${own}`;
      continue;
    }
    if (t.scope === "branch_head_ptr") {
      const equal = t.pkCols.filter(k=>k !== "branch_id")
        .map(k=>tx`p.${tx(k)}=c.${tx(k)}`).reduce((a,b)=>tx`${a} AND ${b}`);
      await tx`DELETE FROM ${name} p USING ${name} c WHERE p.branch_id=${parentId}
        AND c.branch_id=${h.branchId} AND ${equal}`;
    }
    await tx`UPDATE ${name} SET branch_id=${parentId} WHERE ${own}`;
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
    const archivedParentRphSessionId = (await branch(tx,parent)).rphSessionId;
    const [updated] = await tx`UPDATE rpe_v5.rpe_branch SET head_seq=${h.headSeq},head_turn_seq=${h.headTurnSeq},
      rph_session_id=${h.rphSessionId},sovereignty_profile=${json(tx,h.sovereigntyProfile)},
      scene_focalizer_actor_id=${h.sceneFocalizerActorId},vtt_turn_mode=${h.vttTurnMode},
      context_horizon_turn_seq=${h.contextHorizonTurnSeq},
      active_reality_id=${h.activeRealityId},updated_at=${Date.now()} WHERE world_id=${h.worldId}
      AND branch_id=${h.parentBranchId} AND disposition='live' AND head_seq=${q.expectedParentHeadSeq}
      AND head_seq=${h.forkStateSeq} RETURNING head_seq`;
    if (!updated) throw new HeadSeqConflictError(q.expectedParentHeadSeq);
    const result = await settle(tx, h, h.parentBranchId);
    await tx`UPDATE rpe_v5.rpe_branch SET rph_session_id=${archivedParentRphSessionId}
      WHERE world_id=${h.worldId} AND branch_id=${h.branchId}`;
    return { ...result, archivedParentRphSessionId, headTurnSeq: h.headTurnSeq, parentBranchId: h.parentBranchId, headSeq: Number(updated.head_seq) };
  });
}
export function keepDiscoveriesAndDiscardTake(sql: Database, q: Discoveries) {
  return atomic(sql, async tx => {
    const h = await rehearsal(tx, q);
    if (!q.layer1Truths.length && !q.layer4Horizons.length) throw new Error("Select a discovery");
    const p = await advance(tx, { ...q, branchId: h.parentBranchId, expectedHeadSeq: q.expectedParentHeadSeq });
    if (!await realityAt(tx, p)) throw new Error("Parent reality not found");
    const truths = q.layer1Truths.map(t => {
      const a = t.activationRule;
      const nativeActivation: NativeCanonActivation | undefined = t.nativeActivation ?? (a && {
        presencePolicy:a.mode==="always_on" ? "always_active" : a.mode==="manual" ? "reference_only" : "when_connected_to_scene",
        boundEntityIds:a.boundEntityIds ?? [], vectorSemanticEnabled:a.vectorSemanticEnabled, audienceLayers:a.audienceLayers,
        ...(a.primaryKeys?.length && {customKeywordRule:{ terms:a.primaryKeys, matchMode:"any" as const,
          wholeWord:a.wholeWord, caseSensitive:a.caseSensitive }}),
      });
      if (!kernelValidators.nativeCanonActivation.check(nativeActivation)) throw new Error("Invalid activation rule");
      return { ...t,nativeActivation };
    });
    await tx`SELECT pg_advisory_xact_lock_shared(2,hashtext(${p.worldId}))`;
    const hit = await checkProtectedUnknowns(tx, { ...p, claimSummary: JSON.stringify(q.layer1Truths) });
    if (hit.verdict === "LOCKED_UNKNOWN") throw new ProtectedUnknownLockedError(hit.lockId);
    if (q.layer1Truths.length) {
      await tx`INSERT INTO rpe_v5.rpe_wiki_article(world_id,branch_id,slug,title,entity_id,markdown_template,
        native_activation,state_seq,updated_at) SELECT ${p.worldId},${p.branchId},t->>'slug',t->>'title',t->>'entityId',
        t->>'markdownTemplate',t->'nativeActivation',${p.headSeq},${Date.now()}
        FROM jsonb_array_elements(${json(tx, truths)}) t`;
      await tx`UPDATE rpe_v5.rpe_world SET canon_rev=canon_rev+1,updated_at=${Date.now()} WHERE world_id=${p.worldId}`;
    }
    await tx`INSERT INTO rpe_v5.rpe_story_horizon(world_id,branch_id,reality_id,horizon_id,state_seq,literary_turn_seq,kind,title,
      payload_jsonb,due_clock_ms) SELECT ${p.worldId},${p.branchId},${p.realityId},t->>'horizonId',${p.headSeq},${p.literaryTurnSeq},
        t->>'kind',t->>'title',t->'payload',(t->>'dueClockMs')::float8 FROM jsonb_array_elements(${json(tx, q.layer4Horizons)}) t`;
    return { ...await settle(tx, h), parentBranchId: p.branchId, headSeq: p.headSeq };
  });
}
