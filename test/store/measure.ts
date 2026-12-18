// Phase 0 row 0.5's measurements for the store on PostgreSQL, run by hand:
//
//   bun test/store/measure.ts
//
// 1. Turns folded from a snapshot, cold (nothing held in memory), on the path they were made on,
//    and the same turns standing rebased (every change checked again).
// 2. A query at each level of the tree over a world of 5,000 things.
//
// Everything is invented here and kept in a temporary isolated PostgreSQL database removed at the end.

import { hashJson } from "../../src/shared/hash";
import type { LedgerEvent } from "../../src/shared/ledger";
import type { WorldDoc } from "../../src/shared/world";
import { applyEvent } from "../../src/engine/events";
import { initialState } from "../../src/engine/world-state";
import { openTestPgDb } from "../helpers/pg-test";
import { openStore, type Store, type UserStore } from "../../src/store/store";
import type { PgQueryable } from "../../src/store/postgres/client";
import { timeDue } from "../../src/store/due";
import { WORLD_STATE_DEFAULTS } from "../../src/store/world-state";
import { engine, goTo, hand, hashOf, inventedWorld, pay, POV, registry, say, SHIPPED_PART, tick, USER } from "./fixtures";

const RUNS = 9;

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)] ?? Number.NaN;
}

interface Timing {
  label: string;
  median: number;
  min: number;
  runs: number;
}

/** `run` timed `runs` times after two warm-up runs. */
async function time(label: string, run: () => Promise<void> | void, runs = RUNS): Promise<Timing> {
  const xs: number[] = [];
  for (let i = 0; i < runs + 2; i++) {
    const t0 = performance.now();
    await run();
    if (i >= 2) xs.push(performance.now() - t0);
  }
  return { label, median: median(xs), min: Math.min(...xs), runs };
}

/** `run` timed on a store opened afresh each time over the same database: nothing held in memory, as after a restart. */
async function timeCold(label: string, open: () => Store, run: (s: UserStore) => Promise<void>, runs = RUNS): Promise<Timing> {
  const xs: number[] = [];
  for (let i = 0; i < runs + 2; i++) {
    const store = open();
    const t0 = performance.now();
    await run(store.user(USER));
    if (i >= 2) xs.push(performance.now() - t0);
    store.close();
  }
  return { label, median: median(xs), min: Math.min(...xs), runs };
}

const ms = (n: number): string => `${n.toFixed(2)} ms`;
const show = (r: Timing): string => `  ${r.label}: median ${ms(r.median)}, best ${ms(r.min)} over ${r.runs} run${r.runs === 1 ? "" : "s"}`;

// ------------------------------------------------------------ 1. folding turns

async function foldMeasure(db: PgQueryable, world: WorldDoc, label: string, places: readonly string[], runs: { own: number; rebased: number }, count = 100): Promise<void> {
  const revision = hashJson(world);
  const worlds = (r: string) => (r === revision ? world : undefined);
  const reg = registry();
  const open = (every: number): Store => openStore({ db, registry: reg, worlds, snapshotEvery: every, fingerprint: "measure" });
  const eventsOf = (i: number): LedgerEvent[] => [tick(3), goTo(POV, places[i % places.length] ?? ""), pay("acct_wren", 10, `Turn ${i}`), ...(i % 2 === 0 ? hand("knife", "satchel", POV) : hand("knife", POV, "satchel"))];
  const turn = async (s: UserStore, i: number, text: string, on?: string | null) => {
    const t = await s.beginTurn({ chat: "c", kind: "normal", ...(on !== undefined ? { on } : {}) });
    await s.addChanges(t.id, engine(...eventsOf(i)));
    return await s.tieTurn(t.id, { message: `m${i}`, hash: hashOf(text), date: i });
  };
  const first = open(1);
  await first.user(USER).createChat({ id: "c", revision });
  await turn(first.user(USER), 0, "Reply 0.");
  first.close();
  const rest = open(1_000_000);
  let last = "";
  let at25 = "";
  for (let i = 1; i <= count; i++) {
    last = (await turn(rest.user(USER), i, `Reply ${i}.`)).id;
    if (i === Math.min(25, count)) at25 = last;
  }
  const stored = await rest.db.get<{ changes: string; applied: string; snapshots: string }>(
    "SELECT (SELECT count(*)::bigint FROM change) AS changes, (SELECT count(*)::bigint FROM change WHERE applied = true) AS applied, (SELECT count(*)::bigint FROM snapshot) AS snapshots",
  );
  rest.close();
  const own = await timeCold(`${count} turns from a snapshot, on the path they were made on`, () => open(1_000_000), async (s) => { await s.stateAt(last); }, runs.own);
  const short = await timeCold("25 turns from a snapshot (the default interval)", () => open(1_000_000), async (s) => { await s.stateAt(at25); }, RUNS);
  const events = Array.from({ length: count + 1 }, (_, i) => eventsOf(i)).flat();
  const alone = await time(`reducers alone over the same ${events.length} changes, in memory, no store`, () => {
    const state = initialState(world, revision, reg);
    const ctx = reg.context(world, state);
    for (const e of events) applyEvent(reg, e, state, ctx);
  }, runs.own);
  // A different first reply is shown: the turns after it stand rebased, every change checked.
  const flip = open(1_000_000);
  const other = await turn(flip.user(USER), 0, "Another first reply.", null);
  const shown = [{ id: "m0", user: false, hash: other.hash ?? "", date: other.date, hidden: false }, ...Array.from({ length: count }, (_, k) => ({ id: `m${k + 1}`, user: false, hash: hashOf(`Reply ${k + 1}.`), date: k + 1, hidden: false }))];
  const report = await flip.user(USER).sync("c", shown);
  flip.close();
  const rebased = await timeCold(`the same ${count} turns standing rebased (no snapshot on that path: from the start)`, () => open(1_000_000), async (s) => { await s.headState("c"); }, runs.rebased);
  console.log(`\n${label}: ${stored?.changes} changes stored (${stored?.applied} applied), ${stored?.snapshots} snapshot; ${report.rebased?.turns.length ?? 0} turns rebased in the last case`);
  for (const r of [own, short, alone, rebased]) console.log(show(r));
}

// ------------------------------------------------------------ 2. the tree over 5,000 things

/** Five regions of five towns of ten places of three rooms; 1,000 people with two things each, 250 chests of four, a thing in every room; 20 groups. */
export function bigWorld(): WorldDoc {
  const world = inventedWorld();
  world.places = {};
  world.entities = Object.fromEntries(Object.entries(world.entities).filter(([id]) => id === "acct_wren" || id === "region_vale"));
  world.entities.acct_wren = { ...(world.entities.acct_wren as WorldDoc["entities"][string]), relations: [] };
  const rooms: string[] = [];
  for (let r = 0; r < 5; r++) {
    const region = `region_${r}`;
    world.places[region] = { id: region, name: `Region ${r}`, timeZone: "Europe/London", fields: { region: "region_vale", law: `charter ${r}`, description: "Hills." } };
    for (let t = 0; t < 5; t++) {
      const town = `town_${r}_${t}`;
      world.places[town] = { id: town, name: `Town ${r}.${t}`, parent: region, fields: { law: `bylaws ${r}.${t}`, curfew: "midnight" } };
      for (let p = 0; p < 10; p++) {
        const place = `place_${r}_${t}_${p}`;
        world.places[place] = { id: place, name: `Place ${r}.${t}.${p}`, parent: town, fields: { owner: `owner_${p}` } };
        for (let k = 0; k < 3; k++) {
          const room = `room_${r}_${t}_${p}_${k}`;
          world.places[room] = { id: room, name: `Room ${r}.${t}.${p}.${k}`, parent: place, fields: {} };
          rooms.push(room);
        }
      }
    }
  }
  const add = (id: string, kind: string, name: string, tier: string, fields: Record<string, string>, relations: WorldDoc["entities"][string]["relations"] = []): void => {
    world.entities[id] = { id, kind, name, tier, fields, relations };
  };
  for (let g = 0; g < 20; g++) add(`group_${g}`, "faction", `Group ${g}`, "background", {});
  for (let i = 0; i < 1000; i++) {
    const room = rooms[i % rooms.length] ?? "";
    const id = i === 0 ? POV : `person_${i}`;
    add(id, "character", i === 0 ? "Wren" : `Person ${i}`, i % 50 === 0 ? "principal" : i % 10 === 0 ? "supporting" : "background", { place: room }, [{ type: "member_of", to: `group_${i % 20}` }]);
    add(`kit_a_${i}`, "item", `Pack of ${i}`, "background", {}, [{ type: "in", to: id }]);
    add(`kit_b_${i}`, "item", `Cloak of ${i}`, "background", {}, [
      { type: "in", to: id },
      { type: "worn_by", to: id },
    ]);
  }
  for (let c = 0; c < 250; c++) {
    add(`chest_${c}`, "container", `Chest ${c}`, "background", { place: rooms[(c * 3) % rooms.length] ?? "" });
    for (let k = 0; k < 4; k++) add(`chest_${c}_${k}`, "item", `Thing ${c}.${k}`, "background", {}, [{ type: "in", to: `chest_${c}` }]);
  }
  rooms.forEach((room, i) => add(`floor_${i}`, "item", `Something on the floor ${i}`, "background", { place: room }));
  // What the fold measurement moves: Wren's knife, in and out of her satchel.
  add("satchel", "container", "Satchel", "background", {}, [{ type: "in", to: POV }]);
  add("knife", "item", "Knife", "background", {}, [{ type: "in", to: "satchel" }]);
  world.start = { place: rooms[0] ?? "", at: world.start.at };
  return world;
}

async function treeMeasure(): Promise<void> {
  const pg = await openTestPgDb({ maxConnections: 2 });
  try {
    const world = bigWorld();
    const entities = Object.keys(world.entities).length;
    const revision = hashJson(world);
    const reg = registry();
    const store = openStore({ db: pg.db, registry: reg, worlds: (r) => (r === revision ? world : undefined) });
    const s = store.user(USER);
    await s.createChat({ id: "c", revision });
    const t = await s.beginTurn({ chat: "c", kind: "normal" });
    await s.addChanges(t.id, engine(tick(30), goTo("person_7", "room_0_0_0_1")));
    await s.tieTurn(t.id, { message: "m1", hash: hashOf("A reply."), date: 1 });
    const folded = await s.headState("c");
    const tb = performance.now();
    const view = store.viewOf(folded.state);
    const build = performance.now() - tb;
    const tc = performance.now();
    say(view, "world", "full");
    const cold = performance.now() - tc;
    const queries: [string, number | "full"][] = [
      ["world", 1],
      ["region_2", 1],
      ["town_2_3", 2],
      ["place_2_3_4", "full"],
      ["room_0_0_0_1", "full"],
      [POV, "full"],
      ["groups", 1],
      ["group_3", 0],
      ["world", 3],
    ];
    console.log(`\nThe tree over ${entities} entities and ${Object.keys(world.places).length} places: built in ${ms(build)}; the whole world first printed over it in ${ms(cold)}`);
    for (const [at, depth] of queries) {
      let out = "";
      const r = await time(`query(${at}, ${depth}), worded by the shipped part`, () => {
        out = say(view, at, depth);
      });
      console.log(`  ${r.label}: median ${ms(r.median)}, best ${ms(r.min)}; ${out.split("\n").length} lines`);
    }
    const whole = await time("query(world, full), worded by the shipped part", () => { say(view, "world", "full"); });
    console.log(`  ${whole.label}, the whole world printed: median ${ms(whole.median)}`);
    const due = { due: timeDue(store), ahead: WORLD_STATE_DEFAULTS.dueAhead };
    for (const [label, extra, reading] of [
      ["an ordinary turn", [], undefined],
      ["a turn with a pack's event", [{ type: "space.where", data: { entity: POV, zone: "by the door" } } as unknown as LedgerEvent], undefined],
      ["an ordinary turn, with what falls due", [], due],
    ] as const) {
      const made: number[] = [];
      const printed: number[] = [];
      for (let i = 0; i < RUNS + 2; i++) {
        const turn = await s.beginTurn({ chat: "c", kind: "normal" });
        await s.addChanges(turn.id, engine(tick(3), goTo(POV, i % 2 === 0 ? "room_0_0_0_0" : "room_0_0_0_1"), pay("acct_wren", 10, `Turn ${i}`), ...(i % 2 === 0 ? hand("knife", "satchel", POV) : hand("knife", POV, "satchel")), ...extra));
        await s.tieTurn(turn.id, { message: `${label} ${i}`, hash: hashOf(`${label} ${i}.`), date: i + 2 });
        const state = (await s.headState("c")).state;
        const t0 = performance.now();
        const next = store.viewOf(state);
        const t1 = performance.now();
        next.print("world", "full", SHIPPED_PART, reading);
        const t2 = performance.now();
        if (i >= 2) {
          made.push(t1 - t0);
          printed.push(t2 - t1);
        }
      }
      console.log(`  after ${label}: its tree made from the last one's in ${ms(median(made))}; the whole world then printed in a median of ${ms(median(printed))}, best ${ms(Math.min(...printed))}`);
    }
    store.close();
  } finally {
    await pg.close();
  }
}

if (import.meta.main) {
  const pg1 = await openTestPgDb({ maxConnections: 2 });
  const pg2 = await openTestPgDb({ maxConnections: 2 });
  try {
    await foldMeasure(pg1.db, inventedWorld(), "Small world (14 entities)", ["cellar", "market_square", "far_road", "common_room"], { own: RUNS, rebased: RUNS });
    await foldMeasure(pg2.db, bigWorld(), "World of 5,000 things", ["room_0_0_0_0", "room_0_0_0_1", "room_0_0_1_0", "room_0_1_0_0"], { own: 3, rebased: 1 });
    await treeMeasure();
  } finally {
    await pg1.close();
    await pg2.close();
  }
}
