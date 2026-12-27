// CORE §§3.3, 5–6, 7.2, 8.4, RPH §§2,8. Chord owns the standing seats and publishes each
// draft revision. SQL settlement consumes Pi's staged envelopes without waking a model.
import { BACKGROUND_CONTEXT, type Context } from "@earendil-works/chord/context";
import { createSession } from "@earendil-works/pi-durable";
import { openPostgresStorage, seatId, type RphDaemonHandle,
  type SessionClient, type RoomClient } from "rp-harness";
import { flightEvents, seatFaultMessage, type SeatProgress, type TurnProgress } from "../phase-a/progress";
import { resolveSeat as lookupSeat, identity, roles } from "../phase-a/standing";
import { phaseASeats, settlementPasses } from "../seats";
import { compile, obj, oneOf, bool, opt, str, arr } from "@earendil-works/pi-schema";
import { getTier3Self } from "../../minds/tiers";
import { resolveCastObjection } from "../../minds/growth";
import { flightLog } from "../../kernel/log";
import { submit, openManagedSessionClient, type Observation } from "./session";
export { openManagedSessionClient } from "./session";
import { requireDeferredFilings, movementCast, companyPlan, companyPlanSchema, loadWorkflow, skipTrial, skipTrialSchema, mindContract, mindReply, playerIntent, roster, violation, withinIntent, type Participant, type PlayerInput } from "./workflows";
import { auditCharacterMembrane } from "../zones";
import { materialize, type SeatRun } from "../phase-a/material";
import { extractAndStripThoughtSpans, projectProse, sanitizeProseAndExtractSpeakers } from "../prose";
import { recordSeatPrompt } from "../zones";
import { resolve } from "node:path";
import { laneRoles, CompanyRun, claimSteers } from "./lanes";
import { retell } from "./retell";
import { entryHead } from "./settle-cast";
import { runEpoch, replaceActorSpans } from "./checkpoints";
import { LiveClaimGate, announceRelease } from "../promises/settling-registry";
import { claimKeys } from "../claims";
import { collectiveInput, trustedSpeaker, directInput, saveHorizon } from "./passthrough";
import type { StudioConfig } from "../../guidance/studio";
import type { EntryPoints } from "../phase-a/store";
import type { Sql } from "postgres";
import { checkProtectedUnknowns } from "../../kernel/entities/locks";
import { branch } from "../../kernel/cow/read";
import type { TurnHost, Deliberation } from "../phase-a/index";
import type { ReplyDraftPart } from "../phase-a/draft";
import { problem, type BranchRef, type Beat, type TurnRef, type Data } from "../phase-a/store";

const lineReviewSchema=obj({voiceTrue:bool(),spontaneousTransfer:bool(),bindingCommitment:bool(),
  clerkPromiseIds:arr(str({minLength:1})),returnToSpeaker:opt(str({minLength:1}))});
const objectionSchema=obj({disposition:oneOf(["kept","ask","revise"]),reason:str({minLength:1})});
const auditSchema=obj({decision:oneOf(["approve","revise","outline_fracture"]),antiCompression:bool(),antiFiller:bool(),openHinge:bool(),reason:opt(str())});
const clerkEscalationSchema=obj({clerkPromiseIds:arr(str({minLength:1}),{minItems:1})});
const validEscalation=compile(clerkEscalationSchema);
const validLine=compile(lineReviewSchema),validObjection=compile(objectionSchema),validAudit=compile(auditSchema);
type Model = { provider: string; modelId: string };
export interface RphTurnHost extends TurnHost, AsyncDisposable {
  retell: (ref: TurnRef, change: { operation: "swipe" | "revise" | "continue"; fromBeatIndex?: number;
    player_channels?:PlayerInput["channels"];takeId?:string;mode?:"play_carry"|"afresh";lockedReceipts?:readonly Data[];feedback?: readonly string[]; seed?: string; outcomes?: Data; preceding?: string }) => Promise<Beat[]>;
  impersonate: (actorId: string, mode: "spirit" | "free", intent: string) => Promise<string>;
}
export interface RphHostOptions extends BranchRef, TurnProgress {
  continuation?:boolean;
  trackHorizon?:(work:Promise<void>)=>void;
  retryModel?: Model & {role:string;seatId?:string};
  guidance?:(path:string)=>Promise<string>;
  studio?:{config:StudioConfig;reminder?:string|null};
  project?:TurnHost["project"];
  daemon: RphDaemonHandle;
  context?: Context;
  model?: Model;
  onRelease?: TurnHost["onRelease"];
  salience?: TurnHost["salience"];
  verifyLine?: TurnHost["verifyLine"];
  editor?:(part:ReplyDraftPart,draft:{client:SessionClient;artifactId:string;input:ReturnType<Deliberation["inputFor"]>;
    review:(request:Data)=>Promise<string>})=>Promise<void>;
  observe?: (plan: Deliberation, beat: Beat) => Promise<Pick<Beat,"placeId" | "entityIds" | "witnesses">>;
}
export async function createRphTurnHost(sql: Sql, options: RphHostOptions) {
  const { daemon, worldId, branchId, context = BACKGROUND_CONTEXT } = options;
  const { rphSessionId: id } = await branch(sql,{ worldId,branchId });
  const summary = await daemon.catalog.getSession(id);
  if (!summary || summary.scope?.worldId !== worldId || summary.scope.branchId !== branchId)
    throw problem("seat_forbidden",403);
  const client = await openManagedSessionClient(daemon, id, context, () => ({ worldId, branchId }));
  const close = new AsyncDisposableStack();
  let hostDisposing = false;
  let initializing = false;
  close.defer(() => client.close());
  try {
    const author = "lead", narrator = "narrator", clerk = "clerk", keeper = "keeper", company = "company";
    const members:string[]=phaseASeats.filter(s=>s!=="author" && s!=="referee");
    const events=flightEvents(options);
    const takeId=options.takeId ?? crypto.randomUUID(),turnSeq=options.turnSeq ?? 0;
    const [row]=turnSeq ? await sql`SELECT path_epoch FROM rpe_v5.rpe_chronicle_turn
      WHERE world_id=${worldId} AND branch_id=${branchId} AND turn_seq=${turnSeq} LIMIT 1` : [];
    const pathEpoch=Number(row?.path_epoch ?? 0)+1;
    const runId=runEpoch({worldId,branchId,takeId,turnSeq},pathEpoch);
    const log=options.flightLog ?? flightLog;
    const audit=(event:string,message:string,data?:Data)=>log.info({worldId,branchId,turnSeq,takeId,
      area:"draft",event,message,data:{runId,pathEpoch,...data}});
    const run=new CompanyRun(client,runId,takeId,pathEpoch,context.abortSignal,options.changed,audit,
      options.continuation ? takeId+"-continue-"+crypto.randomUUID():takeId);
    run.claims=close.use(new LiveClaimGate(sql,{worldId,branchId},runId,author,"live_turn",context.abortSignal,
      options.flightLog,options.changed));
    options.onCompany?.(run);
    audit("run.opened","The Company opened a turn.");
    close.defer(client.subscribe(()=>{run.observeHolds();options.changed?.();}));
    close.defer(()=>run.disposeAmendment());
    options.onSession?.(()=>client.getSnapshot().taskGraph);
    close.defer(()=>options.onSession?.(undefined));
    function reportSeatFault(info: SeatProgress, error: unknown) {
      if (context.abortSignal?.aborted || hostDisposing) return;
      events.fault(info, error, 0);
      // Sibling RPCs can reject before Promise.all reaches the host catch.
      if (initializing) hostDisposing = true;
    }
    const resolveSeat=async(actor:string,person?:Participant,lineActorId?:string)=>{
      context.abortSignal?.throwIfAborted();
      try {
        const seat=await lookupSeat(sql,options,actor,person,lineActorId);
        if (person?.role==="ensemble") {
          seat.tools=seat.tools.filter(t=>t==="say" || t==="listen");
          seat.toolSchema=JSON.stringify({tools:seat.tools});
        }
        return seat;
      }
      catch (e) {
        reportSeatFault(identity(actor, person), e);
        throw e;
      }
    };
    type Seat=Awaited<ReturnType<typeof resolveSeat>>;
    const ensure=(seat:Seat,systemPrompt?:string,sessionClient=client)=>run.configure(seat.actor,async()=>{
      context.abortSignal?.throwIfAborted();
      const override=run.modelOverrides.get(seat.actor);
      if (override && !seat.disabled) {
        const {model,thinkingLevel,sampling}=override;
        seat.settings={...seat.settings,model,thinkingLevel:thinkingLevel ?? seat.settings.thinkingLevel,
          sampling:sampling===undefined ? seat.settings.sampling : sampling};
        seat.selected=model;
        seat.offline=false;
        seat.info={...seat.info,connectionId:model.provider,connectionName:model.provider,
          modelId:model.modelId,effort:seat.settings.thinkingLevel ?? undefined,fallbackConnectionId:undefined};
      }
      const actor=await sessionClient.ensureActor({...seat.settings,...systemPrompt && {systemPrompt},
        tools:seat.disabled ? [] : seat.person ? seat.tools.filter(tool=>!auditCharacterMembrane(tool).fourthWallHits.length) : seat.tools});
      options.onConversation?.(actor.conversationId);
      return actor;
    });
    const refresh=async(actor:string,person?:Participant)=>{
      const seat=await resolveSeat(actor,person);
      try { await ensure(seat); return seat.info; }
      catch (e) {
        reportSeatFault(seat.info, e);
        throw e;
      }
    };
    initializing = true;
    try {
      await Promise.all([...members, "referee"].map(actor => refresh(actor)));
    } finally { initializing = false; }
    async function channel(id:string,seats:string[],controlOnly=false) {
      const existing=await client.listRoomsForActor({actorId:seats[0]});
      const [stored]=controlOnly ? await sql`SELECT 1 FROM rph_documents WHERE session_id=${summary!.id}
        AND kind='mux.channel' AND key_value=${id} AND retired_at IS NULL LIMIT 1`:[];
      if (!stored && !existing.some(r=>r.id===id))
        await client.createChannel({id,archetype:"backstage",members:seats.map(seatId),
          ...controlOnly && {capabilitiesRequired:["company-lane-control"]}});
      const room=await client.openRoom(id);
      try {
        for (const actorId of seats) if (!room.getSnapshot().room.members.includes(seatId(actorId)))
          await room.addMember({actorId});
      } finally {await room.close();}
    }
    await Promise.all(Object.entries(laneRoles).filter(([lane])=>lane!=="Cast" && lane!=="World").map(async ([lane,seats])=>{
      run.lanes.set(lane,seats);
      await channel("lane-"+lane.toLowerCase().replaceAll(" ","-"),seats);
    }));
    await channel("reply-amend",laneRoles.Reply);
    if (!(await client.listRoomsForActor({actorId:author})).some(r => r.id === company))
      await client.createChannel({ id: company, archetype: "backstage", members });
    const room: RoomClient = await client.openRoom(company);
    close.defer(() => room.close());
    for (const actorId of members) {
      if (!room.getSnapshot().room.members.includes(actorId)) await room.addMember({ actorId });
    }
    const settlement=async()=>{
      if (options.continuation) await run.claims?.yield("released");
      for (const {actor} of settlementPasses) {
        if (actor==="stage-director") continue;
        await refresh(actor);
        if (!room.getSnapshot().room.members.includes(seatId(actor))) await room.addMember({actorId:actor});
      }
      await channel("lane-world",laneRoles.World);
      run.lanes.set("World",laneRoles.World);
    };
    let readThrough=room.getSnapshot().room.messageCount;
    async function authorMail() {
      const end=room.getSnapshot().room.messageCount;
      if (end<=readThrough) return [];
      const page=await room.listMessages({actorId:author,before:end+1,limit:end-readThrough});
      const messages=page.filter(m=>m.id>readThrough && m.actorId!==author && m.delivery!=="staged");
      readThrough=end;
      return messages;
    }
    // A fresh read-only snapshot sees the worker's latest commit. All writes
    // stay on SessionContract: two Pi writers would race document allocation.
    const session: TurnHost["session"] = {
      async snapshot(token,key,ctx) {
        const reader = createSession(await openPostgresStorage(daemon.pg.sql,id,{ ownsPool:false }));
        try { return await reader.snapshot(token,key,ctx); }
        finally { await reader.close(BACKGROUND_CONTEXT); }
      },
    };
    const claim = async (claimSummary: string) => (await checkProtectedUnknowns(sql,{ worldId,branchId,claimSummary,asOfStateSeq:run.asOfStateSeq })).verdict;
    const deliver=async (actorId:string,text:string)=>{
      const actor="character:"+actorId,channel="perception/"+actorId;
      const existing=(await client.listRoomsForActor({actorId:author})).find(r=>r.id===channel);
      if (!existing) await client.createChannel({id:channel,archetype:"private",members:[author,seatId(actor)]});
      const target=await client.openRoom(channel);
      try {
        const room=target.getSnapshot().room;
        if (room.archetype!=="private" || room.members.length!==2 ||
          !room.members.includes(author) || !room.members.some(m=>m===actor || m===seatId(actor))) throw problem("seat_forbidden",403);
        await target.postMessage({actorId:author,to:actor,text,delivery:"passive"});
      } finally { await target.close(); }
    };
    const speak=async (seat:Seat,text:string,callId:string,plan?:SeatRun & Pick<Partial<Deliberation>,"parts"|"anchorFor">,
      placeId?:string,index=0,sessionClient=client)=>{
      const signal=run.movements.size && !run.closed ? AbortSignal.any([run.cutoff.signal,...context.abortSignal?[context.abortSignal]:[]]) : context.abortSignal;
      signal?.throwIfAborted();
      const {actor,person,role}=seat;
      const {entryId:anchor,conversationId}=plan?.anchorFor?.(actor) ?? {};
      const entries=plan?.entries;
      const eventsForCall=sessionClient===client ? events : flightEvents({worldId,branchId,takeId,turnSeq,flightLog:log});
      const started=Date.now(),elapsed=()=>Date.now()-started;
      const observer:Observation={
        input:id=>{run.activeInputs.set(actor,id);},
        tool:name=>eventsForCall.tool(seat.info,name,elapsed()),
        thinking:(preview,writing)=>{if (sessionClient===client) options.onSeatThinking?.(seat.info,preview,writing);},
      };
      if (person) options.onPhase?.("cast");
      if (actor===narrator) options.onPhase?.("narrator",Math.max(0,index-(plan?.parts?.length ?? 0)));
      try {
        if (seat.disabled) throw problem("seat_fault",502);
        if (role==="understudy" && person?.mode==="off") violation();
        if (seat.offline && !run.modelOverrides.has(actor)) throw problem("no_model",502);
        if (plan && "recovery" in plan && plan.recovery) callId+="/retry/"+crypto.randomUUID();
        const parked=sessionClient===client && await claimSteers(sql,options,id,actor,callId);
        if (parked) text=JSON.stringify({input:text,steers:parked.steers});
        const {prompt,trace,activeCanonRevs,canon}=await materialize(sql,options,actor,role,text,false,
          seat.tools,seat.toolSchema,plan,person,placeId,index,run);
        const join=(segments:typeof prompt.systemBlocks)=>segments.map(b=>b.text).join("\n\n");
        if (person) audit("cast.membrane","Compiled witnessed arrival and personal stakes.",{
          actorId:person.entityId,auditCharacterMembrane:0,zoneTokens:prompt.breakdown.map(z=>z.estimatedTokens),
          ...auditCharacterMembrane(prompt.blocks.map(b=>b.content).join("\n"))});
        const systemPrompt=join(prompt.systemBlocks.filter(b=>b.zone<2));
        const standing=await ensure(seat,systemPrompt,sessionClient);
        const {selected,info}=seat;
        eventsForCall.start(info);
        signal?.throwIfAborted();
        const parent=conversationId ?? standing.conversationId;
        const conversation=anchor==null ? {conversationId:parent} : await sessionClient.fork({conversationId:parent,entryId:anchor});
        options.onConversation?.(conversation.conversationId);
        run.conversations.set(actor,conversation.conversationId);
        const child=await sessionClient.openChild(conversation.conversationId);
        let reply:string,record:Data,toolPayloads:unknown[],ratio:number,weightedTokens:number;
        try {
          if (conversation.conversationId!==standing.conversationId && selected)
            await child.configure({model:selected,thinkingLevel:standing.thinkingLevel});
          const before=child.getSnapshot().view.entries.at(-1)?.id ?? await entryHead(sql,id,conversation.conversationId);
          const result=await submit(child,join([...prompt.workingSetBlocks,...prompt.volatileBlocks]),callId,observer,signal,runId,
            conversation.conversationId===standing.conversationId?{client:sessionClient,actorId:actor}:undefined);
          const current=child.getSnapshot().view.entries;
          let first=current.length;
          while (first && current[first-1].id>before) first--;
          const span=current.slice(first),messages=span.flatMap(e=>e.model ?? []);
          const usage=messages.reduce((total,m)=>{
            if (m.role==="assistant") {
              total.cacheRead+=m.usage.cacheRead;
              total.input+=m.usage.input;
              total.output+=m.usage.output;
              total.cacheWrite+=m.usage.cacheWrite;
              total.cost+=m.usage.cost.total;
            }
            return total;
          },{input:0,output:0,cacheRead:0,cacheWrite:0,cost:0});
          ratio=usage.cacheRead/Math.max(1,usage.cacheRead+usage.cacheWrite+usage.input);
          const answer=messages.findLast(m=>m.role==="assistant");
          const acp=answer?.api==="acp";
          weightedTokens=usage.input+usage.output+usage.cacheWrite+usage.cacheRead*0.1;
          if (acp && !weightedTokens) weightedTokens=prompt.totalEstimatedTokens;
          toolPayloads=messages.flatMap((m):unknown[]=>m.role==="toolResult" ? [m] :
            m.role==="assistant" ? m.content.filter(c=>c.type==="toolCall") : []);
          if (entries && span.length) entries[actor]={entryId:String(span.at(-1)!.id),firstEntryId:String(span[0].id),
            previousEntryId:String(before),conversationId:conversation.conversationId,activeCanonRevs};
          reply=result.text;
          record={connectionId:selected?.provider ?? result.provider,modelId:selected?.modelId ?? result.model,
            usage,timestamp:answer?.timestamp ?? Date.now(),effort:info.effort,
            ...acp ? {transport:"acp",source:"estimated"} : {transport:"direct",source:"providerBilled",costUsd:usage.cost}};
        } finally { run.activeInputs.delete(actor);await child.close(); }
        if (plan) {
          run.metrics.set(actor,{zoneTokens:Object.fromEntries(prompt.breakdown.map(z=>[z.zone,z.estimatedTokens])),cacheHitRatio:ratio});
          const cause=await trace(ratio);
          const snapshot=await recordSeatPrompt(context.telemetry,id,actor,prompt,ratio);
          const traceId=crypto.randomUUID();
          plan.callPayloads[traceId]=Object.fromEntries(prompt.breakdown.map(z=>["z"+z.zone,
            {blocks:prompt.blocks.filter(b=>b.zone===z.zone),...(z.zone===2 && {canon}),...(z.zone===3 && {toolPayloads})}]));
          plan.recordExternal?.({...snapshot,...record,callId:traceId,beatIndex:index,seatRole:role,weightedTokens,
            cacheHitRatio:ratio,cacheBreakCause:cause});
          if (person && reply.trim()) plan.consulted.add(person.entityId);
        }
        if (parked) await parked.acknowledge();
        eventsForCall.done(info,elapsed(),record.usage);
        return reply;
      } catch (error) {
        if (!signal?.aborted) eventsForCall.fault(seat.info,error,elapsed());
        throw error;
      } finally { run.conversations.delete(actor); }
    };
    let activePlan:Deliberation|undefined,lineFeedback:string|undefined,reviewedLine:string|undefined;
    const respond=async(plan:Deliberation)=>{
      while (run.objections.length) {
        const objection=run.objections[0];
        const raw=await speak(await resolveSeat(author),JSON.stringify({room:company,runEpochId:runId,
          messages:await authorMail(),cast_objection:objection,outline:{artifactId:run.outlineId,...run.view(),beats:run.sections},
          input:plan.inputFor("Author"),outputSchema:objectionSchema}),
          run.artifactKey+"/objection/"+objection.objectionId,plan);
        const verdict:unknown=JSON.parse(raw);
        if (!validObjection.check(verdict) || run.amendingByAuthor) throw problem("conflicts_unresolved",409);
        await run.ready();
        if (run.retelling) run.reviewedObjections.push({...objection,disposition:verdict.disposition});
        else await resolveCastObjection(sql,{worldId,branchId,actorId:objection.actorId,objectionId:objection.objectionId,
          turnSeq,disposition:verdict.disposition,callerRole:"Author",callerSeatId:author});
        run.objections.shift();
        await room.postMessage({actorId:author,to:author,delivery:"passive",text:JSON.stringify({
          runEpochId:runId,objectionId:objection.objectionId,...verdict})});
      }
    };
    const host: RphTurnHost = {
      author,narrator,clerk,keeper,company,context,session,progress:options,run,settlement,
      multiplex: { id }, rph: { client,room },
      async canonCheck(plan) {
        if (plan.worldId !== worldId || plan.branchId !== branchId) throw problem("seat_forbidden",403);
        const claimSummary=[plan.prefix,...Object.values(plan.inputFor("Author")),...plan.outline ?? []].join(" ").trim();
        if (!claimSummary) return "clear";
        return await claim(claimSummary);
      },
      async checkProse(prose) {
        if (await claim(prose) !== "clear") throw problem("protected_unknown_locked",409);
      },
      project:options.project,
      async editor(part) {
        const plan=activePlan;
        if (!plan || !options.editor || !plan.company?.seats.includes("editor")) throw problem("seat_forbidden",403);
        run.editing=part.partName;
        try {
          const movement=run.movements.get(part.partName);
          const final=part.partName===[...run.movements.keys()].at(-1) || run.cutoffAfterBeatIndex===movement?.beatIndex && !!movement;
          await options.editor(part,{client,artifactId:run.replyId,input:plan.inputFor("Editor"),
            async review(request) {
              const result=await speak(await resolveSeat("editor"),JSON.stringify({...request,movement,final,pacingPosture:run.pacingPosture,outputSchema:auditSchema}),
                run.artifactKey+"/editor/"+part.partName+"/"+part.revision,plan,run.movements.get(part.partName)?.placeId,part.orderIndex);
              run.editorNotes.set(part.partName,result);
              return result;
            }});
          const review:unknown=JSON.parse(run.editorNotes.get(part.partName) ?? "");
          if (!validAudit.check(review)) throw problem("draft_unapproved",409);
          if (review.decision==="outline_fracture") {
            await speak(await resolveSeat(author),JSON.stringify({outline_fracture:review,part:part.partName,
              outlineId:run.outlineId,lockedRevision:run.lockedRevision,sections:run.sections,messages:await authorMail()}),
              run.artifactKey+"/fracture/"+part.partName+"/"+part.revision,plan);
            if (run.amendingByAuthor) throw problem("workflow_obligation_pending",409);
          }
          if (review.decision!=="approve" || !review.antiCompression || !review.antiFiller || final && !review.openHinge)
            run.redraft(part.partName);
          const live=await client.readArtifact({id:run.replyId});
          const edited=live?.parts?.find(p=>p.partId===part.partName);
          if (!edited) throw problem("target_changed",409);
          return edited.revision===part.revision ? part.prose : edited.content;
        } finally {run.editing=undefined;}
      },
      async onRelease(part,artifact) {
        events.released(part);
        const revision=room.getSnapshot().room.revision;
        if (!await room.updatePart({ actorId: author, part: "released", revision,
          text: JSON.stringify({ artifactId: artifact.id, part: part.partName, revision: artifact.revision }) }))
          throw problem("head_seq_conflict",409);
        const view=projectProse(part.prose,part.speakerSpans);
        await options.onRelease?.({...part,prose:view.proseLiteral,speakerSpans:view.speakerSpans},artifact);
      },
      async prepareCompany(plan) {
        run.planStateSeq=plan.stateSeq;
        const read=options.guidance ?? ((path:string)=>Bun.file(resolve(import.meta.dir,"../../../guidance",path)).text());
        activePlan=plan;
        const [scene]=await sql`SELECT pacing_posture,coalesce(h.place_id,last.place_id) place_id
          FROM rpe_v5.rpe_branch b LEFT JOIN rpe_v5.rpe_kernel_head_ptr h ON h.world_id=b.world_id AND h.branch_id=b.branch_id
            AND h.reality_id=b.active_reality_id AND h.entity_id=coalesce(b.active_pov_entity_id,b.scene_focalizer_actor_id)
            AND NOT h.deleted
          LEFT JOIN LATERAL (SELECT p.place_id FROM rpe_v5.rpe_chronicle_turn t JOIN rpe_v5.rpe_chronicle_beat p
            USING(world_id,branch_id,turn_seq) WHERE t.world_id=b.world_id AND t.branch_id=b.branch_id AND t.turn_seq=b.head_turn_seq
            AND p.take_id=t.active_take_id AND p.place_id IS NOT NULL ORDER BY p.beat_index DESC LIMIT 1) last ON true
          WHERE b.world_id=${worldId} AND b.branch_id=${branchId} LIMIT 1`;
        run.pacingPosture=scene.pacing_posture;
        run.scenePlaceId=plan.places[0] ?? plan.parts.find(p=>p.placeId)?.placeId ?? (!plan.historical ? scene.place_id : undefined);
        if (!plan.places.length && run.scenePlaceId) plan.places=[run.scenePlaceId];
        const requestedWorkflow=plan.workflow;
        const target=plan.directPassThroughSeatId;
        run.direct=!!target;
        run.workflowId=requestedWorkflow;
        const eligibleForLine=(p:Participant)=>p.castLineTrusted===true && (p.tier==="principal" || p.tier==="supporting") && p.placeId &&
          plan.places.includes(p.placeId) && (!p.human || p.mode!=="off" && p.mode!=="mind" && String(p.mode)!=="human_only");
        const checkSpeaker=(actorId=plan.lineActorId ?? violation())=>{
          if (plan.lineActorId && actorId.replace(/^character:/,"")!==plan.lineActorId) violation();
          return trustedSpeaker(sql,plan,actorId);
        };
        const withoutLine=["scene","production","skip","ruling"];
        let turnGuidance:string|undefined;
        const askAuthor=async (escalate=false)=>{
          const lineEligible=requestedWorkflow==="auto" && !escalate && plan.active.some(eligibleForLine);
          const payload={
            turnGuidance:turnGuidance??=await read("chat-defaults/TURN.md"),
            runEpochId:runId,workflowId:requestedWorkflow,outline:plan.outline,lineActorId:plan.lineActorId,
            input:plan.inputFor("Author"),players:plan.players,places:plan.places,retelling:plan.retelling,
            room:company,pacingPosture:run.pacingPosture,seats:[...members,"referee"],alerts:[...plan.alerts.keys()].filter(id=>plan.active.some(p=>p.entityId===id)),
            cast:plan.active.map(p=>({id:p.entityId,placeId:p.placeId,role:p.role,mode:p.mode,tier:p.tier,ensembleGroupId:p.ensembleGroupId,castLineTrusted:!!p.castLineTrusted})),
            ...requestedWorkflow==="auto" && {allowedWorkflows:lineEligible ? ["line",...withoutLine] : withoutLine},
            ...escalate && {escalationReason:"line_requires_cast_line_trusted_speaker"},
            outputSchema:companyPlanSchema};
          return companyPlan(await speak(await resolveSeat(author),JSON.stringify(payload),
            run.artifactKey+(escalate ? "/author/escalate" : "/author"),plan));
        };
        let selected=target ? undefined : plan.company ?? await askAuthor();
        if (selected && requestedWorkflow!=="auto" && selected.workflowId!==requestedWorkflow) throw problem("invalid_workflow",409);
        let speaker:Participant|undefined;
        if (requestedWorkflow==="auto" && !target && selected?.workflowId==="line") {
          if (run.amendingByAuthor) throw problem("workflow_obligation_pending",409);
          try {
            const candidate=await checkSpeaker(selected.lineActorId);
            if (!plan.active.some(p=>p.entityId===candidate.entityId && eligibleForLine(p))) throw problem("line_review_required",409);
            speaker=candidate;
          } catch (error) {
            const code=(error as {code?:string})?.code;
            if (code!=="line_review_required" && code!=="membrane_forbidden" && code!=="player_agency_violation") throw error;
            audit("workflow.escalated","The selected speaker cannot carry a Line. Author is choosing another workflow.",{code});
            selected=await askAuthor(true);
            if (!withoutLine.includes(selected.workflowId)) throw problem("invalid_workflow",409);
          }
        }
        if (run.amendingByAuthor) throw problem("workflow_obligation_pending",409);
        if (selected && !["line","ruling"].includes(selected.workflowId)) {
          selected.seats=selected.seats.filter(s=>phaseASeats.includes(s));
          if (!selected.seats.includes("editor")) selected.seats.push("editor");
          if (!options.editor) throw problem("draft_unapproved",409);
          for (const m of selected.movements) m.writer="narrator";
        }
        plan.company=selected;
        if (!selected?.seats.includes("editor") || !options.editor) host.editor=undefined;
        plan.workflow=target ? target==="narrator"?"scene":"line" : selected!.workflowId;
        run.workflowId=run.direct?"direct_passthrough":plan.workflow;
        if (plan.workflow==="line") {
          speaker??=await checkSpeaker(target ?? selected?.lineActorId);
          plan.lineActorId=run.lineActorId=speaker.entityId;
          plan.parts=[];
        }
        if (["line","ruling"].includes(plan.workflow) && run.lockedRevision ||
          plan.workflow==="ruling" && run.filings.size) throw problem("invalid_workflow",409);
        const {text,...workflow}=await loadWorkflow(plan.workflow,read,run.artifactKey);
        plan.workflowText=text;
        const beatCount=run.lockedRevision ? run.sections.filter(b=>b.id!=="owner-note").length : selected?.beats.length ?? 1;
        await run.bind({...workflow,turnId:takeId,...run.direct && {workflow:run.workflowId,required:[]},facts:{beatCount}});
        if (!run.direct && selected && !["line","ruling"].includes(plan.workflow)) {
          await run.prepare(selected,author,!!plan.recovery);
          if (run.lockedRevision) {
            plan.outlineId=run.outlineId;
            selected.beats=run.sections.filter(b=>b.id!=="owner-note");
          }
          await run.check("phase.play");
        }
      },
      async *play(plan) {
        const offset=plan.recovery?.nextBeat ?? 0,inputCount=plan.parts.length;
        const selected=plan.company;
        if (plan.directPassThroughSeatId==="narrator" || plan.workflow==="line") {
          if (offset) return;
          const p=plan.lineActorId?await trustedSpeaker(sql,plan,plan.lineActorId):undefined;
          const actor=p?"character:"+p.entityId:narrator;
          const seat=await resolveSeat(actor,p,run.workflowId==="line" ? run.lineActorId : undefined);
          if (p) {
            await ensure(seat);
            run.lanes.set("Cast",[actor]);
            await channel(run.laneRoom("Cast"),[actor],true);
          }
          let prose="",attempt=0;
          do {
            const draft=await client.readArtifact({id:run.replyId});
            run.writing="0";
            let raw:string;
            try {
              raw=await speak(seat,JSON.stringify({...directInput(plan,actor),partId:"0",artifactId:run.replyId,
                expectedRevision:draft?.revision,returnToSpeaker:lineFeedback}),
                run.artifactKey+"/direct/"+actor+"/"+attempt++,plan,p?.placeId,inputCount);
            } finally {run.writing=undefined;}
            const next=await client.readArtifact({id:run.replyId});
            if (!draft || !next) throw problem("target_changed",409);
            const saved=next.parts?.find(b=>b.partId==="0");
            if (next.revision!==draft.revision) {
              if (!saved || saved.authorSeatId!==seatId(actor)) throw problem("target_changed",409);
              prose=saved.content;
            } else {
              if (!raw.trim()) throw problem("empty_reply",409);
              prose=raw;
              // The speaker may have returned the line as the final Pi
              // message. Keep the reviewed artifact in sync on every pass.
              const written=await client.mutateArtifact({action:"upsertPart",artifactId:run.replyId,
                expectedRevision:next.revision,authorSeatId:seatId(actor),partId:"0",content:prose});
              if (!written.ok) throw problem("target_changed",409);
            }
            const literal=sanitizeProseAndExtractSpeakers((inputCount?"":plan.prefix ?? "")+prose,plan.cast);
            if (p && literal.speakerSpans.some(s=>s.speakerEntityId!==p.entityId)) violation();
            if (p?.human && p.mode==="spirit" && !await run.confirmSpirit(p,literal.proseLiteral))
              withinIntent(playerIntent(plan.players.find(s=>s.seatId===p.entityId)),literal.proseLiteral);
            if (!p || run.direct) break;
            if (await host.verifyLine!(literal.proseLiteral)) {
              reviewedLine=literal.proseLiteral;
              break;
            }
          } while (lineFeedback);
          if (!run.direct && p && !reviewedLine) throw problem("line_review_required",409);
          if (p) plan.consulted.add(p.entityId);
          yield {authorSeatId:actor,partName:"0",prose,entryPoints:{...plan.entries},
            portrayals:p?[{actorId:p.entityId,portrayalMode:"dedicated_agent" as const,bid:prose}]:[],placeId:p?.placeId ?? plan.places[0],mode:"asked" as const};
          return;
        }
        if (!selected || !selected.movements.length) throw problem("empty_reply",409);
        const seats=new Set(selected.seats.map(s=>s==="author"?author:s));
        if ([...seats].some(s=>![...members,"referee"].includes(s))) throw problem("seat_forbidden",403);
        // Narrator owns assigned movements. Editor receives only existing
        // parts. Only an objection or explicit fracture reopens Author work.
        const crew=[...seats].filter(s=>s!==author && s!=="editor" && s!==narrator && members.concat("referee").includes(s));
        const assignments=(m:typeof selected.movements[number])=>
          movementCast({...selected,beats:run.sections},run.movements.get(m.partId) ?? m,plan.active);
        if (selected.cast.some(id=>!plan.cast.some(p=>p.entityId===id.replace(/^character:/,"")) &&
          ![...selected.movements,...run.sections].some(b=>b.portrayals?.some(p=>p.actorId===id && p.portrayalMode==="post_release_agent"))))
          throw problem("seat_forbidden",403);
        const planned=selected.movements.flatMap(assignments);
        const available=new Set(planned.map(p=>p.actorId));
        const castSeats=[...new Set([...available].map(id=>"character:"+id).concat(planned.map(p=>p.actor)))];
        run.lanes.set("Cast",castSeats);
        await run.claims?.acquire(claimKeys({actorIds:[...available]}));
        await Promise.all(plan.active.filter(p=>available.has(p.entityId)).map(p=>refresh("character:"+p.entityId,p)));
        if (castSeats.length) await channel(run.laneRoom("Cast"),castSeats.filter(a=>a.startsWith("character:")),true);
        await run.check("table.seat");
        await run.openKnots({...selected,beats:run.sections.map(b=>({...b,members:b.members?.filter(id=>
          selected.movements.some(m=>m.feedsFromSectionIds.includes(b.id) && assignments(m).some(a=>
            a.actorId===id && a.portrayalMode==="dedicated_agent")))}))},available,close);
        await run.check("beat.dispatch");
        const dispatch=async(actor:string,person?:Participant,partId?:string,index=inputCount,collective?:string)=>{
          const prior=plan.castResults.find(r=>r.actor===actor && (r as {partId?:string}).partId===partId);
          if (prior) {if (person && prior.consulted) plan.consulted.add(person.entityId);return prior;}
          const seat=await resolveSeat(actor,person),placeId=person?.placeId;
          const own=plan.players.find(p=>p.seatId===person?.entityId);
          const mind=person?.human && person.mode==="mind";
          const body=person ? {mode:person.human?person.mode:undefined,
            thought:own?.channels.thought,intent:collective ?? (own && {speech:own.channels.speech,action:own.channels.action}),
            outputSchema:mind?mindContract:undefined} : {room:actor==="referee"?run.laneRoom("GM"):company,
            runEpochId:runId,beats:run.sections,lockedRevision:run.lockedRevision,outcomes:plan.outcomes,
            input:plan.inputFor(roles[seat.role]),...actor===author && {seats:[...seats],cast:[...available],movements:selected.movements}};
          const raw=await speak(seat,JSON.stringify(body),run.artifactKey+"/company/"+actor+"/"+(partId ?? "crew"),plan,placeId,index);
          if (person?.human && person.mode==="spirit" && raw.trim()) {
            const {proseLiteral}=sanitizeProseAndExtractSpeakers(raw,plan.cast);
            if (!await run.confirmSpirit(person,proseLiteral)) withinIntent(playerIntent(own),proseLiteral);
          }
          const result={actor,partId,placeId,consulted:!!person && plan.consulted.has(person.entityId),
            reply:mind?undefined:raw,...mind && {mind:mindReply(raw),inferredByUnderstudy:true}};
          plan.castResults.push(result);
          return result;
        };
        const jobs=crew.map(actor=>dispatch(actor));
        const finished=Promise.allSettled(jobs);
        const points=new Map<string,EntryPoints>();
        const feeds=async(m:typeof selected.movements[number])=>{
          const sections=run.sections.filter(b=>m.feedsFromSectionIds.includes(b.id));
          const cast=assignments(m),actors=new Map<string,Participant>();
          await run.claims?.acquire(claimKeys({actorIds:cast.map(a=>a.actorId)}));
          for (const a of cast) if (!available.has(a.actorId)) {
            await refresh("character:"+a.actorId,a.person);
            available.add(a.actorId);
            castSeats.push("character:"+a.actorId);
          }
          for (const a of cast) {
            if (a.portrayalMode==="direct_authorial") continue;
            if (a.portrayalMode==="dedicated_agent") actors.set(a.actor,a.person);
            else actors.set(a.actor,{entityId:a.actor,role:"ensemble",tier:"supporting",human:false,mode:"off",
              placeId:a.person.placeId,canonicalName:cast.filter(b=>b.actor===a.actor).map(b=>b.person.canonicalName).join(", ")});
          }
          const ids=cast.flatMap(a=>[a.actor,a.actorId,"character:"+a.actorId]);
          const known=new Set([...crew,...ids]);
          const proseCommitments=m.commitments.filter(c=>!known.has(c));
          const needed=new Set(m.commitments.filter(c=>known.has(c)));
          const index=inputCount+selected.movements.findIndex(item=>item.partId===m.partId);
          const bids=await Promise.all([...jobs.filter((_,i)=>!needed.size || needed.has(crew[i])),
            ...Array.from(actors,([actor,p])=>dispatch(actor,p,m.partId,index,
              p.role==="ensemble" ? collectiveInput(plan.parts,cast.filter(a=>a.actor===actor).map(a=>a.person)) : undefined))]);
          points.set(m.partId,Object.fromEntries([...actors.keys()].flatMap(actor=>
            plan.entries[actor] ? [[actor,plan.entries[actor]]] : [])));
          run.closeFeeds([...sections.map(b=>b.id),...bids.map(b=>b.actor),...ids,...proseCommitments]);
          return {bids,proseCommitments};
        };
        try {
          run.closeFeeds([author,"author"]);
          for (const prior of selected.movements.slice(0,offset)) {await feeds(prior);await run.accept(prior.partId);}
          run.restorePrefix(selected.movements.slice(0,offset).map(m=>m.partId));
          const queue=selected.movements.slice(offset);
          let pass=0;
          for (;;) {
            while (queue.length || run.superseded().length) {
              if (run.atCutoff) break;
              const m=run.superseded().find(p=>p.beatIndex===run.currentDraftingBeatIndex) ?? queue.shift() ?? run.superseded()[0];
              const movement=run.movements.get(m.partId)!;
              const index=inputCount+selected.movements.findIndex(item=>item.partId===m.partId);
              run.currentDraftingBeatIndex=index-inputCount+1;
              let prose="";
              do {
                const {bids,proseCommitments}=await feeds(m);
                await respond(plan);
                await run.ready();
                if (run.atCutoff) break;
                await run.check("draft.accept");
                const writer=await resolveSeat(m.writer);
                movement.readiness="drafting";
                movement.revision=run.lockedRevision;
                const sections=run.sections.filter(b=>m.feedsFromSectionIds.includes(b.id) || b.id==="owner-note");
                const request={partId:m.partId,artifactId:run.replyId,sections,revision:movement.revision,
                  commitments:proseCommitments,
                  expectedRevision:(await client.readArtifact({id:run.replyId}))?.revision,
                  input:plan.inputFor(roles[writer.role]),outcomes:plan.outcomes,retelling:plan.retelling,
                  movement,pacingPosture:run.pacingPosture,revisionNote:run.editorNotes.get(m.partId),bids:bids.filter(b=>b.reply && (!b.placeId || b.placeId===m.placeId))
                    .map(({actor,reply})=>({actor,reply}))};
                run.writing=m.partId;
                prose=await speak(writer,JSON.stringify(request),
                  run.artifactKey+"/movement/"+m.partId+"/"+movement.revision+"/"+pass++,plan,movement.placeId,index);
                run.writing=undefined;
                if (run.amendingByAuthor) throw problem("workflow_obligation_pending",409);
                await run.ready();
              } while (run.superseded().includes(movement));
              if (run.atCutoff) break;
              requireDeferredFilings(run.sections,[movement],run.filings.values());
              yield {authorSeatId:m.writer,partName:m.partId,prose,placeId:movement.placeId,sceneFocalizerActorId:m.sceneFocalizerActorId,
                entryPoints:{...Object.fromEntries(Object.entries(plan.entries).filter(([a])=>! /^(character|ensemble):/.test(a))),...points.get(m.partId)},
                portrayals:assignments(m).map(({actorId,actor,portrayalMode})=>({actorId,portrayalMode,
                  bid:plan.castResults.find(r=>r.actor===actor && (r as {partId?:string}).partId===m.partId)?.reply})),mode:"asked" as const};
            }
            if (run.atCutoff) break;
            for (const result of await finished) if (result.status==="rejected" && !run.atCutoff) throw result.reason;
            if (run.atCutoff) break;
            await respond(plan);
            await run.ready();
            if (!run.superseded().length) break;
          }
        } catch (error) {
          if (!run.atCutoff || context.abortSignal?.aborted) throw error;
        } finally {
          run.writing=undefined;
          if (run.atCutoff) {
            run.unplayedNote=run.unplayed.map(m=>[m.partId,...run.sections.filter(s=>m.feedsFromSectionIds.includes(s.id))
              .map(s=>s.content)].join("\n")).join("\n\n");
            await run.finishCutoff();
          }
          await finished;
        }
      },
      postRelease(plan,beats) {
        for (const beat of beats) if (beat.portrayals) beat.portrayals=beat.portrayals.map(({bid,...choice})=>choice);
        announceRelease(sql,plan,pathEpoch,beats,run.filings.values());
        options.changed?.();
        if (!run.direct) return;
        // Own a separate Chord handle. withHost may dispose the release
        // session as soon as settlement finishes, even on a slow provider.
        const horizon=async()=>{
          const review=await openManagedSessionClient(daemon,id,context,()=>({worldId,branchId}));
          try {
            const seat=await lookupSeat(sql,options,author);
            const body=await speak(seat,JSON.stringify({runEpochId:runId,provisionalAuthorReview:true,
              window:"author-notebook",turnSeq,reply:beats.map(b=>extractAndStripThoughtSpans(b.prose).publicProse)}),
              takeId+"/horizon",plan,undefined,beats.length,review);
            context.abortSignal?.throwIfAborted();
            await saveHorizon(sql,review,plan,pathEpoch,body);
            options.changed?.();
          } finally {await review.close();}
        };
        const pending=horizon().catch(error=>{
          log.error({worldId,branchId,turnSeq,takeId,area:"seat",seatId:author,role:"author",event:"seat.fault",
            message: "The saved reply still needs Author review.",
            data: { runId, stage: "horizon", code: error?.code ?? "review_failed", error: seatFaultMessage(error) } });
        });
        options.trackHorizon?.(pending);
      },
      async replaceSpan(ref) {
        await replaceActorSpans(sql,client,ref);
        await run.claims?.yield("released");
      },
      retell:(ref,change)=>retell(sql,host,run,worldId,branchId,ref,change),
      async impersonate(actorId,mode,intent) {
        const [person]=await roster(sql,options,[],[actorId]);
        if (!person || !person.human || person.mode==="off" || person.mode==="mind" || person.mode!==mode ||
          mode==="spirit" && !intent.trim()) violation();
        const seat=await resolveSeat("character:"+actorId,person);
        const prose=await speak(seat,JSON.stringify({mode,intent}),crypto.randomUUID(),undefined,person.placeId);
        if (mode==="spirit") withinIntent(intent,prose);
        if (await claim(prose)!=="clear") throw problem("protected_unknown_locked",409);
        return prose;
      },
      async verifyLine(prose) {
        if (prose===reviewedLine) return true;
        const plan=activePlan,actorId=plan?.lineActorId;
        if (!plan || !actorId || await claim(prose)!=="clear") throw problem("line_review_required",409);
        if (options.verifyLine) return options.verifyLine(prose);
        await respond(plan);
        const self=await getTier3Self(sql,{worldId,branchId,actorId,asOfStateSeq:plan.stateSeq});
        if (!self?.castLineTrusted) throw problem("line_review_required",409);
        const draft=await client.readArtifact({id:run.replyId});
        const priorFilings=new Set(run.filings.keys());
        run.reviewing=true;
        let raw:string;
        try {
          raw=await speak(await resolveSeat(author),JSON.stringify({workflowId:"line",actorId,prose,messages:await authorMail(),
            voiceFingerprint:self.voiceFingerprint,artifactId:run.replyId,expectedRevision:draft?.revision,
            input:plan.inputFor("Author"),outputSchema:lineReviewSchema}),run.artifactKey+"/voice/"+crypto.randomUUID(),plan);
        } finally {run.reviewing=false;}
        const result:unknown=JSON.parse(raw);
        if (!validLine.check(result)) throw problem("line_review_required",409);
        if (!result.voiceTrue) {
          if (!result.returnToSpeaker) throw problem("line_review_required",409);
          // A rejected reading cannot authorize a later transfer.
          for (const id of run.filings.keys()) if (!priorFilings.has(id)) run.filings.delete(id);
          lineFeedback=result.returnToSpeaker;
          return false;
        }
        if (result.spontaneousTransfer || result.bindingCommitment) {
          const filed=(ids:string[])=>{
            const promised=ids.map(id=>run.filings.get(id));
            return promised.length>0 && promised.every(p=>p && p.actorSeat===author && p.beatIndex===0) &&
              (!result.spontaneousTransfer || promised.some(p=>p?.kind==="inventory_currency" && p.reconciliationUnitKey)) &&
              (!result.bindingCommitment || promised.some(p=>p?.kind==="consequence_ruling" || p?.kind==="clock_obligation"));
          };
          if (!filed(result.clerkPromiseIds)) {
            const raw=await speak(await resolveSeat(author),JSON.stringify({workflowId:"line",actorId,prose,
              clerk:{tool:"promise_file",beatIndex:0,spontaneousTransfer:result.spontaneousTransfer,
                bindingCommitment:result.bindingCommitment,pending:[...run.filings.keys()]},
              outputSchema:clerkEscalationSchema}),run.artifactKey+"/clerk/"+crypto.randomUUID(),plan);
            const escalation:unknown=JSON.parse(raw);
            if (!validEscalation.check(escalation) || !filed(escalation.clerkPromiseIds))
              throw problem("line_scene_required",409);
          }
        }
        return true;
      },
      async ruling(query,plan) {
        const seat=await resolveSeat(author);
        const answer=await speak(seat,query,crypto.randomUUID(),plan);
        if (await claim(answer)!=="clear") throw problem("protected_unknown_locked",409);
        return {answer};
      },
      async skip(plan) {
        const gm=await resolveSeat("gm");
        const raw=await speak(gm,JSON.stringify({dryRun:true,fromClockMs:plan.startClock,toClockMs:plan.endClock,
          beats:run.sections,sovereignty:plan.outcomes,input:plan.inputFor("GM"),outputSchema:skipTrialSchema}),
          takeId+"/skip",plan);
        const span=skipTrial(raw,plan);
        if (span.interrupt?.actorId) {
          const seat=plan.cast.find(p=>p.entityId===span.interrupt?.actorId);
          if (!seat || seat.human && (seat.mode==="mind" || seat.mode==="off") && !span.hinges.length) violation();
        }
        return {skipTrial:span};
      },
      salience:options.salience ?? {async wake(receipt) {
        const [person]=await roster(sql,options,[],[receipt.actorId]);
        if (!person || person.human && person.mode==="off") return;
        await refresh("character:"+person.entityId,person);
        await deliver(receipt.actorId,receipt.perceivedText);
      }},
      [Symbol.asyncDispose]: () => close.disposeAsync(),
    };
    close.defer(() => { hostDisposing = true; });
    return host;
  } catch (error) {
    hostDisposing = true;
    await close.disposeAsync();
    throw error;
  }
}
