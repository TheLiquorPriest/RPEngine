// Tests for `<ModelPicker>`, `<EffortSelect>`, `ConnectionForm` & `SettingsView` integration,
// `mountModelCombobox`, and the widened connection model routes (`GET /api/v1/connections/:id/models`
// and `POST /api/v1/connections/models`). Every name is invented.

import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { connectionRoutes } from "../../src/app/connections";
import type { ConnectionModelsAsk, ConnectionShown, ConnectionsShown, JsonValue, ModelChoice, SettingView } from "../../src/shared/api";
import { AppContext, type UiApp } from "../../src/ui/app";
import type { RpeClient } from "../../src/ui/client";
import { clearModelPickerCache, EffortSelect, ModelPicker, type ModelPickerClient } from "../../src/ui/model-picker";
import { webHost } from "../../src/ui/kept/host";
import { ConnectionsView } from "../../src/ui/pages/connections";
import { modelContextFor, SettingsView } from "../../src/ui/pages/settings";
import { createStore } from "../../src/ui/store";
import { makeBed, makeKey, NO_TAG_CHECKS, OWNER, testModelLayer } from "../app/helpers";
import { openPage, PageEvent, type Page, type PageElement } from "./kept/dom";

let page: Page;
beforeAll(() => {
  page = openPage();
});
afterAll(() => page.close());

beforeEach(() => {
  clearModelPickerCache();
});

const flush = async (): Promise<void> => {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
};

const words = (el: PageElement | null | undefined): string => (el?.textContent ?? "").replace(/\s+/g, " ").trim();

describe("ModelPicker and EffortSelect", () => {
  test("auto-loads models for a connection, picks from dropdown, allows custom manual input, caches per session, and reloads on button click", async () => {
    let fetchCount = 0;
    const calls: { key: string; params: Record<string, string>; query?: Record<string, unknown> }[] = [];
    const client = {
      call: async (key: string, params: Record<string, string>, options?: { query?: Record<string, unknown> }) => {
        calls.push({ key, params, query: options?.query });
        fetchCount += 1;
        return {
          connection: params.id,
          models:
            fetchCount === 1
              ? [
                  { id: "lantern-pro", name: "Lantern Pro", efforts: ["low", "medium", "high"] },
                  { id: "lantern-mini", name: "lantern-mini" },
                ]
              : [
                  { id: "lantern-pro", name: "Lantern Pro", efforts: ["low", "medium", "high"] },
                  { id: "lantern-v2", name: "Lantern V2", efforts: ["off", "high", "max"] },
                ],
        };
      },
    } as unknown as ModelPickerClient;

    const pickedEvents: { value: string; picked?: ModelChoice }[] = [];
    const root = page.document.createElement("div") as PageElement;
    await act(() => {
      render(
        <ModelPicker
          client={client}
          connection="Harbour"
          of="chat"
          name="model"
          defaultValue=""
          onInput={(value, picked) => pickedEvents.push({ value, picked: picked as ModelChoice | undefined })}
        />,
        root as unknown as HTMLElement,
      );
    });
    await flush();

    expect(calls).toEqual([{ key: "GET /api/v1/connections/:id/models", params: { id: "Harbour" }, query: { of: "chat" } }]);
    const select = root.querySelector("[data-model-select]") as unknown as HTMLSelectElement;
    const input = root.querySelector('input[name="model"]') as unknown as HTMLInputElement;
    const loadBtn = root.querySelector("[data-load-models]") as PageElement;

    const optionTexts = [...select.querySelectorAll("option")].map((o) => (o as unknown as HTMLOptionElement).textContent);
    expect(optionTexts).toEqual(["Pick a loaded model…", "Lantern Pro (lantern-pro)", "lantern-mini"]);
    expect(words(loadBtn)).toBe("Reload models");

    // Pick from dropdown -> updates input and passes picked model (including efforts)
    await act(() => {
      select.value = "lantern-pro";
      (select as unknown as PageElement).dispatchEvent(new PageEvent("change", { bubbles: true }));
    });
    expect(input.value).toBe("lantern-pro");
    expect(pickedEvents.at(-1)).toEqual({
      value: "lantern-pro",
      picked: { id: "lantern-pro", name: "Lantern Pro", efforts: ["low", "medium", "high"] },
    });

    // Manual typed custom model stays allowed and marks dropdown as custom
    await act(() => {
      input.value = "custom-experimental-9";
      (input as unknown as PageElement).dispatchEvent(new PageEvent("input", { bubbles: true }));
    });
    expect(pickedEvents.at(-1)).toEqual({ value: "custom-experimental-9", picked: undefined });
    expect((select.querySelectorAll("option")[0] as unknown as HTMLOptionElement).textContent).toBe("Custom typed model");

    // Remounting uses the in-memory cache without another network call
    const root2 = page.document.createElement("div") as PageElement;
    await act(() => {
      render(<ModelPicker client={client} connection="Harbour" of="chat" defaultValue="" />, root2 as unknown as HTMLElement);
    });
    await flush();
    expect(calls.length).toBe(1);
    await act(() => render(null, root2 as unknown as HTMLElement));

    // Clicking "Reload models" bypasses cache and refreshes options
    await act(() => {
      loadBtn.click();
    });
    await flush();
    expect(calls.length).toBe(2);
    const refreshedOptions = [...select.querySelectorAll("option")].map((o) => (o as unknown as HTMLOptionElement).value);
    expect(refreshedOptions).toContain("lantern-v2");

    await act(() => render(null, root as unknown as HTMLElement));
  });

  test("EffortSelect keeps every effort selectable while annotating unsupported ones with a hint", async () => {
    const root = page.document.createElement("div") as PageElement;
    let chosen = "";
    await act(() => {
      render(
        <EffortSelect
          name="effort"
          value={chosen}
          emptyLabel="The model's own"
          supported={["low", "high"]}
          onChange={(next) => {
            chosen = next;
          }}
        />,
        root as unknown as HTMLElement,
      );
    });
    const options = [...root.querySelectorAll("option")].map((o) => ({
      value: (o as unknown as HTMLOptionElement).value,
      label: o.textContent,
      disabled: (o as unknown as HTMLOptionElement).disabled,
    }));
    expect(options.map((o) => o.value)).toEqual(["", "off", "minimal", "low", "medium", "high", "xhigh", "max"]);
    expect(options.every((o) => !o.disabled)).toBe(true);
    expect(options.find((o) => o.value === "low")?.label).toBe("low");
    expect(options.find((o) => o.value === "max")?.label).toContain("not listed for this model");
    expect(words(root.querySelector("[data-effort-hint]"))).toBe("Supported by model: low, high.");
    await act(() => render(null, root as unknown as HTMLElement));
  });

  test("ConnectionForm auto-loads draft models without key, sends live form fields on Load models, and updates effort hint", async () => {
    const postBodies: ConnectionModelsAsk[] = [];
    const client = {
      call: async (key: string, _params: Record<string, string>, options?: { body?: ConnectionModelsAsk }) => {
        if (key === "POST /api/v1/connections/models" && options?.body !== undefined) {
          postBodies.push(options.body);
          return {
            connection: options.body.provider,
            models: [
              { id: "beacon-1", name: "Beacon One", efforts: ["off", "medium", "high"], maxReply: 8192, maxReplySource: "provider" },
              { id: "beacon-2", name: "Beacon Two", maxReply: 4096, maxReplySource: "catalog" },
              { id: "beacon-3", name: "Beacon Three", maxReply: 512, maxReplySource: "override" },
              { id: "beacon-4", name: "Beacon Four" },
            ],
          };
        }
        if (key === "GET /api/v1/settings") {
          return { chat: null, sections: [], files: [], settings: [], facts: [], unread: [] };
        }
        throw new Error(`Unexpected route: ${key}`);
      },
    } as unknown as RpeClient;
    const app: UiApp = {
      shell: "web",
      client,
      route: createStore({ page: "connections" }),
      timers: { now: () => 1000, setTimeout: () => 0, clearTimeout: () => undefined },
      keptHost: () => {
        throw new Error("No kept view here.");
      },
      kept: () => Promise.withResolvers<never>().promise,
      go: () => undefined,
    };

    const list: ConnectionsShown = {
      connections: [],
      default: null,
      providers: [
        {
          id: "openai-compatible",
          name: "OpenAI-compatible",
          auth: ["key", "none"],
          apis: ["openai-completions", "openai-responses"],
          needsBaseUrl: true,
          embeds: true,
          draws: false,
          classifies: false,
          writes: true,
          settings: [],
        },
      ],
    };

    const root = page.document.createElement("div") as PageElement;
    const showForm = (saved?: ConnectionShown) => act(() => {
      render(
        <AppContext.Provider value={app}>
          <ConnectionsView
            client={client}
            list={saved ? { ...list, connections: [saved] } : list}
            loading={false}
            problem={null}
            action={{ kind: "form", id: saved?.id ?? null }}
            saving={false}
            refusal={null}
            onAction={() => undefined}
            onSave={() => undefined}
            onRemove={() => undefined}
            onDefault={() => undefined}
            tests={{}}
            onTest={() => undefined}
            signIn={() => ({
              shown: undefined,
              start: () => undefined,
              code: () => undefined,
              finish: () => undefined,
              cancel: () => undefined,
              out: () => undefined,
            })}
          />
        </AppContext.Provider>,
        root as unknown as HTMLElement,
      );
    });
    await showForm();
    await flush();

    // Auto-load sent provider without unsaved key
    expect(postBodies.length).toBe(1);
    expect(postBodies[0]).toMatchObject({ provider: "openai-compatible", auth: "key", of: "chat" });
    expect(postBodies[0]?.key).toBeUndefined();

    // Type address + key into the form and click "Reload models" -> live values sent
    const baseUrlInput = root.querySelector('input[name="baseUrl"]') as unknown as HTMLInputElement;
    const keyInput = root.querySelector('input[name="key"]') as unknown as HTMLInputElement;
    baseUrlInput.value = "https://models.example/v1";
    keyInput.value = "sk-invented-draft-key";

    const loadBtn = root.querySelector("[data-load-models]") as PageElement;
    await act(() => {
      loadBtn.click();
    });
    await flush();
    expect(postBodies.length).toBe(2);
    expect(postBodies[1]).toMatchObject({
      provider: "openai-compatible",
      baseUrl: "https://models.example/v1",
      key: "sk-invented-draft-key",
      of: "chat",
    });

    // Picking a loaded model updates input[name="model"] and displays effort hint
    const modelSelect = root.querySelector("[data-model-select]") as unknown as HTMLSelectElement;
    await act(() => {
      modelSelect.value = "beacon-1";
      (modelSelect as unknown as PageElement).dispatchEvent(new PageEvent("change", { bubbles: true }));
    });
    const modelInput = root.querySelector('input[name="model"]') as unknown as HTMLInputElement;
    expect(modelInput.value).toBe("beacon-1");
    expect(words(root.querySelector("[data-effort-hint]"))).toBe("Supported by model: off, medium, high.");
    const capacity = () => words(root.querySelector("[data-reply-length]"));
    expect(capacity()).toContain("8,192 tokens (provider)");
    expect(words(root.querySelector("[data-model-select]"))).toContain("4,096 tokens (catalogue)");
    const type = async (name: string, value: string) => {
      const input = root.querySelector(`input[name="${name}"]`)!;
      input.focus();
      await act(() => {
        input.value = value;
        input.dispatchEvent(new PageEvent("input", { bubbles: true }));
      });
      expect(page.document.activeElement).toBe(input);
    };
    expect(root.querySelector("[data-reply-length]")?.getAttribute("role")).toBe("status");
    await type("maxTokens", "0");
    expect(capacity()).toContain("positive whole number");
    await type("maxTokens", "2750");
    expect(capacity()).toContain("2,750 tokens (your override on save)");
    await type("maxTokens", "");
    expect(capacity()).toContain("8,192 tokens (provider)");
    await type("model", "beacon-2");
    expect(capacity()).toContain("4,096 tokens (catalogue)");
    await type("model", "beacon-3");
    expect(capacity()).toContain("512 tokens (your override)");
    await type("maxTokens", "1024");
    await type("maxTokens", "");
    expect(capacity()).toContain("Override removed on save");
    await type("model", "beacon-4");
    expect(capacity()).toContain("not known");
    await type("model", "custom");
    expect(capacity()).toContain("not known");
    await type("model", "beacon-1");
    await type("baseUrl", "https://next.example/v1");
    expect(capacity()).toContain("not known");
    expect(postBodies).toHaveLength(2);
    await act(() => loadBtn.click());
    await flush();
    expect(postBodies[2]?.baseUrl).toBe("https://next.example/v1");
    expect(capacity()).toContain("8,192 tokens (provider)");

    await showForm({
      id: "bay", name: "Bay", provider: "openai-compatible", auth: "key", model: "custom",
      default: false, key: null, limitsInForce: null, limits: { custom: { maxTokens: 950 }, "beacon-3": { maxTokens: 512 } },
    });
    await flush();
    expect(postBodies[3]?.connection).toBe("bay");
    expect(capacity()).toContain("950 tokens (your override)");
    await type("model", "beacon-3");
    expect(capacity()).toContain("512 tokens (your override)");
    expect(root.querySelector('input[name="maxTokens"]')?.value).toBe("512");
    await type("model", "beacon-1");
    expect(root.querySelector('input[name="maxTokens"]')?.value).toBe("");
    expect(capacity()).toContain("8,192 tokens (provider)");

    await act(() => render(null, root as unknown as HTMLElement));
  });

  test("SettingsView renders rules.classifier.connection as a select and wires ModelPicker with Save/Cancel on *.model settings", async () => {
    const calls: { key: string; params: Record<string, string>; query?: Record<string, unknown> }[] = [];
    const client = {
      call: async (key: string, params: Record<string, string>, options?: { query?: Record<string, unknown> }) => {
        calls.push({ key, params, query: options?.query });
        if (options?.query?.of === "classifier") {
          return { connection: params.id, models: [{ id: "cls-fast", name: "Classifier Fast" }] };
        }
        if (options?.query?.of === "embedding") {
          return { connection: params.id, models: [{ id: "emb-small", name: "Embed Small" }] };
        }
        return { connection: params.id, models: [{ id: "chat-lead", name: "Chat Lead" }] };
      },
    } as unknown as ModelPickerClient;

    const makeSetting = (key: string, value: JsonValue, group: string): SettingView => ({
      key,
      pattern: key,
      name: key,
      about: `About ${key}`,
      section: "Models",
      group,
      unit: null,
      effect: "turn",
      effectWords: "from the next turn",
      row: null,
      value,
      default: null,
      from: value === null ? null : "global",
      file: null,
      set: [],
      joined: false,
      takes: { type: "text" },
      takesWords: "text",
      none: "none",
      unset: null,
      orNone: true,
      levels: ["global"],
      advice: [],
      passed: null,
    });

    const settings: SettingView[] = [
      makeSetting("rules.classifier.connection", "JudgeConn", "Classifier"),
      makeSetting("rules.classifier.model", null, "Classifier"),
      makeSetting("embedding.connection", null, "Embeddings"),
      makeSetting("embedding.model", null, "Embeddings"),
    ];

    expect(modelContextFor(settings[1]!, settings)).toEqual({ connection: "JudgeConn", of: "classifier" });
    expect(modelContextFor(settings[3]!, settings)).toEqual({ connection: "default", of: "embedding" });

    const written: { key: string; value: JsonValue }[] = [];
    const root = page.document.createElement("div") as PageElement;
    await act(() => {
      render(
        <SettingsView
          client={client}
          chat={null}
          shown={{
            reply: { chat: null, sections: [{ title: "Models", about: "Model settings" }], files: [], settings, facts: [], unread: [] },
            loading: false,
            problem: null,
            busy: null,
            refusal: null,
          }}
          level="global"
          onLevel={() => undefined}
          query=""
          onQuery={() => undefined}
          changedOnly={false}
          onChangedOnly={() => undefined}
          section="Models"
          onSection={() => undefined}
          openKey={null}
          connections={["JudgeConn", "Harbour"]}
          definitions={[]}
          books={null}
          switches={null}
          switchesProblem={null}
          onGo={() => undefined}
          onWrite={(key, _level, value) => written.push({ key, value })}
          onTakeAway={() => undefined}
        />,
        root as unknown as HTMLElement,
      );
    });
    await flush();

    // rules.classifier.connection renders a choice control (Seg / select) with connection choices rather than a plain text input
    const clsConnRow = root.querySelector('[data-setting="rules.classifier.connection"]')!;
    expect(clsConnRow.querySelector("input")).toBeNull();
    expect(words(clsConnRow)).toContain("JudgeConn");
    expect(words(clsConnRow)).toContain("Harbour");

    // rules.classifier.model loaded classifier models from JudgeConn; embedding.model loaded embedding models from default
    expect(calls).toContainEqual({ key: "GET /api/v1/connections/:id/models", params: { id: "JudgeConn" }, query: { of: "classifier" } });
    expect(calls).toContainEqual({ key: "GET /api/v1/connections/:id/models", params: { id: "default" }, query: { of: "embedding" } });

    // Picking a model from rules.classifier.model dropdown marks it dirty and Save writes it
    const clsModelRow = root.querySelector('[data-setting="rules.classifier.model"]')!;
    const select = clsModelRow.querySelector("[data-model-select]") as unknown as HTMLSelectElement;
    await act(() => {
      select.value = "cls-fast";
      (select as unknown as PageElement).dispatchEvent(new PageEvent("change", { bubbles: true }));
    });
    const saveBtn = clsModelRow.querySelectorAll("button").find((b) => words(b) === "Save")!;
    expect(saveBtn).toBeDefined();
    await act(() => {
      saveBtn.click();
    });
    expect(written).toEqual([{ key: "rules.classifier.model", value: "cls-fast" }]);

    await act(() => render(null, root as unknown as HTMLElement));
  });

  test("mountModelCombobox attaches datalist and select helper when models are provided", () => {
    const host = webHost({ revokeMs: () => 1000 });
    const slot = page.document.createElement("div");
    page.document.body.append(slot);
    const heard: string[] = [];
    const handle = host.components.mountModelCombobox(slot as unknown as HTMLElement, {
      value: "m1",
      models: ["m1", "m2"],
      modelLabels: { m1: "Model One", m2: "Model Two" },
      onChange: (next) => heard.push(next),
    });
    const select = slot.querySelector("[data-model-select]") as unknown as HTMLSelectElement;
    const input = slot.querySelector("input") as unknown as HTMLInputElement;
    const datalist = slot.querySelector("datalist");
    expect(datalist).not.toBeNull();
    expect(select.hidden).toBe(false);
    expect([...select.querySelectorAll("option")].map((o) => (o as unknown as HTMLOptionElement).textContent)).toEqual([
      "Pick a loaded model…",
      "Model One (m1)",
      "Model Two (m2)",
    ]);
    select.value = "m2";
    (select as unknown as PageElement).dispatchEvent(new PageEvent("change"));
    expect(input.value).toBe("m2");
    expect(heard).toEqual(["m2"]);
    handle.destroy();
    host.dispose();
  });
});

describe("connection model routes", () => {
  test("GET /api/v1/connections/:id/models resolves default and connection names with embedding purpose, and POST /api/v1/connections/models forwards draft asks", async () => {
    const bed = await makeBed();
    const received: { connection: unknown; of: unknown }[] = [];
    const savedConn: ConnectionShown = {
      id: "c-harbour",
      name: "Harbour",
      provider: "openai-compatible",
      auth: "key",
      model: "lantern-pro",
      default: true,
      key: { set: true },
      limitsInForce: null,
    };
    const app = await bed.open({
      areas: [
        {
          name: "connections",
          mount: (a) => {
            const base = testModelLayer(a.models);
            const api = {
              ...base,
              list: async () => ({ connections: [savedConn], default: "c-harbour", providers: [] }),
              models: async (_user: string, conn: unknown, of?: unknown) => {
                received.push({ connection: conn, of });
                return [{ id: "lantern-embed", name: "Lantern Embed", efforts: ["low", "high"] as const }];
              },
            } as unknown as Parameters<typeof connectionRoutes>[0];
            a.routes.add("connections", connectionRoutes(api, NO_TAG_CHECKS, () => OWNER, a.log));
          },
        },
      ],
    });
    const server = await app.start();
    try {
      const token = await makeKey(app, "web");
      const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };

      const defaultRes = await fetch(`${server.url}/api/v1/connections/default/models?of=embedding`, { headers });
      expect(defaultRes.status).toBe(200);
      expect(await defaultRes.json()).toEqual({
        connection: "default",
        models: [{ id: "lantern-embed", name: "Lantern Embed", efforts: ["low", "high"] }],
      });

      const byNameRes = await fetch(`${server.url}/api/v1/connections/Harbour/models?of=chat`, { headers });
      expect(byNameRes.status).toBe(200);

      const postRes = await fetch(`${server.url}/api/v1/connections/models`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          provider: "openai-compatible",
          auth: "key",
          baseUrl: "https://models.example/v1",
          key: "sk-invented-test-key",
          of: "classifier",
        }),
      });
      expect(postRes.status).toBe(200);
      expect(await postRes.json()).toEqual({
        connection: "openai-compatible",
        models: [{ id: "lantern-embed", name: "Lantern Embed", efforts: ["low", "high"] }],
      });

      expect(received).toEqual([
        { connection: null, of: "embedding" },
        { connection: "c-harbour", of: "chat" },
        {
          connection: {
            provider: "openai-compatible",
            auth: "key",
            baseUrl: "https://models.example/v1",
            key: "sk-invented-test-key",
          },
          of: "classifier",
        },
      ]);
    } finally {
      await server.stop();
      await bed.remove();
    }
  });
});
