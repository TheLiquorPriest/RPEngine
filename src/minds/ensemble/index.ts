// CORE §5.2 and CR1.6. The member entity, never its shared ensemble seat, is
// the durable actor key. Promotion changes membership without copying any lived data.
import { listPrivateDeskDocs } from "../desk";
import { perception, sensoryColumns, sensory } from "../membrane";
import { listCastBeliefs, getTier3Self, listTier1Slots, memoryTimeline, selfRow, writeSelf, upsertTier3Self, type MemoryPage, type SelfInput } from "../tiers";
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
  return await upsertTier3Self(sql, {
    ...input, ...memberKey(input), seatTier: "ensemble_member", ensembleGroupId: input.groupId,
  });
}

export async function readEnsembleMemberMind(sql: MindSql, input: Member & MemoryPage & {
  worldId?: string; afterPath?: string; callerSeatId?: string;
}) {
  const actor = memberKey(input);
  if (input.callerSeatId != null && input.callerSeatId !== actor.actorId) throw new MembraneForbiddenError();
  return await atomic(sql, async tx => {
    const [branch] = await tx`SELECT world_id FROM rpe_v5.rpe_branch WHERE branch_id=${actor.branchId}
      AND disposition<>'discarded' ${input.worldId ? tx`AND world_id=${input.worldId}` : tx``} LIMIT 1 FOR SHARE`;
    if (!branch || (input.worldId != null && input.worldId !== branch.world_id)) throw new MembraneForbiddenError();
    const key = { ...actor, worldId: String(branch.world_id), asOfStateSeq: input.asOfStateSeq, asOfTurnSeq: input.asOfTurnSeq };
    const tier3 = await getTier3Self(tx, key);
    if (tier3?.seatTier !== "ensemble_member" || tier3.ensembleGroupId !== input.groupId) throw new MembraneForbiddenError();
    const tier1 = await listTier1Slots(tx, key);
    const tier2 = await memoryTimeline(tx, { ...input, ...key });
    const inbox = await tx`WITH ${sensory(tx, key, key.actorId)} SELECT ${sensoryColumns(tx)} FROM sensory
      WHERE actor_id=${actor.actorId}
      ORDER BY turn_seq DESC, beat_index DESC, sensory_id DESC LIMIT ${pageSize(input.limit)}`;
    const desk = await listPrivateDeskDocs(tx, {
      ...key, callerSeatId: actor.actorId, afterPath: input.afterPath, limit: input.limit,
    });
    return { tier1, tier2, tier3, beliefs: await listCastBeliefs(tx, { ...key, limit: input.limit }), sensoryInbox: inbox.map(perception), desk };
  });
}

export async function promoteEnsembleToPrincipal(sql: MindSql, input: Member & { worldId: string; turnSeq: number }) {
  const actor = memberKey(input);
  checkTurn(input.turnSeq);
  return await onBranch(sql, input, async tx => {
    const key = { ...actor, worldId: input.worldId };
    const old = await selfRow(tx, key);
    if (old?.seatTier !== "ensemble_member" || old.ensembleGroupId !== input.groupId) throw new MembraneForbiddenError();
    await writeSelf(tx, key, input.turnSeq, old, {
      ...old, seatTier: "principal", ensembleGroupId: null, updatedAtTurnSeq: input.turnSeq,
    });
    return { actorId: actor.actorId, seatId: `character:${actor.actorId}`,
      seatTier: "principal" as const, ensembleGroupId: null };
  });
}
