// CORE §§3.3, 8.4, 9.2 #12, API ch. 2 and UX §2. Founding data belongs
// to the manifest. Each opening uses the same living cast and geography.
import type { EntityState, createOpening } from "../../kernel/cow";
import type { ParcelMap, Portal } from "../../kernel/spatial";
import type { SovereigntyProfile, WorldSurfaceVoice } from "../../kernel/types";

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
};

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
      label, proseTemplate, modePreset: sortOrder === 0 ? "play" : "showrun", initialPlaceId: first, sortOrder })),
    initialPlaces: [room(...p.rooms[0], p.scale, 8), room(...p.rooms[1], p.scale, 0)],
    portals: [{ portalId: "passage", fromRealityId: "r1", toRealityId: "r1", fromPlaceId: first, toPlaceId: second,
      bidirectional: true, permeability: { traversal: { state: p.closed ? "closed" : "open", clearanceM: 1.2 },
        visual: { state: p.closed ? "opaque" : "clear", ambientLux: p.closed ? 5 : 200, lineOfSightMaxM: 12 },
        acoustic: { attenuationDb: p.closed ? 28 : 0, muffleThresholdDb: 38, inaudibleThresholdDb: 24 } } }],
    initialEntities: [...people, ...gear], initialComponents,
  };
}

export const STARTER_WORLD_MANIFESTS: readonly StarterWorldManifest[] = [
  preset({
    starterId: "fantasy_town", title: "The Last Sack of Flour", tagline: "The mill wheel has stopped. The bell has started.",
    description: "At the river ford, three households claim the same sack of flour on the eve of the harvest feast.",
    surfaceVoice: "parchment", blueprintIds: ["d20", "combat", "sheets", "travel-tactics", "gear-rules"],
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
    surfaceVoice: "editorial", blueprintIds: ["sheets", "travel-tactics", "gear-rules"],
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
    surfaceVoice: "noir", blueprintIds: ["d20", "sheets", "travel-tactics", "gear-rules"],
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
