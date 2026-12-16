// Live §5.3. Queries shared by recovery and expanded rows. Keep the page
// declarations local until the route table includes the board routes.
import type { BoardKey, BoardPath, BoardRange, BoardRead, BoardStream } from "../../shared/board";
import type { Timers } from "../roads";
import { RpeError } from "../client";

type Position = { cursor?: string };
type BoardScopeQuery = { chat?: string; session: string; turn?: string };
type BoardSpanQuery = BoardScopeQuery & Position & { generation: string; from: number; to: number };
type BoardRunParam = { run: string };
type Get<P, Q, R = BoardRead, J = true> = {
  params: P; query: Q; reply: R; joined: J; body: undefined; long: false; paged: false;
};

interface BoardRoutes {
  "GET /api/v1/chats/:chat/board": Get<{ chat: string }, Position & { turn?: string }>;
  "GET /api/v1/jobs/board": Get<Record<string, never>, Position, BoardRead, false>;
  "GET /api/v1/runs/:run/board": Get<BoardRunParam, BoardScopeQuery & Position & { generation?: string; from?: number; agent?: string }>;
  "GET /api/v1/runs/:run/whole": Get<BoardRunParam, BoardScopeQuery & Position & { generation: string; seqs: string }>;
  "GET /api/v1/runs/:run/range": Get<BoardRunParam, BoardSpanQuery & { seq: number; rev: string; field: BoardRange["field"] }, BoardRange>;
  "GET /api/v1/runs/:run/stream": Get<BoardRunParam, BoardSpanQuery & { agent: string; call: number; attempt: number; field: "text" | "thinking" }, BoardRange>;
}

declare module "../../shared/api" {
  interface ApiRoutes extends BoardRoutes {}
}

export function where({ generation, scope: { chat, session, turn } }: BoardKey) {
  return { chat, session, turn, generation };
}

export function sourceId({ scope: { user, chat, session, turn }, run, generation }: BoardKey): string {
  return JSON.stringify([user, chat, session, turn, run, generation]);
}

export function streamId(head: BoardStream): string {
  return JSON.stringify([sourceId(head), head.agent, head.call, head.attempt]);
}

export function samePath(a: BoardPath, b: BoardPath): boolean {
  return a.space === b.space && a.branch === b.branch && a.epoch === b.epoch && a.reality === b.reality
    && a.scene === b.scene && a.input === b.input && a.turn === b.turn && a.attempt === b.attempt && a.take === b.take;
}

export function check(ok: unknown): asserts ok {
  if (!ok) throw new RpeError(409, "stale");
}

export function checkedText(part: BoardRange, key: BoardKey, path: BoardPath, field: string, from: number, to: number): string {
  check(part.run === key.run && part.generation === key.generation && part.field === field && part.from === from && part.to <= to);
  // An unavailable range carries the catalog path. It supplies no data and
  // must never be mistaken for an attempt change or hide a refusal.
  if (part.unavailable) throw new RpeError(part.unavailable === "forbidden" ? 403 : part.unavailable === "stale" || part.unavailable === "expired" ? 409 : 503, part.unavailable);
  check(samePath(part.scope, path) && part.epoch === path.epoch);
  if (part.missing.length || !part.text || part.text.length !== part.to - from || !part.text.isWellFormed()
    || (part.to < to && (!part.cursor || part.next !== part.to))) throw new RpeError(503, "unavailable");
  return part.text;
}

/** Each bounded read has its own deadline and releases its timer on navigation. */
export function deadline(timers: Timers, ms: number, request: AbortController) {
  const timer = timers.setTimeout(() => request.abort(new RpeError(408, "unavailable")), ms);
  function release() {
    timers.clearTimeout(timer);
    request.signal.removeEventListener("abort", release);
  }
  request.signal.addEventListener("abort", release);
  return release;
}
