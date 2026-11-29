// A job the user starts himself reaches the Assistant's families as a thread does (the owner's ruling for patch 3.2.1.3.01), played on
// the turn bed with the scripted model: a job of the `assistant` definition in a chat calls a family's write through `tool_use`, and the
// change is listed on the job's changes with an Undo that takes it back; its gated reads answer by the job's own spoiler gate, shut and
// open, as the view `talk:gate` tells its agent in a job's words; a tool that stops waits for his word on the job's page and is refused
// with his reason; and the log says nothing of the docs tools being registered by nobody. Every name is invented.

import { afterEach, expect, test } from "bun:test";
import type { JobView, JsonObject } from "rp-harness/contract";
import type { RecordedRequest } from "rp-harness/testing/rig";
import type { ApiRoutes } from "../../src/shared/api";
import { inventedWorld } from "../store/fixtures";
import { CHAT, openTurnBed, playsWorld, type TurnBed, USER } from "./bed";

const beds: TurnBed[] = [];
afterEach(async () => {
  for (const b of beds.splice(0)) await b.close();
});

type Changes = ApiRoutes["GET /api/v1/jobs/:job/changes"]["reply"];
type Questions = ApiRoutes["GET /api/v1/jobs/:job/questions"]["reply"];

/** What the tools answered the calls just before `request`: each answer's text. */
function results(request: RecordedRequest | undefined): string[] {
  const messages = request?.messages ?? [];
  const from = messages.findLastIndex((m) => m.role === "assistant");
  return messages.slice(from + 1).flatMap((m) => (m.role === "toolResult" ? [m.content.flatMap((c) => (c.type === "text" ? [c.text] : [])).join("\n")] : []));
}

/** A call of one of the Assistant's tools through `tool_use`. */
const using = (name: string, args: JsonObject) => ({ pieces: [{ call: "tool_use", args: { name, args } }] });

async function ended(b: TurnBed, id: string): Promise<JobView> {
  return await b.until(`job ${id} to end`, async () => {
    const job = await b.turns.harness.jobs.get(USER, id);
    return job?.ended !== undefined ? job : null;
  });
}

test("a job of his own reaches the Assistant's families: its write is on its changes with an Undo, its gated reads go by its own gate, a stop waits for his word", async () => {
  const b = await openTurnBed({
    answers: [
      // The job started with spoilers shut: a gated read, a write, a stop that waits for his word, its report.
      using("gm_read", { part: "entities", id: "bram" }),
      using("gm_time", { control: "pause", to: true }),
      using("owner_job_cancel", { job: "job-none" }),
      { pieces: [{ text: "Paused the clock; the GM view stays shut." }], end: "stop" },
      // The job started with spoilers open: the same read.
      using("gm_read", { part: "entities", id: "bram" }),
      { pieces: [{ text: "Bram keeps the inn." }], end: "stop" },
    ],
    off: ["rules/unsourced"],
  });
  beds.push(b);
  await playsWorld(b, inventedWorld());

  const shut = await b.page<{ job: JobView }>("POST", `/api/v1/chats/${CHAT}/jobs`, { definition: "assistant", brief: "Pause the clock of this chat.", gate: false });
  expect(shut.status).toBe(200);
  const id = shut.body.job.id;
  // The stop waits for his word on the job's page; he says no, with a reason the agent is told.
  const asked = await b.until("the job's question", async () => (await b.page<Questions>("GET", `/api/v1/jobs/${id}/questions`)).body.questions.find((q) => q.state === "waiting") ?? null);
  expect(asked).toMatchObject({ tool: "owner_job_cancel", lane: "assistant", args: { job: "job-none" } });
  expect((await b.page("POST", `/api/v1/jobs/${id}/questions/${asked.id}/answer`, { go: false, reason: "Leave the other jobs be." })).body).toMatchObject({ answered: true });
  expect((await ended(b, id)).state).toBe("done");

  const sent = b.model.requests;
  // In a job's words, its gate shut; the gated read says so, and reads nothing.
  expect(JSON.stringify(sent[0]?.messages)).toContain("This is a job, not a thread");
  expect(JSON.stringify(sent[0]?.messages)).toContain("Spoilers are shut for it");
  expect(results(sent[1])[0]).toContain("the spoiler gate is shut");
  expect(results(sent[1])[0]).not.toContain("Keeps the inn");
  // The refused stop is told with his reason.
  expect(results(sent[3])[0]).toContain("Leave the other jobs be.");

  // The pause is on the job's changes, and its Undo takes it back.
  const changes = await b.page<Changes>("GET", `/api/v1/jobs/${id}/changes`);
  expect(changes.status).toBe(200);
  expect(changes.body.changes.length).toBeGreaterThan(0);
  const first = changes.body.changes[0];
  if (first === undefined) throw new Error("no change listed");
  expect(first.undoneBy).toEqual([]);
  const undone = await b.page<{ recorded: string[] }>("POST", `/api/v1/jobs/${id}/changes/${first.id}/undo`);
  expect(undone.status).toBe(200);
  expect(undone.body.recorded.length).toBeGreaterThan(0);
  expect((await b.page<Changes>("GET", `/api/v1/jobs/${id}/changes`)).body.changes.find((c) => c.id === first.id)?.undoneBy.length).toBeGreaterThan(0);

  // A job started with spoilers open reads the GM view.
  const before = b.model.requests.length;
  const open = await b.page<{ job: JobView }>("POST", `/api/v1/chats/${CHAT}/jobs`, { definition: "assistant", brief: "Tell me about Bram.", gate: true });
  await ended(b, open.body.job.id);
  const later = b.model.requests.slice(before);
  expect(JSON.stringify(later[0]?.messages)).toContain("Spoilers are open for it");
  expect(results(later[1])[0]).not.toContain("the spoiler gate is shut");
  expect(results(later[1])[0]).toContain("Bram");

  // The job held every tool its definition lists: the docs tools among them.
  expect(b.logged.filter((l) => l.message.includes("registered by nobody") && JSON.stringify(l.fields ?? {}).includes("docs_"))).toEqual([]);
}, 60_000);

test("a job's edit of two changes is one Undo: one press takes both back, the read marks both taken back, and Undo all has nothing left", async () => {
  const b = await openTurnBed({ answers: [using("gm_time", { control: "pause", to: true }), { pieces: [{ text: "Paused the clock." }], end: "stop" }], off: ["rules/unsourced"] });
  beds.push(b);
  await playsWorld(b, inventedWorld());
  const started = await b.page<{ job: JobView }>("POST", `/api/v1/chats/${CHAT}/jobs`, { definition: "assistant", brief: "Pause the clock of this chat.", gate: false });
  const id = started.body.job.id;
  await ended(b, id);
  const paused = (): boolean => b.turns.store.user(USER).headState(CHAT).state.world.time.paused;
  expect(paused()).toBe(true);

  // A pause is the time control and the pin that holds the clock in its scene: two changes of one edit, each listed with the other.
  const listed = (await b.page<Changes>("GET", `/api/v1/jobs/${id}/changes`)).body.changes;
  expect(listed.map((c) => [c.together, c.undone])).toEqual([
    [[listed[1]?.id], false],
    [[listed[0]?.id], false],
  ]);
  const one = await b.page<{ recorded: string[] }>("POST", `/api/v1/jobs/${id}/changes/${listed[0]?.id}/undo`);
  expect(one.body.recorded.length).toBe(2);
  expect(paused()).toBe(false);
  expect((await b.page<Changes>("GET", `/api/v1/jobs/${id}/changes`)).body.changes.map((c) => c.undone)).toEqual([true, true]);
  expect((await b.page<{ recorded: string[] }>("POST", `/api/v1/jobs/${id}/undo`)).body.recorded).toEqual([]);
}, 60_000);
