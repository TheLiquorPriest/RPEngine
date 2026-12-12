// A principal's own memory work when the Author voiced it (plan §7.2, §7.3, §7.4, §10.9): the Author has the principal's own agent
// take in what it perceived, right after the reply with `delegate`, or as a job with `job_start`, naming the character definition
// and whom it plays; the agent is given what it has not taken in by its definition, writes its memories, a belief and how it feels
// about someone, and what it named is taken in. Where more waits than its start holds whole (plan 3.2 §6.4), it is given the newest,
// a line and an outline for the rest, and opens the rest with `self_read`. The shipped reminders that read what waits (`memory-owed`,
// `memory-late`, `memory-scene-end`, `dream-due`) are the keeper's (plan 3.2.2.4 §2.1.5): they fire at its stretch, when it waits and
// not otherwise, and the keeper wakes the character's session or starts its job; following one clears it, and none fires twice in a
// turn. Played through the stand-in Lumiverse on the scripted model. Every name is invented.

import { afterEach, expect, test } from "bun:test";
import type { JsonObject } from "rp-harness/contract";
import type { Answer } from "rp-harness/testing/rig";
import { CastRecord, chatLine, findCharacter } from "../../src/cast";
import { untakenPerceptions } from "../../src/cast/memory";
import { castAt } from "../../src/cast/path";
import { toldRows } from "../../src/turn/events";
import { world } from "../iface/rig";
import { CHAT, CONNECTION, openTurnBed, playsWorld, PRESET, replying, settledTurn, type TurnBed, USER } from "./bed";

const beds: TurnBed[] = [];
afterEach(async () => {
  for (const b of beds.splice(0)) await b.close();
});

const WREN = "Wren Hale";
const BRIEF = "BRIEF-TAKE-IN Take in what you perceived this turn.";

/** One answer that makes one tool call, after the intent record when one is given. */
function calling(call: string, args: JsonObject, intent?: string): Answer {
  return { pieces: [...(intent !== undefined ? [{ text: `<intent>${intent}</intent>` }] : []), { call, args }] };
}

/** The Author's turn up to its reply and Wren's perception of it: Wren cast a principal, on stage in the open scene, voiced in the reply. */
const VOICED: Answer[] = [
  calling("cast_update", { operations: [{ op: "cast", who: WREN, as: "principal", line: "The keeper of the light." }] }, "Wren answers; I voice her."),
  calling("story_record", { operations: [{ op: "scene", new: true, title: "Night watch", place: "the lamp room", who: [WREN] }] }),
  { pieces: [{ text: '<reply>Wren looks past you at the sea. "The boat is late."</reply>' }, { call: "perceive", args: { perceptions: [{ who: WREN, reach: "whole", content: "A stranger climbed the stairs and asked whether the boat came.", knows: ["A stranger is asking after the boat."] }] } }] },
];

/** Wren's own agent at work: it reads the id of what it perceived from what it was given, and writes from it. */
const TAKING_IN: Answer = (request) => {
  const given = JSON.stringify(request.messages);
  const id = /\[(p-\d+)\]/.exec(given)?.[1] ?? "none";
  const memories: JsonObject = { memories: [{ text: "A stranger came up the stairs in the storm and asked about the boat, as if he were owed it.", gist: "A stranger asked after the boat.", weight: 2, who: ["the stranger"], about: ["the boat"], from: [id], top: true, source: "character" }] };
  const entries: JsonObject = { entries: [{ kind: "belief", text: "The stranger knows something about the boat.", from: [id], source: "character" }] };
  const relationships: JsonObject = { relationships: [{ with: "the stranger", text: "I do not trust a man who climbs a light in a storm to ask about a boat.", trust: -20, from: [id], source: "character" }] };
  return { pieces: [{ call: "remember", args: memories }, { call: "mind_set", args: entries }, { call: "relate", args: relationships }] };
};

/** What Wren's record holds at `turn`: her memories by gist, which at top of mind, her beliefs, her relationships, and the perceptions she has not taken in. */
function wrenAt(b: TurnBed, turn: string): { memories: unknown[]; top: unknown[]; beliefs: unknown[]; relationships: unknown[]; untaken: string[]; given: string[] } {
  const u = b.turns.store.user(USER);
  const record = CastRecord.read(b.turns.store, USER, castAt(u, CHAT, turn));
  const wren = findCharacter(b.turns.store.db, USER, chatLine(u, CHAT), WREN)!;
  const memories = record.of(wren.id, "memory");
  return {
    memories: memories.map((m) => m.fields.gist),
    top: memories.filter((m) => m.fields.top === true).map((m) => m.fields.gist),
    beliefs: record.of(wren.id, "mind").filter((m) => m.fields.kind === "belief").map((m) => m.fields.text),
    relationships: record.of(wren.id, "relationship").map((r) => [r.fields.with, r.fields.trust]),
    untaken: untakenPerceptions(record, wren.id).map((p) => p.id),
    given: record.of(wren.id, "perception").map((p) => p.id),
  };
}

async function play(b: TurnBed, said: string): Promise<string> {
  b.host.send(CHAT, said);
  const out = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
  expect(out.error).toBeNull();
  return (await settledTurn(b, out.generationId!)).id;
}

/** The rules that fired on a turn, in order. */
function fired(b: TurnBed, turn: string): string[] {
  return toldRows(b.app.db, USER, "rule", { turn }).map((r) => r.body.rule);
}

/** The Author's requests that hold a line. */
function told(b: TurnBed, line: string): number {
  return b.model.requests.filter((r) => JSON.stringify(r.messages).includes(line)).length;
}

/** The Author's requests that hold a line of a shape: one that says a size, which is the chat's own count. */
function toldLike(b: TurnBed, line: RegExp): number {
  return b.model.requests.filter((r) => line.test(JSON.stringify(r.messages))).length;
}

/** Each call answered from its own agent's list: a character's agent holds `remember`, the Author does not. */
function routed(author: Answer[], hers: Answer[]): Answer[] {
  const route: Answer = (request) => {
    const next = (request.tools.some((t) => t.name === "remember") ? hers : author).shift();
    if (next === undefined) throw new Error("the script has no answer left for this call");
    return typeof next === "function" ? next(request) : next;
  };
  return Array.from({ length: author.length + hers.length }, () => route);
}

test("right after the reply, the Author delegates to the character definition for the principal it voiced: its agent is given what it perceived, writes from it, and that is taken in", async () => {
  const b = await openTurnBed({ legacyAuthor: true, 
    off: ["rules/unsourced"],
    answers: [...VOICED, calling("delegate", { agent: "character", plays: WREN, brief: BRIEF }), TAKING_IN, { pieces: [{ text: "Taken in." }] }, { pieces: [{ text: "Done." }] }],
  });
  beds.push(b);
  const turn = await play(b, "I ask whether the boat came.");

  // Her agent's first request holds the brief and the perception in full with its id, given by its definition; the Author's own do not hold her mind.
  const sent = b.model.requests.map((r) => JSON.stringify(r.messages));
  const hers = sent.find((s) => s.includes("BRIEF-TAKE-IN") && s.includes("not yet taken in"));
  expect(hers).toBeDefined();
  expect(hers).toContain("A stranger climbed the stairs and asked whether the boat came.");
  const wren = wrenAt(b, turn);
  expect(wren.given).toHaveLength(1);
  expect(hers).toContain(`[${wren.given[0]}]`);

  // What she wrote, and that her perception is taken in.
  expect(wren).toMatchObject({
    memories: ["A stranger asked after the boat."],
    top: ["A stranger asked after the boat."],
    beliefs: ["The stranger knows something about the boat."],
    relationships: [["the stranger", -20]],
    untaken: [],
  });
  // Nothing waited when the run ended, so no reminder of memory fired; the skills reminder fired once, as the first calls came back, and `style-at-hand` fires by design at a character's session's first run.
  expect(fired(b, turn)).toEqual(["skills-due", "style-at-hand"]);
});

/** What the Author alone knows of each perception: words her own agent is never handed. */
const MISSED = "MISSED-SENTINEL the boat went down off the point an hour ago";
const WIND = "The wind came through the lamp room in long cold breaths and set the glass ringing in its frame. ".repeat(3).trim();

/** The same turn with three moments perceived for Wren, each with what she missed of it. */
const VOICED_THRICE: Answer[] = [
  ...VOICED.slice(0, 2),
  {
    pieces: [
      { text: '<reply>Wren looks past you at the sea. "The boat is late."</reply>' },
      { call: "perceive", args: { perceptions: ["the stairs", "the lamp", "the door"].map((where, n) => ({ who: WREN, moment: `At ${where}`, reach: "part", content: `PERCEIVED-${n} ${WIND}`, missed: `${MISSED} (${n})`, knows: [`KNOWN-${n} someone has been at ${where}.`] })) } },
    ],
  },
];

test("a backlog: her session's first stretch is given the newest of what she perceived whole within the chat's size and a line for each that waits, which her outline does not list again; it opens the rest with self_read, and nothing the Author alone knows of a perception reaches it", async () => {
  // Her agent reads the perceptions that wait from the lines it was given, opens those whole, then takes in all it has read.
  const opening: Answer = (request) => {
    const listed = [...JSON.stringify(request.messages).matchAll(/- \[(p-\d+)\] \d+ tokens/g)].map((m) => m[1] ?? "none");
    return { pieces: [{ call: "self_read", args: { part: "perceptions", id: listed[0] ?? "none", to: listed.at(-1) ?? "none" } }] };
  };
  const takingAll: Answer = (request) => {
    const ids = [...new Set([...JSON.stringify(request.messages).matchAll(/\[(p-\d+)\] At |\\"id\\":\s*\\"(p-\d+)\\"/g)].map((m) => m[1] ?? m[2] ?? ""))];
    return { pieces: [{ call: "remember", args: { memories: [{ text: "The wind had the glass ringing, and someone had been at the stairs, the lamp and the door.", gist: "Someone went through the light.", from: ids, source: "character" }] } }] };
  };
  const b = await openTurnBed({ legacyAuthor: true, 
    off: ["rules/unsourced"],
    // A size that holds one of her three perceptions whole beside the line for the others, and not two.
    global: "cast:\n  newlyPerceivedTokens: 250\n",
    answers: [...VOICED_THRICE, calling("delegate", { agent: "character", plays: WREN, brief: BRIEF }), opening, takingAll, { pieces: [{ text: "Taken in." }] }, { pieces: [{ text: "Done." }] }],
  });
  beds.push(b);
  const turn = await play(b, "I ask whether the boat came.");
  const wren = wrenAt(b, turn);
  expect(wren.given).toHaveLength(3);
  const [first, second, third] = wren.given;

  const hers = b.model.requests.filter((r) => r.tools.some((t) => t.name === "remember"));
  expect(hers.every((r) => r.tools.some((t) => t.name === "self_read"))).toBe(true);
  const sent = hers.map((r) => JSON.stringify(r.messages));
  // What she starts with: the newest whole, a line for each of the two before it with what she came to know by it, and her outline, which does not list them again.
  expect(sent[0]).toContain(`[${third}] At the door`);
  expect(sent[0]).toContain(`PERCEIVED-2 ${WIND}`);
  expect(sent[0]).not.toContain("PERCEIVED-0");
  expect(sent[0]).not.toContain("PERCEIVED-1");
  expect(sent[0]).toMatch(/Not shown here: 2 earlier perceptions, \d+ tokens\. self_read reads one whole: part perceptions, id and its id\./);
  expect(sent[0]).toMatch(new RegExp(`- \\[${first}\\] \\d+ tokens, At the stairs: KNOWN-0 someone has been at the stairs\\.`));
  expect(sent[0]).toMatch(new RegExp(`- \\[${second}\\] \\d+ tokens, At the lamp: KNOWN-1 someone has been at the lamp\\.`));
  expect(sent[0]).toContain("### The rest of what you have lived, in outline");
  expect(sent[0]).not.toMatch(/Scene sc-\d+: \d+ perceptions/);
  for (const one of sent) expect(one).not.toContain("Night watch");
  // What self_read answered: the two that waited, whole, as they reached her.
  expect(sent[1]).toContain(`PERCEIVED-0 ${WIND}`);
  expect(sent[1]).toContain(`PERCEIVED-1 ${WIND}`);
  // Nothing of what she missed is in anything her agent was sent; the Author's side holds it.
  for (const one of sent) expect(one).not.toContain("MISSED-SENTINEL");
  expect(b.model.requests.some((r) => JSON.stringify(r.messages).includes("MISSED-SENTINEL"))).toBe(true);
  // All three are taken in.
  expect(wren).toMatchObject({ memories: ["Someone went through the light."], untaken: [] });
});

test("as a job, the Author starts the character definition for the principal it voiced: what its agent writes is taken in from the first turn that begins after the job ended", async () => {
  // The run ends with her perception still waiting for the job (its writes count from the next turn), which has it in hand: nothing reminds the Author of it.
  const author: Answer[] = [...VOICED, calling("tool_use", { name: "job_start", args: { agent: "character", plays: WREN, brief: BRIEF } }), { pieces: [{ text: "Started." }] }, replying("The lamp turns.")];
  // Who has no perception of the second turn is not this test's: its reminder is off.
  const b = await openTurnBed({ legacyAuthor: true,  off: ["rules/unsourced", "rules/perceptions-owed"], answers: routed(author, [TAKING_IN, { pieces: [{ text: "Taken in." }] }]) });
  beds.push(b);
  const first = await play(b, "I ask whether the boat came.");

  // The job ran on its own, tied to the turn, and ended done.
  const job = await b.until("the job to end", async () => (await b.turns.harness.jobs.list({ user: USER, chat: CHAT })).jobs.find((j) => j.ended !== undefined));
  expect(job).toMatchObject({ agent: "character", state: "done", scope: { turn: first } });
  expect(fired(b, first)).toEqual(["skills-due"]);
  // The turn it was started in reads none of it; the first turn begun after it ended reads it all, and nothing reminds anyone of it.
  expect(wrenAt(b, first)).toMatchObject({ memories: [], untaken: wrenAt(b, first).given });
  const next = await play(b, "I wait.");
  expect(wrenAt(b, next)).toMatchObject({
    memories: ["A stranger asked after the boat."],
    top: ["A stranger asked after the boat."],
    beliefs: ["The stranger knows something about the boat."],
    relationships: [["the stranger", -20]],
    untaken: [],
  });
  expect(fired(b, next)).toEqual([]);
});

/** The Author's word to the keeper once the reply is out, waiting for its stretch to end. */
const SETTLE = (intent?: string): Answer => calling("say", { to: "@keeper", text: "SETTLE The reply is out: the record, and the perceptions of everyone present.", wait: true }, intent);

/** The keeper's word to a character's session: take in what it perceived, waiting for it. */
const WAKE = (who: string, text: string, purpose?: string): Answer => calling("say", { to: `@character:${who}`, text, wait: true, ...(purpose !== undefined ? { for: purpose } : {}) });

test("memory-owed: a keeper's stretch that ends with a principal on stage holding what she perceived is reminded once, by name; it wakes her session to take it in, and its stretch ends", async () => {
  const b = await openTurnBed({ legacyAuthor: true, 
    off: ["rules/unsourced"],
    answers: [
      ...VOICED,
      SETTLE(),
      // The keeper settles; its stretch's end adds the reminder, and it does what the text asks: her session takes it in.
      { pieces: [{ text: "Settled." }] },
      WAKE(WREN, BRIEF, "take-in"),
      TAKING_IN,
      { pieces: [{ text: "Taken in." }] },
      { pieces: [{ text: "Done." }] },
      { pieces: [{ text: "Nothing more." }] },
    ],
  });
  beds.push(b);
  const turn = await play(b, "I ask whether the boat came.");
  expect(told(b, "were on stage this turn and hold perceptions the session that plays them has not taken in: Wren Hale.")).toBeGreaterThan(0);
  // Her line names the session that plays her.
  expect(toldLike(b, /- Wren Hale \(principal, played by @character:[^)\s]+\): 1 waiting, about \d+ tokens, the oldest of this turn\./)).toBeGreaterThan(0);
  // Every shipped rule in force passed the harness's check of what its text shows when the run began, the names an item of a list gives among them.
  expect(b.logged.filter((l) => l.message === "A rule cannot be used.")).toEqual([]);
  expect(fired(b, turn)).toContain("memory-owed");
  expect(fired(b, turn).filter((rule) => rule === "memory-owed")).toHaveLength(1);
  expect(wrenAt(b, turn).untaken).toEqual([]);
});

test("memory-late: what a principal still holds from an earlier turn is told the keeper as its next stretch starts; once her session takes it in, the turn after has nothing", async () => {
  const LATE = "hold perceptions of earlier turns the session that plays them has not taken in, the oldest from 1 turn(s) ago: Wren Hale.";
  const b = await openTurnBed({ legacyAuthor: true, 
    // Who has no perception of the second turn is not this test's: its reminders are off.
    off: ["rules/unsourced", "rules/perceptions-owed", "rules/perceptions-missing"],
    answers: [
      ...VOICED,
      SETTLE(),
      { pieces: [{ text: "Settled." }] },
      // The first stretch's reminder: the keeper holds her as only present, and ends.
      { pieces: [{ text: "She was only present; it waits." }] },
      { pieces: [{ text: "Nothing more." }] },
      // The second turn: the keeper's stretch starts with the late reminder, and her session takes them in.
      SETTLE("Wren takes in what waits."),
      WAKE(WREN, BRIEF, "take-in"),
      TAKING_IN,
      { pieces: [{ text: "Taken in." }] },
      { pieces: [{ text: "Done." }] },
      { pieces: [{ text: "<reply>Wren trims the wick.</reply>" }] },
      replying("The lamp turns."),
    ],
  });
  beds.push(b);
  const first = await play(b, "I ask whether the boat came.");
  expect(fired(b, first)).toContain("memory-owed");
  expect(told(b, LATE)).toBe(0);

  const second = await play(b, "I watch her work.");
  expect(fired(b, second)).toContain("memory-late");
  expect(told(b, LATE)).toBeGreaterThan(0);
  expect(toldLike(b, /- Wren Hale \(principal, played by @character:[^)\s]+\): 1 waiting, about \d+ tokens, the oldest of message /)).toBeGreaterThan(0);
  expect(wrenAt(b, second).untaken).toEqual([]);

  const third = await play(b, "I wait.");
  expect(fired(b, third)).toEqual([]);
});

test("memory-scene-end: a scene closed with a principal's perceptions waiting is told the keeper as its next stretch starts; it starts a job of her session, and the turn after has nothing", async () => {
  const ENDED = "A scene has closed, and these characters still hold perceptions of it that the session that plays them has not taken in: Wren Hale.";
  const others: Answer[] = [
    ...VOICED,
    calling("story_record", { operations: [{ op: "scene", close: true, summary: "The stranger asked after the boat." }] }),
    { pieces: [{ text: "Nothing more." }] },
    // The second turn: the keeper's stretch starts with the reminder, and it starts a job of her session.
    SETTLE("Wren's memory work, as the scene ended."),
    calling("tool_use", { name: "job_start", args: { agent: "character", plays: WREN, brief: BRIEF, for: "take-in" } }),
    { pieces: [{ text: "Started." }] },
    { pieces: [{ text: "<reply>The lamp turns.</reply>" }] },
    replying("The sea is loud."),
  ];
  const b = await openTurnBed({ legacyAuthor: true,  off: ["rules/unsourced"], answers: routed(others, [TAKING_IN, { pieces: [{ text: "Taken in." }] }]) });
  beds.push(b);
  const first = await play(b, "I ask whether the boat came.");
  // The scene closed in this turn and the keeper was not spoken to: nothing is reminded.
  expect(fired(b, first)).toEqual(["skills-due"]);

  const second = await play(b, "I go down the stairs.");
  expect(fired(b, second)).toContain("memory-scene-end");
  expect(told(b, ENDED)).toBeGreaterThan(0);
  expect(toldLike(b, /- Wren Hale \(principal, played by @character:[^)\s]+\): 1 waiting, about \d+ tokens, of Night watch\./)).toBeGreaterThan(0);
  await b.until("the job to end", async () => (await b.turns.harness.jobs.list({ user: USER, chat: CHAT })).jobs.find((j) => j.ended !== undefined));

  const third = await play(b, "I wait.");
  expect(fired(b, third)).toEqual([]);
  expect(wrenAt(b, third).untaken).toEqual([]);
});

test("dream-due: a principal who goes to sleep is reminded of once, as the keeper's stretch ends; it wakes his session, which dreams, and sleeping on brings nothing back", async () => {
  const DUE = "Since they last dreamed, these characters have slept or lived a long stretch: Bram.";
  const asleep = { operations: [{ op: "set", at: "bram", key: "activity", value: "sleep", source: "author" }] };
  const b = await openTurnBed({ legacyAuthor: true, 
    // Only the dream's reminder: Bram is on stage with nobody writing his perceptions of the later turns or taking in the first.
    off: ["rules/unsourced", "rules/memory-owed", "rules/memory-late", "rules/perceptions-owed", "rules/perceptions-missing"],
    answers: [
      calling("cast_update", { operations: [{ op: "cast", who: "Bram", as: "principal" }] }, "Bram closes up."),
      { pieces: [{ text: "<reply>Bram bars the door.</reply>" }, { call: "perceive", args: { perceptions: [{ who: "Bram", reach: "whole", content: "The last guest goes up the stairs." }] } }] },
      { pieces: [{ text: "Nothing more." }] },
      // He goes to bed, and the keeper settles: as its stretch ends the reminder fires, and it wakes his session to dream.
      { pieces: [{ text: "<intent>Bram sleeps.</intent><reply>Bram goes up to bed.</reply>" }, { call: "world_apply", args: asleep }] },
      SETTLE(),
      { pieces: [{ text: "Settled." }] },
      WAKE("Bram", "BRIEF-DREAM You sleep."),
      calling("dream", {}),
      { pieces: [{ text: "Slept." }] },
      { pieces: [{ text: "Done." }] },
      { pieces: [{ text: "Nothing more." }] },
      replying("The inn is quiet."),
    ],
  });
  beds.push(b);
  await playsWorld(b, world());
  const first = await play(b, "I sit by the fire.");
  expect(fired(b, first)).toEqual(["skills-due"]);
  const night = await play(b, "I watch him go up.");
  expect(fired(b, night).filter((rule) => rule === "dream-due")).toHaveLength(1);
  expect(told(b, DUE)).toBeGreaterThan(0);
  expect(told(b, "- Bram (principal): a sleep has begun since it first perceived anything; it has never dreamed.")).toBeGreaterThan(0);
  const third = await play(b, "I wait.");
  expect(fired(b, third)).toEqual([]);
});

test("the Cast page's press: the cast list and the Turn page's record say what waits, the press starts the job as his own with her agent playing her, briefed by the shipped part, and once the first turn begun after it ended is played both read it taken in", async () => {
  const author: Answer[] = [...VOICED, { pieces: [{ text: "Nothing more." }] }, replying("The lamp turns.")];
  const b = await openTurnBed({ legacyAuthor: true,  off: ["rules/unsourced", "rules/perceptions-owed"], answers: routed(author, [TAKING_IN, { pieces: [{ text: "Taken in." }] }]) });
  beds.push(b);
  const first = await play(b, "I ask whether the boat came.");
  // The Turn page's record of the first turn: her perception, and that her own agent has not taken it in.
  const record = async () => (await b.page<{ turns: { people: { name: string; perceptions: string[]; untaken: string[] }[] }[] }>("GET", `/api/v1/chats/${CHAT}/perceptions?turn=${first}`)).body.turns[0]?.people.find((p) => p.name === WREN);
  const before = await record();
  expect(before?.perceptions).toHaveLength(1);
  expect(before?.untaken).toEqual(before?.perceptions);

  // What waits is said with its size, as the chat counts tokens, and how many batches her agent would take it in as.
  const list = await b.page<{ characters: { name: string; waits: { perceptions: number; tokens?: number; batches?: number; dreamt: unknown } }[] }>("GET", `/api/v1/chats/${CHAT}/cast`);
  const waits = list.body.characters.find((c) => c.name === WREN)?.waits;
  expect(waits).toMatchObject({ perceptions: 1, batches: 1, dreamt: null });
  expect(waits?.tokens).toBeGreaterThan(0);
  const started = await b.page<{ jobs: { character: string; job: { agent: string; plays?: string; for?: string; startedBy: unknown } }[]; refused: unknown[] }>("POST", `/api/v1/chats/${CHAT}/jobs/take-in`, { characters: [WREN] });
  expect(started.status).toBe(200);
  // It names what it is started for (plan 3.2 §6.3): its use is counted under it, and the character's definition hands it what waits as work.
  expect(started.body.refused).toEqual([]);
  expect(started.body.jobs).toHaveLength(1);
  expect(started.body.jobs[0]).toMatchObject({ character: WREN, job: { agent: "character", plays: WREN, for: "take-in", startedBy: "user" } });
  await b.until("the job to end", async () => (await b.turns.harness.jobs.list({ user: USER, chat: CHAT })).jobs.find((j) => j.ended !== undefined && j.state === "done"));
  expect(told(b, "Take in what you have perceived and not yet taken in.")).toBeGreaterThan(0);

  const next = await play(b, "I wait.");
  expect(wrenAt(b, next)).toMatchObject({ memories: ["A stranger asked after the boat."], untaken: [] });
  expect(fired(b, next)).toEqual([]);
  const after = await b.page<{ characters: { name: string; waits: { perceptions: number } }[] }>("GET", `/api/v1/chats/${CHAT}/cast`);
  expect(after.body.characters.find((c) => c.name === WREN)?.waits.perceptions).toBe(0);
  expect((await record())?.untaken).toEqual([]);
});

test("switch off the perceptions rule and its memory reminders go with it: nothing is said at a run's end or in the next turn's briefing, though her perception still waits", async () => {
  const b = await openTurnBed({ legacyAuthor: true,  off: ["rules/unsourced", "rules/perceptions"], answers: [...VOICED, { pieces: [{ text: "Nothing more." }] }, replying("The lamp turns.")] });
  beds.push(b);
  const first = await play(b, "I ask whether the boat came.");
  const second = await play(b, "I wait.");
  expect([fired(b, first), fired(b, second)]).toEqual([["skills-due"], []]);
  expect(told(b, "the session that plays them has not taken in")).toBe(0);
  expect(wrenAt(b, second).untaken).toHaveLength(1);
});
