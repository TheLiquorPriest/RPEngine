// §8.1. Read earlier RPE configuration through the mounted levels. The tree
// owns writing, versioning and recording each value once it has a destination.
import type { FilesPort, RunScope } from "rp-harness/contracts";
import { movesOf } from "rp-harness/helpers";
import type { UnreadKey, RunsOnCompared } from "../../shared/host-contracts";
import { isRecord, safeKey, type JsonValue } from "../../shared/json";
import { agentSettingTarget, selectorToFolder } from "../../tree";

const fields = (raw: unknown) => isRecord(raw) ? raw : {};
const validFolder = (name: string) => safeKey(name) && /^[\w-]+(?:\.[\w-]+)*$/.test(name);
type Item = UnreadKey & { reason?: string };
type Part = { header: Record<string, unknown> };

export async function earlierSettings(files: FilesPort, scope: RunScope, items?: Map<string, Part>) {
  const [layers, carried, moved] = await Promise.all([files.layers(scope), files.carried?.(scope), files.moved?.(scope)]);
  const moves = movesOf(moved);
  // A standing override alone needs its own agent header. Do not load other
  // definitions, tools or guidance when inspecting config keys.
  async function isStanding(key: string) {
    if (/^(character|ensemble):.+$/.test(key)) return true;
    if (items) return !!items.get(key + "/agent")?.header.standing;
    if (!validFolder(key)) return false;
    for (const layer of [...layers].reverse()) {
      if (!layer.folders?.agents) continue;
      const path = layer.mount + layer.folders.agents + "/" + key + "/agent";
      for (const ext of [".yml", ".yaml", ".md"]) {
        const row = await files.read(scope, path + ext);
        if (row.status !== "read") continue;
        try {
          const raw = ext === ".md" ? /^---\r?\n([\s\S]*?)\r?\n---/.exec(row.text)?.[1] ?? "" : row.text;
          const header = fields(Bun.YAML.parse(raw));
          if ("standing" in header) return !!header.standing;
        } catch { /* The tree reports invalid YAML. */ }
      }
    }
    return false;
  }
  const unread: Item[] = [];
  const prior = new Map<string, Record<string, unknown>>();
  for (const { level, config, mount } of layers) {
    if (!config || level === "shipped") continue;
    const path = mount + config;
    const row = await files.read(scope, path);
    if (row.status !== "read") continue;
    let root;
    try { root = fields(Bun.YAML.parse(row.text)); }
    catch { continue; } // The tree reports the unreadable file.
    function note(key: string[], raw: unknown, places?: Item["places"], why = "is invalid or unsupported and was carried nowhere.") {
      if (carried?.some(c => c.level === level && Bun.deepEquals(c.key, key) && Bun.deepEquals(c.value, raw))) return;
      const entry = { level, path, key, value: raw as JsonValue };
      unread.push(places?.length ? { ...entry, places } : { ...entry, reason: "\x60" + key.join(".") + "\x60 " + why });
    }
    for (const [name, value] of Object.entries(fields(root.agents))) {
      const agent = moves.definition(name);
      const earlier = prior.get(agent) ?? {};
      if (value === null) {
        prior.set(agent, Object.fromEntries(Object.keys(earlier).map(k => [k, null])));
        note(["agents", name], value);
        continue;
      }
      prior.set(agent, { ...earlier, ...fields(value) });
      for (const [key, entry] of Object.entries(fields(value))) {
        const parts = ["agents", name, key];
        const add = (sub: string[], raw: unknown) => {
          const target = agentSettingTarget("agents.<definition>." + [key, ...sub].join("."));
          const valid = validFolder(agent) && key !== "hearsAtWork" && sub.every(safeKey)
            && (key !== "effort" || raw === null || ["off", "minimal", "low", "medium", "high", "xhigh", "max"].includes(String(raw)));
          note([...parts, ...sub], raw, !target || !valid ? undefined : [
            { file: agent + "/" + target.file, key: target.path.join("."), value: raw as JsonValue },
          ]);
        };
        if (["sampling", "limits", "jobs", "sizes"].includes(key)) {
          if (entry === null && validFolder(agent)) {
            note(parts, entry, [{ file: agent + (key === "sizes" ? "/context.yml" : "/config.yml"), key, value: null }]);
          } else if (isRecord(entry)) {
            for (const [sub, raw] of Object.entries(entry)) add([sub], raw);
          } else note(parts, entry);
        } else add([], entry);
      }
    }
    for (const [key, entry] of Object.entries(fields(root.standing))) {
      const profile = fields(entry).profile;
      const standing = await isStanding(key);
      note(["standing", key], entry, standing && safeKey(key) && (profile === null || typeof profile === "string")
        ? [{ file: "_all/config.yml", key: "session." + key + ".profile", value: profile }] : undefined,
        "has no standing agent or valid profile to carry.");
    }
    if (root.profiles !== undefined && level !== "global") {
      note(["profiles"], root.profiles, undefined, "belongs in your own level's file.");
    } else for (const [profile, rows] of Object.entries(fields(root.profiles))) {
      for (const [selector, section] of Object.entries(fields(rows))) {
        const folder = selectorToFolder(moves.definition(selector));
        const values = Object.entries(fields(section));
        const valid = validFolder(folder) && values.every(([key]) => ["connection", "model", "effort"].includes(key));
        note(["profiles", profile, selector], section, valid ? values.map(([key, raw]) =>
          ({ profile, file: folder + "/config.yml", key, value: raw as JsonValue })) : undefined);
      }
    }
  }
  return { unread, prior };
}

// Compare user choices to the files after carry, including purpose-specific overrides.
export function compareSettings(prior: Map<string, Record<string, unknown>>, items: Map<string, Part>) {
  const differing: RunsOnCompared[] = [];
  for (const [agent, before] of prior) {
    const after = items.get(agent + "/config")?.header ?? {};
    const compare = (key: string, today: unknown, now: unknown, purpose?: string) => {
      if (today === undefined || now === undefined || Bun.deepEquals(today, now)) return;
      differing.push({ agent, run: purpose ? { purpose } : {}, differ: [{ key, today: today as JsonValue, now: now as JsonValue }] });
    };
    for (const key of ["connection", "model", "effort", "deferred", "cacheRetention"]) compare(key, before[key], after[key]);
    const skills = items.get(agent + "/skills")?.header;
    for (const [purpose, override] of Object.entries(fields(skills?.for))) {
      for (const [name, now] of Object.entries(fields(fields(override).skills))) compare("skills." + name, fields(before.skills)[name], now, purpose);
    }
  }
  return differing;
}
