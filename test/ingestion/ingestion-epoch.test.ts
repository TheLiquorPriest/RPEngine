// CORE §§4–5, 9–10, CR2.4/CR2.7 and API §9. Real PostgreSQL 17, Chord
// CoW sessions and QuickJS guests. No live provider or external service.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { crc32, deflateRawSync } from "node:zlib";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRphDaemon, type RphDaemonHandle } from "rp-harness";
import { openV5TestDb, closeV5TestPgCluster } from "../helpers/pg-v5";
import { IngestionJobs, Minds, Review, parseSourceOp, domains, type Source, type Fields } from "../../src/ingestion";
import { KernelSupervisor } from "../../src/supervisor";
import { mountFirstPartyOp, invokeBlueprintVerbOp, readBlueprintComponents } from "../../src/blueprints";
import { branch, readCut, readState } from "../../src/kernel/cow/read";
import { applySovereigntyGravity } from "../../src/kernel/sovereignty/prng";
import { ingestionEpochRoutes } from "../../src/api/routes/ingestion-epoch";
import { ApiFault, match, failure, json, pathParts, type Context } from "../../src/api/server/wire";
import { createProviders } from "../../src/api/server/providers";
import { execute, lookup } from "../../src/api/server/operations";

const scope={worldId:"shoals",branchId:"shoals:main"};
const owner={authenticated:true,principalKind:"owner",veilPolicy:"open",allowedPostures:["workshop"]} as const;
const signal=new AbortController().signal;
const kernel=new KernelSupervisor();
let db:Awaited<ReturnType<typeof openV5TestDb>>, daemon:RphDaemonHandle,context:Context,dataDir:string;
const jobs="/ingestion/jobs",epoch="/branches/main/epoch";
beforeAll(async()=>{
  db=await openV5TestDb();
  dataDir=await mkdtemp(join(tmpdir(),"intake-"));
  daemon=await createRphDaemon({dataDir,databaseUrl:db.connectionUrl,listen:false});
  const providers=await createProviders();
  const world=lookup("POST",["worlds"])!;
  await execute(daemon,kernel,providers,dataDir,{},world.route,{worldId:scope.worldId},owner,
    {title:"Shoals",defaultSovereignty:{master:0.23}},signal);
  context={sql:db.sql,connectionUrl:db.connectionUrl,supervisor:kernel,owner:{dataDir,daemon,kernel,providers},
    viewer:owner,params:{},w:scope.worldId,b:scope.branchId,signal};
},30000);
afterAll(async()=>{
  try { await kernel.close(); } finally {
    try { await daemon?.close(); } finally {
      try { await closeV5TestPgCluster(); } finally { if (dataDir) await rm(dataDir,{recursive:true,force:true}); }
    }
  }
},30000);

// The central route list is joined in Wave 2. Exercise these actual parsers,
// handlers, fault mapper and wire size guard without mutating that registry.
async function api(suffix:string,input:Fields={},method="POST"):Promise<any> {
  const parts=pathParts("/worlds/"+scope.worldId+suffix);
  for (const r of ingestionEpochRoutes) {
    const params=match(r.path,parts);
    if (params && r.method===method) {
      expect(r.access).toBe("owner");
      return await json(await r.run({...context,params},r.parse(input))).json();
    }
  }
  throw Error("Missing endpoint "+suffix);
}
const get=(path:string,q?:Fields)=>api(path,q,"GET");
const card={spec:"chara_card_v3",data:{name:"Iris",description:"A lantern keeper.",first_mes:"The tide turned.",
  alternate_greetings:["The lantern glows.","The bell is quiet."],extensions:{memory_font_colors:{Iris:"#123abc"}}}};
function png(data:object,key:string) {
  const field=Buffer.from(key+"\0"+Buffer.from(JSON.stringify(data)).toString("base64"));
  const length=Buffer.alloc(4);
  length.writeUInt32BE(field.length);
  return Buffer.concat([Buffer.from("89504e470d0a1a0a","hex"),length,Buffer.from("tEXt"),field,Buffer.alloc(4)]).toString("base64");
}
function book() {
  const files={"META-INF/container.xml":'<container><rootfile full-path="story.opf"/></container>',
    "story.opf":'<manifest><item id="a" href="page.xhtml"/></manifest><spine><itemref idref="a"/></spine>',
    "page.xhtml":"<html><body><p>Ash &amp; smoke.</p></body></html>"};
  const blocks:Buffer[]=[],directory:Buffer[]=[];
  let offset=0;
  for (const [path,text] of Object.entries(files)) {
    const data=deflateRawSync(text),header=Buffer.alloc(30),index=Buffer.alloc(46);
    header.writeUInt32LE(0x04034b50);
    header.writeUInt16LE(20,4);
    header.writeUInt16LE(8,8);
    header.writeUInt32LE(crc32(text),14);
    header.writeUInt32LE(data.length,18);
    header.writeUInt32LE(text.length,22);
    header.writeUInt16LE(path.length,26);
    index.writeUInt32LE(0x02014b50);
    header.copy(index,6,4);
    index.writeUInt32LE(offset,42);
    blocks.push(header,Buffer.from(path),data);
    directory.push(index,Buffer.from(path));
    offset+=header.length+path.length+data.length;
  }
  const end=Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(3,8);
  end.writeUInt16LE(3,10);
  end.writeUInt32LE(Buffer.concat(directory).length,12);
  end.writeUInt32LE(offset,16);
  return Buffer.concat([...blocks,...directory,end]).toString("base64");
}
const chat=[
  {name:"Iris",mes:"I promised to hide the silver key. {{// Secret hidden signal}}",witnesses:["Iris"],worldClockMs:91,
    rumors:[{from:"Iris",to:"Pax",message:"A door was shut.",spin:"It was deliberate."}]},
  {name:"Pax",mes:"An amber ring fell.",witnesses:["Pax"],worldClockMs:93,place:"Harbor"},
  {name:"June",mes:"I saw the coast.",witnesses:["June"],worldClockMs:99},
].map(x=>JSON.stringify(x)).join("\n");
const sources:Source[]=[
  {kind:"character_card_v2_v3",authority:"authoritative_canon",content:card},
  {kind:"chat_jsonl",authority:"story_transcript",content:chat},
  {kind:"novels",authority:"authoritative_canon",content:"Fact: Hill = basalt\nThread: Find a boat\n{{setvar::salt::3}}{{getvar::salt}}"},
  {kind:"novels",authority:"unreliable_testimony",actorId:"pax",content:"Claim: Hill = glass"},
  {kind:"lumiverse_world_book",authority:"authoritative_canon",content:{world_book:{name:"Harbors",
    entries:[{title:"Beacon",keys:["signal"],content:"A tower. {{outlet::beacon}} {{// Secret fog}}" }]}}},
  {kind:"stat_sheet_csv_json",authority:"rules_mechanics",content:"name,str,dex,trade\nIris,14,12,8\n"},
];

test("terminal decodes both PNG keys, closed secrets, variables, colors, outlets and cited chat",async()=>{
  expect(db.pgVersion).toStartWith("17.");
  expect(ingestionEpochRoutes).toHaveLength(19);
  const parse=(source:Source)=>kernel.dispatch(parseSourceOp,{source,sourceId:"pages"},{signal});
  for (const [key,spec] of [["chara","chara_card_v2"],["ccv3","chara_card_v3"]]) {
    const [c]=await parse({...sources[0],name:"card.png",content:png({...card,spec},key)});
    expect(c.converted.card.greetings).toHaveLength(3);
    expect(c.converted.card.speakerColor).toBe("#123abc");
  }
  const [worldBook]=await parse(sources[4]);
  expect(worldBook.converted.article.promptSlot).toBe("OUTLET:beacon");
  expect(worldBook.converted.article.markdownTemplate).toContain("{{#secret ");
  expect(worldBook.converted.literal).not.toContain("fog");
  const [epub]=await parse({...sources[2],name:"chapter.epub",content:book()});
  expect(epub.converted.literal).toBe("Ash & smoke.");
  const raw='{"rows": [ {"name": "Œn"}, { "name" : "Sol", "coins": 5 } ]}';
  const stats=await parse({...sources[5],content:raw});
  expect(Buffer.from(raw).subarray(...stats[1].citation.byteRange).toString()).toBe('{ "name" : "Sol", "coins": 5 }');
  expect((await parse(sources[2]))[0].converted.fields).toMatchObject([
    {key:"salt",value:3,operation:"setvar"},{key:"salt",operation:"getvar"},
  ]);
  const [secret]=await parse({...sources[2],content:"Public {{// Secret}}undisclosed"});
  expect(secret.converted.literal).toBe("Public");
  expect(secret.converted.template).toEndWith("{{/secret}}");
  const across=await parse({...sources[2],content:"Visible {{// Secret}}\n\n# another heading\n"+
    "buried ".repeat(1300)+"{{// End Secret}}safe"});
  expect(across.map(c=>c.converted.literal).join(" ")).toBe("Visible safe");
  const lines=await parse(sources[1]);
  expect(Buffer.from(chat).subarray(...lines[1].citation.byteRange).toString()).toBe(chat.split("\n")[1]);
});

test("a spend ceiling and generation fence survive a pause during a paid batch",async()=>{
  const gate=Promise.withResolvers<void>(),started=Promise.withResolvers<void>();
  const calls:string[]=[];
  const jobs=new IngestionJobs(db.sql,signal,{maxCostUsd:0.5,async excavate(chunk,{requestId}) {
    calls.push(requestId);
    started.resolve();
    await gate.promise;
    return {places:[chunk.passage]};
  }});
  const j=await jobs.create(scope,[{...sources[2],content:"Harbor"}],0);
  const control=(a:"start"|"pause"|"resume"|"cancel",cap?:number)=>jobs.control(scope.worldId,j.jobId,a,cap);
  expect(j.preflight).toMatchObject({chunkCount:1,estimatedCalls:1,estimatedCostUsdBand:[0,0.5]});
  expect((await control("start")).pauseReason).toBe("spend_cap");
  expect(calls).toHaveLength(0);
  const advancing=control("resume",0.5);
  await started.promise;
  try { expect((await control("pause")).status).toBe("paused"); } finally { gate.resolve(); }
  expect((await advancing).checkpoint).toBe(0);
  expect((await control("resume")).spentUsd).toBe(0.5);
  expect(new Set(calls).size).toBe(1);
  expect((await control("cancel")).status).toBe("cancelled");
  await expect(control("resume")).rejects.toThrow();
},10000);

test("PG stages 1–5, SQL witness boundary, conflict triage, live rehearsal and atomic publication",async()=>{
  const {sql}=db;
  const first=await api(jobs,{upload:{content:chat.slice(0,50),part:0}});
  await api(jobs,{upload:{uploadId:first.uploadId,content:chat.slice(50),part:1}});
  const j=await api(jobs,{sources:sources.map((s,i)=>i===1 ?
    {kind:s.kind,authority:s.authority,uploadId:first.uploadId,parts:2}:s)});
  const path=jobs+"/"+j.jobId;
  expect(j.status).toBe("preflight");
  expect(j.preflight.detectedArtifacts.sort()).toEqual(["fields","openings","promptSlot","secret","speakerColor"]);
  expect(j.preflight.tokenCount).toBeGreaterThan(0);
  expect((await get(jobs)).items.map((item:Fields)=>item.jobId)).toContain(j.jobId);
  expect((await api(path+"/start",{spendCapUsd:0})).stage).toBe(5);
  expect((await get(path)).status).toBe("review");
  expect(await sql`SELECT 1 FROM rpe_v5.rpe_blueprint_component WHERE entity_id='iris' LIMIT 1`).toHaveLength(0);
  const minds=new Minds(j.jobId);
  const iris=await minds.slice(sql,"iris"),pax=await minds.slice(sql,"pax"),june=await minds.slice(sql,"june");
  expect(iris.map(e=>e.text)).toEqual(["I promised to hide the silver key."]);
  expect(pax.map(e=>e.text)).toEqual(["A door was shut.","An amber ring fell."]);
  expect(pax[0]).toMatchObject({mode:"rumor",spin:"It was deliberate.",sourceActorId:"iris",hops:1});
  expect(JSON.stringify(pax)).not.toMatch(/silver|hidden signal/);
  expect(JSON.stringify(june)).not.toMatch(/silver|amber|door/);
  await expect(api(path+"/relive-scene",{actorId:"june",sceneId:iris[0].sceneId})).rejects.toThrow();
  const deep=await api(path+"/relive-scene",{actorId:"iris",sceneId:iris[0].sceneId});
  expect(deep.tier2[0]).toMatchObject({retention:"oath",provenance:{fidelityState:"vivid"}});
  const trays=(await get(path+"/trays",{reviewDepth:"express"})).trays;
  expect(trays).toHaveLength(5);
  const tray=trays.find((t:Fields)=>t.category==="open_threads_conflicts");
  expect(tray).toMatchObject({conflictCount:1,categoryApprovalLocked:true});
  const [c]=tray.topExceptions;
  expect(c.conflictSeverity).toBe("hard_contradiction");
  expect(c.conflictScore).toBeGreaterThan(0);
  expect(c.conflicts[0].citation.sourceId).not.toBe(c.citation.sourceId);
  const approve=(category:string)=>api(path+"/approve-category",{category});
  const fault=await approve(tray.category).catch(e=>e);
  expect(fault).toBeInstanceOf(ApiFault);
  expect(failure(fault,()=>{throw fault;}).status).toBe(409);
  expect(fault.code).toBe("conflicts_unresolved");
  await api(path+"/candidates/"+c.candidateId+"/adjudicate",{action:"keep_as_layer3_testimony",targetActorId:"pax"});
  const preview=await api(path+"/rehearse-first-beat",{branchId:"main"});
  expect(preview).toMatchObject({disposition:"rehearsal",firstBeat:"The tide turned."});
  const child=await branch(sql,{...scope,branchId:scope.worldId+":"+preview.branchId});
  expect((await daemon.catalog.getSession(child.rphSessionId))?.scope.branchId).toBe(child.branchId);
  expect((await branch(sql,scope)).headSeq).toBe(j.asOfTurnSeq);
  for (const category of domains) await approve(category);
  expect((await get(path+"/trays")).trays.every((t:Fields)=>!t.categoryApprovalLocked && !t.pendingCount)).toBeTrue();
  await expect(api(path+"/commit",{expectedHeadSeq:9999})).rejects.toThrow();
  expect(await sql`SELECT 1 FROM rpe_v5.rpe_world_opening WHERE world_id=${scope.worldId} LIMIT 1`).toHaveLength(0);
  const result=await api(path+"/commit",{expectedHeadSeq:j.asOfTurnSeq});
  expect(result.readinessScorecard).toMatchObject({worldReady:true,rulesMapped:1,conflictsResolved:true,
    castMindsGrounded:{grounded:3,total:3},counts:{openings:3,scenes:3,testimonies:1}});
  expect((await api(path+"/commit")).headSeq).toBe(result.headSeq);
  const cut=await readCut(sql,scope);
  expect((await readState(sql,cut,"iris"))?.speakerColor).toBe("#123abc");
  expect((await readState(sql,cut,"field:salt"))?.attributes?.field).toMatchObject({value:3});
  expect(await sql`SELECT 1 FROM rpe_v5.rpe_world_opening LIMIT 4`).toHaveLength(3);
  expect(await sql`SELECT 1 FROM rpe_v5.rpe_blueprint_component WHERE entity_id='iris' LIMIT 4`).toHaveLength(2);
  const memories=await sql`SELECT * FROM rpe_v5.rpe_cast_tier2_memory WHERE actor_id='pax' LIMIT 20`;
  expect(memories.find(m=>m.subjective_text.includes("glass"))?.provenance.syntheticOrigin).toBe("ingested_testimony");
  expect(JSON.stringify(memories)).not.toContain("silver");
  expect(await sql`SELECT 1 FROM rpe_v5.rpe_wiki_article WHERE markdown_template LIKE '%glass%' LIMIT 1`).toHaveLength(0);
  expect(await sql`SELECT 1 FROM rpe_v5.rpe_kernel_receipt WHERE worded_summary LIKE '%glass%' LIMIT 1`).toHaveLength(0);
},30000);

async function founder() {
  if (await readState(db.sql,await readCut(db.sql,scope),"finch")) return;
  const setup=jobs+"/"+(await api(jobs,{sources:[{...sources[1],content:JSON.stringify({
    name:"Finch",mes:"I will count the harvest.",witnesses:["Finch"]})}]})).jobId;
  await api(setup+"/start");
  for (const category of domains) await api(setup+"/approve-category",{category});
  await api(setup+"/commit");
}

test("Epoch checkpoints distinguish forged gravity, cultural and economic interrupts and live default",async()=>{
  const {sql}=db;
  await founder();
  const q={durationSpec:{amount:2,unit:"months"},sovereigntyScope:"epoch_only",supplyThreshold:0,
    spendCapUsd:0,actorIds:["finch"]};
  const before=(await branch(sql,scope)).sovereigntyProfile;
  expect((await api(epoch+"/preflight",q)).sovereigntyGravity).toBe(0.5);
  const r=await api(epoch+"/start",{...q,sovereigntyGravity:0});
  const {runId}=r,path=epoch+"/"+runId;
  expect(r).toMatchObject({status:"interrupted",step:1,interrupt:{kind:"physical_economic_threshold"},
    forgedSovereignty:{master:0},activePlay:before});
  expect((await api(epoch+"/pause",{runId})).status).toBe("paused");
  const first=await get(jobs,{limit:1});
  expect(first.items[0]).toMatchObject({jobId:runId,preflight:{epoch:true}});
  expect((await get(jobs,{limit:1,cursor:first.nextCursor})).items[0].jobId).not.toBe(runId);
  expect((await api(epoch+"/resume",{runId})).status).toBe("interrupted");
  const zoom=await api(path+"/interrupt",{action:"zoom_in_rehearse",step:1});
  expect(zoom.rehearsalId).toBeString();
  const resume=await api(epoch+"/resume",{runId});
  expect(resume.step).toBe(2);
  const done=await api(path+"/interrupt",{action:"let_world_decide",step:2});
  expect(done.status).toBe("completed");
  expect((await get(path)).activePlay).toEqual(before);
  expect((await branch(sql,scope)).sovereigntyProfile).toEqual(before);
  const receipts=await sql`SELECT receipt_id,after_slice,sovereignty_snapshot FROM rpe_v5.rpe_kernel_receipt
    WHERE take_id=${runId} AND op_kind='macro_epoch' ORDER BY turn_seq LIMIT 3`;
  expect(receipts).toHaveLength(2);
  expect(receipts[1].after_slice.sourceReceiptIds).toContain(receipts[0].receipt_id);
  expect(receipts[1].sovereignty_snapshot.master).toBe(0);
  const cold=receipts[0].after_slice.epoch;
  expect(cold.mercy).toBeLessThan(applySovereigntyGravity(cold.draw,1));
  const attendance=await sql`SELECT e.actor_id,m.actor_id remembered FROM rpe_v5.rpe_ingestion_edge e
    JOIN rpe_v5.rpe_cast_tier2_memory m ON e.scene_id::uuid=ANY(m.source_receipt_ids)
    WHERE job_id=${runId} LIMIT 3`;
  expect(attendance).toHaveLength(2);
  for (const edge of attendance) expect(edge.actor_id).toBe(edge.remembered);
  const other=await api(epoch+"/start",{...q,sovereigntyGravity:1,sovereigntyScope:"set_live_default",
    supplyThreshold:1000,culturalThreshold:0});
  expect(other.interrupt.kind).toBe("cultural_turning_point");
  expect((await branch(sql,scope)).sovereigntyProfile.master).toBe(1);
  const steer=epoch+"/"+other.runId+"/interrupt";
  expect((await api(steer,{action:"steer_continue",step:1,steering:{reserveDelta:100,trustDelta:5}})).step).toBe(2);
  expect((await api(steer,{action:"let_world_decide",step:2})).status).toBe("completed");
  expect((await branch(sql,scope)).sovereigntyProfile.master).toBe(1);
},30000);

test("Epoch advances a mounted calendar in QuickJS and settles final steering without advancing twice",async()=>{
  const host={...scope,connectionUrl:db.connectionUrl,actorSeat:"owner",blueprintId:"calendar-culture"};
  await founder();
  const mount=await kernel.dispatch(mountFirstPartyOp,{...host,config:{}},{signal});
  const enabled=await kernel.dispatch(invokeBlueprintVerbOp,{...host,expectedHeadSeq:mount.headSeq,
    entityIds:["finch"],verb:"configure_calendar",args:{entityId:"finch",kind:"gregorian"},audience:"gm_steward"},{signal});
  expect(enabled.ok).toBeTrue();
  const run=await api(epoch+"/start",{durationSpec:"2 days",supplyThreshold:0,actorIds:["finch"]});
  const path=epoch+"/"+run.runId+"/interrupt";
  const last=await api(path,{action:"let_world_decide",step:1});
  const end=await api(path,{action:"steer_continue",step:2,steering:"Reserves +25"});
  expect(end.status).toBe("completed");
  expect(end.state.reserves).toBe(last.state.reserves+25);
  expect(end.clockMs).toBe(last.clockMs);
  const [projection]=await readBlueprintComponents(db.sql,{...scope,blueprintId:"calendar-culture",componentId:"clockProjection"});
  expect(projection.data).toMatchObject({clockMs:end.clockMs});
},15000);

test("the provider wakes once per actor and sees only that actor’s SQL evidence",async()=>{
  const seen=new Map<string,string>();
  const worker=new IngestionJobs(db.sql,signal,{maxCostUsd:0.125,async crystallize({actorId,evidence}) {
    expect(seen.has(actorId)).toBeFalse();
    seen.set(actorId,JSON.stringify(evidence));
    return {actorId,tier1:evidence.map((e,i)=>({slotId:"seen-"+i,kind:"scene_read",text:e.text})),
      tier2:evidence.map(e=>({sceneId:e.sceneId,worldClockMs:e.clockMs,retention:"scar",emotionalCharge:0.8,
        subjectiveText:e.text,provenance:{sourceReceiptIds:[e.sceneId],agendaLens:e.text,confidence:"suspects",
          epistemicChain:{mode:e.mode,hops:e.hops,...(e.sourceActorId && {sourceSeatId:e.sourceActorId})},
          fidelityState:"settled"}})),tier3:{coreConvictions:[],instinctiveReflexes:[],scarsAndTraumas:evidence.map(e=>e.text),
        voiceFingerprint:evidence[0].text,originLensIds:[],standingGraph:{}}};
  }});
  const j=await worker.create(scope,[sources[1]],0.375);
  expect(j.preflight.estimatedCalls).toBe(3);
  expect(seen.size).toBe(0);
  expect((await worker.control(scope.worldId,j.jobId,"start")).spentUsd).toBe(0.375);
  expect(seen.size).toBe(3);
  expect(seen.get("pax")).toContain("deliberate");
  expect(seen.get("pax")).not.toMatch(/silver|hidden signal/);
  expect(seen.get("iris")).not.toMatch(/amber|deliberate|hidden signal/);
  expect(seen.get("june")).not.toMatch(/door|silver|amber/);
  await worker.control(scope.worldId,j.jobId,"cancel");
});

test("chronological causes link earlier receipts and pin impossible dependencies",async()=>{
  const content=[
    {sceneId:"tide",mes:"The tide turned.",worldClockMs:4},
    {sceneId:"sail",mes:"The boat left.",worldClockMs:5,causedBySceneId:"tide"},
    {sceneId:"storm",mes:"The mast broke.",worldClockMs:1,causedBySceneId:"sail"},
  ].map(o=>JSON.stringify(o)).join("\n");
  const j=await api(jobs,{sources:[{...sources[1],content}]});
  const path=jobs+"/"+j.jobId;
  await api(path+"/start");
  const category="timeline_story";
  const [tray]=(await get(path+"/trays",{category,reviewDepth:"express"})).trays;
  expect(tray.topExceptions[0]).toMatchObject({conflictSeverity:"causal_break",
    conflicts:[{candidateId:tray.items[1].candidateId}]});
  expect(tray.items[1].payload.sourceReceiptIds).toEqual([tray.items[0].candidateId]);
  await api(path+"/candidates/"+tray.topExceptions[0].candidateId+"/adjudicate",{action:"reject"});
  await api(path+"/approve-category",{category});
  await api(path+"/commit");
  const [result]=await db.sql`SELECT after_slice FROM rpe_v5.rpe_kernel_receipt
    WHERE receipt_id=${tray.items[1].candidateId} LIMIT 1`;
  expect(result.after_slice.sourceReceiptIds).toEqual([tray.items[0].candidateId]);
});

test("indexed five-tray reads stay bounded as a transcript grows",async()=>{
  const lines=Array.from({length:256},(_,i)=>JSON.stringify({name:"Gull",mes:"I saw a boat. Log "+i}));
  const worker=new IngestionJobs(db.sql,signal);
  const j=await worker.create(scope,[{...sources[1],content:lines.join("\n")}]);
  await worker.control(scope.worldId,j.jobId,"start");
  const review=new Review(scope.worldId,j.jobId);
  const timing:number[]=[];
  for (let n=0;n<9;n++) {
    const start=performance.now();
    const {trays}=await review.trays(db.sql,{reviewDepth:"balanced"});
    timing.push(performance.now()-start);
    const beats=trays.find(t=>t.category==="timeline_story")!;
    expect(beats.count).toBe(256);
    expect(beats.items).toHaveLength(12);
    expect(beats.nextCursor).toBeString();
    const mind=trays.find(t=>t.category==="cast_minds_secrets")!.items.find(c=>c.kind==="mind")!;
    expect(mind.payload.tier1).toHaveLength(12);
    expect(mind.payload.tier2).toHaveLength(20);
  }
  const median=timing.sort((a,b)=>a-b)[4];
  console.info("Five-tray median",median.toFixed(2),"ms");
  expect(median).toBeLessThan(10);
  await worker.control(scope.worldId,j.jobId,"cancel");
},15000);

test("a rejected scene reopens affected approvals, and exceptions page separately from clean claims",async()=>{
  const {sql}=db;
  const draft=await api(jobs,{sources:[sources[1],{...sources[2],content:"Fact: Gate = red\n"+
    "Claim: Gate = blue\nProtected unknown: Crown\nFact: Crown = gold\nCause: missed tide\nThread: Shores"}]});
  const path=jobs+"/"+draft.jobId,review=new Review(scope.worldId,draft.jobId);
  await api(path+"/start");
  await review.approve(sql,"cast_minds_secrets");
  const minds=new Minds(draft.jobId),[event]=await minds.slice(sql,"iris");
  await review.adjudicate(sql,event.sceneId,{action:"reject"});
  expect(await minds.slice(sql,"iris")).toHaveLength(0);
  const [cast]=(await review.trays(sql,{category:"cast_minds_secrets",reviewDepth:"exhaustive"})).trays;
  expect(cast.pendingCount).toBe(2);
  expect(JSON.stringify(cast)).not.toMatch(/silver key|door was shut/);
  const category="open_threads_conflicts";
  let cursor:string|undefined;
  const pinned:string[]=[],normal:string[]=[];
  do {
    const [t]=(await review.trays(sql,{category,cursor,limit:1,reviewDepth:"express"})).trays;
    expect(t.categoryApprovalLocked).toBeTrue();
    expect(t.topExceptions.length+t.items.length).toBe(1);
    pinned.push(...t.topExceptions.map(c=>c.conflictSeverity));
    normal.push(...t.items.map(c=>c.candidateId));
    cursor=t.nextCursor ?? undefined;
  } while (cursor && pinned.length+normal.length<10);
  expect(pinned.sort()).toEqual(["causal_break","hard_contradiction","protected_unknown_clash"]);
  expect(new Set(normal).size).toBe(3);
  await review.adjudicate(sql,normal[0],{action:"accept"});
  expect((await review.trays(sql,{category})).trays[0].reviewDepth).toBe("exhaustive");
  await api(path+"/cancel");
});

test("all stat components are trialed, and a late duplicate Wiki write rolls back the whole import",async()=>{
  const {sql}=db;
  const stats={...sources[5],content:[
    {name:"Nera",str:14,balanceMinorUnits:200,currency:"G"},
    {name:"Lantern",durabilityMax:10,durabilityCurrent:8},
    {name:"Ward",orgType:"guild"},
  ]};
  const book={...sources[4],content:{entries:[{slug:"repeat",content:"First"},{slug:"repeat",content:"Second"}]}};
  const {jobId}=await api(jobs,{sources:[stats,book]});
  const path=jobs+"/"+jobId;
  const previous=await branch(sql,scope);
  expect((await api(path+"/start")).status).toBe("review");
  for (const category of domains) await api(path+"/approve-category",{category});
  await expect(api(path+"/commit")).rejects.toThrow("Article already exists");
  expect((await branch(sql,scope)).headSeq).toBe(previous.headSeq);
  expect(await sql`SELECT 1 FROM rpe_v5.rpe_blueprint_component WHERE entity_id='nera' LIMIT 1`).toHaveLength(0);
  expect(await sql`SELECT 1 FROM rpe_v5.rpe_wiki_article WHERE slug='repeat' LIMIT 1`).toHaveLength(0);
  expect((await get(path)).status).toBe("review");
  await api(path+"/cancel");
  const second=jobs+"/"+(await api(jobs,{sources:[stats]})).jobId;
  await api(second+"/start");
  await api(second+"/approve-category",{category:"rules_mechanics"});
  expect((await api(second+"/commit")).readinessScorecard.rulesMapped).toBe(3);
  const rows=await sql`SELECT DISTINCT blueprint_id FROM rpe_v5.rpe_blueprint_component
    WHERE entity_id IN ('lantern','ward','nera') ORDER BY blueprint_id LIMIT 6`;
  expect(rows.map(r=>r.blueprint_id)).toEqual(["d20","economy","gear-rules","orgs","sheets"]);
  const invalid=jobs+"/"+(await api(jobs,{sources:[{...sources[5],content:{name:"Shore",orgType:"invalid"}}]})).jobId;
  await expect(api(invalid+"/start")).rejects.toThrow();
  expect(await get(invalid)).toMatchObject({status:"paused",stage:3});
  await api(invalid+"/cancel");
},30000);
