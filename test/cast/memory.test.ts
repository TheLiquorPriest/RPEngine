import { describe, expect, test } from "bun:test";
import type { AgentRef } from "../../src/shared/host-contracts";
import type { JsonObject } from "rp-harness/contracts";
import { CAST_DEFAULTS, type CastSettings } from "../../src/cast/kit";
import { memoriesNow, type MemoryNow, untakenPerceptions } from "../../src/cast/memory";
import { settingClock } from "../../src/store/blank";
import { engine, tick } from "../store/fixtures";
import { type Bench, dataOf, openBench, texts, wordsFromFiles } from "./rig";

const BRAM: AgentRef = { id: "bram-1", definition: "character", plays: "Bram" };
const DAY = 24 * 60;

/** Bram cast as a principal, with one perception of the turn that cast him. */
async function bram(b: Bench): Promise<string> {
  const turn = await b.t.begin();
  await b.call("cast_update", { operations: [{ op: "cast", who: "Bram", as: "principal" }] }, turn.id);
  const r = await b.call("perceive", { perceptions: [{ who: "Bram", reach: "part", content: "Wren breaks a seal and goes pale.", missed: "What the letter says." }] }, turn.id);
  await b.t.tie(turn);
  return String(((dataOf(r).perceptions as JsonObject[])[0] as JsonObject).id);
}

/** A turn on which story time moves on by `days`. */
async function days(b: Bench, n: number): Promise<void> {
  const turn = await b.t.begin();
  await b.t.writes.run(() => b.t.s.addChanges(turn.id, engine(tick(n * DAY))));
  await b.t.tie(turn);
}

/** Bram's memories as code reads them at the chat's head, by gist. */
async function now(b: Bench, settings: CastSettings = CAST_DEFAULTS): Promise<Map<string, MemoryNow>> {
  const rec = await b.t.record();
  const id = rec.items.values().find((i) => i.part === "casting")?.character ?? "";
  const clock = (await b.t.s.headState("chat-a")).state.world.clock;
  return new Map(memoriesNow(rec, id, clock, settings).map((m) => [String(m.item.fields.gist), m]));
}

async function remember(b: Bench, memories: JsonObject[]): Promise<JsonObject[]> {
  const turn = await b.t.begin();
  const r = await b.call("remember", { memories }, turn.id, BRAM);
  expect(wordsFromFiles(r)).toBe(true);
  expect(r.error).toBeUndefined();
  await b.t.tie(turn);
  return dataOf(r).memories as JsonObject[];
}

describe("a character's memory", () => {
  test("a memory fades to its gist with story time, slower the more it weighs, and comes back to mind in full when recalled", async () => {
    const b = await openBench();
    const seen = await bram(b);
    const [light, heavy] = await remember(b, [
      { text: "She went pale at the letter, and I poured her cider as if I had not seen.", gist: "Pretended not to see her go pale.", who: ["Wren"], about: ["the letter"], from: [seen] },
      { text: "The reeve's man stood in my doorway and did not come in.", gist: "The reeve's man in the doorway.", weight: 3, who: ["the reeve"] },
    ]);
    expect(light).toMatchObject({ tier: "short", text: "She went pale at the letter, and I poured her cider as if I had not seen.", from: [seen] });
    expect(heavy).toMatchObject({ tier: "short", weight: 3 });

    await days(b, 10);
    let mind = (await now(b));
    // Weight 1, three story days to half: after ten, under the faint mark. Weight 3 halves over twelve.
    expect(mind.get("Pretended not to see her go pale.")).toMatchObject({ tier: "long", faint: true });
    expect(mind.get("Pretended not to see her go pale.")?.strength).toBeCloseTo(0.5 ** (10 / 3), 5);
    expect(mind.get("The reeve's man in the doorway.")).toMatchObject({ tier: "long", faint: false });

    const turn = await b.t.begin();
    const r = await b.call("recall", { cue: "wren" }, turn.id, BRAM);
    expect(wordsFromFiles(r)).toBe(true);
    expect(dataOf(r).memories).toEqual([expect.objectContaining({ gist: "Pretended not to see her go pale.", text: "She went pale at the letter, and I poured her cider as if I had not seen.", recalls: 1, tier: "long" })]);
    await b.t.tie(turn);
    mind = (await now(b));
    expect(mind.get("Pretended not to see her go pale.")).toMatchObject({ faint: false, strength: 1 });

    // Recalled once, it takes twice as long to fade: after six more days it is at a half.
    await days(b, 6);
    expect((await now(b)).get("Pretended not to see her go pale.")?.strength).toBeCloseTo(0.5, 5);
    expect(texts(await b.call("recall", { cue: "the harbour" }, (await b.t.begin()).id, BRAM)).join("\n")).toBe("Nothing comes back for the harbour.");
  });

  test("with the story lane on Never recall still answers and nothing is strengthened; on Confirm nothing is asked during the turn", async () => {
    for (const permission of ["never", "confirm"] as const) {
      const lanes: string[] = [];
      const asked: unknown[] = [];
      const approvals = {
        permission: async (_scope: unknown, lane: string) => {
          lanes.push(lane);
          return permission;
        },
        ask: async (...said: unknown[]) => {
          asked.push(said);
          return { go: true };
        },
      };
      const b = await openBench({ ...({ approvals } as object) });
      const seen = await bram(b);
      await remember(b, [{ text: "She went pale at the letter.", gist: "Saw her go pale.", from: [seen] }]);
      await days(b, 10);
      const turn = await b.t.begin();
      const r = await b.call("recall", { cue: "letter", top: true }, turn.id, BRAM);
      expect(wordsFromFiles(r)).toBe(true);
      expect(r.error).toBeUndefined();
      expect(dataOf(r).memories).toEqual([expect.objectContaining({ gist: "Saw her go pale." })]);
      expect(asked).toEqual([]);
      expect(lanes).toEqual(["story"]);
      await b.t.tie(turn);
      const held = (await now(b)).get("Saw her go pale.");
      if (permission === "never") {
        expect(texts(r).join("\n")).toContain("so recalling changed nothing");
        expect(held?.item.fields.recalls).toBeUndefined();
        expect(held?.tier).not.toBe("top");
      } else {
        expect(held?.item.fields.recalls).toBe(1);
        expect(held?.tier).toBe("top");
      }
    }
  });

  test("top of mind holds the newest it was given, as many as the setting; a dream settles the rest into long term, weighs what it keeps and lets go of what it fades", async () => {
    const b = await openBench({ settings: { topOfMind: 2 } });
    await bram(b);
    const made = await remember(b, [
      { text: "The letter.", gist: "The letter.", top: true },
      { text: "The cellar bolt.", gist: "The cellar bolt.", top: true },
      { text: "Rain on the shutters.", gist: "Rain on the shutters." },
    ]);
    const [, , rain] = made.map((m) => String(m.id));
    await remember(b, [{ text: "The reeve's seal.", gist: "The reeve's seal.", top: true }]);
    const settings = { ...CAST_DEFAULTS, topOfMind: 2 };
    let mind = (await now(b, settings));
    expect([...mind.values()].filter((m) => m.tier === "top").map((m) => m.item.fields.gist)).toEqual(["The cellar bolt.", "The reeve's seal."]);
    expect(mind.get("The letter.")?.tier).toBe("short");

    const turn = await b.t.begin();
    const letter = String(mind.get("The letter.")?.item.id);
    const r = await b.call("dream", { keep: [letter], fade: [rain ?? ""], connect: [{ memories: [letter, rain ?? ""], text: "The rain came the night the letter did.", gist: "Rain and the letter." }] }, turn.id, BRAM);
    expect(wordsFromFiles(r)).toBe(true);
    expect(dataOf(r)).toMatchObject({ settled: [letter, mind.get("The cellar bolt.")?.item.id, rain, mind.get("The reeve's seal.")?.item.id], kept: [letter], faded: [rain] });
    await b.t.tie(turn);
    mind = (await now(b, settings));
    expect(mind.get("The letter.")).toMatchObject({ tier: "long" });
    expect(mind.get("The letter.")?.item.fields.weight).toBe(2);
    expect(mind.get("Rain on the shutters.")?.strength).toBe(0.5);
    expect(mind.get("The cellar bolt.")?.tier).toBe("top");
    expect(mind.get("Rain and the letter.")).toMatchObject({ tier: "short" });
    expect(mind.get("Rain and the letter.")?.item.fields).toMatchObject({ kind: "connection", memories: [letter, rain] });
  });

  test("recall with top puts what it brings back at top of mind and the weakest there leave, said; a memory is dated at the moment it comes from; a dream lets the weak of its stretch fade at once, and what it is told to, and nothing else", async () => {
    const b = await openBench({ settings: { topOfMind: 2 } });
    const seen = await bram(b);
    await days(b, 5);
    const [letter, bolt, rain, pale] = (await remember(b, [
      { text: "The letter.", gist: "The letter.", top: true },
      { text: "The cellar bolt.", gist: "The cellar bolt.", top: true },
      { text: "Rain on the shutters.", gist: "Rain on the shutters." },
      { text: "Wren went pale.", gist: "Wren went pale.", from: [seen] },
    ])).map((m) => String(m.id));
    const settings = { ...CAST_DEFAULTS, topOfMind: 2 };
    // Written five story days after the moment it comes from, it is of that moment, and long term at once.
    expect((await now(b, settings)).get("Wren went pale.")).toMatchObject({ tier: "long" });
    expect((await now(b, settings)).get("Wren went pale.")?.item.at).toBeLessThan((await now(b, settings)).get("Rain on the shutters.")?.item.at ?? 0);

    const turn = await b.t.begin();
    const r = await b.call("recall", { cue: "shutters", top: true }, turn.id, BRAM);
    expect(wordsFromFiles(r)).toBe(true);
    expect(texts(r).join("\n")).toContain(`the weakest first: ${letter}`);
    await b.t.tie(turn);
    expect([...(await now(b, settings)).values()].filter((m) => m.tier === "top").map((m) => m.item.id)).toEqual([bolt, rain]);

    // Ten more days: the stretch since no dream is all weak; the dream lets each fade at once, and says which.
    await days(b, 10);
    const before = (await now(b, settings)).get("The letter.")?.strength ?? 0;
    const dreamt = await b.t.begin();
    const first = await b.call("dream", {}, dreamt.id, BRAM);
    expect(dataOf(first).faded).toEqual([letter, bolt, rain, pale]);
    await b.t.tie(dreamt);
    expect((await now(b, settings)).get("The letter.")?.strength).toBeCloseTo(before / 2, 5);
    // A dream does not clear the top of the mind.
    expect((await now(b, settings)).get("The cellar bolt.")?.tier).toBe("top");

    // Nothing is left of that stretch: only what the character names fades now, and the words stay.
    const next = await b.t.begin();
    const second = await b.call("dream", { fade: [letter] }, next.id, BRAM);
    expect(dataOf(second)).toMatchObject({ faded: [letter], settled: [] });
    await b.t.tie(next);
    expect((await now(b, settings)).get("The letter.")?.strength).toBeCloseTo(before / 4, 5);
    expect((await now(b, settings)).get("The letter.")?.item.fields.text).toBe("The letter.");
  });

  test("targeted dream({ fade }) dims only the named memories without auto-dimming or settling unrelated weak memories in the stretch", async () => {
    const b = await openBench();
    await bram(b);
    const [retract, unrelatedWeak] = (await remember(b, [
      { text: "A mistaken memory to retract.", gist: "Mistaken memory." },
      { text: "Quiet drizzle on the cobbles.", gist: "Quiet drizzle." },
    ])).map((m) => String(m.id));
    // Advance story time so both memories are weak (< weakBelow = 0.5) and still unsettled.
    await days(b, 10);
    const weakBefore = (await now(b)).get("Quiet drizzle.")?.strength ?? 0;
    const retractBefore = (await now(b)).get("Mistaken memory.")?.strength ?? 0;
    expect(weakBefore).toBeLessThan(CAST_DEFAULTS.weakBelow);

    const turn = await b.t.begin();
    const r = await b.call("dream", { fade: [retract] }, turn.id, BRAM);
    expect(r.error).toBeUndefined();
    expect(dataOf(r)).toMatchObject({ settled: [], kept: [], faded: [retract] });
    await b.t.tie(turn);

    expect((await now(b)).get("Mistaken memory.")?.strength).toBeCloseTo(retractBefore / 2, 5);
    // Unrelated weak memory was NOT dimmed and NOT settled!
    expect((await now(b)).get("Quiet drizzle.")?.strength).toBeCloseTo(weakBefore, 5);
    expect((await now(b)).get("Quiet drizzle.")?.item.fields.settled).toBeUndefined();
  });

  test("a reflection is a memory of the memories it came from; the growth it proposes counts once the Author accepts it", async () => {
    const b = await openBench();
    await bram(b);
    const made = await remember(b, [
      { text: "The reeve's seal on Wren's letter.", gist: "The seal on her letter." },
      { text: "The reeve's man in my doorway.", gist: "The man in the doorway." },
    ]);
    const turn = await b.t.begin();
    const r = await b.call("reflect", { from: made.map((m) => String(m.id)), text: "Whatever the reeve sends, someone gets hurt.", gist: "The reeve's errands hurt people.", weight: 3, growth: "Reads every seal before he passes a letter on." }, turn.id, BRAM);
    expect(wordsFromFiles(r)).toBe(true);
    const data = dataOf(r);
    expect(data.realization).toMatchObject({ kind: "realization", memories: made.map((m) => String(m.id)), weight: 3 });
    const growth = async () => dataOf(await b.call("cast_query", { who: "Bram", part: "growth" }, turn.id)).growth as JsonObject[];
    expect(await growth()).toEqual([expect.objectContaining({ id: data.proposed_growth, proposed: true, cause: (data.realization as JsonObject).id })]);
    const accepted = await b.call("cast_update", { operations: [{ op: "growth", who: "Bram", id: String(data.proposed_growth), accept: true }] }, turn.id);
    expect(accepted.error).toBeUndefined();
    expect(await growth()).toEqual([expect.objectContaining({ proposed: false, text: "Reads every seal before he passes a letter on." })]);
  });

  test("a memory with when, naming no perception, stands at the story time it gives with its words kept; one the calendar cannot read is of now, and said; one that names perceptions keeps their moment", async () => {
    const b = await openBench();
    const seen = await bram(b);
    const perceived = (await b.t.record()).items.get(seen)?.at;
    await days(b, 12);
    const turn = await b.t.begin();
    const at = (await b.t.s.headState("chat-a")).state.world.clock;
    const r = await b.call(
      "remember",
      {
        memories: [
          { text: "My aunt handed me the inn's keys and left for the coast.", gist: "The keys.", when: "ten days ago" },
          { text: "The reeve's first visit.", gist: "The reeve.", when: "a while ago" },
          { text: "She went pale at the letter.", gist: "She went pale.", from: [seen], when: "ten days ago" },
        ],
      },
      turn.id,
      BRAM,
    );
    expect(r.error).toBeUndefined();
    expect(wordsFromFiles(r)).toBe(true);
    expect(r.reports).toEqual([
      "Memory 2: a while ago is not a time the story's calendar reads, so the memory is kept as of now. Write it again with its id and a when the calendar reads (a date, a day and an hour, or how long ago) to set it where it belongs.",
      "Memory 3 names what was perceived, so it is of that moment: its when (ten days ago) was not taken.",
    ]);
    await b.t.tie(turn);
    const keys = (await now(b)).get("The keys.");
    expect(keys?.item.at).toBe(at - 10 * DAY);
    expect(keys?.item.fields.when).toBe("ten days ago");
    expect(keys?.tier).toBe("long");
    expect((await now(b)).get("The reeve.")?.item.at).toBe(at);
    expect((await now(b)).get("The reeve.")?.item.fields).not.toHaveProperty("when");
    expect((await now(b)).get("She went pale.")?.item.at).toBe(perceived ?? -1);
    expect((await now(b)).get("She went pale.")?.item.fields).not.toHaveProperty("when");
  });

  test("a memory written again with its id and a when moves to that story time, its latest when standing; a later change without one leaves it there; a swipe of the move takes it back; one that names perceptions does not move", async () => {
    const b = await openBench();
    const seen = await bram(b);
    await days(b, 12);
    const clock = async (): Promise<number> => (await b.t.s.headState("chat-a")).state.world.clock;
    const written = await clock();
    const [keys, pale] = await remember(b, [
      { text: "My aunt handed me the inn's keys.", gist: "The keys." },
      { text: "She went pale at the letter.", gist: "She went pale.", from: [seen] },
    ]);
    const perceived = (await (await now(b))).get("She went pale.")?.item.at;
    const at = async (): Promise<number | null | undefined> => (await (await now(b))).get("The keys.")?.item.at;
    expect(await at()).toBe(written);

    const move = await b.t.begin();
    const moved = await b.call("remember", { memories: [{ id: String(keys?.id), when: "ten days ago" }, { id: String(pale?.id), when: "ten days ago" }] }, move.id, BRAM);
    expect(moved.error).toBeUndefined();
    // The one that names perceptions is of their moment: its when is not taken, and nothing of it is written.
    expect(moved.reports).toEqual(["Memory 2 names what was perceived, so it is of that moment: its when (ten days ago) was not taken."]);
    expect((await b.t.record(move)).items.get(String(pale?.id))?.rows).toHaveLength(1);
    await b.t.tie(move);
    const tenAgo = (await clock()) - 10 * DAY;
    expect(await at()).toBe(tenAgo);
    expect((await now(b)).get("The keys.")?.item.fields.when).toBe("ten days ago");
    expect((await now(b)).get("She went pale.")?.item.at).toBe(perceived ?? -1);

    await remember(b, [{ id: String(keys?.id), weight: 4 }]);
    expect(await at()).toBe(tenAgo);
    const asked = await b.t.begin();
    const unread = await b.call("remember", { memories: [{ id: String(keys?.id), when: "a while ago" }] }, asked.id, BRAM);
    await b.t.tie(asked);
    expect(unread.error).toBeUndefined();
    expect(await at()).toBe(tenAgo);
    expect(unread.reports).toEqual(["Memory 1: a while ago is not a time the story's calendar reads, so the memory stays where it stood. Write it again with its id and a when the calendar reads (a date, a day and an hour, or how long ago) to set it where it belongs."]);
    await remember(b, [{ id: String(keys?.id), when: "yesterday" }]);
    const yesterday = Math.floor((await clock()) / DAY) * DAY - DAY;
    expect(await at()).toBe(yesterday);
    expect((await now(b)).get("The keys.")?.item.fields.when).toBe("yesterday");

    // A swipe of the turn that moved it last takes it back to where the move before put it.
    await b.t.tie(await b.t.swipe(), "another reply");
    expect(await at()).toBe(tenAgo);
    expect((await now(b)).get("The keys.")?.item.fields.when).toBe("ten days ago");
  });

  test("a memory that said when it happened, given the perceptions it comes from, is of their moment, its when taken off; a swipe of that write gives the when back", async () => {
    const b = await openBench();
    const seen = await bram(b);
    const perceived = (await b.t.record()).items.get(seen)?.at;
    await days(b, 12);
    const [made] = await remember(b, [{ text: "A long day at the bar.", gist: "Long day.", when: "three days ago" }]);
    const told = (await (await now(b))).get("Long day.")?.item.at;
    expect(told).toBe((await b.t.s.headState("chat-a")).state.world.clock - 3 * DAY);
    await remember(b, [{ id: String(made?.id), from: [seen] }]);
    expect((await now(b)).get("Long day.")?.item.at).toBe(perceived ?? -1);
    expect((await now(b)).get("Long day.")?.item.fields).not.toHaveProperty("when");
    expect((await now(b)).get("Long day.")?.item.fields.from).toEqual([seen]);
    // A swipe of the write that gave it its perceptions gives back the when it said, and its moment.
    await b.t.tie(await b.t.swipe(), "another reply");
    expect((await now(b)).get("Long day.")?.item.at).toBe(told ?? -1);
    expect((await now(b)).get("Long day.")?.item.fields.when).toBe("three days ago");
  });

  test("a perception is taken in by a memory that names it or by the mark that nothing is to be remembered; a mind entry or a relationship that names it takes nothing in", async () => {
    const b = await openBench();
    const first = await bram(b);
    const turn = await b.t.begin();
    const more = await b.call("perceive", { perceptions: [{ who: "Bram", reach: "whole", content: "Hale counts the coins twice." }, { who: "Bram", reach: "whole", content: "The cellar door is open." }] }, turn.id);
    const [second, third] = (dataOf(more).perceptions as JsonObject[]).map((p) => String(p.id));
    await b.t.tie(turn);
    const id = (await b.t.record()).items.values().find((i) => i.part === "casting")?.character ?? "";
    const waiting = async (): Promise<string[]> => untakenPerceptions(await b.t.record(), id).map((p) => p.id);

    const named = await b.t.begin();
    expect((await b.call("mind_set", { entries: [{ kind: "attention", text: "Wren's face at the letter.", from: [first] }] }, named.id, BRAM)).error).toBeUndefined();
    expect((await b.call("relate", { relationships: [{ with: "Hale", text: "Counts too carefully.", from: [second] }] }, named.id, BRAM)).error).toBeUndefined();
    await b.t.tie(named);
    // What the mind entry and the relationship name stays theirs as written, and still waits.
    expect((await b.t.record()).items.values().find((i) => i.part === "mind")?.fields.from).toEqual([first]);
    expect(await waiting()).toEqual([first, second, third]);

    await remember(b, [{ text: "Wren went pale at a letter.", gist: "Wren went pale.", from: [first] }, { taken: [second] }]);
    expect(await waiting()).toEqual([third]);
  });

  test("a memory written in a turn is gone once that turn is swiped, and back when the swipe is shown again; an agent that plays no one has no memory to write", async () => {
    const b = await openBench();
    await bram(b);
    const turn = await b.t.begin();
    await b.call("remember", { memories: [{ text: "Wren paid in old coin.", gist: "Old coin." }] }, turn.id, BRAM);
    const played = await b.t.tie(turn);
    expect((await now(b)).has("Old coin.")).toBe(true);
    await b.t.tie(await b.t.swipe());
    expect((await now(b)).has("Old coin.")).toBe(false);
    await b.t.showSwipe(played);
    expect((await now(b)).has("Old coin.")).toBe(true);

    const r = await b.call("remember", { memories: [{ text: "x", gist: "x" }] }, (await b.t.begin()).id);
    expect(r.error).toBe(true);
    expect(texts(r).join("\n")).toBe("remember is a character's own, and this agent plays no one.");
  });

  test("a chat that names no world keeps story time on the blank world it plays on: a memory is dated when written, leaves short term and fades, with no date shown while play has only moved the clock", async () => {
    const b = await openBench({}, null);
    await bram(b);
    const written = (await b.t.s.headState("chat-a")).state.world.clock;
    await remember(b, [{ text: "Wren paid in old coin.", gist: "Old coin.", who: ["Wren"] }]);
    expect((await now(b)).get("Old coin.")?.item.at).toBe(written);

    await days(b, 10);
    expect((await now(b)).get("Old coin.")).toMatchObject({ tier: "long", faint: true });
    const r = await b.call("recall", { cue: "Wren" }, (await b.t.begin()).id, BRAM);
    const [recalled] = dataOf(r).memories as JsonObject[];
    expect(recalled).toMatchObject({ gist: "Old coin.", tier: "long" });
    expect(recalled).not.toHaveProperty("date");
  });

  test("a date nobody set is shown to nobody: in a chat with no world, until play sets the clock, a memory and a history entry carry no date", async () => {
    const b = await openBench({}, null);
    await bram(b);
    const [made] = await remember(b, [{ text: "Wren paid in old coin.", gist: "Old coin." }]);
    expect(made).not.toHaveProperty("date");
    const turn = await b.t.begin();
    const r = await b.call("cast_update", { operations: [{ op: "history", who: "Bram", text: "Took the inn over from his aunt." }] }, turn.id);
    expect((dataOf(r).operations as JsonObject[])[0]?.now).not.toHaveProperty("date");
    // Its minutes are kept all the same, so it ages with the story.
    expect((await (await now(b))).get("Old coin.")?.item.at).toBe((await b.t.s.headState("chat-a")).state.world.clock);
  });

  test("once play has set the clock to a date and time in a chat with no world, dates are shown; a move alone shows none", async () => {
    const b = await openBench({}, null);
    await bram(b);
    await days(b, 1);
    const [moved] = await remember(b, [{ text: "Wren paid in old coin.", gist: "Old coin.", who: ["Wren"] }]);
    expect(moved).not.toHaveProperty("date");
    const turn = await b.t.begin();
    await b.t.writes.run(() => b.t.s.addChanges(turn.id, engine(settingClock(tick(DAY)))));
    await b.t.tie(turn);
    const [made] = await remember(b, [{ text: "Tam keeps the ferry.", gist: "The ferry.", who: ["Wren"] }]);
    expect(made).toMatchObject({ date: expect.any(String) });
    const r = await b.call("recall", { cue: "Wren" }, (await b.t.begin()).id, BRAM);
    expect(dataOf(r).memories).toEqual(expect.arrayContaining([expect.objectContaining({ gist: "The ferry.", date: made?.date }), expect.objectContaining({ gist: "Old coin.", date: expect.any(String) })]));
  });
});
