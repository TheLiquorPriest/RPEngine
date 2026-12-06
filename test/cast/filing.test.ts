// A character carried over from the earlier build files what it carried itself: its own agent marks each old mind file filed with
// `remember` (`filed`), alone or beside the memories a file gave it; a file filed is no longer handed to it and stays on the record as
// it was written. Bram here is carried as the migration carries a character: his old mind files as rows of his mind, and the older
// minds pack's own record of him (its notes, its plans, the facts he holds) as that pack's events of the first turn. Every name, word and
// date here is invented.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { AgentRef, JsonObject, JsonValue } from "rp-harness/contract";
import type { TemplatePart } from "../../src/app/guidance";
import { importedFiles, importedText, isFiled } from "../../src/cast/imported";
import { charactersOf, type CastWrite } from "../../src/cast/record";
import { type CastViewName, castViews } from "../../src/cast/views";
import { inventedWorld } from "../store/fixtures";
import { type Bench, CHAT, openBench, shippedLayouts, texts, tokensOf, USER, wordsFromFiles } from "./rig";

const BRAM: AgentRef = { id: "bram-1", definition: "character", plays: "Bram" };

const CORE = "# Bram\nKeeps the Lamp and Ladle.\n\nOwes the reeve two seasons of rent.";
const NOW = "Watching the door for Wren.";

/** The migration's row of one of Bram's old mind files, as `src/migrate/minds.ts` stores it. */
function carriedFile(id: string, file: string, text: string): CastWrite {
  return { character: id, part: "mind", item: `imported:${id}:${file}`, value: { kind: "imported", file, text, entity: "bram", filed: false } };
}

/** An answer's lines, its data left out. */
const lines = (r: Parameters<typeof texts>[0]): string[] => texts(r).filter((t) => !t.startsWith("{"));

/** An event of the older minds pack, as the migration carried it: a change of the engine's lane. */
const packEvent = (type: string, data: JsonObject): { lane: "engine"; op: string; value: JsonValue } => ({ lane: "engine", op: type, value: { type, data } });

/** Bram, a principal carried over, with his old mind files and what the older minds pack kept of him. */
async function carriedOver(): Promise<{ b: Bench; id: string }> {
  const b = await openBench();
  const first = await b.t.begin();
  expect((await b.play("cast_update", { operations: [{ op: "cast", who: "Bram", as: "principal" }] }, first.id)).error).toBeUndefined();
  const id = charactersOf(b.t.db, USER, [CHAT]).find((c) => c.name === "Bram")?.id ?? "";
  await b.t.write(first, [carriedFile(id, "core.md", CORE), carriedFile(id, "now.md", NOW)], "migration");
  await b.t.writes.run(() => b.t.s.addChanges(first.id, PACK));
  await b.t.tie(first);
  return { b, id };
}

/** A plan of the older minds pack, as its memory step kept one. */
const plan = (id: string, what: string, status: "open" | "done", source: "memory" | "mind" = "memory"): JsonObject => ({ id, what, kind: "errand", when: { from: 600, to: 660 }, where: null, with: [], priority: 3, status, made: 0, source, closed: status === "open" ? null : 660, reason: null });

/** A fact the older minds pack held, and a holding of it. */
const fact = (id: string, kind: string, claim: string, about: string[]): JsonObject => ({ fact: { id, kind, claim, about, truth: "true", source: { msg: null, at: 0 } } });
const learn = (who: string, factId: string, holding: JsonObject): JsonObject => ({ who: [who], fact: factId, by: null, evidence: [], belief: "true", confidence: 1, msg: null, at: 120, ...holding });

const CLAIM = "claim:c0ffee01";
const TOLD = "claim:c0ffee02";
const STAGE = "track:errand:asked";
const SECRET = "lore:reeve-debt";

/**
 * What the older minds pack kept of Bram, as the migration carried it on the first turn: his notes and summary; three plans, one open
 * and in force, one done, and one open of the pack's own guessing; a claim he saw, one Odile told him that he keeps from Wren, a track's
 * stage he holds from the start, and a lore secret; and a claim of Odile's own.
 */
const PACK = [
  packEvent("minds.memory", { entity: "bram", at: 0, notes: [{ id: "n1", text: "The reeve counts twice.", salience: 4, at: 0 }], commitments: [], resolved: [], plans: [plan("pl-cellar", "Sell the cellar wine before the tax.", "open"), plan("pl-roof", "Mend the roof.", "done"), plan("pl-guess", "Walk to the mill.", "open", "mind")], told: [], summary: "Keeps the inn." }),
  packEvent("minds.fact", fact(CLAIM, "claim", "The reeve pads his ledger.", ["bram"])),
  packEvent("minds.fact", fact(TOLD, "claim", "Odile hides coin under the third cask.", ["odile"])),
  packEvent("minds.fact", fact(STAGE, "track", "Wren was asked to carry the sealed letter.", ["wren"])),
  packEvent("minds.fact", fact(SECRET, "lore", "The reeve owes the Lamplighters forty crowns.", ["bram"])),
  packEvent("minds.learn", learn("bram", CLAIM, { how: "witnessed", confidence: 0.9 })),
  packEvent("minds.learn", learn("bram", TOLD, { how: "told", by: "odile", belief: "uncertain", confidence: 0.5, keptFrom: ["wren"] })),
  packEvent("minds.learn", learn("bram", STAGE, { how: "authored" })),
  packEvent("minds.learn", learn("bram", SECRET, { how: "witnessed" })),
  packEvent("minds.learn", learn("odile", CLAIM, { how: "inferred", belief: "uncertain", confidence: 0.4 })),
];

describe("filing what a character carried, by its own agent", () => {
  test("remember with filed alone marks a file filed: it is not handed again, it reads whole from the record, and the answer says what still waits", async () => {
    const { b, id } = await carriedOver();
    const turn = await b.t.begin();
    const r = await b.play("remember", { memories: [{ filed: ["core"] }] }, turn.id, BRAM);
    expect(r.error).toBeUndefined();
    expect(wordsFromFiles(r)).toBe(true);
    expect(lines(r)).toEqual(["Filed: core.md. It is not given again, and stays on the record as written. Still to file: now.md, minds."]);
    await b.t.tie(turn);
    const files = importedFiles(b.t.record(), id);
    const core = files.find((f) => f.fields.file === "core.md");
    expect(core !== undefined && isFiled(core)).toBe(true);
    expect(core === undefined ? null : (importedText(b.t.db, USER, core) ?? core.fields.text)).toBe(CORE);
    expect(files.filter((f) => !isFiled(f)).map((f) => f.fields.file)).toEqual(["now.md", "minds"]);
  });

  test("beside a memory, a file of theirs is filed and the memory written; a name that is none of theirs, or one filed already, is said, and the rest is written", async () => {
    const { b, id } = await carriedOver();
    const first = await b.t.begin();
    expect((await b.play("remember", { memories: [{ filed: ["core.md"] }] }, first.id, BRAM)).error).toBeUndefined();
    await b.t.tie(first);
    const turn = await b.t.begin();
    const r = await b.play("remember", { memories: [{ text: "Wren was waiting at the door again.", gist: "Wren at the door.", filed: ["now.md", "core.md", "diary.md", "now"] }] }, turn.id, BRAM);
    expect(r.error).toBeUndefined();
    expect(wordsFromFiles(r)).toBe(true);
    expect(r.reports).toEqual([
      "You carry no old mind file core.md that waits to be filed. Those that wait: now.md, minds.",
      "You carry no old mind file diary.md that waits to be filed. Those that wait: now.md, minds.",
    ]);
    expect(lines(r)).toEqual(["Filed: now.md. It is not given again, and stays on the record as written. Still to file: minds."]);
    await b.t.tie(turn);
    expect(b.t.record().of(id, "memory").map((m) => m.fields.gist)).toEqual(["Wren at the door."]);
    expect(importedFiles(b.t.record(), id).filter((f) => !isFiled(f)).map((f) => f.fields.file)).toEqual(["minds"]);
  });

  test("a swipe of the turn that filed takes the mark back, and the file is handed again", async () => {
    const { b, id } = await carriedOver();
    const turn = await b.t.begin();
    expect((await b.play("remember", { memories: [{ filed: ["core.md", "now.md"] }] }, turn.id, BRAM)).error).toBeUndefined();
    await b.t.tie(turn);
    expect(importedFiles(b.t.record(), id).filter((f) => !isFiled(f)).map((f) => f.fields.file)).toEqual(["minds"]);
    await b.t.tie(await b.t.swipe(), "another reply");
    expect(importedFiles(b.t.record(), id).filter((f) => !isFiled(f)).map((f) => f.fields.file)).toEqual(["core.md", "now.md", "minds"]);
  });
});

describe("the older minds pack's notes, as a carried file", () => {
  let layouts: Partial<Record<CastViewName, TemplatePart>> = {};
  let dispose = (): void => undefined;
  beforeAll(async () => {
    ({ layouts, dispose } = await shippedLayouts());
  });
  afterAll(() => dispose());
  const imported = async (b: Bench, who: string): Promise<string> => (await castViews(["imported"], { store: b.t.store, user: USER, chat: CHAT, turn: null, character: who, present: [], sources: b.t.shelf.reader, layouts, tokens: tokensOf }))[0]?.text ?? "";

  test("say how many statements of what the character knows filing them carries and how many open plans it closes; a character the pack holds only facts of carries the notes too", async () => {
    const { b } = await carriedOver();
    const bram = await imported(b, "Bram");
    expect(bram).toContain("Summary: Keeps the inn.");
    expect(bram).toContain("That older record also holds 3 statements of what they know. cast_query reads them already with the rest of their knowledge, marked carried; they become rows of it when these notes are marked filed.");
    expect(bram).toContain("It holds 2 plans of theirs still open, from then. Marking these notes filed closes them: what they mean to do now is on their mind.");

    const turn = await b.t.begin();
    expect((await b.play("cast_update", { operations: [{ op: "cast", who: "Odile", as: "supporting" }] }, turn.id)).error).toBeUndefined();
    await b.t.tie(turn);
    const odile = await imported(b, "Odile");
    expect(odile).toContain("That older record also holds 1 statement of what they know. cast_query reads it already with the rest of their knowledge, marked carried; it becomes a row of it when these notes are marked filed.");
    expect(odile).not.toContain("Summary:");
    expect(odile).not.toContain("still open");
  });

  test("where two of the people the pack holds go by the character's name, nothing of theirs is counted as carried or closed", async () => {
    const world = inventedWorld();
    world.entities.bram_twin = { id: "bram_twin", kind: "character", name: "Bram", tier: "background", fields: { place: "market_square" }, relations: [] };
    const b = await openBench({}, world);
    const first = await b.t.begin();
    expect((await b.play("cast_update", { operations: [{ op: "cast", who: "Bram", as: "principal" }] }, first.id)).error).toBeUndefined();
    await b.t.writes.run(() => b.t.s.addChanges(first.id, [...PACK, packEvent("minds.learn", learn("bram_twin", TOLD, { how: "witnessed" }))]));
    await b.t.tie(first);
    const id = charactersOf(b.t.db, USER, [CHAT]).find((c) => c.name === "Bram");
    expect(id?.person).toBeNull();
    const bram = await imported(b, "Bram");
    expect(bram).toContain("Summary: Keeps the inn.");
    expect(bram).not.toContain("That older record also holds");
    expect(bram).not.toContain("still open");
    expect(b.t.record().pending(id?.id ?? "")).toEqual({ entity: null, facts: [], plans: [] });
  });
});
