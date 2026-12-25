// CORE §§2.1, 5, 10.1, 13.1, API ch. 11 #10. Distill imported memories on
// first scene entry or by explicit request, preserving the character's own edits.
import { obj } from "@earendil-works/pi-schema";
import { createPostgresPool } from "rp-harness";
import { AsyncDisposableHandle, defineAsyncOp } from "../../supervisor";
import { effective, json, lineage, readCut, type BranchKey, type Cut, type Database } from "../cow/read";
import { lockBranch } from "../cow/write";
import { edit, editKeys, journal } from "./edit";
import type { Doc, Tx } from "./staging";

const tighten = (s: string) => s.trim().replace(/\s+/g," ");
const unique = (values: string[]) => [...new Set(values.map(tighten).filter(Boolean))];

function workingSlots(source:Doc[]) {
  const seen=new Set<string>(),slots:Doc[]=[];
  for (const slot of source) {
    const text=tighten(slot.text),key=JSON.stringify([slot.kind,text]);
    if (!text || seen.has(key)) continue;
    seen.add(key);
    slots.push({...slot,text,slotIndex:slots.length+1});
    if (slots.length===12) break;
  }
  return slots;
}

interface Scene extends BranchKey {
  realityId:string;
  placeIds:readonly string[];
  actorIds:readonly string[];
}

// Resolve memory edits once per scene seat (s), including strikes made on
// a fork. Keep the source episode, its date and its provenance intact.
function ingested(tx:Tx,cut:Cut) {
  return tx`SELECT e.episode_id,e.literary_turn_seq,coalesce(m.state->>'subjectiveText',e.summary_md) AS summary_md,
      coalesce(m.state->>'retention',e.retention) AS retention
    FROM slices l JOIN rpe_v5.rpe_cast_episode e ON e.branch_id=l.branch_id AND e.state_seq<=l.max_seq
    LEFT JOIN LATERAL (
      SELECT DISTINCT ON (r.after_slice->>'id') (r.after_slice->>'id')::uuid AS episode_id,r.after_slice->'next' AS state
      FROM slices x JOIN rpe_v5.rpe_kernel_receipt r
        ON r.branch_id=x.branch_id AND r.state_seq<=x.max_seq
      WHERE r.world_id=${cut.worldId} AND r.op_kind='mind.memory' AND r.after_slice ? 'id'
        AND r.target_entity_ids @> ARRAY[s.actor_id]
        AND NOT EXISTS (SELECT FROM rpe_v5.rpe_kernel_receipt undo
          WHERE undo.receipt_id=r.superseded_by_receipt_id AND undo.state_seq<=x.max_seq)
      ORDER BY r.after_slice->>'id',x.ord DESC,r.state_seq DESC,r.created_at DESC
    ) m ON m.episode_id=e.episode_id
    WHERE e.world_id=${cut.worldId} AND e.reality_id=${cut.realityId} AND e.actor_id=s.actor_id
      AND e.mode='ingested' AND e.retcon_disposition IS DISTINCT FROM 'excised'
      AND (e.retcon_fence_id IS NULL OR e.retcon_disposition='permitted_character_error' AND NOT EXISTS (
        SELECT FROM rpe_v5.rpe_cast_episode source WHERE source.episode_id=e.source_episode_id AND source.actor_id=e.actor_id))
      AND (e.struck_at_state_seq IS NULL OR e.struck_at_state_seq>l.max_seq)
      AND m.state->>'struck' IS DISTINCT FROM 'true' AND m.state->>'struckAtStateSeq' IS NULL`;
}

// The scene shares one branch revision. An empty or previously distilled
// scene does not advance either clock. Only slot data leaves PostgreSQL.
export async function crystallizeActorsForScene(sql:Database,scene:Scene) {
  const {worldId,branchId,realityId,actorIds,placeIds}=scene;
  if (!actorIds.length && !placeIds.length) return;
  async function run(tx:Tx) {
    await lockBranch(tx,scene);
    const cut=await readCut(tx,{worldId,branchId});
    if (cut.realityId!==realityId) throw new Error("Scene reality changed");
    const people=cut.parentBranchId ? effective(tx,cut,{kind:"person"}) :
      tx`SELECT entity_id,place_id FROM rpe_v5.rpe_kernel_head_ptr WHERE world_id=${worldId}
        AND branch_id=${branchId} AND reality_id=${realityId} AND kind='person' AND NOT deleted`;
    const ids=[...new Set(actorIds)];
    let cursor="", revision:Awaited<ReturnType<typeof edit>>|undefined;
    for (;;) {
      const seats=await tx`WITH slices AS (${lineage(tx,cut)}), scene AS (
          SELECT unnest(${ids}::text[]) AS actor_id
          ${placeIds.length ? tx`UNION SELECT entity_id FROM (${people}) p WHERE p.place_id=ANY(${placeIds}::text[])` : tx``}
        )
        SELECT s.actor_id,s.branch_id,s.state_seq,s.working_slots FROM scene a CROSS JOIN LATERAL (
          SELECT latest.* FROM slices l CROSS JOIN LATERAL (
            SELECT v.actor_id,v.branch_id,v.state_seq,v.working_slots,v.deleted,v.crystallized_at_state_seq
            FROM rpe_v5.rpe_cast_seat_config v WHERE v.world_id=${worldId} AND v.branch_id=l.branch_id
              AND v.actor_id=a.actor_id AND v.state_seq<=l.max_seq ORDER BY v.state_seq DESC LIMIT 1
          ) latest ORDER BY l.ord DESC LIMIT 1
        ) s WHERE a.actor_id>${cursor} AND NOT s.deleted AND s.crystallized_at_state_seq IS NULL
          AND EXISTS (${ingested(tx,cut)}) ORDER BY a.actor_id LIMIT 100`;
      if (!seats.length) return revision?.seq;
      revision ??= await edit(tx,{worldId,branchId,expectedHeadSeq:cut.seq});
      const {seq,clock,sovereigntyProfile}=revision;
      const page=seats.map(s=>({...s,working_slots:workingSlots(s.working_slots)}));
      await tx`WITH slices AS (${lineage(tx,cut)}), stamped AS (
          INSERT INTO rpe_v5.rpe_cast_seat_config
          SELECT updated.* FROM jsonb_to_recordset(${json(tx,page)}) p(actor_id text,branch_id text,state_seq bigint,working_slots jsonb)
          JOIN rpe_v5.rpe_cast_seat_config v USING(actor_id,branch_id,state_seq)
          CROSS JOIN LATERAL jsonb_populate_record(v,jsonb_build_object('branch_id',${branchId}::text,'state_seq',${seq}::bigint,
            'crystallized_at_state_seq',${seq}::bigint,'working_slots',p.working_slots)) updated
          WHERE v.world_id=${worldId} RETURNING actor_id,working_slots,gen_random_uuid() AS receipt_id
        ), promoted AS (
          INSERT INTO rpe_v5.rpe_cast_belief(belief_rev_id,world_id,branch_id,reality_id,actor_id,subject_kind,
            subject_id,claim_facet,state_seq,literary_turn_seq,stance,claim_md,confidence_bps,epistemic_mode,supporting_episode_ids)
          SELECT gen_random_uuid(),${worldId},${branchId},${realityId},s.actor_id,'person',s.actor_id,'memory:'||e.episode_id::text,
            ${seq},e.literary_turn_seq,'suspects',e.summary_md,5000,'inferred',ARRAY[e.episode_id]
          FROM stamped s CROSS JOIN LATERAL (${ingested(tx,cut)}) e WHERE e.retention IN ('scar','oath')
          RETURNING actor_id
        )
        INSERT INTO rpe_v5.rpe_kernel_receipt(receipt_id,world_id,branch_id,reality_id,state_seq,take_id,world_clock_ms,
          actor_seat,op_kind,target_entity_ids,before_slice,after_slice,worded_summary,sovereignty_snapshot,created_at)
        SELECT s.receipt_id,${worldId},${branchId},${realityId},${seq},s.receipt_id::text,${clock},'Keeper','v4.crystallize',
          ARRAY[s.actor_id],'null'::jsonb,jsonb_build_object('actorId',s.actor_id,'upgradedTier1Slots',jsonb_array_length(s.working_slots),
            'promotedBeliefs',coalesce(p.n,0)),'v4.crystallize',${json(tx,sovereigntyProfile)},${Date.now()}
        FROM stamped s LEFT JOIN (SELECT actor_id,count(*) n FROM promoted GROUP BY actor_id) p USING(actor_id)`;
      if (seats.length<100) return seq;
      cursor=seats.at(-1)!.actor_id;
    }
  }
  return "savepoint" in sql ? run(sql) : sql.begin(run);
}

async function consolidate(tx: Tx, c: Awaited<ReturnType<typeof edit>>, actor: string, original: number) {
  const {branchId:b,worldId:w} = c;
  const [seat]=await tx`select * from rpe_v5.rpe_cast_seat_config where world_id=${w} and branch_id=${b}
    and actor_id=${actor} order by state_seq desc limit 1`;
  let upgraded=0, consolidated=0;
  if (seat && !seat.deleted && !seat.crystallized_at_state_seq && Number(seat.state_seq)===original) {
    const slots=workingSlots(seat.working_slots);
    upgraded=slots.length;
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
