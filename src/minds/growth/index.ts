// CORE §§5.1–5.2, API ch. 5. Stage character changes separately from Zone 1.
// Only an explicit Author decision can commit a proposal or dispose of an objection.
import { kernelValidators, type CastObjection, type Tier3GrowthProposal } from "../../kernel/types";
import {
  checkTurn, onBranch, MembraneForbiddenError, pageSize, requireAuthor, requireWriter,
  type ActorKey, type MindKey, type MindSql, type MindWrite,
} from "../tiers/access";

interface Evidence {
  justification: string;
  supportingMemoryIds: readonly string[];
  targetEntityId?: string;
}

type Proposal = Tier3GrowthProposal & Evidence & {
  sourceReceiptIds: readonly string[];
  resolvedText?: string;
};

function proposal(row: Record<string, any>): Proposal {
  // The TEXT justification holds the structured rationale. The UUID[] column
  // is exclusively for causal receipt IDs, never memory IDs.
  let evidence: Evidence & { decisionReason?: string };
  try { evidence = JSON.parse(row.justification); }
  catch { evidence = { justification: row.justification, supportingMemoryIds: [] }; }
  if (!Array.isArray(evidence?.supportingMemoryIds) || typeof evidence.justification !== "string") {
    evidence = { justification: row.justification, supportingMemoryIds: [] };
  }
  return {
    ...evidence, proposalId: row.proposal_id, actorId: row.actor_id, field: row.target_pillar,
    proposedText: row.proposed_text, proposedAtTurnSeq: Number(row.turn_seq),
    sourceReceiptIds: row.source_receipt_ids, status: row.status === "edited" ? "accepted" : row.status,
    ...(row.resolved_at != null && { decidedAtTurnSeq: Number(row.resolved_at) }),
    ...(row.resolved_text != null && { resolvedText: row.resolved_text }),
  };
}

export async function proposeTier3Growth(sql: MindSql, input: MindWrite & Evidence & {
  field: Tier3GrowthProposal["field"]; proposedText: string; turnSeq: number;
}) {
  requireWriter(input);
  const { actorId, branchId, worldId, field, proposedText, turnSeq, supportingMemoryIds, justification, targetEntityId } = input;
  const proposalId = crypto.randomUUID();
  if (!kernelValidators.tier3GrowthProposal.check({
    actorId, proposalId, field, proposedText, proposedAtTurnSeq: turnSeq, supportingMemoryIds, status: "pending",
  }) || !proposedText.trim() || !justification.trim() || (field === "standing_shift") !== !!targetEntityId) {
    throw new TypeError("Invalid growth proposal");
  }
  const evidence = JSON.stringify({ supportingMemoryIds, justification, targetEntityId });
  const [row] = await sql`WITH supporting AS (
      SELECT memory_id, source_receipt_ids FROM rpe_v5.rpe_cast_tier2_memory
      WHERE world_id = ${worldId} AND branch_id = ${branchId} AND actor_id = ${actorId}
        AND turn_seq <= ${turnSeq} AND memory_id = ANY(${supportingMemoryIds}::uuid[])
    )
    INSERT INTO rpe_v5.rpe_growth_proposal
      (proposal_id, world_id, branch_id, actor_id, turn_seq, target_pillar, proposed_text, justification, source_receipt_ids)
    SELECT ${proposalId}, ${worldId}, ${branchId}, ${actorId}, ${turnSeq}, ${field}, ${proposedText}, ${evidence},
      ARRAY(SELECT DISTINCT unnest(source_receipt_ids) FROM supporting)
    WHERE (SELECT count(*) FROM supporting) = ${supportingMemoryIds.length}
      AND EXISTS (SELECT FROM rpe_v5.rpe_cast_tier3_self WHERE branch_id = ${branchId} AND actor_id = ${actorId})
    RETURNING *`;
  if (!row) throw new MembraneForbiddenError();
  return proposal(row);
}

export async function listPendingGrowthProposals(sql: MindSql, key: ActorKey & { limit?: number }) {
  const rows = await sql`SELECT * FROM rpe_v5.rpe_growth_proposal
    WHERE branch_id = ${key.branchId} AND actor_id = ${key.actorId} AND status = 'pending'
    ORDER BY turn_seq, proposal_id LIMIT ${pageSize(key.limit)}`;
  return rows.map(proposal);
}

export async function resolveGrowthProposal(sql: MindSql, input: MindWrite & {
  proposalId: string; decision: "accept" | "edit" | "strike"; turnSeq: number; editedText?: string; reason?: string;
}) {
  requireAuthor(input);
  requireWriter(input);
  checkTurn(input.turnSeq);
  const { branchId, actorId, worldId, proposalId, turnSeq, decision, editedText, reason } = input;
  if (!["accept", "edit", "strike"].includes(decision) ||
    (decision === "edit" ? !editedText?.trim() : editedText !== undefined)) throw new TypeError("Invalid growth decision");
  return onBranch(sql, input, async tx => {
    const [row] = await tx`UPDATE rpe_v5.rpe_growth_proposal
      SET status = ${decision === "strike" ? "struck" : decision === "edit" ? "edited" : "accepted"},
        resolved_text = CASE WHEN ${decision === "strike"} THEN NULL ELSE coalesce(${editedText ?? null}, proposed_text) END,
        resolved_at = ${turnSeq}, justification = ((case when justification is json object
          then justification::jsonb else jsonb_build_object('justification', justification, 'supportingMemoryIds', '[]'::jsonb) end) || ${tx.json({ decisionReason: reason })}::jsonb)::text
      WHERE world_id = ${worldId} AND branch_id = ${branchId} AND actor_id = ${actorId}
        AND proposal_id = ${proposalId} AND turn_seq <= ${turnSeq} AND status = 'pending' RETURNING *`;
    if (!row) throw new RangeError("No matching pending proposal");
    const resolved = proposal(row);
    if (decision === "strike") return resolved;
    const { field, resolvedText, targetEntityId } = resolved;
    if (!resolvedText) throw new TypeError("Missing growth text");
    let change;
    if (field === "standing_shift") {
      if (!targetEntityId) throw new TypeError("Missing relationship");
      const patch = tx.json({ summary: resolvedText, updatedAtTurnSeq: turnSeq });
      change = tx`jsonb_set(payload_jsonb, ARRAY['standingGraph', ${targetEntityId}::text],
        (payload_jsonb->'standingGraph'->${targetEntityId}::text) || ${patch}::jsonb)`;
    } else if (field === "voice_shift" || row.target_pillar === "ideal") {
      const key = field === "voice_shift" ? "voiceFingerprint" : "ideal";
      change = tx`jsonb_set(payload_jsonb, ARRAY[${key}::text], to_jsonb(${resolvedText}::text))`;
    } else {
      const pillar = { conviction: "coreConvictions", trauma: "scarsAndTraumas", reflex: "instinctiveReflexes" }[field];
      change = tx`jsonb_set(payload_jsonb, ARRAY[${pillar}::text],
        (payload_jsonb->${pillar}::text) || jsonb_build_array(${resolvedText}::text))`;
    }
    const updated = await tx`UPDATE rpe_v5.rpe_cast_tier3_self SET payload_jsonb = ${change},
        updated_at_turn_seq = greatest(updated_at_turn_seq, ${turnSeq})
      WHERE branch_id = ${branchId} AND actor_id = ${actorId}
      ${targetEntityId ? tx`AND payload_jsonb->'standingGraph' ? ${targetEntityId}` : tx``}`;
    if (!updated.count) throw new RangeError("Missing growth target");
    return resolved;
  });
}

type Objection = Omit<CastObjection, "disposition"> & {
  disposition: "pending" | CastObjection["disposition"]; turnSeq: number; beatIndex: number;
};

function objection(row: Record<string, any>): Objection {
  return {
    objectionId: row.objection_id, actorId: row.actor_id, reason: row.reason_text, disposition: row.disposition,
    turnSeq: Number(row.turn_seq), beatIndex: row.beat_index, beatId: `${row.turn_seq}:${row.beat_index}`,
  };
}

export async function raiseCastObjection(sql: MindSql, input: MindWrite & {
  turnSeq: number; beatIndex: number; reason: string;
}) {
  requireWriter(input);
  checkTurn(input.turnSeq);
  checkTurn(input.beatIndex);
  if (!input.reason.trim()) throw new TypeError("Missing objection reason");
  const [row] = await sql`INSERT INTO rpe_v5.rpe_cast_objection
    (objection_id, world_id, branch_id, actor_id, turn_seq, beat_index, reason_text, created_at)
    VALUES (${crypto.randomUUID()}, ${input.worldId}, ${input.branchId}, ${input.actorId}, ${input.turnSeq},
      ${input.beatIndex}, ${input.reason}, ${Date.now()}) RETURNING *`;
  return objection(row);
}

export async function listCastObjections(sql: MindSql, key: MindKey & { limit?: number; pendingOnly?: boolean }) {
  const rows = await sql`SELECT * FROM rpe_v5.rpe_cast_objection WHERE world_id = ${key.worldId}
    AND branch_id = ${key.branchId} AND actor_id = ${key.actorId}
    ${key.pendingOnly ? sql`AND disposition = 'pending'` : sql``}
    ORDER BY turn_seq DESC, beat_index DESC, objection_id DESC LIMIT ${pageSize(key.limit)}`;
  return rows.map(objection);
}

export async function resolveCastObjection(sql: MindSql, input: MindWrite & {
  objectionId: string; disposition: CastObjection["disposition"];
}) {
  requireAuthor(input);
  if (!["ask", "kept", "revise"].includes(input.disposition)) throw new TypeError("Invalid disposition");
  const [row] = await sql`UPDATE rpe_v5.rpe_cast_objection SET disposition = ${input.disposition}
    WHERE world_id = ${input.worldId} AND branch_id = ${input.branchId} AND actor_id = ${input.actorId}
      AND objection_id = ${input.objectionId} AND disposition = 'pending' RETURNING *`;
  if (!row) throw new RangeError("No matching pending objection");
  return objection(row);
}
