// The travel tool bringing someone back (the lead's ruling on build 3's realities): one who returns is the person they are now, the same
// person by the same id, no longer away, and never a second person; by name with the scene, from a copy the scene was moved into; by id
// without it, home to a self that went under another id, which the change then names. Every world, place and person here is invented.

import { afterEach, describe, expect, test } from "bun:test";
import type { HostTool, ToolResult } from "../../src/shared/host-contracts";
import type { JsonObject } from "rp-harness/contracts";
import { WriteQueue } from "../../src/app/database";
import { hashJson } from "../../src/shared/hash";
import type { WorldDoc } from "../../src/shared/world";
import { AWAY_FIELD } from "../../src/engine/scope";
import type { WorldState } from "../../src/engine/state";
import { PLACE_STORE_AREA } from "../../src/places/fold";
import { QUEST_STORE_AREA } from "../../src/quests";
import { STORY_STORE_AREA } from "../../src/story/fold";
import { inReality } from "../../src/store/realities";
import { openStore, type UserStore } from "../../src/store/store";
import { STORE_OPS, type StoreState, type TurnRow } from "../../src/store/types";
import { type EngineDeps, engineTools, shippedTexts, stateScan } from "../../src/iface/index";
import { openTestPgDb } from "../helpers/pg-test";
import { inventedWorld, POV, registry } from "../store/fixtures";
import { PORTS, texts, wordsFromFiles } from "./rig";

/** Another stored world whose Wren, by the id wren, is another woman than the Hollow Vale's; nothing of the Hollow Vale's Wren is there. */
function mirrorOfAnotherWren(): WorldDoc {
  const w = inventedWorld();
  const hers = new Set([POV, "satchel", "purse", "acct_wren", "knife", "cloak"]);
  const kept = Object.fromEntries(Object.entries(w.entities).filter(([id]) => !hers.has(id)));
  return { ...w, id: "world-mirror", name: "The Mirror Vale", pov: "bram", tracks: {}, entities: { ...kept, [POV]: { id: POV, kind: "character", name: "Wren", tier: "principal", fields: { place: "cellar" }, relations: [] } } };
}

const SOURCE = { from: "prose", message: "m-0001" };

interface Table {
  s: UserStore;
  turn: TurnRow;
  call(name: string, args: JsonObject): Promise<ToolResult>;
  state(): Promise<StoreState>;
}

const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

/** A chat of the Hollow Vale whose first turn has ended, at its second, with the Mirror Vale stored beside it; Wren is the cast's. */
async function table(): Promise<Table> {
  const docs = [inventedWorld(), mirrorOfAnotherWren()];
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
  const first = await writes.run(() => s.beginTurn({ chat: "chat-a", kind: "new" }));
  await writes.run(() => s.tieTurn(first.id, { message: "m-0001", hash: "h-0001", date: 1 }));
  const turn = await writes.run(() => s.beginTurn({ chat: "chat-a", kind: "normal" }));
  const stored = docs.slice(1).map((d) => ({ id: d.id, name: d.name, head: hashJson(d), loreBookId: null, revisions: [hashJson(d)] }));
  const worlds = { list: async () => stored } as unknown as EngineDeps["worlds"];
  const person: EngineDeps["person"] = (_scope, plays) => (plays === "Wren" ? POV : null);
  const deps: EngineDeps = { store: s, env: store.envOf("user-a"), writes, files: shippedTexts(), search: stateScan, ...PORTS, worlds, person };
  let calls = 0;
  const tools = new Map<string, HostTool>((await engineTools(deps)).map((t) => [t.name, t]));
  const call = async (name: string, args: JsonObject): Promise<ToolResult> => {
    const tool = tools.get(name);
    if (tool === undefined) throw new Error(`no tool ${name}`);
    return tool.run(args, { scope: { user: "user-a", chat: "chat-a", session: "s-1", turn: turn.id }, agent: { id: "author-1", definition: "author" }, run: "run-1", callId: `call-${++calls}`, signal: new AbortController().signal, right: "yes", onUpdate: () => undefined });
  };
  return { s, turn, call, state: async () => (await s.stateAt(turn.id)).state };
}

const world = (state: StoreState, reality: string): WorldState => (inReality(state, reality) as StoreState).world;
const ids = (w: WorldState): string[] => Object.keys(w.entities).sort();

describe("travel bringing someone back", () => {
  test("by name with the scene, from a copy the scene was moved into: the played person and another are themselves again, one of each", async () => {
    const t = await table();
    const people = ids((await t.state()).world);
    const opened = await t.call("reality_open", { name: "The dream", from: {}, scene: true, source: SOURCE });
    expect(opened.error).toBeUndefined();
    const back = await t.call("travel", { who: ["Wren", "Bram"], to: "The Hollow Vale", at: "The Cellar", scene: true, source: SOURCE });
    wordsFromFiles(back);
    expect(back.error).toBeUndefined();
    expect(texts(back).join("\n")).toContain("In The Hollow Vale [r1] they came back as themselves, no longer away and no second person: Wren [wren], Bram [bram].");
    const state = await t.state();
    expect(state.reality?.id).toBe("r1");
    expect(ids(state.world)).toEqual(people);
    expect(ids(world(state, "r2"))).toEqual(people);
    for (const id of [POV, "bram"]) {
      expect(state.world.entities[id]?.fields).toMatchObject({ place: "cellar" });
      expect(state.world.entities[id]?.fields[AWAY_FIELD]).toBeUndefined();
      expect(world(state, "r2").entities[id]?.fields[AWAY_FIELD]).toBe("r1");
    }
  });

  test("by id without the scene, home from where she went under another id: to her own self, which the change names", async () => {
    const t = await table();
    const people = ids((await t.state()).world);
    await t.call("reality_open", { name: "Through the door", world: "The Mirror Vale", source: SOURCE });
    // The Mirror Vale's own Wren goes by her id there: she goes as another, named by her name.
    expect((await t.call("travel", { who: POV, to: "r2", at: "market_square", source: SOURCE })).error).toBe(true);
    expect((await t.call("travel", { who: POV, to: "r2", at: "market_square", as: { Wren: "wren_b" }, source: SOURCE })).error).toBeUndefined();
    expect((await t.state()).world.entities[POV]?.fields[AWAY_FIELD]).toBe("r2");
    const back = await t.call("travel", { who: "wren_b", to: "r1", at: "cellar", reality: "r2", source: SOURCE });
    expect(back.error).toBeUndefined();
    const change = (await t.s.changes(t.turn.id)).at(-1);
    expect(change?.op).toBe(STORE_OPS.travel);
    expect(change?.value).toMatchObject({ who: ["wren_b"], from: "r2", to: "r1", as: { wren_b: POV } });
    const state = await t.state();
    expect(ids(state.world)).toEqual(people);
    expect(state.world.entities[POV]?.fields.place).toBe("cellar");
    expect(state.world.entities[POV]?.fields[AWAY_FIELD]).toBeUndefined();
    // There, the Mirror Vale's own Wren is untouched, and the one who visited stays known, marked away.
    expect(world(state, "r2").entities[POV]?.fields.place).toBe("cellar");
    expect(world(state, "r2").entities.wren_b?.fields[AWAY_FIELD]).toBe("r1");
  });

  test("home from a trip that took another id twice, she is her own self again, followed back along every self she left", async () => {
    const t = await table();
    const people = ids((await t.state()).world);
    await t.call("reality_open", { name: "Through the door", world: "The Mirror Vale", source: SOURCE });
    await t.call("reality_open", { name: "Further on", world: "The Mirror Vale", source: SOURCE });
    expect((await t.call("travel", { who: "Wren", to: "r2", at: "market_square", as: "wren_b", source: SOURCE })).error).toBeUndefined();
    expect((await t.call("travel", { who: "wren_b", to: "r3", at: "far_road", as: "wren_c", reality: "r2", source: SOURCE })).error).toBeUndefined();
    const home = await t.call("travel", { who: "wren_c", to: "r1", at: "cellar", reality: "r3", source: SOURCE });
    expect(home.error).toBeUndefined();
    expect((await t.s.changes(t.turn.id)).at(-1)?.value).toMatchObject({ who: ["wren_c"], from: "r3", to: "r1", as: { wren_c: POV } });
    const state = await t.state();
    expect(ids(state.world)).toEqual(people);
    expect(state.world.entities[POV]?.fields.place).toBe("cellar");
    expect(state.world.entities[POV]?.fields[AWAY_FIELD]).toBeUndefined();
    expect(world(state, "r2").entities.wren_b?.fields[AWAY_FIELD]).toBe("r3");
    expect(world(state, "r3").entities.wren_c?.fields[AWAY_FIELD]).toBe("r1");
  });
});
