// Wave A1 integration tests for embedded RPH 2.1.1 daemon, prebuilt worker bundle,
// authenticated HTTP/MCP endpoints, hostTools V8 IPC, and Direct + Relay Chord transport parity.
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { formatChordError } from "rp-harness";
import { connectRphDaemon, type Link } from "rp-harness/client";
import { HostGuidanceContract, HostModelsContract, HostToolsContract } from "rp-harness/contracts";
import { placeOf } from "rp-harness/helpers";
import { lineLog, openApp } from "../../src/app";
import { configOf, dataPaths } from "../../src/app/config";
import { compose } from "../../src/app/compose";
import { CHORD_PROTOCOL } from "../../src/turn/rph/routes";
import { TOKEN_PROTOCOL_PREFIX } from "../../src/app/live";
import { bindHostTools } from "../../src/turn/rph/host-tools";
import { createRphService, listHostModels, reportDaemonError, resolveConnectionSecret } from "../../src/turn/rph/service";
import { connectRpeDaemon } from "../../src/ui/rph/relay-link";
import type { LiveUpdate, Road } from "../../src/ui/roads";

const OWNER = "rph-test-owner";

test("only child heartbeat closures are debug events", () => {
  const lines: string[] = [];
  const log = lineLog(line => lines.push(line));
  for (const role of ["child", "route"]) reportDaemonError(log, { kind: "link_closed", role, message: "heartbeat lost" });
  reportDaemonError(log, { kind: "bad_message", role: "child" });
  expect(lines[0]).toContain(" debug ");
  expect(lines[1]).toContain(" error ");
  expect(lines[1]).toContain(formatChordError({ kind: "link_closed", role: "route", message: "heartbeat lost" }));
  expect(lines[2]).toContain(" error ");
});

function createMemoryLinkPair(): [Link, Link] {
  const listenersA = new Set<(bytes: Uint8Array) => void>();
  const listenersB = new Set<(bytes: Uint8Array) => void>();
  const closeA = new Set<() => void>();
  const closeB = new Set<() => void>();
  let closed = false;
  const closeBoth = () => {
    if (closed) return;
    closed = true;
    for (const fn of [...closeA]) fn();
    for (const fn of [...closeB]) fn();
    listenersA.clear();
    listenersB.clear();
    closeA.clear();
    closeB.clear();
  };
  const a: Link = {
    send(bytes) {
      if (closed) return;
      queueMicrotask(() => {
        if (closed) return;
        for (const fn of [...listenersB]) fn(bytes);
      });
    },
    onMessage(fn) {
      listenersA.add(fn);
      return () => { listenersA.delete(fn); };
    },
    close: closeBoth,
    onClose(fn) {
      closeA.add(fn);
      return () => { closeA.delete(fn); };
    },
  };
  const b: Link = {
    send(bytes) {
      if (closed) return;
      queueMicrotask(() => {
        if (closed) return;
        for (const fn of [...listenersA]) fn(bytes);
      });
    },
    onMessage(fn) {
      listenersB.add(fn);
      return () => { listenersB.delete(fn); };
    },
    close: closeBoth,
    onClose(fn) {
      closeB.add(fn);
      return () => { closeB.delete(fn); };
    },
  };
  return [a, b];
}

function tempDataDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

async function openComposedApp(dataDir: string) {
  const composed = compose({
    fetch: async () => new Response("{}", { status: 200 }),
    open: (() => ({ send() {}, close() {} })) as never,
    sleep: async () => {},
  });
  const app = await openApp({
    paths: dataPaths(join(dataDir, "data")),
    config: configOf({ port: 0, lumiverse: { url: "http://127.0.0.1:9", user: OWNER } }, {}, "rph-daemon-test"),
    version: "test",
    areas: composed.areas,
    ui: null,
    log: lineLog(() => {}),
  });
  const server = await app.start();
  const baseUrl = server.loopback;
  const token = (await app.auth.makeKey("web")).key;
  return { app, server, composed, baseUrl, token };
}

/** Builds a Relay Road backed by RPE's real HTTP /api/v1/* + LiveHub subscription. */
function makeRelayRoad(app: Awaited<ReturnType<typeof openComposedApp>>["app"], baseUrl: string): Pick<Road, "kind" | "request" | "follow" | "unfollow" | "onLive"> {
  const listeners = new Set<(update: LiveUpdate) => void>();
  const subscriptions = new Map<string, () => void>();

  return {
    kind: "relay",
    async request(method, path, body, token) {
      const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
      if (body !== undefined) headers["Content-Type"] = "application/json";
      const res = await fetch(`${baseUrl}${path}`, { method, headers, ...(body !== undefined ? { body } : {}) });
      return { status: res.status, text: await res.text() };
    },
    async follow(chat) {
      if (subscriptions.has(chat)) return;
      const following = app.live.follow(chat, {
        take: (_batch, text) => {
          const update = JSON.parse(text) as LiveUpdate;
          for (const fn of [...listeners]) fn(update);
          return true;
        },
      });
      subscriptions.set(chat, () => following.stop());
    },
    async unfollow(chat) {
      const off = subscriptions.get(chat);
      if (off) {
        subscriptions.delete(chat);
        off();
      }
    },
    onLive(fn) {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
  };
}

function makeDirectRoad(): Pick<Road, "kind" | "request" | "follow" | "unfollow" | "onLive"> {
  return {
    kind: "direct",
    async request() {
      throw new Error("Unused in direct WS test");
    },
    async follow() {},
    async unfollow() {},
    onLive() {
      return () => {};
    },
  };
}

describe("embedded RPH 2.1.1 daemon & dual-mode Chord transport", () => {
  test("default compose mounts RPH daemon, enforces page_token auth, serves sessions/MCP, and achieves Direct WS + Relay Link parity", async () => {
    const dir = tempDataDir("rpe-rph-daemon-");
    const { app, server, composed, baseUrl, token } = await openComposedApp(dir);
    try {
      const svc = composed.rph();
      expect(svc).not.toBeNull();
      expect(svc!.workerMode).toBe("prebuilt");
      expect(svc!.workerBundlePath).toContain("rph-worker.js");

      // 1. Auth enforcement: unauthenticated requests rejected with 401
      expect((await fetch(`${baseUrl}/api/v1/rph/health`)).status).toBe(401);
      expect((await fetch(`${baseUrl}/api/v1/rph/sessions?chat=none`)).status).toBe(401);
      expect((await fetch(`${baseUrl}/mcp`, { method: "POST", body: "{}" })).status).toBe(401);
      expect((await fetch(`${baseUrl}/chord`)).status).toBe(401);

      const authHeaders = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };

      // 2. Authenticated health & sessions filtering (?chat=none vs ?chat=<id>)
      const healthRes = await fetch(`${baseUrl}/api/v1/rph/health`, { headers: authHeaders });
      expect(healthRes.status).toBe(200);
      const health = (await healthRes.json()) as { ok: boolean; workerMode: string; activeWorkers: number };
      expect(health.ok).toBe(true);
      expect(health.workerMode).toBe("prebuilt");

      const rootCreate = await fetch(`${baseUrl}/api/v1/rph/sessions`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ kind: "assistant", title: "Root Assistant" }),
      });
      expect(rootCreate.status).toBe(200);
      const rootCreated = (await rootCreate.json()) as { id: string; scope: Record<string, string> };

      const chatCreate = await fetch(`${baseUrl}/api/v1/rph/sessions`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ kind: "story", title: "Chat A Story", scope: { chat: "chat-a" } }),
      });
      expect(chatCreate.status).toBe(200);
      const chatCreated = (await chatCreate.json()) as { id: string; scope: Record<string, string> };

      const noneList = (await (await fetch(`${baseUrl}/api/v1/rph/sessions?chat=none`, { headers: authHeaders })).json()) as {
        sessions: Array<{ id: string }>;
      };
      expect(noneList.sessions.map((s) => s.id)).toContain(rootCreated.id);
      expect(noneList.sessions.map((s) => s.id)).not.toContain(chatCreated.id);

      const chatList = (await (await fetch(`${baseUrl}/api/v1/rph/sessions?chat=chat-a`, { headers: authHeaders })).json()) as {
        sessions: Array<{ id: string }>;
      };
      expect(chatList.sessions.map((s) => s.id)).toEqual([chatCreated.id]);

      // 3. Streamable HTTP /mcp with RPE domain actions
      const mcpHeaders = {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      };
      const initRes = await fetch(`${baseUrl}/mcp`, {
        method: "POST",
        headers: mcpHeaders,
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "rpe-test", version: "1.0.0" } },
        }),
      });
      expect(initRes.status).toBe(200);
      const mcpSessionId = initRes.headers.get("mcp-session-id");
      expect(mcpSessionId).toBeTruthy();

      const sessionMcpHeaders = {
        ...mcpHeaders,
        "Mcp-Session-Id": mcpSessionId!,
        "MCP-Protocol-Version": "2025-11-25",
      };
      const notifRes = await fetch(`${baseUrl}/mcp`, {
        method: "POST",
        headers: sessionMcpHeaders,
        body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
      });
      expect(notifRes.status).toBe(202);

      const callStatusRes = await fetch(`${baseUrl}/mcp`, {
        method: "POST",
        headers: sessionMcpHeaders,
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: { name: "rph_call", arguments: { action: "rpe.status", arguments: {} } },
        }),
      });
      expect(callStatusRes.status).toBe(200);
      const statusPayload = (await callStatusRes.json()) as { result: { content: Array<{ text: string }> } };
      const parsedStatus = JSON.parse(statusPayload.result.content[0]!.text) as { name: string; rph: { ok: boolean } };
      expect(parsedStatus.name).toBe("rpe");
      expect(parsedStatus.rph.ok).toBe(true);

      const callSessionsRes = await fetch(`${baseUrl}/mcp`, {
        method: "POST",
        headers: sessionMcpHeaders,
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 3,
          method: "tools/call",
          params: { name: "rph_call", arguments: { action: "rpe.sessions_list", arguments: { chat: "chat-a" } } },
        }),
      });
      expect(callSessionsRes.status).toBe(200);
      const sessionsPayload = (await callSessionsRes.json()) as { result: { content: Array<{ text: string }> } };
      const parsedSessions = JSON.parse(sessionsPayload.result.content[0]!.text) as { sessions: Array<{ id: string }> };
      expect(parsedSessions.sessions.map((s) => s.id)).toEqual([chatCreated.id]);

      // 4. Direct /chord WebSocket transport
      const directCatalog = await connectRpeDaemon({
        road: makeDirectRoad(),
        baseUrl: `${baseUrl}/chord`,
        getToken: () => token,
        reconnect: false,
      });
      try {
        const listed = await directCatalog.listSessions({});
        expect(listed.map((s) => s.id)).toContain(rootCreated.id);
        expect(listed.map((s) => s.id)).toContain(chatCreated.id);

        const opened = await directCatalog.openSession(rootCreated.id);
        try {
          const ping = await opened.ping({});
          expect(ping.id).toBe(rootCreated.id);
        } finally {
          await opened.close();
        }
      } finally {
        await directCatalog.close();
      }

      // 5. Via-Lumiverse Relay Chord Link transport parity
      const relayRoad = makeRelayRoad(app, baseUrl);
      const relayCatalog = await connectRpeDaemon({
        road: relayRoad,
        getToken: () => token,
        reconnect: false,
      });
      try {
        const listed = await relayCatalog.listSessions({});
        expect(listed.map((s) => s.id)).toContain(rootCreated.id);
        expect(listed.map((s) => s.id)).toContain(chatCreated.id);

        const createdOverRelay = await relayCatalog.createSession({
          kind: "chat",
          title: "Created Over Relay",
          scope: { user: OWNER, chat: "chat-relay" },
        });
        expect(createdOverRelay.title).toBe("Created Over Relay");

        const openedOverRelay = await relayCatalog.openSession(createdOverRelay.id);
        try {
          const ping = await openedOverRelay.ping({});
          expect(ping.id).toBe(createdOverRelay.id);
        } finally {
          await openedOverRelay.close();
        }
      } finally {
        await relayCatalog.close();
      }
    } finally {
      await server.stop();
      await app.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);

  test.each(["prebuilt", "plugins"] as const)(
    "hostTools IPC executes inside %s session worker and stores receipt",
    async (mode) => {
      const dir = tempDataDir(`rpe-rph-ipc-${mode}-`);
      const app = await openApp({
        paths: dataPaths(join(dir, "data")),
        config: configOf({ port: 0, lumiverse: { url: "http://127.0.0.1:9", user: OWNER } }, {}, "rph-ipc-test"),
        version: "test",
        areas: [],
        ui: null,
        log: lineLog(() => {}),
      });
      const invocations: Array<{ tool: string; args: Record<string, unknown> }> = [];
      const service = await createRphService({
        app,
        dataDir: join(dir, `rph-${mode}`),
        workerMode: mode,
        faux: [`Acknowledged from ${mode} worker.`],
        resolveChatFolders: () => ({ character: "char-ipc", chat: "chat-ipc-folder" }),
      });
      service.setHostTools({
        async definitions() {
          return [
            {
              name: "rpe_world_ping",
              description: "Test RPE host tool executed over Chord V8 IPC.",
              inputSchema: {
                type: "object",
                properties: { topic: { type: "string" } },
                required: ["topic"],
              },
            },
          ];
        },
        async invoke(call) {
          invocations.push({ tool: call.tool, args: call.args });
          return {
            text: `pong:${String(call.args.topic ?? "")}`,
            receipt: { changeId: 42, mode },
          };
        },
      });
      const catalog = await connectRphDaemon({
        reconnect: false,
        openLink() {
          const [clientLink, serverLink] = createMemoryLinkPair();
          service.daemon.acceptLink(serverLink, { kind: "owner" });
          return clientLink;
        },
      });
      try {
        const created = await catalog.createSession({
          kind: "chat",
          title: `IPC ${mode}`,
          scope: { user: OWNER, chat: "chat-ipc" },
        });
        const session = await catalog.openSession(created.id);
        try {
          const ping = await session.ping({});
          expect(ping.id).toBe(created.id);
          const sub = await session.submit({ text: `Hello ${mode} worker.` });
          expect(sub.id).toBeGreaterThan(0);
        } finally {
          await session.close();
        }

        // Verify HostTools / HostModels / HostGuidance Chord facets served by RphService
        const toolsFacet = await service.daemon.hostInstance.get(HostToolsContract, {}, BACKGROUND_CONTEXT);
        const modelsFacet = await service.daemon.hostInstance.get(HostModelsContract, {}, BACKGROUND_CONTEXT);
        const guidanceFacet = await service.daemon.hostInstance.get(HostGuidanceContract, {}, BACKGROUND_CONTEXT);
        try {
          const defs = await toolsFacet.definitions({ sessionId: created.id, scope: { user: OWNER, chat: "chat-ipc" } }, BACKGROUND_CONTEXT);
          expect(defs.map((d) => d.name)).toEqual(["rpe_world_ping"]);

          const result = await toolsFacet.invoke(
            {
              sessionId: created.id,
              conversationId: 1,
              actorId: "lead",
              callId: "call-1",
              tool: "rpe_world_ping",
              args: { topic: `from-${mode}` },
            },
            BACKGROUND_CONTEXT,
          );
          expect(result.text).toBe(`pong:from-${mode}`);
          expect(result.receipt).toEqual({ changeId: 42, mode });
          expect(invocations).toEqual([{ tool: "rpe_world_ping", args: { topic: `from-${mode}` } }]);

          const providers = await modelsFacet.listProviders({ sessionId: created.id }, BACKGROUND_CONTEXT);
          expect(Array.isArray(providers)).toBe(true);

          const roots = await guidanceFacet.roots({ sessionId: created.id, scope: { user: OWNER, chat: "chat-ipc" } }, BACKGROUND_CONTEXT);
          expect(roots.shipped).toBeTruthy();
          expect(roots.world).toContain("char-ipc");
          expect(roots.chat).toContain("chat-ipc-folder");
        } finally {
          toolsFacet.release();
          modelsFacet.release();
          guidanceFacet.release();
        }
      } finally {
        await catalog.close();
        await service.close();
        await app.close();
        rmSync(dir, { recursive: true, force: true });
      }
    },
    30_000,
  );

  test(
    "hydrates connection UUIDs, custom unlisted models, openai-compatible targets, and default Assistant session model",
    async () => {
      const dir = mkdtempSync(join(tmpdir(), "rpe-rph-models-"));
      const connId = "7c3b1e298f87e38cb989e1eac1bd3496";
      const compatId = "compat-local-99";
      const app = await openApp({
        paths: dataPaths(join(dir, "data")),
        config: configOf({ port: 0, lumiverse: { url: "http://127.0.0.1:9", user: OWNER } }, {}, "rph-models-test"),
        version: "test",
        areas: [],
        ui: null,
        log: lineLog(() => {}),
      });
      await app.models.saveConnections({ user: OWNER }, {
        v: 1,
        default: connId,
        connections: [
          {
            id: connId,
            name: "Deepseek",
            provider: "deepseek",
            auth: "key",
            model: "deepseek-v4-flash",
            effort: "medium",
            limits: {
              "deepseek-v4-flash": { contextWindow: 1000000, maxTokens: 384000 },
              "deepseek-v4-pro": { maxTokens: 8192 },
            },
          },
          {
            id: compatId,
            name: "Local Gateway",
            provider: "openai-compatible",
            auth: "key",
            api: "openai-completions",
            baseUrl: "http://127.0.0.1:18080/v1",
            model: "qwen-custom-72b",
            limits: {
              "qwen-custom-72b": { contextWindow: 131072, maxTokens: 8192 },
            },
          },
        ],
      });
      await app.models.saveSecrets({ user: OWNER }, {
        v: 1,
        keys: { [connId]: "ds-test-secret", [compatId]: "local-test-secret" },
        places: {
          [connId]: placeOf("deepseek", undefined),
          [compatId]: placeOf("openai-compatible", "http://127.0.0.1:18080/v1"),
        },
        headers: {},
        signins: {},
      });

      const resolvedDs = await resolveConnectionSecret(app, connId, "deepseek-v4-flash", OWNER);
      expect(resolvedDs).toMatchObject({
        provider: connId,
        targetProvider: "deepseek",
        modelId: "deepseek-v4-flash",
        connectionName: "Deepseek",
        contextWindow: 1000000,
        maxTokens: 384000,
        apiKey: "ds-test-secret",
      });

      const resolvedCompat = await resolveConnectionSecret(app, compatId, "qwen-custom-72b", OWNER);
      expect(resolvedCompat).toMatchObject({
        provider: compatId,
        targetProvider: "openai-compatible",
        api: "openai-completions",
        modelId: "qwen-custom-72b",
        baseUrl: "http://127.0.0.1:18080/v1",
        contextWindow: 131072,
        maxTokens: 8192,
        apiKey: "local-test-secret",
      });

      expect(await resolveConnectionSecret(app, "connection:" + connId, "deepseek-v4-flash", OWNER)).toEqual(resolvedDs);
      expect(await resolveConnectionSecret(app, "connection:deepseek", "deepseek-v4-flash", OWNER)).toBeNull();
      expect(await resolveConnectionSecret(app, "connection:" + connId, "deepseek-v4-flash", "another")).toBeNull();
      const listedModels = await listHostModels(app, OWNER);
      expect(listedModels[1]).toMatchObject({ efforts: expect.arrayContaining(["high"]) });
      expect(listedModels[2]).not.toHaveProperty("baseUrl");
      expect(listedModels.map(m => [m.provider, m.targetProvider, m.modelId])).toEqual([
        [connId, "deepseek", "deepseek-v4-flash"],
        [connId, "deepseek", "deepseek-v4-pro"],
        [compatId, "openai-compatible", "qwen-custom-72b"],
      ]);

      const service = await createRphService({ app, workerMode: "prebuilt" });
      const catalog = await connectRphDaemon({
        reconnect: false,
        openLink: () => {
          const [clientEnd, serverEnd] = createMemoryLinkPair();
          service.daemon.acceptLink(serverEnd, { kind: "owner" });
          return clientEnd;
        },
      });
      try {
        const created = await catalog.createSession({
          kind: "chat",
          title: "Assistant Model Test",
          scope: { user: OWNER },
        });
        const session = await catalog.openSession(created.id);
        try {
          const agent = session.getSnapshot().view.docs["pi.agent"] as {
            model?: { provider: string; modelId: string };
            thinkingLevel?: string;
          } | undefined;
          expect(agent?.model).toEqual({ provider: connId, modelId: "deepseek-v4-flash" });
          expect(agent?.thinkingLevel).toBe("medium");
          const choices = await session.listModels?.();
          expect(choices?.map(c => c.connectionName)).toEqual(["Deepseek", "Deepseek", "Local Gateway"]);
        } finally {
          await session.close();
        }
      } finally {
        await catalog.close();
        await service.close();
        await app.close();
        rmSync(dir, { recursive: true, force: true });
      }
    },
    30_000,
  );

  test(
    "serves /api/v1/rph/chord-ws and filters 300+ sessions by chat in SQLite without top-200 truncation",
    async () => {
      const dir = tempDataDir("rpe-w1-catalog-");
      const { app, server, composed, baseUrl, token } = await openComposedApp(dir);
      try {
        const svc = composed.rph()!;
        const base = 1_700_000_000_000;
        for (let i = 0; i < 5; i++) {
          await svc.daemon.catalog.upsertSession({
            id: `w1-asst-${i}`, kind: "assistant", title: `Older Thread ${i}`,
            scope: { user: OWNER, chat: "chat-alpha" },
            dbPath: join(dir, `a${i}.sqlite`), archived: false,
            createdAt: base + i, updatedAt: base + i, meta: {},
          });
        }
        await svc.daemon.catalog.upsertSession({
          id: "w1-chatless-0", kind: "assistant", title: "General Thread",
          scope: { user: OWNER },
          dbPath: join(dir, "g0.sqlite"), archived: false,
          createdAt: base + 10, updatedAt: base + 10, meta: {},
        });
        for (let i = 0; i < 300; i++) {
          await svc.daemon.catalog.upsertSession({
            id: `w1-job-${i}`, kind: "job", title: `Job ${i}`,
            scope: { user: OWNER, chat: "chat-alpha" },
            dbPath: join(dir, `j${i}.sqlite`), archived: false,
            createdAt: base + 10_000 + i, updatedAt: base + 10_000 + i, meta: {},
          });
        }

        const headers = { authorization: `Bearer ${token}` };
        const chatAssistantsRes = await fetch(
          `${baseUrl}/api/v1/rph/sessions?chat=chat-alpha&kind=assistant&limit=50`,
          { headers },
        );
        expect(chatAssistantsRes.status).toBe(200);
        const chatAssistants = (await chatAssistantsRes.json()) as { sessions: { id: string }[] };
        expect(chatAssistants.sessions.length).toBe(5);

        const chatlessRes = await fetch(
          `${baseUrl}/api/v1/rph/sessions?chat=none&limit=50`,
          { headers },
        );
        expect(chatlessRes.status).toBe(200);
        const chatless = (await chatlessRes.json()) as { sessions: { id: string }[] };
        expect(chatless.sessions.map(s => s.id)).toContain("w1-chatless-0");

        // Direct WebSocket connection on reverse-proxy-safe /api/v1/rph/chord-ws path
        const wsClient = await connectRphDaemon({
          url: `${baseUrl}/api/v1/rph/chord-ws`,
          subprotocols: [CHORD_PROTOCOL, `${TOKEN_PROTOCOL_PREFIX}${token}`],
          reconnect: false,
        });
        try {
          const viaChord = await wsClient.listSessions({
            kind: "assistant",
            scope: { chat: "chat-alpha" },
            limit: 50,
          });
          expect(viaChord.length).toBe(5);
        } finally {
          await wsClient.close();
        }
      } finally {
        await server.stop();
        await app.close();
        rmSync(dir, { recursive: true, force: true });
      }
    },
    30_000,
  );

  test(
    "confirm-lane write host tools park natively on Pi-Durable ApprovalSignal via bindHostTools and run once approved",
    async () => {
      const dir = tempDataDir("rpe-w1-confirm-");
      const { app, server, composed } = await openComposedApp(dir);
      const turns = composed.turns()!;
      let fauxSvc: Awaited<ReturnType<typeof createRphService>> | null = null;
      try {
        const owner = app.auth.owner ?? OWNER;
        const store = turns.store.user(owner);
        await app.writes.run(() => store.createChat({ id: "chat-confirm" }), "creating confirm chat");
        await turns.chats.place(owner, "chat-confirm", { character: null, chat: { name: "Harbor" } });
        await turns.env.files.write(
          { user: owner, chat: "chat-confirm", session: "s" },
          "RPE.yml",
          { op: "write", text: "permissions:\n  engine: confirm\n" },
          "owner",
        );

        await turns.store.projections.ensureReady(owner, "chat-confirm");
        const clockBefore = (await store.headFor("chat-confirm", null)).state.world.clock;
        fauxSvc = await createRphService({
          app,
          dataDir: join(dir, "rph-confirm"),
          workerMode: "prebuilt",
          faux: [
            {
              calls: [{
                name: "world_apply",
                args: {
                  operations: [{ op: "pass_time", minutes: 30, source: { from: "improvised" } }],
                },
              }],
            },
            "Clock advanced.",
          ],
        });
        bindHostTools(fauxSvc, turns, app);

        const catalog = await connectRphDaemon({
          reconnect: false,
          openLink: () => {
            const [c, s] = createMemoryLinkPair();
            fauxSvc!.daemon.acceptLink(s, { kind: "owner" });
            return c;
          },
        });
        try {
          const created = await catalog.createSession({
            kind: "assistant",
            title: "Confirm Gate Thread",
            scope: { user: owner, chat: "chat-confirm" },
          });
          const session = await catalog.openSession(created.id);
          try {
            await session.submit({ text: "Advance the clock by 30 minutes." });
            const deadline = Date.now() + 10_000;
            while (Date.now() < deadline && session.getSnapshot().pendingApprovals.length === 0) {
              await Bun.sleep(25);
            }
            const parked = session.getSnapshot().pendingApprovals;
            expect(parked.length).toBe(1);
            expect(parked[0]?.tool).toBe("world_apply");
            expect(parked[0]?.preview).toMatchObject({ lane: "engine", tool: "world_apply" });
            expect((await store.headFor("chat-confirm", null)).state.world.clock).toBe(clockBefore);

            const delivered = await session.answerApproval({
              taskId: parked[0]!.taskId,
              key: parked[0]!.key,
              digest: parked[0]!.digest,
              approved: true,
            });
            expect(delivered).toBe(true);

            const doneDeadline = Date.now() + 10_000;
            while (
              Date.now() < doneDeadline &&
              !session.getSnapshot().view.entries.some(e => JSON.stringify(e.model).includes("Clock advanced."))
            ) {
              await Bun.sleep(25);
            }
            const toolResults = session.getSnapshot().view.entries
              .flatMap(e => e.model ?? [])
              .filter(m => m.role === "toolResult");
            expect(toolResults.length).toBeGreaterThan(0);
            expect(JSON.stringify(toolResults)).not.toContain("approval_required");
            expect((await store.headFor("chat-confirm", null)).state.world.clock).toBe(clockBefore + 30);
          } finally {
            await session.close();
          }
        } finally {
          await catalog.close();
        }
      } finally {
        await fauxSvc?.close();
        await server.stop();
        await app.close();
        rmSync(dir, { recursive: true, force: true });
      }
    },
    30_000,
  );

  test("GET /api/v1/rph/sessions enforces scope.user + before cursor, and /read + /window run on Read Plane with 0 workers", async () => {
    const dir = tempDataDir("rpe-rph-readplane-");
    const { server, app, composed, baseUrl, token } = await openComposedApp(dir);
    try {
      const svc = composed.rph()!, h = { Authorization: `Bearer ${token}` }, jsonH = { ...h, "Content-Type": "application/json" };
      const ids: string[] = [];
      for (let i = 0; i < 3; i++) {
        const res = await fetch(`${baseUrl}/api/v1/rph/sessions`, { method: "POST", headers: jsonH, body: JSON.stringify({ kind: "assistant", title: `Owner Thread ${i}`, scope: { chat: "chat-page" } }) });
        expect(res.status).toBe(200);
        ids.push(((await res.json()) as { id: string }).id);
        await Bun.sleep(5);
      }
      const foreign = await svc.daemon.catalog.createSession({ kind: "assistant", title: "Foreign User Thread", scope: { user: "other-user", chat: "chat-page" } });
      const allRes = await fetch(`${baseUrl}/api/v1/rph/sessions?chat=chat-page&limit=10`, { headers: h });
      expect(allRes.status).toBe(200);
      const allBody = (await allRes.json()) as { sessions: Array<{ id: string }>; next?: string };
      expect(allBody.sessions.map(s => s.id)).not.toContain(foreign.id);
      expect(allBody.sessions.length).toBe(3);
      const page1 = (await (await fetch(`${baseUrl}/api/v1/rph/sessions?chat=chat-page&limit=2`, { headers: h })).json()) as { sessions: Array<{ id: string }>; next?: string };
      expect(page1.sessions.length).toBe(2);
      expect(page1.next).toBeTruthy();
      const page2 = (await (await fetch(`${baseUrl}/api/v1/rph/sessions?chat=chat-page&limit=2&before=${encodeURIComponent(page1.next!)}`, { headers: h })).json()) as { sessions: Array<{ id: string }> };
      expect(page2.sessions.length).toBe(1);
      expect(new Set([...page1.sessions, ...page2.sessions].map(s => s.id))).toEqual(new Set(ids));
      const byId = (await (await fetch(`${baseUrl}/api/v1/rph/sessions?chat=chat-page&before=${page1.sessions[1]!.id}`, { headers: h })).json()) as { sessions: Array<{ id: string }> };
      expect(byId.sessions.map(s => s.id)).toEqual(page2.sessions.map(s => s.id));
      const foreignCursor = (await (await fetch(`${baseUrl}/api/v1/rph/sessions?chat=chat-page&before=${foreign.id}`, { headers: h })).json()) as { sessions: Array<{ id: string }> };
      expect(foreignCursor.sessions).toEqual([]);
      const workersBefore = Object.keys(svc.daemon.workers.state()).length;
      expect((await fetch(`${baseUrl}/api/v1/rph/sessions/${ids[0]}/read`)).status).toBe(401);
      expect((await fetch(`${baseUrl}/api/v1/rph/sessions/${ids[0]}/window`)).status).toBe(401);
      expect((await fetch(`${baseUrl}/api/v1/rph/sessions/${foreign.id}/read`, { headers: h })).status).toBe(404);
      expect((await fetch(`${baseUrl}/api/v1/rph/sessions/${foreign.id}/window`, { headers: h })).status).toBe(404);
      const readRes = await fetch(`${baseUrl}/api/v1/rph/sessions/${ids[0]}/read?limit=10`, { headers: h });
      expect(readRes.status).toBe(200);
      const readBody = (await readRes.json()) as { session: { id: string }; conversationId: number; entries: unknown[] };
      expect(readBody.session.id).toBe(ids[0]!);
      expect(Array.isArray(readBody.entries)).toBe(true);
      const winRes = await fetch(`${baseUrl}/api/v1/rph/sessions/${ids[0]}/window`, { headers: h });
      expect(winRes.status).toBe(200);
      expect(Array.isArray(((await winRes.json()) as { items: unknown[] }).items)).toBe(true);
      expect(Object.keys(svc.daemon.workers.state()).length).toBe(workersBefore);
    } finally {
      await server.stop();
      await app.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);
});
