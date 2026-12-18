// The pass that makes a chat's states ready for the build that runs (`src/store/prepare.ts`): a read that names a chat must wait for
// it from RPE's first moment, whether or not RPE has said yet that it started.

import { expect, test } from "bun:test";
import { Preparer, type PreparerDeps } from "../../src/store/prepare";

/** A store that holds one chat wanting the pass, made ready in `stretches` stretches; `folded` counts the stretches asked for. */
function rig(stretches: number): { preparer: Preparer; folded: () => number; stored: () => number } {
  let folded = 0;
  let stored = 0;
  const user = {
    unprepared: async () => ["chat"],
    prepareNext: async () => {
      folded++;
      return { at: `node-${folded}`, left: stretches - folded, changes: 1, wanted: stretches };
    },
    storeHeld: async () => {
      stored++;
    },
  };
  const deps = {
    store: { user: () => user, projections: { enqueue: undefined, settled: async () => undefined } },
    user: () => "owner",
    write: async (write: () => Promise<void> | void) => {
      await write();
    },
    log: { info: () => undefined, warn: () => undefined },
  };
  return { preparer: new Preparer(deps as unknown as PreparerDeps), folded: () => folded, stored: () => stored };
}

test("a read that comes before RPE said it started begins the pass and waits for its chat", async () => {
  const { preparer, folded, stored } = rig(3);
  let answered = false;
  const read = preparer.ready("owner", "chat").then(() => {
    answered = true;
  });
  // Yield once for the async `unprepared()` list to load; the pass is under way with the read's chat, and the read has not gone past it.
  await Promise.resolve();
  await Promise.resolve();
  expect(preparer.preparing("owner", "chat")).not.toBeNull();
  expect(answered).toBe(false);
  await read;
  expect(folded()).toBe(3);
  expect(stored()).toBe(3);
  // RPE's own call once it listens finds the pass made, and makes none again.
  preparer.start();
  expect(folded()).toBe(3);
  expect(preparer.preparing("owner", "chat")).toBeNull();
});

test("Preparer surfaces a failing stretch cleanly as a warning and still resolves waiting reads", async () => {
  let attempts = 0;
  const warned: string[] = [];
  const user = {
    unprepared: async () => ["chat"],
    prepareNext: async () => {
      attempts++;
      throw new Error("snapshot preparation failed");
    },
    storeHeld: async () => undefined,
  };
  const deps = {
    store: { user: () => user, projections: { enqueue: undefined, settled: async () => undefined } },
    user: () => "owner",
    write: async (write: () => Promise<void> | void) => {
      await write();
    },
    log: {
      info: () => undefined,
      warn: (message: string) => warned.push(message),
    },
  };
  const preparer = new Preparer(deps as unknown as PreparerDeps);
  await preparer.ready("owner", "chat");
  expect(attempts).toBe(1);
  expect(warned.some((m) => m.includes("could not be made ready"))).toBe(true);
  expect(preparer.preparing("owner", "chat")).toBeNull();
});

test("Preparer stops with a warning if a stretch makes no forward progress", async () => {
  let attempts = 0;
  const warned: string[] = [];
  const user = {
    unprepared: async () => ["chat"],
    prepareNext: async () => {
      attempts++;
      return { at: "node-1", left: 5, changes: 0, wanted: 5 };
    },
    storeHeld: async () => undefined,
  };
  const deps = {
    store: { user: () => user, projections: { enqueue: undefined, settled: async () => undefined } },
    user: () => "owner",
    write: async (write: () => Promise<void> | void) => {
      await write();
    },
    log: { info: () => undefined, warn: (m: string) => warned.push(m) },
  };
  const preparer = new Preparer(deps as unknown as PreparerDeps);
  await preparer.ready("owner", "chat");
  expect(attempts).toBe(2);
  expect(warned.some((m) => m.includes("could not be made ready"))).toBe(true);
  expect(preparer.preparing("owner", "chat")).toBeNull();
});
