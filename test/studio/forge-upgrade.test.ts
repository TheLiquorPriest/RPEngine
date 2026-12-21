// UX-SPEC §§1.3, 4.3, 7.5, 9.15 and 10–12. Exercise the browser clients against
// a stateful, invented branch over HTTP. The live persistence gate belongs to API integration.
import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createRpeV5Server } from "../../src/api";
import { ALL_FIRST_PARTY_BLUEPRINTS } from "../../src/blueprints";
import { launchChrome } from "../../scripts/proof/browser/chrome";
import { validateViewSpec, VIEW_SPEC_HOST_SLOTS, type ViewSpecDocument } from "../../src/blueprints/viewspec";
import { auditHumanCopy, VOICES } from "../../src/studio/tokens";
import { budgetFault, StudioError } from "../../src/studio/workshop/http";
import type { Blueprint, BlueprintDraft, EvolutionCommit, SandboxScenario } from "../../src/studio/workshop";
import type { UpgradeReport } from "../../src/studio/upgrade";

const branch = "/api/v1/worlds/strait/branches/winter";
const forge = branch + "/workshop/blueprints";
const seed = "3228e6f9-3456-4025-aa7a-1182555b7594";
const grow = "grow_plants";
const fault = {
  blueprintId: "harvest", hookOrVerb: "growth_check", limitKind: "cpu_fuel", rollbackConfirmed: true,
  plainRemediation: "Reduce the number of growth checks before running another season.",
} as const;
const report: UpgradeReport = {
  worldId: "strait", branchId: "winter", backupVerified: true, sourceUntouched: true,
  worlds: 6, branches: 36, turns: 1190, castMinds: 54, floorPlans: 20, financialAccounts: 516,
  centDrift: 0, legacyMinds: 54,
  tables: ["rpe_world", "rpe_cast_tier2_memory", "rpe_blueprint_component"].map((table, i) => ({
    table, sourceCount: [6, 10052, 1880][i], targetCount: [6, 10052, 1880][i],
    verified: true, sha256: new Bun.CryptoHasher("sha256").update(table).digest("hex"),
  })),
  lorebooks: [{ id: "winter_tales", title: "The lighthouse keeper’s private winter log" }, { id: seed, title: "Coastal customs" }],
};
const rule: Blueprint = {
  blueprintId: "harvest", title: "Orchards & harvests", mounted: true, semver: "1.0.0",
  summary: "Each orchard follows the seasons. A cold spring holds back the blossom, and the first frost ends the harvest. A grower can shelter a young tree before the tide turns.",
  source: "function harvest(fruit) { return fruit + 1; }",
  viewSpecs: VIEW_SPEC_HOST_SLOTS.map((hostSlot, i): ViewSpecDocument => ({ hostSlot, nodes: [
    { type: "MetricRow", items: [
      { label: "Autumn yield", value: i + 4, unit: "baskets" },
      { label: "Winter stores", value: { kind: "vague", prose: "A few crates of pears", band: "modest" } },
    ] },
    ...(i ? [] : [{ type: "ActionButton" as const, variant: "primary" as const, label: "Try early blossom",
      audience: "pov_actor" as const, verb: grow, args: { count: 2 } }]),
  ] })),
  granularity: "narrative", ruleBindingPolicy: "log_and_reconcile", approvalPolicy: { [grow]: "auto" },
  clauses: ["Frost closes the harvest. Sheltered trees keep their fruit for one more week."],
  hooks: [{ id: "growth_check", label: "Seasonal growth", paused: false }],
  verbs: [{ verb: grow, label: "Grow plants", audience: "pov_actor", defaults: { count: 2 } }],
  bestiary: [{ title: "Pear tree", summary: "A hardy tree for the salt air.",
    traits: [{ label: "Harvest window", value: "A fortnight after the autumn equinox" }] }],
};
const notes = ["Let a late harvest run into the first week of winter.", "Shelter smaller trees from salt spray."];
const entry = `
  import { h, Fragment, render } from "preact";
  import "./src/studio/tokens/studio.css";
  import { WorkshopBlueprintForge, createHttpWorkshopClient } from "./src/studio/workshop";
  import { UpgradeCard, createHttpUpgradeClient } from "./src/studio/upgrade";
  const upgrade = createHttpUpgradeClient("");
  const host = {
    async describeChange(rule, description) {
      return { ...rule, description, semver: "1.1.0", source: rule.source.replace("+ 1", "+ 2") };
    },
    openBlueprint(id) { location.hash = "blueprints/" + id; },
    openEntity(id) { location.hash = "wiki/" + id; },
    openReceipt(id) { location.hash = "receipts/" + id; },

    illustration(id) { return h("img", { alt: "", src: "/api/v1/media/" + id }); },
    moveToken(id, room, x, y) {
      const token = document.querySelector("[data-token='" + id + "']");
      token.dataset.room = room;
      token.setAttribute("transform","translate(" + x + " " + y + ")");
    }
  };
  function mount() {
    const client = createHttpWorkshopClient("", "strait", location.hash === "#spring" ? "spring" : "winter");
    render(h(Fragment, null, h(WorkshopBlueprintForge, {client,host:{...host, page:client.getViewSpecs}}), h(UpgradeCard, {client:upgrade})), document.querySelector("main"));
  }
  addEventListener("hashchange", mount);
  mount();
`;

test("a limit is presented as rolled back only on explicit confirmation", () => {
  const error = (rollbackConfirmed: boolean) => new StudioError({
    code: "blueprint_budget_fault", message: "Check this rule.", details: { ...fault, rollbackConfirmed },
  });
  expect(budgetFault(error(true))).toEqual(fault);
  expect(budgetFault(error(false))).toBeUndefined();
  expect(budgetFault(new Error())).toBeUndefined();
});

test("BlueprintWorkbench accepts the real panel and action cards for every first-party rule", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "studio-cards-")), ownerKey = crypto.randomUUID();
  const uiDir = join(dataDir, "ui");
  try {
    const build = await Bun.build({ entrypoints: ["src/studio/shell/main.tsx"], outdir: uiDir, target: "browser",
      jsx: { importSource: "preact", runtime: "automatic" } });
    expect(build.success).toBe(true);
    await Bun.write(join(uiDir, "index.html"), '<link rel="stylesheet" href="main.css"><div id="studio"></div><script type="module" src="main.js"></script>');
    await using app = await createRpeV5Server({ dataDir, uiDir, databaseUrl: "", port: 0, ownerKey });
    const headers = { "content-type": "application/json", authorization: "Bearer " + ownerKey };
    const api = app.url + "/api/v1";
    const world = await fetch(api + "/worlds", { method: "POST", headers,
      body: JSON.stringify({ starterId: "modern_slice_of_life" }) });
    const { worldId, branchId } = await world.json() as { worldId: string; branchId: string };
    const path = api + "/worlds/" + worldId + "/branches/" + branchId + "/blueprints";
    const items: Blueprint[] = [];
    let cursor: string | null = null;
    do {
      const roster = await fetch(path + (cursor ? "?cursor=" + encodeURIComponent(cursor) : ""), { headers });
      const page = await roster.json() as { items: Blueprint[]; nextCursor: string | null };
      items.push(...page.items);
      cursor = page.nextCursor;
    } while (cursor);
    expect(items.map(r => r.blueprintId).sort()).toEqual(ALL_FIRST_PARTY_BLUEPRINTS.map(b => b.id).sort());
    expect(items).toHaveLength(12);
    const chrome = await launchChrome();
    try {
      const { cdp } = chrome;
      const target = await cdp.send<{ targetId: string }>("Target.createTarget", { url: "about:blank" });
      const { sessionId } = await cdp.send<{ sessionId: string }>("Target.attachToTarget", { ...target, flatten: true });
      await cdp.send("Network.enable", {}, sessionId);
      await cdp.send("Network.setExtraHTTPHeaders", { headers }, sessionId);
      await cdp.send("Page.navigate", { url: app.url + "/ui/#/w/" + worldId + "/b/" + branchId + "/workshop/blueprints" }, sessionId);
      const gate = await cdp.send<{ result: { value: boolean } }>("Runtime.evaluate", {
        awaitPromise: true, returnByValue: true, expression: `(async () => {
          for (let i=0; i<150 && !document.querySelector("dialog[open]"); i++) await new Promise(requestAnimationFrame);
          const dialog = document.querySelector("dialog[open]");
          if (!dialog?.innerText.includes("Peek Behind the Curtain") || document.querySelector(".forge-roster")) return false;
          [...dialog.querySelectorAll("button")].find(b => b.textContent === "Showrunner (Veil Open)")?.click();
          for (let i=0; i<60 && !document.querySelector("dialog[open]")?.innerText.includes("Lift Curtain"); i++) await new Promise(requestAnimationFrame);
          [...document.querySelector("dialog[open]").querySelectorAll("button")].find(b => b.textContent === "Lift Curtain")?.click();
          return true;
        })()`,
      }, sessionId);
      expect(gate.result.value).toBe(true);
      for (const card of items) {
        const { result, exceptionDetails } = await cdp.send<{ result: { value: unknown }; exceptionDetails?: unknown }>(
          "Runtime.evaluate", { awaitPromise: true, returnByValue: true, expression: `(async () => {
            const wait = () => new Promise(done => requestAnimationFrame(done));
            const find = () => [...document.querySelectorAll(".forge-roster strong")].find(el => el.textContent === ${JSON.stringify(card.title)});
            for (let n=0; n<150 && !find(); n++) {
              const next = [...document.querySelectorAll(".forge-library button")].find(b => b.textContent === "Next");
              if (next) next.click();
              await wait();
            }
            find().click();
            await wait();
            document.querySelector(".forge-depth button:last-child").click();
            await wait();
            const editor = document.querySelector('[aria-label="Blueprint Workbench"]');
            return {
              valid: editor.innerText.includes("Panel checks passed") && !editor.innerText.includes("This view needs attention"),
              errors: [...editor.querySelectorAll('[role="status"] [data-tone="warn"],[role="alert"]')].map(el => el.innerText)
            };
          })()` }, sessionId);
        expect(exceptionDetails, card.title).toBeUndefined();
        expect(result.value, card.title).toEqual({ valid: true, errors: [] });
      }
    } finally { await chrome.close(); }
  } finally { rmSync(dataDir, { recursive: true, force: true }); }
}, 30000);

test("Workshop and Upgrade over HTTP in Chrome at four sizes in eight palettes", async () => {
  const build = await Bun.build({ entrypoints: ["forge.tsx"], files: { "forge.tsx": entry },
    target: "browser", format: "iife", jsx: { importSource: "preact", runtime: "automatic" } });
  expect(build.success).toBe(true);
  const js = await build.outputs.find(o => o.path.endsWith(".js"))!.text();
  const css = await build.outputs.find(o => o.path.endsWith(".css"))!.text();
  const page = (items: unknown[]) => Response.json({ items, asOfTurnSeq: 1190, realityId: "r1", nextCursor: null });
  let current = structuredClone(rule), head = 1190, pears = 3;
  let saved: Blueprint | undefined;
  let lastScenario: SandboxScenario | undefined;
  let applied: EvolutionCommit | undefined;
  let imported: string[] = [], minds = 0, sessionReads = 0, writes = 0, seeded = 0;
  let offline = false, drift = 0;
  const requests: string[] = [];
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(req) {
    const path = new URL(req.url).pathname;
    if (path === "/") return new Response('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/app.css">' +
      '<body data-voice="parchment" data-mode="light"><main class="wrap"></main><script src="/app.js"></script>', { headers: { "content-type": "text/html" } });
    if (path === "/app.js") return new Response(js, { headers: { "content-type": "application/javascript" } });
    if (path === "/app.css") return new Response(css, { headers: { "content-type": "text/css" } });
    requests.push(req.method + " " + path);
    if (path === "/api/v1/auth/session") {
      sessionReads++;
      return Response.json({ csrfToken: seed });
    }
    if (req.method !== "GET" && req.headers.get("x-rpe-csrf") !== seed) return new Response(null, { status: 403 });
    const data = req.method === "GET" ? undefined : await req.json();
    if (path === "/api/v1/upgrade/report") return Response.json({ ...report, centDrift: drift });
    if (path === "/api/v1/worlds") return page([{ worldId: "strait", title: "Winter Strait" }]);
    if (path === "/api/v1/worlds/strait/branches") return page([{ branchId: "winter", label: "Winter", disposition: "live" }]);
    if (path === branch + "/wiki/collections") return page([{ collectionId: "winter_tales", title: "Winter tales", epistemicTier: "meta_secret" }]);
    if (path === "/api/v1/upgrade/triage-books") return Response.json({ headSeq: head });
    if (path === "/api/v1/upgrade/import-lorebooks") {
      imported = data.lorebookIds;
      return Response.json({ importedCollections: imported.length, convertedSecretBlocks: imported.length * 3 });
    }
    if (path === "/api/v1/upgrade/crystallize-minds") {
      minds += report.legacyMinds;
      return Response.json({ upgradedCast: minds });
    }
    if (path === branch + "/blueprints") {
      if (offline) return Response.json({ error: { code: "internal_fault", message: "The rule list is temporarily unavailable." } }, { status: 500 });
      return page([current, { ...rule, title: "Winter storms and the lighthouse watch", blueprintId: "weather", mounted: false,
        granularity: "off", bestiary: [], viewSpecs: [] }]);
    }
    if (path === "/api/v1/worlds/strait/branches/spring/blueprints") return page([{ ...rule, title: "Spring flowers" }]);
    if (path === branch + "/blueprints/harvest/config" && req.method === "PATCH") {
      if (data.hook) current.hooks = current.hooks.map(h => h.id === data.hook.hookOrVerb ? { ...h, paused: data.hook.paused } : h);
      else current = { ...current, ...data };
      return Response.json(current);
    }
    if (path.startsWith(branch + "/viewspecs/")) return page(current.viewSpecs.filter(v => path.endsWith("/" + v.hostSlot))
      .map(viewSpec => ({ blueprintId: current.blueprintId, viewSpec })));
    if (path === branch + "/blueprints/harvest/verbs/" + grow + "/invoke" && data.dryRun) {
      return Response.json({ wordedPreview: "Expect " + (pears + data.args.count) + " baskets.", estimatedCascadeCalls: 1,
        beforeAfterDiff: [{ entityId: seed, label: "North bank", field: "Pears", before: pears, after: pears + data.args.count }] });
    }
    if (path === branch + "/friction") return page([...notes, "Already reviewed"].map((summary, i) => ({
      summary, turnSeq: 1188 + i, frictionId: "note_" + i, detailsJsonb: { surface: "orchard_growth" },
      seededBlueprintDraftId: i === 2 ? seed : null,
    })));
    if (path === forge + "/seed-from-friction") {
      seeded++;
      const description = data.frictionIds.map((id: string) => notes[Number(id.split("_")[1])]).join(" ");
      return Response.json({ rule: current, draft: { ...current, description, semver: "1.2.0",
        source: current.source.replace("+ 1", "+ 3") } });
    }
    if (path === forge + "/validate") {
      const draft: BlueprintDraft = data;
      const errors = draft.viewSpecs.flatMap(view => validateViewSpec(view).errors);
      const compiled = (() => {
        try { new Bun.Transpiler({ loader: "js" }).transformSync(draft.source); return true; } catch { return false; }
      })();
      return Response.json({ compiled, errors });
    }
    if (path === forge + "/harvest/test-preview") {
      const scenario: SandboxScenario = lastScenario = data;
      if (scenario.ticks > 5) return Response.json({ error: { code: "blueprint_budget_fault", details: fault,
        message: "The growth rule took too many steps." } }, { status: 422 });
      let after = pears;
      const outcomes = Array.from({ length: scenario.ticks }, (_, i) => {
        after += scenario.invocations.filter(v => v.tick === i + 1).reduce((sum, v) => sum + Number(v.args.count), 0);
        return { tick: i + 1, summary: "The orchard holds " + after + " baskets." };
      });
      return Response.json({ outcomes, seed, beforeAfterDiff: [{ entityId: seed, label: "North bank", field: "pearCount", before: pears, after },
        { entityId: "south_bank", field: "fruit_stock", before: 8, after: 9 }] });
    }
    if (path === forge + "/harvest/evolve-preview") return Response.json({
      blueprintId: data.blueprintId, oldVersion: current.semver, newVersion: data.semver, headSeq: head, realityId: "r1",
      changes: [{ entityId: seed, label: "North bank", field: "Pears", before: pears, after: pears + 3 },
        { entityId: "south_bank", label: "South bank orchard beyond the abandoned ferry house", field: "Shelter",
          before: "Open to the wind at high tide", after: "Protected by the new sea wall through the first frost" }],
    });
    if (path === forge + "/harvest/evolve-commit" && data.expectedHeadSeq === head && data.oldVersion === current.semver) {
      applied = data;
      writes++;
      saved = current;
      current = { ...current, ...data.draft };
      pears = data.overrides.find((v: { entityId: string }) => v.entityId === seed)?.value ?? pears + 3;
      return Response.json({ headSeq: ++head, realityId: "r1", receiptId: seed, wordedSummary: "The orchard now holds " + pears + " baskets." });
    }
    if (path === branch + "/receipts/" + seed + "/undo" && data.expectedHeadSeq === head && data.realityId === "r1" && saved) {
      current = saved;
      saved = undefined;
      pears = 3;
      return Response.json({ headSeq: ++head, realityId: "r1", receiptId: crypto.randomUUID() });
    }
    return new Response(null, { status: 404 });
  } });
  const downloads = mkdtempSync(join(tmpdir(), "forge-download-"));
  let chrome: Awaited<ReturnType<typeof launchChrome>> | undefined;
  try {
    chrome = await launchChrome();
    const { cdp } = chrome;
    let downloaded = false;
    cdp.on("Browser.downloadProgress", event => { if (event.state === "completed") downloaded = true; });
    await cdp.send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: downloads, eventsEnabled: true });
    const { targetId } = await cdp.send<{ targetId: string }>("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await cdp.send<{ sessionId: string }>("Target.attachToTarget", { targetId, flatten: true });
    const send = (method: string, params: object = {}) => cdp.send(method, params, sessionId);
    const failures: unknown[] = [];
    cdp.on("Runtime.exceptionThrown", e => failures.push(e.exceptionDetails));
    await send("Runtime.enable");
    await send("Page.enable");
    await send("Emulation.setTouchEmulationEnabled", { enabled: true });
    const evaluate = async <T = unknown>(expression: string) => {
      const result = await cdp.send<{ result: { value: T }; exceptionDetails?: unknown }>("Runtime.evaluate",
        { expression, awaitPromise: true, returnByValue: true }, sessionId);
      if (result.exceptionDetails) throw Error(expression + JSON.stringify(result.exceptionDetails));
      return result.result.value;
    };
    const text = "document.body?.innerText";
    async function wait(condition: string) {
      const ok = await evaluate(`new Promise(done => {
        const end = Date.now() + 3200;
        function test() {
          if (${condition}) done(true);
          else if (Date.now() > end) done(false);
          else requestAnimationFrame(test);
        }
        test();
      })`);
      if (!ok) throw Error(condition + "\n" + await evaluate(text) + JSON.stringify(failures));
    }
    const has = (label: string) => wait(text + "?.includes(" + JSON.stringify(label) + ")");
    const frame = () => evaluate("new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))");
    const click = async (label: string) => {
      await has(label);
      await evaluate(`[...document.querySelectorAll("button, summary")].find(b =>
        b.offsetWidth && b.textContent.trim() === ${JSON.stringify(label)}).click()`);
      await frame();
    };
    const input = async (selector: string, value: string) => {
      await evaluate(`(() => { const el=document.querySelector(${JSON.stringify(selector)});
        el.value = ${JSON.stringify(value)};
        el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', {bubbles:true}));
      })()`);
      await frame();
    };
    const size = async (width: number, height: number, deviceScaleFactor: number) => {
      await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor, mobile: false });
      await frame();
    };
    const inspect = async (width: number) => {
      const rendered = await evaluate<string>(`document.body.innerText.replace(document.querySelector(".forge-code[open]")?.innerText ?? "", "") +
        "\\n" + [...document.querySelectorAll("[aria-label],[title]")]
        .map(el=>el.getAttribute("aria-label") || el.title).join("\\n")`);
      expect(auditHumanCopy(rendered)).toEqual([]);
      expect(rendered).not.toMatch(/\b(?:QuickJS|ViewSpec|JSON|SAVEPOINT|WASM)\b/i);
      expect(rendered).not.toContain(report.tables[0].sha256);
      expect(await evaluate("document.documentElement.scrollWidth")).toBe(width);
      expect(await evaluate(`Array.from(document.querySelectorAll("button, input, select, summary, textarea, [role=button]"))
        .filter(el=>{const r=el.getBoundingClientRect();return r.width && (r.width<43.99 || r.height<43.99 || r.right>innerWidth+.1 || r.left<-.1)})
        .map(el=>el.outerHTML.slice(0,160))`)).toEqual([]);
    };
    await size(1280, 800, 2);
    await send("Page.navigate", { url: server.url.href });
    await has("Try early blossom");
    await has("$0.00 drift verified");
    expect(sessionReads).toBe(0);
    expect(requests.filter(r => r.includes("/viewspecs/"))).toHaveLength(1);
    await click("Try early blossom");
    await has("Expect 5 baskets.");
    await click("Dismiss preview");
    expect(pears).toBe(3);
    await click("Table verification · 3 of 3 passed");
    expect(await evaluate(text)).toContain("Original 10,052");
    const sizes = [[1280, 800, 2], [768, 1024, 2], [440, 956, 3], [356, 800, 2]];
    const voices = Object.keys(VOICES);
    async function matrix(selector: string) {
      for (const [w, h, s] of sizes) {
        await size(w, h, s);
        await evaluate(`document.querySelector(${JSON.stringify(selector)}).scrollIntoView({block:"start"})`);
        for (const voice of voices) for (const mode of ["light", "dark"]) {
          await evaluate(`Object.assign(document.body.dataset,{voice:"${voice}",mode:"${mode}"})`);
          await inspect(w);
        }
      }
    }
    await matrix(".forge");
    await matrix(".upgrade-card");
    await click("Choose books · 2 selected");
    await evaluate("document.querySelectorAll('.upgrade-card input')[1].click()");
    await matrix(".upgrade-options");
    await click("Import World Books into Living Wiki");
    await has("Secret blocks converted · 3");
    expect(imported).toEqual(["winter_tales"]);
    expect(await evaluate('document.querySelectorAll(".upgrade-card input").length')).toBe(1);
    await evaluate("document.querySelector('.upgrade-card input').click()");
    await click("Import World Books into Living Wiki");
    await has("Secret blocks converted · 6");
    expect(imported).toEqual([seed]);
    await has("Review cast memories and preview the cost");
    await click("Download Checksum Report");
    for (let i = 0; i < 100 && !downloaded; i++) await Bun.sleep(20);
    expect(downloaded).toBe(true);
    const file = Bun.file(join(downloads, "migration-checksum-report.json"));
    expect(await file.json()).toEqual(report);
    await click("Blueprints");
    await evaluate('document.querySelectorAll(".forge-roster button")[1].click()');
    await has("Choose a tracking level");
    await click("Blueprints");
    expect(await evaluate('document.querySelector(".forge-roster button[aria-current=page] strong").textContent')).toContain("Winter storms");
    await evaluate('document.querySelector(".forge-roster button").click()');
    await has("Try early blossom");
    await frame();
    await evaluate('document.querySelector(".forge-depth button").focus()');
    for (const type of ["rawKeyDown", "keyUp"]) await send("Input.dispatchKeyEvent", { type, key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
    expect(await evaluate("document.activeElement.textContent")).toBe("How this rule works");
    for (const type of ["keyDown", "keyUp"]) await send("Input.dispatchKeyEvent", {
      type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: type === "keyDown" ? "\r" : "",
    });
    await has("Granularity");
    for (const level of ["Off", "Narrative", "Detailed", "Simulation"]) {
      await click(level);
      await wait(`document.querySelector(".forge-levels [aria-pressed=true]")?.innerText==="${level}"`);
    }
    await input(".forge-controls > label select", "hard_stop_before_release");
    await wait('document.querySelector(".forge-controls > label select").value==="hard_stop_before_release"');
    await input(".forge-controls fieldset select", "owner_confirm");
    await wait('document.querySelector(".forge-controls fieldset select").value==="owner_confirm"');
    expect(current.approvalPolicy[grow]).toBe("owner_confirm");
    expect(current.ruleBindingPolicy).toBe("hard_stop_before_release");
    expect(current.granularity).toBe("simulation");
    await click("Archetype stencils · 1");
    await has("Pear tree");
    await matrix(".forge-controls");
    await click("Add action");
    await input(".forge-sandbox .forge-pair input", "3");
    await input(".forge-sandbox .forge-pair label:nth-child(2) input", "12");
    await click("Test Preview");
    await has("The orchard holds 5 baskets.");
    await has("Pear count");
    await has("South bank");
    await has("Fruit stock");
    expect(await evaluate('document.querySelector(".forge-sandbox code").textContent')).toContain(seed);
    expect(lastScenario).toEqual({ previewPosture: "workshop", ticks: 3, clockAdvanceMs: 43200000, invocations: [{ tick: 1, verb: grow, args: { count: 2 } }] });
    expect(await evaluate(text)).toContain("Canon Untouched");
    expect(pears).toBe(3);
    await matrix(".forge-sandbox");
    await click("Simulation settings");
    await input(".forge-sandbox .forge-pair input", "6");
    await click("Test Preview");
    await has("your scene prose is intact.");
    await matrix(".forge-fault");
    await click("Pause Faulting Rule & Let GM Adjudicate");
    await has("Rule paused.");
    expect(current.hooks[0].paused).toBe(true);
    await click("Open in Blueprint Forge");
    await has("Rule compiled");
    await click("How this rule works");
    await click("Resume Seasonal growth");
    await wait('!document.body.innerText.includes("Resume Seasonal growth")');
    expect(current.hooks[0].paused).toBe(false);
    await click("Friction notes");
    await has(notes[1]);
    expect(await evaluate(text)).not.toContain("Already reviewed");
    await evaluate('document.querySelectorAll(".forge-note input").forEach(el=>el.click())');
    await matrix(".forge-note");
    await click("Seed Blueprint Fix From Friction");
    await has(notes.join(" "));
    expect(seeded).toBe(1);
    await has("Rule compiled");
    const code = ".forge-code textarea", json = ".forge-code label:nth-child(2) textarea";
    await evaluate('document.querySelector(".forge-code summary").click()');
    expect(await evaluate('document.querySelector(".forge-code textarea").value')).toContain("+ 3");
    await matrix(".forge-code");
    await input(code, "function (");
    await has("Check the rule logic");
    await input(code, rule.source.replace("+ 1", "+ 3"));
    await input(json, "{");
    await has("Check the panel layout");
    const doc = JSON.stringify(rule.viewSpecs[0]);
    await input(json, doc.replace("Autumn yield", "autumn_yield"));
    await has("Use a readable name");
    expect(await evaluate(text)).not.toContain("Preview Rule Update");
    await input(json, doc);
    await has("Panel checks passed");
    await has("Rule compiled");
    await evaluate('document.querySelector(".forge-code summary").click()');
    for (const [i, slot] of VIEW_SPEC_HOST_SLOTS.entries()) {
      await input(".forge-panel-picker select", slot);
      expect(await evaluate('document.querySelector(".metrics dd").innerText')).toContain(String(i + 4));
    }
    await matrix(".forge-panel-picker");
    await click("Preview Rule Update");
    await has("Closed turns 1–1,190 stay frozen at v1.0.0");
    await input(".forge-amend select", "custom");
    await input(".forge-amend input", "");
    expect(await evaluate("document.querySelector('.forge-amend .primary').disabled")).toBe(true);
    await input(".forge-amend input", "8");
    await matrix(".forge-amend");
    await click("Apply Rule Update (Undoable)");
    await has("The orchard now holds 8 baskets.");
    expect(writes).toBe(1);
    expect(applied).toMatchObject({ expectedHeadSeq: 1190, realityId: "r1", oldVersion: "1.0.0",
      overrides: [{ entityId: seed, field: "Pears", value: 8 }] });
    await inspect(356);
    await click("Undo");
    await has("Rule update undone");
    expect(pears).toBe(3);
    expect(current.semver).toBe("1.0.0");
    await click("Done");
    await has("Try early blossom");
    await input(".forge-ask textarea", "Protect two more trees in spring.");
    await click("Draft change");
    await has("Rule compiled");
    expect(await evaluate(text)).toContain("Protect two more trees");
    await click("Writer");
    await input(".forge-ask textarea", "Move the spring harvest.");
    await click("Draft change");
    await has("Replace draft");
    await click("Cancel");
    await click("View Blueprint Code");
    await has("Protect two more trees");
    await evaluate('location.hash = "spring"');
    await has("Spring flowers");
    expect(await evaluate(text)).not.toContain("Protect two more trees");
    await evaluate('location.hash = ""');
    await has("Try early blossom");
    offline = true;
    drift = 5;
    await send("Page.reload");
    await has("Blueprints unavailable");
    await has("Balance mismatch");
    expect(await evaluate(text)).not.toContain("$0.00 drift verified");
    await inspect(356);
    offline = false;
    await click("Retry");
    await has("Try early blossom");
    expect(failures).toEqual([]);
    expect(sessionReads).toBe(2);
  } finally {
    server.stop(true);
    rmSync(downloads, { recursive: true, force: true });
    await chrome?.close();
  }
}, 60000);
