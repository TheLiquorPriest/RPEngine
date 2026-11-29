// RPE names every tool it can give any run (the tools port's `known`), so that RPH warns of a tool a definition lists only when nobody
// registers it: a job of no chat that runs the shipped `assistant` holds none of the chat's tools and is not warned of them, while a
// definition of his own that lists a tool nobody registers is still warned of that one alone. Played on the turn bed with the scripted
// model. Every name is invented.

import { afterEach, expect, test } from "bun:test";
import type { JobView } from "rp-harness/contract";
import { openTurnBed, type TurnBed, USER } from "./bed";

const beds: TurnBed[] = [];
afterEach(async () => {
  for (const b of beds.splice(0)) await b.close();
});

const NOBODY = "Tools an agent's definition lists are registered by nobody; it holds the rest.";

const TIDIER = `---
name: tidier
description: Tidies his notes.
model: default
tools: [world_query, cast_query, no_such_tool]
---
You tidy his notes.
`;

async function ended(b: TurnBed, id: string): Promise<JobView> {
  return await b.until(`job ${id} to end`, async () => {
    const job = await b.turns.harness.jobs.get(USER, id);
    return job?.ended !== undefined ? job : null;
  });
}

test("a job of no chat that runs the Assistant is not warned of the chat's tools, and a tool nobody registers is still warned of", async () => {
  const b = await openTurnBed({
    answers: [
      { pieces: [{ text: "Nothing is going on." }], end: "stop" },
      { pieces: [{ text: "Tidied." }], end: "stop" },
    ],
  });
  beds.push(b);
  const warned = () => b.logged.filter((l) => l.message === NOBODY).map((l) => l.fields);

  const assistant = await b.page<{ job: JobView }>("POST", "/api/v1/jobs", { definition: "assistant", brief: "List what is going on." });
  expect(assistant.status).toBe(200);
  await ended(b, assistant.body.job.id);
  expect(warned()).toEqual([]);

  const written = await b.page("PUT", "/api/v1/files/@global/.agents/tidier.md", { level: "global", text: TIDIER });
  expect(written.status).toBe(200);
  const own = await b.page<{ job: JobView }>("POST", "/api/v1/jobs", { definition: "tidier", brief: "Tidy my notes." });
  expect(own.status).toBe(200);
  await ended(b, own.body.job.id);
  expect(warned()).toEqual([{ agent: "tidier", tools: ["no_such_tool"] }]);
}, 60_000);
