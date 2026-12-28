// CORE §§3.3, 9.1–9.3, API ch. 2 and UX §2. Founding data belongs
// to the manifest. Each opening uses the same living cast and geography.
import { arr,compile,map,obj,str,union,type Static } from "@earendil-works/pi-schema";
import { blueprintGranularitySchema,pacingPostureSchema,worldSurfaceVoiceSchema } from "../../kernel/types";
import type { EntityState, createOpening } from "../../kernel/cow";
import type { ParcelMap, Portal } from "../../kernel/spatial";
import type { AuthorityGrant, CharacterGender, KernelRelation, SovereigntyProfile, WorldSurfaceVoice } from "../../kernel/types";
import { abilityProfile, characterSheet, charter, garment, openingBalance, type InitialRecord } from "./records";
import { weatherConditions } from "../packs/weather";

type Opening = Omit<Parameters<typeof createOpening>[1], "worldId">;

type Place = { entity: EntityState; floorPlan: ParcelMap };
type Origin = { lensId: string; entityId: string; title: string; background: string };

const name=str({pattern:"\\S"});
const genrePreset=obj({presetId:name,title:name,tagline:name,description:name,surfaceVoice:worldSurfaceVoiceSchema,
  defaultPacingPosture:pacingPostureSchema,defaultGranularity:union([blueprintGranularitySchema,map(blueprintGranularitySchema)]),
  blueprintIds:arr(name,{uniqueItems:true}),eraVocabularySkins:map(name),enabledArtifactArchetypes:arr(name,{uniqueItems:true}),
  recommendedStarterWorkspaceOrder:arr(name,{uniqueItems:true})});
type GenrePreset=Static<typeof genrePreset>;
export interface StarterWorldManifest {
  preset?:GenrePreset;
  starterId: string;
  title: string;
  tagline: string;
  description: string;
  surfaceVoice: WorldSurfaceVoice;
  defaultSovereignty: SovereigntyProfile;
  blueprintIds: string[];
  originLenses: Origin[];
  openings: Opening[];
  initialPlaces: Place[];
  portals: Portal[];
  povEntityId: string;
  initialEntities: EntityState[];
  initialRelations: KernelRelation[];
  initialRecords: InitialRecord[];
  initialComponents: { blueprintId: string; entityId: string; componentId: string; data: unknown }[];
}

function entity(entityId: string, canonicalName: string, ...args: ["person", CharacterGender] | [Exclude<EntityState["kind"],"person">]): EntityState {
  const [kind, gender] = args;
  return { entityId, canonicalName, kind, standing: "established", aliases: [], aliveOrIntact: true, createdAtTurnSeq: 1,
    ...(kind === "person" && { gender }) };
}
function room(id: string, name: string, anchor: string, scaleMeters: ParcelMap["scaleMeters"], doorX: number): Place {
  const walls = [
    { from: { x: 0, y: 0 }, to: { x: 8, y: 0 } }, { from: { x: 0, y: 6 }, to: { x: 8, y: 6 } },
    { from: { x: 8-doorX, y: 0 }, to: { x: 8-doorX, y: 6 } },
    { from: { x: doorX, y: 0 }, to: { x: doorX, y: 2.4 } },
    { from: { x: doorX, y: 3.6 }, to: { x: doorX, y: 6 } },
  ];
  return { entity: { ...entity(id, name, "place"), place: { level: "room", parentPlaceIds: [] } },
    floorPlan: { scaleMeters, walls, rooms: [{ id, label: name, x: 0, y: 0, width: 8, height: 6, anchorZone: anchor }],
      fixtures: [{ label: anchor, x: 3, y: 1 }], anchorZones: [
        { name: "Entrance", portalId: "passage", posM: { x: doorX, y: 3, z: 0 } },
        { name: anchor, posM: { x: 3, y: 1.5, z: 0 } },
      ] } };
}

type Preset = Pick<StarterWorldManifest, "starterId" | "title" | "tagline" | "description" | "surfaceVoice" | "blueprintIds"> & {
  rooms: [[string, string, string], [string, string, string]];
  cast: [string, string, string, string, CharacterGender][];
  scenes: [string, string][];
  kit: [string, string, string];
  scale: 0.74 | 1 | 1.5;
  closed: boolean;
  clock: string;
  collective: [string, "guild" | "company" | "household", string];
  routine: string;
  sky: { condition: keyof typeof weatherConditions; temperatureC: number; windKph: number };
  calendar: { kind: "gregorian" | "custom"; year: number; month: number; monthName: string; season: string;
    weekday: string; weekdayIndex: number };
  purse?: { currency: string; minorUnits: number; balance: number };
};

const dailyLife = ["collectives-governance", "castlife", "weather", "calendar-culture"];

function preset(p: Preset): StarterWorldManifest {
  const [[first, , anchor], [second]] = p.rooms;
  const originLenses = p.cast.map(([entityId, , title, background]) => ({ entityId, lensId: entityId + "-origin", title, background }));
  const people = p.cast.map(([id, name, , , gender], i): EntityState => ({
    ...entity(id, name, "person", gender), presence: "present", seatIds: ["character:" + id],
    physicalParent: { mode: "at_place", pose: { realityId: "r1", placeId: i === 2 ? second : first,
      anchorZone: i === 2 ? p.rooms[1][2] : anchor, posM: { x: 2.125 + i * 1.25, y: 1.6, z: 0 },
      footprintM: { w: 0.55, d: 0.45 }, posture: "standing", facingDeg: i === 0 ? 0 : 180 } },
  }));
  const povEntityId = people[0].entityId;
  const initialRecords: InitialRecord[] = [];
  function add(blueprintId: string, tableId: string, recordId: string, data: InitialRecord["data"]) {
    if (p.blueprintIds.includes(blueprintId)) initialRecords.push({ blueprintId, tableId, recordId, data });
  }
  const gear: EntityState[] = [];
  const [groupName, collectiveKind, title] = p.collective;
  const collectiveEntityId = "society", officeId = "steward";
  const society = { ...entity(collectiveEntityId, groupName, "collective"), collectiveMeta: { collectiveKind } };
  const authorityGrants: AuthorityGrant[] = [{ kind: "disburse_up_to", scopeEntityIds: [collectiveEntityId] },
    { kind: "vote", scopeEntityIds: [collectiveEntityId] }];
  add("collectives-governance", "charters", collectiveEntityId, charter(collectiveEntityId, groupName, collectiveKind));
  add("collectives-governance", "offices", officeId, { officeId, collectiveEntityId, title,
    holderEntityId: povEntityId, holderLabel: people[0].canonicalName, status: "filled", authorityGrants });

  // These are opening projections. Subsequent days belong to the mounted
  // calendar, with the same local date visible in the Atlas and POV folio.
  const { kind, ...date } = p.calendar;
  const { year, month, monthName, season, weekday, weekdayIndex } = date;
  const custom = kind === "custom";
  const initialClockMs = custom ? 0 : Date.UTC(year, month - 1, 1, 9);
  const endpoints = { fromEntityId: povEntityId, toEntityId: collectiveEntityId, validFromClockMs: initialClockMs };
  const initialRelations: KernelRelation[] = [
    { ...endpoints, relationId: "member:" + povEntityId, type: "member_of", visibility: "public", attributes: { tier: "member" } },
    { ...endpoints, relationId: "office:" + JSON.stringify(["collectives-governance", officeId]), type: "holds_office_in",
      visibility: "restricted", attributes: { officeTitle: title, authorityGrants } },
  ];
  const era = custom ? "Local era" : "CE";
  const prefix = String(year).padStart(4, "0") + "-" + String(month).padStart(2, "0") + "-";
  const projection = { ...date, clockMs: initialClockMs, era, eraYear: year, day: 1,
    localDate: weekday + ", 1 " + monthName + " " + year + " " + era, dateKey: prefix + "01",
    workingDay: custom || weekdayIndex > 0 && weekdayIndex < 6, lunarPhaseIndex: 0, lunarPhaseLabel: "New moon",
    lunarMarks: 1, cycles: [], activeFestivals: [], festivalDisplay: "None",
    payPeriodKey: prefix + "01", nextPayday: prefix + "15", nextPeriodKey: prefix + "15" };
  const config = {
    ...custom ? { kind: "custom", epochYear: year, epochWeekday: weekdayIndex,
      months: [{ name: monthName, days: 30, season }, { name: "Frost", days: 30, season: "Winter" },
        { name: "Thaw", days: 30, season: "Spring" }, { name: "Sun", days: 30, season: "Summer" }],
      festivals: [{ name: p.clock, month, day: 2 }] } : { kind: "gregorian" },
    lunarAnchorClockMs: initialClockMs, observerEntityIds: [povEntityId], paydayEntityIds: p.purse ? [povEntityId] : [],
  };
  const name = p.rooms[0][1], label = people[0].canonicalName;
  const local = { placeId: first, name, date: projection, cycleSummary: "None", localTime: custom ? "00:00" : "09:00" };
  add("calendar-culture", "calendars", first, { ...local, ownerEntityId: first, status: "local", config });
  add("calendar-culture", "calendars", JSON.stringify(["observer", povEntityId]),
    { ...local, ownerEntityId: povEntityId, status: "observed" });
  add("calendar-culture", "cultural_norms", first, { placeId: first, calendarId: first, name,
    workweek: "Monday, Tuesday, Wednesday, Thursday, Friday" + (custom ? ", Saturday, Sunday" : ""),
    payCycle: "1, 15", offsetMinutes: 0, status: projection.workingDay ? "working" : "rest" });

  const hour = 3600000, dueClockMs = initialClockMs + hour;
  const duty = { ownerEntityId: povEntityId, placeId: first, label: p.routine, title: label + " · " + p.routine, anchorZone: anchor };
  const routineId = JSON.stringify([povEntityId, p.routine]);
  add("castlife", "routines", routineId, { ...duty, routineId, startHour: 8, endHour: 12, priority: 1, status: "active",
    offsetMinutes: 0, nextClockMs: initialClockMs + (custom ? 8 : 23) * hour, body: name + " · 8–12" });
  const obligationId = JSON.stringify([povEntityId, p.routine, dueClockMs]);
  const due = projection.localDate + (custom ? " 01:00" : " 10:00"), body = name + " · " + due + " · scheduled";
  add("castlife", "obligations", obligationId, { ...duty, obligationId, placeName: name, dueClockMs, alertHours: 1,
    nextSignalClockMs: initialClockMs, alerted: false, status: "scheduled", body,
    board: { type: "BoardView", emptyNotice: { type: "EmptyNotice", title: "No commitments", body: "Choose a commitment." },
      columns: [{ id: "duty", label: "Commitment", count: 1, cards: [{ id: "visit", title: duty.title, body }] },
        { id: "deadline", label: "Due", count: 1, cards: [{ id: "time", title: due, body: "One hour of notice" }] },
        { id: "state", label: "Progress", count: 1, cards: [{ id: "state", title: "Scheduled", body: anchor }] }] } });
  const currentRoutine = custom ? "Free time" : p.routine;
  add("castlife", "offscreen_beats", JSON.stringify([povEntityId, 0]), {
    ownerEntityId: povEntityId, placeId: first, label, title: label + " · " + projection.localDate,
    body: currentRoutine + " · Comfortable", currentRoutine, nextCommitment: p.routine, status: "settled",
    moved: false, sequence: 0, clockMs: initialClockMs, missed: 0, upcoming: 1,
    needs: { hunger: 20, fatigue: 20, stress: 0, social: 0, statusSummary: "Comfortable", lastUpdatedClockMs: initialClockMs,
      rates: { hunger: 4, fatigue: 3, stress: 0, social: 2 } } });
  const [rain, visualModifier, visibilityMeters, sensorySummary] = weatherConditions[p.sky.condition];
  const ambientNoiseDb = Math.max(rain, Math.round(Math.max(0, p.sky.windKph - 10) / 5));
  const sky = { ...p.sky, ambientNoiseDb, visualModifier, visibilityMeters, sensorySummary, placeId: first,
    observedAt: initialClockMs, label: name, acousticSummary: ambientNoiseDb + " dB of masking",
    temperature: p.sky.temperatureC + " °C · " + Math.round(p.sky.temperatureC * 1.8 + 32) + " °F" };
  add("weather", "region_weather", first, { ...sky, seasonalBaseline: p.sky, stagedCourse: [], outdoorPortals: [],
    overrideSummary: "None", observerEntityIds: [povEntityId], phase: p.sky.condition.replaceAll("_", " "), courseLength: 1, completed: 1 });
  add("weather", "sensory_conditions", povEntityId, { ...sky, ownerEntityId: povEntityId });
  if (p.purse && p.blueprintIds.includes("economy-core")) {
    const { currency, minorUnits, balance } = p.purse;
    initialRecords.push(...openingBalance("purse", povEntityId, "Purse", currency, minorUnits, balance, initialClockMs, 0));
    if (p.blueprintIds.includes("economy-modern-banking")) {
      gear.push({ ...entity("card", "Lakeside debit card", "item"),
        physical: { massKg: 0.005, volumeL: 0.004, quantity: 1, stackable: false },
        physicalParent: { mode: "inside", parentEntityId: povEntityId, slot: "stowed" } });
      add("economy-modern-banking", "payment_cards", "debit", { cardId: "debit", accountId: "purse",
        holderEntityId: povEntityId, itemEntityId: "card", network: "Lakeside", label: "Lakeside debit card",
        last4: "3052", status: "active", statusLabel: "Active" });
    }
  }
  if (p.blueprintIds.includes("vehicles")) {
    const boat = "skiff", cabin = "deck";
    gear.push({ ...entity(boat, "Borrowed skiff", "vehicle"), physicalParent: { mode: "at_place",
      pose: { realityId: "r1", placeId: first, anchorZone: "Entrance", posM: { x: 6, y: 3, z: 0 } } } },
      { ...entity(cabin, "Skiff deck", "place"), place: { level: "room", parentPlaceIds: [], mobileFrameEntityId: boat } });
    add("vehicles", "fleet_records", boat, { vehicleRecordId: boat, vehicleEntityId: boat, vehicleClass: "boat",
      label: "Borrowed skiff", interiorPlaceId: cabin, placeId: first, placeLabel: name, useGrants: [povEntityId],
      propulsion: "fuel", fuelPct: 50, fuelCapacity: 24, conditionPct: 65, passengerSeatCount: 1, cargoCapacityKg: 100,
      status: "parked", statusLabel: "Parked", seized: false, cruiseSpeedKph: 18 });
  }
  if (p.blueprintIds.includes("outfits-edc")) {
    gear.push({ ...entity("wardrobe", p.kit[0], "container"), physicalParent: { mode: "at_place",
      pose: { realityId: "r1", placeId: first, posM: { x: 1, y: 5, z: 0 } } } });
    for (const [id, label, massKg, volumeL] of [["coat", p.kit[1], 1, 3], ["tool", p.kit[2], 2, 1]] as const) {
      gear.push({ ...entity(id, label, "item"), physical: { massKg, volumeL, quantity: 1, stackable: false },
        physicalParent: { mode: "inside", parentEntityId: id === "coat" ? povEntityId : "wardrobe",
          slot: id === "coat" ? "worn" : "wardrobe" } });
    }
    add("outfits-edc", "garments", "coat", garment("coat", p.kit[1], povEntityId, "pristine", true));
    for (const [loadoutId, title, item, itemLabel, currentCarryGrams] of [
      ["street", "Street clothes", "coat", p.kit[1], 1000], ["work", "Work kit", "tool", p.kit[2], 2000],
    ] as const) {
      const isActive = loadoutId === "street";
      add("outfits-edc", "edc_loadouts", loadoutId, { loadoutId, title, ownerEntityId: povEntityId, isActive,
        itemEntityIds: [item], itemLabel, selection: isActive ? "Active" : "Saved", currentCarryGrams, maxCarryGrams: 15000 });
    }
  }
  if (p.blueprintIds.includes("sheets"))
    initialRecords.push(...characterSheet(povEntityId, label, originLenses[0].title, {}, {}, p.clock));
  for (const person of people) {
    const { entityId, canonicalName, physicalParent } = person;
    if (physicalParent?.mode !== "at_place" || !physicalParent.pose.posM) throw new Error("Missing starting position");
    const { placeId, posM } = physicalParent.pose;
    const vector = (fn: (n: number) => number) => ({ x: fn(posM.x), y: fn(posM.y), z: fn(posM.z) });
    add("travel-tactics", "tactical_positions", entityId, { actorEntityId: entityId, placeId, label: canonicalName,
      geometryMode: "metric_grid", stance: "standing", gridScaleMeters: p.scale, reachMeters: 1.5,
      reachCells: Math.floor(1.5 / p.scale), lightingLevel: p.closed ? "dim" : "bright", sightlineMeters: p.closed ? 30 : 120,
      snappedPosM: vector(n => Math.round(n / p.scale) * p.scale),
      opportunityBounds: { min: vector(n => n - 1.5), max: vector(n => n + 1.5) } });
    const sheet = { abilities: { might: 12, agility: 14, stamina: 12, reason: 10, intuition: 12, presence: 10 },
      skills: {}, saves: { fortitude: 1, reflex: 2, will: 1 }, modifiers: [], conditions: [], proficiencyBonus: 2 };
    add("d20", "ability_profiles", entityId, abilityProfile(entityId, canonicalName, sheet));
  }
  return {
    starterId: p.starterId, title: p.title, tagline: p.tagline, description: p.description, surfaceVoice: p.surfaceVoice,
    defaultSovereignty: { master: 0.5 }, blueprintIds: p.blueprintIds, originLenses, povEntityId,
    openings: p.scenes.map(([label, proseTemplate], sortOrder) => ({ openingId: "scene-" + (sortOrder + 1),
      label, proseTemplate, modePreset: sortOrder === 0 ? "play" : "showrun", initialPlaceId: first, initialClockMs, sortOrder,
      initialPovEntityIds: sortOrder === 0 ? [povEntityId] : [], initialCastPlacements: people.map(({ entityId, physicalParent }) =>
        ({ entityId, pose: physicalParent?.mode === "at_place" ? physicalParent.pose : undefined })) })),
    initialPlaces: [room(...p.rooms[0], p.scale, 8), room(...p.rooms[1], p.scale, 0)],
    portals: [{ portalId: "passage", fromRealityId: "r1", toRealityId: "r1", fromPlaceId: first, toPlaceId: second,
      bidirectional: true, permeability: { traversal: { state: p.closed ? "closed" : "open", clearanceM: 1.2 },
        visual: { state: p.closed ? "opaque" : "clear", ambientLux: p.closed ? 5 : 200, lineOfSightMaxM: 12 },
        acoustic: { attenuationDb: p.closed ? 30 : 0 } } }],
    initialEntities: [...people, society, ...gear], initialRelations, initialRecords,
    // A combatant has no encounter record until initiative opens.
    initialComponents: p.blueprintIds.includes("combat") ? people.map(({ entityId }) => ({
      blueprintId: "combat", entityId, componentId: "combatantState",
      data: { currentHealth: 12, maxHealth: 12, stress: 0, wounds: [], armorClass: 12,
        stance: "standard", cover: "none", woundLabel: "Unhurt", coverLabel: "No cover" },
    })) : [],
  };
}

const original: StarterWorldManifest[] = [
  preset({
    starterId: "fantasy_town", title: "The Last Sack of Flour", tagline: "The mill wheel has stopped. The bell has started.",
    description: "At the river ford, three households claim the same sack of flour on the eve of the harvest feast.",
    surfaceVoice: "parchment", blueprintIds: ["d20", "combat", "sheets", "travel-tactics", "outfits-edc", ...dailyLife, "economy-core"],
    collective: ["Ford Millers", "guild", "Mill keeper"], routine: "Inspect the millstones",
    sky: { condition: "overcast", temperatureC: 13, windKph: 8 },
    calendar: { kind: "custom", year: 87, month: 1, monthName: "Harvest", season: "Autumn", weekday: "Monday", weekdayIndex: 1 },
    purse: { currency: "silver", minorUnits: 0, balance: 12 },
    rooms: [["mill", "Tide Mill", "Grindstone"], ["store", "Grain store", "Weighing scales"]],
    cast: [["rowan", "Rowan Moss", "Milling", "Rowan learned to dress a stone by touch.", "female"],
      ["bryn", "Bryn Vale", "Ferry work", "Bryn has crossed the ford in every season.", "male"],
      ["nella", "Nella Pike", "Baking", "Nella keeps the ovens hot through the night.", "female"]],
    scenes: [["The first toll", "The mill wheel catches on something under the water. In the sudden quiet the old chapel bell strikes once."],
      ["The short measure", "Bryn lays three flour tokens beside the stone. Each bears the same wax thumbprint."]],
    kit: ["Oak chest", "Felt cloak", "Mill pick"], scale: 1.5, closed: false, clock: "Harvest feast",
  }),
  preset({
    starterId: "modern_slice_of_life", title: "One More Summer", tagline: "A borrowed boat and a long weekend.",
    description: "A lakeside repair shop needs one more paying job before the end of the season. A friend needs a favor.",
    surfaceVoice: "editorial", blueprintIds: ["sheets", "travel-tactics", "outfits-edc", ...dailyLife, "economy-core", "economy-modern-banking", "vehicles"],
    collective: ["Lakeside Repairs", "company", "Shop manager"], routine: "Check the repair queue",
    sky: { condition: "clear", temperatureC: 26, windKph: 4 },
    calendar: { kind: "gregorian", year: 2026, month: 8, monthName: "August", season: "Summer", weekday: "Saturday", weekdayIndex: 6 },
    purse: { currency: "USD", minorUnits: 2, balance: 4275 },
    rooms: [["shop", "Lakeside garage", "Tool bench"], ["office", "Service office", "Counter"]],
    cast: [["kit", "Kit Larch", "Engine repair", "Kit rebuilt the ferry motor last winter.", "male"],
      ["marin", "Marin West", "Sailing", "Marin teaches the morning class at the club.", "female"],
      ["jules", "Jules Birch", "Bookkeeping", "Jules balances the shop accounts every Friday.", "male"]],
    scenes: [["A favor", "Marin puts a jar of lake water on the bench. A rainbow of oil turns slowly on top."],
      ["Closing time", "The last customer has gone. A trailer backs into the open bay with the lights off."]],
    kit: ["Locker", "Rain jacket", "Socket wrench"], scale: 1, closed: false, clock: "Festival repairs",
  }),
  preset({
    starterId: "mystery_manor", title: "The Eighth Place", tagline: "Seven guests. Eight names in the book.",
    description: "Floodwater covers the causeway. The handwriting on the last line of the guest book belongs to the late host.",
    surfaceVoice: "noir", blueprintIds: ["d20", "sheets", "travel-tactics", "outfits-edc", ...dailyLife],
    collective: ["Manor household", "household", "Archivist"], routine: "Check the guest register",
    sky: { condition: "heavy_rain", temperatureC: 9, windKph: 30 },
    calendar: { kind: "gregorian", year: 2026, month: 10, monthName: "October", season: "Autumn", weekday: "Thursday", weekdayIndex: 4 },
    rooms: [["hall", "Entrance hall", "Guest book"], ["study", "The study", "Writing desk"]],
    cast: [["ren", "Ren Shaw", "Document repair", "Ren restores brittle paper in the county archive.", "female"],
      ["ellis", "Ellis Moor", "Housekeeping", "Ellis knows which keys still turn in the old locks.", "male"],
      ["ada", "Ada Grey", "Medicine", "Ada made the last house call before the flood.", "female"]],
    scenes: [["Wet ink", "The front door swells shut. A bead of ink rolls down the last name in the guest book."],
      ["The missing key", "Ellis tips the key ring into a gloved palm. Only a curl of brass hangs from the study tag."]],
    kit: ["Cloakroom cabinet", "Travel coat", "Inspection lamp"], scale: 0.74, closed: true, clock: "Rising water",
  }),
];

// Literal imports let the production bundler include each available pack.
// Missing optional files are tolerated during independent catalog assembly.
function genres() {
  const sources:unknown[]=[];
  function unavailable(e:unknown) {
    if (!(e instanceof Error && ("code" in e && (e.code==="MODULE_NOT_FOUND" || e.code==="ENOENT") ||
      /^Cannot (?:find|require) module /.test(e.message)))) throw e;
  }
  // Keep each literal inside its own guarded load so missing optional files
  // do not prevent bundling, or hide malformed or unreadable presets.
  try { sources.push(require("../../../data-src/presets/contemporary_drama.json")); } catch(e) { unavailable(e); }
  try { sources.push(require("../../../data-src/presets/fantasy_intrigue.json")); } catch(e) { unavailable(e); }
  try { sources.push(require("../../../data-src/presets/scifi_frontier.json")); } catch(e) { unavailable(e); }
  try { sources.push(require("../../../data-src/presets/noir_mystery.json")); } catch(e) { unavailable(e); }
  try { sources.push(require("../../../data-src/presets/pure_literary.json")); } catch(e) { unavailable(e); }
  const valid=compile(genrePreset);
  const known=new Set(original.map(m=>m.starterId));
  return sources.flatMap((value):StarterWorldManifest[]=>{
    if (!valid.check(value)) throw new TypeError("Invalid starter preset");
    const {presetId:starterId,title,description,tagline,surfaceVoice,blueprintIds}=value;
    if (known.has(starterId)) throw new TypeError("Duplicate starter preset");
    known.add(starterId);
    const base=starterId==="contemporary_drama" ? original[1] : starterId==="fantasy_intrigue" ? original[0] :
      starterId==="noir_mystery" ? original[2] : undefined;
    const common={starterId,title,description,tagline,surfaceVoice,blueprintIds,preset:value};
    if (base) return [{...base,...common,initialRecords:base.initialRecords.filter(r=>blueprintIds.includes(r.blueprintId)),
      initialComponents:base.initialComponents.filter(c=>blueprintIds.includes(c.blueprintId))}];
    const povEntityId="viewpoint",place=room("arrival",title,"Threshold",1,8);
    const pose={realityId:"r1",placeId:place.entity.entityId,anchorZone:"Threshold",posM:{x:3,y:1.5,z:0},
      footprintM:{w:0.55,d:0.45},posture:"standing" as const,facingDeg:0};
    // One independent opening. No borrowed factions, accounts or equipment.
    place.floorPlan.anchorZones=place.floorPlan.anchorZones.filter(a=>!a.portalId);
    return [{...common,povEntityId,defaultSovereignty:{master:0.5},initialPlaces:[place],portals:[],
      initialEntities:[{...entity(povEntityId,"Traveler","person","male"),presence:"present",seatIds:["character:"+povEntityId],
        physicalParent:{mode:"at_place",pose}}],initialRelations:[],initialRecords:[],initialComponents:[],
      originLenses:[{entityId:povEntityId,lensId:"arrival",title,background:description}],
      openings:[{openingId:"arrival",label:title,proseTemplate:tagline,modePreset:"play",initialPlaceId:pose.placeId,
        initialPovEntityIds:[povEntityId],initialCastPlacements:[{entityId:povEntityId,pose}],sortOrder:0}]}];
  });
}
export const STARTER_WORLD_MANIFESTS: readonly StarterWorldManifest[]=[...original,...genres()];

export function buildCustomForgeStarter(options: Partial<StarterWorldManifest> & { baseStarterId: string }): StarterWorldManifest {
  const { baseStarterId, ...changes } = options;
  const base = STARTER_WORLD_MANIFESTS.find(m => m.starterId === baseStarterId);
  if (!base) throw new Error("Unknown starter");
  const result = structuredClone({ ...base, starterId: "custom_forge", ...changes });
  if (!changes.initialComponents) result.initialComponents = result.initialComponents.filter(c => result.blueprintIds.includes(c.blueprintId));
  if (!changes.initialRecords) result.initialRecords = result.initialRecords.filter(c => result.blueprintIds.includes(c.blueprintId));
  return result;
}
