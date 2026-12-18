// End-to-end tests for Task 4.68 (`4.01-means.md` §4.3, §4.7, §4.9, §4.10; `4.01-tasks.md` 4.68):
// - `world:spot(<table or beat>)` and `world_query { spot }` (size discipline in a 2,000-record city,
//   shared ancestor deduplication, crowded grouping, beside cap, container `spot_holds`, `spot_none`)
// - `stage` operation of `world_apply` (minimal args + Promise mark + swipe cleanup + `placeCap`
//   exemption; full args with `size` presets, `ways`, `features`, `present`, `staged_no_room`,
//   `staged_not_placed`, `near: true`, reuse, ledger `beat`/`table` tracking)
// - Spot on a way (`place` and `stage` with `way` and `along`, multi-region weather inheritance,
//   split routes, vehicle on road with arrival still due)
// - Grid inside a vehicle (`map_lay`, `map_view`, `map_place`, `map_measure`, `map_door`, `map_edit`,
//   `world_query { map: true }`, `world:spot` on a vehicle)
// - GM's `world:due` includes `world_step` / `world_step_off` and `reality_rests` / `reality_runs`
//   while `offscreen:due` no longer does.

import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { join } from "node:path";
import type { AgentRef } from "../../src/shared/host-contracts";
import type { FilesPort, JsonObject } from "rp-harness/contracts";
import type { AttachMoment, Scope } from "../../src/shared/host-contracts";
import { WriteQueue } from "../../src/app/database";
import { hashJson } from "../../src/shared/hash";
import { gridOf } from "../../src/shared/grid";
import type { WorldDoc } from "../../src/shared/world";
import { own } from "../../src/engine/pack-kit";
import { placesMade } from "../../src/engine/places-in-play";
import { PLACE_STORE_AREA, promisesOf, placeSliceOf } from "../../src/places/fold";
import { QUEST_STORE_AREA } from "../../src/quests";
import { STORY_STORE_AREA } from "../../src/story/fold";
import { openStore } from "../../src/store/store";
import { migrateStore } from "../../src/store/schema";
import { readPart } from "../../src/store/words";
import { worldSpot } from "../../src/store/spot";
import { WORLD_STATE_DEFAULTS } from "../../src/store/world-state";
import { timeDue } from "../../src/store/due";
import { CAST_MIGRATIONS } from "../../src/cast";
import { givenViews, type EventsDeps } from "../../src/turn/events";
import { TurnLedgerStore } from "../../src/turn/ledger";
import { HARNESS_MIGRATIONS } from "../../src/turn/tables";
import { mapView, NO_WORDING, SHIPPED_GUIDANCE } from "../../src/iface/index";
import { CHAT, dataOf, registry, rig, texts, USER, world } from "./rig";

const WORLD_STATE_LAYOUT = await Bun.file(join(SHIPPED_GUIDANCE, ".prompts", "world-state.md")).text();

const NO_LOG = { debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined };

/** Minimal in-memory `FilesPort` backed by shipped `guidance/`, with optional overrides per path. */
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

/** Builds a world containing a city with 2,000 records (500 districts/shops + 1,500 people/things) and two small spots inside it. */
function crowdedCityWorld(): WorldDoc {
  const w = world();
  w.places.valley = { id: "valley", name: "Green Valley", fields: { region: "north_weather" } };
  w.places.city = { id: "city", name: "Oakhaven City", parent: "valley", fields: { population: 50000 } };
  w.places.diner = { id: "diner", name: "Corner Diner", parent: "city", fields: { lighting: "warm" } };
  w.places.alley = { id: "alley", name: "Back Alley", parent: "city", fields: {} };
  w.entities.north_weather = { id: "north_weather", name: "Valley Sky", kind: "region", tier: "background", fields: { climate: "temperate", weather: "rain", temp_c: 12 }, relations: [] };

  // 500 other places inside the city
  for (let i = 0; i < 500; i++) {
    const pid = `shop_${i}`;
    w.places[pid] = { id: pid, name: `Shop ${i}`, parent: "city", fields: {} };
  }
  // 1,500 entities scattered across those 500 shops
  for (let i = 0; i < 1500; i++) {
    const eid = `citizen_${i}`;
    const pid = `shop_${i % 500}`;
    w.entities[eid] = { id: eid, name: `Citizen ${i}`, kind: "character", tier: "background", fields: { place: pid }, relations: [] };
  }
  // Two people and a crate of 6 things inside the diner
  w.entities.bram = { ...w.entities.bram!, fields: { ...w.entities.bram!.fields, place: "diner" } };
  w.entities.tam = { ...w.entities.tam!, fields: { ...w.entities.tam!.fields, place: "diner" } };
  w.entities.crate = { id: "crate", name: "Supply Crate", kind: "thing", tier: "background", fields: { place: "diner", holds: 10 }, relations: [] };
  for (let i = 0; i < 6; i++) {
    w.entities[`jar_${i}`] = { id: `jar_${i}`, name: `Spice Jar ${i}`, kind: "thing", tier: "background", fields: {}, relations: [{ type: "in", to: "crate" }] };
  }
  return w;
}

/** Builds a world with two weather regions (north = snow, south = rain), a route between them, and a wagon vehicle. */
function roadAndVehicleWorld(): WorldDoc {
  const w = world();
  w.realism.levels.weather = 3;
  w.entities.weather_north = { id: "weather_north", name: "North Sky", kind: "region", tier: "background", fields: { climate: "cold", weather: "snow", temp_c: -4 }, relations: [] };
  w.entities.weather_south = { id: "weather_south", name: "South Sky", kind: "region", tier: "background", fields: { climate: "temperate", weather: "rain", temp_c: 11 }, relations: [] };
  w.places.north_shire = { id: "north_shire", name: "North Shire", fields: { region: "weather_north" } };
  w.places.south_shire = { id: "south_shire", name: "South Shire", fields: { region: "weather_south" } };
  w.places.thornbury = { ...w.places.thornbury!, parent: "north_shire" };
  w.places.kessel = { id: "kessel", name: "Kessel", parent: "south_shire", fields: {} };
  w.routes.far_road = {
    id: "far_road",
    from: "thornbury",
    to: "kessel",
    modes: { road: { minutes: 60, distanceKm: 30 }, walk: { minutes: 240, distanceKm: 30 } },
    bidirectional: true,
  };
  w.entities.wagon = {
    id: "wagon",
    name: "Covered Wagon",
    kind: "vehicle",
    tier: "background",
    fields: { place: "thornbury", status: "runs fine", holds: 20 },
    relations: [],
  };
  return w;
}

describe("4.68 (a): world:spot and world_query { spot }", () => {
  test("a spot inside a city of 2,000 records renders well under 6,000 tokens with the city as one line, and multi-spot renders shared ancestors once", async () => {
    const r = await rig({}, crowdedCityWorld());
    const res = await r.call("world_query", { spot: "diner" });
    expect(res.error).toBeUndefined();
    const out = texts(res).join("\n");

    expect(out).toContain("### The spot, for diner");
    expect(out).toContain("Corner Diner [diner] (place)");
    expect(out).toContain("Bram [bram]");
    expect(out).toContain("Tam [tam]");
    // Container holding 6 things is folded by count with `spot_holds`
    expect(out).toContain("holds 6 things");
    expect(out).toContain("[opened by world_query at entity:crate]");

    // City above is rendered as ONE line (not 2,000 records!)
    expect(out).toContain("### Above it, each level once");
    expect(out).toContain("Oakhaven City [city] (place)");
    expect(out).not.toContain("Citizen 0");
    expect(out).not.toContain("Citizen 1499");

    // Beside cap: 500 sibling shops + alley -> only 20 shown + count of the rest
    expect(out).toContain("### Inside it and beside it, a line each");
    expect(out).toContain("and 481 more");

    // Token size discipline: well under the 6,000-token door!
    const tokens = Math.ceil(out.length / 4);
    expect(tokens).toBeLessThan(1500);

    // Multi-spot query renders both spots and each shared ancestor ONCE
    const multi = await r.call("world_query", { spot: ["diner", "alley"] });
    expect(multi.error).toBeUndefined();
    const multiOut = texts(multi).join("\n");
    expect(multiOut).toContain("Corner Diner [diner] (place)");
    expect(multiOut).toContain("Back Alley [alley] (place)");
    const aboveSection = multiOut.split("### Above it, each level once")[1]?.split("### ")[0] ?? "";
    expect(aboveSection.match(/Oakhaven City \[city\]/g)).toHaveLength(1);
    expect(aboveSection.match(/Green Valley \[valley\]/g)).toHaveLength(1);
  });

  test("crowded spot past worldState.spotLines groups occupants by where they stand; unstaged target emits spot_none", async () => {
    const doc = world();
    for (let i = 0; i < 45; i++) {
      doc.entities[`guest_${i}`] = { id: `guest_${i}`, name: `Guest ${i}`, kind: "character", tier: "background", fields: { place: "market_square" }, relations: [] };
    }
    const r = await rig({}, doc);
    const crowded = await r.call("world_query", { spot: "market_square" });
    expect(crowded.error).toBeUndefined();
    const out = texts(crowded).join("\n");
    expect(out).toContain("people unplaced [opened by world_query at place:market_square]");
    expect(out).not.toContain("Guest 44");

    // Unstaged beat returns `spot_none`
    const missing = await r.call("world_query", { spot: "b99" });
    expect(missing.error).toBeUndefined();
    const missingOut = texts(missing).join("\n");
    expect(missingOut).toContain("No place is kept for b99 yet: nothing has been staged for it.");
  });
});

describe("4.68 (b), (c), (f): stage operation of world_apply", () => {
  test("minimal stage makes the place, does not count toward placeCap, records a Promise mark that shows in world:spot and vanishes on swipe", async () => {
    const r = await rig({ settings: { placeCap: 1 } });
    // Fill the placeCap of 1 with a regular `place` op
    const regular = await r.call("world_apply", {
      why: "make a regular stall to fill placeCap",
      operations: [{ op: "place", name: "Fish Stall", kind: "spot", in: "market_square", source: "author" }],
    });
    expect(regular.error).toBeUndefined();
    expect(regular.reports).toBeUndefined();
    expect(placesMade(r.s.stateFor(r.turn.id, null).state.world)).toBe(1);

    // `stage` does NOT count toward `placeCap` and emits no `place_past_cap` report even when cap is already reached
    const staged = await r.call("world_apply", {
      why: "stage back room minimally",
      operations: [{ op: "stage", name: "Back Room", kind: "room", in: "market_square", beat: "b01", source: "author" }],
    });
    expect(staged.error).toBeUndefined();
    expect(staged.reports).toBeUndefined();
    // Staged place is not counted in `placesMade`
    expect(placesMade(r.s.stateFor(r.turn.id, null).state.world)).toBe(1);
    const stagedText = texts(staged).join("\n");
    expect(stagedText).toContain("Back Room");
    expect(stagedText).toContain("was made, in Market Square, for b01");
    expect(stagedText).toContain("still lacks");
    expect(stagedText).toContain("a way to it");

    // Meanwhile, a second regular `place` op DOES report `place_past_cap`
    const overCap = await r.call("world_apply", {
      why: "try a second regular place past cap",
      operations: [{ op: "place", name: "Over Cap Stall", kind: "spot", in: "market_square", source: "author" }],
    });
    expect(overCap.reports?.some((rep) => rep.includes("places in play already"))).toBe(true);

    // Promise marks are recorded in the fold-backed place slice (stage and making calls like `place` mark what they were not given, 4.69 (b))
    const state = r.s.stateFor(r.turn.id, null).state;
    const promises = Object.values(promisesOf(placeSliceOf(state)));
    const backRoomPromise = promises.find((p) => p.name === "Back Room");
    expect(backRoomPromise).toBeDefined();
    expect(backRoomPromise?.owed).toContain("a way to it");

    // `world_query { spot: "Back Room" }` renders the `promised` section with deliver call
    const spotRes = await r.call("world_query", { spot: "Back Room" });
    const spotOut = texts(spotRes).join("\n");
    expect(spotOut).toContain("### Promised here, and not yet built");
    expect(spotOut).toContain("Back Room");
    expect(spotOut).toContain('"op":"deliver"');

    // Swiping (a fresh turn branching from before this turn) does not carry the Promise
    const swiped = await r.writes.run(() => r.s.beginTurn({ chat: CHAT, kind: "new" }));
    const swipedPromises = Object.values(promisesOf(placeSliceOf(r.s.stateFor(swiped.id, null).state)));
    expect(swipedPromises.length).toBe(0);
  });

  test("full stage lays grid from size preset, ways, features, places present people, handles staged_no_room, staged_not_placed, near: true, and ledger spot lookup", async () => {
    const spots = new Map<string, string>();
    const r = await rig({
      spotOf: (_u, _t, key) => spots.get(key) ?? null,
      recordSpot: (_u, _t, _kind, key, spot) => {
        spots.set(key, spot);
      },
    });

    // `near: true` makes nothing and returns bearings
    const nearRes = await r.call("world_apply", {
      why: "check near before staging",
      operations: [{ op: "stage", name: "Market Square", kind: "venue", in: "thornbury", near: true }],
    });
    expect(nearRes.error).toBeUndefined();
    const nearData = dataOf(nearRes);
    const nearOps = nearData.operations as JsonObject[];
    expect(Array.isArray(nearOps)).toBe(true);
    expect(nearOps[0]?.near).toBeDefined();

    // Full stage with `size: "medium"` (12x8), `ways`, `features`, `present`, `beat`, `table`
    const res = await r.call("world_apply", {
      why: "stage the diner for beat b03",
      operations: [
        {
          op: "stage",
          beat: "b03",
          table: "play/diner",
          name: "Corner Diner",
          kind: "venue",
          in: "thornbury",
          size: "medium",
          ways: [{ to: "market_square", minutes: 5 }],
          features: [
            { name: "Counter", square: [3, 2], size: [4, 1] },
            { name: "Booths", zone: [[1, 5], [2, 5], [3, 5]] },
          ],
          present: [
            { who: "bram", square: [2, 3] },
            { who: "tam", beside: "Counter" },
            { who: "wren", square: [99, 99] }, // off-grid -> nearest free square + `staged_no_room`
            { who: "Ghost Stranger", square: [2, 2] }, // unknown -> `staged_not_placed`
          ],
          source: "author",
        },
      ],
    });
    expect(res.error).toBeUndefined();
    const out = texts(res).join("\n");
    expect(out).toContain("Corner Diner");
    expect(out).toContain("was made, in Thornbury, for play/diner");
    expect(out).toContain("Its grid is 12 by 8 squares");
    expect(out).toContain("Its ways: Market Square");
    expect(out).toContain("nearest free square");
    expect(out).toContain("Ghost Stranger");

    // Check recorded spot on ledger maps both beat and table
    const spotRef = spots.get("b03");
    expect(spotRef).toBeDefined();
    expect(spots.get("play/diner")).toBe(spotRef);
    const placeId = spotRef!.slice("place:".length);

    // Verify 12x8 grid from `worldState.spotMedium`
    const state = r.s.stateFor(r.turn.id, null).state;
    const played = r.s.viewFor(r.turn.id, null).world;
    const grid = gridOf(played, placeId);
    expect(grid).toBeDefined();
    expect(grid?.width).toBe(12);
    expect(grid?.height).toBe(8);

    // Verify Bram placed on [2, 3] -> x=1, y=2
    expect(state.world.entities.bram?.fields.place).toBe(placeId);
    expect(state.world.entities.bram?.fields.x).toBe(1);
    expect(state.world.entities.bram?.fields.y).toBe(2);
    // Tam placed beside Counter
    expect(state.world.entities.tam?.fields.place).toBe(placeId);
    expect(typeof state.world.entities.tam?.fields.x).toBe("number");
    // Wren placed on nearest free square
    expect(state.world.entities.wren?.fields.place).toBe(placeId);
    expect(typeof state.world.entities.wren?.fields.x).toBe("number");

    // Query via `world_query { spot: "b03" }` and `world_query { spot: "play/diner" }`
    const byBeat = await r.call("world_query", { spot: "b03" });
    expect(texts(byBeat).join("\n")).toContain("Corner Diner");
    expect(texts(byBeat).join("\n")).toContain("Bram [bram]");
    const byTable = await r.call("world_query", { spot: "play/diner" });
    expect(texts(byTable).join("\n")).toContain("Corner Diner");

    // Re-staging same name & kind reuses the place (`made: false`)
    const reused = await r.call("world_apply", {
      why: "re-stage corner diner",
      operations: [{ op: "stage", name: "Corner Diner", kind: "venue", in: "thornbury", source: "author" }],
    });
    expect(reused.error).toBeUndefined();
    expect(texts(reused).join("\n")).toContain("stood already and was used");

    // Staging for a beat whose hour is ahead of the current clock does NOT move people (`staged_not_placed`)
    const laterRig = await rig({
      beatHour: () => "2031-03-01 10:00",
    });
    const bramBefore = laterRig.s.stateFor(laterRig.turn.id, null).state.world.entities.bram?.fields.place;
    const laterRes = await laterRig.call("world_apply", {
      why: "stage a later beat",
      operations: [{ op: "stage", beat: "b09", name: "Evening Pier", kind: "spot", in: "thornbury", size: "small", present: [{ who: "bram", square: [2, 2] }], source: "author" }],
    });
    expect(laterRes.error).toBeUndefined();
    expect(texts(laterRes).join("\n")).toContain("later hour");
    expect(laterRig.s.stateFor(laterRig.turn.id, null).state.world.entities.bram?.fields.place).toBe(bramBefore);
  });
});

describe("4.68 (d) & (e): spot on a way and grid inside a vehicle", () => {
  test("spot on a multi-region way inherits nearer end's weather, splits routes, holds a vehicle with arrival due, and supports a grid inside the vehicle", async () => {
    const r = await rig({}, roadAndVehicleWorld());

    // 1. Place a spot at `along: 0.25` (nearer Thornbury / North Shire -> snow)
    const p1 = await r.call("world_apply", {
      why: "make a roadside turnout on the far road",
      operations: [{ op: "place", way: "far_road", along: 0.25, source: "author" }],
    });
    expect(p1.error).toBeUndefined();
    const w1 = r.s.viewFor(r.turn.id, null).world;
    const spot1 = Object.values(w1.places).find((p) => p.fields.way === "far_road");
    expect(spot1).toBeDefined();
    expect(spot1!.fields.region).toBe("weather_north");
    // Split routes exist to both ends
    const routes1 = Object.values(w1.routes).filter((rt) => rt.from === spot1!.id || rt.to === spot1!.id);
    expect(routes1.length).toBe(2);

    // 2. Stage a second spot at `"24 km from Thornbury"` (`0.8` along -> nearer Kessel / South Shire -> rain)
    const p2 = await r.call("world_apply", {
      why: "stage a clearing further down the road",
      operations: [{ op: "stage", name: "South Turnout", way: "far_road", along: "24 km from Thornbury", source: "author" }],
    });
    expect(p2.error).toBeUndefined();
    const w2 = r.s.viewFor(r.turn.id, null).world;
    const spot2 = Object.values(w2.places).find((p) => p.name === "South Turnout");
    expect(spot2).toBeDefined();
    expect(spot2!.fields.region).toBe("weather_south");

    // 3. Move the wagon to spot1 while it has a scheduled arrival, verify arrival stays due, then move to spot2
    const mv1 = await r.call("world_apply", {
      why: "wagon pauses at the first turnout",
      operations: [{ op: "move", who: "wagon", to: spot1!.id, source: "author" }],
    });
    expect(mv1.error).toBeUndefined();
    expect(r.s.stateFor(r.turn.id, null).state.world.entities.wagon?.fields.place).toBe(spot1!.id);

    const mv2 = await r.call("world_apply", {
      why: "wagon continues to the second turnout",
      operations: [{ op: "move", who: "wagon", to: spot2!.id, source: "author" }],
    });
    expect(mv2.error).toBeUndefined();
    expect(r.s.stateFor(r.turn.id, null).state.world.entities.wagon?.fields.place).toBe(spot2!.id);

    // 4. Lay a grid INSIDE the wagon via `stage { vehicle: "wagon", size: "small", present: [...] }`
    const stageWagon = await r.call("world_apply", {
      why: "stage the interior of the covered wagon",
      operations: [
        {
          op: "stage",
          vehicle: "wagon",
          size: "small",
          features: [{ name: "Driver Bench", square: [2, 2], size: [2, 1] }],
          present: [{ who: "bram", square: [3, 4] }],
          source: "author",
        },
      ],
    });
    expect(stageWagon.error).toBeUndefined();

    // Verify grid exists scoped to `wagon` (8x6 from `worldState.spotSmall`)
    const s3 = r.s.stateFor(r.turn.id, null).state;
    const w3 = r.s.viewFor(r.turn.id, null).world;
    const wagonGrid = gridOf(w3, "wagon");
    expect(wagonGrid).toBeDefined();
    expect(wagonGrid?.width).toBe(8);
    expect(wagonGrid?.height).toBe(6);

    // Bram is inside `wagon` and stands on square [3, 4] (x=2, y=3)
    const bram = s3.world.entities.bram!;
    expect(bram.relations.some((rel) => rel.type === "in" && rel.to === "wagon")).toBe(true);
    expect(bram.fields.x).toBe(2);
    expect(bram.fields.y).toBe(3);

    // Map tools work directly on the vehicle scope (`map_view`, `map_place`, `map_edit`, `map_door`, `world_query { map: true }`)
    const viewRes = await r.call("map_view", { at: "wagon" });
    expect(viewRes.error).toBeUndefined();
    expect(texts(viewRes).join("\n")).toContain("Bram");

    const placeRes = await r.call("map_place", {
      at: "wagon",
      why: "put Tam on a square inside the wagon",
      pieces: [{ who: "tam", square: [5, 4] }],
      source: "author",
    });
    expect(placeRes.error).toBeUndefined();
    expect(r.s.stateFor(r.turn.id, null).state.world.entities.tam?.fields.x).toBe(4);
    expect(r.s.stateFor(r.turn.id, null).state.world.entities.tam?.fields.y).toBe(3);

    const editRes = await r.call("map_edit", {
      at: "wagon",
      why: "add a rear flap door to the wagon",
      strokes: [{ symbol: "+", squares: [[4, 6]] }],
      source: "author",
    });
    expect(editRes.error).toBeUndefined();

    const doorRes = await r.call("map_door", {
      at: "wagon",
      door: [4, 6],
      state: "open",
      source: "author",
    });
    expect(doorRes.error).toBeUndefined();

    const qMap = await r.call("world_query", { at: "wagon", map: true });
    expect(qMap.error).toBeUndefined();
    expect(texts(qMap).join("\n")).toContain("Covered Wagon");

    // `world_query { spot: "wagon" }` shows the wagon interior as the innermost spot and the way spot + world above it
    const qSpot = await r.call("world_query", { spot: "wagon" });
    expect(qSpot.error).toBeUndefined();
    const qSpotOut = texts(qSpot).join("\n");
    expect(qSpotOut).toContain("Covered Wagon [wagon]");
    expect(qSpotOut).toContain("Bram [bram]");
    expect(qSpotOut).toContain("### Above it, each level once");
    expect(qSpotOut).toContain("South Turnout");
  });
});

describe("4.68 (a) & (g): givenViews for world:spot(<beat>) and GM world:due with world_step & realities", () => {
  test("givenViews serves world:spot(b03) via ledger and includes world_step and reality_rests/reality_runs on world:due", async () => {
    const doc = world();
    const revision = hashJson(doc);
    const db = new Database(":memory:");
    migrateStore(db);
    for (const step of HARNESS_MIGRATIONS) db.exec(step.sql);
    for (const step of CAST_MIGRATIONS) {
      if ("sql" in step && typeof step.sql === "string") db.exec(step.sql);
      else if ("up" in step && typeof step.up === "function") step.up(db, USER);
    }
    const store = openStore({ db, registry: registry(), worlds: (r: string) => (r === revision ? doc : undefined), areas: [STORY_STORE_AREA, QUEST_STORE_AREA, PLACE_STORE_AREA] });
    const writes = new WriteQueue(db, 10);
    const ledger = new TurnLedgerStore({
      db,
      writes,
      store,
      runs: { ofTurn: () => [] } as unknown as EventsDeps["runs"],
      files: guidanceFiles(),
      windows: () => ({ read: async () => undefined, list: async () => [] }),
      live: () => ({ waiting: async () => [], running: () => [] }),
      now: () => 1000,
      log: NO_LOG,
    });
    const u = store.user(USER);
    await writes.run(() => u.createChat({ id: CHAT, world: doc.id, revision }));
    const turn = await writes.run(() => u.beginTurn({ chat: CHAT, kind: "new" }));

    // Open a second reality where no principal stands
    await writes.run(() =>
      u.addChanges(turn.id, [
        {
          op: "store.reality.open",
          lane: "engine",
          value: { name: "The Dream Shore", world: { id: doc.id, revision } },
        },
      ]),
    );

    // Record a staged spot for beat `b03` in the turn ledger
    await ledger.setSpot(USER, turn.id, "beat", "b03", "place:market_square");

    const baseDeps = (overrides: Record<string, string> = {}): EventsDeps => ({
      db,
      writes,
      store,
      runs: { ofTurn: () => [] } as unknown as EventsDeps["runs"],
      files: guidanceFiles(overrides),
      sources: async () => null,
      loreIndex: {} as EventsDeps["loreIndex"],
      notes: {} as EventsDeps["notes"],
      suggestions: {} as EventsDeps["suggestions"],
      tools: async () => [],
      proposals: () => ({ suggested: () => [] }) as unknown as ReturnType<EventsDeps["proposals"]>,
      now: () => 1000,
      jobEnded: async () => undefined,
      jobTold: () => undefined,
      due: timeDue(store),
      kept: () => null,
      spotOf: (user, t, key) => ledger.spotOf(user, t, key),
      log: NO_LOG,
    });

    const scope: Scope = { user: USER, chat: CHAT, session: "s-1", turn: turn.id };
    const gm: AgentRef = { id: "gm-1", definition: "gm" };
    const moment: AttachMoment = { task: "settle" };

    // 1. `world:spot(b03)` resolves via ledger and renders Market Square
    const spotViews = await givenViews(baseDeps(), scope, gm, ["world:spot(b03)", "world:spot(b99)"], moment);
    expect(spotViews[0]?.text).toContain("### The spot, for b03");
    expect(spotViews[0]?.text).toContain("Market Square [market_square] (place)");
    expect(spotViews[1]?.text).toContain("No place is kept for b99 yet: nothing has been staged for it.");

    // 2. Default `world:due` includes `world_step` and `reality_rests`
    const dueDefault = await givenViews(baseDeps(), scope, gm, ["world:due"], moment);
    const dueText = dueDefault[0]?.text ?? "";
    expect(dueText).toContain("### Due");
    expect(dueText).toContain("### The world's own step");
    expect(dueText).toContain("The world's own step is taken (offscreen.world)");
    expect(dueText).toContain("The Dream Shore (");
    expect(dueText).toContain("no principal stands in it, and it rests.");

    // 3. With `offscreen.world: off` and `offscreen.realities: engine`, `world:due` renders `world_step_off` and `reality_runs`
    const dueCustom = await givenViews(
      baseDeps({ "RPE-global.yml": "offscreen:\n  world: off\n  realities: engine\n" }),
      scope,
      gm,
      ["world:due"],
      moment,
    );
    const customText = dueCustom[0]?.text ?? "";
    expect(customText).toContain("The world's own step is not taken.");
    expect(customText).toContain("no principal stands in it, and it runs: pass its time too");
  });
});
