// CORE §§5,13.1, API ch. 11 #10. Consolidate only imported versions. Changes
// after the migration and every non-migrated character belong to their authors.
import { obj } from "@earendil-works/pi-schema";
import { createPostgresPool } from "rp-harness";
import { AsyncDisposableHandle, defineAsyncOp } from "../../supervisor";
import { json } from "../cow/read";
import { lockBranch } from "../cow/write";
import { edit, editKeys, journal } from "./edit";
import { kernelValidators } from "../types";
import type { Doc, Tx } from "./staging";

const tighten = (s: string) => s.trim().replace(/\s+/g," ");
const unique = (values: string[]) => [...new Set(values.map(tighten).filter(Boolean))];

async function consolidate(tx: Tx, c: Awaited<ReturnType<typeof edit>>, actor: string, original: number) {
  const {branchId:b,worldId:w} = c;
  const slots = await tx`SELECT * FROM rpe_v5.rpe_cast_tier1_slot WHERE branch_id=${b} AND actor_id=${actor}
    ORDER BY slot_index LIMIT 12`;
  const seen = new Set<string>();
  let upgraded = 0;
  for (const r of slots) {
    if (Number(r.updated_at_turn_seq)!==original || !r.slot_id.startsWith("v4-")) continue;
    const value = tighten(r.text_vernacular), identity = JSON.stringify([r.kind,value]);
    const previous = {slotId:r.slot_id,kind:r.kind,textVernacular:r.text_vernacular,
      sourceBlueprintId:r.source_blueprint_id,updatedAtTurnSeq:original};
    const next = !value || seen.has(identity) ? null : {...previous,textVernacular:value,updatedAtTurnSeq:c.seq};
    const key = {actorId:actor,slotIndex:r.slot_index,slotId:r.slot_id};
    if (next) {
      seen.add(identity);
      await tx`UPDATE rpe_v5.rpe_cast_tier1_slot SET text_vernacular=${value},updated_at_turn_seq=${c.seq}
        WHERE branch_id=${b} AND actor_id=${actor} AND slot_id=${r.slot_id}`;
      upgraded++;
    } else await tx`DELETE FROM rpe_v5.rpe_cast_tier1_slot WHERE branch_id=${b} AND actor_id=${actor} AND slot_id=${r.slot_id}`;
    await journal(tx,c,"mind.tier1",{...key,previous},{...key,next},[actor]);
  }
  // Keep distinct charges, sources, knowledge paths, flags and locations. Archive
  // exact duplicates in the same transaction, retaining the original memory IDs.
  const [merged] = await tx`WITH ranked AS (
      SELECT m.memory_id,row_number() OVER (PARTITION BY subjective_text,world_clock_ms,turn_seq,retention,
        emotional_charge,source_receipt_ids,provenance,entity_refs,place_id ORDER BY memory_id) AS rank
      FROM rpe_v5.rpe_cast_tier2_memory m WHERE world_id=${w} AND branch_id=${b} AND actor_id=${actor}
        AND turn_seq=${original} AND provenance->>'syntheticOrigin'='migrated_v4'
        AND NOT EXISTS (SELECT 1 FROM rpe_v5.rpe_kernel_receipt k WHERE k.world_id=${w} AND k.op_kind='mind.memory'
          AND k.after_slice->>'id'=m.memory_id::text LIMIT 1)
    ), removed AS (DELETE FROM rpe_v5.rpe_cast_tier2_memory m USING ranked r WHERE r.rank>1 AND m.memory_id=r.memory_id
        RETURNING m.*),
    archived AS (INSERT INTO rpe_v5.rpe_kernel_receipt(receipt_id,world_id,branch_id,reality_id,turn_seq,take_id,
        world_clock_ms,actor_seat,op_kind,target_entity_ids,before_slice,after_slice,worded_summary,sovereignty_snapshot,created_at)
      SELECT gen_random_uuid(),${w},${b},${c.realityId},${c.seq},'v4',${c.clock},'Keeper','v4.memory.duplicate',
        ARRAY[${actor}::text],to_jsonb(r)-'tsv_en','{}','v4.memory.duplicate',${json(tx,c.sovereigntyProfile)},${Date.now()}
        FROM removed r RETURNING receipt_id)
    SELECT count(*)::int AS n FROM archived`;
  const [self] = await tx`SELECT * FROM rpe_v5.rpe_cast_tier3_self WHERE actor_id=${actor} AND branch_id=${b}
    AND updated_at_turn_seq=${original} LIMIT 1`;
  if (self) {
    const raw = self.payload_jsonb;
    const graph = Object.fromEntries(Object.entries(raw.standingGraph as Record<string,Doc>).map(([id,r]) =>
      [id,{...r,targetEntityId:id,summary:tighten(r.summary),updatedAtTurnSeq:c.seq}]));
    const payload = {...raw,coreConvictions:unique(raw.coreConvictions),scarsAndTraumas:unique(raw.scarsAndTraumas),
      instinctiveReflexes:unique(raw.instinctiveReflexes),standingGraph:graph};
    if (!kernelValidators.tier3GeologicalSelf.check({...payload,actorId:actor,pendingGrowthProposals:[]})) {
      throw new Error("Invalid consolidated Tier 3");
    }
    const previous = {seatTier:self.seat_tier,ensembleGroupId:self.ensemble_group_id,understudyMode:self.understudy_mode,
      castLineTrusted:self.cast_line_trusted,payloadJsonb:raw,updatedAtTurnSeq:original};
    const next = {...previous,payloadJsonb:payload,updatedAtTurnSeq:c.seq};
    await tx`UPDATE rpe_v5.rpe_cast_tier3_self SET payload_jsonb=${json(tx,payload)},updated_at_turn_seq=${c.seq}
      WHERE actor_id=${actor} AND branch_id=${b}`;
    await journal(tx,c,"mind.tier3",{actorId:actor,previous},{actorId:actor,next},[actor]);
  }
  const after = {actorId:actor,upgradedTier1Slots:upgraded,consolidatedMemories:Number(merged.n)};
  return {...after,receipt:await journal(tx,c,"v4.crystallize",null,after,[actor])};
}

export const crystallizeLegacyMinds = defineAsyncOp({
  name:"crystallizeLegacyMinds",plane:"worker-terminal",moduleUrl:import.meta.url,
  timeoutMs:600_000,memoryBudgetMiB:512,maxInputBytes:64*1024,inputSchema:obj(editKeys),
  async fn(ctx,q) {
    await using pool = new AsyncDisposableHandle(createPostgresPool(q.connectionUrl,{max:1}),s => s.end({timeout:1}));
    return await pool.value.begin(async tx => {
      await lockBranch(tx,q);
      const result = {processedActors:0,upgradedTier1Slots:0,consolidatedMemories:0,receipts:[] as string[]};
      let cursor = "", cut: Awaited<ReturnType<typeof edit>> | undefined;
      for (;;) {
        const actors = await tx`SELECT k.after_slice->>'actorId' AS actor,k.turn_seq FROM rpe_v5.rpe_kernel_receipt k
          WHERE k.world_id=${q.worldId} AND k.branch_id=${q.branchId} AND k.op_kind='v4.cast'
            AND k.after_slice->>'actorId'>${cursor} AND NOT EXISTS (
              SELECT 1 FROM rpe_v5.rpe_kernel_receipt done WHERE done.world_id=k.world_id AND done.branch_id=k.branch_id
                AND done.op_kind='v4.crystallize' AND done.target_entity_ids @> k.target_entity_ids LIMIT 1)
          ORDER BY actor LIMIT 100`;
        if (!actors.length) return result;
        cut ??= await edit(tx,q);
        for (const row of actors) {
          ctx.signal.throwIfAborted();
          cursor = row.actor;
          const update = await consolidate(tx,cut,cursor,Number(row.turn_seq));
          result.processedActors++;
          result.upgradedTier1Slots += update.upgradedTier1Slots;
          result.consolidatedMemories += update.consolidatedMemories;
          result.receipts.push(update.receipt);
        }
      }
    });
  },
});
