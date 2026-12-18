// The MCP server: JSON-RPC 2.0 over stdio, one message per line (MCP's stdio transport). Calls run
// side by side and each is answered when it is done, one whole line at a time; one world's writes
// still go one by one (KitContext.serialize). The tools come from whichever agent kit the host has
// loaded now (DESIGN §23): when it swaps one in, the client is told the tool list changed. Protocol
// types, versions, error codes and JSON-RPC message parsing come from `pi-mcp` via `rp-harness/mcp`;
// this file keeps the stdio framing and server dispatch.

import {
  isJsonRpcRequest,
  JSON_RPC_ERROR_CODES,
  McpError,
  parseJsonRpcMessage,
  SUPPORTED_PROTOCOL_VERSIONS,
  type CallToolResult,
  type InitializeParams,
  type InitializeResult,
  type JsonRpcErrorResponse,
  type JsonRpcId,
  type JsonRpcMessage,
  type JsonRpcNotification,
  type JsonRpcSuccessResponse,
  type ListToolsResult,
  type Tool,
  type ToolAnnotations,
} from "rp-harness/mcp";
import type { JsonObject } from "../shared/json";
import { isRecord } from "../shared/json";
import type { AgentKit, KitContext } from "./kit-api";
import { CLI_NAME, CLI_VERSION } from "./version";

/** The protocol versions this server speaks, newest first; a client asking for another gets the newest. */
export const PROTOCOL_VERSIONS = SUPPORTED_PROTOCOL_VERSIONS;

// Short and stable: the core sends it once, and it never follows the extension's updates, so the
// guidance itself is lre_guide's, which does.
const WORKFLOW = `Tools for LumiRPEngine (LRE) worlds on the user's Lumiverse: the persistent world simulations their roleplay chats play. Read lre_guide before anything else: the world model, how to work on a world, and the mistakes that are easy to make; look kinds, fields, effects and formulas up with lre_docs. The draft is the user's Build draft: if one is stored before you start, ask them before you touch it. Commit or discard every draft you start; never leave one lying around. These tools follow the LumiRPEngine installed on the user's Lumiverse: when it updates, the tool list changes, and lre_guide says what is new.`;

export function instructions(readOnly: boolean): string {
  return readOnly ? `${WORKFLOW}\n\nThis server is read-only: it offers no tool that changes worlds or chats.` : WORKFLOW;
}

/** Where the server's tools come from: the kit loaded now, and what each call runs with. */
export interface ToolHost {
  readonly readOnly: boolean;
  kit(): AgentKit;
  /** Waited for before each call: a session checks there whether LumiRPEngine's kit moved on. */
  ready(): Promise<void>;
  /** The client's `initialize`: the harness that runs this server (its clientInfo.name), or null when it gave none. */
  initialized?(harness: string | null): void;
  /** The client was answered a `tools/list` with this kit build's tools: a client that never lists again (Lumiverse's) keeps them. */
  listed?(build: string): void;
  readonly context: KitContext;
}

/** A JSON-RPC response sent by the server (`id: null` when a parse or invalid-request error had no valid id). */
export type RpcReply = JsonRpcSuccessResponse | (Omit<JsonRpcErrorResponse, "id"> & { id: JsonRpcId | null });

const fail = (id: JsonRpcId | null, code: number, message: string): RpcReply => ({ jsonrpc: "2.0", id, error: { code, message } });

function errorIdOf(message: unknown): JsonRpcId | null {
  if (!isRecord(message)) return null;
  const raw = message.id;
  return typeof raw === "string" || (typeof raw === "number" && Number.isFinite(raw)) ? raw : null;
}

export class McpServer {
  constructor(private readonly host: ToolHost) {}

  /** One message (or a batch) in, its reply out; null when nothing answers it (a notification, a client's reply). */
  async handle(message: unknown): Promise<RpcReply | RpcReply[] | null> {
    if (!Array.isArray(message)) return this.one(message);
    if (message.length === 0) return fail(null, JSON_RPC_ERROR_CODES.invalidRequest, "Invalid Request: an empty batch");
    const replies = (await Promise.all(message.map((m) => this.one(m)))).filter((r): r is RpcReply => r !== null);
    return replies.length > 0 ? replies : null;
  }

  private async one(message: unknown): Promise<RpcReply | null> {
    let parsed: JsonRpcMessage;
    try {
      parsed = parseJsonRpcMessage(message);
    } catch (error) {
      const code = error instanceof McpError ? error.code : JSON_RPC_ERROR_CODES.invalidRequest;
      return fail(errorIdOf(message), code, error instanceof Error ? error.message : String(error));
    }
    // Notifications (notifications/initialized, notifications/cancelled…) and responses to requests we never send get no reply.
    if (!isJsonRpcRequest(parsed)) return null;
    const { id, method } = parsed;
    const params = isRecord(parsed.params) ? parsed.params : {};
    const reply = (result: InitializeResult | ListToolsResult | CallToolResult | JsonObject): RpcReply => ({ jsonrpc: "2.0", id, result });
    try {
      switch (method) {
        case "initialize": {
          const init = params as Partial<InitializeParams>;
          const protocolVersion = PROTOCOL_VERSIONS.find((v) => v === init.protocolVersion) ?? PROTOCOL_VERSIONS[0];
          this.host.initialized?.(isRecord(init.clientInfo) && typeof init.clientInfo.name === "string" ? init.clientInfo.name : null);
          const result: InitializeResult = {
            protocolVersion,
            capabilities: { tools: { listChanged: true } },
            serverInfo: { name: CLI_NAME, version: CLI_VERSION },
            instructions: instructions(this.host.readOnly),
          };
          return reply(result);
        }
        case "ping":
          return reply({});
        case "tools/list": {
          const kit = this.host.kit();
          const tools: Tool[] = kit.tools(this.host.readOnly).map((t) => ({
            name: t.name,
            description: t.description,
            inputSchema: t.inputSchema,
            annotations: t.annotations as ToolAnnotations,
          }));
          this.host.listed?.(kit.build);
          const result: ListToolsResult = { tools };
          return reply(result);
        }
        case "tools/call": {
          if (typeof params.name !== "string") return fail(id, JSON_RPC_ERROR_CODES.invalidParams, "Invalid params: tools/call needs the tool's name");
          await this.host.ready();
          const kit = this.host.kit();
          // An unknown tool is a protocol error (MCP's "Unknown tools"); a known one that refuses answers isError.
          if (!kit.has(params.name)) return fail(id, JSON_RPC_ERROR_CODES.invalidParams, `Unknown tool: ${params.name}`);
          const callResult = await kit.call(params.name, params.arguments, this.host.context);
          const result: CallToolResult = {
            content: [{ type: "text", text: callResult.text }],
            ...(callResult.isError ? { isError: true } : {}),
          };
          return reply(result);
        }
      }
      return fail(id, JSON_RPC_ERROR_CODES.methodNotFound, `Method not found: ${method}`);
    } catch (error) {
      return fail(id, JSON_RPC_ERROR_CODES.internalError, `Internal error: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

export interface LineServer {
  /** Takes text as it arrives; a line that isn't complete yet waits for the rest. */
  feed(chunk: string): void;
  /** Resolves once every message fed so far is answered and written. */
  drain(): Promise<void>;
  /** Sends a notification (`notifications/tools/list_changed`), in turn with the replies; none before the client's initialize is answered. */
  notify(method: string): void;
}

/**
 * The stdio side: each complete line is one message, handled as soon as it arrives, and each reply
 * is written as one line in the order replies are ready, never two at once.
 */
export function lineServer(server: McpServer, write: (line: string) => Promise<void> | void): LineServer {
  let buffer = "";
  let output: Promise<void> = Promise.resolve();
  let initialized = false;
  const working = new Set<Promise<void>>();
  const send = (message: RpcReply | RpcReply[] | JsonRpcNotification): Promise<void> => {
    // A client that went away can't be answered; the replies after it still try.
    output = output.then(() => write(JSON.stringify(message))).catch(() => undefined);
    return output;
  };
  const take = (line: string): void => {
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      void send(fail(null, JSON_RPC_ERROR_CODES.parseError, "Parse error"));
      return;
    }
    const job: Promise<void> = server.handle(message).then((reply) => {
      if (reply === null) return;
      const sent = send(reply);
      // Queued behind the initialize answer, a notification never reaches the client before it.
      if (isJsonRpcRequest(message) && message.method === "initialize") initialized = true;
      return sent;
    });
    working.add(job);
    void job.finally(() => working.delete(job));
  };
  return {
    feed(chunk) {
      buffer += chunk;
      for (let nl = buffer.indexOf("\n"); nl >= 0; nl = buffer.indexOf("\n")) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (line !== "") take(line);
      }
    },
    async drain() {
      while (working.size > 0) await Promise.all([...working]);
      await output;
    },
    notify(method) {
      if (initialized) void send({ jsonrpc: "2.0", method });
    },
  };
}
