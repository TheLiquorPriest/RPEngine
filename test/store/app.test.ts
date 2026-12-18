// The store on PostgreSQL (plan §4.5, 4.1.1.3 W2): opening writes nothing; every write runs inside
// a PostgreSQL transaction when requested; a read writes no snapshots until the next write; a rolled
// back transaction leaves no folded state behind, held or stored; and a bare database without the
// store's tables is refused plainly by `assertSchema()`.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { hashJson } from "../../src/shared/hash";
import { openTestPgDb, type TestPgDatabase } from "../helpers/pg-test";
import { migrateStore, missingStoreTables, STORE_MIGRATIONS, STORE_TABLES } from "../../src/store/schema";
import { openStore, type Store, type UserStore } from "../../src/store/store";
import { StoreSchemaError, type TurnRow } from "../../src/store/types";
import { engine, goTo, hashOf, inventedWorld, POV, registry, shown, tick, USER } from "./fixtures";

const world = inventedWorld();
const revision = hashJson(world);
const worlds = (r: string) => (r === revision ? world : undefined);

type Run = <T>(write: () => Promise<T>) => Promise<T>;

const PLACES = ["cellar", "market_square", "far_road", "common_room"];

async function script(s: UserStore, run: Run): Promise<TurnRow[]> {
  await run(() => s.createChat({ id: "c", revision }));
  const turns: TurnRow[] = [];
  for (const [i, place] of PLACES.entries()) {
    const t = await run(() => s.beginTurn({ chat: "c", kind: "normal" }));
    await run(() => s.addChanges(t.id, engine(tick(i + 1), goTo(POV, place))));
    await s.stateAt(t.id);
    turns.push(await run(() => s.tieTurn(t.id, { message: `m${i + 1}`, hash: hashOf(`Reply ${i + 1}.`), date: i + 1 })));
    await s.headState("c");
  }
  const head = turns[3];
  const second = turns[1];
  if (!head || !second) throw new Error("missing turns");
  const base = structuredClone((await s.stateAt(head.id)).state.world);
  await run(() => s.setBase(head.id, base));
  await run(() => s.addChanges(head.id, engine(goTo(POV, "cellar")).map((c) => ({ ...c, by: "player", source: "player" as const }))));
  const session = await run(() => s.openSession({ chat: "c", scene: "evening", turn: head.id }));
  await run(() => s.closeSession(session.id, head.id));
  await run(() => s.updateTurn(head.id, { intent: "rest", tokensIn: 10 }));
  const dropped = await run(() => s.beginTurn({ chat: "c", kind: "normal" }));
  await run(() => s.addChanges(dropped.id, engine(tick(99))));
  await run(() => s.dropStaged(dropped.id));
  await run(() => s.dropTurn(dropped.id));
  const swipe = await run(() => s.beginTurn({ chat: "c", kind: "swipe", target: "m2" }));
  await run(() => s.addChanges(swipe.id, engine(tick(7), goTo(POV, "far_road"))));
  await run(() => s.tieTurn(swipe.id, { message: "m2", hash: hashOf("Another second reply."), date: 9 }));
  const shownNow = [1, 2, 3, 4].map((n): [string, string, number] => (n === 2 ? ["m2", "Another second reply.", 9] : [`m${n}`, `Reply ${n}.`, n]));
  const report = await run(() => s.sync("c", shown(...shownNow)));
  expect(report.flipped.map((f) => f.to)).toEqual([swipe.id]);
  expect(report.rebased?.turns).toEqual([turns[2]?.id, head.id]);
  await run(() => s.branchChat({ id: "b", from: "c", map: { m1: "b1", m2: "b2", m3: "b3", m4: "b4" } }));
  await run(() => s.sync("b", shown(...shownNow.map(([id, text, date]): [string, string, number] => [id.replace("m", "b"), text, date]))));
  await (await s.view("c")).query(POV, "full");
  await (await s.view("b")).query("world", 2);
  await s.swipes("c", "m2");
  await s.isPlayed("c");
  return turns;
}

let pg: TestPgDatabase;

beforeEach(async () => {
  pg = await openTestPgDb({ maxConnections: 2 });
});

afterEach(async () => {
  await pg.close();
});

const snapshots = async (db = pg.db): Promise<number> =>
  Number((await db.get<{ n: string | number }>("SELECT count(*)::bigint AS n FROM snapshot"))?.n ?? -1);
const onPg = (db = pg.db, fingerprint?: string): Store =>
  openStore({ db, registry: registry(), worlds, snapshotEvery: 2, ...(fingerprint ? { fingerprint } : {}) });

describe("the store on PostgreSQL", () => {
  test("opens without writing, plays a chat inside transactions, and agrees with a second store and after restart", async () => {
    const before = await snapshots();
    const store = onPg();
    expect(await snapshots()).toBe(before);
    const otherPg = await openTestPgDb({ maxConnections: 2 });
    try {
      const own = onPg(otherPg.db);
      const inTx: Run = (write) => store.withTx(write);
      const straight: Run = (write) => write();
      await script(store.user(USER), inTx);
      await script(own.user(USER), straight);
      for (const chat of ["c", "b"]) {
        expect(hashJson((await store.user(USER).headState(chat)).state.world)).toBe(hashJson((await own.user(USER).headState(chat)).state.world));
        // After a restart too, from the snapshots stored on each.
        expect(hashJson((await onPg().user(USER).headState(chat)).state.world)).toBe(hashJson((await own.user(USER).headState(chat)).state.world));
      }
      expect((await store.user(USER).headState("c")).state.world.entities[POV]?.fields.place).toBe("cellar");
      own.close();
      store.close();
      // A store handed a database leaves it open: it is its owner's.
      expect(await pg.db.get<{ one: number }>("SELECT 1 AS one")).toEqual({ one: 1 });
    } finally {
      await otherPg.close();
    }
  });

  test("a read writes no snapshots, and the snapshots its fold finds are stored by the next write", async () => {
    const store = onPg();
    const s = store.user(USER);
    const inTx: Run = (write) => store.withTx(write);
    const turns = await script(s, inTx);
    const first = turns[0];
    if (!first) throw new Error("no first turn");
    // A correction on the first reply drops the snapshots after it.
    await inTx(() => s.addChanges(first.id, engine(tick(1))));
    const stored = await snapshots();
    const cold = onPg().user(USER);
    for (const reader of [s, cold]) {
      await reader.headState("c");
      await reader.headState("b");
      await reader.stateAt(first.id);
      (await reader.view("c")).query(POV, "full");
    }
    expect(await snapshots()).toBe(stored);
    await inTx(() => s.updateTurn(first.id, { intent: "noted" }));
    expect(await snapshots()).toBeGreaterThan(stored);
    expect(hashJson((await onPg().user(USER).headState("c")).state.world)).toBe(hashJson((await s.headState("c")).state.world));
  });

  test("a transaction the caller rolls back leaves no folded state behind, held or stored", async () => {
    const store = onPg();
    const s = store.user(USER);
    const inTx: Run = (write) => store.withTx(write);
    const turns = await script(s, inTx);
    const [first, , , head] = turns;
    if (!first || !head) throw new Error("missing turns");
    const states = async (u: UserStore): Promise<string[]> =>
      [await u.headState("c"), await u.stateAt(head.id), await u.stateAt(first.id)].map((f) => hashJson(f.state.world));
    const before = await states(s);
    const count = (await s.changes(head.id)).length;
    const failed = store.withTx(async () => {
      await s.addChanges(head.id, engine(goTo(POV, "market_square"), tick(45)));
      await s.addChanges(first.id, engine(tick(3)));
      expect((await s.headState("c")).state.world.entities[POV]?.fields.place).toBe("market_square");
      throw new Error("the caller's next step failed");
    });
    await expect(failed).rejects.toThrow("the caller's next step failed");
    expect(await s.changes(head.id)).toHaveLength(count);
    expect(await states(s)).toEqual(before);
    // The next write stores only what still holds: a store started afresh, and one folding from the start, agree.
    await inTx(() => s.updateTurn(head.id, { intent: "after" }));
    expect(await states(onPg().user(USER))).toEqual(before);
    expect(await states(onPg(pg.db, "another build").user(USER))).toEqual(before);
  });

  test("a database without the store's tables is refused plainly, and migrateStore is idempotent", async () => {
    const bare = await openTestPgDb({ maxConnections: 2 });
    try {
      for (const t of [...STORE_TABLES].reverse()) {
        await bare.db.run(`DROP TABLE IF EXISTS "${t}" CASCADE`);
      }
      expect(await missingStoreTables(bare.db)).toEqual([...STORE_TABLES]);
      const store = onPg(bare.db);
      await expect(store.assertSchema()).rejects.toThrow(StoreSchemaError);
      await expect(store.assertSchema()).rejects.toThrow("chat, message_link, session");
      expect(await migrateStore(bare.db)).toBe(STORE_MIGRATIONS.length);
      expect(await migrateStore(bare.db)).toBe(STORE_MIGRATIONS.length);
      await expect(store.assertSchema()).resolves.toBeUndefined();
    } finally {
      await bare.close();
    }
    expect(await missingStoreTables(pg.db)).toEqual([]);
  });
});
