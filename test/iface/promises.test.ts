// End-to-end tests for Task 4.69 (`4.01.md` §8.2, `4.01-means.md` §4.10, `4.01-tasks.md` 4.69 & §5.2):
// - Fold-backed Promise mark (`place.promise`) with zero FOLD_VERSION bump: stages with turn,
//   vanishes on swipe, carries on branch, and disappears if the record is struck.
// - Engine's standard dynamically driven by active `world.realism.levels` (`space`, `money`, `gear`, `vehicles`).
// - `promise` operation (single & multi, bare record never raising `placeCap`, `promise_added`, `promise_whole`, `near: true`)
//   and automatic Promise marking on making calls (`stage`, `place`, `spawn`).
// - `deliver` operation (places, people with `fill_in_detail` + org, things/vehicles; `delivered`,
//   `delivered_partly`, `deliver_unkept`, `deliver_not_promised`; past-moment occupants who moved on
//   are NEVER moved and instead recorded as `since` facts with beat hour via `deliver_stood_then`;
//   never raising `placeCap`).
// - Every surface reads Promises (`world_query`, `world_search`, `world:spot`, `world:promises`,
//   `promises`, `map_view`, `map_measure`/`map_place`/`map_door`/`map_edit` -> `needs_delivered`,
//   `readPlace`, `TreeView.node`, `isPromised`/`promiseOf`).
// - Delivery stop/resume idempotency (`begun` on `TurnLedgerStore`, `deliver_finished`, no duplicate records,
//   delivery failure keeps Promise standing).
// - `Confirm` (asked once per turn for foreground staging; background delivery waits and shows on ledger)
//   and `Never` (nothing staged/promised/delivered; Turn page/ledger reports `enginePermission: "never"`).

import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import type { AgentRef } from "../../src/shared/host-contracts";
import type { FilesPort, JsonObject } from "rp-harness/contracts";
import type { AttachMoment, Scope } from "../../src/shared/host-contracts";
import { WriteQueue } from "../../src/app/database";
import { hashJson } from "../../src/shared/hash";
import { placesMade } from "../../src/engine/places-in-play";
import { placeOfEntity } from "../../src/engine/scope";
import {
  allPromises,
  isPromised,
  mapLines,
  mapView,
  mapWording,
  promiseOf,
  SHIPPED_GUIDANCE,
  shippedTexts,
} from "../../src/iface/index";
import { compileMaps } from "../../src/shared/maps";
import { evaluateStandard, fixturesOf, PLACE_STORE_AREA, placeAt, PLACES_DEFAULTS, placeSliceOf, readPlace } from "../../src/places";
import { drawnOf } from "../../src/packs/space/core/grid-model";
import { QUEST_STORE_AREA } from "../../src/quests";
import { openStore, standing, timeDue } from "../../src/store";
import { STORY_STORE_AREA } from "../../src/story/fold";
import { Approvals } from "../../src/turn/approvals";
import { givenViews, type EventsDeps } from "../../src/turn/events";
import { TurnLedgerStore } from "../../src/turn/ledger";
import { Runs } from "../../src/turn/runs";
import { openTestPgDb } from "../helpers/pg-test";
import { CHAT, dataOf, registry, type Rig, rig, texts, USER, wordsFromFiles, world } from "./rig";

const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

const NO_LOG = { debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined };

function guidanceFiles(overrides: Record<string, string> = {}): FilesPort {
  const readOne = async (path: string): Promise<{ status: "read"; text: string } | { status: "missing" }> => {
    const clean = path.replace(/^\/+/, "");
    if (Object.hasOwn(overrides, clean)) return { status: "read", text: overrides[clean] as string };
    const f = Bun.file(join(SHIPPED_GUIDANCE, clean));
    if (await f.exists()) return { status: "read", text: await f.text() };
    return { status: "missing" };
  };
  return {
    layers: async () => [
      {
        level: "global",
        mount: "/",
        config: "RPE-global.yml",
        folders: { prompts: ".prompts", tools: ".tools", skills: ".skills" },
      },
    ],
    read: async (_scope: Scope, path: string) => readOne(path),
    list: async () => [],
    write: async () => ({ status: "ok" }),
    delete: async () => ({ status: "ok" }),
  } as unknown as FilesPort;
}

describe("4.69 (a), (b), (e), (f): promise, reads across every surface, and world:promises", () => {
  test("a place promised with a name alone is found by every read, says what is owed, and never raises placeCap", async () => {
    const r = await rig({ settings: { placeCap: 1 } });

    // Promise with a name alone (plus settled words and for beat)
    const promised = await r.call("world_apply", {
      operations: [
        {
          op: "promise",
          for: "b-04",
          things: [
            {
              name: "Kessel Tollhouse",
              kind: "place",
              in: "thornbury",
              settled: "A stone tollhouse shut since the bridge went up",
            },
          ],
          source: { from: "author" },
        },
      ],
    });
    expect(promised.error).toBeUndefined();
    wordsFromFiles(promised);
    const pText = texts(promised).join("\n");
    expect(pText).toContain("Kessel Tollhouse");
    expect(pText).toContain("is promised, for b-04");
    expect(pText).toContain("bare record was made");
    expect(pText).toContain("A stone tollhouse shut since the bridge went up");
    expect(pText).toContain("a way to it");

    // Never raises placeCap
    const state = (await r.s.stateFor(r.turn.id, null)).state;
    expect(placesMade(state.world)).toBe(0);

    // Exported helpers `isPromised(state, ref)` and `promiseOf(state, ref)` work directly on StoreState (for 4.71 look)
    const mark = allPromises(state).find((m) => m.name === "Kessel Tollhouse");
    expect(mark).toBeDefined();
    expect(isPromised(state, mark!.ref)).toBe(true);
    expect(promiseOf(state, mark!.ref)?.settled).toContain("A stone tollhouse shut since the bridge went up");

    // Promising again adds to what is settled (`promise_added`)
    const added = await r.call("world_apply", {
      operations: [
        {
          op: "promise",
          things: [{ name: "Kessel Tollhouse", settled: "The keeper's family lives in the cottage behind it" }],
          source: { from: "author" },
        },
      ],
    });
    expect(added.error).toBeUndefined();
    wordsFromFiles(added);
    expect(texts(added).join("\n")).toContain("now also holds");
    expect(texts(added).join("\n")).toContain("keeper's family");

    // `near: true` on `promise` writes nothing and returns bearings
    const beforeNear = (await r.s.changes(r.turn.id)).length;
    const near = await r.call("world_apply", {
      operations: [{ op: "promise", things: [{ name: "Kessel Tollhouse", kind: "place", in: "thornbury" }], near: true }],
    });
    expect(near.error).toBeUndefined();
    expect((await r.s.changes(r.turn.id)).length).toBe(beforeNear);
    expect((dataOf(near).operations as JsonObject[])[0]?.near).toBeDefined();

    // `world_query` finds it by name and emits `promised_line` with deliver call
    const q = await r.call("world_query", { at: "Kessel Tollhouse" });
    expect(q.error).toBeUndefined();
    const qText = texts(q).join("\n");
    expect(qText).toContain("Kessel Tollhouse");
    expect(qText).toContain("promised, not yet built");
    expect(qText).toContain('"op":"deliver"');
    expect(qText).toContain("A stone tollhouse shut since the bridge went up");

    // `world_search` finds it by name AND by words in `settled`, and marks hit promised
    const sByName = await r.call("world_search", { words: "Kessel Tollhouse" });
    expect(sByName.error).toBeUndefined();
    const sHits = dataOf(sByName).hits as JsonObject[];
    expect(sHits.some((h) => h.name === "Kessel Tollhouse" && h.promised === true)).toBe(true);
    expect(texts(sByName).join("\n")).toContain("promised, not yet built");

    const sBySettled = await r.call("world_search", { words: "bridge tollhouse" });
    expect((dataOf(sBySettled).hits as JsonObject[]).some((h) => h.name === "Kessel Tollhouse")).toBe(true);

    // `world_query { spot }` (`world:spot`) renders it in the Promised section
    const spot = await r.call("world_query", { spot: "Kessel Tollhouse" });
    expect(spot.error).toBeUndefined();
    const spotText = texts(spot).join("\n");
    expect(spotText).toContain("### Promised here, and not yet built");
    expect(spotText).toContain("Kessel Tollhouse");
    expect(spotText).toContain('"op":"deliver"');

    // `promises` read tool lists it oldest first with `for`, `turn`, `settled`, `owed`, and `deliver` call
    const listAll = await r.call("promises", {});
    expect(listAll.error).toBeUndefined();
    wordsFromFiles(listAll);
    const listText = texts(listAll).join("\n");
    expect(listText).toContain("1 Promise is outstanding");
    expect(listText).toContain("Kessel Tollhouse");
    expect(listText).toContain("for b-04");
    expect(listText).toContain("made on turn 1");
    expect(listText).toContain('"op":"deliver"');

    // `promises` filters by `at`, `for`, `turn`
    const listAt = await r.call("promises", { at: "thornbury", for: "b-04", turn: "this" });
    expect((dataOf(listAt).promises as JsonObject[]).length).toBe(1);
    const listOtherFor = await r.call("promises", { for: "b-99" });
    expect(texts(listOtherFor).join("\n")).toContain("No Promise is outstanding");

    // Places page reader (`readPlace`) and World page tree (`TreeView.node`) both report the Promise
    const at = await placeAt(r.store, USER, CHAT, r.turn.id);
    expect(at).not.toBeNull();
    const placeRecord = await readPlace(at!, mark!.id, { settings: PLACES_DEFAULTS });
    expect(placeRecord?.promise?.owed).toContain("a way to it");
    expect(placeRecord?.promise?.settled).toContain("A stone tollhouse shut since the bridge went up");

    const node = (await r.s.viewAt(r.turn.id)).node(mark!.ref);
    expect(node?.promise?.owed).toContain("a way to it");
    expect(node?.promise?.settled).toContain("A stone tollhouse shut since the bridge went up");
  });

  test("world:promises and world:promises(<where>) render via guidance/.prompts/world-promises.md", async () => {
    const pg = await openTestPgDb();
    const { db } = pg;
    const doc = world();
    const rev = hashJson(doc);
    const store = openStore({
      db,
      registry: registry(),
      worlds: (x) => (x === rev ? doc : undefined),
      areas: [STORY_STORE_AREA, QUEST_STORE_AREA, PLACE_STORE_AREA],
    });
    const writes = new WriteQueue(db, 10);
    closers.push(async () => {
      await writes.close();
      store.close();
      await pg.close();
    });
    const u = store.user(USER);
    await writes.run(() => u.createChat({ id: CHAT, world: doc.id, revision: rev }));
    const turn = await writes.run(() => u.beginTurn({ chat: CHAT, kind: "new" }));

    await writes.run(() =>
      u.addChanges(turn.id, [
        {
          lane: "engine",
          op: "place.promise",
          value: {
            ref: "place:cellar",
            id: "cellar",
            name: "The Cellar",
            what: "room",
            for: "b-02",
            settled: ["Damp stone steps and cider racks"],
            owed: ["a way to it", "its grid and fixtures"],
            at: 0,
            merge: true,
          },
          by: "author",
          handle: "a-1",
          standing: "established",
          precision: null,
          source: "author",
          cite: null,
          job: null,
        },
        {
          lane: "engine",
          op: "place.promise",
          value: {
            ref: "place:market_square",
            id: "market_square",
            name: "Market Square",
            what: "place",
            for: "b-05",
            settled: ["Cobblestones around the pump"],
            owed: ["its grid and fixtures"],
            at: 10,
            merge: true,
          },
          by: "author",
          handle: "a-1",
          standing: "established",
          precision: null,
          source: "author",
          cite: null,
          job: null,
        },
      ]),
    );

    const deps = {
      db,
      writes,
      store,
      runs: {} as EventsDeps["runs"],
      files: guidanceFiles(),
      sources: {} as EventsDeps["sources"],
      loreIndex: {} as EventsDeps["loreIndex"],
      notes: {} as EventsDeps["notes"],
      suggestions: {} as EventsDeps["suggestions"],
      tools: async () => [],
      proposals: () => ({ suggested: async () => null }),
      now: () => 0,
      jobEnded: async () => undefined,
      jobTold: () => undefined,
      due: timeDue(store),
      kept: () => null,
      log: NO_LOG,
    } satisfies EventsDeps;

    const scope: Scope = { user: USER, chat: CHAT, session: "s-1", turn: turn.id };
    const agent: AgentRef = { id: "clerk-1", definition: "clerk" };
    const moment: AttachMoment = { task: "deliver", purpose: "deliver" };

    const views = await givenViews(deps, scope, agent, ["world:promises", "world:promises(cellar)"], moment);
    const allView = views.find((v) => v.ref === "world:promises")?.text ?? "";
    expect(allView).toContain("### Promised, and not yet built");
    expect(allView).toContain("The Cellar [cellar] (room)");
    expect(allView).toContain("Market Square [market_square] (place)");
    expect(allView).toContain('"op":"deliver"');

    const filteredView = views.find((v) => v.ref === "world:promises(cellar)")?.text ?? "";
    expect(filteredView).toContain("The Cellar [cellar]");
    expect(filteredView).not.toContain("Market Square [market_square]");
    expect(filteredView).toContain("1 more are outstanding elsewhere; promises lists them all.");
  });
});

describe("4.69 (e): map tools on a promised room with no grid answer needs_delivered and make nothing up", () => {
  test("map_measure, map_view, map_place, map_door, and map_edit respect a promised place without inventing a grid", async () => {
    const wording = await mapWording(shippedTexts());
    const r = await rig({ map: mapView(wording) });

    await r.call("world_apply", {
      operations: [
        {
          op: "promise",
          things: [{ name: "Attic Loft", kind: "room", in: "thornbury", settled: "Low rafters and dusty trunks" }],
          source: { from: "author" },
        },
      ],
    });

    const beforeChanges = (await r.s.changes(r.turn.id)).length;

    // `map_measure` answers `needs_delivered` naming the deliver call and makes nothing up
    const measured = await r.call("map_measure", { at: "Attic Loft", from: [2, 2], to: [5, 5] });
    const mText = texts(measured).join("\n");
    expect(mText).toContain("map_measure needs Attic Loft itself, and Attic Loft is promised, not yet built");
    expect(mText).toContain("Nothing was made up in its place.");
    expect(mText).toContain('"op":"deliver"');
    expect(mText).toContain("Low rafters and dusty trunks");

    // `map_view` reports what is settled and owed
    const viewed = await r.call("map_view", { at: "Attic Loft" });
    const vText = texts(viewed).join("\n");
    expect(vText).toContain("Attic Loft");
    expect(vText).toContain("promised, not yet built");
    expect(vText).toContain("Low rafters and dusty trunks");

    // `map_place`, `map_door`, `map_edit` refuse cleanly with `needs_delivered` and write 0 changes
    const placed = await r.call("map_place", {
      at: "Attic Loft",
      pieces: [{ who: "bram", square: [2, 2] }],
      source: { from: "gm" },
    });
    expect(placed.error).toBe(true);
    expect(texts(placed).join("\n")).toContain("map_place needs Attic Loft itself");
    expect(texts(placed).join("\n")).toContain('"op":"deliver"');

    const doored = await r.call("map_door", { at: "Attic Loft", door: [2, 1], state: "locked", source: { from: "gm" } });
    expect(doored.error).toBe(true);
    expect(texts(doored).join("\n")).toContain("map_door needs Attic Loft itself");

    const edited = await r.call("map_edit", {
      at: "Attic Loft",
      strokes: [{ symbol: "#", squares: [[2, 2]] }],
      source: { from: "gm" },
    });
    expect(edited.error).toBe(true);
    expect(texts(edited).join("\n")).toContain("map_edit needs Attic Loft itself");

    // Zero changes recorded by any of those calls
    expect((await r.s.changes(r.turn.id)).length).toBe(beforeChanges);
  });
});

describe("4.69 (c), (d): deliver builds from settled, records since facts without moving moved-on people, and clears mark", () => {
  test("deliver builds a promised place in full, never moves someone who moved on, removes Promise mark, and leaves placeCap untouched", async () => {
    const r = await rig({
      beatHour: () => "2031-03-01 09:30",
      settings: { placeCap: 1 },
    });

    // 1. Promise a place with name alone
    const p = await r.call("world_apply", {
      operations: [
        {
          op: "promise",
          for: "b-07",
          things: [{ name: "Boathouse", kind: "venue", in: "thornbury", settled: "Weathered cedar boathouse by the weir" }],
          source: { from: "author" },
        },
      ],
    });
    expect(p.error).toBeUndefined();
    const state1 = (await r.s.stateFor(r.turn.id, null)).state;
    const boathouse = allPromises(state1).find((m) => m.name === "Boathouse")!;
    expect(boathouse).toBeDefined();

    // Move `tam` into Boathouse now, while `bram` stays at `common_room` (moved on since beat b-07!)
    await r.call("world_apply", {
      operations: [{ op: "move", who: "tam", to: boathouse.id, source: { from: "prose", message: "m-1" } }],
    });
    expect(placeOfEntity((await r.s.stateFor(r.turn.id, null)).state.world, "bram")).toBe("common_room");
    expect(placeOfEntity((await r.s.stateFor(r.turn.id, null)).state.world, "tam")).toBe(boathouse.id);

    // 2. Partial delivery (grid + fixtures, no way yet) -> `delivered_partly`, Promise stays for "a way to it"
    const partial = await r.call("world_apply", {
      operations: [
        {
          op: "deliver",
          name: "Boathouse",
          size: [8, 6],
          features: [{ name: "slipway", square: [4, 2] }],
          present: [
            { who: "tam", square: [3, 3] },
            { who: "bram", square: [5, 3] }, // Bram moved on -> must NOT be moved!
          ],
          source: { from: "lore", entry: "e-12" },
        },
      ],
    });
    expect(partial.error).toBeUndefined();
    wordsFromFiles(partial);
    const partialText = texts(partial).join("\n");
    expect(partialText).toContain("Bram has moved on from Boathouse since, and nobody was moved");
    expect(partialText).toContain("2031-03-01 09:30");
    expect(partialText).toContain("is built as far as this");
    expect(partialText).toContain("Still owed: a way to it");

    // Verify Bram was NOT moved, Tam IS on the grid, and Boathouse has a `since` fact for Bram!
    const state2 = (await r.s.stateFor(r.turn.id, null)).state;
    expect(placeOfEntity(state2.world, "bram")).toBe("common_room");
    expect(placeOfEntity(state2.world, "tam")).toBe(boathouse.id);
    expect(state2.world.entities.tam?.fields).toMatchObject({ x: 2, y: 2 });
    const sinceFacts = standing(state2, boathouse.ref).filter((f) => f.part === "since");
    expect(sinceFacts.some((f) => f.value.includes("Bram") && f.value.includes("2031-03-01 09:30"))).toBe(true);

    // 3. Deliver with an unkept destination -> `deliver_unkept`, Promise stays
    const unkept = await r.call("world_apply", {
      operations: [
        {
          op: "deliver",
          name: "Boathouse",
          ways: [{ to: "Nonexistent Harbor" }],
          source: { from: "author" },
        },
      ],
    });
    expect(unkept.error).toBeUndefined();
    expect(texts(unkept).join("\n")).toContain("could not be kept: way to Nonexistent Harbor");
    expect(isPromised((await r.s.stateFor(r.turn.id, null)).state, boathouse.ref)).toBe(true);

    // 4. Complete delivery by giving a valid way -> Promise mark is removed!
    const done = await r.call("world_apply", {
      operations: [
        {
          op: "deliver",
          name: "Boathouse",
          ways: [{ to: "market_square", minutes: 6 }],
          source: { from: "author" },
        },
      ],
    });
    expect(done.error).toBeUndefined();
    wordsFromFiles(done);
    const doneText = texts(done).join("\n");
    expect(doneText).toContain("Boathouse");
    expect(doneText).toContain("It is no longer promised.");

    const finalState = (await r.s.stateFor(r.turn.id, null)).state;
    expect(isPromised(finalState, boathouse.ref)).toBe(false);
    expect(placesMade(finalState.world)).toBe(0);

    // 5. Delivering again when whole emits `deliver_not_promised` (whole); unknown emits `deliver_not_promised` (unknown)
    const again = await r.call("world_apply", {
      operations: [{ op: "deliver", name: "Boathouse", source: { from: "author" } }],
    });
    expect(texts(again).join("\n")).toContain("Boathouse is not promised: it stands whole. Nothing was built.");

    const unknown = await r.call("world_apply", {
      operations: [{ op: "deliver", name: "Phantom Tower", source: { from: "author" } }],
    });
    expect(texts(unknown).join("\n")).toContain("Phantom Tower is not promised: nothing in the world goes by that name");
  });

  test("engine standard adapts dynamically to realism levels and delivers people with fill_in_detail", async () => {
    // 1. With space=0, a place already meets the standard -> `promise_whole`
    const noSpaceDoc = world();
    noSpaceDoc.realism.levels.space = 0;
    const r0 = await rig({}, noSpaceDoc);
    const whole = await r0.call("world_apply", {
      operations: [{ op: "promise", things: [{ name: "Quiet Clearing", kind: "place", in: "thornbury" }], source: { from: "author" } }],
    });
    expect(whole.error).toBeUndefined();
    expect(texts(whole).join("\n")).toContain("stands whole already: nothing of it is owed, so nothing was promised.");

    // 2. Promising a person with money>0 and gear>0 marks them owed, and deliver places + materializes them
    const r = await rig();
    const pp = await r.call("world_apply", {
      operations: [
        {
          op: "promise",
          things: [{ name: "Clara Hollis", kind: "person", settled: "Ferryman at the south landing" }],
          source: { from: "author" },
        },
      ],
    });
    expect(pp.error).toBeUndefined();
    const state1 = (await r.s.stateFor(r.turn.id, null)).state;
    const personMark = allPromises(state1).find((m) => m.name === "Clara Hollis")!;
    expect(personMark).toBeDefined();
    expect(personMark.owed).toContain("where they stand");
    expect(personMark.owed).toContain("their money");
    expect(personMark.owed).toContain("what they carry");

    const dp = await r.call("world_apply", {
      operations: [
        {
          op: "deliver",
          name: "Clara Hollis",
          at: "market_square",
          fields: { wealth: "modest", cash: 25 },
          source: { from: "author" },
        },
      ],
    });
    expect(dp.error).toBeUndefined();
    const state2 = (await r.s.stateFor(r.turn.id, null)).state;
    expect(placeOfEntity(state2.world, personMark.id)).toBe("market_square");
    expect(state2.world.entities[personMark.id]?.fields.cash).toBe(25);
  });

  test("swiping the turn that promised a place removes the Promise off the path; branching carries it", async () => {
    const r = await rig();
    await r.call("world_apply", {
      operations: [{ op: "promise", things: [{ name: "Watchtower", kind: "place", in: "thornbury" }], source: { from: "author" } }],
    });
    expect(allPromises((await r.s.stateFor(r.turn.id, null)).state).some((m) => m.name === "Watchtower")).toBe(true);

    // Tie the turn to message m-1 (hash h-1) so it joins the chat path
    await r.writes.run(() => {
      r.s.tieTurn(r.turn.id, { message: "m-1", hash: "h-1" });
    });

    // Branch / next turn from this turn carries the Promise
    const child = await r.writes.run(() => r.s.beginTurn({ chat: CHAT, kind: "new" }));
    expect(allPromises((await r.s.stateFor(child.id, null)).state).some((m) => m.name === "Watchtower")).toBe(true);

    // Swipe of message m-1 takes the Promise off the path with it!
    const swiped = await r.writes.run(() => r.s.beginTurn({ chat: CHAT, kind: "swipe", target: "m-1" }));
    expect(allPromises((await r.s.stateFor(swiped.id, null)).state).length).toBe(0);
  });
});

describe("4.69 (g), (h): begun delivery resume idempotency, failure handling, Confirm, and Never", () => {
  test("a delivery cut by a stop is marked begun on the ledger and finished cleanly on the next call without duplicating", async () => {
    const pg = await openTestPgDb();
    const { db } = pg;
    const doc = world();
    const rev = hashJson(doc);
    const store = openStore({
      db,
      registry: registry(),
      worlds: (x) => (x === rev ? doc : undefined),
      areas: [STORY_STORE_AREA, QUEST_STORE_AREA, PLACE_STORE_AREA],
    });
    const writes = new WriteQueue(db, 10);
    closers.push(async () => {
      await writes.close();
      store.close();
      await pg.close();
    });
    const runs = new Runs(db, writes);
    const ledger = new TurnLedgerStore({
      db,
      writes,
      store,
      runs,
      files: guidanceFiles(),
      windows: () => ({ read: async () => undefined, list: async () => [] }),
      live: () => ({ waiting: async () => [], running: () => [] }),
      now: () => 1_700_000_000_000,
      log: NO_LOG,
    });

    const u = store.user(USER);
    await writes.run(() => u.createChat({ id: CHAT, world: doc.id, revision: rev }));
    const turn = await writes.run(() => u.beginTurn({ chat: CHAT, kind: "new" }));
    await writes.run((d) =>
      ledger.beginTurn(d, {
        user: USER,
        chat: CHAT,
        session: "s-1",
        turn: turn.id,
        message: { text: "Go to the kiln.", id: "m-1", kind: "new", whole: true, speaker: null, target: null, swipe: null, workflow: null, feedback: null, received: 1_700_000_000_000 },
      }),
    );

    const r = await rig({
      store: u,
      env: store.env,
      writes,
      begunDeliveries: (user, chat) => ledger.begunDeliveriesOfChat(user, chat),
      finishBegunDelivery: async (user, chat, ref) => {
        await ledger.clearDeliveryBegun(user, chat, ref);
        await ledger.clearDeliveryFailure(user, chat, ref);
      },
    });
    // Point rig's turn to our ledger-backed turn
    r.turn.id = turn.id;

    // 1. Promise "Brick Kiln"
    await r.call("world_apply", {
      operations: [{ op: "promise", things: [{ name: "Brick Kiln", kind: "venue", in: "thornbury", settled: "Red brick dome" }], source: { from: "author" } }],
    });
    const mark = allPromises((await u.stateFor(turn.id, null)).state).find((m) => m.name === "Brick Kiln")!;

    // 2. Partial delivery lays the grid, then a stop interrupts before the way is laid -> marked `begun` on ledger
    await r.call("world_apply", {
      operations: [{ op: "deliver", name: "Brick Kiln", size: [8, 6], features: [{ name: "kiln dome", square: [4, 3] }], source: { from: "author" } }],
    });
    await ledger.markDeliveryBegun(USER, turn.id, mark.ref, "stopped mid-delivery");

    // `promises` and `ledger.read()` both show `begun: true`
    const listed = await r.call("promises", {});
    expect(texts(listed).join("\n")).toContain("A delivery was begun and not finished.");
    const snapBegun = await ledger.read(USER, CHAT, turn.id);
    expect(snapBegun.promises.find((p) => p.ref === mark.ref)?.begun).toBe(true);

    // Also verify a failed delivery keeps the Promise standing and surfaces `error` on ledger
    await ledger.recordDeliveryFailure(USER, turn.id, mark.ref, "provider timed out");
    const snapFailed = await ledger.read(USER, CHAT, turn.id);
    expect(snapFailed.promises.find((p) => p.ref === mark.ref)?.error).toBe("provider timed out");
    expect(snapFailed.promises.find((p) => p.ref === mark.ref)?.delivered).toBe(false);

    // 3. Next `deliver` finishes it idempotently (no duplicate places/routes), emits `deliver_finished` + `delivered`, clears `begun` & `error`
    const routesBefore = Object.keys(store.env.registry.context(doc, (await u.stateFor(turn.id, null)).state.world).world.routes).length;
    const finished = await r.call("world_apply", {
      operations: [{ op: "deliver", name: "Brick Kiln", ways: [{ to: "market_square", minutes: 4 }], source: { from: "author" } }],
    });
    expect(finished.error).toBeUndefined();
    wordsFromFiles(finished);
    const finText = texts(finished).join("\n");
    expect(finText).toContain("a delivery of Brick Kiln was begun before and not finished. This call finished it; nothing was built twice.");
    expect(finText).toContain("It is no longer promised.");

    const finalState = (await u.stateFor(turn.id, null)).state;
    expect(isPromised(finalState, mark.ref)).toBe(false);
    // Exactly one route added, zero duplicate Brick Kiln places
    const finalCtx = store.env.registry.context(doc, finalState.world);
    const routesAfter = Object.keys(finalCtx.world.routes).length;
    expect(routesAfter).toBe(routesBefore + 1);
    const kilnPlaces = Object.values(finalCtx.world.places).filter((p) => p.name === "Brick Kiln");
    expect(kilnPlaces.length).toBe(1);

    const snapDone = await ledger.read(USER, CHAT, turn.id);
    const donePromise = snapDone.promises.find((p) => p.ref === mark.ref);
    expect(donePromise?.delivered).toBe(true);
    expect(donePromise?.begun).toBeUndefined();
    expect(donePromise?.error).toBeUndefined();
  });

  test("at Never on the engine lane nothing is staged, promised, or delivered, and ledger reports enginePermission: never; at Confirm staging asks once per turn while background delivery waits", async () => {
    // 1. At `Never`: stage, promise, and deliver are all held back, recording 0 changes
    const r = await rig();
    const neverPerms = { engine: { lane: "engine", setting: "never" as const } };
    const held = await r.call(
      "world_apply",
      {
        operations: [
          { op: "stage", name: "Blocked Hall", kind: "room", in: "thornbury", source: { from: "author" } },
          { op: "promise", things: [{ name: "Blocked Shed", kind: "place", in: "thornbury" }], source: { from: "author" } },
        ],
      },
      undefined,
      neverPerms,
    );
    expect(held.error).toBeUndefined();
    expect((await r.s.changes(r.turn.id)).length).toBe(0);
    expect(allPromises((await r.s.stateFor(r.turn.id, null)).state).length).toBe(0);
    expect(texts(held).join("\n")).toContain("allows no writes");

    // 2. TurnLedgerStore reads `permissions.engine: never` from config (driving the Turn page top banner)
    const pg = await openTestPgDb();
    const { db } = pg;
    const doc = world();
    const rev = hashJson(doc);
    const store = openStore({
      db,
      registry: registry(),
      worlds: (x) => (x === rev ? doc : undefined),
      areas: [STORY_STORE_AREA, QUEST_STORE_AREA, PLACE_STORE_AREA],
    });
    const writes = new WriteQueue(db, 10);
    closers.push(async () => {
      await writes.close();
      store.close();
      await pg.close();
    });
    const runs = new Runs(db, writes);
    const u = store.user(USER);
    await writes.run(() => u.createChat({ id: CHAT, world: doc.id, revision: rev }));
    const turn = await writes.run(() => u.beginTurn({ chat: CHAT, kind: "new" }));

    const neverFiles = guidanceFiles({ "RPE-global.yml": "permissions:\n  engine: never\n" });
    const neverLedger = new TurnLedgerStore({
      db,
      writes,
      store,
      runs,
      files: neverFiles,
      windows: () => ({ read: async () => undefined, list: async () => [] }),
      live: () => ({ waiting: async () => [], running: () => [] }),
      now: () => 1_700_000_000_000,
      log: NO_LOG,
    });
    await writes.run((d) =>
      neverLedger.beginTurn(d, {
        user: USER,
        chat: CHAT,
        session: "s-1",
        turn: turn.id,
        message: { text: "Hello", id: "m-1", kind: "new", whole: true, speaker: null, target: null, swipe: null, workflow: null, feedback: null, received: 1_700_000_000_000 },
      }),
    );
    const snapNever = await neverLedger.read(USER, CHAT, turn.id);
    expect(snapNever.enginePermission).toBe("never");

    // 3. At `Confirm`: foreground staging asks once per turn; background delivery job waits and surfaces `waitingConfirm`
    const confirmFiles = guidanceFiles({ "RPE-global.yml": "permissions:\n  engine: confirm\n" });
    const approvals = new Approvals({
      db,
      writes,
      files: confirmFiles,
      log: NO_LOG,
      now: () => 1_700_000_000_000,
      deliver: async () => ({ answered: true }),
    });
    const scope = { user: USER, chat: CHAT, session: "s-1", turn: turn.id };
    expect(await approvals.permission(scope, "engine")).toBe("confirm");

    // First foreground staging ask -> waits (returns undefined)
    const firstAsk = await approvals.asked(scope, {
      id: "ap-stage-1",
      agent: { id: "gm-1", definition: "gm" },
      callId: "c-1",
      tool: "world_apply",
      lane: "engine",
      args: { operations: [{ op: "stage", name: "Hall A", kind: "room", in: "thornbury" }] },
      at: 1_700_000_000_000,
    });
    expect(firstAsk).toBeUndefined();
    expect((await approvals.ofTurn(USER, CHAT, turn.id)).length).toBe(1);

    // User approves the turn's staging once
    await approvals.answer(USER, "ap-stage-1", { go: true });

    // Second foreground staging ask on the same turn -> auto-proceeds without asking again!
    const secondAsk = await approvals.asked(scope, {
      id: "ap-stage-2",
      agent: { id: "gm-1", definition: "gm" },
      callId: "c-2",
      tool: "world_apply",
      lane: "engine",
      args: { operations: [{ op: "promise", things: [{ name: "Hall B", kind: "room", in: "thornbury" }] }] },
      at: 1_700_000_000_100,
    });
    expect(secondAsk).toEqual({ go: true });

    // Background delivery job (`agent.job` set, `deliver` op) ALWAYS waits on Confirm!
    await writes.run(() =>
      u.addChanges(turn.id, [
        {
          lane: "engine",
          op: "place.promise",
          value: {
            ref: "place:cellar",
            id: "cellar",
            name: "The Cellar",
            what: "room",
            settled: ["Cold stone"],
            owed: ["its grid and fixtures"],
            at: 0,
            merge: true,
          },
          by: "author",
          handle: "a-1",
          standing: "established",
          precision: null,
          source: "author",
          cite: null,
          job: null,
        },
      ]),
    );
    const bgAsk = await approvals.asked(scope, {
      id: "ap-deliver-1",
      agent: { id: "clerk-h1", definition: "clerk", job: "job-deliver-1" },
      callId: "c-3",
      tool: "world_apply",
      lane: "engine",
      args: { operations: [{ op: "deliver", name: "The Cellar", size: [8, 6] }] },
      at: 1_700_000_000_200,
    });
    expect(bgAsk).toBeUndefined();

    const confirmLedger = new TurnLedgerStore({
      db,
      writes,
      store,
      runs,
      files: confirmFiles,
      windows: () => ({ read: async () => undefined, list: async () => [] }),
      live: () => ({ waiting: async () => [], running: () => [] }),
      now: () => 1_700_000_000_500,
      log: NO_LOG,
    });
    const snapConfirm = await confirmLedger.read(USER, CHAT, turn.id);
    expect(snapConfirm.enginePermission).toBe("confirm");
    expect(snapConfirm.promises.find((p) => p.ref === "place:cellar")?.waitingConfirm).toBe(true);
  });

  test("evaluateStandard counts built-in drawn fixtures on promised rooms (and still flags void-only rooms as owing fixtures)", async () => {
    const rawDoc = world();
    // Room A: grid authored directly with built-in fixture terrain ("table") and no custom map legend overrides.
    rawDoc.places.fixture_room = { id: "fixture_room", name: "Fixture Room", parent: "thornbury", grid: "fixture_room", fields: {} };
    rawDoc.routes.to_fixture_room = { id: "to_fixture_room", from: "thornbury", to: "fixture_room", bidirectional: true, modes: { walk: { minutes: 1 } } };
    rawDoc.grids.fixture_room = {
      id: "fixture_room",
      width: 4,
      height: 4,
      terrain: [
        "wall", "wall", "wall", "wall",
        "wall", "table", "floor", "wall",
        "wall", "floor", "floor", "wall",
        "wall", "door", "wall", "wall",
      ],
      blocked: [0, 1, 2, 3, 4, 5, 7, 8, 11, 12, 14, 15],
      zones: {},
    };
    // Room B: irregular room with only walls, floor, door, and void padding (" ") — no real fixtures!
    rawDoc.places.bare_room = { id: "bare_room", name: "Bare Room", parent: "thornbury", fields: {} };
    rawDoc.routes.to_bare_room = { id: "to_bare_room", from: "thornbury", to: "bare_room", bidirectional: true, modes: { walk: { minutes: 1 } } };
    rawDoc.maps.bare_room_map = {
      id: "bare_room_map",
      scope: "bare_room",
      size: [5, 4],
      layout: [
        "#### ",
        "#..##",
        "#...#",
        "##+##",
      ],
      legend: {},
    };
    const doc = compileMaps(rawDoc);

    const r = await rig({}, doc);
    const state = (await r.s.stateFor(r.turn.id, null)).state;
    const ctx = r.store.env.registry.context(doc, state.world);

    const drawnFixture = drawnOf(ctx.world, "fixture_room", undefined, ctx.state);
    expect(drawnFixture).not.toBeNull();
    expect(fixturesOf(drawnFixture!).length).toBeGreaterThan(0);
    expect(evaluateStandard(state, ctx, "place:fixture_room")).not.toContain("its fixtures");

    // Empty room with only walls, floor, door, and void spaces still owes `"its fixtures"`.
    expect(drawnOf(ctx.world, "bare_room", undefined, ctx.state)).not.toBeNull();
    expect(evaluateStandard(state, ctx, "place:bare_room")).toContain("its fixtures");
  });
});
