// The places as an area of the store (plan §6.2, §7.1, §8.2, Appendix B "Places"): what a place's record keeps of its own, its base, is a
// change of the area, `place.<op>`, folded along the path with the engine's, so a swipe or a delete takes a turn's base off with the
// turn, a branch has those of the turns it shares, and one is undone by the area's own reverse. A base is the Author's words for what a
// place is and looks like, kept with the revision of each lore entry it was drawn against, as a character's base is. The rest of the
// record is read from where it already lives: the entries bound to the place, the facts about it, its grid, its ways, the beats of the
// story. Code folds and compares revisions; it never judges what a base says.

import type { JsonObject, JsonValue } from "../shared/json";
import { isRecord } from "../shared/json";
import type { AreaChange, AreaOp, AreaOutcome, AreaPart, Source, StoreArea, StoreState } from "../store";

/** The area's name: its operations are `place.<op>`. */
export const PLACE_AREA_ID = "place";

/** The operations of the area, by their names in the changes. */
export const PLACE_OPS = {
  /** A place's base written whole: `{ place, text, drawn }`, `drawn` the revision of each bound entry it was drawn against, by entry id. */
  base: "place.base",
  /** Entries bound to a place made in play, each with the aspect of the place it defines: `{ place, sources: [{ entry, aspect }] }`; an entry already bound is bound again with the aspect it now has. */
  source: "place.source",
  /** A Promise mark on a world record (`4.01-means.md` §4.10, tasks 4.68 & 4.69): `{ ref, id, name, what, for?, settled, owed, at?, merge?, clear? }`. */
  promise: "place.promise",
  /** What undoes one: `{ place?, ref?, base?, sources?, promise? }` puts each part named back as it stood: the base, sources, or promise, or null for none. */
  restore: "place.restore",
} as const;

/** One version of a base as the area keeps it: the turn that wrote it (and its number on the path), who, from where, its words, and what it was drawn against. */
export interface BaseVersionDoc {
  turn: string;
  n: number;
  by: string | null;
  source: Source | null;
  text: string;
  /** The revision of each bound entry the words were drawn against, by entry id. */
  drawn: Record<string, string>;
}

/** A place's base as the slice keeps it: its words as they now stand (the last version) and every version on the path, oldest first. */
export interface BaseDoc extends BaseVersionDoc {
  place: string;
  versions: BaseVersionDoc[];
}

/** An entry bound to a place when play made it, as the slice keeps it: the entry, the aspect it defines, and the turn and writer that bound it. */
export interface SourceDoc {
  entry: string;
  aspect: string;
  turn: string;
  n: number;
  by: string | null;
}

/** What a Promise mark holds on a record of the world (`4.01-means.md` §4.10, tasks 4.68 & 4.69). */
export interface PromiseMark {
  /** Tree ref of the promised record (`place:<id>` or `entity:<id>`). */
  ref: string;
  /** Record id (without prefix). */
  id: string;
  /** Display name as settled. */
  name: string;
  /** What kind of record it is (`place`, `room`, `spot`, `venue`, `person`, `thing`, `vehicle`, etc.). */
  what: string;
  /** The beat or table it was made for, when given. */
  for?: string;
  /** What is already settled of it. */
  settled: string[];
  /** What of the engine's standard is still owed. */
  owed: string[];
  /** Turn id that first promised it. */
  turn: string;
  /** Turn number (depth + 1) when first promised. */
  n: number;
  /** Who promised it. */
  by: string | null;
  /** Story clock minute when first promised, when known. */
  at?: number;
}

/** What a promise change sends (`place.promise`). */
export interface PromiseValue {
  ref: string;
  id: string;
  name: string;
  what: string;
  for?: string;
  settled: string[];
  owed: string[];
  at?: number;
  merge?: boolean;
  clear?: boolean;
}

/** The area's slice of the folded state. */
export interface PlaceSlice {
  /** The bases written in play, by place id. */
  bases: Record<string, BaseDoc>;
  /** The entries bound to places made in play, by place id: they go with the turn that made the place. */
  sources: Record<string, SourceDoc[]>;
  /** Outstanding Promises on world records, keyed by tree ref (`place:<id>` or `entity:<id>`). Optional so earlier snapshots read cleanly with no fold bump. */
  promises?: Record<string, PromiseMark>;
}

export function emptyPlaceSlice(): PlaceSlice {
  return { bases: {}, sources: {} };
}

/** The slice as the area holds it. */
function asSlice(slice: Readonly<JsonObject>): PlaceSlice {
  return slice as unknown as PlaceSlice;
}

function json(slice: PlaceSlice): JsonObject {
  return slice as unknown as JsonObject;
}

/** A base's change as it is sent: `{ place, text, drawn }`. */
export interface BaseValue {
  place: string;
  text: string;
  drawn: Record<string, string>;
}

function readsAsBase(value: JsonValue): string | null {
  if (!isRecord(value)) return "a base is an object";
  if (typeof value.place !== "string" || value.place === "") return "a base names its place by id";
  if (typeof value.text !== "string" || value.text.trim() === "") return "a base holds its words";
  if (!isRecord(value.drawn) || !Object.values(value.drawn).every((v) => typeof v === "string")) return "a base holds the revision of each entry it was drawn against, by entry id";
  return null;
}

const BASE: AreaOp = {
  check: readsAsBase,
  apply(slice, change: AreaChange): AreaOutcome {
    const s = asSlice(slice);
    const v = change.value as unknown as BaseValue;
    const version: BaseVersionDoc = { turn: change.turn, n: change.n, by: change.by, source: change.source, text: v.text, drawn: { ...v.drawn } };
    const before = Object.hasOwn(s.bases, v.place) ? s.bases[v.place] : undefined;
    const doc: BaseDoc = { ...version, place: v.place, versions: [...(before?.versions ?? []), version] };
    return { slice: json({ ...s, bases: { ...s.bases, [v.place]: doc } }) };
  },
  touches(value): readonly AreaPart[] {
    return [{ ref: `place:${(value as unknown as BaseValue).place}`, part: "base" }];
  },
  undo(value, before) {
    const v = value as unknown as BaseValue;
    const was = Object.hasOwn(asSlice(before).bases, v.place) ? asSlice(before).bases[v.place] : null;
    return [{ op: "restore", value: { place: v.place, base: was as unknown as JsonValue } }];
  },
};

/** What a source change sends: the place, and each entry with the aspect it defines. */
export interface SourceValue {
  place: string;
  sources: { entry: string; aspect: string }[];
}

const SOURCE: AreaOp = {
  check(value) {
    if (!isRecord(value) || typeof value.place !== "string" || value.place === "") return "a source change names its place by id";
    if (!Array.isArray(value.sources) || value.sources.length === 0) return "a source change holds the entries bound, each with its aspect";
    return value.sources.every((s) => isRecord(s) && typeof s.entry === "string" && s.entry !== "" && typeof s.aspect === "string") ? null : "each source is an entry id and the aspect it defines";
  },
  apply(slice, change: AreaChange): AreaOutcome {
    const s = asSlice(slice);
    const v = change.value as unknown as SourceValue;
    const held = Object.hasOwn(s.sources, v.place) ? (s.sources[v.place] ?? []) : [];
    const next = [...held];
    for (const b of v.sources) {
      const doc: SourceDoc = { entry: b.entry, aspect: b.aspect, turn: change.turn, n: change.n, by: change.by };
      const at = next.findIndex((d) => d.entry === b.entry);
      if (at < 0) next.push(doc);
      else next[at] = doc;
    }
    return { slice: json({ ...s, sources: { ...s.sources, [v.place]: next } }) };
  },
  touches(value): readonly AreaPart[] {
    return [{ ref: `place:${(value as unknown as SourceValue).place}`, part: "sources" }];
  },
  undo(value, before) {
    const v = value as unknown as SourceValue;
    const was = Object.hasOwn(asSlice(before).sources, v.place) ? (asSlice(before).sources[v.place] ?? null) : null;
    return [{ op: "restore", value: { place: v.place, sources: was as unknown as JsonValue } }];
  },
};

const PROMISE: AreaOp = {
  check(value) {
    if (!isRecord(value) || typeof value.ref !== "string" || value.ref === "") return "a promise names its record by tree ref";
    if (value.clear === true) return null;
    if (typeof value.id !== "string" || value.id === "" || typeof value.name !== "string" || value.name.trim() === "") return "a promise names its record's id and name";
    if (typeof value.what !== "string" || value.what.trim() === "") return "a promise names what kind of record it is";
    if (!Array.isArray(value.settled) || !value.settled.every((x) => typeof x === "string")) return "a promise holds settled items as text";
    if (!Array.isArray(value.owed) || !value.owed.every((x) => typeof x === "string")) return "a promise holds owed items as text";
    return null;
  },
  apply(slice, change: AreaChange): AreaOutcome {
    const s = asSlice(slice);
    const v = change.value as unknown as PromiseValue;
    const promises: Record<string, PromiseMark> = { ...(s.promises ?? {}) };
    if (v.clear === true || v.owed.length === 0) {
      delete promises[v.ref];
      return { slice: json(Object.keys(promises).length > 0 ? { ...s, promises } : { bases: s.bases, sources: s.sources }) };
    }
    const existing = Object.hasOwn(promises, v.ref) ? promises[v.ref] : undefined;
    const settled = v.merge === true && existing !== undefined ? [...new Set([...existing.settled, ...v.settled])] : [...new Set(v.settled)];
    const mark: PromiseMark = {
      ref: v.ref,
      id: v.id,
      name: v.name,
      what: v.what,
      ...(v.for !== undefined ? { for: v.for } : existing?.for !== undefined ? { for: existing.for } : {}),
      settled,
      owed: [...new Set(v.owed)],
      turn: existing?.turn ?? change.turn,
      n: existing?.n ?? change.n,
      by: existing?.by ?? change.by,
      ...(v.at !== undefined ? { at: v.at } : existing?.at !== undefined ? { at: existing.at } : {}),
    };
    promises[v.ref] = mark;
    return { slice: json({ ...s, promises }) };
  },
  touches(value): readonly AreaPart[] {
    return [{ ref: (value as unknown as PromiseValue).ref, part: "promise" }];
  },
  undo(value, before) {
    const v = value as unknown as PromiseValue;
    const held = asSlice(before).promises;
    const was = held !== undefined && Object.hasOwn(held, v.ref) ? (held[v.ref] ?? null) : null;
    return [{ op: "restore", value: { ref: v.ref, promise: was as unknown as JsonValue } }];
  },
};

const RESTORE: AreaOp = {
  check(value) {
    if (!isRecord(value)) return "a restore is an object";
    const hasPlace = typeof value.place === "string" && value.place !== "";
    const hasRef = typeof value.ref === "string" && value.ref !== "";
    if (!hasPlace && !hasRef) return "a restore names its place or ref";
    if (value.base !== undefined && value.base !== null && !isRecord(value.base)) return "a restore holds the base as it stood, or null";
    if (value.sources !== undefined && value.sources !== null && !Array.isArray(value.sources)) return "a restore holds the sources as they stood, or null";
    if (value.promise !== undefined && value.promise !== null && !isRecord(value.promise)) return "a restore holds the promise as it stood, or null";
    return value.base === undefined && value.sources === undefined && value.promise === undefined ? "a restore holds the base, sources or promise it puts back" : null;
  },
  apply(slice, change): AreaOutcome {
    const s = asSlice(slice);
    const v = change.value as unknown as { place?: string; ref?: string; base?: BaseDoc | null; sources?: SourceDoc[] | null; promise?: PromiseMark | null };
    const bases = { ...s.bases };
    const sources = { ...s.sources };
    if (v.place !== undefined) {
      if (v.base === null) delete bases[v.place];
      else if (v.base !== undefined) bases[v.place] = v.base;
      if (v.sources === null) delete sources[v.place];
      else if (v.sources !== undefined) sources[v.place] = v.sources;
    }
    let promises = s.promises !== undefined ? { ...s.promises } : undefined;
    if (v.ref !== undefined && v.promise !== undefined) {
      promises ??= {};
      if (v.promise === null) delete promises[v.ref];
      else promises[v.ref] = v.promise;
    }
    const next: PlaceSlice = promises !== undefined && Object.keys(promises).length > 0 ? { bases, sources, promises } : { bases, sources };
    return { slice: json(next) };
  },
  touches(value): readonly AreaPart[] {
    const v = value as unknown as { place?: string; ref?: string; base?: unknown; sources?: unknown; promise?: unknown };
    return [
      ...(v.place !== undefined && v.base !== undefined ? [{ ref: `place:${v.place}`, part: "base" }] : []),
      ...(v.place !== undefined && v.sources !== undefined ? [{ ref: `place:${v.place}`, part: "sources" }] : []),
      ...(v.ref !== undefined && v.promise !== undefined ? [{ ref: v.ref, part: "promise" }] : []),
    ];
  },
};

/** A place's base in a slice, or none (the place stands on the world's own words until one is written). */
export function baseOf(slice: Readonly<PlaceSlice>, place: string): BaseDoc | null {
  return Object.hasOwn(slice.bases, place) ? (slice.bases[place] ?? null) : null;
}

/** The slice of a folded state: the area's, or an empty one where the store opened without it. */
export function placeSliceOf(state: Pick<StoreState, "areas">): PlaceSlice {
  const slice = state.areas?.[PLACE_AREA_ID];
  return slice === undefined ? emptyPlaceSlice() : asSlice(slice);
}

/** The entries bound to a place made in play, in the order they were bound. */
export function sourcesOf(slice: Readonly<PlaceSlice>, place: string): SourceDoc[] {
  return Object.hasOwn(slice.sources, place) ? (slice.sources[place] ?? []) : [];
}

/** Resolves either a `PlaceSlice` or a full `StoreState` into its `PlaceSlice`. */
function sliceFrom(input: Readonly<PlaceSlice> | Pick<StoreState, "areas">): PlaceSlice {
  return "areas" in input ? placeSliceOf(input) : (input as PlaceSlice);
}

/** All outstanding Promises in a place slice or folded state, by tree ref. */
export function promisesOf(input: Readonly<PlaceSlice> | Pick<StoreState, "areas">): Record<string, PromiseMark> {
  return sliceFrom(input).promises ?? {};
}

/** All outstanding Promises sorted oldest first (by turn number, story clock, then ref). */
export function allPromises(input: Readonly<PlaceSlice> | Pick<StoreState, "areas">): PromiseMark[] {
  return Object.values(promisesOf(input)).sort(
    (a, b) => a.n - b.n || (a.at ?? 0) - (b.at ?? 0) || (a.ref < b.ref ? -1 : a.ref > b.ref ? 1 : 0),
  );
}

/** The outstanding Promise on a record by tree ref (`place:<id>` or `entity:<id>`), or null. Accepts either a `PlaceSlice` or a `StoreState`. */
export function promiseOf(input: Readonly<PlaceSlice> | Pick<StoreState, "areas">, ref: string): PromiseMark | null {
  const all = sliceFrom(input).promises;
  return all !== undefined && Object.hasOwn(all, ref) ? (all[ref] ?? null) : null;
}

/** Whether a record (`place:<id>` or `entity:<id>`) currently carries an outstanding Promise mark. */
export function isPromised(input: Readonly<PlaceSlice> | Pick<StoreState, "areas">, ref: string): boolean {
  return promiseOf(input, ref) !== null;
}

/** The `world_apply` deliver operation call string for a promised record. */
export function deliverCallFor(mark: Pick<PromiseMark, "name" | "id">): string {
  return JSON.stringify({ op: "deliver", name: mark.name });
}

const READS: NonNullable<StoreArea["reads"]> = {
  /** A place's base: `{ text, drawn, turn }`, null where none is written. */
  base(slice, args) {
    const doc = typeof args.place === "string" ? baseOf(asSlice(slice), args.place) : null;
    return doc === null ? null : { text: doc.text, drawn: doc.drawn, turn: doc.turn };
  },
  /** All outstanding Promises as an array of `PromiseMark`s (read by the store without importing `places`). */
  promises(slice) {
    return Object.values(promisesOf(asSlice(slice))) as unknown as JsonValue;
  },
  /** One outstanding Promise by tree ref (`args.ref`), or null. */
  promise(slice, args) {
    const mark = typeof args.ref === "string" ? promiseOf(asSlice(slice), args.ref) : null;
    return mark as unknown as JsonValue;
  },
};

/** The places' area, as the store opens with it. */
export const PLACE_STORE_AREA: StoreArea = {
  id: PLACE_AREA_ID,
  initial: () => json(emptyPlaceSlice()),
  ops: { base: BASE, source: SOURCE, promise: PROMISE, restore: RESTORE },
  reads: READS,
};
