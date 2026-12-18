// 4.1.1 PLAN §§1.3, 2A. A visible desk borrows the shell's authenticated road.
// RPH owns link recovery and the transcript, including gaps across a drawer nap.
import { createContext, h, type ComponentChildren } from "preact";
import { useContext, useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { createTranscriptHandle, type CatalogClient, type SessionClient } from "rp-harness/client";
import { applyThemeVars, RPH_UI_CSS } from "rp-harness/ui";
import type { RpeClient } from "../client";
import { createStore, useSelect } from "../store";
import { scrollParent } from "../../frontend/scroll";
import { errorWords } from "../words";
import { connectRpeDaemon } from "./relay-link";
import { DESK_CSS } from "./styles";

const always = createStore(true);

export function useDeskTheme() {
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = root.current;
    if (!el?.getRootNode) return;
    const doc = el.ownerDocument;
    const tree = el.getRootNode();
    const host = tree instanceof ShadowRoot ? tree : doc.head;
    if (!host.querySelector("style[data-rph-ui]")) {
      const style = doc.createElement("style");
      style.dataset.rphUi = "";
      style.textContent = RPH_UI_CSS + DESK_CSS;
      host.appendChild(style);
    }
    // The palette follows the inherited RPE tokens, including host theme edits
    // which don't change prefers-color-scheme or reach a shadow tree observer.
    const restore = applyThemeVars(el, {
      bg: "var(--lre-surface)", text: "var(--lre-fg)", muted: "var(--lre-muted)",
      line: "var(--lre-border)", accent: "var(--lre-accent-text)", live: "var(--lre-pos)",
      error: "var(--lre-neg)", tint: "var(--lre-accent-soft)", bubble: "var(--lre-accent-soft)",
      panel: "color-mix(in srgb,var(--lre-fg) 4%,var(--lre-surface))",
      surface: "color-mix(in srgb,var(--lre-fg) 9%,var(--lre-surface))",
      gold: "var(--lre-accent-fill)",
    });
    const drawer = el.closest(".rpe-drawer");
    const bar = drawer?.querySelector(".rpe-drawer-bar");
    const panel = drawer && scrollParent(drawer);
    if (!panel || !bar) {
      // Standalone web shell: fit --desk-room to remaining viewport height below banners and above any fixed mobile bottom nav.
      const win = doc.defaultView;
      const fitWeb = () => {
        const vh = doc.documentElement?.clientHeight || win?.innerHeight || 0;
        if (!vh) return;
        const top = Math.max(0, el.getBoundingClientRect().top);
        let bottomNav = 0;
        for (const nav of doc.querySelectorAll("nav")) {
          const rect = nav.getBoundingClientRect();
          if (rect.height > 0 && rect.top > vh / 2 && rect.bottom >= vh - 8 && win?.getComputedStyle(nav).position === "fixed") {
            bottomNav = Math.max(bottomNav, rect.height);
          }
        }
        const available = Math.max(260, Math.floor(vh - top - bottomNav - 12));
        el.style.setProperty("--desk-room", available + "px");
      };
      const observer = typeof ResizeObserver === "function" ? new ResizeObserver(fitWeb) : null;
      if (observer) {
        if (doc.body) observer.observe(doc.body);
        if (el.parentElement) observer.observe(el.parentElement);
      }
      win?.addEventListener("resize", fitWeb);
      fitWeb();
      return () => { observer?.disconnect(); win?.removeEventListener("resize", fitWeb); restore(); };
    }
    // The host can resize the drawer without resizing the viewport.
    const frame = el.closest(".rpe-frame-page");
    const fit = () => {
      const inset = frame ? el.getBoundingClientRect().top - frame.getBoundingClientRect().top : 0;
      const barHeight = bar.getBoundingClientRect().height;
      // Include the expanded relay notice above the page, independently of scroll.
      const above = frame && drawer ? frame.getBoundingClientRect().top - drawer.getBoundingClientRect().top : barHeight;
      // Leave room for the host heading on session and job detail routes.
      // A Bootstrap embedded partway down a page scrolls under the same bar.
      const heading = el.closest("[data-job-open], [data-page=sessions], .gathering") ? inset : 0;
      const available = panel.clientHeight - Math.max(above - 24, barHeight) - heading;
      el.style.setProperty("--desk-room", available + "px");
    };
    const observer = new ResizeObserver(fit);
    observer.observe(bar);
    observer.observe(panel);
    if (frame) observer.observe(frame);
    fit();
    return () => { observer.disconnect(); restore(); };
  }, []);
  return root;
}

const Daemon = createContext<ReturnType<typeof useConnection> | null>(null);

export function RpeDaemonProvider({ client, connect, children }: {
  client: RpeClient; connect?: typeof connectRpeDaemon; children?: ComponentChildren;
}) {
  const value = useConnection(client, connect);
  return h(Daemon.Provider, { value }, children);
}

export function useRpeDaemon(client: RpeClient, needed = true) {
  const active = useSelect(client.visible ?? always, value => value);
  const shared = useContext(Daemon);
  useLayoutEffect(() => {
    if (active && needed) shared?.start(true);
  }, [active, needed, shared?.start]);
  return { ...shared, active, catalog: active ? shared?.catalog : undefined,
    direct: shared?.direct ?? false, retry: shared?.retry ?? client.reconnect };
}

function useConnection(client: RpeClient, connect = connectRpeDaemon) {
  const road = useSelect(client.state, state => state);
  // Runtime and the update path must work even before a daemon is available.
  // Acquire once on first demand and retain it for the rest of this shell.
  const [started, start] = useState(false);
  const [attempt, retry] = useState(0);
  const [result, set] = useState<{ catalog?: CatalogClient; direct?: boolean; problem?: string; road: typeof road }>();
  useEffect(() => {
    if (!started) return;
    if (road.phase === "idle") client.connect();
    if (road.phase !== "direct" && road.phase !== "relay") return;
    const controller = new AbortController();
    const { signal } = controller;
    let opened: CatalogClient | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function start() {
      const transport = await client.rphTransport();
      signal.throwIfAborted();
      let direct = road.phase === "direct";
      const catalog = await connect({ ...transport, signal, onRoad: kind => { direct = kind === "direct"; } });
      if (signal.aborted) return catalog.close();
      opened = catalog;
      set({ catalog, direct, road });
    }
    void start().catch(error => {
      if (signal.aborted) return;
      set({ problem: errorWords(error), road });
      timer = setTimeout(() => retry(n => n + 1), 2000);
    });
    async function dispose() {
      clearTimeout(timer);
      controller.abort();
      await opened?.close();
    }
    return () => { void dispose().catch(() => undefined); };
  }, [client, road, attempt, connect, started]);
  const current = result?.road === road ? result : undefined;
  return {
    start, catalog: current?.catalog, direct: current?.direct ?? road.phase === "direct",
    problem: road.phase === "failed" ? road.error : current?.problem,
    retry: () => road.phase === "failed" ? client.reconnect() : retry(n => n + 1),
  };
}

// A change outside the selected chat or kind must not invalidate the view.
export function catalogRevision(catalog: CatalogClient, kind: string, chat?: string | null, id?: string) {
  const { status, sessions, workers } = catalog.getSnapshot();
  return JSON.stringify([status, sessions.filter(row => row.kind === kind && (!chat || row.scope.chat === chat)
    && (!id || row.id === id || row.scope.job === id || row.scope.legacyId === id))
    .map(row => [row.id, row.updatedAt, row.archived, workers[row.id]?.status])]);
}

export function useCatalogRevision(catalog: CatalogClient | undefined, kind: string, chat?: string | null) {
  const [, redraw] = useState(0);
  const revision = catalog && catalogRevision(catalog, kind, chat);
  useLayoutEffect(() => {
    if (!catalog) return;
    let before = revision;
    const update = () => {
      const after = catalogRevision(catalog, kind, chat);
      if (before !== after) { before = after; redraw(n => n + 1); }
    };
    const off = catalog.subscribe(update);
    update();
    return off;
  }, [catalog, kind, chat]);
  return revision;
}

type Hold = { opening: Promise<SessionClient>; count: number };
const holds = new WeakMap<CatalogClient, Map<string, Hold>>();

/** A job record and its Studio may observe the same session. Only the final
 * reader releases it, including when both leave while the hold is opening. */
export function acquireSession(catalog: CatalogClient, id: string) {
  let sessions = holds.get(catalog);
  if (!sessions) holds.set(catalog, sessions = new Map());
  let hold = sessions.get(id);
  if (!hold) sessions.set(id, hold = { opening: catalog.openSession(id), count: 0 });
  hold.count++;
  return { opening: hold.opening, release() {
    if (--hold.count) return;
    sessions.delete(id);
    void hold.opening.then(session => session.close()).catch(() => undefined);
  } };
}

// Keep the kit's transcript (and its paging cursors) across road and visibility
// changes. Only the currently selected session may serve a page to this handle.
export function useConversation(catalog: CatalogClient | undefined, id?: string) {
  const [opened, set] = useState<{ catalog: CatalogClient; id: string; client?: SessionClient; error?: string }>();
  const prior = useRef<ReturnType<typeof conversation> | undefined>(undefined);
  useEffect(() => {
    if (!id || id !== prior.current?.id) prior.current = undefined;
    if (!catalog || !id) return;
    let disposed = false;
    let release: (() => void) | undefined;
    const hold = acquireSession(catalog, id);
    void hold.opening.then(session => {
      if (disposed) return;
      const view = session.getSnapshot().view;
      if (prior.current?.root !== view.conversation.id) prior.current = conversation(id, session);
      const held = prior.current;
      held.source = session;
      const sync = () => held.transcript.merge(session.getSnapshot().view);
      const off = session.subscribe(sync);
      sync();
      release = () => { off(); held.source = undefined; };
      set({ id, catalog, client: { ...session, transcript: held.transcript } });
    }).catch(error => { if (!disposed) set({ id, catalog, error: errorWords(error) }); });
    return () => { disposed = true; release?.(); hold.release(); set(undefined); };
  }, [catalog, id]);
  return catalog && opened?.catalog === catalog && opened.id === id ? opened : undefined;
}

function conversation(id: string, session: SessionClient) {
  const view = session.getSnapshot().view;
  const held: { id: string; root: typeof view.conversation.id; source?: SessionClient; transcript: ReturnType<typeof createTranscriptHandle> } = {
    id, root: view.conversation.id, source: session as SessionClient | undefined,
    transcript: createTranscriptHandle((query, limit) => {
      if (!held.source) throw Error("Session paused.");
      return held.source.entries({ ...query, limit });
    }, view),
  };
  return held;
}
