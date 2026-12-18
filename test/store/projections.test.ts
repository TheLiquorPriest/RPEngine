// 4.1.1 §4. The current index is disposable. Compare it with the fold on a
// played path, then time a file-backed upgrade reopened without any held state.
import { expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dataPaths, lineLog, openApp } from "../../src/app";
import { compose } from "../../src/app/compose";
import { configOf, prepareDataFolder } from "../../src/app/config";
import { hashJson } from "../../src/shared/hash";
import { WorldService } from "../../src/worlds/service";
import { UserProjections } from "../../src/store/projections";
import { UserStore } from "../../src/store/store";
import { gmPart } from "../../src/play/gm-read";
import { WriteQueue } from "../../src/app/database";
import { Preparer } from "../../src/store/prepare";
import { Workers } from "../../src/app/workers/pool";
import { CAST_MIGRATIONS } from "../../src/cast/schema";
import { addCharacter, renameCharacter } from "../../src/cast/record";
import { castOps } from "../../src/cast/routes";
import { CAST_STORE_AREA } from "../../src/cast/fold";
import { Reading, type ReadingCall } from "../../src/iface/reading";
import { Lines, shippedTexts } from "../../src/iface/texts";
import { projectedSearch, stateScan } from "../../src/iface/search";
import { LORE_MIGRATIONS } from "../../src/lore/schema";
import { PLACE_STORE_AREA } from "../../src/places";
import { QUEST_STORE_AREA } from "../../src/quests/record";
import type { JsonObject } from "../../src/shared/json";
import { timeDue } from "../../src/store/due";
import { factStore } from "../../src/store/facts";
import { nodeKey } from "../../src/store/path";
import type { ChangeInput } from "../../src/store/types";
import { STORY_STORE_AREA } from "../../src/story/fold";
import { engine, goTo, hashOf, inventedWorld, make, play, POV, shown, testStore, tick, USER, type TestStore } from "./fixtures";

const areas = [STORY_STORE_AREA, CAST_STORE_AREA, QUEST_STORE_AREA, PLACE_STORE_AREA];
const story = (part: string, item: string, value: JsonObject): ChangeInput =>
  ({ lane: "story", op: "story.write", value: { part, item, value } });
const cast = (character: string, item: string): ChangeInput =>
  ({ lane: "story", op: "cast.write", value: { character, part: "note", item, value: { text: "Kept the watch." } } });

function parity({ s, store, world }: TestStore, chat = "c") {
  const q = s.projections;
  expect(q.isCurrent(chat)).toBe(true);
  const folded = s.headState(chat).state;
  const rows = q.queryEntities(chat, { limit: Infinity });
  const entities = rows.filter(r => r.ref.startsWith("entity:"));
  expect(Object.fromEntries(entities.map(r => [r.id, r.doc]))).toEqual(folded.world.entities);
  expect(q.getEntity(chat, "place:cellar")?.doc).toEqual(world.places.cellar);
  expect(q.getEntity(chat, "quest:errand")?.doc).toMatchObject({ label: world.tracks.errand!.label, stage: folded.world.tracks.errand!.stage });
  expect(q.queryEntities(chat, { holder: "satchel" }).map(r => r.id)).toContain("knife");
  expect(q.listRelations(chat, { entityId: "knife" }).map(r => r.doc)).toEqual(folded.world.entities.knife!.relations);
  expect(q.getEntity(chat, POV)?.place).toBe(String(folded.world.entities[POV]!.fields.place));
  for (const query of ["wren", "wren coin", "market", "barley", "lantern"]) {
    const hits = q.searchEntities(chat, { query, omitQuests: true }).map(({ score, ...hit }) => hit);
    expect(hits).toEqual(stateScan.search(folded, store.env, query, { limit: 50 }));
  }
  const projected = q.state(chat)!;
  expect(projected.world.entities[POV]).toEqual(folded.world.entities[POV]);
  expect(projected.areas).toEqual(folded.areas);
  expect(s.viewIn(projected).node("entity:knife")).toEqual(s.view(chat).node("entity:knife"));
  const from = folded.world.clock, to = from + 360;
  const listing = timeDue(store).due({ ...folded }, { from, to }, null, Infinity);
  expect(q.listDue(chat, { before: to }).map(({ dueId, ...item }) => item)).toEqual(listing.items);
  expect(timeDue(store).due(projected, { from, to }, null, 5)).toEqual(timeDue(store).due({ ...folded }, { from, to }, null, 5));
  expect(q.boardSummary(chat)).toMatchObject({ entity_count: rows.length, fingerprint: store.fingerprint });
}

test("shipped packs, cast, scenes, beats, facts and due items agree with the fold through Undo and rollback", () => {
  const t = testStore({ areas });
  const { s, store, revision } = t;
  try {
    s.createChat({ id: "c", revision });
    const due = s.headState("c").state.world.clock + 60;
    const a = play(s, "c", "m1", "Arrival", 1, [
      ...engine(make("lantern", "Lantern", POV), goTo(POV, "cellar")),
      { lane: "engine", ...factStore.change({ about: "entity:bram", key: "debt", value: "barley" }) },
      story("scene", "s1", { text: "Arrival" }), story("beat", "b1", { text: "Knock", scene: "s1" }),
      story("future", "f1", { text: "The bell rings", who: [POV], due }), cast("bram", "n1"),
    ]);
    parity(t);
    const q = s.projections;
    expect(q.listStory("c", { kind: "beat", sceneId: "s1" })[0]?.itemId).toBe("b1");
    expect(q.getCastMember("c", "bram")?.doc.n1).toBeDefined();
    expect(q.boardSummary("c")).toMatchObject({ story_count: 3, cast_count: 1, due_count: 1 });
    expect(() => store.db.transaction(() => {
      s.addChanges(a.id, engine(tick(90)));
      expect(q.listDue("c")).toHaveLength(0);
      throw new Error("cancel");
    })()).toThrow("cancel");
    parity(t);
    expect(s.undo(s.changes(a.id)[0]!.id).left).toEqual([]);
    expect(q.searchEntities("c", { query: "lantern" })).toHaveLength(0);
    parity(t);
    expect(s.stateAt(a.id).state.world.entities.lantern?.fields.gone).toBeUndefined();
  } finally { store.close(); }
});

test("the cast desk reads an indexed sheet and follows identity changes outside the fold", async () => {
  const { s, store, revision } = testStore({ areas });
  const db = store.db;
  try {
    const binding = LORE_MIGRATIONS.find(m => m.version === 10)!;
    if ("sql" in binding) db.run(binding.sql);
    for (const m of CAST_MIGRATIONS) {
      if ("sql" in m) db.run(m.sql);
      else m.up(db, USER);
    }
    s.createChat({ id: "c", revision });
    const member = addCharacter(db, USER, "c", "Bram", 1, "bram");
    const turn = play(s, "c", "m1", "Watch", 1, [cast(member.id, "watch")]);
    expect(s.projections.getCastMember("c", member.id)).toMatchObject({ personId: "bram", location: "common_room" });
    renameCharacter(db, USER, member.id, "Bell keeper");
    expect(s.projections.listCast("c", { name: "Bell keeper" })).toHaveLength(1);
    const writes = new WriteQueue(db, 10);
    try {
      const desk = castOps({
        store, writes, files: () => shippedTexts(), settings: async () => ({}), onStage: async () => new Map(),
        sources: async () => null, changed: () => { }, jobs: async () => []
      });
      const list = await desk.list(USER, "c", undefined);
      expect(list.characters[0]?.name).toBe("Bell keeper");
      const head = await desk.character(USER, "c", member.id, {});
      expect(head).toEqual({ ...await desk.character(USER, "c", member.id, { turn: turn.id }), turn: null });
    } finally { await writes.close(); }
  } finally { store.close(); }
});

test("branches, swipes and deletes move only the displayed head and preserve historical folds", () => {
  const t = testStore({ areas });
  const { s, store, revision } = t;
  try {
    s.createChat({ id: "c", revision });
    const first = play(s, "c", "m1", "Start", 1, engine(tick(1)));
    const old = play(s, "c", "m2", "Old", 2, engine(goTo(POV, "cellar")));
    s.branchChat({ id: "b", from: "c", at: "m1", map: { m1: "b1" } });
    play(s, "b", "b2", "Away", 4, engine(goTo(POV, "far_road")));
    const other = play(s, "c", "m2", "Other", 3, engine(goTo(POV, "market_square")), { on: first.node, kind: "swipe" });
    parity(t, "b");
    for (const [name, date, turn] of [["Old", 2, old], ["Other", 3, other]] as const) {
      s.sync("c", shown(["m1", "Start", 1], ["m2", name, date]));
      expect(s.projections.isCurrent("c", turn.node)).toBe(true);
      expect(s.projections.displayedFrom("c", first.id)).toEqual([{ turn: first.id, n: 1 }, { turn: turn.id, n: 2 }]);
      parity(t);
      expect(s.projections.getEntity("b", POV)?.place).toBe("far_road");
    }
    const last = play(s, "c", "m3", "End", 5, engine(tick(1)));
    s.sync("c", shown(["m1", "Start", 1], ["m2", "Old", 2], ["m3", "End", 5]));
    const positions = s.projections.placements("c", s.projectedHead("c"));
    expect(positions?.reply).toEqual({ turn: old.id, n: 2 });
    expect(positions?.number("")).toBe(4);
    expect(s.projections.displayedFrom("c", last.id)).toEqual([{ turn: last.id, n: 3 }]);
    store.dropCaches();
    expect(s.stateAt(old.id).state.world.entities[POV]?.fields.place).toBe("cellar");
    expect(s.startOf(other.id).state.world.entities[POV]?.fields.place).toBe("common_room");
    s.deleteChat("c");
    expect(s.projections.isCurrent("c")).toBe(false);
    parity(t, "b");
    s.deleteChat("b");
    expect(store.db.query("SELECT * FROM store_proj_entity").all()).toEqual([]);
    expect(store.db.query("SELECT * FROM store_search_word").all()).toEqual([]);
  } finally { store.close(); }
});

test("3.2.2 missing rows, stale fingerprints and stale marks rebuild lazily and on the fold worker", async () => {
  const dir = mkdtempSync(join(tmpdir(), "rpe-backfill-"));
  const db = join(dir, "rpe.db");
  const workers = new Workers({ threads: 1, name: "store-projections", log: lineLog(() => { }) });
  let runs = 0;
  const t = testStore({
    db, areas, away: {
      path: db, run: (brief, job) => {
        runs++;
        return workers.run("fold", { brief, job });
      }
    }
  });
  const { s, store, revision, world } = t;
  try {
    s.putWorld(revision, world);
    s.createChat({ id: "c", revision });
    play(s, "c", "m1", "Start", 1, [...engine(tick(1)), cast("bram", "watch"), story("scene", "arrival", { text: "Arrival" })]);
    for (const table of ["entity", "relation", "story", "cast", "due", "mark"]) store.db.run("DELETE FROM store_proj_" + table);
    store.dropCaches();
    expect(s.projections.isCurrent("c")).toBe(false);
    await s.projections.ensureReady("c");
    expect(s.projections.getEntity("c", POV)?.name).toBe("Wren");
    parity(t);
    store.db.run("UPDATE store_proj_mark SET fingerprint='old'");
    expect(s.projections.isCurrent("c")).toBe(false);
    const before = runs;
    await Promise.all([s.projections.backfillChat("c"), s.projections.backfillChat("c")]);
    expect(runs - before).toBe(1);
    parity(t);
    store.db.run("UPDATE store_proj_mark SET fold_mark=-1");
    expect(s.projections.isCurrent("c")).toBe(false);
    const writes = new WriteQueue(store.db, 10);
    const prep = new Preparer({ store, user: () => USER, write: (fn, label) => writes.run(fn, label), log: lineLog(() => { }) });
    try {
      prep.start();
      await store.projections.backfillUser(USER);
      expect(store.db.query("PRAGMA query_only").get()).toEqual({ query_only: 1 });
      parity(t);
    } finally {
      await prep.stop();
      await writes.close();
    }
  } finally {
    await workers.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

// Seed as an existing installation, without timing 1,000 successive rebuilds
// or seeding a single synthetic projection row.
function seed(t: Omit<TestStore, "worlds">, character?: string) {
  const { db } = t.store;
  t.s.createChat({ id: "c", revision: t.revision, world: t.world.id });
  const from = t.s.headState("c").state.world.clock;
  const turns = db.query("INSERT INTO turn(user,id,chat,parent,node,depth,kind,message,hash,status,created) VALUES (?,?,'c',?,?,?,'normal',?,?,'done',?)");
  const nodes = db.query("INSERT INTO path_node(user,key,prev,turn,depth) VALUES (?,?,?,?,?)");
  const changes = db.query("INSERT INTO change(user,turn,ord,lane,op,value,applied,created) VALUES (?,?,?,?,?,?,1,?)");
  db.transaction(() => {
    let prev: string | null = null, parent: string | null = null;
    const path = [];
    for (let i = 0; i < 1000; i++) {
      const turn = "turn" + i, node = nodeKey(prev, turn), message = "reply" + i, hash = hashOf(message);
      turns.run(USER, turn, parent, node, i, message, hash, i);
      nodes.run(USER, node, prev, turn, i);
      path.push({ turn, node, message, user: false, own: true, hash, date: i, hidden: false });
      const who = "keeper" + (i % 250);
      const batch = [
        ...engine(tick(1), goTo(POV, "lane" + (i % 250))),
        character && i === 999 ? { lane: "story", op: "cast.write", value: { character, part: "perception",
          item: "watch", value: { of: turn, reach: "whole", content: "The lamp went out." } } } as ChangeInput : cast(who, "note" + i),
        story("scene", "scene" + i, { text: "A watch at " + i, place: "lane" + (i % 250), ...(character && i === 999 ? { who: ["Bram"] } : {}) }),
        story("beat", "beat" + i, { text: "The messenger arrives", scene: "scene" + i }),
        story("future", "future" + i, { text: "Watch changes", due: from + 1001 + i % 300, who: [who] }),
      ];
      batch.forEach((c, j) => changes.run(USER, turn, j, c.lane, c.op, JSON.stringify(c.value), i));
      prev = node;
      parent = turn;
    }
    db.run("UPDATE chat SET path=?,head=? WHERE user=? AND id='c'", [JSON.stringify(path), prev, USER]);
  })();
  t.store.dropCaches();
  return from;
}

function legacy(t: TestStore) {
  const from = seed(t);
  const { db } = t.store;
  const summary = t.s.projections.boardSummary("c");
  expect(summary).toMatchObject({ cast_count: 250, story_count: 3000, clock: from + 1000 });
  const due = timeDue(t.store).due({ ...t.s.headState("c").state }, { from: summary.clock, to: summary.clock + 360 }, null, Infinity);
  expect(due.items.filter(d => d.kind === "future")).toHaveLength(1000);
  expect(summary.due_count).toBe(due.items.length);
  expect(summary.relation_count).toBeGreaterThan(250);
  expect(db.query("SELECT count(*) n FROM change").get()).toEqual({ n: 6000 });
}

test("1,000 turns and 6,000 changes, indexed page reads after a new Store opens", () => {
  const dir = mkdtempSync(join(tmpdir(), "rpe-projection-bench-"));
  const db = join(dir, "rpe.db");
  const world = inventedWorld();
  for (let i = 0; i < 250; i++) {
    const id = "keeper" + i, place = "lane" + i, item = "token" + i;
    world.places[place] = { id: place, parent: "thornbury", name: "Lane " + i, fields: {} };
    world.entities[id] = { ...world.entities.bram!, id, name: "Keeper " + i, fields: { place } };
    world.entities[item] = { ...world.entities.knife!, id: item, name: "Token " + i, relations: [{ type: "in", to: id }] };
  }
  try {
    const initial = testStore({ world, db, areas });
    try { legacy(initial); } finally { initial.store.close(); }
    const { store, s } = testStore({ world, db, areas });
    try {
      const q = s.projections;
      expect(q.isCurrent("c")).toBe(true);
      const call: ReadingCall = {
        scope: { user: USER, chat: "c", session: "desk" }, agent: { id: "gm", definition: "gm" },
        settings: { nearMatches: 5, nearDistance: 0.4 }, lines: Lines.parse("", "test"),
        deps: { store: s, env: store.env },
      };
      const reading = (tool: string) => {
        const r = Reading.of({ ...call, tool });
        if (!(r instanceof Reading)) throw new Error("No head");
        return r;
      };
      const reads = {
        world_search: () => projectedSearch(call, reading("world_search"), "keeper", "person", 20, () => { }),
        world_query: (i: number) => {
          const r = reading("world_query");
          const at = r.find("keeper" + i, "point");
          return "ref" in at && r.view().node(at.ref);
        },
        cast_desk: () => q.listCast("c", { limit: 20 }),
        story_desk: () => q.listStory("c", { kind: "scene", limit: 20 }),
        gmThings: () => q.queryEntities("c", { kind: "item", limit: 20 }),
        timeDue: () => q.listDue("c", { limit: 20 }),
        boardSummary: () => q.boardSummary("c"),
      };
      for (const [name, read] of Object.entries(reads)) {
        const samples = [];
        for (let i = 0; i < 150; i++) {
          const start = performance.now();
          const result = read(i);
          samples.push(performance.now() - start);
          expect(Array.isArray(result) ? result.length : result).toBeTruthy();
        }
        samples.sort((a, b) => a - b);
        const p50 = samples[74]!, p99 = samples[148]!;
        console.log(name, "p50", p50.toFixed(4), "p99", p99.toFixed(4), "ms");
        expect(p99).toBeLessThan(5);
      }
    } finally { store.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 30000);

test("mounted chat heads share one worker build and stay indexed beside status", async () => {
  const dir = mkdtempSync(join(tmpdir(), "rpe-heads-"));
  const paths = dataPaths(dir);
  await prepareDataFolder(paths);
  const composition = compose();
  const app = await openApp({ paths, areas: composition.areas, version: "heads", ui: null, log: lineLog(() => {}),
    config: configOf({ port: 0, lumiverse: { url: null, user: USER } }, {}, "projection test") });
  const store = composition.turns()!.store, s = store.user(USER);
  const world = inventedWorld();
  world.schedules.shift = { id: "shift", owner: POV, target: "activity", recurrence: { every: "week", weekdays: [1, 2, 3, 4, 5] },
    slots: [{ start: "09:00", end: "17:00", value: "work_shift" }] };
  world.entities.bram!.fields.place = "lane249";
  world.lorePins = { characters: { bram: [{ lore: "watch" }] }, places: { lane249: [{ lore: "watch" }] }, steps: {} };
  world.lore.watch = { id: "watch", title: "Watch duty", content: "The watch lights the lamps.", keys: ["watch"], links: ["bram"], secret: false };
  for (let i = 0; i < 250; i++) {
    const id = "keeper" + i, place = "lane" + i;
    world.places[place] = { id: place, parent: "thornbury", name: "Lane " + i, fields: {} };
    world.entities[id] = { ...world.entities.bram!, id, name: "Keeper " + i, fields: { place } };
  }
  const revision = hashJson(world);
  const { chats } = new WorldService({ store, writes: app.writes, log: app.log, chats: {
    live: app.live, turning: () => false, name: async id => id, has: async () => true,
  } });
  const run = spyOn(app.workers, "run");
  const folds = spyOn(UserStore.prototype, "headState");
  try {
    await app.writes.run(() => {
      s.putWorld(revision, world);
      seed({ store, s, world, revision }, addCharacter(store.db, USER, "c", "Bram", 1, "bram").id);
      for (const id of ["d", "e"]) s.createChat({ id, revision, world: world.id });
    });
    const headers = { authorization: "Bearer " + (await app.auth.mintPageToken(USER, "extension")).token };
    store.dropCaches();
    folds.mockClear();
    run.mockClear();
    const listening = await app.start();
    const projects = () => run.mock.calls.filter(([name, input]) => name === "fold" && "job" in input && "project" in input.job);
    await Bun.sleep(10);
    expect(projects()).toHaveLength(0);
    expect(store.db.query("SELECT count(*) n FROM store_proj_mark").get()).toEqual({ n: 0 });
    const read = async (route: string) => {
      if (route === "chatsWithGaps") return chats.chatsWithGaps(USER);
      const response = await fetch(listening.url + "/api/v1/" + (route === "status" ? route : "chats/c/" + route), { headers });
      if (!response.ok) throw new Error(route + " " + response.status + " " + await response.text());
      return response.json();
    };
    await Promise.all([read("realities"), read("places"), s.projections.readyState("c"), store.afar(() => s.view("c"))]);
    expect(projects()).toHaveLength(1);
    expect(folds).not.toHaveBeenCalled();
    const routes = ["state", "realities", "gm/parts/roster?kind=person", "gm/parts/money", "gm/parts/orgs",
      "gm/parts/routineRoles", "story", "places", "quests", "story/timeline", "story/coverage", "perceptions",
      "world/search?words=bram", "world/kinds/people", "state/overview", "chatsWithGaps"];
    const compare = [...routes, "state/orgs/lamplighters", "state/things/knife/use", "gm/people/bram/things",
      "people/bram/day?view=gm", "routines/changed", "journal", "quests/errand", "places/lane249", "maps",
      "state/systems?at=bram", "state/not-applied", "state/export", "state/between?from=turn998"];
    const results = new Map<string, unknown>();
    for (const route of compare) results.set(route, await read(route));
    expect(results.get("perceptions")).toMatchObject({ turns: [{ turn: "turn999",
      people: expect.arrayContaining([expect.objectContaining({ name: "Bram", perceptions: ["watch"] })]) }] });
    expect(projects()).toHaveLength(3);
    expect(folds).not.toHaveBeenCalled();
    run.mockClear();
    const times: number[] = [];
    const p99 = (values: number[]) => values.sort((a, b) => a - b)[Math.ceil(values.length * .99) - 1]!;
    const measure = async (route: string, values: number[]) => {
      const start = performance.now();
      await read(route);
      values.push(performance.now() - start);
    };
    // Release setup and worker-spy arguments from the cold pass before
    // sampling the live server. Every measured request counts.
    Bun.gc(true);
    const fast = [];
    for (let i = 0; i < 100; i++) {
      const start = performance.now();
      await s.projections.ensureReady("c");
      fast.push(performance.now() - start);
    }
    console.log("ready p99", p99(fast).toFixed(4), "ms");
    const latency: Record<string, number> = {};
    for (const route of routes) {
      const samples: number[] = [];
      const start = times.length;
      for (let i = 0; i < 200; i++) await Promise.all([measure(route, samples), measure("status", times)]);
      latency[route] = p99(samples);
      console.log(route, latency[route]!.toFixed(3), "ms, status", p99(times.slice(start)).toFixed(3));
    }
    console.log("status", p99(times).toFixed(3), "ms");
    expect(folds).not.toHaveBeenCalled();
    expect(projects()).toHaveLength(0);
    const expectedChats = await Promise.all(["c", "d", "e"].map(async chat => ({
      chat, name: chat, world: world.id, worldName: world.id, head: null, behind: false,
      reason: "The world is gone from your worlds, so there is nothing to move this chat to.",
      revision: (await store.afar(() => s.headState(chat))).state.world.revision,
    })));
    expect(results.get("chatsWithGaps")).toEqual({ chats: expectedChats, unread: [] });
    const original = await store.afar(() => s.headState("c"));
    const after = await store.afar(() => s.afterHead("c"));
    const stateKey = UserStore.prototype.stateKey;
    const keys = spyOn(UserStore.prototype, "stateKey").mockImplementation(function(this: UserStore, chat, turn) {
      return stateKey.call(this, chat, turn) + "-authority";
    });
    const head = spyOn(UserStore.prototype, "projectedHead").mockReturnValue(original);
    const next = spyOn(UserStore.prototype, "projectedAfterHead").mockReturnValue(after);
    const state = spyOn(store.projections, "state").mockReturnValue(original.state);
    const desk = spyOn(store.projections, "storyDesk").mockReturnValue(undefined);
    const current = spyOn(UserProjections.prototype, "isCurrent").mockReturnValue(false);
    try {
      for (const route of compare) {
        const part = route.split("/")[2]?.split("?")[0];
        const baseline = route.startsWith("gm/parts/") ? gmPart(store, USER, "c",
          { part: part!, ...(part === "roster" && { kind: "person" }) }, null, null, () => original.state) : await read(route);
        expect(results.get(route), route).toEqual(JSON.parse(JSON.stringify(baseline)));
      }
    } finally { head.mockRestore(); next.mockRestore(); state.mockRestore(); desk.mockRestore(); keys.mockRestore(); current.mockRestore(); }
    expect(Math.max(...Object.values(latency))).toBeLessThan(15);
    expect(p99(times)).toBeLessThan(2);
  } finally {
    folds.mockRestore();
    run.mockRestore();
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
}, 60_000);
