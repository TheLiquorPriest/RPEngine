// CORE §§1.3, 9.1, API ch. 7. Dispatchable server-owned exports. The
// control plane keeps its pooled reader. Guests only run on a worker arena.
import { arr, bigint, bool, int, map, num, obj, oneOf, opt, str, union, unknown, type Schema } from "@earendil-works/pi-schema";
import { AsyncDisposableHandle, defineAsyncOp, defineSyncOp } from "../supervisor";
import { atomic, type Database } from "../kernel/cow/read";
import { deriveDeterministicSeed } from "../kernel/sovereignty/prng";
import { BlueprintAudienceSchema, VIEW_SPEC_HOST_SLOTS } from "./viewspec";
import { BlueprintConfigSchema as config, BlueprintBundleSchema, BlueprintDefinitionSchema, BlueprintEventSchema, creativeExports, id, text } from "./sdk/schema";
import { hydrateViewSpecV2 } from "./sdk/hydrate";
import { configureBlueprint, mountBlueprint, readBlueprintMounts } from "./sdk/store";
import { invokeBlueprintVerb, runBlueprintHooks } from "./sdk/cascade";
import { runBlueprintCodemodeBatch } from "./sdk/codemode";
import type { BlueprintExecutor } from "./sdk/runtime";
import { runBlueprintSandbox } from "./sandbox";
import { commitBlueprintEvolution, previewBlueprintEvolution } from "./evolve";
import { bindHostSlotViewSpecs, seedBlueprintFromFriction, validateBlueprintBundle } from "./forge";

import { instantiateStarterWorld } from "./starters";
import { ALL_FIRST_PARTY_BLUEPRINTS, FIRST_PARTY_BLUEPRINT_MAP } from "./packs";
import { worldSurfaceVoiceSchema } from "../kernel/types";
export * from "./starters";
export * from "./packs";
export * from "./viewspec";
export * from "./sdk/schema";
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
  obj({...options,...verb,...approval,audience:BlueprintAudienceSchema}),invokeBlueprintVerb);
const hooks = obj({...options,events:arr(BlueprintEventSchema)});
export const blueprintHooksOp = operation("blueprint.hooks",worker,hooks,runBlueprintHooks);
export const blueprintGuardOp = operation("blueprint.guard",actor,hooks,runBlueprintHooks);
export const previewBlueprintEvolutionOp = operation("blueprint.evolve.preview",worker,obj(evolution),previewBlueprintEvolution);
export const commitBlueprintEvolutionOp = operation("blueprint.evolve.commit",worker,
  obj({...evolution,expectedHeadSeq:nonnegative}),commitBlueprintEvolution);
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
    const mounted = new Set((await readBlueprintMounts(tx,q)).filter(m=>m.bundle).map(m=>m.blueprintId));
    let expectedHeadSeq = q.expectedHeadSeq;
    async function install(key:string) {
      const bundle = FIRST_PARTY_BLUEPRINT_MAP.get(key);
      if (!bundle) throw new RangeError("Unknown Blueprint");
      for (const dep of bundle.dependencies ?? []) if (!mounted.has(dep)) await install(dep);
      const result = await mountBlueprint(tx,{...q,bundle,expectedHeadSeq,config:key===q.blueprintId ? q.config : {}},executor);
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
