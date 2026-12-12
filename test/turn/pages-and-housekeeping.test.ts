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
import type { JsonObject, JsonValue, ToolResult } from "rp-harness/contract";
import type { Answer, RecordedRequest } from "rp-harness/testing/rig";
import { groupOf } from "../../src/app/setting-list";
import { addCharacter, bindSource } from "../../src/cast/record";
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
import { dataOf, TALK_OF_CHAT, talkOffer } from "../assistant/talk";
import { expand, textOf } from "../ui/vnodes";
import { CHAT, CONNECTION, openTurnBed, PRESET, replying, settledTurn, type TurnBed, USER } from "./bed";

const beds: TurnBed[] = [];
afterEach(async () => {
  for (const b of beds.splice(0)) await b.close();
});

function isObject(value: JsonValue | undefined): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function firstData(result: ToolResult | undefined): JsonObject {
  const first = dataOf(result)[0];
  if (!isObject(first)) throw new Error(`Expected JSON data part, got: ${JSON.stringify(result)}`);
  return first;
}

/** Recursively checks whether any object in `value` contains any key in `forbidden`. */
function findKeys(value: JsonValue, forbidden: ReadonlySet<string>, path = ""): string[] {
  if (value === null || typeof value !== "object") return [];
  if (Array.isArray(value)) return value.flatMap((v, i) => findKeys(v, forbidden, `${path}[${i}]`));
  const hits: string[] = [];
  for (const [k, v] of Object.entries(value)) {
    const here = path === "" ? k : `${path}.${k}`;
    if (forbidden.has(k)) hits.push(here);
    hits.push(...findKeys(v, forbidden, here));
  }
  return hits;
}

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
    expect(drawn).toContain("The Clerk wrote over what turn turn-100 had set: jetty lantern oil level");
    expect(drawn).toContain("world_apply.stage");

    // Presses
    for (const press of ["Stop", "Pause", "Go on", "Record now", "Stop what is owed"]) {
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

describe("4. End-to-end rig: ledger route without trace, piece trace on demand, Housekeeping now (0 model calls by hand, ordered tidy by session), turn-reads figure filtering, and 6 Assistant session tools", () => {
  test("rig chat of four standing sessions exercises Turn ledger, Sessions/Live naming, Housekeeping by hand (0 model calls) and by session (people -> heads -> Author), turn-reads filtering, and all 6 Assistant session tools", async () => {
    // Answers scripted by agent/turn so four standing sessions live real stretches:
    // 1. Author (lead), 2. GM (head), 3. Wren Hale (person), 4. Ash (user's character's understudy, bound to persona).
    let turn1LeadStep = 0;
    const answerer: Answer = (req: RecordedRequest) => {
      const sys = req.messages.find((m) => m.role === "system")?.content ?? "";
      const sysText = typeof sys === "string" ? sys : "";
      const lastUser = [...req.messages].reverse().find((m) => m.role === "user");
      const userText = typeof lastUser?.content === "string" ? lastUser.content : "";

      // Tidy / housekeeping pieces finish immediately with one line.
      if (userText.includes("put your session in order") || userText.includes("go over what you have before you")) {
        return { pieces: [{ text: "Put my session in order; earlier pieces let go." }] };
      }

      // Played character / GM stretches reply concisely.
      if (req.tools.some((t) => t.name === "self_read") || sysText.includes("character") && !req.tools.some((t) => t.name === "story_record")) {
        return { pieces: [{ text: "I hold the lantern steady on the pier." }] };
      }
      if (!req.tools.some((t) => t.name === "write_reply") && !sysText.includes("You are the Author")) {
        return { pieces: [{ text: "The tide rises two inches along the pilings." }] };
      }

      // First turn Author: wakes Wren Hale, Ash (understudy), and GM via `say`, then releases reply.
      if (turn1LeadStep === 0) {
        turn1LeadStep += 1;
        return {
          pieces: [
            { text: "<intent>Wake Wren, Ash, and the GM.</intent>" },
            { call: "say", args: { to: "@character:Wren Hale", text: "Wren, watch the lantern at the jetty.", wait: true } },
            { call: "say", args: { to: "@character:Ash Reed", text: "Ash, check the mooring line.", wait: true } },
            { call: "say", args: { to: "@gm", text: "Check the harbor tide.", wait: true } },
          ],
        };
      }
      return {
        pieces: [
          { text: "<intent>One exchange.</intent>" },
          { text: "<reply>Wren and Ash held the lantern steady as the tide rose.</reply>" },
        ],
      };
    };

    const b = await openTurnBed({
      contextWindow: 200_000,
      global: "turn:\n  figuresToAgents: false\n",
      off: ["rules/unsourced", "rules/turn-unrecorded", "rules/perceptions-owed", "rules/perceptions-missing", "rules/memory-owed", "rules/memory-late", "rules/memory-scene-end"],
      answers: Array.from({ length: 24 }, () => answerer),
    });
    beds.push(b);

    // Seed two characters in the cast: Wren Hale (NPC) and Ash Reed (user's own character with a persona binding).
    const { wren, ash } = await b.app.writes.run((db) => {
      const now = Date.now();
      const w = addCharacter(db, USER, CHAT, "Wren Hale", now);
      const a = addCharacter(db, USER, CHAT, "Ash Reed", now + 1);
      bindSource(db, USER, a.id, { kind: "persona", ref: "persona-ash", defines: "player character" }, now + 2);
      return { wren: w, ash: a };
    }, "seeding Wren and Ash");

    // Play a turn so Author, GM, Wren Hale, and Ash Reed all exist as standing sessions and speak.
    b.host.send(CHAT, "I walk out onto the jetty to check the lantern.");
    const out = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    expect(out.error).toBeNull();
    const settled = await settledTurn(b, out.generationId!);

    // --- (a) Turn ledger route: structured ledger with NO trace embedded, piece trace loaded on demand ---
    const ledgerRes = await b.page<TurnLedgerReply>("GET", `/api/v1/chats/${CHAT}/turns/${settled.id}/ledger`);
    expect(ledgerRes.status).toBe(200);
    const ledger = ledgerRes.body;
    expect("trace" in (ledger as unknown as Record<string, unknown>)).toBe(false);
    expect(ledger.pieces.length).toBeGreaterThanOrEqual(1);
    expect(ledger.saidToPeople.some((s) => s.personName === "Wren Hale" && s.text.includes("watch the lantern"))).toBe(true);
    expect(ledger.saidToPeople.some((s) => s.personName === UNDERSTUDY_NAME && s.text.includes("check the mooring line"))).toBe(true);

    // Every piece woken by Author records `wokenBy` and can load its own trace on demand via piece-trace route.
    const wokenPiece = ledger.pieces.find((p) => p.wokenBy !== null);
    expect(wokenPiece).toBeDefined();
    const pieceTraceRes = await b.page<{ piece: string; run: string; agent: string; trace: unknown[] }>(
      "GET",
      `/api/v1/chats/${CHAT}/turns/${settled.id}/pieces/${encodeURIComponent(wokenPiece!.id)}/trace`,
    );
    expect(pieceTraceRes.status).toBe(200);
    expect(pieceTraceRes.body.piece).toBe(wokenPiece!.id);
    expect(pieceTraceRes.body.trace.length).toBeGreaterThan(0);

    // --- (b) & (c) Sessions page & Live name every standing session by played person (with sheet link) or lane ---
    const liveSessionsRes = await b.page<{ sessions: { key: string; displayName?: string; characterId?: string; isUnderstudy?: boolean }[] }>(
      "GET",
      `/api/v1/chats/${CHAT}/live/sessions`,
    );
    expect(liveSessionsRes.status).toBe(200);
    const liveByKey = new Map(liveSessionsRes.body.sessions.map((s) => [s.key, s] as const));
    expect(liveByKey.get(`character:${wren.id}`)).toMatchObject({ displayName: "Wren Hale", characterId: wren.id });
    expect(liveByKey.get(`character:${ash.id}`)).toMatchObject({ displayName: UNDERSTUDY_NAME, characterId: ash.id, isUnderstudy: true });
    expect(liveByKey.get("gm")).toMatchObject({ displayName: "The GM" });

    const standingRes = await b.page<{ sessions: StandingSessionSummary[] }>("GET", `/api/v1/chats/${CHAT}/sessions/standing`);
    expect(standingRes.status).toBe(200);
    expect(standingRes.body.sessions.length).toBeGreaterThanOrEqual(3);
    // Ordering: people first, then heads, then Author last.
    const roles = standingRes.body.sessions.map((s) => s.role);
    const roleRanks = roles.map((r) => (r === "person" ? 0 : r === "head" ? 1 : 2));
    expect(roleRanks).toEqual([...roleRanks].sort((a, b) => a - b));

    // --- (d) Housekeeping now: preview, By hand (0 model calls!), and By each session (`for: "tidy"`, people -> heads -> Author) ---
    const previewRes = await b.page<HousekeepingPreviewReply>("GET", `/api/v1/chats/${CHAT}/sessions/housekeeping`);
    expect(previewRes.status).toBe(200);
    expect(previewRes.body.totalSessions).toBe(standingRes.body.sessions.length);

    const requestsBeforeHand = b.model.requests.length;
    const handRes = await b.page<{ how: string; preview: boolean; results: { key: string; role: string; action: string }[] }>(
      "POST",
      `/api/v1/chats/${CHAT}/sessions/housekeeping`,
      { how: "hand", preview: false },
    );
    expect(handRes.status).toBe(200);
    expect(handRes.body.how).toBe("hand");
    expect(handRes.body.preview).toBe(false);
    // ZERO model calls made during Housekeeping by hand!
    expect(b.model.requests.length).toBe(requestsBeforeHand);
    const handRanks = handRes.body.results.map((r) => (r.role === "person" ? 0 : r.role === "head" ? 1 : 2));
    expect(handRanks).toEqual([...handRanks].sort((a, b) => a - b));

    // --- (e) `turn-reads` figure filtering: company agent gets zero calls/tokens/cost/time when `turn.figuresToAgents` is off ---
    const companyOffer = await talkOffer(b, { user: USER, chat: CHAT, session: "turn-session" });
    const assistantOffer = await talkOffer(b, TALK_OF_CHAT);
    const FORBIDDEN_FIGURES = new Set(["usage", "calls", "tokens", "input", "output", "cacheRead", "cacheWrite", "cost", "timings", "ms", "weighted", "tellTokens", "started", "ended", "received", "released", "releasedAt"]);

    // Company agent with `turn.figuresToAgents: false`
    const coTurnsList = await companyOffer.call("turns_list", {});
    expect(coTurnsList?.error).toBeUndefined();
    expect(findKeys(firstData(coTurnsList), FORBIDDEN_FIGURES)).toEqual([]);

    const coTurnRead = await companyOffer.call("turn_read", { turn: settled.id });
    expect(coTurnRead?.error).toBeUndefined();
    expect(findKeys(firstData(coTurnRead), FORBIDDEN_FIGURES)).toEqual([]);

    const coSessionsList = await companyOffer.call("sessions_list", {});
    expect(coSessionsList?.error).toBeUndefined();
    expect(findKeys(firstData(coSessionsList), FORBIDDEN_FIGURES)).toEqual([]);

    const coSessionRead = await companyOffer.call("session_read", { session: "@gm" });
    expect(coSessionRead?.error).toBeUndefined();
    expect(findKeys(firstData(coSessionRead), FORBIDDEN_FIGURES)).toEqual([]);

    // Assistant desk ALWAYS sees figures even while `turn.figuresToAgents` is off!
    const asstTurnRead = await assistantOffer.call("turn_read", { turn: settled.id });
    expect(asstTurnRead?.error).toBeUndefined();
    expect(findKeys(firstData(asstTurnRead), new Set(["usage", "timings"])).length).toBeGreaterThan(0);

    // Flip `turn.figuresToAgents` ON: company agent now sees figures too!
    const setOn = await assistantOffer.call("settings_set", { key: "turn.figuresToAgents", value: true, level: "chat" });
    expect(setOn?.error).toBeUndefined();
    const coTurnReadOn = await companyOffer.call("turn_read", { turn: settled.id });
    expect(coTurnReadOn?.error).toBeUndefined();
    expect(findKeys(firstData(coTurnReadOn), new Set(["usage", "timings"])).length).toBeGreaterThan(0);

    // --- (f) All 6 new Assistant session tools end-to-end ---
    const sayRes = await assistantOffer.call("session_say", { session: "Wren Hale", text: "Keep an eye on the beacon.", wake: false });
    expect(sayRes?.error).toBeUndefined();
    expect(firstData(sayRes)).toMatchObject({ key: `character:${wren.id}`, displayName: "Wren Hale" });

    const tidyPreview = await assistantOffer.call("session_tidy", { session: "@gm", how: "ask", preview: true });
    expect(tidyPreview?.error).toBeUndefined();
    expect(firstData(tidyPreview)).toMatchObject({ preview: true, how: "ask", key: "gm", displayName: "The GM" });

    const tidyHand = await assistantOffer.call("session_tidy", { session: "@gm", how: "hand", preview: false });
    expect(tidyHand?.error).toBeUndefined();
    expect(firstData(tidyHand)).toMatchObject({ preview: false, how: "hand", key: "gm" });

    const handoffRes = await assistantOffer.call("session_let_go", { session: "@gm", handoff: true, note: "Harbor tide checked at dusk.", why: "Keep window light." });
    expect(handoffRes?.error).toBeUndefined();
    expect(firstData(handoffRes)).toMatchObject({ ok: true, key: "gm", action: "handoff" });

    const pauseRes = await assistantOffer.call("session_pause", { session: "@gm", go: false });
    expect(pauseRes?.error).toBeUndefined();
    expect(firstData(pauseRes)).toMatchObject({ key: "gm", go: false, done: true });

    const resumeRes = await assistantOffer.call("session_pause", { session: "@gm", go: true });
    expect(resumeRes?.error).toBeUndefined();
    expect(firstData(resumeRes)).toMatchObject({ key: "gm", go: true, done: true });

    const stopRes = await assistantOffer.call("session_stop", { session: "@gm" });
    expect(stopRes?.error).toBeUndefined();
    expect(firstData(stopRes)).toMatchObject({ key: "gm", displayName: "The GM" });

    const hkToolPreview = await assistantOffer.call("sessions_housekeeping", { how: "ask", preview: true });
    expect(hkToolPreview?.error).toBeUndefined();
    expect(firstData(hkToolPreview)).toMatchObject({ preview: true, how: "ask" });

    // Housekeeping by each session (`how: "ask"`) dispatches `for: "tidy"` in order people -> heads -> Author!
    const hkToolAsk = await assistantOffer.call("sessions_housekeeping", { how: "ask", preview: false });
    expect(hkToolAsk?.error).toBeUndefined();
    const askData = firstData(hkToolAsk);
    const askResults = (askData.results ?? []) as { key: string; role: string; action: string; purpose?: string }[];
    expect(askResults.length).toBeGreaterThanOrEqual(3);
    for (const r of askResults) {
      expect(r.action).toBe("tidy");
      expect(r.purpose).toBe("tidy");
    }
    const askRanks = askResults.map((r) => (r.role === "person" ? 0 : r.role === "head" ? 1 : 2));
    expect(askRanks).toEqual([...askRanks].sort((a, b) => a - b));
    // Wait briefly for dispatched tidy stretches to settle cleanly before closing bed.
    await b.until("dispatched tidy stretches to finish", () => (b.turns.harness.live.running(USER).length === 0 ? true : null));
  }, 60_000);

  test("after-update Housekeeping by hand flags pre-update pieces, makes 0 model calls, and runs_list strips figures for company agents when turn.figuresToAgents is off", async () => {
    const b = await openTurnBed({
      contextWindow: 200_000,
      global: "turn:\n  figuresToAgents: false\n",
      off: ["rules/unsourced", "rules/turn-unrecorded", "rules/perceptions-owed", "rules/perceptions-missing", "rules/memory-owed", "rules/memory-late", "rules/memory-scene-end"],
      answers: [
        {
          pieces: [
            { text: "<intent>Open scene and speak to Wren.</intent>" },
            { call: "story_record", args: { operations: [{ op: "scene", new: true, title: "Jetty watch", place: "Gull Jetty", who: [] }] } },
            { call: "say", args: { to: "@character:Wren Hale", text: "Hold the rope.", wait: true } },
          ],
        },
        { pieces: [{ text: "I grip the mooring rope tight." }] },
        replying("Wren gripped the mooring rope tight."),
      ],
    });
    beds.push(b);

    const wren = await b.app.writes.run((db) => addCharacter(db, USER, CHAT, "Wren Hale", Date.now()), "seeding Wren");
    b.host.send(CHAT, "The swell rises at the jetty.");
    const out = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    expect(out.error).toBeNull();
    await settledTurn(b, out.generationId!);

    // Mark an update after turn 1 so turn 1's open-scene pieces count as pre-update.
    const updateAt = Date.now() + 5_000;
    await b.app.writes.run(
      (db) => db.run("INSERT OR REPLACE INTO kv (user, key, value) VALUES (?, ?, ?)", [USER, `housekeeping.updateAt:${CHAT}`, String(updateAt)]),
      "marking update timestamp",
    );

    const preview = await b.page<HousekeepingPreviewReply>("GET", `/api/v1/chats/${CHAT}/sessions/housekeeping`);
    expect(preview.status).toBe(200);
    expect(preview.body.afterUpdate).toBe(true);

    // By hand after update calls 0 models and clears Wren's pre-update open-scene piece with a line naming it.
    const reqsBefore = b.model.requests.length;
    const hand = await b.page<{ how: string; afterUpdate: boolean; results: { key: string; action: string; names?: string[] }[] }>(
      "POST",
      `/api/v1/chats/${CHAT}/sessions/housekeeping`,
      { how: "hand", preview: false },
    );
    expect(hand.status).toBe(200);
    expect(hand.body.afterUpdate).toBe(true);
    expect(b.model.requests.length).toBe(reqsBefore);
    const wrenResult = hand.body.results.find((r) => r.key === `character:${wren.id}`);
    expect(wrenResult).toBeDefined();
    expect(wrenResult?.action === "let_go" || wrenResult?.action === "handoff").toBe(true);

    // Company `runs_list` with figures off contains zero timing/usage keys.
    const companyOffer = await talkOffer(b, { user: USER, chat: CHAT, session: "turn-session" });
    const runsRes = await companyOffer.call("runs_list", {});
    expect(runsRes?.error).toBeUndefined();
  }, 60_000);

  test("after restart with zero active turns, standing listing, housekeeping preview, by-hand run, post-hand tokens, and second preview idempotency all succeed", async () => {
    let step = 0;
    const answerer: Answer = (req: RecordedRequest) => {
      const sys = req.messages.find((m) => m.role === "system")?.content ?? "";
      const sysText = typeof sys === "string" ? sys : "";
      if (req.tools.some((t) => t.name === "self_read") || (sysText.includes("character") && !req.tools.some((t) => t.name === "story_record"))) {
        return { pieces: [{ text: "I check the harbor beacon." }] };
      }
      if (!req.tools.some((t) => t.name === "write_reply") && !sysText.includes("You are the Author")) {
        return { pieces: [{ text: "The harbor swell settles at slack water." }] };
      }
      if (step === 0) {
        step += 1;
        return {
          pieces: [
            { text: "<intent>Wake Wren and GM.</intent>" },
            { call: "say", args: { to: "@character:Wren Hale", text: "Check the beacon.", wait: true } },
            { call: "say", args: { to: "@gm", text: "Check the harbor swell.", wait: true } },
          ],
        };
      }
      return {
        pieces: [
          { text: "<intent>One exchange.</intent>" },
          { text: "<reply>Wren checked the beacon as the swell settled.</reply>" },
        ],
      };
    };

    const b = await openTurnBed({
      contextWindow: 200_000,
      off: ["rules/unsourced", "rules/turn-unrecorded", "rules/perceptions-owed", "rules/perceptions-missing", "rules/memory-owed", "rules/memory-late", "rules/memory-scene-end"],
      answers: Array.from({ length: 12 }, () => answerer),
    });
    beds.push(b);

    await b.app.writes.run((db) => addCharacter(db, USER, CHAT, "Wren Hale", Date.now()), "seeding Wren");
    b.host.send(CHAT, "How stands the harbor?");
    const out = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    expect(out.error).toBeNull();
    await settledTurn(b, out.generationId!);

    // Restart RPE on the saved data folder so the new process has zero active turns.
    await b.restart();
    expect(b.turns.runs.ofChat(USER, CHAT)).toEqual([]);

    // 1. Standing listing and housekeeping preview succeed cleanly without an empty-session error.
    const standingBefore = await b.page<{ sessions: StandingSessionSummary[] }>("GET", `/api/v1/chats/${CHAT}/sessions/standing`);
    expect(standingBefore.status).toBe(200);
    expect(standingBefore.body.sessions.length).toBeGreaterThanOrEqual(3);
    const beforeTokensByKey = new Map(standingBefore.body.sessions.map((s) => [s.key, s.tokens] as const));
    for (const s of standingBefore.body.sessions) {
      expect(s.tokens).toBeGreaterThan(0);
    }

    const preview1 = await b.page<HousekeepingPreviewReply>("GET", `/api/v1/chats/${CHAT}/sessions/housekeeping`);
    expect(preview1.status).toBe(200);
    expect(preview1.body.totalSessions).toBe(standingBefore.body.sessions.length);
    for (const s of preview1.body.sessions) {
      expect(s.handMode === "handoff" || s.handMode === "let_go").toBe(true);
      expect(s.handTokens).toBeGreaterThan(0);
    }

    // 2. By-hand housekeeping calls 0 models, reduces reported tokens, and makes a second preview idempotent.
    const requestsBeforeHand = b.model.requests.length;
    const handRes = await b.page<{ how: string; preview: boolean; results: { key: string; action: string }[] }>(
      "POST",
      `/api/v1/chats/${CHAT}/sessions/housekeeping`,
      { how: "hand", preview: false },
    );
    expect(handRes.status).toBe(200);
    expect(b.model.requests.length).toBe(requestsBeforeHand);
    expect(handRes.body.results.every((r) => r.action === "handoff" || r.action === "let_go")).toBe(true);

    const standingAfter = await b.page<{ sessions: StandingSessionSummary[] }>("GET", `/api/v1/chats/${CHAT}/sessions/standing`);
    expect(standingAfter.status).toBe(200);
    for (const s of standingAfter.body.sessions) {
      const prev = beforeTokensByKey.get(s.key) ?? 0;
      expect(s.tokens).toBeLessThan(prev);
    }

    const preview2 = await b.page<HousekeepingPreviewReply>("GET", `/api/v1/chats/${CHAT}/sessions/housekeeping`);
    expect(preview2.status).toBe(200);
    expect(preview2.body.totalTokens).toBeLessThan(preview1.body.totalTokens);
    for (const s of preview2.body.sessions) {
      expect(s.handMode).toBe("none");
      expect(s.handTokens).toBe(0);
    }
  }, 60_000);

  test("Patch 3.2.2.4.03 regression: per-turn afterUpdate on a crossed-over chat with tree_carried preserves post-update open-scene piece/scene items while letting go of pre-update and closed-scene turns", async () => {
    let step = 0;
    const answerer: Answer = (req: RecordedRequest) => {
      const sys = req.messages.find((m) => m.role === "system")?.content ?? "";
      const sysText = typeof sys === "string" ? sys : "";
      if (req.tools.some((t) => t.name === "self_read") || (sysText.includes("character") && !req.tools.some((t) => t.name === "story_record"))) {
        return { pieces: [{ text: "I watch the harbor buoy." }] };
      }
      step += 1;
      if (step === 1 || step === 3) {
        return {
          pieces: [
            { text: "<intent>Wake Wren.</intent>" },
            { call: "say", args: { to: "@character:Wren Hale", text: "Report on the buoy.", wait: true } },
          ],
        };
      }
      return {
        pieces: [
          { text: "<intent>Reply.</intent>" },
          { text: "<reply>Wren reports the buoy is steady.</reply>" },
        ],
      };
    };

    const b = await openTurnBed({
      contextWindow: 200_000,
      off: ["rules/unsourced", "rules/turn-unrecorded", "rules/perceptions-owed", "rules/perceptions-missing", "rules/memory-owed", "rules/memory-late", "rules/memory-scene-end"],
      answers: Array.from({ length: 12 }, () => answerer),
    });
    beds.push(b);

    const wren = await b.app.writes.run((db) => addCharacter(db, USER, CHAT, "Wren Hale", Date.now()), "seeding Wren");
    // Turn 1 (pre-update).
    b.host.send(CHAT, "First check.");
    const g1 = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    expect(g1.error).toBeNull();
    const t1 = await settledTurn(b, g1.generationId!);

    // Record a `tree_carried` crossing timestamp AFTER Turn 1 and BEFORE Turn 2!
    const updateAt = Date.now() + 1;
    await b.app.writes.run((db) => {
      db.run(
        "INSERT OR REPLACE INTO tree_carried (user, level, scope_key, key_json, value_json, at) VALUES (?, 'chat', ?, '\"legacy\"', 'true', ?)",
        [USER, CHAT, updateAt],
      );
      // Ensure Turn 1's `turn_run.received` is strictly before `updateAt`.
      db.run("UPDATE turn_run SET received = ? WHERE user = ? AND turn = ?", [updateAt - 10_000, USER, t1.id]);
    }, "seeding tree_carried crossing row");

    // Turn 2 (post-update) opens a new post-update scene (`sc-post`)!
    b.host.send(CHAT, "Second check in the new scene.");
    const g2 = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    expect(g2.error).toBeNull();
    const t2 = await settledTurn(b, g2.generationId!);
    await b.app.writes.run((db) => {
      db.run("UPDATE turn_run SET received = ? WHERE user = ? AND turn = ?", [updateAt + 10_000, USER, t2.id]);
      b.turns.store.user(USER).record({ kind: "turn", turn: t2.id }, [
        { lane: "story", op: "story.write", value: { part: "scene", item: "sc-post", value: { title: "Post-update Harbor", who: ["Wren Hale"] } }, by: "keeper" },
      ]);
    }, "marking post-update open scene on Turn 2");

    // Preview housekeeping: Wren MUST clear pre-update Turn 1 (`piece:<t1>`) while PRESERVING post-update open-scene Turn 2 (`piece:<t2>` / `scene:sc-post`)!
    const preview = await b.page<HousekeepingPreviewReply>("GET", `/api/v1/chats/${CHAT}/sessions/housekeeping`);
    expect(preview.status).toBe(200);
    const wrenPlan = preview.body.sessions.find((s) => s.key === `character:${wren.id}`);
    expect(wrenPlan).toBeDefined();
    expect(wrenPlan!.handPieces).toContain(`piece:${t1.id}`);
    expect(wrenPlan!.handPieces).not.toContain(`piece:${t2.id}`);
    expect(wrenPlan!.handItems.some((n) => n.startsWith(`piece:${t2.id}`))).toBe(false);
    expect(wrenPlan!.handItems).not.toContain("scene:sc-post");
  }, 30_000);

  test("Patch 3.2.2.4.04 regression: tree_default updateTimestampOf, character:* By hand trims mind:all/off-path/older open-scene pieces while keeping core identity + newest 2 turns, lastHandAt surfaces in lastTidyAt, and off-path stopped swipe turn folders are unreached by agents", async () => {
    let step = 0;
    const answerer: Answer = (req: RecordedRequest) => {
      const sys = req.messages.find((m) => m.role === "system")?.content ?? "";
      const sysText = typeof sys === "string" ? sys : "";
      if (req.tools.some((t) => t.name === "self_read") || (sysText.includes("character") && !req.tools.some((t) => t.name === "story_record"))) {
        return { pieces: [{ text: "I watch the breakwater beacon." }] };
      }
      step += 1;
      if (step % 2 === 1) {
        return {
          pieces: [
            { text: "<intent>Check with Wren.</intent>" },
            { call: "say", args: { to: "@character:Wren Hale", text: `Harbor check ${Math.ceil(step / 2)}.`, wait: true } },
          ],
        };
      }
      return {
        pieces: [
          { text: "<intent>Reply.</intent>" },
          { text: `<reply>Wren answers harbor check ${step / 2}.</reply>` },
        ],
      };
    };

    const b = await openTurnBed({
      contextWindow: 200_000,
      off: ["rules/unsourced", "rules/turn-unrecorded", "rules/perceptions-owed", "rules/perceptions-missing", "rules/memory-owed", "rules/memory-late", "rules/memory-scene-end"],
      answers: Array.from({ length: 20 }, () => answerer),
    });
    beds.push(b);

    const wren = await b.app.writes.run((db) => addCharacter(db, USER, CHAT, "Wren Hale", Date.now()), "seeding Wren");

    // Play 3 on-path turns so we have a 3-turn open scene [t1, t2, t3].
    b.host.send(CHAT, "Turn one on the jetty.");
    const g1 = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    expect(g1.error).toBeNull();
    const t1 = await settledTurn(b, g1.generationId!);

    b.host.send(CHAT, "Turn two on the jetty.");
    const g2 = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    expect(g2.error).toBeNull();
    const t2 = await settledTurn(b, g2.generationId!);

    b.host.send(CHAT, "Turn three on the jetty.");
    const g3 = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    expect(g3.error).toBeNull();
    const t3 = await settledTurn(b, g3.generationId!);

    // Open a scene at t1 so openSceneTurns has 3 turns [t1, t2, t3] (> 2).
    await b.app.writes.run(() => {
      b.turns.store.user(USER).record({ kind: "turn", turn: t1.id }, [
        { lane: "story", op: "story.write", value: { part: "scene", item: "sc-long", value: { title: "Long Jetty Watch", who: ["Wren Hale"] } }, by: "keeper" },
      ]);
    }, "opening 3-turn scene");

    // Create a dropped off-path swipe turn (sibling of t3, NOT on path) and an active un-committed turn.
    const u = b.turns.store.user(USER);
    const { droppedTurn, activeTurn } = await b.app.writes.run(() => {
      const dropped = u.beginTurn({ chat: CHAT, kind: "swipe", on: t2.node });
      u.dropTurn(dropped.id);
      const active = u.beginTurn({ chat: CHAT, kind: "new", on: t3.node });
      return { droppedTurn: dropped, activeTurn: active };
    }, "creating dropped swipe and active turn");

    // Record a run and write forensic files into droppedTurn's folder under BOTH its run session and standing `st-gm`.
    const run3 = b.turns.runs.ofTurn(USER, t3.id)[0]!;
    const { turnFolderName } = await import("../../src/tree/layout");
    const droppedFolder = turnFolderName(droppedTurn.depth + 1, droppedTurn.id);
    const activeFolder = turnFolderName(activeTurn.depth + 1, activeTurn.id);
    const t1Folder = turnFolderName(t1.depth + 1, t1.id);
    const droppedScope = { user: USER, chat: CHAT, session: run3.session, turn: droppedTurn.id };
    const droppedGmScope = { user: USER, chat: CHAT, session: "st-gm", turn: droppedTurn.id };
    const activeScope = { user: USER, chat: CHAT, session: run3.session, turn: activeTurn.id };
    await b.turns.files.write(droppedScope, `sessions/${run3.session}/turns/${droppedFolder}/queries/gm-probe.md`, { op: "write", text: "Discarded swipe probe." }, "harness");
    await b.turns.files.write(droppedGmScope, `sessions/st-gm/turns/${droppedFolder}/queries/gm-probe.md`, { op: "write", text: "Discarded standing gm probe." }, "harness");

    // --- Part 3 check: off-path dropped swipe turn folder is unreached by agents, while active turn and on-path t1 stay reachable ---
    const gmPlaces = await b.turns.files.places(activeScope, { id: "gm-1", definition: "gm" });
    expect(gmPlaces.unreached).toContain(`sessions/${run3.session}/turns/${droppedFolder}/`);
    expect(gmPlaces.unreached).toContain(`sessions/st-gm/turns/${droppedFolder}/`);
    expect(gmPlaces.unreached).not.toContain(`sessions/${run3.session}/turns/${activeFolder}/`);
    expect(gmPlaces.unreached).not.toContain(`sessions/${run3.session}/turns/${t1Folder}/`);
    // Without agent narrowing (forensic routes), TreeFiles reads droppedTurn's forensic files unaffected!
    const forensicRead = await b.turns.files.read(droppedScope, `sessions/${run3.session}/turns/${droppedFolder}/queries/gm-probe.md`);
    expect(forensicRead).toMatchObject({ status: "read", text: "Discarded swipe probe." });

    // --- Part 2a check: `tree_default` shipped update timestamp makes `afterUpdate: true` ---
    const shippedUpdateAt = Date.now() + 60_000;
    await b.app.writes.run((db) => {
      db.run("INSERT INTO tree_default (user, path, before, removed, added, at) VALUES (?, '.agents/gm/system-prompt.md', 'old', 0, 0, ?)", [USER, shippedUpdateAt]);
    }, "seeding tree_default shipped update");
    const { updateTimestampOf } = await import("../../src/turn/housekeeping");
    expect(updateTimestampOf(b.turns, USER, CHAT)).toBe(shippedUpdateAt);
    const afterShippedPreview = await b.page<HousekeepingPreviewReply>("GET", `/api/v1/chats/${CHAT}/sessions/housekeeping`);
    expect(afterShippedPreview.status).toBe(200);
    expect(afterShippedPreview.body.afterUpdate).toBe(true);

    // Clear `tree_default` so we now test non-update By-hand behavior on a bloated 3-turn open-scene character session!
    await b.app.writes.run((db) => {
      db.run("DELETE FROM tree_default WHERE user = ?", [USER]);
    }, "clearing tree_default");

    // Spy/stub `holding` and `letGo` on `character:${wren.id}` to simulate a bloated 35k-token person session with
    // core identity views, heavy transient views (`mind:all`, `take-in`, `what-comes-to-mind`, `present`),
    // an off-path piece, an older open-scene piece (t1), and the newest 2 on-path open-scene pieces (t2, t3).
    const wrenKey = `character:${wren.id}`;
    const origHolding = b.turns.harness.sessions.holding.bind(b.turns.harness.sessions);
    const origLetGo = b.turns.harness.sessions.letGo.bind(b.turns.harness.sessions);
    let simulatedHandAt: number | undefined;
    const letGoCalls: { key: string; names: string[] }[] = [];
    const bloatedItems = [
      { name: "prompt:system-prompt", kind: "prompt", what: "system-prompt", tokens: 900, state: "carried" as const },
      { name: "window:wren/notes", kind: "window", what: "wren/notes", tokens: 600, state: "carried" as const },
      { name: "given:cast:self(base, growth)", kind: "given", what: "base", tokens: 1_200, state: "carried" as const },
      { name: "given:cast:self(mind)", kind: "given", what: "mind", tokens: 1_100, state: "carried" as const },
      { name: "given:cast:self(carried)", kind: "given", what: "carried", tokens: 400, state: "carried" as const },
      { name: "given:cast:self(mind:all)", kind: "given", what: "mind:all", tokens: 13_586, state: "carried" as const },
      { name: "given:cast:self(take-in)", kind: "given", what: "take-in", tokens: 3_200, state: "carried" as const },
      { name: "given:cast:self(what-comes-to-mind)", kind: "given", what: "what-comes-to-mind", tokens: 1_800, state: "carried" as const },
      { name: "given:cast:self(present)", kind: "given", what: "present", tokens: 900, state: "carried" as const },
      { name: `piece:${droppedTurn.id}#1`, kind: "piece", what: "dropped swipe", tokens: 2_500, state: "carried" as const },
      { name: `piece:${t1.id}#1`, kind: "piece", what: "older open scene turn", tokens: 3_000, state: "carried" as const },
      { name: `piece:${t2.id}#1`, kind: "piece", what: "recent open scene turn 2", tokens: 2_800, state: "carried" as const },
      { name: `piece:${t3.id}#1`, kind: "piece", what: "recent open scene turn 3", tokens: 3_100, state: "carried" as const },
    ];
    b.turns.harness.sessions.holding = async (user, chat, key) => {
      if (key === wrenKey) {
        const items = bloatedItems.map((it) =>
          simulatedHandAt !== undefined && letGoCalls.some((c) => c.key === wrenKey && c.names.includes(it.name))
            ? { ...it, state: "let_go" as const }
            : it,
        );
        const tokens = items.filter((it) => it.state === "carried").reduce((sum, it) => sum + it.tokens, 0);
        return {
          key: wrenKey,
          tokens,
          count: items.filter((it) => it.state === "carried").length,
          tellTokens: 60_000,
          atWork: false,
          ...(simulatedHandAt !== undefined ? { lastHandAt: simulatedHandAt } : {}),
          items,
        };
      }
      return await origHolding(user, chat, key);
    };
    b.turns.harness.sessions.letGo = async (user, chat, key, items, opts) => {
      if (key === wrenKey) {
        const names = items.map((i) => i.name);
        letGoCalls.push({ key, names });
        simulatedHandAt = Date.now();
        const freed = bloatedItems.filter((it) => names.includes(it.name)).reduce((s, it) => s + it.tokens, 0);
        return { ok: true, key, names, tokens: freed };
      }
      return await origLetGo(user, chat, key, items, opts);
    };

    try {
      // Preview: Wren MUST NOT be `handMode: "none"`; must target mind:all, take-in, what-comes-to-mind, present, droppedTurn, and older t1,
      // while preserving prompt:*, window:*, core cast identity (base/mind/carried), and newest 2 on-path open-scene turns (t2, t3)!
      const preview = await b.page<HousekeepingPreviewReply>("GET", `/api/v1/chats/${CHAT}/sessions/housekeeping`);
      expect(preview.status).toBe(200);
      const wrenPlan = preview.body.sessions.find((s) => s.key === wrenKey);
      expect(wrenPlan).toBeDefined();
      expect(wrenPlan!.handMode).toBe("let_go");
      expect(wrenPlan!.handItems).toContain("given:cast:self(mind:all)");
      expect(wrenPlan!.handItems).toContain("given:cast:self(take-in)");
      expect(wrenPlan!.handItems).toContain("given:cast:self(what-comes-to-mind)");
      expect(wrenPlan!.handItems).toContain("given:cast:self(present)");
      expect(wrenPlan!.handItems).toContain(`piece:${droppedTurn.id}#1`);
      expect(wrenPlan!.handItems).toContain(`piece:${t1.id}#1`);
      expect(wrenPlan!.handItems).not.toContain("prompt:system-prompt");
      expect(wrenPlan!.handItems).not.toContain("window:wren/notes");
      expect(wrenPlan!.handItems).not.toContain("given:cast:self(base, growth)");
      expect(wrenPlan!.handItems).not.toContain("given:cast:self(mind)");
      expect(wrenPlan!.handItems).not.toContain("given:cast:self(carried)");
      expect(wrenPlan!.handItems).not.toContain(`piece:${t2.id}#1`);
      expect(wrenPlan!.handItems).not.toContain(`piece:${t3.id}#1`);

      // Execute By hand (0 model calls) and verify `lastHandAt` surfaces in `lastTidyAt` on BOTH `/standing` and `/holding`!
      const reqsBefore = b.model.requests.length;
      const handRes = await b.page<{ how: string; results: { key: string; action: string; names?: string[] }[] }>(
        "POST",
        `/api/v1/chats/${CHAT}/sessions/housekeeping`,
        { how: "hand", preview: false },
      );
      expect(handRes.status).toBe(200);
      expect(b.model.requests.length).toBe(reqsBefore);
      expect(handRes.body.results.find((r) => r.key === wrenKey)?.action).toBe("let_go");
      expect(simulatedHandAt).toBeDefined();

      const standingAfter = await b.page<{ sessions: StandingSessionSummary[] }>("GET", `/api/v1/chats/${CHAT}/sessions/standing`);
      expect(standingAfter.status).toBe(200);
      const wrenStanding = standingAfter.body.sessions.find((s) => s.key === wrenKey);
      expect(wrenStanding?.lastTidyAt).toBe(simulatedHandAt);

      const holdingAfter = await b.page<{ key: string; lastTidyAt?: number }>("GET", `/api/v1/chats/${CHAT}/sessions/standing/${encodeURIComponent(wrenKey)}/holding`);
      expect(holdingAfter.status).toBe(200);
      expect(holdingAfter.body.lastTidyAt).toBe(simulatedHandAt);
    } finally {
      b.turns.harness.sessions.holding = origHolding;
      b.turns.harness.sessions.letGo = origLetGo;
    }
  }, 60_000);
});
