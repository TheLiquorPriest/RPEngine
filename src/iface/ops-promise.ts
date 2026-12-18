// The Promise operations (`promise`, `deliver`) of `world_apply` and the `promises` read tool
// (`4.01.md` §8.2, `4.01-means.md` §4.10, task 4.69 (a)–(c), (f), (g)):
// - `promise`: marks one or several records as promised with what is settled of each; where a thing
//   has no record yet, creates its bare record (never counting places toward `placeCap`) so every
//   read finds it by name; merges settled details when already promised (`promise_added`) and
//   emits `promise_whole` when the record already meets the engine's standard.
// - `deliver`: builds a promised place, person, thing, or vehicle to the engine's standard from
//   what was settled and what the caller gives (never raising `placeCap`); places current occupants
//   on the grid and records `since` facts without moving anyone who moved on (`deliver_stood_then`);
//   finishes `begun` deliveries idempotently without duplicating records (`deliver_finished`).
// - `promises`: lists outstanding Promises oldest first, with filters (`at`, `for`, `turn`, `trial`),
//   who stands in or on each now, whether a delivery was begun, and the `deliver` call JSON.

import type { JsonObject, JsonValue } from "rp-harness/contracts";
import { readList } from "rp-harness/helpers";
import { hasOwn, isRecord } from "../shared/json";
import type { LedgerEvent } from "../shared/ledger";
import { MAP_DEFAULTS } from "../shared/map-config";
import { TRAVEL_MODES } from "../shared/maps";
import { normalizePositionalArg } from "../shared/moves";
import { type PlaceKind } from "../shared/things";
import type { MapDoc, RouteDef } from "../shared/world";
import { applyEffects } from "../engine/effects";
import { own } from "../engine/pack-kit";
import { baseWorld, placeKindFor, placeOp } from "../engine/places-in-play";
import { createRng } from "../engine/rng";
import { isGone, kindIs, placeOfEntity } from "../engine/scope";
import { isThing } from "../engine/things";
import { chatDraftOf, draftEvent } from "../engine/world-draft";
import { blockersOf, indexOf, lift, standsAt, type Square } from "../packs/space/core/grid-model";
import { deliverCallFor, PLACE_OPS, type PromiseMark, type PromiseValue } from "../places/fold";
import { PLACE_MAKE_KINDS, sourcesArg } from "../places/make";
import { namedEntries } from "../places/prepare";
import { directOccupantsOf, evaluateStandard, livePromises, standsInOrOn } from "../places/promises";
import { freshRouteId, parseAlong, resolveWay, splitWayRouteEvents, wayPlacement } from "../places/way-spot";
import { factStore } from "../store/facts";
import { readingOrOffThread } from "./fixed";
import { type Call, QUESTION, TEXT, type ToolSpec } from "./kit";
import { layForPlace } from "./map/lay";
import { beside, inZone } from "./map/moves";
import { positionEvent, whereEvent } from "./map/record";
import { layersAt, squareGiven } from "./map/words";
import { find, isUnread, notAs, notOneOf, type OpContext, type OpDef, refusedAs, textArg, type Unread, unknownFields } from "./ops";
import {
  buildStageGrid,
  findExistingSpot,
  freshPlaceId,
  nearestFreeSquare,
  parseFeatures,
  resolveStageSize,
  resolveZoneName,
} from "./ops-stage";
import { makeThing, moveTo, putOnSupport, putPerson, putThing } from "./ops-things";
import { clockText } from "./ops-time";
import { isFound, type Reading } from "./reading";
import { textOf } from "./texts";

/** Pre-resolves begun delivery refs/names for `deliver` operations in a `world_apply` call. */
export async function prepareDeliveries(
  call: Call,
  ops: readonly { def: OpDef; args: JsonObject }[],
): Promise<ReadonlySet<string> | undefined> {
  if (call.deps.begunDeliveries === undefined) return undefined;
  if (!ops.some((op) => op.def.name === "deliver")) return undefined;
  return await call.deps.begunDeliveries(call.scope.user, call.scope.chat);
}

/** Normalizes `settled` argument (string, JSON list string, or array of strings) into clean non-empty entries. */
function parseSettled(raw: JsonValue | undefined): string[] {
  const parsed = readList(raw);
  if (parsed !== undefined) {
    return parsed
      .filter((x): x is string => typeof x === "string")
      .map((s) => s.trim())
      .filter((s) => s !== "");
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    return trimmed === "" ? [] : [trimmed];
  }
  return [];
}

/** A fresh id for a bare entity created by `promise`. */
function freshEntityId(o: OpContext, base: string): string {
  const slug =
    base
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 40) || "promised";
  const taken = (id: string): boolean => own(o.draft.w.state.entities, id) !== undefined || own(o.draft.w.ctx.world.places, id) !== undefined;
  if (!taken(slug)) return slug;
  for (let i = 2; ; i++) if (!taken(`${slug}_${i}`)) return `${slug}_${i}`;
}

/** Resolves a human kind string (`person`, `thing`, `vehicle`, or concrete kind id) to a concrete world kind id. */
function resolveEntityKind(o: OpContext, said: string): string {
  const { doc, registry } = o.reading;
  const direct = own(doc.kinds, said) ?? registry.kinds.get(said);
  if (direct !== undefined) return said;
  const lower = said.trim().toLowerCase();
  const allKinds = [...new Set([...Object.keys(doc.kinds), ...registry.kinds.keys()])];
  if (lower === "person" || lower === "character" || lower === "npc") {
    if (allKinds.includes("character")) return "character";
    const match = allKinds.find((k) => kindIs(registry, doc, k, "person"));
    if (match !== undefined) return match;
  }
  if (lower === "thing" || lower === "item" || lower === "object") {
    if (allKinds.includes("item")) return "item";
    const match = allKinds.find((k) => kindIs(registry, doc, k, "item"));
    if (match !== undefined) return match;
  }
  if (lower === "vehicle") {
    if (allKinds.includes("vehicle")) return "vehicle";
    const match = allKinds.find((k) => kindIs(registry, doc, k, "vehicle"));
    if (match !== undefined) return match;
  }
  return allKinds.includes("item") ? "item" : (allKinds[0] ?? "item");
}

/** Looks up an existing record by name/id/ref across places and entities, respecting kind hint when provided. */
function findExistingRecord(
  reading: Reading,
  name: string,
  kindHint: string | undefined,
  parentId: string | null,
  o: OpContext,
): { ref: string; id: string; name: string; what: string; isPlace: boolean } | null {
  const isPlaceHint = kindHint === undefined || PLACE_MAKE_KINDS.includes(kindHint.toLowerCase());
  const isEntityHint = kindHint !== undefined && !PLACE_MAKE_KINDS.includes(kindHint.toLowerCase());

  if (isPlaceHint) {
    if (parentId !== null) {
      const under = findExistingSpot(o, name, parentId, kindHint);
      if (under !== null) return { ref: `place:${under.id}`, id: under.id, name: under.name, what: kindHint ?? "place", isPlace: true };
    }
    const directPlace = reading.find(name, "place");
    if (isFound(directPlace)) {
      return { ref: directPlace.ref, id: directPlace.id, name: directPlace.name, what: kindHint ?? "place", isPlace: true };
    }
  }

  if (isEntityHint || kindHint === undefined) {
    const directEntity = reading.find(name, "entity");
    if (isFound(directEntity)) {
      const e = own(reading.state.world.entities, directEntity.id);
      if (e !== undefined && !isGone(reading.state.world, directEntity.id)) {
        return { ref: directEntity.ref, id: directEntity.id, name: e.name, what: e.kind, isPlace: false };
      }
    }
  }

  return null;
}

/** Looks up a target for `deliver` across places, entities, and outstanding Promises. */
function findDeliverTarget(
  o: OpContext,
  said: string,
): { ref: string; id: string; name: string; isPlace: boolean; isVehicle: boolean } | null {
  const reading = o.draft.reading();
  const w = o.draft.w;
  const trimmed = said.trim();
  const lower = trimmed.toLowerCase();

  // Direct ref
  if (trimmed.startsWith("place:")) {
    const id = trimmed.slice("place:".length);
    const p = own(w.ctx.world.places, id);
    if (p !== undefined) return { ref: trimmed, id, name: p.name, isPlace: true, isVehicle: false };
  }
  if (trimmed.startsWith("entity:")) {
    const id = trimmed.slice("entity:".length);
    const e = own(w.state.entities, id);
    if (e !== undefined && !isGone(w.state, id)) {
      return { ref: trimmed, id, name: e.name, isPlace: false, isVehicle: kindIs(w.ctx.registry, w.ctx.world, e.kind, "vehicle") };
    }
  }

  // Exact/near match among outstanding promises first (handles bare records immediately)
  for (const m of livePromises(reading.state, w.ctx)) {
    if (m.ref.toLowerCase() === lower || m.id.toLowerCase() === lower || m.name.toLowerCase() === lower) {
      if (m.ref.startsWith("place:")) {
        const p = own(w.ctx.world.places, m.id);
        return { ref: m.ref, id: m.id, name: p?.name ?? m.name, isPlace: true, isVehicle: false };
      }
      const e = own(w.state.entities, m.id);
      const isVehicle = e !== undefined && kindIs(w.ctx.registry, w.ctx.world, e.kind, "vehicle");
      return { ref: m.ref, id: m.id, name: e?.name ?? m.name, isPlace: false, isVehicle };
    }
  }

  // Place lookup
  const asPlace = reading.find(trimmed, "place");
  if (isFound(asPlace)) {
    return { ref: asPlace.ref, id: asPlace.id, name: asPlace.name, isPlace: true, isVehicle: false };
  }

  // Entity lookup
  const asEntity = reading.find(trimmed, "entity");
  if (isFound(asEntity)) {
    const e = own(w.state.entities, asEntity.id);
    if (e !== undefined && !isGone(w.state, asEntity.id)) {
      return { ref: asEntity.ref, id: asEntity.id, name: e.name, isPlace: false, isVehicle: kindIs(w.ctx.registry, w.ctx.world, e.kind, "vehicle") };
    }
  }

  return null;
}

/** Collects near names across places and entities for `deliver_not_promised`. */
function nearNamesForDeliver(o: OpContext, said: string): string {
  const reading = o.draft.reading();
  const p = reading.find(said, "place");
  const e = reading.find(said, "entity");
  const near = [
    ...(!isFound(p) ? p.near : []),
    ...(!isFound(e) ? e.near : []),
  ]
    .slice(0, o.call.settings.nearMatches)
    .map((x) => `${x.name} [${x.id}]`);
  return near.join(", ");
}

/** Records or clears a Promise mark in both the draft inputs and the draft's in-memory overlay. */
function writePromiseMark(
  o: OpContext,
  ref: string,
  value: PromiseValue,
  existing: PromiseMark | null,
): void {
  if (o.call.deps.env.areas?.of(PLACE_OPS.promise) === undefined) return;
  o.draft.recordStoreOp(o.n, o.op, "engine", o.prov, { op: PLACE_OPS.promise, value: value as unknown as JsonValue });
  if (value.clear === true || value.owed.length === 0) {
    o.draft.setPromiseMark(ref, null);
    return;
  }
  const mergedSettled =
    value.merge === true && existing !== null
      ? [...new Set([...existing.settled, ...value.settled])]
      : [...new Set(value.settled)];
  o.draft.setPromiseMark(ref, {
    ref,
    id: value.id,
    name: value.name,
    what: value.what,
    ...(value.for !== undefined ? { for: value.for } : existing?.for !== undefined ? { for: existing.for } : {}),
    settled: mergedSettled,
    owed: [...new Set(value.owed)],
    turn: existing?.turn ?? o.draft.base.turn?.id ?? "",
    n: existing?.n ?? (o.draft.base.turn !== null ? o.draft.base.turn.depth + 1 : 0),
    by: existing?.by ?? o.call.agent.definition,
    ...(value.at !== undefined ? { at: value.at } : existing?.at !== undefined ? { at: existing.at } : {}),
  });
}

// ---------------------------------------------------------------- promise op

export const PROMISE_OP: OpDef = {
  name: "promise",
  lane: "engine",
  needs: [],
  takes: ["things", "for", "name", "kind", "in", "at", "way", "along", "settled", "sources", "near"],
  example: {
    op: "promise",
    for: "b-04",
    things: [
      {
        name: "the tollhouse at Kessel ford",
        kind: "place",
        way: "The Far Road",
        along: 0.7,
        settled: "A stone tollhouse, shut since the bridge went up.",
      },
    ],
    source: { from: "author" },
  },
  run(o) {
    const w = o.draft.w;
    const from = w.events.length;
    const topFor = textArg(o.args, "for");
    const rawThings = o.args.things;
    let items: JsonObject[];
    if (Array.isArray(rawThings)) {
      if (rawThings.length === 0) return { line: "needs", fields: { n: o.n, op: o.op, fields: ["things"] } };
      for (const item of rawThings) {
        if (!isRecord(item)) return notAs(o, "things", item ?? null, "object");
      }
      items = rawThings as JsonObject[];
    } else if (rawThings !== undefined && rawThings !== null) {
      return notAs(o, "things", rawThings, "list");
    } else if (typeof o.args.name === "string" && o.args.name.trim() !== "") {
      items = [o.args];
    } else {
      return { line: "needs_any", fields: { n: o.n, op: o.op, fields: ["things", "name"] } };
    }

    const config = o.call.deps.mapSettings ?? MAP_DEFAULTS;
    const results: JsonObject[] = [];
    const madeIds: string[] = [];

    for (const item of items) {
      const name = textArg(item, "name");
      if (name === undefined) return { line: "needs", fields: { n: o.n, op: o.op, fields: ["things.name"] } };
      const kindSaid = textArg(item, "kind");
      const waySaid = textArg(item, "way");
      const inField = item.in !== undefined && item.in !== null ? "in" : item.at !== undefined && item.at !== null ? "at" : null;
      const inSaid = inField !== null ? textArg(item, inField) : undefined;
      const forLabel = textArg(item, "for") ?? topFor;
      const givenSettled = parseSettled(item.settled);

      const curRead = o.draft.reading();
      let parentId: string | null = null;
      let whereLabel: string | undefined;
      let wayFields: JsonObject = {};

      if (waySaid !== undefined) {
        const resolvedWay = resolveWay(w.ctx.world, waySaid);
        if (resolvedWay === null) {
          const routes = Object.values(w.ctx.world.routes)
            .slice(0, o.call.settings.nearMatches)
            .map((r) => `${own(w.ctx.world.places, r.from)?.name ?? r.from}–${own(w.ctx.world.places, r.to)?.name ?? r.to} [${r.id}]`);
          return { line: "unknown", fields: { n: o.n, op: o.op, ...unknownFields(o.call.lines, "way", "place", waySaid, routes) } };
        }
        const along = parseAlong(w.ctx.world, resolvedWay, item.along);
        if (along === null) return notAs(o, "along", item.along ?? null, "number");
        const placed = wayPlacement(w.ctx, resolvedWay, along);
        parentId = placed.parent;
        wayFields = placed.fields;
        whereLabel = `${resolvedWay.label}${along.label ? ` at ${along.label}` : ""}`;
      } else if (inSaid !== undefined) {
        const foundPlace = curRead.find(inSaid, "place");
        if (isFound(foundPlace)) {
          parentId = foundPlace.id;
          whereLabel = foundPlace.name;
        } else {
          // If `in` names something not yet in the world, keep it in settled and do not fail a promise.
          whereLabel = inSaid;
        }
      }

      const existingRecord = findExistingRecord(curRead, name, kindSaid, parentId, o);
      let ref: string;
      let id: string;
      let recordName: string;
      let what: string;
      let made = false;

      if (existingRecord !== null) {
        ref = existingRecord.ref;
        id = existingRecord.id;
        recordName = existingRecord.name;
        what = kindSaid ?? existingRecord.what;
      } else {
        const isPlace = kindSaid === undefined || PLACE_MAKE_KINDS.includes(kindSaid.toLowerCase()) || waySaid !== undefined;
        if (isPlace) {
          const placeKind = kindSaid !== undefined && PLACE_MAKE_KINDS.includes(kindSaid.toLowerCase())
            ? kindSaid.toLowerCase()
            : parentId !== null
              ? placeKindFor(w.ctx.world, parentId, name)
              : "place";
          what = placeKind;
          recordName = name;
          if (placeKind === "place" || parentId === null) {
            id = freshPlaceId(o, name);
            const value: JsonObject = {
              id,
              name,
              ...(parentId !== null ? { parent: parentId } : {}),
              fields: { ...wayFields },
            };
            const bad = o.draft.applyAll([draftEvent(baseWorld(w.ctx.world), chatDraftOf(w.state), { collection: "places", id, value })]);
            if (bad) return refusedAs(o, bad, "name", "place");
          } else {
            const out = placeOp(
              w.ctx,
              { do: "make", name, parent: parentId, as: placeKind as PlaceKind, why: "" },
              { by: o.call.agent.definition, salt: o.draft.seed(o.n), advise: false, uncounted: true },
            );
            if ("code" in out) return refusedAs(o, out, "name", "place");
            const events =
              Object.keys(wayFields).length === 0
                ? out.events
                : out.events.map((e): LedgerEvent =>
                    "data" in e && isRecord(e.data.def)
                      ? { ...e, data: { ...e.data, def: { ...e.data.def, fields: { ...wayFields, ...(isRecord(e.data.def.fields) ? e.data.def.fields : {}) } } } }
                      : e,
                  );
            const bad = o.draft.applyAll(events);
            if (bad) return refusedAs(o, bad, "name", "place");
            id = out.made!;
          }
          ref = `place:${id}`;
          made = true;
          madeIds.push(id);
        } else {
          const entityKind = resolveEntityKind(o, kindSaid);
          what = kindSaid;
          recordName = name;
          const isItem = kindIs(o.reading.registry, o.reading.doc, entityKind, "item");
          if (isItem) {
            const created = makeThing(o, {
              do: "make",
              name,
              why: "",
              ...(parentId !== null ? { at: { place: parentId } } : {}),
            });
            if (isUnread(created)) return created;
            id = created!;
          } else {
            id = freshEntityId(o, name);
            const spawnArgs: Record<string, JsonValue> = {
              id,
              kind: entityKind,
              name,
              fields: {},
              ...(parentId !== null ? { place: parentId } : {}),
            };
            const out = applyEffects(o.reading.registry, w, [{ type: "spawn", args: spawnArgs }], {
              bindings: {},
              rng: createRng(o.draft.seed(o.n)),
              literal: true,
              asGiven: true,
            });
            const failed = out.rejected[0];
            if (failed) return refusedAs(o, failed.rejection, "kind", "entity");
          }
          ref = `entity:${id}`;
          made = true;
          madeIds.push(id);
        }
      }

      const settled: string[] = [
        ...givenSettled,
        ...(givenSettled.length === 0 && whereLabel !== undefined ? [waySaid !== undefined ? `on ${whereLabel}` : `in ${whereLabel}`] : []),
      ];

      const existingMark = o.draft.promiseOf(ref);
      const combinedSettled = existingMark !== null ? [...new Set([...existingMark.settled, ...settled])] : [...new Set(settled)];
      const draftState = { ...o.reading.state, world: w.state };
      const owed = evaluateStandard(draftState, w.ctx, ref, { config, settled: combinedSettled });

      if (owed.length === 0) {
        o.reply.line("promise_whole", { n: o.n, name: recordName, id });
        results.push({ ref, id, name: recordName, what, whole: true });
        continue;
      }

      if (existingMark !== null) {
        const added = settled.filter((s) => !existingMark.settled.includes(s));
        writePromiseMark(
          o,
          ref,
          {
            ref,
            id,
            name: recordName,
            what: existingMark.what,
            ...(forLabel !== undefined ? { for: forLabel } : {}),
            settled,
            owed,
            at: w.state.clock,
            merge: true,
          },
          existingMark,
        );
        o.reply.line("promise_added", {
          n: o.n,
          name: recordName,
          id,
          added: added.length > 0 ? textOf(added) : textOf(settled.length > 0 ? settled : existingMark.settled),
        });
        results.push({ ref, id, name: recordName, what: existingMark.what, added, owed });
      } else {
        writePromiseMark(
          o,
          ref,
          {
            ref,
            id,
            name: recordName,
            what,
            ...(forLabel !== undefined ? { for: forLabel } : {}),
            settled,
            owed,
            at: w.state.clock,
            merge: true,
          },
          null,
        );
        o.reply.line("promised", {
          n: o.n,
          name: recordName,
          id,
          what,
          ...(forLabel !== undefined ? { for: forLabel } : {}),
          made,
          ...(whereLabel !== undefined ? { where: whereLabel } : {}),
          ...(settled.length > 0 ? { settled: settled.join("; ") } : {}),
          owed: textOf(owed),
        });
        results.push({ ref, id, name: recordName, what, made, settled, owed, ...(forLabel !== undefined ? { for: forLabel } : {}) });
      }
    }

    if (w.events.length > from) {
      o.draft.record(o.n, o.op, "engine", o.prov, from, madeIds.length === 1 ? { made: madeIds[0] } : {});
    }
    o.after(() => ({ promised: results }));
    return undefined;
  },
};

// ---------------------------------------------------------------- deliver op

/** Formats a human-readable position snippet from a `present` entry for `since` facts when someone has moved on. */
function presentWherePhrase(entry: JsonObject): string {
  const sq = entry.square !== undefined ? squareGiven(entry.square) : null;
  if (sq !== null) return `at (${sq[0]},${sq[1]})`;
  if (typeof entry.zone === "string" && entry.zone.trim() !== "") return `in ${entry.zone.trim()}`;
  if (typeof entry.beside === "string" && entry.beside.trim() !== "") return `beside ${entry.beside.trim()}`;
  if (typeof entry.on === "string" && entry.on.trim() !== "") return `on ${entry.on.trim()}`;
  return "there";
}

export const DELIVER_OP: OpDef = {
  name: "deliver",
  lane: "engine",
  needs: ["name"],
  takes: [
    "name",
    "size",
    "ways",
    "features",
    "present",
    "sources",
    "base",
    "description",
    "fields",
    "in",
    "at",
    "on",
    "way",
    "along",
    "square",
    "beside",
    "zone",
    "owner",
    "type",
    "class",
    "organization",
    "group",
    "business",
    "beat",
    "for",
    "hour",
    "why",
  ],
  example: {
    op: "deliver",
    name: "the tollhouse at Kessel ford",
    size: [8, 6],
    ways: [{ to: "The Far Road" }],
    features: [{ name: "toll bar", square: [4, 1] }, { name: "stove", square: [7, 5] }],
    source: { from: "lore", entry: "e-58" },
  },
  run(o) {
    const w = o.draft.w;
    const from = w.events.length;
    const nameSaid = textArg(o.args, "name");
    if (nameSaid === undefined) return { line: "needs", fields: { n: o.n, op: o.op, fields: ["name"] } };

    const target = findDeliverTarget(o, nameSaid);
    if (target === null) {
      const near = nearNamesForDeliver(o, nameSaid);
      o.reply.line("deliver_not_promised", { n: o.n, name: nameSaid, unknown: true, ...(near !== "" ? { near } : {}) });
      o.after(() => ({ delivered: false, reason: "unknown", name: nameSaid }));
      return undefined;
    }

    const existingPromise = o.draft.promiseOf(target.ref);
    if (existingPromise === null) {
      o.reply.line("deliver_not_promised", { n: o.n, name: target.name, whole: true });
      o.after(() => ({ delivered: false, reason: "whole", ref: target.ref, name: target.name }));
      return undefined;
    }

    const config = o.call.deps.mapSettings ?? MAP_DEFAULTS;
    const begunSet = o.call.begunDeliveries;
    const wasBegun =
      begunSet !== undefined &&
      (begunSet.has(target.ref) || begunSet.has(target.id) || begunSet.has(target.name));

    const built: string[] = [];
    const unkept: string[] = [];

    if (target.isPlace) {
      const spotId = target.id;
      const spotName = target.name;
      const size = resolveStageSize(o, o.args.size);
      if (isUnread(size)) return size;
      const sources = sourcesArg(o);
      if (isUnread(sources)) return sources;
      const words = textArg(o.args, "base") ?? textArg(o.args, "description");
      const givenFields = o.args.fields;
      if (givenFields !== undefined && givenFields !== null && !isRecord(givenFields)) return notAs(o, "fields", givenFields, "fields");

      // 1. Optional parent (`in` / `at`) or extra fields update (never raising `placeCap`).
      const currentDef = own(w.ctx.world.places, spotId);
      const inField = o.args.in !== undefined && o.args.in !== null ? "in" : o.args.at !== undefined && o.args.at !== null ? "at" : null;
      let parentId: string | null = currentDef?.parent ?? null;
      let inName: string | undefined = parentId !== null ? (own(w.ctx.world.places, parentId)?.name ?? parentId) : undefined;
      if (inField !== null) {
        const saidIn = textArg(o.args, inField);
        if (saidIn !== undefined) {
          const foundIn = o.draft.reading().find(saidIn, "place");
          if (isFound(foundIn)) {
            parentId = foundIn.id;
            inName = foundIn.name;
          } else {
            unkept.push(`parent place ${saidIn}`);
          }
        }
      }
      if (currentDef !== undefined && (parentId !== (currentDef.parent ?? null) || isRecord(givenFields))) {
        const nextFields: JsonObject = { ...currentDef.fields, ...(isRecord(givenFields) ? givenFields : {}) };
        delete nextFields.description;
        const nextVal: JsonObject = {
          id: spotId,
          name: spotName,
          ...(parentId !== null ? { parent: parentId } : {}),
          fields: nextFields,
        };
        const bad = o.draft.applyAll([draftEvent(baseWorld(w.ctx.world), chatDraftOf(w.state), { collection: "places", id: spotId, value: nextVal })]);
        if (bad) return refusedAs(o, bad, inField ?? "fields", "place");
      }

      // 2. Way connection when `way` is given or stored on the bare place's fields.
      const waySaid = textArg(o.args, "way") ?? (typeof currentDef?.fields.way === "string" ? currentDef.fields.way : undefined);
      const alongRaw = o.args.along !== undefined ? o.args.along : currentDef?.fields.along;
      if (waySaid !== undefined) {
        const resolvedWay = resolveWay(w.ctx.world, waySaid);
        if (resolvedWay !== null) {
          const along = parseAlong(w.ctx.world, resolvedWay, alongRaw);
          if (along !== null) {
            const split = splitWayRouteEvents(w.ctx, resolvedWay, along, spotId);
            if (split.length > 0) {
              const bad = o.draft.applyAll(split);
              if (bad) return refusedAs(o, bad, "way", "place");
              built.push(`way along ${resolvedWay.label}`);
            }
          }
        } else if (o.args.way !== undefined) {
          unkept.push(`way ${waySaid}`);
        }
      }

      // 3. Lay grid when `size` is given (reusing existing grid cleanly if resuming a begun delivery without `size`).
      const features = parseFeatures(o.args.features);
      let zoneAliases = new Map<string, string>();
      let laidMapId: string | undefined;
      if (size !== undefined) {
        const [width, height] = size;
        const gridBuilt = buildStageGrid(width, height, features);
        zoneAliases = gridBuilt.zoneAliases;
        const laid = layForPlace(
          o.reading.doc,
          w.state,
          spotId,
          { rows: gridBuilt.rows, ...(Object.keys(gridBuilt.legend).length > 0 ? { legend: gridBuilt.legend } : {}) },
          config,
        );
        if (laid.changes.length > 0) {
          for (const c of laid.changes) {
            const ev = c.value as unknown as LedgerEvent;
            const bad = c.standing === "assumed" && c.source === "default" ? o.draft.fillWith([ev]) : o.draft.applyAll([ev]);
            if (bad) return { line: "not_applicable", fields: { n: o.n, op: o.op, code: bad.code } };
          }
          laidMapId = laid.map;
          built.push(`a ${width}x${height} grid`);
          if (gridBuilt.names.length > 0) built.push(`fixtures (${gridBuilt.names.join(", ")})`);
        }
      } else if (features.length > 0) {
        // Record feature facts on the place when features are given without re-laying the grid.
        for (const f of features) {
          o.draft.recordStoreOp(
            o.n,
            o.op,
            "engine",
            o.prov,
            factStore.change({
              about: target.ref,
              key: `feature_${f.name.toLowerCase().replace(/\s+/g, "_")}`,
              value: f.name,
              part: "feature",
            }),
          );
        }
        built.push(`fixtures (${features.map((f) => f.name).join(", ")})`);
      }

      // 4. Ways (`ways`), idempotent against existing routes.
      const waysGiven = Array.isArray(o.args.ways) ? o.args.ways : undefined;
      if (waysGiven !== undefined) {
        const takenRoutes = new Set<string>();
        const addedWays: string[] = [];
        for (const rawWay of waysGiven) {
          if (!isRecord(rawWay) || typeof rawWay.to !== "string" || rawWay.to.trim() === "") continue;
          const toSaid = rawWay.to.trim();
          // If `to` names a route rather than a place (e.g. "The Far Road"), resolve it as a way!
          const asWay = resolveWay(w.ctx.world, toSaid);
          if (asWay !== null && asWay.kind === "route") {
            const along = parseAlong(w.ctx.world, asWay, alongRaw ?? 0.5);
            if (along !== null) {
              const split = splitWayRouteEvents(w.ctx, asWay, along, spotId);
              if (split.length > 0) {
                const bad = o.draft.applyAll(split);
                if (bad) return refusedAs(o, bad, "ways", "place");
                addedWays.push(asWay.label);
              }
            }
            continue;
          }
          const dest = o.draft.reading().find(toSaid, "place");
          if (!isFound(dest)) {
            unkept.push(`way to ${toSaid}`);
            continue;
          }
          if (dest.id === spotId) continue;
          const exists = Object.values(w.ctx.world.routes).some(
            (r) => (r.from === spotId && r.to === dest.id) || (r.to === spotId && r.from === dest.id),
          );
          if (!exists) {
            const mode =
              typeof rawWay.mode === "string" && (TRAVEL_MODES as readonly string[]).includes(rawWay.mode)
                ? (rawWay.mode as keyof RouteDef["modes"])
                : "walk";
            const minutes = typeof rawWay.minutes === "number" && Number.isFinite(rawWay.minutes) && rawWay.minutes > 0 ? rawWay.minutes : 5;
            const km = typeof rawWay.km === "number" && Number.isFinite(rawWay.km) && rawWay.km > 0 ? rawWay.km : undefined;
            const oneWay = rawWay.one_way === true;
            const rid = freshRouteId(w.ctx.world, spotId, dest.id, takenRoutes);
            const route: RouteDef = {
              id: rid,
              from: spotId,
              to: dest.id,
              modes: { [mode]: { minutes, ...(km !== undefined ? { distanceKm: km } : {}) } },
              bidirectional: !oneWay,
            };
            const bad = o.draft.applyAll([draftEvent(baseWorld(w.ctx.world), chatDraftOf(w.state), { collection: "routes", id: rid, value: route as unknown as JsonObject })]);
            if (bad) return refusedAs(o, bad, "ways", "place");
            addedWays.push(dest.name);
          }
        }
        if (addedWays.length > 0) built.push(`ways to ${addedWays.join(", ")}`);
      }

      // 5. Put on parent's world map if parent has one (idempotent).
      if (parentId !== null) {
        const parentMapEntry = Object.entries(w.ctx.world.maps).find(([, m]) => m.scope === parentId);
        if (parentMapEntry !== undefined) {
          const [mapId, parentMap] = parentMapEntry;
          const places = parentMap.places ?? [];
          const existingEntry = places.find((p) => p.id === spotId);
          if (existingEntry !== undefined && laidMapId !== undefined && existingEntry.opens !== laidMapId) {
            const nextMap: MapDoc = { ...parentMap, places: places.map((p) => (p.id === spotId ? { ...p, opens: laidMapId } : p)) };
            o.draft.applyAll([draftEvent(baseWorld(w.ctx.world), chatDraftOf(w.state), { collection: "maps", id: mapId, value: nextMap as unknown as JsonObject })]);
          } else if (existingEntry === undefined && parentMap.layout === undefined) {
            const nextMap: MapDoc = { ...parentMap, places: [...places, { id: spotId, name: spotName, ...(laidMapId !== undefined ? { opens: laidMapId } : {}) }] };
            const bad = o.draft.applyAll([draftEvent(baseWorld(w.ctx.world), chatDraftOf(w.state), { collection: "maps", id: mapId, value: nextMap as unknown as JsonObject })]);
            if (!bad) built.push(`its pin on ${inName ?? parentId}'s map`);
          }
        }
      }

      // 6. Who stood where (§4.10): place current occupants on the grid; never move anyone who moved on — record `since` facts instead!
      const beatKey = textArg(o.args, "beat") ?? textArg(o.args, "for") ?? existingPromise.for;
      const recordedBeatHour = beatKey !== undefined ? o.call.beatHours?.get(beatKey) : undefined;
      const hourText =
        textArg(o.args, "hour") ??
        (typeof recordedBeatHour === "string" && recordedBeatHour.trim() !== "" ? recordedBeatHour : undefined) ??
        clockText(o, existingPromise.at ?? w.state.clock);

      const presentRaw = Array.isArray(o.args.present) ? o.args.present : [];
      const movedOnNames: string[] = [];
      const placedNow: string[] = [];
      const placedIds = new Set<string>();

      const placeOccupantOnGrid = (eid: string, ename: string, entry: JsonObject): Unread | undefined => {
        const onSaid = typeof entry.on === "string" && entry.on.trim() !== "" ? entry.on.trim() : undefined;
        if (onSaid !== undefined) {
          const support = o.draft.reading().find(onSaid, "thing");
          if (isFound(support)) {
            const failed = isThing(w.ctx, eid) ? putThing(o, eid, { on: support.id }, "") : putOnSupport(o, eid, support.id);
            if (failed) return failed;
            placedNow.push(`${ename} on ${support.name}`);
            placedIds.add(eid);
            return undefined;
          }
        }
        const layers = layersAt(o.reading.registry, o.reading.doc, w.state, spotId, config);
        if (layers === null) {
          const z = typeof entry.zone === "string" && entry.zone.trim() !== "" ? entry.zone.trim() : undefined;
          const b = typeof entry.beside === "string" && entry.beside.trim() !== "" ? entry.beside.trim() : undefined;
          if (z !== undefined || b !== undefined) {
            o.draft.applyAll([whereEvent(eid, { ...(z ? { zone: z } : {}), ...(b ? { words: `beside ${b}` } : {}) }) as unknown as LedgerEvent]);
          }
          placedIds.add(eid);
          return undefined;
        }
        const { drawn, moving } = layers;
        const others = lift(moving, eid);
        const prev = moving.pieces[eid]?.at ?? null;
        let targetSq: Square | null = null;
        if (entry.square !== undefined && entry.square !== null) {
          const req = squareGiven(entry.square);
          if (req !== null) {
            const idx = indexOf(drawn, req);
            if (idx !== null && !blockersOf(drawn, others).way.has(idx)) targetSq = req;
            else targetSq = nearestFreeSquare(drawn, others, req);
          }
        } else if (typeof entry.beside === "string" && entry.beside.trim() !== "") {
          const other = o.draft.reading().find(entry.beside.trim(), "entity");
          if (isFound(other) && standsAt(others, other.id) !== null) {
            targetSq = beside(drawn, others, other.id) ?? beside(drawn, others, other.id, true);
          }
          if (targetSq === null) targetSq = nearestFreeSquare(drawn, others);
        } else if (typeof entry.zone === "string" && entry.zone.trim() !== "") {
          const zName = resolveZoneName(drawn, entry.zone.trim(), zoneAliases);
          if (zName !== null) targetSq = inZone(drawn, others, zName) ?? inZone(drawn, others, zName, true);
          if (targetSq === null) {
            o.draft.applyAll([whereEvent(eid, { zone: entry.zone.trim() }) as unknown as LedgerEvent]);
            targetSq = nearestFreeSquare(drawn, others);
          }
        } else {
          targetSq = prev ?? nearestFreeSquare(drawn, others);
        }
        if (targetSq !== null && (prev === null || prev[0] !== targetSq[0] || prev[1] !== targetSq[1])) {
          const bad = o.draft.applyAll([positionEvent(drawn, eid, targetSq, prev) as unknown as LedgerEvent]);
          if (bad) return { line: "not_applicable", fields: { n: o.n, op: o.op, code: bad.code } };
        }
        if (targetSq !== null) placedNow.push(`${ename} at (${targetSq[0]},${targetSq[1]})`);
        placedIds.add(eid);
        return undefined;
      };

      for (const rawItem of presentRaw) {
        const entry: JsonObject =
          typeof rawItem === "string" ? { who: rawItem } : isRecord(rawItem) ? normalizePositionalArg("world_apply", "deliver", rawItem) : {};
        const said =
          typeof entry.who === "string" && entry.who.trim() !== ""
            ? entry.who.trim()
            : typeof entry.what === "string" && entry.what.trim() !== ""
              ? entry.what.trim()
              : "";
        if (said === "") continue;
        const found = o.draft.reading().find(said, "entity");
        if (!isFound(found)) {
          unkept.push(`present ${said}`);
          continue;
        }
        const eid = found.id;
        const ename = own(w.state.entities, eid)?.name ?? found.name;
        const curPlace = placeOfEntity(w.state, eid);
        if (curPlace !== null && curPlace !== spotId) {
          // Has moved on since: NEVER move them; record where they stood then as a `since` fact with the beat's hour!
          const wherePhrase = presentWherePhrase(entry);
          o.draft.recordStoreOp(
            o.n,
            o.op,
            "engine",
            o.prov,
            factStore.change({
              about: target.ref,
              key: `stood_${eid}`,
              value: `${ename} stood ${wherePhrase} at ${hourText}`,
              part: "since",
              ...(beatKey !== undefined ? { beat: beatKey } : {}),
            }),
          );
          movedOnNames.push(ename);
          continue;
        }
        if (curPlace === null) {
          const failed = moveTo(o, eid, spotId);
          if (failed) return failed;
        }
        const err = placeOccupantOnGrid(eid, ename, entry);
        if (err) return err;
      }

      // Put any other current occupants already in `spotId` onto the grid if it exists.
      const postLayers = layersAt(o.reading.registry, o.reading.doc, w.state, spotId, config);
      if (postLayers !== null) {
        const currentOccupants = directOccupantsOf({ ...o.reading.state, world: w.state }, spotId);
        for (const eid of currentOccupants) {
          if (placedIds.has(eid)) continue;
          const onSq = postLayers.moving.pieces[eid]?.at !== undefined;
          if (onSq) continue;
          const ename = own(w.state.entities, eid)?.name ?? eid;
          const err = placeOccupantOnGrid(eid, ename, {});
          if (err) return err;
        }
      }

      if (placedNow.length > 0) built.push(`positions (${placedNow.join(", ")})`);
      if (movedOnNames.length > 0) {
        o.reply.line("deliver_stood_then", {
          n: o.n,
          who: textOf(movedOnNames),
          one: movedOnNames.length === 1,
          name: spotName,
          hour: hourText,
        });
      }

      // 7. Record engine events, sources, and base.
      if (w.events.length > from) o.draft.record(o.n, o.op, "engine", o.prov, from);
      const named = namedEntries(o.call);
      if (sources !== undefined && sources.length > 0) {
        o.draft.recordStoreOp(o.n, o.op, "engine", o.prov, { op: PLACE_OPS.source, value: { place: spotId, sources } as unknown as JsonValue });
        built.push("its sources");
      }
      if (words !== undefined) {
        const drawn: Record<string, string> = {};
        for (const s of sources ?? []) {
          const rev = named.get(s.entry);
          if (rev !== undefined && rev !== null) drawn[s.entry] = rev;
        }
        o.draft.recordStoreOp(o.n, o.op, "engine", o.prov, { op: PLACE_OPS.base, value: { place: spotId, text: words, drawn } });
        built.push("its base");
      }
    } else {
      // Delivering a person, thing, or vehicle.
      const eid = target.id;
      const entity = own(w.state.entities, eid);
      if (entity === undefined) {
        o.reply.line("deliver_not_promised", { n: o.n, name: nameSaid, unknown: true });
        return undefined;
      }
      const isPerson = kindIs(w.ctx.registry, w.ctx.world, entity.kind, "person");
      const levels = w.state.realism.levels;

      // Apply fields + description + type + class
      const givenFields = o.args.fields;
      if (givenFields !== undefined && givenFields !== null && !isRecord(givenFields)) return notAs(o, "fields", givenFields, "fields");
      const fieldUpdates: Record<string, JsonValue> = { ...(isRecord(givenFields) ? givenFields : {}) };
      const desc = textArg(o.args, "description") ?? textArg(o.args, "base");
      if (desc !== undefined) fieldUpdates.description = desc;
      const typeSaid = textArg(o.args, "type");
      if (typeSaid !== undefined) fieldUpdates.type = typeSaid;
      const classSaid = textArg(o.args, "class");
      if (classSaid !== undefined) fieldUpdates.class = classSaid;

      // Owner
      const ownerSaid = textArg(o.args, "owner");
      if (ownerSaid !== undefined) {
        const owner = o.draft.reading().find(ownerSaid, "entity");
        if (isFound(owner)) {
          fieldUpdates.owner = owner.id;
          built.push(`owner (${owner.name})`);
        } else {
          unkept.push(`owner ${ownerSaid}`);
        }
      }

      if (Object.keys(fieldUpdates).length > 0) {
        const bad = o.draft.applyAll(
          Object.entries(fieldUpdates).map(([field, value]): LedgerEvent => ({ type: "set", entity: eid, field, value })),
        );
        if (bad) return refusedAs(o, bad, "fields", isPerson ? "person" : "thing");
        built.push("its fields");
      }

      // Location (`at`, `in`, `on`)
      const onSaid = textArg(o.args, "on");
      const inSaid = textArg(o.args, "in");
      const atSaid = textArg(o.args, "at");
      if (onSaid !== undefined) {
        const support = o.draft.reading().find(onSaid, "thing");
        if (isFound(support)) {
          const failed = isThing(w.ctx, eid) ? putThing(o, eid, { on: support.id }, "") : putOnSupport(o, eid, support.id);
          if (failed) return failed;
          built.push(`on ${support.name}`);
        } else {
          unkept.push(`on ${onSaid}`);
        }
      } else if (inSaid !== undefined) {
        const holder = o.draft.reading().find(inSaid, "point");
        if (isFound(holder)) {
          const failed = holder.ref.startsWith("place:")
            ? moveTo(o, eid, holder.id)
            : isThing(w.ctx, eid)
              ? putThing(o, eid, { in: holder.id }, "")
              : putPerson(o, eid, holder.id, false);
          if (failed) return failed;
          built.push(`in ${holder.name}`);
        } else {
          unkept.push(`in ${inSaid}`);
        }
      } else if (atSaid !== undefined) {
        const place = o.draft.reading().find(atSaid, "place");
        if (isFound(place)) {
          const failed = moveTo(o, eid, place.id);
          if (failed) return failed;
          built.push(`at ${place.name}`);
        } else {
          unkept.push(`at ${atSaid}`);
        }
      }

      // Organization / business / group membership for a person
      const orgSaid = textArg(o.args, "organization") ?? textArg(o.args, "group") ?? textArg(o.args, "business");
      if (isPerson && orgSaid !== undefined) {
        const org = o.draft.reading().find(orgSaid, "entity");
        if (isFound(org)) {
          const alreadyRel = own(w.state.entities, eid)?.relations.some((r) => r.to === org.id) === true;
          if (!alreadyRel) {
            const bad = o.draft.applyAll([{ type: "link", from: eid, rel: "member_of", to: org.id }]);
            if (bad) unkept.push(`place in ${org.name}`);
            else built.push(`place in ${org.name}`);
          }
        } else {
          unkept.push(`place in ${orgSaid}`);
        }
      }

      // Materialize detail (`fill_in_detail`) for active domains!
      if (isPerson) {
        if (levels.money > 0 && o.reading.registry.materializers.has("money")) {
          const beforeFill = w.events.length;
          const bad = o.draft.fill(o.n, eid, "money");
          if (!bad && w.events.length > beforeFill) built.push("their money");
        }
        if (levels.gear > 0 && o.reading.registry.materializers.has("gear")) {
          const beforeFill = w.events.length;
          const bad = o.draft.fill(o.n, eid, "gear");
          if (!bad && w.events.length > beforeFill) built.push("what they carry");
        }
      } else if (target.isVehicle) {
        if (levels.vehicles > 0 && o.reading.registry.materializers.has("vehicles")) {
          const beforeFill = w.events.length;
          const bad = o.draft.fill(o.n, eid, "vehicles");
          if (!bad && w.events.length > beforeFill) built.push("its vehicle details");
        }
        // Optional vehicle interior grid
        const size = resolveStageSize(o, o.args.size);
        if (isUnread(size)) return size;
        if (size !== undefined) {
          const features = parseFeatures(o.args.features);
          const gridBuilt = buildStageGrid(size[0], size[1], features);
          const laid = layForPlace(
            o.reading.doc,
            w.state,
            eid,
            { rows: gridBuilt.rows, ...(Object.keys(gridBuilt.legend).length > 0 ? { legend: gridBuilt.legend } : {}) },
            config,
          );
          if (laid.changes.length > 0) {
            for (const c of laid.changes) {
              const ev = c.value as unknown as LedgerEvent;
              const bad = c.standing === "assumed" && c.source === "default" ? o.draft.fillWith([ev]) : o.draft.applyAll([ev]);
              if (bad) return { line: "not_applicable", fields: { n: o.n, op: o.op, code: bad.code } };
            }
            built.push(`its ${size[0]}x${size[1]} interior grid`);
          }
        }
      }

      if (w.events.length > from) o.draft.record(o.n, o.op, "engine", o.prov, from);
    }

    // Re-evaluate engine's standard after delivery work!
    const draftState = { ...o.reading.state, world: w.state };
    const remainingOwed = evaluateStandard(draftState, w.ctx, target.ref, {
      config,
      settled: existingPromise.settled,
    });

    if (unkept.length > 0) {
      o.reply.line("deliver_unkept", { n: o.n, name: target.name, unkept: textOf(unkept) });
    }

    const totalOwed = [...new Set([...remainingOwed, ...unkept])];
    const builtText = built.length > 0 ? textOf(built) : "what was owed";

    if (totalOwed.length === 0) {
      writePromiseMark(
        o,
        target.ref,
        {
          ref: target.ref,
          id: target.id,
          name: target.name,
          what: existingPromise.what,
          settled: existingPromise.settled,
          owed: [],
          clear: true,
        },
        existingPromise,
      );
      if (wasBegun) {
        o.reply.line("deliver_finished", { n: o.n, name: target.name });
        o.draft.finishedDeliveries.push(target.ref, target.id, target.name);
      }
      o.reply.line("delivered", { n: o.n, name: target.name, id: target.id, built: builtText });
      o.after(() => ({
        delivered: {
          ref: target.ref,
          id: target.id,
          name: target.name,
          complete: true,
          built,
          ...(wasBegun ? { finishedBegun: true } : {}),
        },
      }));
    } else {
      writePromiseMark(
        o,
        target.ref,
        {
          ref: target.ref,
          id: target.id,
          name: target.name,
          what: existingPromise.what,
          ...(existingPromise.for !== undefined ? { for: existingPromise.for } : {}),
          settled: existingPromise.settled,
          owed: totalOwed,
          merge: true,
        },
        existingPromise,
      );
      o.reply.line("delivered_partly", {
        n: o.n,
        name: target.name,
        id: target.id,
        built: builtText,
        owed: textOf(totalOwed),
      });
      o.after(() => ({
        delivered: {
          ref: target.ref,
          id: target.id,
          name: target.name,
          complete: false,
          built,
          owed: totalOwed,
          ...(unkept.length > 0 ? { unkept } : {}),
        },
      }));
    }
    return undefined;
  },
};

// ---------------------------------------------------------------- promises read tool

export const PROMISES: ToolSpec = {
  name: "promises",
  family: "state",
  tier: "read",
  replay: "safe",
  properties: { at: TEXT, for: TEXT, turn: { anyOf: [TEXT, { type: "integer", minimum: 1 }] }, trial: TEXT, ...QUESTION },
  required: [],
  example: {},
  async run(args, call) {
    const reply = call.reply();
    const trial = typeof args.trial === "string" && args.trial.trim() !== "" ? args.trial.trim() : undefined;
    const reading = await readingOrOffThread(trial !== undefined ? { ...call, trial } : call, reply);
    if (reading === null) return reply;

    const view = reading.view();
    let list = livePromises(reading.state, reading.ctx);

    let whereLabel: string | undefined;
    if (typeof args.at === "string" && args.at.trim() !== "") {
      const found = reading.find(args.at.trim(), "point");
      if (!isFound(found)) {
        const near = found.near.slice(0, call.settings.nearMatches).map((x) => `${x.name} [${x.id}]`);
        return reply.line("unknown", unknownFields(call.lines, "at", "point", args.at.trim(), near)).fail();
      }
      whereLabel = found.name;
      const inScope = (ref: string): boolean => {
        if (ref === found.ref) return true;
        for (let up = view.parentOf(ref); up !== null; up = view.parentOf(up)) {
          if (up === found.ref) return true;
        }
        return false;
      };
      list = list.filter((m) => inScope(m.ref));
    }

    if (typeof args.for === "string" && args.for.trim() !== "") {
      const wantFor = args.for.trim().toLowerCase();
      list = list.filter((m) => m.for?.toLowerCase() === wantFor);
    }

    if (args.turn !== undefined && args.turn !== null && args.turn !== "") {
      const rawTurn = String(args.turn).trim();
      if (rawTurn.toLowerCase() === "this") {
        const curTurn = reading.turn?.id ?? null;
        list = curTurn === null ? [] : list.filter((m) => m.turn === curTurn);
      } else if (/^\d+$/.test(rawTurn)) {
        const n = Number(rawTurn);
        list = list.filter((m) => m.n === n);
      } else {
        list = list.filter((m) => m.turn === rawTurn);
      }
    }

    const begunSet =
      call.begunDeliveries ??
      (call.deps.begunDeliveries !== undefined ? await call.deps.begunDeliveries(call.scope.user, call.scope.chat) : undefined);

    const currentTurnN = reading.turn !== null ? reading.turn.depth + 1 : null;

    if (list.length === 0) {
      reply.line("promises_none", whereLabel !== undefined ? { where: whereLabel } : {});
      return reply.data({ promises: [] });
    }

    reply.line("promises_head", {
      count: list.length,
      one: list.length === 1,
      ...(whereLabel !== undefined ? { where: whereLabel } : {}),
    });

    const dataItems: JsonObject[] = [];
    for (const m of list) {
      const turnsAgo = currentTurnN !== null && m.n > 0 ? Math.max(0, currentTurnN - m.n) : 0;
      const stands = standsInOrOn(reading.state, reading.ctx, m.ref);
      const begun = begunSet !== undefined && (begunSet.has(m.ref) || begunSet.has(m.id) || begunSet.has(m.name));
      const deliverCall = deliverCallFor(m);
      const settledText = m.settled.join("; ");
      const owedText = textOf(m.owed);
      const standsText = stands.slice(0, 10).join(", ");
      reply.line("promises_item", {
        name: m.name,
        id: m.id,
        what: m.what,
        ...(m.for !== undefined ? { for: m.for } : {}),
        turn: m.n,
        ...(turnsAgo > 0 ? { turns: turnsAgo, one: turnsAgo === 1 } : {}),
        ...(settledText !== "" ? { settled: settledText } : {}),
        owed: owedText,
        ...(standsText !== "" ? { stands: standsText } : {}),
        ...(begun ? { begun: true } : {}),
        call: deliverCall,
      });
      dataItems.push({
        ref: m.ref,
        id: m.id,
        name: m.name,
        what: m.what,
        ...(m.for !== undefined ? { for: m.for } : {}),
        turn: m.turn,
        n: m.n,
        turnsAgo,
        settled: m.settled,
        owed: m.owed,
        stands,
        begun,
        call: deliverCall,
      });
    }

    return reply.data({ promises: dataItems });
  },
};
