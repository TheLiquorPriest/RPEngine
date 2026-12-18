// A name that is not in the cast yet, as the Author met it live: the perception it wrote for someone
// it had not cast. Played as the harness plays a call. Every name here is made up.

import { describe, expect, test } from "bun:test";
import type { JsonObject } from "rp-harness/contracts";
import { castAt } from "../../src/cast/path";
import { addCharacter, CastRecord, charactersOf } from "../../src/cast/record";
import { CHAT, dataOf, openBench, texts, USER, wordsFromFiles } from "./rig";

/** The perception sent live, for someone the Author had not cast. */
const MARTA: JsonObject = {
  perceptions: [{ who: "Marta Venn", moment: "Ida climbs the lamp stair", reach: "whole", content: "Boots on the iron stair, then Ida at the hatch, soaked.", missed: "Why she came out in the gale.", knows: ["Ida Pell is on the rock tonight."] }],
};

describe("a name that is not in the cast yet", () => {
  test("perceive makes the character, not yet cast, writes the perception the Author sent, and says so once", async () => {
    const b = await openBench();
    const turn = await b.t.begin();
    const r = await b.play("perceive", MARTA, turn.id);
    expect(r.error).toBeUndefined();
    expect(wordsFromFiles(r)).toBe(true);
    expect(texts(r).filter((t) => !t.startsWith("{"))).toEqual(["Marta Venn was not in the cast, so they were added to it, not yet cast."]);
    const [marta] = await charactersOf(b.t.db, USER, [CHAT]);
    expect(marta?.name).toBe("Marta Venn");
    const [p] = dataOf(r).perceptions as JsonObject[];
    expect(p?.who).toEqual({ id: marta?.id, name: "Marta Venn" });
    const record = await b.t.record(turn);
    expect(record.of(marta?.id ?? "", "perception").map((x) => x.fields.content)).toEqual(["Boots on the iron stair, then Ida at the hatch, soaked."]);
    expect(record.of(marta?.id ?? "", "knowledge").map((x) => x.fields.text)).toEqual(["Ida Pell is on the rock tonight."]);
    expect(record.of(marta?.id ?? "", "casting")).toEqual([]);

    // Cast later, she is the same character: nothing is made twice, and nothing more is said of her.
    const cast = await b.play("cast_update", { operations: [{ op: "cast", who: "Marta Venn", as: "principal" }] }, turn.id);
    expect(cast.error).toBeUndefined();
    expect(texts(cast).filter((t) => !t.startsWith("{"))).toEqual([]);
    expect((await charactersOf(b.t.db, USER, [CHAT])).map((c) => c.id)).toEqual([marta?.id]);
  });

  test("only a deliberate casting introduces a name anywhere in the batch, even after an edit", async () => {
    const b = await openBench();
    const turn = await b.t.begin();
    const r = await b.play(
      "cast_update",
      {
        operations: [
          { op: "knowledge", who: "Ida Pell", text: "The causeway floods at the spring tide." },
          { op: "relationship", who: "Tobin Lorne", with: "Ida Pell", text: "Owes her for the crossing." },
          { op: "cast", who: "Tobin Lorne", as: "supporting" },
          { op: "cast", who: "Ida Pell", as: "principal" },
        ],
      },
      turn.id,
    );
    expect(r.error).toBeUndefined();
    expect(wordsFromFiles(r)).toBe(true);
    expect(texts(r).filter((t) => !t.startsWith("{"))).toEqual([]);
    const made = new Map((await charactersOf(b.t.db, USER, [CHAT])).map((c) => [c.name, c.id]));
    expect([...made.keys()].sort()).toEqual(["Ida Pell", "Tobin Lorne"]);
    const record = await b.t.record(turn);
    expect(record.of(made.get("Ida Pell") ?? "", "knowledge").map((x) => x.fields.text)).toEqual(["The causeway floods at the spring tide."]);
    expect(record.of(made.get("Ida Pell") ?? "", "casting").map((x) => x.fields.as)).toEqual(["principal"]);
    expect(record.of(made.get("Tobin Lorne") ?? "", "casting").map((x) => x.fields.as)).toEqual(["supporting"]);
  });

  test("a missing edit, look-only cast, group, or unresolved id cannot create or leave a partial write", async () => {
    const b = await openBench();
    const turn = await b.t.begin();
    const group = "North Lanterns";
    const cast = await b.play("cast_update", { operations: ["Ira", "Una"].map((who) => ({ op: "cast", who, as: "supporting", group })) }, turn.id);
    expect(cast.error).toBeUndefined();
    const before = await charactersOf(b.t.db, USER, [CHAT]);
    const [ira, una] = before;
    const changes = await b.t.s.changes(turn.id);
    const badEdits: JsonObject[] = [
      { op: "knowledge", who: "Iraa", text: "Misfiled." },
      { op: "bind", who: "Iraa", card: "lost", drop: true },
      { op: "cast", who: "c-99999", as: "principal" },
      { op: "cast", who: group, as: "extra" },
      { op: "note", who: "ensemble:north-lanterns", text: "Misfiled." },
      { op: "note", who: "Ira", id: " ", text: "Correction." },
    ];
    for (const bad of badEdits) {
      const refused = await b.play("cast_update", { operations: [
        { op: "cast", who: "Fen", as: "extra" },
        { op: "note", who: "Una", text: "Must roll back." },
        { op: "cast", who: "Iraa", as: "supporting", near: true },
        bad,
      ] }, turn.id);
      expect(refused.error).toBe(true);
      expect(wordsFromFiles(refused)).toBe(true);
    }
    const badWitnesses: JsonObject[] = [{ who: group }, { who: "north-lanterns" }, { who: "ensemble:north-lanterns" }, { who: "c-99999" }, { who: "Iraa", id: "p-404" }, { who: "Ira", id: " " }, { who: "Iraa", drop: true }];
    for (const bad of badWitnesses) {
      const result = await b.play("perceive", { perceptions: [{ who: "Fen", reach: "whole" }, { ...bad, reach: "whole", content: "Misfiled." }] }, turn.id);
      expect(result.error).toBe(true);
    }
    expect(await charactersOf(b.t.db, USER, [CHAT])).toEqual(before);
    expect(await b.t.s.changes(turn.id)).toEqual(changes);
    const written = await b.play("cast_update", { operations: [{ op: "note", who: una!.id, text: "Saw the beacon." }] }, turn.id);
    expect((dataOf(written).operations as JsonObject[])[0]?.who).toEqual({ id: una!.id, name: "Una" });
    const record = await b.t.record(turn);
    expect(record.of(una!.id, "note").map((x) => x.fields.text)).toEqual(["Saw the beacon."]);
    expect(record.of(ira!.id, "note")).toEqual([]);
  });

  test("namesakes on a branch require an id for edits, perceptions and the ensemble's own writes", async () => {
    const b = await openBench();
    const turn = await b.t.begin();
    await b.play("cast_update", { operations: [{ op: "cast", who: "Nia Moss", as: "supporting", group: "Watch" }] }, turn.id);
    const original = (await charactersOf(b.t.db, USER, [CHAT]))[0]!;
    await b.t.tie(turn);
    const chat = "branch";
    const map = Object.fromEntries(b.t.shown.map((m) => [m.id, `b-${m.id}`]));
    await b.t.writes.run(() => b.t.s.branchChat({ id: chat, from: CHAT, map, at: b.t.shown.at(-1)!.id }));
    const other = await b.t.writes.run((db) => addCharacter(db, USER, chat, "Nia Moss", 10));
    const call = (name: string, args: JsonObject) => b.tools.get(name)!.run(args, {
      scope: { user: USER, chat, session: "branch-session" }, run: "branch-run", callId: crypto.randomUUID(),
      agent: name === "mind_set" ? { id: "watch", definition: "ensemble", plays: "watch" } : { id: "author", definition: "author" },
      signal: new AbortController().signal, onUpdate: () => undefined,
    });
    const who = "NIA   Moss";
    const held = async () => await CastRecord.read(b.t.store, USER, await castAt(b.t.s, chat, null));
    const before = (await held()).items;
    for (const answer of [
      await call("cast_update", { operations: [{ op: "cast", who, as: "extra" }] }),
      await call("perceive", { perceptions: [{ who, reach: "whole" }] }),
      await call("mind_set", { who, entries: [{ kind: "want", text: "Quiet." }] }),
    ]) {
      expect(answer.error).toBe(true);
      expect(texts(answer)[0]).toContain("does not single out one character");
    }
    expect((await held()).items).toEqual(before);
    const written = await call("cast_update", { operations: [{ op: "note", who: original.id, text: "Before the fork." }] });
    expect((dataOf(written).operations as JsonObject[])[0]?.who).toEqual({ id: original.id, name: original.name });
    expect((await call("perceive", { perceptions: [{ who: other.id, reach: "whole", content: "A new watch." }] })).error).toBeUndefined();
    const after = await held();
    expect(after.of(original.id, "note").map((x) => x.fields.text)).toEqual(["Before the fork."]);
    expect(after.of(other.id, "note")).toEqual([]);
    expect(after.of(original.id, "perception")).toEqual([]);
    expect(after.of(other.id, "perception").map((x) => x.fields.content)).toEqual(["A new watch."]);
  });
});
