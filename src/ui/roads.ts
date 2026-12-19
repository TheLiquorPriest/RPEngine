// The two roads a page has to RPE (plan §4.3). Direct: HTTP and a socket straight to RPE, which streams
// and is fastest. Relay: through the light extension, one request and one whole answer at a time (Spindle's
// proxy), and the live updates RPE sends this page on a socket into Lumiverse kept for nothing else,
// coalesced on the way. Both have one shape, so no page knows which carries it; the client picks one
// (client.ts) and the page says which.

import type { Clock } from "rp-harness/contracts";
import { type ApiRoutes, type LiveBatch, type LiveEvent, LIVE_PATH, LIVE_PROTOCOL, LIVE_TOKEN_ENDED, type MissingPermissionShown, TOKEN_PROTOCOL_PREFIX } from "../shared/api";
import { isRecord } from "../shared/json";
import { KEY_ID_LENGTH, newNonce, PROOF_PATH, proofOf, sha256Hex } from "../shared/page-proof";
import type { PageSettings } from "../shared/page-settings";
import type { Readable } from "./store";
import { errorWords } from "./words";

/** A route's path as the route table writes it: named by its key, so a route renamed or removed fails the build here. */
function pathOfRoute(key: keyof ApiRoutes & string): string {
  return key.slice(key.indexOf(" ") + 1);
}

/** Where RPE says that it answers, and where it says whose the page's credential is. */
export const STATUS_PATH = pathOfRoute("GET /api/v1/status");
export const SESSION_PATH = pathOfRoute("GET /api/v1/status/session");

/** What a road hands on from RPE's live hub: a chat's events, a loss the page must read past, RPE's refusal (or why the live updates stopped), or the end of the credential the page holds, with none to take its place. */
export type LiveUpdate =
  | ({ type: "events" } & LiveBatch)
  /** Updates were lost that no batch names: for one chat after its socket came back, or for every chat followed. */
  | { type: "reset"; chat?: string }
  | { type: "suspended"; chat: string }
  | { type: "refused"; message: string }
  | { type: "ended" };

// CORE §7. A suspended browser can send several resume notifications together.
export const RESUME_MS = 2500;
export function onForeground(wake: () => void) {
  const doc = globalThis.document;
  const win = globalThis.window;
  const events = ["pageshow", "focus", "online"];
  let last = -Infinity;
  const update = (event: Event) => {
    if (doc?.hidden) { last = -Infinity; return; }
    const at = Date.now();
    if (at - last < RESUME_MS && event.type !== "online") return;
    last = at;
    wake();
  };
  doc?.addEventListener?.("visibilitychange", update);
  for (const name of events) win?.addEventListener?.(name, update);
  return () => {
    doc?.removeEventListener?.("visibilitychange", update);
    for (const name of events) win?.removeEventListener?.(name, update);
  };
}

/** One answer, its body as text (or raw bytes for binary reads). */
export interface RoadAnswer {
  status: number;
  text: string;
  bytes?: Uint8Array;
  contentType?: string;
}

export interface Road {
  readonly kind: "direct" | "relay";
  /** A request under RPE's API, with the page's credential. Rejects when RPE was not reached at all. */
  request(method: string, path: string, body: string | undefined, token: string, options?: { binary?: boolean; signal?: AbortSignal }): Promise<RoadAnswer>;
  /** Follows a chat's live events; resolves once RPE follows it for this page, rejects with RPE's words. */
  follow(chat: string): Promise<void>;
  unfollow(chat: string): Promise<void>;
  onLive(listener: (update: LiveUpdate) => void): () => void;
  close(): void;
}

// ---------------------------------------------------------------- what the roads are made of

/** A request as a road sends it; the browser's `fetch` takes it as it is. */
export interface FetchInit {
  method: string;
  headers: Record<string, string>;
  body?: string;
  signal?: AbortSignal;
  redirect?: "error";
}
export type Fetcher = (url: string, init: FetchInit) => Promise<{ status: number; text(): Promise<string>; arrayBuffer?: () => Promise<ArrayBuffer>; headers?: { get(name: string): string | null } }>;

export interface SocketHandlers {
  open(): void;
  message(text: string): void;
  /** The socket closed, or never opened; with its close code where the browser gives one. */
  close(code?: number): void;
}
export interface SocketHandle {
  send(text: string): void;
  close(): void;
}
/** Opens a socket that offers `protocols`; may throw when the browser refuses it outright. */
export type SocketOpener = (url: string, protocols: string[], handlers: SocketHandlers) => SocketHandle;

export interface Timers extends Clock {
  setTimeout(run: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface RoadDeps {
  fetch: Fetcher;
  openSocket: SocketOpener;
  timers: Timers;
  location?: Pick<Location, "protocol" | "hostname">;
  afterLoad?(run: () => void): () => void;
}

/** What proves the page to RPE, and how to get another after RPE refused it. */
export interface Credential {
  token(): string;
  /** A fresh credential; false when there is none to get. Rejects, in the words of whoever gives it, when one could not be had. */
  renew(): Promise<boolean>;
  /** Hears each new token had before the one held runs out, where the credential is renewed so; the listener is let go by what it returns. */
  onFresh?(listener: () => void): () => void;
}

/** What a road reads of the page's settings, each time it needs it: how long the page waits before it tries again (the live socket after it closed, a page token that could not be had; the wait doubles each time, up to `reconnectMaxMs`). */
export type SocketSettings = Readable<Pick<PageSettings, "reconnectMs" | "reconnectMaxMs">>;

/** The browser's own fetch, socket and timers. */
export function browserDeps(): RoadDeps {
  return {
    location: globalThis.location,
    afterLoad(run) {
      if (document.readyState === "complete") run();
      else window.addEventListener("load", run, { once: true });
      return () => window.removeEventListener("load", run);
    },
    fetch: (url, init) => fetch(url, { ...init, cache: "no-store" }),
    openSocket(url, protocols, handlers) {
      const socket = new WebSocket(url, protocols);
      socket.onopen = () => handlers.open();
      socket.onmessage = (event) => {
        if (typeof event.data === "string") handlers.message(event.data);
      };
      socket.onclose = (event) => handlers.close(event.code);
      return { send: (text) => socket.send(text), close: () => socket.close() };
    },
    timers: { now: () => Date.now(), setTimeout: (run, ms) => setTimeout(run, ms), clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>) },
  };
}

function headersFor(token: string, body: string | undefined): Record<string, string> {
  return { authorization: `Bearer ${token}`, accept: "application/json", ...(body === undefined ? {} : { "content-type": "application/json" }) };
}

/** The live socket's address on RPE at `base`. */
export function socketUrl(base: string): string {
  const url = new URL(LIVE_PATH, base);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  return url.toString();
}

function readEvent(value: unknown): LiveEvent | null {
  if (!isRecord(value) || typeof value.chat !== "string" || typeof value.seq !== "number" || typeof value.kind !== "string" || typeof value.at !== "number" || !("data" in value)) return null;
  return value as unknown as LiveEvent;
}

/** A batch of the live hub's (`{chat, events, missed?}`), as the socket sends it and the relay carries it; null for anything else. */
export function readBatch(value: unknown): LiveBatch | null {
  if (!isRecord(value) || typeof value.chat !== "string" || !Array.isArray(value.events)) return null;
  const events: LiveEvent[] = [];
  for (const item of value.events) {
    const event = readEvent(item);
    if (event === null) return null;
    events.push(event);
  }
  const missed = value.missed;
  if (missed !== undefined && !(isRecord(missed) && typeof missed.from === "number" && typeof missed.to === "number")) return null;
  return { chat: value.chat, events, ...(missed === undefined ? {} : { missed: { from: missed.from as number, to: missed.to as number } }) };
}

// ---------------------------------------------------------------- direct

/** Whether a page reached RPE at an address itself, and if not, why not, in words the page shows. */
export type Probe = { ok: true } | { ok: false; why: string };

/**
 * Whether this page can reach RPE at `base` itself: the public status route, with no credential; then,
 * only once something there answers as RPE, the proof route, which shows that what answers holds the
 * table RPE's page tokens are kept in (`src/shared/page-proof.ts`: a nonce of the page's own, answered
 * with its hash keyed by the token's); and only once that holds, the live socket, which offers the
 * page's token. The token goes to no address that has not proved it is RPE. Browsers differ on a page
 * served over HTTPS calling a loopback address, and some let the HTTP call through and not the socket,
 * so both are tried.
 */
export async function probeDirect(base: string, token: string, deps: RoadDeps, timeoutMs: number, cancel?: AbortSignal): Promise<Probe> {
  const seconds = `${Math.round(timeoutMs / 100) / 10} s`;
  let hash: string;
  try {
    hash = await sha256Hex(token);
  } catch (error) {
    return { ok: false, why: `this page cannot tell that it is RPE that answers there (${errorWords(error)})` };
  }
  const nonce = newNonce();
  const controller = new AbortController();
  const timer = deps.timers.setTimeout(() => controller.abort(), timeoutMs);
  const signal = cancel ? AbortSignal.any([controller.signal, cancel]) : controller.signal;
  const ask = (path: string) => deps.fetch(new URL(path, base).toString(), { method: "GET", headers: { accept: "application/json" }, signal });
  const jsonOf = async (answer: { text(): Promise<string> }): Promise<unknown> => {
    try {
      return JSON.parse(await answer.text());
    } catch {
      return null;
    }
  };
  try {
    const answer = await ask(STATUS_PATH);
    if (answer.status !== 200) return { ok: false, why: `it answered ${answer.status}` };
    const body = await jsonOf(answer);
    if (!isRecord(body) || body.name !== "rpe") return { ok: false, why: "something other than RPE answered there" };
    const proof = await ask(`${PROOF_PATH}?${new URLSearchParams({ id: hash.slice(0, KEY_ID_LENGTH), nonce })}`);
    const proved = proof.status === 200 ? await jsonOf(proof) : null;
    if (!isRecord(proved) || proved.proof !== (await proofOf(hash, nonce))) return { ok: false, why: "what answered there did not prove that it is RPE" };
  } catch (error) {
    return { ok: false, why: controller.signal.aborted ? `no answer within ${seconds}` : `the browser did not let this page call it (${errorWords(error)})` };
  } finally {
    deps.timers.clearTimeout(timer);
  }
  if (cancel?.aborted) return { ok: false, why: "the page stopped trying this address" };
  const { promise, resolve } = Promise.withResolvers<Probe>();
  let handle: SocketHandle | null = null;
  let done = false;
  const finish = (result: Probe): void => {
    if (done) return;
    done = true;
    cancel?.removeEventListener("abort", stop);
    deps.timers.clearTimeout(wait);
    handle?.close();
    resolve(result);
  };
  const wait = deps.timers.setTimeout(() => finish({ ok: false, why: `its live socket did not open within ${seconds}` }), timeoutMs);
  const stop = () => finish({ ok: false, why: "the page stopped trying this address" });
  cancel?.addEventListener("abort", stop);
  try {
    handle = deps.openSocket(socketUrl(base), [LIVE_PROTOCOL, `${TOKEN_PROTOCOL_PREFIX}${token}`], {
      open: () => finish({ ok: true }),
      message: () => undefined,
      close: () => finish({ ok: false, why: "the browser did not let this page open its live socket" }),
    });
    if (done) handle.close();
  } catch (error) {
    finish({ ok: false, why: `the browser did not let this page open its live socket (${errorWords(error)})` });
  }
  return await promise;
}

/**
 * The direct road to RPE at `base`. Requests go by HTTP; the live socket opens with the first chat
 * followed, follows every chat again when it comes back after closing, and tells the page that each of
 * those chats lost what came while it was away. A socket that closed without ever opening may have
 * offered a token that ran out, so a fresh one is asked for before the next try; when none can be had,
 * the page is told why, so its live view does not stop unsaid. RPE closes a socket when the credential it
 * opened with ends, so when the credential is renewed while a socket is open, the next socket opens with
 * the new one and takes over before the old one ends (`handOver`): nothing published between is lost.
 */
export function directRoad(base: string, credential: Credential, deps: RoadDeps, settings: SocketSettings): Road {
  const url = socketUrl(base);
  const listeners = new Set<(update: LiveUpdate) => void>();
  const followed = new Set<string>();
  /** Chats RPE follows on the socket in use. */
  const confirmed = new Set<string>();
  /** Chats that were followed when the socket closed: each is told of its loss once followed again. */
  const lost = new Set<string>();
  /** By chat, the number of the last event handed on: two sockets overlap while one hands over to the next, and an event is handed on once. */
  const last = new Map<string, number>();
  const waiting = new Map<string, { resolve(): void; reject(error: Error): void }[]>();
  /** The socket in use. Each socket's handlers hold the record they belong to, so one let go is not heard. */
  let socket: LiveSocket | null = null;
  /**
   * The socket opened with a renewed credential while `socket` still holds. A chat is handed over to it once the socket in use has
   * given all that was published up to where the new one's following began (`from`); what the new one gives of a chat before that
   * is held. Once every chat is handed over it is the socket in use, and the old one is closed.
   */
  let next: NextSocket | null = null;
  let retry: unknown = null;
  /** A fresh credential is being asked for: the socket is tried again once it is in. */
  let renewing = false;
  let delay = settings.get().reconnectMs;
  let closed = false;

  const emit = (update: LiveUpdate): void => {
    for (const listener of [...listeners]) listener(update);
  };
  const settle = (chat: string, error?: Error): void => {
    const list = waiting.get(chat) ?? [];
    waiting.delete(chat);
    for (const w of list) {
      if (error === undefined) w.resolve();
      else w.reject(error);
    }
  };
  const sendOn = (on: LiveSocket | null, message: { op: "follow" | "unfollow"; chat: string }): void => {
    if (on?.open === true) on.handle?.send(JSON.stringify(message));
  };
  /** Hands on a batch's events past the last handed on of its chat. */
  const pass = (batch: LiveBatch): void => {
    const after = last.get(batch.chat) ?? Number.NEGATIVE_INFINITY;
    const events = batch.events.filter((e) => e.seq > after);
    const top = events.at(-1);
    if (top !== undefined) last.set(batch.chat, top.seq);
    if (events.length > 0 || batch.missed !== undefined) emit({ type: "events", ...batch, events });
  };
  const caughtUp = (chat: string, from: number | undefined): boolean => from !== undefined && (last.get(chat) ?? Number.NEGATIVE_INFINITY) >= from;

  function receive(from: LiveSocket, text: string): void {
    const fresh = next !== null && from === next ? next : null;
    if (from !== socket && fresh === null) return;
    let message: unknown;
    try {
      message = JSON.parse(text);
    } catch {
      return;
    }
    if (!isRecord(message)) return;
    if (message.type === "following" && typeof message.chat === "string") {
      const chat = message.chat;
      if (!followed.has(chat)) return;
      const seq = typeof message.seq === "number" ? message.seq : null;
      if (fresh !== null) {
        fresh.from.set(chat, seq ?? Number.POSITIVE_INFINITY);
        handOff(fresh);
        return;
      }
      confirmed.add(chat);
      if (seq !== null) last.set(chat, seq);
      settle(chat);
      if (lost.delete(chat)) emit({ type: "reset", chat });
      return;
    }
    if (message.type === "events") {
      const batch = readBatch(message);
      if (batch === null || !followed.has(batch.chat)) return;
      if (fresh === null) {
        pass(batch);
        if (next !== null) handOff(next);
      } else if (caughtUp(batch.chat, fresh.from.get(batch.chat)) && !fresh.held.has(batch.chat)) pass(batch);
      else fresh.held.set(batch.chat, [...(fresh.held.get(batch.chat) ?? []), batch]);
      return;
    }
    if (message.type === "refused") {
      const said = typeof message.message === "string" ? message.message : "RPE refused the live socket's message.";
      for (const chat of [...waiting.keys()]) settle(chat, new Error(said));
      emit({ type: "refused", message: said });
    }
  }

  /** Hands on what the next socket held of each chat the socket in use has caught up on; once every chat has, the next socket takes over. */
  function handOff(fresh: NextSocket): void {
    for (const [chat, batches] of fresh.held) {
      if (!caughtUp(chat, fresh.from.get(chat))) continue;
      fresh.held.delete(chat);
      for (const batch of batches) pass(batch);
    }
    if ([...followed].every((chat) => caughtUp(chat, fresh.from.get(chat)))) promote(fresh);
  }

  /** The next socket becomes the one in use, and the old one is closed. A chat the old one had not caught up on is told it lost what came between; one the next socket does not follow yet is followed on it, as after any reconnect. */
  function promote(fresh: NextSocket): void {
    const old = socket;
    socket = fresh;
    next = null;
    delay = settings.get().reconnectMs;
    confirmed.clear();
    for (const chat of followed) {
      const from = fresh.from.get(chat);
      if (from === undefined) {
        lost.add(chat);
        emit({ type: "suspended", chat });
        continue;
      }
      confirmed.add(chat);
      settle(chat);
      if (!caughtUp(chat, from)) {
        emit({ type: "reset", chat });
        last.set(chat, from);
      }
      for (const batch of fresh.held.get(chat) ?? []) pass(batch);
    }
    old?.handle?.close();
  }

  /** The credential was renewed while the socket in use holds: the next socket opens with the new one, and follows every chat. */
  function handOver(): void {
    if (closed || socket?.open !== true || next !== null || renewing || followed.size === 0) return;
    const fresh: NextSocket = { handle: null, open: false, from: new Map(), held: new Map() };
    next = fresh;
    try {
      fresh.handle = deps.openSocket(url, [LIVE_PROTOCOL, `${TOKEN_PROTOCOL_PREFIX}${credential.token()}`], {
        open: () => {
          if (next !== fresh) return;
          fresh.open = true;
          for (const chat of followed) sendOn(fresh, { op: "follow", chat });
        },
        message: (text) => receive(fresh, text),
        close: (code) => {
          // Before takeover the old socket stays in use. After it, this socket can itself be replaced.
          if (next === fresh) next = null;
          else closedUnder(fresh, code);
        },
      });
    } catch {
      next = null;
    }
  }
  const offFresh = credential.onFresh?.(handOver);
  let resume: unknown;
  const stopWake = onForeground(() => {
    if (closed || !followed.size) return;
    deps.timers.clearTimeout(retry);
    retry = null;
    if (!socket) connect();
    else handOver();
    // If a frozen socket stopped before the replacement's acknowledged
    // sequence, promote the replacement and report only actual gaps.
    const fresh = next;
    const prior = socket;
    deps.timers.clearTimeout(resume);
    resume = deps.timers.setTimeout(() => {
      if (closed || globalThis.document?.hidden) return;
      if (fresh && next === fresh) {
        if (fresh.open) promote(fresh);
        else { next = null; fresh.handle?.close(); }
      } else if (prior && prior === socket && !prior.open) {
        closedUnder(prior);
        prior.handle?.close();
      }
    }, RESUME_MS);
  });

  /** The next try at the socket, after a wait that doubles each time, up to `reconnectMaxMs`. */
  function later(): void {
    if (closed || globalThis.document?.hidden || followed.size === 0 || retry !== null || renewing) return;
    retry = deps.timers.setTimeout(() => {
      retry = null;
      if (!globalThis.document?.hidden) connect();
    }, delay);
    delay = Math.min(delay * 2, settings.get().reconnectMaxMs);
  }

  function closedUnder(from: LiveSocket | null, code?: number): void {
    if (from !== socket) return;
    const opened = socket?.open === true;
    // The next socket is open: it takes over now, and tells each chat it had not caught up on of its loss.
    if (next?.open === true && !closed) {
      promote(next);
      return;
    }
    if (next !== null) {
      const fresh = next;
      next = null;
      fresh.handle?.close();
    }
    socket = null;
    for (const chat of confirmed) {
      lost.add(chat);
      if (!closed) emit({ type: "suspended", chat });
    }
    confirmed.clear();
    if (closed || followed.size === 0) return;
    // RPE closes an open socket with its own code when the credential it opened with runs out or is replaced.
    if (opened && code !== LIVE_TOKEN_ENDED) {
      later();
      return;
    }
    renewing = true;
    void credential
      .renew()
      .then(
        (fresh) => {
          // None to be had: the page is told, and does not try the same credential again.
          if (!fresh && !closed) emit({ type: "ended" });
        },
        (error: unknown) => {
          if (!closed) emit({ type: "refused", message: `RPE's live updates stopped, and no new page token could be had: ${errorWords(error)}` });
        },
      )
      .finally(() => {
        renewing = false;
        later();
      });
  }

  function connect(): void {
    if (closed || socket !== null || retry !== null || renewing) return;
    const mine: LiveSocket = { handle: null, open: false };
    socket = mine;
    try {
      mine.handle = deps.openSocket(url, [LIVE_PROTOCOL, `${TOKEN_PROTOCOL_PREFIX}${credential.token()}`], {
        open: () => {
          if (socket !== mine) return;
          mine.open = true;
          delay = settings.get().reconnectMs;
          for (const chat of followed) sendOn(mine, { op: "follow", chat });
        },
        message: (text) => receive(mine, text),
        close: (code) => closedUnder(mine, code),
      });
    } catch {
      closedUnder(mine);
    }
  }

  return {
    kind: "direct",
    async request(method, path, body, token, options) {
      const headers = options?.binary === true ? { authorization: `Bearer ${token}` } : headersFor(token, body);
      const answer = await deps.fetch(new URL(path, base).toString(), { method, headers, ...(method === "GET" ? options?.signal && { signal: options.signal } : { redirect: "error" }), ...(body === undefined ? {} : { body }) });
      if (options?.binary === true && typeof answer.arrayBuffer === "function") {
        const bytes = new Uint8Array(await answer.arrayBuffer());
        const contentType = answer.headers?.get?.("content-type") ?? undefined;
        const text = answer.status >= 400 ? new TextDecoder().decode(bytes) : "";
        return { status: answer.status, text, bytes, ...(contentType === undefined ? {} : { contentType }) };
      }
      const text = await answer.text();
      if (options?.binary === true) {
        return { status: answer.status, text, bytes: new TextEncoder().encode(text) };
      }
      return { status: answer.status, text };
    },
    follow(chat) {
      if (closed) return Promise.reject(new Error("The page closed."));
      if (confirmed.has(chat)) return Promise.resolve();
      const { promise, resolve, reject } = Promise.withResolvers<void>();
      waiting.set(chat, [...(waiting.get(chat) ?? []), { resolve, reject }]);
      if (!followed.has(chat)) {
        followed.add(chat);
        if (socket === null) connect();
        else sendOn(socket, { op: "follow", chat });
        sendOn(next, { op: "follow", chat });
      }
      return promise;
    },
    async unfollow(chat) {
      followed.delete(chat);
      confirmed.delete(chat);
      lost.delete(chat);
      last.delete(chat);
      settle(chat, new Error("The page stopped following this chat."));
      sendOn(socket, { op: "unfollow", chat });
      sendOn(next, { op: "unfollow", chat });
      if (next !== null) handOff(next);
    },
    onLive(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    close() {
      closed = true;
      offFresh?.();
      stopWake();
      deps.timers.clearTimeout(resume);
      deps.timers.clearTimeout(retry);
      retry = null;
      for (const chat of [...waiting.keys()]) settle(chat, new Error("The page closed."));
      socket?.handle?.close();
      socket = null;
      next?.handle?.close();
      next = null;
      listeners.clear();
    },
  };
}

/** A live socket, and whether it opened. */
interface LiveSocket {
  handle: SocketHandle | null;
  open: boolean;
}

/** The socket opened with a renewed credential: where its following of each chat began, and what it gave of a chat before that chat was handed over to it. */
interface NextSocket extends LiveSocket {
  from: Map<string, number>;
  held: Map<string, LiveBatch[]>;
}

// ---------------------------------------------------------------- relay

/** What the extension hands a page when it starts: a short-lived page token, how long it still works, RPE's addresses best first, RPE's build. */
export interface StartFacts {
  token: string;
  /**
   * How long the token still works, in milliseconds, as RPE answered. The page counts it from when the
   * facts reach it, on its own clock: the browser's clock and RPE's need not agree.
   */
  expiresInMs: number;
  addresses: string[];
  build: string;
  /** The page's own settings group as RPE holds it, keyed by each setting's key (`src/shared/page-settings.ts`); the page checks each value and takes the default for one it cannot read. */
  pageSettings: Readonly<Record<string, number>>;
}

export interface StartAnswer {
  facts: StartFacts | null;
  /** Why there are no facts, in words the page shows. */
  error?: string;
  missing: MissingPermissionShown[];
}

/**
 * The page's end of the extension's pipe, as the extension's loader hands it over (`src/ext/page.ts`):
 * start-up facts, one request and one whole answer, follows, and the lists of live updates RPE sends this
 * page, in order (`reset`: some were lost on the way).
 */
export interface RelayChannel {
  start(): Promise<StartAnswer>;
  request(request: { method: string; path: string; headers?: Record<string, string>; body?: string; binary?: boolean }): Promise<{ status: number; headers: Record<string, string>; body: string; encoding?: "base64" }>;
  follow(chat: string): Promise<void>;
  unfollow(chat: string): Promise<void>;
  onUpdates(handler: (updates: unknown[], reset: boolean) => void): () => void;
  onPermissions(handler: (missing: MissingPermissionShown[]) => void): () => void;
  /** Asks the extension to close Lumiverse's drawer (the one call the host has for it is the backend's); false when it did not, or did not say within the road's wait. */
  closeDrawer(): Promise<boolean>;
}

/** The relay road over the extension's pipe. The pipe itself is the loader's: closing the road leaves it running. */
export function relayRoad(channel: RelayChannel): Road {
  const listeners = new Set<(update: LiveUpdate) => void>();
  const followed = new Set<string>();
  const emit = (update: LiveUpdate): void => {
    for (const listener of [...listeners]) listener(update);
  };
  const off = channel.onUpdates((updates, reset) => {
    if (reset) emit({ type: "reset" });
    for (const update of updates) {
      const batch = readBatch(update);
      if (batch !== null && followed.has(batch.chat)) emit({ type: "events", ...batch });
    }
  });
  return {
    kind: "relay",
    async request(method, path, body, token, options) {
      const headers = options?.binary === true ? { authorization: `Bearer ${token}` } : headersFor(token, body);
      const answer = await channel.request({ method, path, headers, ...(body === undefined ? {} : { body }), ...(options?.binary === true ? { binary: true } : {}) });
      if (options?.binary === true) {
        let bytes: Uint8Array;
        if (answer.encoding === "base64") {
          const bin = atob(answer.body);
          bytes = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        } else {
          bytes = new TextEncoder().encode(answer.body);
        }
        const contentType = answer.headers["content-type"] ?? answer.headers["Content-Type"];
        const text = answer.status >= 400 ? new TextDecoder().decode(bytes) : "";
        return { status: answer.status, text, bytes, ...(contentType === undefined ? {} : { contentType }) };
      }
      return { status: answer.status, text: answer.body };
    },
    async follow(chat) {
      followed.add(chat);
      await channel.follow(chat);
    },
    async unfollow(chat) {
      followed.delete(chat);
      await channel.unfollow(chat);
    },
    onLive(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    close() {
      off();
      for (const chat of followed) void channel.unfollow(chat).catch(() => undefined);
      followed.clear();
      listeners.clear();
    },
  };
}
