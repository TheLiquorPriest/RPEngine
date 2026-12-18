// Realities in the engine's tools and the world state (plan §6.6): every tool takes `reality`; `realities`, `reality_open` and `travel`;
// the world state names the scene's reality only where the chat holds more than one; a character's agent reaches only the realities its
// character stands in. Every world, place and person here is invented.

import { afterEach, describe, expect, test } from "bun:test";
import type { HostTool, ToolCtx, ToolResult } from "../../src/shared/host-contracts";
import type { JsonObject } from "rp-harness/contracts";
import { WriteQueue } from "../../src/app/database";
import { hashJson } from "../../src/shared/hash";
import { isRecord } from "../../src/shared/json";
import type { WorldDoc } from "../../src/shared/world";
import { AWAY_FIELD } from "../../src/engine/scope";
import { PLACE_STORE_AREA } from "../../src/places/fold";
import { QUEST_STORE_AREA } from "../../src/quests";
import { STORY_STORE_AREA } from "../../src/story/fold";
import { inReality } from "../../src/store/realities";
import { openStore, type UserStore } from "../../src/store/store";
import type { StoreState, TurnRow } from "../../src/store/types";
import { worldState } from "../../src/store/world-state";
import { type EngineDeps, engineTools, shippedTexts, stateScan } from "../../src/iface/index";
import { openTestPgDb } from "../helpers/pg-test";
import { inventedWorld, POV, registry, SHIPPED_LAYOUT } from "../store/fixtures";
import { dataOf, PORTS, texts, wordsFromFiles } from "./rig";

/** Another stored world: the same places, with neither Wren nor anything of hers; its people have a glow the Hollow Vale's lack. */
function mirrorWorld(): WorldDoc {
  const w = inventedWorld();
  const hers = new Set([POV, "satchel", "purse", "acct_wren", "knife", "cloak"]);
  const kinds = { character: { id: "character", label: "Character", extends: "person", fields: { glow: { type: "number" as const, default: 0 } } } };
  return { ...w, id: "world-mirror", name: "The Mirror Vale", pov: "bram", tracks: {}, kinds, entities: Object.fromEntries(Object.entries(w.entities).filter(([id]) => !hers.has(id))) };
}

/** The Mirror Vale with a Wren of its own, another woman than the Hollow Vale's who shares her name. */
function mirrorWithWren(): WorldDoc {
  const w = mirrorWorld();
  return { ...w, id: "world-mirror-wren", name: "The Mirror Vale of Wrens", entities: { ...w.entities, wren_other: { id: "wren_other", kind: "character", name: "Wren", tier: "principal", fields: { place: "cellar" }, relations: [] } } };
}

/** The Mirror Vale where a stranger, Hale, goes by the id wren_here. */
function mirrorWithStranger(): WorldDoc {
  const w = mirrorWorld();
  return { ...w, id: "world-mirror-hale", name: "The Mirror Vale of Hale", entities: { ...w.entities, wren_here: { id: "wren_here", kind: "character", name: "Hale", tier: "principal", fields: { place: "cellar" }, relations: [] } } };
}

/** A world that defines no kind of its own: no character can go there. */
function barrenWorld(): WorldDoc {
  return { ...mirrorWorld(), id: "world-barren", name: "The Barren Vale", kinds: {} };
}

const SOURCE = { from: "prose", message: "m-0001" };
const GM = { id: "gm-1", definition: "gm", parent: "author-1" };

interface Table {
  s: UserStore;
  turn: TurnRow;
  call(name: string, args: JsonObject, agent?: ToolCtx["agent"]): Promise<ToolResult>;
  state(): Promise<StoreState>;
}

const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

/** The cast's binding of a character to the world's person: the Hollow Vale's Wren is the cast's Wren. */
const BOUND: NonNullable<EngineDeps["person"]> = (_scope, plays) => (plays === "Wren" ? POV : null);

/** A chat of the Hollow Vale at its first turn, with the Mirror Vale, its Vale of Wrens and the Barren Vale stored beside it; calls numbered from one. */
async function table(person: EngineDeps["person"] = BOUND): Promise<Table> {
  const docs = [inventedWorld(), mirrorWorld(), barrenWorld(), mirrorWithWren(), mirrorWithStranger()];
  const byRevision = new Map(docs.map((d) => [hashJson(d), d]));
  const pg = await openTestPgDb();
  const { db } = pg;
  const store = openStore({ db, registry: registry(), worlds: (r: string) => byRevision.get(r), areas: [STORY_STORE_AREA, QUEST_STORE_AREA, PLACE_STORE_AREA] });
  const writes = new WriteQueue(db, 10);
  closers.push(async () => {
    await writes.close();
    store.close();
    await pg.close();
  });
  const s = store.user("user-a");
  const main = docs[0] as WorldDoc;
  await writes.run(() => s.createChat({ id: "chat-a", world: main.id, revision: hashJson(main) }));
  const turn = await writes.run(() => s.beginTurn({ chat: "chat-a", kind: "new" }));
  const stored = docs.slice(1).map((d) => ({ id: d.id, name: d.name, head: hashJson(d), loreBookId: null, revisions: [hashJson(d)] }));
  const worlds = { list: async () => stored } as unknown as EngineDeps["worlds"];
  const deps: EngineDeps = { store: s, env: store.env, writes, files: shippedTexts(), search: stateScan, ...PORTS, worlds, ...(person !== undefined ? { person } : {}) };
  let calls = 0;
  const tools = new Map<string, HostTool>((await engineTools(deps)).map((t) => [t.name, t]));
  const call = async (name: string, args: JsonObject, agent: ToolCtx["agent"] = GM): Promise<ToolResult> => {
    const tool = tools.get(name);
    if (tool === undefined) throw new Error(`no tool ${name}`);
    return tool.run(args, { scope: { user: "user-a", chat: "chat-a", session: "s-1", turn: turn.id }, agent, run: "run-1", callId: `call-${++calls}`, signal: new AbortController().signal, right: "yes", onUpdate: () => undefined });
  };
  return { s, turn, call, state: async () => (await s.stateAt(turn.id)).state };
}

/** The world state's layout as it stood before realities: the shipped one without the part that names the scene's reality. */
const LAYOUT_BEFORE = SHIPPED_LAYOUT.replace(/\{\{#reality\}\}[\s\S]*?\{\{\/reality\}\}\n/, "");

const said = (r: ToolResult): string => texts(r).join("\n");

describe("a chat of one reality", () => {
  test("is handed the world state it was handed before, word for word, and every tool answers as before", async () => {
    const t = await table();
    expect(LAYOUT_BEFORE).not.toBe(SHIPPED_LAYOUT);
    const now = await worldState(t.s, { chat: "chat-a", turn: t.turn.id, layout: SHIPPED_LAYOUT, charsPerToken: 4 });
    const before = await worldState(t.s, { chat: "chat-a", turn: t.turn.id, layout: LAYOUT_BEFORE, charsPerToken: 4 });
    expect(now.reality).toBeUndefined();
    expect(now.text).toBe(before.text);
    // A call that names the one reality reads what a call that names none reads.
    const plain = await t.call("world_query", { at: "bram" });
    expect(texts(await t.call("world_query", { at: "bram", reality: "r1" }))).toEqual(texts(plain));
    expect(dataOf(await t.call("realities", {}))).toEqual({ realities: [expect.objectContaining({ id: "r1", name: "The Hollow Vale", world: { id: "world-thornbury", name: "The Hollow Vale" }, scene: true })] });
  });

  test("a write that names no reality, and one that names r1, record the same change rows and give the same answer, data and words", async () => {
    const write = async (reality?: string): Promise<{ rows: unknown[]; answer: string[]; data: JsonObject }> => {
      const t = await table();
      const ops: JsonObject[] = [
        { op: "set", at: "bram", key: "mood", value: "wary", source: SOURCE },
        { op: "move", who: "Tam", to: "The Cellar", source: SOURCE },
      ];
      const r = await t.call("world_apply", { operations: ops, ...(reality !== undefined ? { reality } : {}) });
      expect(r.error).toBeUndefined();
      // The turn's id and each row's time are a run's own; nothing else may differ.
      const rows = (await t.s.changes(t.turn.id)).map(({ turn: _turn, created: _created, ...row }) => row);
      const answer = texts(r).map((x) => x.replaceAll(t.turn.id, "<turn>"));
      return { rows, answer, data: dataOf(r) };
    };
    const base = await write();
    const named = await write("r1");
    expect(base.rows.length).toBeGreaterThan(0);
    expect(named.rows).toEqual(base.rows);
    expect(named.data).toEqual(base.data);
    expect(named.answer).toEqual(base.answer);
  });

  test("a reality that is not there is answered with those there are, and nothing is read", async () => {
    const t = await table();
    const r = await t.call("world_query", { at: "bram", reality: "Nowhere" });
    expect(r.error).toBe(true);
    expect(said(r)).toContain("There is no reality Nowhere in this chat that this call can reach. There are: The Hollow Vale [r1].");
    wordsFromFiles(r);
  });
});

describe("realities in the tools", () => {
  test("a reality opened from a stored world, a person travelled there, and each tool reads and writes the reality it names", async () => {
    const t = await table();
    const opened = await t.call("reality_open", { name: "Through the door", world: "The Mirror Vale", source: SOURCE });
    wordsFromFiles(opened);
    expect(said(opened)).toContain("Through the door [r2] is open, as the world The Mirror Vale [world-mirror] starts");
    expect(dataOf(opened).reality).toMatchObject({ id: "r2", name: "Through the door" });
    const listed = dataOf(await t.call("realities", {})).realities as JsonObject[];
    expect(listed.map((x) => [x.id, x.scene ?? false])).toEqual([
      ["r1", true],
      ["r2", false],
    ]);
    expect(listed[1]).toMatchObject({ world: { id: "world-mirror", name: "The Mirror Vale" }, opened: { turn: t.turn.id } });

    const went = await t.call("travel", { who: "Wren", to: "Through the door", at: "Market Square", source: SOURCE });
    wordsFromFiles(went);
    expect(went.error).toBeUndefined();
    expect(said(went)).toContain("Wren [wren] went from The Hollow Vale [r1] to Through the door [r2], arriving at Market Square [market_square]");
    const state = await t.state();
    expect(state.world.entities[POV]?.fields[AWAY_FIELD]).toBe("r2");
    expect(inReality(state, "r2")?.world.entities[POV]?.fields.place).toBe("market_square");
    // She is read where the call names, and is not there to be found where she left.
    expect(said(await t.call("world_query", { at: "wren", reality: "r2" }))).toContain("Wren [wren]");
    expect((await t.call("world_query", { at: "wren" })).error).toBe(true);

    // A write that names the reality is recorded there, and only there.
    const set = await t.call("world_apply", { operations: [{ op: "set", at: "bram", key: "mood", value: "wary", source: SOURCE }], reality: "Through the door" });
    expect(set.error).toBeUndefined();
    const after = await t.state();
    expect(inReality(after, "r2")?.world.entities.bram?.fields.mood).toBe("wary");
    expect(after.world.entities.bram?.fields.mood).toBeUndefined();
    expect((await t.s.changes(t.turn.id)).at(-1)?.reality).toBe("r2");
  });

  test("travel to a world that does not define a traveller's kind is refused with the kinds, and nothing is recorded", async () => {
    const t = await table();
    await t.call("reality_open", { name: "The empty side", world: "world-barren", source: SOURCE });
    const before = (await t.s.changes(t.turn.id)).length;
    const r = await t.call("travel", { who: "bram", to: "The empty side", at: "market_square", source: SOURCE });
    expect(r.error).toBe(true);
    expect(said(r)).toContain("the world of The empty side [r2] defines no kind character");
    wordsFromFiles(r);
    expect((await t.s.changes(t.turn.id)).length).toBe(before);
  });

  test("an opening with scene: true moves the scene, and the world state then names the reality it is in", async () => {
    const t = await table();
    const r = await t.call("reality_open", { name: "Through the door", world: "The Mirror Vale", scene: true, source: SOURCE });
    expect(said(r)).toContain("The scene is in it now.");
    // One act: the opening and the scene's move are one change, recorded in one write.
    expect((await t.s.changes(t.turn.id)).map((c) => [c.op, c.applied, isRecord(c.value) ? c.value.scene : undefined])).toEqual([["store.reality.open", true, true]]);
    expect((await t.state()).reality?.id).toBe("r2");
    const block = await worldState(t.s, { chat: "chat-a", turn: t.turn.id, layout: SHIPPED_LAYOUT, charsPerToken: 4 });
    expect(block.text.startsWith("The scene is in Through the door [r2], a reality of the world The Mirror Vale: the world state is of that reality alone.")).toBe(true);
    expect(said(await t.call("realities", {}))).toContain("The scene is in Through the door [r2].");
  });
});

describe("what a character's agent may know", () => {
  test("it reaches only the realities its character stands in, and is told nothing of the others", async () => {
    const t = await table();
    await t.call("reality_open", { name: "Through the door", world: "The Mirror Vale", source: SOURCE });
    const wren = { id: "wren-1", definition: "character", plays: "Wren" };
    expect((dataOf(await t.call("realities", {}, wren)).realities as JsonObject[]).map((x) => x.id)).toEqual(["r1"]);
    const asked = await t.call("world_query", { at: "bram", reality: "r2" }, wren);
    expect(asked.error).toBe(true);
    expect(said(asked)).toContain("There are: The Hollow Vale [r1].");
    expect(said(asked)).not.toContain("Through the door");
    // Once she has been there, it is hers to know of.
    await t.call("travel", { who: "wren", to: "r2", at: "market_square", source: SOURCE });
    expect((dataOf(await t.call("realities", {}, wren)).realities as JsonObject[]).map((x) => x.id)).toEqual(["r1", "r2"]);
  });

  test("another of the same name in another reality is someone else: it is reached by the person the cast binds, and by name only in the scene's", async () => {
    const t = await table();
    await t.call("reality_open", { name: "The other side", world: "The Mirror Vale of Wrens", source: SOURCE });
    const wren = { id: "wren-1", definition: "character", plays: "Wren" };
    const reached = async (tb: Table): Promise<unknown[]> => (dataOf(await tb.call("realities", {}, wren)).realities as JsonObject[]).map((x) => x.id);
    expect(await reached(t)).toEqual(["r1"]);
    // With no person bound, her name finds her in the scene's reality alone, wherever else a Wren stands.
    const unbound = await table(() => null);
    await unbound.call("reality_open", { name: "The other side", world: "The Mirror Vale of Wrens", source: SOURCE });
    expect(await reached(unbound)).toEqual(["r1"]);
    await unbound.call("travel", { who: "wren", to: "r2", at: "market_square", as: "wren_here", source: SOURCE });
    expect(await reached(unbound)).toEqual(["r1"]);
  });

  test("a traveller under another id is the same person, through every trip; a stranger who merely has that id elsewhere is not", async () => {
    const t = await table();
    await t.call("reality_open", { name: "Through the door", world: "The Mirror Vale", source: SOURCE });
    await t.call("reality_open", { name: "The far side", world: "The Mirror Vale of Hale", source: SOURCE });
    const wren = { id: "wren-1", definition: "character", plays: "Wren" };
    const reached = async (): Promise<unknown[]> => (dataOf(await t.call("realities", {}, wren)).realities as JsonObject[]).map((x) => x.id);
    expect((await t.call("travel", { who: "wren", to: "r2", at: "market_square", as: "wren_here", source: SOURCE })).error).toBeUndefined();
    // The copy left knows the id she goes by where she went.
    expect((await t.state()).world.entities[POV]?.fields.reality_away_as).toBe("wren_here");
    expect(await reached()).toEqual(["r1", "r2"]);
    // Hale holds wren_here in the far side and is no one she is; once she goes there herself, under yet another id, it is hers too.
    expect((await t.call("travel", { who: "wren_here", to: "r3", at: "market_square", as: "wren_far", reality: "r2", source: SOURCE })).error).toBeUndefined();
    expect(await reached()).toEqual(["r1", "r2", "r3"]);
  });
});
