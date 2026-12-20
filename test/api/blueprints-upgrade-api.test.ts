// CORE §§3.3, 5–7, 9, 13.1 and 14.1, API §§2–7, 11 and 12. Real PG, worker arenas, Pi sessions and Chrome-facing responses.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtemp,rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { contentText,fauxAssistantMessage,fauxProvider } from "@earendil-works/pi-ai";
import { obj,int,str } from "@earendil-works/pi-schema";
import { HostToolsContract } from "rp-harness/contracts";
import { createRphModels,openRoomClient,openSessionClient } from "rp-harness";
import { createRpeV5Server } from "../../src/api";
import { runOfflineV4Migration } from "../../src/kernel";
import { readState,readCut } from "../../src/kernel/cow/read";
import { listTier1Slots } from "../../src/minds/tiers";
import { ALL_FIRST_PARTY_BLUEPRINTS,readBlueprintComponents,readBlueprintMounts,mountBlueprintOp,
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
const spend={entityId:"kit",description:"Lunch",amount:{kind:"vague",prose:"Most of the week’s pay",band:"heavy"}};
beforeAll(async()=>{
  app=await createRpeV5Server({dataDir,databaseUrl:"",port:0,ownerKey});
  const {sql,connectionUrl}=app.pg;
  expect(app.pg.pgVersion).toStartWith("17.");
  await sql`create schema old`;
  await sql`create table old.world(id text primary key,name text)`;
  await sql`insert into old.world values ('before','Crossing')`;
  expect((await app.supervisor.dispatch(runOfflineV4Migration,{connectionUrl,sourceSchema:"old"})).status).toBe("completed");
},30000);
afterAll(async()=>{await app?.close();await rm(dataDir,{recursive:true,force:true});});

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
  expect(items.filter(x=>x.mounted)).toHaveLength(3);
  const before=app.supervisor.resources()["worker-blueprint"].completed;
  const slot=b+"/viewspecs/play.pov.folio";
  expect((await api(slot,"GET",undefined,seat)).items.length).toBeGreaterThan(0);
  expect(app.supervisor.resources()["worker-blueprint"].completed).toBe(before);
  for (const path of [slot+"?entityId=marin",b+"/viewspecs/gm.desk.panel","/upgrade/report"])
    expect((await api(path,"GET",undefined,seat,403)).error.code).toBe("seat_forbidden");
  const mounted=await config("economy",{granularity:"detailed"});
  expect(mounted.mounted).toBeTrue();
  const tick=await config("economy",{hook:{hookOrVerb:"payday_tick",paused:true}});
  expect(tick.pausedHooks).toEqual(["payday_tick"]);
  const preview=await verb("economy","record_spend",spend,{dryRun:true});
  expect(preview).toMatchObject({dryRun:true,headSeq:tick.headSeq});
  expect(preview.beforeAfterDiff.length).toBeGreaterThan(0);
  expect(await readBlueprintComponents(app.pg.sql,{...scope,blueprintId:"economy"})).toHaveLength(0);
  const live=await verb("economy","record_spend",spend);
  expect(live.receiptId).toBeString();
  expect(await verb("economy","record_spend",spend,{expectedHeadSeq:tick.headSeq},409)).toHaveProperty("error");
  for (const [name,args] of [["economy/verbs/record_spend",{...spend,entityId:"marin"}],["orgs/verbs/assign_seat",{}]] as const)
    expect((await api(b+"/blueprints/"+name+"/invoke","POST",{args},seat,403)).error.code).toBe("seat_forbidden");
  const forge=w+"/workshop/blueprints",sheet=items.find(x=>x.blueprintId==="sheets");
  const draft={blueprintId:"sheets",source:sheet.source,semver:"1.0.1",viewSpecs:sheet.viewSpecs};
  expect(await api(forge+"/validate","POST",draft)).toMatchObject({compiled:true});
  const trial=await api(forge+"/sheets/sandbox-run","POST",{ticks:2,clockAdvanceMs:200,
    invocations:[{tick:1,verb:"tick_sheet_clock",args:{entityId:"kit",clockId:"progress",delta:1}}]});
  expect(trial.canonUntouched).toBeTrue();
  expect(trial.beforeAfterDiff.length).toBeGreaterThan(0);
  const upgrade=await api(forge+"/sheets/evolve-preview","POST",draft);
  expect(upgrade).toMatchObject({oldVersion:"1.0.0",newVersion:"1.0.1",headSeq:live.headSeq});
  const committed=await api(forge+"/sheets/evolve-commit","POST",{draft,oldVersion:upgrade.oldVersion,
    expectedHeadSeq:upgrade.headSeq,realityId:"r1",overrides:[]});
  expect(committed.receiptId).toBeString();
  const friction=await api(b+"/friction","POST",{actorSeat:"GM",turnSeq:1,surface:"The garage",needed:"Spare parts",instead:"Borrowed parts"});
  const seeded=await api(forge+"/seed-from-friction","POST",{frictionIds:[friction.frictionId]});
  expect(seeded.rule.description).toBe("Spare parts");
  const report=await api("/upgrade/report");
  expect(report).toMatchObject({worlds:1,status:"completed",centDrift:0});
  expect(report.tables.length).toBeGreaterThan(1);
  expect(report.tables.every((t:any)=>t.verified && t.sourceCount===t.targetCount)).toBeTrue();
  expect(await api("/upgrade/import-lorebooks","POST",{worldId:scope.worldId,branchId:"main",
    lorebookIds:["manual"],lorebooks:[{id:"manual",name:"Repairs",entries:[{id:"hinge",content:"Oil the hinges."}]}]}))
    .toMatchObject({importedCollections:1,articles:1});
  expect(await api("/upgrade/crystallize-minds","POST",{worldId:scope.worldId})).toMatchObject({upgradedCast:0});
},30000);

test("all host definitions and authenticated Blueprint audiences, actor identity and inspection verbs",async()=>{
  const {scope,config,verb}=await start();
  await config("weather");
  await verb("weather","set_weather",{entityId:"shop",condition:"storm"});
  const {daemon}=app,host=daemon.hostInstance;
  const {id:sessionId}=(await daemon.catalog.listSessions()).find(s=>s.scope.worldId===scope.worldId)!;
  const tools=await host.get(HostToolsContract,{},ctx);
  const client=await openSessionClient(host,sessionId);
  try {
    const names=(await tools.definitions({sessionId},ctx)).map(d=>d.name);
    expect(names.sort()).toEqual([...RPE_V5_TOOL_NAMES].sort());
    expect(new Set([...names,...RPH_BUILTIN_TOOL_NAMES]).size).toBe(34);
    async function invoke(actorId:string,verb:string,entityId:string) {
      const result=await tools.invoke({actorId,sessionId,conversationId:client.getSnapshot().view.conversation.id,
        tool:"bp_invoke",callId:crypto.randomUUID(),args:{blueprintId:"weather",verb,args:{entityId,
          ...verb==="set_weather" && {condition:"clear"}}}},ctx);
      return JSON.parse(result.text!);
    }
    expect(await invoke("character:kit","read_sky","kit")).toMatchObject({dryRun:true,output:{condition:"storm"}});
    await expect(invoke("character:kit","read_sky","marin")).rejects.toThrow();
    await expect(invoke("character:kit","set_weather","shop")).rejects.toThrow();
    await expect(invoke("lead","set_weather","shop")).rejects.toThrow();
    expect((await invoke("assistant","set_weather","shop")).dryRun).toBeTrue();
    expect((await invoke("gm","set_weather","shop")).receiptId).toBeString();
  } finally {await client.close();tools.release();}
},20000);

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
    await config("economy");
    expect(await next()).toContain("notifications/tools/list_changed");
    const names=(await rpc("tools/list")).tools.map((t:any)=>t.name);
    expect(names).toContain("bp.economy.record_spend");
    expect(names).not.toContain("bp.economy.set_opening_baseline");
    expect(JSON.stringify(await rpc("tools/call",{name:"bp.economy.record_spend",arguments:spend}))).toContain("dryRun");
    expect(await readBlueprintComponents(app.pg.sql,{...scope,blueprintId:"economy"})).toHaveLength(0);
    const update=await config("sheets",{granularity:"simulation"});
    expect(await next()).toContain("notifications/tools/list_changed");
    const bundle={...JSON.parse(update.source),semver:"1.0.1"};
    await api(w+"/workshop/blueprints/sheets/evolve-commit","POST",{bundle,expectedHeadSeq:update.headSeq});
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
  const call=async()=> (await rpc("tools/call",{name:"bp.economy.record_spend",arguments:spend})).structuredContent;
  for (const policy of ["auto","owner_confirm"]) {
    await config("economy",{approvalPolicy:{record_spend:policy}});
    const cut=await readCut(app.pg.sql,scope);
    const request=await call();
    expect(request.status).toBe("pending");
    expect((await call()).requestId).toBe(request.requestId);
    const rows=await api("/integrations/pending-requests");
    expect(rows.map((r:any)=>r.requestId)).toEqual([request.requestId]);
    expect((await readCut(app.pg.sql,scope)).seq).toBe(cut.seq);
    await api("/integrations/pending-requests/"+request.requestId+"/approve","POST",{});
    expect((await call()).receiptId).toBeString();
    expect((await readCut(app.pg.sql,scope)).seq).toBe(cut.seq+1);
    expect(await api("/integrations/pending-requests")).toHaveLength(0);
  }
  expect((await fetch(url,{method:"DELETE",headers})).status).toBe(204);
},20000);

test("Active training, traits and charter powers reach the right actor alongside their biography",async()=>{
  const {b,scope,config,verb}=await start();
  await config("d20");
  await config("orgs");
  await api(b+"/entities","POST",{entityId:"club",kind:"organization",canonicalName:"Waterfront club"});
  const charter={entityId:"club",orgType:"crew",quorumPercent:50,signatoryThreshold:1,agendas:[],
    seats:[{seatId:"chair",title:"Chair",rank:1,holderEntityId:"kit",authorities:["sign"]}],memberships:[]};
  const preview=await verb("orgs","found_org",charter);
  await verb("orgs","found_org",charter,{expectedHeadSeq:preview.headSeq,dryRun:false});
  expect(await verb("orgs","check_authority",{entityId:"kit",orgId:"club",authority:"sign"}))
    .toMatchObject({dryRun:true,output:{authorized:true}});
  await verb("d20","set_d20_sheet",{entityId:"kit",abilities:{might:12,agility:14,stamina:12,reason:10,intuition:8,presence:10},
    skills:{sailing:{rank:4,ability:"agility",misc:0}},saves:{fortitude:1,reflex:2,will:1},modifiers:[],conditions:[],proficiencyBonus:2});
  const sheet=await verb("sheets","set_sheet_fields",{entityId:"kit",traitBlocks:[{id:"patience",title:"Patient",summary:"Steady hands."}]});
  const {head}=await runPhaseA0Barrier(app.pg.sql,{...scope,actorIds:["kit"],expectedHeadSeq:sheet.headSeq});
  const state=await material(app.pg.sql,{...scope,actorIds:["kit","marin"]},head);
  expect(state.competence("character:kit")).toMatchObject({authorityGrants:["org:club:sign"],
    domains:{sailing:{tier:"expert"},patience:{source:"blueprint"},"Engine repair":{source:"tier0_bio"}}});
  expect(state.competence("character:marin")?.authorityGrants).toEqual([]);
  expect(await verb("gear-rules","swap_outfit",{entityId:"kit",outfitId:"work",storageEntityId:"wardrobe"}))
    .toMatchObject({output:{activeOutfitId:"work"}});
},20000);

test("Cast life lands on metric waypoints, weather changes live Portal clarity and B1 settles a period once",async()=>{
  const {b,scope,config,verb}=await start(),{sql}=app.pg;
  await config("castlife");
  await config("calendar-culture");
  await config("weather");
  const hearing=async()=>(await api(b+"/places/shop/sensory-envelope?focusActorId=kit")).zones.find((z:any)=>z.actorId==="jules");
  expect((await hearing()).sensoryClarity).toBe("clear");
  await verb("weather","set_weather",{entityId:"shop",condition:"storm",
    stagedCourse:[{atClockMs:3600000,condition:"clear",temperatureC:19,windKph:4}]});
  expect((await hearing()).sensoryClarity).toBe("muffled");
  await verb("calendar-culture","configure_calendar",{entityId:"shop",kind:"gregorian",observerEntityIds:["marin","kit"]});
  expect(await verb("weather","read_sky",{entityId:"kit"})).toMatchObject({dryRun:true,output:{condition:"storm"}});
  const posM={x:4,y:3,z:0};
  const agenda=await verb("castlife","set_routine",{entityId:"marin",routineId:"shift",label:"Work",startHour:0,endHour:23,
    priority:1,targetPlaceId:"office",anchorZone:"Counter",defaultPosM:posM});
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
  const periods=await sql`select schedule_id from rpe_v5.rpe_blueprint_tick_ledger where branch_id=${scope.branchId} order by 1`;
  expect(periods.map(p=>p.schedule_id)).toEqual(["castlife_hourly","weather_step"]);
},20000);

test("speech through a closed door alerts a silent witness without granting access to the words",async()=>{
  const stake="I must catch anyone conspiring after closing.";
  const models=createRphModels(),gate=fauxProvider();
  models.setProvider(gate.provider);
  const {provider,id:modelId}=gate.getModel();
  await using server=await createRpeV5Server({dataDir:join(dataDir,"door"),databaseUrl:"",port:0,ownerKey,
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
      visual:{state:visual},acoustic:{attenuationDb:45,muffleThresholdDb:38,inaudibleThresholdDb:24}}});
    const hearings:Hearing[]=[];
    gate.setResponses([context=>{
      const {state}:{state:Record<string,Hearing>}=JSON.parse(contentText(context.messages.at(-1)!.content));
      hearings.push(...Object.values(state));
      const decisions=Object.fromEntries(Object.entries(state).map(([key,row])=>[key,
        row.seatId==="jules" && row.activeTier1Stakes.includes(stake) && row.perceivedText===cue
          ? {decision:"wake_mid_scene",stake:"s0"} : {decision:"store_only"}]));
      return fauxAssistantMessage(JSON.stringify({decisions}));
    }]);
    const turn=await request(b+"/turns/send","POST",{expectedHeadSeq:headSeq,channels:{speech}},speaker);
    expect(turn.beats[0].proseLiteral).toBe(speech);
    expect(turn.beats[0].speakerSpans[0].speakerEntityId).toBe(speaker);
    expect(hearings.filter(h=>h.seatId==="jules")).toEqual(cue ?
      [{seatId:"jules",perceivedText:cue,clarity,activeTier1Stakes:[stake]}] : []);
    expect(hearings).toContainEqual({seatId:listener,perceivedText:speech,clarity:"clear",activeTier1Stakes:[]});
    const inbox=await sql`select perceived_text,clarity,encoding_state,tripped_stake_telemetry from rpe_v5.rpe_cast_sensory_inbox
      where branch_id=${scope.branchId} and actor_id='jules' and source_receipt_id=${turn.receiptId}`;
    expect([...inbox]).toEqual(cue ?
      [{perceived_text:cue,clarity,encoding_state:"alerted_mid_scene",tripped_stake_telemetry:stake}] : []);
    if (cue) cues.push(cue);
    const chunks=await sql`select source_kind,membrane_acl from rpe_v5.rpe_search_chunk where branch_id=${scope.branchId}
      and turn_seq=${turn.turnSeq} and body_text=${speech} order by source_kind`;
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
    expect((await room.listMessages()).map(m=>m.text)).toEqual(cues);
  } finally {await room.close();}
  // Starring an inherited take copies the beat but retains its original receipt.
  const branches="/worlds/"+worldId+"/branches";
  const child=branches+"/"+(await request(branches,"POST",{parentBranchId:"main",label:"After closing"})).branchId;
  const [first]=(await request(child+"/chronicle?afterTurnSeq=0&limit=1")).items;
  await request(child+"/turns/"+first.turnSeq+"/takes/"+first.activeTakeId+"/star","POST",{starred:true});
  const path=child+"/chronicle?afterTurnSeq=0&limit=1";
  expect((await request(path,"GET",undefined,"marin")).items[0].beats[0].proseLiteral).toBe(first.beats[0].proseLiteral);
  expect(JSON.stringify(await request(path,"GET",undefined,"jules"))).not.toContain(first.beats[0].proseLiteral);
},20000);

test("B1 reaches the configured calendar day, pays once and puts the overdue rent in the debtor’s mind",async()=>{
  const {b,scope,config,verb}=await start(),{sql}=app.pg;
  await config("economy",{granularity:"detailed"});
  const job={active:true,scheduleId:"payday_1_15"};
  const opening={entityId:"kit",currency:"USD",employment:"employed",
    accounts:[{accountId:"bank",kind:"checking",balanceMinorUnits:100},
      {accountId:"pay",kind:"revenue",balanceMinorUnits:0},{accountId:"cost",kind:"expense",balanceMinorUnits:0}],
    flows:[{...job,kind:"wage",flowId:"salary",amountMinorUnits:2000,payerAccountId:"pay",payeeAccountId:"bank"},
      {...job,kind:"rent",flowId:"lease",amountMinorUnits:4000,payerAccountId:"bank",payeeAccountId:"cost"}]};
  const preview=await verb("economy","set_opening_baseline",opening);
  await verb("economy","set_opening_baseline",opening,{dryRun:false,expectedHeadSeq:preview.headSeq});
  const cal=await verb("calendar-culture","configure_calendar",{entityId:"shop",kind:"gregorian",
    paydayEntityIds:["kit"],observerEntityIds:["kit"]});
  expect(await verb("calendar-culture","project_date",{entityId:"kit",calendarEntityId:"shop"})).toMatchObject({dryRun:true});
  const day=86400000;
  const next=Date.parse(cal.output.nextPayday+"T00:00:00Z");
  const turn=await api(b+"/turns/send","POST",{expectedHeadSeq:cal.headSeq,channels:{speech:"It’s payday."},
    advanceMs:next-cal.output.clockMs});
  expect(turn.phaseB1Status).toBe("settled");
  expect((await runPhaseB1Settlement(sql,{...scope,turnSeq:turn.turnSeq})).ticks).toBe(0);
  const after=await api(b+"/turns/send","POST",{expectedHeadSeq:turn.headSeq,channels:{speech:"A day later."},advanceMs:day});
  expect(after.phaseB1Status).toBe("settled");
  const [book]=await readBlueprintComponents(sql,{...scope,blueprintId:"economy",componentId:"financialBook",entityIds:["kit"]});
  expect(book.data).toMatchObject({accounts:[{balanceMinorUnits:2100},{balanceMinorUnits:2000},{balanceMinorUnits:0}],
    postedPeriods:[{flowId:"salary",periodKey:cal.output.nextPeriodKey}]});
  expect((await listTier1Slots(sql,{...scope,actorId:"kit"})).filter(s=>s.sourceBlueprintId==="economy"))
    .toMatchObject([{kind:"material_pressure",text:"Payment overdue"}]);
},20000);

test("a guest budget fault rolls back prior hook writes, pauses the offender, preserves prose and resumes salience",async()=>{
  const {b,scope,verb}=await start(),{sql,connectionUrl}=app.pg;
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
  const send=async()=>{
    const {headSeq}=await readCut(sql,scope);
    return await api(b+"/turns/send","POST",{expectedHeadSeq:headSeq,channels:{speech:"Keep the apples."}});
  };
  const first=await send();
  expect(first.phaseB1Status).toBe("settled");
  expect(JSON.stringify(first.beats)).toContain("Keep the apples.");
  expect((await api(b+"/turns/1/forensics")).turnFaults).toMatchObject([{blueprintId:"garden",hookOrVerb:"stalling",rollbackConfirmed:true}]);
  expect((await readBlueprintMounts(sql,{...scope,blueprintId:"garden"}))[0].pausedHooks).toEqual(["stalling"]);
  expect(await readBlueprintComponents(sql,{...scope,blueprintId:"garden"})).toHaveLength(0);
  await send();
  await send();
  const slots=await listTier1Slots(sql,{...scope,actorId:"kit"});
  expect(slots.filter(s=>s.sourceBlueprintId==="garden")).toMatchObject([{kind:"material_pressure",text:"The crop is ready."}]);
  expect(slots.length).toBeLessThanOrEqual(12);
},30000);
