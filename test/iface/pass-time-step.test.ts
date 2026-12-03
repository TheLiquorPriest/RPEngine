// pass_time runs the engine's whole step over its span when the call asks for it (`step: "world"`): a person's routine moves them, a rule of
// each part of the day fires and a track moves, all recorded as the call's changes, and the answer says what ran. Without the argument the
// clock moves on the world's own records alone, and none of it happens. Invented world.

import { describe, expect, test } from "bun:test";
import type { JsonObject, ToolResult } from "rp-harness/contract";
import type { WorldDoc } from "../../src/shared/world";
import { familyRig } from "./families/kit";
import { dataOf, type Rig, wordsFromFiles } from "./rig";

const SRC = { from: "prose", message: "m-1" };
const DAY = 24 * 60;

/** Tam's day takes him to the common room from nine; each part of the day, Bram tires once; the errand is done as soon as a track steps. */
function busy(w: WorldDoc): void {
  w.schedules = { tam_day: { id: "tam_day", owner: "tam", target: "place", recurrence: { every: "day" }, slots: [{ start: "09:00", end: "17:00", value: "common_room" }] } };
  w.rules.tired = { id: "tired", on: { tick: "slot" }, do: [{ type: "set", args: { entity: "bram", field: "mood", value: "weary" } }], once: true };
  const errand = w.tracks.errand;
  if (errand === undefined) throw new Error("the invented world has no errand");
  w.tracks.errand = { ...errand, stages: { ...errand.stages, asked: { label: "Asked", next: [{ to: "done", when: "true" }] } } };
}

const world = (t: Rig) => t.s.stateAt(t.turn.id).state.world;
const stepped = (r: ToolResult): JsonObject => ((dataOf(r).operations as JsonObject[])[0] as JsonObject).stepped as JsonObject;

describe("pass_time with the world's step", () => {
  test("a routine moves Tam, a rule of the part of the day fires and the errand moves on, each recorded and said", async () => {
    const t = await familyRig(busy);
    const start = world(t).clock;
    const r = await t.call("world_apply", { operations: [{ op: "pass_time", minutes: DAY, step: "world", source: SRC }] });
    expect(r.error).toBeUndefined();
    const after = world(t);
    expect(after.clock).toBe(start + DAY);
    expect(after.entities.tam?.fields.place).toBe("common_room");
    expect(after.entities.bram?.fields.mood).toBe("weary");
    expect(after.tracks.errand?.stage).toBe("done");
    const said = stepped(r);
    expect(said.moved).toContainEqual(expect.objectContaining({ who: "Tam [tam]", to: expect.stringContaining("[common_room]") }));
    expect(said.rules).toContainEqual({ rule: "tired" });
    expect(said.tracks).toContainEqual(expect.objectContaining({ track: expect.stringContaining("[errand]"), from: "Asked", to: "Delivered" }));
    wordsFromFiles(r);
  });

  test("without the argument the clock moves and none of it happens", async () => {
    const t = await familyRig(busy);
    const start = world(t).clock;
    const r = await t.call("world_apply", { operations: [{ op: "pass_time", minutes: DAY, source: SRC }] });
    expect(r.error).toBeUndefined();
    const after = world(t);
    expect(after.clock).toBe(start + DAY);
    expect(after.entities.tam?.fields.place).toBe("market_square");
    expect(after.entities.bram?.fields.mood).toBe("steady");
    expect(after.tracks.errand?.stage ?? "asked").toBe("asked");
    expect(stepped(r)).toBeUndefined();
  });
});
