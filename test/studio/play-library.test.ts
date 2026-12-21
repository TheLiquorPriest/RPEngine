// UX §§1.3, 3.1–3.4, 5, 9.3, 10–12 and API §§1–3. Exercise real Studio components in
// Chrome with invented story data. Check the installed API's cookie and seat boundaries separately.
import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { launchChrome } from "../../scripts/proof/browser/chrome";
import { createRpeV5Server } from "../../src/api";
import { auditHumanCopy } from "../../src/studio/tokens";
import { createHttpLibraryClient } from "../../src/studio/library/client";
import { veilHeaders, type Turn } from "../../src/studio/play/client";
import { Heights } from "../../src/studio/play/window";

test("height corrections preserve distant seeks and bound the visible range", () => {
  const heights = new Heights(1250);
  heights.measure(0, 125);
  heights.measure(613, 9200);
  expect(heights.index(heights.top(613) + 9199)).toBe(613);
  expect(heights.index(heights.top(614))).toBe(614);
  expect(heights.top(1250)).toBe(1250 * 300 - 175 + 8900);
});

test("a real starter, invite and cookie lock the player to their seat on the v5 server", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "play-library-")), ownerKey = crypto.randomUUID();
  try {
    await using app = await createRpeV5Server({ dataDir, databaseUrl: "", port: 0, ownerKey });
    const api = app.url + "/api/v1";
    async function owner(path: string, body?: object) {
      const res = await fetch(api + path, { headers: { "content-type": "application/json", authorization: "Bearer " + ownerKey },
        method: body ? "POST" : "GET", body: body && JSON.stringify(body) });
      expect(res.status).toBe(200);
      return await res.json() as any;
    }
    expect((await owner("/worlds/starters")).map((s: any) => s.starterId)).toEqual([
      "fantasy_town", "modern_slice_of_life", "mystery_manor",
    ]);
    const { worldId, branchId } = await owner("/worlds", { starterId: "modern_slice_of_life" });
    const { items: [world] } = await owner("/worlds?limit=13");
    expect(world).toMatchObject({ worldId, surfaceVoice: "editorial", activeBranchCount: 1 });
    expect(typeof world.updatedAt).toBe("number");
    expect(world.openings.length).toBeGreaterThan(0);
    const path = "/worlds/" + worldId + "/branches/" + branchId;
    const { token } = await owner(path + "/invites", { seatId: "rowan", label: "Rowan" });
    const seat = await createHttpLibraryClient(app.url).redeem(token);
    expect(seat).toMatchObject({ worldId, branchId, seatId: "rowan", authenticated: true, principalKind: "seat_player" });
    const joined = await fetch(api + "/auth/join/" + token, { method: "POST" });
    const cookie = joined.headers.get("set-cookie")!.split(";")[0];
    const headers: Record<string, string> = { cookie, ...veilHeaders({ ...seat, veilOpen: true }) };
    expect(headers["X-Rpe-Veil"]).toBe("down");
    const page = await fetch(api + path + "/chronicle?limit=32", { headers });
    expect(page.status).toBe(200);
    expect(await page.json()).toMatchObject({ items: [], asOfTurnSeq: 0 });
    expect((await fetch(api + path + "/play/quests", { headers })).status).toBe(200);
    expect((await fetch(api + path + "/turns/1/forensics", { headers })).status).toBe(403);
  } finally { rmSync(dataDir, { recursive: true, force: true }); }
}, 30000);

const base = "/worlds/story/branches/main";
const title = "The Last Ferry at Harth Crossing";
const uuid = "97c53f7b-5db8-4d9f-8144-44e29ec4bd42";
const paragraph = "The ferryman left his lantern on the third step. By dawn the water had reached the second, and the river had turned the color of copper. " +
  "Every window in the town was dark except the one above the bakery. Someone had been there all night, folding a paper map along the same two creases.";
const spoken = "“The last boat leaves at dawn.”";
const turn = (turnSeq: number): Turn => ({
  turnSeq, activeTakeId: "take_2", takeCount: 9, starred: false, bookmarked: false,
  takes: Array.from({ length: 9 }, (_, i) => ({ takeId: "take_" + (i + 1), starred: i === 2 })),
  beats: [{ beatIndex: 0, title: "The ferry", proseLiteral: spoken + " " + paragraph,
    speakerSpans: [{ start: 0, end: spoken.length, speakerEntityId: uuid, speakerColor: "#f7f3ea", speakerName: "Rowan" }] },
    ...Array.from({ length: turnSeq === 1250 ? 6 : 1 }, (_, i) => ({
      beatIndex: i + 1, title: "The river crossing", proseLiteral: turnSeq === 1250 ? Array(12).fill(paragraph).join("\n\n") : paragraph,
    }))],
});
const entry = `
  import { h, render } from "preact";
  import "./src/studio/tokens/studio.css";
  import { PlayPosture, createHttpPlayClient } from "./src/studio/play";
  import { FirstRunOnboarding, WorldLibrary, TableJoinScreen } from "./src/studio/library";
  const turn = ${turn.toString()};
  const uuid = ${JSON.stringify(uuid)}, paragraph = ${JSON.stringify(paragraph)}, spoken = ${JSON.stringify(spoken)};
  const page={ items: Array.from({length:1250},(_,i)=>turn(i+1)), headSeq:1300, nextCursor:null,
    asOfTurnSeq:1250, contextHorizonTurnSeq:10, realityId:"r1" };
  const onNavigate=hash=>location.hash=hash;
  window.mount=(surface,live,player=false,initial=true)=>{
    const scope={worldId:"story",branchId:"main",principalKind:player?"seat_player":"owner",seatId:"rowan",veilOpen:surface!=="veiled"};
    const props={onNavigate};
    const view=surface==="library"?h(WorldLibrary,props):surface==="start"?h(FirstRunOnboarding,props):
      surface==="join"?h(TableJoinScreen,{...props,inviteToken:"table"}):
        h(PlayPosture,{...props,...scope,live,initialPage:initial?page:undefined,
          onOpenStage:(seq,beat)=>onNavigate("#/stage/"+seq+"/"+beat),onOpenWiki:()=>onNavigate("#/wiki"),
          onWhisper:async(to,text)=>window.whisper={to,text}});
    render(view,document.querySelector("#app"));
  };
  window.mount("play");
`;

test("Chrome reads a measured chronicle, edits takes, sends on mobile and joins a table", async () => {
  const build = await Bun.build({ entrypoints: ["play.tsx"], files: { "play.tsx": entry }, target: "browser",
    format: "esm", jsx: { importSource: "preact", runtime: "automatic" } });
  expect(build.success).toBe(true);
  const js = await build.outputs.find(o => o.path.endsWith(".js"))!.text();
  const css = await build.outputs.find(o => o.path.endsWith(".css"))!.text();
  const writes: { path: string; data: any; method: string }[] = [];
  const reads: string[] = [];
  let offline = false;
  const submitted = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const folioHeaders: { seat: string | null; veil: string | null }[] = [];
  let settings: Record<string, unknown> = { "ui.composerSnippets": [{ id: "board", label: "Board the ferry", text: "I step aboard." }] };
  const reply = (items: unknown[]) => Response.json({ items, nextCursor: null, asOfTurnSeq: 1250, realityId: "r1" });
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(req) {
    const url = new URL(req.url), path = url.pathname.replace("/api/v1", "");
    if (path === "/") return new Response('<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width">' +
      '<link rel=stylesheet href=/app.css><body data-voice=parchment data-mode=light><div id=app></div><script type=module src=/app.js></script>',
      { headers: { "content-type": "text/html" } });
    if (path === "/app.js") return new Response(js, { headers: { "content-type": "application/javascript" } });
    if (path === "/app.css") return new Response(css, { headers: { "content-type": "text/css" } });
    if (path === "/auth/session") return Response.json({ csrfToken: uuid });
    if (req.method === "GET") reads.push(path + url.search);
    if (path === "/auth/join/table") {
      if (req.method === "GET") return Response.json({ worldTitle: title, characterName: "Rowan Gray" });
      writes.push({ path, data: await req.json(), method: req.method });
      return Response.json({ authenticated: true, worldId: "story", branchId: "main", seatId: "rowan", principalKind: "seat_player" });
    }
    if (req.method !== "GET") {
      if (req.headers.get("x-rpe-csrf") !== uuid) return new Response(null, { status: 403 });
      if (path === base + "/media" && req.headers.get("content-type")?.startsWith("multipart/form-data")) {
        const form = await req.formData();
        const file = form.get("file") as File;
        const data = { bytes: file.size, type: file.type, targetKind: form.get("targetKind"), targetId: form.get("targetId"),
          expectedHeadSeq: form.get("expectedHeadSeq"), membraneVisibility: JSON.parse(String(form.get("membraneVisibility"))) };
        writes.push({ path, data, method: req.method });
        return Response.json({ mediaSha256: "a".repeat(64) });
      }
      const data = await req.json() as any;
      writes.push({ path, data, method: req.method });
      if (path === base + "/media" && data.targetKind === "chat_attachment") return Response.json({ mediaSha256: data.mediaSha256 });
      if (path === "/settings/values") {
        settings = { ...settings, ...data.values };
        return Response.json({ values: settings });
      }
      if (path.endsWith("/select")) return Response.json({ activeTakeId: "take_3" });
      if (path.endsWith("/send")) {
        submitted.resolve();
        await release.promise;
      }
      if (path.endsWith("/swipe/preflight")) return Response.json({ compatible: true, conflicts: [] });
      if (path.endsWith("/revise") && data.previewOnly) return Response.json({ takeId: "take_2", downstreamTurns: 1 });
      if (path.endsWith("/recover") || path.endsWith("/swipe") || path.endsWith("/revise") || path.endsWith("/send"))
        return Response.json(turn(path.endsWith("/revise") ? 1249 : 1250));
      if (path.endsWith("/cancel")) return Response.json({ status: "cancelled" });
    }
    if (path === "/settings/values") return Response.json({ values: settings });
    if (path === "/connections") return Response.json([{ id: "other", label: "Inland", modelId: "Tern" }]);
    if (path === "/worlds") return Response.json(["parchment", "arcane", "noir"].map((surfaceVoice, i) => ({
      worldId: uuid + i, title: [title, "The Western Isles", "House on the Floodplain"][i], surfaceVoice, updatedAt: 1797000000000,
      castCount: 54, entityCount: 1880, placeCount: 102, activeBranchCount: 36, openings: [{ label: "At the market", openingId: uuid, modePreset: "play" }],
    })));
    if (path === "/upgrade/report") return Response.json({ status: "completed", worlds: 3 });
    if (path === "/jobs") return reply(writes.some(w => w.path.endsWith("/cancel")) ? [] :
      [{ title: "Cataloguing portraits", status: "running", worldTitle: title, jobId: uuid }]);
    if (path === "/worlds/starters") return Response.json(["fantasy_town", "modern_slice_of_life", "mystery_manor"].map((starterId, i) => ({
      starterId, title: ["The Last Sack of Flour", "One More Summer", "The Eighth Place"][i],
      tagline: ["The mill wheel has stopped. The bell has started.", "A borrowed boat and a long weekend.", "Seven guests. Eight names in the book."][i],
      surfaceVoice: ["parchment", "editorial", "noir"][i],
    })));
    if (path === base + "/chronicle") {
      if (offline) return Response.json({ error: { code: "internal_fault", message: "The story is temporarily unavailable." } }, { status: 500 });
      const first = Number(url.searchParams.get("afterTurnSeq") ?? 0);
      const end = Math.min(1250, Number(url.searchParams.get("beforeTurnSeq") ?? 1251) - 1);
      const n = Math.min(Number(url.searchParams.get("limit")), end - first);
      const items = Array.from({ length: n }, (_, i) => turn(first ? first + 1 + i : end - i));
      return Response.json({ items, nextCursor: (first ? first + n < end : end > n) ? String(items.at(-1)?.turnSeq) : null,
        headSeq: 1300, asOfTurnSeq: 1250, realityId: "r1", contextHorizonTurnSeq: 10 });
    }
    if (path.endsWith("/takes/compare")) return Response.json({ proseChanges: [{ beat_index: 0, left: spoken, right: "Wait for the tide." }],
      stateDeltas: { left: { silver_coins: 16 }, right: { silver_coins: 4 } } });
    if (path === base + "/play/quests") {
      folioHeaders.push({ seat: req.headers.get("x-rpe-step-into-seat"), veil: req.headers.get("x-rpe-veil") });
      return reply([{ title: "Find the missing ferry log", id: uuid }]);
    }
    if (path === base + "/entities/rowan/quick-inspector") return Response.json({
      displayName: "Rowan Gray", realityId: "r1", location: { entityId: "landing", displayName: "F1" },
    });
    if (path === base + "/staged-adjustments") return Response.json({ items: [], nextCursor: null, totalCount: 0 });
    if (path === base + "/display-styles") return reply([]);
    if (path === base + "/table-turn") return Response.json({ mode: "free_form", roundSeq: 1, turnOrderSeatIds: [], staged: [] });
    if (path === base + "/cast") return reply([{ entityId: "rowan", canonicalName: "Rowan Gray", placeId: "landing" }]);
    if (path === base + "/places") return reply([{ entityId: "landing", canonicalName: "F1" }]);
    if (path === base + "/realities") return Response.json([{ realityId: "r1", label: "East landing · Low tide" }]);
    if (path === base + "/entities") return reply([{ entityId: "boat", canonicalName: "Ferry" }]);
    if (path === base + "/media") return reply([]);
    if (path === base + "/viewspecs/play.pov.folio") return reply([{ blueprintId: "purse", viewSpec: {
      hostSlot: "play.pov.folio", nodes: [{ type: "MetricRow", items: [{ label: "Silver coins", value: 16 }] }],
    } }]);
    return new Response(null, { status: 404 });
  } });
  const browser = await launchChrome();
  try {
    const { cdp } = browser;
    const { targetId } = await cdp.send<{ targetId: string }>("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await cdp.send<{ sessionId: string }>("Target.attachToTarget", { targetId, flatten: true });
    const send = (method: string, params: object = {}) => cdp.send(method, params, sessionId);
    const errors: unknown[] = [];
    cdp.on("Runtime.exceptionThrown", e => errors.push(e.exceptionDetails));
    await send("Runtime.enable");
    await send("Page.enable");
    async function run<T = unknown>(expression: string) {
      const out = await cdp.send<{ result: { value: T }; exceptionDetails?: unknown }>("Runtime.evaluate",
        { expression, awaitPromise: true, returnByValue: true }, sessionId);
      if (out.exceptionDetails) throw Error(expression + JSON.stringify(out.exceptionDetails));
      return out.result.value;
    }
    const frame = () => run("new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done(true))))");
    async function wait(test: string) {
      if (!await run("new Promise(done=>{const end=Date.now()+2800; function tick(){ if(" + test +
        ") done(true); else if(Date.now()>end)done(false); else requestAnimationFrame(tick) } tick() })")) {
        throw Error(test + " · " + JSON.stringify(errors) + " · " + await run("document.querySelector('.play-scroll')?.outerHTML.slice(0,420)+' '+document.body.innerText.slice(-480)"));
      }
    }
    const has = (s: string) => wait("document.body.innerText.includes(" + JSON.stringify(s) + ")");
    const el = (selector: string) => "document.querySelector(" + JSON.stringify(selector) + ")";
    async function click(name: string, scope = "body") {
      const item = "[..." + el(scope) + ".querySelectorAll('button,summary')].find(b=>b.offsetWidth&&b.textContent.trim().startsWith(" +
        JSON.stringify(name) + "))";
      await wait(item + " && !" + item + ".disabled");
      await run(item + ".click()");
      await frame();
    }
    async function input(selector: string, value: string) {
      await run(el(selector) + ".value=" + JSON.stringify(value) + ";" + el(selector) + ".dispatchEvent(new Event('input',{bubbles:true}))");
      await frame();
    }
    async function size(width: number, height: number, deviceScaleFactor: number) {
      await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor, mobile: false });
      await send("Emulation.setTouchEmulationEnabled", { enabled: width <= 767 });
      await frame();
    }
    async function inspect(label: string) {
      await frame();
      const copy = await run<string>("document.body.innerText+' '+[...document.querySelectorAll('[aria-label],[title]')].map(e=>e.ariaLabel||e.title).join(' ')");
      expect(auditHumanCopy(copy.replace(/Turn #\d+/g, "Turn")), label).toEqual([]);
      expect(await run("document.documentElement.scrollWidth<=innerWidth"), label).toBe(true);
      expect(await run("document.querySelectorAll('[data-turn]').length"), label).toBeLessThanOrEqual(40);
      if (process.env.RPE_PLAY_CAPTURE === "1") {
        await Bun.sleep(235);
        const { data } = await cdp.send<{ data: string }>("Page.captureScreenshot",
          { format: "png", clip: { x: 0, y: 0, width: await run("innerWidth"), height: await run("innerHeight"),
            scale: await run("1/devicePixelRatio") } }, sessionId);
        await Bun.write(join(tmpdir(), "w5-" + label + ".png"), Buffer.from(data, "base64"));
      }
    }
    const jumpTo = async (seq: string) => {
      await wait(el(".play-scene"));
      await run(el(".play-scene") + ".click()");
      await frame();
      await input('dialog input[name="turn"]', seq);
      await click("Jump Turn", "dialog");
    };
    const jumpLatest = async () => {
      await wait(el(".play-scene"));
      await run(el(".play-scene") + ".click()");
      await frame();
      await click("Latest", "dialog");
    };
    const last = '[data-turn="1250"]', prev = '[data-turn="1249"]', editor = ".play-editor textarea";
    await size(1280, 800, 2);
    await send("Page.navigate", { url: server.url.href });
    await has("Beat Jump Scrubber");
    await inspect("desktop");
    await run(el(".play-scroll") + ".scrollTop=180000");
    await wait("!" + el(last));
    expect(await run("document.querySelectorAll('[data-turn]').length")).toBeGreaterThan(1);
    await inspect("scrolled");
    await jumpTo("1250");
    await has("Beat Jump Scrubber");
    await click("Beat Jump Scrubber");
    await click("Beat 5");
    await inspect("chapter");
    const readingOffset = el(last + ' [data-beat="4"]') + ".getBoundingClientRect().top";
    const beforeSwitch = await run<number>(readingOffset);
    expect(beforeSwitch).toBeCloseTo(await run<number>(el(".play-scroll") + ".getBoundingClientRect().top+61"), 0);
    await run('mount("library")');
    await has(title);
    await run('mount("play")');
    await wait(el(last));
    await frame();
    expect(await run<number>(readingOffset)).toBeCloseTo(beforeSwitch, 0);
    await click("State Changes", last);
    await has("Wait for the tide.");
    expect(await run(el(".play-panes") + ".children.length")).toBe(2);
    await inspect("split");
    await size(440, 956, 3);
    await has("Take ▾");
    expect(await run(el(".play-panes") + ".children.length")).toBe(1);
    await click("Take ▾");
    await has("Wait for the tide.");
    await click("State Deltas");
    await has("silver coins");
    await inspect("compare");
    await click("Prose Changes");
    expect(await run("getComputedStyle(" + el(".play-panes") + ").gridTemplateColumns.split(' ').length")).toBe(1);
    await click("×", "dialog");
    await click("Turn Actions", last);
    await input(last + " .play-actions input", "Keep the rain, change the ferry.");
    await click("Another Telling", last);
    await wait(el(last + " .play-actions input") + " && !" + el(last + " .play-regenerate button") + ".disabled");

    expect(await run(el(last + " .play-actions input") + ".value")).toBe("Keep the rain, change the ferry.");
    await click("Replay Afresh", last);
    expect(writes.filter(w => w.path.endsWith("/swipe")).map(w => w.data)).toEqual(["another_telling", "afresh"].map(mode =>
      ({ mode, expectedHeadSeq: 1300, feedback: "Keep the rain, change the ferry." })));
    await jumpTo("1249");
    await wait(el(prev));
    await run(el(prev + ' [data-beat="1"] .play-tick') + ".click()");
    await click("Revise From Beat #2", prev);
    await has("Beat 1 kept untouched");
    await input("dialog textarea", "Preserve the first line.");
    await click("Preview Revision");
    await has("1 later turn will be rebased");
    await click("Commit Revision");
    expect(writes.filter(w => w.path.endsWith("/revise")).map(w => w.data.fromBeatIndex)).toEqual([1, 1]);
    await input(editor, '**No one hears this.** "Wait." [Softly]');
    await has("Private to your character");
    await run(el(editor) + ".focus()");
    for (const type of ["keyDown", "keyUp"]) await send("Input.dispatchKeyEvent",
      { type, key: "Enter", code: "Enter", text: type === "keyDown" ? "\r" : "", windowsVirtualKeyCode: 13 });
    expect(await run(el(editor) + ".value.endsWith('\\n')")).toBe(true);
    expect(writes.some(w => w.path.endsWith("/send"))).toBe(false);
    await input(editor, "**Private.** " + paragraph.repeat(22));
    expect(await run(el(".play-composer") + ".clientHeight/innerHeight")).toBeLessThanOrEqual(.42);
    await run(el(editor) + ".blur()");
    await frame();
    expect(await run(el(".play-scroll") + ".clientHeight/" + el(".play") + ".clientHeight")).toBeGreaterThanOrEqual(.6);
    await inspect("mobile");
    await size(375, 667, 2);
    expect(await run(el(".play-scroll") + ".clientHeight/" + el(".play") + ".clientHeight")).toBeGreaterThanOrEqual(.6);
    await size(356, 600, 2);
    expect(await run(el(".play-scroll") + ".clientHeight/" + el(".play") + ".clientHeight")).toBeGreaterThanOrEqual(.6);
    await inspect("compact");
    await size(440, 956, 3);
    await click("+ Channels");
    await click("Ask GM / Table");
    await inspect("channels");
    await click("Steer Next Beat");
    await run(`(async()=>{
      const files=new DataTransfer(), picker=document.querySelector('dialog input[type=file]');
      const canvas=document.createElement('canvas');
      canvas.width=canvas.height=160;
      const ctx=canvas.getContext("2d");
      const pixels=ctx.createImageData(160,160);
      for(let i=0;i<pixels.data.length;i++) pixels.data[i]=i%4===3?255:Math.floor(255*Math.random());
      ctx.putImageData(pixels,0,0);
      const png=await new Promise(done=>canvas.toBlob(done));
      files.items.add(new File([png],"Ferry.png",{type:"image/png"}));
      picker.files=files.files;
      picker.dispatchEvent(new Event("change",{bubbles:true}));
    })()`);
    await has("Ferry.png");
    expect(writes.filter(w => w.path === base + "/media")).toHaveLength(1);
    expect(writes.at(-1)?.data.bytes).toBeGreaterThan(48 * 1024);
    expect(writes.at(-1)?.data).toMatchObject({ targetKind: "chat_attachment", targetId: expect.any(String),
      type: "image/png", expectedHeadSeq: "1300",
      membraneVisibility: { allowSeatIds: ["rowan"] } });
    await click("Done", "dialog");
    await input(editor, "**I know.** (((OOC: Let the storm pass.)))");
    await click("Send", ".play-compose-line");
    await submitted.promise;
    await wait(el(editor) + ".value===''");
    await input(editor, "A new draft while the reply is arriving.");
    await run('mount("play",{turnSeq:1251,parts:[{partName:"opening",orderIndex:0,status:"drafting",prose:"The tide turns."}]})');
    await has("Staging Beat 1 of 1");
    await jumpLatest();
    await has("The tide turns.");
    await inspect("streaming");
    release.resolve();
    await run('mount("play")');
    await wait("!" + el(".play-compose-line button") + ".disabled");
    expect(await run(el(editor) + ".value")).toBe("A new draft while the reply is arriving.");
    await input(editor, "");
    expect(writes.find(w => w.path.endsWith("/send"))?.data).toMatchObject({
      oocMode: "turn_direction", expectedHeadSeq: 1300, attachmentMediaHashes: ["a".repeat(64)],
    });
    await click("Aa");
    await has("Color mode");
    await input("dialog input[type=range]", "20");
    await run("const font=document.querySelector('dialog select');font.value='serif';font.dispatchEvent(new Event('change',{bubbles:true}))");
    await inspect("comfort");
    await click("Save Reading Comfort");
    await wait("!" + el("dialog"));
    expect(settings["ui.reading.size"]).toBe(20);
    const loaded = await run<number>("performance.timeOrigin");
    const reloaded = Promise.withResolvers<void>();
    cdp.on("Page.loadEventFired", () => reloaded.resolve());
    await send("Page.reload");
    await reloaded.promise;
    await wait("performance.timeOrigin>" + loaded + " && typeof mount==='function'");
    await click("Aa");
    await has("Font size · 20px");
    expect(await run(el("dialog select") + ".value")).toBe("serif");
    await click("×", "dialog");
    await run(el('button[aria-label="Story Folio"]') + ".click()");
    await frame();
    await has("Find the missing ferry log");
    await has("Silver coins");
    await has("East landing · F1");
    await inspect("folio");
    expect(folioHeaders).toEqual([{ seat: "rowan", veil: "down" }]);
    await click("×", "dialog");
    await size(768, 1024, 2);
    await run('mount("play",{parts:[{partName:"next",orderIndex:0,status:"released",prose:"The ferry bell rang."}],phaseB1Status:"pending"})');
    await has("Updating world…");
    await jumpLatest();
    await has("The ferry bell rang.");
    await inspect("tablet");
    await run('mount("play",{recovery:{artifactId:"paused",turnSeq:1251,cause:"Connection dropped"}})');
    await has("Paused / Interrupted Turn");
    await click("Retry Beat");
    await wait("!" + el(".play-status .callout"));
    expect(writes.at(-1)?.data).toEqual({ action: "retry_beat", artifactId: "paused" });
    await run('mount("play",{recovery:{artifactId:"declined",turnSeq:1251,refused:true,fallbackConnectionId:"other",cause:"Policy"}})');
    await has("Retry With Fallback Connection");
    await inspect("refusal");
    await click("Retry With Fallback Connection");
    await wait("!" + el(".play-status .callout"));
    expect(writes.at(-1)?.data).toEqual({ action: "fallback_connection_retry", artifactId: "declined", replacementConnectionId: "other" });
    await run('mount("veiled")');
    await wait(el(last));
    await run(el(last) + ".querySelector('[aria-label=\"Next take\"]').click()");
    await frame();
    expect(writes.at(-1)?.path).toBe(base + "/turns/1250/takes/take_3/select");
    expect(reads.some(path => path.includes("/forensics"))).toBe(false);
    await run('mount("play",undefined,true)');
    await wait("!" + el(".play-actions"));
    expect(await run(el(".play-tick"))).toBeNull();
    expect(await run("document.body.innerText")).not.toContain("Inspect Stage");
    await size(356, 800, 2);
    await inspect("seat");
    await run('mount("join")');
    await has("Enter Table as Rowan Gray");
    await inspect("join");
    expect(writes.some(w => w.path.includes("/auth/join/"))).toBe(false);
    await click("Enter Table");
    await wait('location.hash==="#/w/story/b/main/play"');
    await run('mount("start")');
    await has("The Eighth Place");
    await size(440, 956, 3);
    for (const label of ["Solo Play", "Run a Table", "Book Showrun", "World Forge",
      "Import Existing Story or World", "Forge World From Nothing", "Review 4.1.1 Upgrade"]) await has(label);
    await inspect("start");
    await run('mount("library")');
    await has(title);
    await size(1280, 800, 2);
    await inspect("library");
    await click("Cancel", ".library-jobs");
    await wait("!" + el(".library-jobs"));
    await click("Delete", ".library-card");
    await has("Delete “" + title + "”?");
    await click("Cancel", "dialog");
    expect(writes.some(w => w.method === "DELETE")).toBe(false);
    offline = true;
    await run('mount("play",undefined,false,false)');
    await has("Chronicle unavailable");
    await inspect("offline");
    offline = false;
    await click("Retry");
    await wait(el(".play-scroll"));
    await jumpTo("517");
    await wait(el('[data-turn="517"]'));
    await wait(el('[data-turn="516"]'));
    const anchor = el('[data-turn="517"]') + ".getBoundingClientRect().top-" + el(".play-scroll") + ".getBoundingClientRect().top";
    const at = await run<number>(anchor);
    expect(at).toBeCloseTo(1, 0);
    await send("Page.reload");
    await has("Turn Actions");
    await wait(el('[data-turn="517"]'));
    await inspect("reload");
    expect(await run<number>(anchor)).toBeCloseTo(at, 0);
    expect(reads.some(r => r.includes("/chronicle?limit=32&afterTurnSeq=516"))).toBe(true);
    expect(reads.some(r => r.includes("/chronicle?limit=32&beforeTurnSeq=517"))).toBe(true);
    expect(errors).toEqual([]);
  } finally {
    release.resolve();
    server.stop(true);
    await browser.close();
  }
}, 45000);
