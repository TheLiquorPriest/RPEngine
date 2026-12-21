// CORE §§1, 12.4, API §§12.2–12.4 and UX §§1–3. Real PG 17, HTTP,
// QuickJS and Chrome exercise the same companion and command entry points.
import { createTestServerDatabaseUrl } from "../helpers/pg-v5";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { int, obj, str } from "@earendil-works/pi-schema";
import { ALL_PERMISSIONS, isValidPermission } from "lumiverse-spindle-types";
import manifest from "../../spindle.json";
import { launchChrome } from "../../scripts/proof/browser/chrome";
import { frontendInstallScan, installScan } from "../../scripts/install-scan";
import { assemble } from "../../scripts/build";
import { createRpeV5Server } from "../../src/api/server";
import { createHudClient, type Pairing } from "../../src/studio/hud/proxy";
import { auditHumanCopy } from "../../src/studio/tokens";
import { runLumirpengineCli, runRpeCli, type CliIo } from "../../src/api/cli";
import type { BlueprintBundle } from "../../src/blueprints";

const root = await mkdtemp(join(tmpdir(),"companion-"));
const dataDir = join(root,"server"), uiDir = join(root,"ui");
const dist = join(root,"dist"), buildId = "efab2190";
let stage:Promise<void>|undefined;
const distribution = () => stage ??= assemble(dist,buildId,true);
const ownerKey = crypto.randomUUID();
const binding: Pairing = { worldId:"",branchId:"main",seatId:"pilot",registrationSecret:ownerKey };
let server: Awaited<ReturnType<typeof createRpeV5Server>>;
let branch: string;
const bundle: BlueprintBundle = {
  id:"navigation",title:"Navigation",description:"Follow the coast by lantern light.",semver:"1.0.0",
  defaultGranularity:"detailed",defaultRuleBindingPolicy:"log_and_reconcile",guidanceFragments:[],
  components:[{componentId:"chart",schema:obj({marks:int()})}],relations:[],archetypes:[],hooks:[],
  verbs:[{name:"mark",title:"Mark a crossing",description:"Record the next safe crossing.",audience:"pov_actor",
    approvalPolicy:"auto",inputSchema:obj({entityId:str()}),outputSchema:int(),
    handlerSource:'return {output:3,componentWrites:[{componentId:"chart",entityId:args.entityId,data:{marks:3}}]};'}],
  viewSpecs:[{specId:"passage",title:"Passage",hostSlot:"play.pov.folio",audiences:["pov_actor"],
    nodes:[{type:"KeyValueList",entries:[{label:"Safe crossings",value:0},{label:"Next stop",value:"The eastern inlet"}]},
      { type:"ProgressBar",label:"Lantern oil",current:7,max:10 }],
    bindings:[{componentId:"chart",path:"marks",target:"0.entries.0.value"}]}],
};
async function api(path:string, method="GET", body?:unknown, token=ownerKey, status=200, extra={}) {
  const res = await fetch(server.url + "/api/v1" + path,{method,
    headers:{"content-type":"application/json",authorization:"Bearer " + token,...extra},body:JSON.stringify(body)});
  const value = await res.json();
  expect(res.status,path + " " + JSON.stringify(value.error)).toBe(status);
  return value;
}
beforeAll(async () => {
  await mkdir(uiDir);
  server = await createRpeV5Server({dataDir,uiDir,port:0,databaseUrl:await createTestServerDatabaseUrl(),ownerKey});
  expect(server.pg.pgVersion).toStartWith("17.");
  binding.studioBase = server.url + "/ui/";
  binding.worldId = (await api("/worlds","POST",{title:"The Lantern Coast"})).worldId;
  branch = "/worlds/" + binding.worldId + "/branches/main";
  for (const [placeId,canonicalName] of [["quay","Saltwater Quay"],["hill","North Hill"]])
    await api(branch + "/places","POST",{placeId,canonicalName,public:true});
  for (const [entityId,canonicalName,placeId] of [["pilot","Sabine","quay"],["mate","Secret heir","quay"],
    ["spy","Unseen visitor","quay"],["rider","Distant rider","hill"]])
    await api(branch + "/entities","POST",{kind:"person",entityId,canonicalName,pose:{realityId:"r1",placeId},
      ...entityId === "mate" && {aliases:[{kind:"cover_identity",alias:"Ivo",knownByScope:"named_seats",knownBySeatIds:["pilot"]}]},
      public:entityId === "rider",knownBySeatIds:entityId === "mate" ? ["pilot"] : []});
  await api(branch + "/story/quests","POST",{title:"Hidden instructions",discoveredBySeatIds:["spy"]});
  for (const title of ["Find the missing ferry before the evening tide.",
    "Take the letter to the keeper on the far side of the inlet. Ask which bell the sailors heard.",
    "Return to the boathouse with a fresh chart and a bottle of lamp oil.",
    "Follow the old canal where the silver birches lean across the water and the bridge opens at noon.",
    "Compare the marks on the sea wall with the markings on the lighthouse steps."])
    await api(branch + "/story/quests","POST",{title,discoveredBySeatIds:["pilot"]});
  await api(branch + "/blueprints/navigation/config","PATCH",{bundle});
  await api(branch + "/blueprints/navigation/verbs/mark/invoke","POST",{args:{entityId:"pilot"}});
  // No model target is configured. The recorded player beat still settles
  // through the real turn pipeline before the drawer reads its status.
  const send = join(root,"beat.json");
  await Bun.write(send,JSON.stringify({channels:{action:"Raise the lantern over the water."}}));
  expect(JSON.parse(await lumi(["chronicle","send","--seat","pilot","--input",send])).turnSeq).toBe(1);
},30000);
afterAll(async () => {
  try { await server?.close(); }
  finally { await rm(root,{recursive:true,force:true}); }
},20000);

test("the companion manifest requests only valid Spindle permissions at startup and update", () => {
  const { permissions } = manifest;
  expect(permissions).toEqual(["cors_proxy", "ui_panels"]);
  expect(new Set(permissions).size).toBe(permissions.length);
  for (const permission of permissions) {
    expect(isValidPermission(permission) && ALL_PERMISSIONS.includes(permission), permission).toBeTrue();
  }
  for (const excluded of ["user_storage", "generation", "interceptor", "generation_parameters"]) {
    expect(permissions).not.toContain(excluded);
  }
});

test("Lumiverse accepts the companion bundles and the updater can verify every covered byte", async () => {
  await distribution();
  const text = await readFile(join(dist,"rpe.files.json"),"utf8");
  const statement = JSON.parse(text);
  expect(statement).toMatchObject({schemaVersion:51,build:buildId});
  const paths = [];
  for await (const name of new Bun.Glob("**/*").scan({cwd:dist,dot:true,onlyFiles:true})) {
    if (/^(?:rpe\.js$|update-public\.pem$|(?:guidance|guidance-harness|ui|workers)\/)/.test(name)) paths.push(name);
  }
  expect(Object.keys(statement.files)).toEqual(paths.sort());
  for (const name of paths) {
    expect(name).not.toEndWith(".DS_Store");
    expect(statement.files[name],name).toBe(Bun.SHA256.hash(await readFile(join(dist,name)),"hex"));
  }
  for (const entry of ["backend.js","frontend.js","widget.js"]) {
    const code = await readFile(join(dist,entry),"utf8");
    if (entry==="backend.js") expect(code).toContain(Bun.SHA256.hash(text,"hex"));
    expect((entry==="backend.js" ? installScan : frontendInstallScan)(code),entry).toEqual([]);
  }
},30000);

test("HUD reads only the paired point of view and settled scene over HTTP",async () => {
  const {studioBase,...input} = binding;
  await api("/hud/pair","POST",{registrationSecret:"wrong"},ownerKey,401);
  await api("/hud/pair","POST",{registrationSecret:ownerKey,worldId:binding.worldId},ownerKey,422);
  const pair = await api("/hud/pair","POST",input);
  expect(pair.principalKind).toBe("hud_companion");
  const t = pair.token;
  expect(await api("/auth/session","GET",undefined,t)).toMatchObject({veilPolicy:"down",seatId:"pilot"});
  for (const path of ["/worlds","/runtime/resources",branch + "/story/quests",branch + "/entities",
    "/hud/state?worldId=other","/hud/cast?branchId=other"]) await api(path,"GET",undefined,t,403);
  await api("/hud/state","GET",undefined,t,403,{"x-rpe-veil":"open"});
  await api("/hud/assistant/ask","POST",{question:"Where?",worldId:"other"},t,403);
  await api("/hud/assistant/ask","POST",{question:"Where?",expectedHeadSeq:0},t,409);
  await api("/hud/assistant/ask","POST",{question:"Where?"},ownerKey,403);
  const state = await api("/hud/state","GET",undefined,t);
  expect(state.studioUrl).toBe("#/w/" + binding.worldId + "/b/main/play");
  expect(state.live).toMatchObject({turnSeq:1,phaseB1Status:"settled",phaseB2Status:"settled"});
  expect(state.quests.items).toHaveLength(5);
  expect(state.folio[0].viewSpec.nodes[0].entries[0].value).toBe(3);
  const cast = await api("/hud/cast","GET",undefined,t);
  expect(cast).toMatchObject({place:"Saltwater Quay",items:[{name:"Ivo"},{name:"Sabine"}]});
  const question = "Who is here and what are my quests?";
  const reply = await api("/hud/assistant/ask","POST",{question},t);
  expect(reply.answer).toContain("Ivo");
  expect(JSON.stringify([state,cast,reply])).not.toMatch(/Hidden instructions|Unseen visitor|Distant rider|Secret heir/);
  const client = createHudClient(server.url, fetch);
  const scene = await client.read(binding);
  expect(scene.studioUrl).toBe(studioBase + state.studioUrl + "?turn=" + state.headSeq);
  expect((await client.ask(question,scene.headSeq,scene.studioUrl)).answer).toBe(reply.answer);
  const minimal = createHudClient(server.url,async (url,opts) => url.includes("/cast?") ?
    new Response(null,{status:404}) : fetch(url,opts),binding);
  expect(await minimal.read()).toMatchObject({studioUrl:scene.studioUrl,quests:state.quests,cast:state.cast});
  for (const path of ["/hud/state","/hud/cast"]) {
    const timings:number[] = [];
    for (let i = 0; i < 15; i++) {
      const start = performance.now();
      await api(path,"GET",undefined,t);
      timings.push(performance.now() - start);
    }
    const median = timings.sort((a,b) => a - b)[7];
    console.info(path + " median " + median.toFixed(2) + " ms");
    expect(median).toBeLessThan(5);
  }
},15000);

test("Chronicle keeps veiled names, whispers, trials and attachment bindings within each audience",async()=>{
  const view=(seat:string)=>({"x-rpe-veil":"down","x-rpe-step-into-seat":seat});
  const read=(seat?:string)=>api(branch+"/chronicle","GET",undefined,ownerKey,200,seat ? view(seat) : {});
  const open=await read(),pilot=await read("pilot");
  expect(open.rphSessionId).toBeString();
  expect(open.scene.draft?.locked).toBeTrue();
  expect(pilot.rphSessionId).toBeUndefined();
  expect(pilot.scene.draft).toMatchObject({locked:true,outline:[],amendments:[],obligations:[]});
  expect(pilot.scene.draft.parts.every((p:any)=>p.status==="released" && p.membraneAcl===undefined)).toBeTrue();
  expect(pilot.scene.onStage.map((p:any)=>p.displayName)).toEqual(["Sabine","Ivo"]);
  expect(pilot.items[0].takes[0].takeId).toBe(pilot.items[0].activeTakeId);
  const body="Meet after sunset.";
  await api(branch+"/whispers","POST",{recipientSeatId:"mate",body},ownerKey,200,view("pilot"));
  for (const seat of ["pilot","mate"]) expect((await read(seat)).scene.lines.find((l:any)=>l.private)).toMatchObject({text:body});
  expect(JSON.stringify(await read("spy"))).not.toContain(body);
  const trial=await api(branch+"/gm/trial","POST",{notation:"1d6"});
  expect((await read()).gmEdits[0].receiptId).toBe(trial.receiptId);
  expect((await read("pilot")).scene.lines.find((l:any)=>l.trial).trial.total).toBe(trial.total);
  const png=Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=","base64");
  const form=new FormData();
  form.set("file",new File([png],"map.png",{type:"image/png"}));
  form.set("targetKind","chat_attachment");
  form.set("targetId","chart");
  form.set("membraneVisibility",JSON.stringify({allowSeatIds:["pilot"]}));
  form.set("expectedHeadSeq",String(trial.headSeq));
  for (const data of [form,new Blob([png],{type:"application/octet-stream"})]) {
    const result=await fetch(server.url+"/api/v1"+branch+"/media",{method:"POST",body:data,
      headers:{authorization:"Bearer "+ownerKey,...view("pilot")}});
    const answer=await result.json();
    expect(result.status,JSON.stringify(answer)).toBe(200);
    expect(answer.mediaSha256).toHaveLength(64);
  }
},15000);

function capture(env:Record<string,string>, stdin?: CliIo["stdin"]) {
  let out = "", error = "";
  const io:CliIo = {env,stdin,stdout:text => {out += text;},stderr:text => {error += text;}};
  return {io,out:() => out,error:() => error};
}
async function admin(args:string[], expected=0, dir=dataDir, online=false, databaseUrl=dir===dataDir ? server.pg.connectionUrl : "") {
  const c = capture({RPE_DATA:dir,...databaseUrl && {DATABASE_URL:databaseUrl},...online && {RPE_URL:server.url,RPE_TOKEN:ownerKey}});
  const code = await runRpeCli(args,c.io);
  expect(code,args.join(" ") + " " + c.error() + (code ? c.out() : "")).toBe(expected);
  return c.out();
}
test("rpe selects the data folder, protects grants and keys and reports live PG and schema health",async () => {
  expect(await admin(["--version"])).toStartWith("rpe ");
  expect(await admin(["help"])).toContain("switches");
  for (const args of [["serve","--port","-3"],["up","--port","66000"],["allow","--list","--recovery"],
    ["deny"],["allow","unknown"],["key","revoke"],["update","--channel","edge"],["restore"],["down","--json"],["unknown"]])
    await admin(args,2);
  const folder = join(root,"admin");
  const key = JSON.parse(await admin(["key","create","--data",folder]));
  const list = await admin(["key","list"],0,folder);
  expect(list).toContain(key.id);
  expect(list).not.toContain(key.key);
  expect(await Bun.file(join(folder,"owner-keys.json")).text()).not.toContain(key.key);
  await admin(["key","revoke",key.id],0,folder);
  expect(await admin(["key","list"],0,folder)).not.toContain(key.id);
  await admin(["allow","mcp-command","local"],0,folder);
  await admin(["allow","--recovery"],0,folder);
  expect(JSON.parse(await admin(["switches"],0,folder)).grants).toHaveLength(2);
  await admin(["deny","mcp-command"],0,folder);
  expect(await admin(["allow","--list"],0,folder)).not.toContain("local");
  for (const name of ["owner-keys.json","owner-key.txt","consents.json"])
    expect((await stat(join(folder,name))).mode & 0o777).toBe(0o600);
  expect(JSON.parse(await admin(["status","--json"],0,dataDir,true))).toMatchObject({ready:true,storage:{status:"healthy"}});
  const check = JSON.parse(await admin(["check","--json"]));
  expect(check.storage).toMatchObject({schema:"rpe_v5",missing:[]});
  expect(check.workers.digests["quickjs.wasm"]).toHaveLength(64);
  expect(await admin(["migrate"])).toContain("automatically");
  const update=capture({RPE_DATA:folder});
  for (const channel of ["alpha","beta"]) {
    if (channel==="beta") await writeFile(join(folder,"config.json"),JSON.stringify({update:{channel}}));
    expect(await runRpeCli(["update","--check"],{...update.io,update:async q=>({channel:q.channel})})).toBe(0);
    expect(update.out()).toContain('"channel": "'+channel+'"');
  }
  await writeFile(join(folder,"config.json"),"bad json");
  expect(JSON.parse(await admin(["check","--json"],1,folder)).ok).toBeFalse();
},15000);

test("offline backups reproduce bytes and reject damaged archives before replacing files", async () => {
  const dir = join(root,"offline"), first = join(root,"a.rpe-backup"), second = join(root,"b.rpe-backup");
  await mkdir(join(dir,"files"),{recursive:true});
  const file = join(dir,"files","map");
  await writeFile(file,"sail ⛵".repeat(50000));
  const databaseUrl = await createTestServerDatabaseUrl();
  const offline = (args:string[], expected=0) => admin(args,expected,dir,false,databaseUrl);
  await offline(["allow","code-mode"]);
  for (const out of [first,second]) await offline(["backup","--out",out]);
  const bytes = await readFile(first);
  expect(bytes.equals(await readFile(second))).toBeTrue();
  bytes[0] ^= 17;
  await writeFile(second,bytes);
  await writeFile(file,"retained");
  await offline(["restore",second],1);
  expect(await readFile(file,"utf8")).toBe("retained");
  await offline(["restore",first]);
  expect((await readFile(file,"utf8")).length).toBe("sail ⛵".length * 50000);
  await admin(["backup","--out",second],1);
},30000);

async function lumi(args:string[], expected=0, stdin?:string) {
  const c = capture({RPE_URL:server.url,RPE_TOKEN:ownerKey,RPE_WORLD:binding.worldId},stdin);
  const code = await runLumirpengineCli(args,c.io);
  expect(code,args.join(" ") + " " + c.error()).toBe(expected);
  return c.out();
}
test("companion CLI reads Studio, runs assertions and rejects malformed QuickJS and panels offline",async () => {
  expect(JSON.parse(await lumi(["status","--json"])).ready).toBeTrue();
  expect(await lumi(["worlds"])).toContain("Lantern Coast");
  expect(await lumi(["world","list"])).toContain(binding.worldId);
  expect(JSON.parse(await lumi(["chronicle","read"])).items).toBeArray();
  expect(JSON.parse(await lumi(["search","ferry","--seat","pilot"])).items).toBeArray();
  await lumi(["wiki","put","signal","--title","Signal flags"],0,"A white pennant means morning.");
  expect(await lumi(["wiki","get","signal"])).toContain("white pennant");
  await lumi(["wiki","put","signal","A red pennant means dusk."]);
  expect(await lumi(["wiki","get","signal"])).toContain("red pennant");
  expect(JSON.parse(await lumi(["wiki","simulate-activation","Signal flags"])).activated).toBeArray();
  const file = join(root,"scenario.json");
  const steps = [{path:"/status",expect:{ready:true}}];
  await Bun.write(file,JSON.stringify({steps}));
  expect(JSON.parse(await lumi(["playtest",file])).passed).toBe(1);
  await Bun.write(file,JSON.stringify(bundle));
  expect(JSON.parse(await lumi(["blueprint","validate",file])).valid).toBeTrue();
  await Bun.write(file,JSON.stringify({...bundle,guestSource:"function broken( "}));
  await lumi(["blueprint","validate",file],3);
  await Bun.write(file,JSON.stringify({hostSlot:"play.pov.folio",nodes:[{type:"Unrecognized"}]}));
  await lumi(["blueprint","validate",file],3);
  const verbs = [{blueprintId:"navigation",verb:"mark",audience:"pov_actor",args:{entityId:"pilot"}}];
  const trial = {ticks:[{clockAdvanceMs:42,verbs}],expect:{ticks:[{clockMs:42,outcomes:[{output:3}]}]}};
  const entities = [{entityId:"pilot",kind:"person",canonicalName:"Sabine",aliases:[],aliveOrIntact:true,
    standing:"established",createdAtTurnSeq:1,pronouns:{subj:"she",obj:"her",poss:"her",refl:"herself"}}];
  await Bun.write(file,JSON.stringify({bundle,entities,tests:[trial]}));
  expect(JSON.parse(await lumi(["blueprint","test",file])).runs[0].canonUntouched).toBeTrue();
},30000);

test("MCP carries a scoped session from initialize through tools/list and tools/call in both encodings",async () => {
  const grant = await api("/integrations/mcp-grants","POST",{worldId:binding.worldId,seatId:binding.seatId,
    seatRole:"Principal Character",label:"Pilot",writePolicy:"read_only"});
  const messages = [
    {method:"initialize",id:1,params:{protocolVersion:"2025-11-25",capabilities:{},clientInfo:{name:"Tide ☀",version:"1"}}},
    {method:"notifications/initialized",params:{}},
    {method:"tools/list",id:2,params:{}},
    {method:"tools/call",id:3,params:{name:"rph_bootstrap",arguments:{}}},
  ];
  for (const framed of [true,false]) {
    const packets = messages.map(item => {
      const json = JSON.stringify({jsonrpc:"2.0",...item});
      return framed ? "Content-Length: " + Buffer.byteLength(json) + "\r\n\r\n" + json : json + "\n";
    });
    async function* input() {
      const bytes = Buffer.from(packets.join(""));
      for (let i = 0; i < bytes.length; i += 7) yield bytes.subarray(i,i + 7);
    }
    const env = {RPE_URL:server.url,RPE_TOKEN:grant.token};
    let output: string;
    if (framed) {
      const c = capture(env,input());
      const code = await runLumirpengineCli(["mcp"],c.io);
      expect(code,c.error()).toBe(0);
      output = c.out();
    } else {
      const cli = resolve(import.meta.dir,"../../src/api/cli/lumirpengine-cli.ts");
      const processHandle = Bun.spawn([process.execPath,cli,"mcp"],{env:{...process.env,...env},
        stdin:Buffer.from(packets.join("")),stdout:"pipe",stderr:"pipe"});
      const [code,out,error] = await Promise.all([processHandle.exited,new Response(processHandle.stdout).text(),
        new Response(processHandle.stderr).text()]);
      expect(code,error).toBe(0);
      output = out;
    }
    const responses = framed ? output.split(/Content-Length: \d+\r\n\r\n/).slice(1) : output.trim().split("\n");
    const replies = responses.map(s => JSON.parse(s));
    expect(replies.map(r => r.id)).toEqual([1,2,3]);
    expect(replies[0].result.protocolVersion).toBe("2025-11-25");
    expect(replies[1].result.tools.map((t:{name:string}) => t.name)).toContain("rph_bootstrap");
    expect(replies[2].result.structuredContent).toMatchObject({worldId:binding.worldId,seatRole:"Principal Character"});
    expect(output).not.toContain(grant.token);
  }
},15000);

test("the drawer and widget share the paired story in Chrome, including reload and reconnection",async () => {
  await distribution();
  const hash = Bun.SHA256.hash(await readFile(join(dist,"rpe.files.json")),"hex");
  const entry = resolve(import.meta.dir,"hud-browser.ts");
  const build = await Bun.build({entrypoints:[entry],target:"browser",format:"iife",files:{[entry]:`
    import {setup} from "../../src/studio/hud/frontend";
    const replies = new Set(), listeners = new Set();
    window.messageIds = [];
    const tab = {open:true,tabId:"story"};
    const drawer = document.querySelector("#drawer"), widget = document.querySelector("#widget");
    function toggle(open) {
      drawer.hidden = !open;
      tab.open = open;
      listeners.forEach(callback => callback(tab));
    }
    let receive;
    const reg = {base:location.origin,key:${JSON.stringify(ownerKey)},relay:"relay",connections:["story"]};
    const manual = !window.pairing && !window.legacy;
    window.requests = [];
    window.register = () => receive({rpe:"register",registration:reg},"other","relay");
    window.spindle = {
      enclave:{async get(){return window.pairing && JSON.stringify(window.pairing);}},
      userStorage:{
        async getJson(path,{userId}) {return manual ? null : reg;},
        async setJson(path,value,{userId}) {window.saved={path,userId,confirmed:value.confirmed,match:value.key===reg.key};}
      },
      onFrontendMessage(fn) { receive = fn; return () => { receive = undefined; }; },
      sendToFrontend(reply,userId,scope) {
        if (reply.rpe) window.registered={reply,userId,scope};
        replies.forEach(fn => fn(reply));
      },
      async cors(url,options) {
        const {pathname,origin} = new URL(url), {headers,method,body} = options;
        if (origin!==(manual ? "http://127.0.0.1:7891" : location.origin)) throw Error("Incorrect custom port");
        if (window.legacy) {
          const path = pathname.slice(7), user = headers["x-rpe-user"];
          const json = (value,status=200)=>({status,body:JSON.stringify(value)});
          if (path.startsWith("/ext/") && (headers.authorization!=="Bearer "+reg.key || !user || method!=="POST"))
            return json({},401);
          window.requests.push({path,user,data:body && path.startsWith("/ext/") ? JSON.parse(body) : undefined});
          if (path==="/ext/confirm") return json({rpe:"confirmed",user,relay:"relay"});
          if (path==="/ext/arrived") {
            if (user==="reader" && window.requests.filter(r=>r.path===path).length===1)
              return json({taken:false,user,hash:JSON.parse(body).hash,retryAfterMs:1},409);
            return json({taken:true});
          }
          if (path==="/status" && method==="GET") return json({name:"rpe",version:"abcde123"});
          if (path==="/ext/start") return json({build:"abcde123",token:"page"});
          if (path===(window.shipped ? "/update" : "/status/builds/restart") && method==="POST" && headers.authorization==="Bearer page")
            return json({restart:"by hand"});
          return json({},404);
        }
        if (pathname.endsWith("/hud/pair") && !window.pairing) {
          const input=JSON.parse(body);
          window.automatic = input.worldId==="" && input.branchId==="" && input.registrationSecret===reg.key;
        }
        const response = await fetch(manual ? url.replace(origin,location.origin) : url,options);
        return {status:response.status,body:await response.text()};
      },
      ui:{closeDrawer:() => toggle(false)}
    };
    const {teardown:dispose} = require(${JSON.stringify(join(dist,"backend.js"))});
    const unmount = setup({
      sendToBackend(msg) { window.messageIds.push(msg.id); receive(msg,"reader","browser"); },
      onBackendMessage(fn) {replies.add(fn);return () => replies.delete(fn);},
      ui:{
        events:{getDrawerState:() => tab,onDrawerChange(fn) {listeners.add(fn);return () => listeners.delete(fn);}},
        registerDrawerTab() {return {root:drawer,tabId:"story",activate:() => toggle(true),destroy:() => drawer.remove()};},
        createFloatWidget() {return {root:widget,destroy:() => widget.remove()};}
      }
    });
    window.hud = drawer.shadowRoot;
    window.badge = widget.shadowRoot;
    window.dispose = () => {unmount(); dispose();};
  `}});
  expect(build.success,build.logs.join("\n")).toBeTrue();
  await writeFile(join(uiDir,"index.html"),'<!doctype html><style>body{margin:0}#drawer{width:356px;max-width:100%;height:calc(100dvh - 52px);overflow:auto}#widget{width:300px}</style><div id="drawer"></div><div id="widget"></div>');
  const chrome = await launchChrome();
  try {
    const {cdp} = chrome;
    const {targetId} = await cdp.send<{targetId:string}>("Target.createTarget",{url:"about:blank"});
    const {sessionId} = await cdp.send<{sessionId:string}>("Target.attachToTarget",{targetId,flatten:true});
    const send = (method:string,params={}) => cdp.send(method,params,sessionId);
    async function evaluate<T>(expression:string) {
      const reply = await cdp.send<{result:{value:T};exceptionDetails?:object}>("Runtime.evaluate",
        {expression,awaitPromise:true,returnByValue:true},sessionId);
      expect(reply.exceptionDetails,JSON.stringify(reply.exceptionDetails)).toBeUndefined();
      return reply.result.value;
    }
    async function until(expression:string) {
      expect(await evaluate(`new Promise(done => {
        const start=performance.now();
        function check(){ if (${expression}) done(true);
          else if(performance.now()-start>5000) done(false); else requestAnimationFrame(check); }
        check();
      })`),expression).toBeTrue();
    }
    async function screenshot(name:string) {
      if (!process.env.RPE_HUD_SCREENSHOTS) return;
      const {data} = await cdp.send<{data:string}>("Page.captureScreenshot",{format:"png"},sessionId);
      await writeFile(join(process.env.RPE_HUD_SCREENSHOTS,name+".png"),Buffer.from(data,"base64"));
    }
    async function load(reload=false, automatic=true, legacy=false, pairing=binding) {
      const {promise,resolve} = Promise.withResolvers<void>();
      const off = cdp.on("Page.loadEventFired",(_,id) => {if(id === sessionId) resolve();});
      await (reload ? send("Page.reload") : send("Page.navigate",{url:server.url+"/ui/"}));
      await promise;
      off();
      await evaluate("window.legacy=" + legacy + "; window.pairing=" + JSON.stringify(automatic ? pairing : null) + ";\n" +
        await build.outputs[0].text() + "\ntrue");
      if (legacy) return until('hud.querySelector("h2")?.textContent==="Finish updating RPE"');
      if (!automatic) {
        await until('hud.querySelector("input[name=key]")');
        await screenshot("pair");
        await evaluate(`hud.querySelector("[name=address]").value=${JSON.stringify(url)};
          hud.querySelector("[name=key]").value=${JSON.stringify(ownerKey)};
          hud.querySelector("form button").click()`);
      }
      await until('hud.querySelector("h1") && badge.querySelector("a")');
    }
    await send("Page.enable");
    await send("Network.enable");
    await send("Emulation.setTouchEmulationEnabled",{enabled:true});
    const url = (await createHudClient(server.url,fetch,binding).read()).studioUrl;
    const playHref = url.split("?")[0];
    await load();
    const frame = "new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))";
    const screens = [[1280,800,2],[768,1024,2],[440,956,3],[356,800,2]];
    for (const [width,height,deviceScaleFactor] of screens) {
      await send("Emulation.setDeviceMetricsOverride",{width,height,deviceScaleFactor,mobile:false});
      await send("Emulation.setEmulatedMedia",{features:[{name:"prefers-color-scheme",value:width===356 ? "dark" : "light"}]});
      await evaluate(frame);
      const text = await evaluate<string>('hud.querySelector("main").innerText + badge.querySelector("aside").innerText');
      expect(await evaluate('hud.querySelector("h1").textContent')).toBe("Saltwater Quay");
      expect(text).toContain("Safe crossings");
      expect(text).toContain("Open Full Studio ↗");
      expect(text).not.toContain("Unseen visitor");
      expect(auditHumanCopy(text)).toEqual([]);
      expect(await evaluate('hud.querySelector("header").offsetHeight')).toBeLessThanOrEqual(44);
      expect(await evaluate('[hud,badge].map(root => root.querySelector("a").href)')).toEqual([playHref,playHref]);
      expect(await evaluate('[...hud.querySelectorAll("nav button")].map(b => b.innerText)')).toEqual(["Now","Live","Assistant"]);
      expect(await evaluate('drawer.scrollWidth')).toBe(356);
      expect(await evaluate('widget.scrollWidth')).toBe(300);
      expect(await evaluate(`[hud,badge].flatMap(r => [...r.querySelectorAll("a,button,summary,input,textarea")])
        .filter(e => e.offsetWidth && (e.offsetHeight<44 || e.offsetWidth<44)).map(e => e.textContent)`)).toEqual([]);
      await screenshot("now-"+width);
    }
    await evaluate("drawer.scrollTop = drawer.scrollHeight");
    await evaluate(frame);
    expect(await evaluate("drawer.scrollTop")).toBeGreaterThan(0);
    await screenshot("journal");
    await evaluate('drawer.scrollTop=0; hud.querySelectorAll("nav button")[1].click()');
    await until('hud.querySelector("main").innerText.includes("Idle")');
    expect(await evaluate('hud.querySelector("main").innerText')).toContain("Turn 1");
    await screenshot("live");
    await evaluate('hud.querySelectorAll("nav button")[2].click()');
    await evaluate(frame);
    await evaluate('hud.querySelector("textarea").focus()');
    await send("Input.insertText",{text:"Who is here?"});
    await send("Input.dispatchKeyEvent",{type:"keyDown",key:"Enter",code:"Enter",text:"\r",windowsVirtualKeyCode:13});
    expect(await evaluate('hud.querySelector("textarea").value')).toBe("Who is here?\n");
    expect(await evaluate('!!hud.querySelector(".hud-reply")')).toBeFalse();
    await evaluate('hud.querySelector("form button").click()');
    await until('hud.querySelector(".hud-reply")?.innerText.includes("Ivo")');
    await screenshot("assistant");
    await evaluate('badge.querySelector("button").click()');
    await until("drawer.hidden");
    await evaluate('badge.querySelector("button").click()');
    await until("!drawer.hidden");
    const ids = await evaluate<string[]>("window.messageIds");
    expect(ids.length).toBeGreaterThan(1);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.every(id => /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id))).toBeTrue();
    await load(true,false);
    const network = (offline:boolean) => send("Network.emulateNetworkConditions",
      {offline,latency:0,downloadThroughput:-1,uploadThroughput:-1});
    await network(true);
    await evaluate('hud.querySelector("footer button").click()');
    await until('hud.querySelector(".offline")');
    await screenshot("offline");
    await network(false);
    await until('hud.querySelector(".relay")');
    await load(true,false,true);
    await until('requests.filter(r=>r.path==="/ext/arrived").length===2');
    expect(await evaluate('requests.filter(r=>r.path==="/ext/arrived").map(r=>r.data)')).toEqual([{hash},{hash}]);
    await evaluate("register()");
    await until('window.registered && requests.some(r=>r.path==="/ext/arrived" && r.user==="other")');
    expect(await evaluate("saved")).toEqual({path:"rpe/registration.json",userId:"other",confirmed:true,match:true});
    expect(await evaluate("registered")).toEqual({reply:{rpe:"registered",missing:[],build:buildId},
      userId:"other",scope:{frontendSessionId:"relay"}});
    expect(await evaluate('requests.filter(r=>r.user==="other")')).toEqual([
      {path:"/ext/confirm",user:"other",data:{relay:"relay",connections:["story"]}},
      {path:"/ext/arrived",user:"other",data:{hash}}]);
    for (const [width,height,deviceScaleFactor] of screens) {
      await send("Emulation.setDeviceMetricsOverride",{width,height,deviceScaleFactor,mobile:false});
      await send("Emulation.setEmulatedMedia",{features:[{name:"prefers-color-scheme",value:width===356 ? "dark" : "light"}]});
      await evaluate(frame);
      await screenshot("skew-"+width);
    }
    expect(await evaluate('hud.querySelector("button").textContent')).toBe("Update now");
    await evaluate('hud.querySelector("button").click()');
    await until('hud.querySelector("p[role=status]")?.textContent.includes("RPE was started by hand — run rpe-restart to switch builds")');
    expect(await evaluate("requests.slice(-2).map(r=>r.path)")).toEqual(["/ext/start","/status/builds/restart"]);
    await screenshot("manual");
    await evaluate('window.shipped=true; hud.querySelector("button").click()');
    await until('requests.at(-1).path==="/update"');
    expect(await evaluate("requests.slice(-3).map(r=>r.path)")).toEqual(["/ext/start","/status/builds/restart","/update"]);
    await evaluate('window.legacy=false; window.dispatchEvent(new Event("online"));true');
    await until('window.automatic && hud.querySelector(".relay") && badge.querySelector("a")');
    expect(await evaluate('badge.querySelector("a").href')).toEqual(playHref);
    await evaluate("dispose()");
    const {worldId} = await api("/worlds","POST",{title:"Quiet shore"});
    const {sql} = server.pg;
    for (const [label,branchLabel,worldTitle,expected] of [
      ["r1","The crossing","Quiet shore","The crossing"], ["r2","r1","r2","Current scene"],
      ["Main timeline","r2","Quiet shore","Quiet shore"], ["Sunset","The crossing","Quiet shore","Sunset"],
    ]) {
      await sql`update rpe_v5.rpe_reality set label=${label} where world_id=${worldId}`;
      await sql`update rpe_v5.rpe_branch set label=${branchLabel} where world_id=${worldId}`;
      await sql`update rpe_v5.rpe_world set title=${worldTitle} where world_id=${worldId}`;
      await load(true,true,false,{...binding,worldId,seatId:undefined});
      expect(await evaluate('hud.querySelector("h1").textContent')).toBe(expected);
      expect(await evaluate<string>('hud.querySelector("header strong").title')).not.toMatch(/\br\d+\b/);
      if (label==="r2") await screenshot("fallback");
      await evaluate("dispose()");
    }
  } finally { await chrome.close(); }
},30000);
