// RPE connection documents and the Pi provider registry used by pages and Chord (PLAN §§1,3).
import { builtinProviders, createCredentialStore, createRphModels, estimateMessageChars, getSupportedThinkingLevels, tokens } from "rp-harness";
import * as harness from "rp-harness";
import { placeOf } from "rp-harness/helpers";
import type { HostModelDefault, HostModelDefaultAsk, HostModelInfo, HostModelResolved } from "rp-harness/contracts";
import type { App } from "../../app";
import type { ConnectionInput, ConnectionList, ConnectionsApi, ConnectionView, ModelLimits, SignInStart } from "../../app/connections";
import { OneAtATime, readText } from "../../app/disk";
import { yamlMapping } from "../../app/yaml";
import { isRecord, safeKey } from "../../shared/json";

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
type AnyModel = ReturnType<typeof pi.getAllModels>[number];
export function piModels() { return pi; }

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
  const key = c.auth === "key" ? d.secrets.keys[c.id] : undefined;
  const credentials = createCredentialStore();
  const session = c.auth === "signin" ? registry(credentials) : pi;
  const resolved = c.auth !== "signin" ? await session.getAuth(c.provider, { apiKey: key, env: c.settings })
    : await writes.run(async () => {
      const { secrets } = await connectionDocuments(app, d.user);
      const stored = secrets.signins[c.provider];
      if (!stored) throw new Error("Missing credentials.");
      await credentials.modify(c.provider, async () => stored);
      const result = await session.getAuth(c.provider, { env: c.settings });
      const next = await credentials.read(c.provider);
      if (next && JSON.stringify(stored) !== JSON.stringify(next)) {
        secrets.signins[c.provider] = next;
        await app.models.saveSecrets({ user: d.user }, secrets);
      }
      if (!result) throw new Error("Missing credentials.");
      return result;
    });
  const headers = new Headers();
  for (const [name, value] of Object.entries(resolved?.auth.headers ?? {})) if (value !== null) headers.set(name, value);
  for (const name of c.headers ?? []) {
    const value = d.secrets.headers[c.id]?.[name];
    if (typeof value === "string") headers.set(name, value);
  }
  const apiKey = resolved?.auth.apiKey ?? key, baseUrl = resolved?.auth.baseUrl ?? c.baseUrl;
  const env = { ...resolved?.env, ...c.settings };
  const authKind = c.auth === "signin" ? "oauth" as const : key ? "api_key" as const
    : resolved || Object.keys(env).length ? "env" as const : "none" as const;
  return { session, auth: { authKind, ...(baseUrl ? { baseUrl } : {}), ...(apiKey ? { apiKey } : {}),
    ...(Object.keys(env).length ? { env } : {}), ...(headers.keys().next().done ? {} : { headers: Object.fromEntries(headers) }) } };
}

function hostModelInfo(c: Stored, modelId: string): HostModelInfo {
  const compatible = c.provider === "openai-compatible" && c.api !== "openai-responses";
  const targetProvider = compatible ? c.provider : providerId(c.provider);
  const limits = modelLimits(c, modelId);
  const catalog = pi.getModel(providerId(c.provider), modelId);
  const rates = ({ from, ...cost }: NonNullable<ModelLimits["cost"]>) => cost;
  const efforts = catalog ? getSupportedThinkingLevels(catalog) : undefined;
  return {
    provider: c.id,
    targetProvider,
    modelId,
    name: c.name ? `${c.name} · ${modelId}` : modelId,
    connectionName: c.name,
    ...(efforts?.length ? { efforts } : {}),
    ...(compatible ? { api: "openai-completions" } : c.api ? { api: c.api } : catalog?.api ? { api: catalog.api } : {}),
    ...(limits.contextWindow ? { contextWindow: limits.contextWindow.tokens } : {}),
    ...(limits.maxTokens ? { maxTokens: limits.maxTokens.tokens } : {}),
    ...(limits.pictures ? { supportsImages: limits.pictures.takes } : {}),
    ...(catalog?.reasoning !== undefined ? { reasoning: catalog.reasoning } : {}),
    ...(limits.cost ? { cost: rates(limits.cost) } : {}),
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
  const cleanProvider = provider.replace(/^connection:/, "");
  const exact = d.connections.find(c => c.id === cleanProvider);
  if (!exact && (provider !== cleanProvider || /^(?:[\da-f]{32}|[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12})$/i.test(cleanProvider))) return null;
  const c = exact
    ?? d.connections.find(c => c.provider === cleanProvider && c.model === modelId && c.id === d.default)
    ?? d.connections.find(c => c.provider === cleanProvider && c.model === modelId)
    ?? d.connections.find(c => c.provider === cleanProvider && c.id === d.default)
    ?? d.connections.find(c => c.provider === cleanProvider) ?? find(d, cleanProvider);
  if (!c) {
    if (process.env.NODE_ENV !== "test") return null;
    const apiKey = d.secrets.keys[cleanProvider];
    return typeof apiKey === "string" ? { provider: cleanProvider, targetProvider: providerId(cleanProvider), modelId, apiKey } : null;
  }
  if (d.waiting.has(c.id) || c.auth === "signin" && (!d.secrets.signins[c.provider] || c.baseUrl)) return null;
  const resolvedModelId = modelId || c.model || "";
  const info = hostModelInfo(c, resolvedModelId);
  return {
    ...info,
    provider: cleanProvider === c.id ? c.id : info.targetProvider ?? providerId(c.provider),
    ...(await authFor(app, d, c)).auth,
  };
}

function requiredSettings(provider: string) {
  if (provider === "cloudflare-workers-ai") return [{ name: "CLOUDFLARE_ACCOUNT_ID", label: "Cloudflare account ID" }];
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

type Report = NonNullable<Stored["reported"]>[string];

function reportedLimits(m: Record<string, unknown>): Report {
  const result: Report = {};
  const count = (...values: unknown[]) => values.map(v => typeof v === "string" ? Number(v) : v)
    .find((v): v is number => typeof v === "number" && Number.isSafeInteger(v) && v > 0);
  const context = count(m.context_length, m.contextWindow, m.max_context_tokens);
  const output = count(m.max_output_tokens, m.max_completion_tokens, isRecord(m.top_provider) && m.top_provider.max_completion_tokens);
  if (context) result.contextWindow = context;
  if (output) result.maxTokens = output;
  const inputs = isRecord(m.architecture) && m.architecture.input_modalities;
  if (Array.isArray(inputs) && inputs.length && inputs.every(v => typeof v === "string")) {
    result.pictures = inputs.includes("image");
    result.audio = inputs.includes("audio");
    result.video = inputs.includes("video");
  }
  if (isRecord(m.pricing)) {
    const p = m.pricing;
    // OpenRouter quotes prompt/completion per token. input/output quotes use the catalog unit.
    const rate = (raw: unknown, scale = 1_000_000) => {
      const n = typeof raw === "string" && raw.trim() ? Number(raw) : raw;
      if (typeof n === "number" && n >= 0 && Number.isFinite(n * scale)) return n * scale;
    };
    const input = rate(p.prompt) ?? rate(p.input, 1), output = rate(p.completion) ?? rate(p.output, 1);
    if (input !== undefined && output !== undefined) {
      result.cost = { input, output };
      const read = rate(p.input_cache_read), write = rate(p.input_cache_write);
      if (read !== undefined) result.cost.cacheRead = read;
      if (write !== undefined) result.cost.cacheWrite = write;
    }
  }
  return result;
}

function modelLimits(c: Pick<Stored, "provider" | "model" | "limits" | "reported">, id = c.model ?? "",
  catalog: AnyModel | null | undefined = pi.getModel(providerId(c.provider), id)): ModelLimits {
  const own = c.limits?.[id], remote = c.reported?.[id];
  const known = { contextWindow: catalog && "contextWindow" in catalog ? catalog.contextWindow : undefined,
    maxTokens: catalog && "maxTokens" in catalog ? catalog.maxTokens : undefined };
  const figure = (key: "contextWindow" | "maxTokens") => own?.[key] != null ? { tokens: own[key], from: "user" as const }
    : known[key] ? { tokens: known[key], from: "pi" as const }
    : remote?.[key] != null ? { tokens: remote[key], from: "connection" as const } : null;
  const media = (key: "pictures" | "video" | "audio") => own?.[key] != null ? { takes: own[key], from: "user" as const }
    : remote?.[key] != null ? { takes: remote[key], from: "connection" as const } : null;
  const baseCost = catalog?.cost ?? remote?.cost;
  const cost = own?.cost ? { ...baseCost, ...own.cost } : baseCost;
  const limits: ModelLimits = {
    contextWindow: figure("contextWindow"), maxTokens: figure("maxTokens"),
    pictures: own?.pictures == null && catalog ? { takes: catalog.input.includes("image"), from: "pi" } : media("pictures"),
    audio: media("audio"), video: media("video"),
    cost: cost ? { cacheRead: 0, cacheWrite: 0, ...cost, from: own?.cost ? "user" : catalog?.cost ? "pi" : "connection" } : null, asked: [],
  };
  for (const key of ["contextWindow", "maxTokens", "pictures"] as const) if (!limits[key]) limits.asked.push(key);
  return limits;
}

function signIns(app: App, providers: Parameters<typeof pi.setProvider>[0][]) {
  type Input = { id: string; legacy: boolean; answer: PromiseWithResolvers<string> };
  type Flow = { screen: SignInStart; controller: AbortController; changed: PromiseWithResolvers<void>; input?: Input };
  const flows = new Map<string, Flow>();
  const ended = new Map<string, { step: "done" | "cancelled" | "error"; ended: string | null }>();
  return (user: string): ReturnType<ConnectionsApi["signIn"]> => {
    const key = (provider: string) => JSON.stringify([user, provider]);
    const state = async (provider: string) => {
      const cred = (await connectionDocuments(app, user)).secrets.signins[provider];
      const screen = flows.get(key(provider))?.screen;
      return { provider, signedIn: !!cred, until: cred?.type === "oauth" ? cred.expires : null,
        flow: null, ended: null, ...ended.get(key(provider)), ...screen };
    };
    const save = (provider: string, cred?: Credential, signal?: AbortSignal) => writes.run(async () => {
      const { secrets } = await connectionDocuments(app, user);
      signal?.throwIfAborted();
      if (cred) secrets.signins[provider] = cred;
      else delete secrets.signins[provider];
      await app.models.saveSecrets({ user }, secrets);
    });
    const lookup = (provider: string, flow: string) => {
      const f = flows.get(key(provider));
      if (!f || f.screen.flow !== flow) throw new Error("Sign-in expired.");
      return f;
    };
    function cancel(flow: string, provider: string) {
      const f = lookup(provider, flow);
      flows.delete(key(provider));
      ended.set(key(provider), { step: "cancelled", ended: "Sign-in cancelled." });
      f.controller.abort();
      f.input?.answer.reject(f.controller.signal.reason);
      f.changed.resolve();
    }
    return {
      state,
      async start(provider) {
        const k = key(provider), prior = flows.get(k);
        if (prior) cancel(prior.screen.flow, provider);
        const flow = crypto.randomUUID(), controller = new AbortController();
        const f: Flow = { screen: { flow, url: "", paste: null, note: "" }, controller, changed: Promise.withResolvers() };
        flows.set(k, f);
        ended.delete(k);
        const publish = (fields: Partial<SignInStart>) => {
          f.screen = { ...f.screen, ...fields };
          f.changed.resolve();
          f.changed = Promise.withResolvers();
        };
        let prompts = 0, stage = "preparing this installation";
        const run = async () => {
          const device = await writes.run(async () => {
            const prior = await app.secrets.read("provider-device");
            if (typeof prior === "string") return prior;
            const id = crypto.randomUUID();
            await app.secrets.write("provider-device", id);
            return id;
          });
          const login = registry();
          for (const p of providers) login.setProvider(p);
          stage = "opening the provider";
          const cred = await login.login(provider, "oauth", {
            signal: controller.signal,
            async prompt(p) {
              controller.signal.throwIfAborted();
              p.signal?.throwIfAborted();
              const id = crypto.randomUUID(), answer = Promise.withResolvers<string>();
              const abort = () => answer.reject(p.signal?.reason);
              f.input = { id, answer, legacy: ++prompts === 1 && p.type === "manual_code" && !!f.screen.url };
              p.signal?.addEventListener("abort", abort, { once: true });
              publish({ step: "prompt", stepId: id, prompt: { id, kind: p.type, message: p.message,
                ...(p.type === "select" ? { options: p.options.map(o => ({ value: o.id, label: o.label, hint: o.description })) }
                  : { placeholder: p.placeholder }) } });
              try { return await answer.promise; }
              finally {
                p.signal?.removeEventListener("abort", abort);
                if (f.input?.id === id) { f.input = undefined; publish({ step: "progress", stepId: undefined, prompt: undefined }); }
              }
            },
            notify(event) {
              if (event.type === "auth_url") {
                stage = "authorizing with the provider";
                publish({ step: event.type, url: event.url, note: event.instructions ?? "",
                  paste: new URL(event.url).searchParams.has("redirect_uri") ? "address" : "code" });
              } else if (event.type === "device_code") {
                stage = "confirming the device";
                publish({ step: event.type, url: event.verificationUri, code: event.userCode, note: "", paste: null });
              } else publish({ step: f.input ? "prompt" : "progress", note: event.message });
            },
          }, { getDeviceId: () => device });
          stage = "saving the sign-in";
          await save(provider, cred, controller.signal);
        };
        const first = f.changed.promise;
        void run().then(() => {
          if (!controller.signal.aborted) ended.set(k, { step: "done", ended: null });
        }, error => {
          if (controller.signal.aborted) return;
          const reason = providerProblem(error);
          ended.set(k, { step: "error", ended: "Sign-in failed while " + stage + "." + (reason ? " " + reason : "") });
        }).finally(() => {
          if (flows.get(k) === f) flows.delete(k);
          f.changed.resolve();
        });
        await first;
        controller.signal.throwIfAborted();
        const result = ended.get(k);
        return result ? { ...f.screen, step: result.step, note: result.ended ?? "" } : f.screen;
      },
      async finish(flow, code, provider, stepId) {
        const f = lookup(provider, flow), input = f.input;
        if (!input || (stepId !== input.id && !(stepId === undefined && input.legacy))) throw new Error("Sign-in step expired.");
        const choices = f.screen.prompt?.options;
        if (choices && !choices.some(o => o.value === code)) throw new Error("Choose an offered sign-in option.");
        const next = f.changed.promise;
        f.input = undefined;
        f.screen = { flow, step: "progress", url: "", note: "", paste: null };
        input.answer.resolve(code);
        await next;
        return state(provider);
      },
      async cancel(flow, provider) { cancel(flow, provider); },
      out(provider) {
        const f = flows.get(key(provider));
        if (f) cancel(f.screen.flow, provider);
        ended.delete(key(provider));
        return save(provider);
      },
    };
  };
}

// Errors raised before credentials resolve can contain arbitrary OAuth bodies. Only
// recognize known causes there. Never print an exception, request or header dump.
/** Errors during credential resolution can include raw responses or token URLs.
 * Report the failure class only until we have the values needed to redact. */
function providerProblem(cause: unknown) {
  const message = isRecord(cause) && typeof cause.message === "string" ? cause.message : typeof cause === "string" ? cause : "";
  if (/(?:cannot find|failed to load) (?:module|package)/i.test(message)) return "Could not load a required provider module.";
  if (/OAuth refresh failed/i.test(message)) return "The provider could not refresh this sign-in.";
  if (/timeout|timed out/i.test(message)) return "The provider did not respond in time.";
  if (/ECONNREFUSED|connection refused/i.test(message)) return "The provider refused the connection.";
  if (/ENOTFOUND|EAI_AGAIN|DNS lookup/i.test(message)) return "The provider address could not be resolved.";
  if (/certificate|TLS handshake/i.test(message)) return "The secure connection to the provider failed.";
}

function connectionError(cause: unknown, secrets: string[], provider = false): string {
  const problem = providerProblem(cause);
  if (problem) return problem;
  let message = isRecord(cause) && typeof cause.message === "string" ? cause.message : typeof cause === "string" ? cause : "";
  const redact = (text: string) => {
    for (const secret of secrets) if (secret) {
      text = text.replaceAll(secret, "[redacted]");
      const token = /^(?:bearer|basic)\s+(.+)$/i.exec(secret)?.[1];
      if (token) text = text.replaceAll(token, "[redacted]");
    }
    return text;
  };
  if (!provider && !secrets.length && !/^(?:Connection (?:not found|awaiting approval)|Unknown provider|Missing credentials|Invalid connection(?: document| secrets)?)\.$/.test(message))
    return "Could not load the credentials for this connection.";
  const status = /^(\d{3}):?\s+/.exec(message);
  message = message.slice(status?.[0].length ?? 0);
  if (message.startsWith("{")) {
    try {
      const body: unknown = JSON.parse(message);
      const detail = isRecord(body) && isRecord(body.error) ? body.error : body;
      message = isRecord(detail) && typeof detail.message === "string" ? detail.message : "";
    } catch { message = ""; }
  }
  message = redact(message).split(/[\r\n]/)[0]!.replace(/https?:\/\/\S+/gi, "[address]")
    .replace(/(?:authorization|x-api-key|api[_-]?key|(?:access|refresh|id)[_-]?token|cookie)["']?\s*[:=].*|(?:bearer|basic)\s+\S+/gi, "[redacted]").slice(0, 512);
  return (status ? status[1] + ": " : "") + (message || "The provider did not return an answer.");
}

type Context = Parameters<typeof pi.completeSimple>[1];
type PassSink = {
  content(text: string): void;
  reasoning(text: string): void;
  finish(result: object): void;
  error(error: object): void;
};

export function modelsApi(app: App, providers: Parameters<typeof pi.setProvider>[0][] = []) {
  const signIn = signIns(app, providers);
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
    const { session, auth } = await authFor(app, d, c);
    if (c.auth === "key" && auth.authKind === "none") throw new Error("Missing credentials.");
    return { c, model: { ...model, baseUrl: auth.baseUrl ?? model.baseUrl }, session, auth,
      options: { env: auth.env, headers: auth.headers, apiKey: auth.authKind === "oauth" ? undefined :
        auth.apiKey ?? (auth.authKind === "none" && c.provider === "openai-compatible" ? "local" : undefined) } };
  }
  async function configured(user: string, key: string) {
    const file = app.paths.globalConfig;
    const settings = yamlMapping(await readText(file) ?? "", file)[key];
    if (!isRecord(settings) || typeof settings.connection !== "string") return;
    const d = await connectionDocuments(app, user);
    const c = requireConnection(d, settings.connection);
    const model = typeof settings.model === "string" ? settings.model : c.model;
    if (model) return { c, model, ...await authFor(app, d, c) };
  }
  async function remember(user: string, source: Stored, reports: Map<string, Report>) {
    if (!reports.size || [...reports].every(([id, entry]) => {
      const prior = source.reported?.[id];
      return prior && Bun.deepEquals(prior, { ...prior, ...entry });
    })) return;
    await writes.run(async () => {
      const d = await connectionDocuments(app, user);
      const c = d.connections.find(item => item.id === source.id);
      if (!c || c.provider !== source.provider || destination(c) !== destination(source)) return;
      const before = JSON.stringify(c.reported);
      c.reported ??= {};
      for (const [id, entry] of reports) c.reported[id] = { ...c.reported[id], ...entry };
      if (JSON.stringify(c.reported) !== before) {
        try {
          await app.models.saveConnections({ user }, { v: 1, default: d.default, connections: d.connections });
        } catch {
          app.log.warn("The model list was read, but its reported limits could not be saved.");
        }
      }
    });
  }
  async function remoteModels(url: string, auth: { apiKey?: string; headers?: Record<string, string> }, signal?: AbortSignal) {
    const names = new Map<string, string | undefined>(), reports = new Map<string, Report>();
    const headers = new Headers(auth.headers);
    if (auth.apiKey && !headers.has("Authorization")) headers.set("Authorization", "Bearer " + auth.apiKey);
    try {
      const res = await fetch(url.replace(/\/$/, "") + "/models", { redirect: "error",
        signal: AbortSignal.any([AbortSignal.timeout(5000), ...(signal ? [signal] : [])]),
        headers });
      if (!res.ok) { await res.body?.cancel(); return { names, reports }; }
      const data: unknown = await res.json();
      if (isRecord(data) && Array.isArray(data.data)) for (const m of data.data) {
        if (!isRecord(m) || !safeKey(m.id)) continue;
        names.set(m.id, typeof m.name === "string" ? m.name : undefined);
        const entry = reportedLimits(m);
        if (Object.keys(entry).length) reports.set(m.id, entry);
      }
    } catch { /* A provider may offer completions without a model index. */ }
    return { names, reports };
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
    async limits(user, id, model, snapshot) {
      const limits = modelLimits(snapshot ?? requireConnection(await connectionDocuments(app, user), id), model);
      // Only model choices expose extended pricing. Keep the saved-connection contract exact.
      if (limits.cost) {
        const { input, output, cacheRead, cacheWrite, from } = limits.cost;
        limits.cost = { input, output, cacheRead, cacheWrite, from };
      }
      return limits;
    },
    async test(user, id, signal) {
      const start = Date.now();
      const secrets: string[] = [];
      try {
        const { c, model, options, session, auth } = await request(user, id);
        secrets.push(auth.apiKey ?? "", ...Object.values(auth.headers ?? {}), ...Object.values(auth.env ?? {}));
        const answer = await session.completeSimple(model, { messages: [{ role: "user", content: "1", timestamp: start }] }, { ...options, signal });
        if (["error", "aborted"].includes(answer.stopReason)) {
          const error = connectionError(answer.errorMessage ?? answer.stopReason, secrets, true);
          return { ok: false, ms: Date.now() - start, error };
        }
        if (c.baseUrl) {
          const { reports } = await remoteModels(c.baseUrl, { ...options, apiKey: c.auth === "none" ? undefined : options.apiKey }, signal);
          await remember(user, c, reports);
        }
        return { ok: true, ms: Date.now() - start, model: model.id };
      } catch (cause) {
        return { ok: false, ms: Date.now() - start, error: connectionError(cause, secrets) };
      }
    },
    async models(user, ref, of = "chat") {
      const d = await connectionDocuments(app, user);
      const draft = typeof ref === "object" && ref !== null ? ref : undefined;
      const c = draft ? draft.connection ? find(d, draft.connection) : undefined : requireConnection(d, typeof ref === "string" ? ref : null);
      const provider = draft?.provider ?? c!.provider;
      const baseUrl = draft?.baseUrl !== undefined ? draft.baseUrl ?? undefined : c?.provider === provider ? c.baseUrl : undefined;
      const saved = c?.provider === provider && c.baseUrl === baseUrl ? c : undefined;
      const names = new Map<string, string>(), available = new Map<string, AnyModel>();
      const purpose = of === "picture" ? "image" : of;
      const sameAuth = saved && !d.waiting.has(saved.id) && (!draft?.auth || draft.auth === saved.auth) && draft?.key === undefined;
      const offer = pi.getProvider(provider);
      if (purpose !== "embedding") {
        let models: readonly AnyModel[] = pi.getModelsOfType(purpose, provider);
        if (offer && (offer.refreshModels || offer.filterAllModels || offer.filterModels || provider === "openrouter")) {
          const signal = AbortSignal.timeout(5000);
          const key = draft?.key ?? (sameAuth && saved.auth === "key" ? d.secrets.keys[saved.id] : undefined);
          let credential: Credential | undefined = key ? { type: "api_key", key } : undefined;
          if (!baseUrl && sameAuth && saved.auth === "signin" && d.secrets.signins[provider]) {
            await authFor(app, d, saved);
            credential = (await connectionDocuments(app, user)).secrets.signins[provider];
          }
          if (credential && (!saved || !d.waiting.has(saved.id))) {
            const credentials = createCredentialStore(), scoped = registry(credentials);
            await credentials.modify(provider, async () => credential);
            if (!baseUrl && offer.refreshModels) await scoped.refresh({ providers: [provider], signal });
            try {
              models = await scoped.getAvailableOfType(purpose, provider, { signal });
              if (provider === "openrouter" && "personalizeOpenRouterCatalog" in harness &&
                typeof harness.personalizeOpenRouterCatalog === "function") models = await harness.personalizeOpenRouterCatalog(models, {
                credential, signal, baseUrl, allowNetwork: true, async publish(entry: { update?: () => void }) { signal.throwIfAborted(); entry.update?.(); return true; },
              });
            } catch { /* An unavailable refresh leaves the last catalog usable. */ }
          }
        }
        for (const m of models) { names.set(m.id, m.name); available.set(m.id, m); }
      }
      const reported = { ...saved?.reported };
      if (baseUrl) {
        const auth = sameAuth ? (await authFor(app, d, saved).catch(() => undefined))?.auth : undefined;
        const remote = await remoteModels(baseUrl, { headers: auth?.headers, apiKey: draft?.key ?? auth?.apiKey });
        for (const [id, name] of remote.names) names.set(id, name ?? names.get(id) ?? id);
        for (const [id, entry] of remote.reports) reported[id] = { ...reported[id], ...entry };
        if (!draft && saved) await remember(user, saved, remote.reports);
      }
      if (of === "chat" && saved?.model && !names.has(saved.model)) names.set(saved.model, saved.model);
      return [...names].map(([id, name]) => {
        const catalog = available.get(id) ?? (purpose === "chat" ? pi.getModel(providerId(provider), id)
          : purpose === "embedding" ? undefined : pi.getModelOfType(purpose, provider, id));
        const limits = modelLimits({ provider, reported, limits: saved?.limits }, id, catalog ?? null);
        const max = limits.maxTokens;
        return { id, name, limits, efforts: catalog && "maxTokens" in catalog ? getSupportedThinkingLevels(catalog) : undefined,
          ...(max ? { maxReply: max.tokens, maxReplySource: max.from === "user" ? "override" as const
            : max.from === "connection" ? "provider" as const : "catalog" as const } : {}) };
      });
    },
    signIn,
    async draw(user, ask, signal) {
      try {
        const cfg = await configured(user, "pictures");
        if (!cfg) return { status: "none" };
        const model = pi.getModelOfType("image", cfg.c.provider, cfg.model);
        if (!model) return { status: "failed", failure: { code: "unknown_model" } };
        const reply = await cfg.session.generateImages({ ...model, baseUrl: cfg.auth.baseUrl ?? model.baseUrl }, { input: [{ type: "text", text: ask.prompt }] },
          { ...cfg.auth, apiKey: cfg.auth.authKind === "oauth" ? undefined : cfg.auth.apiKey, signal });
        const pictures = reply.output.flatMap(x => x.type === "image"
          ? [{ mimeType: x.mimeType, data: Buffer.from(x.data, "base64") }] : []);
        if (pictures.length) return { status: "drawn", connection: cfg.c.id, model: model.id, pictures };
      } catch { /* Never expose provider diagnostics. */ }
      return { status: "failed", failure: { code: "failed" } };
    },
  };
  return {
    ...core, providers: offers, offers,
    async connectionNames(user: string) { return (await connectionDocuments(app, user)).connections.map(({ id, name }) => ({ id, name })); },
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
        const url = auth.baseUrl ?? pi.getModels(c.provider)[0]?.baseUrl;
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
        const { model, options, session } = await request(user, ask.connection);
        const messages: unknown = ask.body.messages;
        if (!Array.isArray(messages) || !messages.every(m => isRecord(m) && typeof m.role === "string"))
          throw new Error("Invalid messages.");
        const stream = session.streamSimple(model, { messages }, { ...options, signal });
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
