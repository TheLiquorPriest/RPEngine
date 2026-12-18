// A character carried over from the earlier build files what it carried itself: its own agent marks each old mind file filed with
// `remember` (`filed`, at the top of the call), alone or beside the memories a file gave it; a file filed is no longer handed to it and stays on the record as
// it was written. Bram here is carried as the migration carries a character: his old mind files as rows of his mind, and the older
// minds pack's own record of him (its notes, its plans, the facts he holds) as that pack's events of the first turn. Every name, word and
// date here is invented.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { AgentRef } from "../../src/shared/host-contracts";
import type { JsonObject, JsonValue } from "rp-harness/contracts";
import type { TemplatePart } from "../../src/app/guidance";
import { importedFiles, importedText, isFiled } from "../../src/cast/imported";
import { heldSecrets } from "../../src/shared/minds";
import { charactersOf, type CastWrite } from "../../src/cast/record";
import { type CastCharacter, castRoutes, type CastRoutesDeps } from "../../src/cast/index";
import { type CastViewName, castViews } from "../../src/cast/views";
import { shippedTexts } from "../../src/iface/texts";
import { callRoute } from "../app/call";
import { inventedWorld } from "../store/fixtures";
import { type Bench, CHAT, dataOf, openBench, shippedLayouts, texts, tokensOf, USER, wordsFromFiles } from "./rig";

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
  const id = (await charactersOf(b.t.db, USER, [CHAT])).find((c) => c.name === "Bram")?.id ?? "";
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
    const r = await b.play("remember", { filed: ["core"] }, turn.id, BRAM);
    expect(r.error).toBeUndefined();
    expect(wordsFromFiles(r)).toBe(true);
    expect(lines(r)).toEqual(["Filed: core.md. It is not given again, and stays on the record as written. Still to file: now.md, minds."]);
    await b.t.tie(turn);
    const files = importedFiles(await b.t.record(), id);
    const core = files.find((f) => f.fields.file === "core.md");
    expect(core !== undefined && isFiled(core)).toBe(true);
    expect(core === undefined ? null : ((await importedText(b.t.db, USER, core)) ?? core.fields.text)).toBe(CORE);
    expect(files.filter((f) => !isFiled(f)).map((f) => f.fields.file)).toEqual(["now.md", "minds"]);
    // The mark is Bram's own bookkeeping, as recalling is: it never counts as a write with no source.
    expect((await b.t.s.changes(turn.id)).filter((c) => c.handle === BRAM.id).map((c) => [c.op, c.source])).toEqual([[expect.any(String), "character"]]);
  });

  test("beside the memories, a file of theirs is filed after the memory is written; a name that is none of theirs, or one filed already, is said, and the rest is written", async () => {
    const { b, id } = await carriedOver();
    const first = await b.t.begin();
    expect((await b.play("remember", { filed: "core.md" }, first.id, BRAM)).error).toBeUndefined();
    await b.t.tie(first);
    const turn = await b.t.begin();
    const r = await b.play("remember", { memories: [{ text: "Wren was waiting at the door again.", gist: "Wren at the door.", source: "character" }], filed: ["now.md", "core.md", "diary.md", "now"] }, turn.id, BRAM);
    expect(r.error).toBeUndefined();
    expect(wordsFromFiles(r)).toBe(true);
    expect(r.reports).toEqual([
      "You carry no old mind file core.md that waits to be filed. Those that wait: now.md, minds.",
      "You carry no old mind file diary.md that waits to be filed. Those that wait: now.md, minds.",
    ]);
    expect(lines(r)).toEqual(["Filed: now.md. It is not given again, and stays on the record as written. Still to file: minds."]);
    const written = (await b.t.s.changes(turn.id)).filter((c) => c.handle === BRAM.id);
    expect(written.map((c) => c.source)).toEqual(["character", "character"]);
    expect(JSON.stringify(written[1]?.value)).toContain("filed");
    await b.t.tie(turn);
    expect((await b.t.record()).of(id, "memory").map((m) => m.fields.gist)).toEqual(["Wren at the door."]);
    expect(importedFiles(await b.t.record(), id).filter((f) => !isFiled(f)).map((f) => f.fields.file)).toEqual(["minds"]);
  });

  test("filed inside a memory is not read there: the answer says plainly that no file was marked filed and where filed goes, with what still waits; the memory is written, and no file is filed", async () => {
    const { b, id } = await carriedOver();
    const turn = await b.t.begin();
    const r = await b.play("remember", { memories: [{ text: "Wren was waiting at the door again.", gist: "Wren at the door.", source: "character", filed: ["core.md"] }] }, turn.id, BRAM);
    expect(r.error).toBeUndefined();
    expect(wordsFromFiles(r)).toBe(true);
    expect(r.reports).toEqual(["filed inside a memory is not read, so the files named there were not marked filed: name them in filed at the top of the call, beside memories. Still to file: core.md, now.md, minds."]);
    expect(lines(r)).toEqual([]);
    await b.t.tie(turn);
    expect((await b.t.record()).of(id, "memory").map((m) => m.fields.gist)).toEqual(["Wren at the door."]);
    expect(importedFiles(await b.t.record(), id).filter((f) => !isFiled(f)).map((f) => f.fields.file)).toEqual(["core.md", "now.md", "minds"]);
  });

  test("filed inside a memory beside another key the memory does not read: the plain line once for the call, and the memory's own line names the other key alone", async () => {
    const { b } = await carriedOver();
    const turn = await b.t.begin();
    const r = await b.play("remember", { memories: [{ text: "Wren was waiting at the door again.", gist: "Wren at the door.", source: "character", filed: ["core.md"], mood: "wary" }, { text: "The reeve came late.", gist: "The reeve late.", source: "character", filed: "now.md" }] }, turn.id, BRAM);
    expect(r.error).toBeUndefined();
    expect(r.reports).toEqual([
      "filed inside a memory is not read, so the files named there were not marked filed: name them in filed at the top of the call, beside memories. Still to file: core.md, now.md, minds.",
      "Operation 1 (memory) was written without mood. It reads id, text, gist, weight, tone, who, about, from, top, taken, when.",
    ]);
  });

  test("a call with neither memories nor filed is refused as before, and nothing is written", async () => {
    const { b, id } = await carriedOver();
    const turn = await b.t.begin();
    for (const args of [{}, { memories: [] }, { filed: [] }, { memories: [], filed: "" }] as JsonObject[]) {
      const r = await b.play("remember", args, turn.id, BRAM);
      expect(r.error).toBe(true);
      expect(lines(r)).toEqual(["memories cannot be read: send a list of memories."]);
    }
    expect((await b.t.s.changes(turn.id)).filter((c) => c.handle === BRAM.id)).toEqual([]);
    expect(importedFiles(await b.t.record(turn), id).every((f) => !isFiled(f))).toBe(true);
  });

  test("a swipe of the turn that filed takes the mark back, and the file is handed again", async () => {
    const { b, id } = await carriedOver();
    const turn = await b.t.begin();
    expect((await b.play("remember", { filed: ["core.md", "now.md"] }, turn.id, BRAM)).error).toBeUndefined();
    await b.t.tie(turn);
    expect(importedFiles(await b.t.record(), id).filter((f) => !isFiled(f)).map((f) => f.fields.file)).toEqual(["minds"]);
    await b.t.tie(await b.t.swipe(), "another reply");
    expect(importedFiles(await b.t.record(), id).filter((f) => !isFiled(f)).map((f) => f.fields.file)).toEqual(["core.md", "now.md", "minds"]);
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
    const id = (await charactersOf(b.t.db, USER, [CHAT])).find((c) => c.name === "Bram");
    expect(id?.person).toBeNull();
    const bram = await imported(b, "Bram");
    expect(bram).toContain("Summary: Keeps the inn.");
    expect(bram).not.toContain("That older record also holds");
    expect(bram).not.toContain("still open");
    expect((await b.t.record()).pending(id?.id ?? "")).toEqual({ entity: null, facts: [], plans: [] });
  });
});

/** The older minds pack's slice of the chat's state at its head. */
const pack = async (b: Bench): Promise<{ knowledge: { facts: JsonObject; holdings: Record<string, JsonObject> }; chars: Record<string, { plans: JsonObject[] }> }> => (await b.t.s.headState(CHAT)).state.world.packs.minds as never;

describe("marking the older minds pack's notes filed", () => {
  test("carries each of the character's holdings that is no lore secret's into a row, once, and closes each plan the pack holds open for them, in the same write; a lore secret's holding stays where it was", async () => {
    const { b, id } = await carriedOver();
    const before = structuredClone(await pack(b));
    const secretsBefore = heldSecrets(await pack(b), "bram");
    const turn = await b.t.begin();
    const r = await b.play("remember", { filed: ["minds"] }, turn.id, BRAM);
    expect(r.error).toBeUndefined();
    expect(wordsFromFiles(r)).toBe(true);
    expect(lines(r)).toEqual([
      "Filed: minds. It is not given again, and stays on the record as written. Still to file: core.md, now.md.",
      "With the notes filed, 3 statements the older record held of what Bram knows are now rows of their knowledge.",
      "With the notes filed, 2 plans the older record still held open for Bram are closed there.",
    ]);
    await b.t.tie(turn);

    const rows = (await b.t.record()).of(id, "knowledge");
    expect(rows.map((k) => [k.id, k.at])).toEqual([
      [`carried:${id}:${CLAIM}`, 120],
      [`carried:${id}:${TOLD}`, 120],
      [`carried:${id}:${STAGE}`, 120],
    ]);
    expect(rows.map((k) => k.fields)).toEqual([
      { text: "The reeve pads his ledger.", learned: "witnessed", belief: "true", sure: 0.9, about: ["Bram"], about_refs: ["entity:bram"] },
      { text: "Odile hides coin under the third cask.", learned: "told", told_by: "Odile", belief: "uncertain", sure: 0.5, kept_from: ["Wren"], about: ["Odile"], about_refs: ["entity:odile"] },
      { text: "Wren was asked to carry the sealed letter.", learned: "authored", belief: "true", sure: 1, about: ["Wren"], about_refs: ["entity:wren"] },
    ]);
    // Each row and each closing is a change of the filing's turn, recorded as what the earlier build kept.
    const changes = await b.t.s.changes(turn.id);
    expect(changes.filter((c) => JSON.stringify(c.value).includes(`carried:${id}:`)).map((c) => c.source)).toEqual(["import", "import", "import"]);
    expect(changes.filter((c) => c.op === "minds.plan").map((c) => [c.source, (c.value as { data: JsonObject }).data.plan])).toEqual([
      ["import", "pl-cellar"],
      ["import", "pl-guess"],
    ]);

    // The pack holds no open plan of his now; each closed with the reason, and nothing else of it changed.
    const after = await pack(b);
    expect(after.chars.bram?.plans.map((p) => [p.id, p.status, p.reason])).toEqual([
      ["pl-cellar", "dropped", "carried from an earlier build; what they mean to do is theirs to keep now"],
      ["pl-roof", "done", null],
      ["pl-guess", "dropped", "carried from an earlier build; what they mean to do is theirs to keep now"],
    ]);
    expect(after.knowledge).toEqual(before.knowledge);
    expect(heldSecrets(after, "bram")).toEqual(secretsBefore);
    expect(heldSecrets(after, "bram").lore).toEqual(["reeve-debt"]);
    expect((await b.t.record()).pending(id)).toEqual({ entity: "bram", facts: [], plans: [] });
  });

  test("a second filing writes nothing twice; unfiling takes back neither the rows nor the closings; a struck row is not carried again", async () => {
    const { b, id } = await carriedOver();
    const first = await b.t.begin();
    expect((await b.play("remember", { filed: ["minds"] }, first.id, BRAM)).error).toBeUndefined();
    await b.t.tie(first);
    const rowsOf = async (): Promise<number[]> => (await b.t.record()).of(id, "knowledge", true).map((k) => k.rows.length);
    expect(await rowsOf()).toEqual([1, 1, 1]);

    // By remember again: nothing waits by that name.
    const again = await b.t.begin();
    const twice = await b.play("remember", { filed: ["minds"] }, again.id, BRAM);
    expect(twice.reports).toEqual(["You carry no old mind file minds that waits to be filed. Those that wait: core.md, now.md."]);
    // Unfiled and struck one by the Author, then filed again by cast_update: the mark alone is written.
    const back = await b.play("cast_update", { operations: [{ op: "filed", who: "Bram", files: ["minds"], drop: true }, { op: "knowledge", who: "Bram", id: `carried:${id}:${TOLD}`, drop: true, why: "Odile moved the coin." }] }, again.id);
    expect(back.error).toBeUndefined();
    await b.t.tie(again);
    expect((await b.t.record()).pending(id)).toEqual({ entity: "bram", facts: [], plans: [] });
    const refile = await b.t.begin();
    const r = await b.play("cast_update", { operations: [{ op: "filed", who: "Bram", files: ["minds"], source: "author" }] }, refile.id);
    expect(r.error).toBeUndefined();
    expect(lines(r)).toEqual([]);
    await b.t.tie(refile);
    expect(await rowsOf()).toEqual([1, 2, 1]);
    expect((await b.t.s.changes(refile.id)).filter((c) => c.op === "minds.plan" || JSON.stringify(c.value).includes("carried:"))).toEqual([]);
  });

  test("a swipe of the filing's turn takes back the mark, the rows and the closings; showing it again brings them back", async () => {
    const { b, id } = await carriedOver();
    const turn = await b.t.begin();
    expect((await b.play("remember", { filed: ["minds"] }, turn.id, BRAM)).error).toBeUndefined();
    const filed = await b.t.tie(turn);
    const open = async (): Promise<JsonValue[]> => ((await pack(b)).chars.bram?.plans ?? []).filter((p) => p.status === "open").map((p) => p.id as JsonValue);
    expect(await open()).toEqual([]);
    await b.t.tie(await b.t.swipe(), "another reply");
    expect((await b.t.record()).of(id, "knowledge")).toEqual([]);
    expect(await open()).toEqual(["pl-cellar", "pl-guess"]);
    expect((await b.t.record()).pending(id)).toEqual({ entity: "bram", facts: [CLAIM, TOLD, STAGE].sort(), plans: ["pl-cellar", "pl-guess"] });
    await b.t.showSwipe(filed);
    expect((await b.t.record()).of(id, "knowledge").length).toBe(3);
    expect(await open()).toEqual([]);
  });

  test("by cast_update, as by remember: the same rows and closings, said in the answer", async () => {
    const { b, id } = await carriedOver();
    const turn = await b.t.begin();
    const r = await b.play("cast_update", { operations: [{ op: "filed", who: "Bram", files: ["minds", "core.md"], source: "author" }] }, turn.id);
    expect(r.error).toBeUndefined();
    expect(wordsFromFiles(r)).toBe(true);
    expect(lines(r)).toEqual([
      "With the notes filed, 3 statements the older record held of what Bram knows are now rows of their knowledge.",
      "With the notes filed, 2 plans the older record still held open for Bram are closed there.",
    ]);
    await b.t.tie(turn);
    expect((await b.t.record()).of(id, "knowledge").map((k) => k.id)).toEqual([CLAIM, TOLD, STAGE].map((f) => `carried:${id}:${f}`));
    expect(((await pack(b)).chars.bram?.plans ?? []).filter((p) => p.status === "open")).toEqual([]);
  });

  test("where the person is not certain, filing marks the notes and carries and closes nothing", async () => {
    const world = inventedWorld();
    world.entities.bram_twin = { id: "bram_twin", kind: "character", name: "Bram", tier: "background", fields: { place: "market_square" }, relations: [] };
    const b = await openBench({}, world);
    const first = await b.t.begin();
    expect((await b.play("cast_update", { operations: [{ op: "cast", who: "Bram", as: "principal" }] }, first.id)).error).toBeUndefined();
    await b.t.writes.run(() => b.t.s.addChanges(first.id, [...PACK, packEvent("minds.learn", learn("bram_twin", TOLD, { how: "witnessed" }))]));
    await b.t.tie(first);
    const id = (await charactersOf(b.t.db, USER, [CHAT])).find((c) => c.name === "Bram")?.id ?? "";
    const turn = await b.t.begin();
    const r = await b.play("remember", { filed: ["minds"] }, turn.id, BRAM);
    expect(lines(r)).toEqual(["Filed: minds. It is not given again, and stays on the record as written. Nothing carried waits to be filed now."]);
    await b.t.tie(turn);
    expect((await b.t.record()).of(id, "knowledge")).toEqual([]);
    expect(((await pack(b)).chars.bram?.plans ?? []).filter((p) => p.status === "open").map((p) => p.id)).toEqual(["pl-cellar", "pl-guess"]);
  });

  test("a character whose own person the pack does not hold is carried nothing, though the pack holds another of its name", async () => {
    const world = inventedWorld();
    world.entities.bram_twin = { id: "bram_twin", kind: "character", name: "Bram Junior", tier: "background", fields: { place: "market_square" }, relations: [] };
    const b = await openBench({}, world);
    const first = await b.t.begin();
    expect((await b.play("cast_update", { operations: [{ op: "cast", who: "Bram", as: "principal", person: "bram_twin" }] }, first.id)).error).toBeUndefined();
    await b.t.writes.run(() => b.t.s.addChanges(first.id, PACK));
    await b.t.tie(first);
    const bram = (await charactersOf(b.t.db, USER, [CHAT])).find((c) => c.name === "Bram");
    expect(bram?.person).toBe("bram_twin");
    const id = bram?.id ?? "";
    expect((await b.t.record()).pending(id)).toEqual({ entity: null, facts: [], plans: [] });
    const turn = await b.t.begin();
    const r = await b.play("remember", { filed: ["minds"] }, turn.id, BRAM);
    expect(lines(r)).toEqual(["Filed: minds. It is not given again, and stays on the record as written. Nothing carried waits to be filed now."]);
    await b.t.tie(turn);
    expect((await b.t.record()).of(id, "knowledge")).toEqual([]);
    expect(((await pack(b)).chars.bram?.plans ?? []).filter((p) => p.status === "open").map((p) => p.id)).toEqual(["pl-cellar", "pl-guess"]);
  });
});

/** Bram's `minds` notes as this reading has them. */
const mindsFile = async (b: Bench, id: string) => importedFiles(await b.t.record(), id).find((f) => f.fields.file === "minds");

/** Files Bram's `minds` notes on a turn of their own, by `cast_update`; then nothing of them waits, and nothing is left to carry or close. */
async function fileMinds(b: Bench, id: string): Promise<string[]> {
  const turn = await b.t.begin();
  const r = await b.play("cast_update", { operations: [{ op: "filed", who: "Bram", files: ["minds"], source: "author" }] }, turn.id);
  expect(r.error).toBeUndefined();
  await b.t.tie(turn);
  const file = await mindsFile(b, id);
  expect(file === undefined || isFiled(file)).toBe(true);
  expect({ ...(await b.t.record()).pending(id), entity: null }).toEqual({ entity: null, facts: [], plans: [] });
  return lines(r);
}

describe("the minds notes wait while filing them would carry or close anything", () => {
  test("notes an earlier build marked filed wait while the pack still holds what filing carries: every reading sees them waiting, and filing them carries it and ends the wait; the mark is not rewritten", async () => {
    const { b, id } = await carriedOver();
    const marked = await b.t.begin();
    await b.t.write(marked, [{ character: id, part: "mind", item: `imported:${id}:minds`, value: { kind: "imported", file: "minds", filed: true } }], "migration");
    await b.t.tie(marked);
    const file = await mindsFile(b, id);
    expect(file === undefined ? null : [isFiled(file), file.rows.map((r) => r.value.filed)]).toEqual([false, [true]]);
    const own = dataOf(await b.call("self_read", { part: "knowledge" }, null, BRAM)).knowledge as JsonObject[];
    expect(own.filter((k) => k.carried === true)).toHaveLength(3);
    const turn = await b.t.begin();
    const r = await b.play("remember", { filed: ["minds"] }, turn.id, BRAM);
    expect(r.reports).toBeUndefined();
    expect(lines(r)).toEqual([
      "Filed: minds. It is not given again, and stays on the record as written. Still to file: core.md, now.md.",
      "With the notes filed, 3 statements the older record held of what Bram knows are now rows of their knowledge.",
      "With the notes filed, 2 plans the older record still held open for Bram are closed there.",
    ]);
    await b.t.tie(turn);
    expect(isFiled((await mindsFile(b, id)) ?? (null as never))).toBe(true);
    expect((await b.t.record()).pending(id)).toEqual({ entity: "bram", facts: [], plans: [] });
    expect((await b.t.record()).items.get(`imported:${id}:minds`)?.rows.map((r) => r.value.filed)).toEqual([true, true]);
  });

  test("notes filed while knowledge was not tracked wait again once it is, for the holdings alone; filing them again carries those and ends the wait", async () => {
    const { b, id } = await carriedOver();
    const off = await b.t.begin();
    await b.t.writes.run(() => b.t.s.addChanges(off.id, [packEvent("minds.knowledge", { on: false })]));
    await b.t.tie(off);
    // Not tracked: filing closes the plans and carries no holding; nothing waits after.
    expect((await b.t.record()).pending(id)).toEqual({ entity: "bram", facts: [], plans: ["pl-cellar", "pl-guess"] });
    expect(await fileMinds(b, id)).toEqual(["With the notes filed, 2 plans the older record still held open for Bram are closed there."]);
    const on = await b.t.begin();
    await b.t.writes.run(() => b.t.s.addChanges(on.id, [packEvent("minds.knowledge", { on: true })]));
    await b.t.tie(on);
    expect(isFiled((await mindsFile(b, id)) ?? (null as never))).toBe(false);
    expect((await b.t.record()).pending(id)).toEqual({ entity: "bram", facts: [CLAIM, TOLD, STAGE].sort(), plans: [] });
    expect(await fileMinds(b, id)).toEqual(["With the notes filed, 3 statements the older record held of what Bram knows are now rows of their knowledge."]);
  });

  test("where a filing would write nothing, nothing waits for it: the person not certain, the world not one the store can read", async () => {
    const world = inventedWorld();
    world.entities.bram_twin = { id: "bram_twin", kind: "character", name: "Bram", tier: "background", fields: { place: "market_square" }, relations: [] };
    const twin = await openBench({}, world);
    const first = await twin.t.begin();
    expect((await twin.play("cast_update", { operations: [{ op: "cast", who: "Bram", as: "principal" }] }, first.id)).error).toBeUndefined();
    await twin.t.writes.run(() => twin.t.s.addChanges(first.id, [...PACK, packEvent("minds.learn", learn("bram_twin", TOLD, { how: "witnessed" }))]));
    await twin.t.tie(first);
    const twinId = (await charactersOf(twin.t.db, USER, [CHAT])).find((c) => c.name === "Bram")?.id ?? "";
    expect(await fileMinds(twin, twinId)).toEqual([]);

    const { b, id } = await carriedOver();
    const turn = await b.t.begin();
    (b.t.store.env as { worlds: unknown }).worlds = () => undefined;
    expect((await b.t.record()).pending(id)).toEqual({ entity: null, facts: [], plans: [] });
    const answer = await b.play("cast_update", { operations: [{ op: "filed", who: "Bram", files: ["minds"], source: "author" }] }, turn.id);
    expect(answer.error).toBeUndefined();
    expect(lines(answer)).toEqual([]);
  });
});

describe("what a character knows, in one reading", () => {
  /** The Cast page's route of one character, as the application mounts it. */
  async function page(b: Bench, character: string, query: Record<string, string> = {}): Promise<CastCharacter> {
    const deps: CastRoutesDeps = { store: b.t.store, writes: b.t.writes, files: () => shippedTexts(), settings: async () => ({}), onStage: async () => new Map(), sources: b.t.shelf.reader, changed: () => undefined, now: () => 7, jobs: async () => [] };
    const [, oneRoute] = castRoutes(deps);
    return await callRoute(oneRoute, { params: { chat: CHAT, character }, query, user: USER });
  }
  /** Each statement by its words and how it is marked: a row by its id, one carried as carried, a held secret by its fact. */
  const marked = (k: JsonObject): JsonValue[] => [k.text ?? null, typeof k.id === "string" ? k.id : k.carried === true ? "carried" : k.held === true ? `held ${String(k.fact)}` : null];

  test("before and after filing, self_read, cast_query with and without who, the outline's count and the Cast page name the same statements, none twice", async () => {
    const { b, id } = await carriedOver();
    const turn = await b.t.begin();
    expect((await b.play("cast_update", { operations: [{ op: "knowledge", who: "Bram", text: "The cellar floods in spring.", how: "He mopped it.", source: "author" }] }, turn.id)).error).toBeUndefined();
    await b.t.tie(turn);
    const row = (await b.t.record()).of(id, "knowledge")[0]?.id ?? "";
    const statements = {
      before: [
        ["The cellar floods in spring.", row],
        ["The reeve pads his ledger.", "carried"],
        ["Odile hides coin under the third cask.", "carried"],
        ["Wren was asked to carry the sealed letter.", "carried"],
      ],
      after: [
        ["The cellar floods in spring.", row],
        ["The reeve pads his ledger.", `carried:${id}:${CLAIM}`],
        ["Odile hides coin under the third cask.", `carried:${id}:${TOLD}`],
        ["Wren was asked to carry the sealed letter.", `carried:${id}:${STAGE}`],
      ],
    };
    const secret = ["The reeve owes the Lamplighters forty crowns.", `held ${SECRET}`];
    const readers = async (): Promise<{ own: JsonValue[][]; query: JsonValue[][]; knowers: JsonValue[][]; outline: string; page: JsonValue[][] }> => {
      const own = dataOf(await b.call("self_read", { part: "knowledge" }, null, BRAM)).knowledge as JsonObject[];
      const query = dataOf(await b.call("cast_query", { who: "Bram", part: "knowledge" }, null)).knowledge as JsonObject[];
      const knowers = dataOf(await b.call("cast_query", { part: "knowledge", words: "the" }, null)).knowers as JsonObject[];
      const parts = dataOf(await b.call("self_read", {}, null, BRAM)).parts as JsonObject[];
      const shown = await page(b, id);
      return {
        own: own.map(marked),
        query: query.map(marked),
        knowers: ((knowers.find((k) => k.who === "Bram")?.knows as JsonObject[]) ?? []).map(marked),
        outline: JSON.stringify(parts.find((p) => p.part === "knowledge")?.count),
        page: [...shown.knowledge.items.map((k) => [(k.fields.text as JsonValue) ?? null, k.id]), ...shown.knowledge.carried.map((k) => [(k.fields.text as JsonValue) ?? null, "carried"])],
      };
    };

    const before = await readers();
    expect(before).toEqual({ own: statements.before, query: [...statements.before, secret], knowers: [...statements.before, secret], outline: "4", page: statements.before });
    // The carried statements come after the page of entries that ends the list, and on no other.
    const earlier = await page(b, id, { part: "knowledge", skip: "1" });
    expect([earlier.knowledge.items, earlier.knowledge.after, earlier.knowledge.carried]).toEqual([[], 1, []]);
    // Asked by gist, a held secret keeps its fact, so that it can still be told.
    const gist = (dataOf(await b.call("cast_query", { who: "Bram", part: "knowledge", how: "gist" }, null)).knowledge as JsonObject[]).find((k) => k.held === true);
    expect(gist).toMatchObject({ fact: SECRET, held: true });
    // The character's own reading gives each statement with how it came to know it, whether it believes it, how surely and whom it keeps it from.
    const own = dataOf(await b.call("self_read", { part: "knowledge", subject: "cask" }, null, BRAM)).knowledge as JsonObject[];
    expect(own).toEqual([{ text: "Odile hides coin under the third cask.", told_by: "Odile", about: ["Odile"], learned: "told", belief: "uncertain", sure: 0.5, kept_from: ["Wren"], carried: true, date: expect.any(String) }]);

    const filing = await b.t.begin();
    expect((await b.play("remember", { filed: ["minds"] }, filing.id, BRAM)).error).toBeUndefined();
    // Read at the filing's own turn, before its reply is tied: the rows, and nothing carried beside them.
    expect((dataOf(await b.call("cast_query", { who: "Bram", part: "knowledge" }, filing.id)).knowledge as JsonObject[]).map(marked)).toEqual([...statements.after, secret]);
    await b.t.tie(filing);
    expect(await readers()).toEqual({ own: statements.after, query: [...statements.after, secret], knowers: [...statements.after, secret], outline: "4", page: statements.after });

    // A held secret is shown as the lore keeps it, by its fact, with how it was learned.
    const held = (dataOf(await b.call("cast_query", { who: "Bram", part: "knowledge" }, null)).knowledge as JsonObject[]).find((k) => k.held === true);
    expect(held).toEqual({ fact: SECRET, text: "The reeve owes the Lamplighters forty crowns.", learned: "witnessed", belief: "true", sure: 1, held: true });
  });
});

describe("an ensemble's session files for one member at a time", () => {
  test("remember with who, memories and filed writes that member's memory, then marks their files filed and carries their notes, as their own agent's would", async () => {
    const { b, id } = await carriedOver();
    const cast = await b.t.begin();
    expect((await b.play("cast_update", { operations: [{ op: "cast", who: "Bram", as: "supporting", group: "The Lamp and Ladle", source: "author" }] }, cast.id)).error).toBeUndefined();
    await b.t.tie(cast);
    const ensemble: AgentRef = { id: "ensemble-1", definition: "ensemble", plays: "the-lamp-and-ladle" };
    const turn = await b.t.begin();
    const r = await b.play("remember", { who: "Bram", memories: [{ text: "The reeve's man counted the casks twice.", gist: "The casks counted twice.", source: "character" }], filed: ["core.md", "minds"] }, turn.id, ensemble);
    expect(r.error).toBeUndefined();
    expect(wordsFromFiles(r)).toBe(true);
    expect(r.reports ?? []).toEqual([]);
    expect(lines(r)[0]).toBe("Filed: core.md, minds. They are not given again, and stay on the record as written. Still to file: now.md.");
    await b.t.tie(turn);
    expect((await b.t.record()).of(id, "memory").map((m) => m.fields.gist)).toEqual(["The casks counted twice."]);
    expect(importedFiles(await b.t.record(), id).filter((f) => !isFiled(f)).map((f) => f.fields.file)).toEqual(["now.md"]);
    expect((await b.t.record()).of(id, "knowledge").map((k) => k.id)).toEqual([CLAIM, TOLD, STAGE].map((f) => `carried:${id}:${f}`));
  });

  test("a key the ensemble's remember does not read at its top is named, with who among what it reads, and the call is done", async () => {
    const { b, id } = await carriedOver();
    const cast = await b.t.begin();
    expect((await b.play("cast_update", { operations: [{ op: "cast", who: "Bram", as: "supporting", group: "The Lamp and Ladle", source: "author" }] }, cast.id)).error).toBeUndefined();
    await b.t.tie(cast);
    const ensemble: AgentRef = { id: "ensemble-1", definition: "ensemble", plays: "the-lamp-and-ladle" };
    const turn = await b.t.begin();
    const r = await b.play("remember", { who: "Bram", source: "character", filed: "now.md" }, turn.id, ensemble);
    expect(r.error).toBeUndefined();
    expect(r.reports).toEqual(["source at the top of the call was not read: there remember reads who, memories, filed. What belongs to one item of a list goes inside that item."]);
    await b.t.tie(turn);
    expect(importedFiles(await b.t.record(), id).filter((f) => !isFiled(f)).map((f) => f.fields.file)).toEqual(["core.md", "minds"]);
  });
});
