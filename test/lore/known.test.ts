// The lore a character's agent reads as its own (plan §9.4): the world's person it plays is found as
// the cast finds a secret's holder, whether the agent was started with that person's id or name or the
// cast's character id; it is given the entries the index binds to that person, as the person may read
// them (`index:known-to-self`), and reads nothing more. Played on the invented coast, with a cast.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentRef } from "../../src/shared/host-contracts";
import { lineLog } from "../../src/app";
import { Workers } from "../../src/app/workers/pool";
import { readLimits, ReadRefused } from "../../src/app/workers/reads";
import { addCharacter, CAST_MIGRATIONS, chatLine, findCharacter } from "../../src/cast/index";
import { Lore, LoreIndex, loreKnownBlock, lorePort, storeWorlds } from "../../src/lore/index";
import { hashJson } from "../../src/shared/hash";
import { openStore, type Store } from "../../src/store/store";
import { ATLAS, CHAT, coastWorld, dbFile, type LoreDb, loreDb, registry, Shelf, Tags, USER, W } from "./fixtures";
import { type LoreGuidance, shippedGuidance } from "./shipped";

const AT = { user: USER, chat: CHAT };
const CROWN = [W.drowned_crown];
const ids = (entries: readonly { id: string }[]): string[] => entries.map((e) => e.id);
const agent = (plays?: string): AgentRef => ({ id: "character-1", definition: "character", ...(plays !== undefined ? { plays } : {}) });

describe("the lore a character knows", () => {
  let dir: string;
  let db: LoreDb;
  let store: Store;
  let lore: Lore;
  let index: LoreIndex;
  let files: LoreGuidance;
  let orrin: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "rpe-lore-known-"));
    const { file, backups } = dbFile(dir);
    db = loreDb(file, backups);
    files = await shippedGuidance(join(dir, "tree"), [CHAT]);
    const world = coastWorld();
    const revision = hashJson(world);
    store = openStore({ db: ":memory:", registry: registry(), worlds: (r) => (r === revision ? world : undefined) });
    for (const m of CAST_MIGRATIONS) {
      if ("sql" in m) store.db.run(m.sql);
      else m.up(store.db, USER);
    }
    store.user(USER).createChat({ id: CHAT, world: world.id, revision });
    // The cast knows the lighthouse keeper by his full name, under an id of its own; the host gives the lore the cast's names, as
    // the turn lane does.
    orrin = addCharacter(store.db, USER, CHAT, "Orrin Pell", 1).id;
    const worlds = storeWorlds(store, (user, chat, said) => findCharacter(store.db, user, chatLine(store.user(user), chat), said)?.name ?? null);
    lore = new Lore({ books: new Shelf(), worlds, turns: new Tags(), numbers: db.numbers });
    index = new LoreIndex({ lore, db: db.db, writes: db.writes, path: { overlays: () => [] } });
    // An indexing run binds the crown and the keeper's log to Orrin, by name and by tree ref; the cove route to him too, though he
    // does not know the cove; the tithe to Sefa.
    const read = await index.entries(AT);
    const revisionOf = (id: string): string => read.find((e) => e.id === id)?.revision ?? "";
    const bound = (id: string, what: string) => ({ id, revision: revisionOf(id), kind: "item", line: `${id}.`, defines: [{ what, aspect: "" }], related: [] });
    const bell = read.find((e) => e.title === "The tide bell")?.id ?? "";
    await index.write(AT, [bound(W.drowned_crown, "Orrin Pell"), bound(W.keeper_log, "entity:orrin"), bound(W.cove_route, "orrin"), bound(W.tithe_law, "Sefa Moor"), bound(bell, "Orrin Pell")], "indexer");
  });
  afterAll(async () => {
    store.close();
    await db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  test("a character's agent reads as the world's person it plays, started by that person's id or name or by the cast's id", async () => {
    for (const plays of ["orrin", "Orrin Pell", orrin]) {
      expect(ids(await lore.readAs(AT, plays, CROWN))).toEqual(CROWN);
      expect(ids(await lore.searchAs(AT, plays, { text: "crown" }))).toEqual(CROWN);
    }
    // Through RPH's lore port, as an agent's `lore:` attachment and its lore tools read.
    const port = lorePort(lore);
    const scope = { ...AT, session: "session-1" };
    expect(ids(await port.read(scope, CROWN, agent("Orrin Pell")))).toEqual(CROWN);
    expect(ids(await port.read(scope, CROWN, agent(orrin)))).toEqual(CROWN);
    // Someone who holds no secret, and a name that is no one's, read none of it.
    expect(await port.read(scope, CROWN, agent("Tobin Reed"))).toEqual([]);
    expect(await port.read(scope, CROWN, agent("The ghost of the cove"))).toEqual([]);
    expect(await port.search(scope, { text: "crown" }, agent("The ghost of the cove"))).toEqual([]);
  });

  test("index:known-to-self gives the entries bound to the character, a book entry's marks only where it holds them, then the secrets it holds, worded by the lore's lines", async () => {
    const guidance = files.guidance(CHAT);
    const bell = (await index.entries(AT)).find((e) => e.title === "The tide bell")?.id;
    const block = await loreKnownBlock(index, AT, agent(orrin), guidance);
    expect(block.split("\n\n")).toEqual([
      `### [${W.drowned_crown}] The drowned crown (from The Reed Coast)\nOrrin hid the old queen's crown under the lighthouse stair.`,
      `### [${W.keeper_log}] The lighthouse keeper's log (from The Reed Coast)\nForty winters of weather, written in a cramped hand.`,
      `### [${bell}] The tide bell (from Reed Coast Atlas)\nThe bell rings at high water.\nOrrin cracked the bell with a hammer.`,
      "The secrets you hold:\n- Orrin cracked the bell with a hammer. (yours from the start)\n- Orrin hid the old queen's crown under the lighthouse stair. (yours from the start)",
    ]);
    expect(await loreKnownBlock(index, AT, agent("orrin"), guidance)).toBe(block);
    // Bound to nothing and holding nothing, the part's line says so; an agent that plays no one is given nothing.
    expect(await loreKnownBlock(index, AT, agent("Tobin Reed"), guidance)).toBe("No lore is bound to you.");
    expect(await loreKnownBlock(index, AT, agent(), guidance)).toBe("");
    expect(await loreKnownBlock(index, AT, agent("The ghost of the cove"), guidance)).toBe("");
  });

  test("a character is given the secrets it holds and no other, within its budget", async () => {
    const mine = await index.held(AT, "Orrin Pell");
    expect(mine?.secrets.map((s) => [s.id, s.how])).toEqual([["book:book-atlas/entry-tide#1", "authored"], ["drowned_crown", "authored"]]);
    expect(mine?.budget).toBe(1600);
    expect((await index.held(AT, "Tobin Reed"))?.secrets).toEqual([]);
    expect(await index.held(AT, "The ghost of the cove")).toBeNull();
  });
});

test("one worker snapshot preserves group variants and source identity across a large shelf and rejects stale or aborted reads", async () => {
  const dir = mkdtempSync(join(tmpdir(), "rpe-lore-group-"));
  const { file, backups } = dbFile(dir);
  const db = loreDb(file, backups);
  const workers = new Workers({ threads: 1, backlog: 0, name: "lore", log: lineLog(() => undefined) });
  const doc = coastWorld();
  const many = Array.from({ length: 48 }, (_, i) => ({ id: "member_" + i, name: "Member " + i }));
  for (const member of many) doc.entities[member.id] = { ...doc.entities.tobin!, ...member };
  const revision = hashJson(doc);
  const store = openStore({ db: db.db, registry: registry(), worlds: (r) => r === revision ? doc : undefined });
  store.projections.enqueue = (work, label) => db.writes.run(work, label);
  try {
    await db.writes.run(() => {
      for (const m of CAST_MIGRATIONS) {
        if ("sql" in m) store.db.run(m.sql);
        else m.up(store.db, USER);
      }
      store.user(USER).putWorld(revision, doc);
      store.user(USER).createChat({ id: CHAT, world: doc.id, revision });
    });
    const shelf = new Shelf();
    const row = (await shelf.entries(USER, ATLAS.id))[0]!;
    const rows = shelf.users.get(USER)!.entries;
    for (let i = 0; i < 2000; i++) rows.push({ ...row, id: "line-" + i, content: "line " + i });
    const bell = "e-" + (await db.numbers.of(USER, ["entry-tide"])).get("entry-tide");
    const lore = new Lore({ books: shelf, worlds: storeWorlds(store), turns: new Tags(), numbers: db.numbers });
    const index = new LoreIndex({ lore, db: db.db, writes: db.writes, path: { overlays: () => [] } });
    const scope = { ...AT, session: "session-1" };
    const group = [{ id: "orrin", name: "Orrin" }, { id: "tobin", name: "Tobin" }];
    const wanted = [W.drowned_crown, bell];
    const expected = await lorePort(lore, index, () => group).read(scope, wanted, agent());
    expect(ids(expected)).toEqual([W.drowned_crown, bell, bell]);
    const bookCount = shelf.users.get(USER)!.books.length;
    let count = 0;
    const entries = shelf.entries.bind(shelf);
    shelf.entries = async (user, book) => { count++; return entries(user, book); };
    const reads = { workers, store };
    const port = lorePort(lore, index, () => group, undefined, reads);
    const got = await port.read(scope, wanted, agent());
    expect(got).toEqual(expected);
    expect(count).toBe(bookCount);
    expect(got[2]?.text).not.toContain("hammer");
    expect(got[2]?.knowing).toEqual({ by: "characters", names: ["Tobin"] });
    expect(got[1]?.source).toBe(ATLAS.name);
    const ensemble = lorePort(lore, index, () => [...group, ...many], undefined, reads);

    const all = await ensemble.read(scope, wanted, agent());
    expect(all.slice(0, 2)).toEqual(expected.slice(0, 2));
    expect(all[2]).toEqual({ ...expected[2], knowing: { by: "characters", names: ["Tobin", ...many.map((member) => member.name)] } });
    expect(count).toBe(2 * bookCount);
    const publicPort = lorePort(lore, index, undefined, undefined, reads);
    expect(await publicPort.read(scope, wanted, agent())).toEqual(await lore.read(scope, wanted));
    const admitted = workers.admitRead(USER);
    try {
      expect(await port.read(scope, CROWN, agent()).catch((error: unknown) => error)).toMatchObject({ reason: "overload" });
    } finally {
      admitted();
    }
    const stale = lorePort(lore, index, async () => {
      await db.writes.run(() => store.newMarks(USER, [CHAT]));
      return group;
    }, undefined, reads);
    expect(await stale.read(scope, CROWN, agent()).catch((err: unknown) => err)).toMatchObject({ reason: "stale" });
    const stop = new AbortController();
    const began = Promise.withResolvers<void>();
    const held = Promise.withResolvers<typeof group>();
    const aborted = lorePort(lore, index, () => { began.resolve(); return held.promise; }, undefined, reads);
    const pending = aborted.read(scope, wanted, agent(), stop.signal).catch((err: unknown) => err);
    await began.promise;
    stop.abort();
    expect(await pending).toBe(stop.signal.reason);
    const before = count;
    held.resolve(group);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(count).toBe(before);
    const heldAgain = Promise.withResolvers<typeof group>();
    const limited = lorePort(lore, index, () => heldAgain.promise, undefined, { ...reads, timeoutMs: 20 });
    try {
      expect(await limited.read(scope, wanted, agent()).catch((err: unknown) => err)).toMatchObject({ reason: "timeout" });
    } finally {
      heldAgain.resolve(group);
    }
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(count).toBe(before);
    const excess = Array(readLimits().perCall + 1).fill(bell);
    expect(await port.read(scope, excess, agent()).catch((e: unknown) => e)).toBeInstanceOf(ReadRefused);
    expect(await publicPort.read(scope, excess, agent(), undefined, "activation")).toHaveLength(excess.length);
    let allowed = true;
    const changed = lorePort(lore, index, () => {
      const found = allowed ? group : group.slice(1);
      allowed = false;
      return found;
    }, undefined, reads);
    expect(await changed.read(scope, CROWN, agent()).catch((e: unknown) => e)).toMatchObject({ reason: "stale" });
    const beforeSearch = count;
    const found = await port.search(scope, { text: "crown" }, agent());
    expect(found.some((hit) => hit.id === W.drowned_crown)).toBe(true);
    expect(count - beforeSearch).toBe(bookCount);
    allowed = true;
    expect(await changed.search(scope, { text: "crown" }, agent()).catch((e: unknown) => e)).toMatchObject({ reason: "stale" });
    const abortSearch = new AbortController();
    const priorSearch = count;
    shelf.entries = async (user, book) => { count++; abortSearch.abort(); return entries(user, book); };
    expect(await port.search(scope, { text: "crown" }, agent(), abortSearch.signal).catch((e: unknown) => e)).toBe(abortSearch.signal.reason);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(count).toBe(priorSearch + 1);
    shelf.entries = async (user, book) => { count++; return entries(user, book); };
    const small = lorePort(lore, index, () => group, undefined, { ...reads, readSources: 1 });
    expect(await small.search(scope, { text: "crown" }, agent()).catch((e: unknown) => e)).toMatchObject({ reason: "oversized" });
    // Exercise the optional semantic path with a local ranking. The worker builds
    // the public catalogue once, then checks the winning ids as each actual reader.
    let catalogues = 0;
    const meaning = new Lore({
      books: shelf, worlds: storeWorlds(store), turns: new Tags(), numbers: db.numbers,
      meaning: { find: async (_at, _text, _limit, catalogue) => {
        const docs = await catalogue!();
        catalogues++;
        expect(docs.find((d) => d.id === bell)?.text).not.toContain("hammer");
        return [W.drowned_crown, bell];
      } },
    });
    const semantic = lorePort(meaning, undefined, undefined, undefined, reads);
    const matches = await semantic.search(scope, { text: "amethyst" }, agent("tobin"));
    expect(matches.map((hit) => [hit.id, hit.how])).toEqual([[bell, "meaning"]]);
    expect(matches[0]?.snippet).not.toContain("hammer");
    expect(catalogues).toBe(1);
    const largeLines = new Lore({
      books: shelf, worlds: storeWorlds(store), turns: new Tags(), numbers: db.numbers,
      lines: async () => ({
        name: "fixture", kind: "prompts", header: {}, source: { path: "fixture", level: "chat" },
        format: "lines", names: [], text: "", lines: new Map([["hidden", "t".repeat(5000)]]), line: () => undefined,
      }),
    });
    const limitedLines = lorePort(largeLines, index, undefined, undefined, { ...reads, readBytes: 4096 });
    const prior = count;
    expect(await limitedLines.read(scope, wanted, agent()).catch((e: unknown) => e)).toMatchObject({ reason: "oversized" });
    expect(count).toBe(prior);
    rows.push({ ...row, id: "long", content: "x".repeat(readLimits().readBytes) });
    expect(await port.read(scope, wanted, agent()).catch((e: unknown) => e)).toMatchObject({ reason: "oversized" });
    expect(workers.pending).toBe(0);
  } finally {
    await workers.close();
    store.close();
    await db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
