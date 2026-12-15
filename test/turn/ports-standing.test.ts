// The parts of RPH's contract kit that play the harness over a whole host, on RPE: standing sessions, saying and listening, and
// shared windows, with every optional port RPE gives declared (`RPE_GIVES`): its sessions' databases, the chat's line and its source,
// the characters `played` finds, and the chat's own windows' folder. And the names port's `near`, which the kit does not ask: where
// `played` finds nobody, the host gives the names nearest to what was said (the groups for `ensemble`, the cast's characters for every
// other definition, as `played` looks for one).

import { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, spyOn, test } from "bun:test";
import { KIT_PLAY_PARTS, kitPlaySeed, runKitPlay } from "rp-harness/testing/kit";
import { dataPaths } from "../../src/app/config";
import { RPE_GIVES, rpeKitFactory } from "./kit-host";

for (const part of KIT_PLAY_PARTS) runKitPlay(`RPE, ${part}`, part, rpeKitFactory, RPE_GIVES);

test("failed kit setup after mounting closes both writers and removes the unfinished place", async () => {
  const seed = await kitPlaySeed();
  const place = await mkdtemp(join(tmpdir(), "rpe-kit-setup-"));
  // Capture the writers at setup. A reader can also close the same file.
  const run = spyOn(Database.prototype, "run");
  try {
    const failure = new Error("seed unavailable");
    const broken = {
      ...seed,
      get files(): never {
        throw failure;
      },
    };
    await expect(rpeKitFactory(broken, place)).rejects.toThrow(failure);
    const writers = run.mock.calls.flatMap(([sql], i) => sql === "PRAGMA journal_mode = WAL" ? [run.mock.contexts[i] as Database] : []);
    const writer = writers.find((db) => db.filename === dataPaths(join(place, "rpe")).database);
    const standin = writers.find((db) => db.filename.endsWith("lumiverse.db"));
    expect(writer).toBeDefined();
    expect(standin).toBeDefined();
    expect(() => writer!.run("SELECT 1")).toThrow(/closed/);
    expect(() => standin!.run("SELECT 1")).toThrow(/closed/);
    expect(existsSync(dirname(standin!.filename))).toBe(false);
    expect(await readdir(place)).toEqual([]);
  } finally {
    run.mockRestore();
    await rm(place, { recursive: true, force: true });
  }
});

test("RPE's names port gives the nearest names where `played` finds nobody: the cast's characters for a definition that plays one, no group where the cast names none", async () => {
  const seed = await kitPlaySeed();
  const place = await mkdtemp(join(tmpdir(), "rpe-kit-near-"));
  await using cleanup = new AsyncDisposableStack();
  cleanup.defer(() => rm(place, { recursive: true, force: true }));
  const host = await rpeKitFactory(seed, place);
  cleanup.defer(() => host.close());
  const names = host.env.names;
  expect(names?.near).toBeDefined();
  // The kit's cast holds a Wren Alder and a Tamsin; a name one letter off finds neither, and the nearest leads.
  expect(await names?.played?.(seed.scope, "Wrn Alder", "character")).toBeUndefined();
  expect((await names?.near?.(seed.scope, "character", "Wrn Alder"))?.[0]).toBe("Wren Alder");
  expect(await names?.near?.(seed.scope, "ensemble", "Wrn Alder")).toEqual([]);
  // Any other definition is offered the cast's nearest names too, as `played` would look for one of them.
  expect(await names?.played?.(seed.scope, "Wrn Alder", "kit-character")).toBeUndefined();
  expect((await names?.near?.(seed.scope, "kit-character", "Wrn Alder"))?.[0]).toBe("Wren Alder");
}, 60_000);
