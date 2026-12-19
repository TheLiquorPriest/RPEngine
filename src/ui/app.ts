// What every page is given, whichever shell it runs in: the client, where the page
// stands (its route), time, and a way to go elsewhere. The web shell keeps the route in the page's
// address; the drawer keeps it in memory, since Lumiverse owns the address.

import { createContext } from "preact";
import { useContext, useEffect, useState } from "preact/hooks";
import { type Readable, type Store, useSelect } from "./store";
import type { RpeClient } from "./client";
import type { Overlays } from "../frontend/app";
import type { KeptChunk } from "./kept/chunk-api";
import type { KeptHost } from "./kept/host";
import { RESUME_MS, type Timers } from "./roads";
import { useUiSetting, useUiSettings } from "./ui-settings";

/** The web shell, served by RPE at `/ui/`, or the drawer in Lumiverse. */
export type Shell = "web" | "drawer";

/**
 * Where a page stands: the page by its id (`PageEntry.id`), the chat it is about, and its own inner
 * place, which is part of its address (a turn on the Turns page, a folder on Files): the names that
 * lead to it, in order. A page that needs a chat has one; one that can show a chat's own levels has the
 * chat the shell is on or null; the rest have none. A page with no inner place has an empty `at`.
 */
import type { LeaveGuard } from "./guard";

export interface Route {
  readonly page: string;
  readonly chat?: string | null;
  readonly at?: readonly string[];
}

export interface UiApp {
  readonly shell: Shell;
  /** Web-only lifetime for views that must close even on a silent renewal. */
  readonly webSession?: Readable<{ ends: number } | null>;
  readonly client: RpeClient;
  readonly route: Readable<Route>;
  /** The build these pages are, where it can differ from RPE's on the server: the drawer's are the extension's, which Lumiverse updates before RPE restarts onto the build it brought. Absent in the web shell, which RPE serves itself. */
  readonly build?: string;
  readonly timers: Timers;
  /** What today's Build mode is given of the page it runs in, made fresh for each visit to Build (kept/host.ts): Lumiverse's own in the drawer, the page's own in the web shell. */
  keptHost(): KeptHost;
  /** Loads the kept views (Build, Play, the things browser, the chat's sheets) when one is first shown, and hands them over (kept/chunk-api.ts): the web shell splits them off its script, the drawer fetches the extension's second file. */
  kept(): Promise<KeptChunk>;
  /** The sheets (the map, the actions sheet, the World sheet) the chat's own surfaces open for `chat`, asked at each opening: in the drawer, the ones the composer's entries open, while `chat` is the one Lumiverse has open; null where the shell has none for it (the web shell has no chat to adorn), and a view opens its own. */
  chatApp?(chat: string): Pick<import("./kept/app").Kept, "app" | "said"> | undefined;
  chatSheets?(chat: string): Overlays | null;
  go(route: Route): void;
  /** What asks before a page that holds unsaved work is left (the Files page's editor); absent where the shell has none. */
  readonly guard?: LeaveGuard;
}

/** Safari can briefly lose intersection during a focus or address-bar change.
 * Keep the same read lifetime through a flicker. Real hides release it once. */
export function drawerVisibility(shown: Store<boolean>, timers: Timers) {
  let hide: unknown;
  const stop = () => {
    if (hide !== undefined) timers.clearTimeout(hide);
    hide = undefined;
  };
  return {
    update(visible: boolean) {
      if (visible) {
        stop();
        if (!shown.get()) shown.set(true);
      } else if (shown.get() && hide === undefined) {
        hide = timers.setTimeout(() => { hide = undefined; shown.set(false); }, RESUME_MS);
      }
    },
    stop,
  };
}

// Keep the page and its edits mounted. Only drawer reads and follows sleep.
// The chat surfaces keep the underlying client, including any shared activity
// read they still need. Never repeat a mutation when the pane reappears.
export function drawerClient(client: RpeClient, visible: Readable<boolean>, route?: Readable<Route>): RpeClient {
  const closed = new AbortController();
  let stint = new AbortController();
  const off = route?.subscribe(() => {
    stint.abort();
    stint = new AbortController();
  });
  async function read<T>(request: (signal: AbortSignal) => Promise<T>, owner?: AbortSignal): Promise<T> {
    const place = route?.get();
    for (;;) {
      closed.signal.throwIfAborted();
      owner?.throwIfAborted();
      if (!visible.get()) {
        const { promise, resolve } = Promise.withResolvers<void>();
        const cancel = () => resolve();
        const wake = visible.subscribe(cancel);
        const moved = route?.subscribe(cancel);
        closed.signal.addEventListener("abort", cancel);
        owner?.addEventListener("abort", cancel);
        await promise;
        wake();
        moved?.();
        closed.signal.removeEventListener("abort", cancel);
        owner?.removeEventListener("abort", cancel);
        if (place !== route?.get()) throw new DOMException("Page changed", "AbortError");
        continue;
      }
      const current = stint.signal;
      const signal = owner ? AbortSignal.any([owner, current]) : current;
      try {
        const answer = await request(signal);
        signal.throwIfAborted();
        return answer;
      } catch (error) {
        if (current.aborted || visible.get() || owner?.aborted || place !== route?.get()) throw error;
        if (!(error instanceof Error && (error.name === "AbortError" || "status" in error && error.status === 0))) throw error;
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
      if (listener.retain) {
        let dirty = false, failure: string | undefined;
        const leave = client.follow(chat, {
          retain: true,
          attached() {
            failure = undefined;
            if (!visible.get()) dirty = true;
            else (listener.attached ?? listener.reset)();
          },
          events(events, missed) {
            if (visible.get()) listener.events(events, missed);
            else dirty = true;
          },
          reset() {
            failure = undefined;
            if (visible.get()) listener.reset();
            else dirty = true;
          },
          suspended(reason) { dirty = false; listener.suspended?.(reason); },
          refused(words) {
            if (visible.get()) listener.refused(words);
            else failure = words;
          },
        });
        const stop = visible.subscribe(shown => {
          if (!shown) return;
          if (failure) listener.refused(failure);
          else if (dirty) listener.reset();
          dirty = false;
          failure = undefined;
        });
        return () => { stop(); leave(); };
      }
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
    close() { off?.(); closed.abort(); stint.abort(); },
  };
}

export const AppContext = createContext<UiApp | null>(null);

export function useApp(): UiApp {
  const app = useContext(AppContext);
  if (app === null) throw new Error("RPE's pages render inside one of its shells.");
  return app;
}

/** The chat a route is about, if any. */
export function chatOf(route: Route): string | null {
  return route.chat ?? null;
}

/** Now, ticking at the page's tick (its setting) while `ticking`, for the times of what still runs. */
export function useNow(ticking: boolean): number {
  const app = useApp();
  const tickMs = useUiSetting("tickMs");
  const [now, setNow] = useState(() => app.timers.now());
  useEffect(() => {
    setNow(app.timers.now());
    if (!ticking) return;
    let handle: unknown = null;
    const tick = (): void => {
      setNow(app.timers.now());
      handle = app.timers.setTimeout(tick, tickMs);
    };
    handle = app.timers.setTimeout(tick, tickMs);
    return () => app.timers.clearTimeout(handle);
  }, [ticking, tickMs]);
  return now;
}

/** Lumiverse's address as RPE holds it, for the pages that link into Lumiverse (Build's books): in the web shell, where the page is outside Lumiverse; none in the drawer, where the page is inside it already. */
export function useLumiverseAddress(): string | null {
  const app = useApp();
  const address = useSelect(useUiSettings().lumiverse, (value) => value);
  return app.shell === "web" ? address : null;
}
