// CORE §§3.3, 5–6, 7.2, 8.4, RPH §§2,8. Chord owns the standing seats and publishes each
// draft revision. SQL settlement consumes Pi's staged envelopes without waking a model.
import { BACKGROUND_CONTEXT, type Context } from "@earendil-works/chord/context";
import { createSession, type EntryRecord } from "@earendil-works/pi-durable";
import { openSessionClient, openPostgresStorage, seatId, type RphDaemonHandle,
  type SessionClient, type RoomClient } from "rp-harness";
import { projectWitnesses } from "./spatial";
import { mapParallel } from "pi-multiplex";
import { budget, mindContract, mindReply, playerIntent, quotedSpeech, roster, agency, violation, withinIntent, type Participant, type PlayerInput } from "./agency";
import { materialize, type SeatRun } from "./material";
import { extractAndStripThoughtSpans, projectProse } from "../prose";
import { recordSeatPrompt } from "../zones";
import { publicWorld } from "../../guidance/world";
import type { StudioConfig } from "../../guidance/studio";
import type { EntryPoints } from "./store";
import type { Sql } from "postgres";
import { checkProtectedUnknowns } from "../../kernel/entities/locks";
import { branch, readCut, realityAt } from "../../kernel/cow/read";
import type { TurnHost, Deliberation } from "./index";
import { composeDraft } from "./draft";
import { beatSlice, problem, takeAt, type BranchRef, type Beat, type TurnRef, type Data, type StoredBeat } from "./store";

type Model = { provider: string; modelId: string };
type Assistant = Extract<NonNullable<EntryRecord["model"]>[number],{ role:"assistant" }>;
type Reply = { text:string } & Partial<Pick<Assistant,"usage" | "model" | "provider">>;
export interface RphTurnHost extends TurnHost, AsyncDisposable {
  retell: (ref: TurnRef, change: { operation: "swipe" | "revise" | "continue"; fromBeatIndex?: number;
    player_channels?:PlayerInput["channels"];takeId?:string;mode?:"play_carry"|"afresh";lockedReceipts?:readonly Data[];feedback?: readonly string[]; seed?: string; outcomes?: Data; preceding?: string }) => Promise<Beat[]>;
  impersonate: (actorId: string, mode: "spirit" | "free", intent: string) => Promise<string>;
}
export interface RphHostOptions extends BranchRef {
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
  offline?: TurnHost["play"];
  onRelease?: TurnHost["onRelease"];
  salience?: TurnHost["salience"];
  verifyLine?: TurnHost["verifyLine"];
  editor?: TurnHost["editor"];
  observe?: (plan: Deliberation, beat: Beat) => Promise<Pick<Beat,"placeId" | "entityIds" | "witnesses">>;
}
type Live = {
  run?: { taskId: number; inputs: number[] };
  runFailure?: { inputs: number[]; reason: string; detail?: string };
};

// Attach the observer before submission. A fast model may already be done
// when the request receipt arrives, and intermediate tool calls are not prose.
async function submit(client: SessionClient, text: string, requestId: string, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const initial = client.getSnapshot().view.entries.at(-1)?.id ?? 0;
  const answer = Promise.withResolvers<Reply>();
  let receipt: number | undefined, task: number | undefined;
  const observe = () => {
    if (receipt === undefined) return;
    const { view, status } = client.getSnapshot();
    if (status === "disconnected" || status === "failed") return answer.reject(problem("seat_disconnected",503));
    const live = view.docs["pi.live"] as Live | undefined;
    if (live?.runFailure?.inputs.includes(receipt))
      return answer.reject(Object.assign(new Error(live.runFailure.detail || live.runFailure.reason),
        {runFailureReason:live.runFailure.reason}));
    if (live?.run?.inputs.includes(receipt)) {
      task = live.run.taskId;
      return;
    }
    const entry = view.entries.findLast(e => e.id > initial && e.kind === "pi.assistant" &&
      (task === undefined || e.byTaskId === task));
    const message = entry?.model?.find(m => m.role === "assistant");
    if (!message || message.content.some(c => c.type === "toolCall")) return;
    if (message.stopReason === "error" || message.stopReason === "aborted")
      return answer.reject(new Error(message.errorMessage || message.stopReason));
    const { usage,model,provider } = message;
    answer.resolve({ text:message.content.map(c => c.type === "text" ? c.text : "").join(""),usage,model,provider });
  };
  const unsubscribe = client.subscribe(observe);
  const abort = () => answer.reject(signal?.reason);
  try {
    receipt = (await client.submit({ text,requestId,whenBusy:"reject",onAbort:"keep" })).id;
    signal?.throwIfAborted();
    signal?.addEventListener("abort",abort,{ once:true });
    observe();
    return await answer.promise;
  } finally {
    unsubscribe();
    signal?.removeEventListener("abort",abort);
    if (signal?.aborted && receipt !== undefined) await client.abort({ submissionId: receipt });
  }
}

export async function createRphTurnHost(sql: Sql, options: RphHostOptions) {
  const { daemon, worldId, branchId, context = BACKGROUND_CONTEXT } = options;
  const { rphSessionId: id } = await branch(sql,{ worldId,branchId });
  const summary = await daemon.catalog.getSession(id);
  if (!summary || summary.scope?.worldId !== worldId || summary.scope.branchId !== branchId)
    throw problem("seat_forbidden",403);
  const client = await openSessionClient(daemon.hostInstance,id,context,() => ({ worldId,branchId }));
  const close = new AsyncDisposableStack();
  close.defer(() => client.close());
  try {
    const author = "lead", narrator = "narrator", clerk = "clerk", keeper = "keeper", company = "company";
    const members = [author,narrator,clerk,keeper];
    const model = options.model ?? client.getSnapshot().view.docs["pi.agent"]?.model as Model | undefined;
    await client.ensureActor({id:narrator,role:narrator,name:narrator,standing:true,model});
    for (const id of [clerk,keeper]) {
      if (!client.getSnapshot().rooms.find(r => r.id === company)?.members.includes(id))
        await client.registerSeat({ id,name:id,kind:"external" });
    }
    if (!client.getSnapshot().rooms.some(r => r.id === company))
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
      const existing=client.getSnapshot().rooms.find(r=>r.id===channel);
      if (!existing) await client.createChannel({id:channel,archetype:"private",members:[author,seatId(actor)]});
      const target=await client.openRoom(channel);
      try {
        const room=target.getSnapshot().room;
        if (room.archetype!=="private" || room.members.length!==2 ||
          !room.members.includes(author) || !room.members.some(m=>m===actor || m===seatId(actor))) throw problem("seat_forbidden",403);
        await target.postMessage({actorId:author,to:actor,text,delivery:"passive"});
      } finally { await target.close(); }
    };
    const resolveSeat=async (actor:string,person?:Participant)=>{
      const role=person?.role ?? (actor===author ? "author" : actor);
      if (role==="understudy" && person?.mode==="off") violation();
      const external=options.external?.bound(actor,role) ?? false;
      const [binding]=await sql`select a.config,p.id,p.profile->>'modelId' model from rpe_v5.rpe_seat_model_override a
        left join rpe_v5.rpe_connection p on p.id=a.config->>'connectionId' where a.role=${role} limit 1`;
      const selected=binding?.id && !external ? {provider:binding.id,modelId:binding.config.modelId ?? binding.model}:model;
      if (binding?.config?.enabled===false) throw problem("seat_fault",502);
      return {actor,person,role,external,selected,binding,offline:!selected && !external};
    };
    const worldProse=async (clock?:number,opening=false)=>{
      clock??=(await realityAt(sql,await readCut(sql,{worldId,branchId})))?.clockEpochMs;
      const [world]=await sql`SELECT w.title,(SELECT o.prose_template FROM rpe_v5.rpe_world_opening o
        WHERE ${opening} AND o.world_id=w.world_id ORDER BY o.sort_order,o.opening_id LIMIT 1) AS prose
        FROM rpe_v5.rpe_world w WHERE w.world_id=${worldId} LIMIT 1`;
      if (!world || clock==null) throw problem("not_found",404);
      const prose=publicWorld(world.prose ?? "");
      return prose.trim() ? prose : [world.title,new Date(clock).toISOString()].join(" · ");
    };
    const speak=async (seat:Awaited<ReturnType<typeof resolveSeat>>,text:string,callId:string,plan?:SeatRun & {parts?:readonly Beat[]},
      placeId?:string,index=0,anchor?:number,entries=plan?.entries,allowance?:number,conversationId?:number,
      recovery?:{initialDone?:()=>void;canWrap:()=>boolean;allowPartialOnTurnLimit?:boolean})=>{
      const {actor,person,role,external,selected,binding,offline}=seat;
      const maxTurns=allowance ?? plan?.remaining?.();
      plan?.charge?.();
      const {prompt,trace,tools,activeCanonRevs,canon}=await materialize(sql,options,actor,role,text,external || offline,plan,person,placeId,index);
      const join=(segments:typeof prompt.systemBlocks)=>segments.map(b=>b.text).join("\n\n");
      const systemPrompt=join(prompt.systemBlocks.filter(b=>b.zone<2));
      const configure=(limit=maxTurns)=>client.ensureActor({id:actor,role,name:person?.canonicalName ?? actor,standing:true,
        model:external ? undefined : selected,systemPrompt,tools:limit===1 && tools.length ? []:tools,
        limits:limit ? {...binding?.config?.limits,maxTurns:limit}:binding?.config?.limits,
        ...(binding?.config?.thinkingLevel && {thinkingLevel:binding.config.thinkingLevel})});
      const standing=await configure();
      let reply:string,record:Data,toolPayloads:unknown[]=[],ratio=0,weightedTokens=prompt.totalEstimatedTokens;
      if (offline) {
        reply=await worldProse(plan?.endClock,plan?.turnSeq===1 && index===plan.parts?.length);
        record={transport:"offline",source:"estimated",costUsd:0};
      } else if (external) {
        const result=await options.external!.speak(host,actor,join(prompt.systemBlocks),plan,role);
        recovery?.initialDone?.();
        reply=result.text;
        record={...result.provenance,source:"estimated"};
      } else {
        const parent=conversationId ?? standing.conversationId;
        const conversation=anchor==null ? {conversationId:parent} : await client.fork({conversationId:parent,entryId:anchor});
        const child=await client.openChild(conversation.conversationId);
        try {
          const before=child.getSnapshot().view.entries.at(-1)?.id ?? 0;
          const sinceStart=()=>child.getSnapshot().view.entries.filter(e=>e.id>before);
          let result:Reply;
          const initial=await submit(child,join([...prompt.workingSetBlocks,...prompt.volatileBlocks]),callId,context.abortSignal)
            .then(reply=>({reply}),error=>({error}));
          let span=sinceStart();
          let messages=span.flatMap(e=>e.model ?? []);
          const assistant=messages.filter(m=>m.role==="assistant");
          for (let n=1;n<assistant.length;n++) plan?.charge?.();
          recovery?.initialDone?.();
          if ("reply" in initial) result=initial.reply;
          else {
            if (initial.error?.runFailureReason!=="turn_limit") throw initial.error;
            if (recovery ? recovery.canWrap() : (plan?.remaining?.() ?? 0)>=1) {
              plan?.charge?.();
              await configure(1);
              try {
                result=await submit(child,"Tool limit reached. Reply now in plain text with your final response using what you already know and recalled.",
                  callId+"/wrapup",context.abortSignal);
              } finally { await configure(); }
              span=sinceStart();
              messages=span.flatMap(e=>e.model ?? []);
            } else {
              if (!recovery?.allowPartialOnTurnLimit) throw initial.error;
              result={text:assistant.map(m=>m.content.map(c=>c.type==="text" ? c.text:"").join("")).join("\n").trim()};
            }
          }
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
        } finally { await child.close(); }
      }
      if (plan) {
        const cause=await trace(ratio);
        const snapshot=await recordSeatPrompt(context.telemetry,id,actor,prompt,ratio);
        const traceId=crypto.randomUUID();
        plan.callPayloads[traceId]=Object.fromEntries(prompt.breakdown.map(z=>["z"+z.zone,
          {blocks:prompt.blocks.filter(b=>b.zone===z.zone),...(z.zone===2 && {canon}),...(z.zone===3 && {toolPayloads})}]));
        plan.recordExternal?.({...snapshot,...record,callId:traceId,beatIndex:index,seatRole:role,weightedTokens,
          cacheHitRatio:ratio,cacheBreakCause:cause});
        if (person && reply.trim()) plan.consulted.add(person.entityId);
      }
      return reply;
    };
    const host: RphTurnHost = {
      author,narrator,clerk,keeper,company,context,session,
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
        revision = Math.max(revision,room.getSnapshot().room.revision);
        if (!await room.updatePart({ actorId: author, part: "released", revision,
          text: JSON.stringify({ artifactId: artifact.id, part: part.partName, revision: artifact.revision }) }))
          throw problem("head_seq_conflict",409);
        revision++;
        for (const actorId of part.membraneAcl.knownSeatIds) {
          const actor="character:"+actorId;
          if (!client.getSnapshot().actors.some(a=>a.id===actor)) {
            const [seat]=await roster(sql,options,[],[actorId]);
            if (!seat) continue;
            await client.ensureActor({id:actor,role:seat.role,name:seat.canonicalName,standing:true,model});
          }
          const view=projectProse(part.prose,part.speakerSpans,actorId);
          if (view.proseLiteral) await deliver(actorId,JSON.stringify({...view,partName:part.partName,
            sceneFocalizerActorId:part.sceneFocalizerActorId,playedBy:part.playedBy}));
        }
        const view=projectProse(part.prose,part.speakerSpans);
        await options.onRelease?.({...part,prose:view.proseLiteral,speakerSpans:view.speakerSpans},artifact);
      },
      async *play(plan) {
        const line=plan.workflow==="line";
        const inputCount=plan.parts.length,offset=plan.recovery?.nextBeat ?? 0;
        const writer=!model && options.external?.bound(author,"author") && !options.external.bound(narrator,"narrator") ? author:narrator;
        if (!model && options.offline) {
          const seat=line ? await resolveSeat("character:"+plan.lineActorId,plan.active[0]) : await resolveSeat(writer);
          if (seat.offline) {
            // composeDraft still finalizes, checks and releases each generated beat.
            yield* await options.offline(plan);
            return;
          }
        }
        const scenes=plan.places.length ? [...new Set(plan.places)] : [undefined];
        const pieces=scenes.flatMap(placeId=>(plan.outline?.length ? plan.outline : [undefined]).map(outline=>({placeId,outline})));
        const remaining=line ? 0:Math.max(0,pieces.length-offset);
        if (remaining+plan.active.length>plan.remaining()) throw problem("conflicts_unresolved",409);
        const perSeat=Math.floor((plan.remaining()-remaining)/Math.max(1,plan.active.length));
        // A seat still resolving its binding has not charged its first call yet.
        let pendingFirst=plan.active.length;
        let inFlightExtra=plan.active.length*Math.max(0,perSeat-1);
        const initialDone=()=>{ inFlightExtra-=Math.max(0,perSeat-1); };
        const bids=await mapParallel(plan.active,async person=>{
          const actor="character:"+person.entityId;
          const castSeat=await resolveSeat(actor,person);
          pendingFirst--;
          if (castSeat.offline && !line) { initialDone(); return; }
          const own=plan.players.find(p=>p.seatId===person.entityId);
          const perceptions=plan.parts.flatMap(b=>(b.witnesses ?? []).filter(w=>w.actorId===person.entityId)
            .map(w=>({clarity:w.clarity,text:extractAndStripThoughtSpans(w.perceivedText).publicProse})));
          const mind=person.human && person.mode==="mind";
          const reply=await speak(castSeat,JSON.stringify({perceptions,line:line ? plan.inputFor("Principal Character").story:undefined,
            mode:person.human ? person.mode:undefined,
            outputSchema:mind ? mindContract:undefined,thought:own?.channels.thought,
            intent:own && {speech:own.channels.speech,action:own.channels.action}}),
            plan.takeId+"/cast/"+person.entityId,plan,person.placeId,inputCount+offset,undefined,plan.entries,perSeat,undefined,{
              initialDone,allowPartialOnTurnLimit:!line && !mind,
              canWrap:()=>plan.remaining()-remaining-inFlightExtra-pendingFirst>=1,
            });
          if (mind) { mindReply(reply); return; }
          if (!line && !reply.trim()) return;
          if (person.human && person.mode==="spirit")
            withinIntent(playerIntent(own),reply);
          return {actor,placeId:person.placeId,reply};
        },{maxConcurrency:Math.max(1,budget[plan.workflow][0]),signal:context.abortSignal});
        if (line) {
          const bid=bids[0] ?? violation();
          yield {authorSeatId:bid.actor,partName:"0",prose:bid.reply,placeId:bid.placeId,mode:"asked" as const};
          return;
        }
        for (let i=offset;i<pieces.length;i++) {
          const {placeId,outline}=pieces[i],players=plan.players.filter(p=>p.placeId===placeId);
          const focalizer=plan.focalizer ?? (players.length===1 ? players[0].seatId : undefined);
          const input=plan.inputFor(writer===narrator ? "Narrator":"Author");
          const body=players.length ? {players:players.map(({seatId,channels})=>({seatId,speech:channels.speech,
            action:channels.action,proseGuidance:channels.proseGuidance,...(writer===narrator && seatId===focalizer && {thought:channels.thought})}))} :
            {...input,directive:plan.inputFor("Author").directive};
          const laterPieces=pieces.length-i-1;
          const writerAllowance=plan.remaining()-laterPieces;
          const prose=await speak(await resolveSeat(writer),JSON.stringify({...body,focalizer,outline,
            bids:bids.filter(b=>b && b.placeId===placeId),prefix:i===0 ? plan.prefix:undefined,outcomes:plan.outcomes}),
            plan.takeId+"/"+writer+"/"+i,plan,placeId,inputCount+i,undefined,plan.entries,
            writerAllowance>=2 ? writerAllowance-1:writerAllowance,undefined,{canWrap:()=>plan.remaining()-laterPieces>=1});
          const beat:Beat={authorSeatId:writer,partName:String(i),prose,placeId,sceneFocalizerActorId:focalizer,
            entryPoints:{...plan.entries},mode:plan.cast.some(p=>p.placeId===placeId && !plan.consulted.has(p.entityId))?"told":"asked"};
          yield {...beat,...await options.observe?.(plan,beat)};
        }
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
        let remaining=budget[prior.workflow_kind][1] as number;
        const plan:SeatRun={...ref,takeId:change.takeId ?? prior.take_id,stateSeq,cast,historical:true,
          charge(){ if (--remaining<0) throw problem("conflicts_unresolved",409); },remaining:()=>remaining,
          realityId:prior.provenance.realityId,endClock:fresh ? prior.provenance.startClock:prior.provenance.endClock,
          alerts:new Map(),entries,consulted:new Set(),callPayloads:trace.callPayloads,recordExternal(call){trace.calls.push(call);}};
        const originalActors=new Set(Object.entries(points).filter(([index])=>Number(index)>=from).flatMap(([,p])=>Object.keys(p)));
        for (const call of prior.provenance.calls ?? []) if (typeof call.seatId==="string" && Number(call.beatIndex)>=from)
          originalActors.add(call.seatId);
        const writer=lineActor ? await resolveSeat("character:"+lineActor.entityId,lineActor) : await resolveSeat(narrator);
        const limit=budget[prior.workflow_kind];
        const generated=suffix.filter(r=>continuing || !playerId(r.part_name)).length;
        if (generated>remaining) throw problem("conflicts_unresolved",409);
        const revisiting=!line && (change.operation==="revise" || fresh) ?
          cast.filter(p=>!p.human && originalActors.has("character:"+p.entityId)).slice(0,Math.min(limit[0],remaining-generated)):[];
        const bids=await mapParallel(revisiting,async p=>{
          const actor="character:"+p.entityId,{entryId,conversationId}=anchorFor(actor);
          if (!entryId) return;
          const seat=await resolveSeat(actor,p);
          if (seat.offline) return;
          const perceptions=await sql`SELECT i.clarity,i.perceived_text FROM rpe_v5.rpe_cast_sensory_inbox i
            WHERE i.world_id=${worldId} AND i.branch_id=${prior.branch_id} AND i.actor_id=${p.entityId}
              AND i.literary_turn_seq=${ref.turnSeq} AND i.beat_index<${from}
            ORDER BY i.beat_index,i.sensory_id LIMIT 32`;
          const reply=await speak(seat,JSON.stringify({perceptions:perceptions.map(w=>w.clarity==="clear" ?
            extractAndStripThoughtSpans(w.perceived_text).publicProse:"…")}),request+"/"+actor,plan,p.placeId,from,
            entryId,entries,Math.floor((limit[1]-generated)/Math.max(1,revisiting.length)),conversationId);
          return {actor,reply,placeId:p.placeId};
        },{maxConcurrency:Math.max(1,limit[0]),signal:context.abortSignal});
        const consulted=new Set(plan.consulted);
        if (change.mode==="play_carry") {
          for (const actor of originalActors) if (actor.startsWith("character:")) consulted.add(actor.slice(10));
        }
        for (const p of players) if (playerIntent(p).trim() && cast.some(a=>a.entityId===p.seatId && a.mode==="spirit"))
          consulted.add(p.seatId);
        const beats:Beat[]=[];
        const anchor=anchorFor(writer.actor);
        let callsLeft=generated;
        for (const row of suffix) {
          const placeId=row.place_id ?? undefined,submitted=!continuing && playerId(row.part_name);
          const partName=continuing ? "joined-"+(row.beat_index+1) : row.part_name;
          const part={partName,placeId,sceneFocalizerActorId:row.scene_focalizer_actor_id ?? undefined};
          if (submitted) {
            beats.push({...part,authorSeatId:author,playerSeatId:submitted,prose:row.prose_literal,
              speakerSpans:row.speaker_spans,entryPoints:{...entries}});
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
          const firstBeat=callsLeft===generated;
          const prose=await speak(writer,JSON.stringify(body),request+"/"+row.beat_index,plan,
            placeId,row.beat_index+Number(continuing),firstBeat ? anchor.entryId : undefined,
            entries,remaining-(--callsLeft),firstBeat ? anchor.conversationId : entries[writer.actor]?.conversationId);
          if (lineActor) consulted.add(lineActor.entityId);
          beats.push({...part,prose,authorSeatId:writer.actor,entryPoints:{...entries}});
        }
        const draft=await composeDraft(host,"reply-"+request,beats,{workflow:prior.workflow_kind,completed:[],cast,
          lineSeat:line ? writer.actor : undefined,verifyLine:host.verifyLine,validSeatIds:new Set(cast.map(p=>p.entityId)),
          async finalize(beat,_,source) {
            if (source.playerSeatId && source.prose!==beat.prose) violation();
            if (lineActor && !beat.speakerSpans?.length)
              beat.speakerSpans=[{speakerEntityId:lineActor.entityId,start:0,end:beat.prose.length}];
            agency(beat,cast,players,consulted,source.playerSeatId ? source : undefined);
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
        const prose=seat.offline ? intent : await speak(seat,JSON.stringify({mode,intent}),crypto.randomUUID(),undefined,person.placeId);
        if (mode==="spirit") withinIntent(intent,prose);
        if (await claim(prose)!=="clear") throw problem("protected_unknown_locked",409);
        return prose;
      },
      verifyLine:options.verifyLine ?? (async prose=>(await claim(prose))==="clear"),
      async ruling(query,plan) {
        const seat=await resolveSeat("gm");
        if (seat.offline && await claim(query)!=="clear") throw problem("protected_unknown_locked",409);
        const answer=seat.offline ? await worldProse(plan?.endClock) : await speak(seat,query,crypto.randomUUID(),plan);
        if (await claim(answer)!=="clear") throw problem("protected_unknown_locked",409);
        return {answer};
      },
      async skip(plan) {return {fromClockMs:plan.startClock,toClockMs:plan.endClock};},
      salience:options.salience ?? {async wake(receipt) {
        const [person]=await roster(sql,options,[],[receipt.actorId]);
        if (!person || person.human && person.mode==="off") return;
        await client.ensureActor({id:"character:"+person.entityId,role:person.role,name:person.canonicalName,standing:true,model});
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
