import { describe, expect, test } from "bun:test";
import type { JsonObject } from "rp-harness/contracts";
import { castAt } from "../../src/cast/path";
import { castingItemId, type CastWrite, charactersOf } from "../../src/cast/record";
import { type Bench, CHAT, dataOf, openBench, texts, USER, wordsFromFiles } from "./rig";

describe("cast_query's base", () => {
  test("has the growth the Author accepted laid over it, and leaves out what a reflection only proposed", async () => {
    const b = await openBench();
    const turn = await b.t.begin();
    await b.call("cast_update", { operations: [{ op: "cast", who: "Mira", as: "principal" }, { op: "base", who: "Mira", seed: "A herbalist who left the guild." }] }, turn.id);
    const mira = (await charactersOf(b.t.db, USER, [CHAT]))[0]?.id ?? "";
    await b.t.write(
      turn,
      [
        { character: mira, part: "growth", item: null, value: { text: "Distrusts the guild.", cause: "The dismissal." } },
        { character: mira, part: "growth", item: null, value: { text: "Might forgive them.", proposed: true } },
      ],
      "author",
    );
    await b.t.tie(turn);
    const data = dataOf(await b.call("cast_query", { who: "Mira", part: "base" }, null));
    expect(data.base).toEqual({ seed: { text: "A herbalist who left the guild.", version: 1 }, growth: [{ text: "Distrusts the guild.", cause: "The dismissal." }] });
  });
});

/** Three replies on a chat of Mira and Bram, each turn writing its own entries; `reply` is the number each reply stands at on the path. */
async function threeTurns(settings: { queryItems?: number } = {}): Promise<{ b: Bench; mira: string; bram: string; reply: number[]; corrected: string }> {
  const b = await openBench({ settings });
  const first = await b.t.begin();
  await b.call("cast_update", { operations: [{ op: "cast", who: "Mira", as: "principal" }, { op: "cast", who: "Bram", as: "supporting" }, { op: "base", who: "Mira", seed: "A herbalist who left the guild." }] }, first.id);
  const [mira = "", bram = ""] = (await charactersOf(b.t.db, USER, [CHAT])).map((c) => c.id);
  const [early] = await b.t.write(first, [
    { character: mira, part: "history", item: null, value: { text: "Left the guild." } },
    { character: bram, part: "mind", item: null, value: { kind: "worry", text: "The cellar floods." } },
  ]);
  await b.t.tie(first);
  const second = await b.t.begin();
  await b.t.write(second, [
    // An entry of the first turn, corrected in the second, is written in the second as well.
    { character: mira, part: "history", item: early?.item ?? null, value: { text: "Left the guild in anger." } },
    { character: mira, part: "mind", item: null, value: { kind: "worry", text: "The tide is late." } },
    { character: mira, part: "mind", item: null, value: { kind: "plan", text: "Ask the ferryman." } },
    { character: bram, part: "knowledge", item: null, value: { text: "The ferry runs at dawn." } },
  ]);
  await b.t.tie(second);
  const third = await b.t.begin();
  await b.t.write(third, [{ character: mira, part: "mind", item: null, value: { kind: "worry", text: "A letter is overdue." } }]);
  await b.t.tie(third);
  const at = await castAt(b.t.s, CHAT, null);
  return { b, mira, bram, reply: [first, second, third].map((t) => at.replyOf(t.id) ?? -1), corrected: early?.item ?? "" };
}

const characters = (data: JsonObject): Record<string, JsonObject> => data.characters as Record<string, JsonObject>;
const textsOf = (rows: unknown): string[] => (rows as JsonObject[]).map((r) => String(r.text));

describe("cast_query reads one turn", () => {
  test("by a reply's number with no who, every character that wrote in it, each under its name, and only what it wrote there", async () => {
    const { b, mira, bram, reply } = await threeTurns();
    const data = dataOf(await b.play("cast_query", { turn: reply[1] ?? -1 }, null));
    const held = characters(data);
    expect(Object.keys(held)).toEqual(["Mira", "Bram"]);
    expect(held.Mira?.id).toBe(mira);
    expect(held.Bram?.id).toBe(bram);
    // The first turn's entry is here because the second one corrected it; the third turn's mind entry is not.
    expect(textsOf(held.Mira?.history)).toEqual(["Left the guild in anger."]);
    expect(textsOf(held.Mira?.mind)).toEqual(["The tide is late.", "Ask the ferryman."]);
    expect(textsOf(held.Bram?.knowledge)).toEqual(["The ferry runs at dawn."]);
    // A part nobody wrote in this turn is left out, and what stands outside turns is no part of it.
    expect(Object.keys(held.Bram ?? {})).toEqual(["id", "knowledge"]);
    const third = characters(dataOf(await b.call("cast_query", { turn: reply[2] ?? -1 }, null)));
    expect(Object.keys(third)).toEqual(["Mira"]);
    expect(textsOf(third.Mira?.mind)).toEqual(["A letter is overdue."]);
    // The same reply by its digits: an argument is read in whatever shape it was sent.
    expect(dataOf(await b.call("cast_query", { turn: `${reply[1]}` }, null))).toEqual(data);
    expect(dataOf(await b.play("cast_query", { turn: ` ${reply[1]} ` }, null))).toEqual(data);
  });

  test("with a who, that character's parts as they always are, of the turn only, and with no sources and no base", async () => {
    const { b, reply } = await threeTurns();
    const data = dataOf(await b.call("cast_query", { who: "Mira", turn: reply[0] ?? -1 }, null));
    // Its casting was written in this turn, so it is here too; the sources and the base are not.
    expect(Object.keys(data)).toEqual(["character", "casting", "growth", "mind", "relationships", "knowledge", "history", "perceptions", "away", "notes"]);
    expect(textsOf(data.history)).toEqual(["Left the guild in anger."]);
    expect(data.mind).toEqual([]);
    const only = dataOf(await b.call("cast_query", { who: "Mira", part: "mind", turn: reply[1] ?? -1 }, null));
    expect(textsOf(only.mind)).toEqual(["The tide is late.", "Ask the ferryman."]);
    expect(Object.keys(only)).toEqual(["character", "mind"]);
    expect(dataOf(await b.call("cast_query", { who: "Mira", part: "base", turn: reply[1] ?? -1 }, null))).toEqual({ character: expect.objectContaining({ name: "Mira" }) });
  });

  test("a casting row written in the turn is read, and one written in no turn of the asked kind is not", async () => {
    const { b, reply } = await threeTurns();
    const first = dataOf(await b.call("cast_query", { who: "Mira", part: "casting", turn: reply[0] ?? -1 }, null));
    expect(first.casting).toEqual(expect.objectContaining({ id: castingItemId((await charactersOf(b.t.db, USER, [CHAT]))[0]?.id ?? ""), as: "principal" }));
    expect(dataOf(await b.call("cast_query", { who: "Mira", part: "casting", turn: reply[1] ?? -1 }, null)).casting).toBeUndefined();
    expect(Object.keys(characters(dataOf(await b.call("cast_query", { part: "casting", turn: reply[0] ?? -1 }, null))))).toEqual(["Mira", "Bram"]);
  });

  test("this is the turn at hand, before its reply is saved; with no turn at hand it says so", async () => {
    const { b } = await threeTurns();
    const open = await b.t.begin();
    const stay = (await charactersOf(b.t.db, USER, [CHAT]))[1]?.id ?? "";
    await b.t.write(open, [{ character: stay, part: "mind", item: null, value: { kind: "worry", text: "The bell rang twice." } }]);
    const now = await b.play("cast_query", { turn: "this" }, open.id);
    expect(Object.keys(characters(dataOf(now)))).toEqual(["Bram"]);
    expect(textsOf(characters(dataOf(now)).Bram?.mind)).toEqual(["The bell rang twice."]);
    const outside = await b.call("cast_query", { turn: "this" }, null);
    expect(outside.error).toBe(true);
    expect(texts(outside)).toEqual(["turn this reads the turn at hand, and cast_query was called outside any turn. Give the number of a reply instead."]);
    expect(wordsFromFiles(outside)).toBe(true);
  });

  test("a number no reply holds, and a value that is neither this nor a whole number, are said so", async () => {
    const { b, reply } = await threeTurns();
    const none = await b.call("cast_query", { who: "Mira", turn: 99 }, null);
    expect(none.error).toBe(true);
    expect(texts(none)).toEqual(["There is no reply 99 on this path, so no turn is read by that number."]);
    expect(wordsFromFiles(none)).toBe(true);
    expect(texts(await b.call("cast_query", { who: "Mira", turn: "99" }, null))).toEqual(texts(none));
    // A reply after the turn a call is made in is not on the path it reads.
    const early = await b.call("cast_query", { turn: reply[2] ?? -1 }, (await castAt(b.t.s, CHAT, null)).turns[0] ?? null);
    expect(texts(early)).toEqual([`There is no reply ${reply[2]} on this path, so no turn is read by that number.`]);
    for (const turn of ["last", -1, "-1", "4x"]) {
      expect(() => b.play("cast_query", { turn }, null)).toThrow("turn");
    }
  });

  test("what is left out of a turn's answer is counted by character, and read on with who and skip", async () => {
    const { b, reply } = await threeTurns({ queryItems: 1 });
    const r = await b.call("cast_query", { turn: reply[1] ?? -1 }, null);
    expect(wordsFromFiles(r)).toBe(true);
    expect(textsOf(characters(dataOf(r)).Mira?.mind)).toEqual(["The tide is late."]);
    expect(texts(r).filter((t) => !t.startsWith("{"))).toEqual(["1 more in mind for Mira. Ask again with who Mira and skip 1 to see them."]);
    const onward = dataOf(await b.call("cast_query", { who: "Mira", part: "mind", turn: reply[1] ?? -1, skip: 1 }, null));
    expect(textsOf(onward.mind)).toEqual(["Ask the ferryman."]);
  });

  test("without turn, an answer is what it always was: every turn's entries, and the sources and base", async () => {
    const { b } = await threeTurns();
    const data = dataOf(await b.call("cast_query", { who: "Mira" }, null));
    expect(Object.keys(data)).toEqual(["character", "sources", "base", "growth", "mind", "relationships", "knowledge", "history", "perceptions", "away", "notes", "waits"]);
    expect(textsOf(data.mind)).toEqual(["The tide is late.", "Ask the ferryman.", "A letter is overdue."]);
    expect(textsOf(data.history)).toEqual(["Left the guild in anger."]);
    expect((data.base as JsonObject).seed).toEqual({ text: "A herbalist who left the guild.", version: 1 });
  });
});

describe("cast_query of a character with no part", () => {
  test("gives what waits on its record: the perceptions not taken in, the carried files not filed by name, and its mind's count and size, with whether it is all handed whole", async () => {
    const tokens = (text: string): number => Math.ceil(text.length / 4);
    const b = await openBench({ tokens, start: { mindTokens: 30 } });
    const turn = await b.t.begin();
    await b.call("cast_update", { operations: [{ op: "cast", who: "Mira", as: "principal" }] }, turn.id);
    const mira = (await charactersOf(b.t.db, USER, [CHAT]))[0]?.id ?? "";
    await b.t.write(
      turn,
      [
        { character: mira, part: "perception", item: null, value: { of: turn.id, reach: "whole", content: "The ferry bell rang." } },
        { character: mira, part: "mind", item: `imported:${mira}:core.md`, value: { kind: "imported", file: "core.md", text: "# Mira", filed: false } },
        { character: mira, part: "mind", item: `imported:${mira}:now.md`, value: { kind: "imported", file: "now.md", text: "Waiting.", filed: true } },
        { character: mira, part: "mind", item: null, value: { kind: "want", text: "To find the guild's ledger before the reeve does." } },
        { character: mira, part: "mind", item: null, value: { kind: "belief", text: "The reeve reads her letters." } },
      ],
      "author",
    );
    await b.t.tie(turn);
    const waits = dataOf(await b.call("cast_query", { who: "Mira" }, null)).waits as JsonObject;
    expect(waits).toMatchObject({ perceptions: 1, files: ["core.md"], mind: { count: 2, whole: false } });
    expect((waits.mind as JsonObject).tokens).toBeGreaterThan(30);
    // Asked of one part, or of one turn, it is not given.
    expect(dataOf(await b.call("cast_query", { who: "Mira", part: "mind" }, null)).waits).toBeUndefined();
  });

  test("who accepts string[] across general cast_query parts and emits pretty-printed multi-line JSON for large payloads", async () => {
    const { b } = await threeTurns();
    const res = await b.play("cast_query", { who: ["Mira", "Bram"], part: "mind" }, null);
    expect(res.error).toBeUndefined();
    const rawJson = texts(res).find((t) => t.startsWith("{")) ?? "";
    expect(rawJson).toContain("\n  ");
    const held = characters(dataOf(res));
    expect(Object.keys(held)).toEqual(["Mira", "Bram"]);
    expect(textsOf(held.Mira?.mind)).toEqual(["The tide is late.", "Ask the ferryman.", "A letter is overdue."]);
    expect(textsOf(held.Bram?.mind)).toEqual(["The cellar floods."]);

    // Unknown name in array fails cleanly with near suggestions.
    const missed = await b.play("cast_query", { who: ["Mira", "Nobody"], part: "mind" }, null);
    expect(missed.error).toBe(true);
    expect(texts(missed).join("\n")).toContain("Nobody");
  });

  test("multi-character cast_query with no part and how: whole bounds huge carried files, bases, and verbose lists while single-character and explicit part stay verbatim", async () => {
    const b = await openBench();
    const turn = await b.t.begin();
    const names = Array.from({ length: 10 }, (_, i) => `Actor${i + 1}`);
    const longBase = "A detailed character dossier. ".repeat(100).trim(); // ~3000 chars
    const longImported = "Old carried memory ledger entry. ".repeat(600); // ~19800 chars
    const longPerception = "A lengthy scene transcript of events in the hall. ".repeat(40); // ~2000 chars

    await b.call(
      "cast_update",
      {
        operations: names.flatMap((name): JsonObject[] => [
          { op: "cast", who: name, as: "principal" },
          { op: "base", who: name, seed: longBase },
        ]),
      },
      turn.id,
    );

    const allChars = await charactersOf(b.t.db, USER, [CHAT]);
    const writes: CastWrite[] = [];
    for (const c of allChars) {
      writes.push(
        { character: c.id, part: "mind", item: null, value: { kind: "want", text: `${c.name} wants to keep the ledger safe.` } },
        { character: c.id, part: "mind", item: `imported:${c.id}:memories.md`, value: { kind: "imported", file: "memories.md", text: longImported, entity: c.id, filed: false } },
        { character: c.id, part: "relationship", item: `rel:${c.id}:warden`, value: { with: "Warden", text: "Wary respect." } },
        { character: c.id, part: "growth", item: null, value: { text: "Grew more cautious after the storm." } },
      );
      for (let i = 0; i < 20; i++) {
        writes.push({ character: c.id, part: "perception", item: null, value: { of: turn.id, reach: "whole", moment: `Beat ${i + 1}`, content: `[${i + 1}] ${longPerception}`, knows: [`Fact ${i + 1}`] } });
      }
      for (let i = 0; i < 15; i++) {
        writes.push({ character: c.id, part: "history", item: null, value: { text: `History entry ${i + 1} for ${c.name}.` } });
      }
      for (let i = 0; i < 20; i++) {
        writes.push({ character: c.id, part: "knowledge", item: null, value: { text: `Knowledge item ${i + 1} for ${c.name}.` } });
      }
    }
    await b.t.write(turn, writes, "author");
    await b.t.tie(turn);

    // 1. Multi-character with no part + how: whole stays compact (~30-80 KB) and bounded.
    const multiRes = await b.play("cast_query", { who: names, how: "whole" }, null);
    expect(multiRes.error).toBeUndefined();
    const multiJson = texts(multiRes).find((t) => t.startsWith("{")) ?? "";
    expect(multiJson.length).toBeLessThan(85_000);
    const maxLine = Math.max(...multiJson.split("\n").map((l) => l.length));
    expect(maxLine).toBeLessThan(1_200);
    const multiData = dataOf(multiRes);
    expect(typeof multiData.boundedHint).toBe("string");
    const held = characters(multiData);
    expect(Object.keys(held)).toEqual(names);
    const first = held.Actor1 as JsonObject;
    expect((first.perceptions as JsonObject[]).length).toBe(5);
    expect((first.history as JsonObject[]).length).toBe(5);
    expect((first.knowledge as JsonObject[]).length).toBe(10);
    expect(first.omitted).toEqual({ perceptions: 15, history: 10, knowledge: 10 });
    const firstMind = first.mind as JsonObject[];
    expect(firstMind.some((m) => m.kind === "want" && m.text === "Actor1 wants to keep the ledger safe.")).toBe(true);
    const importedRow = firstMind.find((m) => m.kind === "imported");
    expect(importedRow?.truncated).toBe(true);
    expect(importedRow?.textChars).toBe(longImported.length);

    // 2. Single-character cast_query with no part + how: whole stays 100% verbatim.
    const singleRes = await b.play("cast_query", { who: "Actor1", how: "whole" }, null);
    const singleData = dataOf(singleRes);
    expect(singleData.boundedHint).toBeUndefined();
    expect(singleData.omitted).toBeUndefined();
    expect((singleData.perceptions as JsonObject[]).length).toBe(20);
    expect(((singleData.perceptions as JsonObject[])[0]?.content as string).length).toBeGreaterThan(2000);
    expect(((singleData.base as JsonObject).seed as JsonObject).text).toBe(longBase);
    const singleImported = (singleData.mind as JsonObject[]).find((m) => m.kind === "imported");
    expect(singleImported?.text).toBe(longImported);

    // 3. Explicit part on multi-character cast_query stays 100% verbatim.
    const explicitMind = dataOf(await b.play("cast_query", { who: ["Actor1", "Actor2"], part: "mind", how: "whole" }, null));
    expect(explicitMind.boundedHint).toBeUndefined();
    const explicitImported = ((characters(explicitMind).Actor1 as JsonObject).mind as JsonObject[]).find((m) => m.kind === "imported");
    expect(explicitImported?.text).toBe(longImported);
    const explicitPerceptions = dataOf(await b.play("cast_query", { who: ["Actor1", "Actor2"], part: "perceptions", how: "whole" }, null));
    expect(((characters(explicitPerceptions).Actor1 as JsonObject).perceptions as JsonObject[]).length).toBe(20);
  });
});
