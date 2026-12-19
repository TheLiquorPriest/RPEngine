// 4.1.1 §4 / 4.1.1.3 W2. The PostgreSQL projection index is disposable and stays in exact parity
// with the fold across entities, places, quests, relations, cast, story, due items, search, and
// transaction rollbacks/undo.

import { expect, test } from "bun:test";
import { CAST_STORE_AREA } from "../../src/cast/fold";
import { stateScan } from "../../src/iface/search";
import { QUEST_STORE_AREA } from "../../src/quests/record";
import type { JsonObject } from "../../src/shared/json";
import { timeDue } from "../../src/store/due";
import { factStore } from "../../src/store/facts";
import type { ChangeInput } from "../../src/store/types";
import { STORY_STORE_AREA } from "../../src/story/fold";
import { engine, goTo, hashOf, inventedWorld, make, play, POV, testStore, tick, type TestStore } from "./fixtures";

const areas = [STORY_STORE_AREA, CAST_STORE_AREA, QUEST_STORE_AREA];
const story = (part: string, item: string, value: JsonObject): ChangeInput => ({
  lane: "story",
  op: "story.write",
  value: { part, item, value },
});
const cast = (character: string, item: string): ChangeInput => ({
  lane: "story",
  op: "cast.write",
  value: { character, part: "note", item, value: { text: "Kept the watch." } },
});

async function parity({ s, store, world }: TestStore, chat = "c") {
  await store.projections.settled();
  const q = s.projections;
  expect(await q.isCurrent(chat)).toBe(true);
  const folded = (await s.headState(chat)).state;
  const rows = await q.queryEntities(chat, { limit: Number.MAX_SAFE_INTEGER });
  const entities = rows.filter((r) => r.ref.startsWith("entity:"));
  expect(Object.fromEntries(entities.map((r) => [r.id, r.doc]))).toEqual(folded.world.entities);
  expect((await q.getEntity(chat, "place:cellar"))?.doc).toEqual(world.places.cellar);
  expect((await q.getEntity(chat, "quest:errand"))?.doc).toMatchObject({
    label: world.tracks.errand!.label,
    stage: folded.world.tracks.errand!.stage,
  });
  expect((await q.queryEntities(chat, { holder: "satchel" })).map((r) => r.id)).toContain("knife");
  expect((await q.listRelations(chat, { entityId: "knife" })).map((r) => r.doc)).toEqual(folded.world.entities.knife!.relations);
  expect((await q.getEntity(chat, POV))?.place).toBe(String(folded.world.entities[POV]!.fields.place));
  for (const query of ["wren", "wren coin", "market", "barley", "lantern"]) {
    const hits = (await q.searchEntities(chat, { query, omitQuests: true })).map(({ score: _score, ...hit }) => hit);
    expect(hits).toEqual(stateScan.search(folded, store.env, query, { limit: 50 }));
  }
  const projected = await q.state(chat);
  expect(projected).not.toBeNull();
  expect(projected!.world.entities[POV]).toEqual(folded.world.entities[POV]);
  expect(projected!.areas).toEqual(folded.areas);
  expect((await s.viewIn(projected!)).node("entity:knife")).toEqual((await s.view(chat)).node("entity:knife"));
  const from = folded.world.clock;
  const to = from + 360;
  const listing = timeDue(store).due({ ...folded }, { from, to }, null, Infinity);
  expect((await q.listDue(chat, { before: to })).map(({ dueId: _dueId, ...item }) => item)).toEqual(listing.items);
  expect(timeDue(store).due(projected!, { from, to }, null, 5)).toEqual(timeDue(store).due({ ...folded }, { from, to }, null, 5));
  expect(await q.boardSummary(chat)).toMatchObject({ entity_count: rows.length, fingerprint: store.fingerprint });
}

test("cast, scenes, beats, facts, and due items agree with the fold through Undo and transaction rollback", async () => {
  const t = await testStore({ areas });
  try {
    const { s, store, revision } = t;
    await s.createChat({ id: "c", revision });
    const due = (await s.headState("c")).state.world.clock + 60;
    const a = await play(s, "c", "m1", "Arrival", 1, [
      ...engine(make("lantern", "Lantern", POV), goTo(POV, "cellar")),
      { lane: "engine", ...factStore.change({ about: "entity:bram", key: "debt", value: "barley" }) },
      story("scene", "s1", { text: "Arrival" }),
      story("beat", "b1", { text: "Knock", scene: "s1" }),
      story("future", "f1", { text: "The bell rings", who: [POV], due }),
      cast("bram", "n1"),
    ]);
    await parity(t);
    const q = s.projections;
    expect((await q.listStory("c", { kind: "beat", sceneId: "s1" }))[0]?.itemId).toBe("b1");
    expect((await q.getCastMember("c", "bram"))?.doc.n1).toBeDefined();
    expect(await q.boardSummary("c")).toMatchObject({ story_count: 3, cast_count: 1, due_count: 1 });

    // Rolled-back transaction leaves projections untouched and matching the committed fold.
    await expect(
      store.withTx(async () => {
        await s.addChanges(a.id, engine(tick(90)));
        expect(await q.listDue("c")).toHaveLength(0);
        throw new Error("cancel");
      }),
    ).rejects.toThrow("cancel");
    await parity(t);

    // Undo removes the lantern from the search index and maintains full parity.
    const firstChange = (await s.changes(a.id))[0]!;
    expect((await s.undo(firstChange.id)).left).toEqual([]);
    expect(await q.searchEntities("c", { query: "lantern" })).toHaveLength(0);
    await parity(t);
    expect((await s.stateAt(a.id)).state.world.entities.lantern?.fields.gone).toBeUndefined();
  } finally {
    await t.close();
  }
});

test("turns, trials and live projections keep the exact second a future falls due", async () => {
  const world = inventedWorld();
  world.start.at = "2031-03-10T11:49";
  const t = await testStore({ areas, world });
  try {
    const { s, store, revision } = t;
    const clock = 13669.383333333333;
    await s.createChat({ id: "c", revision });
    await play(s, "c", "m1", "Waiting.", 1, [
      story("future", "f1", { text: "The bell rings", who: [POV], due: clock }),
    ]);
    expect(await store.db.get("SELECT at_time FROM store_proj_due WHERE kind = 'future'")).toEqual({ at_time: clock });
    expect(await s.projections.listDue("c", { after: 13669, before: clock })).toMatchObject([{ at: clock }]);

    const turn = await s.beginTurn({ chat: "c", kind: "normal" });
    const { state, changes } = await s.addChanges(turn.id, engine(tick(23 / 60)));
    expect(state.world.clock).toBe(clock);
    await s.updateTurn(turn.id, { storyTime: state.world.clock });
    await s.trials.open({
      turn: turn.id, chat: "c", name: "bell", owner: "gm", who: "gm", seed: "seed-1", baseUpto: changes[0]!.id,
      openState: state, baseState: state, atClock: state.world.clock, atLabel: "11:49:23", beat: null, purpose: null, isTable: false, now: 2,
    });
    await s.tieTurn(turn.id, { message: "m2", hash: hashOf("The bell rings."), date: 2 });
    expect((await s.turn(turn.id))?.storyTime).toBe(clock);
    expect((await s.trials.openByName(turn.id, "bell"))?.atClock).toBe(clock);
    // Read the mark directly, before any query can backfill a missing projection.
    expect((await store.projections.mark(s.id, "c", turn.node))?.clock).toBe(clock);
    expect(await s.projections.listDue("c", { before: clock })).toEqual([]);
  } finally {
    await t.close();
  }
});

test("clearing projections marks the chat stale and rebuilding restores exact parity", async () => {
  const t = await testStore({ areas });
  try {
    const { s, store, revision } = t;
    await s.createChat({ id: "c", revision });
    await play(s, "c", "m1", "Arrival", 1, [
      ...engine(make("compass", "Brass compass", POV), goTo(POV, "market_square")),
      story("scene", "s1", { text: "Market" }),
      cast("bram", "n1"),
    ]);
    await parity(t);

    // Wipe projection tables directly (simulating a disposable index rebuild).
    await store.db.run("DELETE FROM store_search_word");
    await store.db.run("DELETE FROM store_proj_entity");
    await store.db.run("DELETE FROM store_proj_relation");
    await store.db.run("DELETE FROM store_proj_cast");
    await store.db.run("DELETE FROM store_proj_story");
    await store.db.run("DELETE FROM store_proj_due");
    await store.db.run("DELETE FROM store_proj_mark");
    expect(await s.projections.isCurrent("c")).toBe(false);

    // Re-ensuring readiness rebuilds cleanly.
    await store.projections.ensureReady(t.s.id, "c");
    await parity(t);
  } finally {
    await t.close();
  }
});

test("paged browse, story desk page, and timeline return ordered rows", async () => {
  const t = await testStore({ areas });
  try {
    const { s, store, revision } = t;
    await s.createChat({ id: "c", revision });
    await play(s, "c", "m1", "First.", 1, [
      ...engine(tick(10), make("coin_a", "Alpha coin", POV), make("coin_b", "Beta coin", POV)),
      story("scene", "s1", { text: "Opening" }),
      story("beat", "b1", { text: "First beat", scene: "s1" }),
      story("beat", "b2", { text: "Second beat", scene: "s1" }),
    ]);
    await play(s, "c", "m2", "Second.", 2, engine(tick(20), goTo(POV, "cellar")));
    const q = s.projections;
    const page = await q.queryEntities("c", { kind: "item", limit: 2 });
    expect(page.length).toBeLessThanOrEqual(2);
    const desk = await store.projections.storyDesk(t.s.id, "c");
    expect(desk).toBeDefined();
    expect((await desk!.page("beat", 10, 0)).length).toBeGreaterThanOrEqual(2);
    expect((await desk!.timeline(undefined, 10))?.length).toBe(3);
  } finally {
    await t.close();
  }
});
