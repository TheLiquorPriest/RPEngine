// The carry of a user's per-agent settings from config files into each agent's own folder and
// profile folders (`4.01-definitions.md`, section 8.1; `4.01-crossing.md`, section 2.1):
//
// - Writes the exact places `DefinitionsApi.unread` gives for each key (`agents.*`, `profiles.*`,
//   `standing.*`), keeping the two off-screen scene dials (`agents.gm-assistant.jobs.atOnce` ->
//   `offscreen.atOnce`, `agents.gm-assistant.jobs.profile` -> `director/config.yml` `for.offscreen.profile`),
//   plus `stack.off` (naming an agent -> `<name>/agent.yml` `enabled: false`), `stack.instructions`
//   (`_all/context.yml` or `<name>/context.yml` `reads`), and `stack.pins` (`<name>/context.yml` `pins`).
// - Leaves any key `unread` gives no place for untouched so the harness reports it with its sentence.
// - Leaves old keys in config files untouched, and leaves any user's whole-file definition untouched.
// - Keeps the carry record (`tree_carried`) per level and scope so `FilesPort.carried` tells the harness
//   which keys were carried, and any key added or changed after carry is flagged on the Settings page.
// - Runs `DefinitionsApi.compareAll` at install and persists any differences (`tree_carry_report`) for
//   the Agents page and the first message after update.

import type { PgDb } from "../app";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import type { CarriedKey, JsonValue, LayerLevel, Scope, UserScope } from "rp-harness/contracts";
import type { FileProblem, RunAs, RunsOnCompared, RunsOnResolved, RunSource, UnreadKey } from "../shared/host-contracts";
import { movesOf as readMoved } from "rp-harness/helpers";
import { isMissing, readText } from "../app/disk";
import { valuesAt, withKeyAt } from "../app/yaml";
import type { YamlValue } from "../shared/definition-file";
import { isRecord } from "../shared/json";
import { configText, nameList, OFF_KEY, PINS_KEY, pinPath, pinRecords, writtenItem } from "./catalog";
import type { TreeChats, TreeWrites } from "./chats";
import { FILE_KEYS, GLOBAL_FOLDERS, NO_CHAT, slug } from "./layout";
import { readMovedNames } from "./moves";
import type { OwnFiles } from "./own-files";
import { type ChatLocation, levelBase, treeLayers, viewPath } from "./view";

/** What the carry asks of the harness: `unread` and `compareAll` on definitions, and `problems` for the harness's own sentences. */
export interface CarryHarness {
  definitions: {
    unread(scope: Scope | UserScope): Promise<UnreadKey[]>;
    compareAll(scope: Scope | UserScope): Promise<{ compared: number; differing: RunsOnCompared[] }>;
  };
  problems(scope: Scope | UserScope): Promise<FileProblem[]>;
}

/** One difference recorded by the carry's comparison report at install (`4.01-definitions.md`, §8.1; `4.01-tasks.md`, §5.1). */
export interface CarryDiffRow {
  id: number;
  chat: string | null;
  at: number;
  agent: string;
  scenario: string;
  key: string;
  before: JsonValue;
  now: JsonValue;
  seen: boolean;
}

/** One unread per-agent key of a config file, matched with the harness's sentence, for the Settings route/page. */
export interface UnreadSetting {
  level: LayerLevel;
  file: string;
  line?: number;
  key: string;
  parts: string[];
  value: JsonValue;
  message: string;
  carriable: boolean;
}

/** The scope key under which `tree_carried` stores a level's carried keys: `""` for global, `<character>` for character, `<character>/<chat>` for chat. */
export function carryScopeKey(level: LayerLevel, loc: ChatLocation): string | null {
  if (level === "global") return "";
  if (level === "character") return loc.character;
  if (level === "chat") return loc.character !== null && loc.chat !== null ? `${loc.character}/${loc.chat}` : null;
  return null;
}

/** Reads every carried key recorded for `loc`'s levels (global, plus this character and chat when present), for `FilesPort.carried`. */
export async function carriedKeysFor(db: PgDb, user: string, loc: ChatLocation): Promise<CarriedKey[]> {
  const queries: [LayerLevel, string][] = [["global", ""]];
  if (loc.character !== null) queries.push(["character", loc.character]);
  if (loc.character !== null && loc.chat !== null) queries.push(["chat", `${loc.character}/${loc.chat}`]);
  const out: CarriedKey[] = [];
  for (const [level, scopeKey] of queries) {
    const rows = await db.all<{ level: string; key_json: string; value_json: string }>(
      'SELECT level, key_json, value_json FROM tree_carried WHERE "user" = $1 AND level = $2 AND scope_key = $3',
      [user, level, scopeKey],
    );
    for (const row of rows) {
      try {
        const key = JSON.parse(row.key_json) as string[];
        const value = JSON.parse(row.value_json) as JsonValue;
        out.push({ level: row.level as LayerLevel, key, value });
      } catch {
        // Ignore malformed row.
      }
    }
  }
  return out;
}

/** Records carried keys in `tree_carried` (replacing any earlier value for the same level, scope and key). */
export async function recordCarriedKeys(writes: TreeWrites, user: string, loc: ChatLocation, entries: readonly CarriedKey[], now: number): Promise<void> {
  if (entries.length === 0) return;
  await writes.run(async (db) => {
    for (const entry of entries) {
      const scopeKey = carryScopeKey(entry.level, loc);
      if (scopeKey === null) continue;
      await db.run(
        `INSERT INTO tree_carried ("user", level, scope_key, key_json, value_json, at)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT ("user", level, scope_key, key_json)
         DO UPDATE SET value_json = EXCLUDED.value_json, at = EXCLUDED.at`,
        [user, entry.level, scopeKey, JSON.stringify(entry.key), JSON.stringify(entry.value), now],
      );
    }
  }, "recording carried per-agent settings");
}

/** Seeds carried keys directly into `tree_carried` (for tests and the contract kit). */
export async function seedCarriedKeys(db: PgDb, user: string, loc: ChatLocation, entries: readonly CarriedKey[]): Promise<void> {
  for (const entry of entries) {
    const scopeKey = carryScopeKey(entry.level, loc);
    if (scopeKey === null) continue;
    await db.run(
      `INSERT INTO tree_carried ("user", level, scope_key, key_json, value_json, at)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT ("user", level, scope_key, key_json)
       DO UPDATE SET value_json = EXCLUDED.value_json, at = EXCLUDED.at`,
      [user, entry.level, scopeKey, JSON.stringify(entry.key), JSON.stringify(entry.value), 0],
    );
  }
}

/** Human-readable scenario label for a `RunAs` in the carry comparison report. */
export function scenarioLabel(run: RunAs): string {
  const parts: string[] = [];
  if (run.ways !== undefined && run.ways.length > 0) parts.push(`as ${run.ways.join(" + ")}`);
  if (run.purpose !== undefined) parts.push(`for ${run.purpose}${run.weighty === true ? " (weighty)" : ""}`);
  if (run.playsUser === true) parts.push("playing user");
  if (run.session !== undefined) parts.push(`session ${run.session}`);
  if (run.connection !== undefined) parts.push(`on ${run.connection}`);
  return parts.length === 0 ? "general" : parts.join(", ");
}

/** Which agents (or all agents) have user-configured `enabled`, `reads`, or `pins` sources in a scope's config files or user agent folders. */
export interface UserLaidSources {
  enabledAll: boolean;
  enabled: ReadonlySet<string>;
  readsAll: boolean;
  reads: ReadonlySet<string>;
  pinsAll: boolean;
  pins: ReadonlySet<string>;
}

function hasYamlKey(value: unknown, key: string): boolean {
  if (!isRecord(value)) return false;
  if (Object.hasOwn(value, key)) return true;
  for (const child of Object.values(value)) {
    if (hasYamlKey(child, key)) return true;
  }
  return false;
}

/** Inspects config files (`stack.off`, `stack.instructions`, `stack.pins`) and user-level agent folders (`agent.yml`, `context.yml`) in `scope` to tell which `laid` keys were user-configured. */
async function collectUserLaid(files: string, loc: ChatLocation, scope: Scope | UserScope): Promise<UserLaidSources> {
  const layers = treeLayers();
  const moves = readMoved(await readMovedNames(files));
  const scopeLevels: LayerLevel[] = "chat" in scope ? ["global", "character", "chat"] : ["global"];
  let enabledAll = false;
  let readsAll = false;
  let pinsAll = false;
  const enabled = new Set<string>();
  const reads = new Set<string>();
  const pins = new Set<string>();

  for (const level of scopeLevels) {
    const layer = layers.find((l) => l.level === level);
    if (layer === undefined) continue;
    if (layer.config !== undefined) {
      const text = await configText(loc, layer);
      if (text !== null) {
        const where = viewPath(level, [layer.config]);
        try {
          for (const raw of valuesAt(text, OFF_KEY.split("."), where)) {
            for (const entry of nameList(raw) ?? []) {
              const item = writtenItem(entry, layers);
              if (!item.startsWith("agents/")) continue;
              const rawName = item.slice("agents/".length);
              if (rawName === "" || rawName.includes("/")) continue;
              enabled.add(moves.definition(rawName));
              enabled.add(rawName);
            }
          }
        } catch {
          // Malformed config reported by RPH.
        }
        try {
          for (const raw of valuesAt(text, FILE_KEYS.instructions.split("."), where)) {
            const asList = nameList(raw);
            if (asList !== undefined) {
              if (asList.length > 0) readsAll = true;
            } else if (isRecord(raw)) {
              for (const [rawAgent, docsVal] of Object.entries(raw)) {
                const docs = nameList(docsVal);
                if (docs === undefined || docs.length === 0) continue;
                reads.add(moves.definition(rawAgent));
                reads.add(rawAgent);
              }
            }
          }
        } catch {
          // Malformed config reported by RPH.
        }
        try {
          for (const raw of valuesAt(text, PINS_KEY.split("."), where)) {
            for (const pin of pinRecords(raw) ?? []) {
              const file = pinPath(pin.file);
              const rawAgent = pin.agent.trim();
              if (file === "" || rawAgent === "") continue;
              pins.add(moves.definition(rawAgent));
              pins.add(rawAgent);
            }
          }
        } catch {
          // Malformed config reported by RPH.
        }
      }
    }

    const base = levelBase(loc, level);
    const agentsFolder = layer.folders.agents;
    if (base === null || agentsFolder === undefined) continue;
    const agentsDir = join(loc.files, ...base, agentsFolder);
    let entries: { name: string; isDirectory(): boolean }[] = [];
    try {
      entries = await readdir(agentsDir, { withFileTypes: true });
    } catch (error) {
      if (!isMissing(error)) throw error;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const isGroup = entry.name === "_all" || entry.name.startsWith("_tier.") || entry.name.startsWith("_lane.");
      const agentName = isGroup ? null : moves.definition(entry.name);
      const agentYml = await readText(join(agentsDir, entry.name, "agent.yml"));
      if (agentYml !== null) {
        let setsEnabled = true;
        try {
          setsEnabled = hasYamlKey(Bun.YAML.parse(agentYml), "enabled");
        } catch {
          // Unparseable user file: treat conservatively as user-configured.
        }
        if (setsEnabled) {
          if (isGroup) enabledAll = true;
          else if (agentName !== null) {
            enabled.add(agentName);
            enabled.add(entry.name);
          }
        }
      }
      const contextYml = await readText(join(agentsDir, entry.name, "context.yml"));
      if (contextYml !== null) {
        let setsReads = true;
        let setsPins = true;
        try {
          const parsed = Bun.YAML.parse(contextYml);
          setsReads = hasYamlKey(parsed, "reads");
          setsPins = hasYamlKey(parsed, "pins");
        } catch {
          // Unparseable user file: treat conservatively as user-configured.
        }
        if (setsReads) {
          if (isGroup) readsAll = true;
          else if (agentName !== null) {
            reads.add(agentName);
            reads.add(entry.name);
          }
        }
        if (setsPins) {
          if (isGroup) pinsAll = true;
          else if (agentName !== null) {
            pins.add(agentName);
            pins.add(entry.name);
          }
        }
      }
    }
  }

  return { enabledAll, enabled, readsAll, reads, pinsAll, pins };
}

function sourceForKey(resolved: RunsOnResolved, key: string): RunSource | undefined {
  if (key === "connection") return resolved.connection.from;
  if (key === "model") return resolved.model.from;
  if (key === "effort") return resolved.effort.from;
  if (key === "cacheRetention") return resolved.cacheRetention?.from;
  if (key === "deferred") return resolved.deferred?.from;
  if (key === "jobs.atOnce") return resolved.jobsAtOnce?.from;
  if (key.startsWith("sampling.")) return resolved.sampling[key.slice("sampling.".length)]?.from;
  if (key.startsWith("limits.")) {
    const written = key.slice("limits.".length);
    const held = (written === "seconds" ? "time" : written === "callSeconds" ? "callTime" : written) as keyof RunsOnResolved["limits"];
    return resolved.limits[held]?.from;
  }
  if (key.startsWith("skills.")) return resolved.skills[key.slice("skills.".length)]?.from;
  return undefined;
}

function isUserConnection(resolved: RunsOnResolved, side: "today" | "now"): boolean {
  const from = resolved.connection.from;
  if (from.by === "profile") return true;
  if (side === "today") return from.by === "setting";
  return from.by === "key" && from.source.level !== "shipped";
}

function isUserRunSource(from: RunSource | undefined, side: "today" | "now", resolved: RunsOnResolved): boolean {
  if (from === undefined) return false;
  if (from.by === "profile" || from.by === "connection-setting") return true;
  if (from.by === "connection") return isUserConnection(resolved, side);
  if (side === "today") return from.by === "setting";
  return from.by === "key" && from.source.level !== "shipped";
}

/** Whether a single comparison difference reflects a user-configured setting or file rather than pure shipped-header vs shipped-scenario variance (`4.01-definitions.md`, §8.1 & §10). */
function shouldReportDiff(one: RunsOnCompared, d: RunsOnCompared["differ"][number], userLaid?: UserLaidSources): boolean {
  if (d.key === "given" || d.key === "opening") return false;
  if (one.today === undefined || one.now === undefined) return true;
  if (d.key === "enabled") return userLaid === undefined ? true : userLaid.enabledAll || userLaid.enabled.has(one.agent);
  if (d.key === "reads") return userLaid === undefined ? true : userLaid.readsAll || userLaid.reads.has(one.agent);
  if (d.key === "pins") return userLaid === undefined ? true : userLaid.pinsAll || userLaid.pins.has(one.agent);
  if (d.key === "profile") return true;
  const todayFrom = sourceForKey(one.today, d.key);
  const nowFrom = sourceForKey(one.now, d.key);
  return isUserRunSource(todayFrom, "today", one.today) || isUserRunSource(nowFrom, "now", one.now);
}

/** Persists the carry comparison report differences for `chat` (null: global scope), filtering out pure shipped-vs-shipped scenario differences. */
export async function saveCarryReport(writes: TreeWrites, user: string, chat: string | null, at: number, compared: number, differing: readonly RunsOnCompared[], userLaid?: UserLaidSources): Promise<number> {
  let count = 0;
  await writes.run(async (db) => {
    if (chat === null) await db.run('DELETE FROM tree_carry_report WHERE "user" = $1 AND chat IS NULL', [user]);
    else await db.run('DELETE FROM tree_carry_report WHERE "user" = $1 AND chat = $2', [user, chat]);
    for (const one of differing) {
      const scenario = scenarioLabel(one.run);
      for (const d of one.differ) {
        if (!shouldReportDiff(one, d, userLaid)) continue;
        await db.run(
          'INSERT INTO tree_carry_report ("user", chat, at, compared, agent, scenario, key, before_json, now_json, seen) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 0)',
          [user, chat, at, compared, one.agent, scenario, d.key, JSON.stringify(d.today), JSON.stringify(d.now)],
        );
        count++;
      }
    }
  }, "saving the carry comparison report");
  return count;
}

/** Reads persisted carry comparison differences for a chat (with global differences included) or global alone when `chat` is null. */
export async function carryReportOf(db: PgDb, user: string, chat: string | null, unseenOnly = false): Promise<CarryDiffRow[]> {
  const seenClause = unseenOnly ? " AND seen = 0" : "";
  const rows =
    chat === null
      ? await db.all<{ id: number; chat: string | null; at: number; agent: string; scenario: string; key: string; before_json: string; now_json: string; seen: number }>(
          `SELECT id, chat, at, agent, scenario, key, before_json, now_json, seen FROM tree_carry_report WHERE "user" = $1 AND chat IS NULL${seenClause} ORDER BY id`,
          [user],
        )
      : await db.all<{ id: number; chat: string | null; at: number; agent: string; scenario: string; key: string; before_json: string; now_json: string; seen: number }>(
          `SELECT id, chat, at, agent, scenario, key, before_json, now_json, seen FROM tree_carry_report WHERE "user" = $1 AND (chat IS NULL OR chat = $2)${seenClause} ORDER BY id`,
          [user, chat],
        );
  return rows.map((r) => ({
    id: r.id,
    chat: r.chat,
    at: r.at,
    agent: r.agent,
    scenario: r.scenario,
    key: r.key,
    before: JSON.parse(r.before_json) as JsonValue,
    now: JSON.parse(r.now_json) as JsonValue,
    seen: r.seen === 1,
  }));
}

/** Marks carry comparison report rows as seen for `chat` (and global). */
export async function markCarryReportSeen(writes: TreeWrites, user: string, chat: string | null): Promise<void> {
  await writes.run(async (db) => {
    if (chat === null) await db.run('UPDATE tree_carry_report SET seen = 1 WHERE "user" = $1 AND chat IS NULL', [user]);
    else await db.run('UPDATE tree_carry_report SET seen = 1 WHERE "user" = $1 AND (chat IS NULL OR chat = $2)', [user, chat]);
  }, "marking the carry comparison report seen");
}

/** Splits an `UnreadKey.places[i].key` into YAML path segments, preserving dots inside `session.<key>.profile`. */
function placeKeySegments(key: string): string[] {
  if (key.startsWith("session.") && key.endsWith(".profile")) {
    return ["session", key.slice("session.".length, -".profile".length), "profile"];
  }
  return key.split(".");
}

/** Resolves (or allocates) the `.profiles/<slug>` folder name for a profile's free-text `name`. */
async function profileSlugFor(files: string, profileName: string, assigned: Map<string, string>): Promise<string> {
  const cached = assigned.get(profileName);
  if (cached !== undefined) return cached;
  const profilesDir = join(files, GLOBAL_FOLDERS.profiles);
  const taken = new Set<string>(assigned.values());
  let dirs: string[] = [];
  try {
    dirs = (await readdir(profilesDir, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name).sort();
  } catch (error) {
    if (!isMissing(error)) throw error;
  }
  for (const dir of dirs) {
    taken.add(dir);
    const yml = await readText(join(profilesDir, dir, "profile.yml"));
    let name = dir;
    if (yml !== null) {
      try {
        const parsed = Bun.YAML.parse(yml);
        if (isRecord(parsed) && typeof parsed.name === "string" && parsed.name.trim() !== "") name = parsed.name;
      } catch {
        // Unreadable profile.yml: fall back to folder name.
      }
    }
    if (name === profileName) {
      assigned.set(profileName, dir);
      return dir;
    }
  }
  const base = slug(profileName) || "profile";
  let candidate = base;
  let n = 2;
  while (taken.has(candidate)) candidate = `${base}-${n++}`;
  assigned.set(profileName, candidate);
  return candidate;
}

/** Whether `carried` already holds `level`, `key`, and `value` identically. */
function alreadyCarried(carried: readonly CarriedKey[], level: LayerLevel, key: readonly string[], value: JsonValue): boolean {
  return carried.some((c) => c.level === level && c.key.length === key.length && c.key.every((p, i) => p === key[i]) && Bun.deepEquals(c.value, value));
}

export interface CarryScopeDeps {
  files: string;
  db: PgDb;
  writes: TreeWrites;
  own: OwnFiles;
  harness: CarryHarness;
  now(): number;
}

export interface CarryResult {
  carried: number;
  files: string[];
  masked?: boolean;
}

/**
 * Carries unread per-agent settings for `scope` (either all carriable keys, or one specific `only` key/level),
 * writing each level's agent/profile YAML files via `OwnFiles` (preserving comments and keeping versions),
 * carrying the two off-screen scene dials to `offscreen.atOnce` and `director/config.yml` `for.offscreen.profile`,
 * carrying `stack.off` (agents), `stack.instructions` and `stack.pins`, and recording carried keys in `tree_carried`.
 * Old keys in config files and any user's whole-file definitions are left untouched.
 */
export async function carryScope(deps: CarryScopeDeps, user: string, scope: Scope | UserScope, loc: ChatLocation, only?: { level?: LayerLevel; key?: string }): Promise<CarryResult> {
  const layers = treeLayers();
  const layerOf = (level: LayerLevel) => layers.find((l) => l.level === level);
  const unread = await deps.harness.definitions.unread(scope);
  const fileEdits = new Map<string, { level: LayerLevel; path: string; edits: { path: string[]; value: YamlValue | undefined }[] }>();
  const addEdit = (level: LayerLevel, path: string, keyPath: string[], value: YamlValue | undefined): void => {
    const existing = fileEdits.get(path);
    if (existing !== undefined) existing.edits.push({ path: keyPath, value });
    else fileEdits.set(path, { level, path, edits: [{ path: keyPath, value }] });
  };
  const offscreenAtOnce = new Map<LayerLevel, number | null>();
  const carriedToRecord: CarriedKey[] = [];
  const assignedSlugs = new Map<string, string>();
  const profileWritten = new Set<string>();

  for (const item of unread) {
    if (item.level === "shipped") continue;
    const dotted = item.key.join(".");
    if (only?.level !== undefined && item.level !== only.level) continue;
    if (only?.key !== undefined && dotted !== only.key) continue;
    // Leave any key `unread` gives no place for where it is (shown with the harness's sentence).
    if (item.places === undefined || item.places.length === 0) continue;

    // The two off-screen scene dials (`4.01-definitions.md`, section 8.1):
    // `agents.gm-assistant.jobs.atOnce` -> `offscreen.atOnce`, `agents.gm-assistant.jobs.profile` -> `director/config.yml` `for.offscreen.profile`.
    if (item.key[0] === "agents" && item.key[1] === "gm-assistant" && item.key[2] === "jobs") {
      if (item.key.length === 3 && item.value === null) {
        offscreenAtOnce.set(item.level, null);
        const agentsFolder = layerOf(item.level)?.folders.agents;
        if (agentsFolder !== undefined) {
          addEdit(item.level, viewPath(item.level, [agentsFolder, "director", "config.yml"]), ["for", "offscreen", "profile"], null);
        }
        carriedToRecord.push({ level: item.level, key: item.key, value: item.value });
        continue;
      }
      if (item.key.length === 4 && item.key[3] === "atOnce") {
        if (item.value === null || (typeof item.value === "number" && Number.isInteger(item.value) && item.value >= 1)) {
          offscreenAtOnce.set(item.level, item.value);
        }
        carriedToRecord.push({ level: item.level, key: item.key, value: item.value });
        continue;
      }
      if (item.key.length === 4 && item.key[3] === "profile") {
        const agentsFolder = layerOf(item.level)?.folders.agents;
        if (agentsFolder !== undefined) {
          addEdit(item.level, viewPath(item.level, [agentsFolder, "director", "config.yml"]), ["for", "offscreen", "profile"], item.value as YamlValue);
          carriedToRecord.push({ level: item.level, key: item.key, value: item.value });
        }
        continue;
      }
    }

    // Write the exact places `DefinitionsApi.unread` gives for this key and nothing else.
    for (const place of item.places) {
      if (place.profile !== undefined) {
        const pSlug = await profileSlugFor(deps.files, place.profile, assignedSlugs);
        if (!profileWritten.has(pSlug)) {
          profileWritten.add(pSlug);
          addEdit("global", viewPath("global", [GLOBAL_FOLDERS.profiles, pSlug, "profile.yml"]), ["name"], place.profile);
        }
        const targetPath = viewPath("global", [GLOBAL_FOLDERS.profiles, pSlug, ...place.file.split("/")]);
        addEdit("global", targetPath, placeKeySegments(place.key), place.value as YamlValue);
      } else {
        const agentsFolder = layerOf(item.level)?.folders.agents;
        if (agentsFolder === undefined) continue;
        const targetPath = viewPath(item.level, [agentsFolder, ...place.file.split("/")]);
        if (place.key === "skills" && isRecord(place.value)) {
          for (const [skillName, mode] of Object.entries(place.value)) {
            addEdit(item.level, targetPath, ["skills", skillName], mode as YamlValue);
          }
        } else {
          addEdit(item.level, targetPath, placeKeySegments(place.key), place.value as YamlValue);
        }
      }
    }
    carriedToRecord.push({ level: item.level, key: item.key, value: item.value });
  }

  // Carry `stack.off` (naming an agent), `stack.instructions` and `stack.pins` from each level's config file (§8.1 table).
  if (only?.key === undefined || only.key.startsWith("stack.")) {
    const existingCarried = await carriedKeysFor(deps.db, user, loc);
    const moves = readMoved(await readMovedNames(deps.files));
    const scopeLevels: LayerLevel[] = "chat" in scope ? ["global", "character", "chat"] : ["global"];
    for (const level of scopeLevels) {
      if (only?.level !== undefined && level !== only.level) continue;
      const layer = layerOf(level);
      const agentsFolder = layer?.folders.agents;
      if (layer === undefined || agentsFolder === undefined || layer.config === undefined) continue;
      const text = await configText(loc, layer);
      if (text === null) continue;
      const where = viewPath(level, [layer.config]);

      // `stack.off` naming an agent -> `<name>/agent.yml` `enabled: false`
      if (only?.key === undefined || only.key === OFF_KEY) {
        try {
          for (const raw of valuesAt(text, OFF_KEY.split("."), where)) {
            for (const entry of nameList(raw) ?? []) {
              const item = writtenItem(entry, layers);
              if (!item.startsWith("agents/")) continue;
              const rawName = item.slice("agents/".length);
              if (rawName === "" || rawName.includes("/")) continue;
              const agent = moves.definition(rawName);
              const cKey = ["stack", "off", entry];
              if (alreadyCarried(existingCarried, level, cKey, entry)) continue;
              addEdit(level, viewPath(level, [agentsFolder, agent, "agent.yml"]), ["enabled"], false);
              carriedToRecord.push({ level, key: cKey, value: entry });
            }
          }
        } catch {
          // Malformed config reported by RPH.
        }
      }

      // `stack.instructions` -> `_all/context.yml` (list) or `<name>/context.yml` (mapping), under `reads`
      if (only?.key === undefined || only.key === FILE_KEYS.instructions) {
        try {
          for (const raw of valuesAt(text, FILE_KEYS.instructions.split("."), where)) {
            const asList = nameList(raw);
            if (asList !== undefined) {
              const cKey = ["stack", "instructions"];
              if (asList.length > 0 && !alreadyCarried(existingCarried, level, cKey, asList)) {
                for (const docName of asList) {
                  addEdit(level, viewPath(level, [agentsFolder, "_all", "context.yml"]), ["reads", docName.replace(/\.md$/, "")], "on");
                }
                carriedToRecord.push({ level, key: cKey, value: asList });
              }
            } else if (isRecord(raw)) {
              for (const [rawAgent, docsVal] of Object.entries(raw)) {
                const docs = nameList(docsVal);
                if (docs === undefined || docs.length === 0) continue;
                const agent = moves.definition(rawAgent);
                const cKey = ["stack", "instructions", rawAgent];
                if (alreadyCarried(existingCarried, level, cKey, docs)) continue;
                for (const docName of docs) {
                  addEdit(level, viewPath(level, [agentsFolder, agent, "context.yml"]), ["reads", docName.replace(/\.md$/, "")], "on");
                }
                carriedToRecord.push({ level, key: cKey, value: docs });
              }
            }
          }
        } catch {
          // Malformed config reported by RPH.
        }
      }

      // `stack.pins` -> `<name>/context.yml`, under `pins`
      if (only?.key === undefined || only.key === PINS_KEY) {
        try {
          for (const raw of valuesAt(text, PINS_KEY.split("."), where)) {
            for (const pin of pinRecords(raw) ?? []) {
              const file = pinPath(pin.file);
              const rawAgent = pin.agent.trim();
              if (file === "" || rawAgent === "") continue;
              const agent = moves.definition(rawAgent);
              const cKey = ["stack", "pins", `${rawAgent}:${file}`];
              if (alreadyCarried(existingCarried, level, cKey, file)) continue;
              addEdit(level, viewPath(level, [agentsFolder, agent, "context.yml"]), ["pins", file], "on");
              carriedToRecord.push({ level, key: cKey, value: file });
            }
          }
        } catch {
          // Malformed config reported by RPH.
        }
      }
    }
  }

  const writtenFiles: string[] = [];
  for (const target of fileEdits.values()) {
    const res = await deps.own.writeYamlKeys(user, loc, target.path, target.level, target.edits);
    if (res.changed) writtenFiles.push(res.path);
  }

  // Carry `agents.gm-assistant.jobs.atOnce` -> `offscreen.atOnce` in the level's config file (keeping old keys untouched).
  for (const [level, atOnce] of offscreenAtOnce) {
    const layer = layerOf(level);
    if (layer?.config === undefined) continue;
    const cfgPath = viewPath(level, [layer.config]);
    const before = (await configText(loc, layer)) ?? "";
    try {
      const already = valuesAt(before, ["offscreen", "atOnce"], cfgPath);
      if (already.length > 0) continue;
      const after = withKeyAt(before, ["offscreen", "atOnce"], atOnce, cfgPath);
      if (after !== before) {
        await deps.own.writeAsUser(user, loc, cfgPath, level, after);
        writtenFiles.push(cfgPath);
      }
    } catch {
      // Leave untouched if the config layout cannot be spliced safely.
    }
  }

  await recordCarriedKeys(deps.writes, user, loc, carriedToRecord, deps.now());
  const masked = unread.some(item => item.key[0] === "agents" && item.key.length === 2 && item.value === null);
  return { carried: carriedToRecord.length, files: writtenFiles, ...(masked ? { masked } : {}) };
}

/**
 * Runs the install-time carry across global and every placed chat not yet marked in `tree_carry_run`,
 * then runs `DefinitionsApi.compareAll` for each carried scope and persists any differences in `tree_carry_report`.
 * Scopes already recorded in `tree_carry_run` are skipped so post-carry edits to config files are flagged rather than overwritten.
 */
export async function runInstallCarry(deps: CarryScopeDeps & { chats: TreeChats; log?: { info(msg: string, fields?: Record<string, JsonValue>): void; warn(msg: string, fields?: Record<string, JsonValue>): void } }, user: string): Promise<{ scopes: number; carried: number; diffs: number }> {
  const hasRun = async (scopeKey: string): Promise<boolean> =>
    (await deps.db.get<{ ok: number }>(
      'SELECT 1 AS ok FROM tree_carry_run WHERE "user" = $1 AND scope_key = $2',
      [user, scopeKey],
    )) !== null;
  const markRun = async (scopeKey: string): Promise<void> => {
    await deps.writes.run(async (db) => {
      await db.run(
        'INSERT INTO tree_carry_run ("user", scope_key, at) VALUES ($1, $2, $3) ON CONFLICT ("user", scope_key) DO UPDATE SET at = EXCLUDED.at',
        [user, scopeKey, deps.now()],
      );
    }, "recording that the install carry ran");
  };

  let scopes = 0;
  let carried = 0;
  let diffs = 0;

  // 1. Global level (shared by every chat).
  if (!(await hasRun(""))) {
    const loc: ChatLocation = { files: deps.files, character: null, chat: null };
    const scope: UserScope = { user };
    const res = await carryScope(deps, user, scope, loc);
    carried += res.carried;
    scopes++;
    if (res.carried > 0 || res.files.length > 0 || res.masked) {
      const [compared, userLaid] = await Promise.all([deps.harness.definitions.compareAll(scope), collectUserLaid(deps.files, loc, scope)]);
      diffs += await saveCarryReport(deps.writes, user, null, deps.now(), compared.compared, compared.differing, userLaid);
    }
    await markRun("");
  }

  // 2. Every placed chat (covering its character level and chat level).
  for (const c of (await deps.chats.placed(user)).filter((p) => p.deleted === null)) {
    const scopeKey = `${c.character}/${c.folder}`;
    if (await hasRun(scopeKey)) continue;
    const loc: ChatLocation = { files: deps.files, character: c.character, chat: c.folder };
    const scope: Scope = { user, chat: c.chat, session: "no-session" };
    const res = await carryScope(deps, user, scope, loc);
    carried += res.carried;
    scopes++;
    if (res.carried > 0 || res.files.length > 0 || res.masked) {
      const [compared, userLaid] = await Promise.all([deps.harness.definitions.compareAll(scope), collectUserLaid(deps.files, loc, scope)]);
      diffs += await saveCarryReport(deps.writes, user, c.chat, deps.now(), compared.compared, compared.differing, userLaid);
    }
    await markRun(scopeKey);
  }

  if (carried > 0 || diffs > 0) {
    deps.log?.info("Carried per-agent config settings into agent folders.", { scopes, carried, diffs });
  }
  return { scopes, carried, diffs };
}

/**
 * Unread per-agent keys of a scope's config files (excluding `shipped`), each paired with the harness's own
 * problem sentence from `harness.problems(scope)` and whether it has a place to carry to.
 */
export async function unreadSettingsFor(harness: CarryHarness, scope: Scope | UserScope): Promise<UnreadSetting[]> {
  const [unread, problems] = await Promise.all([harness.definitions.unread(scope), harness.problems(scope)]);
  return unread
    .filter((u) => u.level !== "shipped")
    .map((u) => {
      const key = u.key.join(".");
      const prefix = `\`${key}\``;
      const matched =
        problems.find((p) => p.level === u.level && p.path === u.path && p.line === u.line && p.message.startsWith(prefix)) ??
        problems.find((p) => p.level === u.level && p.path === u.path && p.message.startsWith(prefix));
      const message = matched?.message ?? `\`${key}\` is set here, where it is no longer read.`;
      return {
        level: u.level,
        file: u.path,
        ...(u.line !== undefined ? { line: u.line } : {}),
        key,
        parts: [...u.key],
        value: u.value,
        message,
        carriable: u.places !== undefined && u.places.length > 0,
      };
    });
}
