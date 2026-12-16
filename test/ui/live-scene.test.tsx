// Live §5.5. Both hosts mount the same Scene against the page fixtures.
// All records and references below are invented.
import { expect, test } from "bun:test";
import { render } from "preact";
import { act } from "preact/test-utils";
import type { Ref } from "../../src/shared/api";
import type { SceneEvent, SceneFact, ScenePage } from "../../src/shared/scene-events";
import { PAGE_DEFAULTS } from "../../src/shared/page-settings";
import { AppContext, type UiApp } from "../../src/ui/app";
import { Scene, type SceneAnchor, type SceneProps, type Speaker } from "../../src/ui/board/panes/scene";
import { sceneStyles } from "../../src/ui/board/panes/scene-styles";
import { RpeError, type RpeClient } from "../../src/ui/client";
import { createStore } from "../../src/ui/store";
import { createUiSettings, UiSettingsContext } from "../../src/ui/ui-settings";
import { askingClient, settle } from "./asking";
import { handTimers } from "./kept/bed";
import { openPage, PageEvent } from "./kept/dom";

const path = { space: "stage", branch: "west", epoch: "3", scene: "arch", turn: "t-7", reality: "river" };
const ref = (id: string): Ref => ({ id, space: path.space, rev: "3", kind: "source", digest: "proof-" + id });
const roomRev = ref("hall");
const playedBy = { definition: "group", key: "ensemble-a", membershipRev: "5" };
const event = (seq: number, fact: SceneFact, facts: Partial<Omit<SceneEvent, "kind">> = {}): SceneEvent => ({
  id: "event-" + seq, seq: String(seq), generation: "producer", scene: path.scene, beat: "one", take: "blue",
  trial: null, clock: 0, stage: "actual", actor: null, playedBy: null, voice: null, understudy: null,
  audience: null, respondsTo: null, parallelGroup: null, basis: [], sourceRef: ref(String(seq)),
  changeRef: null, supersedes: null, roomRev: null, ...fact, ...facts,
});
const say = (seq: number, text: string) => event(seq,
  { kind: "speech", window: "hall", line: "line-" + seq, text, to: ["Reed"], returnBeat: null },
  { actor: "Ash", voice: "Ash", playedBy, understudy: false, parallelGroup: "across" });
const aside = event(3, { kind: "aside", to: ["Ash"], line: "line-3", window: "alcove", returnBeat: "two", text: "Purple dusk" },
  { actor: "Reed", audience: ["Ash"], parallelGroup: "across", respondsTo: ref("2") });
const movement = event(4, { kind: "position", entity: "Ash", place: "Atrium", from: [1, 1], to: [2, 1], path: [[1, 1], [2, 1]] },
  { roomRev, beat: "two", take: "green" });
const room = event(1, { kind: "room", room: {
  place: "Atrium", grid: "hall", width: 3, height: 2, rows: ["...", "#.+"],
  doors: [{ square: [3, 2], state: "locked" }], exitsKnown: true,
  exits: [{ square: [3, 2], state: "locked" }], fixtures: [{ square: [1, 2], id: "Bell" }],
  positions: [{ square: [2, 1], id: "Reed" }, { square: [2, 1], id: "Ash" }],
} }, { roomRev });
const records = [room, say(2, "Over here"), aside, movement];
const cut = (items: SceneEvent[], high: number, fields: Partial<ScenePage> = {}): ScenePage => ({
  scope: path, generation: "reader", asOf: "grant", high: String(high), through: String(high), more: false, gaps: [], items, ...fields,
});

async function mount(props: Partial<SceneProps> = {}, width = 280) {
  const page = openPage();
  page.window.innerWidth = width;
  const root = document.createElement("main");
  root.style.width = width + "px";
  document.body.appendChild(root);
  const timers = handTimers();
  const settings = createUiSettings(null);
  const { asked, client: calls } = askingClient();
  const signals: (AbortSignal | undefined)[] = [];
  function unexpected(): never { throw new Error("Unexpected second transport"); }
  const client: RpeClient = {
    state: createStore({ phase: "relay", why: "fixture" }), missing: createStore(null), preparing: createStore(new Map()),
    call(key, params, options) {
      signals.push(options?.signal);
      return calls.call(key, params, options);
    },
    raw: unexpected, rawBytes: unexpected, follow: unexpected, onReset: unexpected,
    connect: unexpected, reconnect: unexpected, close: unexpected,
  };
  const app: UiApp = { client, timers, shell: width === 280 ? "drawer" : "web", kept: unexpected, keptHost: unexpected,
    route: createStore({ page: "live" }), go: unexpected };
  let anchor: SceneAnchor | null = null;
  let speakers: readonly Speaker[] = [];
  const state: SceneProps = { chat: "court", path, access: "grant", stale: false, layout: "mobile", revision: 0,
    onAnchor: a => { anchor = a; }, onSpeakers: s => { speakers = s; }, ...props };
  async function draw(changes: Partial<SceneProps>) {
    Object.assign(state, changes);
    await act(() => render(<AppContext.Provider value={app}><UiSettingsContext.Provider value={settings}>
      <Scene {...state} />
    </UiSettingsContext.Provider></AppContext.Provider>, root));
  }
  async function answer(data: ScenePage, n = asked.length - 1) {
    await act(() => { asked[n].answer(data); return settle(); });
  }
  const find = (selector: string) => {
    const el = page.document.body.querySelector(selector);
    if (!el) throw new Error("Missing " + selector);
    return el;
  };
  const press = async (name: string) => {
    const button = page.document.body.querySelectorAll("button").find(b => b.textContent.trim() === name || b.getAttribute("aria-label") === name);
    if (!button || button.disabled) throw new Error("No enabled " + name + " in " + root.textContent?.slice(0, 400));
    await act(() => button.click());
  };
  const key = async (selector: string, value: string) => {
    const event = new PageEvent("keydown", { key: value });
    await act(() => { find(selector).dispatchEvent(event); });
    return event;
  };
  const advance = (ms = PAGE_DEFAULTS.redrawMs) => act(() => timers.advance(ms));
  const close = async () => {
    try {
      await act(() => render(null, root));
      expect(page.listening()).toBe(0);
      expect(timers.waiting()).toBe(0);
      expect(speakers).toEqual([]);
      expect(signals.every(s => s?.aborted)).toBe(true);
    } finally {
      page.close();
    }
  };
  try { await draw({}); } catch (error) { await close(); throw error; }
  return { page, root, draw, asked, signals, answer, key, find, press, advance, close, settings,
    speakers: () => speakers, anchor: () => anchor };
}

test("a private aside, parallel voices and the operator use only recorded identities, even on Back", async () => {
  let opened = "";
  const seen: Ref[] = [];
  const m = await mount({ operator: s => s.playedBy?.membershipRev === "5" ? () => { opened = s.generation; } : undefined,
    onReference: r => seen.push(r) });
  try {
    expect(m.asked[0]).toMatchObject({ key: "GET /api/v1/chats/:chat/scenes/:scene/events", params: { chat: "court", scene: "arch" },
      query: { turn: path.turn } });
    await m.answer(cut(records, 4));
    await act(() => m.find('[data-exchange="3"]').click());
    expect(m.speakers().map(s => s.actor)).toEqual(["Ash", "Reed"]);
    expect(m.speakers()[0]).not.toHaveProperty("text");
    expect(m.root.textContent).toContain("Audience · Ash");
    expect(m.root.textContent).toContain("Return to beat two");
    expect(m.root.textContent).not.toContain("Operator");
    expect(m.page.document.activeElement).toBe(m.find(".sc-sheet"));
    expect(m.root.textContent).not.toContain("Open source");
    await act(() => { Object.assign(m.find("details"), { open: true }).dispatchEvent(new PageEvent("toggle")); });
    await m.press("Open source");
    expect(seen).toEqual([aside.sourceRef]);
    await m.press("In reply to · #2 · SpeechOver here");
    await m.press("Operator");
    expect(opened).toBe("producer");
    await m.press("Back to #3");
    expect((await m.key(".sc-sheet", "Escape")).stopped).toBe(true);
    expect(m.page.document.activeElement.getAttribute("data-exchange")).toBe("3");
    await m.key('[data-exchange="3"]', "ArrowDown");
    expect(m.anchor()?.event).toBe(movement.id);
    await m.press("Previous beat");
    expect(m.anchor()?.event).toBe(aside.id);
    await m.press("Take");
    await m.press("Next take");
    expect(m.anchor()?.event).toBe(movement.id);
    await m.draw({ access: null });
    expect(m.root.textContent).not.toContain("Purple dusk");
    expect(m.speakers()).toEqual([]);
    expect(m.anchor()).toBeNull();
  } finally { await m.close(); }
});

test("freeze coalesces notifications, catches up through overlap once and reopens a pinned cut", async () => {
  const m = await mount({ layout: "split" }, 680);
  try {
    await m.answer(cut(records, 4));
    await m.draw({ revision: 1 });
    await m.draw({ revision: 2 });
    await m.advance();
    expect(m.asked).toHaveLength(2);
    expect(m.asked[1].query).toMatchObject({ after: "4" });
    await m.press("Freeze");
    const ruling = event(5, { kind: "ruling", decision: "Allowed", reason: "Within reach", at: [2, 1] },
      { respondsTo: movement.sourceRef, changeRef: ref("change"), roomRev });
    await m.answer(cut([ruling], 5));
    expect(m.root.textContent).toContain("1 new");
    expect(m.root.textContent).not.toContain("Allowed");
    await m.press("Catch up");
    await m.answer(cut([movement, ruling, ruling], 5));
    expect(m.root.querySelectorAll("[data-exchange]")).toHaveLength(5);
    await m.press("Inspect #5 · Ruling");
    expect(m.root.textContent).toContain("Within reach");
    await m.draw({ stale: true });
    expect(m.root.textContent).not.toContain("Allowed");
    await m.draw({ stale: false });
    expect(m.asked.at(-1)?.query).toMatchObject({ at: "5", turn: path.turn });
    await m.answer(cut([...records, ruling], 5));
    expect(m.anchor()).toMatchObject({ at: "5", event: ruling.id });
    await m.draw({ path: { ...path, epoch: "4" } });
    expect(m.root.textContent).not.toContain("Purple dusk");
    expect(m.asked.at(-1)?.query).not.toHaveProperty("at", "5");
  } finally { await m.close(); }
});

test("empty filtered pages preserve the opaque cursor and query, expiry cancels and discards late speech", async () => {
  const m = await mount({ until: 500, initial: { view: "campfire", beat: "one", take: "blue", at: "4" } }, 390);
  try {
    await m.answer(cut([], 4, { through: "1", more: true, next: "cursor-1" }));
    await m.press("Next page");
    expect(m.asked[1].query).toEqual({ turn: "t-7", beat: "one", take: "blue", at: "4", after: undefined, cursor: "cursor-1" });
    await m.advance(500);
    expect(m.signals[1]?.aborted).toBe(true);
    await m.answer(cut([aside], 4));
    expect(m.root.textContent).toContain("Access");
    expect(m.root.textContent).not.toContain("Purple dusk");
  } finally { await m.close(); }
});

test("reset, tombstones, replaced grants, stale cursors and reader drift discard the old cut", async () => {
  const m = await mount();
  try {
    await m.draw({ access: "second" });
    expect(m.signals[0]?.aborted).toBe(true);
    await m.answer(cut([aside], 3), 0);
    expect(m.root.textContent).not.toContain("Purple dusk");
    await m.answer(cut(records, 4));
    await m.draw({ revision: 1 });
    await m.advance();
    await m.answer(cut([], 4, { asOf: "changed" }));
    expect(m.root.textContent).not.toContain("Purple dusk");
    expect(m.asked.at(-1)?.query).not.toHaveProperty("after", "4");
    await m.answer(cut([], 4, { gaps: [{ seq: "3", reason: "missing" }] }));
    expect(m.root.textContent).toContain("#3 · missing");
    await m.press("Read again");
    await m.answer(cut(records, 4));
    await m.draw({ reset: "rewind" });
    expect(m.root.textContent).not.toContain("Purple dusk");
    await act(() => { m.asked.at(-1)!.fail(new RpeError(409, "expired")); return settle(); });
    await act(() => { m.asked.at(-1)!.fail(new RpeError(403, "private")); return settle(); });
    expect(m.root.textContent).toContain("Access");
    const total = m.asked.length;
    await m.draw({ revision: 2 });
    await m.advance();
    await m.draw({ stale: true });
    await m.draw({ stale: false });
    expect(m.asked).toHaveLength(total);
  } finally { await m.close(); }
});

test("room and exchange selection agree by revision, with keyboard alternatives and no invented grid", async () => {
  const m = await mount({ layout: "wide", initial: { view: "tabletop" } }, 1120);
  try {
    const sight = event(5, { kind: "sight", viewer: "Ash", from: [2, 1], to: [3, 2], seen: false, clear: false, lit: true }, { roomRev });
    const attempt = event(6, { kind: "attempt", action: "Ring", target: "Bell", result: null, roll: null, harm: 0, reachable: false },
      { roomRev, actor: "Reed", basis: [ref("5")] });
    const odds = event(7, { kind: "odds", action: "Ring", chances: { yes: 35 }, dc: 10 }, { respondsTo: ref("6") });
    const wrong = { ...movement, id: "other", seq: "8", roomRev: { ...roomRev, digest: "different" } };
    await m.answer(cut([...records, sight, attempt, odds, wrong], 8));
    expect(m.root.querySelector('[role="grid"]')).toBeNull();
    await act(() => m.find('[data-exchange="4"]').click());
    expect(m.root.textContent).toContain("Path · 1,1 → 2,1");
    expect(m.root.textContent).toContain("Exit · locked");
    expect(m.root.textContent).toContain("Fixture · Bell");
    expect(m.find('[data-square="2,1"]').getAttribute("aria-label")).toContain("Reed");
    await m.key('[data-square="2,1"]', "ArrowRight");
    expect(m.page.document.activeElement).toBe(m.find('[data-square="3,1"]'));
    await m.press("Zoom in");
    expect(m.root.textContent).toContain("125%");
    await m.press("Recenter");
    expect(m.root.textContent).toContain("Square 2,1");
    await m.press("#5 · Sight · Ash · 2,1 → 3,2 · Seen no · Clear no · Lit yes");
    expect(m.root.textContent).toContain("Reachable no");
    await m.press("Linked · #6 · AttemptRing · Target Bell · Reachable no · Roll unknown · Result unknown · Harm 0");
    await m.press("Linked · #7 · OddsRing · DC 10 · yes 35%");
    await m.press("In conversation");
    expect(m.anchor()?.event).toBe(odds.id);
    expect(m.root.querySelector('[role="grid"]')).toBeNull();
    expect(m.asked).toHaveLength(1);
  } finally { await m.close(); }
});

test("large text and lengthy records use a sliding list and bounded text without cutting pairs", async () => {
  const m = await mount();
  try {
    m.root.style.setProperty("--lumiverse-font-scale", "2");
    await act(() => m.settings.take({ "pages.boardRows": 6, "pages.rowsPage": 3, "pages.briefChars": 9, "pages.boardStreamLines": 2 }));
    const rows = Array.from({ length: 40 }, (_, n) => say(n + 1, "🌿".repeat(200)));
    await m.answer(cut(rows, 40));
    expect(m.root.querySelectorAll("[data-exchange]")).toHaveLength(3);
    expect(m.root.textContent!.isWellFormed()).toBe(true);
    expect(m.root.textContent!.length).toBeLessThan(800);
    await m.press("Inspect #40 · Speech");
    await m.press("Next text");
    expect(m.root.textContent!.isWellFormed()).toBe(true);
    expect(m.root.querySelectorAll("*").length).toBeLessThan(100);
    expect(sceneStyles).toContain("prefers-reduced-motion");
    expect(sceneStyles).toContain("overflow-wrap:anywhere");
    await m.press("Close");
    await m.press("From start");
    expect(m.asked.at(-1)?.query).toMatchObject({ at: "40" });
    await m.answer(cut(rows, 40));
    expect(m.anchor()?.event).toBe("event-6");
    await m.key('[data-exchange="6"]', "Home");
    expect(m.anchor()?.event).toBe("event-1");
    await m.press("Next page");
    expect(m.asked.at(-1)?.query).toMatchObject({ at: "40", after: "6" });
    await m.answer(cut(rows.slice(6), 40));
    expect(m.anchor()?.event).toBe("event-12");
    await m.press("Follow latest");
    expect(m.asked.at(-1)?.query).toMatchObject({ after: "39" });
    await m.answer(cut(rows.slice(-1), 40));
    expect(m.anchor()?.event).toBe("event-40");
  } finally { await m.close(); }
});

test("a frozen exchange survives page boundaries and keeps the witnessed line separate from its correction", async () => {
  const m = await mount({ initial: { view: "tabletop", at: "6", seq: "3", event: aside.id, asOf: "grant", generation: "reader" } });
  try {
    await m.answer(cut(records.slice(0, 2), 6, { through: "2", next: "more", more: true }));
    expect(m.asked.at(-1)?.query).toMatchObject({ at: "6", after: "2" });
    const witness = event(4, { kind: "witness", person: "Ash", table: "alcove", lines: ["line-3"] });
    const other = event(5, { kind: "witness", person: "Leaf", table: "other", lines: ["line-3"] });
    const correction = event(6, { kind: "correction", person: "Ash", lines: ["line-3"] }, { stage: "correction" });
    await m.answer(cut([aside, witness, other, correction], 6));
    expect(m.root.textContent).toContain("No grid recorded");
    expect(m.anchor()?.event).toBe(aside.id);
    await m.press("Inspect #3 · Private aside");
    expect(m.root.textContent).toContain("Same line · #4");
    expect(m.root.textContent).not.toContain("Same line · #5");
    await m.press("Same line · #6 · CorrectionAsh · line-3");
    await m.press("In conversation");
    expect(m.anchor()?.event).toBe(correction.id);
    expect(m.page.document.activeElement.getAttribute("data-exchange")).toBe("6");
  } finally { await m.close(); }
});

test("timeouts, joined turns, incomplete audiences, wrong scopes and late unmounted responses never restore speech", async () => {
  const m = await mount();
  try {
    await m.advance(PAGE_DEFAULTS.startMs);
    expect(m.signals[0]?.aborted).toBe(true);
    await m.answer(cut(records, 4));
    expect(m.root.textContent).not.toContain("Purple dusk");
    await m.press("Read again");
    await m.answer(cut([{ ...aside, audience: [] }], 3));
    expect(m.root.textContent).not.toContain("Purple dusk");
    await m.answer(cut(records, 4, { scope: { ...path, epoch: "different" } }));
    expect(m.root.textContent).not.toContain("Purple dusk");
    await m.press("Read again");
    await act(() => { m.asked.at(-1)!.answer({ joined: { turn: path.turn, joined: "t-8" } }); return settle(); });
    expect(m.root.textContent).toContain("joined");
    await m.draw({ chat: "garden", path: { ...path, turn: "t-8" } });
    expect(m.asked.at(-1)?.params.chat).toBe("garden");
    await act(() => render(null, m.root));
    expect(m.signals.at(-1)?.aborted).toBe(true);
    await m.answer(cut(records, 4));
    expect(m.root.textContent).toBe("");
  } finally { await m.close(); }
});

test("a touch-sized viewport pans over a large recorded room and the keyboard reaches the same occupants", async () => {
  const m = await mount({ initial: { view: "tabletop" } });
  try {
    const hall = event(1, { kind: "room", room: {
      place: "Archive", grid: "archive-floor", width: 120, height: 90, rows: Array(90).fill(".".repeat(120)),
      positions: [{ square: [82, 31], id: "Ash" }], fixtures: [], doors: [], exits: [], exitsKnown: false,
    } }, { roomRev });
    await m.answer(cut([hall], 1));
    const grid = m.find('[role="grid"]');
    expect(grid.getAttribute("aria-colcount")).toBe("120");
    expect(grid.getAttribute("aria-rowcount")).toBe("90");
    expect(m.root.textContent).toContain("Exits unknown");
    await act(() => {
      grid.dispatchEvent(new PageEvent("pointerdown"));
      Object.assign(grid, { clientWidth: 240, clientHeight: 176, scrollLeft: 80 * 44, scrollTop: 30 * 44 });
      grid.dispatchEvent(new PageEvent("scroll"));
    });
    expect(m.anchor()?.at).toBe("1");
    expect(grid.querySelectorAll('[role="gridcell"]')).toHaveLength(35);
    expect(m.find('[data-square="82,31"]').getAttribute("aria-label")).toContain("Ash");
    await act(() => m.find('[data-square="82,31"]').click());
    expect(m.root.textContent).toContain("Square 82,31");
    await m.key('[data-square="82,31"]', "ArrowDown");
    expect(m.page.document.activeElement.getAttribute("data-square")).toBe("82,32");
    await m.press("Recenter");
    expect(m.root.textContent).toContain("Square 60,45");
    await m.press("Inspect #1 · Room");
    expect(m.find(".sc-stack").hasAttribute("hidden")).toBe(true);
    await m.press("Close");
    expect(m.page.document.activeElement.getAttribute("data-exchange")).toBe("1");
    expect(m.asked).toHaveLength(1);
    expect(sceneStyles).toContain("touch-action:pan-x pan-y pinch-zoom");
    expect(sceneStyles).toContain("var(--lre-tap-lg)");
  } finally { await m.close(); }
});

test("a mid-ruling return follows exact roll and change references through a replacement in both directions", async () => {
  const m = await mount({ layout: "split" }, 680);
  try {
    const attempt = event(2, { kind: "attempt", action: "Ring", target: "Bell", reachable: true, roll: null, result: null, harm: null },
      { actor: "Ash", roomRev, stage: "proposal" });
    const roll = event(3, { kind: "roll", notation: "2d6", total: 9, outcome: "Clear" }, { respondsTo: ref("2") });
    const ruling = event(4, { kind: "ruling", decision: "Sound", reason: "Door open", at: [1, 2] },
      { respondsTo: ref("3"), roomRev, clock: 12, changeRef: ref("bell") });
    const result = event(5, { kind: "consequence", op: "Rang" }, { basis: [ref("bell")], stage: "consequence" });
    const replacement = event(6, { kind: "reaction", text: "Echo" }, { supersedes: ref("5"), stage: "replacement" });
    const wrong = event(7, { kind: "reaction", text: "Unrelated" }, { respondsTo: { ...ref("4"), digest: "other" } });
    const page = cut([room, attempt, roll, ruling, result, replacement, wrong], 7);
    await m.answer(page);
    await act(() => m.find('[data-exchange="4"]').click());
    expect(m.root.textContent).toContain("Clock · 12");
    await m.draw({ stale: true });
    await m.draw({ stale: false });
    await m.answer(page);
    expect(m.find(".sc-sheet").textContent).toContain("Door open");
    expect(m.find(".sc-sheet").textContent).not.toContain("Unrelated");
    await m.press("In reply to · #3 · Roll2d6 9 · Clear");
    await m.press("In reply to · #2 · AttemptRing · Target Bell · Reachable yes · Roll unknown · Result unknown · Harm unknown");
    await m.press("Find on map");
    expect(m.root.textContent).toContain("Square 1,2");
    await m.press("#4 · Ruling · Sound · Door open · Square 1,2");
    await m.press("Linked · #5 · ChangeRang");
    await m.press("Linked · #6 · ReactionEcho");
    expect(m.find(".sc-sheet").textContent).toContain("Replacement");
    await m.press("Supersedes · #5 · ChangeRang");
    await m.press("Based on · #4 · RulingSound · Door open · Square 1,2");
    expect(m.anchor()?.event).toBe(ruling.id);
    expect(m.asked).toHaveLength(2);
  } finally { await m.close(); }
});

test("a burst during a read trails once and a hidden document drops every body and outstanding request", async () => {
  const m = await mount();
  try {
    await m.draw({ revision: 1 });
    await m.draw({ revision: 2 });
    await m.advance();
    expect(m.asked).toHaveLength(1);
    await m.answer(cut([], 0));
    expect(m.root.textContent).toContain("No witnessed exchanges");
    await m.advance();
    expect(m.asked).toHaveLength(2);
    await m.answer(cut([say(1, "North")], 1));
    expect(m.speakers().map(s => s.actor)).toEqual(["Ash"]);
    await m.draw({ revision: 3 });
    await m.advance();
    expect(m.asked).toHaveLength(3);
    const visibility = (visibilityState: string) => act(() => {
      Object.assign(m.page.document, { visibilityState }).hear(new PageEvent("visibilitychange"));
    });
    await visibility("hidden");
    expect(m.signals[2]?.aborted).toBe(true);
    expect(m.speakers()).toHaveLength(0);
    expect(m.root.textContent).not.toContain("North");
    await m.answer(cut([aside], 3));
    await m.draw({ revision: 4 });
    await m.advance();
    expect(m.asked).toHaveLength(3);
    await visibility("visible");
    expect(m.asked).toHaveLength(4);
    await m.answer(cut(records, 4, { generation: "new-reader" }));
    expect(m.root.textContent).not.toContain("Purple dusk");
    expect(m.asked).toHaveLength(5);
    await m.answer(cut([say(1, "South")], 1, { generation: "new-reader" }));
    expect(m.root.textContent).toContain("South");
  } finally { await m.close(); }
});
