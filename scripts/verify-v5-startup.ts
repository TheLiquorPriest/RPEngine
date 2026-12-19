// API §§1–3,12 and CORE §1.4. Exercise the production entry twice on one isolated PostgreSQL data folder.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { connectRphDaemon } from "rp-harness/client";
import { createRpeV5Server } from "../src/api";

const dataDir = await mkdtemp(join(tmpdir(),"rpe-v5-start-"));
const logs: string[] = [];
const start = () => createRpeV5Server({ dataDir, databaseUrl:"",port:0,log(line) { logs.push(line); console.error(line); } });
type Headers = Record<string,string>;
function api(origin: string) {
  return async (path: string, method = "GET", headers: Headers = {}, input?: unknown, status = 200) => {
    const res = await fetch(origin+"/api/v1"+path,{ method,headers:{ "content-type":"application/json",...headers },
      body:JSON.stringify(input),signal:AbortSignal.timeout(10000) });
    const data = await res.json() as any;
    assert.equal(res.status,status,method+" "+path.split("/").slice(0,3).join("/")+" "+(data.error?.code ?? res.status));
    return { data,headers:{ cookie:res.headers.get("set-cookie")?.split(";")[0] ?? "", "x-rpe-csrf":data.csrfToken ?? "" } };
  };
}
async function postmaster(server: Awaited<ReturnType<typeof start>>) {
  const sql = server.pg.sql;
  const [row] = await sql`select current_setting('data_directory') as dir`;
  const pid = Number((await Bun.file(join(row.dir,"postmaster.pid")).text()).split("\n")[0]);
  assert(Number.isSafeInteger(pid) && pid > 0);
  return pid;
}
function stopped(pid: number) {
  assert.throws(() => process.kill(pid,0),{ code:"ESRCH" },"PostgreSQL is still running");
}
const loop = monitorEventLoopDelay({ resolution: 5 });
const began = performance.now();
try {
  const first = await start(), cold = performance.now()-began;
  let worldId: string, p50: number, pid: number;
  try {
    pid = await postmaster(first);
    const request = api(first.url);
    assert.equal(first.pg.status().status,"healthy");
    assert.equal(first.daemon.pg,first.pg);
    assert.match(first.pg.pgVersion ?? "",/^17\./);
    const key = await Bun.file(join(dataDir,"owner-key.txt")).text();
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
    assert.equal((await request("/worlds","GET",owner)).data.length,0);
    worldId = (await request("/worlds","POST",owner,{ title:"Harbor" })).data.worldId;
    assert.equal((await request("/worlds","GET",owner)).data[0].worldId,worldId);
    const world = "/worlds/"+worldId, branch = world+"/branches/main";
    const invite = (await request(branch+"/invites","POST",owner,{ seatId:"pilot",label:"Pilot" })).data;
    assert.equal(invite.joinUrl,"#/join/"+invite.token);
    const player = (await request("/auth/join/"+invite.token,"POST")).headers;
    for (const path of ["/runtime/resources",branch+"/wiki/articles?lens=omniscient"]) {
      assert.equal((await request(path,"GET",player,undefined,403)).data.error.code,"seat_forbidden");
    }
    const turn = await request(branch+"/turns/send","POST",player,{ expectedHeadSeq:0,channels:{ speech:"Out to sea" } });
    assert.equal(turn.data.headSeq,1);
    await request(world+"/invites/"+invite.grantId,"DELETE",owner);
    await request("/auth/session","GET",player,undefined,401);
    const client = await connectRphDaemon({ url:first.url+"/api/v1/rph/chord-ws",reconnect:false,
      subprotocols:["rpe.chord","rpe.token."+key],signal:AbortSignal.timeout(5000) });
    try {
      assert.equal(client.getSnapshot().status,"live");
      assert(client.getSnapshot().sessions.length > 0);
    } finally { await client.close(); }
    const linkId = crypto.randomUUID();
    for (const op of ["open","close"]) assert.equal((await request("/rph/chord","POST",owner,{ op,linkId })).data.linkId,linkId);
    await Bun.sleep(15);
  } finally { loop.disable(); await first.close(); }
  stopped(pid);
  const reopen = performance.now();
  const second = await start(), warm = performance.now()-reopen;
  try {
    pid = await postmaster(second);
    const key = await Bun.file(join(dataDir,"owner-key.txt")).text();
    assert.equal((await api(second.url)("/worlds","GET",{ authorization:"Bearer "+key })).data[0].worldId,worldId);
    assert.equal(second.pg.status().status,"healthy");
  } finally { await second.close(); }
  stopped(pid);
  const p99 = loop.percentile(99)/1e6,max = loop.max/1e6;
  console.log(`v5 startup cold ${cold.toFixed(1)} ms, reopen ${warm.toFixed(1)} ms, status p50 ${p50.toFixed(3)} ms, loop p99 ${p99.toFixed(2)} ms, max ${max.toFixed(2)} ms`);
  assert(loop.count > 0 && p99<=20 && max<=50,"Event loop delay exceeded budget or was not sampled.");
  assert(!logs.some(line => /\[object Object\]|E2BIG/.test(line)));
} finally { await rm(dataDir,{ recursive:true,force:true }); }
console.log("verify-v5-startup OK");
