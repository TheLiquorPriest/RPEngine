// Build 5 §5.3. Mount the real extension, including the HUD over the chat
// and the registered Live page, on the kept shell's in-memory DOM.
import { expect, test } from "bun:test";
import { act } from "preact/test-utils";
import { mount, type Mounted, type ShellMount } from "../../src/ui/extension";
import type { BoardRead } from "../../src/shared/board";
import type { RelayChannel } from "../../src/ui/roads";
import { handTimers } from "./kept/bed";
import { openPage, PageElement } from "./kept/dom";
import { board, trace } from "./kept/play/bed";
import { CHAT, recordedView } from "./kept/play/recorded";

const view = await recordedView();
function active(chat = CHAT, through = 2) {
  const cut = board(chat, "turn-1", "run-1", "gen", through);
  return { ...cut, access: "a".repeat(64), waiting: { rev: cut.waitingRev!, items: [] } };
}

for (const delayed of [true, false]) test(`HUD and Live share a ${delayed ? "delayed" : "ready"} follow and first page`, async () => {
  const dom = openPage();
  const timers = handTimers();
  const step = async (run: () => void = () => {}) => {
    await act(run);
    await act(async () => { await new Promise<void>(resolve => setImmediate(resolve)); timers.advance(200); });
  };
  const root = document.createElement("div");
  const pill = document.createElement("div");
  document.body.append(root, pill);
  const bounds = PageElement.prototype.getBoundingClientRect;
  PageElement.prototype.getBoundingClientRect = function () { return { ...bounds.call(this), width: 1170 }; };
  Object.defineProperty(dom.document.documentElement, "clientHeight", { value: 800 });
  const observer = globalThis.IntersectionObserver;
  let show!: (shown: boolean) => void;
  Object.assign(globalThis, { IntersectionObserver: class {
    constructor(cb: IntersectionObserverCallback) {
      show = shown => cb([{ isIntersecting: shown, intersectionRatio: +shown } as IntersectionObserverEntry], this as unknown as IntersectionObserver);
    }
    observe() {}
    disconnect() {}
  } });
  const join = Promise.withResolvers<void>();
  const followed: string[] = [];
  const released: string[] = [];
  const requests: string[] = [];
  type Cut = BoardRead & { activeComplete?: boolean };
  const pages: ((cut: Cut) => void)[] = [];
  let disconnect = false;
  const readers = () => requests.filter(p => p.includes("/board-reader?"));
  let emit!: Parameters<RelayChannel["onUpdates"]>[0];
  let permissions!: Parameters<RelayChannel["onPermissions"]>[0];
  const road: RelayChannel = {
    async start() { return { facts: { token: "page", expiresInMs: 100000, addresses: [], build: "one", pageSettings: {} }, missing: [] }; },
    onUpdates(fn) { emit = fn; return () => {}; },
    onPermissions(fn) { permissions = fn; return () => {}; },
    async closeDrawer() { return true; },
    async follow(chat) { followed.push(chat); if (chat === CHAT) await join.promise; },
    async unfollow(chat) { released.push(chat); },
    async request({ path }) {
      requests.push(path);
      if (disconnect && path.endsWith("/board")) {
        disconnect = false;
        throw Error("Connection lost");
      }
      const chat = path.includes("brook") ? "brook" : CHAT;
      const { access, scope } = active(chat);
      const body = path.endsWith("/board") ? await new Promise(resolve => pages.push(resolve))
        : path.includes("/board-reader?") ? { user: "quill", access, scope, chat }
        : path.endsWith("/state") ? { ...view, chatId: chat }
        : path.includes("/settings/values") ? { values: {}, facts: [] }
        : path.endsWith("/connections") ? { connections: [] }
        : path.endsWith("/updates") ? { waiting: [], settings: [], moved: [] } : {};
      return { status: 200, headers: {}, body: JSON.stringify(body) };
    },
  };
  let chatId: string | null = CHAT;
  let change!: () => void;
  const ctx = {
    getActiveChat: () => ({ chatId }),
    dom: { addStyle: () => () => {} },
    events: { on(_: string, handler: () => void) { change = handler; return () => {}; } },
    ui: { events: { getDrawerState: () => ({ open: false }), onDrawerChange: () => () => {} } },
  } as unknown as ShellMount["ctx"];
  let shell!: Mounted;
  let remove: void | (() => void) = undefined;
  try {
    if (!delayed) join.resolve();
    await step(() => {
      shell = mount({ root, ctx, road }, { timers, fetch: async () => { throw Error(); }, openSocket() { throw Error(); } });
      shell.open({ page: "live", chat: CHAT });
      const hud = shell.surfaces.current().find(s => s.key.startsWith("hud:"));
      if (hud?.placement !== "float-widget") throw Error("No HUD");
      remove = hud.render({ root: pill, setSize() {}, setFullscreen() {}, setVisible() {}, destroy() {} });
    });
    expect(readers()).toHaveLength(0);
    expect(pages).toHaveLength(delayed ? 0 : 1);
    if (!delayed) {
      const event = trace(CHAT, 2, { kind: "workflow", workflow: "one", by: "chosen", phase: "draft" });
      if (event.kind !== "trace") throw Error("Missing trace");
      event.data.path = active().scope;
      emit([{ chat: CHAT, events: [event] }], false);
    }
    await step(() => show(true));
    expect(pages).toHaveLength(delayed ? 0 : 1);
    await step(() => join.resolve());
    expect(followed.filter(c => c === CHAT)).toHaveLength(1);
    expect(readers()).toHaveLength(1);
    expect(pages).toHaveLength(1);
    await step(() => pages[0](active(CHAT, 1)));
    expect(pill.textContent).toContain("Stop");
    expect(root.querySelector("[data-board-row]")).not.toBeNull();
    if (!delayed) expect(root.querySelectorAll("[data-board-row]").length).toBeGreaterThan(1);
    expect(pages).toHaveLength(1);

    await step(() => emit([], true));
    expect(pages).toHaveLength(2);
    expect(pill.textContent).not.toContain("Stop");
    await step(() => {
      for (let seq = 1; seq <= 20; seq++) emit([{ chat: CHAT, events: [{ chat: CHAT, seq, at: seq, kind: "state", data: {} }] }], false);
      pages[1](active());
    });
    expect(pill.textContent).not.toContain("Stop");
    expect(pages).toHaveLength(3);
    await step(() => pages[2]({ ...active(), activeComplete: true, gaps: [{ reason: "unknown" }], next: "older", more: true }));
    expect(pill.textContent).toContain("Stop");
    if (delayed) {
      await step(() => emit([], true));
      await step(() => show(false));
      await step(() => pages[3](active()));
      expect(pill.textContent).toContain("Stop");
      expect(released).not.toContain(CHAT);
      const before = readers().length;
      await step(() => { chatId = "brook"; change(); });
      expect(released).toContain(CHAT);
      expect(pages).toHaveLength(5);
      expect(readers()).toHaveLength(before);
      await step(() => show(true));
      expect(readers().at(-1)).toContain("brook");
      expect(pages).toHaveLength(5);
      await step(() => pages[4](active("brook")));
      expect(root.querySelector("[data-board-row]")).not.toBeNull();
    } else {
      await step(() => emit([], true));
      await step(() => permissions([{ permission: "chat", why: "Denied" }]));
      await step(() => pages[3](active()));
      expect(pill.textContent).not.toContain("Stop");
      expect(root.querySelector("[data-board-row]")).toBeNull();
      await step(() => permissions([]));
      expect(pages).toHaveLength(5);
      await step(() => pages[4]({ ...active(), activeComplete: false, more: true, next: "partial" }));
      expect(pill.textContent).not.toContain("Stop");
      disconnect = true;
      await step(() => emit([], true));
      expect(pages).toHaveLength(5);
      await step(() => timers.advance(1000));
      expect(followed.filter(c => c === CHAT)).toHaveLength(2);
      expect(pages).toHaveLength(6);
      await step(() => pages[5](active()));
      expect(pill.textContent).toContain("Stop");
      expect(root.querySelector("[data-board-row]")).not.toBeNull();
    }
    await step(() => { chatId = null; change(); });
    expect(released).toContain(delayed ? "brook" : CHAT);
  } finally {
    await act(() => { remove?.(); shell?.unmount(); });
    PageElement.prototype.getBoundingClientRect = bounds;
    if (observer) globalThis.IntersectionObserver = observer;
    else Reflect.deleteProperty(globalThis, "IntersectionObserver");
    dom.close();
    expect(dom.listening()).toBe(0);
  }
});
