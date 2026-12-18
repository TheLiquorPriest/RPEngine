// §5.3. Page access only. The board enumerates candidates at a host cut,
// then asks Stock for one authorized run and generation at a time.
import { route, RouteError, shape } from "../app";
import type { BoardRange, BoardRead } from "../shared/board";
import { isRecord } from "../shared/json";
import { readBoard, boardField, boardReader } from "./rooms/board-compat";
import type { Turns } from "./lane";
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

export function boardRoutes(turns: Turns) {
  const page = readBoard(turns), field = boardField(turns);
  const selection = (run: string, { chat, session, turn, generation }: { chat?: string; session: string; turn?: string; generation?: string }) =>
    ({ run, chat: chat ?? null, session, turn, generation });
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
        return boardReader(turns, auth, signal, query);
      },
    }),
  ] as const;
}
