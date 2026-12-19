// One typed client over RPE's API (plan §4.4), the same for both shells and every page. A call names its
// route as the route table writes it ("GET /api/v1/chats/:chat/turns") and gets back what that route
// answers: a route in the form is typed by the generated types (`src/shared/api`, written from the route
// table by `bun run api`): the client keeps no route's shape by hand. A route that pages is read a page at
// a time with `call`, or walked to its end with `walk`. Whoever follows a chat gets its live events.
// Behind it is one of the two roads (roads.ts). The web shell, served by RPE itself, is always direct. In
// Lumiverse's drawer the client asks the extension for its start-up facts, tries RPE's addresses from the
// page, and takes the relay when none answers, keeping why, so the page can say which road it is on and
// why.

import { createStore, type Readable } from "./store";
import { ANSWER_GONE_STATUS, ANSWER_STATUS, ANSWERS_PATH, type ApiRoutes, JOINED_STATUS, type JoinedAnswer, type LiveEvent, type MissingPermissionShown } from "../shared/api";
import { isRecord } from "../shared/json";
import { type PreparingShown, preparingOf } from "../shared/preparing";
import { type Credential, directRoad, onForeground, type LiveUpdate, probeDirect, type RelayChannel, relayRoad, type Road, type RoadAnswer, type RoadDeps, SESSION_PATH, STATUS_PATH, type StartFacts, type Timers } from "./roads";
import { createUiSettings, type UiSettings } from "./ui-settings";
import { errorWords } from "./words";

/** Every route the pages call, by method and path pattern, as the route table writes them (the generated types); `*` stands for the rest of the path. */
export type RouteKey = keyof ApiRoutes & string;

/** RPE refused a call, in its own words; `status` 0 when RPE was not reached at all. `fields` is what the refusal carries beside its words (a write refused for a file that changed gives the file's `hash` now); none for most. */
export class RpeError extends Error {
  override name = "RpeError";

  constructor(
    readonly status: number,
    message: string,
    readonly fields: Readonly<Record<string, unknown>> = {},
  ) {
    super(message);
  }
}

/**
 * RPE on the server has no such route: it runs an older build than the page that called it. Its router says so in fixed words (`RPE has no
 * <method> <path>.` with 404, or `<path> takes <methods>.` with 405, for a path it serves by other methods), the same in every build from
 * 3.2.1.3.06 on, which is how this is told from a route's own 404 (no such chat, no such file). The drawer meets it in the time between
 * Lumiverse's update of the extension and RPE's restart onto the build it brought: a page that needs the newer route says so in its place.
 */
export class NoSuchRoute extends RpeError {
  override name = "NoSuchRoute";

  constructor(
    status: number,
    readonly route: string,
  ) {
    super(status, `RPE on the server is older than this page needs: it has no ${route}. Update RPE on the Runtime page.`);
  }
}

/** Whether RPE's refusal of `method path` is its router's word that it has no such route (`NoSuchRoute`). */
function unknownRoute(status: number, error: unknown, method: string, path: string): boolean {
  if (typeof error !== "string") return false;
  const at = path.split("?")[0] ?? path;
  return (status === 404 && error === `RPE has no ${method} ${at}.`) || (status === 405 && error.startsWith(`${at} takes `));
}

/**
 * Where the client stands: nothing asked of RPE yet, finding a road, on one (and for the relay, why),
 * unable to reach RPE, or waiting for the web UI's token.
 */
export type ClientState =
  | { phase: "idle" }
  | { phase: "connecting" }
  | { phase: "direct"; address: string }
  | { phase: "relay"; why: string }
  | { phase: "failed"; error: string }
  | { phase: "signed-out"; error: string | null };

type PathOf<K extends string> = K extends `${string} ${infer P}` ? P : never;
/** A segment's param name: `:chat` names `chat`; the last segment `*`, the rest of the path, is named `*`. */
type ParamName<S extends string> = S extends `:${infer N}` ? N : S extends "*" ? "*" : never;
type ParamNames<P extends string> = P extends `${infer Head}/${infer Tail}` ? ParamName<Head> | ParamNames<Tail> : ParamName<P>;
/** A route's path params, by the names its pattern gives them. */
export type ParamsOf<K extends RouteKey> = { readonly [N in ParamNames<PathOf<K>>]: string };

/** What a route takes and answers, as the route table declares it (the generated types). */
export type RouteShapes<K extends RouteKey> = ApiRoutes[K];

/**
 * What a call to a route answers: its reply and, for a route that takes a turn's id (it declares `joined`), the answer of a turn
 * that was joined to another, which names the turn it joined: a fact of its own kind beside the reply, never taken for a reply and
 * never thrown as an error. A page follows it by asking again for the turn joined.
 */
export type Answer<K extends RouteKey> = ApiRoutes[K]["joined"] extends true ? ApiRoutes[K]["reply"] | JoinedAnswer : ApiRoutes[K]["reply"];

/**
 * A page that does not follow a joined turn yet reads the reply of a route that takes a turn's id as it reads any other, and a joined
 * turn's answer as a refusal in words: the turn asked for, and the turn it joined.
 */
export function replyOf<T>(answer: T | JoinedAnswer): T {
  if (isJoined(answer)) throw new RpeError(JOINED_STATUS, `Turn ${answer.joined.turn} was joined to turn ${answer.joined.joined}: ask for that turn.`);
  return answer;
}

/** Whether an answer is a joined turn's, not the route's reply. */
export function isJoined(answer: unknown): answer is JoinedAnswer {
  return isRecord(answer) && isRecord(answer.joined) && typeof answer.joined.turn === "string" && typeof answer.joined.joined === "string" && Object.keys(answer).length === 1;
}

export interface CallOptions<K extends RouteKey> {
  /** A view-owned request must not join an older view's pending GET or poll after release. */
  signal?: AbortSignal;
  /** Ordinary GETs share within one visible drawer lifetime. */
  surface?: boolean;
  /** Opt a read out of retries. Mutations always have a single attempt. */
  singleAttempt?: boolean;
  query?: RouteShapes<K>["query"];
  body?: RouteShapes<K>["body"];
}

/** The routes that page: each takes `limit` and `cursor` in its query and answers `{ items, next }`. */
export type PagedKey = { [K in keyof ApiRoutes]: ApiRoutes[K]["paged"] extends true ? K : never }[keyof ApiRoutes] & string;
/** An item of a paged route's list. */
export type PageItem<K extends PagedKey> = ApiRoutes[K]["reply"] extends { items: readonly (infer I)[] } ? I : never;

/** Whoever follows a chat. */
export interface LiveListener {
  /** While hidden, remember an invalidation without running any body reads. */
  retain?: boolean;
  /** The chat's events, in order; `missed` names the numbers the hub dropped before them. */
  events(events: readonly LiveEvent[], missed: { from: number; to: number } | null): void;
  /** A follow was acknowledged. Listeners that omit this use reset for both notifications. */
  attached?(): void;
  /** The connection or surface went away. Retire observations until a new acknowledgment. */
  suspended?(reason: "hidden" | "disconnected"): void;
  /** Following has begun, or begun again after events were lost on the way: read afresh what the page shows. */
  reset(): void;
  /** RPE refused to follow the chat, or its live updates stopped and could not be had again: why, in the words of whoever said. */
  refused(words: string): void;
}

export interface RpeClient {
  readonly state: Readable<ClientState>;
  /** Stable across HTTP upgrades, replaced when the authenticated connection ends. */
  lifetime?(): AbortSignal;
  readonly visible?: Readable<boolean>;
  readonly pageSettings?: UiSettings["values"];
  /** The road can answer before live subscriptions are restored. This
   * acknowledges only the follows, never a seat, approval or receipt. */
  readonly subscriptions?: Readable<"pending" | "attached" | "failed">;
  /** What the extension says it lacks, in its own word (the drawer); null where the page has none (the web shell: RPE's status route says it). */
  readonly missing: Readable<readonly MissingPermissionShown[] | null>;
  call<K extends RouteKey>(key: K, params: ParamsOf<K>, options?: CallOptions<K>): Promise<Answer<K>>;
  /** A read of a route that answers bytes, not JSON (a file's download), as the text of its body; RPE's refusal is thrown as `call` throws it. `path` is the whole of it, query included. */
  raw(path: string, signal?: AbortSignal): Promise<string>;
  /** Authenticated calls for the embedded daemon, including routes awaiting API generation. */
  rawJson<T = unknown>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T>;
  rphTransport(): Promise<{
    road: Pick<Road, "kind" | "request" | "follow" | "unfollow" | "onLive">;
    baseUrl?: string;
    getToken(): string;
    renew?(): Promise<boolean>;
    relay?(): Road;
  }>;
  /** A read of a binary route (e.g., a kept picture), returning raw bytes and optional content-type; RPE's refusal is thrown as `call` throws it. */
  rawBytes(path: string, signal?: AbortSignal): Promise<{ bytes: Uint8Array; contentType: string | null }>;
  /** Follows a chat's live events; the returned function stops. */
  follow(chat: string, listener: LiveListener): () => void;
  /**
   * Calls `listener` each time the page is told to read afresh, for any chat: following one began, or
   * updates were lost on the way. What a page shows of RPE outside a chat's events is read again then.
   */
  onReset(listener: () => void): () => void;
  /** The chats RPE is getting ready for its build, by chat, as the page's waiting reads of them were last told; a chat leaves once a read of it is told so no more. */
  readonly preparing: Readable<ReadonlyMap<string, PreparingShown>>;
  /** Finds a road now, unless one is found or being found: a shell does at its start, so the page says where it stands before any page asks. */
  connect(): void;
  /** Finds a road again: after a failure, or once the web UI's token is given. */
  reconnect(): void;
  close(): void;
}

export interface Connection {
  road: Road;
  credential: Omit<Credential, "renew"> & { renew(signal?: AbortSignal): Promise<boolean> };
  state: Extract<ClientState, { phase: "direct" | "relay" }>;
  relay?(): Road;
  watchDirect?(offer: (next: Connection, signal: AbortSignal) => Promise<void>): () => void;
}

/** A connection that could not be made, with the state the page shows for it. */
export class ConnectFailure extends Error {
  override name = "ConnectFailure";

  constructor(readonly state: Extract<ClientState, { phase: "failed" | "signed-out" }>) {
    super(state.phase === "failed" ? state.error : (state.error ?? "Give the web UI's token to sign in."));
  }
}

export interface Connector {
  connect(): Promise<Connection>;
  /** Another road may answer when the direct one stops answering (the drawer: the relay). */
  readonly canSwitch: boolean;
  readonly missing: Readable<readonly MissingPermissionShown[] | null>;
  /** The page's settings, which the client reads when it waits (how often it asks after a long request). */
  readonly settings: UiSettings;
  readonly timers: Timers;
  close(): void;
}

/** `pattern` with its params put in, each encoded, and the query after it (a yes-or-no value as `true` or `false`, which the routes read). The rest of the path (`*`) is put in segment by segment, its slashes kept. */
export function pathOf(pattern: string, params: Readonly<Record<string, string>>, query?: Readonly<Record<string, string | number | boolean | undefined>>): string {
  const path = pattern
    .split("/")
    .map((segment) => {
      if (segment !== "*" && !segment.startsWith(":")) return segment;
      const name = segment === "*" ? "*" : segment.slice(1);
      const value = params[name];
      if (value === undefined || value === "") throw new Error(`${pattern} needs its ${name}.`);
      return segment === "*" ? value.split("/").map(encodeURIComponent).join("/") : encodeURIComponent(value);
    })
    .join("/");
  const search = new URLSearchParams();
  for (const [name, value] of Object.entries(query ?? {})) if (value !== undefined) search.set(name, String(value));
  const tail = search.toString();
  return tail === "" ? path : `${path}?${tail}`;
}

/** What a call asked: its route as the route map keys it, and the method and path it sent. */
interface Asked {
  key: string;
  method: string;
  path: string;
}

/** RPE's refusal of a call, in its own words where its answer has them; its router's word that it has no such route is `NoSuchRoute`. */
function refusalOf(answer: RoadAnswer, asked?: Asked): RpeError {
  let body: unknown = null;
  try {
    body = JSON.parse(answer.text);
  } catch {
    // Not JSON: its status says what happened.
  }
  const { error, ...fields } = isRecord(body) ? body : { error: undefined };
  if (asked !== undefined && unknownRoute(answer.status, error, asked.method, asked.path)) return new NoSuchRoute(answer.status, asked.key);
  return new RpeError(answer.status, typeof error === "string" ? error : `RPE answered ${answer.status}.`, fields);
}

/** A success's parsed JSON (undefined when it has none), or a joined turn's answer (status 409, naming the turn it joined); any other refusal is thrown. */
function readAnswer(answer: RoadAnswer, asked: Asked): unknown {
  if (answer.status === JOINED_STATUS) {
    try {
      const body: unknown = JSON.parse(answer.text);
      if (isJoined(body)) return body;
    } catch {
      // Not a joined turn's answer: a refusal like any other.
    }
  }
  if (answer.status < 200 || answer.status >= 300) throw refusalOf(answer, asked);
  if (answer.text === "") return undefined;
  try {
    return JSON.parse(answer.text);
  } catch {
    throw new RpeError(answer.status, "RPE's answer was not JSON.");
  }
}

/**
 * The answer RPE says it will give, for a route that took the request in hand and answered at once (status 202, a body of the key
 * `answer`, and `preparing` beside it while the chat the request names is being made ready): its id and how far that is; null for any
 * other answer.
 */
function waitOf(answer: RoadAnswer): { id: string; preparing: PreparingShown | null } | null {
  if (answer.status !== ANSWER_STATUS) return null;
  try {
    const body: unknown = JSON.parse(answer.text);
    if (!isRecord(body) || typeof body.answer !== "string") return null;
    const preparing = preparingOf(body.preparing);
    const told = body.preparing === undefined ? 1 : 2;
    return Object.keys(body).length === told && (told === 1 || preparing !== null) ? { id: body.answer, preparing } : null;
  } catch {
    return null;
  }
}

/**
 * Every item of a paged route, its pages read one after another from the first to the end, each of
 * `limit` items where the query gives one, else of the route's own size. Each page's cursor names the
 * place after its last item, never a count, so an item that stays in the list while it is walked comes
 * once, however the list changes between pages; a cursor the route refuses (one from before RPE last
 * started) ends the walk with RPE's words.
 */
export async function walk<K extends PagedKey>(client: Pick<RpeClient, "call">, key: K, params: ParamsOf<K>, options: { query?: Omit<NonNullable<CallOptions<K>["query"]>, "cursor"> } = {}): Promise<PageItem<K>[]> {
  const items: PageItem<K>[] = [];
  let cursor: string | null = null;
  for (;;) {
    const query = { ...options.query, ...(cursor === null ? {} : { cursor }) };
    const page: unknown = await client.call(key, params, { query } as CallOptions<K>);
    if (!isRecord(page) || !Array.isArray(page.items) || (page.next !== null && typeof page.next !== "string")) throw new RpeError(200, `RPE's answer to ${key} is not a page of its list.`);
    items.push(...(page.items as PageItem<K>[]));
    if (page.next === null) return items;
    // A route that pages moves on from where it was asked to start; one that does not would be walked forever.
    if (page.next === cursor) throw new RpeError(200, `RPE answered ${key} with the same page again, from ${cursor}.`);
    cursor = page.next;
  }
}

type RequestOptions = { binary?: boolean; signal?: AbortSignal; singleAttempt?: boolean };

export function createClient(connector: Connector): RpeClient {
  const state = createStore<ClientState>({ phase: "idle" });
  const listeners = new Map<string, Set<LiveListener>>();
  /** Chats the road in use follows now. */
  const following = new Set<string>();
  const subscriptions = createStore<"pending" | "attached" | "failed">("pending");
  const refused = new Map<string, string>();
  const interrupted = new Set<string>();
  const joining = new Set<string>();
  const queued = new Map<string, Set<LiveListener>>();
  const subscriptionState = () => subscriptions.set(refused.size ? "failed" : road && !interrupted.size && following.size === listeners.size ? "attached" : "pending");
  let current: Promise<Connection> | null = null;
  let road: Road | null = null;
  let lifetime = new AbortController();
  let connectedBefore = false;
  let offLive: (() => void) | null = null;
  let stopProbing: (() => void) | undefined;
  let closed = false;
  const resets = new Set<() => void>();
  /** The GETs out now, by path: a page that asks the same while one is out shares its answer, one piece of RPE's work. */
  const shared = new Map<string, Promise<RoadAnswer>>();
  let surfaces = new WeakMap<AbortSignal, typeof shared>();
  // The widget is a separate bundle. Share only overlapping first pages on
  // this authenticated client, never a settled cut or a command grant.
  type Flight = { answer: Promise<RoadAnswer>; stop: AbortController; readers: number; events: LiveEvent[]; bytes: number };
  const encoder = new TextEncoder();
  const activities = new Map<string, Flight>();
  async function activityPage(chat: string, path: string, signal: AbortSignal) {
    signal.throwIfAborted();
    let flight = activities.get(chat);
    if (!flight) {
      const stop = new AbortController();
      const answer = answered("GET", path, undefined, { singleAttempt: true, signal: stop.signal });
      flight = { answer, stop, readers: 0, events: [], bytes: 0 };
      activities.set(chat, flight);
      const forget = () => { if (activities.get(chat) === flight) activities.delete(chat); };
      answer.then(forget, forget);
    }
    flight.readers++;
    const cancelled = Promise.withResolvers<never>();
    const cancel = () => {
      if (--flight.readers === 0) {
        if (activities.get(chat) === flight) activities.delete(chat);
        flight.stop.abort();
      }
      cancelled.reject(signal.reason);
    };
    signal.addEventListener("abort", cancel, { once: true });
    try {
      const answer = await Promise.race([flight.answer, cancelled.promise]);
      signal.throwIfAborted();
      return answer;
    } finally {
      signal.removeEventListener("abort", cancel);
      if (!signal.aborted) flight.readers--;
    }
  }

  /** The chats RPE is getting ready for its build, as the waiting answers of the page's reads say. */
  const preparing = createStore<ReadonlyMap<string, PreparingShown>>(new Map());
  /** Takes what a waiting answer said of `chat`: how far it is from ready, or (null) that it is ready. */
  const told = (chat: string, now: PreparingShown | null): void => {
    const held = preparing.get();
    if (now === null ? !held.has(chat) : JSON.stringify(held.get(chat)) === JSON.stringify(now)) return;
    const next = new Map(held);
    if (now === null) next.delete(chat);
    else next.set(chat, now);
    preparing.set(next);
  };
  /** The next try of a connect that failed, and how many failed in a row: the wait doubles from `reconnectMs` up to `reconnectMaxMs`. */
  let again: unknown = null;
  let failures = 0;

  const each = (chat: string | undefined, act: (listener: LiveListener) => void): void => {
    for (const [at, set] of listeners) if (chat === undefined || chat === at) for (const listener of [...set]) act(listener);
  };
  const toldToReadAfresh = (): void => {
    for (const listener of [...resets]) listener();
  };

  /** The web UI's key no longer holds and this browser has let it go: the shell asks for another, and every call waits for it. */
  function signOut(refused: RpeError): void {
    drop();
    current = Promise.reject(refused);
    current.catch(() => undefined);
    state.set({ phase: "signed-out", error: refused.message });
  }

  function deliver(update: LiveUpdate): void {
    // An observer joining mid-read needs the same tail. A missed batch,
    // invalidation or overflow closes the flight to new readers.
    if (update.type === "events") {
      const held = activities.get(update.chat);
      if (held) {
        const { boardRows, filePieceBytes } = connector.settings.values.get();
        if (update.missed || update.events.some(e => e.kind === "state" || e.kind === "requests" || e.kind === "job"))
          activities.delete(update.chat);
        else for (const event of update.events) {
          if (event.chat !== update.chat || event.kind === "reply") continue;
          held.bytes += encoder.encode(JSON.stringify(event)).length;
          if (held.events.length >= boardRows || held.bytes > filePieceBytes) {
            activities.delete(update.chat);
            break;
          }
          held.events.push(event);
        }
      }
    } else if ("chat" in update && update.chat !== undefined) activities.delete(update.chat);
    else activities.clear();
    if (update.type === "suspended") {
      if (following.has(update.chat)) {
        interrupted.add(update.chat);
        subscriptionState();
        each(update.chat, l => l.suspended?.("disconnected"));
      }
      return;
    }
    if (update.type === "events") each(update.chat, (l) => l.events(update.events, update.missed ?? null));
    else if (update.type === "reset") {
      for (const [chat, set] of listeners) {
        if (update.chat !== undefined && update.chat !== chat || !following.has(chat)) continue;
        interrupted.delete(chat);
        refused.delete(chat);
        for (const l of [...set]) {
          if (queued.get(chat)?.delete(l)) attached(l);
          else l.reset();
        }
      }
      subscriptionState();
      toldToReadAfresh();
    } else if (update.type === "ended" && !connector.canSwitch) signOut(new RpeError(401, KEY_LET_GO));
    else {
      const words = update.type === "refused" ? update.message : "RPE's live updates stopped: the page's token no longer holds, and no other could be had.";
      for (const chat of listeners.keys()) refused.set(chat, words);
      subscriptionState();
      queued.clear();
      each(undefined, l => l.refused(words));
    }
  }

  const attached = (listener: LiveListener) => {
    if (listener.attached) listener.attached();
    else listener.reset();
  };

  function followOn(on: Road, chat: string): void {
    if (joining.has(chat)) return;
    joining.add(chat);
    const group = listeners.get(chat);
    subscriptionState();
    on.follow(chat).then(
      () => {
        if (road !== on || listeners.get(chat) !== group) return;
        joining.delete(chat);
        following.add(chat);
        refused.delete(chat);
        subscriptionState();
        queued.delete(chat);
        each(chat, attached);
        toldToReadAfresh();
      },
      (error: unknown) => {
        if (road !== on || listeners.get(chat) !== group) return;
        joining.delete(chat);
        if (refused.has(chat)) return;
        refused.set(chat, errorWords(error));
        subscriptionState();
        queued.delete(chat);
        each(chat, l => l.refused(errorWords(error)));
      },
    );
  }

  // Keep the relay live until the direct socket has acknowledged the chats.
  // The credential and the request lifetime survive this change of road.
  async function upgrade(next: Connection, signal: AbortSignal) {
    const chats = new Set(listeners.keys());
    let abandoned = false;
    const abandon = () => {
      abandoned = true;
      next.road.close();
    };
    const wait = connector.timers.setTimeout(abandon, connector.settings.values.get().probeMs);
    signal.addEventListener("abort", abandon);
    const off = next.road.onLive(update => { if (update.type !== "events") abandon(); });
    try {
      await Promise.all([...chats].map(chat => next.road.follow(chat)));
      if (abandoned || signal.aborted || closed || road?.kind !== "relay") return abandon();
    } catch {
      return abandon();
    } finally {
      off();
      signal.removeEventListener("abort", abandon);
      connector.timers.clearTimeout(wait);
    }
    stopProbing?.();
    stopProbing = undefined;
    offLive?.();
    road.close();
    road = next.road;
    current = Promise.resolve(next);
    offLive = road.onLive(update => { if (road === next.road) deliver(update); });
    shared.clear();
    surfaces = new WeakMap();
    activities.clear();
    queued.clear();
    interrupted.clear();
    joining.clear();
    following.clear();
    refused.clear();
    for (const chat of chats) {
      if (listeners.has(chat)) following.add(chat);
      else void road.unfollow(chat);
    }
    subscriptionState();
    state.set(next.state);
    for (const chat of listeners.keys()) {
      if (following.has(chat)) each(chat, attached);
      else followOn(next.road, chat);
    }
    toldToReadAfresh();
  }

  function connect(): Promise<Connection> {
    if (current !== null) return current;
    state.set({ phase: "connecting" });
    const attempt = connector.connect().then(
      (connection) => {
        if (closed || current !== attempt) {
          connection.road.close();
          throw new RpeError(0, closed ? "The page closed." : "RPE is being reached again.");
        }
        failures = 0;
        road = connection.road;
        offLive = road.onLive((update) => { if (current === attempt) deliver(update); });
        subscriptionState();
        state.set(connection.state);
        for (const chat of listeners.keys()) followOn(connection.road, chat);
        // A page without a chat has no follow acknowledgment to refresh it.
        if (connectedBefore && listeners.size === 0) toldToReadAfresh();
        connectedBefore = true;
        if (current === attempt) stopProbing = connection.watchDirect?.(upgrade);
        return connection;
      },
      (error: unknown) => {
        if (current === attempt) {
          const failed = error instanceof ConnectFailure ? error.state : { phase: "failed" as const, error: errorWords(error) };
          state.set(failed);
          if (failed.phase === "failed") tryAgainLater(attempt);
        }
        throw new RpeError(0, errorWords(error));
      },
    );
    current = attempt;
    return attempt;
  }

  /** A connect that failed (RPE did not answer through Lumiverse in time, say) is tried again by itself, so a slow moment leaves no page dead until it is pressed. */
  function tryAgainLater(attempt: Promise<Connection>): void {
    const { reconnectMs, reconnectMaxMs } = connector.settings.values.get();
    const wait = Math.min(reconnectMaxMs, reconnectMs * 2 ** failures);
    failures++;
    connector.timers.clearTimeout(again);
    again = connector.timers.setTimeout(() => {
      again = null;
      if (closed || current !== attempt) return;
      current = null;
      void connect().catch(() => undefined);
    }, wait);
  }

  /**
   * One call's answer as RPE gives it at last: a long route's id asked after until its answer is ready. While the chat the call names is
   * being made ready, each waiting answer says how far it is (`preparing`), until one no longer does or the answer comes. An id RPE no
   * longer holds (it restarted meanwhile, on an update say) is a read asked again; anything else so lost is told as RPE's refusal.
   */
  async function answered(method: string, path: string, body: string | undefined, options?: RequestOptions): Promise<RoadAnswer> {
    // Deferred answer ids belong to the connection that issued them. A fresh
    // subscription will request a new snapshot after a road change.
    if (method !== "GET") options = { ...options, singleAttempt: true };
    let signal = options?.signal ? AbortSignal.any([options.signal, lifetime.signal])
      : options?.singleAttempt ? lifetime.signal : undefined;
    if (signal) options = { ...options, signal };
    let answer = await exchange(method, path, body, options);
    let replaced = false;
    let chat: string | null = null;
    try {
      // A route that may outlast the relay's 30 s answers at once with the id of its answer, which is asked for until it is ready.
      for (let wait = waitOf(answer); wait !== null; wait = waitOf(answer)) {
        if (!signal) {
          signal = lifetime.signal;
          options = { ...options, signal };
        }
        if (wait.preparing !== null) told((chat = wait.preparing.chat), wait.preparing);
        else if (chat !== null) told(chat, null);
        const { promise, resolve } = Promise.withResolvers<void>();
        signal?.throwIfAborted();
        const timer = connector.timers.setTimeout(resolve, connector.settings.values.get().jobPollMs);
        const cancel = () => {
          connector.timers.clearTimeout(timer);
          resolve();
        };
        signal?.addEventListener("abort", cancel, { once: true });
        await promise;
        signal?.removeEventListener("abort", cancel);
        signal?.throwIfAborted();
        if (closed) throw new RpeError(0, "The page closed.");
        answer = await exchange("GET", pathOf(`${ANSWERS_PATH}/:id`, { id: wait.id }), undefined, options);
        if (answer.status === ANSWER_GONE_STATUS && method === "GET" && !replaced) {
          replaced = true;
          answer = await exchange(method, path, body, options);
        }
      }
      return answer;
    } finally {
      if (chat !== null) told(chat, null);
    }
  }

  function drop(): void {
    stopProbing?.();
    stopProbing = undefined;
    activities.clear();
    queued.clear();
    interrupted.clear();
    joining.clear();
    each(undefined, l => l.suspended?.("disconnected"));
    lifetime.abort();
    lifetime = new AbortController();
    offLive?.();
    offLive = null;
    road?.close();
    road = null;
    current = null;
    following.clear();
    refused.clear();
    subscriptionState();
    shared.clear();
    surfaces = new WeakMap();
  }

  async function send(connection: Connection, method: string, path: string, body: string | undefined, options?: RequestOptions): Promise<RoadAnswer> {
    try {
      const signal = options?.signal;
      signal?.throwIfAborted();
      const answer = connection.road.request(method, path, body, connection.credential.token(), options);
      if (!signal) return await answer;
      // Relay requests may already be in progress. Release the caller now,
      // even when no response comes back, without disconnecting other views.
      const cancelled = Promise.withResolvers<never>();
      const cancel = () => cancelled.reject(signal.reason);
      signal.addEventListener("abort", cancel, { once: true });
      try {
        return await Promise.race([answer, cancelled.promise]);
      } finally {
        signal.removeEventListener("abort", cancel);
      }
    } catch (error) {
      options?.signal?.throwIfAborted();
      throw new RpeError(0, `RPE did not answer: ${errorWords(error)}`);
    }
  }

  /**
   * RPE was not reached on the road the page holds (it stopped, or restarts on an update): the road is let go, and RPE is found again by
   * itself, waiting longer each time (`tryAgainLater`); once it is found every chat followed is read afresh (`followOn`), so what a cut read
   * left undrawn is drawn without a reload.
   */
  function lost(connection: Connection, error: RpeError): void {
    if (closed || globalThis.document?.hidden || road !== connection.road) return;
    drop();
    const failed = Promise.reject(error);
    failed.catch(() => undefined);
    current = failed;
    state.set({ phase: "failed", error: error.message });
    tryAgainLater(failed);
  }

  // A slow read tells us nothing about sibling requests. Share two lightweight
  // probes across concurrent failures and pin both to the original road.
  const checking = new WeakMap<Road, Promise<boolean>>();
  function healthy(connection: Connection) {
    const pending = checking.get(connection.road);
    if (pending) return pending;
    const probes = (async () => {
      for (let i = 0; i < 2 && !closed && road === connection.road; i++) {
        if (globalThis.document?.hidden) return true;
        const controller = new AbortController();
        const timer = connector.timers.setTimeout(() => controller.abort(), connector.settings.values.get().probeMs);
        try {
          const signal = AbortSignal.any([controller.signal, lifetime.signal]);
          const result = await send(connection, "GET", STATUS_PATH, undefined, { signal });
          if (result.status === 200 && JSON.parse(result.text)?.name === "rpe") return true;
        } catch {
          // Only consecutive failed probes can retire this connection.
        } finally {
          connector.timers.clearTimeout(timer);
        }
      }
      return false;
    })().finally(() => checking.delete(connection.road));
    checking.set(connection.road, probes);
    return probes;
  }

  /** One request as RPE answers it: a road found if need be, found again once when the direct road stopped answering under the page, RPE found again when no road reached it, and a refused credential renewed. */
  async function exchange(method: string, path: string, body: string | undefined, options?: RequestOptions): Promise<RoadAnswer> {
    options?.signal?.throwIfAborted();
    let issued = lifetime;
    let connection = await connect();
    let answer: RoadAnswer;
    try {
      answer = await send(connection, method, path, body, options);
      if (!answer.status) throw new RpeError(0, "RPE did not answer.");
    } catch (error) {
      options?.signal?.throwIfAborted();
      if (!(error instanceof RpeError) || error.status !== 0 || closed || globalThis.document?.hidden || road !== connection.road || await healthy(connection)) throw error;
      options?.signal?.throwIfAborted();
      if (closed || globalThis.document?.hidden || road !== connection.road) throw error;
      if (method !== "GET" || options?.signal || options?.singleAttempt || !connector.canSwitch || connection.road.kind !== "direct") {
        lost(connection, error);
        throw error;
      }
      client.reconnect();
      issued = lifetime;
      connection = await connect();
      answer = await send(connection, method, path, body, options);
    }
    if (closed || issued !== lifetime) throw new RpeError(0, "The connection changed before the answer arrived.");
    if (answer.status === 401) {
      const signal = options?.signal ?? lifetime.signal;
      signal.throwIfAborted();
      if (closed || road !== connection.road) return answer;
      const renewed = await connection.credential.renew(signal).catch(() => false);
      signal.throwIfAborted();
      if (closed || road !== connection.road) return answer;
      if (renewed) {
        if (options?.singleAttempt) return answer;
        answer = await send(connection, method, path, body, options);
        signal.throwIfAborted();
      }
    }
    if (answer.status === 401 && !connector.canSwitch) {
      const refused = new RpeError(401, `${refusalOf(answer).message} ${KEY_LET_GO}`);
      signOut(refused);
      throw refused;
    }
    return answer;
  }

  function join(chat: string, listener: LiveListener) {
    let set = listeners.get(chat);
    if (set === undefined) {
      listeners.set(chat, (set = new Set()));
      if (road !== null) followOn(road, chat);
      else void connect().catch(() => undefined);
    } else if (following.has(chat) || refused.has(chat)) {
      const pending = queued.get(chat) ?? new Set<LiveListener>();
      queued.set(chat, pending);
      pending.add(listener);
      queueMicrotask(() => {
        if (!set?.has(listener) || queued.get(chat) !== pending) return;
        if (interrupted.has(chat) && !refused.has(chat) || !pending.delete(listener)) return;
        const words = refused.get(chat);
        if (words !== undefined) listener.refused(words);
        else if (following.has(chat)) {
          const flight = activities.get(chat);
          const readers = flight?.readers ?? 0;
          attached(listener);
          if (flight?.events.length && flight.readers > readers) listener.events(flight.events, null);
        }
      });
    }
    set.add(listener);
    const mine = set;
    return () => {
      queued.get(chat)?.delete(listener);
      mine.delete(listener);
      if (mine.size > 0 || listeners.get(chat) !== mine) return;
      listeners.delete(chat);
      queued.delete(chat);
      activities.delete(chat);
      joining.delete(chat);
      interrupted.delete(chat);
      following.delete(chat);
      refused.delete(chat);
      subscriptionState();
      void road?.unfollow(chat).catch(() => undefined);
    };
  }

  const client: RpeClient = {
    state,
    pageSettings: connector.settings.values,
    subscriptions,
    missing: connector.missing,
    preparing,
    async call(key, params, options = {}) {
      const space = key.indexOf(" ");
      const method = key.slice(0, space);
      const path = pathOf(key.slice(space + 1), params as Readonly<Record<string, string>>, options.query);
      const body = options.body === undefined ? undefined : JSON.stringify(options.body);
      const asked: Asked = { key, method, path };
      if (key === "GET /api/v1/chats/:chat/activity" && options.signal && options.singleAttempt && !path.includes("?")) {
        return readAnswer(await activityPage((params as { chat: string }).chat, path, options.signal), asked) as Answer<typeof key>;
      }
      // A read the page has out already is not asked again: the second asker shares its answer, and reads its own copy of it.
      if (method !== "GET" || body !== undefined || options.signal && !options.surface || options.singleAttempt) return readAnswer(await answered(method, path, body, { signal: options.signal, singleAttempt: options.singleAttempt }), asked) as Answer<typeof key>;
      let out = shared;
      if (options.signal) {
        out = surfaces.get(options.signal) ?? new Map();
        surfaces.set(options.signal, out);
      }
      let reading = out.get(path);
      if (reading === undefined) {
        const mine = answered(method, path, body, { signal: options.signal });
        reading = mine;
        out.set(path, mine);
        const done = (): void => {
          if (out.get(path) === mine) out.delete(path);
        };
        mine.then(done, done);
      }
      return readAnswer(await reading, asked) as Answer<typeof key>;
    },
    lifetime: () => lifetime.signal,
    async rphTransport() {
      const connection = await connect();
      if (closed || connection.road !== road) throw new RpeError(0, "The connection changed.");
      const active = connection.state;
      return {
        road: connection.road,
        ...(active.phase === "direct" && { baseUrl: new URL("/api/v1/rph/chord-ws", active.address).href }),
        getToken: () => connection.credential.token(),
        renew: () => connection.credential.renew(lifetime.signal),
        relay: connection.relay,
      };
    },
    async rawJson<T>(method: string, path: string, body?: unknown, signal?: AbortSignal) {
      if (!path.startsWith("/api/v1/")) throw new Error("Expected an RPE API path.");
      const answer = await answered(method, path, body === undefined ? undefined : JSON.stringify(body), { signal });
      return readAnswer(answer, { key: method + " " + path, method, path }) as T;
    },
    async raw(path, signal) {
      const answer = await answered("GET", path, undefined, { signal });
      if (answer.status >= 400) throw refusalOf(answer);
      return answer.text;
    },
    async rawBytes(path, signal) {
      const answer = await answered("GET", path, undefined, { binary: true, signal });
      if (answer.status >= 400) throw refusalOf(answer);
      return { bytes: answer.bytes ?? new TextEncoder().encode(answer.text), contentType: answer.contentType ?? null };
    },
    follow(chat, listener) {
      if (!listener.suspended) return join(chat, listener);
      let leave: (() => void) | undefined;
      const update = () => {
        const missing = connector.missing.get()?.[0];
        if (missing) {
          leave?.();
          leave = undefined;
          listener.refused(missing.why);
        } else if (!closed) leave ??= join(chat, listener);
      };
      update();
      const stop = connector.missing.subscribe(update);
      return () => { stop(); leave?.(); };
    },
    onReset(listener) {
      resets.add(listener);
      return () => resets.delete(listener);
    },
    connect() {
      if (!closed) void connect().catch(() => undefined);
    },
    reconnect() {
      if (closed) return;
      drop();
      void connect().catch(() => undefined);
    },
    close() {
      closed = true;
      stopWake();
      connector.timers.clearTimeout(again);
      drop();
      listeners.clear();
      resets.clear();
      connector.close();
    },
  };
  const stopWake = onForeground(() => {
    if (closed) return;
    if (state.get().phase === "failed") return client.reconnect();
    if (!road || !current) return;
    void current.then(async connection => {
      if (road === connection.road && !await healthy(connection)) lost(connection, new RpeError(0, "RPE did not answer."));
    }, () => undefined);
  });
  return client;
}

// ---------------------------------------------------------------- the shells' connectors

/** Where the web shell keeps the web UI's token. */
export interface TokenStore {
  get(): string | null;
  set(token: string | null): void;
}

/** Why the web shell asks for its key again, in a sentence. */
export const KEY_LET_GO = "This browser has let go of the key it kept: a key stops when it runs out, or when rpe key web makes a new one. Give the current one.";

/**
 * The web shell's connector: RPE served the page, so the road is direct to the page's own origin, with the
 * web UI's key. When RPE refuses it, RPE's session route says whether the key itself is refused: then it
 * is let go, and there is no other to take its place. A session route that does not answer is RPE not
 * running (a restart, say): that says nothing of the key, so the socket is simply tried again.
 */
export function webConnector(base: string, tokens: TokenStore, deps: RoadDeps, settings: UiSettings = createUiSettings(null)): Connector {
  const credential: Connection["credential"] = {
    token: () => tokens.get() ?? "",
    async renew(signal) {
      const held = tokens.get();
      if (held === null) return false;
      const answer = await deps.fetch(new URL(SESSION_PATH, base).toString(), { method: "GET", headers: { authorization: `Bearer ${held}`, accept: "application/json" } }).catch(() => null);
      if (answer === null || answer.status !== 401) return true;
      signal?.throwIfAborted();
      if (tokens.get() !== held) return tokens.get() !== null;
      tokens.set(null);
      return false;
    },
  };
  return {
    canSwitch: false,
    missing: createStore<readonly MissingPermissionShown[] | null>(null),
    settings,
    timers: deps.timers,
    async connect() {
      if (tokens.get() === null) throw new ConnectFailure({ phase: "signed-out", error: null });
      return { road: directRoad(base, credential, deps, settings.values), credential, state: { phase: "direct", address: base } };
    },
    close: () => undefined,
  };
}

/**
 * The drawer's connector: the extension's start-up facts (a page token, RPE's addresses, its build),
 * then each address tried from the page, and the relay when none answers. The page token is renewed
 * before it runs out, asked for again until it comes when the extension cannot give it, and renewed
 * again when RPE refuses it.
 */
export function extensionConnector(channel: RelayChannel, deps: RoadDeps, settings: UiSettings = createUiSettings(null), shown?: Readable<boolean>): Connector {
  const missing = createStore<readonly MissingPermissionShown[] | null>(null);
  let facts: StartFacts | null = null;
  let timer: unknown = null;
  let closed = false;
  const starting = new Set<() => void>();
  const offPermissions = channel.onPermissions((lacking) => missing.set(lacking));

  async function start(signal?: AbortSignal): Promise<StartFacts> {
    const { promise, resolve, reject } = Promise.withResolvers<StartFacts>();
    const startMs = settings.values.get().startMs;
    const wait = deps.timers.setTimeout(() => reject(new ConnectFailure({ phase: "failed", error: `The extension gave this page no answer within ${Math.round(startMs / 1000)} s.` })), startMs);
    channel.start().then(
      (answer) => {
        deps.timers.clearTimeout(wait);
        if (!signal?.aborted) missing.set(answer.missing);
        if (answer.facts === null) reject(new ConnectFailure({ phase: "failed", error: answer.error ?? "The extension could not reach RPE." }));
        else resolve(answer.facts);
      },
      (error: unknown) => {
        deps.timers.clearTimeout(wait);
        reject(new ConnectFailure({ phase: "failed", error: errorWords(error) }));
      },
    );
    const cancel = () => reject(new DOMException("Stopped", "AbortError"));
    starting.add(cancel);
    signal?.addEventListener("abort", cancel, { once: true });
    let got: StartFacts;
    try { got = await promise; }
    finally {
      starting.delete(cancel);
      signal?.removeEventListener("abort", cancel);
      deps.timers.clearTimeout(wait);
    }
    signal?.throwIfAborted();
    settings.take(got.pageSettings);
    facts = got;
    schedule(got);
    return got;
  }

  /** Renews the token before its life runs out, counted from now, when its facts reached the page: never from a time RPE's clock named. */
  function schedule(got: StartFacts): void {
    const { renewAheadMs, reconnectMs } = settings.values.get();
    const life = got.expiresInMs;
    renewIn(Math.max(0, Math.max(life / 2, life - renewAheadMs)), reconnectMs);
  }

  /** Hears each token renewed ahead of the old one's end: the live socket opens its next one with it before the old one is closed. */
  const renewed = new Set<() => void>();

  /** Asks for a new token in `ms`; one that cannot be had is asked for again after `retryMs`, twice as long each time after, up to `reconnectMaxMs`. */
  function renewIn(ms: number, retryMs: number): void {
    deps.timers.clearTimeout(timer);
    timer = null;
    if (closed) return;
    timer = deps.timers.setTimeout(() => {
      timer = null;
      start().then(
        () => {
          for (const listener of [...renewed]) listener();
        },
        () => {
          // Another renewal may have come in meanwhile and set the next one.
          if (timer === null) renewIn(retryMs, Math.min(retryMs * 2, settings.values.get().reconnectMaxMs));
        },
      );
    }, ms);
  }

  const credential: Connection["credential"] = {
    token: () => facts?.token ?? "",
    renew: (signal) => start(signal).then(() => true),
    onFresh(listener) {
      renewed.add(listener);
      return () => renewed.delete(listener);
    },
  };

  const secure = deps.location?.protocol === "https:" && !["localhost", "127.0.0.1", "[::1]"].includes(deps.location.hostname);
  const candidates = (got: StartFacts) => got.addresses.filter(address => !secure || /^https:\/\//i.test(address));

  async function direct(got: StartFacts, tried: string[], signal?: AbortSignal): Promise<Connection | null> {
    for (const address of candidates(got)) {
      const probe = await probeDirect(address, got.token, deps, settings.values.get().probeMs, signal);
      if (closed || signal?.aborted || facts !== got) break;
      if (probe.ok) return { relay: () => relayRoad(channel), road: directRoad(address, credential, deps, settings.values), credential, state: { phase: "direct", address } };
      tried.push(`${address}: ${probe.why}`);
    }
    return null;
  }

  // One retry after the page finishes loading. A later drawer opening can
  // try again. Coalesce openings and bound their rate by the reconnect waits.
  const watchDirect: NonNullable<Connection["watchDirect"]> = offer => {
    const controller = new AbortController();
    const { signal } = controller;
    const { timers } = deps;
    const { reconnectMs, reconnectMaxMs, probeMs } = settings.values.get();
    let delay = Math.min(reconnectMaxMs, Math.max(reconnectMs, probeMs));
    let due = timers.now() + delay;
    let pending: unknown = null;
    let probing = false;
    const retry = async () => {
      pending = null;
      if (closed || signal.aborted || globalThis.document?.hidden || !facts) return;
      probing = true;
      try {
        const next = await direct(facts, [], signal);
        if (next) await offer(next, signal);
      } finally {
        probing = false;
        delay = Math.min(reconnectMaxMs, delay * 2);
        due = timers.now() + delay;
      }
    };
    const schedule = (wait: number) => {
      if (pending === null && !probing && !signal.aborted) pending = timers.setTimeout(() => void retry(), wait);
    };
    let ready = false;
    const loaded = () => {
      ready = true;
      schedule(delay);
    };
    const unload = deps.afterLoad?.(loaded);
    if (!deps.afterLoad) loaded();
    const stopWake = onForeground(() => {
      if (!ready || probing || signal.aborted) return;
      timers.clearTimeout(pending);
      pending = null;
      schedule(0);
    });
    const unwatch = shown?.subscribe(visible => { if (ready && visible) schedule(Math.max(0, due - timers.now())); });
    return () => {
      controller.abort();
      unload?.();
      stopWake();
      unwatch?.();
      timers.clearTimeout(pending);
    };
  };

  return {
    canSwitch: true,
    missing,
    settings,
    timers: deps.timers,
    async connect() {
      const got = await start();
      const tried: string[] = [];
      const next = await direct(got, tried);
      if (next) return next;
      const why = tried.length === 0 ? "RPE gave no address this page could try directly." : `This page could not reach RPE directly (${tried.join("; ")}).`;
      return { relay: () => relayRoad(channel), road: relayRoad(channel), credential, state: { phase: "relay", why }, ...(tried.length ? { watchDirect } : {}) };
    },
    close() {
      closed = true;
      deps.timers.clearTimeout(timer);
      timer = null;
      for (const cancel of starting) cancel();
      offPermissions();
    },
  };
}
