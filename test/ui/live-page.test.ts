// The Live page, drawn as a browser would draw it, on a turn whose run has an id of its own (RPH names each run of a turn so, the
// turn in its records' scope): Stop stops that run's turn, and the link to its page opens that turn, each named by the turn's id.

import { describe, expect, test } from "bun:test";
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { type Route, AppContext, type UiApp } from "../../src/ui/app";
import type { LiveListener, RpeClient } from "../../src/ui/client";
import { LivePage } from "../../src/ui/pages/live";
import { LIVE_REFETCH_THROTTLE_MS, useThrottledRead } from "../../src/ui/pages/live/throttled-read";
import { PAGE_DEFAULTS } from "../../src/shared/page-settings";
import type { Timers } from "../../src/ui/roads";
import { settle } from "./asking";
import { openPage, type PageElement } from "./kept/dom";
import { CHAT, RECORDED, RUN, underRun } from "./recorded";

describe("the Live page on a run with an id of its own", () => {
  test("Stop is sent for the run's turn, and its page is opened by the turn", async () => {
    const page = openPage();
    try {
      const asked: { key: string; params: Readonly<Record<string, string>> }[] = [];
      let listener: LiveListener | null = null;
      const client = {
        call: ((key: string, params: Readonly<Record<string, string>>) => {
          asked.push({ key, params });
          if (key === "GET /api/v1/chats/:chat/turns") return Promise.resolve({ turns: [], more: false });
          if (key === "POST /api/v1/chats/:chat/turns/:turn/stop") return Promise.resolve({ stopped: true });
          return Promise.reject(new Error(`not asked here: ${key}`));
        }) as RpeClient["call"],
        follow: ((_chat: string, l: LiveListener) => {
          listener = l;
          return () => undefined;
        }) as RpeClient["follow"],
      };
      let now = 0;
      const due: (() => void)[] = [];
      const timers: Timers = {
        now: () => now,
        setTimeout: (run: () => void) => due.push(run),
        clearTimeout: () => undefined,
      };
      const gone: Route[] = [];
      const app = { client, timers, go: (route: Route) => gone.push(route) } as unknown as UiApp;
      const events = underRun(RECORDED, "run-31a");
      const hear = async (from: number, to?: number): Promise<void> => {
        await act(() => {
          listener?.events(events.slice(from, to), null);
          now += PAGE_DEFAULTS.redrawMs;
          for (const run of due.splice(0)) run();
        });
      };
      const button = (root: PageElement, words: string): PageElement => root.querySelectorAll("button").find((b) => b.textContent.trim() === words) as PageElement;

      const root = page.document.createElement("div") as PageElement;
      await act(() => {
        render(h(AppContext.Provider, { value: app }, h(LivePage, { chat: CHAT })), root as unknown as HTMLElement);
      });
      await act(() => settle());
      // Midway through the run, Stop.
      await hear(0, 54);
      expect(root.textContent).toContain("Running now");
      await act(() => button(root, "Stop").click());
      expect(asked.filter((a) => a.key.startsWith("POST"))).toEqual([{ key: "POST /api/v1/chats/:chat/turns/:turn/stop", params: { chat: CHAT, turn: RUN } }]);
      // Once it has ended, its page.
      await hear(54);
      await act(() => button(root, "Its page").click());
      expect(gone).toEqual([{ page: "turns", chat: CHAT, at: [RUN] }]);
      await act(() => render(null, root as unknown as HTMLElement));
    } finally {
      page.close();
    }
  });

  test("useThrottledRead loads immediately on mount, coalesces bursts of touched updates with single-flight + 750 ms trailing throttle, and cleans up on unmount", async () => {
    const page = openPage();
    try {
      let now = 1_000;
      let nextId = 0;
      const pendingTimers = new Map<number, { at: number; run: () => void }>();
      const timers: Timers = {
        now: () => now,
        setTimeout: (run, ms) => {
          const id = ++nextId;
          pendingTimers.set(id, { at: now + ms, run });
          return id;
        },
        clearTimeout: (handle) => {
          pendingTimers.delete(handle as number);
        },
      };
      const advance = async (ms: number): Promise<void> => {
        now += ms;
        const ready = [...pendingTimers.entries()].filter(([, t]) => t.at <= now).sort((a, b) => a[1].at - b[1].at);
        for (const [id, t] of ready) {
          pendingTimers.delete(id);
          await act(() => t.run());
        }
        await act(() => settle());
      };

      const flights: { resolve: (v: string) => void }[] = [];
      let calls = 0;
      const ask = () => {
        calls += 1;
        const { promise, resolve } = Promise.withResolvers<string>();
        flights.push({ resolve });
        return promise;
      };

      function Probe(props: { chat: string; touched: number }) {
        const read = useThrottledRead(ask, [props.chat], [props.touched], timers);
        return h("span", {}, read.value ?? "loading");
      }

      const root = page.document.createElement("div") as PageElement;
      // 1. Initial mount loads immediately (no 750 ms wait).
      await act(() => render(h(Probe, { chat: "c-1", touched: 0 }), root as unknown as HTMLElement));
      expect(calls).toBe(1);
      expect(flights.length).toBe(1);

      // 2. Burst of 10 touched bumps while the first request is in flight: single-flight prevents concurrent requests.
      for (let t = 1; t <= 10; t += 1) {
        await act(() => render(h(Probe, { chat: "c-1", touched: t }), root as unknown as HTMLElement));
      }
      expect(calls).toBe(1);

      // First request completes at t=1100 (+100 ms): schedules ONE trailing timer for remaining 650 ms.
      now += 100;
      await act(() => flights[0]!.resolve("v1"));
      await act(() => settle());
      expect(root.textContent).toBe("v1");
      expect(calls).toBe(1);
      expect(pendingTimers.size).toBe(1);

      // Another burst of 10 touched bumps during the throttle window: still coalesced into that single trailing timer.
      for (let t = 11; t <= 20; t += 1) {
        await act(() => render(h(Probe, { chat: "c-1", touched: t }), root as unknown as HTMLElement));
      }
      expect(calls).toBe(1);
      expect(pendingTimers.size).toBe(1);

      // Before 750 ms total elapsed: still not fired.
      await advance(LIVE_REFETCH_THROTTLE_MS - 150);
      expect(calls).toBe(1);

      // Reaching 750 ms fires the single trailing refetch.
      await advance(100);
      expect(calls).toBe(2);
      await act(() => flights[1]!.resolve("v2"));
      await act(() => settle());
      expect(root.textContent).toBe("v2");

      // 3. Schedule another trailing refetch, then unmount before it fires -> timer is cleaned up!
      await act(() => render(h(Probe, { chat: "c-1", touched: 21 }), root as unknown as HTMLElement));
      expect(pendingTimers.size).toBe(1);
      await act(() => render(null, root as unknown as HTMLElement));
      expect(pendingTimers.size).toBe(0);
    } finally {
      page.close();
    }
  });
});
