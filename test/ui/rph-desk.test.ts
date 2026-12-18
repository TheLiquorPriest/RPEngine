// 4.1.1 W3–W4. Mounted host slots and drawer lifetime around RPH's kit.
import { expect, test } from "bun:test";
import { h, render } from "preact";
import { act } from "preact/test-utils";
import type { CatalogClient, EntryRecord, PendingApproval, SessionSnapshot, SessionSummary } from "rp-harness/client";
import { drawerClient } from "../../src/ui/extension";
import type { RpeClient } from "../../src/ui/client";
import { createStore } from "../../src/ui/store";
import { inScope, sessionPath } from "../../src/ui/rph/desk";
import { rpeSlots } from "../../src/ui/rph/slots";
import { useRpeDaemon } from "../../src/ui/rph/use-rpe-daemon";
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
  const slots = rpeSlots(client, "bay", true);
  const session = {} as SessionSnapshot;
  const receipt = { changes: [7], worded: [{ change: 7, op: "rename", words: "Named the lighthouse" }] };
  const entry = { id: 3, model: [{ role: "toolResult", toolName: "places", details: { receipt } }] } as unknown as EntryRecord;
  const approval = { tool: "write", args: { path: "places/beacon", name: "West light" } } as PendingApproval;
  try {
    await act(() => render(h("div", null, slots.renderToolCard!(entry, session), slots.renderApprovalPreview!(approval, session)), root));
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
  expect(inScope(here, "bay", "chat", "assistant")).toBeTrue();
  expect(inScope(here, "port", "chat", "assistant")).toBeFalse();
  expect(inScope(here, "bay", "none", "assistant")).toBeFalse();
  expect(inScope(free, "bay", "none", "assistant")).toBeTrue();
  expect(inScope(free, "bay", "chat", "assistant")).toBeFalse();
  expect(inScope(free, null, "none", "job")).toBeFalse();
  expect(sessionPath("assistant", "bay", "none", 12)).toContain("chat=none");
});

test("a hidden drawer releases the daemon and reopens once on the current road", async () => {
  const dom = openPage();
  const visible = createStore(false);
  const state = createStore({ phase: "relay" });
  const signals: AbortSignal[] = [];
  const client = drawerClient({ state, rphTransport: async () => ({ road: { kind: state.get().phase } }) } as unknown as RpeClient,
    visible, createStore({ page: "assistant" }));
  async function connect({ signal }: { signal?: AbortSignal }) {
    signals.push(signal!);
    return {} as CatalogClient;
  }
  function Desk() {
    const { catalog, direct } = useRpeDaemon(client, connect);
    return h("div", null, catalog ? direct ? "Direct" : "Relay" : "Paused");
  }
  const show = async (value: boolean) => {
    await act(() => visible.set(value));
    await act(async () => { await Promise.resolve(); });
  };
  try {
    await act(() => render(h(Desk, {}), document.body));
    expect(signals).toHaveLength(0);
    await show(true);
    expect(document.body.textContent).toBe("Relay");
    await show(false);
    expect(signals[0]?.aborted).toBeTrue();
    await act(() => state.set({ phase: "direct" }));
    expect(signals).toHaveLength(1);
    await show(true);
    expect(document.body.textContent).toBe("Direct");
    expect(signals).toHaveLength(2);
  } finally {
    await act(() => render(null, document.body));
    client.close();
    dom.close();
  }
  expect(signals[1]?.aborted).toBeTrue();
});
