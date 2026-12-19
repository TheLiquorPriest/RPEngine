// Embedded RPH 2.1.1 daemon lifecycle for RPE 4.1.1 (PLAN §1, 1.md W1).
// Owns createRphDaemon, prebuilt/plugin worker resolution, Chord V8 IPC host facets
// (tools, live credentials/models without writing keys to SQLite, 4-layer guidance roots),
// and RPE's domain MCP action registration on /mcp.
import { existsSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createRphDaemon,
  formatChordError,
  mcpResult,
  type HostGuidanceProvider,
  type HostModelsProvider,
  type HostToolsProvider,
  type McpDomainAction,
  type RphDaemonHandle,
} from "rp-harness";
import type {
  HostGuidanceRoots,
  HostModelDefault,
  HostModelDefaultAsk,
  HostToolCall,
  HostToolResult,
  HostToolSpec,
} from "rp-harness/contracts";
import { SHIPPED_GUIDANCE } from "rp-harness/helpers";
import { isRecord } from "../../shared/json";
import type { App } from "../../app";
import { connectionDocuments, defaultHostModel, listHostModels, resolveConnectionSecret } from "./models-api";
export { defaultHostModel, listHostModels, resolveConnectionSecret } from "./models-api";
import { RPE_GUIDANCE } from "../../tree";

export function reportDaemonError(log: App["log"], error: unknown) {
  const detail = { error: formatChordError(error) };
  if (isRecord(error) && error.kind === "link_closed" && error.role === "child")
    log.debug?.("RPH client disconnected.", detail);
  else log.error("Embedded RPH daemon error.", detail);
}

export interface RphHostToolBinding {
  definitions(ask: { sessionId: string; scope?: Record<string, string> }): Promise<HostToolSpec[]>;
  invoke(call: HostToolCall): Promise<HostToolResult>;
}

export interface RphServiceOptions {
  app: App;
  dataDir?: string;
  workerMode?: "plugins" | "prebuilt";
  workerBundlePath?: string;
  faux?: NonNullable<Parameters<typeof createRphDaemon>[0]>["faux"];
  hostTools?: RphHostToolBinding;
  resolveChatFolders?: (user: string, chat: string) => Promise<{ character: string; chat: string } | null> | { character: string; chat: string } | null;
  resolveDefaultModel?: (ask: HostModelDefaultAsk) => Promise<HostModelDefault | null>;
  domainMcpActions?: readonly McpDomainAction[];
}

export interface RphService {
  readonly daemon: RphDaemonHandle;
  readonly workerMode: "plugins" | "prebuilt";
  readonly workerBundlePath: string | undefined;
  readonly dataDir: string;
  setHostTools(binding: RphHostToolBinding | undefined): void;
  close(): Promise<void>;
}

function resolveWorkerBundle(explicit?: string): string | undefined {
  if (explicit && existsSync(explicit)) return explicit;
  const stamped = process.env.RPH_SESSION_WORKER;
  if (stamped) {
    const resolved = isAbsolute(stamped) ? stamped : fileURLToPath(new URL(stamped, import.meta.url));
    if (existsSync(resolved)) return resolved;
  }
  const distCandidate = fileURLToPath(new URL("../../../dist/workers/rph-worker.js", import.meta.url));
  if (existsSync(distCandidate)) return distCandidate;
  return undefined;
}

function defaultDomainMcpActions(app: App, getDaemon: () => RphDaemonHandle | undefined): McpDomainAction[] {
  return [
    {
      name: "status",
      description: "Read RPE runtime status, active build version, and embedded RPH worker health.",
      inputSchema: { type: "object", properties: {} },
      async call() {
        const daemon = getDaemon();
        return mcpResult({
          name: "rpe",
          version: app.version,
          owner: app.auth.owner,
          rph: daemon ? daemon.status() : { ok: false },
        });
      },
    },
    {
      name: "sessions_list",
      description: "List RPH sessions in this RPE installation, optionally filtered by chat id or chat=none.",
      inputSchema: {
        type: "object",
        properties: {
          chat: { type: "string" },
          kind: { type: "string" },
          archived: { type: "boolean" },
          limit: { type: "integer", minimum: 1 },
        },
      },
      async call(args) {
        const daemon = getDaemon();
        if (!daemon) return mcpResult({ sessions: [] });
        const limit = typeof args.limit === "number" && Number.isInteger(args.limit) && args.limit > 0 ? args.limit : 50;
        const archived = typeof args.archived === "boolean" ? args.archived : false;
        const chatFilter = typeof args.chat === "string" ? args.chat : undefined;
        const kindFilter = typeof args.kind === "string" ? args.kind as "chat" | "assistant" | "job" | "story" | "standing" : undefined;
        const scope = chatFilter === "none"
          ? { chatNone: true }
          : chatFilter !== undefined
            ? { chat: chatFilter }
            : undefined;
        const sessions = await daemon.catalog.listSessions({
          archived,
          ...(kindFilter ? { kind: kindFilter } : {}),
          ...(scope ? { scope } : {}),
          limit,
        });
        return mcpResult({ sessions });
      },
    },
  ];
}

export async function createRphService(options: RphServiceOptions): Promise<RphService> {
  const { app } = options;
  const dataDir = options.dataDir ?? join(app.paths.root, "rph");
  const workerBundlePath = resolveWorkerBundle(options.workerBundlePath);
  const workerMode: "plugins" | "prebuilt" = options.workerMode ?? (workerBundlePath ? "prebuilt" : "plugins");
  let activeHostTools = options.hostTools;
  let daemonRef: RphDaemonHandle | undefined;

  const hostTools: HostToolsProvider = {
    async definitions(ask) {
      return activeHostTools ? activeHostTools.definitions(ask) : [];
    },
    async invoke(call) {
      if (!activeHostTools) {
        return { isError: true, text: `Host tool ${call.tool} is not registered.` };
      }
      return activeHostTools.invoke(call);
    },
  };

  const hostModels: HostModelsProvider = {
    async resolve(ask) {
      return resolveConnectionSecret(app, ask.provider, ask.modelId, ask.scope?.user);
    },
    async listProviders() {
      const { connections } = await connectionDocuments(app);
      return [...new Set(connections.map(c => c.provider))];
    },
    async listModels(ask) {
      return listHostModels(app, ask.scope?.user);
    },
    async defaultModel(ask) {
      return defaultHostModel(app, ask, options.resolveDefaultModel);
    },
  };

  const hostGuidance: HostGuidanceProvider = {
    async roots(ask): Promise<HostGuidanceRoots> {
      const filesRoot = app.paths.files;
      const user = ask.scope?.user ?? app.auth.owner ?? "";
      const chat = ask.scope?.chat;
      const folders = chat && options.resolveChatFolders ? await options.resolveChatFolders(user, chat) : null;
      const worldDir = folders ? join(filesRoot, "chats", folders.character) : undefined;
      const chatDir = folders ? join(filesRoot, "chats", folders.character, folders.chat) : undefined;
      return {
        shipped: existsSync(join(filesRoot, "defaults")) ? join(filesRoot, "defaults") : existsSync(RPE_GUIDANCE) ? RPE_GUIDANCE : SHIPPED_GUIDANCE,
        user: filesRoot,
        ...(worldDir ? { world: worldDir } : {}),
        ...(chatDir ? { chat: chatDir } : {}),
        allowedTopDirs: {
          world: ["agents", "rules", "skills", "workflows"],
        },
        unreached: [
          "user:chats/**",
          "user:defaults/**",
          "user:jobs/**",
          "user:imported/**",
          "RPE-global.yml",
          "RPE.yml",
          "windows/**",
          "sessions/**/windows/**",
          "**/*.sqlite*",
          "**/*.db*",
        ],
      };
    },
  };

  const domainActions: McpDomainAction[] = [
    ...defaultDomainMcpActions(app, () => daemonRef),
    ...(options.domainMcpActions ?? []),
  ];

  const daemon = await createRphDaemon({
    dataDir,
    pg: app.pg.handle,
    listen: false,
    workerMode,
    ...(workerMode === "prebuilt" && workerBundlePath ? { workerBundlePath } : {}),
    ...(options.faux !== undefined ? { faux: options.faux } : {}),
    guidanceLayers: ["shipped", "global", "character", "chat"],
    hostTools,
    hostModels,
    hostGuidance,
    mcp: {
      namespace: "rpe",
      actions: domainActions,
    },
    onError: error => reportDaemonError(app.log, error),
  });
  daemonRef = daemon;

  return {
    daemon,
    workerMode,
    workerBundlePath,
    dataDir,
    setHostTools(binding) {
      activeHostTools = binding;
    },
    async close() {
      await daemon.close();
    },
  };
}
