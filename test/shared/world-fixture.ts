// An invented world in play (Maple Falls): every part a world may hold, written as an author writes it,
// so that the published schema can be held to a whole document (world-schema.test.ts).

import { INTERRUPT_CLASSES } from "../../src/shared/ids";
import type { InterruptClass, InterruptPolicy } from "../../src/shared/ids";
import type { WorldDoc } from "../../src/shared/world";
import { compileMaps } from "../../src/shared/maps";
import { presetAdjudication } from "../../src/shared/adjudication";

const interrupts = Object.fromEntries(INTERRUPT_CLASSES.map((cls) => [cls, ["invitation", "decline", "incident", "quest", "arrival"].includes(cls) ? "stop" : cls === "bill" ? "note" : "ignore"])) as Record<InterruptClass, InterruptPolicy>;

export function worldFixture(): WorldDoc {
  const terrain: string[] = [];
  for (let y = 0; y < 12; y += 1) for (let x = 0; x < 16; x += 1) terrain.push(y === 6 || x === 7 ? "road" : x > 11 && y < 4 ? "water" : (x + y) % 7 === 0 ? "forest" : x < 4 && y > 8 ? "building" : "grass");
  return compileMaps({
    format: "lre-world-v1",
    id: "w-maple",
    name: "Maple Falls",
    engineVersion: "0.0.1",
    packs: { calendar: { version: 1, config: {} }, space: { version: 1, config: {} }, economy: { version: 1, config: { region: "us-oh" } }, story: { version: 1, config: {} } },
    pins: { generators: { "economy.wallet": 1, "gear.glovebox": 2 }, tables: { "economy.catalog": "9c1d0e7a55aa12bb", "economy.regions": "41aa88d0c3e2f1a9" } },
    kinds: {
      person: {
        id: "person",
        label: "Person",
        fields: {
          cash: { type: "money", label: "Cash", min: 0, domain: "money", level: 2 },
          energy: { type: "number", min: 0, max: 100, label: "Energy" },
          mood: { type: "enum", values: ["calm", "happy", "tense"] },
          job: { type: "text" },
          xp: { type: "number", label: "XP", min: 0, default: 0 },
          level: { type: "number", label: "Level", min: 1, default: 1 },
          might: { type: "number", label: "Might", default: 10 },
          might_mod: { type: "number", label: "Might mod", derived: "floor((self.might - 10) / 2)" },
          hp_max: { type: "number", label: "Max HP", derived: "10 + self.might_mod * 2" },
          hp: { type: "number", label: "Hit points", pool: { max: "hp_max" } },
        },
      },
      npc: { id: "npc", label: "NPC", extends: "person", fields: { schedule: { type: "ref", label: "Schedule" }, wariness: { type: "number", derived: "100 - energy" } } },
      vehicle: { id: "vehicle", label: "Vehicle", pack: "vehicles", fields: { fuel: { type: "number", min: 0, max: 100, domain: "vehicles", level: 2 }, owner: { type: "ref", ref: "person" } } },
    },
    relations: { roommate: { id: "roommate", label: "Roommate", from: "person", to: "person", cardinality: "many_many", symmetric: true, fields: {} } },
    entities: {
      pov: { id: "pov", kind: "person", name: "Sam Rivera", tier: "principal", fields: { cash: 4600, energy: 62, job: "Server", xp: 450, level: 2, might: 14, hp: 9, home: "apartment", bed: "sam_bed" }, relations: [{ type: "roommate", to: "npc_dev" }, { type: "member_of", to: "apt_4b", fields: { role: "Tenant", since: "2025-06-01" } }, { type: "member_of", to: "diner_crew", fields: { role: "Server", rank: 2 } }], class: { story_role: ["lead"] } },
      // Where Sam sleeps, for the Character page's Sleeps picker: a bed in a room of their home.
      sam_bed: { id: "sam_bed", kind: "item", name: "Futon bed", tier: "background", fields: { place: "apartment_bedroom", owner: "pov" }, relations: [] },
      npc_rosie: { id: "npc_rosie", kind: "npc", name: "Rosie Alvarez", tier: "principal", fields: { cash: 120000, mood: "calm" }, relations: [{ type: "member_of", to: "diner_crew", fields: { role: "Owner", rank: 1 } }], agent: true, class: { story_role: ["mentor"], secret: ["in_debt"] }, tags: ["early_riser"] },
      npc_dev: { id: "npc_dev", kind: "npc", name: "Dev Patel", tier: "regulars", fields: { mood: "happy" }, relations: [{ type: "owns", to: "boat1" }, { type: "member_of", to: "apt_4b", fields: { role: "Tenant" } }], agent: true, class: { story_role: ["best_friend"] }, tags: ["mechanic", "night_owl"] },
      npc_mara: { id: "npc_mara", kind: "npc", name: "Mara Kim", tier: "supporting", fields: { mood: "calm" }, relations: [{ type: "member_of", to: "diner_crew", fields: { role: "Cook", rank: 2 } }], class: { story_role: ["rival"], secret: ["informant"] }, tags: ["night_owl"] },
      npc_drifter: { id: "npc_drifter", kind: "npc", name: "The Drifter", tier: "background", fields: {}, relations: [], visibility: "known_by", knownBy: { memberOf: ["diner_crew"] } },
      apt_4b: { id: "apt_4b", kind: "household", name: "Apartment 4B", tier: "background", fields: {}, relations: [] },
      diner_crew: { id: "diner_crew", kind: "company", name: "Rosie's Diner crew", tier: "background", fields: {}, relations: [] },
      car1: { id: "car1", kind: "vehicle", name: "2011 Civic", tier: "supporting", fields: { fuel: 38, owner: "pov" }, relations: [] },
    },
    classifications: {
      story_role: {
        id: "story_role",
        label: "Story role",
        multiple: false,
        shown: true,
        order: 0,
        description: "Who someone is to your story.",
        values: { lead: { label: "Lead" }, ally: { label: "Ally" }, best_friend: { label: "Best friend", parent: "ally" }, mentor: { label: "Mentor", parent: "ally" }, rival: { label: "Rival" }, love_interest: { label: "Love interest" } },
      },
      secret: {
        id: "secret",
        label: "Hidden agenda",
        multiple: true,
        order: 1,
        description: "GM-only: what players must find out for themselves.",
        values: { in_debt: { label: "In debt", description: "Owes the wrong people." }, informant: { label: "Informant" }, police: { label: "Police informant", parent: "informant" } },
      },
    },
    places: {
      maple: { id: "maple", name: "Maple Falls", timeZone: "America/New_York", grid: "town", fields: {} },
      diner: { id: "diner", name: "Rosie's Diner", parent: "maple", sceneType: "conversation", cell: { x: 7, y: 5 }, fields: {} },
      apartment: { id: "apartment", name: "Apartment 4B", parent: "maple", sceneType: "downtime", cell: { x: 2, y: 9 }, fields: {} },
      apartment_bedroom: { id: "apartment_bedroom", name: "Bedroom", parent: "apartment", fields: {} },
    },
    routes: { r1: { id: "r1", from: "apartment", to: "diner", modes: { walk: { minutes: 18 }, road: { minutes: 5, distanceKm: 2.4 } }, bidirectional: true } },
    grids: { town: { id: "town", width: 16, height: 12, cellMeters: 100, terrain, blocked: [20, 21, 36, 37], zones: { downtown: [87, 88, 89, 103, 104, 105] } } },
    maps: {
      diner_floor: {
        id: "diner_floor",
        scope: "diner",
        title: "Rosie's Diner",
        layout: ["###########", "#bbbb#kkkk#", "#bbbb+kkkk#", "#cccccccc.#", "####+######"],
        legend: { b: { place: "diner_booths" }, k: { place: "diner_kitchen" }, c: { place: "diner_counter" } },
        places: [
          { id: "diner_booths", name: "Booths" },
          { id: "diner_kitchen", name: "Kitchen" },
          { id: "diner_counter", name: "Counter" },
        ],
      },
    },
    rules: { payday: { id: "payday", on: { tick: "day" }, when: "weekday(now) == 5", do: [{ type: "economy.pay", args: { to: "pov", cents: "61240" } }], interrupt: false } },
    actions: { "sheets.persuade": { id: "sheets.persuade", label: "Persuade", params: { target: { type: "ref", ref: "person" } }, requires: ["present(target)"], check: "persuade", outcomes: { success: [], partial: [], fail: [] }, duration: "5", lexicon: ["persuade", "convince", "talk into"], observable: "talks earnestly" } },
    checks: { persuade: { id: "persuade", dice: "2d6", modifier: "charm(pov)", bands: [{ outcome: "fail", max: 5 }, { outcome: "partial", min: 6, max: 7 }, { outcome: "success", min: 8 }] } },
    calendar: { system: "gregorian", epoch: "2026-10-19T00:00", timeZone: "America/New_York", dayParts: [{ id: "morning", label: "Morning", start: "06:00" }, { id: "afternoon", label: "Afternoon", start: "12:00" }, { id: "evening", label: "Evening", start: "18:00" }, { id: "night", label: "Night", start: "22:00" }], holidays: [{ id: "halloween", label: "Halloween", rule: { type: "fixed", month: 10, day: 31 }, dayOff: false }, { id: "thanksgiving", label: "Thanksgiving", rule: { type: "nth_weekday", month: 11, weekday: 4, n: 4 }, dayOff: true }] },
    schedules: {
      rosie_shift: { id: "rosie_shift", owner: "npc_rosie", target: "place", recurrence: { every: "week", weekdays: [1, 2, 3, 4, 5, 6], except: ["thanksgiving"] }, slots: [{ start: "05:30", end: "14:00", value: "diner" }, { start: "14:00", end: "22:00", value: "home" }, { start: "22:00", end: "05:30", value: "home" }] },
      crew_breakfast: { id: "crew_breakfast", owner: { memberOf: ["diner_crew"], class: { story_role: ["ally"] }, tier: ["principal", "regulars"] }, target: "place", recurrence: { every: "week", weekdays: [0] }, slots: [{ start: "08:00", end: "09:00", value: "diner" }] },
      weather: { id: "weather", target: "weather", recurrence: { every: "day" }, slots: [{ start: "00:00", end: "12:00", weighted: [{ value: "clear", weight: 3 }, { value: "light_rain", weight: 2 }] }, { start: "12:00", end: "24:00", given: { clear: [{ value: "clear", weight: 4 }] }, weighted: [{ value: "clear", weight: 1 }] }] },
    },
    tracks: {
      q_raise: {
        id: "q_raise",
        kind: "quest",
        label: "Ask for a raise",
        owner: "pov",
        start: "start",
        visibility: "public",
        stages: {
          start: { label: "Thinking about it", next: [{ to: "case", when: "regard(npc_rosie, pov) >= 1" }] },
          case: { label: "Build the case", cue: "Rosie respects people who show up early.", objectives: [{ label: "Cover two extra shifts", when: "shifts_covered >= 2" }, "vouched"], next: [{ to: "ask", when: "vouched" }], fail: { when: "fired", to: "lost" }, hints: ["Mr. Okafor talks to Rosie every morning."] },
          ask: { label: "Ask Rosie", next: [{ to: "done", when: "outcome == 'yes'" }, { to: "case", when: "outcome == 'later'" }] },
          done: { label: "Raise granted", next: [], rewards: [{ type: "set", args: { entity: "pov", field: "wage", value: "wage + 150" } }] },
          lost: { label: "Lost the job", next: [] },
          orphan: { label: "Old idea", next: [] },
        },
      },
    },
    tables: {
      "economy.catalog": {
        id: "economy.catalog",
        pack: "economy",
        schema: "lre-table/economy.catalog/v1",
        revision: "9c1d0e7a55aa12bb3344556677889900",
        label: "Catalog",
        source: { dataPack: "modern-us", file: "us/prices.json", sourceSchema: "lre-data-src/us/prices/v1", reflectsPeriod: "2025", approximate: true, basis: "Typical US retail prices" },
        columns: { label: { type: "text" }, category: { type: "enum", values: ["food", "fuel", "household"] }, unit: { type: "text", optional: true }, price_cents: { type: "band", unit: "cents" } },
        rows: {
          coffee: { label: "Coffee", category: "food", unit: "cup", price_cents: { min: 200, typical: 325, max: 550 } },
          pancakes: { label: "Pancake stack", category: "food", price_cents: { min: 600, typical: 899, max: 1400 } },
          gas_regular: { label: "Gasoline (regular)", category: "fuel", unit: "gal", price_cents: { min: 280, typical: 349, max: 520 } },
          bad_row: { label: "Paper towels", category: "household", price_cents: { min: 900, typical: 400, max: 1200 } },
        },
      },
    },
    realism: { preset: "story", levels: { money: 1, gear: 1, vehicles: 1, castlife: 1, relationships: 1, space: 2, calendar: 2, weather: 1, sheets: 1 }, tierCaps: { principal: {}, supporting: {}, background: {} }, claims: { mode: "ask", capped: true } },
    time: { sceneTicks: { conversation: 2, action: 0.5, exploration: 10, downtime: 30 }, interrupts, speedThrough: { sleep: { mode: "offer", thresholdMinutes: 30 } }, montage: "key", unitCap: { agentDays: 600, events: 5000 } },
    sections: { scene: { id: "scene", label: "Scene", rank: 10, template: "Place: {place}. Present: {present}.", position: { type: "native" } } },
    lore: {
      harbor_history: { id: "harbor_history", title: "Harbor history", content: "Maple Street grew around the old cannery.", keys: ["cannery", "harbor"], links: [], aliases: ["the old cannery"], topics: ["Town history"] },
      rosies_diner: { id: "rosies_diner", title: "Rosie's Diner", content: "Rosie's opens at six and closes at three. The booths by the window go first; the counter is for regulars.", keys: ["diner"], links: ["diner", "npc_rosie"], aliases: ["Rosie's", "the diner"], topics: ["Town places"], source: { kind: "book", bookId: "book-town", entryId: "e-diner", hash: "stale" } },
      rosie_debt: { id: "rosie_debt", title: "Rosie's debt", content: "Rosie owes the bank for the diner's new fryer and hides it from the staff.", keys: [], links: ["npc_rosie"], topics: ["Rosie"], secret: true, gate: "stage.secret_debt == 'known'", audience: ["npc.choose", "brief"] },
      okafor_breakfast: { id: "okafor_breakfast", title: "Mr. Okafor's breakfast", content: "Mr. Okafor takes two eggs over easy and reads the paper front to back.", keys: [], links: [], source: { kind: "chat", chatId: "chat-1", messageId: "m-12" } },
    },
    // Build → Routines: the crew's opening shift and the regulars' lunch rest on lore, Dev's week on his sheet; night owls sleep late; Mara has no routine.
    routines: {
      crew_days: { id: "crew_days", label: "The diner crew's days", owner: "diner_crew", blocks: [{ id: "open_diner", label: "Opens the diner", activity: "work", kind: "fixed", at: "05:30", minutes: 570, priority: 5, place: { place: "diner" }, days: { off: "never" }, source: { type: "lore", entry: "rosies_diner", quote: "Rosie's opens at six and closes at three." } }] },
      regulars: { id: "regulars", label: "Regulars at the counter", owner: "npc", blocks: [{ id: "counter_lunch", label: "Lunch at the counter", activity: "lunch", kind: "optional", window: { from: "11:30", to: "13:30" }, minutes: 40, chance: 0.5, perWeek: 2, place: { place: "diner" }, source: { type: "lore", entry: "rosies_diner", quote: "the counter is for regulars" } }] },
      night_owls: { id: "night_owls", label: "Night owls", owner: { tag: ["night_owl"] }, blocks: [{ id: "sleep", label: "Sleep", activity: "sleep", kind: "flexible", window: { from: "01:00", to: "03:00" }, minutes: 450, priority: 5, place: "home" }] },
      dev_week: {
        id: "dev_week",
        label: "Dev's week",
        owner: "npc_dev",
        blocks: [
          { id: "boat", label: "Works on the boat", activity: "leisure", kind: "flexible", window: { from: "17:00", to: "20:00" }, minutes: 120, perWeek: 3, priority: 4, place: "here", company: { who: { ids: ["pov"] }, invite: true }, source: { type: "sheet", entity: "npc_dev", field: "job", quote: "Mechanic" } },
          { id: "breakfast", off: true },
        ],
      },
      mara_none: { id: "mara_none", owner: "npc_mara", inherit: false, blocks: [] },
    },
    loreIndex: { terms: { "the diner": ["rosies_diner"], cannery: ["harbor_history"] }, topics: { town_places: { label: "Town places", entries: ["rosies_diner"] } } },
    steps: { brief: { id: "brief", purpose: "brief", template: "Summarize the scene for the narrator.", output: "text", signals: ["scene_change"] } },
    suppressed: [],
    seedMode: "fresh",
    lenientPricing: false,
    currency: { code: "USD", symbol: "$", minorUnit: "cent", decimals: 2, format: "{sign}{symbol}{amount}" },
    pov: "pov",
    tiers: {
      principal: { label: "Leads", band: "principal", order: 0 },
      regulars: { label: "Regulars", band: "supporting", order: 1, agentDefault: true, description: "The diner's daily faces: they keep their own routines." },
      supporting: { label: "Supporting", band: "supporting", order: 2 },
      background: { label: "Background", band: "background", order: 3 },
    },
    ruleset: {
      adjudication: { ...presetAdjudication("balanced"), preset: "custom", checks: "risky", riskyAt: 0.8, description: { weight: "dc", max: 3, advantageAt: 2 } },
      minLevels: { sheets: 3 },
      progression: {
        character: { label: "Level", xpField: "xp", levelField: "level", thresholds: [0, 300, 900, 2700, 6500], maxLevel: 5, kind: "person", onLevel: [{ type: "add", args: { entity: "self", field: "might", delta: "=level % 2 == 0 ? 1 : 0" } }] },
      },
      sheet: {
        sections: [
          { id: "vitals", label: "Vitals", rows: [{ pool: "hp" }, { progression: "character" }, { field: "energy" }] },
          { id: "abilities", label: "Abilities", rows: [{ field: "might" }, { formula: "self.might_mod >= 0 ? \"+\" + self.might_mod : self.might_mod", label: "Might modifier" }, { field: "cash" }] },
        ],
      },
    },
    start: { place: "apartment", at: "2026-10-19T07:00" },
  });
}
