// PLAN §3. Owner reads are scoped to the selected daemon session and revision.
import { type CallAuth, route, RouteError, shape } from "../app";
import type { SessionClient } from "rp-harness/client";
import type { Turns } from "./lane";
import { authenticated, ownerScope } from "./auth-scope";
import { refuseJoined } from "../store";
import type { PaneLocation, PaneRange } from "../shared/panes";
import { isRecord } from "../shared/json";
import type { PaneSelection, PaneWindow, PaneWindowPage, PaneWindowRow } from "../shared/panes";
import { nonblank } from "./evidence/journal";
import { digest } from "./evidence/scope";
export const id = shape.text({ blank: false });
export const opt = shape.optional(id);
export const location = {
  session: id, generation: id, space: id, branch: id, epoch: id, reality: opt, scene: opt, input: opt, attempt: opt, take: opt, turn: shape.optional(shape.turnId()),
};
export const span = { from: shape.whole({ least: 0 }), to: shape.whole({ least: 0 }), cursor: opt };
const page = { method: "GET", access: "page", group: "live" } as const;
export const get = { ...page, joined: true } as const;
export const rangeReply = shape.carried<PaneRange>("PaneRange", "../panes", "A field of an immutable revision at UTF-16 offsets.",
  "a field range", (v): v is PaneRange => isRecord(v) && isRecord(v.scope) && typeof v.revision === "string"
    && typeof v.from === "number" && typeof v.to === "number" && Array.isArray(v.missing)
    && (v.next === undefined ? v.cursor === undefined : typeof v.cursor === "string"));
const section = shape.oneOf("members", "parts", "locks", "history", "speech", "children");
const head = shape.carried<PaneWindow>("PaneWindow", "../panes", "The current visible window revision.", "a window head",
  (v): v is PaneWindow => isRecord(v) && isRecord(v.scope) && nonblank(v.generation) && nonblank(v.name) && nonblank(v.revision)
    && (v.life === "scene" || v.life === "turn" || v.life === "chat"));
const rows = shape.carried<PaneWindowPage>("PaneWindowPage", "../panes", "One section of a selected window revision.",
  "a window page", (v): v is PaneWindowPage => isRecord(v) && isRecord(v.scope) && nonblank(v.name) && nonblank(v.revision)
    && v.asOf === v.revision && Array.isArray(v.items) && Array.isArray(v.gaps) && v.more === nonblank(v.next));

type Request = { auth: CallAuth; signal: AbortSignal };
export function address(turns: Turns, call: Request, query: PaneLocation) {
  const { user } = call.auth;
  const { session, turn, chat } = query;
  const at = chat ? { user, session, turn, chat } : { user, session };
  const { generation, path: scope } = ownerScope(at);
  const check = async () => {
    call.signal.throwIfAborted();
    if (!(await authenticated(turns.app, call.auth))) throw new RouteError(403, "forbidden");
    if (turn) {
      await refuseJoined(turns.store.db, user, turn, chat);
      if (!chat) throw new RouteError(400, "chat_required");
    }
    if (generation !== query.generation || query.space !== scope.space || query.epoch !== scope.epoch ||
      query.branch !== scope.branch || turn && !(await turns.runs.ofTurn(user, turn)).some(r => r.session === session && r.chat === chat))
      throw new RouteError(409, "stale");
  };
  const position = { generation, scope };
  const { boardReadRows: limit, boardReadBytes: bytes } = turns.app.config.live;
  return {
    ...position, limit,
    check,
    async visit<T>(fn: (client: SessionClient) => Promise<T>) {
      const result = await turns.harness.visit(at, fn);
      await check();
      if (result === undefined) throw new RouteError(404, "missing");
      if (Buffer.byteLength(JSON.stringify(result)) > bytes) throw new RouteError(413, "oversize");
      return result;
    },
    page<T>(items: T[], asOf: string, cursor?: string) {
      const from = Number(cursor ?? 0);
      if (!Number.isSafeInteger(from) || from < 0 || from > items.length) throw new RouteError(409, "stale");
      const end = Math.min(items.length, from + limit), more = end < items.length;
      return { ...position, asOf, items: items.slice(from, end), gaps: [], oldest: items.length ? "1" : null,
        high: String(items.length), through: String(end), more, ...(more && { next: String(end) }) };
    },
    range({ from, to }: { from: number; to: number }, revision: string, field: string, text: string) {
      if (to < from || from > text.length) throw new RouteError(400, "invalid_range");
      const end = Math.min(to, text.length, from + Math.floor(bytes / 8));
      return { ...position, revision, field, from, to: end, total: text.length, text: text.slice(from, end), missing: [],
        ...(end < Math.min(to, text.length) && { next: end, cursor: String(end) }) };
    },
  };
}

export function windowRoutes(turns: Turns) {
  const path = "/api/v1/chats/:chat/windows/:window";
  type Args = Request & { params: { chat: string; window: string }; query: PaneLocation & { revision?: string } };
  async function read(call: Args) {
    const { chat, window: name } = call.params;
    const { session, turn, revision: at } = call.query;
    const ctx = address(turns, call, { ...call.query, chat });
    await ctx.check();
    const room = await turns.harness.windows.read({ user: call.auth.user, chat, session, turn }, name);
    if (!room) throw new RouteError(404, "missing");
    const revision = digest([session, name, room.revision, room.messageCount, room.members, room.lock, room.parts.map(p => p.lock)]);
    if (at && at !== revision) throw new RouteError(409, "stale");
    const header = { name, revision, scope: ctx.scope, generation: ctx.generation, life: "chat" as const };
    const detail = (kind: string, id: string, text: string) => ({ space: ctx.scope.space, kind, id, rev: revision, digest: digest(text) });
    const fields: PaneWindowRow[] = [
      ...[room.members.owner, ...room.members.writers].filter(Boolean).map((who,i) => ({ section: "members" as const, who, as: i ? "writer" as const : "owner" as const })),
      ...room.members.readers.map(who => ({ section:"members" as const,who,as:"reader" as const })),
      ...room.parts.map(p => ({ section: "parts" as const, name: p.name, order: p.order, version: room.revision, detail: detail("window-part",p.name,p.text) })),
      ...room.conversation.map(m => ({ section: "speech" as const, id: String(m.id), from: m.from, at: m.at, turn: turn ?? "", detail: detail("window-speech",String(m.id),m.text) })),
      ...room.inside.map(name => ({ section: "children" as const, name })),
    ];
    await ctx.check();
    return { ctx, header, fields, room };
  }
  return [
    route({
      ...get, path, does: "Read the head or one section at an exact window revision.",
      query: { ...location, revision: opt, section: shape.optional(section), cursor: opt }, reply: shape.union(head, rows),

      async handle(call) {
        const { ctx, header, fields } = await read(call);
        return !call.query.section ? header : { ...header, ...ctx.page(fields.filter(f => f.section === call.query.section), header.revision, call.query.cursor) };
      },
    }),
    route({
      ...get, path: "/api/v1/chats/:chat/windows/:window/range", does: "Read part of a visible window field or conversation line.",
      query: { ...location, ...span, revision: id, id, kind: shape.oneOf("window-part", "window-speech"), rev: id, digest: id, part: opt },

      reply: rangeReply,
      async handle(call) {
        const { ctx, header, room } = await read(call);
        const { id, kind, rev } = call.query;
        const text = kind === "window-part" ? room.parts.find(p => p.name === id)?.text : room.conversation.find(m => String(m.id) === id)?.text;
        if (text === undefined || rev !== header.revision || digest(text) !== call.query.digest) throw new RouteError(409, "stale");
        return ctx.range(call.query, rev, id, text);
      },
    }),
    route({
      ...page, path: "/api/v1/chats/:chat/windows", does: "Read the head or one section at an exact window revision.",
      reply: shape.carried<PaneSelection>("PaneSelection", "../panes", "The current visible window revision.", "a window head",
        (v): v is PaneSelection => isRecord(v) && isRecord(v.location) && nonblank(v.name) && nonblank(v.revision)),

      async handle(call) {
        const { chat } = call.params, { user } = call.auth;
        if (!(await authenticated(turns.app, call.auth))) throw new RouteError(403, "forbidden");
        const run = (await turns.runs.ofChatKept(user, chat, 1))[0];
        if (!run) throw new RouteError(404, "missing");
        const { session, turn } = run, { path, generation } = ownerScope(run);
        const location = { ...path, session, turn, generation, chat };
        const name = (await turns.harness.windows.list({ user, chat, session, turn }))[0]?.id;
        if (!name) throw new RouteError(404, "missing");
        const { header } = await read({ ...call, params: { chat, window: name }, query: location });
        return { name, location, revision: header.revision };
      },
    }),
  ] as const;
}
