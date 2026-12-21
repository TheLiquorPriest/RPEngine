// UX §§1, 9–12, API §11 and CONTRACT §9.3. Exercise the mounted kit with a scoped catalog and invented HTTP records.
import { expect, test } from "bun:test";
import { launchChrome } from "../../scripts/proof/browser/chrome";
import { auditHumanCopy } from "../../src/studio/tokens";

const uuid = "561d47a6-5805-42db-80cb-3eaccfb43554";
const at = new Date(2026, 9, 9, 12, 25).getTime();
const story = "/worlds/harbor/branches/winter";
const client = `
  /** @jsxImportSource preact */
  import { render } from "preact";
  import "./src/studio/tokens/studio.css";
  import { PALETTES } from "./src/studio/tokens";
  import { AssistantDesk, AssistantDrawer } from "./src/studio/assistant";
  import { SystemPosture, AgentsProfilesSection, PromptStudioSection, FilesSection, createSystemClient } from "./src/studio/system";
  const at = ${at};
  const change = { receiptId: "${uuid}", headSeq: 1190, realityId: "r1", wordedSummary: "Moved the ferry to the west quay." };
  const entries = [
    { id: 1, kind: "pi.user", model: [{role:"user", timestamp:at, content:"What did the ferryman see at the quay?"}] },
    { id: 2, kind: "pi.assistant", model: [{role:"assistant", timestamp:at, stopReason:"toolUse", content:[
      {type:"thinking", thinking:"The ferry had already crossed the sound."},
      {type:"toolCall", id:"inspect", name:"chronicle_search", arguments:{query:"wharf"}},
      {type:"toolCall", id:"move", name:"bp_invoke", arguments:{target_id:"${uuid}"}} ]}] },
    ...["inspect","move"].map((key,i) => ({id:i+3,kind:"pi.tool-result", model:[{role:"toolResult", timestamp: at,
      toolName:i ? "bp_invoke" : "chronicle_search", toolCallId:key, details:i ? {receipt:change} : {externalTool:true},
      content:[{type:"text", text: i ? "The ferry is moored." : JSON.stringify({items:[1,2,3,4]})}]}]})),
    { id: 5, kind: "pi.assistant", model: [{role:"assistant", timestamp:at, stopReason:"stop",
      content:[{type:"text", text:"At low tide the wharf was black with silt. A young woman in a borrowed coat picked her way past a stack of empty crab pots, counting the gaps in the boards. The ferryman put down his rope."}]}] }
  ];
  const model = {provider:"coast", modelId:"Tern"};
  const provenance = {actorName:"Assistant", connectionName:"Harbor", model:"Tern", effort:"high", timestamp:at, durationMs:4200};
  const docs = {"pi.agent":{model, thinkingLevel:"high"}, "pi.live":{}};
  const view = {conversation:{id:1}, entries, docs};
  const listeners = new Set();
  let status = "live";
  window.connection = value => {status=value; for (const fn of listeners) fn();};
  window.actions = [];
  let snapshot;
  const catalog = {
    getSnapshot: () => ({status}),
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    async listModels() { return [{...model,connectionName:"Harbor",efforts:["low","high","xhigh"]}]; },
    async readConversation({id}) {
      if (id === "lost") throw Error("rph.session(unavailable)");
      return snapshot = {session:{id},actors:[{id:"lead",name:"lead",conversationId:1}],rooms:[],
        taskGraph:{tasks:{}},pendingApprovals:id==="job" ? [{taskId:"t",key:"edit",digest:"request",tool:"wiki_edit",
          args:{entry_id:"${uuid}"},preview:{wordedPreview:"Change the posted crossing time."}}] : [],pendingQuestions:[],view,entries,conversationId:1,activeRun:false,
        contextInventory:{tokens:12450,capacity:128000,items:[{entryId:1,kind:"user",tokens:12,preview:"The ferryman"},
          {entryId:2,kind:"tool_result",tool:"chronicle_search",tokens:204,omitted:true,preview:"Four passages found"}]},
        provenance:{2:provenance,5:provenance}};
    },
    async openSession(id, transcript) {
      window.actions.push("open");
      return { transcript, getSnapshot:()=>({...snapshot,id,status}), subscribe:catalog.subscribe,
        configure:async q=>window.actions.push(q), windowOp:async q=>window.actions.push(q),
        answerApproval:async q=>window.actions.push(q),submit:async q=>window.actions.push(q), close:async()=>listeners.clear() };
    }
  };
  const system = createSystemClient("");
  function mount() {
    const root = document.querySelector("main");
    Object.assign(root.style, PALETTES.parchment.light);
    const props = {worldId:"harbor",branchId:"winter",catalog};
    const story = {worldId:"harbor",branchId:"winter"};
    const sysIdx = location.hash.indexOf("/system/");
    const sub = sysIdx >= 0 ? location.hash.slice(sysIdx + 8).split(/[/?]/)[0] : "";
    if (sub === "agents") render(<section class="sys"><div class="sys-main stack"><AgentsProfilesSection client={system} story={story} catalog={catalog} /></div></section>, root);
    else if (sub === "prompts") render(<section class="sys"><div class="sys-main stack"><PromptStudioSection client={system} story={story} catalog={catalog} /><PromptStudioSection client={system} story={story} catalog={catalog} directing /></div></section>, root);
    else if (sub === "files") render(<section class="sys"><div class="sys-main stack"><FilesSection client={system} story={story} catalog={catalog} /></div></section>, root);
    else if (sysIdx >= 0) render(<SystemPosture {...props} client={system} />, root);
    else if (location.hash === "#drawer") render(<AssistantDrawer {...props} threadId="ferry" onClose={()=>location.hash="#desk"} />,root);
    else {
      const general = location.hash.includes("scope=general");
      const id = location.hash === "#desk" ? "ferry" : location.hash.split("?")[0].split("/assistant/")[1];
      render(<AssistantDesk {...props} scope={general ? "general" : undefined} threadId={id}/>,root);
    }
  }
  addEventListener("hashchange",mount);
  mount();
`;

test("Assistant and owner operations remain usable in the Studio shell", async () => {
  const build = await Bun.build({ entrypoints: ["system.tsx"], files: { "system.tsx": client },
    target: "browser", format: "esm", jsx: { importSource: "preact", runtime: "automatic" } });
  expect(build.success).toBe(true);
  const js = await build.outputs.find(o => o.path.endsWith(".js"))!.text();
  const css = await build.outputs.find(o => o.path.endsWith(".css"))!.text();
  const thread = { scope:"story", worldId:"harbor", branchId:"winter", threadId: "ferry", sessionId: "ferry", title: "A crossing at low tide", createdAt: at, pinnedContext: [] as string[] };
  const writes: { path: string; body: any; method: string }[] = [];
  const page = (items: unknown[]) => Response.json({ items, nextCursor: null });
  const calls: string[] = [];
  const names = ["Author","Narrator","GM","Co-GM","Clerk","Assistant","Workshop Architect","Principal Character",
    "Ensemble","Understudy","Corpus Excavator","Co-Writer","Editor","Keeper","Director","Referee"];
  const change = { wordedSummary: "Moved the ferry to the west quay." };
  const file = { path: "library/harbor.md", layer: "user_global", revision: "first", byteSize: 94208, updateAvailable: true };
  const long = "The east quay is closed until winter. The bridge opens twice daily.\n".repeat(1300);
  let grant: Record<string,unknown> | undefined;
  let approved = false, applied = false, undone = false, saved = false, paused = false, cancelled = false;
  const settings = { key:"ui.reading.fontSize", section:"ui", value:20, label:"Text size", default:18,
    unit:"px", changed:true, schema:{type:"number"}, source:"global" };
  const slots = [
    { slot:"role_guidance", content:"Describe the harbor and its working day." },
    { slot:"origin_lens", content:"The ferryman runs the last boat at dusk." },
    { slot:"harbor_scene", content:"The river is clear of ice." },
    { slot:"working_mind", content:"Listen for the bell." },
    { slot:"latest_beat", content:"The bell has rung." },
  ].map((item,i) => ({ ...item, id:"p" + i, zone:Math.min(i,3) }));
  let prompt = slots;
  const json = (data: unknown) => Response.json(data);
  const connections = [
    { id:"tern", label:"Harbor", provider:"coast", modelId:"Tern", kind:"oauth", replyFormat:"streaming_tags", audioMode:"default" },
    { id:"app", label:"Local companion", provider:"agy", modelId:"Tide", kind:"antigravity_acp", acpStatus:"approved" },
  ];
  const config = { worldId:"harbor", branchId:"winter" };
  function system(path: string, method: string, body: any, params: URLSearchParams): Response | undefined {
    calls.push(method + " " + path + "?" + params);
    switch (path) {
      case "/worlds": return json([{worldId:"harbor", title:"The windward crossing"}]);
      case "/worlds/harbor": return json({worldId:"harbor", title:"The windward crossing"});
      case "/worlds/harbor/branches": return json([{branchId:"winter", label:"Winter crossing", disposition:"live"}]);
      case "/connections/tts/synthesize": return new Response(Buffer.from(
        "UklGRkQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YSAAAABAQUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVpbXF1eXw==", "base64"), {
        headers: { "content-type": "audio/wav", "x-cache": "hit" },
      });
      case "/connections": return json(connections);
      case "/connections/tern/models":
        if (params.has("cursor")) return json({models:[{modelId:"Swan",name:"Swan",source:"provider",
          efforts:["off"],pricing:{input:1},limits:{supportsAudio:true}}],nextCursor:null});
        return json({nextCursor:"Tern",models:[{ modelId:"Tern",name:"Coastal Tern",source:"catalog",
        efforts:["off","high","max"],limits:{contextWindow:128000,maxOutputTokens:8192,supportsImages:true},
        pricing:{input:1,output:8,cacheRead:0.15,cacheWrite:1.5} }]});
      case "/connections/tern": return json({...connections[0],...body});
      case "/connections/tern/signin": return json({step:{type:"idle"}});
      case "/connections/tern/signin/start": return json({flowId:"a",stepId:"code",step:{type:"prompt_code",
        prompt:{type:"select",message:"Choose workspace",options:[{id:"river",label:"River"}]}}});
      case "/connections/tern/signin/finish": return json({step:{type:"complete"}});
      case "/connections/tern/test-format": return json({streamingTags:false});
      case "/connections/app/acp-probe": return json({checkedAt:at,cases:["Character voice","File access","Attribution"]
        .map((label,i) => ({id:i+1,label,passed:i!==1}))});
      case "/integrations/mcp-servers": return json([{ name:"harbor_maps", target:"https://example.org/maps",
        transport:"http",approved:false,fingerprint:uuid,toolCount:3 }]);
      case "/integrations/mcp-grants":
        if (method === "GET") return json(grant ? [grant] : []);
        grant = { ...body,grantId:uuid,activeSessions:1 };
        return json({grantId:uuid,token:"private-fixture"});
      case "/integrations/mcp-grants/" + uuid: grant = undefined; return json({grantId:uuid});
      case "/integrations/pending-requests": return json(approved ? [] : [{requestId:uuid, sourceLabel:"Map editor",
        worldId:"harbor", branchId:"harbor:winter", branchLabel:"Winter crossing",
        wordedPreview:"Send a new turn in winter.", beforeAfterDiff:[{ field:"home_port",before:"East",after:"West" }]}]);
      case "/integrations/pending-requests/" + uuid + "/approve": approved = true; return json({status:"approved"});
      case "/agents": return json({items:names.map((name,i) => ({ role:name.toLowerCase().replaceAll(" ","-"), name, enabled:true,
        tier:i<7?"company":"story",desk:i<7?"write_all":"read_only",layer:"shipped",promptTokens:9893,toolTokens:2557,
        connectionId:"tern",modelId:"Tern",effort:"high",profileId:applied ? uuid : null }))});
      case "/profiles": return page([{name:"Balanced Chapter",profileId:uuid}]);
      case "/guidance/profiles/" + uuid + "/apply":
      case "/profiles/" + uuid + "/apply": applied = true; return json({profileId:uuid,applied:16});
      case story + "/prompt-cache-layers":
      case story + "/prompt-studio":
        if (method === "PUT") prompt=body.slots;
        return json({slots:prompt,zones:[0,1,2,3].map(zone=>({zone,estimatedTokens:300+zone})),
          prefixBreak:{zone:2,nextBlockId:"p2",firstDivergentByte:44},turns:[{turnSeq:8,ratio:0.48},{turnSeq:7,ratio:0.91}]});
      case story + "/director-note": return json(body ?? {scope:"scene",text:"Follow the ferry until the fog lifts."});
      case "/guidance/artifacts":
      case "/files": return page([file]);
      case "/guidance/artifacts/content":
      case "/files/content": return json({...file,content:params.get("full")==="true" ? long : long.slice(0,65536),
        nextOffset:params.get("full")==="true" ? null : 65536});
      case "/files/pins": return json({roles:body?.roles ?? ["author"]});
      case "/files/updates": return page(saved ? [] : [{ ...file, previousShipped:"Early morning at the quay.",
        mine:"A cold morning at the quay.",newShipped:"Late morning at the quay." }]);
      case "/guidance/merge":
      case "/files/updates/resolve":
        if (body.action==="auto_merge") return json({conflict:true,line:1});
        saved=true;
        return json({...file,content:body.content});
      case "/jobs": return method==="POST" ? json({jobId:uuid,...body}) : page([{jobId:uuid,sessionId:"job",purpose:"Update the ferry log.",
        createdAt:at,status:undone?"undone":"done",askFirst:true,receipts:[change,change]}]);
      case "/jobs/" + uuid + "/undo": undone=true; return json({undone:2,headSeq:1200});
      case "/rules": return page([{ruleId:"file:ferry",kind:"guidance",name:"Winter closing",enabled:!paused,
        triggerFacts:{season:"winter"},needsConsent:true,priority:0},{ruleId:"hook:bridge:high",kind:"blueprint",name:"Raise the bridge",
        priority:2,triggerFacts:{river_height:"high"},enabled:true}]);
      case "/rules/file%3Aferry": paused=!body.enabled; return json(body);
      case story + "/firing-log": return page([{createdAt:at,ruleId:"file:ferry",turnSeq:33,triggerFacts:{season:"winter"},outcome:"Closed ferry"}]);
      case "/settings": return json({items:[settings,{...settings,key:"ui.reading.theme",label:"Reading theme",unit:undefined,
        value:"dark",default:"dark",schema:{enum:["dark","light"]},changed:false}]});
      case "/settings/values":
        if (!body) return json({values:{"retention.keepBackups":6,"retention.days":30}});
        settings.value = body.resetToDefault ? 18 : body.value;
        return json({values:{[settings.key]:settings.value},sources:{}});
      case "/usage": return page(["direct","Tracked in Antigravity"].map(lane => ({lane,worldId:uuid,worldTitle:"Windward",
        seatRole:"workshop_architect",modelId:"Tern",day:"2026-10-09",calls:4,weightedTokens:12450,cacheHitPercent:84,
        zoneCacheHitPercent:[100,88,64,2],input:9893,cacheRead:128,cacheWrite:46,output:2557,reasoning:125})));
      case "/status": return json({storage:{mode:"local"}});
      case "/storage": return json({healthy:true,pgVersion:"17",pgvector:{enabled:true},byteSize:54321000,
        categories:[{category:"turns",count:23000,bytes:1300000,oldest:at}]});
      case "/storage/tidy": return json({dryRun:body.dryRun,backups:3,sessions:1,bytes:28311552});
      case "/backups": return method==="POST" ? json({id:uuid}) : page([{id:uuid,createdAt:at,byteSize:23450000}]);
      case "/backups/" + uuid + "/verify": return json({verified:true});
      case "/runtime/resources": return json({
        "control-main":{heapMiB:56,rssMiB:160,activeTasks:1},"worker-actor":{actors:[{heapMiB:24}],maxActors:5},
        "worker-blueprint":{leases:[{heapMiB:8}],maxHeapMiB:32,maxFuel:5000000,maxWorkers:5,workers:1},
        "worker-terminal":{leases:[{heapMiB:16}],maxWorkers:3,workers:1,tasks:cancelled?[]:[{id:uuid,name:"createBackup",startMs:Date.now()-8000}]},
        services:[{name:"PostgreSQL pool",health:"healthy",heapMiB:5,capMiB:32}],capMiB:256});
      case "/runtime/resources/tasks/" + uuid + "/cancel": cancelled=true; return json({cancelled});
      case "/runtime/logs": return page([{level:"info",area:"runtime",timestamp:at,message:"Backup completed.",jobId:uuid}]);
      case "/runtime/update/status": return json({stage:"idle"});
      case "/runtime/update": return json({version:"5.0.1",current:"5.0.0",channel:"release",needed:1000,available:5000,updateAvailable:true});
      case "/runtime/update/apply": return json({stage:"healthy"});
      case "/auth/sessions": return json([{sessionId:"self",deviceLabel:"This device",lastSeenAt:at,principalKind:"owner"}]);
      case "/upgrade/report": return json({worlds:4,branches:11,turns:31000,castMinds:88,floorPlans:4,
        financialAccounts:13,centDrift:0,tables:[{table:"story_turns",sourceCount:31000,targetCount:31000,verified:true,sha256:"a".repeat(64)}],
        lorebooks:[],legacyMinds:7});
    }
  }
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(req) {
    const url = new URL(req.url);
    if (url.pathname === "/") return new Response('<!doctype html><meta charset="UTF-8"><meta name="viewport" content="width=device-width">' +
      '<link rel="stylesheet" href="/app.css"><main data-voice="parchment" data-mode="light"></main><script type="module" src="/app.js"></script>',
      { headers: { "Content-Type": "text/html" } });
    if (url.pathname === "/app.js") return new Response(js, { headers: { "Content-Type": "text/javascript" } });
    if (url.pathname === "/app.css") return new Response(css, { headers: { "Content-Type": "text/css" } });
    const path = url.pathname.slice("/api/v1".length);
    if (path === "/auth/session") return Response.json({ csrfToken: "winter", sessionId: "self" });
    const method = req.method;
    if (path === "/worlds/import" && method === "POST") {
      expect(req.headers.get("x-rpe-csrf")).toBe("winter");
      expect(req.headers.get("content-type")).toBe("application/octet-stream");
      expect(await req.text()).toBe("portable test record");
      return json({worldId:"new",title:"Southern Reach"});
    }
    const body = method === "GET" ? undefined : await req.json();
    if (method !== "GET") {
      expect(req.headers.get("x-rpe-csrf")).toBe("winter");
      writes.push({ method, body, path });
    }
    if (path === "/assistant/threads" && url.searchParams.get("scope") === "general") {
      expect(url.searchParams.has("worldId")).toBe(false);
      return page([]);
    }
    if (path === "/assistant/threads") return page([thread, {...thread, threadId:"lost", sessionId:"lost", title:"talk-" + uuid}]);
    if (path === "/assistant/threads/ferry") return Response.json(Object.assign(thread, body));
    if (path === story + "/receipts/" + uuid + "/undo") return Response.json({ headSeq: 1191, realityId: "r1" });
    const result = system(path,method,body,url.searchParams);
    if (result) return result;
    return Response.json({ error: { code: "not_found", message: "Missing fixture" } }, { status: 404 });
  } });
  let chrome: Awaited<ReturnType<typeof launchChrome>> | undefined;
  try {
    chrome = await launchChrome();
    const { cdp } = chrome;
    const target = await cdp.send<{ targetId: string }>("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await cdp.send<{ sessionId: string }>("Target.attachToTarget", { ...target, flatten: true });
    const send = (method: string, params: object = {}) => cdp.send(method, params, sessionId);
    const failures: unknown[] = [];
    cdp.on("Runtime.exceptionThrown", e => failures.push(e.exceptionDetails));
    await send("Runtime.enable");
    await send("Page.enable");
    const evaluate = async <T = unknown>(expression: string) => {
      const result = await cdp.send<{ result: { value: T }; exceptionDetails?: unknown }>("Runtime.evaluate",
        { expression, awaitPromise: true, returnByValue: true }, sessionId);
      if (result.exceptionDetails) throw Error(expression + JSON.stringify(result.exceptionDetails));
      return result.result.value;
    };
    const frame = () => evaluate("new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))");
    const text = () => evaluate<string>("document.body.innerText");
    async function wait(condition: string) {
      const ok = await evaluate(`new Promise(done => {
        const end = Date.now() + 2500;
        function check() {
          if (${condition}) done(true);
          else if (Date.now() > end) done(false);
          else requestAnimationFrame(check);
        }
        check();
      })`);
      if (!ok) throw Error(condition + "\n" + await text() + JSON.stringify(failures));
    }
    const has = (label: string) => wait("document.body?.innerText.includes(" + JSON.stringify(label) + ")");
    async function click(label: string) {
      const selector = `[...document.querySelectorAll("button,summary")].find(b =>
        b.offsetWidth && (b.textContent.trim() === ${JSON.stringify(label)} || b.getAttribute("aria-label") === ${JSON.stringify(label)}))`;
      await wait(selector);
      await evaluate(selector + ".click()");
      await frame();
    }
    async function input(selector: string, value: string) {
      await evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)});
        el.value = ${JSON.stringify(value)};
        el.dispatchEvent(new Event(el.tagName==="SELECT" ? "change" : "input", {bubbles:true}));
      })()`);
      await frame();
    }
    const size = async (width: number, height: number, deviceScaleFactor: number) => {
      await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor, mobile: false });
      await frame();
    };
    async function inspect() {
      expect(auditHumanCopy(await text())).toEqual([]);
      expect(await evaluate("document.documentElement.scrollWidth <= innerWidth")).toBe(true);
    }
    await size(1280, 800, 2);
    await send("Page.navigate", { url: server.url + "#desk" });
    await has("Change Receipt");
    await frame();
    expect(await text()).not.toMatch(/\b(ACTORS|ROOMS|lead)\b/i);
    await has("This Story");
    await has("General");
    await has("Pin Context");
    await has("Thought for 4.2 s");
    await has("Searched Story & Minds · 4 hits");
    await has("External Tool");
    await has("Harbor · Tern · Effort: High · ");
    expect(await evaluate("document.querySelector('[data-rph-mode]').dataset.rphMode")).toBe("assistant");
    expect(await evaluate("window.actions")).toEqual([]);
    await inspect();
    await evaluate("document.querySelectorAll('[data-rph=tool-step] summary')[0].click()");
    await click("Request & raw output · Technical IDs");
    await has("chronicle_search");
    await click("Request & raw output · Technical IDs");
    await click("General");
    await has("Start a thread");
    await click("This Story");
    await click(thread.title);
    await has("Change Receipt");
    await click("Assistant Thread · 10/09/2026");
    await has("Couldn’t open this thread");
    await click(thread.title);
    await has("Change Receipt");
    await click("Undo");
    await has("Undone");
    expect(writes.at(-1)).toEqual({ path: story + "/receipts/" + uuid + "/undo", method: "POST",
      body: { expectedHeadSeq: 1190, realityId: "r1" } });
    await click("Pin Context");
    await input("dialog textarea", "Remember the ferry schedule.");
    await click("Add note");
    await click("Save pins");
    await has("Pin Context (1)");
    expect(thread.pinnedContext).toEqual(["Remember the ferry schedule."]);
    await wait("document.querySelector('[data-rph=effort-picker]')");
    expect(await evaluate("[...document.querySelectorAll('[data-rph=effort-picker] option')].map(o=>o.value)")).toEqual(["low","high","xhigh"]);
    await input("[data-rph=effort-picker]", "xhigh");
    expect(await evaluate("window.actions")).toEqual(["open", { thinkingLevel: "xhigh" }]);
    await evaluate("document.querySelector('[data-rph=context-meter]').click()");
    await has("12,450 / 128,000 tokens");
    await click("Drop from memory");
    await click("Restore");
    expect(await evaluate("window.actions.slice(-2)")).toEqual([{action:"let_go",entryIds:[1]}, {action:"bring_back",entryIds:[2]}]);
    await click("Collapse inspector");
    await size(768, 1024, 2);
    await inspect();
    await evaluate("window.connection('reconnecting')");
    await frame();
    await has("The ferryman put down his rope.");
    await evaluate("window.connection('live')");
    await frame();
    await size(440, 956, 3);
    await input("textarea", "Check the mooring before the next crossing. ".repeat(55));
    await evaluate("document.querySelector('textarea').focus()");
    await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", text: "\r", windowsVirtualKeyCode: 13 });
    await frame();
    expect(await evaluate("document.querySelector('textarea').value.endsWith('\\n')")).toBe(true);
    await inspect();
    await size(356, 800, 2);
    await evaluate("location.hash='#drawer'");
    await has("Open Full Assistant ↗");
    await has("Change Receipt");
    await frame();
    await inspect();
    await size(1280, 800, 2);
    await inspect();
    const route = async (key: string, label: string) => {
      await evaluate("location.hash=" + JSON.stringify("#/system/" + key));
      await has(label);
      await frame();
      await evaluate("scrollTo(0,0)");
      await frame();
      await inspect();
    };
    const activate = async (selector: string) => {
      await wait("document.querySelector(" + JSON.stringify(selector) + ")");
      await evaluate("document.querySelector(" + JSON.stringify(selector) + ").click()");
      await frame();
    };
    const rendered = async (selector: string) => evaluate<number>("document.querySelectorAll(" + JSON.stringify(selector) + ").length");
    await route("connections","Run 3-Case Persona-Isolation Probe");
    await has("Antigravity (Local Connected App)");
    await click("Test Format");
    await has("Two-Step recommended");
    await click("Run 3-Case Persona-Isolation Probe");
    await has("Attribution");
    expect(await rendered(".callout [role=status] .pill")).toBe(3);
    expect(await text()).toMatch(/Pass[\s\S]*Fail[\s\S]*Pass/);
    await click("Sign in");
    await click("Start sign-in");
    await has("Choose workspace");
    await input("dialog select","river");
    await click("Continue");
    await has("Signed in");
    expect(writes.at(-1)?.body).toEqual({flowId:"a",stepId:"code",value:"river"});
    await activate("dialog button[aria-label]");
    await click("Discover models");
    await has("Pi Catalog");
    await has("Off · High · Max");
    await click("Next");
    await has("Swan");
    expect(calls.at(-1)).toContain("cursor=Tern");
    await click("Previous");
    await has("Pi Catalog");
    await input("input[name=output]", "7");
    await click("Use model and rates");
    expect(writes.at(-1)?.body).toEqual({modelId:"Tern",prices:{Tern:{output:7}}});
    await click("Voice / TTS Provider");
    await input("details[open] textarea[rows='3']", "Read the ferry schedule.");
    await click("Synthesize speech");
    await has("Reused saved audio.");
    await wait("document.querySelector('audio')?.src.startsWith('blob:')");
    await wait("document.querySelector('audio').duration===32/8000");
    await route("integrations", "Before · East");
    await has("Send a new turn in Winter crossing.");
    await has("Pending External Requests");
    await has("Before · East");
    await has("After · West");
    await click("Approve");
    await has("Requests for your approval");
    expect(approved).toBe(true);
    await click("Pair a client · /mcp");
    await has("STEP 1 OF 3");
    await has("Winter crossing");
    await input("dialog input[name=label]","Chart table");
    await click("Create scoped token");
    await has("STEP 2 OF 3");
    await has("Copy Client Config");
    expect(await text()).not.toContain("private-fixture");
    expect(grant).toMatchObject({...config,seatRole:"Assistant",writePolicy:"read_only"});
    await click("Check session");
    await has("STEP 3 OF 3");
    await has("Grant active");
    await has("1 live session");
    await activate("dialog .sys-line button");
    await has("Access revoked");
    expect(grant).toBeUndefined();
    await activate("dialog button[aria-label]");
    await route("agents","12,450 tokens");
    expect(calls.some(path => path.startsWith("GET /settings?"))).toBe(false);
    expect(await rendered(".sys-seat")).toBe(16);
    await has("9,893 prompt · 2,557 tools");
    expect(await rendered(".sys-bulk")).toBe(0);
    await activate(".sys-seat input");
    await has("1 selected");
    await click("Clear selection");
    await click("Apply Profile");
    await has("Active");
    expect(applied).toBe(true);
    await route("prompts","Cache-Prefix Break Diagnostics");
    await has("First different byte · 44");
    for (let n=0;n<4;n++) {
      await has("Zone " + n);
      await has((300+n) + " tokens");
      if (n<3) await has("CACHE BREAKPOINT " + (n+1));
    }
    await has("@cacheZone · Valid");
    await evaluate("[...document.querySelectorAll('button')].find(el=>!el.disabled && el.textContent==='Move up').click()");
    await click("Save prompt");
    expect(prompt[3].slot).toBe("latest_beat");
    await input("section.sys-card:not(:has([draggable])) select","chapter");
    await input("textarea[aria-label='Director’s Note']", "Wait on the west bank.");
    await click("Save note");
    expect(writes.at(-1)?.body).toEqual({scope:"chapter",text:"Wait on the west bank."});
    await route("files","library/harbor.md");
    await has("Shipped [Read-Only] → Global → World → Branch");
    await activate(".sys-file");
    await has("Showing first 64 KB of 92 KB");
    await click("Load full file");
    await wait("document.querySelector('.cm-editor')");
    await click("Pin-to-Agent");
    await has("Workshop Architect");
    await click("Save pins");
    await has("Pins saved");
    await click("Review shipped updates");
    await has("Shipped Previous");
    await has("Your File");
    await has("New Shipped");
    await click("Auto-Merge Clean");
    await has("Both versions changed near line 1");
    await click("Use shipped");
    await wait("document.querySelector('.cm-content').innerText.includes('Late morning')");
    await evaluate("document.querySelector('.cm-content').focus();document.execCommand('selectAll')");
    await send("Input.insertText", { text:"A cold late morning at the quay." });
    await frame();
    await click("Apply Merged");
    await has("No updates match");
    expect(writes.at(-1)?.body).toMatchObject({action:"apply_merged",expectedRevision:"first",content:"A cold late morning at the quay."});
    await route("jobs", "Undo Job");
    await click("Activity & approvals");
    await has("Change the posted crossing time.");
    await inspect();
    await click("Approve");
    expect(await evaluate("window.actions.at(-1)")).toEqual({taskId:"t",key:"edit",digest:"request",approved:true});
    await activate("dialog .dialog-head button");
    await click("Undo Job");
    await has("Undid 2 changes.");
    await click("+ Start a Job");
    await has("Spoiler Scope");
    await input("dialog textarea","Summarize the tide charts.");
    await click("Start job");
    expect(writes.at(-1)?.body).toMatchObject({...config,spoilerScope:"story",askFirst:true});
    await route("rules","Closed ferry");
    await has("Needs Server Consent");
    await has("Priority · 2");
    await click("Pause");
    await has("Paused");
    expect(paused).toBe(true);
    await route("settings","Text size");
    await click("This Story");
    await has("Reading theme");
    const requests = calls.length;
    await input(".sys-main input[type=search]","size");
    expect(await text()).not.toContain("Reading theme");
    expect(calls.length).toBe(requests);
    await activate(".sys-grid input[type=checkbox]");
    await click("Reset to Default");
    await has("No matching settings");
    expect(writes.at(-1)?.body).toMatchObject({...config,scope:"branch",key:settings.key,resetToDefault:true});
    await route("usage","Tracked in Antigravity");
    await has("12,450 weighted tokens");
    await has("84%");
    await has("Zone 3 · 2%");
    expect(await text()).not.toContain("$0.00");
    await route("database","pgvector is enabled");
    await has("Export .rpe-world");
    expect(await evaluate("document.querySelector('a[href*=\"/export\"][download]').pathname")).toBe("/api/v1/worlds/harbor/export");
    await evaluate(`(() => {
      const transfer = new DataTransfer();
      transfer.items.add(new File(["portable test record"],"record.rpe-world"));
      const file = document.querySelector("input[type=file]");
      file.files = transfer.files;
      file.dispatchEvent(new Event("change", {bubbles:true}));
    })()`);
    await click("Import .rpe-world");
    await has("Imported Southern Reach");
    await click("Tidy now");
    await has("3 old backups");
    await click("Prune listed items");
    await has("Cleared 1 sessions");
    await click("Verify");
    await has("Checksum verified");
    await click("Create .rpe-backup");
    await has("Backup created");
    await click("Restore");
    await has("Replace the database");
    await click("Cancel");
    expect(writes.some(w=>w.path.endsWith("/restore"))).toBe(false);
    await route("runtime","Backup completed");
    await has("104 MiB heap used");
    expect(await rendered(".sys-bar span")).toBe(4);
    await click("Cancel");
    await has("No active terminal tasks");
    await click("Check for updates");
    await has("5.0.1");
    await click("Apply · Update now");
    expect(writes.at(-1)?.body).toEqual({action:"apply",channel:"alpha",expectedVersion:"5.0.1"});
    await size(356,800,2);
    await send("Page.reload");
    await has("Backup completed");
    await inspect();
    await evaluate("scrollTo(0,document.body.scrollHeight)");
    await frame();
    await inspect();
    await route("upgrade","All tables verified");
    await has("Review cast memories and preview the cost");
    await evaluate("document.querySelector('main').dataset.mode = 'dark'");
    await input(".sys-select select","connections");
    await has("Run 3-Case Persona-Isolation Probe");
    await inspect();
    await route("agents","12,450 tokens");
    await click("Edit");
    await has("Full prompt");
    await has("Coastal Tern");
    await inspect();
    expect(failures).toEqual([]);
  } finally {
    server.stop(true);
    await chrome?.close();
  }
}, 60000);
