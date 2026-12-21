// CORE §§5,13.1, API ch. 11 #10. Consolidate only imported versions. Changes
// after the migration and every non-migrated character belong to their authors.
import { obj } from "@earendil-works/pi-schema";
import { createPostgresPool } from "rp-harness";
import { AsyncDisposableHandle, defineAsyncOp } from "../../supervisor";
import { json } from "../cow/read";
import { lockBranch } from "../cow/write";
import { edit, editKeys, journal } from "./edit";
import type { Doc, Tx } from "./staging";

const tighten = (s: string) => s.trim().replace(/\s+/g," ");
const unique = (values: string[]) => [...new Set(values.map(tighten).filter(Boolean))];

async function consolidate(tx: Tx, c: Awaited<ReturnType<typeof edit>>, actor: string, original: number) {
  const {branchId:b,worldId:w} = c;
  const [seat]=await tx`select * from rpe_v5.rpe_cast_seat_config where world_id=${w} and branch_id=${b}
    and actor_id=${actor} order by state_seq desc limit 1`;
  let upgraded=0, consolidated=0;
  if (seat && !seat.deleted && !seat.crystallized_at_state_seq && Number(seat.state_seq)===original) {
    const seen=new Set<string>(),slots:Doc[]=[];
    for (const slot of seat.working_slots) {
      const text=tighten(slot.text),key=JSON.stringify([slot.kind,text]);
      if (!text || seen.has(key)) continue;
      seen.add(key);
      slots.push({...slot,text,slotIndex:slots.length+1});
      upgraded++;
    }
    const raw=seat.geological_self;
    const self={...raw,coreConvictions:unique(raw.coreConvictions),scarsAndTraumas:unique(raw.scarsAndTraumas),
      instinctiveReflexes:unique(raw.instinctiveReflexes)};
    await tx`insert into rpe_v5.rpe_cast_seat_config select (jsonb_populate_record(null::rpe_v5.rpe_cast_seat_config,
      ${json(tx,{...seat,state_seq:c.seq,crystallized_at_state_seq:c.seq,working_slots:slots,geological_self:self})})).* limit 1`;
    // Retain the original episode and its provenance. Strike only exact duplicates.
    const [merged]=await tx`with ranked as (select episode_id,row_number() over(partition by reality_id,summary_md,
      literary_turn_seq,world_clock_ms,undated,retention,agenda_lens,emotional_charge,source_receipt_ids,
      entity_refs,place_id order by episode_id) n from rpe_v5.rpe_cast_episode
      where world_id=${w} and branch_id=${b} and actor_id=${actor} and state_seq=${original}
        and mode='ingested' and struck_at_state_seq is null),
      marked as (update rpe_v5.rpe_cast_episode e set struck_at_state_seq=${c.seq} from ranked r
        where e.episode_id=r.episode_id and r.n>1 returning e.episode_id)
      select count(*)::int n from marked`;
    consolidated=merged.n;
    await tx`insert into rpe_v5.rpe_cast_belief(belief_rev_id,world_id,branch_id,reality_id,actor_id,subject_kind,
      subject_id,claim_facet,state_seq,literary_turn_seq,stance,claim_md,confidence_bps,epistemic_mode,supporting_episode_ids)
      select gen_random_uuid(),world_id,branch_id,reality_id,actor_id,'person',actor_id,'memory:'||episode_id::text,
        ${c.seq},literary_turn_seq,'suspects',summary_md,5000,'inferred',array[episode_id] from rpe_v5.rpe_cast_episode
      where world_id=${w} and branch_id=${b} and actor_id=${actor} and state_seq=${original}
        and mode='ingested' and struck_at_state_seq is null and retention in ('scar','oath')`;
  }
  const after = {actorId:actor,upgradedTier1Slots:upgraded,consolidatedMemories:consolidated};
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
        const actors = await tx`SELECT k.after_slice->>'actorId' AS actor,k.state_seq FROM rpe_v5.rpe_kernel_receipt k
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
          const update = await consolidate(tx,cut,cursor,Number(row.state_seq));
          result.processedActors++;
          result.upgradedTier1Slots += update.upgradedTier1Slots;
          result.consolidatedMemories += update.consolidatedMemories;
          result.receipts.push(update.receipt);
        }
      }
    });
  },
});
