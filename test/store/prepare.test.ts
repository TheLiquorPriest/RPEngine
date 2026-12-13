// The pass that makes a chat's states ready for the build that runs (`src/store/prepare.ts`): a read that names a chat must wait for
// it from RPE's first moment, whether or not RPE has said yet that it started.

import { expect, test } from "bun:test";
import { FoldAway } from "../../src/store/away";
import { Preparer, type PreparerDeps } from "../../src/store/prepare";

/** A store that holds one chat wanting the pass, made ready in `stretches` stretches; `folded` counts the stretches asked for. */
function rig(stretches: number): { preparer: Preparer; folded: () => number } {
  let folded = 0;
  const user = {
    unprepared: () => ["chat"],
    prepareNext: () => {
      folded++;
      return { at: `node-${folded}`, left: stretches - folded, changes: 1, wanted: stretches };
    },
    storeHeld: () => undefined,
  };
  const deps = { store: { user: () => user }, user: () => "owner", write: async (write: () => void) => write(), log: { info: () => undefined, warn: () => undefined } };
  return { preparer: new Preparer(deps as unknown as PreparerDeps), folded: () => folded };
}

test("a read that comes before RPE said it started begins the pass and waits for its chat", async () => {
  const { preparer, folded } = rig(3);
  let answered = false;
  const read = preparer.ready("owner", "chat").then(() => {
    answered = true;
  });
  // The pass is under way with the read's chat, and the read has not gone past it.
  expect(folded()).toBe(1);
  expect(preparer.preparing("owner", "chat")).not.toBeNull();
  await Promise.resolve();
  expect(answered).toBe(false);
  await read;
  expect(folded()).toBe(3);
  // RPE's own call once it listens finds the pass made, and makes none again.
  preparer.start();
  expect(folded()).toBe(3);
  expect(preparer.preparing("owner", "chat")).toBeNull();
});

test("Preparer surfaces persistent worker failure cleanly as a warning without running costly in-place folds on RPE's thread", async () => {
  let inPlaceAttempts = 0;
  const warned: string[] = [];
  const job = { user: "owner", node: "n-1" } as const;
  const user = {
    unprepared: () => ["chat"],
    prepareNext: () => {
      inPlaceAttempts++;
      throw new FoldAway(job, 1000, {
        awayFor: () => Promise.reject(new Error("worker unavailable")),
      });
    },
    storeHeld: () => undefined,
  };
  const deps = {
    store: { user: () => user },
    user: () => "owner",
    write: async (write: () => void) => write(),
    log: {
      info: () => undefined,
      warn: (message: string) => warned.push(message),
    },
  };
  const preparer = new Preparer(deps as unknown as PreparerDeps);
  await preparer.ready("owner", "chat");
  // `prepareNext` ran once inside `barred`, threw `FoldAway`, worker failed -> did NOT fall back to `inPlace`!
  expect(inPlaceAttempts).toBe(1);
  expect(warned.some((m) => m.includes("could not be made ready"))).toBe(true);
  expect(preparer.preparing("owner", "chat")).toBeNull();
});

test("Preparer resets its refusal budget after each stretch advances, while stopping repeated refusal within a single stretch", async () => {
  // 1. Five stretches that each refuse the same shared node once before succeeding: forward progress resets the budget so all 5 complete!
  let stretch = 0;
  let refusedForStretch = -1;
  let awayCalls = 0;
  const sharedJob = { user: "owner", node: "shared-node" } as const;
  const userOk = {
    unprepared: () => ["chat"],
    prepareNext: () => {
      if (refusedForStretch !== stretch) {
        refusedForStretch = stretch;
        throw new FoldAway(sharedJob, 1000, {
          awayFor: async () => {
            awayCalls++;
          },
        });
      }
      stretch++;
      return { at: `node-${stretch}`, left: 5 - stretch, changes: 1, wanted: 5 };
    },
    storeHeld: () => undefined,
  };
  const okWarned: string[] = [];
  const okPreparer = new Preparer({
    store: { user: () => userOk },
    user: () => "owner",
    write: async (write: () => void) => write(),
    log: { info: () => undefined, warn: (m: string) => okWarned.push(m) },
  } as unknown as PreparerDeps);
  await okPreparer.ready("owner", "chat");
  expect(stretch).toBe(5);
  expect(awayCalls).toBe(5);
  expect(okWarned).toEqual([]);

  // 2. One stuck stretch that repeatedly refuses the same node without advancing stops after 3 attempts with a warning and no in-place fallback.
  let stuckCalls = 0;
  const stuckWarned: string[] = [];
  const userStuck = {
    unprepared: () => ["chat"],
    prepareNext: () => {
      throw new FoldAway(sharedJob, 1000, {
        awayFor: async () => {
          stuckCalls++;
        },
      });
    },
    storeHeld: () => undefined,
  };
  const stuckPreparer = new Preparer({
    store: { user: () => userStuck },
    user: () => "owner",
    write: async (write: () => void) => write(),
    log: { info: () => undefined, warn: (m: string) => stuckWarned.push(m) },
  } as unknown as PreparerDeps);
  await stuckPreparer.ready("owner", "chat");
  expect(stuckCalls).toBe(3);
  expect(stuckWarned.some((m) => m.includes("could not be made ready"))).toBe(true);
});
