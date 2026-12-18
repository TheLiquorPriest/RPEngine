// `look` (`4.01.md` §6.2, `4.01-means.md` §3.1, task 4.71 (a)): a played person's own read of the spot
// they stand in (including the inside of a vehicle, `4.68`), as that person may know and see it. Bound
// strictly in code: only what is in the same spot or in plain view of it on the spot's grid, filtered
// through `src/engine/visibility.ts` (public or known to that person, never secrets, hidden/discoverable
// items, or another person's record) and through the grid's own line-of-sight measure (`sightOf`, hiding
// anyone or anything behind a wall, closed opaque door, or sight-blocking fixture). When woken from a
// table's window (`call.wakingWindow`), automatically reads that table's open trial state and clock.
// Where a thing or place carries a Promise mark, it reads only what is settled on the world record in
// the world's own terms and never exposes or mentions the Promise mark.

import type { JsonObject, JsonValue } from "rp-harness/contracts";
import { calendarOf, dayPartAt, formatClock, placeOffset } from "../engine/calendar";
import { lifeKnownTo } from "../engine/life";
import { own } from "../engine/pack-kit";
import { playedWorld } from "../engine/places-in-play";
import type { ReadContext } from "../engine/registry";
import { fieldDef, isGone, kindDef, kindIs, placeOfEntity } from "../engine/scope";
import type { WorldState } from "../engine/state";
import { contentsOf } from "../engine/things";
import { canSeeEntity, canSeeField, canSeePlace, entityVisibility, HIDDEN_PLACE_NAME, isDiscoverable, visibilityOf } from "../engine/visibility";
import { type Reply, TEXT } from "../iface/kit";
import { layersAt, type Layers, whereWords } from "../iface/map/words";
import { foldInputsOnto } from "../iface/reading";
import { textOf } from "../iface/texts";
import { sightOf } from "../packs/space/core/grid-measure";
import { standsAt } from "../packs/space/core/grid-model";
import { LIGHT_FIELD, lightRead } from "../packs/space/core/light";
import { closedRoutes } from "../packs/space/core/travel";
import { evaluateWeatherPattern, ownRegionOf, placePatternAt, placeWeatherAt, regionOf, regionWeatherAt } from "../packs/weather/core";
import { groupKey } from "../shared/cast-group";
import { gridOf } from "../shared/grid";
import type { EntityId, PlaceId } from "../shared/ids";
import { MAP_DEFAULTS } from "../shared/map-config";
import { ALIVE, type FieldDef, formatMoney, formatTemperature, lifeStateOf } from "../shared/world";
import { clockRecorded } from "../store/blank";
import type { StoreState } from "../store/types";
import { groupsOn, memberNamed, playsGroup } from "./ensemble";
import { type CastCall, type CastToolSpec, readingOrOffThread } from "./kit";
import { type Character, charactersOf, findCharacter, nameKey } from "./record";
import { personOfCharacter } from "./secrets";
import { topLeft } from "./self";

/** Fields that are internal coordinates, visibility flags, or rendered in their own dedicated slots. */
const SKIP_FIELDS = new Set(["x", "y", "place", "visibility", "knownBy", "known_places", "activity", "worn", "equipped", "closed", "locked"]);

/** Resolves the store state for `look`: reads an open table trial automatically when woken by a table window. */
async function stateForLook(call: CastCall): Promise<StoreState | null> {
  const u = call.deps.store.user(call.scope.user);
  if ((await u.chat(call.scope.chat)) === null) return null;
  const turn = call.scope.turn ?? null;
  if (turn !== null) {
    const row = await u.turn(turn);
    if (row === null || row.chat !== call.scope.chat) return null;
    if (call.wakingWindow !== undefined) {
      const trial = await u.trials.openByName(turn, call.wakingWindow);
      if (trial !== null) {
        return foldInputsOnto(call.deps.store.envOf(call.scope.user), trial.baseState, trial.changes, turn);
      }
    }
    return (await u.stateFor(turn, call.agent.job ?? null)).state;
  }
  return (await u.headFor(call.scope.chat, call.agent.job ?? null)).state;
}

/** Formats a single visible field value into concise plain text for the viewer, checking ref visibility. */
function fieldValueText(ctx: ReadContext, viewer: EntityId, def: Pick<FieldDef, "type" | "of">, value: JsonValue | undefined): string | null {
  if (value === undefined || value === null) return null;
  const { registry, world, state } = ctx;
  if (Array.isArray(value)) {
    const parts = value.flatMap((one) => fieldValueText(ctx, viewer, { type: def.of ?? "text" }, one) ?? []);
    return parts.length === 0 ? null : parts.join(", ");
  }
  if (def.type === "ref") {
    if (typeof value !== "string") return null;
    if (own(state.entities, value)) return canSeeEntity(registry, world, state, viewer, value) ? (own(state.entities, value)?.name ?? null) : null;
    return own(world.places, value) && canSeePlace(registry, world, state, viewer, value) ? (own(world.places, value)?.name ?? null) : null;
  }
  if (def.type === "money" && typeof value === "number") return formatMoney(value, world.currency);
  if (typeof value === "string") return value.trim() === "" ? null : value.trim();
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return null;
}

/** Weather phrase for `place` at `clock`, if any weather is recorded on the place or its region. */
function weatherText(ctx: ReadContext, place: PlaceId | null, clock: number): string | undefined {
  if (place === null) return undefined;
  const placeDef = own(ctx.world.places, place);
  const placePat = placePatternAt(ctx, place);
  const placeActive = placePat !== null ? evaluateWeatherPattern(placePat.pattern, clock, ctx) : null;
  const placeOwn = placeWeatherAt(ctx, place, clock);
  const regionId = ownRegionOf(ctx, place) ?? regionOf(ctx, place);
  const regRead = regionId !== null ? regionWeatherAt(ctx, regionId, clock) : null;

  let state: string | null = null;
  let tempC: number | null = null;
  if (placeActive !== null && placeActive.active) {
    state = placeActive.stage.state;
    tempC = placeActive.stage.temp ?? (typeof placeDef?.fields.temp_c === "number" ? placeDef.fields.temp_c : (regRead?.tempC ?? null));
  } else if (placeOwn !== null && placeOwn.trim() !== "") {
    state = placeOwn.trim();
    tempC = typeof placeDef?.fields.temp_c === "number" ? placeDef.fields.temp_c : (regRead?.tempC ?? null);
  } else if (regRead !== null && regRead.state.trim() !== "") {
    state = regRead.state.trim();
    tempC = regRead.tempC;
  }
  if (state === null || state === "") return undefined;
  return tempC !== null ? `${state}, ${formatTemperature(tempC)}` : state;
}

/** Where a visible entity stands, in short natural terms (support, soft words, zone, or grid square). */
function entityWhere(ctx: ReadContext, viewer: EntityId, layers: Layers | null, id: EntityId): string | undefined {
  const { registry, world, state } = ctx;
  const entity = own(state.entities, id);
  if (entity === undefined) return undefined;
  const soft = whereWords(state, id);
  const onRel = entity.relations.find((r) => r.type === "on");
  if (onRel !== undefined && canSeeEntity(registry, world, state, viewer, onRel.to)) {
    const support = own(state.entities, onRel.to)?.name;
    if (support !== undefined && support.trim() !== "") {
      return soft !== undefined ? `on ${support}, ${soft}` : `on ${support}`;
    }
  }
  if (soft !== undefined) return soft;
  if (layers !== null) {
    const sq = standsAt(layers.moving, id);
    if (sq !== null) {
      const idx = (sq[1] - 1) * layers.drawn.width + (sq[0] - 1);
      for (const [zone, cells] of Object.entries(layers.drawn.zones)) {
        if (cells.includes(idx)) {
          const zName = own(world.places, zone)?.name ?? zone;
          return `in ${zName}`;
        }
      }
      return `at (${sq[0]}, ${sq[1]})`;
    }
  }
  return undefined;
}

/** Visible activity of a person, only if `activity` is visible to `viewer` and not idle. */
function visibleDoing(ctx: ReadContext, viewer: EntityId, id: EntityId): string | undefined {
  const { registry, world, state } = ctx;
  if (!canSeeField(registry, world, state, viewer, id, "activity")) return undefined;
  const raw = own(state.entities, id)?.fields.activity;
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  return trimmed === "" || trimmed.toLowerCase() === "idle" ? undefined : trimmed;
}

/** Collects a concise description of what `viewer` can see of an entity (never leaking secret fields or Promise marks). */
function visibleSummary(ctx: ReadContext, viewer: EntityId, id: EntityId, known: boolean): string {
  const { registry, world, state } = ctx;
  const entity = own(state.entities, id);
  if (entity === undefined) return "";
  const bits: string[] = [];

  if (known) {
    const life = lifeKnownTo(state, id, viewer);
    if (life !== ALIVE && kindIs(registry, world, entity.kind, "person")) {
      bits.push(lifeStateOf(world, life).reads);
    }
  }

  const descDef = fieldDef(registry, world, entity.kind, "description");
  const canDesc = known
    ? descDef !== undefined
      ? canSeeField(registry, world, state, viewer, id, "description")
      : visibilityOf(undefined) === "public"
    : visibilityOf(descDef?.visibility) === "public";
  const desc = canDesc ? fieldValueText(ctx, viewer, descDef ?? { type: "text" }, entity.fields.description) : null;
  if (desc !== null) bits.push(desc);

  if (known) {
    for (const [key, value] of Object.entries(entity.fields)) {
      if (key === "description" || SKIP_FIELDS.has(key)) continue;
      const def = fieldDef(registry, world, entity.kind, key);
      if (def === undefined || !canSeeField(registry, world, state, viewer, id, key)) continue;
      const text = fieldValueText(ctx, viewer, def, value);
      if (text !== null) bits.push(`${def.label ?? key}: ${text}`);
    }
  }

  if (bits.length > 0) return bits.join("; ");
  const kindLabel = kindDef(registry, world, entity.kind)?.label ?? entity.kind;
  return kindLabel;
}

interface VisiblePerson {
  id: EntityId;
  known: boolean;
  name: string;
  seen?: string;
  where?: string;
  doing?: string;
}

interface VisibleThing {
  id: EntityId;
  name: string;
  where?: string;
}

/** Whether `viewer` has an unobstructed line of sight to `target` on `layers` (when both stand on the grid). */
function hasLineOfSight(layers: Layers | null, viewer: EntityId, target: EntityId): boolean {
  if (layers === null) return true;
  if (standsAt(layers.moving, viewer) === null) return true;
  if (standsAt(layers.moving, target) === null) return true;
  const sight = sightOf(layers.drawn, layers.moving, viewer, target);
  return sight === null ? true : sight.clear;
}

/** Whether `entity` is directly inside a container entity (`in` relation). */
function directContainer(state: Readonly<WorldState>, id: EntityId): EntityId | null {
  return own(state.entities, id)?.relations.find((r) => r.type === "in")?.to ?? null;
}

/** Resolves the caller's character for `look` (single character via `plays`, or ensemble member via `who` with `look_who`). */
async function callerCharacter(call: CastCall, reply: Reply, who: JsonValue | undefined): Promise<{ character: Character } | null> {
  const reading = await readingOrOffThread(call, reply);
  if (reading === null) return null;
  const plays = call.agent.plays;
  if (plays === undefined) {
    reply.line("plays_none", { tool: call.tool }).fail();
    return null;
  }
  const asked = typeof who === "string" ? who.trim() : "";
  const { db } = call.deps.store;
  if (playsGroup(call.agent)) {
    const members = call.agent.job !== undefined ? reading.jobMembers ?? [] : groupsOn(reading.record, await charactersOf(db, call.scope.user, reading.chats)).get(groupKey(plays))?.members ?? [];
    const found = asked === "" ? null : (memberNamed({ members }, asked)?.character ?? null);
    if (found === null) {
      if (asked === "") {
        reply.line("look_who", { tool: call.tool, ...(members.length > 0 ? { members: textOf(members.map((m) => m.character.name)) } : {}) }).fail();
      } else {
        reply.line("who_member", { tool: call.tool, asked, ...(members.length > 0 ? { members: textOf(members.map((m) => m.character.name)) } : {}) }).fail();
      }
      return null;
    }
    return { character: found };
  }
  const character = await findCharacter(db, call.scope.user, reading.chats, plays);
  if (character === null) {
    reply.line("no_character", { who: plays }).fail();
    return null;
  }
  if (asked !== "" && (await findCharacter(db, call.scope.user, reading.chats, asked))?.id !== character.id) {
    reply.line("own_other", { tool: call.tool, who: character.name, asked }).fail();
    return null;
  }
  return { character };
}

/** Matches `at` against visible entities only (never strangers' hidden names, never hidden/blocked entities). */
function findVisibleTarget(
  at: string,
  people: readonly VisiblePerson[],
  things: readonly VisibleThing[],
): { kind: "person"; target: VisiblePerson } | { kind: "thing"; target: VisibleThing } | null {
  const key = nameKey(at);
  if (key === "") return null;
  const knownPeople = people.filter((p) => p.known);
  // Exact id or exact normalized name first.
  const exactPerson = knownPeople.find((p) => p.id === at.trim() || nameKey(p.name) === key);
  if (exactPerson !== undefined) return { kind: "person", target: exactPerson };
  const exactThing = things.find((t) => t.id === at.trim() || nameKey(t.name) === key);
  if (exactThing !== undefined) return { kind: "thing", target: exactThing };
  // Partial / word match across visible names.
  const words = key.split(" ").filter((w) => w !== "");
  const partialPerson = knownPeople.find((p) => {
    const n = nameKey(p.name);
    return words.every((w) => n.includes(w));
  });
  if (partialPerson !== undefined) return { kind: "person", target: partialPerson };
  const partialThing = things.find((t) => {
    const n = nameKey(t.name);
    return words.every((w) => n.includes(w));
  });
  if (partialThing !== undefined) return { kind: "thing", target: partialThing };
  return null;
}

async function look(args: JsonObject, call: CastCall): Promise<Reply> {
  const reply = call.reply();
  const resolved = await callerCharacter(call, reply, args.who);
  if (resolved === null) return reply;
  topLeft(call, reply, args, ["at"]);

  const storeState = await stateForLook(call);
  if (storeState === null) return reply.line("look_nowhere", {});
  const worldState = storeState.world;
  const doc = call.deps.store.env.worlds(worldState.revision);
  if (doc === undefined) return reply.line("look_nowhere", {});

  const ctx = call.deps.store.env.registry.context(doc, worldState);
  const { registry, world, state } = ctx;
  const personFound = personOfCharacter(ctx, resolved.character);
  if (!("id" in personFound)) return reply.line("look_nowhere", {});
  const viewer = personFound.id;
  const viewerEntity = own(state.entities, viewer);
  if (viewerEntity === undefined || isGone(state, viewer)) return reply.line("look_nowhere", {});

  // Determine the viewer's current spot: inside a vehicle (including a gridded vehicle interior) or at a place.
  const directIn = directContainer(state, viewer);
  const directInEntity = directIn !== null ? own(state.entities, directIn) : undefined;
  const inVehicle: EntityId | null =
    directIn !== null && directInEntity !== undefined && !isGone(state, directIn) && kindIs(registry, world, directInEntity.kind, "vehicle")
      ? directIn
      : null;
  const spotPlace: PlaceId | null = inVehicle !== null ? placeOfEntity(state, inVehicle) : placeOfEntity(state, viewer);
  if (inVehicle === null && spotPlace === null) return reply.line("look_nowhere", {});

  const played = playedWorld(doc, state);
  const mapConfig = call.deps.mapSettings ?? MAP_DEFAULTS;
  const gridScope: PlaceId | null =
    inVehicle !== null ? (gridOf(played, inVehicle) !== undefined ? inVehicle : null) : spotPlace;
  const layers: Layers | null = gridScope !== null ? layersAt(registry, doc, state, gridScope, mapConfig) : null;

  // Gather candidate entities in the same spot or placed on the spot's grid.
  const candidateIds = new Set<EntityId>();
  if (inVehicle !== null) {
    for (const cid of contentsOf(state, inVehicle)) {
      if (cid !== viewer && !isGone(state, cid)) candidateIds.add(cid);
    }
    if (layers !== null) {
      for (const pid of Object.keys(layers.moving.pieces)) {
        if (pid === viewer || pid === inVehicle || isGone(state, pid)) continue;
        const container = directContainer(state, pid);
        if (container === null || container === inVehicle) candidateIds.add(pid);
      }
    }
  } else if (spotPlace !== null) {
    for (const [id, e] of Object.entries(state.entities)) {
      if (id === viewer || isGone(state, id)) continue;
      if (directContainer(state, id) !== null) continue;
      const ePlace = placeOfEntity(state, id);
      const onSameGrid = layers !== null && standsAt(layers.moving, id) !== null;
      if (ePlace === spotPlace || onSameGrid) {
        // An entity in a different place on the same grid is only a candidate when both have grid positions so LOS decides.
        if (ePlace !== spotPlace && (layers === null || standsAt(layers.moving, viewer) === null)) continue;
        candidateIds.add(id);
      }
    }
  }

  // Filter strictly through grid LOS + visibility.ts.
  const people: VisiblePerson[] = [];
  const things: VisibleThing[] = [];
  for (const id of [...candidateIds].sort()) {
    const e = own(state.entities, id);
    if (e === undefined || isGone(state, id)) continue;
    if (!hasLineOfSight(layers, viewer, id)) continue;

    if (kindIs(registry, world, e.kind, "person")) {
      const known = canSeeEntity(registry, world, state, viewer, id);
      if (!known && (isDiscoverable(world, state, id) || entityVisibility(world, state, id) !== "known_by")) continue;
      const where = entityWhere(ctx, viewer, layers, id);
      if (known) {
        const doing = visibleDoing(ctx, viewer, id);
        people.push({ id, known: true, name: e.name, ...(where !== undefined ? { where } : {}), ...(doing !== undefined ? { doing } : {}) });
      } else {
        const seen = visibleSummary(ctx, viewer, id, false);
        people.push({ id, known: false, name: "", ...(seen !== "" ? { seen } : {}), ...(where !== undefined ? { where } : {}) });
      }
    } else {
      if (!canSeeEntity(registry, world, state, viewer, id)) continue;
      const where = entityWhere(ctx, viewer, layers, id);
      things.push({ id, name: e.name, ...(where !== undefined ? { where } : {}) });
    }
  }

  // Closer look mode (`at` given).
  const at = typeof args.at === "string" && args.at.trim() !== "" ? args.at.trim() : undefined;
  if (at !== undefined) {
    const found = findVisibleTarget(at, people, things);
    if (found === null) {
      const near = [...people.filter((p) => p.known).map((p) => p.name), ...things.map((t) => t.name)];
      return reply
        .line("look_not_in_view", { at, ...(near.length > 0 ? { near: textOf(near) } : {}) })
        .data({ in_view: false, at, visible: near });
    }
    if (found.kind === "person") {
      const p = found.target;
      const seen = visibleSummary(ctx, viewer, p.id, true);
      const carried = contentsOf(state, p.id).filter((cid) => !isGone(state, cid) && canSeeEntity(registry, world, state, viewer, cid));
      const wearing: string[] = [];
      const holding: string[] = [];
      for (const cid of carried) {
        const item = own(state.entities, cid);
        if (item === undefined) continue;
        const isWorn = item.fields.worn === true || item.fields.equipped === true || kindIs(registry, world, item.kind, "clothing") || kindIs(registry, world, item.kind, "garment");
        if (isWorn) wearing.push(item.name);
        else holding.push(item.name);
      }
      const fields: Record<string, JsonValue> = {
        name: p.name,
        seen,
        ...(wearing.length > 0 ? { wearing: textOf(wearing) } : {}),
        ...(holding.length > 0 ? { holding: textOf(holding) } : {}),
        ...(p.doing !== undefined ? { doing: p.doing } : {}),
        ...(p.where !== undefined ? { where: p.where } : {}),
      };
      return reply.line("look_at_person", fields).data({
        in_view: true,
        kind: "person",
        name: p.name,
        seen,
        ...(wearing.length > 0 ? { wearing } : {}),
        ...(holding.length > 0 ? { holding } : {}),
        ...(p.doing !== undefined ? { doing: p.doing } : {}),
        ...(p.where !== undefined ? { where: p.where } : {}),
      });
    } else {
      const t = found.target;
      const entity = own(state.entities, t.id);
      const seen = visibleSummary(ctx, viewer, t.id, true);
      const closed = entity?.fields.closed === true || entity?.fields.locked === true;
      const holds = closed
        ? []
        : contentsOf(state, t.id)
            .filter((cid) => !isGone(state, cid) && canSeeEntity(registry, world, state, viewer, cid))
            .map((cid) => own(state.entities, cid)?.name)
            .filter((n): n is string => n !== undefined && n !== "");
      const fields: Record<string, JsonValue> = {
        name: t.name,
        seen,
        ...(t.where !== undefined ? { where: t.where } : {}),
        ...(holds.length > 0 ? { holds: textOf(holds) } : {}),
      };
      return reply.line("look_at_thing", fields).data({
        in_view: true,
        kind: "thing",
        name: t.name,
        seen,
        ...(t.where !== undefined ? { where: t.where } : {}),
        ...(holds.length > 0 ? { holds } : {}),
      });
    }
  }

  // Overview mode: place, clock/light/weather, people, things, ways out.
  const placeName =
    inVehicle !== null
      ? canSeeEntity(registry, world, state, viewer, inVehicle)
        ? (own(state.entities, inVehicle)?.name ?? HIDDEN_PLACE_NAME)
        : HIDDEN_PLACE_NAME
      : spotPlace !== null && canSeePlace(registry, world, state, viewer, spotPlace)
        ? (own(world.places, spotPlace)?.name ?? spotPlace)
        : HIDDEN_PLACE_NAME;

  let withinName: string | undefined;
  if (inVehicle !== null && spotPlace !== null) {
    if (canSeePlace(registry, world, state, viewer, spotPlace)) withinName = own(world.places, spotPlace)?.name;
  } else if (spotPlace !== null) {
    const parent = own(world.places, spotPlace)?.parent;
    if (parent !== undefined && canSeePlace(registry, world, state, viewer, parent)) withinName = own(world.places, parent)?.name;
  }

  const cal = calendarOf(world);
  const hour = clockRecorded(storeState) ? formatClock(cal, state.clock, placeOffset(world, state.clock, spotPlace)) : undefined;
  const placeLight = spotPlace !== null ? lightRead(own(world.places, spotPlace)?.fields[LIGHT_FIELD]) : null;
  const light = hour !== undefined ? (placeLight ?? dayPartAt(cal, state.clock).label) : undefined;
  const weather = hour !== undefined ? weatherText(ctx, spotPlace, state.clock) : undefined;

  reply.line("look_where", {
    place: placeName,
    ...(withinName !== undefined ? { within: withinName } : {}),
    ...(hour !== undefined ? { hour } : {}),
    ...(light !== undefined ? { light } : {}),
    ...(weather !== undefined ? { weather } : {}),
  });

  if (people.length === 0) {
    reply.line("look_alone", {});
  } else {
    const rendered = people
      .map((p) =>
        p.known
          ? (call.lines.line("look_person", { name: p.name, ...(p.where !== undefined ? { where: p.where } : {}), ...(p.doing !== undefined ? { doing: p.doing } : {}) }) ?? p.name)
          : (call.lines.line("look_stranger", { ...(p.seen !== undefined ? { seen: p.seen } : {}), ...(p.where !== undefined ? { where: p.where } : {}) }) ?? "someone you do not know"),
      )
      .filter((s) => s !== "");
    reply.line("look_people", { people: rendered.join("; ") });
  }

  if (things.length > 0) {
    const rendered = things
      .map((t) => call.lines.line("look_thing", { name: t.name, ...(t.where !== undefined ? { where: t.where } : {}) }) ?? t.name)
      .filter((s) => s !== "");
    reply.line("look_things", { things: rendered.join("; ") });
  }

  // Ways out: open routes from spotPlace whose destination is visible (or outside a vehicle).
  const ways: string[] = [];
  if (inVehicle !== null) {
    if (withinName !== undefined) ways.push(withinName);
  } else if (spotPlace !== null) {
    const closed = closedRoutes(ctx);
    const seenDest = new Set<PlaceId>();
    for (const [rid, route] of Object.entries(world.routes)) {
      if (closed.has(rid)) continue;
      const dest: PlaceId | null = route.from === spotPlace ? route.to : route.to === spotPlace && route.bidirectional !== false ? route.from : null;
      if (dest === null || dest === spotPlace || seenDest.has(dest)) continue;
      if (!canSeePlace(registry, world, state, viewer, dest)) continue;
      seenDest.add(dest);
      const dName = own(world.places, dest)?.name;
      if (dName !== undefined && dName.trim() !== "") ways.push(dName);
    }
  }
  if (ways.length > 0) reply.line("look_ways", { ways: textOf(ways) });
  if (people.length > 0 || things.length > 0) reply.line("look_closer", {});

  return reply.data({
    place: placeName,
    ...(withinName !== undefined ? { within: withinName } : {}),
    ...(hour !== undefined ? { hour } : {}),
    ...(light !== undefined ? { light } : {}),
    ...(weather !== undefined ? { weather } : {}),
    people: people.map((p): JsonObject => (p.known ? { name: p.name, ...(p.where !== undefined ? { where: p.where } : {}), ...(p.doing !== undefined ? { doing: p.doing } : {}) } : { stranger: true, ...(p.seen !== undefined ? { seen: p.seen } : {}), ...(p.where !== undefined ? { where: p.where } : {}) })),
    things: things.map((t): JsonObject => ({ name: t.name, ...(t.where !== undefined ? { where: t.where } : {}) })),
    ways,
  });
}

export const LOOK: CastToolSpec = {
  name: "look",
  family: "cast",
  tier: "read",
  replay: "safe",
  properties: { at: TEXT, who: TEXT },
  required: [],
  example: { at: "Wren" },
  run: look,
};
