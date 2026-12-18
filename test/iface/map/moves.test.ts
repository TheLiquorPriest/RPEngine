import { afterEach, describe, expect, test } from "bun:test";
import { mapLines } from "../../../src/iface/map/words";
import { gridMoves } from "../../../src/iface/map/moves";
import { shippedTexts } from "../../../src/iface/texts";
import { hashJson } from "../../../src/shared/hash";
import type { JsonObject } from "../../../src/shared/json";
import type { MapDoc, WorldDoc } from "../../../src/shared/world";
import { initialStoreState, type FoldEnv } from "../../../src/store/fold";
import type { StoreState } from "../../../src/store/types";
import { type TestStore, testStore } from "../../store/fixtures";
import { INN, registry, worldWith } from "./fixtures";

const stores: TestStore[] = [];
afterEach(async () => {
  for (const t of stores.splice(0)) await t.close();
});

const ZONED: MapDoc = { id: "market_zoned", scope: "market_square", layout: ["hh...", "hh...", "....."], legend: { h: { zone: "fountain" } }, cellMeters: 1.524 };

/** The inn with Bram standing behind the bar at (4,3). */
function innWorld(): WorldDoc {
  const w = worldWith(INN, ZONED);
  Object.assign(w.entities.bram?.fields ?? {}, { x: 3, y: 2 });
  return w;
}

function stateOf(world: WorldDoc): { env: FoldEnv; state: StoreState; revision: string } {
  const revision = hashJson(world);
  const env: FoldEnv = { registry: registry(), worlds: (r) => (r === revision ? world : undefined) };
  const state = initialStoreState(env, revision);
  if (!state) throw new Error("no state");
  return { env, state, revision };
}

describe("placing on squares for the everyday operations", () => {
  test("a square given is recorded as today's position event, and applies", async () => {
    const world = innWorld();
    const { env, state } = stateOf(world);
    const placed = gridMoves().place({ state, env, who: "wren", place: "common_room", square: [6, 5] });
    expect(placed).toEqual({ events: [{ type: "space.pos", data: { entity: "wren", at: { scope: "common_room", x: 5, y: 4 }, from: null } }] });
    const ts = await testStore({ world });
    stores.push(ts);
    const { s, revision } = ts;
    await s.createChat({ id: "c", revision });
    const turn = await s.beginTurn({ chat: "c", kind: "normal" });
    const events = "events" in placed ? placed.events : [];
    const { changes, state: after } = await s.addChanges(turn.id, events.map((e: JsonObject) => ({ lane: "engine" as const, op: "space.pos", value: e })));
    expect(changes[0]?.applied).toBe(true);
    expect(after.world.entities.wren?.fields).toMatchObject({ x: 5, y: 4 });
  });

  test("beside someone is the free square nearest them; in a zone, a free square of it", () => {
    const { env, state } = stateOf(innWorld());
    expect(gridMoves().place({ state, env, who: "wren", place: "common_room", near: "bram" })).toEqual({ events: [{ type: "space.pos", data: { entity: "wren", at: { scope: "common_room", x: 2, y: 1 }, from: null } }], filled: true });
    const zoned = gridMoves().place({ state, env, who: "tam", place: "market_square", zone: "fountain" });
    const inFountain: unknown[] = [
      [0, 0],
      [1, 0],
      [0, 1],
      [1, 1],
    ].map(([x, y]) => ({ events: [{ type: "space.pos", data: { entity: "tam", at: { scope: "market_square", x, y }, from: null } }], filled: true }));
    expect(inFountain).toContainEqual(zoned);
  });

  test("what the map lacks keeps the position instead of refusing; only a square that does not exist is refused, with what does", async () => {
    const { env, state } = stateOf(innWorld());
    expect(gridMoves().place({ state, env, who: "odile", place: "cellar", square: [1, 1] })).toEqual({ problem: "not_applicable", fields: { code: "no_map" } });
    expect(gridMoves().place({ state, env, who: "wren", place: "common_room", square: [13, 1] })).toEqual({ problem: "not_applicable", fields: { code: "off_grid" } });
    expect(gridMoves().place({ state, env, who: "wren", place: "common_room", zone: "cellar_stairs" })).toEqual({ kept: { zone: "cellar_stairs" }, reports: [] });
    const g = gridMoves(await mapLines(shippedTexts()));
    const noMap = g.place({ state, env, who: "odile", place: "cellar", square: [1, 1] });
    expect(noMap).toMatchObject({ problem: "on_map" });
    expect(JSON.stringify(noMap)).toContain("map_lay");
    expect(g.place({ state, env, who: "odile", place: "cellar", zone: "by the hearth" })).toMatchObject({ kept: { zone: "by the hearth" }, reports: [{ line: "grid_kept_no_map" }] });
    expect(g.place({ state, env, who: "wren", place: "common_room", zone: "cellar_stairs" })).toMatchObject({ kept: { zone: "cellar_stairs" }, reports: [{ line: "grid_kept_no_zone" }] });
    expect(JSON.stringify(g.place({ state, env, who: "wren", place: "common_room", square: [13, 1] }))).toContain("12 by");
  });

  test("a square in a wall is put there all the same and said, and one who stood on the map is given the way and its time", async () => {
    const lines = await mapLines(shippedTexts());
    const { env, state } = stateOf(innWorld());
    const walled = gridMoves(lines).place({ state, env, who: "wren", place: "common_room", square: [1, 4] });
    expect(walled).toEqual({ events: [{ type: "space.pos", data: { entity: "wren", at: { scope: "common_room", x: 0, y: 3 }, from: null } }], reports: [{ line: "grid_in_wall", fields: { what: "Wren [wren]", squares: ["(1,4)"], count: 1 }, words: "Wren [wren] stands on (1,4), which block the way; it was put there all the same." }] });
    const crossed = gridMoves(lines).place({ state, env, who: "bram", place: "common_room", square: [11, 3] });
    expect("said" in crossed ? crossed.said : []).toEqual(["Bram [bram]: from (4,3) to (11,3) is 7 squares (35 ft), 7 squares of movement, 2 rounds, 12 seconds."]);
    // With the map's part switched off, nothing is said.
    expect("reports" in gridMoves().place({ state, env, who: "wren", place: "common_room", square: [1, 4] })).toBe(false);
  });
});
