// Task 4.71 (RPEngine#18): A person's own reads and what they carry:
//   (a) `look` — spot read (including vehicle interior grids), grid LOS hiding entities behind walls
//       and closed opaque doors, visibility.ts filtering secret/discoverable entities & fields,
//       automatic table trial reading via `wakingWindow`, and settled-only reading of promised
//       things/places with zero Promise-mark exposure;
//   (b) `self_read` part `lived` — scene, day, and turn moment-by-moment reads in `lines` and
//       `whole` AFTER perceptions have been taken in, strictly bound to the caller's own record;
//   (c) `mind_set` `because` — persists on any mind entry and renders in `cast:self(mind)` and
//       `cast:self(carried)`;
//   (d) `cast:self(carried)` & `cast:members(carried)` — renders only present people toward whom
//       something is carried (matching both explicit `about`/`toward`/`with`/`who` and names/first
//       names in entry words);
//   (e) `scene.opened.carried` — `1` with `.names` at the first piece of a scene with a carried-
//       toward person present, `0` thereafter, when nobody carried-toward is present, or for
//       non-playing agents;
//   (f) `cast_query` `known_about` — returns lines across memories, knowledge, and perceptions for
//       named people for company callers, and refuses played-person sessions in words from
//       `cast-answers.md`.
// Every name and word here is invented.

import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { AgentRef, ToolResult } from "../../src/shared/host-contracts";
import type { JsonObject } from "rp-harness/contracts";
import { splitFile } from "../../src/app/guidance";
import { renderTemplate } from "rp-harness/helpers";
import { CAST_STORE_AREA, CAST_VIEWS, castFacts, castTools, castViews, type CastDeps, type CastViewName } from "../../src/cast";
import { CAST_MIGRATIONS } from "../../src/cast/schema";
import { castClock } from "../../src/cast/kit";
import { PLACE_OPS, PLACE_STORE_AREA, type PromiseValue } from "../../src/places/fold";
import { STORY_STORE_AREA } from "../../src/story";
import { writeStory } from "../../src/story/record";
import { doorEvent } from "../../src/iface/map/record";
import { Lines, SHIPPED_GUIDANCE, shippedTexts } from "../../src/iface/texts";
import { compileMaps } from "../../src/shared/maps";
import { hashJson } from "../../src/shared/hash";
import type { WorldDoc } from "../../src/shared/world";
import { migrateStore, openStore } from "../../src/store";
import { WriteQueue } from "../../src/app/database";
import { Database } from "bun:sqlite";
import { hashOf, inventedWorld, registry } from "../store/fixtures";
import { CHAT, dataOf, openBench, openTable, texts, tokensOf, USER, wordsFromFiles } from "./rig";

const BRAM: AgentRef = { id: "bram-1", definition: "character", plays: "Bram" };
const WREN: AgentRef = { id: "wren-1", definition: "character", plays: "Wren Mercer" };
const ODILE: AgentRef = { id: "odile-1", definition: "character", plays: "Odile" };
const AUTHOR: AgentRef = { id: "author-1", definition: "author" };
const REFEREE: AgentRef = { id: "ref-1", definition: "referee" };
const ENSEMBLE: AgentRef = { id: "ens-1", definition: "ensemble", plays: "the-watch" };

const dbs: Database[] = [];
afterEach(() => {
  for (const db of dbs.splice(0)) db.close();
});

function shippedLayout(relPath: string): { render(fields: Readonly<Record<string, unknown>>): { text: string } } {
  const raw = readFileSync(join(SHIPPED_GUIDANCE, ".prompts", relPath), "utf8");
  const { body } = splitFile(raw, relPath);
  return {
    render(fields) {
      const done = renderTemplate(body, fields as Record<string, import("rp-harness/contracts").JsonValue>, { path: relPath });
      return { text: done.text ?? "" };
    },
  };
}

/** Builds a test world with a walled room grid (wall + closed door), secret/discoverable items, stranger, and a gridded vehicle. */
function lookTestWorld(): WorldDoc {
  const base = inventedWorld();
  const roomRows = [
    "#########",
    "#...#...#",
    "#...+...#",
    "#...#...#",
    "#########",
  ];
  const coachRows = [
    "#######",
    "#..#..#",
    "#..#..#",
    "#######",
  ];
  const raw: WorldDoc = {
    ...base,
    kinds: {
      ...base.kinds,
      vehicle: {
        id: "vehicle",
        label: "vehicle",
        extends: "thing",
        fields: { description: { type: "text", label: "description" } },
      },
      person: {
        ...base.kinds.person,
        id: "person",
        fields: {
          ...(base.kinds.person?.fields ?? {}),
          description: { type: "text", label: "description" },
          activity: { type: "text", label: "activity" },
          secret_mark: { type: "text", label: "secret mark", visibility: "secret" },
        },
      },
      item: {
        ...base.kinds.item,
        id: "item",
        fields: {
          ...(base.kinds.item?.fields ?? {}),
          description: { type: "text", label: "description" },
          secret_note: { type: "text", label: "secret note", visibility: "secret" },
        },
      },
    },
    places: {
      ...base.places,
      hall: { id: "hall", name: "The Hall", parent: "thornbury", fields: { light: "lit" } },
      courtyard: { id: "courtyard", name: "The Courtyard", parent: "thornbury", fields: {} },
      vault: { id: "vault", name: "The Secret Vault", parent: "thornbury", visibility: "secret", fields: {} },
    },
    routes: {
      ...base.routes,
      "r-hall-court": { id: "r-hall-court", from: "hall", to: "courtyard", modes: { walk: { minutes: 1 } }, bidirectional: true },
      "r-hall-vault": { id: "r-hall-vault", from: "hall", to: "vault", modes: { walk: { minutes: 1 } }, bidirectional: true },
    },
    maps: {
      "map-hall": {
        id: "map-hall",
        scope: "hall",
        title: "The Hall",
        layout: roomRows,
        legend: {
          "#": { terrain: "wall", blocked: true },
          ".": { terrain: "floor" },
          "+": { terrain: "door", blocked: true },
        },
        cellMeters: 1.5,
      },
      "map-coach": {
        id: "map-coach",
        scope: "e-coach",
        title: "The Post Coach",
        layout: coachRows,
        legend: {
          "#": { terrain: "wall", blocked: true },
          ".": { terrain: "floor" },
        },
        cellMeters: 1.5,
      },
    },
    entities: {
      ...base.entities,
      "e-bram": {
        id: "e-bram",
        kind: "person",
        tier: "lod1",
        name: "Bram",
        fields: { place: "hall", x: 1, y: 2, description: "Broad-shouldered innkeeper." },
        relations: [],
      },
      "e-wren": {
        id: "e-wren",
        kind: "person",
        tier: "lod1",
        name: "Wren Mercer",
        fields: { place: "hall", x: 2, y: 2, description: "Sharp-eyed courier.", activity: "sorting letters", secret_mark: "SECRET-TATTOO-99" },
        relations: [],
      },
      "e-behind-wall": {
        id: "e-behind-wall",
        kind: "person",
        tier: "lod1",
        name: "Garrick",
        fields: { place: "hall", x: 6, y: 2, description: "Waiting behind the partition wall." },
        relations: [],
      },
      "e-stranger": {
        id: "e-stranger",
        kind: "person",
        tier: "lod1",
        name: "Lord Vane",
        visibility: "known_by",
        fields: { place: "hall", x: 2, y: 1, description: "A tall man in a rain-dark cloak." },
        relations: [],
      },
      "e-secret-spy": {
        id: "e-secret-spy",
        kind: "person",
        tier: "lod1",
        name: "Shadow Spy",
        visibility: "secret",
        fields: { place: "hall", x: 2, y: 3, description: "Totally hidden." },
        relations: [],
      },
      "e-lantern": {
        id: "e-lantern",
        kind: "item",
        tier: "lod1",
        name: "Brass Lantern",
        fields: { place: "hall", x: 3, y: 1, description: "Warm oil lamp.", secret_note: "GM-ONLY-CODE-77" },
        relations: [],
      },
      "e-hidden-dagger": {
        id: "e-hidden-dagger",
        kind: "item",
        tier: "lod1",
        name: "Hidden Dagger",
        visibility: "discoverable",
        fields: { place: "hall", x: 2, y: 2, description: "Tucked under the loose board." },
        relations: [],
      },
      "e-wren-coat": {
        id: "e-wren-coat",
        kind: "item",
        tier: "lod1",
        name: "Waxed Coat",
        fields: { worn: true, description: "Smells of salt." },
        relations: [{ type: "in", to: "e-wren" }],
      },
      "e-wren-secret-scroll": {
        id: "e-wren-secret-scroll",
        kind: "item",
        tier: "lod1",
        name: "Coded Scroll",
        visibility: "secret",
        fields: { description: "Ciphered orders." },
        relations: [{ type: "in", to: "e-wren" }],
      },
      "e-promised-chest": {
        id: "e-promised-chest",
        kind: "item",
        tier: "lod1",
        name: "Ironbound Chest",
        fields: { place: "hall", x: 1, y: 3, description: "A scarred oak chest banded in iron." },
        relations: [],
      },
      "e-coach": {
        id: "e-coach",
        kind: "vehicle",
        tier: "lod1",
        name: "The Post Coach",
        fields: { place: "courtyard", description: "A mud-splattered four-in-hand." },
        relations: [],
      },
      "e-ada": {
        id: "e-ada",
        kind: "person",
        tier: "lod1",
        name: "Ada",
        fields: { x: 1, y: 1, description: "Watch clerk in the front cabin." },
        relations: [{ type: "in", to: "e-coach" }],
      },
      "e-tomas": {
        id: "e-tomas",
        kind: "person",
        tier: "lod1",
        name: "Tomas",
        fields: { x: 2, y: 1, description: "Driver's mate sitting opposite." },
        relations: [{ type: "in", to: "e-coach" }],
      },
      "e-rear-guard": {
        id: "e-rear-guard",
        kind: "person",
        tier: "lod1",
        name: "Fen",
        fields: { x: 5, y: 1, description: "Behind the coach bulkhead." },
        relations: [{ type: "in", to: "e-coach" }],
      },
    },
  };
  return compileMaps(raw, new Set(["e-coach"]));
}

async function openLookHarness(world: WorldDoc = lookTestWorld()) {
  const revision = hashJson(world);
  const db = new Database(":memory:");
  dbs.push(db);
  migrateStore(db);
  for (const m of CAST_MIGRATIONS) {
    if ("sql" in m) db.run(m.sql);
    else m.up(db, USER);
  }
  let clock = 0;
  const store = openStore({
    db,
    registry: registry(),
    worlds: (r) => (r === revision ? world : undefined),
    now: () => ++clock,
    areas: [CAST_STORE_AREA, STORY_STORE_AREA, PLACE_STORE_AREA],
  });
  const writes = new WriteQueue(db, 10);
  const s = store.user(USER);
  await writes.run(() => s.createChat({ id: CHAT, world: world.id, revision }));
  const tools = new Map((await castTools({ store, writes, files: shippedTexts(), sources: async () => null, now: () => 10 })).map((x) => [x.name, x]));
  const run = async (name: string, args: JsonObject, opts: { turn?: string; agent?: AgentRef; wakingWindow?: string } = {}): Promise<ToolResult> => {
    const tool = tools.get(name);
    if (!tool) throw new Error(`missing tool ${name}`);
    return await tool.run(args, {
      scope: { user: USER, chat: CHAT, session: "s-1", ...(opts.turn !== undefined ? { turn: opts.turn } : {}) },
      agent: opts.agent ?? AUTHOR,
      run: "run-1",
      callId: `call-${Math.random()}`,
      signal: new AbortController().signal,
      onUpdate: () => undefined,
      ...(opts.wakingWindow !== undefined ? { wakingWindow: opts.wakingWindow } : {}),
    });
  };
  return { db, store, s, writes, tools, run };
}

describe("4.71 (a) look tool", () => {
  test("answers who and what is in view, hides anyone behind a wall/closed door, filters visibility.ts secrets, and never leaks Promise marks", async () => {
    const h = await openLookHarness();
    const turn = await h.writes.run(() => h.s.beginTurn({ chat: CHAT, kind: "new" }));

    // Cast Bram and record a Promise mark on `e-promised-chest` (settled vs owed) and clock.
    expect((await h.run("cast_update", { operations: [{ op: "cast", who: "Bram", as: "principal", person: "e-bram" }] }, { turn: turn.id })).error).toBeUndefined();
    const promiseVal: PromiseValue = {
      ref: "entity:e-promised-chest",
      id: "e-promised-chest",
      name: "Ironbound Chest",
      what: "item",
      settled: ["A scarred oak chest banded in iron", "sources: e-secret-lore"],
      owed: ["owner and exact contents"],
      at: 600,
    };
    await h.writes.run(() =>
      h.s.record(h.s.writeTarget({ chat: CHAT, turn: turn.id, job: null }), [
        { lane: "engine", op: "clock", value: { type: "clock", minutes: 60, cause: "tick" } },
        { lane: "engine", op: PLACE_OPS.promise, value: promiseVal as unknown as JsonObject },
      ]),
    );

    const overview = await h.run("look", {}, { turn: turn.id, agent: BRAM });
    expect(overview.error).toBeUndefined();
    expect(wordsFromFiles(overview)).toBe(true);
    const outText = texts(overview).join("\n");
    const data = dataOf(overview);

    // Place, visible person, stranger (unnamed), visible things, visible way out.
    expect(outText).toContain("You are in The Hall, in Thornbury.");
    expect(outText).toContain("Wren Mercer");
    expect(outText).toContain("sorting letters");
    expect(outText).toContain("someone you do not know (A tall man in a rain-dark cloak.)");
    expect(outText).toContain("Brass Lantern");
    expect(outText).toContain("Ironbound Chest");
    expect(outText).toContain("Ways out: The Courtyard.");

    // Must hide: Garrick behind the wall/closed door, Shadow Spy (secret), Lord Vane's name (known_by stranger),
    // Hidden Dagger (discoverable), The Secret Vault (secret place), and any Promise mark or owed words.
    expect(outText).not.toContain("Garrick");
    expect(outText).not.toContain("Shadow Spy");
    expect(outText).not.toContain("Lord Vane");
    expect(outText).not.toContain("Hidden Dagger");
    expect(outText).not.toContain("Secret Vault");
    expect(outText.toLowerCase()).not.toContain("promise");
    expect(outText.toLowerCase()).not.toContain("owed");
    expect(JSON.stringify(data).toLowerCase()).not.toContain("promise");
    expect(JSON.stringify(data)).not.toContain("Garrick");
    expect(JSON.stringify(data)).not.toContain("Hidden Dagger");

    // Closer look at Wren: visible fields + worn coat, NO secret_mark, NO secret scroll!
    const atWren = await h.run("look", { at: "Wren Mercer" }, { turn: turn.id, agent: BRAM });
    expect(atWren.error).toBeUndefined();
    expect(wordsFromFiles(atWren)).toBe(true);
    const wrenText = texts(atWren).join("\n");
    expect(wrenText).toContain("Wren Mercer: Sharp-eyed courier.");
    expect(wrenText).toContain("Wearing Waxed Coat.");
    expect(wrenText).not.toContain("SECRET-TATTOO-99");
    expect(wrenText).not.toContain("Coded Scroll");

    // Closer look at promised chest: shows settled world description only, NEVER the Promise mark or owed/sources.
    const atChest = await h.run("look", { at: "Ironbound Chest" }, { turn: turn.id, agent: BRAM });
    expect(atChest.error).toBeUndefined();
    expect(wordsFromFiles(atChest)).toBe(true);
    const chestText = texts(atChest).join("\n");
    expect(chestText).toContain("Ironbound Chest: A scarred oak chest banded in iron.");
    expect(chestText.toLowerCase()).not.toContain("promise");
    expect(chestText).not.toContain("owner and exact contents");
    expect(chestText).not.toContain("e-secret-lore");

    // Closer look at Brass Lantern: hides secret_note.
    const atLantern = await h.run("look", { at: "Brass Lantern" }, { turn: turn.id, agent: BRAM });
    expect(texts(atLantern).join("\n")).toContain("Warm oil lamp.");
    expect(texts(atLantern).join("\n")).not.toContain("GM-ONLY-CODE-77");

    // Closer look at someone behind a wall or a hidden item: refused as not in view, leaking nothing.
    const atGarrick = await h.run("look", { at: "Garrick" }, { turn: turn.id, agent: BRAM });
    expect(wordsFromFiles(atGarrick)).toBe(true);
    expect(texts(atGarrick).join("\n")).toContain("You cannot see Garrick from where you are.");
    expect(texts(atGarrick).join("\n")).not.toContain("Hidden Dagger");

    const atDagger = await h.run("look", { at: "Hidden Dagger" }, { turn: turn.id, agent: BRAM });
    expect(texts(atDagger).join("\n")).toContain("You cannot see Hidden Dagger from where you are.");

    // Open the door at square [5, 3] (0-based x=4, y=2 -> 1-based col 5, row 3): now Garrick has clear LOS!
    await h.writes.run(() =>
      h.s.record(h.s.writeTarget({ chat: CHAT, turn: turn.id, job: null }), [
        { lane: "engine", op: "space.door", value: doorEvent({ scope: "hall" }, [5, 3], "open") },
      ]),
    );
    const afterDoor = await h.run("look", {}, { turn: turn.id, agent: BRAM });
    expect(texts(afterDoor).join("\n")).toContain("Garrick");
  });

  test("works inside a vehicle with an interior grid (4.68) and respects interior walls + ensemble who", async () => {
    const h = await openLookHarness();
    const turn = await h.writes.run(() => h.s.beginTurn({ chat: CHAT, kind: "new" }));
    expect(
      (await h.run("cast_update", { operations: [{ op: "cast", who: "Ada", as: "supporting", group: "The Watch", person: "e-ada" }] }, { turn: turn.id })).error,
    ).toBeUndefined();

    // Ensemble without `who` gets `look_who`.
    const noWho = await h.run("look", {}, { turn: turn.id, agent: ENSEMBLE });
    expect(noWho.error).toBe(true);
    expect(wordsFromFiles(noWho)).toBe(true);
    expect(texts(noWho)[0]).toContain("look looks as one person, and you play several: name the one who looks in who. Yours: Ada.");

    // Looking as Ada inside The Post Coach: sees Tomas across from her, NOT Fen behind the interior bulkhead!
    const inside = await h.run("look", { who: "Ada" }, { turn: turn.id, agent: ENSEMBLE });
    expect(inside.error).toBeUndefined();
    expect(wordsFromFiles(inside)).toBe(true);
    const text = texts(inside).join("\n");
    expect(text).toContain("You are in The Post Coach, in The Courtyard.");
    expect(text).toContain("Tomas");
    expect(text).not.toContain("Fen");

    // Non-playing agent is refused with `plays_none`.
    const nonPlayer = await h.run("look", {}, { turn: turn.id, agent: AUTHOR });
    expect(nonPlayer.error).toBe(true);
    expect(texts(nonPlayer)).toEqual(["look is a character's own, and this agent plays no one."]);
  });

  test("automatically reads a table's open trial state and clock via wakingWindow (4.65)", async () => {
    const h = await openLookHarness();
    const turn = await h.writes.run(() => h.s.beginTurn({ chat: CHAT, kind: "new" }));
    expect((await h.run("cast_update", { operations: [{ op: "cast", who: "Bram", as: "principal", person: "e-bram" }] }, { turn: turn.id })).error).toBeUndefined();
    await h.writes.run(() =>
      h.s.record(h.s.writeTarget({ chat: CHAT, turn: turn.id, job: null }), [{ lane: "engine", op: "clock", value: { type: "clock", minutes: 60, cause: "tick" } }]),
    );

    const staged = h.s.stateFor(turn.id, null).state;
    const trialBase = structuredClone(staged);
    trialBase.world.clock = 1200; // 8:00 PM in the table's trial vs 9:00 AM in staged state!
    await h.writes.run(() => {
      const trialRow = h.s.trials.open({
        turn: turn.id,
        chat: CHAT,
        name: "play/hall",
        owner: "referee:1",
        who: "referee",
        seed: "seed-1",
        baseUpto: 0,
        openState: structuredClone(staged),
        baseState: trialBase,
        atClock: 1200,
        atLabel: "8:00 PM",
        beat: "b1",
        purpose: "table for hall",
        isTable: true,
        now: 100,
      });
      // Inside the table's trial only: open the door so Garrick becomes visible!
      h.s.trials.appendCall(
        trialRow.id,
        { index: 0, tool: "map_door", args: { place: "hall", square: [5, 3], state: "open" }, agent: REFEREE, clockBefore: 1200, clockAfter: 1200 },
        [{ lane: "engine", op: "space.door", value: doorEvent({ scope: "hall" }, [5, 3], "open") }],
        [],
        101,
      );
    });

    // Without wakingWindow: reads staged state (door shut -> no Garrick, 9:00 AM).
    const outsideTable = await h.run("look", {}, { turn: turn.id, agent: BRAM });
    expect(texts(outsideTable).join("\n")).not.toContain("Garrick");
    expect(texts(outsideTable).join("\n")).toContain("9:00 AM");

    // With wakingWindow matching the open table trial: sees Garrick and the table trial's 8:00 PM clock!
    const atTable = await h.run("look", {}, { turn: turn.id, agent: BRAM, wakingWindow: "play/hall" });
    expect(atTable.error).toBeUndefined();
    expect(wordsFromFiles(atTable)).toBe(true);
    expect(texts(atTable).join("\n")).toContain("Garrick");
    expect(texts(atTable).join("\n")).toContain("8:00 PM");
  });
});

describe("4.71 (b) self_read part lived", () => {
  test("returns a scene's, day's, and turn's moments in lines and whole AFTER they were taken in, and never leaks another person's", async () => {
    const b = await openBench();
    dbs.push(b.t.db);
    const setup = await b.t.begin();
    expect(
      (
        await b.call(
          "cast_update",
          {
            operations: [
              { op: "cast", who: "Bram", as: "principal" },
              { op: "cast", who: "Odile", as: "principal" },
            ],
          },
          setup.id,
        )
      ).error,
    ).toBeUndefined();
    await b.t.tie(setup);

    // Two turns in scene sc-1 on day 1, one turn in scene sc-2 on day 2.
    const t1 = await b.t.begin();
    await b.t.writes.run(() => b.t.s.record(b.t.s.writeTarget({ chat: CHAT, turn: t1.id, job: null }), [{ lane: "engine", op: "clock", value: { type: "clock", minutes: 60, cause: "tick" } }]));
    const p1Res = await b.call(
      "perceive",
      {
        perceptions: [
          { who: "Bram", moment: "The Taproom", reach: "whole", content: "Wren slid the waxed letter across the oak counter.\nShe did not look back.", knows: ["Wren passed a waxed letter."], missed: "SECRET-MISSED-1" },
          { who: "Odile", moment: "The Cellar", reach: "whole", content: "ODILE-SECRET-MOMENT counting silver behind the rack." },
        ],
      },
      t1.id,
    );
    expect(p1Res.error).toBeUndefined();
    const p1Id = String((dataOf(p1Res).perceptions as JsonObject[])[0]?.id);
    await b.t.tie(t1);

    const t2 = await b.t.begin();
    await b.t.writes.run(() => b.t.s.record(b.t.s.writeTarget({ chat: CHAT, turn: t2.id, job: null }), [{ lane: "engine", op: "clock", value: { type: "clock", minutes: 60, cause: "tick" } }]));
    const p2Res = await b.call(
      "perceive",
      { perceptions: [{ who: "Bram", moment: "The Taproom", reach: "whole", content: "The bailiff knocked twice on the rain-streaked glass." }] },
      t2.id,
    );
    const p2Id = String((dataOf(p2Res).perceptions as JsonObject[])[0]?.id);
    await b.t.tie(t2);

    const t3 = await b.t.begin();
    await b.t.writes.run(() => b.t.s.record(b.t.s.writeTarget({ chat: CHAT, turn: t3.id, job: null }), [{ lane: "engine", op: "clock", value: { type: "clock", minutes: 24 * 60, cause: "tick" } }]));
    const p3Res = await b.call(
      "perceive",
      { perceptions: [{ who: "Bram", moment: "The Wharf", reach: "whole", content: "Fog hung low over the harbor pilings." }] },
      t3.id,
    );
    const p3Id = String((dataOf(p3Res).perceptions as JsonObject[])[0]?.id);
    const t3Clock = castClock(b.t.store, USER, CHAT, t3.id)!;
    const day2 = t3Clock.day(t3Clock.now)!;
    await b.t.tie(t3);

    // Bram takes in BOTH perceptions of sc-1!
    const tTake = await b.t.begin();
    expect(
      (
        await b.call(
          "remember",
          {
            memories: [
              { text: "Wren left me a waxed letter.", gist: "Waxed letter.", from: [p1Id] },
              { taken: [p2Id] },
            ],
          },
          tTake.id,
          BRAM,
        )
      ).error,
    ).toBeUndefined();
    await b.t.tie(tTake);

    // Confirm `part: "perceptions"` no longer returns p1 or p2.
    const sceneMap = new Map<string, string | null>([
      [t1.id, "sc-1"],
      [t2.id, "sc-1"],
      [t3.id, "sc-2"],
    ]);
    const toolsWithScenes = new Map(
      (await castTools({ store: b.t.store, writes: b.t.writes, files: shippedTexts(), sources: b.t.shelf.reader, scenes: () => sceneMap, tokens: tokensOf })).map((x) => [x.name, x]),
    );
    const callRead = async (args: JsonObject, agent: AgentRef = BRAM) =>
      await toolsWithScenes.get("self_read")!.run(args, {
        scope: { user: USER, chat: CHAT, session: "s-1" },
        agent,
        run: "run-1",
        callId: `call-${Math.random()}`,
        signal: new AbortController().signal,
        onUpdate: () => undefined,
      });

    expect((dataOf(await callRead({ part: "perceptions" })).perceptions as JsonObject[]).map((p) => p.id)).toEqual([p3Id]);

    // Missing scene/day/turn returns `lived_needs` naming the latest scenes.
    const needs = await callRead({ part: "lived" });
    expect(needs.error).toBe(true);
    expect(wordsFromFiles(needs)).toBe(true);
    expect(texts(needs)[0]).toContain("lived is gone over by scene, day or turn: name one.");
    expect(texts(needs)[0]).toContain("sc-1");
    expect(texts(needs)[0]).toContain("sc-2");

    // `part: "lived"` by scene in default `lines` mode returns BOTH taken-in moments in order!
    const livedLines = await callRead({ part: "lived", scene: "sc-1" });
    expect(livedLines.error).toBeUndefined();
    expect(wordsFromFiles(livedLines)).toBe(true);
    const linesText = texts(livedLines).join("\n");
    expect(linesText).toContain("What reached you in the scene sc-1, moment by moment, a line each");
    expect(linesText).toContain(`Wren slid the waxed letter across the oak counter. [${p1Id}] (taken in)`);
    expect(linesText).toContain(`The bailiff knocked twice on the rain-streaked glass. [${p2Id}] (taken in)`);
    expect(linesText).not.toContain("She did not look back.");
    expect(linesText).not.toContain("SECRET-MISSED-1");
    expect(linesText).not.toContain("ODILE-SECRET-MOMENT");

    // `part: "lived"` by scene in `how: "whole"` mode returns full perception content and still strips `missed`.
    const livedWhole = await callRead({ part: "lived", scene: "sc-1", how: "whole" });
    expect(livedWhole.error).toBeUndefined();
    expect(wordsFromFiles(livedWhole)).toBe(true);
    expect(texts(livedWhole).join("\n")).toContain("She did not look back.");
    expect(texts(livedWhole).join("\n")).not.toContain("SECRET-MISSED-1");
    expect((dataOf(livedWhole).lived as JsonObject[]).map((x) => x.id)).toEqual([p1Id, p2Id]);

    // `part: "lived"` by day and by turn (both turn id and reply message number).
    const livedDay = await callRead({ part: "lived", day: day2 });
    expect((dataOf(livedDay).lived as JsonObject[]).map((x) => x.id)).toEqual([p3Id]);

    const livedTurnId = await callRead({ part: "lived", turn: t1.id });
    expect((dataOf(livedTurnId).lived as JsonObject[]).map((x) => x.id)).toEqual([p1Id]);

    const replyNum = b.t.record().at.replyOf(t2.id)!;
    const livedTurnNum = await callRead({ part: "lived", turn: replyNum });
    expect((dataOf(livedTurnNum).lived as JsonObject[]).map((x) => x.id)).toEqual([p2Id]);

    // Asking as Bram for Odile's lived record is refused!
    const other = await callRead({ part: "lived", scene: "sc-1", who: "Odile" }, BRAM);
    expect(other.error).toBe(true);
    expect(texts(other).join("\n")).not.toContain("ODILE-SECRET-MOMENT");
  });
});

describe("4.71 (c, d, e) mind_set because, cast:self(carried), and scene.opened.carried", () => {
  test("mind_set persists because, renders it in mind and carried views, names only present carried-toward people, and fires scene.opened.carried only at the first piece", async () => {
    const b = await openBench();
    dbs.push(b.t.db);
    const t0 = await b.t.begin();
    expect(
      (
        await b.call(
          "cast_update",
          {
            operations: [
              { op: "cast", who: "Bram", as: "principal" },
              { op: "cast", who: "Wren Mercer", as: "principal" },
              { op: "cast", who: "Odile", as: "principal" },
              { op: "cast", who: "Hale", as: "principal" },
            ],
          },
          t0.id,
        )
      ).error,
    ).toBeUndefined();

    // Bram writes mind entries with and without `because`, plus a relationship toward Wren.
    const setRes = await b.play(
      "mind_set",
      {
        entries: [
          { kind: "want", text: "Get the truth about the causeway out of her.", about: ["Wren Mercer"], because: "she lied once and nearly cost me the cellar" },
          { kind: "plan", text: "Hand Wren the torn seal before she boards.", because: "she cannot pretend she never saw it" },
          { kind: "plan", text: "Ask Wren where the reeve sent the second copy." },
          { kind: "want", text: "Keep Hale away from the ledgers.", about: ["Hale"], because: "he turns every debt into a levy" },
          { kind: "plan", text: "Oil the cellar hinges before dusk.", because: "the squeak wakes the whole house" },
        ],
      },
      t0.id,
      BRAM,
    );
    expect(setRes.error).toBeUndefined();
    expect(wordsFromFiles(setRes)).toBe(true);
    const entries = dataOf(setRes).entries as JsonObject[];
    expect(entries[0]?.because).toBe("she lied once and nearly cost me the cellar");
    expect(entries[2]?.because).toBeUndefined();

    expect(
      (await b.play("relate", { relationships: [{ with: "Wren Mercer", text: "She owes me an honest answer.", trust: -15 }] }, t0.id, BRAM)).error,
    ).toBeUndefined();
    await b.t.tie(t0);

    // 1. `cast:self(mind)` renders `because` in both general and character layouts.
    const generalLayouts: Partial<Record<CastViewName, ReturnType<typeof shippedLayout>>> = {
      mind: shippedLayout("cast-mind.md"),
      carried: shippedLayout("cast-carried.md"),
    };
    const charLayouts: Partial<Record<CastViewName, ReturnType<typeof shippedLayout>>> = {
      mind: shippedLayout("character/cast-mind.md"),
      carried: shippedLayout("character/cast-carried.md"),
    };
    const [genMind, genCarried] = await castViews(["mind", "carried"], {
      store: b.t.store,
      user: USER,
      chat: CHAT,
      turn: null,
      character: "Bram",
      present: ["Bram", "Wren Mercer", "Odile"],
      sources: b.t.shelf.reader,
      layouts: generalLayouts,
      tokens: tokensOf,
    });
    expect(genMind?.text).toContain("Get the truth about the causeway out of her. (about Wren Mercer), because she lied once and nearly cost me the cellar");
    expect(genMind?.text).toContain("Hand Wren the torn seal before she boards., because she cannot pretend she never saw it");

    // 2. `cast:self(carried)` names ONLY present Wren Mercer (never absent Hale, never Odile, never self, never unrelated cellar plan).
    expect(genCarried?.text).toContain("### What Bram carries toward those here");
    expect(genCarried?.text).toContain("Toward Wren Mercer:");
    expect(genCarried?.text).toContain("- Regard: She owes me an honest answer. Trust -15.");
    expect(genCarried?.text).toContain("- Wants: Get the truth about the causeway out of her., because she lied once and nearly cost me the cellar");
    expect(genCarried?.text).toContain("- Means to: Hand Wren the torn seal before she boards., because she cannot pretend she never saw it");
    expect(genCarried?.text).toContain("- Means to: Ask Wren where the reeve sent the second copy. (no reason given)");
    expect(genCarried?.text).not.toContain("Hale");
    expect(genCarried?.text).not.toContain("Odile");
    expect(genCarried?.text).not.toContain("Oil the cellar hinges");

    // Character second-person wording (`character/cast-mind.md`, `character/cast-carried.md`) also renders `because`!
    const [charMind, charCarried] = await castViews(["mind", "carried"], {
      store: b.t.store,
      user: USER,
      chat: CHAT,
      turn: null,
      character: "Bram",
      present: ["Bram", "Wren Mercer", "Odile"],
      sources: b.t.shelf.reader,
      layouts: charLayouts,
      tokens: tokensOf,
    });
    expect(charMind?.text).toContain(", because she lied once and nearly cost me the cellar");
    expect(charCarried?.text).toContain("### What you carry toward the people here");
    expect(charCarried?.text).toContain("- How you stand with them: She owes me an honest answer. Trust -15.");
    expect(charCarried?.text).toContain("- You want: Get the truth about the causeway out of her., because she lied once and nearly cost me the cellar");
    expect(charCarried?.text).toContain("- You mean to: Ask Wren where the reeve sent the second copy. (you gave no reason)");

    // Ensemble layout (`ensemble/cast-carried.md`) renders member's name cleanly too.
    const [ensCarried] = await castViews(["carried"], {
      store: b.t.store,
      user: USER,
      chat: CHAT,
      turn: null,
      character: "Bram",
      present: ["Bram", "Wren Mercer"],
      sources: b.t.shelf.reader,
      layouts: { carried: shippedLayout("ensemble/cast-carried.md") },
      tokens: tokensOf,
    });
    expect(ensCarried?.text).toContain("### What Bram carries toward the people here");
    expect(ensCarried?.text).toContain("- How Bram stands with them: She owes me an honest answer. Trust -15.");

    // When nobody Bram carries toward is present (only Odile), `carried` renders empty.
    const [emptyCarried] = await castViews(["carried"], {
      store: b.t.store,
      user: USER,
      chat: CHAT,
      turn: null,
      character: "Bram",
      present: ["Bram", "Odile"],
      sources: b.t.shelf.reader,
      layouts: charLayouts,
      tokens: tokensOf,
    });
    expect(emptyCarried?.text).toBe("");

    // 3. `scene.opened.carried` fact:
    const tScene1 = await b.t.begin();
    await b.t.tie(tScene1);
    const tScene2 = await b.t.begin();
    await b.t.tie(tScene2);

    let prior = false;
    let presentNow: string[] = ["Bram", "Wren Mercer", "Odile"];
    const facts = castFacts({
      store: b.t.store,
      sources: b.t.shelf.reader,
      onStage: async (_scope, turns) => new Map(turns.map((t) => [t, { who: presentNow, how: "scene" as const, place: "The Hall", time: null }])),
      scenes: async (_scope, turns) => ({
        of: new Map(turns.map((t) => [t, t === tScene1.id || t === tScene2.id ? { id: "sc-open", title: "The Taproom" } : null])),
        closed: new Map(),
      }),
      priorPieceInScene: () => prior,
      jobs: async () => [],
      playerMind: async () => false,
      settings: async () => ({ dreamAfterHours: 24 }),
    });

    // First piece of the scene with Wren present: count = 1, names = ["Wren Mercer"].
    const first = (await facts.read({ user: USER, chat: CHAT, session: "s-1", turn: tScene1.id }, ["scene.opened.carried"], BRAM))["scene.opened.carried"];
    expect(first).toEqual({ count: 1, names: ["Wren Mercer"] });

    // Non-playing agent (Author): count = 0.
    const byAuthor = (await facts.read({ user: USER, chat: CHAT, session: "s-1", turn: tScene1.id }, ["scene.opened.carried"], AUTHOR))["scene.opened.carried"];
    expect(byAuthor).toEqual({ count: 0, names: [] });

    // Second piece of the same scene (`priorPieceInScene` returns true): count = 0.
    prior = true;
    const secondPiece = (await facts.read({ user: USER, chat: CHAT, session: "s-1", turn: tScene1.id }, ["scene.opened.carried"], BRAM))["scene.opened.carried"];
    expect(secondPiece).toEqual({ count: 0, names: [] });

    // Without `priorPieceInScene`, second turn of same scene is 0 while first turn is 1.
    const factsPathOnly = castFacts({
      store: b.t.store,
      sources: b.t.shelf.reader,
      onStage: async (_scope, turns) => new Map(turns.map((t) => [t, { who: presentNow, how: "scene" as const, place: "The Hall", time: null }])),
      scenes: async (_scope, turns) => ({
        of: new Map(turns.map((t) => [t, t === tScene1.id || t === tScene2.id ? { id: "sc-open", title: "The Taproom" } : null])),
        closed: new Map(),
      }),
      jobs: async () => [],
      playerMind: async () => false,
      settings: async () => ({ dreamAfterHours: 24 }),
    });
    expect((await factsPathOnly.read({ user: USER, chat: CHAT, session: "s-1", turn: tScene1.id }, ["scene.opened.carried"], BRAM))["scene.opened.carried"]).toEqual({ count: 1, names: ["Wren Mercer"] });
    expect((await factsPathOnly.read({ user: USER, chat: CHAT, session: "s-1", turn: tScene2.id }, ["scene.opened.carried"], BRAM))["scene.opened.carried"]).toEqual({ count: 0, names: [] });

    // First piece when nobody carried-toward is present (only Odile): count = 0.
    prior = false;
    presentNow = ["Bram", "Odile"];
    const nobody = (await facts.read({ user: USER, chat: CHAT, session: "s-1", turn: tScene1.id }, ["scene.opened.carried"], BRAM))["scene.opened.carried"];
    expect(nobody).toEqual({ count: 0, names: [] });
  });
});

describe("4.71 (f) cast_query known_about", () => {
  test("answers two people's lines across memories, knowledge, and perceptions, and refuses a played person's own session in words", async () => {
    const b = await openBench();
    dbs.push(b.t.db);
    const turn = await b.t.begin();
    expect(
      (
        await b.call(
          "cast_update",
          {
            operations: [
              { op: "cast", who: "Bram", as: "principal" },
              { op: "cast", who: "Wren Mercer", as: "principal" },
              { op: "cast", who: "Odile", as: "principal" },
              { op: "knowledge", who: "Bram", text: "The reeve's seal on the letter has a chipped corner.", how: "He held it to the lamp.", why: "Seen in play." },
              { op: "knowledge", who: "Wren Mercer", text: "The letter with the reeve's seal was forged at the wharf.", how: "She saw the wax press.", why: "Seen in play." },
            ],
          },
          turn.id,
        )
      ).error,
    ).toBeUndefined();

    // Bram has a memory about the letter; Wren has a perception about the letter; Odile has nothing about it.
    expect(
      (
        await b.call(
          "remember",
          { memories: [{ text: "I hid the reeve's letter inside the salt cask.", gist: "Hid the reeve's letter in the salt cask." }] },
          turn.id,
          BRAM,
        )
      ).error,
    ).toBeUndefined();
    expect(
      (
        await b.call(
          "perceive",
          {
            perceptions: [
              { who: "Wren Mercer", moment: "The Wharf", reach: "whole", content: "A clerk stamped the letter with the reeve's seal.", knows: ["A clerk stamped the letter with the reeve's seal."] },
            ],
          },
          turn.id,
        )
      ).error,
    ).toBeUndefined();
    await b.t.tie(turn);

    // Company caller (referee) asks about Bram, Wren Mercer, and Odile.
    const r = await b.play("cast_query", { who: ["Bram", "Wren Mercer", "Odile"], known_about: "the letter with the reeve's seal" }, null, REFEREE);
    expect(r.error).toBeUndefined();
    expect(wordsFromFiles(r)).toBe(true);
    const out = texts(r).join("\n");
    expect(out).toContain("What those named have said and learned of the letter with the reeve's seal:");
    expect(out).toContain("- Bram: Hid the reeve's letter in the salt cask. (memory ");
    expect(out).toContain("- Bram: The reeve's seal on the letter has a chipped corner. (knowledge ");
    expect(out).toContain("- Wren Mercer: The letter with the reeve's seal was forged at the wharf. (knowledge ");
    expect(out).toContain("- Wren Mercer: A clerk stamped the letter with the reeve's seal. (perception ");
    expect(out).toContain("- Odile: nothing they have said, learned or been reached by touches it.");

    const data = dataOf(r);
    expect(data.matter).toBe("the letter with the reeve's seal");
    const people = data.people as JsonObject[];
    expect(people.map((p) => p.who)).toEqual(["Bram", "Wren Mercer", "Odile"]);
    expect((people[0]?.items as JsonObject[]).map((i) => i.kind).sort()).toEqual(["knowledge", "memory"]);
    expect([...new Set((people[1]?.items as JsonObject[]).map((i) => i.kind))].sort()).toEqual(["knowledge", "perception"]);
    expect(people[2]?.items).toEqual([]);

    // Played-person session (`character` and `ensemble`) MUST be refused in words from `cast-answers.md`!
    const refusedChar = await b.play("cast_query", { who: ["Bram", "Wren Mercer"], known_about: "the letter with the reeve's seal" }, null, BRAM);
    expect(refusedChar.error).toBe(true);
    expect(wordsFromFiles(refusedChar)).toBe(true);
    expect(texts(refusedChar)).toEqual([
      "What those present know of a matter is for whoever leads a table or weighs what a person takes on, and cast_query gives none of it to an agent that plays a person: what you know of it is in your own memory.",
    ]);
    expect(JSON.stringify(refusedChar)).not.toContain("forged at the wharf");

    const refusedEns = await b.play("cast_query", { who: ["Bram"], known_about: "the letter with the reeve's seal" }, null, ENSEMBLE);
    expect(refusedEns.error).toBe(true);
    expect(wordsFromFiles(refusedEns)).toBe(true);
  });
});
