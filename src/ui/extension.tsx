// The extension shell (plan §14): RPE's pages in Lumiverse's drawer. The light extension's loader
// (`src/ext/loader.ts`) registers the drawer tab and calls `mount` with the tab's root, Spindle's
// frontend context and its end of the pipe to RPE; `mount` puts the pages there and hands back what takes
// them away and `open`, which the chat's own surfaces call to show a page (the link under a reply opens
// that turn's page). The chat is the one Lumiverse has open, and the bar atop the drawer is the
// navigation: the pages used most, and More for the rest (frame.tsx), which stays in reach when the
// drawer scrolls. The page shown, with its own inner place, is kept in memory, so a tab switch returns
// to it; it is drawn, and reads what it shows, only once the drawer has first been seen, so a chat opened
// with the drawer shut reads nothing for it. The client reaches RPE directly when the page can, else
// through the extension (client.ts).

import type { RecoveryLink } from "../shared/recovery-wire";
import { RECOVERY_CSS, RecoveryOpen, RecoveryStrip } from "./recovery";
import { render } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { scrollParent } from "../frontend/scroll";
import { createStore, type Readable, type Store, useSelect } from "./store";
import { AppContext, type Route, type UiApp, useApp } from "./app";
import { createClient, extensionConnector, type RpeClient } from "./client";
import { chatFrame, type FrameEnv, type SurfaceList } from "./chat";
import { chatPlay } from "./chat/chat-play";
import { CHAT_FRAME_CSS } from "./chat/styles";
import type { KeptChunk } from "./kept/chunk-api";
import { importHostFile, once } from "./kept/host-file";
import { Frame, PagesBar, routeFor } from "./frame";
import { type LumiverseContext, type LumiverseHost, lumiverseHost } from "../frontend/host";
import { createGuard } from "./guard";
import { browserDeps, type RelayChannel, type RoadDeps } from "./roads";
import { UI_CSS } from "./styles";
import { createUiSettings, siteStorage, UiSettingsContext } from "./ui-settings";
import { useHostUuid } from "./uuid";

/** Spindle's frontend context, as far as the pages use it. */
export interface DrawerContext {
  readonly uuid?: { v4(): string; v7?(): string };
  getActiveChat(): { chatId: string | null };
  events: { on(event: string, handler: (payload: unknown) => void): () => void };
  /** Lumiverse's state selectors, where the host has them; older hosts send chat events instead. */
  state?: { subscribe<T>(selector: string, listener: (value: T) => void): () => void };
  dom: { addStyle(css: string): () => void };
}

/** What the loader hands the shell: the drawer tab's root, the frontend context (all of it, which the Build page's bridge is made from), and the page's end of the pipe. */
export interface ShellMount {
  root: HTMLElement;
  ctx: DrawerContext & LumiverseContext;
  road: RelayChannel;
  recovery?: RecoveryLink;
  activate?(): void;
}

/** What `mount` hands back: how to take the pages away, how to show a page (the drawer tab itself is opened by whoever calls), and the surfaces RPE draws in Lumiverse's chat, which the loader registers. */
export interface Mounted {
  unmount(): void;
  open(route: Route): void;
  surfaces: SurfaceList;
}

/** The page shown last, kept while the page lives: the drawer's memory of where it was, for a tab switch that mounts the shell again. */
let remembered: Route | null = null;

/**
 * Keeps the bar of pages at the top of the host's scrolling panel as the drawer scrolls. The panel
 * Lumiverse scrolls our content in has padding of its own, and a sticky top keeps clear of it, so the
 * bar sticks that far above the content (`--lre-stick-top`), measured against the panel as it is now.
 */
function stickToPanel(el: HTMLElement): () => void {
  let scroller: HTMLElement | null = null;
  const observer = new ResizeObserver(() => apply());
  const apply = (): void => {
    if (!scroller?.contains(el)) {
      if (scroller) observer.unobserve(scroller);
      scroller = scrollParent(el);
      if (scroller) observer.observe(scroller);
    }
    if (scroller) el.style.setProperty("--lre-stick-top", `${-(parseFloat(getComputedStyle(scroller).paddingTop) || 0)}px`);
  };
  apply();
  observer.observe(el);
  // The host slides the drawer in with a transform, which no ResizeObserver sees: measure again when it settles.
  document.addEventListener("transitionend", apply, true);
  return () => {
    observer.disconnect();
    document.removeEventListener("transitionend", apply, true);
  };
}

/** Keep pages mounted once seen. Run body reads and recovery checks only while this tab and its document are visible. */
function useSeen(el: { current: HTMLElement | null }, shown: Store<boolean>) {
  const [seen, setSeen] = useState(false);
  const visible = useSelect(shown, value => value);
  useEffect(() => {
    const target = el.current;
    if (target === null) return;
    let onScreen = false;
    const doc = target.ownerDocument ?? document;
    const update = () => shown.set(onScreen && !doc.hidden);
    const observer = new IntersectionObserver((entries) => {
      const entry = entries.at(-1);
      onScreen = !!entry?.isIntersecting && entry.intersectionRatio > 0;
      if (onScreen) setSeen(true);
      update();
    }, { threshold: [0, Number.EPSILON] });
    observer.observe(target);
    doc.addEventListener("visibilitychange", update);
    return () => {
      observer.disconnect();
      doc.removeEventListener("visibilitychange", update);
    };
  }, []);
  return { seen, visible };
}

/** The drawer's bar of pages and the page they show, drawn once the drawer is first seen; an entry goes to the chat Lumiverse has open, whatever the page now shows. */
function DrawerShell(props: { shown: Store<boolean>; active: Readable<string | null>; recovery?: RecoveryLink; requested: Store<HTMLElement | null> }) {
  const app = useApp();
  const route = useSelect(app.route, (r) => r);
  const active = useSelect(props.active, (chat) => chat);
  const root = useRef<HTMLDivElement>(null);
  // Pinned and detached tabs can be visible even when the main drawer is closed.
  const { seen, visible } = useSeen(root, props.shown);
  const [ordinary, setOrdinary] = useState(false);
  const recovery = props.recovery;
  const trigger = useRef<(() => void) | null>(null);
  useEffect(() => (root.current === null ? undefined : stickToPanel(root.current)), []);
  return (
    <div ref={root} class="lre rpe rpe-drawer">
      <div class="rpe-drawer-bar">
        {visible && recovery && <RecoveryStrip link={recovery} trigger={trigger} requested={props.requested} onOrdinary={setOrdinary} />}
        <PagesBar place="drawer" current={route.page} disabled={() => false} go={(id) => app.go(routeFor(id, active))} />
      </div>
      {seen ? <RecoveryOpen.Provider value={recovery ? {
        open: () => trigger.current?.(),
        ordinary: visible && ordinary ? (timeout) => recovery.ordinary(timeout) : undefined,
      } : null}><Frame route={route} /></RecoveryOpen.Provider> : null}
    </div>
  );
}

// Keep the page and its edits mounted. Only drawer reads and follows sleep.
// The chat surfaces keep the underlying client, including any shared Board
// read they still need. Never repeat a mutation when the pane reappears.
export function drawerClient(client: RpeClient, visible: Readable<boolean>, route: Readable<Route>): RpeClient {
  const closed = new AbortController();
  let stint = new AbortController();
  const off = visible.subscribe(shown => {
    if (shown) stint = new AbortController();
    else stint.abort();
  });
  async function read<T>(request: (signal: AbortSignal) => Promise<T>, owner?: AbortSignal): Promise<T> {
    const place = route.get();
    for (;;) {
      closed.signal.throwIfAborted();
      owner?.throwIfAborted();
      if (!visible.get()) {
        const { promise, resolve } = Promise.withResolvers<void>();
        const cancel = () => resolve();
        const wake = visible.subscribe(cancel);
        const moved = route.subscribe(cancel);
        closed.signal.addEventListener("abort", cancel);
        owner?.addEventListener("abort", cancel);
        await promise;
        wake();
        moved();
        closed.signal.removeEventListener("abort", cancel);
        owner?.removeEventListener("abort", cancel);
        if (place !== route.get()) throw new DOMException("Page changed", "AbortError");
        continue;
      }
      const current = stint.signal;
      const signal = owner ? AbortSignal.any([owner, current]) : current;
      try {
        const answer = await request(signal);
        signal.throwIfAborted();
        return answer;
      } catch (error) {
        if (!current.aborted || place !== route.get()) throw error;
      }
    }
  }
  return {
    ...client, visible,
    call(key, params, options) {
      if (!key.startsWith("GET ")) return client.call(key, params, options);
      return read(signal => client.call(key, params, { ...options, signal, surface: !options?.signal }), options?.signal);
    },
    rphTransport: () => client.rphTransport(),
    rawJson<T>(method: string, path: string, body?: unknown, owner?: AbortSignal) {
      return method === "GET" ? read(signal => client.rawJson<T>(method, path, body, signal), owner)
        : client.rawJson<T>(method, path, body, owner);
    },
    raw: (path, owner) => read(signal => client.raw(path, signal), owner),
    rawBytes: (path, owner) => read(signal => client.rawBytes(path, signal), owner),
    follow(chat, listener) {
      let leave: (() => void) | undefined;
      const update = (shown: boolean) => {
        if (shown) leave = client.follow(chat, listener);
        else {
          leave?.();
          leave = undefined;
          listener.suspended?.("hidden");
        }
      };
      if (visible.get()) update(true);
      const stop = visible.subscribe(update);
      return () => { stop(); leave?.(); };
    },
    onReset(listener) {
      return client.onReset(() => { if (visible.get()) listener(); });
    },
    close() { off(); closed.abort(); stint.abort(); },
  };
}

/** Puts RPE's pages in the drawer tab's root. */
export function mount(shell: ShellMount, deps: RoadDeps = browserDeps()): Mounted {
  const { root, ctx } = shell;
  const removeStyle = ctx.dom.addStyle(UI_CSS + RECOVERY_CSS);
  const settings = createUiSettings(siteStorage(() => globalThis.localStorage));
  const shown = createStore(false);
  const client = createClient(extensionConnector(shell.road, deps, settings, shown));
  const stopSettings = settings.follow(client);
  // At once, not when a page first asks: with no chat open no page asks, and the drawer should still say how RPE stands.
  client.connect();
  const active = createStore<string | null>(ctx.getActiveChat().chatId);
  // Where the drawer was, for the chat open now: a chat's own inner place (its turn, its folder) is of the chat it was in.
  const kept = remembered;
  const route = createStore<Route>(kept === null ? { page: "live", chat: active.get() } : kept.chat === undefined ? kept : { page: kept.page, chat: active.get() });
  const remember = route.subscribe((next) => {
    remembered = next;
  });
  // Another chat: the same page for it (its inner place gone: a turn of the other chat is not this one's). A page about no chat stays.
  const place = (chat: string | null): void => {
    if (active.get() === chat) return;
    active.set(chat);
    const current = route.get();
    if (current.chat !== undefined) route.set({ page: current.page, chat });
  };
  const offs: (() => void)[] = [remember];
  if (ctx.state !== undefined) offs.push(ctx.state.subscribe<{ chatId?: string | null } | null>("chat.active", (value) => place(value?.chatId ?? null)));
  else for (const event of ["CHAT_CHANGED", "CHAT_SWITCHED"]) offs.push(ctx.events.on(event, () => place(ctx.getActiveChat().chatId)));
  const guard = createGuard();
  const go = (next: Route): void => {
    if (guard.allows(next, route.get())) route.set(next);
  };
  const keptHost = (): LumiverseHost => lumiverseHost(ctx, { revokeMs: () => settings.values.get().downloadRevokeMs, closeDrawer: () => shell.road.closeDrawer() });
  // The kept views are the extension's second file, which Lumiverse serves beside the first, fetched when one is first shown.
  const keptChunk = once(() => importHostFile(ctx, "frontend/widget", process.env.LRE_BUILD_ID ?? "dev") as Promise<KeptChunk>);
  // The chat's own surfaces, drawn in Lumiverse's chat (the web shell has no chat to adorn and makes none). They share one bridge to Lumiverse.
  const chatHost = keptHost();
  const requested = createStore<HTMLElement | null>(null);
  const openRecovery = shell.recovery && shell.activate ? (origin: HTMLElement) => {
    shell.activate?.();
    requested.set(origin);
  } : undefined;
  const env: FrameEnv = { openRecovery, client, chat: active, open: go, settings, timers: deps.timers, host: chatHost, kept: keptChunk };
  const drawer = drawerClient(client, shown, route);
  const app: UiApp = {
    shell: "drawer",
    client: drawer,
    route,
    build: process.env.LRE_BUILD_ID ?? "dev",
    timers: deps.timers,
    keptHost,
    kept: keptChunk,
    // The open chat's sheets are the ones its composer's entries open, so a page's Act or Full screen opens those, not a second set.
    chatSheets: (chat) => (chat === active.get() ? (chatPlay(env)?.app.overlays ?? null) : null),
    guard,
    go,
  };
  render(
    <UiSettingsContext.Provider value={settings}>
      <AppContext.Provider value={app}>
        <DrawerShell shown={shown} active={active} recovery={shell.recovery} requested={requested} />
      </AppContext.Provider>
    </UiSettingsContext.Provider>,
    root,
  );
  const frame = chatFrame(env);
  const removeChatStyle = ctx.dom.addStyle(CHAT_FRAME_CSS);
  const releaseUuid = useHostUuid(ctx.uuid ? () => ctx.uuid!.v4() : undefined);
  return {
    unmount() {
      releaseUuid();
      frame.stop();
      chatHost.dispose();
      removeChatStyle();
      render(null, root);
      for (const off of offs) off();
      drawer.close();
      stopSettings();
      client.close();
      removeStyle();
    },
    open: app.go,
    surfaces: frame.surfaces,
  };
}
