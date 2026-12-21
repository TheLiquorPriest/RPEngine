// CORE §§3.3, 5–7, 9, 13.1 and 14.1, API §§2–7, 11 and 12. Real PG, worker arenas, Pi sessions and Chrome-facing responses.
import { testLimitMs } from "../../scripts/test/limits";
import { createTestServerDatabaseUrl } from "../helpers/pg-v5";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdir,mkdtemp,rm,writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { contentText,fauxAssistantMessage,fauxProvider } from "@earendil-works/pi-ai";
import { obj,int,str } from "@earendil-works/pi-schema";
import { HostToolsContract } from "rp-harness/contracts";
import { createCredentialStore,createRphModels,openRoomClient,openSessionClient } from "rp-harness";
import { createRpeV5Server } from "../../src/api";
import { runOfflineV4Migration } from "../../src/kernel";
import { readState,readCut,realityAt } from "../../src/kernel/cow/read";
import { listTier1Slots } from "../../src/minds/tiers";
import { ALL_FIRST_PARTY_BLUEPRINTS,STARTER_WORLD_MANIFESTS,readBlueprintComponents,readBlueprintMounts,mountBlueprintOp,
  type BlueprintBundle, type BlueprintHookSpec } from "../../src/blueprints";
import { runPhaseA0Barrier } from "../../src/pipeline/phase-a";
import { runPhaseB1Settlement } from "../../src/pipeline/phase-b1";
import { material } from "../../src/pipeline/blueprints";
import { RPE_V5_TOOL_NAMES,RPH_BUILTIN_TOOL_NAMES } from "../guidance/rpe-v5-tools";

const dataDir=await mkdtemp(join(tmpdir(),"forge-")),ownerKey=crypto.randomUUID();
const owner={authorization:"Bearer "+ownerKey};
let app:Awaited<ReturnType<typeof createRpeV5Server>>;
async function api(path:string,method="GET",input?:unknown,headers:Record<string,string>=owner,status=200,url=app.url) {
  const r=await fetch(url+"/api/v1"+path,{method,headers:{...headers,"content-type":"application/json"},body:JSON.stringify(input)});
  const data=await r.json() as any;
  expect(r.status,path+" "+JSON.stringify(data.error)).toBe(status);
  return data;
}
async function start() {
  const {worldId,headSeq}=await api("/worlds","POST",{starterId:"modern_slice_of_life"});
  const w="/worlds/"+worldId,b=w+"/branches/main",scope={worldId,branchId:worldId+":main"};
  const config=(id:string,q:object={})=>api(b+"/blueprints/"+id+"/config","PATCH",q);
  const verb=(bp:string,v:string,args:object,rest:object={},status=200)=>api(b+"/blueprints/"+bp+"/verbs/"+v+"/invoke",
    "POST",{args,...rest},owner,status);
  return {w,b,headSeq,scope,config,verb};
}
async function player(b:string) {
  const {token}=await api(b+"/invites","POST",{seatId:"kit",label:"Mechanic"});
  const r=await fetch(app.url+"/api/v1/auth/join/"+token,{method:"POST"});
  return {cookie:r.headers.get("set-cookie")!.split(";")[0],"x-rpe-csrf":r.headers.get("x-rpe-csrf")!};
}
const spend={accountId:"kit-bank",direction:"expense",amountMinor:1500,currency:"USD",memo:"Lunch"};
beforeAll(async()=>{
  app=await createRpeV5Server({dataDir,databaseUrl: await createTestServerDatabaseUrl(),port:0,ownerKey});
  expect(app.pg.pgVersion).toStartWith("17.");
  await app.pg.sql`create schema if not exists old`;
  await app.pg.sql`create table if not exists old.world(id text primary key,name text)`;
  await app.pg.sql`insert into old.world values ('before','Crossing') on conflict do nothing`;
  expect((await app.supervisor.dispatch(runOfflineV4Migration,{connectionUrl:app.pg.connectionUrl,sourceSchema:"old"})).status).toBe("completed");
}, testLimitMs);
afterAll(async()=>{await app?.close();await rm(dataDir,{recursive:true,force:true});});

const garden:BlueprintBundle={id:"orchard",semver:"1.2.3-beta.1+review",title:"Orchard",description:"Fruit on each tree.",
  guidanceFragments:[],defaultGranularity:"detailed",defaultRuleBindingPolicy:"log_and_reconcile",
  components:[{componentId:"fruit",schema:obj({appleCount:int(),tree_note:str()})}],archetypes:[],relations:[],viewSpecs:[],
  verbs:[{name:"pick",title:"Pick fruit",description:"Pick one apple.",audience:"gm_steward",approvalPolicy:"auto",
    inputSchema:obj({entityId:str()}),outputSchema:int(),
    handlerSource:'const count=(bp.component(args.entityId,"fruit")?.appleCount ?? 0)+1; return {output:count,componentWrites:[{entityId:args.entityId,componentId:"fruit",data:{appleCount:count,tree_note:"Ripe"}}]};'}],
  hooks:[]};

test("offline Forge drafts typed fields, executable actions, hooks and bound panels without replacing the description",async()=>{
  const {w,b,scope,config,verb}=await start();
  const path="/workshop/blueprints/orchard/draft-change";
  const instruction="Add an integer field pearCount to fruit and add a verb named harvest and add an onEvent hook named basket and add a MetricRow for appleCount";
  const edit=await api(w+path,"POST",{bundle:garden,instruction});
  expect(edit).toMatchObject({source:"deterministic_ast",validation:{valid:true},
    bundle:{semver:"1.2.4",description:garden.description}});
  expect(edit.bundle.components[0].schema.properties.pearCount.type).toBe("integer");
  expect(edit.bundle.verbs[1]).toMatchObject({name:"harvest",approvalPolicy:"preview_before_commit"});
  expect(edit.bundle.hooks[0]).toMatchObject({event:"onEvent",hookId:"basket"});
  expect(edit.bundle.viewSpecs[0]).toMatchObject({nodes:[{type:"MetricRow",items:[{label:"Apple Count"}]}],
    bindings:[{componentId:"fruit",path:"appleCount"}]});
  const extra=await api(b+path,"POST",{bundle:garden,instruction:"Add an Apple Weight field to fruit; add a Callout for tree_note; "+
    "add a KeyValueList for appleCount; add an onClockTick hook named ripen; add an onTurnClose hook named collect"});
  expect(extra.bundle.components[0].schema.properties.appleWeight.type).toBe("number");
  expect(extra.bundle.viewSpecs.map((p:any)=>[p.nodes[0].type,p.bindings[0].path])).toEqual([
    ["Callout","tree_note"],["KeyValueList","appleCount"]]);
  const ticks=[{events:[{type:"onClockTick",entityId:"kit",scheduleId:"ripen",periodKey:"day-one"},{type:"onTurnClose",entityId:"kit"}]}];
  const run=await api(b+"/workshop/blueprints/orchard/sandbox-run","POST",{bundle:extra.bundle,ticks});
  expect(run.beforeAfterDiff.map((r:any)=>r.field)).toContainAllValues(["ripen","collect"]);
  const broken={...garden,verbs:[{...garden.verbs[0],handlerSource:"return ("}]};
  await api(b+"/blueprints/orchard/config","PATCH",{bundle:broken},owner,422);
  expect(await readBlueprintMounts(app.pg.sql,{...scope,blueprintId:garden.id})).toHaveLength(0);
  const trial=await api(b+"/workshop/blueprints/orchard/sandbox-run","POST",{bundle:edit.bundle,ticks:1,
    invocations:[{tick:1,verb:"harvest",args:{entityId:"kit"}}]});
  expect(trial.ticks[0].hookCalls).toBe(1);
  expect(trial.beforeAfterDiff.map((d:any)=>[d.field,d.after])).toEqual([["harvest",1],["basket",1]]);
  const installed=await config("orchard",{bundle:edit.bundle});
  expect(installed.mounted).toBeTrue();
  await verb("orchard","pick",{entityId:"kit"});
  const panel=await api(b+"/viewspecs/gm.desk.panel?blueprintId=orchard&entityId=kit");
  expect(panel.items[0].nodes[0].items[0]).toEqual({label:"Apple Count",value:1});
  const next=await api(b+path,"POST",{instruction:"Set tracking to simulation and change the verb harvest to owner confirm; set hard stop before release"});
  expect(next.bundle).toMatchObject({defaultGranularity:"simulation",defaultRuleBindingPolicy:"hard_stop_before_release",semver:"1.2.5"});
  expect(next.bundle.verbs[1].approvalPolicy).toBe("owner_confirm");
  expect((await api(b+path,"POST",{instruction},await player(b),403)).error.code).toBe("seat_forbidden");
  expect((await api(b+path,"POST",{instruction:"Add a field",bundle:{...garden,id:"other"}},owner,422)).error.code).toBe("schema_invalid");
}, testLimitMs);

test("Workshop Architect uses the branch RPH actor and compiles its proposal before returning the draft",async()=>{
  const provider="openai-compatible",modelId="local-architect";
  const requests:any[]=[];
  await using endpoint=Bun.serve({hostname:"127.0.0.1",port:0,async fetch(req){
    const body=await req.json();
    requests.push(body);
    const proposal={...garden,semver:"1.3.0",defaultGranularity:"simulation"};
    if (requests.length>1) proposal.verbs=[{...garden.verbs[0],handlerSource:"return ("}];
    const chunk=(delta:object,finish_reason:string|null)=>"data: "+JSON.stringify({id:"chatcmpl-local",object:"chat.completion.chunk",
      created:1,model:modelId,choices:[{index:0,delta,finish_reason}]})+"\n\n";
    return new Response(chunk({role:"assistant",content:JSON.stringify(proposal)},null)+chunk({},"stop")+"data: [DONE]\n\n",
      {headers:{"content-type":"text/event-stream"}});
  }});
  const credentials=createCredentialStore();
  await credentials.modify(provider,async()=>({type:"api_key",key:crypto.randomUUID()}));
  const models=createRphModels({credentials}),native=models.getProvider(provider)!;
  const model={id:modelId,name:"Local Architect",provider,baseUrl:endpoint.url.origin+"/v1",api:"openai-completions" as const,
    reasoning:false,input:["text" as const],contextWindow:128000,maxTokens:16000,cost:{input:0,output:0,cacheRead:0,cacheWrite:0}};
  models.setProvider({...native,getModels:()=>[model],getAllModels:()=>[model]});
  await using server=await createRpeV5Server({dataDir:join(dataDir,"architect"),databaseUrl: await createTestServerDatabaseUrl(),port:0,ownerKey,
    models:{models,chat:{provider,modelId}}});
  const {worldId}=await api("/worlds","POST",{starterId:"modern_slice_of_life"},owner,200,server.url);
  const path="/worlds/"+worldId+"/branches/main/workshop/blueprints/orchard/draft-change";
  const ask={bundle:garden,instruction:"Give each tree a simulated harvest."};
  expect(await api(path,"POST",ask,owner,200,server.url)).toMatchObject({source:"architect",validation:{valid:true},
    bundle:{semver:"1.3.0",defaultGranularity:"simulation"}});
  expect(requests).toHaveLength(1);
  expect(JSON.stringify(requests[0].messages)).toContain(ask.instruction);
  const cut=await readCut(server.pg.sql,{worldId,branchId:worldId+":main"});
  const client=await openSessionClient(server.daemon.hostInstance,cut.rphSessionId);
  try {
    expect(client.getSnapshot().actors).toContainEqual(expect.objectContaining({id:"workshop-architect",name:"Workshop Architect"}));
  } finally {await client.close();}
  expect((await api(path,"POST",ask,owner,422,server.url)).error.code).toBe("schema_invalid");
}, testLimitMs);

test("first install is one reversible receipt, followed by named field diffs, field overrides and immutable history",async()=>{
  const {b,scope,verb}=await start(),{sql}=app.pg;
  const forge=b+"/workshop/blueprints/orchard",input={bundle:garden};
  const preview=await api(forge+"/evolve-preview","POST",input);
  expect(preview).toMatchObject({vOld:"unmounted",vNew:garden.semver,changes:[],diffs:[],closedTurnsFrozenThrough:0});
  const install={...input,expectedHeadSeq:preview.headSeq,oldVersion:preview.oldVersion};
  const first=await api(forge+"/evolve-commit","POST",install);
  expect(first.headSeq).toBe(preview.headSeq+1);
  expect(first.receiptId).toBeString();
  await api(forge+"/evolve-commit","POST",install,owner,409);
  const undone=await api(b+"/receipts/"+first.receiptId+"/undo","POST",{expectedHeadSeq:first.headSeq});
  expect(await readBlueprintMounts(sql,{...scope,blueprintId:"orchard"})).toHaveLength(0);
  const active=await api(forge+"/evolve-commit","POST",{...install,expectedHeadSeq:undone.headSeq});
  const args={entityId:"kit"},request={ticks:1,invocations:[{tick:1,verb:"pick",args}]};
  const sandbox=()=>api(forge+"/sandbox-run","POST",request);
  const dry=await sandbox();
  expect(BigInt(dry.seed)).toBeGreaterThan(0n);
  expect((await sandbox()).seed).toBe(dry.seed);
  expect((await readCut(sql,scope)).headSeq).toBe(active.headSeq);
  const row={entityId:"kit",label:"Kit Larch",field:"appleCount",fieldLabel:"Apple Count",before:"None",after:1};
  expect(dry.beforeAfterDiff).toContainEqual(expect.objectContaining(row));
  const live=await verb("orchard","pick",args);
  expect(live.beforeAfterDiff).toEqual(dry.beforeAfterDiff);
  expect(live.beforeAfterDiff).toContainEqual(expect.objectContaining({field:"tree_note",fieldLabel:"Tree note",after:"Ripe"}));
  const bundle={...garden,semver:"2.0.0",evolveState:'return {fruit:{appleCount:5,tree_note:"fall_harvest"}};'};
  const amendment=await api(forge+"/evolve-preview","POST",{bundle});
  expect(amendment.changes).toContainEqual(expect.objectContaining({...row,before:1,after:5}));
  const note={entityId:"kit",field:"tree_note",after:"Fall harvest"};
  expect(amendment.changes).toContainEqual(expect.objectContaining(note));
  const committed=await api(forge+"/evolve-commit","POST",{bundle,expectedHeadSeq:live.headSeq,oldVersion:garden.semver,
    overrides:[{entityId:"kit",field:"appleCount",value:9},{entityId:note.entityId,field:note.field,value:note.after}]});
  expect(committed.changes).toContainEqual(expect.objectContaining({...row,before:1,after:9}));
  const records=(asOfStateSeq?:number)=>readBlueprintComponents(sql,{...scope,blueprintId:"orchard",asOfStateSeq});
  expect((await records())[0].data).toEqual({appleCount:9,tree_note:"fall_harvest"});
  expect((await records(live.headSeq))[0].data).toEqual({appleCount:1,tree_note:"Ripe"});
}, testLimitMs);

test("attached books are discovered asynchronously, expose only metadata and import by selection",async()=>{
  const {scope}=await start();
  const dirs=["lorebooks","world-books"].map(name=>join(dataDir,name));
  try {
    await Promise.all(dirs.map(dir=>mkdir(dir,{recursive:true})));
    const book={id:"harbor",name:"Harbor notes",entries:[{id:"tides",content:"Flood at dawn."}]};
    await writeFile(join(dirs[0],"notes.json"),JSON.stringify(book));
    await writeFile(join(dirs[0],"broken.json"),"{");
    await writeFile(join(dirs[1],"walking.JSON"),JSON.stringify({world_book:{name:"Paths",entries:{}}}));
    const report=await api("/upgrade/report");
    expect(report.lorebooks).toEqual([{id:"harbor",title:"Harbor notes"},{id:"Paths",title:"Paths"}]);
    const path="/upgrade/import-lorebooks";
    expect(await api(path,"POST",{worldId:scope.worldId,lorebookIds:["harbor"]})).toMatchObject({importedCollections:1,articles:1});
    await api(path,"POST",{worldId:scope.worldId,lorebookIds:["absent"]},owner,404);
  } finally {await Promise.all(dirs.map(dir=>rm(dir,{recursive:true,force:true})));}
}, testLimitMs);

test("starters, mounted catalog, configuration, versioned views, guarded previews, Workshop and Upgrade",async()=>{
  expect((await api("/worlds/starters")).map((m:any)=>m.starterId).sort()).toEqual(["fantasy_town","modern_slice_of_life","mystery_manor"]);
  const {w,b,scope,config,verb}=await start(),seat=await player(b);
  const items:any[]=[];
  let cursor="";
  do {
    const page=await api(b+"/blueprints?limit=4"+(cursor ? "&cursor="+cursor : ""));
    items.push(...page.items);
    cursor=page.nextCursor;
  } while (cursor);
  expect(items.map(x=>x.blueprintId).sort()).toEqual(ALL_FIRST_PARTY_BLUEPRINTS.map(b=>b.id).sort());
  const starter=STARTER_WORLD_MANIFESTS.find(m=>m.starterId==="modern_slice_of_life")!;
  expect(items.filter(x=>x.mounted).map(x=>x.blueprintId).sort()).toEqual([...starter.blueprintIds].sort());
  const before=app.supervisor.resources()["worker-blueprint"].completed;
  const slot=b+"/viewspecs/play.pov.folio";
  expect((await api(slot,"GET",undefined,seat)).items.length).toBeGreaterThan(0);
  expect(app.supervisor.resources()["worker-blueprint"].completed).toBe(before);
  for (const path of [slot+"?entityId=marin",b+"/viewspecs/gm.desk.panel","/upgrade/report"])
    expect((await api(path,"GET",undefined,seat,403)).error.code).toBe("seat_forbidden");
  const mounted=await config("economy-core",{granularity:"detailed"});
  expect(mounted.mounted).toBeTrue();
  const tick=await config("economy-core",{hook:{hookOrVerb:"settleFlows",paused:true}});
  expect(tick.pausedHooks).toEqual(["settleFlows"]);
  const opened=await verb("economy-core","createAccount",{accountId:"kit-bank",ownerEntityId:"kit",kind:"checking",
    currency:"USD",minorUnits:2,balanceMinor:5000,label:"Checking"});
  const accounts=()=>app.pg.sql`select record_id,data_jsonb from rpe_v5.rpe_blueprint_record_rev
    where world_id=${scope.worldId} and branch_id=${scope.branchId} and blueprint_id='economy-core' and table_id='accounts'
    order by state_seq desc,record_id`;
  const original=await accounts();
  const preview=await verb("economy-core","recordIncomeOrExpense",spend,{dryRun:true});
  expect(preview).toMatchObject({dryRun:true,headSeq:opened.headSeq});
  expect(preview.wordedPreview).toBeTruthy();
  expect(await accounts()).toEqual(original);
  const live=await verb("economy-core","recordIncomeOrExpense",spend);
  expect(live.receiptId).toBeString();
  expect(await verb("economy-core","recordIncomeOrExpense",spend,{expectedHeadSeq:opened.headSeq},409)).toHaveProperty("error");
  for (const [name,args] of [["economy-core/verbs/recordIncomeOrExpense",spend],["collectives-governance/verbs/assignOffice",{}]] as const)
    expect((await api(b+"/blueprints/"+name+"/invoke","POST",{args},seat,403)).error.code).toBe("seat_forbidden");
  const forge=w+"/workshop/blueprints",sheet=items.find(x=>x.blueprintId==="sheets");
  const nextSemver=sheet.semver.replace(/(\d+)$/,(m:string)=>String(Number(m)+1));
  const draft={blueprintId:"sheets",source:sheet.source,semver:nextSemver,viewSpecs:sheet.viewSpecs};
  expect(await api(forge+"/validate","POST",draft)).toMatchObject({compiled:true});
  const trial=await api(forge+"/sheets/sandbox-run","POST",{ticks:2,clockAdvanceMs:200,
    invocations:[{tick:1,verb:"tickClock",args:{entityId:"kit",clockId:"progress",delta:1}}]});
  expect(trial.canonUntouched).toBeTrue();
  expect(trial.ticks).toHaveLength(2);
  const upgrade=await api(forge+"/sheets/evolve-preview","POST",draft);
  expect(upgrade).toMatchObject({oldVersion:sheet.semver,newVersion:nextSemver,headSeq:live.headSeq});
  const committed=await api(forge+"/sheets/evolve-commit","POST",{draft,oldVersion:upgrade.oldVersion,
    expectedHeadSeq:upgrade.headSeq,realityId:"r1",overrides:[]});
  expect(committed.receiptId).toBeString();
  const friction=await api(b+"/friction","POST",{actorSeat:"GM",turnSeq:1,surface:"The garage",needed:"Spare parts",instead:"Borrowed parts"});
  const seeded=await api(forge+"/seed-from-friction","POST",{frictionIds:[friction.frictionId]});
  expect(seeded.rule.description).toBe("Spare parts");
  const seedPath=forge+"/"+seeded.bundle.id;
  const check=await api(seedPath+"/evolve-preview","POST",{bundle:seeded.bundle});
  expect(check.oldVersion).toBe("unmounted");
  const saved=await api(seedPath+"/evolve-commit","POST",{bundle:seeded.bundle,expectedHeadSeq:check.headSeq,oldVersion:"unmounted"});
  expect(saved.receiptId).toBeString();
  expect((await verb(seeded.bundle.id,"record",{entityId:"kit",note:"A hinge."},
    {expectedHeadSeq:saved.headSeq,dryRun:false})).beforeAfterDiff).toMatchObject([{label:"Kit Larch",field:"note",after:"A hinge."}]);
  const report=await api("/upgrade/report");
  expect(report).toMatchObject({worlds:1,status:"completed",centDrift:0});
  expect(report.tables.length).toBeGreaterThan(1);
  expect(report.tables.every((t:any)=>t.verified && t.sourceCount===t.targetCount)).toBeTrue();
  expect(await api("/upgrade/import-lorebooks","POST",{worldId:scope.worldId,branchId:"main",
    lorebookIds:["manual"],lorebooks:[{id:"manual",name:"Repairs",entries:[{id:"hinge",content:"Oil the hinges."}]}]}))
    .toMatchObject({importedCollections:1,articles:1});
  expect(await api("/upgrade/crystallize-minds","POST",{worldId:scope.worldId})).toMatchObject({upgradedCast:0});
}, testLimitMs);

test("all host definitions and authenticated Blueprint audiences, actor identity and inspection verbs",async()=>{
  const {scope,config,verb}=await start();
  await config("weather");
  await verb("weather","setRegionWeather",{placeId:"shop",condition:"storm",observerEntityIds:["kit"]});
  const {daemon}=app,host=daemon.hostInstance;
  const {id:sessionId}=(await daemon.catalog.listSessions()).find(s=>s.scope.worldId===scope.worldId)!;
  const tools=await host.get(HostToolsContract,{},ctx);
  const client=await openSessionClient(host,sessionId);
  try {
    const names=(await tools.definitions({sessionId},ctx)).map(d=>d.name);
    expect(names.sort()).toEqual([...RPE_V5_TOOL_NAMES].sort());
    expect(new Set([...names,...RPH_BUILTIN_TOOL_NAMES]).size).toBe(35);
    async function invoke(actorId:string,verb:string,entityId:string) {
      const result=await tools.invoke({actorId,sessionId,conversationId:client.getSnapshot().view.conversation.id,
        tool:"bp_invoke",callId:crypto.randomUUID(),args:{blueprintId:"weather",verb,args:
          verb==="setRegionWeather" ? {placeId:entityId,condition:"clear"} : {entityId}}},ctx);
      return JSON.parse(result.text!);
    }
    expect(await invoke("character:kit","read_sky","kit")).toMatchObject({dryRun:true,output:{condition:"storm"}});
    await expect(invoke("character:kit","read_sky","marin")).rejects.toThrow();
    await expect(invoke("character:kit","setRegionWeather","shop")).rejects.toThrow();
    await expect(invoke("lead","setRegionWeather","shop")).rejects.toThrow();
    expect((await invoke("assistant","setRegionWeather","shop")).dryRun).toBeTrue();
    expect((await invoke("gm","setRegionWeather","shop")).receiptId).toBeString();
  } finally {await client.close();tools.release();}
}, testLimitMs);

test("MCP scoped discovery changes on mount, configuration and amendment, read-only calls never post",async()=>{
  const {w,scope,config}=await start();
  const grant=await api("/integrations/mcp-grants","POST",{worldId:scope.worldId,seatId:"kit",seatRole:"Principal Character",
    label:"Folio reader",writePolicy:"read_only"});
  const headers:Record<string,string>={"content-type":"application/json",authorization:"Bearer "+grant.token};
  const url=app.url+"/mcp";
  let id=0;
  async function rpc(method:string,params:object={},notification=false) {
    const res=await fetch(url,{method:"POST",headers,body:JSON.stringify({jsonrpc:"2.0",method,params,...!notification && {id:++id}})});
    if (method==="initialize") {
      headers["mcp-session-id"]=res.headers.get("mcp-session-id")!;
      headers["mcp-protocol-version"]="2025-11-25";
    }
    if (notification) return;
    const body=await res.json() as any;
    expect(body.error).toBeUndefined();
    return body.result;
  }
  const init=await rpc("initialize",{protocolVersion:"2025-11-25",capabilities:{},clientInfo:{name:"Charts",version:"1"}});
  expect(init.capabilities.tools.listChanged).toBeTrue();
  await rpc("notifications/initialized",{},true);
  const stream=await fetch(url,{headers:{...headers,accept:"text/event-stream"}});
  const reader=stream.body!.getReader();
  const next=async()=>new TextDecoder().decode((await reader.read()).value);
  try {
    expect(await next()).toContain("connected");
    await config("economy-core");
    expect(await next()).toContain("notifications/tools/list_changed");
    const names=(await rpc("tools/list")).tools.map((t:any)=>t.name);
    expect(names).toContain("bp.sheets.tickClock");
    expect(names).not.toContain("bp.economy-core.set_opening_baseline");
    const tickArgs={entityId:"kit",clockId:"progress",delta:1};
    const sheets=()=>readBlueprintComponents(app.pg.sql,{...scope,blueprintId:"sheets"});
    const original=await sheets();
    expect(JSON.stringify(await rpc("tools/call",{name:"bp.sheets.tickClock",arguments:tickArgs}))).toContain("dryRun");
    expect(await sheets()).toEqual(original);
    const update=await config("sheets",{granularity:"simulation"});
    expect(await next()).toContain("notifications/tools/list_changed");
    const parsed=JSON.parse(update.source);
    const bundle={...parsed,semver:String(parsed.semver).replace(/(\d+)$/,(m:string)=>String(Number(m)+1))};
    await api(w+"/workshop/blueprints/sheets/evolve-commit","POST",{bundle,expectedHeadSeq:update.headSeq});
    expect(await next()).toContain("notifications/tools/list_changed");
    await config(garden.id,{bundle:garden});
    expect(await next()).toContain("notifications/tools/list_changed");
    expect((await fetch(url,{method:"DELETE",headers})).status).toBe(204);
    await api("/integrations/mcp-grants/"+grant.grantId,"DELETE");
    expect((await fetch(url,{headers})).status).toBe(401);
  } finally {await reader.cancel();}
  const writer=await api("/integrations/mcp-grants","POST",{worldId:scope.worldId,seatId:"kit",seatRole:"Principal Character",
    label:"Pocket book",writePolicy:"confirm_writes"});
  delete headers["mcp-session-id"];
  headers.authorization="Bearer "+writer.token;
  await rpc("initialize",{protocolVersion:"2025-11-25",capabilities:{},clientInfo:{name:"Charts",version:"1"}});
  await rpc("notifications/initialized",{},true);
  const call=async()=> (await rpc("tools/call",{name:"bp.sheets.tickClock",arguments:{entityId:"kit",clockId:"progress",delta:1}})).structuredContent;
  for (const policy of ["auto","owner_confirm"]) {
    await config("sheets",{approvalPolicy:{tickClock:policy}});
    const cut=await readCut(app.pg.sql,scope);
    const request=await call();
    expect(request.status).toBe("pending");
    expect((await call()).requestId).toBe(request.requestId);
    const rows=(await api("/integrations/pending-requests")).items;
    expect(rows.map((r:any)=>r.requestId)).toEqual([request.requestId]);
    expect((await readCut(app.pg.sql,scope)).seq).toBe(cut.seq);
    await api("/integrations/pending-requests/"+request.requestId+"/approve","POST",{});
    expect((await call()).receiptId).toBeString();
    expect((await readCut(app.pg.sql,scope)).seq).toBe(cut.seq+1);
    expect((await api("/integrations/pending-requests")).items).toHaveLength(0);
  }
  expect((await fetch(url,{method:"DELETE",headers})).status).toBe(204);
}, testLimitMs);

test("Active training, traits and charter powers reach the right actor alongside their biography",async()=>{
  const {b,scope,config,verb}=await start();
  await config("d20");
  await config("collectives-governance");
  await config("outfits-edc");
  const founder=await readState(app.pg.sql,await readCut(app.pg.sql,scope),"kit");
  await api(b+"/entities","POST",{entityId:"club",kind:"collective",canonicalName:"Waterfront club"});
  await verb("collectives-governance","adoptCharter",{collectiveEntityId:"club",orgKind:"organization",quorumBps:5000,
    passThresholdBps:5000,signatoryThreshold:1,label:"Waterfront charter"});
  await verb("collectives-governance","assignOffice",{collectiveEntityId:"club",holderEntityId:"kit",title:"Chair",
    authorityGrants:["speak_for"]});
  await verb("d20","setAbilityScores",{entityId:"kit",abilities:{might:12,agility:14,stamina:12,reason:10,intuition:8,presence:10},
    skills:{sailing:{rank:4,ability:"agility",misc:0}},saves:{fortitude:1,reflex:2,will:1},modifiers:[],conditions:[],proficiencyBonus:2});
  const sheet=await verb("sheets","upsertSheet",{entityId:"kit",traitBlocks:[{id:"patience",title:"Patient",summary:"Steady hands."}]});
  const {head}=await runPhaseA0Barrier(app.pg.sql,{...scope,actorIds:["kit"],expectedHeadSeq:sheet.headSeq});
  const state=await material(app.pg.sql,{...scope,actorIds:["kit","marin"]},head);
  expect(state.competence("character:kit")).toMatchObject({
    domains:{sailing:{tier:"expert"},patience:{source:"blueprint"},"Engine repair":{source:"tier0_bio"}}});
  expect(state.competence("character:kit")!.authorityGrants).toContainEqual({kind:"speak_for"});
  expect(state.competence("character:marin")?.authorityGrants).toEqual([]);
  await api(b+"/entities","POST",{entityId:"work-boots",kind:"item",canonicalName:"Work boots",pose:{realityId:"r1",placeId:"shop"}});
  await verb("outfits-edc","saveEdcLoadout",{ownerEntityId:"kit",title:"Work",itemEntityIds:["work-boots"],maxCarryGrams:5000,loadoutId:"work"});
  expect(await verb("outfits-edc","switchActiveLoadout",{loadoutId:"work"}))
    .toMatchObject({output:{loadoutId:"work",isActive:true}});
}, testLimitMs);

test("Cast life lands on metric waypoints, weather changes live Portal clarity and B1 settles a period once",async()=>{
  const {b,scope,config,verb}=await start(),{sql}=app.pg;
  await config("castlife");
  await config("calendar-culture");
  await config("weather");
  const hearing=async()=>(await api(b+"/places/shop/sensory-envelope?focusActorId=kit")).zones.find((z:any)=>z.actorId==="jules");
  expect((await hearing()).sensoryClarity).toBe("clear");
  const clock=(await realityAt(sql,await readCut(sql,scope)))!.clockEpochMs;
  await verb("weather","setRegionWeather",{placeId:"shop",condition:"storm",observerEntityIds:["kit","jules"],
    portals:[{portalId:"passage",basePermeability:{traversal:{state:"open"},visual:{state:"clear"},acoustic:{attenuationDb:0}}}],
    stagedCourse:[{atClockMs:clock+3600000,condition:"clear",temperatureC:19,windKph:4}]});
  expect((await hearing()).sensoryClarity).toBe("muffled");
  await verb("calendar-culture","configureCalendar",{placeId:"shop",kind:"gregorian",observerEntityIds:["marin","kit"]});
  expect(await verb("weather","read_sky",{entityId:"kit"})).toMatchObject({dryRun:true,output:{condition:"storm"}});
  const posM={x:4,y:3,z:0};
  const agenda=await verb("castlife","upsertRoutine",{entityId:"marin",routineId:"shift",label:"Work",startHour:0,endHour:23,
    priority:1,placeId:"office",anchorZone:"Counter",defaultPosM:posM});
  const barrier=await runPhaseA0Barrier(sql,{...scope,placeIds:["office"],expectedHeadSeq:agenda.headSeq});
  const moved=await readState(sql,await readCut(sql,scope),"marin");
  expect(moved?.physicalParent).toMatchObject({pose:{placeId:"office",posM}});
  const resource=await material(sql,{...scope,actorIds:["kit"],placeIds:["shop"]},barrier.head);
  expect(resource.fragments("character:kit").length).toBeGreaterThan(0);
  expect(resource.fragments("GM")).not.toEqual(resource.fragments("character:kit"));
  const turn=await api(b+"/turns/send","POST",{expectedHeadSeq:barrier.head.headSeq,channels:{speech:"A storm."},advanceMs:3600000});
  expect(turn.phaseB1Status).toBe("settled");
  expect((await hearing()).sensoryClarity).toBe("clear");
  expect((await runPhaseB1Settlement(sql,{...scope,turnSeq:turn.turnSeq})).ticks).toBe(0);
  const periods=await sql`select schedule_id,entity_id from rpe_v5.rpe_blueprint_tick_ledger where branch_id=${scope.branchId}
    order by 1,2 limit 201`;
  const routines=await sql`select distinct owner_entity_id from rpe_v5.rpe_blueprint_head_ptr
    where world_id=${scope.worldId} and branch_id=${scope.branchId} and blueprint_id='castlife' and table_id='routines' and not deleted
    order by owner_entity_id`;
  expect(periods.map(p=>[p.schedule_id,p.entity_id])).toEqual([
    ...routines.map(r=>["castlife_hourly",r.owner_entity_id]),["weather_step","shop"]]);
}, testLimitMs);

test("speech through a closed door alerts a silent witness without granting access to the words",async()=>{
  const stake="I must catch anyone conspiring after closing.";
  const models=createRphModels(),gate=fauxProvider();
  models.setProvider(gate.provider);
  const {provider,id:modelId}=gate.getModel();
  await using server=await createRpeV5Server({dataDir:join(dataDir,"door"),databaseUrl: await createTestServerDatabaseUrl(),port:0,ownerKey,
    models:{models,salience:{provider,modelId,instructions:await Bun.file("guidance/.prompts/salience-gate.md").text(),noMatch:"Unrelated"}}});
  expect(server.pg.pgVersion).toStartWith("17.");
  const request=(path:string,method="GET",body?:unknown,seat?:string)=>api(path,method,body,
    seat ? {...owner,"x-rpe-step-into-seat":seat} : owner,200,server.url);
  const {worldId}=await request("/worlds","POST",{starterId:"modern_slice_of_life"});
  const b="/worlds/"+worldId+"/branches/main",scope={worldId,branchId:worldId+":main"},{sql}=server.pg;
  await request(b+"/cast/jules/tier1/watch","PATCH",{kind:"acute_fear",slotIndex:1,text:stake});
  type Hearing={seatId:string;perceivedText:string;clarity:string;activeTier1Stakes:string[]};
  const cues:string[]=[];
  for (const [speaker,speech,posture,visual,clarity,cue] of [
    ["kit","Divert copper shipments.","ear_to_door","opaque","muffled","Muffled speech carries from nearby."],
    ["marin","Shred duplicate ledgers.","standing","opaque","inaudible",undefined],
    ["kit","Cancel weekend deliveries.","ear_to_door","clear","muffled","Kit Larch speaks, but the words are muffled."],
    ["marin","Conceal forged invoices.","standing","clear","visual_only","Marin West speaks out of earshot."],
    ["kit","Kit Larch speaks out of earshot.","standing","clear","visual_only","Someone is speaking beyond earshot."],
  ] as const) {
    const listener=speaker==="kit" ? "marin" : "kit";
    await request(b+"/entities/jules/pose","PUT",{placeId:"office",realityId:"r1",posM:{x:3.5,y:1.6,z:0},posture});
    const {headSeq}=await request(b+"/portals/passage","PATCH",{permeability:{traversal:{state:"closed"},
      visual:{state:visual},acoustic:{attenuationDb:35}}});
    const expectedPerceived=cue;
    const hearings:Hearing[]=[];
    gate.setResponses([context=>{
      const {state}:{state:Record<string,Hearing>}=JSON.parse(contentText(context.messages.at(-1)!.content));
      hearings.push(...Object.values(state));
      const decisions=Object.fromEntries(Object.entries(state).map(([key,row])=>[key,
        row.seatId==="jules" && row.activeTier1Stakes.includes(stake) && row.perceivedText===expectedPerceived
          ? {decision:"wake_mid_scene",stake:"s0"} : {decision:"store_only"}]));
      return fauxAssistantMessage(JSON.stringify({decisions}));
    }]);
    const turn=await request(b+"/turns/send","POST",{expectedHeadSeq:headSeq,channels:{speech}},speaker);
    expect(turn.beats[0].proseLiteral).toBe(speech);
    expect(turn.beats[0].speakerSpans[0].speakerEntityId).toBe(speaker);
    expect(hearings.filter(h=>h.seatId==="jules")).toEqual(cue ?
      [expect.objectContaining({seatId:"jules",perceivedText:expectedPerceived,clarity,activeTier1Stakes:[stake]})] : []);
    expect(hearings).toContainEqual(expect.objectContaining({seatId:listener,perceivedText:speech,clarity:"clear"}));
    const inbox=await sql`select perceived_text,clarity,encoding_state,tripped_stake_telemetry from rpe_v5.rpe_cast_sensory_inbox
      where branch_id=${scope.branchId} and actor_id='jules' and source_receipt_id=${turn.receiptId}`;
    expect([...inbox]).toEqual(cue ?
      [{perceived_text:expectedPerceived,clarity,encoding_state:"alerted_mid_scene",tripped_stake_telemetry:stake}] : []);
    if (expectedPerceived) cues.push(expectedPerceived);
    const chunks=await sql`select source_kind,membrane_acl from rpe_v5.rpe_search_chunk where branch_id=${scope.branchId}
      and literary_turn_seq=${turn.turnSeq} and body_text=${speech} order by source_kind`;
    expect(chunks.map(c=>c.source_kind)).toEqual(["beat","receipt"]);
    for (const c of chunks) expect(c.membrane_acl).toEqual({visibility:"restricted",knownSeatIds:[listener,speaker]});
    const query={query:speech.split(" ")[1]};
    expect((await request(b+"/search","POST",query,"jules")).items).toEqual([]);
    expect((await request(b+"/search","POST",query,listener)).items[0].snippet).toBe(speech);
    expect(JSON.stringify(await request(b+"/chronicle","GET",undefined,"jules"))).not.toContain(speech);
    expect((await request(b+"/chronicle","GET",undefined,listener)).items[0].beats[0].proseLiteral).toBe(speech);
  }
  const room=await openRoomClient(server.daemon.hostInstance,(await readCut(sql,scope)).rphSessionId,"perception/jules");
  try {
    const messages=(await room.listMessages()).map(m=>m.text);
    expect(messages.filter(m=>!m.startsWith("{"))).toEqual(cues);
    expect(messages.join("\n")).not.toMatch(/Divert|Shred|Cancel|Conceal/);
  } finally {await room.close();}
  // Starring an inherited take copies the beat but retains its original receipt.
  const branches="/worlds/"+worldId+"/branches";
  const child=branches+"/"+(await request(branches,"POST",{parentBranchId:"main",label:"After closing"})).branchId;
  const [first]=(await request(child+"/chronicle?afterTurnSeq=0&limit=1")).items;
  await request(child+"/turns/"+first.turnSeq+"/takes/"+first.activeTakeId+"/star","POST",{starred:true});
  const path=child+"/chronicle?afterTurnSeq=0&limit=1";
  expect((await request(path,"GET",undefined,"marin")).items[0].beats[0].proseLiteral).toBe(first.beats[0].proseLiteral);
  expect(JSON.stringify(await request(path,"GET",undefined,"jules"))).not.toContain(first.beats[0].proseLiteral);
}, testLimitMs);

test("B1 reaches the configured calendar day, pays once and puts the overdue rent in the debtor’s mind",async()=>{
  const {b,scope,config,verb}=await start(),{sql}=app.pg;
  await config("economy-core",{granularity:"detailed"});
  const accounts=[
    {accountId:"bank",ownerEntityId:"kit",kind:"checking",currency:"EUR",minorUnits:2,balanceMinor:100,label:"Bank"},
    {accountId:"pay",ownerEntityId:"marin",kind:"cash_wallet",currency:"EUR",minorUnits:2,balanceMinor:10000,label:"Pay"},
    {accountId:"cost",ownerEntityId:"marin",kind:"vault",currency:"EUR",minorUnits:2,balanceMinor:0,label:"Cost"},
  ];
  await verb("economy-core","set_opening_baseline",{accounts});
  await verb("economy-core","upsertRecurringFlow",{flowId:"salary",payerEntityId:"marin",payeeEntityId:"kit",
    sourceAccountId:"pay",destAccountId:"bank",currency:"EUR",amountMinor:2000,scheduleId:"payday_1_15",
    label:"Salary",flowKind:"wage",dueAtClockMs:0});
  await verb("economy-core","upsertRecurringFlow",{flowId:"lease",payerEntityId:"kit",payeeEntityId:"marin",
    sourceAccountId:"bank",destAccountId:"cost",currency:"EUR",amountMinor:4000,scheduleId:"payday_1_15",
    label:"Lease",flowKind:"rent",shortfallPolicy:"partial",dueAtClockMs:0});
  const cal=await verb("calendar-culture","configureCalendar",{placeId:"shop",kind:"gregorian",
    paydayEntityIds:["marin","kit"],observerEntityIds:["kit"]});
  expect(await verb("calendar-culture","project_date",{entityId:"kit"})).toMatchObject({dryRun:true});
  const day=86400000;
  const next=Date.parse(cal.output.nextPayday+"T00:00:00Z");
  const turn=await api(b+"/turns/send","POST",{expectedHeadSeq:cal.headSeq,channels:{speech:"It’s payday."},
    advanceMs:next-cal.output.clockMs});
  expect(turn.phaseB1Status).toBe("settled");
  expect((await runPhaseB1Settlement(sql,{...scope,turnSeq:turn.turnSeq})).ticks).toBe(0);
  const after=await api(b+"/turns/send","POST",{expectedHeadSeq:turn.headSeq,channels:{speech:"A day later."},advanceMs:day});
  expect(after.phaseB1Status).toBe("settled");
  const [bankRow] = await sql`select data_jsonb from rpe_v5.rpe_blueprint_record_rev
    where world_id=${scope.worldId} and branch_id=${scope.branchId} and blueprint_id='economy-core'
      and table_id='accounts' and record_id='bank' order by state_seq desc limit 1`;
  expect(Number(bankRow.data_jsonb.balanceMinor)).toBe(0);
  const [leaseRow] = await sql`select data_jsonb from rpe_v5.rpe_blueprint_record_rev
    where world_id=${scope.worldId} and branch_id=${scope.branchId} and blueprint_id='economy-core'
      and table_id='recurring_flows' and record_id='lease' order by state_seq desc limit 1`;
  expect(Number(leaseRow.data_jsonb.arrearsMinor)).toBe(1900);
  const summary=await verb("economy-core","actorEconomySummary",{actorEntityId:"kit"});
  expect(summary.output.spendableNowByCurrency.find((c:any)=>c.currency==="EUR").personalMinor).toBe(0);
  expect((await listTier1Slots(sql,{...scope,actorId:"kit"})).filter(s=>s.sourceBlueprintId==="economy-core"))
    .toMatchObject([{kind:"material_pressure",text:"No personal funds available in EUR."}]);
}, testLimitMs);

test("a guest budget fault rolls back prior hook writes, pauses the offender, preserves prose and resumes salience",async()=>{
  const {b,scope,verb,config}=await start(),{sql,connectionUrl}=app.pg;
  const hook=(hookId:string,event:BlueprintHookSpec["event"],handlerSource:string):BlueprintHookSpec=>
    ({hookId,event,priority:0,minGranularity:"narrative",handlerSource});
  const bundle:BlueprintBundle={id:"garden",semver:"1.0.0",title:"Garden",description:"Crop growth",guidanceFragments:[],
    defaultGranularity:"detailed",defaultRuleBindingPolicy:"log_and_reconcile",archetypes:[],relations:[],viewSpecs:[],
    salienceEmitters:[{emitterId:"harvest",maxSlotsPerActor:1}],components:[{componentId:"crop",schema:obj({count:int()})}],
    verbs:[{name:"stall",title:"Wait",description:"Hold",audience:"gm_steward",approvalPolicy:"auto",
      inputSchema:obj({entityId:str()}),outputSchema:obj({count:int()}),handlerSource:"for (;;) {}"}],
    hooks:[hook("plant","beforeEvent",'return {componentWrites:[{entityId:"kit",componentId:"crop",data:{count:1}}]};'),
      hook("stalling","onEvent","for (;;) {}"),
      hook("pressure","onEvent",'return {salienceSignals:[{actorId:"kit",text:"The crop is ready.",emitterId:"harvest"}]};'),
      hook("close","onTurnClose",'return {wordedSummary:"The gate closes."};')]};
  await app.supervisor.dispatch(mountBlueprintOp,{...scope,connectionUrl,actorSeat:"GM",bundle});
  expect((await verb("garden","stall",{entityId:"kit"},{},422)).error).toMatchObject({code:"blueprint_budget_fault",
    details:{rollbackConfirmed:true,hookOrVerb:"stall"}});
  const pause=(paused:boolean)=>config("garden",{hook:{hookOrVerb:"stall",paused}});
  expect((await pause(true)).pausedVerbs).toEqual(["stall"]);
  expect((await verb("garden","stall",{entityId:"kit"},{},422)).error.message).toContain("paused");
  expect((await pause(false)).pausedVerbs).toEqual([]);
  expect((await verb("garden","stall",{entityId:"kit"},{},422)).error.code).toBe("blueprint_budget_fault");
  const send=async()=>{
    const {headSeq}=await readCut(sql,scope);
    return await api(b+"/turns/send","POST",{expectedHeadSeq:headSeq,channels:{speech:"Keep the apples."}});
  };
  const first=await send();
  expect(first.phaseB1Status).toBe("settled");
  expect(JSON.stringify(first.beats)).toContain("Keep the apples.");
  expect((await api(b+"/turns/1/forensics?beforeReceiptId=ffffffff-ffff-ffff-ffff-ffffffffffff")).turnFaults).toMatchObject([{blueprintId:"garden",hookOrVerb:"stalling",rollbackConfirmed:true}]);
  expect((await readBlueprintMounts(sql,{...scope,blueprintId:"garden"}))[0].pausedHooks).toEqual(["stalling"]);
  expect(await readBlueprintComponents(sql,{...scope,blueprintId:"garden"})).toHaveLength(0);
  await send();
  await send();
  const slots=await listTier1Slots(sql,{...scope,actorId:"kit"});
  expect(slots.filter(s=>s.sourceBlueprintId==="garden")).toMatchObject([{kind:"material_pressure",text:"The crop is ready."}]);
  expect(slots.length).toBeLessThanOrEqual(12);
}, testLimitMs);
