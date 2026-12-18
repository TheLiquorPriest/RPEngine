// The shippers' moves lists: each shipper (RPH, RPE) keeps one in its guidance (`guidance/moves/<shipper>.yml`), laid at the shipped
// level as `@shipped/moves/<shipper>.yml`. No agent reads them. A list says which whole shipped files an update moved to a new name
// (`moves`, each `from` and `to`), and which it split into others (`splits`, each `from` and `into`); paths are below the shipped level.
// RPE reads them for the update flow (`service.ts`): a copy of the user's that stands in place of a shipped file an update took away,
// where a list moves that file, is offered carried to the new name, at his press and never before; a split is said beside the update
// offered for his copy of the file split, never carried. A move is followed down its chain (`a` to `b`, then `b` to `c`, carries `a` to
// `c`); a loop, a `from` named twice, or a `to` the shipped level does not hold is a problem the Files page shows, and that entry is
// offered nothing. A missing list, or a missing folder of lists, is no moves. Here are the judgements, as functions of the lists' texts
// and of what the shipped level holds; `readMoves` reads them from the tree.

import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { YAML } from "bun";
import type { GuidanceKind, LayerLevel, Moved } from "rp-harness/contracts";
import { isMissing } from "../app/disk";
import type { MovedExtras } from "../shared/moves";
import { kindAt } from "./catalog";
import { diffOf, type DiffLine, linesOf } from "./defaults";
import { GLOBAL_FOLDERS, SHIPPED_FOLDER } from "./layout";
import { merge, type Merged, type MergeMarks, plainText } from "./merge";
import { treeLayers } from "./view";

/** The folder below the shipped level that holds the shippers' moves lists. */
export const MOVES_FOLDER = "moves";

/** Why an entry of a moves list is offered nothing: the list does not read, an entry is not of the list's shape, a `from` is named twice, a chain of moves comes back on itself, or the shipped level does not hold the file a move ends at. */
export type MovesProblemKind = "unread" | "malformed" | "twice" | "loop" | "missing";

/** A problem of a moves list, as the Files page shows it: the list, by its path below the shipped level; the entry's `from` (null for the list as a whole); what is wrong; and what it names (the parser's words for a list that does not read, the file a move ends at for one the shipped level does not hold). */
export interface MovesProblem {
  list: string;
  from: string | null;
  kind: MovesProblemKind;
  detail: string | null;
}

/** What the moves lists say, read together: each shipped file moved whole, by its path below the shipped level, to where its chain ends; each split, to the files its parts went to; and what of them is offered nothing, with why. */
export interface Moves {
  moved: ReadonlyMap<string, string>;
  split: ReadonlyMap<string, readonly string[]>;
  problems: readonly MovesProblem[];
}

export const NO_MOVES: Moves = { moved: new Map(), split: new Map(), problems: [] };

/** A path of a list as RPE takes it: "/" between names, no leading `./` or `/`; null for one that is no path below the shipped level (empty, or with an empty, `.` or `..` name). */
function pathOf(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const path = value.trim().replace(/^(?:\.\/|\/)+/, "");
  const names = path.split("/");
  return path === "" || names.some((n) => n === "" || n === "." || n === "..") ? null : path;
}

interface Entry {
  list: string;
  from: string;
}

/**
 * The lists read together (each by its path below the shipped level and its text, in the order given), with `holds` saying whether the
 * shipped level holds a file at a path below it.
 */
export function movesOf(lists: readonly { list: string; text: string }[], holds: (path: string) => boolean): Moves {
  const problems: MovesProblem[] = [];
  const moves: (Entry & { to: string })[] = [];
  const splits: (Entry & { into: string[] })[] = [];
  for (const { list, text } of lists) {
    let doc: unknown;
    try {
      doc = YAML.parse(text);
    } catch (error) {
      problems.push({ list, from: null, kind: "unread", detail: error instanceof Error ? error.message : String(error) });
      continue;
    }
    if (doc === null || doc === undefined) continue;
    if (typeof doc !== "object" || Array.isArray(doc)) {
      problems.push({ list, from: null, kind: "malformed", detail: null });
      continue;
    }
    const { moves: moved, splits: split } = doc as Record<string, unknown>;
    for (const [value, key] of [
      [moved, "moves"],
      [split, "splits"],
    ] as const) {
      if (value === undefined || value === null) continue;
      if (!Array.isArray(value)) {
        problems.push({ list, from: null, kind: "malformed", detail: key });
        continue;
      }
      for (const item of value as unknown[]) {
        const record = typeof item === "object" && item !== null && !Array.isArray(item) ? (item as Record<string, unknown>) : {};
        const from = pathOf(record.from);
        if (key === "moves") {
          const to = pathOf(record.to);
          if (from === null || to === null) problems.push({ list, from: from ?? (typeof record.from === "string" ? record.from : null), kind: "malformed", detail: null });
          else moves.push({ list, from, to });
        } else {
          const into = Array.isArray(record.into) ? record.into.map(pathOf) : null;
          if (from === null || into === null || into.some((p) => p === null)) problems.push({ list, from: from ?? (typeof record.from === "string" ? record.from : null), kind: "malformed", detail: null });
          else splits.push({ list, from, into: into.filter((p) => p !== null) });
        }
      }
    }
  }
  // A `from` named by two entries, in one list or two, moves or splits, is offered nothing: which of them stands cannot be told.
  const named = new Map<string, Entry[]>();
  for (const e of [...moves, ...splits]) named.set(e.from, [...(named.get(e.from) ?? []), e]);
  const twice = new Set([...named].filter(([, entries]) => entries.length > 1).map(([from]) => from));
  for (const from of twice) for (const e of named.get(from) ?? []) problems.push({ list: e.list, from, kind: "twice", detail: null });
  const step = new Map(moves.filter((m) => !twice.has(m.from)).map((m) => [m.from, m]));
  const moved = new Map<string, string>();
  for (const m of step.values()) {
    const seen = new Set([m.from]);
    let to = m.to;
    let loop = false;
    for (let next = step.get(to); next !== undefined; next = step.get(to)) {
      if (seen.has(to)) {
        loop = true;
        break;
      }
      seen.add(to);
      to = next.to;
    }
    if (loop) problems.push({ list: m.list, from: m.from, kind: "loop", detail: null });
    else if (!holds(to)) problems.push({ list: m.list, from: m.from, kind: "missing", detail: to });
    else moved.set(m.from, to);
  }
  const split = new Map(splits.filter((s) => !twice.has(s.from)).map((s) => [s.from, s.into]));
  return { moved, split, problems };
}

/** The moves lists of the shipped level of the tree at `files`, read together: every `.yml` file of its folder of lists, by name. */
export async function readMoves(files: string): Promise<Moves> {
  const shipped = join(files, SHIPPED_FOLDER);
  let names: string[];
  try {
    names = (await readdir(join(shipped, MOVES_FOLDER), { withFileTypes: true })).filter((e) => e.isFile() && e.name.endsWith(".yml")).map((e) => e.name);
  } catch (error) {
    if (isMissing(error)) return NO_MOVES;
    throw error;
  }
  const lists = await Promise.all(names.sort().map(async (name) => ({ list: `${MOVES_FOLDER}/${name}`, text: await Bun.file(join(shipped, MOVES_FOLDER, name)).text() })));
  // The files the moves end at, looked for once each: the judgement itself is a pure function of what was found.
  const ends = [...new Set(movesOf(lists, () => true).moved.values())];
  const held = new Set((await Promise.all(ends.map(async (path) => ((await stat(join(shipped, ...path.split("/"))).then((s) => s.isFile(), () => false)) ? [path] : [])))).flat());
  return movesOf(lists, (path) => held.has(path));
}

/**
 * Where a shipped file's place (its path below the shipped level) is at one of the user's levels: a file at the level's top at the other
 * level's top, a file in a folder of guidance in that level's folder of the same kind (the folder named by the shipped level's name for
 * it, by the global level's dot name for it, or by the kind's own word). Null where the level has no such place.
 */
export function placeOfShipped(path: string, level: LayerLevel): string[] | null {
  const names = path.split("/");
  const [first, ...below] = names;
  if (first === undefined) return null;
  if (below.length === 0) return [first];
  const layers = treeLayers();
  const shipped = layers.find((l) => l.level === "shipped");
  const target = layers.find((l) => l.level === level);
  if (shipped === undefined || target === undefined) return null;
  const kind = kindAt(shipped, first) ?? (Object.keys(GLOBAL_FOLDERS) as GuidanceKind[]).find((k) => k === first || GLOBAL_FOLDERS[k] === first);
  const folder = kind === undefined ? undefined : target.folders[kind];
  return folder === undefined ? null : [folder, ...below];
}

/** A string-to-string mapping read from a YAML object, ignoring non-string entries. */
function stringMap(value: unknown): Record<string, string> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) if (typeof v === "string") out[k] = v;
  return out;
}

/** A list of strings read from a YAML value, ignoring non-string entries. */
function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

/**
 * The table of names that moved (`names:`) and what was added (`added:`) across the shipped moves lists (`FilesPort.moved`, 4.55 (c)).
 * Lists are merged in order; later entries stand over earlier ones for the same key, and added tools/families are unioned.
 */
export function movedNamesOf(lists: readonly { list: string; text: string }[]): Moved {
  const definitions: Record<string, string> = {};
  const skills: Record<string, string> = {};
  const families: Record<string, string> = {};
  const windows: Record<string, string> = {};
  const addedTools = new Set<string>();
  const addedFamilies = new Set<string>();
  for (const { text } of lists) {
    let doc: unknown;
    try {
      doc = YAML.parse(text);
    } catch {
      continue;
    }
    if (typeof doc !== "object" || doc === null || Array.isArray(doc)) continue;
    const record = doc as Record<string, unknown>;
    if (typeof record.names === "object" && record.names !== null && !Array.isArray(record.names)) {
      const names = record.names as Record<string, unknown>;
      Object.assign(definitions, stringMap(names.definitions));
      Object.assign(skills, stringMap(names.skills));
      Object.assign(families, stringMap(names.families));
      Object.assign(windows, stringMap(names.windows));
    }
    if (typeof record.added === "object" && record.added !== null && !Array.isArray(record.added)) {
      const added = record.added as Record<string, unknown>;
      for (const tool of stringList(added.tools)) addedTools.add(tool);
      for (const family of stringList(added.families)) addedFamilies.add(family);
    }
  }
  const hasAdded = addedTools.size > 0 || addedFamilies.size > 0;
  return {
    ...(Object.keys(definitions).length > 0 ? { definitions } : {}),
    ...(Object.keys(skills).length > 0 ? { skills } : {}),
    ...(Object.keys(families).length > 0 ? { families } : {}),
    ...(Object.keys(windows).length > 0 ? { windows } : {}),
    ...(hasAdded ? { added: { ...(addedTools.size > 0 ? { tools: [...addedTools] } : {}), ...(addedFamilies.size > 0 ? { families: [...addedFamilies] } : {}) } } : {}),
  };
}

/** Reads the moved-names table and added tools/families from every `.yml` list under `@shipped/moves/`. */
export async function readMovedNames(files: string): Promise<Moved> {
  const shipped = join(files, SHIPPED_FOLDER);
  let names: string[];
  try {
    names = (await readdir(join(shipped, MOVES_FOLDER), { withFileTypes: true })).filter((e) => e.isFile() && e.name.endsWith(".yml")).map((e) => e.name);
  } catch (error) {
    if (isMissing(error)) return {};
    throw error;
  }
  const lists = await Promise.all(names.sort().map(async (name) => ({ list: `${MOVES_FOLDER}/${name}`, text: await Bun.file(join(shipped, MOVES_FOLDER, name)).text() })));
  return movedNamesOf(lists);
}

/**
 * Reads the RPE-side extra name mappings (`names.sources`, `names.arguments`, `names.tool-families`)
 * from the shipped moves lists (`4.01-definitions.md` §7, `4.01-tasks.md` §4.62 (d)).
 */
export function movedExtrasOf(lists: readonly { list: string; text: string }[]): MovedExtras {
  const sources: Record<string, string> = {};
  const args: Record<string, string> = {};
  const toolFamilies: Record<string, string> = {};
  for (const { text } of lists) {
    let doc: unknown;
    try {
      doc = YAML.parse(text);
    } catch {
      continue;
    }
    if (typeof doc !== "object" || doc === null || Array.isArray(doc)) continue;
    const record = doc as Record<string, unknown>;
    if (typeof record.names === "object" && record.names !== null && !Array.isArray(record.names)) {
      const names = record.names as Record<string, unknown>;
      Object.assign(sources, stringMap(names.sources));
      Object.assign(args, stringMap(names.arguments));
      Object.assign(toolFamilies, stringMap(names["tool-families"]));
    }
  }
  return {
    ...(Object.keys(sources).length > 0 ? { sources } : {}),
    ...(Object.keys(args).length > 0 ? { arguments: args } : {}),
    ...(Object.keys(toolFamilies).length > 0 ? { toolFamilies } : {}),
  };
}

/** Reads the extra RPE name mappings (`sources`, `arguments`, `tool-families`) from `@shipped/moves/*.yml`. */
export async function readMovedExtras(files: string): Promise<MovedExtras> {
  const shipped = join(files, SHIPPED_FOLDER);
  let names: string[];
  try {
    names = (await readdir(join(shipped, MOVES_FOLDER), { withFileTypes: true })).filter((e) => e.isFile() && e.name.endsWith(".yml")).map((e) => e.name);
  } catch (error) {
    if (isMissing(error)) return {};
    throw error;
  }
  const lists = await Promise.all(names.sort().map(async (name) => ({ list: `${MOVES_FOLDER}/${name}`, text: await Bun.file(join(shipped, MOVES_FOLDER, name)).text() })));
  return movedExtrasOf(lists);
}

/** What carrying a copy to its new name comes to: what the updates changed from the shipped text it was made from to the shipped file at the new name, and the three-way merge of the two with the copy (null where the copy is not known to be made from a shipped text). */
export interface CarryMerge {
  changes: DiffLine[];
  merged: Merged | null;
}

export function carryMerge(ask: { base: string; known: boolean; mine: string; next: string; cells: number; marks?: MergeMarks }): CarryMerge {
  return {
    changes: diffOf(linesOf(plainText(ask.base)), linesOf(plainText(ask.next)), ask.cells),
    merged: ask.known ? merge(ask.base, ask.mine, ask.next, { cells: ask.cells, ...(ask.marks === undefined ? {} : { marks: ask.marks }) }) : null,
  };
}
