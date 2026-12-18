// Carrying renamed definition names across a user's files at install/startup (`4.01-definitions.md`
// §7 table, `4.01-tasks.md` §4.62 (d)): reads `names.definitions` from `@shipped/moves/*.yml` via
// `readMovedNames` + RPH's `movesOf`, and idempotently carries:
//   - a user's folder for a renamed agent (`<agents>/<old>/` -> `<agents>/<new>/`) at any user level;
//   - any profile folder row for it (`.profiles/<slug>/<old>/` -> `.profiles/<slug>/<new>/`);
//   - keys in another agent's user YAML files naming it (`agent.yml`'s `writer`, `permissions.yml`'s
//     `start` and `speak` at top level and in sections);
//   - a user rule's `agents:` and `except:` header fields;
//   - `turn.lead`, `tools.reader` and `assistant.agent` in user config files;
//   - the three user wording folders named for it (`<prompts>/<old>/`, `<tools>/<old>/`, `<rules>/<old>/`),
//     moved as whole files.
// Whole-file definitions (`<agents>/<old>.md`), `workspace/agents/<old>/`, and shipped guidance are never
// touched here. Every write and removal goes through `OwnFiles` so earlier versions are kept.

import { readdir, rmdir } from "node:fs/promises";
import { join } from "node:path";
import type { JsonValue, LayerLevel } from "rp-harness/contracts";
import type { Layer } from "../shared/host-contracts";
import { movesOf as readMoved, type Moves } from "rp-harness/helpers";
import { isMissing, readText } from "../app/disk";
import { valuesAt, withKeyAt } from "../app/yaml";
import { readHeader, rewrite, type YamlValue } from "../shared/definition-file";
import { isRecord } from "../shared/json";
import { configText } from "./catalog";
import type { TreeChats } from "./chats";
import { GLOBAL_FOLDERS } from "./layout";
import { readMovedNames } from "./moves";
import type { OwnFiles } from "./own-files";
import { type ChatLocation, levelBase, treeLayers, viewPath } from "./view";

/** What `carryMovedNames` touched, for logging and tests. */
export interface NameCarryResult {
  moved: number;
  updated: number;
  files: string[];
}

export interface NameCarryDeps {
  files: string;
  own: OwnFiles;
  chats?: TreeChats;
  log?: { info(msg: string, fields?: Record<string, JsonValue>): void; warn(msg: string, fields?: Record<string, JsonValue>): void };
}

/** The YAML files an agent's folder may hold. */
const AGENT_YAML_NAMES = new Set(["agent.yml", "config.yml", "tools.yml", "skills.yml", "permissions.yml", "context.yml", "agent.yaml", "config.yaml", "tools.yaml", "skills.yaml", "permissions.yaml", "context.yaml"]);

/** Config keys that name a definition (`4.01-definitions.md` §7). */
const CONFIG_AGENT_KEYS: readonly (readonly string[])[] = [
  ["turn", "lead"],
  ["tools", "reader"],
  ["assistant", "agent"],
];

/** Collects leaf `[path, value]` pairs from a parsed YAML object for merging without overwriting existing keys. */
function leafYamlEntries(obj: Record<string, unknown>, prefix: readonly string[] = []): { path: string[]; value: YamlValue }[] {
  const out: { path: string[]; value: YamlValue }[] = [];
  for (const [k, v] of Object.entries(obj)) {
    const path = [...prefix, k];
    if (isRecord(v) && Object.keys(v).length > 0) {
      // Preserve `{ state, before }` mapping-entry objects intact as one value.
      if (typeof v.state === "string" && (Object.keys(v).length === 1 || (Object.keys(v).length === 2 && typeof v.before === "string"))) {
        out.push({ path, value: v as unknown as YamlValue });
      } else {
        out.push(...leafYamlEntries(v, path));
      }
    } else {
      out.push({ path, value: (v === undefined ? null : v) as YamlValue });
    }
  }
  return out;
}

/** Whether `obj` already defines a value at `path`. */
function hasPath(obj: unknown, path: readonly string[]): boolean {
  let cur: unknown = obj;
  for (const seg of path) {
    if (!isRecord(cur) || !Object.hasOwn(cur, seg)) return false;
    cur = cur[seg];
  }
  return true;
}

/** Lists direct directory entries of `disk`; empty array if missing. */
async function safeReaddir(disk: string) {
  try {
    return await readdir(disk, { withFileTypes: true });
  } catch (error) {
    if (isMissing(error)) return [];
    throw error;
  }
}

/** Lists all files recursively under `disk`, returning path segments relative to `disk`. */
async function filesBelow(disk: string, prefix: readonly string[] = []): Promise<string[][]> {
  const out: string[][] = [];
  for (const entry of await safeReaddir(disk)) {
    if (entry.isSymbolicLink()) continue;
    const rel = [...prefix, entry.name];
    if (entry.isDirectory()) out.push(...(await filesBelow(join(disk, entry.name), rel)));
    else if (entry.isFile()) out.push(rel);
  }
  return out;
}

/** Removes empty directories bottom-up under `disk` (and `disk` itself if empty). */
async function pruneEmptyDirs(disk: string): Promise<void> {
  for (const entry of await safeReaddir(disk)) {
    if (entry.isDirectory() && !entry.isSymbolicLink()) await pruneEmptyDirs(join(disk, entry.name));
  }
  await rmdir(disk).catch(() => undefined);
}

/** Moves or merges a single user file from `fromRest` to `toRest` at `level`, keeping versions via `OwnFiles`. */
async function moveFile(
  own: OwnFiles,
  user: string,
  loc: ChatLocation,
  level: LayerLevel,
  fromRest: readonly string[],
  toRest: readonly string[],
  mergeYaml: boolean,
  recorded: string[],
): Promise<boolean> {
  const fromPath = viewPath(level, fromRest);
  const toPath = viewPath(level, toRest);
  const fromFound = await own.found(loc, fromPath);
  if (fromFound.is !== "file") return false;
  const fromText = await readText(fromFound.disk);
  if (fromText === null) return false;

  const toFound = await own.found(loc, toPath);
  if (toFound.is === "none") {
    await own.writeAsUser(user, loc, toPath, level, fromText);
    await own.remove(user, loc, fromFound, false);
    recorded.push(toPath);
    return true;
  }
  if (toFound.is === "file" && mergeYaml) {
    const toText = (await readText(toFound.disk)) ?? "";
    try {
      const fromDoc = Bun.YAML.parse(fromText);
      const toDoc = toText.trim() === "" ? {} : Bun.YAML.parse(toText);
      if (isRecord(fromDoc) && isRecord(toDoc)) {
        const edits = leafYamlEntries(fromDoc)
          .filter((e) => !hasPath(toDoc, e.path))
          .map((e) => ({ path: e.path, value: e.value }));
        if (edits.length > 0) {
          await own.writeYamlKeys(user, loc, toPath, level, edits);
          recorded.push(toPath);
        }
        await own.remove(user, loc, fromFound, false);
        return true;
      }
    } catch {
      // Leave unparseable YAML untouched so nothing is lost.
      return false;
    }
  }
  return false;
}

/** Collects `permissions.yml` key-renaming edits for `start` and `speak` (top-level and inside sections). */
function permissionRenameEdits(doc: Record<string, unknown>, moves: Moves): { path: string[]; value: YamlValue | undefined }[] {
  const edits: { path: string[]; value: YamlValue | undefined }[] = [];
  const checkMapping = (container: Record<string, unknown>, prefix: readonly string[], field: "start" | "speak"): void => {
    const map = container[field];
    if (!isRecord(map)) return;
    for (const [k, v] of Object.entries(map)) {
      if (k === "*") continue;
      const byPattern = field === "start" ? moves.definition(k) : moves.pattern(k);
      const renamed = byPattern !== k ? byPattern : moves.member(k);
      if (renamed === k) continue;
      if (!Object.hasOwn(map, renamed)) {
        edits.push({ path: [...prefix, field, renamed], value: v as YamlValue });
      }
      edits.push({ path: [...prefix, field, k], value: undefined });
    }
  };
  const checkSection = (section: Record<string, unknown>, prefix: readonly string[]): void => {
    checkMapping(section, prefix, "start");
    checkMapping(section, prefix, "speak");
  };
  checkSection(doc, []);
  for (const top of ["as", "for", "playing"] as const) {
    const group = doc[top];
    if (!isRecord(group)) continue;
    for (const [sub, val] of Object.entries(group)) {
      if (isRecord(val)) checkSection(val, [top, sub]);
    }
  }
  return edits;
}

/** Carries renamed definition names at a single user level (`global`, `character`, or `chat`). */
async function carryLevel(
  deps: NameCarryDeps,
  user: string,
  loc: ChatLocation,
  layer: Layer,
  moves: Moves,
  oldDefinitions: ReadonlyMap<string, string>,
): Promise<NameCarryResult> {
  const level = layer.level;
  const base = levelBase(loc, level);
  if (base === null || level === "shipped") return { moved: 0, updated: 0, files: [] };

  const levelDisk = join(loc.files, ...base);
  const files: string[] = [];
  let moved = 0;
  let updated = 0;

  // 1. User's folder for a renamed agent (`<agents>/<old>/` -> `<agents>/<new>/`).
  // Whole-file definitions (`<agents>/<old>.md`) are deliberately left alone until split (§7, §8.2).
  const agentsFolder = layer.folders.agents;
  if (agentsFolder !== undefined) {
    const agentsDisk = join(levelDisk, agentsFolder);
    for (const entry of await safeReaddir(agentsDisk)) {
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
      const target = oldDefinitions.get(entry.name);
      if (target === undefined) continue;
      const oldDir = join(agentsDisk, entry.name);
      const relFiles = await filesBelow(oldDir);
      let anyMoved = false;
      for (const rel of relFiles) {
        const last = rel.at(-1);
        // The user's own additive markdown file `<old>/<old>.md` moves to `<new>/<new>.md`.
        const targetRel = rel.length === 1 && last === `${entry.name}.md` ? [`${target}.md`] : rel;
        const isYaml = rel.length === 1 && last !== undefined && AGENT_YAML_NAMES.has(last);
        if (await moveFile(deps.own, user, loc, level, [agentsFolder, entry.name, ...rel], [agentsFolder, target, ...targetRel], isYaml, files)) {
          moved++;
          anyMoved = true;
        }
      }
      if (anyMoved || relFiles.length === 0) await pruneEmptyDirs(oldDir);
    }

    // 3. Keys in another agent's user YAML files naming a renamed agent (`agent.yml`'s `writer`, `permissions.yml`'s `start`/`speak`).
    for (const entry of await safeReaddir(agentsDisk)) {
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
      const folderName = entry.name;
      const agentYmlDisk = join(agentsDisk, folderName, "agent.yml");
      const agentYml = await readText(agentYmlDisk);
      if (agentYml !== null) {
        try {
          const doc = Bun.YAML.parse(agentYml);
          if (isRecord(doc) && typeof doc.writer === "string") {
            const nextWriter = moves.definition(doc.writer);
            if (nextWriter !== doc.writer) {
              const p = viewPath(level, [agentsFolder, folderName, "agent.yml"]);
              const res = await deps.own.writeYamlKeys(user, loc, p, level, [{ path: ["writer"], value: nextWriter }]);
              if (res.changed) {
                updated++;
                files.push(p);
              }
            }
          }
        } catch {
          // Leave unreadable YAML untouched.
        }
      }

      const permYmlDisk = join(agentsDisk, folderName, "permissions.yml");
      const permYml = await readText(permYmlDisk);
      if (permYml !== null) {
        try {
          const doc = Bun.YAML.parse(permYml);
          if (isRecord(doc)) {
            const edits = permissionRenameEdits(doc, moves);
            if (edits.length > 0) {
              const p = viewPath(level, [agentsFolder, folderName, "permissions.yml"]);
              const res = await deps.own.writeYamlKeys(user, loc, p, level, edits);
              if (res.changed) {
                updated++;
                files.push(p);
              }
            }
          }
        } catch {
          // Leave unreadable YAML untouched.
        }
      }
    }
  }

  // 2. Profile folder rows (`.profiles/<slug>/<old>/` -> `.profiles/<slug>/<new>/`) at global level.
  if (level === "global") {
    const profilesFolder = layer.folders.profiles ?? GLOBAL_FOLDERS.profiles;
    const profilesDisk = join(levelDisk, profilesFolder);
    for (const slugEntry of await safeReaddir(profilesDisk)) {
      if (!slugEntry.isDirectory() || slugEntry.isSymbolicLink()) continue;
      const slugDisk = join(profilesDisk, slugEntry.name);
      for (const rowEntry of await safeReaddir(slugDisk)) {
        if (!rowEntry.isDirectory() || rowEntry.isSymbolicLink()) continue;
        const target = oldDefinitions.get(rowEntry.name);
        if (target === undefined) continue;
        const oldRowDisk = join(slugDisk, rowEntry.name);
        const relFiles = await filesBelow(oldRowDisk);
        let anyMoved = false;
        for (const rel of relFiles) {
          const isYaml = rel.length === 1 && (rel[0] === "config.yml" || rel[0] === "config.yaml");
          if (await moveFile(deps.own, user, loc, "global", [profilesFolder, slugEntry.name, rowEntry.name, ...rel], [profilesFolder, slugEntry.name, target, ...rel], isYaml, files)) {
            moved++;
            anyMoved = true;
          }
        }
        if (anyMoved || relFiles.length === 0) await pruneEmptyDirs(oldRowDisk);
      }
    }
  }

  // 4. The three user wording folders named for a renamed agent (`<prompts>/<old>/`, `<tools>/<old>/`, `<rules>/<old>/`), moved as whole files.
  for (const kind of ["prompts", "tools", "rules"] as const) {
    const folder = layer.folders[kind];
    if (folder === undefined) continue;
    const kindDisk = join(levelDisk, folder);
    for (const entry of await safeReaddir(kindDisk)) {
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
      const target = oldDefinitions.get(entry.name);
      if (target === undefined) continue;
      const oldWordingDisk = join(kindDisk, entry.name);
      const relFiles = await filesBelow(oldWordingDisk);
      let anyMoved = false;
      for (const rel of relFiles) {
        if (await moveFile(deps.own, user, loc, level, [folder, entry.name, ...rel], [folder, target, ...rel], false, files)) {
          moved++;
          anyMoved = true;
        }
      }
      if (anyMoved || relFiles.length === 0) await pruneEmptyDirs(oldWordingDisk);
    }
  }

  // 5. User rules' `agents:` and `except:` headers.
  const rulesFolder = layer.folders.rules;
  if (rulesFolder !== undefined) {
    const rulesDisk = join(levelDisk, rulesFolder);
    for (const rel of await filesBelow(rulesDisk)) {
      const last = rel.at(-1);
      if (last === undefined || !last.endsWith(".md")) continue;
      const rulePath = viewPath(level, [rulesFolder, ...rel]);
      const text = await readText(join(rulesDisk, ...rel));
      if (text === null) continue;
      const header = readHeader(text);
      const patch: Record<string, string | string[]> = {};
      for (const field of ["agents", "except"] as const) {
        const val = header.fields[field];
        if (typeof val === "string" && val !== "all") {
          const next = moves.definition(val);
          if (next !== val) patch[field] = next;
        } else if (Array.isArray(val)) {
          const mapped = val.map((item) => (typeof item === "string" ? moves.definition(item) : item));
          const changed = mapped.some((item, i) => item !== val[i]);
          if (changed) patch[field] = [...new Set(mapped)];
        }
      }
      if (Object.keys(patch).length > 0) {
        const nextText = rewrite(text, patch);
        if (nextText !== text) {
          await deps.own.writeAsUser(user, loc, rulePath, level, nextText);
          updated++;
          files.push(rulePath);
        }
      }
    }
  }

  // 6. User config files (`turn.lead`, `tools.reader`, `assistant.agent`).
  if (layer.config !== undefined) {
    const cfgPath = viewPath(level, [layer.config]);
    let text = await configText(loc, layer);
    if (text !== null) {
      let changed = false;
      for (const keyPath of CONFIG_AGENT_KEYS) {
        try {
          const vals = valuesAt(text, keyPath, cfgPath);
          const current = vals.at(-1);
          if (typeof current === "string") {
            const next = moves.definition(current);
            if (next !== current) {
              const spliced = withKeyAt(text, keyPath, next, cfgPath);
              if (spliced !== text) {
                text = spliced;
                changed = true;
              }
            }
          }
        } catch {
          // Leave unreadable or unspliceable config untouched.
        }
      }
      if (changed) {
        await deps.own.writeAsUser(user, loc, cfgPath, level, text);
        updated++;
        files.push(cfgPath);
      }
    }
  }

  return { moved, updated, files };
}

/**
 * Carries renamed definitions from `@shipped/moves/*.yml` across the global level and every placed
 * character and chat level (idempotent, keeps earlier versions via `OwnFiles`, never touches shipped files).
 */
export async function carryMovedNames(deps: NameCarryDeps, user: string): Promise<NameCarryResult> {
  const movedRaw = await readMovedNames(deps.files);
  const defs = movedRaw.definitions;
  if (defs === undefined || Object.keys(defs).length === 0) return { moved: 0, updated: 0, files: [] };

  const moves = readMoved(movedRaw);
  const oldDefinitions = new Map<string, string>();
  for (const oldName of Object.keys(defs)) {
    const next = moves.definition(oldName);
    if (next !== oldName) oldDefinitions.set(oldName, next);
  }
  if (oldDefinitions.size === 0) return { moved: 0, updated: 0, files: [] };

  const layers = treeLayers();
  const layerOf = (level: LayerLevel): Layer | undefined => layers.find((l) => l.level === level);
  const total: NameCarryResult = { moved: 0, updated: 0, files: [] };
  const add = (r: NameCarryResult): void => {
    total.moved += r.moved;
    total.updated += r.updated;
    total.files.push(...r.files);
  };

  // Global level.
  const globalLayer = layerOf("global");
  if (globalLayer !== undefined) {
    add(await carryLevel(deps, user, { files: deps.files, character: null, chat: null }, globalLayer, moves, oldDefinitions));
  }

  // Every placed character and chat level.
  const placed = deps.chats === undefined ? [] : (await deps.chats.placed(user)).filter((c) => c.deleted === null);
  const seenChars = new Set<string>();
  const charLayer = layerOf("character");
  const chatLayer = layerOf("chat");
  for (const c of placed) {
    const loc: ChatLocation = { files: deps.files, character: c.character, chat: c.folder };
    if (charLayer !== undefined && !seenChars.has(c.character)) {
      seenChars.add(c.character);
      add(await carryLevel(deps, user, loc, charLayer, moves, oldDefinitions));
    }
    if (chatLayer !== undefined) {
      add(await carryLevel(deps, user, loc, chatLayer, moves, oldDefinitions));
    }
  }

  if (total.moved > 0 || total.updated > 0) {
    deps.log?.info("Carried renamed definition names across user files.", { moved: total.moved, updated: total.updated, files: total.files.length });
  }
  return total;
}
