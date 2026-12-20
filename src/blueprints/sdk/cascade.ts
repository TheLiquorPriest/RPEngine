// CORE §§1.3, 9.1, API ch. 7. One locked cut, VM budget, savepoint and
// causal receipt across the root verb and the complete event tree.
import { compile } from "@earendil-works/pi-schema";
import type { TransactionSql } from "postgres";
import { BlueprintFault } from "../../supervisor";
import { atomic, json, realityAt, type Cut, type Database } from "../../kernel/cow/read";
import { mutate } from "../../kernel/cow/write";
import type { Delta } from "../../kernel/cow/projections";
import { deriveDeterministicSeed } from "../../kernel/sovereignty/prng";
import type { BlueprintAudience } from "../viewspec";
import { CascadeEffects, worded } from "./effects";
import { budgetFault, GuestBudget, topologicalRanks, type BlueprintExecutor } from "./runtime";
import type { BlueprintBundle, BlueprintEvent, BlueprintVerbSpec } from "./schema";
import { configureBlueprint, loadSnapshot, lockedCut, mountsAt, tickAt, type BlueprintMount, type BlueprintWrite } from "./store";

export interface CascadeOptions extends BlueprintWrite {
  seed?: bigint;
  clockMs?: number;
  entityIds?: string[];
  dryRun?: boolean;
  pauseOnFault?: boolean;
}
export const sandboxTrial = Symbol("sandboxTrial");
export interface BlueprintInvocation extends CascadeOptions {
  [sandboxTrial]?: true;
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

async function execute(tx: TransactionSql, c: Cut, q: Invocation, active: Active[], executor: BlueprintExecutor,
  root: {m:Active;verb:BlueprintVerbSpec} | undefined, dryRun: boolean, journal?: Journal) {
  const clockMs = q.clockMs ?? (await realityAt(tx,c))?.clockEpochMs;
  if (clockMs==null || !Number.isFinite(clockMs)) throw new Error("Missing world clock");
  const seed = q.seed ?? deriveDeterministicSeed(c.branchId,c.seq+1,"blueprint");
  const budget = new GuestBudget({ executor,seed,clockMs,signal:q.signal });
  const effects = new CascadeEffects(c,await loadSnapshot(tx,c,selectedIds(q)));
  const hooks = orderHooks(active);
  const calls: NonNullable<Delta["blueprintCalls"]> = [];
  const rolls: {sides:number;value:number}[] = [];
  const summaries: string[] = [];
  const args = "args" in q ? q.args : {};
  let hookCalls = 0;
  let output: unknown;
  function snapshot(m: Active,event?: BlueprintEvent) {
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
      state,granularity:m.granularity,sovereignty:c.sovereigntyProfile,args,event};
  }

  async function call(m: Active,name: string,source: string,depth: number,event?: BlueprintEvent) {
    const {envelope,rolls:draws,seed:drawSeed} = await budget.invoke(m.bundle,name,source,snapshot(m,event));
    calls.push({blueprintId:m.blueprintId,semver:m.semver,hookOrVerb:name,seed:drawSeed,envelope});
    if (event===undefined && root) {
      output = envelope.output;
      if (!compile(root.verb.outputSchema).check(output)) throw new TypeError("Invalid verb output");
    }
    for (const draw of draws) rolls.push(draw);
    effects.apply(m.bundle,envelope);
    if (envelope.wordedSummary) summaries.push(envelope.wordedSummary);
    for (const next of envelope.emitEvents ?? []) await emit(next,depth+1);
  }

  async function emit(event: BlueprintEvent,depth: number) {
    const posting = new Set<string>();
    const phases = event.phase ? [event.phase] :
      ["onClockTick","onTurnClose","beforeEvent","onEvent"].includes(event.type) ? [event.type] : ["beforeEvent","onEvent"];
    for (const phase of phases) for (const {m,h} of hooks) {
      if (h.event!==phase || (h.eventFilter && h.eventFilter!==event.type)) continue;
      if (phase==="onClockTick") {
        if (event.scheduleId && event.scheduleId!==h.scheduleId) continue;
        if (!event.periodKey || !event.entityId || !h.scheduleId) throw new Error("A tick needs an entity, schedule and period");
        const key = {blueprintId:m.blueprintId,scheduleId:h.scheduleId,entityId:event.entityId,periodKey:event.periodKey};
        const identity = JSON.stringify(key);
        if (!posting.has(identity)) {
          if (effects.ticks.has(identity) || await tickAt(tx,c,key)) continue;
          effects.ticks.set(identity,key);
          posting.add(identity);
        }
      }
      if (depth>4 || ++hookCalls>64) throw new BlueprintFault({
        blueprintId:m.blueprintId,hookOrVerb:h.hookId,seed,source:h.handlerSource,worldClockMs:clockMs!,
      },"cascade_budget");
      await call(m,h.hookId,h.handlerSource,depth,event);
    }
  }

  if (root) await call(root.m,root.verb.name,root.verb.handlerSource,0);
  if ("events" in q) for (const event of q.events) await emit(event,1);
  const values = { args,output,bp:root ? { [root.m.blueprintId]:snapshot(root.m).state } : {} };
  const render = (template: string)=>worded(template,values,c,q.actorSeat,seed,root?.verb.audience);
  const wording = root?.verb.wordedReceiptTemplate;
  const wordedPreview = wording ? render(wording) : summaries.join("\n") || root?.verb.title || "";
  const wordedStep = root?.verb.wordedStepTemplate ? render(root.verb.wordedStepTemplate) : wordedPreview;
  const result = { ok:true as const,dryRun,output,wordedStep,wordedPreview,estimatedCascadeCalls:hookCalls,rolls,
    hookCalls,hookOrder:calls.slice(root ? 1 : 0).map(d=>d.blueprintId+"."+d.hookOrVerb),salienceSignals:effects.signals,
    beforeAfterDiff:{ before:{},after:{},entityLabels:{} } as {before:Delta;after:Delta;entityLabels:Record<string,string>},
    headSeq:c.seq,receiptId:undefined as string|undefined };
  if (!calls.length) {
    if (dryRun) await tx.rollback();
    return result;
  }
  const op = root ? "blueprint.verb" : effects.ticks.size ? "blueprint.tick" : "blueprint.hook";
  await mutate(tx,{ ...q,expectedHeadSeq:c.seq,blueprintId:calls[0].blueprintId,blueprintSemver:calls[0].semver },op,
    async (inner,cut,receiptId)=>{
      const {before,after,targetEntityIds,beforeAfterDiff} = await effects.project(inner,receiptId,clockMs);
      const touched = new Set(targetEntityIds);
      result.beforeAfterDiff = {...beforeAfterDiff,entityLabels:Object.fromEntries(effects.snapshot.entities
        .filter(e=>touched.has(e.entityId)).map(e=>[e.entityId,e.canonicalName]))};
      if (!dryRun) {
        result.headSeq = cut.seq;
        result.receiptId = receiptId;
        if (journal) after.journal = {...journal,result};
      }
      after.blueprintCalls = calls;
      return {before,after,targetEntityIds,clockMs,wordedSummary:wordedPreview || calls[0].hookOrVerb};
    },journal?.receiptId);
  if (dryRun) await tx.rollback();
  return result;
}

export type BlueprintSuccess = Awaited<ReturnType<typeof execute>>;

async function cascade(sql: Database,q: Invocation,executor: BlueprintExecutor,journal?: Journal) {
  return atomic(sql,async tx=>{
    const c = await lockedCut(tx,q);
    const active = (await mountsAt(tx,c)).filter((m):m is Active=>m.enabled && !!m.bundle);
    const root = "verb" in q ? verbAt(active,q) : undefined;
    const dryRun = !!q.dryRun || (root?.policy==="preview_before_commit" && "verb" in q && !q.approved);
    if (!dryRun && root?.policy==="owner_confirm" && "verb" in q && !q[sandboxTrial]) {
      const requestId = await ownerRequest(tx,c,q,root.m);
      if (requestId) return {ok:false as const,pending:true as const,requestId};
    }
    try {
      return await tx.savepoint(sub=>execute(sub,c,q,active,executor,root,dryRun,journal));
    } catch (err) {
      const fault = budgetFault(err);
      if (!fault) throw err;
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
