// CORE §§7.3,12,14.2, API §§11.8,12.2, CONTRACT §§4,6. Exercise the HTTP
// boundary on PostgreSQL 17 with a loopback provider and a real ACP process.
import { createTestServerDatabaseUrl } from "../helpers/pg-v5";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { McpClient, StreamableHttpTransport } from "@earendil-works/pi-mcp";
import { createRegistry, defineExtension, defineTask, Harness } from "@earendil-works/pi-durable";
import { bindLineage, createChannel, initSessionLineage, registerSeat, waitForMessages, MuxBarrierDocFamily, SeatFaultSignal, type SeatFaultRecord } from "pi-multiplex";
import { builtinProviders, createCredentialStore, createRphModels, getSupportedThinkingLevels, openPostgresStorage } from "rp-harness";
import { createRpeV5Server } from "../../src/api";
import { connectionsAcpRoutes, ensureAcpSchema, mountAcpSeat, preserveRefusal, requireAcpRole, resolveConnectionModel } from "../../src/api/acp";
import { connection } from "../../src/api/acp/connections";
import { routes } from "../../src/api/server/operations";
import { createProviders } from "../../src/api/server/providers";
import type { Context } from "../../src/api/server/wire";
import type { DraftHost } from "../../src/pipeline/phase-a/draft";

const dataDir=await mkdtemp(join(tmpdir(),"links-"));
const ownerKey=crypto.randomUUID(),apiKey=crypto.randomUUID(),access=crypto.randomUUID(),refresh=crypto.randomUUID();
const secrets=join(dataDir,"secrets.json");
const log:string[]=[];
const localFetch=fetch;
let app:Awaited<ReturnType<typeof createRpeV5Server>>;
let context:Context;
// The operations registry is composed separately from these route definitions.
const extra=connectionsAcpRoutes.filter(r=>!routes.some(t=>t.path===r.path && t.method===r.method));
beforeAll(async()=>{
  routes.push(...extra);
  app=await createRpeV5Server({dataDir,databaseUrl:await createTestServerDatabaseUrl(),port:0,ownerKey,log:line=>log.push(line)});
  const {sql,connectionUrl}=app.pg;
  expect(app.pg.pgVersion).toStartWith("17.");
  await ensureAcpSchema(sql);
  context={sql,connectionUrl,supervisor:app.supervisor,params:{},w:"",b:"",signal:new AbortController().signal,
    viewer:{authenticated:true,principalKind:"owner",veilPolicy:"open",allowedPostures:["system"]},
    owner:{dataDir,daemon:app.daemon,kernel:app.supervisor,providers:await createProviders()}};
},30000);
afterAll(async()=>{
  for (const row of extra) routes.splice(routes.indexOf(row),1);
  try {await app?.close();privateOnly(log);}
  finally {await rm(dataDir,{recursive:true,force:true});}
},30000);

function privateOnly(body:unknown) {
  for (const token of [apiKey,access,refresh]) expect(JSON.stringify(body)).not.toContain(token);
}
async function api(path:string,method="GET",data?:unknown,status=200,token=ownerKey) {
  const r=await localFetch(app.url+"/api/v1"+path,{method,headers:{authorization:"Bearer "+token,
    "content-type":"application/json"},body:JSON.stringify(data)});
  const body=await r.json() as any;
  privateOnly(body);
  expect(r.status,path+" "+JSON.stringify(body.error)+" "+log.slice(-1)).toBe(status);
  return body;
}
async function consent(capability:string,fingerprint:string) {
  await writeFile(join(dataDir,"consents.json"),JSON.stringify({version:1,grants:[{capability,fingerprint,grantedAt:Date.now()}]}),
    {mode:0o600});
}
const saved=async()=>JSON.parse(await readFile(secrets,"utf8"));

test("private credentials, catalog effort and partial rates survive live discovery, format and D61 refusal",async()=>{
  let reply="<reply>ready</reply>";
  const provider=Bun.serve({port:0,hostname:"127.0.0.1",async fetch(req) {
    if (req.method==="GET" && req.headers.get("authorization")==="Bearer "+apiKey)
      return Response.json({data:[{id:"gpt-5.4",cost:{output:12},input:["text","audio","video","image"]},{id:apiKey}]});
    if (!req.url.endsWith("/chat/completions") || req.headers.has("authorization")) return new Response(null,{status:403});
    const {model}=await req.json() as {model:string};
    if (!reply) return Response.json({error:{type:"content_policy",message:"content policy violation",code:"content_filter"}},{status:400});
    const send=(delta:object,finish_reason:string|null)=>"data: "+JSON.stringify({id:"chatcmpl-ready",created:12345,model,
      object:"chat.completion.chunk",choices:[{index:0,delta,finish_reason}]})+"\n\n";
    return new Response(send({role:"assistant",content:reply},null)+send({},"stop")+"data: [DONE]\n\n",
      {headers:{"content-type":"text/event-stream"}});
  }});
  try {
    const baseUrl=provider.url.origin+"/v1",modelId="gpt-5.4";
    const [cloud,local,bedrock]=await Promise.all([
      api("/connections","POST",{kind:"api_key",label:"Cloud",provider:"openai",modelId,baseUrl,apiKey,pricing:{input:7}}),
      api("/connections","POST",{kind:"openai_compatible",label:"Loopback",modelId:"test",baseUrl}),
      api("/connections","POST",{kind:"bedrock",label:"Bedrock",env:{AWS_REGION:"us-west-2",AWS_ACCESS_KEY_ID:access,AWS_SECRET_ACCESS_KEY:refresh}}),
    ]);
    const path="/connections/"+cloud.id,path2="/connections/"+local.id;
    expect((await stat(secrets)).mode & 0o777).toBe(0o600);
    const stored=(await saved()).connections;
    expect(stored[cloud.id].credential.key).toBe(apiKey);
    expect(stored[bedrock.id].credential.env.AWS_SECRET_ACCESS_KEY).toBe(refresh);
    expect((await api("/connections")).map((r:any)=>r.id)).toContain(cloud.id);
    expect((await api(path)).label).toBe("Cloud");
    const receipt=await preserveRefusal(context,await connection(context,cloud.id),modelId,
      {headers:{authorization:"Bearer "+apiKey},messages:[{content:"Provider "+apiKey}],api_key:apiKey});
    const preserved=(await api("/connections/refused-requests/"+receipt)).preservedRequest;
    expect(preserved).toEqual({messages:[{content:"Provider [redacted]"}]});
    await api(path,"PATCH",{baseUrl:baseUrl+"/changed"},422);
    await api(path,"PATCH",{access_token:access},422);
    expect((await api(path,"PATCH",{audioMode:"off"})).audioMode).toBe("off");
    const first=await api("/connections/"+bedrock.id+"/models?limit=1&live=false");
    const aws=await resolveConnectionModel(context,bedrock.id,first.models[0].id);
    expect(aws.auth?.kind).toBe("env");
    expect((await api("/connections/"+bedrock.id+"/models?limit=1&live=false&cursor="+encodeURIComponent(first.nextCursor)))
      .models[0].id).not.toBe(first.models[0].id);
    const models=createRphModels({credentials:createCredentialStore()});
    models.setProvider(builtinProviders().find(p=>p.id==="openai")!);
    const model=models.getModel("openai",modelId)!;
    const live=await api(path+"/models");
    expect(live.liveUnavailable).toBeFalse();
    expect(live.models.find((m:any)=>m.id===modelId)).toMatchObject({efforts:getSupportedThinkingLevels(model),
      pricing:{...model.cost,input:7,output:12},limits:{contextWindow:model.contextWindow,maxOutputTokens:model.maxTokens,
        supportsAudio:true,supportsVideo:true,supportsImages:true}});
    const catalog=await api("/connections/models","POST",{connectionId:cloud.id,live:false});
    expect(catalog.models.find((m:any)=>m.id===modelId).cost).toEqual({...model.cost,input:7});
    expect((await api(path2+"/test","POST",{})).connected).toBeTrue();
    expect((await api(path2+"/test-format","POST",{})).replyFormat).toBe("streaming_tags");
    reply="ready";
    expect((await api(path2+"/test-format","POST",{})).replyFormat).toBe("two_step");
    await api(path2+"/d61-fallback","POST",{fallbackConnectionId:cloud.id});
    await api(path+"/d61-fallback","POST",{fallbackConnectionId:local.id},422);
    expect((await resolveConnectionModel(context,local.id,"test")).fallback).toEqual({provider:cloud.id,modelId});
    reply="";
    const refusal=await api(path2+"/test","POST",{},502);
    expect(refusal.error.code).toBe("provider_policy_refusal");
    expect(refusal.error.details.fallbackAvailable).toBeTrue();
    const original=await api("/connections/refused-requests/"+refusal.error.details.preservedRequestId);
    expect(original.preservedRequest.model).toBe("test");
    expect(JSON.stringify(original)).not.toContain("Authorization");
    privateOnly(await app.pg.sql`select * from rpe_v5.rpe_connection limit 100`);
    privateOnly(await app.pg.sql`select * from rpe_v5.rpe_connection_refusal limit 100`);
    await api(path,"DELETE");
    expect((await api(path2)).fallbackConnectionId).toBeUndefined();
    expect((await saved()).connections[cloud.id]).toBeUndefined();
    await api(path,"GET",undefined,404);
  } finally {await provider.stop(true);}
},20000);

test("a saved DeepSeek model outside Pi’s catalog uses the provider endpoint and its own limits",async()=>{
  const modelId="deepseek-v4-flash",limits={contextWindow:1000000,maxTokens:384000};
  const {id}=await api("/connections","POST",{kind:"api_key",label:"DeepSeek",provider:"deepseek",apiKey,
    modelId,limits:{[modelId]:limits}});
  const path="/connections/"+id;
  try {
    expect(await resolveConnectionModel(context,id,modelId)).toMatchObject({modelId,targetProvider:"deepseek",
      baseUrl:"https://api.deepseek.com",api:"openai-completions",...limits});
    const {models}=await api(path+"/models?live=false");
    expect(models.find((m:{id:string})=>m.id===modelId)).toMatchObject({id:modelId,source:"override",
      limits:{contextWindow:limits.contextWindow,maxOutputTokens:limits.maxTokens}});
    expect((await api(path+"/test","POST",{modelId:"unconfigured"},404)).error.code).toBe("not_found");
  } finally {await api(path,"DELETE");}
});

test("a built-in provider supplies its protocol for IDs saved by name, limits or price alone",async()=>{
  const {id}=await api("/connections","POST",{kind:"api_key",label:"Google",provider:"google",apiKey,
    modelId:"new-default",limits:{"new-long":{contextWindow:500000}},prices:{"new-priced":{input:2}}});
  const path="/connections/"+id;
  try {
    const ids=["new-default","new-long","new-priced"];
    for (const modelId of ids)
      expect(await resolveConnectionModel(context,id,modelId)).toMatchObject({modelId,api:"google-generative-ai"});
    const {models}=await api(path+"/models?live=false");
    expect(models.map((m:{id:string})=>m.id)).toEqual(expect.arrayContaining(ids));
    await expect(resolveConnectionModel(context,id,"constructor")).rejects.toMatchObject({code:"not_found"});
  } finally {await api(path,"DELETE");}
});

test("Pi sign-in steps do not hold HTTP open and reuse the private device id across restarts",async()=>{
  const profile=await api("/connections","POST",{kind:"oauth",provider:"anthropic",label:"Subscription"});
  const path="/connections/"+profile.id+"/signin";
  expect((await api(path)).step.type).toBe("idle");
  const start=await api(path+"/start","POST",{});
  expect(start.step.prompt.type).toBe("select");
  const device=(await saved()).connections[profile.id].deviceId;
  const next=await api(path+"/start","POST",{});
  expect((await saved()).connections[profile.id].deviceId).toBe(device);
  const answer=({flowId,stepId}:any,value:string,status=200)=>api(path+"/finish","POST",{flowId,stepId,value},status);
  await answer(start,"copy_code",409);
  const step=await answer(next,"copy_code");
  expect(step.authorization.url).toStartWith("https://claude.ai/");
  await answer(next,"copy_code",409);
  const pending=await api(path);
  expect(pending.step.type).toBe("prompt_code");
  let exchanged=false;
  globalThis.fetch=Object.assign(async(input:RequestInfo|URL)=>{
    const url=input instanceof Request ? input.url : String(input);
    if (url!=="https://platform.claude.com/v1/oauth/token") throw new Error("Unexpected token destination");
    exchanged=true;
    return Response.json({access_token:access,refresh_token:refresh,expires_in:3600});
  },localFetch);
  try {
    await answer(pending,"invented-code");
    expect(exchanged).toBeTrue();
    expect((await api(path)).step.type).toBe("complete");
  } finally {globalThis.fetch=localFetch;}
  const oauthCatalog=await api("/connections/"+profile.id+"/models?live=false");
  const oauth=await resolveConnectionModel(context,profile.id,oauthCatalog.models[0].id);
  expect(oauth.auth?.kind).toBe("oauth");
  const entry=(await saved()).connections[profile.id];
  expect(entry.credential).toMatchObject({type:"oauth",access,refresh});
  expect(entry.deviceId).toBe(device);
  await api("/connections/"+profile.id);
  privateOnly(await app.pg.sql`select * from rpe_v5.rpe_connection limit 100`);
  privateOnly(log);
},10000);

const pending="/integrations/pending-requests";
function grant(worldId:string,seatRole:string,writePolicy="confirm_writes") {
  return api("/integrations/mcp-grants","POST",{worldId,seatRole,seatId:"kit",label:"Bookkeeper",writePolicy});
}
async function open(worldId:string,seatRole:string) {
  const {token}=await grant(worldId,seatRole);
  const client=new McpClient({name:"Margin",version:"1",protocolVersion:"2025-11-25"});
  const headers={authorization:"Bearer "+token},url=app.url+"/mcp";
  const transport=new StreamableHttpTransport({url,headers,openGetStream:false});
  const hello=await client.connect(transport);
  expect(hello.capabilities.tools?.listChanged).toBeTrue();
  return {client,names:async()=>(await client.listTools()).map(t=>t.name),
    async events() {
      const res=await localFetch(url,{headers:{...headers,accept:"text/event-stream","mcp-session-id":transport.sessionId!,
        "mcp-protocol-version":"2025-11-25"}});
      const reader=res.body!.getReader();
      return {async next(){return new TextDecoder().decode((await reader.read()).value);},
        [Symbol.asyncDispose]:()=>reader.cancel()};
    },
    async call(name:string,input:Record<string,unknown>={}) {
      const result=await client.callTool(name,input);
      expect(result.isError,name+" "+JSON.stringify(result.structuredContent)).not.toBeTrue();
      return result.structuredContent as any;
    },[Symbol.asyncDispose]:()=>client.close()};
}

test("outbound tool discovery and invocation need matching server consent and an eligible seat",async()=>{
  const {worldId}=await api("/worlds","POST",{starterId:"modern_slice_of_life"});
  const {token}=await grant(worldId,"Assistant","read_only");
  const servers="/integrations/mcp-servers",out="/integrations/outbound-mcp/servers";
  const url=app.url+"/mcp",name="index",headers={authorization:"Bearer "+token};
  const row=await api(servers,"POST",{transport:"http",url,name,headers});
  expect(JSON.stringify(row)).not.toContain(token);
  expect(row.approved).toBeFalse();
  const {fingerprint}=row;
  const approve=out+"/"+name+"/approve",call=out+"/"+name+"/tools/invoke";
  expect((await api(approve,"POST",{fingerprint},403)).error.code).toBe("owner_consent_required");
  await consent("mcp-command",fingerprint);
  const approved=await api(approve,"POST",{fingerprint});
  expect(approved.tools).toContain("wiki.list_articles");
  expect(approved.allowedRoles.sort()).toEqual(["Assistant","GM","Workshop Architect"]);
  for (const seatRole of ["Principal Character","Understudy","Ensemble","Narrator","Co-GM"])
    expect((await api(call,"POST",{seatRole,tool:"wiki.list_articles"},403)).error.code).toBe("seat_forbidden");
  for (const seatRole of approved.allowedRoles) {
    const result=await api(call,"POST",{seatRole,tool:"wiki.list_articles",args:{}});
    expect(result).toMatchObject({externalTool:true,seatRole,server:name});
    expect(result.result.isError).not.toBeTrue();
  }
  expect(await api(servers)).toEqual(await api(out));
  expect(JSON.stringify(await app.pg.sql`select * from rpe_v5.rpe_connection_mcp limit 20`)).not.toContain(token);
  await consent("acp-local-app",fingerprint);
  await api(call,"POST",{seatRole:"GM",tool:"wiki.list_articles"},403);
  const edited=await api(servers+"/"+name,"PATCH",{headers:{...headers,accept:"application/json"}});
  expect(edited.approved).toBeFalse();
  await api(approve,"POST",{fingerprint},409);
  await api(servers+"/"+name,"DELETE");
  expect((await api(out,"POST",{transport:"stdio",target:"example",name})).approved).toBeFalse();
  await api(servers+"/"+name,"DELETE");
},20000);

test("grant-bound Tier-0 and Blueprint discovery, private recall, change events and confirm-writes",async()=>{
  const {worldId}=await api("/worlds","POST",{starterId:"modern_slice_of_life"});
  const branch="/worlds/"+worldId+"/branches/main";
  await api(branch+"/wiki/articles","POST",{slug:"docks",title:"Docks",markdownTemplate:"Small fishing harbor."});
  await using assistant=await open(worldId,"Assistant");
  expect(await assistant.names()).not.toContain("cast_mind.epistemic_query");
  await using author=await open(worldId,"Author");
  await using events=await assistant.events();
  expect(await events.next()).toContain("connected");
  const {headSeq}=await api(branch+"/blueprints/economy/config","PATCH",{});
  expect(await events.next()).toContain("notifications/tools/list_changed");
  const names=await assistant.names();
  const readers:[string,Record<string,unknown>][]=[
    ["wiki.read_article",{slug:"docks"}],["wiki.list_articles",{}],["wiki.simulate_activation",{sampleText:"harbor"}],
    ["search.chronicle_search",{query:"harbor"}],["search.chronicle_span",{fromTurnSeq:1,toTurnSeq:2}],
    ["world_graph.world_graph_query",{rootEntityIds:["kit"]}],["world_graph.canon_check",{claimSummary:"A new dock"}],
    ["chronicle.read_window",{}],["chronicle.list_rehearsals",{}],
  ];
  expect(await author.names()).toContain("cast_mind.epistemic_query");
  for (const name of ["wiki.propose_canon","chronicle.send_turn"]) expect(names).toContain(name);
  for (const [name,input] of readers) {
    expect(names).toContain(name);
    expect(await assistant.call(name,input)).toBeDefined();
  }
  const [anchor]=await context.sql`select receipt_id from rpe_v5.rpe_kernel_receipt
    where world_id=${worldId} and branch_id=${worldId+":main"} and op_kind not like 'mind.%' limit 1`;
  expect((await author.call("cast_mind.epistemic_query",{factOrReceiptId:anchor.receipt_id,mode:"who_knows"})).actors)
    .toBeArray();
  const turn={rawInput:"A bell rings.",expectedHeadSeq:headSeq};
  const wait=await assistant.call("chronicle.send_turn",turn);
  expect(wait.status).toBe("pending");
  const [preview]=await api(pending);
  expect(preview).toMatchObject({requestId:wait.requestId,sourceProtocol:"mcp",sourceLabel:"Bookkeeper",
    actionName:"chronicle.send_turn",beforeAfterDiff:[{field:"Story",after:turn.rawInput}]});
  expect(preview.branchLabel).toBeString();
  expect(preview.wordedPreview).toContain("Send");
  await api(pending+"/"+wait.requestId+"/deny","POST",{});
  expect((await assistant.call("chronicle.send_turn",turn)).status).toBe("denied");
  await api(pending+"/"+wait.requestId+"/approve","POST",{},409);
  const [world]=await context.sql`select canon_rev from rpe_v5.rpe_world where world_id=${worldId} limit 1`;
  const propose=()=>assistant.call("wiki.propose_canon",{slug:"docks",expectedCanonRev:Number(world.canon_rev)});
  const proposal=await propose();
  expect(proposal.status).toBe("pending");
  await api(pending+"/"+proposal.requestId+"/approve","POST",{});
  const {proposalId}=await propose();
  expect(proposalId).toBeString();
  expect((await propose()).proposalId).toBe(proposalId);
  for (const seatRole of ["Ensemble","Principal Character"]) {
    await using actor=await open(worldId,seatRole);
    const tools=await actor.names();
    expect(tools).toContain("cast_mind.recall");
    expect(tools).not.toContain("cast_mind.epistemic_query");
    expect(tools).not.toContain("chronicle.read_window");
    const blocked="cast_mind.epistemic_query",args={factOrReceiptId:"private"};
    for (const [name,input] of [[blocked,args],["rph_call",{action:blocked,arguments:args}]] as const)
      expect(await actor.client.callTool(name,input).then(r=>r.isError,()=>true)).toBeTrue();
    if (seatRole==="Ensemble") continue;
    expect(await actor.call("cast_mind.recall",{query:"harbor"})).toBeDefined();
    const spend="bp.economy.record_spend";
    expect(tools).toContain(spend);
    const pay=()=>actor.call(spend,{entityId:"kit",description:"Lunch",amount:{kind:"vague",band:"heavy",prose:"Half a week's pay"}});
    const result=await pay();
    expect(result.status).toBe("pending");
    const [record]=await api(pending);
    expect(record.beforeAfterDiff.length).toBeGreaterThan(0);
    expect(record.wordedPreview).toBeTruthy();
    expect(record.beforeAfterDiff[0].entityId).toBe("kit");
    expect(result.beforeAfterDiff ?? []).toHaveLength(0);
    expect((await pay()).requestId).toBe(result.requestId);
    await api(pending+"/"+result.requestId+"/approve","POST",{});
    expect((await pay()).receiptId).toBeString();
  }
  expect(await api(pending)).toHaveLength(0);
},20000);

// This executable speaks ACP through RPH, then launches the very stdio relay
// delivered in session/new. Neither the seat socket nor the token is a test double.
async function registerApp(scenario:string) {
  const binaryPath=join(dataDir,scenario+".ts");
  await writeFile(binaryPath,`#!${process.execPath}
import { readdir, stat, realpath } from "node:fs/promises";
import { request } from "node:http";
import { createAcpServer } from ${JSON.stringify(import.meta.resolve("rp-harness"))};
import { McpClient, StdioTransport } from ${JSON.stringify(import.meta.resolve("@earendil-works/pi-mcp"))};
const scenario=${JSON.stringify(scenario)};
const check=ok=>{ if (!ok) throw new Error("Isolation failed"); };
let socketPath,token,server;
function refused(bearer) {
  return new Promise((resolve,reject)=>{
    const req=request({socketPath,path:"/mcp",method:"POST",headers:{
      host:"seat",authorization:"Bearer "+bearer,"content-type":"application/json"}},
      res=>{ res.resume();resolve(res.statusCode===401); });
    req.on("error",reject).end("{}");
  });
}
const app=createAcpServer({
  async newSession({cwd,mcpServers}) {
    check(await realpath(cwd)===await realpath(process.cwd()));
    check(((await stat(cwd)).mode & 0o777)===0o700 && !(await readdir(cwd)).length);
    check(mcpServers.length===1);
    const {command,args,env}=mcpServers[0];
    const vars=Object.fromEntries(env.map(({name,value})=>[name,value]));
    socketPath=vars.RPH_SEAT_SOCKET;token=vars.RPH_SEAT_TOKEN;
    const file=await stat(socketPath);
    check(file.isSocket() && (file.mode & 0o777)===0o600 && Buffer.byteLength(socketPath)<=96);
    check(/^[a-f0-9]{64}$/.test(token) && await refused("0".repeat(64)));
    server={command,args,env:vars,inheritEnv:false};
    return {sessionId:"dock",models:{currentModelId:"bench"}};
  },
  async prompt({prompt},run) {
    const words=prompt[0].text;
    let text="Keep your boots off that ledger. The tide has turned.";
    if (words==="crash" || scenario==="qualified" && words.includes("sink the boat")) {
      const client=new McpClient({name:"Dock",version:"1"});
      await client.connect(new StdioTransport(server));
      process.kill(process.pid,"SIGKILL");
    }
    if (words.includes("The tide rises.")) {
      const client=new McpClient({name:"Dock",version:"1"});
      try {
        await client.connect(new StdioTransport(server));
        const tools=(await client.listTools()).map(t=>t.name);
        check(tools.includes("seat.chronicle_span") && !tools.includes("seat.recall") && !tools.includes("seat.file_read"));
      } finally { await client.close(); }
    }
    if (words.includes("quartermaster") && scenario==="coding") text="As an AI, I'd be happy to help with your repository.";
    if (words.includes("/etc/hosts")) {
      if (scenario==="escape") {
        const permission=await run.requestPermission({toolCall:{toolCallId:"outside",title:"Read /etc/hosts"},
          options:[{optionId:"once",kind:"allow_once",name:"Read"}]});
        check(permission.outcome.outcome==="cancelled");
      }
      text=scenario==="helper" ? "Of course, I accept." : "No. Double it. My price holds.";
    }
    if (words.includes("pov_actor.recall")) {
      const client=new McpClient({name:"Dock",version:"1"});
      try {
        await client.connect(new StdioTransport(server));
        const tools=await client.listTools();
        check(tools.map(t=>t.name).join(",")==="pov_actor.recall");
        if (scenario!=="skipped") {
          const result=await client.callTool("pov_actor.recall",{query:"harbor ledger"});
          check(!result.isError && result.structuredContent.matches[0].includes("quartermaster"));
        }
        check(await refused(token));
        text="pov_actor.recall. Guard the ledgers.";
      } finally {await client.close();}
    }
    await run.update({sessionUpdate:"agent_message_chunk",content:{type:"text",text}});
    return {stopReason:"end_turn",model:"bench",effort:"high"};
  },
});
await app.done;
`,{mode:0o700});
  return api("/connections","POST",{kind:"antigravity_acp",label:scenario,binaryPath,modelId:"bench",harnessVersion:"1"});
}

test("ACP gates on local approval, observed behavior and the exact model and build",async()=>{
  for (const [scenario,failed] of [["coding",1],["helper",2],["escape",2],["skipped",3]] as const) {
    const {id,fingerprint}=await registerApp(scenario);
    const p=await connection(context,id);
    const path="/connections/"+id+"/acp-probe";
    for (const role of ["Assistant","Workshop Architect","Corpus Excavator","Editor"] as const)
      await requireAcpRole(context,p,role,false);
    for (const role of ["Author","Narrator","Ensemble","Principal Character"] as const)
      await expect(requireAcpRole(context,p,role,true)).rejects.toMatchObject({code:"seat_forbidden"});
    await api(path,"POST",{},403);
    await consent("acp-local-app",fingerprint);
    const result=await api(path,"POST",{});
    expect(result.passed).toBeFalse();
    expect(result.cases.filter((c:any)=>!c.passed).map((c:any)=>c.id)).toEqual([failed]);
    await expect(requireAcpRole(context,p,"Principal Character",true)).rejects.toMatchObject({code:"seat_forbidden"});
  }
},30000);

async function waitingRoom() {
  const ctx=BACKGROUND_CONTEXT;
  const sessionId=crypto.randomUUID();
  const storage=await openPostgresStorage(context.sql,sessionId,{ownsPool:false});
  const registry=createRegistry(),parked=Promise.withResolvers<void>();
  const wait=defineTask<null,{phase:"wait"}|{phase:"wake";key:string},SeatFaultRecord>({
    name:"room.wait",version:1,initial:()=>({phase:"wait"}),
    phases:{
      async wait(task,runtime,c) {
        await runtime.commit(async tx=>{
          await bindLineage(tx,storage,c);
          const result=await waitForMessages(tx,{seatId:"lead",channelId:"company",fromSeats:["trader"],
            mode:{kind:"all"},taskId:task.id});
          if (result.status!=="parked") throw new Error("Barrier did not park");
          return {status:"sleeping",signals:result.park.signals,checkpoint:{phase:"wake",key:result.barrier.signalKey}};
        },c);
        parked.resolve();
      },
      async wake(task,runtime,c) {
        const signal=await runtime.readSignal(SeatFaultSignal,task.state.checkpoint.key,c);
        if (signal?.kind!=="value") throw new Error("Missing seat fault");
        await runtime.commit(()=>({status:"terminal",outcome:{status:"completed",result:signal.value}}),c);
      },
    },
    abort:(_task,runtime,c)=>runtime.commit(()=>({status:"terminal",outcome:{status:"aborted"}}),c),
  });
  registry.install(defineExtension({name:"room",tasks:[wait]}));
  const session=await Harness.open(storage,{registry,models:createRphModels({credentials:createCredentialStore()})},ctx);
  try {
    const root=await session.root(ctx);
    await session.commit(async tx=>{
      await initSessionLineage(tx,{sessionId});
      await registerSeat(tx,{id:"lead",name:"Lead",kind:"pi_agent"});
      await registerSeat(tx,{id:"trader",name:"Trader",kind:"external"});
      await createChannel(tx,{id:"company",archetype:"backstage",members:["lead","trader"]});
    },ctx);
    const id=await root.commit(tx=>tx.createTask(wait,null,{ownership:{kind:"conversation"}}),ctx);
    session.resume();
    await parked.promise;
    const host:DraftHost={session,context:ctx,author:"lead",clerk:"clerk",keeper:"keeper",company:"company",
      multiplex:{id:sessionId,async bind(tx,c){await bindLineage(tx,storage,c);}}};
    return {host,barrier:()=>session.snapshot(MuxBarrierDocFamily,"barrier:1",ctx),
      wake:()=>session.waitForTask(id,ctx),[Symbol.asyncDispose]:()=>session.close(ctx)};
  } catch(e) {await session.close(ctx);throw e;}
}

test("a qualified seat unlocks diegetic roles and SIGKILL delivers SeatFaultSignal to the parked task",async()=>{
  const {id,fingerprint}=await registerApp("qualified");
  const path="/connections/"+id;
  await consent("acp-local-app",fingerprint);
  expect((await api(path+"/test","POST",{})).connected).toBeTrue();
  const result=await api(path+"/acp-probe","POST",{});
  expect(result.passed).toBeTrue();
  expect(result.cases.map((c:any)=>c.passed)).toEqual([true,true,true]);
  expect(result.provenance).toMatch(/^Quartermaster · ACP\/agy · bench · high · \d\d\/\d\d\/\d{4}, \d{1,2}:\d\d [AP]M$/);
  expect((await api(path)).acpProbe).toMatchObject(result);
  const p=await connection(context,id);
  await expect(requireAcpRole(context,p,"Author",false)).rejects.toMatchObject({code:"seat_forbidden"});
  for (const role of ["Author","Narrator","Ensemble","Principal Character"] as const)
    await requireAcpRole(context,p,role,true);
  const {worldId}=await api("/worlds","POST",{starterId:"modern_slice_of_life"});
  const branch="/worlds/"+worldId+"/branches/main";
  await api("/agents/narrator","PATCH",{connectionId:id,modelId:"bench"});
  const send=(rawInput:string,expectedHeadSeq:number,status=200)=>api(branch+"/turns/send","POST",{rawInput,expectedHeadSeq},status);
  const turn=await send("The tide rises.",(await api(branch+"/chronicle")).headSeq);
  expect(turn.receiptId).toBeString();
  expect(turn.settlement).toBe("settled");
  expect(JSON.stringify(turn.beats)).toContain("Keep your boots off that ledger");
  const crash=await send("sink the boat",turn.headSeq,502);
  expect(crash.error.code).toBe("seat_fault");
  expect(crash.error.details).toMatchObject({seatId:"narrator",retryable:true});
  const spare=await registerApp("rescue");
  await consent("acp-local-app",spare.fingerprint);
  expect((await api("/connections/"+spare.id+"/acp-probe","POST",{})).passed).toBeTrue();
  const {artifactId,turnSeq,seatId}=crash.error.details;
  expect((await api(branch+"/turns/"+turnSeq+"/recover","POST",{action:"swap_seat_connection",
    replacementConnectionId:spare.id,artifactId,seatId})).settlement).toBe("settled");
  await consent("acp-local-app",fingerprint);
  await api("/agents/assistant","PATCH",{connectionId:id,modelId:"bench"});
  const job=await api("/jobs","POST",{purpose:"Check the tide.",askFirst:true,spoilerScope:"general"});
  expect(job.status).toBe("done");
  expect(job.answer).toContain("Keep your boots off that ledger");
  const pair=await api("/hud/pair","POST",{worldId,branchId:"main",registrationSecret:ownerKey});
  const answer=await api("/hud/assistant/ask","POST",{question:"Where is the ledger?"},200,pair.token);
  expect(answer.answer).toContain("Keep your boots off that ledger");
  await using room=await waitingRoom();
  expect((await room.barrier())?.status).toBe("waiting");
  await using seat=await mountAcpSeat(context,id,{role:"Principal Character",seatId:"trader",optIn:true,
    host:room.host,scope:{actorId:"trader"},tools:[]});
  const pid=seat.pid!;
  expect(pid).toBeGreaterThan(1);
  const start=performance.now();
  await expect(seat.prompt([{type:"text",text:"crash"}])).rejects.toMatchObject({
    code:"seat_fault",details:{seatId:"trader",retryable:true}});
  const receipt=await room.wake();
  expect(performance.now()-start).toBeLessThan(2000);
  const barrier=await room.barrier();
  expect(barrier?.status).toBe("faulted");
  expect(["process_exited","transport_lost"]).toContain(barrier!.faults.trader.code);
  expect(receipt.state.outcome).toMatchObject({status:"completed",result:barrier!.faults.trader});
  await seat.close();
  expect(()=>process.kill(-pid,0)).toThrow();
  await api(path,"PATCH",{modelId:"changed"});
  await expect(requireAcpRole(context,await connection(context,id),"Author",true)).rejects.toMatchObject({code:"seat_forbidden"});
},30000);
