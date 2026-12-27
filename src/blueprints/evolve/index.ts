// CORE §9.1 and API ch. 7. Walk living heads once, never replay closed turns.
// Preview and commit use the same ordered traversal, seed and override semantics.
import type { TransactionSql } from "postgres";
import { atomic, effective, realityAt, type Cut, type Database } from "../../kernel/cow/read";
import { HeadSeqConflictError } from "../../kernel/cow/write";
import { blueprintRows, type BlueprintDelta } from "../../kernel/cow/projections";
import { deriveDeterministicSeed } from "../../kernel/sovereignty/prng";
import { validateBlueprintBundle } from "../forge/validate";
import { GuestBudget, topologicalRanks, type BlueprintExecutor } from "../sdk/runtime";
import { RecordSession, recordConflict, recordDelta, recordEditKey, recordValidator, retainLiveRefs } from "../sdk/records";
import { defineBlueprint, type BlueprintDefinition } from "../sdk/schema";
import { archetypeDelta, componentCursor, componentDelta, componentsAt, lockedCut, mountDelta, mountsAt,
  persistDeltas, planMount, type BlueprintWrite, type BlueprintComponent } from "../sdk/store";

export interface EvolutionRequest extends BlueprintWrite {
  bundle: BlueprintDefinition;
  oldVersion?: string;
  entityOverrides?: Record<string,Record<string,unknown>>;
  fieldOverrides?: {entityId:string;field:string;value:unknown}[];
  seed?: bigint;
  diffCursor?: string;
  diffLimit?: number;
}
interface EntityDiff {
  entityId: string; entityLabel: string; tableId?:string; realityId: string;
  before: Record<string,unknown>; after: Record<string,unknown>;
}

async function* livingHeads(tx:TransactionSql,c:Cut,blueprintId:string,exclude:string[]) {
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
      if (exclude.includes(item.componentId)) continue;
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

// The branch lock is held for the walk. Editing a record cannot move its
// (reality, table, record) key, so later pages never revisit an evolved row.
async function* tablePages(tx:TransactionSql,c:Cut,blueprintId:string,tableId:string) {
  let cursor:string[]|undefined;
  for (;;) {
    const page=await tx`WITH candidates AS (SELECT reality_id,record_id,data_jsonb FROM
        (${blueprintRows(tx,c,"record",{blueprintId,componentId:tableId,allRealities:true})}) records
      ${cursor ? tx`WHERE (reality_id,record_id)>(${cursor[0]},${cursor[1]})` : tx``}
      ORDER BY reality_id,record_id LIMIT 50), sized AS (
        SELECT *,sum(octet_length(data_jsonb::text)) OVER (ORDER BY reality_id,record_id) AS bytes FROM candidates
      ) SELECT reality_id,record_id,bytes,CASE WHEN bytes<=4194304 THEN data_jsonb END AS data_jsonb
        FROM sized ORDER BY reality_id,record_id LIMIT 50`;
    if (!page.length) return;
    const batch=page.filter(row=>Number(row.bytes)<=4194304);
    if (!batch.length) throw new RangeError("A record exceeds the kernel batch budget");
    yield batch;
    if (batch.length===page.length && page.length<50) return;
    cursor=[batch[batch.length-1].reality_id,batch[batch.length-1].record_id];
  }
}

async function plan(tx: TransactionSql,q: EvolutionRequest,executor: BlueprintExecutor) {
  const c = await lockedCut(tx,q);
  const all = await mountsAt(tx,c), b = defineBlueprint(q.bundle);
  const old = all.find(m=>m.blueprintId===b.id);
  const vOld = old?.bundle ? old.semver : "unmounted", vNew = b.semver;
  if (q.oldVersion!=null && q.oldVersion!==vOld) throw new HeadSeqConflictError(c.seq);
  const diffs: EntityDiff[] = [];
  const preview = {blueprintId:b.id,vOld,vNew,diffs,frozenThroughTurnSeq:c.asOfTurnSeq,closedTurnsFrozenThrough:c.asOfTurnSeq,
    expectedHeadSeq:c.seq,totalDiffs:0,nextCursor:null as string|null,batches:0};
  const limit=q.diffLimit ?? 50;
  if (!Number.isSafeInteger(limit) || limit<1 || limit>50) throw new RangeError("Invalid amendment page");
  let started=!q.diffCursor,last:string|undefined,bytes=0;
  function include(diff:EntityDiff) {
    const id=Buffer.from(JSON.stringify([c.seq,b.id,vNew,diff.realityId,diff.tableId,diff.entityId])).toString("base64url");
    preview.totalDiffs++;
    if (!started) {started=id===q.diffCursor;return;}
    if (preview.nextCursor) return;
    bytes+=Buffer.byteLength(JSON.stringify(diff));
    if (diffs.length===limit || diffs.length && bytes>262144) {preview.nextCursor=last!;return;}
    diffs.push(diff);
    last=id;
  }
  if (!old?.bundle) {
    if (Object.keys(q.entityOverrides ?? {}).length || q.fieldOverrides?.length) throw new Error("Cannot override an unmounted rule");
    const edits=await planMount(c,all,q,executor);
    return {result:await persistDeltas(tx,c,q,b,"blueprint.evolve",edits),preview};
  }
  await validateBlueprintBundle(b,executor,all.flatMap(m=>m.enabled && m.bundle ? [m.bundle] : []),q.signal);
  topologicalRanks(all.flatMap(m=>m.enabled && m.bundle ? [m===old ? b : m.bundle] : []));
  if (Bun.semver.order(b.semver,old.semver)<=0) throw new RangeError("A rule amendment must move forward");
  const seed = q.seed ?? deriveDeterministicSeed(c.branchId,c.seq+1,b.id);
  let clock:{realityId:string;clockMs:number}|undefined;
  async function guest(realityId:string,key:string) {
    if (clock?.realityId!==realityId) {
      const reality=await realityAt(tx,{...c,realityId});
      if (!reality) throw new Error("Unknown record reality");
      clock={realityId,clockMs:reality.clockEpochMs};
    }
    return new GuestBudget({executor,seed:deriveDeterministicSeed(String(seed),0,JSON.stringify([realityId,key])),
      clockMs:clock.clockMs,signal:q.signal});
  }
  const overrides = new Map(Object.entries(q.entityOverrides ?? {}));
  const fields = Map.groupBy(q.fieldOverrides ?? [],o=>o.entityId);
  const edits: BlueprintDelta[] = [];
  let current=c;
  // Ordinary kernel receipts have their own byte limit. Batch the amendment
  // under one outer transaction so a late failure also rolls back earlier pages.
  async function flush(batch:BlueprintDelta[]) {
    if (!batch.length) return;
    try {
      const write=await persistDeltas(tx,current,q,b,"blueprint.evolve",batch);
      preview.batches++;
      current={...current,headSeq:write.headSeq,seq:write.headSeq,asOfStateSeq:write.headSeq};
    } catch (e) {
      if (!(e instanceof RangeError) || e.message!=="Receipt too large" || batch.length===1) throw recordConflict(e);
      const half=Math.ceil(batch.length/2);
      await flush(batch.slice(0,half));
      await flush(batch.slice(half));
    }
  }
  const tableIds=(b.tables ?? []).map(t=>t.tableId);
  if (old.bundle.tables?.some(t=>!tableIds.includes(t.tableId))) throw new TypeError("Amendment dropped a record table");
  const mounted=all.map(m=>m===old ? {...m,bundle:b,semver:vNew} : m);
  for (const newTable of b.tables ?? []) {
    const {tableId}=newTable;
    const oldTable=old.bundle.tables?.find(t=>t.tableId===tableId);
    const oldSchemaCheck=oldTable && recordValidator(oldTable);
    const metaUnchanged=!!oldTable && Bun.deepEquals(
      [oldTable.indexMap,oldTable.uniqueBy,oldTable.refs,oldTable.omnibarIndex],
      [newTable.indexMap,newTable.uniqueBy,newTable.refs,newTable.omnibarIndex]);
    for await (const page of tablePages(tx,c,b.id,tableId)) {
      // Keep a final page with its mount when both fit one reversible receipt.
      if (edits.length) await flush(edits.splice(0));
      const batch=new Map<string,BlueprintDelta>();
      const partial:BlueprintDelta<"record">[]=[];
      for (const row of page) {
        q.signal?.throwIfAborted();
        const realityId=String(row.reality_id),recordId=String(row.record_id),prior:unknown=row.data_jsonb;
        let value=prior;
        if (b.evolveState) {
          const budget=await guest(realityId,tableId+":"+recordId);
          value=(await budget.invoke(b,"evolveState",b.evolveState,{
            args:{entityComponents:prior,vOld,vNew},recordId,tableId,realityId,state:prior,
            granularity:old.granularity,sovereignty:c.sovereigntyProfile,
          },true)).envelope.output;
        }
        const key=[realityId+":"+tableId+":"+recordId,realityId+":"+recordId,recordId].find(k=>overrides.has(k) || fields.has(k));
        const before={[tableId]:prior},after:Data={[tableId]:value};
        if (key) {
          Object.assign(after,overrides.get(key));
          if (fields.has(key)) applyFields(before,after,fields.get(key)!);
          overrides.delete(key);
          fields.delete(key);
          if (Object.keys(after).length!==1) throw new TypeError("Invalid table override");
        }
        if (!key && metaUnchanged && Bun.deepEquals(prior,after[tableId])) continue;
        const wasStrictValid=!oldSchemaCheck || oldSchemaCheck(prior);
        const id={blueprintId:b.id,tableId,recordId};
        const session=new RecordSession(tx,{...current,realityId},mounted,batch);
        if (wasStrictValid || key) await session.put(id,after[tableId],true);
        else {
          // Only an already-partial preimage can bypass the new schema.
          const d=recordDelta(session.cut,id,newTable,after[tableId],{strict:false});
          if (d.value?.unique_key!=null) await session.checkUnique(id,d.value.unique_key);
          batch.set(recordEditKey(d),d);
          if (d.value?.refs_jsonb?.length) partial.push(d);
        }
        include({entityId:recordId,entityLabel:blueprintLabel(tableId),tableId,realityId,before,after});
      }
      for (const [realityId,rows] of Map.groupBy(partial,d=>d.key.reality_id))
        await retainLiveRefs(tx,{...current,realityId},rows,batch);
      edits.push(...batch.values());
    }
  }
  if (old.bundle.components.length || old.bundle.relations.length) for await (const rows of livingHeads(tx,c,b.id,tableIds)) {
    q.signal?.throwIfAborted();
    const {entityId,realityId,entityLabel} = rows[0];
    if (rows.some(r=>r.semver!==vOld)) throw new Error("Unexpected head component version");
    const before = Object.fromEntries(rows.map(v=>[v.componentId,v.data]));
    let evolved: unknown = before;
    if (b.evolveState) {
      const budget=await guest(realityId,entityId);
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
    include({entityId,entityLabel,realityId,before,after});
    if (edits.length>=50) await flush(edits.splice(0));
  }
  if (!started) throw new Error("Stale amendment cursor");
  if (overrides.size || fields.size) throw new Error("Invalid override for an entity without a live head");
  const next = {...old,bundle:b,semver:vNew,pausedHooks:old.pausedHooks.filter(id=>b.hooks.some(h=>h.hookId===id)),
    pausedVerbs:old.pausedVerbs.filter(id=>b.verbs.some(v=>v.name===id)),
    verbApprovalPolicies:Object.fromEntries(Object.entries(old.verbApprovalPolicies).filter(([id])=>b.verbs.some(v=>v.name===id)))};
  const finish=()=>persistDeltas(tx,current,q,b,"blueprint.evolve",[
    ...edits,mountDelta(next,current.seq+1),...b.archetypes.map(a=>archetypeDelta(b,a)),
  ]);
  try {
    return {result:await finish(),preview};
  } catch (e) {
    if (!(e instanceof RangeError) || e.message!=="Receipt too large" || !edits.length) throw recordConflict(e);
    await flush(edits.splice(0));
    return {result:await finish(),preview};
  }
}

export function previewBlueprintEvolution(sql: Database,q: EvolutionRequest,executor: BlueprintExecutor) {
  return atomic(sql,tx=>tx.savepoint(async sub=>{
    const {preview}=await plan(sub,q,executor);
    await sub.rollback();
    return preview;
  }));
}

export function commitBlueprintEvolution(sql: Database,q: EvolutionRequest & {expectedHeadSeq:number},executor: BlueprintExecutor) {
  return atomic(sql,async tx=>{
    const {result,preview} = await plan(tx,q,executor);
    return {...preview,...result};
  });
}
