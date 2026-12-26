// CORE §§1.3, 9.1, API ch. 7. Dispatchable server-owned exports. The
// control plane keeps its pooled reader. Guests only run on a worker arena.
import { arr, bigint, bool, int, map, num, obj, oneOf, opt, str, union, unknown, type Schema } from "@earendil-works/pi-schema";
import { AsyncDisposableHandle, defineAsyncOp, defineSyncOp } from "../supervisor";
import { blueprintRows } from "../kernel/cow/projections";
import type { TransactionSql } from "postgres";
import { recordDelta } from "./sdk/records";
import { atomic, effective, type Cut, type Database } from "../kernel/cow/read";
import { deriveDeterministicSeed } from "../kernel/sovereignty/prng";
import { BlueprintAudienceSchema, VIEW_SPEC_HOST_SLOTS } from "./viewspec";
import { BlueprintConfigSchema as config, BlueprintBundleSchema, BlueprintDefinitionSchema, BlueprintEventSchema, creativeExports, id, text } from "./sdk/schema";
import { hydrateViewSpecV2 } from "./sdk/hydrate";
import { type BlueprintMount,configureBlueprint, lockedCut, mountBlueprint, mountsAt, persistDeltas } from "./sdk/store";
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
export { definePackV53,type PackV53Declarations } from "./sdk/declarations";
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
export async function localCalendars(sql:Database,c:Cut,start:number,end:number,limit:number,scheduled:string[]=[]) {
  return sql`with local_dates as (
    select place_id, coalesce(data_jsonb->'config','{}'::jsonb) as config
    from (${blueprintRows(sql,c,"record",{blueprintId:"calendar-culture",componentId:"calendars"})}) p
    where status_key='local'
  ), calendars as (
    select place_id,config,((coalesce((config->>'offsetMinutes')::numeric,0)
      -coalesce((config->>'dayStartMinutes')::numeric,0))*60000
      -coalesce((config->>'epochClockMs')::numeric,0)) as shift from local_dates
  ) select place_id as "entityId",config,floor((${end}+shift)/86400000)::text as day from calendars
    where floor((${start}+shift)/86400000)<floor((${end}+shift)/86400000)
      or place_id=any(${scheduled}::text[])
    order by place_id limit ${limit}`;
}

export async function includeAccountOwners(sql:Database,c:Cut,ids:Set<string>) {
  if (!ids.size) return;
  const blueprintId="economy-core";
  const owners=await sql`with flows as (
    select data_jsonb from (${blueprintRows(sql,c,"record",{blueprintId,componentId:"recurring_flows"})}) f
    where owner_entity_id=any(${[...ids]}::text[]) and status_key='active' and parent_record_id='payday_1_15'
  ), selected as (
    select unnest(${[...ids]}::text[]) as id
    union all select data_jsonb->>'sourceAccountId' from flows
    union all select data_jsonb->>'destAccountId' from flows
  ) select distinct owner_entity_id from (${blueprintRows(sql,c,"record",{blueprintId,componentId:"accounts"})}) a
    where owner_entity_id is not null and (record_id in (select id from selected)
      or target_entity_id=any(${[...ids]}::text[])) limit 201`;
  if (owners.length>200) throw new RangeError("Too many payment participants for one settlement");
  for (const row of owners) ids.add(row.owner_entity_id);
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
// CORE §15.4. Stage the provider and dependent under one branch lock. A
// preview uses the same evolution code and rolls both revisions back.
const bank="economy-modern-banking",core="economy-core";
export function pairedUpgrade(m?:BlueprintMount) {
  return !!m?.bundle && (m.blueprintId===core || m.blueprintId===bank) && m.semver==="2.0.0" &&
    FIRST_PARTY_BLUEPRINT_MAP.get(m.blueprintId)?.semver==="2.1.0";
}
// CORE §15.4. The pack freezes the last visible observation and its audience
// during evolution. Never seed a viewer from the legal fleet position.
export function vehicleUpgrade(m?:BlueprintMount) {
  const next=FIRST_PARTY_BLUEPRINT_MAP.get("vehicles");
  return !!m?.bundle && m.blueprintId==="vehicles" && !m.bundle.tables?.some(t=>t.tableId==="vehicle_sightings") &&
    !!next?.tables?.some(t=>t.tableId==="vehicle_sightings") && Bun.semver.order(next.semver,m.semver)>0;
}
async function evolveVehicles(tx:TransactionSql,q:EvolutionRequest & {expectedHeadSeq:number},executor:BlueprintExecutor) {
  const cut=await lockedCut(tx,q);
  const table=q.bundle.tables?.find(t=>t.tableId==="vehicle_sightings");
  const [prior]=await mountsAt(tx,cut,"vehicles");
  const result=await commitBlueprintEvolution(tx,q,executor);
  if (!table || !prior?.bundle || prior.bundle.tables?.some(t=>t.tableId===table.tableId)) return result;
  const blueprintId="vehicles",tableId=table.tableId;
  let cursor=["","",""],seeded=0;
  for (;;) {
    q.signal?.throwIfAborted();
    const current=await lockedCut(tx,{...q,expectedHeadSeq:result.headSeq});
    const fleet=blueprintRows(tx,current,"record",{blueprintId,componentId:"fleet_records",allRealities:true});
    // Page by viewer as well as vehicle so one large grant list cannot fill a receipt.
    const page=await tx`select f.reality_id,f.record_id,f.data_jsonb->>'vehicleEntityId' vehicle_id,
        (f.data_jsonb->'initialSighting')-'visibleToEntityIds' d,v.viewer_id
      from (${fleet}) f cross join lateral (
        select distinct value viewer_id from jsonb_array_elements_text(f.data_jsonb#>'{initialSighting,visibleToEntityIds}')
      ) v join (${effective(tx,current,true)}) e on e.reality_id=f.reality_id and e.entity_id=v.viewer_id
      where (f.reality_id,f.record_id,v.viewer_id)>(${cursor[0]},${cursor[1]},${cursor[2]})
        and not e.deleted and e.alive_or_intact
      order by f.reality_id,f.record_id,v.viewer_id limit 50`;
    if (!page.length) break;
    const batch=page.map(({d,record_id:vehicleRecordId,reality_id,vehicle_id:vehicleEntityId,viewer_id:viewerId})=>{
      const sightingId=JSON.stringify([vehicleRecordId,viewerId]);
      const {position:pos,...observation}=d,detail=d.observedPlaceLabel;
      const geometry={x:pos?.x ?? 0,y:pos?.y ?? 0,label:d.label,...(detail ? {detail} : {}),
        visibleToEntityIds:[viewerId],entityId:vehicleEntityId,lastKnownBy:[viewerId]};
      return recordDelta({...current,realityId:reality_id},{blueprintId,tableId,recordId:sightingId},table,{
        ...observation,sightingId,vehicleRecordId,vehicleEntityId,ownerEntityId:viewerId,geometry,visibleToEntityIds:[viewerId]});
    });
    const existing=await tx`select reality_id,record_id from (${blueprintRows(tx,current,"record",{
      blueprintId,componentId:tableId,allRealities:true,entityIds:batch.map(r=>r.key.record_id)})}) s
      where (reality_id,record_id) in (select * from unnest(${batch.map(r=>r.key.reality_id)}::text[],
        ${batch.map(r=>r.key.record_id)}::text[])) limit ${batch.length}`;
    const edits=batch.filter(({key:k})=>!existing.some(r=>r.reality_id===k.reality_id && r.record_id===k.record_id));
    if (edits.length) {
      Object.assign(result,await persistDeltas(tx,current,q,q.bundle,"blueprint.evolve",edits));
      result.batches++;
      seeded+=edits.length;
    }
    if (page.length<50) break;
    const last=page.at(-1)!;
    cursor=[last.reality_id,last.record_id,last.viewer_id];
  }
  return {...result,seededSightings:seeded};
}
async function evolvePair(sql:Database,q:EvolutionRequest,executor:BlueprintExecutor,preview:boolean) {
  return atomic(sql,tx=>tx.savepoint(async sub=>{
    const cut=await lockedCut(sub,q);
    let expectedHeadSeq=cut.seq;
    if (q.bundle.id===bank && q.bundle.semver==="2.1.0") {
      const [provider]=await mountsAt(sub,cut,core);
      if (pairedUpgrade(provider)) {
        const result=await commitBlueprintEvolution(sub,{worldId:q.worldId,branchId:q.branchId,realityId:q.realityId,
          actorSeat:q.actorSeat,signal:q.signal,expectedHeadSeq,bundle:FIRST_PARTY_BLUEPRINT_MAP.get(core)!,oldVersion:provider.semver},executor);
        expectedHeadSeq=result.headSeq;
      }
    }
    const request={...q,expectedHeadSeq};
    if (q.bundle.id==="vehicles" && q.bundle.tables?.some(t=>t.tableId==="vehicle_sightings")) {
      const result=await evolveVehicles(sub,request,executor);
      if (!preview) return result;
      const {receiptId,headSeq,stateSeq,turnSeq,literaryTurnSeq,realityId,...summary}=result;
      await sub.rollback();
      return summary;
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
export const mountFirstPartyOp = operation("blueprint.firstParty",worker,obj({...write,blueprintId:id,config}),
  (sql,q,executor)=>atomic(sql,async tx=>{
    const cut = await lockedCut(tx,q);
    const prior = new Map((await mountsAt(tx,cut)).filter(m=>m.bundle).map(m=>[m.blueprintId,m]));
    const mounted = new Set([...prior.values()].filter(m=>m.enabled && m.granularity!=="off").map(m=>m.blueprintId));
    let expectedHeadSeq = cut.seq;
    async function install(key:string) {
      const bundle = FIRST_PARTY_BLUEPRINT_MAP.get(key);
      if (!bundle) throw new RangeError("Unknown Blueprint");
      for (const dep of bundle.dependencies ?? []) if (!mounted.has(dep) ||
          key===bank && bundle.semver==="2.1.0" && dep===core && pairedUpgrade(prior.get(dep))) await install(dep);
      const existing=prior.get(key);
      const settings=key===q.blueprintId ? q.config : {enabled:true,
        ...(existing?.granularity==="off" && {granularity:existing.bundle!.defaultGranularity})};
      if (existing && (pairedUpgrade(existing) || vehicleUpgrade(existing))) {
        const evolve=key==="vehicles" ? evolveVehicles : commitBlueprintEvolution;
        const result=await evolve(tx,{...q,bundle,expectedHeadSeq,oldVersion:existing.semver},executor);
        expectedHeadSeq=result.headSeq;
        prior.set(key,{...existing,bundle,semver:bundle.semver});
        if (mounted.has(key) && (key!==q.blueprintId || !Object.keys(settings).length)) return result;
      }
      const request={...q,blueprintId:key,expectedHeadSeq,config:settings};
      const result=existing ? await configureBlueprint(tx,request) : await mountBlueprint(tx,{...request,bundle},executor);
      expectedHeadSeq=result.headSeq;
      mounted.add(key);
      return result;
    }
    return await install(q.blueprintId);
  }));

// A caller already holding the branch lock sends just the metered guest to the VM.
export const executeBlueprintGuestOp = defineAsyncOp({
  ...limits,name:"blueprint.guest",plane:worker,
  inputSchema:obj({blueprintId:text,hookOrVerb:text,source:text,seed:bigint(),worldClockMs:num(),metered:opt(bool()),fuel:opt(num()),timeoutMs:opt(num())}),
  fn:(ctx,q)=>ctx.guard(q),
});
