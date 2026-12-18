// pass_time runs the engine's whole step over its span when the call asks for it (`step: "world"`): a person's routine moves them, a rule of
// each part of the day fires and a track moves, all recorded as the call's changes, and the answer says what ran. Without the argument the
// clock moves on the world's own records alone, and none of it happens. Invented world.

import { describe, expect, test } from "bun:test";
import type { JsonObject } from "rp-harness/contracts";
import type { ToolResult } from "../../src/shared/host-contracts";
import type { WorldDoc } from "../../src/shared/world";
import { familyRig } from "./families/kit";
import { dataOf, rig, type Rig, world as invented, wordsFromFiles } from "./rig";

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

const world = async (t: Rig) => (await t.s.stateAt(t.turn.id)).state.world;
const stepped = (r: ToolResult): JsonObject => ((dataOf(r).operations as JsonObject[])[0] as JsonObject).stepped as JsonObject;

describe("pass_time with the world's step", () => {
  test("a routine moves Tam, a rule of the part of the day fires and the errand moves on, each recorded and said", async () => {
    const t = await familyRig(busy);
    const start = (await world(t)).clock;
    const r = await t.call("world_apply", { operations: [{ op: "pass_time", minutes: DAY, step: "world", source: SRC }] });
    expect(r.error).toBeUndefined();
    const after = (await world(t));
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
    const start = (await world(t)).clock;
    const r = await t.call("world_apply", { operations: [{ op: "pass_time", minutes: DAY, source: SRC }] });
    expect(r.error).toBeUndefined();
    const after = (await world(t));
    expect(after.clock).toBe(start + DAY);
    expect(after.entities.tam?.fields.place).toBe("market_square");
    expect(after.entities.bram?.fields.mood).toBe("steady");
    expect(after.tracks.errand?.stage ?? "asked").toBe("asked");
    expect(stepped(r)).toBeUndefined();
  });

  test("due leaves out Tam's move the step carried out, and keeps what the step cannot be told to have done", async () => {
    const doc = invented();
    busy(doc);
    // What falls due as the store lists it: Tam's day taking him to the common room at nine, and Bram's hunger reaching its line at ten.
    const due = {
      due: (_state: unknown, span: { from: number }) => ({
        items: [
          { at: span.from + 60, kind: "place", where: "place:common_room", who: ["tam"], what: "tam_day" },
          { at: span.from + 120, kind: "need", who: ["bram"], what: { need: "hunger", line: 1 } },
        ],
        more: 0,
      }),
    };
    const kinds = (r: ToolResult): unknown[] => (((dataOf(r).operations as JsonObject[])[0] as JsonObject).due as JsonObject[]).map((d) => d.kind);
    const stepT = await rig({ due }, doc);
    const r = await stepT.call("world_apply", { operations: [{ op: "pass_time", minutes: 180, step: "world", source: SRC }] });
    expect((await world(stepT)).entities.tam?.fields.place).toBe("common_room");
    expect(kinds(r)).toEqual(["need"]);
    wordsFromFiles(r);
    // On the world's records alone, Tam did not go: his move stays due.
    const books = await rig({ due }, doc);
    expect(kinds(await books.call("world_apply", { operations: [{ op: "pass_time", minutes: 180, source: SRC }] }))).toEqual(["place", "need"]);
  });
});
