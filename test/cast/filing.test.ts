// A character carried over from the earlier build files what it carried itself: its own agent marks each old mind file filed with
// `remember` (`filed`), alone or beside the memories a file gave it; a file filed is no longer handed to it and stays on the record as
// it was written. Bram here is carried as the migration carries a character: his old mind files as rows of his mind, and the older
// minds pack's own record of him (its notes, its plans, the facts he holds) as that pack's events of the first turn. Every name, word and
// date here is invented.

import { describe, expect, test } from "bun:test";
import type { AgentRef, JsonObject, JsonValue } from "rp-harness/contract";
import { importedFiles, importedText, isFiled } from "../../src/cast/imported";
import { charactersOf, type CastWrite } from "../../src/cast/record";
import { type Bench, CHAT, openBench, texts, USER, wordsFromFiles } from "./rig";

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
  await b.t.writes.run(() =>
    b.t.s.addChanges(first.id, [packEvent("minds.memory", { entity: "bram", at: 0, notes: [{ id: "n1", text: "The reeve counts twice.", salience: 4, at: 0 }], commitments: [], resolved: [], plans: [], told: [], summary: "Keeps the inn." })]),
  );
  await b.t.tie(first);
  return { b, id };
}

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
