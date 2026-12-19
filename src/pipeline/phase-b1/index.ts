// CORE §§6.1, 8.2 and 9.1. SQL-only post-release settlement, including restart drain at A.0.
import type { Sql, TransactionSql } from "postgres";
import { json, lockBranch, problem, receipt, takeAt, type BranchHead, type Schedule, type TakeRef, type TurnRef } from "../phase-a/store";

async function tick(tx: TransactionSql, ref: TakeRef, realityId: string, clock: number, job: Schedule) {
  const id = crypto.randomUUID();
  const inserted = await tx`INSERT INTO rpe_v5.rpe_blueprint_tick_ledger
    (branch_id,reality_id,blueprint_id,schedule_id,entity_id,period_key,receipt_id,settled_at_clock_ms)
    VALUES (${ref.branchId},${realityId},${job.blueprintId},${job.scheduleId},${job.entityId},${job.periodKey},${id},${clock})
    ON CONFLICT DO NOTHING`;
  if (!inserted.count) return 0;
  const [prior] = await tx`SELECT data_jsonb FROM rpe_v5.rpe_blueprint_component WHERE branch_id=${ref.branchId}
    AND reality_id=${realityId} AND blueprint_id=${job.blueprintId} AND entity_id=${job.entityId}
    AND component_id=${job.componentId} FOR UPDATE`;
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

async function refreshWiki(tx: TransactionSql, { worldId, branchId, turnSeq }: TurnRef, ids: string[]) {
  if (!ids.length) return 0;
  const changed = await tx`UPDATE rpe_v5.rpe_wiki_article SET updated_at=${Date.now()},turn_seq=${turnSeq}
    WHERE world_id=${worldId} AND branch_id=${branchId} AND entity_id=ANY(${ids}::text[]) RETURNING slug`;
  if (!changed.length) return 0;
  const slugs = changed.map(a => a.slug);
  await tx`DELETE FROM rpe_v5.rpe_wiki_backlink WHERE world_id=${worldId} AND branch_id=${branchId}
    AND from_slug=ANY(${slugs}::text[])`;
  await tx`INSERT INTO rpe_v5.rpe_wiki_backlink(world_id,branch_id,from_slug,to_slug,section_anchor)
    SELECT a.world_id,a.branch_id,a.slug,coalesce(target.slug,btrim(m[1])),coalesce(m[2],'')
    FROM rpe_v5.rpe_wiki_article a
    CROSS JOIN LATERAL regexp_matches(a.markdown_template,'\\[\\[([^]|#]+)(?:#([^]|]+))?(?:\\|[^]]*)?\\]\\]','g') m
    LEFT JOIN LATERAL (SELECT slug FROM rpe_v5.rpe_wiki_article v
      WHERE v.world_id=a.world_id AND v.branch_id=a.branch_id AND (v.slug=btrim(m[1]) OR v.human_handle=btrim(m[1]))
      ORDER BY (v.slug=btrim(m[1])) DESC,v.slug LIMIT 1) target ON true
    WHERE a.world_id=${worldId} AND a.branch_id=${branchId} AND a.slug=ANY(${slugs}::text[]) ON CONFLICT DO NOTHING`;
  return changed.count;
}

export async function settleLocked(tx: TransactionSql, ref: TurnRef, head: BranchHead, expectedTake?: string) {
  const take = await takeAt(tx, ref);
  if (expectedTake && take.take_id !== expectedTake) throw problem("head_seq_conflict", 409);
  const stage = "post_release_b1" as const;
  if (take.phase_b1_status === "settled") return { stage, status: "settled" as const, ticks: 0, articles: 0 };
  if (head.headSeq !== ref.turnSeq) throw problem("head_seq_conflict", 409);
  const target = { ...ref, takeId: take.take_id };
  const { realityId, endClock, schedules = [], changedEntities = [] } = take.provenance;
  try {
    return await tx.savepoint(async sub => {
      let ticks = 0;
      for (const job of schedules) ticks += await tick(sub, target, realityId, endClock, job);
      const articles = await refreshWiki(sub, ref, [...changedEntities, ...schedules.map(s => s.entityId)]);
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
