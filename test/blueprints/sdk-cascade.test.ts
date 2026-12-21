// CORE §§2.1, 9.1, 14.1 CR1.7/9, API ch. 7, UX §§4.2–4.3. PostgreSQL
// and metered QuickJS share the same branch cuts and causal receipts.
import { latencyLimit, testLimitMs } from "../../scripts/test/limits";
import { expect, test } from "bun:test";
import { int, obj, str } from "@earendil-works/pi-schema";
import { openV5TestDb } from "../helpers/pg-v5";
import { KernelSupervisor, BlueprintWorkerPool } from "../../src/supervisor";
import * as cow from "../../src/kernel/cow";
import { portalAt, upsertPortal } from "../../src/kernel/spatial";
import { readState, readCut, storyRevisions, type Database, type EntityState } from "../../src/kernel/cow/read";
import { defineBlueprint, type BlueprintBundle, type BlueprintHookSpec } from "../../src/blueprints/sdk/schema";
import * as sdk from "../../src/blueprints";
import { deleteTurnFromSeq } from "../../src/pipeline/situations/truncate";
import { cascade } from "../../src/pipeline/blueprints";
import { listTier1Slots, upsertTier1Slot } from "../../src/minds/tiers";
import * as store from "../../src/blueprints/sdk/store";
import { runBlueprintHooks, invokeBlueprintVerb } from "../../src/blueprints/sdk/cascade";

const scope = {worldId:"garden",branchId:"main",actorSeat:"host"};
const invoke = {...scope,blueprintId:"garden",verb:"plant",audience:"gm_steward" as const,args:{entityId:"iris",count:2}};
const tick = {type:"onClockTick",scheduleId:"day",entityId:"iris",periodKey:"d1"};
const tickKey = {...scope,blueprintId:"garden",scheduleId:"day",entityId:"iris",periodKey:"d1"};
const hook = (hookId:string,handlerSource:string,options:Partial<BlueprintHookSpec>={}):BlueprintHookSpec=>
  ({hookId,event:"onEvent",priority:0,minGranularity:"narrative",handlerSource,...options});
const growth = `const count = (bp.component(event.entityId,"buds")?.count ?? 0) + 1;
  return { componentWrites:[{entityId:event.entityId,componentId:"buds",data:{ count }}] };`;
function garden(changes: Partial<BlueprintBundle>={}): BlueprintBundle {
  return defineBlueprint({
    id:"garden",semver:"1.0.0",title:"Gardens",description:"Local crops",guidanceFragments:[],
    defaultGranularity:"detailed",defaultRuleBindingPolicy:"log_and_reconcile",
    components:[{componentId:"buds",schema:obj({count:int()})}],relations:[],
    archetypes:[{archetypeId:"seed",label:"Seed",entityKind:"item",defaultComponents:{buds:{count:1}}}],
    verbs:[{name:"plant",title:"Plant",description:"Add buds",approvalPolicy:"auto",audience:"gm_steward",
      inputSchema:obj({entityId:str(),count:int()}),outputSchema:obj({count:int()}),
      wordedReceiptTemplate:"Planted {{args.count}} buds",handlerSource:"plant"}],
    guestSource:`function plant({args,bp}) {
      const count = (bp.component(args.entityId,"buds")?.count ?? 0) + args.count;
      return { output:{count}, componentWrites:[{entityId:args.entityId,componentId:"buds",data:{count}}],
        emitEvents:[{type:"planted",entityId:args.entityId}] };
    }`,
    hooks:[hook("daily",growth,{event:"onClockTick",scheduleId:"day"})],viewSpecs:[],...changes,
  });
}
async function seed(sql: Database) {
  await cow.createWorld(sql,{...scope,title:"Orchard",rphSessionId:"orchard"});
  await cow.commitKernelMutation(sql,{...scope,expectedHeadSeq:0,opKind:"opening",
    entities:["iris","rose"].map((entityId):EntityState=>({
      entityId,kind:"person",canonicalName:entityId,aliases:[],standing:"provisional",aliveOrIntact:true,
      pronouns:{subj:"they",obj:"them",poss:"their",refl:"themself"},createdAtTurnSeq:1,
    }))});
}
const child = {...scope,branchId:"child"};
async function fork(sql:Database) {
  return cow.createBranch(sql,{...child,parentBranchId:"main",label:"Child",rphSessionId:"sapling"});
}
async function buds(sql:Database,q:store.BlueprintWrite=scope) {
  return (await store.readBlueprintComponents(sql,{...q,entityIds:["iris"],blueprintId:"garden",componentId:"buds"}))[0]?.data;
}
function success<T extends {ok:boolean}>(r:T):Extract<T,{ok:true}> {
  if (!r.ok) throw new Error(JSON.stringify(r));
  return r as Extract<T,{ok:true}>;
}

test("pressures refresh and replace the oldest slot of their own emitter even at twelve slots",async()=>{
  await using db = await openV5TestDb();
  const {sql} = db;
  await using pool = new BlueprintWorkerPool();
  await seed(sql);
  const bundle = garden({
    salienceEmitters:[{emitterId:"heat",maxSlotsPerActor:2},{emitterId:"thirst",maxSlotsPerActor:1}],
    hooks:[hook("alerts","return { salienceSignals:event.data };")],
  });
  await store.mountBlueprint(sql,{...scope,bundle},pool);
  const actor = {...scope,actorId:"iris"};
  for (let i=1;i<=9;i++) await upsertTier1Slot(sql,{...actor,callerRole:"Keeper",slotId:"plan"+i,
    slotIndex:i,kind:"active_plan",text:"Plant row "+i,updatedAtTurnSeq:1});
  const heat = (text:string)=>({emitterId:"heat",actorId:"iris",text});
  const emit = (...data:ReturnType<typeof heat>[])=>sql.begin(tx=>cascade(tx,{...scope,
    events:[{type:"gardening",entityId:"iris",data}]},pool));
  await emit(heat("Sweating"),heat("Sunburn"),{...heat("Dry mouth"),emitterId:"thirst"});
  await emit(heat("Sweating"));
  await emit(heat("Dizzy"));
  const slots = await listTier1Slots(sql,actor);
  expect(slots).toHaveLength(12);
  expect(slots.filter(s=>s.kind==="active_plan")).toHaveLength(9);
  expect(slots.filter(s=>s.sourceBlueprintId==="garden").map(s=>s.text)).toEqual(["Sweating","Dizzy","Dry mouth"]);
});

test("forked components, mounts, stencils and period ledger retain their cuts through parent edits and Undo",async()=>{
  await using db = await openV5TestDb();
  const {sql} = db;
  await using pool = new BlueprintWorkerPool();
  await seed(sql);
  const b = garden();
  await store.mountBlueprint(sql,{...scope,bundle:b},pool);
  const planted = success(await invokeBlueprintVerb(sql,invoke,pool));
  expect(planted.wordedPreview).toBe("Planted 2 buds");
  const settled = success(await runBlueprintHooks(sql,{...scope,events:[tick,tick]},pool));
  expect(settled.hookCalls).toBe(1);
  expect(await buds(sql)).toEqual({count:3});
  await fork(sql);
  await cow.undoKernelReceipt(sql,{...scope,receiptId:settled.receiptId!,expectedHeadSeq:settled.headSeq});
  expect(await buds(sql)).toEqual({count:2});
  expect(await store.readBlueprintTick(sql,tickKey)).toBeUndefined();
  await store.configureBlueprint(sql,{...scope,blueprintId:b.id,config:{granularity:"off"}});
  await store.writeBlueprintArchetype(sql,{...scope,blueprintId:b.id,archetype:{...b.archetypes[0],label:"Fruit"}});
  for (const q of [child,{...scope,asOfStateSeq:settled.headSeq}]) {
    expect(await buds(sql,q)).toEqual({count:3});
    expect((await store.readBlueprintMounts(sql,q))[0].granularity).toBe("detailed");
    expect((await store.readBlueprintArchetypes(sql,q))[0].label).toBe("Seed");
    expect((await store.readBlueprintTick(sql,{...tickKey,...q}))?.receiptId).toBe(settled.receiptId);
  }
  expect(success(await runBlueprintHooks(sql,{...child,events:[tick]},pool)).hookCalls).toBe(0);
  const local = success(await invokeBlueprintVerb(sql,{...invoke,...child},pool));
  expect(await buds(sql,child)).toEqual({count:5});
  await cow.undoKernelReceipt(sql,{...child,expectedHeadSeq:local.headSeq,receiptId:local.receiptId!});
  expect(await buds(sql,child)).toEqual({count:3});
  expect((await store.readBlueprintArchetypes(sql,scope))[0].label).toBe("Fruit");
});

test("hook order uses rank, priority, Blueprint, hook and phase, then filters by granularity and pause",async()=>{
  await using db = await openV5TestDb();
  const {sql} = db;
  await using pool = new BlueprintWorkerPool();
  await seed(sql);
  const track = (id:string,priority:number,options:Partial<BlueprintHookSpec>={})=>hook(id,growth,{priority,...options});
  for (const bundle of [
    garden({id:"winter",hooks:[track("frost",1),track("snow",2,{minGranularity:"simulation"})]}),
    garden({id:"autumn",hooks:[track("wind",1),track("leaves",1),track("fruit",2,{minGranularity:"detailed"}),
      track("watch",3,{event:"beforeEvent"}),track("dusk",1,{event:"onTurnClose"})]}),
    garden({id:"harvest",dependencies:["autumn"],hooks:[track("gather",-2)]}),
    garden({id:"crop",dependencies:["harvest"],hooks:[track("grow",-5)]}),
  ]) await store.mountBlueprint(sql,{...scope,bundle},pool);
  const emit = async()=>success(await runBlueprintHooks(sql,{...scope,events:[{type:"farming",entityId:"iris"}]},pool));
  const order = ["autumn.watch","autumn.leaves","autumn.wind","winter.frost","autumn.fruit","harvest.gather","crop.grow"];
  expect((await emit()).hookOrder).toEqual(order);
  const change = (blueprintId:string,config:sdk.BlueprintConfig)=>store.configureBlueprint(sql,{...scope,blueprintId,config});
  await change("winter",{granularity:"simulation"});
  expect((await emit()).hookOrder).toEqual([...order.slice(0,5),"winter.snow",...order.slice(5)]);
  await change("autumn",{granularity:"narrative",pausedHooks:["leaves"]});
  await change("winter",{granularity:"off"});
  expect((await emit()).hookOrder).toEqual(["autumn.watch","autumn.wind","harvest.gather","crop.grow"]);
  expect(success(await runBlueprintHooks(sql,{...scope,events:[{type:"onTurnClose",entityId:"iris"}]},pool))
    .hookOrder).toEqual(["autumn.dusk"]);
  expect((await store.readBlueprintComponents(sql,{...scope,blueprintId:"autumn"}))[0].data).toEqual({count:11});
});

test("the 65th call, fifth level or exhausted WASM fuel or heap rolls back the root and pauses only the offender",async()=>{
  await using db = await openV5TestDb();
  const {sql} = db;
  await using pool = new BlueprintWorkerPool();
  await seed(sql);
  const fan = Array.from({length:65},(_,i)=>hook("fan"+i,growth,{eventFilter:"planted",priority:i}));
  const cases = [
    {id:"cpu",limitKind:"cpu_fuel",hooks:[hook("first",growth,{priority:-1}),hook("spin","while (true) {}")],offender:"spin"},
    {id:"memory",limitKind:"wasm_memory",hooks:[hook("grow","return { output:new ArrayBuffer(33*1048576) };")],offender:"grow"},
    {id:"depth",limitKind:"cyclic_reentrancy",hooks:[hook("loop","return { emitEvents:[event] };")],offender:"loop"},
    {id:"count",limitKind:"cascade_budget",hooks:fan,offender:"fan64"},
  ];
  for (const {id,limitKind,hooks,offender} of cases) {
    const m = await store.mountBlueprint(sql,{...scope,bundle:garden({id,hooks})},pool);
    const response = await invokeBlueprintVerb(sql,{...invoke,blueprintId:id,pauseOnFault:true},pool);
    expect(response).toMatchObject({ok:false,fault:{rollbackConfirmed:true,limitKind,blueprintId:id,hookOrVerb:offender,
      plainRemediation:expect.any(String)}});
    const [mount] = await store.readBlueprintMounts(sql,{...scope,blueprintId:id});
    expect(mount.pausedHooks).toEqual([offender]);
    expect(mount.turnSeq).toBe(m.headSeq+1);
    expect(await store.readBlueprintComponents(sql,scope)).toEqual([]);
    const [count] = await sql`SELECT count(*)::int n FROM rpe_v5.rpe_kernel_receipt WHERE op_kind LIKE 'blueprint.%'
      AND op_kind<>'blueprint.mount'`;
    expect(count.n).toBe(0);
    await store.configureBlueprint(sql,{...scope,blueprintId:id,config:{enabled:false}});
  }
}, testLimitMs);

test("approval, schema and audience precede writes, and preview rolls back every projection",async()=>{
  await using db = await openV5TestDb();
  const {sql} = db;
  await using pool = new BlueprintWorkerPool();
  await seed(sql);
  const b = garden();
  const mounted = await store.mountBlueprint(sql,{...scope,bundle:b,config:{
    verbApprovalPolicies:{plant:"owner_confirm"},
  }},pool);
  await expect(invokeBlueprintVerb(sql,{...invoke,audience:"pov_actor"},pool)).rejects.toThrow("viewer");
  await expect(invokeBlueprintVerb(sql,{...invoke,args:{count:"bad"}},pool)).rejects.toThrow("arguments");
  const preview = success(await invokeBlueprintVerb(sql,{...invoke,dryRun:true},pool));
  expect(preview.wordedPreview).toBe("Planted 2 buds");
  expect(preview.beforeAfterDiff.before.blueprints?.[0].value).toBeNull();
  expect(preview.beforeAfterDiff.after.blueprints?.[0].value).toMatchObject({data_jsonb:{count:2}});
  expect(preview.receiptId).toBeUndefined();
  const result = await invokeBlueprintVerb(sql,invoke,pool);
  if (result.ok || !result.pending) throw new Error("Missing approval");
  expect(await buds(sql)).toBeUndefined();
  expect(await invokeBlueprintVerb(sql,invoke,pool)).toEqual(result);
  await sql`UPDATE rpe_v5.rpe_pending_external_request SET status='approved' WHERE request_id=${result.requestId}`;
  const approved = {...invoke,approvalRequestId:result.requestId};
  await expect(invokeBlueprintVerb(sql,{...approved,args:{entityId:"iris",count:4}},pool)).rejects.toThrow("approval");
  expect(success(await invokeBlueprintVerb(sql,approved,pool)).headSeq).toBe(mounted.headSeq+1);
  await expect(invokeBlueprintVerb(sql,approved,pool)).rejects.toThrow("approval");
  expect(await buds(sql)).toEqual({count:2});
});

const amended = ()=>garden({semver:"2.0.0",evolveState:`(entityComponents,vOld,vNew)=>{
  if (vOld!=="1.0.0" || vNew!=="2.0.0" || !Object.isFrozen(entityComponents.buds)) throw Error("Unexpected input");
  return {buds:{count:entityComponents.buds.count*10}};
}`});

test("amendment visits only living inherited heads, freezes stamped history and supports one-receipt Undo",async()=>{
  await using db = await openV5TestDb();
  const {sql} = db;
  await using pool = new BlueprintWorkerPool();
  await seed(sql);
  await store.mountBlueprint(sql,{...scope,bundle:garden()},pool);
  await invokeBlueprintVerb(sql,invoke,pool);
  const last = success(await invokeBlueprintVerb(sql,{...invoke,args:{entityId:"rose",count:3}},pool));
  await fork(sql);
  await invokeBlueprintVerb(sql,invoke,pool);
  const q = {...child,bundle:amended(),expectedHeadSeq:last.headSeq};
  const preview = await sdk.previewBlueprintEvolution(sql,q,pool);
  expect(preview.frozenThroughTurnSeq).toBe(0);
  expect(preview.diffs.map(d=>d.after.buds)).toEqual([{count:20},{count:30}]);
  expect(await buds(sql,child)).toEqual({count:2});
  const upgrade = await sdk.commitBlueprintEvolution(sql,{...q,entityOverrides:{iris:{buds:{count:8}}}},pool);
  expect(upgrade.headSeq).toBe(last.headSeq+1);
  expect(await buds(sql,child)).toEqual({count:8});
  const [r] = await sql`SELECT op_kind,blueprint_semver FROM rpe_v5.rpe_kernel_receipt WHERE branch_id='child' LIMIT 1`;
  expect(r).toEqual({op_kind:"blueprint.evolve",blueprint_semver:"2.0.0"});
  expect((await store.readBlueprintComponents(sql,child)).map(row=>row.semver)).toEqual(["2.0.0","2.0.0"]);
  const historical = {...child,asOfStateSeq:last.headSeq};
  expect((await store.readBlueprintMounts(sql,historical))[0].semver).toBe("1.0.0");
  expect((await store.readBlueprintComponents(sql,historical)).map(row=>row.data)).toEqual([{count:2},{count:3}]);
  await cow.undoKernelReceipt(sql,{...child,expectedHeadSeq:upgrade.headSeq,receiptId:upgrade.receiptId});
  expect((await store.readBlueprintMounts(sql,child))[0].semver).toBe("1.0.0");
  expect((await store.readBlueprintComponents(sql,child)).map(row=>row.data)).toEqual([{count:2},{count:3}]);
  expect(await buds(sql,{...child,asOfStateSeq:upgrade.headSeq})).toEqual({count:8});
  expect(await buds(sql)).toEqual({count:4});
});

test("truncation restores the earliest suffix image for all projections and leaves a later fork intact",async()=>{
  await using db = await openV5TestDb();
  const {sql} = db;
  await using pool = new BlueprintWorkerPool();
  await seed(sql);
  const b = garden({hooks:[...garden().hooks,hook("late",growth,{event:"onTurnClose"})]});
  await store.mountBlueprint(sql,{...scope,bundle:b},pool);
  const first = success(await invokeBlueprintVerb(sql,invoke,pool));
  await sql`INSERT INTO rpe_v5.rpe_chronicle_turn
    (world_id,branch_id,turn_seq,committed_state_seq,active_take_id,workflow_kind,situations,phase_b1_status,phase_b2_status,created_at)
    VALUES('garden','main',1,${first.headSeq+1},'late','play','{}','settled','settled',1)`;
  await sql`INSERT INTO rpe_v5.rpe_chronicle_take
    (world_id,branch_id,turn_seq,take_id,pre_turn_state_seq,post_turn_state_seq,swipe_mode,prng_seed,provenance,created_at)
    VALUES('garden','main',1,'late',${first.headSeq},${first.headSeq+1},'initial',1,${sql.json({stateSeq:first.headSeq+1,realityId:"r1",startClock:0})},1)`;
  await invokeBlueprintVerb(sql,{...invoke,takeId:"late"},pool);
  await runBlueprintHooks(sql,{...scope,events:[{type:"onTurnClose",entityId:"iris"}]},pool);
  await store.writeBlueprintArchetype(sql,{...scope,blueprintId:b.id,archetype:{...b.archetypes[0],label:"Vine"}});
  await store.configureBlueprint(sql,{...scope,blueprintId:b.id,config:{granularity:"simulation"}});
  const settled = success(await runBlueprintHooks(sql,{...scope,events:[tick]},pool));
  const upgrade = await sdk.commitBlueprintEvolution(sql,{...scope,expectedHeadSeq:settled.headSeq,bundle:amended()},pool);
  await fork(sql);
  expect(await buds(sql)).toEqual({count:60});
  const deleted = await deleteTurnFromSeq(sql,{...scope,turnSeq:1,expectedHeadSeq:upgrade.headSeq});
  expect(deleted.headSeq).toBe(first.headSeq);
  expect(deleted.removedReceipts).toBe(6);
  expect(await buds(sql)).toEqual({count:2});
  expect(await store.readBlueprintTick(sql,tickKey)).toBeUndefined();
  expect((await store.readBlueprintMounts(sql,scope))[0]).toMatchObject({granularity:"detailed",semver:"1.0.0"});
  expect((await store.readBlueprintArchetypes(sql,scope))[0].label).toBe("Seed");
  for (const q of [child,{...scope,branchId:deleted.undoBranchId}]) {
    expect(await buds(sql,q)).toEqual({count:60});
    expect((await store.readBlueprintMounts(sql,q))[0].semver).toBe("2.0.0");
    expect((await store.readBlueprintTick(sql,{...tickKey,...q}))?.receiptId).toBe(settled.receiptId);
  }
});

test("multi-tick dry run pins world time, freezes inputs and repeats its rolls without changing Canon",async()=>{
  await using db = await openV5TestDb();
  const {sql} = db;
  await using supervisor = new KernelSupervisor();
  await seed(sql);
  const bundle = garden({guestSource:`function plant({args,bp,entities}) {
    if (!Object.isFrozen(args) || !Object.isFrozen(entities[0]) || !Object.isFrozen(bp)) throw Error("Mutable");
    bp.roll(12);
    const count = (bp.component(args.entityId,"buds")?.count ?? 0) + args.count;
    return { output:{ count:Date.now() }, componentWrites:[{entityId:args.entityId,componentId:"buds",data:{count}}]};
  }`});
  const base = {...scope,connectionUrl:db.connectionUrl};
  const verb = {verb:"plant",blueprintId:"garden",args:invoke.args,audience:invoke.audience};
  const scenario = {...base,bundle,seed:40n,ticks:[
    {clockAdvanceMs:10,verbs:[verb],events:[tick]},
    {clockAdvanceMs:30,verbs:[verb],events:[tick]},
  ]};
  const run = ()=>supervisor.dispatch(sdk.blueprintSandboxOp,scenario);
  const report = await run();
  expect(report.canonUntouched).toBe(true);
  expect(report.ticks.map(t=>t.hookCalls)).toEqual([1,0]);
  expect(report.ticks.map(t=>t.outcomes[0].output)).toEqual(report.ticks.map(t=>({count:t.clockMs})));
  expect(report.ticks[1].clockMs-report.ticks[0].clockMs).toBe(30);
  expect(report.ticks[1].entityDiffs[0].after.blueprints?.[0].value).toMatchObject({data_jsonb:{count:5}});
  expect(report.ticks[0].rolls).toHaveLength(1);
  expect(report.ticks.map(t=>t.rolls)).toEqual((await run()).ticks.map(t=>t.rolls));
  expect(await store.readBlueprintMounts(sql,scope)).toEqual([]);
  expect(await store.readBlueprintArchetypes(sql,scope)).toEqual([]);
  expect(await store.readBlueprintTick(sql,tickKey)).toBeUndefined();
  expect(await buds(sql)).toBeUndefined();
  const [head] = await sql`SELECT head_seq FROM rpe_v5.rpe_branch WHERE world_id='garden' AND branch_id='main' LIMIT 1`;
  expect(Number(head.head_seq)).toBe(1);
  const bad = await supervisor.dispatch(sdk.blueprintSandboxOp,{...scenario,
    bundle:garden({hooks:[hook("loop","for (;;) {}") ]})});
  expect(bad.fault).toMatchObject({rollbackConfirmed:true,limitKind:"cpu_fuel",hookOrVerb:"loop"});
  expect(await store.readBlueprintMounts(sql,scope)).toEqual([]);
});

test("Forge rejects invalid declarations, compiles selected friction on a worker and runs its guarded draft",async()=>{
  await using db = await openV5TestDb();
  const {sql} = db;
  await using supervisor = new KernelSupervisor();
  await seed(sql);
  const validate = (bundle:BlueprintBundle,peers:BlueprintBundle[]=[])=>supervisor.dispatch(sdk.validateBlueprintOp,{bundle,peers});
  await expect(validate(garden({guestSource:"function plant( {"}))).rejects.toThrow();
  await expect(validate(garden({guestSource:"Math.random = null; function plant() {}"}))).rejects.toThrow();
  await expect(validate(garden({dependencies:["rain"]}),[garden({id:"rain",dependencies:["garden"]})])).rejects.toThrow("Circular");
  await expect(validate(garden({components:[{componentId:"buds",schema:{type:"nonexistent"}}]}))).rejects.toThrow();
  await expect(validate(garden({viewSpecs:[{hostSlot:"gm.desk.panel",specId:"stats",title:"Stats",
    audiences:["gm_steward"],nodes:[{type:"KeyValueList",entries:[{label:"internal_key",value:1}]}]}]}))).rejects.toThrow("readable");
  const id = crypto.randomUUID();
  await sql`INSERT INTO rpe_v5.rpe_engine_friction (friction_id,world_id,branch_id,state_seq,actor_seat,summary,created_at)
    VALUES(${id},'garden','main',1,'host','Water rights',1)`;
  const actor = {actorKey:"garden:main"};
  const base = {worldId:"garden",branchId:"main",connectionUrl:db.connectionUrl};
  const draft = await supervisor.dispatch(sdk.seedBlueprintFromFrictionOp,{...base,frictionIds:[id]},actor);
  expect(draft.description).toBe("Water rights");
  expect((await validate(draft)).valid).toBe(true);
  const [link] = await sql`SELECT seeded_blueprint_draft_id FROM rpe_v5.rpe_engine_friction WHERE friction_id=${id} LIMIT 1`;
  expect(link.seeded_blueprint_draft_id).toBe(draft.id);
  await supervisor.dispatch(sdk.mountBlueprintOp,{...base,...scope,bundle:draft});
  const verb = {...base,...scope,blueprintId:draft.id,verb:"record",audience:invoke.audience,args:{entityId:"iris",note:"East bank"}};
  expect(success(await supervisor.dispatch(sdk.invokeBlueprintVerbOp,verb)).dryRun).toBe(true);
  expect(await store.readBlueprintComponents(sql,scope)).toEqual([]);
  const action = await supervisor.dispatch(sdk.invokeBlueprintVerbOp,{...verb,approved:true});
  expect(success(action).hookCalls).toBe(1);
  expect((await store.readBlueprintComponents(sql,scope))[0].data).toEqual({note:"East bank"});
  const guarded = await supervisor.dispatch(sdk.blueprintGuardOp,{...base,...scope,events:[
    {type:draft.hooks[0].eventFilter!,entityId:"iris",data:{note:"South bank"}},
  ]},actor);
  expect(success(guarded).hookCalls).toBe(1);
  expect((await store.readBlueprintComponents(sql,scope))[0].data).toEqual({note:"South bank"});
  const faulting = garden({id:"rainfall",hooks:[hook("overflow","for (;;) {}",{eventFilter:"storm",event:"beforeEvent"})]});
  await supervisor.dispatch(sdk.mountBlueprintOp,{...base,...scope,bundle:faulting});
  const fault = await supervisor.dispatch(sdk.blueprintGuardOp,{...base,...scope,events:[{type:"storm"}]},actor);
  expect(fault).toMatchObject({ok:false,fault:{rollbackConfirmed:true,hookOrVerb:"overflow"}});
});

test("Pi codemode recovers a committed prefix exactly once, rejects divergent history and serializes racing retries",async()=>{
  await using db = await openV5TestDb();
  const {sql} = db;
  await using pool = new BlueprintWorkerPool();
  await seed(sql);
  const m = await store.mountBlueprint(sql,{...scope,bundle:garden()},pool);
  const base = {...scope,audience:invoke.audience};
  const ns = await sdk.createBlueprintCodemodeNamespace(sql,base,pool);
  expect(ns.tools.map(t=>[t.name,t.replay])).toEqual([["bp.garden.plant","safe"]]);
  expect(ns.program("await bp.garden.plant({entityId:'iris',count:1});").code).toContain('tools["bp.garden.plant"]');
  expect((await sdk.createBlueprintCodemodeNamespace(sql,{...scope,audience:"pov_actor"},pool)).tools).toEqual([]);
  const step = {blueprintId:"garden",verb:"plant",args:invoke.args};
  const batch = {...base,runId:"run",expectedHeadSeq:m.headSeq,calls:[step,{...step,args:{count:3,entityId:"iris"}}]};
  await expect(sdk.runBlueprintCodemodeBatch(sql,{...batch,calls:[step,{...step,args:{}}]},pool)).rejects.toThrow("arguments");
  expect(await buds(sql)).toEqual({count:2});
  const [a,b] = await Promise.all([sdk.runBlueprintCodemodeBatch(sql,batch,pool),sdk.runBlueprintCodemodeBatch(sql,batch,pool)]);
  expect(a[0].replayed && b[0].replayed).toBe(true);
  expect(a[1].replayed).not.toBe(b[1].replayed);
  expect(success(a[1].result).receiptId).toBe(success(b[1].result).receiptId);
  const replay = await sdk.runBlueprintCodemodeBatch(sql,batch,pool);
  expect(replay.map(r=>r.replayed)).toEqual([true,true]);
  expect(success(replay[1].result).output).toEqual({count:5});
  await expect(sdk.runBlueprintCodemodeBatch(sql,{...batch,calls:[batch.calls[1]]},pool)).rejects.toThrow("divergence");
  expect(await buds(sql)).toEqual({count:5});
});

test("six inherited slot bindings preserve vague amounts, obey the membrane and run with no VM on control-main",async()=>{
  await using db = await openV5TestDb();
  const {sql} = db;
  await using supervisor = new KernelSupervisor();
  await seed(sql);
  const amount = {kind:"vague",band:"modest",prose:"A handful of coins"} as const;
  const exact = {kind:"exact",value:2,unit:"coins",minorUnits:2} as const;
  expect(sdk.isVagueAmount(amount)).toBe(true);
  expect(sdk.formatScalarAmount(amount)).toBe(amount.prose);
  expect(sdk.addScalarAmounts(exact,exact)).toEqual({...exact,value:4});
  const sum = sdk.addScalarAmounts(amount,exact);
  expect(sdk.isVagueAmount(sum)).toBe(true);
  expect(sdk.formatScalarAmount(sum)).toContain(amount.prose);
  expect(sdk.formatScalarAmount(sum)).not.toMatch(/\$0|NaN/);
  const bundle = garden({
    components:[{componentId:"cash",schema:sdk.scalarAmountSchema}],archetypes:[],hooks:[],
    verbs:[{...garden().verbs[0],inputSchema:obj({entityId:str(),amount:sdk.scalarAmountSchema}),
      outputSchema:sdk.scalarAmountSchema,wordedReceiptTemplate:"Paid {{args.amount}}",
      handlerSource:"return {output:args.amount,componentWrites:[{componentId:'cash',entityId:args.entityId,data:args.amount}]};"}],
    viewSpecs:sdk.VIEW_SPEC_HOST_SLOTS.map((hostSlot,i)=>({
      specId:"panel"+i,hostSlot,title:"Purse",audiences:hostSlot==="gm.desk.panel" ? ["gm_steward"] : ["pov_actor"],
      nodes:[{type:"MetricRow",items:[{label:"Balance",value:"Unknown"}]}],
      bindings:[{target:"0.items.0.value",componentId:"cash",path:""}],
    })),
  });
  const base = {...scope,connectionUrl:db.connectionUrl};
  await supervisor.dispatch(sdk.mountBlueprintOp,{...base,bundle});
  const debit = (value:sdk.ScalarAmount)=>supervisor.dispatch(sdk.invokeBlueprintVerbOp,
    {...base,...invoke,args:{entityId:"iris",amount:value}});
  const prior = success(await debit(amount));
  expect(prior.wordedPreview).toBe("Paid "+amount.prose);
  await fork(sql);
  await debit(exact);
  const {bindHostSlotViewSpecs:op} = sdk.defineBlueprintReadOperations(sql);
  const viewerMembrane = {audiences:["pov_actor","gm_steward"] as sdk.BlueprintAudience[],veilState:"open" as const,povEntityId:"iris"};
  const read = (hostSlot:sdk.HostSlot)=>supervisor.runAsync(op,{worldId:"garden",branchId:"child",hostSlot,entityId:"iris",viewerMembrane});
  const timings:number[] = [];
  for (const slot of sdk.VIEW_SPEC_HOST_SLOTS) {
    const times:number[] = [];
    for (let i=0;i<12;i++) {
      const start = performance.now();
      const rows = await read(slot);
      times.push(performance.now()-start);
      expect(rows[0]?.nodes).toEqual([{type:"MetricRow",items:[{label:"Balance",value:amount}]}]);
    }
    timings.push(times.sort((a,b)=>a-b)[6]);
  }
  console.log("Inherited ViewSpec medians in ms",timings);
  expect(Math.max(...timings)).toBeLessThan(latencyLimit(5));
  const wiki = {...scope,hostSlot:"wiki.entity.infobox" as const,entityId:"iris",viewerMembrane};
  expect((await sdk.bindHostSlotViewSpecs(sql,wiki))[0].nodes[0]).toMatchObject({items:[{label:"Balance",value:exact}]});
  expect((await sdk.bindHostSlotViewSpecs(sql,{...wiki,asOfStateSeq:prior.headSeq}))[0].nodes[0])
    .toMatchObject({items:[{label:"Balance",value:amount}]});
  expect(await sdk.bindHostSlotViewSpecs(sql,{...wiki,hostSlot:"gm.desk.panel",
    viewerMembrane:{...viewerMembrane,veilState:"down"}})).toEqual([]);
  expect(await sdk.bindHostSlotViewSpecs(sql,{...wiki,hostSlot:"play.pov.folio",entityId:"rose"})).toEqual([]);
  expect(await sdk.bindHostSlotViewSpecs(sql,{...wiki,hostSlot:"cast.dossier.tab",entityId:"rose"})).toEqual([]);
  expect(await sdk.bindHostSlotViewSpecs(sql,{...wiki,viewerMembrane:{...viewerMembrane,visibleEntityIds:[]}})).toEqual([]);
  await supervisor.dispatch(sdk.configureBlueprintOp,{...base,blueprintId:"garden",config:{enabled:false}},{actorKey:"garden:main"});
  expect(await sdk.bindHostSlotViewSpecs(sql,{...wiki,hostSlot:"world.atlas.lens"})).toEqual([]);
});

test("promoted rehearsal overrides retain a reversible parent preimage and discarded overrides leave no local rows",async()=>{
  await using db = await openV5TestDb();
  const {sql} = db;
  await using pool = new BlueprintWorkerPool();
  await seed(sql);
  await store.mountBlueprint(sql,{...scope,bundle:garden()},pool);
  const initial = success(await invokeBlueprintVerb(sql,invoke,pool));
  for (const branchId of ["trial","keep"]) {
    await cow.createRehearsalFork(sql,{...scope,branchId,parentBranchId:"main",rphSessionId:branchId,label:branchId});
    const q = {...scope,branchId};
    const config = await store.configureBlueprint(sql,{...q,blueprintId:"garden",config:{granularity:"simulation"}});
    const update = success(await invokeBlueprintVerb(sql,{...invoke,...q},pool));
    if (branchId==="trial") {
      await cow.discardRehearsal(sql,{...q,expectedHeadSeq:update.headSeq});
      const [r] = await sql`SELECT count(*)::int AS n FROM rpe_v5.rpe_blueprint_mount WHERE branch_id='trial'`;
      expect(r.n).toBe(0);
      expect(await buds(sql)).toEqual({count:2});
    } else {
      await cow.promoteRehearsalToCanon(sql,{...q,expectedHeadSeq:update.headSeq,expectedParentHeadSeq:initial.headSeq});
      expect((await store.readBlueprintMounts(sql,scope))[0].granularity).toBe("simulation");
      expect(await buds(sql)).toEqual({count:4});
      expect(await buds(sql,{...scope,asOfStateSeq:config.headSeq})).toEqual({count:2});
      await cow.undoKernelReceipt(sql,{...scope,expectedHeadSeq:update.headSeq,receiptId:update.receiptId!});
      expect(await buds(sql)).toEqual({count:2});
    }
  }
});

test("a cross-pack signatory grant reaches dependent hooks and Undo reverses the complete causal envelope",async()=>{
  await using db = await openV5TestDb();
  const {sql} = db;
  await using pool = new BlueprintWorkerPool();
  await seed(sql);
  const permeability = {traversal:{state:"closed"},visual:{state:"opaque"},
    acoustic:{attenuationDb:36}} as const;
  await cow.commitKernelMutation(sql,{...scope,expectedHeadSeq:1,opKind:"places",entities:["orchard","path"]
    .map((entityId):EntityState=>({entityId,kind:"place",standing:"provisional",canonicalName:entityId,aliases:[],
      aliveOrIntact:true,createdAtTurnSeq:2,pronouns:{subj:"it",obj:"it",poss:"its",refl:"itself"}}))});
  await upsertPortal(sql,{...scope,expectedHeadSeq:2,portal:{portalId:"gate",fromRealityId:"r1",toRealityId:"r1",
    fromPlaceId:"orchard",toPlaceId:"path",bidirectional:true,permeability}});
  const orgs = garden({id:"orgs",hooks:[],guestSource:`function plant({args}) {
    return {output:{count:args.count},authorityGrants:[{entityId:args.entityId,authority:"signatory"}],
      emitEvents:[{type:"authorized",entityId:args.entityId}]};
  }`});
  const economy = garden({id:"economy",dependencies:["orgs"],verbs:[],salienceEmitters:[{emitterId:"pressure",maxSlotsPerActor:1}],
    hooks:[hook("pay",`const who = event.entityId;
      if (!bp.entity(who).competence.authorityGrants.includes("signatory")) throw Error("Missing authority");
      return {
        entityPatches:[{entityId:who,attributes:{paid:true}}],
        componentWrites:[{entityId:who,componentId:"buds",data:{count:8}}],
        salienceSignals:[{emitterId:"pressure",actorId:who,text:"Funds are low"}],
        archetypeWrites:[{archetypeId:"new",entityKind:"item",label:"Crop",defaultComponents:{buds:{count:2}}}],
        portalModifiers:[{portalId:"gate",permeability:${JSON.stringify({...permeability,traversal:{state:"open"}})}}],
        horizonUpdates:[{horizonId:"delivery",kind:"quest",title:"Shipment",payload:{paid:true}}]
      };`,{eventFilter:"authorized"})]});
  await store.mountBlueprint(sql,{...scope,bundle:orgs},pool);
  await store.mountBlueprint(sql,{...scope,bundle:economy},pool);
  const sale = success(await invokeBlueprintVerb(sql,{...invoke,blueprintId:"orgs"},pool));
  expect(sale.salienceSignals[0]).toMatchObject({blueprintId:"economy",actorId:"iris",emitterId:"pressure"});
  const read = async()=>{
    const c = await readCut(sql,scope);
    const [story] = await sql`SELECT title FROM (${storyRevisions(sql,c,{horizonId:"delivery"})}) h WHERE NOT deleted LIMIT 1`;
    const who = await readState(sql,c,"iris");
    return {gate:(await portalAt(sql,c,"gate"))?.permeability.traversal.state,title:story?.title,
      actor:who?.attributes,rights:who?.competence?.authorityGrants,stencils:(await store.readBlueprintArchetypes(sql,scope)).length};
  };
  expect(await read()).toEqual({gate:"open",title:"Shipment",actor:{paid:true},rights:["signatory"],stencils:3});
  await cow.undoKernelReceipt(sql,{...scope,expectedHeadSeq:sale.headSeq,receiptId:sale.receiptId!});
  expect(await read()).toEqual({gate:"closed",title:undefined,actor:undefined,rights:undefined,stencils:2});
  expect(await store.readBlueprintComponents(sql,scope)).toEqual([]);
});
