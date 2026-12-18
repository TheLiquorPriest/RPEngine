// Authenticated RPE routes for embedded RPH 2.1.1 (PLAN §1, 1.md W1):
// - GET /api/v1/rph/health
// - GET /api/v1/rph/sessions (?chat=none | ?chat=<id> | ?kind=... | ?archived=...)
// - POST /api/v1/rph/sessions
// - POST /api/v1/rph/chord (Via-Lumiverse Relay Chord tunnel -> RPH_CHORD_KIND LiveHub -> Relay)
// - GET /chord (Direct WebSocket upgrade with Sec-WebSocket-Protocol: rpe.chord + rpe.token.<key>)
// - POST/GET/DELETE /mcp (RPH Streamable HTTP MCP with RPE domain actions)
import type { Link } from "rp-harness/client";
import type { SessionSummary } from "rp-harness/contracts";
import { liveKind, rawRoute, route, RouteError, shape, type LiveHub, type Route } from "../../app";
import { BG_CONTEXT } from "../../tree/ranged";
import { registerRphService } from "./definitions-api";
import { undoRoutes } from "./undo-routes";
import type { RphService } from "./service";

export const RPH_HEALTH_PATH = "/api/v1/rph/health";
export const RPH_SESSIONS_PATH = "/api/v1/rph/sessions";
export const RPH_SESSION_READ_PATH = "/api/v1/rph/sessions/:id/read";
export const RPH_SESSION_WINDOW_PATH = "/api/v1/rph/sessions/:id/window";
export const RPH_CHORD_RELAY_PATH = "/api/v1/rph/chord";
export const RPH_CHORD_WS_PATH = "/api/v1/rph/chord-ws";
export const RPH_CHORD_WS_LEGACY_PATH = "/chord";
export const RPH_MCP_PATH = "/mcp";
export const CHORD_PROTOCOL = "rpe.chord";
export const CHORD_LIVE_PREFIX = "rph-chord:";

const T = shape.text();
const N = shape.number();
const B = shape.yesNo();
const opt = shape.optional;

export const RPH_CHORD_KIND = liveKind("rph.chord", {
  data: shape.object({
    linkId: T,
    frame: opt(T),
    closed: opt(B),
  }),
  does: "A daemon-to-client Chord binary frame or link-close notice carried over Lumiverse's live relay.",
});

const sessionKindShape = shape.oneOf("chat", "assistant", "job", "story", "standing");
const sessionSummaryShape = shape.object({
  id: T,
  kind: sessionKindShape,
  title: shape.text(),
  scope: shape.record(shape.text()),
  archived: B,
  createdAt: N,
  updatedAt: N,
  conversationId: opt(N),
});

interface RelayLinkState {
  readonly linkId: string;
  readonly outgoing: string[];
  readonly incoming: string[];
  total: number;
  ack: number;
  sent: number;
  readonly user: string;
  readonly messageListeners: Set<(bytes: Uint8Array) => void>;
  readonly closeListeners: Set<() => void>;
  closed: boolean;
}

// Keep at most three unacknowledged pieces in the live budget. A multipart
// frame stays on one ordered link, even across separate relay flushes.
const PART = 180 * 1024;

function encodeBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64");
}

function decodeBase64(text: string): Uint8Array {
  const buf = Buffer.from(text, "base64");
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
}

function createWebSocketChordLink(): {
  link: Link;
  handlers: {
    onOpen(send: (bytes: Uint8Array) => void, close: () => void): void;
    onMessage(bytes: Uint8Array): void;
    onClose(): void;
  };
} {
  const messageListeners = new Set<(bytes: Uint8Array) => void>();
  const closeListeners = new Set<() => void>();
  let sendFn: ((bytes: Uint8Array) => void) | undefined;
  let closeFn: (() => void) | undefined;
  let pending: Uint8Array[] = [];
  let closed = false;

  const fireClose = () => {
    if (closed) return;
    closed = true;
    pending = [];
    for (const fn of [...closeListeners]) fn();
    closeListeners.clear();
    messageListeners.clear();
  };

  const link: Link = {
    send(bytes) {
      if (closed) return;
      if (sendFn) sendFn(bytes);
      else pending.push(bytes);
    },
    onMessage(listener) {
      messageListeners.add(listener);
      return () => { messageListeners.delete(listener); };
    },
    close() {
      if (closed) return;
      closeFn?.();
      fireClose();
    },
    onClose(listener) {
      if (closed) {
        listener();
        return () => {};
      }
      closeListeners.add(listener);
      return () => { closeListeners.delete(listener); };
    },
  };

  return {
    link,
    handlers: {
      onOpen(send, close) {
        if (closed) {
          close();
          return;
        }
        sendFn = send;
        closeFn = close;
        for (const frame of pending) send(frame);
        pending = [];
      },
      onMessage(bytes) {
        if (closed) return;
        for (const fn of [...messageListeners]) fn(bytes);
      },
      onClose() {
        fireClose();
      },
    },
  };
}

export function rphRoutes(getService: () => RphService | null, live: LiveHub): { routes: Route[]; closeLinks(): void } {
  const relayLinks = new Map<string, RelayLinkState>();
  const unregisterService = registerRphService(getService);

  const requireService = (): RphService => {
    const svc = getService();
    if (!svc) throw new RouteError(503, "Embedded RPH daemon is not mounted.");
    return svc;
  };

  const requireOwnedSession = async (svc: RphService, id: string, user: string): Promise<SessionSummary> => {
    const session = await svc.daemon.catalog.getSession(id);
    if (!session || session.scope.user !== user) {
      throw new RouteError(404, "Session not found.");
    }
    return session;
  };

  const closeRelayLink = (linkId: string, notifyClient: boolean): void => {
    const state = relayLinks.get(linkId);
    if (!state || state.closed) return;
    state.closed = true;
    relayLinks.delete(linkId);
    if (notifyClient) {
      RPH_CHORD_KIND.publish(live, `${CHORD_LIVE_PREFIX}${linkId}`, { linkId, closed: true });
    }
    for (const fn of [...state.closeListeners]) fn();
    state.closeListeners.clear();
    state.messageListeners.clear();
  };

  function flush(state: RelayLinkState) {
    while (!state.closed && state.outgoing.length && state.sent - state.ack < 3) {
      const frame = `:${++state.sent}${state.outgoing.shift()!}`;
      RPH_CHORD_KIND.publish(live, CHORD_LIVE_PREFIX + state.linkId, { linkId: state.linkId, frame });
    }
  }

  const healthRoute = route({
    method: "GET",
    path: RPH_HEALTH_PATH,
    access: "page",
    group: "service",
    does: "Health and worker status of RPE's embedded RPH 2.1.1 daemon.",
    reply: shape.object({
      ok: B,
      version: T,
      pid: N,
      workerMode: shape.oneOf("plugins", "prebuilt"),
      uptimeMs: N,
      workers: shape.record(shape.json()),
    }),
    handle() {
      const status = requireService().daemon.status();
      return {
        ok: status.ok,
        version: status.version,
        pid: status.pid,
        workerMode: status.workerMode,
        uptimeMs: status.uptimeMs,
        workers: status.workers as unknown as Record<string, import("../../shared/json").JsonValue>,
      };
    },
  });

  const listSessionsRoute = route({
    method: "GET",
    path: RPH_SESSIONS_PATH,
    access: "page",
    group: "sessions",
    does: "List embedded RPH sessions owned by the caller, supporting ?chat=none, ?chat=<id>, ?kind=..., ?archived=..., ?before=<cursor>, and ?limit=...",
    query: {
      chat: opt(T),
      kind: opt(sessionKindShape),
      archived: opt(B),
      before: opt(T),
      limit: opt(shape.whole({ least: 1 })),
    },
    reply: shape.object({
      sessions: shape.list(sessionSummaryShape),
      next: opt(T),
    }),
    async handle({ query, user }) {
      const svc = requireService();
      const limit = query.limit ?? 50;
      const archived = query.archived ?? false;
      let before: { updatedAt: number; id: string } | undefined;
      if (query.before !== undefined) {
        const match = /^(\d+):(.+)$/.exec(query.before);
        if (match && Number.isSafeInteger(Number(match[1]))) {
          before = { updatedAt: Number(match[1]), id: match[2]! };
        } else {
          const cursorSession = await svc.daemon.catalog.getSession(query.before);
          if (!cursorSession || cursorSession.scope.user !== user) return { sessions: [] };
          before = { updatedAt: cursorSession.updatedAt, id: cursorSession.id };
        }
      }
      const scope = {
        user,
        ...(query.chat === "none"
          ? { chatNone: true as const }
          : query.chat !== undefined
            ? { chat: query.chat }
            : {}),
      };
      const rows: SessionSummary[] = await svc.daemon.catalog.listSessions({
        archived,
        ...(query.kind !== undefined ? { kind: query.kind } : {}),
        scope,
        ...(before ? { before } : {}),
        limit: limit + 1,
      });
      const sessions = rows.slice(0, limit);
      const last = rows.length > limit ? sessions.at(-1) : undefined;
      return { sessions, ...(last ? { next: `${last.updatedAt}:${last.id}` } : {}) };
    },
  });

  const readSessionRoute = route({
    method: "GET",
    path: RPH_SESSION_READ_PATH,
    access: "page",
    group: "sessions",
    does: "Worker-free Read-Plane snapshot of a session conversation (entries, actors, rooms, approvals, questions, context inventory; 0 SessionWorker spawns).",
    query: {
      conversationId: opt(shape.whole({ least: 1 })),
      limit: opt(shape.whole({ least: 1 })),
      minEntryId: opt(shape.whole({ least: 1 })),
      maxEntryId: opt(shape.whole({ least: 1 })),
      order: opt(shape.oneOf("ascending", "descending")),
    },
    reply: shape.object({
      session: sessionSummaryShape,
      conversationId: N,
      view: shape.json(),
      entries: shape.json(),
      hasEarlier: B,
      taskGraph: shape.json(),
      actors: shape.json(),
      rooms: shape.json(),
      pendingApprovals: shape.json(),
      pendingQuestions: shape.json(),
      contextInventory: shape.json(),
      activeRun: B,
      provenance: opt(shape.json()),
    }),
    async handle({ params, query, user }) {
      const svc = requireService();
      await requireOwnedSession(svc, params.id, user);
      const result = await svc.daemon.readPlane.readConversation({
        id: params.id,
        ...(query.conversationId !== undefined ? { conversationId: query.conversationId } : {}),
        ...(query.limit !== undefined ? { limit: query.limit } : {}),
        ...(query.minEntryId !== undefined ? { minEntryId: query.minEntryId } : {}),
        ...(query.maxEntryId !== undefined ? { maxEntryId: query.maxEntryId } : {}),
        ...(query.order !== undefined ? { order: query.order } : {}),
      }, BG_CONTEXT as never);
      if (!result) throw new RouteError(404, "Session not found.");
      return result as unknown as {
        session: SessionSummary;
        conversationId: number;
        view: import("../../shared/json").JsonValue;
        entries: import("../../shared/json").JsonValue;
        hasEarlier: boolean;
        taskGraph: import("../../shared/json").JsonValue;
        actors: import("../../shared/json").JsonValue;
        rooms: import("../../shared/json").JsonValue;
        pendingApprovals: import("../../shared/json").JsonValue;
        pendingQuestions: import("../../shared/json").JsonValue;
        contextInventory: import("../../shared/json").JsonValue;
        activeRun: boolean;
        provenance?: import("../../shared/json").JsonValue;
      };
    },
  });

  const windowSessionRoute = route({
    method: "GET",
    path: RPH_SESSION_WINDOW_PATH,
    access: "page",
    group: "sessions",
    does: "Worker-free Read-Plane context window inventory for a session (0 SessionWorker spawns).",
    query: {
      conversationId: opt(shape.whole({ least: 1 })),
    },
    reply: shape.object({
      items: shape.json(),
      tokens: opt(N),
      capacity: opt(N),
    }),
    async handle({ params, query, user }) {
      const svc = requireService();
      await requireOwnedSession(svc, params.id, user);
      const inventory = await svc.daemon.readPlane.readContextInventory({
        id: params.id,
        ...(query.conversationId !== undefined ? { conversationId: query.conversationId } : {}),
      }, BG_CONTEXT as never);
      if (!inventory) throw new RouteError(404, "Session not found.");
      return inventory as unknown as {
        items: import("../../shared/json").JsonValue;
        tokens?: number;
        capacity?: number;
      };
    },
  });

  const createSessionRoute = route({
    method: "POST",
    path: RPH_SESSIONS_PATH,
    access: "page",
    group: "sessions",
    does: "Create a new session in RPE's embedded RPH catalog.",
    body: shape.object({
      kind: opt(sessionKindShape),
      title: opt(shape.text()),
      scope: opt(shape.record(shape.text())),
    }),
    reply: sessionSummaryShape,
    async handle({ body, user }) {
      const svc = requireService();
      const scope = { ...(body.scope ?? {}), user };
      return svc.daemon.catalog.createSession({
        ...(body.kind !== undefined ? { kind: body.kind } : {}),
        ...(body.title !== undefined ? { title: body.title } : {}),
        scope,
      });
    },
  });

  const relayChordRoute = route({
    method: "POST",
    path: RPH_CHORD_RELAY_PATH,
    access: "page",
    group: "live",
    does: "Tunnel client-to-daemon Chord frames (open, send, close) when operating over Lumiverse's HTTP relay.",
    body: shape.object({
      op: shape.oneOf("open", "send", "close"),
      linkId: T,
      frame: opt(shape.text()),
    }),
    reply: shape.object({
      ok: B,
      linkId: T,
    }),
    handle({ body, user }) {
      const svc = requireService();
      const { op, linkId, frame } = body;
      const existing = relayLinks.get(linkId);
      if (existing && existing.user !== user) throw new RouteError(404, "Unknown Chord link.");
      if (op === "open") {
        if (relayLinks.has(linkId)) closeRelayLink(linkId, false);
        const state: RelayLinkState = {
          linkId,
          user,
          outgoing: [], incoming: [], total: 0, ack: 0, sent: 0,
          messageListeners: new Set(),
          closeListeners: new Set(),
          closed: false,
        };
        relayLinks.set(linkId, state);
        const link: Link = {
          send(bytes) {
            if (state.closed) return;
            const data = encodeBase64(bytes);
            const total = Math.max(1, Math.ceil(data.length / PART));
            for (let i = 0; i < total; i++) {
              state.outgoing.push(`:${i}:${total}:${data.slice(i * PART, (i + 1) * PART)}`);
            }
            flush(state);
          },
          onMessage(listener) {
            state.messageListeners.add(listener);
            return () => { state.messageListeners.delete(listener); };
          },
          close() {
            closeRelayLink(linkId, true);
          },
          onClose(listener) {
            if (state.closed) {
              listener();
              return () => {};
            }
            state.closeListeners.add(listener);
            return () => { state.closeListeners.delete(listener); };
          },
        };
        svc.daemon.acceptLink(link, { kind: "owner" });
        return { ok: true, linkId };
      }
      if (op === "send") {
        const state = relayLinks.get(linkId);
        if (!state || state.closed || state.user !== user) {
          throw new RouteError(404, `Relay Chord link ${linkId} is not open.`);
        }
        if (typeof frame !== "string") {
          throw new RouteError(400, "Relay Chord send requires a base64 frame.");
        }
        if (frame.startsWith(":ack:")) {
          const ack = Number(frame.slice(5));
          if (ack !== state.ack + 1 || ack > state.sent) throw new RouteError(400, "Unexpected Chord acknowledgement.");
          state.ack = ack;
          flush(state);
          return { ok: true, linkId };
        }
        const part = /^:(\d+):(\d+):([A-Za-z0-9+/=]*)$/.exec(frame);
        const index = Number(part?.[1]), total = Number(part?.[2]), data = part?.[3];
        if (data === undefined || index !== state.incoming.length || !Number.isSafeInteger(total) || total <= index ||
            (index && total !== state.total) || data.length > PART || (index + 1 < total && data.length !== PART)) {
          closeRelayLink(linkId, true);
          throw new RouteError(400, "Unexpected Chord segment.");
        }
        state.total = total;
        state.incoming.push(data);
        if (index + 1 < total) return { ok: true, linkId };
        const bytes = decodeBase64(state.incoming.join(""));
        state.incoming.length = 0;
        for (const fn of [...state.messageListeners]) fn(bytes);
        return { ok: true, linkId };
      }
      closeRelayLink(linkId, false);
      return { ok: true, linkId };
    },
  });

  const handleChordWs = (
    request: Request,
    openChordSocket: import("../../app/routes").RawCall<string, "page">["openChordSocket"],
    endpointPath: string,
  ): Response | undefined => {
    const svc = requireService();
    const offered = (request.headers.get("sec-websocket-protocol") ?? "")
      .split(",")
      .map((p) => p.trim())
      .filter((p) => p !== "");
    if (offered.length > 0 && !offered.includes(CHORD_PROTOCOL)) {
      return Response.json({ error: `Offer protocol ${CHORD_PROTOCOL} to open ${endpointPath}.` }, { status: 400 });
    }
    if (!openChordSocket) {
      return Response.json({ error: "Chord WebSocket upgrades are only available over TCP." }, { status: 426 });
    }
    const { link, handlers } = createWebSocketChordLink();
    const headers = offered.length > 0 ? { "Sec-WebSocket-Protocol": CHORD_PROTOCOL } : undefined;
    const upgraded = openChordSocket({
      onOpen(send, close) {
        handlers.onOpen(send, close);
        svc.daemon.acceptLink(link, { kind: "owner" });
      },
      onMessage: handlers.onMessage,
      onClose: handlers.onClose,
    }, headers);
    return upgraded ? undefined : Response.json({ error: `Open ${endpointPath} as a WebSocket.` }, { status: 426 });
  };

  const chordWsRoute = rawRoute({
    method: "GET",
    path: RPH_CHORD_WS_PATH,
    access: "page",
    group: "live",
    does: "Direct authenticated Chord WebSocket endpoint under /api/v1/* for reverse-proxy-safe rp-harness/client connections.",
    answers: `a binary WebSocket on protocol ${CHORD_PROTOCOL}; 426 if not a WebSocket upgrade, 400 if subprotocols omit ${CHORD_PROTOCOL}`,
    raw: (request, { openChordSocket }) => handleChordWs(request, openChordSocket, RPH_CHORD_WS_PATH),
  });

  const chordWsLegacyRoute = rawRoute({
    method: "GET",
    path: RPH_CHORD_WS_LEGACY_PATH,
    access: "page",
    group: "live",
    does: "Legacy root-path alias for the direct authenticated Chord WebSocket endpoint.",
    answers: `a binary WebSocket on protocol ${CHORD_PROTOCOL}; 426 if not a WebSocket upgrade, 400 if subprotocols omit ${CHORD_PROTOCOL}`,
    raw: (request, { openChordSocket }) => handleChordWs(request, openChordSocket, RPH_CHORD_WS_LEGACY_PATH),
  });

  const mcpHandler = async (request: Request, user: string): Promise<Response> => {
    const svc = requireService();
    return svc.daemon.handleMcp(request, user);
  };

  const mcpPostRoute = rawRoute({
    method: "POST",
    path: RPH_MCP_PATH,
    access: "page",
    group: "service",
    does: "RPH Streamable HTTP MCP endpoint with RPE domain actions.",
    answers: "JSON-RPC 2.0 response or SSE stream per MCP specification",
    raw: (request, { user }) => mcpHandler(request, user),
  });

  const mcpGetRoute = rawRoute({
    method: "GET",
    path: RPH_MCP_PATH,
    access: "page",
    group: "service",
    does: "RPH Streamable HTTP MCP GET endpoint.",
    answers: "405 or MCP session stream response",
    raw: (request, { user }) => mcpHandler(request, user),
  });

  const mcpDeleteRoute = rawRoute({
    method: "DELETE",
    path: RPH_MCP_PATH,
    access: "page",
    group: "service",
    does: "Close an active Streamable HTTP MCP session.",
    answers: "204 when closed, 404 when session is missing",
    raw: (request, { user }) => mcpHandler(request, user),
  });

  return {
    routes: [
      ...undoRoutes(getService),
      healthRoute,
      listSessionsRoute,
      readSessionRoute,
      windowSessionRoute,
      createSessionRoute,
      relayChordRoute,
      chordWsRoute,
      chordWsLegacyRoute,
      mcpPostRoute,
      mcpGetRoute,
      mcpDeleteRoute,
    ],
    closeLinks() {
      unregisterService();
      for (const linkId of [...relayLinks.keys()]) closeRelayLink(linkId, true);
    },
  };
}
