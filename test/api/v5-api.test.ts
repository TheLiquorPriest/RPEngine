// API §§1–8, 12 and CORE §14.1. Requests cross Bun's listener and the isolated PostgreSQL 17 cluster.
import { latencyLimit, testLimitMs } from "../../scripts/test/limits";
import { createTestServerDatabaseUrl } from "../helpers/pg-v5";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHost, webSocketLink, type Link } from "@earendil-works/chord";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { HostGuidanceContract, HostModelsContract, HostToolsContract } from "rp-harness/contracts";
import { openSessionClient, seatId } from "rp-harness";
import { connectRphDaemon, createCatalogClient } from "rp-harness/client";
import { createRpeV5Server, BranchWatch } from "../../src/api";
import { effectiveRequestUrl } from "../../src/api/server";
import { sceneReceipts } from "../../src/api/server/scene";
import { branchBaseSnapshot, createWorld } from "../../src/kernel/cow";
import { effective, readCut } from "../../src/kernel/cow/read";
import { readFourLensMindSheet } from "../../src/minds/membrane";
import { readChronicleWindow } from "../../src/pipeline/situations";
import { hybridSearch } from "../../src/wiki/search";

const dataDir = await mkdtemp(join(tmpdir(),"v5-api-"));
const key = crypto.randomUUID(), owner = { authorization: "Bearer "+key }, down = { ...owner,"x-rpe-veil":"down" };
const logs: string[] = [];
let databaseUrl: string;
const start = () => createRpeV5Server({ dataDir,uiDir: join(dataDir,"ui"),ownerKey:key,databaseUrl,port:0,log(s) { logs.push(s); console.error(s); } });
let server: Awaited<ReturnType<typeof start>>;
type Headers = Record<string,string>;
const ws = () => server.url.replace("http","ws")+"/api/v1/rph/chord-ws";
const BunSocket = WebSocket as unknown as new (url:string,options:Bun.WebSocketOptions) => WebSocket;
const proxy = { host:"rpe.example.test",origin:"https://rpe.example.test" };
const forwarded = { ...proxy,"x-forwarded-proto":"https" };
const proxies: [string,Headers][] = [["with X-Forwarded-Proto",forwarded],["with Host and Origin alone",proxy]];
async function api(path: string,method = "GET",body?: unknown,headers: Headers = owner,status = 200) {
  const response = await fetch(server.url+"/api/v1"+path,{ method,body:JSON.stringify(body),headers:{ "content-type":"application/json",...headers } });
  const data = await response.json() as any;
  expect(response.status,method+" "+path.replace(/join\/.*/,"join")+" "+(data.error?.code ?? "")).toBe(status);
  if (status >= 400) {
    expect(data.error.message).toBeString();
    expect(JSON.stringify(data)).not.toMatch(/stack|object Object|node_modules/);
  }
  return data;
}
async function login(path = "/auth/signin",input: unknown = { key },httpsProxy?: Headers) {
  const r = await fetch(server.url+"/api/v1"+path,{ method:"POST",headers:{ "content-type":"application/json",...httpsProxy },
    body:JSON.stringify(input) });
  expect(r.status).toBe(200);
  const set = r.headers.get("set-cookie")!;
  expect(set).toMatch(/rpe_sid=.+HttpOnly; SameSite=Lax/);
  expect(set.includes("; Secure")).toBe(!!httpsProxy);
  return { cookie:set.split(";")[0],"x-rpe-csrf":r.headers.get("x-rpe-csrf")! };
}
async function world() {
  const { worldId } = await api("/worlds","POST",{ title:"Tidal flats" });
  const path = "/worlds/"+worldId;
  return { worldId,path,b:path+"/branches/main" };
}
async function invite(b: string) {
  const { token,joinUrl,grantId } = await api(b+"/invites","POST",{ seatId:"scout",label:"Lookout",expiresInHours:1 });
  expect(joinUrl).toBe("#/join/"+token);
  const player = await login("/auth/join/"+token,{});
  return { player,grantId,token };
}
beforeAll(async () => {
  await mkdir(join(dataDir,"ui"));
  await writeFile(join(dataDir,"ui","index.html"),"<!doctype html><title>Harbor</title>");
  databaseUrl = await createTestServerDatabaseUrl();
  server = await start();
}, testLimitMs);
afterAll(async () => {
  try { await server?.close(); } finally { await rm(dataDir,{ recursive:true,force:true }); }
  expect(logs.join(" ")).not.toMatch(/\[object Object\]|E2BIG/);
}, testLimitMs);

test("owner cookies require CSRF, survive reads and stop immediately at signout or device revocation",async () => {
  expect((await stat(join(dataDir,"owner-key.txt"))).mode & 0o777).toBe(0o600);
  expect((await api("/worlds","GET",undefined,{},401)).error.code).toBe("auth_required");
  await api("/auth/signin","POST",{ key:"wrong" },{},401);
  const first = await login(), other = await login();
  const session = await api("/auth/session","GET",undefined,other);
  expect(session.principalKind).toBe("owner");
  expect(session.csrfToken).toBe(other["x-rpe-csrf"]);
  await api("/worlds","POST",{ title:"Coast" },{ cookie:first.cookie },403);
  expect((await api("/auth/sessions","GET",undefined,first)).length).toBe(2);
  await api("/auth/sessions/"+session.sessionId,"DELETE",undefined,first);
  await api("/auth/session","GET",undefined,other,401);
  await api("/auth/signout","POST",{},first);
  await api("/worlds","GET",undefined,first,401);
  expect((await api("/worlds","POST",{ title:"  " },owner,422)).error.code).toBe("schema_invalid");
  await api("/worlds","POST",{ title:"Test",extra:true },owner,422);
  await api("/worlds/missing","GET",undefined,owner,404);
  expect(Object.keys(await api("/runtime/resources")).sort()).toEqual(["control-main","worker-actor","worker-blueprint","worker-terminal"]);
  const page = await fetch(server.url+"/");
  expect(page.url).toBe(server.url+"/ui/");
  expect(page.headers.get("content-security-policy")).toContain("default-src 'none'");
  expect(await page.text()).toContain("Harbor");
});

test("only a loopback peer can supply a public authority or promote a same-host HTTPS origin",() => {
  const internal = "http://internal.test:7872/mcp?branchId=main#here";
  const effective = (address:string,headers:Headers,url=internal) =>
    effectiveRequestUrl(new Request(url,{headers}),{ requestIP:() => ({address}) }).href;
  const standard = { forwarded:'proto=https;host="rpe.example.test"' };
  const xForwarded = { "x-forwarded-host":"rpe.example.test:443, internal.test","x-forwarded-proto":"HTTPS, http" };
  for (const peer of ["192.168.1.50","203.0.113.10","::ffff:192.168.1.50","2001:db8::1"]) {
    for (const headers of [standard,xForwarded,{origin:"https://internal.test:7872"}])
      expect(effective(peer,headers)).toBe(internal);
  }
  for (const peer of ["127.0.0.1","127.1.2.3","::1","::ffff:127.0.0.1"]) {
    for (const headers of [standard,xForwarded])
      expect(effective(peer,headers)).toBe("https://rpe.example.test/mcp?branchId=main#here");
  }
  const request = new Request(internal,{headers:standard});
  expect(effectiveRequestUrl(request).origin).toBe(proxy.origin);
  expect(effectiveRequestUrl(request,{requestIP:()=>null}).origin).toBe(proxy.origin);
  expect(effective("::1",{...xForwarded,forwarded:'for="a,b";Proto="HTTPS";HOST="[::1]:8443", proto=http'}))
    .toBe("https://[::1]:8443/mcp?branchId=main#here");
  expect(effective("::1",{...xForwarded,forwarded:"proto=http;host=rpe.example.test:80"}))
    .toBe("http://rpe.example.test/mcp?branchId=main#here");
  for (const host of ["evil.test/x","a@evil.test","evil.test?q=1","evil.test#f","evil.test\\x","bad host",
    "bad\thost","bad\x7fhost","host:65536","[::1"])
    expect(effective("::1",{"x-forwarded-host":host})).toBe(internal);
  expect(effective("::1",{"x-forwarded-proto":"ftp"})).toBe(internal);
  expect(effective("::1",proxy,"http://rpe.example.test:443/")).toBe(proxy.origin+"/");
  for (const origin of [proxy.origin+"/path",proxy.origin+":8443","null","not an origin"])
    expect(effective("::1",{origin},"http://rpe.example.test/")).toBe("http://rpe.example.test/");
  expect(effective("::1",{forwarded:"proto=http",origin:"http://rpe.example.test"},proxy.origin)).toBe(proxy.origin+"/");
});

for (const [mode,headers] of proxies) test("HTTPS proxy supports secure sessions and Chord "+mode,async () => {
  const session = { ...headers,...await login("/auth/signin",{key},headers) };
  const {worldId} = await api("/worlds","POST",{title:"North shore"},session);
  await api("/worlds","POST",{title:"Wrong origin"},{...session,origin:"https://evil.example.test"},403);
  if (headers["x-forwarded-proto"])
    await api("/auth/signin","POST",{key},{...headers,origin:"http://rpe.example.test"},403);
  const socket = new BunSocket(ws(),{headers:{...headers,cookie:session.cookie}});
  try {
    const client = await connectRphDaemon({openLink:()=>webSocketLink(socket),reconnect:false,signal:AbortSignal.timeout(5000)});
    try {
      expect(socket.readyState).toBe(WebSocket.OPEN);
      expect((await client.listSessions({limit:50})).some(s=>s.scope.worldId===worldId)).toBeTrue();
    } finally { await client.close(); }
  } finally { socket.close(); }
  const {token} = await api("/worlds/"+worldId+"/branches/main/invites","POST",{seatId:"scout",label:"Lookout"},session);
  const player = await login("/auth/join/"+token,{},headers);
  await api("/auth/signout","POST",{},{...headers,...player});
  const out = await fetch(server.url+"/api/v1/auth/signout",{method:"POST",headers:session});
  expect(out.status).toBe(200);
  expect(out.headers.get("set-cookie")).toMatch(/^rpe_sid=;.*Max-Age=0; Secure/);
},testLimitMs);

test("seat grants bind every surface and revoke the held watch, HTTP session, invite and relay",async () => {
  const { path,b,worldId } = await world(), { player,grantId,token } = await invite(b);
  expect(await api("/auth/session","GET",undefined,player)).toMatchObject({
    principalKind:"seat_player",worldId,branchId:"main",seatId:"scout",veilPolicy:"down" });
  for (const route of ["/worlds","/runtime/resources",b+"/sovereignty",b+"/epistemics/inspect",b+"/turns/1/forensics",
    b+"/cast/peer/mind",b+"/wiki/articles?lens=character&characterSeatId=peer",
    "/worlds/else/branches/main/chronicle",path+"/branches/other/entities",b+"/story/horizons"])
    expect((await api(route,"GET",undefined,player,403)).error.code).toBe("seat_forbidden");
  await api(b+"/cast/scout/desk/notes","GET",undefined,player,404);
  expect((await api(b+"/cast/peer/desk/notes","GET",undefined,player,403)).error.code).toBe("membrane_forbidden");
  for (const suffix of ["/entities","/places","/rehearsals","/realities","/wiki/articles","/invites","/cast/scout/encode-now"])
    await api(b+suffix,"POST",{},player,403);
  for (const headers of [player,down]) {
    const code = headers === down ? "veil_locked" : "seat_forbidden";
    expect((await api(b+"/wiki/articles?lens=omniscient","GET",undefined,headers,403)).error.code).toBe(code);
    expect((await api(b+"/search","POST",{ query:"pilot",layers:[4] },headers,403)).error.code).toBe(code);
    expect((await api(path+"/macros/evaluate","POST",{ branchId:"main",audiences:["omniscient"] },headers,403)).error.code).toBe(code);
  }
  await api(path+"/macros/evaluate","POST",{ branchId:"other",audiences:["character:peer"] },player,403);
  await api(b+"/chronicle","GET",undefined,{ ...player,"x-rpe-step-into-seat":"peer" },403);
  await api(b+"/chronicle","GET",undefined,{ ...player,"x-rpe-veil":"open" },403);
  await api(b+"/realities","POST",{ label:"Dream",realityId:"dream" });
  expect((await api(b+"/realities","GET",undefined,player)).items.length).toBe(1);
  await api(b+"/chronicle?realityId=dream","GET",undefined,player,404);
  const relay = "/rph/chord", linkId = "watch";
  await api(relay,"POST",{ op:"open",linkId },player);
  await api(relay,"POST",{ op:"poll",linkId },owner,404);
  const socket = new WebSocket(ws(),["rpe.chord","rpe.token."+player.cookie.split("=")[1]]);
  const closed = new Promise(resolve => socket.addEventListener("close",resolve));
  const host = createHost({ onError:error => { throw error; } });
  await host.load([],ctx);
  host.connect(webSocketLink(socket),{ principal:{ kind:"server" } },ctx);
  try {
    const catalog=await createCatalogClient(host);
    const rows=await catalog.listSessions({ limit:50 });
    expect(rows.map(row=>row.scope.worldId)).toEqual([worldId]);
    expect(catalog.getSnapshot().sessions.map(row=>row.id)).toEqual([rows[0].id]);
    await expect(catalog.createSession({ title:"Forbidden" })).rejects.toThrow();
    const ref = await host.get(BranchWatch,{ worldId,branchId:"main" },ctx);
    expect(ref.snapshot.value).toMatchObject({ headSeq:1,pendingExternalRequests:null });
    await api(b+"/turns/send","POST",{ channels:{ speech:"Land!" },expectedHeadSeq:1 },player);
    for (let i=0;i<40 && (ref.snapshot.value as any).headSeq!==2;i++) await Bun.sleep(5);
    expect(ref.snapshot.value).toMatchObject({ headSeq:2 });
    const id=rows[0].id,admin=await openSessionClient(server.daemon.hostInstance,id);
    try {
      const actorId="character:scout";
      const own=await admin.ensureActor({ id:actorId,standing:true });
      await admin.createChannel({ id:"letters",archetype:"private",members:["lead",seatId(actorId)] });
      const actors=await catalog.readActors({ id });
      expect(actors.map(a=>a.id)).toEqual([actorId]);
      const session=await catalog.openSession(id);
      try {
        expect(session.getSnapshot().rooms).toEqual([]);
        const child=await session.openChild(own.conversationId);
        try { expect(child.getSnapshot().status).toBe("live"); }
        finally { await child.close(); }
        await expect(session.openRoom("letters")).rejects.toThrow();
      } finally { await session.close(); }
    } finally { await admin.close(); }
    await api(path+"/invites/"+grantId,"DELETE");
    await closed;
    ref.release();
    await catalog.close();
  } finally { await host.close(ctx); socket.close(); }
  await api(relay,"POST",{ op:"poll",linkId },player,401);
  await api("/auth/session","GET",undefined,player,401);
  await api("/auth/join/"+token,"POST",{}, {},401);
  await api(b+"/entities","POST",{ kind:"person",entityId:"scout",canonicalName:"Scout" });
  const baseHead=(await api(b+"/chronicle")).headSeq;
  const paired = await api("/hud/pair","POST",{ worldId,branchId:"main",seatId:"scout" });
  const hud = { authorization:"Bearer "+paired.token };
  expect(paired.principalKind).toBe("hud_companion");
  expect(await api("/hud/state","GET",undefined,hud)).toMatchObject({ headSeq:baseHead,studioUrl:"#/w/"+worldId+"/b/main/play" });
  await api("/hud/state?worldId=other","GET",undefined,hud,403);
  await api("/worlds","GET",undefined,hud,403);
  await api(b+"/entities","GET",undefined,hud,403);
}, testLimitMs);

test("Chronicle seeks people and recent receipts and resolves a missing scene location without exposing private handles",async () => {
  const {worldId,b}=await world(),branchId=worldId+":main",{sql}=server.pg;
  await api(b+"/turns/send","POST",{expectedHeadSeq:0,channels:{action:"Wave to the crew."}});
  await sql`with seeded as (
    insert into rpe_v5.rpe_entity_rev(world_id,branch_id,reality_id,entity_id,state_seq,receipt_id,kind,
      canonical_name,human_handle,standing,state_json,physical_parent)
    select ${worldId},${branchId},'r1','crew'||i,1,gen_random_uuid(),case when i<=90 then 'person' else 'item' end,
      case when i<=3 then 'Rae Moss' else 'Sailor '||i end,case when i=1 then 'Scout' end,'established',
      jsonb_build_object('attributes',jsonb_build_object('pov',i=1,'public',true,'retired',i=3),
        'humanHandle',case when i=2 then 'Pilot' end,
        'presence',case i when 4 then 'away' when 5 then 'present' when 6 then 'on_stage' end),
      jsonb_build_object('pose',jsonb_build_object('placeId',case when i<=4 then 'pier' when i in (5,7) then 'hill' end))
    from generate_series(1,1880) i returning *)
    insert into rpe_v5.rpe_kernel_head_ptr(world_id,branch_id,reality_id,entity_id,state_seq,receipt_id,kind,
      canonical_name,human_handle,standing,place_id)
    select world_id,branch_id,reality_id,entity_id,state_seq,receipt_id,kind,canonical_name,human_handle,standing,
      physical_parent#>>'{pose,placeId}' from seeded`;
  await sql`insert into rpe_v5.rpe_kernel_receipt(receipt_id,world_id,branch_id,reality_id,state_seq,literary_turn_seq,take_id,
    world_clock_ms,actor_seat,op_kind,before_slice,after_slice,worded_summary,sovereignty_snapshot,created_at)
    select gen_random_uuid(),${worldId},${branchId},'r1',1,1,'first',i,'lead','observe','{}','{}','A note','{}',i
    from generate_series(1,4000) i`;
  await sql`analyze rpe_v5.rpe_kernel_receipt,rpe_v5.rpe_kernel_head_ptr,rpe_v5.rpe_entity_rev`;
  const cut=await readCut(sql,{worldId,branchId});
  for (const scope of [cut,await readCut(sql,{worldId,branchId,asOfStateSeq:1})]) {
    const kinds=await sql`select kind,count(*)::int as n from (${effective(sql,scope,{kind:"person"})}) e group by kind`;
    expect([...kinds]).toEqual([{kind:"person",n:90}]);
  }
  const castPlan=await sql`explain (analyze,timing off) ${effective(sql,cut,{kind:"person"})}`;
  expect(JSON.stringify(castPlan)).toContain("rpe_head_ptr_kind_idx");
  const receiptPlan=await sql`explain (analyze,timing off) ${sceneReceipts(sql,cut,true,"")}`;
  expect(JSON.stringify(receiptPlan)).toContain("rpe_receipt_branch_reality_state_idx");
  await sql`insert into rpe_v5.rpe_chronicle_take(world_id,branch_id,turn_seq,take_id,swipe_mode,post_turn_state_seq,prng_seed,provenance,created_at)
    select ${worldId},${branchId},1,'alternate'||i,'another_telling',case when i=106 then 2 else 1 end,i,jsonb_build_object('stateSeq',case when i=106 then 2 else 1 end),i
    from generate_series(1,106) i`;
  const page=await api(b+"/chronicle?limit=50");
  expect(page.items[0].takeCount).toBe(106);
  expect(page.items[0].takes).toHaveLength(100);
  expect(page.items[0].takes[0].takeId).toBe("alternate7");
  expect(page.items[0].beats[0].placeId).toBeNull();
  expect(page.scene.onStage.map((p:any)=>p.displayName)).toEqual(["Rae Moss (Scout)","Rae Moss (Pilot)"]);
  const seated=await api(b+"/chronicle","GET",undefined,{...down,"x-rpe-step-into-seat":"crew1"});
  expect(seated.scene.onStage.map((p:any)=>p.displayName)).toEqual(["Rae Moss (1)","Rae Moss (2)"]);
  const stage=async ()=>(await api(b+"/chronicle")).scene.onStage.map((p:any)=>p.seatId);
  await sql`update rpe_v5.rpe_kernel_head_ptr set place_id=null where branch_id=${branchId} and entity_id='crew1'`;
  expect(await stage()).toEqual(["crew5","crew7"]);
  await sql`update rpe_v5.rpe_kernel_head_ptr set place_id=null where branch_id=${branchId} and entity_id='crew5'`;
  expect(await stage()).toEqual(["crew5","crew6"]);
},testLimitMs);

test("G1 keeps an active dream invisible to a player who stayed at the pier",async () => {
  const { b,path,worldId } = await world(), { player } = await invite(b), { sql } = server.pg;
  expect(server.pg.pgVersion).toStartWith("17.");
  const scope = { worldId,branchId:worldId+":main" };
  await api(b+"/places","POST",{ placeId:"pier",canonicalName:"Pier" });
  for (const entityId of ["pilot","scout"]) await api(b+"/entities","POST",{
    entityId,kind:"person",canonicalName:entityId,pose:{ realityId:"r1",placeId:"pier" },
  });
  const pilot = { ...owner,"x-rpe-step-into-seat":"pilot" };
  const ruling = await api(b+"/turns/send","POST",{ expectedHeadSeq:(await api(b+"/chronicle")).headSeq,rawInput:"What time?",oocMode:"pure_ruling" });
  const first = await api(b+"/turns/send","POST",{ expectedHeadSeq:ruling.headSeq,channels:{ speech:"Harbor fog" } },pilot);
  const waking = await api(b+"/turns/send","POST",{ expectedHeadSeq:first.headSeq,channels:{ speech:"Copper beacon" } },pilot);
  await api(b+"/realities","POST",{ realityId:"r2",label:"Dream",activeScene:true,clockRateRatio:4 });
  await api(b+"/places","POST",{ realityId:"r2",placeId:"spire",canonicalName:"Spire",public:true });
  const gate = await api(b+"/portals","POST",{ kind:"dream",realityId:"r1",fromRealityId:"r1",fromPlaceId:"pier",
    toRealityId:"r2",toPlaceId:"spire",permeability:{ traversal:{ state:"open" },visual:{ state:"opaque" },
      acoustic:{ attenuationDb:45 } } });
  const moved = await api(b+"/entities/pilot/transfer","POST",{ realityId:"r1",portalId:gate.portalId });
  const dream = await api(b+"/turns/send","POST",{ expectedHeadSeq:moved.headSeq,advanceMs:1000,channels:{ speech:"Opaline beacon" } },pilot);
  expect(dream.beats[0]).toMatchObject({ realityId:"r2",proseLiteral:"Opaline beacon" });
  expect((await api(b+"/realities")).items).toMatchObject([{ activeScene:false },{ activeScene:true,clockRateRatio:4,clockEpochMs:4000 }]);
  expect((await api(b+"/realities","GET",undefined,pilot)).items).toMatchObject([
    { realityId:"r1",activeScene:false },{ realityId:"r2",activeScene:true },
  ]);
  expect((await api(b+"/realities?limit=1","GET",undefined,pilot)).items).toMatchObject([{ realityId:"r1",activeScene:false }]);
  expect((await api(b+"/entities","GET",undefined,pilot)).realityId).toBe("r2");
  const traveller = { ...scope,viewerSeatId:"pilot" };
  expect((await readChronicleWindow(sql,traveller)).items.map(t=>t.turnSeq)).toEqual([dream.turnSeq,waking.turnSeq,first.turnSeq]);
  expect((await readChronicleWindow(sql,{ ...traveller,realityId:"r1" })).items.map(t=>t.turnSeq)).toEqual([waking.turnSeq,first.turnSeq]);

  const hidden = (data:unknown) => expect(JSON.stringify(data)).not.toMatch(/"r2"|Opaline|Spire|Dream/);
  const get = async (path:string,status=200) => {
    const data = await api(b+path,"GET",undefined,player,status);
    hidden(data);
    return data;
  };
  expect((await get("/realities")).items).toMatchObject([{ realityId:"r1",activeScene:true }]);
  expect((await get("/realities?cursor=r1")).items).toEqual([]);
  const principal = { ...await api("/auth/session","GET",undefined,player),branchId:scope.branchId };
  const mind = { ...scope,actorId:"scout",callerPrincipal:principal,veilState:"down" as const };
  const window = { ...scope,viewerSeatId:"scout" };
  for (const realityId of [undefined,"r1"]) {
    const query = realityId ? "?realityId="+realityId : "";
    expect(await get("/entities"+query)).toMatchObject({ realityId:"r1",items:[{ entityId:"pier" },{ entityId:"scout",placeId:"pier" }] });
    expect((await get("/viewspecs/play.pov.folio"+query)).realityId).toBe("r1");
    for (const sheet of [await get("/cast/scout/mind"+query),await readFourLensMindSheet(sql,{ ...mind,realityId })]) {
      hidden(sheet);
      expect(sheet.whatTheyRemember.realityId).toBe("r1");
      expect(sheet.inTheWorld).toMatchObject({ realityId:"r1",placeId:"pier" });
    }
    for (const page of [await get("/chronicle"+query),await readChronicleWindow(sql,{ ...window,realityId })]) {
      hidden(page);
      expect(page).toMatchObject({ realityId:"r1",asOfTurnSeq:waking.turnSeq,nextCursor:null,items:[
        { turnSeq:waking.turnSeq,beats:waking.beats },{ turnSeq:first.turnSeq,beats:first.beats },
      ] });
    }
  }
  expect(await get("/chronicle?limit=1")).toMatchObject({ items:[{ turnSeq:waking.turnSeq }],nextCursor:String(waking.turnSeq) });
  expect((await get("/chronicle?afterTurnSeq="+waking.turnSeq)).items).toEqual([]);
  for (const path of ["/chronicle","/entities","/cast/scout/mind","/viewspecs/play.pov.folio"])
    expect((await get(path+"?realityId=r2",404)).error.code).toBe("not_found");
  await expect(readFourLensMindSheet(sql,{ ...mind,realityId:"r2" })).rejects.toMatchObject({ code:"seat_forbidden" });
  await expect(readChronicleWindow(sql,{ ...window,realityId:"r2" })).rejects.toMatchObject({ code:"not_found" });

  // Both public lines are indexed. The scout has no sensory receipt in the dream reality.
  expect(await sql`select 1 from rpe_v5.rpe_cast_sensory_inbox where branch_id=${scope.branchId} and actor_id='scout' and reality_id='r2' limit 1`).toHaveLength(0);
  const search = b+"/search", ask = { query:"beacon" };
  expect((await api(search,"POST",ask)).items[0].snippet).toBe("Opaline beacon");
  const found = await api(search,"POST",ask,player);
  hidden(found);
  expect(found.realityId).toBe("r1");
  expect(found.items.length).toBeGreaterThan(0);
  expect(found.items.every((i:any) => i.snippet === "Copper beacon")).toBeTrue();
  hidden(await api(search,"POST",{ ...ask,realityId:"r2" },player,404));
  expect((await hybridSearch(sql,{ ...scope,principal,realityId:"r2" },ask)).items).toEqual([]);

  const fork = await api(path+"/branches","POST",{ parentBranchId:"main",label:"Later" });
  const child = path+"/branches/"+fork.branchId, guest = await invite(child);
  await server.supervisor.dispatch(branchBaseSnapshot,{ worldId,branchId:worldId+":"+fork.branchId,connectionUrl:server.pg.connectionUrl });
  const childFound = await api(child+"/search","POST",ask,guest.player);
  expect(childFound.realityId).toBe("r1");
  expect(childFound.items.length).toBeGreaterThan(0);
  expect(childFound.items.every((i:any) => i.snippet === "Copper beacon")).toBeTrue();
}, testLimitMs);

test("turn receipts, competing CAS, keysets, historical edits, takes and undo snapshot persist",async () => {
  const { b } = await world();
  await api(b+"/places","POST",{ placeId:"bay",canonicalName:"Bay" });
  await api(b+"/entities","POST",{ entityId:"scout",kind:"person",canonicalName:"Scout",pose:{ realityId:"r1",placeId:"bay" } });
  const { player } = await invite(b);
  const pure = await api(b+"/turns/send","POST",{ rawInput:"How deep?",oocMode:"pure_ruling",expectedHeadSeq:(await api(b+"/chronicle")).headSeq });
  expect(pure.clockAdvanceMs).toBe(0);
  const send = { channels:{ thought:"Private",speech:"Blue water",action:"Point north" },newestInputMode:"normal",expectedHeadSeq:pure.headSeq };
  const responses = await Promise.all([1,2].map(() => fetch(server.url+"/api/v1"+b+"/turns/send",{
    method:"POST",headers:{ ...owner,"x-rpe-step-into-seat":"scout","content-type":"application/json" },body:JSON.stringify(send) })));
  expect(responses.map(r => r.status).sort()).toEqual([200,409]);
  const winner = await responses.find(r => r.ok)!.json() as any;
  expect(winner.clockAdvanceMs).toBeGreaterThan(0);
  expect(await responses.find(r => !r.ok)!.json()).toMatchObject({ error:{ code:"head_seq_conflict" } });
  const page = await api(b+"/chronicle?limit=1");
  expect(page.items[0].beats[1].proseLiteral).toBe("Blue water");
  expect((await api(b+"/chronicle?cursor="+page.nextCursor)).items[0].workflowKind).toBe("ruling");
  expect(JSON.stringify(await api(b+"/chronicle","GET",undefined,player))).not.toContain("Private");
  const search = await api(b+"/search","POST",{ query:"water",layers:[2] },player);
  expect(search.items[0].snippet).toBe("Blue water");
  await api(b+"/turns/2/swipe","POST",{ mode:"afresh",feedback:"Close up" });
  const edit = await api(b+"/turns/2/revise","POST",{ fromBeatIndex:0,editedProse:"Green water" });
  expect(edit.beats[0].proseLiteral).toBe("Green water");
  await api(b+"/turns/2/edit","PATCH",{ editedProse:"A harbor" });
  expect((await api(b+"/chronicle")).items[0].takeCount).toBe(3);
  expect((await api(b+"/turns/2/forensics")).turnSeq).toBe(2);
  expect((await api(b+"/search","POST",{ query:"water" })).items).toHaveLength(0);
  expect((await api(b+"/epistemics/inspect?turnSeq=2&beatIndex=0")).anchor.turnSeq).toBe(2);
  expect((await api(b+"/chronicle/unplayed-catchup","POST",{})).recorded).toBe(0);
  const drop = await api(b+"/turns/2","DELETE");
  expect(drop.headSeq).toBe(pure.headSeq);
  expect((await api(b+"/chronicle")).items).toHaveLength(1);
  const sql = server.pg.sql;
  expect((await sql`select 1 from rpe_v5.rpe_chronicle_beat where branch_id=${drop.undoBranchId} limit 1`).length).toBe(1);
}, testLimitMs);

test("raw composer marks keep thoughts, writing notes and OOC out of peer history and indexed text",async () => {
  const { b } = await world(),{ player } = await invite(b);
  await api(b+"/places","POST",{ placeId:"deck",canonicalName:"Deck" });
  await api(b+"/entities","POST",{ entityId:"scout",kind:"person",canonicalName:"Scout",pose:{ realityId:"r1",placeId:"deck" } });
  const ruling = await api(b+"/turns/send","POST",{ expectedHeadSeq:(await api(b+"/chronicle")).headSeq,rawInput:"(((OOC: What year is it?)))" });
  expect(ruling).toMatchObject({ workflowKind:"ruling",clockAdvanceMs:0,beats:[] });
  await api(b+"/turns/send","POST",{ expectedHeadSeq:ruling.headSeq,rawInput:'**map hidden** [closer] "Turn east" (((OOC: sunlit)))' },{ ...owner,"x-rpe-step-into-seat":"scout" });
  const peer = await api(b+"/chronicle","GET",undefined,player);
  expect(peer.items[0].beats[0].proseLiteral).toBe("Turn east");
  expect(JSON.stringify(peer)).not.toMatch(/hidden|closer|sunlit|year/);
  expect((await api(b+"/search","POST",{ query:"hidden" },player)).items).toHaveLength(0);
}, testLimitMs);

test("CoW branches inherit revisions, keep selected discoveries, discard or promote without overwriting divergence",async () => {
  const { path,b,worldId } = await world();
  await api(path,"PATCH",{ title:"Island",surfaceVoice:"noir" });
  expect((await api(path)).title).toBe("Island");
  await api(path+"/openings","POST",{ openingId:"dawn",label:"Dawn",modePreset:"play",proseTemplate:"Morning",initialClockMs:200 });
  expect((await api(path+"/openings")).items[0].openingId).toBe("dawn");
  await api(b+"/sovereignty","PUT",{ master:0.8 });
  expect((await api(b+"/sovereignty")).master).toBe(0.8);
  await api(b+"/entities","POST",{ kind:"item",canonicalName:"Rudder",entityId:"rudder" });
  const fork = await api(path+"/branches","POST",{ parentBranchId:"main",label:"Other",openingId:"dawn" });
  const other = path+"/branches/"+fork.branchId;
  await api(other,"PATCH",{ pinned:true });
  expect((await api(path+"/branches")).items.length).toBe(2);
  await api(b+"/entities/rudder","PATCH",{ canonicalName:"Helm" });
  expect((await api(other+"/entities")).items[0].canonicalName).toBe("Rudder");
  await api(other,"DELETE");
  for (const action of ["discard","keep-discoveries","promote"]) {
    const child = await api(b+"/rehearsals","POST",{ label:action });
    const take = path+"/branches/"+child.rehearsalId;
    await api(take+"/turns/send","POST",{ rawInput:"Walking",expectedHeadSeq:child.headSeq });
    const result = await api(b+"/rehearsals/"+child.rehearsalId+"/"+action,"POST",action === "keep-discoveries" ?
      { layer1Truths:["Dawn"],layer4Horizons:["Flood"] } : {});
    expect(result.disposition).toBe(action === "promote" ? "promoted" : "discarded");
    await api(take+"/chronicle","GET",undefined,owner,404);
  }
  expect((await api(b+"/chronicle")).items).toHaveLength(1);
  expect((await api(b+"/wiki/articles")).items[0].title).toBe("Dawn");
  await api(path,"DELETE",{ confirmationToken:worldId });
  await api(path,"GET",undefined,owner,404);
}, testLimitMs);

test("a fork keeps the active beat, live turn, clock and seat-visible quests and folio at its cut",async () => {
  const { path,b,worldId }=await world(), { player }=await invite(b);
  await api(b+"/places","POST",{ placeId:"dock",canonicalName:"Dock" });
  for (const entityId of ["scout","guide"]) await api(b+"/entities","POST",{
    entityId,kind:"person",canonicalName:entityId,pose:{ realityId:"r1",placeId:"dock" },
  });
  const quests="/story/quests";
  await api(b+quests,"POST",{ title:"Find the key",discoveredBySeatIds:["guide"] });
  const trip=await api(b+quests,"POST",{ id:"trip",title:"Cross the bay",discoveredBySeatIds:["scout"] });
  const turn=await api(b+"/turns/send","POST",{ expectedHeadSeq:trip.headSeq,channels:{ action:"Wave",speech:"Ready?" } },player);
  expect(turn.turnSeq).toBe(1);
  await api(b+"/blueprints/sheets/config","PATCH",{ granularity:"detailed" });
  await api(b+"/blueprints/sheets/verbs/upsertSheet/invoke","POST",{ args:{ entityId:"scout",numericFields:{ resolve:3 } } });
  const fork=await api(path+"/branches","POST",{ parentBranchId:"main",label:"Night crossing" });
  const child=path+"/branches/"+fork.branchId;
  const pair=await api("/hud/pair","POST",{ worldId,branchId:fork.branchId,seatId:"scout" });
  const hud=async ()=>await api("/hud/state","GET",undefined,{ authorization:"Bearer "+pair.token });
  const focus="/places/dock/sensory-envelope?focusTurnSeq=1&focusBeatIndex=1";
  const { zones }=await api(b+"/places/dock/sensory-envelope?focusActorId=scout");
  expect(zones[0].actorId).toBe("guide");
  expect((await api(child+focus)).zones).toEqual(zones);
  const rehearsal=await api(child+"/rehearsals","POST",{});
  expect((await api(path+"/branches/"+rehearsal.rehearsalId+focus)).zones).toEqual(zones);
  await api(child+"/rehearsals/"+rehearsal.rehearsalId+"/discard","POST",{});
  const later=await api(b+quests+"/trip","PATCH",{ title:"Return home" });
  await api(b+"/turns/send","POST",{ expectedHeadSeq:later.headSeq,channels:{ action:"Point",speech:"Land!" } },player);
  await api(child+focus.replace("Seq=1","Seq=2"),"GET",undefined,owner,404);
  expect((await api(child+quests+"/trip")).title).toBe(trip.title);
  const state=await hud();
  expect(state.live).toEqual({ turnSeq:1,phaseB1Status:"settled",phaseB2Status:"settled" });
  expect(state.quests.items).toEqual([{ title:trip.title }]);
  expect(state.folio.some((f:any)=>f.blueprintId==="sheets")).toBeTrue();
  expect(state.now).toEqual({ label:"Tidal flats",clockEpochMs:turn.worldClockMs });
  const hidden=await api(child+quests+"/trip","PATCH",{ discoveredBySeatIds:[] });
  await api(child+"/blueprints/sheets/config","PATCH",{ enabled:false });
  expect(await hud()).toMatchObject({ quests:{ items:[] },folio:[] });
  await api(child+"/gm/undo","POST",{ receiptId:hidden.receiptId });
  expect((await hud()).quests.items).toEqual(state.quests.items);
  expect((await api(b+quests+"/trip")).title).toBe("Return home");
}, testLimitMs);

test("locked story claims roll back and receipt Undo reverses the quest and sovereignty profile independently",async () => {
  const { b }=await world(), quests=b+"/story/quests", dial=b+"/sovereignty";
  const original=await api(dial);
  const lock=await api(b+"/protected-unknowns","POST",{
    subject:"Who rang the bell?",scopeTags:["ringer"],forbiddenResolutionClaims:["The keeper rang it"],
  });
  const rejected=await api(quests,"POST",{ title:"The keeper rang it" },owner,409);
  expect(rejected.error.code).toBe("protected_unknown_locked");
  const quest=await api(quests,"POST",{ title:"Climb the tower",expectedHeadSeq:lock.headSeq });
  expect(quest.receiptId).toBeString();
  await api(quests,"POST",{ id:quest.id,title:"Duplicate" },owner,409);
  await api(quests+"/missing","PATCH",{ title:"Missing" },owner,404);
  for (const payload of [{ summary:"The keeper rang it" },{ summary:"The keeper rang it.",scopeTags:["ringer"] }]) {
    const patch=await api(quests+"/"+quest.id,"PATCH",{ payload },owner,409);
    expect(patch.error.code).toBe("protected_unknown_locked");
  }
  const profile={ master:0.75,domainOverrides:{ logisticalPacing:0.25 } };
  const edited=await api(dial,"PUT",profile);
  expect(edited.sovereigntyProfile).toEqual(profile);
  expect(edited.receiptId).toBeString();
  expect(edited.headSeq).toBe(quest.headSeq+1);
  const undo=async (id:string)=>await api(b+"/receipts/"+id+"/undo","POST",{});
  await undo(quest.receiptId);
  expect((await api(quests)).items).toEqual([]);
  expect((await api(quests+"?asOfStateSeq="+quest.headSeq)).items[0].id).toBe(quest.id);
  expect(await api(dial)).toMatchObject(profile);
  await undo(edited.receiptId);
  expect(await api(dial)).toEqual(original);
}, testLimitMs);

test("moving a container updates the contents, keeps pose coordinates and preserves a single physical parent",async () => {
  const { b } = await world();
  for (const placeId of ["pier","loft"]) await api(b+"/places","POST",{ placeId,canonicalName:placeId });
  const floor = { scaleMeters:1.5,rooms:[{ label:"Cabin" }],walls:[],fixtures:[],anchorZones:[{ name:"steps",posM:{ x:1,y:1,z:0 } }] };
  await api(b+"/places/pier/floor-plan","PUT",floor);
  expect(await api(b+"/places/pier/floor-plan")).toMatchObject(floor);
  expect((await api(b+"/places")).items).toHaveLength(2);
  const pose = { placeId:"pier",realityId:"r1",posM:{ x:2,y:3,z:0 } };
  await api(b+"/entities","POST",{ kind:"person",entityId:"scout",canonicalName:"Pilot",pose });
  await api(b+"/entities","POST",{ kind:"container",entityId:"bag",canonicalName:"Bag",pose });
  const items = b+"/entities";
  await api(items,"POST",{ kind:"item",entityId:"token",canonicalName:"Coin",state:{ massKg:0.1,volumeL:0.02 } });
  await api(items+"/token/transfer","POST",{ mode:"inside",parentEntityId:"bag" });
  await api(items+"/bag/transfer","POST",{ mode:"inside",parentEntityId:"token" },owner,422);
  await api(items+"/bag/pose","PUT",{ realityId:"r1",placeId:"loft" });
  expect((await api(items+"?placeId=loft&kind=item")).items[0].entityId).toBe("token");
  expect(await api(items+"/bag/conservation")).toMatchObject({ massKg:0.1,volumeL:0.02 });
  expect((await api(items+"/token/conservation")).breadcrumb.map((v:any) => v.entityId)).toEqual(["token","bag","loft"]);
  const moved = await api(items+"/scout/pose","PUT",{ placeId:"pier",realityId:"r1",posture:"seated" });
  expect(moved.physicalParent.pose.posM).toEqual(pose.posM);
  const permeability = { traversal:{ state:"closed" },visual:{ state:"opaque" },
    acoustic:{ attenuationDb:30 } };
  const passage = await api(b+"/portals","POST",{ fromPlaceId:"pier",toPlaceId:"loft",permeability });
  const envelope = b+"/places/pier/sensory-envelope?focusActorId=scout";
  expect((await api(envelope)).zones[1]).toMatchObject({ placeId:"loft",clarity:"out_of_earshot",visible:false });
  await api(b+"/portals/"+passage.portalId,"PATCH",{ bidirectional:false });
  await api(b+"/portals/"+passage.portalId,"DELETE");
  expect((await api(envelope)).zones).toHaveLength(1);
  expect((await api(items+"?limit=1")).nextCursor).toBeString();
});

test("cast, encoding, growth, objections and private desk stay bound to the same branch and actor",async () => {
  const { b,worldId } = await world(), { player } = await invite(b);
  await api(b+"/places","POST",{ placeId:"deck",canonicalName:"Deck" });
  for (const entityId of ["scout","pilot"]) await api(b+"/entities","POST",{ kind:"person",entityId,canonicalName:entityId,
    pose:{ placeId:"deck",realityId:"r1" } });
  const cast = b+"/cast",actor = cast+"/scout",desk = actor+"/desk/today/note.md";
  expect((await api(cast)).items).toHaveLength(2);
  expect((await api(cast,"GET",undefined,player)).items).toHaveLength(1);
  await api(desk,"PUT",{ contentMd:"The tide turns" });
  expect((await api(desk)).contentMd).toBe("The tide turns");
  expect((await api(desk,"GET",undefined,{ ...owner,"x-rpe-step-into-seat":"pilot" },403)).error.code).toBe("membrane_forbidden");
  await api(desk,"DELETE");
  await api(desk,"GET",undefined,owner,404);
  const { sql } = server.pg, branchId = worldId+":main",proposal = crypto.randomUUID(),objection = crypto.randomUUID();
  const seq = (await api(b+"/chronicle")).headSeq;
  await api(b+"/turns/send","POST",{ expectedHeadSeq:seq,channels:{ thought:"Hidden note",speech:"An oar creaks" } },
    { ...owner,"x-rpe-step-into-seat":"pilot" });
  expect((await api(b+"/chronicle","GET",undefined,player)).items[0].beats[0].proseLiteral).toBe("An oar creaks");
  expect((await api(b+"/search","POST",{ query:"creaks" },down)).items).toHaveLength(0);
  await sql`insert into rpe_v5.rpe_growth_proposal(proposal_id,world_id,branch_id,actor_id,state_seq,target_pillar,proposed_text,
    justification) values (${proposal},${worldId},${branchId},'scout',1,'ideal','Loyalty','Stayed behind')`;
  await sql`insert into rpe_v5.rpe_cast_objection(objection_id,world_id,branch_id,actor_id,state_seq,literary_turn_seq,reason_text,created_at)
    values (${objection},${worldId},${branchId},'scout',1,1,'Unclear',${Date.now()})`;
  const settings=await api(actor+"/settings","PATCH",{ seatTier:"principal",speakerColor:"#a43",understudyMode:"mind" });
  expect(settings.seatTier).toBe("principal");
  expect((await api(cast)).items.find((r:any)=>r.entityId==="scout")).toMatchObject({
    speakerColor:"#a43",seatTier:"principal",understudyMode:"mind",pendingGrowthCount:1,pendingObjectionCount:1 });
  expect((await api(actor+"/mind")).whatTheyRemember.pendingSensoryCount).toBe(0);
  expect((await api(actor+"/encode-now","POST",{})).encoded).toBe(0);
  await api(actor+"/growth/"+proposal,"POST",{ decision:"edit",editedText:"Courage" });
  await api(actor+"/objections/"+objection,"POST",{ disposition:"ask" });
  const sheet = await api(actor+"/mind","GET",undefined,player);
  expect(sheet.whatTheyRemember.items.some((m:any)=>m.subjectiveText==="An oar creaks")).toBeTrue();
  expect(sheet.rightNow.tier3.ideal).toBe("Courage");
  expect((await api(actor+"/mind")).inTheWorld.location.breadcrumb[0].entityId).toBe("scout");
}, testLimitMs);

test("Wiki, trigram and lexical rank fusion, protected unknowns, macro audiences and secret twins",async () => {
  const { path,b } = await world(),{ player } = await invite(b);
  const articles = b+"/wiki/articles",macro = path+"/macros";
  const nativeActivation = { presencePolicy:"when_connected_to_scene" as const,boundEntityIds:[],
    customKeywordRule:{ matchMode:"any" as const,terms:["tide"],caseSensitive:false,wholeWord:true },
    vectorSemanticEnabled:false,audienceLayers:["public_cast" as const] };
  const template = 'At {{world.title}} {{#secret known="pilot"}}sunken lighthouse{{/secret}}';
  const base = { branchId:"main",surface:"plain_text" };
  await api(articles,"POST",{ title:"Harbor",slug:"harbor",markdownTemplate:template,nativeActivation });
  await api(articles,"POST",{ title:"Stone",slug:"stone",markdownTemplate:"[[harbor]]",nativeActivation });
  const article = await api(articles+"/harbor");
  expect(article.markdown).toBe("At Tidal flats sunken lighthouse");
  expect(article.backlinks[0].slug).toBe("stone");
  expect(JSON.stringify(await api(articles+"/harbor?lens=spoiler_safe"))).not.toContain("sunken");
  expect((await api(articles+"/harbor?lens=character&characterSeatId=scout","GET",undefined,player)).markdown).toBe("At Tidal flats ");
  const search = (query:string,h:Headers = owner) => api(b+"/search","POST",{ query },h);
  expect((await search("lighthouses")).items[0].sourceId).toBe("harbor");
  expect((await search("Harbor")).items[0].titleOrHandle).toBe("Harbor");
  expect((await search("lighthouse",player)).items.length).toBe(0);
  const t1 = await api(b+"/turns/send","POST",{ expectedHeadSeq:(await api(b+"/chronicle")).headSeq,rawInput:"High water." });
  await api(articles+"/stone","PATCH",{ markdownTemplate:"sunken lighthouse" });
  expect((await api(articles+"/stone","GET",undefined,player)).markdown).toBe("");
  expect((await api(articles+"/stone?compareTurnSeq="+t1.turnSeq)).compare.markdown).toBe("[[harbor]]");
  expect((await api(b+"/wiki/simulate-activation","POST",{ sampleText:"High Tide" })).activated.length).toBe(2);
  await api(b+"/protected-unknowns","POST",{ subject:"Harbor",forbiddenResolutionClaims:["Found"] });
  expect((await api(b+"/protected-unknowns")).items[0].status).toBe("locked");
  expect((await api(articles+"/harbor")).protectedUnknowns.length).toBe(1);
  const evaluation = await api(macro+"/evaluate","POST",{ ...base,template,audiences:["omniscient","spoiler_safe","character:pilot"] });
  expect(evaluation.results.map((v:any) => v.resolvedText)).toEqual([article.markdown,"At Tidal flats ",article.markdown]);
  const bad = await api(macro+"/evaluate","POST",{ ...base,template:'{{#secret known="scout"}}hidden',audiences:["character:scout"] },player);
  expect(bad.results[0].resolvedText).toBe("");
  expect((await api(macro+"/autocomplete?branchId=main&surface=plain_text&prefix=world.")).groups[0].symbols).toContain("world.title");
});

test("both Chord roads carry a real catalog call, even with small relay segments",async () => {
  const { worldId } = await world();
  const direct = await connectRphDaemon({ url:ws(),subprotocols:["rpe.chord","rpe.token."+key],reconnect:false,signal:AbortSignal.timeout(5000) });
  try { expect((await direct.listSessions({ limit:50 })).some(s => s.scope.worldId===worldId)).toBe(true); }
  finally { await direct.close(); }
  const linkId = crypto.randomUUID();
  const relay = (op:string,args = {}) => api("/rph/chord","POST",{ op,linkId,...args });
  await relay("open");
  let stopped = false, segments = 0;
  let receive: (data:Uint8Array) => void,finish: () => void;
  let tail = Promise.resolve();
  const link: Link = {
    onMessage(fn) { receive = fn; }, onClose(fn) { finish = fn; },
    send(data) {
      const buf = Buffer.from(data),mid = Math.floor(buf.length/2);
      tail = tail.then(async () => {
        if (mid) await relay("send",{ frames:[{ data:buf.toString("base64",0,mid),more:true }] });
        await relay("send",{ frames:[buf.toString("base64",mid)] });
      });
    },
    close() { if (!stopped) { stopped = true; finish?.(); } },
  };
  const poll = async () => {
    const partial: Buffer[] = [];
    while (!stopped) {
      const { frames,pending } = await relay("poll",{ maxBytes:256 });
      for (const frame of frames) {
        if (typeof frame === "string") {
          partial.push(Buffer.from(frame,"base64"));
          receive(Buffer.concat(partial.splice(0)));
        } else { partial.push(Buffer.from(frame.data,"base64")); segments++; }
      }
      if (!pending) await Bun.sleep(2);
    }
  };
  const reading = poll();
  try {
    const client = await connectRphDaemon({ openLink:() => link,reconnect:false,signal:AbortSignal.timeout(5000) });
    try {
      expect((await client.listSessions({ limit:50 })).some(s => s.scope.worldId === worldId)).toBe(true);
      expect(segments).toBeGreaterThan(0);
    } finally { await client.close(); }
  } finally {
    link.close();
    await reading;
    await tail;
    await relay("close");
  }
}, testLimitMs);

test("a single owner cookie socket multiplexes the catalog and a live watch through another tab's write",async () => {
  const { b,worldId } = await world(),headers = await login();
  const socket = new BunSocket(ws(), { headers: { cookie:headers.cookie } });
  const host = createHost({ onError:error => { throw error; } });
  await host.load([],ctx);
  host.connect(webSocketLink(socket),{ principal:{ kind:"server" } },ctx);
  try {
    const client = await createCatalogClient(host);
    const ref = await host.get(BranchWatch,{ worldId,branchId:"main" },ctx);
    try {
      expect(ref.snapshot.value).toMatchObject({ headSeq:0,pendingExternalRequests:0 });
      await api(b+"/entities","POST",{ kind:"item",canonicalName:"Hat" });
      for (let i=0;i<40 && (ref.snapshot.value as any).headSeq!==1;i++) await Bun.sleep(5);
      expect(ref.snapshot.value).toMatchObject({ headSeq:1 });
      expect((await client.listSessions({ limit:50 })).some(s => s.scope.worldId===worldId)).toBe(true);
    } finally { ref.release(); await client.close(); }
  } finally { await host.close(ctx); socket.close(); }
});

const mcpCases: [string,Headers][] = [["directly",{}],...proxies];
for (const [mode,via] of mcpCases) test("MCP initializes, retains the principal and disposes its session "+mode,async () => {
  const endpoint = server.url+"/mcp";
  expect((await fetch(endpoint,{headers:via})).status).toBe(401);
  const init = await fetch(endpoint,{ method:"POST",headers:{ ...via,...owner,"content-type":"application/json" },
    body:JSON.stringify({ jsonrpc:"2.0",id:1,method:"initialize",params:{ protocolVersion:"2025-11-25",
      capabilities:{},clientInfo:{name:"test",version:"1"} } }) });
  expect(init.status).toBe(200);
  expect(await init.json()).toMatchObject({ id:1,result:{protocolVersion:"2025-11-25"} });
  const headers = { ...via,...owner,"mcp-protocol-version":"2025-11-25","mcp-session-id":init.headers.get("mcp-session-id")! };
  expect((await fetch(endpoint,{ headers })).status).toBe(405);
  expect((await fetch(endpoint,{ headers,method:"DELETE" })).status).toBe(204);
  expect((await fetch(endpoint,{ headers,method:"DELETE" })).status).toBe(404);
});

test("healthy PG 17, bounded warm status, exact-folder restart and preserved owner cookies",async () => {
  const headers = await login(),{ path } = await world(),times: number[] = [];
  const initial = await api("/status");
  expect(initial.storage.pgVersion).toMatch(/^17\./);
  expect(initial.storage.status).toBe("healthy");
  for (let i=0;i<40;i++) {
    const now = performance.now();
    await (await fetch(server.url+"/api/v1/status")).text();
    times.push(performance.now()-now);
  }
  expect(times.sort((a,b) => a-b)[20]).toBeLessThan(latencyLimit(2));
  await server.close();
  server = await start();
  expect((await api(path,"GET",undefined,headers)).title).toBe("Tidal flats");
  await api("/auth/signout","POST",{},headers);
}, testLimitMs);

test("module, collection, story, locks and GM mutations reach the mounted engines",async ()=>{
  const { b,path }=await world();
  expect(Array.isArray(await api("/worlds/starters"))).toBeTrue();
  const openings=path+"/openings",collections=b+"/wiki/collections",modules=b+"/branch-modules";
  await api(openings,"POST",{ label:"Dock",modePreset:"play",openingId:"dock",proseTemplate:"Dawn" });
  await api(openings+"/dock","PATCH",{ proseTemplate:"Dusk" });
  expect((await api(openings+"/dock")).proseTemplate).toBe("Dusk");
  await api(openings+"/dock","DELETE");
  await api(collections,"POST",{ title:"Weather",collectionId:"sky" });
  await api(collections+"/sky","PATCH",{ enabled:false });
  expect((await api(collections+"/sky")).enabled).toBeFalse();
  await api(modules,"POST",{ moduleId:"rain",label:"Rain",collectionId:"sky",toneOverlay:{ mood:"grey" } });
  await api(modules+"/rain","PATCH",{ enabled:true });
  expect((await api(modules)).items[0].enabled).toBeTrue();
  expect((await api(collections+"/sky")).enabled).toBeTrue();
  await api(modules+"/rain","PATCH",{ enabled:false });
  await api(collections+"/sky","DELETE");
  await api(collections+"/sky","GET",undefined,owner,404);
  const story=b+"/story/quests";
  await api(story,"POST",{ id:"trip",title:"Set sail",payload:{ wind:"fair" },discoveredBySeatIds:["scout"] });
  await api(story+"/trip","PATCH",{ title:"The voyage" });
  expect((await api(story)).items[0]).toMatchObject({ id:"trip",title:"The voyage",payload:{ wind:"fair" } });
  const lock=await api(b+"/protected-unknowns","POST",{ subject:"Ghost",forbiddenResolutionClaims:["Captain"] });
  const target=b+"/protected-unknowns/"+lock.lockId;
  expect((await api(target)).status).toBe("locked");
  expect((await api(target,"PATCH",{ status:"released" },owner,409)).error.code).toBe("protected_unknown_locked");
  expect((await api(target,"PATCH",{ status:"released",confirmProtectedUnlock:true })).status).toBe("released");
  const spawn=await api(b+"/gm/spawn","POST",{ kind:"item",canonicalName:"Map",entityId:"map" });
  await api(b+"/gm/undo","POST",{ receiptId:spawn.receiptId });
  expect((await api(b+"/entities")).items).toHaveLength(0);
  expect((await api(b+"/gm/trial","POST",{ notation:"1d6" })).total).toBeGreaterThan(0);
  expect((await api(b+"/gm/advance-clock","POST",{ elapsedMs:123 })).clockEpochMs).toBe(123);
}, testLimitMs);

test("daemon host guidance, tool authorization and D64 revisions share one Pi session",async ()=>{
  const {worldId}=await world();
  const {daemon}=server,host=daemon.hostInstance;
  const {id:sessionId}=(await daemon.catalog.listSessions()).find(s=>s.scope.worldId===worldId)!;
  const roots=await host.get(HostGuidanceContract,{},ctx);
  try {
    const config=await roots.roots({ sessionId },ctx);
    expect(config.shipped).toEndWith("/rp-harness/guidance");
    expect(await roots.overlay({ sessionId },ctx)).toBeDefined();
  } finally { roots.release(); }
  const tools=await host.get(HostToolsContract,{},ctx);
  const client=await openSessionClient(host,sessionId);
  try {
    const names=(await tools.definitions({ sessionId },ctx)).map(d=>d.name);
    for (const name of ["chronicle_search","write_reply","reply_edit","reply_release","picture_draw"]) expect(names).toContain(name);
    const invoke=async (actorId:string,tool:string,args:Record<string,string|string[]|number>)=>{
      const result=await tools.invoke({ actorId,sessionId,conversationId:client.getSnapshot().view.conversation.id,
        callId:crypto.randomUUID(),tool,args },ctx);
      return JSON.parse(result.text!);
    };
    await client.ensureActor({ id:"narrator",standing:true });
    const artifactId="draft";
    const draft=await client.mutateArtifact({ action:"create",artifactId,expectedRevision:0,kind:"ReplyDraft",membrane:{ allowSeats:["lead","narrator"] } });
    const args={ artifactId,part:"start",content:"Morning",beats:["opening"],expectedRevision:draft.artifact!.revision };
    await expect(invoke("character:scout","write_reply",args)).rejects.toThrow();
    const write=await invoke("narrator","write_reply",args);
    const edit=await invoke("lead","reply_edit",{ artifactId,part:"start",patch:"Evening",expectedRevision:write.artifact.revision });
    const released=await invoke("lead","reply_release",{ artifactId,expectedRevision:edit.artifact.revision });
    expect(released.part.metadata.releaseRequested).toBeTrue();
    expect((await client.readArtifact({ id:artifactId }))?.text).toBe("Evening");
  } finally { await client.close(); tools.release(); }
}, testLimitMs);

async function branchSession(path:string,worldId:string,branchId:string) {
  const {rphSessionId}=await api(path+"/chronicle");
  expect(await server.daemon.catalog.getSession(rphSessionId)).toMatchObject({
    kind:"branch",archived:false,scope:{worldId,branchId},
  });
  expect(await server.pg.sql`select 1 from rph_documents where session_id=${rphSessionId}
    and kind='mux.lineage' and key_value='header' and retired_at is null limit 1`).toHaveLength(1);
  return rphSessionId;
}

test("boot provisions a migrated branch once without starting a session worker",async ()=>{
  const worldId="harbor",branchId=worldId+":channel",synthetic=crypto.randomUUID();
  const path="/worlds/"+worldId+"/branches/channel";
  await createWorld(server.pg.sql,{worldId,branchId,title:"Harbor",rphSessionId:synthetic});
  expect(await server.daemon.catalog.getSession(synthetic)).toBeUndefined();
  await server.close();
  server=await start();
  expect((await api("/status")).activeWorkers).toBe(0);
  expect(Object.keys(server.daemon.workers.state())).toHaveLength(0);
  const rphSessionId=await branchSession(path,worldId,branchId);
  expect(rphSessionId).not.toBe(synthetic);
  expect(await api(path+"/turns/send","POST",{expectedHeadSeq:0,rawInput:"The tide turns."}))
    .toMatchObject({turnSeq:1,settlement:"settled"});
  await server.close();
  server=await start();
  expect((await api(path+"/chronicle")).rphSessionId).toBe(rphSessionId);
  expect((await api("/status")).activeWorkers).toBe(0);
},testLimitMs);

test("a saved narrator drives an imported world after restart and reports direct usage on the settled take",async ()=>{
  const {path}=await world(),modelId="local-story",prose="A lantern winked across the water.";
  const bundle=await fetch(server.url+"/api/v1"+path+"/export",{headers:owner});
  expect(bundle.status).toBe(200);
  const {worldId}=await api("/worlds/import","POST",{data:Buffer.from(await bundle.bytes()).toString("base64")});
  const b="/worlds/"+worldId+"/branches/main",sessionId=await branchSession(b,worldId,worldId+":main");
  const requests:unknown[]=[];
  await using provider=Bun.serve({hostname:"127.0.0.1",port:0,async fetch(req) {
    if (req.method!=="POST" || new URL(req.url).pathname!=="/v1/chat/completions") return new Response(null,{status:404});
    const request=await req.json() as {model:string};
    requests.push(request);
    const chunk=(choices:object[],usage?:object)=>"data: "+JSON.stringify({id:"chatcmpl-harbor",
      object:"chat.completion.chunk",created:1,model:request.model,choices,usage})+"\n\n";
    return new Response(chunk([{index:0,delta:{role:"assistant",content:prose},finish_reason:null}])+
      chunk([{index:0,delta:{},finish_reason:"stop"}])+chunk([],{prompt_tokens:23,completion_tokens:7,total_tokens:30})+
      "data: [DONE]\n\n",{headers:{"content-type":"text/event-stream"}});
  }});
  const {id:connectionId}=await api("/connections","POST",{kind:"openai_compatible",label:"Harbor",
    baseUrl:provider.url.origin+"/v1",modelId:"local-default",prices:{[modelId]:{input:2,output:4}}});
  await api("/agents/narrator","PATCH",{connectionId,modelId,enabled:true});
  await server.close();
  server=await start();
  expect((await api(b+"/chronicle")).rphSessionId).toBe(sessionId);
  const models=await server.daemon.hostInstance.get(HostModelsContract,{},ctx);
  try { expect(await models.defaultModel({sessionId},ctx)).toEqual({provider:connectionId,modelId}); }
  finally { models.release(); }
  const turn=await api(b+"/turns/send","POST",{expectedHeadSeq:0,channels:{speech:"Who goes there?"}});
  expect(requests).toHaveLength(1);
  expect(requests).toMatchObject([{model:modelId}]);
  expect(JSON.stringify(requests)).toContain("Who goes there?");
  expect(turn.settlement).toBe("settled");
  expect(turn.beats.at(-1).proseLiteral).toBe(prose);
  const [usage]=(await api("/usage?worldId="+worldId)).items;
  expect(usage).toMatchObject({connectionId,modelId,seatRole:"narrator",lane:"direct",calls:1,billedCalls:1,input:23,output:7});
  expect(usage.costUsd).toBeCloseTo(0.000074,8);
  expect((await api(b+"/turns/1/forensics")).calls).toMatchObject([{seatId:"narrator",seatRole:"narrator",modelId,
    transport:"direct",weightedTokens:30}]);
  await api("/agents/narrator","PATCH",{enabled:false});
  await server.close();
  server=await start();
  const fallbackModels=await server.daemon.hostInstance.get(HostModelsContract,{},ctx);
  try { expect(await fallbackModels.defaultModel({sessionId},ctx)).toEqual({provider:connectionId,modelId:"local-default"}); }
  finally { fallbackModels.release(); }
  expect((await api(b+"/turns/send","POST",{expectedHeadSeq:turn.headSeq,rawInput:"Show yourself."},owner,502)).error.code).toBe("seat_fault");
  await api("/connections/"+connectionId,"DELETE");
},testLimitMs);
