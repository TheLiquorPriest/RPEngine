// UI and shared wording tests for picture configuration, DrawFailure wording, agent `draw` right,
// trace display, and Turn page picture & paid-and-lost reporting (`4.107`).

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { h, render } from "preact";
import { act } from "preact/test-utils";
import type { AgentShown as ListedDefinition } from "../../src/shared/api";
type DrawFailure = Parameters<typeof drawFailureWords>[0];
import type { ConnectionShown, ProviderOffer, TraceRecord, TurnReply } from "../../src/shared/api";
import { drawFailureCodeWords, drawFailureWords, drawRightOf } from "../../src/shared/picture-failures";
import { AppContext, type UiApp } from "../../src/ui/app";
import type { RpeClient } from "../../src/ui/client";
import { applyRead, EMPTY_HISTORY, runsOf } from "../../src/ui/live/types";
import { AgentOpen } from "../../src/ui/pages/agents/open";
import { AgentsTable } from "../../src/ui/pages/agents/table";
import { PicturesSection } from "../../src/ui/pages/connections/pictures";
import { TurnView } from "../../src/ui/pages/turns";
import { NO_FOLDER } from "../../src/ui/pages/turns/types";
import { createStore } from "../../src/ui/store";
import { AgentTree } from "../../src/ui/pages/turns/history";
import { turnAt } from "./recorded";
import { openPage, PageEvent, type Page, type PageElement } from "./kept/dom";
import { expand, textOf } from "./vnodes";

let domPage: Page;
beforeAll(() => {
  domPage = openPage();
});
afterAll(() => domPage.close());

const words = (el: PageElement | null | undefined): string => (el?.textContent ?? "").replace(/\s+/g, " ").trim();

const PNG_1X1 = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52]);

function fakeUiApp(overrides: {
  call?: (key: string, params: Record<string, string>, options?: { query?: Record<string, unknown>; body?: unknown }) => Promise<unknown>;
  rawBytes?: (path: string) => Promise<{ bytes: Uint8Array; contentType: string | null }>;
}): UiApp {
  const defaultCall = async (key: string, params: Record<string, string>) => {
    if (key === "GET /api/v1/agents/:agent/handed") {
      return { agent: params.agent ?? "a", opening: { parts: [], chars: 0, tokens: 0 }, tools: { list: [], chars: 0, tokens: 0, most: 1000 }, total: 0 };
    }
    if (key === "GET /api/v1/agents/:agent/tools") {
      return { agent: params.agent ?? "a", declared: [], tokens: 0, most: 1000, registered: [] };
    }
    if (key === "GET /api/v1/agents/skills") {
      return { chat: null, skills: [], definitions: [], cells: [] };
    }
    return {};
  };
  const client = {
    call: overrides.call ?? defaultCall,
    raw: async () => "",
    rawJson: async () => { throw Error("Unexpected request"); }, rphTransport: async () => { throw Error("Unexpected connection"); }, rawBytes: overrides.rawBytes ?? (async () => ({ bytes: PNG_1X1, contentType: "image/png" })),
  } as unknown as RpeClient;
  return {
    shell: "drawer",
    client,
    route: createStore({ page: "connections" } as never),
    timers: { now: () => 1000, setTimeout: () => 0, clearTimeout: () => undefined },
    keptHost: () => {
      throw new Error("No kept view here.");
    },
    kept: () => Promise.withResolvers<never>().promise,
    go: () => undefined,
  };
}

const PROVIDERS: ProviderOffer[] = [
  { id: "chat-only", name: "Chat Only", auth: ["key"], apis: ["openai-completions"], needsBaseUrl: false, embeds: false, draws: false, classifies: false, writes: true, settings: [] },
  { id: "painter", name: "Painter Cloud", auth: ["key"], apis: ["openai-responses"], needsBaseUrl: false, embeds: false, draws: true, classifies: false, writes: true, settings: [] },
];

const CONNECTIONS: ConnectionShown[] = [
  { id: "c-chat", name: "TextConn", provider: "chat-only", auth: "key", model: "chat-1", default: true, key: { set: true, waiting: false }, limitsInForce: null, limitsProblem: null, tagCheck: null },
  { id: "c-art", name: "ArtConn", provider: "painter", auth: "key", model: "painter-chat", default: false, key: { set: true, waiting: false }, limitsInForce: null, limitsProblem: null, tagCheck: null },
];

describe("DrawFailure wording", () => {
  test("every DrawFailure code produces clear non-empty RPE wording", () => {
    const cases: DrawFailure[] = [
      { code: "draws_none", connection: "Art", provider: "deepseek" },
      { code: "unknown_model", connection: "Art", model: "img-v9", apis: ["openai-images", "openrouter-images"] },
      { code: "unknown_model", connection: "Art", model: "img-v9", apis: ["openai-images"], api: "wrong-api" },
      { code: "takes_no_pictures", connection: "Art", model: "dall-e-2" },
      { code: "connection_gone", connection: "MissingConn" },
      { code: "connection_waits", connection: "Art" },
      { code: "secrets_unread", connection: "Art" },
      { code: "no_key", connection: "Art" },
      { code: "no_signin", connection: "Art" },
      { code: "signin_unrenewed", connection: "Art" },
      { code: "signin_store", connection: "Art" },
      { code: "redirected", connection: "Art" },
      { code: "writes_none", connection: "Art" },
      { code: "too_big", connection: "Art", max: 1000, value: 2500 },
      { code: "failed", connection: "Art", model: "img-1", kind: "overloaded", status: 429, said: "slow down", tries: 2 },
      { code: "no_picture", connection: "Art", model: "img-1", said: "cannot comply", tries: 1 },
      { code: "stopped" },
    ];
    for (const failure of cases) {
      const text = drawFailureWords(failure);
      expect(text.length).toBeGreaterThan(15);
      expect(text).not.toContain("undefined");
      expect(drawFailureCodeWords(failure.code, failure as never).length).toBeGreaterThan(15);
    }
    expect(drawFailureWords(cases[1]!)).toContain("openai-images, openrouter-images");
    expect(drawFailureWords(cases[2]!)).toContain("wrong-api");
    expect(drawFailureCodeWords("timeout", { connection: "Art", model: "img-1", tries: 1, retried: true })).toContain("Will try again");
  });
});

describe("Connections PicturesSection", () => {
  test("filters connections by ProviderOffer.draws, fetches picture models, saves settings, and displays DrawFailure", async () => {
    const writes: { key: string; value: unknown; none: boolean }[] = [];
    let currentSettings: Record<string, string | null> = { "pictures.connection": null, "pictures.model": null, "pictures.api": null };

    const app = fakeUiApp({
      call: async (key, params, options) => {
        if (key === "GET /api/v1/settings") {
          return {
            chat: null,
            files: [],
            settings: Object.entries(currentSettings).map(([k, v]) => ({ key: k, value: v, from: v === null ? null : "global", file: null, default: null, none: "none", unset: null, orNone: true, takes: { type: "text" }, takesWords: "text", name: k, about: k, advice: [], passed: null, levels: ["global"], joined: false, perConnection: false, set: [] })),
          };
        }
        if (key === "GET /api/v1/connections/:id/models") {
          expect(params.id).toBe("c-art");
          expect(options?.query?.of).toBe("picture");
          return { connection: "c-art", models: [{ id: "painter-hd", name: "Painter HD" }, { id: "painter-fast", name: "Painter Fast" }] };
        }
        if (key === "PUT /api/v1/settings") {
          const b = options?.body as { key: string; value: string | null; none: boolean };
          writes.push({ key: b.key, value: b.value, none: b.none });
          currentSettings[b.key] = b.none ? null : b.value;
          return { chat: null, files: [], settings: [] };
        }
        if (key === "POST /api/v1/connections/pictures/test") {
          return { ok: false, status: "failed", code: "no_key", error: 'No key is set for the picture connection "ArtConn".' };
        }
        throw new Error(`Unexpected call: ${key}`);
      },
    });

    const root = domPage.document.createElement("div");
    await act(() => render(<AppContext.Provider value={app}><PicturesSection connections={CONNECTIONS} providers={PROVIDERS} /></AppContext.Provider>, root as unknown as HTMLElement));
    await act(async () => {
      await Promise.resolve();
    });

    const connSelect = root.querySelector("[data-pictures-connection] select")! as unknown as HTMLSelectElement;
    const connOptions = [...connSelect.querySelectorAll("option")].map((o) => (o as unknown as HTMLOptionElement).value);
    expect(connOptions).toEqual(["", "ArtConn"]);
    expect(connOptions).not.toContain("TextConn");

    // Pick ArtConn -> loads models(..., "picture")
    await act(async () => {
      connSelect.value = "ArtConn";
      (connSelect as unknown as PageElement).dispatchEvent(new PageEvent("change", { bubbles: true }));
      await Promise.resolve();
    });
    await act(async () => {
      await Promise.resolve();
    });

    const modelSelect = root.querySelector("[data-pictures-model-select] select")! as unknown as HTMLSelectElement;
    const modelOptions = [...modelSelect.querySelectorAll("option")].map((o) => (o as unknown as HTMLOptionElement).value);
    expect(modelOptions).toContain("painter-hd");
    expect(modelOptions).toContain("painter-fast");

    // Select model and save
    await act(async () => {
      modelSelect.value = "painter-hd";
      (modelSelect as unknown as PageElement).dispatchEvent(new PageEvent("change", { bubbles: true }));
      await Promise.resolve();
    });

    const saveBtn = root.querySelectorAll("button").find((b) => words(b) === "Save")!;
    await act(async () => {
      saveBtn.click();
      await new Promise((r) => setTimeout(r, 5));
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 5));
    });

    expect(writes).toEqual([
      { key: "pictures.connection", value: "ArtConn", none: false },
      { key: "pictures.model", value: "painter-hd", none: false },
      { key: "pictures.api", value: null, none: true },
    ]);

    // Test button shows clear DrawFailure wording
    const testBtn = root.querySelectorAll("button").find((b) => words(b) === "Test picture")!;
    await act(async () => {
      testBtn.click();
      await Promise.resolve();
    });
    expect(words(root.querySelector("[data-pictures-test]"))).toContain('No key is set for the picture connection "ArtConn".');
  });
});

function makeAgent(name: string, draw?: "no" | "yes" | "reply"): Required<Pick<ListedDefinition, "sources">> & ListedDefinition {
  return {
    name,
    description: `${name} agent`,
    path: `.agents/${name}/permissions.yml`,
    level: "shipped",
    replaces: [],
    off: false,
    tools: draw === "yes" || draw === "reply" ? ["picture_draw"] : [],
    reads: [],
    given: [],
    outOfReach: [],
    sources: draw === undefined ? [] : [{ key: "draw", path: `.agents/${name}/permissions.yml`, level: "shipped", line: 10, value: draw }],
    runsOn: {
      connection: { id: "c-chat", name: "TextConn" },
      model: "chat-1",
      effort: null,
      sent: null,
      from: { connection: { by: "default" }, model: { by: "connection" }, effort: { by: "connection" } },
      profile: null,
    },
  };
}

describe("Agent draw right UI", () => {
  test("reads and renders draw right states no, yes, and reply on AgentOpen and AgentsTable", async () => {
    expect(drawRightOf(makeAgent("plain")).value).toBe("no");
    expect(drawRightOf(makeAgent("closed", "no")).value).toBe("no");
    expect(drawRightOf(makeAgent("sketcher", "yes")).value).toBe("yes");
    expect(drawRightOf(makeAgent("illustrator", "reply")).value).toBe("reply");

    const app = fakeUiApp({});
    for (const [name, state, expectedLabel] of [
      ["plain", undefined, "No pictures"],
      ["sketcher", "yes", "May draw pictures"],
      ["illustrator", "reply", "May draw pictures with the reply"],
    ] as const) {
      const agent = makeAgent(name, state);
      const container = domPage.document.createElement("div");
      await act(() =>
        render(
          <AppContext.Provider value={app}>
            <AgentOpen
              chat={null}
              agent={agent}
              agents={[agent]}
              connections={CONNECTIONS}
              settings={{ reply: { chat: null, sections: [], files: [], settings: [], facts: [], unread: [] }, loading: false, problem: null, busy: null, refusal: null }}
              changed={0}
              onChanged={() => undefined}
              onConnection={() => undefined}
              onFile={() => undefined}
              onWrite={() => undefined}
              onTakeAway={() => undefined}
            />
          </AppContext.Provider>,
          container as unknown as HTMLElement,
        ),
      );
      const html = words(container);
      expect(html).toContain(`draw: ${state ?? "no"}`);
      expect(html).toContain(expectedLabel);
    }

    const tableContainer = domPage.document.createElement("div");
    await act(() =>
      render(
        <AppContext.Provider value={app}>
          <AgentsTable
            chat={null}
            agents={[makeAgent("closed", "no"), makeAgent("sketcher", "yes"), makeAgent("illustrator", "reply")]}
            settings={[]}
            connections={CONNECTIONS}
            open={null}
            waits={() => null}
            onOpen={() => undefined}
            handed={null}
            onWrite={async () => []}
          />
        </AppContext.Provider>,
        tableContainer as unknown as HTMLElement,
      ),
    );
    const tableText = words(tableContainer);
    expect(tableText).toContain("draw: yes");
    expect(tableText).toContain("draw: reply");
    expect(tableText).not.toContain("draw: no");
  });
});

describe("Trace and Turn page picture views", () => {
  test("AgentTree formats picture_drawn, picture_kept (with unkept), and picture_failed", () => {
    const base = turnAt();
    const authorRecord = base.trace.find((r) => r.agent !== undefined)!;
    const agentRef = authorRecord.agent!;
    const extra: TraceRecord[] = [
      { seq: 100, run: authorRecord.run, at: base.timings.received + 100, agent: agentRef, scope: authorRecord.scope, event: { kind: "picture_drawn", callId: "c1", connection: "ArtConn", model: "painter-hd", pictures: 1, usage: { calls: 1, input: 10, cacheRead: 0, cacheWrite: 0, output: 100, imageOutput: 100 }, ms: 1200, said: "Sunset fox", tries: 1 } },
      { seq: 101, run: authorRecord.run, at: base.timings.received + 200, agent: agentRef, scope: authorRecord.scope, event: { kind: "picture_kept", callId: "c1", kept: [{ path: "@chat/turns/t1/output/pictures/fox.png", mimeType: "image/png", bytes: 2048, width: 512, height: 512, reply: true }], unkept: { pictures: 1, reason: "disk full" } } },
      { seq: 102, run: authorRecord.run, at: base.timings.received + 300, agent: agentRef, scope: authorRecord.scope, event: { kind: "picture_failed", callId: "c2", connection: "ArtConn", model: "painter-hd", failure: "no_key", tries: 1, retries: 0, retried: false } },
    ];
    const trace: TraceRecord[] = [...base.trace.slice(0, -1), ...extra, base.trace.at(-1)!].map((r, i) => ({ ...r, seq: i + 1 }));
    const run = runsOf(applyRead(EMPTY_HISTORY, { ...base, trace }), base.id)[0]!;
    const out = textOf(expand(h(AgentTree, { run, now: base.timings.ended ?? 0 })));
    expect(out).toContain("Drew 1 picture on ArtConn · painter-hd");
    expect(out).toContain("Sunset fox");
    expect(out).toContain("Kept 1 picture (1 picture with reply)");
    expect(out).toContain("1 picture drawn and paid for could not be kept: disk full.");
    expect(out).toContain('No key is set for the picture connection "ArtConn".');
  });

  test("TurnView Pictures section lists kept pictures, reply mark, and paid-and-lost notices including missing files", async () => {
    const turn: TurnReply = {
      ...turnAt(),
      pictures: {
        kept: [
          { path: "@chat/turns/t1/output/pictures/fox.png", route: "/api/v1/chats/c/turns/t1/pictures/output/pictures/fox.png", mimeType: "image/png", bytes: 1024, width: 640, height: 480, connection: "ArtConn", model: "painter-hd", prompt: "A red fox", forReply: true, missing: false },
          { path: "@chat/turns/t1/output/pictures/gone.png", route: "/api/v1/chats/c/turns/t1/pictures/output/pictures/gone.png", mimeType: "image/png", bytes: 512, connection: "ArtConn", model: "painter-hd", forReply: false, missing: true },
        ],
        lost: [
          { callId: "c-lost", connection: "ArtConn", model: "painter-hd", count: 1, reason: "not_kept", detail: "No picture_kept recorded after picture_drawn.", at: 1000 },
          { callId: "c-miss", connection: "ArtConn", model: "painter-hd", count: 1, reason: "missing_file", path: "@chat/turns/t1/output/pictures/gone.png", detail: "Missing on disk.", at: 2000 },
        ],
      },
    };
    const fetchedRoutes: string[] = [];
    const app = fakeUiApp({
      rawBytes: async (route) => {
        fetchedRoutes.push(route);
        return { bytes: PNG_1X1, contentType: "image/png" };
      },
    });
    const runs = runsOf(applyRead(EMPTY_HISTORY, turn), turn.id);
    const root = domPage.document.createElement("div");
    await act(async () => {
      render(
        <AppContext.Provider value={app}>
          <TurnView turn={turn} runs={runs} problem={null} now={turn.timings.ended ?? 0} folder={NO_FOLDER} onBack={() => undefined} onLive={() => undefined} onRead={() => undefined} onOpenFile={() => undefined} onOpenRequest={() => undefined} onCloseFile={() => undefined} />
        </AppContext.Provider>,
        root as unknown as HTMLElement,
      );
      await Promise.resolve();
    });
    await act(async () => {
      await Promise.resolve();
    });

    const bodyText = words(root);
    expect(bodyText).toContain("Paid for and not kept");
    expect(bodyText).toContain("Drawn and paid for, but no picture file was kept afterward.");
    expect(bodyText).toContain("Recorded as kept, but its file is missing or unreadable.");
    expect(bodyText).toContain("With reply");
    expect(bodyText).toContain("Not in reply");
    expect(bodyText).toContain("File missing");
    expect(bodyText).toContain("The picture was drawn and kept, but its file is missing from storage.");
    // Only non-missing kept picture should be fetched via rawBytes
    expect(fetchedRoutes).toEqual(["/api/v1/chats/c/turns/t1/pictures/output/pictures/fox.png"]);
    expect(root.querySelectorAll("img").length).toBe(1);
  });
});
