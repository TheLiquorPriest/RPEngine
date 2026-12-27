// CORE §§2.1, 9.1. Read overlays at a single cut. Writes run through kernel
// admission, receipt capture and the same projection machinery as native Undo.
import type { TransactionSql } from "postgres";
import { relationsAt } from "../../kernel/entities/relations";
import { atomic, effective, pageSize, readCut, type Cut, type Database,
  type EntityState, type Scope } from "../../kernel/cow/read";
import { blueprintRows, captureBlueprintDeltas, type BlueprintDelta } from "../../kernel/cow/projections";
import { HeadSeqConflictError, lockBranch, mutate, type WriteRequest } from "../../kernel/cow/write";
import { compile } from "@earendil-works/pi-schema";
import { defineBlueprint, BlueprintConfigSchema, type BlueprintConfig, type BlueprintArchetype, type BlueprintDefinition, type BlueprintBundle } from "./schema";
import { topologicalRanks, type BlueprintExecutor } from "./runtime";
import { validateBlueprintBundle } from "../forge/validate";

export interface BlueprintWrite extends Scope {
  expectedHeadSeq?: number; actorSeat: string; takeId?: string; beatIndex?: number; signal?: AbortSignal;
}
export async function lockedCut(tx: TransactionSql, q: BlueprintWrite) {
  q.signal?.throwIfAborted();
  if (q.asOfTurnSeq != null || q.asOfStateSeq != null) throw new Error("Cannot write to a historical cut");
  await lockBranch(tx,q);
  const c = await readCut(tx,q);
  if (q.expectedHeadSeq != null && c.headSeq !== q.expectedHeadSeq) throw new HeadSeqConflictError(q.expectedHeadSeq);
  if (!["live","rehearsal"].includes(c.disposition)) throw new Error("Inactive branch");
  return c;
}

const configValidator = compile(BlueprintConfigSchema);
export interface BlueprintMount extends Required<BlueprintConfig> {
  blueprintId: string; turnSeq: number; semver: string; bundle: BlueprintBundle | null; updatedAt: number;
}
export interface BlueprintComponent {
  blueprintId: string; entityId: string; componentId: string; realityId: string; semver: string; turnSeq: number; data: unknown;
}
export type StoredArchetype = BlueprintArchetype & { blueprintId: string };

// A colon cannot occur in a hook ID. Historical rows and Undo images therefore
// keep their existing meaning while both pause sets travel in the same receipt.
const verbPrefix = "verb:";
function pauses(entries: string[]) {
  const pausedHooks: string[] = [], pausedVerbs: string[] = [];
  for (const name of entries) {
    if (name.startsWith(verbPrefix)) pausedVerbs.push(name.slice(verbPrefix.length));
    else pausedHooks.push(name);
  }
  return {pausedHooks,pausedVerbs};
}

export async function mountsAt(sql: Database, c: Cut, blueprintId?: string): Promise<BlueprintMount[]> {
  const rows = await sql`WITH m AS (SELECT * FROM (${blueprintRows(sql,c,"mount",{ blueprintId })}) p
      ORDER BY blueprint_id LIMIT 201), sized AS (
      SELECT *,sum(octet_length(to_jsonb(m)::text)) OVER (ORDER BY blueprint_id) AS bytes FROM m)
    SELECT blueprint_id,turn_seq,semver,granularity,rule_binding_policy,verb_approval_policies,paused_hooks,enabled,
      updated_at,bytes,CASE WHEN bytes<=4194304 THEN bundle_jsonb END AS bundle FROM sized ORDER BY blueprint_id LIMIT 201`;
  if (rows.length>200 || Number(rows.at(-1)?.bytes)>4194304) throw new RangeError("Blueprint snapshot exceeds worker budget");
  return rows.map(p => ({
    blueprintId:p.blueprint_id, turnSeq:Number(p.turn_seq), semver:p.semver, granularity:p.granularity,
    ruleBindingPolicy:p.rule_binding_policy, verbApprovalPolicies:p.verb_approval_policies,
    ...pauses(p.paused_hooks), enabled:p.enabled, bundle:p.bundle, updatedAt:Number(p.updated_at),
  }));
}
// CORE 16.4. One shared immutable declaration projection per frozen read.
// Exclude guest code, workspace trees and handler source from hot lookups.
export interface MountedDeclarations extends Pick<BlueprintBundle,"v54"> {
  blueprintId:string;
  tables:{tableId:string;ownerField?:string;fields:string[];pov:boolean}[];
  components:{componentId:string;pov:boolean}[];
  verbs:Pick<BlueprintBundle["verbs"][number],"authorityGrant"|"authorityTargets">[];
}
const declarationReads=new WeakMap<Cut,Promise<MountedDeclarations[]>>();
export function declarationsAt(sql:Database,c:Cut) {
  let read=declarationReads.get(c);
  if (read) return read;
  read=loadDeclarations(sql,c);
  declarationReads.set(c,read);
  return read;
}
async function loadDeclarations(sql:Database,c:Cut):Promise<MountedDeclarations[]> {
  const rows=await sql`select blueprint_id as "blueprintId",bundle_jsonb->'v54' v54,
    to_jsonb(array(select jsonb_build_object('tableId',t->>'tableId','ownerField',t#>>'{indexMap,ownerEntityId}',
      'pov',not (t ? 'audiences') or t->'audiences' ? 'pov_actor',
      'fields',array(select jsonb_object_keys(t#>'{schema,properties}')))
      from jsonb_array_elements(bundle_jsonb->'tables') t)) as tables,
    to_jsonb(array(select jsonb_build_object('componentId',t->>'componentId','pov',not (t ? 'audiences') or t->'audiences' ? 'pov_actor')
      from jsonb_array_elements(bundle_jsonb->'components') t)) as components,
    to_jsonb(array(select jsonb_build_object('authorityGrant',v->'authorityGrant','authorityTargets',v->'authorityTargets')
      from jsonb_array_elements(bundle_jsonb->'verbs') v where v ? 'authorityTargets')) as verbs
    from (${blueprintRows(sql,c,"mount")}) m where enabled and not deleted and granularity<>'off'
    order by blueprint_id limit 201`;
  if (rows.length>200) throw new RangeError("Blueprint declaration snapshot exceeds mount budget");
  return rows.map(r=>({blueprintId:r.blueprintId,v54:r.v54,tables:r.tables,components:r.components,verbs:r.verbs}));
}

export function atReadCut<T>(sql:Database,q:Scope,fn:(tx:TransactionSql,c:Cut)=>Promise<T>):Promise<T> {
  const run = async (tx:TransactionSql)=>fn(tx,await readCut(tx,q));
  return "savepoint" in sql ? run(sql) : sql.begin("isolation level repeatable read read only",run);
}
export async function readBlueprintMounts(sql: Database, q: Scope & { blueprintId?: string }) {
  return atReadCut(sql,q,(tx,c)=>mountsAt(tx,c,q.blueprintId));
}

export type ComponentQuery = {
  blueprintId?: string; componentId?: string; entityIds?: readonly string[]; allRealities?: boolean;
  cursor?: string[]; limit?: number;
};
export async function componentsAt(sql: Database, c: Cut, q: ComponentQuery): Promise<BlueprintComponent[]> {
  const limit = pageSize(q.limit ?? 200);
  const rows = await sql`WITH page AS (
    SELECT * FROM (${blueprintRows(sql,c,"component",q)}) p
    ${q.cursor ? sql`WHERE (reality_id,entity_id,blueprint_id,component_id)>(${q.cursor[0]},${q.cursor[1]},${q.cursor[2]},${q.cursor[3]})` : sql``}
    ORDER BY reality_id,entity_id,blueprint_id,component_id LIMIT ${limit}
    ), sized AS (
      SELECT *,sum(octet_length(to_jsonb(page)::text)) OVER (ORDER BY reality_id,entity_id,blueprint_id,component_id) AS bytes FROM page
    ) SELECT reality_id,entity_id,blueprint_id,component_id,turn_seq,semver,bytes,
      CASE WHEN bytes<=4194304 THEN data_jsonb END AS data FROM sized
    ORDER BY reality_id,entity_id,blueprint_id,component_id LIMIT ${limit}`;
  if (Number(rows.at(-1)?.bytes)>4194304) throw new RangeError("Component snapshot exceeds worker budget");
  return rows.map(p => ({ blueprintId:p.blueprint_id, componentId:p.component_id, entityId:p.entity_id, realityId:p.reality_id,
    semver:p.semver, turnSeq:Number(p.turn_seq), data:p.data }));
}
export async function readBlueprintComponents(sql: Database, q: Scope & ComponentQuery) {
  return atReadCut(sql,q,(tx,c)=>componentsAt(tx,c,q));
}
export async function archetypesAt(sql: Database, c: Cut, q: { blueprintId?: string; archetypeId?: string }) {
  const rows = await sql`WITH page AS (SELECT * FROM (${blueprintRows(sql,c,"archetype",q)}) p
    ORDER BY blueprint_id,archetype_id LIMIT 201), sized AS (
      SELECT *,sum(octet_length(to_jsonb(page)::text)) OVER (ORDER BY blueprint_id,archetype_id) AS bytes FROM page)
    SELECT blueprint_id,archetype_id,label,entity_kind,competence_tags,bytes,
      CASE WHEN bytes<=4194304 THEN default_components END AS defaults FROM sized ORDER BY blueprint_id,archetype_id LIMIT 201`;
  if (rows.length>200 || Number(rows.at(-1)?.bytes)>4194304) throw new RangeError("Select a smaller archetype slice");
  return rows.map((p): StoredArchetype => ({ blueprintId:p.blueprint_id, archetypeId:p.archetype_id,
    label:p.label,entityKind:p.entity_kind,defaultComponents:p.defaults,competenceTags:p.competence_tags }));
}
export async function readBlueprintArchetypes(sql: Database, q: Scope & { blueprintId?: string; archetypeId?: string }) {
  return atReadCut(sql,q,(tx,c)=>archetypesAt(tx,c,{blueprintId:q.blueprintId,archetypeId:q.archetypeId}));
}

export type TickKey = { blueprintId: string; scheduleId: string; entityId: string; periodKey: string };
export async function tickAt(sql: Database, c: Cut, key: TickKey) {
  const [row] = await sql`SELECT receipt_id,settled_at_clock_ms FROM (${blueprintRows(sql,c,"tick",
    { ...key,entityIds:[key.entityId] })}) p LIMIT 1`;
  return row ? { ...key,receiptId:row.receipt_id as string,clockMs:Number(row.settled_at_clock_ms) } : undefined;
}
export async function readBlueprintTick(sql: Database, q: Scope & TickKey) {
  const { blueprintId,scheduleId,entityId,periodKey } = q;
  return atReadCut(sql,q,(tx,c)=>tickAt(tx,c,{ blueprintId,scheduleId,entityId,periodKey }));
}

export async function loadSnapshot(sql: Database, c: Cut, entityIds: string[], legacy=true) {
  if (entityIds.length>200) throw new RangeError("Select a smaller entity slice");
  const entities = await sql`WITH page AS (
      SELECT entity_id,canonical_name,state_json FROM (${effective(sql,c)}) e WHERE NOT deleted AND entity_id=ANY(${entityIds}::text[]) LIMIT 200
    ), sized AS (
      SELECT *,sum(octet_length(state_json::text)) OVER (ORDER BY entity_id) AS bytes FROM page
    ) SELECT canonical_name,CASE WHEN bytes<=4194304 THEN state_json END AS state FROM sized ORDER BY entity_id LIMIT 200`;
  if (entities.some(r=>!r.state)) throw new RangeError("Entity snapshot exceeds worker budget");
  const states=entities.map(r=>({...r.state,canonicalName:r.canonical_name}) as EntityState);
  if (!legacy) return {entities:states,relations:[],components:[],archetypes:[]};
  // Resolve the latest rpe_relation_rev before filtering endpoints. A replaced
  // office must never reappear under the former holder on a child branch.
  const relations = await relationsAt(sql,c,{rootEntityIds:entityIds,limit:200});
  if (relations.length===200 && (await relationsAt(sql,c,{rootEntityIds:entityIds,
    cursor:relations[199].relationId,limit:1})).length) throw new RangeError("Select a smaller relation slice");
  const components = await componentsAt(sql,c,{ entityIds });
  if (components.length===200 && (await componentsAt(sql,c,{ entityIds,limit:1,cursor:componentCursor(components[199]) })).length)
    throw new RangeError("Select a smaller component slice");
  return { entities:states, relations:[...relations],
    components, archetypes:await archetypesAt(sql,c,{}) };
}
export function componentCursor(row: BlueprintComponent) {
  return [row.realityId,row.entityId,row.blueprintId,row.componentId];
}

export function mountDelta(m: Omit<BlueprintMount,"pausedVerbs"> & Pick<BlueprintConfig,"pausedVerbs">, seq: number): BlueprintDelta<"mount"> {
  const pausedVerbs = m.pausedVerbs ?? [];
  if (m.bundle) {
    if (m.pausedHooks.some(id=>!m.bundle!.hooks.some(h=>h.hookId===id)) ||
        [...pausedVerbs,...Object.keys(m.verbApprovalPolicies)].some(id=>!m.bundle!.verbs.some(v=>v.name===id))) {
      throw new Error("Invalid hook or verb");
    }
  }
  return { kind:"mount",key:{ blueprint_id:m.blueprintId },value:{
    semver:m.semver,turn_seq:seq,granularity:m.granularity,rule_binding_policy:m.ruleBindingPolicy,
    verb_approval_policies:m.verbApprovalPolicies,paused_hooks:[...m.pausedHooks,...pausedVerbs.map(id=>verbPrefix+id)],
    enabled:m.enabled,bundle_jsonb:m.bundle,updated_at:Date.now(),
  } };
}
export function archetypeDelta(b: BlueprintBundle, a: BlueprintArchetype): BlueprintDelta<"archetype"> {
  for (const [id,data] of Object.entries(a.defaultComponents)) validateComponent(b,id,data);
  return { kind:"archetype",key:{ blueprint_id:b.id,archetype_id:a.archetypeId },value:{
    label:a.label,entity_kind:a.entityKind,default_components:a.defaultComponents,competence_tags:a.competenceTags ?? [],
  } };
}
export function validateComponent(b: BlueprintBundle, id: string, data: unknown) {
  const field = b.components.find(v=>v.componentId===id) ?? b.relations.find(v=>v.relationId===id);
  if (!field || !compile(field.schema).check(data)) throw new TypeError("Invalid component " + id);
}
export function componentDelta(b: BlueprintBundle, c: Cut, entityId: string, componentId: string, data: unknown): BlueprintDelta<"component"> {
  validateComponent(b,componentId,data);
  return { kind:"component", key:{ blueprint_id:b.id,entity_id:entityId,component_id:componentId,reality_id:c.realityId },
    value:{ data_jsonb:data,semver:b.semver,turn_seq:c.seq+1 } };
}

export async function persistDeltas(tx: TransactionSql, c: Cut, q: BlueprintWrite, b: Pick<BlueprintBundle,"id"|"semver">,
  op: "blueprint.record" | "blueprint.mount" | "blueprint.archetype" | "blueprint.evolve", edits: BlueprintDelta[]) {
  const { local,after } = await captureBlueprintDeltas(tx,c,edits);
  const request: WriteRequest = { ...q,expectedHeadSeq:c.seq,blueprintId:b.id,blueprintSemver:b.semver };
  return await mutate(tx,request,op,async () => ({
    before:{ blueprints:local },after:{ blueprints:after },
    targetEntityIds:edits.flatMap(d=>"entity_id" in d.key ? [d.key.entity_id] : []),
  }));
}
export async function planMount(c: Cut, all: BlueprintMount[], q: BlueprintWrite & { bundle: BlueprintDefinition; config?: BlueprintConfig },
  executor: BlueprintExecutor) {
  const b = defineBlueprint(q.bundle);
  if (!configValidator.check(q.config ?? {})) throw new Error("Invalid Blueprint config");
  const prior = all.find(m=>m.blueprintId===b.id);
  if (prior?.bundle && prior.semver!==b.semver) throw new Error("Use a rule amendment to change versions");
  const peers = all.flatMap(m=>m.enabled && m.bundle && m.blueprintId!==b.id ? [m.bundle] : []);
  try {
    await validateBlueprintBundle(b,executor,peers,q.signal);
  } catch (cause) {
    q.signal?.throwIfAborted();
    throw new TypeError("Invalid Blueprint. "+(cause instanceof Error ? cause.message : String(cause)),{cause});
  }
  const mount: BlueprintMount = { blueprintId:b.id,semver:b.semver,bundle:b,turnSeq:c.seq+1,updatedAt:Date.now(),
    granularity:prior?.granularity ?? b.defaultGranularity,ruleBindingPolicy:prior?.ruleBindingPolicy ?? b.defaultRuleBindingPolicy,
    verbApprovalPolicies:prior?.verbApprovalPolicies ?? {},pausedHooks:prior?.pausedHooks ?? [],
    pausedVerbs:prior?.pausedVerbs ?? [],enabled:prior?.enabled ?? true,...q.config };
  topologicalRanks(all.flatMap(p=>p.blueprintId!==b.id && p.bundle && p.enabled ? [p.bundle] : [])
    .concat(mount.enabled ? [b] : []));
  return [mountDelta(mount,c.seq+1),...b.archetypes.map(a=>archetypeDelta(b,a))];
}
export async function mountBlueprint(sql: Database, q: BlueprintWrite & { bundle: BlueprintDefinition; config?: BlueprintConfig },
  executor: BlueprintExecutor) {
  return atomic(sql,async tx=>{
    const c = await lockedCut(tx,q);
    const edits = await planMount(c,await mountsAt(tx,c),q,executor);
    return await persistDeltas(tx,c,q,q.bundle,"blueprint.mount",edits);
  });
}
export async function configureBlueprint(sql: Database, q: BlueprintWrite & { blueprintId: string; config: BlueprintConfig }) {
  return atomic(sql, async tx=>{
    const c = await lockedCut(tx,q), all = await mountsAt(tx,c), m = all.find(m=>m.blueprintId===q.blueprintId);
    if (!m) throw new Error("Unknown Blueprint");
    if (!configValidator.check(q.config)) throw new Error("Invalid Blueprint config");
    const next = { ...m,...q.config };
    topologicalRanks(all.flatMap(p=> {
      const current = p===m ? next : p;
      return current.enabled && current.bundle ? [current.bundle] : [];
    }));
    return await persistDeltas(tx,c,q,{ id:m.blueprintId,semver:m.semver },"blueprint.mount",[mountDelta(next,c.seq+1)]);
  });
}
export async function writeBlueprintArchetype(sql: Database, q: BlueprintWrite & { blueprintId: string; archetype: BlueprintArchetype }) {
  return atomic(sql,async tx=>{
    const c = await lockedCut(tx,q), [m] = await mountsAt(tx,c,q.blueprintId);
    if (!m?.bundle) throw new Error("Unknown Blueprint");
    return await persistDeltas(tx,c,q,m.bundle,"blueprint.archetype",[archetypeDelta(m.bundle,q.archetype)]);
  });
}

export * from "./query";
export * from "./records";
export { hydrateViewSpecV2, type HydrationRequest } from "./hydrate";
