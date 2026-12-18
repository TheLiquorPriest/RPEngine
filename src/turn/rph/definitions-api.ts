// PLAN §§1,3. Read the same mounted tree the Files page edits, including per-key
// overrides in agent folders. Never resolve a path supplied by the caller on disk.
import type * as Api from "../../shared/api";
import { earlierSettings, compareSettings } from "./carried-settings";
import type { RunAs, UnreadKey } from "../../shared/host-contracts";
import { YAML } from "bun";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { SHIPPED_GUIDANCE, parseDefinition, readList } from "rp-harness/helpers";
import { McpClientManager, OwnerGate, tokens, type McpHost } from "rp-harness";
import type { RunScope, LayerLevel } from "rp-harness/contracts";
import { OneAtATime } from "../../app/disk";
import type { App } from "../../app";
import { loadGuidance } from "../../app/guidance";
import { isRecord } from "../../shared/json";
import { NO_CHAT } from "../../tree";
import { connectionDocuments } from "./models-api";

let toolNames: Promise<string[]> | undefined;
export function harnessTools() {
  return toolNames ??= readdir(join(SHIPPED_GUIDANCE,".tools")).then(files =>
    files.flatMap(name => /^[\w-]+\.md$/.test(name) ? [name.slice(0,-3)] : []));
}

type Fields = Record<string, unknown>;
type Source = { level: LayerLevel; path: string };
type Part = Source & { name: string; hash: string; text: string; header: Fields; replaces: Source[] };
type Layer = { level: LayerLevel; mount: string; folders?: Partial<Record<string, string>>; config?: string };
type Tool = { name: string; family: string; description: string; parameters: unknown };
interface Port {
  layers(scope: RunScope): Promise<readonly Layer[]>;
  read(scope: RunScope, path: string): Promise<{ status: string; text?: string }>;
  find(scope: RunScope, ask: Fields): Promise<{ status: string; hits?: readonly { path: string; type?: string }[] }>;
}
const map = (value: unknown): Fields => isRecord(value) ? value : {};
const strings = (value: unknown) => readList(value)?.filter((v): v is string => typeof v === "string") ?? [];
const text = (value: unknown) => typeof value === "string" ? value : undefined;
const on = (value: unknown, mode = "on") => Array.isArray(value) ? strings(value)
  : Object.entries(map(value)).filter(([key, v]) => key !== "*" && (v === mode || v === true)).map(([key]) => key);
const at = (scope: RunScope) => scope.chat === NO_CHAT ? { user: scope.user, session: scope.session } : scope;
function merged(base: Fields, override: Fields): Fields {
  const value = { ...base };
  for (const [k, v] of Object.entries(override)) {
    if (k !== "__proto__") value[k] = isRecord(v) ? merged(map(base[k]), v) : v;
  }
  return value;
}
function parse(raw: string, yaml: boolean) {
  const front = yaml ? undefined : /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(raw);
  const header = map(YAML.parse(yaml ? raw : front?.[1] ?? ""));
  return { header, text: front ? raw.slice(front[0].length) : raw };
}

async function tree(files: Port, scope: RunScope, kind: string) {
  scope = at(scope);
  const items = new Map<string, Part>(), off = new Set<string>();
  const unread: (Source & { reason: string })[] = [];
  for (const layer of await files.layers(scope)) {
    const { level, mount, folders, config } = layer;
    if (config) {
      const row = await files.read(scope, mount + config);
      if (row.text) try {
        const settings = map(YAML.parse(row.text));
        for (const key of strings(map(settings.stack).off ?? settings.off)) off.add(key.replace(/^.*?\.?([a-z]+)\//, "$1/").replace(/\.md$/, ""));
      } catch { unread.push({ level, path: mount + config, reason: "yaml" }); }
    }
    if (!folders?.[kind]) continue;
    const root = mount + folders[kind];
    const found = await files.find(scope, { by: "list", path: root, depth: 2, limit: Number.POSITIVE_INFINITY });
    if (found.status !== "found") continue;
    const hits = (found.hits ?? []).filter(f => f.type === "file" && (/\.(md|ya?ml)$/.test(f.path) || kind === "tools" && f.path.endsWith(".json") && !f.path.endsWith("/mcp.json")));
    for (let i = 0; i < hits.length; i += 16) await Promise.all(hits.slice(i, i + 16).map(async ({ path }) => {
      const relative = path.slice(root.length + 1);
      if (kind === "skills" && !relative.endsWith("/SKILL.md")) return;
      const name = relative.replace(/(?:\/SKILL)?\.(?:md|ya?ml|json)$/, "");
      const raw = await files.read(scope, path);
      if (raw.text === undefined) { unread.push({ level, path, reason: raw.status }); return; }
      try {
        const previous = items.get(name);
        const part = parse(raw.text, /\.(ya?ml|json)$/.test(path));
        const header = kind === "agents" ? merged(previous?.header ?? {}, part.header) : part.header;
        const replaces = previous ? [{ level: previous.level, path: previous.path }, ...previous.replaces] : [];
        items.set(name, { name, level, path, hash: new Bun.CryptoHasher("sha256").update(raw.text).digest("hex"), header, text: part.text, replaces });
      } catch { unread.push({ level, path, reason: "yaml" }); }
    }));
  }
  return { items, off, unread };
}

function agentParts(items: Map<string, Part>, name: string) {
  const agent = items.get(name + "/agent") ?? items.get(name);
  if (!agent) return;
  const { header } = agent;
  const parents = ["_all", "_tier." + header.tier, "_lane." + header.lane, name];
  const section = (key: string) => parents.reduce((out, who) => merged(out, items.get(who + "/" + key)?.header ?? {}), {} as Fields);
  return { agent, config: section("config"), context: section("context"), tools: section("tools"),
    permissions: section("permissions"), skills: map(section("skills").skills) };
}

export async function rights(files: Port, scope: RunScope, name: string) {
  const { items } = await tree(files, scope, "agents");
  const parts = agentParts(items, name);
  return (right: string) => text(right.split(".").reduce<unknown>((v, k) => map(v)[k], parts?.permissions));
}

type Connections = { default: string | null; connections: readonly { id: string; name: string; model?: string | null; effort?: Api.Effort | null }[] };
export function definitionReads(env: { files: import("rp-harness/contracts").FilesPort; tools: { all(scope: RunScope): Promise<Tool[]> } },
  connections: (user: string) => Promise<Connections>) {
  const files = env.files;
  const inFlight = new Map<string, Promise<Awaited<ReturnType<typeof tree>>>>();
  function read(scope: RunScope, kind: string) {
    const key = JSON.stringify([scope.user, scope.chat, kind]);
    let pending = inFlight.get(key);
    if (!pending) {
      pending = tree(files, scope, kind).finally(() => inFlight.delete(key));
      inFlight.set(key, pending);
    }
    return pending;
  }
  async function list(scope: RunScope, run?: RunAs & { as?: string }): Promise<Api.AgentShown[]> {
    const [{ items, off }, d] = await Promise.all([read(scope, "agents"), connections(scope.user)]);
    const names = [...new Set([...items.keys()].filter(k => !k.startsWith("_") && (!k.includes("/") || k.endsWith("/agent"))).map(k => k.split("/")[0]!))].sort();
    return names.map((name): Api.AgentShown => {
      const { agent, config, context, tools, permissions } = agentParts(items, name)!;
      const { path, level, header, replaces } = agent;
      const parsed = parseDefinition({ path, text: "---\n" + YAML.stringify(header) + "\n---\n" + agent.text }, name).definition;
      const connection = text(config.connection);
      const ref = !connection || connection === "default" ? d.default : connection;
      const c = d.connections.find(c => c.id === ref || c.name === ref);
      const model = text(config.model) ?? c?.model ?? null, specified = (["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const).find(e => e === config.effort);
      const effort = specified ?? c?.effort ?? null;
      const toolsAs = (["auto", "native", "text"] as const).find(t => t === config.toolsAs);
      const specific = map(map(context.as)[run?.as ?? run?.ways?.[0] ?? (name === "assistant" ? "talk" : "turn")]);
      const purpose = map(map(context.for)[run?.purpose ?? ""]);
      const given = merged(merged(map(context.given), map(specific.given)), map(purpose.given));
      const toolsOf = map(tools.tools);
      return {
        name, path, level, replaces, description: parsed?.description ?? text(header.description) ?? "",
        purposes: Object.fromEntries([
          ...Object.entries(map(header.purposes ?? context.purposes)).map(([k,v]) => [k,strings(v)]),
          ...Object.entries(map(context.for)).flatMap(([key, value]) => {
            const fields = map(map(value).given);
            if (!Object.keys(fields).length) return [];
            const names = fields["*"] === "off" ? fields : merged(given,fields);
            return [[key,[...on(names),...on(names,"first")]]];
          }),
        ]), speaks: header.speaks === undefined ? undefined : strings(header.speaks), starts: header.starts === undefined ? undefined : strings(header.starts),
        ...(agent.name.endsWith("/agent") ? { parts: [...items.values()].filter(p => p.name.startsWith(name + "/"))
          .map(({ path, level, hash }) => ({ part: path.split("/").at(-1)!, path, level, hash })),
          sources: Object.entries({ config, permissions }).flatMap(([section, fields]) =>
            Object.entries(fields).map(([key,value]) => {
              const source = [name, "_lane." + header.lane, "_tier." + header.tier, "_all"].map(who => items.get(who + "/" + section)).find(p => p && key in p.header);
              return { level: source?.level ?? level, path: source?.path ?? path, key, value: value as Api.JsonValue };
            })) } : {}),
        tier: text(header.tier), lane: text(header.lane), writer: text(header.writer),
        ...(header.standing === true ? { standing: true } : {}),
        off: off.has("agents/" + name) || header.enabled === false,
        tools: on(header.tools ?? toolsOf, "held").filter(id => id !== "picture_draw" || permissions.draw === "yes" || permissions.draw === "reply"), reads: on(header.reads ?? context.reads),
        given: Array.isArray(header.given) ? strings(header.given) : [...on(given), ...on(given, "first")],
        outOfReach: [...new Set([...on(tools.families, "out"), ...on(toolsOf, "out")])], model: text(config.model) ?? connection, effort: specified, toolsAs,
        runsOn: { connection: c ? { id: c.id, name: c.name } : null, model, effort, sent: effort, profile: text(config.profile) ?? null,
          from: { connection: { by: ref === d.default ? "default" : "definition" },
            model: { by: config.model ? "definition" : "connection" }, effort: { by: config.effort ? "definition" : "connection" } } as const },
      };
    });
  }
  const get = async (scope: RunScope, name: string) => (await list(scope)).find(d => d.name === name);
  const registered = async (scope: RunScope): Promise<Tool[]> => env.tools.all({ ...at(scope), session: "none" });
  async function declared(scope: RunScope, name: string) {
    const [d, all] = await Promise.all([get(scope, name), registered(scope)]);
    const byName = new Map(all.map(t => [t.name, t]));
    // loadGuidance applies wordingOf and mergedLineSet to definition-specific parts.
    const guidance = loadGuidance(env.files, at(scope)).as(name);
    const tools = await Promise.all((d?.tools ?? []).map(async name => {
      const item = byName.get(name), part = await guidance.tool(name);
      const description = part?.description ?? item?.description ?? "";
      const chars = JSON.stringify({ name, description, parameters: item?.parameters }).length;
      return { name, description, family: item?.family ?? name, chars, tokens: tokens(chars) };
    }));
    return { tools, tokens: tools.reduce((n, t) => n + t.tokens, 0), most: all.length };
  }
  async function stack(scope: RunScope, name: string, options?: { run?: RunAs; situations?: readonly string[] }) {
    const { items } = await read(scope, "agents");
    const parts: (Api.StackPartRow & { text: string })[] = [];
    for (const key of [name, name + "/identity", name + "/system-prompt"]) {
      const p = items.get(key);
      if (p?.text) parts.push({ kind: "definition", part: key, level: p.level, path: p.path, text: p.text, where: "opening" });
    }
    const agent = await get(scope, name);
    for (const key of agent?.reads ?? []) {
      if (key === "rules") continue;
      for (const layer of [...await files.layers(at(scope))].reverse()) {
        const path = layer.mount + key + ".md";
        const row = await files.read(at(scope), path);
        if (row.status === "read" && row.text) {
          parts.push({ kind: "instruction", part: key, path, level: layer.level, text: row.text, where: "opening" });
          break;
        }
      }
    }
    return parts;
  }
  async function workflows(scope: RunScope) {
    const { items, off } = await read(scope, "workflows");
    return [...items.values()].filter(p => !off.has("workflows/" + p.name)).map(({ name, path, level, replaces, header, text: body }) => ({
      name, path, level, replaces, header: header as import("../../shared/json").JsonObject, text: body, when: text(header.when), situations: strings(header.situations),
      phases: Object.entries(map(header.phases)).map(([name, v]) => ({ name, line: text(v) ?? text(map(v).line) ?? "", skills: strings(map(v).skills) })),
    }));
  }
  async function rules(scope: RunScope) {
    const { items, off } = await read(scope, "rules");
    const layers = await files.layers(at(scope));
    const needs = new Map<string, Promise<boolean>>();
    const exists = (name: string) => {
      if (items.has(name)) return !off.has("rules/" + name) && items.get(name)?.header.enabled !== false;
      const group = name.startsWith("skills/") ? "skills" : name.startsWith("workflows/") ? "workflows" : null;
      if (group) return !off.has(name) && read(scope, group).then(({ items }) => items.has(name.slice(group.length + 1)));
      if (!needs.has(name)) needs.set(name, Promise.all(layers.map(layer =>
        files.read(at(scope), layer.mount + name.replace(/\.md$/, "") + ".md"))).then(rows => rows.some(r => r.status === "read")));
      return needs.get(name)!;
    };
    return Promise.all([...items.values()].map(async ({ name, path, level, replaces, header }) => {
      const trigger = (["pattern", "question", "moment", "command", "interval"] as const).find(k => k in header) ?? "always";
      const required = typeof header.needs === "string" ? [header.needs] : strings(header.needs);
      const missing = (await Promise.all(required.map(exists))).includes(false);
      const disabled = off.has("rules/" + name) || header.enabled === false;
      const example = name.startsWith("examples/");
      return { name, path, level, replaces, description: text(header.description) ?? "", title: text(header.title),
        agents: Array.isArray(header.agents) ? strings(header.agents) : "all" as const, trigger: trigger as NonNullable<Api.RuleView["trigger"]>, skills: strings(header.skills),
        inForce: !disabled && !example && !missing, why: disabled ? "off" as const : example ? "example" as const : missing ? "needs" as const : undefined };
    }));
  }
  const definitions = {
    list, get, stack, declared, workflows, apply: list,
    async compareAll(scope: {user: string; chat?: string; session?: string}): Promise<{ compared: number; differing: import("../../shared/host-contracts").RunsOnCompared[] }> {
      const at = { ...scope, session: scope.session ?? "none" };
      const { items } = await read(at, "agents");
      const { prior } = await earlierSettings(files, at, items);
      return { compared: prior.size, differing: compareSettings(prior, items) };
    },
    runsOn: async (scope: RunScope, name: string) => (await get(scope, name))?.runsOn,
    async problems(scope: RunScope) {
      const results = await Promise.all(["agents", "rules", "skills", "prompts", "tools", "workflows"].map(kind => read(scope, kind)));
      const { unread } = await earlierSettings(files, at(scope), results[0]!.items);
      return [...results.flatMap(result => result.unread), ...unread.flatMap(({ level, path, reason }) => reason ? [{ level, path, reason }] : [])];
    },
    async unread(scope: RunScope): Promise<UnreadKey[]> {
      return (await earlierSettings(files, at(scope), (await read(scope, "agents")).items)).unread;
    },
    async tools(scope: RunScope) {
      const [host, owner] = await Promise.all([registered(scope),read(scope,"tools")]);
      const tools: Api.RegisteredTool[] = host.map(({ name, family }) => ({ name, family, from: "host" as const }));
      for (const name of await harnessTools()) {
        if (!tools.some(t => t.name === name)) tools.push({ name, family:name, from:"rph" });
      }
      for (const { name, path, header } of owner.items.values()) {
        if (path.endsWith(".json") && (header.command || header.url) && !tools.some(t => t.name === name))
          tools.push({ name, family:text(header.family) ?? name, from:"owner" });
      }
      return tools;
    },
    async skills(scope: RunScope) {
      const [agents, defs, skills, listed, flows] = await Promise.all([list(scope), read(scope, "agents"), read(scope, "skills"), rules(scope), workflows(scope)]);
      return agents.flatMap(({ name: definition }) => {
        const modes = agentParts(defs.items, definition)!.skills;
        return [...skills.items.keys()].map(skill => ({
          definition, skill, mode: skills.off.has("skills/" + skill) ? "off" as const : (["always", "brief", "listed", "when"] as const).find(m => m === (modes[skill] ?? modes["*"])) ?? "off" as const, from: { by: "default" as const },
          rules: listed.filter(r => r.skills.includes(skill)).map(({ name, path, level, trigger }) => ({ name, path, level, trigger })),
          phases: flows.flatMap(w => w.phases.filter(p => p.skills.includes(skill)).map(p => ({ workflow: w.name, phase: p.name, path: w.path, level: w.level }))),
        }));
      });
    },
    async handed(scope: RunScope, agent: string) {
      const [parts, tools] = await Promise.all([stack(scope, agent), declared(scope, agent)]);
      const opening = parts.map(({ text, ...p }) => ({ ...p, chars: text.length, tokens: tokens(text.length) }));
      const chars = opening.reduce((n, p) => n + p.chars, 0);
      return { agent, opening: { parts: opening, chars, tokens: tokens(chars) }, total: tokens(chars) + tools.tokens,
        tools: { list: tools.tools.map(({ description, ...t }) => t), chars: tools.tools.reduce((n, t) => n + t.chars, 0), tokens: tools.tokens, most: tools.most } };
    },
  };

  const problems = async (scope: RunScope) => (await definitions.problems(scope)).map(({ path, level, reason }) => ({ path, level, message: reason }));
  return { definitions, problems, rules: { list: rules }, read };
}

export function definitionsApi(app: App, env: Record<string, any>) {
  const files: Port = env.files;
  const { definitions, read, rules: { list: rules } } = definitionReads({ files: env.files, tools: env.tools }, user => connectionDocuments(app, user));
  async function servers(scope: RunScope) {
    const entries = new Map<string, Source & { name: string; runs: string; http: boolean }>();
    for (const { level, mount, folders } of await files.layers(at(scope))) {
      if (!folders?.tools) continue;
      const path = mount + folders.tools + "/mcp.json";
      const file = await files.read(at(scope), path);
      if (!file.text) continue;
      const { mcpServers } = map(JSON.parse(file.text));
      for (const [name, config] of Object.entries(map(mcpServers))) {
        const row = map(config);
        const url = text(row.url), command = text(row.command);
        const runs = url ?? (command && [command, ...strings(row.args)].join(" "));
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
      const entries: import("../../shared/api").ExternalEntry[] = [];
      for (const folder of ["rules", "tools", "hooks"]) {
        const { items, off } = await read(scope, folder);
        for (const { header, name, path, level } of items.values()) {
          const runs = text(header.command) ?? text(header.url);
          if (!runs) continue;
          const kind = folder === "hooks" ? "hook" : folder === "rules" ? "rule-command" : header.url ? "http-tool" : "command-tool";
          const state = off.has(folder + "/" + name) ? "off" : await app.switches.state(scope.user, { kind, name, target: runs });
          entries.push({ kind, name, path, level, runs, state });
        }
      }
      for (const { name, path, level, runs, http } of (await servers(scope)).values()) {
        const kind = "mcp-server";
        const state = await app.switches.state(scope.user, { name, kind, target: runs });
        entries.push({ name, kind, state, path, level, runs, ...(http ? { signIn: await signIn(scope.user).state(name, runs) } : {}) });
      }
      return entries;
    },
  };
  return { definitions, external, rules: { list: rules,
    async test(scope: RunScope, rule: string, turn: string) {
      if (!(await rules(scope)).some(r => r.name === rule)) throw new Error("missing_rule");
      const rows = app.db.query<{body:string}, string[]>(
        "SELECT body FROM rule_firing WHERE user=? AND chat=? AND turn=? AND rule=? ORDER BY seq"
      ).all(scope.user,scope.chat!,turn,rule);
      return { rule, turn, fired: rows.length > 0, firings: rows.map(r => JSON.parse(r.body)) };
    },
    facts: (_scope: RunScope): import("../../app/host-contracts").ListedFact[] => env.facts.defs().map((f: Fields) => ({ ...f, from: "host" as const })) } };
}

// Pi handles discovery, registration, PKCE, token exchange and refresh. Check
// each origin before a request, even if metadata changed since the last login.
type OAuthStore = ReturnType<NonNullable<McpHost["oauth"]>>["store"];
type OAuthState = Parameters<OAuthStore["save"]>[0];
type Auth = Extract<Awaited<ReturnType<McpClientManager["signIn"]>>, { kind: "redirect" }>;
type Flow = { key: string; auth: Auth; name: string; manager: McpClientManager };

function serverSignIn(app: App, resolve: (user: string, name: string) => Promise<string>) {
  const flows = new Map<string, Flow>(), ended = new Map<string, string>();
  const origins = new Map<string, Set<string>>();
  const writes = new OneAtATime(), refresh = new OneAtATime();
  const credentials = async () => map(await app.secrets.read("mcp")) as Record<string, OAuthState>;
  const save = (key: string, state?: OAuthState) => writes.run(async () => {
    const all = await credentials();
    if (state) all[key] = state;
    else delete all[key];
    await app.secrets.write("mcp", JSON.parse(JSON.stringify(all)));
  });
  return (user: string) => {
    const identity = (name: string, url: string) => JSON.stringify([user, name, url]);
    const originState = (name: string, origin: string) => app.switches.state(user, { kind: "mcp-sign-in", name, target: origin });
    const state = async (name: string, address?: string) => {
      const key = identity(name, address ?? await resolve(user, name));
      const record = (await credentials())[key];
      const calls = await Promise.all([...(origins.get(key) ?? [])].map(async origin => ({ origin, state: await originState(name, origin) })));
      return { signedIn: !!record?.tokens, needed: !record?.tokens, until: record?.tokensExpireAt ?? null,
        flow: [...flows].find(([, f]) => f.key === key)?.[0] ?? null, ended: ended.get(key) ?? null, calls };
    };
    const take = async (id: string) => {
      const f = flows.get(id);
      if (!f || f.key !== identity(f.name, await resolve(user, f.name))) throw new Error("Sign-in expired.");
      flows.delete(id);
      return f;
    };
    return {
      state,
      async start(name: string, { redirect = "http://127.0.0.1/callback" }: { redirect?: string }) {
        const url = await resolve(user, name), key = identity(name, url);
        const allowed = async () => await app.switches.state(user, { name, kind: "mcp-server", target: url }) === "on";
        if (!await allowed()) throw new Error("This MCP server is not switched on.");
        const config = { name, url, transport: "http" as const, oauth: {} };
        const gate = new OwnerGate();
        gate.enable(config);
        const waits = new Set<string>();
        ended.delete(key);
        const calls = new Set<string>();
        origins.set(key, calls);
        const manager = new McpClientManager(gate, [config], {
          oauth: () => ({ store: {
            async load() { return (await credentials())[key]; },
            save: value => save(key, value),
            withRefreshLock: fn => refresh.run(fn),
          } }),
          async fetch(input, init) {
            if (!await allowed()) throw new Error("Disabled.");
            const origin = new URL(input).origin;
            if (origin !== new URL(url).origin) {
              calls.add(origin);
              if (await originState(name, origin) !== "on") {
                waits.add(origin);
                throw new Error("Waiting for the owner.");
              }
            }
            return fetch(input, { ...init, redirect: "error" });
          },
        });
        try {
          const auth = await manager.signIn(name, redirect);
          if (auth.kind === "authorized") { await manager.close(); return { signedIn: true as const }; }
          const flow = crypto.randomUUID();
          flows.set(flow, { name, auth, key, manager });
          return { flow, url: auth.authorizationUrl, redirect: auth.redirectUrl };
        } catch {
          await manager.close();
          if (waits.size) return { waits: [...waits] };
          throw new Error("MCP sign-in failed.");
        }
      },
      async finish(flow: string, answer: { url: string } | { code: string; state: string; iss?: string }) {
        const { manager, auth, name } = await take(flow);
        try {
          if ("url" in answer) {
            const url = new URL(answer.url);
            const query = new URLSearchParams(url.search);
            url.search = "";
            if (url.href !== auth.redirectUrl) throw new Error();
            await auth.complete({ code: query.get("code") ?? "", state: query.get("state") ?? "", iss: query.get("iss") ?? undefined });
          } else await auth.complete(answer);
          return await state(name);
        } catch { throw new Error("MCP sign-in failed."); }
        finally { await manager.close(); }
      },
      async cancel(flow: string) {
        const { manager, key } = await take(flow);
        ended.set(key, "The sign-in was cancelled.");
        await manager.close();
      },
      async out(name: string) {
        const key = identity(name, await resolve(user, name));
        for (const [id, f] of flows) if (f.key === key) { flows.delete(id); await f.manager.close(); }
        await save(key);
      },
    };
  };
}
