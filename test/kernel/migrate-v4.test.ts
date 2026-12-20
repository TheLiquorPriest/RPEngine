// CORE §§5,9.2,13.1 and API ch. 11 #10. Exercise the worker boundary, the
// committed CoW and Wiki readers, and a byte-for-byte read-only SQLite source.
import { afterAll, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { closeV5TestPgCluster, openV5TestDb } from "../helpers/pg-v5";
import { KernelSupervisor } from "../../src/supervisor";
import { createWorld, resolveEntitiesAsOf } from "../../src/kernel/cow";
import { getPlaceFloorPlan } from "../../src/kernel/spatial";
import { kernelValidators } from "../../src/kernel/types";
import { compileMacro } from "../../src/macros/parser/cache";
import { compileWikiArticle } from "../../src/wiki/compiler";
import { listTier1Slots, memoryTimeline } from "../../src/minds/tiers";
import { runOfflineV4Migration, readMigrationReport, importLorebooksToWiki, crystallizeLegacyMinds } from "../../src/kernel/migrate";

afterAll(closeV5TestPgCluster);
type Sql = Awaited<ReturnType<typeof openV5TestDb>>["sql"];
const key = {worldId:"island",branchId:"b1"};
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const cap = 512*1024*1024;
const literal = "  “The tide.”\r\n\tThe clock struck.\n";
const poses = Array.from({length:21},(_,i) => ({x:-3.75+i,y:2.25+i,z:3.5*i}));
const packs = ["orgs","castlife","weather","vehicles","d20","combat","sheets","calendar-culture","travel-tactics","gear-rules"];
const holdings = {
  fund:{kind:"trust",fields:{owner:"court",balance_cents:3751}},
  court:{kind:"llc",fields:{subsidiaries:["yard"]}}, yard:{kind:"llp",fields:{owner:"court"}},
  bond:{kind:"holding",fields:{lots:[{qty:2,cost:313}]}}, bank:{kind:"account",fields:{opening:5000}},
  pocket:{kind:"wallet",fields:{cents:23}}, card:{kind:"card",fields:{account:"bank",limit:10000,daily_purchase_limit:399}},
  extra:{kind:"authorized_user_card",fields:{card:"card",holder:"pilot"}},
  debt:{kind:"loan",fields:{principal:30000,payment:105}}, rent:{kind:"flow",fields:{amount_cents:509}},
  home:{kind:"property",fields:{value:5000321}}, contract:{kind:"lease",fields:{amount_cents:555}},
};
async function seed(sql: Sql) {
  await sql.unsafe(`CREATE SCHEMA old;
    CREATE TABLE old.world_part ("user" text,world text,file text,bytes bytea,sha256 text,version bigint,created bigint,
      PRIMARY KEY("user",world,file));
    CREATE TABLE old.chat ("user" text,id text,world text,revision text,source_chat text,source_message text,
      head text,path text,created bigint,deleted bigint,PRIMARY KEY("user",id));
    CREATE TABLE old.turn ("user" text,id text,chat text,parent text,node text,depth bigint,kind text,message text,
      status text,story_time float8,created bigint,text text,PRIMARY KEY("user",id));
    CREATE TABLE old.change (id bigserial PRIMARY KEY,"user" text,turn text,ord bigint,lane text,op text,
      value text,applied bigint,created bigint,chat text,reality text);
    CREATE TABLE old.store_proj_mark ("user" text,chat text,node text,reality text,scene bigint,clock float8,
      revision text,context text,PRIMARY KEY("user",chat,node,reality));
    CREATE TABLE old.store_proj_entity ("user" text,chat text,node text,reality text,id text,kind text,name text,
      place text,doc_json text,PRIMARY KEY("user",chat,node,reality,id));
    CREATE TABLE old.store_proj_cast ("user" text,chat text,node text,reality text,character_id text,name text,
      person_id text,location text,doc_json text,PRIMARY KEY("user",chat,node,reality,character_id));
    CREATE TABLE old.store_proj_story ("user" text,chat text,node text,reality text,item_id text,kind text,scene_id text,
      status text,ord bigint,desk_ord bigint,desk text,doc_json text,PRIMARY KEY("user",chat,node,reality,item_id));
    CREATE TABLE old.store_proj_relation ("user" text,chat text,node text,reality text,id text,kind text,from_id text,
      to_id text,label text,doc_json text,PRIMARY KEY("user",chat,node,reality,id));
    CREATE TABLE old.store_proj_turn ("user" text,chat text,ord bigint,turn text,reply bigint,message text,n bigint,
      PRIMARY KEY("user",chat,ord));
    CREATE TABLE old.cast_binding ("user" text,"character" text,kind text,ref text,defines text,created bigint,
      PRIMARY KEY("user","character",kind,ref));
    CREATE TABLE old."character" (n bigserial PRIMARY KEY,"user" text,id text,chat text,name text,name_key text,created bigint,person text);
    INSERT INTO old."character" VALUES(1,'owner','pilot','b1','Pilot','pilot',1,'p0');
    INSERT INTO old.cast_binding VALUES ('owner','pilot','entry','harbor',NULL,1);
    INSERT INTO old.store_proj_turn VALUES ('owner','b1',0,'telling',1,'msg',1);
    INSERT INTO old.store_proj_relation VALUES('owner','b1','n','r1','["key",0]','in','key','box','in','{"type":"in","to":"box"}');
    INSERT INTO old.store_proj_story VALUES ('owner','b1','n','r1','event','beat',NULL,'open',1,1,NULL,
      '{"part":"beat","fields":{"prose":"The bell.","speakerSpans":[{"start":0,"end":8,"speakerId":"pilot"}]}}');
    CREATE TABLE old.character_doc (id bigserial PRIMARY KEY,"user" text,"character" text,part text,text text,chat text);
    CREATE TABLE old.migration_put ("user" text,what text,print text,PRIMARY KEY("user",what));
    INSERT INTO old.migration_put SELECT 'owner',i::text,repeat('a',17500) FROM generate_series(1,265) i;
    INSERT INTO old.chat SELECT 'owner','b'||i,'island','a',CASE WHEN i>1 THEN 'b'||(i-1) END,
      CASE WHEN i>1 THEN 'msg' END,'n','[{"turn":"telling","message":"msg","node":"n"}]',i,NULL FROM generate_series(1,35) i;
    INSERT INTO old.character_doc VALUES (1,'owner','pilot','inner_voice','Short, bright sentences.','b1');
    INSERT INTO old.change VALUES(1,'owner','telling',1,'world','mark','{"id":"pilot"}',1,8,NULL,'r1');
    INSERT INTO old.turn VALUES ('owner','swipe','b1',NULL,'prior',0,'reply','msg','settled',2,7,'Second take');`).simple();
  await sql`INSERT INTO old.turn VALUES ('owner','telling','b1',NULL,'n',0,'reply','msg','settled',2,8,${literal})`;
  for (const [file,body] of [["index.json",{name:"Island",head:"a"}],["rev/a.json",{id:"island",name:"Island"}]] as const) {
    const bytes = Buffer.from(JSON.stringify(body));
    await sql`INSERT INTO old.world_part VALUES('owner','island',${file},${bytes},${hash(bytes)},1,1)`;
  }
  const maps = Object.fromEntries(poses.map((pos,i) => ["plan"+i,{
    id:"plan"+i,format:"lre-map-v1",scope:"floor"+i,cellMeters:1.5,z:pos.z,
    layout:["#.+","iZ."],legend:{"#":"wall",".":"floor","+":{door:true,place:"room"+i},i:{item:"box"},Z:{zone:"landing"}},
    links:[{from:"floor"+i,to:"floor"+(i+1),traversal:"closed",visual:"tinted",acoustic:{attenuationDb:9}}],
  }]));
  const world = {maps,accounts:{bank:9991,external:-700},packs:Object.fromEntries(packs.map(p => [p,{edition:1}]))};
  await sql`INSERT INTO old.store_proj_mark VALUES('owner','b1','n','r1',1,2,'a',${JSON.stringify({world})}),
    ('owner','b1','n','r2',0,9,'a','{"reality":{"name":"Dream"}}')`;
  const entities: Record<string,any> = {...holdings,box:{kind:"container",fields:{place:"floor1"}},
    key:{kind:"item",relations:[{type:"in",to:"box",fields:{}}]},car:{kind:"vehicle",fields:{place:"floor1"}}};
  for (const [i,pos] of poses.entries()) {
    entities["floor"+i] = {kind:"place",level:"floor"};
    entities["room"+i] = {kind:"place",level:"room",parent:"floor"+i};
    entities["p"+i] = {kind:"person",fields:{...pos,place:"floor"+i,anchorZone:"landing"}};
  }
  for (const [id,d] of Object.entries(entities)) {
    const ref = (d.kind==="place" ? "place:" : "entity:")+id;
    await sql`INSERT INTO old.store_proj_entity VALUES('owner','b1','n','r1',${ref},${d.kind},${id},${d.fields?.place ?? null},
      ${JSON.stringify({...d,name:id})})`;
  }
  const memory = {text:"Low water",weight:0.95,who:["p1"]};
  const cast = {
    identity:{convictions:["Keep watch","Keep watch"]},
    mind:{wants:["  Sail   west ", "Sail west",...Array.from({length:15},(_,i) => "Watch "+i)]},
    mem1:{part:"memory",rows:[{value:{text:"Before"}},{value:memory}]},
    mem2:{part:"memory",rows:[{value:memory}]},
    memories:[{text:"The promise",oath:true}],knowledge:[{text:"The harbor code",secret:true}],
    relationships:[{target:"p1",trust:0.8,warmth:0.3,summary:"  Old friends "}],
    desk:{"map.md":"Chart"},perceptions:[{content:"Wind"}],
  };
  await sql`INSERT INTO old.store_proj_cast VALUES('owner','b1','n','r1','pilot','Pilot','p0','floor0',${JSON.stringify(cast)})`;
}

test("PG 17 projections, 35 nested cuts, 21 floors, literal swipes, signed money and post-boot minds",async () => {
  await using db = await openV5TestDb();
  await using supervisor = new KernelSupervisor();
  const {sql,connectionUrl} = db;
  await seed(sql);
  const report = await supervisor.dispatch(runOfflineV4Migration,{connectionUrl,sourceSchema:"old"});
  expect(report.errorMessage).toBeNull();
  expect(report.status).toBe("completed");
  expect(report.schemaPointerFlipped).toBeTrue();
  console.info("PG migration peak RSS bytes",report.peakRssBytes);
  expect(report.peakRssBytes).toBeGreaterThan(0);
  expect(report.peakRssBytes).toBeLessThanOrEqual(cap);
  expect(report.tableDigests.find(d => d.table==="pg_v4.migration_put")?.sourceCount).toBe(265);
  expect(report.summary).toMatchObject({worlds:1,branches:35,turns:1,castMinds:1,floorPlans:21,sourceUntouched:true,
    totalCentsSource:3751+9991+23+30000+509+555-700,totalCentsTarget:3751+9991+23+30000+509+555-700,centDrift:0});
  expect(report.tableDigests.length).toBeGreaterThan(15);
  for (const digest of report.tableDigests) {
    expect(digest.sourceCount).toBe(digest.targetCount);
    expect(digest.sourceSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(digest.targetSha256).toBe(digest.sourceSha256);
  }
  expect(await supervisor.runAsync(readMigrationReport,{connectionUrl})).toEqual(report);
  expect(await supervisor.dispatch(runOfflineV4Migration,{connectionUrl,sourceSchema:"old"})).toEqual(report);
  const [branches] = await sql`SELECT max(nlevel(lineage_path)) AS depth,max(jsonb_array_length(ancestry)) AS hops,
    count(*) FILTER (WHERE base_snapshot_id IS NOT NULL)::int AS snapshots FROM rpe_v5.rpe_branch`;
  expect(branches.depth).toBe(35);
  expect(branches.hops).toBeLessThanOrEqual(8);
  expect(branches.snapshots).toBeGreaterThan(0);
  const [active] = await sql`SELECT b.* FROM rpe_v5.rpe_chronicle_beat b JOIN rpe_v5.rpe_chronicle_turn t
    USING(world_id,branch_id,turn_seq) WHERE b.take_id=t.active_take_id AND b.beat_index=0 LIMIT 1`;
  expect(active.prose_literal).toBe(literal);
  expect(active.receipt_ids).toHaveLength(1);
  const [beat] = await sql`SELECT b.prose_literal,b.speaker_spans,r.op_kind FROM rpe_v5.rpe_chronicle_beat b
    JOIN rpe_v5.rpe_kernel_receipt r ON r.receipt_id=b.receipt_ids[1] WHERE b.part_name='event' LIMIT 1`;
  expect(beat).toMatchObject({prose_literal:"The bell.",speaker_spans:[{speakerId:"pilot",start:0,end:8}],op_kind:"v4.story"});
  expect((await sql`SELECT place_id FROM rpe_v5.rpe_kernel_head_ptr WHERE entity_id='key' LIMIT 1`)[0].place_id).toBe("floor1");
  expect(await sql`SELECT 1 FROM rpe_v5.rpe_entity_relation WHERE from_entity_id='key' AND to_entity_id='box' LIMIT 2`).toHaveLength(1);
  expect((await sql`SELECT 1 FROM rpe_v5.rpe_chronicle_take LIMIT 3`)).toHaveLength(2);
  expect((await sql`SELECT 1 FROM old.migration_put LIMIT 266`)).toHaveLength(265);
  expect((await sql`SELECT 1 FROM rpe_v5.rpe_reality WHERE reality_id='r2' LIMIT 1`)).toHaveLength(1);
  const leaf = {...key,branchId:"b35",realityId:"r1"};
  const people = await resolveEntitiesAsOf(sql,{...leaf,kind:"person",limit:30});
  expect(people).toHaveLength(21);
  for (const person of people) {
    const i = Number(person.entityId.slice(1));
    expect(person.physicalParent).toEqual({mode:"at_place",pose:{
      realityId:"r1",placeId:"floor"+i,posM:poses[i],anchorZone:"landing"}});
  }
  const plan = await getPlaceFloorPlan(sql,{...leaf,placeId:"floor20"});
  expect(plan).toMatchObject({scaleMeters:1.5,fixtures:[{item:"box"}],rooms:[{id:"room20"}]});
  expect(plan?.walls).toHaveLength(1);
  expect(plan?.anchorZones.find(z => z.name==="landing")?.posM).toEqual({x:1.5,y:1.5,z:70});
  const [portal] = await sql`SELECT permeability FROM rpe_v5.rpe_portal WHERE to_place_id='floor1' LIMIT 1`;
  expect(portal.permeability).toMatchObject({traversal:{state:"closed"},visual:{state:"tinted"},acoustic:{attenuationDb:9}});
  const rows = await sql`SELECT * FROM rpe_v5.rpe_blueprint_component WHERE blueprint_id='economy' LIMIT 50`;
  for (const [id,d] of Object.entries(holdings)) {
    expect(rows.find(r => r.entity_id===id)).toMatchObject({semver:"1.0.0",component_id:d.kind,data_jsonb:d});
  }
  expect((await sql`SELECT blueprint_id FROM rpe_v5.rpe_blueprint_mount LIMIT 50`).map(r => r.blueprint_id).sort())
    .toEqual([...packs,"economy"].sort());
  const actor = {...key,actorId:"pilot",callerSeatId:"pilot"};
  expect(await listTier1Slots(sql,actor)).toHaveLength(12);
  const memories = await memoryTimeline(sql,actor);
  expect(memories.items.map(m => m.retention).sort()).toEqual(["oath","scar","scar","secret"]);
  for (const m of memories.items) {
    expect(m.provenance.syntheticOrigin).toBe("migrated_v4");
    expect(kernelValidators.cognitiveProvenance.check(m.provenance)).toBeTrue();
  }
  expect((await sql`SELECT encoding_state FROM rpe_v5.rpe_cast_sensory_inbox LIMIT 1`)[0].encoding_state).toBe("consolidated");
  expect((await sql`SELECT content_md FROM rpe_v5.rpe_cast_private_desk WHERE doc_path='map.md' LIMIT 1`)[0].content_md).toBe("Chart");
  const consolidated = await supervisor.dispatch(crystallizeLegacyMinds,{...key,connectionUrl,expectedHeadSeq:1});
  expect(consolidated).toMatchObject({processedActors:1,upgradedTier1Slots:11,consolidatedMemories:1});
  expect(consolidated.receipts).toHaveLength(1);
  expect((await listTier1Slots(sql,actor))[0].text).toBe("Sail west");
  expect((await memoryTimeline(sql,actor)).items).toHaveLength(3);
  const [self] = await sql`SELECT payload_jsonb FROM rpe_v5.rpe_cast_tier3_self LIMIT 1`;
  expect(self.payload_jsonb).toMatchObject({voiceFingerprint:"Short, bright sentences.",coreConvictions:["Keep watch"],
    standingGraph:{p1:{trust:0.8,summary:"Old friends"}}});
  expect((await supervisor.dispatch(crystallizeLegacyMinds,{...key,connectionUrl})).processedActors).toBe(0);
},60_000);

test("SQLite is immutable, streams large reads, and converts composite keys without writing WAL sidecars",async () => {
  await using db = await openV5TestDb();
  await using supervisor = new KernelSupervisor();
  const root = await mkdtemp(join(tmpdir(),"upgrade-"));
  const path = join(root,"original.db");
  try {
    {
      using source = new Database(path,{create:true});
      source.run("PRAGMA journal_mode=WAL");
      source.run("CREATE TABLE world(id text PRIMARY KEY,name text)");
      source.run("INSERT INTO world VALUES(?,?)",["left\0right","T\0ide"]);
      source.run("CREATE TABLE migration_put(what text PRIMARY KEY,print text)");
      source.run("INSERT INTO migration_put VALUES(?,?)",["m\0key","x".repeat(4*1024*1024+32)]);
      source.run("PRAGMA wal_checkpoint(TRUNCATE)");
    }
    // Start with a checkpointed WAL-mode header and no sidecars.
    for (const ext of ["-wal","-shm"]) await rm(path+ext,{force:true});
    const before = hash(await Bun.file(path).bytes()), mtime = (await stat(path)).mtimeMs;
    const result = await supervisor.dispatch(runOfflineV4Migration,{connectionUrl:db.connectionUrl,sourceKind:"sqlite_v4",sqlitePath:path});
    expect(result.errorMessage).toBeNull();
    console.info("SQLite migration peak RSS bytes",result.peakRssBytes);
    expect(result.summary.sqliteSha256).toBe(before);
    expect(result.peakRssBytes).toBeLessThanOrEqual(cap);
    expect((await db.sql`SELECT world_id,title FROM rpe_v5.rpe_world LIMIT 1`)[0]).toEqual({world_id:"left\x1fright",title:"Tide"});
    expect(hash(await Bun.file(path).bytes())).toBe(before);
    expect((await stat(path)).mtimeMs).toBe(mtime);
    expect(await readdir(root)).toEqual(["original.db"]);
  } finally { await rm(root,{recursive:true,force:true}); }
},30_000);

test("a real destination digest mismatch rolls back all v5 writes and keeps the source for retry",async () => {
  await using db = await openV5TestDb();
  await using supervisor = new KernelSupervisor();
  const {sql,connectionUrl} = db;
  await sql`CREATE TABLE public.world (id text PRIMARY KEY,name text)`;
  await sql`INSERT INTO public.world VALUES ('w','Tide')`;
  const report = await supervisor.dispatch(runOfflineV4Migration,{connectionUrl,simulateChecksumMismatch:true});
  expect(report.status).toBe("aborted");
  expect(report.errorMessage).toContain("Checksum mismatch");
  expect(report.schemaPointerFlipped).toBeFalse();
  expect(await supervisor.runAsync(readMigrationReport,{connectionUrl})).toEqual(report);
  expect(await sql`SELECT 1 FROM rpe_v5.rpe_world LIMIT 1`).toHaveLength(0);
  expect(await sql`SELECT 1 FROM rpe_v5.rpe_branch LIMIT 1`).toHaveLength(0);
  expect((await sql`SELECT name FROM public.world WHERE id='w' LIMIT 1`)[0].name).toBe("Tide");
  expect((await supervisor.dispatch(runOfflineV4Migration,{connectionUrl})).status).toBe("completed");
},30_000);

test("combined sources carry an exact-head multipart SQLite snapshot over a PG world revision",async () => {
  await using db = await openV5TestDb();
  await using supervisor = new KernelSupervisor();
  const {sql,connectionUrl} = db;
  await sql`CREATE TABLE public.world (id text PRIMARY KEY,name text,doc_json text)`;
  const base = {entities:{pilot:{kind:"person",fields:{place:"deck",x:2,y:3,z:5}}},places:{deck:{name:"Deck"}}};
  await sql`INSERT INTO public.world VALUES ('island','Island',${JSON.stringify(base)})`;
  const root = await mkdtemp(join(tmpdir(),"head-")), sqlitePath = join(root,"history.db");
  try {
    {
      using db4 = new Database(sqlitePath,{create:true});
      db4.run("CREATE TABLE chat(id text PRIMARY KEY,world text,head text)");
      db4.run("INSERT INTO chat VALUES ('b1','island','last')");
      db4.run("CREATE TABLE snapshot(node text,kind text,state text,PRIMARY KEY(node,kind))");
      db4.run("CREATE TABLE snapshot_part(hash text PRIMARY KEY,body text)");
      const parts: Record<string,string> = {};
      function part(id: string,body: string) {
        const key = Bun.hash(body).toString(36)+"."+body.length;
        parts[id] = key;
        db4.run("INSERT INTO snapshot_part VALUES(?,?)",[key,body]);
      }
      part("s",JSON.stringify({areas:["cast"]}));
      part("w",JSON.stringify({entities:1,packs:["space"],accounts:{wallet:975}}));
      part("p:space",JSON.stringify({where:{pilot:{zone:"bow"}}}));
      part("e0",JSON.stringify({pilot:{name:"Pilot",kind:"person",fields:{place:"deck",x:0,y:-5}}}).slice(1,-1));
      part("a:cast",JSON.stringify({items:{pilot:{m1:{part:"mind",rows:[{value:{kind:"want",text:"Find shelter"}}]}}}}));
      db4.run("INSERT INTO snapshot VALUES ('last','cache',?)",[JSON.stringify({parts})]);
    }
    const report = await supervisor.dispatch(runOfflineV4Migration,{connectionUrl,sourceKind:"combined",sqlitePath});
    expect(report.errorMessage).toBeNull();
    expect(report.summary).toMatchObject({castMinds:1,totalCentsTarget:975,entities:2});
    const [pilot] = await resolveEntitiesAsOf(sql,{...key,entityId:"pilot"});
    expect(pilot.physicalParent).toMatchObject({pose:{posM:{x:0,y:-5,z:5},anchorZone:"bow"}});
  } finally { await rm(root,{recursive:true,force:true}); }
},30_000);

test("a projected source count mismatch aborts before the pointer can change",async () => {
  await using db = await openV5TestDb();
  await using supervisor = new KernelSupervisor();
  const {sql,connectionUrl} = db;
  await sql`CREATE TABLE chat(id text PRIMARY KEY,head text)`;
  await sql`INSERT INTO chat VALUES ('a','head')`;
  await sql`CREATE TABLE store_proj_mark(chat text,node text,reality text,entity_count bigint,PRIMARY KEY(chat,node,reality))`;
  await sql`INSERT INTO store_proj_mark VALUES ('a','head','r1',1)`;
  const result = await supervisor.dispatch(runOfflineV4Migration,{connectionUrl});
  expect(result.status).toBe("aborted");
  expect(result.errorMessage).toContain("Incomplete v4 entity projection");
  expect(result.schemaPointerFlipped).toBeFalse();
  expect(await sql`SELECT 1 FROM rpe_v5.rpe_world LIMIT 1`).toHaveLength(0);
},30_000);

test("world_book activation, links, closed secret twins and Wiki reader visibility",async () => {
  await using db = await openV5TestDb();
  await using supervisor = new KernelSupervisor();
  const {sql,connectionUrl} = db;
  await createWorld(sql,{...key,title:"Island",rphSessionId:"play"});
  const result = await supervisor.dispatch(importLorebooksToWiki,{...key,connectionUrl,expectedHeadSeq:0,
    worldBook:{world_book:{name:"Tides",id:"tides",entries:[
      {id:"port",comment:"Port",content:"See [[pier#East]]. {{outlet::tide}} {{// Secret: Brass seal}}",
        key:'["bay"]',keysecondary:'["ship"]',selectiveLogic:"NOT_ALL",wholeWord:true,caseSensitive:true,
        scanDepthTurns:7,probability:75,sticky:3,cooldown:5},
      {id:"pier",content:"East side. {{// Secret}}Uncharted island{{// End Secret}}"},
    ]}}});
  expect(result).toMatchObject({collections:1,articles:2,headSeq:1});
  const [article] = await sql`SELECT * FROM rpe_v5.rpe_wiki_article WHERE slug='port' LIMIT 1`;
  expect(article.markdown_template).toContain("{{#secret ");
  expect(article.markdown_template).toContain("Brass seal{{/secret}}");
  expect(compileMacro(article.markdown_template).diagnostics.filter(d => d.code.startsWith("ERR_SECRET"))).toEqual([]);
  expect(article.markdown_template).toContain("{{outlet::tide}}");
  expect(article.activation_rule).toMatchObject({primaryKeys:["bay"],secondaryKeys:["ship"],secondaryLogic:"NOT_ALL",
    caseSensitive:true,wholeWord:true,scanDepthTurns:7,probability:0.75,promptSlot:"OUTLET:tide",
    persistence:{kind:"turns",value:3,cooldownTurns:5}});
  expect(await sql`SELECT 1 FROM rpe_v5.rpe_secret_twin_hash LIMIT 3`).toHaveLength(2);
  expect(await sql`SELECT 1 FROM rpe_v5.rpe_wiki_backlink WHERE to_slug='pier' AND section_anchor='East' LIMIT 2`).toHaveLength(1);
  const scope = {...key,realityId:"r1",principal:{...key,authenticated:true as const,principalKind:"seat_player" as const,
    seatId:"sailor",veilPolicy:"open" as const,allowedPostures:["table_player" as const]}};
  const visible = await compileWikiArticle(sql,scope,{slugOrHandle:"port"});
  expect(visible.markdown).toContain("See");
  expect(visible.markdown).not.toContain("Brass seal");
},30_000);
