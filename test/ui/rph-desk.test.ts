// 4.1.1 W3–W4. Mounted host slots and drawer lifetime around RPH's kit.
import { expect, test } from "bun:test";
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { connectRphDaemon, type EntryRecord, type PendingApproval, type SessionSnapshot, type SessionSummary } from "rp-harness/client";
import { useConversationRead } from "rp-harness/ui";
import { CHAT } from "./recorded";
import { previewLink } from "../../dev/preview/ui/mock-rph";
import { handTimers } from "./kept/bed";
import type { RelayChannel } from "../../src/ui/roads";
import { AppContext, type UiApp, useApp } from "../../src/ui/app";
import { DrawerPages } from "../../src/ui/frame";
import type { PageEntry } from "../../src/ui/page-entry";
import { useEffect } from "preact/hooks";
import { createClient, extensionConnector, type RpeClient } from "../../src/ui/client";
import { createStore } from "../../src/ui/store";
import { inScope, RphChatDesk, sessionQuery, threadTitle } from "../../src/ui/rph/desk";
import { rpeSlots } from "../../src/ui/rph/slots";
import { RpeDaemonProvider, useRpeDaemon } from "../../src/ui/rph/use-rpe-daemon";
import { openPage } from "./kept/dom";

test("a worded receipt undoes once and the preview identifies the affected record", async () => {
  const dom = openPage();
  const root = document.body;
  const reply = Promise.withResolvers<unknown>();
  const writes: string[] = [];
  const client = {
    async rawJson<T>(method: string, path: string) {
      if (method === "GET") return { change: 7, undone: false } as T;
      writes.push(method + " " + path);
      return await reply.promise as T;
    },
  };
  const slots = rpeSlots(client);
  const session = {} as SessionSnapshot;
  const receipt = { changes: [7], worded: [{ change: 7, op: "rename", words: "Named the lighthouse" }] };
  const entry = { id: 3, model: [{ role: "toolResult", toolName: "places", details: { receipt } }] } as unknown as EntryRecord;
  const call = { id: 2, model: [{ role: "assistant", content: [{ type: "toolCall", id: "a", name: "places" }] }] } as unknown as EntryRecord;
  expect(slots.renderToolCard!(call, session, new Map())).toBeNull();
  expect(slots.renderToolCard!({ ...entry, model: [] }, session)).toBeNull();
  expect(slots.renderHeaderBadges!(session)).toBeNull();
  const roll = { ...entry, model: [], data: { trial: { roll: 12, target: 11, margin: 1, outcome: "Hit" } } } as unknown as EntryRecord;
  expect(slots.renderToolCard!(call, session, new Map([["a", roll]]))).toBeTruthy();
  const approval = { tool: "write", args: { path: "places/beacon", name: "West light" } } as PendingApproval;
  try {
    await act(() => render(h("div", null, slots.renderToolCard!(call, session, new Map([["a", entry]])), slots.renderApprovalPreview!(approval, session)), root));
    expect(root.textContent).toContain("It changed: places");
    expect(root.textContent).toContain("Named the lighthouse");
    expect(root.textContent).toContain("change #7");
    expect(root.textContent).toContain("write → places/beacon");
    expect(root.textContent).toContain("West light");
    const button = dom.document.querySelector("button")!;
    expect(button.textContent).toBe("Undo");
    await act(() => button.click());
    expect(button.textContent).toBe("Undoing…");
    await act(async () => { reply.resolve({ undone: [7] }); await reply.promise; });
    expect(writes).toEqual(["POST /api/v1/rph/changes/7/undo"]);
    expect(root.textContent).toContain("Undone");
    expect(dom.document.querySelector("button")).toBeNull();
  } finally {
    await act(() => render(null, root));
    dom.close();
  }
});

test("the assistant scopes both the request and the selected session", () => {
  const here: SessionSummary = { scope: { chat: "bay" }, kind: "assistant", id: "one",
    title: "Harbor", createdAt: 1, updatedAt: 1, archived: false };
  const free = { ...here, scope: {} };
  expect(threadTitle({ ...here, title: "talk-173ab42c-3290-4123-a5a9-ae22bdef8171" })).toMatch(/^Assistant Thread · \d\d\/\d\d\/\d{4}$/);
  expect(inScope(here, "bay", "chat", "assistant")).toBeTrue();
  expect(inScope(here, "port", "chat", "assistant")).toBeFalse();
  expect(inScope(here, "bay", "none", "assistant")).toBeFalse();
  expect(inScope(free, "bay", "none", "assistant")).toBeTrue();
  expect(inScope(free, "bay", "chat", "assistant")).toBeFalse();
  expect(inScope(free, null, "none", "job")).toBeFalse();
  expect(sessionQuery("assistant", "bay", "none", 12).scope).toEqual({ chatNone: true });
});

test("twenty drawer switches retain one catalog and six mounted pages, then close once", async () => {
  const dom = openPage();
  const visible = createStore(true);
  const timers = handTimers();
  let starts = 0, links = 0;
  const channel = {
    async start() {
      starts++;
      return { missing: [], facts: { token: "test", expiresInMs: 60000, addresses: [], build: "b", pageSettings: {} } };
    },
    onUpdates: () => () => {}, onPermissions: () => () => {},
  } as unknown as RelayChannel;
  const signals: AbortSignal[] = [];
  let closed = 0, mounted = 0;
  const client = { ...createClient(extensionConnector(channel, {
    timers, fetch: async () => { throw Error("Unexpected fetch"); }, openSocket: () => { throw Error("Unexpected socket"); },
  })), visible };
  async function connect({ signal }: { signal?: AbortSignal }) {
    signals.push(signal!);
    const catalog = await connectRphDaemon({ signal, openLink: () => { links++; return previewLink(); } });
    return { ...catalog, async close() { closed++; await catalog.close(); } };
  }
  function Desk({ id }: { id: string }) {
    const { catalog } = useRpeDaemon(useApp().client);
    useEffect(() => { mounted++; }, []);
    return h("div", null, catalog ? "Ready " + id : "Paused");
  }
  const pages: PageEntry[] = ["assistant", "live", "jobs", "sessions", "play", "gm"].map(id => ({
    id, title: id, icon: "layers", shells: ["drawer"], often: true, order: 1, needsChat: true,
    render: () => h(Desk, { id }),
  }));
  const app: UiApp = {
    client, shell: "drawer", timers, route: createStore({ page: "assistant" }),
    keptHost() { throw Error("Unexpected widget"); }, async kept() { throw Error("Unexpected widget"); }, go() {},
  };
  try {
    for (let i = 0; i <= 20; i++) {
      const page = pages[i % pages.length]!.id;
      await act(() => render(h(AppContext.Provider, { value: app },
        h(RpeDaemonProvider, { client, connect }, h(DrawerPages, { route: { page, chat: "bay" }, pages }))), document.body));
      if (!i) {
        for (let n = 0; n < 10 && !document.body.textContent?.includes("Ready"); n++)
          await act(async () => { await Bun.sleep(1); });
      }
      expect(document.body.textContent).toContain("Ready " + page);
    }
    await act(() => visible.set(false));
    expect(mounted).toBe(6);
    expect(signals).toHaveLength(1);
    expect(links).toBe(1);
    expect(starts).toBe(1);
    expect(timers.waiting()).toBe(1);
    expect(signals[0]?.aborted).toBeFalse();
    expect(closed).toBe(0);
  } finally {
    await act(() => render(null, document.body));
    client.close();
    dom.close();
  }
  expect(timers.waiting()).toBe(0);
  expect(closed).toBe(1);
  expect(signals[0]?.aborted).toBeTrue();
});

test("the library and New remain usable through a stalled and failed passive open", async () => {
  const dom = openPage();
  const root = document.body;
  const client = { state: createStore({ phase: "direct" }), rphTransport: async () => ({}) } as unknown as RpeClient;
  const failure = Promise.withResolvers<never>();
  let reads = 0, workers = 0;
  async function connect({ signal }: { signal?: AbortSignal }) {
    const catalog = await connectRphDaemon({ signal, openLink: previewLink });
    return { ...catalog, openSession: async () => { workers++; throw Error("Unexpected worker"); },
      readConversation: async () => { reads++; return failure.promise; } };
  }
  try {
    await act(() => render(h(AppContext.Provider, { value: { client } as UiApp },
      h(RpeDaemonProvider, { client, connect }, h(RphChatDesk, {
        kindFilter: "assistant", mode: "assistant", scopeFilter: "chat", chat: CHAT,
      }))), root));
    for (let i = 0; i < 15 && !reads; i++) await act(async () => { await Bun.sleep(1); });
    expect(reads).toBe(1);
    const library = dom.document.querySelector("nav")!;
    expect(library.textContent).toContain("The missing tide tables");
    expect(library.textContent).toContain("This ChatGeneral");
    await act(async () => { failure.reject(Error("rph.session(private): did not become live")); await Bun.sleep(0); });
    expect(root.textContent).toContain("This conversation could not be opened.");
    expect(root.textContent).not.toContain("rph.session(");
    expect(dom.document.querySelector("nav")).toBe(library);
    expect(library.textContent).toContain("+ New");
    await act(() => Array.from(library.querySelectorAll("button")).find(b => b.textContent === "The missing tide tables")!.click());
    await act(async () => { await Bun.sleep(1); });
    expect(reads).toBe(2);
    expect(workers).toBe(0);
  } finally { await act(() => render(null, root)); dom.close(); }
});

test("the Chord reader opens without a worker and acquires one on the first send", async () => {
  const dom = openPage();
  const catalog = await connectRphDaemon({ openLink: previewLink });
  let opens = 0;
  const source = { ...catalog, openSession: (id: string) => { opens++; return catalog.openSession(id); } };
  let current: ReturnType<typeof useConversationRead>["client"];
  function Reader() {
    current = useConversationRead(source, "lamp-" + CHAT).client;
    return null;
  }
  try {
    await act(() => render(h(Reader, null), document.body));
    for (let i = 0; i < 15 && !current; i++) await act(async () => { await Bun.sleep(1); });
    expect(current!.getSnapshot().contextInventory.tokens).toBeGreaterThan(0);
    expect(current!.isReadOnly).toBeTrue();
    expect(opens).toBe(0);
    const sent = await current!.submit({ text: "Keep the light burning." });
    expect(sent.conversationId).toBe(current!.getSnapshot().view.conversation.id);
    expect(current!.isReadOnly).toBeFalse();
    expect(opens).toBe(1);
  } finally {
    await act(() => render(null, document.body));
    dom.close();
    await catalog.close();
  }
});
