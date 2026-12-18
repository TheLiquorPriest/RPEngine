// PLAN §2B. Play HUD run identity and Jobs request deadlines.
import type { BoardKey } from "../../shared/board";
import type { Timers } from "../roads";
import { RpeError } from "../client";

export function sourceId({ scope: { user, chat, session, turn }, run, generation }: BoardKey): string {
  return JSON.stringify([user, chat, session, turn, run, generation]);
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
