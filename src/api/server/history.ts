// API §§1.4, 3 and CORE §§3.3, 5.2, 6.2, 8.4. Pi owns the session, release fence and recovery journal.
// Keep the branch actor's scene reads separate from the resident daemon handle.
import { arr, bool, int, num, obj, oneOf, opt, str, type Static } from "@earendil-works/pi-schema";
import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/chord/context";
import { createPostgresPool, openSessionClient, type RphDaemonHandle } from "rp-harness";
import type { TransactionSql } from "postgres";
import { fiveChannelInputSchema, newestInputModeSchema, pacingPolicySchema, swipeModeSchema, turnWorkflowKindSchema } from "../../kernel/types";
import { executeBlueprintGuestOp } from "../../blueprints";
import { projectScene, whisper } from "./scene";
import { liveSeats } from "../acp/live";
import { pov } from "./blueprint";
import { getEntityHead, resolveKnownName } from "../../kernel/entities";
import { branch as readBranch } from "../../kernel/cow/read";
import { KernelSupervisor, defineAsyncOp } from "../../supervisor";
import { directiveDefault, quotedSpeech, roster, violation } from "../../pipeline/phase-a/agency";
import { canStage, readTable, tableView, updateTable } from "../../pipeline/phase-a/table";
import { projectWitnesses } from "../../pipeline/phase-a/spatial";
import { readScopedFile } from "../system/files";
import { promptConfig } from "../system/company";
import { literalBrackets, extractAndStripThoughtSpans, parseFiveChannelInput, sanitizeProseAndExtractSpeakers } from "../../pipeline/prose";
import { createRphTurnHost, recoverPhaseA1Turn, type Beat, type RphTurnHost, type Witness } from "../../pipeline/phase-a";
import { beatSlice, lockBranch, storedBeats, takeAt, visibleTurn, type BranchHead, type BranchRef } from "../../pipeline/phase-a/store";
import { lineage } from "../../minds/tiers/access";
import { matchingRetcons, readRetconFences, retconContinuityBadge } from "../../wiki/compiler";
import { scope } from "./template";
import { runPhaseB1Settlement } from "../../pipeline/phase-b1";
import { runPhaseB2Consolidation } from "../../pipeline/phase-b2";
import { preflightSwipe } from "../../pipeline/situations/causal";
import { readCallZone } from "../../pipeline/situations/reads";
import { compareTakes, deleteTurnFromSeq, dispatchTurnSituation, pruneUnstarredTakes, readChronicleWindow,
  readTurnForensics, runUnplayedCatchup, selectTake, settleStages, starTake, type SituationAction } from "../../pipeline/situations";
import { envelope } from "../routes/world-cast-wiki";
import { ApiFault, branch, conflict, denied, head, id, invalid, key, label, missing, one, page, ref, route, seq, shortId, wire,
  type Context, type Route } from "./wire";

const chronicle=branch+"/chronicle",turns=branch+"/turns",turn=turns+"/:turnSeq",takes=turn+"/takes";
const revision={ expectedHeadSeq:opt(seq) };
const send=obj({ rawInput:opt(str()),channels:opt(fiveChannelInputSchema),expectedHeadSeq:seq,
  oocMode:opt(oneOf(["turn_direction","pure_ruling"])),newestInputMode:opt(newestInputModeSchema),
  workflowOverride:opt(turnWorkflowKindSchema),pacingPolicy:opt(pacingPolicySchema),prefillPrefix:opt(str()),
  attachmentMediaHashes:opt(arr(str({ pattern:"^[a-f0-9]{64}$" }))),advanceMs:opt(num({minimum:0})),
  outline:opt(arr(label)),lineActorId:opt(id),sceneFocalizerActorId:opt(id) });
const windowAsk=obj({ realityId:opt(id),cursor:page.cursor,beforeTurnSeq:opt(seq),afterTurnSeq:opt(seq),limit:opt(int({minimum:1,maximum:100})) });
const recover=obj({ artifactId:id,action:oneOf(["retry_beat","continue_from_here","switch_model_retry","auto_mend",
  "fallback_connection_retry","retry_seat","swap_seat_connection"]),autoMendOnFault:opt(bool()),seatId:opt(str({minLength:1,maxLength:512,pattern:"^[a-zA-Z0-9_@.:-]+$|^actor%(?:[a-zA-Z0-9_.-]|%[0-9A-F]{2})+$"})),
  replacementConnectionId:opt(id),modelId:opt(str()) });
const target=(c:Context)=>({ ...ref(c),turnSeq:Number(c.params.turnSeq) });
const expected=async (c:Context,q:{expectedHeadSeq?:number})=>q.expectedHeadSeq ?? (await head(c,{})).n;

// The public window omits entity IDs. Read just the selected takes' receipt
// targets in one batch, following inherited turns and sparse take prefixes.
async function beatTargets(c:Context,headSeq:number,realityId:string,turns:{turnSeq:number;activeTakeId:string;beats:unknown[]}[]) {
  const {sql}=c;
  const targets=new Map<string,string[]>();
  if (!turns.length) return targets;
  const rows=await sql`WITH ${lineage(sql,{...ref(c),asOfStateSeq:headSeq})}
    SELECT b.turn_seq,b.beat_index,r.target_entity_ids FROM
      unnest(${turns.map(t=>t.turnSeq)}::bigint[],${turns.map(t=>t.activeTakeId)}::text[]) page(seq,take)
    CROSS JOIN LATERAL (
      SELECT c.branch_id FROM lineage l JOIN rpe_v5.rpe_chronicle_turn c ON ${visibleTurn(sql)}
      WHERE c.turn_seq=page.seq AND c.active_take_id=page.take ORDER BY l.hop DESC LIMIT 1
    ) chosen
    CROSS JOIN LATERAL (${storedBeats(sql,{worldId:c.w,branchId:sql`chosen.branch_id`},sql`page.seq`,sql`page.take`)}) b
    JOIN rpe_v5.rpe_kernel_receipt r ON r.receipt_id=b.receipt_ids[1] AND r.world_id=b.world_id
    WHERE b.reality_id=${realityId} AND cardinality(r.target_entity_ids)>0
    LIMIT ${turns.reduce((n,t)=>n+t.beats.length,0)}`;
  for (const row of rows) targets.set(row.turn_seq+":"+row.beat_index,row.target_entity_ids);
  return targets;
}

async function window(c:Context,q:Static<typeof windowAsk>,includeScene=true) {
  if (q.cursor != null && (q.beforeTurnSeq!=null || q.afterTurnSeq!=null || !/^[1-9]\d*$/.test(q.cursor) ||
    !Number.isSafeInteger(Number(q.cursor)))) invalid();
  const open=c.viewer.principalKind==="owner" && c.viewer.veilPolicy==="open",h=await head(c,q);
  if (!["live","rehearsal"].includes(h.cut.disposition)) missing();
  const data=await readChronicleWindow(c.sql,{ ...ref(c),...q,beforeTurnSeq:q.cursor ? Number(q.cursor) : q.beforeTurnSeq,
    veilOpen:open,viewerSeatId:open ? undefined : c.viewer.seatId });
  const items=data.items.map(({workflow,rulingAnswer,...item})=>({
    ...item,beats:item.beats.filter(b=>b.realityId===h.r),workflowKind:workflow,...open && {rulingAnswer}}));
  if (open && items.length) {
    const fences=(await readRetconFences(c.sql,scope(c,h),data.headSeq)).filter(f=>!f.retracted);
    const candidates=items.filter(t=>t.beats.length && fences.some(f=>t.turnSeq<f.effectiveTurnSeq));
    const targets=await beatTargets(c,data.headSeq,h.r,candidates.filter(t=>
      fences.some(f=>f.entityRefs.length && t.turnSeq<f.effectiveTurnSeq)));
    for (const item of candidates) for (const beat of item.beats) {
      const ids=targets.get(item.turnSeq+":"+beat.beatIndex) ?? [];
      const [match]=matchingRetcons(fences,item.turnSeq,ids,beat.proseLiteral);
      const badge=match && retconContinuityBadge(match,item.turnSeq,open);
      if (badge) Object.assign(beat,{retconContinuityBadge:badge});
    }
  }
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

// CORE §6.4. A direction without a player still has a room. Resolve the active
// take (including sparse prefixes) before looking for its last placed beat.
async function activeRoom(sql:TransactionSql,scope:BranchRef,head:BranchHead) {
  const {sceneFocalizerActorId}=await readBranch(sql,scope);
  if (sceneFocalizerActorId) {
    const focus=await getEntityHead(sql,{...scope,realityId:head.realityId,entityId:sceneFocalizerActorId});
    if (focus?.kind==="person" && focus.placeId) return focus.placeId;
  }
  const [room]=await sql<{place_id:string}[]>`WITH ${lineage(sql,{...scope,asOfStateSeq:head.headSeq})}
    SELECT last.place_id FROM lineage l CROSS JOIN LATERAL (
      SELECT c.turn_seq,beat.place_id FROM rpe_v5.rpe_chronicle_turn c
      CROSS JOIN LATERAL (
        SELECT b.place_id FROM (${storedBeats(sql,{worldId:scope.worldId,branchId:sql`c.branch_id`},
          sql`c.turn_seq`,sql`c.active_take_id`)}) b
        WHERE b.reality_id=${head.realityId} AND b.place_id IS NOT NULL ORDER BY b.beat_index DESC LIMIT 1
      ) beat
      WHERE c.world_id=l.wid AND c.branch_id=l.bid AND c.turn_seq<=${head.lastTurnSeq} AND (SELECT ${visibleTurn(sql)})
        AND NOT EXISTS (SELECT FROM (SELECT c.turn_seq,l.hop FROM lineage l JOIN rpe_v5.rpe_chronicle_turn c
          ON ${visibleTurn(sql)}) newer WHERE newer.hop>l.hop AND newer.turn_seq=c.turn_seq)
      ORDER BY c.turn_seq DESC LIMIT 1
    ) last ORDER BY last.turn_seq DESC,l.hop DESC LIMIT 1`;
  return room?.place_id;
}

// Read only the actor's current scene. This operation also authenticates attachment bindings before a draft starts.
export const turnScene=defineAsyncOp({
  name:"api.turnScene",plane:"worker-actor",moduleUrl:import.meta.url,
  inputSchema:obj({ db:str(),worldId:id,branchId:str(),seatId:opt(id),open:bool(),input:send }),
  timeoutMs:30000,memoryBudgetMiB:128,maxInputBytes:262144,
  async fn(ctx,{db,worldId:w,branchId:b,seatId,open,input}) {
    await using sql=createPostgresPool(db,{max:1});
    const scope={worldId:w,branchId:b};
    const current=await sql.begin(async tx=>{
      const head=await lockBranch(tx,scope,input.expectedHeadSeq);
      const room=!seatId && !input.sceneFocalizerActorId ? await activeRoom(tx,scope,head) : undefined;
      return {...head,room};
    });
    const actor=seatId && await getEntityHead(sql,{ ...scope,entityId:seatId,realityId:current.realityId });
    const focalizer=input.sceneFocalizerActorId && await getEntityHead(sql,{...scope,
      entityId:input.sceneFocalizerActorId,realityId:current.realityId});
    if (input.sceneFocalizerActorId && (!focalizer || focalizer.kind!=="person")) missing();
    const placeId=(actor && actor.placeId) || (focalizer && focalizer.placeId) || current.room;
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
    const clean=(text:string)=>literalBrackets(sanitizeProseAndExtractSpeakers(text,cast).proseLiteral);
    const rawInput=input.rawInput && clean(input.rawInput);
    const channels=input.channels && Object.fromEntries(Object.entries(input.channels).map(([k,v])=>[k,clean(v)]));
    const parsed=parseFiveChannelInput(rawInput,channels,input.oocMode,input.newestInputMode ??
      (current.storySource==="replies" || await directiveDefault(sql,scope) ? "directive" : "normal"));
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
          // An alias unknown at this clock must not fall back to an undercover name.
          const speaker=visible && actor ? resolveKnownName(actor.aliases.length ? {...actor,canonicalName:""} : actor,
            actorId,current.clock) : undefined;
          let perceivedText=filteredSpeech(clarity,speaker);
          // B2 grants visible actions by exact equality. A spoken line matching
          // the visual cue, including any draft prefix, must never grant access.
          if (clarity==="visual_only") {
            literal??=clean((!parts.length && input.prefillPrefix ? clean(input.prefillPrefix) : "")+prose);
            if (perceivedText===literal) perceivedText="Someone is speaking beyond earshot.";
          }
          witnesses.push({actorId,clarity,perceivedText});
        }
        if (seatId && placeId) witnesses.push({actorId:seatId,perceivedText:text,clarity:"clear"});
        parts.push({partName:"player-"+name+"-"+(seatId ?? "owner"),playerSeatId:seatId,authorSeatId:"lead",
          prose,placeId,witnesses,entityIds:seatId ? [seatId] : []});
      }
    }
    return { rawInput,channels:parsed.channels,newestInputMode:parsed.newestInputMode,cast,parts,placeId,clock:current.clock,lastTurnSeq:current.lastTurnSeq };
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
      async guidance(path) {
        const file=await readScopedFile(c,{path,worldId:c.w,branchId:shortId(c.b),full:true});
        return file.off ? "" : file.content;
      },
      studio:await c.sql.begin("isolation level repeatable read read only",tx=>promptConfig(tx,c)),
      async project(beat,plan) {
        if (!beat.witnesses) beat.witnesses=await projectWitnesses(c.sql,ref(c),beat,plan.stateSeq);
      },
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
  const item=view.items.find(item=>item.turnSeq===turnSeq);
  if (!item) return {turnSeq,headSeq:view.headSeq,beats:[],settlement:(settlement as {status:string}).status};
  const [first]=await sql`select receipt_ids[1] as id from (${beatSlice(sql,ref(c),turnSeq,item.activeTakeId)}) b
    order by beat_index limit 1`;
  const take=await takeAt(sql,{ ...ref(c),turnSeq });
  const worldClockMs=take.provenance.endClock;
  return { ...item,headSeq:view.headSeq,takeId:item.activeTakeId,receiptId:first?.id,worldClockMs,
    clockAdvanceMs:worldClockMs-(start ?? take.provenance.startClock),settlement:(settlement as {status:string}).status };
}
async function play(c:Context,host:RphTurnHost,action:SituationAction,start?:number) {
  const output=await dispatchTurnSituation(c.sql,host,action,c.owner!.providers.consolidation(c)).catch(error=>{
    if (error?.code==="swipe_causal_conflict") throw new ApiFault("swipe_causal_conflict",
      "This change conflicts with settled outcomes. Run afresh or revise from the affected beat.",error.details);
    throw error;
  });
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
  if (c.viewer.principalKind==="seat_player" && (q.sceneFocalizerActorId || q.lineActorId || q.workflowOverride || q.prefillPrefix || q.outline || q.advanceMs!=null)) denied();
  const seatId=c.viewer.seatId ?? await pov(c,(await head(c,{})).cut);
  const at=(expectedHeadSeq:number)=>c.supervisor.dispatch(turnScene,{ ...ref(c),db:c.connectionUrl,input:{...q,expectedHeadSeq},
    seatId,open:c.viewer.veilPolicy==="open" },{ actorKey:c.b,signal:c.signal });
  const scene=await at(q.expectedHeadSeq);
  return await withHost(c,async host=>{
    // The barrier can move a speaker or a witness. Checkpoint only the post-settlement parts.
    host.refreshScene=async seq=>{
      const next=await at(seq);
      scene.parts.splice(0,scene.parts.length,...next.parts);
      if (input.players[0]) input.players[0].placeId=next.placeId;
      return {placeIds:next.placeId ? [next.placeId] : []};
    };
    includeInput(host,scene.parts);
    const input={ ...ref(c),...q,newestInputMode:scene.newestInputMode,playerParts:scene.parts,
      players:seatId && scene.newestInputMode==="normal" ? [{seatId,channels:scene.channels,placeId:scene.placeId}]:[],rawInput:scene.rawInput,channels:scene.channels,cast:scene.cast,advanceMs:q.advanceMs ?? 1000,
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

const table=branch+"/table-turn";
function projectTable(c:Context,round:Awaited<ReturnType<typeof readTable>>) {
  return tableView(round,c.viewer.principalKind==="owner" && c.viewer.veilPolicy==="open",c.viewer.seatId);
}
async function resolveTable(c:Context,q:{roundSeq?:number;expectedHeadSeq?:number}) {
  return withHost(c,async host=>{
    const {round,current}=await c.sql.begin(async tx=>({
      current:await lockBranch(tx,ref(c),q.expectedHeadSeq),round:await readTable(tx,ref(c))}));
    const ready=round.staged.filter(s=>s.ready && canStage(round,s.seatId));
    if (!ready.length || q.roundSeq!=null && q.roundSeq!==round.roundSeq)
      throw new ApiFault("conflicts_unresolved","Check the current round and its ready seats.");
    const gather=async (expectedHeadSeq:number)=>Promise.all(ready.map(s=>c.supervisor.dispatch(turnScene,{
      ...ref(c),db:c.connectionUrl,seatId:s.seatId,open:false,
      input:{expectedHeadSeq,channels:s.channels,newestInputMode:"normal",oocMode:"turn_direction"}},
      {actorKey:c.b,signal:c.signal})));
    const scenes=await gather(current.headSeq);
    const players=scenes.map((s,i)=>({seatId:ready[i].seatId,channels:s.channels,placeId:s.placeId,
      quotedSpeech:quotedSpeech(ready[i].rawInput,s.channels)}));
    const parts=scenes.flatMap(s=>s.parts);
    const places=()=>[...new Set(players.flatMap(p=>p.placeId ? [p.placeId] : []))];
    host.refreshScene=async seq=>{
      const next=await gather(seq);
      for (const [i,scene] of next.entries()) players[i].placeId=scene.placeId;
      parts.splice(0,parts.length,...next.flatMap(s=>s.parts));
      return {placeIds:places()};
    };
    includeInput(host,parts);
    const input={...ref(c),expectedHeadSeq:current.headSeq,tableRound:round,players,playerParts:parts,
      actorIds:ready.map(s=>s.seatId),placeIds:places(),cast:scenes.flatMap(s=>s.cast),advanceMs:1000,
      newestInputMode:"normal" as const,pacingPolicy:"full_table_before_release" as const};
    const result=await play(c,host,{situation:"group",input,order:ready.map(s=>({seatId:s.seatId,muted:false})),
      principalSeatId:ready[0].seatId,actingSeatId:ready[0].seatId},current.clock);
    if (!result || typeof result!=="object") invalid();
    return {...result,roundSeq:round.roundSeq+1};
  });
}
export const history:Route[]=[
  route("GET",table,"play",obj({}),async c=>projectTable(c,await readTable(c.sql,ref(c)))),
  route("PUT",table,"owner",obj({mode:oneOf(["free_form","turn_order","simultaneous_collect"]),
    turnOrderSeatIds:opt(arr(id))}),async (c,q)=>projectTable(c,await updateTable(c.sql,ref(c),q)),"main"),
  route("POST",table+"/stage","play",obj({seatId:id,roundSeq:opt(seq),rawInput:opt(str()),
    channels:opt(fiveChannelInputSchema),ready:bool()}),async (c,q)=>{
      if (c.viewer.principalKind!=="owner" && c.viewer.seatId!==q.seatId) denied();
      return projectTable(c,await updateTable(c.sql,ref(c),q));
    },"main"),
  route("POST",table+"/resolve","owner",obj({...revision,roundSeq:opt(seq)}),resolveTable,"main"),
  route("POST",branch+"/whispers","play",obj({recipientSeatId:id,body:str({minLength:1,maxLength:4096,pattern:"\\S"})}),whisper,"main"),
  route("GET",chronicle,"play",windowAsk,window),
  route("POST",turns+"/send","play",send,submit,"main"),
  route("POST",turn+"/swipe/preflight","owner",obj({...revision,mode:opt(swipeModeSchema),feedback:opt(str())}),
    async (c,q)=>{
      if (q.mode==="afresh") return {compatible:true,conflicts:[]};
      const {compatible,conflicts}=await preflightSwipe(c.sql,{...target(c),feedback:q.feedback});
      return {compatible,conflicts};
    },"main"),
  route("POST",turn+"/swipe","owner",obj({ ...revision,mode:swipeModeSchema,feedback:opt(str()),forceProseOnly:opt(bool()) }),async (c,q)=>
    await withHost(c,async host=>await play(c,host,{ situation:"swipe",input:{ ...target(c),...q,expectedHeadSeq:await expected(c,q),
      play:async plan=>({ beats:await host.retell(target(c),{ operation:"swipe",takeId:plan.takeId,mode:plan.mode,lockedReceipts:plan.lockedReceipts,feedback:plan.feedback,seed:plan.seed,
        outcomes:plan.outcomes }),outcomes:plan.outcomes }) } })),"main"),
  route("POST",turn+"/revise","owner",obj({ ...revision,fromBeatIndex:opt(seq),instructions:opt(str()),editedProse:opt(str()),previewOnly:opt(bool()) }),
    async (c,q)=>await withHost(c,async host=>await play(c,host,{ situation:"revise",input:{ ...target(c),...q,
      expectedHeadSeq:await expected(c,q),write:async (instructions,fromBeatIndex,takeId)=>
        await host.retell(target(c),{ operation:"revise",takeId,feedback:[instructions],fromBeatIndex }) } })),"main"),
  route("PATCH",turn+"/edit","owner",obj({ ...revision,fromBeatIndex:opt(seq),editedProse:str({minLength:1}) }),async (c,q)=>
    await withHost(c,async host=>await play(c,host,{ situation:"edited",input:{ ...target(c),...q,expectedHeadSeq:await expected(c,q) } })),"main"),
  route("POST",turn+"/continue","owner",obj({ ...revision,advanceMs:opt(num({minimum:0})) }),async (c,q)=>
    await withHost(c,async host=>await play(c,host,{ situation:"continue",input:{ ...target(c),...q,expectedHeadSeq:await expected(c,q) },
      narrate:async preceding=>(await host.retell(target(c),{ operation:"continue",preceding }))[0] })),"main"),
  route("POST",turn+"/impersonate","owner",obj({ actorId:id,intent:label }),async (c,q)=>
    await withHost(c,async host=>{
      const [seat]=await roster(c.sql,ref(c),[],[q.actorId]);
      if (!seat || !seat.human || seat.mode==="off" || seat.mode==="mind") violation();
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
      summary:extractAndStripThoughtSpans(beat.prose_literal).publicProse,entities:[...new Set(beat.speaker_spans.map(s=>s.speakerEntityId))],
      witnesses:beat.speaker_spans.map(s=>({ actorId:s.speakerEntityId,clarity:"clear",perceivedText:extractAndStripThoughtSpans(beat.prose_literal).publicProse })),
    }));
    return { recorded:count };
  }),
  route("GET",turn+"/forensics","owner",obj({limit:page.limit,beforeReceiptId:opt(id)}),async (c,q)=>
    readTurnForensics(c.sql,{...target(c),...q,includeReceipts:!!q.beforeReceiptId})),
  route("GET",turn+"/forensics/calls/:callId/zone/:zone","owner",obj({}),async c=>
    readCallZone(c.sql,target(c),c.params.callId,c.params.zone)),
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
