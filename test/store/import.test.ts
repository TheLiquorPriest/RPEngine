// What a migration's importer needs of the store (plan §15.3): to tell a chat played on RPE from one
// only imported, and to remove everything an import wrote for an unplayed chat, its branches too, so
// the next run imports it afresh.

import { describe, expect, test } from "bun:test";
import type { LedgerEvent } from "../../src/shared/ledger";
import type { UserStore } from "../../src/store/store";
import { engine, goTo, hashOf, make, play, POV, shown, testStore, tick, type TestStore } from "./fixtures";

/** Imports a reply as the importer does: an imported turn, tied to its message, with the changes today's fold applied there. */
async function imported(s: UserStore, chat: string, message: string, date: number, events: LedgerEvent[], on?: string | null): Promise<string> {
  const t = await s.beginTurn({ chat, kind: "normal", imported: true, ...(on !== undefined ? { on } : {}) });
  await s.tieTurn(t.id, { message, hash: hashOf(message), date });
  await s.addChanges(t.id, engine(...events).map((c) => ({ ...c, by: "import", source: "import" as const })));
  return t.id;
}

const count = async (ts: TestStore, table: string): Promise<number> => (await ts.store.db.get<{ n: number }>(`SELECT count(*) AS n FROM ${table}`))?.n ?? 0;

describe("importing", () => {
  test("a chat only imported is told apart from one played on RPE, by a turn or by a change", async () => {
    const { s, revision } = await testStore();
    await s.createChat({ id: "c", revision });
    const last = await imported(s, "c", "m1", 1, [tick(10), goTo(POV, "cellar")]);
    expect(await s.isPlayed("c")).toBe(false);
    // The player corrects where Wren is, on RPE: a change of RPE's own on an imported turn.
    await s.addChanges(last, engine(goTo(POV, "far_road")).map((c) => ({ ...c, by: "player", source: "player" as const })));
    expect(await s.isPlayed("c")).toBe(true);
    await s.createChat({ id: "d", revision });
    await imported(s, "d", "d1", 1, [tick(5)]);
    await play(s, "d", "d2", "A reply played on RPE.", 2, engine(tick(1)));
    expect(await s.isPlayed("d")).toBe(true);
  });

  test("forgetting an unplayed import removes everything it wrote, its branches too, and the chat imports afresh", async () => {
    const ts = await testStore({ snapshotEvery: 1 });
    const { s, revision } = ts;
    await s.createChat({ id: "c", revision });
    const first = await imported(s, "c", "m1", 1, [tick(10), make("lamp", "Lamp", POV)]);
    await imported(s, "c", "m2", 2, [goTo(POV, "cellar")]);
    await s.setBase(first, (await s.stateAt(first)).state.world);
    await s.branchChat({ id: "b", from: "c", map: { m1: "b1", m2: "b2" } });
    await s.sync("b", shown(["b1", "m1", 1], ["b2", "m2", 2]));
    await imported(s, "b", "b3", 3, [tick(1)]);
    expect(await count(ts, "snapshot")).toBeGreaterThan(0);
    expect(await s.forgetImport("c")).toEqual({ removed: ["c", "b"], played: [], kept: [] });
    for (const table of ["chat", "turn", "change", "snapshot", "path_node", "message_link"]) expect([table, await count(ts, table)]).toEqual([table, 0]);
    // The next run imports it again from scratch.
    await s.createChat({ id: "c", revision });
    await imported(s, "c", "m1", 1, [tick(10)]);
    expect((await s.headState("c")).state.world.entities.lamp).toBeUndefined();
  });

  test("forgetting an unplayed branch leaves its source whole", async () => {
    const { s, revision } = await testStore();
    await s.createChat({ id: "c", revision });
    await imported(s, "c", "m1", 1, [tick(10), goTo(POV, "cellar")]);
    await s.branchChat({ id: "b", from: "c", map: { m1: "b1" } });
    await s.sync("b", shown(["b1", "m1", 1]));
    await imported(s, "b", "b2", 2, [goTo(POV, "far_road")]);
    expect(await s.forgetImport("b")).toEqual({ removed: ["b"], played: [], kept: [] });
    expect(await s.chat("b")).toBeNull();
    expect((await s.headState("c")).state.world.entities[POV]?.fields.place).toBe("cellar");
  });

  test("a played chat, or an import a played branch builds on, is left alone and named", async () => {
    const { s, revision } = await testStore();
    await s.createChat({ id: "c", revision });
    await imported(s, "c", "m1", 1, [tick(10), goTo(POV, "cellar")]);
    await s.branchChat({ id: "b", from: "c", map: { m1: "b1" } });
    await s.sync("b", shown(["b1", "m1", 1]));
    await play(s, "b", "b2", "Played on RPE in the branch.", 2, engine(goTo(POV, "far_road")));
    expect(await s.forgetImport("c")).toEqual({ removed: [], played: ["b"], kept: [] });
    expect(await s.forgetImport("b")).toEqual({ removed: [], played: ["b"], kept: [] });
    expect((await s.headState("b")).state.world.entities[POV]?.fields.place).toBe("far_road");
    expect((await s.headState("c")).state.world.entities[POV]?.fields.place).toBe("cellar");
  });
});
