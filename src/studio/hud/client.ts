// API §12.3, UX §§3.3, 3.5. Share one read between the badge and
// the drawer. Hidden documents and unmounted panels do no background work.
import { useEffect, useState } from "preact/hooks";
import { channel, type Answer, type Companion, type Pairing, type Snapshot } from "./proxy";
import studio from "../tokens/studio.css" with { type: "text" };
import hud from "./hud.css" with { type: "text" };

export interface SpindleContext {
  sendToBackend(message: unknown): void;
  onBackendMessage(callback: (message: unknown) => void): () => void;
  ui: {
    events: {
      getDrawerState(): { open: boolean; tabId: string | null };
      onDrawerChange(cb: (state: { open: boolean; tabId: string | null }) => void): () => void;
    };
    registerDrawerTab(options: { id: string; title: string; shortName: string }): {
      root: HTMLElement; tabId: string; activate(): void; destroy(): void;
    };
    createFloatWidget(options: { width: number; height: number; chromeless: boolean; tooltip: string }): {
      root: HTMLElement; destroy(): void;
    };
  };
}

export function surface(root: HTMLElement) {
  const shadow = root.attachShadow({ mode: "open" });
  const style = document.createElement("style");
  style.textContent = studio.replaceAll(":root", ":host") + "\n" + hud;
  const mount = document.createElement("div");
  shadow.append(style, mount);
  return mount;
}

export function useMode() {
  const query = "(prefers-color-scheme: dark)";
  const [dark, setDark] = useState(() => typeof matchMedia === "function" && matchMedia(query).matches);
  useEffect(() => {
    if (typeof matchMedia !== "function") return;
    const media = matchMedia(query);
    const change = () => setDark(media.matches);
    media.addEventListener("change", change);
    return () => media.removeEventListener("change", change);
  }, []);
  return dark ? "dark" : "light";
}

// Spindle also runs over plain HTTP on a LAN. Set the UUID v4 version and variant here.
function messageId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-");
}

export function spindleClient(ctx: SpindleContext) {
  const lifetime = new AbortController();
  function send<T>(action: string, content: object = {}) {
    return new Promise<T>((resolve, reject) => {
      const id = messageId();
      const abort = () => { finish(); reject(Error("offline")); };
      const timer = setTimeout(abort, 30000);
      const finish = () => {
        clearTimeout(timer);
        lifetime.signal.removeEventListener("abort", abort);
        off();
      };
      const off = ctx.onBackendMessage(data => {
        const result = data as { channel: string; id: string; error?: string; value: T };
        if (result?.channel !== channel || result.id !== id) return;
        finish();
        if (result.error) reject(Error(result.error));
        else resolve(result.value);
      });
      lifetime.signal.addEventListener("abort", abort);
      try { ctx.sendToBackend({ channel, id, action, ...content }); } catch { abort(); }
    });
  }
  return {
    read: (pairing?: Pairing) => send<Snapshot>(pairing ? "pair" : "read", { pairing }),
    ask: (question: string, turn: number, link: string) => send<Answer>("ask", { question, turn, link }),
    toggle: (open: boolean) => send<void>(open ? "close" : "open"),
    close: () => lifetime.abort(),
  };
}

export interface FeedState {
  snapshot?: Snapshot;
  status: "connecting" | "direct" | "offline" | "pair";
  rejected?: boolean;
}
export function hudFeed(client: Companion, initial?: Snapshot) {
  let state: FeedState = initial ? { snapshot: initial, status: "direct" } : { status: "connecting" };
  let next: ReturnType<typeof setTimeout> | undefined;
  let grace: ReturnType<typeof setTimeout> | undefined;
  let reading: Promise<void> | undefined;
  const listeners = new Set<(s: FeedState) => void>();
  function publish(value: FeedState) {
    state = value;
    for (const listener of listeners) listener(state);
  }
  function startGrace() {
    clearTimeout(grace);
    grace = setTimeout(() => publish({ ...state, status: "offline" }), 2500);
  }
  function refresh(input?: Pairing): Promise<void> {
    if (reading) return input ? reading.then(() => refresh(input)) : reading;
    clearTimeout(next);
    if (input) publish({ status: "connecting" });
    startGrace();
    reading = client.read(input).then(snapshot => {
      clearTimeout(grace);
      publish({ status: "direct", snapshot });
    }, error => {
      if (error?.message === "pair" || input) {
        clearTimeout(grace);
        publish({ status: "pair", rejected: !!input });
      }
    }).finally(() => {
      reading = undefined;
      if (listeners.size && !document.hidden && state.status !== "pair")
        next = setTimeout(wake, state.status === "direct" ? 5000 : 10000);
    });
    return reading;
  }
  function wake() {
    clearTimeout(next);
    clearTimeout(grace);
    if (document.hidden || !listeners.size) return;
    if (reading) startGrace();
    else void refresh();
  }
  function subscribe(fn: (s: FeedState) => void) {
    listeners.add(fn);
    fn(state);
    if (listeners.size === 1) {
      document.addEventListener("visibilitychange", wake);
      window.addEventListener("online", wake);
      window.addEventListener("pageshow", wake);
      wake();
    }
    return () => {
      listeners.delete(fn);
      if (listeners.size) return;
      clearTimeout(next);
      clearTimeout(grace);
      document.removeEventListener("visibilitychange", wake);
      window.removeEventListener("online", wake);
      window.removeEventListener("pageshow", wake);
    };
  }
  return { current: () => state, refresh, subscribe, ask: client.ask.bind(client) };
}
export type HudFeed = ReturnType<typeof hudFeed>;
export function useFeed(feed: HudFeed, visible = true) {
  const [state, set] = useState(feed.current);
  useEffect(() => visible ? feed.subscribe(set) : undefined, [feed, visible]);
  return state;
}
