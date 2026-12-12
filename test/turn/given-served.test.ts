// Every view a shipped definition's `given:` names is served: at a chat's newest turn, the Agents page's read of what each definition is
// given finds every name of RPE's that each shipped definition lists, none missing (RPH's own kinds it finds itself at the run). A job
// he starts that runs the Assistant's definition is given its `talk:gate` in a job's words, with no warn, of a chat or of none. Played
// on the turn bed with the scripted model. Every name is invented.

import { afterEach, expect, test } from "bun:test";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import type { JobView } from "rp-harness/contract";
import type { ApiRoutes } from "../../src/shared/api";
import { inventedWorld } from "../store/fixtures";
import { CHAT, CONNECTION, openTurnBed, PRESET, playsWorld, replying, settledTurn, type TurnBed, USER } from "./bed";

const beds: TurnBed[] = [];
afterEach(async () => {
  for (const b of beds.splice(0)) await b.close();
});

const SHIPPED = (await readdir(join(import.meta.dir, "../../guidance/.agents"), { withFileTypes: true })).filter((e) => e.isDirectory() && !e.name.startsWith("_")).map((e) => e.name);

/** The job once it has ended. */
async function ended(b: TurnBed, id: string): Promise<JobView> {
  return await b.until(`job ${id} to end`, async () => {
    const job = await b.turns.harness.jobs.get(USER, id);
    return job?.ended !== undefined ? job : null;
  });
}

const NOT_GIVEN = "A job's agent was not given what nobody could find.";

test("at a chat's newest turn, every name of RPE's a shipped definition is given is found", async () => {
  const b = await openTurnBed({ answers: [replying("The tide turns.")], off: ["rules/unsourced"] });
  beds.push(b);
  await playsWorld(b, inventedWorld());
  await played(b);
  const given = await b.page<ApiRoutes["GET /api/v1/chats/:chat/given"]["reply"]>("GET", `/api/v1/chats/${CHAT}/given`);
  expect(given.status).toBe(200);
  const shipped = given.body.definitions.filter((d) => SHIPPED.includes(d.name));
  expect(shipped.map((d) => d.name).sort()).toEqual([...SHIPPED].sort());
  // A start for one batch is handed nothing; one that puts a record in order is handed what waits, the whole mind and the outline, each found.
  const purposes = new Map(shipped.find((d) => d.name === "character")?.purposes.map((p) => [p.name, p.given]) ?? []);
  expect(purposes.get("batch")).toEqual([]);
  expect(purposes.get("in-order")?.map((g) => [g.name, g.found])).toEqual([
    ["cast:self(take-in)", true],
    ["cast:self(mind:all)", true],
    ["cast:self(outline)", true],
  ]);
  expect(Object.fromEntries(shipped.filter((d) => d.missing.length > 0).map((d) => [d.name, d.missing]))).toEqual({});
}, 60_000);

/** Plays one turn of the bed's chat, so the chat has a scene to give. */
async function played(b: TurnBed): Promise<void> {
  b.host.send(CHAT, "I watch the harbour.");
  const out = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
  expect(out.error).toBeNull();
  await settledTurn(b, out.generationId!);
}

test("a job that runs the Assistant's definition, of a chat or of none, is told it is a job and given every view it names, with no warn", async () => {
  const b = await openTurnBed({ answers: [replying("The tide turns."), { pieces: [{ text: "Done." }], end: "stop" }, { pieces: [{ text: "Done too." }], end: "stop" }], off: ["rules/unsourced"] });
  beds.push(b);
  await playsWorld(b, inventedWorld());
  await played(b);
  for (const [path, at] of [[`/api/v1/chats/${CHAT}/jobs`, "of the chat"], ["/api/v1/jobs", "of no chat"]] as const) {
    const before = b.model.requests.length;
    const started = await b.page<{ job: JobView }>("POST", path, { definition: "assistant", brief: "List what is going on." });
    expect({ at, status: started.status }).toEqual({ at, status: 200 });
    const job = await ended(b, started.body.job.id);
    expect({ at, missing: job.missing ?? [] }).toEqual({ at, missing: [] });
    const sent = JSON.stringify(b.model.requests.slice(before).map((r) => r.messages));
    expect(sent).toContain("This is a job, not a thread");
    // A job of no chat is told that the chat's own views have no chat to come from.
    if (at === "of no chat") expect(sent).toContain("There is no chat here, so there is no world:spot to give.");
  }
  expect(b.logged.filter((l) => l.message === NOT_GIVEN)).toEqual([]);
}, 60_000);
