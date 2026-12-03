// Travel between realities, the engine's side (plan §6.6): one act on two world states, answered as two new worlds or as why it does not
// apply, with the states it was given left as they were. Every world, place and person here is invented.

import { describe, expect, test } from "bun:test";
import { hashJson } from "../../src/shared/hash";
import type { WorldDoc } from "../../src/shared/world";
import { travel, type TravelSide } from "../../src/engine/realities";
import { AWAY_FIELD, isGone } from "../../src/engine/scope";
import { initialState } from "../../src/engine/world-state";
import { carried, inventedWorld, POV, registry } from "../store/fixtures";

function sides(other: (w: WorldDoc) => WorldDoc = (w) => w): { from: TravelSide; to: TravelSide } {
  const home = inventedWorld();
  const away = other({ ...inventedWorld(), id: "world-mirror", name: "The Mirror Vale", pov: "bram", tracks: {} });
  return {
    from: { id: "r1", world: initialState(home, hashJson(home), registry()), doc: home },
    to: { id: "r2", world: initialState(away, hashJson(away), registry()), doc: away },
  };
}

describe("travel", () => {
  test("where another holds a traveller's own id it does not apply, unless it takes another id there, and what it carries follows it", () => {
    const { from, to } = sides();
    const was = hashJson(from.world);
    expect(travel(registry(), from, to, { who: [POV], at: "cellar" })).toEqual({ code: "id_taken", values: { id: POV, reality: "r2" } });
    // Her satchel and what is in it have their own ids there too: each takes another, or the act does not apply.
    expect(travel(registry(), from, to, { who: [POV], at: "cellar", as: { [POV]: "wren_b" } })).toMatchObject({ code: "id_taken" });
    const done = travel(registry(), from, to, { who: [POV], at: "cellar", carry: ["cloak"], as: { [POV]: "wren_b", cloak: "cloak_b" } });
    if ("code" in done) throw new Error(done.code);
    expect(done.moved).toEqual([
      { id: POV, as: "wren_b", made: true },
      { id: "cloak", as: "cloak_b", made: true },
    ]);
    expect(done.to.entities.wren_b?.fields.place).toBe("cellar");
    expect(done.to.entities.cloak_b?.relations).toEqual([
      { type: "in", to: "wren_b" },
      { type: "worn_by", to: "wren_b" },
    ]);
    expect(carried(done.to, "wren_b")).toEqual(["cloak_b"]);
    // The one already there is untouched; at home she is away, with all she has.
    expect(done.to.entities[POV]).toEqual(to.world.entities[POV]);
    expect(done.from.entities[POV]?.fields[AWAY_FIELD]).toBe("r2");
    expect(isGone(done.from, "satchel")).toBe(true);
    // The states it was given are as they were.
    expect(hashJson(from.world)).toBe(was);
  });

  test("it does not apply to a traveller who is not there, a thing not carried, or a world without their kinds", () => {
    const { from, to } = sides();
    expect(travel(registry(), from, to, { who: ["nobody"], at: "cellar" })).toEqual({ code: "missing_traveller", values: { who: "nobody", reality: "r1" } });
    expect(travel(registry(), from, to, { who: [POV], at: "cellar", carry: ["cask"], as: { [POV]: "w2" } })).toEqual({ code: "not_carried", values: { thing: "cask" } });
    const bare = sides((w) => ({ ...w, kinds: {} }));
    expect(travel(registry(), bare.from, bare.to, { who: [POV], at: "cellar", carry: ["cloak"], as: { [POV]: "w2", cloak: "c2" } })).toEqual({ code: "missing_kinds", values: { kinds: ["character"], reality: "r2" } });
  });
});
