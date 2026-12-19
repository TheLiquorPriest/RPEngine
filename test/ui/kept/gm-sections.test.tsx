// The GM page's Story, Edits, Time and Routines sections, drawn by Preact in a page of its own (dom.ts) over the contract a section is given
// (`GmSectionView`) and a hand-made App: what each shows, and what each press sends.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { render } from "preact";
import { act } from "preact/test-utils";
import { AppContext, type App } from "../../../src/frontend/app";
import type { BulkEditor } from "../../../src/frontend/gm/editor";
import type { GmSectionProps } from "../../../src/frontend/registry";
import type { EditOp } from "../../../src/shared/edit-ops";
import type { GmView, StateView } from "../../../src/shared/state-view";
import { createStore } from "../../../src/ui/store";
import type { GmPageSection, GmSectionView } from "../../../src/ui/kept/gm/section";
import { rosterEntity } from "../../../src/shared/gm-parts";
import { section as entities } from "../../../src/ui/kept/gm/people";
import { section as edits } from "../../../src/ui/kept/gm/edits";
import { section as routines } from "../../../src/ui/kept/gm/routines";
import { section as story } from "../../../src/ui/kept/gm/story";
import { section as time } from "../../../src/ui/kept/gm/time";
import { openPage, type Page, type PageElement, PageEvent } from "./dom";

let page: Page;
beforeAll(() => {
  page = openPage();
});
afterAll(() => page.close());

const words = (el: PageElement): string => el.textContent.replace(/\s+/g, " ").trim();

/** The one enabled button that says `text`. */
function button(root: PageElement, text: string): PageElement {
  const found = root.querySelectorAll("button").filter((b) => words(b) === text && !b.disabled);
  const [only] = found;
  if (found.length !== 1 || only === undefined) throw new Error(`${found.length} buttons say “${text}”`);
  return only;
}

/** Waits, as a person does, until `check` holds. */
async function until(what: string, check: () => boolean): Promise<void> {
  for (let tries = 0; tries < 250; tries++) {
    await act(() => {
      const { promise, resolve } = Promise.withResolvers<void>();
      setTimeout(resolve, 2);
      return promise;
    });
    if (check()) return;
  }
  throw new Error(`The page never showed ${what}.`);
}

interface Rig {
  root: PageElement;
  edited: { ops: EditOp[]; done: string | undefined }[];
  requests: Record<string, unknown>[];
  toasts: string[];
  reloads: number;
  opened: (string | null)[];
}

/** A section drawn over a view of the GM's parts and a state view, with every request answered by `answer`. */
async function draw(section: GmPageSection, gm: Partial<GmView>, view: Partial<StateView>, answer: (request: Record<string, unknown>) => unknown, id: string | null = null): Promise<Rig> {
  const rig: Rig = { root: page.document.createElement("div") as unknown as PageElement, edited: [], requests: [], toasts: [], reloads: 0, opened: [] };
  page.document.body.append(rig.root);
  const app = {
    request: async (body: Record<string, unknown>) => {
      rig.requests.push(body);
      return answer(body);
    },
    toast: (text: string) => rig.toasts.push(text),
    sync: createStore({ view: { chatId: "c1", ...view } }),
    ui: createStore({ showIds: false }),
  } as unknown as App;
  const editor = {
    gm: gm as GmView,
    busy: false,
    edit: async (ops: EditOp[], done?: string) => {
      rig.edited.push({ ops, done });
      return true;
    },
  } as unknown as BulkEditor;
  const props: GmSectionView = {
    chat: "c1",
    editor,
    gm: {
      reload: async () => {
        rig.reloads += 1;
      },
    } as unknown as GmSectionProps,
    id,
    open: (next) => rig.opened.push(next),
    go: () => undefined,
    page: () => undefined,
  };
  const Section = section.component;
  await act(() => {
    render(
      <AppContext.Provider value={app}>
        <Section {...props} />
      </AppContext.Provider>,
      rig.root as unknown as HTMLElement,
    );
  });
  return rig;
}

test("Entities pages by cursor, resets on search and keeps each person or item reachable", async () => {
  const rig = await draw(entities, { entities: [], places: [], kinds: [], tiers: [] }, {}, ask => {
    const second = !!ask.after || !!ask.q;
    const entity = rosterEntity({ id: second ? "second" : "first", kind: "person", tier: "main", place: null, person: true, name: second ? "Robin" : "Sage" });
    return { part: "entities", key: "current", value: [entity], next: second ? null : "first" };
  });
  const { root, requests } = rig;
  try {
    await until("the first page", () => words(root).includes("Sage"));
    expect(words(root)).toContain("Create Person or Item");
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ part: "entities", limit: 50, includeGone: false });
    await act(() => button(root, "Load more").click());
    await until("the next page", () => words(root).includes("Robin"));
    expect(words(root).indexOf("Sage")).toBeLessThan(words(root).indexOf("Robin"));
    expect(words(root)).toContain("Sage");
    expect(requests[1]?.after).toBe("first");
    const search = root.querySelectorAll("input").find(input => input.getAttribute("aria-label") === "Search by name")!;
    await act(() => {
      search.value = "Robin";
      search.dispatchEvent(new PageEvent("input"));
    });
    await until("filtered results", () => requests.some(r => r.q === "Robin") && !words(root).includes("Sage") && words(root).includes("Robin"));
    expect(requests.at(-1)?.after).toBeUndefined();
    expect(words(root)).not.toContain("Sage");
    await act(() => button(root, "Things").click());
    expect(words(root)).not.toContain("Robin");
    await act(() => button(root, "All").click());
    expect(words(root)).toContain("Robin");
  } finally {
    await act(() => render(null, root as unknown as HTMLElement));
    root.remove();
  }
});

describe("GM → Story", () => {
  const tracks: GmView["tracks"] = [
    {
      id: "heist",
      label: "The heist",
      kind: "quest",
      visibility: "public",
      owner: "Oda",
      stage: "plan",
      stages: [
        { id: "plan", label: "Make a plan" },
        { id: "go", label: "Go in", truth: "The guard is bought." },
      ],
    },
    { id: "debt", label: "A debt", kind: "secret", visibility: "secret", owner: null, stage: "owed", stages: [{ id: "owed", label: "Owed" }] },
  ];

  test("lists every track with its stages and the one in force, and moves a track to a stage with one edit", async () => {
    const rig = await draw(story, { tracks }, {}, () => null);
    expect(rig.root.querySelectorAll("[data-lre-gm-card]").map((c) => c.getAttribute("data-lre-gm-card"))).toEqual(["heist", "debt"]);
    const heist = rig.root.querySelector('[data-lre-gm-card="heist"]') as PageElement;
    expect(words(heist)).toContain("In force");
    expect(words(heist)).toContain("The truth: The guard is bought.");
    expect(heist.querySelectorAll("button").map(words)).toEqual(["Move here"]);
    await act(() => button(heist, "Move here").click());
    expect(rig.edited).toEqual([{ ops: [{ op: "stage", track: "heist", to: "go" }], done: "Moved The heist to Go in." }]);
  });

  test("an id in the address shows that track alone, and one the world has not says so", async () => {
    const alone = await draw(story, { tracks }, {}, () => null, "debt");
    expect(alone.root.querySelectorAll("[data-lre-gm-card]")).toHaveLength(1);
    const missing = await draw(story, { tracks }, {}, () => null, "gone");
    expect(words(missing.root)).toContain("Nothing in this chat's world is a quest or track with the id gone.");
  });
});

describe("GM → Edits", () => {
  const gm: Partial<GmView> = {
    edits: [
      { messageId: "m2", seq: 0, lines: ["Oda is at the mill.", "Oda holds a key."], undo: "tap-2" },
      { messageId: "m1", seq: 1, lines: ["The heist is at Go in."], by: "Pay the guard", undo: null },
    ],
    held: [{ id: "h1", kind: "post", lines: ["Oda drops the key."], waitsOn: "reply" }],
    refused: [{ id: "r1", reason: "The mill is not a person." }],
  };

  test("lists the edits in force with their lines, the held writes and the refused ones, and Undo sends the edit's own chip", async () => {
    const rig = await draw(edits, gm, {}, () => ({ applied: true, pending: false, said: "Took it back." }));
    const text = words(rig.root);
    expect(text).toContain("Oda is at the mill.Oda holds a key.");
    expect(text).toContain("The player's action: Pay the guard");
    expect(text).toContain("Oda drops the key.");
    expect(text).toContain("Waiting for the reply to be written");
    expect(text).toContain("The mill is not a person.");
    expect(rig.root.querySelectorAll("button").map(words).filter((t) => t === "Undo")).toHaveLength(1);
    await act(() => button(rig.root, "Undo").click());
    await until("the toast", () => rig.toasts.length === 1);
    expect(rig.requests).toEqual([{ type: "lre.chip", chatId: "c1", chip: "tap-2", choice: "undo" }]);
    expect(rig.reloads).toBe(1);
    expect(rig.toasts).toEqual(["Took it back."]);
  });

  test("says so where there is nothing", async () => {
    const rig = await draw(edits, { edits: [], held: [], refused: [] }, {}, () => null);
    expect(words(rig.root)).toContain("No edit of yours is in force.");
    expect(rig.root.querySelectorAll(".lre-gm-none").map(words)).toEqual(["None.", "None."]);
  });
});

describe("GM → Time", () => {
  const view: Partial<StateView> = {
    hud: { clock: { minutes: 600, label: "Tue 15 Sep 2026, 10:00 AM", dayPart: "Morning", paused: false, scale: 1 } } as unknown as StateView["hud"],
    controls: {
      time: { sceneType: "town", sceneTicks: { town: 5, travel: 30 }, scale: 1, paused: false, interrupts: { bill: "stop" }, speedThrough: { sleep: { mode: "auto", thresholdMinutes: 60 } }, montage: "key", unitCap: { agentDays: 100, events: 500 } },
    } as unknown as StateView["controls"],
  };

  test("shows the clock, pauses it as the HUD does, and says what it did with an Undo", async () => {
    const rig = await draw(time, {}, view, (request) => (request.type === "lre.marker" ? { pending: false, undo: "tap-9" } : { applied: true, pending: false }));
    expect(words(rig.root)).toContain("Tue 15 Sep 2026, 10:00 AM");
    await act(() => button(rig.root, "Pause clock").click());
    await until("the notice", () => words(rig.root).includes("Paused the clock."));
    expect(rig.requests[0]).toEqual({ type: "lre.marker", chatId: "c1", kind: "time", control: "pause", scope: { all: true }, to: true });
    await act(() => button(rig.root, "Undo").click());
    await until("the toast", () => rig.toasts.length === 1);
    expect(rig.requests[1]).toEqual({ type: "lre.chip", chatId: "c1", chip: "tap-9", choice: "undo" });
    expect(words(rig.root)).not.toContain("Paused the clock.");
  });

  test("sets a scene's minutes and the time scale as markers of their own scope", async () => {
    const rig = await draw(time, {}, view, () => ({ pending: false, undo: "tap-3" }));
    const row = rig.root.querySelectorAll("[role=listitem]").find((r) => words(r).startsWith("Travel")) as PageElement;
    const input = row.querySelector("input") as PageElement;
    input.value = "45";
    await act(() => {
      input.dispatchEvent(new PageEvent("input"));
    });
    await act(() => button(row, "Set").click());
    await until("the request", () => rig.requests.length === 1);
    expect(rig.requests[0]).toEqual({ type: "lre.marker", chatId: "c1", kind: "time", control: "tick", scope: { sceneType: "travel" }, to: 45 });
  });

  test("a chat with no clock says so", async () => {
    const rig = await draw(time, {}, {}, () => null);
    expect(words(rig.root)).toContain("This chat plays no world, so it has no clock.");
  });
});

describe("GM → Routines", () => {
  const people = [
    { id: "oda", name: "Oda", person: true },
    { id: "wren", name: "Wren", person: true },
    { id: "me", name: "Me", person: true, pov: true },
    { id: "mill", name: "The mill", person: false },
  ];
  const gm = { entities: people, places: [], routineRoles: [{ entity: "wren", role: "enforced" }] } as unknown as Partial<GmView>;
  const day = {
    gm: {
      entity: "oda",
      name: "Oda",
      tier: "near",
      planned: true,
      follow: { mode: "follows", awareness: "balanced", role: "informative", skips: "stay", chat: null },
      skip: null,
      settings: { awareness: "balanced", invitations: "player", sociability: "usual", planBend: "standard", roles: { live: "informative", near: "informative", far: "informative", background: "enforced" }, skips: { live: "stay", near: "stay", far: "stay", background: "routine" } },
      blocks: [{ block: { id: "bake", label: "Bake", activity: "work", kind: "fixed", at: "06:00", minutes: 120 }, routine: "r", owner: { level: "own", name: "Oda", rank: 1 }, source: { type: "authored", label: "Authored" }, off: false, shadowed: [] }],
      schedules: [],
      day: { index: 3, label: "Day 3", blocks: [{ start: 360, end: 480, from: "06:00", to: "08:00", label: "Bake", activity: "work", place: null, placeName: null, kind: "work", reasons: [], origin: { type: "free" } }] },
      story: [],
      invitations: { made: [], received: [] },
    },
  };
  const answer = (request: Record<string, unknown>): unknown => (request.op === "changed" ? { changed: [{ entity: "oda", name: "Oda", follow: { mode: "off", awareness: null, role: null, skips: null }, blocks: [], schedules: [] }] } : day);

  test("lists the people but the player's, those this chat changed first, and opens one by a press", async () => {
    const rig = await draw(routines, gm, {}, answer);
    await until("the changes", () => words(rig.root).includes("Changed by you"));
    expect(rig.root.querySelectorAll(".lre-listrow-title").map(words)).toEqual(["Oda", "Wren"]);
    expect(words(rig.root)).toContain("Role set for this chat: Enforced");
    await act(() => (rig.root.querySelector("button.lre-listrow-hit") as PageElement).click());
    expect(rig.opened).toEqual(["oda"]);
  });

  test("a person opened shows their day and sends the follow form and a block's switch off as their own edits", async () => {
    const rig = await draw(routines, gm, {}, answer, "oda");
    await until("their day", () => words(rig.root).includes("Their day: Day 3"));
    expect(rig.requests[0]).toMatchObject({ type: "lre.routine", chatId: "c1", op: "day", entity: "oda", view: "gm" });
    await act(() => button(rig.root, "No routine").click());
    await act(() => button(rig.root, "Save").click());
    await until("the follow edit", () => rig.edited.length === 1);
    expect(rig.edited[0]?.ops).toEqual([{ op: "routine_follow", entity: "oda", mode: "off", awareness: null, role: null, skips: null }]);
    await act(() => button(rig.root, "Switch off").click());
    await until("the block edit", () => rig.edited.length === 2);
    expect(rig.edited[1]?.ops).toEqual([{ op: "routine_block", entity: "oda", block: "bake", value: { id: "bake", off: true } }]);
  });
});
