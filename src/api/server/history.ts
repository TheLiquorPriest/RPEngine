// API §§1.4, 3 and CORE §§3.3, 5.2, 6.2, 8.4. Pi owns the session, release fence and recovery journal.
// Keep the branch actor's scene reads separate from the resident daemon handle.
import { arr, bool, int, num, obj, oneOf, opt, str, type Static } from "@earendil-works/pi-schema";
import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/chord/context";
import { createPostgresPool, actorIdOf, seatId as muxSeatId } from "rp-harness";
import type { TransactionSql } from "postgres";
import { fiveChannelInputSchema, newestInputModeSchema, pacingPolicySchema, swipeModeSchema } from "../../kernel/types";
import { executeBlueprintGuestOp } from "../../blueprints";
import { advanceSettingsRevision } from "../../guidance/revision";
import { storedSeat } from "../../minds/tiers/seat";
import type { RecoveryRequest } from "../../pipeline/situations/recovery";
import { abortTurn, progress, startTurn, turnsFor, type ActiveTurnState, type Recovery } from "./active-turns";
import { projectScene, whisper } from "./scene";
import { pov } from "./blueprint";
import { getEntityHead } from "../../kernel/entities";
import { branch as readBranch, readCut } from "../../kernel/cow/read";
import { KernelSupervisor, defineAsyncOp } from "../../supervisor";
import { checkpoint, deletionCheckpoint, rebindSeats, restoreTranscripts } from "../../pipeline/company/checkpoints";
import { openManagedSessionClient } from "../../pipeline/company/orchestrator";
import { directiveDefault, quotedSpeech, roster, violation } from "../../pipeline/company/workflows";
import { canStage, readTable, tableView, updateTable } from "../../pipeline/phase-a/table";
import { projectWitnesses } from "../../pipeline/phase-a/spatial";
import { readScopedFile } from "../system/files";
import { promptConfig } from "../system/company";
import { literalBrackets, extractAndStripThoughtSpans, parseFiveChannelInput, sanitizeProseAndExtractSpeakers } from "../../pipeline/prose";
import { checkPredecessor, createRphTurnHost, recoverPhaseA1Turn, routeTurn, type RphHostOptions, type Beat, type RphTurnHost, type Witness } from "../../pipeline/phase-a";
import { beatSlice, lockBranch, storedBeats, takeAt, visibleTurn, type BranchHead, type BranchRef } from "../../pipeline/phase-a/store";
import { lineage } from "../../minds/tiers/access";
import { matchingRetcons, readRetconFences, retconContinuityBadge } from "../../wiki/compiler";
import { scope } from "./template";
import { runPromiseDag } from "../../pipeline/promises";
import { turnWindow } from "../../pipeline/situations/steward";
import { preflightSwipe } from "../../pipeline/situations/causal";
import { readCallZone } from "../../pipeline/situations/reads";
import { compareTakes, deleteTurnFromSeq, dispatchTurnSituation, pruneUnstarredTakes, readChronicleWindow,
  readTurnForensics, runUnplayedCatchup, selectTake, settleStages, starTake, type SituationAction } from "../../pipeline/situations";
import { envelope } from "../routes/world-cast-wiki";
import { playContext, visibleEntities } from "../routes/perception";
import { ApiFault, branch, conflict, denied, head, id, invalid, key, label, missing, one, page, ref, route, seq, shortId, wire,
  type Context, type Route } from "./wire";

const chronicle=branch+"/chronicle",turns=branch+"/turns",turn=turns+"/:turnSeq",takes=turn+"/takes";
const revision={ expectedHeadSeq:opt(seq) };
const send=obj({ async:opt(bool()),rawInput:opt(str()),channels:opt(fiveChannelInputSchema),expectedHeadSeq:seq,
  oocMode:opt(oneOf(["turn_direction","pure_ruling"])),newestInputMode:opt(newestInputModeSchema),
  workflowOverride:opt(id),directPassThroughSeatId:opt(id),targetedReplySeatId:opt(id),holdAtOutline:opt(bool()),leaveOut:opt(bool()),pacingPolicy:opt(pacingPolicySchema),prefillPrefix:opt(str()),
  attachmentMediaHashes:opt(arr(str({ pattern:"^[a-f0-9]{64}$" }))),advanceMs:opt(num({minimum:0})),
  outline:opt(arr(label)),lineActorId:opt(id),sceneFocalizerActorId:opt(id) });
const windowAsk=obj({ realityId:opt(id),cursor:page.cursor,beforeTurnSeq:opt(seq),afterTurnSeq:opt(seq),limit:opt(int({minimum:1,maximum:100})) });
const asynchronous={...revision,async:opt(bool())};
const swipe=obj({...asynchronous,mode:swipeModeSchema,preserveStewardEdits:opt(bool()),feedback:opt(str()),forceProseOnly:opt(bool())});
const revise=obj({...asynchronous,fromBeatIndex:opt(seq),instructions:opt(str()),editedProse:opt(str()),previewOnly:opt(bool())});
const continuation=obj({...asynchronous,advanceMs:opt(num({minimum:0}))});
const resolve=obj({...asynchronous,roundSeq:opt(seq)});
const recover=obj({ async:opt(bool()),artifactId:opt(id),connectionId:opt(id),
  action:oneOf(["retry","continue","switch_model","dismiss","retry_beat","continue_from_here","switch_model_retry","auto_mend",
  "fallback_connection_retry","retry_seat","swap_seat_connection"]),autoMendOnFault:opt(bool()),seatId:opt(str({minLength:1,maxLength:512,pattern:"^[a-zA-Z0-9_@.:-]+$|^actor%(?:[a-zA-Z0-9_.-]|%[0-9A-F]{2})+$"})),
  replacementConnectionId:opt(id),modelId:opt(str()) });
export type TurnSubmission=
  | {kind:"send";input:Static<typeof send>;seatId?:string;player?:boolean}
  | {kind:"swipe";input:Static<typeof swipe>}
  | {kind:"revise";input:Static<typeof revise>}
  | {kind:"continue";input:Static<typeof continuation>}
  | {kind:"resolve";input:Static<typeof resolve>}
  | {kind:"recover";input:RecoveryRequest};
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
  const owner=c.viewer.principalKind==="owner";
  const data=await readChronicleWindow(c.sql,{...ref(c),...q,realityId:h.r,asOfStateSeq:h.at,
    beforeTurnSeq:q.cursor ? Number(q.cursor) : q.beforeTurnSeq,reader:owner ? "owner":"seat_player",
    veilOpen:open,viewerSeatId:open ? undefined : c.viewer.seatId,includeExcluded:owner});
  // Metadata came from the exact CoW winner used for the page. Only look
  // up names for published player beats or the authenticated submitter.
  const ids=new Set<string>(),names=new Map<string,string>();
  for (const {beats,attribution:a} of data.items) {
    if (a?.seatId) ids.add(a.seatId);
    for (const b of beats) if (b.playerSeatId && b.playerSeatId!=="owner" && (!owner || a?.table)) ids.add(b.playerSeatId);
  }
  if (ids.size) {
    const {sql}=c;
    const rows=await sql`SELECT entity_id,display_name FROM (${visibleEntities(c,h,undefined,"person")}) p
      WHERE entity_id=ANY(${[...ids]}::text[]) LIMIT ${ids.size}`;
    for (const row of rows) names.set(row.entity_id,row.display_name);
  }
  const strVal=(v:unknown)=>typeof v==="string" && v.trim() ? v : undefined;
  const items=data.items.flatMap(({workflow,rulingAnswer,attribution:a,...item})=>{
    const beats=item.beats.filter(b=>b.realityId===h.r).map(({playerSeatId,...beat})=>({
      ...beat,...playerSeatId && (!owner || a?.table) &&
        {authorName:playerSeatId==="owner" ? "Host" : names.get(playerSeatId) ?? "Player"}}));
    if (!owner && !beats.length) return [];
    const ch:Record<string,unknown>=a?.raw ? parseFiveChannelInput(a.raw).channels : a?.channels ?? {};
    const authorName=a?.seatId ? names.get(a.seatId) ?? "Player" : undefined;
    // Peer channels can only come from the already projected, witnessed
    // beats. Raw channels may contain private intent or an excluded half.
    const visible=(side:"action"|"speech")=>beats.filter(b=>b.playerChannel===side).map(b=>b.proseLiteral).join("\n") || undefined;
    const ooc=strVal(ch.ooc);
    const values={action:strVal(ch.action) ?? (!owner ? visible("action"):undefined),
      speech:strVal(ch.speech) ?? (!owner ? visible("speech"):undefined),thought:strVal(ch.thought),
      whisper:strVal(ch.whisper),replyText:strVal(ch.replyText ?? ch.reply),ooc,
      directorsNote:strVal(ch.directorsNote ?? ch.direction ?? ch.director ?? ch.proseGuidance)};
    const summary={authorName,...values,
      targetedReplySeatId:strVal(ch.targetedReplySeatId),targetedReplySeatName:strVal(ch.targetedReplySeatName),
      oocMode:ch.oocMode==="pure_ruling" || ch.oocMode==="turn_direction" ? ch.oocMode :
        ooc ? workflow==="ruling" ? "pure_ruling" : "turn_direction" : undefined};
    return [{...item,beats,workflowKind:workflow,...authorName && {authorName},
      ...Object.values(values).some(Boolean) && {authorChannelSummary:summary},
      ...(open || owner && workflow==="ruling") && {rulingAnswer}}];
  });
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
  const projection=await projectScene(c,h,latest);
  const result={...page,...projection,...open && c.viewer.principalKind==="owner" && {rphSessionId:h.cut.rphSessionId}};
  // Preserve the turn cursor and avoid repeatedly serializing a long scene.
  const {scene}=result;
  const bytes=(v:unknown)=>Buffer.byteLength(JSON.stringify(v));
  let excess=bytes(result)+32-256*1024;
  if (excess>0 && scene.draft) {
    excess-=bytes(scene.draft);
    scene.draft=undefined;
  }
  // A live draft can grow while an older window is open. Keep a complete
  // seat roster and let the existing turn cursor carry the overflow.
  while (excess>0 && items.length>1) {
    excess-=bytes(items.pop());
    result.nextCursor=String(items.at(-1)!.turnSeq);
  }
  for (const rows of [scene.lines,scene.objections,result.gmEdits,scene.company]) {
    while (excess>0 && rows.length) excess-=bytes(rows.pop());
  }
  return result;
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

// API §3, CORE §6.6. Under the branch lock every intervening revision
// must prove settlement. An index, checkpoint or lone manual mind edit
// cannot stand in for a receipt, even beside a valid settlement revision.
async function checkSettlementAdvance(tx:TransactionSql,{worldId,branchId}:BranchRef,current:BranchHead,expected:number) {
  const {headSeq,lastTurnSeq,lastTurnActiveTake,lastCommittedStateSeq}=current;
  if (expected===headSeq) return;
  if (expected>headSeq || !lastTurnActiveTake || lastCommittedStateSeq>expected) conflict();
  const [evidence]=await tx`WITH delta AS (
    SELECT state_seq,actor_seat,op_kind,take_id,receipt_id,after_slice,superseded_by_receipt_id,
      CASE WHEN actor_seat='lead' THEN op_kind='settlement.author_notebook' AND take_id IS NOT NULL
        WHEN actor_seat IN ('Clerk','Keeper','Stage Director','Castlife') THEN
          op_kind LIKE 'settlement.%' OR (take_id IS NOT NULL AND
            (op_kind LIKE 'promise%' OR op_kind='blueprint.tick' OR op_kind LIKE 'castlife%' OR op_kind LIKE 'mind.%'))
        ELSE false END AS settlement
    FROM rpe_v5.rpe_kernel_receipt
    WHERE world_id=${worldId} AND branch_id=${branchId} AND state_seq>${expected} AND state_seq<=${headSeq}
  ), covered AS (
    SELECT state_seq FROM delta GROUP BY state_seq
    -- A Clerk posting can share a delivery revision for the same take.
    -- The verb alone never establishes settlement.
    HAVING bool_and(settlement) OR (
      bool_or(op_kind='promise_delivery') AND min(take_id)=max(take_id)
      AND bool_and(actor_seat='Clerk' AND take_id IS NOT NULL AND op_kind IN ('promise_delivery','blueprint.verb')))
    -- Off-screen POV postings have their own revision. Only the same
    -- take's unsuperseded Stage Director receipt can vouch for each one.
    OR bool_and(take_id IS NOT NULL AND actor_seat LIKE 'character:%' AND op_kind='blueprint.verb'
      AND EXISTS (SELECT 1 FROM delta o WHERE o.actor_seat='Stage Director' AND o.op_kind='settlement.offscreen'
        AND o.take_id=delta.take_id AND o.superseded_by_receipt_id IS NULL
        AND o.after_slice->>'postingReceiptId'=delta.receipt_id::text))
  )
  SELECT NOT EXISTS (SELECT FROM rpe_v5.rpe_chronicle_turn t JOIN rpe_v5.rpe_chronicle_take k
      USING(world_id,branch_id,turn_seq) WHERE t.world_id=${worldId} AND t.branch_id=${branchId}
      AND t.turn_seq=${lastTurnSeq} AND (t.committed_state_seq>${expected} OR k.post_turn_state_seq>${expected}))
    AND (SELECT count(*) FROM covered)=${headSeq-expected} AS safe`;
  if (!evidence?.safe) conflict();
}

async function rewriteHead(c:Context,expectedHeadSeq?:number) {
  const scope=ref(c);
  return c.sql.begin(async tx=>{
    const current=await lockBranch(tx,scope);
    if (expectedHeadSeq!==undefined) await checkSettlementAdvance(tx,scope,current,expectedHeadSeq);
    return current;
  });
}

// API §3, CORE §6.2. Hold the daemon's rewrite reservation across the actor's
// archive transaction and the subsequent rewind of the live session.
export async function withTurnDeletion<T>(c:Context,input:{expectedHeadSeq?:number},
  dispatch:(input:{expectedHeadSeq:number})=>Promise<T>) {
  const {daemon}=c.owner!,{sql}=c,{turnSeq}=target(c);
  if (!Number.isSafeInteger(turnSeq) || turnSeq < 1) invalid();
  const registry = turnsFor(daemon);
  registry.requireIdle(c.b);
  using intake = registry.beginRewrite(c, turnSeq);
  await intake.drained;
  const current = await rewriteHead(c, input.expectedHeadSeq);
  const b = await readBranch(sql, ref(c));
  if (b.headSeq !== current.headSeq || b.rphSessionId !== current.sessionId) conflict();
  const first=await turnWindow(sql,target(c));
  const payload={...input,expectedHeadSeq:b.headSeq};
  if (!b.rphSessionId) return dispatch(payload);
  const client=await openManagedSessionClient(daemon,b.rphSessionId,BACKGROUND_CONTEXT,()=>ref(c));
  try {
    const before=await checkpoint(sql,ref(c),b.rphSessionId,client);
    const result=await dispatch(payload);
    const {receiptId,undoBranchId,preservedStewardEdits}=result as Awaited<ReturnType<typeof deleteTurnFromSeq>>;
    const saved=await sql`update rpe_v5.rpe_kernel_receipt set before_slice=jsonb_set(before_slice,'{transcript}',${sql.json(before)}::jsonb)
      where world_id=${c.w} and branch_id=${undoBranchId} and op_kind='turn.snapshot' and after_slice->>'receiptId'=${receiptId}`;
    if (!saved.count) conflict();
    await restoreTranscripts(sql,{worldId:c.w,branchId:undoBranchId,turnSeq:first.firstTurnSeq},first.firstTakeId,
      b.rphSessionId,client,true,preservedStewardEdits,c.b);
    return result;
  } finally {await client.close();}
}

export async function withTurnDeletionUndo<T>(c:Context,input:Record<string,unknown>,dispatch:(q:Record<string,unknown>)=>Promise<T>) {
  const id=input.receiptId ?? c.params.receiptId,{viewer,sql}=c;
  if (typeof id!=="string" || !viewer.authenticated || viewer.principalKind!=="owner" ||
    viewer.veilPolicy!=="open" || viewer.seatId) return dispatch(input);
  const row=await deletionCheckpoint(sql,ref(c),id);
  if (!row) return dispatch(input);
  const registry=turnsFor(c.owner!.daemon);
  registry.requireIdle(c.b);
  using intake=registry.beginRewrite(c,Number(row.turn));
  await intake.drained;
  if (!row.session || !row.point) return dispatch(input);
  const client=await openManagedSessionClient(c.owner!.daemon,row.session,BACKGROUND_CONTEXT,()=>ref(c));
  try {
    const result=await dispatch(input);
    if ((result as {transcriptReceiptId?:string}).transcriptReceiptId!==id) conflict();
    await rebindSeats(sql,row.session,client,row.point);
    return result;
  } finally {await client.close();}
}

// Admission needs the input and the current branch cut. The sensory solver
// belongs on the worker and can run after the client has its receipt.
export const turnScene=defineAsyncOp({
  name:"api.turnScene",plane:"worker-actor",moduleUrl:import.meta.url,
  inputSchema:obj({db:str(),worldId:id,branchId:str(),seatId:id,placeId:id,speech:opt(str()),at:seq}),
  timeoutMs:30000,memoryBudgetMiB:128,maxInputBytes:262144,
  async fn(ctx,{db,worldId:w,branchId:b,seatId,placeId,speech,at}) {
    await using sql=createPostgresPool(db,{max:1});
    await using worker=new KernelSupervisor();
    const {zones}=await envelope({sql,w,b,params:{placeId},signal:ctx.signal,connectionUrl:db,
      supervisor:worker,runSync:worker.runSync.bind(worker),viewer:{
        principalKind:"owner",authenticated:true,veilPolicy:"open",allowedPostures:["play"] } },{focusActorId:seatId});
    const witnesses=speech?await projectWitnesses(sql,{worldId:w,branchId:b},
      {partName:"speech",authorSeatId:"lead",placeId,prose:speech},at,"normal_speech",seatId):[];
    return {zones,witnesses};
  },
});

async function prepare(c:Context,input:Static<typeof send>,seatId?:string,open=false,admitted?:BranchHead) {
  const {sql}=c,scope=ref(c);
  // Only the initial request compares the caller's state revision. Scene
  // refreshes are part of that admitted turn, even while B1 or B2 advances.
  const current=await sql.begin(async tx=>{
    const locked=await lockBranch(tx,scope);
    if (admitted) checkPredecessor(locked,admitted);
    else await checkSettlementAdvance(tx,scope,locked,input.expectedHeadSeq);
    return locked;
  });
  input.expectedHeadSeq=current.headSeq;
  let targetedReplySeatName:string|undefined;
  if (input.targetedReplySeatId) {
    const h=await head(c,{asOfStateSeq:current.headSeq,realityId:current.realityId});
    const viewer=await playContext(c,h);
    const [target]=await sql`SELECT display_name FROM (${visibleEntities(viewer,h,input.targetedReplySeatId)}) p
      WHERE p.kind='person' LIMIT 1`;
    if (!target) missing();
    targetedReplySeatName=target.display_name;
  }
  const actor=seatId && await getEntityHead(sql,{ ...scope,entityId:seatId,realityId:current.realityId });
  const focalizer=input.sceneFocalizerActorId && await getEntityHead(sql,{...scope,
    entityId:input.sceneFocalizerActorId,realityId:current.realityId});
  if (input.sceneFocalizerActorId && (!focalizer || focalizer.kind!=="person")) missing();
  const placeId=(actor && actor.placeId) || (focalizer && focalizer.placeId) || undefined;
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
  if (input.newestInputMode==="leave_out") {input.leaveOut=true;input.newestInputMode="normal";}
  if (input.directPassThroughSeatId && input.directPassThroughSeatId!=="narrator")
    input.lineActorId=input.directPassThroughSeatId.replace(/^character:/,"");
  const parsed=parseFiveChannelInput(rawInput,channels,input.oocMode,input.newestInputMode ??
    (current.storySource==="replies" || await directiveDefault(sql,scope) ? "directive" : "normal"));
  if (!rawInput?.trim() && !Object.values(parsed.channels).some(v=>v.trim()) && !hashes.length) invalid();
  let trusted=false;
  if (seatId && parsed.newestInputMode==="normal" && !parsed.channels.speech?.trim() && !parsed.channels.action?.trim()) {
    const player=await storedSeat(sql,{...scope,actorId:seatId,asOfStateSeq:current.headSeq});
    if (player?.understudyMode==="spirit" && parsed.oocMode!=="pure_ruling" && input.workflowOverride!=="ruling") violation();
  }
  if (input.lineActorId) {
    const [seat]=await roster(sql,scope,[],[input.lineActorId],current.headSeq);
    if (seat?.human && (seat.mode==="off" || seat.mode==="mind" || seat.mode==="spirit" &&
      (seatId!==seat.entityId || parsed.newestInputMode!=="normal" || !parsed.diegeticText))) violation();
    const self=await storedSeat(sql,{...scope,actorId:input.lineActorId,asOfStateSeq:current.headSeq});
    trusted=self?.castLineTrusted===true && (self.seatTier==="principal" || self.seatTier==="supporting");
  }
  if (input.directPassThroughSeatId && (input.holdAtOutline || parsed.oocMode==="pure_ruling" ||
    input.workflowOverride && input.workflowOverride!=="auto")) invalid();
  if (input.directPassThroughSeatId && input.directPassThroughSeatId!=="narrator" && !trusted) denied();
  const workflow=routeTurn(input,parsed,trusted);
  if (workflow!=="auto") {
    const {loadWorkflow}=await import("../../pipeline/company");
    await loadWorkflow(workflow,async path=>(await readScopedFile(c,{path,worldId:c.w,branchId:shortId(c.b),full:true})).content,"intake");
  }
  return {current,actor,placeId,seatId,cast,parsed,rawInput,channels,workflow,input,targetedReplySeatName};
}
type Prepared=Awaited<ReturnType<typeof prepare>>;
async function sceneParts(c:Context,prepared:Prepared) {
  const {actor,seatId,parsed,cast,current,rawInput,input,workflow}=prepared;
  const placeId=prepared.placeId ?? (!seatId && !input.sceneFocalizerActorId ?
    await c.sql.begin(tx=>activeRoom(tx,ref(c),current)):undefined);
  const parts:Beat[]=[];
  if (parsed.diegeticText && workflow!=="line") {
    const heard=placeId && seatId ? await c.supervisor.dispatch(turnScene,
      {...ref(c),db:c.connectionUrl,seatId,placeId,at:current.headSeq,speech:parsed.channels.speech},{actorKey:c.b,signal:c.signal}) : undefined;
    for (const name of ["action","speech"] as const) {
      const text=parsed.channels[name];
      if (!text?.trim()) continue;
      const prose=name==="speech" && seatId && actor ? '<span speaker="'+seatId+'">'+text+"</span>" : text;
      const witnesses:Witness[]=name==="speech"?[...heard?.witnesses ?? []]:[];
      if (name==="action") {
        for (const {actorId,visible} of heard?.zones ?? []) if (actorId && visible && actorId!==seatId)
          witnesses.push({actorId,perceivedText:text,clarity:"visual_only"});
        if (seatId && placeId) witnesses.push({actorId:seatId,perceivedText:text,clarity:"clear"});
      }
      parts.push({partName:"player-"+name+"-"+(seatId ?? "owner"),playerSeatId:seatId,authorSeatId:"lead",
        prose,placeId,witnesses,entityIds:seatId ? [seatId] : []});
    }
  }
  return { rawInput,channels:parsed.channels,newestInputMode:parsed.newestInputMode,cast,parts,placeId,clock:current.clock,lastTurnSeq:current.lastTurnSeq };
}

// API §11.8, CORE §16.2. Select only the saved identity. The daemon resolves
// credentials and checks local process consent at call time.
export async function defaultSavedModel(sql:Context["sql"]) {
  type Choice={id:string;model:string};
  const [bound]=await sql<Choice[]>`select p.id,coalesce(a.config->>'modelId',p.profile->>'modelId') as model
    from rpe_v5.rpe_seat_model_override a join rpe_v5.rpe_connection p on p.id=a.config->>'connectionId'
    where a.config->>'enabled' is distinct from 'false'
      and coalesce(a.config->>'modelId',p.profile->>'modelId') is not null
    order by case a.role when 'narrator' then 1 when 'author' then 2 when 'gm' then 3 else 4 end,a.role limit 1`;
  const row=bound ?? (await sql<Choice[]>`select id,profile->>'modelId' as model from rpe_v5.rpe_connection
    where profile->>'modelId' is not null order by id limit 1`)[0];
  if (row) return {provider:row.id,modelId:row.model};
}

type RetryModel=NonNullable<RphHostOptions["retryModel"]>;
function blueprintExecutor(c:Context):import("../../blueprints").BlueprintExecutor {
  return {execute:(call,opts)=>c.supervisor.dispatch(executeBlueprintGuestOp,call,{...opts,signal:c.signal})};
}
async function withHost<T>(c:Context,fn:(host:RphTurnHost)=>Promise<T>,turn?:ActiveTurnState,retryModel?:RetryModel) {
  const {daemon,providers}=c.owner!,registry=turnsFor(daemon);
  if (!turn) {
    registry.requireIdle(c.b);
    registry.exclusive.add(c.b);
  }
  try {
    const [model,studio]=await Promise.all([providers.model ?? defaultSavedModel(c.sql),
      c.sql.begin("isolation level repeatable read read only",tx=>promptConfig(tx,c))]);
    c.signal.throwIfAborted();
    await using host=await createRphTurnHost(c.sql,{...ref(c),daemon,model,studio,retryModel,continuation:turn?.workflowKind==="continue",
      trackHorizon:turn ? work=>registry.trackHorizon(c.b,turn,work) : undefined,
      flightLog:c.owner!.flightLog,...turn && progress(c,turn),
      async guidance(path) {
        const file=await readScopedFile(c,{path,worldId:c.w,branchId:shortId(c.b),full:true});
        return file.off ? "" : file.content;
      },
      async editor(part,{client,artifactId,input,review}) {
        const draft=await client.readArtifact({id:artifactId});
        const current=draft?.parts?.find(p=>p.partId===part.partName);
        if (!draft || draft.locked || current?.revision!==part.revision) conflict();
        await review({artifactId,part:part.partName,expectedRevision:draft.revision,prose:part.prose,
          speakerSpans:part.speakerSpans,beatIds:part.beatIds,input});
      },
      async project(beat,plan) {
        if (!beat.witnesses) beat.witnesses=await projectWitnesses(c.sql,ref(c),beat,plan.stateSeq);
      },
      context:withAbortSignal(c.signal,BACKGROUND_CONTEXT) });
    if (host.salience && providers.transport) host.salience.transport=providers.transport;
    host.blueprintExecutor=blueprintExecutor(c);
    host.guidanceRoot=providers.workspace;
    c.session=host.multiplex.id;
    return await fn(host);
  } finally { if (!turn) registry.exclusive.delete(c.b); }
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
function includeInput(host:RphTurnHost) {
  const generate=host.play;
  host.play=async function* (plan) {
    // The agency gate recognizes the actual checkpoint objects by identity.
    // Recovery parses its own copy when the Pi revision fence admits it.
    const parts=plan.parts,skip=plan.recovery?.nextBeat ?? 0;
    for (const part of parts.slice(skip)) yield part;
    const recovery=plan.recovery && { ...plan.recovery,nextBeat:Math.max(0,skip-parts.length) };
    for await (const part of await generate({ ...plan,recovery })) yield part;
  };
}
async function submit(c:Context,host:RphTurnHost,prepared:Prepared,authorKind:"owner"|"seat_player") {
  const {seatId,input:q}=prepared;
  host.admissionHead=prepared.current;
  const scene=await sceneParts(c,prepared);
  // The barrier can move a speaker or a witness. Checkpoint only the post-settlement parts.
  host.refreshScene=async seq=>{
    const next=await sceneParts(c,await prepare(c,{...q,expectedHeadSeq:seq},seatId,c.viewer.veilPolicy==="open",prepared.current));
    scene.parts.splice(0,scene.parts.length,...next.parts);
    if (input.players[0]) input.players[0].placeId=next.placeId;
    return {placeIds:next.placeId ? [next.placeId] : []};
  };
  includeInput(host);
  const input={ ...ref(c),...q,newestInputMode:scene.newestInputMode,playerParts:scene.parts,
    authorKind,authorSeatId:seatId,targetedReplySeatName:prepared.targetedReplySeatName,oocMode:prepared.parsed.oocMode ?? q.oocMode,
    players:seatId && scene.newestInputMode==="normal" ? [{seatId,channels:scene.channels,placeId:scene.placeId}]:[],rawInput:scene.rawInput,
    // Re-parsing extracted speech as an explicit override would regroup a
    // quoted directive and lose its original order and quotation marks.
    channels:scene.newestInputMode==="directive" ? prepared.channels : scene.channels,cast:scene.cast,advanceMs:q.advanceMs ?? 1000,
    actorIds:seatId ? [seatId] : [],placeIds:scene.placeId ? [scene.placeId] : [] };
  return await play(c,host,q.prefillPrefix ? { situation:"prefill",input:{ ...input,prefillPrefix:q.prefillPrefix } } :
    { situation:"new",input },scene.clock);
}
const table=branch+"/table-turn";
function projectTable(c:Context,round:Awaited<ReturnType<typeof readTable>>) {
  return tableView(round,c.viewer.principalKind==="owner" && c.viewer.veilPolicy==="open",c.viewer.seatId);
}
async function prepareTable(c:Context,q:Static<typeof resolve>) {
  const {round,current}=await c.sql.begin(async tx=>({
    current:await lockBranch(tx,ref(c),q.expectedHeadSeq),round:await readTable(tx,ref(c))}));
  const ready=round.staged.filter(s=>s.ready && canStage(round,s.seatId));
  if (!ready.length || q.roundSeq!=null && q.roundSeq!==round.roundSeq)
    throw new ApiFault("conflicts_unresolved","Check the current round and its ready seats.");
  return {current,ready,round};
}
async function resolveTable(c:Context,host:RphTurnHost,{current,ready,round}:Awaited<ReturnType<typeof prepareTable>>) {
  host.admissionHead=current;
  const gather=async (expectedHeadSeq:number)=>Promise.all(ready.map(async s=>sceneParts(c,await prepare(c,
    {expectedHeadSeq,channels:s.channels,newestInputMode:"normal",oocMode:"turn_direction"},s.seatId,false,current))));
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
  includeInput(host);
  const input={...ref(c),expectedHeadSeq:current.headSeq,tableRound:round,players,playerParts:parts,
    actorIds:ready.map(s=>s.seatId),placeIds:places(),cast:scenes.flatMap(s=>s.cast),advanceMs:1000,
    newestInputMode:"normal" as const,pacingPolicy:"full_table_before_release" as const};
  const result=await play(c,host,{situation:"group",input,order:ready.map(s=>({seatId:s.seatId,muted:false})),
    principalSeatId:ready[0].seatId,actingSeatId:ready[0].seatId},current.clock);
  if (!result || typeof result!=="object") invalid();
  return {...result,roundSeq:round.roundSeq+1};
}

function draftText(q:Static<typeof send>) {
  if (q.rawInput?.trim()) return q.rawInput;
  const {thought,speech,action,proseGuidance,ooc}=q.channels ?? {};
  return [action,speech && '"'+speech+'"',thought && "**"+thought+"**",
    proseGuidance && "["+proseGuidance+"]",ooc && "(((OOC "+ooc+")))"].filter(Boolean).join("\n") || undefined;
}

type Saved=Recovery|undefined;
type Retry={saved:Saved;model?:RetryModel;persist:boolean};

async function persistModel(c:Context,choice:RetryModel) {
  const {role,provider:connectionId,modelId}=choice;
  const revision=await c.sql.begin(async tx=>{
    await tx`insert into rpe_v5.rpe_seat_model_override(role,config,profile_id,updated_at)
      values(${role},${tx.json({connectionId,modelId})},null,${Date.now()})
      on conflict(role) do update set config=rpe_seat_model_override.config||excluded.config,
        profile_id=null,updated_at=excluded.updated_at`;
    return advanceSettingsRevision(tx);
  });
  await c.owner!.providers.invalidateGuidance(revision);
}

async function retryChoice(c:Context,q:Static<typeof recover>,saved:Saved):Promise<Retry> {
  const prior=saved?.snapshot;
  const persist=q.action==="switch_model" || q.action==="switch_model_retry";
  const fallback=q.action==="fallback_connection_retry";
  const connection=q.replacementConnectionId ?? q.connectionId ?? (fallback ? prior?.fallbackConnectionId : undefined);
  if (!connection && (q.action==="swap_seat_connection" || fallback)) invalid("Choose a connection for this retry.");
  if (!connection && !q.modelId && !persist) return {saved,persist};
  if (persist && !q.modelId) invalid("Choose a model for this retry.");
  const provider=connection ?? prior?.connectionId ?? c.owner!.providers.model?.provider ??
    (await defaultSavedModel(c.sql))?.provider ?? invalid();
  const [row]=await c.sql`select profile->>'modelId' model from rpe_v5.rpe_connection
    where id=${provider} limit 1`;
  const modelId=q.modelId ?? row?.model;
  const selected=row ? {provider,modelId} : c.owner!.providers.retryModel({
    action:"switch_model_retry",replacementConnectionId:provider,modelId});
  if (!selected?.modelId?.trim()) invalid();
  const seatId=prior?.seatId ?? (q.seatId && actorIdOf(q.seatId));
  const role=prior?.role ?? (seatId?.startsWith("character:") ? "character" :
    seatId==="lead" ? "author" : seatId==="gm" || saved?.workflowKind==="ruling" ? "gm" : "narrator");
  return {saved,persist,model:{...selected,role,seatId}};
}

async function resume(c:Context,host:RphTurnHost,turn:ActiveTurnState,q:RecoveryRequest,retry?:Retry) {
  const saved=await host.rph!.client.readArtifact({id:"interruption-"+q.artifactId});
  const journal=saved?.text && JSON.parse(saved.text);
  if (journal?.worldId!==c.w || journal.branchId!==c.b || journal.turnSeq!==turn.turnSeq ||
    journal.takeId!==turn.takeId || journal.artifactId!==q.artifactId) missing();
  if (journal.completed || journal.running || !journal.checkpoint) conflict();
  const {input}=JSON.parse(journal.checkpoint);
  if (input.worldId!==c.w || input.branchId!==c.b) denied();
  if (!input.predecessor && input.expectedHeadSeq!==turn.headSeq) conflict();
  if (input.playerParts) includeInput(host);
  if (retry?.persist && retry.model) await persistModel(c,retry.model);
  const appRetry=journal.seatId && retry?.saved?.snapshot.faultKind==="acp" &&
    (q.action==="retry_beat" || q.action==="switch_model_retry");
  const output=await recoverPhaseA1Turn(c.sql,host,appRetry ? {...q,seatId:journal.seatId,
    action:q.replacementConnectionId ? "swap_seat_connection":"retry_seat"}:q);
  return result(c,output.turnSeq,await settleStages(c.sql,host,c.owner!.providers.consolidation(c)));
}

async function admit(c:Context,submission:TurnSubmission,respondAsync?:boolean,retry?:Retry) {
  const registry=turnsFor(c.owner!.daemon);
  registry.requireIdle(c.b);
  const s=structuredClone(submission);
  if (s.kind!=="recover") delete s.input.async;
  using intake=s.kind==="swipe" || s.kind==="continue" || (s.kind==="revise" && !s.input.previewOnly)
    ? registry.beginRewrite(c,target(c).turnSeq) : undefined;
  if (intake) await intake.drained;
  const prepared=s.kind==="send" ? await prepare(c,s.input,s.seatId,!s.player && c.viewer.veilPolicy==="open"):undefined;
  const staged=s.kind==="resolve" ? await prepareTable(c,s.input):undefined;
  const current=prepared?.current ?? staged?.current ??
    await rewriteHead(c,s.kind==="recover" ? undefined:s.input.expectedHeadSeq);
  const {headSeq,sessionId,lastTurnSeq}=current;
  const turnSeq=prepared || staged ? lastTurnSeq+1:target(c).turnSeq;
  let takeId:string=key(),workflowKind:ActiveTurnState["workflowKind"]="scene";
  let restorableDraft=retry?.saved?.snapshot.restorableDraft;
  if (retry && (registry.recovery.get(c.b)!==retry.saved || target(c).turnSeq!==turnSeq)) conflict();
  if (s.kind==="send") {
    const workflow=prepared!.workflow;
    if (workflow==="line" || workflow==="ruling") workflowKind=workflow;
    if (!s.player) restorableDraft=draftText(s.input);
    if (!s.player && c.viewer.veilPolicy!=="open") c={...c,viewer:{...c.viewer,seatId:s.seatId}};
  } else if (s.kind==="recover") {
    if (turnSeq!==lastTurnSeq+1 || !s.input.artifactId.startsWith("reply-")) conflict();
    takeId=s.input.artifactId.slice(6);
    workflowKind=retry?.saved?.workflowKind ?? "scene";
  } else {
    s.input.expectedHeadSeq=headSeq;
    if (s.kind==="resolve") s.input.roundSeq=staged!.round.roundSeq;
    else {
      if (turnSeq>lastTurnSeq || s.kind!=="revise" && turnSeq!==lastTurnSeq) conflict();
      if (s.kind==="continue") {
        workflowKind="continue";
        takeId=current.lastTurnActiveTake ?? missing();
      } else if (s.kind==="revise") {
        workflowKind="revise";
        restorableDraft=s.input.editedProse ?? s.input.instructions;
      } else {
        workflowKind=s.input.mode==="afresh" ? "afresh":"another_telling";
        restorableDraft=s.input.feedback;
      }
    }
  }
  return startTurn(c,{turnSeq,takeId,headSeq,sessionId,workflowKind,lastSubmission:s,restorableDraft},respondAsync,
    async (context,turn)=>{
      if (s.kind!=="recover" && retry?.persist && retry.model) await persistModel(context,retry.model);
      return withHost(context,async host=>{
        context.signal.throwIfAborted();
        if (host.multiplex.id!==sessionId) conflict();
        const at={...ref(context),turnSeq};
        switch (s.kind) {
          case "send": return submit(context,host,prepared!,s.player ? "seat_player":"owner");
          case "resolve": return resolveTable(context,host,staged!);
          case "recover": return resume(context,host,turn,s.input,retry);
          case "swipe": return play(context,host,{situation:"swipe",input:{...at,...s.input,takeId,expectedHeadSeq:headSeq,
            play:async plan=>({beats:await host.retell(at,{operation:"swipe",takeId:plan.takeId,mode:plan.mode,
              lockedReceipts:plan.lockedReceipts,feedback:plan.feedback,seed:plan.seed,outcomes:plan.outcomes}),outcomes:plan.outcomes})}});
          case "revise": return play(context,host,{situation:"revise",input:{...at,...s.input,takeId,expectedHeadSeq:headSeq,
            write:async (instructions,fromBeatIndex,takeId)=>host.retell(at,{operation:"revise",takeId,
              feedback:[instructions],fromBeatIndex})}});
          case "continue": return play(context,host,{situation:"continue",input:{...at,...s.input,expectedHeadSeq:headSeq},
            narrate:async preceding=>(await host.retell(at,{operation:"continue",preceding}))[0]});
        }
      },turn,retry?.model);
    },intake);
}

async function sendTurn(c:Context,q:Static<typeof send>) {
  turnsFor(c.owner!.daemon).requireIdle(c.b);
  const player=c.viewer.principalKind==="seat_player";
  if (player && (q.leaveOut || q.holdAtOutline || q.directPassThroughSeatId || q.sceneFocalizerActorId || q.lineActorId || q.workflowOverride || q.prefillPrefix || q.outline || q.advanceMs!=null)) denied();
  const seatId=c.viewer.seatId ?? await pov(c,await readCut(c.sql,ref(c)));
  return admit(c,{kind:"send",input:q,seatId,player},q.async);
}

async function recoverTurn(c:Context,q:Static<typeof recover>) {
  const registry=turnsFor(c.owner!.daemon),{turnSeq}=target(c);
  registry.requireIdle(c.b);
  const saved=registry.recovery.get(c.b);
  if (saved && (saved.snapshot.turnSeq!==turnSeq || q.artifactId && q.artifactId!==saved.snapshot.artifactId)) conflict();
  if (q.action==="dismiss") {
    registry.recovery.delete(c.b);
    c.owner!.notifyBranch?.(c.b);
    return {dismissed:true,turnSeq};
  }
  if (!c.viewer.seatId && c.viewer.veilPolicy==="down") {
    const seatId=await pov(c,await readCut(c.sql,ref(c)));
    c={...c,viewer:{...c.viewer,seatId}};
  }
  const artifactId=q.artifactId ?? saved?.snapshot.artifactId;
  const retry=await retryChoice(c,q,saved);
  if (!artifactId) {
    if (!saved?.lastSubmission || !["retry","switch_model","switch_model_retry","continue",
      "retry_beat","continue_from_here","fallback_connection_retry","retry_seat","swap_seat_connection"].includes(q.action)) missing();
    return admit(c,saved.lastSubmission,q.async,retry);
  }
  const action=q.action==="continue" ? "continue_from_here" : q.action==="retry" ? "retry_beat" :
    q.action==="switch_model" ? "switch_model_retry":q.action;
  const seat=saved?.snapshot.seatId ?? q.seatId;
  if (q.seatId && seat && actorIdOf(q.seatId)!==seat && q.seatId!==seat && q.seatId!==seat.replace(/^character:/,"")) denied();
  return admit(c,{kind:"recover",input:{action,artifactId,seatId:seat && muxSeatId(actorIdOf(seat)),
    replacementConnectionId:retry.model?.provider,modelId:retry.model?.modelId,autoMendOnFault:q.autoMendOnFault}},q.async,retry);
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
  route("POST",table+"/resolve","owner",resolve,(c,input)=>admit(c,{kind:"resolve",input},input.async),"main"),
  route("POST",branch+"/whispers","play",obj({recipientSeatId:id,body:str({minLength:1,maxLength:4096,pattern:"\\S"})}),whisper,"main"),
  route("GET",chronicle,"play",windowAsk,window),
  route("POST",turns+"/send","play",send,sendTurn,"main"),
  route("POST",turn+"/swipe/preflight","owner",obj({...revision,mode:opt(swipeModeSchema),feedback:opt(str())}),
    async (c,q)=>{
      const {compatible,conflicts}=q.mode==="afresh" ? {compatible:true,conflicts:[]} :
        await preflightSwipe(c.sql,{...target(c),feedback:q.feedback});
      if (c.viewer.veilPolicy!=="open") return {compatible,conflicts};
      const {hasPostTurnStewardEdits,postTurnStewardEditCount}=await turnWindow(c.sql,target(c));
      return {compatible,conflicts,hasPostTurnStewardEdits,postTurnStewardEditCount};
    },"main"),
  route("POST",turn+"/swipe","owner",swipe,(c,input)=>admit(c,{kind:"swipe",input},input.async),"main"),
  route("POST",turn+"/revise","owner",revise,(c,input)=>admit(c,{kind:"revise",input},input.async),"main"),
  route("PATCH",turn+"/edit","owner",obj({ ...revision,fromBeatIndex:opt(seq),editedProse:str({minLength:1}) }),async (c,q)=>
    await withHost(c,async host=>await play(c,host,{ situation:"edited",input:{ ...target(c),...q,expectedHeadSeq:await expected(c,q) } })),"main"),
  route("POST",turn+"/continue","owner",continuation,(c,input)=>admit(c,{kind:"continue",input},input.async),"main"),
  route("POST",turn+"/impersonate","owner",obj({actorId:id,intent:label}),async (c,q)=>{
    const [seat]=await roster(c.sql,ref(c),[],[q.actorId]);
    if (!seat?.human || seat.mode==="off" || seat.mode==="mind") violation();
    if ((await head(c,{})).cut.asOfTurnSeq!==target(c).turnSeq) conflict();
    return withHost(c,host=>play(c,host,{situation:"impersonate",input:{...ref(c),...q},
      understudy:async (mode,intent)=>host.impersonate(q.actorId,mode,intent)}));
  },"main"),

  route("POST",turn+"/abort","owner_any_veil",obj({requestId:opt(id),submissionId:opt(seq)}),
    c=>abortTurn(c,target(c).turnSeq),"main"),
  route("POST",turn+"/recover","owner_any_veil",recover,recoverTurn,"main"),
  route("POST",turn+"/run-pending-updates","owner",obj({}),async c=>{
    return await runPromiseDag(c.sql,target(c),c.owner!.providers.consolidation(c),blueprintExecutor(c));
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
  route("DELETE",turn,"owner",obj({...revision,preserveStewardEdits:opt(bool())}),async (c,q)=>{
    try { return await deleteTurnFromSeq(c.sql,{ ...target(c),...q,expectedHeadSeq:await expected(c,q) }); }
    catch (error) {
      if ((error as {code?:string})?.code!=="branch_job_active") throw error;
      throw new ApiFault("conflicts_unresolved","Wait for the active import or simulation to finish before rewinding.",
        {code:"branch_job_active"});
    }
  }),
];
