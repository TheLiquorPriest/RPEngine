// Space & travel pack (DESIGN §9.3): places, routes with travel modes (walk, road, off-road, water, air),
// distances, terrain, grids, positions and tracking. It also owns the base kinds every other pack
// builds on: `thing` (anything with a place and an owner) and `person`, whose fields carry each
// domain's level contract.
//
// Level contract (domain `space`):
//   0  off: no movement rules (moves are free and instant)
//   1  named places: moves need no route and take a nominal 15 minutes
//   2  places plus routes and travel times: walking needs a route (or shared parent)
//   3  grids and positions (`x`, `y` on the grid the place stands on; A* with caps)
//   4  terrain multipliers and weather effects on travel; mode-specific routes
//
// The grid system (`mapSettings.grid.movement`, DESIGN §12) plays Space at 3 at least: walls and
// doors steer the POV across grids, things lie in cells, and cells and zones trigger rules
// (`positions.ts`).

import { FILING_STATUSES } from "../../../shared/finance";
import type { JsonObject, JsonValue } from "../../../shared/json";
import { hasOwn, isRecord } from "../../../shared/json";
import { cellIndex, costMinutes, gridOf, SIGHT_MAX, standingGrid, type Cell } from "../../../shared/grid";
import { mapLint, mapSettingsOf, TRAVEL_MODES } from "../../../shared/maps";
import type { EntityId, PlaceId, TravelMode } from "../../../shared/ids";
import type { LedgerEvent } from "../../../shared/ledger";
import type { LintIssue } from "../../../shared/lint";
import type { GridTrigger, KindDef, WorldDoc } from "../../../shared/world";
import { placeOp, type PlaceOpOutcome } from "../../../engine/places-in-play";
import type { PlaceOp } from "../../../shared/things";
import type { PackDef, ReadContext, Rejection } from "../../../engine/registry";
import type { WorldState } from "../../../engine/state";
import { GRID_SPACE_FLOOR } from "../../../engine/registry-impl";
import { kindIs, placeOfEntity, placeWithin } from "../../../engine/scope";
import { relocate } from "../../../engine/relocate";
import { placeSaid } from "../../../engine/place-names";
import { PARTY_KIND, PARTY_RELATION, PARTY_TIERS } from "../../../shared/party";
import { ORG_FIELDS } from "../../../shared/org";
import { GROUP_KIND } from "../../../engine/selector";
import { partyLeader, partyRoster } from "../../../engine/org";
import { observeCells } from "../../../engine/seen";
import { canSeePlace, knownBySelector } from "../../../engine/visibility";
import type { PackEvent } from "../../../shared/ledger";
import { labelOf, optionalService, sliceRecord, strOf, own } from "../../../engine/pack-kit";
import { entersFrom, entryClosed, entryFor, entryRefusal, withoutLeave } from "../../../engine/entry";
import { arrivalEvents, entered, layEvents, POS_EVENT, reach, sightFor, stepEvents, walkOn } from "./positions";
import { groundAt, spotData, spotOf, type GroundSource } from "./grid-model";
import { between } from "./grid-measure";
import type { Walk } from "./grid-path";
import { closedRoutes, goMinutes, nominalRoute, routeAt, vehicleTrips } from "./travel";
import type { TravelPlan, VehicleTrip, VehicleTripAsk } from "../../../shared/travel";
import { buildMapView } from "./view";
import { placeLines, sceneLines, trespassLines } from "./feed";
import { placeLoreLines } from "../../../engine/place-lore";
import { makePlaceEffect, placeEventDef, placeMakeChannel } from "./places";
import { carrySpace, doorEventDef, shapeEventDef, squaresEventDef, whereEventDef } from "./grid-play";

export type TravelService = (ctx: ReadContext, entity: EntityId, to: PlaceId, mode: TravelMode) => { plan: TravelPlan; events: LedgerEvent[] } | Rejection;
export type RouteQuery = (ctx: ReadContext, from: PlaceId, to: PlaceId, mode: TravelMode) => TravelPlan | null;

declare module "../../../engine/registry" {
  interface ServiceMap {
    /** Moves an entity to a place by a mode: the plan (minutes, distance, legs) and the move events. */
    "space.travel": TravelService;
    /** Where someone arriving at a place stands there (`move` effects end with these events). */
    "space.arrival": (ctx: ReadContext, entity: EntityId, to: PlaceId) => LedgerEvent[];
    /** Where a thing lies once it leaves someone's hands: put down at `place` by `by`, or (null) picked up. */
    "space.lay": (ctx: ReadContext, thing: EntityId, place: PlaceId | null, by: EntityId | null) => LedgerEvent[];
    /**
     * One change to a place made in play (ITEMS-SPEC §6.2, a `place` GM edit, the Curator's place
     * tools): its events, the place it made, or why not; a make that finds the place names it
     * (`exists`). `by` is the writer making it and `salt` draws a made place's id.
     */
    "space.place_op": (ctx: ReadContext, op: PlaceOp, opts: { by: string; salt: string }) => PlaceOpOutcome;
    /**
     * What an entry the story tells (a reply's move) records when it is without leave (ORG-SPEC
     * §3.9): no basis of the mover's own, and nobody there who may enter. The orgs pack's
     * `orgs.trespass`; none without it.
     */
    "space.trespass": (ctx: ReadContext, who: EntityId, place: PlaceId) => LedgerEvent[];
    /** The squares of the grid of `scope` seen from a cell within a radius, as play stands (the grid system's sight, DESIGN §7): doors not open and footprints that block the view count, whoever looks never does. */
    "space.sight": (ctx: GroundSource, scope: PlaceId, from: Cell, radius: number) => number[];
    /** Carries a chat's grid-play records (squares, doors, footprints, where) across a revision upgrade (`carrySpace`). */
    "space.carry": (state: WorldState, to: WorldDoc) => string[];
  }
  interface QueryMap {
    /** The fastest route for a mode at the current Space level (terrain and weather from level 4). */
    "space.route": RouteQuery;
    /** Whether `to` can be reached from `from` by any one travel mode (always below Space 2). */
    "space.reachable": (ctx: ReadContext, from: PlaceId, to: PlaceId) => boolean;
    /** Vehicle trips from a driver and a vehicle to each of some places: fetching it, the drive, parking and the walk from it (DESIGN §9.1). */
    "space.vehicle_trips": (ctx: ReadContext, ask: VehicleTripAsk, targets: readonly PlaceId[]) => Map<PlaceId, VehicleTrip>;
    /** Whether an event steps someone into a grid trigger's zone or onto its cell (rules, DESIGN §10). */
    "space.entered": (ctx: ReadContext, trigger: GridTrigger, e: LedgerEvent) => boolean;
  }
}

/** Whether `to` can be reached from `from` by any one travel mode; below Space 2 movement is nominal, so always. */
export function reachable(ctx: ReadContext, from: PlaceId, to: PlaceId): boolean {
  if (from === to || ctx.levelOf(ctx.world.pov, "space") < 2) return true;
  return TRAVEL_MODES.some((m) => routeAt(ctx, from, to, m) !== null);
}

/** A walk on the grid the POV stands on at `place`, from its cell to (x, y), never through a place it can't see, as play stands; null when it has no cell there or nothing joins the two. */
function gridWalk(ctx: ReadContext, place: PlaceId, x: number, y: number): { way: Walk; metres: number } | null {
  const ground = groundAt(ctx, place);
  const fields = own(ctx.state.entities, ctx.world.pov)?.fields;
  if (!ground || typeof fields?.x !== "number" || typeof fields.y !== "number") return null;
  const way = walkOn(ctx, ground, ctx.world.pov, { x: fields.x, y: fields.y }, { x, y });
  return way ? { way, metres: ground.drawn.scale.metres } : null;
}

/** The map settings as the engine reads them (DESIGN §12), and the grid system's rule triggers (§10). */
function gridLint(world: WorldDoc): LintIssue[] {
  const issues: LintIssue[] = [];
  const err = (path: string, message: string): void => void issues.push({ severity: "error", path, code: "space.grid", message });
  const raw: unknown = world.mapSettings;
  const grid = isRecord(raw) ? raw.grid : undefined;
  if (raw !== undefined && !isRecord(raw)) err("mapSettings", "Map settings are an object: display, the grid system's movement and sightRadius, and travelSimulation.");
  else if (isRecord(raw)) {
    if (raw.display !== undefined && raw.display !== "knowledge" && raw.display !== "fog") err("mapSettings.display", 'The map shows "knowledge" (what the POV knows) or "fog".');
    if (grid !== undefined && !isRecord(grid)) err("mapSettings.grid", "The grid system's settings are an object: movement and sightRadius.");
    if (isRecord(grid) && grid.movement !== undefined && typeof grid.movement !== "boolean") err("mapSettings.grid.movement", "Grid movement is on (true) or off (false).");
    const radius = isRecord(grid) ? grid.sightRadius : undefined;
    if (radius !== undefined && (typeof radius !== "number" || !Number.isInteger(radius) || radius < 0 || radius > SIGHT_MAX)) err("mapSettings.grid.sightRadius", `The sight radius is a whole number of cells from 0 to ${SIGHT_MAX}.`);
    if (raw.travelSimulation !== undefined && typeof raw.travelSimulation !== "boolean") err("mapSettings.travelSimulation", "The travel simulation is on (true) or off (false).");
    const travel = raw.travel;
    if (travel !== undefined && !isRecord(travel)) err("mapSettings.travel", "Travel times are an object: speeds, vehicleSpeeds, startMinutes, parkMinutes and fetchMinutes.");
    else if (isRecord(travel)) {
      const speed = (path: string, v: unknown): void => {
        if (v !== undefined && (typeof v !== "number" || !Number.isFinite(v) || v <= 0)) err(path, "A speed is km/h, above 0.");
      };
      for (const [key, v] of Object.entries(isRecord(travel.speeds) ? travel.speeds : {})) {
        if (!(TRAVEL_MODES as readonly string[]).includes(key)) err(`mapSettings.travel.speeds.${key}`, `"${key}" isn't a way of travel: walk, road, offroad, water or air.`);
        else speed(`mapSettings.travel.speeds.${key}`, v);
      }
      if (travel.speeds !== undefined && !isRecord(travel.speeds)) err("mapSettings.travel.speeds", "Speeds are km/h by way of travel: walk, road, offroad, water, air.");
      if (travel.vehicleSpeeds !== undefined && !isRecord(travel.vehicleSpeeds)) err("mapSettings.travel.vehicleSpeeds", "Vehicle speeds are km/h by vehicle class.");
      for (const [cls, v] of Object.entries(isRecord(travel.vehicleSpeeds) ? travel.vehicleSpeeds : {})) speed(`mapSettings.travel.vehicleSpeeds.${cls}`, v);
      for (const key of ["startMinutes", "parkMinutes", "fetchMinutes"] as const) {
        const v = travel[key];
        if (v !== undefined && (typeof v !== "number" || !Number.isFinite(v) || v < 0)) err(`mapSettings.travel.${key}`, "Minutes are a number, 0 or more.");
      }
    }
  }
  const movement = mapSettingsOf(world).grid.movement;
  if (movement && world.realism.levels.space < GRID_SPACE_FLOOR) issues.push({ severity: "info", path: "mapSettings.grid.movement", code: "level_floor", message: `The realism defaults put space at ${world.realism.levels.space}; the grid system plays it at ${GRID_SPACE_FLOOR}, for positions.` });
  for (const [id, rule] of Object.entries(world.rules)) {
    const on: unknown = rule.on;
    if (!isRecord(on) || !("zone" in on || "cell" in on)) continue;
    const path = `rules.${id}.on`;
    const scope = on.in;
    const onGrid = typeof scope === "string" ? gridOf(world, scope) : undefined;
    if (scope !== undefined && !onGrid) err(path, `"${String(scope)}" isn't a place with a grid.`);
    if ("cell" in on) {
      const cell = on.cell;
      if (scope === undefined) err(path, "A cell trigger names the place whose grid the cell is on, as `in`.");
      if (!Array.isArray(cell) || cell.length !== 2 || !cell.every((n) => Number.isInteger(n))) err(path, "A cell is [x, y], two whole numbers.");
      else if (onGrid && cellIndex(onGrid, { x: Number(cell[0]), y: Number(cell[1]) }) === null) err(path, `[${cell.join(", ")}] isn't on ${String(scope)}'s grid.`);
    } else if (typeof on.zone !== "string" || !(onGrid ? [onGrid] : Object.values(world.grids)).some((g) => hasOwn(g.zones, String(on.zone)))) {
      err(path, `No grid${onGrid ? ` of ${String(scope)}` : ""} has a zone "${String(on.zone)}".`);
    }
    if (on.who !== undefined && knownBySelector(on.who) === null) err(`${path}.who`, "`who` is a selector the engine can read whole, with at least one constraint (kind, tier, class, memberOf, tag or ids).");
    if (!movement) issues.push({ severity: "warning", path, code: "space.grid", message: "With the grid system off nobody steps across a grid, so this rule never fires." });
  }
  return issues;
}

export const THING: KindDef = {
  id: "thing",
  label: "Thing",
  pack: "space",
  fields: {
    place: { type: "ref", label: "Place", domain: "space", level: 1 },
    x: { type: "number", label: "Grid x", domain: "space", level: 3 },
    y: { type: "number", label: "Grid y", domain: "space", level: 3 },
    owner: { type: "ref", label: "Owner" },
  },
};

export const PERSON: KindDef = {
  id: "person",
  label: "Person",
  extends: "thing",
  pack: "space",
  fields: {
    home: { type: "ref", label: "Home", domain: "space", level: 1 },
    activity: { type: "text", label: "Activity", default: "idle", domain: "castlife", level: 1 },
    activity_until: { type: "number", label: "Activity ends", domain: "castlife", level: 1, locked: true },
    scene: { type: "text", label: "Scene type" },
    wealth: { type: "text", label: "Wealth", domain: "money", level: 1 },
    occupation: { type: "text", label: "Occupation", domain: "money", level: 3, table: "economy.occupations" },
    region: { type: "text", label: "Region", domain: "money", level: 3, table: "economy.regions" },
    employer: { type: "ref", label: "Employer", domain: "money", level: 3 },
    pay_prefs: { type: "list", label: "Pays with, in order ({use, min?, max?, categories?, except?})", domain: "money", level: 3 },
    filing_status: { type: "enum", label: "Tax filing status", values: [...FILING_STATUSES], domain: "money", level: 4 },
    local_tax: { type: "bool", label: "Pays local income tax", domain: "money", level: 4 },
    might: { type: "number", label: "Might", min: 3, max: 18, domain: "sheets", level: 1 },
    agility: { type: "number", label: "Agility", min: 3, max: 18, domain: "sheets", level: 1 },
    wits: { type: "number", label: "Wits", min: 3, max: 18, domain: "sheets", level: 1 },
    charm: { type: "number", label: "Charm", min: 3, max: 18, domain: "sheets", level: 1 },
    grit: { type: "number", label: "Grit", min: 3, max: 18, domain: "sheets", level: 1 },
    conditions: { type: "list", label: "Conditions", domain: "sheets", level: 4 },
    needs: { type: "list", label: "Needs", domain: "castlife", level: 4, locked: true },
    appointments: { type: "list", label: "Appointments", domain: "castlife", level: 2 },
    trips: { type: "list", label: "Trips", domain: "castlife", level: 1 },
    chores: { type: "list", label: "Chores", domain: "castlife", level: 3 },
    birthday: { type: "date", label: "Birthday (MM-DD or YYYY-MM-DD)", domain: "castlife", level: 3 },
    // Where they sleep (Cast life, DESIGN §8): a place, or an item such as a bed, wherever it stands.
    bed: { type: "ref", label: "Bed (a place or an item)", domain: "castlife", level: 1 },
  },
};

/**
 * The kind every organization's group extends (ORG-SPEC §3.1): factions, families, households,
 * companies, businesses, the party and an author's own (`extends: "group"`). It registers here,
 * beside `thing`, before any pack's kind that extends it; its fields are every organization's.
 */
export const GROUP: KindDef = { id: GROUP_KIND, label: "Group", extends: "thing", pack: "space", fields: { ...ORG_FIELDS } };

/** The party's own entity (`party_<leader>`, ORG-SPEC §3.12), made only when the party needs a name, a purse or a thing of its own. */
export const PARTY: KindDef = { id: PARTY_KIND, label: "Party", extends: GROUP_KIND, pack: "space", fields: { leader: { type: "ref", label: "Leader", ref: "person" } } };

function asMode(v: unknown): TravelMode {
  return typeof v === "string" && (TRAVEL_MODES as readonly string[]).includes(v) ? (v as TravelMode) : "walk";
}


const travel: TravelService = (ctx, entity, to, mode) => {
  const e = own(ctx.state.entities, entity);
  if (!e) return { code: "missing_entity", reason: `no entity ${labelOf(ctx, entity)}` };
  if (!own(ctx.world.places, to)) return { code: "missing_place", reason: `no place ${labelOf(ctx, to)}` };
  const from = placeOfEntity(ctx.state, entity);
  const plan = from ? routeAt(ctx, from, to, mode) : nominalRoute(ctx, to, to, mode);
  if (!plan) return { code: "no_route", reason: `no ${mode} route to ${labelOf(ctx, to)}` };
  const events: LedgerEvent[] = [];
  for (const r of e.relations) if (r.type === "in") events.push({ type: "unlink", rel: "in", from: entity, to: r.to });
  events.push({ type: "set", entity, field: "place", value: to });
  return { plan, events };
};

export const spacePack: PackDef = {
  id: "space",
  label: "Space & travel",
  version: 1,
  domain: "space",
  requires: ["calendar"],
  register(r) {
    r.kind(THING);
    r.kind(PERSON);
    r.kind(GROUP);
    r.kind(PARTY);
    r.relation({ id: "in", label: "In", from: "*", to: "*", cardinality: "many_one", symmetric: false, fields: {}, pack: "space" });
    // What something is on (the lantern on the table, someone on the cart): it shares that one's place and square and goes where it goes; never a holder's rules (`engine/things`: `supportOf`).
    r.relation({ id: "on", label: "On", from: "*", to: "*", cardinality: "many_one", symmetric: false, fields: {}, pack: "space" });
    // The player character's party (DESIGN §9.3; ORG-SPEC §3.12): a person who travels with it comes along on every move it makes; a link without a tier is core.
    r.relation({ id: PARTY_RELATION, label: "Travels with", from: "person", to: "person", cardinality: "many_one", symmetric: false, fields: { tier: { type: "enum", label: "Tier", values: [...PARTY_TIERS] }, since: { type: "date", label: "Since" } }, pack: "space" });
    // The party's members: its leader and whoever travels with the leader (ORG-SPEC §3.2).
    r.membership(PARTY_KIND, (ctx, party) => partyRoster(ctx, partyLeader(ctx, party)));

    r.service("space.travel", travel);
    r.service("space.arrival", arrivalEvents);
    r.service("space.lay", layEvents);
    r.service("space.sight", sightFor);
    r.service("space.carry", carrySpace);
    r.query("space.route", routeAt);
    r.query("space.vehicle_trips", vehicleTrips);
    r.query("space.reachable", reachable);
    r.query("space.entered", entered);
    r.service("space.place_op", placeOp);

    // A position on a grid while the grid system is on (`positions.ts`): the cell (null: off any
    // grid) and the one before, written whole, so the POV's sight and zone triggers read whole moves.
    r.event<PackEvent>({
      type: POS_EVENT,
      validate: (e, ctx) => {
        const entity = strOf(e.data.entity);
        if (!own(ctx.state.entities, entity)) return { code: "missing_entity", reason: `no entity ${labelOf(ctx, entity)}` };
        if (e.data.at === null) return null;
        const at = spotData(e.data.at);
        const directIn = own(ctx.state.entities, entity)?.relations.find((r) => r.type === "in")?.to;
        const innerGrid = directIn !== undefined ? gridOf(ctx.world, directIn) : undefined;
        const stand = (directIn !== undefined && innerGrid !== undefined ? { scope: directIn, grid: innerGrid } : null) ?? standingGrid(ctx.world, placeOfEntity(ctx.state, entity));
        return at && stand && stand.scope === at.scope && cellIndex(stand.grid, at) !== null ? null : { code: "off_grid", reason: `${labelOf(ctx, entity)} isn't on that map` };
      },
      apply: (e, state, ctx) => {
        const entity = strOf(e.data.entity);
        const thing = own(state.entities, entity);
        if (!thing) return;
        const at = spotData(e.data.at);
        if (at) Object.assign(thing.fields, { x: at.x, y: at.y });
        else {
          delete thing.fields.x;
          delete thing.fields.y;
        }
        if (entity === ctx.world.pov) observeCells(state, ctx.world, (scope, from, radius) => sightFor({ registry: ctx.registry, world: ctx.world, state }, scope, from, radius));
      },
      // A cell set in play is play's: an Upgrade keeps it over the revision's (the touched record).
      touches: (e) => [{ entity: strOf(e.data.entity), field: "x" }, { entity: strOf(e.data.entity), field: "y" }],
      // Steps are told by the action and the place they reach, never as coordinates.
      describe: () => "",
      // A coarsened record (a Timelapse) moves each one once (DESIGN §4.3): where they stood first
      // to where they stand last, so the record is never kept raw for its positions.
      coarsen: { key: (e) => strOf(e.data.entity), merge: (earlier, later) => ({ ...later, data: { ...later.data, from: earlier.data.from ?? null } }) },
    });
    r.effect({
      type: "space.step",
      args: ["x", "y", "entity?"],
      resolve: (a, ctx) => (typeof a.x === "number" && typeof a.y === "number" ? stepEvents(ctx, strOf(a.entity) || ctx.world.pov, { x: Math.round(a.x), y: Math.round(a.y) }) : { code: "bad_args", reason: "a step needs x and y" }),
    });

    // Places made in play (ITEMS-SPEC §6.2): each written whole into the pack's slice, and the
    // `place_make` change that makes one the story puts someone in, the move with it.
    r.event<PackEvent>(placeEventDef);
    r.effect(makePlaceEffect);
    r.proposal(placeMakeChannel);

    // Opening and closing routes (a ferry stops running, a secret passage is found).
    r.event<PackEvent>({
      type: "space.route",
      validate: (e, ctx) => (own(ctx.world.routes, strOf(e.data.route)) && typeof e.data.open === "boolean" ? null : { code: "bad_route", reason: `no route ${labelOf(ctx, strOf(e.data.route))}` }),
      apply: (e, state) => {
        sliceRecord(state, "space", "routes")[strOf(e.data.route)] = e.data.open === true;
      },
      describe: (e, ctx, viewer) => {
        const r = own(ctx.world.routes, strOf(e.data.route));
        const verb = e.data.open === true ? "opens" : "closes";
        if (!r) return `A route ${verb}`;
        // A player's line never names an end its POV can't see: that end is somewhere, and a way
        // with no end it can see is just a way. The GM's and the author's lines name both.
        const shown = (id: string): boolean => viewer === undefined || canSeePlace(ctx.registry, ctx.world, ctx.state, viewer, id);
        const end = (id: string): string => (shown(id) ? (own(ctx.world.places, id)?.name ?? id) : "somewhere");
        return shown(r.from) || shown(r.to) ? `The way from ${end(r.from)} to ${end(r.to)} ${verb}` : `A way ${verb}`;
      },
    });
    r.effect({ type: "space.set_route", args: ["route", "open?"], resolve: (a) => [{ type: "space.route", data: { route: strOf(a.route), open: a.open !== false } }] });
    r.formula("route_open", (ctx, route) => !closedRoutes(ctx).has(String(route ?? "")));

    // What play changes on a grid besides who stands where (`grid-play.ts`): a door's state, a
    // thing's footprint and what it blocks, and squares of a map drawn anew, each kept as its change.
    r.event<PackEvent>(doorEventDef);
    r.event<PackEvent>(shapeEventDef);
    r.event<PackEvent>(squaresEventDef);
    r.event<PackEvent>(whereEventDef);

    r.formula("travel_minutes", (ctx, from, to, mode) => routeAt(ctx, String(from ?? ""), String(to ?? ""), asMode(mode))?.minutes ?? 0);
    r.formula("distance_km", (ctx, from, to, mode) => routeAt(ctx, String(from ?? ""), String(to ?? ""), asMode(mode))?.distanceKm ?? 0);
    r.formula("route_exists", (ctx, from, to, mode) => routeAt(ctx, String(from ?? ""), String(to ?? ""), asMode(mode)) !== null);
    // Go's time and whether it can go at all (`goMinutes`): story first it always can; the world's
    // travel simulation needs a walk. One formula for both, so the catalog names no route need.
    r.formula("go_minutes", (ctx, from, to) => goMinutes(ctx, String(from ?? ""), String(to ?? "")) ?? 0);
    r.formula("can_go", (ctx, from, to) => goMinutes(ctx, String(from ?? ""), String(to ?? "")) !== null);
    r.formula("within", (ctx, place, ancestor) => placeWithin(ctx.world, String(place ?? ""), String(ancestor ?? "")));
    // Walking on the grid the POV stands on at `place`: its own, or the one it is drawn on.
    r.formula("grid_minutes", (ctx, place, x, y) => {
      const walked = gridWalk(ctx, String(place ?? ""), Number(x ?? 0), Number(y ?? 0));
      // Walking minutes by the way's cost and the square's width, at least one for any step.
      return walked ? Math.max(walked.way.squares.length > 1 ? 1 : 0, costMinutes({ cellMeters: walked.metres }, walked.way.cost)) : 0;
    });
    r.formula("grid_reachable", (ctx, place, x, y) => gridWalk(ctx, String(place ?? ""), Number(x ?? 0), Number(y ?? 0)) !== null);
    // Things in cells (DESIGN §11): `reach(self, item)` holds on or next to the item's cell while the
    // grid system tracks both, else at the same place; `on_grid(item)` while it lies in a cell itself.
    r.formula("reach", (ctx, a, b) => reach(ctx, String(a ?? ""), String(b ?? "")));
    // How far apart two on one grid stand, from the nearest square of one to the nearest of the other, by the grid's rule for
    // diagonals, in the world's units (feet or metres, as its ruleset or the map says); null where they do not stand on one grid.
    r.formula("distance", (ctx, a, b) => {
      const [x, y] = [String(a ?? ""), String(b ?? "")];
      const place = placeOfEntity(ctx.state, x);
      const ground = place === null ? null : groundAt(ctx, place);
      if (ground === null || placeOfEntity(ctx.state, y) === null) return null;
      const squares = between(ground.drawn, ground.moving, x, y);
      return squares === null ? null : squares * (ground.drawn.scale.unit === "feet" ? ground.drawn.scale.feet : ground.drawn.scale.metres);
    });
    // The unit `distance` gives where someone stands on a grid (feet or metres); null where they stand on none.
    r.formula("grid_unit", (ctx, a) => {
      const place = placeOfEntity(ctx.state, String(a ?? ""));
      const ground = place === null ? null : groundAt(ctx, place);
      return ground === null ? null : ground.drawn.scale.unit;
    });
    r.formula("on_grid", (ctx, thing) => {
      const e = own(ctx.state.entities, String(thing ?? ""));
      return mapSettingsOf(ctx.world).grid.movement && typeof e?.fields.place === "string" && spotOf(ctx.world, ctx.state, String(thing ?? "")) !== null;
    });
    // Who may enter a place (ORG-SPEC §3.9, `engine/entry.ts`): leave of their own (living there, the
    // place's owner or their organization, a member, staff, a customer, a key they carry), and the
    // words for a place that turns them away ("Private: Marcus Delgado's", "Staff only").
    r.formula("may_enter", (ctx, who, place) => entryFor(ctx, String(who ?? ""), String(place ?? "")) !== null);
    r.formula("entry_why", (ctx, who, place) => (entryFor(ctx, String(who ?? ""), String(place ?? "")) === null ? entryRefusal(ctx, ctx.world.pov, String(place ?? "")) : ""));
    // An entry the story tells (a reply's move), once it has landed: without leave (§3.9), it is
    // recorded as a trespass by the pack that keeps the record, never refused.
    r.effect({
      type: "space.entered",
      args: ["entity", "to"],
      resolve: (a, ctx) => {
        const who = strOf(a.entity);
        const to = strOf(a.to);
        if (placeOfEntity(ctx.state, who) !== to || !kindIs(ctx.registry, ctx.world, own(ctx.state.entities, who)?.kind ?? "", "person") || !withoutLeave(ctx, who, to)) return [];
        return optionalService(ctx, "space.trespass")?.(ctx, who, to) ?? [];
      },
    });

    r.action({
      id: "go",
      pack: "space",
      // Who comes along: people with the player character it names ("with Danny"), or all of them for "we".
      params: { to: { type: "ref", ref: "place" }, with: { type: "list", ref: "person", optional: true } },
      // Story first: the walk, else any mode's route, else a nominal move. The world's travel
      // simulation brings back the walk it once needed (`can_go`). A place that gives no leave to
      // enter is offered greyed, with why (ORG-SPEC §3.9); typed, it plays as roleplay, and the
      // reply's move records the trespass.
      requires: ["to != here", "can_go(here, to)", { expr: "may_enter(self, to)", why: "entry_why(self, to)" }],
      outcomes: { default: [{ type: "move", args: { entity: "self", to: "=to", with: "=params.with" } }] },
      duration: "go_minutes(here, to)",
      activity: { type: "travel", until: "clock + (level.space < 2 ? 15 : go_minutes(here, to))" },
      lexicon: ["go to", "walk to", "head to", "head over to", "leave for"],
      observable: "leaves",
    });
    r.action({
      id: "step",
      pack: "space",
      params: { x: { type: "number" }, y: { type: "number" } },
      requires: ["level.space >= 3", "grid_reachable(here, x, y)"],
      outcomes: { default: [{ type: "space.step", args: { entity: "self", x: "=x", y: "=y" } }] },
      duration: "grid_minutes(here, x, y)",
      lexicon: ["walk over to", "cross to", "move to"],
      observable: "moves across the area",
    });

    // A section's `include` picks these by their source (DESIGN §6.11).
    r.renderer({ slot: "scene", source: "location", label: "Where your character is, and what's a short walk away", render: (ctx) => sceneLines(ctx, "player").map((l) => l.text), feed: sceneLines });
    r.renderer({ slot: "place", label: "The place: what it's like, what lies here, the way around", render: (ctx) => placeLines(ctx, "player").map((l) => l.text), feed: placeLines });
    // Whether the player character is somewhere without leave (ORG-SPEC §3.9, §9: on unless Build → Sections → Place leaves it out).
    r.renderer({ slot: "place", source: "trespass", label: "Whether your character is somewhere without leave", render: (ctx) => trespassLines(ctx, "player").map((l) => l.text), feed: trespassLines });
    // The place's lore, after what the place itself shows, so a section cut to its tokens loses lore first.
    r.renderer({ slot: "place", source: "place_lore", label: "Lore about the place", render: (ctx) => placeLoreLines(ctx, "player").map((l) => l.text), feed: placeLoreLines });

    r.view({ panel: "space.map", build: (ctx, prefs) => buildMapView(ctx, prefs.mapDisplay, prefs.mapConfig) as unknown as JsonValue });

    // A reply's move names its place by id, or by its name as the read was offered it: the place the
    // POV can see by that name, the nearest when several share it (DESIGN §9.4).
    const placeOf = (p: JsonObject, ctx: ReadContext): string => {
      const said = typeof p.place === "string" ? p.place : "";
      return placeSaid(ctx.registry, ctx.world, ctx.state, said) ?? said;
    };
    r.proposal({
      type: "location",
      boundField: "ref",
      // The story first (DESIGN §11): a move the reply tells lands, by any route or none, and of
      // anyone it moves, a body the POV knows doesn't act as much as someone it takes to be about.
      validate(p, ctx) {
        const entity = typeof p.entity === "string" ? p.entity : ctx.world.pov;
        const place = placeOf(p, ctx);
        if (!own(ctx.state.entities, entity)) return { code: "missing_entity", reason: `no entity ${labelOf(ctx, entity)}` };
        if (!own(ctx.world.places, place)) return { code: "missing_place", reason: `no place ${labelOf(ctx, place)}` };
        const route = relocate(ctx, entity, place, { told: true });
        return "code" in route ? route : null;
      },
      // The one move path, as a told move: a move to another place doesn't carry over what they were
      // doing where they were (the shift their routine or the planner gave them), so their activity
      // goes back to idle unless the proposal says what they do there, which holds even where they
      // already are (the party brought them first). One that enters from outside a place that turns
      // some away now is checked for leave once it has landed (`space.entered`).
      toEffects: (p, ctx) => {
        const entity = typeof p.entity === "string" ? p.entity : ctx.world.pov;
        const to = placeOf(p, ctx);
        const activity = typeof p.activity === "string" && p.activity.trim() !== "" ? p.activity.trim() : null;
        const enters = own(ctx.world.places, to) !== undefined && entryClosed(ctx, to) !== null && entersFrom(ctx, placeOfEntity(ctx.state, entity), to);
        return [{ type: "move", args: { entity, to, told: true, ...(activity !== null ? { activity } : {}) } }, ...(enters ? [{ type: "space.entered", args: { entity, to } }] : [])];
      },
    });

    r.lint({
      code: "space.references",
      check(world) {
        const issues = [];
        for (const [id, rt] of Object.entries(world.routes)) {
          for (const p of [rt.from, rt.to]) if (!own(world.places, p)) issues.push({ severity: "error" as const, code: "space.references", message: `Route ${id} names an unknown place ${p}.`, path: `routes.${id}` });
          if (Object.keys(rt.modes).length === 0) issues.push({ severity: "warning" as const, code: "space.references", message: `Route ${id} has no travel modes.`, path: `routes.${id}` });
        }
        for (const [id, p] of Object.entries(world.places)) {
          if (p.parent && !own(world.places, p.parent)) issues.push({ severity: "error" as const, code: "space.references", message: `Place ${id} has an unknown parent ${p.parent}.`, path: `places.${id}` });
          let cur = p.parent;
          for (let guard = 0; cur && guard < 64; guard++) {
            if (cur === id) {
              issues.push({ severity: "error" as const, code: "space.references", message: `Place ${id} is its own ancestor.`, path: `places.${id}` });
              break;
            }
            cur = own(world.places, cur)?.parent;
          }
          if (p.grid && !own(world.grids, p.grid)) issues.push({ severity: "error" as const, code: "space.references", message: `Place ${id} names an unknown grid ${p.grid}.`, path: `places.${id}` });
        }
        for (const [id, g] of Object.entries(world.grids)) {
          if (g.terrain.length !== g.width * g.height) issues.push({ severity: "error" as const, code: "space.references", message: `Grid ${id} has ${g.terrain.length} terrain cells for ${g.width}×${g.height}.`, path: `grids.${id}` });
        }
        return issues;
      },
    });
    // Maps (`lre-map-v1`): shape, scope, layout and legend, places new to the world, links.
    r.lint({ code: "space.maps", check: mapLint });
    // Map settings and the grid system's triggers.
    r.lint({ code: "space.grid", check: gridLint });
  },
};

export default spacePack;
