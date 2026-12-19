// The World page, read from its view as drawn: the tree at any level and depth, each value with where it
// comes from and the change that wrote it, the facts recorded under a value's key beside that value and
// apart from it; for a chat RPE has not played, that its world is shown as it stands now; and the reads
// behind it, which ask what the page shows and nothing after it has moved on.

import { describe, expect, test } from "bun:test";
import { Component, type ComponentChildren, h, render } from "preact";
import { act } from "preact/test-utils";
import type { OwnValues, WorldBetweenReply, WorldOverviewReply, WorldReply, WorldStateLine } from "../../src/shared/api";
import { AppContext, type UiApp } from "../../src/ui/app";
import { RpeError, type RpeClient } from "../../src/ui/client";
import { readWorld, WORLD_START, WorldPage, type WorldQuery, type WorldResult, WorldView, type WorldViewProps } from "../../src/ui/pages/world";
import { BrowseView, type BrowseViewProps } from "../../src/ui/pages/world/browse";
import { BetweenView, type BetweenViewProps, changeWords } from "../../src/ui/pages/world/between";
import { type DetailActions, DetailView, type DetailViewProps, HistoryToggle } from "../../src/ui/pages/world/detail";
import { GivenView, NOT_KEPT, readGivenOf } from "../../src/ui/pages/world/given";
import { CheckBooksControl, MISSING_WORDS, OverviewView, type OverviewViewProps } from "../../src/ui/pages/world/overview";
import { NO_FILTER } from "../../src/ui/pages/world/read";
import { settle } from "./asking";
import { openPage, PageEvent, type PageElement } from "./kept/dom";
import { CHAT, EARLIER, worldAt } from "./recorded";
import { banners, elements, expand, press, textOf } from "./vnodes";
import { FOUND, NO_PEOPLE, OVERVIEW, PEOPLE_FIRST, PEOPLE_LAST, QUESTS } from "./world-state-recorded";

const TEST_TIMERS = { now: () => 0, setTimeout: () => 0, clearTimeout: () => undefined };

function worldView(answer: WorldReply | null, over: Partial<WorldViewProps> = {}): { text: string; tree: unknown; asked: WorldQuery[] } {
  const asked: WorldQuery[] = [];
  const props: WorldViewProps = { query: { ...WORLD_START, at: answer?.at ?? "world" }, answer, loading: false, problem: null, turns: EARLIER, onQuery: (next) => asked.push(next), ...over };
  const tree = expand(h(WorldView, props));
  return { text: textOf(tree), tree, asked };
}

/** The element of the tree that holds a level, and its parts by mark. */
function partOf(tree: unknown, mark: string, value: string) {
  const found = elements(tree).find((e) => e.props[mark] === value);
  if (found === undefined) throw new Error(`no ${mark}=${value}`);
  return found;
}

describe("the World page", () => {
  const point = worldAt("place:calder-point", 1);

  test("the tree's values and the things browser show as the page opens", () => {
    const slots = { things: h("p", { "data-mark": "browser" }, "the things browser") };
    const opened = worldView(point, { slots });
    expect(opened.text).toContain("Calder Point");
    expect(opened.text).toContain("the things browser");
    expect(elements(opened.tree).some((e) => typeof e.props["data-node"] === "string")).toBe(true);
  });

  test("each value says where it comes from and what wrote it, and the facts under its key stand beside it, not in its place", () => {
    const { tree } = worldView(point);
    const lamp = partOf(partOf(tree, "data-node", "place:lamp-room").props.children, "data-key", "lamp");
    // A row reads its key, then where the value comes from, then the value.
    expect(textOf(lamp.props.children)).toContain("lampits own; exact, proposed, by the GM, turn 31dark");
    // The fact is shown beside the value it bears on; the value stays as recorded.
    expect(textOf(lamp.props.children)).toContain("fact lamp: the chimney glass cracked in the cold (vague, assumed, by a character, turn 31, by a3)");
    const room = textOf(partOf(tree, "data-node", "place:lamp-room").props.children);
    expect(room).toContain("keeperinherited from Calder PointMoira Vell");
    expect(room).toContain("weatherkept by the weather systemnorth wind, sleet");
    // A fact under a key no value has stands on its own.
    expect(room).toContain("Facts on it");
    expect(room).toContain("smell: paraffin and cold brass (exact, established, from the prose, turn 30)");
    expect(room).toContain("2 people · 2 things · 1 open · last changed on turn 31");
    expect(room).toContain("Ash will not leave until the lamp is explained.");
  });

  test("it opens any level, up or down, to any depth, with each level's own values or what it inherits too", () => {
    const shown = worldView(point);
    press(shown.tree, "Up a level");
    press(shown.tree, "The whole world");
    press(shown.tree, "More levels");
    press(shown.tree, "Fewer levels");
    press(shown.tree, "Its own");
    // A level below whose own levels the answer does not hold offers to open them.
    press(partOf(shown.tree, "data-node", "place:lamp-room"), "2 levels below");
    press(partOf(shown.tree, "data-node", "place:lamp-room"), "Open");
    expect(shown.asked).toEqual([
      { ...WORLD_START, at: "world" },
      { ...WORLD_START, at: "world" },
      { ...WORLD_START, at: "place:calder-point", depth: 2 },
      { ...WORLD_START, at: "place:calder-point", depth: 0 },
      { ...WORLD_START, at: "place:calder-point", values: "own" },
      { ...WORLD_START, at: "place:lamp-room" },
      { ...WORLD_START, at: "place:lamp-room" },
    ]);
    // The world, one level in: Calder Point holds a level the answer leaves out, the groups and what is elsewhere none.
    const top = worldView(worldAt("world", 1));
    expect(elements(top.tree).filter((e) => typeof e.props["data-node"] === "string").map((e) => e.props["data-node"])).toEqual(["world", "place:calder-point", "groups", "elsewhere"]);
    expect(top.text).toContain("1 level below");
    expect(top.text).not.toContain("Up a level");
  });

  test("no section stands in for what the page does not show, and older turns are read for \"As it stood\" while there are more", () => {
    const { tree, text } = worldView(point);
    expect(elements(tree).some((e) => e.props["data-section"] === "map")).toBe(false);
    expect(text).not.toContain("cannot show");
    expect(text).not.toContain("Older turns");
    let more = 0;
    const longer = worldView(point, { moreTurns: { more: true, onMore: () => more++ } });
    press(longer.tree, "Older turns");
    expect(more).toBe(1);
  });

  test("for a chat no turn of which RPE has played (one a migration imported), it says its world is shown as it stands now, in place of the turns to see it at", () => {
    const none = "No turn of this chat has been played on RPE yet, so its world is shown as it stands now.";
    const picker = worldView(worldAt("world", 1));
    expect(picker.text).toContain("Author Lens");
    expect(picker.text).toContain("Latest (Current Scene)");
    expect(picker.text).toMatch(/\d{2}\/\d{2}\/\d{4}, \d{1,2}:\d{2} [AP]M/);
    expect(textOf(expand(h(CheckBooksControl, { busy: false, started: null, problem: null, onStart() {} })))).toContain("Financial Ledgers");
    const unplayed = worldView(worldAt("world", 1), { turns: [] });
    expect(unplayed.text).toContain(none);
    expect(elements(unplayed.tree).some((e) => e.type === "select")).toBe(false);
    // The world itself is shown all the same.
    expect(elements(unplayed.tree).some((e) => e.props["data-node"] === "place:calder-point")).toBe(true);
    // Turns not read yet, or not read at all, say nothing of whether any was played.
    for (const turns of [null, EARLIER]) {
      const shown = worldView(worldAt("world", 1), { turns });
      expect(shown.text).not.toContain(none);
      expect(elements(shown.tree).filter((e) => e.type === "option").length).toBe(1 + (turns?.length ?? 0));
    }
  });

  test("the reads behind it ask for what the page shows, as it stood at a turn when one is chosen; an answer after the page asked again is let go, and RPE's refusal is said in its words", async () => {
    const asked: { params: Readonly<Record<string, string>>; query: unknown; answer(value: unknown): void; fail(error: Error): void }[] = [];
    const client: Pick<RpeClient, "call"> = {
      call: ((_key: string, params: Readonly<Record<string, string>>, options?: { query?: unknown }) => {
        const { promise, resolve, reject } = Promise.withResolvers<unknown>();
        asked.push({ params, query: options?.query, answer: resolve, fail: reject });
        return promise;
      }) as RpeClient["call"],
    };
    const results: WorldResult[] = [];
    const stop = readWorld(client, CHAT, { at: "place:lamp-room", depth: 2, values: "own", turn: "turn-30" }, (r) => results.push(r));
    expect(asked[0]).toMatchObject({ params: { chat: CHAT }, query: { at: "place:lamp-room", depth: 2, values: "own", turn: "turn-30" } });
    stop();
    asked[0]?.answer(worldAt("place:lamp-room", 2));
    readWorld(client, CHAT, WORLD_START, (r) => results.push(r));
    expect(asked[1]?.query).toEqual({ at: "world", depth: 1, values: "all" });
    asked[1]?.fail(new Error("Nothing in the world of chat chat-calder is called world."));
    await Promise.resolve();
    await Promise.resolve();
    expect(results).toEqual([{ answer: null, problem: "Nothing in the world of chat chat-calder is called world." }]);
    expect(worldView(null, { problem: results[0]?.problem ?? null }).text).toContain("The world could not be read");
  });
});

describe("the World page as it reads the chat's turns", () => {
  test("it says no turn of the chat was played on RPE only once RPE answered with none; when the turns could not be read, it says nothing of it", async () => {
    const page = openPage();
    try {
      for (const [turns, said] of [[{ turns: [], more: false }, true], [new Error("RPE did not answer: Failed to fetch"), false]] as const) {
        const client = {
          call: ((key: string) => (key === "GET /api/v1/chats/:chat/turns" ? (turns instanceof Error ? Promise.reject(turns) : Promise.resolve(turns)) : key === "GET /api/v1/chats/:chat/world" ? Promise.resolve(worldAt("world", 1)) : Promise.reject(new Error("not read here")))) as RpeClient["call"],
        };
        const root = page.document.createElement("div") as PageElement;
        await act(() => {
          render(h(AppContext.Provider, { value: { client, timers: TEST_TIMERS, kept: () => new Promise(() => undefined) } as unknown as UiApp }, h(WorldPage, { chat: CHAT, at: ["world"] })), root as unknown as HTMLElement);
        });
        // The reads begin once the page is drawn; their answers are drawn once they are in.
        await act(() => settle());
        expect(root.textContent).toContain("Calder Point");
        expect(root.textContent.includes("No turn of this chat has been played on RPE yet")).toBe(said);
        await act(() => render(null, root as unknown as HTMLElement));
      }
    } finally {
      page.close();
    }
  });
});

/** What a chat that plays a world answers to its own values: a level, the claims and the check rules. */
const PLAYED_OWN: OwnValues = {
  world: true,
  realism: { preset: "story", levels: { money: 2 }, caps: { principal: {}, supporting: {}, background: {} }, floors: {}, tiers: { principal: [], supporting: [], background: [] } },
  claims: { mode: "real", capped: false, own: false },
  checks: { when: "risky", riskyAt: 0.5, trivialAt: null, impossibleAt: null, retry: "once", retryAfter: 0, own: false },
};

/** Takes what a component throws while drawing, as a browser's page would show it: the web app mounts its pages under no boundary of its own. */
class Caught extends Component<{ into: unknown[]; children?: ComponentChildren }> {
  override componentDidCatch(error: unknown): void {
    this.props.into.push(error);
  }

  override render(): ComponentChildren {
    return this.props.children;
  }
}

describe("the World page as the web app draws it", () => {
  // The web app gives its pages the page's own app and none of the kept views' (`useApp` of the extension's frontend throws without it).
  for (const [name, own] of [
    ["a chat that plays a world", PLAYED_OWN],
    ["a chat that plays no world", { world: false }],
  ] as const) {
    test(`${name}: its head and For this chat are drawn once, nothing throws while drawing, and leaving the page takes all of it away`, async () => {
      const page = openPage();
      try {
        const client = {
          call: ((key: string) => {
            if (key === "GET /api/v1/chats/:chat/turns") return Promise.resolve({ turns: [], more: false });
            if (key === "GET /api/v1/chats/:chat/world") return Promise.resolve(worldAt("world", 1));
            if (key === "GET /api/v1/chats/:chat/own-values") return Promise.resolve(own);
            if (key === "GET /api/v1/chats/:chat/state/due") return Promise.resolve({ items: [], span: null, more: 0 });
            if (key === "GET /api/v1/chats/:chat/state/not-applied") return Promise.resolve({ reply: null, items: [] });
            return Promise.reject(new Error("not read here"));
          }) as RpeClient["call"],
        };
        const errors: unknown[] = [];
        const root = page.document.createElement("div") as PageElement;
        await act(() => {
          render(h(AppContext.Provider, { value: { client, timers: TEST_TIMERS, kept: () => new Promise(() => undefined) } as unknown as UiApp }, h(Caught, { into: errors }, h(WorldPage, { chat: CHAT, at: ["world"] }))), root as unknown as HTMLElement);
        });
        await act(() => settle());
        expect(errors.map(String)).toEqual([]);
        expect(root.querySelectorAll("h2").map((e) => e.textContent)).toEqual(["World"]);
        expect(root.querySelectorAll("h3").filter((e) => e.textContent === "For this chat")).toHaveLength(1);
        // What it says of this chat is drawn whole: its four controls (the levels' preset line beside them; the rule set last), or that it plays no world.
        expect(root.querySelectorAll("[data-own]").map((e) => e.getAttribute("data-own")).filter((name) => name !== "preset")).toEqual(own.world ? ["levels", "claims", "checks", "rules"] : ["no-world"]);
        await act(() => render(null, root as unknown as HTMLElement));
        expect(root.childNodes).toHaveLength(0);
        expect(root.textContent).toBe("");
      } finally {
        page.close();
      }
    });
  }
});

describe("the World page's Overview", () => {
  function overview(read: WorldOverviewReply | null, over: Partial<OverviewViewProps> = {}) {
    const calls: string[] = [];
    const props: OverviewViewProps = { read, loading: false, problem: null, onLevel: (ref) => calls.push(`level ${ref}`), onDetails: (ref) => calls.push(`details ${ref}`), onQuest: (id) => calls.push(`quest ${id}`), ...over };
    const tree = expand(h(OverviewView, props));
    return { tree, text: textOf(tree), calls };
  }
  const line = (tree: unknown, kind: string, mark = "data-line") => elements(tree).filter((e) => e.props[mark] === kind);
  const said = (tree: unknown, kind: string) => line(tree, kind).map((e) => textOf(e.props.children));

  test("the sections are drawn as rows of their kinds, in order, with the clock and the scene above them and the edits since the newest turn counted", () => {
    const { tree, text } = overview(OVERVIEW);
    expect(text).toContain("At the latest scene, after turn 31.");
    expect(text).toContain("The sections after Here took 412 of the 16,000 tokens they may.");
    expect(elements(tree).find((e) => "data-since-edits" in e.props && textOf(e.props.children).includes("2 edits of yours since turn 31"))).toBeDefined();
    expect(elements(tree).filter((e) => typeof e.props["data-section"] === "string").map((e) => e.props["data-section"])).toEqual(["now", "here", "above", "due", "passed", "open", "changed", "unsettled", "outline"]);
    // The clock and the sky, and the scene's place, found in the lines.
    expect(textOf(elements(tree).find((e) => e.props["data-now"] === "time")?.props.children)).toBe("Sat 14 Sep 1912, 9:40 PM · the clock is paused for this scene");
    expect(textOf(elements(tree).find((e) => e.props["data-now"] === "weather")?.props.children)).toBe("Weather: north wind, sleet");
    expect(textOf(elements(tree).find((e) => e.props["data-now"] === "scene")?.props.children)).toBe("Scene: The Lamp RoomIn Hierarchy");
    // Here: who is at hand, what they do and what they hold, each value with where it comes from.
    const here = textOf(elements(tree).find((e) => e.props["data-section"] === "here")?.props.children);
    expect(here).toContain("2 people (Ash, Moira Vell) · 1 thing · 1 due, the soonest in 30 minutes (arrival)");
    expect(here).toContain("No since is recorded.");
    expect(here).toContain("time: Sat 14 Sep 1912, 9:40 PM (kept by the calendar system, from Calder Point; the clock is paused for this scene)");
    expect(here).toContain("keeper: Moira Vell (from Calder Point; exact, proposed, by the GM, turn 31)");
    expect(here).toContain("Moira VellCharacter");
    expect(here).toContain("doing: trimming the wick");
    expect(here).toContain("Brass lanternItemequipped");
    expect(here).toContain("“the long fog” is on the horizon in the Author's own words");
    expect(here).toContain("Beside it");
    expect(here).toContain("Tam is on the way to The Lamp Room, arriving in 25 minutes.");
    expect(said(tree, "due")).toEqual(["arrival Ash is due on the stairs (in 30 minutes · at The Lamp Room · Ash)", "tide The tide turns (Sun 15 Sep 1912, 8:00 AM)"]);
    expect(said(tree, "due_scene")).toEqual(["In the scene"]);
    expect(said(tree, "fell_left")).toEqual(["1 of the 2 that fell due has no change recorded for it:"]);
    expect(said(tree, "fell_due")).toEqual(["visit The supply boat came in (1 hour 30 minutes ago · Tam)"]);
    expect(said(tree, "quest")[0]).toContain("quest The failing lamp: Asked, Moira Vell's (exact, by the GM, turn 31)");
    expect(said(tree, "quest")[0]).toContain("What moves it on to Found has happened: nothing moves it but a call.");
    expect(said(tree, "thread")).toEqual(["mystery The wreck's cargo hot (open · Calder Point)"]);
    expect(said(tree, "changed")).toEqual(["story lane: 2 changes (set, move), to Moira Vell, Calder Point, by author"]);
    expect(said(tree, "changed_his")).toEqual(["yours engine lane: 1 change of your own, to The Lamp Room; 1 did not apply"]);
    expect(said(tree, "changed_none")).toEqual(["engine lane: nothing changed."]);
    expect(said(tree, "unsettled_fact")).toEqual(["fact Moira Vell: age: “about sixty” (vague, assumed, turn 30)"]);
    expect(said(tree, "unsettled_value")).toEqual(["value The Lamp Room: glass: cracked (approximate, proposed, turn 31)"]);
    expect(said(tree, "unsettled_change")).toEqual(["change set (between turns, by player, about Moira Vell, not applied): unknown_entity — {}"]);
    expect(said(tree, "unsettled_stopped")).toEqual(["no longer applies move (turn 30, about Tam): gone — {}"]);
    expect(said(tree, "unsettled_hold")).toEqual(["held_twice Brass lantern; the tidy would move Brass lantern to The Lamp Room"]);
    expect(said(tree, "realism")).toEqual(["Realism: story · money 2 · gear 1"]);
  });

  test("a level opens in the tree or in its detail, a level a changed line names opens by the ref beside its name, and a quest opens on the Quests page", () => {
    const { tree, calls } = overview(OVERVIEW);
    const level = line(tree, "level_entity").find((e) => e.props["data-ref"] === "entity:moira");
    const inTree = elements(level?.props.children).find((e) => e.type === "button" && textOf(e.props.children) === "In Hierarchy");
    (inTree?.props.onClick as () => void)();
    const details = elements(level?.props.children).find((e) => e.type === "button" && textOf(e.props.children) === "Details");
    (details?.props.onClick as () => void)();
    const names = elements(line(tree, "changed")[0]?.props.children).filter((e) => e.type === "button");
    expect(names.map((e) => textOf(e.props.children))).toEqual(["Moira Vell", "Calder Point"]);
    (names[1]?.props.onClick as () => void)();
    const his = elements(line(tree, "changed_his")[0]?.props.children).filter((e) => e.type === "button");
    (his[0]?.props.onClick as () => void)();
    const quest = elements(line(tree, "quest")[0]?.props.children).find((e) => e.type === "button");
    (quest?.props.onClick as () => void)();
    expect(calls).toEqual(["level entity:moira", "details entity:moira", "level place:calder-point", "level place:lamp-room", "quest lamp-fault"]);
  });

  test("a kind of line the page has no row for is drawn plainly from its fields, and no line of any section is left out", () => {
    const { tree } = overview(OVERVIEW);
    const unknown = line(tree, "ember_count");
    expect(unknown.filter((e) => "data-plain" in e.props).map((e) => textOf(e.props.children))).toEqual(["ember count n: 3 · where: The Hall · lit: north, south"]);
    const drawn = new Set(elements(tree).flatMap((e) => (typeof e.props["data-row"] === "string" ? [e.props["data-row"]] : [])));
    const kinds = (Object.values(OVERVIEW.sections) as WorldStateLine[][]).flatMap((lines) => lines.map((l) => l.kind));
    expect(kinds.filter((kind) => !drawn.has(kind))).toEqual([]);
  });

  test("a section the layout places that holds nothing says so, one it does not place is left out, and why there is nothing to show is said in words", () => {
    const sparse = overview({ ...OVERVIEW, sinceEdits: 0, head: false, sections: { horizon: [], due: [], open: [] } });
    expect(elements(sparse.tree).filter((e) => typeof e.props["data-section"] === "string").map((e) => e.props["data-section"])).toEqual(["here", "due", "open"]);
    expect(sparse.text).toContain("Nothing is at hand.");
    expect(sparse.text).toContain("Nothing is due in the time ahead.");
    expect(sparse.text).toContain("As it stood after turn 31.");
    expect(sparse.text).not.toContain("of yours since");
    const none = overview({ ...OVERVIEW, turn: null, n: 0, sections: {}, tokens: 0, missing: "no_turn" });
    expect(none.text).toBe(MISSING_WORDS.no_turn);
    expect(overview({ ...OVERVIEW, sections: {}, missing: "no_layout" }).text).toContain("layout is switched off for this chat");
    expect(elements(overview(null, { loading: true }).tree).some(e => e.props["aria-label"] === "Loading the world state")).toBe(true);
    expect(banners(overview(null, { problem: "Chat chat-calder has no turn turn-9." }).tree)).toMatchObject([{ title: "The world state could not be read", text: expect.stringContaining("Chat chat-calder has no turn turn-9.") }]);
  });
});

describe("the World page's bar of views", () => {
  test("it opens on the Overview, the bar changes the view, the turn chosen in the picker the views share is the one each reads at, and an address that names a level opens the tree there", async () => {
    const page = openPage();
    try {
      const asked: { key: string; query: unknown }[] = [];
      const client = {
        call: ((key: string, _params: unknown, options?: { query?: unknown }) => {
          asked.push({ key, query: options?.query });
          if (key === "GET /api/v1/chats/:chat/turns") return Promise.resolve({ turns: EARLIER, more: false });
          if (key === "GET /api/v1/chats/:chat/world") return Promise.resolve(worldAt("world", 1));
          if (key === "GET /api/v1/chats/:chat/state/overview") return Promise.resolve(OVERVIEW);
          return Promise.reject(new Error("not read here"));
        }) as RpeClient["call"],
      };
      const root = page.document.createElement("div") as PageElement;
      await act(() => {
        render(h(AppContext.Provider, { value: { client, timers: TEST_TIMERS, kept: () => new Promise(() => undefined) } as unknown as UiApp }, h(WorldPage, { chat: CHAT })), root as unknown as HTMLElement);
      });
      await act(() => settle());
      const bar = () => root.querySelectorAll(".lre-seg").find((e) => e.getAttribute("aria-label") === "Views of the world")?.querySelectorAll("button") ?? [];
      expect(bar().map((b) => [b.textContent, b.getAttribute("aria-pressed")])).toEqual([["Overview", "true"], ["Browse", "false"], ["Hierarchy", "false"], ["Prompt Snapshot", "false"], ["Compare Turns", "false"]]);
      expect(root.querySelectorAll('[data-view="overview"]')).toHaveLength(1);
      expect(root.textContent).toContain("The failing lamp");
      expect(root.querySelectorAll("h2").map((e) => e.textContent)).toEqual(["World"]);
      expect(asked.filter((a) => a.key.endsWith("/state/overview")).map((a) => a.query)).toEqual([{}]);
      expect(asked.some((a) => a.key === "GET /api/v1/chats/:chat/world")).toBe(false);
      // The picker is the page's, and the Overview is read again at the turn it names.
      const picker = root.querySelector("select");
      if (picker === null) throw new Error("no picker");
      picker.value = "turn-30";
      await act(() => {
        picker.dispatchEvent(new PageEvent("change"));
      });
      await act(() => settle());
      expect(asked.filter((a) => a.key.endsWith("/state/overview")).map((a) => a.query)).toEqual([{}, { turn: "turn-30" }]);
      // Back to the tree: it reads at that turn too.
      await act(() => bar()[2]?.click());
      await act(() => settle());
      expect(asked.filter((a) => a.key === "GET /api/v1/chats/:chat/world").map((a) => a.query).at(-1)).toMatchObject({ turn: "turn-30" });
      await act(() => render(null, root as unknown as HTMLElement));
      expect(root.childNodes).toHaveLength(0);
      // A link that carries an address of a level lands in the tree, at that level.
      await act(() => {
        render(h(AppContext.Provider, { value: { client, timers: TEST_TIMERS, kept: () => new Promise(() => undefined) } as unknown as UiApp }, h(WorldPage, { chat: CHAT, at: ["world"] })), root as unknown as HTMLElement);
      });
      await act(() => settle());
      expect(bar().map((b) => b.getAttribute("aria-pressed"))).toEqual(["false", "false", "true", "false", "false"]);
      expect(root.textContent).toContain("Calder Point");
      await act(() => render(null, root as unknown as HTMLElement));
      expect(root.childNodes).toHaveLength(0);
    } finally {
      page.close();
    }
  });
});

describe("the World page's Browse and the detail of a thing", () => {
  function browse(over: Partial<BrowseViewProps> = {}) {
    const calls: string[] = [];
    const props: BrowseViewProps = {
      kind: "people",
      onKind: (k) => calls.push(`kind ${k}`),
      filter: NO_FILTER,
      onFilter: (f) => calls.push(`filter ${JSON.stringify(f)}`),
      draft: "",
      onDraft: (w) => calls.push(`draft ${w}`),
      words: "",
      onSearch: () => calls.push("search"),
      onClear: () => calls.push("clear"),
      searchKind: "any",
      onSearchKind: (k) => calls.push(`searching ${k}`),
      list: { items: PEOPLE_FIRST.items, total: 3, more: true, loading: false, problem: null, onMore: () => calls.push("more") },
      found: { reply: null, loading: false, problem: null, onAll: () => calls.push("all") },
      onDetail: (t) => calls.push(`detail ${t.ref} ${t.kind}`),
      onTree: (r) => calls.push(`tree ${r}`),
      ...over,
    };
    const tree = expand(h(BrowseView, props));
    return { tree, text: textOf(tree), calls };
  }
  const inRow = (tree: unknown, ref: string, text: string) => elements(elements(tree).find((e) => e.type === "li" && e.props["data-ref"] === ref)?.props.children).find((e) => e.type === "button" && textOf(e.props.children) === text)?.props.onClick as (() => void) | undefined;

  test("a sort's rows show what each is, its tier, where it sits and whether it is gone, a page at a time, each opening its detail or its level", () => {
    const { tree, text, calls } = browse();
    expect(elements(tree).filter((e) => e.type === "li").map((e) => e.props["data-ref"])).toEqual(["entity:moira", "entity:ash"]);
    expect(text).toContain("2 of 3 people");
    expect(text).toContain("Moira Vell");
    expect(text).toContain("principal");
    expect(text).toContain("in The lamp room");
    press(tree, "More");
    inRow(tree, "entity:moira", "Details")?.();
    inRow(tree, "entity:moira", "In Hierarchy")?.();
    expect(calls).toEqual(["more", "detail entity:moira people", "tree entity:moira"]);
    const last = browse({ list: { items: PEOPLE_LAST.items, total: 3, more: false, loading: false, problem: null, onMore: () => undefined } });
    expect(last.text).toContain("gone");
    expect(last.text).toContain("in The skiff, at The quay");
    expect(last.text).not.toContain("More");
    const quests = browse({ kind: "quests", list: { items: QUESTS.items, total: 1, more: false, loading: false, problem: null, onMore: () => undefined } });
    expect(quests.text).toContain("1 quest");
    expect(quests.text).toContain("open");
    expect(quests.text).toContain("stage: Asked");
    expect(inRow(quests.tree, "quest:lamp-fault", "In Hierarchy")).toBeUndefined();
    expect(browse({ list: { items: [], total: 0, more: false, loading: false, problem: null, onMore: () => undefined } }).text).toContain("The world holds no people.");
    expect(browse({ filter: { ...NO_FILTER, here: true }, list: { items: NO_PEOPLE.items, total: 0, more: false, loading: false, problem: null, onMore: () => undefined } }).text).toContain("None of the people fits the filters.");
  });

  test("the filters narrow a list by what is here, a level, who holds it, a tier and whether it is gone, and offer only what applies to the sort", () => {
    const shown = browse({ filter: { ...NO_FILTER, here: true, gone: "also" } });
    expect(shown.text).toContain("Filters (2)");
    expect(elements(shown.tree).filter((e) => typeof e.props["data-filter"] === "string").map((e) => e.props["data-filter"])).toEqual(["here", "at", "held", "tier"]);
    const at = elements(elements(shown.tree).find((e) => e.props["data-filter"] === "at")?.props.children).find((e) => e.type === "input");
    ((at?.props.onChange ?? at?.props.oninput) as (event: unknown) => void)({ currentTarget: { value: "place:quay" } });
    press(shown.tree, "Only gone");
    press(shown.tree, "Clear the filters");
    expect(shown.calls).toEqual([`filter ${JSON.stringify({ ...NO_FILTER, here: true, gone: "also", at: "place:quay" })}`, `filter ${JSON.stringify({ ...NO_FILTER, here: true, gone: "only" })}`, `filter ${JSON.stringify(NO_FILTER)}`]);
    const quests = browse({ kind: "quests" });
    expect(elements(quests.tree).filter((e) => typeof e.props["data-filter"] === "string").map((e) => e.props["data-filter"])).toEqual(["here", "at"]);
  });

  test("a search lists what the world's search found, best first, each opening its detail, with the matches it did not give offered", () => {
    const { tree, text, calls } = browse({ draft: "lamp", words: "lamp", found: { reply: FOUND, loading: false, problem: null, onAll: () => calls.push("all") } });
    expect(text).toContain("3 matches for “lamp”, best first.");
    expect(text).toContain("matched name · in Calder Point");
    expect(text).toContain("matched objective");
    expect(elements(tree).filter((e) => e.type === "li").map((e) => e.props["data-ref"])).toEqual(["place:lamp-room", "quest:lamp-fault"]);
    press(tree, "Show the 1 more match");
    inRow(tree, "place:lamp-room", "Details")?.();
    inRow(tree, "quest:lamp-fault", "Details")?.();
    expect(inRow(tree, "quest:lamp-fault", "In Hierarchy")).toBeUndefined();
    const form = elements(tree).find((e) => e.props["data-search"] !== undefined);
    (form?.props.onSubmit as (event: { preventDefault(): void }) => void)({ preventDefault: () => undefined });
    press(tree, "Clear");
    expect(calls).toEqual(["all", "detail place:lamp-room places", "detail quest:lamp-fault quests", "search", "clear"]);
    expect(browse({ words: "zzz", found: { reply: { words: "zzz", hits: [], more: 0 }, loading: false, problem: null, onAll: () => undefined } }).text).toContain("Nothing in the world matches “zzz”.");
  });

  function detail(over: Partial<DetailViewProps> = {}) {
    const calls: string[] = [];
    const actions: DetailActions = { onLevel: (ref) => calls.push(`level ${ref}`), onQuest: (id) => calls.push(`quest ${id}`), onPlace: (id) => calls.push(`place ${id}`), onCast: () => calls.push("cast"), onEdit: (id) => calls.push(`edit ${id}`) };
    const room = worldAt("place:lamp-room", 1);
    const props: DetailViewProps = {
      target: { ref: "place:lamp-room", name: "The lamp room", kind: "places", row: null },
      kind: "places",
      node: room?.nodes[0] ?? null,
      held: room?.nodes.slice(1) ?? [],
      loading: false,
      problem: null,
      actions,
      onBack: () => calls.push("back"),
      onOpen: (t) => calls.push(`open ${t.ref}`),
      slots: { value: (_node, line) => h("span", { "data-history": line.key }, "History"), fact: (_node, fact) => h("span", { "data-history": fact.key }, "History"), systems: h("span", { "data-systems": "yes" }, "Systems") },
      ...over,
    };
    const tree = expand(h(DetailView, props));
    return { tree, text: textOf(tree), calls };
  }

  test("a place's detail shows every value with where it comes from and its mark, its facts, what is in it and its systems, each value with its history, and the ways to its page", () => {
    const { tree, text, calls } = detail();
    expect(text).toContain("The lamp room");
    expect(text).toContain("keeperinherited from Calder PointMoira Vell");
    expect(text).toContain("weatherkept by the weather systemnorth wind, sleet");
    expect(text).toContain("lampits own; exact, proposed, by the GM, turn 31dark");
    expect(text).toContain("fact lamp: the chimney glass cracked in the cold");
    expect(text).toContain("smell: paraffin and cold brass");
    expect(elements(tree).filter((e) => e.props["data-history"] !== undefined).map((e) => e.props["data-history"])).toEqual(["weather", "keeper", "lamp", "lamp", "smell"]);
    expect(elements(tree).some((e) => e.props["data-systems"] === "yes")).toBe(true);
    expect(elements(tree).filter((e) => e.type === "li").map((e) => e.props["data-ref"])).toEqual(["entity:moira", "entity:logbook"]);
    press(tree, "On the Places page");
    press(tree, "In Hierarchy");
    press(tree, "All places");
    press(tree, "In place:calder-point");
    const holds = elements(elements(tree).find((e) => e.props["data-ref"] === "entity:moira")?.props.children).find((e) => e.type === "button");
    (holds?.props.onClick as () => void)();
    expect(calls).toEqual(["place lamp-room", "level place:lamp-room", "back", "open place:calder-point", "open entity:moira"]);
  });

  test("a person's detail goes to the Cast page and to the GM page to edit, and a quest's, which is no level of the tree, names its stage and goes to the Quests page", () => {
    const moira = worldAt("entity:moira", 1);
    const person = detail({ target: { ref: "entity:moira", name: "Moira Vell", kind: "people", row: null }, kind: "people", node: moira?.nodes[0] ?? null, held: [] });
    press(person.tree, "On the Cast page");
    press(person.tree, "Edit in GM → People");
    expect(person.calls).toEqual(["cast", "edit moira"]);
    expect(person.text).toContain("holdingits ownthe logbook");
    const row = QUESTS.items[0] ?? null;
    const quest = detail({ target: { ref: "quest:lamp-fault", name: "The failing lamp", kind: "quests", row }, kind: "quests", node: null, held: [] });
    expect(quest.text).toContain("The failing lamp");
    expect(quest.text).toContain("Stands at Asked.");
    expect(quest.text).toContain("A quest's record is kept on the Quests page");
    expect(elements(quest.tree).some((e) => e.props["data-section"] === "values")).toBe(false);
    press(quest.tree, "On the Quests page");
    expect(quest.calls).toEqual(["quest lamp-fault"]);
    expect(banners(detail({ node: null, held: [], problem: "Nothing in the world is called place:x." }).tree)).toMatchObject([{ title: "It could not be read" }]);
  });

  test("a thing's systems stand in a section of their own, named, right under its head and before its values; a quest has none", () => {
    const moira = worldAt("entity:moira", 1);
    const person = detail({ target: { ref: "entity:moira", name: "Moira Vell", kind: "people", row: null }, kind: "people", node: moira?.nodes[0] ?? null, held: [] });
    const sections = elements(person.tree).filter((e) => e.type === "section").map((e) => e.props["data-section"]);
    expect(sections.slice(0, 3)).toEqual(["detail", "systems", "values"]);
    const systems = elements(person.tree).find((e) => e.props["data-section"] === "systems");
    expect(textOf(systems?.props.children)).toStartWith("Systems");
    expect(elements(systems?.props.children).some((e) => e.props["data-systems"] === "yes")).toBe(true);
    const quest = detail({ target: { ref: "quest:lamp-fault", name: "The failing lamp", kind: "quests", row: QUESTS.items[0] ?? null }, kind: "quests", node: null, held: [] });
    expect(elements(quest.tree).some((e) => e.props["data-section"] === "systems")).toBe(false);
  });

  test("the page's Browse reads a sort a page at a time by the route's cursor, searches the world, and opens a detail from the tree's own read", async () => {
    const page = openPage();
    try {
      const asked: { key: string; params: Readonly<Record<string, string>>; query: Record<string, unknown> }[] = [];
      const client = {
        call: ((key: string, params: Readonly<Record<string, string>>, options?: { query?: Record<string, unknown> }) => {
          const query = options?.query ?? {};
          asked.push({ key, params, query });
          if (key === "GET /api/v1/chats/:chat/turns") return Promise.resolve({ turns: EARLIER, more: false });
          if (key === "GET /api/v1/chats/:chat/world/kinds/:kind") return Promise.resolve(query.cursor === undefined ? PEOPLE_FIRST : PEOPLE_LAST);
          if (key === "GET /api/v1/chats/:chat/world/search") return Promise.resolve(FOUND);
          if (key === "GET /api/v1/chats/:chat/world") return Promise.resolve(worldAt(String(query.at), 1));
          return Promise.reject(new Error("not read here"));
        }) as RpeClient["call"],
      };
      const root = page.document.createElement("div") as PageElement;
      await act(() => {
        render(h(AppContext.Provider, { value: { client, timers: TEST_TIMERS, kept: () => new Promise(() => undefined) } as unknown as UiApp }, h(WorldPage, { chat: CHAT })), root as unknown as HTMLElement);
      });
      await act(() => settle());
      const button = (words: string) => root.querySelectorAll("button").find((b) => b.textContent === words);
      await act(() => button("Browse")?.click());
      await act(() => settle());
      expect(asked.filter((a) => a.key.includes("/kinds/")).map((a) => [a.params.kind, a.query])).toEqual([["people", { limit: 30 }]]);
      expect(root.textContent).toContain("Moira Vell");
      expect(root.textContent).toContain("2 of 3 people");
      await act(() => button("More")?.click());
      await act(() => settle());
      expect(asked.filter((a) => a.key.includes("/kinds/")).map((a) => a.query.cursor)).toEqual([undefined, "entity:ash"]);
      expect(root.textContent).toContain("Tam");
      const box = root.querySelector('input[type="search"]');
      if (box === null) throw new Error("no search box");
      box.value = "lamp";
      await act(() => {
        box.dispatchEvent(new PageEvent("input"));
      });
      await act(() => {
        root.querySelector("form")?.dispatchEvent(new PageEvent("submit"));
      });
      await act(() => settle());
      expect(asked.filter((a) => a.key.endsWith("/world/search")).map((a) => a.query)).toEqual([{ words: "lamp" }]);
      expect(root.textContent).toContain("3 matches for “lamp”, best first.");
      await act(() => root.querySelector("li button")?.click());
      await act(() => settle());
      expect(asked.filter((a) => a.key === "GET /api/v1/chats/:chat/world").map((a) => a.query)).toContainEqual({ at: "place:lamp-room", depth: 1, values: "all" });
      expect(root.textContent).toContain("Values and relations");
      expect(root.querySelectorAll("[data-detail]")).toHaveLength(1);
      await act(() => render(null, root as unknown as HTMLElement));
      expect(root.childNodes).toHaveLength(0);
    } finally {
      page.close();
    }
  });
});

describe("the World page's As given", () => {
  test("it shows the turn's world state as the text kept in its folder, and for a turn whose folder was pruned says it is not kept", async () => {
    const kept = textOf(expand(h(GivenView, { turn: "turn-30", noTurns: false, read: { kept: true, text: "### At hand\n\nThe lamp room [lamp-room] (place)" }, loading: false, problem: null })));
    expect(kept).toContain("### At hand");
    expect(kept).toContain("The lamp room [lamp-room] (place)");
    const pruned = expand(h(GivenView, { turn: "turn-28", noTurns: false, read: { kept: false }, loading: false, problem: null }));
    expect(textOf(pruned)).toBe("not kept: turn folders past `retention.turnFolders`");
    expect(textOf(pruned)).toBe(NOT_KEPT);
    // The read asks for the turn's own file, and a refusal that the folder has no such file is "not kept"; any other is the page's problem.
    const asked: unknown[] = [];
    const answering = (answer: () => Promise<unknown>) => ({ call: ((key: string, params: unknown) => (asked.push([key, params]), answer())) as RpeClient["call"] });
    expect(await readGivenOf(answering(() => Promise.resolve({ name: "world-state.md", text: "the state" })), CHAT, "turn-30")).toEqual({ kept: true, text: "the state" });
    expect(asked).toEqual([["GET /api/v1/chats/:chat/turns/:turn/files/*", { chat: CHAT, turn: "turn-30", "*": "world-state.md" }]]);
    expect(await readGivenOf(answering(() => Promise.reject(new RpeError(404, "Turn turn-28's folder has no file world-state.md."))), CHAT, "turn-28")).toEqual({ kept: false });
    await expect(readGivenOf(answering(() => Promise.reject(new RpeError(500, "broke"))), CHAT, "turn-28")).rejects.toThrow("broke");
  });
});

describe("the World page's Between", () => {
  const BETWEEN: WorldBetweenReply = {
    from: { turn: "turn-28", n: 28 },
    to: { turn: "turn-31", n: 31, head: true },
    rows: [
      {
        ref: "place:lamp-room",
        name: "The lamp room",
        changes: [
          { id: "11", turn: "turn-30", n: 30, placed: false, his: false, lane: "story", op: "store.value", words: "store.value", by: "author", value: { at: "place:lamp-room", key: "lamp", value: "dark" }, applied: true, parts: ["lamp"] },
          { id: "12", turn: "", n: 32, placed: true, his: true, lane: "engine", op: "store.fact", words: "store.fact", by: "player", value: { about: "place:lamp-room", key: "glass", value: "cracked" }, applied: false, parts: ["glass"] },
        ],
      },
      { ref: "world", name: "The Calder coast", changes: [{ id: "13", turn: "turn-31", n: 31, placed: true, his: false, lane: "engine", op: "clock", words: "clock", by: null, value: { to: 120 }, applied: true, parts: [] }] },
    ],
  };
  function between(over: Partial<BetweenViewProps> = {}) {
    const calls: string[] = [];
    const props: BetweenViewProps = { read: BETWEEN, loading: false, problem: null, turns: EARLIER.filter((t) => t.onPath), from: "turn-28", to: null, onFrom: (t) => calls.push(`from ${t}`), onTo: (t) => calls.push(`to ${t}`), onLevel: (ref) => calls.push(`level ${ref}`), history: (level, part, turn) => h("span", { "data-history": `${level} ${part} ${turn}` }, "History"), ...over };
    const tree = expand(h(BetweenView, props));
    return { tree, text: textOf(tree), calls };
  }

  test("the changes are grouped by level, each worded by its kind with its turn and maker, each part opening its value's history and each level opening in the tree", () => {
    const { tree, text, calls } = between();
    expect(text).toContain("From turn 28 to the latest scene, after turn 31.");
    expect(elements(tree).filter((e) => typeof e.props["data-level"] === "string").map((e) => e.props["data-level"])).toEqual(["place:lamp-room", "world"]);
    expect(elements(tree).filter((e) => typeof e.props["data-change"] === "string").map((e) => textOf(e.props.children))).toEqual([
      "set lamp to darkturn 30 · story lane · by authorHistory",
      "yours recorded a fact on glass: “cracked”not appliedsince the newest turn · engine lane · by playerHistory",
      "clock: to: 120before turn 31 · engine lane",
    ]);
    expect(elements(tree).filter((e) => typeof e.props["data-history"] === "string").map((e) => e.props["data-history"])).toEqual(["place:lamp-room lamp null", "place:lamp-room glass null"]);
    const levels = elements(tree).filter((e) => e.type === "button" && textOf(e.props.children) === "In Hierarchy");
    (levels[1]?.props.onClick as () => void)();
    expect(calls).toEqual(["level world"]);
    expect(changeWords({ op: "store.note", value: { at: "world", text: "the bell is cracked" }, parts: [] })).toBe("wrote a note: the bell is cracked");
    // A change of a kind the page has no words for is worded by its operation's name and what it carried.
    expect(changeWords({ op: "castlife.plan", value: { who: "tam" }, parts: [] })).toBe("castlife.plan: who: tam");
  });

  test("each part a change wrote has its own History button, named for the part, under the change", async () => {
    const page = openPage();
    try {
      const root = page.document.createElement("div");
      const props: BetweenViewProps = { read: BETWEEN, loading: false, problem: null, turns: EARLIER.filter((t) => t.onPath), from: "turn-28", to: null, onFrom: () => undefined, onTo: () => undefined, onLevel: () => undefined, history: (level, part, turn) => h(HistoryToggle, { chat: CHAT, level, part, turn }) };
      await act(() => render(h(BetweenView, props), root as unknown as HTMLElement));
      const named = (id: string) => (root.querySelector(`[data-change="${id}"]`) as PageElement).querySelectorAll("button").map((b) => b.textContent.trim());
      expect(named("11")).toEqual(["History of lamp"]);
      expect(named("12")).toEqual(["History of glass"]);
      expect(named("13")).toEqual([]);
      await act(() => render(null, root as unknown as HTMLElement));
    } finally {
      page.close();
    }
  });

  test("it says when nothing changed, when no turn was played, and how a read was refused", () => {
    expect(between({ read: { ...BETWEEN, rows: [] } }).text).toContain("Nothing changed between them.");
    expect(between({ read: null, turns: [] }).text).toContain("nothing to compare");
    expect(banners(between({ read: null, problem: "Turn turn-9 is not on the path chat chat-calder shows now." }).tree)).toMatchObject([{ title: "The changes could not be read" }]);
    expect(elements(between({ read: null, loading: true }).tree).some(e => e.props["aria-label"] === "Loading the changes")).toBe(true);
  });
});
