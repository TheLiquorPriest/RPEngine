// Which old messages RPE hides in Lumiverse (`src/story/hide/plan.ts`): by messages and by tokens since the latest, only the shown ones
// counted; only what the story covers while that is on; never the chat's history anchor or anything after it; never one he showed again
// himself; one hidden already passed over; and what RPE hid that he unhid, or that is gone, read off the path. Every id is invented.

import { describe, expect, test } from "bun:test";
import { HIDE_DEFAULTS, hideCut, hidePlan, type HidePathMessage, type HidePlanInput, type HideSettings } from "../../../src/story/hide/plan";

/** An invented path: `count` messages `m0`, `m1`, … oldest first, those in `hidden` hidden. */
function path(count: number, hidden: readonly number[] = []): HidePathMessage[] {
  return Array.from({ length: count }, (_, i) => ({ id: `m${i}`, hidden: hidden.includes(i) }));
}

const ids = (from: number, to: number): string[] => Array.from({ length: to - from }, (_, i) => `m${from + i}`);
const all = (p: readonly HidePathMessage[]): Set<string> => new Set(p.map((m) => m.id));
const NONE = new Set<string>();

function plan(p: HidePathMessage[], over: Partial<HideSettings>, more: Partial<HidePlanInput> = {}) {
  return hidePlan({ path: p, settings: { ...HIDE_DEFAULTS, ...over }, anchor: null, covered: all(p), held: NONE, released: NONE, ...more });
}

describe("the plan of what RPE hides", () => {
  test("off, as shipped, hides nothing", () => {
    expect(HIDE_DEFAULTS.by).toBe("off");
    expect(plan(path(500), {}).hide).toEqual([]);
  });

  test("by messages: every shown message before the latest `keep` shown ones; one hidden already is neither counted nor hidden again", () => {
    expect(plan(path(10), { by: "messages", keep: 4 }).hide).toEqual(ids(0, 6));
    expect(plan(path(4), { by: "messages", keep: 4 }).hide).toEqual([]);
    // m7 and m8 hidden by him: the latest four shown are m5, m6, m9 and m4's place moves back one, so m0-m3 go; m7 and m8 are passed over.
    expect(plan(path(10, [7, 8]), { by: "messages", keep: 4 }).hide).toEqual(ids(0, 4));
    // Hidden already, early in the chat: skipped.
    expect(plan(path(10, [0, 2]), { by: "messages", keep: 4 }).hide).toEqual(["m1", "m3", "m4", "m5"]);
  });

  test("by tokens: the latest always stays, and back from it every message whose text still fits", () => {
    const p = path(10);
    // 100 tokens a message: 350 kept holds three, m7 to m9.
    expect(plan(p, { by: "tokens", keepTokens: 350 }, { tokens: () => 100 }).hide).toEqual(ids(0, 7));
    expect(plan(p, { by: "tokens", keepTokens: 300 }, { tokens: () => 100 }).hide).toEqual(ids(0, 7));
    // A latest message longer than everything kept is kept all the same.
    expect(plan(p, { by: "tokens", keepTokens: 50 }, { tokens: () => 100 }).hide).toEqual(ids(0, 9));
    expect(plan(p, { by: "tokens", keepTokens: 100_000 }, { tokens: () => 100 }).hide).toEqual([]);
    // Hidden messages count for nothing.
    expect(hideCut(path(6, [4]), { ...HIDE_DEFAULTS, by: "tokens", keepTokens: 200 }, (place) => (place === 4 ? 10_000 : 100))).toBe(3);
  });

  test("only what the story record covers, while that is on (as shipped); everything old enough with it off", () => {
    const p = path(10);
    const covered = new Set(["m0", "m1", "m3"]);
    expect(HIDE_DEFAULTS.coveredOnly).toBe(true);
    expect(plan(p, { by: "messages", keep: 4 }, { covered }).hide).toEqual(["m0", "m1", "m3"]);
    expect(plan(p, { by: "messages", keep: 4, coveredOnly: false }, { covered }).hide).toEqual(ids(0, 6));
  });

  test("never the chat's history anchor, nor anything after it", () => {
    const p = path(10);
    expect(plan(p, { by: "messages", keep: 2 }, { anchor: "m3" }).hide).toEqual(ids(0, 3));
    expect(plan(p, { by: "messages", keep: 2 }, { anchor: "m0" }).hide).toEqual([]);
    // An anchor past the cut takes nothing away from what the cut leaves.
    expect(plan(p, { by: "messages", keep: 2 }, { anchor: "m9" }).hide).toEqual(ids(0, 8));
    // An anchor the path does not hold (its message deleted) marks nothing.
    expect(plan(p, { by: "messages", keep: 2 }, { anchor: "gone" }).hide).toEqual(ids(0, 8));
  });

  test("a message he showed again himself is never hidden again, and one RPE hid that the path shows again is released", () => {
    const p = path(10, [0, 1]);
    // RPE hid m0-m3; he showed m2 and m3 again in Lumiverse: the path reads them shown.
    const held = new Set(["m0", "m1", "m2", "m3"]);
    const first = plan(p, { by: "messages", keep: 4 }, { held });
    expect(first.release).toEqual(["m2", "m3"]);
    expect(first.hide).toEqual(["m4", "m5"]);
    // Released, they stay shown at every turn after.
    const later = plan(path(12, [0, 1]), { by: "messages", keep: 4 }, { held: new Set(["m0", "m1"]), released: new Set(["m2", "m3"]) });
    expect(later.hide).toEqual(ids(4, 8));
    expect(later.release).toEqual([]);
  });

  test("a message RPE hid that the path no longer holds is gone, and its row goes", () => {
    expect(plan(path(4), { by: "messages", keep: 4 }, { held: new Set(["deleted-1", "m0"]) }).gone).toEqual(["deleted-1"]);
  });
});

describe("what the review found, in the plan", () => {
  test("the cut never splits two of the player's messages Lumiverse joins: it steps back to the first of them, a hidden one between passed over", () => {
    const p = path(10).map((m, i) => (i === 5 || i === 6 ? { ...m, user: true } : m));
    expect(plan(p, { by: "messages", keep: 4 }).hide).toEqual(ids(0, 5));
    const between = path(10, [6]).map((m, i) => (i === 5 || i === 7 ? { ...m, user: true } : m));
    expect(plan(between, { by: "messages", keep: 3 }).hide).toEqual(ids(0, 5));
  });

  test("a row whose call had no answer is settled by the path: hidden, it is RPE's and landed; shown, its row goes and it is planned again; never released", () => {
    const p = path(10, [0, 1]);
    const settled = plan(p, { by: "messages", keep: 4 }, { unlanded: new Set(["m0", "m1", "m2", "m3"]) });
    expect(settled.confirm).toEqual(["m0", "m1"]);
    expect(settled.retry).toEqual(["m2", "m3"]);
    expect(settled.release).toEqual([]);
    expect(settled.hide).toEqual(["m2", "m3", "m4", "m5"]);
  });
});
