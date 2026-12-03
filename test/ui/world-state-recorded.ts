// What the World page's views are drawn from in the tests: the routes' replies for the lighthouse story of
// `recorded.ts`, as RPE would answer them (every name invented): the world state as the Overview reads it, with a
// line of a kind the page has no row for, a page of Browse's rows, the search, and the changes between two turns.

import type { WorldKindRow, WorldKindsReply, WorldOverviewReply, WorldSearchReply, WorldStateLine } from "../../src/shared/api";

const line = (kind: string, depth: number, fields: WorldStateLine["fields"]): WorldStateLine => ({ kind, depth, fields });

/** The world state at the chat's head: the scene in the lamp room, a clock paused for it, two of his edits since the newest turn. */
export const OVERVIEW: WorldOverviewReply = {
  turn: "turn-31",
  n: 31,
  head: true,
  sinceEdits: 2,
  tokens: 412,
  budget: 16_000,
  missing: null,
  sections: {
    horizon: [
      line("level_place", 0, { ref: "place:lamp-room", id: "lamp-room", name: "The Lamp Room", reflection: { pieces: [{ kind: "reflection_people", fields: { n: 2, one: false, notable: { names: ["Ash", "Moira Vell"] } } }, { kind: "reflection_things", fields: { n: 1, one: true } }, { kind: "reflection_due", fields: { n: 1, one: true, after: 30, kind: "arrival" } }] } }),
      line("place_none", 1, { part: "since" }),
      line("value", 1, { key: "time", value: "Sat 14 Sep 1912, 9:40 PM", system: "calendar", from: { ref: "place:calder-point", name: "Calder Point" }, paused: true }),
      line("value", 1, { key: "weather", value: "north wind, sleet", system: "weather", from: { ref: "place:calder-point", name: "Calder Point" } }),
      line("value", 1, { key: "keeper", value: "Moira Vell", turn: 31, precision: "exact", standing: "proposed", source: "gm", from: { ref: "place:calder-point", name: "Calder Point" } }),
      line("level_entity", 1, { ref: "entity:moira", id: "moira", name: "Moira Vell", what: "Character" }),
      line("value", 2, { key: "doing", value: "trimming the wick" }),
      line("level_entity", 2, { ref: "entity:lantern", id: "lantern", name: "Brass lantern", what: "Item", equipped: true }),
      line("value", 3, { key: "in", value: "Moira Vell" }),
      line("horizon_words", 0, { text: "the long fog" }),
    ],
    above: [
      line("level_place", 0, { ref: "place:calder-point", id: "calder-point", name: "Calder Point" }),
      line("value", 1, { key: "weather", value: "north wind, sleet", system: "weather" }),
      line("level_world", 0, { ref: "world", id: "world", name: "The Calder coast" }),
      line("value", 1, { key: "time", value: "Sat 14 Sep 1912, 9:40 PM", system: "calendar" }),
    ],
    around: [line("level_place", 0, { ref: "place:lantern-gallery", id: "lantern-gallery", name: "The Gallery" }), line("on_the_way", 0, { who: "Tam", to: "The Lamp Room", after: 25 })],
    due: [
      line("due_scene", 0, {}),
      line("due", 0, { after: 30, kind: "arrival", what: "Ash is due on the stairs", where: "The Lamp Room", who: "Ash" }),
      line("due_beyond", 0, {}),
      line("due", 0, { after: 600, when: "Sun 15 Sep 1912, 8:00 AM", kind: "tide", what: "The tide turns" }),
    ],
    passed: [line("fell_left", 0, { left: 1, total: 2, one: true }), line("fell_due", 0, { ago: 90, kind: "visit", what: "The supply boat came in", who: "Tam" })],
    open: [
      line("quest", 0, { id: "lamp-fault", label: "The failing lamp", kind: "quest", stage: "Asked", owner: "Moira Vell", turn: 31, precision: "exact", source: "gm", way: { quest: "The failing lamp [lamp-fault]", from: "Asked", to: "Found", fails: false, call: "{}" } }),
      line("thread", 0, { id: "wreck", text: "The wreck's cargo", kind: "mystery", state: "open", hot: true, names: { names: ["Calder Point"] } }),
    ],
    changed: [
      line("changed", 0, { lane: "story", n: 2, one: false, ops: { list: ["set", "move"] }, touched: { names: ["Moira Vell", "Calder Point"], refs: ["entity:moira", "place:calder-point"] }, by: { names: ["author"] } }),
      line("changed_his", 0, { lane: "engine", n: 1, one: true, touched: { names: ["The Lamp Room"], refs: ["place:lamp-room"] }, unapplied: 1 }),
      line("changed_none", 0, { lane: "engine" }),
    ],
    unsettled: [
      line("unsettled_fact", 0, { at: "Moira Vell", id: "f1", key: "age", value: "about sixty", turn: 30, precision: "vague", standing: "assumed", unsourced: true }),
      line("unsettled_value", 0, { at: "The Lamp Room", key: "glass", value: "cracked", turn: 31, precision: "approximate", standing: "proposed", unsourced: true }),
      line("unsettled_change", 0, { op: "set", lane: "engine", between: true, about: { names: ["Moira Vell"] }, value: "{}", applied: false, by: "player", codes: ["unknown_entity"], reports: { pieces: [{ kind: "unsettled_code", fields: { code: "unknown_entity" } }] } }),
      line("unsettled_stopped", 0, { op: "move", turn: 30, about: { names: ["Tam"] }, value: "{}", codes: ["gone"] }),
      line("unsettled_hold", 0, { kind: "held_twice", things: { names: ["Brass lantern"] }, fix: { pieces: [{ kind: "fix_move", fields: { item: "Brass lantern", to: "The Lamp Room" } }] } }),
      line("ember_count", 0, { n: 3, where: "The Hall", lit: { names: ["north", "south"] } }),
    ],
    outline: [line("realism", 0, { preset: "story", money: 2, gear: 1 }), line("level_place", 0, { ref: "place:calder-point", id: "calder-point", name: "Calder Point" }), line("level_place", 1, { ref: "place:lamp-room", id: "lamp-room", name: "The Lamp Room" })],
  },
};

const person = (id: string, name: string, over: Partial<WorldKindRow> = {}): WorldKindRow => ({ ref: `entity:${id}`, id, name, what: "person", where: "place:lamp-room", whereName: "The lamp room", place: "place:lamp-room", placeName: "The lamp room", tier: "principal", gone: false, open: null, stage: null, ...over });

/** The first page of the people, of three: a page of two, and where the next starts. */
export const PEOPLE_FIRST: WorldKindsReply = { kind: "people", total: 3, next: "entity:ash", items: [person("moira", "Moira Vell"), person("ash", "Ash")] };

/** The last page of them: one who is gone, in a place beside the lamp room's, held by a boat (not a place), a level above it. */
export const PEOPLE_LAST: WorldKindsReply = { kind: "people", total: 3, next: null, items: [person("tam", "Tam", { tier: "background", gone: true, where: "entity:skiff", whereName: "The skiff", place: "place:quay", placeName: "The quay" })] };

export const NO_PEOPLE: WorldKindsReply = { kind: "people", total: 0, next: null, items: [] };

/** The quests: the world's one, open at its first stage. */
export const QUESTS: WorldKindsReply = {
  kind: "quests",
  total: 1,
  next: null,
  items: [{ ref: "quest:lamp-fault", id: "lamp-fault", name: "The failing lamp", what: "quest", where: null, whereName: null, place: null, placeName: null, tier: null, gone: false, open: true, stage: "Asked" }],
};

/** What the search finds for "lamp": a place and a quest, best first, with one more than it gives. */
export const FOUND: WorldSearchReply = {
  words: "lamp",
  hits: [
    { ref: "place:lamp-room", kind: "place", name: "The lamp room", what: "place", where: "place:calder-point", whereName: "Calder Point", matched: "name" },
    { ref: "quest:lamp-fault", kind: "quest", name: "The failing lamp", what: "quest", where: null, whereName: null, matched: "objective" },
  ],
  more: 1,
};
