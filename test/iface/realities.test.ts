// Realities in the engine's tools and the world state (plan §6.6): every tool takes `reality`; `realities`, `reality_open` and `travel`;
// the world state names the scene's reality only where the chat holds more than one; a character's agent reaches only the realities its
// character stands in. Every world, place and person here is invented.

import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import type { HostTool, JsonObject, ToolCtx, ToolResult } from "rp-harness/contract";
import { WriteQueue } from "../../src/app/database";
import { hashJson } from "../../src/shared/hash";
import type { WorldDoc } from "../../src/shared/world";
import { AWAY_FIELD } from "../../src/engine/scope";
import { PLACE_STORE_AREA } from "../../src/places/fold";
import { QUEST_STORE_AREA } from "../../src/quests";
import { STORY_STORE_AREA } from "../../src/story/fold";
import { inReality } from "../../src/store/realities";
import { migrateStore } from "../../src/store/schema";
import { openStore, type UserStore } from "../../src/store/store";
import type { StoreState, TurnRow } from "../../src/store/types";
import { worldState } from "../../src/store/world-state";
import { type EngineDeps, engineTools, shippedTexts, stateScan } from "../../src/iface/index";
import { inventedWorld, POV, registry, SHIPPED_LAYOUT } from "../store/fixtures";
import { dataOf, PORTS, texts, wordsFromFiles } from "./rig";

/** Another stored world: the same places, with neither Wren nor anything of hers; its people have a glow the Hollow Vale's lack. */
function mirrorWorld(): WorldDoc {
  const w = inventedWorld();
  const hers = new Set([POV, "satchel", "purse", "acct_wren", "knife", "cloak"]);
  const kinds = { character: { id: "character", label: "Character", extends: "person", fields: { glow: { type: "number" as const, default: 0 } } } };
  return { ...w, id: "world-mirror", name: "The Mirror Vale", pov: "bram", tracks: {}, kinds, entities: Object.fromEntries(Object.entries(w.entities).filter(([id]) => !hers.has(id))) };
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
  state(): StoreState;
}

/** A chat of the Hollow Vale at its first turn, with the Mirror Vale and the Barren Vale stored beside it. */
async function table(): Promise<Table> {
  const docs = [inventedWorld(), mirrorWorld(), barrenWorld()];
  const byRevision = new Map(docs.map((d) => [hashJson(d), d]));
  const db = new Database(":memory:");
  migrateStore(db);
  const store = openStore({ db, registry: registry(), worlds: (r: string) => byRevision.get(r), areas: [STORY_STORE_AREA, QUEST_STORE_AREA, PLACE_STORE_AREA] });
  const writes = new WriteQueue(db, 10);
  const s = store.user("user-a");
  const main = docs[0] as WorldDoc;
  await writes.run(() => s.createChat({ id: "chat-a", world: main.id, revision: hashJson(main) }));
  const turn = await writes.run(() => s.beginTurn({ chat: "chat-a", kind: "new" }));
  const stored = docs.slice(1).map((d) => ({ id: d.id, name: d.name, head: hashJson(d), loreBookId: null, revisions: [hashJson(d)] }));
  const worlds = { list: async () => stored } as unknown as EngineDeps["worlds"];
  const deps: EngineDeps = { store: s, env: store.env, writes, files: shippedTexts(), search: stateScan, ...PORTS, worlds };
  const tools = new Map<string, HostTool>((await engineTools(deps)).map((t) => [t.name, t]));
  const call = async (name: string, args: JsonObject, agent: ToolCtx["agent"] = GM): Promise<ToolResult> => {
    const tool = tools.get(name);
    if (tool === undefined) throw new Error(`no tool ${name}`);
    return tool.run(args, { scope: { user: "user-a", chat: "chat-a", session: "s-1", turn: turn.id }, agent, run: "run-1", callId: `call-${Math.random()}`, signal: new AbortController().signal, onUpdate: () => undefined });
  };
  return { s, turn, call, state: () => s.stateAt(turn.id).state };
}

/** The world state's layout as it stood before realities: the shipped one without the part that names the scene's reality. */
const LAYOUT_BEFORE = SHIPPED_LAYOUT.replace(/\{\{#reality\}\}[\s\S]*?\{\{\/reality\}\}\n/, "");

const said = (r: ToolResult): string => texts(r).join("\n");

describe("a chat of one reality", () => {
  test("is handed the world state it was handed before, word for word, and every tool answers as before", async () => {
    const t = await table();
    expect(LAYOUT_BEFORE).not.toBe(SHIPPED_LAYOUT);
    const now = worldState(t.s, { chat: "chat-a", turn: t.turn.id, layout: SHIPPED_LAYOUT, charsPerToken: 4 });
    const before = worldState(t.s, { chat: "chat-a", turn: t.turn.id, layout: LAYOUT_BEFORE, charsPerToken: 4 });
    expect(now.reality).toBeUndefined();
    expect(now.text).toBe(before.text);
    // A call that names the one reality reads what a call that names none reads.
    const plain = await t.call("world_query", { at: "bram" });
    expect(texts(await t.call("world_query", { at: "bram", reality: "r1" }))).toEqual(texts(plain));
    expect(dataOf(await t.call("realities", {}))).toEqual({ realities: [expect.objectContaining({ id: "r1", name: "The Hollow Vale", world: { id: "world-thornbury", name: "The Hollow Vale" }, scene: true })] });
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
    const state = t.state();
    expect(state.world.entities[POV]?.fields[AWAY_FIELD]).toBe("r2");
    expect(inReality(state, "r2")?.world.entities[POV]?.fields.place).toBe("market_square");
    // She is read where the call names, and is not there to be found where she left.
    expect(said(await t.call("world_query", { at: "wren", reality: "r2" }))).toContain("Wren [wren]");
    expect((await t.call("world_query", { at: "wren" })).error).toBe(true);

    // A write that names the reality is recorded there, and only there.
    const set = await t.call("world_apply", { operations: [{ op: "set", at: "bram", key: "mood", value: "wary", source: SOURCE }], reality: "Through the door" });
    expect(set.error).toBeUndefined();
    const after = t.state();
    expect(inReality(after, "r2")?.world.entities.bram?.fields.mood).toBe("wary");
    expect(after.world.entities.bram?.fields.mood).toBeUndefined();
    expect(t.s.changes(t.turn.id).at(-1)?.reality).toBe("r2");
  });

  test("travel to a world that does not define a traveller's kind is refused with the kinds, and nothing is recorded", async () => {
    const t = await table();
    await t.call("reality_open", { name: "The empty side", world: "world-barren", source: SOURCE });
    const before = t.s.changes(t.turn.id).length;
    const r = await t.call("travel", { who: "bram", to: "The empty side", at: "market_square", source: SOURCE });
    expect(r.error).toBe(true);
    expect(said(r)).toContain("the world of The empty side [r2] defines no kind character");
    wordsFromFiles(r);
    expect(t.s.changes(t.turn.id).length).toBe(before);
  });

  test("an opening with scene: true moves the scene, and the world state then names the reality it is in", async () => {
    const t = await table();
    const r = await t.call("reality_open", { name: "Through the door", world: "The Mirror Vale", scene: true, source: SOURCE });
    expect(said(r)).toContain("The scene is in it now.");
    const block = worldState(t.s, { chat: "chat-a", turn: t.turn.id, layout: SHIPPED_LAYOUT, charsPerToken: 4 });
    expect(block.text.startsWith("The scene is in Through the door [r2], a reality of the world The Mirror Vale: the world state is of that reality alone.")).toBe(true);
    expect(said(await t.call("realities", {}))).toContain("The scene is in Through the door [r2].");
  });
});

describe("what a character's agent may know", () => {
  test("it reaches only the realities its character stands in, and is told nothing of the others", async () => {
    const t = await table();
    await t.call("reality_open", { name: "Through the door", world: "The Mirror Vale", source: SOURCE });
    const wren = { id: "wren-1", definition: "character", plays: "wren" };
    expect((dataOf(await t.call("realities", {}, wren)).realities as JsonObject[]).map((x) => x.id)).toEqual(["r1"]);
    const asked = await t.call("world_query", { at: "bram", reality: "r2" }, wren);
    expect(asked.error).toBe(true);
    expect(said(asked)).toContain("There are: The Hollow Vale [r1].");
    expect(said(asked)).not.toContain("Through the door");
    // Once she has been there, it is hers to know of.
    await t.call("travel", { who: "wren", to: "r2", at: "market_square", source: SOURCE });
    expect((dataOf(await t.call("realities", {}, wren)).realities as JsonObject[]).map((x) => x.id)).toEqual(["r1", "r2"]);
  });
});
