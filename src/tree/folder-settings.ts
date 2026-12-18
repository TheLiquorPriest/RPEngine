// Folder-backed per-agent, standing-session, and profile settings (`4.01-definitions.md` §6, §8.1;
// `4.01-tasks.md` §4.64 (c)-(d)):
//
// - Reads and writes `agents.<definition>.*` keys directly in each agent's folder YAML files
//   (`agent.yml`, `config.yml`, `skills.yml`, `context.yml`) at the chosen level (`global`,
//   `character`, `chat`), via `OwnFiles.writeYamlKeys` so untouched lines and comments stay intact
//   and earlier versions are kept.
// - Reads and writes `standing.<key>.profile` in `_all/config.yml` under `session.<key>.profile`.
// - Reads, writes, renames, and removes profiles in `.profiles/<slug>/` (`profile.yml` with `name`,
//   and `<folder>/config.yml` per selector), never writing legacy `profiles.*` or `agents.*` keys
//   into `RPE-global.yml` or `RPE.yml`.

import { readdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import type { JsonValue, LayerLevel } from "rp-harness/contracts";
import { RouteError } from "../app";
import { isMissing, readText } from "../app/disk";
import type { FolderSettingEntry, FolderSettingsRead, FolderSettingsStore, FolderSettingWrite } from "../app/settings-routes";
import type { YamlValue } from "../shared/definition-file";
import { isRecord } from "../shared/json";
import { GLOBAL_FOLDERS, slug } from "./layout";
import type { OwnFiles } from "./own-files";
import { type ChatLocation, levelBase, treeLayers, viewPath } from "./view";

const USER_LEVELS: readonly ("global" | "character" | "chat")[] = ["global", "character", "chat"];
const PROFILE_FIELDS = ["connection", "model", "effort"] as const;
const CONFIG_SCALARS = ["connection", "model", "effort", "cacheRetention", "deferred"] as const;
const LIMITS_KEYS = ["calls", "tokensIn", "tokensOut", "seconds", "callTokensIn", "callTokensOut", "callSeconds", "toolRounds", "toolsPerAnswer", "toolsAtOnce", "messages"] as const;
const SAMPLING_KEYS = ["temperature", "topP", "topK", "frequencyPenalty", "presencePenalty", "repetitionPenalty"] as const;
const SIZES_KEYS = ["thinkingCrosses", "tellTokens", "tellAtSceneEnd", "compactAtCloseTokens", "compactAtWorkTokens"] as const;

/** Whether an agent folder name is a shared folder (`_all`, `_tier.*`, `_lane.*`). */
function isSharedFolder(name: string): boolean {
  return name === "_all" || name.startsWith("_tier.") || name.startsWith("_lane.");
}

/** Maps a profile selector (`*`, `lane:<l>`, `tier:<t>`, `<agent>`) to its profile subfolder name. */
export function selectorToFolder(selector: string): string {
  if (selector === "*") return "_all";
  if (selector.startsWith("lane:")) return `_lane.${selector.slice("lane:".length)}`;
  if (selector.startsWith("tier:")) return `_tier.${selector.slice("tier:".length)}`;
  return selector;
}

/** Maps a profile subfolder name (`_all`, `_lane.<l>`, `_tier.<t>`, `<agent>`) back to its selector. */
export function folderToSelector(folder: string): string {
  if (folder === "_all") return "*";
  if (folder.startsWith("_lane.")) return `lane:${folder.slice("_lane.".length)}`;
  if (folder.startsWith("_tier.")) return `tier:${folder.slice("_tier.".length)}`;
  return folder;
}

/** Maps a per-agent setting pattern (`agents.<definition>.*`) to its agent folder YAML file and key path. */
export function agentSettingTarget(pattern: string): { file: "agent.yml" | "config.yml" | "skills.yml" | "context.yml"; path: string[] } | null {
  const prefix = "agents.<definition>.";
  if (!pattern.startsWith(prefix)) return null;
  const rest = pattern.slice(prefix.length);
  if (rest === "hearsAtWork") return { file: "agent.yml", path: ["hearsAtWork"] };
  if (rest === "skills") return { file: "skills.yml", path: ["skills"] };
  if (rest === "jobs.profile") return { file: "config.yml", path: ["as", "job", "profile"] };
  if (rest === "jobs.atOnce") return { file: "config.yml", path: ["jobs", "atOnce"] };
  if (rest.startsWith("limits.")) return { file: "config.yml", path: ["limits", rest.slice("limits.".length)] };
  if (rest.startsWith("sampling.")) return { file: "config.yml", path: ["sampling", rest.slice("sampling.".length)] };
  if (rest.startsWith("sizes.")) return { file: "context.yml", path: ["sizes", rest.slice("sizes.".length)] };
  if ((CONFIG_SCALARS as readonly string[]).includes(rest)) return { file: "config.yml", path: [rest] };
  return null;
}

/** Parses a YAML file as a plain mapping; null if missing or not a mapping. */
async function readYaml(disk: string): Promise<Record<string, unknown> | null> {
  const text = await readText(disk);
  if (text === null || text.trim() === "") return null;
  try {
    const parsed = Bun.YAML.parse(text);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** Lists profile folders in `.profiles/` with their resolved display name and folder slug. */
async function listProfileDirs(filesRoot: string): Promise<{ slug: string; name: string; disk: string }[]> {
  const profilesDir = join(filesRoot, GLOBAL_FOLDERS.profiles);
  let entries: string[];
  try {
    entries = (await readdir(profilesDir, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name).sort();
  } catch (error) {
    if (isMissing(error)) return [];
    throw error;
  }
  const out: { slug: string; name: string; disk: string }[] = [];
  for (const dir of entries) {
    const disk = join(profilesDir, dir);
    const meta = await readYaml(join(disk, "profile.yml"));
    const name = typeof meta?.name === "string" && meta.name.trim() !== "" ? meta.name.trim() : dir;
    out.push({ slug: dir, name, disk });
  }
  return out;
}

/** Finds an existing profile folder's slug for `profileName`, or allocates a new unused slug. */
async function resolveOrAllocateProfileSlug(filesRoot: string, profileName: string, assigned: Map<string, string>): Promise<string> {
  const cached = assigned.get(profileName);
  if (cached !== undefined) return cached;
  const existing = await listProfileDirs(filesRoot);
  const found = existing.find((p) => p.name === profileName);
  if (found !== undefined) {
    assigned.set(profileName, found.slug);
    return found.slug;
  }
  const taken = new Set([...existing.map((p) => p.slug), ...assigned.values()]);
  const base = slug(profileName) || "profile";
  let candidate = base;
  let n = 2;
  while (taken.has(candidate)) candidate = `${base}-${n++}`;
  assigned.set(profileName, candidate);
  return candidate;
}

/** Reads every folder-backed setting (per-agent, standing session, and profile) across user levels for `loc`. */
export async function readFolderSettings(loc: ChatLocation): Promise<FolderSettingsRead> {
  const definitions = new Map<string, Map<string, FolderSettingEntry[]>>();
  const standing = new Map<string, FolderSettingEntry[]>();
  const profiles = new Map<string, Map<string, { file: string; fields: Record<string, JsonValue> }>>();

  const addDef = (pattern: string, agent: string, entry: FolderSettingEntry): void => {
    const byAgent = definitions.get(pattern) ?? new Map<string, FolderSettingEntry[]>();
    const list = byAgent.get(agent) ?? [];
    list.push(entry);
    byAgent.set(agent, list);
    definitions.set(pattern, byAgent);
  };

  const layers = treeLayers();
  for (const level of USER_LEVELS) {
    const layer = layers.find((l) => l.level === level);
    const agentsFolder = layer?.folders.agents;
    const base = levelBase(loc, level);
    if (agentsFolder === undefined || base === null) continue;
    const agentsDisk = join(loc.files, ...base, agentsFolder);
    let dirs: string[];
    try {
      dirs = (await readdir(agentsDisk, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name).sort();
    } catch (error) {
      if (isMissing(error)) continue;
      throw error;
    }

    // `_all/config.yml` -> `session.<key>.profile` (`standing.<key>.profile`)
    if (dirs.includes("_all")) {
      const allCfg = await readYaml(join(agentsDisk, "_all", "config.yml"));
      const sessions = allCfg !== null && isRecord(allCfg.session) ? allCfg.session : null;
      if (sessions !== null) {
        const file = viewPath(level, [agentsFolder, "_all", "config.yml"]);
        for (const [sessionKey, sec] of Object.entries(sessions)) {
          if (isRecord(sec) && Object.hasOwn(sec, "profile")) {
            const list = standing.get(sessionKey) ?? [];
            list.push({ level, file, value: (sec.profile ?? null) as JsonValue });
            standing.set(sessionKey, list);
          }
        }
      }
    }

    for (const agent of dirs) {
      if (isSharedFolder(agent)) continue;
      const agentDisk = join(agentsDisk, agent);

      // `agent.yml`: `hearsAtWork`
      const agentYml = await readYaml(join(agentDisk, "agent.yml"));
      if (agentYml !== null && Object.hasOwn(agentYml, "hearsAtWork")) {
        addDef("agents.<definition>.hearsAtWork", agent, {
          level,
          file: viewPath(level, [agentsFolder, agent, "agent.yml"]),
          value: (agentYml.hearsAtWork ?? null) as JsonValue,
        });
      }

      // `config.yml`: scalars, limits, sampling, jobs.atOnce, as.job.profile
      const cfgYml = await readYaml(join(agentDisk, "config.yml"));
      if (cfgYml !== null) {
        const file = viewPath(level, [agentsFolder, agent, "config.yml"]);
        for (const key of CONFIG_SCALARS) {
          if (Object.hasOwn(cfgYml, key)) {
            addDef(`agents.<definition>.${key}`, agent, { level, file, value: (cfgYml[key] ?? null) as JsonValue });
          }
        }
        if (isRecord(cfgYml.limits)) {
          for (const key of LIMITS_KEYS) {
            if (Object.hasOwn(cfgYml.limits, key)) {
              addDef(`agents.<definition>.limits.${key}`, agent, { level, file, value: (cfgYml.limits[key] ?? null) as JsonValue });
            }
          }
        }
        if (isRecord(cfgYml.sampling)) {
          for (const key of SAMPLING_KEYS) {
            if (Object.hasOwn(cfgYml.sampling, key)) {
              addDef(`agents.<definition>.sampling.${key}`, agent, { level, file, value: (cfgYml.sampling[key] ?? null) as JsonValue });
            }
          }
        }
        if (isRecord(cfgYml.jobs) && Object.hasOwn(cfgYml.jobs, "atOnce")) {
          addDef("agents.<definition>.jobs.atOnce", agent, { level, file, value: (cfgYml.jobs.atOnce ?? null) as JsonValue });
        }
        if (isRecord(cfgYml.as) && isRecord(cfgYml.as.job) && Object.hasOwn(cfgYml.as.job, "profile")) {
          addDef("agents.<definition>.jobs.profile", agent, { level, file, value: (cfgYml.as.job.profile ?? null) as JsonValue });
        }
      }

      // `skills.yml`: `skills`
      const skillsYml = await readYaml(join(agentDisk, "skills.yml"));
      if (skillsYml !== null && Object.hasOwn(skillsYml, "skills")) {
        addDef("agents.<definition>.skills", agent, {
          level,
          file: viewPath(level, [agentsFolder, agent, "skills.yml"]),
          value: (skillsYml.skills ?? null) as JsonValue,
        });
      }

      // `context.yml`: `sizes.*`
      const ctxYml = await readYaml(join(agentDisk, "context.yml"));
      if (ctxYml !== null && isRecord(ctxYml.sizes)) {
        const file = viewPath(level, [agentsFolder, agent, "context.yml"]);
        for (const key of SIZES_KEYS) {
          if (Object.hasOwn(ctxYml.sizes, key)) {
            addDef(`agents.<definition>.sizes.${key}`, agent, { level, file, value: (ctxYml.sizes[key] ?? null) as JsonValue });
          }
        }
      }
    }
  }

  // Global `.profiles/<slug>/`: `profile.yml` + `<folder>/config.yml`
  for (const prof of await listProfileDirs(loc.files)) {
    const rows = profiles.get(prof.name) ?? new Map<string, { file: string; fields: Record<string, JsonValue> }>();
    let subdirs: string[];
    try {
      subdirs = (await readdir(prof.disk, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name).sort();
    } catch (error) {
      if (isMissing(error)) continue;
      throw error;
    }
    for (const folder of subdirs) {
      const cfg = await readYaml(join(prof.disk, folder, "config.yml"));
      if (cfg === null) continue;
      const fields: Record<string, JsonValue> = {};
      for (const f of PROFILE_FIELDS) {
        if (Object.hasOwn(cfg, f)) fields[f] = (cfg[f] ?? null) as JsonValue;
      }
      if (Object.keys(fields).length > 0) {
        rows.set(folderToSelector(folder), {
          file: viewPath("global", [GLOBAL_FOLDERS.profiles, prof.slug, folder, "config.yml"]),
          fields,
        });
      }
    }
    profiles.set(prof.name, rows);
  }

  return { definitions, standing, profiles };
}

/** Creates the `FolderSettingsStore` backed by `OwnFiles` for `settingsRoutes`. */
export function folderSettingsStore(deps: { files: string; own(): OwnFiles }): FolderSettingsStore {
  return {
    async read(user, chat) {
      const own = deps.own();
      const loc = await own.locationOf(user, chat);
      return await readFolderSettings(loc);
    },

    async write(user, level, chat, writes) {
      if (writes.length === 0) return;
      const own = deps.own();
      const needsChat = level === "chat" || level === "character";
      const loc = await own.locationFor(user, needsChat ? chat : null);
      const layer = treeLayers().find((l) => l.level === level);
      const agentsFolder = layer?.folders.agents;
      const editsByPath = new Map<string, { level: LayerLevel; path: string; edits: { path: string[]; value: YamlValue | undefined }[] }>();
      const addEdit = (targetLevel: LayerLevel, targetPath: string, keyPath: string[], value: YamlValue | undefined): void => {
        const existing = editsByPath.get(targetPath);
        if (existing !== undefined) existing.edits.push({ path: keyPath, value });
        else editsByPath.set(targetPath, { level: targetLevel, path: targetPath, edits: [{ path: keyPath, value }] });
      };

      const assignedSlugs = new Map<string, string>();
      const profileMetaWritten = new Set<string>();
      const removedProfileFolders: string[] = [];

      for (const w of writes) {
        if (w.kind === "definition") {
          if (agentsFolder === undefined) throw new RouteError(400, `The ${level} level has no agents folder.`);
          const agent = w.names[0];
          const target = agentSettingTarget(w.pattern);
          if (agent === undefined || target === null) throw new RouteError(400, `RPE has no agent folder target for "${w.pattern}".`);
          const targetPath = viewPath(level, [agentsFolder, agent, target.file]);
          addEdit(level, targetPath, target.path, w.value as YamlValue | undefined);
        } else if (w.kind === "standing") {
          if (agentsFolder === undefined) throw new RouteError(400, `The ${level} level has no agents folder.`);
          const sessionKey = w.names[0];
          if (sessionKey === undefined) throw new RouteError(400, `RPE has no standing session target for "${w.pattern}".`);
          const targetPath = viewPath(level, [agentsFolder, "_all", "config.yml"]);
          addEdit(level, targetPath, ["session", sessionKey, "profile"], w.value as YamlValue | undefined);
        } else if (w.kind === "profile") {
          if (level !== "global") throw new RouteError(400, "Profiles live at the global level alone.");
          const [profileName, selector] = w.names;
          const field = w.pattern.split(".").at(-1);
          if (profileName === undefined || selector === undefined || field === undefined) {
            throw new RouteError(400, `RPE cannot write profile setting "${w.pattern}".`);
          }
          const pSlug = await resolveOrAllocateProfileSlug(deps.files, profileName, assignedSlugs);
          const folder = selectorToFolder(selector);
          if (w.value !== undefined && !profileMetaWritten.has(pSlug)) {
            profileMetaWritten.add(pSlug);
            addEdit("global", viewPath("global", [GLOBAL_FOLDERS.profiles, pSlug, "profile.yml"]), ["name"], profileName);
          }
          const targetPath = viewPath("global", [GLOBAL_FOLDERS.profiles, pSlug, folder, "config.yml"]);
          addEdit("global", targetPath, [field], w.value as YamlValue | undefined);
          if (w.value === undefined) {
            removedProfileFolders.push(join(deps.files, GLOBAL_FOLDERS.profiles, pSlug, folder));
          }
        }
      }

      for (const target of editsByPath.values()) {
        await own.writeYamlKeys(user, loc, target.path, target.level, target.edits);
      }

      // Clean up empty row folders after removing row keys from a profile.
      for (const dir of new Set(removedProfileFolders)) {
        try {
          const left = await readdir(dir);
          if (left.length === 0) await rm(dir, { recursive: true, force: true });
        } catch {
          // Ignore missing or non-empty directory.
        }
      }
    },

    async renameProfile(user, profile, to) {
      const existing = await listProfileDirs(deps.files);
      const found = existing.find((p) => p.name === profile);
      if (found === undefined) throw new RouteError(404, `There is no profile ${profile}.`);
      if (to !== null) {
        if (to.includes(".")) throw new RouteError(400, `A profile's name holds no dot, and ${to} has one: choose a name without.`);
        if (existing.some((p) => p.name === to)) throw new RouteError(400, `A profile named ${to} is there already: choose another name, or remove it first.`);
      }
      if (to === null) {
        await rm(found.disk, { recursive: true, force: true });
        return;
      }
      const own = deps.own();
      const loc = await own.locationOf(user, null);
      await own.writeYamlKeys(user, loc, viewPath("global", [GLOBAL_FOLDERS.profiles, found.slug, "profile.yml"]), "global", [{ path: ["name"], value: to }]);
      const desiredSlug = slug(to) || "profile";
      if (desiredSlug !== found.slug && !existing.some((p) => p.slug === desiredSlug)) {
        const nextDisk = join(deps.files, GLOBAL_FOLDERS.profiles, desiredSlug);
        await rename(found.disk, nextDisk).catch(() => undefined);
      }
    },
  };
}
