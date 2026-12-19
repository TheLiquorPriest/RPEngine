// The offer under a turn that stopped before it finished (patch 3.2.1.3.06), as the line under its reply and its Turn page show it: why
// it stopped, by cause, with a provider's own words and category; what work stands; the points it can go back to; what Discard this
// attempt drops, said before it does; what a press did; and the HUD's line, which offers Resume while the turn is kept and stops when
// it is gone on with or let go. Every name is invented.

import { expect, test } from "bun:test";
import type { HaltedTurn, LiveEvent } from "../../src/shared/api";
import { discardWords, goOnWords, haltedHead, haltedQuote, haltedWork, pointWords, START_OVER } from "../../src/ui/halted";
import { foldRun, NO_RUN } from "../../src/ui/kept/play/activity";

const CHAT = "chat-gannet";
const TURN = "turn-lamp";

const halted = (over: Partial<HaltedTurn>): HaltedTurn => ({
  turn: TURN,
  message: "m-reply",
  cause: "failed",
  at: Date.UTC(2031, 2, 4, 9, 30),
  calls: 6,
  usage: { calls: 6, input: 48_200, cacheRead: 0, cacheWrite: 0, output: 2_100 },
  ms: 252_000,
  shown: "",
  lead: { definition: "author", connection: "Main", model: "m-large" },
  points: [],
  whole: true,
  parked: false,
  tried: null,
  ...over,
});

test("the head says why the turn stopped, by cause, and a refusal names the connection its last try was on", () => {
  expect(haltedHead(halted({ error: { code: "provider", detail: "Blocked.", broke: { failure: "refused", tries: 2, category: "policy", connection: "Main" } } }))).toBe(
    "This turn stopped before it finished: the model's provider refused a request under its own policy, on Main.",
  );
  expect(haltedHead(halted({ cause: "stopped" }))).toBe("This turn was stopped before it finished.");
  expect(haltedHead(halted({ cause: "restart" }))).toBe("RPE restarted while this turn ran.");
  expect(haltedHead(halted({ cause: "limit" }))).toBe("This turn stopped at one of your limits.");
  expect(haltedHead(halted({ cause: "limit", limit: { limit: "calls", per: "turn", max: 5, value: 6 } }))).toContain("This turn stopped at your limit on ");
  expect(haltedHead(halted({}))).toBe("This turn stopped before it finished: a model call failed after its tries.");
});

test("the provider's own words are quoted with their category, and nothing is quoted where it gave none", () => {
  expect(haltedQuote(halted({ error: { code: "provider", detail: "Blocked under the usage policy.", broke: { failure: "refused", tries: 1, category: "policy" } } }))).toBe("“Blocked under the usage policy.” (its category: policy)");
  expect(haltedQuote(halted({ error: { code: "failed" } }))).toBeNull();
});

test("the work that stands is counted, with how much of the reply went out and whether the thinking was rebuilt", () => {
  expect(haltedWork(halted({}))).toBe("Its work is kept: 6 calls over 4 min 12 s, 48,200 tokens sent.");
  expect(haltedWork(halted({ shown: "The lamp turns over the rocks", whole: false }))).toBe("Its work is kept: 6 calls over 4 min 12 s, 48,200 tokens sent; 6 words of the reply went out. Its work is rebuilt without the agents' thinking.");
});

test("a point names its call and the tools it called; Discard says what it drops before it does, by what went out", () => {
  expect(pointWords({ call: 3, at: new Date(2031, 2, 4, 21, 28).getTime(), tools: ["world_query", "world_apply"] })).toBe("Call 3 · 03/04/2031, 9:28 PM · world_query, world_apply");
  expect(pointWords({ call: 4, at: Date.UTC(2031, 2, 4, 9, 29), tools: [] })).toMatch(/· wrote$/);
  expect(discardWords(halted({}))).toBe("Discarding drops this turn's work and its changes that were not yet applied.");
  expect(discardWords(halted({ shown: "The lamp turns." }))).toBe("Discarding ends this offer: the reply as far as it went out, and its changes, stand.");
  expect(START_OVER).toBe("Or start over as before: swipe this reply for a new attempt, or delete it.");
});

test("a press says what it began, or why nothing began", () => {
  expect(goOnWords({ started: { generation: "g-2", as: "continue", shown: "keep" } })).toBe("Going on with this turn: the rest of the reply is written after what went out.");
  expect(goOnWords({ started: { generation: "g-2", as: "regenerate", shown: "drop" } })).toBe("Going on with this turn: the reply is written again, whole.");
  expect(goOnWords({ refused: "running" })).toBe("A run of this chat is under way: go on with the turn when it has ended.");
  expect(goOnWords({ refused: "point", call: 9 })).toBe("The turn has no call 9 to go back to.");
  expect(goOnWords({ refused: "not-started", words: "No preset selected." })).toBe("Lumiverse did not start the reply: No preset selected.");
});

const haltedEvent = (data: { turn: string; message: string | null; cause: "failed" | "stopped" | "limit" | "restart" } | { turn: string; gone: true }, at: number): LiveEvent => ({ chat: CHAT, seq: at, kind: "turn_halted", at, data });

test("the HUD's line offers Resume while the turn is kept, and stops offering it once it is gone on with or let go", () => {
  const kept = foldRun(CHAT, NO_RUN, [haltedEvent({ turn: TURN, message: "m-reply", cause: "stopped" }, 10)]);
  expect(kept.activity).toMatchObject({ turn: TURN, state: "failed", label: "The turn was stopped before it finished. Its work is kept.", halted: { turn: TURN } });
  expect(foldRun(CHAT, kept, [haltedEvent({ turn: TURN, gone: true }, 20)])).toEqual(NO_RUN);
  // Another turn's going leaves it as it is.
  expect(foldRun(CHAT, kept, [haltedEvent({ turn: "turn-other", gone: true }, 20)])).toEqual(kept);
});
