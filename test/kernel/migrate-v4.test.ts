// CORE §§5,9.2,13.1 and API ch. 11 #10. Exercise the worker boundary, the
// committed CoW and Wiki readers, and a byte-for-byte read-only SQLite source.
import { afterAll, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdir, mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { closeV5TestPgCluster, createTestServerDatabaseUrl, openV5TestDb } from "../helpers/pg-v5";
import { ensurePostgresConnection, OPENAI_COMPATIBLE_PROVIDER } from "rp-harness";
import { testPgBin } from "../../scripts/test/postgres";
import { resolveConnectionModel } from "../../src/api/acp";
import { migrateV4SystemState } from "../../src/api/server/v4-state";
import { ensureSystemOpsSchema } from "../../src/api/system";
import { createProviders } from "../../src/api/server/providers";
import { changeKeys, keys } from "../../src/api/cli/local";
import { createRpeV5Server } from "../../src/api";
import { KernelSupervisor } from "../../src/supervisor";
import { createWorld, resolveEntitiesAsOf } from "../../src/kernel/cow";
import { getPlaceFloorPlan } from "../../src/kernel/spatial";
import { kernelValidators } from "../../src/kernel/types";
import { compileMacro } from "../../src/macros/parser/cache";
import { compileWikiArticle, upsertWikiArticle } from "../../src/wiki/compiler";
import { hybridSearch, indexSearchChunk } from "../../src/wiki/search";
import { listTier1Slots, memoryTimeline } from "../../src/minds/tiers";
import { readChronicleWindow } from "../../src/pipeline/situations";
import { runPhaseA0Barrier } from "../../src/pipeline/phase-a";
import { runOfflineV4Migration, readMigrationReport, importLorebooksToWiki, crystallizeLegacyMinds } from "../../src/kernel/migrate";
import { LumiverseReader, SourceUnavailable } from "../../src/kernel/migrate/lumiverse-reader";
import { ALL_FIRST_PARTY_BLUEPRINTS } from "../../src/blueprints";

afterAll(closeV5TestPgCluster);
type Sql = Awaited<ReturnType<typeof openV5TestDb>>["sql"];
const key = {worldId:"island",branchId:"island:b1"};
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
    id:"plan"+i,format:"lre-map-v1",scope:"floor"+i,cellMeters:i===19 ? 2.8 : 1.5,z:pos.z,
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

test("4.1.1 checks the running cluster before swap, then carries the installation forward once",async () => {
  const dataDir = await mkdtemp(join(tmpdir(),"cross-")), databaseUrl = await createTestServerDatabaseUrl();
  const path = (name:string)=>join(dataDir,name);
  const put = (name:string,text:string)=>Bun.write(path(name),text,{createPath:true});
  const gateway = "https://gateway.example.test", model = "agy/lantern";
  const web = crypto.randomUUID(), extension = crypto.randomUUID();
  const webHash = hash(Buffer.from(web)), extHash = hash(Buffer.from(extension));
  const signin = {type:"oauth",access:crypto.randomUUID(),refresh:crypto.randomUUID(),expires:Date.now()+60000};
  const parts = {models:{owner:{keys:{north:"ocean",south:"forest"},signins:{"openai-codex":signin},headers:{},places:{}}}};
  const start = ()=>createRpeV5Server({dataDir,databaseUrl});
  try {
    const pg = await ensurePostgresConnection({dataDir,databaseUrl,databaseName:"rpe",pgBinDir:testPgBin()});
    try {
      const {sql} = pg;
      // A shared runner supplies a disposable clone of the initialized template.
      if (databaseUrl) await sql`drop schema rpe_v5 cascade`;
      await sql`create table public.world(id text primary key,name text,doc_json text)`;
      await sql`insert into public.world values ('island','Island','{}')`;
      await sql`create table public.page_token(hash text primary key,kind text,made bigint,expires bigint)`;
      await sql`insert into public.page_token values (${webHash},'web',17,null),(${extHash},'extension',18,${Date.now()+60000}),
        (${"a".repeat(64)},'web',19,20),('bad','extension',21,null),(${"d".repeat(64)},'page',22,null)`;
      const into = path("check");
      await mkdir(into);
      const check = async ()=>{
        const cli = await Bun.file("dist/rpe.js").exists() ? "dist/rpe.js" : "src/api/server/main.ts";
        const proc = Bun.spawn([process.execPath,cli,"check","--data",dataDir,"--into",into,"--within","119"],{
          env:{...process.env,RPE_DATABASE_URL:databaseUrl,RPH_DATABASE_URL:databaseUrl,DATABASE_URL:databaseUrl},
          stdout:"pipe",stderr:"pipe"});
        const [code,out,err] = await Promise.all([proc.exited,new Response(proc.stdout).text(),new Response(proc.stderr).text()]);
        expect(code,out+err).toBe(0);
        expect(out).toContain("Awaiting 4.1.1 -> rpe_v5 boot migration");
        expect((await sql`select to_regnamespace('rpe_v5') as target`)[0].target).toBeNull();
      };
      await check();
      if (!databaseUrl) { await rm(path("pg/connection.json")); await check(); }
    } finally { await pg.close(); }
    for (const name of ["swapped.json","transition.json","previous-good/rpe.js"]) await put("app/"+name,"{}");
    await writeFile(path("secrets.json"),JSON.stringify({v:1,parts}),{mode:0o600});
    await put("files/RPE-global.yml",Bun.YAML.stringify({models:{owner:{default:"north",connections:[
      {id:"north",provider:"openai-compatible",api:"openai-responses",baseUrl:gateway+"/v1",model:"lantern"},
      {id:"south",name:"Southern sky",provider:"anthropic-compatible",baseUrl:gateway,model,effort:"medium",
        limits:{[model]:{contextWindow:{tokens:1048576},maxTokens:8192,pictures:{takes:true},cost:{input:1,output:4}},
          "agy/extra":{contextWindow:1024,supportsImages:false}}},
      {id:"west",provider:"openai-codex",auth:"signin",model:"codex"},
    ]}}}));
    await put("files/.agents/author/config.yml","connection: Southern sky\nsampling: {temperature: 0.7}\nlimits: {tokens: 8192}");
    await put("files/.profiles/claude/profile.yml","name: Night");
    await put("files/.profiles/claude/assistant/config.yml","connection: south\neffort: low");
    for (const name of ["ALL-AGENTS.md",".rules/tide.md",".agents/author/notes.md","chats/old.md","defaults/old.md"])
      await put("files/"+name,literal);
    const reserve = Bun.serve({hostname:"127.0.0.1",port:0,fetch:()=>new Response(null,{status:404})});
    const port = reserve.port!;
    try {
      expect(port).not.toBe(7891);
      await put("config.json",JSON.stringify({address:" 127.0.0.1 ",port}));
      await expect(start()).rejects.toThrow(/port|listen|EADDRINUSE/i);
      for (const name of ["swapped.json","transition.json","previous-good/rpe.js"])
        expect(await Bun.file(path("app/"+name)).text()).toBe("{}");
      expect(await Bun.file(path("pg/schema-state.json")).exists()).toBeFalse();
    } finally { await reserve.stop(true); }
    await using app = await start();
    expect(app.port).toBe(port);
    expect(app.host).toBe("127.0.0.1");
    expect(await readdir(path("app"))).toEqual([]);
    if (!databaseUrl) {
      expect(await Bun.file(path("pg/schema-state.json")).json()).toEqual({schemaVersion:51,build:"4.1.1.4.00"});
      expect((await stat(path("pg/schema-state.json"))).mode & 0o777).toBe(0o600);
    }
    const {sql,connectionUrl} = app.pg;
    const rows = await sql`select id,profile from rpe_v5.rpe_connection order by id limit 4`;
    expect(rows.map(r=>r.profile)).toMatchObject([
      {provider:OPENAI_COMPATIBLE_PROVIDER,kind:"openai_compatible",api:"openai-responses",baseUrl:gateway+"/v1"},
      {provider:"anthropic",kind:"api_key",api:"anthropic-messages",baseUrl:gateway,prices:{[model]:{input:1,output:4}}},
      {provider:"openai-codex",kind:"oauth"}]);
    const agents = await sql`select role,config from rpe_v5.rpe_seat_model_override where role in ('author','keeper') order by role`;
    expect(agents.map(a=>a.config)).toEqual([{connectionId:"south",modelId:model,effort:"medium",sampling:{temperature:0.7},limits:{tokens:8192}},
      {connectionId:"north",modelId:"lantern",effort:"high"}]);
    expect((await sql`select value from rpe_v5.rpe_system_setting where scope='global' and key='profile:claude'`)[0]?.value)
      .toMatchObject({name:"Night",bindings:{assistant:{connectionId:"south",modelId:model,effort:"low"}}});
    const files = await sql`select rel_path as path,content from rpe_v5.rpe_guidance_artifact where layer='global' limit 10`;
    expect(files.map(f=>f.path).sort()).toEqual([".agents/author/notes.md",".rules/tide.md","ALL-AGENTS.md","RPE-global.yml"]);
    expect(files.find(f=>f.path==="ALL-AGENTS.md")?.content).toBe(literal);
    expect((await keys(dataDir)).map(k=>k.sha256).sort()).toEqual([webHash,extHash].sort());
    const api = app.url+"/api/v1", headers = {authorization:"Bearer "+web,"content-type":"application/json"};
    const list = await fetch(api+"/connections/south/models?live=false&limit=200",{headers});
    expect((await list.json()).models.map((m:{id:string})=>m.id)).toContain("agy/extra");
    const resolved = await resolveConnectionModel({sql,connectionUrl,supervisor:app.supervisor,w:"island",b:"island:main",
      owner:{dataDir,daemon:app.daemon,kernel:app.supervisor,providers:await createProviders()},signal:new AbortController().signal,
      viewer:{authenticated:true,principalKind:"owner",veilPolicy:"open",allowedPostures:["system"]},params:{}},"south",model);
    expect(resolved).toMatchObject({modelId:model,api:"anthropic-messages",baseUrl:gateway,
      contextWindow:1048576,maxTokens:8192,supportsImages:true});
    const pair = await fetch(api+"/hud/pair",{method:"POST",headers:{"content-type":"application/json"},
      body:JSON.stringify({registrationSecret:extension})});
    expect(await pair.json()).toMatchObject({worldId:"island",branchId:"main",principalKind:"hud_companion"});
    expect((await fetch(api+"/connections/north",{method:"PATCH",headers,body:JSON.stringify({apiKey:"updated"})})).ok).toBeTrue();
    expect(await Bun.file(path("secrets.json")).json()).toMatchObject({v:1,parts,connections:{
      north:{credential:{type:"api_key",key:"updated"}},south:{credential:{type:"api_key",key:"forest"}},west:{credential:signin}}});
    expect((await stat(path("secrets.json"))).mode & 0o777).toBe(0o600);
    await app.close();
    await changeKeys(dataDir,"revoke",webHash.slice(0,16));
    await put("files/RPE-global.yml","models: [");
    await using reopened = await start();
    expect(reopened.port).toBe(port);
    expect((await keys(dataDir)).map(k=>k.sha256)).toEqual([extHash]);
    expect((await reopened.pg.sql`select count(*)::int as n from public.page_token`)[0].n).toBe(5);
  } finally { await rm(dataDir,{recursive:true,force:true}); }
},30000);

test("boot refuses a bad PG asset, then migrates once and serves the verified original and upgrade report",async () => {
  await using db = await openV5TestDb();
  const {sql,connectionUrl} = db;
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=","base64");
  const digest = hash(png);
  await sql`CREATE TABLE public.world(id text PRIMARY KEY,name text,doc_json text)`;
  await sql`INSERT INTO public.world VALUES ('island','Island','{"accounts":{"purse":875}}')`;
  await sql`CREATE TABLE public.world_file("user" text,world text,file text,bytes bytea,sha256 text,PRIMARY KEY("user",world,file))`;
  await sql`INSERT INTO public.world_file VALUES ('owner','island','map.bin',${png},${"0".repeat(64)})`;
  const dataDir = await mkdtemp(join(tmpdir(),"upgrade-")), ownerKey = crypto.randomUUID();
  const start = () => createRpeV5Server({dataDir,databaseUrl:connectionUrl,ownerKey,port:0});
  try {
    await expect(start()).rejects.toThrow(/4\.1\.1 migration.*SHA-256 mismatch/);
    expect(await sql`SELECT 1 FROM rpe_v5.rpe_world LIMIT 1`).toHaveLength(0);
    expect(await sql`SELECT 1 FROM rpe_v5.rpe_media_asset LIMIT 1`).toHaveLength(0);
    expect(await readdir(join(dataDir,"media"))).toEqual([]);
    expect((await sql`SELECT bytes FROM public.world_file LIMIT 1`)[0].bytes).toEqual(png);
    await sql`UPDATE public.world_file SET sha256=${digest}`;
    const headers = {authorization:"Bearer "+ownerKey};
    await using app = await start();
    const report = await fetch(app.url+"/api/v1/upgrade/report",{headers});
    expect(report.status).toBe(200);
    expect(await report.json()).toMatchObject({sourceKind:"pg_v4",status:"completed",schemaPointerFlipped:true,
      centDrift:0,totalCentsSource:875,totalCentsTarget:875,sourceUntouched:true});
    const [asset] = await sql`SELECT media_sha256,mime_type,byte_size::int,width,height,storage_rel_path
      FROM rpe_v5.rpe_media_asset LIMIT 1`;
    expect(asset).toEqual({media_sha256:digest,mime_type:"image/png",byte_size:png.length,width:1,height:1,
      storage_rel_path:"media/"+digest});
    const url = "/api/v1/worlds/island/branches/main/media/"+digest;
    expect((await fetch(app.url+url,{headers:{...headers,"x-rpe-veil":"down"}})).status).toBe(404);
    const bytes = await fetch(app.url+url,{headers});
    expect(bytes.status).toBe(200);
    expect(Buffer.from(await bytes.bytes())).toEqual(png);
    await app.close();
    await using reopened = await start();
    expect(reopened.supervisor.resources()["worker-terminal"]?.completed ?? 0).toBe(0);
    expect(await sql`SELECT 1 FROM rpe_v5.rpe_migration_report WHERE schema_pointer_flipped LIMIT 2`).toHaveLength(1);
  } finally { await rm(dataDir,{recursive:true,force:true}); }
},30_000);

test("PG world parts read TOAST only for the selected window and advance past an oversized revision",async () => {
  await using db = await openV5TestDb({maxConnections:1});
  await using supervisor = new KernelSupervisor();
  const {sql,connectionUrl} = db;
  const asset = Buffer.alloc(1024*1024+7,0x89);
  asset.set([0,255,1,2],asset.length-4);
  const digest = hash(asset);
  await sql`CREATE TABLE public.world_part("user" text,world text,file text,bytes bytea,sha256 text,PRIMARY KEY("user",world,file))`;
  await sql`WITH parts AS MATERIALIZED (
      SELECT 'rev/'||lpad(i::text,2,'0')||'.json' AS file,convert_to(jsonb_build_object('name','Island '||i,
        'body',repeat('x',CASE WHEN i=20 THEN 5*1024*1024 ELSE 800000 END))::text,'UTF8') AS bytes
      FROM generate_series(1,40) i
      UNION ALL SELECT 'index.json',convert_to('{"head":"20"}','UTF8')
      UNION ALL SELECT 'shore.bin',${asset}::bytea
    ) INSERT INTO public.world_part SELECT 'owner','island',file,bytes,encode(sha256(bytes),'hex') FROM parts`;
  // Flush the seed connection's own TOAST index probes before measuring the worker.
  const scans = async () => (await sql`SELECT pg_stat_get_numscans(i.indexrelid)::int AS n
    FROM pg_class c JOIN pg_index i ON i.indrelid=c.reltoastrelid WHERE c.oid='public.world_part'::regclass LIMIT 1`)[0].n;
  await sql`SELECT pg_stat_force_next_flush()`;
  const before = await scans();
  const dataDir = await mkdtemp(join(tmpdir(),"parts-"));
  try {
    const start = performance.now();
    const report = await supervisor.dispatch(runOfflineV4Migration,{connectionUrl,sourceKind:"pg_v4",dataDir});
    const elapsed = performance.now()-start;
    expect(report).toMatchObject({status:"completed",schemaPointerFlipped:true,errorMessage:null});
    // Pin the original reader's digest, including the exact JSONB representation and key order.
    const expected = "6f23f4b834230c420e974ea55d167addb40cc6ffbe7a18b0c4c11c12489b2388";
    expect(report.tableDigests.find(d => d.table==="pg_v4.world_part")).toMatchObject({
      sourceCount:42,targetCount:42,sourceSha256:expected,targetSha256:expected});
    expect((await sql`SELECT title FROM rpe_v5.rpe_world LIMIT 1`)[0].title).toBe("Island 20");
    expect(hash(await Bun.file(join(dataDir,"media",digest)).bytes())).toBe(digest);
    // Each large JSON body is fetched for conversion and SHA-256, plus two binary chunks.
    const reads = await scans()-before;
    console.info("PG world parts migration ms",Math.round(elapsed),"TOAST scans",reads);
    expect(reads).toBeGreaterThan(0);
    expect(reads).toBeLessThanOrEqual(3*40+4);
    expect(elapsed).toBeLessThan(10_000);
  } finally { await rm(dataDir,{recursive:true,force:true}); }
},30_000);

test("combined boot preserves SQLite binary parts, bracketed prose and a turn-wide UUID on the selected swipe",async () => {
  await using db = await openV5TestDb();
  const {sql,connectionUrl} = db;
  await sql`CREATE TABLE public.chat(id text PRIMARY KEY,world text)`;
  await sql`INSERT INTO public.chat VALUES ('b1','island')`;
  const dataDir = await mkdtemp(join(tmpdir(),"upgrade-")), path = join(dataDir,"rpe.db");
  const bytes = Buffer.alloc(4*1024*1024+7,0x89);
  bytes.set([0,255,1,2],bytes.length-4);
  const digest = hash(bytes), shared = crypto.randomUUID(), explicit = crypto.randomUUID();
  try {
    {
      using source = new Database(path,{create:true});
      source.run("CREATE TABLE chat(id text PRIMARY KEY,world text)");
      source.run("INSERT INTO chat VALUES ('b1','island')");
      source.run("CREATE TABLE world_part(world text,file text,bytes blob,sha256 text,PRIMARY KEY(world,file))");
      source.run("INSERT INTO world_part VALUES ('island','chart.bin',?,?)",[bytes,digest]);
      source.run("CREATE TABLE turn(id text PRIMARY KEY,chat text,depth int)");
      source.run("INSERT INTO turn VALUES ('story','b1',0)");
      source.run("CREATE TABLE swipe(id text PRIMARY KEY,turn text,active int,text text)");
      source.run("INSERT INTO swipe VALUES ('a','story',0,'Earlier'),('b','story',1,'Selected')");
      source.run("CREATE TABLE turn_change(id text PRIMARY KEY,turn text,take_id text,receipt_id text,value text,context text,path text)");
      source.run("INSERT INTO turn_change VALUES ('one','story',NULL,?,'[note] Watch the gate','{later','[entry]'),"+
        "('two','story','a',?,'{attic}',NULL,NULL)",[shared,explicit]);
    }
    const before = hash(await Bun.file(path).bytes());
    await sql`CREATE TABLE public.rpe_pg_migration_import(source_kind text,source_path text,source_sha256 text,
      status text,counts text,imported_at bigint,PRIMARY KEY(source_kind,source_path))`;
    await sql`INSERT INTO public.rpe_pg_migration_import VALUES ('rpe.db',${path},${before},'imported','{"chat":1}',1)`;
    const ownerKey = crypto.randomUUID(), headers = {authorization:"Bearer "+ownerKey};
    await using app = await createRpeV5Server({dataDir,databaseUrl:connectionUrl,port:0,ownerKey});
    const report = await app.supervisor.runAsync(readMigrationReport,{connectionUrl});
    expect(report).toMatchObject({sourceKind:"combined",status:"completed",schemaPointerFlipped:true,
      summary:{sqliteSha256:before,branches:1}});
    expect(report!.peakRssBytes).toBeLessThanOrEqual(cap);
    const [asset] = await sql`SELECT media_sha256,byte_size::int,mime_type,storage_rel_path FROM rpe_v5.rpe_media_asset LIMIT 1`;
    expect(asset).toMatchObject({media_sha256:digest,byte_size:bytes.length,mime_type:"application/octet-stream"});
    expect(hash(await Bun.file(join(dataDir,asset.storage_rel_path)).bytes())).toBe(digest);
    const base = app.url+"/api/v1/worlds/island/branches";
    const branchPage = await (await fetch(base,{headers})).json() as {items:{branchId:string}[]};
    const branches = branchPage.items;
    expect(branches.map(b => b.branchId)).toEqual(["b1"]);
    const url = base+"/"+branches[0].branchId;
    expect((await fetch(url+"/realities",{headers})).status).toBe(200);
    const attachment = await fetch(url+"/media/"+digest,{headers});
    expect(attachment.status).toBe(200);
    expect(hash(await attachment.bytes())).toBe(digest);
    const changes = await sql`SELECT k.take_id,k.receipt_id,k.after_slice,b.receipt_ids,t.active_take_id
      FROM rpe_v5.rpe_kernel_receipt k JOIN rpe_v5.rpe_chronicle_beat b
        ON b.world_id=k.world_id AND b.branch_id=k.branch_id AND b.turn_seq=k.literary_turn_seq AND b.take_id=k.take_id
      JOIN rpe_v5.rpe_chronicle_turn t ON t.world_id=b.world_id AND t.branch_id=b.branch_id AND t.turn_seq=b.turn_seq
      WHERE k.op_kind='v4.change' ORDER BY k.take_id LIMIT 3`;
    expect(changes).toHaveLength(2);
    expect(changes[0]).toMatchObject({take_id:"a",receipt_id:explicit,receipt_ids:[explicit],after_slice:{value:"{attic}"}});
    expect(changes[1]).toMatchObject({take_id:"b",active_take_id:"b",receipt_id:shared,receipt_ids:[shared],
      after_slice:{value:"[note] Watch the gate",context:"{later",path:"[entry]"}});
  } finally { await rm(dataDir,{recursive:true,force:true}); }
},30_000);

test("4.1.1 story summaries survive as receipts without crowding the latest Chronicle turn",async () => {
  await using db = await openV5TestDb();
  await using supervisor = new KernelSupervisor();
  const {sql,connectionUrl} = db;
  await seed(sql);
  await sql`INSERT INTO old.store_proj_story
    SELECT 'owner','b1','n','r1','summary-'||i,'beat',NULL,'open',i+1,i+1,NULL,
      jsonb_build_object('part','beat','fields',jsonb_build_object('text',repeat('The tide rose. ',60),
        'who',jsonb_build_array('pilot'),'message','msg-'||i))::text FROM generate_series(1,300) i`;
  await sql`INSERT INTO old.store_proj_story VALUES
    ('owner','b1','n','r1','empty','beat',NULL,'open',302,302,NULL,'{"fields":{"prose":""}}'),
    ('owner','b1','n','r1','number','beat',NULL,'open',303,303,NULL,'{"fields":{"prose":42}}')`;
  const report = await supervisor.dispatch(runOfflineV4Migration,{connectionUrl,sourceSchema:"old"});
  expect(report.errorMessage).toBeNull();
  const [summaries] = await sql`SELECT count(DISTINCT s.item_id)::int AS kept FROM old.store_proj_story s
    JOIN rpe_v5.rpe_kernel_receipt r ON r.after_slice->'story' @> s.doc_json::jsonb
    WHERE s.item_id LIKE 'summary-%' AND r.op_kind='v4.story' AND r.branch_id=${key.branchId}`;
  expect(summaries.kept).toBe(300);
  const page = await readChronicleWindow(sql,key);
  expect(page.items.map(t => t.beats.map(b => b.proseLiteral))).toEqual([[literal,"The bell."]]);
  const beats = await sql`SELECT part_name FROM rpe_v5.rpe_chronicle_beat WHERE branch_id=${key.branchId}
    AND turn_seq=1 ORDER BY take_id,beat_index LIMIT 4`;
  expect(beats.map(b => b.part_name)).toEqual(["reply","reply","event"]);
  const dataDir = await mkdtemp(join(tmpdir(),"upgrade-")), ownerKey = crypto.randomUUID();
  try {
    await using app = await createRpeV5Server({dataDir,databaseUrl:connectionUrl,ownerKey,port:0});
    const response = await fetch(app.url+"/api/v1/worlds/island/branches/b1/chronicle?limit=32",
      {headers:{authorization:"Bearer "+ownerKey}});
    expect(response.status).toBe(200);
    expect((await response.json()).items[0].beats).toEqual(page.items[0].beats);
  } finally { await rm(dataDir,{recursive:true,force:true}); }
},30_000);

test("large migrated chapters page alone in both directions and stop at two MiB",async () => {
  await using db = await openV5TestDb();
  await using supervisor = new KernelSupervisor();
  const {sql,connectionUrl} = db;
  await sql`CREATE TABLE public.chat(id text PRIMARY KEY,world text)`;
  await sql`INSERT INTO public.chat VALUES ('b1','island')`;
  await sql`CREATE TABLE public.turn(id text PRIMARY KEY,chat text,depth int,text text)`;
  await sql`INSERT INTO public.turn VALUES ('first','b1',0,repeat('é',65000)),('second','b1',1,repeat('é',65000)),
    ('chapter','b1',2,repeat('é',1048000)),('oversize','b1',3,repeat('é',1048576))`;
  expect((await supervisor.dispatch(runOfflineV4Migration,{connectionUrl})).errorMessage).toBeNull();
  const first = await readChronicleWindow(sql,{...key,afterTurnSeq:0});
  expect(first.items.map(t => t.turnSeq)).toEqual([1]);
  expect(first.nextCursor).toBe("1");
  for (const seek of [{beforeTurnSeq:4},{afterTurnSeq:2}]) {
    const page = await readChronicleWindow(sql,{...key,...seek});
    expect(page.items.map(t => t.turnSeq)).toEqual([3]);
    expect(page.items[0].beats[0].proseLiteral.length).toBe(1048000);
    expect(page.nextCursor).toBe("3");
  }
  await expect(readChronicleWindow(sql,key)).rejects.toMatchObject({code:"page_too_large",status:413});
},30_000);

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
    economyAccounts:3,totalCentsSource:9991+23-700,totalCentsTarget:9991+23-700,centDrift:0});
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
  expect(await sql`SELECT 1 FROM rpe_v5.rpe_relation_rev WHERE from_entity_id='key' AND to_entity_id='box' LIMIT 2`).toHaveLength(1);
  expect((await sql`SELECT 1 FROM rpe_v5.rpe_chronicle_take LIMIT 3`)).toHaveLength(2);
  expect((await sql`SELECT 1 FROM old.migration_put LIMIT 266`)).toHaveLength(265);
  expect((await sql`SELECT 1 FROM rpe_v5.rpe_reality WHERE reality_id='r2' LIMIT 1`)).toHaveLength(1);
  const leaf = {...key,branchId:"island:b35",realityId:"r1"};
  const people = await resolveEntitiesAsOf(sql,{...leaf,kind:"person",limit:30});
  const floorPeople = people.filter(p => /^p\d+$/.test(p.entityId));
  expect(floorPeople).toHaveLength(21);
  for (const person of floorPeople) {
    const i = Number(person.entityId.slice(1));
    expect(person.physicalParent).toEqual({mode:"at_place",pose:{
      realityId:"r1",placeId:"floor"+i,posM:poses[i],anchorZone:"landing"}});
  }
  const plan = await getPlaceFloorPlan(sql,{...leaf,placeId:"floor20"});
  expect(plan).toMatchObject({scaleMeters:1.5,fixtures:[{item:"box"}],rooms:[{id:"room20"}]});
  expect(plan?.walls).toHaveLength(1);
  expect(plan?.anchorZones.find(z => z.name==="landing")?.posM).toEqual({x:1.5,y:1.5,z:70});
  const snapped = await getPlaceFloorPlan(sql,{...leaf,placeId:"floor19"});
  expect(snapped).toMatchObject({scaleMeters:3,walls:[{from:{x:0,y:0},to:{x:3,y:0}}],
    rooms:[{posM:{x:6,y:0}}],fixtures:[{posM:{x:0,y:3}}]});
  expect(snapped?.anchorZones.find(z => z.name==="landing")?.posM).toEqual({x:3,y:3,z:66.5});
  const [portal] = await sql`SELECT traversal_jsonb,visual_jsonb,attenuation_db FROM rpe_v5.rpe_portal WHERE to_place_id='floor1' LIMIT 1`;
  expect(portal).toMatchObject({traversal_jsonb:{state:"closed"},visual_jsonb:{state:"tinted"}});
  expect(Number(portal.attenuation_db)).toBeGreaterThanOrEqual(9);
  const rows = await sql`SELECT * FROM rpe_v5.rpe_blueprint_record_rev WHERE blueprint_id IN ('economy','economy-core','economy-modern-banking','collectives-governance') LIMIT 50`;
  expect(rows.length).toBeGreaterThanOrEqual(Object.keys(holdings).length - 2);
  const mounted = (await sql`SELECT DISTINCT blueprint_id FROM rpe_v5.rpe_blueprint_mount LIMIT 50`).map(r => r.blueprint_id);
  expect(mounted.some(b => b === "economy-core" || b === "economy")).toBe(true);
  // Wave 4B: store_proj_cast character_id='pilot' with person_id='p0' unifies onto canonical person 'p0'
  expect(await sql`SELECT 1 FROM rpe_v5.rpe_cast_seat_config WHERE actor_id='pilot' LIMIT 1`).toHaveLength(0);
  const actor = {...key,actorId:"p0",callerSeatId:"p0"};
  expect(await listTier1Slots(sql,actor)).toHaveLength(12);
  const memories = await memoryTimeline(sql,actor);
  expect(memories.items.map(m => m.retention).sort()).toEqual(["oath","scar","scar","secret"]);
  for (const m of memories.items) {
    expect(m.provenance.syntheticOrigin).toBe("ingested_testimony");
    expect(kernelValidators.cognitiveProvenance.check(m.provenance)).toBeTrue();
  }
  expect((await sql`SELECT encoding_state FROM rpe_v5.rpe_cast_sensory_inbox LIMIT 1`)[0].encoding_state).toBe("consolidated");
  expect((await sql`SELECT content_md FROM rpe_v5.rpe_cast_private_desk WHERE doc_path='map.md' LIMIT 1`)[0].content_md).toBe("Chart");
  const consolidated = await supervisor.dispatch(crystallizeLegacyMinds,{...key,connectionUrl,expectedHeadSeq:1});
  expect(consolidated).toMatchObject({processedActors:1,upgradedTier1Slots:11,consolidatedMemories:1});
  expect(consolidated.receipts).toHaveLength(1);
  expect((await listTier1Slots(sql,actor))[0].text).toBe("Sail west");
  expect((await memoryTimeline(sql,actor)).items).toHaveLength(3);
  const [self] = await sql`SELECT geological_self FROM rpe_v5.rpe_cast_seat_config WHERE actor_id='p0' ORDER BY state_seq DESC LIMIT 1`;
  expect(self.geological_self).toMatchObject({voiceFingerprint:"Short, bright sentences.",coreConvictions:["Keep watch"]});
  expect((await supervisor.dispatch(crystallizeLegacyMinds,{...key,connectionUrl})).processedActors).toBe(0);
  // Leave the scene. Only the migrated witness or an actor placed there can search it.
  await sql`UPDATE rpe_v5.rpe_branch SET active_reality_id='r2' WHERE branch_id=${key.branchId}`;
  await indexSearchChunk(sql,{...key,realityId:"r1",stateSeq:1,worldClockMs:0,layer:2,sourceKind:"beat",
    sourceId:"event",bodyText:"The bell.",membraneAcl:{visibility:"public"}});
  for (const seatId of ["character:p0","ensemble:p0","understudy:p0","character:other"]) {
    const hits = await hybridSearch(sql,{...key,realityId:"r1",principal:{...key,authenticated:true,
      principalKind:"seat_player",seatId,veilPolicy:"down",allowedPostures:["table_player"]}},{query:"bell"});
    expect(hits.items).toHaveLength(seatId==="character:other" ? 0 : 1);
  }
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

test("v4 due counts require slot and next rows even when elapsed rows remain",async () => {
  await using db = await openV5TestDb();
  await using supervisor = new KernelSupervisor();
  const {sql,connectionUrl} = db;
  await sql`CREATE TABLE chat(id text PRIMARY KEY,head text)`;
  await sql`INSERT INTO chat VALUES ('a','head')`;
  await sql`CREATE TABLE store_proj_mark(chat text,node text,reality text,due_count bigint,PRIMARY KEY(chat,node,reality))`;
  await sql`INSERT INTO store_proj_mark VALUES ('a','head','r1',2)`;
  await sql`CREATE TABLE store_proj_due(chat text,node text,reality text,due_id text,phase text,
    PRIMARY KEY(chat,node,reality,due_id))`;
  await sql`INSERT INTO store_proj_due VALUES
    ('a','head','r1','slot0','slot'),('a','head','r1','next0','next'),
    ('a','head','r1','elapsed0','elapsed'),('a','head','r1','elapsed1','elapsed')`;
  for (const phase of ["slot","next"]) {
    await sql`DELETE FROM store_proj_due WHERE phase=${phase}`;
    const result = await supervisor.dispatch(runOfflineV4Migration,{connectionUrl});
    expect(result).toMatchObject({status:"aborted",schemaPointerFlipped:false,errorMessage:"Incomplete v4 due projection"});
    await sql`INSERT INTO store_proj_due VALUES ('a','head','r1',${phase+"0"},${phase})`;
  }
  const report = await supervisor.dispatch(runOfflineV4Migration,{connectionUrl});
  expect(report).toMatchObject({status:"completed",schemaPointerFlipped:true,errorMessage:null});
  expect(report.tableDigests.find(d => d.table==="pg_v4.store_proj_due")).toMatchObject({sourceCount:4,targetCount:4});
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
  expect(article.legacy_trigger_facet).toMatchObject({primaryKeys:["bay"],secondaryKeys:["ship"],selectiveLogic:"NOT_ALL",
    probability:0.75,stickyTurns:3,cooldownTurns:5});
  expect(await sql`SELECT 1 FROM rpe_v5.rpe_secret_twin_hash LIMIT 3`).toHaveLength(2);
  expect(await sql`SELECT 1 FROM rpe_v5.rpe_wiki_backlink WHERE to_slug='pier' AND section_anchor='East' LIMIT 2`).toHaveLength(1);
  // Q2=A fail-closed Tier 2: unclassified migrated World Book entries are behind_curtain until triaged,
  // so seat_player cannot read them directly (404), while owner open sees them and after Tier-1 promotion
  // seat_player sees prose with {{#secret}} stripped.
  const scope = {...key,realityId:"r1",principal:{...key,authenticated:true as const,principalKind:"seat_player" as const,
    seatId:"sailor",veilPolicy:"down" as const,allowedPostures:["table_player" as const]}};
  await expect(compileWikiArticle(sql,scope,{slugOrHandle:"port"})).rejects.toMatchObject({status:404});
  const ownerScope = {...key,realityId:"r1",principal:{...key,authenticated:true as const,principalKind:"owner" as const,
    veilPolicy:"open" as const,allowedPostures:["workshop" as const]}};
  await upsertWikiArticle(sql,ownerScope,{slug:"port",title:article.title,markdownTemplate:article.markdown_template,
    epistemicTier:"objective_truth",needsPublicReview:false,membraneAcl:{visibility:"public"},
    nativeActivation:{...article.native_activation,audienceLayers:["company","gm","narrator","public_cast"]}});
  const visible = await compileWikiArticle(sql,scope,{slugOrHandle:"port"});
  expect(visible.markdown).toContain("See");
  expect(visible.markdown).not.toContain("Brass seal");
},30_000);

test("Lumiverse prose, speakers, player actions and all swipes survive cutover and a single boot repair",async () => {
  await using db = await openV5TestDb();
  await using supervisor = new KernelSupervisor();
  const {sql,connectionUrl} = db;
  const dataDir = await mkdtemp(join(tmpdir(),"prose-")), path = join(dataDir,"lumiverse.db");
  const ownerKey = crypto.randomUUID();
  const start = () => createRpeV5Server({dataDir,databaseUrl:connectionUrl,ownerKey,port:0});
  const intent = "Wants: backstage note", player = "I wave.\n\nI wait.";
  try {
    await sql.unsafe(`CREATE TABLE public.world(id text PRIMARY KEY,name text,doc_json text);
      INSERT INTO public.world VALUES ('island','Island','{"pov":"sailor","entities":{"sailor":{"kind":"person","name":"Tess",
        "fields":{"speakerColor":"#369","place":"deck"}}}}');
      CREATE TABLE public.chat(id text PRIMARY KEY,world text,created bigint,path text);
      INSERT INTO public.chat VALUES ('b1','island',100,'[{"turn":"first"}]'),('b2','island',101,'[]');
      CREATE TABLE public.turn(id text PRIMARY KEY,chat text,depth int,kind text,message text,
        swipe_date bigint,text text,intent text,created bigint);
      INSERT INTO public.turn VALUES ('first','b1',0,'reply','msg',1700000002000,NULL,'Wants: backstage note',200),
        ('alt','b1',1,'reply','later',NULL,NULL,'Private',300),('dated','b1',1,'reply','later',1700000004,NULL,NULL,350);
      CREATE TABLE public.store_proj_mark(chat text PRIMARY KEY,node text,reality text,scene int,span text);
      INSERT INTO public.store_proj_mark VALUES ('b1','~','r1',1,'{"turn":"dated","place":"place:pier"}');
      CREATE TABLE public.change(id text PRIMARY KEY,turn text,value text);
      INSERT INTO public.change VALUES ('spot','first','{}')`).simple();
    await writeFile(join(dataDir,"config.json"),JSON.stringify({lumiverse:{database:"lumiverse.db"}}));
    {
      using source = new Database(path,{create:true});
      source.exec(`CREATE TABLE chats(id text PRIMARY KEY,name text,updated_at integer);
        INSERT INTO chats VALUES ('b1','  Night watch  ',1700000010),('b2','Dawn',1699999999000);
        CREATE TABLE messages(id text PRIMARY KEY,chat_id text,index_in_chat integer,is_user integer,
          content text,swipes text,swipe_id integer,send_date integer,swipe_dates text,UNIQUE(chat_id,index_in_chat));
        INSERT INTO messages VALUES
          ('open','b1',0,0,'Start','["Start","The bell rings."]',1,1700000000,NULL),
          ('first-user','b1',1,1,'Old','["Old","I wave."]',1,1700000001,NULL),
          ('next-user','b1',2,1,'I wait.','[broken',0,1700000001,NULL),
          ('msg','b1',3,0,'One',json_array('One <font color="#369>🌊</font> away.',
            '<think>hidden</think><font color=#369>Two</font>','Three<thinking'),
            0,1700000001,'[1700000001,1700000002,1700000003]'),
          ('later','b1',4,0,'Last',json_array('Before<script','Other <<font>font> <font color=#369>🌊</font> here.','Last<font color="#123'),
            2,1700000004,'[1700000004000,1700000005,1700000006]'),
          ('solo','b2',0,0,'The sun rises.','[]',0,1699999999,NULL)`);
    }
    async function verify(label = "Night watch") {
      const branches = await sql`SELECT label,updated_at::text,head_seq::int FROM rpe_v5.rpe_branch ORDER BY updated_at DESC`;
      expect([...branches]).toEqual([{label,updated_at:"1700000010000",head_seq:2},
        {label:"Dawn",updated_at:"1699999999000",head_seq:1}]);
      expect((await sql`SELECT DISTINCT label FROM rpe_v5.rpe_reality WHERE reality_id='r1'`).map(r=>r.label)).toEqual(["Main timeline"]);
      expect((await sql`SELECT prose_template FROM rpe_v5.rpe_world_opening LIMIT 1`)[0].prose_template).toBe("The bell rings.");
      const turns = await sql`SELECT active_take_id,player_input_raw FROM rpe_v5.rpe_chronicle_turn
        WHERE branch_id='island:b1' ORDER BY turn_seq`;
      expect([...turns]).toEqual([{active_take_id:"first",player_input_raw:player},{active_take_id:"alt",player_input_raw:null}]);
      const takes = await sql`SELECT take_id,provenance,prose_literal,speaker_spans,place_id FROM rpe_v5.rpe_chronicle_take
        JOIN rpe_v5.rpe_chronicle_beat USING(world_id,branch_id,turn_seq,take_id)
        WHERE part_name='reply' ORDER BY turn_seq,provenance->'swipeIndex'`;
      expect(takes.map(t=>t.prose_literal)).toEqual(["One 🌊 away.","Two","Three","Before","Other ‹font> 🌊 here.","Last"]);
      const sailor = {speakerEntityId:"sailor",speakerColor:"#369"};
      expect(takes[0].speaker_spans).toEqual([{...sailor,start:4,end:6}]);
      expect(takes[4].speaker_spans).toEqual([{...sailor,start:13,end:15}]);
      for (const beat of await sql`SELECT prose_literal FROM rpe_v5.rpe_chronicle_beat`)
        expect(beat.prose_literal).not.toMatch(/<\s*(?:\/\s*)?(?:font|thinking|internal|analysis|script)\b/i);
      expect(takes[1]).toMatchObject({take_id:"first",provenance:{authorIntent:intent,swipeIndex:1}});
      expect(takes[0].provenance).toMatchObject({source:"lumiverse_swipe",message:"msg",swipeIndex:0});
      expect(takes[3]).toMatchObject({take_id:"dated",place_id:"pier"});
      const beats = await sql`SELECT beat_index,part_name,place_id,prose_literal,speaker_spans,receipt_ids
        FROM rpe_v5.rpe_chronicle_beat WHERE take_id='first' ORDER BY beat_index`;
      expect(beats.map(b=>[b.beat_index,b.part_name,b.place_id,b.prose_literal])).toEqual([
        [0,"opening","deck","The bell rings."],[1,"player-action","deck",player],[2,"reply","deck","Two"]]);
      expect(beats[2].speaker_spans).toEqual([{start:0,end:3,speakerEntityId:"sailor",speakerColor:"#369"}]);
      expect(beats[2].receipt_ids).toHaveLength(1);
      expect((await sql`SELECT beat_index FROM rpe_v5.rpe_kernel_receipt WHERE op_kind='v4.change'`)[0].beat_index).toBe(2);
      const solo = await sql`SELECT part_name,prose_literal FROM rpe_v5.rpe_chronicle_beat WHERE branch_id='island:b2'`;
      expect([...solo]).toEqual([{part_name:"opening",prose_literal:"The sun rises."}]);
    }
    const digest = async (suffix="") => hash(await Bun.file(path+suffix).bytes());
    const before = await digest();
    const report = await supervisor.dispatch(runOfflineV4Migration,{connectionUrl,dataDir});
    expect(report.status).toBe("completed");
    expect(report.errorMessage).toBeNull();
    expect(report.peakRssBytes).toBeLessThan(cap);
    await verify();
    expect(await digest()).toBe(before);
    expect((await readdir(dataDir)).filter(n=>n.startsWith("lumiverse.db-"))).toEqual([]);

    // Reproduce the pre-prose cutover, including intent in the player field,
    // a previously provisioned timestamp and a completed system import.
    await ensureSystemOpsSchema(sql);
    await sql`INSERT INTO rpe_v5.rpe_system_setting VALUES ('global','','','migration.v4.system','true'::jsonb)`;
    await sql.unsafe(`DELETE FROM rpe_v5.rpe_chronicle_beat WHERE part_name<>'reply'
        OR take_id NOT IN ('first','alt','dated');
      DELETE FROM rpe_v5.rpe_chronicle_take WHERE provenance ? 'source';
      DELETE FROM rpe_v5.rpe_chronicle_turn WHERE branch_id='island:b2';
      UPDATE rpe_v5.rpe_chronicle_turn SET player_input_raw=CASE WHEN turn_seq=1 THEN 'Wants: backstage note' ELSE 'Private' END;
      UPDATE rpe_v5.rpe_chronicle_take SET provenance=provenance-'authorIntent'-'v4Selected'-'swipeIndex';
      UPDATE rpe_v5.rpe_chronicle_beat SET prose_literal='',beat_index=0,speaker_spans='[]',place_id=NULL;
      UPDATE rpe_v5.rpe_kernel_receipt SET beat_index=0 WHERE op_kind='v4.change';
      UPDATE rpe_v5.rpe_reality SET label='r1';
      UPDATE rpe_v5.rpe_world_opening SET prose_template='';
      UPDATE rpe_v5.rpe_branch SET label=split_part(branch_id,':',2),updated_at=1900000000000,
        head_seq=CASE WHEN branch_id='island:b2' THEN 0 ELSE 2 END`).simple();
    using live = new Database(path);
    live.exec("PRAGMA journal_mode=WAL; UPDATE chats SET name='Watch at dusk' WHERE id='b1'");
    // POSIX readers register their snapshot in the shared-memory WAL index.
    const fingerprints = () => Promise.all(["","-wal"].map(digest));
    const sourceHashes = await fingerprints();
    await using app = await start();
    await verify("Watch at dusk");
    expect(await fingerprints()).toEqual(sourceHashes);
    await app.close();
    await using again = await start();
    expect(again.supervisor.resources()["worker-terminal"]?.completed ?? 0).toBe(0);
    await verify("Watch at dusk");
    expect(await fingerprints()).toEqual(sourceHashes);
  } finally { await rm(dataDir,{recursive:true,force:true}); }
},30_000);

test("SQLite constructors across src use filesystem paths on Linux",async () => {
  const root = join(import.meta.dir,"../../src"), hits: string[] = [];
  for await (const file of new Bun.Glob("**/*.{ts,tsx,js,jsx,mts,mjs,cts,cjs}").scan({cwd:root,dot:true})) {
    if (/\bnew\s+Database\s*\([^)]*(?:pathToFileURL|file:)/.test(await Bun.file(join(root,file)).text())) hits.push(file);
  }
  expect(hits).toEqual([]);
});

test("Lumiverse pins the snapshot before the first chat lookup and rejects a rollback journal",async () => {
  const root = await mkdtemp(join(tmpdir(),"wal-snapshot-")), path = join(root,"story #1.db");
  try {
    using live = new Database(path,{create:true});
    live.exec(`PRAGMA journal_mode=WAL;
      CREATE TABLE chats(id TEXT PRIMARY KEY,name TEXT,updated_at INTEGER);
      INSERT INTO chats VALUES ('dock','Dusk',1);
      CREATE TABLE messages(id,chat_id,index_in_chat,is_user,content,swipes,swipe_id,send_date,swipe_dates);
      INSERT INTO messages VALUES ('open','dock',0,0,'Good evening.',NULL,0,1,NULL)`);
    {
      using reader = await LumiverseReader.open(path);
      live.exec("UPDATE chats SET name='Dawn'; UPDATE messages SET content='Good morning.'");
      expect(reader!.chat("dock")?.name).toBe("Dusk");
      expect([...reader!.messages("dock")].map(m=>m.text)).toEqual(["Good evening."]);
      await reader!.verify();
      await writeFile(path+"-journal","outstanding");
      await expect(reader!.verify()).rejects.toBeInstanceOf(SourceUnavailable);
      await rm(path+"-journal");
    }
    expect(live.query("PRAGMA wal_checkpoint(TRUNCATE)").get()).toMatchObject({busy:0});
    using fresh = await LumiverseReader.open(path);
    expect(fresh!.chat("dock")?.name).toBe("Dawn");
  } finally { await rm(root,{recursive:true,force:true}); }
});

test("combined migration reads uncheckpointed turns while live Lumiverse keeps committing",async () => {
  await using db = await openV5TestDb();
  await using supervisor = new KernelSupervisor();
  const {sql,connectionUrl} = db, root = await mkdtemp(join(tmpdir(),"live-wal-"));
  const sqlitePath = join(root,"rpe.db"), lumiverseSqlitePath = join(root,"lumiverse.db");
  const fingerprints = () => Promise.all(["","-wal"].map(async s => hash(await Bun.file(sqlitePath+s).bytes())));
  try {
    await sql.unsafe(`CREATE TABLE public.world(id text PRIMARY KEY,name text);
      INSERT INTO public.world VALUES ('island','Island');
      CREATE TABLE public.chat(id text PRIMARY KEY,world text);
      INSERT INTO public.chat VALUES ('b1','island');
      CREATE TABLE public.turn(id text PRIMARY KEY,chat text,depth int,kind text,message text,intent text);
      INSERT INTO public.turn VALUES ('first','b1',0,'reply','msg1','Private intent one')`).simple();
    using legacy = new Database(sqlitePath,{create:true});
    legacy.exec(`PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;
      CREATE TABLE turn(id text PRIMARY KEY,chat text,depth int,kind text,message text,intent text);
      PRAGMA wal_checkpoint(TRUNCATE);
      INSERT INTO turn VALUES ('second','b1',1,'reply','msg2','Private intent two')`);
    expect((await stat(sqlitePath+"-wal")).size).toBeGreaterThan(32);
    const before = await fingerprints();
    using live = new Database(lumiverseSqlitePath,{create:true});
    live.exec(`PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;
      CREATE TABLE chats(id TEXT PRIMARY KEY,name TEXT,updated_at INT);
      INSERT INTO chats VALUES ('b1','Lantern Watch',1700000010);
      CREATE TABLE messages(id TEXT PRIMARY KEY,chat_id,index_in_chat,is_user,content,swipes,swipe_id,send_date,swipe_dates);
      INSERT INTO messages VALUES
        ('open','b1',0,0,'The bell rings.',NULL,0,1,NULL),
        ('u1','b1',1,1,'I wave.',NULL,0,2,NULL),
        ('msg1','b1',2,0,'A nod.','["A smile.","A nod."]',1,3,NULL),
        ('u2','b1',3,1,'I wait.',NULL,0,4,NULL),
        ('msg2','b1',4,0,'Dusk.','["Dusk.","Night."]',0,5,NULL)`);
    let writes = 0;
    const timer = setInterval(() => live.run("INSERT INTO chats VALUES (?,'Live',?)",["other-"+(++writes),Date.now()]),2);
    const report = await supervisor.dispatch(runOfflineV4Migration,{connectionUrl,sourceKind:"combined",sqlitePath,
      lumiverseSqlitePath}).finally(() => clearInterval(timer));
    expect(report).toMatchObject({status:"completed",schemaPointerFlipped:true,errorMessage:null,sourceKind:"combined",
      summary:{turns:2,sourceUntouched:true,sqliteSha256:before[0]}});
    expect(await fingerprints()).toEqual(before);
    expect(live.query("SELECT count(*) AS n FROM chats WHERE id LIKE 'other-%'").get()).toEqual({n:writes});
    expect(live.query("SELECT 1 FROM chats WHERE updated_at>? AND updated_at<? LIMIT 1")
      .get(report.startedAt,report.completedAt)).toBeTruthy();
    expect((await sql`SELECT label FROM rpe_v5.rpe_branch`).map(b=>b.label)).toEqual(["Lantern Watch"]);
    const page = await readChronicleWindow(sql,{...key,afterTurnSeq:0});
    expect(page.items.map(t=>t.beats.map(b=>b.proseLiteral))).toEqual([
      ["The bell rings.","I wave.","A nod."],["I wait.","Dusk."]]);
    const beats = await sql`SELECT part_name,prose_literal,player_input_raw FROM rpe_v5.rpe_chronicle_beat
      JOIN rpe_v5.rpe_chronicle_turn USING(world_id,branch_id,turn_seq) ORDER BY turn_seq,prose_literal`;
    expect(beats.filter(b=>b.part_name==="reply").map(b=>b.prose_literal)).toEqual(["A nod.","A smile.","Dusk.","Night."]);
    expect(beats.filter(b=>b.part_name==="player-action").map(b=>b.prose_literal)).toEqual(["I wave.","I wave.","I wait.","I wait."]);
    expect(JSON.stringify(beats)).not.toContain("Private intent");
  } finally { await rm(root,{recursive:true,force:true}); }
},30_000);

test("absent messages retry from SQLite legacy intent and let the selected Lumiverse swipe win",async () => {
  await using db = await openV5TestDb();
  await using supervisor = new KernelSupervisor();
  const {sql,connectionUrl} = db, dataDir = await mkdtemp(join(tmpdir(),"prose-retry-"));
  const sqlitePath = join(dataDir,"rpe.db"), lumiverseSqlitePath = join(dataDir,"lumiverse.db");
  try {
    using lumi = new Database(lumiverseSqlitePath,{create:true});
    lumi.exec("CREATE TABLE chats(id TEXT,name TEXT,updated_at INT); INSERT INTO chats VALUES ('b1','Lighthouse',2)");
    {
      using legacy = new Database(sqlitePath,{create:true});
      legacy.exec(`CREATE TABLE chat(id TEXT PRIMARY KEY,world TEXT); INSERT INTO chat VALUES ('b1','island');
        CREATE TABLE turn(id TEXT PRIMARY KEY,chat TEXT,depth INT,swipe_date INT,message TEXT,intent TEXT,created INT);
        INSERT INTO turn VALUES ('t','b1',0,1,'opening','Private',1700000030000)`);
    }
    const report = await supervisor.dispatch(runOfflineV4Migration,{connectionUrl,sqlitePath,lumiverseSqlitePath});
    expect(report.errorMessage).toBeNull();
    expect((await sql`SELECT player_input_raw FROM rpe_v5.rpe_chronicle_turn`)[0].player_input_raw).toBeNull();
    await sql`UPDATE rpe_v5.rpe_chronicle_take SET provenance=provenance-'authorIntent'`;
    await sql`UPDATE rpe_v5.rpe_chronicle_turn SET player_input_raw='Private'`;
    lumi.exec(`CREATE TABLE messages(id,chat_id,index_in_chat,is_user,content,swipes,swipe_id,send_date,swipe_dates);
      INSERT INTO messages VALUES ('opening','b1',0,0,'Blue','["Red","Blue"]',1,2,'[1,2]')`);
    await ensureSystemOpsSchema(sql);
    await writeFile(join(dataDir,"config.json"),JSON.stringify({lumiverse:{database:lumiverseSqlitePath}}));
    await migrateV4SystemState(sql,dataDir);
    const page = await readChronicleWindow(sql,key);
    expect(page.items[0].beats.map(b=>b.proseLiteral)).toEqual(["Blue"]);
    expect((await sql`SELECT updated_at::text FROM rpe_v5.rpe_branch`)[0].updated_at).toBe("1700000030000");
  } finally { await rm(dataDir,{recursive:true,force:true}); }
},30_000);

test("Wave 4B 1:1 parity: kinds, cast unification, door/route portals, lore bindings, selective_logic, hex_color, due clock, economy Reserve/Active, Veil DOWN & lazy Crystallize",async () => {
  await using db = await openV5TestDb();
  await using supervisor = new KernelSupervisor();
  const {sql,connectionUrl} = db, dataDir = await mkdtemp(join(tmpdir(),"wave4b-")), ownerKey = crypto.randomUUID();
  const sqlitePath = join(dataDir,"rpe.db"), lumiverseSqlitePath = join(dataDir,"lumiverse.db");
  try {
    {
      using legacy = new Database(sqlitePath,{create:true});
      legacy.exec(`
        CREATE TABLE world(id TEXT PRIMARY KEY,name TEXT,doc_json TEXT);
        INSERT INTO world VALUES ('harbor','Harbor','{"id":"harbor","name":"Harbor","routes":[{"from":"place:dock","to":"place:tower","bidirectional":true}],"maps":{"m1":{"id":"m1","format":"lre-map-v1","scope":"dock","cellMeters":2,"layout":["AA+BB"],"legend":{"A":{"place":"dock"},"B":{"place":"loft"},"+":{"door":true}}}}}');
        CREATE TABLE chat(id TEXT PRIMARY KEY,world TEXT,head TEXT,path TEXT,created INT);
        INSERT INTO chat VALUES ('b1','harbor','n1','[{"turn":"t1","message":"m1","node":"n1"}]',1000);
        CREATE TABLE turn(id TEXT PRIMARY KEY,chat TEXT,node TEXT,depth INT,kind TEXT,message TEXT,status TEXT,story_time REAL,created INT,text TEXT);
        INSERT INTO turn VALUES ('t1','b1','n1',0,'reply','m1','settled',10,1000,NULL),('t2','b1','n1',1,'system','m2','settled',11,1001,NULL);
        CREATE TABLE store_proj_entity(chat TEXT,node TEXT,reality TEXT,id TEXT,kind TEXT,name TEXT,place TEXT,doc_json TEXT);
        INSERT INTO store_proj_entity VALUES
          ('b1','n1','r1','entity:dock','place','Dock',NULL,'{"kind":"place","name":"Dock"}'),
          ('b1','n1','r1','entity:loft','place','Loft',NULL,'{"kind":"place","name":"Loft"}'),
          ('b1','n1','r1','entity:tower','place','Tower',NULL,'{"kind":"place","name":"Tower"}'),
          ('b1','n1','r1','entity:north_bay','region','North Bay',NULL,'{"kind":"region","name":"North Bay"}'),
          ('b1','n1','r1','entity:compass','thing','Brass Compass',NULL,'{"kind":"thing","name":"Brass Compass"}'),
          ('b1','n1','r1','entity:guild','faction','Harbor Guild',NULL,'{"kind":"faction","name":"Harbor Guild"}'),
          ('b1','n1','r1','entity:rowan','character','Rowan',NULL,'{"kind":"character","name":"Rowan"}'),
          ('b1','n1','r1','entity:mira','character','Mira',NULL,'{"kind":"character","name":"Mira"}'),
          ('b1','n1','r1','entity:acc1','account','Operating Account',NULL,'{"kind":"account","name":"Operating Account","fields":{"owner":"entity:rowan","balance_cents":5000}}'),
          ('b1','n1','r1','entity:offset1','account','Opening Equity',NULL,'{"kind":"account","name":"Opening Equity","fields":{"kind":"contra","balance_cents":-5000}}'),
          ('b1','n1','r1','entity:flow1','flow','Berth Rent',NULL,'{"kind":"flow","name":"Berth Rent","fields":{"payer":"entity:rowan","amount_cents":500,"status":"active"}}');
        CREATE TABLE store_proj_cast(chat TEXT,node TEXT,reality TEXT,character_id TEXT,name TEXT,person_id TEXT,location TEXT,doc_json TEXT);
        INSERT INTO store_proj_cast VALUES
          ('b1','n1','r1','c-1','Rowan','entity:rowan','place:dock','{"mind":{"wants":["Check the tide","Check the tide"]},"memories":[{"text":"Swore to keep the light","oath":true}]}'),
          ('b1','n1','r1','c-2','Mira','entity:mira','place:loft','{"mind":{"wants":["Mend the sail"]},"memories":[{"text":"Scar from winter storm","scar":true}]}');
        CREATE TABLE store_proj_due(chat TEXT,node TEXT,reality TEXT,due_id TEXT,phase TEXT,doc_json TEXT);
        INSERT INTO store_proj_due VALUES ('b1','n1','r1','due-1','next','{"title":"Tide Bell","at_time":120}');
        CREATE TABLE lore_entry_number(n INT PRIMARY KEY,entry TEXT);
        INSERT INTO lore_entry_number VALUES (7,'wb-entry-7');
        CREATE TABLE lore_binding(chat TEXT,entry TEXT,record TEXT);
        INSERT INTO lore_binding VALUES ('b1','e-7','entity:mira');
      `);
    }
    {
      using lumi = new Database(lumiverseSqlitePath,{create:true});
      lumi.exec(`
        CREATE TABLE chats(id TEXT PRIMARY KEY,name TEXT,user_id TEXT,character_id TEXT,metadata TEXT,updated_at INT);
        INSERT INTO chats VALUES ('b1','Harbor Watch','u1','char1','{"active_persona_id":"p1","chat_world_book_ids":["wb1"]}',2000);
        CREATE TABLE personas(id TEXT PRIMARY KEY,user_id TEXT,name TEXT,description TEXT,is_default INT,is_narrator INT);
        INSERT INTO personas VALUES ('p1','u1','Rowan','Harbor pilot.',1,0);
        CREATE TABLE memory_font_colors(id TEXT PRIMARY KEY,user_id TEXT,character_name TEXT,hex_color TEXT);
        INSERT INTO memory_font_colors VALUES ('mc1','u1','Mira','#336699');
        CREATE TABLE world_books(id TEXT PRIMARY KEY,user_id TEXT,name TEXT);
        INSERT INTO world_books VALUES ('wb1','u1','Harbor Lore');
        CREATE TABLE world_book_entries(id TEXT PRIMARY KEY,world_book_id TEXT,uid TEXT,comment TEXT,content TEXT,keys TEXT,secondary_keys TEXT,selective_logic INT,constant INT,enabled INT);
        INSERT INTO world_book_entries VALUES ('wb-entry-7','wb1','7','Mira Note','Mira knows the reef.','["Mira"]','["reef"]',0,0,1);
        CREATE TABLE messages(id TEXT PRIMARY KEY,chat_id TEXT,index_in_chat INT,is_user INT,content TEXT,swipes TEXT,swipe_id INT,send_date INT,swipe_dates TEXT,extra TEXT);
        INSERT INTO messages VALUES
          ('m0','b1',0,1,'I step onto the dock.','[]',0,1000,NULL,'{}'),
          ('m1','b1',1,0,'The lantern glows over the dock.','["The lantern glows over the dock."]',0,1001,NULL,'{"hidden":true}'),
          ('m2','b1',2,0,'System backstage directive.','["System backstage directive."]',0,1002,NULL,'{"spindle_role":"system"}');
      `);
    }
    await writeFile(join(dataDir,"config.json"),JSON.stringify({lumiverse:{database:lumiverseSqlitePath}}));
    const report = await supervisor.dispatch(runOfflineV4Migration,{connectionUrl,dataDir,sqlitePath,lumiverseSqlitePath});
    expect(report).toMatchObject({status:"completed",schemaPointerFlipped:true,errorMessage:null});
    const branchId = "harbor:b1";
    // 1. Entity kinds + zero bogus economy phenomenon rows + unified persons (0 duplicate c-1/c-2)
    const persons = await sql`SELECT entity_id,place_id FROM rpe_v5.rpe_kernel_head_ptr WHERE branch_id=${branchId} AND kind='person' AND NOT deleted ORDER BY entity_id`;
    expect(persons.map(p=>p.entity_id)).toEqual(["mira","rowan"]);
    expect(persons.find(p=>p.entity_id==="rowan")?.place_id).toBe("dock");
    expect(persons.find(p=>p.entity_id==="mira")?.place_id).toBe("loft");
    expect(await sql`SELECT 1 FROM rpe_v5.rpe_kernel_head_ptr WHERE branch_id=${branchId} AND kind='phenomenon' AND NOT deleted LIMIT 1`).toHaveLength(0);
    expect(await sql`SELECT 1 FROM rpe_v5.rpe_cast_seat_config WHERE branch_id=${branchId} AND actor_id IN ('c-1','c-2') LIMIT 1`).toHaveLength(0);
    // 2. Floor-plan '+' door adjacency + doc.routes -> rpe_portal
    const portals = await sql`SELECT from_place_id,to_place_id FROM rpe_v5.rpe_portal WHERE branch_id=${branchId} AND NOT deleted`;
    expect(portals.some(p => (p.from_place_id==="dock" && p.to_place_id==="loft") || (p.from_place_id==="loft" && p.to_place_id==="dock"))).toBeTrue();
    expect(portals.some(p => p.from_place_id==="dock" && p.to_place_id==="tower")).toBeTrue();
    // 3. lore_entry_number + lore_binding -> boundEntityIds & when_connected_to_scene + selective_logic 0 -> AND_ALL
    const [wbArt] = await sql`SELECT native_activation,legacy_trigger_facet FROM rpe_v5.rpe_wiki_article WHERE branch_id=${branchId} AND title='Mira Note' LIMIT 1`;
    expect(wbArt.legacy_trigger_facet.selectiveLogic).toBe("AND_ALL");
    expect(wbArt.native_activation.boundEntityIds).toContain("mira");
    expect(wbArt.native_activation.presencePolicy).toBe("when_connected_to_scene");
    // 4. memory_font_colors.hex_color -> speaker_color_oklch
    const [miraSeat] = await sql`SELECT speaker_color_oklch,crystallized_at_state_seq FROM rpe_v5.rpe_cast_seat_config WHERE branch_id=${branchId} AND actor_id='mira' LIMIT 1`;
    expect(miraSeat.speaker_color_oklch).toBeTruthy();
    expect(miraSeat.crystallized_at_state_seq).toBeNull();
    // 5. store_proj_due at_time * 60_000 -> due_clock_ms
    const [due] = await sql`SELECT title,due_clock_ms,payload_jsonb FROM rpe_v5.rpe_story_horizon WHERE branch_id=${branchId} AND horizon_id='story-due-due-1' LIMIT 1`;
    expect(due.title).toContain("Tide Bell");
    expect(Number(due.due_clock_ms)).toBe(120 * 60_000);
    expect(due.payload_jsonb.calendarDate).toBe(new Date(120 * 60_000).toISOString());
    // 6. economy-core Reserve contra & title-cased Active statusLabel
    const econ = await sql`SELECT table_id,record_id,data_jsonb FROM rpe_v5.rpe_blueprint_record_rev WHERE branch_id=${branchId} AND blueprint_id='economy-core'`;
    const contra = econ.find(r => r.table_id==="accounts" && r.record_id==="offset1");
    expect(contra?.data_jsonb.positionTags).toEqual(["Reserve"]);
    expect(contra?.data_jsonb.availableMinor).toBe(0);
    const flow = econ.find(r => r.table_id==="recurring_flows" && r.record_id==="flow1");
    expect(flow?.data_jsonb.statusLabel).toBe("Active");
    // 7. Veil DOWN chronicle visibility (normal hidden=true turn visible; spindle_role=system hidden) + HUD current scene
    const downWin = await readChronicleWindow(sql,{worldId:"harbor",branchId,veilOpen:false,viewerSeatId:"rowan"});
    expect(downWin.items.some(t => t.beats.some(b => b.proseLiteral.includes("lantern glows")))).toBeTrue();
    expect(downWin.items.some(t => t.beats.some(b => b.proseLiteral.includes("System backstage")))).toBeFalse();
    await using app = await createRpeV5Server({dataDir,databaseUrl:connectionUrl,ownerKey,port:0});
    const pair = await (await fetch(app.url+"/api/v1/hud/pair",{method:"POST",headers:{authorization:"Bearer "+ownerKey,"content-type":"application/json"},body:JSON.stringify({worldId:"harbor",branchId:"b1"})})).json();
    const hudToken = pair.token ?? pair.hudToken;
    const hudState = await (await fetch(app.url+"/api/v1/hud/state",{headers:{authorization:"Bearer "+hudToken}})).json();
    expect(JSON.stringify(hudState)).toContain("Dock");
    // 8. Lazy $0 scene-entry Crystallize in Phase A.0
    const [br] = await sql`SELECT head_seq FROM rpe_v5.rpe_branch WHERE branch_id=${branchId} LIMIT 1`;
    await runPhaseA0Barrier(sql,{worldId:"harbor",branchId,expectedHeadSeq:Number(br.head_seq),placeIds:["loft"],actorIds:["mira"]});
    const [miraAfter] = await sql`SELECT crystallized_at_state_seq FROM rpe_v5.rpe_cast_seat_config WHERE branch_id=${branchId} AND actor_id='mira' ORDER BY state_seq DESC LIMIT 1`;
    expect(miraAfter.crystallized_at_state_seq).not.toBeNull();
  } finally { await rm(dataDir,{recursive:true,force:true}); }
},30_000);

test("Wave 4C 1:1 economy owners[], holding lots, post-finishCandidate offices projection and title-cased card badges",async () => {
  await using db = await openV5TestDb();
  await using supervisor = new KernelSupervisor();
  const {sql,connectionUrl} = db, dataDir = await mkdtemp(join(tmpdir(),"wave4c-"));
  const sqlitePath = join(dataDir,"rpe.db");
  try {
    {
      using legacy = new Database(sqlitePath,{create:true});
      legacy.exec(`
        CREATE TABLE world(id TEXT PRIMARY KEY,name TEXT,doc_json TEXT);
        INSERT INTO world VALUES ('harbor','Harbor','{"id":"harbor","name":"Harbor"}');
        CREATE TABLE chat(id TEXT PRIMARY KEY,world TEXT,head TEXT,path TEXT,created INT);
        INSERT INTO chat VALUES ('b1','harbor','n1','[{"turn":"t1","message":"m1","node":"n1"}]',1000);
        CREATE TABLE turn(id TEXT PRIMARY KEY,chat TEXT,node TEXT,depth INT,kind TEXT,message TEXT,status TEXT,story_time REAL,created INT,text TEXT);
        INSERT INTO turn VALUES ('t1','b1','n1',0,'reply','m1','settled',10,1000,NULL);
        CREATE TABLE store_proj_entity(chat TEXT,node TEXT,reality TEXT,id TEXT,kind TEXT,name TEXT,place TEXT,doc_json TEXT);
        INSERT INTO store_proj_entity VALUES
          ('b1','n1','r1','entity:dock','place','Dock',NULL,'{"kind":"place","name":"Dock"}'),
          ('b1','n1','r1','entity:rowan','character','Rowan','place:dock','{"kind":"character","name":"Rowan","fields":{"pov":true}}'),
          ('b1','n1','r1','entity:mira','character','Mira','place:dock','{"kind":"character","name":"Mira"}'),
          ('b1','n1','r1','entity:guild','business','Harbor Guild',NULL,'{"kind":"business","name":"Harbor Guild"}'),
          ('b1','n1','r1','entity:acct_chk','account','Joint Checking',NULL,'{"kind":"account","name":"Joint Checking","fields":{"product":"checking","balance_cents":250000,"owners":[{"party":"entity:rowan","role":"owner"},{"party":"entity:mira","role":"authorized_user"}]}}'),
          ('b1','n1','r1','entity:acct_brk','account','Brokerage',NULL,'{"kind":"account","name":"Brokerage","fields":{"product":"brokerage","balance_cents":100000,"owners":[{"party":"entity:rowan","role":"joint"}]}}'),
          ('b1','n1','r1','entity:acct_org','account','Guild Treasury',NULL,'{"kind":"account","name":"Guild Treasury","fields":{"product":"business_checking","balance_cents":500000,"owners":[{"party":"entity:guild","role":"owner"},{"party":"entity:rowan","role":"custodian"}]}}'),
          ('b1','n1','r1','entity:acct_trust','account','Harbor Trust',NULL,'{"kind":"account","name":"Harbor Trust","fields":{"product":"trust","balance_cents":300000,"owners":[{"party":"entity:guild","role":"custodian"},{"party":"entity:rowan","role":"beneficiary"}]}}'),
          ('b1','n1','r1','entity:prop1','property','Pier Warehouse',NULL,'{"kind":"property","name":"Pier Warehouse","fields":{"value":400000,"owners":[{"party":"entity:rowan","role":"owner","share":50}]}}'),
          ('b1','n1','r1','entity:hold1','holding','Harbor Co Shares',NULL,'{"kind":"holding","name":"Harbor Co Shares","fields":{"account":"entity:acct_brk","lots":[{"qty":10,"cost":75000},{"qty":5,"cost":25000}]}}'),
          ('b1','n1','r1','entity:card1','payment_card','Rowan Card',NULL,'{"kind":"payment_card","name":"Rowan Card","fields":{"account":"entity:acct_chk","holder":"entity:rowan","network":"Visa","last4":"4242","status":"active"}}');
        CREATE TABLE store_proj_relation(chat TEXT,node TEXT,reality TEXT,id TEXT,kind TEXT,from_id TEXT,to_id TEXT,doc_json TEXT);
        INSERT INTO store_proj_relation VALUES
          ('b1','n1','r1','rel-1','member_of','entity:rowan','entity:guild','{"role":"Treasurer"}');
      `);
    }
    const report = await supervisor.dispatch(runOfflineV4Migration,{connectionUrl,dataDir,sqlitePath,
      blueprintCatalog:JSON.stringify(ALL_FIRST_PARTY_BLUEPRINTS)});
    expect(report).toMatchObject({status:"completed",schemaPointerFlipped:true,errorMessage:null,summary:{centDrift:0}});
    const branchId = "harbor:b1";
    const ptrs = await sql`SELECT h.blueprint_id,h.table_id,h.record_id,h.owner_entity_id,h.target_entity_id,h.num_a,h.num_b,h.tags,v.data_jsonb
      FROM rpe_v5.rpe_blueprint_head_ptr h JOIN rpe_v5.rpe_blueprint_record_rev v USING(rev_id)
      WHERE h.branch_id=${branchId} AND NOT h.deleted`;
    const by = (bp:string,t:string,id:string) => ptrs.find(r => r.blueprint_id===bp && r.table_id===t && r.record_id===id);
    const chk = by("economy-core","accounts","acct_chk");
    expect(chk?.owner_entity_id).toBe("rowan");
    expect(chk?.data_jsonb.kind).toBe("checking");
    expect(chk?.tags).toContain("interest:rowan");
    expect(chk?.tags).toContain("interest:mira");
    expect(Number(chk?.num_b)).toBe(250000);
    const org = by("economy-core","accounts","acct_org");
    expect(org?.owner_entity_id).toBe("guild");
    expect(org?.target_entity_id).toBe("guild");
    expect(org?.data_jsonb.collectiveEntityId).toBe("guild");
    expect(org?.tags).toContain("interest:rowan");
    const trust = by("economy-core","accounts","acct_trust");
    expect(trust?.data_jsonb.heldInTrustForEntityId).toBe("rowan");
    expect(trust?.tags).toContain("trust_beneficiary:rowan");
    const prop = by("economy-core","holdings","prop1");
    expect(prop?.owner_entity_id).toBe("rowan");
    expect(prop?.data_jsonb.shareBps).toBe(5000);
    expect(prop?.data_jsonb.worthMinor).toBe(200000);
    const hold = by("economy-core","holdings","hold1");
    expect(hold?.owner_entity_id).toBe("rowan");
    expect(hold?.data_jsonb.valuationMinor).toBe(100000);
    expect(hold?.data_jsonb.costBasisMinorUnits).toBe(100000);
    expect(hold?.tags).toContain("interest:rowan");
    const card = by("economy-modern-banking","payment_cards","card1");
    expect(card?.data_jsonb.statusLabel).toBe("Active");
    const offices = ptrs.filter(r => r.blueprint_id==="collectives-governance" && r.table_id==="offices");
    expect(offices.length).toBeGreaterThanOrEqual(1);
    expect(offices[0]?.data_jsonb.holderEntityId).toBe("rowan");
  } finally { await rm(dataDir,{recursive:true,force:true}); }
},30_000);
