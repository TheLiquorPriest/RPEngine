// CORE §9.1 and API ch. 7. Walk living heads once, never replay closed turns.
// Preview and commit use the same ordered traversal, seed and override semantics.
import type { TransactionSql } from "postgres";
import { atomic, effective, realityAt, type Cut, type Database } from "../../kernel/cow/read";
import { HeadSeqConflictError } from "../../kernel/cow/write";
import type { BlueprintDelta } from "../../kernel/cow/projections";
import { deriveDeterministicSeed } from "../../kernel/sovereignty/prng";
import { validateBlueprintBundle } from "../forge/validate";
import { GuestBudget, topologicalRanks, type BlueprintExecutor } from "../sdk/runtime";
import type { BlueprintBundle } from "../sdk/schema";
import { archetypeDelta, componentCursor, componentDelta, componentsAt, lockedCut, mountDelta, mountsAt,
  persistDeltas, planMount, type BlueprintWrite, type BlueprintComponent } from "../sdk/store";

export interface EvolutionRequest extends BlueprintWrite {
  bundle: BlueprintBundle;
  oldVersion?: string;
  entityOverrides?: Record<string,Record<string,unknown>>;
  fieldOverrides?: {entityId:string;field:string;value:unknown}[];
  seed?: bigint;
}
interface EntityDiff {
  entityId: string; entityLabel: string; realityId: string;
  before: Record<string,unknown>; after: Record<string,unknown>;
}

async function* livingHeads(tx: TransactionSql,c: Cut,blueprintId: string) {
  let cursor: string[] | undefined;
  let group: (BlueprintComponent & {entityLabel:string})[] = [];
  for (;;) {
    const page = await componentsAt(tx,c,{ blueprintId,allRealities:true,cursor });
    if (!page.length) break;
    const ids = [...new Set(page.map(p=>p.entityId))];
    const rows = await tx`SELECT reality_id,entity_id,canonical_name FROM (${effective(tx,c,true)}) heads
      WHERE NOT deleted AND entity_id=ANY(${ids}::text[]) AND (reality_id,entity_id) IN
        (SELECT * FROM unnest(${page.map(p=>p.realityId)}::text[],${page.map(p=>p.entityId)}::text[]))
      LIMIT ${page.length}`;
    const live = new Map(rows.map(r=>[JSON.stringify([r.reality_id,r.entity_id]),String(r.canonical_name)]));
    for (const item of page) {
      const entityLabel = live.get(JSON.stringify([item.realityId,item.entityId]));
      if (!entityLabel) continue;
      if (group.length && (item.entityId!==group[0].entityId || item.realityId!==group[0].realityId)) {
        yield group;
        group = [];
      }
      group.push({...item,entityLabel});
    }
    if (page.length<200) break;
    cursor = componentCursor(page[page.length-1]);
  }
  if (group.length) yield group;
}

type Data = Record<string,unknown>;
const record = (value:unknown):value is Data => !!value && typeof value==="object" && !Array.isArray(value);

// A field is local to its component. Qualify duplicate names so the preview
// and the subsequent override always point to the same property.
export function changedFields(before:Data,after:Data) {
  const rows:{componentId:string;field:string;key?:string;before:unknown;after:unknown}[]=[];
  const counts=new Map<string,number>();
  for (const componentId of new Set([...Object.keys(before),...Object.keys(after)])) {
    const a=before[componentId],b=after[componentId];
    if (Bun.deepEquals(a,b)) continue;
    if ((a===undefined || record(a)) && (b===undefined || record(b))) {
      for (const key of new Set([...Object.keys(a ?? {}),...Object.keys(b ?? {})])) {
        if (Bun.deepEquals(a?.[key],b?.[key])) continue;
        rows.push({componentId,field:key,key,before:a?.[key],after:b?.[key]});
        counts.set(key,(counts.get(key) ?? 0)+1);
      }
    } else rows.push({componentId,field:componentId,before:a,after:b});
  }
  for (const row of rows) if (row.key && (counts.get(row.key)!>1 || Object.hasOwn(after,row.key)))
    row.field=row.componentId+"."+row.key;
  return rows;
}

export const blueprintLabel = (name:string)=>name.replace(/([a-z0-9])([A-Z])/g,"$1 $2").replace(/[_.-]+/g," ").replace(/^./,c=>c.toUpperCase());
export function blueprintValue(value:unknown,depth=0):string|number {
  if (value==null || value==="") return "None";
  if (typeof value==="number") return value;
  if (typeof value==="boolean") return value ? "Yes" : "No";
  if (typeof value==="string") return /^[a-z][\w-]*$/.test(value) && /_|[a-z][A-Z]/.test(value) ? blueprintLabel(value) : value;
  if (typeof value!=="object") return String(value);
  if ("kind" in value) {
    if (value.kind==="vague" && "prose" in value && typeof value.prose==="string") return value.prose;
    if (value.kind==="exact" && "value" in value && "unit" in value) return value.value+" "+value.unit;
  }
  const list=Array.isArray(value);
  const keys=list ? [] : Object.keys(value);
  const size=list ? value.length : keys.length;
  if (!size) return "None";
  if (depth>=2) return size+(list ? size===1 ? " item" : " items" : size===1 ? " field" : " fields");
  const parts=list ? value.slice(0,3).map(v=>blueprintValue(v,depth+1)) :
    keys.slice(0,3).map(k=>blueprintLabel(k)+" "+blueprintValue(Reflect.get(value,k),depth+1));
  return parts.join(" · ")+(size>3 ? " and "+(size-3)+" more" : "");
}

function applyFields(before:Data,after:Data,edits:NonNullable<EvolutionRequest["fieldOverrides"]>) {
  const fields=new Map(changedFields(before,after).map(r=>[r.field,r]));
  for (const {field,value} of edits) {
    const row=fields.get(field);
    if (!row) {
      if (!Object.hasOwn(after,field)) throw new TypeError("Invalid amendment field");
      after[field]=overrideValue(after[field],value);
      continue;
    }
    fields.delete(field);
    // Studio sends every field for an edited entity. A displayed summary must
    // never replace the record, amount or list it describes.
    if (value===blueprintValue(row.after)) continue;
    const {componentId,key}=row;
    const choice=overrideValue(row.after,value);
    if (key===undefined) after[componentId]=choice;
    else after[componentId]={...after[componentId] as Data,[key]:choice};
  }
}

function overrideValue(current:unknown,value:unknown) {
  if (typeof current==="boolean" && (value==="Yes" || value==="No")) return value==="Yes";
  if (typeof current==="object" && typeof value==="string" && /^[\[{]/.test(value)) {
    try { return JSON.parse(value); } catch { throw new TypeError("Invalid amendment value"); }
  }
  return value;
}

async function plan(tx: TransactionSql,q: EvolutionRequest,executor: BlueprintExecutor) {
  const c = await lockedCut(tx,q);
  const all = await mountsAt(tx,c), b = q.bundle;
  const old = all.find(m=>m.blueprintId===b.id);
  const vOld = old?.bundle ? old.semver : "unmounted", vNew = b.semver;
  if (q.oldVersion!=null && q.oldVersion!==vOld) throw new HeadSeqConflictError(c.seq);
  const diffs: EntityDiff[] = [];
  const preview = {blueprintId:b.id,vOld,vNew,diffs,frozenThroughTurnSeq:c.seq,closedTurnsFrozenThrough:c.seq,expectedHeadSeq:c.seq};
  if (!old?.bundle) {
    if (Object.keys(q.entityOverrides ?? {}).length || q.fieldOverrides?.length) throw new Error("Cannot override an unmounted rule");
    return {c,edits:await planMount(c,all,q,executor),preview};
  }
  await validateBlueprintBundle(b,executor,all.flatMap(m=>m.bundle ? [m.bundle] : []),q.signal);
  topologicalRanks(all.flatMap(m=>m.enabled && m.bundle ? [m===old ? b : m.bundle] : []));
  if (Bun.semver.order(b.semver,old.semver)<=0) throw new RangeError("A rule amendment must move forward");
  const seed = q.seed ?? deriveDeterministicSeed(c.branchId,c.seq+1,b.id);
  const budgets = new Map<string,GuestBudget>();
  const overrides = new Map(Object.entries(q.entityOverrides ?? {}));
  const fields = Map.groupBy(q.fieldOverrides ?? [],o=>o.entityId);
  const edits: BlueprintDelta[] = [];
  let bytes = 0;
  for await (const rows of livingHeads(tx,c,b.id)) {
    q.signal?.throwIfAborted();
    const {entityId,realityId,entityLabel} = rows[0];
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
    const fieldKey = fields.has(realityId+":"+entityId) ? realityId+":"+entityId : entityId;
    if (fields.has(fieldKey)) {
      applyFields(before,after,fields.get(fieldKey)!);
      fields.delete(fieldKey);
    }
    if (rows.some(r=>!Object.hasOwn(after,r.componentId))) throw new TypeError("Amendment dropped a live component");
    for (const [id,value] of Object.entries(after)) edits.push(componentDelta(b,{...c,realityId},entityId,id,value));
    const diff = { entityId,entityLabel,realityId,before,after };
    bytes += Buffer.byteLength(JSON.stringify(diff));
    if (bytes>4194304) throw new RangeError("Rule amendment exceeds the receipt budget");
    diffs.push(diff);
  }
  if (overrides.size || fields.size) throw new Error("Invalid override for an entity without a live head");
  const next = {...old,bundle:b,semver:vNew,pausedHooks:old.pausedHooks.filter(id=>b.hooks.some(h=>h.hookId===id)),
    pausedVerbs:old.pausedVerbs.filter(id=>b.verbs.some(v=>v.name===id)),
    verbApprovalPolicies:Object.fromEntries(Object.entries(old.verbApprovalPolicies).filter(([id])=>b.verbs.some(v=>v.name===id)))};
  edits.push(mountDelta(next,c.seq+1),...b.archetypes.map(a=>archetypeDelta(b,a)));
  return { c,edits,preview };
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
