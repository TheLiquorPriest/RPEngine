// A job the user starts himself reaches the Assistant's families as a thread does (the owner's ruling for patch 3.2.1.3.01), played on
// the turn bed with the scripted runner. Unenrolled writes and answers refuse. The R fixture separately issues an admission for
// a write during the job and checks the job's own history and Undo. Every name is invented.

import { afterEach, expect, test } from "bun:test";
import type { JobView, JsonObject } from "rp-harness/contract";
import type { RecordedRequest } from "rp-harness/testing/rig";
import type { ApiRoutes } from "../../src/shared/api";
import { bindDesk, talkOffer } from "../assistant/talk";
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

test("a job of his own reaches the Assistant's families: its write is on its changes with an Undo, its reads give the GM view, a stop waits for his word", async () => {
  const b = await openTurnBed({
    answers: [
      // A read of the GM view, a write, a stop that waits for his word, its report.
      using("gm_read", { part: "entities", id: "bram" }),
      using("gm_time", { control: "pause", to: true }),
      using("owner_job_cancel", { job: "job-none" }),
      { pieces: [{ text: "Paused the clock; Bram keeps the inn." }], end: "stop" },
    ],
    off: ["rules/unsourced"],
  });
  beds.push(b);
  await playsWorld(b, inventedWorld());
  const desk = await bindDesk(b);
  desk.state.nested = true;

  const started = await b.page<{ job: JobView }>("POST", `/api/v1/chats/${CHAT}/jobs`, { definition: "assistant", brief: "Pause the clock of this chat." });
  expect(started.status).toBe(200);
  const id = started.body.job.id;
  // Without an enrolled owner lane the answer must leave the question parked.
  const asked = await b.until("the job's question", async () => (await b.page<Questions>("GET", `/api/v1/jobs/${id}/questions`)).body.questions.find((q) => q.state === "waiting") ?? null);
  expect(asked).toMatchObject({ tool: "owner_job_cancel", lane: "assistant", args: { job: "job-none" } });
  expect((await b.page("POST", `/api/v1/jobs/${id}/questions/${asked.id}/answer`, { go: false, reason: "Leave the other jobs be." })).status).toBe(503);
  expect((await b.page<Questions>("GET", `/api/v1/jobs/${id}/questions`)).body.questions.find(q => q.id === asked.id)?.state).toBe("waiting");

  const sent = b.model.requests;
  // In a job's words; the read gives the GM view.
  expect(JSON.stringify(sent[0]?.messages)).toContain("This is a job, not a thread");
  expect(results(sent[1])[0]).toContain("Bram");
  expect(sent).toHaveLength(3);
  expect(desk.last()).toBeUndefined();
  expect((await b.page<Changes>("GET", `/api/v1/jobs/${id}/changes`)).body.changes).toEqual([]);
  const offer = await talkOffer(b, started.body.job.scope);
  expect((await offer.call("gm_time", { control: "pause", to: true }))?.error).toBeUndefined();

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

  // The job held every tool its definition lists: the docs tools among them.
  expect(b.logged.filter((l) => l.message.includes("registered by nobody") && JSON.stringify(l.fields ?? {}).includes("docs_"))).toEqual([]);
}, 60_000);

test("a job's edit of two changes is one Undo: one press takes both back, the read marks both taken back, and Undo all has nothing left", async () => {
  const b = await openTurnBed({ answers: [], off: ["rules/unsourced"] });
  const held = b.model.gate();
  b.model.add(using("gm_time", { control: "pause", to: true }), { pieces: [{ hold: held }, { text: "Paused the clock." }], end: "stop" });
  beds.push(b);
  await playsWorld(b, inventedWorld());
  (await bindDesk(b)).state.nested = true;
  const started = await b.page<{ job: JobView }>("POST", `/api/v1/chats/${CHAT}/jobs`, { definition: "assistant", brief: "Pause the clock of this chat." });
  const id = started.body.job.id;
  const paused = (): boolean => b.turns.store.user(USER).headState(CHAT).state.world.time.paused;
  try {
    await b.until("the protected call to finish", () => b.model.requests.length === 2 ? true : null);
    expect(paused()).toBe(false);
    const offer = await talkOffer(b, started.body.job.scope);
    expect((await offer.call("gm_time", { control: "pause", to: true }))?.error).toBeUndefined();
  } finally {
    held.open();
  }
  expect((await ended(b, id)).state).toBe("done");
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
