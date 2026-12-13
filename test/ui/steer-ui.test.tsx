// Steer and Resume-With-Steer UI behavior across HaltedOffer, RunExtras, Play SteerAuthorForm/TurnRunning,
// LedgerTurnView, and StandingSessionCard. Every name and word here is invented.

import { describe, expect, test } from "bun:test";
import { h, render } from "preact";
import type { GoOnAsk, HaltedTurn, StandingSessionSummary, TraceEvent, TraceRecord, TurnLedgerReply } from "../../src/shared/api";
import { SteerAuthorForm, TurnRunning } from "../../src/frontend/play/now";
import { AppContext as UiAppContext, type UiApp } from "../../src/ui/app";
import { HaltedOffer } from "../../src/ui/halted";
import { applyRecord, EMPTY_LIVE, type RunNode, runOf } from "../../src/ui/live-model";
import { RunExtras } from "../../src/ui/pages/live/controls";
import { StandingSessionCard } from "../../src/ui/pages/sessions/standing";
import { LedgerTurnView } from "../../src/ui/pages/turns/ledger-view";
import { openPage, PageEvent, type PageElement } from "./kept/dom";
import { expand, textOf } from "./vnodes";

const CHAT = "chat-lantern";
const TURN = "turn-42";

function haltedFixture(over: Partial<HaltedTurn> = {}): HaltedTurn {
  return {
    turn: TURN,
    message: "m-1",
    cause: "stopped",
    at: Date.UTC(2031, 4, 2, 10, 0),
    calls: 3,
    usage: { calls: 3, input: 12_000, cacheRead: 0, cacheWrite: 0, output: 800 },
    ms: 45_000,
    shown: "",
    lead: { definition: "author", connection: "Main", model: "m-core" },
    points: [{ call: 2, at: Date.UTC(2031, 4, 2, 9, 59), tools: ["world_query"] }],
    whole: true,
    parked: false,
    tried: null,
    ...over,
  };
}

function minimalLedger(over: Partial<TurnLedgerReply> = {}): TurnLedgerReply {
  return {
    turn: TURN,
    chat: CHAT,
    state: "open",
    active: true,
    releasedAt: null,
    usage: { calls: 0, input: 0, cacheRead: 0, cacheWrite: 0, output: 0 },
    said: [],
    hours: [],
    message: { id: "m-1", text: "I open the hatch.", kind: "new", whole: false, workflow: null, target: null, feedback: null, received: 1_000, speaker: null, swipe: null },
    outline: { window: "outline", present: false, locked: false, beats: [] },
    pieces: [],
    parts: [],
    spots: [],
    improvised: [],
    trials: [],
    promises: [],
    owed: [],
    objections: [],
    landedOtherwise: [],
    saidToPeople: [],
    overwrittenLater: [],
    faults: [],
    names: {},
    wholeFiles: [],
    engineOff: false,
    ...over,
  };
}

async function flush(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

function typeInto(el: PageElement, value: string): void {
  el.value = value;
  el.dispatchEvent(new PageEvent("input"));
}

function findButton(root: PageElement, label: string): PageElement {
  const buttons = root.querySelectorAll("button");
  const found = buttons.find((b) => b.textContent.trim() === label);
  if (found === undefined) throw new Error(`Button "${label}" not found in: ${root.textContent}`);
  return found;
}

function makeRoot(page: ReturnType<typeof openPage>): PageElement {
  return page.document.createElement("div") as PageElement;
}

describe("HaltedOffer resume-with-steer", () => {
  test("renders optional steer input and passes say on Resume and From an earlier point", async () => {
    const page = openPage();
    const root = makeRoot(page);
    try {
      const sent: Array<{ route: string; body?: unknown }> = [];
      const client = {
        call: async (route: string, _params: unknown, opts?: { body?: unknown }) => {
          sent.push({ route, body: opts?.body });
          return { started: { generation: "g-next", as: "regenerate", shown: "drop" } };
        },
      };

      render(h(HaltedOffer, { halted: haltedFixture(), chat: CHAT, client: client as never }), root as unknown as Element);

      const box = root.querySelector("[data-halted-steer] textarea") as PageElement | null;
      expect(box).not.toBeNull();
      expect(root.textContent).toContain("Steer the Author on resume (optional)");

      // Blank steer omits `say`.
      findButton(root, "Resume").click();
      await flush();
      expect(sent[0]).toEqual({ route: "POST /api/v1/chats/:chat/turns/:turn/go-on", body: {} });

      // Non-empty steer merges `{ say }` on Resume.
      typeInto(box!, "  Wrap up at the dock.  ");
      await flush();
      findButton(root, "Resume").click();
      await flush();
      expect(sent[1]).toEqual({
        route: "POST /api/v1/chats/:chat/turns/:turn/go-on",
        body: { say: "Wrap up at the dock." } satisfies GoOnAsk,
      });
      // Cleared after successful start.
      expect(box!.value).toBe("");

      // Merges `{ from, say }` when resuming from an earlier point.
      typeInto(box!, "Try a quieter entrance.");
      await flush();
      findButton(root, "From an earlier point…").click();
      await flush();
      findButton(root, "Resume from here").click();
      await flush();
      expect(sent[2]).toEqual({
        route: "POST /api/v1/chats/:chat/turns/:turn/go-on",
        body: { from: 2, say: "Try a quieter entrance." } satisfies GoOnAsk,
      });
    } finally {
      render(null, root as unknown as Element);
      page.close();
    }
  });
});

describe("RunExtras honest say feedback", () => {
  test("clears input only on done: true and preserves text with error on done: false", async () => {
    const page = openPage();
    const root = makeRoot(page);
    try {
      let sayDone = false;
      const calls: Array<{ route: string; body?: unknown }> = [];
      const app = {
        client: {
          call: async (route: string, _params: unknown, opts?: { body?: unknown }) => {
            calls.push({ route, body: opts?.body });
            if (route.endsWith("/live")) return { running: true, paused: false };
            if (route.endsWith("/files")) return { entries: [] };
            if (route.endsWith("/say")) return { done: sayDone };
            return {};
          },
          follow: () => () => undefined,
        },
        go: () => undefined,
      } as unknown as UiApp;

      const scope = { user: "u1", chat: CHAT, session: "s1", turn: TURN };
      const rec = (seq: number, event: TraceEvent): TraceRecord => ({ seq, run: "run-1", at: seq * 10, agent: { id: "a1", definition: "author" }, scope, event });
      const model = [rec(1, { kind: "run_started", run: "turn", turn: "new", lead: "author" })].reduce(applyRecord, EMPTY_LIVE);
      const run = runOf(model, "run-1") as RunNode;

      render(
        h(UiAppContext.Provider, { value: app }, h(RunExtras, { chat: CHAT, run })),
        root as unknown as Element,
      );
      await flush();

      const textarea = root.querySelector("textarea") as PageElement;
      typeInto(textarea, "Hold the storm back.");
      await flush();

      // done: false -> keep text, show failure plainly, no false success message.
      findButton(root, "Say it").click();
      await flush();
      expect(textarea.value).toBe("Hold the storm back.");
      expect(root.textContent).toContain("Could not reach the Author right now.");
      expect(root.textContent).not.toContain("Said: the Author hears it");

      // done: true -> clear text and show confirmation.
      sayDone = true;
      findButton(root, "Say it").click();
      await flush();
      expect(textarea.value).toBe("");
      expect(root.textContent).toContain("Said: the Author hears it at its next step.");
    } finally {
      render(null, root as unknown as Element);
      page.close();
    }
  });
});

describe("Play TurnRunning / SteerAuthorForm and LedgerTurnView steer controls", () => {
  test("SteerAuthorForm clears on done: true, preserves text on done: false, and sends on Enter", async () => {
    const page = openPage();
    const root = makeRoot(page);
    try {
      const sent: string[] = [];
      let nextDone = false;
      const onSteer = async (text: string) => {
        sent.push(text);
        return { done: nextDone };
      };

      render(h(TurnRunning, { onWatch: null, onSteer }), root as unknown as Element);
      const box = root.querySelector("[data-steer-author] textarea") as PageElement;
      expect(box).not.toBeNull();

      typeInto(box, "Focus on the lantern.");
      await flush();
      findButton(root, "Steer").click();
      await flush();
      expect(sent).toEqual(["Focus on the lantern."]);
      expect(box.value).toBe("Focus on the lantern.");
      expect(root.textContent).toContain("Could not reach the Author right now.");

      nextDone = true;
      const enter = new PageEvent("keydown") as PageEvent & { key?: string; shiftKey?: boolean };
      enter.key = "Enter";
      enter.shiftKey = false;
      box.dispatchEvent(enter);
      await flush();
      expect(sent).toEqual(["Focus on the lantern.", "Focus on the lantern."]);
      expect(box.value).toBe("");
      expect(root.textContent).toContain("Sent to the Author.");
    } finally {
      render(null, root as unknown as Element);
      page.close();
    }
  });

  test("SteerAuthorForm stays usable standalone and LedgerTurnView shows steer only while running", () => {
    expect(typeof SteerAuthorForm).toBe("function");
    const steer = { text: "", busy: false, status: null, onChange: () => undefined, onSend: () => undefined };
    const runningText = textOf(expand(h(LedgerTurnView, { ledger: minimalLedger({ active: true }), now: 2_000, onBack: () => undefined, steer })));
    expect(runningText).toContain("Steer");
    const settledText = textOf(expand(h(LedgerTurnView, { ledger: minimalLedger({ state: "settled", active: false }), now: 2_000, onBack: () => undefined, steer })));
    expect(settledText).not.toContain("Steer");
  });
});

describe("StandingSessionCard urgent default", () => {
  test("defaults urgent to true when session.atWork is true and passes urgent to standing say route", async () => {
    const page = openPage();
    const root = makeRoot(page);
    try {
      const sent: Array<{ route: string; body?: unknown }> = [];
      const app = {
        client: {
          call: async (route: string, _params: unknown, opts?: { body?: unknown }) => {
            sent.push({ route, body: opts?.body });
            return { key: "author", displayName: "The Author", became: "at-work" };
          },
        },
      } as unknown as UiApp;

      const session: StandingSessionSummary = {
        key: "author",
        session: "sess-author",
        definition: "author",
        displayName: "The Author",
        role: "author",
        state: "working",
        atWork: true,
        doing: "turn-42",
        tokens: 8_000,
        tellTokens: 60_000,
        largest: [],
        lastTidyAt: null,
        stretches: 2,
        waiting: { words: 0, payloads: 0 },
      };

      render(
        h(UiAppContext.Provider, { value: app }, h(StandingSessionCard, { chat: CHAT, session, onChanged: () => undefined })),
        root as unknown as Element,
      );

      findButton(root, "Speak to it").click();
      await flush();

      const checkboxes = root.querySelectorAll('input[type="checkbox"]');
      expect(checkboxes).toHaveLength(2);
      // Wake defaults false, Urgent defaults true while atWork is true.
      expect(checkboxes[0]!.checked).toBe(false);
      expect(checkboxes[1]!.checked).toBe(true);

      const box = root.querySelector("[data-say-panel] textarea") as PageElement;
      typeInto(box, "Finish the dialogue.");
      await flush();
      findButton(root, "Send").click();
      await flush();

      expect(sent).toEqual([
        {
          route: "POST /api/v1/chats/:chat/sessions/standing/:key/say",
          body: { text: "Finish the dialogue.", wake: false, urgent: true },
        },
      ]);
    } finally {
      render(null, root as unknown as Element);
      page.close();
    }
  });
});
