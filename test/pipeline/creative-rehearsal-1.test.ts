// CORE §§3, 5, 6, 9, 13.1 and 14.1. Rehearse ten live branches through the offline RPH host.
import { testLimitMs } from "../../scripts/test/limits";
import { createTestServerDatabaseUrl } from "../helpers/pg-v5";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { createSession, type JsonObject } from "@earendil-works/pi-durable";
import { int, obj } from "@earendil-works/pi-schema";
import { initSessionLineage } from "pi-multiplex";
import { openPostgresStorage, openSessionClient } from "rp-harness";
import { HostToolsContract } from "rp-harness/contracts";
import { createRpeV5Server } from "../../src/api";
import { ALL_FIRST_PARTY_BLUEPRINTS, executeBlueprintGuestOp, invokeBlueprintVerb, mountBlueprintOp, mountFirstPartyOp,
  readBlueprintComponents, readBlueprintMounts, runBlueprintCodemodeBatch, runBlueprintHooks, validateBlueprintBundle,
  type BlueprintBundle, type BlueprintExecutor, type BlueprintHookSpec } from "../../src/blueprints";
import { runOfflineV4Migration } from "../../src/kernel";
import { commitKernelMutation, type BranchKey } from "../../src/kernel/cow";
import { readCut, readState } from "../../src/kernel/cow/read";
import { advanceRealityClock, canSeatObserveReality, listRealitiesForSeat } from "../../src/kernel/realities";
import { getPlaceFloorPlan } from "../../src/kernel/spatial";
import { kernelValidators } from "../../src/kernel/types";
import { readEnsembleMemberMind } from "../../src/minds/ensemble";
import { listCastObjections } from "../../src/minds/growth";
import { checkUnderstudyAction, perception } from "../../src/minds/membrane";
import { applyMemoryDecay, findMemoriesByReceiptId, getTier3Self, listTier1Slots, memoryTimeline, recallMemories,
  recordTier2Memory, serializeTier3Self, upsertTier3Self, warpTier2Memory } from "../../src/minds/tiers";
import { createRphTurnHost, runPhaseA1Turn } from "../../src/pipeline/phase-a";
import { runPhaseB1Settlement } from "../../src/pipeline/phase-b1";
import { assertSeatLayerAllowed, assertSeatToolAllowed } from "../../src/pipeline/seats";
import { settleStages } from "../../src/pipeline/situations";
import { compileSeatPrompt, loadBlueprintGuidance } from "../../src/pipeline/zones";
import { entity } from "./fixture";

const ownerKey = crypto.randomUUID(), owner = { authorization:"Bearer " + ownerKey };
const dataDir = await mkdtemp(join(tmpdir(),"rehearsal-"));
let app: Awaited<ReturnType<typeof createRpeV5Server>>;
const executor: BlueprintExecutor = { execute:(call,opts) => app.supervisor.dispatch(executeBlueprintGuestOp,call,opts) };
beforeAll(async () => {
  app = await createRpeV5Server({ dataDir, databaseUrl: await createTestServerDatabaseUrl(), port:0, ownerKey });
  expect(app.pg.pgVersion).toStartWith("17.");
}, testLimitMs);
afterAll(async () => {
  try { await app?.close(); } finally { await rm(dataDir,{ recursive:true, force:true }); }
}, testLimitMs);

async function api(path:string, method="GET", body?:object, headers:Record<string,string>=owner, status=200) {
  const res = await fetch(app.url+"/api/v1"+path,{ method,headers:{...headers,"content-type":"application/json"},
    body:JSON.stringify(body) });
  const result = await res.json() as any;
  expect(res.status,path+" "+JSON.stringify(result.error)).toBe(status);
  return result;
}
const step = (id:string) => ({ ...owner,"x-rpe-step-into-seat":id });
function branch(scope:BranchKey) {
  const { sql } = app.pg, b = "/worlds/"+scope.worldId+"/branches/main";
  const head = () => readCut(sql,scope);
  const mind = (actorId:string) => ({ ...scope,actorId,callerSeatId:actorId });
  const config = (id:string,input={}) => api(b+"/blueprints/"+id+"/config","PATCH",input);
  const verb = (id:string,name:string,args:object,opts={}) =>
    api(b+"/blueprints/"+id+"/verbs/"+name+"/invoke","POST",{ args,...opts });
  const stake = (id:string,text:string) => api(b+"/cast/"+id+"/tier1/stake","PATCH",{ slotIndex:1,kind:"active_want",text });
  const inbox = (seq:number) => sql`select * from rpe_v5.rpe_cast_sensory_inbox
    where branch_id=${scope.branchId} and literary_turn_seq=${seq} order by actor_id,beat_index limit 100`;
  async function player(seatId:string) {
    const {token} = await api(b+"/invites","POST",{seatId,label:"At the table"});
    const r = await fetch(app.url+"/api/v1/auth/join/"+token,{method:"POST"});
    expect(r.status).toBe(200);
    return {cookie:r.headers.get("set-cookie")!.split(";")[0],"x-rpe-csrf":r.headers.get("x-rpe-csrf")!};
  }
  async function send(rawInput:string,headers:Record<string,string>=step("pc"),extra={}) {
    const turn = await api(b+"/turns/send","POST",{expectedHeadSeq:(await head()).seq,rawInput,...extra},headers);
    expect(turn).toMatchObject({phaseB1Status:"settled",phaseB2Status:"settled"});
    return turn;
  }
  async function tool(id:string,tool:string,args:JsonObject) {
    const sessionId = (await head()).rphSessionId, host = app.daemon.hostInstance;
    const client = await openSessionClient(host,sessionId);
    const tools = await host.get(HostToolsContract,{},ctx);
    try {
      const response = await tools.invoke({ actorId:"character:"+id,sessionId,tool,args,callId:crypto.randomUUID(),
        conversationId:client.getSnapshot().view.conversation.id },ctx);
      return JSON.parse(response.text!);
    } finally { tools.release(); await client.close(); }
  }
  return { b,scope,sql,head,mind,config,verb,stake,inbox,player,send,tool };
}
const scheduleId = "payday_1_15";
const conviction = "Never surrender the reserve.";
function person(id:string,placeId:string,realityId="r1") {
  return { ...entity(id,"person",{mode:"at_place",pose:{realityId,placeId,posM:{x:0,y:0,z:0},
    ...(id==="watch" && {posture:"ear_to_door" as const})}}),presence:"present" as const,
    attributes:{pov:id==="pc"},seatIds:[id.startsWith("m") ? "ensemble:crew" : "character:"+id] };
}
async function scene(rooms:Record<string,string[]>={hall:["pc","peer"]}) {
  const {worldId} = await api("/worlds","POST",{title:"The depot"});
  const s = branch({worldId,branchId:worldId+":main"});
  const {headSeq} = await commitKernelMutation(s.sql,{...s.scope,actorSeat:"GM",opKind:"opening",expectedHeadSeq:0,
    entities:Object.entries(rooms).flatMap(([room,ids]) => [entity(room,"place"),...ids.map(id=>person(id,room))])});
  for (const actorId of Object.values(rooms).flat()) {
    const crew = actorId.startsWith("m");
    await upsertTier3Self(s.sql,{...s.scope,actorId,callerRole:"Keeper",turnSeq:headSeq,
      seatTier:crew ? "ensemble_member" : "principal",ensembleGroupId:crew ? "crew" : undefined,
      self:{voiceFingerprint:"Terse",coreConvictions:[conviction],scarsAndTraumas:[],instinctiveReflexes:[],
        originLensIds:[],standingGraph:{}}});
  }
  await s.config("weather");
  expect((await s.verb("weather","setRegionWeather",{placeId:"hall",condition:"clear"})).receiptId).toBeString();
  return s;
}

// Migrate first. The offline importer requires an empty destination catalog.
test("CR1.8 — Offline balances, institutional holdings and metric floor plans survive reconciliation", async () => {
  const scope = {worldId:"books",branchId:"books:main"};
  const {sql,send,head} = branch(scope), {connectionUrl} = app.pg;
  const {id} = await app.daemon.catalog.createSession({kind:"branch",title:"Accounts",scope});
  const writer = createSession(await openPostgresStorage(sql,id,{ownsPool:false}));
  try { await writer.commit(tx=>initSessionLineage(tx,{sessionId:id,disposition:"live"}),ctx); }
  finally { await writer.close(ctx); }

  const entities:Record<string,object> = {}, maps:Record<string,object> = {};
  const floors = Array.from({length:24},(_,i)=>({place:"floor"+i,x:i*0.25-3,y:-2.5,z:i*3.5}));
  for (const [i,pos] of floors.entries()) {
    entities[pos.place] = {kind:"place",level:"floor"};
    entities[i ? "resident"+i : "pc"] = {kind:"person",fields:{...pos,anchorZone:"desk"}};
    maps["map"+i] = {format:"lre-map-v1",scope:pos.place,cellMeters:1.5,z:pos.z,layout:["#..",".D+"],
      legend:{D:{zone:"desk",item:"stool"},"+":{door:true,place:"room"+i}}};
    entities["room"+i] = {kind:"place",level:"room",parent:pos.place};
  }
  const duty = {active:true,scheduleId};
  const records = [
    ["bank","account",812345,{kind:"checking",ownerEntityId:"pc"}],
    ["escrow","trust",30000017,{kind:"trust_account",ownerEntityId:"estate"}],
    ["credit","credit_line",21670,{kind:"credit_line"}],["float","account",-32,{kind:"savings"}],
    ["fees","account",15000,{kind:"expense"}],["sales","account",82703,{kind:"revenue"}],
    ["card","card",0,{accountId:"credit",limit:100000,authorizedEntityIds:["pc"],frozen:false}],
    ["estate","holding",0,{orgType:"trust",heldInTrustFor:"pc",stakes:[]}],
    ["mill","holding",0,{parentOrgId:"estate",orgType:"llc",stakes:[{holderEntityId:"estate",
      shareClass:"common",shares:70,percentBps:7000}]}],
    ["field","property",7200500,{whoseOf:{legalEntityId:"mill"},leasedTo:"pc"}],
    ["rent","flow",42077,{...duty,kind:"rent",payerAccountId:"bank",payeeAccountId:"fees"}],
    ["payout","flow",55000,{...duty,kind:"dividend",payerAccountId:"sales",payeeAccountId:"bank"}],
  ] as const;
  for (const [key,kind,cents,fields] of records) entities[key] = {kind,fields:{...fields,
    ...(kind==="flow" ? {amount_cents:cents} : {balanceCents:cents})}};
  await sql`create schema old`;
  await sql`create table old.chat(id text primary key,world text,head text,rph_session_id text)`;
  await sql`insert into old.chat values(${scope.branchId},${scope.worldId},'n',${id})`;
  await sql`create table old.store_proj_mark(chat text,node text,reality text,scene bigint,entity_count bigint,context text,
    primary key(chat,node,reality))`;
  await sql`insert into old.store_proj_mark values(${scope.branchId},'n','r1',1,
    ${Object.keys(entities).length},${JSON.stringify({world:{maps}})})`;
  await sql`create table old.store_proj_entity(chat text,node text,reality text,id text,kind text,name text,place text,
    doc_json text,primary key(chat,node,reality,id))`;
  await sql`insert into old.store_proj_entity
    select ${scope.branchId},'n','r1',case when value->>'kind'='place' then 'place:' else 'entity:' end || key,
      value->>'kind',key,value#>>'{fields,place}',value::text from jsonb_each(${JSON.stringify(entities)}::text::jsonb)`;
  const report = await app.supervisor.dispatch(runOfflineV4Migration,{connectionUrl,sourceKind:"pg_v4",sourceSchema:"old"});
  console.info("CR1.8 migration peak RSS bytes",report.peakRssBytes);
  expect(report.errorMessage).toBeNull();
  expect(report).toMatchObject({status:"completed",schemaPointerFlipped:true});
  expect(report.peakRssBytes).toBeGreaterThan(0);
  expect(report.peakRssBytes).toBeLessThanOrEqual(512*1024*1024);
  const cents = records.reduce((sum,r)=>sum+r[2],0);
  expect(report.summary).toMatchObject({worlds:1,branches:1,floorPlans:floors.length,sourceUntouched:true,
    centDrift:0,totalCentsSource:cents,totalCentsTarget:cents});
  expect(report.tableDigests.find(d=>d.table==="pg_v4.store_proj_entity")?.sourceCount).toBe(84);
  for (const d of report.tableDigests) {
    expect(d.targetSha256).toBe(d.sourceSha256);
    expect(d.targetCount).toBe(d.sourceCount);
  }
  const blueprintId = "economy";
  const migrated = await sql`select entity_id,component_id,data_jsonb from rpe_v5.rpe_blueprint_component
    where branch_id=${scope.branchId} and blueprint_id='economy' limit 100`;
  expect(migrated).toHaveLength(records.length);
  for (const [key,kind,value,fields] of records) {
    expect(migrated.find(r=>r.entity_id===key)).toMatchObject({component_id:kind,data_jsonb:{balanceCents:value,fields}});
  }
  const group = (...kinds:string[]) => migrated.filter(r=>kinds.includes(r.component_id)).map(r=>{
    const {balanceCents,amount_cents,limit,...fields} = r.data_jsonb.fields;
    return {id:r.entity_id,amount:r.data_jsonb.balanceCents,limit,fields};
  });
  const accounts = group("account","trust","credit_line").map(r=>({accountId:r.id,balanceMinorUnits:r.amount,...r.fields}));
  const flows = group("flow").map(r=>({flowId:r.id,amountMinorUnits:r.amount,...r.fields}));
  const cards = group("card").map(r=>({cardId:r.id,limitMinorUnits:r.limit,...r.fields}));
  const holdingStructure = {holdings:group("holding").map(r=>({entityId:r.id,name:r.id,...r.fields})),
    properties:group("property").map(r=>({propertyId:r.id,name:r.id,valueMinorUnits:r.amount,...r.fields})),leases:[]};
  await app.supervisor.dispatch(mountFirstPartyOp,{...scope,connectionUrl,actorSeat:"GM",blueprintId,config:{}});
  const batch = await runBlueprintCodemodeBatch(sql,{...scope,actorSeat:"GM",audience:"gm_steward",approved:true,
    runId:crypto.randomUUID(),calls:[{blueprintId,verb:"set_opening_baseline",
      args:{entityId:"pc",accounts,flows,cards,holdingStructure,currency:"USD"}},
      {blueprintId,verb:"amend_prior_ledger",args:{entityId:"pc",originalRef:"statement-1",reason:"Bank fee",
        targetAccountId:"bank",deltaMinorUnits:-17}}]},executor);
  expect(batch).toMatchObject([{replayed:false,result:{ok:true,receiptId:expect.any(String),output:{balanced:true}}},
    {replayed:false,result:{ok:true,receiptId:expect.any(String),output:{beforeMinorUnits:812345,afterMinorUnits:812328,applied:true}}}]);
  expect(JSON.stringify(batch)).not.toMatch(/paid_past_held|corrected_past_held/);
  await send('"Please confirm the statement."');
  expect(await component(scope,"financialBook")).toMatchObject({flows,cards,
    accounts:accounts.map(a=>a.accountId==="bank" ? {...a,balanceMinorUnits:812328} : a)});
  expect(await component(scope,"holdingStructure")).toMatchObject(holdingStructure);
  const cut = await head();
  for (const [i,{place,x,y,z}] of floors.entries()) {
    const plan = await getPlaceFloorPlan(sql,{...scope,placeId:place});
    expect(plan).toMatchObject({scaleMeters:1.5,rooms:[{id:"room"+i,posM:{x:3,y:1.5,z}}],
      fixtures:[{item:"stool",posM:{x:1.5,y:1.5,z}}],walls:[{from:{x:0,y:0},to:{x:1.5,y:0}}]});
    expect(plan?.anchorZones.find(a=>a.name==="desk")?.posM).toEqual({x:1.5,y:1.5,z});
    expect((await readState(sql,cut,i ? "resident"+i : "pc"))?.physicalParent)
      .toMatchObject({pose:{placeId:place,posM:{x,y,z},anchorZone:"desk"}});
  }
},60000);

test("CR1.1 — Channel 1 stays with the human PC and peers cannot open private layers", async () => {
  const ids = ["a","b","c","m1","m2"];
  const {sql,b,scope,inbox,send,player,tool} = await scene({hall:["pc",...ids]});
  await api(b+"/cast/pc/desk/note.md","PUT",{contentMd:"Reserve key"});
  await api(b+"/story/horizons","POST",{title:"A recall vote"});
  const turn = await send('**internal secret thought** "spoken dialogue"',await player("pc"));
  const [row] = await sql`select player_channels from rpe_v5.rpe_chronicle_turn
    where branch_id=${scope.branchId} and turn_seq=${turn.turnSeq}`;
  expect(row.player_channels).toMatchObject({thought:"internal secret thought",speech:"spoken dialogue"});
  const allHeard = await inbox(turn.turnSeq);
  expect(JSON.stringify(allHeard)).not.toContain("internal secret thought");
  const heard = allHeard.filter(r=>r.beat_index===0 && r.actor_id!=="pc");
  expect(heard.map(r=>r.actor_id)).toEqual(ids);
  for (const r of heard) expect(r).toMatchObject({perceived_text:"spoken dialogue",source_receipt_id:turn.receiptId});
  for (const id of ids) {
    const headers = await player(id);
    for (const path of ["/story/horizons","/epistemics/inspect?receiptId="+turn.receiptId,"/cast/pc/desk/note.md"]) {
      const {error} = await api(b+path,"GET",undefined,headers,403);
      expect(error.code).toBe(path.includes("/desk/") ? "membrane_forbidden" : "seat_forbidden");
    }
    const role = id.startsWith("m") ? "ensemble:crew" : `character:${id}` as const;
    for (const guard of [()=>assertSeatLayerAllowed(role,4),()=>assertSeatToolAllowed(role,"epistemic_query"),
      ()=>assertSeatToolAllowed(role,"desk_read",{member:true,who:id,targetActorId:"pc"})]) {
      expect(guard).toThrow(expect.objectContaining({status:403,code:"membrane_forbidden"}));
    }
  }
  await expect(tool("a","epistemic_query",{factOrReceiptId:turn.receiptId})).rejects.toThrow();
  await expect(tool("b","desk_read",{actorId:"pc",docPath:"note.md"})).rejects.toThrow();
}, testLimitMs);

function passage(loss=0) {
  return {traversal:{state:loss ? "closed" : "open"},visual:{state:loss ? "opaque" : "clear"},
    acoustic:{attenuationDb:loss}};
}

test("CR1.2 — Rain and a solid door filter speech before a silent witness wakes", async () => {
  const {b,head,verb,stake,send,inbox} = await scene({hall:["pc","peer"],porch:[],yard:["watch"]});
  await api(b+"/portals","POST",{portalId:"door",fromPlaceId:"hall",toPlaceId:"porch",permeability:passage(27)});
  await api(b+"/portals","POST",{portalId:"walk",fromPlaceId:"porch",toPlaceId:"yard",permeability:passage()});
  const hearing = async () => (await api(b+"/places/hall/sensory-envelope?focusActorId=pc"))
    .zones.find((z:{actorId:string})=>z.actorId==="watch");
  expect((await hearing()).effectiveDb).toBe(31);
  await verb("weather","setRegionWeather",{placeId:"yard",condition:"light_rain",portals:[{portalId:"walk",basePermeability:passage()}]});
  expect(await hearing()).toMatchObject({hops:2,effectiveDb:25,sensoryClarity:"muffled",visible:false});
  const fear = "Muffled voices and a folded pennant mean I lose my home.", rival = "Hide the mortgage.";
  await stake("watch",fear);
  await stake("peer",rival);
  const secrets = ["Sell the quarry tonight.","Bring the deeds at midnight."];
  const expected:string[] = [], filtered:ReturnType<typeof perception>[] = [];
  for (const [i,line] of secrets.entries()) {
    const meeting = await send('"'+line+'"',step(i ? "peer" : "pc"));
    const receipts = (await inbox(meeting.turnSeq)).filter(r=>r.beat_index===0);
    expect(receipts.find(r=>r.actor_id===(i ? "pc" : "peer"))).toMatchObject({clarity:"clear",perceived_text:line});
    expected.push(meeting.receiptId);
    const witness = receipts.filter(r=>r.actor_id==="watch");
    expect(witness).toMatchObject([{encoding_state:"alerted_mid_scene",tripped_stake_telemetry:fear}]);
    filtered.push(...witness.map(perception));
  }
  expect(JSON.stringify(filtered)).not.toMatch(/quarry|tonight|deeds|midnight/i);
  await api(b+"/portals/door","PATCH",{permeability:passage()});
  const cue = "I fold the pennant.";
  const signal = await send(cue);
  const alerts = (await inbox(signal.turnSeq)).filter(r=>r.beat_index===0 && r.encoding_state==="alerted_mid_scene");
  expect(alerts).toMatchObject([{actor_id:"watch",clarity:"visual_only",perceived_text:cue,tripped_stake_telemetry:fear}]);
  const id = (await head()).rphSessionId, roomId = "perception/watch";
  const wake = await app.daemon.readPlane.readRooms({id,roomId,actorId:"character:watch"});
  const delivered = perception(alerts[0]);
  expect(kernelValidators.sensoryReceipt.check(delivered)).toBeTrue();
  expect(delivered).not.toHaveProperty("trippedStakeTelemetry");
  expect(wake.messages?.map(m=>m.text)).toEqual([...filtered,delivered].map(r=>r.perceivedText));
  const history = await api(b+"/chronicle","GET",undefined,step("watch"));
  expect(JSON.stringify(history)).not.toMatch(/quarry|tonight|deeds|midnight/i);
  for (const hidden of [...secrets,fear,rival,"trippedStake"]) expect(JSON.stringify(wake.messages)).not.toContain(hidden);
  expect((await app.daemon.readPlane.readRooms({id,actorId:"character:peer"})).rooms.map(r=>r.id)).not.toContain(roomId);
  expect(filtered.map(r=>r.sourceReceiptId)).toEqual(expected);
  for (const receipt of filtered) {
    expect(kernelValidators.sensoryReceipt.check(receipt)).toBeTrue();
    expect(receipt).not.toHaveProperty("trippedStakeTelemetry");
    expect(receipt.clarity).toBe("muffled");
    expect(receipt.perceivedText.trim().length).toBeGreaterThan(0);
  }
}, testLimitMs);

test("CR1.3 — A casual fact becomes one firsthand memory through the listener’s agenda", async () => {
  const {sql,scope,stake,send,inbox,tool} = await scene();
  const agendaLens = "I need a buyer for my grain before winter.", fact = "A miller arrives on Tuesday.";
  await stake("peer",agendaLens);
  const turn = await send('"'+fact+'"');
  expect((await inbox(turn.turnSeq)).filter(r=>r.beat_index===0 && r.actor_id==="peer")).toMatchObject([{actor_id:"peer",
    source_receipt_id:turn.receiptId,perceived_text:fact,encoding_state:"consolidated"}]);
  const memories = (await findMemoriesByReceiptId(sql,{...scope,receiptId:turn.receiptId})).filter(m=>m.actorId==="peer");
  expect(memories).toMatchObject([{actorId:"peer",subjectiveText:agendaLens+"\n"+fact,driftWarning:false,
    provenance:{agendaLens,sourceReceiptIds:[turn.receiptId],epistemicChain:{mode:"firsthand",hops:0},
      fidelityState:"vivid",confidence:"certain"}}]);
  expect(kernelValidators.cognitiveProvenance.check(memories[0].provenance)).toBeTrue();
  const [index] = await sql`select indexdef from pg_indexes where schemaname='rpe_v5' and indexname='rpe_episode_receipts_gin'`;
  expect(index.indexdef).toContain("USING gin (source_receipt_ids)");
  const recalled = await tool("peer","recall",{query:"miller"});
  expect(recalled).toEqual(memories.map(m=>({...m,subjectiveText:"[WITNESSED · Turn #"+m.literaryTurnSeq+"] "+m.subjectiveText})));
  expect(JSON.stringify(recalled)).not.toMatch(/"p-[^"]*"\s*:\s*\[/);
  expect(JSON.stringify(recalled).split(fact)).toHaveLength(2);
}, testLimitMs);

test("CR1.4 — A betrayal scar survives routine decay and a settled memory can warp without drift", async () => {
  const {sql,mind,send,stake,inbox,head,tool} = await scene();
  const key = {...mind("peer"),callerRole:"Keeper" as const}, agendaLens = "Protect my inheritance.";
  await stake("peer",agendaLens);
  const loss = await send('"I sold your inheritance behind your back."');
  expect((await inbox(loss.turnSeq)).find(r=>r.beat_index===0 && r.actor_id==="peer"))
    .toMatchObject({encoding_state:"alerted_mid_scene",source_receipt_id:loss.receiptId});
  const scar = await recordTier2Memory(sql,{...key,turnSeq:loss.headSeq,worldClockMs:loss.worldClockMs,retention:"scar",
    emotionalCharge:0.99,subjectiveText:"Betrayal cost me the farm.",provenance:{sourceReceiptIds:[loss.receiptId],
      agendaLens,epistemicChain:{mode:"firsthand",hops:0},confidence:"certain",fidelityState:"vivid"}});
  const timeline = async () => {
    const items: Awaited<ReturnType<typeof memoryTimeline>>["items"] = [];
    let cursor: string | undefined;
    do {
      const page = await memoryTimeline(sql,{...key,limit:100,cursor});
      items.push(...page.items);
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    return items;
  };
  const decay = async (turnSeq:number) => applyMemoryDecay(sql,{...key,turnSeq,settleAfterTurns:4,fadeAfterTurns:12});
  const routine = async (i:number) => send('"I checked crate '+i+'."');
  const first = await routine(1), second = await routine(2);
  const early = (await timeline()).filter(m=>m.retention==="ephemeral");
  expect(early).toHaveLength(5);
  expect(early.every(m=>m.provenance.fidelityState==="vivid")).toBeTrue();
  let last = second;
  for (let i=3;i<=7;i++) last = await routine(i);
  await decay(last.turnSeq);
  const bySource = async (id:string) => (await timeline()).find(m=>m.provenance.sourceReceiptIds.includes(id))!;
  for (const t of [first,second]) expect((await bySource(t.receiptId)).provenance.fidelityState).toBe("settled");
  const original = await bySource(second.receiptId);
  const rest = await send("I pause to think about the packing.",step("pc"),{advanceMs:3600000});
  const warped = await warpTier2Memory(sql,{...key,turnSeq:rest.turnSeq,memoryId:original.memoryId,
    subjectiveText:"Perhaps the crate had been opened.",driftReason:"Doubt after the sale"});
  for (let i=8;i<=52;i++) last = await routine(i);
  await decay(last.turnSeq);
  const end = await timeline();
  expect(end.filter(m=>m.retention==="ephemeral")).toHaveLength(107);
  expect((await bySource(first.receiptId)).provenance.fidelityState).toBe("faded");
  expect(await bySource(second.receiptId)).toMatchObject({memoryId:warped.memoryId,subjectiveText:warped.subjectiveText,
    provenance:{sourceReceiptIds:[second.receiptId],fidelityState:"warped",
      warpedFrom:{priorText:original.subjectiveText,warpedAtTurnSeq:rest.turnSeq,driftReason:"Doubt after the sale"}}});
  expect(end.filter(m=>m.driftWarning)).toEqual([]);
  const { sourceActorId: _, ...savedScar } = scar;
  expect(end.filter(m=>m.retention==="scar")).toMatchObject([savedScar]);
  expect(await tool("peer","recall",{query:"betrayal"})).toEqual([{...savedScar,
    subjectiveText:"[WITNESSED · Turn #"+savedScar.literaryTurnSeq+"] "+savedScar.subjectiveText}]);
},120000);

test("CR1.5 — Understudy intent governs a confrontation and an offstage objection leaves history intact", async () => {
  const {sql,scope,b,send,player,head,mind,tool} = await scene({hall:["pc","peer"],shed:["guard"]});
  const human = await player("pc");
  const turn = await send('"Give me the keys or lose the lease."',step("peer"));
  const actorId = "pc", intent = "I refuse to hand over the keys.";
  const history = async () => (await api(b+"/chronicle","GET",undefined,human)).items;
  const before = await history();
  for (const mode of ["mind","spirit","mind"] as const) {
    await api(b+"/cast/pc/settings","PATCH",{understudyMode:mode});
    expect((await getTier3Self(sql,mind(actorId)))?.understudyMode).toBe(mode);
    const result = await api(b+"/turns/"+turn.turnSeq+"/impersonate","POST",{actorId,intent},owner,mode==="mind" ? 409 : 200);
    if (mode==="mind") {
      expect(checkUnderstudyAction({mode,kind:"speech"})).toEqual({allowed:false,callLlm:false,parkOn:"@player"});
      expect(result.error.code).toBe("player_agency_violation");
    } else {
      expect(checkUnderstudyAction({mode,kind:"speech",withinPlayerIntent:false}).allowed).toBeFalse();
      expect(result).toEqual({actorId,playedBy:"understudy",prose:intent});
    }
    expect(await history()).toEqual(before);
  }
  const prose = "By noon the guard had surrendered the entire reserve.";
  await using host = await createRphTurnHost(sql,{...scope,daemon:app.daemon,
    offline:()=>[{authorSeatId:"narrator",partName:"handover",placeId:"hall",mode:"told",prose,
      witnesses:[{actorId:"pc",clarity:"clear",perceivedText:prose}]}]});
  host.blueprintExecutor = executor;
  const {turnSeq,takeId} = await runPhaseA1Turn(sql,{...scope,expectedHeadSeq:(await head()).seq,
    rawInput:"I wait until noon.",advanceMs:3600000,workflowOverride:"scene"},host);
  expect(await settleStages(sql,host,{})).toEqual({status:"settled"});
  const saved = await history();
  expect(saved.find((t:{turnSeq:number})=>t.turnSeq===turnSeq)!.beats).toMatchObject([{proseLiteral:prose}]);
  const [receipt] = await sql`select after_slice from rpe_v5.rpe_kernel_receipt
    where take_id=${takeId} and beat_index=0 and op_kind='beat'`;
  expect(receipt.after_slice).toMatchObject({mode:"told",prose});
  const reason = (await getTier3Self(sql,mind("guard")))!.coreConvictions[0];
  const objection = await tool("guard","cast_objection",{turnSeq,beatIndex:0,reason});
  expect(objection).toMatchObject({actorId:"guard",turnSeq,beatIndex:0,reason:conviction,disposition:"pending"});
  expect(await listCastObjections(sql,{...mind("guard"),pendingOnly:true})).toEqual([objection]);
  expect(await history()).toEqual(saved);
}, testLimitMs);

test("CR1.6 — Disjoint ensemble rooms stay separate through lossless principal promotion", async () => {
  const {sql,b,scope,send,mind,tool} = await scene({hall:["pc","m1"],shed:["peer","m2"]});
  const member = (id:string) => readEnsembleMemberMind(sql,{...scope,groupId:"crew",memberEntityId:id,callerSeatId:id});
  const first = await send('"The sapphire is under the step."');
  const next = await send('"The latch sticks."');
  const other = await send('"The hinge needs oil."',step("peer"));
  const path = b+"/cast/m1/desk/notes.md";
  await api(path,"PUT",{contentMd:"Recover the sapphire."});
  const left = await member("m1"), right = await member("m2");
  expect(left.tier2.items.filter(m=>[first.receiptId,next.receiptId].includes(m.provenance.sourceReceiptIds[0]))
    .map(m=>m.provenance.sourceReceiptIds)).toEqual([[next.receiptId],[first.receiptId]]);
  expect(right.tier2.items.filter(m=>m.provenance.sourceReceiptIds[0]===other.receiptId)
    .map(m=>m.provenance.sourceReceiptIds)).toEqual([[other.receiptId]]);
  expect(right.sensoryInbox.map(r=>r.perceivedText)).toContain("The hinge needs oil.");
  expect(JSON.stringify(right)).not.toMatch(/sapphire|latch|under the step/);
  expect(await recallMemories(sql,{...mind("m2"),callerRole:"Ensemble",query:"sapphire"})).toEqual([]);
  const doc = await api(path);
  expect(doc.contentMd).toBe("Recover the sapphire.");
  expect(left.desk).toMatchObject([{docPath:"notes.md"}]);
  expect(await api(b+"/cast/ensembles/crew/members/m1/promote","POST",{})).toMatchObject({seatId:"character:m1"});
  expect(await getTier3Self(sql,mind("m1"))).toMatchObject({seatTier:"principal",ensembleGroupId:null});
  expect(await memoryTimeline(sql,mind("m1"))).toEqual(left.tier2);
  const sapphire = left.tier2.items.find(m=>m.provenance.sourceReceiptIds.includes(first.receiptId))!;
  expect(await tool("m1","recall",{query:"sapphire"})).toEqual([{...sapphire,
    subjectiveText:"[WITNESSED · Turn #"+sapphire.literaryTurnSeq+"] "+sapphire.subjectiveText}]);
  expect(await tool("m1","desk_read",{actorId:"m1",docPath:"notes.md"})).toEqual(doc);
  expect(await member("m2")).toEqual(right);
}, testLimitMs);

async function mount(scope:BranchKey,hooks:BlueprintHookSpec[],dependencies:string[] = []) {
  const bundle:BlueprintBundle = {id:"leases",title:"Agrarian Leases",semver:"1.0.0",description:"Track overdue rent periods.",
    defaultGranularity:"detailed",defaultRuleBindingPolicy:"log_and_reconcile",guidanceFragments:[],dependencies,
    components:[{componentId:"dues",schema:obj({count:int()})}],archetypes:[],relations:[],viewSpecs:[],verbs:[],hooks};
  expect((await validateBlueprintBundle(bundle,executor,ALL_FIRST_PARTY_BLUEPRINTS)).valid).toBeTrue();
  await app.supervisor.dispatch(mountBlueprintOp,{...scope,bundle,connectionUrl:app.pg.connectionUrl,actorSeat:"GM"});
}
async function component(scope:BranchKey,componentId:string,blueprintId="economy") {
  const rows = await readBlueprintComponents(app.pg.sql,{...scope,blueprintId,componentId,entityIds:["pc"]});
  expect(rows).toHaveLength(1);
  return rows[0].data;
}

test("CR1.7 — Estimates, semimonthly wages, rent pressure and charter authority work across five Blueprints", async () => {
  const {b,sql,scope,mind,send,config,verb} = await scene();
  await api(b+"/entities","POST",{entityId:"club",kind:"collective",canonicalName:"Cooperative"});
  await config("economy-core",{granularity:"detailed"});
  await config("collectives-governance");
  await config("calendar-culture");
  await mount(scope,[{hookId:"rent_due",event:"onPeriodTick",scheduleId,priority:1,minGranularity:"detailed",
    handlerSource:`async (input, bp) => {
      const entityId = input.event.entityId;
      const rent = await bp.get("economy-core:recurring_flows","rent");
      if (!rent || rent.data.payerEntityId !== entityId) return {};
      const count = rent.data.arrearsMinor > 0 ? ((bp.component(entityId,"dues")?.count ?? 0) + 1) : 0;
      return {componentWrites:[{entityId,componentId:"dues",data:{count}}]};
    }`}],["economy-core"]);
  const mounted = (await readBlueprintMounts(sql,scope)).filter(m=>m.enabled && m.bundle).map(m=>m.blueprintId);
  for (const id of ["economy-core","collectives-governance","calendar-culture","weather","leases"]) expect(mounted).toContain(id);
  const charter = await verb("collectives-governance","adoptCharter",{collectiveEntityId:"club",orgKind:"organization",
    quorumBps:5000,passThresholdBps:5001,signatoryThreshold:1,label:"Cooperative Charter"});
  expect(charter.receiptId).toBeString();
  const baseline = await verb("economy-core","set_opening_baseline",{accounts:[
    {accountId:"cash",kind:"cash_wallet",ownerEntityId:"pc",currency:"USD",minorUnits:2,label:"Wallet",balanceMinor:100},
    {accountId:"pouch",kind:"cash_wallet",ownerEntityId:"pc",currency:"USD",minorUnits:2,label:"Loose Coins",
      amountMode:"vague",vagueBand:"modest",vagueProse:"A handful of coins"},
    {accountId:"fund",kind:"checking",ownerEntityId:"club",collectiveEntityId:"club",currency:"USD",minorUnits:2,
      label:"Co-op Fund",balanceMinor:5000},
    {accountId:"cost",kind:"checking",ownerEntityId:"club",collectiveEntityId:"club",currency:"USD",minorUnits:2,
      label:"Rent Ledger",balanceMinor:0},
  ]});
  expect(baseline.output.centDrift).toBe(0);
  const pouch = baseline.output.accounts.find((a:{accountId:string})=>a.accountId==="pouch");
  expect(pouch).toMatchObject({amountMode:"vague",vagueBand:"modest",vagueProse:"A handful of coins",
    balanceLabel:"A handful of coins · USD"});
  expect(JSON.stringify(pouch)).not.toMatch(/\$0\.00|NaN/);
  const readAcc = async (id:string) => (await sql`select r.data_jsonb from rpe_v5.rpe_blueprint_head_ptr h
    join rpe_v5.rpe_blueprint_record_rev r on r.rev_id=h.rev_id
    where h.branch_id=${scope.branchId} and h.blueprint_id='economy-core' and h.table_id='accounts'
      and h.record_id=${id} and not h.deleted`)[0]?.data_jsonb;
  const readFlow = async (id:string) => (await sql`select r.data_jsonb from rpe_v5.rpe_blueprint_head_ptr h
    join rpe_v5.rpe_blueprint_record_rev r on r.rev_id=h.rev_id
    where h.branch_id=${scope.branchId} and h.blueprint_id='economy-core' and h.table_id='recurring_flows'
      and h.record_id=${id} and not h.deleted`)[0]?.data_jsonb;
  const spend = () => invokeBlueprintVerb(sql,{...scope,actorSeat:"character:pc",entityIds:["pc","club"],
    audience:"gm_steward",blueprintId:"economy-core",verb:"recordIncomeOrExpense",
    args:{accountId:"fund",direction:"expense",amountMinor:123,currency:"USD",memo:"Seed order",actorEntityId:"pc"}},executor);
  const beforeFund = await readAcc("fund");
  await expect(spend()).rejects.toThrow("More spending authority is needed for this transfer.");
  expect(await readAcc("fund")).toEqual(beforeFund);
  expect((await verb("collectives-governance","assignOffice",{collectiveEntityId:"club",officeId:"chair",
    holderEntityId:"pc",title:"Chair",spendingLimitMinor:10000,currency:"USD",canVote:true})).receiptId).toBeString();
  expect(await spend()).toMatchObject({ok:true,receiptId:expect.any(String),output:{amountMinor:123,centDrift:0}});
  expect((await readAcc("fund")).balanceMinor).toBe(4877);
  await verb("economy-core","upsertRecurringFlow",{flowId:"salary",payerEntityId:"club",payeeEntityId:"pc",
    sourceAccountId:"fund",destAccountId:"cash",currency:"USD",amountMinor:2000,scheduleId,label:"Wages",
    flowKind:"wage",actorEntityId:"pc"});
  await verb("economy-core","upsertRecurringFlow",{flowId:"rent",payerEntityId:"pc",payeeEntityId:"club",
    sourceAccountId:"cash",destAccountId:"cost",currency:"USD",amountMinor:5000,scheduleId,label:"Lease Rent",
    flowKind:"rent",shortfallPolicy:"partial",actorEntityId:"pc"});
  let cal = (await verb("calendar-culture","configureCalendar",{placeId:"hall",kind:"gregorian",payCycle:"1st_and_15th",
    paydayEntityIds:["club","pc"],observerEntityIds:["pc"],payAdjustment:"none"})).output;
  const periods:string[] = [], days:number[] = [];
  for (let n=1;n<=2;n++) {
    const next = Date.parse(cal.nextPayday+"T00:00:00Z"), periodKey = cal.nextPeriodKey;
    periods.push(periodKey);
    days.push(new Date(next).getUTCDate());
    const turn = await send('"Which payments cleared?"',step("pc"),{advanceMs:next-cal.clockMs});
    const cash = await readAcc("cash"), fund = await readAcc("fund"), cost = await readAcc("cost");
    const rent = await readFlow("rent"), salary = await readFlow("salary");
    expect(fund.balanceMinor).toBe(4877-2000*n);
    expect(cash.balanceMinor).toBe(0);
    expect(cost.balanceMinor).toBe(100+2000*n);
    expect(salary).toMatchObject({lastPeriodKey:periodKey,paidMinor:2000*n,arrearsMinor:0});
    expect(rent).toMatchObject({lastPeriodKey:periodKey,paidMinor:100+2000*n,arrearsMinor:5000*n-(100+2000*n)});
    expect(await component(scope,"dues","leases")).toEqual({count:n});
    expect((await runPhaseB1Settlement(sql,{...scope,turnSeq:turn.turnSeq})).ticks).toBe(0);
    expect(await runBlueprintHooks(sql,{...scope,actorSeat:"GM",events:[{type:"onClockTick",entityId:"pc",
      scheduleId,periodKey}]},executor)).toMatchObject({ok:true,hookCalls:0});
    expect(await readFlow("rent")).toEqual(rent);
    cal = (await api(b+"/blueprints/calendar-culture/verbs/project_date/invoke","POST",{args:{entityId:"pc"}},step("pc"))).output;
  }
  expect(days.toSorted((a,b)=>a-b)).toEqual([1,15]);
  const ticks = await sql`select blueprint_id,period_key from rpe_v5.rpe_blueprint_tick_ledger
    where branch_id=${scope.branchId} and schedule_id=${scheduleId} and entity_id='pc' limit 5`;
  for (const id of ["economy-core","leases"]) {
    expect(ticks.filter(t=>t.blueprint_id===id).map(t=>t.period_key).sort()).toEqual(periods.toSorted());
  }
  const pressure = (id:string) => listTier1Slots(sql,mind(id)).then(rows=>rows.filter(s=>s.sourceBlueprintId==="economy-core"));
  expect(await pressure("pc")).toMatchObject([{kind:"material_pressure",text:"No personal funds available in USD."}]);
  expect(await pressure("peer")).toEqual([]);
}, testLimitMs);

test("CR1.9 — A runaway guest rolls back its writes while the GM preserves live dialogue", async () => {
  const {sql,b,scope,send,inbox} = await scene();
  const sovereignty = {master:0.35};
  await api(b+"/sovereignty","PUT",sovereignty);
  const first = {priority:0,minGranularity:"detailed" as const};
  await mount(scope,[{...first,hookId:"stage_rent",event:"beforeEvent",
    handlerSource:'return {componentWrites:[{entityId:"pc",componentId:"dues",data:{count:1}}]};'},
    {...first,hookId:"runaway",event:"onEvent",
      handlerSource:'if (bp.component("pc","dues")?.count !== 1) throw Error("Missing staged rent"); for (;;) {}'}]);
  const line = "We can still make a bargain.";
  const turn = await send('"'+line+'"');
  expect(turn.beats[0]).toMatchObject({proseLiteral:line,speakerSpans:[{speakerEntityId:"pc"}]});
  expect((await inbox(turn.turnSeq)).find(r=>r.beat_index===0 && r.actor_id==="peer"))
    .toMatchObject({actor_id:"peer",perceived_text:line});
  const report = await api(b+"/turns/"+turn.turnSeq+"/forensics?beforeReceiptId=ffffffff-ffff-ffff-ffff-ffffffffffff");
  expect(report.turnFaults).toMatchObject([{blueprintId:"leases",hookOrVerb:"runaway",limitKind:"cpu_fuel",rollbackConfirmed:true}]);
  const [fault] = report.turnFaults;
  expect(kernelValidators.blueprintBudgetFault.check(fault)).toBeTrue();
  expect(fault.plainRemediation.trim().length).toBeGreaterThan(0);
  expect(report.outcomes.turnFaults).toEqual([fault]);
  const ruling = report.outcomes.adjudication;
  expect(ruling).toBe("The depot · 1970-01-01T00:00:01.000Z");
  expect(await sql`select 1 from rpe_v5.rpe_blueprint_head_ptr
    where branch_id=${scope.branchId} and blueprint_id='leases' and not deleted limit 1`).toHaveLength(0);
  expect((await readBlueprintMounts(sql,{...scope,blueprintId:"leases"}))[0].pausedHooks).toEqual(["runaway"]);
  const retry = await send('"I will wait."');
  expect((await api(b+"/turns/"+retry.turnSeq+"/forensics?beforeReceiptId=ffffffff-ffff-ffff-ffff-ffffffffffff")).turnFaults).toEqual([]);
  expect(await component(scope,"dues","leases")).toEqual({count:1});
}, testLimitMs);

test("CR1.10 — Only the traveler carries memories from the faster reality", async () => {
  const {sql,scope,b,head,send,player,mind,tool} = await scene();
  const peer = await player("peer"), seat = {...scope,viewerSeatId:"character:peer"};
  const home = await send('"The train leaves at noon."');
  const clocks = () => api(b+"/realities");
  const read = (path:string) => api(b+path,"GET",undefined,peer);
  const hidden = /\b(r2|opaline|tourmaline|crystalvault)\b/i;
  const leaks:string[] = [];
  async function checkPeer(stage:string) {
    const seen = await listRealitiesForSeat(sql,seat);
    expect(seen.map(r=>r.realityId)).toEqual(["r1"]);
    expect(await canSeatObserveReality(sql,{...seat,realityId:"r2"})).toBeFalse();
    expect(await recallMemories(sql,{...mind("peer"),query:"tourmaline"})).toEqual([]);
    await expect(tool("peer","recall",{query:"tourmaline"})).rejects.toThrow("membrane_forbidden");
    const realities = await read("/realities"), chronicle = await read("/chronicle"), entities = await read("/entities");
    const sheet = await read("/cast/peer/mind?realityId=r1");
    const self = (await getTier3Self(sql,mind("peer")))!;
    const guidance = await loadBlueprintGuidance(await readBlueprintMounts(sql,scope),new Set(["weather"]));
    const inbox = await sql`select perceived_text from rpe_v5.rpe_cast_sensory_inbox
      where branch_id=${scope.branchId} and actor_id='peer' order by state_seq desc,beat_index desc limit 20`;
    const sensoryReceipts = inbox.map(r=>String(r.perceived_text));
    expect(sensoryReceipts).toContain("The train leaves at noon.");
    const input = {roleGuidance:await Bun.file("guidance/.agents/character/system-prompt.md").text(),
      guidanceFragments:guidance("character:peer"),toolSchemas:[await Bun.file("guidance/.agents/character/tools.yml").text()],
      identity:{tier3Self:serializeTier3Self(self),originLens:JSON.stringify(self.originLensIds)},
      sceneFrame:JSON.stringify(sheet.inTheWorld),topology:JSON.stringify(entities),digests:[],wiki:[],
      tier2Memories:sheet.whatTheyRemember.items.map((m:{subjectiveText:string})=>m.subjectiveText),
      tier1Slots:(sheet.rightNow.tier1Slots ?? sheet.rightNow.slots ?? []).map((s:{text:string})=>s.text),worldClockMs:seen[0].clockEpochMs,
      sensoryReceipts,newestBeat:sensoryReceipts[0]};
    const options = {provider:"anthropic"};
    const prompt = compileSeatPrompt(input,options);
    expect(prompt.breakdown.map(z=>z.cacheBreakpointApplied)).toEqual([true,true,false,false]);
    expect(compileSeatPrompt({...input,worldClockMs:input.worldClockMs+1},options,prompt).prefixBreak?.zone).toBe(3);
    expect(JSON.stringify(prompt.blocks)).toContain("The train leaves at noon.");
    for (const [key,value] of Object.entries({realities,chronicle,entities,sheet,prompt:prompt.blocks})) {
      if (hidden.test(JSON.stringify(value))) leaks.push(stage+" "+key);
    }
  }
  await api(b+"/realities","POST",{realityId:"r2",label:"Opaline",clockRateRatio:4,clockEpochMs:50000});
  await commitKernelMutation(sql,{...scope,realityId:"r2",expectedHeadSeq:(await head()).seq,actorSeat:"GM",
    opKind:"opening",entities:[entity("crystalvault","place"),person("guide","crystalvault","r2")]});
  await api(b+"/portals","POST",{kind:"dream",portalId:"sleep",fromPlaceId:"hall",toPlaceId:"crystalvault",
    toRealityId:"r2",bidirectional:true,permeability:passage()});
  const transit = (realityId:string) => api(b+"/entities/pc/transfer","POST",{portalId:"sleep",realityId});
  await transit("r1");
  await api(b+"/realities/r2","PATCH",{activeScene:true});
  await advanceRealityClock(sql,{...scope,actorSeat:"GM",expectedHeadSeq:(await head()).seq,realityId:"r2",elapsedMs:250});
  const dream = await send('"The tourmaline sings at midnight."',step("guide"));
  expect(dream.beats[0]).toMatchObject({realityId:"r2",placeId:"crystalvault"});
  expect(dream.worldClockMs).toBe(55000);
  await expect(tool("pc","recall",{query:"tourmaline"})).rejects.toThrow("membrane_forbidden");
  const memory = await recallMemories(sql,{...mind("pc"),query:"tourmaline"});
  expect(memory).toMatchObject([{actorId:"pc",worldClockMs:55000,subjectiveText:expect.stringContaining("tourmaline"),
    provenance:{sourceReceiptIds:[dream.receiptId],epistemicChain:{mode:"firsthand"}}}]);
  await checkPeer("during");
  await transit("r2");
  await api(b+"/realities/r1","PATCH",{activeScene:true});
  expect((await readState(sql,await head(),"pc"))?.physicalParent).toMatchObject({pose:{realityId:"r1",placeId:"hall"}});
  const after = await send('"The train is on time."');
  expect(after.worldClockMs).toBe(home.worldClockMs+1000);
  expect(await recallMemories(sql,{...mind("pc"),query:"tourmaline"})).toEqual(memory);
  expect(await clocks()).toMatchObject([{realityId:"r1",activeScene:true,clockEpochMs:after.worldClockMs},
    {realityId:"r2",activeScene:false,clockRateRatio:4,clockEpochMs:55000}]);
  await checkPeer("after");
  expect(leaks).toEqual([]);
}, testLimitMs);
