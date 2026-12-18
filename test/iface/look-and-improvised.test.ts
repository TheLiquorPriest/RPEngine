// Task 4.66 (`4.01.md` §7.2–7.3, `4.01-means.md` §3.8a & §4.2, `4.01-crossing.md` §3.2):
// (a) `near: true` look before making across all four sources (world/cast, caller-visible lore with
//     place/ancestor/person bindings and unindexed fallback, story record, chat history), zero writes
//     and zero approval lanes under Confirm, post-make near list, and `same_name` across all kinds
//     including people with merge and remove call hints;
// (b) positional `near` renamed to `beside` on `spawn`, `move`, `place`, and `map_place` with
//     backward-compatible normalization of legacy string `near` to `beside`;
// (c) `improvised` source (with legacy `invented` normalized in calls and old DB rows) and removal of
//     `unsourced`, `invented_unchecked`, `invented_unconsented`, and `unsourced.writes`;
// (d) `story_record` `thread` fields `by`, `end` (`stands` | `put_back` | `let_go`), and `told`,
//     plus `untoldCommitments` and `TurnLedgerStore.untoldCommitments`.

import { afterEach, describe, expect, test } from "bun:test";
import type { AgentRef, ChatHit, HostTool, LoreEntry, LoreHit, ToolCtx } from "../../src/shared/host-contracts";
import type { JsonObject, Scope } from "rp-harness/contracts";
import { WriteQueue } from "../../src/app/database";
import { castTools } from "../../src/cast/index";
import { CAST_STORE_AREA } from "../../src/cast/fold";
import { charactersOf } from "../../src/cast/record";
import { engineTools, gridMoves, mapLines, shippedTexts, stateScan } from "../../src/iface/index";
import { MAX_STORY_NEAR_BEARS, nearTokens } from "../../src/iface/near";
import type { IndexedEntry } from "../../src/lore/indexing";
import { whereOf } from "../../src/packs/space/core/grid-play";
import { PLACE_STORE_AREA } from "../../src/places/fold";
import { QUEST_STORE_AREA } from "../../src/quests";
import { hashJson } from "../../src/shared/hash";
import type { PgDb } from "../../src/store/postgres";
import { openStore } from "../../src/store/store";
import { STORY_STORE_AREA, storyTools, untoldCommitments } from "../../src/story/index";
import { storyAt } from "../../src/story/path";
import { StoryRecord } from "../../src/story/record";
import { createNearLook } from "../../src/turn/near";
import { openTestPgDb } from "../helpers/pg-test";
import { CELLAR, worldWith } from "./map/fixtures";
import { asHarnessPasses } from "../story/rig";
import { CHAT, dataOf, PORTS, registry, type Rig, rig, texts, USER, wordsFromFiles, world } from "./rig";

const SRC = { from: "prose", message: "m-10" } as const;

const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

interface FourSourceRig {
  db: PgDb;
  store: ReturnType<typeof openStore>;
  writes: WriteQueue;
  turnId: string;
  tools: Map<string, HostTool>;
  call(toolName: string, args: JsonObject, agent?: AgentRef): Promise<import("../../src/shared/host-contracts").ToolResult>;
  lanesOf(toolName: string, args: JsonObject, agent?: AgentRef): Promise<readonly import("../../src/shared/host-contracts").CallLane[]>;
}

/** Sets up store + engineTools + storyTools + castTools all wired to `createNearLook` over all four sources. */
async function fourSourceRig(opts: {
  indexed?: boolean;
  loreEntries?: IndexedEntry[];
  hiddenFromCharacter?: Set<string>;
  loreSearchHits?: LoreHit[];
  chatHits?: ChatHit[];
} = {}): Promise<FourSourceRig> {
  const doc = world();
  const rev = hashJson(doc);
  const pg = await openTestPgDb();
  const { db } = pg;
  const store = openStore({
    db,
    registry: registry(),
    worlds: (r) => (r === rev ? doc : undefined),
    areas: [STORY_STORE_AREA, QUEST_STORE_AREA, PLACE_STORE_AREA, CAST_STORE_AREA],
  });
  const writes = new WriteQueue(db, 10);
  closers.push(async () => {
    await writes.close();
    store.close();
    await pg.close();
  });
  const s = store.user(USER);
  await writes.run(() => s.createChat({ id: CHAT, world: doc.id, revision: rev }));
  const turn = await writes.run(() => s.beginTurn({ chat: CHAT, kind: "new" }));

  const indexed = opts.indexed ?? true;
  const hiddenIds = opts.hiddenFromCharacter ?? new Set<string>(["lore-secret-cellar"]);
  const mkEntry = (p: { id: string; title: string; keys: string[]; text: string; line: string; links: { record: string; linked: boolean }[] }): IndexedEntry => ({
    id: p.id,
    world: "",
    source: "Vale Book",
    book: "vale-book",
    key: null,
    lumiverse: p.id,
    title: p.title,
    keys: p.keys,
    size: p.text.length,
    activation: ["keyword"],
    revision: "rev-1",
    text: p.text,
    kind: null,
    line: p.line,
    defines: [],
    related: [],
    fields: {},
    indexed,
    stale: false,
    edited: [],
    links: p.links.map((l) => ({ record: l.record, aspect: "", linked: l.linked, by: "pin" as const })),
  });

  const catalog: IndexedEntry[] = opts.loreEntries ?? [
    mkEntry({
      id: "lore-market-charter",
      title: "Market Square Charter",
      keys: ["market", "charter", "stalls"],
      text: "The charter of Market Square forbids unlicensed bell-foundries.",
      line: "Charter governing Market Square stalls and bells.",
      links: [{ record: "place:market_square", linked: true }],
    }),
    mkEntry({
      id: "lore-thornbury-watch",
      title: "Thornbury Curfew Law",
      keys: ["thornbury", "watch", "curfew"],
      text: "Thornbury's watch tolls the curfew bell at midnight.",
      line: "Town-wide curfew law in Thornbury.",
      links: [{ record: "place:thornbury", linked: true }],
    }),
    mkEntry({
      id: "lore-tam-guild",
      title: "Tam's Brassmakers Guild",
      keys: ["tam", "brass", "guild"],
      text: "Tam belongs to the Brassmakers Guild of Hollow Vale.",
      line: "Tam's guild ties in Market Square.",
      links: [{ record: "entity:tam", linked: true }],
    }),
    mkEntry({
      id: "lore-secret-cellar",
      title: "Secret Smuggler Vault under Market Square",
      keys: ["smuggler", "vault", "market"],
      text: "Only the GM knows of the smuggler vault beneath Market Square.",
      line: "Hidden smuggler vault under Market Square.",
      links: [{ record: "place:market_square", linked: true }],
    }),
  ];

  const loreById = new Map<string, LoreEntry>(
    catalog.map((e) => [e.id, { id: e.id, title: e.title, text: e.text, source: e.source, keys: e.keys }]),
  );

  const nearLook = createNearLook({
    store,
    loreIndex: {
      entries: async () => catalog,
    },
    lorePorts: {
      read: async (_scope: Scope, ids: readonly string[], agent: AgentRef) =>
        ids
          .filter((id) => !(agent.plays !== undefined && hiddenIds.has(id)))
          .map((id) => loreById.get(id))
          .filter((e): e is LoreEntry => e !== undefined),
      search: async (_scope: Scope, query, agent: AgentRef) => {
        const custom = opts.loreSearchHits ?? [];
        const visibleCustom = custom.filter((h) => !(agent.plays !== undefined && hiddenIds.has(h.id)));
        if (visibleCustom.length > 0) return visibleCustom;
        const q = query.text.toLowerCase();
        return catalog
          .filter((e) => !(agent.plays !== undefined && hiddenIds.has(e.id)))
          .filter((e) => e.title.toLowerCase().includes(q) || e.text.toLowerCase().includes(q) || e.keys.some((k) => q.includes(k.toLowerCase())))
          .map((e): LoreHit => ({ id: e.id, title: e.title, source: e.source, snippet: e.text, how: indexed ? "meaning" : "words" }));
      },
    },
    chatSearch: async (_scope, query): Promise<ChatHit[]> => {
      const hits: ChatHit[] = opts.chatHits ?? [
        { id: "msg-42", index: 42, role: "assistant", name: "Narrator", snippet: "Old Hessa left a brass lantern beside the Market Square well.", how: "words" },
      ];
      const q = query.text.toLowerCase();
      return hits.filter((h) => h.snippet.toLowerCase().includes(q) || q.split(/\s+/).some((w) => w.length >= 3 && h.snippet.toLowerCase().includes(w)));
    },
    personPlayed: (_at, plays) => {
      const lower = plays.toLowerCase();
      if (lower === "tam") return { id: "tam", name: "Tam" };
      if (lower === "wren") return { id: "wren", name: "Wren" };
      if (lower === "bram") return { id: "bram", name: "Bram" };
      return null;
    },
  });

  const files = shippedTexts();
  const eng = await engineTools({ store: s, env: store.env, writes, files, search: stateScan, nearLook, ...PORTS });
  const sty = await storyTools({ store, writes, files, overlay: () => ({ unknown: "no lore" }), nearLook });
  const cst = await castTools({
    store,
    writes,
    files,
    nearLook,
    sources: async () => null,
  });
  const tools = new Map<string, HostTool>([...eng, ...sty, ...cst].map((t) => [t.name, t]));
  const mkCtx = (agent: AgentRef): ToolCtx => ({
    scope: { user: USER, chat: CHAT, session: "s-1", turn: turn.id },
    agent,
    run: "run-1",
    callId: `call-${Math.random()}`,
    signal: new AbortController().signal,
    right: "yes",
    onUpdate: () => undefined,
  });

  return {
    db,
    store,
    writes,
    turnId: turn.id,
    tools,
    call: async (toolName, args, agent = { id: "gm-1", definition: "gm" }) => {
      const tool = tools.get(toolName);
      if (!tool) throw new Error(`missing tool ${toolName}`);
      return tool.run(asHarnessPasses(tool, args), mkCtx(agent));
    },
    lanesOf: async (toolName, args, agent = { id: "gm-1", definition: "gm" }) => {
      const tool = tools.get(toolName);
      if (!tool) throw new Error(`missing tool ${toolName}`);
      if (tool.lanes !== undefined) return await tool.lanes(args, mkCtx(agent));
      return tool.lane !== undefined ? [{ lane: tool.lane, args }] : [];
    },
  };
}

describe("Task 4.66 (a): near: true look before making across all four sources", () => {
  test("world_apply with near: true on spawn, place, fact, quest writes nothing, declares zero approval lanes, and returns world, lore (place/ancestor/person bindings), story, and chat hits", async () => {
    const r = await fourSourceRig();
    // Seed a story beat naming Market Square and Old Hessa so story record hits appear too.
    await r.call("story_record", {
      operations: [{ op: "beat", text: "Old Hessa paused in Market Square near the bell.", place: "place:market_square", source: SRC }],
    });
    const beforeChanges = (await r.store.user(USER).changes(r.turnId)).length;

    // 1. spawn with near: true declares [] lanes (no Confirm prompt!) and writes nothing
    const spawnArgs: JsonObject = {
      operations: [{ op: "spawn", name: "Old Hessa", kind: "person", at: "market_square", near: true }],
    };
    expect(await r.lanesOf("world_apply", spawnArgs)).toEqual([]);
    const res = await r.call("world_apply", spawnArgs);
    expect(res.error).toBeUndefined();
    wordsFromFiles(res);
    expect((await r.store.user(USER).changes(r.turnId)).length).toBe(beforeChanges);

    const joined = texts(res).join("\n");
    expect(joined).toContain("made nothing");
    // Bound to place (market_square)
    expect(joined).toContain("Market Square Charter");
    expect(joined).toContain("bound to Market Square");
    // Bound to ancestor place (thornbury via placesAbove)
    expect(joined).toContain("Thornbury Curfew Law");
    expect(joined).toContain("bound to Thornbury");
    // Bound to person standing in market_square (Tam)
    expect(joined).toContain("Tam's Brassmakers Guild");
    expect(joined).toContain("bound to Tam here");
    // Story beat naming place/subject
    expect(joined).toContain("Old Hessa paused in Market Square");
    // Chat history hit
    expect(joined).toContain("msg-42");

    // 2. place, fact, quest with near: true also write nothing and declare zero approval lanes
    for (const op of [
      { op: "place", name: "Market Square", kind: "place", in: "thornbury", near: true },
      { op: "fact", about: "bram", key: "mood", near: true },
      { op: "quest", quest: "Old Hessa's lantern", near: true },
    ] as JsonObject[]) {
      expect(await r.lanesOf("world_apply", { operations: [op] })).toEqual([]);
      const ans = await r.call("world_apply", { operations: [op] });
      expect(ans.error).toBeUndefined();
      wordsFromFiles(ans);
      expect(texts(ans).join("\n")).toContain("made nothing");
    }
    expect((await r.store.user(USER).changes(r.turnId)).length).toBe(beforeChanges);
  });

  test("near: true strictly respects caller visibility and NEVER leaks lore hidden from a character caller", async () => {
    const r = await fourSourceRig();
    const charAgent: AgentRef = { id: "char-tam", definition: "character", plays: "Tam" };
    const gmAgent: AgentRef = { id: "gm-1", definition: "gm" };

    const gmLook = await r.call("world_apply", {
      operations: [{ op: "spawn", name: "Smuggler Vault", kind: "thing", at: "market_square", near: true }],
    }, gmAgent);
    expect(texts(gmLook).join("\n")).toContain("Secret Smuggler Vault under Market Square");

    const charLook = await r.call("world_apply", {
      operations: [{ op: "spawn", name: "Smuggler Vault", kind: "thing", at: "market_square", near: true }],
    }, charAgent);
    const charText = texts(charLook).join("\n");
    const charJson = JSON.stringify(dataOf(charLook));
    expect(charText).not.toContain("Secret Smuggler Vault");
    expect(charText).not.toContain("lore-secret-cellar");
    expect(charJson).not.toContain("lore-secret-cellar");
    // Visible lore bound to Market Square still comes back for Tam!
    expect(charText).toContain("Market Square Charter");
  });

  test("when the lore index has not been built yet, near: true falls back to lexical scan and explicitly notes that lore is not indexed", async () => {
    const r = await fourSourceRig({ indexed: false });
    const res = await r.call("world_apply", {
      operations: [{ op: "spawn", name: "Charter Bell", kind: "thing", at: "market_square", near: true }],
    });
    expect(res.error).toBeUndefined();
    wordsFromFiles(res);
    const joined = texts(res).join("\n");
    expect(joined).toContain("Market Square Charter");
    expect(joined.toLowerCase()).toContain("not indexed");
    const opData = (dataOf(res).operations as JsonObject[])[0] as JsonObject;
    expect((opData.near as JsonObject).lore_unindexed).toBe(true);
    expect(String((opData.near as JsonObject).lore_note)).toContain("not indexed");
  });

  test("story_record and cast_update accept near: true on adding ops, write nothing, declare zero approval lanes, and return standing + four-source bearings", async () => {
    const r = await fourSourceRig();
    await r.call("story_record", {
      operations: [
        { op: "canon", text: "The harbor lantern never goes out.", source: SRC },
        { op: "thread", text: "Old Hessa's missing lantern", kind: "question", source: SRC },
      ],
    });
    await r.call("cast_update", {
      operations: [
        { op: "cast", who: "Old Hessa", as: "supporting", line: "Keeper of the lower pier.", source: SRC },
        { op: "history", who: "Old Hessa", text: "Forged the brass lantern in Thornbury.", source: SRC },
      ],
    });
    const beforeChanges = (await r.store.user(USER).changes(r.turnId)).length;
    const beforeChars = (await charactersOf(r.db, USER, [CHAT])).length;

    // story_record near: true on canon, thread, future, arc
    for (const op of [
      { op: "canon", text: "harbor lantern", near: true },
      { op: "thread", text: "Old Hessa", near: true },
      { op: "future", text: "Old Hessa", near: true },
      { op: "arc", text: "Old Hessa", near: true },
    ] as JsonObject[]) {
      expect(await r.lanesOf("story_record", { operations: [op] })).toEqual([]);
      const ans = await r.call("story_record", { operations: [op] });
      expect(ans.error).toBeUndefined();
      expect(texts(ans).join("\n")).toContain("made nothing");
    }

    const threadLook = await r.call("story_record", { operations: [{ op: "thread", text: "Old Hessa", near: true }] });
    expect(texts(threadLook).join("\n")).toContain("Old Hessa");
    expect(texts(threadLook).join("\n")).toContain("msg-42");

    // cast_update near: true on cast, base, history, knowledge
    for (const op of [
      { op: "cast", who: "Old Hessa", near: true },
      { op: "base", who: "Old Hessa", near: true },
      { op: "history", who: "Old Hessa", text: "brass lantern", near: true },
      { op: "knowledge", who: "Old Hessa", text: "Thornbury", near: true },
    ] as JsonObject[]) {
      expect(await r.lanesOf("cast_update", { operations: [op] })).toEqual([]);
      const ans = await r.call("cast_update", { operations: [op] });
      expect(ans.error).toBeUndefined();
      expect(texts(ans).join("\n")).toContain("made nothing");
    }

    const castLook = await r.call("cast_update", { operations: [{ op: "cast", who: "Old Hessa", near: true }] });
    expect(texts(castLook).join("\n")).toContain("Old Hessa");
    expect(texts(castLook).join("\n")).toContain("msg-42");

    // Zero writes and zero new cast rows created!
    expect((await r.store.user(USER).changes(r.turnId)).length).toBe(beforeChanges);
    expect((await charactersOf(r.db, USER, [CHAT])).length).toBe(beforeChars);
  });

  test("making without near: true carries the near list AND detects duplicate people, things, and places with merge and remove hints", async () => {
    const r = await fourSourceRig();

    // 1. Making a duplicate PERSON ("Bram") emits same_name with gm_set_entity / gm_despawn hints!
    const dupPerson = await r.call("world_apply", {
      operations: [{ op: "spawn", name: "Bram", kind: "character", at: "market_square", source: SRC }],
    });
    expect(dupPerson.error).toBeUndefined();
    wordsFromFiles(dupPerson);
    const personReports = (dupPerson.reports ?? []).join("\n");
    expect(personReports).toContain("stood under that name already");
    expect(personReports).toContain("gm_set_entity");
    expect(personReports).toContain("gm_despawn");
    // Also carries near list showing existing Bram + Market Square lore!
    expect(texts(dupPerson).join("\n")).toContain("Bram [bram]");
    expect(texts(dupPerson).join("\n")).toContain("Market Square Charter");

    // 2. Making a duplicate THING ("Market bell", kind: "item") emits same_name with item_merge / item_remove hints!
    const dupThing = await r.call("world_apply", {
      operations: [{ op: "spawn", name: "Market bell", kind: "item", at: "market_square", source: SRC }],
    });
    expect(dupThing.error).toBeUndefined();
    wordsFromFiles(dupThing);
    const thingReports = (dupThing.reports ?? []).join("\n");
    expect(thingReports).toContain("stood under that name already");
    expect(thingReports).toContain("item_merge");
    expect(thingReports).toContain("item_remove");

    // 3. Making a duplicate PLACE ("Market Square") emits same_name with place_remove hint!
    const dupPlace = await r.call("world_apply", {
      operations: [{ op: "place", name: "Market Square", kind: "place", in: "thornbury", source: SRC }],
    });
    expect(dupPlace.error).toBeUndefined();
    wordsFromFiles(dupPlace);
    const placeReports = (dupPlace.reports ?? []).join("\n");
    expect(placeReports).toContain("stood under that name already");
    expect(placeReports).toContain("place_remove");
  });

  test("nearTokens filters English stopwords and story_record near caps and ranks story beat bearings instead of flooding", async () => {
    expect(nearTokens("The watchman was in the square with a lantern and had been waiting for her")).toEqual(["watchman", "square", "lantern", "waiting"]);

    const r = await fourSourceRig();
    // Seed 30 unrelated historical beats full of common English words + 15 noisy beats + 2 specifically relevant beats.
    const ops: JsonObject[] = [];
    for (let i = 0; i < 30; i++) {
      ops.push({ op: "beat", text: `He was in the hall with them and would have been there after the rain ${i}.`, source: SRC });
    }
    for (let i = 0; i < 15; i++) {
      ops.push({ op: "beat", text: `The harbor bell rang over the stone pier at dusk during patrol ${i}.`, source: SRC });
    }
    ops.push({ op: "beat", text: "The silver astrolabe vanished from the observatory dome during the eclipse.", source: SRC });
    ops.push({ op: "beat", text: "A broken astrolabe gear was discovered beside the observatory stairs.", source: SRC });
    expect((await r.call("story_record", { operations: ops })).error).toBeUndefined();

    // Query with stopwords + rare specific words: matches only the 2 astrolabe/observatory beats, NOT the 30 stopword beats!
    const specific = await r.call("story_record", {
      operations: [{ op: "canon", text: "The silver astrolabe in the observatory was hidden after the eclipse.", near: true }],
    });
    expect(specific.error).toBeUndefined();
    const specNear = ((dataOf(specific).operations as JsonObject[])[0] as JsonObject).near as JsonObject;
    const specBears = (specNear.bears as JsonObject[]).filter((b) => b.kind === "story");
    expect(specBears.length).toBeGreaterThanOrEqual(1);
    expect(specBears.length).toBeLessThanOrEqual(MAX_STORY_NEAR_BEARS);
    expect(String(specBears[0]?.line)).toContain("astrolabe");
    expect(specBears.some((b) => String(b.line).includes("after the rain"))).toBe(false);

    // Broad query matching > 10 beats is strictly capped at MAX_STORY_NEAR_BEARS (<= 10).
    const broad = await r.call("story_record", {
      operations: [{ op: "canon", text: "The harbor bell rang over the stone pier at dusk during patrol.", near: true }],
    });
    expect(broad.error).toBeUndefined();
    const broadNear = ((dataOf(broad).operations as JsonObject[])[0] as JsonObject).near as JsonObject;
    const broadStoryBears = (broadNear.bears as JsonObject[]).filter((b) => b.kind === "story");
    expect(broadStoryBears.length).toBeLessThanOrEqual(MAX_STORY_NEAR_BEARS);
  });
});

describe("Task 4.66 (b): positional near renamed to beside with backward-compatible normalization", () => {
  test("beside works on spawn, move, place, and map_place; legacy string near normalizes to beside while boolean near: true remains the look", async () => {
    const doc = worldWith(CELLAR);
    const t = await rig({ grid: gridMoves(await mapLines(shippedTexts())) }, doc);
    const apply = t.tools.get("world_apply")!;
    const mapPlace = t.tools.get("map_place")!;

    // 1. Place Odile on a square, then spawn a new person `beside: "odile"`, and move Bram using legacy `near: "odile"`
    const r1 = await t.call("map_place", asHarnessPasses(mapPlace, {
      at: "The Cellar",
      pieces: [
        { who: "Odile", square: [2, 3] },
        { who: "Bram", beside: "Odile" },
      ],
      source: SRC,
    }));
    expect(r1.error).toBeUndefined();
    const s1 = (await t.s.stateAt(t.turn.id)).state.world;
    expect(s1.entities.bram?.fields.x).toBeNumber();
    expect(s1.entities.bram?.fields.y).toBeNumber();

    // 2. Legacy string `near` on map_place normalizes to `beside` without error
    const r2 = await t.call("map_place", {
      at: "The Cellar",
      pieces: [{ who: "Wren", near: "Odile" }],
      source: SRC,
    });
    expect(r2.error).toBeUndefined();
    const s2 = (await t.s.stateAt(t.turn.id)).state.world;
    expect(s2.entities.wren?.fields.x).toBeNumber();
    expect(s2.entities.wren?.fields.y).toBeNumber();

    // 3. `spawn` with `beside: "odile"` places the spawned person beside Odile
    const r3 = await t.call("world_apply", asHarnessPasses(apply, {
      operations: [{ op: "spawn", name: "Toby", kind: "character", at: "cellar", beside: "odile", source: SRC }],
    }));
    expect(r3.error).toBeUndefined();
    const tobyId = String(((dataOf(r3).operations as JsonObject[])[0] as JsonObject).made);
    const s3 = (await t.s.stateAt(t.turn.id)).state.world;
    expect(s3.entities[tobyId]?.fields.x).toBeNumber();
    expect(s3.entities[tobyId]?.fields.y).toBeNumber();

    // 4. `move` with `beside` and legacy string `near` both work through Pi's schema validator
    const r4 = await t.call("world_apply", asHarnessPasses(apply, {
      operations: [
        { op: "move", who: "bram", to: "common_room", beside: "the hearth", source: SRC },
        { op: "move", who: "wren", to: "common_room", near: "the bar", source: SRC },
      ],
    }));
    expect(r4.error).toBeUndefined();
    const s4 = (await t.s.stateAt(t.turn.id)).state.world;
    expect(whereOf(s4, "bram")).toEqual({ words: "beside the hearth" });
    expect(whereOf(s4, "wren")).toEqual({ words: "beside the bar" });

    // 5. Boolean `near: true` on spawn stays the look (writes nothing!)
    const before = (await t.s.changes(t.turn.id)).length;
    const r5 = await t.call("world_apply", asHarnessPasses(apply, {
      operations: [{ op: "spawn", name: "Toby", kind: "character", at: "cellar", near: true }],
    }));
    expect(r5.error).toBeUndefined();
    expect((await t.s.changes(t.turn.id)).length).toBe(before);
    expect(texts(r5).join("\n")).toContain("made nothing");
  });
});

describe("Task 4.66 (c): improvised source, legacy invented normalization, and removal of old marks", () => {
  test("improvised and legacy invented both record as improvised across engine, story, cast, and old SQLite rows, with zero unsourced/unchecked/unconsented marks", async () => {
    const r = await fourSourceRig();

    // world_apply with source: "improvised" and legacy source: { from: "invented" }
    const w = await r.call("world_apply", {
      operations: [
        { op: "spawn", name: "Tin Cup", kind: "thing", at: "common_room", source: "improvised" },
        { op: "set", at: "bram", key: "mood", value: "restless", source: { from: "invented" } },
        { op: "set", at: "wren", key: "mood", value: "quiet" },
      ],
    });
    expect(w.error).toBeUndefined();
    expect(w.marks).toBeUndefined();
    wordsFromFiles(w);
    const wText = texts(w).join("\n");
    expect(wText).toContain("Operation 1 (spawn) is recorded as improvised, by gm.");
    expect(wText).toContain("Operation 2 (set) is recorded as improvised, by gm.");
    expect(wText).not.toContain("names no source");
    expect(wText).not.toContain("gap check");
    expect(wText).not.toContain("consent");

    const worldChanges = await r.store.user(USER).changes(r.turnId);
    expect(worldChanges.filter((c) => c.op !== "place.promise").map((c) => c.source)).toEqual(["improvised", "default", "improvised", null]);
    expect(worldChanges.find((c) => c.op === "place.promise")?.source).toBe("improvised");

    // Legacy row written directly to PostgreSQL with source = 'invented' reads back as 'improvised'
    await r.writes.run((tx) => tx.run("UPDATE change SET source = 'invented' WHERE ord = 0"));
    expect((await r.store.user(USER).changes(r.turnId))[0]?.source).toBe("improvised");

    // story_record and cast_update with improvised & legacy invented
    const s = await r.call("story_record", {
      operations: [{ op: "canon", text: "The pier bell cracked in winter.", source: "improvised" }],
    }, { id: "author-1", definition: "author" });
    expect(s.error).toBeUndefined();
    expect(s.marks).toBeUndefined();
    expect(texts(s).join("\n")).toContain("Operation 1 (canon) is recorded as improvised, by author.");

    const c = await r.call("cast_update", {
      operations: [{ op: "cast", who: "Clara", as: "supporting", source: { from: "invented" } }],
    }, { id: "author-1", definition: "author" });
    expect(c.error).toBeUndefined();
    expect(c.marks).toBeUndefined();
    expect(texts(c).join("\n")).toContain("Operation 1 (cast) is recorded as improvised, by author.");
  });
});

describe("Task 4.66 (d): story_record thread by, end (stands | put_back | let_go), and told", () => {
  test("thread tracks commitments with by, end auto-closes put_back/let_go, story_query exposes them, and untoldCommitments lists settled commitments until told: true", async () => {
    const r = await fourSourceRig();

    // 1. Open two threads with `by` while being weighed (no `end` yet -> open, NOT in untoldCommitments)
    const opened = await r.call("story_record", {
      operations: [
        { op: "thread", text: "Bram promised to mend the cellar latch tonight.", kind: "promise", by: "Bram", source: SRC },
        { op: "thread", text: "Wren offered to ferry the timber at dawn.", kind: "promise", by: "Wren", source: SRC },
        { op: "thread", text: "Tam vowed to confront the watch captain.", kind: "promise", by: "Tam", source: SRC },
      ],
    });
    expect(opened.error).toBeUndefined();
    const [thBram, thWren, thTam] = (dataOf(opened).operations as JsonObject[]).map((o) => String(o.id));
    expect(thBram).toMatch(/^th-/);
    expect(thWren).toMatch(/^th-/);
    expect(thTam).toMatch(/^th-/);

    const readRecord = async () => StoryRecord.read(r.store, USER, await storyAt(r.store.user(USER), CHAT, r.turnId), null);
    expect(untoldCommitments(await readRecord())).toEqual([]);

    // 2. Settle them: Bram -> stands (stays open), Wren -> put_back (auto-closed!), Tam -> let_go (auto-closed, already told: true!)
    const settled = await r.call("story_record", {
      operations: [
        { op: "thread", id: thBram, end: "stands", source: SRC },
        { op: "thread", id: thWren, end: "put_back", source: SRC },
        { op: "thread", id: thTam, end: "let_go", told: true, source: SRC },
      ],
    });
    expect(settled.error).toBeUndefined();

    const rec = await readRecord();
    const bramItem = rec.items.get(thBram!);
    const wrenItem = rec.items.get(thWren!);
    const tamItem = rec.items.get(thTam!);
    expect(bramItem?.fields.by).toBe("Bram");
    expect(bramItem?.fields.end).toBe("stands");
    expect(bramItem?.closedBy).toBeNull();
    expect(wrenItem?.fields.by).toBe("Wren");
    expect(wrenItem?.fields.end).toBe("put_back");
    expect(wrenItem?.closedBy).toBe(r.turnId);
    expect(tamItem?.fields.by).toBe("Tam");
    expect(tamItem?.fields.end).toBe("let_go");
    expect(tamItem?.fields.told).toBe(true);
    expect(tamItem?.closedBy).toBe(r.turnId);

    // untoldCommitments returns Bram (stands, untold) and Wren (put_back, untold), NOT Tam (told: true)
    const owed = untoldCommitments(rec);
    expect(owed.map((c) => [c.id, c.by, c.end])).toEqual([
      [thBram, "Bram", "stands"],
      [thWren, "Wren", "put_back"],
    ]);

    // story_query exposes by, end, told on the thread items (including closed ones when asked)
    const queried = await r.call("story_query", { part: "thread", closed: true, how: "whole" });
    expect(queried.error).toBeUndefined();
    const qJson = JSON.stringify(dataOf(queried));
    expect(qJson).toContain('"by":"Bram"');
    expect(qJson).toContain('"end":"stands"');
    expect(qJson).toContain('"end":"put_back"');
    expect(qJson).toContain('"end":"let_go"');
    expect(qJson).toContain('"told":true');

    // 3. Marking Bram told: true clears Bram from untoldCommitments
    const toldBram = await r.call("story_record", {
      operations: [{ op: "thread", id: thBram, told: true, source: SRC }],
    });
    expect(toldBram.error).toBeUndefined();
    expect(untoldCommitments(await readRecord()).map((c) => c.by)).toEqual(["Wren"]);
  });
});
