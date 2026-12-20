// CORE §9.1 and API ch. 7. Walk living heads once, never replay closed turns.
// Preview and commit use the same ordered traversal, seed and override semantics.
import type { TransactionSql } from "postgres";
import { atomic, effective, realityAt, type Cut, type Database } from "../../kernel/cow/read";
import type { BlueprintDelta } from "../../kernel/cow/projections";
import { deriveDeterministicSeed } from "../../kernel/sovereignty/prng";
import { validateBlueprintBundle } from "../forge/validate";
import { GuestBudget, topologicalRanks, type BlueprintExecutor } from "../sdk/runtime";
import type { BlueprintBundle } from "../sdk/schema";
import { archetypeDelta, componentCursor, componentDelta, componentsAt, lockedCut, mountDelta, mountsAt,
  persistDeltas, type BlueprintWrite, type BlueprintComponent } from "../sdk/store";

export interface EvolutionRequest extends BlueprintWrite {
  bundle: BlueprintBundle;
  entityOverrides?: Record<string,Record<string,unknown>>;
  seed?: bigint;
}
interface EntityDiff {
  entityId: string; realityId: string;
  before: Record<string,unknown>; after: Record<string,unknown>;
}

async function* livingHeads(tx: TransactionSql,c: Cut,blueprintId: string) {
  let cursor: string[] | undefined;
  let group: BlueprintComponent[] = [];
  for (;;) {
    const page = await componentsAt(tx,c,{ blueprintId,allRealities:true,cursor });
    if (!page.length) break;
    const ids = [...new Set(page.map(p=>p.entityId))];
    const rows = await tx`SELECT reality_id,entity_id FROM (${effective(tx,c,true)}) heads
      WHERE NOT deleted AND entity_id=ANY(${ids}::text[]) AND (reality_id,entity_id) IN
        (SELECT * FROM unnest(${page.map(p=>p.realityId)}::text[],${page.map(p=>p.entityId)}::text[]))
      LIMIT ${page.length}`;
    const live = new Set(rows.map(r=>JSON.stringify([r.reality_id,r.entity_id])));
    for (const item of page) {
      if (!live.has(JSON.stringify([item.realityId,item.entityId]))) continue;
      if (group.length && (item.entityId!==group[0].entityId || item.realityId!==group[0].realityId)) {
        yield group;
        group = [];
      }
      group.push(item);
    }
    if (page.length<200) break;
    cursor = componentCursor(page[page.length-1]);
  }
  if (group.length) yield group;
}

async function plan(tx: TransactionSql,q: EvolutionRequest,executor: BlueprintExecutor) {
  const c = await lockedCut(tx,q);
  const all = await mountsAt(tx,c), b = q.bundle;
  const old = all.find(m=>m.blueprintId===b.id);
  if (!old?.bundle) throw new Error("Blueprint is not mounted");
  await validateBlueprintBundle(b,executor,all.flatMap(m=>m.bundle ? [m.bundle] : []),q.signal);
  topologicalRanks(all.flatMap(m=>m.enabled && m.bundle ? [m===old ? b : m.bundle] : []));
  if (Bun.semver.order(b.semver,old.semver)<=0) throw new RangeError("A rule amendment must move forward");
  const vOld = old.semver, vNew = b.semver;
  const seed = q.seed ?? deriveDeterministicSeed(c.branchId,c.seq+1,b.id);
  const budgets = new Map<string,GuestBudget>();
  const overrides = new Map(Object.entries(q.entityOverrides ?? {}));
  const diffs: EntityDiff[] = [];
  const edits: BlueprintDelta[] = [];
  let bytes = 0;
  for await (const rows of livingHeads(tx,c,b.id)) {
    q.signal?.throwIfAborted();
    const {entityId,realityId} = rows[0];
    if (rows.some(r=>r.semver!==vOld)) throw new Error("Unexpected head component version");
    const before = Object.fromEntries(rows.map(v=>[v.componentId,v.data]));
    let evolved: unknown = before;
    if (b.evolveState) {
      let budget = budgets.get(realityId);
      if (!budget) {
        const reality = await realityAt(tx,{...c,realityId});
        if (!reality) throw new Error("Unknown component reality");
        budget = new GuestBudget({executor,seed,clockMs:reality.clockEpochMs,signal:q.signal});
        budgets.set(realityId,budget);
      }
      const result = await budget.invoke(b,"evolveState",b.evolveState,{
        args:{entityComponents:before,vOld,vNew},state:before,entityId,realityId,
        granularity:old.granularity,sovereignty:c.sovereigntyProfile,
      },true);
      evolved = result.envelope.output;
    }
    if (!evolved || typeof evolved!=="object" || Array.isArray(evolved)) throw new TypeError("Invalid evolved components");
    const key = overrides.has(realityId+":"+entityId) ? realityId+":"+entityId : entityId;
    const after: Record<string,unknown> = {...evolved,...overrides.get(key)};
    overrides.delete(key);
    if (rows.some(r=>!Object.hasOwn(after,r.componentId))) throw new TypeError("Amendment dropped a live component");
    for (const [id,value] of Object.entries(after)) edits.push(componentDelta(b,{...c,realityId},entityId,id,value));
    const diff = { entityId,realityId,before,after };
    bytes += Buffer.byteLength(JSON.stringify(diff));
    if (bytes>4194304) throw new RangeError("Rule amendment exceeds the receipt budget");
    diffs.push(diff);
  }
  if (overrides.size) throw new Error("No live head for entity override");
  const next = {...old,bundle:b,semver:vNew,pausedHooks:old.pausedHooks.filter(id=>b.hooks.some(h=>h.hookId===id)),
    verbApprovalPolicies:Object.fromEntries(Object.entries(old.verbApprovalPolicies).filter(([id])=>b.verbs.some(v=>v.name===id)))};
  edits.push(mountDelta(next,c.seq+1),...b.archetypes.map(a=>archetypeDelta(b,a)));
  return { c,edits,preview:{blueprintId:b.id,vOld,vNew,diffs,frozenThroughTurnSeq:c.seq,expectedHeadSeq:c.seq} };
}

export function previewBlueprintEvolution(sql: Database,q: EvolutionRequest,executor: BlueprintExecutor) {
  return atomic(sql,async tx=>(await plan(tx,q,executor)).preview);
}

export function commitBlueprintEvolution(sql: Database,q: EvolutionRequest & {expectedHeadSeq:number},executor: BlueprintExecutor) {
  return atomic(sql,async tx=>{
    const {c,edits,preview} = await plan(tx,q,executor);
    const result = await persistDeltas(tx,c,q,q.bundle,"blueprint.evolve",edits);
    return {...preview,...result};
  });
}
