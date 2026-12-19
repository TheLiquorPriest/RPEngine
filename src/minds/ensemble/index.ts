// CORE §5.2 and CR1.6. The member entity, never its shared ensemble seat, is
// the durable actor key. Promotion changes membership without copying any lived data.
import { listPrivateDeskDocs } from "../desk";
import { perception, sensoryColumns } from "../membrane";
import { getTier3Self, listTier1Slots, memoryTimeline, upsertTier3Self, type MemoryPage, type SelfInput } from "../tiers";
import { atomic, checkTurn, MembraneForbiddenError, onBranch, pageSize, type MindSql } from "../tiers/access";

interface Member {
  branchId: string;
  groupId: string;
  memberEntityId: string;
}

function memberKey(input: Member) {
  if (!input.memberEntityId || !input.groupId) throw new MembraneForbiddenError();
  return { branchId: input.branchId, actorId: input.memberEntityId };
}

export async function upsertEnsembleMember(sql: MindSql, input: Member &
  Omit<SelfInput, "actorId" | "seatTier" | "ensembleGroupId">) {
  return upsertTier3Self(sql, {
    ...input, ...memberKey(input), seatTier: "ensemble_member", ensembleGroupId: input.groupId,
  });
}

export async function readEnsembleMemberMind(sql: MindSql, input: Member & MemoryPage & {
  worldId?: string; afterPath?: string; callerSeatId?: string;
}) {
  const actor = memberKey(input);
  if (input.callerSeatId != null && input.callerSeatId !== actor.actorId) throw new MembraneForbiddenError();
  return atomic(sql, async tx => {
    const members = await tx`SELECT b.world_id FROM rpe_v5.rpe_cast_tier3_self m
      JOIN rpe_v5.rpe_branch b USING (branch_id)
      WHERE m.branch_id = ${actor.branchId} AND m.actor_id = ${actor.actorId}
        AND m.seat_tier = 'ensemble_member' AND m.ensemble_group_id = ${input.groupId}
      LIMIT 2 FOR SHARE OF m`;
    if (members.length !== 1 || (input.worldId != null && input.worldId !== members[0].world_id)) {
      throw new MembraneForbiddenError();
    }
    const key = { ...actor, worldId: String(members[0].world_id) };
    const tier3 = await getTier3Self(tx, key);
    if (!tier3) throw new MembraneForbiddenError();
    const tier1 = await listTier1Slots(tx, key);
    const tier2 = await memoryTimeline(tx, { ...input, ...key });
    const sensory = await tx`SELECT ${sensoryColumns(tx)} FROM rpe_v5.rpe_cast_sensory_inbox
      WHERE branch_id = ${actor.branchId} AND actor_id = ${actor.actorId}
      ORDER BY turn_seq DESC, beat_index DESC, sensory_id DESC LIMIT ${pageSize(input.limit)}`;
    const desk = await listPrivateDeskDocs(tx, {
      ...key, callerSeatId: actor.actorId, afterPath: input.afterPath, limit: input.limit,
    });
    return { tier1, tier2, tier3, sensoryInbox: sensory.map(perception), desk };
  });
}

export async function promoteEnsembleToPrincipal(sql: MindSql, input: Member & { worldId: string; turnSeq: number }) {
  const actor = memberKey(input);
  checkTurn(input.turnSeq);
  return onBranch(sql, input, async tx => {
    const [row] = await tx`UPDATE rpe_v5.rpe_cast_tier3_self SET seat_tier = 'principal',
        ensemble_group_id = NULL, updated_at_turn_seq = ${input.turnSeq}
      WHERE branch_id = ${actor.branchId} AND actor_id = ${actor.actorId}
        AND seat_tier = 'ensemble_member' AND ensemble_group_id = ${input.groupId}
        AND updated_at_turn_seq <= ${input.turnSeq}
        AND EXISTS (SELECT FROM rpe_v5.rpe_branch WHERE branch_id = ${actor.branchId} AND world_id = ${input.worldId})
      RETURNING actor_id, seat_tier, ensemble_group_id`;
    if (!row) throw new MembraneForbiddenError();
    return { actorId: actor.actorId, seatId: `character:${actor.actorId}`,
      seatTier: row.seat_tier, ensembleGroupId: row.ensemble_group_id };
  });
}
