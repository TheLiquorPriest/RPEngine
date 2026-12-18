// 4.1.1 PLAN §§1.3, 2A. A visible desk borrows the shell's authenticated road.
// RPH owns link recovery and the transcript, including gaps across a drawer nap.
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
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
    if (!panel || !bar) return restore;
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

export function useRpeDaemon(client: RpeClient, connect = connectRpeDaemon) {
  const shown = useSelect(client.visible ?? always, value => value);
  const road = useSelect(client.state, state => state);
  const [attempt, retry] = useState(0);
  const [result, set] = useState<{ catalog?: CatalogClient; problem?: string; road: typeof road }>();
  useEffect(() => {
    if (!shown) return;
    if (road.phase === "idle") client.connect();
    if (road.phase !== "direct" && road.phase !== "relay") return;
    const controller = new AbortController();
    const { signal } = controller;
    async function start() {
      const transport = await client.rphTransport();
      signal.throwIfAborted();
      const catalog = await connect({ ...transport, signal });
      if (signal.aborted) await catalog.close();
      else set({ catalog, road });
    }
    void start().catch(error => {
      if (!signal.aborted) set({ problem: errorWords(error), road });
    });
    return () => {
      controller.abort();
      set(undefined);
    };
  }, [client, road, shown, attempt, connect]);
  const current = shown && result?.road === road ? result : undefined;
  return {
    catalog: current?.catalog, direct: road.phase === "direct",
    problem: road.phase === "failed" ? road.error : current?.problem,
    retry: () => road.phase === "failed" ? client.reconnect() : retry(n => n + 1),
  };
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
    void catalog.openSession(id).then(session => {
      if (disposed) return session.close();
      const view = session.getSnapshot().view;
      if (prior.current?.root !== view.conversation.id) prior.current = conversation(id, session);
      const held = prior.current;
      held.source = session;
      const sync = () => held.transcript.merge(session.getSnapshot().view);
      const off = session.subscribe(sync);
      sync();
      release = () => { off(); held.source = undefined; void session.close(); };
      set({ id, catalog, client: { ...session, transcript: held.transcript } });
    }).catch(error => { if (!disposed) set({ id, catalog, error: errorWords(error) }); });
    return () => { disposed = true; release?.(); };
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
