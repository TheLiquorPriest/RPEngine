// RPH's state as RPE keeps it (`kvStore`; plan Appendix B, `kv`): every call is kept under the user its scope
// names, whoever this RPE serves, so two users' values under one key stay apart, a change to one user's key
// sees only his value, and a list gives a user his own keys alone. Every name is invented.

import { expect, test } from "bun:test";
import type { JobState, JobView } from "../../src/shared/host-contracts";
import type { JsonValue } from "rp-harness/contracts";
import { WriteQueue } from "../../src/app/database";
import { kvStore } from "../../src/turn/kv";
import { storeUsers } from "../../src/turn/kv";
import { openTestPgDb } from "../helpers/pg-test";

const KEY = "jobs/kept/job-ledger";
const DAY = "usage/days/2026-11-15";

test("the store port takes the user from the scope", async () => {
  const { db, close } = await openTestPgDb();
  const writes = new WriteQueue(db, 50);
  try {
    const store = kvStore(db, writes);
    // One user's alone, as RPH gives it for his day's counts; the other's a chat's, as RPH gives it for a run.
    const ada = { user: "user-ada" };
    const bo = { user: "user-bo", chat: "chat-harbor", session: "session-1", turn: "turn-1" };
    const add = (n: number) => (current: JsonValue | undefined): JsonValue => (typeof current === "number" ? current : 0) + n;
    await store.set(ada, KEY, { brief: "Tally the casks." });
    await store.set(bo, KEY, { brief: "Count the nets." });
    await Promise.all([store.update(ada, DAY, add(2)), store.update(bo, DAY, add(7)), store.update(ada, DAY, add(3))]);
    expect(await Promise.all([store.get(ada, KEY), store.get(bo, KEY), store.get(ada, DAY), store.get(bo, DAY)])).toEqual([{ brief: "Tally the casks." }, { brief: "Count the nets." }, 5, 7]);
    expect((await store.list(ada, "")).sort()).toEqual([KEY, DAY].sort());
    expect(await store.list(bo, "jobs/")).toEqual([KEY]);

    await store.delete(bo, KEY);
    expect([await store.get(ada, KEY), await store.get(bo, KEY)]).toEqual([{ brief: "Tally the casks." }, undefined]);
    // A user with nothing kept reads and lists nothing of anyone's.
    expect([await store.get({ user: "user-cy" }, KEY), await store.list({ user: "user-cy" }, "")]).toEqual([undefined, []]);
  } finally {
    await writes.close();
    await close();
  }
});

test("the job records stand in their own table, each under its user, and the users it holds are whose jobs a restart may have cut off", async () => {
  const { db, close } = await openTestPgDb();
  const usage = { calls: 0, input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };
  const job = (user: string, id: string, started: number, state: JobState): JobView => ({ id, agent: "historian", brief: "Tally the casks.", state, scope: { user, chat: "chat-harbor", session: "session-1" }, startedBy: "user", started, usage });
  const records = [job("user-ada", "job-cask", 1_000, "done"), job("user-ada", "job-net", 2_000, "running"), job("user-bo", "job-cask", 1_500, "failed")];
  const writes = new WriteQueue(db, 50);
  try {
    const store = kvStore(db, writes);
    const ada = { user: "user-ada" };
    for (const j of records) await store.jobs.set({ user: j.scope.user }, j);
    await store.set(ada, "jobs/switches", { off: false, held: false });
    expect((await store.jobs.list(ada, {})).jobs).toEqual([records[1], records[0]]);
    expect(await store.jobs.get({ user: "user-bo" }, "job-cask")).toEqual(records[2]);
    expect(await store.list(ada, "jobs/")).toEqual(["jobs/switches"]);
    // A page and the one after it, and the states asked for.
    const first = await store.jobs.list(ada, { limit: 1 });
    expect([first.jobs.map((j) => j.id), (await store.jobs.list(ada, { limit: 1, cursor: first.next! })).jobs.map((j) => j.id)]).toEqual([["job-net"], ["job-cask"]]);
    expect((await store.jobs.list(ada, { states: ["done"] })).jobs.map((j) => j.id)).toEqual(["job-cask"]);
    // A user whose only record is a job's is still one the store holds.
    await store.jobs.set({ user: "user-cy" }, job("user-cy", "job-cask", 3_000, "queued"));
    expect(await storeUsers(db)).toEqual(["user-ada", "user-bo", "user-cy"]);
  } finally {
    await writes.close();
    await close();
  }
});
