// Agent folder inspection and single-key / single-part writers (`4.01-definitions.md` §6, §9;
// `4.01-tasks.md` §4.64 (a), (b), (e), §5.5):
//
// - Parses dotted/quoted agent YAML keys (`effort`, `limits.calls`, `tools.say`, `given."story:brief"`,
//   `pins.@global/notes/voice.md`, `speak.@gm`, `records.world`, ...) with optional scenario sections
//   (`as.job`, `for.table`, `playing.user`, `session.<key>`) into exact YAML path segments.
// - Inspects an agent's folder chain (`<agent>`, `_lane.<l>`, `_tier.<t>`, `_all`) across every level
//   to list its files (`"from {level}"`), its declared scenarios, its general keys shadowed by a
//   scenario section (`"Does not reach: {scenarios}."`), its own words (`<agent>.md`), and its
//   shipped/replaced markdown parts.
// - Detects disagreements between a tool's entry in `tools.yml` and its declared right in
//   `permissions.yml` (`"Held, and its right is closed"` / `"Its right is open, and it is off"`).
// - Implements the Skills view's one-press "Lay it before everyone who plays, leads, settles, tells
//   or reads people" (`_tier.cast`, `director`, `co-writer`, `narrator`, `editor` -> `always`;
//   `_all` -> `listed`; nothing else).

import { readdir } from "node:fs/promises";
import { join } from "node:path";
import type { AgentWay, DefinitionKeySource, HostTool, ListedDefinition } from "../shared/host-contracts";
import type { JsonValue, LayerLevel } from "rp-harness/contracts";
import { movesOf as readMoved, type Moves } from "rp-harness/helpers";
import { RouteError } from "../app";
import { isMissing, readText } from "../app/disk";
import type { YamlValue } from "../shared/definition-file";
import { isRecord } from "../shared/json";
import { type OwnFiles, readMovedNames, treeLayers } from "../tree";
import { type ChatLocation, levelBase, viewPath } from "../tree/view";

export const AGENT_YAML_FILES = ["agent", "config", "tools", "skills", "permissions", "context"] as const;
export type AgentYamlFile = (typeof AGENT_YAML_FILES)[number];

export const AGENT_WAYS = ["session", "helper", "fork", "job", "job-helper", "reader", "talk"] as const satisfies readonly AgentWay[];

/** The six targets of the Skills view's one-press lay-before-cast action (`4.01-tasks.md` §4.64 (b), §5.5). */
export const LAY_BEFORE_CAST_ALWAYS = ["_tier.cast", "director", "co-writer", "narrator", "editor"] as const;
export const LAY_BEFORE_CAST_LISTED = "_all" as const;

/** Built-in RPH tool rights for disagreement detection (`Held, and its right is closed` / `Its right is open, and it is off`). */
const RPH_TOOL_RIGHTS: Readonly<Record<string, string>> = {
  write_reply: "windows.reply",
  reply_edit: "reply.mend",
  reply_release: "reply.release",
  picture_draw: "draw",
  say: "speak",
  delegate: "start",
  task: "start",
  job_start: "start",
  session: "sessions",
};

/** Normalizes a YAML file selector (`"config"` or `"config.yml"` -> `"config"`), or null if not one of the six YAML files. */
export function normalizeYamlFile(raw: string): AgentYamlFile | null {
  const cleaned = raw.trim().replace(/\.ya?ml$/i, "");
  return (AGENT_YAML_FILES as readonly string[]).includes(cleaned) ? (cleaned as AgentYamlFile) : null;
}

/** Unquotes a single YAML/JSON quoted segment (`"story:brief"` -> `story:brief`, `'a'` -> `a`). */
function unquoteSegment(seg: string): string {
  const t = seg.trim();
  if (t.startsWith('"') && t.endsWith('"') && t.length >= 2) {
    try {
      const parsed: unknown = JSON.parse(t);
      if (typeof parsed === "string") return parsed;
    } catch {
      // Fall through to raw.
    }
  }
  if (t.startsWith("'") && t.endsWith("'") && t.length >= 2) {
    return t.slice(1, -1).replace(/''/g, "'");
  }
  return t;
}

/** Parses a section string (`as.job`, `for.table`, `playing.user`, `session.<key>`) into YAML path segments. */
export function parseSectionSegments(section: string): string[] {
  const s = section.trim();
  if (s === "") return [];
  if (s.startsWith("as.")) {
    const way = s.slice("as.".length);
    if (!(AGENT_WAYS as readonly string[]).includes(way)) {
      throw new RouteError(400, `Section "${s}" names no known way: use one of ${AGENT_WAYS.map((w) => `as.${w}`).join(", ")}.`);
    }
    return ["as", way];
  }
  if (s.startsWith("for.")) {
    const purpose = unquoteSegment(s.slice("for.".length));
    if (purpose === "") throw new RouteError(400, `Section "${s}" names no purpose.`);
    return ["for", purpose];
  }
  if (s === "playing.user") return ["playing", "user"];
  if (s.startsWith("session.")) {
    const key = unquoteSegment(s.slice("session.".length));
    if (key === "") throw new RouteError(400, `Section "${s}" names no session key.`);
    return ["session", key];
  }
  throw new RouteError(400, `Unknown section "${s}": use as.<way>, for.<purpose>, playing.user, or session.<key>.`);
}

/** Mapping prefixes whose remainder after the first dot is a single map entry name (may contain dots, colons, slashes, or quotes). */
const MAP_PREFIXES: Readonly<Record<AgentYamlFile, readonly string[]>> = {
  agent: [],
  config: [],
  tools: ["tools", "families"],
  skills: ["skills"],
  permissions: ["speak", "start", "windows"],
  context: ["prompt", "reads", "opening", "given", "pins"],
};

/** Two-level nested key prefixes (`limits.<k>`, `sampling.<k>`, `jobs.<k>`, `reply.<k>`, `sessions.<k>`, `records.<k>`, `sizes.<k>`). */
const NESTED_PREFIXES: Readonly<Record<AgentYamlFile, readonly string[]>> = {
  agent: [],
  config: ["limits", "sampling", "jobs"],
  tools: [],
  skills: [],
  permissions: ["reply", "sessions", "records"],
  context: ["sizes"],
};

/**
 * Parses a dotted/quoted key within one of the six YAML files, optionally under a scenario `section`,
 * into the exact YAML path segments for `setYamlKey`.
 */
export function parseAgentKeyPath(file: AgentYamlFile, rawKey: string, rawSection?: string): string[] {
  let key = rawKey.trim();
  if (key === "") throw new RouteError(400, "Name the key to write.");

  let sectionPrefix: string[] = [];
  if (rawSection !== undefined && rawSection.trim() !== "") {
    if (file === "agent") throw new RouteError(400, "`agent.yml` has no scenario sections; leave `section` out.");
    sectionPrefix = parseSectionSegments(rawSection);
  } else if (file !== "agent") {
    // Allow inline section prefix in `key` (`as.job.effort`, `for.table.given.story:brief`, `playing.user.tools.say`).
    const asMatch = /^(as\.(?:session|helper|fork|job-helper|job|reader|talk))\.(.+)$/.exec(key);
    const playingMatch = /^(playing\.user)\.(.+)$/.exec(key);
    const forMatch = /^(for\.[^.]+)\.(.+)$/.exec(key);
    if (asMatch !== null) {
      sectionPrefix = parseSectionSegments(asMatch[1]!);
      key = asMatch[2]!;
    } else if (playingMatch !== null) {
      sectionPrefix = parseSectionSegments(playingMatch[1]!);
      key = playingMatch[2]!;
    } else if (forMatch !== null) {
      sectionPrefix = parseSectionSegments(forMatch[1]!);
      key = forMatch[2]!;
    }
  }

  // `tools.yml` -> `settings.<tool>.<key>`
  if (file === "tools" && key.startsWith("settings.")) {
    const rest = key.slice("settings.".length);
    const dot = rest.indexOf(".");
    if (dot > 0) {
      return [...sectionPrefix, "settings", unquoteSegment(rest.slice(0, dot)), unquoteSegment(rest.slice(dot + 1))];
    }
    return [...sectionPrefix, "settings", unquoteSegment(rest)];
  }

  // Mapping entries: `<mapping>.<entry>` where `<entry>` may hold dots, colons, slashes, or quotes.
  for (const prefix of MAP_PREFIXES[file]) {
    if (key === prefix) return [...sectionPrefix, prefix];
    if (key.startsWith(`${prefix}.`)) {
      const entry = unquoteSegment(key.slice(prefix.length + 1));
      if (entry === "") throw new RouteError(400, `Key "${rawKey}" names no entry under "${prefix}".`);
      return [...sectionPrefix, prefix, entry];
    }
  }

  // Two-level fixed sub-keys (`limits.calls`, `records.world`, `sizes.tellTokens`, ...).
  for (const prefix of NESTED_PREFIXES[file]) {
    if (key === prefix) return [...sectionPrefix, prefix];
    if (key.startsWith(`${prefix}.`)) {
      const sub = unquoteSegment(key.slice(prefix.length + 1));
      if (sub === "") throw new RouteError(400, `Key "${rawKey}" names no key under "${prefix}".`);
      return [...sectionPrefix, prefix, sub];
    }
  }

  return [...sectionPrefix, unquoteSegment(key)];
}

/** Validates a markdown part selector (`"own"`, `"identity"`, `"system-prompt"`, or a named part) and maps it to its filename inside `<agents>/<agent>/`. */
export function resolveAgentPartFile(agent: string, rawPart: string): { part: string; filename: string } {
  const cleaned = rawPart.trim().replace(/\.md$/i, "");
  if (cleaned === "" || cleaned.includes("/") || cleaned.includes("\\") || cleaned.includes("..")) {
    throw new RouteError(400, `"${rawPart}" is not a valid part name of ${agent}.`);
  }
  if (cleaned === "own") return { part: "own", filename: `${agent}.md` };
  if (!/^[a-z0-9][a-z0-9_-]*$/i.test(cleaned)) {
    throw new RouteError(400, `"${rawPart}" is not a valid part name of ${agent}.`);
  }
  return { part: cleaned, filename: `${cleaned}.md` };
}

/** One file belonging to an agent across levels, shown on the Agents page as `"from {level}"`. */
export interface AgentFileView {
  name: string;
  folder: string;
  path: string;
  level: LayerLevel;
  kind: "yaml" | "markdown" | "whole";
  shared: boolean;
}

/** One scenario declared in an agent's files (plus the general run). */
export interface AgentScenarioView {
  id: string;
  label: string;
  as?: AgentWay;
  for?: string;
  playingUser?: boolean;
  session?: string;
}

/** One general key shadowed by one or more scenario sections (`Does not reach: {scenarios}.`). */
export interface ShadowedKeyView {
  key: string;
  file: AgentYamlFile;
  scenarios: string[];
}

/** One disagreement between a tool's entry in `tools.yml` and its right in `permissions.yml`. */
export interface ToolDisagreementView {
  tool: string;
  right: string;
  kind: "held-closed" | "open-off";
  message: string;
}

/** One user-own words file (`<agent>.md`) at a level. */
export interface AgentOwnWordsView {
  path: string;
  level: LayerLevel;
  text: string;
}

/** One markdown part file in the agent's folder (shipped or user replacement). */
export interface AgentPartFileView {
  name: string;
  path: string;
  level: LayerLevel;
  replaced: boolean;
}

/** Parses a YAML file as a mapping; returns null when missing or invalid. */
async function readYamlMap(disk: string): Promise<Record<string, unknown> | null> {
  const text = await readText(disk);
  if (text === null || text.trim() === "") return null;
  try {
    const parsed = Bun.YAML.parse(text);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** Flattens a YAML section object (not descending into `as`/`for`/`playing`/`session` at top level) into dotted key names matching `DefinitionKeySource.key`. */
function collectSectionKeys(file: AgentYamlFile, obj: Record<string, unknown>, isTop: boolean): string[] {
  const out: string[] = [];
  const sections = new Set(["as", "for", "playing", "session"]);
  const fmtPart = (p: string) => (/^[A-Za-z0-9_-]+$/.test(p) ? p : JSON.stringify(p));
  for (const [k, v] of Object.entries(obj)) {
    if (isTop && file !== "agent" && sections.has(k)) continue;
    if (isRecord(v) && ((MAP_PREFIXES[file] as readonly string[]).includes(k) || (NESTED_PREFIXES[file] as readonly string[]).includes(k) || (file === "tools" && k === "settings"))) {
      for (const sub of Object.keys(v)) {
        out.push(`${k}.${fmtPart(sub)}`);
      }
    } else {
      out.push(k);
    }
  }
  return out;
}

/** Lists all folders in an agent's chain (agent's own name + former names + lane + tier + `_all`). */
function folderChainFor(agent: Pick<ListedDefinition, "name" | "lane" | "tier">, moves: Moves): { folder: string; shared: boolean }[] {
  const seen = new Set<string>();
  const out: { folder: string; shared: boolean }[] = [];
  const add = (folder: string, shared: boolean): void => {
    if (seen.has(folder)) return;
    seen.add(folder);
    out.push({ folder, shared });
  };
  add(agent.name, false);
  for (const old of moves.formerly(agent.name)) add(old, false);
  if (agent.lane !== undefined && agent.lane !== "") add(`_lane.${agent.lane}`, true);
  if (agent.tier !== undefined && agent.tier !== "") add(`_tier.${agent.tier}`, true);
  add("_all", true);
  return out;
}

/** Builds a human-readable label for a scenario section id. */
function scenarioFromSection(id: string): AgentScenarioView | null {
  if (id.startsWith("as.")) {
    const way = id.slice("as.".length) as AgentWay;
    if (!(AGENT_WAYS as readonly string[]).includes(way)) return null;
    return { id, label: `As ${way}`, as: way };
  }
  if (id.startsWith("for.")) {
    const purpose = id.slice("for.".length);
    return { id, label: `For ${purpose}`, for: purpose };
  }
  if (id === "playing.user") {
    return { id, label: "Playing your character", playingUser: true };
  }
  if (id.startsWith("session.")) {
    const session = id.slice("session.".length);
    return { id, label: `Session ${session}`, session };
  }
  return null;
}

/**
 * Inspects an agent's folder chain across all levels (`shipped`, `global`, `character`, `chat`),
 * returning its files, declared scenarios, general keys shadowed by scenario sections, own words,
 * and markdown parts.
 */
export async function inspectAgentFolder(
  filesRoot: string,
  loc: ChatLocation,
  agent: ListedDefinition,
): Promise<{
  files: AgentFileView[];
  scenarios: AgentScenarioView[];
  shadowed: ShadowedKeyView[];
  ownWords: AgentOwnWordsView[];
  shippedParts: AgentPartFileView[];
}> {
  const moves = readMoved(await readMovedNames(filesRoot));
  const chain = folderChainFor(agent, moves);
  const layers = treeLayers();
  const files: AgentFileView[] = [];
  const ownWords: AgentOwnWordsView[] = [];
  const partMap = new Map<string, AgentPartFileView>();
  const scenarioIds = new Set<string>();
  const generalKeys = new Map<string, AgentYamlFile>(); // `${file}\0${key}` -> file
  const sectionKeyMap = new Map<string, Set<string>>(); // `${file}\0${key}` -> Set<sectionId>

  const levels: LayerLevel[] = ["shipped", "global", "character", "chat"];
  for (const level of levels) {
    const layer = layers.find((l) => l.level === level);
    const agentsFolder = layer?.folders.agents;
    const base = levelBase(loc, level);
    if (agentsFolder === undefined || base === null) continue;
    const agentsDisk = join(loc.files, ...base, agentsFolder);

    // Check for whole-file definition (`<name>.md` or former name) at this level.
    for (const candidateName of [agent.name, ...moves.formerly(agent.name)]) {
      const wholeDisk = join(agentsDisk, `${candidateName}.md`);
      const wholeText = await readText(wholeDisk);
      if (wholeText !== null) {
        files.push({
          name: `${candidateName}.md`,
          folder: "",
          path: viewPath(level, [agentsFolder, `${candidateName}.md`]),
          level,
          kind: "whole",
          shared: false,
        });
      }
    }

    for (const { folder, shared } of chain) {
      const folderDisk = join(agentsDisk, folder);
      let entries: string[];
      try {
        entries = (await readdir(folderDisk, { withFileTypes: true })).filter((e) => e.isFile()).map((e) => e.name).sort();
      } catch (error) {
        if (isMissing(error)) continue;
        throw error;
      }

      for (const fileName of entries) {
        const vPath = viewPath(level, [agentsFolder, folder, fileName]);
        const yamlKind = normalizeYamlFile(fileName);
        if (yamlKind !== null && (fileName.endsWith(".yml") || fileName.endsWith(".yaml"))) {
          files.push({ name: shared ? `${folder}/${fileName}` : fileName, folder, path: vPath, level, kind: "yaml", shared });
          const doc = await readYamlMap(join(folderDisk, fileName));
          if (doc === null) continue;
          for (const k of collectSectionKeys(yamlKind, doc, true)) {
            generalKeys.set(`${yamlKind}\0${k}`, yamlKind);
          }
          if (yamlKind !== "agent") {
            const registerSection = (secId: string, secObj: unknown): void => {
              if (!isRecord(secObj)) return;
              scenarioIds.add(secId);
              for (const k of collectSectionKeys(yamlKind, secObj, false)) {
                const full = `${yamlKind}\0${k}`;
                const set = sectionKeyMap.get(full) ?? new Set<string>();
                set.add(secId);
                sectionKeyMap.set(full, set);
              }
            };
            if (isRecord(doc.as)) for (const [w, s] of Object.entries(doc.as)) registerSection(`as.${w}`, s);
            if (isRecord(doc.for)) for (const [p, s] of Object.entries(doc.for)) registerSection(`for.${p}`, s);
            if (isRecord(doc.playing) && isRecord(doc.playing.user)) registerSection("playing.user", doc.playing.user);
            if (isRecord(doc.session)) for (const [sk, s] of Object.entries(doc.session)) registerSection(`session.${sk}`, s);
          }
        } else if (!shared && fileName.endsWith(".md")) {
          files.push({ name: fileName, folder, path: vPath, level, kind: "markdown", shared: false });
          const stem = fileName.slice(0, -".md".length);
          if (stem === agent.name && level !== "shipped") {
            const text = (await readText(join(folderDisk, fileName))) ?? "";
            ownWords.push({ path: vPath, level, text });
          } else if (stem !== agent.name) {
            partMap.set(stem, { name: stem, path: vPath, level, replaced: level !== "shipped" });
          }
        }
      }
    }
  }

  // Also include purposes from `agent.purposes` in case it is a whole-file definition.
  for (const purpose of Object.keys(agent.purposes ?? {})) {
    scenarioIds.add(`for.${purpose}`);
  }

  const scenarios: AgentScenarioView[] = [
    { id: "", label: "General" },
    ...[...scenarioIds]
      .sort()
      .map(scenarioFromSection)
      .filter((s): s is AgentScenarioView => s !== null),
  ];

  const shadowed: ShadowedKeyView[] = [];
  for (const [compound, secSet] of sectionKeyMap) {
    if (!generalKeys.has(compound)) continue;
    const [file, key] = compound.split("\0") as [AgentYamlFile, string];
    shadowed.push({ file, key, scenarios: [...secSet].sort() });
  }
  shadowed.sort((a, b) => a.file.localeCompare(b.file) || a.key.localeCompare(b.key));

  // Order shippedParts with identity first, system-prompt second, then alphabetical.
  const partOrder = (name: string) => (name === "identity" ? 0 : name === "system-prompt" ? 1 : 2);
  const shippedParts = [...partMap.values()].sort((a, b) => partOrder(a.name) - partOrder(b.name) || a.name.localeCompare(b.name));

  return { files, scenarios, shadowed, ownWords, shippedParts };
}

/** Definition sources keep the winning scenario prefix on the effective key. */
function effectiveKey(key: string): string {
  return key.replace(/^(?:as|for|playing|session)\.(?:"(?:[^"\\]|\\.)*"|[^.]+)\./, "");
}

/** Evaluates whether a `permissions.yml` right key is open according to `agent.sources`. */
function isRightOpen(agent: ListedDefinition, right: string, states?: readonly string[]): boolean | null {
  const sources = agent.sources ?? [];
  const findSource = (key: string): DefinitionKeySource | undefined => sources.find((s) => s.heldBy === undefined && effectiveKey(s.key) === key);

  if (right === "draw") {
    const src = findSource("draw");
    return src?.value === "yes" || src?.value === "reply";
  }
  if (right === "speak" || right === "start") {
    const entries = sources.filter((s) => s.heldBy === undefined && s.key.startsWith(`${right}.`));
    if (entries.length === 0) return true; // open as shipped
    return entries.some((s) => s.value === "yes");
  }
  if (right === "sessions") {
    return ["sessions.read", "sessions.pause", "sessions.stop", "sessions.tidy"].some((k) => {
      const v = findSource(k)?.value;
      return v === "yes" || v === "own-table";
    });
  }
  if (right.startsWith("windows.")) {
    const win = right.slice("windows.".length);
    const exact = findSource(`windows.${win}`) ?? findSource(`windows.${JSON.stringify(win)}`) ?? findSource('windows."*"') ?? findSource("windows.*");
    if (exact === undefined) return null;
    return exact.value === "write" || exact.value === "lent";
  }
  const src = findSource(right);
  if (src === undefined) return false;
  if (right === "records.world") return src.value === "yes" || (src.value === "merge" && states?.includes("merge") === true);
  return src.value === "yes" || src.value === "own" || src.value === "perceive" || src.value === "lent" || src.value === "own-table" || src.value === "write" || src.value === "reply";
}

/**
 * Finds disagreements between a tool's entry in `tools.yml` and its declared right in `permissions.yml`
 * (`4.01-tasks.md` §5.5 line 639):
 * - `"Held, and its right is closed"` when a tool is `held` in `tools.yml` and its right is closed.
 * - `"Its right is open, and it is off"` when a tool is `off` in `tools.yml` and its right is open.
 */
export function findToolRightDisagreements(agent: ListedDefinition, hostToolRights: ReadonlyMap<string, Pick<HostTool, "right" | "rightStates">>): ToolDisagreementView[] {
  const out: ToolDisagreementView[] = [];
  const sources = agent.sources ?? [];

  for (const src of sources) {
    const key = effectiveKey(src.key);
    if (src.heldBy !== undefined || !key.startsWith("tools.")) continue;
    const tool = unquoteSegment(key.slice("tools.".length));
    if (tool === "*") continue;
    const host = hostToolRights.get(tool);
    const right = host?.right ?? RPH_TOOL_RIGHTS[tool];
    if (right === undefined) continue;
    const open = isRightOpen(agent, right, host?.rightStates);
    if (open === null) continue;
    if (src.value === "held" && !open) {
      out.push({ tool, right, kind: "held-closed", message: "Held, and its right is closed" });
    } else if (src.value === "off" && open) {
      out.push({ tool, right, kind: "open-off", message: "Its right is open, and it is off" });
    }
  }
  return out;
}

/**
 * One-press Skills view action (`4.01-tasks.md` §4.64 (b), §5.5 line 644):
 * Writes `always` for `skill` into `_tier.cast/skills.yml` and into the `skills.yml` of
 * `director`, `co-writer`, `narrator`, and `editor`, and writes `listed` into `_all/skills.yml`,
 * at `level`, and nothing else.
 */
export async function laySkillBeforeCast(
  own: OwnFiles,
  user: string,
  chat: string | null,
  level: LayerLevel,
  skill: string,
): Promise<string[]> {
  if (level === "shipped") throw new RouteError(400, "The shipped level is read-only: choose global, character, or chat.");
  const trimmed = skill.trim();
  if (trimmed === "") throw new RouteError(400, "Name the skill to lay before the cast.");
  const needsChat = level === "chat" || level === "character";
  if (needsChat && chat === null) throw new RouteError(400, "Name a chat to write at the character or chat level.");
  const loc = await own.locationFor(user, needsChat ? chat : null);
  const layer = treeLayers().find((l) => l.level === level);
  const agentsFolder = layer?.folders.agents;
  if (agentsFolder === undefined) throw new RouteError(400, `The ${level} level has no agents folder.`);

  const written: string[] = [];
  for (const folder of LAY_BEFORE_CAST_ALWAYS) {
    const path = viewPath(level, [agentsFolder, folder, "skills.yml"]);
    await own.writeYamlKeys(user, loc, path, level, [{ path: ["skills", trimmed], value: "always" }]);
    written.push(path);
  }
  const allPath = viewPath(level, [agentsFolder, LAY_BEFORE_CAST_LISTED, "skills.yml"]);
  await own.writeYamlKeys(user, loc, allPath, level, [{ path: ["skills", trimmed], value: "listed" }]);
  written.push(allPath);
  return written;
}
