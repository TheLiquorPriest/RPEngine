// CORE §§1.3, 13.1, 13.3 and API §§1–3, 7, 10–12. Exercise the shipping bundle on
// native Linux with a local PostgreSQL cluster and two independent SQLite WALs.
import { createPublicKey, generateKeyPairSync, sign, verify as verifySignature } from "node:crypto";
import { crc32, deflateSync } from "node:zlib";
import assert from "node:assert/strict";
import { Database } from "bun:sqlite";
import { mkdir, stat, symlink, readlink, rename, rm } from "node:fs/promises";
import { join, resolve } from "node:path";

const dockerfile = String.raw`FROM postgres:17-bookworm
COPY --from=oven/bun:1.4.5 /usr/local/bin/bun /usr/local/bin/bun
RUN dpkg --compare-versions "$(bun --version)" ge 1.4.5 \
 && apt-get update \
 && apt-get install -y --no-install-recommends postgresql-17-pgvector ca-certificates curl unzip \
 && rm -rf /var/lib/apt/lists/* \
 && useradd -m -U -s /bin/bash rpeverify
`;
const script = "/opt/verify-linux-runtime.ts", dist = "/opt/rpe-dist", bin = "/usr/lib/postgresql/17/bin";
const data = "/tmp/rpe-linux-data", pg = join(data,"pg/data"), entry = join(data,"app/current/rpe.js");
const sqlite = join(data,"rpe.db"), lumi = join(data,"lumiverse.db");
const api = "http://127.0.0.1:17891/api/v1";
// Read a long active lineage through the production Chronicle cursor.
const turns = 597;
const sha = (bytes: string | Uint8Array) => new Bun.CryptoHasher("sha256").update(bytes).digest("hex");

async function host() {
  const dir = resolve(process.argv[2] ?? join(import.meta.dir,"../dist"));
  const file = await stat(join(dir,"rpe.js")).catch(() => undefined);
  assert(file?.isFile() && file.size>0,"Missing or empty rpe.js in "+dir+". Run bun run build first.");
  const docker = Bun.which("docker");
  assert(docker,"Install Docker or OrbStack and put docker on PATH to verify the Linux runtime.");
  const info = Bun.spawnSync([docker,"info","--format","{{.OSType}}/{{.Architecture}}"],{timeout:10000});
  // Formatted docker info can exit zero with both server fields blank.
  const server = info.stdout.toString().trim();
  assert(info.success && /^\S+\/\S+$/.test(server),"Start Docker or OrbStack and check docker info. "+info.stderr.toString());
  const arch = process.arch;
  const platform = arch==="arm64" ? "linux/arm64" : "linux/amd64";
  const daemon = server.replace("aarch64","arm64").replace("x86_64","amd64");
  assert((arch==="x64" || arch==="arm64") && daemon===platform,"Select a native Linux Docker daemon. Got "+daemon+" on "+arch);
  const image = "rpe-linux-verify:pg17-bun-"+sha(dockerfile).slice(0,16);
  const cached = Bun.spawnSync([docker,"image","inspect","--format","{{.Os}}/{{.Architecture}}",image],{timeout:10000});
  if (!cached.success || cached.stdout.toString().trim()!==platform) {
    // Dockerfile on stdin, no checkout context or host scratch directory.
    const build = Bun.spawnSync([docker,"build","--platform",platform,"-t",image,"-"],{
      stdin:Buffer.from(dockerfile),stdout:"inherit",stderr:"inherit",timeout:120000,
    });
    assert(build.success,"Could not build the PostgreSQL 17 + Bun Linux verification image.");
  }
  const mounts:string[]=[];
  for (const name of ["manifest.json","manifest-beta.json","manifest-rc.json"]) {
    const path=resolve(dir,"..",name);
    if (await Bun.file(path).exists()) {
      const {channel}=await Bun.file(join(dir,"rpe.files.json")).json();
      if (name===(["beta","rc"].includes(channel) ? "manifest-"+channel+".json":"manifest.json"))
        mounts.push("-v",path+":/opt/manifest.json:ro");
    }
  }
  const run = Bun.spawnSync([docker,"run","--rm","--init","--network=none","--platform",platform,
    "--user","rpeverify:rpeverify","-v",dir+":"+dist+":ro","-v",import.meta.path+":"+script+":ro",
    ...mounts,"-e","RPE_PG_BIN="+bin,"-e","RPH_PG_BIN="+bin,"-e","DATABASE_URL=","--entrypoint","/bin/sh",image,
    "-ec","umask 0002; exec timeout -k 5s 120s bun "+script+" "+arch],{stdout:"inherit",stderr:"inherit"});
  assert(run.success,"Linux runtime verification failed (docker exit "+run.exitCode+").");
}

function command(...args: string[]) {
  const out = Bun.spawnSync(args,{timeout:20000});
  assert(out.success,args[0]+" failed\n"+out.stderr.toString()+out.stdout.toString());
  return out.stdout.toString().trim();
}

function offline(sql:string) {
  const pgCtl=join(bin,"pg_ctl");
  command(pgCtl,"-D",pg,"-l",join(data,"offline.log"),"-o","-k "+data+" -c listen_addresses=''","-w","start");
  try {
    return command(join(bin,"psql"),"-h",data,"-U","rph","-d","rpe","-XAtq","-v","ON_ERROR_STOP=1","-c",sql);
  } finally { command(pgCtl,"-D",pg,"-w","stop"); }
}
const retired=["rpe_blueprint_component","rpe_cast_tier1_slot","rpe_cast_tier2_memory","rpe_cast_tier3_self",
  "rpe_system_prompt_config","rpe_system_file_pin","rpe_system_agent_config","rpe_system_file","rpe_system_profile"];
function verifySchema() {
  assert.equal(offline(`select count(*) from pg_tables where schemaname='rpe_v5'
    and tablename in ('${retired.join("','")}')`),"0");
}
// Distinct valid PNGs exercise both byte-addressed assets and generated thumbnails.
function pixel(red:number) {
  const u32=(v:number)=>{const b=Buffer.alloc(4);b.writeUInt32BE(v);return b;};
  function chunk(type:string,bytes:Uint8Array) {
    const body=Buffer.concat([Buffer.from(type),bytes]);
    return Buffer.concat([u32(bytes.length),body,u32(crc32(body))]);
  }
  return Buffer.concat([Buffer.from("89504e470d0a1a0a","hex"),chunk("IHDR",Buffer.from("00000001000000010802000000","hex")),
    chunk("IDAT",deflateSync(Buffer.from([0,red,124,214]))),chunk("IEND",Buffer.alloc(0))]).toString("hex");
}

function seedPostgres(digest: string, ownerKey: string) {
  const pgCtl = join(bin,"pg_ctl"), client = ["-h",data,"-U","rph"];
  command(join(bin,"initdb"),"-D",pg,"-U","rph","--auth=trust","--locale=C","--encoding=UTF8");
  command(pgCtl,"-D",pg,"-l",join(data,"seed.log"),"-o","-k "+data+" -c listen_addresses=''","-w","start");
  try {
    command(join(bin,"createdb"),...client,"rpe");
    command(join(bin,"psql"),...client,"-d","rpe","-X","-v","ON_ERROR_STOP=1","-c",`
      CREATE TABLE public.world(id text PRIMARY KEY,name text,doc_json text);
      INSERT INTO public.world VALUES ('island','Island','{"accounts":{"harbor":3751,"purse":0},
        "pov":"lookout","places":{"pier":{"name":"Pier"}},
        "entities":{"lookout":{"name":"Mira","kind":"person","place":"pier"},
          "keeper":{"name":"Ada","kind":"person","place":"pier"},
          "rule":{"kind":"abstract_concept","name":"High water"},
          "group":{"kind":"business","name":"Port office"},"guild":{"kind":"org","name":"Port office"}},
        "maps":{"pier":{"width":4,"height":3,"links":[{"id":"gate","to":"bay","material":"oak","closed":true}]}}}');
      CREATE TABLE public.economy_account(id text primary key,chat text,balance_cents bigint,currency text,minor_units int);
      INSERT INTO public.economy_account SELECT 'reserve-'||i,'dock',i,'EUR',2 FROM generate_series(1,250) i;
      CREATE TABLE public.chat(id text PRIMARY KEY,world text,created bigint,path text);
      INSERT INTO public.chat VALUES ('dock','island',1700000000000,'[{"turn":"first"}]');
      CREATE TABLE public.turn(id text PRIMARY KEY,chat text,depth int,kind text,message text,intent text,created bigint);
      INSERT INTO public.turn VALUES ('first','dock',0,'reply','answer','Private intent',1700000002000);
      INSERT INTO public.turn SELECT 'turn-'||i,'dock',i,'reply','answer-'||i,'Private intent',1700000002000+i*1000
        FROM generate_series(1,${turns-1}) i;
      CREATE TABLE public.lore_index(book_id text,entry_uid text,content text,primary key(book_id,entry_uid));
      INSERT INTO public.lore_index VALUES ('guide','note','{{#secret known="keeper"}}Low tide.{{/secret}}');
      CREATE TABLE public.world_file(world text,file text,bytes bytea,primary key(world,file));
      INSERT INTO public.world_file VALUES ('island','lantern.png',
        decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64'));
      INSERT INTO public.world_file VALUES ${Array.from({length:156},(_,i)=>
        "('island','flag-"+i+".png',decode('"+pixel(i)+"','hex'))").join(",")};
      CREATE TABLE public.entity(id text primary key,chat text,kind text,name text,place text);
      INSERT INTO public.entity SELECT 'guest-'||i,'dock','person','Guest '||i,'pier' FROM generate_series(1,10) i;
      CREATE TABLE public.store_proj_cast(character_id text primary key,chat text,node text,doc_json jsonb);
      INSERT INTO public.store_proj_cast VALUES('keeper','dock','~',
        '{"standingGraph":{"lookout":{"summary":"On watch."}},"memories":[{"text":"Sailed.","turnSeq":1,"occurred_clock_ms":42}],
          "perceptions":[{"text":"A bell."}]}');
      INSERT INTO public.store_proj_cast
        SELECT 'sailor-'||i,'dock','~',jsonb_build_object(
          'memories',(select jsonb_agg(jsonb_build_object('text','Log '||j,'turnSeq',j,'occurred_clock_ms',1000*j))
            from generate_series(1,115+case when i<=39 then 1 else 0 end) j),
          'perceptions',(select jsonb_agg(jsonb_build_object('text','Sound '||j))
            from generate_series(1,107+case when i<=32 then 1 else 0 end) j))
          FROM generate_series(1,53) i;
      CREATE TABLE public.store_proj_story(item_id text primary key,chat text,node text,kind text,doc_json jsonb);
      INSERT INTO public.store_proj_story VALUES('tide','dock','~','retcon','{"text":"The tide has turned."}');
      INSERT INTO public.store_proj_story
        SELECT 'part-'||i,'dock','~',(array['canon','player','premise','record','chapter','arc','beat','track','horizon','thread'])[1+(i%10)],
          jsonb_build_object('text','Passage '||i) FROM generate_series(1,408) i;
      CREATE TABLE public.store_proj_due(id text primary key,chat text,phase text,due_clock_ms bigint);
      INSERT INTO public.store_proj_due SELECT 'task-'||i,'dock','next',1700000000000+i*3600000 FROM generate_series(1,9) i;
      CREATE TABLE public.change(id text PRIMARY KEY,turn text,value text);
      INSERT INTO public.change VALUES ('watch','first','{}');
      CREATE TABLE public.store_proj_mark(chat text PRIMARY KEY,node text,reality text,scene int,span text);
      INSERT INTO public.store_proj_mark VALUES ('dock','~','r1',1,'{"turn":"first","place":"place:pier"}');
      CREATE TABLE public.rpe_pg_migration_import(source_kind text,source_path text,source_sha256 text,
        status text,counts text,imported_at bigint,PRIMARY KEY(source_kind,source_path));
      INSERT INTO public.rpe_pg_migration_import VALUES ('rpe.db','${sqlite}','${digest}','imported','{"chat":1}',1);
      CREATE TABLE public.page_token(hash text PRIMARY KEY,kind text,made bigint,expires bigint);
      INSERT INTO public.page_token VALUES ('${sha(ownerKey)}','web',1700000000000,NULL);`);
  } finally { command(pgCtl,"-D",pg,"-m","fast","-w","stop"); }
}

async function fingerprints() {
  return Promise.all([sqlite,sqlite+"-wal"].map(async path => sha(await Bun.file(path).bytes())));
}

function seedSources(legacy: Database) {
  // The old receipt covers chat. Only the uncheckpointed WAL contains the
  // migration_put row, so the verified input ledger must include it.
  legacy.exec(`PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;
    CREATE TABLE chat(id TEXT PRIMARY KEY,world TEXT);
    INSERT INTO chat VALUES ('dock','island');
    CREATE TABLE migration_put(what TEXT PRIMARY KEY,print TEXT);
    PRAGMA wal_checkpoint(TRUNCATE);
    INSERT INTO migration_put VALUES ('opening','lantern')`);
  using source = new Database(lumi,{create:true});
  source.exec(`PRAGMA journal_mode=WAL;
    CREATE TABLE chats(id TEXT PRIMARY KEY,name TEXT,updated_at INTEGER);
    INSERT INTO chats VALUES ('dock','Lantern Watch',1700000002);
    CREATE TABLE messages(id TEXT PRIMARY KEY,chat_id TEXT,index_in_chat INTEGER,is_user INTEGER,
      content TEXT,swipes TEXT,swipe_id INTEGER,send_date INTEGER,swipe_dates TEXT,UNIQUE(chat_id,index_in_chat));
    INSERT INTO messages VALUES
      ('open','dock',0,0,'The bell rings.',NULL,0,1700000000,NULL),
      ('player','dock',1,1,'I raise the lantern.',NULL,0,1700000001,NULL),
      ('answer','dock',2,0,'A light answers.',json_array('A sail appears.',
        '<intent>hidden</intent><think>hidden</think><font color="#369">A light answers.</font>'),1,1700000002,NULL)`);
  for (let i=1; i<turns; i++) {
    source.run("INSERT INTO messages VALUES (?,'dock',?,0,?,NULL,0,?,NULL)",
      ["answer-"+i,i+2,"The bell sounds "+i+".",1700000002+i]);
  }
  source.exec(`ALTER TABLE chats ADD COLUMN metadata TEXT;
    UPDATE chats SET metadata='{"active_branch_id":"main","wi_state":{"note":{"stickyUntil":12}}}';
    INSERT INTO chats VALUES ('fork','Another watch',1700000003,'{"branched_from":"dock","branch_at_message":"answer"}');
    ALTER TABLE chats ADD COLUMN character_id TEXT;
    UPDATE chats SET character_id='scenario' WHERE id='dock';
    CREATE TABLE characters(id TEXT PRIMARY KEY,name TEXT,description TEXT,first_mes TEXT,post_history_instructions TEXT);
    INSERT INTO characters VALUES('scenario','Narrator','Island watch.','The bell rings.','Use the island calendar.');
    CREATE TABLE personas(id TEXT PRIMARY KEY,name TEXT,description TEXT);
    INSERT INTO personas VALUES('watcher','Mira','Carries a lantern.');
    ALTER TABLE messages ADD COLUMN parent_message_id TEXT;
    ALTER TABLE messages ADD COLUMN branch_id TEXT;
    UPDATE messages SET branch_id='main' WHERE index_in_chat>0;
    UPDATE messages AS m SET parent_message_id=(SELECT p.id FROM messages p WHERE p.index_in_chat=m.index_in_chat-1);
    INSERT INTO messages(id,chat_id,index_in_chat,is_user,content,branch_id,parent_message_id)
      VALUES('dead','dock',999,0,'hidden','abandoned','open'),('other','fork',3,0,'A distant sail.',NULL,NULL);
    CREATE TABLE memory_font_colors(name TEXT PRIMARY KEY,color TEXT);
    INSERT INTO memory_font_colors VALUES('Mira','#ffffdd'),('Ada','#301040');
    WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<63)
      INSERT INTO memory_font_colors SELECT case when i<=53 then 'sailor-'||i else 'Guest '||(i-53) end,printf('#%06x',i*199757) FROM n;
    CREATE TABLE regex_scripts(id TEXT PRIMARY KEY,find_regex TEXT,replace_string TEXT);
    INSERT INTO regex_scripts VALUES('safe','/bell/g','chime'),('unsupported','/a(?=b)/g','c');
    CREATE TABLE presets(id TEXT PRIMARY KEY,name TEXT);
    CREATE TABLE loom_items(id TEXT PRIMARY KEY,name TEXT);
    CREATE TABLE lumia_items(id TEXT PRIMARY KEY,name TEXT);
    WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<15)
      INSERT INTO presets SELECT i,'Preset '||i FROM n;
    WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<77)
      INSERT INTO loom_items SELECT i,'Note '||i FROM n;
    INSERT INTO lumia_items SELECT * FROM presets;
    WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<187)
      INSERT INTO regex_scripts SELECT 'linear-'||i,'/bell'||i||'/g','chime' FROM n;
    WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<18)
      INSERT INTO regex_scripts SELECT 'pcre-'||i,'/a(?=b'||i||')/g','c' FROM n;
    WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<5)
      INSERT INTO regex_scripts SELECT 'tag-'||i,'/<think>.*</think>/g','' FROM n;
    CREATE TABLE world_books(id TEXT PRIMARY KEY,name TEXT);
    INSERT INTO world_books VALUES('guide','Guide');
    CREATE TABLE world_book_entries(id TEXT PRIMARY KEY,book_id TEXT,content TEXT,selective_logic INTEGER);
    INSERT INTO world_book_entries VALUES ('note','guide','{{#secret known="lookout"}}Low tide.{{/secret}}',2),
      ('copy','guide','Low tide.',0);
    WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<40)
      INSERT INTO world_books SELECT 'volume-'||i,'Volume '||i FROM n;
    WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<1526)
      INSERT INTO world_book_entries SELECT 'page-'||i,'volume-'||(1+i%40),hex(randomblob(32)),i%4 FROM n`);
}

async function writer() {
  using live = new Database(lumi,{readwrite:true,create:false});
  live.exec("PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0");
  let done = false, n = 0;
  process.once("SIGTERM",() => { done = true; });
  while (!done) {
    live.run("INSERT INTO chats(id,name,updated_at) VALUES (?,'Live',?)",["new-"+(++n),Date.now()]);
    if (n===1) console.log("ready");
    await Bun.sleep(50);
  }
  console.log(n);
}

function signIn(key: string, proxy?: Record<string,string>) {
  return fetch(api+"/auth/signin",{method:"POST",headers:{...proxy,"content-type":"application/json"},
    body:JSON.stringify({key}),signal:AbortSignal.timeout(5000)});
}

async function owner(key: string, proxy?: Record<string,string>) {
  const response = await signIn(key,proxy);
  assert.equal(response.status,200,"Sign in with the migrated owner key");
  const session = await response.json();
  assert.equal(session.principalKind,"owner");
  const set = response.headers.get("set-cookie");
  if (proxy) assert(set?.includes("; Secure"),"Missing Secure on the HTTPS session cookie");
  const cookie = set?.split(";")[0];
  assert(cookie && session.csrfToken);
  const headers = {...proxy,cookie,"x-rpe-csrf":session.csrfToken,"content-type":"application/json"};
  async function request(path: string, method = "GET", body?: unknown) {
    const reply = await fetch(api+path,{method,body:JSON.stringify(body),signal:AbortSignal.timeout(15000),headers});
    if (reply.status!==200) throw Error(method+" "+path+" HTTP "+reply.status+" "+await reply.text());
    return reply;
  }
  return {
    async guard() {
      const r=await fetch(api+"/runtime/update/rollback",{method:"POST",headers,body:JSON.stringify({targetVersion:"v50"})});
      const body=await r.text();
      assert.equal(r.status,409,body);
      assert.match(body,/schema_rollback_requires_backup/);
    },
    json: async (path:string, method?:string, body?:unknown) => (await request(path,method,body)).json(),
    bytes: async (path:string) => (await request(path)).bytes(),
  };
}
type Owner = Awaited<ReturnType<typeof owner>>;

async function restartConsent(json:Owner["json"]) {
  const path=join(data,"config.json"), original=await Bun.file(path).text();
  const configure=(restartCommand:string[])=>Bun.write(path,JSON.stringify({...JSON.parse(original),update:{restartCommand}}));
  const argv=["/usr/bin/printf","%s","restart requested"];
  try {
    await configure(argv);
    assert.equal((await json("/runtime/update/status")).restartAllowed,false);
    command("bun",entry,"allow","restart-command","--data",data);
    const {grants}=JSON.parse(command("bun",entry,"switches","--data",data));
    const grant=grants.find((g:{capability:string})=>g.capability==="restart-command");
    assert.equal(grant?.configFingerprint,sha(JSON.stringify(argv)));
    assert.equal(grant.fingerprint,grant.configFingerprint);
    assert.equal((await json("/runtime/update/status")).restartAllowed,true);
    // Identical space-joined text with different argument boundaries needs fresh consent.
    await configure(["/usr/bin/printf","%s","restart","requested"]);
    assert.equal((await json("/runtime/update/status")).restartAllowed,false);
  } finally {
    await Bun.write(path,original);
    command("bun",entry,"deny","restart-command","--data",data);
  }
}

async function lineage(json:Owner["json"],base:string) {
  let after=0;
  let first;
  while (after<turns) {
    const page=await json(base+"/chronicle?limit=100&afterTurnSeq="+after);
    assert(page.items.length>0 && page.items.length<=100);
    assert.doesNotMatch(JSON.stringify(page),/Private intent|hidden|<\/?(?:think|intent|font)\b/i);
    for (const item of page.items) {
      assert.equal(item.turnSeq,after+1);
      assert(item.beats.length>0);
      for (const beat of item.beats) assert(beat.proseLiteral.trim().length>0);
      if (after===0) first=item;
      else assert.equal(item.beats[0].proseLiteral,"The bell sounds "+after+".");
      after++;
    }
  }
  assert.equal(after,turns);
  return first;
}
async function history({json}: Owner, digest: string) {
  const schema = await Bun.file(join(data,"pg/schema-state.json")).json();
  assert.equal(schema.schemaVersion,51);
  const report = await json("/upgrade/report");
  assert.equal(report.status,"completed");
  assert.equal(report.backupVerified,true);
  assert.equal(report.schemaVersion,51);
  assert(report.peakRssBytes<=512*1024*1024);
  assert.equal(report.mediaBindings,157);
  assert.equal(report.counts.retcons,1);
  assert.equal(report.castMinds,54);
  assert.equal(report.financialAccounts,252);
  assert.equal(report.unclassifiedBooks.length,41);
  assert.equal(report.counts.inactiveLegacyScripts,19);
  assert.equal(report.counts.importedReferences,107);
  assert.equal(report.unclassifiedBooks[0].collectionId,"guide");
  const archive=join(data,"backups",report.backupId+".rpe-backup");
  const framed=Buffer.from(Bun.gunzipSync(await Bun.file(archive).bytes()));
  let offset=Buffer.byteLength("rpe-backup/1\n");
  const length=()=>{offset+=4;return framed.readUInt32BE(offset-4);};
  const take=(n:number)=>{offset+=n;return framed.subarray(offset-n,offset);};
  const manifest=new Bun.CryptoHasher("sha256");
  for (let size=length();size;size=length()) {
    const name=take(size).toString(),hash=new Bun.CryptoHasher("sha256");
    let bytes=0;
    for (let n=length();n;n=length()) { hash.update(take(n));bytes+=n; }
    const digest=take(32).toString("hex");
    assert.equal(hash.digest("hex"),digest);
    manifest.update(JSON.stringify([name,bytes,digest]));
  }
  assert.equal(manifest.digest("hex"),report.backupSha256);
  assert.equal(take(32).toString("hex"),report.backupSha256);
  assert.equal(offset,framed.length);
  assert.equal(report.errorMessage,null);
  assert.equal(report.sourceKind,"combined");
  assert.equal(report.schemaPointerFlipped,true);
  assert.equal(report.centDrift,0);
  assert.equal(report.totalCentsTarget,3751+250*251/2);
  assert.equal(report.sourceUntouched,true);
  assert.equal(report.sqliteSha256,digest);
  assert(report.tables.some((r: {table:string;verified:boolean;sourceCount:number}) =>
    r.table==="sqlite_v4.migration_put" && r.verified && r.sourceCount===1),"Missing WAL-only row");
  const {items:[world],nextCursor} = await json("/worlds");
  assert.equal(nextCursor,null);
  assert.equal(world.worldId,"island");
  const branches = "/worlds/"+world.worldId+"/branches";
  const {items:[branch]} = await json(branches);
  assert.equal(branch.label,"Lantern Watch");
  const base = branches+"/"+branch.branchId;
  const turn=await lineage(json,base);
  assert.deepEqual(turn.beats.map((b:{proseLiteral:string})=>b.proseLiteral),
    ["The bell rings.","I raise the lantern.","A light answers."]);
  assert.equal(turn.takeCount,2);
  const other = turn.takes.find((t:{takeId:string})=>t.takeId!==turn.activeTakeId);
  assert(other);
  const query = new URLSearchParams({left:turn.activeTakeId,right:other.takeId});
  const compare = await json(base+"/turns/"+turn.turnSeq+"/takes/compare?"+query);
  assert.deepEqual(compare.proseChanges,[{beat_index:2,left:"A light answers.",right:"A sail appears."}]);
  assert.doesNotMatch(JSON.stringify(compare),/Private intent|hidden|<\/?(?:think|intent|font)\b/i);
  return report;
}

async function workers({json,bytes}: Owner) {
  const resources = () => json("/runtime/resources");
  const before = await resources();
  assert(before["worker-terminal"].completed>0,"Migration worker did not run");
  const world = await json("/worlds","POST",{starterId:"modern_slice_of_life"});
  const base = "/worlds/"+world.worldId+"/branches/main";
  const config = await json(base+"/blueprints/economy-core/config","PATCH",{granularity:"detailed"});
  const spend = await json(base+"/blueprints/economy-core/verbs/createAccount/invoke","POST",{
    expectedHeadSeq:config.headSeq,dryRun:false,args:{ownerEntityId:world.povEntityId,accountId:"lunch",label:"Lunch money",
      kind:"cash_wallet",currency:"USD",minorUnits:2,balanceMinor:3751}});
  assert(spend.receiptId && !spend.dryRun && spend.headSeq===config.headSeq+1);
  const media = await json(base+"/media","POST",{targetKind:"entity_portrait",targetId:world.povEntityId,
    mimeType:"image/png",membraneVisibility:{public:true},
    base64:"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="});
  assert.equal(media.width,1);
  assert.equal(media.height,1);
  const thumb = await bytes(base+"/media/"+media.mediaSha256+"?thumbnail=true");
  assert.equal(sha(thumb),media.thumbSha256);
  const turn = await json(base+"/turns/send","POST",{
    expectedHeadSeq:media.headSeq,channels:{speech:"The tide is turning."}});
  assert.equal(turn.headSeq,media.headSeq+1);
  assert.equal(turn.settlement,"settled");
  assert.equal(turn.phaseB1Status,"settled");
  assert.equal(turn.phaseB2Status,"settled");
  const after = await resources();
  assert(after["worker-blueprint"].completed>before["worker-blueprint"].completed);
  assert(after["worker-terminal"].completed>before["worker-terminal"].completed);
  assert(after["worker-actor"].actors.length>0);
  return {blueprint:after["worker-blueprint"].completed,terminal:after["worker-terminal"].completed,
    actors:after["worker-actor"].actors.length};
}

async function ready(proc: Bun.Subprocess, start: number, warm: boolean) {
  const limit = warm ? 3000 : 45000;
  while (performance.now()-start<limit) {
    if (proc.exitCode!==null || proc.signalCode!==null) throw Error("rpe serve exited before readiness");
    const response = await fetch(api+"/status",{signal:AbortSignal.timeout(2000)}).catch((error:NodeJS.ErrnoException)=>{
      if (error.code!=="ECONNREFUSED") throw error;
    });
    if (response) {
      assert.equal(response.status,200);
      const status = await response.json();
      if (status.ready===true) {
        const ms = performance.now()-start;
        assert(ms<limit,"Readiness took "+ms+" ms");
        assert.equal(status.storage.status,"healthy");
        assert.equal(status.storage.mode,"local");
        assert.match(status.storage.pgVersion,/^17\./);
        assert.equal(status.storage.pgvector.enabled,true);
        if (warm) assert.equal(status.activeWorkers,0);
        return {ms:Math.round(ms),postgres:status.storage.pgVersion,vector:status.storage.pgvector.version};
      }
    }
    await Bun.sleep(20);
  }
  throw Error("rpe serve did not become ready within "+limit+" ms");
}

async function serve<T>(key: string, warm: boolean, check: (client: Owner) => Promise<T>) {
  const start = performance.now();
  const proc = Bun.spawn(["bun",entry,"serve","--data",data,"--port","17891"],{stdout:"pipe",stderr:"pipe"});
  const logs = Promise.all([new Response(proc.stdout).text(),new Response(proc.stderr).text()]);
  const pidFile = join(pg,"postmaster.pid");
  let pid: number|undefined;
  try {
    const timing = await ready(proc,start,warm);
    pid = Number((await Bun.file(pidFile).text()).split("\n")[0]);
    assert(Number.isSafeInteger(pid) && pid>1);
    const result = await check(await owner(key));
    assert(proc.exitCode===null && proc.signalCode===null,"rpe serve exited before SIGTERM");
    return {...timing,result};
  } finally {
    if (proc.exitCode===null && proc.signalCode===null) proc.kill("SIGTERM");
    const code = await proc.exited, output = (await logs).join("\n");
    assert.equal(code,0,"rpe serve failed\n"+output);
    assert.doesNotMatch(output,/E2BIG|\[object Object\]|Lumiverse history was unavailable/);
    assert(!await Bun.file(pidFile).exists(),"PostgreSQL did not shut down");
    const postmaster = pid;
    if (postmaster) assert.throws(()=>process.kill(postmaster,0),{code:"ESRCH"},"Postmaster still running");
  }
}

async function coldBoot(key: string, before: string[]) {
  const sourceHash=()=>{
    using source=new Database(lumi,{readonly:true});
    const hash=new Bun.CryptoHasher("sha256");
    for (const row of source.query("SELECT * FROM messages ORDER BY id").iterate()) hash.update(JSON.stringify(row));
    return hash.digest("hex");
  };
  const initial=sourceHash();
  const live = Bun.spawn(["bun",script,"writer"],{stdout:"pipe",stderr:"inherit"});
  const reader = live.stdout.getReader();
  try {
    assert.equal(new TextDecoder().decode((await reader.read()).value).trim(),"ready");
    return await serve(key,false,async client => {
      const report = await history(client,before[0]);
      const counts = await workers(client);
      live.kill("SIGTERM");
      assert.equal(await live.exited,0);
      const writes = Number(new TextDecoder().decode((await reader.read()).value));
      using db = new Database(lumi,{readonly:true});
      const row = db.query<{n:number;during:number},[number,number]>(`SELECT count(*) AS n,
        sum(updated_at>? AND updated_at<?) AS during FROM chats WHERE id LIKE 'new-%'`)
        .get(report.startedAt,report.completedAt);
      assert(row && row.during>0,"No live WAL commit during migration");
      assert.equal(row.n,writes);
      assert.equal(sourceHash(),initial);
      assert.deepEqual(await fingerprints(),before);
      return {turns:report.turns,peakRssBytes:report.peakRssBytes,writes,during:row.during,counts,migrationMs:report.completedAt-report.startedAt};
    });
  } finally {
    if (live.exitCode===null && live.signalCode===null) live.kill("SIGTERM");
    await live.exited;
    reader.releaseLock();
  }
}

async function signedManifest() {
  const statement=await Bun.file(join(dist,"rpe.files.json")).json();
  const {schemaVersion,releaseSeq,version,channel}=statement;
  assert.equal(schemaVersion,51);
  assert(Number.isSafeInteger(releaseSeq) && releaseSeq>0);
  const pem=join(dist,"update-public.pem");
  assert.equal(createPublicKey(await Bun.file(pem).text()).asymmetricKeyType,"ed25519");
  assert.equal(sha(await Bun.file(pem).bytes()),statement.files["update-public.pem"]);
  assert.equal(sha(await Bun.file(join(dist,"workers/re2.wasm")).bytes()),statement.files["workers/re2.wasm"]);
  const supplied=await Bun.file("/opt/manifest.json").exists();
  // A source check runs before release signing. Use a disposable signer only
  // for that case. A supplied signed cut must verify with its own shipped PEM.
  const manifest=supplied ? "/opt/manifest.json":join(data,"manifest.json");
  const key=supplied ? pem:join(data,"update-public.pem");
  if (!supplied) {
    const {privateKey,publicKey}=generateKeyPairSync("ed25519");
    const path="dist/rpe.js";
    const payload=JSON.stringify({channel,version,schemaVersion,releaseSeq,files:[{path,
      size:Bun.file(entry).size,sha256:statement.files["rpe.js"],url:"https://example.invalid/"+path}]});
    await Bun.write(key,publicKey.export({type:"spki",format:"pem"}));
    await Bun.write(manifest,JSON.stringify({payload,signature:sign(null,Buffer.from(payload),privateKey).toString("base64")}));
  }
  const {payload,signature}=await Bun.file(manifest).json();
  assert(verifySignature(null,Buffer.from(payload),await Bun.file(key).text(),Buffer.from(signature,"base64")));
  const parsed=JSON.parse(payload);
  assert.deepEqual([parsed.schemaVersion,parsed.releaseSeq,parsed.version,parsed.channel],[51,releaseSeq,version,channel]);
  const runtime=parsed.files.find((f:{path:string})=>f.path==="dist/rpe.js");
  assert.equal(runtime.size,Bun.file(entry).size);
  assert.equal(runtime.sha256,command("sha256sum",entry).split(" ")[0]);
  return supplied ? "release":"ephemeral";
}
async function previousSchema(key:string,pure:boolean) {
  // Keep the actual native world, receipts, cast, sessions, uploaded media
  // and Blueprint v2 entries from play. Reintroduce the older schema shapes.
  offline(`${pure ? "" : `insert into rpe_v5.rpe_kernel_receipt(receipt_id,world_id,branch_id,reality_id,state_seq,
    world_clock_ms,actor_seat,op_kind,before_slice,after_slice,worded_summary,sovereignty_snapshot,created_at)
    values(gen_random_uuid(),'island','island:dock','r1',${turns+1},0,'owner','blueprint.record','{}',
      '{"blueprints":[{"kind":"component","key":{"blueprint_id":"economy","component_id":"account","entity_id":"harbor"},
        "value":{"data_jsonb":{"balanceCents":3651}}},{"kind":"component","key":{"blueprint_id":"economy",
        "component_id":"account","entity_id":"purse"},"value":{"data_jsonb":{"balanceCents":100}}}]}','Trade','{}',1);`}
    alter table rpe_v5.rpe_world drop column surface_voice;
    alter table rpe_v5.rpe_entity_rev rename column state_seq to turn_seq;
    create table rpe_v5.rpe_system_prompt_config(role text,config jsonb);
    create table rpe_v5.rpe_system_file_pin(path text);
    create table rpe_v5.rpe_blueprint_component(branch_id text,blueprint_id text,entity_id text,component_id text,turn_seq bigint,data_jsonb jsonb);
    create table rpe_v5.rpe_cast_tier3_self(branch_id text,actor_id text,payload_jsonb jsonb,updated_at_turn_seq bigint);
    create table rpe_v5.rpe_cast_tier2_memory(branch_id text,actor_id text,memory_id uuid,turn_seq bigint,world_clock_ms bigint,subjective_text text);
    create table rpe_v5.rpe_cast_tier1_slot(branch_id text,actor_id text,slot_id text,slot_index int,kind text,text_vernacular text,updated_at_turn_seq bigint);
    ${pure ? `insert into rpe_v5.rpe_blueprint_component values('island:dock','economy','vault','account',1,'{"balanceCents":150}');
      insert into rpe_v5.rpe_cast_tier3_self values ('island:dock','warden','{"voiceFingerprint":"Coastal"}',1);
      insert into rpe_v5.rpe_cast_tier2_memory values ('island:dock','warden',gen_random_uuid(),1,55,'Returned.');
      insert into rpe_v5.rpe_cast_tier1_slot values ('island:dock','warden','watch',1,'scene_read','Calm sea.',1);`:""}
    create table rpe_v5.rpe_system_file(scope text,path text,content text,updated_at bigint);
    insert into rpe_v5.rpe_system_file values ('global','notes/harbor.md','Tide chart',42);
    create table rpe_v5.rpe_system_profile(profile_id text,name text,bindings jsonb,updated_at bigint);
    insert into rpe_v5.rpe_system_profile values ('coastal','Coastal','{}',42);
    create table rpe_v5.rpe_system_agent_config(role text,config jsonb,profile_id text,updated_at bigint);
    insert into rpe_v5.rpe_system_agent_config values ('Editor','{}','coastal',42);
    ${pure ? `create schema earlier;
      alter table public.world set schema earlier;
      alter table public.chat set schema earlier;
      alter table public.turn set schema earlier;
      alter table public.change set schema earlier;
      alter table public.store_proj_mark set schema earlier;
      alter table public.store_proj_cast set schema earlier;
      alter table public.store_proj_due set schema earlier;
      alter table public.economy_account set schema earlier;
      alter table public.entity set schema earlier;
      alter table public.store_proj_story set schema earlier;
      alter table public.world_file set schema earlier;
      alter table public.lore_index set schema earlier;`:""}`);
  if (pure) {
    await rename(sqlite,sqlite+".inactive");
    await rename(lumi,lumi+".inactive");
  }
  await Bun.write(join(data,"pg/schema-state.json"),JSON.stringify({schemaVersion:50,build:"4.1.1.4.00"}));
  const result=await serve(key,false,async ({json})=>{
    const report=await json("/upgrade/report");
    assert.equal(report.status,"completed");
    assert.equal(report.schemaVersion,51);
    assert.equal(report.backupVerified,true);
    assert.equal(report.centDrift,0);
    assert.equal(report.deltaDebit,report.deltaCredit);
    if (!pure) assert.equal(Number(report.deltaDebit),100);
    await lineage(json,"/worlds/island/branches/dock");
    return report.backupId;
  });
  verifySchema();
  assert.equal(offline(`select count(*) from rpe_v5.rpe_guidance_artifact where content='Tide chart' and updated_at=42;
    select count(*) from rpe_v5.rpe_system_setting where key='profile:coastal';
    select count(*) from rpe_v5.rpe_seat_model_override where role='Editor' and profile_id='coastal';
    select count(*) from rpe_v5.rpe_blueprint_record_rev where record_id='lunch' and data_jsonb->>'balanceMinor'='3751'`),
    [pure ? 2:1,1,1,1].join("\n"));
  if (pure) assert.equal(offline(`select count(*) from rpe_v5.rpe_cast_episode where actor_id='warden' and world_clock_ms=55;
    select working_slots#>>'{0,text}' from rpe_v5.rpe_cast_seat_config where actor_id='warden';
    select data_jsonb->>'balanceMinor' from rpe_v5.rpe_blueprint_record_rev where record_id='vault'`),"1\nCalm sea.\n150");
  return result;
}

async function monitor() {
  const mode=join(data,"app/recovery-mode.json");
  await Bun.write(mode,JSON.stringify({readOnly:true}));
  const proc=Bun.spawn(["bun",entry,"serve","--monitor","--data",data,"--port","17892"],{stderr:"inherit",stdout:"ignore"});
  try {
    const until=performance.now()+10000;
    for (;;) {
      const page=await fetch("http://127.0.0.1:17892/recovery",{signal:AbortSignal.timeout(1000)}).catch(()=>undefined);
      if (page) {
        assert.equal(page.status,200);
        assert.match(await page.text(),/Emergency recovery/);
        break;
      }
      assert(proc.exitCode===null && performance.now()<until,"The recovery shell did not open");
      await Bun.sleep(50);
    }
  } finally {
    proc.kill("SIGTERM");
    assert.equal(await proc.exited,0);
    await rm(mode);
  }
}
async function verify() {
  assert.equal(process.platform,"linux");
  assert.equal(process.arch,process.argv[2]);
  const uid = process.getuid!(), gid = process.getgid!();
  assert(uid>0 && uid===gid);
  assert.equal(process.umask(),0o002);
  const bun = command("bun","--version");
  assert(Bun.semver.satisfies(bun,">=1.4.5"));
  for (const version of [50,51]) {
    const dir=join(data,"app/releases/v"+version);
    await mkdir(dir,{recursive:true,mode:0o700});
    await Bun.write(join(dir,"release-meta.json"),JSON.stringify({version:"v"+version,schemaVersion:version,releaseSeq:version}));
    if (version===51) {
      command("cp","-R",dist,join(dir,"dist"));
      await symlink("dist/rpe.js",join(dir,"rpe.js"));
    }
    await symlink("releases/v"+version,join(data,"app",version===51 ? "current":"known-good"));
  }
  const signed=await signedManifest();
  assert.equal(await readlink(entry),"dist/rpe.js");
  const build = command("bun",entry,"--version");
  assert.match(build,/^rpe [a-f0-9]+$/);

  using legacy = new Database(sqlite,{create:true});
  seedSources(legacy);
  const walBytes = (await stat(sqlite+"-wal")).size;
  assert(walBytes>32);
  const before = await fingerprints(), key = crypto.randomUUID();
  seedPostgres(before[0],key);
  await Bun.write(join(data,"config.json"),JSON.stringify({lumiverse:{database:"lumiverse.db"}}));
  for (const action of ["unit-prestart","check"]) {
    const result = JSON.parse(command("bun",entry,action,"--data",data));
    assert.equal(result.ok,true);
    assert.equal(result.storage.status,"Awaiting 4.1.1 -> rpe_v5 boot migration");
  }

  const cold = await coldBoot(key,before);
  verifySchema();
  assert.equal(offline(`select count(*) from rpe_v5.rpe_blueprint_record_rev where blueprint_id='economy-core'
      and table_id='accounts' and record_id='lunch' and data_jsonb->>'balanceMinor'='3751';
    select count(*) from rpe_v5.rpe_wiki_article where collection_id='guide' and epistemic_tier='meta_secret';
    select sticky_until_turn_seq from rpe_v5.rpe_wiki_activation_state;
    select engine_status from rpe_v5.rpe_display_style_rule where rule_id='safe';
    select count(*) from rpe_v5.rpe_display_style_rule where engine_status='active_re2' and enabled;
    select count(*) from rpe_v5.rpe_display_style_rule where engine_status='retired_tag_stripper' and not enabled;
    select count(*) from rpe_v5.rpe_display_style_rule where engine_status='needs_re2_rewrite' and not enabled`),"1\n1\n6\nactive_re2\n188\n5\n19");
  assert.equal(offline(`select count(distinct physical_parent#>'{pose,posM}') from rpe_v5.rpe_entity_rev
      where kind='person' and branch_id='island:dock';
    select attenuation_db from rpe_v5.rpe_portal where portal_id='gate';
    select count(*) from rpe_v5.rpe_entity_rev where branch_id='island:dock' and kind='collective';
    select count(*) from rpe_v5.rpe_cast_episode where mode='ingested' and world_clock_ms=42 and literary_turn_seq=1;
    select count(*) from rpe_v5.rpe_cast_episode where branch_id='island:dock' and mode='ingested';
    select count(*) from rpe_v5.rpe_story_horizon where branch_id='island:dock' and payload_jsonb->>'surface'='agenda';
    select count(*) from rpe_v5.rpe_cast_sensory_inbox where branch_id='island:dock' and encoding_state='consolidated';
    select count(*) from rpe_v5.rpe_cast_belief where subject_id='lookout';
    select count(*) from rpe_v5.rpe_entity_rev where speaker_color is not null and branch_id='island:dock';
    select count(*) from rpe_v5.rpe_branch where branch_id='island:fork' and parent_branch_id='island:dock' and fork_turn_seq=1;
    select count(*) from rpe_v5.rpe_chronicle_beat where branch_id='island:fork' and prose_literal='A distant sail.';
    select count(*) from rpe_v5.rpe_secret_twin_hash where known_seat_ids @> array['keeper','lookout'];
    select count(*) from rpe_v5.rpe_guidance_artifact where rel_path='.prompts/studio.json'
      and content::jsonb#>'{closingCraftReminder,roles}'='["narrator"]';
    select count(*) from rpe_v5.rpe_entity_rev where entity_id='lookout' and state_json->>'observableIdentity'='Carries a lantern.';
    select count(distinct media_sha256) from rpe_v5.rpe_media_binding join rpe_v5.rpe_media_asset using(media_sha256)
      where branch_id='island:dock' and thumb_sha256 is not null`),"65\n45\n1\n1\n6135\n9\n5704\n1\n65\n1\n1\n1\n1\n1\n157");
  command("bun",entry,"allow","--recovery","--data",data);
  const warm = await serve(key,true,async ({json,guard}) => {
    await guard();
    await restartConsent(json);
    const worlds = await json("/worlds");
    assert(worlds.items.some((w:{worldId:string})=>w.worldId==="island"));
    const resources = await json("/runtime/resources");
    const warmTerminal = resources["worker-terminal"].completed;
    const {activeWorkers} = await json("/status");
    assert.equal(warmTerminal,0);
    assert.equal(activeWorkers,0);
    const proxy = {host:"rpe.example.test",origin:"https://rpe.example.test"};
    const forwarded = {...proxy,"x-forwarded-proto":"https"};
    for (const [title,headers] of [["Island at dawn",forwarded],["Island at dusk",proxy]] as const) {
      const client = await owner(key,headers);
      assert.equal((await client.json("/worlds/island","PATCH",{title})).title,title);
      assert.equal((await client.json("/auth/signout","POST",{})).authenticated,false);
      const denied = await signIn(key,{...headers,origin:"https://evil.example.test"});
      assert.equal(denied.status,403,"Reject cross-origin sign-in");
    }
    const downgrade = await signIn(key,{...forwarded,origin:"http://rpe.example.test"});
    assert.equal(downgrade.status,403,"Reject HTTP origin on an HTTPS proxy");
    return {warmTerminal,activeWorkers};
  });
  const mixed=await previousSchema(key,false);
  legacy.close();
  const pure=await previousSchema(key,true);
  assert.notEqual(mixed.result,pure.result);
  await monitor();
  console.log("verify-linux-runtime OK",JSON.stringify({build,signed,arch:process.arch,bun,uid,gid,umask:"0002",
    postgres:cold.postgres,pgvector:cold.vector,coldMs:cold.ms,walBytes,...cold.result,
    mixedUpgradeMs:mixed.ms,pureUpgradeMs:pure.ms,warmMs:warm.ms,...warm.result,shutdown:"clean"}));
}

if (import.meta.path!==script) await host();
else if (process.argv[2]==="writer") await writer();
else await verify();
