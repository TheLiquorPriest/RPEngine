// UX §§7–8, 10–12 and API §§2, 6–9. Exercise the mounted postures in Chrome.
// The read/write contract fixture isolates in-flight worker routes. A second
// run signs into the normal application and reads back persisted Wiki changes.
import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRpeV5Server } from "../../src/api";
import { launchChrome } from "../../scripts/proof/browser/chrome";
import { auditHumanCopy } from "../../src/studio/tokens";

const entry = `
import { h, render } from "preact";
import "./src/studio/tokens/studio.css";
import { WorkshopPosture } from "./src/studio/workshop";
import { LivingWikiPosture } from "./src/studio/wiki";
import { UniformMacroEditor } from "./src/studio/macros";
window.show = (subRoute, focusId, veilOpen=true, worldId="harbor") => {
  const props = { worldId, branchId: "main", subRoute, focusId, veilOpen,
    onNavigate: path => { const [,subRoute,focus] = path.split("/workshop/").at(-1).match(/^([^/]+)(?:\\/(.+))?$/);
      window.show(subRoute,focus,veilOpen,worldId); } };
  const Page = subRoute==="wiki" ? LivingWikiPosture : subRoute==="editor" ? UniformMacroEditor : WorkshopPosture;
  render(h(Page,props),document.querySelector("main"));
};
`;
const html = '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width">' +
  '<link rel="stylesheet" href="table.css"><body data-voice="parchment" data-mode="light">' +
  '<main class="wrap"></main><script type="module" src="table.js"></script>';
const build = () => Bun.build({ entrypoints: ["table.tsx"], files: { "table.tsx": entry },
  target: "browser", format: "esm", jsx: { runtime: "automatic", importSource: "preact" } });
async function browser(url: string) {
  const chrome = await launchChrome();
  try {
    const { cdp } = chrome;
    const target = await cdp.send<{ targetId: string }>("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await cdp.send<{ sessionId: string }>("Target.attachToTarget", { ...target, flatten: true });
    const send = (name: string, args = {}) => cdp.send(name, args, sessionId);
    const errors: unknown[] = [];
    cdp.on("Runtime.exceptionThrown", e => errors.push(e.exceptionDetails));
    await send("Runtime.enable");
    await send("Page.enable");
    async function run<T = unknown>(expression: string) {
      const result = await cdp.send<{ result: { value: T }; exceptionDetails?: unknown }>("Runtime.evaluate",
        { expression, awaitPromise: true, returnByValue: true }, sessionId);
      if (result.exceptionDetails) throw Error(expression + JSON.stringify(result.exceptionDetails));
      return result.result.value;
    }
    const body = "document.body.innerText";
    const frame = () => run("new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(true))))");
    async function wait(predicate: string) {
      const ready = await run(`new Promise(done=>{const end=Date.now()+4500;
        function check(){if(${predicate}) done(true);else if(Date.now()>end) done(false);else requestAnimationFrame(check)}
        check()})`);
      if (!ready) throw Error(predicate + "\n" + await run(body) + "\n" + JSON.stringify(errors));
    }
    const has = (label: string) => wait(body + ".includes(" + JSON.stringify(label) + ")");
    const button = (label: string) => `[...document.querySelectorAll("button,summary")].find(b=>
      b.offsetWidth && b.textContent.trim()===${JSON.stringify(label)})`;
    async function click(label: string) {
      await wait(button(label) + " && !" + button(label) + ".disabled");
      await run(button(label) + ".click()");
      await frame();
    }
    async function input(selector: string, value: string) {
      await run(`(()=>{const el=document.querySelector(${JSON.stringify(selector)});el.focus();
        el.value=${JSON.stringify(value)};el.dispatchEvent(new Event(el.tagName==="SELECT"?"change":"input",{bubbles:true}))})()`);
      await frame();
    }
    async function size(width: number) {
      const dpr = width === 440 ? 3 : 2;
      await send("Emulation.setDeviceMetricsOverride", { width, height: width === 440 ? 956 : width === 768 ? 1024 : 800,
        deviceScaleFactor: dpr, mobile: false });
      await frame();
    }
    async function inspect(name: string) {
      await frame();
      expect(errors).toEqual([]);
      const visible = await run<string>(body + `+" "+[...document.querySelectorAll("[aria-label],[title]")]
        .map(el=>el.getAttribute("aria-label")||el.title).join(" ")`);
      expect(auditHumanCopy(visible), visible).toEqual([]);
      expect(visible).not.toMatch(/\b(?:QuickJS|ViewSpec|JSONB?|SAVEPOINT|WASM)\b/i);
      expect(await run(`[...document.querySelectorAll("button,input,summary,select,textarea")].filter(el=>{
        const hit=el.type==="checkbox"&&el.closest("label")||el;
        const r=hit.getBoundingClientRect();return el.getBoundingClientRect().width && (r.width<43.9||r.height<43.9||r.right>innerWidth+.1||r.left<-.1)
      }).map(el=>el.outerHTML.slice(0,120))`), name).toEqual([]);
    }
    await size(1280);
    await send("Page.navigate", { url });
    await wait('typeof window.show==="function"');
    return { run, has, wait, frame, click, input, size, inspect, button, body, send,
      [Symbol.asyncDispose]: () => chrome.close() };
  } catch (e) { await chrome.close(); throw e; }
}

const story = "At the eastern sluice the rain had washed the chalk marks from the gate. " +
  "Mara counted the flooded steps twice while the ferryman tied a strip of red wool to the post. ";
const secret = "A lantern underneath the quay";
const id = "70871cf0-145b-4d84-9002-bf2c3ed0eff3";
const nativeActivation = { presencePolicy: "when_connected_to_scene", boundEntityIds: [],
  customKeywordRule: { matchMode: "any", terms: ["sluice"], caseSensitive: false, wholeWord: true },
  vectorSemanticEnabled: false, audienceLayers: ["public_cast"] };
const rule = { mode: "triggered", primaryKeys: ["sluice"], caseSensitive: false, wholeWord: true, scanDepthTurns: 1,
  probability: 1, vectorSemanticEnabled: false, persistence: { kind: "turns", value: 3, cooldownTurns: 2 },
  recursion: { maxDepth: 0, noCascadeIn: false, noCascadeOut: false, cascadeOnly: false },
  promptSlot: "ACTIVE_CANON", audienceLayers: ["public_cast"] };
test("Wiki, lenses, simulator, secret diagnostics, real sign-in and persisted branch actions", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "workshop-table-"));
  try {
    const ownerKey = crypto.randomUUID(), uiDir = join(dataDir, "ui");
    const bundle = await build();
    for (const output of bundle.outputs) await Bun.write(join(uiDir, output.path.split("/").at(-1)!), output);
    await Bun.write(join(uiDir, "index.html"), html);
    await using app = await createRpeV5Server({ dataDir, uiDir, databaseUrl: "", port: 0, ownerKey });
    async function api(path: string, body?: object) {
      const response = await fetch(app.url + "/api/v1" + path, {
        method: body ? "POST" : "GET", body: body && JSON.stringify(body),
        headers: { authorization: "Bearer " + ownerKey, "Content-Type": "application/json" },
      });
      const data = await response.json();
      if (!response.ok) throw Error(path + " " + JSON.stringify(data));
      return data;
    }
    const { worldId } = await api("/worlds", { title: "Old Ford" });
    const branch = "/worlds/" + worldId + "/branches/main";
    await api(branch + "/entities", { kind: "person", canonicalName: "Ferryman", entityId: "lookout" });
    await api(branch + "/wiki/articles", { slug: "ford", title: "The old crossing", nativeActivation,
      markdownTemplate: '## The spring flood\n' + story.repeat(3) + '\n{{#secret known="mara"}}' + secret + '{{/secret}}' });
    await api(branch + "/wiki/articles", { slug: "gates", title: "The gates", markdownTemplate: "[[ford]]", nativeActivation });
    await api(branch + "/wiki/collections", { title: "River settlements", activationRule: rule });
    await using page = await browser(app.url + "/ui/");
    const { run, has, wait, body, click, input, inspect, size } = page;
    await run('fetch("/api/v1/auth/signin",{method:"POST",headers:{"Content-Type":"application/json"},body:' +
      JSON.stringify(JSON.stringify({ ownerKey })) + '}).then(r=>r.ok)');
    const show = (route: string, open = true) => run("window.show(" + JSON.stringify(route) + ",undefined," + open +
      "," + JSON.stringify(worldId) + ")");
    await show("wiki");
    await has(secret);
    await has("Backlinks");
    await inspect("wiki");
    await click("The gates");
    await click("The old crossing");
    await has(secret);
    await click("Protected Mystery (Do Not Resolve)");
    await has("🔒");
    expect((await api(branch + "/protected-unknowns")).items[0].status).toBe("locked");
    await click("Compare Turns");
    await has("Turn #0 → Turn #0");
    await click("Live Activation Simulator");
    await click("Wiki Collections");
    await input('.wiki-card input[type="search"]', "river");
    await click("River settlements · On");
    await has("Enabled in this branch");
    await input(".wiki-card textarea", "Open the sluice");
    await click("Test What Activates on This Beat");
    await has("Zone 2 ·");
    await has("Keyword");
    await run("window.scrollTo(0,document.body.scrollHeight)");
    await inspect("activation");
    await click("Present in this beat (0)");
    await has("Ferryman");
    await click("New Article");
    await has("Save Article");
    await input('input[name="title"]', "Lighting the east bank");
    await input('input[name="slug"]', "lighting");
    await input(".macro-sheet textarea", "The ferry at {{world.title}}");
    await click("Save Article");
    await has("The ferry at Old Ford");
    expect((await api(branch + "/wiki/articles/lighting")).markdownTemplate).toBe("The ferry at {{world.title}}");
    await click("Dossier Templates");
    await has("Create Dossier");
    await input('input[name="title"]', "South Bank");
    await input('input[name="handle"]', "south-bank");
    await click("Create Dossier");
    await has("South Bank ·");
    await inspect("dossier");
    await show("wiki", false);
    await size(440);
    await has("The spring flood");
    expect(await run(body)).not.toContain(secret);
    expect(await run(body)).not.toContain("Omniscient");
    await inspect("safe");
    await show("editor");
    await has("Edit Template");
    await input(".macro-field textarea", "{{");
    await has("Conditionals & Helpers");
    await inspect("autocomplete");
    await run('document.querySelector("textarea").dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true}))');
    await wait('document.querySelector("textarea").value.includes("pov.name")');
    await input(".macro-field textarea", '{{#secret known="mara"}}The tide');
    await has("Unclosed secret");
    await wait('!!document.querySelector(\'[role="alert"][data-tone="neg"]\')');
    await inspect("unclosed");
    await input(".macro-field textarea", '{{#secret known="mara" hidden_from="lookout"}}Until dawn{{/secret}}');
    await has("Hidden from Ferryman");
    await inspect("secret");
    await input(".macro-field textarea", "{{setvar::light::2}}");
    await has("Convert to Blueprint/Scene field");
    await input(".macro-field textarea", secret + " {{world.title}}");
    await has("SHA-256 secret twin");
    await has("@cacheZone · Zone");
    await inspect("twin");
    await click("Spoiler-Safe");
    await has("Old Ford");
    expect(await run(body)).not.toContain(secret);
    await inspect("preview");
    await click("Edit Template");
    await input(".macro-field textarea", "Salt & Brass <evening> [east] &amp; {{name(lookout)}}");
    await click("Showrunner");
    await click("Test Preview");
    await has("Salt & Brass <evening> [east] &amp; Ferryman");
    await wait('!!document.querySelector(".source-chip button")');
    await run('document.querySelector(".source-chip button").click()');
    await has("Open source");
    await inspect("attribution");
    await show("editor", false);
    await has("Edit Template");
    expect(await run(body)).not.toContain("Showrunner");
    await show("tree");
    await click("Fork Branch");
    await input('dialog input[name="label"]', "Higher ground");
    await click("Create Branch");
    await has("Created Higher ground");
    await click("Star / Pin Branch");
    await has("Unpin Branch");
    await click("Compare Two Branches");
    await has("World records");
    await inspect("compare");
    await run('document.querySelector("dialog").close()');
    await show("rehearsal");
    await click("Start Rehearsal");
    await has("Canon Untouched");
    await size(1280);
    await inspect("rehearsal");
    await size(440);
    await click("Keep Discoveries, Discard Take");
    await has("World & Character Truths");
    await has("Story Horizons");
    await has("This will erase the rehearsal’s events and character memories.");
    await inspect("discoveries");
    await input("dialog textarea", "The river rises at dusk.");
    await click("Confirm Discoveries");
    await has("Start Rehearsal");
    const branchList = await api("/worlds/" + worldId + "/branches");
    expect((Array.isArray(branchList) ? branchList : branchList.items).some((b: { disposition: string }) =>
      b.disposition === "rehearsal")).toBe(false);
  } finally { rmSync(dataDir, { recursive: true, force: true }); }
}, 35000);

test("Five live trays, 39 branches, bound panels, viewer changes, Epoch scopes and interrupts", async () => {
  const bundle = await build();
  const js = await bundle.outputs.find(o => o.path.endsWith(".js"))!.text();
  const css = await bundle.outputs.find(o => o.path.endsWith(".css"))!.text();
  const jobs = "/api/v1/worlds/harbor/import/jobs", path = jobs + "/" + id;
  const branch = "/api/v1/worlds/harbor/branches/main";
  const epoch = branch + "/epoch";
  const live = { master: .2 };
  const quote = { steps: 4, baseSeq: 1199, estimatedCostUsdBand: [0, 0], estimatedTokens: 0,
    detectedPrincipals: 2, activePlay: live, forgedSovereignty: { master: .5 } };
  const job = { jobId: id, branchId: "main", status: "preflight", stage: 1, preflight: {
    ...quote, detectedArtifacts: ["speakerColor", "promptSlot", "fields"], chunkCount: 4,
  }, checkpoint: 0, asOfTurnSeq: 1199, spentUsd: 0, updatedAt: Date.now() };
  const run = { runId: "rain", step: 2, totalSteps: 4, status: "interrupted", activePlay: live,
    forgedSovereignty: { master: .5 }, interrupt: { kind: "cultural_turning_point", step: 2, summary: "Trust fell after the flood." },
    state: { reserves: 87, trust: 43 } };
  const actors = [{ entityId: "lookout", canonicalName: "Mara" }];
  const branches = Array.from({ length: 39 }, (_, i) => ({
    branchId: i ? "bank_" + i : "main", label: i ? "The breach at windmill " + i : "The river expedition",
    parentBranchId: !i ? null : i < 4 ? "main" : "bank_" + Math.floor(i / 3),
    chapterMilestone: i % 2 ? "At the sluice gates" : "Under a sandstone bridge",
    forkTurnSeq: i * 25, headSeq: 1199, pinned: i === 1, disposition: "live",
  }));
  const proposal = { candidateId: id, kind: "claim", category: "open_threads_conflicts",
    payload: { text: "The west bank was dry at daybreak." }, authority: "unreliable_testimony",
    actorId: "lookout", citation: { chapterOrMsg: "The long watch", byteRange: [120, 155] },
    conflictSeverity: "hard_contradiction", decision: "pending", confidence: .4, causalDependentsCount: 1 };
  const clean = { ...proposal, candidateId: "two", kind: "thread", conflictSeverity: "none",
    payload: { text: "Will the ferryman return?" } };
  const pack = { label: "Flood season", moduleId: id, estimatedTokens: 213, enabled: false };
  let player = false, offline = false;
  let release: (() => void) | undefined;
  const requests: { path: string; data: any; method: string }[] = [];
  const page = (items: unknown[]) => Response.json({ items, asOfTurnSeq: 1199, nextCursor: null, realityId: "river" });
  const json = Response.json;
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(req) {
    const url = new URL(req.url), p = url.pathname;
    if (p === "/") return new Response(html, { headers: { "content-type": "text/html" } });
    if (p === "/table.js") return new Response(js, { headers: { "content-type": "application/javascript" } });
    if (p === "/table.css") return new Response(css, { headers: { "content-type": "text/css" } });
    if (p === "/api/v1/auth/session") return json({ authenticated: true, principalKind: player ? "seat_player" : "owner",
      veilPolicy: player ? "down" : "open", seatId: player ? "lookout" : undefined, csrfToken: id });
    const data = req.method === "GET" ? undefined : await req.json();
    if (data && req.headers.get("x-rpe-csrf") !== id) return new Response(null, { status: 403 });
    requests.push({ path: p, method: req.method, data });
    if (p === jobs && data?.upload) return json({ uploadId: "part-source", part: data.upload.part });
    if (p === jobs) return data ? json(job) : page([]);
    if (p === path) return json(job);
    if (p === path + "/start") {
      job.status = "running"; job.stage = 2;
      await new Promise<void>(done => { release = done; });
      return json(job);
    }
    if (p === path + "/pause") { job.status = "paused"; release?.(); return json(job); }
    if (p === path + "/resume") { job.status = "review"; job.stage = 5; return json(job); }
    if (p === path + "/trays") {
      if (offline) return json({ error: { message: "Intake is offline." } }, { status: 503 });
      const reviewDepth = url.searchParams.get("reviewDepth") ?? "balanced";
      const ready = job.stage === 5, conflict = ready && proposal.decision === "pending";
      const trays = ["rules_mechanics", "world_locations", "cast_minds_secrets", "timeline_story",
        "open_threads_conflicts"].map(category => {
        const last = category === proposal.category && ready;
        const cast = category === "cast_minds_secrets" && ready;
        const active = last && conflict;
        return { category, reviewDepth, count: last ? 2 : cast ? 1 : 0, conflictCount: Number(active),
          categoryApprovalLocked: active, topExceptions: active ? [proposal] : [],
          items: last ? [clean, ...active ? [] : [proposal]] : cast ?
            [{ ...clean, category, decision: "accept", kind: "person", payload: { name: "Mara" } }] : [],
          pendingCount: last ? Number(active) + Number(clean.decision === "pending") : 0, nextCursor: null };
      });
      return json({ jobId: id, status: job.status, trays });
    }
    if (p === path + "/candidates/" + id + "/adjudicate") {
      proposal.decision = data.action;
      return json(proposal);
    }
    if (p === path + "/approve-category") { clean.decision = "accept"; return json({ approvedCount: 1 }); }
    if (p === "/api/v1/worlds/harbor") return json({ worldId: "harbor", title: "Harbor", defaultPostureMode: "solo_play" });
    if (p === branch + "/entities") return page(actors);
    if (p === "/api/v1/worlds/harbor/branches") return json(branches);
    if (p === branch + "/branch-modules") return json([pack]);
    if (p === branch + "/branch-modules/" + id) { pack.enabled = data.enabled; return json({ headSeq: 1200 }); }
    if (p === branch + "/sovereignty") return json({ ...live, forgedSovereignty: null });
    if (p === epoch + "/preflight") return json(quote);
    if (p === epoch + "/start") {
      if (data.sovereigntyScope === "set_live_default") live.master = data.sovereigntyGravity;
      return json(run);
    }
    if (p === epoch + "/rain") return json(run);
    if (p === epoch + "/rain/interrupt") { run.status = "completed"; run.step = 4; return json(run); }
    if (p === branch + "/cast") return page(actors);
    if (p === branch + "/wiki/articles") return page([{ slug: "levee", title: "The levee" }]);
    if (p === branch + "/wiki/articles/levee") {
      const full = url.searchParams.get("lens") === "omniscient" && req.headers.get("X-Rpe-Veil") === "open";
      return json({ slug: "levee", title: "The levee", asOfTurnSeq: 1199, entityId: "lookout", backlinks: [],
        timeline: [], markdown: (full ? secret : "Visible to Mara") + "\n" + story.repeat(8),
        compare: url.searchParams.has("compareTurnSeq") ? { title: "The levee", asOfTurnSeq: 1198,
          markdown: "Water &amp; wind &lt;on the levee&gt;" } : undefined });
    }
    if (p === branch + "/viewspecs/wiki.entity.infobox") return page([{ blueprintId: id,
      viewSpec: { hostSlot: "wiki.entity.infobox", nodes: [{ type: "MetricRow", items: [{ label: "Sluices open", value: 3 }] }] } }]);
    return json({ error: { message: "Unknown test route" } }, { status: 404 });
  } });
  try {
    await using tab = await browser(server.url.href);
    const { run: evaluate, has, wait, body, click, input, inspect, size, frame } = tab;
    await evaluate('show("intake")');
    await has("Sculpting Chat");
    await input(".draft-workspace textarea", story);
    await click("Send to Drafting Table");
    await evaluate(`(()=>{const files=new DataTransfer();
      files.items.add(new File(["x".repeat(36*1024-1)+"🌧"],"field-notes.md"));
      const el=document.querySelector("input[type=file]");el.files=files.files;
      el.dispatchEvent(new Event("change",{bubbles:true}))})()`);
    await has("field-notes.md");
    await inspect("sources");
    await click("Review Scope & Budget");
    await has("Start Excavation");
    const parts = requests.filter(r => r.data?.upload).map(r => r.data.upload);
    expect(parts.map(c => c.content).join("")).toBe("x".repeat(36 * 1024 - 1) + "🌧");
    expect(parts[1].uploadId).toBe("part-source");
    expect(requests.find(r => r.data?.sources)?.data.sources[1]).toMatchObject({
      encoding: "utf8", kind: "novels", parts: 2, uploadId: "part-source",
    });
    expect(requests.filter(r => r.path.endsWith("/start"))).toHaveLength(0);
    await input('input[type="number"]', "12");
    await click("Start Excavation");
    await click("Pause");
    expect(requests.find(r => r.path === path + "/start")?.data).toEqual({ spendCapUsd: 12 });
    await click("Resume");
    await has("1 unresolved conflict · Resolve before approving locked categories");
    await click("Jump to conflict");
    expect(await evaluate('document.activeElement.classList.contains("draft-conflicts")')).toBe(true);
    await has("⚠ 1 conflict");
    expect(await evaluate('document.querySelectorAll(".tray-toggle").length')).toBe(5);
    const locked = '[...document.querySelectorAll("button")].filter(b=>b.textContent==="Approve Category").at(-1).disabled';
    expect(await evaluate(locked)).toBe(true);
    await inspect("conflict");
    await click("Express");
    await has("Keep as Character’s Testimony");
    expect(await evaluate(locked)).toBe(true);
    await size(440);
    await has("Workspace (3)");
    await inspect("intake");
    await click("Keep as Character’s Testimony");
    await wait("!" + locked);
    expect(requests.find(r => r.path.endsWith("/adjudicate"))?.data).toEqual({
      action: "keep_as_layer3_testimony", targetActorId: "lookout",
    });
    offline = true;
    await click("Refresh");
    await has("Intake is offline.");
    await inspect("offline");
    offline = false;
    await click("Retry");
    await wait("!" + locked);
    await evaluate('[...document.querySelectorAll("button")].find(b=>b.textContent==="Approve Category"&&!b.disabled).click()');
    await has("0 proposals awaiting review");
    await evaluate("window.scrollTo(0,document.body.scrollHeight)");
    await inspect("unlocked");
    await tab.send("Page.reload");
    await wait('typeof window.show==="function"');
    await evaluate('show("intake","' + id + '")');
    await has("0 proposals awaiting review");
    expect(requests.filter(r => r.path.endsWith("/adjudicate"))).toHaveLength(1);
    await size(1280);
    await click("Story Tree");
    await has("39 of 39 branches");
    await has("Flood season");
    await inspect("tree");
    await size(768);
    await inspect("tablet");
    expect(await evaluate('document.querySelectorAll(".family-tree svg circle").length')).toBe(39);
    expect(await evaluate(`[...document.querySelectorAll(".tree-node")].every((el,i)=>{
      const edge=document.querySelectorAll("svg circle")[i].getBoundingClientRect(),box=el.getBoundingClientRect();
      return Math.abs(edge.top+edge.height/2-box.top-box.height/2)<1 && edge.right<el.firstElementChild.getBoundingClientRect().left;
    })`)).toBe(true);
    await size(440);
    await has("Branch Ancestry List");
    expect(await evaluate('document.querySelector(".family-tree svg")')).toBeNull();
    await inspect("ancestry");
    expect(await evaluate(`parseFloat(getComputedStyle(document.querySelectorAll(".tree-node")[2]).paddingInlineStart)`)).toBeGreaterThan(0);
    await evaluate('document.querySelector(".tree-node button").click()');
    await wait('document.querySelectorAll(".tree-node").length===1');
    await input('input[type="search"]', "windmill 38");
    await has("1 of 39 branches");
    await has("The breach at windmill 38");
    await click("Enable all");
    await has("213 estimated tokens");
    await click("Apply 1 pack changes");
    await wait('document.querySelector(".workshop-sheet input[type=checkbox]")?.checked');
    expect(requests.find(r => r.method === "PATCH")?.data).toEqual({ enabled: true, expectedHeadSeq: 1199 });
    await click("Epoch History");
    await click("Review Epoch Budget");
    await has("Start Epoch");
    expect(requests.find(r => r.path.endsWith("/preflight"))?.data).toMatchObject({
      sovereigntyGravity: .5, sovereigntyScope: "epoch_only",
    });
    await inspect("epoch");
    await evaluate('document.querySelectorAll("input[type=radio]")[1].click()');
    await frame();
    expect(await evaluate(body)).not.toContain("Start Epoch");
    await click("Review Epoch Budget");
    await click("Start Epoch");
    await has("Inflection Interrupt");
    await evaluate('document.body.dataset.mode="dark"');
    await has("Interrupted · Reserves");
    await inspect("interrupt");
    await evaluate('document.body.dataset.mode="light"');
    expect(requests.find(r => r.path === epoch + "/start")?.data).toMatchObject({
      sovereigntyScope: "set_live_default", expectedHeadSeq: 1199,
    });
    await input(".inflection textarea", "Rebuild the gates");
    await click("Steer & Keep Rolling");
    await has("Plan Another Epoch");
    expect(requests.find(r => r.path.endsWith("/interrupt"))?.data).toEqual({
      action: "steer_continue", step: 2, steering: "Rebuild the gates",
    });
    await size(1280);
    await evaluate('show("wiki")');
    await has("Sluices open");
    await has(secret);
    await inspect("infobox");
    await click("Compare Turns");
    await has("Changed");
    await has("Water & wind <on the levee>");
    await click("Compare Turns");
    await input(".living-wiki select", "lookout");
    await has("Visible to Mara");
    expect(await evaluate(body)).not.toContain(secret);
    await click("Omniscient Master Bible");
    await has("Sluices open");
    await size(440);
    await inspect("topcard");
    player = true;
    await evaluate('show("wiki","levee",false)');
    await has("Visible to Mara");
    expect(await evaluate(body)).not.toContain("Omniscient");
    expect(await evaluate(body)).not.toContain(secret);
    await size(356);
    await inspect("seat");
    await evaluate('show("tree",undefined,true)');
    await frame();
    expect(await evaluate(body)).not.toContain("Story Tree");
  } finally { release?.(); server.stop(true); }
}, 30000);
