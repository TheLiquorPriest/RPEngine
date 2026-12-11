// A Build model job a restart cut off (PlanChatUI-B5, RPH's seat): its job home keeps nothing of it in
// memory past the process, so Build reads it as interrupted ("run it again") and its RPH job of no chat
// never goes on by itself to spend calls whose proposals nothing would keep. Played through the
// stand-in Lumiverse and RPE as `compose()` puts it together, on the scripted model. Every name is
// invented.

import { afterEach, expect, test } from "bun:test";
import { gate } from "rp-harness/testing/rig";
import { JOBS_PATH } from "../../src/build/jobs/routes";
import { WORLDS_PATH } from "../../src/build/worlds-routes";
import type { JobSummary } from "../../src/shared/jobs";
import { openTurnBed, type TurnBed, USER } from "../turn/bed";

const beds: TurnBed[] = [];
afterEach(async () => {
  for (const b of beds.splice(0)) await b.close();
});

test("a Build model job whose kind does not resume across restarts is read as interrupted, and its RPH job makes no model call after the restart", async () => {
  const b = await openTurnBed({ answers: [{ pieces: [{ hold: gate() }, { text: "An entry." }] }, { pieces: [{ text: "Another entry." }] }] });
  beds.push(b);
  b.host.library.addBook({ id: "book-1", user: USER, name: "Port Alder", entries: [{ id: "e-1", book: "book-1", keys: ["mill"], content: "An old mill sits by the river." }] });
  const made = await b.page<{ world: { id: string } }>("POST", WORLDS_PATH, { name: "Fernwick", template: null });
  expect(made.status).toBe(200);
  const world = made.body.world.id;
  const started = await b.page<{ job: string }>("POST", JOBS_PATH, { world, kind: "import_lore", input: { bookIds: ["book-1"] } });
  expect(started.status).toBe(200);
  const attach = `build:job:${started.body.job}`;
  const rph = await b.until("its RPH job to be at its first call", async () => (b.model.requests.length === 1 ? (await b.turns.harness.jobs.list({ user: USER })).jobs.find((j) => j.attach?.includes(attach) === true) : undefined));
  expect(rph.state).toBe("running");

  await b.restart();
  // RPE's start: Build reads the job as interrupted, and RPH lists its job as interrupted, not taken up again.
  const after = await b.until("its RPH job to be found after the restart", async () => (await b.turns.harness.jobs.list({ user: USER })).jobs.find((j) => j.id === rph.id));
  expect(after.state).toBe("interrupted");
  const listed = await b.page<{ jobs: JobSummary[] }>("GET", `${JOBS_PATH}?world=${world}`);
  expect(listed.body.jobs.map((j) => [j.jobId, j.status])).toEqual([[started.body.job, "interrupted"]]);
  expect(b.model.requests).toHaveLength(1);
});
