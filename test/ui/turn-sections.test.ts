// The Turn page's sections: each a module of its own under `pages/turns/sections/`, listed by the order
// each declares, and what each shows of a turn's read: its prompt by slice, what he asked for, its changes
// by lane and what is unsettled, what it was told, its timings and where a continue went on from.

import { describe, expect, test } from "bun:test";
import { h } from "preact";
import { sectionListSource, sectionModules } from "../../scripts/ui/pages";
import type { HaltedTurn, TurnLedgerReply, TurnReply } from "../../src/shared/api";
import type { RpeClient } from "../../src/ui/client";
import { HaltedOffer } from "../../src/ui/halted";
import { applyRead, EMPTY_HISTORY, type RunNode, runsOf } from "../../src/ui/live/types";
import { parseNoticeLines } from "../../src/ui/notice-words";
import { NO_FOLDER, readCarried, readTurns, TurnsView, type TurnsViewProps, TURN_SECTIONS, turnKindWords, TurnView, type TurnViewProps } from "../../src/ui/pages/turns";
import { turnRunTitle } from "../../src/ui/pages/turns/parts";
import { LedgerTurnView } from "../../src/ui/pages/turns/ledger-view";
import { spansOf } from "../../src/ui/turn-model";
import { AUTHOR, CHAT, EARLIER, earlierTurn, T0, turnAt } from "./recorded";
import { expand, textOf } from "./vnodes";

function view(turn: TurnReply, over: Partial<TurnViewProps> = {}): string {
  const props: TurnViewProps = { turn, runs: runsOf(applyRead(EMPTY_HISTORY, turn), turn.id), problem: null, now: turn.timings.ended ?? 0, folder: NO_FOLDER, onBack: () => undefined, onLive: () => undefined, onRead: () => undefined, onOpenFile: () => undefined, onOpenRequest: () => undefined, onCloseFile: () => undefined, ...over };
  return textOf(expand(h(TurnView, props)));
}

const change = (id: number, op: string, over: Partial<TurnReply["changes"][number]["changes"][number]> = {}) => ({ id, ord: id, op, value: { coin: 2 }, by: "gm", applied: true, reports: [], source: "gm" as const, standing: "established" as const, precision: "exact" as const, job: null, ...over });

describe("the Turn page's sections", () => {
  test("the reply credits only parts with a recorded writer", () => {
    const opening = { part: "Opening", order: 1, by: null, beats: [], releasedAt: T0, length: 7, writerWords: "At sea.", playedForUser: null };
    const ledger: TurnLedgerReply = {
      chat: CHAT, turn: "turn-1", state: "settled", releasedAt: T0, usage: turnAt().usage, wholeFiles: [], engineOff: false,
      message: { id: "msg-1", kind: "new", text: "Look for the light.", whole: false, workflow: null, target: null, feedback: null, received: T0, speaker: null, swipe: null },
      outline: { window: "outline", present: false, locked: false, beats: [] }, names: { author: { displayName: "The Author" } },
      parts: [opening, { ...opening, part: "Crossing", order: 2, by: { id: "a", definition: "author" } }],
      pieces: [], said: [], saidToPeople: [], hours: [], spots: [], owed: [], objections: [], promises: [], trials: [],
      improvised: [], landedOtherwise: [], overwrittenLater: [], faults: [],
    };
    const text = textOf(expand(h(LedgerTurnView, { ledger, now: T0, onBack() {} })));
    expect(text).toContain("Opening · out at");
    expect(text).toContain("Crossing, by The Author");
    expect(text).not.toContain("by Unknown");
  });

  test("a section file added appears in the list, and the list stands in the order the sections declare", () => {
    const source = sectionListSource([...sectionModules(), "lanes-extra"]);
    expect(source).toContain('import { section as lanesExtraSection } from "./lanes-extra";');
    expect(TURN_SECTIONS.map((s) => s.order)).toEqual([...TURN_SECTIONS.map((s) => s.order)].sort((a, b) => a - b));
    expect(new Set(TURN_SECTIONS.map((s) => s.id)).size).toBe(TURN_SECTIONS.length);
  });

  test("a turn's prompt shows under its markers and kinds, and a slice opens its text from the request as it was sent", () => {
    const turn: TurnReply = { ...turnAt(), prompt: { preset: { id: "p1" }, slices: [{ marker: "persona", kind: "persona", at: [{ message: 0, start: 4, end: 20 }], length: 16, hash: "h" }, { marker: "preset.style", kind: "style", at: [], length: 0, hash: "h2" }], unclaimed: [{ message: 0, start: 20, end: 30 }], notices: [{ kind: "changed", marker: "preset.style" }], front: { length: 120, brokenBy: "preset.style" } } };
    const lead = { same: true, tools: [], messages: [{ role: "system", block: "prompt", text: "xxxxAsh, the player's character." + "0123456789" }] };
    const text = view(turn, { lead, notices: parseNoticeLines("---\nformat: lines\n---\nnotice_changed: {{marker}} changed.\n") });
    expect(text).toContain("The prompt, by slice");
    expect(text).toContain("persona");
    expect(text).toContain("Ash, the player's characte".slice(0, 12));
    expect(text).toContain("not found in this prompt");
    expect(text).toContain("Text no slice owns");
    expect(text).toContain("The prompt's front held for 120 characters; the part marked preset.style broke it.");
    expect(text).toContain("preset.style changed.");
  });

  test("an activated entry whose tag gives no way shows 'not said'", () => {
    const unsaid = { tokens: null, status: null, lead: null } as const;
    const text = view(turnAt(), { loreRows: [{ id: "e-12", entry: "ent", book: "", title: "The lamp", how: null, receipt: "kept-out", ...unsaid }, { id: "e-13", entry: "ent2", book: "bk", title: "The tide", how: "keyword", receipt: null, ...unsaid }] });
    expect(text).toContain("e-12");
    expect(text).toContain("book not said; not said how it activated)");
    expect(text).toContain("book bk; by a key)");
    expect(text).toContain("kept out: RPE's check on the prompt's arrival took it out");
    expect(text.match(/kept out:/g)).toHaveLength(1);
    // A turn that kept no list of what its prompt held says nothing of size, of the turn before or of the Author's choice.
    expect(text).not.toContain("tokens");
    expect(text).not.toContain("the turn before");
  });

  test("an activated entry shows its size, how it stood against the turn before and what the Author did with it", () => {
    const text = view(turnAt(), {
      loreRows: [
        { id: "e-12", entry: "ent", book: "bk", title: "The lamp", how: "constant", receipt: null, tokens: 1840, status: "same", lead: "let_go" },
        { id: "e-13", entry: "ent2", book: "bk", title: "The tide", how: "keyword", receipt: null, tokens: 212, status: "new", lead: "kept" },
        { id: "e-14", entry: "ent3", book: "bk", title: "The gulls", how: "keyword", receipt: null, tokens: 90, status: "changed", lead: null },
      ],
    });
    expect(text).toContain("book bk; always on; 1,840 tokens)");
    expect(text).toContain("as the turn before");
    expect(text).toContain("the Author let it go");
    expect(text).toContain("new to this turn's prompt");
    expect(text).toContain("the Author kept it whole");
    expect(text).toContain("its text changed since the turn before");
    expect(text.match(/the Author (kept|let)/g)).toHaveLength(2);
  });

  test("a turn shows what he asked for, the Author's record with its decision line, and the tools it found", () => {
    const turn: TurnReply = { ...turnAt(), asked: [{ id: "r1", chat: "c", kind: "depth", asked: { choice: "direct", words: "Play it direct" }, played: false, message: null, turn: "t", at: T0 }], record: { decision: "Play the exchange direct.", next: "Moira gives way." }, found: ["pay", "map_lay"] };
    const text = view(turn);
    expect(text).toContain("depth: direct (Play it direct)");
    expect(text).toContain("Play the exchange direct.");
    expect(text).toContain("pay");
    expect(text).toContain("map_lay");
  });

  test("a thread the turn opened and left open is listed with its state and its stakes", () => {
    const turn: TurnReply = { ...turnAt(), threads: [{ id: "th-1", text: "Who rang the bell?", state: "open", stakes: "the harbour's trust" }] };
    const text = view(turn);
    expect(text).toContain("Threads it left open");
    expect(text).toContain("Who rang the bell?");
    expect(text).toContain("At stake: the harbour's trust");
    expect(view(turnAt())).not.toContain("Threads it left open");
  });

  test("the changes stand lane by lane, an ignored engine says so, and a report and an unapplied write are listed unsettled", () => {
    const reported = change(1, "beat", { source: "improvised", reports: [{ code: "note" }] });
    const unapplied = change(2, "pay", { applied: false, reports: [{ code: "unbalanced" }] });
    const turn: TurnReply = {
      ...turnAt(),
      changes: [{ lane: "story", changes: [reported] }, { lane: "engine", changes: [unapplied] }],
      unsettled: [
        { change: reported, lane: "story", turn: turnAt().id, about: [], why: ["reported"] },
        { change: unapplied, lane: "engine", turn: turnAt().id, about: ["entity:wren"], why: ["reported", "not_applied"] },
      ],
      todos: [{ agent: "gm", open: ["settle the purse"] }],
    };
    const text = view(turn);
    expect(text).toContain("The story lane");
    expect(text).toContain("The engine lane");
    expect(text).toContain("Listed because it carries a report, and was not applied");
    expect(text).toContain("Listed because it carries a report");
    expect(text).toContain("unbalanced");
    expect(text).toContain("settle the purse");
    expect(view(turnAt())).toContain("nothing changed in the engine");
    expect(view(turnAt())).toContain("This turn changed nothing in the engine.");
  });

  test("an empty gap check shows with its terms, a consent with its bounds, and a rule that fired shows what the agent did next", () => {
    const check = { id: "g1", by: AUTHOR, topic: "the harbourmaster", terms: ["harbourmaster", "quay"], searched: [{ where: "lore", hits: [] }] };
    const turn: TurnReply = { ...turnAt(), told: { gapChecks: [{ check, at: T0 }], consents: [{ grant: { id: "c1", by: AUTHOR, via: { kind: "answer", callId: "x" }, topic: "a new harbourmaster", bounds: "one scene", gapCheck: "g1" }, at: T0 }], rules: [{ firing: { rule: "rolls-say-why", path: "rules/x.md", level: "shipped", moment: "tool-result", agent: AUTHOR, action: "remind", matched: "roll", then: { did: "called", tools: ["pay"] } }, at: T0 }], attachments: [], dropped: [{ agent: AUTHOR, at: T0 }] } };
    const text = view(turn);
    expect(text).toContain("found nothing");
    expect(text).toContain("Searched for: harbourmaster, quay");
    expect(text).toContain("An invention rests on it: a new harbourmaster");
    expect(text).toContain("Bounds: one scene");
    expect(text).toContain("It rests on the gap check on the harbourmaster.");
    expect(text).toContain("rolls-say-why");
    expect(text).toContain("then called pay");
    expect(text).toContain("what it was given was dropped");
  });

  test("a turn whose Author ran a gap check before its record shows the check's time apart from the record's, and the wait for the turn before on its own", () => {
    const base = turnAt().timings;
    const timings = { ...base, received: 0, started: 1_000, firstWord: 9_000, released: 12_000, ended: 15_000, finished: 12_500, intent: { from: 2_000, to: 5_000 }, intake: [{ step: "the prompt read", from: 200, to: 600 }], wait: [{ from: 0, to: 200 }] };
    const spans = spansOf(timings);
    const ms = (label: string) => spans.find((s) => s.label.startsWith(label))?.ms;
    expect(ms("Waiting for the turn before")).toBe(200);
    expect(ms("Intake: the prompt read")).toBe(400);
    expect(ms("The intent record's own time")).toBe(3_000);
    expect(ms("Before the first words, apart from the intent record")).toBe(5_000);
    expect(ms("After the reply")).toBe(2_500);
  });

  test("a continue tied at its end says its target was learned at the end, and one whose tag named another message shows both", () => {
    const turn = turnAt();
    const run = turn.runs[0];
    if (run === undefined) throw new Error("no run");
    const learned: TurnReply = { ...turn, kind: "continue", message: "msg-9", runs: [{ ...run, kind: "continue", target: null }] };
    expect(view(learned)).toContain("the target was learned at the end: message msg-9");
    const named: TurnReply = { ...turn, kind: "continue", message: "msg-9", runs: [{ ...run, kind: "continue", target: "msg-7" }] };
    expect(view(named)).toContain("Its tag named message msg-7, and the end named message msg-9");
  });

  test("a turn marked interrupted by a restart says so with what it had staged, and one with no marks shows none", () => {
    const turn = turnAt();
    expect(view(turn)).not.toContain("Marks on this turn");
    const marked: TurnReply = { ...turn, marks: [{ kind: "interrupted", message: null, at: T0 }, { kind: "edited-message", message: "msg-4", at: T0 }] };
    expect(view(marked)).toContain("RPE restarted while a run of this turn went on; what it had staged was dropped.");
    expect(view(marked)).toContain("A message this turn stands on was edited after it was played (message msg-4).");
  });
});

describe("who perceived the turn", () => {
  test("a person on stage with no perception shows under none, how the stage was read is said, and beside each one's perceptions whether its own agent has taken them in", () => {
    const stage = {
      turn: "t1",
      message: 3,
      carried: false,
      read: "owner" as const,
      people: [
        { name: "Ash", character: "c1", casting: "principal" as const, perceptions: ["p-1", "p-2"], untaken: ["p-2"], files: [] },
        { name: "Bryn", character: "c3", casting: "principal" as const, perceptions: ["p-3"], untaken: [], files: [] },
        { name: "Wren", character: "c2", casting: "supporting" as const, perceptions: [], untaken: [], files: [] },
      ],
    };
    const text = view(turnAt(), { stage });
    expect(text).toContain("Who perceived the turn");
    expect(text).toContain("No scene was recorded, so the stage was read from where your character stands.");
    expect(text).toContain("2 perceptions 1 not taken in by its own agent");
    expect(text).toContain("1 perception · taken in by its own agent");
    expect(text).toContain("1 person on stage with no perception of this turn: Wren.");
    expect(view(turnAt())).not.toContain("Who perceived the turn");
  });

  test("a turn the migration carried says the previous build played it and gives each one's old mind files, not that perceptions are missing", () => {
    const stage = { turn: "t1", message: 3, carried: true, read: "owner" as const, people: [{ name: "Wren", character: "c2", casting: "supporting" as const, perceptions: [], untaken: [], files: [{ name: "core.md", filed: true }, { name: "minds", filed: false }] }] };
    const text = view(turnAt(), { stage });
    expect(text).toContain("The previous build played this turn, and the migration carried it, so no perception is owed for it.");
    expect(text).toContain("old mind files carried: core.md (filed), minds (not filed yet)");
    expect(text).not.toContain("no perception of this turn");
  });
});

describe("a turn that stopped and was gone on with", () => {
  const halted: HaltedTurn = { turn: "turn-28", message: "msg-0408", cause: "stopped", at: T0, calls: 2, usage: { calls: 2, input: 11_920, cacheRead: 8_192, cacheWrite: 301, output: 64 }, ms: 7_760, shown: "", lead: { definition: "author", connection: "Main", model: "m1" }, points: [], whole: true, parked: false, tried: null };

  test("its heading names the message the halted record keeps where its run's record holds none", () => {
    const stopped = earlierTurn("turn-28");
    if (stopped === null) throw new Error("no turn-28");
    const turn: TurnReply = { ...stopped, message: null };
    const props: TurnViewProps = { turn, runs: [], problem: null, now: T0, folder: NO_FOLDER, onBack: () => undefined, onLive: () => undefined, onRead: () => undefined, onOpenFile: () => undefined, onOpenRequest: () => undefined, onCloseFile: () => undefined };
    const drawn = (over: Partial<TurnViewProps>) => textOf(expand(h(TurnView, { ...props, ...over }), new Map([[HaltedOffer, () => null]])));
    expect(drawn({ halted: { halted, chat: "chat-1", client: { call: async () => Promise.reject(new Error("not called")) } } })).toContain("Message msg-0408");
    expect(drawn({})).toContain("no message");
  });

  test("a run that went on with it is named as gone on with, not as the reply it began as", () => {
    expect(turnKindWords({ kind: "new", runs: [{ kind: "new" }, { kind: "resume" }] })).toBe("New reply, gone on with");
    expect(turnKindWords({ kind: "new", runs: [{ kind: "new" }] })).toBe("New reply");
    expect(turnRunTitle({ kind: "resume" }, { started: { run: "turn", turn: "new", lead: "author" } as RunNode["started"] })).toBe("Gone on with, led by author");
  });
});

test("carried history reads one page on demand, keeps the first on failure and cancels on leaving", async () => {
  type Page = NonNullable<TurnsViewProps["carriedPage"]>;
  const seen: Page[] = [];
  const asked: { signal: AbortSignal; query: { from: number; limit: number } }[] = [];
  const stop = readCarried({
    call: (async (_: string, _params: unknown, options: typeof asked[number]) => {
      asked.push(options);
      if (asked.length === 2) throw Error("Unavailable");
      return { turns: [{ turn: `kept-${options.query.from}`, message: "msg", engine: "classic", departures: 0, texts: 2 }], total: 2, more: asked.length === 1 };
    }) as RpeClient["call"],
  }, CHAT, 1, page => seen.push(page));
  await Promise.resolve();
  const first = seen.at(-1)!;
  expect(asked.map(a => a.query)).toEqual([{ from: 0, limit: 1 }]);
  const props = { chat: CHAT, turns: [], more: false, loading: false, problem: null, onMore() {}, onOpen() {} };
  expect(textOf(expand(h(TurnsView, { ...props, carriedPage: first })))).toContain("More carried turns");
  await first.next();
  expect(seen.at(-1)?.problem).toContain("Unavailable");
  await seen.at(-1)!.next();
  expect(asked.map(a => a.query.from)).toEqual([0, 1, 1]);
  expect(seen.at(-1)?.rows.map(r => r.turn)).toEqual(["kept-0", "kept-1"]);
  stop();
  expect(asked.every(a => a.signal.aborted)).toBe(true);
});

test("a burst of changes during a Turns read schedules one catch-up and leaving cancels it", async () => {
  const signals: AbortSignal[] = [];
  const first = Promise.withResolvers<{ turns: typeof EARLIER; more: boolean }>();
  const reader = readTurns({
    call: ((_: string, _params: unknown, options: { signal: AbortSignal }) => {
      signals.push(options.signal);
      return first.promise;
    }) as RpeClient["call"],
  }, CHAT, 2, () => {});
  reader.refresh();
  reader.refresh();
  expect(signals).toHaveLength(1);
  first.resolve({ turns: EARLIER, more: true });
  await Bun.sleep(0);
  expect(signals).toHaveLength(2);
  reader.stop();
  expect(signals.every(signal => signal.aborted)).toBe(true);
});
