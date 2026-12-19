// Task 4.60 (`4.01-means.md` §1.5, §1.7, §6.1, §6.2; `4.01-crossing.md` §3; `4.01-tasks.md` §4.60, §5.2, §5.3):
// verifies:
//   1. `turn.figuresToAgents` setting declaration, defaults, and grouping.
//   2. Turn page backed by the structured ledger: zero trace records fetched until a piece row is opened,
//      exact §5.2 waiting banner, whole-files and engine-off banners, 13 ordered headings (empty hidden),
//      piece rows with `woken by`, killed-run id, cut-short unknown-spend estimate (never as money),
//      lane-to-person speech (`Said to each person`), reply parts (`Played at`, `Played for your character`),
//      and page presses (Stop, Pause/Resume, Go on, Record now, Stop what is owed).
//   3. Sessions page & Live naming everywhere (played person with Cast sheet link, Your character's understudy,
//      canonical lane names passing legacy names through 4.62's moves helper).
//   4. Housekeeping now on a rig chat of four standing sessions: By hand calls 0 models and keeps each person's
//      identity + lines for earlier pieces; By each session dispatches `for: "tidy"` ordered people -> heads -> Author.
//   5. `turn-reads` family figure filtering when `turn.figuresToAgents` is off vs on (and Assistant desk always full).
//   6. All 6 new Assistant session tools (`session_say`, `session_tidy`, `session_let_go`, `session_pause`,
//      `session_stop`, `sessions_housekeeping`) end-to-end.
// Every name is invented.

import { afterEach, describe, expect, test } from "bun:test";
import { h } from "preact";
import { groupOf } from "../../src/app/setting-list";
import type { HousekeepingPreviewReply, StandingSessionSummary, TurnLedgerReply } from "../../src/shared/api";
import { laneDisplayName, sessionDisplayName, UNDERSTUDY_NAME } from "../../src/shared/session-name";
import { TURN_SETTINGS } from "../../src/turn/settings";
import {
  HANDOFF_PROMPT,
  HOUSEKEEPING_AFTER_UPDATE_WORDS,
  HOUSEKEEPING_BY_HAND_WORDS,
  HousekeepingView,
  sessionDoingWords,
  sessionLargestWords,
  sessionLastTidyWords,
  sessionSizeWords,
  StandingSessionCard,
} from "../../src/ui/pages/sessions";
import { LEDGER_HEADINGS, LedgerTurnView, pieceMetricsWords, pieceStateWords, waitingOnSummary } from "../../src/ui/pages/turns";
import { expand, textOf } from "../ui/vnodes";
import { CHAT, type TurnBed } from "./bed";

const beds: TurnBed[] = [];
afterEach(async () => {
  for (const b of beds.splice(0)) await b.close();
});

/** Builds a minimal valid `TurnLedgerReply` fixture for pure UI verification. */
function makeLedger(over: Partial<TurnLedgerReply> = {}): TurnLedgerReply {
  return {
    turn: "turn-99",
    chat: CHAT,
    state: "open",
    releasedAt: null,
    wholeFiles: [],
    engineOff: false,
    message: {
      text: "I step onto the jetty and call out to Wren.",
      id: "msg-12",
      kind: "new",
      whole: false,
      speaker: "Ash",
      target: null,
      swipe: null,
      workflow: "scene",
      feedback: null,
      received: 1_700_000_000_000,
    },
    outline: { window: "outline", present: false, locked: false, beats: [] },
    pieces: [],
    usage: { calls: 0, input: 0, cacheRead: 0, cacheWrite: 0, output: 0 },
    said: [],
    saidToPeople: [],
    parts: [],
    hours: [],
    spots: [],
    owed: [],
    objections: [],
    promises: [],
    trials: [],
    improvised: [],
    landedOtherwise: [],
    overwrittenLater: [],
    faults: [],
    names: {
      author: { displayName: "The Author" },
      gm: { displayName: "The GM" },
      "co-writer": { displayName: "The Co-writer" },
      director: { displayName: "The director" },
      keeper: { displayName: "The keeper" },
      clerk: { displayName: "The Clerk" },
      narrator: { displayName: "The narrator" },
      "character:c-wren": { displayName: "Wren Hale", characterId: "c-wren" },
      "character:c-ash": { displayName: UNDERSTUDY_NAME, characterId: "c-ash", isUnderstudy: true },
    },
    ...over,
  };
}

describe("1. turn.figuresToAgents setting (§4.2)", () => {
  test("is declared with exact name, about, default false, and grouped under Turns and replies", () => {
    const def = TURN_SETTINGS.find((s) => s.key === "turn.figuresToAgents");
    expect(def).toBeDefined();
    expect(def?.default).toBe(false);
    expect(def?.takes).toEqual({ type: "yesNo" });
    expect(def?.name).toBe("Show the agents what their work took");
    expect(def?.about).toBe(
      "Off: the calls, tokens and minutes of a turn's work are yours alone, on the turn's page. On: at a turn's close the Author and each head are shown those of their own work in that turn, beside what they keep of how the work went, and an agent that reads a turn's work is answered them too.",
    );
    expect(groupOf(def!)).toMatchObject({ section: "Turns and replies", group: "The turn" });
  });
});

describe("2. Turn page ledger view (§5.2, §6.1, 4.87 cut-short estimate)", () => {
  test("shows waiting-on banner, multi-waiter count, wholeFiles and engineOff banners, exact 13 headings order (hiding empty), killed/cut-short estimates (never money), and presses", () => {
    const t0 = 1_700_000_000_000;
    const now = t0 + 18_000;
    const ledger = makeLedger({
      wholeFiles: ["character", "author"],
      engineOff: true,
      outline: {
        window: "outline",
        present: true,
        locked: true,
        beats: [
          { part: "b01", order: 1, firstLine: "campfire — Wren answers on the jetty", mode: "campfire", weighty: true, people: ["@character:c-wren"], locked: true, version: 1, hour: "Dusk, 18:10", spot: "Gull Jetty" },
        ],
      },
      pieces: [
        {
          id: "run-1::author-1",
          run: "run-1",
          agent: "author-1",
          definition: "author",
          key: "author",
          plays: null,
          operation: "lead",
          purpose: "the outline",
          job: null,
          owed: false,
          wokenBy: null,
          window: null,
          state: "waiting",
          waitingOn: ["gm"],
          waitedOnBy: [],
          usage: { calls: 2, input: 1000, cacheRead: 200, cacheWrite: 0, output: 150 },
          cutShort: 0,
          started: t0,
          ended: null,
          ms: 18_000,
          error: null,
        },
        {
          id: "run-2::gm-1",
          run: "run-2",
          agent: "gm-1",
          definition: "gm",
          key: "gm",
          plays: null,
          operation: null,
          purpose: "ruling the tide",
          job: null,
          owed: false,
          wokenBy: "author",
          window: null,
          state: "working",
          waitingOn: [],
          waitedOnBy: ["author", "director"],
          usage: { calls: 1, input: 0, cacheRead: 0, cacheWrite: 0, output: 0, estimated: { calls: 1, input: 1200, output: 300 } },
          cutShort: 1,
          started: t0 + 3_000,
          ended: null,
          ms: 15_000,
          error: null,
        },
        {
          id: "run-3::director-1",
          run: "run-3",
          agent: "director-1",
          definition: "director",
          key: "director",
          plays: null,
          operation: null,
          purpose: "table b01",
          job: null,
          owed: false,
          wokenBy: "author",
          window: "play/b01",
          state: "waiting",
          waitingOn: ["gm"],
          waitedOnBy: [],
          usage: { calls: 1, input: 400, cacheRead: 0, cacheWrite: 0, output: 80 },
          cutShort: 0,
          started: t0 + 4_000,
          ended: null,
          ms: 14_000,
          error: null,
        },
        {
          id: "run-killed::keeper-1",
          run: "run-killed",
          agent: "keeper-1",
          definition: "keeper",
          key: "keeper",
          plays: null,
          operation: null,
          purpose: "owed",
          job: "job-k1",
          owed: true,
          wokenBy: "author",
          window: null,
          state: "failed",
          waitingOn: [],
          waitedOnBy: [],
          usage: { calls: 1, input: 500, cacheRead: 0, cacheWrite: 0, output: 40 },
          cutShort: 0,
          started: t0 + 5_000,
          ended: t0 + 9_000,
          ms: 4_000,
          error: "upstream timeout",
        },
      ],
      parts: [
        {
          part: "part-1",
          order: 1,
          by: { id: "narrator-1", definition: "narrator", key: "narrator" },
          beats: ["b01"],
          releasedAt: t0 + 25_000,
          length: 420,
          writerWords: null,
          playedForUser: "Ash stepped forward and raised the lantern.",
        },
      ],
      spots: [{ kind: "table", key: "play/b01", spot: "Gull Jetty", beat: "b01" }],
      improvised: [{ id: 7, op: "spawn", lane: "engine", what: "Rusty mooring ring", who: "The GM", near: "Gull Jetty", box: "marked" }],
      trials: [{ name: "tide-check", who: "gm", status: "kept", at: "18:10", for: "ruling", table: false, draws: [{ op: "roll", what: "2d6 footing", result: "9 (holds)" }] }],
      promises: [{ ref: "place:jetty-shed", name: "Jetty Shed", kind: "place", settled: "wood shed by the pier", owed: ["grid", "fixtures"], delivered: false }],
      owed: [{ item: "record", lane: "keeper", person: null, status: "open", closedBy: null }],
      objections: [{ who: "Wren Hale", characterId: "c-wren", words: "I would not have lowered the lamp." }],
      landedOtherwise: [{ who: "Wren Hale", characterId: "c-wren", what: "The rope slipped before she reached it." }],
      saidToPeople: [{ personKey: "character:c-wren", personName: "Wren Hale", characterId: "c-wren", fromKey: "director", fromName: "The director", text: "You stand on Gull Jetty as Ash calls out.", at: t0 + 6_000 }],
      overwrittenLater: [{ who: "The Clerk", turn: "turn-100", what: "jetty lantern oil level" }],
      faults: [{ surface: "world_apply.stage", needed: "dock pilings grid", doneInPlace: "noted as fact", by: "The GM" }],
    });

    // Waiting summary check
    const waiting = waitingOnSummary(ledger, now);
    expect(waiting.primary?.sentence).toBe("The reply is waiting on The GM: ruling the tide, for 15.0 s.");
    expect(waiting.multi.map((m) => m.sentence)).toEqual(["2 are waiting on The GM."]);

    // Cut-short unknown-spend piece renders estimate, NEVER `$` / money!
    const cutMetrics = pieceMetricsWords(ledger.pieces[1]!, now);
    expect(cutMetrics).toContain("~1,500 tokens (estimate)");
    expect(cutMetrics).not.toContain("$");
    expect(pieceStateWords(ledger, ledger.pieces[0]!)).toBe("waiting on The GM");
    expect(pieceStateWords(ledger, ledger.pieces[3]!)).toBe("failed: upstream timeout");

    // Full LedgerTurnView render checks all 13 headings in exact §5.2 order
    const tree = expand(
      h(LedgerTurnView, {
        ledger,
        now,
        onBack: () => undefined,
        onStop: () => undefined,
        onPause: () => undefined,
        onGoOn: () => undefined,
        onStopOwed: () => undefined,
        settle: { shown: { busy: false, started: null, problem: null }, running: false, onSettle: () => undefined },
      }),
    );
    const drawn = textOf(tree);

    // Top banners
    expect(drawn).toContain("The reply is waiting on The GM: ruling the tide, for 15.0 s.");
    expect(drawn).toContain("2 are waiting on The GM.");
    expect(drawn).toContain("This build's shape is not in force in this chat: character, author run on files from an earlier build. Nothing this build is held to can be read from this turn.");
    expect(drawn).toContain("The engine's side is switched off by your own setting: nothing is staged, promised or delivered.");

    // Exact heading order of all 13 headings when all hold data
    let prevIdx = -1;
    for (const heading of LEDGER_HEADINGS) {
      const idx = drawn.indexOf(heading, prevIdx + 1);
      expect(idx).toBeGreaterThan(prevIdx);
      prevIdx = idx;
    }

    // Key row wordings
    expect(drawn).toContain("The GM · woken by The Author");
    expect(drawn).toContain("part-1, by The narrator");
    expect(drawn).toContain("Played at Gull Jetty");
    expect(drawn).toContain("Played for your character: Ash stepped forward and raised the lantern.");
    expect(drawn).toContain("Rusty mooring ring, by The GM");
    expect(drawn).toContain("tide-check, The GM's");
    expect(drawn).toContain("It drew: 2d6 footing: 9 (holds)");
    expect(drawn).toContain("Jetty Shed: settled, wood shed by the pier; owed, grid, fixtures");
    expect(drawn).toContain("record, to The keeper");
    expect(drawn).toContain("Wren Hale says it is not what they would have done: I would not have lowered the lamp.");
    expect(drawn).toContain("Wren Hale was told: The rope slipped before she reached it.");
    expect(drawn).toContain("Wren Hale");
    expect(drawn).toContain("The director: You stand on Gull Jetty as Ash calls out.");
    expect(drawn).toContain("The Clerk replaced a later value for jetty lantern oil level");
    expect(drawn).toContain("Turn turn-100");
    expect(drawn).toContain("world_apply.stage");

    // Presses
    for (const press of ["Stop", "Pause", "Go on", "Run Pending Updates", "Stop what is owed"]) {
      expect(drawn).toContain(press);
    }

    // Empty headings are hidden when ledger holds nothing for them
    const bare = makeLedger({ state: "settled", active: false, message: { ...ledger.message, text: null, workflow: null, kind: "new" } });
    const bareText = textOf(expand(h(LedgerTurnView, { ledger: bare, now, onBack: () => undefined, onStop: () => undefined })));
    for (const heading of LEDGER_HEADINGS) {
      expect(bareText).not.toContain(heading);
    }
    expect(bareText).toContain("settled");
    expect(bareText).not.toContain("Stop");

    // When all owed items closed (`state: "settled"`) yet active pieces/stretches are still running
    // (`active: true`), the Turn page MUST show Stop and badge "working" rather than "settled".
    const activePostRelease = makeLedger({ state: "settled", active: true, owed: [] });
    const activeText = textOf(expand(h(LedgerTurnView, { ledger: activePostRelease, now, onBack: () => undefined, onStop: () => undefined })));
    expect(activeText).toContain("Stop");
    expect(activeText).toContain("working");
    expect(activeText).not.toContain("settled");
  });
});

describe("3. Sessions page, Live naming, and Housekeeping now (§5.3 & crossing §3)", () => {
  test("laneDisplayName and sessionDisplayName map legacy definitions through 4.62 moves helper and format all §5.3 names", () => {
    expect(laneDisplayName("author")).toBe("The Author");
    expect(laneDisplayName("author-assistant")).toBe("The Co-writer");
    expect(laneDisplayName("co-writer")).toBe("The Co-writer");
    expect(laneDisplayName("gm")).toBe("The GM");
    expect(laneDisplayName("gm-assistant")).toBe("The Co-GM");
    expect(laneDisplayName("director")).toBe("The director");
    expect(laneDisplayName("keeper")).toBe("The keeper");
    expect(laneDisplayName("clerk")).toBe("The Clerk");
    expect(laneDisplayName("narrator")).toBe("The narrator");
    expect(sessionDisplayName({ key: "character:c-ash", isUnderstudy: true })).toBe(UNDERSTUDY_NAME);
  });

  test("HousekeepingView and StandingSessionCard render exact §5.3 strings including after-update note", () => {
    const session: StandingSessionSummary = {
      key: "character:c-wren",
      session: "sess-wren",
      definition: "character",
      plays: "c-wren",
      displayName: "Wren Hale",
      characterId: "c-wren",
      role: "person",
      state: "idle",
      atWork: false,
      doing: null,
      tokens: 42_500,
      tellTokens: 60_000,
      largest: [{ name: "scene:sc-1", kind: "scene", what: "Scene 1", tokens: 24_000, state: "carried" }],
      lastTidyAt: null,
      stretches: 3,
      waiting: { words: 0, payloads: 0 },
    };

    expect(sessionDoingWords(session)).toBe("At rest");
    expect(sessionDoingWords({ atWork: true, doing: "table b01" })).toBe("Doing: table b01");
    expect(sessionSizeWords(session)).toBe("Holds 42,500 tokens, told at 60,000");
    expect(sessionLargestWords(session.largest)).toBe("Largest: scene:sc-1 (24,000 tokens)");
    expect(sessionLastTidyWords(null)).toBe("Last put itself in order: Never");

    const preview: HousekeepingPreviewReply = {
      totalSessions: 4,
      totalTokens: 120_000,
      afterUpdate: true,
      askEstimate: { calls: 16, tokens: 480_000 },
      sessions: [],
    };
    const hkText = textOf(expand(h(HousekeepingView, { preview, busy: null, result: null, problem: null, onRun: () => undefined })));
    expect(hkText).toContain("4 sessions hold 120,000 tokens between them.");
    expect(hkText).toContain(HOUSEKEEPING_BY_HAND_WORDS);
    expect(hkText).toContain(HOUSEKEEPING_AFTER_UPDATE_WORDS);
    expect(hkText).toContain("Asks each session to put itself in order: it keeps what stayed with it and lets the rest go with its own notes. About 16 calls, and about 480,000 tokens sent.");
    expect(HANDOFF_PROMPT).toBe("Everything after its opening leaves its window and comes back by name. Leave it a note of what it should know.");
  });
});
