// CORE §16.6. Only the active, released path can run an off-screen Promise.
// The standing conversations run outside PostgreSQL. Their effects and the
// ledger transition share one fenced CoW transaction at the current head.
import type { Sql,TransactionSql } from "postgres";
import { BACKGROUND_CONTEXT,withAbortSignal } from "@earendil-works/chord/context";
import { seatId,type SessionClient } from "rp-harness";
import { invokeBlueprintVerb,type BlueprintExecutor } from "../../blueprints";
import { auditCharacterMembrane } from "../../guidance/world";
import { effective,readCut } from "../../kernel/cow/read";
import { advance } from "../../kernel/cow/write";
import { flightLog } from "../../kernel/log";
import { listPromises,readPromise,updatePromise,type PromiseRecord,type PromiseQuery } from "../../kernel/promises";
import { consolidateSensoryInbox } from "../../minds/membrane";
import { ClaimGate,claimKeys } from "../claims";
import { runEpoch } from "../company/checkpoints";
import { openManagedSessionClient,submit } from "../company/session";
import { entryHead,livedText,renderLived,type CastOptions } from "../company/settle-cast";
import { roster,type Participant } from "../company/workflows";
import { materialize,type SeatRun } from "../phase-a/material";
import { flightEvents } from "../phase-a/progress";
import { resolveSeat } from "../phase-a/standing";
import { json,localizeTurn,lockBranch,problem,receipt,takeAt,turnAt,witness,type EntryPoints,type TakeState } from "../phase-a/store";
import { extractAndStripThoughtSpans,projectProse } from "../prose";
import { finishSimulations,settlingState,stoppedSimulation,type Simulation,type Target } from "./settling-registry";
import type { PromiseFiling } from "./clerk";

const mode="post_release_agent";
const actorKey=(id:string)=>"character:"+id;
const scope=(ref:Target,realityId:string)=>({worldId:ref.worldId,branchId:ref.branchId,realityId});
function postingFor(p:PromiseRecord) {
  const spec=p.spec as PromiseFiling["spec"];
  return spec.posting ?? spec.preReleasePlan?.posting ?? spec.releasedProse?.posting;
}
function leasesFor(p:PromiseRecord,placeId?:string) {
  const actors=[...p.offscreenSpec!.actorIds],places=placeId?[placeId]:[];
  const posting=postingFor(p),entities=[...actors,...posting?.entityIds ?? []];
  if (p.canonicalTargetId) entities.push(p.canonicalTargetId);
  const stores=p.reconciliationUnitKey ? [p.reconciliationUnitKey]:[];
  if (posting) {
    stores.push(posting.blueprintId);
    const visit=(value:unknown,key:string)=>{
      if (Array.isArray(value)) for (const item of value) visit(item,key.replace(/s$/,""));
      else if (value && typeof value==="object") for (const [name,item] of Object.entries(value)) visit(item,name);
      else if (typeof value==="string" && value) {
        if (/actorId$/i.test(key)) actors.push(value);
        if (/placeId$/i.test(key)) places.push(value);
        if (/entityId$/i.test(key)) entities.push(value);
        if (/(?:store|record|table)Id$/i.test(key)) stores.push(value);
      }
    };
    visit(posting.args,"");
  }
  return claimKeys({actorIds:actors,entityIds:entities,placeIds:places,storeIds:stores,
    promiseIds:[p.promiseId,...p.dependsOnIds]});
}

type Pin={actorId:string;name:string;conversationId:number;before:number};
async function retract(sql:Sql,client:SessionClient,session:string,runId:string,pins:Map<string,Pin>) {
  if (!(await client.abortEpoch({runEpochId:runId,silent:true})).ok) throw problem("target_changed",409);
  for (const {actorId,name,conversationId,before} of pins.values()) {
    const end=await entryHead(sql,session,conversationId);
    if (before===end) continue;
    if (before) {
      await client.fork({conversationId,entryId:before,rebindActorId:actorId,actorName:name,standing:true});
      continue;
    }
    let after=0;
    for (;;) {
      const rows=await sql`SELECT id FROM rph_entries WHERE session_id=${session} AND conversation_id=${conversationId}
        AND id>${after} AND id<=${end} AND record::jsonb->>'kind' NOT IN ('rph.excise','rph.window') ORDER BY id LIMIT 128`;
      if (!rows.length) break;
      const entryIds=rows.map(r=>Number(r.id));
      if (!await client.excise({actorId,conversationId,entryIds})) throw problem("target_changed",409);
      after=entryIds.at(-1)!;
    }
  }
}

type Line={actorId:string;name:string;text:string};
async function perform(sql:Sql,options:CastOptions,client:SessionClient,session:string,runId:string,ref:Target,
  state:TakeState,p:PromiseRecord,cast:Participant[],placeName:string,live:Simulation,pins:Map<string,Pin>,signal:AbortSignal) {
  const spec=p.offscreenSpec!,placeId=live.placeId,events=flightEvents({...options,...ref});
  const template=await options.guidance(".prompts/offscreen-beat.md");
  const plan:SeatRun={...ref,cast,realityId:state.realityId,endClock:state.endClock,stateSeq:state.stateSeq ?? p.stateSeq,
    alerts:new Map(),entries:{},callPayloads:{},consulted:new Set()};
  const seats=await Promise.all(cast.map(async person=>{
    const actor=actorKey(person.entityId),seat=await resolveSeat(sql,options,actor,person);
    if (seat.disabled || seat.offline) throw problem("seat_fault",502);
    // Only reads during speculation. Apply the filed POV posting under
    // the leases at commit, never through a live-turn tool side effect.
    const tools=seat.tools.filter(t=>["recall","canon_read","desk_read"].includes(t));
    const standing=await client.ensureActor({...seat.settings,tools});
    const conversationId=standing.conversationId;
    pins.set(actor,{actorId:actor,name:person.canonicalName,conversationId,before:await entryHead(sql,session,conversationId)});
    return {seat,actor,person,tools,conversationId};
  }));
  const id="offscreen/"+ref.takeId+"/"+p.promiseId,director="stage-director";
  signal.throwIfAborted();
  // The RPH owner endpoint observes private channels as lead. Only cast
  // participants receive speech, each by explicit direct delivery.
  if (!(await client.listRoomsForActor({actorId:"lead"})).some(r=>r.id===id)) {
    signal.throwIfAborted();
    await client.createChannel({id,archetype:"private",members:["lead",director]});
  }
  signal.throwIfAborted();
  const room=await client.openRoom(id),lines:Line[]=[];
  const joined:string[]=[];
  try {
    const channel=room.getSnapshot().room;
    if (channel.archetype!=="private" || channel.members.some(member=>member!=="lead" && member!==director &&
      !seats.some(s=>s.actor===member || seatId(s.actor)===member))) throw problem("membrane_forbidden",403);
    for (const {actor} of seats) {
      signal.throwIfAborted();
      if (!room.getSnapshot().room.members.some(id=>id===actor || id===seatId(actor)) && !await room.addMember({actorId:actor}))
        throw problem("seat_forbidden",403);
      joined.push(actor);
    }
    signal.throwIfAborted();
    live.conversationId=seats[0].conversationId;
    live.startedAtMs=live.updatedAtMs=Date.now();
    live.status="running";
    options.changed?.();
    flightLog.info({...ref,area:"turn",event:"offscreen.started",message:"Off-screen conversation opened.",
      data:{runId,promiseId:p.promiseId,placeId,portrayalMode:mode}});
    for (let round=0;round<(spec.maxExchanges ?? 3);round++) for (const {actor,seat,person,tools,conversationId} of seats) {
      signal.throwIfAborted();
      const actorId=person.entityId,frame=renderLived(template,{placeName,stakesSummary:spec.stakesSummary,
        presentNames:cast.filter(a=>a!==person).map(a=>a.canonicalName).join(", ")});
      const {prompt}=await materialize(sql,options,actor,seat.role,JSON.stringify({intent:frame}),false,
        tools,JSON.stringify({tools}),plan,person,placeId,p.beatIndex);
      const audit=auditCharacterMembrane(prompt.blocks.map(b=>b.content).join("\n"));
      if (audit.fourthWallHits.length || audit.foreignPersonaHits.length || audit.unexpandedMacros.length)
        throw problem("membrane_forbidden",403);
      const join=(blocks:typeof prompt.systemBlocks)=>blocks.map(b=>b.text).join("\n\n");
      const current=await client.ensureActor({...seat.settings,tools,systemPrompt:join(prompt.systemBlocks.filter(b=>b.zone<2))});
      if (current.conversationId!==conversationId) throw problem("target_changed",409);
      live.conversationId=conversationId;
      live.updatedAtMs=Date.now();
      options.changed?.();
      const child=await client.openChild(conversationId),start=Date.now();
      try {
        events.start(seat.info);
        flightLog.info({...ref,area:"seat",seatId:actor,event:"cast.membrane",message:"Compiled off-screen perception.",
          data:{runId,conversationId,portrayalMode:mode,auditCharacterMembrane:0}});
        const reply=await submit(child,join([...prompt.workingSetBlocks,...prompt.volatileBlocks]),
          runId+"/"+round+"/"+actor,{input(){live.updatedAtMs=Date.now();},
            tool:name=>events.tool(seat.info,name,Date.now()-start),
            thinking(){live.updatedAtMs=Date.now();options.changed?.();}},signal,runId,{client,actorId:actor});
        const text=livedText(extractAndStripThoughtSpans(reply.text).publicProse);
        if (!text) throw problem("empty_reply",409);
        lines.push({actorId,name:person.canonicalName,text});
        events.done(seat.info,Date.now()-start,reply.usage);
        for (const listener of seats) if (listener.actor!==actor) {
          signal.throwIfAborted();
          const visible=projectProse(text,[],listener.person.entityId).proseLiteral;
          await room.postMessage({actorId:actor,to:listener.actor,text:visible,delivery:"passive"});
        }
      } catch (error) {
        if (!signal.aborted) events.fault(seat.info,error,Date.now()-start);
        throw error;
      } finally {await child.close();}
    }
    return lines;
  } finally {
    try {for (const actorId of joined) await room.removeMember({actorId});}
    finally {await room.close();}
  }
}

async function postBlueprint(tx:TransactionSql,ref:Target,p:PromiseRecord,clockMs:number,executor?:BlueprintExecutor) {
  const posting=postingFor(p);
  if (!posting) return;
  const prior=(p.spec as PromiseFiling["spec"]).priorPostingReceiptId;
  if (prior) {
    const [record]=await tx`SELECT after_slice->>'postingReceiptId' id FROM rpe_v5.rpe_kernel_receipt
      WHERE world_id=${ref.worldId} AND branch_id=${ref.branchId} AND receipt_id=${prior}
        AND after_slice->>'promiseId'=${p.promiseId} AND superseded_by_receipt_id IS NULL LIMIT 1`;
    if (record?.id) return record.id as string;
  }
  if (!executor) throw problem("blueprint_executor_unavailable",503);
  const ids=p.offscreenSpec!.actorIds,{blueprintId,verb,args,entityIds}=posting;
  const input=args as Record<string,unknown> | undefined;
  const requested=["actorId","actorEntityId","entityId","observerEntityId","senderEntityId","proposerEntityId"]
    .map(field=>input?.[field]).find(id=>id!=null);
  const actorId=requested ?? (ids.length===1 ? ids[0] : undefined);
  if (typeof actorId!=="string" || !ids.includes(actorId)) throw problem("seat_forbidden",403);
  const cut=await readCut(tx,scope(ref,p.realityId));
  const result=await invokeBlueprintVerb(tx,{...scope(ref,p.realityId),blueprintId,verb,args,entityIds,clockMs,expectedHeadSeq:cut.seq,
    actorSeat:actorKey(actorId),takeId:ref.takeId,literaryTurnSeq:ref.turnSeq,pathEpoch:ref.pathEpoch,
    audience:"pov_actor",viewerMembrane:{audiences:["pov_actor"],veilState:"down",povEntityId:actorId,visibleEntityIds:[actorId]}},executor);
  if (!result.ok || result.dryRun || !result.receiptId) throw problem("promise_posting_conflict",409);
  return result.receiptId;
}

function editorial(p:PromiseRecord) {
  return p.turnSeq===0 && p.takeId==="editorial" && p.pathEpoch===1;
}

type Span=NonNullable<EntryPoints[string]["offscreen"]>[number] & {actorId:string};
async function transcriptSpans(sql:Sql,session:string,pins:Map<string,Pin>):Promise<Span[]> {
  // Pin.actorId is already the standing character:<id> key.
  const spans=await Promise.all([...pins.values()].map(async ({actorId,conversationId,before})=>({
    actorId,conversationId,first:before+1,last:await entryHead(sql,session,conversationId)
  })));
  return spans.filter(span=>span.last>=span.first);
}

async function appendSpans(tx:TransactionSql,ref:Target,p:PromiseRecord,spans:Span[]) {
  const take=tx`world_id=${ref.worldId} AND branch_id=${ref.branchId} AND turn_seq=${ref.turnSeq} AND take_id=${ref.takeId}`;
  const find=async (index?:number)=>{
    const [beat]=await tx<{beat_index:number;points:EntryPoints}[]>`SELECT beat_index,
        coalesce(t.beat_actor_entry_points->(b.beat_index::text),'{}'::jsonb) || b.beat_actor_entry_points AS points
      FROM rpe_v5.rpe_chronicle_beat b JOIN rpe_v5.rpe_chronicle_take t USING(world_id,branch_id,turn_seq,take_id)
      WHERE ${take} ${index===undefined ? tx`` : tx`AND beat_index=${index}`}
      ORDER BY beat_index LIMIT 1 FOR UPDATE OF b`;
    return beat;
  };
  // Deferred and editorial promises belong to the take that ran the room.
  const origin=p.turnSeq===ref.turnSeq && p.takeId===ref.takeId ? await find(p.beatIndex) : undefined;
  const beat=origin ?? await find();
  if (!beat) return;
  for (const {actorId,...span} of spans) {
    const point=beat.points[actorId] ??= {entryId:"0",activeCanonRevs:{}};
    (point.offscreen ??= []).push(span);
  }
  const saved=await tx`WITH updated AS (
      UPDATE rpe_v5.rpe_chronicle_beat SET beat_actor_entry_points=${json(tx,beat.points)}
      WHERE ${take} AND beat_index=${beat.beat_index} RETURNING beat_actor_entry_points
    ) UPDATE rpe_v5.rpe_chronicle_take t SET beat_actor_entry_points=jsonb_set(t.beat_actor_entry_points,
      ARRAY[${String(beat.beat_index)}]::text[],updated.beat_actor_entry_points) FROM updated WHERE ${take}`;
  if (!saved.count) throw problem("target_changed",409);
}

async function commit(sql:Sql,ref:Target,state:TakeState,p:PromiseRecord,live:Simulation,lines:Line[],
  spans:Span[],gate:ClaimGate,signal:AbortSignal,executor?:BlueprintExecutor) {
  const {realityId,endClock}=state,status=lines.length ? "settled":"landed_otherwise";
  await sql.begin(async tx=>{
    signal.throwIfAborted();
    const head=await lockBranch(tx,ref);
    await gate.assertOwned(tx);
    const [active]=await tx`SELECT 1 FROM rpe_v5.rpe_chronicle_turn WHERE world_id=${ref.worldId}
      AND branch_id=${ref.branchId} AND turn_seq=${ref.turnSeq} AND active_take_id=${ref.takeId}
      AND path_epoch=${ref.pathEpoch} AND phase_b1_status='settled' LIMIT 1`;
    if (!active || head.realityId!==realityId) throw problem("target_changed",409);
    const current=await readPromise(tx,scope(ref,realityId),p.promiseId);
    if (!current || current.status!=="promised" || current.stateSeq!==p.stateSeq || current.branchId!==p.branchId)
      throw problem("target_changed",409);
    if (!editorial(p) && p.branchId!==ref.branchId) {
      const origin={...ref,turnSeq:p.turnSeq};
      await localizeTurn(tx,origin,await takeAt(tx,origin));
    }
    const postingReceiptId=lines.length ? await postBlueprint(tx,ref,p,endClock,executor) : undefined;
    const cut=await advance(tx,{...scope(ref,realityId),expectedHeadSeq:(await readCut(tx,scope(ref,realityId))).seq,
      actorSeat:"Stage Director",literaryTurnSeq:ref.turnSeq});
    const id=await receipt(tx,ref,{actor:"Stage Director",kind:"settlement.offscreen",summary:p.publicTitle,
      clock:endClock,realityId,index:p.beatIndex,placeId:live.placeId,entityIds:[...live.actorIds],
      after:{promiseId:p.promiseId,postingReceiptId,status,portrayalMode:mode}});
    if (lines.length && spans.length) await appendSpans(tx,ref,p,spans);
    for (const actorId of lines.length ? live.actorIds : []) {
      const perceivedText=lines.map(line=>line.name+" — "+line.text).join("\n");
      const sensoryId=await witness(tx,ref,realityId,p.beatIndex,id,{actorId,perceivedText,clarity:"clear"});
      const count=await consolidateSensoryInbox(tx,{...ref,realityId,actorId,callerRole:"Keeper",literaryTurnSeq:ref.turnSeq,
        stateSeq:cut.seq,throughTurnSeq:ref.turnSeq,sensoryIds:[sensoryId],
        encode:items=>items.map(item=>({sensoryId:item.sensoryId,subjectiveText:perceivedText,worldClockMs:endClock,
          agendaLens:lines.find(l=>l.actorId===actorId)!.text,emotionalCharge:0,confidence:"certain",retention:"ephemeral",
          placeId:live.placeId,entityRefs:[...live.actorIds],enactedBySelf:true,portrayalMode:mode,
          claims:live.actorIds.map(subjectId=>({subjectKind:"person",subjectId,claimFacet:"encounter:"+p.promiseId,
            claimMd:lines.filter(l=>l.actorId===subjectId).map(l=>l.text).join("\n"),epistemicMode:"firsthand"}))}))});
      if (count!==1) throw problem("head_seq_conflict",409);
    }
    const patches=[...p.patches,{receiptId:id,postingReceiptId}];
    const landedOtherwise=lines.length ? undefined : {reason:"participants_unavailable"};
    if (editorial(p)) {
      // A pre-story filing has no originating Chronicle turn. Fence it by
      // its winning revision and the released take that owns this lease.
      for (const parent of p.dependsOnIds) {
        const dependency=await readPromise(tx,scope(ref,realityId),parent);
        if (!dependency || !["settled","landed_otherwise"].includes(dependency.status)) throw problem("target_changed",409);
      }
      const patch={branch_id:ref.branchId,state_seq:cut.seq,status,patches_jsonb:patches,
        settled_at_state_seq:cut.seq,landed_otherwise_jsonb:landedOtherwise ?? null};
      const saved=await tx`INSERT INTO rpe_v5.rpe_promise_ledger
        SELECT (jsonb_populate_record(source,${json(tx,patch)})).* FROM rpe_v5.rpe_promise_ledger source
        WHERE world_id=${ref.worldId} AND branch_id=${p.branchId} AND promise_id=${p.promiseId}
          AND state_seq=${p.stateSeq} AND reality_id=${realityId} AND status='promised' LIMIT 1`;
      if (!saved.count) throw problem("target_changed",409);
    } else if (!await updatePromise(tx,cut,{promiseId:p.promiseId,turnSeq:p.turnSeq,takeId:p.takeId,
      pathEpoch:p.pathEpoch,expectedStateSeq:p.stateSeq,status,patches,landedOtherwise})) throw problem("target_changed",409);
    await gate.assertOwned(tx);
    signal.throwIfAborted();
  });
  flightLog.info({...ref,area:"turn",event:"promise.transitioned",message:"Off-screen outcome committed.",
    data:{promiseId:p.promiseId,status}});
}

async function simulate(sql:Sql,ref:Target,state:TakeState,p:PromiseRecord,options:CastOptions,signal?:AbortSignal,executor?:BlueprintExecutor) {
  if (stoppedSimulation(sql,ref,state.realityId,p.promiseId)) return;
  const spec=p.offscreenSpec ?? (()=>{throw problem("invalid_promise",409);})();
  const runId=runEpoch(ref,ref.pathEpoch)+":castlife:"+crypto.randomUUID(),stop=new AbortController();
  const lifecycle=signal ? AbortSignal.any([stop.signal,signal]) : stop.signal;
  const actorIds=[...new Set(spec.actorIds)],{realityId}=state;
  const cut=await readCut(sql,scope(ref,realityId));
  const cast=await roster(sql,ref,[],actorIds,cut.seq);
  const placeId=spec.placeId ?? cast[0]?.placeId,keys=leasesFor(p,placeId);
  const list=settlingState(sql,ref).offscreenSimulations;
  const prior=list.find(s=>s.realityId===realityId && s.promiseId===p.promiseId);
  // Stop can arrive while the cut and roster are being read.
  if (prior?.stop || stoppedSimulation(sql,ref,realityId,p.promiseId)) return;
  const live:Simulation={target:ref,realityId,promiseId:p.promiseId,title:p.publicTitle,actorIds,placeId,
    updatedAtMs:Date.now(),status:"waiting_release",keys,stop:()=>stop.abort("stopped"),preempt:()=>stop.abort("preempted")};
  if (prior) list.splice(list.indexOf(prior),1,live);
  else list.push(live);
  const pins=new Map<string,Pin>();
  const stage="castlife";
  await using gate=new ClaimGate(sql,ref,runId,"stage-director",stage,lifecycle,flightLog,()=>{
    if (gate.contention) stop.abort("preempted");
  });
  let client:SessionClient|undefined,committed=false;
  const stopped=()=>stop.signal.reason==="stopped" || live.status==="stopped";
  try {
    await gate.acquire(keys);
    lifecycle.throwIfAborted();
    flightLog.info({...ref,area:"turn",event:"claim.lease_acquired",message:"Off-screen claims acquired.",
      data:{runId,promiseId:p.promiseId,keys}});
    const current=await readPromise(sql,scope(ref,realityId),p.promiseId);
    if (!editorial(p)) {
      const [origin]=await sql`WITH ${turnAt(sql,{...ref,turnSeq:p.turnSeq})} SELECT 1 FROM chosen
        WHERE active_take_id=${p.takeId} AND path_epoch=${p.pathEpoch} LIMIT 1`;
      if (!origin) {live.status="preempted";return;}
    }
    if (current?.stateSeq!==p.stateSeq || current.branchId!==p.branchId || current.status!=="promised") {live.status="preempted";return;}
    const people=await roster(sql,ref,[],actorIds);
    const present=people.length===actorIds.length && people.every(a=>!a.human &&
      (a.tier==="principal" || a.tier==="supporting") && a.placeId===placeId);
    let lines:Line[]=[];
    if (present) {
      const [place]=placeId ? await sql`SELECT canonical_name FROM (${effective(sql,cut,{kind:"place"})}) e
        WHERE NOT deleted AND entity_id=${placeId} LIMIT 1` : [];
      lifecycle.throwIfAborted();
      client=await openManagedSessionClient(options.daemon,cut.rphSessionId,withAbortSignal(lifecycle,BACKGROUND_CONTEXT),
        ()=>({worldId:ref.worldId,branchId:ref.branchId}));
      lifecycle.throwIfAborted();
      lines=await perform(sql,options,client,cut.rphSessionId,runId,ref,state,p,people,place?.canonical_name ?? "",live,pins,lifecycle);
    }
    lifecycle.throwIfAborted();
    const spans=lines.length ? await transcriptSpans(sql,cut.rphSessionId,pins) : [];
    await commit(sql,ref,state,p,live,lines,spans,gate,lifecycle,executor);
    committed=true;
    live.status="settled";
    return true;
  } catch (error) {
    live.status=stopped() ? "stopped" : lifecycle.aborted ? "preempted":"failed";
    if (!committed && client && pins.size) await retract(sql,client,cut.rphSessionId,runId,pins);
    if (!lifecycle.aborted && !stopped()) throw error;
    signal?.throwIfAborted();
  } finally {
    if (stopped()) live.status="stopped";
    live.stop=live.preempt=live.keys=undefined;
    live.updatedAtMs=Date.now();
    options.changed?.();
    await client?.close();
  }
}

export async function runOffscreenPromises(sql:Sql,ref:Target,state:TakeState,options:()=>Promise<CastOptions>,
  signal?:AbortSignal,executor?:BlueprintExecutor) {
  const target=scope(ref,state.realityId);
  const attempted=new Set<string>();
  let host:CastOptions|undefined,progress:boolean;
  try {
    const cut=await readCut(sql,target);
    if (cut.activeRealityId!==cut.realityId) return;
    // A settled parent may expose a dependent before the current cursor.
    // A stopped or preempted run must not be retried in this same wave.
    do {
      progress=false;
      let cursor:PromiseQuery["cursor"];
      do {
        signal?.throwIfAborted();
        const page=await listPromises(sql,{...target,kind:"offscreen_character_beat",readyOnly:true,limit:64,cursor});
        for (const p of page.items) {
          if (attempted.has(p.promiseId) || p.turnSeq>ref.turnSeq || p.dueClockMs!=null && p.dueClockMs>state.endClock) continue;
          attempted.add(p.promiseId);
          if (stoppedSimulation(sql,ref,state.realityId,p.promiseId)) continue;
          if (await simulate(sql,ref,state,p,host??=await options(),signal,executor)) progress=true;
        }
        cursor=page.nextCursor ?? undefined;
      } while (cursor);
    } while (progress);
  } finally {
    finishSimulations(sql,ref);
  }
}
