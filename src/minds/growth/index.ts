// CORE §§5.1–5.2, API ch. 5. Stage character changes separately from Zone 1.
// Author or Showrunner decisions affect only the branch being reviewed.
import { compile, oneOf } from "@earendil-works/pi-schema";
import type { CastObjection, Tier3GrowthProposal } from "../../kernel/types";
import { selfRow, writeSelf, memories, writeBelief } from "../tiers";
import {
  checkTurn, isShowrunner, lineage, onBranch, recordChanges, transition, MembraneForbiddenError, pageSize, requireAuthor, requireWriter,
  type ActorKey, type MindKey, type MindSql, type MindWrite,
} from "../tiers/access";

interface Evidence {
  justification: string;
  supportingMemoryIds: readonly string[];
  targetEntityId?: string;
}

export const growthField = oneOf(["conviction", "trauma", "reflex", "voice_shift", "standing_shift", "ideal"]);
const validField = compile(growthField);
type Field = Tier3GrowthProposal["field"] | "ideal";
type Proposal = Omit<Tier3GrowthProposal, "field"> & Evidence & {
  field: Field;
  sourceReceiptIds: readonly string[];
  resolvedText?: string;
};

export function proposal(row: Record<string, any>): Proposal {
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
    proposedText: row.proposed_text, proposedAtTurnSeq: Number(row.literary_turn_seq),
    sourceReceiptIds: row.source_receipt_ids, status: row.status === "edited" ? "accepted" : row.status,
    ...(row.decidedAtTurnSeq != null && { decidedAtTurnSeq: Number(row.decidedAtTurnSeq) }),
    ...(row.resolved_text != null && { resolvedText: row.resolved_text }),
  };
}

export async function proposeTier3Growth(sql: MindSql, input: MindWrite & Evidence & {
  field: Field; proposedText: string; turnSeq: number;
}) {
  requireWriter(input);
  const { actorId, branchId, worldId, field, proposedText, turnSeq, supportingMemoryIds, justification, targetEntityId } = input;
  const proposalId = crypto.randomUUID();
  checkTurn(turnSeq);
  if (!validField.check(field) || !proposedText.trim() || !justification.trim()
    || (field === "standing_shift") !== !!targetEntityId) throw new TypeError("Invalid growth proposal");
  return onBranch(sql,input,async (tx,head) => {
    if (!await selfRow(tx, input)) throw new MembraneForbiddenError();
    const evidence = JSON.stringify({ supportingMemoryIds, justification, targetEntityId });
    const [row] = await tx`WITH ${memories(tx,input,actorId)}, supporting AS (
        SELECT memory_id, source_receipt_ids FROM memories m WHERE m.actor_id=${actorId} AND m.memory_id=ANY(${supportingMemoryIds}::uuid[])
        LIMIT ${supportingMemoryIds.length}
      )
      INSERT INTO rpe_v5.rpe_growth_proposal
        (proposal_id, world_id, branch_id, actor_id, state_seq, literary_turn_seq, target_pillar, proposed_text, justification, source_receipt_ids)
      SELECT ${proposalId}, ${worldId}, ${branchId}, ${actorId}, ${head}, ${turnSeq}, ${field}, ${proposedText}, ${evidence},
        ARRAY(SELECT DISTINCT unnest(source_receipt_ids) FROM supporting
          LIMIT (SELECT sum(cardinality(source_receipt_ids)) FROM supporting))
      WHERE (SELECT count(*) FROM supporting) = ${supportingMemoryIds.length}
      LIMIT 1 RETURNING *`;
    if (!row) throw new MembraneForbiddenError();
    return proposal(row);
  });
}

async function pending(sql: MindSql, key: ActorKey & { limit?: number }, proposalId?: string) {
  return await sql`WITH ${lineage(sql, key)}
    SELECT p.*, 'pending' AS status, NULL AS resolved_at, NULL AS resolved_text,
      coalesce(revision.state->>'justification',p.justification) AS justification
    FROM lineage l JOIN rpe_v5.rpe_growth_proposal p
      ON p.world_id=l.wid AND p.branch_id=l.bid AND p.state_seq<=l.cap
    ${transition(sql, "growth", sql`p.proposal_id`, sql`p.actor_id`, key.actorId)}
    WHERE p.actor_id=${key.actorId} AND coalesce(revision.state->>'status',p.status)='pending'
      ${proposalId ? sql`AND p.proposal_id=${proposalId}` : sql``}
    ORDER BY p.state_seq,p.proposal_id LIMIT ${proposalId ? 1 : pageSize(key.limit)}`;
}

export async function listPendingGrowthProposals(sql: MindSql, key: ActorKey & { limit?: number }) {
  return (await pending(sql, key)).map(proposal);
}

export async function resolveGrowthProposal(sql: MindSql, input: MindWrite & {
  proposalId: string; decision: "accept" | "edit" | "strike"; turnSeq: number; editedText?: string; reason?: string;
}) {
  const { callerRole, callerPrincipal: principal, explicitShowrunnerEdit } = input;
  const isOwner = principal?.authenticated && principal.principalKind === "owner";
  const isMatchingPlayer = principal?.authenticated && principal.principalKind === "seat_player" && principal.seatId === input.actorId;
  if (principal ? (!isShowrunner(principal) && !isOwner && !isMatchingPlayer)
    : callerRole !== "Author" && !(callerRole == null && explicitShowrunnerEdit === true)) throw new MembraneForbiddenError();
  checkTurn(input.turnSeq);
  const { branchId, actorId, worldId, proposalId, turnSeq, decision, editedText, reason } = input;
  if (!proposalId || !["accept", "edit", "strike"].includes(decision) ||
    (decision === "edit" ? !editedText?.trim() : editedText !== undefined)) throw new TypeError("Invalid growth decision");
  return await onBranch(sql, input, async (tx,head) => {
    const [humanCheck] = await tx`WITH ${lineage(tx, input)}
      SELECT (
        EXISTS (
          SELECT 1 FROM lineage l JOIN rpe_v5.rpe_entity_rev e
            ON e.world_id=l.wid AND e.branch_id=l.bid AND e.state_seq<=l.cap
          WHERE e.entity_id=${actorId} AND NOT e.deleted
            AND (e.state_json#>>'{attributes,pov}'='true' OR e.state_json#>>'{attributes,playing}'='user')
        ) OR EXISTS (
          SELECT 1 FROM lineage l JOIN rpe_v5.rpe_cast_seat_config s
            ON s.world_id=l.wid AND s.branch_id=l.bid AND s.state_seq<=l.cap
          WHERE s.actor_id=${actorId} AND NOT s.deleted
            AND (s.player_persona IS NOT NULL OR s.understudy_mode<>'off')
        ) OR EXISTS (
          SELECT 1 FROM rpe_v5.rpe_seat_grant g
          WHERE g.world_id=${worldId} AND g.seat_id=${actorId} AND g.revoked_at IS NULL
            AND (g.expires_at IS NULL OR g.expires_at>${Date.now()})
            AND g.branch_id=ANY(${[branchId, branchId.slice(branchId.indexOf(":")+1)]}::text[])
        )
      ) AS is_human,
      EXISTS (
        SELECT 1 FROM rpe_v5.rpe_seat_grant g
        WHERE g.world_id=${worldId} AND g.seat_id=${actorId} AND g.revoked_at IS NULL
          AND (g.expires_at IS NULL OR g.expires_at>${Date.now()})
          AND g.branch_id=ANY(${[branchId, branchId.slice(branchId.indexOf(":")+1)]}::text[])
      ) AS is_vtt_seat`;
    if (humanCheck?.is_human) {
      const authorizedHuman = humanCheck.is_vtt_seat
        ? isMatchingPlayer
        : (principal ? principal.authenticated && principal.principalKind === "owner" : callerRole == null && explicitShowrunnerEdit === true);
      if (!authorizedHuman) {
        throw Object.assign(new Error("Human PC growth requires explicit player approval."), {
          code: "player_agency_violation", status: 403,
        });
      }
    } else if (principal && !isShowrunner(principal)) {
      throw new MembraneForbiddenError();
    }
    // Resolve the live state under the branch lock. An older decision turn
    // cannot reopen an already decided proposal through a historical read.
    const [row] = await pending(tx, { ...input, asOfTurnSeq: undefined }, proposalId);
    if (!row || Number(row.literary_turn_seq) > turnSeq) throw new RangeError("No matching pending proposal");
    const { field, targetEntityId, supportingMemoryIds, justification } = proposal(row);
    const next = {
      status: decision === "strike" ? "struck" : decision === "edit" ? "edited" : "accepted",
      resolved_text: decision === "strike" ? null : editedText ?? row.proposed_text, resolved_at: head, decidedAtTurnSeq: turnSeq,
      justification: JSON.stringify({ supportingMemoryIds, justification, targetEntityId, decisionReason: reason }),
    };
    if (row.branch_id === branchId) {
      await tx`UPDATE rpe_v5.rpe_growth_proposal SET status=${next.status}, resolved_text=${next.resolved_text},
        resolved_at=${head}, justification=${next.justification}
        WHERE world_id=${worldId} AND branch_id=${branchId} AND actor_id=${actorId} AND proposal_id=${proposalId}`;
    }
    await recordChanges(tx, input, "growth", turnSeq, [{ actorId, id: proposalId,
      previous: { status: "pending", justification: row.justification }, next }]);
    if (decision === "strike") return proposal({ ...row, ...next });
    const old = await selfRow(tx, input);
    if (!old) throw new RangeError("Missing growth target");
    const payload = { ...old.payloadJsonb };
    const text: string = next.resolved_text;
    if (field === "standing_shift") {
      if (!targetEntityId || !Object.hasOwn(payload.standingGraph, targetEntityId)) throw new RangeError("Missing growth target");
      payload.standingGraph = { ...payload.standingGraph, [targetEntityId]: {
        ...payload.standingGraph[targetEntityId], summary: text, updatedAtTurnSeq: turnSeq,
      } };
      await writeBelief(tx,{ ...input, subjectKind: "person", subjectId: targetEntityId, claimFacet: "standing",
        claimMd: text, epistemicMode: "authored_stance", supportingEpisodeIds: supportingMemoryIds },head,true);
    } else if (field === "voice_shift") payload.voiceFingerprint = text;
    else if (field === "ideal") payload.ideal = text;
    else {
      const pillar = ({ conviction: "coreConvictions", trauma: "scarsAndTraumas", reflex: "instinctiveReflexes" } as const)[field];
      if (!pillar) throw new TypeError("Invalid growth pillar");
      payload[pillar] = [...payload[pillar], text];
    }
    await writeSelf(tx, input, turnSeq, old, { ...old, payloadJsonb: payload, updatedAtTurnSeq: Math.max(old.updatedAtTurnSeq, turnSeq) });
    return proposal({ ...row, ...next });
  });
}

type Objection = Omit<CastObjection, "disposition"> & {
  disposition: "pending" | CastObjection["disposition"]; turnSeq: number; beatIndex: number;
};

function objection(row: Record<string, any>): Objection {
  return {
    objectionId: row.objection_id, actorId: row.actor_id, reason: row.reason_text, disposition: row.disposition,
    turnSeq: Number(row.literary_turn_seq), beatIndex: row.beat_index, beatId: `${row.literary_turn_seq}:${row.beat_index}`,
  };
}

export async function raiseCastObjection(sql: MindSql, input: MindWrite & {
  turnSeq: number; beatIndex: number; reason: string;
}) {
  requireWriter(input);
  checkTurn(input.turnSeq);
  checkTurn(input.beatIndex);
  if (!input.reason.trim()) throw new TypeError("Missing objection reason");
  return onBranch(sql,input,async (tx,head) => {
    const [row] = await tx`INSERT INTO rpe_v5.rpe_cast_objection
      (objection_id, world_id, branch_id, actor_id, state_seq, literary_turn_seq, beat_index, reason_text, created_at)
      VALUES (${crypto.randomUUID()}, ${input.worldId}, ${input.branchId}, ${input.actorId}, ${head}, ${input.turnSeq},
        ${input.beatIndex}, ${input.reason}, ${Date.now()}) RETURNING *`;
    return objection(row);
  });
}

export async function listCastObjections(sql: MindSql, key: MindKey & {
  limit?: number; pendingOnly?: boolean; objectionId?: string;
}) {
  const rows = await sql`WITH ${lineage(sql, key)}
    SELECT o.*, coalesce(revision.state->>'disposition',o.disposition) AS disposition
    FROM lineage l JOIN rpe_v5.rpe_cast_objection o ON o.world_id=l.wid AND o.branch_id=l.bid AND o.state_seq<=l.cap
    ${transition(sql, "objection", sql`o.objection_id`, sql`o.actor_id`, key.actorId)}
    WHERE o.actor_id=${key.actorId}
      ${key.pendingOnly ? sql`AND coalesce(revision.state->>'disposition',o.disposition)='pending'` : sql``}
      ${key.objectionId ? sql`AND o.objection_id=${key.objectionId}` : sql``}
    ORDER BY o.state_seq DESC,o.beat_index DESC,o.objection_id DESC LIMIT ${pageSize(key.limit)}`;
  return rows.map(objection);
}

export async function resolveCastObjection(sql: MindSql, input: MindWrite & {
  objectionId: string; disposition: CastObjection["disposition"]; turnSeq?: number;
}) {
  requireAuthor(input);
  if (!input.objectionId || !["ask", "kept", "revise"].includes(input.disposition)) throw new TypeError("Invalid disposition");
  return await onBranch(sql, input, async (tx, head) => {
    const [old] = await listCastObjections(tx, { ...input, limit: 1, pendingOnly: true });
    if (!old) throw new RangeError("No matching pending objection");
    const { actorId, disposition, objectionId } = input;
    await tx`UPDATE rpe_v5.rpe_cast_objection SET disposition=${disposition}
      WHERE world_id=${input.worldId} AND branch_id=${input.branchId} AND actor_id=${actorId}
        AND objection_id=${objectionId} AND disposition='pending'`;
    await recordChanges(tx, input, "objection", input.turnSeq ?? head, [
      { actorId, id: objectionId, previous: { disposition: old.disposition }, next: { disposition } },
    ]);
    return { ...old, disposition };
  });
}
