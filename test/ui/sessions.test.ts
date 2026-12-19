// PLAN §2A. Actor Studio scopes the first and every earlier page in the catalog.
import { describe, expect, test } from "bun:test";
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { connectRphDaemon, type CatalogClient, type SessionSummary } from "rp-harness/client";
import { previewLink } from "../../dev/preview/ui/mock-rph";
import { AppContext, type UiApp } from "../../src/ui/app";
import type { RpeClient } from "../../src/ui/client";
import { createStore } from "../../src/ui/store";
import { RpeDaemonProvider } from "../../src/ui/rph/use-rpe-daemon";
import { castNames } from "../../src/ui/rph/actors";
import { SessionsPage, standingLabel, studioPage } from "../../src/ui/pages/sessions";
import { CallsLine } from "../../src/ui/pages/run-usage";
import { openPage } from "./kept/dom";
import { CHAT } from "./recorded";
import { expand, textOf } from "./vnodes";

describe("Sessions", () => {
  test("standing, assistant and story pages all bind the selected chat and cursor", async () => {
    const queries: unknown[] = [];
    const client = { async listSessions(query: unknown) { queries.push(query); return []; } } as unknown as CatalogClient;
    const before = { updatedAt: 7, id: "prior" };
    for (const kind of ["standing", "assistant", "story"] as const) {
      await studioPage(client, "harbor", kind, 12, before);
      expect(queries.at(-1)).toEqual({ kind, scope: { chat: "harbor" }, before, limit: 12, archived: false });
    }
  });

  test("a run says its calls against the limit", () => {
    expect(textOf(expand(h(CallsLine, { calls: 7, limit: 40 })))).toBe("7 of 40 calls");
    expect(textOf(expand(h(CallsLine, { calls: 40, limit: 40 })))).toBe("40 of 40 calls (the limit)");
    expect(textOf(expand(h(CallsLine, { calls: 1, limit: null })))).toBe("1 call");
  });

  test("migrated standing sessions fold under the current story seats and still open by original id", async () => {
    const dom = openPage();
    const opened: string[] = [];
    const client = { state: createStore({ phase: "direct" }), rphTransport: async () => ({}),
      call: async () => ({ chat: CHAT, characters: [] }) } as unknown as RpeClient;
    const app = { client, go({ at }) { opened.push(at![0]); } } as UiApp;
    const row: SessionSummary = { id: "prior", title: "Pilot", kind: "standing", scope: { chat: CHAT, key: "st-character-c-25" },
      createdAt: 1, updatedAt: 2, archived: false };
    async function connect({ signal }: { signal?: AbortSignal }): Promise<CatalogClient> {
      const catalog = await connectRphDaemon({ signal, openLink: previewLink });
      return { ...catalog, listSessions: async query => query.kind === "standing"
        ? [row, { ...row, id: "st-character-c-26", title: "Keeper", scope: { chat: CHAT } }] : catalog.listSessions(query),
        readActors: async () => [{ id: "character:c-25", name: "Pilot", conversationId: 2 },
          { id: "character-c-26", name: "Keeper", conversationId: 3 }] };
    }
    try {
      await act(() => render(h(AppContext.Provider, { value: app }, h(RpeDaemonProvider, { client, connect },
        h(SessionsPage, { chat: CHAT, at: undefined }))), document.body));
      for (let i = 0; i < 15 && !dom.document.querySelector("summary"); i++) await act(async () => { await Bun.sleep(1); });
      expect(dom.document.querySelector("summary")?.textContent).toBe("Earlier standing sessions (2)");
      expect(dom.document.querySelectorAll(".lre-listrow-hit")).toHaveLength(4);
      for (const button of dom.document.querySelectorAll("details button")) button.click();
      expect(opened).toEqual(["prior", "st-character-c-26"]);
    } finally { await act(() => render(null, document.body)); dom.close(); }
  });
});

test("standing rows resolve carried keys to the cast member or their ensemble", () => {
  const names = castNames([{ id: "c-25", name: "Pilot of the West Pier", casting: { as: "supporting", group: "Bay Crew", line: null, pinned: false } }]);
  const row = { id: "st-character-c-25", title: "character-c-25", scope: {}, createdAt: 1,
    updatedAt: 2, archived: false, kind: "standing" as const };
  expect(standingLabel(row, names)).toEqual({ label: "Pilot of the West Pier", key: "character:c-25", role: "Character" });
  expect(standingLabel({ ...row, scope: { key: "ensemble:bay-crew" } }, names))
    .toEqual({ label: "Bay Crew", key: "ensemble:bay-crew", role: "Ensemble" });
  expect(standingLabel(row).label).not.toContain("c-25");
});
