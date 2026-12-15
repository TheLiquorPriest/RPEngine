// Task 4.72 (RPEngine#19):
//   (a) `perceive` with `table` (and optional `played_to`): records a whole table in one call with
//       code-bound window/aside/knot membership (third party outside an aside holds nothing of it),
//       lore-marked secrets tagged only to members of the window that heard them, incremental
//       cursor (`table_since`), beat retake replacement (`table_retaken`), and off-stage `played_to`;
//   (b) `perceive` with `landed`: changed/dropped line resolves recipients strictly from that line's
//       window (caller cannot override), added thing resolves strictly from the named window (table,
//       knot, aside, or solo person asked alone), closes ledger `landed` items, and records
//       "What landed otherwise" on the Turn ledger / Turn page;
//   (c) `cast:beat(<beat>)` (and bare `cast:beat`): laid by `guidance/.prompts/cast-beat.md`,
//       renders mind, relationships:present, carried, and perceived-since ONLY for the people named
//       by key in that beat (scoped to each other), plus `uncast`, and never given to played persons;
//   (d) `replaced_later`: writes tagged to an earlier turn (world, story, cast) that overwrite values
//       last set by a later turn apply without refusing, emit `replaced_later` naming the later turn
//       and replaced value, and record "Written over a later turn" on the Turn ledger / Turn page;
//   (e) `for.table.weightyProfile`: waking a played-person session (`character` and `ensemble`) via
//       a `weighty: true` shared table window runs that piece on `for.table.weightyProfile`.
// Every name and word here is invented.

import { afterEach, describe, expect, test } from "bun:test";
import { copyFileSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { h } from "preact";
import type { AgentRef, JsonObject, Scope, SharedWindowView, ToolResult } from "rp-harness/contract";
import { createHarness } from "rp-harness";
import { createFolderHost } from "rp-harness/hosts/folder";
import { rigModels, scriptedModel, type Answer, type RecordedRequest } from "rp-harness/testing/rig";
import { WriteQueue } from "../../src/app/database";
import { loadGuidance } from "../../src/app/guidance";
import { CAST_STORE_AREA, castTools, type CastDeps } from "../../src/cast";
import { castAt } from "../../src/cast/path";
import { awayItemId, addCharacter, CastRecord, findCharacter, writeCast } from "../../src/cast/record";
import { CAST_MIGRATIONS } from "../../src/cast/schema";
import { holdingChanges, SecretWorld, worldAt } from "../../src/cast/secrets";
import { CAST_LANE } from "../../src/cast/update";
import { castViews } from "../../src/cast/views";
import { engineTools, type EngineDeps } from "../../src/iface";
import { SHIPPED_GUIDANCE, shippedTexts } from "../../src/iface/texts";
import { LORE_MIGRATIONS } from "../../src/lore/schema";
import { readKnowledge } from "../../src/packs/minds/core/state";
import { heldSecrets } from "../../src/shared/minds";
import { hashJson } from "../../src/shared/hash";
import type { WorldDoc } from "../../src/shared/world";
import { migrateStore, openStore, type Store } from "../../src/store";
import { foldAway } from "../../src/store/away-thread";
import type { StoreState } from "../../src/store/types";
import { worldState } from "../../src/store/world-state";
import { Approvals } from "../../src/turn/approvals";
import type { Turns } from "../../src/turn/lane";
import { reviewOps } from "../../src/turn/review";
import { STORY_STORE_AREA, storyTools, type StoryDeps } from "../../src/story";
import { renderCastBeat } from "../../src/turn/beat-view";
import { TurnLedgerStore } from "../../src/turn/ledger";
import { Runs } from "../../src/turn/runs";
import { HARNESS_MIGRATIONS } from "../../src/turn/tables";
import { LedgerTurnView } from "../../src/ui/pages/turns";
import { Database } from "bun:sqlite";
import { PORTS } from "../iface/rig";
import { engine, inventedWorld, registry, SHIPPED_LAYOUT, tick } from "../store/fixtures";
import { expand, textOf as vnodeText } from "../ui/vnodes";
import { CHAT, dataOf, openTable, shippedLayouts, texts, tokensOf, USER } from "./rig";

const REFEREE: AgentRef = { id: "ref-1", definition: "referee" };
const KEEPER: AgentRef = { id: "keeper-1", definition: "keeper", key: "keeper" };
const CLERK: AgentRef = { id: "clerk-1", definition: "clerk", key: "clerk" };
const COWRITER_HELPER: AgentRef = { id: "cw-told-1", definition: "co-writer" };

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

function worldWithPeople(): WorldDoc {
  const base = inventedWorld();
  return {
    ...base,
    kinds: {
      ...base.kinds,
      character: {
        ...base.kinds.character!,
        fields: {
          ...(base.kinds.character?.fields ?? {}),
          mood: { type: "text", label: "mood" },
          description: { type: "text", label: "description" },
        },
      },
    },
    entities: {
      ...base.entities,
      bram: { ...base.entities.bram!, fields: { ...base.entities.bram!.fields, mood: "steady" } },
      wren: { ...base.entities.wren!, fields: { ...base.entities.wren!.fields, mood: "watchful" } },
      odile: { ...base.entities.odile!, fields: { ...base.entities.odile!.fields, mood: "calm" } },
    },
  };
}

function makeWindow(init: Partial<SharedWindowView> & { name: string }): SharedWindowView {
  return {
    name: init.name,
    life: init.life ?? "turn",
    members: init.members ?? { owner: "@referee", writers: [], readers: [] },
    lock: init.lock ?? null,
    parts: init.parts ?? [],
    conversation: init.conversation ?? [],
    inside: init.inside ?? [],
    ...(init.weighty === true ? { weighty: true as const } : {}),
  };
}

function createMemoryWindows(initial: SharedWindowView[] = []) {
  const map = new Map<string, SharedWindowView>();
  for (const w of initial) map.set(w.name, w);
  return {
    map,
    put(w: SharedWindowView): void {
      map.set(w.name, w);
    },
    api: {
      read: async (_scope: Scope, name: string): Promise<SharedWindowView | undefined> => map.get(name),
      playWindows: async (): Promise<string[]> => [...map.keys()].filter((k) => k.startsWith("play/")),
    },
  };
}

async function openLedgerOn(db: Database, writes: WriteQueue, store: Store, windows: { api: Pick<NonNullable<CastDeps["windows"]>, "read"> }) {
  await writes.run((d) => {
    for (const m of HARNESS_MIGRATIONS) d.run(m.sql);
  });
  const runs = new Runs(db, writes);
  const dir = mkdtempSync(join(tmpdir(), "rpe-472-files-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "files", "defaults", ".prompts"), { recursive: true });
  for (const name of ["cast-beat.md", "cast-mind.md", "cast-relationships.md", "cast-carried.md", "cast-perceived-since.md"]) {
    copyFileSync(join(SHIPPED_GUIDANCE, ".prompts", name), join(dir, "files", "defaults", ".prompts", name));
  }
  mkdirSync(join(dir, "files", "chats", "hero", CHAT), { recursive: true });
  mkdirSync(join(dir, "host", "chats", CHAT), { recursive: true });
  writeFileSync(join(dir, "host", "chats", CHAT, "chat.json"), JSON.stringify({ character: "hero" }));
  const host = await createFolderHost({ dir, user: USER });
  cleanups.push(() => host.close());
  const files = host.files;
  const noopLog = { debug() {}, info() {}, warn() {}, error() {} };
  const connect = (db: Database, writes: WriteQueue, store: Store, runs = new Runs(db, writes)) => new TurnLedgerStore({
    db,
    writes,
    store,
    runs,
    files,
    windows: () => windows.api,
    live: () => ({ waiting: async () => [], running: () => [] }),
    now: () => Date.now(),
    log: noopLog,
  });
  return { ledger: connect(db, writes, store, runs), connect, runs, files, dir, host, log: noopLog };
}

async function runTool(tools: readonly { name: string; run: (args: JsonObject, ctx: any) => Promise<ToolResult> }[], name: string, args: JsonObject, agent: AgentRef, turn: string, run = "run-1"): Promise<ToolResult> {
  const tool = tools.find((t) => t.name === name);
  if (tool === undefined) throw new Error(`missing tool ${name}`);
  return await tool.run(args, {
    scope: { user: USER, chat: CHAT, session: "s1", turn },
    ...(name === "world_apply" && { right: "yes" }),
    agent,
    run,
    callId: `c-${Math.random().toString(36).slice(2, 8)}`,
    signal: new AbortController().signal,
    onUpdate() {},
  });
}

// ---------------------------------------------------------------- (a) perceive with table & played_to

describe("4.72 (a) perceive with table, aside isolation, incremental cursor, retake, secrets, and played_to", () => {
  test("records a three-person table with one aside in one call, isolates the third person, adds only new lines on second call, replaces on retake, and marks played_to", async () => {
    const t = await openTable(worldWithPeople());
    cleanups.push(() => t.db.close());
    const t1 = await t.begin();
    const bram = await t.writes.run((db) => addCharacter(db, USER, CHAT, "Bram", 1, "bram"));
    const wren = await t.writes.run((db) => addCharacter(db, USER, CHAT, "Wren", 2, "wren"));
    const odile = await t.writes.run((db) => addCharacter(db, USER, CHAT, "Odile", 3, "odile"));
    await t.write(t1, [
      { character: bram.id, part: "casting", item: `casting:${bram.id}`, value: { as: "principal" } },
      { character: wren.id, part: "casting", item: `casting:${wren.id}`, value: { as: "principal" } },
      { character: odile.id, part: "casting", item: `casting:${odile.id}`, value: { as: "principal" } },
    ]);

    const windows = createMemoryWindows([
      makeWindow({
        name: "play/b03",
        members: {
          owner: "@referee",
          writers: [`@character:${bram.id}`, `@character:${wren.id}`, `@character:${odile.id}`],
          readers: ["@author", "@narrator"],
        },
        parts: [{ name: "b03", order: 1, versions: [{ version: 1, by: "referee", at: 100, turn: t1.id, text: "The taproom is loud with rain." }] }],
        conversation: [
          { id: "l1", from: "@referee", text: "Rain lashes the leaded panes.", at: 101, turn: t1.id },
          { id: "l2", from: `@character:${bram.id}`, text: "Keep your voices down.", at: 102, turn: t1.id },
          { id: "l3", from: `@character:${odile.id}`, text: "The ferry leaves at midnight.", at: 103, turn: t1.id },
        ],
        inside: ["play/b03/whisper"],
      }),
      makeWindow({
        name: "play/b03/whisper",
        members: {
          owner: "@referee",
          writers: [`@character:${bram.id}`, `@character:${wren.id}`],
          readers: [],
        },
        conversation: [
          { id: "a1", from: `@character:${wren.id}`, text: "I hid the cipher key behind the chimney [wi:vale-book:e-7:0].", at: 104, turn: t1.id },
          { id: "a2", from: `@character:${bram.id}`, text: "Do not tell Odile about the chimney.", at: 105, turn: t1.id },
        ],
      }),
    ]);

    const books = async (_scope: { user: string; chat: string }, book: string, entry: string): Promise<string | null> =>
      book === "vale-book" && entry === "e-7" ? "Public note. {{// Secret: The cipher key is hidden behind the taproom chimney.}}" : null;

    const deps: CastDeps = {
      store: t.store,
      writes: t.writes,
      files: shippedTexts(),
      sources: t.shelf.reader,
      books,
      windows: windows.api,
    };
    const tools = await castTools(deps);

    // 1. First call records all three people in one call.
    const r1 = await runTool(tools, "perceive", { table: "play/b03" }, REFEREE, t1.id);
    expect(r1.error).toBeUndefined();
    const out1 = texts(r1).join("\n");
    expect(out1).toContain("What reached each person at play/b03 is recorded, for b03, and is staged with the turn:");
    expect(out1).toContain("- Bram: 1 perception, with what was theirs alone in whisper");
    expect(out1).toContain("- Wren: 1 perception, with what was theirs alone in whisper");
    expect(out1).toContain("- Odile: 1 perception");
    expect(out1).not.toMatch(/- Odile:.*whisper/);

    const rec1 = t.record(t1);
    const bramP1 = rec1.of(bram.id, "perception");
    const wrenP1 = rec1.of(wren.id, "perception");
    const odileP1 = rec1.of(odile.id, "perception");
    expect(bramP1).toHaveLength(1);
    expect(wrenP1).toHaveLength(1);
    expect(odileP1).toHaveLength(1);

    // Bram & Wren received both main table and aside + secret; Odile holds NOTHING of the aside or secret!
    expect(String(bramP1[0]!.fields.content)).toContain("Keep your voices down.");
    expect(String(bramP1[0]!.fields.content)).toContain("hid the cipher key behind the chimney");
    expect(String(wrenP1[0]!.fields.content)).toContain("Do not tell Odile about the chimney.");
    expect(String(odileP1[0]!.fields.content)).toContain("The ferry leaves at midnight.");
    expect(String(odileP1[0]!.fields.content)).not.toContain("cipher key");
    expect(String(odileP1[0]!.fields.content)).not.toContain("chimney");
    expect(String(odileP1[0]!.fields.content)).not.toContain("whisper");

    // Lore-marked secret held ONLY by Bram and Wren, NOT Odile.
    const st1 = t.s.stateAt(t1.id).state.world;
    expect(heldSecrets(st1.packs.minds, "bram").lore).toEqual(["book:vale-book/e-7#1"]);
    expect(heldSecrets(st1.packs.minds, "wren").lore).toEqual(["book:vale-book/e-7#1"]);
    expect(heldSecrets(st1.packs.minds, "odile").lore).toEqual([]);
    expect(rec1.of(bram.id, "knowledge").some((k) => k.fields.secret === "wi:vale-book:e-7:0")).toBe(true);
    expect(rec1.of(wren.id, "knowledge").some((k) => k.fields.secret === "wi:vale-book:e-7:0")).toBe(true);
    expect(rec1.of(odile.id, "knowledge").some((k) => k.fields.secret === "wi:vale-book:e-7:0")).toBe(false);

    // 2. Second call WITHOUT retake adds ONLY lines said since the last recorded line ID.
    windows.map.get("play/b03")!.conversation.push({ id: "l4", from: `@character:${odile.id}`, text: "Then we leave now.", at: 106, turn: t1.id });
    windows.map.get("play/b03/whisper")!.conversation.push({ id: "a3", from: `@character:${wren.id}`, text: "Grab the brass ring too.", at: 107, turn: t1.id });

    const r2 = await runTool(tools, "perceive", { table: "play/b03" }, REFEREE, t1.id);
    expect(r2.error).toBeUndefined();
    const out2 = texts(r2).join("\n");
    expect(out2).toContain("Only what was said at play/b03 since it was last recorded was added.");

    const rec2 = t.record(t1);
    expect(rec2.of(bram.id, "perception")).toHaveLength(2);
    expect(rec2.of(odile.id, "perception")).toHaveLength(2);
    // Second perception holds ONLY new lines, not old lines!
    const bramNew = String(rec2.of(bram.id, "perception")[1]!.fields.content);
    expect(bramNew).toContain("Then we leave now.");
    expect(bramNew).toContain("Grab the brass ring too.");
    expect(bramNew).not.toContain("Keep your voices down.");
    const odileNew = String(rec2.of(odile.id, "perception")[1]!.fields.content);
    expect(odileNew).toContain("Then we leave now.");
    expect(odileNew).not.toContain("brass ring");
    expect(odileNew).not.toContain("ferry leaves at midnight");

    // 3. Second take (retake): beat part version advances and fresh lines replace take 1!
    const mainWin = windows.map.get("play/b03")!;
    mainWin.parts[0]!.versions.push({ version: 2, by: "referee", at: 200, turn: t1.id, text: "Second take: the taproom is dead silent." });
    mainWin.conversation.push({ id: "l5", from: `@character:${bram.id}`, text: "No one leaves until dawn.", at: 201, turn: t1.id });
    // Clear whisper aside for take 2 (no aside happened in take 2).
    windows.map.get("play/b03/whisper")!.conversation = [];

    const r3 = await runTool(tools, "perceive", { table: "play/b03" }, REFEREE, t1.id);
    expect(r3.error).toBeUndefined();
    const out3 = texts(r3).join("\n");
    expect(out3).toContain("b03 was played again at play/b03: what was recorded of its earlier take is replaced.");

    const rec3 = t.record(t1);
    // Retake replaced the earlier take and dropped the extra incremental perception from take 1!
    const bramAfterRetake = rec3.of(bram.id, "perception");
    expect(bramAfterRetake).toHaveLength(1);
    expect(String(bramAfterRetake[0]!.fields.content)).toContain("No one leaves until dawn.");
    expect(String(bramAfterRetake[0]!.fields.content)).not.toContain("Keep your voices down.");
    expect(String(bramAfterRetake[0]!.fields.content)).not.toContain("cipher key");
    // Secret from take 1 is let go because take 2 did not include it!
    expect(heldSecrets(t.s.stateAt(t1.id).state.world.packs.minds, "bram").lore).toEqual([]);

    // 4. Off-stage table with `played_to` updates each recorded person's `away.played_to`.
    windows.put(
      makeWindow({
        name: "play/offstage-camp",
        members: { owner: "@referee", writers: [`@character:${bram.id}`, `@character:${wren.id}`], readers: [] },
        conversation: [{ id: "o1", from: `@character:${bram.id}`, text: "We break camp at dusk.", at: 300, turn: t1.id }],
      }),
    );
    const r4 = await runTool(tools, "perceive", { table: "play/offstage-camp", played_to: "18:30" }, REFEREE, t1.id);
    expect(r4.error).toBeUndefined();
    expect(texts(r4).join("\n")).toContain("The time of those at play/offstage-camp is marked as played to 18:30: Bram, Wren.");
    const rec4 = t.record(t1);
    expect(rec4.items.get(awayItemId(bram.id))?.fields.played_to).toBe("18:30");
    expect(rec4.items.get(awayItemId(wren.id))?.fields.played_to).toBe("18:30");
    expect(rec4.items.get(awayItemId(odile.id))?.fields.played_to).toBeUndefined();

    // 5. Missing table emits `table_none` with near hint; empty-person table emits `table_no_person`.
    const rMissing = await runTool(tools, "perceive", { table: "play/b04" }, REFEREE, t1.id);
    expect(rMissing.error).toBe(true);
    expect(texts(rMissing).join("\n")).toContain("There is no table named play/b04 in this turn's play");

    windows.put(makeWindow({ name: "play/empty", members: { owner: "@referee", writers: ["@director"], readers: [] }, conversation: [] }));
    const rEmpty = await runTool(tools, "perceive", { table: "play/empty" }, REFEREE, t1.id);
    expect(texts(rEmpty).join("\n")).toContain("Nobody at play/empty plays a person, so there was nothing to record.");
  });
});

// ---------------------------------------------------------------- (b) perceive with landed + ledger

const cipher = "wi:vale-book:e-7:0";
const archive = async () => "Registry. {{// Secret: The key is in the well.}}";

async function keeperTable(options: { ensemble?: boolean; seed?: boolean; twice?: boolean; second?: boolean; pair?: boolean; public?: boolean; empty?: boolean; file?: string } = {}) {
  const t = await openTable(worldWithPeople(), { file: options.file, store: { snapshotEvery: 1, turnStatesKept: 0 } });
  cleanups.push(() => t.db.close());
  const turn = await t.begin();
  const [bram, wren] = await t.writes.run((db) => [
    addCharacter(db, USER, CHAT, "Bram", 1, "bram"), addCharacter(db, USER, CHAT, "Wren", 2, "wren"),
  ] as const);
  const name = "play/pier";
  const aside = `${name}/watch`;
  const windows = createMemoryWindows([
    makeWindow({
      name, inside: [aside],
      ...(options.public ? {
        members: { owner: "@referee", writers: ["@character:Bram", "@character:Wren"], readers: [] },
        conversation: [{ id: "c", from: "@referee", text: "Public", at: 0, turn: turn.id }],
      } : {}),
    }),
    makeWindow({
      name: aside,
      members: { owner: "@referee", writers: options.empty ? [] : options.ensemble ? ["@ensemble:watch"] : [`@character:${bram.id}`, ...(options.pair ? [`@character:${wren.id}`] : [])], readers: [] },
      parts: options.second ? [{ name: "watch", order: 1, versions: [{ version: 1, by: "author", at: 0, turn: turn.id, text: "Bram alone wants the boat." }] }] : [],
      conversation: [
        { id: "a", from: "@referee", text: `The map burns. [${cipher}]`, at: 1, turn: turn.id },
        { id: "b", from: "@referee", text: `The tide turns.${options.twice ? ` [${cipher}]` : options.second ? " [wi:vale-book:e-8:0]" : ""}`, at: 2, turn: turn.id },
      ],
    }),
  ]);
  const { ledger, connect, files, log } = await openLedgerOn(t.db, t.writes, t.store, windows);
  const closes: { people: readonly string[]; target: string | null }[] = [];
  const hooks = { read: async (_win: string) => {}, deliver: (_who: string) => {} };
  const tools = await castTools({
    store: t.store, writes: t.writes, files: shippedTexts(), sources: t.shelf.reader, books: archive,
    windows: { ...windows.api, read: async (scope, win) => { await hooks.read(win); return windows.api.read(scope, win); } },
    ledger: {
      recordLanded: (db, user, target, entry) => {
        hooks.deliver(entry.who);
        ledger.recordLanded(db, user, target, entry);
      },
      closeLanded: (db, user, chat, people, target, closer) => {
        ledger.closeLanded(db, user, chat, people, target, closer);
        closes.push({ people, target });
      },
    },
  });
  const join = (who: string) => runTool(tools, "cast_update", { operations: [{ op: "cast", who, as: "supporting", group: "Watch" }] }, KEEPER, turn.id);
  if (options.ensemble) expect((await join("Bram")).error).toBeUndefined();
  const seed = async (id: string) => {
    const world = new SecretWorld(() => worldAt(t.store, USER, id), archive);
    const events = await world.hold({ holder: "bram", fact: cipher, teller: "wren", since: { msg: null, at: 0 }, confidence: 0.96 });
    if (!Array.isArray(events)) throw new Error(events.code);
    await t.writes.run(() => t.s.addChanges(id, holdingChanges([...world.facts, ...events], CAST_LANE, "archive", null)));
  };
  if (options.seed) await seed(turn.id);
  const replay = () => runTool(tools, "perceive", { table: name }, REFEREE, turn.id);
  expect((await replay()).error).toBeUndefined();
  const land = (landed: JsonObject[], at = turn.id, target?: string) =>
    runTool(tools, "perceive", { landed, ...(target ? { turn: target } : {}) }, KEEPER, at);
  const confirm = () => runTool(tools, "perceive", { landed: [], window: aside }, KEEPER, turn.id);
  const seen = async (who: string, at = turn.id) => {
    const { layouts, dispose } = await shippedLayouts();
    cleanups.push(dispose);
    const [view] = await castViews(["unprocessed-perceptions"], { store: t.store, user: USER, chat: CHAT, turn: at, character: who, present: [], sources: t.shelf.reader, layouts, tokens: tokensOf });
    return view!.text;
  };
  const held = (who = "bram") => heldSecrets(t.s.stateAt(turn.id).state.world.packs.minds, who).lore;
  const release = async () => {
    windows.put(makeWindow({ name: "outline", parts: [{
      name: "pier", order: 1, versions: [{ version: 1, by: "author", at: 10, turn: turn.id, text: `campfire @character:${bram.id}\nBram arrives.` }],
    }] }));
    await t.writes.run((db) => ledger.beginTurn(db, {
      user: USER, turn: turn.id, chat: CHAT, session: "s1",
      message: { text: "Continue.", id: "m0", kind: "new", whole: false, speaker: null, target: null, swipe: null, workflow: "production", feedback: null, received: 1000 },
    }));
    await ledger.onReleased({ user: USER, chat: CHAT, session: "s1", turn: turn.id }, { by: { id: "narrator-1", definition: "narrator" }, length: 120, form: "tags" }, 2000);
    await t.tie(turn);
  };
  const debt = async (from = ledger) => {
    const view = await from.read(USER, CHAT, turn.id);
    return { status: view.owed.find((o) => o.item === `landed:character:${bram.id}`)?.status, accounts: view.landedOtherwise.map((e) => e.what).sort() };
  };
  return { t, turn, bram, wren, windows, name, aside, ledger, connect, files, log, closes, hooks, join, seed, replay, land, confirm, seen, held, tools, release, debt };
}

const mapLore = (state: StoreState) => heldSecrets(state.world.packs.minds, "bram").lore;
const originalLore = ["book:vale-book/e-7#1"];

async function replayTable(second = false) {
  const dir = mkdtempSync(join(tmpdir(), "keeper-fold-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "store.db");
  const fixture = await keeperTable({ file, public: true, second });
  const { t, turn, bram, connect, tools, debt } = fixture;
  await fixture.release();
  const world = worldWithPeople();
  const learned = t.s.changes(turn.id).find((c) => c.op === "minds.learn")!;
  const learn = (id: string, job: string | null = null, by = "archivist") => t.writes.run(() => t.s.addChanges(id, [
    { op: learned.op, value: learned.value, lane: "engine", by, job },
  ]));
  const deliver = (id: string, landed: JsonObject[], job?: string) =>
    runTool(tools, "perceive", { turn: turn.id, landed }, { ...KEEPER, job }, id);
  const pending = () => t.s.turnStart(CHAT, t.shown.map((m, index) => ({ ...m, index, swipe: null })), { follows: t.shown.at(-1)!.id }).state;
  const check = async (accounts: string[], held: boolean, delivered = accounts.length > 0, independent = false) => {
    const warm = t.s.headState(CHAT).state;
    const wanted = { status: accounts.length ? "closed" : "open", accounts: [...accounts].sort() } as const;
    expect(await debt()).toEqual(wanted);
    const tide = second && !accounts.includes("The tide was not mentioned.");
    expect(mapLore(warm)).toEqual([...(held ? originalLore : []), ...(tide ? ["book:vale-book/e-8#1"] : [])]);
    const db = new Database(file);
    try {
      const common = { db, registry: registry(), worlds: () => world, areas: [CAST_STORE_AREA, STORY_STORE_AREA] };
      const snapshot = openStore(common);
      expect(hashJson(snapshot.user(USER).headState(CHAT).state)).toBe(hashJson(warm));
      const cold = openStore({ ...common, fingerprint: "different-fold" });
      const u = cold.user(USER);
      expect(hashJson(u.headState(CHAT).state)).toBe(hashJson(warm));
      const ledger = connect(db, new WriteQueue(db, 10), cold);
      expect(await debt(ledger)).toEqual(wanted);
      for (const record of [t.record(), CastRecord.read(cold, USER, castAt(u, CHAT, null))]) {
        const items = record.of(bram.id, "perception");
        expect(items.filter((p) => p.fields.landed).map((p) => p.fields.content).sort()).toEqual(delivered ? wanted.accounts : []);
        const table = items.find((p) => p.fields.table);
        expect(String(table?.fields.content).includes("The tide turns.")).toBe(!second || tide);
        if (second) expect(table?.fields.content).toContain("Bram alone wants the boat.");
        expect(String(table?.fields.content).includes("map burns")).toBe(!delivered);
        expect(record.of(bram.id, "knowledge").map((k) => k.fields.secret).sort()).toEqual([
          ...(!delivered || independent ? [cipher] : []), ...(tide ? ["wi:vale-book:e-8:0"] : []),
        ]);
      }
    } finally {
      db.close();
    }
  };
  return { ...fixture, learn, deliver, pending, check };
}

describe("Keeper corrections on the actual take", () => {
  const cut = { line: "a", text: "The map stays folded." };

  test("both the caller and the named reply must still stand, including after the window read", async () => {
    const { t, turn, bram, land, tools, release, debt, hooks, closes } = await keeperTable();
    await release();
    const writer = await t.play();
    const other = await t.tie(await t.swipe(), "Another route.");
    let reads = 0;
    hooks.read = async () => { reads++; };
    expect((await land([cut], writer.id, turn.id)).error).toBe(true);
    expect((await runTool(tools, "perceive", { landed: [], who: "Bram", turn: turn.id }, KEEPER, writer.id)).error).toBe(true);
    expect(reads).toBe(0);
    await t.showSwipe(writer);
    hooks.read = async () => {
      hooks.read = async () => {};
      await t.showSwipe(other);
    };
    expect((await land([cut], writer.id, turn.id)).error).toBe(true);
    expect(closes).toEqual([]);
    await t.showSwipe(writer);
    expect(await debt()).toEqual({ status: "open", accounts: [] });
    expect(t.record().of(bram.id, "knowledge")).toHaveLength(1);
    expect(heldSecrets(t.s.headState(CHAT).state.world.packs.minds, "bram").lore).toEqual(["book:vale-book/e-7#1"]);
    expect(t.record().of(bram.id, "perception")[0]?.fields.content).toContain("map burns");
  });

  test("a writer swipe restores the original account, knowledge, world holding and released debt together", async () => {
    const { t, turn, bram, land, release, debt } = await keeperTable();
    await release();
    const writer = await t.play();
    const original = t.record().of(bram.id, "perception");
    expect((await land([cut], writer.id, turn.id)).error).toBeUndefined();
    const corrected = t.record().of(bram.id, "perception");
    expect(corrected.map((p) => p.fields.content)).toEqual(["[watch] referee: The tide turns.", cut.text]);
    expect(t.record().of(bram.id, "knowledge")).toEqual([]);
    expect(await debt()).toEqual({ status: "closed", accounts: [cut.text] });
    await t.tie(await t.swipe(), "The writer takes a different route.");
    expect(await debt()).toEqual({ status: "open", accounts: [] });
    expect(t.record().of(bram.id, "perception")).toEqual(original);
    expect(t.record().of(bram.id, "knowledge")).toHaveLength(1);
    expect(heldSecrets(t.s.headState(CHAT).state.world.packs.minds, "bram").lore).toEqual(["book:vale-book/e-7#1"]);
    await t.showSwipe(writer);
    expect(t.record().of(bram.id, "perception")).toEqual(corrected);
    expect(t.record().of(bram.id, "knowledge")).toEqual([]);
    expect(heldSecrets(t.s.headState(CHAT).state.world.packs.minds, "bram").lore).toEqual([]);
    expect(await debt()).toEqual({ status: "closed", accounts: [cut.text] });
  });

  for (const rootWriter of [false, true]) {
    test(`the pinned harness keeps an unheard whisper private with ${rootWriter ? "a silent root writer" : "no played members"}`, async () => {
      const t = await openTable(worldWithPeople());
      cleanups.push(() => t.db.close());
      const turn = await t.begin();
      const [bram, wren] = await t.writes.run((db) => [
        addCharacter(db, USER, CHAT, "Bram", 1, "bram"), addCharacter(db, USER, CHAT, "Wren", 2, "wren"),
      ] as const);
      const { dir, host } = await openLedgerOn(t.db, t.writes, t.store, createMemoryWindows());
      const files = join(dir, "files");
      mkdirSync(join(files, ".agents", "character"), { recursive: true });
      copyFileSync(join(SHIPPED_GUIDANCE, ".prompts", "reply-contract.md"), join(files, "defaults", ".prompts", "reply-contract.md"));
      writeFileSync(join(files, ".agents", "referee.md"), "---\nname: referee\ndescription: Fixture referee.\nstanding: true\ntools:\n  - say\n  - window\n---\nFixture referee.\n");
      writeFileSync(join(files, ".agents", "character", "agent.yml"), "name: character\ndescription: Fixture character.\nstanding: true\n");
      writeFileSync(join(files, ".agents", "character", "system-prompt.md"), "Fixture character: you are {{plays}}.\n");
      const scope = { user: USER, chat: CHAT, session: "s1", turn: turn.id };
      const table = "play/dock";
      const whisper = `${table}/whisper`;
      const another = "wi:vale-book:e-8:0";
      const member = (who: string) => ({ who: `@character:${who}`, as: "writer" });
      const speak = (text: string, id: string) => ({ pieces: [{ call: "say", args: { to: whisper, text, hear: [], wait: true }, id }] });
      let empty: CastRecord | undefined;
      let observe: () => Promise<ToolResult>;
      const model = scriptedModel([
        { pieces: [{ call: "window", args: { make: { name: table, life: "turn", members: rootWriter ? [member("Bram")] : [] } }, id: "w1" }] },
        { pieces: [{ call: "window", args: { make: { name: whisper, life: "turn", members: [] } }, id: "w2" }] },
        speak(`Unheard. [${cipher}]`, "s1"),
        async () => {
          await observe();
          empty = t.record(turn);
          return { pieces: [{ call: "window", args: { members: { name: whisper, add: [member("Wren")] } }, id: "join" }] };
        },
        speak(`Letter. [${another}]`, "s2"),
        { pieces: [{ text: "<intent>Done.</intent><reply>The pier is quiet.</reply>" }], end: "stop" },
      ]);
      const harness = createHarness({
        ...host,
        names: { agent: () => ({}), played: async (_scope, name) => name === "Bram" ? bram : wren },
      }, { models: { models: () => rigModels([model]), agentModel: async () => model.agentModel("off") } });
      cleanups.push(() => harness.close());
      const tools = await castTools({
        store: t.store, writes: t.writes, files: shippedTexts(), sources: t.shelf.reader, books: archive, windows: harness.windows,
      });
      observe = () => runTool(tools, "perceive", { table }, REFEREE, turn.id);
      const result = await harness.answer({
        scope, kind: "new", lead: "referee", prompt: [{ role: "user", content: "At the pier." }], briefing: [], carry: "continuing", since: [],
      }, { progress() {}, content() {}, finish() {}, error() {} }, new AbortController().signal);
      expect(result.status).toBe("released");
      expect(empty?.items.size).toBe(0);
      expect((await harness.windows.read(scope, whisper))?.conversation.map((l) => l.text)).toEqual([`Unheard. [${cipher}]`, `Letter. [${another}]`]);
      expect((await observe()).error).toBeUndefined();
      const record = t.record(turn);
      expect(record.of(bram.id, "perception")).toEqual([]);
      const heard = record.of(wren.id, "perception").map((p) => p.fields.content).join("\n");
      expect(heard).toContain("Letter.");
      expect(heard).not.toContain("Unheard.");
      expect(record.of(wren.id, "knowledge").map((p) => p.fields.secret)).toEqual([another]);
      expect(heldSecrets(t.s.stateAt(turn.id).state.world.packs.minds, "wren").lore).toEqual(["book:vale-book/e-8#1"]);
    });
  }

  test("an unattended interval between two readings is not a new member's past", async () => {
    const { t, turn, windows, aside, replay, land, wren, held } = await keeperTable();
    const child = windows.map.get(aside)!;
    child.members.writers = [];
    child.conversation.push({ id: "missed", from: "@referee", at: 4, text: `Nobody. [${cipher}]`, turn: turn.id });
    await replay();
    child.members.writers = ["@character:Wren"];
    child.conversation.push({ id: "heard", from: "@referee", at: 5, text: "A gull.", turn: turn.id });
    await replay();
    await land([{ line: "missed", text: "Nobody again." }]);
    expect(t.record(turn).of(wren.id, "perception").map((p) => p.fields.content)).toEqual(["[watch] referee: A gull."]);
    expect(t.record(turn).of(wren.id, "knowledge")).toEqual([]);
    expect(held("wren")).toEqual([]);
  });

  for (const empty of [false, true]) {
    test(`a new private audience hears only its own lines, including after ${empty ? "no witnesses" : "a different witness"}`, async () => {
      const { t, turn, bram, wren, windows, aside, replay, land, held, closes } = await keeperTable({ public: true, empty });
      const child = windows.map.get(aside)!;
      child.members.writers = ["@character:Wren"];
      const another = "wi:vale-book:e-8:0";
      child.conversation.push({ id: "d", from: "@referee", at: 4, text: `A letter. [${another}]`, turn: turn.id });
      expect((await replay()).error).toBeUndefined();
      expect(held("wren")).toEqual(["book:vale-book/e-8#1"]);
      expect(held()).toEqual(empty ? [] : ["book:vale-book/e-7#1"]);
      const words = (id: string) => t.record(turn).of(id, "perception").map((p) => p.fields.content).join("\n");
      expect(words(wren.id)).not.toMatch(/burns|tide/);
      expect(words(bram.id)).not.toContain("letter");
      await land([{ line: "d", text: "No letter." }]);
      expect(closes.at(-1)?.people).toEqual([`character:${wren.id}`]);
      expect(held("wren")).toEqual([]);
      await land([cut]);
      expect(words(wren.id)).toBe("referee: Public\nNo letter.");
      expect(words(bram.id).includes(cut.text)).toBe(!empty);
      expect(words(bram.id)).not.toContain("No letter.");
      expect(held()).toEqual([]);
    });
  }

  for (const missing of [false, true]) {
    test(`a ${missing ? "missing" : "failed"} nested read cannot turn an ambiguous line into a public correction`, async () => {
      const { t, turn, wren, windows, aside, hooks, land, closes } = await keeperTable({ public: true });
      windows.map.get(aside)!.conversation.push({ id: "d", from: "@referee", at: 4, text: "Public", turn: turn.id });
      if (missing) windows.map.delete(aside);
      else hooks.read = async (win) => { if (win === aside) throw new Error("interrupted read"); };
      expect((await land([{ line: "Public", text: "The private signal." }])).error).toBe(true);
      expect(t.record(turn).of(wren.id, "perception").map((p) => p.fields.content)).toEqual(["referee: Public"]);
      expect(closes).toEqual([]);
    });
  }

  test("stale setup is neither a window nor a secret, even when current speech is appended", async () => {
    const { t, turn, wren, windows, tools, land, closes } = await keeperTable();
    await t.tie(turn);
    const next = await t.begin();
    const name = "play/dock";
    const win = makeWindow({
      name, members: { owner: "@referee", writers: ["@character:Wren"], readers: [] },
      parts: [{ name: "dock", order: 1, versions: [{ version: 1, by: "referee", at: 1, turn: turn.id, text: `Secret setup [${cipher}]` }] }],
    });
    windows.put(win);
    const table = () => runTool(tools, "perceive", { table: name }, REFEREE, next.id);
    expect((await table()).error).toBe(true);
    expect((await land([{ window: name, text: "Old news." }], next.id)).error).toBe(true);
    expect((await runTool(tools, "perceive", { landed: [], window: name }, KEEPER, next.id)).error).toBe(true);
    expect(closes).toEqual([]);
    win.conversation.push({ id: "z", from: "@referee", at: 2, text: "Here.", turn: next.id });
    expect((await table()).error).toBeUndefined();
    expect(t.record(next).of(wren.id, "perception").map((p) => p.fields.content)).toEqual(["referee: Here."]);
    expect(heldSecrets(t.s.stateAt(next.id).state.world.packs.minds, "wren").lore).toEqual([]);
  });

  for (const drop of [true, false]) {
    test(`retry respects a player's ${drop ? "removal" : "amendment"} of a delivered replacement`, async () => {
      const { t, turn, bram, land, release, closes } = await keeperTable();
      await release();
      expect((await land([cut])).error).toBeUndefined();
      const replacement = t.record().of(bram.id, "perception").find((p) => p.fields.landed)!;
      const value: JsonObject = drop ? { drop: true } : { content: "A player's correction." };
      await t.writes.run(() => writeCast(t.store, { user: USER, chat: CHAT, turn: null, by: "player", agent: null, job: null, at: null, now: 3 }, [
        { character: bram.id, part: "perception", item: replacement.id, value },
      ]));
      const before = t.record().of(bram.id, "perception");
      expect((await land([cut])).error).toBe(true);
      expect(t.record().of(bram.id, "perception")).toEqual(before);
      expect(t.record(turn).of(bram.id, "perception").filter((p) => p.fields.landed)).toHaveLength(1);
      expect(closes).toHaveLength(1);
    });
  }

  test("one delivery changes and drops private speech without touching the public line or a bystander", async () => {
    const { t, turn, bram, wren, land, held, closes } = await keeperTable({ public: true });
    const before = t.record(turn).of(wren.id, "perception");
    const dropped = { line: "b", text: "Nothing was said about the tide." };
    expect((await land([cut, dropped])).error).toBeUndefined();
    expect(t.record(turn).of(bram.id, "perception").map((p) => p.fields.content)).toEqual(["referee: Public", cut.text, dropped.text]);
    expect(t.record(turn).of(wren.id, "perception")).toEqual(before);
    expect(held()).toEqual([]);
    expect(closes).toEqual([{ people: [`character:${bram.id}`], target: turn.id }]);
  });

  test("an independently applied identical learn at the same clock survives the cut", async () => {
    const { t, turn, bram, land, held } = await keeperTable();
    const learned = t.s.changes(turn.id).find((c) => c.op === "minds.learn")!;
    const second = await t.writes.run(() => t.s.addChanges(turn.id, [{ op: learned.op, lane: "engine", value: learned.value, by: "archivist" }]));
    expect(second.changes[0]?.applied).toBe(true);
    expect((await land([cut])).error).toBeUndefined();
    expect(t.record(turn).of(bram.id, "knowledge")).toEqual([]);
    expect(held()).toEqual(["book:vale-book/e-7#1"]);
  });

  for (const independent of [false, true]) {
    test(`a pre-citation table proof cannot identify the last effective grant with ${independent ? "a later learn" : "no other evidence"}`, async () => {
      const { t, turn, bram, land, held } = await keeperTable({ seed: true });
      const learned = t.s.changes(turn.id).find((c) => c.op === "minds.learn")!;
      const proof = hashJson((learned.value as JsonObject).data);
      const original = t.record(turn).of(bram.id, "perception")[0]!;
      await t.write(turn, [{
        character: bram.id, part: "perception", item: original.id,
        value: { _introduced: { [cipher]: { proof, change: learned.id } } },
      }]);
      if (independent) await t.writes.run(() => t.s.addChanges(turn.id, [
        { op: learned.op, lane: "engine", value: learned.value, by: "archivist" },
      ]));
      expect((await land([cut])).error).toBeUndefined();
      expect(held()).toEqual(originalLore);
    });
  }

  for (const jobs of [false, true]) for (const text of ["Changed.", "Revised."]) {
    test(`unseen ${jobs ? "job" : "swipe"} writers compose one replacement (${text}) and one addition per witness`, async () => {
      const { t, aside, deliver, check, seen } = await replayTable();
      const addition = { window: aside, text: "A kettle boiled." };
      const first = await t.play();
      expect((await deliver(first.id, [{ line: "a", text: "Changed." }, addition], jobs ? "first" : undefined)).error).toBeUndefined();
      const alt = await t.tie(await t.swipe(), "Another middle.");
      if (jobs) await t.showSwipe(first);
      const last = await t.play();
      expect((await deliver(last.id, [{ line: "a", text }, addition], jobs ? "last" : undefined)).error).toBeUndefined();
      if (jobs) {
        await check([text, addition.text], true, false);
        await t.writes.run(() => { t.s.endJob("last"); t.s.endJob("first"); });
      }
      for (const middle of [first, alt, first]) {
        await t.showSwipe(middle);
        const next = await t.play();
        await check([text, addition.text], false);
        const view = await seen("Bram", next.id);
        for (const words of [text, addition.text]) expect(view.split(words)).toHaveLength(2);
        expect(view).not.toMatch(/map burns|_replaces|_cursors|_cuts/);
        expect(await seen("Wren", next.id)).not.toMatch(/map burns|tide turns|kettle|Changed|Revised/);
      }
    });
  }

  for (const visible of [false, true]) {
    test(`a disjoint cut ${visible ? "seen" : "not seen"} by the later writer stands only with its own swipe`, async () => {
      const { t, deliver, check, seen } = await replayTable(true);
      const deletion = { line: "b", text: "The tide was not mentioned." };
      const middle = await t.play();
      expect((await deliver(middle.id, [deletion])).error).toBeUndefined();
      const alt = await t.tie(await t.swipe(), "Another crossing.");
      if (visible) await t.showSwipe(middle);
      const last = await t.play();
      expect((await deliver(last.id, [cut])).error).toBeUndefined();
      for (const picked of [alt, middle, alt]) {
        await t.showSwipe(picked);
        // A named turn keeps the path it was made on. Read the next model on the newly selected path.
        const next = await t.play();
        await check(picked === alt ? [cut.text] : [cut.text, deletion.text], false);
        const view = await seen("Bram", next.id);
        expect(view.includes("The tide turns.")).toBe(picked === alt);
        expect(view).toContain("Bram alone wants the boat.");
        expect(view).not.toContain("The map burns.");
      }
    });
  }

  for (const job of [undefined, "land"]) for (const visible of [false, true]) {
    test(`a separate perception without another learn survives ${job ?? "ordinary"} withdrawal written ${visible ? "with" : "without"} it`, async () => {
      const { t, bram, deliver, check } = await replayTable();
      const neutral = await t.play();
      const other = await t.swipe();
      const [source] = await t.write(other, [{ character: bram.id, part: "perception", item: null, value: { content: "An archivist visited the island." } }]);
      await t.write(other, [{ character: bram.id, part: "knowledge", item: null, value: { secret: cipher, from: source!.item } }]);
      await t.tie(other, "The archivist spoke elsewhere.");
      if (!visible) await t.showSwipe(neutral);
      const writer = await t.play();
      expect((await deliver(writer.id, [cut], job)).error).toBeUndefined();
      if (job) {
        await t.writes.run(() => t.s.endJob(job));
        await t.play();
      }
      for (const picked of [neutral, other, neutral, other]) {
        await t.showSwipe(picked);
        await check([cut.text], picked === other, true, picked === other);
      }
    });
  }

  for (const placement of ["same turn", "later turn", "placed job"]) {
    test(`undo cannot replace a later equal learning (${placement}) with the original table grant`, async () => {
      const { t, learn, deliver, check } = await replayTable(true);
      const first = await t.play();
      const older = (await learn(first.id)).changes[0]!;
      const second = placement === "later turn" ? await t.play() : first;
      const job = placement === "placed job" ? "learning" : null;
      const later = (await learn(second.id, job, "observer")).changes[0]!;
      expect([older.applied, later.applied]).toEqual([true, true]);
      if (job) {
        expect(t.s.undoPreview(older.id)).toEqual({ ops: ["engine.put"], left: [] });
        await t.writes.run(() => t.s.endJob(job));
        await t.play();
      }
      expect(t.s.undoPreview(older.id)).toMatchObject({ ops: [], left: [{ code: "changed_since" }] });
      const undone = await t.writes.run(() => t.s.undo(older.id));
      expect(undone).toMatchObject({ changes: [], left: [{ code: "changed_since" }] });
      await check([], true);
      expect((await deliver((await t.play()).id, [cut])).error).toBeUndefined();
      await check([cut.text], true);
    });
  }

  test("a later equal learning blocks undo of the whole earlier unit", async () => {
    const { t, turn, learn, deliver, check } = await replayTable(true);
    const writer = await t.play();
    const learned = t.s.changes(turn.id).find((c) => c.op === "minds.learn")!;
    const group = "archive";
    const unit = await t.writes.run(() => t.s.addChanges(writer.id, [
      ...engine({ ...tick(1), group }),
      { op: learned.op, value: { ...learned.value as JsonObject, group }, lane: "engine", by: "archivist" },
    ]));
    expect(unit.changes.map((c) => c.applied)).toEqual([true, true]);
    expect((await learn(writer.id, null, "observer")).changes[0]?.applied).toBe(true);
    const undone = await t.writes.run(() => t.s.undo(unit.changes[0]!.id));
    expect(undone).toMatchObject({ changes: [], left: [{ code: "changed_since" }] });
    expect((await deliver((await t.play()).id, [cut])).error).toBeUndefined();
    await check([cut.text], true);
  });

  for (const undo of ["neither", "latest", "both"]) {
    test(`equal independent learnings survive the cut until both are undone (undo ${undo})`, async () => {
      const { t, learn, deliver, check } = await replayTable(true);
      const first = (await learn((await t.play()).id)).changes[0]!;
      const last = (await learn((await t.play()).id, null, "observer")).changes[0]!;
      expect([first.applied, last.applied]).toEqual([true, true]);
      if (undo !== "neither") {
        const undone = await t.writes.run(() => t.s.undo(last.id));
        expect(undone).toMatchObject({ changes: [{ op: "engine.put", applied: true }], left: [] });
        expect(t.s.undoPreview(first.id)).toEqual({ ops: ["engine.put"], left: [] });
        if (undo === "both") expect((await t.writes.run(() => t.s.undo(first.id))).left).toEqual([]);
      }
      await check([], true);
      expect((await deliver((await t.play()).id, [cut])).error).toBeUndefined();
      await check([cut.text], undo !== "both");
    });
  }

  for (const action of ["learn", "forget", "grant"]) {
    test(`undo of ${action} restores the prior holding and its cause, not a new grant`, async () => {
      const { t, turn, learn, deliver, check } = await replayTable();
      const writer = await t.play();
      const change = action === "grant" ? t.s.changes(turn.id).find((c) => c.op === "minds.learn")!
        : action === "learn" ? (await learn(writer.id)).changes[0]!
        : (await t.writes.run(() => t.s.addChanges(writer.id, [{
          op: "minds.forget", value: { type: "minds.forget", data: { who: ["bram"], fact: cipher } }, lane: "engine",
        }]))).changes[0]!;
      const undone = await t.writes.run(() => t.s.undo(change.id));
      expect(undone.left).toEqual([]);
      expect(undone.changes.map((c) => c.op)).toContain("engine.put");
      expect(JSON.stringify(undone)).not.toContain("_rpe");
      await check([], action !== "grant");
      expect((await deliver((await t.play()).id, [cut])).error).toBeUndefined();
      await check([cut.text], false);
    });
  }

  for (const first of ["tick", "learn"]) {
    test(`${first} and a masked withdrawal in the same unit agree on warm and reopened folds`, async () => {
      const { t, turn, learn, check } = await replayTable();
      const writer = await t.play();
      const learned = t.s.changes(turn.id).find((c) => c.op === "minds.learn")!;
      if (first === "tick") await learn(writer.id);
      const group = "paired";
      const unit = await t.writes.run(() => t.s.addChanges(writer.id, [
        ...(first === "tick" ? engine({ ...tick(1), group }) : [{ op: learned.op, lane: "engine" as const, value: { ...learned.value as JsonObject, group } }]),
        { op: "minds.forget", value: { type: "minds.forget", group, data: { who: ["bram"], fact: cipher } }, lane: "engine",
          cite: { _rpeWithdraw: (learned.cite as JsonObject)._rpeTableGrant! } },
      ]));
      expect(unit.changes.map((c) => c.applied)).toEqual([true, true]);
      await check([], true);
    });
  }

  for (const empty of [false, true]) {
    test(`real review and the next World State show ${empty ? "no unwitnessed observation" : "the witnessed edit without evidence"}`, async () => {
      const { t, turn, files, log, release } = await keeperTable({ empty });
      await release();
      const approvals = new Approvals({ db: t.db, writes: t.writes, files, log, now: () => 50 });
      const ops = reviewOps({ store: t.store, approvals, writes: t.writes } as Turns);
      const card = await ops.card(USER, CHAT, turn.id);
      const next = await t.play();
      const changed = worldState(t.s, { chat: CHAT, turn: next.id, layout: SHIPPED_LAYOUT, charsPerToken: 4 }).sections.changed!;
      const surfaces = JSON.stringify([card, changed, t.s.reviewCard(turn.id)]);
      expect(surfaces).not.toMatch(/cast\.observe|_introduced|_lines|_cursors|_setup|_rpe|_cuts/);
      if (empty) {
        expect(card.lanes).toEqual([]);
        expect(changed.some((line) => line.kind === "changed" && line.fields.lane === "story")).toBe(false);
      } else {
        expect(JSON.stringify(card)).toContain("The map burns.");
        expect(JSON.stringify(changed)).toContain("cast.write");
      }
    });
  }

  for (const rejected of [false, true]) {
    test(`only a successful grouped learning replaces the original grant (${rejected ? "rejected" : "accepted"})`, async () => {
      const { t, turn, deliver, check } = await replayTable();
      const learned = t.s.changes(turn.id).find((c) => c.op === "minds.learn")!.value as JsonObject;
      const group = "archive";
      const writer = await t.play();
      const unit = await t.writes.run(() => t.s.addChanges(writer.id, [
        { op: "minds.learn", value: { ...learned, group }, lane: "engine" },
        { op: "minds.learn", value: { ...learned, group, data: { ...learned.data as JsonObject, fact: rejected ? "unknown" : cipher } }, lane: "engine" },
      ]));
      expect(unit.changes.map((c) => c.applied)).toEqual([!rejected, !rejected]);
      await deliver(writer.id, [cut]);
      await check([cut.text], !rejected);
    });
  }

  for (const job of [undefined, "correction"]) {
    for (const overLearn of [false, true]) {
      test(`${job ?? "ordinary"} withdrawal written over ${overLearn ? "a second grant" : "a neutral turn"} follows both swipe directions`, async () => {
        const { t, turn, learn, deliver, check, pending } = await replayTable();
        const neutral = await t.play();
        const other = await t.swipe();
        expect((await learn(other.id)).changes[0]?.applied).toBe(true);
        await t.tie(other, "duplicate independent learn");
        if (!overLearn) await t.showSwipe(neutral);
        const writer = await t.play();
        expect((await deliver(writer.id, [cut], job)).error).toBeUndefined();
        if (job) {
          expect(mapLore(t.s.stateFor(writer.id, job).state)).toEqual(overLearn ? originalLore : []);
          await check([cut.text], true, false);
          await t.writes.run(() => t.s.endJob(job));
          expect(mapLore(pending())).toEqual(overLearn ? originalLore : []);
          await t.play();
        }
        await check([cut.text], overLearn);
        expect(mapLore(t.s.stateAt(turn.id).state)).toEqual(originalLore);
        for (const picked of [neutral, other, neutral, other]) {
          await t.showSwipe(picked);
          await check([cut.text], picked === other);
        }
        expect(t.db.query("SELECT 1 FROM snapshot WHERE kind = 'cache'").get()).not.toBeNull();
      });
    }

    for (const text of ["Changed.", "Revised."]) {
      test(`${job ?? "ordinary"} mixed correction ${text} stands on its own when either writer is replaced`, async () => {
        const { t, deliver, check, aside, bram } = await replayTable();
        const addition = { window: aside, text: "The kettle boiled." };
        const write = async (id: string, words: string, name?: string) => {
          const batch = [{ line: "a", text: words }, addition];
          for (let attempt = 0; attempt < 2; attempt++) {
            const result = await deliver(id, batch, name);
            expect(result.error, texts(result).join("\n")).toBeUndefined();
          }
          if (name) await t.writes.run(() => t.s.endJob(name));
        };
        const middle = await t.play();
        await write(middle.id, "Changed.", job);
        const middleOther = await t.tie(await t.swipe(), "No middle correction.");
        await t.showSwipe(middle);
        const last = await t.play();
        await check(["Changed.", addition.text], false);
        const ids = t.record().of(bram.id, "perception").map((p) => p.id);
        await write(last.id, text, job && "later");
        const lastOther = await t.tie(await t.swipe(), "No final correction.");
        await t.showSwipe(last);
        if (job) await t.play();
        for (const picked of [middle, middleOther, middle, middleOther]) {
          await t.showSwipe(picked);
          await check([text, addition.text], false);
          expect(t.record().of(bram.id, "perception").map((p) => p.id)).toEqual(ids);
        }
        await t.showSwipe(lastOther);
        await check([], true);
        await t.showSwipe(middle);
        await check(["Changed.", addition.text], false);
        await t.showSwipe(last);
        await check([text, addition.text], false);
      });
    }
  }

  for (const when of ["unfinished", "ordinary", "first job", "last job"]) {
    test(`an identical ${when} learning counts in effective order, including two jobs at one receiver`, async () => {
      const { t, learn, deliver, pending, check } = await replayTable();
      const earlier = await t.play();
      if (when === "unfinished") await learn(earlier.id, "learning");
      const writer = await t.play();
      const job = when === "unfinished" ? undefined : "correction";
      if (when === "first job") await learn(writer.id, "learning");
      expect((await deliver(writer.id, [cut], job)).error).toBeUndefined();
      if (!job) {
        await check([cut.text], false);
        await t.writes.run(() => t.s.endJob("learning"));
      } else {
        if (when === "ordinary") await learn(writer.id);
        if (when === "last job") await learn(writer.id, "learning");
        if (when === "last job") await t.writes.run(() => t.s.endJob("learning"));
        await t.writes.run(() => t.s.endJob(job));
        if (when === "first job") await t.writes.run(() => t.s.endJob("learning"));
        await check([cut.text], true, false);
      }
      expect(mapLore(pending())).toEqual(originalLore);
      await t.play();
      await check([cut.text], true);
    });
  }

  test("jobs sharing a receiver retain change order even when the last write finishes first", async () => {
    const { t, learn, pending } = await replayTable();
    const writer = await t.play();
    await learn(writer.id, "learn");
    await t.writes.run(() => t.s.addChanges(writer.id, [{
      op: "minds.forget", value: { type: "minds.forget", data: { who: ["bram"], fact: cipher } },
      lane: "engine", by: "archivist", job: "forget",
    }]));
    await t.writes.run(() => t.s.endJob("forget"));
    await t.writes.run(() => t.s.endJob("learn"));
    expect(mapLore(t.s.headState(CHAT).state)).toEqual(originalLore);
    expect(mapLore(pending())).toEqual([]);
    await t.play();
    expect(mapLore(t.s.headState(CHAT).state)).toEqual([]);
  });

  for (const line of ["Public", "unknown line"]) {
    test(`a valid delivery with unresolved ${line} does not close the whole obligation`, async () => {
      const { turn, windows, aside, land, release, debt } = await keeperTable({ public: true });
      windows.map.get(aside)!.conversation.push({ id: "d", from: "@referee", at: 4, text: "Public", turn: turn.id });
      await release();
      await land([cut, { line, text: "Unresolved." }]);
      expect(await debt()).toEqual({ status: "open", accounts: [cut.text] });
    });
  }

  for (const edit of [{ drop: true }, { content: "The player's account." }] as JsonObject[]) {
    test(`a later writer does not undo a player's ${"drop" in edit ? "drop" : "edit"}`, async () => {
      const { t, bram, deliver } = await replayTable();
      const middle = await t.play();
      await deliver(middle.id, [cut]);
      const item = t.record().of(bram.id, "perception").find((p) => p.fields.landed)!;
      await t.write(middle, [{ character: bram.id, part: "perception", item: item.id, value: edit }], "player");
      const writer = await t.play();
      const before = t.record().items.get(item.id);
      expect((await deliver(writer.id, [cut])).error).toBe(true);
      expect(t.record().items.get(item.id)).toEqual(before);
    });
  }

  for (const failure of ["first account", "second account", "closure"]) {
    test(`aborting the ${failure} rolls back the whole mixed delivery, even on reopen`, async () => {
      const { t, bram, land, check, debt, aside } = await replayTable();
      await check([], true);
      const before = t.record().of(bram.id, "perception");
      const table = failure === "closure" ? "turn_ledger_owed_close" : "turn_ledger_meta";
      const when = failure === "closure" ? "" : `WHEN NEW.kind = 'landed_otherwise' AND
        (SELECT COUNT(*) FROM turn_ledger_meta WHERE kind = 'landed_otherwise') = ${failure === "first account" ? 0 : 1}`;
      const addition = { window: aside, text: "The kettle boiled over." };
      const batch = [cut, addition];
      await t.writes.run((db) => db.run(`CREATE TEMP TRIGGER interrupted BEFORE INSERT ON ${table} ${when} BEGIN SELECT RAISE(ABORT, 'interrupted delivery'); END`));
      expect((await land(batch)).error).toBe(true);
      await t.writes.run((db) => db.run("DROP TRIGGER interrupted"));
      expect(t.record().of(bram.id, "perception")).toEqual(before);
      await check([], true);
      expect((await land(batch)).error).toBeUndefined();
      const ids = t.record().of(bram.id, "perception").map((p) => p.id);
      expect((await land(batch)).error).toBeUndefined();
      expect(t.record().of(bram.id, "perception").map((p) => p.id)).toEqual(ids);
      await check([cut.text, addition.text], false);
      await land([addition, addition, { window: "Bram", text: addition.text }, { window: aside, text: "The fire went out." }]);
      expect((await debt()).accounts).toEqual([cut.text, addition.text, addition.text, addition.text, "The fire went out."].sort());
    });
  }

  test("a marked event loses its entire unit on rebase, not ordinary citations or the same unit on return", async () => {
    const { t, turn } = await keeperTable();
    await t.tie(turn);
    const alternate = await t.tie(await t.swipe(), "An alternate first turn.");
    await t.showSwipe(turn);
    const writer = await t.play();
    const before = t.s.headState(CHAT).state.world.clock;
    const changes = engine({ ...tick(1), group: "pair" }, { ...tick(2), group: "pair" }, tick(4), tick(8), tick(16));
    changes[1]!.cite = { _rpeLandedTarget: turn.id };
    changes[2]!.cite = { turn: turn.id };
    changes[3]!.cite = { _rpeLandedTarget: turn.id, note: "ordinary citation" };
    await t.writes.run(() => t.s.addChanges(writer.id, changes));
    expect(t.s.headState(CHAT).state.world.clock).toBe(before + 31);
    await t.showSwipe(alternate);
    expect(t.s.headState(CHAT).state.world.clock).toBe(before + 28);
    await t.showSwipe(turn);
    expect(t.s.headState(CHAT).state.world.clock).toBe(before + 31);
  });

  test("a job reads its own correction; pending, placed, cached and cold folds depend on the path being read", async () => {
    const dir = mkdtempSync(join(tmpdir(), "keeper-replay-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const file = join(dir, "store.db");
    const { t, turn, seed, tools } = await keeperTable({ file });
    const world = worldWithPeople();
    await t.writes.run(() => t.s.putWorld(hashJson(world), world));
    await t.tie(turn);
    const alternate = await t.swipe();
    await seed(alternate.id);
    await t.tie(alternate, "An independent source.");
    await t.showSwipe(turn);
    const writer = await t.play();
    const job = "job-correction";
    expect((await runTool(tools, "perceive", { turn: turn.id, landed: [cut] }, { ...KEEPER, job }, writer.id)).error).toBeUndefined();
    const lore = (state: StoreState) => heldSecrets(state.world.packs.minds, "bram").lore;
    const independent = ["book:vale-book/e-7#1"];
    expect(lore(t.s.stateFor(writer.id, job).state)).toEqual([]);
    expect(JSON.stringify(t.s.stateFor(writer.id, job).state.areas)).toContain(cut.text);
    expect(lore(t.s.headState(CHAT).state)).toEqual(independent);
    await t.writes.run(() => t.s.endJob(job));
    const pending = () => t.s.turnStart(CHAT, t.shown.map((m, index) => ({ ...m, index, swipe: null })), { follows: writer.message }).state;
    expect(lore(pending())).toEqual([]);
    expect(JSON.stringify(pending().areas)).toContain(cut.text);
    await t.showSwipe(alternate);
    expect(lore(t.s.stateFor(writer.id, job).state)).toEqual([]);
    expect(lore(pending())).toEqual(independent);
    expect(JSON.stringify(pending().areas)).not.toContain(cut.text);
    await t.showSwipe(turn);
    await t.play();
    expect(lore(t.s.headState(CHAT).state)).toEqual([]);
    await t.showSwipe(alternate);
    const warm = t.s.headState(CHAT).state;
    expect(lore(warm)).toEqual(independent);
    expect(JSON.stringify(warm.areas)).not.toContain(cut.text);
    await t.play();
    const state = t.s.headState(CHAT).state;
    const areas = [CAST_STORE_AREA, STORY_STORE_AREA];
    const common = { db: t.db, registry: registry(), worlds: () => world, areas };
    expect(t.db.query("SELECT 1 FROM snapshot WHERE kind = 'cache'").get()).not.toBeNull();
    expect(hashJson(openStore(common).user(USER).headState(CHAT).state)).toBe(hashJson(state));
    let away = 0;
    const cold = openStore({
      ...common, fingerprint: "cold-replay", workerFoldAt: 0,
      away: { path: file, run: async (brief, request) => { away++; return foldAway({ brief, job: request }, areas); } },
    });
    expect(hashJson((await cold.afar(() => cold.user(USER).headState(CHAT))).state)).toBe(hashJson(state));
    expect(away).toBeGreaterThan(0);
    await t.showSwipe(turn);
    expect(lore(t.s.headState(CHAT).state)).toEqual([]);
    expect(JSON.stringify(t.s.headState(CHAT).state.areas)).toContain(cut.text);
    expect(hashJson((await cold.afar(() => cold.user(USER).headState(CHAT))).state)).toBe(hashJson(t.s.headState(CHAT).state));
  });

  test("conflicting references to one line reject the whole batch before closing anyone", async () => {
    const { t, turn, bram, land, closes, aside } = await keeperTable();
    const before = t.record(turn).of(bram.id, "perception");
    const result = await land([cut, { line: "b", text: "No tide." }, { line: `${aside}#a`, text: "A different map." }]);
    expect(result.error).toBe(true);
    expect(t.record(turn).of(bram.id, "perception")).toEqual(before);
    expect(closes).toEqual([]);
  });

  test("an interrupted ledger delivery, lost acknowledgement and revision leave one account per witness", async () => {
    const { t, turn, bram, wren, land, ledger, hooks, seen, closes } = await keeperTable({ pair: true });
    await t.writes.run((db) => ledger.beginTurn(db, {
      user: USER, turn: turn.id, chat: CHAT, session: "s1",
      message: { text: "Continue.", id: "m0", kind: "new", whole: false, speaker: null, target: null, swipe: null, workflow: "production", feedback: null, received: 1000 },
    }));
    await t.tie(turn);
    hooks.deliver = (who) => { if (who === `character:${wren.id}`) throw new Error("interrupted delivery"); };
    expect((await land([cut])).error).toBe(true);
    expect((await ledger.read(USER, CHAT, turn.id)).landedOtherwise).toEqual([]);
    hooks.deliver = () => {};
    await land([cut, cut]);
    await land([cut]);
    for (const c of [bram, wren]) expect(t.record(turn).of(c.id, "perception").filter((p) => p.fields.landed)).toHaveLength(1);
    const latest = "The map goes back in its case.";
    await land([{ line: "a", text: latest }]);
    for (const c of [bram, wren]) {
      const view = await seen(c.name);
      expect(view).not.toContain(cut.text);
      expect(view).toContain(latest);
      expect(view).toContain("The tide turns.");
    }
    expect((await ledger.read(USER, CHAT, turn.id)).landedOtherwise.map((e) => [e.characterId, e.what]).sort()).toEqual([[bram.id, latest], [wren.id, latest]]);
    expect(closes.every((c) => c.target === turn.id)).toBe(true);
  });

  test("a player's edit while the window is loading wins over stale offsets", async () => {
    const { t, turn, bram, land, hooks, closes } = await keeperTable();
    const item = t.record(turn).of(bram.id, "perception")[0]!.id;
    hooks.read = async () => {
      hooks.read = async () => {};
      await t.write(turn, [{ character: bram.id, part: "perception", item, value: { content: "A signed receipt." } }], "player");
    };
    await land([cut]);
    expect(t.record(turn).of(bram.id, "perception").map((p) => p.fields.content)).toEqual(["A signed receipt."]);
    expect(closes).toEqual([]);
  });

  test("a later revision can restore a witnessed secret without restoring the original words", async () => {
    const { t, deliver, check } = await replayTable();
    const first = await t.play();
    await deliver(first.id, [cut]);
    const alt = await t.tie(await t.swipe(), "The map is still there.");
    const text = `A sailor keeps the map. [${cipher}]`;
    const writer = await t.play();
    expect((await deliver(writer.id, [{ line: "a", text }])).error).toBeUndefined();
    for (const picked of [first, alt, first]) {
      await t.showSwipe(picked);
      await check([text], true, true, true);
    }
  });

  test("a corrected line can remain the last cause after its companion is cut", async () => {
    const { held, land } = await keeperTable({ twice: true });
    await land([{ line: "a", text: `The map is read. [${cipher}]` }]);
    await land([{ line: "b", text: "The tide ebbs." }]);
    expect(held()).toEqual(["book:vale-book/e-7#1"]);
    await land([cut]);
    expect(held()).toEqual([]);
  });

  for (const when of ["before", "after"]) {
    test(`an independent holding established ${when} the table without a cast row survives`, async () => {
      const { t, turn, bram, seed, land } = await keeperTable({ seed: when === "before" });
      if (when === "after") await seed(turn.id);
      await land([cut]);
      expect(t.record(turn).of(bram.id, "knowledge")).toEqual([]);
      expect(readKnowledge(t.s.stateAt(turn.id).state.world).holdings.bram?.[cipher]).toMatchObject({ by: "wren", confidence: 0.96 });
    });
  }

  test("an ensemble aside keeps its audience for actual replay and additions", async () => {
    const { join, land, replay, seen, held, aside, closes, bram, confirm, turn, windows } = await keeperTable({ ensemble: true });
    await land([cut]);
    expect((await join("Wren")).error).toBeUndefined();
    await replay();
    expect(held("wren")).toEqual([]);
    windows.map.get(aside)!.members.writers = ["@character:Wren"];
    await confirm();
    expect(closes.at(-1)).toEqual({ target: turn.id, people: [`character:${bram.id}`, "ensemble:watch"] });
    await land([{ window: aside, text: "A bell sounds." }]);
    expect(await seen("Wren")).not.toMatch(/map|tide|bell/i);
    const original = await seen("Bram");
    expect(original).toContain("A bell sounds.");
    expect(original).toContain("The tide turns.");
    expect(original).not.toContain("map burns");
    expect([...closes.at(-1)!.people].sort()).toEqual([`character:${bram.id}`, "ensemble:watch"]);
  });

  test("a carried window whose lines all belong elsewhere is not an audience", async () => {
    const { windows, aside, land, closes, seen, confirm } = await keeperTable();
    windows.map.get(aside)!.conversation.forEach((line) => { line.turn = "stale"; });
    await land([{ window: aside, text: "A false alarm." }]);
    await confirm();
    expect(await seen("Bram")).not.toContain("A false alarm.");
    expect(closes).toEqual([]);
  });

  test("catch-up fragments and forgets follow the original reply, not the retained later turn", async () => {
    const { t, turn, bram, land, seed, closes, hooks, debt, release } = await keeperTable();
    await release();
    const other = await t.swipe();
    await seed(other.id);
    await t.tie(other, "A different route.");
    expect(heldSecrets(t.s.headFor(CHAT, null).state.world.packs.minds, "bram").lore).toEqual(["book:vale-book/e-7#1"]);
    await t.showSwipe(turn);
    const later = await t.play();
    expect((await land([cut], later.id, turn.id)).error).toBeUndefined();
    expect(t.record().of(bram.id, "perception").map((p) => p.fields.content)).toEqual(["[watch] referee: The tide turns.", cut.text]);
    expect(closes.at(-1)?.target).toBe(turn.id);
    expect(heldSecrets(t.s.headFor(CHAT, null).state.world.packs.minds, "bram").lore).toEqual([]);
    await t.showSwipe(other);
    expect(await debt()).toEqual({ status: "open", accounts: [] });
    expect(t.record().of(bram.id, "perception")).toEqual([]);
    expect(heldSecrets(t.s.headFor(CHAT, null).state.world.packs.minds, "bram").lore).toEqual(["book:vale-book/e-7#1"]);
    let reads = 0;
    hooks.read = async () => { reads++; };
    expect((await land([cut], later.id, turn.id)).error).toBe(true);
    expect(reads).toBe(0);
    await t.showSwipe(turn);
    expect(await debt()).toEqual({ status: "closed", accounts: [cut.text] });
    expect(t.record().of(bram.id, "perception").map((p) => p.fields.content)).toEqual(["[watch] referee: The tide turns.", cut.text]);
  });
});

describe("4.72 (b) perceive with landed (code-bound recipients, ledger closing, and Turn page 'What landed otherwise')", () => {
  test("the Keeper replaces only witnessed lines, not an independent account, earlier knowledge, private motive or offstage event", async () => {
    const t = await openTable(worldWithPeople());
    cleanups.push(() => t.db.close());
    const [bram, wren, odile] = await t.writes.run((db) => [
      addCharacter(db, USER, CHAT, "Bram", 1, "bram"),
      addCharacter(db, USER, CHAT, "Wren", 2, "wren"),
      addCharacter(db, USER, CHAT, "Odile", 3, "odile"),
    ] as const);
    const secret = "wi:vale-book:e-7:0";
    const old = await t.play([
      { character: bram.id, part: "knowledge", item: null, value: { secret, from: "archive" } },
      { character: wren.id, part: "mind", item: null, value: { kind: "want", text: "Protect the pilot." } },
      { character: wren.id, part: "perception", item: null, value: { content: "A blue sail flew last winter.", table: "play/quay" } },
    ]);
    const turn = await t.begin();
    const aside = "play/quay/aside";
    const words = "The pilot rings twice.";
    const windows = createMemoryWindows([
      makeWindow({
        name: "play/quay",
        members: { owner: "@referee", writers: [`@character:${bram.id}`, `@character:${wren.id}`, `@character:${odile.id}`], readers: [] },
        conversation: [
          { id: "l1", from: "@referee", text: words, at: 1, turn: turn.id },
          { id: "l2", from: "@referee", text: "A blue sail rises.\nThe crew cheer.", at: 3, turn: turn.id },
          { id: "l3", from: "@referee", text: "Rain falls.", at: 5, turn: turn.id },
        ],
        inside: [aside],
      }),
      makeWindow({
        name: aside,
        members: { owner: "@referee", writers: [`@character:${bram.id}`, `@character:${wren.id}`], readers: [] },
        conversation: [
          { id: "l1", from: "@referee", text: words, at: 2, turn: turn.id },
          { id: "l2", from: "@referee", text: `The pilot reveals the cipher [${secret}].`, at: 4, turn: turn.id },
        ],
      }),
    ]);
    const tools = await castTools({
      store: t.store, writes: t.writes, files: shippedTexts(), sources: t.shelf.reader, windows: windows.api,
      books: async () => "Registry. {{// Secret: The cipher key is hidden behind the chimney.}}",
    });
    await t.write(turn, [
      { character: odile.id, part: "perception", item: null, value: { content: "At the mill the water wheel broke.", moment: "offstage" } },
      { character: bram.id, part: "perception", item: null, value: { content: "A blue sail rises.\nThe crew cheer.", moment: "a dispatch from another ship" } },
    ]);
    await runTool(tools, "perceive", { table: "play/quay" }, REFEREE, turn.id);
    const before = t.record(turn);
    expect(heldSecrets(t.s.stateAt(turn.id).state.world.packs.minds, "wren").lore).toEqual(["book:vale-book/e-7#1"]);
    for (const line of ["l1", words, "“THE PILOT   RINGS TWICE.”", "pilot rings"]) {
      const refused = await runTool(tools, "perceive", { landed: [{ line, text: "A secret signal." }] }, KEEPER, turn.id);
      expect(refused.error).toBe(true);
      expect(refused.reports?.join("\n")).toContain("play/quay/aside#l1");
    }
    await runTool(tools, "perceive", { landed: [], window: "play/quay" }, KEEPER, turn.id);
    expect(t.record(turn).of(odile.id, "perception")).toEqual(before.of(odile.id, "perception"));

    // The roster changes after play. The Keeper names the original aside, not today's members.
    windows.map.get(aside)!.members.writers = [`@character:${odile.id}`];
    const result = await runTool(tools, "perceive", { landed: [
      { line: "play/quay#l2", text: "A gold sail rises." },
      { line: `${aside}#l2`, text: "The pilot remains silent." },
    ] }, KEEPER, turn.id);
    expect(result.error).toBeUndefined();
    await runTool(tools, "perceive", { landed: [{ line: `${aside}#l1`, text: "A whistle sounds." }] }, KEEPER, turn.id);
    const record = t.record(turn);
    const { layouts, dispose } = await shippedLayouts();
    cleanups.push(dispose);
    for (const c of [bram, wren, odile]) {
      const [view] = await castViews(["unprocessed-perceptions"], { store: t.store, user: USER, chat: CHAT, turn: turn.id, character: c.name, present: [], sources: t.shelf.reader, layouts, tokens: tokensOf });
      const seen = view!.text;
      expect(seen).toContain("A gold sail rises.");
      expect(seen).toContain("Rain falls.");
      expect(seen.split(words)).toHaveLength(2);
      expect(seen).not.toContain("reveals the cipher");
      expect(seen.includes("The crew cheer.")).toBe(c === bram);
      expect(seen.includes("A whistle sounds.")).toBe(c !== odile);
      expect(seen.includes("The pilot remains silent.")).toBe(c !== odile);
      expect(seen).not.toContain("A secret signal.");
    }
    expect(record.of(wren.id, "mind")).toEqual(t.record(old).of(wren.id, "mind"));
    expect(record.of(wren.id, "perception")[0]).toEqual(t.record(old).of(wren.id, "perception")[0]);
    expect(record.of(odile.id, "perception")[0]).toEqual(before.of(odile.id, "perception")[0]);
    expect(record.of(bram.id, "knowledge")).toEqual(t.record(old).of(bram.id, "knowledge"));
    expect(record.of(wren.id, "knowledge")).toEqual([]);
    const minds = t.s.stateAt(turn.id).state.world.packs.minds;
    expect(heldSecrets(minds, "bram").lore).toEqual(["book:vale-book/e-7#1"]);
    expect(heldSecrets(minds, "wren").lore).toEqual([]);
  });

  test("only a released reply's session and its own lines count, not a same-named Keeper or earlier window", async () => {
    const t = await openTable(worldWithPeople());
    cleanups.push(() => t.db.close());
    const old = await t.play();
    const turn = await t.begin();
    const bram = await t.writes.run((db) => addCharacter(db, USER, CHAT, "Bram", 1, "bram"));
    const name = "play/pier";
    const here = "He raises a lantern.";
    const past = "He reveals the map.";
    let session: string | null = null;
    const tools = await castTools({
      store: t.store, writes: t.writes, files: shippedTexts(), sources: t.shelf.reader,
      windows: {
        playSession: () => session,
        playWindows: async () => [name],
        read: async (scope) => makeWindow({
          name, members: { owner: "@referee", writers: [`@character:${bram.id}`], readers: [] },
          conversation: [
            { id: "l1", from: "@referee", text: past, at: 1, turn: old.id },
            { id: "l2", from: "@referee", text: scope.session === "reply" ? here : past, at: 2, turn: turn.id },
          ],
        }),
      },
    });
    const args = { landed: [{ line: past, text: "He shows an empty scroll." }] };
    const absent = await runTool(tools, "perceive", args, KEEPER, turn.id);
    expect(dataOf(absent)).toMatchObject({ refused: "no_reply" });
    expect(t.record(turn).of(bram.id, "perception")).toEqual([]);
    session = "reply";
    expect((await runTool(tools, "perceive", args, KEEPER, turn.id)).error).toBe(true);
    await runTool(tools, "perceive", { landed: [{ line: here, text: "He lowers the lantern." }] }, KEEPER, turn.id);
    expect(t.record(turn).of(bram.id, "perception").map((p) => p.fields.content)).toEqual(["He lowers the lantern."]);
  });

  test("an id-less line removed in full never resurfaces on another table read or as replacement metadata", async () => {
    const t = await openTable(worldWithPeople());
    cleanups.push(() => t.db.close());
    const turn = await t.begin();
    const bram = await t.writes.run((db) => addCharacter(db, USER, CHAT, "Bram", 1, "bram"));
    const name = "play/cabin";
    const draft = "The chart names a traitor.";
    const windows = createMemoryWindows([makeWindow({
      name, members: { owner: "@referee", writers: [`@character:${bram.id}`], readers: [] },
      conversation: [{ from: "@referee", text: draft, at: 5, turn: turn.id }],
    })]);
    const tools = await castTools({ store: t.store, writes: t.writes, files: shippedTexts(), sources: t.shelf.reader, windows: windows.api });
    await runTool(tools, "perceive", { table: name }, REFEREE, turn.id);
    windows.put(makeWindow({ name: "play/deck", conversation: [{ from: "@referee", text: draft, at: 7, turn: turn.id }] }));
    const ambiguous = await runTool(tools, "perceive", { landed: [{ line: draft, text: "The chart burns." }] }, KEEPER, turn.id);
    expect(ambiguous.error).toBe(true);
    expect(ambiguous.reports?.join("\n")).toContain("play/deck");
    expect(t.record(turn).of(bram.id, "perception").map((p) => p.fields.content)).toEqual([`referee: ${draft}`]);
    windows.map.delete("play/deck");
    await runTool(tools, "perceive", { landed: [{ line: draft, text: "The chart stays folded." }] }, KEEPER, turn.id);
    windows.map.get(name)!.conversation.push({ from: "@referee", text: "Wind stirs the lamp.", at: 6, turn: turn.id });
    await runTool(tools, "perceive", { table: name }, REFEREE, turn.id);
    const active = t.record(turn).of(bram.id, "perception").map((p) => p.fields);
    expect(active.map((p) => p.content)).toEqual(["The chart stays folded.", "referee: Wind stirs the lamp."]);
    expect(JSON.stringify(active)).not.toContain(draft);
  });

  test("delivers changed line strictly to that line's window members, delivers added aside item only to aside members, closes ledger items, and renders on Turn page", async () => {
    const t = await openTable(worldWithPeople());
    cleanups.push(() => t.db.close());
    const t1 = await t.begin();
    const bram = await t.writes.run((db) => addCharacter(db, USER, CHAT, "Bram", 1, "bram"));
    const wren = await t.writes.run((db) => addCharacter(db, USER, CHAT, "Wren", 2, "wren"));
    const odile = await t.writes.run((db) => addCharacter(db, USER, CHAT, "Odile", 3, "odile"));

    const windows = createMemoryWindows([
      makeWindow({
        name: "outline",
        parts: [
          {
            name: "b01",
            order: 1,
            versions: [{ version: 1, by: "author", at: 10, turn: t1.id, text: `campfire @character:${bram.id} @character:${wren.id} @character:${odile.id}\nThey argue in the taproom.` }],
          },
        ],
      }),
      makeWindow({
        name: "play/b01",
        members: { owner: "@referee", writers: [`@character:${bram.id}`, `@character:${wren.id}`, `@character:${odile.id}`], readers: [] },
        conversation: [
          { id: "l1", from: `@character:${odile.id}`, text: "The ferry leaves at midnight.", at: 20, turn: t1.id },
        ],
        inside: ["play/b01/aside"],
      }),
      makeWindow({
        name: "play/b01/aside",
        members: { owner: "@referee", writers: [`@character:${bram.id}`, `@character:${wren.id}`], readers: [] },
        conversation: [
          { id: "a1", from: `@character:${bram.id}`, text: "I never said I would stay.", at: 21, turn: t1.id },
        ],
      }),
    ]);

    const { ledger } = await openLedgerOn(t.db, t.writes, t.store, windows);
    await t.writes.run((db) =>
      ledger.beginTurn(db, {
        user: USER,
        turn: t1.id,
        chat: CHAT,
        session: "s1",
        message: { text: "Continue.", id: "m0", kind: "new", whole: false, speaker: null, target: null, swipe: null, workflow: "production", feedback: null, received: 1000 },
      }),
    );
    await ledger.onReleased({ user: USER, chat: CHAT, session: "s1", turn: t1.id }, { by: { id: "narrator-1", definition: "narrator" }, length: 120, form: "tags" }, 2000);
    await t.tie(t1, "The reply went out.");

    // All three people start with open `landed` owed items.
    const beforeLedger = await ledger.read(USER, CHAT, t1.id);
    expect(beforeLedger.owed.find((o) => o.item === `landed:character:${bram.id}`)?.status).toBe("open");
    expect(beforeLedger.owed.find((o) => o.item === `landed:character:${wren.id}`)?.status).toBe("open");
    expect(beforeLedger.owed.find((o) => o.item === `landed:character:${odile.id}`)?.status).toBe("open");

    const tools = await castTools({
      store: t.store,
      writes: t.writes,
      files: shippedTexts(),
      sources: t.shelf.reader,
      windows: windows.api,
      ledger: {
        recordLanded: (db, user, turn, entry) => ledger.recordLanded(db, user, turn, entry),
        closeLanded: (db, user, chat, people, targetTurn, closer) => ledger.closeLanded(db, user, chat, people, targetTurn, closer),
      },
    });

    // 1. Changed line from aside (`play/b01/aside`) — even if caller also sends `window: "play/b01"`, code binds recipients strictly from the line's own window (Bram & Wren ONLY!).
    const rLand = await runTool(
      tools,
      "perceive",
      {
        landed: [
          { line: "I never said I would stay.", window: "play/b01", text: 'What you said came out quieter: "I never said I\'d stay." She heard it.' },
          { window: "play/b01/aside", text: "A loose board creaked beneath Bram's boot." },
        ],
      },
      KEEPER,
      t1.id,
      "run-keeper-1",
    );
    expect(rLand.error).toBeUndefined();
    const landOut = texts(rLand).join("\n");
    expect(landOut).toContain("Operation 1 (landed): told to Bram, Wren, in place of the line as played. Nobody else receives it.");
    expect(landOut).toContain("Operation 2 (landed): told to Bram, Wren, as something of play/b01/aside. Nobody else receives it.");

    // Bram & Wren each got both landed perceptions; Odile got ZERO!
    const recAfter = t.record(t1);
    expect(recAfter.of(bram.id, "perception")).toHaveLength(2);
    expect(recAfter.of(wren.id, "perception")).toHaveLength(2);
    expect(recAfter.of(odile.id, "perception")).toHaveLength(0);
    expect(recAfter.of(bram.id, "perception")[0]!.fields.replaces_line).toBe("a1");

    // Ledger closed `landed` for Bram & Wren, while Odile stays open until told (or confirmed).
    const midLedger = await ledger.read(USER, CHAT, t1.id);
    expect(midLedger.owed.find((o) => o.item === `landed:character:${bram.id}`)?.status).toBe("closed");
    expect(midLedger.owed.find((o) => o.item === `landed:character:${wren.id}`)?.status).toBe("closed");
    expect(midLedger.owed.find((o) => o.item === `landed:character:${odile.id}`)?.status).toBe("open");

    // Solo person asked alone (`window: "Odile"`) reaches ONLY Odile and closes Odile's `landed` item.
    const rSolo = await runTool(
      tools,
      "perceive",
      { landed: [{ window: "Odile", text: "You noticed the ferry bell had already rung once." }] },
      KEEPER,
      t1.id,
      "run-keeper-2",
    );
    expect(rSolo.error).toBeUndefined();
    expect(texts(rSolo).join("\n")).toContain("Operation 1 (landed): told to Odile, as something of Odile. Nobody else receives it.");
    expect(t.record(t1).of(odile.id, "perception")).toHaveLength(1);

    const finalLedger = await ledger.read(USER, CHAT, t1.id);
    expect(finalLedger.owed.find((o) => o.item === `landed:character:${odile.id}`)?.status).toBe("closed");
    expect(finalLedger.landedOtherwise.some((x) => x.who === "Bram" && x.what.includes("came out quieter"))).toBe(true);
    expect(finalLedger.landedOtherwise.some((x) => x.who === "Odile" && x.what.includes("ferry bell"))).toBe(true);

    // Turn page renders "What landed otherwise" with exact §5.2 line `{who} was told: {what}`.
    const rendered = vnodeText(expand(h(LedgerTurnView, { ledger: finalLedger, now: 3000, onBack() {} })));
    expect(rendered).toContain("What landed otherwise");
    expect(rendered).toContain('Bram was told: What you said came out quieter: "I never said I\'d stay." She heard it.');
    expect(rendered).toContain("Odile was told: You noticed the ferry bell had already rung once.");

    // Error lines for missing line & missing window.
    const rBad = await runTool(tools, "perceive", { landed: [{ line: "No such line ever said.", text: "ignored" }] }, KEEPER, t1.id);
    expect(rBad.error).toBe(true);
    expect([...texts(rBad), ...(rBad.reports ?? [])].join("\n")).toContain("no line said in this turn's play reads so");

    const rBadWin = await runTool(tools, "perceive", { landed: [{ window: "play/nonexistent", text: "ignored" }] }, KEEPER, t1.id);
    expect(rBadWin.error).toBe(true);
    expect([...texts(rBadWin), ...(rBadWin.reports ?? [])].join("\n")).toContain("there is no window play/nonexistent in this turn's play");
  });
});

// ---------------------------------------------------------------- (c) cast:beat(<beat>)

describe("4.72 (c) cast:beat(<beat>) view laid by cast-beat.md", () => {
  test("renders mind, relationships, carried, and perceived-since ONLY for people named in beat b02 plus uncast names, and refuses played persons", async () => {
    const t = await openTable(worldWithPeople());
    cleanups.push(() => t.db.close());
    const t1 = await t.begin();
    const bram = await t.writes.run((db) => addCharacter(db, USER, CHAT, "Bram", 1, "bram"));
    const wren = await t.writes.run((db) => addCharacter(db, USER, CHAT, "Wren", 2, "wren"));
    const odile = await t.writes.run((db) => addCharacter(db, USER, CHAT, "Odile", 3, "odile"));

    await t.write(t1, [
      { character: bram.id, part: "casting", item: `casting:${bram.id}`, value: { as: "principal" } },
      { character: wren.id, part: "casting", item: `casting:${wren.id}`, value: { as: "principal" } },
      { character: odile.id, part: "casting", item: `casting:${odile.id}`, value: { as: "principal" } },
      // Bram's mind (one entry about Wren, one about Odile).
      { character: bram.id, part: "mind", item: null, value: { kind: "want", text: "Keep Wren away from the customs boat.", about: ["Wren"], because: "The dock watch is searching couriers." } },
      { character: bram.id, part: "mind", item: null, value: { kind: "plan", text: "Pay Odile back for the salt.", about: ["Odile"], because: "A debt unpaid sours the pier." } },
      // Bram's relationships toward Wren AND Odile (only Wren should show inside b02!).
      { character: bram.id, part: "relationship", item: `rel:${bram.id}:wren`, value: { with: "Wren", text: "Wary ally from the old harbor.", trust: 40 } },
      { character: bram.id, part: "relationship", item: `rel:${bram.id}:odile`, value: { with: "Odile", text: "Shrewd bargainer.", trust: 10 } },
      // Bram's untaken perception.
      { character: bram.id, part: "perception", item: null, value: { of: t1.id, moment: "pier", reach: "whole", content: "Bram spotted a lantern bobbing on the jetty." } },
      // Wren's mind.
      { character: wren.id, part: "mind", item: null, value: { kind: "feeling", text: "Cold and impatient to cross before tide turns." } },
      // Odile's mind (Odile is NOT in b02 and must NEVER appear in cast:beat(b02)).
      { character: odile.id, part: "mind", item: null, value: { kind: "hiding", text: "ODILE_PRIVATE_SECRET_THOUGHT" } },
    ]);

    const windows = createMemoryWindows([
      makeWindow({
        name: "outline",
        parts: [
          { name: "b01", order: 1, versions: [{ version: 1, by: "author", at: 1, turn: t1.id, text: `told @character:${odile.id}\nOdile waits on the pier.` }] },
          { name: "b02", order: 2, versions: [{ version: 1, by: "author", at: 2, turn: t1.id, text: `told @character:${bram.id} @character:${wren.id} @character:Ferryman\nBram and Wren bargain with the Ferryman.` }] },
          { name: "b03", order: 3, versions: [{ version: 1, by: "author", at: 3, turn: t1.id, text: "ruled\nThe tide rises." }] },
        ],
      }),
    ]);

    const { files, log } = await openLedgerOn(t.db, t.writes, t.store, windows);
    const scope: Scope = { user: USER, chat: CHAT, session: "s1", turn: t1.id };
    const guidance = loadGuidance(files, scope);

    const rendered = await renderCastBeat(
      { store: t.store, files, sources: t.shelf.reader, windows: () => windows.api, log },
      scope,
      COWRITER_HELPER,
      "b02",
      { task: "Settle b02" },
      guidance,
    );
    expect(rendered).not.toBeNull();
    // Includes Bram & Wren with mind, relationships (to Wren), carried (toward Wren), and perceived-since!
    expect(rendered!).toContain("### The people of b02");
    expect(rendered!).toContain("#### Bram (principal)");
    expect(rendered!).toContain("#### Wren (principal)");
    expect(rendered!).toContain("The dock watch is searching couriers.");
    expect(rendered!).toContain("Wary ally from the old harbor.");
    expect(rendered!).toContain("Bram spotted a lantern bobbing on the jetty.");
    expect(rendered!).toContain("Cold and impatient to cross before tide turns.");
    // Uncast person named by key is listed under uncast.
    expect(rendered!).toContain("In the beat with no record of their own: Ferryman.");
    // Odile is NOT in b02 — neither Odile's section nor Bram's Odile-only relationship/carried appears!
    expect(rendered!).not.toContain("#### Odile");
    expect(rendered!).not.toContain("ODILE_PRIVATE_SECRET_THOUGHT");
    expect(rendered!).not.toContain("Shrewd bargainer.");
    expect(rendered!).not.toContain("Toward Odile:");

    // Bare `cast:beat` infers b02 from `moment.task`.
    const inferred = await renderCastBeat(
      { store: t.store, files, sources: t.shelf.reader, windows: () => windows.api, log },
      scope,
      COWRITER_HELPER,
      undefined,
      { task: "Settle beat b02 now" },
      guidance,
    );
    expect(inferred).toContain("### The people of b02");
    expect(inferred).toContain("#### Bram (principal)");

    // Empty beat renders `none` line.
    const emptyBeat = await renderCastBeat(
      { store: t.store, files, sources: t.shelf.reader, windows: () => windows.api, log },
      scope,
      COWRITER_HELPER,
      "b03",
      { task: "Settle b03" },
      guidance,
    );
    expect(emptyBeat).toContain("Nobody the cast holds is in this beat.");

    // Played-person session NEVER receives `cast:beat`.
    const refused = await renderCastBeat(
      { store: t.store, files, sources: t.shelf.reader, windows: () => windows.api, log },
      scope,
      { id: "bram-1", definition: "character", plays: bram.id },
      "b02",
      { task: "b02" },
      guidance,
    );
    expect(refused).toBeNull();
  });
});

// ---------------------------------------------------------------- (d) replaced_later across world, story, cast + ledger

describe("4.72 (d) writes overwriting a later turn emit replaced_later, apply without refusing, and record on ledger / Turn page", () => {
  test("world_apply, story_record, cast_update, and mind_set tagged to turn 1 over values set by turn 2 emit replaced_later and appear on Turn page", async () => {
    const t = await openTable(worldWithPeople());
    cleanups.push(() => t.db.close());
    const windows = createMemoryWindows();
    const { ledger } = await openLedgerOn(t.db, t.writes, t.store, windows);

    // Turn 1: create Bram & baseline records, then tie Turn 1.
    const t1 = await t.begin();
    const bram = await t.writes.run((db) => addCharacter(db, USER, CHAT, "Bram", 1, "bram"));
    await t.writes.run((db) =>
      ledger.beginTurn(db, {
        user: USER,
        turn: t1.id,
        chat: CHAT,
        session: "s1",
        message: { text: "Turn 1", id: "m0", kind: "new", whole: false, speaker: null, target: null, swipe: null, workflow: "scene", feedback: null, received: 1000 },
      }),
    );

    const engineDeps: EngineDeps = {
      store: t.s,
      env: t.store.envOf(USER),
      writes: t.writes,
      files: shippedTexts(),
      search: { search: () => [] },
      ...PORTS,
      recordOverwrittenLater: (user, turn, entry) => ledger.recordOverwrittenLater(user, turn, entry),
    };
    const storyDeps: StoryDeps = {
      store: t.store,
      writes: t.writes,
      files: shippedTexts(),
      overlay: () => null,
      recordOverwrittenLater: (user, turn, entry) => ledger.recordOverwrittenLater(user, turn, entry),
    };
    const castDeps: CastDeps = {
      store: t.store,
      writes: t.writes,
      files: shippedTexts(),
      sources: t.shelf.reader,
      ledger: {
        recordOverwrittenLater: (user, turn, entry) => ledger.recordOverwrittenLater(user, turn, entry),
      },
    };
    const eTools = await engineTools(engineDeps);
    const sTools = await storyTools(storyDeps);
    const cTools = await castTools(castDeps);

    // Seed baseline items in Turn 1 so Turn 1 and Turn 2 share the same ids.
    await runTool(sTools, "story_record", { operations: [{ op: "premise", tone: "quiet" }] }, KEEPER, t1.id);
    await runTool(cTools, "cast_update", { operations: [{ op: "away", who: "Bram", intention: "mend nets" }] }, KEEPER, t1.id);
    const seedMind = await runTool(cTools, "mind_set", { entries: [{ kind: "plan", text: "Check the quay." }] }, { id: "bram-1", definition: "character", plays: bram.id }, t1.id);
    expect(seedMind.error).toBeUndefined();
    const mindId = t.record(t1).of(bram.id, "mind")[0]!.id;
    await t.tie(t1, "Turn 1 reply.");

    // Turn 2: updates world mood, story premise tone, cast away intention, and Bram's mind entry.
    const t2 = await t.begin();
    const w2 = await runTool(eTools, "world_apply", { operations: [{ op: "set", at: "Bram", key: "mood", value: "furious" }] }, CLERK, t2.id);
    expect(w2.error).toBeUndefined();
    const s2 = await runTool(sTools, "story_record", { operations: [{ op: "premise", tone: "grim" }] }, KEEPER, t2.id);
    expect(s2.error).toBeUndefined();
    const c2 = await runTool(cTools, "cast_update", { operations: [{ op: "away", who: "Bram", intention: "flee north" }] }, KEEPER, t2.id);
    expect(c2.error).toBeUndefined();
    const m2 = await runTool(cTools, "mind_set", { entries: [{ id: mindId, text: "Trust no one." }] }, { id: "bram-1", definition: "character", plays: bram.id }, t2.id);
    expect(m2.error).toBeUndefined();
    await t.tie(t2, "Turn 2 reply.");

    // Late writes tagged to Turn 1 overwrite what Turn 2 set: NONE refused, ALL emit `replaced_later`, ALL recorded on Turn 1's ledger!
    const wLate = await runTool(eTools, "world_apply", { operations: [{ op: "set", at: "Bram", key: "mood", value: "calm" }] }, CLERK, t1.id);
    expect(wLate.error).toBeUndefined();
    expect(texts(wLate).join("\n")).toContain(`this wrote over what turn ${t2.id} had set`);
    expect(texts(wLate).join("\n")).toContain("furious");
    expect(t.s.stateAt(t1.id).state.world.entities["bram"]?.fields.mood).toBe("calm");

    const sLate = await runTool(sTools, "story_record", { operations: [{ op: "premise", tone: "hopeful" }] }, KEEPER, t1.id);
    expect(sLate.error).toBeUndefined();
    expect(texts(sLate).join("\n")).toContain(`this wrote over what turn ${t2.id} had set`);
    expect(texts(sLate).join("\n")).toContain("grim");

    const cLate = await runTool(cTools, "cast_update", { operations: [{ op: "away", who: "Bram", intention: "stay put" }] }, KEEPER, t1.id);
    expect(cLate.error).toBeUndefined();
    expect(texts(cLate).join("\n")).toContain(`this wrote over what turn ${t2.id} had set`);
    expect(texts(cLate).join("\n")).toContain("flee north");

    const mLate = await runTool(cTools, "mind_set", { entries: [{ id: mindId, text: "Wait and see." }] }, { id: "bram-1", definition: "character", plays: bram.id }, t1.id);
    expect(mLate.error).toBeUndefined();
    expect(texts(mLate).join("\n")).toContain(`this wrote over what turn ${t2.id} had set`);
    expect(texts(mLate).join("\n")).toContain("Trust no one.");

    // Ledger & Turn page show all four overwrites under "Written over a later turn"!
    const t1Ledger = await ledger.read(USER, CHAT, t1.id);
    expect(t1Ledger.overwrittenLater).toHaveLength(4);
    expect(t1Ledger.overwrittenLater.every((o) => o.turn === t2.id)).toBe(true);

    const rendered = vnodeText(expand(h(LedgerTurnView, { ledger: t1Ledger, now: 5000, onBack() {} })));
    expect(rendered).toContain("Written over a later turn");
    expect(rendered).toContain(`wrote over what turn ${t2.id} had set: Bram's mood (was: furious)`);
    expect(rendered).toContain(`wrote over what turn ${t2.id} had set: premise premise (tone) (was: grim)`);
    expect(rendered).toContain(`wrote over what turn ${t2.id} had set: Bram's away (intention) (was: flee north)`);
    expect(rendered).toContain(`wrote over what turn ${t2.id} had set: Bram's mind (text) (was: Trust no one.)`);
  });
});

// ---------------------------------------------------------------- (e) weighty table profile (`for.table.weightyProfile`)

describe("4.72 (e) weighty table profile (for.table.weightyProfile)", () => {
  test("waking a played-person session (character and ensemble) through a weighty: true table window runs on for.table.weightyProfile", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rpe-472-weighty-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const write = (rel: string, content: string): void => {
      const full = join(dir, "files", rel);
      mkdirSync(join(full, ".."), { recursive: true });
      writeFileSync(full, content, "utf8");
    };
    mkdirSync(join(dir, "files", "defaults", ".prompts"), { recursive: true });
    copyFileSync(join(SHIPPED_GUIDANCE, ".prompts", "reply-contract.md"), join(dir, "files", "defaults", ".prompts", "reply-contract.md"));
    mkdirSync(join(dir, "files", "chats", "hero", CHAT), { recursive: true });
    mkdirSync(join(dir, "host", "chats", CHAT), { recursive: true });
    writeFileSync(join(dir, "host", "chats", CHAT, "chat.json"), JSON.stringify({ character: "hero" }));

    // Profiles: `quiet` (minimal effort, model quiet-model) vs `night` (xhigh effort, model night-model for weighty tables).
    write(".profiles/quiet/profile.yml", "name: quiet\n");
    write(".profiles/quiet/_all/config.yml", 'model: "quiet-model"\neffort: "minimal"\n');
    write(".profiles/night/profile.yml", "name: night\n");
    write(".profiles/night/_all/config.yml", 'model: "night-model"\neffort: "xhigh"\n');

    // Definitions: referee lead + standing character & ensemble with `for.table.weightyProfile: "night"`.
    write(
      ".agents/referee.md",
      "---\nname: referee\ndescription: Fixture referee.\nstanding: true\ntools:\n  - say\n  - window\n---\nFixture referee.\n",
    );
    write(".agents/character/agent.yml", "name: character\ndescription: Fixture character.\nstanding: true\n");
    write(".agents/character/config.yml", 'for:\n  table:\n    profile: "quiet"\n    weightyProfile: "night"\n');
    write(".agents/character/system-prompt.md", "Fixture character: you are {{plays}}.\n");
    write(".agents/ensemble/agent.yml", "name: ensemble\ndescription: Fixture ensemble.\nstanding: true\n");
    write(".agents/ensemble/config.yml", 'for:\n  table:\n    profile: "quiet"\n    weightyProfile: "night"\n');
    write(".agents/ensemble/system-prompt.md", "Fixture ensemble: you play {{plays}}.\n");

    const asked: Record<"referee" | "bram" | "watch", RecordedRequest[]> = { referee: [], bram: [], watch: [] };
    const call = (name: string, args: JsonObject, id: string): Answer => ({
      pieces: [{ call: name, args, id }],
      end: "toolUse",
    });
    const words = (text: string): Answer => ({ pieces: [{ text }], end: "stop" });
    const reply = (text: string): Answer => words(`<intent>Done.</intent><reply>${text}</reply>`);

    const queues: Record<"referee" | "bram" | "watch", Answer[]> = {
      referee: [
        call("window", { make: { name: "play/plain", life: "turn", members: [{ who: "@character:Bram", as: "writer" }, { who: "@ensemble:the-watch", as: "writer" }] } }, "w1"),
        call("window", { make: { name: "play/heavy", life: "turn", weighty: true, members: [{ who: "@character:Bram", as: "writer" }, { who: "@ensemble:the-watch", as: "writer" }] } }, "w2"),
        call("say", { to: "play/plain", text: "Routine check at the pier.", for: "table", hear: ["@character:Bram"], wait: true }, "s1"),
        call("say", { to: "play/heavy", text: "A reckoning at the pier.", for: "table", hear: ["@character:Bram"], wait: true }, "s2"),
        call("say", { to: "play/plain", text: "Routine watch round.", for: "table", hear: ["@ensemble:the-watch"], wait: true }, "s3"),
        call("say", { to: "play/heavy", text: "The watch draws steel.", for: "table", hear: ["@ensemble:the-watch"], wait: true }, "s4"),
        reply("All four table wakes completed."),
      ],
      bram: [words("Bram nods calmly."), words("Bram holds his ground.")],
      watch: [words("The watch checks the lanterns."), words("The watch bars the gate.")],
    };

    const msgText = (m: RecordedRequest["messages"][number]): string =>
      typeof m.content === "string"
        ? m.content
        : Array.isArray(m.content)
          ? m.content.map((p) => ("text" in p && typeof p.text === "string" ? p.text : "")).join("\n")
          : "";
    const dispatch: Answer = (req) => {
      const allText = req.messages.map(msgText).join("\n");
      const bucket: "referee" | "bram" | "watch" = allText.includes("Fixture character:")
        ? "bram"
        : allText.includes("Fixture ensemble:")
          ? "watch"
          : "referee";
      asked[bucket].push(req);
      const next = queues[bucket].shift();
      return typeof next === "function" ? next(req) : (next ?? { pieces: [{ text: "Done." }], end: "stop" });
    };
    const model = scriptedModel(Array.from({ length: 20 }, () => dispatch));
    const listed = rigModels([model]);
    const choices: Array<{ model?: string | null; effort?: string }> = [];

    const host = await createFolderHost({ dir, user: USER });
    cleanups.push(() => host.close());
    let settledResolve: (() => void) | null = null;
    const settled = new Promise<void>((resolve) => {
      settledResolve = resolve;
    });
    const harness = createHarness(
      {
        ...host,
        names: {
          agent: () => ({}),
          played: async (_scope, _plays, def) => {
            if (def === "ensemble") return { id: "the-watch", name: "The Watch" };
            return { id: "c-bram", name: "Bram" };
          },
        },
        trace: {
          event: (r) => {
            if (r.event.kind === "turn_settled" && r.event.turn === "t1") settledResolve?.();
          },
          delta() {},
          flush: async () => {},
        },
        log: { debug() {}, info() {}, warn() {}, error() {} },
      },
      {
        models: {
          models: () => listed,
          agentModel: async (choice) => {
            choices.push({ model: choice.model, effort: choice.effort });
            return model.agentModel(choice.effort === undefined || choice.effort === "inherit" || choice.effort === "auto" ? "off" : choice.effort);
          },
        },
      },
    );
    cleanups.push(() => harness.close());

    const outcome = await harness.answer(
      {
        scope: { user: USER, chat: CHAT, session: "s1", turn: "t1" },
        kind: "new",
        lead: "referee",
        prompt: [{ role: "user", content: "Begin the weighty table check." }],
        briefing: [],
        carry: "continuing",
        since: [],
      },
      {
        progress() {},
        content() {},
        finish() {},
        error() {},
      },
      new AbortController().signal,
    );
    expect(outcome).toMatchObject({ status: "released" });
    await settled;

    // Character session: plain table -> quiet (`minimal`); weighty table -> night (`xhigh`)!
    expect(asked.bram).toHaveLength(2);
    expect(asked.bram[0]!.options.reasoning).toBe("minimal");
    expect(asked.bram[1]!.options.reasoning).toBe("xhigh");

    // Ensemble session: plain table -> quiet (`minimal`); weighty table -> night (`xhigh`)!
    expect(asked.watch).toHaveLength(2);
    expect(asked.watch[0]!.options.reasoning).toBe("minimal");
    expect(asked.watch[1]!.options.reasoning).toBe("xhigh");

    // And the model choices asked of the model layer switched from quiet-model to night-model on weighty wakes!
    expect(choices.filter((c) => c.model === "quiet-model" && c.effort === "minimal")).toHaveLength(2);
    expect(choices.filter((c) => c.model === "night-model" && c.effort === "xhigh")).toHaveLength(2);
  });
});
