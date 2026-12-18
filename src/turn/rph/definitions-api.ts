// PLAN §§1,3. Read the same mounted tree the Files page edits, including per-key
// overrides in agent folders, profiles, settings, skills, workflows, and Read-Plane
// open-session snapshots. Never resolve a path supplied by the caller on disk.
import type * as Api from "../../shared/api";
import { earlierSettings, compareSettings } from "./carried-settings";
import type { GeneralRunView, RunAs, UnreadKey } from "../../shared/host-contracts";
import { YAML } from "bun";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { SHIPPED_GUIDANCE, parseDefinition, readList } from "rp-harness/helpers";
import { McpClientManager, OwnerGate, builtinProviders, createCredentialStore, createRphModels, getSupportedThinkingLevels, tokens, type McpHost } from "rp-harness";
import type { FilesPort, LayerLevel, RunScope } from "rp-harness/contracts";
import { OneAtATime } from "../../app/disk";
import type { App } from "../../app";
import { loadGuidance } from "../../app/guidance";
import { isRecord } from "../../shared/json";
import { NO_CHAT } from "../../tree";
import { BG_CONTEXT } from "../../tree/ranged";
import { connectionDocuments } from "./models-api";
import type { RphService } from "./service";

const EFFORTS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const satisfies readonly Api.Effort[];
const TOOLS_AS = ["auto", "native", "text"] as const;
const SKILL_MODES = ["always", "brief", "listed", "when", "off"] as const satisfies readonly Api.SkillMode[];
const AGENT_YAML_FILES = ["agent", "config", "tools", "skills", "permissions", "context"] as const;
const SCENARIO_KEYS = new Set(["as", "for", "playing", "session"]);
const LIMIT_KEYS = ["calls", "tokensIn", "tokensOut", "time", "callTokensIn", "callTokensOut", "callTime", "toolRounds", "toolsPerAnswer", "toolsAtOnce", "messages"] as const;
const MAP_PREFIXES: Readonly<Record<string, readonly string[]>> = { agent: [], config: [], tools: ["tools", "families"], skills: ["skills"], permissions: ["speak", "start", "windows"], context: ["prompt", "reads", "opening", "given", "pins"] };
const NESTED_PREFIXES: Readonly<Record<string, readonly string[]>> = { agent: [], config: ["limits", "sampling", "jobs"], tools: ["settings"], skills: [], permissions: ["reply", "sessions", "records"], context: ["sizes"] };
const serviceProviders = new Set<() => RphService | null>();
export function registerRphService(getService: () => RphService | null): () => void { serviceProviders.add(getService); return () => { serviceProviders.delete(getService); }; }
function findRphService(app: App, explicit?: RphService | (() => RphService | null)): RphService | undefined {
  if (explicit !== undefined) return typeof explicit === "function" ? explicit() ?? undefined : explicit;
  const target = join(app.paths.root, "rph");
  for (const get of serviceProviders) { const svc = get(); if (svc && svc.dataDir === target) return svc; }
  return undefined;
}
let piInstance: ReturnType<typeof createRphModels> | undefined;
function piModels() { if (!piInstance) { const pi = createRphModels({ credentials: createCredentialStore() }); for (const p of builtinProviders()) pi.setProvider(p); piInstance = pi; } return piInstance; }
function clampEffort(provider: string | undefined, model: string | null, effort: Api.Effort | null): Api.Effort | null {
  if (!provider || !model || effort === null) return null;
  const m = piModels().getModel(provider === "openai-compatible" ? "openai" : provider, model);
  if (!m) return effort;
  const available = getSupportedThinkingLevels(m);
  if (available.includes(effort)) return effort;
  const idx = EFFORTS.indexOf(effort);
  if (idx === -1) return available[0] ?? "off";
  for (let i = idx; i < EFFORTS.length; i++) if (available.includes(EFFORTS[i]!)) return EFFORTS[i]!;
  for (let i = idx - 1; i >= 0; i--) if (available.includes(EFFORTS[i]!)) return EFFORTS[i]!;
  return available[0] ?? "off";
}
let toolNames: Promise<string[]> | undefined;
export function harnessTools() { return toolNames ??= readdir(join(SHIPPED_GUIDANCE, ".tools")).then(fs => fs.flatMap(n => /^[\w-]+\.md$/.test(n) ? [n.slice(0, -3)] : [])); }

type Fields = Record<string, unknown>;
type Source = { level: LayerLevel; path: string };
type LayerEntry = Source & { header: Fields; raw: string };
type Part = Source & { name: string; hash: string; text: string; header: Fields; replaces: Source[]; layers: LayerEntry[] };
type Layer = { level: LayerLevel; mount: string; folders?: Partial<Record<string, string>>; config?: string };
type Tool = { name: string; family: string; description: string; parameters: unknown; right?: string; rightStates?: readonly string[] };
type SettingEntry = Source & { value: unknown; line?: number };
type ProfileRow = Source & { fields: Fields; raw: string; selector: string };
type ConfigState = {
  off: Set<string>; charsPerToken: number; fixedTokens: number; profile: SettingEntry | null;
  standingProfiles: Map<string, SettingEntry>; agentSettings: Map<string, Map<string, SettingEntry>>;
  connectionEffort: Map<string, SettingEntry>; legacyProfiles: Map<string, Map<string, ProfileRow>>;
};
type ScenarioRun = RunAs & { as?: string };
type Connections = { default: string | null; connections: readonly { id: string; name: string; provider?: string; model?: string | null; effort?: Api.Effort | null }[] };
interface Port {
  layers(scope: RunScope): Promise<readonly Layer[]>;
  read(scope: RunScope, path: string): Promise<{ status: string; text?: string }>;
  find(scope: RunScope, ask: Fields): Promise<{ status: string; hits?: readonly { path: string; type?: string }[] }>;
}
interface Memo {
  layers?: Promise<readonly Layer[]>; trees: Map<string, Promise<Awaited<ReturnType<typeof tree>>>>;
  cfg?: Promise<ConfigState>; profiles?: Promise<Map<string, Map<string, ProfileRow>>>;
  conns?: Promise<Connections>; tools?: Promise<Tool[]>; reads: Map<string, Promise<{ status: string; text?: string }>>;
}

const map = (value: unknown): Fields => isRecord(value) ? value : {};
const strings = (value: unknown) => readList(value)?.filter((v): v is string => typeof v === "string") ?? [];
const text = (value: unknown) => typeof value === "string" ? value : undefined;
const num = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? value : undefined;
const on = (value: unknown, mode = "on") => Array.isArray(value) ? strings(value)
  : Object.entries(map(value)).filter(([key, v]) => key !== "*" && (v === mode || v === true)).map(([key]) => key);
const asEffort = (value: unknown): Api.Effort | undefined => EFFORTS.find(e => e === value);
const asSkillMode = (value: unknown): Api.SkillMode | undefined => SKILL_MODES.find(m => m === value);
const at = (scope: RunScope) => scope.chat === NO_CHAT ? { user: scope.user, session: scope.session } : scope;
const fmtPart = (p: string) => /^[A-Za-z0-9_-]+$/.test(p) ? p : JSON.stringify(p);
const sha256 = (raw: string) => new Bun.CryptoHasher("sha256").update(raw).digest("hex");
const countTokens = (chars: number, cpt: number) => tokens(chars, { charsPerToken: cpt });
const folderToSelector = (f: string) => f === "_all" ? "*" : f.startsWith("_lane.") ? `lane:${f.slice(6)}` : f.startsWith("_tier.") ? `tier:${f.slice(6)}` : f;
const selectorToFolder = (s: string) => s === "*" ? "_all" : s.startsWith("lane:") ? `_lane.${s.slice(5)}` : s.startsWith("tier:") ? `_tier.${s.slice(5)}` : s;
const newMemo = (): Memo => ({ trees: new Map(), reads: new Map() });

function merged(base: Fields, override: Fields): Fields {
  const value = { ...base };
  for (const [k, v] of Object.entries(override)) if (k !== "__proto__") value[k] = isRecord(v) ? merged(map(base[k]), v) : v;
  return value;
}
function mergeWithReset(base: Fields, override: Fields, resetKeys: readonly string[]): Fields {
  const out = merged(base, override);
  for (const rk of resetKeys) if (isRecord(override[rk]) && map(override[rk])["*"] === "off") out[rk] = { ...map(override[rk]) };
  return out;
}
function parse(raw: string, yaml: boolean) {
  const front = yaml ? undefined : /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(raw);
  return { header: map(YAML.parse(yaml ? raw : front?.[1] ?? "")), text: front ? raw.slice(front[0].length) : raw };
}
function findLine(raw: string, segments: readonly string[]): number | undefined {
  if (!raw || !segments.length) return undefined;
  const lines = raw.split(/\r?\n/);
  let depth = 0, parentIndent = -1;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (/^\s*(?:#|$)/.test(line) || line === "---") continue;
    const m = /^(\s*)(?:"([^"]+)"|'([^']+)'|([^:\s#]+))\s*:/.exec(line);
    if (!m) continue;
    const indent = m[1]!.length, key = m[2] ?? m[3] ?? m[4]!;
    while (depth > 0 && indent <= parentIndent) { depth--; parentIndent = depth === 0 ? -1 : parentIndent - 2; }
    if (key === segments[depth]) {
      if (depth === segments.length - 1) return i + 1;
      parentIndent = indent; depth++;
    }
  }
  return undefined;
}
function flattenAgentSetting(obj: Fields, prefix: string, level: LayerLevel, path: string, raw: string, segs: string[], out: Map<string, SettingEntry>) {
  for (const [k, v] of Object.entries(obj)) {
    const nextKey = prefix ? `${prefix}.${k}` : k, nextSegs = [...segs, k];
    if (isRecord(v) && (prefix === "" || prefix === "skills" || prefix === "limits" || prefix === "sampling" || prefix === "sizes" || prefix === "jobs"))
      flattenAgentSetting(v, nextKey, level, path, raw, nextSegs, out);
    else out.set(nextKey, { value: v, level, path, line: findLine(raw, nextSegs) });
  }
}

async function loadConfigLayers(files: Port, scope: RunScope, getLayers: () => Promise<readonly Layer[]>): Promise<ConfigState> {
  const s = at(scope);
  const state: ConfigState = {
    off: new Set(), charsPerToken: 4, fixedTokens: 10_000, profile: null,
    standingProfiles: new Map(), agentSettings: new Map(), connectionEffort: new Map(), legacyProfiles: new Map(),
  };
  for (const layer of await getLayers()) {
    if (!layer.config) continue;
    const path = layer.mount + layer.config, row = await files.read(s, path);
    if (!row.text) continue;
    let root: Fields;
    try { root = map(YAML.parse(row.text)); } catch { continue; }
    for (const key of strings(map(root.stack).off ?? root.off)) state.off.add(key.replace(/^.*?\.?([a-z]+)\//, "$1/").replace(/\.md$/, ""));
    const cpt = num(map(root.tokens).charsPerToken), ft = num(map(root.tools).fixedTokens), prof = text(root.profile);
    if (cpt !== undefined && cpt > 0) state.charsPerToken = cpt;
    if (ft !== undefined && ft >= 0) state.fixedTokens = ft;
    if (prof !== undefined) state.profile = prof.trim() ? { value: prof.trim(), level: layer.level, path, line: findLine(row.text, ["profile"]) } : null;
    for (const [key, val] of Object.entries(map(root.standing))) {
      const sp = text(map(val).profile);
      if (sp !== undefined) state.standingProfiles.set(key, { value: sp.trim(), level: layer.level, path, line: findLine(row.text, ["standing", key, "profile"]) });
    }
    for (const [agent, val] of Object.entries(map(root.agents))) {
      if (!isRecord(val)) continue;
      let bag = state.agentSettings.get(agent);
      if (!bag) state.agentSettings.set(agent, bag = new Map());
      flattenAgentSetting(val, "", layer.level, path, row.text, ["agents", agent], bag);
    }
    for (const [conn, val] of Object.entries(map(root.connections))) {
      const eff = asEffort(map(val).effort);
      if (eff) state.connectionEffort.set(conn, { value: eff, level: layer.level, path, line: findLine(row.text, ["connections", conn, "effort"]) });
    }
    for (const [pName, rows] of Object.entries(map(root.profiles))) {
      if (!isRecord(rows)) continue;
      let bag = state.legacyProfiles.get(pName);
      if (!bag) state.legacyProfiles.set(pName, bag = new Map());
      for (const [sel, fields] of Object.entries(rows)) if (isRecord(fields)) bag.set(selectorToFolder(sel), { level: layer.level, path, raw: row.text, fields, selector: sel });
    }
  }
  return state;
}

async function loadProfiles(files: Port, scope: RunScope, getLayers: () => Promise<readonly Layer[]>): Promise<Map<string, Map<string, ProfileRow>>> {
  const s = at(scope), profiles = new Map<string, Map<string, ProfileRow>>();
  for (const layer of await getLayers()) {
    const folder = layer.folders?.profiles;
    if (!folder) continue;
    const root = layer.mount + folder, found = await files.find(s, { by: "list", path: root, depth: 3, limit: Number.POSITIVE_INFINITY });
    if (found.status !== "found") continue;
    const bySlug = new Map<string, { meta?: Fields; configs: Map<string, { path: string; raw: string; fields: Fields }> }>();
    const hits = (found.hits ?? []).filter(f => f.type === "file" && /\.(ya?ml)$/.test(f.path));
    for (let i = 0; i < hits.length; i += 16) await Promise.all(hits.slice(i, i + 16).map(async ({ path }) => {
      const rel = path.slice(root.length + 1).split("/");
      if (rel.length < 2) return;
      const raw = (await files.read(s, path)).text;
      if (raw === undefined) return;
      let parsed: Fields;
      try { parsed = map(YAML.parse(raw)); } catch { return; }
      let entry = bySlug.get(rel[0]!);
      if (!entry) bySlug.set(rel[0]!, entry = { configs: new Map() });
      if (rel.length === 2 && /^profile\.ya?ml$/.test(rel[1]!)) entry.meta = parsed;
      else if (rel.length === 3 && /^config\.ya?ml$/.test(rel[2]!)) entry.configs.set(rel[1]!, { path, raw, fields: parsed });
    }));
    for (const [slug, entry] of bySlug) {
      const name = text(entry.meta?.name)?.trim() || slug;
      let rows = profiles.get(name);
      if (!rows) profiles.set(name, rows = new Map());
      for (const [sf, cfg] of entry.configs) rows.set(sf, { level: layer.level, path: cfg.path, raw: cfg.raw, fields: cfg.fields, selector: folderToSelector(sf) });
    }
  }
  return profiles;
}

async function tree(files: Port, scope: RunScope, kind: string, getLayers?: () => Promise<readonly Layer[]>) {
  scope = at(scope);
  const items = new Map<string, Part>(), off = new Set<string>(), unread: (Source & { reason: string })[] = [];
  for (const layer of getLayers ? await getLayers() : await files.layers(scope)) {
    const { level, mount, folders, config } = layer;
    if (config) {
      const row = await files.read(scope, mount + config);
      if (row.text) try {
        const settings = map(YAML.parse(row.text));
        for (const key of strings(map(settings.stack).off ?? settings.off)) off.add(key.replace(/^.*?\.?([a-z]+)\//, "$1/").replace(/\.md$/, ""));
      } catch { unread.push({ level, path: mount + config, reason: "yaml" }); }
    }
    if (!folders?.[kind]) continue;
    const root = mount + folders[kind], found = await files.find(scope, { by: "list", path: root, depth: 2, limit: Number.POSITIVE_INFINITY });
    if (found.status !== "found") continue;
    const hits = (found.hits ?? []).filter(f => f.type === "file" && (/\.(md|ya?ml)$/.test(f.path) || kind === "tools" && f.path.endsWith(".json") && !f.path.endsWith("/mcp.json")));
    for (let i = 0; i < hits.length; i += 16) await Promise.all(hits.slice(i, i + 16).map(async ({ path }) => {
      const relative = path.slice(root.length + 1);
      if (kind === "skills" && !relative.endsWith("/SKILL.md")) return;
      const name = relative.replace(/(?:\/SKILL)?\.(?:md|ya?ml|json)$/, ""), raw = await files.read(scope, path);
      if (raw.text === undefined) { unread.push({ level, path, reason: raw.status }); return; }
      try {
        const prev = items.get(name), part = parse(raw.text, /\.(ya?ml|json)$/.test(path));
        const header = kind === "agents" ? merged(prev?.header ?? {}, part.header) : part.header;
        const replaces = prev ? [{ level: prev.level, path: prev.path }, ...prev.replaces] : [];
        const layers: LayerEntry[] = kind === "agents" ? [...(prev?.layers ?? []), { level, path, header: part.header, raw: raw.text }] : [{ level, path, header: part.header, raw: raw.text }];
        items.set(name, { name, level, path, hash: sha256(raw.text), header, text: part.text, replaces, layers });
      } catch { unread.push({ level, path, reason: "yaml" }); }
    }));
  }
  return { items, off, unread };
}

function scenarioSteps(run?: ScenarioRun) {
  if (!run) return [];
  const steps: { prefix: string; path: string[] }[] = [];
  for (const w of run.ways?.length ? run.ways : run.as ? [run.as] : []) steps.push({ prefix: `as.${w}`, path: ["as", w] });
  if (run.purpose) steps.push({ prefix: `for.${run.purpose}`, path: ["for", run.purpose] });
  if (run.playsUser === true) steps.push({ prefix: "playing.user", path: ["playing", "user"] });
  if (run.session) steps.push({ prefix: `session.${run.session}`, path: ["session", run.session] });
  return steps;
}
function pickSub(obj: Fields, path: readonly string[]): Fields | undefined {
  let cur: unknown = obj;
  for (const seg of path) { if (!isRecord(cur)) return undefined; cur = cur[seg]; }
  return isRecord(cur) ? cur : undefined;
}
function applyScenario(base: Fields, run: ScenarioRun | undefined, resetKeys: readonly string[]): Fields {
  let out: Fields = Object.fromEntries(Object.entries(base).filter(([k]) => !SCENARIO_KEYS.has(k)));
  for (const step of scenarioSteps(run)) {
    const sub = pickSub(base, step.path);
    if (sub) out = mergeWithReset(out, sub, resetKeys);
  }
  return out;
}
function toolRightAllowed(item: Tool | undefined, perms: Fields): boolean {
  if (!item?.right) return true;
  if (item.right === "draw") return perms.draw === "yes" || perms.draw === "reply";
  const v = text(item.right.split(".").reduce<unknown>((cur, k) => map(cur)[k], perms));
  if (!v || v === "no") return false;
  return item.right === "records.world" ? v === "yes" || (v === "merge" && item.rightStates?.includes("merge") === true) : true;
}

function agentParts(items: Map<string, Part>, name: string) {
  const agent = items.get(name + "/agent") ?? items.get(name);
  if (!agent) return;
  const { header } = agent;
  const parents = ["_all", ...(text(header.tier) ? ["_tier." + header.tier] : []), ...(text(header.lane) ? ["_lane." + header.lane] : []), name];
  const section = (key: string) => parents.reduce((out, who) => merged(out, items.get(who + "/" + key)?.header ?? {}), {} as Fields);
  const rawSections: Record<string, Fields> = {
    agent: header, config: section("config"), context: section("context"),
    tools: section("tools"), permissions: section("permissions"), skills: section("skills"),
  };
  return { agent, parents, rawSections, permissions: rawSections.permissions! };
}

function collectSources(items: Map<string, Part>, name: string, parents: readonly string[], run?: ScenarioRun): Api.DefinitionKeySource[] {
  const steps = scenarioSteps(run), out = new Map<string, Api.DefinitionKeySource>(), originKey = new Map<string, string>();
  const put = (file: string, effKey: string, fullKey: string, origin: LayerEntry, segs: string[], value: unknown) => {
    const prev = originKey.get(`${file}\0${effKey}`);
    if (prev && prev !== fullKey) out.delete(`${file}\0${prev}`);
    originKey.set(`${file}\0${effKey}`, fullKey);
    out.set(`${file}\0${fullKey}`, { key: fullKey, path: origin.path, level: origin.level, line: findLine(origin.raw, segs), value: value as Api.JsonValue });
  };
  const record = (file: string, obj: Fields, prefix: string, segPrefix: string[], origin: LayerEntry) => {
    const nested = new Set([...(MAP_PREFIXES[file] ?? []), ...(NESTED_PREFIXES[file] ?? [])]);
    for (const [k, v] of Object.entries(obj)) {
      if (!prefix && file !== "agent" && SCENARIO_KEYS.has(k)) continue;
      if (isRecord(v) && nested.has(k)) {
        for (const [sub, sv] of Object.entries(v)) put(file, `${k}.${fmtPart(sub)}`, (prefix ? `${prefix}.` : "") + `${k}.${fmtPart(sub)}`, origin, [...segPrefix, k, sub], sv);
      } else put(file, k, prefix ? `${prefix}.${k}` : k, origin, [...segPrefix, k], v);
    }
  };
  for (const file of AGENT_YAML_FILES) {
    for (const who of parents) {
      const part = file === "agent" ? (who === name ? items.get(name + "/agent") ?? items.get(name) : undefined) : items.get(`${who}/${file}`);
      if (part) for (const le of part.layers) record(file, le.header, "", [], le);
    }
    if (file === "agent") continue;
    for (const step of steps) for (const who of parents) {
      const part = items.get(`${who}/${file}`);
      if (part) for (const le of part.layers) {
        const sub = pickSub(le.header, step.path);
        if (sub) record(file, sub, step.prefix, step.path, le);
      }
    }
  }
  return [...out.values()];
}

function findSkillEntry(items: Map<string, Part>, parents: readonly string[], key: string, run?: ScenarioRun) {
  let found: { mode: Api.SkillMode; level: LayerLevel; path: string; line?: number } | undefined;
  const check = (le: LayerEntry, skillsObj: unknown, pathSegs: string[]) => {
    const m = asSkillMode(map(skillsObj)[key]);
    if (m) found = { mode: m, level: le.level, path: le.path, line: findLine(le.raw, [...pathSegs, "skills", key]) };
  };
  for (const who of parents) {
    for (const le of items.get(`${who}/skills`)?.layers ?? []) check(le, le.header.skills, []);
    if (who === parents.at(-1)) for (const le of items.get(who)?.layers ?? []) check(le, le.header.skills, []);
  }
  for (const step of scenarioSteps(run)) for (const who of parents) {
    for (const le of items.get(`${who}/skills`)?.layers ?? []) {
      const sub = pickSub(le.header, step.path);
      if (sub) check(le, sub.skills, step.path);
    }
  }
  return found;
}

function resolveSkillStanding(items: Map<string, Part>, parents: readonly string[], agentName: string, skill: string, skillOff: boolean, cfg: ConfigState, run?: ScenarioRun): Pick<Api.DefinitionSkill, "mode" | "from"> {
  if (skillOff) return { mode: "off", from: { by: "default" } };
  const bag = cfg.agentSettings.get(agentName);
  const fromSet = (entry: string) => {
    const e = bag?.get(`skills.${entry}`), m = asSkillMode(e?.value);
    return e && m ? { mode: m, from: { by: "setting" as const, entry, level: e.level, path: e.path, ...(e.line !== undefined ? { line: e.line } : {}) } } : undefined;
  };
  const fromHdr = (entry: string) => {
    const h = findSkillEntry(items, parents, entry, run);
    return h ? { mode: h.mode, from: { by: "header" as const, entry, level: h.level, path: h.path, ...(h.line !== undefined ? { line: h.line } : {}) } } : undefined;
  };
  return fromSet(skill) ?? fromHdr(skill) ?? fromSet("*") ?? fromHdr("*") ?? { mode: "listed", from: { by: "default" } };
}

export async function rights(files: Port, scope: RunScope, name: string) {
  const { items } = await tree(files, scope, "agents");
  const parts = agentParts(items, name);
  return (right: string) => text(right.split(".").reduce<unknown>((v, k) => map(v)[k], parts?.permissions));
}

export function definitionReads(
  env: { files: FilesPort; tools: { all(scope: RunScope): Promise<Tool[]> } },
  connections: (user: string) => Promise<Connections>,
  getKept?: (scope: RunScope, agent: string, charsPerToken: number) => Promise<{ opening: number; tools: number } | undefined>,
) {
  const files = env.files, inFlight = new Map<string, Promise<Awaited<ReturnType<typeof tree>>>>();
  const layersOf = (scope: RunScope, memo?: Memo) => memo ? (memo.layers ??= files.layers(at(scope))) : files.layers(at(scope));
  const readFileOf = (scope: RunScope, path: string, memo?: Memo) => {
    if (!memo) return files.read(at(scope), path);
    let p = memo.reads.get(path);
    if (!p) memo.reads.set(path, p = files.read(at(scope), path));
    return p;
  };
  function read(scope: RunScope, kind: string, memo?: Memo) {
    if (memo) {
      let p = memo.trees.get(kind);
      if (!p) memo.trees.set(kind, p = tree(files, scope, kind, () => layersOf(scope, memo)));
      return p;
    }
    const key = JSON.stringify([scope.user, scope.chat, kind]);
    let p = inFlight.get(key);
    if (!p) inFlight.set(key, p = tree(files, scope, kind).finally(() => inFlight.delete(key)));
    return p;
  }
  const configOf = (scope: RunScope, memo?: Memo) => memo ? (memo.cfg ??= loadConfigLayers(files, scope, () => layersOf(scope, memo))) : loadConfigLayers(files, scope, () => layersOf(scope));
  const profilesOf = (scope: RunScope, memo?: Memo) => memo ? (memo.profiles ??= loadProfiles(files, scope, () => layersOf(scope, memo))) : loadProfiles(files, scope, () => layersOf(scope));
  const connsOf = (user: string, memo?: Memo) => memo ? (memo.conns ??= connections(user)) : connections(user);
  const registered = (scope: RunScope, memo?: Memo) => memo ? (memo.tools ??= env.tools.all({ ...at(scope), session: "none" })) : env.tools.all({ ...at(scope), session: "none" });

  async function listWithMemo(scope: RunScope, run: ScenarioRun | undefined, memo: Memo): Promise<Api.AgentShown[]> {
    const [{ items, off }, d, cfg, profiles] = await Promise.all([read(scope, "agents", memo), connsOf(scope.user, memo), configOf(scope, memo), profilesOf(scope, memo)]);
    const names = [...new Set([...items.keys()].filter(k => !k.startsWith("_") && (!k.includes("/") || k.endsWith("/agent"))).map(k => k.split("/")[0]!))].sort();
    return names.map((name): Api.AgentShown => {
      const { agent, parents, rawSections } = agentParts(items, name)!;
      const { path, level, header, replaces } = agent;
      const parsed = parseDefinition({ path, text: "---\n" + YAML.stringify(header) + "\n---\n" + agent.text }, name).definition;
      const config = applyScenario(rawSections.config!, run, []);
      const context = applyScenario(rawSections.context!, run, ["reads", "opening", "given", "prompt"]);
      const tools = applyScenario(rawSections.tools!, run, ["tools", "families"]);
      const permissions = applyScenario(rawSections.permissions!, run, ["speak", "start", "windows"]);
      const sources = collectSources(items, name, parents, run);
      const findSrc = (k: string) => sources.find(s => s.key === k || s.key.endsWith("." + k));
      const bag = cfg.agentSettings.get(name);
      const profileName = text((run?.session ? cfg.standingProfiles.get(run.session) : undefined)?.value) ?? text(config.profile) ?? text(cfg.profile?.value) ?? null;
      const profMap = profileName ? (profiles.get(profileName) ?? cfg.legacyProfiles.get(profileName)) : undefined;
      const activeProfile = profMap ? profileName : null;
      const profileRow = profMap ? [...parents].reverse().map(who => profMap.get(who)).find((r): r is ProfileRow => r !== undefined) : undefined;
      const profSource = (field: string): Api.RunSource => ({ by: "profile", profile: activeProfile!, selector: profileRow!.selector, path: profileRow!.path, line: findLine(profileRow!.raw, [field]) });
      const defConn = text(config.connection), profConn = text(profileRow?.fields.connection), keyConn = findSrc("connection");
      const connRef = run?.connection ?? text(bag?.get("connection")?.value) ?? profConn ?? (defConn && defConn !== "default" ? defConn : undefined) ?? d.default;
      const c = d.connections.find(x => x.id === connRef || x.name === connRef);
      const connFrom: Api.RunSource = run?.connection ? { by: "given" } : text(bag?.get("connection")?.value) ? { by: "setting" } : profConn ? profSource("connection")
        : defConn && defConn !== "default" && keyConn ? (keyConn.level !== "shipped" ? { by: "key", source: keyConn, ours: true } : { by: "definition" }) : { by: "default" };
      const defModel = text(config.model), profModel = text(profileRow?.fields.model), keyModel = findSrc("model");
      const model = text(bag?.get("model")?.value) ?? profModel ?? defModel ?? c?.model ?? null;
      const modelFrom: Api.RunSource = text(bag?.get("model")?.value) ? { by: "setting" } : profModel ? profSource("model")
        : defModel && keyModel ? (keyModel.level !== "shipped" ? { by: "key", source: keyModel, ours: true } : { by: "definition" }) : c?.model ? { by: "connection" } : { by: "provider" };
      const defEffort = asEffort(config.effort), profEffort = asEffort(profileRow?.fields.effort), keyEffort = findSrc("effort");
      const connSetEff = c ? (cfg.connectionEffort.get(c.id) ?? cfg.connectionEffort.get(c.name)) : undefined;
      const effort = asEffort(bag?.get("effort")?.value) ?? profEffort ?? asEffort(connSetEff?.value) ?? defEffort ?? c?.effort ?? null;
      const effortFrom: Api.RunSource = asEffort(bag?.get("effort")?.value) ? { by: "setting" } : profEffort ? profSource("effort") : connSetEff ? { by: "connection-setting" }
        : defEffort && keyEffort ? (keyEffort.level !== "shipped" ? { by: "key", source: keyEffort, ours: true } : { by: "definition" }) : c?.effort ? { by: "connection" } : { by: "provider" };
      const limits: Api.DefinitionLimitsView = {};
      for (const lk of LIMIT_KEYS) {
        const val = num(bag?.get(`limits.${lk}`)?.value) ?? num(map(config.limits)[lk]);
        if (val !== undefined) limits[lk] = val;
      }
      const hasLimits = Object.keys(limits).length > 0, given = map(context.given), toolsOf = map(tools.tools);
      return {
        name, path, level, replaces, description: parsed?.description ?? text(header.description) ?? "",
        purposes: Object.fromEntries([
          ...Object.entries(map(header.purposes ?? context.purposes)).map(([k, v]) => [k, strings(v)]),
          ...Object.entries(map(rawSections.context!.for)).flatMap(([key, value]) => {
            const fields = map(map(value).given);
            if (!Object.keys(fields).length) return [];
            const ns = fields["*"] === "off" ? fields : merged(given, fields);
            return [[key, [...on(ns), ...on(ns, "first")]]];
          }),
        ]),
        speaks: header.speaks === undefined ? undefined : strings(header.speaks),
        starts: header.starts === undefined ? undefined : strings(header.starts),
        ...(agent.name.endsWith("/agent") ? { parts: [...items.values()].filter(p => p.name.startsWith(name + "/")).map(({ path, level, hash }) => ({ part: path.split("/").at(-1)!, path, level, hash })), sources } : {}),
        tier: text(header.tier), lane: text(header.lane), writer: text(header.writer),
        ...(header.standing === true ? { standing: true } : {}),
        off: off.has("agents/" + name) || header.enabled === false,
        tools: on(header.tools ?? toolsOf, "held").filter(id => id !== "picture_draw" || permissions.draw === "yes" || permissions.draw === "reply"),
        reads: on(header.reads ?? context.reads),
        given: Array.isArray(header.given) ? strings(header.given) : [...on(given), ...on(given, "first")],
        outOfReach: [...new Set([...on(tools.families, "out"), ...on(toolsOf, "out")])],
        model: defModel ?? defConn, effort: defEffort, ...(hasLimits ? { limits } : {}), toolsAs: TOOLS_AS.find(t => t === config.toolsAs),
        runsOn: { connection: c ? { id: c.id, name: c.name } : null, model, effort, sent: clampEffort(c?.provider, model, effort), ...(hasLimits ? { limits } : {}), profile: activeProfile, from: { connection: connFrom, model: modelFrom, effort: effortFrom } },
      };
    });
  }

  async function declaredWithMemo(scope: RunScope, name: string, run: ScenarioRun | undefined, memo: Memo, agent?: Api.AgentShown) {
    const [d, all, cfg, defs] = await Promise.all([
      agent ? Promise.resolve(agent) : listWithMemo(scope, run, memo).then(xs => xs.find(x => x.name === name)),
      registered(scope, memo), configOf(scope, memo), read(scope, "agents", memo),
    ]);
    const partsObj = agentParts(defs.items, name);
    const perms = partsObj ? applyScenario(partsObj.rawSections.permissions!, run, ["speak", "start", "windows"]) : {};
    const byName = new Map(all.map(t => [t.name, t]));
    const memoFiles = { ...env.files, layers: (s: RunScope) => layersOf(s, memo), read: (s: RunScope, p: string) => readFileOf(s, p, memo) } as FilesPort;
    const guidance = loadGuidance(memoFiles, at(scope)).as(name);
    const allowed = (d?.tools ?? []).filter(toolName => toolRightAllowed(byName.get(toolName), perms));
    const list = await Promise.all(allowed.map(async toolName => {
      const item = byName.get(toolName), part = await guidance.tool(toolName);
      const description = part?.description ?? item?.description ?? "";
      const chars = JSON.stringify({ name: toolName, description, parameters: item?.parameters }).length;
      return { name: toolName, description, family: item?.family ?? toolName, chars, tokens: countTokens(chars, cfg.charsPerToken) };
    }));
    return { tools: list, tokens: list.reduce((n, t) => n + t.tokens, 0), most: cfg.fixedTokens };
  }

  async function stackWithMemo(scope: RunScope, name: string, options: { run?: ScenarioRun; situations?: readonly string[] } | undefined, memo: Memo, agent?: Api.AgentShown) {
    const [defs, skillTree, flowTree, cfg, layers] = await Promise.all([
      read(scope, "agents", memo), read(scope, "skills", memo), read(scope, "workflows", memo), configOf(scope, memo), layersOf(scope, memo),
    ]);
    const partsObj = agentParts(defs.items, name), run = options?.run;
    const context = partsObj ? applyScenario(partsObj.rawSections.context!, run, ["reads", "opening", "given", "prompt"]) : {};
    const promptCfg = map(context.prompt);
    const partOn = (k: string, fb: boolean) => { const v = promptCfg[k]; return v === "off" || v === false ? false : v === "on" || v === true ? true : isRecord(v) ? v.state !== "off" && v.state !== false : fb; };
    const out: (Api.StackPartRow & { text: string; situations?: string[] })[] = [], seen = new Set<string>();
    const push = (p: Api.StackPartRow & { text: string; situations?: string[] }) => { if (p.text && !seen.has(p.part)) { seen.add(p.part); out.push(p); } };
    if (partsObj) for (const who of partsObj.parents.slice(0, -1)) for (const p of defs.items.values()) {
      if (p.name.startsWith(who + "/") && p.path.endsWith(".md") && partOn(p.name.slice(who.length + 1), true) && !defs.off.has("agents/" + p.name))
        push({ kind: "definition", part: p.name, level: p.level, path: p.path, hash: p.hash, text: p.text, where: "opening" });
    }
    for (const key of [name + "/identity", name + "/system-prompt"]) {
      const p = defs.items.get(key);
      if (p && partOn(key.split("/").at(-1)!, true) && !defs.off.has("agents/" + key))
        push({ kind: "definition", part: key, level: p.level, path: p.path, hash: p.hash, text: p.text, where: "opening" });
    }
    const extraBefore: Part[] = [], extraAfter: Part[] = [];
    for (const p of defs.items.values()) {
      if (!p.name.startsWith(name + "/") || !p.path.endsWith(".md")) continue;
      const stem = p.name.slice(name.length + 1);
      if (stem === "identity" || stem === "system-prompt" || stem === name || !partOn(stem, false) || defs.off.has("agents/" + p.name)) continue;
      (isRecord(promptCfg[stem]) && promptCfg[stem].before === "own" ? extraBefore : extraAfter).push(p);
    }
    for (const p of extraBefore) push({ kind: "definition", part: p.name, level: p.level, path: p.path, hash: p.hash, text: p.text, where: "opening" });
    const whole = defs.items.get(name), own = defs.items.get(`${name}/${name}`);
    if (whole?.path.endsWith(".md") && !defs.off.has("agents/" + name)) push({ kind: "definition", part: name, level: whole.level, path: whole.path, hash: whole.hash, text: whole.text, where: "opening" });
    if (own?.path.endsWith(".md")) push({ kind: "definition", part: own.name, level: own.level, path: own.path, hash: own.hash, text: own.text, where: "opening" });
    for (const p of extraAfter) push({ kind: "definition", part: p.name, level: p.level, path: p.path, hash: p.hash, text: p.text, where: "opening" });
    for (const key of agent ? agent.reads : on(partsObj?.agent.header.reads ?? context.reads)) {
      if (key === "rules" || defs.off.has(key)) continue;
      for (const layer of [...layers].reverse()) {
        const path = layer.mount + key + ".md", row = await readFileOf(scope, path, memo);
        if (row.status === "read" && row.text) { push({ kind: "instruction", part: key, path, level: layer.level, hash: sha256(row.text), text: row.text, where: "opening" }); break; }
      }
    }
    if (partsObj) for (const [skillName, sp] of skillTree.items) {
      const standing = resolveSkillStanding(defs.items, partsObj.parents, name, skillName, skillTree.off.has("skills/" + skillName), cfg, run);
      if (standing.mode === "always" || standing.mode === "brief") {
        const body = standing.mode === "brief" ? (text(sp.header.brief)?.trim() || sp.text) : sp.text;
        push({ kind: "skills", part: `skills/${skillName}`, level: sp.level, path: sp.path, hash: sp.hash, text: body, where: "opening" });
      }
    }
    const wanted = options?.situations ? new Set(options.situations) : null;
    for (const wf of flowTree.items.values()) {
      const sits = strings(wf.header.situations);
      if (flowTree.off.has("workflows/" + wf.name) || (wanted ? !sits.some(s => wanted.has(s)) : !sits.length)) continue;
      push({ kind: "workflow", part: `workflows/${wf.name}`, level: wf.level, path: wf.path, hash: wf.hash, text: wf.text, where: "briefing", situations: sits });
    }
    return out;
  }

  async function handedWithMemo(scope: RunScope, agentName: string, run: ScenarioRun | undefined, memo: Memo, agent?: Api.AgentShown): Promise<Api.Handed> {
    const [parts, toolInfo, cfg] = await Promise.all([stackWithMemo(scope, agentName, run ? { run } : undefined, memo, agent), declaredWithMemo(scope, agentName, run, memo, agent), configOf(scope, memo)]);
    const openingParts = parts.map(({ text: body, situations, ...p }) => ({ ...p, ...(situations ? { situations } : {}), chars: body.length, tokens: countTokens(body.length, cfg.charsPerToken) }));
    const openingChars = openingParts.filter(p => p.where === "opening").reduce((n, p) => n + p.chars, 0);
    const openingTokens = countTokens(openingChars, cfg.charsPerToken);
    const kept = getKept ? await getKept(scope, agentName, cfg.charsPerToken).catch(() => undefined) : undefined;
    return {
      agent: agentName, opening: { parts: openingParts, chars: openingChars, tokens: openingTokens },
      tools: { list: toolInfo.tools.map(({ description: _d, ...t }) => t), chars: toolInfo.tools.reduce((n, t) => n + t.chars, 0), tokens: toolInfo.tokens, most: toolInfo.most },
      total: openingTokens + toolInfo.tokens, ...(kept ? { kept } : {}),
    };
  }

  const list = (scope: RunScope, run?: ScenarioRun) => listWithMemo(scope, run, newMemo());
  const get = async (scope: RunScope, name: string, run?: ScenarioRun) => (await list(scope, run)).find(d => d.name === name);
  const declared = (scope: RunScope, name: string, run?: ScenarioRun) => declaredWithMemo(scope, name, run, newMemo());
  const stack = (scope: RunScope, name: string, options?: { run?: ScenarioRun; situations?: readonly string[] }) => stackWithMemo(scope, name, options, newMemo());
  const handed = (scope: RunScope, agent: string, run?: ScenarioRun) => handedWithMemo(scope, agent, run, newMemo());
  const handedAll = async (scope: RunScope) => { const memo = newMemo(); const agents = await listWithMemo(scope, undefined, memo); return Promise.all(agents.map(a => handedWithMemo(scope, a.name, undefined, memo, a))); };

  async function workflows(scope: RunScope) {
    const { items, off } = await read(scope, "workflows");
    return [...items.values()].filter(p => !off.has("workflows/" + p.name)).map(({ name, path, level, replaces, header, text: body }) => ({
      name, path, level, replaces, header: header as import("../../shared/json").JsonObject, text: body, when: text(header.when), situations: strings(header.situations),
      phases: Object.entries(map(header.phases)).map(([n, v]) => ({ name: n, line: text(v) ?? text(map(v).line) ?? "", skills: strings(map(v).skills) })),
    }));
  }
  async function rules(scope: RunScope) {
    const memo = newMemo(), [{ items, off }, layers] = await Promise.all([read(scope, "rules", memo), layersOf(scope, memo)]);
    const needs = new Map<string, Promise<boolean>>();
    const exists = (name: string) => {
      if (items.has(name)) return !off.has("rules/" + name) && items.get(name)?.header.enabled !== false;
      const group = name.startsWith("skills/") ? "skills" : name.startsWith("workflows/") ? "workflows" : null;
      if (group) return !off.has(name) && read(scope, group, memo).then(({ items }) => items.has(name.slice(group.length + 1)));
      if (!needs.has(name)) needs.set(name, Promise.all(layers.map(l => readFileOf(scope, l.mount + name.replace(/\.md$/, "") + ".md", memo))).then(rs => rs.some(r => r.status === "read")));
      return needs.get(name)!;
    };
    return Promise.all([...items.values()].map(async ({ name, path, level, replaces, header }) => {
      const trigger = (["pattern", "question", "moment", "command", "interval"] as const).find(k => k in header) ?? "always";
      const missing = (await Promise.all((typeof header.needs === "string" ? [header.needs] : strings(header.needs)).map(exists))).includes(false);
      const disabled = off.has("rules/" + name) || header.enabled === false, example = name.startsWith("examples/");
      return { name, path, level, replaces, description: text(header.description) ?? "", title: text(header.title),
        agents: Array.isArray(header.agents) ? strings(header.agents) : "all" as const, trigger: trigger as NonNullable<Api.RuleView["trigger"]>, skills: strings(header.skills),
        inForce: !disabled && !example && !missing, why: disabled ? "off" as const : example ? "example" as const : missing ? "needs" as const : undefined };
    }));
  }

  const definitions = {
    list, get, stack, declared, workflows, apply: list, handed, handedAll,
    async compareAll(scope: { user: string; chat?: string; session?: string }): Promise<{ compared: number; differing: import("../../shared/host-contracts").RunsOnCompared[] }> {
      const s = { ...scope, session: scope.session ?? "none" }, { items } = await read(s, "agents"), { prior } = await earlierSettings(files, at(s), items);
      return { compared: prior.size, differing: compareSettings(prior, items) };
    },
    runsOn: async (scope: RunScope, name: string, run?: ScenarioRun) => (await get(scope, name, run))?.runsOn,
    async problems(scope: RunScope) {
      const memo = newMemo(), results = await Promise.all(["agents", "rules", "skills", "prompts", "tools", "workflows"].map(k => read(scope, k, memo)));
      const { unread } = await earlierSettings(files, at(scope), results[0]!.items);
      return [...results.flatMap(r => r.unread), ...unread.flatMap(({ level, path, reason }) => reason ? [{ level, path, reason }] : [])];
    },
    async unread(scope: RunScope): Promise<UnreadKey[]> { return (await earlierSettings(files, at(scope), (await read(scope, "agents")).items)).unread; },
    async tools(scope: RunScope) {
      const [host, owner] = await Promise.all([registered(scope), read(scope, "tools")]);
      const tools: Api.RegisteredTool[] = host.map(({ name, family }) => ({ name, family, from: "host" as const }));
      for (const name of await harnessTools()) if (!tools.some(t => t.name === name)) tools.push({ name, family: name, from: "rph" });
      for (const { name, path, header } of owner.items.values()) if (path.endsWith(".json") && (header.command || header.url) && !tools.some(t => t.name === name)) tools.push({ name, family: text(header.family) ?? name, from: "owner" });
      return tools;
    },
    async skills(scope: RunScope, name?: string): Promise<Api.DefinitionSkill[]> {
      const memo = newMemo();
      const [agents, defs, skillTree, listed, flows, cfg] = await Promise.all([listWithMemo(scope, undefined, memo), read(scope, "agents", memo), read(scope, "skills", memo), rules(scope), workflows(scope), configOf(scope, memo)]);
      return (name ? agents.filter(a => a.name === name) : agents).flatMap(({ name: definition }) => {
        const partsObj = agentParts(defs.items, definition)!;
        return [...skillTree.items.keys()].map(skill => ({
          definition, skill, ...resolveSkillStanding(defs.items, partsObj.parents, definition, skill, skillTree.off.has("skills/" + skill), cfg),
          rules: listed.filter(r => r.skills.includes(skill)).map(({ name, path, level, trigger }) => ({ name, path, level, trigger })),
          phases: flows.flatMap(w => w.phases.filter(p => p.skills.includes(skill)).map(p => ({ workflow: w.name, phase: p.name, path: w.path, level: w.level }))),
        }));
      });
    },
  };
  return { definitions, problems: async (scope: RunScope) => (await definitions.problems(scope)).map(({ path, level, reason }) => ({ path, level, message: reason })), rules: { list: rules }, read };
}

const hasTable = (app: App, name: string) => Boolean(app.db.query<{ x: number }, [string]>("SELECT 1 AS x FROM sqlite_master WHERE type='table' AND name=?").get(name));

export function definitionsApi(app: App, env: Record<string, any>, explicitService?: RphService | (() => RphService | null)) {
  const files: Port = env.files, service = () => findRphService(app, explicitService);
  async function readKept(scope: RunScope, _agent: string, cpt: number): Promise<{ opening: number; tools: number } | undefined> {
    const svc = service();
    if (!svc || !scope.chat || scope.chat === NO_CHAT) return undefined;
    const open = await svc.daemon.catalog.listSessions({ scope: { user: scope.user, chat: scope.chat }, archived: false, limit: 10 });
    const session = open.find(s => s.kind === "story") ?? open[0];
    if (!session) return undefined;
    const rc = await svc.daemon.readPlane.readConversation({ id: session.id, limit: 1 }, BG_CONTEXT as never);
    if (!rc) return undefined;
    const doc = rc.view.docs["pi.agent"];
    const sys = isRecord(doc) && typeof doc.systemPrompt === "string" ? doc.systemPrompt : undefined;
    const tls = isRecord(doc) && Array.isArray(doc.tools) ? doc.tools : undefined;
    if (sys === undefined && tls === undefined && !rc.contextInventory.items.length) return undefined;
    return {
      opening: sys !== undefined ? countTokens(sys.length, cpt) : rc.contextInventory.items.filter(i => i.role === "system" || i.kind.includes("system")).reduce((n, i) => n + (i.tokens ?? 0), 0),
      tools: tls !== undefined ? countTokens(JSON.stringify(tls).length, cpt) : 0,
    };
  }
  const { definitions: baseDefs, read, rules: { list: rules } } = definitionReads({ files: env.files, tools: env.tools }, user => connectionDocuments(app, user), readKept);

  async function generalRuns(scope: { user: string; chat?: string; session?: string }): Promise<GeneralRunView[]> {
    const { items } = await read({ user: scope.user, chat: scope.chat, session: scope.session ?? "none" }, "agents");
    const cands: { agent: string; ways: Api.AgentWay[]; purpose?: string; at: number }[] = [];
    if (hasTable(app, "job")) {
      const rows = scope.chat ? app.db.query<{ started: number; value: string }, [string, string]>("SELECT started, value FROM job WHERE user=? AND chat=? ORDER BY started DESC LIMIT 200").all(scope.user, scope.chat)
        : app.db.query<{ started: number; value: string }, [string]>("SELECT started, value FROM job WHERE user=? ORDER BY started DESC LIMIT 200").all(scope.user);
      for (const r of rows) try { const j = map(JSON.parse(r.value)), a = text(j.agent); if (a) cands.push({ agent: a, ways: ["job"], purpose: text(j.for), at: num(j.started) ?? r.started }); } catch { /* ignore */ }
    }
    if (hasTable(app, "turn_ledger_piece") && hasTable(app, "turn_ledger")) {
      const rows = scope.chat
        ? app.db.query<{ definition: string; purpose: string | null; job: string | null; started: number }, [string, string]>("SELECT p.definition, p.purpose, p.job, p.started FROM turn_ledger_piece p JOIN turn_ledger l USING(user, turn) WHERE p.user=? AND l.chat=? ORDER BY p.started DESC LIMIT 200").all(scope.user, scope.chat)
        : app.db.query<{ definition: string; purpose: string | null; job: string | null; started: number }, [string]>("SELECT p.definition, p.purpose, p.job, p.started FROM turn_ledger_piece p JOIN turn_ledger l USING(user, turn) WHERE p.user=? ORDER BY p.started DESC LIMIT 200").all(scope.user);
      for (const r of rows) if (r.definition) cands.push({ agent: r.definition, ways: [r.job ? "job" : "session"], ...(r.purpose ? { purpose: r.purpose } : {}), at: r.started });
    }
    const svc = service();
    if (svc) {
      const sessions = await svc.daemon.catalog.listSessions({ scope: scope.chat ? { user: scope.user, chat: scope.chat } : { user: scope.user }, archived: false, limit: 200 }).catch(() => []);
      for (const s of sessions) if (s.scope.definition) cands.push({ agent: s.scope.definition, ways: [s.kind === "assistant" ? "talk" : s.kind === "job" ? "job" : "session"], ...(s.scope.for ? { purpose: s.scope.for } : {}), at: s.updatedAt });
    }
    const dedup = new Map<string, GeneralRunView>();
    for (const c of cands) {
      const parts = agentParts(items, c.agent);
      if (!parts) continue;
      const secs = ["config", "tools", "skills", "permissions", "context"].map(k => parts.rawSections[k]!);
      const missingWays = c.ways.filter(w => !secs.some(sec => isRecord(map(sec.as)[w])));
      const missingPurpose = c.purpose && !secs.some(sec => isRecord(map(sec.for)[c.purpose!])) ? c.purpose : undefined;
      if (!missingWays.length && missingPurpose === undefined) continue;
      const key = `${c.agent}\0${c.ways.join(",")}\0${c.purpose ?? ""}`, prev = dedup.get(key);
      if (!prev || c.at > prev.at) dedup.set(key, { agent: c.agent, run: { ways: c.ways, ...(c.purpose ? { purpose: c.purpose } : {}) }, missing: { ...(missingWays.length ? { ways: missingWays } : {}), ...(missingPurpose ? { purpose: missingPurpose } : {}) }, at: c.at });
    }
    return [...dedup.values()].sort((a, b) => b.at - a.at);
  }

  async function servers(scope: RunScope) {
    const entries = new Map<string, Source & { name: string; runs: string; http: boolean }>();
    for (const { level, mount, folders } of await files.layers(at(scope))) {
      if (!folders?.tools) continue;
      const path = mount + folders.tools + "/mcp.json", file = await files.read(at(scope), path);
      if (!file.text) continue;
      for (const [name, config] of Object.entries(map(map(JSON.parse(file.text)).mcpServers))) {
        const row = map(config), url = text(row.url), cmd = text(row.command), runs = url ?? (cmd && [cmd, ...strings(row.args)].join(" "));
        if (runs) entries.set(name, { name, runs, path, level, http: !!url });
      }
    }
    return entries;
  }
  const signIn = serverSignIn(app, async (user, name) => {
    const entry = (await servers({ user, session: "none" })).get(name);
    if (!entry?.http) throw new Error("No such HTTP server.");
    return entry.runs;
  });
  const external = {
    signIn,
    async list(scope: RunScope) {
      const entries: Api.ExternalEntry[] = [];
      for (const folder of ["rules", "tools", "hooks"]) {
        const { items, off } = await read(scope, folder);
        for (const { header, name, path, level } of items.values()) {
          const runs = text(header.command) ?? text(header.url);
          if (!runs) continue;
          const kind = folder === "hooks" ? "hook" : folder === "rules" ? "rule-command" : header.url ? "http-tool" : "command-tool";
          entries.push({ kind, name, path, level, runs, state: off.has(folder + "/" + name) ? "off" : await app.switches.state(scope.user, { kind, name, target: runs }) });
        }
      }
      for (const { name, path, level, runs, http } of (await servers(scope)).values()) {
        const kind = "mcp-server", state = await app.switches.state(scope.user, { name, kind, target: runs });
        entries.push({ name, kind, state, path, level, runs, ...(http ? { signIn: await signIn(scope.user).state(name, runs) } : {}) });
      }
      return entries;
    },
  };
  return {
    definitions: { ...baseDefs, generalRuns }, external,
    rules: {
      list: rules,
      async test(scope: RunScope, rule: string, turn: string) {
        if (!(await rules(scope)).some(r => r.name === rule)) throw new Error("missing_rule");
        const rows = app.db.query<{ body: string }, string[]>("SELECT body FROM rule_firing WHERE user=? AND chat=? AND turn=? AND rule=? ORDER BY seq").all(scope.user, scope.chat!, turn, rule);
        return { rule, turn, fired: rows.length > 0, firings: rows.map(r => JSON.parse(r.body)) };
      },
      facts: (_scope: RunScope): import("../../app/host-contracts").ListedFact[] => env.facts.defs().map((f: Fields) => ({ ...f, from: "host" as const })),
    },
  };
}

// Pi handles discovery, registration, PKCE, token exchange and refresh.
type OAuthStore = ReturnType<NonNullable<McpHost["oauth"]>>["store"];
type OAuthState = Parameters<OAuthStore["save"]>[0];
type Auth = Extract<Awaited<ReturnType<McpClientManager["signIn"]>>, { kind: "redirect" }>;
type Flow = { key: string; auth: Auth; name: string; manager: McpClientManager };
function serverSignIn(app: App, resolve: (user: string, name: string) => Promise<string>) {
  const flows = new Map<string, Flow>(), ended = new Map<string, string>(), origins = new Map<string, Set<string>>();
  const writes = new OneAtATime(), refresh = new OneAtATime();
  const credentials = async () => map(await app.secrets.read("mcp")) as Record<string, OAuthState>;
  const save = (key: string, state?: OAuthState) => writes.run(async () => {
    const all = await credentials(); if (state) all[key] = state; else delete all[key];
    await app.secrets.write("mcp", JSON.parse(JSON.stringify(all)));
  });
  return (user: string) => {
    const identity = (name: string, url: string) => JSON.stringify([user, name, url]);
    const originState = (name: string, origin: string) => app.switches.state(user, { kind: "mcp-sign-in", name, target: origin });
    const state = async (name: string, address?: string) => {
      const key = identity(name, address ?? await resolve(user, name)), rec = (await credentials())[key];
      const calls = await Promise.all([...(origins.get(key) ?? [])].map(async origin => ({ origin, state: await originState(name, origin) })));
      return { signedIn: !!rec?.tokens, needed: !rec?.tokens, until: rec?.tokensExpireAt ?? null, flow: [...flows].find(([, f]) => f.key === key)?.[0] ?? null, ended: ended.get(key) ?? null, calls };
    };
    const take = async (id: string) => {
      const f = flows.get(id); if (!f || f.key !== identity(f.name, await resolve(user, f.name))) throw new Error("Sign-in expired.");
      flows.delete(id); return f;
    };
    return {
      state,
      async start(name: string, { redirect = "http://127.0.0.1/callback" }: { redirect?: string }) {
        const url = await resolve(user, name), key = identity(name, url);
        const allowed = async () => await app.switches.state(user, { name, kind: "mcp-server", target: url }) === "on";
        if (!await allowed()) throw new Error("This MCP server is not switched on.");
        const config = { name, url, transport: "http" as const, oauth: {} }, gate = new OwnerGate(); gate.enable(config);
        const waits = new Set<string>(), calls = new Set<string>(); ended.delete(key); origins.set(key, calls);
        const manager = new McpClientManager(gate, [config], {
          oauth: () => ({ store: { async load() { return (await credentials())[key]; }, save: v => save(key, v), withRefreshLock: fn => refresh.run(fn) } }),
          async fetch(input, init) {
            if (!await allowed()) throw new Error("Disabled.");
            const origin = new URL(input).origin;
            if (origin !== new URL(url).origin) { calls.add(origin); if (await originState(name, origin) !== "on") { waits.add(origin); throw new Error("Waiting for the owner."); } }
            return fetch(input, { ...init, redirect: "error" });
          },
        });
        try {
          const auth = await manager.signIn(name, redirect);
          if (auth.kind === "authorized") { await manager.close(); return { signedIn: true as const }; }
          const flow = crypto.randomUUID(); flows.set(flow, { name, auth, key, manager });
          return { flow, url: auth.authorizationUrl, redirect: auth.redirectUrl };
        } catch { await manager.close(); if (waits.size) return { waits: [...waits] }; throw new Error("MCP sign-in failed."); }
      },
      async finish(flow: string, answer: { url: string } | { code: string; state: string; iss?: string }) {
        const { manager, auth, name } = await take(flow);
        try {
          if ("url" in answer) {
            const url = new URL(answer.url), q = new URLSearchParams(url.search); url.search = "";
            if (url.href !== auth.redirectUrl) throw new Error();
            await auth.complete({ code: q.get("code") ?? "", state: q.get("state") ?? "", iss: q.get("iss") ?? undefined });
          } else await auth.complete(answer);
          return await state(name);
        } catch { throw new Error("MCP sign-in failed."); } finally { await manager.close(); }
      },
      async cancel(flow: string) { const { manager, key } = await take(flow); ended.set(key, "The sign-in was cancelled."); await manager.close(); },
      async out(name: string) { const key = identity(name, await resolve(user, name)); for (const [id, f] of flows) if (f.key === key) { flows.delete(id); await f.manager.close(); } await save(key); },
    };
  };
}
