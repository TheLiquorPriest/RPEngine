// The parts of RPH's contract kit that play the harness over a whole host, on RPE: standing sessions, saying and listening, and
// shared windows, with every optional port RPE gives declared (`RPE_GIVES`): its sessions' databases, the chat's line and its source,
// the characters `played` finds, and the chat's own windows' folder. And the names port's `near`, which the kit does not ask: where
// `played` finds nobody, the host gives the names nearest to what was said (the cast's characters for `character`, the groups for
// `ensemble`, none for any other definition).

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "bun:test";
import { KIT_PLAY_PARTS, kitPlaySeed, runKitPlay } from "rp-harness/testing/kit";
import { RPE_GIVES, rpeKitFactory } from "./kit-host";

for (const part of KIT_PLAY_PARTS) runKitPlay(`RPE, ${part}`, part, rpeKitFactory, RPE_GIVES);

test("RPE's names port gives the nearest names where `played` finds nobody: the cast's characters for `character`, no group where the cast names none, nothing for another definition", async () => {
  const seed = await kitPlaySeed();
  const place = await mkdtemp(join(tmpdir(), "rpe-kit-near-"));
  const host = await rpeKitFactory(seed, place);
  try {
    const names = host.env.names;
    expect(names?.near).toBeDefined();
    // The kit's cast holds a Wren Alder and a Tamsin; a name one letter off finds neither, and the nearest leads.
    expect(await names?.played?.(seed.scope, "Wrn Alder", "character")).toBeUndefined();
    expect((await names?.near?.(seed.scope, "character", "Wrn Alder"))?.[0]).toBe("Wren Alder");
    expect(await names?.near?.(seed.scope, "ensemble", "Wrn Alder")).toEqual([]);
    // A definition that plays no one is offered no names.
    expect(await names?.near?.(seed.scope, "kit-gm", "Wrn Alder")).toEqual([]);
  } finally {
    await host.close();
    await rm(place, { recursive: true, force: true });
  }
}, 60_000);
