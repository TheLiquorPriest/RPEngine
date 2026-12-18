// A character's sheet as the cast keeps it: the settings of the sheet outside turns, read as a pin is (a swipe changes none, a branch
// keeps what was set before it, null takes one back); notes tied to turns, so a note written in a turn leaves with its swipe while the
// base stands; the casting's group and parked mark; and a record of the build before, which reads exactly as it read. Every name and
// every word here is made up.

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type CastCharacter, type CastEdited, type CastList, castRoutes, type CastRoutesDeps } from "../../src/cast/index";
import { addCharacter, castingInForce, castingItemId, charactersOf, chatLine, groupKey, setSheetSetting, sheetSettings, writeBase } from "../../src/cast/record";
import type { CastNoteWritten, SheetSettingsEdited, SheetSettingsShown } from "../../src/cast/shapes";
import { sheetRoutes } from "../../src/cast/sheet-routes";
import { Lines, SHIPPED_GUIDANCE, shippedTexts } from "../../src/iface/texts";
import { callRoute } from "../app/call";
import { CHAT, dataOf, openBench, openTable, type Table, texts, USER } from "./rig";

const LINES = Lines.parse(readFileSync(join(SHIPPED_GUIDANCE, ".prompts", "cast-answers.md"), "utf8"), "cast-answers.md");

/** The Cast page over a table, its sheet's routes beside the cast's; `at` is the moment each write of the page is made at. */
function pageOn(t: Table, at: { now: number }) {
  const deps: CastRoutesDeps = { store: t.store, writes: t.writes, files: () => shippedTexts(), settings: async () => ({}), onStage: async () => new Map(), sources: t.shelf.reader, changed: () => undefined, now: () => at.now, jobs: async () => [] };
  const [list, one, , , , casting, base] = castRoutes(deps);
  const [getSettings, putSettings, note] = sheetRoutes(deps);
  return {
    list: async (chat = CHAT): Promise<CastList> => await callRoute(list, { params: { chat }, query: {}, user: USER }),
    one: async (character: string, chat = CHAT): Promise<CastCharacter> => await callRoute(one, { params: { chat, character }, query: {}, user: USER }),
    casting: async (character: string, body: unknown): Promise<CastEdited> => await callRoute(casting, { params: { chat: CHAT, character }, body, user: USER }),
    base: async (character: string, body: unknown): Promise<CastEdited> => await callRoute(base, { params: { chat: CHAT, character }, body, user: USER }),
    settings: async (character: string, chat = CHAT): Promise<SheetSettingsShown> => await callRoute(getSettings, { params: { chat, character }, query: {}, user: USER }),
    set: async (character: string, body: unknown, chat = CHAT): Promise<SheetSettingsEdited> => await callRoute(putSettings, { params: { chat, character }, body, user: USER }),
    note: async (character: string, body: unknown): Promise<CastNoteWritten> => await callRoute(note, { params: { chat: CHAT, character }, body, user: USER }),
  };
}

/** A branch of the chat made at its newest reply, as the chat application branches it. */
async function branch(t: Table, id: string): Promise<void> {
  const map = Object.fromEntries(t.shown.map((m, i) => [m.id, `${id}-${i}`]));
  const at = t.shown.at(-1)?.id ?? "";
  await t.writes.run(() => t.s.branchChat({ id, from: CHAT, map, at }));
  await t.writes.run(() => t.s.sync(id, t.shown.map((m, i) => ({ ...m, id: `${id}-${i}` }))));
}

describe("a character's sheet", () => {
  test("its settings stand outside turns: a swipe changes none, null takes one back, and a branch keeps what was set before it", async () => {
    const t = await openTable();
    const at = { now: 1 };
    const page = pageOn(t, at);
    const wren = (await t.writes.run((db) => addCharacter(db, USER, CHAT, "Wren", 1))).id;
    await t.play([{ character: wren, part: "casting", item: castingItemId(wren), value: { as: "principal" } }]);
    expect(await page.settings("Wren")).toEqual({ line: false, offscreen: null });

    expect(await page.set("Wren", { line: true, offscreen: "told" })).toEqual({ changed: true, line: true, offscreen: "told", notes: [] });
    expect(await page.set("Wren", { line: true })).toMatchObject({ changed: false });
    // The Author is told by an edit entry of the record.
    expect((await t.record()).of(wren, "edit").map((e) => e.fields)).toEqual([{ what: "settings", line: true, offscreen: "told" }]);

    const again = await t.swipe();
    await t.tie(again, "another reply");
    expect(await page.settings(wren)).toEqual({ line: true, offscreen: "told" });

    await branch(t, "chat-b");
    at.now = 1_000;
    await page.set("Wren", { offscreen: null });
    expect(await page.settings("Wren")).toEqual({ line: true, offscreen: null });
    // The branch was made before the setting was taken back, and keeps it; its own setting is its own.
    expect(await page.settings("Wren", "chat-b")).toEqual({ line: true, offscreen: "told" });
    await t.writes.run((db) => setSheetSetting(db, USER, "chat-b", wren, "line", false, 1_001));
    expect(await sheetSettings(t.db, USER, await chatLine(t.s, "chat-b"), wren)).toEqual({ line: false, offscreen: "told" });
    expect(await sheetSettings(t.db, USER, [CHAT], wren)).toEqual({ line: true, offscreen: null });
  });

  test("a note the keeper writes in a turn leaves with that turn's swipe; the appearance and lines he gives stand; his own note stands", async () => {
    const t = await openTable();
    const page = pageOn(t, { now: 1 });
    const bram = (await t.writes.run((db) => addCharacter(db, USER, CHAT, "Bram", 1))).id;
    await t.play([{ character: bram, part: "casting", item: castingItemId(bram), value: { as: "supporting" } }]);
    await page.base("Bram", { appearance: "Broad, flour on his sleeves.", lines: "\"Coin first, then the key.\"" });
    const own = await page.note("Bram", { text: "Keep him away from the cellar scenes.", about: "the cellar" });
    expect(own).toMatchObject({ changed: true, entry: { part: "note", fields: { text: "Keep him away from the cellar scenes.", about: "the cellar" }, by: "player", turn: null } });
    await expect(page.note("Bram", {})).rejects.toMatchObject({ status: 400, message: LINES.line("page_note_needs_text", { who: "Bram" }) });

    const turn = await t.begin();
    await t.write(turn, [{ character: bram, part: "note", item: null, value: { text: "Lied about the key." } }], "keeper");
    await t.tie(turn);
    expect((await page.one("Bram")).notes.items.map((n) => n.fields.text)).toEqual(["Keep him away from the cellar scenes.", "Lied about the key."]);

    const again = await t.swipe();
    await t.tie(again, "another reply");
    const got = await page.one("Bram");
    expect(got.notes.items.map((n) => n.fields.text)).toEqual(["Keep him away from the cellar scenes."]);
    expect(got.now.parts.map((p) => [p.part, p.text])).toEqual([
      ["appearance", "Broad, flour on his sleeves."],
      ["lines", "\"Coin first, then the key.\""],
    ]);

    // Struck from the page, and its strike taken back.
    const id = own.id ?? "";
    expect(await page.note("Bram", { id, drop: true, why: "Done with." })).toMatchObject({ changed: true, entry: { struck: true } });
    expect(await page.note("Bram", { id, drop: true })).toMatchObject({ changed: false });
    expect(await page.note("Bram", { id, drop: false })).toMatchObject({ changed: true, entry: { struck: false } });
  });

  test("the casting takes a group and a parked mark, from the page alone or with the casting; null takes the group away", async () => {
    const t = await openTable();
    const page = pageOn(t, { now: 1 });
    const hale = (await t.writes.run((db) => addCharacter(db, USER, CHAT, "Hale", 1))).id;
    await t.play([{ character: hale, part: "casting", item: castingItemId(hale), value: { as: "supporting", line: "The ferryman's son." } }]);
    expect(await page.casting("Hale", { as: "supporting", pin: false, group: "The Harlow Household" })).toMatchObject({ changed: true, character: { casting: { as: "supporting", group: "The Harlow Household" } } });
    expect(groupKey("The Harlow Household")).toBe("the-harlow-household");
    const character = (await charactersOf(t.db, USER, [CHAT]))[0];
    if (character === undefined) throw new Error("no character");
    expect(castingInForce(await t.record(), character)).toEqual({ as: "supporting", pinned: false, line: "The ferryman's son.", group: "The Harlow Household", parked: false });

    // Pinned, it keeps the group; parked alone, with no casting sent.
    await page.casting("Hale", { as: "principal", pin: true });
    expect(await page.casting("Hale", { as: null, pin: false, parked: true })).toMatchObject({ changed: true });
    const pinnedAway = (await charactersOf(t.db, USER, [CHAT]))[0];
    if (pinnedAway === undefined) throw new Error("no character");
    expect(castingInForce(await t.record(), pinnedAway)).toEqual({ as: "principal", pinned: false, line: "The ferryman's son.", group: "The Harlow Household", parked: true });
    await page.casting("Hale", { as: "principal", pin: false, group: null, parked: false });
    expect((await page.list()).characters[0]?.casting).toEqual({ as: "principal", pinned: false, line: "The ferryman's son." });
  });

  test("a record of the build before reads as it read: the same casting, base and lists, no group or parked mark, no settings and no notes", async () => {
    const t = await openTable();
    const page = pageOn(t, { now: 1 });
    const odile = (await t.writes.run((db) => addCharacter(db, USER, CHAT, "Odile", 1))).id;
    const turn = await t.begin();
    await t.write(turn, [
      { character: odile, part: "casting", item: castingItemId(odile), value: { as: "principal", line: "A fence with a soft voice.", why: "She drives the theft." } },
      { character: odile, part: "knowledge", item: null, value: { text: "The satchel holds a ledger.", how: "She weighed it." } },
    ]);
    await t.writes.run((db) => writeBase(db, { user: USER, chat: CHAT, turn: turn.id, by: "author", agent: "author-1", now: 3 }, odile, { seed: "A fence.", inner_voice: "Counts exits." }, {}));
    await t.tie(turn);

    const list = await page.list();
    expect(list.characters[0]?.casting).toEqual({ as: "principal", pinned: false, line: "A fence with a soft voice." });
    const got = await page.one("Odile");
    expect(got.now).toEqual({
      parts: [
        { part: "seed", version: 1, text: "A fence." },
        { part: "inner_voice", version: 1, text: "Counts exits." },
      ],
      growth: [],
    });
    expect(got.knowledge.items.map((k) => k.fields)).toEqual([{ text: "The satchel holds a ledger.", how: "She weighed it." }]);
    expect(got.notes).toEqual({ items: [], total: 0, before: 0, after: 0 });
    expect(got.character.counts.knowledge).toEqual({ held: 1, struck: 0 });
    expect(await page.settings("Odile")).toEqual({ line: false, offscreen: null });
  });

  test("the keeper's notes are read back through cast_query by the Author, and an agent that plays a character is given none of anyone's", async () => {
    const b = await openBench();
    const turn = await b.t.begin();
    await b.call("cast_update", { operations: [{ op: "cast", who: "Bram", as: "supporting" }, { op: "cast", who: "Wren", as: "principal" }] }, turn.id);
    const keeper = { id: "keeper-1", definition: "keeper" };
    const wrote = await b.call("cast_update", { operations: [{ op: "note", who: "Bram", text: "Lies badly about the cellar.", about: "the cellar" }] }, turn.id, keeper);
    expect(texts(wrote).join(" ")).not.toContain(LINES.line("nothing_recorded") ?? "");
    await b.t.tie(turn);

    const notes = (dataOf(await b.call("cast_query", { who: "Bram", part: "notes" }, null)).notes ?? []) as { text?: string; about?: string }[];
    expect(notes.map((n) => [n.text, n.about])).toEqual([["Lies badly about the cellar.", "the cellar"]]);

    const wren = { id: "wren-1", definition: "character", plays: "Wren" };
    const asked = await b.call("cast_query", { who: "Bram", part: "notes" }, null, wren);
    expect(texts(asked)).toEqual([LINES.line("notes_kept", { tool: "cast_query" }) ?? ""]);
    const whole = await b.call("cast_query", { who: "Bram" }, null, wren);
    expect(dataOf(whole).notes).toBeUndefined();
    expect(JSON.stringify(whole.content)).not.toContain("Lies badly");
  });

  test("cast takes a group or a parked mark alone for someone cast, leaving the casting as it is, and refuses it for someone not cast", async () => {
    const b = await openBench();
    const turn = await b.t.begin();
    await b.call("cast_update", { operations: [{ op: "cast", who: "Hale", as: "supporting", line: "The ferryman's son." }] }, turn.id);
    const alone = await b.call("cast_update", { operations: [{ op: "cast", who: "Hale", group: "The Harlow Household" }] }, turn.id);
    expect(texts(alone).join(" ")).not.toContain(LINES.line("nothing_recorded") ?? "");
    const hale = (await charactersOf(b.t.db, USER, [CHAT])).find((c) => c.name === "Hale");
    if (hale === undefined) throw new Error("no Hale");
    expect(castingInForce(await b.t.record(turn), hale)).toEqual({ as: "supporting", pinned: false, line: "The ferryman's son.", group: "The Harlow Household", parked: false });

    const missing = await b.call("cast_update", { operations: [{ op: "cast", who: "Odile", parked: true }] }, turn.id);
    expect(texts(missing)[0]).toBe(LINES.line("no_character", { who: "Odile" }) ?? "");
    expect((await charactersOf(b.t.db, USER, [CHAT])).map((c) => c.name)).toEqual(["Hale"]);
    const odile = await b.t.writes.run((db) => addCharacter(db, USER, CHAT, "Odile", 2));
    const uncast = await b.call("cast_update", { operations: [{ op: "cast", who: "Odile", parked: true }] }, turn.id);
    expect(texts(uncast)).toEqual([LINES.line("cast_needs_as", { n: 1, op: "cast", who: "Odile" }) ?? "", expect.stringContaining("cast reads"), LINES.line("nothing_recorded") ?? ""]);
    expect(castingInForce(await b.t.record(turn), odile)).toBeNull();
  });

  test("a group's key keeps every letter of any script: names that differ only outside a to z are two groups", () => {
    expect(groupKey("Café Crew")).toBe("café-crew");
    expect(groupKey("Café Crew")).not.toBe(groupKey("Cafè Crew"));
    expect(groupKey("Дом Орловых")).toBe("дом-орловых");
    expect(groupKey("The Harlow Household")).toBe("the-harlow-household");
  });
});
