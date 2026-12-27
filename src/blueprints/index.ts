// CORE §§1.3, 9.1, API ch. 7. Dispatchable server-owned exports. The
// control plane keeps its pooled reader. Guests only run on a worker arena.
import { arr, bigint, bool, int, map, num, obj, oneOf, opt, str, union, unknown, type Schema } from "@earendil-works/pi-schema";
import { AsyncDisposableHandle, defineAsyncOp, defineSyncOp, type KernelSupervisor } from "../supervisor";
import { blueprintRows } from "../kernel/cow/projections";
import { hasVehicleEvolution,evolveVehicles } from "./evolve/first-party";
import { packV54 } from "./sdk/declarations";
import { atomic, json, type Cut, type Database } from "../kernel/cow/read";
import { deriveDeterministicSeed } from "../kernel/sovereignty/prng";
import { BlueprintAudienceSchema, VIEW_SPEC_HOST_SLOTS } from "./viewspec";
import { type BlueprintConfig, BlueprintConfigSchema as config, BlueprintBundleSchema, BlueprintDefinitionSchema, BlueprintEventSchema, creativeExports, id, text } from "./sdk/schema";
import { hydrateViewSpecV2 } from "./sdk/hydrate";
import { type BlueprintMount, type BlueprintWrite,configureBlueprint, lockedCut, mountBlueprint, mountsAt } from "./sdk/store";
import { invokeBlueprintVerb, runBlueprintHooks } from "./sdk/cascade";
import { runBlueprintCodemodeBatch } from "./sdk/codemode";
import type { BlueprintExecutor } from "./sdk/runtime";
import { runBlueprintSandbox } from "./sandbox";
import { type EvolutionRequest,commitBlueprintEvolution,previewBlueprintEvolution } from "./evolve";
import { bindHostSlotViewSpecs, seedBlueprintFromFriction, validateBlueprintBundle } from "./forge";

import { instantiateStarterWorld } from "./starters";
import { ALL_FIRST_PARTY_BLUEPRINTS, FIRST_PARTY_BLUEPRINT_MAP } from "./packs";
import { worldSurfaceVoiceSchema } from "../kernel/types";
export * from "./starters";
export * from "./packs";
export * from "./viewspec";
export * from "./artifacts";
export * from "./sdk/schema";
export { definePackV53, definePackV54, packV54, type PackV53Declarations, type PackV54Declarations, type PackStudioBindings, type PackV54MetaInput } from "./sdk/declarations";
export * from "./sdk/query";
export * from "./sdk/hydrate";
export { putBlueprintRecord, tombstoneBlueprintRecord, planBlueprintEntityTombstone, omnibarFields } from "./sdk/records";
export { draftBlueprintChangeOp } from "./sdk/draft";
export type { ScalarAmount } from "../kernel/types";
export { topologicalRanks, type BlueprintExecutor } from "./sdk/runtime";
export {
  configureBlueprint, mountBlueprint, readBlueprintArchetypes, readBlueprintComponents, readBlueprintMounts,
  readBlueprintTick, writeBlueprintArchetype, type BlueprintWrite, type BlueprintMount,
  type BlueprintComponent, type ComponentQuery, type StoredArchetype, type TickKey,
} from "./sdk/store";
export { invokeBlueprintVerb, runBlueprintHooks, type BlueprintInvocation, type BlueprintSuccess,
  type CascadeOptions, type HookInvocation } from "./sdk/cascade";
export * from "./sdk/codemode";
export * from "./evolve";
export * from "./sandbox";
export * from "./forge";

// Phase B1 and Epoch Forge take the same snapshot of local calendars and
// payment endpoints. Observer copies are projections, never additional ticks.
export async function localCalendars(sql:Database,c:Cut,start:number,end:number,limit:number,scheduled:string[]=[],
  mounts?:BlueprintMount[],includeUncrossed=false) {
  const drivers=(mounts ?? await mountsAt(sql,c)).flatMap(m=>{
    const driver=packV54(m.bundle).clockBoundaryDriver;
    return driver && m.enabled && m.granularity!=="off" ? [{...driver,blueprintId:m.blueprintId}] : [];
  });
  if (!drivers.length) return [];
  const localDay=(at:number)=>sql`floor((${at}::numeric+shift+60000*coalesce((
    select (s->>'offsetMinutes')::numeric from jsonb_array_elements(config->'daylightSaving') s
    where (s->>'fromClockMs')::numeric<=${at} and (s->>'toClockMs')::numeric>${at} limit 1
  ),0))/86400000)::float8`;
  return sql`with local_dates as (
    select p.place_id,d.driver,coalesce(p.data_jsonb->(d.driver->>'configField'),'{}'::jsonb) as config
    from jsonb_array_elements(${json(sql,drivers)}) d(driver)
      join (${blueprintRows(sql,c,"record")}) p on p.blueprint_id=d.driver->>'blueprintId'
        and p.table_id=d.driver->>'calendarTableId' and p.status_key=d.driver->>'localStatusKey'
  ), calendars as (
    select place_id,driver,config,((coalesce((config->>'offsetMinutes')::numeric,0)
      -coalesce((config->>'dayStartMinutes')::numeric,0))*60000
      -coalesce((config->>'epochClockMs')::numeric,0)) as shift from local_dates
  ), bounds as (
    select *,${localDay(start)} as "fromDay",${localDay(end)} as "toDay" from calendars
  ) select place_id as "entityId",driver,config,shift::float8 as shift,"fromDay","toDay","toDay"::text as day from bounds
    where ${includeUncrossed} or "fromDay"<"toDay" or place_id=any(${scheduled}::text[])
    order by place_id,driver->>'blueprintId' limit ${limit}`;
}

export async function includeAccountOwners(sql:Database,c:Cut,ids:Set<string>,mounts?:BlueprintMount[]) {
  if (!ids.size) return;
  for (const m of mounts ?? await mountsAt(sql,c)) {
    if (!m.enabled || m.granularity==="off") continue;
    const blueprintId=m.blueprintId;
    for (const s of packV54(m.bundle).periodSchedules ?? []) {
      const closure=s.participantClosure;
      if (!closure) continue;
      const owners=await sql`with flows as (
        select data_jsonb from (${blueprintRows(sql,c,"record",{blueprintId,componentId:s.sourceTableId})}) f
        where owner_entity_id=any(${[...ids]}::text[])
          ${s.activeStatuses ? sql`and status_key=any(${[...s.activeStatuses]}::text[])` : sql``}
          ${s.excludedStatuses ? sql`and coalesce(status_key,'')<>all(${[...s.excludedStatuses]}::text[])` : sql``}
          ${closure.parentFilterValue ? sql`and parent_record_id=${closure.parentFilterValue}` : sql``}
      ), selected as (
        select unnest(${[...ids]}::text[]) as id
        union all select data_jsonb->>field from flows cross join unnest(${[...closure.linkFields]}::text[]) as fields(field)
      ) select distinct owner_entity_id from (${blueprintRows(sql,c,"record",{blueprintId,componentId:closure.targetTableId})}) a
        where owner_entity_id is not null and (record_id in (select id from selected)
          or target_entity_id=any(${[...ids]}::text[])) limit 201`;
      if (owners.length>200) throw new RangeError("Too many payment participants for one settlement");
      for (const row of owners) ids.add(row.owner_entity_id);
    }
  }
}

const scope = {worldId:text,branchId:text,realityId:opt(text)};
const nonnegative = int({minimum:0});
const write = { ...scope,connectionUrl:text,expectedHeadSeq:opt(nonnegative),actorSeat:text,
  takeId:opt(text),beatIndex:opt(nonnegative) };
const selection = {entityIds:opt(arr(text,{uniqueItems:true})),seed:opt(bigint())};
const viewerMembrane=obj({audiences:arr(BlueprintAudienceSchema),veilState:oneOf(["open","down"]),
  povEntityId:opt(text),visibleEntityIds:opt(arr(text))});
const options = { ...write,viewerMembrane:opt(viewerMembrane),
  limits:opt(obj({maxHostQueries:opt(nonnegative),maxHostWrites:opt(nonnegative),
    maxVerbCallDepth:opt(nonnegative),maxTotalHookCalls:opt(nonnegative)})),...selection,clockMs:opt(num()),dryRun:opt(bool()),pauseOnFault:opt(bool()) };
const verb = { blueprintId:id,verb:id,args:unknown() };
const approval = {approved:opt(bool()),approvalRequestId:opt(text)};
const evolution = { ...write,diffCursor:opt(text),diffLimit:opt(int({minimum:1,maximum:50})),bundle:BlueprintDefinitionSchema,oldVersion:opt(text),entityOverrides:opt(map(map(unknown()))),
  fieldOverrides:opt(arr(obj({entityId:text,field:text,value:unknown()}))),seed:opt(bigint()) };
const actor = "worker-actor";
const worker = "worker-blueprint";
const limits = {moduleUrl:import.meta.url,timeoutMs:30000,memoryBudgetMiB:32,maxInputBytes:4194304};

function operation<P extends "worker-terminal" | typeof actor | typeof worker,I extends {connectionUrl:string},O>(
  name:string,plane:P,inputSchema:Schema<I>,
  run:(sql:Database,q:Omit<I,"connectionUrl"> & {signal:AbortSignal},executor:BlueprintExecutor)=>Promise<O>) {
  return defineAsyncOp({
    ...limits,name,plane,inputSchema,
    async fn(ctx,{connectionUrl,...request}) {
      const { createPostgresPool } = await import("rp-harness");
      await using pool = new AsyncDisposableHandle(createPostgresPool(connectionUrl,{max:1}),sql=>sql.end({timeout:1}));
      return await run(pool.value,{...request,signal:ctx.signal},{inline:ctx.plane===actor,execute:ctx.guard});
    },
  });
}

export const blueprintCreativeExportsOp = defineSyncOp({
  name:"blueprint.creativeExports",plane:worker,moduleUrl:import.meta.url,maxSyncCpuMs:50,
  inputSchema:BlueprintBundleSchema,fn:(_,bundle)=>creativeExports(bundle),
});
export const validateBlueprintOp = defineAsyncOp({
  ...limits,name:"blueprint.validate",plane:worker,
  inputSchema:obj({bundle:BlueprintDefinitionSchema,peers:opt(arr(BlueprintBundleSchema))}),
  fn:(ctx,q)=>validateBlueprintBundle(q.bundle,{execute:ctx.guard},q.peers,ctx.signal),
});
export const mountBlueprintOp = operation("blueprint.mount",worker,
  obj({...write,bundle:BlueprintDefinitionSchema,config:opt(config)}),mountBlueprint);
export const configureBlueprintOp = operation("blueprint.configure",actor,
  obj({...write,blueprintId:id,config}),configureBlueprint);
export const invokeBlueprintVerbOp = operation("blueprint.verb",worker,
  obj({...options,...verb,...approval,audience:BlueprintAudienceSchema,noteForNextTurn:opt(bool())}),invokeBlueprintVerb);
const hooks = obj({...options,events:arr(BlueprintEventSchema)});
export const blueprintHooksOp = operation("blueprint.hooks",worker,hooks,runBlueprintHooks);
export const blueprintGuardOp = operation("blueprint.guard",actor,hooks,runBlueprintHooks);
// CORE §15.6.6. The shipped catalog is the authority for every first-party version.
export function firstPartyUpgradeAvailable(m?:BlueprintMount):boolean {
  return !!m?.bundle && FIRST_PARTY_BLUEPRINT_MAP.has(m.blueprintId) &&
    Bun.semver.order(FIRST_PARTY_BLUEPRINT_MAP.get(m.blueprintId)!.semver,m.semver)>0;
}
function dependencyIds(bundle:EvolutionRequest["bundle"]) {
  return (bundle.dependencies ?? []).map(d=>typeof d==="string" ? d : d.blueprintId);
}
export function firstPartyOrder(ids:readonly string[]) {
  const visiting=new Set<string>(),ordered=new Set<string>();
  function visit(id:string) {
    const bundle=FIRST_PARTY_BLUEPRINT_MAP.get(id);
    if (!bundle || ordered.has(id)) return;
    if (visiting.has(id)) throw new Error("Blueprint dependency cycle");
    visiting.add(id);
    for (const dep of dependencyIds(bundle)) visit(dep);
    visiting.delete(id);
    ordered.add(id);
  }
  ids.forEach(visit);
  return [...ordered];
}

export async function upgradeFirstParty(sql:Database,q:BlueprintWrite & {blueprintIds?:string[];conservationGroupId?:string},executor:BlueprintExecutor) {
  return atomic(sql,async tx=>{
    const cut=await lockedCut(tx,q);
    let headSeq=cut.seq;
    const mounts=new Map((await mountsAt(tx,cut)).map(m=>[m.blueprintId,m]));
    const ids=q.blueprintIds ?? [...mounts.keys()].filter(id=>FIRST_PARTY_BLUEPRINT_MAP.has(id));
    const conservationGroupId=q.conservationGroupId ?? crypto.randomUUID();
    const upgraded:{blueprintId:string;fromSemver:string;toSemver:string;headSeq:number;receiptId:string}[]=[];
    for (const blueprintId of firstPartyOrder(ids)) {
      const m=mounts.get(blueprintId);
      if (!m || !firstPartyUpgradeAvailable(m)) continue;
      const bundle=FIRST_PARTY_BLUEPRINT_MAP.get(blueprintId)!;
      const evolve=hasVehicleEvolution(bundle) ? evolveVehicles : commitBlueprintEvolution;
      const request={...q,bundle,expectedHeadSeq:headSeq,oldVersion:m.semver,conservationGroupId};
      const result=await evolve(tx,request,executor);
      headSeq=result.headSeq;
      upgraded.push({blueprintId,fromSemver:m.semver,toSemver:bundle.semver,headSeq,receiptId:result.receiptId});
    }
    return {upgraded,skipped:ids.filter(id=>!upgraded.some(u=>u.blueprintId===id)),headSeq};
  });
}

async function evolvePair(sql:Database,q:EvolutionRequest,executor:BlueprintExecutor,preview:boolean) {
  return atomic(sql,tx=>tx.savepoint(async sub=>{
    const cut=await lockedCut(sub,q),conservationGroupId=crypto.randomUUID();
    const {headSeq:expectedHeadSeq}=await upgradeFirstParty(sub,{worldId:q.worldId,branchId:q.branchId,
      realityId:q.realityId,actorSeat:q.actorSeat,signal:q.signal,expectedHeadSeq:cut.seq,
      blueprintIds:dependencyIds(q.bundle),conservationGroupId},executor);
    const request={...q,expectedHeadSeq,conservationGroupId};
    if (hasVehicleEvolution(q.bundle)) {
      const result=await evolveVehicles(sub,request,executor);
      if (!preview) return result;
      const {receiptId,headSeq,stateSeq,turnSeq,literaryTurnSeq,realityId,...summary}=result;
      await sub.rollback();
      return {...summary,expectedHeadSeq:cut.seq};
    }
    const result=preview ? await previewBlueprintEvolution(sub,request,executor) : await commitBlueprintEvolution(sub,request,executor);
    if (preview) await sub.rollback();
    return {...result,expectedHeadSeq:cut.seq};
  }));
}
export const previewBlueprintEvolutionOp = operation("blueprint.evolve.preview",worker,obj(evolution),
  (sql,q,executor)=>evolvePair(sql,q,executor,true));
export const commitBlueprintEvolutionOp = operation("blueprint.evolve.commit",worker,
  obj({...evolution,expectedHeadSeq:nonnegative}),(sql,q,executor)=>evolvePair(sql,q,executor,false));
export const seedBlueprintFromFrictionOp = operation("blueprint.friction",actor,
  obj({...scope,connectionUrl:text,frictionIds:arr(text),title:opt(text)}),seedBlueprintFromFriction);
export const blueprintSandboxOp = operation("blueprint.sandbox",worker,
  obj({...write,...selection,bundle:opt(BlueprintBundleSchema),ticks:arr(obj({
    clockAdvanceMs:opt(num({minimum:0})),events:opt(arr(BlueprintEventSchema)),
    verbs:opt(arr(obj({...verb,audience:BlueprintAudienceSchema,entityIds:selection.entityIds}))),
  }))}),async (sql,q,executor)=>{
    const seed=q.seed ?? deriveDeterministicSeed(q.branchId,q.expectedHeadSeq ?? 0,"sandbox");
    const result=await runBlueprintSandbox(sql,{...q,seed},executor);
    return {...result,seed:String(seed)};
  });
export const blueprintCodemodeBatchOp = operation("blueprint.batch",worker,
  obj({...options,audience:BlueprintAudienceSchema,runId:text,approved:approval.approved,
    calls:arr(obj({...verb,callSeq:opt(nonnegative),approvalRequestId:approval.approvalRequestId}))}),runBlueprintCodemodeBatch);

export function defineBlueprintReadOperations(sql:Database) {
  return {
    hydrateViewSpecV2:defineAsyncOp({
      ...limits,name:"blueprint.hydrate",plane:"control-main",maxInputBytes:262144,
      inputSchema:obj({...scope,blueprintId:id,specId:id,asOfStateSeq:opt(nonnegative),asOfTurnSeq:opt(nonnegative),
        viewerMembrane,cursor:opt(text),limit:opt(int({minimum:1,maximum:50})),q:opt(str()),selectedId:opt(text),
        readOnlyCompanion:opt(bool()),filters:opt(map(union([text,num(),arr(text)])))}),
      fn:(_,q)=>hydrateViewSpecV2(sql,q),
    }),
    bindHostSlotViewSpecs:defineAsyncOp({
      ...limits,name:"blueprint.viewspecs",plane:"control-main",maxInputBytes:262144,
      inputSchema:obj({...scope,asOfStateSeq:opt(nonnegative),asOfTurnSeq:opt(nonnegative),hostSlot:oneOf(VIEW_SPEC_HOST_SLOTS),entityId:opt(text),
        blueprintId:opt(id),readOnlyCompanion:opt(bool()),viewerMembrane}),
      fn:(_,q)=>bindHostSlotViewSpecs(sql,q),
    }),
  };
}

export const instantiateStarterWorldOp = operation("blueprint.starter","worker-terminal",
  obj({connectionUrl:text,worldId:text,starterId:text,title:opt(text),surfaceVoice:opt(worldSurfaceVoiceSchema),rphSessionId:text}),
  (sql,q)=>instantiateStarterWorld(sql,{...q,availableBlueprints:ALL_FIRST_PARTY_BLUEPRINTS}));

// Mount prerequisites in the same transaction. A rejected dependency leaves no partial catalog.
export function mountFirstParty(sql:Database,q:BlueprintWrite & {blueprintId:string;config:BlueprintConfig},executor:BlueprintExecutor) {
  return atomic(sql,async tx=>{
    const cut=await lockedCut(tx,q);
    const group={...q,conservationGroupId:crypto.randomUUID()};
    const prior=new Map((await mountsAt(tx,cut)).filter(m=>m.bundle).map(m=>[m.blueprintId,m]));
    let expectedHeadSeq=cut.seq;
    if (!FIRST_PARTY_BLUEPRINT_MAP.has(q.blueprintId)) throw new RangeError("Unknown Blueprint");
    for (const key of firstPartyOrder([q.blueprintId])) {
      const bundle=FIRST_PARTY_BLUEPRINT_MAP.get(key)!;
      const existing=prior.get(key),root=key===q.blueprintId;
      const enabled=existing?.enabled && existing.granularity!=="off";
      const settings=root ? q.config : {enabled:true,
        ...(existing?.granularity==="off" && {granularity:existing.bundle!.defaultGranularity})};
      if (existing && firstPartyUpgradeAvailable(existing)) {
        const evolve=hasVehicleEvolution(bundle) ? evolveVehicles : commitBlueprintEvolution;
        const result=await evolve(tx,{...group,bundle,expectedHeadSeq,oldVersion:existing.semver},executor);
        expectedHeadSeq=result.headSeq;
        if (root && !Object.keys(settings).length) return result;
      }
      if (!root && enabled) continue;
      const request={...group,blueprintId:key,expectedHeadSeq,config:settings};
      const result=existing ? await configureBlueprint(tx,request) : await mountBlueprint(tx,{...request,bundle},executor);
      expectedHeadSeq=result.headSeq;
      if (root) return result;
    }
    throw new RangeError("Unknown Blueprint");
  });
}
export const mountFirstPartyOp = operation("blueprint.firstParty",worker,obj({...write,blueprintId:id,config}),mountFirstParty);

// A caller already holding the branch lock sends just the metered guest to the VM.
export const executeBlueprintGuestOp = defineAsyncOp({
  ...limits,name:"blueprint.guest",plane:worker,
  inputSchema:obj({blueprintId:text,hookOrVerb:text,source:text,seed:bigint(),worldClockMs:num(),metered:opt(bool()),fuel:opt(num()),timeoutMs:opt(num())}),
  fn:(ctx,q)=>ctx.guard(q),
});

// CORE §16.7. A preview keeps its savepoint on the branch connection.
// Dispatch each guest with the same cursor RPC and cancellation as a verb.
export function blueprintGuestExecutor(supervisor:Pick<KernelSupervisor,"dispatch">,signal:AbortSignal):BlueprintExecutor {
  return {execute:(call,options)=>supervisor.dispatch(executeBlueprintGuestOp,call,{...options,signal})};
}
