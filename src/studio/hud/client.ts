// API §12.3, UX §§3.3, 3.5. Share one read between the badge and
// the drawer. Hidden documents and unmounted panels do no background work.
import { useEffect, useState } from "preact/hooks";
import type { ObservableLiveTurnStore } from "../live-store";
import { channel, playLink, type Answer, type Companion, type Pairing, type Snapshot } from "./proxy";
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
    castPage: (cursor:string,turn:number)=>send<NonNullable<Snapshot["cast"]>>("cast",{cursor,turn}),
    update: () => send<string>("update"),
    ask: (question: string, turn: number, link: string) => send<Answer>("ask", { question, turn, link }),
    toggle: (open: boolean) => send<void>(open ? "close" : "open"),
    close: () => lifetime.abort(),
  };
}

export type HudSnapshot = Snapshot & {
  now: Snapshot["now"] & {
    activeTurn?: {turnSeq:number;phase:string;startedAtMs:number} | null;
    settling?: boolean;
    needsYouNow?: {count:number;oldestPrompt?:string};
  };
};
export interface FeedState {
  snapshot?: HudSnapshot;
  status: "connecting" | "direct" | "relay" | "offline" | "pair" | "skew";
  rejected?: boolean;
}
export function hudFeed(client: Companion, initial?: Snapshot) {
  let state: FeedState = initial ? { snapshot: initial, status: initial.transport ?? "direct" } : { status: "connecting" };
  let next: ReturnType<typeof setTimeout> | undefined;
  let grace: ReturnType<typeof setTimeout> | undefined;
  let reading: Promise<void> | undefined;
  let wakePending=false;
  let sharedReaders=0;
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
    else if (state.status==="offline") publish({...state,status:"connecting"});
    startGrace();
    reading = client.read(input).then(snapshot => {
      clearTimeout(grace);
      publish({ status: snapshot.transport ?? "direct", snapshot });
    }, error => {
      if (error?.message === "skew") {
        clearTimeout(grace);
        publish({ status: "skew" });
      } else if (error?.message === "pair" || input) {
        clearTimeout(grace);
        publish({ status: "pair", rejected: !!input });
      }
    }).finally(() => {
      reading = undefined;
      if (wakePending) {
        wakePending=false;
        if (state.status!=="pair" && state.status!=="skew") wake();
        return;
      }
      if (listeners.size && !sharedReaders && !document.hidden && state.status !== "pair")
        next = setTimeout(wake, state.status === "direct" || state.status === "relay" ? 5000 : 10000);
    });
    return reading;
  }
  function wake() {
    clearTimeout(next);
    clearTimeout(grace);
    if (document.hidden || !listeners.size) return;
    if (reading) { wakePending=true; startGrace(); }
    else void refresh();
  }
  function offline() {
    if (document.hidden || state.status==="pair" || state.status==="skew") return;
    clearTimeout(grace);
    publish({...state,status:"offline"});
  }
  function subscribe(fn: (s: FeedState) => void) {
    listeners.add(fn);
    fn(state);
    if (listeners.size === 1) {
      document.addEventListener("visibilitychange", wake);
      window.addEventListener("online", wake);
      window.addEventListener("offline", offline);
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
      window.removeEventListener("offline", offline);
      window.removeEventListener("pageshow", wake);
    };
  }
  // While mounted in Studio the existing store drives state refreshes.
  // Re-read the folio only on structural changes, never per streamed token.
  function follow(store: ObservableLiveTurnStore, redraw: () => void) {
    let prior = "";
    sharedReaders++;
    clearTimeout(next);
    function update() {
      const scene = store.snapshot;
      if (scene?.veil !== "down") return;
      const current = JSON.stringify([store.headStateSeq,store.headTurnSeq,scene.canStop,scene.settlementStatus,
        store.needsYouNow[0]?.itemId,store.needsYouNow.length,store.transportState]);
      if (current === prior) return;
      const first = !prior;
      prior = current;
      redraw();
      if (!first || state.snapshot?.headSeq !== store.headStateSeq) wake();
    }
    const detach = store.subscribe(update);
    update();
    return () => {
      detach();
      if (--sharedReaders === 0 && listeners.size && !document.hidden) wake();
    };
  }
  return { current: () => state, refresh, subscribe, follow, ask: client.ask.bind(client),
    castPage: client.castPage?.bind(client),
    update: () => client.update?.() ?? Promise.reject(Error("unavailable")) };
}
export type HudFeed = ReturnType<typeof hudFeed>;
// A paired extension receives only /hud/state. A mounted Studio HUD can
// share its own branch's DOWN store without authorizing any companion writes.
export function useFeed(feed: HudFeed, visible = true, liveStore?: ObservableLiveTurnStore) {
  const [state, set] = useState(feed.current);
  useEffect(() => visible ? feed.subscribe(set) : undefined, [feed, visible]);
  const [,redraw]=useState(0);
  const snapshot=state.snapshot;
  const scope=liveStore?.scope;
  const path=scope && snapshot && new URL(playLink(snapshot.studioUrl,snapshot.headSeq)).hash.split("?")[0];
  const store=visible && scope?.veil==="down" && path==="#/w/"+scope.worldId+"/b/"+scope.branchId+"/play" ?
    liveStore : undefined;
  useEffect(()=>store && feed.follow(store,()=>redraw(n=>n+1)),[feed,store]);
  const scene=store?.snapshot;
  if (snapshot && store && scene?.veil==="down") {
    const first=store.needsYouNow[0];
    return {...state,snapshot:{...snapshot,now:{...snapshot.now,activeTurn:scene.canStop ? snapshot.now.activeTurn : null,
      settling:scene.settlementStatus==="updating",
      needsYouNow:{count:store.needsYouNow.length,oldestPrompt:first?.promptText}}}};
  }
  return state;
}
