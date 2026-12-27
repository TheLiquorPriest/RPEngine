// CORE §§1.3, 9.1, API ch. 7. One locked cut, VM budget, savepoint and
// causal receipt across the root verb and the complete event tree.
import { compile } from "@earendil-works/pi-schema";
import type { TransactionSql } from "postgres";
import { cursorHost, outwardResult, KernelCursors } from "./host";
import { RecordSession, recordConflict } from "./records";
import { FIRST_PARTY_BLUEPRINT_MAP } from "../packs";
import { isInspection } from "./schema";
import type { ViewerMembrane } from "./query";
import { atomic, json, realityAt, type Cut, type Database } from "../../kernel/cow/read";
import { flightLog } from "../../kernel/log";
import { mutate } from "../../kernel/cow/write";
import type { Delta } from "../../kernel/cow/projections";
import { deriveDeterministicSeed } from "../../kernel/sovereignty/prng";
import type { BlueprintAudience } from "../viewspec";
import { readPromise } from "../../kernel/promises";
import { CascadeEffects, worded, writePressures } from "./effects";
import { budgetFault, GuestBudget, topologicalRanks, type BlueprintExecutor, type BlueprintLimits, type Nested } from "./runtime";
import type { BlueprintBundle, BlueprintEvent, BlueprintVerbSpec } from "./schema";
import { configureBlueprint, loadSnapshot, lockedCut, mountsAt, tickAt, type BlueprintMount, type BlueprintWrite } from "./store";

export const advisoryChannel="rpe_blueprint_advisory";
const deferred=Symbol("postCommitHook");
type Deferred={blueprintId:string;semver:string;hookId:string;event:BlueprintEvent;ancestors:string[];args:unknown};
export interface CascadeOptions extends BlueprintWrite {
  literaryTurnSeq?:number;
  pathEpoch?:number;
  [deferred]?:Deferred;
  seed?: bigint;
  limits?:BlueprintLimits;
  viewerMembrane?:ViewerMembrane;
  clockMs?: number;
  entityIds?: string[];
  dryRun?: boolean;
  pauseOnFault?: boolean;
}
export const sandboxTrial = Symbol("sandboxTrial");
export interface BlueprintInvocation extends CascadeOptions {
  [sandboxTrial]?: true;
  noteForNextTurn?: boolean;
  blueprintId: string;
  verb: string;
  args: unknown;
  audience: BlueprintAudience;
  approved?: boolean;
  approvalRequestId?: string;
}
export interface HookInvocation extends CascadeOptions { events: BlueprintEvent[] }
type Invocation = BlueprintInvocation | HookInvocation;
type Active = BlueprintMount & { bundle: BlueprintBundle };
type Journal = Omit<NonNullable<Delta["journal"]>,"result"> & { receiptId:string; audience:BlueprintAudience };

import { PRIOR_SHIPPED_FIRST_PARTY_DIGESTS } from "../evolve/first-party";
import { packV54 } from "./declarations";
function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(v => v === undefined ? "null" : canonicalJson(v)).join(",") + "]";
  const rec = value as Record<string, unknown>;
  const keys = Object.keys(rec).filter(k => rec[k] !== undefined).sort();
  return "{" + keys.map(k => JSON.stringify(k) + ":" + canonicalJson(rec[k])).join(",") + "}";
}

const levels = { off:0,narrative:1,detailed:2,simulation:3 };
const compare = (a: string,b: string)=>a<b ? -1 : a>b ? 1 : 0;
function orderHooks(active: Active[]) {
  const ranks = topologicalRanks(active.map(m=>m.bundle));
  return active.flatMap(m=>m.bundle.hooks
    .filter(h=>levels[m.granularity]>=levels[h.minGranularity] && !m.pausedHooks.includes(h.hookId))
    .map(h=>({ m,h,rank:ranks.get(m.blueprintId)! })))
    .sort((a,b)=>a.rank-b.rank || a.h.priority-b.h.priority ||
      compare(a.m.blueprintId,b.m.blueprintId) || compare(a.h.hookId,b.h.hookId));
}
function verbAt(active: Active[], q: BlueprintInvocation) {
  const m = active.find(b=>b.blueprintId===q.blueprintId);
  const verb = m?.bundle.verbs.find(v=>v.name===q.verb);
  if (!m || m.granularity==="off" || !verb) throw new Error("Inactive Blueprint verb");
  if (verb.audience!==q.audience) throw Object.assign(new Error("Verb not available to this viewer"),{status:403,code:"seat_forbidden"});
  if (m.pausedVerbs.includes(verb.name)) throw new Error("Cannot run a paused verb. Resume the action in the Workshop first.");
  if (!compile(verb.inputSchema).check(q.args)) throw new TypeError("Invalid verb arguments");
  const policy = Object.hasOwn(m.verbApprovalPolicies,q.verb) ? m.verbApprovalPolicies[q.verb] : verb.approvalPolicy;
  return { m,verb,policy };
}

// Approval is tied to this actor, reality, head and argument set. A stale or
// unrelated request can never authorize a second posting.
async function ownerRequest(tx: TransactionSql,c: Cut,q: BlueprintInvocation,m: Active) {
  const action = "bp."+m.blueprintId+"."+q.verb;
  const preview = json(tx,{args:q.args,semver:m.semver,realityId:c.realityId,headSeq:c.seq,
    actorSeat:q.actorSeat,entityIds:q.entityIds ?? [],seed:q.seed?.toString(),clockMs:q.clockMs});
  const [row] = await tx`SELECT request_id,status FROM rpe_v5.rpe_pending_external_request
    WHERE world_id=${c.worldId} AND branch_id=${c.branchId} AND source_protocol='blueprint_verb'
      AND action_name=${action} AND args_preview=${preview}
      ${q.approvalRequestId ? tx`AND request_id=${q.approvalRequestId}` : tx`AND status='pending'`}
    ORDER BY created_at DESC LIMIT 1 FOR UPDATE`;
  if (q.approvalRequestId) {
    if (row?.status!=="approved") throw new Error("Owner approval required");
    return;
  }
  if (row) return row.request_id as string;
  const id = crypto.randomUUID();
  await tx`INSERT INTO rpe_v5.rpe_pending_external_request
    (request_id,world_id,branch_id,source_protocol,source_label,action_name,args_preview,created_at)
    VALUES (${id},${c.worldId},${c.branchId},'blueprint_verb',${m.bundle.title},${action},${preview},${Date.now()})`;
  return id;
}

function selectedIds(q: Invocation) {
  const ids = new Set(q.entityIds ?? []);
  if ("events" in q) {
    for (const e of q.events) if (e.entityId) ids.add(e.entityId);
  } else if (q.args && typeof q.args==="object" && "entityId" in q.args && typeof q.args.entityId==="string") {
    if (q.entityIds && !ids.has(q.args.entityId)) throw new Error("Verb target outside the selected entity slice");
    ids.add(q.args.entityId);
  }
  return [...ids];
}

async function povEntity(tx:TransactionSql,c:Cut,q:Invocation) {
  const seat=q.actorSeat;
  const prefix=/^(?:character|ensemble|understudy|player):/;
  if (prefix.test(seat)) return seat.replace(prefix,"");
  if (seat!=="owner") {
    // A grant ID identifies the request for approval and journaling. Only
    // its bound seat can read records, even when the verb names a peer.
    if (!/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(seat)) return seat;
    const [grant]=await tx`select seat_id,revoked_at from rpe_v5.rpe_mcp_grant
      where grant_id=${seat} and world_id=${c.worldId} and branch_id=${c.branchId} limit 1 for share`;
    if (!grant) return seat;
    if (grant.revoked_at!=null || !grant.seat_id)
      throw Object.assign(new Error("Verb not available to this viewer"),{status:403,code:"seat_forbidden"});
    return String(grant.seat_id).replace(prefix,"");
  }
  if (q.viewerMembrane?.povEntityId) return q.viewerMembrane.povEntityId;
  const [branch]=await tx`select active_pov_entity_id from rpe_v5.rpe_branch
    where world_id=${c.worldId} and branch_id=${c.branchId}`;
  return branch?.active_pov_entity_id ?? c.sceneFocalizerActorId;
}

async function execute(tx: TransactionSql, c: Cut, q: Invocation, all: BlueprintMount[], active: Active[], executor: BlueprintExecutor,
  root: {m:Active;verb:BlueprintVerbSpec} | undefined, dryRun: boolean, journal?: Journal) {
  const clockMs = q.clockMs ?? (await realityAt(tx,c))?.clockEpochMs;
  if (clockMs==null || !Number.isFinite(clockMs)) throw new Error("Missing world clock");
  const seed = q.seed ?? deriveDeterministicSeed(c.branchId,c.seq+1,"blueprint");
  const budget = new GuestBudget({ executor,seed,clockMs,signal:q.signal,limits:q.limits });
  const inspection=!!root && isInspection(root.verb);
  const hooks = inspection ? [] : orderHooks(active);
  const ids=selectedIds(q);
  const legacy=!!(root && !root.m.bundle.tables?.length) || hooks.some(h=>!h.m.bundle.tables?.length);
  const effects = new CascadeEffects(c,await loadSnapshot(tx,c,ids,legacy));
  const viewer:ViewerMembrane=root?.verb.audience==="pov_actor"
    ? {...q.viewerMembrane,veilState:"down",povEntityId:await povEntity(tx,c,q),
      audiences:q.viewerMembrane?.audiences.filter(a=>a==="pov_actor") ?? ["pov_actor"]}
    : q.viewerMembrane ?? {audiences:root ? [root.verb.audience] : ["gm_steward"],veilState:"open"};
  // Installation IDs are authorable. Compare the entire persisted definition
  // with its shipped JSON, including the module body, schemas and caller graph.
  const verified=new Map<BlueprintBundle,boolean>();
  function firstParty(bundle:BlueprintBundle) {
    if (!verified.has(bundle)) {
      const shipped=FIRST_PARTY_BLUEPRINT_MAP.get(bundle.id);
      const prior=PRIOR_SHIPPED_FIRST_PARTY_DIGESTS.get(bundle.id);
      verified.set(bundle,!!shipped && Bun.deepEquals(bundle,JSON.parse(JSON.stringify(shipped))) ||
        !!prior && prior.has(new Bun.CryptoHasher("sha256")
          .update(canonicalJson(JSON.parse(JSON.stringify(bundle)))).digest("hex")));
    }
    return verified.get(bundle)!;
  }
  const pov=root?.verb.audience==="pov_actor";
  if (pov) {
    const actor=viewer.povEntityId;
    if (!actor || q.viewerMembrane?.povEntityId && q.viewerMembrane.povEntityId!==actor ||
      !viewer.audiences.includes("pov_actor") || viewer.visibleEntityIds && !viewer.visibleEntityIds.includes(actor))
      throw Object.assign(new Error("Unavailable to this viewer"),{status:403,code:"seat_forbidden"});
    if ("args" in q && q.args && typeof q.args==="object")
      for (const field of ["actorId","actorEntityId","entityId","observerEntityId","senderEntityId","proposerEntityId"])
        if (Object.hasOwn(q.args,field) && Reflect.get(q.args,field)!==actor)
          throw Object.assign(new Error("Unavailable to this viewer"),{status:403,code:"seat_forbidden"});
  }
  const authorized=pov && q.expectedHeadSeq===c.seq && (q.viewerMembrane?.povEntityId===viewer.povEntityId ||
    "approvalRequestId" in q && !!q.approvalRequestId && !!("verb" in q && root?.verb.approvalPolicy==="owner_confirm"));
  const hookOrder:string[]=[];
  let current={blueprintId:"",hookOrVerb:""};
  const records=new RecordSession(tx,c,all,effects.edits,()=>budget.write(current));
  const kernel=new KernelCursors(records,effects.snapshot.entities,clockMs,budget);
  const calls: NonNullable<Delta["blueprintCalls"]> = [];
  const rolls: {sides:number;value:number}[] = [];
  const summaries: string[] = [];
  const task=q[deferred],pending:Deferred[]=[];
  const args = "args" in q ? q.args : task?.args ?? {};
  let output: unknown;
  function snapshot(m: Active,event?: BlueprintEvent,inputs=args) {
    if (m.bundle.tables?.length) return {granularity:m.granularity,sovereignty:c.sovereigntyProfile,args:inputs,event,viewer,povEntityId:viewer.povEntityId,
      state:{},asOfStateSeq:c.seq,asOfTurnSeq:c.asOfTurnSeq,realityId:c.realityId};
    const data = effects.snapshot;
    const ids = new Set([m.blueprintId,...m.bundle.dependencies ?? []]);
    const components = data.components.filter(v=>{
      if (!ids.has(v.blueprintId)) return false;
      if (!root || event) return true;
      const owner = active.find(p=>p.blueprintId===v.blueprintId)?.bundle;
      const field = owner?.components.find(d=>d.componentId===v.componentId)
        ?? owner?.relations.find(d=>d.relationId===v.componentId);
      return field && (!field.audiences || field.audiences.includes(root.verb.audience));
    });
    const state = Object.fromEntries(data.entities.map(e=>[e.entityId,Object.fromEntries(
      components.filter(v=>v.entityId===e.entityId && v.blueprintId===m.blueprintId).map(v=>[v.componentId,v.data]))]));
    return {...data,components,archetypes:data.archetypes.filter(a=>ids.has(a.blueprintId)),
      state,granularity:m.granularity,sovereignty:c.sovereigntyProfile,args:inputs,event};
  }

  async function call(m:Active,name:string,source:string,depth:number,inputs:unknown,event?:BlueprintEvent,
    verb?:BlueprintVerbSpec,nested?:Nested,caller?:{callerBlueprintId:string;callerVerb?:string},trustedChain=authorized):Promise<unknown> {
    const target={blueprintId:m.blueprintId,hookOrVerb:name};
    const selection=event?.data ?? inputs;
    const recordId=selection && typeof selection==="object" ?
      Reflect.get(selection,"targetRecordId") ?? Reflect.get(selection,"recordId") ?? Reflect.get(selection,"entityId") : undefined;
    const leave=budget.enter(target,String(recordId ?? event?.entityId ?? ""),depth,!!event);
    const previous=current;
    current=target;
    try {
      const trusted=!!verb && trustedChain && firstParty(m.bundle);
      const reading=!!verb && isInspection(verb);
      if (verb && !reading) await emit({phase:"onBeforeVerb",type:name,data:inputs},depth,nested);
      const rpc=cursorHost(m.bundle,name,records,budget,viewer,kernel,async(blueprintId,childVerb,child,run)=>{
        const provider=active.find(p=>p.blueprintId===blueprintId)?.bundle;
        const linked=trusted && !!provider && firstParty(provider);
        const audience=linked ? provider.verbs.find(v=>v.name===childVerb)?.audience ?? "pov_actor" :
          root?.verb.audience ?? "gm_steward";
        if (linked && audience!=="pov_actor" && audience!=="gm_steward") throw new Error("Invalid delegated audience");
        const next=verbAt(active,{...q,blueprintId,verb:childVerb,audience,args:child});
        if (blueprintId!==m.blueprintId && !next.verb.public) throw new Error("Private Blueprint verb");
        if (reading && !isInspection(next.verb)) throw new Error("An inspection cannot invoke a mutation");
        if (!dryRun && !isInspection(next.verb) && next.policy!=="auto") throw new Error("Nested action requires separate approval");
        // A hook ID must never stand in for a trusted verb name.
        return await call(next.m,childVerb,next.verb.handlerSource,depth+1,child,undefined,next.verb,run,
          {callerBlueprintId:m.blueprintId,callerVerb:verb?.name},linked);
      },trusted,reading);
      const input={...snapshot(m,event,inputs),...caller};
      const {envelope,rolls:draws,seed:drawSeed}=await budget.invoke(m.bundle,name,source,input,false,rpc,nested);
      calls.push({blueprintId:m.blueprintId,semver:m.semver,hookOrVerb:name,seed:drawSeed,envelope});
      if (verb && !compile(verb.outputSchema).check(envelope.output)) throw new TypeError("Invalid verb output");
      if (reading) {
        if (envelope.emitEvents?.length || envelope.componentWrites?.length || envelope.archetypeWrites?.length ||
          envelope.entityPatches?.length || envelope.authorityGrants?.length || envelope.portalModifiers?.length ||
          envelope.horizonUpdates?.length || envelope.salienceSignals?.length) throw new Error("Inspection returned changes");
        if (envelope.wordedSummary && (!pov || depth===1 && verb)) summaries.push(envelope.wordedSummary);
        return envelope.output;
      }
      for (const draw of draws) rolls.push(draw);
      for (const edits of [envelope.componentWrites,envelope.archetypeWrites,envelope.entityPatches,envelope.authorityGrants,
        envelope.portalModifiers,envelope.horizonUpdates]) if (edits) budget.write(target,edits.length);
      const deaths=effects.apply(m.bundle,envelope);
      if (envelope.wordedSummary && (!pov || depth===1 && verb)) summaries.push(envelope.wordedSummary);
      for (const entityId of deaths) await emit({type:"onEntityDeath",phase:"onEntityDeath",entityId},depth,nested);
      for (const next of envelope.emitEvents ?? []) await emit(next,depth,nested);
      if (verb) await emit({phase:"onAfterVerb",type:name,data:inputs},depth,nested);
      return !verb && (envelope.hasMore || envelope.remainingSteps) ? envelope : envelope.output;
    } finally {
      current=previous;
      leave();
    }
  }

  async function emit(event:BlueprintEvent,depth:number,nested?:Nested):Promise<void> {
    const posting = new Set<string>();
    const phases = event.phase ? [event.phase] : event.type==="onClockTick" ? ["onClockTick","onPeriodTick"] :
      ["onClockTick","onTurnClose","beforeEvent","onEvent","onBeforeVerb","onAfterVerb","onEntityDeath","onPeriodTick"].includes(event.type) ? [event.type] : ["beforeEvent","onEvent"];
    for (const phase of phases) for (const {m,h} of hooks) {
      if (event.blueprintId && event.blueprintId!==m.blueprintId) continue;
      if (h.event!==phase || (h.eventFilter && h.eventFilter!==event.type && h.eventFilter!==phase)) continue;
      const selected=task?.event===event;
      if (selected && (task.blueprintId!==m.blueprintId || task.semver!==m.semver || task.hookId!==h.hookId)) continue;
      const bindings=packV54(m.bundle).promiseBindings;
      const advisory=h.hookClass==="advisory" || (h.hookClass==null && phase!=="onBeforeVerb" && phase!=="onEntityDeath"
        && bindings?.some(b=>b.hookId===h.hookId && b.promiseKinds.includes("offscreen_character_beat")));
      if (selected && !advisory) throw new Error("Advisory hook definition changed");
      if (advisory && !selected) {
        if (event.scheduleId && (phase==="onClockTick" || phase==="onPeriodTick") && event.scheduleId!==h.scheduleId) continue;
        if (dryRun) continue;
        const key=JSON.stringify([m.blueprintId,h.hookId,event.entityId]);
        const ancestors=task?.ancestors ?? [];
        if (ancestors.includes(key) || ancestors.length>=64 || pending.length>=64) throw new Error("Advisory hook cycle or cascade limit");
        pending.push({blueprintId:m.blueprintId,semver:m.semver,hookId:h.hookId,event,ancestors:[...ancestors,key],args});
        continue;
      }
      if (phase==="onClockTick" || phase==="onPeriodTick") {
        if (event.scheduleId && event.scheduleId!==h.scheduleId) continue;
        if (!event.periodKey || !event.entityId || !h.scheduleId) throw new Error("A tick needs an entity, schedule and period");
        const key = {blueprintId:m.blueprintId,scheduleId:selected ? h.scheduleId+":"+h.hookId : h.scheduleId,entityId:event.entityId,periodKey:event.periodKey};
        const identity = JSON.stringify(key);
        if (!posting.has(identity)) {
          if (effects.ticks.has(identity) || await tickAt(tx,c,key)) continue;
          effects.ticks.set(identity,key);
          posting.add(identity);
        }
      }
      // The durable key covers the complete posting. Each continuation sees
      // staged writes and debits this same cascade's hook, query and fuel limits.
      let result:unknown;
      do {
        hookOrder.push(m.blueprintId+"."+h.hookId);
        result=await call(m,h.hookId,h.handlerSource,depth,args,event,undefined,nested);
      } while ((phase==="onClockTick" || phase==="onPeriodTick") && result && typeof result==="object" &&
        (Reflect.get(result,"hasMore")===true || Number(Reflect.get(result,"remainingSteps"))>0));
    }
  }

  if (root) output=await call(root.m,root.verb.name,root.verb.handlerSource,1,args,undefined,root.verb);
  if (pov && root) output=await outwardResult(output,viewer,records,budget,
    {blueprintId:root.m.blueprintId,hookOrVerb:root.verb.name});
  if ("events" in q) for (const event of q.events) await emit(event,0);
  if (task && !hooks.some(({m,h})=>m.blueprintId===task.blueprintId && m.semver===task.semver && h.hookId===task.hookId))
    throw new Error("Advisory hook no longer available");
  // NOTIFY is transactional. The listener cannot see an entry until the entire
  // owning transaction commits. Recovery uses the same firing ID and row lock.
  for (const [order,item] of pending.entries()) {
    const facts={item,order,actorSeat:q.actorSeat,takeId:q.takeId,beatIndex:q.beatIndex,pathEpoch:q.pathEpoch,
      literaryTurnSeq:q.literaryTurnSeq,entityIds:ids,realityId:c.realityId,clockMs,seed:String(seed),viewerMembrane:viewer};
    await tx`with queued as (insert into rpe_v5.rpe_system_firing_log
      (rule_id,world_id,branch_id,turn_seq,entity_id,trigger_facts,outcome,created_at)
      values('blueprint.hook.queued',${c.worldId},${c.branchId},${q.literaryTurnSeq ?? c.headTurnSeq},
        ${item.event.entityId ?? null},${json(tx,facts)},'blueprint.hook.queued',${Date.now()}) returning firing_id)
      select pg_notify(${advisoryChannel},firing_id::text) from queued limit 1`;
  }
  const hookCalls=hookOrder.length;
  const values = { args,output,bp:root ? { [root.m.blueprintId]:snapshot(root.m).state } : {} };
  const render = (template: string)=>worded(template,values,c,q.actorSeat,seed,root?.verb.audience);
  const wording = root?.verb.wordedReceiptTemplate;
  const wordedPreview = wording ? render(wording) : summaries.join("\n") || root?.verb.title || "";
  const wordedStep = root?.verb.wordedStepTemplate ? render(root.verb.wordedStepTemplate) : wordedPreview;
  const result = { ok:true as const,dryRun,output,wordedStep,wordedPreview,estimatedCascadeCalls:hookCalls,rolls,
    hookCalls,hookOrder,salienceSignals:effects.signals,
    beforeAfterDiff:{ before:{},after:{},entityLabels:{} } as {before:Delta;after:Delta;entityLabels:Record<string,string>},
    headSeq:c.seq,receiptId:undefined as string|undefined };
  if (inspection) {
    await tx.rollback();
    return result;
  }
  if (!calls.length) {
    if (dryRun) await tx.rollback();
    return result;
  }
  if (!root && !effects.hasChanges() && !kernel.hasChanges() && !rolls.length && !summaries.length && !journal) {
    if (dryRun) await tx.rollback();
    return result;
  }
  // Resolve declared links against the same frozen ledger and audience as the write.
  for (const d of effects.edits.values()) if (d.kind==="record" && d.value && !d.value.deleted) {
    const pack=active.find(m=>m.blueprintId===d.key.blueprint_id);
    const bindings=packV54(pack?.bundle).promiseBindings?.filter(b=>b.tableId===d.key.table_id && b.linkField) ?? [];
    for (const field of new Set(bindings.map(b=>b.linkField!))) {
      const id=(d.value.data_jsonb as Record<string,unknown>)[field];
      if (id==null) continue;
      if (typeof id!=="string") throw new RangeError("Invalid Story Promise link");
      const linked=await readPromise(tx,{worldId:c.worldId,branchId:c.branchId,asOfStateSeq:c.seq,realityId:c.realityId},id);
      if (!linked || ["dropped","superseded"].includes(linked.status) ||
          !bindings.some(b=>b.linkField===field && b.promiseKinds.includes(linked.kind)) ||
          pov && !linked.witnessSeatIds.some(s=>s.replace(/^(player|character|ensemble|understudy):/,"")===viewer.povEntityId))
        throw new RangeError("Choose a live Story Promise for this record");
    }
  }
  const op = root ? "blueprint.verb" : effects.ticks.size ? "blueprint.tick" : "blueprint.hook";
  await mutate(tx,{ ...q,expectedHeadSeq:c.seq,blueprintId:root?.m.blueprintId ?? calls[0].blueprintId,blueprintSemver:root?.m.semver ?? calls[0].semver },op,
    async (inner,cut,receiptId)=>{
      const {before,after,targetEntityIds,beforeAfterDiff} = await effects.project(inner,receiptId,clockMs);
      kernel.project(before,after,targetEntityIds);
      if (before.relations) beforeAfterDiff.before.relations=before.relations;
      if (after.relations) beforeAfterDiff.after.relations=after.relations;
      for (const revision of after.revisions ?? []) targetEntityIds.push(revision.entity.entityId);
      const touched = new Set(targetEntityIds);
      result.beforeAfterDiff = {...beforeAfterDiff,entityLabels:Object.fromEntries(effects.snapshot.entities
        .filter(e=>touched.has(e.entityId)).map(e=>[e.entityId,e.canonicalName]))};
      if (!dryRun) {
        result.headSeq = cut.seq;
        result.receiptId = receiptId;
        if (journal) after.journal = {...journal,result:pov ? {...result,
          beforeAfterDiff:{before:{},after:{},entityLabels:{}},
          salienceSignals:effects.signals.filter(s=>s.actorId===viewer.povEntityId)} : result};
      }
      after.blueprintCalls = calls;
      return {before,after,targetEntityIds:[...touched],clockMs,wordedSummary:wordedPreview || calls[0].hookOrVerb};
    },journal?.receiptId);
  if (root && result.receiptId) await writePressures(tx,q,result,all);
  // Only a settled mutation has a receipt. Keep the note in the same savepoint.
  if (result.receiptId && "verb" in q && q.noteForNextTurn) {
    const [staged]=await tx`insert into rpe_v5.rpe_branch_staged_adjustment
      (adjustment_id,world_id,branch_id,state_seq,receipt_id,worded_summary,include_in_next_turn,created_at)
      select receipt_id,world_id,branch_id,state_seq,receipt_id,worded_summary,true,created_at
      from rpe_v5.rpe_kernel_receipt where receipt_id=${result.receiptId} and world_id=${c.worldId} and branch_id=${c.branchId}
      returning adjustment_id`;
    if (!staged) throw new Error("Could not stage the change for the next turn.");
  }
  if (dryRun) await tx.rollback();
  if (pov) {
    result.beforeAfterDiff={before:{},after:{},entityLabels:{}};
    result.salienceSignals=result.salienceSignals.filter(s=>s.actorId===viewer.povEntityId);
  }
  return result;
}

export type BlueprintSuccess = Awaited<ReturnType<typeof execute>>;

async function cascade(sql: Database,q: Invocation,executor: BlueprintExecutor,journal?: Journal) {
  return atomic(sql,async tx=>{
    const c = await lockedCut(tx,q);
    const all=await mountsAt(tx,c);
    const active = all.filter((m):m is Active=>m.enabled && !!m.bundle);
    const root = "verb" in q ? verbAt(active,q) : undefined;
    const dryRun = !!q.dryRun || !!root && isInspection(root.verb) || (root?.policy==="preview_before_commit" && "verb" in q && !q.approved);
    if (!dryRun && root?.policy==="owner_confirm" && "verb" in q && !q[sandboxTrial]) {
      const requestId = await ownerRequest(tx,c,q,root.m);
      if (requestId) return {ok:false as const,pending:true as const,requestId};
    }
    try {
      return await tx.savepoint(sub=>execute(sub,c,q,all,active,executor,root,dryRun,journal));
    } catch (err) {
      const fault = budgetFault(err);
      if (!fault) {
        const cause=recordConflict(err);
        if (cause instanceof Error && !("rollbackConfirmed" in cause)) Object.assign(cause,{rollbackConfirmed:true});
        throw cause;
      }
      const m = active.find(v=>v.blueprintId===fault.blueprintId);
      if (!dryRun && q.pauseOnFault && m?.bundle.hooks.some(h=>h.hookId===fault.hookOrVerb)) {
        await configureBlueprint(tx,{...q,blueprintId:m.blueprintId,config:{
          pausedHooks:[...new Set([...m.pausedHooks,fault.hookOrVerb])],
        }});
      }
      return {ok:false as const,fault};
    }
  });
}

export function invokeBlueprintVerb(sql: Database,q: BlueprintInvocation,executor: BlueprintExecutor,journal?: Journal) {
  return cascade(sql,q,executor,journal);
}
export function runBlueprintHooks(sql: Database,q: HookInvocation,executor: BlueprintExecutor) {
  return cascade(sql,q,executor);
}

export async function runAdvisoryHook(sql:Database,firingId:string,executor:BlueprintExecutor,
  onSuccess:(tx:TransactionSql,scope:{worldId:string;branchId:string},result:BlueprintSuccess)=>Promise<void>) {
  await atomic(sql,async tx=>{
    const [row]=await tx`select * from rpe_v5.rpe_system_firing_log where firing_id=${firingId}
      and rule_id='blueprint.hook.queued' and outcome='blueprint.hook.queued' limit 1 for update`;
    if (!row) return;
    const {item,seed,...request}=row.trigger_facts as HookInvocation & {item:Deferred;seed:string};
    const scope={worldId:String(row.world_id),branchId:String(row.branch_id)};
    const key="hook:"+item.blueprintId+":"+item.hookId;
    let outcome="blueprint.hook.advisory_settled";
    let reason:string|undefined;
    try {
      await tx.savepoint(async sub=>{
        const q={...request,...scope,seed:BigInt(seed),events:[item.event],[deferred]:item};
        const cut=await lockedCut(sub,q);
        if (q.takeId && q.literaryTurnSeq!=null) {
          const [active]=await sub`select 1 from rpe_v5.rpe_chronicle_turn where world_id=${scope.worldId}
            and branch_id=${scope.branchId} and turn_seq=${q.literaryTurnSeq} and active_take_id=${q.takeId}
            and (${q.pathEpoch ?? null}::int is null or path_epoch=${q.pathEpoch ?? null}) limit 1`;
          if (!active) {outcome="settlement.epoch_aborted";return;}
        }
        const [mount]=await mountsAt(sub,cut,item.blueprintId);
        const meta=packV54(mount?.bundle);
        if (item.event.entityId && (meta.promiseBindings?.some(b=>b.hookId===item.hookId) ||
            meta.periodSchedules?.some(s=>s.scheduleId===item.event.scheduleId && s.entitySelector==="owner"))) {
          const [busy]=await sub`select 1 from rpe_v5.rpe_structural_claim_lease where world_id=${scope.worldId}
            and branch_id=${scope.branchId} and claim_key=${"actor:"+item.event.entityId}
            and holder_stage='live_turn' and expires_at>${Date.now()} limit 1`;
          if (busy) {outcome="blueprint.hook.advisory_yielded";return;}
        }
        const result=await runBlueprintHooks(sub,q,executor);
        if (!result.ok) throw new Error(result.fault?.limitKind ?? "Advisory hook refused");
        await onSuccess(sub,scope,result);
      });
    } catch (error) {
      outcome="blueprint.hook.advisory_fault";
      reason=error instanceof Error ? error.name : "Error";
      flightLog.warn({...scope,area:"runtime",event:outcome,turnSeq:Number(row.turn_seq),message:"Advisory hook failed",
        data:{firingId,blueprintId:item.blueprintId,hookId:item.hookId,reason}});
    }
    await tx`update rpe_v5.rpe_system_firing_log set rule_id=${key},outcome=${outcome},
      trigger_facts=${json(tx,{hookId:item.hookId,blueprintId:item.blueprintId,semver:item.semver,
        event:item.event.type,takeId:request.takeId,reason})} where firing_id=${firingId}`;
  });
}
