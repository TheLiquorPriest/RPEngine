// The Assistant's `owner_jobs` family: a talk of a chat and a talk of no chat are each offered the ten tools, and each calls what the Jobs
// page's routes and the chat's bootstrap page call: the user's jobs listed and read with what they were told and what they changed, a
// job started as the user's own and tied to no turn, one that asks whether to go on answered, one cancelled and one started again, what a
// job changed undone, and the bootstrap started, read and answered. Played through the stand-in Lumiverse on the scripted model. Every
// name is invented.

import { afterEach, expect, test } from "bun:test";
import type { JobView, ToolResult } from "../../src/shared/host-contracts";
import type { JsonObject, JsonValue } from "rp-harness/contracts";
import type { Answer } from "../turn/bed";
import { AUTHOR_WINDOW, CHAT, openTurnBed, type TurnBed, USER } from "../turn/bed";
import { dataOf, linesOf, TALK_OF_CHAT, TALK_OF_NONE, talkOffer } from "./talk";

const beds: TurnBed[] = [];
afterEach(async () => {
  for (const b of beds.splice(0)) await b.close();
});

async function bed(answers: Answer[], global = "", contextWindow?: number): Promise<TurnBed> {
  const b = await openTurnBed({ global, answers, ...(contextWindow !== undefined ? { contextWindow } : {}) });
  beds.push(b);
  return b;
}

/** A job's one call, held until the test lets it go (never, unless it is cancelled), then its words. */
const holding = (text: string): Answer => ({ text, calls: [{ name: "listen", args: { from: "director" } }] });

/** A job's call that sends and writes past a limit of 1,000 tokens between them: the job is held and asks whether to go on. */
const PAST_THE_LIMIT: Answer = { text: "Tallied the first nights. ".repeat(200), calls: [{ name: "chat_read", args: { from: 0, to: 1 } }] };

const BRIEF = "Tally the keeper's log for the storm nights.";

function isObject(value: JsonValue | undefined): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The first data part of an answer, which is an object. */
function held(answer: ToolResult | undefined): JsonObject {
  const first = dataOf(answer)[0];
  if (!isObject(first)) throw new Error("the answer carried no data");
  return first;
}

/** The job an answer carried, its id and state. */
function jobOf(answer: ToolResult | undefined): { id: string; state: string } {
  const job = held(answer).job;
  if (!isObject(job) || typeof job.id !== "string" || typeof job.state !== "string") throw new Error("the answer carried no job");
  return { id: job.id, state: job.state };
}

/** What an answer's receipt says it changed: where the call's details have one. */
function receiptOf(answer: ToolResult | undefined): unknown {
  const details = answer?.details;
  return typeof details === "object" && details !== null && "receipt" in details ? details.receipt : undefined;
}

/** A job as RPH holds it now. */
async function stateOf(b: TurnBed, id: string): Promise<string | undefined> {
  return (await b.turns.harness.jobs.get(USER, id))?.state;
}

test("a talk of a chat and a talk of no chat each find the ten tools in the owner_jobs family", async () => {
  const b = await bed([]);
  for (const scope of [TALK_OF_CHAT, TALK_OF_NONE]) {
    const offer = await talkOffer(b, scope);
    for (const name of ["owner_jobs_list", "owner_job_read", "owner_job_start", "owner_job_cancel", "owner_job_answer", "owner_job_again", "owner_job_change_undo", "bootstrap_start", "bootstrap_status", "bootstrap_answer"]) {
      expect({ name, family: offer.family(name) }).toEqual({ name, family: "owner_jobs" });
    }
  }
  expect((await talkOffer(b, { user: USER, chat: CHAT, session: "turn-session" })).names).not.toContain("owner_job_start");
});

test("owner_job_start starts the user's own job, owner_jobs_list and owner_job_read give what the Jobs page gives, and a job is cancelled and started again as the page does", async () => {
  const b = await bed([holding("Three storm nights."), holding("Three storm nights, again.")]);
  const offer = await talkOffer(b, TALK_OF_CHAT);
  const none = await (await talkOffer(b, TALK_OF_NONE)).call("owner_jobs_list");
  expect(linesOf(none)).toEqual(["No job matches: the user has none in those states and chats."]);

  const started = await offer.call("owner_job_start", { agent: "historian", brief: BRIEF });
  expect(started?.error).toBeUndefined();
  const job = jobOf(started);
  expect(linesOf(started)).toEqual([`The job ${job.id} of the agent historian is started for the chat ${CHAT}, as the user's own and tied to no turn.`]);
  expect(receiptOf(started)).toEqual({ changed: [`job:${job.id}`], changes: [] });
  const page = await b.page<{ items: JobView[]; next: string | null }>("GET", "/api/v1/jobs");
  expect(page.body.items.map((j) => [j.id, j.agent, j.state, j.scope.chat, j.scope.turn])).toEqual([[job.id, "historian", "running", CHAT, undefined]]);
  expect(page.body.items[0]?.startedBy).toBe("user");

  // The list is the page's, from a talk of a chat and from a talk of no chat; by chat and by state it is narrowed as the page narrows it.
  for (const scope of [TALK_OF_CHAT, TALK_OF_NONE]) {
    const listed = await (await talkOffer(b, scope)).call("owner_jobs_list");
    expect(linesOf(listed)).toEqual(["1 job, the newest started first."]);
    expect(held(listed)).toEqual({ items: page.body.items as never, next: null });
  }
  expect(held(await offer.call("owner_jobs_list", { chat: CHAT, state: "running,asking" })).items).toEqual(page.body.items as never);
  expect(linesOf(await offer.call("owner_jobs_list", { chat: "chat-elsewhere" }))).toEqual(["No job matches: the user has none in those states and chats."]);
  expect(linesOf(await offer.call("owner_jobs_list", { state: "done" }))).toEqual(["No job matches: the user has none in those states and chats."]);
  const wrong = await offer.call("owner_jobs_list", { state: "sleeping" });
  expect(wrong?.error).toBe(true);
  expect(linesOf(wrong)[0]).toStartWith("RPE did not do it, and nothing was changed: The query's state names \"sleeping\"");

  // One job whole, with what it was told and what it changed: as the page reads it.
  const read = await offer.call("owner_job_read", { job: job.id });
  expect(read?.error).toBeUndefined();
  const record = await b.page<{ job: JobView }>("GET", `/api/v1/jobs/${job.id}/record`);
  const changes = await b.page<{ changes: unknown[]; told: unknown }>("GET", `/api/v1/jobs/${job.id}/changes`);
  expect(held(read)).toEqual({ job: record.body.job as never, changes: changes.body.changes as never, told: changes.body.told as never });
  expect(linesOf(read)).toEqual([`Job ${job.id} of the agent historian is running; it recorded 0 changes. Its record, what it was told and what it changed are in the data.`]);

  // Cancelled as the page cancels it; one that has ended is given as it ended; none by that id is refused in the page's words.
  const cancelled = await offer.call("owner_job_cancel", { job: job.id });
  expect(cancelled?.error).toBeUndefined();
  expect(linesOf(cancelled)).toEqual([`The job ${job.id} is canceled; it is cancelled. What it recorded stays.`]);
  expect(receiptOf(cancelled)).toEqual({ changed: [`job:${job.id}`], changes: [] });
  expect(await stateOf(b, job.id)).toBe("cancelled");
  expect(jobOf(await offer.call("owner_job_cancel", { job: job.id })).state).toBe("cancelled");
  const nobody = await offer.call("owner_job_cancel", { job: "job-nobody-has" });
  expect(nobody?.error).toBe(true);
  expect(linesOf(nobody)).toEqual(["RPE did not do it, and nothing was changed: There is no job job-nobody-has."]);

  // Started again: a new job of the user's with the same agent and brief; a job that is running is refused in RPH's words.
  const again = await offer.call("owner_job_again", { job: job.id });
  expect(again?.error).toBeUndefined();
  const next = jobOf(again);
  expect(next.id).not.toBe(job.id);
  expect(linesOf(again)).toEqual([`The job ${job.id} is started again as the job ${next.id} of the agent historian.`]);
  expect(held(again).job).toMatchObject({ agent: "historian", brief: BRIEF });
  const running = await offer.call("owner_job_again", { job: next.id });
  expect(running?.error).toBe(true);
  expect(linesOf(running)[0]).toStartWith(`RPE did not do it, and nothing was changed: Nothing was done: job ${next.id} is running;`);
  expect((await b.page<{ items: JobView[] }>("GET", "/api/v1/jobs")).body.items.map((j) => j.state).sort()).toEqual(["cancelled", "running"]);

  // What RPE starts nothing for is said as it is on the page.
  const unknown = await offer.call("owner_job_start", { agent: "nobody-of-that-name", brief: BRIEF });
  expect(unknown?.error).toBe(true);
  expect(linesOf(unknown)).toEqual(["RPE did not do it, and nothing was changed: No job was started: there is no agent definition nobody-of-that-name in force, or no model for it to run on."]);
  const limit = await offer.call("owner_job_start", { agent: "historian", brief: BRIEF, limits: { calls: 0 } });
  expect(limit?.error).toBe(true);
  expect(receiptOf(limit)).toBeUndefined();
});

test("owner_job_answer answers a job that asks whether to go on: it goes on to the point it asks at next, or ends with what it has", async () => {
  const b = await bed([PAST_THE_LIMIT, "Read on, and done.", PAST_THE_LIMIT, "Never read."]);
  const offer = await talkOffer(b, TALK_OF_CHAT);
  const asks = async (id: string) => await b.until("the job to ask", async () => {
    const job = await b.turns.harness.jobs.get(USER, id);
    if (job?.ended) throw new Error(`Job ended in state ${job.state} before asking.`);
    return job?.state === "asking";
  });

  const first = jobOf(await offer.call("owner_job_start", { agent: "historian", brief: BRIEF, limits: { askAt: 1000 } }));
  await asks(first.id);
  const asking = (await b.turns.harness.jobs.get(USER, first.id))!;
  expect(asking.asks).toMatchObject({ at: 1000, tokens: asking.usage.input + asking.usage.output, target: { job: first.id, rev: asking.target!.rev } });
  expect(asking.asks!.tokens).toBeGreaterThanOrEqual(1000);
  // A job that is not asking is refused: this one is, so go on, asking no more.
  const on = await offer.call("owner_job_answer", { job: first.id, go: "on" });
  expect(on?.error).toBeUndefined();
  expect(linesOf(on)).toEqual([`The job ${first.id} goes on in its own session; it is ${jobOf(on).state}.`]);
  expect(receiptOf(on)).toEqual({ changed: [`job:${first.id}`], changes: [] });
  await b.until("the job to end", async () => ((await stateOf(b, first.id)) === "done" ? true : null));
  const notAsking = await offer.call("owner_job_answer", { job: first.id, go: "on" });
  expect(notAsking?.error).toBe(true);
  expect(linesOf(notAsking)[0]).toStartWith(`RPE did not do it, and nothing was changed: Nothing was done: job ${first.id} is done;`);

  const second = jobOf(await offer.call("owner_job_start", { agent: "historian", brief: BRIEF, limits: { askAt: 1000 } }));
  await asks(second.id);
  const end = await offer.call("owner_job_answer", { job: second.id, go: "end" });
  expect(end?.error).toBeUndefined();
  expect(linesOf(end)).toEqual([`The job ${second.id} ends with what it has; it is ${jobOf(end).state}.`]);
  await b.until("the job to end", async () => {
    const state = await stateOf(b, second.id);
    return state !== undefined && state !== "asking" && state !== "running" ? true : null;
  });
  expect(await b.app.db.all('SELECT run FROM call WHERE "user"=?', [USER])).toHaveLength(3);
});

test("owner_job_change_undo undoes one change a job recorded, or all it recorded, as the user's own, and refuses what the page refuses", async () => {
  // The keeper records the scene on the user's word and says so: a write of a job that names no source is reminded of at the job's end.
  const recording: Answer = { calls: [{ name: "story_record", args: { operations: [{ op: "scene", new: true, title: "Night watch", place: "the lamp room", who: [], source: "player" }] } }] };
  const b = await bed([recording, "The scene is recorded."]);
  const offer = await talkOffer(b, TALK_OF_CHAT);
  const job = jobOf(await offer.call("owner_job_start", { agent: "keeper", brief: "Record the night watch as a scene." }));
  await b.until("the job to end", async () => ((await stateOf(b, job.id)) === "done" ? true : null));

  const read = await offer.call("owner_job_read", { job: job.id });
  const recorded = held(read).changes;
  if (!Array.isArray(recorded)) throw new Error("no changes");
  expect(recorded.length).toBeGreaterThan(0);
  const route = await b.page<{ changes: { id: string; applied: boolean; undoneBy: string[] }[] }>("GET", `/api/v1/jobs/${job.id}/changes`);
  expect(recorded).toEqual(route.body.changes as never);
  const [first] = route.body.changes;
  expect(first?.undoneBy).toEqual([]);

  // One change: the changes reversing it are recorded at the chat's head, citing it, as the page's undo records them.
  const one = await offer.call("owner_job_change_undo", { job: job.id, change: first?.id ?? "" });
  expect(one?.error).toBeUndefined();
  const data = held(one);
  expect(data).toMatchObject({ job: job.id, change: first?.id });
  expect(Array.isArray(data.recorded) && data.recorded.length).toBeGreaterThan(0);
  expect(receiptOf(one)).toEqual({ changed: [`job:${job.id}:change:${first?.id}`], changes: [] });
  const after = await b.page<{ changes: { id: string; undoneBy: string[] }[] }>("GET", `/api/v1/jobs/${job.id}/changes`);
  expect(after.body.changes.find((c) => c.id === first?.id)?.undoneBy.length).toBeGreaterThan(0);

  // All it recorded that no change of the user's undid yet: the rest, newest first; with nothing left, nothing is recorded.
  const all = await offer.call("owner_job_change_undo", { job: job.id });
  expect(all?.error).toBeUndefined();
  expect(receiptOf(all)).toEqual({ changed: [`job:${job.id}`], changes: [] });
  const none = await offer.call("owner_job_change_undo", { job: job.id });
  expect(held(none).recorded).toEqual([]);

  const missing = await offer.call("owner_job_change_undo", { job: job.id, change: "999999" });
  expect(missing?.error).toBe(true);
  expect(linesOf(missing)).toEqual([`RPE did not do it, and nothing was changed: Job ${job.id} recorded no change 999999.`]);
});

test("the bootstrap is read, started with how much to relive and a token limit, and answered at its limit, as the chat's page does", async () => {
  // The bootstrap's job is led by the Author: its model's window holds the Author's start.
  const b = await bed([PAST_THE_LIMIT, "Never read."], "bootstrap:\n  askAtTokens: 1000\n", AUTHOR_WINDOW);
  const offer = await talkOffer(b, TALK_OF_CHAT);

  const before = await offer.call("bootstrap_status");
  expect(before?.error).toBeUndefined();
  const page = await b.page<{ chat: string; facts: JsonValue; start: { skill: boolean; relive: string[]; tokenLimit: number }; underWay: unknown[]; questions: unknown[] }>("GET", `/api/v1/chats/${CHAT}/bootstrap`);
  expect(page.status).toBe(200);
  expect(held(before)).toEqual({ chat: CHAT, status: page.body as never });
  expect(linesOf(before)).toEqual([`The bootstrap of ${CHAT}: the skill is in force, 0 jobs are under way, 0 waiting for the user's word, and a job asks at 1000 tokens.`]);
  expect(page.body.start.relive).toContain("outline");

  const started = await offer.call("bootstrap_start", { relive: "outline", tokenLimit: 1000 });
  expect(started?.error).toBeUndefined();
  const job = jobOf(started);
  expect(linesOf(started)).toEqual([`The bootstrap job ${job.id} is started, the characters reliving as outline.`]);
  expect(receiptOf(started)).toEqual({ changed: [`job:${job.id}`], changes: [] });
  const jobs = await b.page<{ items: { id: string; relive: string | null; tokenLimit: number }[] }>("GET", `/api/v1/chats/${CHAT}/bootstrap/jobs`);
  expect(jobs.body.items.map((j) => [j.id, j.relive, j.tokenLimit])).toEqual([[job.id, "outline", 1000]]);

  await b.until("the job to ask", async () => ((await stateOf(b, job.id)) === "asking" ? true : null));
  const asking = await offer.call("bootstrap_status", { jobs: true });
  expect(linesOf(asking)).toEqual([`The bootstrap of ${CHAT}: the skill is in force, 1 job is under way, 1 waiting for the user's word, and a job asks at 1000 tokens.`]);
  const data = held(asking);
  const status = data.status;
  expect(isObject(status) && Array.isArray(status.questions) ? status.questions.length : 0).toBe(1);
  expect(Array.isArray(data.jobs) && data.jobs.length).toBe(1);

  const end = await offer.call("bootstrap_answer", { job: job.id, go: "end" });
  expect(end?.error).toBeUndefined();
  expect(linesOf(end)).toEqual([`The bootstrap job ${job.id} ends with what it has; it is ${jobOf(end).state}.`]);
  await b.until("the job to end", async () => {
    const state = await stateOf(b, job.id);
    return state !== undefined && state !== "asking" && state !== "running" ? true : null;
  });
  const waitless = await offer.call("bootstrap_answer", { job: job.id, go: "end" });
  expect(waitless?.error).toBe(true);
  expect(linesOf(waitless)[0]).toStartWith(`RPE did not do it, and nothing was changed: Bootstrap job ${job.id} is not waiting for your word`);
  const elsewhere = await offer.call("bootstrap_answer", { job: "job-nobody-has", go: "on" });
  expect(linesOf(elsewhere)).toEqual([`RPE did not do it, and nothing was changed: Chat ${CHAT} has no bootstrap job job-nobody-has.`]);

  // A tool that works on a chat, in a talk of no chat, is answered by the kit; naming the chat is enough.
  const none = await (await talkOffer(b, TALK_OF_NONE)).call("bootstrap_status");
  expect(none?.error).toBe(true);
  expect(linesOf(none)[0]).toStartWith("bootstrap_status works on a chat");
  expect((await (await talkOffer(b, TALK_OF_NONE)).call("bootstrap_status", { chat: CHAT }))?.error).toBeUndefined();
});
