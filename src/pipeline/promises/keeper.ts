// CORE §§5.2, 6.1 and 8.1. Index only the selected literary slice. Heavy work runs outside the branch lock.
import { advance } from "../../kernel/cow/write";
import { flightLog } from "../../kernel/log";
import { redactMuffledSpeech } from "../../kernel/spatial/sensory";
import { positions, storedSeat, saveSeat } from "../../minds/tiers/seat";
import { finishCharacters,type Target } from "./settling-registry";
import { stageCastlife,settlementClaims,simulateOffscreen } from "./castlife";
import { effective, readCut } from "../../kernel/cow/read";
import { artifactTranscript, syncArtifact, type DiegeticArtifact } from "../../blueprints/artifacts";
import type { BlueprintExecutor } from "../../blueprints";
import type { Sql, TransactionSql } from "postgres";
import { consolidateSensoryInbox, sensory, type Perception, type Reflection } from "../../minds/membrane";
import { getTier3Self, listTier1Slots, updateStanding, upsertTier1Slot, type Tier3State } from "../../minds/tiers";
import { recordChanges, lineage } from "../../minds/tiers/access";
import { extractAndStripThoughtSpans } from "../prose";
import { BoundedLru } from "../../supervisor";
import { localizeTurn, lockBranch, problem, receipt, turnAt, storedBeats, takeAt, visibleTurn,
  type BranchRef, type DB, type TurnRef } from "../phase-a/store";

export type SettlementRequest=TurnRef & {takeId?:string;pathEpoch?:number};
export async function activeEpoch(db:DB,ref:SettlementRequest) {
  const [turn]=await db`with ${turnAt(db,ref)} select active_take_id,path_epoch from chosen limit 1`;
  if (!turn || (ref.takeId && ref.takeId!==turn.active_take_id) ||
    (ref.pathEpoch!=null && ref.pathEpoch!==turn.path_epoch)) return;
  return Number(turn.path_epoch);
}

export interface Intersection {
  placeIds?: string[];
  actorIds?: string[];
  entityIds?: string[];
}

interface Waiting { portrayalMode?:Reflection["portrayalMode"]; sourceId:string; sensoryId: string; actorId: string; perceivedText: string; clock: number }
type Regard=Omit<Tier3State["standingGraph"][string],"updatedAtTurnSeq">;
type Subjective = Pick<Reflection,"sensoryId" | "subjectiveText"> &
  Partial<Pick<Reflection,"agendaLens" | "confidence" | "retention" | "emotionalCharge" | "claims">> & {regard?:Regard;active_plan?:{text:string;because:string}};

async function encodeActor(tx: TransactionSql, ref: BranchRef & { takeId?: string }, realityId: string, seq: number,
  actorId: string, page: Waiting[], stateSeq: number, reflected?: readonly Subjective[] | void,frames?:Map<string,string>) {
  const key = { worldId: ref.worldId, branchId: ref.branchId, actorId };
  const slots = await listTier1Slots(tx,key);
  const self = await getTier3Self(tx,key);
  const lens = slots.find(s => s.kind === "active_want")?.text || slots[0]?.text ||
    self?.coreConvictions[0] || self?.voiceFingerprint;
  const byId = new Map(page.map(row => [row.sensoryId,row]));
  const reflections = new Map(reflected?.map(r => [r.sensoryId,r]));
  if (reflected && (reflections.size !== page.length || reflected.length !== page.length ||
    reflected.some(r => !byId.has(r.sensoryId)))) throw problem("membrane_forbidden",403);
  const input = { ...key, callerRole: "Keeper" as const, takeId: ref.takeId, realityId, turnSeq: seq, literaryTurnSeq: seq, stateSeq, throughTurnSeq: seq, sensoryIds: [...byId.keys()],
    encode(perceptions: readonly Perception[]): Reflection[] {
      return perceptions.map(p => {
        const source = byId.get(p.sensoryId);
        if (!source || source.perceivedText !== extractAndStripThoughtSpans(p.perceivedText).publicProse) throw problem("head_seq_conflict",409);
        const answer = reflections.get(p.sensoryId);
        return { sensoryId: p.sensoryId, worldClockMs: source.clock,
          enactedBySelf:!!source.portrayalMode,portrayalMode:source.portrayalMode,
          subjectiveText:frames?.get(JSON.stringify([source.sourceId,actorId])) ?? answer?.subjectiveText ?? source.perceivedText, claims:answer?.claims,
          entityRefs:answer?.claims?.filter(c=>c.subjectKind!=="wiki").map(c=>c.subjectId),
          agendaLens: answer?.agendaLens ?? (lens || actorId), emotionalCharge: answer?.emotionalCharge ?? 0,
          confidence: answer?.confidence ?? (p.clarity === "clear" ? "certain" : "suspects"),
          retention: answer?.retention ?? "ephemeral" };
      });
    } };
  const count=await consolidateSensoryInbox(tx,input);
  if (reflected && count) {
    if (count!==page.length) throw problem("head_seq_conflict",409);
    const writer={...key,callerRole:"Keeper" as const,stateSeq,takeId:ref.takeId,literaryTurnSeq:seq,realityId};
    const regards=new Map<string,Regard>();
    for (const answer of reflected) if (answer.regard) regards.set(answer.regard.targetEntityId,answer.regard);
    for (const [targetEntityId,standing] of regards) {
      if (!self || !Object.hasOwn(self.standingGraph,targetEntityId) || targetEntityId===actorId)
        throw problem("membrane_forbidden",403);
      await updateStanding(tx,{...writer,standing:{...standing,updatedAtTurnSeq:seq}});
    }
    const plan=reflected.findLast(r=>r.active_plan)?.active_plan;
    if (plan) {
      const old=slots.find(s=>s.kind==="active_plan");
      const slotIndex=old?.slotIndex ?? Array.from({length:12},(_,i)=>i+1).find(i=>!slots.some(s=>s.slotIndex===i))
        ?? slots.find(s=>s.kind==="material_pressure")?.slotIndex;
      if (!slotIndex) throw new RangeError("Choose a free slot for this plan");
      await upsertTier1Slot(tx,{...writer,...plan,slotIndex,slotId:old?.slotId ?? crypto.randomUUID(),kind:"active_plan",updatedAtTurnSeq:seq});
    }
  }
  return count;
}

// Test only the requested edges, but mask them with any newer version,
// including a deletion or a move outside the requested rooms.
function intersects(sql: DB, reality: string, scope: Intersection) {
  const places = scope.placeIds ?? [], targets = [...scope.actorIds ?? [],...scope.entityIds ?? []];
  return sql`(r.target_entity_ids && ${targets}::text[] OR r.target_place_id=ANY(${places}::text[])
    OR EXISTS (SELECT 1 FROM lineage l JOIN rpe_v5.rpe_portal p
      ON p.world_id=l.wid AND p.branch_id=l.bid AND p.state_seq<=l.cap
      WHERE p.from_reality_id=${reality} AND p.to_reality_id=${reality} AND NOT p.deleted
        AND ((p.from_place_id=ANY(${places}::text[]) AND p.to_place_id=r.target_place_id)
          OR (p.bidirectional AND p.to_place_id=ANY(${places}::text[]) AND p.from_place_id=r.target_place_id))
        AND NOT EXISTS (SELECT 1 FROM lineage newer JOIN rpe_v5.rpe_portal n
          ON n.world_id=newer.wid AND n.branch_id=newer.bid AND n.state_seq<=newer.cap
          WHERE n.portal_id=p.portal_id AND (newer.hop,n.state_seq)>(l.hop,p.state_seq) LIMIT 1)
      LIMIT 1))`;
}

// Both A.0 and B2 read the very same sensory overlay as claimSensory. A
// receipt-less perception uses the resolved branch clock, including on a
// fresh fork without a local reality row. Never encode a replaced parent beat.
async function waiting(sql: DB, ref: BranchRef, reality: string, seq: number, clock: number, scope?: Intersection) {
  const rows=await sql<(Waiting & Pick<Perception,'clarity'>)[]>`WITH ${sensory(sql,ref)}
    SELECT i.sensory_id AS "sensoryId",i.actor_id AS "actorId",i.clarity,i.perceived_text AS "perceivedText",
      r.receipt_id AS "sourceId",r.after_slice->'enacted'->>i.actor_id AS "portrayalMode",coalesce(r.world_clock_ms,${clock})::float8 AS clock
    FROM sensory i LEFT JOIN rpe_v5.rpe_kernel_receipt r ON r.receipt_id=i.source_receipt_id
      AND r.world_id=${ref.worldId} AND r.reality_id=i.reality_id
    WHERE i.reality_id=${reality} AND i.encoding_state='heard_waiting'
      AND ${scope ? sql`i.literary_turn_seq<=${seq} AND (i.actor_id=ANY(${scope.actorIds ?? []}::text[]) OR ${intersects(sql,reality,scope)})`
        : sql`i.literary_turn_seq=${seq}`}
      AND (r.receipt_id IS NULL OR EXISTS (
        SELECT 1 FROM lineage l LEFT JOIN rpe_v5.rpe_chronicle_take k ON k.world_id=l.wid AND k.branch_id=l.bid
          AND k.turn_seq=r.literary_turn_seq AND k.take_id=r.take_id
        LEFT JOIN LATERAL (
          SELECT c.branch_id,c.turn_seq,c.active_take_id FROM lineage l JOIN rpe_v5.rpe_chronicle_turn c
            ON ${visibleTurn(sql)} WHERE c.turn_seq=i.literary_turn_seq ORDER BY l.hop DESC LIMIT 1
        ) t ON true
        WHERE l.bid=r.branch_id AND r.state_seq<=l.cap
          AND (k.take_id IS NULL OR t.active_take_id=r.take_id OR EXISTS (
            SELECT 1 FROM (${storedBeats(sql,{ worldId:ref.worldId,branchId:sql`t.branch_id` },
              sql`t.turn_seq`,sql`t.active_take_id`)}) b WHERE b.beat_index=i.beat_index AND r.receipt_id=ANY(b.receipt_ids) LIMIT 1))
        LIMIT 1))
    ORDER BY i.actor_id,i.literary_turn_seq,i.beat_index,i.sensory_id LIMIT 200`;
  return rows.map(r=>({...r,perceivedText:redactMuffledSpeech(extractAndStripThoughtSpans(r.perceivedText).publicProse,r.clarity,r.clarity==="visual_only")}));
}

// One replacement per seat, after all its immutable evidence is recorded. Keep older
// episodes addressable when a scene pressure is displaced or the scene closes.
async function takeIn(tx:TransactionSql,ref:BranchRef & { takeId?: string },seq:number,stateSeq:number,scene:Map<string,string>,close=false) {
  for (const [actorId,text] of scene) {
    const key={worldId:ref.worldId,branchId:ref.branchId,actorId,callerRole:"Keeper" as const,literaryTurnSeq:seq,takeId:ref.takeId};
    const seat=await storedSeat(tx,key);
    if (!seat) continue;
    const slots=positions(seat.workingSlots);
    if (slots.some(s=>s.kind==="scene_read" && s.updatedAtTurnSeq>seq)) continue;
    const kept=slots.filter(s=>s.kind!=="scene_read" && !(close && s.kind==="unspoken_subtext"));
    if (!close && text.trim()) {
      const old=slots.find(s=>s.kind==="scene_read");
      const free=Array.from({length:12},(_,i)=>i+1).find(n=>!kept.some(s=>s.slotIndex===n));
      const slotIndex=old?.slotIndex ?? free;
      if (slotIndex) {
        const next={kind:"scene_read" as const,slotId:old?.slotId ?? crypto.randomUUID(),slotIndex,text:text.trim(),updatedAtTurnSeq:seq};
        const room=6000-Buffer.byteLength(JSON.stringify([...kept,{...next,text:""}]));
        if (room>0) {
          let used=0,body="";
          for (const ch of next.text) {
            used+=Buffer.byteLength(JSON.stringify(ch))-2;
            if (used>room) break;
            body+=ch;
          }
          if (body.trim()) kept.push({...next,text:body});
        }
      }
    }
    if (JSON.stringify(kept)!==JSON.stringify(slots)) await saveSeat(tx,key,stateSeq,seat,{workingSlots:kept});
  }
}

export async function consolidate(tx: TransactionSql, ref: BranchRef & { takeId?: string }, reality: string, seq: number,
  scope: Intersection | undefined, stateSeq: number, clock: number, scene=new Map<string,string>(),close=false,frames?:Map<string,string>) {
  if (scope && !scope.placeIds?.length && !scope.actorIds?.length && !scope.entityIds?.length)
    return { sensory: 0, promises: 0, intersectionMs: 0 };
  const started = performance.now();
  const [summary]=await tx`select coalesce((k.provenance#>>'{clerkSummary,details}')::int,0) as n
    from rpe_v5.rpe_chronicle_turn t join rpe_v5.rpe_chronicle_take k using(world_id,branch_id,turn_seq)
    where t.world_id=${ref.worldId} and t.branch_id=${ref.branchId} and t.turn_seq=${seq}
      and t.active_take_id=k.take_id limit 1`;
  const promises=Number(summary?.n ?? 0);
  let sensory = 0, intersectionMs = performance.now() - started;
  for (;;) {
    const start = performance.now();
    const rows = await waiting(tx,ref,reality,seq,clock,scope);
    intersectionMs += performance.now() - start;
    for (const [actorId,page] of Map.groupBy(rows,row => row.actorId)) {
      const encoded = await encodeActor(tx,ref,reality,seq,actorId,page,stateSeq,undefined,frames);
      if (encoded !== page.length) throw problem("head_seq_conflict",409);
      scene.set(actorId,page.at(-1)!.perceivedText);
      sensory += encoded;
    }
    if (rows.length < 200) break;
  }
  await takeIn(tx,ref,seq,stateSeq,scene,close);
  return { sensory, promises, intersectionMs };
}

export async function clearBeatIndex(tx: TransactionSql, ref: TurnRef) {
  await tx`DELETE FROM rpe_v5.rpe_search_chunk WHERE world_id=${ref.worldId} AND branch_id=${ref.branchId}
    AND literary_turn_seq=${ref.turnSeq} AND source_kind IN ('beat','dialogue','prose','interiority')`;
}

export interface ConsolidationHooks {
  settleCast?:(target:Target,state:import("../phase-a/store").TakeState,signal?:AbortSignal)=>Promise<Map<string,string>>;
  offscreen?:import("./castlife").OffscreenRunner;
  changed?:()=>void;
  signal?:AbortSignal;
  executor?:BlueprintExecutor;
  dream?:boolean;
  sceneClose?:boolean;
  reflect?: (receipts: readonly { sensoryId: string; actorId: string; perceivedText: string;clarity:string }[],
    person:Pick<Tier3State,"voiceFingerprint"|"standingGraph"|"coreConvictions"> & {slots:Awaited<ReturnType<typeof listTier1Slots>>}) => Promise<void | readonly Subjective[]>;
  embed?: (chunks: readonly { chunkId: string; text: string; stateSeq: number }[]) => Promise<void>;
  digest?: (ref: TurnRef & { takeId: string }) => Promise<void>;
}

type Flight = ReturnType<typeof consolidateTurn>;
// The actor owns a single pool. The automatic and manual flush share work for
// that exact revision. Pools from different databases never share results.
const flights = new WeakMap<Sql, BoundedLru<string, Flight>>();
export async function runPhaseB2Consolidation(sql: Sql, ref: SettlementRequest, hooks: ConsolidationHooks = {}) {
  const pathEpoch=await activeEpoch(sql,ref);
  if (!pathEpoch) return superseded(ref);
  const take = await takeAt(sql, ref);
  if (ref.takeId && ref.takeId!==take.take_id) return superseded(ref);
  if (take.phase_b1_status!=="settled") throw problem("head_seq_conflict",409);
  const key = JSON.stringify([ref.worldId,ref.branchId,ref.turnSeq,take.take_id,pathEpoch,take.provenance.revision]);
  let pool = flights.get(sql);
  if (!pool) {
    pool = new BoundedLru({ maxEntries: 256, maxBytes: 1048576, sizeOf: (_,k) => k.length * 2 + 1 });
    flights.set(sql,pool);
  }
  const existing = pool.get(key);
  if (existing) return existing;
  const job = consolidateTurn(sql,{...ref,takeId:take.take_id,pathEpoch},hooks,take);
  pool.set(key,job);
  try { return await job; }
  finally { if (pool.get(key) === job) pool.delete(key); }
}

function superseded(ref:SettlementRequest) {
  flightLog.info({...ref,area:"turn",event:"settlement.epoch_aborted",message:"Settlement path changed"});
  return {stage:"post_release_b2" as const,status:"superseded" as const,indexed:0};
}
// CORE §15.4. Resolve perception at the beat's receipt, not at the later
// settlement head. Audio clarity alone never conveys the text of a document.
type ArtifactBeat={beat_index:number;artifacts_jsonb:DiegeticArtifact[];place_id:string|null;
  world_clock_ms:number;source_id:string;beat_seq:number};
async function bindArtifacts(tx:TransactionSql,ref:TurnRef & {takeId:string;pathEpoch:number},
  realityId:string,stateSeq:number,beat:ArtifactBeat) {
  if (!beat.artifacts_jsonb.length) return;
  const {worldId,branchId,turnSeq}=ref;
  const cut=await readCut(tx,{worldId,branchId,realityId,asOfStateSeq:Number(beat.beat_seq)});
  for (const a of beat.artifacts_jsonb) {
    const actorIds=a.participants.visibleToEntityIds;
    const rows=await tx`with ${lineage(tx,ref)}, people as not materialized (
        select entity_id,place_id,state_json from (${effective(tx,cut,{kind:"person"})}) e where not deleted
      ), observers as (
        select i.actor_id from lineage l join rpe_v5.rpe_cast_sensory_inbox i
          on i.world_id=l.wid and i.branch_id=l.bid and i.state_seq<=l.cap
        where i.reality_id=${realityId} and i.literary_turn_seq=${turnSeq} and i.beat_index=${beat.beat_index}
          and i.source_receipt_id=${beat.source_id} and i.clarity in ('clear','visual_only')
      ), witnesses as (
        select entity_id from people where entity_id=any(${actorIds}::text[])
        union select entity_id from people join observers on actor_id=entity_id
          where cardinality(${actorIds}::text[])=0 and place_id=${beat.place_id} and state_json->>'presence' is distinct from 'away'
      ) insert into rpe_v5.rpe_cast_episode (episode_id,world_id,branch_id,reality_id,actor_id,
        state_seq,literary_turn_seq,world_clock_ms,summary_md,emotional_charge,retention,source_receipt_ids,
        mode,agenda_lens,sensory_fidelity,place_id,source_artifact_id)
      select gen_random_uuid(),${worldId},${branchId},${realityId},w.entity_id,${stateSeq},${turnSeq},${beat.world_clock_ms},
        ${artifactTranscript(a)},0,'standard',array[${beat.source_id}::uuid],'witnessed',w.entity_id,'vivid',
        ${beat.place_id},${a.artifactId} from witnesses w
      where not exists(select from lineage l join rpe_v5.rpe_cast_episode e
        on e.world_id=l.wid and e.branch_id=l.bid and e.state_seq<=l.cap where e.reality_id=${realityId}
        and e.actor_id=w.entity_id and e.source_artifact_id=${a.artifactId}
        and e.source_receipt_ids @> array[${beat.source_id}::uuid] and e.struck_at_state_seq is null)
      returning episode_id,actor_id`;
    if (!rows.length) continue;
    await recordChanges(tx,{...ref,realityId,literaryTurnSeq:turnSeq,callerRole:"Keeper"},"memory",stateSeq,
      rows.map(r=>({id:r.episode_id,actorId:r.actor_id,previous:null,next:{episodeId:r.episode_id,sourceArtifactId:a.artifactId}})));
    const witnesses=new Set(rows.map(r=>r.actor_id));
    const visibleToEntityIds=actorIds.filter(id=>witnesses.has(id));
    const sync=await syncArtifact(tx,{...ref,realityId,beatIndex:beat.beat_index,clockMs:beat.world_clock_ms,
      sourceReceiptId:beat.source_id},{...a,participants:{...a.participants,visibleToEntityIds,
        recipientEntityIds:a.participants.recipientEntityIds.filter(id=>visibleToEntityIds.includes(id))}});
    flightLog.info({...ref,area:"turn",event:"keeper.witness_bound",message:"Artifact witnesses recorded",
      data:{artifactId:a.artifactId,witnesses:rows.map(r=>r.actor_id),...sync}});
  }
}
class EpochChanged extends Error {}
async function consolidateTurn(sql: Sql, ref: TurnRef & {takeId:string;pathEpoch:number}, hooks: ConsolidationHooks, take: Awaited<ReturnType<typeof takeAt>>) {
  const { worldId, branchId, turnSeq } = ref;
  let stateSeq = Number(take.post_turn_state_seq);
  const stage = "post_release_b2" as const;
  const { take_id: takeId, provenance: { realityId } } = take;
  const ensureActive = async (tx: TransactionSql) => {
    const head = await lockBranch(tx, ref);
    if (!await activeEpoch(tx,ref)) throw new EpochChanged();
    const current = await takeAt(tx, ref);
    if (current.take_id !== takeId || current.provenance.revision !== take.provenance.revision)
      throw new EpochChanged();
    if (current.phase_b2_status !== "settled") await localizeTurn(tx,ref,current);
    return current.phase_b2_status !== "settled" ? head : undefined;
  };
  if (take.phase_b2_status === "settled") return { stage, status: "settled" as const, indexed: 0 };
  let claims:Awaited<ReturnType<typeof settlementClaims>>|undefined;
  try {
    const keeperDone="settlementStage" in take.provenance && take.provenance.settlementStage==="castlife";
    let indexed:number|null=0,reflected=0,counts:Awaited<ReturnType<typeof consolidate>>|undefined;
    if (!keeperDone) {
      const leases=claims=await settlementClaims(sql,ref,"keeper",hooks.signal);
      await leases.checkHold();
      indexed = await sql.begin(async tx => {
        const current=await ensureActive(tx);
        if (!current) return null;
        stateSeq=(await advance(tx,{...ref,realityId,expectedHeadSeq:current.headSeq,actorSeat:"Keeper",literaryTurnSeq:turnSeq})).seq;
        await receipt(tx,ref,{actor:"Keeper",kind:"settlement.keeper",summary:"Keeper indexed turn beats",
          realityId,clock:take.provenance.endClock});
        await clearBeatIndex(tx, ref);
        // A receipt and its beat have one audience even while asynchronous embedding
        // is running. Only the speaker and witnesses of the full text can search it.
        let cursor=-1,indexed=0;
        for (;;) {
          const page: (ArtifactBeat & {prose_literal:string;total:number})[] = await tx`
            WITH ${lineage(tx,ref)}
            SELECT b.beat_index,b.prose_literal,b.place_id,heard.total,b.artifacts_jsonb,b.world_clock_ms,
              b.receipt_ids[1] source_id,r.state_seq beat_seq FROM (${storedBeats(tx,ref,turnSeq,takeId)}) b
            LEFT JOIN rpe_v5.rpe_kernel_receipt r ON r.receipt_id=b.receipt_ids[1] AND r.world_id=b.world_id
            CROSS JOIN LATERAL (SELECT count(*)::int total FROM lineage s JOIN rpe_v5.rpe_cast_sensory_inbox i
              ON i.world_id=s.wid AND i.branch_id=s.bid AND i.state_seq<=s.cap AND i.reality_id=b.reality_id
              WHERE i.literary_turn_seq=b.turn_seq AND i.source_receipt_id=b.receipt_ids[1]) heard
            WHERE b.beat_index>${cursor} ORDER BY b.beat_index LIMIT 64`;
          if (!page.length) break;
          for (const beat of page) if (beat.artifacts_jsonb?.length) {
            if (!beat.beat_seq || !beat.source_id) throw problem("invalid_artifact",409);
            await bindArtifacts(tx,ref,realityId,stateSeq,beat);
          }
          const chunks=page.flatMap(b=>{
            const {publicProse,thoughts}=extractAndStripThoughtSpans(b.prose_literal);
            const hidden=b.place_id==null || b.total===0;
            return [{idx:b.beat_index,body:publicProse,hidden,seat:null as string|null,n:0},
              ...thoughts.map((t,n)=>({idx:b.beat_index,body:t.text,hidden,seat:t.seatId,n}))];
          });
          await tx`WITH audience AS MATERIALIZED (
            SELECT b.*,p.body,p.seat,p.n,CASE
              WHEN p.hidden THEN '{"visibility":"secret","knownSeatIds":[]}'::jsonb
              WHEN p.seat IS NOT NULL THEN jsonb_build_object('visibility','secret','knownSeatIds',ARRAY[p.seat])
              ELSE b.membrane_acl END ||
              CASE WHEN starts_with(b.part_name,'player-') THEN '{"side":"player"}'::jsonb ELSE '{}'::jsonb END acl
            FROM (${storedBeats(tx,ref,turnSeq,takeId)}) b JOIN jsonb_to_recordset(${tx.json(chunks)}::jsonb)
              p(idx int,body text,hidden boolean,seat text,n int) ON p.idx=b.beat_index
          ), evidence AS (
            UPDATE rpe_v5.rpe_search_chunk c SET membrane_acl=a.acl,body_text=a.body FROM audience a
            WHERE c.world_id=a.world_id AND c.branch_id=a.branch_id AND c.chunk_id=a.receipt_ids[1]
              AND c.source_kind='receipt' AND a.seat IS NULL
          ) INSERT INTO rpe_v5.rpe_search_chunk(chunk_id,world_id,branch_id,reality_id,state_seq,literary_turn_seq,
            world_clock_ms,layer,source_kind,source_id,place_id,speaker_id,entity_ids,membrane_acl,body_text)
            SELECT gen_random_uuid(),world_id,branch_id,reality_id,${stateSeq},turn_seq,world_clock_ms,
              CASE WHEN seat IS NULL THEN 2 ELSE 3 END,CASE WHEN seat IS NULL THEN 'beat' ELSE 'interiority' END,
              take_id||':'||beat_index||CASE WHEN seat IS NULL THEN '' ELSE ':'||n END,place_id,
              coalesce(seat,speaker_spans->0->>'speakerEntityId'),CASE WHEN seat IS NOT NULL THEN ARRAY[seat] ELSE
                ARRAY(SELECT DISTINCT s->>'speakerEntityId' FROM jsonb_array_elements(speaker_spans) s) END,acl,body
            FROM audience WHERE body<>''`;
          indexed+=page.length;
          cursor=page.at(-1)!.beat_index;
          if (page.length<64) break;
        }
        await leases.assert(tx);
        return indexed;
      });
      if (indexed === null) return { stage, status: "settled" as const, indexed: 0 };
      if (!hooks.settleCast && Object.values(take.beat_actor_entry_points).some(points=>
        Object.values(points).some(p=>p.needsSettlement))) throw problem("seat_fault",502);
      const frames=await hooks.settleCast?.(ref,take.provenance,hooks.signal);
      const scene=new Map<string,string>();
      if (hooks.reflect) {
        for (;;) {
          const page=await waiting(sql,ref,realityId,turnSeq,take.provenance.endClock);
          if (!page.length) break;
          const actors=Map.groupBy(page,row=>row.actorId);
          // Defer a possible partial final group until its next complete page.
          if (page.length===200 && actors.size>1) actors.delete(page.at(-1)!.actorId);
          for (const [actorId,rows] of actors) {
            const key={worldId,branchId,actorId};
            const [self,slots]=await Promise.all([getTier3Self(sql,key),listTier1Slots(sql,key)]);
            const reflections=await hooks.reflect(rows.map(({sensoryId,actorId,perceivedText,clarity,sourceId})=>
              ({sensoryId,actorId,perceivedText:frames?.get(JSON.stringify([sourceId,actorId])) ?? perceivedText,clarity})),{voiceFingerprint:self?.voiceFingerprint ?? "",
              standingGraph:self?.standingGraph ?? {},coreConvictions:self?.coreConvictions ?? [],slots});
            const encoded=await sql.begin(async tx=>{
              const current=await ensureActive(tx);
              if (!current) return null;
              const head=await advance(tx,{...ref,realityId,expectedHeadSeq:current.headSeq,actorSeat:"Keeper",literaryTurnSeq:turnSeq});
              await receipt(tx,ref,{actor:"Keeper",kind:"settlement.keeper",summary:"Keeper consolidated witness reflections",
                realityId,clock:take.provenance.endClock});
              const count=await encodeActor(tx,ref,realityId,turnSeq,actorId,rows,head.seq,reflections,frames);
              await leases.assert(tx);
              return count;
            });
            if (encoded===null) return superseded(ref);
            if (encoded) scene.set(actorId,reflections?.at(-1)?.subjectiveText ?? rows.at(-1)!.perceivedText);
            reflected+=encoded;
          }
          if (page.length<200) break;
        }
      }
      if (hooks.embed) {
        let cursor: string | null = null;
        for (;;) {
          const page: { chunkId: string; text: string; stateSeq: number }[] = await sql`
            SELECT chunk_id AS "chunkId",body_text AS text,state_seq::float8 AS "stateSeq"
            FROM rpe_v5.rpe_search_chunk WHERE world_id=${worldId} AND branch_id=${branchId} AND reality_id=${realityId}
              AND literary_turn_seq=${turnSeq} AND state_seq=${stateSeq} AND source_kind IN ('beat','interiority') AND (${cursor}::uuid IS NULL OR chunk_id>${cursor}::uuid)
            ORDER BY chunk_id LIMIT 100`;
          if (!page.length) break;
          await hooks.embed(page);
          cursor = page.at(-1)!.chunkId;
        }
      }
      if (!await activeEpoch(sql,ref)) return superseded(ref);
      await hooks.digest?.({ ...ref, takeId });
      counts=await sql.begin(async tx=>{
        const current=await ensureActive(tx);
        if (!current) return;
        const head=await advance(tx,{...ref,realityId,expectedHeadSeq:current.headSeq,actorSeat:"Keeper",literaryTurnSeq:turnSeq});
        await receipt(tx,ref,{actor:"Keeper",kind:"settlement.keeper",summary:"Keeper consolidated scene memories",
          realityId,clock:take.provenance.endClock});
        // A retry after persisting an episode must still include its seat in the unified pass.
        let after="";
        for (;;) {
          const page:{actor_id:string;summary_md:string}[]=await tx`select distinct on(e.actor_id) e.actor_id,e.summary_md
            from rpe_v5.rpe_cast_episode e where e.world_id=${worldId} and e.branch_id=${branchId}
              and e.reality_id=${realityId} and e.literary_turn_seq=${turnSeq} and e.actor_id>${after}
              and e.struck_at_state_seq is null and exists (
                select 1 from rpe_v5.rpe_kernel_receipt r where r.receipt_id=any(e.source_receipt_ids)
                  and r.world_id=e.world_id and r.take_id=${takeId})
            order by e.actor_id,e.state_seq desc,e.episode_id desc limit 100`;
          for (const row of page) if (!scene.has(row.actor_id)) scene.set(row.actor_id,row.summary_md);
          if (page.length<100) break;
          after=page.at(-1)!.actor_id;
        }
        const counts=await consolidate(tx,ref,realityId,turnSeq,undefined,head.seq,take.provenance.endClock,scene,hooks.sceneClose,frames);
        if (hooks.dream) await tx`update rpe_v5.rpe_cast_episode e set sensory_fidelity='faded'
          where world_id=${worldId} and branch_id=${branchId} and reality_id=${realityId} and literary_turn_seq<=${turnSeq}
            and retention='ephemeral' and sensory_fidelity<>'faded' and struck_at_state_seq is null
            and actor_id=any(${[...scene.keys()]}::text[]) and not exists (select 1 from rpe_v5.rpe_cast_sensory_inbox i
              where i.world_id=e.world_id and i.branch_id=e.branch_id and i.actor_id=e.actor_id and i.encoding_state='heard_waiting')`;
        await tx`update rpe_v5.rpe_chronicle_take set provenance=provenance||jsonb_build_object('settlementStage','castlife',
          'keeperSummary',jsonb_build_object('sensory',${reflected+counts.sensory}::int,'indexed',${indexed}::int))
          where world_id=${worldId} and branch_id=${branchId} and turn_seq=${turnSeq} and take_id=${takeId}`;
        await leases.assert(tx);
        return counts;
      });
      if (!counts) return {stage,status:"settled" as const,indexed:0};
      flightLog.info({...ref,area:"turn",event:"keeper.take_in",message:"Witness memories settled",data:{actors:scene.size}});
      finishCharacters(sql,ref);
      hooks.changed?.();
      await leases[Symbol.asyncDispose]();
      claims=undefined;
    }
    await simulateOffscreen(sql,ref,take.provenance,hooks);
    const director=claims=await settlementClaims(sql,ref,"castlife",hooks.signal);
    await director.checkHold();
    return await sql.begin(async tx=>{
      const current=await ensureActive(tx);
      if (!current) return {stage,status:"settled" as const,indexed:0};
      const settled=await advance(tx,{...ref,realityId,expectedHeadSeq:current.headSeq,actorSeat:"Stage Director",literaryTurnSeq:turnSeq});
      await receipt(tx,ref,{actor:"Stage Director",kind:"settlement.castlife",summary:"Stage Director settled background cast life",
        realityId,clock:take.provenance.endClock});
      const castlife=await stageCastlife(tx,ref,take.provenance,hooks.executor);
      await tx`update rpe_v5.rpe_chronicle_take set provenance=provenance||jsonb_build_object(
        'settlementStage','idle','castlifeUpdates',${castlife}::int,'settledStateSeq',${settled.seq}::bigint)
        where world_id=${worldId} and branch_id=${branchId} and turn_seq=${turnSeq} and take_id=${takeId}`;
      await tx`update rpe_v5.rpe_chronicle_turn set phase_b2_status='settled'
        where world_id=${worldId} and branch_id=${branchId} and turn_seq=${turnSeq}`;
      await director.assert(tx);
      return {stage,status:"settled" as const,indexed,...counts,sensory:reflected+(counts?.sensory ?? 0),castlife};
    });
  } catch (error) {
    finishCharacters(sql,ref,error);
    hooks.changed?.();
    if (error instanceof EpochChanged) return superseded(ref);
    if (hooks.signal?.aborted) throw error;
    const current=await sql.begin(async tx=>{
      await lockBranch(tx,ref);
      if (!await activeEpoch(tx,ref)) return false;
      await tx`update rpe_v5.rpe_chronicle_turn set phase_b2_status='faulted'
        where world_id=${worldId} and branch_id=${branchId} and turn_seq=${turnSeq} and phase_b2_status<>'settled'`;
      return true;
    });
    if (!current) return superseded(ref);
    await claims?.fault();
    throw error;
  } finally {
    await claims?.[Symbol.asyncDispose]();
  }
}
