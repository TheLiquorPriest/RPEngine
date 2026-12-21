// API §§1–3,12 and CORE §1.4. Exercise the production entry twice on one isolated PostgreSQL data folder.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { verifyTableLifecycleRegistry } from "../src/kernel/ddl/registry";
import { ensureSystemOpsSchema } from "../src/api/system/schema";
import { TrackedTimerRegistry } from "../src/supervisor/ipc";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { createHost, webSocketLink, binaryCodec } from "@earendil-works/chord";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { connectRphDaemon, createCatalogClient } from "rp-harness/client";
const entry=join(import.meta.dir,"../dist/rpe.js");
for (const file of ["rpe.js","lumirpengine.js","backend.js","frontend.js","widget.js","ui/manifest.webmanifest"])
  assert(Bun.file(join(import.meta.dir,"../dist",file)).size>0,file);
for (const cli of ["rpe","lumirpengine"]) {
  const child=Bun.spawn([process.execPath,join(import.meta.dir,"../dist/"+cli+".js"),"--version"]);
  assert.equal(await child.exited,0);
  assert.match(await new Response(child.stdout).text(),new RegExp("^"+cli+" [a-f0-9]+\\s*$"));
}
const { createRpeV5Server }=await import(entry) as typeof import("../src/api");

const dataDir = await mkdtemp(join(tmpdir(),"rpe-v5-start-"));
const logs: string[] = [];
const start = () => createRpeV5Server({ dataDir, databaseUrl:"",port:0,log(line) { logs.push(line); console.error(line); } });
type Headers = Record<string,string>;
function api(origin: string) {
  return async (path: string, method = "GET", headers: Headers = {}, input?: unknown, status = 200) => {
    const res = await fetch(origin+"/api/v1"+path,{ method,headers:{ "content-type":"application/json",...headers },
      body:JSON.stringify(input),signal:AbortSignal.timeout(30000) });
    const data = await res.json() as any;
    assert.equal(res.status,status,method+" "+path.split("/").slice(0,3).join("/")+" "+(data.error?.code ?? res.status));
    return { data,headers:{ cookie:res.headers.get("set-cookie")?.split(";")[0] ?? "", "x-rpe-csrf":data.csrfToken ?? "" } };
  };
}
let pidFile:string;
async function postmaster(server: Awaited<ReturnType<typeof start>>) {
  const sql = server.pg.sql;
  const [row] = await sql`select current_setting('data_directory') as dir`;
  pidFile=join(row.dir,"postmaster.pid");
  const pid = Number((await Bun.file(pidFile).text()).split("\n")[0]);
  assert(Number.isSafeInteger(pid) && pid > 0);
  return pid;
}
function stopped(pid: number) {
  assert.throws(() => process.kill(pid,0),{ code:"ESRCH" },"PostgreSQL is still running");
}
async function restricted(url:string,headers:Headers,worldId:string) {
  const ws=url.replace("http","ws")+"/api/v1/rph/chord-ws";
  const socket=new (WebSocket as unknown as new(url:string,options:Bun.WebSocketOptions)=>WebSocket)(ws,{ headers });
  const host=createHost({ onError:error=>logs.push(String(error)) });
  await host.load([],ctx);
  host.connect(webSocketLink(socket),{ principal:{ kind:"server" } },ctx);
  try {
    const client=await createCatalogClient(host);
    try {
      const rows=await client.listSessions({ limit:20 });
      const row=rows.find(r=>r.scope.worldId===worldId);
      assert(row && client.getSnapshot().ready);
      assert.equal((await client.getSession({ id:row.id }))?.id,row.id);
      const session=await client.openSession(row.id);
      try { assert.equal(session.getSnapshot().status,"live"); }
      finally { await session.close(); }
    } finally { await client.close(); }
  } finally { await host.close(ctx); socket.close(); }
}
const loop = monitorEventLoopDelay({ resolution: 5 });
const began = performance.now();
try {
  const first = await start(), cold = performance.now()-began;
  let worldId: string, p50: number, pid: number;
  try {
    pid = await postmaster(first);
    await ensureSystemOpsSchema(first.pg.sql,first.pg.connectionUrl);
    const {live}=await verifyTableLifecycleRegistry(first.pg.sql,{allowPendingV50Drop:false});
    assert(live.has("rpe_system_setting") && live.has("rpe_seat_model_override") && live.has("rpe_guidance_artifact"));
    const request = api(first.url);
    assert.equal(first.pg.status().status,"healthy");
    assert.equal(first.daemon.pg,first.pg);
    assert.match(first.pg.pgVersion ?? "",/^17\./);
    const key = await Bun.file(join(dataDir,"owner-key.txt")).text();
    const manifest=await fetch(first.url+"/ui/manifest.webmanifest");
    assert.equal(manifest.headers.get("content-type"),"application/manifest+json");
    assert.equal((await manifest.json()).start_url,"/ui/");
    const busy=await fetch("http://localhost/api/v1/command/busy",{unix:first.commandPath});
    assert.equal((await busy.json()).busy,0);
    const times: number[] = [];
    loop.enable();
    for (let i = 0;i < 65;i++) {
      const now = performance.now();
      const { data } = await request("/status");
      if (i >= 5) times.push(performance.now()-now);
      assert(data.ok && data.ready && data.storage.status === "healthy");
    }
    p50 = times.sort((a,b) => a-b)[30];
    assert(p50<2,"Warm status p50 "+p50+" ms");
    const owner = (await request("/auth/signin","POST",{},{ key })).headers;
    assert.equal((await request("/worlds","GET",owner)).data.items.length,0);
    worldId = (await request("/worlds","POST",owner,{ title:"Harbor" })).data.worldId;
    assert.equal((await request("/worlds","GET",owner)).data.items[0].worldId,worldId);
    const world = "/worlds/"+worldId, branch = world+"/branches/main";
    const workers=Object.keys(first.daemon.workers.state());
    assert.deepEqual((await request(branch+"/actors","GET",owner)).data.items,[]);
    assert.deepEqual(Object.keys(first.daemon.workers.state()),workers);
    await request("/runtime/resources/tasks/absent/cancel","POST",owner,{},404);
    await request(branch+"/wiki/articles?lens=omniscient","GET",owner);
    await request(branch+"/places","POST",owner,{ placeId:"deck",canonicalName:"Deck" });
    await request(branch+"/entities","POST",owner,{ entityId:"pilot",kind:"person",canonicalName:"Pilot",
      pose:{ placeId:"deck",realityId:"r1" } });
    const {data:media}=await request(branch+"/media","POST",owner,{ targetKind:"entity_portrait",targetId:"pilot",
      mimeType:"image/png",membraneVisibility:{ allowSeatIds:["pilot"] },
      base64:"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=" });
    assert.equal(media.width,1);
    assert.match(media.thumbSha256,/^[a-f0-9]{64}$/);
    const pair=(await request("/hud/pair","POST",owner,{worldId,branchId:"main",seatId:"pilot"})).data;
    async function warm(path:string,limit:number,headers:Headers) {
      const times:number[]=[];
      for (let i=0;i<15;i++) {
        const before=performance.now();
        await request(path,"GET",headers);
        if (i>=2) times.push(performance.now()-before);
      }
      const median=times.sort((a,b)=>a-b)[6];
      console.log(path+" p50 "+median.toFixed(3)+" ms");
      assert(median<limit,path+" exceeded "+limit+" ms");
    }
    await warm("/settings/values?key=ui.reading.size",5,owner);
    await warm("/usage",15,owner);
    await warm("/hud/state",5,{authorization:"Bearer "+pair.token});
    const invite = (await request(branch+"/invites","POST",owner,{ seatId:"pilot",label:"Pilot" })).data;
    assert.deepEqual(Object.keys((await request("/auth/join/"+invite.token)).data).sort(),
      ["branchLabel","label","seatName","worldTitle"]);
    assert.equal(invite.joinUrl,"#/join/"+invite.token);
    const player = (await request("/auth/join/"+invite.token,"POST")).headers;
    for (const path of ["/runtime/resources",branch+"/wiki/articles?lens=omniscient"]) {
      assert.equal((await request(path,"GET",player,undefined,403)).data.error.code,"seat_forbidden");
    }
    const thumbnail=await fetch(first.url+"/api/v1"+branch+"/media/"+media.mediaSha256+"?thumbnail=true",{headers:player});
    assert.equal(thumbnail.status,200);
    assert.equal(new Bun.CryptoHasher("sha256").update(await thumbnail.bytes()).digest("hex"),media.thumbSha256);
    const turn = await request(branch+"/turns/send","POST",player,{ expectedHeadSeq:media.headSeq,channels:{ speech:"Out to sea" } });
    assert.equal(turn.data.turnSeq,1);
    assert.equal(turn.data.headSeq,media.headSeq+1);
    assert.equal(turn.data.settlement,"settled");
    assert.equal(turn.data.phaseB1Status,"settled");
    assert.equal(turn.data.phaseB2Status,"settled");
    console.log("Built worker-actor world, place, entity and RPH turn settled B1/B2. Built worker-terminal fitted and served the PNG thumbnail.");
    await restricted(first.url,{cookie:owner.cookie,"x-rpe-veil":"down"},worldId);
    await restricted(first.url,{cookie:player.cookie},worldId);
    const starters=(await request("/worlds/starters","GET",owner)).data;
    assert.deepEqual(starters.map((s:any)=>s.starterId).sort(),["fantasy_town","modern_slice_of_life","mystery_manor"]);
    const modern=(await request("/worlds","POST",owner,{starterId:"modern_slice_of_life"})).data;
    const base="/worlds/"+modern.worldId+"/branches/main";
    assert((await request(base+"/blueprints","GET",owner)).data.items.some((b:any)=>b.mounted));
    const mount=(await request(base+"/blueprints/economy-core/config","PATCH",owner,{granularity:"detailed"})).data;
    const completed=first.supervisor.resources()["worker-blueprint"].completed ?? 0;
    const account=(await request(base+"/blueprints/economy-core/verbs/createAccount/invoke","POST",owner,{
      expectedHeadSeq:mount.headSeq,dryRun:false,args:{kind:"cash_wallet",ownerEntityId:modern.povEntityId,
        currency:"USD",minorUnits:2,label:"Lunch money",balanceMinor:2000},
    })).data;
    assert(account.receiptId && !account.dryRun && account.headSeq===mount.headSeq+1 && account.output.accountId);
    const spend=(await request(base+"/blueprints/economy-core/verbs/recordIncomeOrExpense/invoke","POST",owner,{
      expectedHeadSeq:account.headSeq,dryRun:false,
      args:{accountId:account.output.accountId,direction:"expense",amountMinor:500,memo:"Lunch"},
    })).data;
    assert(spend.receiptId && !spend.dryRun && spend.headSeq===account.headSeq+1);
    assert.equal(spend.output.centDrift,0);
    const samples:number[]=[];
    const before=first.supervisor.resources()["worker-blueprint"];
    assert.equal(before.completed,completed+2);
    for (let i=0;i<26;i++) {
      const now=performance.now();
      const folio=(await request(base+"/viewspecs/play.pov.folio?entityId="+modern.povEntityId,"GET",owner)).data;
      if (i) samples.push(performance.now()-now);
      assert(folio.items.length);
    }
    const median=samples.sort((a,b)=>a-b)[12];
    assert(median<5,"Folio p50 "+median+" ms");
    assert.equal(first.supervisor.resources()["worker-blueprint"].completed,before.completed);
    assert.equal((await request("/upgrade/report","GET",owner)).data.status,"not_run");
    assert.equal((await request("/upgrade/report","GET",player,undefined,403)).data.error.code,"seat_forbidden");
    console.log("Built starter, worker spend, upgrade and folio passed. Folio p50",median,"ms");
    await request(world+"/invites/"+invite.grantId,"DELETE",owner);
    await request("/auth/session","GET",player,undefined,401);
    const client = await connectRphDaemon({ url:first.url+"/api/v1/rph/chord-ws",reconnect:false,
      subprotocols:["rpe.chord","rpe.token."+key],signal:AbortSignal.timeout(5000) });
    try {
      assert.equal(client.getSnapshot().status,"live");
      const row=client.getSnapshot().sessions.find(s=>s.scope.worldId===worldId);
      assert(row);
      const session=await client.openSession(row.id);
      try { await session.ensureActor({id:"character:pilot",name:"Pilot",standing:true}); }
      finally { await session.close(); }
      await first.daemon.workers.stop(row.id,ctx);
      const list=(await request(branch+"/actors","GET",owner)).data.items;
      const pilot=list.find((item:{seatId:string})=>item.seatId==="character:pilot");
      assert(pilot && pilot.displayName==="Pilot" && typeof pilot.used==="number" && typeof pilot.capacity==="number");
      const window=await request(branch+"/actors/character:pilot/window","POST",owner,{action:"read"});
      assert(Array.isArray(window.data.items));
      assert(!Object.hasOwn(first.daemon.workers.state(),row.id));
    } finally { await client.close(); }
    const linkId = crypto.randomUUID();
    const relay=async (op:string)=>(await request("/rph/chord","POST",owner,{ op,linkId })).data;
    assert.equal((await relay("open")).linkId,linkId);
    const hello=(await relay("poll")).frames[0];
    assert.equal(binaryCodec.decode(Buffer.from(hello,"base64")).kind,"hello");
    assert.equal((await relay("close")).linkId,linkId);
    console.log("Direct Chord owner open, owner Veil down, seat_player and HTTP relay passed.");
    const bundle=await fetch(first.url+"/api/v1"+world+"/export?includeChronicle=true",{headers:owner});
    assert.equal(bundle.status,200);
    const restored=await fetch(first.url+"/api/v1/worlds/import",{method:"POST",
      headers:{...owner,"content-type":"application/octet-stream"},body:await bundle.arrayBuffer()});
    assert.equal(restored.status,200);
    const copy=await restored.json();
    assert(copy.worldId && copy.worldId!==worldId);
    const intake=await request(world+"/ingestion/jobs","POST",owner,{sources:[
      {kind:"novels",authority:"authoritative_canon",content:"Fact: Dock = oak"}]});
    assert.equal(intake.data.status,"preflight");
    console.log("Read the inactive standing seat, imported a binary world and ran ingestion preflight.");
    await Bun.sleep(15);
  } finally { loop.disable(); await first.close(); }
  stopped(pid);
  const reopen = performance.now();
  const proc=Bun.spawn([process.execPath,entry,"serve","--data",dataDir,"--port","0"],{
    env:{ ...process.env,DATABASE_URL:"" },stdout:"pipe",stderr:"pipe" });
  const ready=Promise.withResolvers<string>();
  const output=(async ()=>{
    let buffer="";
    for await (const bytes of proc.stdout) {
      buffer+=new TextDecoder().decode(bytes);
      const match=buffer.match(/Listening at (http:\/\/[^\s]+)\n/);
      if (match) ready.resolve(match[1]);
    }
    logs.push(buffer);
    ready.reject(new Error("CLI closed before listening"));
  })();
  const errors=new Response(proc.stderr).text();
  using timers=new TrackedTimerRegistry();
  const timer=timers.scheduleTimeout(()=>ready.reject(new Error("CLI startup timed out")),30000);
  let warm:number;
  try {
    const origin=await ready.promise;
    warm=performance.now()-reopen;
    pid=Number((await Bun.file(pidFile!).text()).split("\n")[0]);
    assert(Number.isSafeInteger(pid) && pid>0);
    const key = await Bun.file(join(dataDir,"owner-key.txt")).text();
    const request=api(origin);
    assert((await request("/worlds","GET",{ authorization:"Bearer "+key })).data.items.some((row:any)=>row.worldId===worldId));
    assert.equal((await request("/status")).data.storage.status,"healthy");
  } finally {
    timers.cancel(timer);
    proc.kill("SIGTERM");
    const code=await proc.exited;
    await output;
    const diagnostic=await errors;
    logs.push(diagnostic);
    if (diagnostic) console.error(diagnostic);
    assert.equal(code,0);
  }
  stopped(pid);
  console.log("Built CLI reopened the same PostgreSQL 17 data directory. SIGTERM stopped the service and both postmasters exited.");
  const p99 = loop.percentile(99)/1e6,max = loop.max/1e6;
  console.log(`v5 startup cold ${cold.toFixed(1)} ms, reopen ${warm.toFixed(1)} ms, status p50 ${p50.toFixed(3)} ms, loop p99 ${p99.toFixed(2)} ms, max ${max.toFixed(2)} ms`);
  assert(loop.count > 0 && p99<=20 && max<=50,"Event loop delay exceeded budget or was not sampled.");
  assert(!logs.some(line => /\[object Object\]|E2BIG/.test(line)));
} finally { await rm(dataDir,{ recursive:true,force:true }); }
console.log("verify-v5-startup OK");
