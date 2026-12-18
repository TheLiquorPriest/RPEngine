// Splitting a whole-file agent definition from an earlier build into its own folder (`4.01-definitions.md`
// §8.2 & §8.3, `4.01-tasks.md` §4.62 (a)-(c) & §5.5):
//
// - Lists every whole-file definition (`<agents>/<name>.md`) at a user's level (`global`, `character`,
//   `chat`), computing what "Split into its own files" would carry and what it would leave.
// - Finds the shipped baseline text the copy was made from (via `tree_default` history and any current
//   shipped whole file, following renamed definitions via `movesOf`).
// - When the copy was made from a known shipped text (§8.2):
//   - Carries each header line that differs from that shipped baseline into `<agents>/<targetName>/`
//     YAML files at the copy's level IF AND ONLY IF it is in force (not overridden by a user folder key
//     at the copy's level or — for keys that are settings today — at a farther user level; a nearer
//     level's value goes on standing over the key).
//   - Where a profile in force or a connection's effort setting overrides `connection` or `effort` in
//     some chat, lists those chats and carries that line only when explicitly chosen (`carry` or
//     `carryOverridden`), warning that as a key it will stand over both.
//   - Carries lists that differ entry by entry (added -> `held`/`on`/its mark/`out`/`yes`, removed ->
//     `off`/`reach`/`no`); an order change is not carried and is reported.
//   - If the body equals the shipped baseline body, writes no markdown file (shipped parts flow through).
//   - If the body differs, keeps it whole as `<targetName>/system-prompt.md` at that level with
//     `prompt.identity: "off"` in `context.yml`, listing the shipped parts beside it.
// - When the copy is NOT known to be made from any shipped text (§8.3, an agent of the user's own):
//   - Splits it whole into `<targetName>/` at that level: all header fields into the YAML files and its
//     body into `system-prompt.md`.
// - Removes the `.md` copy and ALWAYS keeps it as a file version regardless of `files.versionsKept`.
// - Nothing is split without the user's press.

import type { PgDb } from "../app";
import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import type { FileText, JsonValue, LayerLevel } from "rp-harness/contracts";
import { AT_HAND_MARK, FIRST_MARK, movesOf as readMoved, type Moves, parseDefinition } from "rp-harness/helpers";
import { RouteError } from "../app";
import { isMissing, readText } from "../app/disk";
import { valuesAt } from "../app/yaml";
import { splitFile, type YamlValue } from "../shared/definition-file";
import { isRecord } from "../shared/json";
import { isWholeFileDefinitionPath, wholeFileAgentName } from "../shared/moves";
import { configText, writtenKey } from "./catalog";
import type { TreeChats } from "./chats";
import { defaultStanding, defaultUpdateTexts, type FileWritten } from "./defaults";
import { GLOBAL_FOLDERS, MOUNTS, SHIPPED_FOLDER } from "./layout";
import { readMovedNames } from "./moves";
import type { OwnFiles } from "./own-files";
import { treeSettingsOf } from "./settings";
import { alikeness, nearestText } from "./updates";
import { heldOf } from "./versions";
import { type ChatLocation, levelBase, locate, treeLayers, viewPath } from "./view";

export type OwnLevel = "global" | "character" | "chat";

/** One YAML key edit that splitting would write into `<agents>/<targetName>/<file>`. */
export interface SplitKeyEdit {
  file: "agent.yml" | "config.yml" | "tools.yml" | "skills.yml" | "permissions.yml" | "context.yml";
  path: string[];
  /** Human-readable dotted key label (`connection`, `effort`, `limits.calls`, `tools.say`, `given.world:brief`). */
  label: string;
  /** The whole-file header field name this came from (`model`, `effort`, `tools`, ...). */
  field: string;
  value: YamlValue;
}

/** One header line of a whole-file definition that a profile or a connection's effort overrides in some chat. */
export interface SplitOverrideChoice {
  /** Key in `config.yml` (`connection` or `effort`). */
  key: "connection" | "effort";
  /** Whole-file header field (`model` or `effort`). */
  field: "model" | "effort";
  /** Value in the whole file's header. */
  value: string;
  /** Chats where a profile or connection effort overrides this line (chat id or `"global"`). */
  chats: string[];
  /** What overrides it (`profile`, `connection-effort`, or `both`). */
  by: "profile" | "connection-effort" | "both";
  /** Warning shown before carrying. */
  warning: string;
}

/** Preview of what "Split into its own files" would do for one user whole-file definition. */
export interface WholeFileSplitPreview {
  /** A chat whose view names the file by `path`; null for a global file. */
  chat: string | null;
  /** Every chat whose view holds this file (empty for global). */
  chats: string[];
  path: string;
  level: OwnLevel;
  character: string | null;
  folder: string | null;
  /** The file's raw name without `.md` (e.g. `author-assistant`). */
  name: string;
  /** The canonical folder name after `moves.definition` (e.g. `co-writer`). */
  targetName: string;
  /** Current SHA-256 hash of the whole file. */
  hash: string;
  /** Whether the copy is known to be made from a shipped baseline text (§8.2 vs §8.3). */
  known: boolean;
  /** Whether a shipped definition exists for `targetName` (folder or whole file or history). */
  shippedExists: boolean;
  /** Whether splitting is clean (no body conflict with shipped text and no ambiguous chat-profile override choice needed). */
  clean: boolean;
  /** Keys that would be carried by default (in force and not overridden). */
  carry: string[];
  /** Lines that would be left behind (overridden by settings, order-only changes, overridden by profiles/connections unless chosen, or unchanged shipped body). */
  leave: string[];
  /** Header lines overridden by a profile or connection effort in some chat, requiring explicit choice to carry. */
  overridden: SplitOverrideChoice[];
  /** List fields whose order changed relative to baseline (not carried, reported to user). */
  orderChanges: string[];
  /** Whether the body differs from the shipped baseline (or is an own agent's body). */
  bodyDiffers: boolean;
  /** Shipped markdown parts in `@shipped/.agents/<targetName>/` shown beside a kept `system-prompt.md`. */
  shippedParts: string[];
  /** Plain-English preview sentence (`4.01-tasks.md` §5.5). */
  summary: string;
  /** `speaks:` list from the whole file's header, if present (for the Agents page restriction notice). */
  speaks?: string[];
  /** `starts:` list from the whole file's header, if present (for the Agents page restriction notice). */
  starts?: string[];
}

/** Result of splitting one whole-file definition. */
export interface WholeFileSplitResult {
  path: string;
  level: OwnLevel;
  chat: string | null;
  name: string;
  targetName: string;
  /** Paths of YAML and markdown files written into the agent's folder. */
  written: string[];
  /** Path of the removed `.md` whole-file copy. */
  removed: string;
  /** Timestamp of the kept version of the removed `.md` copy (always kept regardless of `files.versionsKept`). */
  version: number | null;
  /** Whether `system-prompt.md` was kept (custom body or own agent). */
  bodyKept: boolean;
  /** Shipped parts shown beside a kept `system-prompt.md`. */
  shippedParts: string[];
  /** Keys carried into the agent's folder. */
  carried: string[];
  /** Lines left behind. */
  left: string[];
  /** Any profile/connection-effort overrides that were present. */
  overridden: SplitOverrideChoice[];
}

export interface SplitDeps {
  files: string;
  db: PgDb;
  chats: TreeChats;
  own: OwnFiles;
}

/** Fields whose keys are "settings today" and stood over a whole file from every user level (`4.01-definitions.md` §8.2). */
function isSettingToday(edit: Pick<SplitKeyEdit, "file" | "path">): boolean {
  if (edit.file === "config.yml") {
    const top = edit.path[0];
    return top === "connection" || top === "model" || top === "effort" || top === "cacheRetention" || top === "sampling" || top === "limits" || top === "jobs";
  }
  if (edit.file === "skills.yml") return true;
  if (edit.file === "context.yml") return edit.path[0] === "reads" || edit.path[0] === "pins";
  if (edit.file === "agent.yml") return edit.path[0] === "enabled";
  return false;
}

/** Parses a `given:` item into its base name and YAML state (`on`, `first`, `at-hand`, `first-at-hand`). */
function givenEntry(written: string): { name: string; state: "on" | "first" | "at-hand" | "first-at-hand" } {
  const first = written.startsWith(FIRST_MARK);
  const rest = first ? written.slice(FIRST_MARK.length) : written;
  const atHand = rest.startsWith(AT_HAND_MARK);
  const name = atHand ? rest.slice(AT_HAND_MARK.length) : rest;
  const state = first && atHand ? "first-at-hand" : first ? "first" : atHand ? "at-hand" : "on";
  return { name, state };
}

/** Parses a whole-file definition using RPH's own `parseDefinition`. */
export function parseWhole(path: string, level: LayerLevel, name: string, text: string, moves: Moves) {
  const lines = text.split("\n").length;
  const bytes = Buffer.byteLength(text, "utf8");
  const ft: FileText = { status: "read", path, level, kind: "yours", text, start: 1, end: lines, lines, bytes, hash: heldOf(Buffer.from(text)).hash, modified: 0 };
  const allDefs = { has: () => true };
  const parsed = parseDefinition(ft, name, [], allDefs, moves);
  const d = parsed.definition;
  if (!d) return { problems: parsed.problems };
  // Additional whole-file fields are retained in the parsed header by RPH 2.1.
  const h = d.header;
  const list = (v: unknown) => Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  const pairs = (v: unknown) => v && typeof v === "object" && !Array.isArray(v) ? Object.entries(v) : [];
  return { problems: parsed.problems, definition: {
    ...d, description: d.description ?? "", tools: d.tools ?? [], reads: d.reads ?? [], given: d.given ?? [],
    limits: d.limits ?? {}, outOfReach: d.outOfReach ?? [], opening: list(h.opening),
    speaks: h.speaks === undefined ? undefined : list(h.speaks),
    model: typeof h.model === "string" ? h.model : undefined,
    effort: typeof h.effort === "string" ? h.effort : undefined,
    toolsAs: typeof h.tools_as === "string" ? h.tools_as : undefined,
    skills: Object.fromEntries(pairs(h.skills).flatMap(([k,v]) => typeof v === "string" ? [[k, v]] : [])),
    purposes: Object.fromEntries(pairs(h.purposes).map(([k,v]) => [k, list(v)])),
  } };
}

/** Maps a header limit key (`time`, `callTime`, ...) to its `config.yml` `limits.*` key (`seconds`, `callSeconds`, ...). */
function yamlLimitKey(limit: string): string {
  if (limit === "time") return "seconds";
  if (limit === "callTime") return "callSeconds";
  return limit;
}

/** Converts `AgentDefinition.limits` (milliseconds for `time`/`callTime`) back to `config.yml` numeric values (seconds). */
function limitValues(limits: Record<string, number | undefined>): Map<string, number> {
  const out = new Map<string, number>();
  for (const [k, v] of Object.entries(limits)) {
    if (v === undefined) continue;
    const key = yamlLimitKey(k);
    out.set(key, k === "time" || k === "callTime" ? v / 1000 : v);
  }
  return out;
}

/** Whether two string arrays hold the same unique elements in a different order. */
function orderDiffersOnly(a: readonly string[], b: readonly string[]): boolean {
  const ua = [...new Set(a)];
  const ub = [...new Set(b)];
  if (ua.length !== ub.length) return false;
  const setA = new Set(ua);
  if (!ub.every((x) => setA.has(x))) return false;
  return ua.some((x, i) => x !== ub[i]);
}

/** Whether two string arrays have identical sequences of elements in order. */
function sameOrder(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i]);
}

/** Reads a parsed YAML mapping from `disk`; null if missing or not a mapping. */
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

/** Looks up a nested path in a parsed YAML mapping; returns `{ found, value }`. */
function lookupPath(doc: Record<string, unknown>, path: readonly string[]): { found: boolean; value: unknown } {
  let cur: unknown = doc;
  for (const seg of path) {
    if (!isRecord(cur) || !Object.hasOwn(cur, seg)) return { found: false, value: undefined };
    cur = cur[seg];
  }
  return { found: true, value: cur };
}

/** Lists the shared and own folder names that bear on `targetName` (nearest folder first). */
function agentFolderChain(targetName: string, lane: string | undefined, tier: string | undefined, moves: Moves): string[] {
  const folders = [targetName, ...moves.formerly(targetName)];
  if (lane !== undefined && lane !== "") folders.push(`_lane.${lane}`);
  if (tier !== undefined && tier !== "") folders.push(`_tier.${tier}`);
  folders.push("_all");
  return [...new Set(folders)];
}

/**
 * Checks whether any user folder YAML file at `levels` already sets `edit.path` for this agent.
 * Returns the view path of the overriding file if found, else null.
 */
async function findUserFolderOverride(
  loc: ChatLocation,
  levels: readonly OwnLevel[],
  folders: readonly string[],
  file: SplitKeyEdit["file"],
  path: readonly string[],
): Promise<string | null> {
  const layers = treeLayers();
  for (const level of levels) {
    const layer = layers.find((l) => l.level === level);
    const agentsFolder = layer?.folders.agents;
    const base = levelBase(loc, level);
    if (agentsFolder === undefined || base === null) continue;
    for (const folder of folders) {
      const disk = join(loc.files, ...base, agentsFolder, folder, file);
      const doc = await readYamlMap(disk);
      if (doc === null) continue;
      const hit = lookupPath(doc, path);
      if (hit.found) return viewPath(level, [agentsFolder, folder, file]);
    }
  }
  return null;
}

/** Resolves the active `profile` setting name for a chat location (chat config -> global config). */
async function activeProfileFor(loc: ChatLocation): Promise<string | null> {
  const layers = treeLayers();
  for (const level of ["chat", "global"] as const) {
    const layer = layers.find((l) => l.level === level);
    if (layer?.config === undefined || levelBase(loc, level) === null) continue;
    const text = await configText(loc, layer);
    if (text === null) continue;
    try {
      const vals = valuesAt(text, ["profile"], viewPath(level, [layer.config]));
      const val = vals.at(-1);
      if (val === null) return null;
      if (typeof val === "string" && val.trim() !== "") return val.trim();
    } catch {
      // Ignore malformed config.
    }
  }
  return null;
}

/** Reads `connection` or `effort` set by a profile folder (`.profiles/<slug>/`) for an agent's folder chain. */
async function profileValueFor(files: string, profileName: string, folders: readonly string[], key: "connection" | "effort"): Promise<string | null> {
  const profilesDisk = join(files, GLOBAL_FOLDERS.profiles);
  let dirs: string[];
  try {
    dirs = (await readdir(profilesDisk, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name).sort();
  } catch (error) {
    if (isMissing(error)) return null;
    throw error;
  }
  let matchedDir: string | null = null;
  for (const dir of dirs) {
    const meta = await readYamlMap(join(profilesDisk, dir, "profile.yml"));
    const name = typeof meta?.name === "string" && meta.name.trim() !== "" ? meta.name.trim() : dir;
    if (name === profileName) {
      matchedDir = dir;
      break;
    }
  }
  if (matchedDir === null) return null;
  for (const folder of folders) {
    const cfg = await readYamlMap(join(profilesDisk, matchedDir, folder, "config.yml"));
    if (cfg === null) continue;
    const val = cfg[key];
    if (typeof val === "string" && val.trim() !== "") return val.trim();
  }
  return null;
}

/** Checks whether `connections.<conn>.effort` is set in chat or global config (non-null). */
async function connectionEffortSetFor(loc: ChatLocation, connectionName: string | null): Promise<boolean> {
  const layers = treeLayers();
  for (const level of ["chat", "global"] as const) {
    const layer = layers.find((l) => l.level === level);
    if (layer?.config === undefined || levelBase(loc, level) === null) continue;
    const text = await configText(loc, layer);
    if (text === null) continue;
    try {
      const vals = valuesAt(text, ["connections"], viewPath(level, [layer.config]));
      const conns = vals.at(-1);
      if (!isRecord(conns)) continue;
      if (connectionName !== null && connectionName !== "default") {
        const entry = conns[connectionName];
        if (isRecord(entry) && typeof entry.effort === "string" && entry.effort.trim() !== "") return true;
      } else {
        // If no named connection (falls back to default), check if any connection entry sets effort.
        for (const entry of Object.values(conns)) {
          if (isRecord(entry) && typeof entry.effort === "string" && entry.effort.trim() !== "") return true;
        }
      }
    } catch {
      // Ignore malformed config.
    }
  }
  return false;
}

/** Finds all candidate shipped whole-file baseline texts and shipped folder parts for `rawName` / `targetName`. */
async function shippedBaselineInfo(
  deps: SplitDeps,
  user: string,
  loc: ChatLocation,
  rawName: string,
  targetName: string,
  moves: Moves,
  written: FileWritten | undefined,
  mtimeMs: number,
  mine: string,
  cells: number,
  alike: number,
): Promise<{ baseText: string | null; known: boolean; shippedExists: boolean; shippedParts: string[] }> {
  const namesToCheck = [...new Set([rawName, targetName, ...moves.formerly(targetName)])];
  const candidateTexts: string[] = [];
  let pointed = 0;

  for (const n of namesToCheck) {
    const shippedPath = `${MOUNTS.shipped}.agents/${n}.md`;
    const history = await defaultUpdateTexts(deps.db, user, shippedPath);
    for (const h of history) {
      if (h.before !== null) candidateTexts.push(h.before);
    }
    const nowLookup = await locate(loc, shippedPath);
    if (nowLookup.ok && nowLookup.at.is === "file" && nowLookup.at.disk !== null) {
      const nowText = await readText(nowLookup.at.disk);
      if (nowText !== null) candidateTexts.push(nowText);
    }
    if (n === rawName && history.length > 0 && written !== undefined) {
      pointed = Math.min(history.filter((u) => u.seq <= written.seen || u.at <= mtimeMs).length, Math.max(0, candidateTexts.length - 1));
    }
  }

  // Check shipped folder parts at `@shipped/.agents/<targetName>/`.
  const shippedParts: string[] = [];
  let folderExists = false;
  const shippedDir = join(deps.files, SHIPPED_FOLDER, GLOBAL_FOLDERS.agents, targetName);
  try {
    const entries = await readdir(shippedDir, { withFileTypes: true });
    folderExists = true;
    for (const e of entries) {
      if (e.isFile() && e.name.endsWith(".md")) shippedParts.push(`${MOUNTS.shipped}.agents/${targetName}/${e.name}`);
    }
    shippedParts.sort();
  } catch (error) {
    if (!isMissing(error)) throw error;
  }

  const shippedExists = folderExists || candidateTexts.length > 0;
  if (candidateTexts.length === 0) {
    return { baseText: null, known: false, shippedExists, shippedParts };
  }
  const uniqueTexts = [...new Set(candidateTexts)];
  const bestIdx = nearestText(mine, uniqueTexts, Math.min(pointed, uniqueTexts.length - 1), cells);
  const baseText = uniqueTexts[bestIdx] ?? null;
  if (baseText === null) return { baseText: null, known: false, shippedExists, shippedParts };
  const untouched = mine === baseText;
  const known = untouched || alikeness(baseText, mine, cells) >= alike;
  return { baseText: known ? baseText : null, known, shippedExists, shippedParts };
}

/** Builds all YAML key edits for splitting an own agent whole (no known shipped baseline, §8.3). */
function wholeAgentEdits(mine: NonNullable<ReturnType<typeof parseWhole>["definition"]>, moves: Moves): SplitKeyEdit[] {
  const edits: SplitKeyEdit[] = [];
  if (mine.description !== "") edits.push({ file: "agent.yml", path: ["description"], label: "description", field: "description", value: mine.description });
  if (mine.tier !== undefined) edits.push({ file: "agent.yml", path: ["tier"], label: "tier", field: "tier", value: mine.tier });
  if (mine.lane !== undefined) edits.push({ file: "agent.yml", path: ["lane"], label: "lane", field: "lane", value: mine.lane });
  if (mine.standing === true) edits.push({ file: "agent.yml", path: ["standing"], label: "standing", field: "standing", value: true });
  if (mine.writer !== undefined) {
    const writer = moves.definition(mine.writer);
    edits.push({ file: "agent.yml", path: ["writer"], label: "writer", field: "writer", value: writer });
  }
  if (mine.model !== undefined) edits.push({ file: "config.yml", path: ["connection"], label: "connection", field: "model", value: mine.model });
  if (mine.effort !== undefined) edits.push({ file: "config.yml", path: ["effort"], label: "effort", field: "effort", value: mine.effort });
  if (mine.toolsAs !== undefined) edits.push({ file: "config.yml", path: ["toolsAs"], label: "toolsAs", field: "tools_as", value: mine.toolsAs });
  for (const [k, v] of limitValues(mine.limits as Record<string, number | undefined>)) {
    edits.push({ file: "config.yml", path: ["limits", k], label: `limits.${k}`, field: "limits", value: v });
  }
  for (const tool of mine.tools) {
    edits.push({ file: "tools.yml", path: ["tools", tool], label: `tools.${tool}`, field: "tools", value: "held" });
  }
  for (const fam of mine.outOfReach) {
    const movedFam = moves.family(fam);
    edits.push({ file: "tools.yml", path: ["families", movedFam], label: `families.${movedFam}`, field: "out_of_reach", value: "out" });
  }
  if (mine.skills !== undefined) {
    for (const [skill, mode] of Object.entries(mine.skills)) {
      const movedSkill = skill === "*" ? "*" : moves.skill(skill);
      edits.push({ file: "skills.yml", path: ["skills", movedSkill], label: `skills.${movedSkill}`, field: "skills", value: mode });
    }
  }
  if (mine.speaks !== undefined) {
    edits.push({ file: "permissions.yml", path: ["speak", "*"], label: "speak.*", field: "speaks", value: "no" });
    for (const pat of mine.speaks) {
      const movedPat = moves.pattern(pat) !== pat ? moves.pattern(pat) : moves.member(pat);
      edits.push({ file: "permissions.yml", path: ["speak", movedPat], label: `speak.${movedPat}`, field: "speaks", value: "yes" });
    }
  }
  if (mine.starts !== undefined) {
    edits.push({ file: "permissions.yml", path: ["start", "*"], label: "start.*", field: "starts", value: "no" });
    for (const def of mine.starts) {
      const movedDef = moves.definition(def);
      edits.push({ file: "permissions.yml", path: ["start", movedDef], label: `start.${movedDef}`, field: "starts", value: "yes" });
    }
  }
  for (const doc of mine.reads) {
    edits.push({ file: "context.yml", path: ["reads", doc], label: `reads.${doc}`, field: "reads", value: "on" });
  }
  for (const item of mine.opening) {
    edits.push({ file: "context.yml", path: ["opening", item], label: `opening.${item}`, field: "opening", value: "on" });
  }
  for (const raw of mine.given) {
    const g = givenEntry(raw);
    edits.push({ file: "context.yml", path: ["given", g.name], label: `given.${g.name}`, field: "given", value: g.state });
  }
  if (mine.purposes !== undefined) {
    for (const [purpose, items] of Object.entries(mine.purposes)) {
      edits.push({ file: "context.yml", path: ["for", purpose, "given", "*"], label: `for.${purpose}.given.*`, field: "purposes", value: "off" });
      for (const raw of items) {
        const g = givenEntry(raw);
        edits.push({ file: "context.yml", path: ["for", purpose, "given", g.name], label: `for.${purpose}.given.${g.name}`, field: "purposes", value: g.state });
      }
    }
  }
  return edits;
}

/** Diffs a copy's parsed header against its shipped baseline header entry by entry (§8.2). */
function diffHeaderEdits(
  mine: NonNullable<ReturnType<typeof parseWhole>["definition"]>,
  base: NonNullable<ReturnType<typeof parseWhole>["definition"]>,
  moves: Moves,
): { edits: SplitKeyEdit[]; orderChanges: string[] } {
  const edits: SplitKeyEdit[] = [];
  const orderChanges: string[] = [];

  if (mine.description !== base.description && mine.description !== "") {
    edits.push({ file: "agent.yml", path: ["description"], label: "description", field: "description", value: mine.description });
  }
  if (mine.tier !== base.tier) {
    edits.push({ file: "agent.yml", path: ["tier"], label: "tier", field: "tier", value: mine.tier ?? null });
  }
  if (mine.lane !== base.lane) {
    edits.push({ file: "agent.yml", path: ["lane"], label: "lane", field: "lane", value: mine.lane ?? null });
  }
  if (Boolean(mine.standing) !== Boolean(base.standing)) {
    edits.push({ file: "agent.yml", path: ["standing"], label: "standing", field: "standing", value: Boolean(mine.standing) });
  }
  const mineWriter = mine.writer === undefined ? undefined : moves.definition(mine.writer);
  const baseWriter = base.writer === undefined ? undefined : moves.definition(base.writer);
  if (mineWriter !== baseWriter) {
    edits.push({ file: "agent.yml", path: ["writer"], label: "writer", field: "writer", value: mineWriter ?? null });
  }

  if (mine.model !== base.model) {
    edits.push({ file: "config.yml", path: ["connection"], label: "connection", field: "model", value: mine.model ?? "default" });
  }
  if (mine.effort !== base.effort) {
    edits.push({ file: "config.yml", path: ["effort"], label: "effort", field: "effort", value: mine.effort ?? null });
  }
  if (mine.toolsAs !== base.toolsAs) {
    edits.push({ file: "config.yml", path: ["toolsAs"], label: "toolsAs", field: "tools_as", value: mine.toolsAs ?? "auto" });
  }

  // Limits: compare key by key (using config.yml key names: seconds, callSeconds, ...).
  const mineLimits = limitValues(mine.limits as Record<string, number | undefined>);
  const baseLimits = limitValues(base.limits as Record<string, number | undefined>);
  for (const [k, v] of mineLimits) {
    if (baseLimits.get(k) !== v) {
      edits.push({ file: "config.yml", path: ["limits", k], label: `limits.${k}`, field: "limits", value: v });
    }
  }
  for (const k of baseLimits.keys()) {
    if (!mineLimits.has(k)) {
      edits.push({ file: "config.yml", path: ["limits", k], label: `limits.${k}`, field: "limits", value: null });
    }
  }

  // Tools list: entry by entry (added -> "held", removed -> "off").
  const mineTools = new Set(mine.tools);
  const baseTools = new Set(base.tools);
  for (const t of mine.tools) {
    if (!baseTools.has(t)) edits.push({ file: "tools.yml", path: ["tools", t], label: `tools.${t}`, field: "tools", value: "held" });
  }
  for (const t of base.tools) {
    if (!mineTools.has(t)) edits.push({ file: "tools.yml", path: ["tools", t], label: `tools.${t}`, field: "tools", value: "off" });
  }
  if (orderDiffersOnly(base.tools, mine.tools)) orderChanges.push("tools");

  // out_of_reach list: entry by entry (added -> "out", removed -> "reach").
  const mineOor = mine.outOfReach.map((f) => moves.family(f));
  const baseOor = base.outOfReach.map((f) => moves.family(f));
  const mineOorSet = new Set(mineOor);
  const baseOorSet = new Set(baseOor);
  for (const f of mineOor) {
    if (!baseOorSet.has(f)) edits.push({ file: "tools.yml", path: ["families", f], label: `families.${f}`, field: "out_of_reach", value: "out" });
  }
  for (const f of baseOor) {
    if (!mineOorSet.has(f)) edits.push({ file: "tools.yml", path: ["families", f], label: `families.${f}`, field: "out_of_reach", value: "reach" });
  }
  if (orderDiffersOnly(baseOor, mineOor)) orderChanges.push("out_of_reach");

  // Skills mapping: entry by entry.
  const normSkills = (s: Record<string, string> | undefined): Map<string, string> => {
    const out = new Map<string, string>();
    for (const [k, v] of Object.entries(s ?? {})) out.set(k === "*" ? "*" : moves.skill(k), v);
    return out;
  };
  const mineSkills = normSkills(mine.skills);
  const baseSkills = normSkills(base.skills);
  for (const [k, v] of mineSkills) {
    if (baseSkills.get(k) !== v) edits.push({ file: "skills.yml", path: ["skills", k], label: `skills.${k}`, field: "skills", value: v });
  }
  for (const k of baseSkills.keys()) {
    if (!mineSkills.has(k)) {
      const fallback = mineSkills.get("*") ?? "listed";
      edits.push({ file: "skills.yml", path: ["skills", k], label: `skills.${k}`, field: "skills", value: fallback });
    }
  }

  // speaks: entry by entry.
  const normSpeak = (p: string) => (moves.pattern(p) !== p ? moves.pattern(p) : moves.member(p));
  const mineSpeaks = mine.speaks?.map(normSpeak);
  const baseSpeaks = base.speaks?.map(normSpeak);
  if (baseSpeaks === undefined && mineSpeaks !== undefined) {
    edits.push({ file: "permissions.yml", path: ["speak", "*"], label: "speak.*", field: "speaks", value: "no" });
    for (const p of mineSpeaks) edits.push({ file: "permissions.yml", path: ["speak", p], label: `speak.${p}`, field: "speaks", value: "yes" });
  } else if (baseSpeaks !== undefined && mineSpeaks === undefined) {
    edits.push({ file: "permissions.yml", path: ["speak", "*"], label: "speak.*", field: "speaks", value: "yes" });
  } else if (baseSpeaks !== undefined && mineSpeaks !== undefined) {
    const ms = new Set(mineSpeaks);
    const bs = new Set(baseSpeaks);
    for (const p of mineSpeaks) if (!bs.has(p)) edits.push({ file: "permissions.yml", path: ["speak", p], label: `speak.${p}`, field: "speaks", value: "yes" });
    for (const p of baseSpeaks) if (!ms.has(p)) edits.push({ file: "permissions.yml", path: ["speak", p], label: `speak.${p}`, field: "speaks", value: "no" });
    if (orderDiffersOnly(baseSpeaks, mineSpeaks)) orderChanges.push("speaks");
  }

  // starts: entry by entry.
  const mineStarts = mine.starts?.map((d) => moves.definition(d));
  const baseStarts = base.starts?.map((d) => moves.definition(d));
  if (baseStarts === undefined && mineStarts !== undefined) {
    edits.push({ file: "permissions.yml", path: ["start", "*"], label: "start.*", field: "starts", value: "no" });
    for (const d of mineStarts) edits.push({ file: "permissions.yml", path: ["start", d], label: `start.${d}`, field: "starts", value: "yes" });
  } else if (baseStarts !== undefined && mineStarts === undefined) {
    edits.push({ file: "permissions.yml", path: ["start", "*"], label: "start.*", field: "starts", value: "yes" });
  } else if (baseStarts !== undefined && mineStarts !== undefined) {
    const ms = new Set(mineStarts);
    const bs = new Set(baseStarts);
    for (const d of mineStarts) if (!bs.has(d)) edits.push({ file: "permissions.yml", path: ["start", d], label: `start.${d}`, field: "starts", value: "yes" });
    for (const d of baseStarts) if (!ms.has(d)) edits.push({ file: "permissions.yml", path: ["start", d], label: `start.${d}`, field: "starts", value: "no" });
    if (orderDiffersOnly(baseStarts, mineStarts)) orderChanges.push("starts");
  }

  // reads: entry by entry.
  const mineReads = new Set(mine.reads);
  const baseReads = new Set(base.reads);
  for (const r of mine.reads) if (!baseReads.has(r)) edits.push({ file: "context.yml", path: ["reads", r], label: `reads.${r}`, field: "reads", value: "on" });
  for (const r of base.reads) if (!mineReads.has(r)) edits.push({ file: "context.yml", path: ["reads", r], label: `reads.${r}`, field: "reads", value: "off" });
  if (orderDiffersOnly(base.reads, mine.reads)) orderChanges.push("reads");

  // opening: entry by entry.
  const mineOpening = new Set(mine.opening);
  const baseOpening = new Set(base.opening);
  for (const o of mine.opening) if (!baseOpening.has(o)) edits.push({ file: "context.yml", path: ["opening", o], label: `opening.${o}`, field: "opening", value: "on" });
  for (const o of base.opening) if (!mineOpening.has(o)) edits.push({ file: "context.yml", path: ["opening", o], label: `opening.${o}`, field: "opening", value: "off" });
  if (orderDiffersOnly(base.opening, mine.opening)) orderChanges.push("opening");

  // given: entry by entry with marks (`first`, `at-hand`, `first-at-hand`, `on`, `off`).
  const diffGivenList = (baseList: readonly string[], mineList: readonly string[], prefix: readonly string[], labelPrefix: string, fieldName: string): void => {
    const bMap = new Map(baseList.map((raw) => { const g = givenEntry(raw); return [g.name, g.state] as const; }));
    const mMap = new Map(mineList.map((raw) => { const g = givenEntry(raw); return [g.name, g.state] as const; }));
    for (const [name, state] of mMap) {
      if (bMap.get(name) !== state) {
        edits.push({ file: "context.yml", path: [...prefix, name], label: `${labelPrefix}.${name}`, field: fieldName, value: state });
      }
    }
    for (const name of bMap.keys()) {
      if (!mMap.has(name)) {
        edits.push({ file: "context.yml", path: [...prefix, name], label: `${labelPrefix}.${name}`, field: fieldName, value: "off" });
      }
    }
    const baseNames = [...bMap.keys()];
    const mineNames = [...mMap.keys()];
    if (orderDiffersOnly(baseNames, mineNames) && [...mMap].every(([n, s]) => bMap.get(n) === s)) {
      orderChanges.push(fieldName);
    }
  };

  diffGivenList(base.given, mine.given, ["given"], "given", "given");

  // purposes: compare per purpose.
  const minePurposes = mine.purposes ?? {};
  const basePurposes = base.purposes ?? {};
  for (const [purpose, items] of Object.entries(minePurposes)) {
    const baseItems = basePurposes[purpose];
    if (baseItems === undefined) {
      edits.push({ file: "context.yml", path: ["for", purpose, "given", "*"], label: `for.${purpose}.given.*`, field: "purposes", value: "off" });
      for (const raw of items) {
        const g = givenEntry(raw);
        edits.push({ file: "context.yml", path: ["for", purpose, "given", g.name], label: `for.${purpose}.given.${g.name}`, field: "purposes", value: g.state });
      }
    } else if (!sameOrder(baseItems, items)) {
      diffGivenList(baseItems, items, ["for", purpose, "given"], `for.${purpose}.given`, `purposes.${purpose}`);
    }
  }

  return { edits, orderChanges };
}

/** Internal computed split plan for a single whole-file definition. */
interface SplitPlan {
  preview: WholeFileSplitPreview;
  /** Edits that are in force and carried by default. */
  defaultEdits: SplitKeyEdit[];
  /** Edits overridden by a profile or connection effort, carried only if chosen. */
  overriddenEdits: Map<string, SplitKeyEdit>;
  /** Body text to write to `system-prompt.md`, or null if unchanged shipped body. */
  bodyToWrite: string | null;
  /** Whether to set `prompt.identity: "off"` in `context.yml`. */
  identityOff: boolean;
  /** The file's ChatLocation and view path. */
  loc: ChatLocation;
}

/** Computes the exact split plan for one whole-file definition at a user's level. */
async function planSplit(
  deps: SplitDeps,
  user: string,
  where: { loc: ChatLocation; chat: string | null; chats: string[]; level: OwnLevel; path: string; disk: string },
  moves: Moves,
  standing: Awaited<ReturnType<typeof defaultStanding>>,
): Promise<SplitPlan | null> {
  const rawName = wholeFileAgentName(where.path, where.level);
  if (rawName === null) return null;
  const data = await Promise.all([readFile(where.disk), stat(where.disk)]).catch((error: unknown) => {
    if (isMissing(error)) return null;
    throw error;
  });
  if (data === null) return null;
  const held = heldOf(data[0]);
  const mineText = held.text;
  const mtimeMs = data[1].mtimeMs;
  const targetName = moves.definition(rawName);
  const { diffCells, updateAlike } = await treeSettingsOf(where.loc);
  const key = writtenKey(deps.files, where.disk);

  const baseline = await shippedBaselineInfo(deps, user, where.loc, rawName, targetName, moves, standing.written.get(key), mtimeMs, mineText, diffCells, updateAlike);
  const parsedMine = parseWhole(where.path, where.level, rawName, mineText, moves).definition;
  if (parsedMine === undefined) return null;

  let candidateEdits: SplitKeyEdit[];
  let orderChanges: string[] = [];
  let bodyDiffers: boolean;
  let bodyToWrite: string | null;
  let identityOff: boolean;

  if (baseline.known && baseline.baseText !== null) {
    const parsedBase = parseWhole(`${MOUNTS.shipped}.agents/${rawName}.md`, "shipped", rawName, baseline.baseText, moves).definition;
    if (parsedBase !== undefined) {
      const diffed = diffHeaderEdits(parsedMine, parsedBase, moves);
      candidateEdits = diffed.edits;
      orderChanges = diffed.orderChanges;
      const mineBody = splitFile(mineText).body;
      const baseBody = splitFile(baseline.baseText).body;
      bodyDiffers = mineBody.trim() !== baseBody.trim();
      bodyToWrite = bodyDiffers ? mineBody : null;
      identityOff = bodyDiffers;
    } else {
      candidateEdits = wholeAgentEdits(parsedMine, moves);
      bodyDiffers = true;
      bodyToWrite = splitFile(mineText).body;
      identityOff = baseline.shippedExists;
    }
  } else {
    // §8.3: Not known to be made from any shipped text — split whole.
    candidateEdits = wholeAgentEdits(parsedMine, moves);
    bodyDiffers = true;
    bodyToWrite = splitFile(mineText).body;
    identityOff = baseline.shippedExists;
  }

  // Filter header edits by "is in force" (§8.2):
  // - For keys that are settings today: a user folder key at `copyLevel` OR a farther user level overrides it (NOT in force).
  // - For keys that are NOT settings today: only `copyLevel` itself overrides it.
  // - A nearer level's value goes on standing over the key as it stood over the line, so it does NOT block carrying.
  const fartherAndOwn: OwnLevel[] = where.level === "chat" ? ["chat", "character", "global"] : where.level === "character" ? ["character", "global"] : ["global"];
  const ownOnly: OwnLevel[] = [where.level];
  const folders = agentFolderChain(targetName, parsedMine.lane, parsedMine.tier, moves);

  const defaultEdits: SplitKeyEdit[] = [];
  const overriddenEdits = new Map<string, SplitKeyEdit>();
  const overridden: SplitOverrideChoice[] = [];
  const leave: string[] = [];

  // Determine affected chats for profile & connection-effort override checks.
  const placed = (await deps.chats.placed(user)).filter((c) => c.deleted === null);
  const affectedScopes: { label: string; loc: ChatLocation; nearerLevels: OwnLevel[] }[] =
    where.level === "chat"
      ? [{ label: where.chat ?? where.loc.chat ?? "this chat", loc: where.loc, nearerLevels: [] }]
      : where.level === "character"
        ? placed
            .filter((c) => c.character === where.loc.character)
            .map((c) => ({ label: c.chat, loc: { files: deps.files, character: c.character, chat: c.folder }, nearerLevels: ["chat" as const] }))
        : placed.length > 0
          ? placed.map((c) => ({ label: c.chat, loc: { files: deps.files, character: c.character, chat: c.folder }, nearerLevels: ["chat" as const, "character" as const] }))
          : [{ label: "global", loc: { files: deps.files, character: null, chat: null }, nearerLevels: [] }];

  for (const edit of candidateEdits) {
    const checkLevels = isSettingToday(edit) ? fartherAndOwn : ownOnly;
    const overriddenBy = await findUserFolderOverride(where.loc, checkLevels, folders, edit.file, edit.path);
    if (overriddenBy !== null) {
      leave.push(`${edit.label} (overridden by ${overriddenBy})`);
      continue;
    }

    // Check profile and connection-effort overrides in affected chats for `connection` and `effort`.
    if (edit.file === "config.yml" && (edit.path[0] === "connection" || edit.path[0] === "effort") && typeof edit.value === "string") {
      const cfgKey = edit.path[0];
      const profileChats: string[] = [];
      const connEffortChats: string[] = [];
      for (const scope of affectedScopes) {
        // If a nearer user level already overrides this key in that chat, that nearer level keeps standing over it.
        if (scope.nearerLevels.length > 0) {
          const nearer = await findUserFolderOverride(scope.loc, scope.nearerLevels, folders, "config.yml", [cfgKey]);
          if (nearer !== null) continue;
        }
        const activeProfile = await activeProfileFor(scope.loc);
        const profileVal = activeProfile === null ? null : await profileValueFor(deps.files, activeProfile, folders, cfgKey);
        if (profileVal !== null) {
          profileChats.push(scope.label);
          continue;
        }
        if (cfgKey === "effort") {
          const profileConn = activeProfile === null ? null : await profileValueFor(deps.files, activeProfile, folders, "connection");
          const resolvedConn = profileConn ?? parsedMine.model ?? null;
          if (await connectionEffortSetFor(scope.loc, resolvedConn)) {
            connEffortChats.push(scope.label);
          }
        }
      }
      const allChats = [...new Set([...profileChats, ...connEffortChats])];
      if (allChats.length > 0) {
        const by: SplitOverrideChoice["by"] = profileChats.length > 0 && connEffortChats.length > 0 ? "both" : profileChats.length > 0 ? "profile" : "connection-effort";
        overridden.push({
          key: cfgKey,
          field: cfgKey === "connection" ? "model" : "effort",
          value: edit.value,
          chats: allChats,
          by,
          warning: `In ${allChats.join(", ")}, ${by === "profile" ? "a profile" : by === "connection-effort" ? "a connection's effort setting" : "a profile or connection effort setting"} overrides ${edit.field}. Carrying ${cfgKey} as a key will stand over both.`,
        });
        overriddenEdits.set(cfgKey, edit);
        leave.push(`${edit.label} (overridden in ${allChats.join(", ")})`);
        continue;
      }
    }

    defaultEdits.push(edit);
  }

  for (const field of orderChanges) {
    leave.push(`${field} order (not carried)`);
  }
  if (baseline.known && !bodyDiffers) {
    leave.push("body (unchanged from shipped)");
  }

  const carryLabels = [...defaultEdits.map((e) => e.label), ...(bodyToWrite !== null ? ["system-prompt.md"] : []), ...(identityOff ? ["prompt.identity: off"] : [])];
  const carryText = carryLabels.length === 0 ? "nothing" : carryLabels.join(", ");
  const leaveText = leave.length === 0 ? "nothing" : leave.join(", ");
  const summary = `Split into its own files would carry: ${carryText}. It would leave: ${leaveText}.`;

  // Clean for "Bring all up to date":
  // - Known shipped copy with unchanged body and no ambiguous profile/connection-effort override, OR
  // - Custom user agent with no shipped namesake at all and no ambiguous profile/connection-effort override.
  const clean = overridden.length === 0 && ((baseline.known && !bodyDiffers) || (!baseline.known && !baseline.shippedExists));

  const preview: WholeFileSplitPreview = {
    chat: where.level === "global" ? null : where.chat,
    chats: where.chats,
    path: where.path,
    level: where.level,
    character: where.level === "global" ? null : where.loc.character,
    folder: where.level === "chat" ? where.loc.chat : null,
    name: rawName,
    targetName,
    hash: held.hash,
    known: baseline.known,
    shippedExists: baseline.shippedExists,
    clean,
    carry: carryLabels,
    leave,
    overridden,
    orderChanges,
    bodyDiffers,
    shippedParts: baseline.shippedParts,
    summary,
    ...(parsedMine.speaks !== undefined ? { speaks: parsedMine.speaks } : {}),
    ...(parsedMine.starts !== undefined ? { starts: [...parsedMine.starts] } : {}),
  };

  return { preview, defaultEdits, overriddenEdits, bodyToWrite, identityOff, loc: where.loc };
}

/** Lists all whole-file definitions at user levels (`global`, and `chat`'s character & chat levels, or all placed chats when `chat` is null). */
export async function listWholeFileSplits(deps: SplitDeps, user: string, chat: string | null): Promise<WholeFileSplitPreview[]> {
  const moves = readMoved(await readMovedNames(deps.files));
  const standing = await defaultStanding(deps.db, user);
  const layers = treeLayers();
  const out: WholeFileSplitPreview[] = [];

  const scanLevel = async (loc: ChatLocation, level: OwnLevel, levelChat: string | null, chats: string[]): Promise<void> => {
    const layer = layers.find((l) => l.level === level);
    const agentsFolder = layer?.folders.agents;
    const base = levelBase(loc, level);
    if (agentsFolder === undefined || base === null) return;
    const agentsDisk = join(loc.files, ...base, agentsFolder);
    let entries;
    try {
      entries = await readdir(agentsDisk, { withFileTypes: true });
    } catch (error) {
      if (isMissing(error)) return;
      throw error;
    }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (!entry.isFile() || entry.isSymbolicLink() || !entry.name.endsWith(".md")) continue;
      const path = viewPath(level, [agentsFolder, entry.name]);
      if (!isWholeFileDefinitionPath(path, level)) continue;
      const plan = await planSplit(deps, user, { loc, chat: levelChat, chats, level, path, disk: join(agentsDisk, entry.name) }, moves, standing);
      if (plan !== null) out.push(plan.preview);
    }
  };

  const shared: ChatLocation = { files: deps.files, character: null, chat: null };
  await scanLevel(shared, "global", null, []);

  const placed = (await deps.chats.placed(user)).filter((c) => c.deleted === null);
  const characters = new Set<string>();
  for (const c of chat === null ? placed : placed.filter((p) => p.chat === chat)) {
    const loc: ChatLocation = { files: deps.files, character: c.character, chat: c.folder };
    if (!characters.has(c.character)) {
      characters.add(c.character);
      await scanLevel(loc, "character", c.chat, placed.filter((p) => p.character === c.character).map((p) => p.chat));
    }
    await scanLevel(loc, "chat", c.chat, [c.chat]);
  }

  return out;
}

/** Computes the split preview for one specific whole-file definition path. */
export async function previewWholeFileSplit(
  deps: SplitDeps,
  user: string,
  ask: { chat: string | null; path: string; level?: OwnLevel },
): Promise<WholeFileSplitPreview> {
  const plan = await resolvePlan(deps, user, ask);
  return plan.preview;
}

async function resolvePlan(
  deps: SplitDeps,
  user: string,
  ask: { chat: string | null; path: string; level?: OwnLevel },
): Promise<SplitPlan> {
  const loc = await deps.own.locationOf(user, ask.chat);
  const found = await deps.own.found(loc, ask.path);
  if (found.is !== "file") throw new RouteError(404, `The tree has no file ${found.path}.`);
  if (found.level === "shipped") throw new RouteError(400, "A shipped definition cannot be split: split your own whole-file copy instead.");
  const level = ask.level ?? found.level;
  if (!isWholeFileDefinitionPath(found.path, level)) {
    throw new RouteError(400, `${found.path} is not a whole-file agent definition from an earlier build.`);
  }
  const placed = (await deps.chats.placed(user)).filter((c) => c.deleted === null);
  const chats = level === "global" ? [] : level === "chat" && ask.chat !== null ? [ask.chat] : placed.filter((c) => c.character === loc.character).map((c) => c.chat);
  const moves = readMoved(await readMovedNames(deps.files));
  const standing = await defaultStanding(deps.db, user);
  const plan = await planSplit(deps, user, { loc, chat: level === "global" ? null : ask.chat, chats, level, path: found.path, disk: found.disk }, moves, standing);
  if (plan === null) throw new RouteError(409, `${found.path} could not be parsed as an agent definition.`);
  return plan;
}

/**
 * Splits a user's whole-file definition into `<agents>/<targetName>/` at the copy's level (`4.01-definitions.md`
 * §8.2 & §8.3), keeping only in-force differences (plus any explicitly chosen overridden lines via `carry` /
 * `carryOverridden`), writing `system-prompt.md` + `prompt.identity: "off"` when a shipped copy's body differs,
 * and removing the `.md` copy while ALWAYS preserving it as a file version regardless of `files.versionsKept`.
 */
export async function splitWholeFile(
  deps: SplitDeps,
  user: string,
  ask: { chat: string | null; path: string; level?: OwnLevel; expect?: string; carry?: readonly string[]; carryOverridden?: boolean },
): Promise<WholeFileSplitResult> {
  const plan = await resolvePlan(deps, user, ask);
  const { preview, loc } = plan;
  if (ask.expect !== undefined && preview.hash !== ask.expect) {
    throw new RouteError(409, `${preview.path} has changed since it was read: nothing was split.`, { hash: preview.hash });
  }

  const chosen = new Set((ask.carry ?? []).map((s) => s.trim().toLowerCase()));
  const edits: SplitKeyEdit[] = [...plan.defaultEdits];
  const carried = [...preview.carry];
  const left = [...preview.leave];

  for (const [key, edit] of plan.overriddenEdits) {
    const picked = ask.carryOverridden === true || chosen.has(key) || chosen.has(edit.field);
    if (picked) {
      edits.push(edit);
      carried.push(edit.label);
      const idx = left.findIndex((l) => l.startsWith(`${edit.label} (`));
      if (idx >= 0) left.splice(idx, 1);
    }
  }

  const layers = treeLayers();
  const agentsFolder = layers.find((l) => l.level === preview.level)?.folders.agents;
  if (agentsFolder === undefined) throw new RouteError(400, `The ${preview.level} level has no agents folder.`);

  // Group YAML edits by target file inside `<agents>/<targetName>/`.
  const byFile = new Map<SplitKeyEdit["file"], { path: string[]; value: YamlValue }[]>();
  for (const edit of edits) {
    const list = byFile.get(edit.file) ?? [];
    list.push({ path: edit.path, value: edit.value });
    byFile.set(edit.file, list);
  }
  if (plan.identityOff) {
    const list = byFile.get("context.yml") ?? [];
    list.push({ path: ["prompt", "identity"], value: "off" });
    byFile.set("context.yml", list);
  }

  const written: string[] = [];
  for (const [file, fileEdits] of byFile) {
    const targetPath = viewPath(preview.level, [agentsFolder, preview.targetName, file]);
    const res = await deps.own.writeYamlKeys(user, loc, targetPath, preview.level, fileEdits);
    if (res.changed) written.push(res.path);
  }

  if (plan.bodyToWrite !== null) {
    const bodyPath = viewPath(preview.level, [agentsFolder, preview.targetName, "system-prompt.md"]);
    const saved = await deps.own.writeAsUser(user, loc, bodyPath, preview.level, plan.bodyToWrite);
    written.push(saved);
  }

  // Remove the `.md` copy and ALWAYS keep it as a version regardless of `files.versionsKept`.
  const at = await deps.own.found(loc, preview.path);
  const version = await deps.own.removeKeepingVersion(user, loc, at, ask.expect ?? preview.hash);

  return {
    path: preview.path,
    level: preview.level,
    chat: preview.chat,
    name: preview.name,
    targetName: preview.targetName,
    written,
    removed: preview.path,
    version,
    bodyKept: plan.bodyToWrite !== null,
    shippedParts: preview.shippedParts,
    carried,
    left,
    overridden: preview.overridden,
  };
}
