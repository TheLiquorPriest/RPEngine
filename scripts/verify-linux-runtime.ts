// CORE §§1.3, 13.1 and API §§1–3, 7, 10–12. Exercise the shipping bundle on
// native Linux with a local PostgreSQL cluster and two independent SQLite WALs.
import assert from "node:assert/strict";
import { Database } from "bun:sqlite";
import { mkdir, stat } from "node:fs/promises";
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
const data = "/tmp/rpe-linux-data", pg = join(data,"pg/data"), entry = join(dist,"rpe.js");
const sqlite = join(data,"rpe.db"), lumi = join(data,"lumiverse.db");
const api = "http://127.0.0.1:17891/api/v1";
// Hold the history reader across multiple 50 ms commits on fast hosts, while
// keeping the entire story in a single Chronicle page.
const turns = 25;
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
  const run = Bun.spawnSync([docker,"run","--rm","--init","--network=none","--platform",platform,
    "--user","rpeverify:rpeverify","-v",dir+":"+dist+":ro","-v",import.meta.path+":"+script+":ro",
    "-e","RPE_PG_BIN="+bin,"-e","RPH_PG_BIN="+bin,"-e","DATABASE_URL=","--entrypoint","/bin/sh",image,
    "-ec","umask 0002; exec timeout -k 5s 60s bun "+script+" "+arch],{stdout:"inherit",stderr:"inherit"});
  assert(run.success,"Linux runtime verification failed (docker exit "+run.exitCode+").");
}

function command(...args: string[]) {
  const out = Bun.spawnSync(args,{timeout:20000});
  assert(out.success,args[0]+" failed\n"+out.stderr.toString()+out.stdout.toString());
  return out.stdout.toString().trim();
}

function seedPostgres(digest: string, ownerKey: string) {
  const pgCtl = join(bin,"pg_ctl"), client = ["-h",data,"-U","rph"];
  command(join(bin,"initdb"),"-D",pg,"-U","rph","--auth=trust","--locale=C","--encoding=UTF8");
  command(pgCtl,"-D",pg,"-l",join(data,"seed.log"),"-o","-k "+data+" -c listen_addresses=''","-w","start");
  try {
    command(join(bin,"createdb"),...client,"rpe");
    command(join(bin,"psql"),...client,"-d","rpe","-X","-v","ON_ERROR_STOP=1","-c",`
      CREATE TABLE public.world(id text PRIMARY KEY,name text,doc_json text);
      INSERT INTO public.world VALUES ('island','Island','{"accounts":{"harbor":3751}}');
      CREATE TABLE public.chat(id text PRIMARY KEY,world text,created bigint,path text);
      INSERT INTO public.chat VALUES ('dock','island',1700000000000,'[{"turn":"first"}]');
      CREATE TABLE public.turn(id text PRIMARY KEY,chat text,depth int,kind text,message text,intent text,created bigint);
      INSERT INTO public.turn VALUES ('first','dock',0,'reply','answer','Private intent',1700000002000);
      INSERT INTO public.turn SELECT 'turn-'||i,'dock',i,'reply','answer-'||i,'Private intent',1700000002000+i*1000
        FROM generate_series(1,${turns-1}) i;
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
        '<think>hidden</think><font color="#369">A light answers.</font>'),1,1700000002,NULL)`);
  for (let i=1; i<turns; i++) {
    source.run("INSERT INTO messages VALUES (?,'dock',?,0,?,NULL,0,?,NULL)",
      ["answer-"+i,i+2,"The bell sounds "+i+".",1700000002+i]);
  }
}

async function writer() {
  using live = new Database(lumi,{readwrite:true,create:false});
  live.exec("PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0");
  let done = false, n = 0;
  process.once("SIGTERM",() => { done = true; });
  while (!done) {
    live.run("INSERT INTO chats VALUES (?,'Live',?)",["new-"+(++n),Date.now()]);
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
    json: async (path:string, method?:string, body?:unknown) => (await request(path,method,body)).json(),
    bytes: async (path:string) => (await request(path)).bytes(),
  };
}
type Owner = Awaited<ReturnType<typeof owner>>;

async function history({json}: Owner, digest: string) {
  const schema = await Bun.file(join(data,"pg/schema-state.json")).json();
  assert.equal(schema.schemaVersion,50);
  const report = await json("/upgrade/report");
  assert.equal(report.status,"completed");
  assert.equal(report.errorMessage,null);
  assert.equal(report.sourceKind,"combined");
  assert.equal(report.schemaPointerFlipped,true);
  assert.equal(report.centDrift,0);
  assert.equal(report.totalCentsTarget,3751);
  assert.equal(report.sourceUntouched,true);
  assert.equal(report.sqliteSha256,digest);
  assert(report.tables.some((r: {table:string;verified:boolean;sourceCount:number}) =>
    r.table==="sqlite_v4.migration_put" && r.verified && r.sourceCount===1),"Missing WAL-only row");
  const [world] = await json("/worlds");
  assert.equal(world.worldId,"island");
  const branches = "/worlds/"+world.worldId+"/branches";
  const [branch] = await json(branches);
  assert.equal(branch.label,"Lantern Watch");
  const base = branches+"/"+branch.branchId;
  const page = await json(base+"/chronicle?afterTurnSeq=0");
  assert.equal(page.items.length,turns);
  for (let i=1; i<turns; i++) assert.equal(page.items[i].beats[0].proseLiteral,"The bell sounds "+i+".");
  const [turn] = page.items;
  assert.deepEqual(turn.beats.map((b:{proseLiteral:string})=>b.proseLiteral),
    ["The bell rings.","I raise the lantern.","A light answers."]);
  assert.equal(turn.takeCount,2);
  const other = turn.takes.find((t:{takeId:string})=>t.takeId!==turn.activeTakeId);
  assert(other);
  const query = new URLSearchParams({left:turn.activeTakeId,right:other.takeId});
  const compare = await json(base+"/turns/"+turn.turnSeq+"/takes/compare?"+query);
  assert.deepEqual(compare.proseChanges,[{beat_index:2,left:"A light answers.",right:"A sail appears."}]);
  assert.doesNotMatch(JSON.stringify([page,compare]),/Private intent|hidden|<\/?(?:think|font)\b/i);
  return report;
}

async function workers({json,bytes}: Owner) {
  const resources = () => json("/runtime/resources");
  const before = await resources();
  assert(before["worker-terminal"].completed>0,"Migration worker did not run");
  const world = await json("/worlds","POST",{starterId:"modern_slice_of_life"});
  const base = "/worlds/"+world.worldId+"/branches/main";
  const config = await json(base+"/blueprints/economy/config","PATCH",{granularity:"detailed"});
  const spend = await json(base+"/blueprints/economy/verbs/record_spend/invoke","POST",{
    expectedHeadSeq:config.headSeq,args:{entityId:world.povEntityId,amount:{kind:"vague",band:"modest",prose:"Lunch money"},
      description:"Lunch"}});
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
  const limit = warm ? 3000 : 30000;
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
      assert.deepEqual(await fingerprints(),before);
      return {turns:report.turns,writes,during:row.during,counts,migrationMs:report.completedAt-report.startedAt};
    });
  } finally {
    if (live.exitCode===null && live.signalCode===null) live.kill("SIGTERM");
    await live.exited;
    reader.releaseLock();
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
  const build = command("bun",entry,"--version");
  assert.match(build,/^rpe [a-f0-9]+$/);
  await mkdir(data,{mode:0o700});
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
  const warm = await serve(key,true,async ({json}) => {
    const worlds = await json("/worlds");
    assert(worlds.some((w:{worldId:string})=>w.worldId==="island"));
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
  console.log("verify-linux-runtime OK",JSON.stringify({build,arch:process.arch,bun,uid,gid,umask:"0002",
    postgres:cold.postgres,pgvector:cold.vector,coldMs:cold.ms,walBytes,...cold.result,
    warmMs:warm.ms,...warm.result,shutdown:"clean"}));
}

if (import.meta.path!==script) await host();
else if (process.argv[2]==="writer") await writer();
else await verify();
