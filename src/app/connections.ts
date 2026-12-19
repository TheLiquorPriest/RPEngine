// The model layer's connections and their secrets, kept for RPH (plan §13.2; `ModelsPort` in
// `rp-harness/contract`), and the routes the Connections page and `rpe connection` use.
//
// RPH's model layer holds the rules and writes both documents; RPE keeps each exactly as the layer
// gives it, where the plan puts it, and each user's under his own name (READINGS R-52): one user's
// connections, keys and sign-ins are never given for another. The connections document (names,
// providers, models, efforts, limits, and the names of the headers each connection's calls send) is
// the user's entry under the `models` key of the file tree's `RPE-global.yml`, read and edited with the
// rest of the global config, and read from the file each time it is asked for, so a hand edit counts.
// The secrets document (each connection's key and its headers' values, and the sign-ins) is the
// user's entry in part `models` of the secrets file and nowhere else. Documents written before, which
// name no user, are the install's user's: they are moved under him at the first start
// (`ownModels`, before anything reads them), and read as his wherever one is still found.
//
// The routes go through the model layer (`ModelsApi`), never round it: it is the documents' one
// writer. They act for the user this RPE belongs to, never for one a caller names. A key is written
// through them and never read back: what they return shows only whether a key is set, none of the
// key itself. A connection is shown with its model's limits as RPH uses them (the user's override,
// else pi's, else what the provider's server reported), or why they could not be read, which is
// logged; and tested with one small call, whose answer never carries the key: RPH's model layer
// takes every secret out of a provider's words, and nothing here does it again.

import type { Log, UserScope } from "rp-harness/contracts";
import { drawFailureCodeWords, drawFailureWords } from "../shared/picture-failures";
import type { JsonValue } from "../shared/json";
import { isRecord } from "../shared/json";
import type { DataPaths } from "./config";
import { OneAtATime, oneFileAtATime, readText, writeWhole } from "./disk";
import { jobRefusal, jobView } from "./live";
import { type Infer, route, RouteError, shape } from "./routes";
import type { SecretsFile } from "./secrets";
import { withTopLevelKey, yamlMapping } from "./yaml";

/** The key of `RPE-global.yml` the connections documents are kept under, each under its user. */
export const MODELS_KEY = "models";

/** Where the connections are, on RPE's own server. */
export const CONNECTIONS_PATH = "/api/v1/connections";

const SECRETS_PART = "models";
/**
 * Where this port once kept the headers' values itself, by connection id, taking them out of the
 * connections it wrote. Read until the layer's next save has moved them, then taken away.
 */
const EARLIER_HEADERS_PART = "headers";

type ByUser = Record<string, JsonValue>;

/** A mapping whose every value is a mapping: documents kept by user (a document of the layer's holds `v`, a number). */
function mappingsOnly(held: JsonValue): boolean {
  return isRecord(held) && Object.values(held).every(isRecord);
}

/** The earlier headers' values kept by user: by user, then by connection id, then by header (written before, by connection id, a header's value is text or null). */
function headersByUser(held: JsonValue): boolean {
  return isRecord(held) && Object.values(held).every(mappingsOnly);
}

/** What is held, by user: as it is where it is kept so; a document written before, which names no user, the install's user's (nobody's while the install names none). */
function byUser(held: JsonValue | undefined | null, owner: string | null, kept: (held: JsonValue) => boolean): ByUser {
  if (held === undefined || held === null) return {};
  if (kept(held)) return held as ByUser;
  return owner === null || owner === "" ? {} : { [owner]: held };
}

/** The user a save is for: a scope that names none keeps nothing (READINGS R-179: nothing is kept without a user). */
function userOf(scope: UserScope): string {
  if (scope.user === "") throw new Error("A call of the model layer's documents names no user, so nothing is kept for it.");
  return scope.user;
}

/** The connections document as the file holds it; a connection written the earlier way gets its headers' values back, in the form the layer reads and moves at its next save. */
function withEarlierHeaders(doc: unknown, earlier: JsonValue | null): unknown {
  if (!isRecord(doc) || !Array.isArray(doc.connections) || !isRecord(earlier)) return doc;
  return {
    ...doc,
    connections: doc.connections.map((c: unknown) => (isRecord(c) && typeof c.id === "string" && c.headers === undefined && Object.hasOwn(earlier, c.id) ? { ...c, headers: earlier[c.id] } : c)),
  };
}

/** The connections documents of `RPE-global.yml`'s text, by user. */
function connectionsIn(text: string | null, paths: DataPaths, owner: string | null): ByUser {
  return text === null ? {} : byUser(yamlMapping(text, paths.globalConfig)[MODELS_KEY] as JsonValue | undefined, owner, mappingsOnly);
}

/**
 * Moves the documents written before, which name no user, under the install's user (`owner`), as older rows take the user in the step
 * that adds the column (READINGS R-179): the connections document, the secrets document and the headers' values kept the earlier way.
 * Run at the first start, before anything reads them; documents kept by user already are left as they are, and so is everything while
 * the install names no user. A file that does not read is left as it is, and the log says why: the layer's reads say what is wrong with it.
 */
export async function ownModels(paths: DataPaths, secrets: SecretsFile, owner: string | null, log: Log): Promise<void> {
  if (owner === null || owner === "") return;
  try {
    await oneFileAtATime(paths.globalConfig, async () => {
      const text = await readText(paths.globalConfig);
      const held = text === null ? undefined : (yamlMapping(text, paths.globalConfig)[MODELS_KEY] as JsonValue | undefined);
      if (text === null || held === undefined || held === null || mappingsOnly(held)) return;
      await writeWhole(paths.globalConfig, withTopLevelKey(text, MODELS_KEY, { [owner]: held }, paths.globalConfig));
    });
  } catch (error) {
    log.warn("the connections in RPE-global.yml were not moved under the install's user", { error: error instanceof Error ? error.message : String(error) });
  }
  try {
    for (const [part, kept] of [
      [SECRETS_PART, mappingsOnly],
      [EARLIER_HEADERS_PART, headersByUser],
    ] as const) {
      const held = await secrets.read(part);
      if (held !== null && !kept(held)) await secrets.write(part, { [owner]: held });
    }
  } catch (error) {
    log.warn("the secrets of the connections were not moved under the install's user", { error: error instanceof Error ? error.message : String(error) });
  }
}

/** Where RPH's model layer keeps each user's two documents: his entry of `RPE-global.yml`'s `models`, and his of the secrets file's part. `owner`: the install's user, whose a document that names none is. */
export function modelsPort(paths: DataPaths, secrets: SecretsFile, owner: () => string | null): ModelsPort {
  const writes = new OneAtATime();
  const earlierHeaders = async (): Promise<ByUser> => byUser(await secrets.read(EARLIER_HEADERS_PART), owner(), headersByUser);
  return {
    async loadConnections(scope) {
      const doc = connectionsIn(await readText(paths.globalConfig), paths, owner())[scope.user];
      return doc === undefined ? null : withEarlierHeaders(doc, (await earlierHeaders())[scope.user] ?? null);
    },
    async saveConnections(scope, doc) {
      const user = userOf(scope);
      await writes.run(() =>
        // The Settings routes and the Files page write the same file, under its one lock.
        oneFileAtATime(paths.globalConfig, async () => {
          const text = (await readText(paths.globalConfig)) ?? "";
          const held = connectionsIn(text, paths, owner());
          await writeWhole(paths.globalConfig, withTopLevelKey(text, MODELS_KEY, { ...held, [user]: doc as JsonValue }, paths.globalConfig));
          // A save of the layer's has moved the user's earlier values, into its secrets (which it saves first) or, where it could not, into this document.
          const { [user]: moved, ...others } = await earlierHeaders();
          if (moved !== undefined) await secrets.write(EARLIER_HEADERS_PART, Object.keys(others).length === 0 ? null : others);
        }),
      );
    },
    async loadSecrets(scope) {
      return byUser(await secrets.read(SECRETS_PART), owner(), mappingsOnly)[scope.user] ?? null;
    },
    async saveSecrets(scope, doc) {
      const user = userOf(scope);
      // The contract's secrets document is JSON by its own definition (it is kept anywhere and given back as it was).
      const json = doc as unknown as JsonValue;
      await writes.run(async () => secrets.write(SECRETS_PART, { ...byUser(await secrets.read(SECRETS_PART), owner(), mappingsOnly), [user]: json }));
    },
  };
}

export interface ModelsPort {
  loadConnections(scope: UserScope): Promise<unknown>;
  saveConnections(scope: UserScope, doc: { v: number; default: string | null; connections: object[] }): Promise<void>;
  loadSecrets(scope: UserScope): Promise<unknown>;
  saveSecrets(scope: UserScope, doc: unknown): Promise<void>;
}

export type ConnectionInput = Infer<typeof connectionInput>;
export type ConnectionList = Infer<typeof connectionList>;
export type ConnectionView = Infer<typeof connectionView>;
export type StoredConnection = Omit<ConnectionView, "headers" | "default" | "key" | "signedIn"> & { headers?: string[] };
export type ConnectionsDoc = { v: 1; default: string | null; connections: StoredConnection[] };
export type SignInToken = { type: "oauth"; access: string; refresh: string; expires: number };
export type SecretsDoc = { v: 1; keys: Record<string, string>; signins: Record<string, SignInToken>;
  device?: string; headers?: Record<string, Record<string, string>>; places?: Record<string, string> };
export type ModelLimits = Infer<typeof limits>;
export type SignInStart = Infer<typeof signInStart>;
type ConnectionTest = Infer<typeof connectionTest>;
type ModelPreviewAsk = Infer<typeof connectionModelsAsk>;
type SignInState = Infer<typeof signInState>;
type SignInProvider = string;
type TagCheck = Infer<typeof tagCheck>;
type Drawn = { status: "none" } | { status: "failed"; failure: { code: Infer<typeof drawFailureCode> } | import("../shared/host-contracts").DrawFailure }
  | { status: "drawn"; connection: string; model: string; pictures: { mimeType: string; data: Uint8Array }[] };

export interface ConnectionsApi {
  list(user: string): Promise<ConnectionList>;
  save(user: string, input: ConnectionInput, key?: string | null): Promise<ConnectionView>;
  remove(user: string, id: string): Promise<void>;
  setDefault(user: string, id: string): Promise<void>;
  test(user: string, id: string, signal?: AbortSignal): Promise<ConnectionTest>;
  limits(user: string, id: string, model?: string, snapshot?: ConnectionView): Promise<ModelLimits>;
  models(user: string, ref: string | null | ModelPreviewAsk, of?: ModelListPurpose): Promise<ModelChoice[]>;
  draw(user: string, ask: { prompt: string }, signal?: AbortSignal): Promise<Drawn>;
  signIn(user: string): {
    state(provider: string): Promise<SignInState>;
    start(provider: string): Promise<SignInStart>;
    finish(flow: string, code: string, provider: string, stepId?: string): Promise<SignInState>;
    cancel(flow: string, provider: string): Promise<void>;
    out(provider: string): Promise<void>;
  };
}

export interface TagChecks {
  tagCheck(user: string, id: string): Promise<Infer<typeof jobView> | Infer<typeof jobRefusal>>;
  tagChecks(user: string): Promise<TagCheck[]>;
}

const T = shape.text();
const N = shape.number();
const opt = shape.optional;
const auth = shape.named("ConnectionAuth", "How a connection signs its calls: with its own key, with the sign-in to its provider, or with nothing.", shape.oneOf("key", "signin", "none"));
const effort = shape.named("Effort", "How hard a model reasons on a call.", shape.oneOf("off", "minimal", "low", "medium", "high", "xhigh", "max"));
const limitsEntry = shape.named(
  "ModelLimitsEntry",
  "A model's figures as entered or reported: its context window and its longest answer, in tokens, whether it takes pictures, audio and video, and its price.",
  shape.object({
    contextWindow: opt(N),
    maxTokens: opt(N),
    pictures: opt(shape.yesNo()),
    audio: opt(shape.yesNo()),
    video: opt(shape.yesNo()),
    cost: opt(shape.object({ input: N, output: N, cacheRead: opt(N), cacheWrite: opt(N) })),
  }),
);
const figureFrom = shape.oneOf("user", "pi", "earlier", "connection");
const limit = shape.named("ModelLimit", "One limit of a model, in tokens, and where it came from.", shape.object({ tokens: N, from: figureFrom }));
const pictures = shape.named("ModelPictures", "Whether a model takes pictures, and where that came from.", shape.object({ takes: shape.yesNo(), from: figureFrom }));
const media = shape.named("ModelMedia", "Whether a model takes audio, or video, and where that came from: pi's catalogue says neither, so the user's entry or the connection's server.", shape.object({ takes: shape.yesNo(), from: shape.oneOf("user", "connection") }));
const modelCost = shape.named("ModelCost", "A model's price in US dollars per million tokens, and where it came from.", shape.object({ input: N, output: N, cacheRead: N, cacheWrite: N, from: figureFrom }));
const figure = shape.named("ModelFigure", "A figure of a model the Connections page asks for where nobody has given it.", shape.oneOf("contextWindow", "maxTokens", "pictures"));
const limits = shape.named(
  "ModelLimits",
  "A model's limits as RPH uses them, each found on its own: the user's entry, else pi's catalog, else an earlier catalog, else what the connection's server reported; null where nobody knows it; whether it takes audio and video; its price; and the figures nobody has given, in the order the page asks for them.",
  shape.object({ contextWindow: shape.nullable(limit), maxTokens: shape.nullable(limit), pictures: shape.nullable(pictures), audio: shape.nullable(media), video: shape.nullable(media), cost: shape.nullable(modelCost), asked: shape.list(figure) }),
);
/** A connection as the layer shows it, but for its key. */
const viewFields = {
  id: T,
  name: T,
  provider: shape.field(T, "The provider kind the layer offers (anthropic, deepseek, openai-compatible, …)."),
  auth,
  baseUrl: opt(T, "Where its calls go instead of the provider's own address."),
  api: opt(T, "The API a compatible server speaks, where it may speak more than one."),
  settings: opt(shape.record(T), "Non-secret values its provider asks beside its key, by name."),
  model: opt(T, "Its model, for an agent whose definition names none."),
  effort: opt(effort, "Its own effort, for an agent that names none."),
  serialTools: opt(shape.literal(true), "It takes one tool call per answer."),
  messageThreads: opt(shape.literal(true), "Message threads are on."),
  retries: opt(N, "How many times a failed call on it is made again, whenever in the call it failed (a request passed through with no turn: only before any answer came); calls.retries when absent."),
  limits: opt(shape.record(limitsEntry), "What the user entered as each model's limits, by model id."),
  reported: opt(shape.record(limitsEntry), "What the connection's server reported as each model's limits, by model id."),
  headers: opt(shape.list(shape.object({ name: T, set: shape.yesNo() })), "Its headers by name, and whether each has a value; never a value."),
  default: shape.yesNo(),
  signedIn: opt(shape.yesNo(), "For a connection that signs in: whether the sign-in holds."),
} as const;
const providerSetting = shape.named("ProviderSetting", "A non-secret value a provider asks beside a key.", shape.object({ name: T, label: T, about: opt(T) }));
const providers = {
  default: shape.nullable(T),
  providers: shape.list(
    shape.named(
      "ProviderOffer",
      "A provider the Connections page offers, how its connections may sign their calls, the APIs it speaks, whether a connection of it must give its address, what it can do (embed, draw, classify, write), and any extra settings it asks beside a key.",
      shape.object({
        id: T,
        name: T,
        auth: shape.list(auth),
        apis: shape.list(T),
        needsBaseUrl: shape.yesNo(),
        embeds: shape.yesNo(),
        draws: shape.yesNo(),
        classifies: shape.yesNo(),
        writes: shape.yesNo(),
        settings: shape.list(providerSetting),
      }),
    ),
  ),
} as const;
const tested = { ok: { ok: shape.literal(true), ms: N, model: T }, failed: { ok: shape.literal(false), ms: N, error: T } } as const;
const connectionView = shape.object({ ...viewFields, key: shape.nullable(shape.object({ set: shape.yesNo(), waiting: shape.yesNo() })) });
const connectionInput = shape.named(
  "ConnectionInput",
  "A connection to save, whole: with the id of one that exists it replaces that one, and a field left out (or null) is cleared; headers left out keep the stored ones.",
  shape.object({
    id: opt(T),
    name: shape.text({ blank: false }),
    provider: shape.text({ blank: false }),
    auth,
    baseUrl: opt(shape.nullable(T)),
    api: opt(shape.nullable(T)),
    settings: opt(shape.nullable(shape.record(T))),
    model: opt(shape.nullable(T)),
    effort: opt(shape.nullable(effort)),
    headers: opt(shape.nullable(shape.record(shape.nullable(T))), "Exactly these headers, a text setting a value and null keeping the stored one; null takes them all away."),
    serialTools: opt(shape.nullable(shape.yesNo())),
    messageThreads: opt(shape.nullable(shape.yesNo())),
    retries: opt(shape.nullable(N)),
    limits: opt(shape.nullable(shape.record(limitsEntry)), "The user's limits for its models, by model id; null clears them."),
  }),
);
// Shared route and storage views.
const connectionList = shape.object({ connections: shape.list(connectionView), ...providers });
const connectionTest = shape.union(shape.object(tested.ok), shape.object(tested.failed));

const limitsProblem = opt(shape.nullable(T), "Why its model's limits could not be read; null where they were read, each of them known or not.");
const tagCheck = shape.named(
  "TagCheck",
  "A tag check's record for a connection: the simple turns it played on it, how many came back with the reply and the intent record each in its tags, against the count the tag form needs, the model that answered, the reply form that set for the connection (his global config's, his to change after; not set where the file could not be written), when it ended and the job that ran it.",
  shape.object({ connection: T, name: T, model: T, tried: N, kept: N, needed: N, form: shape.oneOf("tags", "two-step"), set: shape.yesNo(), at: N, job: T }),
);
const connectionShown = shape.named(
  "ConnectionShown",
  "A connection as the routes show it: whether a key is set and nothing of the key; its model's limits as RPH uses them, null where nobody knows them; why they could not be read, where they could not; and its newest tag check, whether it keeps the reply's tags and the reply form it got.",
  shape.object({
    ...viewFields,
    key: shape.nullable(shape.object({ set: shape.yesNo(), waiting: opt(shape.yesNo(), "The key is kept and waits until the owner allows the place it now goes to; its calls fail in words until then.") })),
    limitsInForce: shape.nullable(limits),
    limitsProblem,
    tagCheck: opt(shape.nullable(tagCheck), "Its newest tag check; null where none was run on it."),
  }),
);
/** A connection as the routes show it: whether a key is set and nothing of the key; its model's limits as RPH uses them, null where nobody knows them; why they could not be read; and its newest tag check. */
export type ConnectionShown = Infer<typeof connectionShown>;

const connectionsShown = shape.named("ConnectionsShown", "The connections as shown, the default, and the providers offered.", shape.object({ connections: shape.list(connectionShown), ...providers }));
export type ConnectionsShown = Infer<typeof connectionsShown>;

const connectionTested = shape.named(
  "ConnectionTested",
  "A connection's test: how long it took, and the model that answered or the provider's words; and that model's limits where RPH knows them, or why they could not be read.",
  shape.union(shape.object({ ...tested.ok, limits: shape.nullable(limits), limitsProblem }), shape.object({ ...tested.failed, limits: shape.nullable(limits) })),
);
/** A connection's test: whether the provider answered and the model it named, or its words; and that model's limits where RPH knows them, or why they could not be read. */
export type ConnectionTested = Infer<typeof connectionTested>;

const tagCheckStarted = shape.named(
  "TagCheckStarted",
  "A tag check asked for: the job it runs as, at once; or why none was started (jobs off, the day's count or tokens reached, no such connection, the check's part missing or not as it needs, his job-start hook).",
  shape.union(shape.object({ job: jobView }), shape.object({ refusal: jobRefusal })),
);

const modelListPurpose = shape.oneOf("chat", "picture", "classifier", "embedding");
const choiceRates = { input: N, output: N, cacheRead: N, cacheWrite: N, cacheWrite1h: opt(N), imageOutput: opt(N) };
const choiceCost = shape.object({ ...choiceRates, from: figureFrom, tiers: opt(shape.list(shape.object({ ...choiceRates, inputTokensAbove: N }))) });
const modelChoice = shape.named("ModelChoice", "One model offered by a connection's provider, with supported efforts and longest reply when known.", shape.object({
  id: T,
  name: T,
  efforts: opt(shape.list(effort)),
  limits: opt(shape.object({ contextWindow: shape.nullable(limit), maxTokens: shape.nullable(limit), pictures: shape.nullable(pictures),
    audio: shape.nullable(media), video: shape.nullable(media), cost: shape.nullable(choiceCost), asked: shape.list(figure) })),
  maxReply: opt(N, "Effective longest reply in output tokens."),
  maxReplySource: opt(shape.oneOf("override", "provider", "catalog")),
}));

const connectionModelsReply = shape.named(
  "ConnectionModelsReply",
  "The models offered for a connection (chat, picture, classifier or embedding).",
  shape.object({ connection: T, models: shape.list(modelChoice) }),
);

const connectionModelsAsk = shape.named(
  "ConnectionModelsAsk",
  "A connection draft (provider, optional saved connection id, auth, address, API, key) whose offered models to list.",
  shape.object({
    provider: shape.text({ blank: false }),
    connection: opt(shape.nullable(T)),
    auth: opt(auth),
    baseUrl: opt(shape.nullable(T)),
    api: opt(shape.nullable(T)),
    key: opt(shape.nullable(T)),
    of: opt(modelListPurpose, "Kind of models to list; chat when left out."),
  }),
);

type ModelListPurpose = Infer<typeof modelListPurpose>;
type ModelChoiceShown = Infer<typeof modelChoice>;
type ModelChoice = Omit<ModelChoiceShown, "efforts"> & { efforts?: Readonly<NonNullable<ModelChoiceShown["efforts"]>> };

/** Keep only the public picker fields and give the route its own efforts array. */
async function listModels(api: ConnectionsApi, user: string, connection: string | null | ModelPreviewAsk, of?: ModelListPurpose): Promise<ModelChoiceShown[]> {
  const listed = await api.models(user, connection, of);
  return listed.map(({ id, name, efforts, limits, maxReply, maxReplySource }) => ({
    id, name,
    ...(limits ? { limits } : {}),
    ...(efforts === undefined ? {} : { efforts: [...efforts] }),
    ...(maxReply === undefined ? {} : { maxReply, maxReplySource }),
  }));
}

/** Resolves a route's `:id` parameter (`"default"`, a connection id, or a connection name) to the reference `ModelsApi.models` expects. */
async function resolveModelConnection(api: ConnectionsApi, user: string, id: string): Promise<string | null> {
  if (id === "default") return null;
  const list = await api.list(user);
  const found = list.connections.find((c) => c.id === id) ?? list.connections.find((c) => c.name === id);
  return found?.id ?? id;
}

const drawFailureCode = shape.oneOf(
  "draws_none",
  "unknown_model",
  "takes_no_pictures",
  "connection_gone",
  "connection_waits",
  "secrets_unread",
  "no_key",
  "no_signin",
  "signin_unrenewed",
  "signin_store",
  "redirected",
  "writes_none",
  "too_big",
  "failed",
  "no_picture",
  "stopped",
);

const pictureTestAsk = shape.object({ prompt: opt(T, "The prompt to test picture drawing with; a short default when left out.") });
const pictureTestReply = shape.named(
  "PictureTestReply",
  "Result of drawing a test picture on the configured picture connection and model: drawn details or why none came in RPE's own words.",
  shape.union(
    shape.object({ ok: shape.literal(true), status: shape.literal("drawn"), connection: T, model: T, count: N, mimeType: opt(T) }),
    shape.object({ ok: shape.literal(false), status: shape.literal("none"), error: T }),
    shape.object({ ok: shape.literal(false), status: shape.literal("failed"), code: drawFailureCode, error: T }),
  ),
);

/** Formats `ModelsApi.draw` output into `PictureTestReply`. */
function pictureTestOf(result: Drawn): Infer<typeof pictureTestReply> {
  if (result.status === "none") return { ok: false, status: "none", error: "Choose both a connection and a model for pictures before testing." };
  if (result.status === "failed") return { ok: false, status: "failed", code: result.failure.code, error: "connection" in result.failure ? drawFailureWords(result.failure) : drawFailureCodeWords(result.failure.code) };
  const firstMime = result.pictures[0]?.mimeType;
  return { ok: true, status: "drawn", connection: result.connection, model: result.model, count: result.pictures.length, ...(firstMime === undefined ? {} : { mimeType: firstMime }) };
}

/** A model's limits as RPH uses them, or why they could not be read (a provider no longer offered, a catalogue that failed), which is logged. */
async function limitsOf(api: ConnectionsApi, log: Log, user: string, id: string, model?: string, snapshot?: ConnectionView): Promise<{ limits: ModelLimits | null; problem: string | null }> {
  try {
    return { limits: await api.limits(user, id, model, snapshot), problem: null };
  } catch (error) {
    const problem = error instanceof Error ? error.message : String(error);
    log.warn("a connection's model limits could not be read", { connection: id, ...(model === undefined ? {} : { model }), error: problem });
    return { limits: null, problem };
  }
}

async function shown(api: ConnectionsApi, log: Log, user: string, view: ConnectionView, checks: readonly TagCheck[]): Promise<ConnectionShown> {
  const { key, ...rest } = view;
  const read = view.model === undefined ? { limits: null, problem: null } : await limitsOf(api, log, user, view.id, view.model, view);
  return { ...rest, key: key === null ? null : { set: key.set, waiting: key.waiting }, limitsInForce: read.limits, limitsProblem: read.problem, tagCheck: checks.find((c) => c.connection === view.id) ?? null };
}

const saveConnection = shape.named(
  "SaveConnection",
  "A connection to save, and its key: left out keeps the key there is, null takes it away.",
  shape.object({ connection: connectionInput, key: opt(shape.nullable(shape.text({ blank: false }))) }),
);
/** A connection to save, and its key: absent keeps the key there is, null takes it away. */
export type SaveConnection = Infer<typeof saveConnection>;

/** The layer's call, its refusal sent back in its own words, which never repeat a key. */
async function layer<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    throw new RouteError(400, error instanceof Error ? error.message : String(error));
  }
}

// Signing in to a provider (plan §13.2 "sign-in for Anthropic and OpenAI"), over RPH's `SignInApi`: the token is kept in the
// secrets file by the model layer and is in no answer and no log (§16); a page is given only the flow, the address to open,
// and how the sign-in stands.
const interaction = {
  step: opt(shape.oneOf("prompt", "auth_url", "device_code", "progress", "done", "error", "cancelled")),
  stepId: opt(T),
  prompt: opt(shape.object({
    id: T, kind: shape.oneOf("select", "text", "secret", "manual_code"), message: T, placeholder: opt(T),
    options: opt(shape.list(shape.object({ value: T, label: T, hint: opt(T) }))),
  })),
};
const paste = shape.nullable(shape.oneOf("code", "address"));
const signInStart = shape.named(
  "SignInStart",
  "A sign-in started: its flow, the address the user opens to sign in, what he pastes back (or null when the flow finishes by itself), any device code to enter, and what to know first.",
  shape.object({ flow: T, url: T, paste, code: opt(T), note: T, ...interaction }),
);
const signInState = shape.named(
  "SignInState",
  "Where a provider's sign-in stands: signed in or not, until when its token holds (RPH renews it when a call needs it), the flow open for it, and why its last flow ended without signing in.",
  shape.object({ provider: T, signedIn: shape.yesNo(), until: shape.nullable(N), flow: shape.nullable(T), ended: shape.nullable(T),
    url: opt(T), code: opt(T), paste: opt(paste), note: opt(T), ...interaction }),
);

/** The provider a connection signs in to; refused for a connection that does not sign in, or whose provider has no sign-in. */
async function signInProvider(api: ConnectionsApi, user: string, id: string): Promise<SignInProvider> {
  const list = await api.list(user);
  const connection = list.connections.find((c) => c.id === id);
  if (connection === undefined) throw new RouteError(404, `There is no connection ${id}.`);
  if (connection.auth !== "signin") throw new RouteError(400, `The connection ${connection.name} does not sign in to its provider: set it to sign in first.`);
  const offer = list.providers.find((p) => p.id === connection.provider);
  if (offer === undefined || !offer.auth.includes("signin")) throw new RouteError(400, `${connection.name}'s provider, ${connection.provider}, has no sign-in.`);
  return connection.provider;
}

/** A tag check asked for: the job it runs as, at once; or why none was started. */
export type TagCheckStarted = Infer<typeof tagCheckStarted>;

/** A connection as the layer shows it, written back whole with a change to its name or its model: its key and its headers' values stay where the layer keeps them, so none is read or written. */
function inputOf(view: ConnectionView, set: { name?: string; model?: string | null }): ConnectionInput {
  const model = set.model === undefined ? view.model : set.model;
  return {
    id: view.id,
    name: set.name ?? view.name,
    provider: view.provider,
    auth: view.auth,
    ...(view.baseUrl === undefined ? {} : { baseUrl: view.baseUrl }),
    ...(view.api === undefined ? {} : { api: view.api }),
    ...(view.settings === undefined ? {} : { settings: view.settings }),
    ...(model === undefined ? {} : { model }),
    ...(view.effort === undefined ? {} : { effort: view.effort }),
    ...(view.serialTools === undefined ? {} : { serialTools: view.serialTools }),
    ...(view.messageThreads === undefined ? {} : { messageThreads: view.messageThreads }),
    ...(view.retries === undefined ? {} : { retries: view.retries }),
    ...(view.limits === undefined ? {} : { limits: view.limits }),
  };
}

/**
 * What the connection routes do, as functions, for the parts of RPE that list, change, remove and test the user's connections as the
 * Connections page does (the Assistant's tools). Each acts for `owner`, and none reads or writes a key: a connection is shown with
 * whether a key is set, and a change to its name or model leaves its key and sign-in where the layer keeps them.
 */
export interface ConnectionsService {
  /** The connections as the page shows them, the default, and the providers offered. */
  list(): Promise<ConnectionsShown>;
  /** The connection with this id or this name, as shown; undefined where there is none. */
  find(ref: string): Promise<ConnectionShown | undefined>;
  /** Saves a connection whole, as the page's form does (with the id of one that exists it replaces that one). */
  save(body: SaveConnection): Promise<ConnectionShown>;
  /** Changes the name or the model of a connection that exists, every other field as it stands. */
  change(id: string, set: { name?: string; model?: string | null }): Promise<ConnectionShown>;
  remove(id: string): Promise<void>;
  setDefault(id: string): Promise<void>;
  /** One small call on the connection: how long it took, and the model that answered or the provider's words with its key taken out; and that model's limits. */
  test(id: string, signal: AbortSignal): Promise<ConnectionTested>;
  /** A tag check asked for, as a job, or why none was started. */
  tagCheck(id: string): Promise<TagCheckStarted>;
}

export function connectionsService(api: ConnectionsApi, checks: TagChecks, owner: () => string, log: Log): ConnectionsService {
  const service: ConnectionsService = {
    async list() {
      const user = owner();
      const [list, checked] = await Promise.all([api.list(user), checks.tagChecks(user)]);
      return { ...list, connections: await Promise.all(list.connections.map((c) => shown(api, log, user, c, checked))) };
    },
    async find(ref) {
      const { connections } = await service.list();
      return connections.find((c) => c.id === ref) ?? connections.find((c) => c.name === ref);
    },
    async save(body) {
      return await shown(api, log, owner(), await layer(() => api.save(owner(), body.connection, body.key)), await checks.tagChecks(owner()));
    },
    async change(id, set) {
      const view = (await api.list(owner())).connections.find((c) => c.id === id);
      if (view === undefined) throw new RouteError(404, `There is no connection ${id}.`);
      return await service.save({ connection: inputOf(view, set) });
    },
    remove: (id) => layer(() => api.remove(owner(), id)),
    setDefault: (id) => layer(() => api.setDefault(owner(), id)),
    async test(id, signal) {
      const user = owner();
      const test = await api.test(user, id, signal);
      if (!test.ok) {
        // A test that fails is said in the log, with the connection by its name and what its provider said (its key taken out).
        const name = (await api.list(user)).connections.find((c) => c.id === id)?.name ?? id;
        log.warn(`The test of the connection ${name} failed: ${test.error}`, { connection: name, error: test.error });
        return { ...test, limits: null };
      }
      const read = await limitsOf(api, log, user, id, test.model);
      return { ...test, limits: read.limits, limitsProblem: read.problem };
    },
    async tagCheck(id) {
      const started = await checks.tagCheck(owner(), id);
      return "refused" in started ? { refusal: started } : { job: started };
    },
  };
  return service;
}

/**
 * The routes to list, add, change and remove a connection, choose the default, test one and check whether it keeps the reply's tags,
 * and to sign one in to its provider and out, over the model layer and RPH's tag checks, each for the user this RPE belongs to
 * (`owner`), whoever the caller's credential names. `log` hears of a model's limits that could not be read.
 */
export function connectionRoutes(api: ConnectionsApi, checks: TagChecks, owner: () => string, log: Log) {
  const service = connectionsService(api, checks, owner, log);
  return [
    route({
      method: "GET",
      path: CONNECTIONS_PATH,
      access: "page",
      group: "connections",
      does: "The connections, each with whether a key is set (nothing of the key), its model's limits as RPH uses them and its newest tag check; the default; the providers offered.",
      reply: connectionsShown,
      handle: () => service.list(),
    }),
    route({
      method: "POST",
      path: CONNECTIONS_PATH,
      access: "page",
      group: "connections",
      does: "Adds a connection, with its key when it has one.",
      body: saveConnection,
      reply: connectionShown,
      handle: async ({ body }) => {
        if (body.connection.id !== undefined) throw new RouteError(400, "A new connection has no id: to change one, PUT /api/v1/connections/<its id>.");
        return await service.save(body);
      },
    }),
    route({
      method: "PUT",
      path: "/api/v1/connections/:id",
      access: "page",
      group: "connections",
      does: "Changes a connection, whole: a field left out is cleared; its key stays when the body leaves it out, and goes when it is null.",
      body: saveConnection,
      reply: connectionShown,
      handle: ({ params, body }) => service.save({ ...body, connection: { ...body.connection, id: params.id } }),
    }),
    route({ method: "DELETE", path: "/api/v1/connections/:id", access: "page", group: "connections", does: "Removes a connection, and its key.", reply: shape.nothing(), handle: ({ params }) => service.remove(params.id) }),
    route({ method: "PUT", path: "/api/v1/connections/:id/default", access: "page", group: "connections", does: "Makes a connection the default.", reply: shape.nothing(), handle: ({ params }) => service.setDefault(params.id) }),
    route({ method: "POST", path: "/api/v1/connections/:id/default", access: "page", group: "connections", does: "Makes a connection the default.", reply: shape.nothing(), handle: ({ params }) => service.setDefault(params.id) }),
    route({
      method: "GET",
      path: "/api/v1/connections/:id/models",
      access: "page",
      group: "connections",
      does: "Lists the models offered by a connection's provider (`chat`, `picture`, `classifier`, or `embedding`), resolving a connection id, name, or `default`.",
      query: { of: opt(modelListPurpose, "Kind of models to list; chat when left out.") },
      reply: connectionModelsReply,
      handle: async ({ params, query }) => {
        const user = owner();
        const ref = await layer(() => resolveModelConnection(api, user, params.id));
        return { connection: params.id, models: await layer(() => listModels(api, user, ref, query.of)) };
      },
    }),
    route({
      method: "POST",
      path: "/api/v1/connections/models",
      access: "page",
      group: "connections",
      does: "Lists the models offered for a connection draft (provider, optional saved connection id, auth, address, API, key) without requiring it to be saved first.",
      body: connectionModelsAsk,
      reply: connectionModelsReply,
      handle: async ({ body }) => {
        const ask: ModelPreviewAsk = {
          provider: body.provider,
          ...(body.connection === undefined ? {} : { connection: body.connection }),
          ...(body.auth === undefined ? {} : { auth: body.auth }),
          ...(body.baseUrl === undefined ? {} : { baseUrl: body.baseUrl }),
          ...(body.api === undefined ? {} : { api: body.api }),
          ...(body.key === undefined ? {} : { key: body.key }),
        };
        return { connection: body.connection ?? body.provider, models: await layer(() => listModels(api, owner(), ask, body.of)) };
      },
    }),
    route({
      method: "POST",
      path: "/api/v1/connections/pictures/test",
      access: "page",
      group: "connections",
      does: "Draws one small test picture on the configured picture connection and model, reporting any failure in RPE's words.",
      body: pictureTestAsk,
      reply: pictureTestReply,
      long: true,
      handle: async ({ body, signal }) => pictureTestOf(await layer(() => api.draw(owner(), { prompt: body.prompt?.trim() || "A simple red apple on white paper." }, signal))),
    }),
    route({
      method: "POST",
      path: "/api/v1/connections/:id/test",
      access: "page",
      group: "connections",
      does: "Tests a connection with one small call: how long it took, and the model that answered or the provider's words with its key taken out; and that model's limits.",
      reply: connectionTested,
      handle: ({ params, signal }) => service.test(params.id, signal),
    }),
    route({
      method: "POST",
      path: "/api/v1/connections/:id/tag-check",
      access: "page",
      group: "connections",
      does: "Checks whether a connection keeps the reply's tags: simple turns played on it as a job, whose id is answered at once; the connection's view then shows the result, when it was checked and the reply form it got.",
      reply: tagCheckStarted,
      handle: ({ params }) => service.tagCheck(params.id),
    }),
    route({
      method: "GET",
      path: "/api/v1/connections/:id/signin",
      access: "page",
      group: "connections",
      does: "Where the sign-in of a connection that signs in to its provider stands: signed in or not, until when, its open flow.",
      reply: signInState,
      handle: async ({ params }) => {
        const user = owner();
        const provider = await signInProvider(api, user, params.id);
        return await layer(() => api.signIn(user).state(provider));
      },
    }),
    route({
      method: "POST",
      path: "/api/v1/connections/:id/signin",
      access: "page",
      group: "connections",
      does: "Starts signing a connection in to its provider: the flow, and the address the user opens to sign in.",
      reply: signInStart,
      handle: async ({ params }) => {
        const user = owner();
        const provider = await signInProvider(api, user, params.id);
        return await layer(() => api.signIn(user).start(provider));
      },
    }),
    route({
      method: "POST",
      path: "/api/v1/connections/:id/signin/finish",
      access: "page",
      group: "connections",
      does: "Finishes a sign-in with what the user pasted back, and says how it stands; the token is kept by the model layer and never answered.",
      body: shape.object({ flow: shape.text({ blank: false }), code: T, stepId: opt(shape.text({ blank: false })) }),
      reply: signInState,
      // The provider is asked to trade the code for a token, which may take longer than the relay waits.
      long: true,
      handle: async ({ params, body }) => {
        const user = owner();
        const provider = await signInProvider(api, user, params.id);
        return await layer(() => api.signIn(user).finish(body.flow, body.code, provider, body.stepId));
      },
    }),
    route({
      method: "POST",
      path: "/api/v1/connections/:id/signin/cancel",
      access: "page",
      group: "connections",
      does: "Cancels a sign-in's open flow; nothing of it is kept.",
      body: shape.object({ flow: shape.text({ blank: false }) }),
      reply: shape.nothing(),
      handle: async ({ params, body }) => {
        const user = owner();
        const provider = await signInProvider(api, user, params.id);
        await layer(() => api.signIn(user).cancel(body.flow, provider));
      },
    }),
    route({
      method: "DELETE",
      path: "/api/v1/connections/:id/signin",
      access: "page",
      group: "connections",
      does: "Signs a connection's provider out: its tokens are forgotten.",
      reply: shape.nothing(),
      handle: async ({ params }) => {
        const user = owner();
        const provider = await signInProvider(api, user, params.id);
        await layer(() => api.signIn(user).out(provider));
      },
    }),
  ] as const;
}
