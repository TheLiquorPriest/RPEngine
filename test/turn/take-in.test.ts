// Taking in a backlog (plan 3.2 §6.5): a character that holds more than one batch of perceptions it has not taken in (the setting
// `cast.takeInTokens`) is started `for: take-in` and given the batches by name, none of the perceptions; it hands each batch to an
// instance of itself with `task`, each instance is given its own batch and no other and writes that batch's memories, and the
// character settles its mind once, from what they report. No perception is taken in twice, and none is left. Where everything fits
// one batch the character is given the perceptions whole and takes them in itself. An agent that plays a character hands an instance
// only what is its character's own: the story record it names is not given. The Cast page's press starts one job for each character
// the cast holds, however its name is written, and none while a take-in of that character is at work already, whose job has what
// waits in hand; a job of its own agent for anything else does not hold the press back. A character definition of the user's own that
// holds no `self_read` is handed what waits whole, as before there were sizes. Played through the stand-in Lumiverse on the scripted
// model. Every name is invented.

import { afterEach, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AgentRef, JsonObject } from "rp-harness/contract";
import { type Answer, gate } from "rp-harness/testing/rig";
import { CastRecord, chatLine, findCharacter } from "../../src/cast";
import { addCharacter, type CastWrite, castingItemId, writeCast } from "../../src/cast/record";
import { Lines, SHIPPED_GUIDANCE } from "../../src/iface/texts";
import { untakenPerceptions } from "../../src/cast/memory";
import { castAt } from "../../src/cast/path";
import { NO_SESSION } from "../../src/turn/turns";
import { acceptWholeFiles, CHAT, CONNECTION, openTurnBed, PRESET, settledTurn, type TurnBed, USER } from "./bed";

const beds: TurnBed[] = [];
afterEach(async () => {
  for (const b of beds.splice(0)) await b.close();
});

const WREN = "Wren Hale";
/** Five things that reached her in one turn, each a line long. */
const REACHED = ["The stranger climbed the stairs.", "The stranger asked whether the boat came.", "The lamp guttered twice.", "A bell rang out past the bar.", "The stranger left without his coat."];

function calling(call: string, args: JsonObject, intent?: string): Answer {
  return { pieces: [...(intent !== undefined ? [{ text: `<intent>${intent}</intent>` }] : []), { call, args }] };
}

/** The Author's turn: Wren cast a principal, on stage, and five perceptions of hers written with the reply. */
const VOICED: Answer[] = [
  calling("cast_update", { operations: [{ op: "cast", who: WREN, as: "principal", line: "The keeper of the light." }] }, "Wren answers; I voice her."),
  calling("story_record", { operations: [{ op: "scene", new: true, title: "Night watch", place: "the lamp room", who: [WREN] }] }),
  { pieces: [{ text: '<reply>Wren looks past you at the sea. "The boat is late."</reply>' }, { call: "perceive", args: { perceptions: REACHED.map((content) => ({ who: WREN, reach: "whole", content })) } }] },
  { pieces: [{ text: "Nothing more." }] },
];

/** Each call answered by whose it is: a character's agent holds `remember`, the Author does not. */
function routed(author: Answer[], hers: Answer, calls: number): Answer[] {
  const route: Answer = (request) => {
    if (request.tools.some((t) => t.name === "remember")) return typeof hers === "function" ? hers(request) : hers;
    const next = author.shift();
    if (next === undefined) throw new Error("the Author's script has no answer left for this call");
    return typeof next === "function" ? next(request) : next;
  };
  return Array.from({ length: calls }, () => route);
}

async function play(b: TurnBed, said: string): Promise<string> {
  b.host.send(CHAT, said);
  const out = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
  expect(out.error).toBeNull();
  return (await settledTurn(b, out.generationId!)).id;
}

/** Wren's record at the chat's newest turn: her memories' gists, her beliefs, and the perceptions she holds and has not taken in. */
function wrenNow(b: TurnBed): { memories: unknown[]; from: string[]; beliefs: unknown[]; untaken: string[]; given: string[] } {
  const u = b.turns.store.user(USER);
  const record = CastRecord.read(b.turns.store, USER, castAt(u, CHAT, null));
  const wren = findCharacter(b.turns.store.db, USER, chatLine(u, CHAT), WREN)!;
  const memories = record.of(wren.id, "memory");
  return {
    memories: memories.map((m) => m.fields.gist),
    from: memories.flatMap((m) => (Array.isArray(m.fields.from) ? (m.fields.from as string[]) : [])),
    beliefs: record.of(wren.id, "mind").filter((m) => m.fields.kind === "belief").map((m) => m.fields.text),
    untaken: untakenPerceptions(record, wren.id).map((p) => p.id),
    given: record.of(wren.id, "perception").map((p) => p.id),
  };
}

/** The text of everything a request carries. */
const sent = (request: { messages: readonly unknown[] }): string => JSON.stringify(request.messages);
/** The ids of the perceptions a request holds in full. */
const held = (text: string): string[] => [...text.matchAll(/\[(p-[\w-]+)\]/g)].map((m) => m[1] as string);
/** The batches a plan lists, by the name that opens each: a range from one id to another (the instructions' own example names none). */
const listed = (text: string): string[] => [...text.matchAll(/cast:self\((unprocessed-perceptions\[p-[\w-]+\.\.p-[\w-]+\])\)/g)].map((m) => m[1] as string);

async function jobDone(b: TurnBed): Promise<void> {
  await b.until("the job to end", async () => (await b.turns.harness.jobs.list({ user: USER, chat: CHAT })).jobs.find((j) => j.ended !== undefined && j.state === "done"));
}

test("a backlog larger than one batch: her agent is given the batches by name and none of the perceptions, hands each to an instance of itself, each instance takes in its own batch and no other, and she settles her mind once", async () => {
  const requests: { kind: "lead" | "piece" | "settle"; text: string }[] = [];
  let settled = 0;
  const hers: Answer = (request) => {
    const text = sent(request);
    const answered = request.messages.some((m) => m.role === "toolResult");
    // An instance starts from the brief that names its batch; the character's own later requests hold those briefs too, as its call's arguments.
    const batch = /BATCH (unprocessed-perceptions\[[^\]]+\])/.exec(JSON.stringify(request.messages[1] ?? ""))?.[1];
    if (batch !== undefined) {
      // An instance: it writes one memory from the perceptions of its batch, then reports the memory by its id and gist.
      if (answered) return { pieces: [{ text: `Wrote ${/\bmem-\d+\b/.exec(text)?.[0] ?? "no memory"}: what reached me in ${batch}.` }] };
      requests.push({ kind: "piece", text });
      const ids = held(text);
      return { pieces: [{ call: "remember", args: { memories: [{ text: `What reached me in ${batch}.`, gist: `Gist of ${ids.join("+")}`, weight: 2, from: ids, source: "character" }] } }] };
    }
    if (!answered) {
      // The character itself, started for the purpose: a piece for each batch the plan lists, all in one call.
      requests.push({ kind: "lead", text });
      // It also names the story's brief, the Author's own view of the story, which is not a character's to hand on.
      return { pieces: [{ call: "task", args: { pieces: listed(text).map((view) => ({ brief: `BATCH ${view} Take in this batch.`, for: "batch", attach: [`cast:self(${view})`, "story:brief"] })) } }] };
    }
    if (settled === 0) {
      settled += 1;
      requests.push({ kind: "settle", text });
      // She settles from what the instances report: a memory one of them wrote, named by its id.
      return { pieces: [{ call: "mind_set", args: { entries: [{ kind: "belief", text: "The stranger will come back for his coat.", from: [/\bmem-\d+\b/.exec(text)?.[0] ?? "none"], source: "character" }] } }] };
    }
    return { pieces: [{ text: "Taken in." }] };
  };
  const b = await openTurnBed({
    legacyAuthor: true,
    off: ["rules/unsourced", "rules/perceptions-owed", "rules/memory-owed", "rules/memory-late", "rules/memory-scene-end"],
    // A batch holds two of her perceptions at most.
    global: "cast:\n  takeInTokens: 24\n",
    answers: routed([...VOICED], hers, 40),
  });
  beds.push(b);
  await play(b, "I ask whether the boat came.");
  const before = wrenNow(b);
  expect(before.untaken).toHaveLength(REACHED.length);

  // The Cast page says how large what waits is, and in how many batches her agent takes it in.
  const list = await b.page<{ characters: { name: string; waits: { perceptions: number; tokens?: number; batches?: number } }[] }>("GET", `/api/v1/chats/${CHAT}/cast`);
  const waits = list.body.characters.find((c) => c.name === WREN)?.waits;
  expect(waits?.perceptions).toBe(REACHED.length);
  expect(waits?.batches).toBeGreaterThan(1);

  const started = await b.page<{ jobs: unknown[]; refused: unknown[] }>("POST", `/api/v1/chats/${CHAT}/jobs/take-in`, { characters: [WREN] });
  expect(started.body).toMatchObject({ refused: [] });
  expect(started.body.jobs).toHaveLength(1);
  await jobDone(b);

  // She was given the plan: every batch by its name with its size, and not one perception in full.
  const lead = requests.find((r) => r.kind === "lead")!;
  const batches = listed(lead.text);
  expect(batches).toHaveLength(waits?.batches as number);
  expect(lead.text).toContain(`${REACHED.length} perceptions, about`);
  expect(held(lead.text)).toEqual([]);
  for (const content of REACHED) expect(lead.text).not.toContain(content);

  // Each instance was given its own batch whole and nothing of another's, and between them every perception once.
  const pieces = requests.filter((r) => r.kind === "piece");
  expect(pieces).toHaveLength(batches.length);
  const given = pieces.map((p) => held(p.text));
  expect(given.flat().sort()).toEqual([...before.untaken].sort());
  expect(new Set(given.flat()).size).toBe(given.flat().length);
  // What an instance is handed is its character's own: the batch its start named is given under its name, the story's brief is not, and she is told so.
  for (const piece of pieces) {
    expect(piece.text).toContain("### cast:self(unprocessed-perceptions[");
    expect(piece.text).not.toContain("### story:brief");
  }
  expect(requests.find((r) => r.kind === "settle")?.text).toContain("was not given story:brief");

  // Every perception is taken in, each named by one memory and no more; and her mind was settled once, by her.
  const after = wrenNow(b);
  expect(after.untaken).toEqual([]);
  expect(after.memories).toHaveLength(batches.length);
  expect([...after.from].sort()).toEqual([...before.untaken].sort());
  expect(after.beliefs).toEqual(["The stranger will come back for his coat."]);
  expect(requests.filter((r) => r.kind === "settle")).toHaveLength(1);
});

test("what fits one batch is given whole, and she takes it in herself", async () => {
  const seen: string[] = [];
  const hers: Answer = (request) => {
    const text = sent(request);
    if (request.messages.some((m) => m.role === "toolResult")) return { pieces: [{ text: "Taken in." }] };
    seen.push(text);
    return { pieces: [{ call: "remember", args: { memories: [{ text: "A stranger came and went in the storm.", gist: "A stranger came and went.", weight: 2, from: held(text), source: "character" }] } }] };
  };
  const b = await openTurnBed({ legacyAuthor: true, off: ["rules/unsourced", "rules/perceptions-owed", "rules/memory-owed", "rules/memory-late", "rules/memory-scene-end"], answers: routed([...VOICED], hers, 20) });
  beds.push(b);
  await play(b, "I ask whether the boat came.");
  await b.page("POST", `/api/v1/chats/${CHAT}/jobs/take-in`, { characters: [WREN] });
  await jobDone(b);

  expect(seen).toHaveLength(1);
  expect(seen[0]).toContain(`${REACHED.length} perceptions, about`);
  expect(seen[0]).toContain("in full below");
  for (const content of REACHED) expect(seen[0]).toContain(content);
  expect(listed(seen[0] as string)).toEqual([]);
  expect(wrenNow(b)).toMatchObject({ untaken: [], memories: ["A stranger came and went."] });
});

/** What the take-in press answers: the jobs it started, and the characters it started none for, with why. */
type Pressed = { jobs: { character: string; job: { id: string } }[]; refused: { character: string; why: string }[] };

test("the press starts one job for each character the cast holds, however its name is written; a name it does not hold, and a character whose own agent is at work already, are answered with why; the Cast page counts none of what that job has in hand", async () => {
  const release = Promise.withResolvers<void>();
  let starts = 0;
  const hers: Answer = async (request) => {
    const text = sent(request);
    if (request.messages.some((m) => m.role === "toolResult")) return { pieces: [{ text: "Taken in." }] };
    // Her agent holds its first call until the test lets it go: the job is at work all the while.
    starts += 1;
    await release.promise;
    return { pieces: [{ call: "remember", args: { memories: [{ text: "A stranger came and went in the storm.", gist: "A stranger came and went.", weight: 2, from: held(text), source: "character" }] } }] };
  };
  const b = await openTurnBed({ legacyAuthor: true, off: ["rules/unsourced", "rules/perceptions-owed", "rules/memory-owed", "rules/memory-late", "rules/memory-scene-end"], answers: routed([...VOICED], hers, 20) });
  beds.push(b);
  await play(b, "I ask whether the boat came.");
  const waits = async (): Promise<number | undefined> => (await b.page<{ characters: { name: string; waits: { perceptions: number } }[] }>("GET", `/api/v1/chats/${CHAT}/cast`)).body.characters.find((c) => c.name === WREN)?.waits.perceptions;
  const press = async (characters: string[]): Promise<Pressed> => (await b.page<Pressed>("POST", `/api/v1/chats/${CHAT}/jobs/take-in`, { characters })).body;
  expect(await waits()).toBe(REACHED.length);

  // A name the cast does not hold starts nothing, and is answered so in the cast's words.
  expect(await press(["Nobody Here"])).toEqual({ jobs: [], refused: [{ character: "Nobody Here", why: "There is no Nobody Here in the cast." }] });
  const answers = Lines.parse(readFileSync(join(SHIPPED_GUIDANCE, ".prompts", "cast-answers.md"), "utf8"), "cast-answers.md");
  await b.app.writes.run((db) => {
    addCharacter(db, USER, CHAT, "Lark", 1);
    const extra = addCharacter(db, USER, CHAT, "Mica", 1);
    writeCast(b.turns.store, { user: USER, chat: CHAT, turn: null, by: "player", agent: null, job: null, at: null, now: 3 },
      [{ character: extra.id, part: "casting", item: castingItemId(extra.id), value: { as: "extra" } }]);
  });
  expect(await press(["Mica", "Lark"])).toEqual({ jobs: [], refused: [
    { character: "Mica", why: answers.line("page_take_in_not_played", { who: "Mica", as: "extra" })! },
    { character: "Lark", why: answers.line("page_take_in_not_played", { who: "Lark" })! },
  ] });
  expect((await b.turns.harness.jobs.list({ user: USER, chat: CHAT })).jobs).toEqual([]);
  // Two ways of writing her name are one character: one job, under the name the cast holds.
  const first = await press([WREN, WREN.toLowerCase()]);
  expect(first.refused).toEqual([]);
  expect(first.jobs.map((j) => j.character)).toEqual([WREN]);
  const job = first.jobs[0]?.job.id ?? "";

  // While her agent is at work, what its job was given is in its hands: the Cast page counts none of it, and a second press starts no second job, naming the one at work.
  expect(await waits()).toBe(0);
  expect(await press([WREN])).toEqual({ jobs: [], refused: [{ character: WREN, why: `What ${WREN} has perceived is being taken in already in job ${job}, which has what waits in hand, so no second job was started.` }] });
  expect((await b.turns.harness.jobs.list({ user: USER, chat: CHAT })).jobs.map((j) => j.id)).toEqual([job]);

  // Let go, it takes in every perception once, in one memory.
  release.resolve();
  await jobDone(b);
  expect(starts).toBe(1);
  expect(wrenNow(b)).toMatchObject({ untaken: [], memories: ["A stranger came and went."] });
  expect(await waits()).toBe(0);
});

test("a job of her own agent that is no take-in does not hold the press back: her take-in is started beside it", async () => {
  const release = Promise.withResolvers<void>();
  // Each of her agent's runs holds its first call until the test lets it go: the first job is at work all the while.
  const hers: Answer = async (request) => {
    if (request.messages.some((m) => m.role === "toolResult")) return { pieces: [{ text: "Done." }] };
    await release.promise;
    return { pieces: [{ text: "Nothing more." }] };
  };
  const b = await openTurnBed({ legacyAuthor: true, off: ["rules/unsourced", "rules/perceptions-owed", "rules/memory-owed", "rules/memory-late", "rules/memory-scene-end"], answers: routed([...VOICED], hers, 20) });
  beds.push(b);
  await play(b, "I ask whether the boat came.");
  const other = await b.turns.harness.jobs.start({ user: USER, chat: CHAT, session: NO_SESSION }, { agent: "character", brief: "Dream of the storm.", plays: WREN });
  if ("refused" in other) throw new Error(`the job was refused: ${other.refused}`);
  await b.until("her first job to be at work", async () => ((await b.turns.harness.jobs.get(USER, other.id))?.state === "running" ? true : undefined));

  const pressed = (await b.page<Pressed>("POST", `/api/v1/chats/${CHAT}/jobs/take-in`, { characters: [WREN] })).body;
  expect(pressed.refused).toEqual([]);
  expect(pressed.jobs.map((j) => j.character)).toEqual([WREN]);
  const takeIn = pressed.jobs[0]?.job.id ?? "";
  expect(takeIn).not.toBe(other.id);
  expect((await b.turns.harness.jobs.get(USER, takeIn))?.for).toBe("take-in");

  release.resolve();
  await b.until("both jobs to end", async () => ((await b.turns.harness.jobs.list({ user: USER, chat: CHAT })).jobs.every((j) => j.ended !== undefined) ? true : undefined));
});

/** A character definition of the user's own, as he copied it before a character could read its own record: the tools named, the views of its start, and no purposes. */
function ownCharacter(tools: readonly string[]): string {
  return [
    "---",
    "name: character",
    "description: One principal character, in their own mind and voice.",
    "model: default",
    "effort: medium",
    `tools: [${tools.join(", ")}]`,
    "out_of_reach: [reply]",
    "given:",
    "  - cast:self(base, growth, mind, what-comes-to-mind, relationships:present, unprocessed-perceptions, game-side, imported)",
    "---",
    "You are one person of the story: the one your brief names.",
    "",
  ].join("\n");
}

test("a character definition of the user's own that holds no self_read is handed what waits whole, as before: nothing is held back that its agent could not open", async () => {
  /** Her agent's first request in a take-in job, run on the definition given, where its start holds at most 10 tokens of perceptions: what it carries, and the tools it offers. */
  const firstAsked = async (tools: readonly string[]): Promise<{ text: string; tools: string[] }> => {
    const seen: { text: string; tools: string[] }[] = [];
    const hers: Answer = (request) => {
      if (seen.length === 0) seen.push({ text: sent(request), tools: request.tools.map((t) => t.name) });
      return { pieces: [{ text: "Nothing to take in now." }] };
    };
    const b = await openTurnBed({ legacyAuthor: true, off: ["rules/unsourced", "rules/perceptions-owed", "rules/memory-owed", "rules/memory-late", "rules/memory-scene-end"], global: "cast:\n  newlyPerceivedTokens: 10\n", answers: routed([...VOICED], hers, 20) });
    beds.push(b);
    mkdirSync(join(b.app.paths.files, ".agents"), { recursive: true });
    writeFileSync(join(b.app.paths.files, ".agents", "character.md"), ownCharacter(tools));
    await acceptWholeFiles(b);
    await play(b, "I ask whether the boat came.");
    expect((await b.page<Pressed>("POST", `/api/v1/chats/${CHAT}/jobs/take-in`, { characters: [WREN] })).body.jobs).toHaveLength(1);
    await jobDone(b);
    return seen[0] ?? { text: "", tools: [] };
  };
  const tools = ["recall", "remember", "reflect", "dream", "mind_set", "relate", "ask_author", "skill_load"];
  // His own definition is the one in force: its agent offers no self_read, and its start holds every perception whole.
  const whole = await firstAsked(tools);
  expect(whole.tools).not.toContain("self_read");
  for (const content of REACHED) expect(whole.text).toContain(content);
  expect(whole.text).not.toContain("Not shown here");
  // The same definition holding self_read: its start holds back what passes the size, and says how to open it.
  const zoomed = await firstAsked([...tools, "self_read"]);
  expect(zoomed.tools).toContain("self_read");
  expect(zoomed.text).toContain(`Not shown here: ${REACHED.length} perceptions`);
  for (const content of REACHED) expect(zoomed.text).not.toContain(content);
});

test("a supporting character in a group is taken in by its group's session: one job of the ensemble, playing the group, briefed with the member's name; no session of the character's own is made", async () => {
  const ASH = "Ash Corran";
  const briefs: string[] = [];
  const theirs: Answer = (request) => {
    const text = sent(request);
    if (request.messages.some((m) => m.role === "toolResult")) return { pieces: [{ text: "Taken in." }] };
    briefs.push(text);
    return { pieces: [{ call: "remember", args: { who: ASH, memories: [{ text: "A stranger came and went in the storm.", gist: "A stranger came and went.", weight: 2, from: held(text), source: "character" }] } }] };
  };
  const cast: Answer[] = [
    calling("cast_update", { operations: [{ op: "cast", who: ASH, as: "supporting", group: "The Lamp", line: "Keeps the lamp's oil." }] }, "Ash answers; the group plays him."),
    { pieces: [{ text: '<reply>Ash shrugs at the sea. "Late again."</reply>' }, { call: "perceive", args: { perceptions: REACHED.slice(0, 2).map((content) => ({ who: ASH, reach: "whole", content })) } }] },
    { pieces: [{ text: "Nothing more." }] },
  ];
  const b = await openTurnBed({ legacyAuthor: true, off: ["rules/unsourced", "rules/perceptions-owed", "rules/memory-owed", "rules/memory-late", "rules/memory-scene-end"], answers: routed(cast, theirs, 20) });
  beds.push(b);
  await play(b, "I ask whether the boat came.");
  await b.turns.harness.jobs.setSwitches(USER, { held: true });
  const pressed = (await b.page<Pressed>("POST", `/api/v1/chats/${CHAT}/jobs/take-in`, { characters: [ASH, ASH.toLowerCase()] })).body;
  expect(JSON.stringify(pressed)).not.toContain("memberIds");
  expect(pressed.refused).toEqual([]);
  expect(pressed.jobs.map((j) => j.character)).toEqual([ASH]);
  const id = pressed.jobs[0]!.job.id;
  const ash = findCharacter(b.turns.store.db, USER, [CHAT], ASH)!;
  const selected = { id, memberIds: [ash.id] };
  expect(await b.turns.harness.jobs.get(USER, id)).toMatchObject({ ...selected, state: "queued" });
  const hold = await b.page("POST", `/api/v1/jobs/${id}/hold`);
  expect(hold.body).toMatchObject({ job: { state: "held" } });
  expect(JSON.stringify(hold.body)).not.toContain("memberIds");
  await b.restart();
  expect(await b.turns.harness.jobs.get(USER, id)).toMatchObject({ ...selected, state: "held" });
  expect(await b.turns.castJobs({ user: USER, chat: CHAT }, Infinity)).toMatchObject([{ id, state: "held", members: [ash.id] }]);
  const release = await b.page("POST", `/api/v1/jobs/${id}/release`);
  expect(release.body).toMatchObject({ job: { state: "queued" } });
  expect(JSON.stringify(release.body)).not.toContain("memberIds");
  await b.turns.harness.jobs.setSwitches(USER, { held: false });
  await jobDone(b);

  const [job] = (await b.turns.harness.jobs.list({ user: USER, chat: CHAT })).jobs;
  expect([job?.agent, job?.plays, job?.for, job?.brief]).toEqual(["ensemble", "the-lamp", "take-in", `Take in what these members of your group have perceived and not yet taken in: ${ASH}. Do it one member at a time, as your instructions on taking in say. There is no scene to act in: this is their memory work.`]);
  expect(briefs).toHaveLength(1);
  const u = b.turns.store.user(USER);
  expect(untakenPerceptions(CastRecord.read(b.turns.store, USER, castAt(u, CHAT, null)), ash.id)).toEqual([]);
  expect((await b.turns.harness.sessions.standing(USER, CHAT)).map((s) => s.key)).toEqual(["ensemble:the-lamp"]);
  expect(job).toMatchObject({ ...selected, state: "done" });
  for (const path of ["", "/record"]) {
    const first = await b.page<{ answer: string }>("GET", `/api/v1/jobs/${id}${path}`);
    const shown = first.status !== 202 ? first : await b.until("the job details", async () => {
      const response = await b.page("GET", `/api/v1/answers/${first.body.answer}`);
      return response.status === 202 ? null : response;
    });
    expect(shown.body).toMatchObject({ job: { id } });
    expect(JSON.stringify(shown.body)).not.toContain("memberIds");
  }
  const at = { user: USER, chat: CHAT };
  expect(await b.turns.castJobs(at, Infinity)).toEqual([]);
  expect(await b.turns.castJobs(at, job!.ended! + 1)).toEqual([]);
  expect(await b.turns.castJobs(at, job!.ended!)).toMatchObject([{ id, members: [ash.id], state: "done" }]);
});

test("a new group at the head starts on the Cast page and rejoins after restart without rewriting the last turn", async () => {
  const other = "Pell";
  const group = "Lantern Crew";
  const key = "ensemble:lantern-crew";
  const requests: string[] = [];
  const rejoined = gate();
  const theirs: Answer = (request) => {
    requests.push(sent(request));
    if (requests.length === 1) return { pieces: [{ hold: gate() }] };
    if (requests.length === 2) return { pieces: [{ hold: rejoined }, { call: "self_read", args: { who: WREN, part: "mind" } }] };
    return { pieces: [{ text: "Done." }] };
  };
  const cast: Answer[] = [
    calling("cast_update", { operations: [WREN, other].map((who) => ({ op: "cast", who, as: "supporting" })) }, "Evening."),
    { pieces: [{ text: "<reply>The lamp is lit.</reply>" }, { call: "perceive", args: { perceptions: [WREN, other].map((who, i) => ({ who, reach: "whole", content: REACHED[i]! })) } }] },
    { pieces: [{ text: "Nothing more." }] },
  ];
  const b = await openTurnBed({ legacyAuthor: true, off: ["rules/unsourced", "rules/perceptions-owed", "rules/memory-owed", "rules/memory-late", "rules/memory-scene-end"], answers: routed(cast, theirs, 12) });
  beds.push(b);
  const turn = await play(b, "I count the lamps.");
  const scope = { user: USER, chat: CHAT, session: NO_SESSION };
  const wren = findCharacter(b.turns.store.db, USER, [CHAT], WREN)!;
  const pell = findCharacter(b.turns.store.db, USER, [CHAT], other)!;
  const edit = async (id: string, group: string | null) => {
    const reply = await b.page("POST", `/api/v1/chats/${CHAT}/cast/${id}/casting`, { as: "supporting", pin: false, group });
    expect(reply.status).toBe(200);
  };
  const historical = () => b.turns.env.names!.played!({ ...scope, turn }, group, "ensemble");
  expect(await b.turns.env.names!.played!(scope, group, "ensemble")).toBeUndefined();
  await edit(wren.id, group);
  await edit(pell.id, group);
  expect(await historical()).toBeUndefined();
  expect((await b.turns.env.names!.played!({ ...scope, turn }, wren.id))?.playedBy).toEqual({ definition: "character", key: `character:${wren.id}` });
  expect((await b.turns.env.names!.played!(scope, wren.id))?.playedBy).toEqual({ definition: "ensemble", key });

  const takeIn = () => b.page<Pressed>("POST", `/api/v1/chats/${CHAT}/jobs/take-in`, { characters: [wren.id] });
  const { body } = await takeIn();
  expect(body.refused).toEqual([]);
  expect(body.jobs.map((j) => j.character)).toEqual([WREN]);
  expect(JSON.stringify(body)).not.toContain("memberIds");
  const id = body.jobs[0]!.job.id;
  const read = () => b.turns.harness.jobs.get(USER, id);
  const running = async (call: number) => {
    const job = await b.until("the standing job request", async () => {
      const view = await read();
      return requests.length >= call || view?.ended !== undefined ? view : null;
    });
    expect(job).toMatchObject({ id, agent: "ensemble", plays: "lantern-crew", state: "running", key, memberIds: [wren.id] });
    expect(job.scope.turn).toBeUndefined();
    return job;
  };
  const first = await running(1);
  const lines = (name: string) => Lines.parse(readFileSync(join(SHIPPED_GUIDANCE, ".prompts", `${name}.md`), "utf8"), `${name}.md`);
  const brief = lines("cast-jobs").line("take_in_members", { names: WREN })!;
  expect(first.brief).toBe(brief);
  expect(requests[0]).toContain(brief);
  expect(requests[0]).toContain(REACHED[0]!);
  expect(requests[0]).not.toContain(REACHED[1]!);

  await b.restart();
  expect((await running(2)).scope).toEqual(first.scope);
  expect(await historical()).toBeUndefined();
  await edit(wren.id, null);
  expect(await b.turns.castJobs(scope, Infinity)).toMatchObject([{ id, members: [wren.id], state: "running" }]);
  const answers = lines("cast-answers");
  expect((await takeIn()).body).toEqual({ jobs: [], refused: [{ character: WREN, why: answers.line("page_take_in_going", { who: WREN, job: id })! }] });
  rejoined.open();
  const done = await b.until("the rejoined job to finish", async () => {
    const view = await read();
    return view?.ended !== undefined ? view : null;
  });
  expect(done).toMatchObject({ id, state: "done", key, memberIds: [wren.id] });
  expect(requests[2]).toContain(answers.line("who_member", { tool: "self_read", asked: WREN })!);
  const trace = (await b.turns.trace.records(done.scope)).filter((row) => row.run === id);
  expect(trace.map((row) => row.event)).toContainEqual({ kind: "resumed", run: "job", agents: [expect.any(String)], after: "restart" });
  expect(JSON.stringify(trace)).not.toContain("memberIds");
  expect(await b.turns.castJobs(scope, Infinity)).toEqual([]);
  expect((await b.turns.harness.sessions.standing(USER, CHAT)).map((s) => s.key)).toEqual([key]);
});

test("a waiting ensemble keeps the selected ids across reopen and regrouping, but loses access to departed members", async () => {
  const at = { user: USER, chat: CHAT };
  const scope = { ...at, session: NO_SESSION };
  const ashName = "Ash Corran";
  const otherName = "Corran";
  const requests: string[] = [];
  const b = await openTurnBed({
    legacyAuthor: true,
    off: ["rules/unsourced", "rules/perceptions-owed", "rules/memory-owed", "rules/turn-unrecorded"],
    answers: routed([
      calling("cast_update", { operations: [ashName, otherName].map((who) => ({ op: "cast", who, as: "supporting", group: "The Lamp" })) }, "Evening."),
      { pieces: [{ text: "<reply>The lamp is lit.</reply>" }] },
    ], (request) => {
      requests.push(sent(request));
      return requests.length === 1
        ? { pieces: [{ call: "self_read", args: { who: otherName, part: "mind" } }], usage: { input: 1200, output: 10 } }
        : { pieces: [{ text: "Done." }] };
    }, 8),
  });
  beds.push(b);
  await play(b, "I count the lamps.");
  const writer = { ...at, turn: null, by: "player", agent: null, job: null, at: null, now: 4 };
  const members = await b.app.writes.run((db) => {
    const people = [ashName, otherName].map((name) => findCharacter(db, USER, [CHAT], name)!);
    people.push(...Array.from({ length: 40 }, (_, i) => addCharacter(db, USER, CHAT, `Sailor ${i}`, 1)));
    const writes: CastWrite[] = people.map(({ id }) => ({ character: id, part: "casting", item: castingItemId(id), value: { as: "supporting", group: "The Lamp" } }));
    writes.push(
      { character: people[0]!.id, part: "mind", item: null, value: { kind: "belief", text: "A bronze buckle." } },
      { character: people[1]!.id, part: "mind", item: null, value: { kind: "belief", text: "A silver clasp." } },
    );
    writeCast(b.turns.store, writer, writes);
    return people;
  });
  const ash = members[0]!;
  const other = members[1]!;
  const ensemble = { id: "actor", definition: "ensemble", plays: "the-lamp", key: "ensemble:the-lamp" };
  const personal = { id: "former", definition: "character", plays: ash.id, key: `character:${ash.id}` };
  const names = b.turns.env.names!;
  const played = await names.played!(scope, personal.key);
  expect(played?.playedBy).toEqual({ definition: "ensemble", key: ensemble.key });
  expect(await names.played!(scope, ash.id, "character")).toBeUndefined();
  expect(await names.canRead!(scope, { id: ash.id, name: ash.name, definition: "character" }, "cast:self(mind)")).toBe(false);
  const view = async (agent: AgentRef, who: string) => (await b.turns.env.events.attachments(scope, agent, [{ ref: `cast:${who}(mind)`, own: false, from: "definition" }], { task: otherName })).map((block) => block.text).join(" ");
  expect(await view(personal, "self")).not.toContain("A bronze buckle.");
  expect((await b.turns.files.places(scope, personal)).writable).toEqual([]);
  const started = await b.turns.harness.jobs.start(scope, { agent: ensemble.definition, plays: ensemble.plays, for: "take-in", brief: other.name, memberIds: [ash.id], limits: { askAt: 1000 } });
  if ("refused" in started) throw new Error(started.refused);
  const job = started.id;
  const actor = { ...ensemble, job };
  const waiting = await b.until("the ensemble to ask", async () => {
    const read = await b.turns.harness.jobs.get(USER, job);
    return read?.state === "asking" || read?.ended !== undefined ? read : null;
  });
  expect([waiting.state, waiting.report, requests.length]).toEqual(["asking", undefined, 1]);
  expect(await view(actor, "members")).toContain("A bronze buckle.");
  expect(await view(actor, ash.name)).toContain("A bronze buckle.");
  expect(await view(actor, other.name)).not.toContain("A silver clasp.");
  expect(await view({ ...actor, job: "missing" }, "members")).not.toContain("A bronze buckle.");
  await b.restart();
  expect(await b.turns.harness.jobs.get(USER, job)).toMatchObject({ state: "asking", memberIds: [ash.id] });
  await b.app.writes.run(() => writeCast(b.turns.store, writer, [
    { character: ash.id, part: "casting", item: castingItemId(ash.id), value: { group: null } },
  ]));
  const now = b.turns.env.names!;
  expect((await now.played!(scope, ash.id))?.playedBy).toEqual({ definition: "character", key: personal.key });
  expect((await now.played!(scope, ensemble.key))?.membershipRev).not.toBe(played?.membershipRev);
  expect(await view(actor, "members")).not.toContain("A bronze buckle.");
  expect(await view(personal, "self")).toContain("A bronze buckle.");
  expect((await b.turns.files.places(scope, personal)).writable).toHaveLength(1);
  expect(await view(actor, ash.name)).not.toContain("A bronze buckle.");
  expect(await view(actor, other.id)).not.toContain("A silver clasp.");
  expect(await view(ensemble, "members")).toContain("A silver clasp.");
  const answers = Lines.parse(readFileSync(join(SHIPPED_GUIDANCE, ".prompts", "cast-answers.md"), "utf8"), "cast-answers.md");
  const checkPage = async (busy: boolean) => {
    const pressed = (await b.page<Pressed>("POST", `/api/v1/chats/${CHAT}/jobs/take-in`, { characters: [ash.id, other.id], for: "in-order" })).body;
    expect(pressed.jobs).toEqual([]);
    expect(pressed.refused).toEqual([
      { character: ash.name, why: busy ? answers.line("page_take_in_going", { who: ash.name, job })! : answers.line("page_in_order_nothing", { who: ash.name })! },
      { character: other.name, why: answers.line("page_in_order_nothing", { who: other.name })! },
    ]);
  };
  await checkPage(true);
  const answer = await b.page("POST", `/api/v1/jobs/${job}/answer`, { go: "on" });
  expect(answer.status).toBe(200);
  expect(JSON.stringify(answer.body)).not.toContain("memberIds");
  await jobDone(b);
  expect(requests.length).toBeGreaterThan(1);
  expect(requests.join(" ")).not.toContain("A silver clasp.");
  await checkPage(false);
  // Exercise real SQLite continuation pages, including a filtered first page, ties and older jobs without ids.
  const done = (await b.turns.harness.jobs.get(USER, job))!;
  expect(done.memberIds).toEqual([ash.id]);
  const { memberIds: _, ...old } = done;
  const records = b.turns.env.store.jobs;
  for (let i = 0; i < 101; i++) await records.set(scope, { ...done, id: `past-${i}`, started: done.started + 1, ended: done.ended! - 1 });
  await records.set(scope, { ...old, id: "former", brief: ash.name });
  await records.set(scope, { ...old, id: "unknown", brief: "" });
  await records.set(scope, { ...old, id: "known", brief: other.name });
  await records.set(scope, { ...done, id: "foreign", memberIds: [other.id], scope: { ...done.scope, chat: "another-chat" } });
  await records.set(scope, { ...done, id: "other-group", memberIds: [other.id], plays: "another-group", state: "failed" });
  await records.set(scope, { ...done, id: "empty", memberIds: [] });
  const reads = await b.turns.castJobs(at, done.ended!);
  expect(reads).toHaveLength(5);
  expect(reads.find((j) => j.id === "former")?.members).toEqual([ash.id]);
  expect(new Set(reads.find((j) => j.id === "unknown")?.members)).toEqual(new Set(members.map((m) => m.id)));
  expect(reads.find((j) => j.id === "empty")?.members).toEqual([]);
  expect(reads.find((j) => j.id === "known")?.members).toEqual([other.id]);
  expect(await view({ ...ensemble, job: "known" }, "members")).toContain("A silver clasp.");
  for (const id of ["former", "unknown", "empty", "foreign", "other-group"]) expect(await view({ ...ensemble, job: id }, "members")).not.toContain("A silver clasp.");
  expect(await b.turns.castJobs(at, Infinity)).toEqual([]);
});
