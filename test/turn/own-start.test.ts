// A job he starts himself is claimed as his only once its chat is placed, as RPH starts it (`placingJobs`): an agent's job of the same
// chat that RPH builds while the chat is still being placed does not take his start's place, and with it his reach. Every name is invented.

import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import type { Harness, JobView } from "rp-harness/contract";
import { placingJobs } from "../../src/turn/lane";
import { type Expected, OwnJobs } from "../../src/turn/own-jobs";

test("an agent's job built while his start's chat is being placed does not take his place; his own job, started after, is his", async () => {
  const db = new Database(":memory:");
  db.run("CREATE TABLE own_job (user TEXT NOT NULL, session TEXT NOT NULL, job TEXT NOT NULL, gate INTEGER NOT NULL, started INTEGER NOT NULL, PRIMARY KEY (user, session))");
  const own = new OwnJobs({ db, writes: { run: async () => undefined } as never, log: { debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined }, now: () => 1, jobs: () => ({ list: async () => ({ jobs: [] }) }) });
  const scope = { user: "user-wren", chat: "chat-gannet", session: "" };
  const { promise: placing, resolve: placed } = Promise.withResolvers<void>();
  // RPH builds his job's tools as it starts it: the run of his job's session asks whether it is his.
  let his: boolean | undefined;
  const harness = { jobs: { start: async () => {
    his = await own.reaches({ ...scope, session: "session-his" });
    return { id: "job-his" } as JobView;
  } } } as unknown as Harness;
  const jobs = placingJobs(harness, () => placing).jobs;

  let expected: Expected | undefined;
  const started = jobs.start(scope, { agent: "assistant", brief: "Look into the ferry." }, () => {
    expected = own.expect({ user: scope.user, chat: scope.chat, agent: "assistant" });
  });
  // While the chat is placed, an agent's job of the same chat with no turn is built: it is not his.
  expect(await own.reaches({ ...scope, session: "session-agent" })).toBe(false);
  expect(expected).toBeUndefined();
  placed();
  await started;
  expect(his).toBe(true);
});
