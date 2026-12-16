// §5.3. Page access only. The board enumerates candidates at a host cut,
// then asks Stock for one authorized run and generation at a time.
import { type CallAuth, route, RouteError, shape } from "../app";
import type { BoardRange, BoardRead } from "../shared/board";
import { isRecord } from "../shared/json";
import { JoinedTurnError } from "../store";
import { type BoardBinding, type BoardSelection } from "./board/binding";
import { exact } from "./board/inventory";
import { boardPage } from "./board/page";
import { BoardReader, type BoardSources, type Range, size } from "./board/read";
import { EvidenceError, requireEvidence } from "./evidence/scope";

const text = shape.text({ blank: false });
const positive = shape.whole({ least: 1 });
const offset = shape.whole({ least: 0 });
const cursor = shape.optional(text);
const turn = shape.optional(shape.turnId());
const where = { chat: shape.optional(text), session: text, turn };
const span = { ...where, generation: text, from: offset, to: offset, cursor };
const optional = shape.optional(text);
const reader = shape.object({
  user: text, chat: shape.nullable(text), access: text, expires: shape.optional(positive),
  scope: shape.object({ space: text, branch: text, epoch: text, reality: optional, scene: optional,
    input: optional, turn: optional, attempt: optional, take: optional }),
  target: shape.optional(shape.object({ session: text, run: text, generation: text })),
});
const board = shape.carried<BoardRead>("BoardRead", "../board", "The visible runs and their scanned positions at one inventory revision.",
  "a board page", (v): v is BoardRead => isRecord(v) && isRecord(v.scope) && typeof v.asOf === "string"
    && Array.isArray(v.rows) && Array.isArray(v.watermarks) && Array.isArray(v.streamHeads) && Array.isArray(v.runs)
    && (v.activeComplete === undefined || typeof v.activeComplete === "boolean")
    && Array.isArray(v.gaps) && typeof v.more === "boolean" && v.more === (typeof v.next === "string"));
const range = shape.carried<BoardRange>("BoardRange", "../board", "One authorized field with UTF-16 positions, omissions and continuation.",
  "a field range", (v): v is BoardRange => isRecord(v) && typeof v.run === "string" && isRecord(v.scope)
    && typeof v.generation === "string" && Array.isArray(v.missing) && typeof v.from === "number" && typeof v.to === "number");

interface PageQuery {
  from?: number;
  agent?: string;
  seqs?: string;
  cursor?: string;
}

export function boardRoutes(sources: BoardSources, binding?: BoardBinding) {
  const execute = async <T extends BoardRead | BoardRange>(
    auth: CallAuth, signal: AbortSignal, q: BoardSelection, query: PageQuery | Range, read: (reader: BoardReader) => Promise<T>,
  ): Promise<T> => {
    if (!binding) throw new RouteError(503, "unavailable");
    const { boardReadRows: rows, boardReadBytes: bytes, traceShownChars: chars } = binding.limits;
    if (![rows, bytes, chars].every(Number.isSafeInteger) || rows < 1 || bytes < 1 || chars < 0) throw new RouteError(503, "unavailable");
    if (size([q, query]) > bytes) throw new RouteError(413, "oversize");
    try {
      signal.throwIfAborted();
      requireEvidence(q.run === undefined || q.run && q.session && (q.chat !== null || q.turn === undefined));
      const pin = await binding.snapshot(auth, q, signal);
      requireEvidence(pin.asOf && pin.path.space && pin.path.branch && pin.path.epoch && (!q.turn || q.turn === pin.turn), "stale");
      const reader = new BoardReader(sources, binding, pin, auth, signal);
      reader.check();
      const answer = await read(reader);
      reader.check();
      requireEvidence(pin.settled?.() ?? true, "stale");
      if (size(answer) > bytes) throw new RouteError(413, "oversize");
      return answer;
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof RouteError || error instanceof JoinedTurnError) throw error;
      if (error instanceof EvidenceError) {
        const code = error.code;
        throw new RouteError(code === "invalid" ? 400 : code === "forbidden" ? 403 : code === "stale" ? 409 : 503, code);
      }
      throw new RouteError(503, "unavailable");
    }
  };

  const page = (auth: CallAuth, signal: AbortSignal, q: BoardSelection, query: PageQuery) =>
    execute(auth, signal, q, query, async reader => {
      const { cursor, agent } = query;
      const seqs = query.seqs?.split(",").map(s => /^[1-9]\d*$/.test(s) ? Number(s) : NaN);
      if (seqs) {
        requireEvidence(seqs.length <= reader.binding.limits.boardReadRows && seqs.every(n => Number.isSafeInteger(n) && n < Number.MAX_SAFE_INTEGER));
        seqs.sort((a, b) => a - b);
      }
      const from = seqs?.[0] ?? query.from ?? 1;
      requireEvidence(Number.isSafeInteger(from));
      return boardPage(reader, q, { from, seqs, agent }, cursor);
    });

  const selection = (run: string, { chat, session, turn, generation }: { chat?: string; session: string; turn?: string; generation?: string }) =>
    ({ run, chat: chat ?? null, session, turn, generation });
  const field = (auth: CallAuth, signal: AbortSignal, q: BoardSelection, query: Range) =>
    execute(auth, signal, q, query, reader => reader.range(exact(auth.user, q), query));

  return [
    route({
      method: "GET", path: "/api/v1/chats/:chat/board", access: "page", group: "live", joined: true,
      does: "Read active work, the selected or latest turn and the newest job in this chat. The first page reports whether active discovery is complete independently of historical gaps.",
      query: { turn, cursor }, reply: board,
      handle: ({ auth, signal, params, query }) => page(auth, signal, { chat: params.chat, turn: query.turn }, query),
    }),
    route({
      method: "GET", path: "/api/v1/jobs/board", access: "page", group: "live",
      does: "Read active jobs and the newest job outside chats.",
      query: { cursor }, reply: board,
      handle: ({ auth, signal, query }) => page(auth, signal, { chat: null }, query),
    }),
    route({
      method: "GET", path: "/api/v1/runs/:run/board", access: "page", group: "live", joined: true,
      does: "Read one run from a sequence number, optionally restricted to one generation and agent.",
      query: { ...where, generation: shape.optional(text), from: shape.optional(positive), agent: shape.optional(text), cursor }, reply: board,
      handle: ({ auth, signal, params, query }) => page(auth, signal, selection(params.run, query), query),
    }),
    route({
      method: "GET", path: "/api/v1/runs/:run/whole", access: "page", group: "live", joined: true,
      does: "Resolve comma-separated sequence numbers to immutable event and field references.",
      query: { ...where, generation: text, seqs: text, cursor }, reply: board,
      handle: ({ auth, signal, params, query }) => page(auth, signal, selection(params.run, query), query),
    }),
    route({
      method: "GET", path: "/api/v1/runs/:run/range", access: "page", group: "live", joined: true,
      does: "Read part of a stored field at its exact revision. Resume at next with the returned cursor.",
      query: { ...span, seq: positive, rev: text, field: shape.oneOf("event", "text", "thinking", "arguments", "result") }, reply: range,
      handle: ({ auth, signal, params, query }) => field(auth, signal, selection(params.run, query), query),
    }),
    route({
      method: "GET", path: "/api/v1/runs/:run/stream", access: "page", group: "live", joined: true,
      does: "Recover a missing text or thinking span of one call attempt.",
      query: { ...span, agent: text, call: offset, attempt: offset, field: shape.oneOf("text", "thinking") }, reply: range,
      handle: ({ auth, signal, params, query }) => field(auth, signal, selection(params.run, query), query),
    }),
    route({
      method: "GET", path: "/api/v1/live/board-reader", access: "page", group: "live",
      does: "Whose the page's credential is, where the board can be read and when access ends.",
      query: { chat: optional, turn, session: optional, run: optional, generation: optional }, reply: reader,
      async handle({ auth, signal, query }) {
        if (!binding?.reader) throw new RouteError(503, "unavailable");
        const { boardReadRows: rows, boardReadBytes: bytes } = binding.limits;
        if (![rows, bytes].every(n => Number.isSafeInteger(n) && n > 0)) throw new RouteError(503, "unavailable");
        if (size(query) > bytes) throw new RouteError(413, "oversize");
        const { chat, turn, run, session, generation } = query;
        if (turn && !chat || (run === undefined ? session !== undefined || generation !== undefined : !session || !generation))
          throw new RouteError(400, "invalid");
        try {
          signal.throwIfAborted();
          const grant = await binding.reader(auth, { chat: chat ?? null, turn, session, run, generation }, signal);
          signal.throwIfAborted();
          requireEvidence(grant.current(), "stale");
          if (size(grant.value) > bytes) throw new RouteError(413, "oversize");
          return grant.value;
        } catch (error) {
          signal.throwIfAborted();
          if (error instanceof RouteError) throw error;
          if (error instanceof JoinedTurnError || error instanceof EvidenceError && error.code === "stale")
            throw new RouteError(409, "stale");
          if (error instanceof EvidenceError && error.code === "forbidden") throw new RouteError(403, "forbidden");
          throw new RouteError(503, "unavailable");
        }
      },
    }),
  ] as const;
}
