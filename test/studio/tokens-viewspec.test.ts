// Milestone A. UX-SPEC §1.3, 2, 4 and 12. Contrast, Blueprint mount gates,
// fixture coverage and a real Chrome render using the repository's existing browser.
import { expect, test } from "bun:test";
import { compile } from "@earendil-works/pi-schema";
import { launchChrome } from "../../scripts/proof/browser/chrome";
import {
  auditHumanCopy, clampSpeakerColorOklch, contrastRatio, fromOklch, PALETTES, resolveDialogueStyle, toOklch,
} from "../../src/studio/tokens";
import {
  validateViewSpec, VIEW_SPEC_HOST_SLOTS, ViewSpecDocumentSchema, type ViewNode,
} from "../../src/blueprints/viewspec";
import { ledger, planChange, showcaseDocuments, slots, speaker } from "../../src/studio/showcase/fixtures";

const palettes = Object.values(PALETTES).flatMap(v => [v.light, v.dark]);
const css = Bun.file(new URL("../../src/studio/tokens/studio.css", import.meta.url));
test("all eight palettes match the stylesheet and pass every WCAG-AA foreground and control pairing", async () => {
  expect(contrastRatio("#000000", "#FFFFFF")).toBe(21);
  expect(contrastRatio("#777777", "#FFFFFF")).toBeCloseTo(4.478, 3);
  expect(palettes.length).toBe(8);
  const stylesheet = await css.text();
  for (const [voice, modes] of Object.entries(PALETTES)) {
    for (const [mode, p] of Object.entries(modes)) {
      const rule = stylesheet.split(`[data-voice="${voice}"][data-mode="${mode}"]`)[1]!.split("}")[0]!;
      expect(Object.keys(p)).toHaveLength(13);
      const parsed: Record<string, string> = {};
      for (const [key, color] of Object.entries(p)) {
        const match = rule.match(new RegExp(`${key}:\\s*([^;]+);`));
        expect(match, `${voice}.${mode} ${key}`).toBeTruthy();
        const val = match![1].trim();
        if (val.startsWith("oklch(")) {
          const [, l, c, h] = val.match(/oklch\(([\d.]+)%\s+([\d.]+)\s+([\d.]+)\)/)!;
          parsed[key] = fromOklch({ L: Number(l) / 100, C: Number(c), h: Number(h) });
        } else {
          expect(val).toBe(color);
          parsed[key] = val;
        }
      }
      for (const bg of [parsed["--bg-canvas"], parsed["--bg-surface"], parsed["--bg-elevated"]]) {
        for (const fg of [parsed["--fg-primary"], parsed["--fg-muted"], parsed["--accent"], parsed["--tone-pos"], parsed["--tone-warn"], parsed["--tone-neg"], parsed["--tone-info"]]) {
          expect(contrastRatio(fg, bg)).toBeGreaterThanOrEqual(4.5);
        }
        expect(contrastRatio(parsed["--border-control"], bg)).toBeGreaterThanOrEqual(3);
      }
      expect(contrastRatio(parsed["--fg-on-accent"], parsed["--accent"])).toBeGreaterThanOrEqual(4.5);
      for (const bg of [p["--bg-canvas"], p["--bg-surface"], p["--bg-elevated"]]) {
        for (const fg of [p["--fg-primary"], p["--fg-muted"], p["--accent"], p["--tone-pos"], p["--tone-warn"], p["--tone-neg"], p["--tone-info"]]) {
          expect(contrastRatio(fg, bg)).toBeGreaterThanOrEqual(4.5);
        }
        expect(contrastRatio(p["--border-control"], bg)).toBeGreaterThanOrEqual(3);
      }
      expect(contrastRatio(p["--fg-on-accent"], p["--accent"])).toBeGreaterThanOrEqual(4.5);
    }
  }
});

test("OKLCH round trips, leaves passing ink intact and checks contrast after 8-bit rounding", () => {
  expect(toOklch("#FF0000").L).toBeCloseTo(0.62795536, 7);
  const colors = ["#FFFF00", "#111111", "#FFFFFF", "#00FF00", "#7733FF", "#000000",
    "#FF00FF", "#0000FF", "#FF0000", "#00FFFF", "#808080", "#FFFEEE"];
  for (const hex of colors) {
    const rt = fromOklch(toOklch(hex));
    for (const off of [1, 3, 5]) expect(Math.abs(parseInt(rt.slice(off, off + 2), 16) - parseInt(hex.slice(off, off + 2), 16))).toBeLessThanOrEqual(4);
    for (const p of palettes) {
      const canvas = p["--bg-canvas"];
      const clamped = clampSpeakerColorOklch(hex, canvas);
      expect(contrastRatio(clamped, canvas)).toBeGreaterThanOrEqual(4.5);
      if (contrastRatio(hex, canvas) >= 4.5) expect(contrastRatio(clamped, canvas)).toBeGreaterThanOrEqual(4.5);
      expect(resolveDialogueStyle(hex, canvas, "vivid").color).toBe(clamped);
      expect(resolveDialogueStyle(hex, canvas, "subtle").borderInlineStartColor).toBe(clamped);
      expect(resolveDialogueStyle(hex, canvas, "off").color).toBe("var(--fg-primary)");
    }
  }
});

const mount = (...nodes: unknown[]) => validateViewSpec({ hostSlot: "play.pov.folio", nodes });
const metric = { type: "MetricRow", items: [{ label: "Wind speed", value: 5 }] } satisfies ViewNode;
const action = { type: "ActionButton", label: "Set terms", variant: "primary", verb: "bp.policy.set", audience: "gm_steward" } satisfies ViewNode;
const payment = showcaseDocuments[0].nodes.find(n => n.type === "VerbForm")!;
const mini = { ...ledger, rows: [], batchActions: [] };
const kinds = [
  "MetricRow", "ProgressBar", "LedgerTable", "KeyValueList", "BadgeStrip", "Callout", "Accordion",
  "ActionButton", "VerbForm", "ComparisonSplit", "TimelineList", "EntityLink", "EmptyNotice",
  "Constellation", "ParcelMap", "CycleDial", "FolioCard",
];

test("six complete documents exercise exactly the locked 17 primitives and the production-sized tray", () => {
  const schema = compile(ViewSpecDocumentSchema);
  const found = new Set<string>();
  expect(showcaseDocuments.map(d => d.hostSlot).every(s => VIEW_SPEC_HOST_SLOTS.includes(s))).toBe(true);
  for (const doc of showcaseDocuments) {
    const json = JSON.parse(JSON.stringify(doc));
    expect(schema.check(json)).toBe(true);
    expect(validateViewSpec(json).errors).toEqual([]);
    doc.nodes.forEach(n => found.add(n.type));
  }
  for (const k of kinds) expect(found.has(k)).toBe(true);
  expect(ledger.rows).toHaveLength(516);
  expect(new Set(ledger.rows.map(r => r.cells.tier)).size).toBe(4);
  const plan = showcaseDocuments.flatMap(d => d.nodes).find(n => n.type === "ParcelMap")!;
  expect(plan.floors?.map(f => f.label)).toEqual(["SB", "F1", "F2", "F3", "F4", "Roof", "Grounds"]);
});

test("raw labels and executable content are rejected even in collapsed and nested nodes", () => {
  const uuid = "12345678-1234-1234-1234-123456789abc";
  const folio = showcaseDocuments.flatMap(d => d.nodes).find(n => n.type === "FolioCard")!;
  const nested = (child: unknown) => ({ type: "Accordion", summary: "Show notes", children: [child] });
  for (const label of ["soil_fertility", "soilFertility", uuid, "talk-" + uuid, "Turn " + uuid, "mem-20736"]) {
    expect(mount(nested({ ...metric, items: [{ label, value: 1 }] })).ok).toBe(false);
    expect(mount({ ...mini, columns: [{ ...mini.columns[0], label }, ...mini.columns.slice(1)] }).ok).toBe(false);
    expect(mount({ type: "EmptyNotice", title: label, body: "Nothing here yet." }).ok).toBe(false);
    expect(mount({ ...folio, cards: [{ ...folio.cards[0], subtitle: label }] }).errors.join()).toContain("readable name");
  }
  for (const body of ["<script", "<style>", "<font color=red>", "<b>hi</b>", "onLoad=alert(1)", "JAVASCRIPT:go()", "color: red"]) {
    expect(mount(nested({ type: "Callout", title: "A note", tone: "info", body })).ok).toBe(false);
  }
  expect(mount({ ...metric, html: "text" }).ok).toBe(false);
  expect(mount({ type: "ArbitraryPanel" }).ok).toBe(false);
  expect(mount({ ...metric, items: [{ label: "Coins", value: { kind: "vague", prose: "Some", band: 4 } }] }).ok).toBe(false);
});

test("KPI, card mapping, collection notices and host permissions fail closed with remediation", () => {
  const row = (count: number, priority: boolean) => ({
    type: "MetricRow", items: Array.from({ length: count }, () => ({ ...metric.items[0], mobilePriority: priority })),
  });
  expect(mount(row(4, false)).ok).toBe(true);
  expect(mount(row(5, false)).errors.join()).toContain("four");
  expect(mount(row(4, true)).errors.join()).toContain("three");
  expect(mount(row(3, true)).ok).toBe(true);
  expect(mount(mini).ok).toBe(true);
  for (const key of ["primaryColumn", "secondaryColumn", "emptyNotice"]) {
    expect(mount({ ...mini, [key]: undefined }).errors.length).toBeGreaterThan(0);
  }
  expect(mount({ ...mini, primaryColumn: "absent" }).ok).toBe(false);
  expect(mount({ type: "TimelineList", items: [] }).ok).toBe(false);
  expect(mount({ type: "FolioCard", cards: [], layout: "deck" }).ok).toBe(false);
  expect(mount(action).ok).toBe(false);
  expect(mount({ ...payment, audience: "gm_steward" }).ok).toBe(false);
  expect(mount({ ...mini, emptyNotice: { ...mini.emptyNotice, primaryAction: action } }).ok).toBe(false);
  expect(mount({ type: "ComparisonSplit", left: [metric], right: [action], leftLabel: "A", rightLabel: "B" }).ok).toBe(false);
  const gm = { hostSlot: "gm.desk.panel", nodes: [action] };
  expect(validateViewSpec(gm).ok).toBe(true);
  expect(validateViewSpec(gm, { hostSlot: "play.pov.folio" }).ok).toBe(false);
  expect(validateViewSpec(gm, { audiences: ["pov_actor"] }).ok).toBe(false);
  expect(validateViewSpec(gm, { verbAudience: () => "author_horizon" }).ok).toBe(false);
  for (const hostSlot of ["world.atlas.lens", "wiki.entity.infobox", "timeline.receipt.card"]) {
    expect(validateViewSpec({ hostSlot, nodes: [action] }).ok).toBe(false);
    expect(validateViewSpec({ hostSlot, nodes: [action] }, { audiences: ["gm_steward"] }).ok).toBe(true);
  }
});

function clean(text: string) {
  expect(auditHumanCopy(text)).toEqual([]);
  expect(text.match(/\$0\.00|\bNaN\b|<font/i)).toBeNull();
}

test("the glossary catches legacy language and the entire fixture uses readable words", () => {
  for (const word of ["Record now", "Settle now", "Read again", "Read them again", "weighs 6", "reckoned",
    "Now, at the chat’s head", "Spawn someone", "No chat", "Check the tags", "Use tags", "Use two steps",
    "rpe_review Consent Inbox", "ACP Harness", "agy acp", "the six facts", "Let go", "rph.session(x)",
    "sticky", "cooldown", "BOOKS", "bailiff_suspicion", "#32831", "Evidence", "Audio: not said, so it is sent",
    "Turn 12345678-1234-1234-1234-123456789abc"]) {
    expect(auditHumanCopy(word).length).toBeGreaterThan(0);
  }
  const words = new Set<string>();
  const skip = new Set(["audience", "previewMode", "type", "geometryMode", "fallbackPolicy", "valueType", "kind", "readOnlyMode", "archetype"]);
  JSON.stringify([showcaseDocuments, slots, speaker], (key, v) => {
    if (typeof v === "string" && !skip.has(key)) words.add(v);
    return v;
  });
  expect([...words].flatMap(auditHumanCopy)).toEqual([]);
  clean([...words].join("\n"));
  const estimate = { kind: "vague", prose: "a few coppers", band: "trivial" } as const;
  const { summary, next } = planChange(showcaseDocuments, payment, { ...payment.defaults, sum: estimate });
  clean(summary);
  expect(summary).toContain(estimate.prose);
  expect(next[0]).not.toBe(showcaseDocuments[0]);
  expect(JSON.stringify(showcaseDocuments[0])).not.toContain(estimate.prose);
});

test("mounted showcase copy, 44px taps, overflow, virtual scrolling, preview, commit and Undo in Chrome", async () => {
  const result = await Bun.build({
    entrypoints: [import.meta.dir + "/../../src/studio/showcase/main.tsx"], target: "browser", format: "iife",
  });
  expect(result.success).toBe(true);
  const chrome = await launchChrome();
  try {
    const { cdp } = chrome;
    const { targetId } = await cdp.send<{ targetId: string }>("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await cdp.send<{ sessionId: string }>("Target.attachToTarget", { targetId, flatten: true });
    async function evaluate<T>(expression: string) {
      const response = await cdp.send<{ result: { value: T }; exceptionDetails?: object }>("Runtime.evaluate",
        { expression, awaitPromise: true, returnByValue: true }, sessionId);
      expect(response.exceptionDetails).toBeUndefined();
      return response.result.value;
    }
    const frame = "new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))";
    await evaluate(`document.open(); document.write('<!doctype html><div id="studio"></div>'); document.close();
      document.head.appendChild(document.createElement('style')).textContent = ${JSON.stringify(await css.text())};
      ${await result.outputs[0].text()}; true`);
    expect(await evaluate<string>("document.compatMode")).toBe("CSS1Compat");
    await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true }, sessionId);
    async function checkTouchTargets() {
      expect(await evaluate<string[]>(`[...document.querySelectorAll("button, select, summary, input, [role=button]")].filter(el => {
        const {width, height} = el.getBoundingClientRect();
        return width && (width < 43.99 || height < 43.99);
      }).map(el => el.getAttribute("aria-label") || el.textContent)`)).toEqual([]);
    }
    for (const [width, height, scale, bar] of [[1280, 800, 2, 52], [768, 1024, 2, 52], [356, 800, 2, 44], [440, 956, 3, 48]]) {
      await cdp.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: scale, mobile: false }, sessionId);
      await evaluate(frame);
      const rendered = await evaluate<string>(`document.body.innerText + "\\n" +
        Array.from(document.querySelectorAll("[aria-label], [title]"), el => el.getAttribute("aria-label") || el.title).join("\\n")`);
      clean(rendered);
      expect(rendered).toContain("a handful of silver");
      expect(rendered).toContain("~est");
      expect(rendered).toContain("516 entries");
      expect(await evaluate<number>("document.documentElement.scrollWidth")).toBe(width);
      expect(await evaluate<number>("document.querySelector('header').offsetHeight")).toBeLessThanOrEqual(bar);
      expect(await evaluate<number>("document.querySelectorAll('[data-entry]').length")).toBeLessThan(30);
      expect(await evaluate<boolean>("matchMedia('(pointer: coarse)').matches")).toBe(true);
      await checkTouchTargets();
      if (width < 768) {
        expect(await evaluate<number>("document.querySelectorAll('.ledger-card').length")).toBeGreaterThan(0);
      } else expect(await evaluate<number>("document.querySelectorAll('tbody [data-entry]').length")).toBeGreaterThan(0);
      await evaluate("(() => { const w = document.querySelector('.ledger-window[aria-label=\"Ledger entries\"]') || document.querySelector('.ledger-window'); w.scrollTop = w.scrollHeight; w.dispatchEvent(new Event('scroll')); })()");
      await evaluate(frame);
      await evaluate(frame);
      expect(await evaluate<boolean>("!!document.querySelector('[data-entry=book-515]')")).toBe(true);
      expect(await evaluate<boolean>("!!document.querySelector('[data-entry=book-0]')")).toBe(false);
      await evaluate("(() => { const w = document.querySelector('.ledger-window[aria-label=\"Ledger entries\"]') || document.querySelector('.ledger-window'); w.scrollTop = 0; w.dispatchEvent(new Event('scroll')); })()");
      await evaluate(frame);
    }
    const click = async (name: string) => {
      await evaluate(`(() => {
        const el = [...document.querySelectorAll('button, [role=button]')].find(b => b.textContent === ${JSON.stringify(name)} || b.getAttribute('aria-label') === ${JSON.stringify(name)});
        if (typeof el.click === 'function') el.click(); else el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      })()`);
      await evaluate(frame);
    };
    await click("Log a payment");
    await checkTouchTargets();
    const preview = await evaluate<string>("document.querySelector('dialog').innerText");
    clean(preview);
    expect(preview).toContain("12 crowns");
    await click("Save payment");
    expect(await evaluate<string>("document.querySelector('.receipt').innerText")).toContain("12 crowns");
    await click("Undo");
    expect(await evaluate<boolean>("!!document.querySelector('.receipt')")).toBe(false);
    await evaluate("document.querySelector('summary').click()");
    await evaluate(frame);
    expect(await evaluate<string>("document.body.innerText")).not.toContain("12 crowns for passage");
    const accent = await evaluate<string>("getComputedStyle(document.querySelector('.filters [aria-pressed=true]')).backgroundColor");
    expect(await evaluate<string[]>(`["button", "a"].map(tag => {
      const page = document.createElement(tag);
      page.setAttribute("aria-current", "page");
      document.querySelector(".filters").append(page);
      const background = getComputedStyle(page).backgroundColor;
      page.remove();
      return background;
    })`)).toEqual([accent, accent]);
    await click("Atlas");
    expect(await evaluate<number>("document.querySelectorAll('.zone').length")).toBeGreaterThanOrEqual(3);
    await click("Floor Plan");
    await checkTouchTargets();
    await click("F2");
    await click("Nell");
    expect(await evaluate<string>("document.querySelector('dialog').innerText")).toContain("Galley");
    expect(await evaluate<string>("document.querySelector('.legend span[data-tone=warn]')?.textContent")).toContain("◢ Sightline");
    await evaluate("document.querySelector('dialog button').click()");
    await evaluate(frame);
    expect(await evaluate<number>("document.querySelectorAll('.person[aria-pressed=true]').length")).toBe(1);
    await click("GM Desk");
    await click("Accept");
    await click("Approve Batch");
    expect(await evaluate<string>("document.querySelector('.receipt').innerText")).toContain("515 pending balances");
    expect(await evaluate<boolean>("document.body.innerText.includes('Approve Batch')")).toBe(false);
    await click("Undo Batch");
    expect(await evaluate<string>("document.querySelector('[data-entry=book-0]').innerText")).toContain("Accepted");
    expect(await evaluate<string>("document.querySelector('[data-entry=book-1]').innerText")).toContain("Pending");
  } finally {
    await chrome.close();
  }
}, 20_000);
