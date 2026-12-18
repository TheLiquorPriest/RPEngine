// Pure helpers for names that moved across builds (`4.01-definitions.md` §7, `4.01-tasks.md` §1.4 &
// §4.62 (d)): definition renames for displaying historical records on pages, source-kind mapping
// (`invented` -> `improvised`), positional-argument mapping (`near` naming someone/something -> `beside`
// while `near: true` stays the look), whole-file definition path checks, and ordering whole-file names
// with people's definitions (`character`, `ensemble`) first. Runs in both server and sandboxed UI zones.

import type { LayerLevel } from "rp-harness/contracts";
import type { JsonObject } from "./json";

/** Default shipped definition renames from `guidance/moves/rpe.yml` (`names.definitions`). */
export const RPE_MOVED_DEFINITIONS: Readonly<Record<string, string>> = {
  "author-assistant": "co-writer",
  "gm-assistant": "co-gm",
};

/** Default shipped source-kind renames from `guidance/moves/rpe.yml` (`names.sources`). */
export const RPE_MOVED_SOURCES: Readonly<Record<string, string>> = {
  invented: "improvised",
};

/** Default shipped positional-argument renames from `guidance/moves/rpe.yml` (`names.arguments`). */
export const RPE_MOVED_ARGUMENTS: Readonly<Record<string, string>> = {
  "world_apply.move.near": "beside",
  "world_apply.place.near": "beside",
  "world_apply.spawn.near": "beside",
  "map_place.pieces.near": "beside",
};

/** Extra name mappings read from `moves/*.yml` beside RPH's `Moved` contract (`sources`, `arguments`, `tool-families`). */
export interface MovedExtras {
  sources?: Readonly<Record<string, string>>;
  arguments?: Readonly<Record<string, string>>;
  toolFamilies?: Readonly<Record<string, string>>;
}

/** Follows a rename chain in `table` safely; returns the original `name` if no entry exists or if a cycle is hit. */
export function resolveMovedName(name: string, table: Readonly<Record<string, string>> | undefined): string {
  if (table === undefined) return name;
  let current = name;
  const seen = new Set<string>();
  while (Object.hasOwn(table, current)) {
    if (seen.has(current)) return name;
    seen.add(current);
    const next = table[current];
    if (next === undefined || next === current) break;
    current = next;
  }
  return current;
}

/**
 * Displays a definition name from a historical record (who made a place, who wrote a row, trace/job records)
 * through the moves table (`4.01-definitions.md` §7), defaulting to RPE's shipped definition moves.
 */
export function displayDefinitionName(name: string, definitions: Readonly<Record<string, string>> = RPE_MOVED_DEFINITIONS): string {
  return resolveMovedName(name, definitions);
}

/**
 * Normalizes a source kind through `moves/rpe.yml` (`names.sources`: `invented` -> `improvised`),
 * so calls and old records using `invented` read as `improvised` (`4.01-tasks.md` §1.4 & §4.62 (d)).
 */
export function normalizeSourceKind<T extends string>(source: T, sources: Readonly<Record<string, string>> = RPE_MOVED_SOURCES): string {
  return resolveMovedName(source, sources);
}

/**
 * Normalizes a moved positional argument on a tool/operation call (`names.arguments` in `moves/rpe.yml`):
 * specifically, `near` naming someone or something (a non-empty string) is mapped to `beside`, while
 * `near: true` (the look before making) is left untouched (`4.01-tasks.md` §1.4 & §4.62 (d)).
 */
export function normalizePositionalArg(
  tool: string,
  op: string | null,
  args: JsonObject,
  argumentMoves: Readonly<Record<string, string>> = RPE_MOVED_ARGUMENTS,
): JsonObject {
  const prefix = op === null || op === "" ? `${tool}.` : `${tool}.${op}.`;
  let next: JsonObject | null = null;
  for (const [key, target] of Object.entries(argumentMoves)) {
    if (!key.startsWith(prefix)) continue;
    const oldArg = key.slice(prefix.length);
    if (oldArg === "" || oldArg.includes(".") || !Object.hasOwn(args, oldArg)) continue;
    const value = args[oldArg];
    // `near: true` (or any boolean) is the look before making; only a string naming someone/something moves to `beside`.
    if (oldArg === "near" && typeof value !== "string") continue;
    next ??= { ...args };
    if (!Object.hasOwn(next, target) || next[target] === undefined) next[target] = value;
    delete next[oldArg];
  }
  return next ?? args;
}

/** Strips a level mount (`@shipped/`, `@global/`, `@character/`) from a tree view path. */
function withoutMount(path: string): string {
  return path.replace(/^@(shipped|global|character)\//, "");
}

/**
 * Whether `path` at `level` is a user's whole-file agent definition (`<agents>/<name>.md` at global,
 * character, or chat level — directly under `.agents/` or `agents/`, not inside an agent folder).
 */
export function isWholeFileDefinitionPath(path: string, level: LayerLevel): boolean {
  if (level === "shipped") return false;
  const rel = withoutMount(path);
  const parts = rel.split("/");
  if (parts.length !== 2) return false;
  const [folder, file] = parts;
  return (folder === ".agents" || folder === "agents") && file !== undefined && file.endsWith(".md") && file.length > 3;
}

/** The raw agent name of a whole-file definition path at a user's level, or null if it is not one. */
export function wholeFileAgentName(path: string, level: LayerLevel): string | null {
  if (!isWholeFileDefinitionPath(path, level)) return null;
  const file = withoutMount(path).split("/")[1];
  return file === undefined ? null : file.slice(0, -3);
}

/**
 * Orders whole-file definition names as the first-message chip requires (`4.01-crossing.md` §2.6,
 * `4.01-tasks.md` §4.62 (e)): people's definitions (`character`, `ensemble`) first, then the rest alphabetically.
 */
export function sortWholeFileNames(names: readonly string[]): string[] {
  const rank = (name: string): number => (name === "character" ? 0 : name === "ensemble" ? 1 : 2);
  return [...new Set(names)].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}
