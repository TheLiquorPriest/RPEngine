// The lore index in the turn (plan §9.1 to §9.3): an indexing run the Author delegates to is given the
// next batch of the chat's lore by the name its start attaches (`index:batch`, for the indexer's purpose
// `batch`, since its `given:` hands a job its plan), keeps its lines with
// `lore_index_write`, and is answered with the batch after; the Author marks an entry the story has moved
// past with `story_record`'s overlay; and the next turn's briefing holds the lore map in full, each entry
// worded by the lore's lines. Played through the stand-in Lumiverse on the scripted model, on a chat that
// plays an invented world whose player's character is Wren. Every name and text is invented.

import { afterEach, expect, spyOn, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { AgentRef } from "rp-harness/contract";
import type { RecordedRequest } from "rp-harness/testing/rig";
import { createDbReader } from "../../src/adapter/lumiverse/db";
import { createHttpReads } from "../../src/adapter/lumiverse/http-reads";
import { preferDatabase } from "../../src/adapter/lumiverse/reads";
import { isRecord } from "../../src/shared/json";
import { LEDGER_NAMESPACE } from "../../src/shared/ledger";
import { putBindings } from "../../src/lore/bindings";
import { EntryNumbers } from "../../src/lore/ids";
import { addCharacter } from "../../src/cast";
import { CHATS_FOLDER } from "../../src/tree";
import { world } from "../iface/rig";
import { coastWorld } from "../lore/fixtures";
import { CHAT, CONNECTION, openTurnBed, playsWorld, PRESET, replying, settledTurn, type TurnBed, USER } from "./bed";

let bed: TurnBed | null = null;
afterEach(async () => {
  await bed?.close();
  bed = null;
});

const BOOK = { id: "wb-keep", name: "Keeper's Book" };
const OIL = { id: "wbe-oil", title: "The oil store", keys: ["oil"], content: "Whale oil is kept in the cellar under the lamp room, six barrels." };
const OATH = { id: "wbe-oath", title: "The courier's oath", keys: ["oath"], content: "Every courier of the vale swears to carry a sealed letter unopened." };
const BELL = { id: "wbe-bell", title: "The market bell", keys: ["bell"], content: "The market bell rings at dawn and at curfew, never between." };

/** Every text a request holds, its messages' in order. */
function textsOf(r: RecordedRequest | undefined): string {
  return (r?.messages ?? []).flatMap((m) => (typeof m.content === "string" ? [m.content] : m.content.flatMap((c) => (c.type === "text" ? [c.text] : [])))).join("\n");
}

/** The id and the revision the batch shows an entry by: `### [e-1] The oil store (from Keeper's Book; revision 1; …)`. */
function shownOf(batch: string, title: string): { id: string; revision: string } {
  const shown = new RegExp(`### \\[(e-\\d+)\\] ${title} \\(from [^;]+; revision (\\d+)`).exec(batch);
  if (shown?.[1] === undefined || shown[2] === undefined) throw new Error(`the batch does not show ${title}`);
  return { id: shown[1], revision: shown[2] };
}

/** The player says something and asks for a reply; gives the turn's id once it is settled. */
async function play(b: TurnBed, said: string): Promise<string> {
  b.host.send(CHAT, said);
  const out = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
  expect(out.error).toBeNull();
  return (await settledTurn(b, out.generationId!)).id;
}

test("an indexing run is given the next batch by name and answered with the batch after; the next briefing holds the lore map in full", async () => {
  const ids: Record<string, string> = {};
  const b = (bed = await openTurnBed({ legacyAuthor: true, 
    off: ["rules/unsourced"],
    answers: [
      { pieces: [{ text: "<intent>Have the keeper's book indexed first.</intent>" }, { call: "delegate", args: { agent: "indexer", brief: "Index the batch you are given.", for: "batch", attach: ["index:batch"] } }] },
      // The indexer keeps the lines of two of the three entries it was given, each for the revision its batch showed.
      (request) => {
        const given = textsOf(request);
        const [oil, oath, bell] = [OIL, OATH, BELL].map((e) => shownOf(given, e.title));
        ids.oil = oil?.id ?? "";
        ids.oath = oath?.id ?? "";
        ids.bell = bell?.id ?? "";
        const entries = [
          { id: ids.oil, revision: oil?.revision, kind: "place", line: "Where the lamp oil is kept.", defines: [{ what: "the oil store", aspect: "layout" }], related: [] },
          { id: ids.oath, revision: oath?.revision, kind: "rule", line: "What every courier swears.", defines: [{ what: "Wren", aspect: "background" }], related: [] },
        ];
        return { pieces: [{ call: "lore_index_write", args: { entries } }] };
      },
      { pieces: [{ text: "Two entries indexed." }] },
      () => ({ pieces: [{ call: "story_record", args: { operations: [{ op: "overlay", entry: ids.oil ?? "", text: "The flood moved the barrels to the boathouse." }] } }] }),
      replying("Wren points down the stairs."),
      replying("Wren lifts the lamp toward the boathouse."),
    ],
  }));
  await playsWorld(b, world());
  b.db.run("INSERT INTO world_books (id, name, user_id) VALUES (?, ?, ?)", BOOK.id, BOOK.name, USER);
  for (const [i, e] of [OIL, OATH, BELL].entries()) {
    b.db.run("INSERT INTO world_book_entries (id, world_book_id, uid, key, content, comment) VALUES (?, ?, ?, ?, ?, ?)", e.id, BOOK.id, String(i + 1), JSON.stringify(e.keys), e.content, e.title);
  }
  b.db.run("UPDATE chats SET metadata = ? WHERE id = ?", JSON.stringify({ chat_world_book_ids: [BOOK.id] }), CHAT);

  await play(b, "I ask where the oil is kept.");
  const [author, indexer, answered] = b.model.requests;
  // Nothing was indexed yet: the Author's map shows the oil store by its size and its keys, and counts what no run has indexed.
  expect(textsOf(author)).toMatch(new RegExp(`- \\[${ids.oil}\\] The oil store, \\d+ tokens \\(by a key\\) \\(not indexed yet; keys: oil\\)`));
  expect(textsOf(author)).toContain("3 attached entries are not indexed yet.");
  // The indexer is given every entry with its revision, Lumiverse's own (a new entry's is 1), and its text; the tool answers with what it kept, then the one entry left, with its text.
  expect(textsOf(indexer)).toContain(`### [${ids.oil}] The oil store (from Keeper's Book; revision 1; keys: oil)\n${OIL.content}`);
  const answer = textsOf(answered === undefined ? undefined : { ...answered, messages: answered.messages.slice(-1) });
  expect(answer).toContain("Kept the lines of 2 entries. 1 entries are not indexed yet.");
  expect(answer).toContain(`### [${ids.bell}] The market bell (from Keeper's Book; revision 1; keys: bell)\n${BELL.content}`);
  expect(answer).not.toContain(OIL.content);
  expect(await b.turns.facts.read({ user: USER, chat: CHAT, session: "none" }, ["lore.unindexed"])).toEqual({ "lore.unindexed": { count: 1 } });
  const folders = b.turns.chats.folders(USER, CHAT)!;
  expect(await readFile(join(b.app.paths.files, CHATS_FOLDER, folders.character, folders.chat, "LORE-INDEX.md"), "utf8")).toContain(`- [${ids.oil}] The oil store (Keeper's Book; keyword; 65 characters): place. Where the lamp oil is kept.`);

  await play(b, "I go down to see the oil for myself.");
  const map = textsOf(b.model.requests.at(-1));
  // Each line says the size of what it names; the oil store stood in the turn before's prompt too, and the Author kept it whole then.
  expect(map).toMatch(new RegExp(`### In the prompt, each in full, as its text alone with no title or id\\n\\n- \\[${ids.oil}\\] The oil store \\(place\\), \\d+ tokens: Where the lamp oil is kept\\. Defines the oil store \\(layout\\)\\.[^\\n]*\\(by a key\\) \\(as last turn\\) \\(you kept it whole last turn\\)`));
  expect(map).toContain(`### Changed by the story\n\n- [${ids.oil}] The oil store: The flood moved the barrels to the boathouse.`);
  expect(map).toMatch(new RegExp(`### Not in the prompt, but bound to who and what is at hand\\n\\n- \\[${ids.oath}\\] The courier's oath \\(rule\\), \\d+ tokens: What every courier swears\\. Bound to Wren\\.`));
  expect(map).toContain("1 attached entries are not indexed yet.");
});

test("a character's agent started with the cast's id for its character reads the lore that character may know, and no one else's", async () => {
  const b = (bed = await openTurnBed({ legacyAuthor: true,  answers: [] }));
  // The coast's crown is a secret Orrin holds; the cast knows him by his full name, under an id of its own.
  await playsWorld(b, coastWorld());
  const [orrin, tobin] = await b.app.writes.run((db) => [addCharacter(db, USER, CHAT, "Orrin Pell", 1).id, addCharacter(db, USER, CHAT, "Tobin Reed", 2).id]);
  const scope = { user: USER, chat: CHAT, session: "none" };
  const reader = (plays: string): AgentRef => ({ id: "character-1", definition: "character", plays });
  // A world entry's id is given the first time RPE sees it: the lead reads every entry, so its search finds it.
  const worker = spyOn(b.app.workers, "run");
  const crown = [(await b.turns.env.lore!.search(scope, { text: "crown" }, { id: "lead-1", definition: "lead" })).find((h) => h.title === "The drowned crown")?.id ?? ""];
  // Through the lore RPH reads for an agent: its `lore:` attachment and its lore tools.
  expect((await b.turns.env.lore!.read(scope, crown, reader(orrin))).map((e) => e.id)).toEqual(crown);
  expect((await b.turns.env.lore!.search(scope, { text: "crown" }, reader(orrin))).map((e) => e.id)).toEqual(crown);
  expect(await b.turns.env.lore!.read(scope, crown, reader(tobin))).toEqual([]);
  expect(worker.mock.calls.filter(([name]) => name === "loreRead")).toHaveLength(2);
  worker.mockRestore();
});

test("mounted world and lore ports honor tool scope, activation and cancellation", async () => {
  const b = (bed = await openTurnBed({ answers: [], global: "tools: { perCall: 1, maxAnswerBytes: 1 }\n" }));
  await playsWorld(b, world());
  const { app, turns } = b;
  b.db.run("INSERT INTO world_books (id, name, user_id) VALUES (?, ?, ?)", BOOK.id, BOOK.name, USER);
  for (const [i, entry] of [OIL, BELL].entries()) {
    b.db.run("INSERT INTO world_book_entries (id, world_book_id, uid, key, content, comment) VALUES (?, ?, ?, ?, ?, ?)", entry.id, BOOK.id, String(i + 1), JSON.stringify(entry.keys), entry.content, entry.title);
  }
  b.db.run("UPDATE chats SET metadata = ? WHERE id = ?", JSON.stringify({ chat_world_book_ids: [BOOK.id] }), CHAT);
  const numbers = await new EntryNumbers(app.db, app.writes).of(USER, [OIL.id, BELL.id]);
  await app.writes.run((db) => {
    for (const n of numbers.values()) putBindings(db, USER, "e-" + n, "owner", [{ record: "place:common_room", linked: true, aspect: "layout" }], "v1", n);
  });
  const turn = await app.writes.run(() => turns.store.user(USER).beginTurn({ chat: CHAT, kind: "new" }));
  const scope = { user: USER, chat: CHAT, session: "s-wq", turn: turn.id };
  const tool = (await turns.env.tools.all(scope)).find((t) => t.name === "world_query")!;
  const ctx = { scope, agent: { id: "reader", definition: "gm" }, run: "r", callId: "q", signal: new AbortController().signal, onUpdate() {} };
  const worker = spyOn(app.workers, "run");
  try {
    const query = await tool.run({ spot: "common_room" }, ctx);
    expect(query.error).toBeUndefined();
    expect(worker.mock.calls.some(([name]) => name === "worldQuery")).toBe(true);
    worker.mockClear();
    const bound = await tool.run({ at: "place:common_room" }, ctx);
    expect(bound.error).toBeUndefined();
    expect(worker.mock.calls.map(([name]) => name).filter((name) => name === "loreRead" || name === "worldQuery")).toEqual(["worldQuery", "loreRead", "worldQuery"]);
    const text = JSON.stringify(bound.content);
    expect(text).toContain(OIL.title);
    expect(text).toContain(BELL.title);
    expect(text).not.toContain(OIL.content);
    expect((await tool.run({ spot: ["common_room", "thornbury"] }, ctx)).details).toMatchObject({ refused: { reason: "oversized", retryable: false } });
    expect((await tool.run({ spot: "common_room" }, { ...ctx, scope: { ...scope, chat: "elsewhere" } })).details).toMatchObject({ refused: { reason: "stale" } });
    const port = turns.env.lore!.read;
    const ids = ["e-100", "e-101"];
    expect(await port(scope, ids, ctx.agent, ctx.signal, "tool").catch((e: unknown) => e)).toMatchObject({ reason: "oversized" });
    expect(await port(scope, ids, ctx.agent, ctx.signal, "activation")).toEqual([]);
    expect(await port(scope, ids, ctx.agent).catch((e: unknown) => e)).toMatchObject({ reason: "oversized" });
    const stop = AbortSignal.abort();
    expect(await port(scope, ids, ctx.agent, stop).catch((e: unknown) => e)).toBe(stop.reason);
    const search = turns.env.lore!.search;
    expect(await search(scope, { text: "gate" }, ctx.agent, stop).catch((e: unknown) => e)).toBe(stop.reason);
    const token = (await app.auth.mintPageToken(USER, "extension")).token;
    for (const [key, value] of [["tools.perCall", 2], ["tools.maxAnswerBytes", 2]]) {
      const response = await fetch(b.listening.loopback + "/api/v1/settings", {
        method: "PUT", headers: { authorization: "Bearer " + token, "content-type": "application/json" },
        body: JSON.stringify({ level: "chat", chat: CHAT, key, value }),
      });
      expect(response.status).toBe(200);
    }
    expect((await tool.run({ spot: ["common_room", "thornbury"] }, ctx)).error).toBeUndefined();
    expect(await port(scope, ids, ctx.agent, ctx.signal, "tool")).toEqual([]);
  } finally {
    worker.mockRestore();
  }

  expect(b.model.requests).toHaveLength(0);
});

test("mounted activation selects 109 distinct rows, preserves secrets and refuses an incomplete dense search", async () => {
  const b = (bed = await openTurnBed({ answers: [] }));
  await playsWorld(b, coastWorld());
  const { app, db, turns } = b;
  const turn = await app.writes.run(() => turns.store.user(USER).beginTurn({ chat: CHAT, kind: "new" }));
  const scope = { user: USER, chat: CHAT, session: "s-books", turn: turn.id };
  const port = turns.env.lore!;
  const lead = { id: "lead", definition: "lead" };
  const tobin = { id: "reader", definition: "character", plays: "tobin" };
  const orrin = { ...tobin, plays: "orrin" };
  const signal = new AbortController().signal;
  db.run("INSERT INTO world_books (id, name, user_id) VALUES (?, ?, ?), ('detached', 'Other', ?)", BOOK.id, BOOK.name, USER, USER);
  db.run("INSERT INTO personas (id, name, user_id, attached_world_book_id) VALUES ('reader-persona', 'Reader', ?, ?)", USER, BOOK.id);
  await app.writes.run((d) => d.run(
    "INSERT INTO turn_prompt (user, turn, chat, layout, lore, cut, received, persona) VALUES (?, ?, ?, '[]', '[]', '{}', 1, 'reader-persona')",
    [USER, turn.id, CHAT]));
  db.run(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i < 3000)
    INSERT INTO world_book_entries(id, world_book_id, uid, key, content, comment, revision)
    SELECT 'row-' || i, ?, i, '["harp"]', 'harp ' || i, 'Page ' || i, i FROM n`, BOOK.id);
  const insert = (id: string, text: string, extensions = {}, book = BOOK.id) =>
    db.run("INSERT INTO world_book_entries (id, world_book_id, uid, key, content, comment, extensions) VALUES (?, ?, ?, ?, ?, ?, ?)",
      id, book, id, JSON.stringify([id]), text, id, JSON.stringify(extensions));
  insert("sunstone", "{{// Secret (known to Orrin): A sunstone lies in the bay.}}");
  insert("latecopy", "A compass points south.", { [LEDGER_NAMESPACE]: { secretCopyOf: { entry: "detached/original" } } });
  insert("original", "A compass points south.", { [LEDGER_NAMESPACE]: { lore: { secret: true, holders: ["orrin"] } } }, "detached");
  const raw = Array.from({ length: 109 }, (_, i) => "row-" + (3000 - i));
  const numbers = await new EntryNumbers(app.db, app.writes).of(USER, [...raw, "sunstone", "latecopy", "original", "missing"]);
  const id = (key: string) => "e-" + numbers.get(key);
  const ids = raw.map(id);
  const worker = spyOn(app.workers, "run");
  const source = b.composition.door.lumiverse()!.reads;
  const entries = spyOn(source, "entries");
  try {
    const result = await port.read(scope, ids, lead, signal, "activation");
    expect(result.map((entry) => entry.id)).toEqual(ids);
    expect(result[0]).toMatchObject({ revision: "3000", source: BOOK.name, text: "harp 3000" });
    expect(worker.mock.calls.filter(([name]) => name === "loreRead")).toHaveLength(1);
    expect(await port.read(scope, ids, lead, signal, "tool").catch((error: unknown) => error)).toMatchObject({ reason: "oversized" });
    expect(await port.read(scope, [id("missing"), id("original")], lead)).toEqual([]);
    expect(await port.read(scope, [id("sunstone"), id("latecopy")], tobin)).toEqual([]);
    expect((await port.read(scope, [id("sunstone")], orrin))[0]?.text).toContain("sunstone");
    expect(await port.search(scope, { text: "sunstone" }, tobin)).toEqual([]);
    expect(await port.search(scope, { text: "latecopy" }, tobin)).toEqual([]);
    expect((await port.search(scope, { text: "sunstone", sources: [BOOK.name] }, orrin))[0]?.id).toBe(id("sunstone"));
    expect(await port.search(scope, { text: "harp", sources: ["Other"] }, lead)).toEqual([]);
    expect(await port.search(scope, { text: "harp", limit: 5 }, lead)).toHaveLength(5);
    expect(worker.mock.calls.some(([name]) => name === "loreSearch")).toBe(true);
    db.run("UPDATE world_book_entries SET content = zeroblob(?) WHERE id = 'row-1'", app.config.workers.readBytes + 1);
    expect((await port.read(scope, ids, lead, signal, "activation")).map((entry) => entry.id)).toEqual(ids);
    expect(await port.read(scope, [ids[0]!], tobin).catch((error: unknown) => error)).toMatchObject({ reason: "oversized" });
    expect(await port.search(scope, { text: "harp" }, lead).catch((error: unknown) => error)).toMatchObject({ reason: "oversized" });
    expect(entries).not.toHaveBeenCalled();
  } finally {
    entries.mockRestore();
    worker.mockRestore();
  }
  expect(b.model.requests).toHaveLength(0);
});

test("in-flight lore is discarded after Stop, a book edit or either side of a redirect changing", async () => {
  const b = (bed = await openTurnBed({ answers: [] }));
  await playsWorld(b, world());
  const { app, db, turns } = b;
  const turn = await app.writes.run(() => turns.store.user(USER).beginTurn({ chat: CHAT, kind: "new" }));
  const scope = { user: USER, chat: CHAT, session: "s-redirect", turn: "redirect" };
  await app.writes.run((d) => d.run(`INSERT INTO turn(user, id, chat, node, depth, kind, status, joined, created)
    VALUES (?, ?, ?, 'old', 1, 'continue', 'joined', ?, 1)`, [USER, scope.turn, CHAT, turn.id]));
  db.run("INSERT INTO world_books (id, name, user_id) VALUES (?, ?, ?)", BOOK.id, BOOK.name, USER);
  db.run("UPDATE chats SET metadata = ? WHERE id = ?", JSON.stringify({ chat_world_book_ids: [BOOK.id] }), CHAT);
  db.run("INSERT INTO world_book_entries (id, world_book_id, uid, key, content, comment) VALUES (?, ?, '1', ?, ?, ?)",
    OIL.id, BOOK.id, JSON.stringify(OIL.keys), OIL.content, OIL.title);
  const ids = ["e-" + (await new EntryNumbers(app.db, app.writes).of(USER, [OIL.id])).get(OIL.id)];
  const lead = { id: "lead", definition: "lead" };
  const port = turns.env.lore!;
  const read = (signal?: AbortSignal) => port.read(scope, ids, lead, signal).catch((e: unknown) => e);
  expect(await read()).toMatchObject([{ revision: "1" }]);
  const source = b.composition.door.lumiverse()!.reads;
  const file = source.bookFile!.bind(source);
  const snapshot = spyOn(source, "bookFile");
  const worker = spyOn(app.workers, "run");
  const during = (change: () => void) => snapshot.mockImplementationOnce((user) => {
    const result = file(user);
    setImmediate(change);
    return result;
  });
  try {
    const stop = new AbortController();
    during(() => stop.abort());
    expect(await read(stop.signal)).toBe(stop.signal.reason);
    expect(worker.mock.calls.some(([name]) => name === "loreRead")).toBe(true);
    const cancel = new AbortController();
    during(() => cancel.abort());
    expect(await port.search(scope, { text: "oil" }, lead, cancel.signal).catch((e: unknown) => e)).toBe(cancel.signal.reason);
    expect(worker.mock.calls.some(([name]) => name === "loreSearch")).toBe(true);
    during(() => db.run("UPDATE world_book_entries SET revision = 2 WHERE id = ?", OIL.id));
    expect(await read()).toMatchObject({ reason: "stale" });
    expect(await read()).toMatchObject([{ revision: "2" }]);
    during(() => { void app.writes.run((d) => d.run(
      "INSERT INTO turn_prompt (user, turn, chat, layout, lore, cut, received, speaker) VALUES (?, ?, ?, '[]', '[]', '{}', 1, 'changed')",
      [USER, turn.id, CHAT])); });
    expect(await read()).toMatchObject({ reason: "stale" });
    for (const id of [scope.turn, turn.id]) {
      during(() => { void app.writes.run((d) => d.run("UPDATE turn SET generation = 'changed' WHERE user = ? AND id = ?", [USER, id])); });
      expect(await read()).toMatchObject({ reason: "stale" });
    }
    during(() => { void app.writes.run((d) => d.run("UPDATE turn SET joined = NULL WHERE user = ? AND id = ?", [USER, scope.turn])); });
    expect(await port.search(scope, { text: "oil" }, lead).catch((e: unknown) => e)).toMatchObject({ reason: "stale" });
  } finally {
    worker.mockRestore();
    snapshot.mockRestore();
  }
  expect(b.model.requests).toHaveLength(0);
});

test("the mounted HTTP reader agrees with local lore across pages, secret copies and a missing file", async () => {
  const b = (bed = await openTurnBed({ answers: [] }));
  await playsWorld(b, coastWorld());
  const { app, turns, db } = b;
  const door = b.composition.door.lumiverse()!;
  const local = door.reads;
  const http = createHttpReads(door.session);
  const options = { path: db.path + ".absent", user: USER, sleep: async () => undefined, log: () => undefined };
  const file = createDbReader(options);
  const turn = await app.writes.run(() => turns.store.user(USER).beginTurn({ chat: CHAT, kind: "new" }));
  const scope = { user: USER, chat: CHAT, session: "s-http", turn: turn.id };
  const port = turns.env.lore!;
  const lead = { id: "lead", definition: "lead" };
  const tobin = { id: "reader", definition: "character", plays: "tobin" };
  const orrin = { ...tobin, plays: "orrin" };
  db.run("INSERT INTO world_books (id, name, user_id) VALUES (?, ?, ?), ('detached', 'Other', ?)", BOOK.id, BOOK.name, USER, USER);
  db.run("INSERT INTO personas (id, name, user_id, attached_world_book_id) VALUES ('sea', 'Sea', ?, ?)", USER, BOOK.id);
  await app.writes.run((d) => d.run(
    "INSERT INTO turn_prompt (user, turn, chat, layout, lore, cut, received, persona) VALUES (?, ?, ?, '[]', '[]', '{}', 1, 'sea')",
    [USER, turn.id, CHAT]));
  db.run(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i < 109)
    INSERT INTO world_book_entries(id, world_book_id, uid, order_value, key, content, comment, revision)
    SELECT 'page-' || i, ?, i, 120-i, '["harp"]', 'harp ' || i, 'Page ' || i, i FROM n`, BOOK.id);
  const add = (id: string, text: string, extensions = {}, book = BOOK.id) =>
    db.run("INSERT INTO world_book_entries (id, world_book_id, uid, key, content, comment, extensions) VALUES (?, ?, ?, ?, ?, ?, ?)",
      id, book, id, JSON.stringify([id]), text, id, JSON.stringify(extensions));
  add("sunstone", "{{// Secret (known to Orrin): A sunstone lies in the bay.}}");
  add("copy", "A compass points south.", { [LEDGER_NAMESPACE]: { secretCopyOf: { entry: "detached/original" } } });
  add("original", "A compass points south.", { [LEDGER_NAMESPACE]: { lore: { secret: true, holders: ["orrin"] } } }, "detached");
  const raw = Array.from({ length: 109 }, (_, i) => "page-" + (i + 1));
  const numbers = await new EntryNumbers(app.db, app.writes).of(USER, [...raw, "sunstone", "copy", "original"]);
  const id = (key: string) => "e-" + numbers.get(key);
  const ids = raw.map(id);
  const activate = () => port.read(scope, ids, lead, undefined, "activation");
  const search = () => port.search(scope, { text: "harp", limit: 6 }, lead);
  const expected = await activate();
  const hits = await search();
  const worker = spyOn(app.workers, "run");
  const all = spyOn(http, "books");
  try {
    door.reads = http;
    expect(await activate()).toEqual(expected);
    expect(expected).toHaveLength(109);
    expect(await search()).toEqual(hits);
    expect(await port.read(scope, ids, lead, undefined, "tool").catch((e: unknown) => e)).toMatchObject({ reason: "oversized" });
    expect(await port.read(scope, [id("copy"), id("sunstone"), id("original")], tobin)).toEqual([]);
    expect(await port.search(scope, { text: "harp", sources: ["Other"] }, lead)).toEqual([]);
    expect(await port.search(scope, { text: "copy" }, tobin)).toEqual([]);
    expect(await port.read({ ...scope, user: "someone-else" }, ids.slice(0, 1), lead).catch((error: unknown) => error)).toMatchObject({ reason: "stale" });
    expect(await port.search(scope, { text: "sunstone" }, tobin)).toEqual([]);
    expect((await port.search(scope, { text: "sunstone" }, orrin))[0]?.id).toBe(id("sunstone"));
    expect(await port.read(scope, [id("original"), "e-99999"], lead)).toEqual([]);
    expect(worker.mock.calls.some(([name]) => name === "bookPage")).toBe(true);
    expect(worker.mock.calls.some(([name]) => name === "loreSearch")).toBe(true);
    expect(all).not.toHaveBeenCalled();
    const preferred = preferDatabase(file, http);
    door.reads = preferred;
    expect(await search()).toEqual(hits);
    expect(door.reads.kind).toBe("http");
    expect((await port.read(scope, [ids[0]!], lead))[0]).toEqual(expected[0]);
    options.path = db.path;
    expect(await search()).toEqual(hits);
    expect(door.reads.kind).toBe("database");
    const open = preferred.bookFile!.bind(preferred);
    const snapshot = spyOn(preferred, "bookFile");
    try {
      snapshot.mockImplementationOnce((user) => {
        const captured = open(user);
        options.path = db.path + ".absent";
        return captured;
      });
      expect(await search().catch((error: unknown) => error)).toMatchObject({ reason: "stale" });
      expect(door.reads.kind).toBe("http");
      expect(await search()).toEqual(hits);
    } finally {
      snapshot.mockRestore();
    }
  } finally {
    door.reads = local;
    all.mockRestore();
    worker.mockRestore();
    file.close();
  }
  expect(b.model.requests).toHaveLength(0);
});

test("joined HTTP lore rejects changing or incomplete pages, redirects, oversize and cancellation", async () => {
  const b = (bed = await openTurnBed({ answers: [] }));
  await playsWorld(b, coastWorld());
  const { app, turns, db } = b;
  const turn = await app.writes.run(() => turns.store.user(USER).beginTurn({ chat: CHAT, kind: "new" }));
  const scope = { user: USER, chat: CHAT, session: "s-http-joined", turn: "old" };
  await app.writes.run((d) => d.run(`INSERT INTO turn(user, id, chat, node, depth, kind, status, joined, created)
    VALUES (?, ?, ?, 'old', 1, 'continue', 'joined', ?, 1)`, [USER, scope.turn, CHAT, turn.id]));
  const door = b.composition.door.lumiverse()!;
  const local = door.reads;
  db.run("INSERT INTO world_books (id, name, user_id) VALUES (?, ?, ?)", BOOK.id, BOOK.name, USER);
  db.run("UPDATE chats SET metadata = ? WHERE id = ?", JSON.stringify({ chat_world_book_ids: [BOOK.id] }), CHAT);
  db.run(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i < 101)
    INSERT INTO world_book_entries(id, world_book_id, uid, order_value, content)
    SELECT 'line-' || i, ?, i, i, 'ridge ' || i FROM n`, BOOK.id);
  const numbers = new EntryNumbers(app.db, app.writes);
  const ids = ["e-" + (await numbers.of(USER, ["line-101"])).get("line-101")];
  const worldId = "w-" + (await numbers.ofWorld(USER, coastWorld().id, ["drowned_crown"])).get("drowned_crown");
  const lead = { id: "lead", definition: "lead" };
  const read = (signal?: AbortSignal) => turns.env.lore!.read(scope, ids, lead, signal).catch((e: unknown) => e);
  const expected = await read();
  const open = door.session.bookReader.bind(door.session);
  const intercept = spyOn(door.session, "bookReader");
  const owner = app.config.lumiverse.user;
  let calls = 0;
  let second = 0;
  let change: (response: Response, signal: AbortSignal) => Promise<Response> = async (response) => response;
  intercept.mockImplementation((user) => {
    const source = open(user)!;
    return { current: source.current, async get(path, signal) {
      calls++;
      const response = await source.get(path, signal);
      if (!response || !path.endsWith("/entries?limit=100&offset=100")) return response;
      second++;
      return change(response, signal);
    } };
  });
  try {
    door.reads = createHttpReads(door.session);
    expect((await turns.env.lore!.read(scope, [worldId], lead))[0]?.id).toBe(worldId);
    expect(calls).toBe(0);
    expect(await read()).toEqual(expected);
    expect(second).toBe(2);
    for (const fault of ["duplicate", "offset", "order", "short", "count", "owner", "book", "revision", "digest", "attachment"]) {
      second = 0;
      change = async (response) => {
        const page: unknown = await response.json();
        if (!isRecord(page) || !Array.isArray(page.data) || !isRecord(page.data[0])) throw new Error("fixture");
        const entry = page.data[0];
        if (fault === "duplicate") entry.id = "line-1";
        if (fault === "offset") page.offset = 0;
        if (fault === "order") entry.order_value = 1;
        if (fault === "short") page.data = [];
        if (fault === "count") page.total = 102;
        if (fault === "owner") entry.user_id = "elsewhere";
        if (fault === "book") entry.world_book_id = "elsewhere";
        if (fault === "revision" && second === 2) entry.revision = 2;
        if (fault === "digest" && second === 2) entry.content = "ridge 102";
        if (fault === "attachment" && second === 1) db.run("UPDATE chats SET metadata='{}' WHERE id=?", CHAT);
        return Response.json(page, { headers: response.headers });
      };
      expect(await read()).toMatchObject({ reason: "stale" });
      expect(second).toBeLessThanOrEqual(2);
    }
    db.run("UPDATE chats SET metadata = ? WHERE id = ?", JSON.stringify({ chat_world_book_ids: [BOOK.id] }), CHAT);
    for (const status of [302, 403, 429, 500]) {
      change = async () => new Response(null, { status });
      expect(await read()).toMatchObject({ reason: "unavailable" });
    }
    change = async () => new Response(new Uint8Array([0xff]));
    expect(await read()).toMatchObject({ reason: "unavailable" });
    change = async () => new Response(null, { headers: { "content-length": String(9 * 1024 * 1024) } });
    expect(await read()).toMatchObject({ reason: "oversized" });
    let cancelled = false;
    change = async () => new Response(new ReadableStream({
      pull(controller) { controller.enqueue(new Uint8Array(1024 * 1024)); },
      cancel() { cancelled = true; },
    }));
    expect(await read()).toMatchObject({ reason: "oversized" });
    expect(cancelled).toBe(true);
    const stop = new AbortController();
    const waiting = Promise.withResolvers<void>();
    let streamStopped = false;
    change = async (_response, signal) => new Response(new ReadableStream({
      pull() { expect(signal.aborted).toBe(false); waiting.resolve(); },
      cancel() { streamStopped = true; },
    }));
    const pending = read(stop.signal);
    await waiting.promise;
    stop.abort();
    expect(await pending).toBe(stop.signal.reason);
    expect(streamStopped).toBe(true);
    change = async (response) => { app.config.lumiverse.user = "changed"; return response; };
    expect(await read()).toMatchObject({ reason: "stale" });
    app.config.lumiverse.user = owner;
    for (const id of [scope.turn, turn.id]) {
      change = async (response) => {
        await app.writes.run((d) => d.run("UPDATE turn SET generation=? WHERE user=? AND id=?", [id, USER, id]));
        return response;
      };
      expect(await read()).toMatchObject({ reason: "stale" });
    }
  } finally {
    app.config.lumiverse.user = owner;
    door.reads = local;
    intercept.mockRestore();
  }
  expect(b.model.requests).toHaveLength(0);
});
