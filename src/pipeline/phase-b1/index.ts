// CORE §§6.1, 8.2 and 9.1. SQL-only post-release settlement, including restart drain at A.0.
import type { Sql, TransactionSql } from "postgres";
import { projectTurnToWikiPhaseB1 } from "../../wiki/compiler";
import { json, localizeTurn, lockBranch, problem, receipt, takeAt, type BranchHead, type Schedule, type TakeRef, type TurnRef } from "../phase-a/store";

async function tick(tx: TransactionSql, ref: TakeRef, realityId: string, clock: number, job: Schedule) {
  const id = crypto.randomUUID();
  const inserted = await tx`INSERT INTO rpe_v5.rpe_blueprint_tick_ledger
    (branch_id,reality_id,blueprint_id,schedule_id,entity_id,period_key,receipt_id,settled_at_clock_ms)
    VALUES (${ref.branchId},${realityId},${job.blueprintId},${job.scheduleId},${job.entityId},${job.periodKey},${id},${clock})
    ON CONFLICT DO NOTHING`;
  if (!inserted.count) return 0;
  const [prior] = await tx`SELECT data_jsonb FROM rpe_v5.rpe_blueprint_component WHERE branch_id=${ref.branchId}
    AND reality_id=${realityId} AND blueprint_id=${job.blueprintId} AND entity_id=${job.entityId}
    AND component_id=${job.componentId} LIMIT 1 FOR UPDATE`;
  const [updated] = await tx`INSERT INTO rpe_v5.rpe_blueprint_component AS c
    (world_id,branch_id,reality_id,blueprint_id,component_id,entity_id,turn_seq,semver,data_jsonb)
    VALUES (${ref.worldId},${ref.branchId},${realityId},${job.blueprintId},${job.componentId},${job.entityId},
      ${ref.turnSeq},${job.semver},${json(tx,job.changes)})
    ON CONFLICT (branch_id,reality_id,blueprint_id,component_id,entity_id) DO UPDATE SET
      data_jsonb=c.data_jsonb || excluded.data_jsonb,turn_seq=excluded.turn_seq,semver=excluded.semver
    RETURNING data_jsonb`;
  await receipt(tx, ref, { realityId, clock, actor: "Clerk", kind: "onClockTick", summary: job.scheduleId,
    blueprintId: job.blueprintId, semver: job.semver, entityIds: [job.entityId],
    before: { componentId: job.componentId, data: prior?.data_jsonb ?? null },
    after: { componentId: job.componentId, data: updated.data_jsonb, periodKey: job.periodKey } }, id);
  return 1;
}

export async function settleLocked(tx: TransactionSql, ref: TurnRef, head: BranchHead, expectedTake?: string) {
  const take = await takeAt(tx, ref);
  if (expectedTake && take.take_id !== expectedTake) throw problem("head_seq_conflict", 409);
  const stage = "post_release_b1" as const;
  if (take.phase_b1_status === "settled") return { stage, status: "settled" as const, ticks: 0, articles: 0 };
  if (head.lastTurnSeq !== ref.turnSeq) throw problem("head_seq_conflict", 409);
  await localizeTurn(tx,ref,take);
  const target = { ...ref, takeId: take.take_id };
  const { realityId, endClock, schedules = [], changedEntities = [] } = take.provenance;
  try {
    return await tx.savepoint(async sub => {
      let ticks = 0;
      for (const job of schedules) ticks += await tick(sub, target, realityId, endClock, job);
      // The internal projection writes the full index. ACLs on each chunk
      // still govern every reader, and no article content leaves this job.
      const projection = await projectTurnToWikiPhaseB1(sub, {
        worldId: ref.worldId, branchId: ref.branchId, realityId,
        principal: { authenticated: true, principalKind: "owner", allowedPostures: [], veilPolicy: "open" },
      }, { turnSeq: ref.turnSeq, takeId: take.take_id,
        changedEntityIds: [...changedEntities, ...schedules.map(s => s.entityId)] });
      const articles = projection.entityIds.length;
      await sub`UPDATE rpe_v5.rpe_chronicle_turn SET phase_b1_status='settled'
        WHERE world_id=${ref.worldId} AND branch_id=${ref.branchId} AND turn_seq=${ref.turnSeq}`;
      return { stage, status: "settled" as const, ticks, articles };
    });
  } catch (error) {
    await tx`UPDATE rpe_v5.rpe_chronicle_turn SET phase_b1_status='faulted'
      WHERE world_id=${ref.worldId} AND branch_id=${ref.branchId} AND turn_seq=${ref.turnSeq}`;
    return { stage, status: "faulted" as const, error: String(error) };
  }
}

export async function runPhaseB1Settlement(sql: Sql, ref: TurnRef & { takeId?: string }) {
  const start = performance.now();
  const result = await sql.begin(async tx => settleLocked(tx, ref, await lockBranch(tx, ref), ref.takeId));
  return { ...result, elapsedMs: performance.now() - start };
}
