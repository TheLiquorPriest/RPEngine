// API §§1.4, 3 and CORE §§3.3, 5.2, 6.2. Pi owns the session, release fence and recovery journal.
// Keep the branch actor's scene reads separate from the resident daemon handle.
import { arr, bool, int, num, obj, oneOf, opt, str, type Static } from "@earendil-works/pi-schema";
import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/chord/context";
import { createPostgresPool, openSessionClient, type RphDaemonHandle } from "rp-harness";
import { fiveChannelInputSchema, newestInputModeSchema, pacingPolicySchema, swipeModeSchema, turnWorkflowKindSchema } from "../../kernel/types";
import { executeBlueprintGuestOp } from "../../blueprints";
import { projectScene, whisper } from "./scene";
import { liveSeats } from "../acp/live";
import { pov } from "./blueprint";
import { getEntityHead } from "../../kernel/entities";
import { lineage } from "../../minds/tiers/access";
import { allowed, viewer } from "../../wiki/search/scope";
import { scope } from "./template";
import { KernelSupervisor, defineAsyncOp } from "../../supervisor";
import { parseFiveChannelInput, sanitizeProseAndExtractSpeakers } from "../../pipeline/prose";
import { createRphTurnHost, recoverPhaseA1Turn, type Beat, type RphTurnHost, type Witness } from "../../pipeline/phase-a";
import { beatSlice, lockBranch, storedBeats, takeAt, visibleTurn } from "../../pipeline/phase-a/store";
import { runPhaseB1Settlement } from "../../pipeline/phase-b1";
import { runPhaseB2Consolidation } from "../../pipeline/phase-b2";
import { compareTakes, deleteTurnFromSeq, dispatchTurnSituation, pruneUnstarredTakes, readChronicleWindow,
  readTurnForensics, runUnplayedCatchup, selectTake, settleStages, starTake, type SituationAction } from "../../pipeline/situations";
import { envelope } from "../routes/world-cast-wiki";
import { ApiFault, branch, conflict, denied, head, id, invalid, key, label, missing, one, page, ref, route, seq, wire,
  type Context, type Route } from "./wire";

const chronicle=branch+"/chronicle",turns=branch+"/turns",turn=turns+"/:turnSeq",takes=turn+"/takes";
const revision={ expectedHeadSeq:opt(seq) };
const send=obj({ rawInput:opt(str()),channels:opt(fiveChannelInputSchema),expectedHeadSeq:seq,
  oocMode:opt(oneOf(["turn_direction","pure_ruling"])),newestInputMode:opt(newestInputModeSchema),
  workflowOverride:opt(turnWorkflowKindSchema),pacingPolicy:opt(pacingPolicySchema),prefillPrefix:opt(str()),
  attachmentMediaHashes:opt(arr(str({ pattern:"^[a-f0-9]{64}$" }))),advanceMs:opt(num({minimum:0})),
  outline:opt(arr(label)),lineActorId:opt(id) });
const windowAsk=obj({ realityId:opt(id),cursor:page.cursor,beforeTurnSeq:opt(seq),afterTurnSeq:opt(seq),limit:opt(int({minimum:1,maximum:100})) });
const recover=obj({ artifactId:id,action:oneOf(["retry_beat","continue_from_here","switch_model_retry","auto_mend",
  "fallback_connection_retry","retry_seat","swap_seat_connection"]),autoMendOnFault:opt(bool()),seatId:opt(str({minLength:1,maxLength:512,pattern:"^[a-zA-Z0-9_@.:-]+$|^actor%(?:[a-zA-Z0-9_.-]|%[0-9A-F]{2})+$"})),
  replacementConnectionId:opt(id),modelId:opt(str()) });
const target=(c:Context)=>({ ...ref(c),turnSeq:Number(c.params.turnSeq) });
const expected=async (c:Context,q:{expectedHeadSeq?:number})=>q.expectedHeadSeq ?? (await head(c,{})).n;
async function window(c:Context,q:Static<typeof windowAsk>,includeScene=true) {
  if (q.cursor != null && (q.beforeTurnSeq!=null || q.afterTurnSeq!=null || !/^[1-9]\d*$/.test(q.cursor) ||
    !Number.isSafeInteger(Number(q.cursor)))) invalid();
  const open=c.viewer.veilPolicy==="open",h=await head(c,q);
  if (!["live","rehearsal"].includes(h.cut.disposition)) missing();
  const data=await readChronicleWindow(c.sql,{ ...ref(c),...q,beforeTurnSeq:q.cursor ? Number(q.cursor) : q.beforeTurnSeq,
    veilOpen:open,viewerSeatId:c.viewer.seatId });
  // Use the B2 full-text audience for placed speech (CORE §8.1). Resolve sparse
  // prefixes on this page. A localized take can retain an ancestor's receipt.
  const placed=open ? [] : data.items.filter(t=>t.beats.some(b=>b.placeId && b.realityId===h.r));
  const readable=new Set<string>();
  if (placed.length) {
    const {sql,w}=c,v=viewer(scope(c,h));
    const beats=storedBeats(sql,{worldId:w,branchId:sql`t.branch_id`},sql`t.turn_seq`,sql`t.active_take_id`);
    const rows=await sql`with ${lineage(sql,{...ref(c),asOfStateSeq:data.headSeq})}, chosen as (
        select distinct on (c.turn_seq) c.branch_id,c.turn_seq,c.active_take_id
        from lineage l join rpe_v5.rpe_chronicle_turn c on ${visibleTurn(sql)}
        where c.turn_seq=any(${placed.map(t=>t.turnSeq)}::bigint[]) order by c.turn_seq,l.hop desc)
      select t.turn_seq,t.active_take_id,b.beat_index from chosen t cross join lateral (${beats}) b
      where b.reality_id=${h.r} and b.place_id is not null and (b.part_name<>'player-speech' or exists (
        select 1 from lineage l join rpe_v5.rpe_search_chunk s on s.branch_id=l.bid and s.state_seq<=l.cap
        where s.world_id=${w} and s.reality_id=b.reality_id and s.literary_turn_seq=t.turn_seq
          and ((s.source_kind='beat' and s.branch_id=t.branch_id and s.source_id=b.take_id||':'||b.beat_index)
            or (s.source_kind='receipt' and s.chunk_id=b.receipt_ids[1]))
          and ${allowed(sql,sql`s.membrane_acl`,v)}))
      limit ${placed.reduce((n,t)=>n+t.beats.length,0)}`;
    for (const row of rows) readable.add(`${row.turn_seq}:${row.active_take_id}:${row.beat_index}`);
  }
  const items=data.items.map(({ workflow,rulingAnswer,...item })=>({
    ...item,beats:item.beats.filter(b=>b.realityId===h.r && (open || !b.placeId ||
      readable.has(`${item.turnSeq}:${item.activeTakeId}:${b.beatIndex}`))),workflowKind:workflow,...open && { rulingAnswer } }));
  const page={...data,viewerSeatId:c.viewer.seatId,items,nextCursor:data.nextCursor};
  if (!includeScene) return page;
  const latest=q.afterTurnSeq==null ? items[0] : items.at(-1);
  const projection=await projectScene(c,h,latest,!!running.get(c.owner!.daemon)?.has(c.b));
  const result={...page,...projection,...open && c.viewer.principalKind==="owner" && {rphSessionId:h.cut.rphSessionId}};
  // Preserve the turn cursor and avoid repeatedly serializing a long scene.
  const {scene}=result;
  const bytes=(v:unknown)=>Buffer.byteLength(JSON.stringify(v));
  let excess=bytes(result)-256*1024;
  if (excess>0 && scene.draft) {
    excess-=bytes(scene.draft);
    scene.draft=undefined;
  }
  for (const rows of [scene.lines,scene.objections,result.gmEdits,scene.company,scene.onStage]) {
    while (excess>0 && rows.length) excess-=bytes(rows.pop());
  }
  return result;
}

function filteredSpeech(clarity:Exclude<Witness["clarity"],"clear">,speaker?:string) {
  if (clarity==="visual_only") return `${speaker || "Someone"} speaks out of earshot.`;
  if (speaker) return `${speaker} speaks, but the words are ${clarity}.`;
  return clarity==="indistinct" ? "Indistinct speech carries from nearby." : "Muffled speech carries from nearby.";
}

// Read only the actor's current scene. This operation also authenticates attachment bindings before a draft starts.
export const turnScene=defineAsyncOp({
  name:"api.turnScene",plane:"worker-actor",moduleUrl:import.meta.url,
  inputSchema:obj({ db:str(),worldId:id,branchId:str(),seatId:opt(id),open:bool(),input:send }),
  timeoutMs:30000,memoryBudgetMiB:128,maxInputBytes:262144,
  async fn(ctx,{db,worldId:w,branchId:b,seatId,open,input}) {
    await using sql=createPostgresPool(db,{max:1});
    const scope={worldId:w,branchId:b};
    const current=await sql.begin(tx=>lockBranch(tx,scope,input.expectedHeadSeq));
    const actor=seatId && await getEntityHead(sql,{ ...scope,entityId:seatId,realityId:current.realityId });
    const placeId=actor && actor.placeId || undefined;
    const cast=actor ? [{ entityId:actor.entityId,canonicalName:actor.canonicalName,
      humanHandle:actor.humanHandle,speakerColor:actor.speakerColor }] : [];
    const hashes=[...new Set(input.attachmentMediaHashes ?? [])];
    if (hashes.length) {
      const { listMediaBindingsForSeat }=await import("../../kernel/media");
      for (let offset=0;offset<hashes.length;offset+=32) {
        const batch=hashes.slice(offset,offset+32);
        const found=await Promise.all(batch.map(mediaSha256=>{
          const ask={ ...scope,mediaSha256,viewerSeatId:seatId,veilState:open ? "open" as const : "down" as const,limit:1 };
          return listMediaBindingsForSeat(sql,ask);
        }));
        if (found.some((rows,i)=>rows[0]?.mediaSha256!==batch[i])) missing();
      }
    }
    const clean=(text:string)=>sanitizeProseAndExtractSpeakers(text,cast).proseLiteral;
    const rawInput=input.rawInput && clean(input.rawInput);
    const channels=input.channels && Object.fromEntries(Object.entries(input.channels).map(([k,v])=>[k,clean(v)]));
    const parsed=parseFiveChannelInput(rawInput,channels,input.oocMode,input.newestInputMode ??
      (current.storySource==="replies" ? "directive" : "normal"));
    if (!rawInput?.trim() && !Object.values(parsed.channels).some(v=>v.trim()) && !hashes.length) invalid();
    const parts:Beat[]=[];
    if (parsed.diegeticText && input.workflowOverride!=="line") {
      await using worker=new KernelSupervisor();
      const heard=placeId && seatId ? await envelope({ sql,w,b,params:{placeId},signal:ctx.signal,connectionUrl:db,
        supervisor:worker,runSync:worker.runSync.bind(worker),viewer:{
          principalKind:"owner",authenticated:true,veilPolicy:"open",allowedPostures:["play"] } },{focusActorId:seatId}) : undefined;
      for (const name of ["action","speech"] as const) {
        const text=parsed.channels[name];
        if (!text?.trim()) continue;
        const prose=name==="speech" && seatId && actor ? '<span speaker="'+seatId+'">'+text+"</span>" : text;
        const witnesses:Witness[]=[];
        let literal:string|undefined;
        for (const {actorId,sensoryClarity:clarity,visible} of heard?.zones ?? []) {
          if (!actorId) continue;
          if (name==="action") {
            if (visible) witnesses.push({actorId,perceivedText:text,clarity:"visual_only"});
            continue;
          }
          if (!clarity || clarity==="inaudible") continue;
          if (clarity==="clear") {
            witnesses.push({actorId,perceivedText:text,clarity});
            continue;
          }
          let perceivedText=filteredSpeech(clarity,visible ? cast[0]?.canonicalName : undefined);
          // B2 grants visible actions by exact equality. A spoken line matching
          // the visual cue, including any draft prefix, must never grant access.
          if (clarity==="visual_only") {
            literal??=clean((!parts.length && input.prefillPrefix ? clean(input.prefillPrefix) : "")+prose);
            if (perceivedText===literal) perceivedText="Someone is speaking beyond earshot.";
          }
          witnesses.push({actorId,clarity,perceivedText});
        }
        parts.push({ partName:"player-"+name,authorSeatId:"lead",prose,placeId,witnesses,entityIds:seatId ? [seatId] : [] });
      }
    }
    return { rawInput,channels,cast,parts,placeId,clock:current.clock,lastTurnSeq:current.lastTurnSeq };
  },
});

// API §11.8. Select only the saved identity. The daemon resolves credentials
// at call time, and ACP connections remain exclusive to explicitly bound seats.
export async function defaultSavedModel(sql:Context["sql"]) {
  type Choice={id:string;model:string};
  const [bound]=await sql<Choice[]>`select p.id,coalesce(a.config->>'modelId',p.profile->>'modelId') as model
    from rpe_v5.rpe_seat_model_override a join rpe_v5.rpe_connection p on p.id=a.config->>'connectionId'
    where p.profile->>'kind'<>'antigravity_acp' and a.config->>'enabled' is distinct from 'false'
      and coalesce(a.config->>'modelId',p.profile->>'modelId') is not null
    order by case a.role when 'narrator' then 1 when 'author' then 2 when 'gm' then 3 else 4 end,a.role limit 1`;
  const row=bound ?? (await sql<Choice[]>`select id,profile->>'modelId' as model from rpe_v5.rpe_connection
    where profile->>'kind'<>'antigravity_acp' and profile->>'modelId' is not null order by id limit 1`)[0];
  if (row) return {provider:row.id,modelId:row.model};
}

const running=new WeakMap<RphDaemonHandle,Set<string>>();
async function withHost<T>(c:Context,fn:(host:RphTurnHost)=>Promise<T>,retry?:Static<typeof recover>) {
  const { daemon,providers }=c.owner!;
  const active=running.get(daemon) ?? new Set<string>();
  if (active.has(c.b)) conflict();
  running.set(daemon,active);
  active.add(c.b);
  try {
    const external=await liveSeats(c,retry);
    const swap=retry?.action==="swap_seat_connection" && retry.seatId && external.bound(retry.seatId);
    const model=retry && !swap ? providers.retryModel(retry) : providers.model ?? await defaultSavedModel(c.sql);
    await using host=await createRphTurnHost(c.sql,{ ...ref(c),daemon,model,external,
      context:withAbortSignal(c.signal,BACKGROUND_CONTEXT) });
    if (host.salience && providers.transport) host.salience.transport=providers.transport;
    host.blueprintExecutor={execute:(call,opts)=>c.supervisor.dispatch(executeBlueprintGuestOp,call,{...opts,signal:c.signal})};
    host.guidanceRoot=providers.workspace;
    c.session=host.multiplex.id;
    return await fn(host);
  } finally { active.delete(c.b); }
}
async function result(c:Context,turnSeq:number,settlement:unknown,start?:number) {
  const {sql}=c;
  const view=await window(c,{ beforeTurnSeq:turnSeq+1,limit:1 },false);
  const item=one(view.items);
  if (item.turnSeq!==turnSeq) missing();
  const [first]=await sql`select receipt_ids[1] as id from (${beatSlice(sql,ref(c),turnSeq,item.activeTakeId)}) b
    order by beat_index limit 1`;
  const take=await takeAt(sql,{ ...ref(c),turnSeq });
  const worldClockMs=take.provenance.endClock;
  return { ...item,headSeq:view.headSeq,takeId:item.activeTakeId,receiptId:first?.id,worldClockMs,
    clockAdvanceMs:worldClockMs-(start ?? take.provenance.startClock),settlement:(settlement as {status:string}).status };
}
async function play(c:Context,host:RphTurnHost,action:SituationAction,start?:number) {
  const output=await dispatchTurnSituation(c.sql,host,action,c.owner!.providers.consolidation(c));
  if (output && typeof output==="object" && "settlement" in output) {
    return await result(c,output.turnSeq,await output.settlement,start);
  }
  return output;
}
// Keep the input parts in Pi's interruption checkpoint alongside the submitted
// channels. Recovery counts only completed narrator parts towards the outline.
function includeInput(host:RphTurnHost,parts:readonly Beat[]) {
  const generate=host.play;
  host.play=async function* (plan) {
    const skip=plan.recovery?.nextBeat ?? 0;
    for (const part of parts.slice(skip)) yield part;
    const recovery=plan.recovery && { ...plan.recovery,nextBeat:Math.max(0,skip-parts.length) };
    for await (const part of await generate({ ...plan,recovery })) yield part;
  };
}
async function submit(c:Context,q:Static<typeof send>) {
  if (c.viewer.principalKind==="seat_player" && (q.lineActorId || q.workflowOverride || q.prefillPrefix || q.outline || q.advanceMs!=null)) denied();
  const seatId=c.viewer.seatId ?? await pov(c,(await head(c,{})).cut);
  const at=(expectedHeadSeq:number)=>c.supervisor.dispatch(turnScene,{ ...ref(c),db:c.connectionUrl,input:{...q,expectedHeadSeq},
    seatId,open:c.viewer.veilPolicy==="open" },{ actorKey:c.b,signal:c.signal });
  const scene=await at(q.expectedHeadSeq);
  return await withHost(c,async host=>{
    // The barrier can move a speaker or a witness. Checkpoint only the post-settlement parts.
    host.refreshScene=async seq=>{
      const next=await at(seq);
      scene.parts.splice(0,scene.parts.length,...next.parts);
      return {placeIds:next.placeId ? [next.placeId] : []};
    };
    includeInput(host,scene.parts);
    const input={ ...ref(c),...q,playerParts:scene.parts,rawInput:scene.rawInput,channels:scene.channels,cast:scene.cast,advanceMs:q.advanceMs ?? 1000,
      actorIds:seatId ? [seatId] : [],placeIds:scene.placeId ? [scene.placeId] : [] };
    return await play(c,host,q.prefillPrefix ? { situation:"prefill",input:{ ...input,prefillPrefix:q.prefillPrefix } } :
      { situation:"new",input },scene.clock);
  });
}
async function control(c:Context,command:string,q:{ text?:string;requestId?:string;submissionId?:number;whenBusy?:"steer"|"followUp" }) {
  const h=await c.sql.begin(tx=>lockBranch(tx,ref(c)));
  const active=running.get(c.owner!.daemon)?.has(c.b);
  if (target(c).turnSeq!==h.lastTurnSeq+(active ? 1 : 0)) conflict();
  const client=await openSessionClient(c.owner!.daemon.hostInstance,h.sessionId,BACKGROUND_CONTEXT,()=>ref(c));
  try {
    const actor=client.getSnapshot().actors.find(a=>a.id==="narrator");
    if (!actor) missing();
    const child=await client.openChild(actor.conversationId);
    try {
      if (command==="steer") return await child.submit({ text:q.text!,requestId:q.requestId ?? key(),whenBusy:q.whenBusy ?? "steer",onAbort:"keep" });
      if (command==="resume") return await child.continueRun({ requestId:q.requestId ?? key() });
      return { [command==="pause" ? "paused" : "aborted"]:await child.abort({ submissionId:q.submissionId }) };
    } finally { await child.close(); }
  } finally { await client.close(); }
}

export const history:Route[]=[
  route("POST",branch+"/whispers","play",obj({recipientSeatId:id,body:str({minLength:1,maxLength:4096,pattern:"\\S"})}),whisper,"main"),
  route("GET",chronicle,"play",windowAsk,window),
  route("POST",turns+"/send","play",send,submit,"main"),
  route("POST",turn+"/swipe","owner",obj({ ...revision,mode:swipeModeSchema,feedback:opt(str()) }),async (c,q)=>
    await withHost(c,async host=>await play(c,host,{ situation:"swipe",input:{ ...target(c),...q,expectedHeadSeq:await expected(c,q),
      play:async plan=>({ beats:[await host.retell(target(c),{ operation:"swipe",feedback:plan.feedback,seed:plan.seed,
        outcomes:plan.outcomes })],outcomes:plan.outcomes }) } })),"main"),
  route("POST",turn+"/revise","owner",obj({ ...revision,fromBeatIndex:opt(seq),instructions:opt(str()),editedProse:opt(str()),previewOnly:opt(bool()) }),
    async (c,q)=>await withHost(c,async host=>await play(c,host,{ situation:"revise",input:{ ...target(c),...q,
      expectedHeadSeq:await expected(c,q),write:async (instructions,fromBeatIndex)=>
        [await host.retell(target(c),{ operation:"revise",feedback:[instructions],fromBeatIndex })] } })),"main"),
  route("PATCH",turn+"/edit","owner",obj({ ...revision,fromBeatIndex:opt(seq),editedProse:str({minLength:1}) }),async (c,q)=>
    await withHost(c,async host=>await play(c,host,{ situation:"edited",input:{ ...target(c),...q,expectedHeadSeq:await expected(c,q) } })),"main"),
  route("POST",turn+"/continue","owner",obj({ ...revision,advanceMs:opt(num({minimum:0})) }),async (c,q)=>
    await withHost(c,async host=>await play(c,host,{ situation:"continue",input:{ ...target(c),...q,expectedHeadSeq:await expected(c,q) },
      narrate:async preceding=>await host.retell(target(c),{ operation:"continue",preceding }) })),"main"),
  route("POST",turn+"/impersonate","owner",obj({ actorId:id,intent:label }),async (c,q)=>
    await withHost(c,async host=>{
      if ((await window(c,{ limit:1 },false)).asOfTurnSeq!==target(c).turnSeq) conflict();
      return await play(c,host,{ situation:"impersonate",input:{ ...ref(c),...q },
        understudy:async (mode,intent)=>await host.impersonate(q.actorId,mode,intent) });
    }),"main"),
  route("POST",turn+"/steer","owner",obj({ text:label,whenBusy:opt(oneOf(["steer","followUp"])),requestId:opt(id) }),
    (c,q)=>control(c,"steer",q),"main"),
  ...["pause","resume","abort"].map(cmd=>route("POST",turn+"/"+cmd,"owner",obj({ requestId:opt(id),submissionId:opt(seq) }),
    (c,q)=>control(c,cmd,q),"main")),
  route("POST",turn+"/recover","owner",recover,async (c,q)=>await withHost(c,async host=>{
    const saved=await host.rph!.client.readArtifact({ id:"interruption-"+q.artifactId });
    const journal=saved?.text && JSON.parse(saved.text);
    if (journal?.worldId!==c.w || journal.branchId!==c.b || journal.turnSeq!==target(c).turnSeq) missing();
    if (journal.checkpoint) {
      const {input}=JSON.parse(journal.checkpoint);
      if (input.worldId!==c.w || input.branchId!==c.b) denied();
      if (input.playerParts) includeInput(host,input.playerParts);
    }
    const output=await recoverPhaseA1Turn(c.sql,host,q);
    return await result(c,output.turnSeq,await settleStages(c.sql,host,c.owner!.providers.consolidation(c)));
  },q),"main"),
  route("POST",turn+"/run-pending-updates","owner",obj({}),async c=>{
    const input=target(c),b1=await runPhaseB1Settlement(c.sql,input);
    if (b1.status==="faulted") return b1;
    return await runPhaseB2Consolidation(c.sql,input,c.owner!.providers.consolidation(c));
  },"main"),
  route("POST",chronicle+"/unplayed-catchup","owner",obj({ fromTurnSeq:opt(seq),toTurnSeq:opt(seq),...revision }),async (c,q)=>{
    const h=await c.sql.begin(tx=>lockBranch(tx,ref(c),q.expectedHeadSeq));
    const first=q.fromTurnSeq ?? 1,last=q.toTurnSeq ?? h.lastTurnSeq;
    if (!first || last>h.lastTurnSeq) invalid();
    const count=await runUnplayedCatchup(c.sql,{ ...ref(c),turnSeq:first,toTurnSeq:last },async beat=>({
      summary:beat.prose_literal,entities:[...new Set(beat.speaker_spans.map(s=>s.speakerEntityId))],
      witnesses:beat.speaker_spans.map(s=>({ actorId:s.speakerEntityId,clarity:"clear",perceivedText:beat.prose_literal.slice(s.start,s.end) })),
    }));
    return { recorded:count };
  }),
  route("GET",turn+"/forensics","owner",obj({ limit:page.limit,beforeReceiptId:opt(id) }),async (c,q)=>{
    const {sql,w,b}=c,t=target(c),report=await readTurnForensics(sql,{ ...t,...q });
    const takes=await sql`select take_id,starred,swipe_mode,created_at from rpe_v5.rpe_chronicle_take
      where world_id=${w} and branch_id=${b} and turn_seq=${t.turnSeq} order by created_at,take_id limit ${q.limit ?? 100}`;
    return { ...report,takes:takes.map(wire) };
  }),
  route("GET",takes+"/compare","owner",obj({ left:id,right:id }),async (c,q)=>await compareTakes(c.sql,{ ...target(c),...q })),
  route("POST",takes+"/:takeId/select","simulate",obj(revision),async (c,q)=>
    await selectTake(c.sql,{ ...target(c),expectedHeadSeq:await expected(c,q),takeId:c.params.takeId })),
  route("POST",takes+"/:takeId/star","simulate",obj({ starred:bool() }),async (c,q)=>
    ({ starred:await starTake(c.sql,{ ...target(c),takeId:c.params.takeId,starred:q.starred }) }),"main"),
  route("POST",takes+"/prune-unstarred","owner",obj({ confirmed:bool() }),async (c,q)=>
    ({ pruned:await pruneUnstarredTakes(c.sql,{ ...target(c),...q }) })),
  route("PUT",turn+"/bookmark","owner",obj({ bookmarked:bool(),chapterTitle:opt(label) }),async ({sql,w,b,params},q)=>
    wire(one(await sql`update rpe_v5.rpe_chronicle_turn set bookmarked=${q.bookmarked},chapter_title=coalesce(${q.chapterTitle ?? null},chapter_title)
      where world_id=${w} and branch_id=${b} and turn_seq=${Number(params.turnSeq)} returning turn_seq,bookmarked,chapter_title`)),"main"),
  route("PUT",chronicle+"/context-horizon","owner",obj({ contextHorizonTurnSeq:seq }),async (c,q)=>await c.sql.begin(async tx=>{
    const h=await lockBranch(tx,ref(c));
    if (q.contextHorizonTurnSeq>h.lastTurnSeq) invalid();
    await tx`update rpe_v5.rpe_branch set context_horizon_turn_seq=${q.contextHorizonTurnSeq} where world_id=${c.w} and branch_id=${c.b}`;
    return q;
  }),"main"),
  route("DELETE",turn,"owner",obj(revision),async (c,q)=>{
    try { return await deleteTurnFromSeq(c.sql,{ ...target(c),expectedHeadSeq:await expected(c,q) }); }
    catch (error) {
      if ((error as {code?:string})?.code!=="branch_job_active") throw error;
      throw new ApiFault("conflicts_unresolved","Wait for the active import or simulation to finish before rewinding.",
        {code:"branch_job_active"});
    }
  }),
];
