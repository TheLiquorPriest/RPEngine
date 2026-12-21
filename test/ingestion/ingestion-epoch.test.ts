// CORE §§4–5, 9–10, CR2.4/CR2.7 and API §9. Real PostgreSQL 17, Chord
// CoW sessions and QuickJS guests. No live provider or external service.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { crc32, deflateRawSync, deflateSync } from "node:zlib";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRpeV5Server } from "../../src/api";
import type { RphDaemonHandle } from "rp-harness";
import { openV5TestDb, closeV5TestPgCluster } from "../helpers/pg-v5";
import { IngestionJobs, Minds, Review, parseSourceOp, domains, type Source, type Fields, type Evidence } from "../../src/ingestion";
import { KernelSupervisor } from "../../src/supervisor";
import { mountFirstPartyOp, invokeBlueprintVerbOp, readBlueprintComponents } from "../../src/blueprints";
import { branch, readCut, readState } from "../../src/kernel/cow/read";
import { commitKernelMutation } from "../../src/kernel/cow";
import { listTier1Slots, selfRow } from "../../src/minds/tiers";
import { applySovereigntyGravity } from "../../src/kernel/sovereignty/prng";
import { ingestionEpochRoutes } from "../../src/api/routes/ingestion-epoch";
import { ApiFault, match, failure, json, pathParts, type Context } from "../../src/api/server/wire";
import { createProviders } from "../../src/api/server/providers";
import { execute, lookup } from "../../src/api/server/operations";

const scope={worldId:"shoals",branchId:"shoals:main"};
const owner={authenticated:true,principalKind:"owner",veilPolicy:"open",allowedPostures:["workshop"]} as const;
const signal=new AbortController().signal;
const ownerKey=crypto.randomUUID();
let app:Awaited<ReturnType<typeof createRpeV5Server>>,kernel:KernelSupervisor;
let db:Awaited<ReturnType<typeof openV5TestDb>>, daemon:RphDaemonHandle,context:Context,dataDir:string;
const jobs="/ingestion/jobs",epoch="/branches/main/epoch";
beforeAll(async()=>{
  db=await openV5TestDb();
  await db.sql`ALTER TABLE rpe_v5.rpe_ingestion_charge DROP COLUMN result`;
  dataDir=await mkdtemp(join(tmpdir(),"intake-"));
  app=await createRpeV5Server({dataDir,databaseUrl:db.connectionUrl,port:0,ownerKey});
  kernel=app.supervisor;
  daemon=app.daemon;
  const providers=await createProviders();
  const world=lookup("POST",["worlds"])!;
  await execute(daemon,kernel,providers,dataDir,{},world.route,{worldId:scope.worldId},owner,
    {title:"Shoals",defaultSovereignty:{master:0.23}},signal);
  context={sql:db.sql,connectionUrl:db.connectionUrl,supervisor:kernel,owner:{dataDir,daemon,kernel,providers},
    viewer:owner,params:{},w:scope.worldId,b:scope.branchId,signal};
},30000);
afterAll(async()=>{
  try { await app?.close(); } finally {
    try { await closeV5TestPgCluster(); } finally { if (dataDir) await rm(dataDir,{recursive:true,force:true}); }
  }
},30000);

// Direct route tests inspect typed errors and staged state. HTTP tests below
// exercise the server registry, authentication and worker dispatch.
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
function png(data:object,key:string,type="tEXt",compressed=false) {
  const text=Buffer.from(Buffer.from(JSON.stringify(data)).toString("base64"));
  const flags=type==="iTXt" ? Buffer.concat([Buffer.from([Number(compressed),0]),Buffer.from("en\0card\0")]):
    type==="zTXt" ? Buffer.from([0]):Buffer.alloc(0);
  const field=Buffer.concat([Buffer.from(key+"\0"),flags,compressed ? deflateSync(text):text]);
  const length=Buffer.alloc(4);
  length.writeUInt32BE(field.length);
  return Buffer.concat([Buffer.from("89504e470d0a1a0a","hex"),length,Buffer.from(type),field,Buffer.alloc(4)]).toString("base64");
}
function book() {
  const files={"META-INF/container.xml":'<container><rootfile full-path="story.opf"/></container>',
    "story.opf":'<manifest><item id="a" href="page.xhtml?part=1#title"/></manifest><spine><itemref idref="a"/></spine>',
    "page.xhtml":"<html><body><p>Ash &AMP; &LT;smoke&GT; &QUOT;&APOS; **rise**</p></body></html>"};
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
    entries:[{title:"Beacon",keys:["signal"],content:"A **tower**. {{outlet::beacon}} {{// Secret fog}}" }]}}},
  {kind:"stat_sheet_csv_json",authority:"rules_mechanics",content:"name,str,dex,trade\nIris,14,12,8\n"},
];

test("terminal decodes both PNG keys, closed secrets, variables, colors, outlets and cited chat",async()=>{
  expect(db.pgVersion).toStartWith("17.");
  expect(ingestionEpochRoutes).toHaveLength(43);
  const parse=(source:Source)=>kernel.dispatch(parseSourceOp,{source,sourceId:"pages"},{signal});
  for (const [key,spec] of [["chara","chara_card_v2"],["ccv3","chara_card_v3"]]) {
    const [c]=await parse({...sources[0],name:"card.png",content:png({...card,spec},key)});
    expect(c.converted.card.greetings).toHaveLength(3);
    expect(c.converted.card.speakerColor).toBe("#123abc");
  }
  for (const [type,compressed] of [["zTXt",true],["iTXt",false],["iTXt",true]] as const) {
    const [c]=await parse({...sources[0],name:"card.png",content:png(card,"ccv3",type,compressed)});
    expect(c.converted.card.greetings).toHaveLength(3);
  }
  const [message]=await parse({...sources[1],content:JSON.stringify({name:"Rain",mes:"**hidden** heard **unfinished",
    memory_font_colors:{Rain:"#abc"}})});
  expect(message.converted).toMatchObject({speakerColor:"#aabbcc",literal:"heard **unfinished"});
  const [worldBook]=await parse(sources[4]);
  expect(worldBook.converted.article.promptSlot).toBe("OUTLET:beacon");
  expect(worldBook.converted.article.markdownTemplate).toContain("{{#secret ");
  expect(worldBook.converted.literal).toContain("**tower**");
  expect(worldBook.converted.literal).not.toContain("fog");
  const [epub]=await parse({...sources[2],name:"chapter.epub",content:book()});
  expect(epub.converted.literal).toBe("Ash & <smoke> \"' **rise**");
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
  expect(await sql`SELECT 1 FROM rpe_v5.rpe_blueprint_head_ptr WHERE record_id='iris' LIMIT 1`).toHaveLength(0);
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
  const draft=trays.find((t:Fields)=>t.category==="rules_mechanics").items.find((i:Fields)=>i.kind==="mechanics");
  expect(draft.payload.blueprintDraft).toMatchObject({id:expect.stringMatching(/^imported-/),
    components:[{componentId:"rules"}],verbs:[{name:"set_rules"}]});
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
  expect(await sql`SELECT 1 FROM rpe_v5.rpe_blueprint_head_ptr WHERE record_id='iris' AND NOT deleted LIMIT 4`).toHaveLength(3);
  const memories=await sql`SELECT * FROM rpe_v5.rpe_cast_episode WHERE actor_id='pax' LIMIT 20`;
  expect(memories.find(m=>m.summary_md.includes("glass"))?.mode).toBe("ingested");
  expect(JSON.stringify(memories)).not.toContain("silver");
  expect(await sql`SELECT 1 FROM rpe_v5.rpe_wiki_article WHERE markdown_template LIKE '%glass%' LIMIT 1`).toHaveLength(0);
  expect(await sql`SELECT 1 FROM rpe_v5.rpe_kernel_receipt WHERE worded_summary LIKE '%glass%' LIMIT 1`).toHaveLength(0);
  const [commit]=await sql`SELECT before_slice FROM rpe_v5.rpe_kernel_receipt WHERE receipt_id=${result.commitReceiptId} LIMIT 1`;
  const {revisions,ingestion:b}=commit.before_slice;
  expect(revisions.find((r:Fields)=>r.entity.entityId==="iris").entity.deleted).toBeTrue();
  expect(b).toMatchObject({jobId:j.jobId});
  expect(b.sceneTurnSeqs).toHaveLength(1);
  expect(b.mindActorIds.sort()).toEqual(["iris","june","pax"]);
  expect(b.memoryIds).toHaveLength(5);
  expect(b.sensoryIds).toHaveLength(4);
  expect(b.collections.every((v:Fields)=>!v.existed)).toBeTrue();
  const tables=["world_opening","wiki_article","wiki_collection","wiki_backlink","secret_twin_hash","search_chunk",
    "cast_seat_config","cast_episode","cast_sensory_inbox","blueprint_head_ptr","blueprint_mount"];
  const exists=async (t:string)=>{
    if (t==="blueprint_head_ptr")
      return (await sql`SELECT 1 FROM rpe_v5.rpe_blueprint_head_ptr WHERE NOT deleted LIMIT 1`).length;
    if (t==="blueprint_mount")
      return (await sql`SELECT 1 FROM (SELECT DISTINCT ON (blueprint_id) deleted FROM rpe_v5.rpe_blueprint_mount
        ORDER BY blueprint_id, state_seq DESC) m WHERE NOT deleted LIMIT 1`).length;
    return (await sql`SELECT 1 FROM ${sql.identifier("rpe_v5","rpe_"+t)} LIMIT 1`).length;
  };
  for (const t of tables) if (t!=="wiki_backlink") expect(await exists(t),t).toBe(1);
  const url="/worlds/"+scope.worldId+path;
  await http(url+"/undo",{expectedHeadSeq:j.asOfTurnSeq},409);
  expect((await get(path)).status).toBe("committed");
  const undo=await http(url+"/undo",{expectedHeadSeq:result.headSeq});
  expect((await get(path)).status).toBe("review");
  expect(undo.headSeq).toBe(result.headSeq+1);
  const reverted=await readCut(sql,scope);
  for (const r of revisions) expect(await readState(sql,reverted,r.entity.entityId)).toBeUndefined();
  for (const t of tables) expect(await exists(t),t).toBe(0);
  expect(await listTier1Slots(sql,{...scope,actorId:"iris"})).toEqual([]);
  expect(await selfRow(sql,{...scope,actorId:"iris"})).toBeUndefined();
  expect(await sql`SELECT 1 FROM rpe_v5.rpe_kernel_receipt WHERE take_id=${j.jobId}
    AND superseded_by_receipt_id IS DISTINCT FROM ${undo.receiptId} LIMIT 1`).toHaveLength(0);
  expect(await sql`SELECT 1 FROM rpe_v5.rpe_kernel_receipt WHERE receipt_id=${undo.receiptId} AND op_kind='undo' LIMIT 1`)
    .toHaveLength(1);
  await http(url+"/undo",{},409);
  expect((await http(url+"/commit",{expectedHeadSeq:undo.headSeq})).commitReceiptId).not.toBe(result.commitReceiptId);
},30000);

async function founder() {
  if (await readState(db.sql,await readCut(db.sql,scope),"finch")) return;
  const setup=jobs+"/"+(await api(jobs,{sources:[{...sources[1],content:JSON.stringify({
    name:"Finch",mes:"I will count the harvest.",witnesses:["Finch"]})}]})).jobId;
  await api(setup+"/start");
  for (const category of domains) await api(setup+"/approve-category",{category});
  await api(setup+"/commit");
}

test("Undo restores an existing character, collection, prior self and occupied working slots",async()=>{
  await founder();
  const {sql}=db,actor={...scope,actorId:"finch"};
  const read=async()=>({
    entity:await readState(sql,await readCut(sql,scope),actor.actorId),slots:await listTier1Slots(sql,actor),
    self:await selfRow(sql,actor),memories:await sql`SELECT episode_id FROM rpe_v5.rpe_cast_episode
      WHERE branch_id=${scope.branchId} AND actor_id='finch' ORDER BY episode_id LIMIT 20`,
  });
  const before=await read();
  const [collection]=await sql`INSERT INTO rpe_v5.rpe_wiki_collection
    (world_id,branch_id,collection_id,title,enabled,activation_rule,updated_at)
    VALUES(${scope.worldId},${scope.branchId},'tide','Tide',false,'{}',1) RETURNING *`;
  const {jobId}=await api(jobs,{sources:[
    {...sources[1],content:JSON.stringify({name:"Finch",mes:"I swore to watch the tide.",memory_font_colors:{Finch:"#abc"}})},
    {...sources[4],content:{name:"Tide",entries:[{slug:"buoy",content:"A [[buoy]]"}]}},
    {...sources[5],content:{name:"Finch",tideTable:[{hour:4,depth:2}],licensed:true}},
    {...sources[2],content:"Unknown: far beacon"},
  ]});
  const path=jobs+"/"+jobId;
  await api(path+"/start");
  for (const category of domains) await api(path+"/approve-category",{category});
  const result=await api(path+"/commit");
  const changed=await read();
  expect(changed.entity?.speakerColor).toBe("#aabbcc");
  expect(changed.slots.length).toBe(before.slots.length+1);
  expect(changed.self).not.toEqual(before.self);
  expect(changed.memories.length).toBe(before.memories.length+1);
  const [slice]=await sql`SELECT before_slice->'ingestion' AS b FROM rpe_v5.rpe_kernel_receipt
    WHERE receipt_id=${result.commitReceiptId} LIMIT 1`;
  expect(slice.b.collections).toEqual([{collectionId:"tide",existed:true}]);
  expect(slice.b.mindActorIds).toContain("finch");
  expect(await sql`SELECT 1 FROM rpe_v5.rpe_protected_unknown WHERE subject='far beacon' LIMIT 1`).toHaveLength(1);
  await api(path+"/undo");
  expect(await read()).toEqual(before);
  expect([...await sql`SELECT * FROM rpe_v5.rpe_wiki_collection WHERE collection_id='tide' LIMIT 2`]).toEqual([collection]);
  expect(await sql`SELECT 1 FROM rpe_v5.rpe_wiki_backlink WHERE from_slug='buoy' LIMIT 1`).toHaveLength(0);
  expect(await sql`SELECT 1 FROM rpe_v5.rpe_protected_unknown WHERE subject='far beacon' LIMIT 1`).toHaveLength(0);
},15000);

test("Epoch checkpoints distinguish forged gravity, cultural and economic interrupts and live default",async()=>{
  const {sql}=db;
  await founder();
  const q={durationSpec:{amount:2,unit:"months"},sovereigntyScope:"epoch_only",supplyThreshold:0,
    spendCapUsd:0,actorIds:["finch"]};
  const before=(await branch(sql,scope)).sovereigntyProfile;
  const worldDefault=async ()=>(await sql`SELECT forged_sovereignty FROM rpe_v5.rpe_world
    WHERE world_id=${scope.worldId} LIMIT 1`)[0].forged_sovereignty;
  const initial=await worldDefault();
  const abandoned=await api(epoch+"/start",q);
  expect((await http("/worlds/"+scope.worldId+epoch+"/"+abandoned.runId+"/cancel")).status).toBe("cancelled");
  expect((await get(jobs+"/"+abandoned.runId)).status).toBe("cancelled");
  expect((await api(epoch+"/preflight",q)).sovereigntyGravity).toBe(0.5);
  const r=await api(epoch+"/start",{...q,sovereigntyGravity:0});
  const {runId}=r,path=epoch+"/"+runId;
  expect(r).toMatchObject({status:"interrupted",step:1,interrupt:{kind:"physical_economic_threshold"},
    forgedSovereignty:{master:0},activePlay:before});
  expect((await api(epoch+"/pause",{runId})).status).toBe("paused");
  const first=await get(jobs,{limit:1});
  expect(first.items[0]).toMatchObject({jobId:runId,status:"paused",preflight:{epoch:true}});
  expect((await get(jobs,{limit:1,cursor:first.nextCursor})).items[0].jobId).not.toBe(runId);
  expect((await api(epoch+"/resume",{runId})).status).toBe("interrupted");
  const zoom=await api(path+"/interrupt",{action:"zoom_in_rehearse",step:1});
  expect(zoom.rehearsalId).toBeString();
  const resume=await api(epoch+"/resume",{runId});
  expect(resume.step).toBe(2);
  const done=await api(path+"/interrupt",{action:"let_world_decide",step:2});
  expect(done.status).toBe("completed");
  expect((await get(path)).activePlay).toEqual(before);
  expect(await worldDefault()).toEqual(initial);
  expect((await branch(sql,scope)).sovereigntyProfile).toEqual(before);
  const receipts=await sql`SELECT receipt_id,after_slice,sovereignty_snapshot FROM rpe_v5.rpe_kernel_receipt
    WHERE take_id=${runId} AND op_kind='macro_epoch' ORDER BY state_seq LIMIT 3`;
  expect(receipts).toHaveLength(2);
  expect(receipts[1].after_slice.sourceReceiptIds).toContain(receipts[0].receipt_id);
  expect(receipts[1].sovereignty_snapshot.master).toBe(0);
  const cold=receipts[0].after_slice.epoch;
  expect(cold.mercy).toBeLessThan(applySovereigntyGravity(cold.draw,1));
  const attendance=await sql`SELECT e.actor_id,m.actor_id remembered FROM rpe_v5.rpe_ingestion_edge e
    JOIN rpe_v5.rpe_cast_episode m ON e.scene_id::uuid=ANY(m.source_receipt_ids)
    WHERE job_id=${runId} LIMIT 3`;
  expect(attendance).toHaveLength(2);
  for (const edge of attendance) expect(edge.actor_id).toBe(edge.remembered);
  const other=await api(epoch+"/start",{...q,sovereigntyGravity:1,sovereigntyScope:"set_live_default",
    supplyThreshold:1000,culturalThreshold:0});
  expect(other.interrupt.kind).toBe("cultural_turning_point");
  expect((await branch(sql,scope)).sovereigntyProfile.master).toBe(1);
  expect((await worldDefault()).master).toBe(1);
  const steer=epoch+"/"+other.runId+"/interrupt";
  expect((await api(steer,{action:"steer_continue",step:1,steering:{reserveDelta:100,trustDelta:5}})).step).toBe(2);
  expect((await api(steer,{action:"let_world_decide",step:2})).status).toBe("completed");
  expect((await branch(sql,scope)).sovereigntyProfile.master).toBe(1);
},30000);

test("Epoch advances a mounted calendar in QuickJS and settles final steering without advancing twice",async()=>{
  const host={...scope,connectionUrl:db.connectionUrl,actorSeat:"owner",blueprintId:"calendar-culture"};
  await founder();
  if (!await readState(db.sql,await readCut(db.sql,scope),"harbor")) {
    const cut=await readCut(db.sql,scope);
    await commitKernelMutation(db.sql,{...scope,actorSeat:"owner",opKind:"opening",expectedHeadSeq:cut.headSeq,
      entities:[{entityId:"harbor",kind:"place",canonicalName:"Harbor",aliases:[],pronouns:{subj:"it",obj:"it",poss:"its",refl:"itself"},standing:"canon",aliveOrIntact:true,isPublicBaseline:true,createdAtTurnSeq:0}]});
  }
  const mount=await kernel.dispatch(mountFirstPartyOp,{...host,config:{}},{signal});
  const enabled=await kernel.dispatch(invokeBlueprintVerbOp,{...host,expectedHeadSeq:mount.headSeq,
    entityIds:["harbor"],verb:"configureCalendar",args:{placeId:"harbor",kind:"gregorian"},audience:"gm_steward"},{signal});
  expect(enabled.ok).toBeTrue();
  const run=await api(epoch+"/start",{durationSpec:"2 days",supplyThreshold:0,actorIds:["finch"]});
  const path=epoch+"/"+run.runId+"/interrupt";
  const last=await api(path,{action:"let_world_decide",step:1});
  const end=await api(path,{action:"steer_continue",step:2,steering:"Reserves +25"});
  expect(end.status).toBe("completed");
  expect(end.state.reserves).toBe(last.state.reserves+25);
  expect(end.clockMs).toBe(last.clockMs);
  const [calendar]=await readBlueprintComponents(db.sql,{...scope,blueprintId:"calendar-culture",componentId:"calendars",entityIds:["harbor"]});
  expect(calendar.data).toMatchObject({date:{clockMs:end.clockMs}});
},15000);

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
  const learned=await review.trays(sql,{category});
  expect(learned.trays[0].reviewDepth).toBe("exhaustive");
  expect(learned.reviewDepth).toBe("exhaustive");
  await api(path+"/cancel");
});

test("all stat components are trialed, and a late duplicate Wiki write rolls back the whole import",async()=>{
  const {sql}=db;
  const stats={...sources[5],content:[
    {name:"Nera",str:14,balanceMinorUnits:200,currency:"G"},
    {name:"Lantern",ownerEntityId:"nera",durabilityMax:10,durabilityCurrent:8},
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
  expect(await sql`SELECT 1 FROM rpe_v5.rpe_blueprint_head_ptr WHERE record_id='nera' AND NOT deleted LIMIT 1`).toHaveLength(0);
  expect(await sql`SELECT 1 FROM rpe_v5.rpe_wiki_article WHERE slug='repeat' LIMIT 1`).toHaveLength(0);
  expect((await get(path)).status).toBe("review");
  await api(path+"/cancel");
  const second=jobs+"/"+(await api(jobs,{sources:[stats]})).jobId;
  await api(second+"/start");
  await api(second+"/approve-category",{category:"rules_mechanics"});
  expect((await api(second+"/commit")).readinessScorecard.rulesMapped).toBe(3);
  const rows=await sql`SELECT DISTINCT blueprint_id FROM rpe_v5.rpe_blueprint_head_ptr
    WHERE record_id IN ('lantern','ward','nera') AND NOT deleted ORDER BY blueprint_id LIMIT 6`;
  expect(rows.map(r=>r.blueprint_id)).toEqual(["collectives-governance","d20","economy-core","outfits-edc","sheets"]);
  const invalid=jobs+"/"+(await api(jobs,{sources:[{...sources[5],content:{name:"Shore",orgType:"invalid"}}]})).jobId;
  const problem=await api(invalid+"/start").catch(e=>e);
  expect(problem).toBeInstanceOf(Error);
  expect(await get(invalid)).toMatchObject({status:"paused",stage:3});
  await api(invalid+"/cancel");
},30000);

async function http(path:string,body:Fields={},status=200,method="POST") {
  const reply=await fetch(app.url+"/api/v1"+path,{method,headers:{authorization:"Bearer "+ownerKey,
    "content-type":"application/json"},body:JSON.stringify(body)});
  const result=await reply.json();
  expect(reply.status,path+" "+JSON.stringify(result.error)).toBe(status);
  return result;
}

test("HTTP paid excavation, SQL-sliced minds, checkpoint replay, refresh, relive and Epoch",async()=>{
  const {sql}=db;
  const root="/worlds/"+scope.worldId;
  const drop=(q:Fields={})=>http(root+jobs,{sources:[sources[1]],...q});
  const malformed=await drop({sources:[{...sources[2],content:"Stats: {broken"}]});
  await http(root+jobs+"/"+malformed.jobId+"/start",{},422);
  const offline=await drop();
  expect(offline.preflight).toMatchObject({estimatedCalls:0,estimatedCostUsdBand:[0,0]});
  expect((await http(root+jobs+"/"+offline.jobId+"/start")).spentUsd).toBe(0);
  const calls:Fields[]=[],secret=crypto.randomUUID();
  const first=Promise.withResolvers<void>(),release=Promise.withResolvers<void>();
  const provider=Bun.serve({port:0,hostname:"127.0.0.1",async fetch(req) {
    if (!req.url.endsWith("/chat/completions") || req.headers.get("authorization")!=="Bearer "+secret)
      return new Response(null,{status:403});
    const {model,messages,response_format}=await req.json();
    const input=JSON.parse(messages.at(-1).content);
    calls.push({...input,model,schema:response_format?.json_schema?.name,system:messages[0].content});
    if (calls.length===1) { first.resolve(); await release.promise; }
    const {actorId,evidence}=input as {actorId:string;evidence:Evidence[]};
    const output=evidence ? {actorId,tier1:[{slotId:"stake",kind:"scene_read",text:evidence[0].text}],
      tier2:evidence.map(e=>({sceneId:e.sceneId,worldClockMs:e.clockMs,retention:"scar",emotionalCharge:0.8,
        subjectiveText:e.text,provenance:{sourceReceiptIds:[e.sceneId],agendaLens:e.text,confidence:"suspects",
          epistemicChain:{mode:e.mode,hops:e.hops,...(e.sourceActorId && {sourceSeatId:e.sourceActorId})},fidelityState:"settled"}})),
      tier3:{coreConvictions:[],instinctiveReflexes:[],scarsAndTraumas:evidence.map(e=>e.text),
        voiceFingerprint:evidence[0].text,originLensIds:[],standingGraph:{}}} :
      input.kind==="novels" ? {people:[{name:"Nell"},{name:"Oak"}],
        events:[{sceneId:"wake",text:input.passage},{sceneId:"wake2",text:"Quiet tide",causedBySceneId:"wake"}],
        attendanceGraph:[{sceneId:"wake",witnesses:["Nell"]},{sceneId:"wake2",witnesses:["Oak"]}],
        rumorTransmissionGraph:[{sceneId:"wake",from:"Nell",to:"Oak",message:"A wave",spin:"In haste",hops:1}],
        claims:[{subject:"Tide",value:"low"},{subject:"Tide",value:"high"}]} :
      {places:["Moon Pier"],events:[{sceneId:input.name,text:input.passage}],
        attendanceGraph:[{sceneId:input.name,witnesses:["June"]}],openThreads:["The boat is missing"]};
    const send=(delta:object,finish_reason:string|null)=>"data: "+JSON.stringify({id:"chatcmpl-ready",created:12345,model,
      object:"chat.completion.chunk",choices:[{index:0,delta,finish_reason}],
      usage:{prompt_tokens:200,completion_tokens:300,total_tokens:500}})+"\n\n";
    return new Response(send({role:"assistant",content:JSON.stringify(output)},null)+send({},"stop")+"data: [DONE]\n\n",
      {headers:{"content-type":"text/event-stream"}});
  }});
  try {
    const connection=await http("/connections",{kind:"openai_compatible",label:"Local",modelId:"local-test",
      baseUrl:provider.url.origin+"/v1",apiKey:secret,pricing:{input:1,output:2}});
    expect((await stat(join(dataDir,"secrets.json"))).mode & 0o777).toBe(0o600);
    const free=await drop({useDeterministicOnly:true});
    expect(free.preflight.estimatedCalls).toBe(0);
    expect((await http(root+jobs+"/"+free.jobId+"/start")).spentUsd).toBe(0);
    const fallback=await drop();
    expect(fallback.preflight.estimatedCalls).toBe(6);
    await http(root+jobs+"/"+fallback.jobId+"/cancel");
    await http("/agents/corpus-excavator",{connectionId:connection.id,modelId:"local-test"},200,"PATCH");
    await http("/agents/character",{connectionId:connection.id,modelId:"local-test"},200,"PATCH");
    const job=await drop({spendCapUsd:0});
    const path=root+jobs+"/"+job.jobId;
    expect(job.preflight.estimatedCalls).toBe(6);
    expect(job.preflight.estimatedCostUsdBand[1]).toBeGreaterThan(0);
    expect(job.preflight.estimatedTokens).toBeGreaterThan(0);
    expect(JSON.stringify(job)).not.toContain(secret);
    expect((await http(path+"/start")).pauseReason).toBe("spend_cap");
    expect(calls).toHaveLength(0);
    const advancing=http(path+"/resume",{spendCapUsd:2});
    try {
      await Promise.race([first.promise,advancing]);
      expect((await http(path+"/pause")).status).toBe("paused");
    } finally { release.resolve(); }
    expect((await advancing).checkpoint).toBe(0);
    const complete=await http(path+"/resume");
    expect(complete.status).toBe("review");
    expect(complete.spentUsd).toBeCloseTo(6*0.0008,6);
    expect(calls).toHaveLength(6);
    const seen=(id:string)=>calls.filter(c=>c.evidence && c.actorId===id);
    expect(seen("iris")).toHaveLength(1);
    expect(JSON.stringify(seen("iris")[0].evidence)).not.toMatch(/amber|deliberate|hidden signal/);
    expect(JSON.stringify(seen("pax")[0].evidence)).toContain("deliberate");
    expect(JSON.stringify(seen("pax")[0].evidence)).not.toMatch(/silver|hidden signal/);
    expect(JSON.stringify(seen("june")[0].evidence)).not.toMatch(/silver|amber|door/);
    expect(seen("june")[0].system).toContain("Perceptual Membrane");
    expect(calls[0].system).toContain("SourceCorpus");
    expect(calls[0].schema).toBe("excavate");
    expect(seen("iris")[0].schema).toBe("crystallize");
    expect(await sql`SELECT 1 FROM rpe_v5.rpe_ingestion_candidate WHERE job_id=${job.jobId}
      AND kind='place' AND payload->>'name'='Moon Pier' LIMIT 1`).toHaveLength(1);
    const sceneId=seen("iris")[0].evidence[0].sceneId;
    const requestId=crypto.randomUUID(),request={sceneId,actorId:"iris",requestId};
    await http(path+"/relive-scene",{...request,actorId:"june"},403);
    const deep=await http(path+"/relive-scene",request);
    expect(await http(path+"/relive-scene",request)).toEqual(deep);
    expect(calls).toHaveLength(7);
    expect(await sql`SELECT request_id FROM rpe_v5.rpe_ingestion_charge
      WHERE job_id=${job.jobId} AND request_id=${requestId} LIMIT 2`).toHaveLength(1);
    await http(path+"/candidates/"+sceneId+"/adjudicate",{action:"edit",editedPayload:{text:"A new key."}});
    expect(seen("iris").at(-1)!.evidence[0].text).toBe("A new key.");
    await http(path+"/cancel");
    const book=await drop({sources:[{...sources[2],content:"The **wake** broke."}]});
    const bookPath=root+jobs+"/"+book.jobId;
    expect((await http(bookPath+"/start")).status).toBe("review");
    expect(seen("nell")[0].evidence.map((e:Evidence)=>e.text)).toEqual(["The **wake** broke."]);
    expect(seen("oak")[0].evidence.map((e:Evidence)=>e.text)).toEqual(["A wave","Quiet tide"]);
    expect(seen("oak")[0].evidence[0]).toMatchObject({mode:"rumor",spin:"In haste",sourceActorId:"nell"});
    const conflicts=await sql`SELECT conflict_severity FROM rpe_v5.rpe_ingestion_candidate
      WHERE job_id=${book.jobId} AND conflict_severity<>'none' LIMIT 3`;
    expect(conflicts.map(c=>c.conflict_severity)).toEqual(["hard_contradiction"]);
    await http(bookPath+"/cancel");
    await founder();
    const q={durationSpec:"1 day",actorIds:["finch"],supplyThreshold:0};
    expect((await http(root+epoch+"/preflight",q)).estimatedCalls).toBe(1);
    const run=await http(root+epoch+"/start",{...q,spendCapUsd:0});
    const paused=await http(root+epoch+"/"+run.runId+"/interrupt",{action:"let_world_decide"});
    expect(paused).toMatchObject({status:"paused",pauseReason:"spend_cap",spentUsd:0});
    const end=await http(root+epoch+"/resume",{runId:run.runId,spendCapUsd:2});
    expect(end.headSeq).toBe(paused.headSeq);
    expect(end.status).toBe("completed");
    expect(end.spentUsd).toBeGreaterThan(0);
    const [event]=await new Minds(run.runId).slice(sql,"finch");
    await http(root+jobs+"/"+run.runId+"/relive-scene",{actorId:"finch",sceneId:event.sceneId});
    expect(seen("finch").at(-1)!.reliveSceneId).toBe(event.sceneId);
    expect(connection.id).toBeString();
  } finally { release.resolve(); await provider.stop(true); }
},30000);
