// CORE §§2.1, 6.2 and API ch. 3. Sparse takes share their locked prefix, causal replay never rewrites it.
import type { Sql, TransactionSql } from "postgres";
import { kernelValidators, type SwipeMode } from "../../kernel/types";
import { deriveDeterministicSeed, Xoshiro128StarStar } from "../../kernel/sovereignty/prng";
import { advance } from "../../kernel/cow/write";
import { clearBranch } from "../../kernel/cow";
import { readCut, realityAt, slicesAt } from "../../kernel/cow/read";
import { accrueLivedTime } from "../../kernel/realities";
import { branchTables } from "../../kernel/ddl/registry";
import { lineage, transition } from "../../minds/tiers/access";
import { mergedBeatPoints } from "../company/checkpoints";
import { belief,beliefRows,commitBelief } from "../../minds/tiers/beliefs";
import { turnWindow } from "./steward";
import { undoTurnDeletion } from "./undo";
import { archiveFromTurn } from "./truncate";
import { preflightSwipe } from "./causal";
import { projectWitnesses } from "../phase-a/spatial";
import { beatAudience, json } from "../phase-a/store";
import { carryProse } from "../phase-a/draft";
import { extractAndStripThoughtSpans, extractProseArtifactsAndSpeakers, type CastSpeaker } from "../prose";
import { beatSlice, insertTake, localizeTurn, lockBranch, problem, receipt, setClock, storeBeat, storedBeats, takeAt, visibleTurn, witness,
  type Beat, type Data, type StoredBeat, type Take, type TakeRef, type TurnRef, type Witness } from "../phase-a/store";
import { clearBeatIndex } from "../promises/clerk";
import { commitRetellFilings } from "../company";
import { swipeScope, type SwipeScope } from "../company/retell";

interface EditRef extends TurnRef { takeId?: string; signal?: AbortSignal; expectedHeadSeq: number; cast?: readonly CastSpeaker[] }
export interface Rewrite {
  beats: readonly Beat[];
  outcomes?: Data;
}
interface Revision extends EditRef {
  fromBeatIndex?: number;
  instructions?: string;
  editedProse?: string;
  previewOnly?: boolean;
  replacement?: readonly Beat[];
  write?: (instructions: string, fromBeatIndex: number,takeId:string) => Promise<readonly Beat[]>;
}
interface Swipe extends EditRef {
  mode: SwipeMode;
  preserveStewardEdits?:boolean;
  feedback?: string;
  forceProseOnly?:boolean;
  play: (plan: {
    takeId:string;
    asOfStateSeq?:number;
    lockedReceipts?:Awaited<ReturnType<typeof preflightSwipe>>["locks"];
    mode: "play_carry" | "afresh"; outcomes?: Data; rng?: Xoshiro128StarStar; seed: string;
    feedback: readonly string[]; priorAttempts: readonly string[]; baseTurnSeq: number; outlineId?: string;
    readAttempt: (takeId: string, afterBeatIndex?: number) => Promise<readonly { beatIndex: number; prose: string }[]>;
  }) => Promise<Rewrite>;
}

async function checkBase(tx: TransactionSql, ref: EditRef, prior: Take, latest = false) {
  const head = await lockBranch(tx, ref, ref.expectedHeadSeq);
  if (latest && ref.turnSeq !== head.lastTurnSeq) throw problem("head_seq_conflict",409);
  const current = await takeAt(tx,ref);
  if (current.take_id !== prior.take_id || current.provenance.revision !== prior.provenance.revision)
    throw problem("head_seq_conflict",409);
  await localizeTurn(tx,ref,current);
  return { ...head, stateSeq:(await advance(tx,{ ...ref,actorSeat:"owner" })).seq };
}

async function position(tx: TransactionSql, ref: TurnRef, lastTurnSeq: number) {
  if (ref.turnSeq === lastTurnSeq) return { historical: false, downstreamTurns: 0 };
  const [row] = await tx`WITH ${lineage(tx,ref)} SELECT count(DISTINCT c.turn_seq)::int AS n
    FROM lineage l JOIN rpe_v5.rpe_chronicle_turn c ON ${visibleTurn(tx)}
    WHERE c.turn_seq>${ref.turnSeq} AND c.turn_seq<=${lastTurnSeq} LIMIT 1`;
  return { historical: ref.turnSeq < lastTurnSeq, downstreamTurns: row.n as number };
}

async function activate(tx: TransactionSql, target: TakeRef, situation: string, head: number, reopenFrom?:number, installed=true) {
  const { worldId, branchId, turnSeq, takeId } = target;
  const [previous]=await tx`select active_take_id,path_epoch from rpe_v5.rpe_chronicle_turn
    where world_id=${worldId} and branch_id=${branchId} and turn_seq=${turnSeq} for update`;
  // insertTake installs the epoch and local Another Telling rows. Only an
  // explicit selection of an existing take still needs an epoch bump here.
  const [current]=await tx`UPDATE rpe_v5.rpe_chronicle_turn SET path_epoch=path_epoch+${installed ? 0 : 1},active_take_id=${takeId},phase_b2_status='pending',
      committed_state_seq=(SELECT post_turn_state_seq FROM rpe_v5.rpe_chronicle_take
        WHERE world_id=${worldId} AND branch_id=${branchId} AND turn_seq=${turnSeq} AND take_id=${takeId}),
      phase_b1_status=CASE WHEN turn_seq=${head} THEN 'pending' ELSE phase_b1_status END,
      situations=array_append(array_remove(situations,${situation}),${situation})
    WHERE world_id=${worldId} AND branch_id=${branchId} AND turn_seq=${turnSeq} returning path_epoch`;
  await tx`update rpe_v5.rpe_chronicle_take set path_epoch=${current.path_epoch},
    provenance=(provenance-'settledStateSeq'-'settlementConflict')||jsonb_build_object('settlementStage',${turnSeq===head?"clerk":"keeper"}::text)
    where world_id=${worldId} and branch_id=${branchId} and turn_seq=${turnSeq} and take_id=${takeId}`;
  // Fence old paused and faulted owners as well as still-beating workers.
  await tx`update rpe_v5.rpe_structural_claim_lease set holder_status='active',expires_at=0,lease_epoch=lease_epoch+1
    where world_id=${worldId} and branch_id=${branchId} and holder_stage in ('clerk','keeper','castlife')
      and starts_with(holder_run_id,${branchId+":"+turnSeq+":"})
      and not starts_with(holder_run_id,${branchId+":"+turnSeq+":"+takeId+":e"+current.path_epoch+":"})`;
  // A selection restores that take's ledger. A rewrite inherits the prefix and
  // reopens only its suffix. Keep receipts as evidence against double posting.
  const source=reopenFrom===undefined ? takeId : previous.active_take_id;
  const reopen=tx`p.beat_index>=${reopenFrom ?? null}::int and p.status<>'superseded'`;
  // The checkpoint installer clears patches on local rows. Carry the
  // delivery receipt forward from the old take before consuming those rows.
  if (installed && situation==="swipe" && reopenFrom===0) await tx`
    with prior as (
      select distinct on (p.promise_id) p.promise_id,p.patches_jsonb->-1->>'receiptId' delivery
      from rpe_v5.rpe_promise_ledger p where p.world_id=${worldId} and p.branch_id=${branchId}
        and p.literary_turn_seq=${turnSeq} and p.take_id=${previous.active_take_id}
      order by p.promise_id,p.state_seq desc)
    update rpe_v5.rpe_promise_ledger d set spec_jsonb=d.spec_jsonb||jsonb_build_object('priorPostingReceiptId',p.delivery)
    from prior p,rpe_v5.rpe_branch b where d.world_id=${worldId} and d.branch_id=${branchId} and d.take_id=${takeId}
      and d.literary_turn_seq=${turnSeq} and d.promise_id=p.promise_id and d.path_epoch=${current.path_epoch}
      and b.world_id=d.world_id and b.branch_id=d.branch_id and d.state_seq=b.head_seq
      and d.reconciliation_unit_key is not null and p.delivery is not null`;
  // Inherited promises and partial revisions have no installed local row.
  await tx`with ${lineage(tx,target)}, latest as (
    select distinct on (d.promise_id) d.promise_id,d.state_seq,d.branch_id from lineage l
      join rpe_v5.rpe_promise_ledger d on d.world_id=l.wid and d.branch_id=l.bid and d.state_seq<=l.cap
      where d.literary_turn_seq=${turnSeq} and d.take_id=${source}
      order by d.promise_id,l.hop desc,d.state_seq desc)
    insert into rpe_v5.rpe_promise_ledger
    select (jsonb_populate_record(p,jsonb_build_object('path_epoch',${current.path_epoch}::int,
      'take_id',${takeId}::text,'branch_id',${branchId}::text,'state_seq',b.head_seq,'created_at',${Date.now()}::bigint,
      'patches_jsonb',case when ${reopen} then '[]'::jsonb else p.patches_jsonb end,
      'prose_additions_md',case when ${reopen} then '' else p.prose_additions_md end,
      'landed_otherwise_jsonb',case when ${reopen} then null else p.landed_otherwise_jsonb end,
      'settled_at_state_seq',case when ${reopen} then null else p.settled_at_state_seq end,
      'spec_jsonb',case when ${reopen} and p.reconciliation_unit_key is not null
        and p.patches_jsonb->-1 ? 'receiptId' then p.spec_jsonb||jsonb_build_object(
          'priorPostingReceiptId',p.patches_jsonb->-1->>'receiptId') else p.spec_jsonb end,
      'status',case when ${reopen} or p.status='claimed' then 'promised' else p.status end))).*
    from latest d join rpe_v5.rpe_promise_ledger p using(branch_id,promise_id,state_seq)
      join rpe_v5.rpe_branch b on b.world_id=p.world_id and b.branch_id=${branchId}
    where p.world_id=${worldId} and not p.deleted and not exists (
      select from rpe_v5.rpe_promise_ledger installed where installed.world_id=b.world_id and installed.branch_id=b.branch_id
        and installed.promise_id=p.promise_id and installed.state_seq=b.head_seq and installed.take_id=${takeId})`;
  await clearBeatIndex(tx,target);
  if (turnSeq < head) {
    // Repoint each downstream causal link to the selected predecessor. Existing
    // rolls and prose remain authoritative. Invalidate in-flight B2 snapshots.
    await tx`WITH ${lineage(tx,target)}, selected AS (
      SELECT DISTINCT ON (c.turn_seq) c.turn_seq,c.active_take_id
      FROM lineage l JOIN rpe_v5.rpe_chronicle_turn c ON ${visibleTurn(tx)}
      WHERE c.turn_seq BETWEEN ${turnSeq} AND ${head} ORDER BY c.turn_seq,l.hop DESC LIMIT ${head-turnSeq+1}
    ), links AS (
      SELECT turn_seq,active_take_id,lag(active_take_id) OVER(ORDER BY turn_seq) AS previous
      FROM selected ORDER BY turn_seq LIMIT ${head-turnSeq+1}
    ) UPDATE rpe_v5.rpe_chronicle_take k SET provenance=k.provenance || jsonb_build_object(
        'previousTakeId',links.previous,'rebasedFrom',${turnSeq}::bigint,'revision',coalesce((k.provenance->>'revision')::int,0)+1)
      FROM links WHERE k.world_id=${worldId} AND k.branch_id=${branchId} AND k.turn_seq=links.turn_seq
        AND k.take_id=links.active_take_id AND links.turn_seq>${turnSeq}`;
    // Downstream prose and search rows did not change. Preserve completed
    // consolidation and leave pending/faulted rows retryable on the new base.
  }
}

// The immutable source index finds candidates. A branch-local receipt drops
// just the retracted links and strikes an episode when no evidence remains.
export async function detachMemories(tx: TransactionSql, ref: TurnRef, ids: string[]) {
  if (!ids.length) return;
  const { worldId, branchId } = ref;
  const strikes=await tx`WITH ${lineage(tx,ref)}, candidates AS (
      SELECT e.episode_id,e.actor_id,e.reality_id,e.world_clock_ms,coalesce(revision.state,'{}'::jsonb) AS prior,
        CASE WHEN revision.state ? 'sourceReceiptIds' THEN ARRAY(SELECT jsonb_array_elements_text(
          revision.state->'sourceReceiptIds')::uuid) ELSE e.source_receipt_ids END AS sources
      FROM lineage l JOIN rpe_v5.rpe_cast_episode e ON e.world_id=l.wid AND e.branch_id=l.bid AND e.state_seq<=l.cap
      ${transition(tx,"memory",tx`e.episode_id`,tx`e.actor_id`)}
      WHERE e.source_receipt_ids && ${ids}::uuid[] AND revision.state->>'struck' IS DISTINCT FROM 'true'
        AND (e.struck_at_state_seq IS NULL OR e.struck_at_state_seq>l.cap)
    ), remaining AS (
      SELECT c.*,ARRAY(SELECT id FROM unnest(c.sources) id WHERE id<>ALL(${ids}::uuid[])) AS kept
        FROM candidates c WHERE sources && ${ids}::uuid[]
    )
    INSERT INTO rpe_v5.rpe_kernel_receipt(receipt_id,world_id,branch_id,reality_id,state_seq,literary_turn_seq,
      world_clock_ms,actor_seat,op_kind,target_entity_ids,before_slice,after_slice,worded_summary,sovereignty_snapshot,created_at)
    SELECT gen_random_uuid(),b.world_id,b.branch_id,r.reality_id,b.head_seq,${ref.turnSeq},r.world_clock_ms,
      'Keeper','mind.memory',ARRAY[r.actor_id],jsonb_build_object('id',r.episode_id,'actorId',r.actor_id,'previous',r.prior),
      jsonb_build_object('id',r.episode_id,'actorId',r.actor_id,'next',r.prior || jsonb_build_object(
        'sourceReceiptIds',r.kept,'struck',cardinality(r.kept)=0)),
      'mind.memory',b.sovereignty_profile,${Date.now()} FROM remaining r CROSS JOIN rpe_v5.rpe_branch b
    WHERE b.world_id=${worldId} AND b.branch_id=${branchId}
    RETURNING after_slice->>'id' id,after_slice->>'actorId' actor_id,reality_id,state_seq,after_slice#>>'{next,struck}' struck`;
  for (const group of Map.groupBy(strikes.filter(r=>r.struck==="true"),r=>JSON.stringify([r.reality_id,r.actor_id])).values()) {
    const {actor_id:actorId,reality_id:realityId,state_seq:seq}=group[0];
    const key={...ref,actorId,realityId,callerRole:"Keeper" as const,literaryTurnSeq:ref.turnSeq};
    const lost=group.map(r=>r.id);
    await tx`UPDATE rpe_v5.rpe_cast_episode SET struck_at_state_seq=${seq} WHERE world_id=${worldId}
      AND branch_id=${branchId} AND actor_id=${actorId} AND episode_id=ANY(${lost}::uuid[]) AND enacted_by_self`;
    // Seek supports through the episode index, then resolve the winning
    // revision before cutting a link. Never resurrect an overridden belief.
    for (;;) {
      const linked=await tx`WITH ${lineage(tx,key)}, affected AS (
        SELECT DISTINCT subject_kind,subject_id,claim_facet FROM lineage l JOIN rpe_v5.rpe_cast_belief b
          ON b.world_id=l.wid AND b.branch_id=l.bid AND b.state_seq<=l.cap
        WHERE b.actor_id=${actorId} AND b.reality_id=${realityId} AND supporting_episode_ids && ${lost}::uuid[])
        SELECT current.* FROM affected a CROSS JOIN LATERAL
          (${beliefRows(tx,tx`${actorId}`,tx`(b.subject_kind,b.subject_id,b.claim_facet)=(a.subject_kind,a.subject_id,a.claim_facet)`)}) current
        WHERE current.supporting_episode_ids && ${lost}::uuid[] LIMIT 100`;
      for (const row of linked) {
        const prior=belief(row,branchId,true);
        const supportingEpisodeIds=prior.supportingEpisodeIds.filter(id=>!lost.includes(id));
        await commitBelief(tx,key,prior,{...prior,beliefRevId:crypto.randomUUID(),stateSeq:Number(seq),
          literaryTurnSeq:ref.turnSeq,supportingEpisodeIds,deleted:!supportingEpisodeIds.length});
      }
      if (linked.length<100) break;
    }
  }
}

async function syncLived(tx: TransactionSql, ref: TakeRef, previous: Take, from: number) {
  const { worldId, branchId, turnSeq, takeId } = ref;
  // Reproject at the original cut before retiring any old evidence. The old
  // clarity is a ceiling even if a door has since opened or the speaker moved.
  let cursor=from-1;
  for (;;) {
    const page: Array<StoredBeat & {heard:Witness[]}> =await tx`WITH ${lineage(tx,ref)},
      old AS (${storedBeats(tx,ref,turnSeq,previous.take_id)}), current AS (${storedBeats(tx,ref,turnSeq,takeId)})
      SELECT c.*,coalesce((SELECT jsonb_agg(jsonb_build_object('actorId',i.actor_id,'clarity',i.clarity,
        'perceivedText',i.perceived_text)) FROM lineage l JOIN rpe_v5.rpe_cast_sensory_inbox i
        ON i.world_id=l.wid AND i.branch_id=l.bid AND i.state_seq<=l.cap
        WHERE i.source_receipt_id=ANY(o.receipt_ids) AND i.literary_turn_seq=${turnSeq}),'[]') heard
      FROM current c LEFT JOIN old o USING(beat_index)
      WHERE c.beat_index>${cursor} AND c.receipt_ids IS DISTINCT FROM o.receipt_ids ORDER BY c.beat_index LIMIT 32`;
    for (const row of page) {
      const beat:Beat={prose:extractAndStripThoughtSpans(row.prose_literal).publicProse,authorSeatId:"narrator",
        placeId:row.place_id ?? undefined,partName:row.part_name,speakerSpans:row.speaker_spans,artifacts:row.artifacts_jsonb,
        sceneFocalizerActorId:row.scene_focalizer_actor_id ?? undefined};
      const projected=await projectWitnesses(tx,ref,beat,Number(previous.post_turn_state_seq));
      const heard=new Map(projected.map(w=>[w.actorId,w]));
      for (const old of row.place_id ? row.heard : []) {
        const next=heard.get(old.actorId);
        if (next && old.clarity!=="clear" && next.clarity==="clear") heard.set(old.actorId,old);
      }
      const stored=await tx`WITH ${lineage(tx,ref)} SELECT i.actor_id,i.clarity,i.perceived_text
        FROM lineage l JOIN rpe_v5.rpe_cast_sensory_inbox i ON i.world_id=l.wid AND i.branch_id=l.bid
        AND i.state_seq<=l.cap WHERE i.source_receipt_id=${row.receipt_ids[0]} LIMIT 201`;
      if (stored.length>200) throw problem("conflicts_unresolved",409);
      const existing=new Set(stored.map(w=>w.actor_id));
      for (const w of stored) heard.set(w.actor_id,{actorId:w.actor_id,clarity:w.clarity,perceivedText:w.perceived_text});
      for (const w of heard.values()) if (!existing.has(w.actorId))
        await witness(tx,ref,row.reality_id,row.beat_index,row.receipt_ids[0],w);
      beat.witnesses=[...heard.values()];
      await tx`UPDATE rpe_v5.rpe_chronicle_beat SET membrane_acl=${json(tx,beatAudience(beat))}
        WHERE world_id=${worldId} AND branch_id=${branchId} AND turn_seq=${turnSeq} AND take_id=${takeId}
          AND beat_index=${row.beat_index}`;
    }
    if (page.length<32) break;
    cursor=page.at(-1)!.beat_index;
  }
  // Only a changed, formerly observed beat gets a passive turn:lived update.
  // Never upgrade a muffled witness to the full prose of the replacement.
  // The statement snapshot sees the original witnesses before removedLocal.
  const [dropped] = await tx<{ ids: string[] | null }[]>`
    WITH ${lineage(tx,ref)}, old AS (${storedBeats(tx,ref,turnSeq,previous.take_id)}), current AS (${storedBeats(tx,ref,turnSeq,takeId)}),
    delta AS MATERIALIZED (
      SELECT o.*,c.receipt_ids[1] AS replacement,c.prose_literal AS prose,gen_random_uuid() AS drop_id
      FROM old o LEFT JOIN current c USING(beat_index)
      WHERE o.beat_index>=${from} AND o.receipt_ids IS DISTINCT FROM c.receipt_ids
    ), drops AS (
      INSERT INTO rpe_v5.rpe_kernel_receipt(receipt_id,world_id,branch_id,reality_id,state_seq,literary_turn_seq,take_id,
        beat_index,world_clock_ms,actor_seat,op_kind,before_slice,after_slice,worded_summary,sovereignty_snapshot,created_at)
      SELECT d.drop_id,d.world_id,d.branch_id,d.reality_id,b.head_seq,d.turn_seq,${takeId},d.beat_index,d.world_clock_ms,
        'Keeper','revision_drop',jsonb_build_object('receiptIds',d.receipt_ids),
        jsonb_build_object('replacement',d.replacement,'wake',false),d.part_name,b.sovereignty_profile,${Date.now()}
      FROM delta d JOIN rpe_v5.rpe_branch b USING(world_id,branch_id)
    ), removedLocal AS (
      DELETE FROM rpe_v5.rpe_cast_sensory_inbox i USING delta d
      WHERE i.world_id=d.world_id AND i.branch_id=d.branch_id AND i.literary_turn_seq=d.turn_seq AND i.source_receipt_id=ANY(d.receipt_ids)
    ), removed AS (
      SELECT i.actor_id,i.reality_id,i.beat_index,i.clarity,i.perceived_text
      FROM lineage l JOIN rpe_v5.rpe_cast_sensory_inbox i ON i.world_id=l.wid AND i.branch_id=l.bid AND i.state_seq<=l.cap
        JOIN delta d ON i.literary_turn_seq=d.turn_seq AND i.source_receipt_id=ANY(d.receipt_ids)
    ), notices AS (
      INSERT INTO rpe_v5.rpe_kernel_receipt(receipt_id,world_id,branch_id,reality_id,state_seq,literary_turn_seq,take_id,
        beat_index,world_clock_ms,actor_seat,op_kind,target_entity_ids,before_slice,after_slice,
        worded_summary,sovereignty_snapshot,created_at)
      SELECT gen_random_uuid(),d.world_id,d.branch_id,r.reality_id,b.head_seq,d.turn_seq,${takeId},d.beat_index,d.world_clock_ms,
        'Keeper','turn:lived',ARRAY[r.actor_id],jsonb_build_object('receiptIds',d.receipt_ids),
        jsonb_build_object('replacement',d.replacement,'drop',d.drop_id,'wake',false),d.part_name,
        b.sovereignty_profile,${Date.now()} FROM removed r JOIN delta d USING(beat_index)
        JOIN rpe_v5.rpe_branch b ON b.world_id=d.world_id AND b.branch_id=d.branch_id
    ), superseded AS (
      UPDATE rpe_v5.rpe_kernel_receipt k SET superseded_by_receipt_id=d.drop_id
      FROM delta d WHERE k.world_id=${worldId} AND k.branch_id=${branchId} AND k.receipt_id=ANY(d.receipt_ids)
    ) SELECT array_agg(id) AS ids FROM delta d,unnest(d.receipt_ids) id LIMIT 1`;
  const retired = dropped.ids ?? [];
  // Off-screen work produces its own receipt, never a change to the prose.
  // Strike the linked evidence when its triggering beat is rewritten.
  let lastReceipt:string|undefined;
  for (;;) {
    const page: {receipt_id:string}[]=await tx`WITH ${lineage(tx,ref)} SELECT r.receipt_id FROM lineage l
      JOIN rpe_v5.rpe_kernel_receipt r ON r.world_id=l.wid AND r.branch_id=l.bid AND r.state_seq<=l.cap
      WHERE r.take_id=${previous.take_id} AND r.literary_turn_seq=${turnSeq} AND r.op_kind='settlement.offscreen'
        AND r.beat_index>=${from} AND (${lastReceipt ?? null}::uuid IS NULL OR r.receipt_id>${lastReceipt ?? null}::uuid)
        AND NOT EXISTS(SELECT 1 FROM (${storedBeats(tx,ref,turnSeq,takeId)}) b
          JOIN (${storedBeats(tx,ref,turnSeq,previous.take_id)}) prior USING(beat_index)
          WHERE b.beat_index=r.beat_index AND b.receipt_ids=prior.receipt_ids LIMIT 1)
      ORDER BY r.receipt_id LIMIT 100`;
    retired.push(...page.map(r=>r.receipt_id));
    if (page.length<100) break;
    lastReceipt=page.at(-1)!.receipt_id;
  }
  await detachMemories(tx, ref, retired);
  if (retired.length) {
    await tx`DELETE FROM rpe_v5.rpe_search_chunk WHERE world_id=${worldId} AND branch_id=${branchId}
      AND source_kind='receipt' AND chunk_id=ANY(${retired}::uuid[])`;
    await tx`DELETE FROM rpe_v5.rpe_wiki_backlink WHERE world_id=${worldId} AND branch_id=${branchId}
      AND from_slug=ANY(${retired.map(id=>"receipt:" + id)}::text[])`;
  }
  await tx`UPDATE rpe_v5.rpe_kernel_receipt r SET superseded_by_receipt_id=NULL
    FROM (${storedBeats(tx,ref,turnSeq,takeId)}) b WHERE b.beat_index>=${from}
      AND r.world_id=${worldId} AND r.branch_id=${branchId}
      AND r.receipt_id=ANY(b.receipt_ids) AND r.superseded_by_receipt_id IS NOT NULL`;
  return retired.length;
}

async function writeSuffix(tx: TransactionSql, ref: TakeRef, prior: Take, from: number,
  beats: readonly Beat[], cast: readonly CastSpeaker[], kind: string, endClock=prior.provenance.endClock,anchor?:StoredBeat) {
  if (!beats.length || prior.workflow_kind === "ruling") throw problem("schema_invalid");
  const { realityId } = prior.provenance;
  for (const [offset, beat] of beats.entries()) {
    const clean = extractProseArtifactsAndSpeakers(beat.prose, cast);
    const {proseLiteral:prose,artifacts,speakerSpans}=anchor && !offset ?
      carryProse(anchor.prose_literal,anchor.artifacts_jsonb,anchor.speaker_spans,clean) :
      carryProse(beat.prose,beat.artifacts ?? [],beat.speakerSpans ?? [],clean);
    if (!prose.trim() && !artifacts.length || extractAndStripThoughtSpans(prose).malformed) throw problem("schema_invalid");
    await storeBeat(tx,ref,{...beat,prose,artifacts},from+offset,endClock,realityId,speakerSpans,kind);
  }
}

// Only tools requiring a writable head need a CoW slice. This is the
// running take's private SQL suffix, never a second playable session.
// Its key is outside the API's worldId:branchId namespace.
async function openReplay(sql:Sql,ref:TakeRef,expectedHeadSeq:number,cutSeq:number) {
  const {worldId,branchId,turnSeq}=ref,key="!"+crypto.randomUUID();
  return sql.begin(async tx=>{
    await lockBranch(tx,ref,expectedHeadSeq);
    const cut=await readCut(tx,{worldId,branchId,asOfStateSeq:cutSeq,asOfTurnSeq:turnSeq-1});
    const {ancestry,base:snapshot}=await slicesAt(tx,cut,cutSeq);
    const label="b"+Buffer.from(key).toString("hex");
    await tx`INSERT INTO rpe_v5.rpe_branch(world_id,branch_id,parent_branch_id,fork_state_seq,fork_turn_seq,
        lineage_path,ancestry,base_snapshot_id,disposition,label,head_seq,head_turn_seq,active_reality_id,
        sovereignty_profile,story_source_mode,scene_focalizer_actor_id,vtt_turn_mode,context_horizon_turn_seq,
        rph_session_id,created_at,updated_at)
      SELECT world_id,${key},branch_id,${cutSeq},${turnSeq-1},lineage_path||${label}::ltree,
        ${json(tx,ancestry)},${snapshot},'rehearsal',${ref.takeId},${cutSeq},${turnSeq-1},${cut.realityId},
        coalesce((SELECT before_slice->'sovereignty' FROM rpe_v5.rpe_kernel_receipt
          WHERE world_id=${worldId} AND branch_id=${branchId} AND state_seq>${cutSeq}
            AND before_slice ? 'sovereignty' ORDER BY state_seq,created_at LIMIT 1),sovereignty_profile),
        story_source_mode,scene_focalizer_actor_id,vtt_turn_mode,least(context_horizon_turn_seq,${turnSeq-1}),
        rph_session_id,${Date.now()},${Date.now()}
      FROM rpe_v5.rpe_branch WHERE world_id=${worldId} AND branch_id=${branchId}`;
    return key;
  });
}

// Install only the replay's new revisions and their head pointers. Unlike
// user rehearsal promotion, the parent may itself be a rehearsal and keeps
// its own harness, grants, command receipts and structural leases.
async function installReplay(tx:TransactionSql,ref:TakeRef,key:string,preTurnStateSeq:number) {
  const {worldId,branchId,takeId,turnSeq}=ref;
  const staged=await lockBranch(tx,{worldId,branchId:key});
  const [same]=await tx`SELECT 1 FROM rpe_v5.rpe_branch s JOIN rpe_v5.rpe_branch p
    ON p.world_id=s.world_id AND p.branch_id=s.parent_branch_id AND p.rph_session_id=s.rph_session_id
    WHERE s.world_id=${worldId} AND s.branch_id=${key} AND s.label=${takeId} AND s.disposition='rehearsal'
      AND p.branch_id=${branchId} AND s.fork_state_seq=${preTurnStateSeq} AND p.head_seq=${preTurnStateSeq} LIMIT 1`;
  if (!same) throw problem("head_seq_conflict",409);
  await tx`UPDATE rpe_v5.rpe_kernel_receipt SET take_id=${takeId},literary_turn_seq=${turnSeq}
    WHERE world_id=${worldId} AND branch_id=${key} AND take_id IS NULL`;
  const {tables}=await branchTables(tx);
  for (const t of tables) {
    const name=tx.identifier("rpe_v5",t.tableName);
    const own=tx`branch_id=${key} ${t.hasWorldId ? tx`AND world_id=${worldId}` : tx``}`;
    if (t.scope==="branch_ephemeral") {
      await tx`DELETE FROM ${name} WHERE ${own}`;
      continue;
    }
    if (t.scope==="branch_head_ptr") {
      const sameKey=t.pkCols.filter(k=>k!=="branch_id").map(k=>tx`p.${tx(k)}=s.${tx(k)}`)
        .reduce((a,b)=>tx`${a} AND ${b}`);
      await tx`DELETE FROM ${name} p USING ${name} s WHERE p.branch_id=${branchId}
        AND s.branch_id=${key} AND ${sameKey}`;
    }
    await tx`UPDATE ${name} SET branch_id=${branchId} WHERE ${own}`;
  }
  await tx`DELETE FROM rpe_v5.rpe_branch WHERE world_id=${worldId} AND branch_id=${key}`;
  return staged;
}

export async function swipeTurn(sql: Sql, ask: Swipe) {
  const { worldId, branchId, turnSeq, expectedHeadSeq } = ask;
  // Admission has drained settlement and rebased the live head. Pin that
  // exact value through generation. The replay fork itself starts earlier.
  const base={worldId,branchId,turnSeq,expectedHeadSeq};
  if (!kernelValidators.swipeMode.check(ask.mode)) throw problem("schema_invalid");
  const previous = await sql.begin(async tx => {
    const head = await lockBranch(tx,base,expectedHeadSeq);
    if (turnSeq !== head.lastTurnSeq) throw problem("head_seq_conflict",409);
    const take=await takeAt(tx,base);
    take.beat_actor_entry_points=await mergedBeatPoints(tx,{...base,branchId:take.branch_id,takeId:take.take_id},take.beat_actor_entry_points);
    return take;
  });
  if (previous.workflow_kind === "ruling") throw problem("invalid_workflow");
  const target = { worldId, branchId, turnSeq, takeId: ask.takeId ?? crypto.randomUUID() };
  const carry = ask.mode === "another_telling";
  const flight=carry ? await preflightSwipe(sql,ask) : undefined;
  if (flight && !flight.compatible && !ask.forceProseOnly)
    throw Object.assign(problem("swipe_causal_conflict",409),{details:{conflicts:flight.conflicts,
      escalation:["afresh","revise_from_beat"]}});
  const seed = carry ? previous.prng_seed : String(deriveDeterministicSeed(branchId,turnSeq-1,target.takeId));
  type Attempt = { take_id: string; regeneration_feedback: string | null; created_at: string };
  const attempts: Attempt[] = [];
  for (;;) {
    const last = attempts.at(-1);
    const page = await sql<Attempt[]>`SELECT take_id,regeneration_feedback,created_at FROM rpe_v5.rpe_chronicle_take
      WHERE world_id=${worldId} AND branch_id=${previous.branch_id} AND turn_seq=${turnSeq}
        AND coalesce(nullif(post_turn_state_seq,0),${previous.post_turn_state_seq}::bigint)<=${previous.cap}
        ${last ? sql`AND (created_at,take_id)>(${last.created_at},${last.take_id})` : sql``}
      ORDER BY created_at,take_id LIMIT 100`;
    attempts.push(...page);
    if (page.length < 100) break;
  }
  const feedback: string[] = attempts.flatMap(a => a.regeneration_feedback ? [a.regeneration_feedback] : []);
  if (attempts.some(a=>a.take_id===target.takeId)) throw problem("target_changed",409);
  if (ask.feedback) feedback.push(ask.feedback);
  // Only the abandoned input and prior attempts come from the archive.
  // Tools, material and cast must all see the same curated live head.
  const preserved=!carry && ask.preserveStewardEdits!==false ? await sql.begin(async tx=>{
    const head=await lockBranch(tx,base,expectedHeadSeq);
    if (head.lastTurnSeq!==turnSeq || head.lastTurnActiveTake!==previous.take_id ||
      head.lastTurnRevision!==(previous.provenance.revision ?? 0)) throw problem("head_seq_conflict",409);
    if (!(await turnWindow(tx,base)).hasPostTurnStewardEdits) return;
    await localizeTurn(tx,base,previous);
    const undo=await archiveFromTurn(tx,{...base,preserveStewardEdits:true,replayTakeId:target.takeId});
    if (!undo.preservedStewardEdits) throw problem("head_seq_conflict",409);
    const reality=await realityAt(tx,await readCut(tx,{worldId,branchId,realityId:previous.provenance.realityId}));
    if (!reality) throw problem("not_found",404);
    return {...undo,startClock:reality.clockEpochMs};
  }) : undefined;
  const cut=preserved?.headSeq ?? Number(previous.pre_turn_state_seq);
  const startClock=preserved?.startClock ?? previous.provenance.startClock;
  const source=preserved ? {...base,branchId:preserved.undoBranchId} : base;
  let replay:Promise<string>|undefined,committed=false;
  const scope:SwipeScope={takeId:target.takeId,priorTakeId:previous.take_id,expectedHeadSeq,
    ...preserved && {priorBranchId:preserved.undoBranchId,startClock},
    ...!carry && {asOfStateSeq:cut,replayBranch:()=>replay??=openReplay(sql,target,expectedHeadSeq,cut)}};
  await using cleanup=new AsyncDisposableStack();
  cleanup.defer(async()=>{
    if (!committed && preserved) await sql.begin(async tx=>{
      await lockBranch(tx,base,expectedHeadSeq);
      if (!await undoTurnDeletion(tx,base,preserved.receiptId,true)) throw problem("target_changed",409);
    });
  });
  cleanup.defer(async()=>{
    if (committed || !scope.run) return;
    await sql`DELETE FROM rpe_v5.rpe_turn_seat_context_trace WHERE world_id=${worldId} AND branch_id=${branchId}
      AND literary_turn_seq=${turnSeq} AND take_id=${target.takeId}`;
  });
  cleanup.defer(async()=>{
    if (committed || !replay) return;
    const key=await replay;
    await sql.begin(async tx=>{
      await lockBranch(tx,{worldId,branchId:key});
      await clearBranch(tx,worldId,key);
      await tx`DELETE FROM rpe_v5.rpe_branch WHERE world_id=${worldId} AND branch_id=${key}`;
    });
  });
  cleanup.defer(async()=>{
    if (committed) return;
    // A lost COMMIT acknowledgement must not rewind an installed take.
    const [installed]=await sql`SELECT 1 FROM rpe_v5.rpe_chronicle_take WHERE world_id=${worldId}
      AND branch_id=${branchId} AND turn_seq=${turnSeq} AND take_id=${target.takeId} LIMIT 1`;
    committed=!!installed;
    if (!committed) await scope.rollback?.();
  });
  ask.signal?.throwIfAborted();
  const rewrite=await swipeScope.run(scope,()=>ask.play({ takeId:target.takeId,asOfStateSeq:scope.asOfStateSeq,
    mode: carry ? "play_carry" : "afresh", seed, feedback,lockedReceipts:flight?.locks,
    priorAttempts: attempts.map(t => t.take_id), baseTurnSeq: carry ? turnSeq : turnSeq-1,
    async readAttempt(id, after = -1) {
      if (!attempts.some(t => t.take_id === id)) throw problem("not_found",404);
      return await sql<{ beatIndex: number; prose: string }[]>`SELECT beat_index AS "beatIndex",prose_literal AS prose
        FROM (${beatSlice(sql,source,turnSeq,id)}) b WHERE beat_index>${after} ORDER BY beat_index LIMIT 100`;
    },
    ...(carry ? { outcomes: structuredClone(previous.provenance.outcomes), outlineId: previous.provenance.outlineId }
      : { rng: new Xoshiro128StarStar(BigInt(seed)) }) }));
  ask.signal?.throwIfAborted();
  const key=await replay;
  // No pooled connection or advisory lock crosses Company generation.
  const result=await sql.begin(async tx => {
    const head=preserved ? {...await lockBranch(tx,base,expectedHeadSeq),stateSeq:expectedHeadSeq+1}
      : await checkBase(tx,base,previous,true);
    if (preserved && (head.lastTurnSeq!==turnSeq-1 || !(await tx`select 1 from rpe_v5.rpe_kernel_receipt
      where world_id=${worldId} and branch_id=${branchId} and receipt_id=${preserved.receiptId}
        and superseded_by_receipt_id is null and after_slice->>'replayTakeId'=${target.takeId} limit 1`).length))
      throw problem("head_seq_conflict",409);
    await scope.run?.claims?.assertOwned(tx);
    const undo=carry ? undefined : preserved ?? await archiveFromTurn(tx,{...target,expectedHeadSeq:head.stateSeq,
      preserveStewardEdits:false,replayTakeId:target.takeId});
    ask.signal?.throwIfAborted();
    const outcomes=carry ? previous.provenance.outcomes : rewrite.outcomes;
    let endClock=startClock+(previous.provenance.endClock-previous.provenance.startClock);
    let stagedClock=false;
    if (undo) {
      if (undo.headSeq!==cut) throw problem("head_seq_conflict",409);
      const staged=key && await installReplay(tx,target,key,undo.headSeq);
      if (staged) {
        head.stateSeq=Math.max(head.stateSeq,staged.headSeq+1);
        if (staged.realityId===previous.provenance.realityId && staged.clock!==startClock) {
          endClock=staged.clock;
          stagedClock=true;
        }
      }
      const [next]=await tx`update rpe_v5.rpe_branch set head_seq=${head.stateSeq},head_turn_seq=${turnSeq},
        active_reality_id=${staged ? staged.realityId : preserved ? head.realityId : previous.provenance.realityId}
        where world_id=${worldId} and branch_id=${branchId} and head_seq=${undo.headSeq}
        returning head_seq as seq`;
      if (!next) throw problem("head_seq_conflict",409);
      await tx`INSERT INTO rpe_v5.rpe_chronicle_turn(world_id,branch_id,turn_seq,active_take_id,committed_state_seq,
        prior_committed_state_seq,workflow_kind,situations,player_input_raw,player_channels,phase_b1_status,phase_b2_status,
        bookmarked,chapter_title,created_at,path_epoch,exclude_player_input,exclude_ai_reply,send_time_leave_out)
        SELECT world_id,${branchId},turn_seq,${target.takeId},${next.seq},prior_committed_state_seq,workflow_kind,situations,
          player_input_raw,player_channels,'pending','pending',bookmarked,chapter_title,created_at,path_epoch,exclude_player_input,exclude_ai_reply,send_time_leave_out
        FROM rpe_v5.rpe_chronicle_turn WHERE world_id=${worldId} AND branch_id=${undo.undoBranchId} AND turn_seq=${turnSeq}`;
      await tx`UPDATE rpe_v5.rpe_turn_seat_context_trace SET branch_id=${branchId},state_seq=${next.seq}
        WHERE world_id=${worldId} AND branch_id IN (${branchId},${undo.undoBranchId})
          AND literary_turn_seq=${turnSeq} AND take_id=${target.takeId}`;
      await setClock(tx,target,previous.provenance.realityId,endClock);
      if (!stagedClock && endClock>startClock) {
        const replayCut = await readCut(tx, { ...target, realityId: previous.provenance.realityId });
        await accrueLivedTime(tx, replayCut, Math.round(endClock - startClock));
      }
    }
    const causalTake = carry ? previous.provenance.causalTake ?? previous.take_id : target.takeId;
    await insertTake(tx,target,carry ? "another_telling" : "afresh",seed,
      cut, { ...(carry ? previous.provenance : {realityId:previous.provenance.realityId,
        startClock,endClock,
        tableSeats:previous.provenance.tableSeats,playerSeatId:previous.provenance.playerSeatId}),stateSeq:head.stateSeq,
        beatActorEntryPoints:Object.fromEntries(rewrite.beats.map((b,i)=>[i,b.entryPoints ?? {}])),
        causalTake, outcomes, prefix: undefined, artifactId: undefined, calls:rewrite.beats.flatMap(b=>b.trace?.calls ?? []),
        callPayloads:Object.assign({},...rewrite.beats.map(b=>b.trace?.callPayloads ?? {})),
        changedEntities: [...new Set(rewrite.beats.flatMap(b => b.entityIds ?? []))],
        outlineId: carry ? previous.provenance.outlineId : undefined, feedback }, ask.feedback);
    if (!carry && outcomes) await receipt(tx,target,{ actor: "GM", kind: "outcome", summary: "afresh",
      realityId: previous.provenance.realityId, clock: startClock, after: outcomes });
    await writeSuffix(tx,target,previous,0,rewrite.beats,ask.cast ?? [],"beat",endClock);
    if (carry) await syncLived(tx,target,previous,0);
    await activate(tx,target,"swipe",turnSeq,carry ? 0 : undefined);
    await commitRetellFilings(tx,target,rewrite.beats);
    if (scope.run?.unplayedNote) {
      const path="layer-4/unplayed-horizon-"+turnSeq+".md",body=scope.run.unplayedNote;
      await tx`INSERT INTO rpe_v5.rpe_workspace_artifact(world_id,branch_id,scope_kind,rel_path,state_seq,owner_seat_id,
        visibility,content_inline,byte_size,content_sha256,metadata_jsonb,updated_at)
        VALUES(${worldId},${branchId},'window_desk',${path},${head.stateSeq},'lead','company',${body},
          ${Buffer.byteLength(body)},${new Bun.CryptoHasher("sha256").update(body).digest("hex")},
          ${json(tx,{windowName:"author-notebook",partName:path,turnSeq,takeId:target.takeId})},${Date.now()})`;
    }
    ask.signal?.throwIfAborted();
    return { ...target, prngSeed: seed, mode: carry ? "play_carry" : "afresh", outcomes, feedback };
  });
  committed=true;
  scope.run?.commit();
  await scope.run?.claims?.yield("released");
  return result;
}

export async function reviseTurn(sql: Sql, ask: Revision) {
  const { worldId, branchId, turnSeq, fromBeatIndex: from = 0 } = ask;
  if (!Number.isSafeInteger(from) || from < 0) throw problem("schema_invalid");
  const { old,head,anchor,historical,downstreamTurns } = await sql.begin(async tx => {
    const head = await lockBranch(tx,ask,ask.expectedHeadSeq);
    const old = await takeAt(tx,ask);
    old.beat_actor_entry_points=await mergedBeatPoints(tx,{...ask,branchId:old.branch_id,takeId:old.take_id},old.beat_actor_entry_points);
    const [anchor] = await tx<StoredBeat[]>`SELECT * FROM (${beatSlice(tx,ask,turnSeq,old.take_id)}) b
      WHERE beat_index=${from} LIMIT 1`;
    if (!anchor) throw problem("not_found",404);
    return { old,head,anchor,...await position(tx,ask,head.lastTurnSeq) };
  });
  const preview = { fromBeatIndex: from, historical, downstreamTurns, wake: false as const };
  if (ask.previewOnly) {
    return { ...preview, previewOnly: true as const, takeId: old.take_id };
  }
  const kept = ask.editedProse !== undefined;
  const ref = { worldId, branchId, turnSeq, takeId: ask.takeId ?? crypto.randomUUID() };
  const beats:readonly Beat[]|undefined = kept ? [{ partName: anchor.part_name, prose: ask.editedProse!, authorSeatId: "player",
    portrayals:Object.entries(anchor.beat_actor_entry_points).flatMap(([key,p])=>key.startsWith("character:") && p.enactedBySelf ?
      [{actorId:key.slice(10),portrayalMode:"direct_authorial" as const}] : []),
    placeId: anchor.place_id ?? undefined,sceneFocalizerActorId:anchor.scene_focalizer_actor_id ?? undefined }] : ask.replacement ?? await ask.write?.(ask.instructions ?? "",from,ref.takeId);
  if (!beats?.length) throw problem("missing_revision");
  return sql.begin(async tx => {
    const { stateSeq } = await checkBase(tx,ask,old);
    await insertTake(tx,ref,historical ? "historical_revise" : "partial_revise",old.prng_seed,
      Number(old.pre_turn_state_seq),
      { ...old.provenance, stateSeq, artifactId: undefined,
        calls:beats.flatMap(b=>b.trace?.calls ?? []),callPayloads:Object.assign({},...beats.map(b=>b.trace?.callPayloads ?? {})),
        beatActorEntryPoints:{...Object.fromEntries(Object.entries(old.beat_actor_entry_points ?? {}).filter(([i])=>kept || Number(i)<from)),
          ...Object.fromEntries(beats.flatMap((b,i)=>b.entryPoints ? [[i+from,b.entryPoints]]:[]))}, causalTake: old.provenance.causalTake ?? old.take_id,
        changedEntities: [...new Set([...(old.provenance.changedEntities ?? []),...beats.flatMap(b=>b.entityIds ?? [])])],
        prefix: from ? { takeId: old.take_id, before: from } : undefined });
    await writeSuffix(tx,ref,old,from,beats,ask.cast ?? [],kept ? "kept_edit" : "revision_replace",
      old.provenance.endClock,kept ? anchor : undefined);
    if (kept && ask.fromBeatIndex !== undefined) {
      // Copy the trailing rows verbatim. Their evidence belongs to the original
      // receipts, so syncLived sees only the edited moment as changed.
      await tx`INSERT INTO rpe_v5.rpe_chronicle_beat
        (world_id,branch_id,turn_seq,take_id,beat_index,part_name,reality_id,place_id,scene_focalizer_actor_id,world_clock_ms,
          prose_literal,speaker_spans,artifacts_jsonb,membrane_acl,receipt_ids,beat_actor_entry_points)
        SELECT world_id,branch_id,turn_seq,${ref.takeId},beat_index,part_name,reality_id,place_id,scene_focalizer_actor_id,world_clock_ms,
          prose_literal,speaker_spans,artifacts_jsonb,membrane_acl,receipt_ids,beat_actor_entry_points FROM (${storedBeats(tx,ref,turnSeq,old.take_id)}) b
        WHERE beat_index>${from} ORDER BY beat_index`;
    }
    const dropped = await syncLived(tx,ref,old,from);
    await activate(tx,ref,kept ? historical ? "earlier" : "edited" : "revise",head.lastTurnSeq,historical ? undefined : from);
    await commitRetellFilings(tx,ref,beats);
    ask.signal?.throwIfAborted();
    return { ...preview, ...ref, replacedTakeId:old.take_id,kept, dropped, previewOnly: false as const };
  });
}

export function editTurnProse(sql: Sql, ask: EditRef & { editedProse: string; fromBeatIndex?: number }) {
  return reviseTurn(sql, ask);
}

export async function selectTake(sql: Sql, ask: TakeRef & { expectedHeadSeq: number }) {
  return sql.begin(async tx => {
    const head = await lockBranch(tx,ask,ask.expectedHeadSeq);
    const { historical, downstreamTurns } = await position(tx,ask,head.lastTurnSeq);
    const selected = await takeAt(tx,ask,ask.takeId);
    const prior = await takeAt(tx,ask);
    if (selected.take_id !== prior.take_id) {
      await localizeTurn(tx,ask,prior);
      await advance(tx,{ ...ask,actorSeat:"owner" });
      await syncLived(tx,ask,prior,0);
      await activate(tx,ask,historical ? "earlier" : "swipe",downstreamTurns ? head.lastTurnSeq : ask.turnSeq,undefined,false);
      if (!historical && selected.provenance.endClock !== prior.provenance.endClock)
        await setClock(tx,ask,selected.provenance.realityId,selected.provenance.endClock);
    }
    return selected.take_id;
  });
}

export async function starTake(sql: Sql, ask: TakeRef & { starred: boolean }) {
  return sql.begin(async tx => {
    await lockBranch(tx,ask);
    await localizeTurn(tx,ask,await takeAt(tx,ask));
    const [result] = await tx`UPDATE rpe_v5.rpe_chronicle_take SET starred=${ask.starred} WHERE world_id=${ask.worldId}
      AND branch_id=${ask.branchId} AND turn_seq=${ask.turnSeq} AND take_id=${ask.takeId} RETURNING starred`;
    if (!result) throw problem("not_found",404);
    return result.starred as boolean;
  });
}

export async function pruneUnstarredTakes(sql: Sql, ref: TurnRef & { confirmed: boolean }) {
  if (!ref.confirmed) throw problem("confirmation_required",409);
  const { worldId, branchId, turnSeq } = ref;
  return sql.begin(async tx => {
    await lockBranch(tx,ref);
    const take = await takeAt(tx,ref);
    await localizeTurn(tx,ref,take);
    const active = take.take_id;
    // Flatten only the surviving sparse overlays at explicit prune time.
    for (;;) {
      const keep = await tx`SELECT take_id FROM rpe_v5.rpe_chronicle_take WHERE world_id=${worldId} AND branch_id=${branchId}
        AND turn_seq=${turnSeq} AND (starred OR take_id=${active}) AND provenance ? 'prefix' ORDER BY take_id LIMIT 100`;
      if (!keep.length) break;
      for (const k of keep) {
        await tx`INSERT INTO rpe_v5.rpe_chronicle_beat
          (world_id,branch_id,turn_seq,take_id,beat_index,part_name,reality_id,place_id,scene_focalizer_actor_id,world_clock_ms,
            prose_literal,speaker_spans,artifacts_jsonb,membrane_acl,receipt_ids,beat_actor_entry_points)
          SELECT world_id,branch_id,turn_seq,${k.take_id},beat_index,part_name,reality_id,place_id,scene_focalizer_actor_id,world_clock_ms,
            prose_literal,speaker_spans,artifacts_jsonb,membrane_acl,receipt_ids,beat_actor_entry_points FROM (${storedBeats(tx,ref,turnSeq,k.take_id)}) b
          WHERE b.take_id<>${k.take_id}`;
        await tx`UPDATE rpe_v5.rpe_chronicle_take SET provenance=provenance-'prefix'
          WHERE world_id=${worldId} AND branch_id=${branchId} AND turn_seq=${turnSeq} AND take_id=${k.take_id}`;
      }
    }
    const removed = await tx`DELETE FROM rpe_v5.rpe_chronicle_take WHERE world_id=${worldId} AND branch_id=${branchId}
      AND turn_seq=${turnSeq} AND NOT starred AND take_id<>${active} RETURNING take_id`;
    const ids = removed.map(t => t.take_id);
    await tx`UPDATE rpe_v5.rpe_chronicle_take SET provenance=provenance-'causalTake'
      WHERE world_id=${worldId} AND branch_id=${branchId} AND turn_seq=${turnSeq}
        AND provenance->>'causalTake'=ANY(${ids}::text[])`;
    await tx`DELETE FROM rpe_v5.rpe_chronicle_beat WHERE world_id=${worldId} AND branch_id=${branchId}
      AND turn_seq=${turnSeq} AND take_id=ANY(${ids}::text[])`;
    await tx`DELETE FROM rpe_v5.rpe_media_binding WHERE world_id=${worldId} AND branch_id=${branchId}
      AND target_kind IN ('turn_picture','chat_attachment') AND target_id=ANY(${ids}::text[])`;
    return ids.length;
  });
}

export async function runUnplayedCatchup(sql: Sql, ref: TurnRef & { toTurnSeq?: number },
  extract: (beat: StoredBeat, seq: number) => Promise<{ summary: string; entities: string[]; witnesses: Witness[] }>) {
  const end = ref.toTurnSeq ?? ref.turnSeq;
  let count = 0;
  for (let turnSeq = ref.turnSeq; turnSeq <= end; turnSeq++) {
    const turn = { ...ref, turnSeq };
    const prior = await takeAt(sql,turn);
    for (;;) {
      const beats = await sql<StoredBeat[]>`SELECT * FROM (${beatSlice(sql,turn,turnSeq,prior.take_id)}) b
        WHERE cardinality(receipt_ids)=0 ORDER BY beat_index LIMIT 100`;
      if (!beats.length) break;
      for (const beat of beats) {
        const detail = await extract(beat,turnSeq);
        count += await sql.begin(async tx => {
          await lockBranch(tx,turn);
          const current = await takeAt(tx,turn);
          if (current.take_id !== prior.take_id) throw problem("head_seq_conflict",409);
          await localizeTurn(tx,turn,current);
          const id = crypto.randomUUID();
          const updated = await tx`UPDATE rpe_v5.rpe_chronicle_beat SET receipt_ids=ARRAY[${id}::uuid]
            WHERE world_id=${ref.worldId} AND branch_id=${ref.branchId} AND turn_seq=${turnSeq}
              AND take_id=${beat.take_id} AND beat_index=${beat.beat_index} AND cardinality(receipt_ids)=0
              AND prose_literal=${beat.prose_literal}`;
          if (!updated.count) return 0;
          await receipt(tx,{ ...turn,takeId: beat.take_id },{ actor: "Clerk",kind: "unplayed",summary: detail.summary,
            clock: beat.world_clock_ms,realityId: beat.reality_id,index: beat.beat_index,placeId: beat.place_id,
            entityIds: detail.entities,after: { wake: false } },id);
          for (const w of detail.witnesses) await witness(tx,turn,beat.reality_id,beat.beat_index,id,w);
          await tx`UPDATE rpe_v5.rpe_chronicle_turn SET phase_b2_status='pending',
            situations=array_append(array_remove(situations,'unplayed'),'unplayed')
            WHERE world_id=${ref.worldId} AND branch_id=${ref.branchId} AND turn_seq=${turnSeq}`;
          return 1;
        });
      }
    }
  }
  return count;
}
