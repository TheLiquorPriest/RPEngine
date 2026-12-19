// World documents by revision on PostgreSQL: a chat that plays a real world folds over the
// document the store keeps for its revision, whether put through the store or copied from migrated
// `world_file` rows.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { hashJson } from "../../src/shared/hash";
import { openTestPgDb, type TestPgDatabase } from "../helpers/pg-test";
import { openStore } from "../../src/store/store";
import { applyUnchecked } from "../../src/store/fold";
import { WORLD_DOCS_DEFAULTS, sha256Of, storedWorlds, type WorldChange } from "../../src/store/worlds";
import { engine, goTo, inventedWorld, POV, registry, tick, USER } from "./fixtures";

const world = inventedWorld();
const revision = hashJson(world);

let pg: TestPgDatabase;

beforeEach(async () => {
  pg = await openTestPgDb({ maxConnections: 2 });
});

afterEach(async () => {
  await pg.close();
});

describe("world documents by revision", () => {
  test("a chat on a revision put through the store takes an engine change", async () => {
    const db = pg.db;
    const store = openStore({ db, registry: registry(), worlds: storedWorlds(db) });
    const s = store.user(USER);
    expect(await s.putWorld(revision, world)).toBe(true);
    expect(await s.putWorld(revision, { ...world, name: "Another name" })).toBe(false);
    expect((await s.worldDoc(revision))?.name).toBe(world.name);
    expect((await s.worldRevisions()).map((r) => [r.revision, r.world])).toEqual([[revision, world.id]]);

    await s.createChat({ id: "c1", world: world.id, revision });
    const start = (await s.headState("c1")).state.world.clock;
    const t = await s.beginTurn({ chat: "c1", kind: "normal" });
    const { changes, state } = await s.addChanges(t.id, engine(goTo(POV, "market_square"), tick(30)));
    expect(changes.map((c) => [c.applied, c.reports])).toEqual([
      [true, []],
      [true, []],
    ]);
    expect(state.world.revision).toBe(revision);
    expect(state.world.clock).toBe(start + 30);
    expect(state.world.entities[POV]?.fields.place).toBe("market_square");
  });

  test("the revisions the migration carried in world_file are copied into world_part once", async () => {
    const db = pg.db;
    const bytes = (value: unknown): Uint8Array => new TextEncoder().encode(JSON.stringify(value));
    const carry = async (user: string, worldId: string, file: string, data: Uint8Array): Promise<void> => {
      await db.run(
        'INSERT INTO world_file ("user", world, file, bytes, sha256, run) VALUES (?, ?, ?, ?, ?, ?)',
        [user, worldId, file, data, sha256Of(data), "run-1"],
      );
    };
    await carry(USER, world.id, `rev/${revision}.json`, bytes(world));
    await carry(USER, world.id, "index.json", bytes({ id: world.id, head: revision, revisions: [revision] }));
    await carry(USER, world.id, `rev/${"0".repeat(32)}.json`, new TextEncoder().encode("{ not json"));
    await carry("user-b", "w_other", `rev/${"1".repeat(32)}.json`, bytes({ ...world, id: "w_other" }));

    const store = openStore({ db, registry: registry(), worlds: storedWorlds(db) });
    const s = store.user(USER);
    expect(await s.copyMigratedWorlds()).toEqual({ added: 1, held: 0, unreadable: [{ world: world.id, revision: "0".repeat(32) }] });
    expect(await s.copyMigratedWorlds()).toEqual({ added: 0, held: 1, unreadable: [{ world: world.id, revision: "0".repeat(32) }] });
    expect((await s.worldRevisions(world.id)).map((r) => r.revision).sort()).toEqual([revision, "0".repeat(32)].sort());
    expect(await s.worldDoc("1".repeat(32))).toBeNull();

    await s.createChat({ id: "c1", world: world.id, revision });
    const t = await s.beginTurn({ chat: "c1", kind: "normal" });
    expect((await s.addChanges(t.id, engine(tick(15)))).changes[0]?.applied).toBe(true);
  });

  test("a chat on a revision nobody kept is refused plainly, as before", async () => {
    const db = pg.db;
    const s = openStore({ db, registry: registry(), worlds: storedWorlds(db) }).user(USER);
    await s.createChat({ id: "c1", world: world.id, revision });
    const t = await s.beginTurn({ chat: "c1", kind: "normal" });
    await expect(s.addChanges(t.id, engine(tick(15)))).rejects.toThrow(`the world revision ${revision} is not available`);
  });

  test("a revision's bytes come back as received; its id is their hash", async () => {
    const db = pg.db;
    const s = openStore({ db, registry: registry(), worlds: storedWorlds(db) }).user(USER);
    const bytes = new TextEncoder().encode(JSON.stringify(world, null, 4));
    const kept = await s.worlds.putRevision(world.id, bytes);
    expect(kept).toEqual({ revision, added: true });
    expect(await s.worlds.revisionBytes(revision)).toEqual(bytes);
    expect((await s.worlds.part(world.id, `rev/${revision}.json`))?.sha256).toBe(sha256Of(bytes));
    expect((await s.worlds.putRevision(world.id, JSON.stringify(world))).added).toBe(false);
    expect(await s.worlds.revisionBytes(revision)).toEqual(bytes);
  });

  test("a fold holds more revisions than the LRU and missing marker inputs are reports", async () => {
    expect(WORLD_DOCS_DEFAULTS.kept).toBe(256);
    const db = pg.db, worlds = storedWorlds(db, { kept: 2 });
    const store = openStore({ db, registry: registry(), worlds }), s = store.user(USER);
    const ids = [];
    for (let i = 0; i < 12; i++) ids.push((await s.worlds.putRevision(world.id, JSON.stringify({ ...world, name: "Island " + i }))).revision);
    await s.createChat({ id: "harbor", world: world.id, revision: ids[0]! });
    const { state } = await s.headState("harbor");
    const held = await store.ensureWorlds(ids);
    expect(held.size).toBeGreaterThanOrEqual(12);
    worlds.drop();
    expect((await store.projections.after(USER, "harbor"))?.view.state.world.revision).toBe(ids[0]!);
    const marker = { op: "store.marker", value: { kind: "time", control: "pause", scope: { all: true }, to: true }, turn: "t", n: 1, by: null };
    for (const missing of [ids[0]!, "lost"]) {
      const copy = structuredClone(state);
      copy.world.packs.engine = { definitions: "lost" };
      const [result] = applyUnchecked({ ...store.env, worlds: id => id === missing ? undefined : held.get(id) }, copy, [marker]);
      expect(result).toMatchObject({ applied: false, reports: [{ code: "unknown_revision", values: { revision: missing } }] });
    }
  });

  test("past worldsKept the oldest revision is read again from PostgreSQL", async () => {
    const db = pg.db;
    const s = openStore({ db, registry: registry(), worlds: storedWorlds(db) }).user(USER);
    const read = storedWorlds(db, { kept: 2 });
    const ids: string[] = [];
    for (const name of ["A", "B", "C"]) {
      ids.push((await s.worlds.putRevision(world.id, JSON.stringify({ ...world, name }))).revision);
    }
    for (const id of ids) await read.load(id);
    const rename = async (id: string, name: string): Promise<void> => {
      await db.run("UPDATE world_part SET bytes = ? WHERE file = ?", [
        new TextEncoder().encode(JSON.stringify({ ...world, name })),
        `rev/${id}.json`,
      ]);
    };
    await rename(ids[0] ?? "", "A again");
    await rename(ids[2] ?? "", "C again");
    expect((await read.load(ids[2] ?? ""))?.name).toBe("C");
    expect((await read.load(ids[0] ?? ""))?.name).toBe("A again");
  });

  test("a draft write on an older version gets the current draft back", async () => {
    const db = pg.db;
    const w = openStore({ db, registry: registry(), worlds: storedWorlds(db) }).user(USER).worlds;
    await w.putIndex(world.id, JSON.stringify({ id: world.id, name: world.name, head: revision, loreBookId: null, revisions: [revision] }));
    expect(await w.draft(world.id)).toEqual({ bytes: null, version: 0, stored: false });
    expect(await w.writeDraft(world.id, '{"v":1}', 0)).toEqual({ done: true, version: 1 });
    expect(await w.writeDraft(world.id, '{"v":2}', 1)).toEqual({ done: true, version: 2 });
    const refused = await w.writeDraft(world.id, '{"v":"stale"}', 1);
    expect(refused.done).toBe(false);
    if (!refused.done) expect([new TextDecoder().decode(refused.current.bytes ?? new Uint8Array()), refused.current.version]).toEqual(['{"v":2}', 2]);
    expect(new TextDecoder().decode((await w.draft(world.id)).bytes ?? new Uint8Array())).toBe('{"v":2}');
    expect((await w.dropDraft(world.id, 1)).done).toBe(false);
    expect(await w.dropDraft(world.id, 2)).toEqual({ done: true, version: 3 });
    expect(await w.draft(world.id)).toEqual({ bytes: null, version: 3, stored: false });
  });

  test("a draft write calls the change notice", async () => {
    const db = pg.db;
    const told: WorldChange[] = [];
    const w = openStore({ db, registry: registry(), worlds: storedWorlds(db), worldChanged: (c) => told.push(c) }).user(USER).worlds;
    await w.putRevision(world.id, JSON.stringify(world));
    await w.putIndex(world.id, "{}");
    await w.writeDraft(world.id, "{}", 0);
    await w.writeDraft(world.id, "{}", 0);
    await w.appendHistory(world.id, { revision, at: 5, source: "create" });
    expect(told.map((c) => [c.user, c.world, c.part, c.version])).toEqual([
      [USER, world.id, "revision", undefined],
      [USER, world.id, "index", undefined],
      [USER, world.id, "draft", 1],
      [USER, world.id, "history", undefined],
    ]);
    expect(await w.history(world.id)).toEqual([{ revision, at: 5, source: "create" }]);
  });

  test("a listener added to the store hears each world change after the store's own notice, and one that throws stops no other", async () => {
    const db = pg.db;
    const order: string[] = [];
    const store = openStore({ db, registry: registry(), worlds: storedWorlds(db), worldChanged: (c) => order.push(`own ${c.part}`), log: () => undefined });
    store.onWorld(() => {
      throw new Error("a listener that fails");
    });
    const stop = store.onWorld((c) => order.push(`heard ${c.part}`));
    const w = store.user(USER).worlds;
    await w.putIndex(world.id, "{}");
    stop();
    await w.writeDraft(world.id, "{}", 0);
    expect(order).toEqual(["own index", "heard index", "own draft"]);
  });
});
