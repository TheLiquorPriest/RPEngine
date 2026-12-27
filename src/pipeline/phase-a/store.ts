// CORE §§2.1, 6.1–2. Chronicle writes share the kernel's branch lock and checked head.
import type { Sql, TransactionSql, Fragment } from "postgres";
import { branch, realityAt, scopeAt } from "../../kernel/cow/read";
import { installRevision } from "../company/checkpoints";
import { muffledToken, type MuffledAcousticToken } from "./spatial";
import type { BeatExecutionMode, PortrayalMode, TurnWorkflowKind } from "../../kernel/types";
import { lineage } from "../../minds/tiers/access";
import { extractAndStripThoughtSpans, type SpeakerSpan } from "../prose";

export interface BranchRef { worldId: string; branchId: string }
export interface TurnRef extends BranchRef { turnSeq: number }
export interface TakeRef extends TurnRef { takeId: string }
export interface BranchHead {
  headSeq: number; realityId: string; clock: number; rate: number; sessionId: string;
  sovereigntyProfile?: import("../../kernel/types").SovereigntyProfile;
  storySource: "replies" | "everyone"; lastTurnSeq: number; lastTurnBranchId: string | null;
  lastTurnActiveTake: string | null; lastTurnB1Status: string | null; lastTurnRevision: number;
  lastTurnEpoch:number;
  lastCommittedStateSeq: number;
}
export type Data = Record<string, unknown>;
export type DB = Sql | TransactionSql;
export function problem(code: string, status = 422) {
  return Object.assign(new Error(code), { code, status });
}
export function json(tx: DB, value: unknown) {
  return tx.json(value as Parameters<Sql["json"]>[0]);
}

export async function lockBranch(tx: TransactionSql, ref: BranchRef, expectedHeadSeq?: number) {
  const { worldId, branchId } = ref;
  await tx`SELECT pg_advisory_xact_lock(hashtext(${worldId + ":" + branchId}))`;
  const [head] = await tx<BranchHead[]>`WITH ${lineage(tx,ref)}
    SELECT b.head_seq::float8 AS "headSeq", b.active_reality_id AS "realityId", b.rph_session_id AS "sessionId",
      b.sovereignty_profile AS "sovereigntyProfile",b.story_source_mode AS "storySource", r.clock_epoch_ms AS clock, r.clock_rate_ratio AS rate,
      coalesce(nullif(k.post_turn_state_seq,0),t.committed_state_seq,0)::float8 AS "lastCommittedStateSeq",
      b.head_turn_seq::float8 AS "lastTurnSeq",t.branch_id AS "lastTurnBranchId",
      coalesce(t.path_epoch,0)::float8 AS "lastTurnEpoch",t.active_take_id AS "lastTurnActiveTake",t.phase_b1_status AS "lastTurnB1Status",
      coalesce((k.provenance->>'revision')::int,0) AS "lastTurnRevision"
    FROM rpe_v5.rpe_branch b LEFT JOIN rpe_v5.rpe_reality r
      ON r.world_id=b.world_id AND r.branch_id=b.branch_id AND r.reality_id=b.active_reality_id
    LEFT JOIN LATERAL (
      SELECT latest.* FROM lineage l
      CROSS JOIN LATERAL (
        SELECT c.branch_id,c.turn_seq,c.active_take_id,c.path_epoch,c.phase_b1_status,c.committed_state_seq FROM rpe_v5.rpe_chronicle_turn c
        WHERE c.turn_seq=b.head_turn_seq AND ${visibleTurn(tx)}
        ORDER BY c.turn_seq DESC LIMIT 1
      ) latest ORDER BY latest.turn_seq DESC,l.hop DESC LIMIT 1
    ) t ON true
    LEFT JOIN rpe_v5.rpe_chronicle_take k ON k.world_id=b.world_id AND k.branch_id=t.branch_id
      AND k.turn_seq=t.turn_seq AND k.take_id=t.active_take_id
    WHERE b.world_id=${worldId} AND b.branch_id=${branchId}
      AND b.disposition NOT IN ('archived','discarded') LIMIT 1 FOR UPDATE OF b`;
  if (!head) throw problem("not_found", 404);
  if (expectedHeadSeq !== undefined && head.headSeq !== expectedHeadSeq) throw problem("head_seq_conflict", 409);
  if (head.clock == null) {
    const inherited = await realityAt(tx, scopeAt(await branch(tx,ref), { ...ref, realityId: head.realityId }));
    if (!inherited) throw problem("not_found",404);
    head.clock = inherited.clockEpochMs;
    head.rate = inherited.clockRateRatio;
  }
  return head;
}

export type EntryPoints = Record<string,{entryId:string;activeCanonRevs:Record<string,string>;firstEntryId?:string;previousEntryId?:string;conversationId?:number;
  portrayalMode?:PortrayalMode;enactedBySelf?:boolean;needsSettlement?:boolean;
  offscreen?:{first:number;last:number;conversationId:number}[];
  delivery?:{conversationId:number;before:number;entryId?:number;roomId:string}}>;
export type BeatMembraneAcl = { visibility:"public"|"restricted"|"secret"; knownSeatIds:string[] };
export function beatAudience(beat:Beat):BeatMembraneAcl {
  if (!beat.placeId || !beat.witnesses?.length) return {visibility:"secret",knownSeatIds:[]};
  const text=extractAndStripThoughtSpans(beat.prose).publicProse;
  const known=new Set(beat.witnesses.filter(w=>w.clarity==="clear" || w.clarity==="visual_only" &&
    !beat.partName.startsWith("player-speech") && w.perceivedText===text).map(w=>w.actorId));
  if (beat.membraneAcl && beat.membraneAcl.visibility!=="public")
    for (const seat of known) if (!beat.membraneAcl.knownSeatIds.includes(seat)) known.delete(seat);
  return {visibility:known.size ? "restricted" : "secret",knownSeatIds:[...known]};
}
export function perceived(w:Witness) {
  const text=extractAndStripThoughtSpans(w.perceivedText).publicProse;
  return w.clarity==="muffled" || w.clarity==="indistinct" ? JSON.stringify(w.token ?? muffledToken(text)) : text;
}
export interface Beat {
  artifacts?:readonly import("../../kernel/prose").DiegeticArtifact[];
  filings?:import("../company/lanes").Filing[];
  reviewedObjections?:import("../company/lanes").ReviewedObjection[];
  sceneFocalizerActorId?:string;
  membraneAcl?:BeatMembraneAcl;
  entryPoints?:EntryPoints;
  portrayals?:{actorId:string;portrayalMode:PortrayalMode;bid?:string}[];
  trace?:{calls:Data[];callPayloads:Record<string,unknown>};
  playedBy?:"understudy";
  inferredByUnderstudy?:boolean;
  playerSeatId?:string;
  speakerSpans?:readonly SpeakerSpan[];
  receipts?:readonly Data[];
  mutations?:readonly {actorId:string;action:string}[];
  partName: string; prose: string; authorSeatId: string;
  placeId?: string; mode?: BeatExecutionMode; beatId?: string;
  entityIds?: string[];
  witnesses?: readonly Witness[];
}
export interface Witness {
  token?:MuffledAcousticToken;
  actorId: string;
  perceivedText: string;
  addressed?: boolean;
  clarity: "clear" | "visual_only" | "muffled" | "indistinct";
}
export interface StoredBeat {
  beat_actor_entry_points:EntryPoints;
  artifacts_jsonb:import("../../kernel/prose").DiegeticArtifact[];
  scene_focalizer_actor_id:string|null; membrane_acl:BeatMembraneAcl;
  beat_index: number; part_name: string; prose_literal: string; speaker_spans: SpeakerSpan[];
  world_clock_ms: number; reality_id: string; place_id: string | null; receipt_ids: string[]; take_id: string;
}
export interface Schedule {
  blueprintId: string; scheduleId: string; entityId: string; periodKey: string;
  componentId: string; semver: string; changes: Data;
}
export interface TakeState {
  beatActorEntryPoints?:Record<number,EntryPoints>;
  callPayloads?:Record<string,unknown>;
  tableSeats?:readonly import("../company/workflows").PlayerInput[];
  playerSeatId?:string;
  stateSeq?: number;
  turnFaults?: import("../../kernel/types").BlueprintBudgetFault[];
  realityId: string; startClock: number; endClock: number;
  schedules?: Schedule[]; changedEntities?: string[];
  prefix?: { takeId: string; before: number };
  causalTake?: string;
  outcomes?: Data;
  rulingAnswer?: string;
  artifactId?: string;
  outlineId?: string;
  calls?: readonly Data[];
  revision?: number;
  feedback?: string[];
}
export interface Take {
  beat_actor_entry_points:Record<number,EntryPoints>;
  branch_id: string; cap: string;
  take_id: string; active_take_id: string; workflow_kind: TurnWorkflowKind; provenance: TakeState;
  prng_seed: string; pre_turn_state_seq: string; post_turn_state_seq: string; regeneration_feedback: string | null;
  phase_b1_status: string; phase_b2_status: string;
}
// Literary turns and world revisions advance independently. A parent's next
// turn can have a low literary number even though it happened after the fork.
export function visibleTurn(sql: DB) {
  return sql`c.world_id=l.wid AND c.branch_id=l.bid AND EXISTS (
    SELECT 1 FROM rpe_v5.rpe_chronicle_take v WHERE v.world_id=c.world_id AND v.branch_id=c.branch_id
      AND v.turn_seq=c.turn_seq AND v.take_id=c.active_take_id
      AND coalesce(nullif(v.post_turn_state_seq,0),c.committed_state_seq)<=l.cap LIMIT 1)`;
}

export function turnAt(sql: DB, ref: TurnRef) {
  return sql`${lineage(sql,ref)}, chosen AS (
    SELECT c.*,l.cap FROM lineage l JOIN rpe_v5.rpe_chronicle_turn c ON ${visibleTurn(sql)}
    WHERE c.turn_seq=${ref.turnSeq} ORDER BY l.hop DESC LIMIT 1
  )`;
}

// A promise remains on its original turn. Its fulfillment can happen on a
// descendant, or on the parent after this branch's cut. Resolve that pointer
// identically for the barrier and the forensic view (receipt r, slice l).
export function promiseSuccessor(sql: DB, ref: BranchRef) {
  return sql`CASE WHEN r.branch_id=${ref.branchId} THEN r.superseded_by_receipt_id ELSE (
    SELECT done.receipt_id FROM lineage d JOIN rpe_v5.rpe_kernel_receipt done
      ON done.world_id=d.wid AND done.branch_id=d.bid AND done.literary_turn_seq=r.literary_turn_seq
    WHERE d.hop>=l.hop AND (done.receipt_id=r.superseded_by_receipt_id OR
      (done.op_kind='promise_delivery' AND done.before_slice->>'promiseReceiptId'=r.receipt_id::text))
      AND done.state_seq<=d.cap
    ORDER BY d.hop DESC,done.receipt_id LIMIT 1
  ) END`;
}

export async function takeAt(sql: DB, ref: TurnRef, takeId?: string) {
  const [take] = await sql<Take[]>`WITH ${turnAt(sql,ref)}
    SELECT t.branch_id,t.cap,k.take_id,t.active_take_id,t.workflow_kind,k.beat_actor_entry_points,k.provenance-'callPayloads' AS provenance,k.prng_seed::text,
      k.pre_turn_state_seq,coalesce(nullif(k.post_turn_state_seq,0),t.committed_state_seq) AS post_turn_state_seq,k.regeneration_feedback,t.phase_b1_status,t.phase_b2_status
    FROM chosen t JOIN rpe_v5.rpe_chronicle_take k USING (world_id,branch_id,turn_seq)
    WHERE k.take_id=coalesce(${takeId ?? null},t.active_take_id)
      AND coalesce(nullif(k.post_turn_state_seq,0),t.committed_state_seq)<=t.cap LIMIT 1`;
  if (!take) throw problem("not_found", 404);
  return take;
}

// Called only inside the child's locked write, after rechecking the take.
// Preserve every attempt and its sparse prefix links. Evidence UUIDs continue
// to name the original immutable receipts, never copies owned by the child.
export async function localizeTurn(tx: TransactionSql, ref: TurnRef, take: Take) {
  const { worldId, branchId, turnSeq } = ref;
  if (take.branch_id === branchId) return;
  const source = tx`world_id=${worldId} AND branch_id=${take.branch_id} AND turn_seq=${turnSeq}`;
  const copied = await tx`INSERT INTO rpe_v5.rpe_chronicle_turn
    (world_id,branch_id,turn_seq,active_take_id,committed_state_seq,prior_committed_state_seq,workflow_kind,situations,player_input_raw,player_channels,
      phase_b1_status,phase_b2_status,bookmarked,chapter_title,created_at,exclude_player_input,exclude_ai_reply,send_time_leave_out,path_epoch)
    SELECT world_id,${branchId},turn_seq,active_take_id,committed_state_seq,prior_committed_state_seq,workflow_kind,situations,player_input_raw,player_channels,
      phase_b1_status,phase_b2_status,bookmarked,chapter_title,created_at,exclude_player_input,exclude_ai_reply,send_time_leave_out,path_epoch
    FROM rpe_v5.rpe_chronicle_turn t WHERE ${source} AND active_take_id=${take.active_take_id}
      AND EXISTS (SELECT 1 FROM rpe_v5.rpe_chronicle_take k WHERE ${source} AND k.take_id=t.active_take_id
        AND coalesce((k.provenance->>'revision')::int,0)=${take.provenance.revision ?? 0} LIMIT 1 FOR SHARE)
    LIMIT 1 FOR SHARE`;
  if (!copied.count) throw problem("head_seq_conflict",409);
  let after: string | null = null;
  for (;;) {
    const [page]: { take_id: string; size: number }[] = await tx`WITH copied AS (INSERT INTO rpe_v5.rpe_chronicle_take
      (world_id,branch_id,turn_seq,take_id,swipe_mode,regeneration_feedback,starred,pre_turn_state_seq,post_turn_state_seq,beat_actor_entry_points,
        prng_seed,provenance,created_at,path_epoch,pre_draft_checkpoint_jsonb,pre_release_checkpoint_jsonb)
      SELECT world_id,${branchId},turn_seq,take_id,swipe_mode,regeneration_feedback,starred,pre_turn_state_seq,post_turn_state_seq,beat_actor_entry_points,
        prng_seed,provenance,created_at,path_epoch,pre_draft_checkpoint_jsonb,pre_release_checkpoint_jsonb FROM rpe_v5.rpe_chronicle_take WHERE ${source}
        AND coalesce(nullif(post_turn_state_seq,0),${take.post_turn_state_seq}::bigint)<=${take.cap}
        AND (${after}::text IS NULL OR take_id>${after}) ORDER BY take_id LIMIT 200 RETURNING take_id)
      SELECT take_id,count(*) OVER()::int AS size FROM copied ORDER BY take_id DESC LIMIT 1`;
    if (!page || page.size < 200) break;
    after = page.take_id;
  }
  let last: { take_id: string; beat_index: number } | undefined;
  for (;;) {
    const [page]: { take_id: string; beat_index: number; size: number }[] = await tx`WITH copied AS (INSERT INTO rpe_v5.rpe_chronicle_beat
      (world_id,branch_id,turn_seq,take_id,beat_index,part_name,reality_id,place_id,scene_focalizer_actor_id,world_clock_ms,prose_literal,
        speaker_spans,artifacts_jsonb,membrane_acl,receipt_ids,beat_actor_entry_points)
      SELECT world_id,${branchId},turn_seq,take_id,beat_index,part_name,reality_id,place_id,scene_focalizer_actor_id,world_clock_ms,prose_literal,
        speaker_spans,artifacts_jsonb,membrane_acl,receipt_ids,beat_actor_entry_points FROM rpe_v5.rpe_chronicle_beat b WHERE ${source}
        AND EXISTS (SELECT 1 FROM rpe_v5.rpe_chronicle_take k WHERE k.world_id=b.world_id AND k.branch_id=${branchId}
          AND k.turn_seq=b.turn_seq AND k.take_id=b.take_id LIMIT 1)
        ${last ? tx`AND (take_id,beat_index)>(${last.take_id},${last.beat_index})` : tx``}
      ORDER BY take_id,beat_index LIMIT 200 RETURNING take_id,beat_index)
      SELECT take_id,beat_index,count(*) OVER()::int AS size FROM copied ORDER BY take_id DESC,beat_index DESC LIMIT 1`;
    if (!page || page.size < 200) break;
    last = page;
  }
}

export function beatSlice(sql: DB, ref: BranchRef, turn: number, take: string) {
  const source = sql`(WITH ${turnAt(sql,{ ...ref,turnSeq:turn })} SELECT t.branch_id FROM chosen t
    JOIN rpe_v5.rpe_chronicle_take k USING(world_id,branch_id,turn_seq)
    WHERE k.take_id=${take} AND coalesce(nullif(k.post_turn_state_seq,0),t.committed_state_seq)<=t.cap LIMIT 1)`;
  return storedBeats(sql,{ worldId:ref.worldId,branchId:source },turn,take);
}

// A fork stores one exclusive boundary. Descending bounds avoid revisiting any
// inherited beat. The same SQL resolves the active view, indexing and comparison.
export function storedBeats(sql: DB, ref: { worldId: string; branchId: string | Fragment }, turn: number | Fragment,
  take: string | Fragment) {
  return sql`WITH RECURSIVE parts AS (
    SELECT k.branch_id,k.take_id,k.provenance->'prefix' AS base,2147483647 AS stop
    FROM rpe_v5.rpe_chronicle_take k WHERE k.world_id=${ref.worldId} AND k.branch_id=${ref.branchId}
      AND k.turn_seq=${turn} AND k.take_id=${take}
    UNION ALL
    SELECT k.branch_id,k.take_id,k.provenance->'prefix',least(p.stop,(p.base->>'before')::int)
    FROM parts p JOIN rpe_v5.rpe_chronicle_take k ON k.world_id=${ref.worldId} AND k.branch_id=p.branch_id
      AND k.turn_seq=${turn} AND k.take_id=p.base->>'takeId'
  ) SELECT b.* FROM parts p JOIN rpe_v5.rpe_chronicle_beat b ON b.world_id=${ref.worldId}
    AND b.branch_id=p.branch_id AND b.turn_seq=${turn} AND b.take_id=p.take_id AND b.beat_index<p.stop
    AND b.beat_index>=coalesce((p.base->>'before')::int,0)`;
}

export interface ReceiptInput {
  actor: string; kind: string; summary: string; realityId: string; clock: number;
  index?: number; placeId?: string | null; entityIds?: string[];
  before?: Data; after?: Data; blueprintId?: string; semver?: string;
}

export async function receipt(tx: TransactionSql, ref: TakeRef, r: ReceiptInput, id = crypto.randomUUID()) {
  await tx`INSERT INTO rpe_v5.rpe_kernel_receipt
    (receipt_id,world_id,branch_id,reality_id,state_seq,literary_turn_seq,take_id,beat_index,world_clock_ms,actor_seat,op_kind,
     target_entity_ids,target_place_id,before_slice,after_slice,worded_summary,sovereignty_snapshot,
     blueprint_id,blueprint_semver,created_at)
    SELECT ${id},world_id,branch_id,${r.realityId},head_seq,${ref.turnSeq},${ref.takeId},${r.index ?? 0},${r.clock},
      ${r.actor},${r.kind},${r.entityIds ?? []},${r.placeId ?? null},${json(tx,r.before ?? {})},${json(tx,r.after ?? {})},
      ${r.summary},sovereignty_profile,${r.blueprintId ?? null},${r.semver ?? null},${Date.now()}
    FROM rpe_v5.rpe_branch WHERE world_id=${ref.worldId} AND branch_id=${ref.branchId}`;
  return id;
}

export async function witness(tx: TransactionSql, ref: TurnRef, reality: string, index: number,
  receiptId: string, w: Witness) {
  const [row] = await tx`INSERT INTO rpe_v5.rpe_cast_sensory_inbox
    (sensory_id,world_id,branch_id,reality_id,actor_id,state_seq,literary_turn_seq,beat_index,source_receipt_id,clarity,perceived_text,encoding_state)
    SELECT gen_random_uuid(),world_id,branch_id,${reality},${w.actorId},head_seq,${ref.turnSeq},${index},${receiptId},
      ${w.clarity},${perceived(w)},'heard_waiting' FROM rpe_v5.rpe_branch
    WHERE world_id=${ref.worldId} AND branch_id=${ref.branchId} RETURNING sensory_id`;
  return row.sensory_id as string;
}

// A released prefix is durable before the next movement starts. Until the
// literary head CAS, only the live run can see it. Receipt and witness effects
// belong to the final transaction. A retry must match the frozen prose.
export async function persistMovement(tx:TransactionSql,ref:TakeRef,beat:Beat,index:number,clock:number,
  realityId:string,spans:readonly SpeakerSpan[],receiptId?:string) {
  const saved=await tx`INSERT INTO rpe_v5.rpe_chronicle_beat AS prior
    (world_id,branch_id,turn_seq,take_id,beat_index,part_name,reality_id,place_id,scene_focalizer_actor_id,
      membrane_acl,world_clock_ms,prose_literal,speaker_spans,artifacts_jsonb,receipt_ids,beat_actor_entry_points)
    VALUES (${ref.worldId},${ref.branchId},${ref.turnSeq},${ref.takeId},${index},${beat.partName},${realityId},
      ${beat.placeId ?? null},${beat.sceneFocalizerActorId ?? null},${json(tx,beatAudience(beat))},${clock},${beat.prose},
      ${json(tx,spans)},${json(tx,beat.artifacts ?? [])},${receiptId?[receiptId]:[]}::uuid[],${json(tx,beat.entryPoints ?? {})})
    ON CONFLICT (world_id,branch_id,turn_seq,take_id,beat_index) DO UPDATE SET receipt_ids=excluded.receipt_ids,
      beat_actor_entry_points=excluded.beat_actor_entry_points
      WHERE cardinality(prior.receipt_ids)=0 AND prior.part_name=excluded.part_name
        AND prior.prose_literal=excluded.prose_literal AND prior.place_id IS NOT DISTINCT FROM excluded.place_id
        AND prior.speaker_spans=excluded.speaker_spans AND prior.artifacts_jsonb=excluded.artifacts_jsonb
        AND prior.membrane_acl=excluded.membrane_acl`;
  if (!saved.count) throw problem("head_seq_conflict",409);
}

// CORE §16.5. Dialogue tags may split a bid. Mechanical receipts describe
// actions in the engine's words and are never evidence of a dialogue edit.
function dialogueEdited(spans:readonly string[],bid?:string) {
  if (!spans.length) return false;
  const normalize=(text:string)=>text.normalize("NFC").toLowerCase();
  const clean=(text:string)=>text.replace(/[^\p{L}\p{N}]/gu,"");
  const original=normalize(bid ?? ""),compact=clean(original);
  if (!compact) return true;
  if (spans.every(span=>compact.includes(clean(normalize(span))))) return false;
  const spoken=normalize(spans.join("\n"));
  let words=/[\p{L}\p{N}]{3,}/gu;
  let tokens=spoken.match(words) ?? [];
  if (tokens.length<2) {
    words=/[\p{L}\p{N}]+/gu;
    tokens=spoken.match(words) ?? [];
  }
  const offered=new Set(original.match(words) ?? []);
  const recall=tokens.filter(token=>offered.has(token)).length/tokens.length;
  return recall<0.45;
}

export async function storeBeat(tx: TransactionSql, ref: TakeRef, beat: Beat, index: number, clock: number,
  realityId: string, spans: readonly SpeakerSpan[], kind = "beat", before?: Data) {
  const membraneAcl=beatAudience(beat);
  const prose=extractAndStripThoughtSpans(beat.prose).publicProse;
  const entries=beat.entryPoints={...beat.entryPoints};
  // A previous movement's canon cursor is not evidence of another wake.
  for (const key of Object.keys(entries)) if (key.startsWith("character:") &&
    !beat.portrayals?.some(p=>p.portrayalMode==="dedicated_agent" && key==="character:"+p.actorId)) delete entries[key];
  const enacted:Record<string,PortrayalMode>=Object.create(null);
  const own=new Map<string,string[]>(),spoken=new Map<string,string[]>();
  const add=(target:Map<string,string[]>,actor:string,text:string)=>{
    const acts=target.get(actor) ?? [];
    acts.push(text);
    target.set(actor,acts);
  };
  for (const span of spans) {
    const text=beat.prose.slice(span.start,span.end);
    add(spoken,span.speakerEntityId,text);
    add(own,span.speakerEntityId,text);
  }
  for (const act of beat.mutations ?? []) add(own,act.actorId,act.action);
  const cast=new Map(beat.portrayals?.map(p=>[p.actorId,p]));
  for (const actorId of own.keys()) if (!cast.has(actorId) && actorId!==beat.playerSeatId)
    cast.set(actorId,{actorId,portrayalMode:"direct_authorial"});
  for (const [actorId,{portrayalMode,bid}] of cast) {
    if (portrayalMode==="post_release_agent") continue;
    const key="character:"+actorId,dedicated=portrayalMode==="dedicated_agent";
    const point=dedicated ? entries[key] : undefined;
    const actions=own.get(actorId) ?? [];
    const edited=dedicated && dialogueEdited(spoken.get(actorId) ?? [],bid);
    const enactedBySelf=!!actions.length || !dedicated || beat.authorSeatId===key || !!bid?.trim();
    if (enactedBySelf) enacted[actorId]=portrayalMode;
    entries[key]={...point ?? {entryId:"0",activeCanonRevs:{}},portrayalMode,enactedBySelf,
      needsSettlement:!point || edited};
  }
  const id = await receipt(tx, ref, { actor: beat.authorSeatId, kind, summary: prose,
    realityId, clock, index, placeId: beat.placeId, entityIds: beat.entityIds, before,
    after: { prose, membraneAcl,enacted,actions:beat.mutations, playedBy:beat.playedBy,inferredByUnderstudy:beat.inferredByUnderstudy, mode:beat.mode,beatId:beat.beatId,wake:false } });
  await persistMovement(tx,ref,beat,index,clock,realityId,spans,id);
  const sensoryIds: string[] = [];
  const observers=new Map(beat.witnesses?.map(w=>[w.actorId,w]));
  for (const [actorId,parts] of own) if (!observers.has(actorId) && enacted[actorId] && kind==="beat" && beat.witnesses)
    observers.set(actorId,{actorId,clarity:"clear",perceivedText:parts.join("\n")});
  const admitted:Witness[]=[];
  for (const w of observers.values()) {
    if (w.clarity==="clear" && !membraneAcl.knownSeatIds.includes(w.actorId)) {
      const text=own.get(w.actorId)?.join("\n");
      if (text) admitted.push({...w,perceivedText:text});
    } else admitted.push(w);
  }
  for (const w of admitted) sensoryIds.push(await witness(tx,ref,realityId,index,id,w));
  if (beat.witnesses) beat.witnesses=admitted;
  await tx`UPDATE rpe_v5.rpe_chronicle_take SET beat_actor_entry_points=jsonb_set(beat_actor_entry_points,
    ARRAY[${String(index)}]::text[],${json(tx,entries)}) WHERE world_id=${ref.worldId} AND branch_id=${ref.branchId}
    AND turn_seq=${ref.turnSeq} AND take_id=${ref.takeId}`;
  return sensoryIds;
}

export async function insertTake(tx: TransactionSql, ref: TakeRef, mode: string, seed: string,
  preTurnStateSeq: number, state: TakeState & { stateSeq: number }, feedback?: string) {
  await tx`INSERT INTO rpe_v5.rpe_chronicle_take
    (world_id,branch_id,turn_seq,take_id,swipe_mode,regeneration_feedback,pre_turn_state_seq,post_turn_state_seq,beat_actor_entry_points,prng_seed,provenance,created_at)
    VALUES (${ref.worldId},${ref.branchId},${ref.turnSeq},${ref.takeId},${mode},${feedback ?? null},${preTurnStateSeq},${state.stateSeq},
      ${json(tx,state.beatActorEntryPoints ?? {})},${seed},${json(tx,state)},${Date.now()})`;
  if (mode!=="initial") await installRevision(tx,ref,mode,state.stateSeq);
}

export async function setClock(tx: TransactionSql, ref: BranchRef, reality: string, clock: number) {
  if (!Number.isFinite(clock)) throw problem("schema_invalid");
  const updated = await tx`UPDATE rpe_v5.rpe_reality SET clock_epoch_ms=${clock}
    WHERE world_id=${ref.worldId} AND branch_id=${ref.branchId} AND reality_id=${reality}`;
  if (updated.count) return;
  const h = await realityAt(tx, scopeAt(await branch(tx,ref), { ...ref, realityId: reality }));
  if (!h) throw problem("not_found",404);
  await tx`INSERT INTO rpe_v5.rpe_reality(world_id,branch_id,reality_id,label,source_kind,source_world_id,
    source_revision_id,source_turn_seq,clock_epoch_ms,clock_rate_ratio,active_scene,linked_world_id)
    VALUES (${ref.worldId},${ref.branchId},${reality},${h.label},${h.sourceKind},${h.sourceWorldId},
      ${h.sourceRevisionId ?? null},${h.sourceTurnSeq ?? null},${clock},${h.clockRateRatio},${h.activeScene},${h.linkedWorldId ?? null})`;
}
