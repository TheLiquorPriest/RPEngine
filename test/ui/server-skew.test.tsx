// The drawer's pages against RPE of an older build. Lumiverse's Update replaces the extension at once, and RPE on the server goes on
// running its old build until it restarts onto the one that came; the Runtime page is where that restart is pressed. So the way to
// update RPE must never need RPE to be new. Here the drawer's frame (its bar of pages and the frame, as `extension.tsx` draws them) is
// drawn against a stand-in that answers as RPE 3.2.1.3.06 does, the oldest build a user can come from: its routes, its shapes, and its
// router's refusal of a route it has not. The frame and the bar draw, Runtime opens and names both builds, its Update sends what that
// RPE takes, and a page that needs a newer route says so in its place with the way to Runtime, and leaves the bar working.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { render } from "preact";
import { act } from "preact/test-utils";
import type { BuildsStatus } from "../../src/shared/api";
import { AppContext, type Route, type UiApp, useApp } from "../../src/ui/app";
import { type ClientState, type Connector, createClient, type RpeClient } from "../../src/ui/client";
import type { RecoveryLink, RecoveryRoute, RecoveryIntent } from "../../src/shared/recovery-wire";
import type { RecoveryObservation } from "../../src/shared/recovery";
import { RECOVERY_CSS, RecoveryOpen, RecoveryStrip } from "../../src/ui/recovery";
import { recoveryWords } from "../../src/ui/recovery-words";
import { pagesDiffer, slots } from "../../src/ui/pages/runtime/identity";
import { buildWords } from "../../src/ui/pages/runtime/build-words";
import { Frame, PagesBar, routeFor } from "../../src/ui/frame";
import type { PageEntry } from "../../src/ui/page-entry";
import { PAGES } from "../../src/ui/page-list";
import { useRead } from "../../src/ui/reading";
import { type Road, SESSION_PATH, STATUS_PATH, type Timers } from "../../src/ui/roads";
import { createStore, useSelect } from "../../src/ui/store";
import { createUiSettings, type UiSettings, UiSettingsContext } from "../../src/ui/ui-settings";
import { openPage, type Page, type PageElement } from "./kept/dom";

let page: Page;
beforeAll(() => {
  page = openPage();
});
afterAll(() => page.close());

const OLD = "a0a0a0a0";
const NEW = "b1b1b1b1";

/** What RPE 3.2.1.3.06 says of its builds while the extension has brought a new one: it runs its own, the new one is checked and waits for a turn to end. */
const OLD_BUILDS: BuildsStatus = {
  running: OLD,
  disk: NEW,
  broken: null,
  extension: NEW,
  agree: false,
  restart: "waiting",
  update: { build: NEW, stages: [{ stage: "arrived", state: "done", at: 1, why: null }, { stage: "checked", state: "done", at: 2, why: null }, { stage: "started", state: "done", at: 3, why: null }, { stage: "restart", state: "going", at: 4, why: null }] },
  words: "RPE runs build a0a0a0a0; build b1b1b1b1 passed its checks and RPE restarts onto it once the turn running ends.",
};

/**
 * Every route the drawer's frame, its bar of pages and the Runtime page's way to Update call, each answered as RPE 3.2.1.3.06 answers it
 * (its shapes, taken from `src/shared/api/index.ts` at v3.2.1.3.06-alpha). This list is FROZEN: it is what the way to update RPE may ask of
 * the oldest RPE a user can update from, and the Runtime page is the door out of a skew between the extension and RPE. A later build that
 * adds a call to that path, or reads a field these answers do not have, fails here; such a call belongs on another page, which an older
 * RPE may fail alone. The direct road's own probe (`STATUS_PATH`, `SESSION_PATH`) is on the path too and held below.
 */
const RPE_3_2_1_3_06: Readonly<Record<string, (body: unknown) => unknown>> = {
  "GET /api/v1/status": () => ({ name: "rpe", version: OLD, started: 1 }),
  "GET /api/v1/status/session": () => ({ session: null, webKey: null }),
  "GET /api/v1/status/extension": () => ({ registered: true, why: null, missing: [], stopped: null }),
  "GET /api/v1/settings/values": () => ({ values: {}, facts: [] }),
  "GET /api/v1/files-updates": () => ({
    waiting: 1,
    files: [{ chat: null, chats: [], path: "agents/narrator.md", level: "global", character: null, folder: null, shipped: "agents/narrator.md", hash: "h1", at: 5, since: 4, updates: 1, gone: false, untouched: false, base: true, added: 2, removed: 1, merge: { clean: true, conflicts: 0, same: false }, settled: null }],
  }),
  "GET /api/v1/settings": () => ({ chat: null, sections: [], files: [], settings: [], facts: [] }),
  "GET /api/v1/service": () => ({ runs: "service", unit: "rpe-ann.service", since: 1, listens: ["http://127.0.0.1:7777"], build: OLD, fellBack: null, restart: "waiting", memory: { holds: 1, heap: { used: 1, total: 1 }, outside: 0, buffers: 0, allocator: 0, peak: 1, threads: 1, kept: [], service: null } }),
  "GET /api/v1/service/log": () => ({ lines: [], kept: 0 }),
  "GET /api/v1/service/timings": () => ({ turns: 0, parts: [] }),
  "GET /api/v1/status/builds": () => ({ name: "rpe", version: OLD, started: 1, builds: OLD_BUILDS }),
  "POST /api/v1/update": (body) => {
    if (body !== undefined) throw new Error("RPE 3.2.1.3.06's Update takes no body.");
    return { ...OLD_BUILDS, restart: "restarting", words: "RPE restarts on build b1b1b1b1 now." };
  },
};

/** The stand-in and what the drawer is given beside it. */
interface OldRpe {
  asked: { key: string; body: unknown }[];
  /** Routes the stand-in adds or changes once it has taken the new build. */
  taken: Record<string, (body: unknown) => unknown>;
  client: RpeClient;
  settings: UiSettings;
  timers: Timers;
}

/** The stand-in RPE 3.2.1.3.06: what each call asked, and each answered as that build's router answers it (its refusal of a route it has not, `server.ts` there). */
function oldRpe(history?: (query: URLSearchParams) => Promise<{ status: number; text: string }>): OldRpe {
  const asked: { key: string; body: unknown }[] = [];
  const taken: Record<string, (body: unknown) => unknown> = {};
  const road: Road = {
    kind: "direct",
    async request(method, path, body) {
      const at = path.split("?")[0] ?? path;
      const key = `${method} ${at}`;
      const answer = taken[key] ?? RPE_3_2_1_3_06[key];
      asked.push({ key, body: body === undefined ? undefined : JSON.parse(body) });
      if (history && key === "GET /api/v1/status/changelog") return history(new URLSearchParams(path.split("?")[1]));
      if (answer === undefined) return { status: 404, text: JSON.stringify({ error: `RPE has no ${method} ${at}.` }) };
      return { status: 200, text: JSON.stringify(answer(body === undefined ? undefined : JSON.parse(body))) };
    },
    follow: async () => undefined,
    unfollow: async () => undefined,
    onLive: () => () => undefined,
    close: () => undefined,
  };
  const timers = { now: () => 10, setTimeout: () => 0, clearTimeout: () => undefined };
  const settings = createUiSettings(null);
  const connector: Connector = {
    connect: async () => ({ road, credential: { token: () => "page-token", renew: async () => false }, state: { phase: "direct", address: "http://127.0.0.1:7777" } }),
    canSwitch: false,
    missing: createStore(null),
    settings,
    timers,
    close: () => undefined,
  };
  return { asked, taken, client: createClient(connector), settings, timers };
}

/** A page that reads a route RPE 3.2.1.3.06 has not (it came in 3.2.2). */
function NewerPage() {
  const app = useApp();
  const kept = useRead(() => app.client.call("GET /api/v1/storage/chat", {}, { query: { chat: "c1" } }), []);
  return <p data-newer>{kept.value === null ? "Reading…" : "Read"}</p>;
}

/** A page that reads a field RPE 3.2.1.3.06 does not send, and throws on it. */
function ShapePage() {
  const app = useApp();
  const service = useRead(() => app.client.call("GET /api/v1/service", {}), []);
  return <p>{service.value === null ? "Reading…" : String(service.value.room.free.toFixed(0))}</p>;
}

const NEWER: PageEntry = { id: "newer", title: "Newer", icon: "hammer", shells: ["drawer"], needsChat: false, often: false, order: 900, render: () => <NewerPage /> };
const SHAPE: PageEntry = { id: "shape", title: "Shape", icon: "hammer", shells: ["drawer"], needsChat: false, often: false, order: 901, render: () => <ShapePage /> };

const words = (el: PageElement | null): string => (el?.textContent ?? "").replace(/\s+/g, " ").trim();

async function settled(): Promise<void> {
  for (let i = 0; i < 6; i++)
    await act(() => {
      const { promise, resolve } = Promise.withResolvers<void>();
      setTimeout(resolve, 2);
      return promise;
    });
}

/** The drawer's frame as `extension.tsx` mounts it (its bar of pages atop, the frame under it, its page settings following RPE), on `client`, opened on `start` (Live, as a first opening is). */
async function drawer(rpe: OldRpe, pages: readonly PageEntry[] = PAGES, start: Route = { page: "live", chat: "c1" }, recovery: { open(): void; ordinary?(): Promise<boolean> } | null = null, shell: UiApp["shell"] = "drawer") {
  const route = createStore<Route>(start);
  const app: UiApp = {
    shell,
    client: rpe.client,
    route,
    build: NEW,
    timers: rpe.timers,
    keptHost: () => {
      throw new Error("No kept view is opened here.");
    },
    kept: () => Promise.withResolvers<never>().promise,
    go: (next) => route.set(next),
  };
  const stopSettings = rpe.settings.follow(rpe.client);
  rpe.client.connect();
  function Shell() {
    const at = useSelect(route, (r) => r);
    return (
      <div class="lre rpe rpe-drawer">
        <div class="rpe-drawer-bar">
          <PagesBar place="drawer" current={at.page} disabled={() => false} go={(id) => app.go(routeFor(id, "c1", pages))} />
        </div>
        <RecoveryOpen.Provider value={recovery}><Frame route={at} pages={pages} /></RecoveryOpen.Provider>
      </div>
    );
  }
  const root = page.document.createElement("div");
  await act(() =>
    render(
      <UiSettingsContext.Provider value={rpe.settings}>
        <AppContext.Provider value={app}>
          <Shell />
        </AppContext.Provider>
      </UiSettingsContext.Provider>,
      root as unknown as HTMLElement,
    ),
  );
  await settled();
  const nav = (): PageElement => root.querySelector(".rpe-drawer-bar nav") as PageElement;
  return {
    root,
    route,
    nav,
    /** Taps a page by its title, in the bar or behind More, as a person does. */
    async tap(title: string): Promise<void> {
      const entries = (nav().querySelector(".lre-tabs") as PageElement).children;
      const inBar = entries.find((el) => words(el) === title);
      if (inBar !== undefined) await act(() => inBar.click());
      else {
        await act(() => (entries.at(-1) as PageElement).click());
        const listed = root.querySelector(".rpe-more-list")?.children.find((el) => words(el) === title);
        if (listed === undefined) throw new Error(`${title} is neither in the bar nor behind More`);
        await act(() => listed.click());
      }
      await settled();
    },
    button(text: string): PageElement {
      const found = root.querySelectorAll("button").filter((b) => words(b) === text);
      if (found.length === 0) throw new Error(`No button says “${text}”`);
      return found[0] as PageElement;
    },
    async close(): Promise<void> {
      stopSettings();
      await act(() => render(null, root as unknown as HTMLElement));
      rpe.client.close();
    },
  };
}

describe("the drawer against RPE 3.2.1.3.06", () => {
  test("the bar and the frame draw, Runtime opens with both builds named, and its Update sends what that RPE takes", async () => {
    const rpe = oldRpe();
    const shell = await drawer(rpe);
    expect(words(shell.nav())).toContain("Live");
    // What that RPE left waiting is said, read as it sends it (no moved files, no configs to carry).
    const notices = shell.root.querySelector(".rpe-notices");
    expect(words(notices)).toContain("1 updated file to review");
    expect(words(notices?.querySelector(".rpe-update button") ?? null)).toBe("Review");
    await shell.tap("Runtime");
    expect(shell.route.get().page).toBe("runtime");
    const runtime = shell.root.querySelector('[data-page="runtime"]');
    expect(runtime).not.toBeNull();
    const skew = shell.root.querySelector("[data-skew]");
    expect(skew?.getAttribute("data-skew")).toBe(`${OLD} ${NEW}`);
    expect(words(skew)).toContain(NEW);
    expect(words(runtime)).toContain(OLD_BUILDS.words);
    expect(words(runtime)).toContain(buildWords.legacy);
    expect(words(runtime)).not.toContain("older");
    expect(words(runtime)).toContain("rpe-ann.service");
    await act(() => shell.button("Update now").click());
    await settled();
    expect(rpe.asked.filter((a) => a.key === "POST /api/v1/update")).toEqual([{ key: "POST /api/v1/update", body: undefined }]);
    expect(words(runtime)).toContain("RPE restarts on build b1b1b1b1 now.");
    // Nothing on that path asked a route that RPE has not.
    expect(shell.root.querySelector("[data-page-failed]")).toBeNull();
    await shell.close();
  });

  test("a page that needs a newer route says so in its place with the way to Runtime, and the bar goes on working", async () => {
    const rpe = oldRpe();
    const shell = await drawer(rpe, [...PAGES, NEWER, SHAPE]);
    // The test's pages are not in the bar, which offers the shipped ones: the route goes to it as a tap would.
    await act(() => shell.route.set({ page: "newer" }));
    await settled();
    const failed = shell.root.querySelector('[data-page-failed="builds"]');
    expect(words(failed)).toContain("This page could not be shown");
    expect(words(failed)).toContain(buildWords.mismatch(OLD, NEW));
    expect(words(failed)).toContain("GET /api/v1/storage/chat");
    expect(words(shell.nav())).toContain("Live");
    await act(() => shell.button("Go to Runtime").click());
    await settled();
    expect(shell.route.get().page).toBe("runtime");
    expect(shell.root.querySelector('[data-page="runtime"]')).not.toBeNull();
    // RPE takes the new build; back on the page that failed, it is tried afresh and draws what it reads.
    rpe.taken["GET /api/v1/storage/chat"] = () => ({ standing: [], windows: [], turnWindows: { count: 0, bytes: 0 } });
    await act(() => shell.route.set({ page: "newer" }));
    await settled();
    expect(words(shell.root.querySelector("[data-newer]"))).toBe("Read");
    expect(shell.root.querySelector("[data-page-failed]")).toBeNull();
    // A page that throws on a field that RPE does not send fails alone too, and the bar takes the user on from it.
    await act(() => shell.route.set({ page: "shape" }));
    await settled();
    expect(words(shell.root.querySelector('[data-page-failed="builds"]'))).toContain("This page could not be shown");
    expect(words(shell.root.querySelector('[data-page-failed="builds"]'))).toContain("room");
    await shell.tap("Runtime");
    expect(shell.route.get().page).toBe("runtime");
    expect(shell.root.querySelector('[data-page="runtime"]')).not.toBeNull();
    expect(shell.root.querySelector("[data-page-failed]")).toBeNull();
    await shell.close();
  });

  test("the way to update RPE asks only what RPE 3.2.1.3.06 answers (the list is frozen)", async () => {
    const rpe = oldRpe();
    // Opened where it was left, on a page that reads nothing (the bar's own pages each read their own, and may fail alone); then to Runtime by the bar.
    const shell = await drawer(rpe, PAGES, { page: "nowhere" });
    await shell.tap("Runtime");
    await act(() => shell.button("Update now").click());
    await settled();
    await shell.close();
    const asked = [...new Set(rpe.asked.map((a) => a.key))].sort();
    const frozen = Object.keys(RPE_3_2_1_3_06);
    expect(asked.filter((key) => !frozen.includes(key))).toEqual([]);
    expect(asked).toContain("POST /api/v1/update");
    expect(asked).toContain("GET /api/v1/status/builds");
    expect([`GET ${STATUS_PATH}`, `GET ${SESSION_PATH}`].filter((key) => !frozen.includes(key))).toEqual([]);
  });
});

const currentKey = "a".repeat(64);
const waitingKey = "b".repeat(64);
const firstVersion = "7.2.3.9.99";
const nextVersion = "7.2.3.10.02";

function releases(version = nextVersion): BuildsStatus {
  const named = { series: "River", release: "Valley", build: "Birch" };
  const harness = { ...named, build: "Cedar", version: "4.2.1.2.01", commit: "f".repeat(40), tag: "v4.2.1.2.01-alpha" };
  const verified = (id: string, key: string, version: string): NonNullable<BuildsStatus["identities"]>["running"] => ({
    state: "verified", id, key, identity: { ...named, type: "alpha", commit: id.repeat(5), version, harness: { ...harness, type: "alpha" } },
  });
  return { ...OLD_BUILDS, identities: {
    running: verified(OLD, currentKey, firstVersion),
    waiting: verified(NEW, waitingKey, version),
    disk: verified(NEW, "c".repeat(64), version),
    extension: { state: "unverified", id: NEW },
  } };
}

function notes(version: string, next: string | null, text: string, caution?: string) {
  const sections = [{ kind: "text", text }];
  if (caution) sections.push({ kind: "upgrade", text: caution });
  return { status: 200, text: JSON.stringify({ items: [{ build: "Birch", date: "2 Apr 2030", version, type: "alpha", sections }], next }) };
}

const buildsRoute = "GET /api/v1/status/builds";
const buildsAnswer = (builds: BuildsStatus) => ({ name: "rpe", version: OLD, started: 1, builds });

test("Runtime reads database health only after builds agree and stays usable without the route", async () => {
  const rpe = oldRpe();
  const storage = "GET /api/v1/status/storage";
  const reads = () => rpe.asked.filter(a => a.key === storage);
  const shell = await drawer(rpe, PAGES, { page: "runtime" });
  const panel = () => shell.root.querySelector("[data-database-status]");
  try {
    expect(reads()).toHaveLength(0);
    expect(panel()).toBeNull();
    const current: BuildsStatus = { ...OLD_BUILDS, running: NEW, agree: true, restart: "none", update: null, words: "Updated" };
    rpe.taken[buildsRoute] = () => ({ ...buildsAnswer(current), version: NEW, started: 2 });
    rpe.taken[storage] = () => ({ mode: "local", status: "healthy", transport: "unix-socket", database: "rpe", imports: [] });
    await act(() => rpe.client.reconnect());
    await settled();
    expect(reads()).toHaveLength(1);
    expect(words(panel())).toContain("Local PostgreSQL (Healthy)");
    delete rpe.taken[storage];
    await act(() => shell.button("Refresh status").click());
    await settled();
    expect(reads()).toHaveLength(2);
    expect(panel()).toBeNull();
    expect(shell.root.querySelector("[data-page-failed]")).toBeNull();
    expect(shell.button("Update now")).toBeDefined();
  } finally { await shell.close(); }
});

test("page skew compares the paired Harness even at the same Engine commit", () => {
  const { running } = slots(releases());
  if (running.state !== "verified") throw new Error("Missing running fixture");
  expect(pagesDiffer(running, running)).toBe(false);
  const harness = { ...running.identity.harness, commit: "e".repeat(40) };
  expect(pagesDiffer({ ...running, identity: { ...running.identity, harness } }, running)).toBe(true);
});

test("Runtime reads only the verified selectors, puts every upgrade caution first and opens earlier notes on demand", async () => {
  const reads: string[] = [];
  const rpe = oldRpe(async query => {
    const cursor = query.get("cursor");
    reads.push(cursor ?? query.get("build") ?? "");
    if (query.get("build") === currentKey) {
      return cursor ? notes("7.2.3.9.98", null, "previous") : notes(firstVersion, "past", "<img src=x>## extra");
    }
    if (cursor === "middle") return notes("7.2.3.10.01", "stop", "between", "second caution");
    if (cursor === "stop") return notes(firstVersion, "past", "cutoff");
    return notes(nextVersion, "middle", "newest change", "first caution");
  });
  let builds = releases();
  rpe.taken[buildsRoute] = () => buildsAnswer(builds);
  const shell = await drawer(rpe, PAGES, { page: "runtime" });
  try {
    const body = () => words(shell.root.querySelector('[data-section="builds"]'));
    expect(reads.sort()).toEqual([currentKey, waitingKey, "middle", "stop"].sort());
    expect(body()).toContain("Valley · Build Birch");
    expect(body()).toContain("Valley · Build Cedar");
    expect(body()).toContain(OLD.repeat(5));
    expect(body()).toContain(buildWords.unverified);
    expect(shell.root.querySelector(".rpe-pair a")?.getAttribute("href")).toBe("https://github.com/TheLiquorPriest/RPHarness/blob/v4.2.1.2.01-alpha/CHANGELOG.md");
    expect(body()).toContain("<img src=x>## extra");
    expect(shell.root.querySelector(".rpe-notes img")).toBeNull();
    expect(body()).toMatch(/first caution.*second caution.*newest change.*between.*Update now/);
    expect(body()).not.toContain("cutoff");
    expect(body()).not.toContain("previous");
    await act(() => shell.root.querySelectorAll("summary").find(s => words(s) === buildWords.earlier)!.click());
    await settled();
    expect(body()).toContain("previous");
    expect(reads.at(-1)).toBe("past");
    builds = releases("7.2.3.9.97");
    await act(() => shell.button(buildWords.refresh).click());
    await settled();
    expect(body()).toContain(buildWords.rollback);
    expect(body()).not.toContain("newest change");
    expect(body()).not.toContain("previous");
    expect(reads.filter(v => v === waitingKey)).toHaveLength(1);
    expect(rpe.asked.some(a => a.key.startsWith("POST"))).toBe(false);
  } finally { await shell.close(); }
});

test("a long upgrade reads bounded batches and keeps cautions ahead of changes on continuation", async () => {
  let reads = 0;
  const rpe = oldRpe(async query => {
    if (query.get("build") === currentKey) return notes(firstVersion, null, "running notes");
    reads++;
    const patch = Number(query.get("cursor") ?? "6");
    return notes(`7.2.3.10.0${patch}`, patch > 1 ? String(patch - 1) : null, `change ${patch}`, `caution ${patch}`);
  });
  rpe.taken[buildsRoute] = () => buildsAnswer(releases("7.2.3.10.06"));
  const shell = await drawer(rpe, PAGES, { page: "runtime" });
  try {
    expect(reads).toBe(5);
    expect(words(shell.root)).toContain(buildWords.partial);
    await act(() => shell.button(buildWords.more).click());
    await settled();
    expect(reads).toBe(6);
    expect(words(shell.root)).not.toContain(buildWords.partial);
    expect(words(shell.root)).toMatch(/caution 6.*caution 1.*change 6.*change 1.*Update now/);
  } finally { await shell.close(); }
});

test("a lost Update stays unconfirmed through reconnect and the new process supplies its own history", async () => {
  const rpe = oldRpe(async query => notes(query.get("build") === currentKey ? firstVersion : nextVersion, null, "fresh notes"));
  const before = releases();
  rpe.taken[buildsRoute] = () => buildsAnswer(before);
  rpe.taken["POST /api/v1/update"] = () => { throw new Error("lost"); };
  const shell = await drawer(rpe, PAGES, { page: "runtime" });
  try {
    await act(() => shell.button("Update now").click());
    await settled();
    expect(words(shell.root)).toContain("Update unconfirmed");
    expect(words(shell.root)).toContain(recoveryWords.web);
    const ids = before.identities!;
    const after: BuildsStatus = { ...before, running: NEW, restart: "none", update: null, words: "Returned",
      identities: { ...ids, running: ids.waiting, waiting: { state: "unknown", id: null } } };
    rpe.taken[buildsRoute] = () => ({ ...buildsAnswer(after), version: NEW, started: 2 });
    // The health probe succeeded. The lost write must not disconnect sibling
    // requests. Simulate the actual restart that follows the lost response.
    expect(rpe.client.state.get().phase).toBe("direct");
    await act(() => rpe.client.reconnect());
    await settled();
    expect(words(shell.root)).toContain("Update unconfirmed");
    expect(words(shell.root.querySelector('[data-notes="running"]'))).toContain(nextVersion);
    expect(shell.root.querySelector("[data-skew]")).toBeNull();
    expect(rpe.asked.filter(a => a.key.startsWith("POST"))).toHaveLength(1);
  } finally { await shell.close(); }
});

test("a stale cursor discards partial history, rereads builds once and keeps the web recovery directions and Update", async () => {
  let count = 0;
  const rpe = oldRpe(async query => {
    if (query.get("build") === currentKey) return notes(firstVersion, null, "running notes");
    if (query.has("cursor")) return { status: 400, text: "{}" };
    if (++count === 1) return notes(nextVersion, "expired", "old partial");
    return { status: 404, text: "{}" };
  });
  rpe.taken[buildsRoute] = () => buildsAnswer(releases());
  const shell = await drawer(rpe, PAGES, { page: "runtime" }, null, "web");
  try {
    expect(rpe.asked.filter(a => a.key === buildsRoute)).toHaveLength(2);
    expect(words(shell.root)).not.toContain("old partial");
    expect(words(shell.root)).toContain("running notes");
    expect(words(shell.root)).toContain(buildWords.unavailable);
    expect(words(shell.root)).toContain(recoveryWords.web);
    expect(shell.button("Update now")).toBeDefined();
  } finally { await shell.close(); }
});

test("refresh cancels late history, rejects a wrong release and leaves a malformed identity without a link", async () => {
  const pending = Promise.withResolvers<ReturnType<typeof notes>>();
  const rpe = oldRpe(async query => query.get("build") === currentKey ? pending.promise : notes(firstVersion, null, "wrong release"));
  const builds = releases();
  rpe.taken[buildsRoute] = () => buildsAnswer(builds);
  const shell = await drawer(rpe, PAGES, { page: "runtime" });
  try {
    expect(words(shell.root)).toContain(buildWords.unavailable);
    expect(words(shell.root)).not.toContain("wrong release");
    rpe.taken[buildsRoute] = () => ({ ...buildsAnswer(builds), builds: { ...builds, identities: {
      running: { ...builds.identities?.running, identity: { harness: { tag: "../../bad" } } }, disk: null,
    } } });
    await act(() => shell.button(buildWords.refresh).click());
    pending.resolve(notes(firstVersion, null, "late release"));
    await settled();
    expect(words(shell.root)).not.toContain("late release");
    expect(words(shell.root)).toContain(buildWords.unverified);
    expect(shell.root.querySelector(".rpe-pair a")).toBeNull();
    expect(shell.button("Update now")).toBeDefined();
  } finally { await shell.close(); }
});

test("the drawer recovers outside the disabled frame, leaves the draft mounted and reconnects only after a confirmed result", async () => {
  const rpe = oldRpe();
  const observed: RecoveryObservation = {
    work: "busy", service: "running", heartbeat: "lost", readiness: "lost", action: "interrupt",
    maintenance: "none", checkedAt: 10, boot: "first", revision: "one",
  };
  const operations: RecoveryIntent[] = [];
  const link: RecoveryLink = {
    pending: () => false, cancel() {}, async ordinary() { return false; },
    async ask(intent) {
      operations.push(intent);
      if (intent === "status") return { kind: "status", observed, verified: true };
      if (intent === "prepare") return { kind: "prepared", challenge: { observed, nonce: "held", id: "receipt", document: "one", key: "public", route: {} as RecoveryRoute, expires: 30010 } };
      return { kind: "outcome", outcome: "recovered" };
    },
  };
  const trigger = { current: null };
  const app: UiApp = {
    client: rpe.client, route: createStore<Route>({ page: "live", chat: null }), shell: "drawer", timers: rpe.timers,
    keptHost: () => { throw new Error(); }, kept: () => Promise.withResolvers<never>().promise, go() {},
  };
  const root = page.document.createElement("div");
  const button = (text: string) => root.querySelectorAll("button").find((node) => words(node) === text)!;
  const tap = async (text: string) => { await act(() => button(text).click()); await settled(); };
  try {
    await act(() => render(
      <AppContext.Provider value={app}>
        <RecoveryStrip link={link} trigger={trigger} />
        <div inert><textarea /></div>
      </AppContext.Provider>, root as unknown as HTMLElement));
    await settled();
    const draft = root.querySelector("textarea")!;
    draft.value = "unfinished";
    button(recoveryWords.open).focus();
    await tap(recoveryWords.open);
    await tap(recoveryWords.action.interrupt);
    expect(words(root)).toContain(recoveryWords.risk);
    expect(operations).not.toContain("confirm");
    await tap(recoveryWords.cancel);
    expect(page.document.activeElement).toBe(button(recoveryWords.open));
    expect(operations).not.toContain("confirm");
    await tap(recoveryWords.open);
    await tap(recoveryWords.action.interrupt);
    expect(rpe.asked).toHaveLength(0);
    await tap(recoveryWords.confirm.interrupt);
    expect(operations.filter((intent) => intent === "confirm")).toHaveLength(1);
    expect(words(root)).toContain(recoveryWords.outcome.recovered);
    expect(rpe.client.state.get().phase).toBe("direct");
    expect(root.querySelector("textarea")).toBe(draft);
    expect(draft.value).toBe("unfinished");
    expect(rpe.asked.some((ask) => ask.key === "POST /api/v1/service/restart")).toBe(false);
  } finally {
    await act(() => render(null, root as unknown as HTMLElement));
    rpe.client.close();
  }
});

test("the compact strip stays on the first handshake, unknown relay, running relay and Direct", async () => {
  expect(RECOVERY_CSS).toMatch(/^\s*\.rpe-recovery-strip\{[^}]*flex-wrap:nowrap[;}]/);
  expect(RECOVERY_CSS).toContain(".rpe-recovery-strip .rpe-recovery-compact{min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}");
  const rpe = oldRpe();
  const state = createStore<ClientState>({ phase: "connecting" });
  let reads = 0;
  const link: RecoveryLink = {
    pending: () => false, cancel() {}, async ordinary() { return false; },
    async ask(op, timeout) {
      expect(op).toBe("status");
      expect(timeout).toBeGreaterThan(500);
      if (++reads < 3) return { kind: "error", reason: "monitor" };
      return { kind: "status", verified: true, observed: {
        service: "running", heartbeat: "advancing", readiness: "ready", work: "idle", action: "restart",
        checkedAt: 10, boot: "returned", maintenance: "none", revision: "next",
      } };
    },
  };
  let tick!: () => void;
  let elapsed = 0;
  const app: UiApp = {
    client: { ...rpe.client, state, subscriptions: createStore<"attached">("attached") }, route: createStore<Route>({ page: "live", chat: null }), shell: "drawer",
    timers: { now: () => 10 + elapsed, setTimeout(fn, ms) { tick = () => { elapsed += ms; fn(); }; return fn; }, clearTimeout() {} },
    keptHost: () => { throw new Error(); }, kept: () => Promise.withResolvers<never>().promise, go() {},
  };
  const root = page.document.createElement("div");
  const label = () => root.querySelector(".rpe-recovery-compact")!.textContent;
  try {
    await act(() => render(<AppContext.Provider value={app}><RecoveryStrip link={link} trigger={{ current: null }} /></AppContext.Provider>, root as unknown as HTMLElement));
    await settled();
    expect(label()).toBe("Reconnecting · Unknown");
    await act(() => state.set({ phase: "relay", why: "busy" }));
    await settled();
    expect(reads).toBe(2);
    expect(label()).toBe("Relay · Unknown");
    await act(() => tick());
    await settled();
    expect(label()).toBe("Relay · Running");
    await act(() => state.set({ phase: "direct", address: "https://engine.example" }));
    expect(label()).toBe("Direct · Running");
    expect(elapsed).toBeLessThan(1000);
    expect(reads).toBe(3);
  } finally {
    await act(() => render(null, root as unknown as HTMLElement));
    rpe.client.close();
  }
});

test("Update can race the first monitor read and a reconnect without stranding the closed strip or polling an ordinary account", async () => {
  const rpe = oldRpe();
  const state = createStore<ClientState>({ phase: "relay", why: "started" });
  const operations: RecoveryIntent[] = [];
  const timers = new Set<() => void>();
  const reading = Promise.withResolvers<void>();
  const link: RecoveryLink = {
    pending: () => false, cancel() {}, async ordinary() { return false; },
    async ask(intent) {
      operations.push(intent);
      if (operations.length === 1) return { kind: "error", reason: "unpaired" };
      if (operations.length === 2) {
        await reading.promise;
        return { kind: "error", reason: "monitor" };
      }
      if (operations.length === 3) return { kind: "error", reason: "unenrolled" };
      return { kind: "status", verified: true, observed: {
        service: "running", heartbeat: "advancing", readiness: "ready", work: "idle", action: "restart",
        checkedAt: 10, boot: "returned", maintenance: "none", revision: "next",
      } };
    },
  };
  const app: UiApp = {
    client: { ...rpe.client, state }, route: createStore<Route>({ page: "live", chat: null }), shell: "drawer",
    timers: { now: () => 10, setTimeout(fn) { timers.add(fn); return fn; }, clearTimeout(fn) { timers.delete(fn as () => void); } },
    keptHost: () => { throw new Error(); }, kept: () => Promise.withResolvers<never>().promise, go() {},
  };
  const root = page.document.createElement("div");
  const reconnect = () => {
    state.set({ phase: "connecting" });
    state.set({ phase: "relay", why: "returned" });
  };
  try {
    await act(() => render(<AppContext.Provider value={app}><RecoveryStrip link={link} trigger={{ current: null }} />
    </AppContext.Provider>, root as unknown as HTMLElement));
    await settled();
    expect(timers.size).toBe(1);
    await act(() => { for (const tick of [...timers]) tick(); });
    await act(reconnect);
    expect(operations).toEqual(["status", "status"]);
    reading.resolve();
    await settled();
    expect(operations).toHaveLength(3);
    expect(timers.size).toBe(0);
    await act(() => state.set({ phase: "relay", why: "still here" }));
    expect(operations).toHaveLength(3);
    expect(words(root)).toContain(recoveryWords.unknown);
    await act(reconnect);
    await settled();
    expect(words(root)).toContain(recoveryWords.state.running);
    expect(operations).toEqual(["status", "status", "status", "status"]);
  } finally {
    await act(() => render(null, root as unknown as HTMLElement));
    expect(timers.size).toBe(0);
    rpe.client.close();
  }
});

test("a failed explicit reconnect unlocks fresh review for the same healthy idle boot, never an automatic restart", async () => {
  const rpe = oldRpe();
  const state = createStore<ClientState>({ phase: "failed", error: "offline" });
  const operations: RecoveryIntent[] = [];
  let now = 10;
  let pending = false;
  let ordinary = false;
  let maintenance: RecoveryObservation["maintenance"] = "none";
  let revision = "first";
  const link: RecoveryLink = {
    pending: () => pending, cancel() {}, async ordinary() { return false; },
    async ask(intent) {
      operations.push(intent);
      const observed: RecoveryObservation = {
        service: "running", heartbeat: "advancing", readiness: "ready", work: "idle", action: "restart",
        checkedAt: now, boot: "one", maintenance, revision,
      };
      if (intent === "status") return { kind: "status", observed, verified: true };
      if (intent === "prepare") return { kind: "prepared", challenge: { observed, nonce: "held", id: "receipt", document: "one", key: "public", route: {} as RecoveryRoute, expires: now + 30000 } };
      pending = true;
      return { kind: "outcome", outcome: "unknown" };
    },
  };
  const trigger = { current: null };
  const timers = new Set<() => void>();
  const app: UiApp = {
    client: { ...rpe.client, state, reconnect() { state.set({ phase: "connecting" }); state.set({ phase: "failed", error: "offline" }); } },
    route: createStore<Route>({ page: "live", chat: null }), shell: "drawer",
    timers: { now: () => now, setTimeout(fn) { timers.add(fn); return fn; }, clearTimeout(fn) { timers.delete(fn as () => void); } },
    keptHost: () => { throw new Error(); }, kept: () => Promise.withResolvers<never>().promise, go() {},
  };
  const root = page.document.createElement("div");
  const button = (text: string) => root.querySelectorAll("button").find((node) => words(node) === text);
  const tap = async (text: string) => { await act(() => button(text)!.click()); await settled(); };
  try {
    await act(() => render(
      <AppContext.Provider value={app}>
        <RecoveryStrip link={link} trigger={trigger} onOrdinary={(ok) => { ordinary = ok; }} />
      </AppContext.Provider>, root as unknown as HTMLElement));
    await settled();
    button(recoveryWords.open)!.focus();
    await tap(recoveryWords.open);
    expect(button(recoveryWords.action.restart)).toBeUndefined();
    await tap(recoveryWords.reconnect);
    expect(operations).toEqual(["status", "status"]);
    expect(button(recoveryWords.action.restart)).toBeDefined();
    maintenance = "migration";
    await tap(recoveryWords.check);
    expect(button(recoveryWords.action.restart)).toBeUndefined();
    maintenance = "none";
    revision = "second";
    now += 30000;
    await act(() => { for (const callback of [...timers]) callback(); });
    await settled();
    expect(operations.at(-1)).toBe("status");
    expect(button(recoveryWords.action.restart)).toBeUndefined();
    await tap(recoveryWords.reconnect);
    await tap(recoveryWords.action.restart);
    expect(operations).not.toContain("confirm");
    await tap(recoveryWords.confirm.restart);
    expect(words(root)).toContain(recoveryWords.outcome.unknown);
    await tap(recoveryWords.status);
    expect(words(root)).toContain(recoveryWords.pending);
    expect(words(root)).toContain(recoveryWords.state.running);
    expect(button(recoveryWords.action.restart)).toBeUndefined();
    await act(() => state.set({ phase: "relay", why: "returned" }));
    await tap(recoveryWords.receipt);
    expect(operations.at(-1)).toBe("outcome");
    expect(operations.filter((op) => op === "confirm")).toHaveLength(1);
    expect(ordinary).toBe(false);
  } finally {
    await act(() => render(null, root as unknown as HTMLElement));
    expect(timers.size).toBe(0);
    rpe.client.close();
  }
});

test("only a freshly verified ordinary drawer can invoke the existing live service restart", async () => {
  const rpe = oldRpe();
  const read = RPE_3_2_1_3_06["GET /api/v1/service"]!;
  rpe.taken["GET /api/v1/service"] = () => ({ ...(read(undefined) as object), restart: "none" });
  rpe.taken["POST /api/v1/service/restart"] = () => OLD_BUILDS;
  let opened = 0;
  let allowed = false;
  const shell = await drawer(rpe, PAGES, { page: "runtime" }, {
    open() { opened++; },
    async ordinary() { return allowed; },
  });
  const calls = () => rpe.asked.filter((a) => a.key === "POST /api/v1/service/restart");
  try {
    await act(() => shell.button("Restart").click());
    await settled();
    expect(opened).toBe(1);
    expect(calls()).toHaveLength(0);
    allowed = true;
    await act(() => shell.button("Restart").click());
    await settled();
    expect(calls()).toHaveLength(1);
  } finally { await shell.close(); }
});
