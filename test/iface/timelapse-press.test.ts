// A skip of time the player pressed on a sheet (the palette's Timelapse) is carried out by `pass_time`, whichever way the Author records it:
// `act` with the press's own action and values, or the `pass_time` the briefing names for it (`timelapseOperation`), moves the clock the same
// and answers the same: that one names only where the skip goes, and reads what stops it and the routine from the press the turn was told.
// A target that is not a duration, and what the player set to stop a skip, are read by that one operation; a stop is found in the whole of
// what falls due, past the answer's cut. Invented world.

import { afterEach, describe, expect, test } from "bun:test";
import type { DueList } from "../../src/iface/kit";
import { timelapseOperation } from "../../src/iface/time-press";
import { TIMELAPSE_ACTION } from "../../src/play/state/palette";
import type { JsonObject } from "../../src/shared/json";
import { type TurnBed } from "../turn/bed";
import { dataOf, rig, texts, wordsFromFiles, type Rig } from "./rig";

const beds: TurnBed[] = [];
afterEach(async () => {
  for (const b of beds.splice(0)) await b.close();
});

const HELD = "(pass_time): the player holds their character where the story has them";

const SRC = { from: "player" };
const clockOf = async (t: Rig): Promise<number> => (await t.s.stateAt(t.turn.id)).state.world.clock;
const said = (r: { content: { type: string; text?: string }[] }): string =>
  JSON.stringify(r.content)
    .replaceAll("(act)", "(pass_time)")
    .replace(/\\"op\\":\s*\\"act\\"/g, (m) => m.replace("act", "pass_time"));

describe("a skip of time the player pressed", () => {
  test("act with the timelapse action and the pass_time the briefing names move the clock the same, and are answered the same", async () => {
    const values = { target: { type: "duration", minutes: 60 }, overrides: {}, followRoutine: false, label: "Timelapse 1 h" };
    const acted = await rig();
    // The turn was told the press, as the turn lane tells it.
    const passed = await rig({ presses: () => [{ action: TIMELAPSE_ACTION, values }] });
    const start = (await clockOf(acted));
    const a = await acted.call("world_apply", { operations: [{ op: "act", action: "timelapse", params: values, source: SRC }] });
    const told = timelapseOperation("timelapse", values);
    expect(told).toEqual({ op: "pass_time", minutes: 60, source: SRC });
    const p = await passed.call("world_apply", { operations: [told ?? {}] });
    expect(a.error).toBeUndefined();
    expect(p.error).toBeUndefined();
    expect([(await clockOf(acted)), (await clockOf(passed))]).toEqual([start + 60, start + 60]);
    expect(said(a)).toBe(said(p));
    wordsFromFiles(a);
  });

  test("only an explicit world step runs the simulation through act and the player press, still stopping at an arrival", async () => {
    for (const step of [undefined, "books", "world"]) {
      const values = { target: { type: "duration", minutes: 600 }, overrides: { arrival: "stop" }, followRoutine: false, ...(step === undefined ? {} : { step }) };
      const press = { action: TIMELAPSE_ACTION, values };
      for (const operation of [{ op: "act", action: press.action, params: values, source: SRC }, timelapseOperation(press.action, values)!]) {
        const t = await rig(operation.op === "act" ? {} : { presses: () => [press] });
        const start = (await clockOf(t));
        const result = await t.call("world_apply", { operations: [operation] });
        expect(result.error).toBeUndefined();
        expect((await clockOf(t))).toBe(start + 60);
        expect(said(result)).toContain(HELD);
        const [record] = dataOf(result).operations as JsonObject[];
        expect(record!.stepped !== undefined).toBe(step === "world");
      }
    }
  });

  test("pass_time that names the player's press reads what the press set to stop the skip and the routine, which the operation leaves out", async () => {
    const values = { target: { type: "duration", minutes: 600 }, overrides: { arrival: "stop" }, followRoutine: false };
    const sent = timelapseOperation(TIMELAPSE_ACTION, values) ?? {};
    expect(sent.interrupts).toBeUndefined();
    const presses = () => [{ action: TIMELAPSE_ACTION, values }];
    const t = await rig({ presses });
    const start = (await clockOf(t));
    const r = await t.call("world_apply", { operations: [sent] });
    expect((await clockOf(t))).toBe(start + 60);
    expect(r.reports).toEqual([expect.stringContaining("the clock stopped at")]);
    expect(texts(r).join(" ")).toContain(HELD);
    wordsFromFiles(r);
    // Sent from the story's words, it names no press: nothing of the player's stops the skip.
    const prose = await rig({ presses });
    await prose.call("world_apply", { operations: [{ ...sent, source: { from: "prose" } }] });
    expect((await clockOf(prose))).toBe(start + 600);
  });

  test("a stop past the cut of the answer's listing is found, and the listing stays cut", async () => {
    const start = await clockOf(await rig());
    // Four of a routine's places come due before the arrival; the answer lists two.
    const all = [10, 20, 30, 40].map((m) => ({ at: start + m, kind: "place", who: ["tam"], what: "the mill" as JsonObject[string] })).concat([{ at: start + 90, kind: "arrival", who: ["tam"], what: { arriving: "the carter from the far road" } }]);
    const due: DueList = {
      due: (_state, span, _at, most) => {
        const items = all.filter((i) => i.at > span.from && i.at <= span.to);
        return { items: items.slice(0, most), more: Math.max(0, items.length - most) };
      },
    };
    const t = await rig({ due, settings: { dueItems: 2 } });
    const r = await t.call("world_apply", { operations: [{ op: "pass_time", minutes: 600, interrupts: { arrival: "stop" }, source: SRC }] });
    expect((await clockOf(t))).toBe(start + 90);
    expect(r.reports).toEqual([expect.stringContaining("the clock stopped at")]);
    expect(texts(r).join(" ")).not.toContain("the carter from the far road");
    wordsFromFiles(r);
  });

  test("a target that is not a duration lands where the engine reads it, as the same words do", async () => {
    const by = await rig();
    const target = await by.call("world_apply", { operations: [{ op: "act", action: "timelapse", params: { target: { type: "day_part", dayPart: "morning" }, overrides: { arrival: "note" } }, source: SRC }] });
    const words = await rig();
    await words.call("world_apply", { operations: [{ op: "pass_time", until: "morning", source: SRC }] });
    expect(target.error).toBeUndefined();
    expect((await clockOf(by))).toBeGreaterThan(await clockOf(await rig()));
    expect((await clockOf(by))).toBe((await clockOf(words)));
    // A target that names nothing is answered in words, and the clock stays.
    const none = await rig();
    const bad = await none.call("world_apply", { operations: [{ op: "act", action: "timelapse", params: { target: { type: "no such" } }, source: SRC }] });
    expect((await clockOf(none))).toBe(await clockOf(await rig()));
    expect(texts(bad).join(" ")).toContain("target cannot be read");
  });

  test("a stop set for a skip with an end stops it where it falls due, and what they set to ignore is not listed", async () => {
    // The test's list of what falls due has an arrival an hour into any span.
    const stopped = await rig();
    const start = (await clockOf(stopped));
    const a = await stopped.call("world_apply", { operations: [{ op: "act", action: "timelapse", params: { minutes: 600, overrides: { arrival: "stop" } }, source: SRC }] });
    expect((await clockOf(stopped))).toBe(start + 60);
    expect(a.reports).toEqual([expect.stringContaining("the clock stopped at")]);
    expect(texts(a).join(" ")).toContain("the carter from the far road");
    const ignored = await rig();
    const b = await ignored.call("world_apply", { operations: [{ op: "act", action: "timelapse", params: { minutes: 120, overrides: { arrival: "ignore" } }, source: SRC }] });
    expect((await clockOf(ignored))).toBe(start + 120);
    expect(texts(b).join(" ")).not.toContain("the carter from the far road");
  });

  test("the next interruption is the first thing the player set to stop a skip, by their own settings where the call gives none, and where there is none no clock moves", async () => {
    const sheet = { target: { type: "interrupt" }, overrides: {}, followRoutine: false };
    // An arrival falls due an hour in, and the player's own settings stop a skip for it: the clock goes there, whichever way the Author records it.
    const start = await clockOf(await rig());
    const through = await rig();
    const a = await through.call("world_apply", { operations: [{ op: "act", action: "timelapse", params: sheet, source: SRC }] });
    expect((await clockOf(through))).toBe(start + 60);
    expect(a.reports).toEqual([expect.stringContaining("the clock went to")]);
    expect(texts(a).join(" ")).toContain("the carter from the far road");
    const told = await rig();
    await told.call("world_apply", { operations: [{ op: "pass_time", target: { type: "interrupt" }, source: SRC }] });
    expect((await clockOf(told))).toBe(start + 60);
    const said = await rig();
    await said.call("world_apply", { operations: [{ ...(timelapseOperation("timelapse", sheet) ?? {}) }] });
    expect((await clockOf(said))).toBe(start + 60);
    // Nothing of a kind they set to stop a skip falls due: the clock stands, and the answer says why, in words, with nothing recorded.
    const refused: JsonObject[] = [{ op: "act", action: "timelapse", params: { ...sheet, overrides: { arrival: "ignore" } }, source: SRC }, { op: "pass_time", target: { type: "interrupt" }, interrupts: { arrival: "ignore" }, source: SRC }];
    for (const operation of refused) {
      const none = await rig();
      const r = await none.call("world_apply", { operations: [operation] });
      expect((await clockOf(none))).toBe(start);
      expect(texts(r).join(" ")).toContain("there is no next interruption to skip to, and the clock stands");
      wordsFromFiles(r);
    }
  });
});
