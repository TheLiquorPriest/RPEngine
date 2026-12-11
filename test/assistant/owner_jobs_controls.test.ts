// The Assistant's `owner_jobs` family, the Jobs page's other controls: each of these tools is called once through a talk of a chat, as RPH calls a host
// tool, and answers true: a job paused, let go and spoken to, one that waits for a place held and let go, a job a restart interrupted resumed, one that
// stopped at its limit carried on, the switches read and set, and a character's own agent started to take in what it has perceived. Played through the
// stand-in Lumiverse on the scripted model. Every name is invented.

import { afterEach, expect, test } from "bun:test";
import type { JsonObject, JsonValue, ToolResult } from "rp-harness/contract";
import { type Answer, gate } from "rp-harness/testing/rig";
import { addCharacter } from "../../src/cast/record";
import { CHAT, openTurnBed, type TurnBed, USER } from "../turn/bed";
import { dataOf, linesOf, TALK_OF_CHAT, talkOffer } from "./talk";

const beds: TurnBed[] = [];
afterEach(async () => {
  for (const b of beds.splice(0)) await b.close();
});

/** A job's one call, held until the test lets it go (never, unless the job is cancelled), then its words. */
const holding = (text: string): Answer => ({ pieces: [{ hold: gate() }, { text }] });

function isObject(value: JsonValue | undefined): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The id of the job an answer carried. */
function jobIdOf(answer: ToolResult | undefined): string {
  const first = dataOf(answer)[0];
  const job = isObject(first) ? first.job : undefined;
  if (!isObject(job) || typeof job.id !== "string") throw new Error("the answer carried no job");
  return job.id;
}

/** An answer that is true: no error, and a line that says what it did. */
function true_(name: string, answer: ToolResult | undefined): void {
  expect({ name, error: answer?.error, said: linesOf(answer).length > 0, lines: answer?.error ? linesOf(answer) : [] }).toEqual({ name, error: undefined, said: true, lines: [] });
}

test("every job control of the Jobs page answers true when it is called once through a talk of a chat", async () => {
  const b = await openTurnBed({ global: "durable:\n  resumeJobs: false\njobs:\n  atOnce: 2\n", answers: [holding("one"), holding("two"), holding("three"), { pieces: [{ text: "Resumed." }] }, { pieces: [{ text: "Taken in." }] }] });
  beds.push(b);
  await b.app.writes.run((db) => addCharacter(db, USER, CHAT, "Bram", 1));
  const offer = await talkOffer(b, TALK_OF_CHAT);
  const start = async (brief: string): Promise<string> => jobIdOf(await offer.call("owner_job_start", { agent: "historian", brief }));

  // Two jobs run at once by default, so the third waits for a place.
  const first = await start("Tally the first log.");
  const second = await start("Tally the second log.");
  const third = await start("Tally the third log.");
  expect((await b.turns.harness.jobs.get(USER, third))?.state).toBe("queued");

  true_("owner_job_pause", await offer.call("owner_job_pause", { job: first }));
  true_("owner_job_release", await offer.call("owner_job_release", { job: first }));
  true_("owner_job_word", await offer.call("owner_job_word", { job: first, text: "Mind the spring nights." }));
  true_("owner_job_hold", await offer.call("owner_job_hold", { job: third }));
  true_("owner_job_release", await offer.call("owner_job_release", { job: third }));
  true_("owner_jobs_switches", await offer.call("owner_jobs_switches", {}));
  true_("owner_jobs_switch", await offer.call("owner_jobs_switch", { held: true }));
  true_("owner_jobs_switch", await offer.call("owner_jobs_switch", { held: false }));
  true_("cast_take_in", await offer.call("cast_take_in", { characters: ["Bram"] }));
  true_("cast_put_in_order", await offer.call("cast_put_in_order", { characters: ["Bram"] }));

  // A restart interrupts what runs (durable.resumeJobs is off): the user resumes one.
  await b.restart();
  const after = await talkOffer(b, TALK_OF_CHAT);
  await b.until("the first job to be listed as interrupted", async () => ((await b.turns.harness.jobs.get(USER, first))?.state === "interrupted" ? true : null));
  true_("owner_job_resume", await after.call("owner_job_resume", { job: first }));
}, 60_000);

test("owner_job_carry_on goes on with a job that stopped, with more of a limit named", async () => {
  const b = await openTurnBed({ answers: [{ pieces: [{ text: "First nights." }, { call: "chat_read", args: { from: 0, to: 1 } }] }, { pieces: [{ text: "Done." }] }, { pieces: [{ text: "Done again." }] }] });
  beds.push(b);
  const offer = await talkOffer(b, TALK_OF_CHAT);
  const job = jobIdOf(await offer.call("owner_job_start", { agent: "historian", brief: "Tally the storm nights.", limits: { calls: 1 } }));
  await b.until("the job to stop", async () => {
    const view = await b.turns.harness.jobs.get(USER, job);
    return view !== undefined && view.state !== "queued" && view.state !== "running" ? view : null;
  });
  true_("owner_job_carry_on", await offer.call("owner_job_carry_on", { job, limits: { calls: 3 } }));
}, 30_000);
