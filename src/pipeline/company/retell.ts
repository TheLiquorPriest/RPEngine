// CORE §§6.1–3. Reuse the Company at the selected take's perceptual cut.
// The change supplies the fork points and constraints, never the casting order.
import type { Sql } from "postgres";
import type { RphTurnHost } from "./orchestrator";
import type { CompanyRun } from "./lanes";
import { restoreTranscripts } from "./checkpoints";
import { playerIntent, quotedSpeech, roster, agency, violation, type PlayerInput } from "./workflows";
import { beatSlice, lockBranch, problem, takeAt, type Beat, type Data, type EntryPoints, type StoredBeat } from "../phase-a/store";
import { extractAndStripThoughtSpans, inputForSeat, parseFiveChannelInput } from "../prose";
import { compileSeatPrompt, recordSeatPrompt } from "../zones";
import { composeDraft } from "../phase-a/draft";
import { projectWitnesses } from "../phase-a/spatial";
import { material } from "../blueprints";
import { claimKeys } from "../claims";
import type { Deliberation } from "../phase-a";

export async function retell(sql:Sql,host:RphTurnHost,run:CompanyRun,worldId:string,branchId:string,
  ...[ref,change]:Parameters<RphTurnHost["retell"]>) {
  const {client}=run,id=host.multiplex.id;
  if (ref.worldId!==worldId || ref.branchId!==branchId) throw problem("seat_forbidden",403);
  if (change.takeId && change.takeId!==run.takeId) throw problem("target_changed",409);
  run.retelling=true;
  const prior=await takeAt(sql,ref),from=change.fromBeatIndex ?? 0;
  const restored=change.operation==="swipe" && await restoreTranscripts(sql,{...ref,branchId:prior.branch_id},
    prior.take_id,id,client,change.mode==="afresh");
  const rows:Pick<StoredBeat,"beat_index"|"prose_literal"|"speaker_spans"|"part_name"|"place_id"|"scene_focalizer_actor_id">[]=[];
  for (;;) {
    const page=await sql<typeof rows>`SELECT beat_index,part_name,place_id,scene_focalizer_actor_id,speaker_spans,
      CASE WHEN beat_index>=${from} THEN prose_literal ELSE '' END AS prose_literal
      FROM (${beatSlice(sql,ref,ref.turnSeq,prior.take_id)}) b WHERE beat_index>${rows.at(-1)?.beat_index ?? -1}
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
  const channels=player_channels ?? input?.player_channels ?? {};
  const playerId=(name:string)=>/^player-(?:action|speech)-(.+)$/.exec(name)?.[1];
  const recorded=rows.find(r=>playerId(r.part_name));
  const seatId=prior.provenance.playerSeatId ?? (recorded && playerId(recorded.part_name));
  const lineId=line ? suffix[0].speaker_spans[0]?.speakerEntityId : undefined;
  const places=[...new Set(rows.flatMap(row=>row.place_id ? [row.place_id] : []))];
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
  const fresh=change.mode==="afresh";
  const stateSeq=Number(fresh ? prior.pre_turn_state_seq:prior.post_turn_state_seq);
  if (fresh) run.asOfStateSeq=stateSeq;
  const table=prior.provenance.tableSeats ?? [];
  const cast=await roster(sql,ref,places,[...table.map(p=>p.seatId),...seatId ? [seatId] : [],
    ...lineId ? [lineId] : []],stateSeq);
  const humans=cast.filter(p=>p.human);
  // Old single-player takes predate the recorded seat id. Never grant one
  // player's mandate to several PCs when the original owner is ambiguous.
  const owner=cast.find(p=>p.entityId===seatId) ?? (!seatId && humans.length===1 ? humans[0] : undefined);
  const players:PlayerInput[]=table.length ? [...table] : owner ? [{seatId:owner.entityId,channels,
    placeId:recorded?.place_id ?? owner.placeId,quotedSpeech:!player_channels && quotedSpeech(input?.player_input_raw,channels)}] : [];
  for (const p of cast) if (players.some(player=>player.seatId===p.entityId)) {
    p.human=true;
    p.role="understudy";
  }
  const lineActor=line && cast.find(p=>p.entityId===lineId);
  if (lineActor && lineActor.mode==="spirit" && !playerIntent(players.find(p=>p.seatId===lineId)).trim()) violation();
  if (line && (!lineActor || lineActor.human && ["off","mind"].includes(lineActor.mode))) violation();
  const trace={calls:[] as Data[],callPayloads:{}};
  const parsed=parseFiveChannelInput(input?.player_input_raw ?? "",channels);
  const parts:Beat[]=continuing?[]:suffix.flatMap(row=>{
    const playerSeatId=playerId(row.part_name);
    return playerSeatId ? [{playerSeatId,partName:row.part_name,prose:row.prose_literal,speakerSpans:row.speaker_spans,
      placeId:row.place_id ?? undefined,sceneFocalizerActorId:row.scene_focalizer_actor_id ?? undefined,authorSeatId:host.author}]:[];
  });
  const head=await sql.begin(tx=>lockBranch(tx,ref));
  const realityId=prior.provenance.realityId,startClock=prior.provenance.startClock;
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
    p.tier==="principal" || p.tier==="ensemble_member" || originalActors.has("character:"+p.entityId)));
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
    inputFor:(role,aligned)=>inputForSeat(parsed,role,aligned),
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
  if (continuing && !line && plan.company?.movements.length!==1) throw problem("invalid_workflow",409);
  async function* rewrite() {
    for (const part of parts) yield part;
    for await (const beat of await host.play(plan)) yield beat;
  }
  const draft=await composeDraft(host,run.replyId,rewrite(),{workflow:plan.workflow,completed:[],cast,
    pacing:"full_table_before_release",lineSeat:lineId && "character:"+lineId,verifyLine:host.verifyLine,
    validSeatIds:new Set(cast.map(p=>p.entityId)),
    async finalize(beat,_,source) {
      if (source.playerSeatId && source.prose!==beat.prose) violation();
      if (lineActor && !beat.speakerSpans?.length)
        beat.speakerSpans=[{speakerEntityId:lineActor.entityId,start:0,end:beat.prose.length}];
      if (!source.playerSeatId) await run.checkMandates(beat,cast);
      agency(beat,cast,players,consulted,source.playerSeatId ? source : undefined,run.approved);
      beat.witnesses=await projectWitnesses(sql,ref,beat,stateSeq);
    }});
  draft.beats[0].trace=trace;
  if (run.reviewedObjections.length) draft.beats[0].reviewedObjections=run.reviewedObjections;
  for (const filing of run.filings.values()) {
    const beat=draft.beats[filing.beatIndex];
    if (!beat) throw problem("invalid_promise");
    (beat.filings??=[]).push({...filing,beatIndex:filing.beatIndex+(continuing?suffix[0].beat_index+1:from)});
  }
  return draft.beats;
}
