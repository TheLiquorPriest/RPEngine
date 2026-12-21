// CORE §§3.3, 8.4, 9.2 #12, API ch. 2 and UX §2. Founding data belongs
// to the manifest. Each opening uses the same living cast and geography.
import type { EntityState, createOpening } from "../../kernel/cow";
import type { ParcelMap, Portal } from "../../kernel/spatial";
import type { SovereigntyProfile, WorldSurfaceVoice } from "../../kernel/types";
import { weatherConditions } from "../packs/weather";

type Opening = Omit<Parameters<typeof createOpening>[1], "worldId">;
type Component = { blueprintId: string; entityId: string; componentId: string; data: unknown };
type Place = { entity: EntityState; floorPlan: ParcelMap };
type Origin = { lensId: string; entityId: string; title: string; background: string };

export interface StarterWorldManifest {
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
  initialComponents: Component[];
}

function entity(entityId: string, canonicalName: string, kind: EntityState["kind"]): EntityState {
  return { entityId, canonicalName, kind, standing: "established", aliases: [], aliveOrIntact: true, createdAtTurnSeq: 1,
    pronouns: kind === "person" ? { subj: "they", obj: "them", poss: "their", refl: "themself" }
      : { subj: "it", obj: "it", poss: "its", refl: "itself" } };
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
  cast: [string, string, string, string][];
  scenes: [string, string][];
  kit: [string, string, string];
  scale: 0.74 | 1 | 1.5;
  closed: boolean;
  clock: string;
  organization: [string, "guild" | "company" | "household", string];
  routine: string;
  sky: { condition: keyof typeof weatherConditions; temperatureC: number; windKph: number };
  calendar: { kind: "gregorian" | "custom"; year: number; month: number; monthName: string; season: string;
    weekday: string; weekdayIndex: number };
  purse?: { currency: string; minorUnits: number; balance: number };
};

const dailyLife = ["orgs", "castlife", "weather", "calendar-culture"];

function preset(p: Preset): StarterWorldManifest {
  const [[first, , anchor], [second]] = p.rooms;
  const originLenses = p.cast.map(([entityId, , title, background]) => ({ entityId, lensId: entityId + "-origin", title, background }));
  const people = p.cast.map(([id, name], i): EntityState => ({
    ...entity(id, name, "person"), presence: "present", seatIds: ["character:" + id],
    physicalParent: { mode: "at_place", pose: { realityId: "r1", placeId: i === 2 ? second : first,
      anchorZone: i === 2 ? p.rooms[1][2] : anchor, posM: { x: 2.125 + i * 1.25, y: 1.6, z: 0 },
      footprintM: { w: 0.55, d: 0.45 }, posture: "standing", facingDeg: i === 0 ? 0 : 180 } },
  }));
  const povEntityId = people[0].entityId;
  const initialComponents: Component[] = [];
  function add(blueprintId: string, componentId: string, data: unknown, entityId = povEntityId) {
    if (p.blueprintIds.includes(blueprintId)) initialComponents.push({ blueprintId, entityId, componentId, data });
  }
  const gear: EntityState[] = [];
  const [organization, orgType, title] = p.organization;
  const orgId = "society", seatId = "steward", rank = 1;
  const authorities = ["org:" + orgId + ":signatory"];
  const society = { ...entity(orgId, organization, "collective"), collectiveMeta: { collectiveKind: orgType } };
  add("orgs", "orgCharter", {
    orgType, status: "active", statusDisplay: "Active", quorumPercent: 50, signatoryThreshold: 1, agendas: [], motions: [],
    memberships: [{ entityId: povEntityId, role: title, standing: "active" }], memberCount: 1,
    seats: [{ seatId, title, rank, holderEntityId: povEntityId, authorities: ["signatory"] }], seatCount: 1,
    rosterDisplay: title + " — " + people[0].canonicalName,
  }, orgId);
  add("orgs", "memberStanding", {
    seats: [{ orgId, organization, seatId, title, rank, delegated: false, authorities }], authorities,
    seatsDisplay: organization + " — " + title + " (rank 1)", powersDisplay: organization + " — signatory",
  });

  // These are opening projections. Subsequent days belong to the mounted
  // calendar, with the same local date visible in the Atlas and POV folio.
  const { kind, ...date } = p.calendar;
  const { year, month, monthName, season, weekday, weekdayIndex } = date;
  const custom = kind === "custom";
  const initialClockMs = custom ? 0 : Date.UTC(year, month - 1, 1, 9);
  const era = custom ? "Local era" : "CE";
  const prefix = String(year).padStart(4, "0") + "-" + String(month).padStart(2, "0") + "-";
  const projection = { ...date, clockMs: initialClockMs, era, eraYear: year, day: 1,
    localDate: weekday + ", 1 " + monthName + " " + year + " " + era, dateKey: prefix + "01",
    workingDay: custom || weekdayIndex > 0 && weekdayIndex < 6, lunarPhaseIndex: 0, lunarPhaseLabel: "New moon",
    lunarMarks: 1, cycles: [], activeFestivals: [], festivalDisplay: "None",
    payPeriodKey: prefix + "01", nextPayday: prefix + "15", nextPeriodKey: prefix + "15" };
  add("calendar-culture", "calendarSystem", {
    ...custom ? { kind: "custom", epochYear: year, epochWeekday: weekdayIndex,
      months: [{ name: monthName, days: 30, season }, { name: "Frost", days: 30, season: "Winter" },
        { name: "Thaw", days: 30, season: "Spring" }, { name: "Sun", days: 30, season: "Summer" }],
      festivals: [{ name: p.clock, month, day: 2 }] } : { kind: "gregorian" },
    lunarAnchorClockMs: initialClockMs, observerEntityIds: [povEntityId], paydayEntityIds: p.purse ? [povEntityId] : [],
  }, first);
  for (const id of [first, povEntityId]) add("calendar-culture", "clockProjection", projection, id);

  add("castlife", "routineAgenda", {
    routines: [{ routineId: "morning", label: p.routine, targetPlaceId: first, anchorZone: anchor,
      startHour: 8, endHour: 12, priority: 1 }],
    commitments: [{ commitmentId: "shift", label: p.routine, targetPlaceId: first, anchorZone: anchor,
      dueClockMs: initialClockMs + 3600000, status: "scheduled" }],
    occasions: [], usualHaunts: [p.rooms[0][1]], routineSummary: p.routine, hauntSummary: p.rooms[0][1],
    nextCommitment: p.routine, settled: true, lastSettledClockMs: initialClockMs,
  });
  add("castlife", "physicalNeeds", { hunger: 20, fatigue: 20, stress: 0, statusSummary: "Rested", lastUpdatedClockMs: initialClockMs });
  const [ambientNoiseDb, visualModifier, visibilityMeters, sensorySummary] = weatherConditions[p.sky.condition];
  const sky = { ...p.sky, ambientNoiseDb, visualModifier, visibilityMeters, sensorySummary };
  add("weather", "weatherState", { ...sky, seasonalBaseline: p.sky, stagedCourse: [], outdoorPortals: [],
    overrideSummary: "None", acousticSummary: ambientNoiseDb ? ambientNoiseDb + " dB of masking" : "No added noise" }, first);
  for (const id of [first, povEntityId]) add("weather", "localSky", sky, id);
  if (p.purse) {
    const { currency, minorUnits, balance } = p.purse;
    const display = (balance / 10 ** minorUnits).toFixed(minorUnits) + " " + currency;
    add("economy", "financialBook", { currency, minorUnits, accounts: [{ accountId: "purse", kind: "cash_wallet",
      ownerEntityId: povEntityId, currency, minorUnits, balanceMinorUnits: balance }],
      cards: [], flows: [], employment: "employed", openingEquityOffsetMinorUnits: balance, netWorthMinorUnits: balance,
      totals: { assetsMinorUnits: balance, liabilitiesMinorUnits: 0, equityMinorUnits: balance,
        openingEquityOffsetMinorUnits: balance, netWorthMinorUnits: balance, liquidMinorUnits: balance },
      ledger: [], amendments: [], postedPeriods: [], arrears: [], vagueSpends: [], fiscalYears: [],
      annualTotals: [{ year, revenueMinorUnits: 0, expenseMinorUnits: 0 }] });
    add("economy", "holdingStructure", { holdings: [], leases: [], properties: [], whoseOf: { legalEntityId: povEntityId },
      holdingsDisplay: "No holdings", ownershipDisplay: "Legal owner — " + people[0].canonicalName });
    add("economy", "walletSummary", { liquidDisplay: display, netWorthDisplay: display, acutePressure: "None",
      recentSpend: "No recent spending", cardStatus: "No cards", employmentDisplay: "Employed", receipt: "Opening net worth · " + display });
  }
  if (p.blueprintIds.includes("vehicles")) {
    const boat = "skiff", cabin = "deck";
    gear.push({ ...entity(boat, "Borrowed skiff", "vehicle"), physicalParent: { mode: "at_place",
      pose: { realityId: "r1", placeId: first, anchorZone: "Entrance", posM: { x: 6, y: 3, z: 0 } } } },
      { ...entity(cabin, "Skiff deck", "place"), place: { level: "room", parentPlaceIds: [], mobileFrameEntityId: boat } });
    add("vehicles", "vehicleSpec", { vehicleKind: "boat", interiorPlaceId: cabin, currentExteriorPlaceId: first,
      seats: [{ seatId: "helm", role: "driver" }, { seatId: "bow", role: "passenger" }], keyHolderEntityIds: [povEntityId],
      accessPolicy: "key_required", fuelType: "gasoline", fuelCurrent: 12, fuelCapacity: 24, maintenanceIntegrity: 65,
      status: "parked", cruiseSpeedKph: 18, cargoManifestIds: [] }, boat);
  }
  if (p.blueprintIds.includes("gear-rules")) {
    gear.push({ ...entity("wardrobe", p.kit[0], "container"), physicalParent: { mode: "at_place",
      pose: { realityId: "r1", placeId: first, posM: { x: 1, y: 5, z: 0 } } } });
    for (const [id, label, massKg, volumeL] of [["coat", p.kit[1], 1, 3], ["tool", p.kit[2], 2, 1]] as const) {
      gear.push({ ...entity(id, label, "item"), physical: { massKg, volumeL, quantity: 1, stackable: false },
        physicalParent: { mode: "inside", parentEntityId: id === "coat" ? povEntityId : "wardrobe",
          slot: id === "coat" ? "worn" : "wardrobe" } });
      add("gear-rules", "itemCondition", { durabilityCurrent: 10, durabilityMax: 10, wearState: "pristine" }, id);
    }
    add("gear-rules", "loadoutState", { maxCarryKg: 15, maxVolumeL: 25, currentMassKg: 1, currentVolumeL: 3,
      encumbranceTier: "unencumbered", loadSpeedMultiplier: 1, activeOutfitId: "street", outfits: [
        { outfitId: "street", label: "Street clothes", itemEntityIds: ["coat"], readySlotItemIds: [] },
        { outfitId: "work", label: "Work kit", itemEntityIds: ["tool"], readySlotItemIds: ["tool"] },
      ], carriedItemIds: ["coat"], readyItemIds: [], readinessLabel: "Nothing ready",
      activeOutfitLabel: "Street clothes", outfitChoices: "Street clothes · Work kit" });
  }
  add("travel-tactics", "tacticalGrid", { gridScaleMeters: p.scale, terrainKind: "interior",
    lightingLevel: p.closed ? "dim" : "bright", baseSpeedKph: 5, reachMeters: 1.5 });
  add("sheets", "customSheet", { templateTitle: originLenses[0].title, numericFields: {}, textFields: {}, tags: [],
    clocks: [{ id: "progress", label: p.clock, filled: 1, segments: 6 }], traitBlocks: [], conditions: [], derived: {},
    formulas: [], fieldSummary: p.clock + " 1/6", traitSummary: "No traits", badgeLabel: "No tags or conditions" });
  for (const { entityId } of people) {
    add("d20", "d20Sheet", { abilities: { might: 12, agility: 14, stamina: 12, reason: 10, intuition: 12, presence: 10 },
      skills: {}, saves: { fortitude: 1, reflex: 2, will: 1 }, modifiers: [], conditions: [], proficiencyBonus: 2,
      conditionLabel: "No conditions", skillSummary: "None" }, entityId);
    add("combat", "combatantState", { currentHealth: 12, maxHealth: 12, stress: 0, wounds: [], armorClass: 12,
      stance: "standard", cover: "none", woundLabel: "Unhurt", coverLabel: "No cover" }, entityId);
  }
  return {
    starterId: p.starterId, title: p.title, tagline: p.tagline, description: p.description, surfaceVoice: p.surfaceVoice,
    defaultSovereignty: { master: 0.5 }, blueprintIds: p.blueprintIds, originLenses, povEntityId,
    openings: p.scenes.map(([label, proseTemplate], sortOrder) => ({ openingId: "scene-" + (sortOrder + 1),
      label, proseTemplate, modePreset: sortOrder === 0 ? "play" : "showrun", initialPlaceId: first, initialClockMs, sortOrder })),
    initialPlaces: [room(...p.rooms[0], p.scale, 8), room(...p.rooms[1], p.scale, 0)],
    portals: [{ portalId: "passage", fromRealityId: "r1", toRealityId: "r1", fromPlaceId: first, toPlaceId: second,
      bidirectional: true, permeability: { traversal: { state: p.closed ? "closed" : "open", clearanceM: 1.2 },
        visual: { state: p.closed ? "opaque" : "clear", ambientLux: p.closed ? 5 : 200, lineOfSightMaxM: 12 },
        acoustic: { attenuationDb: p.closed ? 30 : 0 } } }],
    initialEntities: [...people, society, ...gear], initialComponents,
  };
}

export const STARTER_WORLD_MANIFESTS: readonly StarterWorldManifest[] = [
  preset({
    starterId: "fantasy_town", title: "The Last Sack of Flour", tagline: "The mill wheel has stopped. The bell has started.",
    description: "At the river ford, three households claim the same sack of flour on the eve of the harvest feast.",
    surfaceVoice: "parchment", blueprintIds: ["d20", "combat", "sheets", "travel-tactics", "gear-rules", ...dailyLife, "economy"],
    organization: ["Ford Millers", "guild", "Mill keeper"], routine: "Inspect the millstones",
    sky: { condition: "overcast", temperatureC: 13, windKph: 8 },
    calendar: { kind: "custom", year: 87, month: 1, monthName: "Harvest", season: "Autumn", weekday: "Monday", weekdayIndex: 1 },
    purse: { currency: "silver", minorUnits: 0, balance: 12 },
    rooms: [["mill", "Tide Mill", "Grindstone"], ["store", "Grain store", "Weighing scales"]],
    cast: [["rowan", "Rowan Moss", "Milling", "Rowan learned to dress a stone by touch."],
      ["bryn", "Bryn Vale", "Ferry work", "Bryn has crossed the ford in every season."],
      ["nella", "Nella Pike", "Baking", "Nella keeps the ovens hot through the night."]],
    scenes: [["The first toll", "The mill wheel catches on something under the water. In the sudden quiet the old chapel bell strikes once."],
      ["The short measure", "Bryn lays three flour tokens beside the stone. Each bears the same wax thumbprint."]],
    kit: ["Oak chest", "Felt cloak", "Mill pick"], scale: 1.5, closed: false, clock: "Harvest feast",
  }),
  preset({
    starterId: "modern_slice_of_life", title: "One More Summer", tagline: "A borrowed boat and a long weekend.",
    description: "A lakeside repair shop needs one more paying job before the end of the season. A friend needs a favor.",
    surfaceVoice: "editorial", blueprintIds: ["sheets", "travel-tactics", "gear-rules", ...dailyLife, "economy", "vehicles"],
    organization: ["Lakeside Repairs", "company", "Shop manager"], routine: "Check the repair queue",
    sky: { condition: "clear", temperatureC: 26, windKph: 4 },
    calendar: { kind: "gregorian", year: 2026, month: 8, monthName: "August", season: "Summer", weekday: "Saturday", weekdayIndex: 6 },
    purse: { currency: "USD", minorUnits: 2, balance: 4275 },
    rooms: [["shop", "Lakeside garage", "Tool bench"], ["office", "Service office", "Counter"]],
    cast: [["kit", "Kit Larch", "Engine repair", "Kit rebuilt the ferry motor last winter."],
      ["marin", "Marin West", "Sailing", "Marin teaches the morning class at the club."],
      ["jules", "Jules Birch", "Bookkeeping", "Jules balances the shop accounts every Friday."]],
    scenes: [["A favor", "Marin puts a jar of lake water on the bench. A rainbow of oil turns slowly on top."],
      ["Closing time", "The last customer has gone. A trailer backs into the open bay with the lights off."]],
    kit: ["Locker", "Rain jacket", "Socket wrench"], scale: 1, closed: false, clock: "Festival repairs",
  }),
  preset({
    starterId: "mystery_manor", title: "The Eighth Place", tagline: "Seven guests. Eight names in the book.",
    description: "Floodwater covers the causeway. The handwriting on the last line of the guest book belongs to the late host.",
    surfaceVoice: "noir", blueprintIds: ["d20", "sheets", "travel-tactics", "gear-rules", ...dailyLife],
    organization: ["Manor household", "household", "Archivist"], routine: "Check the guest register",
    sky: { condition: "heavy_rain", temperatureC: 9, windKph: 30 },
    calendar: { kind: "gregorian", year: 2026, month: 10, monthName: "October", season: "Autumn", weekday: "Thursday", weekdayIndex: 4 },
    rooms: [["hall", "Entrance hall", "Guest book"], ["study", "The study", "Writing desk"]],
    cast: [["ren", "Ren Shaw", "Document repair", "Ren restores brittle paper in the county archive."],
      ["ellis", "Ellis Moor", "Housekeeping", "Ellis knows which keys still turn in the old locks."],
      ["ada", "Ada Grey", "Medicine", "Ada made the last house call before the flood."]],
    scenes: [["Wet ink", "The front door swells shut. A bead of ink rolls down the last name in the guest book."],
      ["The missing key", "Ellis tips the key ring into a gloved palm. Only a curl of brass hangs from the study tag."]],
    kit: ["Cloakroom cabinet", "Travel coat", "Inspection lamp"], scale: 0.74, closed: true, clock: "Rising water",
  }),
];

export function buildCustomForgeStarter(options: Partial<StarterWorldManifest> & { baseStarterId: string }): StarterWorldManifest {
  const { baseStarterId, ...changes } = options;
  const base = STARTER_WORLD_MANIFESTS.find(m => m.starterId === baseStarterId);
  if (!base) throw new Error("Unknown starter");
  const result = structuredClone({ ...base, starterId: "custom_forge", ...changes });
  if (!changes.initialComponents) result.initialComponents = result.initialComponents.filter(c => result.blueprintIds.includes(c.blueprintId));
  return result;
}
