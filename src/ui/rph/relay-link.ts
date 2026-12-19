// Dual-mode Chord transport for RPE Web App and Lumiverse Drawer (PLAN §1.3, 1.md W1).
// Direct mode opens authenticated /api/v1/rph/chord-ws WebSocket with subprotocols ["rpe.chord", "rpe.token.<key>"].
// Via-Lumiverse Relay mode tunnels Chord binary frames over POST /api/v1/rph/chord + Relay LiveHub push
// so 100% of rp-harness/client and rp-harness/ui works identically without direct loopback reachability.
import { connectRphDaemon, type CatalogClient, type Link, type RphConnectOptions } from "rp-harness/client";
import { type LiveUpdate, type Road, onForeground, RESUME_MS } from "../roads";

const PART = 180 * 1024;
const CHORD_PROTOCOL = "rpe.chord";
const TOKEN_PROTOCOL_PREFIX = "rpe.token.";
const CHORD_RELAY_PATH = "/api/v1/rph/chord";
const CHORD_LIVE_PREFIX = "rph-chord:";

class RelayRefused extends Error {
  constructor(readonly status: number, op: string, detail: string) {
    super(`Relay Chord ${op} failed (${status}): ${detail}`);
  }
}

/** HTTP/LAN-safe random link ID. */
function randomLinkId(): string {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  let hex = "";
  for (const b of bytes) hex += b.toString(16).padStart(2, "0");
  return hex;
}

function encodeBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]!);
  return btoa(bin);
}

function decodeBase64(text: string): Uint8Array {
  const bin = atob(text);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/**
 * Wraps RPE's Via-Lumiverse `Road` (`relayRoad`) into a standard Chord `Link` for `connectRphDaemon({ openLink })`.
 * Subscribes to `rph-chord:<linkId>` before calling `POST /api/v1/rph/chord { op: "open" }` so no early frames drop.
 */
export async function createRelayChordLink(
  road: Pick<Road, "request" | "follow" | "unfollow" | "onLive">,
  getToken: () => string,
  linkId: string = randomLinkId(),
  renew?: () => Promise<boolean>,
  dispose?: () => void,
  signal?: AbortSignal,
): Promise<Link> {
  const channel = `${CHORD_LIVE_PREFIX}${linkId}`;
  const messageListeners = new Set<(bytes: Uint8Array) => void>();
  const closeListeners = new Set<() => void>();
  let buffered: Uint8Array[] = [];
  let closed = false;
  let sendChain: Promise<void> = Promise.resolve();

  let ackChain = Promise.resolve();
  let received = 0, total = 0;
  const pieces: string[] = [];
  let refreshing: Promise<boolean> | undefined;
  async function post(op: "open" | "send" | "close", frame?: string) {
    const body = JSON.stringify({ op, linkId, frame });
    const token = getToken();
    const ask = (value: string) => road.request("POST", CHORD_RELAY_PATH, body, value);
    let res = await ask(token);
    // Only a definitive auth refusal permits resending these bytes.
    if (res.status === 401 && renew && (!closed || op === "close")) {
      if (token !== getToken() || await (refreshing ??= renew().finally(() => refreshing = undefined))) {
        res = await ask(getToken());
      }
    }
    if (res.status < 200 || res.status >= 300) throw new RelayRefused(res.status, op, res.text);
  }
  // Acknowledgements have sequence numbers. Payload frames do not. Retry a
  // refusal, but never replay a command whose delivery is ambiguous.
  const waits = new Set<() => void>();
  function pause() {
    return new Promise<void>(resolve => {
      if (closed) return resolve();
      const finish = () => {
        clearTimeout(timer);
        stop();
        waits.delete(finish);
        resolve();
      };
      waits.add(finish);
      const stop = onForeground(finish);
      const timer = setTimeout(() => { if (!globalThis.document?.hidden) finish(); }, RESUME_MS);
    });
  }
  async function send(frame: string) {
    if (globalThis.document?.hidden) await pause();
    if (closed) return;
    try {
      await post("send", frame);
    } catch (error) {
      if (closed) return;
      await pause();
      if (closed) return;
      if (frame.startsWith(":ack:") || error instanceof RelayRefused && error.status === 429) {
        await post("send", frame);
      } else throw error;
    }
  }
  const cancel = () => teardown(true);
  const teardown = (notifyServer: boolean): void => {
    if (closed) return;
    closed = true;
    for (const finish of waits) finish();
    signal?.removeEventListener("abort", cancel);
    offLive();
    void road.unfollow(channel).catch(() => undefined);
    if (notifyServer) void post("close").catch(() => undefined);
    dispose?.();
    pieces.length = 0;
    for (const fn of [...closeListeners]) fn();
    closeListeners.clear();
    messageListeners.clear();
    buffered = [];
  };

  const offLive = road.onLive((update: LiveUpdate) => {
    if (closed) return;
    if (update.type === "reset" && (update.chat === undefined || update.chat === channel)
      || update.type === "events" && update.chat === channel && update.missed
      || update.type === "suspended" && update.chat === channel) {
      teardown(true);
      return;
    }
    if (update.type !== "events" || update.chat !== channel) return;
    for (const event of update.events) {
      if (String(event.kind) !== "rph.chord") continue;
      const data = event.data as { linkId?: unknown; frame?: unknown; closed?: unknown } | undefined;
      if (data?.linkId !== linkId) continue;
      if (data.closed === true) {
        teardown(false);
        return;
      }
      if (typeof data.frame === "string") {
        const part = /^:(\d+):(\d+):(\d+):([A-Za-z0-9+/=]*)$/.exec(data.frame);
        const seq = Number(part?.[1]), index = Number(part?.[2]), count = Number(part?.[3]), piece = part?.[4];
        if (piece === undefined || seq !== ++received || index !== pieces.length || !Number.isSafeInteger(count) ||
            count <= index || (index && total !== count) || piece.length > PART || (index + 1 < count && piece.length !== PART)) {
          return teardown(true);
        }
        total = count;
        pieces.push(piece);
        ackChain = ackChain.then(() => closed ? undefined : send(":ack:" + seq)).catch(cancel);
        if (index + 1 < count) continue;
        let bytes: Uint8Array;
        try { bytes = decodeBase64(pieces.join("")); }
        catch { return teardown(true); }
        pieces.length = 0;
        if (messageListeners.size === 0) {
          buffered.push(bytes);
        } else {
          for (const fn of [...messageListeners]) fn(bytes);
        }
      }
    }
  });

  try {
    signal?.throwIfAborted();
    signal?.addEventListener("abort", cancel, { once: true });
    await road.follow(channel);
    if (closed) throw Error("Chord link closed.");
    await post("open");
    if (closed) await post("close");
  } catch (error) {
    teardown(true);
    throw error;
  }

  return {
    send(bytes) {
      if (closed) return;
      const frame = encodeBase64(bytes);
      sendChain = sendChain.then(async () => {
        const count = Math.max(1, Math.ceil(frame.length / PART));
        for (let i = 0; !closed && i < count; i++) {
          await send(`:${i}:${count}:${frame.slice(i * PART, (i + 1) * PART)}`);
        }
      }).catch(cancel);
    },
    onMessage(listener) {
      messageListeners.add(listener);
      if (buffered.length > 0) {
        const pending = buffered;
        buffered = [];
        queueMicrotask(() => {
          if (closed || !messageListeners.has(listener)) return;
          for (const frame of pending) listener(frame);
        });
      }
      return () => { messageListeners.delete(listener); };
    },
    close() {
      teardown(true);
    },
    onClose(listener) {
      if (closed) {
        listener();
        return () => {};
      }
      closeListeners.add(listener);
      return () => { closeListeners.delete(listener); };
    },
  };
}

export interface ConnectRpeDaemonOptions extends Omit<RphConnectOptions, "url" | "openLink" | "subprotocols"> {
  road: Pick<Road, "kind" | "request" | "follow" | "unfollow" | "onLive">;
  baseUrl?: string;
  getToken: () => string;
  renew?: () => Promise<boolean>;
  relay?: () => Road;
  onLink?: (close: () => void) => void;
  onRoad?: (kind: Road["kind"]) => void;
}

/** HTTP reachability alone says nothing about a proxy's WebSocket upgrades. */
export async function connectRpeDaemon(options: ConnectRpeDaemonOptions): Promise<CatalogClient> {
  const { road, baseUrl, getToken, renew, relay, onRoad, onLink, ...rest } = options;
  if (road.kind === "direct" && baseUrl) {
    const attempt = new AbortController();
    const signal = rest.signal ? AbortSignal.any([rest.signal, attempt.signal]) : attempt.signal;
    const failed = Promise.withResolvers<never>();
    let ready = false;
    const fail = () => {
      if (ready) return;
      failed.reject(Error("Direct Chord handshake interrupted."));
      attempt.abort();
    };
    const timer = setTimeout(fail, 1800);
    let off: (() => void) | undefined;
    try {
      const Socket = rest.webSocket ?? WebSocket;
      const direct = connectRphDaemon({
        ...rest, signal,
        url: new URL("/api/v1/rph/chord-ws", baseUrl).href,
        get subprotocols() { return [CHORD_PROTOCOL, TOKEN_PROTOCOL_PREFIX + getToken()]; },
        webSocket: class extends Socket {
          constructor(url: string | URL, protocols?: string | string[]) {
            super(url, protocols);
            onLink?.(() => this.close());
            if (!ready) {
              this.addEventListener("error", fail, { once: true });
              this.addEventListener("close", fail, { once: true });
            }
          }
        },
      }).then(catalog => new Promise<CatalogClient>((resolve, reject) => {
        function check() {
          if (signal.aborted) return reject(signal.reason);
          if (catalog.getSnapshot().ready) {
            ready = true;
            resolve(catalog);
          }
        }
        off = catalog.subscribe(check);
        check();
      }));
      signal.addEventListener("abort", fail, { once: true });
      const catalog = await Promise.race([direct, failed.promise]);
      onRoad?.("direct");
      return catalog;
    } catch {
      attempt.abort();
      rest.signal?.throwIfAborted();
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", fail);
      off?.();
    }
  }
  onRoad?.("relay");
  return connectRphDaemon({
    ...rest,
    async openLink() {
      const via = relay?.();
      const link = await createRelayChordLink(via ?? road, getToken, undefined, renew, () => via?.close(), rest.signal);
      onLink?.(() => link.close());
      return link;
    },
  });
}
