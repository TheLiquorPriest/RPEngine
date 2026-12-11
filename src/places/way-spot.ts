// A spot on a way (`4.01-means.md` §4.7, task 4.68 (d)): resolves a named way (route id, end-pair
// phrase, or road place) and an `along` position (share `0..1`, percentage, or distance/time from
// one end), computes the spot's parent place (nearest common ancestor holding both ends) and
// weather region (the nearer end's region when the way crosses regions), and builds the split
// routes joining the spot to both ends so travel to and from it works.

import { hashParts } from "../shared/hash";
import type { EntityId, PlaceId, TravelMode } from "../shared/ids";
import { hasOwn, type JsonObject, type JsonValue, safeKey } from "../shared/json";
import type { LedgerEvent } from "../shared/ledger";
import type { PlaceDef, RouteDef, RouteLeg, WorldDoc } from "../shared/world";
import { own } from "../engine/pack-kit";
import { baseWorld, findPlaces } from "../engine/places-in-play";
import type { ReadContext } from "../engine/registry";
import { chatDraftOf, draftEvent } from "../engine/world-draft";
import { ownRegionOf } from "../packs/weather/core/index";

/** A resolved way: either an authored/chat route between two places, or a road place. */
export type ResolvedWay =
  | { kind: "route"; route: RouteDef; label: string; fromName: string; toName: string }
  | { kind: "place"; place: PlaceDef; label: string };

/** A parsed position along a way: `share` in `[0, 1]` from `from` toward `to`, and a display label. */
export interface ParsedAlong {
  share: number;
  label: string;
}

const plain = (text: string): string => text.trim().toLowerCase().replace(/\s+/g, " ");
const slug = (text: string): string => text.trim().toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "_").replace(/^_+|_+$/g, "");

/** Resolves a way name or id against the played world's routes (or, failing that, a road place). */
export function resolveWay(world: WorldDoc, said: string): ResolvedWay | null {
  const trimmed = said.trim();
  if (trimmed === "") return null;
  const routes = Object.values(world.routes);
  const nameOf = (id: PlaceId): string => own(world.places, id)?.name ?? id;
  const wrap = (route: RouteDef, label?: string): ResolvedWay => {
    const fromName = nameOf(route.from);
    const toName = nameOf(route.to);
    return { kind: "route", route, label: label ?? `${fromName}–${toName}`, fromName, toName };
  };

  // 1. Exact or normalized route id match.
  const exact = own(world.routes, trimmed);
  if (exact) return wrap(exact, exact.id);
  const folded = plain(trimmed);
  const sl = slug(trimmed);
  const byId = routes.find((r) => plain(r.id) === folded || slug(r.id) === sl || plain(r.id.replace(/[_-]+/g, " ")) === folded);
  if (byId) return wrap(byId, trimmed);

  // 2. End-pair phrase: "<from> to <to>", "<from> - <to>", "<from>–<to>", "<from> toward <to>".
  const sep = /\s+(?:to|toward|towards)\s+|\s*[-–—]\s*/i;
  const parts = trimmed.split(sep).map((p) => p.trim()).filter(Boolean);
  if (parts.length === 2) {
    const [a, b] = parts as [string, string];
    const matchesPlace = (id: PlaceId, q: string): boolean => {
      const p = own(world.places, id);
      if (!p) return plain(id) === plain(q);
      const aliases = Array.isArray(p.fields.aliases) ? p.fields.aliases.filter((x): x is string => typeof x === "string") : [];
      return plain(id) === plain(q) || plain(p.name) === plain(q) || aliases.some((al) => plain(al) === plain(q));
    };
    const hit = routes.find(
      (r) =>
        (matchesPlace(r.from, a) && matchesPlace(r.to, b)) ||
        (r.bidirectional && matchesPlace(r.from, b) && matchesPlace(r.to, a)),
    );
    if (hit) return wrap(hit, trimmed);
  }

  // 3. A place named by `said` (e.g. "The Far Road"): if a unique route touches it or it is a place itself.
  const placeHits = findPlaces({ world }, trimmed);
  const firstPlace = placeHits[0];
  if (firstPlace !== undefined) {
    const def = own(world.places, firstPlace.id);
    if (def) return { kind: "place", place: def, label: def.name };
  }

  return null;
}

/** Primary leg of a route for converting distances/minutes into a 0..1 share. */
function primaryLeg(route: RouteDef): RouteLeg | null {
  const order: readonly TravelMode[] = ["road", "walk", "offroad", "water", "air"];
  for (const mode of order) {
    const leg = route.modes[mode];
    if (leg !== undefined) return leg;
  }
  return Object.values(route.modes)[0] ?? null;
}

/** Parses `along`: a number in `0..1`, a numeric/percent string, or `"<n> <km|mi|min> [from <end>]"`. */
export function parseAlong(world: WorldDoc, way: ResolvedWay, raw: JsonValue | undefined): ParsedAlong | null {
  if (raw === undefined || raw === null) return { share: 0.5, label: "halfway" };
  if (typeof raw === "number") {
    if (!Number.isFinite(raw) || raw < 0 || raw > 1) return null;
    return { share: raw, label: `${Math.round(raw * 100)}% along` };
  }
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (trimmed === "") return { share: 0.5, label: "halfway" };

  // Plain decimal share, e.g. "0.4"
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const n = Number(trimmed);
    if (!Number.isFinite(n) || n < 0 || n > 1) return null;
    return { share: n, label: `${Math.round(n * 100)}% along` };
  }

  // Percentage, e.g. "40%"
  const pct = /^(\d+(?:\.\d+)?)\s*%$/.exec(trimmed);
  if (pct) {
    const n = Number(pct[1]);
    if (!Number.isFinite(n) || n < 0 || n > 100) return null;
    return { share: n / 100, label: `${Math.round(n)}% along` };
  }

  // Distance or time from an end, e.g. "12 km from Thornbury", "5 miles from Kessel", "20 min from Thornbury"
  const dist = /^(\d+(?:\.\d+)?)\s*(km|kilometers?|kilometres?|mi|miles?|min|mins|minutes?)\s*(?:from\s+(.+))?$/i.exec(trimmed);
  if (dist) {
    const amount = Number(dist[1]);
    const unit = (dist[2] ?? "").toLowerCase();
    const fromEnd = dist[3]?.trim();
    if (!Number.isFinite(amount) || amount < 0) return null;
    let rawShare = 0.5;
    if (way.kind === "route") {
      const leg = primaryLeg(way.route);
      if (unit.startsWith("min")) {
        const totalMin = leg?.minutes ?? 60;
        rawShare = Math.min(1, Math.max(0, amount / Math.max(1, totalMin)));
      } else {
        const km = unit.startsWith("mi") ? amount * 1.60934 : amount;
        const totalKm = leg?.distanceKm ?? (leg ? (leg.minutes / 60) * 5 : 20);
        rawShare = Math.min(1, Math.max(0, km / Math.max(0.01, totalKm)));
      }
      if (fromEnd !== undefined && fromEnd !== "") {
        const q = plain(fromEnd);
        const matchesTo = plain(way.toName) === q || plain(way.route.to) === q;
        const matchesFrom = plain(way.fromName) === q || plain(way.route.from) === q;
        if (matchesTo && !matchesFrom) rawShare = 1 - rawShare;
      }
    } else {
      rawShare = Math.min(1, Math.max(0, amount / Math.max(1, amount * 2)));
    }
    return { share: rawShare, label: trimmed };
  }

  // Named position words ("halfway", "midway", "middle", "start", "end")
  const word = plain(trimmed);
  if (word === "halfway" || word === "midway" || word === "middle") return { share: 0.5, label: trimmed };
  if (word === "start" || word === "beginning") return { share: 0.05, label: trimmed };
  if (word === "end") return { share: 0.95, label: trimmed };

  return null;
}

/** Ancestors of a place (parent first, up to world root). */
function ancestorPlaces(world: WorldDoc, id: PlaceId): PlaceId[] {
  const out: PlaceId[] = [];
  let cur = own(world.places, id)?.parent;
  const seen = new Set<PlaceId>([id]);
  while (cur !== undefined && !seen.has(cur) && out.length < 64) {
    seen.add(cur);
    out.push(cur);
    cur = own(world.places, cur)?.parent;
  }
  return out;
}

/**
 * Computes where a spot on `way` at `along` lies in the place tree, which weather region it takes
 * (the nearer end's region when the way crosses regions: `< 0.5` -> `from`, `>= 0.5` -> `to`),
 * and its default name when the caller omits `name`.
 */
export function wayPlacement(
  ctx: ReadContext,
  way: ResolvedWay,
  along: ParsedAlong,
): { parent: PlaceId | null; weatherRegion: EntityId | null; defaultName: string; fields: JsonObject } {
  if (way.kind === "place") {
    return {
      parent: way.place.id,
      weatherRegion: null,
      defaultName: `${way.place.name} (${along.label})`,
      fields: { way: way.place.id, along: along.share },
    };
  }
  const { route, fromName, toName } = way;
  const ancFrom = ancestorPlaces(ctx.world, route.from);
  const ancTo = ancestorPlaces(ctx.world, route.to);
  const toSet = new Set<PlaceId>(ancTo);
  let parent: PlaceId | null = null;
  if (ancFrom.includes(route.to)) parent = route.to;
  else if (ancTo.includes(route.from)) parent = route.from;
  else parent = ancFrom.find((id) => toSet.has(id)) ?? null;

  const fromRegion = ownRegionOf(ctx, route.from);
  const toRegion = ownRegionOf(ctx, route.to);
  const parentRegion = parent !== null ? ownRegionOf(ctx, parent) : null;
  let weatherRegion: EntityId | null = null;
  if (fromRegion !== toRegion) {
    const nearer = along.share < 0.5 ? (fromRegion ?? toRegion) : (toRegion ?? fromRegion);
    if (nearer !== null && nearer !== parentRegion) weatherRegion = nearer;
  } else if (fromRegion !== null && fromRegion !== parentRegion) {
    weatherRegion = fromRegion;
  }

  return {
    parent,
    weatherRegion,
    defaultName: `${fromName}–${toName} road (${along.label})`,
    fields: {
      way: route.id,
      way_from: route.from,
      way_to: route.to,
      along: along.share,
      ...(weatherRegion !== null ? { region: weatherRegion } : {}),
    },
  };
}

/** Allocates a fresh route id in the played world's routes. */
export function freshRouteId(world: WorldDoc, from: PlaceId, to: PlaceId, taken: Set<string>): string {
  let id = `rt_${from}_${to}`;
  if (!safeKey(id)) id = `rt_${hashParts("lre.route", from, to).slice(0, 12)}`;
  const stem = id;
  for (let n = 2; hasOwn(world.routes, id) || taken.has(id); n++) id = `${stem}_${n}`;
  taken.add(id);
  return id;
}

/** Builds draft route events joining `spotId` to both ends of `way` with proportional minutes and distances. */
export function splitWayRouteEvents(ctx: ReadContext, way: ResolvedWay, along: ParsedAlong, spotId: PlaceId): LedgerEvent[] {
  const base = baseWorld(ctx.world);
  const draft = chatDraftOf(ctx.state);
  const taken = new Set<string>();
  const scaleModes = (modes: RouteDef["modes"], factor: number): RouteDef["modes"] => {
    const out: RouteDef["modes"] = {};
    for (const [mode, leg] of Object.entries(modes) as [TravelMode, RouteLeg | undefined][]) {
      if (!leg) continue;
      out[mode] = {
        minutes: Math.max(1, Math.round(leg.minutes * factor)),
        ...(leg.distanceKm !== undefined ? { distanceKm: Math.max(0.01, Math.round(leg.distanceKm * factor * 100) / 100) } : {}),
        ...(leg.terrain !== undefined ? { terrain: leg.terrain } : {}),
      };
    }
    return out;
  };
  if (way.kind === "place") {
    // Join the spot to the road place itself if no route exists yet.
    const exists = Object.values(ctx.world.routes).some(
      (r) => (r.from === spotId && r.to === way.place.id) || (r.to === spotId && r.from === way.place.id),
    );
    if (exists) return [];
    const id = freshRouteId(ctx.world, way.place.id, spotId, taken);
    const value: RouteDef = { id, from: way.place.id, to: spotId, modes: { walk: { minutes: 1 }, road: { minutes: 1 } }, bidirectional: true };
    return [draftEvent(base, draft, { collection: "routes", id, value: value as unknown as JsonObject })];
  }
  const { route } = way;
  const events: LedgerEvent[] = [];
  const hasBetween = (a: PlaceId, b: PlaceId): boolean =>
    Object.values(ctx.world.routes).some((r) => (r.from === a && r.to === b) || (r.from === b && r.to === a));
  if (route.from !== spotId && !hasBetween(route.from, spotId)) {
    const id = freshRouteId(ctx.world, route.from, spotId, taken);
    const value: RouteDef = { id, from: route.from, to: spotId, modes: scaleModes(route.modes, along.share), bidirectional: route.bidirectional };
    events.push(draftEvent(base, draft, { collection: "routes", id, value: value as unknown as JsonObject }));
  }
  if (route.to !== spotId && !hasBetween(spotId, route.to)) {
    const id = freshRouteId(ctx.world, spotId, route.to, taken);
    const value: RouteDef = { id, from: spotId, to: route.to, modes: scaleModes(route.modes, 1 - along.share), bidirectional: route.bidirectional };
    events.push(draftEvent(base, draft, { collection: "routes", id, value: value as unknown as JsonObject }));
  }
  return events;
}
