// The `stage` operation of `world_apply` (`4.01.md` §8.2, `4.01-means.md` §4.9, task 4.68 (b)–(d), (f)):
// builds a moment's place whole in one call — making or reusing the place (inside another place, on a
// way at `along`, or the inside of a vehicle), laying its grid with fixtures and zones, joining it by
// ways, placing it on its parent's map where one exists, putting everyone and everything given as
// `present` onto squares (only when staging for the hour the clock stands at), recording the beat or
// table spot on the turn ledger, and recording a fold-backed Promise mark for any part of the engine's
// standard not given. A place built by `stage` is never counted toward `placeCap`, and `stage` never
// refuses for want of detail.

import type { JsonObject, JsonValue } from "rp-harness/contracts";
import { hasOwn, isRecord } from "../shared/json";
import type { LedgerEvent } from "../shared/ledger";
import { MAP_DEFAULTS } from "../shared/map-config";
import { TRAVEL_MODES } from "../shared/maps";
import { normalizePositionalArg } from "../shared/moves";
import { PLACE_KINDS, type PlaceKind } from "../shared/things";
import type { MapCellDef, MapDoc, RouteDef } from "../shared/world";
import { calendarOf, placeOffset } from "../engine/calendar";
import { own } from "../engine/pack-kit";
import { baseWorld, findPlaces, madeOf, placeKindFor, placeOp } from "../engine/places-in-play";
import { kindIs, placeOfEntity } from "../engine/scope";
import { shownClock } from "../engine/time";
import { isThing } from "../engine/things";
import { chatDraftOf, draftEvent } from "../engine/world-draft";
import { blockersOf, indexOf, lift, squareAt, standsAt, type Drawn, type Moving, type Square } from "../packs/space/core/grid-model";
import { MAP_SIDE_MAX } from "../packs/space/core/grid-play";
import { allPromises, PLACE_OPS, type PromiseValue } from "../places/fold";
import { evaluateStandard } from "../places/promises";
import { PLACE_MAKE_KINDS, sourcesArg } from "../places/make";
import { namedEntries } from "../places/prepare";
import { freshRouteId, parseAlong, resolveWay, splitWayRouteEvents, wayPlacement } from "../places/way-spot";
import { parseSpotGridSize, WORLD_STATE_DEFAULTS } from "../store/world-state";
import type { Call } from "./kit";
import { layForPlace, plainRows } from "./map/lay";
import { beside, inZone } from "./map/moves";
import { positionEvent, whereEvent } from "./map/record";
import { layersAt, squareGiven } from "./map/words";
import { find, isUnread, notAs, notOneOf, type OpContext, type OpDef, protectedByBuildFurther, refusedAs, textArg, type Unread, unknownFields } from "./ops";
import { moveTo, putOnSupport, putPerson, putThing } from "./ops-things";
import { timeFrom } from "./ops-time";
import { isFound, type Reading } from "./reading";
import { textOf } from "./texts";

/** Pre-resolves recorded beat hours for any `stage` or `deliver` operations in `ops` that name a `beat` (or inherit one from a Promise's `for`). */
export async function prepareStage(call: Call, ops: readonly { def: OpDef; args: JsonObject }[]): Promise<Map<string, string | null> | undefined> {
  if (call.deps.beatHour === undefined || call.scope.turn === undefined) return undefined;
  const beats = new Set<string>();
  let hasDeliver = false;
  for (const op of ops) {
    if ((op.def.name === "stage" || op.def.name === "deliver") && typeof op.args.beat === "string" && op.args.beat.trim() !== "") {
      beats.add(op.args.beat.trim());
    }
    if (op.def.name === "deliver") {
      hasDeliver = true;
      if (typeof op.args.for === "string" && op.args.for.trim() !== "") beats.add(op.args.for.trim());
    }
  }
  if (hasDeliver) {
    try {
      const state = (await call.deps.store.stateFor(call.scope.turn, call.agent.job ?? null)).state;
      for (const m of allPromises(state)) {
        if (m.for !== undefined && m.for.trim() !== "") beats.add(m.for.trim());
      }
    } catch {
      // Ignore if turn state is unavailable yet.
    }
  }
  if (beats.size === 0) return undefined;
  const out = new Map<string, string | null>();
  const scope = { ...call.scope, turn: call.scope.turn };
  for (const beat of beats) {
    out.set(beat, await call.deps.beatHour(scope, beat));
  }
  return out;
}

/** Parses a beat hour string into world clock minutes; null when unreadable. */
export function parseBeatHour(reading: Reading, said: string): number | null {
  const direct = timeFrom(reading, reading.state.world, said);
  if (direct !== null) return direct;
  const world = reading.world;
  const place = placeOfEntity(reading.state.world, world.pov);
  return shownClock(calendarOf(world), said, (at) => placeOffset(world, at, place));
}

/** A fresh id for a top-level place created by `stage` or `promise`. */
export function freshPlaceId(o: OpContext, base: string): string {
  const slug =
    base
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 40) || "staged";
  const taken = (id: string): boolean => own(o.draft.w.state.entities, id) !== undefined || own(o.draft.w.ctx.world.places, id) !== undefined;
  if (!taken(slug)) return slug;
  for (let i = 2; ; i++) if (!taken(`${slug}_${i}`)) return `${slug}_${i}`;
}

/** Resolves `size` on `stage` / `deliver`: `[width, height]`, `"small"`, `"medium"`, `"large"`, or `"WxH"`. */
export function resolveStageSize(o: OpContext, raw: JsonValue | undefined): [number, number] | Unread | undefined {
  if (raw === undefined || raw === null) return undefined;
  const ws = { ...WORLD_STATE_DEFAULTS, ...(o.call.deps.worldState ?? {}) };
  if (typeof raw === "string") {
    const key = raw.trim().toLowerCase();
    if (key === "small") return parseSpotGridSize(ws.spotSmall, [8, 6]);
    if (key === "medium") return parseSpotGridSize(ws.spotMedium, [12, 8]);
    if (key === "large") return parseSpotGridSize(ws.spotLarge, [20, 14]);
    const m = /^(\d+)\s*[x×]\s*(\d+)$/i.exec(key);
    if (m) {
      const w = Number(m[1]);
      const h = Number(m[2]);
      if (Number.isInteger(w) && w >= 1 && w <= MAP_SIDE_MAX && Number.isInteger(h) && h >= 1 && h <= MAP_SIDE_MAX) return [w, h];
    }
    return notAs(o, "size", raw, "size");
  }
  if (Array.isArray(raw) && raw.length === 2 && raw.every((n) => typeof n === "number" && Number.isInteger(n) && n >= 1 && n <= MAP_SIDE_MAX)) {
    return [raw[0] as number, raw[1] as number];
  }
  return notAs(o, "size", raw, "size");
}

export interface StageFeature {
  name: string;
  square?: Square;
  zone?: string;
  zoneSquares?: Square[];
  size?: [number, number];
  blocks?: boolean;
}

export function parseFeatures(raw: JsonValue | undefined): StageFeature[] {
  if (!Array.isArray(raw)) return [];
  const out: StageFeature[] = [];
  for (const item of raw) {
    if (typeof item === "string" && item.trim() !== "") {
      out.push({ name: item.trim() });
      continue;
    }
    if (!isRecord(item)) continue;
    const name = typeof item.name === "string" ? item.name.trim() : "";
    if (name === "") continue;
    const sq = item.square !== undefined ? squareGiven(item.square) : null;
    const zone = typeof item.zone === "string" && item.zone.trim() !== "" ? item.zone.trim() : undefined;
    const zoneSquares = Array.isArray(item.zone)
      ? item.zone.flatMap((entry) => {
          const parsed = squareGiven(entry);
          return parsed !== null ? [parsed] : [];
        })
      : undefined;
    let size: [number, number] | undefined;
    if (Array.isArray(item.size) && item.size.length === 2 && item.size.every((n) => typeof n === "number" && Number.isInteger(n) && n >= 1)) {
      size = [item.size[0] as number, item.size[1] as number];
    } else if (typeof item.size === "number" && Number.isInteger(item.size) && item.size >= 1) {
      size = [item.size, 1];
    }
    const blocks = typeof item.blocks === "boolean" ? item.blocks : undefined;
    out.push({
      name,
      ...(sq ? { square: sq } : {}),
      ...(zone !== undefined ? { zone } : {}),
      ...(zoneSquares !== undefined && zoneSquares.length > 0 ? { zoneSquares } : {}),
      ...(size ? { size } : {}),
      ...(blocks !== undefined ? { blocks } : {}),
    });
  }
  return out;
}

/** Builds grid rows, legend, and zone alias map for a staged or delivered place/vehicle with optional fixtures/zones. */
export function buildStageGrid(
  width: number,
  height: number,
  features: readonly StageFeature[],
): { rows: string[]; legend: Record<string, MapCellDef>; zoneAliases: Map<string, string>; names: string[] } {
  const doors: Square[] = width >= 3 && height >= 3 ? [[Math.max(2, Math.ceil(width / 2)), height]] : [];
  const grid = plainRows(width, height, doors).map((row) => [...row]);
  const legend: Record<string, MapCellDef> = {};
  const zoneAliases = new Map<string, string>();
  const names: string[] = [];
  const symbols = [..."abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"];
  let symIdx = 0;
  const nextSymbol = (): string | null => {
    while (symIdx < symbols.length) {
      const s = symbols[symIdx++]!;
      if (s !== "#" && s !== "." && s !== "+" && s !== " " && !hasOwn(legend, s)) return s;
    }
    return null;
  };
  const minC = width >= 3 ? 2 : 1;
  const maxC = width >= 3 ? width - 1 : width;
  const minR = height >= 3 ? 2 : 1;
  const maxR = height >= 3 ? height - 1 : height;
  const isFreeFloor = (c: number, r: number): boolean => grid[r - 1]?.[c - 1] === ".";
  const putCell = (c: number, r: number, sym: string): void => {
    const row = grid[r - 1];
    if (row && c >= 1 && c <= width) row[c - 1] = sym;
  };
  const pickStrip = (hint: string | undefined, count: number): Square[] => {
    const h = (hint ?? "").toLowerCase();
    const candidates: Square[] = [];
    if (h.includes("north") || h.includes("top") || h.includes("front")) {
      for (let c = minC; c <= maxC; c++) candidates.push([c, minR]);
    } else if (h.includes("south") || h.includes("bottom") || h.includes("back") || h.includes("rear")) {
      for (let c = minC; c <= maxC; c++) candidates.push([c, maxR]);
    } else if (h.includes("west") || h.includes("left") || h.includes("window")) {
      for (let r = minR; r <= maxR; r++) candidates.push([minC, r]);
    } else if (h.includes("east") || h.includes("right")) {
      for (let r = minR; r <= maxR; r++) candidates.push([maxC, r]);
    } else if (h.includes("center") || h.includes("centre") || h.includes("middle")) {
      const mc = Math.max(minC, Math.min(maxC, Math.ceil(width / 2)));
      const mr = Math.max(minR, Math.min(maxR, Math.ceil(height / 2)));
      for (let dc = -1; dc <= 1; dc++) candidates.push([Math.max(minC, Math.min(maxC, mc + dc)), mr]);
    }
    // Append all remaining interior floor squares as fallback.
    for (let r = minR; r <= maxR; r++) {
      for (let c = minC; c <= maxC; c++) candidates.push([c, r]);
    }
    const picked: Square[] = [];
    const seen = new Set<string>();
    for (const [c, r] of candidates) {
      const k = `${c},${r}`;
      if (seen.has(k) || !isFreeFloor(c, r)) continue;
      seen.add(k);
      picked.push([c, r]);
      if (picked.length >= count) break;
    }
    return picked;
  };

  for (const f of features) {
    const sym = nextSymbol();
    if (sym === null) break;
    names.push(f.name);
    if (f.square !== undefined) {
      const [fw, fh] = f.size ?? [1, 1];
      const baseC = Math.max(minC, Math.min(maxC, f.square[0]));
      const baseR = Math.max(minR, Math.min(maxR, f.square[1]));
      legend[sym] = { terrain: f.name, ...(f.blocks !== false ? { blocked: true } : {}) };
      for (let dr = 0; dr < fh; dr++) {
        for (let dc = 0; dc < fw; dc++) {
          const c = Math.max(minC, Math.min(maxC, baseC + dc));
          const r = Math.max(minR, Math.min(maxR, baseR + dr));
          putCell(c, r, sym);
        }
      }
      if (f.zone !== undefined) zoneAliases.set(f.zone.toLowerCase(), f.name);
    } else if (f.zoneSquares !== undefined && f.zoneSquares.length > 0) {
      legend[sym] = { zone: f.name };
      for (const [c, r] of f.zoneSquares) {
        putCell(Math.max(minC, Math.min(maxC, c)), Math.max(minR, Math.min(maxR, r)), sym);
      }
      zoneAliases.set(f.name.toLowerCase(), f.name);
    } else if (f.zone !== undefined) {
      const count = f.size ? f.size[0] * f.size[1] : Math.max(2, Math.min(4, Math.floor((maxC - minC + 1) / 2)));
      const cells = pickStrip(f.zone, count);
      if (cells.length > 0) {
        legend[sym] = { zone: f.name };
        for (const [c, r] of cells) putCell(c, r, sym);
        zoneAliases.set(f.name.toLowerCase(), f.name);
        zoneAliases.set(f.zone.toLowerCase(), f.name);
      }
    } else {
      const cells = pickStrip(f.name, f.size ? f.size[0] * f.size[1] : 1);
      if (cells.length > 0) {
        legend[sym] = { terrain: f.name, ...(f.blocks !== false ? { blocked: true } : {}) };
        for (const [c, r] of cells) putCell(c, r, sym);
      }
    }
  }

  return { rows: grid.map((r) => r.join("")), legend, zoneAliases, names };
}

/** Nearest free floor square on `drawn` to `target` (or to the middle when `target` is absent). */
export function nearestFreeSquare(drawn: Drawn, moving: Moving, target?: Square): Square | null {
  const blocked = blockersOf(drawn, moving).way;
  const taken = new Set<number>(blocked);
  for (const p of Object.values(moving.pieces)) {
    if (p.at) {
      const idx = indexOf(drawn, p.at);
      if (idx !== null) taken.add(idx);
    }
  }
  const ref: Square = target ?? [Math.ceil(drawn.width / 2), Math.ceil(drawn.height / 2)];
  const findBest = (skip: ReadonlySet<number>): Square | null => {
    let best: Square | null = null;
    let bestDist = Infinity;
    for (let i = 0; i < drawn.width * drawn.height; i++) {
      if (skip.has(i)) continue;
      const sq = squareAt(drawn, i);
      const d = (sq[0] - ref[0]) ** 2 + (sq[1] - ref[1]) ** 2;
      if (d < bestDist) {
        bestDist = d;
        best = sq;
      }
    }
    return best;
  };
  return findBest(taken) ?? findBest(blocked);
}

/** Resolves a zone name on `drawn` using exact match, feature aliases, or case-insensitive match. */
export function resolveZoneName(drawn: Drawn, said: string, aliases: ReadonlyMap<string, string>): string | null {
  if (hasOwn(drawn.zones, said)) return said;
  const aliased = aliases.get(said.toLowerCase());
  if (aliased !== undefined && hasOwn(drawn.zones, aliased)) return aliased;
  const folded = said.trim().toLowerCase();
  return Object.keys(drawn.zones).find((z) => z.trim().toLowerCase() === folded) ?? null;
}

/** Finds a place already standing directly under `parent` matching `name` (and `kind` when specific). */
export function findExistingSpot(o: OpContext, name: string, parent: string | null, kind: string | undefined): { id: string; name: string } | null {
  const hits = findPlaces(o.draft.w.ctx, name, parent !== null ? { parent } : {}).filter((h) => h.matched !== "head" && h.parent === parent);
  for (const h of hits) {
    if (kind === undefined || kind === "place") return { id: h.id, name: h.name };
    const def = own(o.draft.w.ctx.world.places, h.id);
    const made = madeOf(def);
    if (made === null || made.as === kind) return { id: h.id, name: h.name };
  }
  return null;
}

export const STAGE_OP: OpDef = {
  name: "stage",
  lane: "engine",
  needs: [],
  takes: ["beat", "table", "in", "at", "way", "along", "vehicle", "name", "kind", "size", "ways", "features", "present", "sources", "base", "description", "fields", "why", "near"],
  example: {
    op: "stage",
    beat: "b-03",
    in: "Thornbury",
    name: "the reeve's office",
    kind: "room",
    size: "small",
    features: [{ name: "desk", zone: "north wall" }],
    present: [{ who: "Bram", zone: "desk" }],
    source: { from: "prose", message: "m-0022" },
  },
  run(o) {
    const w = o.draft.w;
    const from = w.events.length;
    const beat = textArg(o.args, "beat");
    const table = textArg(o.args, "table");
    const forLabel = table ?? beat;
    const vehicleSaid = textArg(o.args, "vehicle");
    const waySaid = textArg(o.args, "way");
    const inField = o.args.in !== undefined && o.args.in !== null ? "in" : o.args.at !== undefined && o.args.at !== null ? "at" : null;
    const nameArg = textArg(o.args, "name");
    const kindArg = textArg(o.args, "kind");
    if (kindArg !== undefined && !PLACE_MAKE_KINDS.includes(kindArg)) return notOneOf(o, "kind", kindArg, PLACE_MAKE_KINDS);
    const size = resolveStageSize(o, o.args.size);
    if (isUnread(size)) return size;
    const sources = sourcesArg(o);
    if (isUnread(sources)) return sources;
    const words = textArg(o.args, "base") ?? textArg(o.args, "description");
    const givenFields = o.args.fields;
    if (givenFields !== undefined && givenFields !== null && !isRecord(givenFields)) return notAs(o, "fields", givenFields, "fields");

    let isVehicle = false;
    let spotId = "";
    let spotName = "";
    let made = false;
    let inName: string | undefined;
    let parentId: string | null = null;
    let wayLabel: string | undefined;
    let alongLabel: string | undefined;
    let spotKind = kindArg ?? "place";
    const waysSummary: string[] = [];
    const joinedNames: string[] = [];
    let mappedName: string | undefined;

    // 1. Resolve or create the spot (vehicle interior, spot on a way, place inside parent, or existing/top-level place).
    if (vehicleSaid !== undefined) {
      const found = find(o, "vehicle", "entity");
      if (isUnread(found)) return found;
      const entity = own(w.state.entities, found.id);
      if (!entity || !kindIs(w.ctx.registry, w.ctx.world, entity.kind, "vehicle")) {
        return { line: "not_a_vehicle", fields: { n: o.n, op: o.op, name: vehicleSaid, vehicles: "none" } };
      }
      isVehicle = true;
      spotId = found.id;
      spotName = entity.name;
      spotKind = "vehicle";
      made = false;
    } else if (waySaid !== undefined) {
      const resolvedWay = resolveWay(w.ctx.world, waySaid);
      if (resolvedWay === null) {
        const routes = Object.values(w.ctx.world.routes).slice(0, o.call.settings.nearMatches).map((r) => `${own(w.ctx.world.places, r.from)?.name ?? r.from}–${own(w.ctx.world.places, r.to)?.name ?? r.to} [${r.id}]`);
        return { line: "unknown", fields: { n: o.n, op: o.op, ...unknownFields(o.call.lines, "way", "place", waySaid, routes) } };
      }
      const along = parseAlong(w.ctx.world, resolvedWay, o.args.along);
      if (along === null) return notAs(o, "along", o.args.along ?? null, "number");
      const placed = wayPlacement(w.ctx, resolvedWay, along);
      wayLabel = resolvedWay.label;
      alongLabel = along.label;
      parentId = placed.parent;
      if (parentId !== null) inName = own(w.ctx.world.places, parentId)?.name ?? parentId;
      spotName = nameArg ?? placed.defaultName;
      spotKind = kindArg ?? "spot";

      const existing = findExistingSpot(o, spotName, parentId, kindArg);
      if (existing !== null) {
        spotId = existing.id;
        spotName = existing.name;
        made = false;
      } else {
        const fields: JsonObject = { ...placed.fields, ...(isRecord(givenFields) ? givenFields : {}) };
        delete fields.description;
        if (spotKind === "place" || parentId === null) {
          const id = freshPlaceId(o, spotName);
          const value: JsonObject = { id, name: spotName, ...(parentId !== null ? { parent: parentId } : {}), fields };
          const bad = o.draft.applyAll([draftEvent(baseWorld(w.ctx.world), chatDraftOf(w.state), { collection: "places", id, value })]);
          if (bad) return refusedAs(o, bad, "way", "place");
          spotId = id;
          made = true;
        } else {
          const out = placeOp(w.ctx, { do: "make", name: spotName, parent: parentId, as: spotKind as PlaceKind, why: textArg(o.args, "why") ?? "" }, { by: o.call.agent.definition, salt: o.draft.seed(o.n), advise: true, uncounted: true });
          if ("code" in out) return refusedAs(o, out, "way", "place");
          const events = out.events.map((e): LedgerEvent => ("data" in e && isRecord(e.data.def) ? { ...e, data: { ...e.data, def: { ...e.data.def, fields: { ...fields, ...(isRecord(e.data.def.fields) ? e.data.def.fields : {}) } } } } : e));
          const bad = o.draft.applyAll(events);
          if (bad) return refusedAs(o, bad, "way", "place");
          spotId = out.made!;
          made = true;
        }
      }
      const split = splitWayRouteEvents(w.ctx, resolvedWay, along, spotId);
      if (split.length > 0) {
        const bad = o.draft.applyAll(split);
        if (bad) return refusedAs(o, bad, "way", "place");
        if (resolvedWay.kind === "route") {
          waysSummary.push(`${resolvedWay.fromName}`, `${resolvedWay.toName}`);
        } else {
          joinedNames.push(resolvedWay.place.name);
        }
      }
    } else {
      const within = inField !== null ? find(o, inField, "place") : undefined;
      if (isUnread(within)) return within;
      parentId = within?.id ?? null;
      inName = within?.name;
      if (nameArg === undefined) {
        if (within !== undefined) {
          spotId = within.id;
          spotName = within.name;
          made = false;
        } else {
          return { line: "needs_any", fields: { n: o.n, op: o.op, fields: ["name", "in", "way", "vehicle"] } };
        }
      } else {
        spotName = nameArg;
        spotKind = kindArg ?? (parentId !== null ? placeKindFor(w.ctx.world, parentId, spotName) : "place");
        const existing = parentId !== null
          ? findExistingSpot(o, spotName, parentId, kindArg)
          : (() => {
              const direct = o.reading.find(spotName, "place");
              return isFound(direct) ? { id: direct.id, name: direct.name } : null;
            })();
        if (existing !== null) {
          spotId = existing.id;
          spotName = existing.name;
          made = false;
        } else {
          const fields: JsonObject = { ...(isRecord(givenFields) ? givenFields : {}) };
          delete fields.description;
          if (spotKind === "place" || parentId === null) {
            const id = freshPlaceId(o, spotName);
            const value: JsonObject = { id, name: spotName, ...(parentId !== null ? { parent: parentId } : {}), fields };
            const bad = o.draft.applyAll([draftEvent(baseWorld(w.ctx.world), chatDraftOf(w.state), { collection: "places", id, value })]);
            if (bad) return refusedAs(o, bad, inField ?? "in", "place");
            spotId = id;
            made = true;
          } else {
            const out = placeOp(w.ctx, { do: "make", name: spotName, parent: parentId, as: spotKind as PlaceKind, why: textArg(o.args, "why") ?? "" }, { by: o.call.agent.definition, salt: o.draft.seed(o.n), advise: true, uncounted: true });
            if ("code" in out) return refusedAs(o, out, inField ?? "in", "place");
            const events = out.events.map((e): LedgerEvent => ("data" in e && isRecord(e.data.def) ? { ...e, data: { ...e.data, def: { ...e.data.def, fields: { ...fields, ...(isRecord(e.data.def.fields) ? e.data.def.fields : {}) } } } } : e));
            const bad = o.draft.applyAll(events);
            if (bad) return refusedAs(o, bad, inField ?? "in", "place");
            spotId = out.made!;
            made = true;
          }
        }
      }
    }

    const spotRef = isVehicle ? `entity:${spotId}` : `place:${spotId}`;
    const config = o.call.deps.mapSettings ?? MAP_DEFAULTS;
    const features = parseFeatures(o.args.features);
    let zoneAliases = new Map<string, string>();
    let featureNames: string[] = [];
    let laidMapId: string | undefined;
    let gridInfo: { width: number; height: number; scale?: string } | undefined;

    // 2. Lay grid when `size` is given.
    if (size !== undefined) {
      const [width, height] = size;
      const built = buildStageGrid(width, height, features);
      zoneAliases = built.zoneAliases;
      featureNames = built.names;
      const laid = layForPlace(o.reading.doc, w.state, spotId, { rows: built.rows, ...(Object.keys(built.legend).length > 0 ? { legend: built.legend } : {}) }, config);
      if (laid.changes.length > 0) {
        for (const c of laid.changes) {
          const ev = c.value as unknown as LedgerEvent;
          const bad = c.standing === "assumed" && c.source === "default" ? o.draft.fillWith([ev]) : o.draft.applyAll([ev]);
          if (bad) return { line: "not_applicable", fields: { n: o.n, op: o.op, code: bad.code } };
        }
        laidMapId = laid.map;
        const drawn = layersAt(o.reading.registry, o.reading.doc, w.state, spotId, config)?.drawn;
        const unit = drawn?.scale.unit === "metres" ? `${Math.round((drawn.scale.metres ?? 1.5) * 10) / 10} m` : `${Math.round((drawn?.scale.feet ?? config.laidFeet) * 10) / 10} ft`;
        gridInfo = { width, height, scale: unit };
      }
    }

    // 3. Ways (`ways`) and putting the spot on its parent's map if the parent is drawn on a map.
    const waysGiven = Array.isArray(o.args.ways) ? o.args.ways : undefined;
    if (!isVehicle && waysGiven !== undefined) {
      const takenRoutes = new Set<string>();
      for (const rawWay of waysGiven) {
        if (!isRecord(rawWay) || typeof rawWay.to !== "string" || rawWay.to.trim() === "") continue;
        const toSaid = rawWay.to.trim();
        // Skip self-link to the way itself when this is already a spot on that way.
        if (waySaid !== undefined && toSaid.toLowerCase() === waySaid.toLowerCase()) continue;
        const dest = o.draft.reading().find(toSaid, "place");
        if (!isFound(dest) || dest.id === spotId) continue;
        const exists = Object.values(w.ctx.world.routes).some(
          (r) => (r.from === spotId && r.to === dest.id) || (r.to === spotId && r.from === dest.id),
        );
        const mode = typeof rawWay.mode === "string" && (TRAVEL_MODES as readonly string[]).includes(rawWay.mode) ? (rawWay.mode as keyof RouteDef["modes"]) : "walk";
        const minutes = typeof rawWay.minutes === "number" && Number.isFinite(rawWay.minutes) && rawWay.minutes > 0 ? rawWay.minutes : 5;
        const km = typeof rawWay.km === "number" && Number.isFinite(rawWay.km) && rawWay.km > 0 ? rawWay.km : undefined;
        const oneWay = rawWay.one_way === true;
        if (!exists) {
          const rid = freshRouteId(w.ctx.world, spotId, dest.id, takenRoutes);
          const route: RouteDef = { id: rid, from: spotId, to: dest.id, modes: { [mode]: { minutes, ...(km !== undefined ? { distanceKm: km } : {}) } }, bidirectional: !oneWay };
          const bad = o.draft.applyAll([draftEvent(baseWorld(w.ctx.world), chatDraftOf(w.state), { collection: "routes", id: rid, value: route as unknown as JsonObject })]);
          if (bad) return refusedAs(o, bad, "ways", "place");
        }
        waysSummary.push(dest.name);
      }
    }

    // Put on parent's world map if parent has a map drawn for it.
    if (!isVehicle && parentId !== null) {
      const parentMapEntry = Object.entries(w.ctx.world.maps).find(([, m]) => m.scope === parentId);
      if (parentMapEntry !== undefined) {
        const [mapId, parentMap] = parentMapEntry;
        const places = parentMap.places ?? [];
        const existingEntry = places.find((p) => p.id === spotId);
        if (existingEntry !== undefined && laidMapId !== undefined && existingEntry.opens !== laidMapId) {
          const nextMap: MapDoc = { ...parentMap, places: places.map((p) => (p.id === spotId ? { ...p, opens: laidMapId } : p)) };
          const bad = o.draft.applyAll([draftEvent(baseWorld(w.ctx.world), chatDraftOf(w.state), { collection: "maps", id: mapId, value: nextMap as unknown as JsonObject })]);
          if (!bad) mappedName = inName ?? parentId;
        } else if (existingEntry === undefined && parentMap.layout === undefined) {
          const nextMap: MapDoc = { ...parentMap, places: [...places, { id: spotId, name: spotName, ...(laidMapId !== undefined ? { opens: laidMapId } : {}) }] };
          const bad = o.draft.applyAll([draftEvent(baseWorld(w.ctx.world), chatDraftOf(w.state), { collection: "maps", id: mapId, value: nextMap as unknown as JsonObject })]);
          if (!bad) mappedName = inName ?? parentId;
        }
      }
    }

    // 4. Place people and things (`present`) — only when staging for the hour the clock stands at.
    const presentRaw = Array.isArray(o.args.present) ? o.args.present : undefined;
    const presentSummary: string[] = [];
    let skippedPresent = false;
    let isLaterBeat = false;
    if (beat !== undefined && o.call.beatHours !== undefined) {
      const beatHourStr = o.call.beatHours.get(beat);
      if (typeof beatHourStr === "string" && beatHourStr.trim() !== "") {
        const beatClock = parseBeatHour(o.reading, beatHourStr);
        if (beatClock !== null && beatClock > w.state.clock) isLaterBeat = true;
      }
    }

    if (presentRaw !== undefined && presentRaw.length > 0) {
      if (isLaterBeat) {
        skippedPresent = true;
        for (const item of presentRaw) {
          const label = typeof item === "string" ? item.trim() : isRecord(item) ? String(item.who ?? item.what ?? "").trim() : "";
          if (label !== "") o.reply.line("staged_not_placed", { n: o.n, who: label, later: true });
        }
      } else {
        for (const rawItem of presentRaw) {
          const entry: JsonObject = typeof rawItem === "string" ? { who: rawItem } : isRecord(rawItem) ? normalizePositionalArg("world_apply", "stage", rawItem) : {};
          const said = typeof entry.who === "string" && entry.who.trim() !== "" ? entry.who.trim() : typeof entry.what === "string" && entry.what.trim() !== "" ? entry.what.trim() : "";
          if (said === "") continue;
          const curRead = o.draft.reading();
          const found = curRead.find(said, "entity");
          if (!isFound(found)) {
            skippedPresent = true;
            const nearNames = found.near.slice(0, o.call.settings.nearMatches).map((x) => `${x.name} [${x.id}]`).join(", ");
            o.reply.line("staged_not_placed", { n: o.n, who: said, unknown: true, ...(nearNames !== "" ? { near: nearNames } : {}) });
            continue;
          }
          const eid = found.id;
          const ename = own(w.state.entities, eid)?.name ?? found.name;
          const guarded = protectedByBuildFurther(o, eid);
          if (guarded) return guarded;

          // Move into vehicle or place as needed.
          if (isVehicle) {
            const alreadyIn = own(w.state.entities, eid)?.relations.some((r) => r.type === "in" && r.to === spotId) === true;
            if (!alreadyIn) {
              const failed = isThing(w.ctx, eid) ? putThing(o, eid, { in: spotId }, "") : putPerson(o, eid, spotId, false);
              if (failed) return failed;
            }
          } else {
            if (placeOfEntity(w.state, eid) !== spotId) {
              const failed = moveTo(o, eid, spotId);
              if (failed) return failed;
            }
          }

          // Put on support (`on`) if named.
          const onSaid = typeof entry.on === "string" && entry.on.trim() !== "" ? entry.on.trim() : undefined;
          if (onSaid !== undefined) {
            const support = o.draft.reading().find(onSaid, "thing");
            if (isFound(support)) {
              const failed = isThing(w.ctx, eid) ? putThing(o, eid, { on: support.id }, "") : putOnSupport(o, eid, support.id);
              if (failed) return failed;
              presentSummary.push(`${ename} on ${support.name}`);
              continue;
            }
          }

          // Place onto grid if the spot has one.
          const layers = layersAt(o.reading.registry, o.reading.doc, w.state, spotId, config);
          if (layers === null) {
            // Keep zone / beside words if given without a grid.
            const z = typeof entry.zone === "string" && entry.zone.trim() !== "" ? entry.zone.trim() : undefined;
            const b = typeof entry.beside === "string" && entry.beside.trim() !== "" ? entry.beside.trim() : undefined;
            if (z !== undefined || b !== undefined) {
              o.draft.applyAll([whereEvent(eid, { ...(z ? { zone: z } : {}), ...(b ? { words: `beside ${b}` } : {}) }) as unknown as LedgerEvent]);
            }
            presentSummary.push(ename);
            continue;
          }

          const { drawn, moving } = layers;
          const others = lift(moving, eid);
          const prev = moving.pieces[eid]?.at ?? null;
          let targetSq: Square | null = null;

          if (entry.square !== undefined && entry.square !== null) {
            const req = squareGiven(entry.square);
            if (req !== null) {
              const idx = indexOf(drawn, req);
              if (idx === null) {
                const free = nearestFreeSquare(drawn, others, [Math.max(1, Math.min(drawn.width, req[0])), Math.max(1, Math.min(drawn.height, req[1]))]);
                if (free) {
                  targetSq = free;
                  o.reply.line("staged_no_room", { n: o.n, who: ename, where: `(${req[0]},${req[1]})`, outside: true, at: `(${free[0]},${free[1]})` });
                }
              } else if (blockersOf(drawn, others).way.has(idx)) {
                const terrain = drawn.terrain[idx] ?? "a wall";
                const free = nearestFreeSquare(drawn, others, req);
                if (free) {
                  targetSq = free;
                  o.reply.line("staged_no_room", { n: o.n, who: ename, where: `(${req[0]},${req[1]})`, blocked: true, what: terrain, at: `(${free[0]},${free[1]})` });
                }
              } else {
                targetSq = req;
              }
            }
          } else if (typeof entry.beside === "string" && entry.beside.trim() !== "") {
            const other = o.draft.reading().find(entry.beside.trim(), "entity");
            if (isFound(other) && standsAt(others, other.id) !== null) {
              targetSq = beside(drawn, others, other.id) ?? beside(drawn, others, other.id, true);
            }
            if (targetSq === null) targetSq = nearestFreeSquare(drawn, others);
          } else if (typeof entry.zone === "string" && entry.zone.trim() !== "") {
            const zName = resolveZoneName(drawn, entry.zone.trim(), zoneAliases);
            if (zName !== null) {
              targetSq = inZone(drawn, others, zName) ?? inZone(drawn, others, zName, true);
            }
            if (targetSq === null) {
              // Keep zone label and still place on nearest free square if available.
              o.draft.applyAll([whereEvent(eid, { zone: entry.zone.trim() }) as unknown as LedgerEvent]);
              targetSq = nearestFreeSquare(drawn, others);
            }
          } else {
            targetSq = nearestFreeSquare(drawn, others);
          }

          if (targetSq !== null) {
            const bad = o.draft.applyAll([positionEvent(drawn, eid, targetSq, prev) as unknown as LedgerEvent]);
            if (bad) return { line: "not_applicable", fields: { n: o.n, op: o.op, code: bad.code } };
            presentSummary.push(`${ename} at (${targetSq[0]},${targetSq[1]})`);
          } else {
            presentSummary.push(ename);
          }
        }
      }
    }

    // 5. Record engine events from this stage operation.
    o.draft.record(o.n, o.op, "engine", o.prov, from, made ? { made: spotId } : {});

    // 6. Sources and base for non-vehicle places.
    if (!isVehicle) {
      const named = namedEntries(o.call);
      if (sources !== undefined && sources.length > 0) {
        o.draft.recordStoreOp(o.n, o.op, "engine", o.prov, { op: PLACE_OPS.source, value: { place: spotId, sources } as unknown as JsonValue });
        const gone = sources.filter((s) => named.get(s.entry) === null).map((s) => s.entry);
        if (gone.length > 0) o.draft.adviseOp(o.n, { code: "source_unknown", values: { entries: textOf(gone) } });
      }
      if (words !== undefined) {
        const drawn: Record<string, string> = {};
        for (const s of sources ?? []) {
          const rev = named.get(s.entry);
          if (rev !== undefined && rev !== null) drawn[s.entry] = rev;
        }
        o.draft.recordStoreOp(o.n, o.op, "engine", o.prov, { op: PLACE_OPS.base, value: { place: spotId, text: words, drawn } });
      }
    }

    // 7. Compute what of the engine's standard is still owed -> fold-backed Promise mark (`PLACE_OPS.promise`).
    const settled: string[] = [
      `${spotName} (${spotKind})`,
      ...(inName !== undefined ? [`in ${inName}`] : []),
      ...(wayLabel !== undefined ? [`on ${wayLabel}${alongLabel ? ` at ${alongLabel}` : ""}`] : []),
      ...(isVehicle ? [`inside ${spotName}`] : []),
      ...(words !== undefined ? [words] : []),
      ...(sources !== undefined && sources.length > 0 ? [`sources: ${sources.map((s) => s.entry).join(", ")}`] : []),
      ...(gridInfo !== undefined ? [`grid ${gridInfo.width}x${gridInfo.height}`] : []),
      ...(featureNames.length > 0 ? [`fixtures: ${featureNames.join(", ")}`] : []),
      ...(waysSummary.length > 0 ? [`ways: ${waysSummary.join(", ")}`] : []),
    ];

    const draftState = { ...o.reading.state, world: w.state };
    const expectPresent = presentRaw === undefined || presentRaw.length === 0 || skippedPresent;
    const owed = evaluateStandard(draftState, w.ctx, spotRef, { config, expectPresent, settled });

    const existingPromise = o.draft.promiseOf(spotRef);
    const hasPromiseArea = o.call.deps.env.areas?.of(PLACE_OPS.promise) !== undefined;
    if (hasPromiseArea) {
      if (owed.length > 0) {
        const value: PromiseValue = {
          ref: spotRef,
          id: spotId,
          name: spotName,
          what: spotKind,
          ...(forLabel !== undefined ? { for: forLabel } : {}),
          settled,
          owed,
          at: w.state.clock,
          merge: true,
        };
        o.draft.recordStoreOp(o.n, o.op, "engine", o.prov, { op: PLACE_OPS.promise, value: value as unknown as JsonValue });
        o.draft.setPromiseMark(spotRef, {
          ref: spotRef,
          id: spotId,
          name: spotName,
          what: spotKind,
          ...(forLabel !== undefined ? { for: forLabel } : existingPromise?.for !== undefined ? { for: existingPromise.for } : {}),
          settled: existingPromise !== null ? [...new Set([...existingPromise.settled, ...settled])] : [...new Set(settled)],
          owed: [...new Set(owed)],
          turn: existingPromise?.turn ?? o.draft.base.turn?.id ?? "",
          n: existingPromise?.n ?? (o.draft.base.turn !== null ? o.draft.base.turn.depth + 1 : 0),
          by: existingPromise?.by ?? o.call.agent.definition,
          at: existingPromise?.at ?? w.state.clock,
        });
      } else if (existingPromise !== null) {
        const clearValue: PromiseValue = {
          ref: spotRef,
          id: spotId,
          name: spotName,
          what: spotKind,
          settled,
          owed: [],
          clear: true,
        };
        o.draft.recordStoreOp(o.n, o.op, "engine", o.prov, { op: PLACE_OPS.promise, value: clearValue as unknown as JsonValue });
        o.draft.setPromiseMark(spotRef, null);
      }
    }

    // 8. Record beat/table -> spot mapping on the turn ledger after commit.
    if (beat !== undefined) o.draft.stagedSpots.push({ kind: "beat", key: beat, spot: spotRef });
    if (table !== undefined) o.draft.stagedSpots.push({ kind: "table", key: table, spot: spotRef, ...(beat !== undefined ? { beat } : {}) });

    // 9. Emit `staged` and (if anything owed) `staged_owes` lines + structured data.
    o.reply.line("staged", {
      n: o.n,
      name: spotName,
      id: spotId,
      made,
      ...(inName !== undefined && wayLabel === undefined ? { in: inName } : {}),
      ...(wayLabel !== undefined ? { on: wayLabel, ...(alongLabel !== undefined ? { at: alongLabel } : {}) } : {}),
      ...(isVehicle ? { vehicle: spotName } : {}),
      ...(forLabel !== undefined ? { for: forLabel } : {}),
      ...(gridInfo !== undefined ? { grid: gridInfo } : {}),
      ...(waysSummary.length > 0 ? { ways: waysSummary.join(", ") } : {}),
      ...(joinedNames.length > 0 ? { joined: joinedNames.join(", ") } : {}),
      ...(mappedName !== undefined ? { mapped: mappedName } : {}),
      ...(featureNames.length > 0 ? { features: featureNames.join(", ") } : {}),
      ...(presentSummary.length > 0 ? { present: presentSummary.join(", ") } : {}),
    });
    if (owed.length > 0) {
      o.reply.line("staged_owes", { n: o.n, name: spotName, owed: textOf(owed) });
    }
    o.after(() => ({
      staged: {
        id: spotId,
        ref: spotRef,
        name: spotName,
        kind: spotKind,
        made,
        ...(forLabel !== undefined ? { for: forLabel } : {}),
        ...(gridInfo !== undefined ? { grid: { width: gridInfo.width, height: gridInfo.height } } : {}),
        ...(owed.length > 0 ? { owed } : {}),
      },
    }));
    return undefined;
  },
};
