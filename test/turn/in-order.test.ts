// Putting a record in order (plan 3.2.2 §10.1, 4.24): one press of the owner's starts a job of the session that plays a character, for
// the purpose in-order, in which its agent takes in what it perceived and has not taken in, files each file an earlier build left with
// it, and settles its mind. A principal is played by its own session, a supporting character in a group by its group's, one job for the
// members named; a character no session plays (an extra, one not cast) is started nothing and answered why, and the press over all
// leaves it out. One such job of a session at a time; a character with nothing waiting is answered so. The code starts, briefs and
// counts; every change of the record is the agent's own, by its own tools. Played through the stand-in Lumiverse on the scripted
// model. Every name is invented.

import { afterEach, expect, test } from "bun:test";
import type { JsonObject } from "rp-harness/contract";
import type { Answer } from "rp-harness/testing/rig";
import { CastRecord, type CastWrite, chatLine, findCharacter, writeCast } from "../../src/cast";
import { importedFiles, isFiled } from "../../src/cast/imported";
import { untakenPerceptions } from "../../src/cast/memory";
import { castAt } from "../../src/cast/path";
import { dataOf, linesOf, TALK_OF_CHAT, talkOffer } from "../assistant/talk";
import { jobOps } from "../../src/turn/job-routes";
import { CHAT, CONNECTION, openTurnBed, PRESET, settledTurn, type TurnBed, USER } from "./bed";

const beds: TurnBed[] = [];
afterEach(async () => {
  for (const b of beds.splice(0)) await b.close();
});

const MARA = "Mara Venn";
const ASH = "Ash Corran";
const FEN = "Fen Hollis";
const OFF = ["rules/unsourced", "rules/perceptions-owed", "rules/memory-owed", "rules/memory-late", "rules/memory-scene-end"];

function calling(call: string, args: JsonObject, intent?: string): Answer {
  return { pieces: [...(intent !== undefined ? [{ text: `<intent>${intent}</intent>` }] : []), { call, args }] };
}

/** The Author's turn: Mara cast a principal, Ash a supporting character of The Lamp, Fen an extra; two things reached Mara, one each the others. */
const VOICED: Answer[] = [
  calling(
    "cast_update",
    {
      operations: [
        { op: "cast", who: MARA, as: "principal", line: "The keeper of the light." },
        { op: "cast", who: ASH, as: "supporting", group: "The Lamp", line: "Keeps the lamp's oil." },
        { op: "cast", who: FEN, as: "extra", line: "A fisher on the jetty." },
      ],
    },
    "Mara answers; I voice her.",
  ),
  {
    pieces: [
      { text: '<reply>Mara looks past you at the sea. "The boat is late."</reply>' },
      {
        call: "perceive",
        args: {
          perceptions: [
            { who: MARA, reach: "whole", content: "The stranger climbed the stairs." },
            { who: MARA, reach: "whole", content: "The stranger asked whether the boat came." },
            { who: ASH, reach: "whole", content: "The lamp guttered twice." },
            { who: FEN, reach: "whole", content: "A bell rang out past the bar." },
          ],
        },
      },
    ],
  },
  { pieces: [{ text: "Nothing more." }] },
];

/** Each call answered by whose it is: a group's session is briefed for its members, a character's agent holds `remember`, the Author does neither. */
function routed(author: Answer[], hers: Answer, theirs: Answer, calls: number): Answer[] {
  const route: Answer = (request) => {
    const answer = request.tools.some((t) => t.name === "remember") ? (sent(request).includes("members of your group") ? theirs : hers) : author.shift();
    if (answer === undefined) throw new Error("the Author's script has no answer left for this call");
    return typeof answer === "function" ? answer(request) : answer;
  };
  return Array.from({ length: calls }, () => route);
}

/** The text of everything a request carries. */
const sent = (request: { messages: readonly unknown[] }): string => JSON.stringify(request.messages);
/** The ids of the perceptions a request holds in full. */
const held = (text: string): string[] => [...new Set([...text.matchAll(/\[(p-[\w-]+)\]/g)].map((m) => m[1] as string))];
/** How many of its calls a request already holds the answers of. */
const answered = (request: { messages: readonly { role: string }[] }): number => request.messages.filter((m) => m.role === "toolResult").length;

async function play(b: TurnBed, said: string): Promise<string> {
  b.host.send(CHAT, said);
  const out = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
  expect(out.error).toBeNull();
  return (await settledTurn(b, out.generationId!)).id;
}

async function jobsDone(b: TurnBed, count: number): Promise<void> {
  await b.until(`${count} jobs to end`, async () => (await b.turns.harness.jobs.list({ user: USER, chat: CHAT })).jobs.filter((j) => j.ended !== undefined && j.state === "done").length >= count || null);
}

/** What the press answers: the jobs it started, and the characters it started none for, with why. */
type Pressed = { jobs: { character: string; job: { id: string } }[]; refused: { character: string; why: string }[] };
const press = async (b: TurnBed, body: JsonObject): Promise<Pressed> => (await b.page<Pressed>("POST", `/api/v1/chats/${CHAT}/jobs/take-in`, { for: "in-order", ...body })).body;

/** What waits on a character's record, as the Cast page lists it. */
type Waits = { perceptions: number; files: string[]; mind: { count: number; tokens?: number; whole: boolean }; played: boolean; inOrder: boolean };
const waitsOf = async (b: TurnBed, name: string): Promise<Waits | undefined> => (await b.page<{ characters: { name: string; waits: Waits }[] }>("GET", `/api/v1/chats/${CHAT}/cast`)).body.characters.find((c) => c.name === name)?.waits;

/** The data the Assistant's tool answered with. */
const dataOfTalk = (answer: Parameters<typeof dataOf>[0]): JsonObject => (dataOf(answer)[0] ?? {}) as JsonObject;

const idOf = (b: TurnBed, name: string): string => findCharacter(b.turns.store.db, USER, chatLine(b.turns.store.user(USER), CHAT), name)?.id ?? "";
const recordNow = (b: TurnBed): CastRecord => CastRecord.read(b.turns.store, USER, castAt(b.turns.store.user(USER), CHAT, null));

/** Two files an earlier build left with Mara, and a mind of forty things, twenty of them of what happened: written as a migration writes, of no turn. Their mind items' ids, past first. */
async function carried(b: TurnBed): Promise<{ past: string[]; live: string[] }> {
  const id = idOf(b, MARA);
  const file = (name: string, text: string): CastWrite => ({ character: id, part: "mind", item: `imported:${id}:${name}`, value: { kind: "imported", file: name, text, filed: false } });
  const KINDS = ["attention", "feeling", "belief", "want", "plan", "hiding"];
  const things: CastWrite[] = Array.from({ length: 40 }, (_, i) => ({
    character: id,
    part: "mind",
    item: null,
    value: { kind: KINDS[i % KINDS.length] as string, text: i < 20 ? `Yesterday the ferry ran late, time ${i + 1}.` : `The lamp needs oil before the storm, thought ${i + 1}.` },
  }));
  const rows = await b.app.writes.run(() =>
    writeCast(b.turns.store, { user: USER, turn: null, chat: CHAT, by: "migration", agent: null, job: null, at: null, now: Date.now() }, [file("core.md", "# Mara\nKeeps the light. Lost her brother to the bar ten winters back."), file("now.md", "Waiting on the late boat."), ...things]),
  );
  const minds = rows.filter((r) => r.part === "mind" && !r.item.startsWith("imported:")).map((r) => r.item);
  return { past: minds.slice(0, 20), live: minds.slice(20) };
}

test("Put in order: her own agent takes in what waits, files both files, and settles a mind of forty, half of it of the past; a second press while it works starts nothing; after it, nothing waits", async () => {
  const release = Promise.withResolvers<void>();
  let mind: { past: string[]; live: string[] } = { past: [], live: [] };
  const firsts: string[] = [];
  const hers: Answer = async (request) => {
    const text = sent(request);
    switch (answered(request)) {
      case 0:
        firsts.push(text);
        // Her agent holds its first call until the test lets it go: the job is at work all the while.
        await release.promise;
        return { pieces: [{ call: "remember", args: { memories: [{ text: "A stranger came up the stairs and asked after the boat.", gist: "A stranger asked after the boat.", weight: 2, from: held(text), source: "character" }] } }] };
      case 1:
        return { pieces: [{ call: "self_read", args: { part: "imported", name: "core.md" } }] };
      case 2:
        return { pieces: [{ call: "remember", args: { memories: [{ text: "My brother was lost on the bar, ten winters back.", gist: "My brother was lost on the bar.", weight: 4, when: "ten years ago", source: "character" }] as JsonObject[], filed: ["core.md"] } }] };
      case 3:
        return { pieces: [{ call: "self_read", args: { part: "imported", name: "now.md" } }] };
      case 4:
        return { pieces: [{ call: "remember", args: { filed: ["now.md"] } }] };
      case 5:
        return { pieces: [{ call: "remember", args: { memories: mind.past.map((_, i) => ({ text: `The ferry ran late yesterday, time ${i + 1}.`, gist: `The ferry ran late, ${i + 1}.`, weight: 1, when: "yesterday", source: "character" })) } }] };
      case 6:
        return { pieces: [{ call: "mind_set", args: { entries: mind.past.map((id) => ({ id, drop: true, why: "It happened; it is a memory now." })) } }] };
      default:
        return { pieces: [{ text: "Took in 2 perceptions; filed core.md and now.md; made 22 memories; took 20 things off my mind, 20 are left." }] };
    }
  };
  const b = await openTurnBed({ legacyAuthor: true, off: OFF, answers: routed([...VOICED], hers, { pieces: [{ text: "Done." }] }, 40) });
  beds.push(b);
  await play(b, "I ask whether the boat came.");
  mind = await carried(b);
  expect(await waitsOf(b, MARA)).toMatchObject({ perceptions: 2, files: ["core.md", "now.md"], mind: { count: 40 }, played: true, inOrder: true });

  const first = await press(b, { characters: [MARA] });
  expect(first.refused).toEqual([]);
  expect(first.jobs.map((j) => j.character)).toEqual([MARA]);
  const job = first.jobs[0]?.job.id ?? "";
  const started = await b.turns.harness.jobs.get(USER, job);
  expect([started?.agent, started?.plays, started?.for, started?.brief]).toEqual([
    "character",
    MARA,
    "in-order",
    "Put your record in order, as your instructions on it say, in their order: take in what waits; file what you carried from an older telling, a file at a time, and mark each filed; then settle your mind. There is no scene to act in. End with what you did, in a line or two.",
  ]);

  // While it works, a second press starts no second job, naming the one at work.
  await b.until("her agent's first call", () => firsts.length > 0 || null);
  expect(await press(b, { characters: [MARA] })).toEqual({ jobs: [], refused: [{ character: MARA, why: `${MARA}'s record is being put in order already in job ${job}, so no second job was started.` }] });
  // She is handed what waits, the files by name, and every thing on her mind whole with its id.
  const given = firsts[0] as string;
  expect(held(given)).toHaveLength(2);
  for (const name of ["core.md", "now.md"]) expect(given).toContain(name);
  for (const id of [...mind.past, ...mind.live]) expect(given).toContain(id);

  release.resolve();
  await jobsDone(b, 1);
  const record = recordNow(b);
  const id = idOf(b, MARA);
  expect(untakenPerceptions(record, id)).toEqual([]);
  expect(importedFiles(record, id).map((f) => [f.fields.file, isFiled(f)])).toEqual([
    ["core.md", true],
    ["now.md", true],
  ]);
  expect(record.of(id, "mind").filter((m) => m.fields.kind !== "imported").map((m) => m.id)).toEqual(mind.live);
  expect(record.of(id, "memory")).toHaveLength(22);
  expect(await waitsOf(b, MARA)).toMatchObject({ perceptions: 0, files: [], mind: { count: 20, whole: true }, inOrder: false });
  // With nothing waiting, a press starts nothing and says so.
  expect(await press(b, { characters: [MARA] })).toEqual({ jobs: [], refused: [{ character: MARA, why: `Nothing waits for ${MARA}: every perception is taken in, no carried file is unfiled, and its mind is shown to it whole. No job was started.` }] });
});

test("Put every record in order starts a job for each character a session plays with something waiting: a principal's own, and its group's for a supporting member, briefed with the member's name; an extra is left out, and named alone it is answered why", async () => {
  const b = await openTurnBed({ legacyAuthor: true, off: OFF, answers: routed([...VOICED], { pieces: [{ text: "Done." }] }, { pieces: [{ text: "Done." }] }, 40) });
  beds.push(b);
  await play(b, "I ask whether the boat came.");
  expect(await waitsOf(b, FEN)).toMatchObject({ perceptions: 1, played: false, inOrder: false });

  // The Assistant's tool, with all: what the page's press over all does.
  const offer = await talkOffer(b, TALK_OF_CHAT);
  expect(linesOf(await offer.call("cast_put_in_order", {}))).toEqual(["Nothing was started: give characters, the names or ids of the characters whose records to put in order, or all true for every character with something waiting."]);
  const all = await offer.call("cast_put_in_order", { all: true });
  expect(linesOf(all)).toEqual(["2 jobs are started in which characters put their records in order."]);
  expect((dataOfTalk(all).started as { character: string }[]).map((j) => j.character)).toEqual([MARA, ASH]);
  expect(dataOfTalk(all).refused).toEqual([]);
  await jobsDone(b, 2);
  const jobs = (await b.turns.harness.jobs.list({ user: USER, chat: CHAT })).jobs;
  const theirs = jobs.find((j) => j.agent === "ensemble");
  expect([theirs?.plays, theirs?.for, theirs?.brief]).toEqual([
    "the-lamp",
    "in-order",
    `Put the records of these members of your group in order: ${ASH}. Do it one member at a time, each as your instructions on it say, in their order: take in what waits for them; file what they carried from an older telling, a file at a time, and mark each filed; then settle their mind. There is no scene to act in. End with what you did for each, in a line or two.`,
  ]);
  expect(jobs.find((j) => j.agent === "character")?.plays).toBe(MARA);
  // Ash's record is his group's session's to keep: no session of his own is made.
  expect((await b.turns.harness.sessions.standing(USER, CHAT)).map((s) => s.key).sort()).toEqual([`character:${idOf(b, MARA)}`, "ensemble:the-lamp"]);

  // An extra named alone is started nothing: no session plays it.
  expect(await press(b, { characters: [FEN] })).toEqual({ jobs: [], refused: [{ character: FEN, why: `No session plays ${FEN} on this path (cast as extra), and a record is put in order by the agent that plays the character. Cast ${FEN} as a principal or as a supporting character first. No job was started.` }] });
  expect(linesOf(await offer.call("cast_put_in_order", { characters: [FEN] }))).toEqual(["No job was started; the data says why for each character."]);
});

test("with nothing waiting for any character a session plays, the Assistant's tool over all starts nothing and says so; an extra's perception is no one's to put in order", async () => {
  const cast: Answer[] = [
    calling("cast_update", { operations: [{ op: "cast", who: FEN, as: "extra", line: "A fisher on the jetty." }] }, "Fen is about."),
    { pieces: [{ text: "<reply>Fen mends a net.</reply>" }, { call: "perceive", args: { perceptions: [{ who: FEN, reach: "whole", content: "A bell rang out past the bar." }] } }] },
    { pieces: [{ text: "Nothing more." }] },
  ];
  const b = await openTurnBed({ legacyAuthor: true, off: OFF, answers: routed(cast, { pieces: [{ text: "Done." }] }, { pieces: [{ text: "Done." }] }, 10) });
  beds.push(b);
  await play(b, "I watch the jetty.");
  const offer = await talkOffer(b, TALK_OF_CHAT);
  const none = await offer.call("cast_put_in_order", { all: true });
  expect(linesOf(none)).toEqual(["No job was started; nothing waits for any character."]);
  expect((await b.turns.harness.jobs.list({ user: USER, chat: CHAT })).jobs).toEqual([]);
});

const CORRAN = "Corran";

/** The Author's turn: Mara a principal; Ash Corran and Corran, his father, of The Lamp; one thing reached each. */
const LAMP: Answer[] = [
  calling(
    "cast_update",
    {
      operations: [
        { op: "cast", who: MARA, as: "principal", line: "The keeper of the light." },
        { op: "cast", who: ASH, as: "supporting", group: "The Lamp", line: "Keeps the lamp's oil." },
        { op: "cast", who: CORRAN, as: "supporting", group: "The Lamp", line: "Ash's father." },
      ],
    },
    "Cast.",
  ),
  {
    pieces: [
      { text: "<reply>The boat is late.</reply>" },
      {
        call: "perceive",
        args: {
          perceptions: [
            { who: MARA, reach: "whole", content: "The stranger climbed the stairs." },
            { who: ASH, reach: "whole", content: "The lamp guttered twice." },
            { who: CORRAN, reach: "whole", content: "A gull struck the glass." },
          ],
        },
      },
    ],
  },
  { pieces: [{ text: "Nothing more." }] },
];

test("two presses at once start one job of a session for a record and answer the other that it is under way; a group's job is for the members it was started for alone, which no reader counts as waiting while it works, and the group's other members are started beside it", async () => {
  const release = Promise.withResolvers<void>();
  const theirs: string[] = [];
  const held: Answer = async (request) => {
    if (sent(request).includes("members of your group")) theirs.push(sent(request));
    await release.promise;
    return { pieces: [{ text: "Done." }] };
  };
  const b = await openTurnBed({ legacyAuthor: true, off: OFF, answers: routed([...LAMP], held, held, 40) });
  beds.push(b);
  await play(b, "I ask whether the boat came.");

  // Two presses for Mara at the same moment, and two for Ash: one job each, the other answered that it is under way.
  const presses = await Promise.all([press(b, { characters: [MARA] }), press(b, { characters: [MARA] }), press(b, { characters: [ASH] }), press(b, { characters: [ASH] })]);
  expect(presses.map((p) => [p.jobs.map((j) => j.character), p.refused.map((r) => r.why.replace(/job [\w-]+/, "job J"))])).toEqual([
    [[MARA], []],
    [[], [`${MARA}'s record is being put in order already in job J, so no second job was started.`]],
    [[ASH], []],
    [[], [`${ASH}'s record is being put in order already in job J, so no second job was started.`]],
  ]);

  // Ash's job is for Ash alone: it is handed what reached him and nothing of Corran's, whose name is a part of his.
  await b.until("the group's session to be called", () => theirs.length > 0 || null);
  expect(theirs[0]).toContain("The lamp guttered twice.");
  expect(theirs[0]).not.toContain("A gull struck the glass.");
  // What a job has in hand waits for no one: the page and cast_query count alike; Corran's perception still waits.
  expect([(await waitsOf(b, MARA))?.perceptions, (await waitsOf(b, ASH))?.perceptions, (await waitsOf(b, CORRAN))?.perceptions]).toEqual([0, 0, 1]);
  const offer = await talkOffer(b, TALK_OF_CHAT);
  const asked = async (who: string): Promise<JsonObject> => (dataOf(await offer.call("cast_query", { who }))[0] as JsonObject).waits as JsonObject;
  expect([(await asked(ASH)).perceptions, (await asked(CORRAN)).perceptions]).toEqual([0, 1]);
  // Over all, while the two jobs work: Corran alone, in a job of the group's session of his own beside Ash's.
  const all = await press(b, { all: true });
  expect([all.jobs.map((j) => j.character), all.refused]).toEqual([[CORRAN], []]);
  const ofGroup = (await b.turns.harness.jobs.list({ user: USER, chat: CHAT })).jobs.filter((j) => j.agent === "ensemble");
  expect(ofGroup.map((j) => j.brief.includes(`group in order: ${CORRAN}.`))).toEqual(expect.arrayContaining([true, false]));
  expect(ofGroup).toHaveLength(2);

  release.resolve();
  await b.until("every job to end", async () => (await b.turns.harness.jobs.list({ user: USER, chat: CHAT })).jobs.every((j) => j.ended !== undefined) || null);
});

test("a large mind that is all live waits once: after its record was put in order it is counted again only where something on it was written since; named, it can always be put in order", async () => {
  const b = await openTurnBed({ legacyAuthor: true, off: OFF, global: "cast:\n  mindTokens: 40\n", answers: routed([calling("cast_update", { operations: [{ op: "cast", who: MARA, as: "principal" }] }, "Cast."), { pieces: [{ text: "<reply>Mara trims the wick.</reply>" }] }, { pieces: [{ text: "Nothing more." }] }], { pieces: [{ text: "All of it is live." }] }, { pieces: [{ text: "Done." }] }, 20) });
  beds.push(b);
  await play(b, "I wait.");
  const id = idOf(b, MARA);
  const think = async (text: string): Promise<void> => {
    await b.app.writes.run(() => writeCast(b.turns.store, { user: USER, turn: null, chat: CHAT, by: "player", agent: null, job: null, at: null, now: b.turns.env.clock.now() }, [{ character: id, part: "mind", item: null, value: { kind: "want", text } }]));
  };
  for (const n of [1, 2, 3, 4]) await think(`The lamp must be kept burning through the storm, every hour of it, night ${n}.`);
  expect(await waitsOf(b, MARA)).toMatchObject({ mind: { whole: false, grown: true }, inOrder: true });

  const first = await press(b, { all: true });
  expect(first.jobs.map((j) => j.character)).toEqual([MARA]);
  await jobsDone(b, 1);
  // Its agent found all of it live and left it: it is counted no more, and over all nothing is started.
  expect(await waitsOf(b, MARA)).toMatchObject({ mind: { whole: false, grown: false }, inOrder: false });
  expect(await press(b, { all: true })).toEqual({ jobs: [], refused: [] });
  // Named, it is put in order all the same: its mind is still more than is shown whole.
  const named = await press(b, { characters: [MARA] });
  expect(named.jobs.map((j) => j.character)).toEqual([MARA]);
  await jobsDone(b, 2);
  // One thing set on it since: it is counted again.
  await think("The relief keeper is late.");
  expect(await waitsOf(b, MARA)).toMatchObject({ mind: { grown: true }, inOrder: true });
  expect((await press(b, { all: true })).jobs.map((j) => j.character)).toEqual([MARA]);
});

test("a chat the store does not hold answers each name as the cast's own words do", async () => {
  const b = await openTurnBed({ legacyAuthor: true, off: OFF, answers: [] });
  beds.push(b);
  const ops = jobOps({ turns: b.turns, shared: () => ({}) as never });
  const nowhere = { jobs: [], refused: [{ character: MARA, why: `There is no ${MARA} in the cast.` }] };
  expect(await ops.inOrder(USER, "chat-nowhere", [MARA], false)).toEqual(nowhere);
  expect(await ops.takeIn(USER, "chat-nowhere", [MARA])).toEqual(nowhere);
});

test("one job on a character's record at a time, whichever work: a press of either kind while a job of the other goes on for it starts nothing, and says which job has it", async () => {
  const release = Promise.withResolvers<void>();
  const held: Answer = async () => {
    await release.promise;
    return { pieces: [{ text: "Done." }] };
  };
  const b = await openTurnBed({ legacyAuthor: true, off: OFF, answers: routed([...VOICED], held, held, 40) });
  beds.push(b);
  await play(b, "I ask whether the boat came.");
  const takeIn = async (characters: string[]): Promise<Pressed> => (await b.page<Pressed>("POST", `/api/v1/chats/${CHAT}/jobs/take-in`, { characters })).body;

  const ordering = await press(b, { characters: [MARA] });
  const job = ordering.jobs[0]?.job.id ?? "";
  expect(await takeIn([MARA])).toEqual({ jobs: [], refused: [{ character: MARA, why: `${MARA}'s record is being put in order already in job ${job}, so no second job was started.` }] });

  const taking = await takeIn([ASH]);
  const other = taking.jobs[0]?.job.id ?? "";
  expect(await press(b, { characters: [ASH] })).toEqual({ jobs: [], refused: [{ character: ASH, why: `What ${ASH} has perceived is being taken in already in job ${other}, which has what waits in hand, so no second job was started.` }] });
  release.resolve();
  await b.until("every job to end", async () => (await b.turns.harness.jobs.list({ user: USER, chat: CHAT })).jobs.every((j) => j.ended !== undefined) || null);
});

const WICK = "Wick Dorran";
const QUILL = "Quill Marsh";

test("who plays whom, for the five castings: a principal and a supporting character in no group by their own sessions, a member by its group's; the take-in press and all cover the one in no group through its own; an extra and one not cast no session plays", async () => {
  const cast: Answer[] = [
    calling(
      "cast_update",
      {
        operations: [
          { op: "cast", who: MARA, as: "principal", line: "The keeper of the light." },
          { op: "cast", who: ASH, as: "supporting", group: "The Lamp", line: "Keeps the lamp's oil." },
          { op: "cast", who: WICK, as: "supporting", line: "Rows the mail boat." },
          { op: "cast", who: FEN, as: "extra", line: "A fisher on the jetty." },
        ],
      },
      "Cast.",
    ),
    { pieces: [{ text: "<reply>The boat is late.</reply>" }, { call: "perceive", args: { perceptions: [MARA, ASH, WICK, FEN, QUILL].map((who) => ({ who, reach: "whole", content: `${who} hears the bell.` })) } }] },
    { pieces: [{ text: "Nothing more." }] },
  ];
  const b = await openTurnBed({ legacyAuthor: true, off: OFF, answers: routed(cast, { pieces: [{ text: "Done." }] }, { pieces: [{ text: "Done." }] }, 40) });
  beds.push(b);
  await play(b, "I ask whether the boat came.");
  const flags = async (name: string) => {
    const w = (await waitsOf(b, name)) as (Waits & { own: boolean }) | undefined;
    return [w?.played, w?.own];
  };
  expect(await Promise.all([MARA, ASH, WICK, FEN, QUILL].map(flags))).toEqual([
    [true, true],
    [true, false],
    [true, true],
    [false, false],
    [false, false],
  ]);

  // The take-in press for the one in no group starts a job of its own session, playing it.
  const took = (await b.page<Pressed>("POST", `/api/v1/chats/${CHAT}/jobs/take-in`, { characters: [WICK] })).body;
  expect([took.jobs.map((j) => j.character), took.refused]).toEqual([[WICK], []]);
  await jobsDone(b, 1);
  const [first] = (await b.turns.harness.jobs.list({ user: USER, chat: CHAT })).jobs;
  expect([first?.agent, first?.plays, first?.for]).toEqual(["character", WICK, "take-in"]);

  // All: a job for each character a session plays with something waiting, his among them through his own session.
  const offer = await talkOffer(b, TALK_OF_CHAT);
  const all = await offer.call("cast_put_in_order", { all: true });
  expect((dataOfTalk(all).started as { character: string }[]).map((j) => j.character)).toEqual([MARA, ASH, WICK]);
  await jobsDone(b, 4);
  const jobs = (await b.turns.harness.jobs.list({ user: USER, chat: CHAT })).jobs.filter((j) => j.for === "in-order");
  expect(jobs.map((j) => [j.agent, j.plays]).sort()).toEqual([
    ["character", MARA],
    ["character", WICK],
    ["ensemble", "the-lamp"],
  ]);
  expect((await b.turns.harness.sessions.standing(USER, CHAT)).map((s) => s.key).sort()).toEqual([`character:${idOf(b, MARA)}`, `character:${idOf(b, WICK)}`, "ensemble:the-lamp"].sort());

  // An extra and one not cast: no session plays them, and Put in order is refused for each.
  const refused = await press(b, { characters: [FEN, QUILL] });
  expect(refused.jobs).toEqual([]);
  expect(refused.refused.map((r) => [r.character, r.why.startsWith(`No session plays ${r.character} on this path (`)])).toEqual([
    [FEN, true],
    [QUILL, true],
  ]);
}, 60_000);
