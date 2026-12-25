// CORE §§3.3, 5–6, 7.2, 8.4, RPH §§2,8. Chord owns the standing seats and publishes each
// draft revision. SQL settlement consumes Pi's staged envelopes without waking a model.
import { BACKGROUND_CONTEXT, withCancel, withoutAbortSignal, type Context } from "@earendil-works/chord/context";
import { createSession, type LiveState, type EntryRecord } from "@earendil-works/pi-durable";
import { openSessionClient, openPostgresStorage, seatId, type RphDaemonHandle,
  type SessionClient, type RoomClient } from "rp-harness";
import { flightEvents, type TurnProgress } from "../phase-a/progress";
import { resolveSeat as lookupSeat, identity } from "../phase-a/standing";
import { projectWitnesses, acousticCue } from "../phase-a/spatial";
import { mapParallel } from "pi-multiplex";
import { companyPlan, companyPlanSchema, loadWorkflow, skipTrial, skipTrialSchema, mindContract, mindReply, playerIntent, quotedSpeech, roster, agency, violation, withinIntent, type Participant, type PlayerInput } from "./workflows";
import { materialize, type SeatRun } from "../phase-a/material";
import { extractAndStripThoughtSpans, projectProse } from "../prose";
import { recordSeatPrompt } from "../zones";
import { resolve } from "node:path";
import { laneRoles, CompanyRun, claimSteers } from "./lanes";
import { restoreTranscripts, runEpoch } from "./checkpoints";
import { ClaimGate, claimKeys } from "../claims";
import { trustedSpeaker, directInput, takeIn } from "./passthrough";
import type { StudioConfig } from "../../guidance/studio";
import type { EntryPoints } from "../phase-a/store";
import type { Sql } from "postgres";
import { checkProtectedUnknowns } from "../../kernel/entities/locks";
import { branch } from "../../kernel/cow/read";
import type { TurnHost, Deliberation } from "../phase-a/index";
import { composeDraft } from "../phase-a/draft";
import { beatSlice, problem, takeAt, type BranchRef, type Beat, type TurnRef, type Data, type StoredBeat } from "../phase-a/store";

type Model = { provider: string; modelId: string };
type Assistant = Extract<NonNullable<EntryRecord["model"]>[number],{ role:"assistant" }>;
type Reply = { text:string } & Partial<Pick<Assistant,"usage" | "model" | "provider">>;
export interface RphTurnHost extends TurnHost, AsyncDisposable {
  retell: (ref: TurnRef, change: { operation: "swipe" | "revise" | "continue"; fromBeatIndex?: number;
    player_channels?:PlayerInput["channels"];takeId?:string;mode?:"play_carry"|"afresh";lockedReceipts?:readonly Data[];feedback?: readonly string[]; seed?: string; outcomes?: Data; preceding?: string }) => Promise<Beat[]>;
  impersonate: (actorId: string, mode: "spirit" | "free", intent: string) => Promise<string>;
}
export interface RphHostOptions extends BranchRef, TurnProgress {
  retryModel?: Model & {role:string;seatId?:string;external?:boolean};
  guidance?:(path:string)=>Promise<string>;
  studio?:{config:StudioConfig;reminder?:string|null};
  project?:TurnHost["project"];
  external?: {
    bound(actor:string,role?:string):boolean;
    speak(host:RphTurnHost,actor:string,text:string,plan?:SeatRun,role?:string):Promise<{text:string;provenance:Data}>;
  };
  daemon: RphDaemonHandle;
  context?: Context;
  model?: Model;
  onRelease?: TurnHost["onRelease"];
  salience?: TurnHost["salience"];
  verifyLine?: TurnHost["verifyLine"];
  editor?: TurnHost["editor"];
  observe?: (plan: Deliberation, beat: Beat) => Promise<Pick<Beat,"placeId" | "entityIds" | "witnesses">>;
}
type Observation = {
  input(id:number):void;
  tool(name:string):void;
  thinking(preview:string|undefined,writing:boolean):void;
};

// Attach the observer before submission. A fast model may already be done
// when the request receipt arrives, and intermediate tool calls are not prose.
async function submit(client: SessionClient, text: string, requestId: string, progress: Observation, signal: AbortSignal | undefined,runEpochId:string,
  standing?:{client:SessionClient;actorId:string}) {
  signal?.throwIfAborted();
  const initial = client.getSnapshot().view.entries.at(-1)?.id ?? 0;
  const answer = Promise.withResolvers<Reply>();
  let answerId:number|undefined,receipt: number | undefined, task: number | undefined;
  let lastEntry=initial,preview="",written=0;
  const tools=new Set<string>();
  function tool(id:string,name:string) {
    if (!id || !name || tools.has(id)) return;
    tools.add(id);
    progress.tool(name);
  }
  const observe = () => {
    if (receipt === undefined) return;
    const { view, status } = client.getSnapshot();
    if (status === "disconnected" || status === "failed") return answer.reject(problem("seat_disconnected",503));
    const live = view.docs["pi.live"] as LiveState | undefined;
    // Pi can publish a completed assistant entry between two live snapshots.
    // Walk only this submission's new suffix and count the same call ID once.
    let first=view.entries.length;
    while (first && view.entries[first-1].id>lastEntry) first--;
    for (const entry of view.entries.slice(first)) {
      lastEntry=entry.id;
      for (const m of entry.model ?? []) if (m.role==="assistant") for (const part of m.content) {
        if (part.type==="toolCall") tool(part.id,part.name);
        if (part.type==="thinking" && part.thinking && preview!==part.thinking.slice(-480)) {
          preview=part.thinking.slice(-480);
          progress.thinking(preview,false);
        }
      }
    }
    if (live?.runFailure?.inputs.some(id=>id===receipt))
      return answer.reject(Object.assign(new Error(live.runFailure.detail || live.runFailure.reason),
        {runFailureReason:live.runFailure.reason}));
    if (live?.run?.inputs.some(id=>id===receipt)) {
      task = live.run.taskId;
      progress.input(live.run.inputs[0]);
      for (const slot of [...live.tools ?? [],...live.nestedTools ?? []]) tool(slot.callId,slot.name);
      for (const part of live.generation?.message?.content ?? []) {
        if (part.type==="toolCall") tool(part.id,part.name);
        if (part.type==="thinking" && part.thinking && preview!==part.thinking.slice(-480)) {
          preview=part.thinking.slice(-480);
          progress.thinking(preview,false);
        }
        if (part.type==="text" && part.text && written!==part.text.length) {
          written=part.text.length;
          progress.thinking(undefined,true);
        }
      }
      return;
    }
    if (standing && !answerId) return;
    const entry = view.entries.findLast(e => e.kind==="pi.assistant" &&
      (standing ? e.id===answerId : e.id>initial && (task===undefined || e.byTaskId===task)));
    if (entry) complete(entry);
  };
  function complete(entry:EntryRecord) {
    const message=entry.model?.find(m=>m.role==="assistant");
    if (!message || message.content.some(c => c.type === "toolCall")) return;
    if (message.stopReason === "error" || message.stopReason === "aborted")
      return answer.reject(new Error(message.errorMessage || message.stopReason));
    const { usage,model,provider } = message;
    answer.resolve({ text:message.content.map(c => c.type === "text" ? c.text : "").join(""),usage,model,provider });
  };
  const unsubscribe = client.subscribe(observe);
  const abort = () => answer.reject(signal?.reason);
  try {
    if (standing) {
      const {client:parent,actorId}=standing;
      const {woken}=await parent.wakeActors({runEpochId,targets:[{actorId,text,requestId,sliceTag:runEpochId}]});
      const wake=woken.find(w=>w.actorId===actorId);
      if (!wake || wake.conversationId!==client.getSnapshot().view.conversation.id) throw problem("target_changed",409);
      receipt=wake.submissionId;
      const joined=parent.joinActors({actorIds:[actorId],submissionIds:{[actorId]:receipt},mode:"all"});
      void joined.then(async result=>{
        const settled=result.settled.find(s=>s.actorId===actorId && s.submissionId===receipt);
        if (result.status!=="settled" || settled?.status!=="done" || !settled.answer)
          return answer.reject(problem("seat_fault",502));
        answerId=settled.answer;
        const entry=client.getSnapshot().view.entries.find(e=>e.id===answerId) ??
          (await client.entries({minEntryId:answerId,maxEntryId:answerId,limit:1})).items[0];
        if (!entry || entry.id!==answerId || entry.kind!=="pi.assistant") throw problem("seat_fault",502);
        complete(entry);
      }).catch(answer.reject);
    } else receipt=(await client.submit({text,requestId,runEpochId,whenBusy:"reject"})).id;
    signal?.throwIfAborted();
    signal?.addEventListener("abort",abort,{ once:true });
    observe();
    return await answer.promise;
  } finally {
    unsubscribe();
    signal?.removeEventListener("abort",abort);
    if (signal?.aborted && receipt !== undefined) await client.abort({});
  }
}

// CORE §§1.4, 6.1. Observe worker failure before Chord starts connecting.
// Once connected, keep the session alive for abort and cleanup until close.
export async function openManagedSessionClient(
  daemon: RphDaemonHandle,
  id: string,
  context: Context,
  sessionScope?: () => Record<string, string> | undefined,
): Promise<SessionClient> {
  context.abortSignal?.throwIfAborted();
  if (daemon.workers.state()[id]?.status === "failed")
    await daemon.workers.retry(id, withoutAbortSignal(context));

  const connectScope = withCancel(withoutAbortSignal(context));
  let settled = false;
  let abortedEarly = false;
  const failed = Promise.withResolvers<never>();
  function failConnect(error: unknown) {
    if (settled) return;
    settled = true;
    abortedEarly = true;
    connectScope.cancel();
    failed.reject(error);
  }
  const obs = await daemon.workers.changes.follow({
    advance(call) {
      if (call.kind !== "value") return;
      const state = (call.value as Record<string, { status?: string; error?: string } | undefined>)[id];
      if (state?.status === "failed") failConnect(new Error(state.error || "worker_unavailable"));
    },
    end() {},
  });
  const onAbort = () => failConnect(context.abortSignal?.reason ?? new Error("aborted"));
  try {
    const state = obs.value[id];
    if (state?.status === "failed") failConnect(new Error(state.error || "worker_unavailable"));
    if (context.abortSignal?.aborted) onAbort();
    else context.abortSignal?.addEventListener("abort", onAbort, { once: true });

    const opening = openSessionClient(daemon.hostInstance, id, connectScope.context, sessionScope);
    const guarded=opening.then(async client=>{
      if (abortedEarly) await client.close();
      return client;
    });
    const client = await Promise.race([guarded, failed.promise]);
    settled = true;
    const closeClient = client.close.bind(client);
    return {
      ...client,
      async close() {
        try { await closeClient(); }
        finally { connectScope.cancel(); }
      },
    };
  } catch (error) {
    connectScope.cancel();
    throw error;
  } finally {
    obs.detach();
    context.abortSignal?.removeEventListener("abort", onAbort);
  }
}

export async function createRphTurnHost(sql: Sql, options: RphHostOptions) {
  const { daemon, worldId, branchId, context = BACKGROUND_CONTEXT } = options;
  const { rphSessionId: id } = await branch(sql,{ worldId,branchId });
  const summary = await daemon.catalog.getSession(id);
  if (!summary || summary.scope?.worldId !== worldId || summary.scope.branchId !== branchId)
    throw problem("seat_forbidden",403);
  const client = await openManagedSessionClient(daemon, id, context, () => ({ worldId, branchId }));
  const close = new AsyncDisposableStack();
  close.defer(() => client.close());
  try {
    const author = "lead", narrator = "narrator", clerk = "clerk", keeper = "keeper", company = "company";
    const members=[author,narrator,clerk,keeper,"co-writer","gm","co-gm","stage-director","editor"];
    const events=flightEvents(options);
    const takeId=options.takeId ?? crypto.randomUUID(),turnSeq=options.turnSeq ?? 0;
    const [row]=turnSeq ? await sql`SELECT path_epoch FROM rpe_v5.rpe_chronicle_turn
      WHERE world_id=${worldId} AND branch_id=${branchId} AND turn_seq=${turnSeq} LIMIT 1` : [];
    const pathEpoch=Number(row?.path_epoch ?? 0)+1;
    const runId=runEpoch({worldId,branchId,takeId,turnSeq},pathEpoch);
    const run=new CompanyRun(client,runId,takeId,pathEpoch,context.abortSignal,options.changed);
    run.claims=close.use(new ClaimGate(sql,{worldId,branchId},runId,author,"live_turn",context.abortSignal,
      options.flightLog,options.changed));
    options.onCompany?.(run);
    if (options.changed) close.defer(client.subscribe(options.changed));
    options.onSession?.(()=>client.getSnapshot().taskGraph);
    close.defer(()=>options.onSession?.(undefined));
    const resolveSeat=async(actor:string,person?:Participant)=>{
      context.abortSignal?.throwIfAborted();
      try { return await lookupSeat(sql,options,actor,person); }
      catch (e) {
        if (!context.abortSignal?.aborted) events.fault(identity(actor,person),e,0);
        throw e;
      }
    };
    type Seat=Awaited<ReturnType<typeof resolveSeat>>;
    const ensure=async(seat:Seat,systemPrompt?:string)=>{
      context.abortSignal?.throwIfAborted();
      const actor=await client.ensureActor({...seat.settings,...systemPrompt && {systemPrompt},
        tools:seat.disabled ? []:seat.tools});
      options.onConversation?.(actor.conversationId);
      return actor;
    };
    const refresh=async(actor:string,person?:Participant)=>{
      const seat=await resolveSeat(actor,person);
      try { await ensure(seat); return seat.info; }
      catch (e) {
        if (!context.abortSignal?.aborted) events.fault(seat.info,e,0);
        throw e;
      }
    };
    await Promise.all([...members,"referee"].map(actor=>refresh(actor)));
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
    await Promise.all(Object.entries(laneRoles).filter(([lane])=>lane!=="Cast").map(async ([lane,seats])=>{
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
    let revision = room.getSnapshot().room.revision;
    // A fresh read-only snapshot sees the worker's latest commit. All writes
    // stay on SessionContract: two Pi writers would race document allocation.
    const session: TurnHost["session"] = {
      async snapshot(token,key,ctx) {
        const reader = createSession(await openPostgresStorage(daemon.pg.sql,id,{ ownsPool:false }));
        try { return await reader.snapshot(token,key,ctx); }
        finally { await reader.close(BACKGROUND_CONTEXT); }
      },
    };
    const claim = async (claimSummary: string) => (await checkProtectedUnknowns(sql,{ worldId,branchId,claimSummary })).verdict;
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
    const speak=async (seat:Seat,text:string,callId:string,plan?:SeatRun & {parts?:readonly Beat[]},
      placeId?:string,index=0,anchor?:number,entries=plan?.entries,conversationId?:number,signal=context.abortSignal)=>{
      signal?.throwIfAborted();
      const {actor,person,role,external,selected,offline,info}=seat;
      const started=Date.now(),elapsed=()=>Date.now()-started;
      const observer:Observation={
        input:id=>{run.activeInputs.set(actor,id);},
        tool:name=>events.tool(info,name,elapsed()),
        thinking:(preview,writing)=>options.onSeatThinking?.(info,preview,writing),
      };
      if (person) options.onPhase?.("cast");
      if (actor===narrator) options.onPhase?.("narrator",Math.max(0,index-(plan?.parts?.length ?? 0)));
      events.start(info);
      try {
        if (seat.disabled) throw problem("seat_fault",502);
        if (role==="understudy" && person?.mode==="off") violation();
        if (offline) throw problem("no_model",502);
        if (plan && "recovery" in plan && plan.recovery) callId+="/retry/"+crypto.randomUUID();
        const parked=await claimSteers(sql,options,id,actor,callId);
        if (parked) text=JSON.stringify({input:text,steers:parked.steers});
        const {prompt,trace,activeCanonRevs,canon}=await materialize(sql,options,actor,role,text,external || offline,
          seat.tools,seat.toolSchema,plan,person,placeId,index);
        const join=(segments:typeof prompt.systemBlocks)=>segments.map(b=>b.text).join("\n\n");
        const systemPrompt=join(prompt.systemBlocks.filter(b=>b.zone<2));
        const standing=await ensure(seat,systemPrompt);
        signal?.throwIfAborted();
        let reply:string,record:Data,toolPayloads:unknown[]=[],ratio=0,weightedTokens=prompt.totalEstimatedTokens;
        if (external) {
          const result=await options.external!.speak(host,actor,join(prompt.systemBlocks),plan,role);
          reply=result.text;
          record={...result.provenance,source:"estimated"};
        } else {
          const parent=conversationId ?? standing.conversationId;
          const conversation=anchor==null ? {conversationId:parent} : await client.fork({conversationId:parent,entryId:anchor});
          options.onConversation?.(conversation.conversationId);
          const child=await client.openChild(conversation.conversationId);
          try {
            if (conversation.conversationId!==standing.conversationId && selected)
              await child.configure({model:selected,thinkingLevel:standing.thinkingLevel});
            const before=child.getSnapshot().view.entries.at(-1)?.id ?? 0;
            const sinceStart=()=>child.getSnapshot().view.entries.filter(e=>e.id>before);
            const result=await submit(child,join([...prompt.workingSetBlocks,...prompt.volatileBlocks]),callId,observer,signal,runId,
              conversation.conversationId===standing.conversationId?{client,actorId:actor}:undefined);
            const span=sinceStart(),messages=span.flatMap(e=>e.model ?? []);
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
            weightedTokens=usage.input+usage.output+usage.cacheWrite+usage.cacheRead*0.1;
            toolPayloads=messages.flatMap((m):unknown[]=>m.role==="toolResult" ? [m] :
              m.role==="assistant" ? m.content.filter(c=>c.type==="toolCall") : []);
            if (entries && span.length) entries[actor]={entryId:String(span.at(-1)!.id),firstEntryId:String(span[0].id),
              previousEntryId:String(before),conversationId:conversation.conversationId,activeCanonRevs};
            reply=result.text;
            record={connectionId:selected?.provider ?? result.provider,modelId:selected?.modelId ?? result.model,
              transport:"direct",source:"providerBilled",usage,costUsd:usage.cost,timestamp:Date.now()};
          } finally { run.activeInputs.delete(actor);await child.close(); }
        }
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
        await parked?.acknowledge();
        events.done(info,elapsed(),record.usage);
        return reply;
      } catch (error) {
        if (!signal?.aborted) events.fault(info,error,elapsed());
        throw error;
      }
    };
    // mapParallel rejects on the first failure. Drain siblings before closing
    // their parent session or letting a retry reuse their standing conversations.
    async function parallel<T>(people:Participant[],maxConcurrency:number,
      work:(person:Participant,signal:AbortSignal)=>Promise<T>) {
      const pending:Promise<T>[]=[];
      try {
        return await mapParallel(people,(person,_,signal)=>{
          const job=work(person,signal);
          pending.push(job);
          return job;
        },{maxConcurrency:Math.max(1,maxConcurrency),signal:context.abortSignal});
      } finally { await Promise.allSettled(pending); }
    }
    const host: RphTurnHost = {
      author,narrator,clerk,keeper,company,context,session,progress:options,run,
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
      editor: options.editor,project:options.project,
      async onRelease(part,artifact) {
        events.released(part);
        revision = Math.max(revision,room.getSnapshot().room.revision);
        if (!await room.updatePart({ actorId: author, part: "released", revision,
          text: JSON.stringify({ artifactId: artifact.id, part: part.partName, revision: artifact.revision }) }))
          throw problem("head_seq_conflict",409);
        revision++;
        const view=projectProse(part.prose,part.speakerSpans);
        await options.onRelease?.({...part,prose:view.proseLiteral,speakerSpans:view.speakerSpans},artifact);
      },
      async prepareCompany(plan) {
        const read=options.guidance ?? ((path:string)=>Bun.file(resolve(import.meta.dir,"../../../guidance",path)).text());
        run.direct=!!plan.directPassThroughSeatId;
        const target=plan.directPassThroughSeatId;
        const selected=target ? undefined : plan.company ?? companyPlan(await speak(await resolveSeat(author),JSON.stringify({
          runEpochId:runId,workflowId:plan.workflow,outline:plan.outline,lineActorId:plan.lineActorId,
          input:plan.inputFor("Author"),players:plan.players,places:plan.places,
          cast:plan.cast.map(p=>({id:p.entityId,placeId:p.placeId,role:p.role,mode:p.mode})),
          outputSchema:companyPlanSchema}),takeId+"/author",plan));
        if (selected && plan.workflow!=="auto" && selected.workflowId!==plan.workflow) throw problem("invalid_workflow",409);
        plan.company=selected;
        plan.workflow=target ? target==="narrator"?"scene":"line" : selected!.workflowId;
        run.workflowId=run.direct?"direct_passthrough":plan.workflow;
        if (plan.workflow==="line") {
          const actorId=target ?? selected?.lineActorId ?? plan.lineActorId ?? violation();
          if (plan.lineActorId && actorId.replace(/^character:/,"")!==plan.lineActorId) violation();
          const speaker=await trustedSpeaker(sql,plan,actorId);
          plan.lineActorId=run.lineActorId=speaker.entityId;
          plan.parts=[];
        }
        const {text,...workflow}=await loadWorkflow(plan.workflow,read,takeId);
        plan.workflowText=text;
        if (!await client.setWorkflow({...workflow,...run.direct && {workflow:run.workflowId,required:[]},
          facts:{beatCount:selected?.beats.length ?? 1}})) throw problem("invalid_workflow",409);
        if (!run.direct && selected && !["line","ruling"].includes(plan.workflow)) {
          await run.prepare(selected,author,!!plan.recovery);
          if (run.lockedRevision) plan.outlineId=run.outlineId;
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
          const seat=await resolveSeat(actor,p);
          if (p) {
            await ensure(seat);
            run.lanes.set("Cast",[actor]);
            await channel(run.laneRoom("Cast"),[actor],true);
          }
          const prose=await speak(seat,JSON.stringify({...directInput(plan,actor),partId:"0",artifactId:run.replyId,
            expectedRevision:(await client.readArtifact({id:run.replyId}))?.revision}),takeId+"/direct/"+actor,plan,p?.placeId,inputCount);
          if (p?.human && p.mode==="spirit") withinIntent(playerIntent(plan.players.find(s=>s.seatId===p.entityId)),prose);
          yield {authorSeatId:actor,partName:"0",prose,placeId:p?.placeId ?? plan.places[0],mode:"asked" as const};
          return;
        }
        if (!selected || !selected.movements.length) throw problem("empty_reply",409);
        const crew=[...new Set(selected.seats)];
        if (crew.some(s=>![...members,"referee"].includes(s) || s===author || s===narrator)) throw problem("seat_forbidden",403);
        const actors=[...new Set(selected.cast)].map(id=>plan.active.find(p=>p.entityId===id) ?? violation());
        const available=new Set(actors.map(p=>p.entityId));
        const castSeats=actors.map(p=>"character:"+p.entityId);
        run.lanes.set("Cast",castSeats);
        await Promise.all(actors.map(p=>refresh("character:"+p.entityId,p)));
        if (castSeats.length) await channel(run.laneRoom("Cast"),castSeats,true);
        await run.check("table.seat");
        await run.openKnots(selected,available,close);
        await run.check("beat.dispatch");
        const requests=[...crew.map(actor=>({actor,person:undefined as Participant|undefined})),
          ...actors.map(person=>({actor:"character:"+person.entityId,person}))];
        const jobs=requests.map(async ({actor,person})=>{
          const prior=plan.castResults.find(r=>r.actor===actor);
          if (prior) {if (person && prior.consulted) plan.consulted.add(person.entityId);return prior;}
          const seat=await resolveSeat(actor,person),placeId=person?.placeId;
          const own=plan.players.find(p=>p.seatId===person?.entityId);
          const mind=person?.human && person.mode==="mind";
          const body=person ? {who:person.entityId,mode:person.human?person.mode:undefined,
            perceptions:plan.parts.flatMap(b=>b.witnesses?.filter(w=>w.actorId===person.entityId).map(w=>({
              clarity:w.clarity,token:w.token,text:w.token?undefined:extractAndStripThoughtSpans(w.perceivedText).publicProse})) ?? []),
            thought:own?.channels.thought,intent:own && {speech:own.channels.speech,action:own.channels.action},
            outputSchema:mind?mindContract:undefined} : {beats:run.sections,outcomes:plan.outcomes,input:plan.inputFor("GM")};
          const raw=await speak(seat,JSON.stringify(body),takeId+"/company/"+actor,plan,placeId,inputCount);
          if (person?.human && person.mode==="spirit" && raw.trim()) {
            withinIntent(playerIntent(own),raw);
            await run.confirmSpirit(person,raw);
          }
          const result={actor,placeId,consulted:!!person && plan.consulted.has(person.entityId),
            reply:mind?undefined:raw,...mind && {mind:mindReply(raw),inferredByUnderstudy:true}};
          plan.castResults.push(result);
          return result;
        });
        const finished=Promise.allSettled(jobs);
        const feeds=async(m:typeof selected.movements[number])=>{
          const sections=run.sections.filter(b=>m.feedsFromSectionIds.includes(b.id));
          const needed=new Set([...m.commitments,...sections.flatMap(b=>b.members ?? [])]);
          const bids=await Promise.all(jobs.filter((_,i)=>{
            const {actor,person}=requests[i];
            if (needed.has(actor) || person && needed.has(person.entityId)) return true;
            return person ? (!person.placeId || person.placeId===m.placeId) : !m.commitments.length;
          }));
          run.closeFeeds([...sections.map(b=>b.id),...bids.flatMap(b=>[b.actor,b.actor.replace(/^character:/,"")])]);
          return bids;
        };
        try {
        for (const prior of selected.movements.slice(0,offset)) {await feeds(prior);await run.accept(prior.partId);}
        const queue=selected.movements.slice(offset);
        while (queue.length || run.superseded().length) {
          const m=queue.shift() ?? run.superseded()[0];
          const bids=await feeds(m);
          run.writing=m.partId;
          await run.ready();
          await run.check("draft.accept");
          const writer=await resolveSeat(m.writer);
          const movement=run.movements.get(m.partId)!;
          let prose:string;
          do {
            movement.readiness="drafting";
            movement.revision=run.lockedRevision;
            const sections=run.sections.filter(b=>m.feedsFromSectionIds.includes(b.id) || b.id==="owner-note");
            prose=await speak(writer,JSON.stringify({partId:m.partId,artifactId:run.replyId,sections,
              expectedRevision:(await client.readArtifact({id:run.replyId}))?.revision,
              input:plan.inputFor(m.writer===author?"Author":"Narrator"),outcomes:plan.outcomes,
              bids:bids.filter(b=>b.reply && (!b.placeId || b.placeId===m.placeId)).map(({actor,reply})=>({actor,reply}))}),
              takeId+"/movement/"+m.partId+"/"+movement.revision,plan,m.placeId,inputCount+selected.movements.indexOf(m));
            await run.ready();
          } while (run.lockedRevision!==movement.revision || run.view().movements.some(v=>v===movement && v.readiness==="superseded"));
          yield {authorSeatId:m.writer,partName:m.partId,prose,placeId:m.placeId,sceneFocalizerActorId:m.sceneFocalizerActorId,
            entryPoints:{...plan.entries},mode:"asked" as const};
          run.writing=undefined;
        }
        for (const result of await finished) if (result.status==="rejected") throw result.reason;
        } finally {run.writing=undefined;await finished;}
      },
      postRelease(plan,beats) {
        const witnesses=takeIn(sql,plan,beats,async p=>{await refresh("character:"+p.entityId,p);},deliver);
        const collected=Promise.allSettled([witnesses]);
        close.defer(async()=>{
          const [outcome]=await collected;
          if (outcome.status==="rejected") throw outcome.reason;
        });
        if (!run.direct) return;
        const review=resolveSeat(author).then(seat=>speak(seat,JSON.stringify({runEpochId:runId,
          provisionalAuthorReview:true,reply:beats.map(b=>b.prose)}),takeId+"/horizon",plan));
        const joined=review.then(text=>room.postMessage({actorId:author,text,delivery:"passive"}))
          .catch(error=>{options.flightLog?.error({worldId,branchId,area:"seat",event:"seat.fault",
            message:"The saved reply still needs Author review.",data:{runId,error:String(error)}});throw error;});
        const outcome=Promise.allSettled([joined]);
        close.defer(async()=>{const [r]=await outcome;if (r.status==="rejected") throw r.reason;});
      },
      async replaceSpan(ref) {
        const old=await takeAt(sql,ref,ref.replacedTakeId),points=old.beat_actor_entry_points ?? {};
        const ranges=new Map<string,{first:number;last:number;conversationId?:number}>();
        for (const [idx,actors] of Object.entries(points)) {
          if (+idx<ref.fromBeatIndex || ref.kept && +idx!==ref.fromBeatIndex) continue;
          for (const [actor,entry] of Object.entries(actors)) {
            const prior=points[+idx-1]?.[actor];
            if (prior?.entryId===entry.entryId || !entry.firstEntryId) continue;
            const range=ranges.get(actor);
            ranges.set(actor,{first:Math.min(range?.first ?? Infinity,+entry.firstEntryId),
              last:Math.max(range?.last ?? 0,+entry.entryId),conversationId:entry.conversationId});
          }
        }
        const rows=await sql`SELECT prose_literal,membrane_acl FROM (${beatSlice(sql,ref,ref.turnSeq,ref.takeId)}) b
          WHERE beat_index>=${ref.fromBeatIndex} AND (NOT ${ref.kept} OR beat_index=${ref.fromBeatIndex})
          ORDER BY beat_index LIMIT 24`;
        for (const [actor,range] of ranges) {
          const standing=client.getSnapshot().actors.find(a=>a.id===actor);
          if (!standing || range.conversationId && standing.conversationId!==range.conversationId) continue;
          const child=await client.openChild(standing.conversationId);
          try {
            const entryIds=child.getSnapshot().view.entries.filter(e=>e.id>=range.first && e.id<=range.last).map(e=>e.id);
            if (!entryIds.length) continue;
            const seat=actor.startsWith("character:") ? actor.slice(10):undefined;
            const replacement=rows.filter(b=>!seat || b.membrane_acl.knownSeatIds?.includes(seat))
              .map(b=>extractAndStripThoughtSpans(b.prose_literal).renderForViewer(seat)).join("\n");
            if (!await client.excise({actorId:actor,conversationId:standing.conversationId,entryIds,replacement}))
              throw problem("conflicts_unresolved",409);
          } finally { await child.close(); }
        }
      },
      async retell(ref,change) {
        if (ref.worldId!==worldId || ref.branchId!==branchId) throw problem("seat_forbidden",403);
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
        const request=change.takeId ?? crypto.randomUUID(),fresh=change.mode==="afresh";
        const stateSeq=Number(fresh ? prior.pre_turn_state_seq:prior.post_turn_state_seq);
        const table=prior.provenance.tableSeats ?? [];
        const cast=await roster(sql,ref,places,[...table.map(p=>p.seatId),...seatId ? [seatId] : [],
          ...lineId ? [lineId] : []],stateSeq);
        const humans=cast.filter(p=>p.human);
        // Old single-player takes predate the recorded seat id. Never grant one
        // player's mandate to several PCs when the original owner is ambiguous.
        const owner=cast.find(p=>p.entityId===seatId) ?? (!seatId && humans.length===1 ? humans[0] : undefined);
        const players:readonly PlayerInput[]=table.length ? table : owner ? [{seatId:owner.entityId,channels,
          placeId:recorded?.place_id ?? owner.placeId,quotedSpeech:!player_channels && quotedSpeech(input?.player_input_raw,channels)}] : [];
        for (const p of cast) if (players.some(player=>player.seatId===p.entityId)) {
          p.human=true;
          p.role="understudy";
        }
        const lineActor=line && cast.find(p=>p.entityId===lineId);
        if (lineActor && lineActor.mode==="spirit" && !playerIntent(players.find(p=>p.seatId===lineId)).trim()) violation();
        if (line && (!lineActor || lineActor.human && ["off","mind"].includes(lineActor.mode))) violation();
        const trace={calls:[] as Data[],callPayloads:{}};
        const plan:SeatRun={...ref,takeId:change.takeId ?? prior.take_id,stateSeq,cast,historical:true,
          realityId:prior.provenance.realityId,endClock:fresh ? prior.provenance.startClock:prior.provenance.endClock,
          alerts:new Map(),entries,consulted:new Set(),callPayloads:trace.callPayloads,recordExternal(call){trace.calls.push(call);}};
        const originalActors=new Set(Object.entries(points).filter(([index])=>Number(index)>=from).flatMap(([,p])=>Object.keys(p)));
        for (const call of prior.provenance.calls ?? []) if (typeof call.seatId==="string" && Number(call.beatIndex)>=from)
          originalActors.add(call.seatId);
        const writerSeat=()=>lineActor ? resolveSeat("character:"+lineActor.entityId,lineActor) : resolveSeat(narrator);
        const writer=await writerSeat();
        const generated=suffix.filter(r=>continuing || !playerId(r.part_name)).length;
        const revisiting=!line && (change.operation==="revise" || fresh) ?
          cast.filter(p=>!p.human && originalActors.has("character:"+p.entityId)):[];
        options.onSeatQueued?.(writer.info);
        const waking=revisiting.filter(p=>restored || anchorFor("character:"+p.entityId).entryId);
        for (const p of waking) options.onSeatQueued?.(identity("character:"+p.entityId,p));
        if (waking.length || line) options.onPhase?.("cast");
        const bids=await parallel(waking,waking.length,async (p,signal)=>{
          const actor="character:"+p.entityId,{entryId,conversationId}=anchorFor(actor);
          if (!entryId && !restored) return;
          const seat=await resolveSeat(actor,p);
          const perceptions=await sql`SELECT i.clarity,i.perceived_text FROM rpe_v5.rpe_cast_sensory_inbox i
            WHERE i.world_id=${worldId} AND i.branch_id=${prior.branch_id} AND i.actor_id=${p.entityId}
              AND i.literary_turn_seq=${ref.turnSeq} AND i.beat_index<${from}
            ORDER BY i.beat_index,i.sensory_id LIMIT 32`;
          const reply=await speak(seat,JSON.stringify({perceptions:perceptions.map(w=>w.clarity==="clear" ?
            extractAndStripThoughtSpans(w.perceived_text).publicProse:w.clarity==="muffled" ?
            acousticCue(w.perceived_text):{visualOnly:true})}),request+"/"+actor,plan,p.placeId,from,
            entryId,entries,conversationId,signal);
          return {actor,reply,placeId:p.placeId};
        });
        const consulted=new Set(plan.consulted);
        if (change.mode==="play_carry") {
          for (const actor of originalActors) if (actor.startsWith("character:")) consulted.add(actor.slice(10));
        }
        for (const p of players) if (playerIntent(p).trim() && cast.some(a=>a.entityId===p.seatId && a.mode==="spirit"))
          consulted.add(p.seatId);
        async function* rewrite() {
          const anchor=anchorFor(writer.actor);
          let callsLeft=generated;
          for (const row of suffix) {
            const placeId=row.place_id ?? undefined,submitted=!continuing && playerId(row.part_name);
            const partName=continuing ? "joined-"+(row.beat_index+1) : row.part_name;
            const part={partName,placeId,sceneFocalizerActorId:row.scene_focalizer_actor_id ?? undefined};
            if (submitted) {
              yield {...part,authorSeatId:author,playerSeatId:submitted,prose:row.prose_literal,
                speakerSpans:row.speaker_spans,entryPoints:{...entries}};
              continue;
            }
            const local=players.filter(p=>!p.placeId || p.placeId===placeId);
            const own=lineActor ? players.find(p=>p.seatId===lineActor.entityId) : undefined;
            const visible=local.length===1 ? local[0].channels : !players.length ? channels : {};
            const body=lineActor ? {line:channels.speech,mode:lineActor.mode,
              intent:own && {speech:own.channels.speech,action:own.channels.action}} : {
              ...instructions,bids:bids.filter(b=>b && b.placeId===placeId),worldClockMs:plan.endClock,
              original:fresh ? undefined : extractAndStripThoughtSpans(row.prose_literal).publicProse,
              speech:visible.speech,action:visible.action,
              players:local.map(({seatId,channels})=>({seatId,speech:channels.speech,action:channels.action}))};
            const firstBeat=callsLeft--===generated;
            const prose=await speak(await writerSeat(),JSON.stringify(body),request+"/"+row.beat_index,plan,
              placeId,row.beat_index+Number(continuing),firstBeat ? anchor.entryId : undefined,
              entries,firstBeat ? anchor.conversationId : entries[writer.actor]?.conversationId);
            if (lineActor) consulted.add(lineActor.entityId);
            yield {...part,prose,authorSeatId:writer.actor,entryPoints:{...entries}};
          }
        }
        const draft=await composeDraft(host,"reply-"+request,rewrite(),{workflow:prior.workflow_kind,completed:[],cast,
          lineSeat:line ? writer.actor : undefined,verifyLine:host.verifyLine,validSeatIds:new Set(cast.map(p=>p.entityId)),
          async finalize(beat,_,source) {
            if (source.playerSeatId && source.prose!==beat.prose) violation();
            if (lineActor && !beat.speakerSpans?.length)
              beat.speakerSpans=[{speakerEntityId:lineActor.entityId,start:0,end:beat.prose.length}];
            agency(beat,cast,players,consulted,source.playerSeatId ? source : undefined);
            if (!source.playerSeatId) await run.checkMandates(beat,cast);
            beat.witnesses=await projectWitnesses(sql,ref,beat,stateSeq);
          }});
        draft.beats[0].trace=trace;
        return draft.beats;
      },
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
      verifyLine:options.verifyLine ?? (async prose=>(await claim(prose))==="clear"),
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
    return host;
  } catch (error) {
    await close.disposeAsync();
    throw error;
  }
}
