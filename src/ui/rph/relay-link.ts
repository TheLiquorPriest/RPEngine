// Dual-mode Chord transport for RPE Web App and Lumiverse Drawer (PLAN §1.3, 1.md W1).
// Direct mode opens authenticated /chord WebSocket with subprotocols ["rpe.chord", "rpe.token.<key>"].
// Via-Lumiverse Relay mode tunnels Chord binary frames over POST /api/v1/rph/chord + Relay LiveHub push
// so 100% of rp-harness/client and rp-harness/ui works identically without direct loopback reachability.
import { connectRphDaemon, type CatalogClient, type Link, type RphConnectOptions } from "rp-harness/client";
import type { LiveUpdate, Road } from "../roads";

const CHORD_PROTOCOL = "rpe.chord";
const TOKEN_PROTOCOL_PREFIX = "rpe.token.";
const CHORD_RELAY_PATH = "/api/v1/rph/chord";
const CHORD_LIVE_PREFIX = "rph-chord:";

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
): Promise<Link> {
  const channel = `${CHORD_LIVE_PREFIX}${linkId}`;
  const messageListeners = new Set<(bytes: Uint8Array) => void>();
  const closeListeners = new Set<() => void>();
  let buffered: Uint8Array[] = [];
  let closed = false;
  let sendChain: Promise<void> = Promise.resolve();

  const teardown = (notifyServer: boolean): void => {
    if (closed) return;
    closed = true;
    offLive();
    void road.unfollow(channel).catch(() => undefined);
    if (notifyServer) {
      void road.request("POST", CHORD_RELAY_PATH, JSON.stringify({ op: "close", linkId }), getToken()).catch(() => undefined);
    }
    for (const fn of [...closeListeners]) fn();
    closeListeners.clear();
    messageListeners.clear();
    buffered = [];
  };

  const offLive = road.onLive((update: LiveUpdate) => {
    if (closed) return;
    if (update.type === "reset" && (!update.chat || update.chat === channel)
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
        const bytes = decodeBase64(data.frame);
        if (messageListeners.size === 0) {
          buffered.push(bytes);
        } else {
          for (const fn of [...messageListeners]) fn(bytes);
        }
      }
    }
  });

  try {
    await road.follow(channel);
    const openRes = await road.request("POST", CHORD_RELAY_PATH, JSON.stringify({ op: "open", linkId }), getToken());
    if (openRes.status < 200 || openRes.status >= 300) {
      throw new Error(`Relay Chord open failed (${openRes.status}): ${openRes.text}`);
    }
  } catch (error) {
    teardown(false);
    throw error;
  }

  return {
    send(bytes) {
      if (closed) return;
      const frame = encodeBase64(bytes);
      sendChain = sendChain.then(async () => {
        if (closed) return;
        const res = await road.request("POST", CHORD_RELAY_PATH, JSON.stringify({ op: "send", linkId, frame }), getToken());
        if (res.status < 200 || res.status >= 300) teardown(false);
      }).catch(() => teardown(false));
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
}

/** Connects `rp-harness/client` to RPE over Direct `/chord` WS or Via-Lumiverse Relay `Link`. */
export function connectRpeDaemon(options: ConnectRpeDaemonOptions): Promise<CatalogClient> {
  const { road, baseUrl, getToken, ...rest } = options;
  if (road.kind === "direct" && baseUrl) {
    return connectRphDaemon({
      ...rest,
      url: baseUrl,
      get subprotocols() { return [CHORD_PROTOCOL, `${TOKEN_PROTOCOL_PREFIX}${getToken()}`]; },
    });
  }
  return connectRphDaemon({
    ...rest,
    openLink: () => createRelayChordLink(road, getToken),
  });
}
