// UX §§1.3, 6, 10–12 & API §§1, 3–7. Mount the actual Stage over HTTP
// in Chrome with invented, scoped data and inspect the requests from user actions.
import { expect, test } from "bun:test";
import { launchChrome } from "../../scripts/proof/browser/chrome";
import { auditHumanCopy } from "../../src/studio/tokens";
import type { Actor, CampfireScene } from "../../src/studio/stage/client";

const uuid = "71725e23-229e-4fe6-8922-448ba80b1b60";
const branch = "/api/v1/worlds/shore/branches/dawn/";
const entry = `
  import { h, render } from "preact";
  import "./src/studio/tokens/studio.css";
  import { StagePosture, createHttpStageClient } from "./src/studio/stage";
  const client = createHttpStageClient();
  client.watch = (world, branch, refresh) => {
    const channel = world + "/" + branch;
    addEventListener(channel,refresh);
    return () => removeEventListener(channel,refresh);
  };
  function mount() {
    const [subRoute, focusId] = location.hash.slice(1).split("/");
    render(h(StagePosture, {
      worldId: "shore", branchId: "dawn", subRoute, focusId, client,
      onNavigate(next, id) { location.hash = next + (id ? "/" + id : ""); },
      onStepIntoSeat(id, name) { document.title = name; }
    }), document.querySelector("main"));
    window.scrollTo(0,0);
  }
  addEventListener("hashchange", mount);
  mount();
`;
const floorNames = ["SB", ...Array.from({ length: 18 }, (_,i) => "F" + (i+1)), "Roof"];
const places = floorNames.map((canonicalName,i) => ({ canonicalName, entityId: "floor" + i, kind: "place", place: { level: "floor" } }));
const names = ["Lida","Oswin","Sable","Elin","Calla","Bran","Nella"];
const pose = { realityId: "r1", placeId: "floor1", anchorZone: "Study", posM: { x: 6, y: 6, z: 0 }, facingDeg: 12 };
const people = Array.from({ length: 54 }, (_,i) => ({
  canonicalName: names[i] ?? "Harbor pilot " + i, entityId: "person" + i, placeId: i < 7 ? "floor1" : "floor2",
  kind: "person", seatTier: "ensemble_member", ensembleGroupId: "crew", speakerColor: "#90412a",
  aliases: [{ alias: "Keeper of the northern lights" }], understudyMode: "mind",
  physicalParent: { mode: "at_place", pose: { ...pose, anchorZone: i < 3 ? "Study" : "Landing",
    posM: { x: 4 + i*2, y: i%2 ? 8 : 4, z: 0 } } },
}));
const items = [{ entityId: "key", canonicalName: "Brass key", kind: "item" },
  { entityId: "pocket", canonicalName: "Coat Pocket", kind: "container" }, people[0], places[1],
  { entityId: "house", canonicalName: "Tide House", kind: "place" }];
const prose = "I watched the lamps go out along the quay. When the bell rang, the fog had swallowed the last bridge. Someone had left a note in the old keeper’s handwriting.";
const onStage = people.slice(0,7).map(p => ({ seatId: p.entityId, actorId: p.entityId, displayName: p.canonicalName }));
const scene: CampfireScene = {
  working: false, castCount: 54, turnSeq: 1190, onStage, company: [{ seatId: "author", displayName: "Author" }],
  lines: [{ displayName: "Lida", text: prose, turnSeq: 1190, beatIndex: 0 },
    { displayName: "Oswin", text: "Keep the key hidden.", private: true, participants: onStage.slice(0,2) },
    { displayName: "Referee", text: "The door holds.", trial: { notation: "2d6", total: 9, modifiers: ["Wind +1"], outcome: "Held" } },
    ...Array.from({ length: 20 }, () => ({ displayName: "Calla", text: prose }))],
  objections: [{ actorId: "person0", objectionId: "decision", beatId: uuid, reason: "I would never abandon the watch." }],
  draft: { locked: true, revision: 3, outline: ["Search the quay"], amendments: ["Keep the lamps dark"], obligations: ["Locate the crew"],
    parts: [{ partName: "Departure", orderIndex: 1, beatIds: [uuid], authorSeatId: "author", status: "drafting",
      prose, speakerSpans: [], revision: 3 }] },
};
const actor: Actor = { ...onStage[0], role: "principal", connection: "Harbour", model: "Longform", used: 12450, capacity: 128000,
  paused: false, working: false };
const memory = { memoryId: uuid, retention: "scar", subjectiveText: "I know I saw a light in the attic.",
  provenance: { sourceReceiptIds: [uuid], confidence: "certain", fidelityState: "warped", syntheticOrigin: "inference",
    agendaLens: "Protect the crew", epistemicChain: { mode: "rumor", hops: 2 },
    warpedFrom: { priorText: "A reflection, perhaps.", warpedAtTurnSeq: 1180, driftReason: "The watch was long." } } };
const location = { breadcrumb: [{ entityId: "key" }, { entityId: "pocket", name: "Coat Pocket" },
  { entityId: "person0", name: "Lida" }, { entityId: "floor1", name: "Study" }, { entityId: "house", name: "Tide House" }],
  rollups: [{ entityId: "key", massKg: 0, volumeL: 0 },
    { entityId: "pocket", massKg: .2, volumeL: .1, capacity: { massKg: 1, volumeL: .8 } }],
  legalRelations: ["owned_by","granted_use","home_place"].map((type,i) => ({ type, fromEntityId: "key",
    toEntityId: i === 2 ? "house" : "person0" })) };
const createdAt = Date.UTC(2026,1,10,14,35);
const turn = { turnSeq: 1190, activeTakeId: uuid, workflowKind: "scene", createdAt, turnId: uuid,
  beats: [{ beatIndex: 0, placeId: "floor1", proseLiteral: prose, speakerSpans: [{ speakerEntityId: "person0" }] }] };

test("Stage scopes all nine views, decisions, map focus and writes to the selected branch", async () => {
  const bundle = await Bun.build({ entrypoints: ["stage.tsx"], files: { "stage.tsx": entry },
    target: "browser", format: "esm", jsx: { importSource: "preact", runtime: "automatic" } });
  expect(bundle.success).toBe(true);
  const js = await bundle.outputs.find(o => o.path.endsWith(".js"))!.text();
  const css = await bundle.outputs.find(o => o.path.endsWith(".css"))!.text();
  const page = (items: unknown[]) => ({ items, nextCursor: null, asOfTurnSeq: 1234, realityId: "r1" });
  const sent: { method: string; path: string; body: Record<string,unknown> }[] = [];
  const perspectives: (string | null)[] = [];
  let offline = false, working = false, savedNote = "A private page.", withScene = true;
  const focuses: string[] = [];
  let mindOffline = false;
  let portal: Record<string,unknown> | undefined;
  let landing: Record<string,unknown> | undefined;
  const server = Bun.serve({ port: 0, hostname: "127.0.0.1", async fetch(request) {
    const { pathname, searchParams } = new URL(request.url);
    if (pathname === "/") return new Response('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width">' +
      '<link rel="stylesheet" href="/stage.css"><body data-voice="parchment" data-mode="light"><main></main><script type="module" src="/stage.js"></script>',
      { headers: { "content-type": "text/html" } });
    if (pathname === "/stage.css") return new Response(css, { headers: { "content-type": "text/css" } });
    if (pathname === "/stage.js") return new Response(js, { headers: { "content-type": "application/javascript" } });
    const json = (v: unknown) => Response.json(v);
    if (pathname === "/api/v1/auth/session") return json({ csrfToken: "fixture" });
    if (pathname === "/api/v1/connections") return json([{ id: "alternate", label: "Inland" }]);
    if (pathname === "/api/v1/settings/values" && request.method === "GET") return json({ values: { "turn.autoMendOnFault": false } });
    if (!pathname.startsWith(branch) && pathname !== "/api/v1/settings/values") return new Response(null,{status:404});
    const path = pathname.slice(branch.length);
    if (request.method !== "GET") {
      if (request.headers.get("x-rpe-csrf") !== "fixture") return new Response(null,{status:403});
      const body = await request.json() as Record<string,unknown>;
      sent.push({ method: request.method, path: path || pathname, body });
      if (path === "turns/1190/continue") return Response.json({ error: {
        code: "seat_fault", message: "Connection interrupted.", details: { artifactId: "paused", turnSeq: 1191,
          seatId: "person0", displayName: "Lida" } } }, { status: 502 });
      if (path === "portals") {
        portal = { ...body, portalId: "door" };
        return json({ ...portal, receiptId: "placed", headSeq: 1235 });
      }
      if (path === "portals/door") {
        portal = request.method === "DELETE" ? undefined : { ...portal, ...body };
        return json({ ...portal, receiptId: "changed", headSeq: 1238 });
      }
      if (path === "places/floor1/floor-plan" && (body.anchorZones as object[]).length === 3) {
        landing = (body.anchorZones as Record<string,unknown>[]).at(-1);
        return json({ receiptId: "linked", headSeq: 1236, realityId: "r1" });
      }
      if (path === "receipts/linked/undo") {
        landing = undefined;
        return json({ receiptId: "detached", headSeq: 1237, realityId: "r1" });
      }
      if (path === "cast/person0/desk/Watch.md") savedNote = String(body.contentMd);
      if (path === "actors/person0/window") return json(page([{ id: uuid, kind: "memory", role: "player",
        preview: "The first watch.", tokens: 98, dropped: body.action === "drop" }]));
      if (path === "gm/advance-clock" && body.dryRun) return json({ dryRun: true, clockEpochMs: 600000, previousClockMs: 0, headSeq: 1234 });
      return json({ headSeq: 1235, realityId: "r1", receiptId: uuid });
    }
    if (path === "chronicle") {
      perspectives.push(request.headers.get("x-rpe-step-into-seat"));
      return json({ ...page([turn]), headSeq: 1234, scene: withScene ? { ...scene, working } : undefined, gmEdits: [{ receiptId: "29ab814d-20d1-46d7-a85a-59ceb14a14f0", summary: "Placed the key." }] });
    }
    if (path === "table-turn") return json({ mode: "free_form", roundSeq: 1, turnOrderSeatIds: [], staged: [] });
    if (path === "decisions") return json(page([]));
    if (path === "showrunner-notes") return json({ content: "Keep the lamps dark.", revision: "1" });
    if (path === "wiki/articles") return json(page([]));
    if (path === "entities/picker") {
      const kinds = new Set((searchParams.get("kinds") ?? "person").split(","));
      const q = (searchParams.get("q") ?? "").toLowerCase();
      const pool = [...people, ...items.filter(i => i.kind !== "person")];
      const seen = new Set<string>();
      const matched = pool.filter(e => {
        if (seen.has(e.entityId)) return false;
        seen.add(e.entityId);
        return kinds.has(e.kind) && e.canonicalName.toLowerCase().includes(q);
      }).map(e => ({ entityId: e.entityId, displayName: e.canonicalName, kind: e.kind,
        seatId: e.kind === "person" ? e.entityId : undefined,
        placeId: "placeId" in e ? e.placeId : undefined,
        speakerColor: "speakerColor" in e ? e.speakerColor : undefined }));
      return json(page(matched));
    }
    if (path === "belongings" || path.endsWith("/belongings")) {
      const id = path === "belongings" ? "key" : path.split("/")[1];
      const found = [...items, ...people].find(e => e.entityId === id) ?? items[0];
      return json({ ...location, breadcrumb: location.breadcrumb.slice(1), entityId: found.entityId, canonicalName: found.canonicalName, asOfStateSeq: 1234,
        asOfTurnSeq: 1234, realityId: "r1", items: items.slice(0, 2), nextCursor: null, ownedVehicles: [],
        legalRelations: location.legalRelations.map(r => ({ ...r, displayName: r.toEntityId === "house" ? "Tide House" : "Lida" })) });
    }
    if (path.endsWith("/quick-inspector")) return json({ displayName: "Lida", realityId: "r1", roles: [] });
    if (path.endsWith("/beliefs")) return json(page([]));
    if (path === "cast") return json(page(searchParams.has("placeId") ? people.slice(0,7) :
      people.filter(p => p.canonicalName.toLowerCase().includes(searchParams.get("q")?.toLowerCase() ?? ""))));
    if (path === "places") return json(page(places));
    if (path.startsWith("places/") && !path.endsWith("/floor-plan") && !path.endsWith("/sensory-envelope")) {
      const id = path.slice("places/".length);
      const found = places.find(p => p.entityId === id) ?? places[1];
      return json({ ...found, asOfStateSeq: 1234, asOfTurnSeq: 1234, realityId: "r1", subtree: [], nextCursor: null,
        occupants: people.slice(0, 7), portals: portal ? [portal] : [], nextPortalCursor: null, ways: [], nextWayCursor: null,
        linkedWiki: [], nextWikiCursor: null, ownership: [] });
    }
    if (path.endsWith("/floor-plan")) return json({ scaleMeters: 1, walls: [{ from: { x: 10,y: 2 }, to: { x: 10,y: 6 } }],
      rooms: [{ name: "Watch room", x: 1,y: 1,width: 9,height: 10 }, { name: "Landing",x:10,y:1,width:9,height:10 }], fixtures: [],
      anchorZones: [{ name: "Study",posM: { x: 2,y: 7,z: 0 } }, { name: "Landing",posM: { x: 12,y: 6,z: 0 } }, ...landing ? [landing] : []],
      portals: portal ? [portal] : [] });
    if (path.endsWith("/sensory-envelope")) focuses.push(searchParams.toString());
    if (path.endsWith("/sensory-envelope")) return json({ partial: false, zones: [{ placeId: "floor1", actorId: "person3",
      clarity: "muffled", visible: true, hops: 0, acousticOverlay: { origin: people.find(p => p.entityId === searchParams.get("focusActorId"))?.physicalParent.pose ?? pose, clearRadiusM: 2.5, muffledRadiusM: 6 } }] });
    if (path === "entities") return json(page(searchParams.has("standing") ? [items[0]] : items));
    if (path.endsWith("/conservation")) return json(location);
    if (path === "epistemics/inspect") return json({ anchor: { turnSeq: 1190, beatIndex: 0, text: prose,
      hookChain: [{ receiptId: uuid, summary: "The keeper barred the door." }] },
      witnesses: ["heard_waiting","alerted_mid_scene","consolidated"].map((encodingState,i) => ({ encodingState,
        actorId: "person" + i, perceivedText: "A voice through the door.", sourceReceiptId: uuid,
        trippedStakeTelemetry: i === 1 ? "Fear of eviction" : undefined, memories: i === 2 ? [memory] : [], driftWarning: i === 1 })),
      outOfEarshotActorIds: ["person4"], horizon: [{ title: "A letter at first light" }] });
    if (path.endsWith("/mind") && mindOffline) return Response.json({ error: { code: "internal_fault", message: "Connection lost." } }, { status: 500 });
    if (path.endsWith("/mind")) return json({ rightNow: { tier3: { coreConvictions: ["Leave no one behind."] },
      slots: [{ slotId: "want", kind: "active_want", text: "Find the boat." }],
      competence: { domains: { night_navigation: { tier: "expert", basis: "A decade afloat" } }, hardLimitations: [], authorityGrants: [] },
      growth: [{ proposalId: "proposal", field: "conviction", proposedText: "Trust a second voice." }] },
      whatTheyKnow: { grounded: [], believesWronglyWarped: [memory], rumor: [], blindTo: [uuid] },
      whatTheyRemember: { ...page([memory]), pendingCount: 2 },
      inTheWorld: { ...people[0], location, inventory: [{ entityId: "key", name: "Brass key" }] } });
    if (path.endsWith("/desk")) return json(page([{ docPath: "Watch.md", bytes: 15 }]));
    if (path.endsWith("/desk/Watch.md")) return json({ contentMd: savedNote });
    if (path === "media") return json(page([]));
    if (path.startsWith("viewspecs/")) return json(page([{ blueprintId: "weather", viewSpec: { hostSlot: path.split("/")[1],
      nodes: [{ type: "BadgeStrip", badges: [{ label: "Mist over the harbor" }] }] } }]));
    if (path.startsWith("story/")) return json(page([{ title: "The long crossing", payload: { text: prose }, id: uuid }]));
    if (path === "realities") return json([{ realityId: "r1", label: "Harbour", activeScene: true },{ realityId: "r2", label: "Dream" }]);
    if (path === "turns/1191/forensics") return Response.json({ error: { code: "not_found", message: "Turn not yet released." } },{ status: 404 });
    if (path.endsWith("/forensics/calls/c1/zone/z3")) return json({ blocks: [{ text: "Zone 3 · Current Turn" }] });
    if (path.endsWith("/forensics")) return json({
      takeId: uuid,
      summary: { totalCalls: 1, weightedTokens: 1300, cacheHitRatio: 0.9, keyStateChanges: [{ kind: "door_closed", summary: "Door closed" }] },
      seatContextTrace: [{
        seatId: "person0", seatRole: "principal", beatIndex: 0,
        rememberedSlugs: [], enteredOrUpdatedSlugs: ["quay"], availableOpenedSlugs: [], availableUnopenedSlugs: [], withheldItems: [],
        zoneTokens: { 0: 90, 1: 90, 2: 90, 3: 90 },
      }],
      calls: [{ ...actor, callId: "c1", seatRole: "principal", beatIndex: 0, modelId: actor.model, createdAt,
        weightedTokens: 1300, source: "providerBilled", effort: "high", breakdown: [0,1,2,3].map(zone => ({ zone, estimatedTokens: 90 })) }],
      turnFaults: [], receipts: [{ receipt_id: uuid, op_kind: "door_closed" }], friction: [], interruption: {
        artifactId: "draft", preservedRequestId: "declined", seatFault: { seatId: "person0", displayName: "Lida" } },
    });
    if (path === "requests/declined") return json({ text: "The original request." });
    if (path === "actors") return offline ? Response.json({ error: { code: "internal_fault", message: "ENOENT" } }, { status: 500 }) :
      json(page([actor, { ...actor, seatId: "author", actorId: undefined, displayName: "Author", role: "company" }]));
    return new Response(null,{status:404});
  } });

  let chrome: Awaited<ReturnType<typeof launchChrome>> | undefined;
  try {
    chrome = await launchChrome();
    const { cdp } = chrome;
    const { targetId } = await cdp.send<{ targetId: string }>("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await cdp.send<{ sessionId: string }>("Target.attachToTarget", { targetId, flatten: true });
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
    const quote = JSON.stringify;
    const text = "document.body?.innerText";
    const frame = () => evaluate("new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))");
    const wait = async (condition: string) => {
      if (!await evaluate("new Promise(done => {const end=Date.now()+3200;function check(){if(" + condition +
        ")done(true);else if(Date.now()>end)done(false);else requestAnimationFrame(check)}check()})")) {
        throw Error(condition + "\n" + await evaluate(text) + JSON.stringify(failures));
      }
    };
    const has = (label: string) => wait(text + "?.includes(" + quote(label) + ")");
    const click = async (label: string) => {
      const button = '[...document.querySelectorAll("button,summary")].find(b => b.offsetWidth && !b.disabled && b.textContent.trim() === ' +
        quote(label) + ")";
      await wait(button);
      await evaluate(button + ".click()");
      await frame();
    };
    const input = async (selector: string, value: string) => {
      await wait("document.querySelector(" + quote(selector) + ")");
      await evaluate("(() => { const e = document.querySelector(" + quote(selector) + "); e.value = " + quote(value) +
        "; e.dispatchEvent(new Event(e.tagName === 'SELECT' ? 'change' : 'input',{bubbles:true})) })()");
      await frame();
    };
    async function size(width: number, height: number, deviceScaleFactor: number) {
      await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor, mobile: width < 768 });
      await frame();
    }
    async function inspect(key: string) {
      await frame();
      const rendered = await evaluate<string>(text + ' + "\\n" + [...document.querySelectorAll("[aria-label],[title]")]' +
        '.map(el=>el.getAttribute("aria-label") || el.getAttribute("title")).join("\\n")');
      // §6.6 requires turn numbers even after turn 999. All other technical keys stay collapsed.
      expect(auditHumanCopy(rendered.replace(/Turn #\d+/g,"Turn"))).toEqual([]);
      expect(rendered).not.toMatch(/\b(?:QuickJS|ViewSpec|JSON|SAVEPOINT|WASM)\b/i);
      expect(await evaluate("document.documentElement.scrollWidth <= innerWidth")).toBe(true);
      const zone = await evaluate<string[]>("[...document.querySelectorAll('button,summary,input,textarea,select')]" +
        ".filter(el => { const hit = el.type === 'checkbox' && el.closest('label') || el; return el.offsetWidth && (hit.offsetHeight < 44 || hit.offsetWidth < 44); }).map(el => el.outerHTML.slice(0,120))");
      expect({ key, zone }).toEqual({ key, zone: [] });
    }
    const visit = async (label: string, marker: string) => {
      const worldRoutes: Record<string, string> = { Map: "map", Conservation: "belongings/key", Cast: "cast", Story: "story" };
      const stageRoutes: Record<string, [string, string]> = {
        Campfire: ["campfire", "Campfire & Ensemble"],
        Epistemics: ["epistemics", "Epistemics"],
        "GM Desk": ["desk", "GM Desk & Triage"],
        Turns: ["forensics", "Turn Forensics"],
        Actors: ["sessions", "Standing Sessions"],
      };
      if (Object.hasOwn(worldRoutes, label)) {
        await evaluate("location.hash = " + quote(worldRoutes[label]));
        await frame();
      } else {
        const [slug, tab] = stageRoutes[label] ?? [label.toLowerCase(), label];
        if (await evaluate("!!document.querySelector('.st-nav')")) await click(tab);
        else {
          await evaluate("location.hash = " + quote(slug));
          await frame();
        }
      }
      await has(marker);
      await inspect(label.replaceAll(" ",""));
    };
    await size(1280,800,2);
    await send("Page.navigate", { url: server.url.href });
    await has("Idle · 7 on stage · 54 in world");
    await has("Cast Objections");
    await has("Private Whisper Knot");
    await has("Trial · 2d6");
    await inspect("Campfire");
    expect(await evaluate("[...document.querySelectorAll('.st-perspectives button')].map(b=>b.textContent)"))
      .toEqual(["Referee (All)", ...names.slice(0,5), "More perspectives (50) ▾"]);
    await click("More perspectives (50) ▾");
    await has("Author");
    await input('[aria-label="Search perspectives"]',"pilot 12");
    await click("Harbor pilot 12");
    await has("Viewing as Harbor pilot 12");
    await has(prose);
    expect(perspectives.at(-1)).toBe("person12");
    expect(await evaluate(text)).not.toMatch(/Keep the key hidden|Cast Objections|Outline & Draft/);
    await click("Return to Referee");
    await click("Outline & Draft");
    await has("Locked v3");
    await has("Departure");
    await click("Keep Beat");
    await has("Objection answered");
    expect(sent.at(-1)).toMatchObject({ path: "cast/person0/objections/decision", body: { disposition: "kept", expectedHeadSeq: 1234 } });
    working = true;
    await send("Page.reload");
    await has("Working…");
    await evaluate("scrollTo(0,document.body.scrollHeight)");
    await inspect("scrolled");
    await visit("Map","Edit Map");
    expect(await evaluate("document.querySelectorAll('nav[aria-label=\"Floor elevator\"] button').length")).toBe(20);
    expect(await evaluate("[...document.querySelectorAll('nav[aria-label=\"Floor elevator\"] button')].map(b=>b.textContent)")).toEqual(floorNames);
    await click("Lida");
    await has("Solid = Clear");
    await click("Oswin");
    await has("Dashed = Muffled");
    await inspect("focus");
    expect(await evaluate("document.querySelectorAll('.st-overlay path').length")).toBe(1);
    expect(await evaluate("document.querySelectorAll('.st-overlay circle').length")).toBe(2);
    expect(await evaluate("document.querySelector('.st-overlay').getAttribute('transform')")).toBe("translate(6 8)");
    await input('[aria-label="Focus a beat"]',"1190:0");
    await has("Selected beat");
    await has("Solid = Clear");
    expect(focuses).toEqual(["focusActorId=person0","focusActorId=person1","focusTurnSeq=1190&focusBeatIndex=0"]);
    expect(await evaluate("document.querySelectorAll('.st-overlay').length")).toBe(1);
    await evaluate('document.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape"}))');
    await wait("!document.querySelector('.st-overlay')");
    await click("Edit Map");
    const tool = '[aria-label="Drawing tool"]';
    await input(tool,"Wall");
    await click("Set point");
    await input(".st-building input[type=number]", "4.3");
    await click("Set point");
    await has("Floor plan updated");
    expect(sent.at(-1)).toMatchObject({ path: "places/floor1/floor-plan", method: "PUT", body: {
      walls: [{ from: { x: 10,y: 2 }, to: { x: 10,y: 6 } }, { from: { x: 0,y: 0 }, to: { x: 4,y: 0 } }] } });
    await input(tool, "Portal");
    await click("Set point");
    await input('[aria-label="Door name"]',"North door");
    await input('[aria-label="destination"]',"floor2");
    await input('[aria-label="Traversal"]',"cracked");
    await inspect("portal");
    await click("Add Portal");
    await has("North door · Cracked");
    expect(sent.at(-2)).toMatchObject({ path: "portals", body: { fromPlaceId: "floor1", toPlaceId: "floor2",
      permeability: { traversal: { state: "open", clearanceM: .1 }, visual: { state: "clear" }, acoustic: { attenuationDb: 0 } } } });
    expect(sent.at(-1)).toMatchObject({ method: "PUT", path: "places/floor1/floor-plan", body: { expectedHeadSeq: 1235 } });
    await click("Undo");
    await has("Portal and landing removed");
    expect(sent.slice(-2)).toMatchObject([{ method: "POST", path: "receipts/linked/undo", body: { expectedHeadSeq: 1236 } },
      { method: "DELETE", path: "portals/door", body: { expectedHeadSeq: 1237 } }]);
    await input(tool, "Token");
    await input('[aria-label="character"]',"person0");
    await click("Set point");
    await has("Token placed");
    expect(sent.at(-1)).toMatchObject({ method: "PUT", path: "entities/person0/pose", body: {
      pose: { posM: { x: 4, y: 0, z: 0 }, anchorZone: "Study", placeId: "floor1", facingDeg: 12 } } });
    await visit("Conservation","Granted Use");
    expect(await evaluate("[...document.querySelectorAll('.st-trail button')].map(b=>b.textContent)"))
      .toEqual(["Brass key","Coat Pocket","Lida","Study","Tide House"]);
    expect(await evaluate("document.querySelectorAll('progress').length")).toBe(2);
    await input('[aria-label="destination"]', "person0");
    await click("Transfer");
    await has("Transferred to Lida");
    expect(sent.at(-1)).toMatchObject({ path: "entities/key/transfer", body: { physicalParent: { mode: "inside", parentEntityId: "person0" } } });
    await click("Undo");
    await has("Change undone");
    expect(sent.at(-1)?.path).toBe("receipts/" + uuid + "/undo");
    await visit("Epistemics","Upcoming Horizons");
    for (const s of ["What Really Happened","What Was Recorded","What Each Character Believes","Heard · Waiting to Reflect","Alerted Mid-Scene","Consolidated",
      "Out of Earshot","Dramatic Irony","Self-Rationalized","Unverified Drift","Possible Future — Unknown to Cast"]) await has(s);
    await click("The keeper barred the door.");
    expect(await evaluate("document.querySelectorAll('.st-witnesses [data-match=true]').length")).toBe(3);
    await visit("Cast","Accept Growth");
    await has("Understudy Mode");
    await has("Core Convictions & Self");
    expect(await evaluate(`[...document.querySelectorAll('select option')].filter(o=>["off","spirit","mind"].includes(o.value))
      .map(o=>[o.value,o.textContent])`)).toEqual([["off","Off"],["mind","Inner Mind Only"],["spirit","Act Within Intent"]]);
    await click("Step Into Seat");
    expect(await evaluate("document.title")).toBe("Lida");
    await click("Promote → Principal");
    await has("Lida promoted to Principal");
    expect(sent.at(-1)?.path).toBe("cast/ensembles/crew/members/person0/promote");
    await input(".st-stage textarea", "Bring home the crew.");
    await click("Save");
    await has("Active mind updated");
    expect(sent.at(-1)).toMatchObject({ method: "PATCH", path: "cast/person0/tier1/want", body: { text: "Bring home the crew." } });
    await click("What They Know");
    await has("Dramatic Irony");
    await click("All Tracked Secrets");
    await has("Blind To");
    await inspect("knowledge");
    await click("What They Remember");
    await has("Warped from");
    await has("Pending Reflection");
    expect(await evaluate(text)).not.toContain("(D49)");
    await click("Private Desk");
    await click("Watch.md · 15 bytes");
    await wait("document.querySelector('textarea')?.value==='A private page.'");
    await input("textarea","# Private watch");
    mindOffline = true;
    await evaluate('dispatchEvent(new Event("shore/dawn"))');
    await has("Connection lost.");
    expect(await evaluate("document.querySelector('textarea').value")).toBe("# Private watch");
    mindOffline = false;
    await click("Refresh");
    await click("Save note");
    await has("Private note saved");
    expect(savedNote).toBe("# Private watch");
    await click("In the World");
    await has("Open Standing Session");
    await has("Mist over the harbor");
    await visit("Story","The long crossing");
    await click("Add Volume");
    await input("form select","Arc");
    await input("form input[required]","The lighthouse");
    await click("Save Arc");
    await has("Arc saved");
    expect(sent.at(-1)).toMatchObject({ method: "POST", path: "story/chronicle-spine", body: {
      title: "The lighthouse", payload: { category: "Arc" } } });
    for (const [tab,btn] of [["Dramatic Tracks & Living Horizons","Add Thread"],["World Agenda & Clocks","Add Time due"]] as const) {
      await click(tab);
      await has(btn);
    }
    await visit("GM Desk","Create Person or Item");
    await has("Placed the key.");
    await has("Mist over the harbor");
    await input('input[type=number]',"10");
    await click("Test Preview");
    await has("World time");
    expect(sent.at(-1)?.body).toMatchObject({ dryRun: true, realityId: "r1", elapsedMs: 600000 });
    await click("Advance World Clock");
    await has("World clock advanced");
    expect(sent.at(-1)?.body).toMatchObject({ dryRun: false, realityId: "r1", elapsedMs: 600000, expectedHeadSeq: 1234 });
    await visit("Turns","Hands-Off Auto-Mend");
    expect(await evaluate(text)).not.toMatch(/\(D6[01]\)/);
    for (const s of ["1 total calls","1,300 weighted tokens","90% cache hit","Run Pending Updates"]) await has(s);
    expect(await evaluate(text)).toMatch(/Turn #1190 · Scene · 02\/10\/2026, \d+:\d{2} [AP]M/);
    await evaluate('document.querySelector("input[type=checkbox]").click()');
    await has("Automatic recovery updated");
    expect(sent.at(-1)).toMatchObject({ method: "PUT", path: "/api/v1/settings/values", body: {
      scope: "branch", branchId: "dawn", worldId: "shore", values: { "turn.autoMendOnFault": true } } });
    await click("Causal Changes & Hook Firings");
    for (const s of ["Provider Declined This Call","Re-Authenticate in Antigravity & Retry Seat","door closed","Mist over the harbor"]) await has(s);
    await click("Inspect Preserved Request");
    await has("The original request.");
    await input(".callout select","alternate");
    await click("Retry With Fallback Connection");
    await has("Turn recovery submitted");
    expect(sent.at(-1)).toMatchObject({ path: "turns/1190/recover", body: {
      artifactId: "draft", action: "fallback_connection_retry", replacementConnectionId: "alternate" } });
    await click("Inspect call layers");
    await click("Current Turn");
    await has("Zone 3 · Current Turn");
    await click("×");
    await inspect("expanded");
    await click("Run Pending Updates");
    await has("Pending updates processed");
    expect(sent.at(-1)?.path).toBe("turns/1190/run-pending-updates");
    await visit("Actors","12,450 / 128,000 tokens");
    await click("Context Window");
    await click("Drop from memory");
    await click("Restore");
    await has("Drop from memory");
    expect(sent.at(-1)).toMatchObject({ path: "actors/person0/window", body: { action: "restore", entryId: uuid } });
    offline = true;
    await send("Page.reload");
    await has("Actors unavailable");
    await inspect("offline");
    offline = false;
    await click("Retry");
    await has("Tidy memory");
    expect(await evaluate(text)).not.toContain("ENOENT");

    await size(768,1024,2);
    await evaluate('location.hash = "map"');
    await frame();
    await click("Lida");
    await has("Solid = Clear");
    await inspect("tablet");
    await size(440,956,3);
    await has("Study · 3 people");
    await inspect("clusters");
    await click("Floor Plan");
    await wait("document.querySelector('.st-overlay')");
    await inspect("mobile");
    await evaluate('location.hash = "epistemics"');
    await has("Out of Earshot");
    await evaluate("document.querySelector('.st-witnesses').scrollIntoView()");
    await inspect("swipe");
    for (const [tab,marker] of [["Cast","Accept Growth"],["Story","The long crossing"],["GM Desk","Create Person or Item"],
      ["Turns","Run Pending Updates"],["Actors","Context Window"],["Conservation","Granted Use"]]) {
      await visit(tab,marker);
    }
    await size(356,800,2);
    await evaluate('location.hash = "campfire"');
    await has("Working…");
    await inspect("drawer");
    await click("Director controls");
    await click("Continue");
    await click("Review interrupted turn");
    await has("Turn not yet released.");
    await click("Re-Authenticate in Antigravity & Retry Seat");
    await has("Turn recovery submitted");
    expect(sent.at(-1)).toMatchObject({ path: "turns/1191/recover", body: {
      artifactId: "paused", action: "retry_seat", seatId: "person0" } });
    withScene = false;
    await size(440,956,3);
    await click("Campfire & Ensemble");
    await has("Activity unavailable");
    await has(prose);
    await inspect("mobile-Campfire");
    expect(await evaluate(text)).not.toMatch(/Cast Objections|Keep the key hidden|Working…/);
    expect(failures).toEqual([]);
  } finally {
    await chrome?.close();
    server.stop(true);
  }
}, 60000);
