// RPE connection documents and the Pi provider registry used by pages and Chord (PLAN §§1,3).
import { builtinProviders, createCredentialStore, createRphModels, estimateMessageChars, getSupportedThinkingLevels, tokens } from "rp-harness";
import { placeOf } from "rp-harness/helpers";
import type { HostModelDefault, HostModelDefaultAsk, HostModelInfo, HostModelResolved } from "rp-harness/contracts";
import type { App } from "../../app";
import type { ConnectionInput, ConnectionList, ConnectionsApi, ConnectionView, ModelLimits, SignInStart } from "../../app/connections";
import { OneAtATime, readText } from "../../app/disk";
import { yamlMapping } from "../../app/yaml";
import { isRecord } from "../../shared/json";

type Stored = Omit<ConnectionView, "headers" | "default" | "key" | "signedIn"> & { headers?: string[] };
type Credential = Awaited<ReturnType<ReturnType<typeof createRphModels>["login"]>>;
interface Secrets {
  keys: Record<string, string>;
  places: Record<string, string>;
  headers: Record<string, Record<string, string>>;
  signins: Record<string, Credential>;
}
interface Docs {
  user: string;
  connections: Stored[];
  default: string | null;
  secrets: Secrets;
  waiting: Set<string>;
}
const writes = new OneAtATime();
const providerId = (id: string) => id === "openai-compatible" ? "openai" : id;
function registry(credentials = createCredentialStore()) {
  const pi = createRphModels({ credentials });
  for (const p of builtinProviders()) pi.setProvider(p);
  return pi;
}
const pi = registry();

export async function connectionDocuments(app: App, user = app.auth.owner ?? app.config.lumiverse.user ?? ""): Promise<Docs> {
  const [doc, scoped] = await Promise.all([app.models.loadConnections({ user }), app.models.loadSecrets({ user })]);
  const raw = scoped === null && process.env.NODE_ENV === "test" ? await app.secrets.read("models") : scoped;
  if (doc != null && (!isRecord(doc) || !Array.isArray(doc.connections))) throw new Error("Invalid connection document.");
  if (scoped != null && !isRecord(scoped)) throw new Error("Invalid connection secrets.");
  const secrets = { v: 1, keys: {}, places: {}, headers: {}, signins: {}, ...(isRecord(raw) && (scoped || isRecord(raw.keys)) ? raw : {}) } as Secrets;
  const connections = (isRecord(doc) ? doc.connections as Stored[] : []).map(c => {
    if (!c.id || !c.provider) throw new Error("Invalid connection.");
    if (!isRecord(c.headers)) return c;
    const headers = Object.entries(c.headers).filter((e): e is [string, string] => typeof e[1] === "string");
    secrets.headers[c.id] = { ...Object.fromEntries(headers), ...secrets.headers[c.id] };
    return { ...c, headers: Object.keys(c.headers) };
  });
  const waiting = new Set<string>();
  for (const c of connections) {
    if (!secrets.keys[c.id] && !Object.keys(secrets.headers[c.id] ?? {}).length) continue;
    const target = destination(c);
    if (secrets.places[c.id] !== target &&
        await app.switches.state(user, { kind: "connection", name: c.name, target }) !== "on") waiting.add(c.id);
  }
  return { user, connections, waiting, default: isRecord(doc) && typeof doc.default === "string" ? doc.default : null, secrets };
}

function destination(c: Stored) {
  const fields = requiredSettings(c.provider).map(s => s.name);
  if (fields.length && !c.baseUrl) {
    const template = pi.getModels(c.provider)[0]?.baseUrl;
    if (template) return placeOf(c.provider, template.replace(/\{(\w+)\}/g, (_, k) => encodeURIComponent(c.settings?.[k] ?? "")));
  }
  return placeOf(c.provider, c.baseUrl, fields, c.settings);
}

function find(d: Docs, ref: string | null) {
  const id = ref ?? d.default;
  return d.connections.find(c => c.id === id) ?? d.connections.find(c => c.name === id);
}

function view(d: Docs, c: Stored): ConnectionView {
  const { id, name, auth, provider, model, effort, limits, reported, retries, serialTools, messageThreads, settings, api, baseUrl } = c;
  return {
    id, name, auth, provider, model, effort, limits, reported, retries, serialTools, messageThreads, settings, api, baseUrl,
    headers: c.headers?.map(name => ({ name, set: typeof d.secrets.headers[id]?.[name] === "string" })),
    key: auth === "key" ? { set: Boolean(d.secrets.keys[id]), waiting: d.waiting.has(id) } : null,
    default: d.default === id,
    ...(auth === "signin" ? { signedIn: !!d.secrets.signins[provider] } : {}),
  };
}

async function authFor(app: App, d: Docs, c: Stored) {
  if (d.waiting.has(c.id) || (c.auth === "signin" && c.baseUrl)) throw new Error("Connection awaiting approval.");
  let apiKey = c.auth === "key" ? d.secrets.keys[c.id] : undefined;
  if (c.auth === "signin") {
    apiKey = await writes.run(async () => {
      const { secrets } = await connectionDocuments(app, d.user);
      const stored = secrets.signins[c.provider];
      if (!stored) return undefined;
      const credentials = createCredentialStore();
      const session = registry(credentials);
      await credentials.modify(c.provider, async () => stored);
      const auth = await session.getAuth(c.provider);
      const next = await credentials.read(c.provider);
      if (next && JSON.stringify(stored) !== JSON.stringify(next)) {
        secrets.signins[c.provider] = next;
        await app.models.saveSecrets({ user: d.user }, secrets);
      }
      return auth?.auth.apiKey;
    });
  }
  const headers = Object.fromEntries((c.headers ?? []).flatMap(name => {
    const value = d.secrets.headers[c.id]?.[name];
    return typeof value === "string" ? [[name, value]] : [];
  }));
  return { apiKey, ...(Object.keys(headers).length ? { headers } : {}) };
}

function hostModelInfo(c: Stored, modelId: string): HostModelInfo {
  const compatible = c.provider === "openai-compatible" && c.api !== "openai-responses";
  const targetProvider = compatible ? c.provider : providerId(c.provider);
  const limits = modelLimits(c, modelId);
  const catalog = pi.getModel(providerId(c.provider), modelId);
  return {
    provider: c.id,
    targetProvider,
    modelId,
    name: c.name ? `${c.name} · ${modelId}` : modelId,
    connectionName: c.name,
    ...(compatible ? { api: "openai-completions" } : c.api ? { api: c.api } : catalog?.api ? { api: catalog.api } : {}),
    ...(c.baseUrl ? { baseUrl: c.baseUrl } : {}),
    ...(limits.contextWindow ? { contextWindow: limits.contextWindow.tokens } : {}),
    ...(limits.maxTokens ? { maxTokens: limits.maxTokens.tokens } : {}),
    ...(limits.pictures ? { supportsImages: limits.pictures.takes } : {}),
    ...(catalog?.reasoning !== undefined ? { reasoning: catalog.reasoning } : {}),
    ...(limits.cost ? {
      cost: {
        input: limits.cost.input,
        output: limits.cost.output,
        cacheRead: limits.cost.cacheRead,
        cacheWrite: limits.cost.cacheWrite,
      },
    } : {}),
    ...(c.effort ? { thinkingLevel: c.effort } : {}),
  };
}

export async function listHostModels(app: App, user?: string): Promise<HostModelInfo[]> {
  const d = await connectionDocuments(app, user);
  const out: HostModelInfo[] = [];
  for (const c of d.connections) {
    if (d.waiting.has(c.id)) continue;
    const ids = new Set<string>();
    if (c.model) ids.add(c.model);
    for (const id of Object.keys(c.limits ?? {})) ids.add(id);
    for (const id of Object.keys(c.reported ?? {})) ids.add(id);
    if (!ids.size) {
      const first = pi.getModels(providerId(c.provider))[0]?.id;
      if (first) ids.add(first);
    }
    for (const modelId of ids) out.push(hostModelInfo(c, modelId));
  }
  return out;
}

export async function defaultHostModel(
  app: App,
  ask: HostModelDefaultAsk,
  resolveDefinition?: (ask: HostModelDefaultAsk) => Promise<HostModelDefault | null>,
): Promise<HostModelDefault | null> {
  if (resolveDefinition) {
    const picked = await resolveDefinition(ask).catch(() => null);
    if (picked?.provider && picked.modelId) return picked;
  }
  const d = await connectionDocuments(app, ask.scope?.user);
  const c = find(d, null) ?? d.connections.find(item => !d.waiting.has(item.id) && item.model);
  if (!c || d.waiting.has(c.id) || !c.model) return null;
  return {
    provider: c.id,
    modelId: c.model,
    ...(c.effort ? { thinkingLevel: c.effort } : {}),
  };
}

export async function resolveConnectionSecret(app: App, provider: string, modelId: string, user?: string): Promise<HostModelResolved | null> {
  const d = await connectionDocuments(app, user);
  const c = d.connections.find(c => c.id === provider)
    ?? d.connections.find(c => c.provider === provider && c.model === modelId && c.id === d.default)
    ?? d.connections.find(c => c.provider === provider && c.model === modelId)
    ?? d.connections.find(c => c.provider === provider && c.id === d.default)
    ?? d.connections.find(c => c.provider === provider) ?? find(d, provider);
  if (!c) {
    if (process.env.NODE_ENV !== "test") return null;
    const apiKey = d.secrets.keys[provider];
    return typeof apiKey === "string" ? { provider, targetProvider: providerId(provider), modelId, apiKey } : null;
  }
  if (d.waiting.has(c.id)) return null;
  const resolvedModelId = modelId || c.model || "";
  const info = hostModelInfo(c, resolvedModelId);
  return {
    ...info,
    provider: provider === c.id ? c.id : info.targetProvider ?? providerId(c.provider),
    ...(c.baseUrl ? { baseUrl: c.baseUrl } : {}),
    ...await authFor(app, d, c),
  };
}

function requiredSettings(provider: string) {
  if (provider === "cloudflare-ai-gateway") return [
    { name: "CLOUDFLARE_ACCOUNT_ID", label: "Cloudflare account ID" },
    { name: "CLOUDFLARE_GATEWAY_ID", label: "AI Gateway ID" },
  ];
  return [];
}

function offers(): ConnectionList["providers"] {
  const result = pi.getProviders().filter(p => p.id !== "openai-compatible").map<ConnectionList["providers"][number]>(p => ({
    id: p.id, name: p.name, auth: [...(p.auth?.oauth ? ["signin" as const] : []), ...(p.auth?.apiKey ? ["key" as const] : [])],
    apis: [...new Set(pi.getModels(p.id).map(m => m.api))], needsBaseUrl: false,
    draws: !!p.generateImages, classifies: !!p.classify, writes: !!p.stream, embeds: p.id === "openai", settings: requiredSettings(p.id),
  }));
  result.push({ id: "openai-compatible", name: "OpenAI compatible", auth: ["key", "none"], apis: ["openai-completions", "openai-responses"],
    needsBaseUrl: true, embeds: true, draws: false, classifies: false, writes: true, settings: [] });
  return result;
}

function modelLimits(c: Stored, id = c.model ?? ""): ModelLimits {
  const own = c.limits?.[id], remote = c.reported?.[id], catalog = pi.getModel(c.provider, id);
  const figure = (key: "contextWindow" | "maxTokens") => own?.[key] != null ? { tokens: own[key], from: "user" as const }
    : catalog?.[key] ? { tokens: catalog[key], from: "pi" as const }
    : remote?.[key] != null ? { tokens: remote[key], from: "connection" as const } : null;
  const media = (key: "pictures" | "video" | "audio") => own?.[key] != null ? { takes: own[key], from: "user" as const }
    : remote?.[key] != null ? { takes: remote[key], from: "connection" as const } : null;
  const cost = own?.cost ?? catalog?.cost ?? remote?.cost;
  const limits: ModelLimits = {
    contextWindow: figure("contextWindow"), maxTokens: figure("maxTokens"),
    pictures: own?.pictures == null && catalog ? { takes: catalog.input.includes("image"), from: "pi" } : media("pictures"),
    audio: media("audio"), video: media("video"),
    cost: cost ? { cacheRead: 0, cacheWrite: 0, ...cost, from: own?.cost ? "user" : catalog ? "pi" : "connection" } : null, asked: [],
  };
  for (const key of ["contextWindow", "maxTokens", "pictures"] as const) if (!limits[key]) limits.asked.push(key);
  return limits;
}

function signIns(app: App, login: typeof pi) {
  const ended = new Map<string, string>();
  const flows = new Map<string, { user: string; provider: string; controller: AbortController; answer(code: string): void; done: Promise<void> }>();
  return (user: string) => {
    const key = (provider: string) => JSON.stringify([user, provider]);
    const state = async (provider: string) => {
      const cred = (await connectionDocuments(app, user)).secrets.signins[provider];
      const flow = [...flows].find(([, f]) => f.provider === provider && f.user === user)?.[0] ?? null;
      return { provider, signedIn: !!cred, until: cred?.type === "oauth" ? cred.expires : null, flow, ended: ended.get(key(provider)) ?? null };
    };
    const save = (provider: string, cred?: Credential) => writes.run(async () => {
      const { secrets } = await connectionDocuments(app, user);
      if (cred) secrets.signins[provider] = cred;
      else delete secrets.signins[provider];
      await app.models.saveSecrets({ user }, secrets);
    });
    const lookup = (flow: string) => {
      const f = flows.get(flow);
      if (!f || f.user !== user) throw new Error("Sign-in expired.");
      return f;
    };
    return {
      state,
      async start(provider: string) {
        const flow = crypto.randomUUID(), controller = new AbortController();
        const first = Promise.withResolvers<SignInStart>(), input = Promise.withResolvers<string>();
        ended.delete(key(provider));
        const done = login.login(provider, "oauth", {
          signal: controller.signal, prompt: () => input.promise,
          notify(event) {
            if (event.type === "auth_url") first.resolve({ flow, url: event.url, note: event.instructions ?? "", paste: new URL(event.url).searchParams.has("redirect_uri") ? "address" : "code" });
            if (event.type === "device_code") first.resolve({ flow, url: event.verificationUri, code: event.userCode, note: "", paste: null });
          },
        }).then(cred => { if (!controller.signal.aborted) return save(provider, cred); })
          .catch(() => {
            if (!controller.signal.aborted) ended.set(key(provider), "Provider sign-in failed.");
            first.reject(new Error("Provider sign-in failed."));
          }).finally(() => { flows.delete(flow); });
        flows.set(flow, { user, provider, controller, answer: input.resolve, done });
        return first.promise;
      },
      async finish(flow: string, code: string) {
        const f = lookup(flow);
        f.answer(code);
        await f.done;
        return state(f.provider);
      },
      async cancel(flow: string) {
        const f = lookup(flow);
        ended.set(key(f.provider), "Sign-in cancelled.");
        f.controller.abort();
        f.answer("");
        flows.delete(flow);
      },
      out: (provider: string) => save(provider),
    };
  };
}

type Context = Parameters<typeof pi.completeSimple>[1];
type PassSink = {
  content(text: string): void;
  reasoning(text: string): void;
  finish(result: object): void;
  error(error: object): void;
};

export function modelsApi(app: App, providers: Parameters<typeof pi.setProvider>[0][] = []) {
  const login = registry();
  for (const provider of providers) login.setProvider(provider);
  const signIn = signIns(app, login);
  const requireConnection = (d: Docs, id: string | null) => {
    const c = find(d, id);
    if (!c) throw new Error("Connection not found.");
    return c;
  };
  const change = <T>(user: string, update: (d: Docs) => T) => writes.run(async () => {
    const d = await connectionDocuments(app, user);
    const prior = structuredClone(d.secrets);
    const result = update(d);
    await app.models.saveSecrets({ user }, d.secrets);
    try {
      await app.models.saveConnections({ user }, { v: 1, default: d.default, connections: d.connections });
    } catch (error) {
      await app.models.saveSecrets({ user }, prior);
      throw error;
    }
    return result;
  });
  async function request(user: string, id: string | null) {
    const d = await connectionDocuments(app, user), c = requireConnection(d, id);
    const provider = providerId(c.provider);
    const known = c.model && pi.getModel(provider, c.model);
    const base = known || pi.getModels(provider).find(m => m.api === (c.api ?? "openai-completions")) || pi.getModels(provider)[0];
    if (!base) throw new Error("Unknown provider.");
    const compatible = c.provider === "openai-compatible" && c.api !== "openai-responses";
    const model = { ...base, id: c.model ?? base.id, provider: compatible ? c.provider : provider,
      api: compatible ? "openai-completions" : c.api ?? base.api, baseUrl: c.baseUrl ?? base.baseUrl };
    const auth = await authFor(app, d, c);
    if (c.auth !== "none" && !auth.apiKey) throw new Error("Missing credentials.");
    return { model, options: { ...auth, env: c.settings, apiKey: auth.apiKey ?? "local" } };
  }
  async function configured(user: string, key: string) {
    const file = app.paths.globalConfig;
    const settings = yamlMapping(await readText(file) ?? "", file)[key];
    if (!isRecord(settings) || typeof settings.connection !== "string") return;
    const d = await connectionDocuments(app, user);
    const c = requireConnection(d, settings.connection);
    const model = typeof settings.model === "string" ? settings.model : c.model;
    if (model) return { c, model, auth: await authFor(app, d, c) };
  }
  const core: ConnectionsApi = {
    async list(user) {
      const d = await connectionDocuments(app, user);
      return { default: d.default, connections: d.connections.map(c => view(d, c)), providers: offers() };
    },
    save(user, input: ConnectionInput, key) {
      return change(user, d => {
        const { headers, id = crypto.randomUUID(), ...fields } = input;
        const prior = input.id === undefined ? undefined : requireConnection(d, id);
        if (prior && prior.id !== id) throw new Error("Invalid connection id.");
        if (d.connections.some(c => c.id !== id && c.name === fields.name)) throw new Error("Connection name already used.");
        const c = { id, ...Object.fromEntries(Object.entries(fields).filter(([, value]) => value != null && value !== false)) } as Stored;
        if (c.provider === "openai-compatible" && !c.baseUrl) throw new Error("Server address required.");
        for (const setting of requiredSettings(c.provider)) {
          if (!c.settings?.[setting.name]?.trim()) throw new Error(setting.label + " required.");
        }
        if (c.auth === "signin" && c.baseUrl) throw new Error("A sign-in requires the provider’s own address.");
        if (prior && (destination(prior) !== destination(c) || d.waiting.has(id))) {
          if (d.secrets.keys[id] && key === undefined) throw new Error("Supply or clear the key for the new address.");
          if (prior.headers?.length && (headers === undefined || Object.values(headers ?? {}).some(v => v === null))) {
            throw new Error("Supply or clear the headers for the new address.");
          }
          delete d.secrets.keys[id];
          delete d.secrets.headers[id];
        } else if (prior?.reported) c.reported = prior.reported;
        if (key === null) delete d.secrets.keys[id];
        else if (key !== undefined) d.secrets.keys[id] = key;
        if (headers === undefined) { if (prior?.headers) c.headers = prior.headers; }
        else {
          const old = d.secrets.headers[id] ?? {};
          c.headers = Object.keys(headers ?? {});
          d.secrets.headers[id] = Object.fromEntries(Object.entries(headers ?? {}).flatMap(([k, v]) => {
            const value = v ?? old[k];
            return typeof value === "string" ? [[k, value]] : [];
          }));
        }
        if (d.secrets.keys[id] || Object.keys(d.secrets.headers[id] ?? {}).length) d.secrets.places[id] = destination(c);
        else delete d.secrets.places[id];
        d.waiting.delete(id);
        if (prior) d.connections[d.connections.indexOf(prior)] = c;
        else d.connections.push(c);
        d.default ??= id;
        return view(d, c);
      });
    },
    remove(user, id) {
      return change(user, d => {
        const c = requireConnection(d, id);
        d.connections.splice(d.connections.indexOf(c), 1);
        delete d.secrets.places[c.id];
        delete d.secrets.keys[c.id];
        delete d.secrets.headers[c.id];
        if (d.default === c.id) d.default = d.connections[0]?.id ?? null;
      });
    },
    setDefault: (user, id) => change(user, d => { d.default = requireConnection(d, id).id; }),
    async limits(user, id, model) { return modelLimits(requireConnection(await connectionDocuments(app, user), id), model); },
    async test(user, id, signal) {
      const start = Date.now();
      try {
        const { model, options } = await request(user, id);
        const answer = await pi.completeSimple(model, { messages: [{ role: "user", content: "1", timestamp: start }] }, { ...options, signal });
        if (!["error", "aborted"].includes(answer.stopReason)) return { ok: true, ms: Date.now() - start, model: model.id };
        if (answer.errorMessage) {
          // Pi retains the provider's refusal. Remove every credential sent with the request,
          // including configured header values, before returning it to either caller.
          const status = /^(\d{3}):?\s+/.exec(answer.errorMessage);
          let error = answer.errorMessage.slice(status?.[0].length ?? 0);
          if (error.startsWith("{")) {
            const body: unknown = JSON.parse(error);
            const detail = isRecord(body) && isRecord(body.error) ? body.error : body;
            if (!isRecord(detail) || typeof detail.message !== "string") throw new Error("Missing provider message.");
            error = detail.message;
          }
          const secrets = [options.apiKey, ...Object.values(options.headers ?? {})];
          for (const secret of secrets) if (secret) error = error.replaceAll(secret, "[redacted]");
          return { ok: false, ms: Date.now() - start, error: status ? `${status[1]}: ${error}` : error };
        }
      } catch { /* Transport exceptions may include request details. */ }
      return { ok: false, ms: Date.now() - start, error: "Connection test failed." };
    },
    async models(user, ref, of = "chat") {
      const d = await connectionDocuments(app, user);
      const draft = typeof ref === "object" && ref !== null ? ref : undefined;
      const c = draft ? draft.connection ? find(d, draft.connection) : undefined : requireConnection(d, typeof ref === "string" ? ref : null);
      const provider = draft?.provider ?? c!.provider, baseUrl = draft?.baseUrl ?? c?.baseUrl;
      const result = new Map<string, Awaited<ReturnType<ConnectionsApi["models"]>>[number]>();
      if (of !== "embedding") for (const m of pi.getModelsOfType(of === "picture" ? "image" : of, provider)) {
        const chat = pi.getModel(provider, m.id);
        const maxReply = c?.limits?.[m.id]?.maxTokens ?? chat?.maxTokens;
        result.set(m.id, { id: m.id, name: m.name, efforts: chat ? getSupportedThinkingLevels(chat) : undefined,
          ...(maxReply ? { maxReply, maxReplySource: c?.limits?.[m.id]?.maxTokens ? "override" : "catalog" } : {}) });
      }
      if (baseUrl && (provider === "openai-compatible" || of === "embedding" || !result.size)) {
        const saved = c && c.provider === provider && c.baseUrl === baseUrl ? await authFor(app, d, c) : undefined;
        const key = draft?.key ?? saved?.apiKey;
        try {
          const res = await fetch(baseUrl.replace(/\/$/, "") + "/models", { redirect: "error", headers: { ...saved?.headers, ...(key ? { Authorization: "Bearer " + key } : {}) } });
          const data = await res.json();
          if (isRecord(data) && Array.isArray(data.data)) for (const m of data.data) {
            if (isRecord(m) && typeof m.id === "string") result.set(m.id, { id: m.id, name: typeof m.name === "string" ? m.name : m.id });
          }
        } catch { /* Keep the local catalogue when offline. */ }
      }
      if (of === "chat" && c?.model && !result.has(c.model)) result.set(c.model, { id: c.model, name: c.model });
      return [...result.values()];
    },
    signIn,
    async draw(user, ask, signal) {
      try {
        const cfg = await configured(user, "pictures");
        if (!cfg) return { status: "none" };
        const model = pi.getModelOfType("image", cfg.c.provider, cfg.model);
        if (!model) return { status: "failed", failure: { code: "unknown_model" } };
        const reply = await pi.generateImages({ ...model, baseUrl: cfg.c.baseUrl ?? model.baseUrl }, { input: [{ type: "text", text: ask.prompt }] }, { ...cfg.auth, signal });
        const pictures = reply.output.flatMap(x => x.type === "image"
          ? [{ mimeType: x.mimeType, data: Buffer.from(x.data, "base64") }] : []);
        if (pictures.length) return { status: "drawn", connection: cfg.c.id, model: model.id, pictures };
      } catch { /* Never expose provider diagnostics. */ }
      return { status: "failed", failure: { code: "failed" } };
    },
  };
  return {
    ...core, providers: offers, offers,
    startSignIn: (user: string, provider: string) => signIn(user).start(provider),
    endSignIn: (user: string, provider: string) => signIn(user).out(provider),
    async get(user: string, id: string) {
      const d = await connectionDocuments(app, user), c = find(d, id);
      return c && view(d, c);
    },
    async count(scope: { user: string }, id: string | null, messages: (Context["messages"][number] | import("rp-harness/contracts").PromptMessage)[]) {
      const c = find(await connectionDocuments(app, scope.user), id);
      const estimate = pi.calibration.estimate(c?.provider + "/" + c?.model);
      return tokens(messages.reduce((sum, m) => sum + ("timestamp" in m ? estimateMessageChars(m, estimate) : typeof m.content === "string" ? m.content.length : JSON.stringify(m.content).length), 0), estimate);
    },
    async embed(user: string, texts: readonly string[], signal?: AbortSignal): Promise<import("../../shared/host-contracts").Embedded> {
      try {
        const cfg = await configured(user, "embedding");
        if (!cfg) return { status: "none", words: "No embedding connection configured." };
        const { c, model, auth } = cfg;
        const url = c.baseUrl ?? pi.getModels(c.provider)[0]?.baseUrl;
        if (!url) throw new Error();
        const reply = await fetch(url.replace(/\/$/, "") + "/embeddings", { method: "POST", signal, redirect: "error",
          headers: { "Content-Type": "application/json", ...auth.headers, ...(auth.apiKey ? { Authorization: "Bearer " + auth.apiKey } : {}) },
          body: JSON.stringify({ model, input: texts }) });
        const { data } = await reply.json() as { data: { embedding: number[] }[] };
        return { status: "embedded", connection: c.id, model, vectors: data.map(m => m.embedding) };
      } catch { return { status: "failed", words: "Embedding request failed." }; }
    },
    async pass(user: string, ask: import("../../shared/host-contracts").PassRequest, sink: PassSink, signal: AbortSignal) {
      try {
        const { model, options } = await request(user, ask.connection);
        const messages: unknown = ask.body.messages;
        if (!Array.isArray(messages) || !messages.every(m => isRecord(m) && typeof m.role === "string"))
          throw new Error("Invalid messages.");
        const stream = pi.streamSimple(model, { messages }, { ...options, signal });
        for await (const e of stream) {
          if (e.type === "text_delta") sink.content(e.delta);
          if (e.type === "thinking_delta") sink.reasoning(e.delta);
          if (e.type === "done") sink.finish({
            content: e.message.content.flatMap(b => b.type === "text" ? [b.text] : []).join(""),
            reasoning: e.message.content.flatMap(b => b.type === "thinking" ? [b.thinking] : []).join(""),
            model: e.message.model, finishReason: e.reason === "toolUse" ? "tool_calls" : e.reason, usage: e.message.usage,
            toolCalls: e.message.content.flatMap(b => b.type === "toolCall" ? [{ id: b.id, name: b.name, args: b.arguments }] : []) });
          if (e.type === "error") sink.error({ code: signal.aborted ? "stopped" : "provider" });
        }
      } catch { sink.error({ code: signal.aborted ? "stopped" : "provider" }); }
    },
  };
}
