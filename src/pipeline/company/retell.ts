// CORE §§6.1–3. Reuse the Company at the selected take's perceptual cut.
// The change supplies the fork points and constraints, never the casting order.
import type { Sql } from "postgres";
import { AsyncLocalStorage } from "node:async_hooks";
import type { RphTurnHost } from "./orchestrator";
import type { CompanyRun } from "./lanes";
import { restoreTranscripts } from "./checkpoints";
import { playerIntent, quotedSpeech, roster, agency, violation, type PlayerInput } from "./workflows";
import { beatSlice, lockBranch, problem, takeAt, type Beat, type Data, type EntryPoints, type StoredBeat } from "../phase-a/store";
import { effective, readCut } from "../../kernel/cow/read";
import { extractAndStripThoughtSpans, literalBrackets, inputForSeat, parseFiveChannelInput, type OocMode } from "../prose";
import type { FiveChannelInput, NewestInputMode } from "../../kernel/types";
import { compileSeatPrompt, recordSeatPrompt } from "../zones";
import { composeDraft, type DraftBeat } from "../phase-a/draft";
import { projectWitnesses } from "../phase-a/spatial";
import { material } from "../blueprints";
import { claimKeys } from "../claims";
import type { Deliberation } from "../phase-a";

// The swipe callback crosses the API's host boundary. Keep its trusted
// cut and cleanup with that invocation, out of the model-facing change.
export interface SwipeScope {
  takeId:string; priorTakeId:string; expectedHeadSeq:number; asOfStateSeq?:number;
  priorBranchId?:string; startClock?:number;
  run?:CompanyRun; replayBranch?:()=>Promise<string>; rollback?:()=>Promise<void>;
}
export const swipeScope=new AsyncLocalStorage<SwipeScope>();

// A just-forked seat can still have no local entry. Its inherited head is
// the fork point. A seat with neither is genuinely empty.
async function seatHeads(sql:Sql,id:string,run:CompanyRun) {
  const actors=run.client.getSnapshot().actors;
  const pins=await sql`SELECT c.id,e.id entry,c.record::jsonb->'parent' parent FROM rph_conversations c
    LEFT JOIN LATERAL (SELECT id FROM rph_entries WHERE session_id=c.session_id AND conversation_id=c.id
      ORDER BY id DESC LIMIT 1) e ON true
    WHERE c.session_id=${id} AND c.id=ANY(${actors.map(a=>a.conversationId)}::bigint[]) LIMIT ${actors.length}`;
  const byId=new Map(pins.map(p=>[Number(p.id),p]));
  return new Map(actors.map(actor=>{
    const pin=byId.get(actor.conversationId);
    if (!pin) throw problem("missing_turn_checkpoint",409);
    return [actor.id,{actor,entryId:Number(pin.entry ?? pin.parent?.at ?? 0)}];
  }));
}

export async function retell(sql:Sql,host:RphTurnHost,run:CompanyRun,worldId:string,branchId:string,
  ...[ref,change]:Parameters<RphTurnHost["retell"]>) {
  const {client}=run,id=host.multiplex.id;
  if (ref.worldId!==worldId || ref.branchId!==branchId) throw problem("seat_forbidden",403);
  if (change.takeId && change.takeId!==run.takeId) throw problem("target_changed",409);
  run.retelling=true;
  const fresh=change.mode==="afresh",swipe=change.operation==="swipe" ? swipeScope.getStore() : undefined;
  const source=swipe?.priorBranchId ? {...ref,branchId:swipe.priorBranchId} : ref;
  const prior=await takeAt(sql,source),from=change.fromBeatIndex ?? 0;
  const stateSeq=swipe?.priorBranchId ? swipe.expectedHeadSeq : Number(fresh ? prior.pre_turn_state_seq:prior.post_turn_state_seq);
  if (fresh && !swipe) throw problem("missing_turn_checkpoint",409);
  const head=await sql.begin(tx=>lockBranch(tx,ref,swipe?.expectedHeadSeq));
  if (head.sessionId!==id) throw problem("target_changed",409);
  if (swipe) {
    if (swipe.takeId!==run.takeId || swipe.priorTakeId!==prior.take_id ||
      fresh && swipe.asOfStateSeq!==stateSeq) throw problem("head_seq_conflict",409);
    swipe.run=run;
    run.asOfStateSeq=swipe.asOfStateSeq;
    run.replayBranch=swipe.replayBranch;
    // Pi forks rebind the standing seats independently of the Chronicle
    // transaction. Keep their old heads available if generation or CAS fails.
    const before=await seatHeads(sql,id,run);
    swipe.rollback=async()=>{
      const aborted=await client.abortEpoch({runEpochId:run.runId,silent:true});
      if (!aborted.ok) throw problem("target_changed",409);
      const after=await seatHeads(sql,id,run);
      const restored=await Promise.allSettled([...after].map(async([seat,{actor,entryId}])=>{
        const pin=before.get(seat);
        if (!pin && !run.conversations.has(seat)) return;
        if (pin && pin.actor.conversationId===actor.conversationId && pin.entryId===entryId) return;
        if (pin?.entryId) {
          await client.fork({conversationId:pin.actor.conversationId,entryId:pin.entryId,
            rebindActorId:seat,actorName:pin.actor.name,standing:pin.actor.standing});
        } else if (entryId && !await client.windowOp({conversationId:actor.conversationId,
          action:"handoff",expectedHeadEntryId:entryId})) throw problem("target_changed",409);
      }));
      const errors=restored.flatMap(r=>r.status==="rejected"?[r.reason]:[]);
      if (errors.length) throw new AggregateError(errors,"Could not restore all standing seats after the interrupted swipe.");
    };
  }
  const restored=change.operation==="swipe" && await restoreTranscripts(sql,{...ref,branchId:prior.branch_id},
    prior.take_id,id,client,fresh,!!swipe?.priorBranchId,branchId);
  const rows:Pick<StoredBeat,"beat_index"|"prose_literal"|"artifacts_jsonb"|"speaker_spans"|"part_name"|"place_id"|"scene_focalizer_actor_id">[]=[];
  for (;;) {
    const page=await sql<typeof rows>`SELECT beat_index,part_name,place_id,scene_focalizer_actor_id,speaker_spans,artifacts_jsonb,
      CASE WHEN beat_index>=${from} THEN prose_literal ELSE '' END AS prose_literal
      FROM (${beatSlice(sql,source,ref.turnSeq,prior.take_id)}) b WHERE beat_index>${rows.at(-1)?.beat_index ?? -1}
      ORDER BY beat_index LIMIT 32`;
    rows.push(...page);
    if (page.length<32) break;
  }
  const continuing=change.operation==="continue",line=prior.workflow_kind==="line";
  const suffix=continuing ? rows.slice(-1) : rows.filter(r=>r.beat_index>=from);
  if (!suffix.length || !continuing && suffix[0].beat_index!==from) throw problem("not_found",404);
  const [input]=await sql`SELECT player_channels,player_input_raw FROM rpe_v5.rpe_chronicle_turn WHERE world_id=${worldId}
    AND branch_id=${prior.branch_id} AND turn_seq=${ref.turnSeq} LIMIT 1`;
  const {player_channels, ...instructions}=change;
  const rawChannels=(player_channels ?? input?.player_channels ?? {}) as Record<string,unknown>;
  const channels=Object.fromEntries((["action","speech","thought","proseGuidance","ooc"] as const)
    .flatMap(key=>typeof rawChannels[key]==="string" ? [[key,rawChannels[key]]] : [])) as FiveChannelInput;
  const oocMode=rawChannels.oocMode==="pure_ruling" || rawChannels.oocMode==="turn_direction" ? rawChannels.oocMode as OocMode : undefined;
  const newestInputMode=rawChannels.newestInputMode==="normal" || rawChannels.newestInputMode==="directive" || rawChannels.newestInputMode==="leave_out"
    ? rawChannels.newestInputMode as NewestInputMode : undefined;
  const targetedReplySeatId=typeof rawChannels.targetedReplySeatId==="string" ? rawChannels.targetedReplySeatId : undefined;
  const targetedReplySeatName=typeof rawChannels.targetedReplySeatName==="string" ? rawChannels.targetedReplySeatName : undefined;
  const playerId=(name:string)=>/^player-(?:action|speech)-(.+)$/.exec(name)?.[1];
  const recorded=rows.find(r=>playerId(r.part_name));
  const seatId=prior.provenance.playerSeatId ?? (recorded && playerId(recorded.part_name));
  const lineId=line ? suffix[0].speaker_spans[0]?.speakerEntityId : undefined;
  const table=prior.provenance.tableSeats ?? [];
  const places=[...new Set(rows.flatMap(row=>row.place_id ? [row.place_id] : []))];
  if (rows.some(r=>!r.place_id)) {
    // CORE §15.6.2. An old take may have no recorded room. Resolve
    // attendance at the replay cut, never against the present-day roster.
    const cut=await readCut(sql,{...ref,asOfStateSeq:stateSeq,realityId:prior.provenance.realityId});
    const [row]=await sql`with people as materialized (
        select entity_id,place_id,state_json#>>'{attributes,pov}'='true' pov,alive_or_intact
        from (${effective(sql,cut,{kind:"person"})}) p
        where not deleted and place_id is not null and standing<>'retired')
      select (select place_id from people where entity_id=${seatId ?? null}) seat,
        coalesce((select place_id from people where entity_id=b.active_pov_entity_id),
          (select place_id from people where alive_or_intact and pov order by entity_id limit 1)) pov
      from rpe_v5.rpe_branch b where world_id=${worldId} and branch_id=${branchId}`;
    const fallback=[...new Set([...table.flatMap(s=>s.placeId ? [s.placeId] : []),row?.seat,row?.pov]
      .filter((v):v is string=>!!v))];
    for (const id of fallback) if (!places.includes(id)) places.push(id);
    for (const beat of rows) if (!beat.place_id) {
      const actor=playerId(beat.part_name) ?? beat.scene_focalizer_actor_id;
      beat.place_id=table.find(s=>s.seatId===actor)?.placeId ?? fallback[0] ?? places[0] ?? null;
    }
  }
  const points=prior.beat_actor_entry_points ?? {};
  const last=(p:Record<number,EntryPoints>)=>Object.values(p ?? {}).at(-1) ?? {};
  const prev=ref.turnSeq>1 ? last((await takeAt(sql,{...ref,turnSeq:ref.turnSeq-1})).beat_actor_entry_points):{};
  const entries:EntryPoints={...(continuing ? last(points) : from ? points[from-1] : prev)};
  const anchorFor=(actor:string)=>{
    if (restored) return {entryId:undefined,conversationId:restored.seats[actor]?.conversationId};
    const first=Object.values(points).find(p=>p[actor])?.[actor];
    const before=entries[actor]?.entryId ?? (Number(first?.previousEntryId)>0 ? first?.previousEntryId:first?.firstEntryId);
    return {entryId:!continuing && Number(before)>0 ? Number(before) : undefined,
      conversationId:entries[actor]?.conversationId ?? first?.conversationId};
  };
  const cast=await roster(sql,ref,places,[...table.map(p=>p.seatId),...seatId ? [seatId] : [],
    ...lineId ? [lineId] : []],stateSeq);
  const humans=cast.filter(p=>p.human);
  // Old single-player takes predate the recorded seat id. Never grant one
  // player's mandate to several PCs when the original owner is ambiguous.
  const owner=cast.find(p=>p.entityId===seatId) ?? (!seatId && humans.length===1 ? humans[0] : undefined);
  const players:PlayerInput[]=table.length ? [...table] : owner && newestInputMode!=="directive" ? [{seatId:owner.entityId,channels,
    placeId:recorded?.place_id ?? owner.placeId,quotedSpeech:!player_channels && quotedSpeech(input?.player_input_raw,channels)}] : [];
  for (const p of cast) if (players.some(player=>player.seatId===p.entityId)) {
    p.human=true;
    p.role="understudy";
  }
  const lineActor=line && cast.find(p=>p.entityId===lineId);
  if (lineActor && lineActor.human && lineActor.mode==="spirit" && !playerIntent(players.find(p=>p.seatId===lineId)).trim()) violation();
  if (line && (!lineActor || lineActor.human && ["off","mind","human_only"].includes(lineActor.mode))) violation();
  const trace={calls:[] as Data[],callPayloads:{}};
  // With no raw source the saved note is the whole directive. Pass it as
  // one literal piece so embedded quotes and markers stay part of the note.
  const raw=input?.player_input_raw;
  const explicit={...channels};
  if (newestInputMode==="directive" && !raw?.trim() && channels.proseGuidance?.trim()) {
    explicit.action=channels.proseGuidance;
    delete explicit.speech;
  }
  const parsed=parseFiveChannelInput(raw ?? "",explicit,oocMode,newestInputMode);
  const parts:Beat[]=continuing?[]:suffix.flatMap(row=>{
    const playerSeatId=playerId(row.part_name);
    return playerSeatId ? [{playerSeatId,partName:row.part_name,prose:row.prose_literal,speakerSpans:row.speaker_spans,artifacts:row.artifacts_jsonb,
      placeId:row.place_id ?? undefined,sceneFocalizerActorId:row.scene_focalizer_actor_id ?? undefined,authorSeatId:host.author}]:[];
  });
  // Reconstruct arrivals at the replay cut, before Cast sees the move.
  await Promise.all(parts.map(async part=>{
    part.witnesses=await projectWitnesses(sql,ref,part,stateSeq,undefined,part.playerSeatId);
  }));
  const realityId=prior.provenance.realityId,startClock=swipe?.startClock ?? prior.provenance.startClock;
  const resources=await material(sql,{...ref,placeIds:places,actorIds:players.map(p=>p.seatId)},
    {...head,headSeq:stateSeq,realityId,clock:startClock},host.guidanceRoot);
  const originalActors=new Set(Object.entries(points).filter(([index])=>Number(index)>=from).flatMap(([,p])=>Object.keys(p)));
  for (const call of prior.provenance.calls ?? []) if (typeof call.seatId==="string" && Number(call.beatIndex)>=from)
    originalActors.add(call.seatId);
  const firstWake=new Set<string>(),consulted=new Set<string>();
  if (change.mode==="play_carry") for (const actor of originalActors)
    if (actor.startsWith("character:")) consulted.add(actor.slice(10));
  const active=cast.filter(p=>p.tier!=="parked" && (p.human ? p.mode!=="off" &&
    (p.mode!=="spirit" || playerIntent(players.find(s=>s.seatId===p.entityId)).trim()) :
    p.tier==="principal" || p.tier==="supporting" || originalActors.has("character:"+p.entityId)));
  const plan:Deliberation={...ref,takeId:run.takeId,stateSeq,cast,active,places,players,parts,historical:true,
    workflow:prior.workflow_kind,lineActorId:lineId,realityId,startClock,endClock:fresh?startClock:prior.provenance.endClock,
    retelling:{...instructions,fromBeatIndex:from,...continuing && {movementCount:1},
      original:fresh ? undefined:suffix.map(b=>({partId:b.part_name,placeId:b.place_id,
        text:extractAndStripThoughtSpans(b.prose_literal).publicProse}))},
    anchorFor(actor) {
      if (firstWake.has(actor)) return {conversationId:entries[actor]?.conversationId};
      firstWake.add(actor);
      return anchorFor(actor);
    },
    outcomes:change.outcomes ?? {},turnFaults:[],castResults:[],alerts:new Map(),entries,consulted,
    inputFor:(role,aligned)=>({...inputForSeat(parsed,role,aligned),
      ...targetedReplySeatId && (role==="Author" || role==="Stage Director") && {targetedReplySeatId,targetedReplySeatName}}),
    guidanceFor:resources.fragments,competenceFor:resources.competence,callPayloads:trace.callPayloads,
    recordExternal(call){trace.calls.push(call);},
    preparePrompt(actor,input,options) {
      const prompt=compileSeatPrompt({...input,guidanceFragments:[...input.guidanceFragments,...resources.fragments.zoned(actor)],
        competence:resources.competence(actor) ?? input.competence},options);
      return {prompt,async recordUsage(usage) {
        const snapshot=await recordSeatPrompt(host.context.telemetry,id,actor,prompt,usage.cacheHitRatio);
        trace.calls.push({...snapshot,...usage});
      }};
    }};
  await run.claims?.acquire(claimKeys({placeIds:places,actorIds:players.map(p=>p.seatId)}));
  await host.prepareCompany!(plan);
  if (continuing && plan.workflow!=="line" && plan.company?.movements.length!==1) throw problem("invalid_workflow",409);
  async function* rewrite() {
    for (const part of plan.parts) yield part;
    for await (const beat of await host.play(plan)) yield beat;
  }
  const completed:DraftBeat[]=[];
  run.streamingRetell=!!swipe && !table.length && !!run.movements.size;
  const draft=await composeDraft(host,run.replyId,rewrite(),{workflow:plan.workflow,completed,cast,
    // The signed Pi artifact owns a swipe prefix. A curated replay has
    // already archived its old take, so guard the resulting predecessor.
    publish:run.streamingRetell ? async beat=>{
      await run.claims?.acquire(claimKeys({entityIds:beat.entityIds,placeIds:beat.placeId?[beat.placeId]:[],
        actorIds:beat.speakerSpans?.map(s=>s.speakerEntityId)}));
      await sql.begin(async tx=>{
        const current=await lockBranch(tx,ref,swipe!.expectedHeadSeq);
        if (swipe!.priorBranchId ? current.lastTurnSeq!==ref.turnSeq-1 : current.lastTurnActiveTake!==prior.take_id)
          throw problem("target_changed",409);
        await run.claims?.assertOwned(tx);
        host.context.abortSignal?.throwIfAborted();
      });
    } : undefined,
    pacing:table.length ? "full_table_before_release" : "stream_on_beat",
    lineSeat:plan.lineActorId && "character:"+plan.lineActorId,verifyLine:host.verifyLine,
    validSeatIds:new Set(cast.map(p=>p.entityId)),
    async finalize(beat,index,source) {
      beat.placeId??=run.scenePlaceId ?? places[0];
      beat.entryPoints??={...plan.entries};
      beat.sceneFocalizerActorId??=plan.focalizer;
      if (source.playerSeatId && source.prose!==beat.prose) violation();
      if (plan.workflow==="line" && plan.lineActorId && !beat.speakerSpans?.length)
        beat.speakerSpans=[{speakerEntityId:plan.lineActorId,start:0,end:beat.prose.length}];
      if (!source.playerSeatId) await run.checkMandates(beat,cast);
      agency(beat,cast,players,consulted,source.playerSeatId ? source : undefined,run.approved);
      beat.witnesses=await projectWitnesses(sql,ref,beat,stateSeq);
      if (!source.playerSeatId) for (const result of plan.castResults) {
        if (!result.mind || result.placeId!==beat.placeId) continue;
        const actorId=result.actor.slice(10), marker="[[thought:"+actorId+"]]";
        if (beat.prose.includes(marker) || completed.some((b,i)=>i!==index && b.prose.includes(marker))) continue;
        const text=[result.mind.interiorThought,result.mind.sensoryReaction].filter(Boolean).join("\n");
        if (!text) continue;
        beat.prose+=marker+literalBrackets(text)+"[[/thought]]";
        beat.inferredByUnderstudy=true;
        beat.playedBy="understudy";
      }
    }});
  draft.beats[0].trace=trace;
  if (run.reviewedObjections.length) draft.beats[0].reviewedObjections=run.reviewedObjections;
  if (run.workflowId!=="auto") await run.fence();
  for (const filing of run.filings.values()) {
    if (run.atCutoff && filing.beatIndex>run.cutoffAfterBeatIndex!) continue;
    // Movements start at one after the player parts. Keep the same offset
    // for the draft lookup and the promise stored against the new take.
    const index = filing.beatIndex > 0 ? plan.parts.length + filing.beatIndex - 1 : filing.beatIndex;
    const beat=draft.beats[index];
    if (!beat) throw problem("invalid_promise");
    (beat.filings??=[]).push({...filing,beatIndex:index+(continuing?suffix[0].beat_index+1:from)});
  }
  return draft.beats;
}
