// CORE §§1–2, 11, 13.2–3 and API §§2–3, 10–11. Exercise real PG 17, leases and local files.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connectRphDaemon } from "rp-harness/client";
import { runRpeCli } from "../../src/api/cli";
import { SessionCatalog } from "rp-harness";
import { ensureAcpSchema } from "../../src/api/acp/store";
import { KernelSupervisor } from "../../src/supervisor";
import { createBranch, createWorld } from "../../src/kernel/cow";
import { storeMediaAsset } from "../../src/kernel/media";
import { createBackupOp,verifyBackupOp,restoreBackupOp,listBackups,storageStatus,storageTidyOp,
  duplicateWorldOp,exportChronicleOp,exportWorldBundleOp,importWorldBundleOp } from "../../src/kernel/backups";
import { openV5TestDb,closeV5TestPgCluster } from "../helpers/pg-v5";

const dataDir = await mkdtemp(join(tmpdir(),"ops-"));
const kernel = new KernelSupervisor();
const world = { worldId:"isle",branchId:"isle:main" };
let db:Awaited<ReturnType<typeof openV5TestDb>>,base:{connectionUrl:string;dataDir:string};
beforeAll(async()=>{
  db = await openV5TestDb();
  base = { connectionUrl:db.connectionUrl,dataDir };
  await Promise.all([ensureSystemOpsSchema(db.sql),ensureSystemOpsSchema(db.sql,db.connectionUrl)]);
  const {sql} = db;
  const catalog = await SessionCatalog.open(dataDir,{databaseUrl:db.connectionUrl});
  try {
    const session = await catalog.createSession({kind:"branch",title:"Tide",scope:world});
    await createWorld(sql,{...world,title:"Tide & Mist",rphSessionId:session.id});
  } finally { await catalog.close(); }
  await sql`update rpe_v5.rpe_branch set head_seq=1 where world_id='isle'`;
  await sql`insert into rpe_v5.rpe_chronicle_turn(world_id,branch_id,turn_seq,active_take_id,workflow_kind,situations,
    player_input_raw,phase_b1_status,phase_b2_status,chapter_title,created_at)
    values('isle','isle:main',1,'t','scene','{}','private','settled','settled','Landfall',1)`;
  await sql`insert into rpe_v5.rpe_chronicle_take(world_id,branch_id,turn_seq,take_id,swipe_mode,prng_seed,provenance,created_at)
    values('isle','isle:main',1,'t','initial',18446744073709551615,'{"stateSeq":1}',1)`;
  await sql`insert into rpe_v5.rpe_chronicle_beat(world_id,branch_id,turn_seq,take_id,beat_index,part_name,reality_id,world_clock_ms,prose_literal)
    values('isle','isle:main',1,'t',0,'a','r1',0,'Dawn < September. 🌅')`;
},30000);
afterAll(async()=>{
  await kernel.close();
  await closeV5TestPgCluster();
  await rm(dataDir,{force:true,recursive:true});
});

test("online PG snapshot, harness, media and overrides restore only after validation",async()=>{
  const {sql} = db;
  const file = join(dataDir,"files","notes.md"),text = "Fog.\n".repeat(50000);
  await mkdir(join(dataDir,"files"),{recursive:true});
  await writeFile(file,text);
  const audio = new Uint8Array([5,7,0,255]);
  const asset = await storeMediaAsset(sql,{dataDir,supervisor:kernel,mimeType:"audio/mpeg",bytes:audio});
  const media = join(dataDir,"media",asset.mediaSha256);
  await ensureAcpSchema(sql);
  await sql`insert into rpe_v5.rpe_connection values('z','{}',gen_random_uuid(),null),('a','{}',gen_random_uuid(),'z')`;
  await sql`insert into rpe_v5.rpe_ingestion_job(job_id,world_id,branch_id,reality_id,base_seq,status,stage,preflight,created_at,updated_at)
    values('batch','isle','isle:main','r1',1,'review',5,'{}',1,1)`;
  await sql`insert into rpe_v5.rpe_ingestion_charge values('batch','request',1)`;
  await sql`insert into rpe_v5.rpe_ingestion_source values('batch',0,'source','owner','text','Sea','{}','{}')`;
  await sql`insert into rpe_v5.rpe_epoch_run(run_id,world_id,branch_id,job_id,config,status,step,head_seq,clock_ms,state,updated_at)
    values('epoch','isle','isle:main','batch','{}','completed',1,1,0,'{}',1)`;
  const saved = await kernel.dispatch(createBackupOp,base);
  await sql`delete from rpe_v5.rpe_ingestion_job where job_id='batch'`;
  await sql`delete from rpe_v5.rpe_connection where id='z'`;
  expect(await kernel.dispatch(verifyBackupOp,{dataDir,id:saved.id})).toMatchObject({verified:true,sha256:saved.sha256});
  expect((await listBackups({dataDir})).items[0].id).toBe(saved.id);
  const bytes = Bun.gunzipSync(await readFile(saved.path));
  bytes[bytes.length-1] ^= 1;
  const path = join(dataDir,"broken.rpe-backup");
  await writeFile(path,Bun.gzipSync(bytes));
  await sql`update rpe_v5.rpe_world set title='Changed' where world_id='isle'`;
  await writeFile(file,"later");
  await rm(media);
  await expect(kernel.dispatch(restoreBackupOp,{...base,path})).rejects.toThrow("checksum");
  expect(await readFile(file,"utf8")).toBe("later");
  expect((await sql`select title from rpe_v5.rpe_world where world_id='isle' limit 1`)[0].title).toBe("Changed");
  expect((await kernel.dispatch(restoreBackupOp,{...base,id:saved.id})).restored).toBeGreaterThan(40);
  expect((await sql`select fallback_connection_id from rpe_v5.rpe_connection where id='a' limit 1`)[0].fallback_connection_id).toBe("z");
  expect((await sql`select passage from rpe_v5.rpe_ingestion_job join rpe_v5.rpe_epoch_run using(job_id)
    join rpe_v5.rpe_ingestion_source using(job_id) join rpe_v5.rpe_ingestion_charge using(job_id) where job_id='batch' limit 1`)[0].passage).toBe("Sea");
  await sql`delete from rpe_v5.rpe_connection where id in ('a','z')`;
  expect(await readFile(file,"utf8")).toBe(text);
  expect(new Uint8Array(await readFile(media))).toEqual(audio);
  expect((await sql`select title from rpe_v5.rpe_world where world_id='isle' limit 1`)[0].title).toBe("Tide & Mist");
  expect((await storageStatus(sql,base)).pgVersion).toStartWith("17.");
  await kernel.dispatch(createBackupOp,base);
  const plan = {...base,keepBackups:1,beforeMs:Date.now()+1000};
  for (const dryRun of [true,false]) expect((await kernel.dispatch(storageTidyOp,{...plan,dryRun})).backups).toBe(1);
  expect((await listBackups({dataDir})).items.length).toBe(1);
},30000);

test("portable world, duplicate, sanitized takes and literary exports",async()=>{
  const {sql,connectionUrl} = db;
  const path = join(dataDir,"test.rpe-world");
  await sql`insert into rpe_v5.rpe_chronicle_take(world_id,branch_id,turn_seq,take_id,swipe_mode,prng_seed,provenance,created_at)
    values('isle','isle:main',1,'revised','partial_revise',18446744073709551615,
      '{"stateSeq":1,"prefix":{"takeId":"t","before":1}}',2)`;
  await sql`insert into rpe_v5.rpe_chronicle_beat(world_id,branch_id,turn_seq,take_id,beat_index,part_name,reality_id,world_clock_ms,prose_literal)
    select 'isle','isle:main',1,'revised',i,'b','r1',0,'Wake '||i from generate_series(1,37) i limit 37`;
  await sql`update rpe_v5.rpe_chronicle_turn set active_take_id='revised' where world_id='isle' and turn_seq=1`;
  const asset = await storeMediaAsset(sql,{dataDir,supervisor:kernel,mimeType:"audio/mpeg",bytes:new Uint8Array([7,6,3])});
  await sql`insert into rpe_v5.rpe_media_binding(binding_id,world_id,branch_id,media_sha256,target_kind,target_id,membrane_visibility,state_seq)
    values(gen_random_uuid(),'isle','isle:main',${asset.mediaSha256},'chat_attachment','t','{"public":true}',1)`;
  await createBranch(sql,{worldId:"isle",parentBranchId:"isle:main",branchId:"isle:side",label:"Side",rphSessionId:crypto.randomUUID()});
  await sql`insert into rpe_v5.rpe_chronicle_turn(world_id,branch_id,turn_seq,active_take_id,workflow_kind,situations,
    phase_b1_status,phase_b2_status,created_at) values('isle','isle:side',1,'away','scene','{}','settled','settled',2)`;
  await kernel.dispatch(exportWorldBundleOp,{...base,worldId:"isle",includeChronicle:true,includeBranches:false,path});
  await rm(join(dataDir,"media",asset.mediaSha256));
  const copy = await kernel.dispatch(importWorldBundleOp,{...base,path,newWorldId:"copy"});
  expect(copy.title).toBe("Tide & Mist");
  expect(copy.branches).toBe(1);
  expect(await sql`select 1 from rpe_v5.rpe_chronicle_turn where world_id='copy' and branch_id='copy:side' limit 1`).toHaveLength(0);
  expect([...await readFile(join(dataDir,"media",asset.mediaSha256))]).toEqual([7,6,3]);
  expect((await sql`select t.player_input_raw,k.prng_seed::text as seed from rpe_v5.rpe_chronicle_turn t
    join rpe_v5.rpe_chronicle_take k using(world_id,branch_id,turn_seq) where t.world_id='copy' limit 1`)[0])
    .toMatchObject({player_input_raw:null,seed:"18446744073709551615"});
  const blank = await kernel.dispatch(duplicateWorldOp,{...base,worldId:"isle",title:"New start"});
  expect(await sql`select 1 from rpe_v5.rpe_media_binding where world_id in ('copy',${blank.worldId})
    and media_sha256=${asset.mediaSha256} limit 2`).toHaveLength(2);
  expect(await sql`select 1 from rpe_v5.rpe_chronicle_turn where world_id=${blank.worldId} limit 1`).toHaveLength(0);
  for (const format of ["markdown","epub","json"] as const) {
    const path = join(dataDir,"story."+format);
    await kernel.dispatch(exportChronicleOp,{connectionUrl,worldId:"copy",branchId:"copy:main",path,format});
    const content = await readFile(path,"utf8");
    if (format==="epub") {
      const unzip = Bun.spawn(["unzip","-t",path],{stdout:"pipe"});
      const report = await new Response(unzip.stdout).text();
      expect(await unzip.exited,report).toBe(0);
      expect(content).toContain("Dawn &lt; September.");
      expect(content).toContain("application/epub+zip");
    } else if (format==="markdown") expect(content).toContain("## Landfall\n\nDawn < September.");
    else {
      const {beats} = JSON.parse(content);
      expect(beats).toHaveLength(38);
      expect(beats[0].beatIndex).toBe(0);
      expect(beats.at(-1).proseLiteral).toBe("Wake 37");
    }
  }
},30000);

import { generateKeyPairSync, sign, createHash } from "node:crypto";
import { readlink, stat, symlink } from "node:fs/promises";
import { checkUpdateOp,stageAndApplyUpdateOp,readSystemdUnitSpecsOp } from "../../src/kernel/update";
import { startSystemMonitor } from "../../src/api/system/command-socket";

test("signed stage, validation, atomic flip, unhealthy candidate and recovery",async()=>{
  const seedBackup = await kernel.dispatch(createBackupOp,base);
  const app = join(dataDir,"app");
  await mkdir(join(app,"releases","old","dist"),{recursive:true});
  await symlink("releases/old",join(app,"current"));
  const {privateKey,publicKey} = generateKeyPairSync("ed25519");
  const pem = publicKey.export({type:"spki",format:"pem"}) as string;
  const script = `import { copyFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
if (process.argv[2]==="backup") {
  const out = process.argv[process.argv.indexOf("--out")+1];
  await mkdir(dirname(out),{recursive:true});
  await copyFile(${JSON.stringify(seedBackup.path)},out);
  process.exit(0);
}
if(process.argv[2]!=='unit-prestart'||process.argv[3]!=='--data')process.exit(1);`;
  await writeFile(join(app,"releases","old","dist","update-public.pem"),pem);
  await writeFile(join(app,"releases","old","dist","rpe.js"),script);
  await writeFile(join(app,"releases","old","release-meta.json"),JSON.stringify({version:"old",schemaVersion:51,releaseSeq:1,channel:"alpha"}));
  let version = "good",releaseSeq = 2,bad = false;
  const observed:string[] = [];
  const server = Bun.serve({hostname:"127.0.0.1",port:0,async fetch(req) {
    const path = new URL(req.url).pathname;
    if (path==="/rpe.js") return new Response(script);
    if (path==="/update-public.pem") return new Response(pem);
    if (path==="/health") {
      const v = (await readlink(join(app,"current"))).split("/").at(-1);
      observed.push(v!);
      return Response.json({version:v,ready:v!=="broken"});
    }
    const payload = JSON.stringify({channel:"alpha",version,schemaVersion:51,releaseSeq,files:[
      {path:"dist/rpe.js",size:Buffer.byteLength(script),url:"/rpe.js",sha256:createHash("sha256").update(script).digest("hex")},
      {path:"dist/update-public.pem",size:Buffer.byteLength(pem),url:"/update-public.pem",sha256:createHash("sha256").update(pem).digest("hex")},
    ]});
    return Response.json({payload,signature:sign(null,Buffer.from(bad ? "wrong" : payload),privateKey).toString("base64")});
  }});
  try {
    const q = {dataDir,manifestUrl:server.url.href,channel:"alpha" as const,healthUrl:server.url.origin+"/health",startupMs:300};
    bad = true;
    await expect(kernel.dispatch(checkUpdateOp,q)).rejects.toThrow("signature");
    bad = false;
    expect((await kernel.dispatch(checkUpdateOp,q)).version).toBe("good");
    expect((await kernel.dispatch(stageAndApplyUpdateOp,q)).stage).toBe("healthy");
    version = "broken";
    releaseSeq = 3;
    expect(await kernel.dispatch(stageAndApplyUpdateOp,q)).toMatchObject({stage:"rolled_back",version:"good"});
    expect(observed).toContain("broken");
    expect((await kernel.dispatch(stageAndApplyUpdateOp,q)).stage).toBe("rolled_back");
    expect(await readlink(join(app,"current"))).toBe("releases/good");
    const units = await kernel.dispatch(readSystemdUnitSpecsOp,{dataDir});
    expect(units.service.content).toContain("ExecStartPre=");
    expect(units.monitor.content).toContain("serve --monitor");
    expect(units.monitor.content).not.toContain("Requires=");
    expect(units.service.content).toContain("/app/current/dist/rpe.js");
    expect(units.service.name).toBe("rpe-"+createHash("sha256").update(dataDir).digest("hex").slice(0,16)+".service");
  } finally { await server.stop(true); }
},15000);

test("the owner socket reports real busy state and serializes recovery",async()=>{
  const saved = await kernel.dispatch(createBackupOp,base);
  let busy = 1;
  const open = ()=>SessionCatalog.open(dataDir,{databaseUrl:db.connectionUrl});
  let catalog:SessionCatalog|undefined = await open();
  await using cleanup = new AsyncDisposableStack();
  cleanup.defer(async()=>{await catalog?.close();});
  await using socket = await startSystemMonitor({...base,supervisor:kernel,busy:()=>busy,
    status:()=>({ready:!!catalog,version:"good"}),
    async drain() {await catalog!.close();catalog=undefined;},
    async restart() {catalog=await open();},
  });
  expect((await stat(socket.path)).mode&0o777).toBe(0o600);
  const get = (path:string,body?:object)=>fetch("http://localhost"+path,{unix:socket.path,method:body?"POST":"GET",
    headers:{"content-type":"application/json"},body:JSON.stringify(body)});
  expect(await (await get("/api/v1/command/busy")).json()).toMatchObject({busy:1});
  expect(await (await get("/_local/recovery")).json()).toMatchObject({ready:true});
  expect(await (await get("/api/v1/status")).json()).toMatchObject({version:"good"});
  const q = {operation:"restore",id:saved.id};
  await db.sql`update rpe_v5.rpe_world set title='Recent' where world_id='isle'`;
  expect((await get("/_local/recovery",q)).status).toBe(409);
  busy = 0;
  const r = await get("/_local/recovery",q);
  expect(r.status).toBe(200);
  expect((await r.json() as any).restored).toBeGreaterThan(40);
  expect((await catalog.sql`select title from rpe_v5.rpe_world where world_id='isle' limit 1`)[0].title).toBe("Tide & Mist");
},20000);

import { describe } from "bun:test";
import { configFingerprint, createCredentialStore, createRphModels, openSessionClient } from "rp-harness";
import { createRpeV5Server } from "../../src/api/server";
import { routes } from "../../src/api/server/operations";
import { memories } from "../../src/minds/tiers";
import { mutate } from "../../src/kernel/cow/write";
import { commitKernelMutation } from "../../src/kernel/cow";
import { systemOpsRoutes, ensureSystemOpsSchema, setSystemConsent, recordSystemFiring, webSearchConnection, systemToolDefinitions, systemToolAccess } from "../../src/api/system";

describe("authenticated System API",()=>{
  const token = crypto.randomUUID(),prefix = "/worlds/isle/branches/main";
  let server:Awaited<ReturnType<typeof createRpeV5Server>>;
  const additions = systemOpsRoutes.filter(r=>!routes.includes(r));
  beforeAll(async()=>{
    routes.unshift(...additions);
    server = await createRpeV5Server({dataDir,databaseUrl:db.connectionUrl,port:0,ownerKey:token});
  },30000);
  afterAll(async()=>{
    for (const r of additions) routes.splice(routes.indexOf(r),1);
    await server?.close();
  });
  function request(path:string,method="GET",body?:object,extra?:Record<string,string>) {
    return fetch(server.url+"/api/v1"+path,{method,headers:{authorization:"Bearer "+token,"content-type":"application/json",...extra},
      body:body===undefined ? undefined : JSON.stringify(body)});
  }
  async function api(path:string,method="GET",body?:object,extra?:Record<string,string>) {
    const response = await request(path,method,body,extra);
    const data = await response.json();
    if (!response.ok) throw new Error(method+" "+path+" "+response.status+" "+JSON.stringify(data));
    return data as Record<string,any>;
  }
  test("passive storage, logs, backups and Chronicle leave all workers asleep",async()=>{
    const resources=()=>server.supervisor.resources();
    const before=resources();
    for (const path of ["/storage","/backups","/runtime/logs","/rules","/files","/files/content?path=ALL-AGENTS.md",prefix+"/chronicle"]) await api(path);
    for (const name of ["worker-terminal","worker-actor"] as const)
      expect(resources()[name]?.spawned).toBe(before[name]?.spawned);
    expect(Object.keys(server.daemon.workers.state())).toHaveLength(0);
  });
  test("all sixteen seats, a single profile transaction, and Unicode prompt break offsets",async()=>{
    const preset = (await api("/profiles")).items.find((p:any)=>p.profileId==="guidance:balanced-chapter");
    expect((await api("/profiles/"+preset.profileId+"/apply","POST")).applied).toBe(16);
    const binding = {modelId:"lit",connectionId:"leaf",effort:"high"};
    const p = await api("/profiles","POST",{name:"Read",bindings:{default:binding,editor:{...binding,modelId:"proof"}}});
    expect((await api("/profiles/"+p.profileId+"/apply","POST")).applied).toBe(16);
    const {items} = await api("/agents");
    expect(items.length).toBe(16);
    expect(items.every((i:any)=>i.profileId===p.profileId && i.modelId===(i.role==="editor"?"proof":"lit"))).toBeTrue();
    const slots = ["Once","⚓b","Rain","Now"].map((content,zone)=>({id:"i"+zone,slot:"slot"+zone,zone,content}));
    const first = await api(prefix+"/prompt-studio","PUT",{slots});
    expect(first.zones.map((z:any)=>z.sha256)).toEqual(slots.map(s=>createHash("sha256").update(s.content).digest("hex")));
    slots[1].content = "⚓c";
    await api(prefix+"/prompt-studio","PUT",{slots});
    const {prefixBreak} = await api(prefix+"/prompts/preview");
    expect(prefixBreak).toMatchObject({zone:1,firstDivergentByte:3});
    await api(prefix+"/prompts/directors-note","PUT",{text:"Wait.",scope:"scene"});
    expect(await api(prefix+"/director-note")).toEqual({text:"Wait.",scope:"scene"});
  });
  test("file overlays inherit by scope, pin seats, page UTF-8 and reconcile divergent edits",async()=>{
    const path = "ALL-AGENTS.md";
    const shipped = (await api("/files/content?path="+path+"&layer=shipped&full=true")).content;
    expect((await request("/files/content","PUT",{layer:"shipped",path,content:"change"})).status).toBe(422);
    expect((await request("/files/content?path=../VERSION")).status).toBe(422);
    const scope = {worldId:"isle",branchId:"main"},where = "?path="+path+"&worldId=isle&branchId=main";
    for (const layer of ["user_global","world","branch"]) {
      const content = layer==="branch" ? "first\nbefore\nlast\n" : layer;
      await api("/files/content","PUT",{...scope,path,layer,content});
      expect((await api("/files/content"+where)).content).toBe(content);
    }
    await api("/files/pins","PUT",{...scope,path,roles:["author","keeper"]});
    expect((await api("/files/pins"+where)).roles).toEqual(["author","keeper"]);
    expect((await api("/files?worldId=isle&branchId=main&q=ALL-AGENTS.md")).items.filter((i:any)=>i.path===path)).toHaveLength(4);
    const previous = "prior\n"+shipped,prevSha = createHash("sha256").update(previous).digest("hex");
    await db.sql`insert into rpe_v5.rpe_system_setting(scope,world_id,branch_id,key,value)
      values('global','','',${"guidance-base:"+prevSha},to_jsonb(${previous}::text))
      on conflict(scope,world_id,branch_id,key) do update set value=excluded.value`;
    await db.sql`update rpe_v5.rpe_guidance_artifact set base_shipped_sha256=${prevSha},content=${previous+"after\n"}
      where rel_path=${path} and layer='branch'`;
    expect((await api("/files/updates?worldId=isle&branchId=main")).items[0].previousShipped).toBe(previous);
    const merge = {...scope,path,layer:"branch",action:"auto_merge"};
    expect((await api("/files/updates/resolve","POST",merge)).content).toBe(shipped+"after\n");
    const beforeSha = createHash("sha256").update("before").digest("hex");
    await db.sql`insert into rpe_v5.rpe_system_setting(scope,world_id,branch_id,key,value)
      values('global','','',${"guidance-base:"+beforeSha},to_jsonb('before'::text))
      on conflict(scope,world_id,branch_id,key) do update set value=excluded.value`;
    await db.sql`update rpe_v5.rpe_guidance_artifact set base_shipped_sha256=${beforeSha},content='mine'
      where rel_path=${path} and layer='branch'`;
    expect((await api("/files/conflicts/resolve","POST",merge)).conflict).toBeTrue();
    await api("/files/conflicts/resolve","POST",{...merge,action:"take_shipped"});
    expect((await api("/files/content"+where)).content).toBe("world");
    expect((await api("/files/content?path="+path+"&layer=shipped&full=true")).content).toBe(shipped);
    const long = "x".repeat(65535)+"⚓.";
    await db.sql`update rpe_v5.rpe_guidance_artifact set content=${long} where layer='world' and rel_path=${path}`;
    const part = await api("/files/content"+where);
    expect(part.nextOffset).toBe(65535);
    expect((await api("/files/content"+where+"&offset="+part.nextOffset)).content).toBe("⚓.");
    expect((await api("/files/content"+where+"&full=true")).content).toBe(long);
  },20000);
  test("Assistant metadata stays passive, scoped and bound to a native session",async()=>{
    const before = Object.keys(server.daemon.workers.state());
    const path = "/assistant/threads",down = {"x-rpe-veil":"down"};
    const story = await api(path,"POST",{scope:"story",worldId:"isle",branchId:"main",title:"Waves",pinnedContext:["Tide"]},down);
    const other = await api(path,"POST",{scope:"general"},down);
    expect((await api(path+"?scope=story&worldId=isle","GET",undefined,down)).items).toHaveLength(1);
    expect((await api(path+"/"+story.threadId,"GET",undefined,down)).pinnedContext).toEqual(["Tide"]);
    await api(path+"/"+story.threadId,"PATCH",{title:"Wind"},down);
    expect((await server.daemon.catalog.getSession(story.threadId))?.title).toBe("Wind");
    expect(Object.keys(server.daemon.workers.state())).toEqual(before);
    const desk=await connectRphDaemon({url:server.url.replace(/^http/,"ws")+"/api/v1/rph/chord-ws",
      subprotocols:["rpe.chord","rpe.down","rpe.token."+token],reconnect:false,signal:AbortSignal.timeout(5000)});
    try {
      expect((await desk.listSessions({limit:50})).some(s=>s.id===story.threadId)).toBeTrue();
      expect((await desk.readConversation({id:story.threadId}))?.session.id).toBe(story.threadId);
      const session=await desk.openSession(story.threadId);
      try { expect(session.getSnapshot().rooms).toEqual([]); }
      finally { await session.close(); }
      expect((await desk.getSession({id:story.threadId}))?.kind).toBe("assistant");
    } finally { await desk.close(); }
    await api(path+"/"+other.threadId,"DELETE",undefined,down);
    expect(await server.daemon.catalog.getSession(other.threadId)).toBeFalsy();
  },12000);
  test("rule history and local grant identity are preserved across browser suspension",async()=>{
    const grant = {kind:"code-mode" as const,fingerprint:"abc"};
    expect((await request("/runtime/consents","POST",grant)).status).toBe(403);
    const rule = await api("/rules","POST",{...grant,name:"Chime",triggerFacts:{hour:1}});
    expect((await api("/rules")).items.find((r:any)=>r.ruleId===rule.ruleId).needsConsent).toBeTrue();
    await setSystemConsent(db.sql,grant.kind,grant.fingerprint,true);
    expect((await api("/rules")).items.find((r:any)=>r.ruleId===rule.ruleId).needsConsent).toBeFalse();
    const fire = ()=>db.sql.begin(tx=>recordSystemFiring(tx,{ruleId:rule.ruleId,...world,
      turnSeq:1,entityId:"watch",triggerFacts:{hour:1},outcome:"rang"}));
    await fire();
    expect((await api("/rules/"+rule.ruleId,"PATCH",{enabled:false})).enabled).toBeFalse();
    await expect(fire()).rejects.toThrow();
    expect((await api("/rules/firing-log?ruleId="+rule.ruleId)).items[0].outcome).toBe("rang");
    expect((await api(prefix+"/firing-log?turnSeq=1&entityId=watch")).items[0].triggerFacts).toMatchObject({hour:1});
    expect((await api("/runtime/consents","DELETE",grant)).enabled).toBeFalse();
    expect((await api("/runtime/consents","POST",grant)).enabled).toBeTrue();
    await setSystemConsent(db.sql,grant.kind,grant.fingerprint,false);
    expect((await api("/runtime/consents")).items).toHaveLength(0);
  },15000);
  test("group Undo rejects stale heads and reverses dependent job receipts atomically",async()=>{
    const jobId = crypto.randomUUID(),{sql} = db;
    const job = await server.daemon.catalog.createSession({kind:"job",title:"Bell",
      scope:{...world,jobId,askFirst:"true",spoilerScope:"open"}});
    await sql`insert into rpe_v5.rpe_system_job values(${jobId},${job.id},'isle','isle:main','Bell','open',true,
      'active','request',null,1,2)`;
    const [spec] = await systemToolDefinitions(server.daemon.catalog,job.id,[{name:"wiki_edit",description:"Wiki",
      inputSchema:{type:"object"}}]);
    expect(spec.requiresApproval).toBeTrue();
    const call = {sessionId:job.id,actorId:"assistant",tool:"wiki_edit",args:{},conversationId:1,callId:"ask"};
    await expect(systemToolAccess(sql,server.daemon.catalog,call,spec)).rejects.toThrow();
    const scope = await systemToolAccess(sql,server.daemon.catalog,{...call,approved:true},spec);
    expect(scope).toMatchObject({...world,takeId:jobId});
    await sql`update rpe_v5.rpe_system_job set status='done' where job_id=${jobId}`;
    const baseSeq = (await api(prefix+"/chronicle")).headSeq;
    const story = {kind:"thread" as const,horizonId:"bell",title:"A bell"};
    const q = {...world,takeId:scope!.takeId,realityId:"r1",actorSeat:"assistant"};
    await commitKernelMutation(sql,{...q,expectedHeadSeq:baseSeq,opKind:"story.create",story});
    await commitKernelMutation(sql,{...q,expectedHeadSeq:baseSeq+1,opKind:"story.update",story:{...story,title:"Echo"}});
    const path = "/jobs/"+jobId+"/undo";
    expect((await request(path,"POST",{expectedHeadSeq:baseSeq+1})).status).toBe(409);
    // A blocked older member rolls back the successful inverse of the newer one.
    await sql`insert into rpe_v5.rpe_kernel_receipt(receipt_id,world_id,branch_id,reality_id,state_seq,literary_turn_seq,take_id,world_clock_ms,
      actor_seat,op_kind,before_slice,after_slice,worded_summary,sovereignty_snapshot,created_at)
      values(gen_random_uuid(),'isle','isle:main','r1',${baseSeq+2},1,${jobId},0,'assistant','note','{}','{}','Bell','{}',1)`;
    expect((await request(path,"POST",{expectedHeadSeq:baseSeq+2})).status).toBe(422);
    expect((await sql`select head_seq from rpe_v5.rpe_branch where branch_id='isle:main' limit 1`)[0].head_seq).toEqual(String(baseSeq+2));
    await sql`delete from rpe_v5.rpe_kernel_receipt where take_id=${jobId} and op_kind='note'`;
    expect((await api(path,"POST",{expectedHeadSeq:baseSeq+2})).undone).toBe(2);
    expect((await api("/jobs")).items[0].status).toBe("undone");
    expect((await sql`select deleted from rpe_v5.rpe_story_horizon where branch_id='isle:main' and horizon_id='bell'
      order by state_seq desc limit 1`)[0].deleted).toBeTrue();
  });
  test("memory actions project reversible branch revisions over immutable testimony",async()=>{
    const {sql}=db,id=crypto.randomUUID(),path=prefix+"/cast/sailor/memories/"+id;
    await sql`insert into rpe_v5.rpe_cast_episode(episode_id,world_id,branch_id,reality_id,actor_id,state_seq,literary_turn_seq,
      world_clock_ms,mode,summary_md,emotional_charge,sensory_fidelity,retention)
      values(${id},'isle','isle:main','r1','sailor',1,1,0,'witnessed','A lantern',0.6,'settled','scar')`;
    const projection=async()=> (await sql`with ${memories(sql,world,"sailor")}
      select retention from memories where memory_id=${id} limit 1`)[0]?.retention;
    const hide=await api(path,"PATCH",{action:"hide_secret"});
    expect(await projection()).toBe("secret");
    expect((await sql`select retention from rpe_v5.rpe_cast_episode where episode_id=${id} limit 1`)[0].retention).toBe("scar");
    await api(prefix+"/receipts/"+hide.receiptId+"/undo","POST",{expectedHeadSeq:hide.headSeq});
    expect(await projection()).toBe("scar");
    const struck=await api(path,"PATCH",{action:"strike"});
    expect(struck.struckEpisodeIds).toEqual([id]);
    expect(await projection()).toBeUndefined();
    expect((await sql`select retention,struck_at_state_seq from rpe_v5.rpe_cast_episode where episode_id=${id} limit 1`)[0])
      .toMatchObject({retention:"scar",struck_at_state_seq:String(struck.headSeq)});
  });
  test("receipt Undo restores the ingestion preimage and returns the batch to review",async()=>{
    const {sql}=db,jobId="coast",actorId="pilot",slotKey="lamp";
    const expectedHeadSeq=(await api(prefix+"/chronicle")).headSeq;
    const beforeSlots=[{slotId:slotKey,slotIndex:1,kind:"scene_read",text:"Before",updatedAtTurnSeq:1}];
    const afterSlots=[{slotId:slotKey,slotIndex:1,kind:"scene_read",text:"After",updatedAtTurnSeq:expectedHeadSeq+1}];
    await sql`insert into rpe_v5.rpe_cast_seat_config(world_id,branch_id,actor_id,state_seq,seat_tier,working_slots)
      values('isle','isle:main',${actorId},${expectedHeadSeq},'principal',${sql.json(beforeSlots)})`;
    const batch=await mutate(sql,{...world,expectedHeadSeq,takeId:jobId,actorSeat:"owner"},"ingestion.commit",async(tx,c)=>{
      await tx`insert into rpe_v5.rpe_ingestion_job(job_id,world_id,branch_id,reality_id,base_seq,status,stage,preflight,created_at,updated_at)
        values(${jobId},'isle','isle:main','r1',${expectedHeadSeq},'committed',5,'{}',1,1)`;
      await tx`insert into rpe_v5.rpe_world_opening(world_id,opening_id,label,mode_preset,prose_template)
        values('isle','quay','Quay','solo_play','Dawn')`;
      await tx`insert into rpe_v5.rpe_cast_seat_config(world_id,branch_id,actor_id,state_seq,seat_tier,working_slots)
        values('isle','isle:main',${actorId},${c.seq},'principal',${tx.json(afterSlots)})`;
      return {before:{ingestion:{jobId,openings:["quay"],articles:[],collections:[],mindActorIds:[actorId],
        memoryIds:[],sensoryIds:[],sceneTurnSeqs:[]}},after:{}};
    });
    await api(prefix+"/receipts/"+batch.receiptId+"/undo","POST",{expectedHeadSeq:batch.headSeq});
    expect((await sql`select j.status,s.working_slots->0->>'text' as text from rpe_v5.rpe_ingestion_job j
      join rpe_v5.rpe_cast_seat_config s using(world_id,branch_id) where job_id=${jobId} and actor_id=${actorId}
      order by s.state_seq desc limit 1`)[0]).toMatchObject({status:"review",text:"Before"});
    expect(await sql`select 1 from rpe_v5.rpe_world_opening where world_id='isle' and opening_id='quay' limit 1`).toHaveLength(0);
    expect(await sql`select 1 from rpe_v5.rpe_cast_seat_config where branch_id='isle:main' and actor_id=${actorId} and state_seq>${expectedHeadSeq} limit 1`).toHaveLength(0);
  });
  test("scoped overrides, resets and indexed direct and ACP telemetry stay inside warm read budgets",async()=>{
    const values={"ui.reading.font":"dyslexia","ui.reading.size":21,"ui.reading.leading":1.75,"ui.reading.measure":72,
      "ui.reading.ink":"vivid","ui.reading.mode":"light","ui.reading.portraits":false,
      "ui.presentationRules":{parchment:false,redactions:true},"ui.composerSnippets":[{id:"sea",label:"Sea",text:"Surf."}]};
    expect((await api("/settings/values","PUT",{values})).values).toEqual(values);
    expect((await api("/settings/values")).values).toMatchObject(values);
    expect((await request("/settings/values","PUT",{key:"ui.reading.size",value:25})).status).toBe(422);
    const key = "ui.reading.fontSize",where = {worldId:"isle",branchId:"main"};
    await api("/settings/values","PUT",{key,value:20});
    await api("/settings/values","PUT",{worldId:"isle",key,value:24});
    expect((await api("/settings/values","PUT",{...where,key,value:26})).values[key]).toBe(26);
    expect((await api("/settings/values","PUT",{...where,key,resetToDefault:true})).values[key]).toBe(24);
    expect((await request("/settings/values","PUT",{key,value:-1})).status).toBe(422);
    const direct = {seatId:"author",connectionId:"garden",modelId:"leaf",weightedTokens:170,cacheHitRatio:0.75,
      source:"providerBilled",breakdown:[1,1,0.5,0].map((cacheHitRatio,zone)=>({zone,cacheHitRatio,estimatedTokens:30})),
      usage:{input:100,output:30,cacheRead:70,cost:{total:0.25}}};
    const calls = [direct,{...direct,seatId:"gm",transport:"acp"}];
    await db.sql`update rpe_v5.rpe_chronicle_take set created_at=${Date.now()},
      provenance=provenance||jsonb_build_object('calls',${JSON.stringify(calls)}::text::jsonb) where world_id='isle'`;
    const usage = await api("/usage");
    expect(usage.items.find((r:any)=>r.seatRole==="author")).toMatchObject({calls:2,weightedTokens:340,cacheHitPercent:75,costUsd:0.5});
    expect(usage.items.find((r:any)=>r.seatRole==="gm")).toMatchObject({lane:"Tracked in Antigravity",costUsd:null,
      zoneCacheHitPercent:[100,100,50,0],zoneEstimatedTokens:[60,60,60,60],billedCalls:2});
    expect((await api(prefix+"/prompts/preview")).cacheHitRatio).toBe(0.75);
    for (const [path,ms] of [["/settings/registry",50],["/settings/values?worldId=isle&branchId=main&keys="+key,5],
      ["/usage",15]] as const) {
      await api(path);
      const samples:number[] = [];
      for (let i=0;i<15;i++) {
        const start = performance.now();
        const result = await api(path);
        samples.push(performance.now()-start);
        if (path.includes("values")) expect(result.values[key]).toBe(24);
      }
      const p90 = samples.sort((a,b)=>a-b)[13];
      console.log(path.split("?")[0],"warm HTTP p90",p90.toFixed(2),"ms");
      expect(p90).toBeLessThan(ms);
    }
  });
  test("gated research preserves provenance and concurrent speech is synthesized once",async()=>{
    let searches = 0,voices = 0;
    const audio = new Uint8Array([73,68,51,0,1]);
    await using endpoint = Bun.serve({hostname:"127.0.0.1",port:0,async fetch(req){
      const body = await req.json() as Record<string,string>;
      if (body.query) {
        searches++;
        return Response.json({results:[{url:"https://example.com/tide",title:"Chart",snippet:body.query}]});
      }
      voices++;
      return new Response(audio,{headers:{"content-type":"audio/mpeg"}});
    }});
    const webSearch = {connectionId:"chart",url:endpoint.url.href};
    const tts = {connectionId:"speaker",url:endpoint.url.href,voice:"alba",modelId:"read"};
    await writeFile(join(dataDir,"config.json"),JSON.stringify({webSearch,tts}));
    const requestBody = {query:"Tides"};
    const path = "/connections/web/search";
    expect((await request(path,"POST",requestBody)).status).toBe(403);
    expect(searches).toBe(0);
    const fp = configFingerprint(webSearchConnection(webSearch));
    await setSystemConsent(db.sql,"web-search",fp,true);
    const results = await api(prefix+"/media/web-search","POST",requestBody);
    expect(results.provenance).toMatchObject({...requestBody,fingerprint:fp});
    expect(results.items[0].title).toBe("Chart");
    await setSystemConsent(db.sql,"web-search",fp,false);
    expect((await request(path,"POST",requestBody)).status).toBe(403);
    expect(searches).toBe(1);
    const responses = await Promise.all(["/connections/tts/synthesize",prefix+"/media/tts"].map(p=>request(p,"POST",{text:"Rain."})));
    for (const r of responses) {
      expect(r.status).toBe(200);
      expect(await r.bytes()).toEqual(audio);
    }
    expect(voices).toBe(1);
    const sha = createHash("sha256").update(audio).digest("hex");
    expect(responses[0].headers.get("x-media-sha256")).toBe(sha);
    expect((await db.sql`select mime_type from rpe_v5.rpe_media_asset where media_sha256=${sha} limit 1`)[0].mime_type).toBe("audio/mpeg");
  },10000);
  test("start a native Assistant job with a local provider and read its durable completion",async()=>{
    const provider = "openai-compatible",modelId = "local-desk";
    const requests:unknown[] = [];
    await using endpoint = Bun.serve({hostname:"127.0.0.1",port:0,async fetch(req){
      requests.push(await req.json());
      const part = (delta:object,finish_reason:string|null)=>"data: "+JSON.stringify({id:"one",object:"chat.completion.chunk",
        created:1,model:modelId,choices:[{index:0,delta,finish_reason}]})+"\n\n";
      return new Response(part({role:"assistant",content:"One tide."},null)+part({},"stop")+"data: [DONE]\n\n",
        {headers:{"content-type":"text/event-stream"}});
    }});
    const credentials = createCredentialStore();
    await credentials.modify(provider,async()=>({type:"api_key",key:crypto.randomUUID()}));
    const models = createRphModels({credentials}),native = models.getProvider(provider)!;
    const model = {id:modelId,name:"Local",provider,baseUrl:endpoint.url.origin+"/v1",api:"openai-completions" as const,
      reasoning:false,input:["text" as const],contextWindow:128000,maxTokens:16000,cost:{input:0,output:0,cacheRead:0,cacheWrite:0}};
    models.setProvider({...native,getModels:()=>[model],getAllModels:()=>[model]});
    const other = await openV5TestDb();
    await using running = await createRpeV5Server({dataDir:join(dataDir,"jobs"),ownerKey:token,databaseUrl:other.connectionUrl,
      port:0,models:{models,chat:{provider,modelId}}});
    const job = {spoilerScope:"general",askFirst:true,purpose:"Count the tides."};
    const headers = {authorization:"Bearer "+token,"content-type":"application/json"};
    const jobs = running.url+"/api/v1/jobs";
    const launch = await fetch(jobs,{method:"POST",headers,body:JSON.stringify(job)});
    const started = await launch.json() as any;
    expect(launch.status,JSON.stringify(started)).toBe(200);
    const root = await openSessionClient(running.daemon.hostInstance,started.sessionId);
    try {
      const actor = root.getSnapshot().actors.find(a=>a.id==="assistant")!;
      const client = await root.openChild(actor.conversationId);
      try {
        const done = Promise.withResolvers<void>();
        const observe = ()=>{
          if (client.getSnapshot().view.entries.some(e=>e.kind==="pi.assistant")) done.resolve();
        };
        const stop = client.subscribe(observe);
        try {observe();await done.promise;} finally {stop();}
        expect(JSON.stringify(requests)).toContain(job.purpose);
        expect(requests.length).toBe(1);
        expect((await (await fetch(jobs,{headers})).json() as any).items[0]).toMatchObject({...job,sessionId:started.sessionId});
      } finally {await client.close();}
    } finally {await root.close();}
  },20000);
  test("HTTP attachment export and import create an independent native branch",async()=>{
    const file = await request("/worlds/isle/export?includeChronicle=true");
    expect(file.headers.get("content-disposition")).toContain(".rpe-world");
    const bytes = await file.bytes();
    const imported = await api("/worlds/import","POST",{newWorldId:"beach",data:Buffer.from(bytes).toString("base64")});
    expect(imported.worldId).toBe("beach");
    const copy = await api("/worlds/isle/duplicate","POST",{title:"Driftwood"});
    expect(copy.title).toBe("Driftwood");
    const story = await request("/worlds/beach/branches/main/chronicle/export?format=markdown");
    expect(await story.text()).toContain("Dawn < September.");
    expect((await api("/storage/status")).categories.find((x:any)=>x.category==="media").count).toBeGreaterThan(0);
    expect((await api("/storage/tidy","POST",{dryRun:true})).dryRun).toBeTrue();
    const saved = await api("/backups","POST");
    expect(saved.path).toBeUndefined();
    expect((await api("/backups")).items[0].id).toBe(saved.id);
    expect((await api("/runtime/update/status")).stage).toBe("rolled_back");
    await writeFile(join(dataDir,"runtime.jsonl"),[1,2,3].map(turnSeq=>JSON.stringify({area:"play",turnSeq})).join("\n")+"\n");
    const logs = await api("/runtime/logs?area=play&limit=2");
    expect(logs.items.map((r:any)=>r.turnSeq)).toEqual([3,2]);
    expect((await api("/runtime/logs?cursor="+logs.nextCursor)).items).toEqual([{area:"play",turnSeq:1}]);
  },20000);
  test("the running CLI downloads a verified archive, recovers by upload and by id, and reopens the port",async()=>{
    const {sql}=db;
    await setSystemConsent(sql,"recovery","recovery",true);
    const file=join(dataDir,"round.rpe-backup");
    const online={RPE_DATA:dataDir,RPE_TOKEN:token,RPE_URL:server.url};
    const cli=async(env:Record<string,string>,...args:string[])=>{
      let errors="";
      const code=await runRpeCli(args,{env,
        stdout:()=>{},stderr:text=>{errors+=text;}});
      expect(code,errors).toBe(0);
    };
    await cli(online,"backup","--out",file);
    expect((await kernel.dispatch(verifyBackupOp,{dataDir,path:file})).verified).toBeTrue();
    const {id}=(await api("/backups")).items[0];
    await using stopped=await openV5TestDb();
    const offline={RPE_DATA:join(dataDir,"detached"),DATABASE_URL:stopped.connectionUrl};
    await cli(offline,"restore",file);
    const rebound=join(dataDir,"offline.rpe-backup");
    await cli(offline,"backup","--out",rebound);
    for (const source of ["upload","id"]) {
      await sql`update rpe_v5.rpe_world set title='Blizzard' where world_id='isle'`;
      if (source==="upload") await cli(online,"restore",rebound);
      else expect((await api("/backups/restore","POST",{id})).restored).toBeGreaterThan(40);
      expect((await sql`select title from rpe_v5.rpe_world where world_id='isle' limit 1`)[0].title).toBe("Tide & Mist");
      expect((await api("/status")).ready).toBeTrue();
    }
  },30000);
});
