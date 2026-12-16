// Live §5.3. Keep mutable offsets out of the trace fold. One range at a
// time per watch, including both fields and all attempts. Publish on its clock.
import type { BoardKey, BoardPath, BoardRead, BoardStream } from "../shared/board";
import type { TraceDelta } from "../shared/api";
import type { Timers } from "./roads";
import { checkedText, deadline, samePath, sourceId, streamId, where } from "./board/read";
import { replyOf, RpeError, type RpeClient } from "./client";

type Field = "text" | "thinking";
interface Segment { at: number; text: string }
interface Part extends Segment {
  end: number;
  bytes: number;
  pending: Segment[];
  missing: boolean;
}
interface Call {
  access: string;
  head: BoardStream;
  path: BoardPath;
  at: number;
  text: Part;
  thinking: Part;
}
const blank = (): Part => ({ at: 0, text: "", end: 0, bytes: 0, pending: [], missing: false });
const fields: Field[] = ["text", "thinking"];
const end = (s: Segment) => s.at + s.text.length;
const encoder = new TextEncoder();
function agrees(a: Segment, b: Segment) {
  const lo = Math.max(a.at, b.at);
  const hi = Math.min(end(a), end(b));
  return lo >= hi || a.text.slice(lo - a.at, hi - a.at) === b.text.slice(lo - b.at, hi - b.at);
}

/** Validate before trimming. A tail never starts on the second code unit of a pair. */
function put(p: Part, s: Segment, rows: number, chars: number) {
  if (!Number.isSafeInteger(s.at) || s.at < 0 || !Number.isSafeInteger(end(s)) || !s.text.isWellFormed()
    || !agrees(p, s) || p.pending.some(other => !agrees(other, s))) throw new RpeError(409, "stale");
  p.end = Math.max(p.end, end(s));
  if (end(s) <= end(p) || p.pending.some(other => other.at <= s.at && end(other) >= end(s))) return;
  p.pending.push(s);
  p.pending.sort((a, b) => a.at - b.at);
  while (p.pending[0] && p.pending[0].at <= end(p)) {
    const piece = p.pending.shift()!;
    const join = end(p) - piece.at;
    p.text += piece.text.slice(join);
    p.bytes += encoder.encode(piece.text.slice(join)).length;
    if (p.bytes > chars) {
      let cut = 0;
      for (const point of p.text) {
        p.bytes -= encoder.encode(point).length;
        cut += point.length;
        if (p.bytes <= chars) break;
      }
      p.text = p.text.slice(cut);
      p.at += cut;
    }
  }
  if (end(p) >= p.end) p.missing = false;
  if (p.pending.length > rows || p.pending.reduce((n, part) => n + encoder.encode(part.text).length, 0) > chars) {
    // The range will also have to cover the displaced suffix.
    p.pending.length = 0;
  }
}

export class Streams {
  private calls = new Map<string, Call>();
  private reading?: { call: Call; controller: AbortController };
  constructor(private client: RpeClient, private limits: () => { rows: number; chars: number; timers: Timers; readMs: number },
    private changed: () => void, private failed: (error: RpeError) => void) {}

  sync(page: BoardRead) {
    const active = new Map<string, Call>();
    const { access } = page;
    if (!access?.trim()) return this.clear();
    for (const head of page.streamHeads) {
      const run = page.runs.find(r => sourceId(r) === sourceId(head));
      if (!run || run.state !== "active" || run.ended !== undefined || run.source !== "live") continue;
      const id = streamId(head);
      const old = this.calls.get(id);
      const call = old && old.access === access && samePath(old.path, run.path)
        && (head.textAt ?? 0) >= (old.head.textAt ?? 0) && (head.thinkingAt ?? 0) >= (old.head.thinkingAt ?? 0)
        ? old : { head, access, path: run.path, at: 0, text: blank(), thinking: blank() };
      // A new verified page can see a previously uncommitted prefix.
      // Replaying trace rows reuses the same head and cannot spin a retry.
      if (head !== call.head) {
        call.head = head;
        call.text.missing = call.thinking.missing = false;
      }
      call.text.end = Math.max(call.text.end, head.textAt ?? 0);
      call.thinking.end = Math.max(call.thinking.end, head.thinkingAt ?? 0);
      active.set(id, call);
    }
    this.calls = active;
    if (this.reading && !this.current(this.reading.call)) this.cancel();
    this.recover();
  }

  suspend(key: BoardKey) {
    const id = sourceId(key);
    for (const [name, call] of this.calls) if (sourceId(call.head) === id) this.calls.delete(name);
    if (this.reading && !this.current(this.reading.call)) this.cancel();
    this.recover();
  }

  clear() {
    this.calls.clear();
    this.cancel();
  }

  private cancel() {
    this.reading?.controller.abort();
    this.reading = undefined;
  }

  private current(call: Call) {
    return this.calls.get(streamId(call.head)) === call;
  }

  piece(head: BoardStream, piece: TraceDelta) {
    const call = this.calls.get(streamId(head));
    if (!call || !piece.path || !samePath(piece.path, call.path) || !piece.scope || !piece.generation
      || piece.attempt !== head.attempt || piece.agent !== head.agent || piece.call !== head.call
      || sourceId({ ...piece, scope: piece.scope, generation: piece.generation }) !== sourceId(head)) return;
    const { rows, chars } = this.limits();
    for (const field of fields) {
      const text = piece[field];
      if (text === undefined) continue;
      const at = field === "text" ? piece.textAt : piece.thinkingAt;
      if (at === undefined) throw new RpeError(409, "stale");
      put(call[field], { text, at }, rows, chars);
    }
    call.at = Math.max(call.at, piece.at);
    this.recover();
  }

  private recover() {
    if (this.reading) return;
    for (const call of this.calls.values()) for (const field of fields) {
      const part = call[field];
      if (part.missing || end(part) >= part.end) continue;
      const controller = new AbortController();
      this.reading = { call, controller };
      const { timers, readMs } = this.limits();
      const release = deadline(timers, readMs, controller);
      const to = part.pending[0]?.at ?? part.end;
      this.read(call, field, end(part), to, controller.signal).catch(error => {
        if (!this.current(call)) return;
        // A positioned piece may have filled this interval while the
        // range was in flight. It still cannot override an access refusal.
        if (end(part) < to) part.missing = true;
        if (error instanceof RpeError && [401, 403, 409, 410].includes(error.status)) this.failed(error);
      }).finally(() => {
        release();
        if (this.reading?.controller !== controller) return;
        this.reading = undefined;
        if (this.current(call)) this.changed();
        this.recover();
      });
      return;
    }
  }

  private async read(call: Call, field: Field, from: number, to: number, signal: AbortSignal) {
    const { head, path } = call;
    const { agent, attempt, run } = head;
    const { rows, chars } = this.limits();
    let cursor: string | undefined;
    let revision: string | undefined;
    for (let i = 0; i < rows && from < to; i++) {
      const query = { ...where(head), agent, attempt, call: head.call, field, from, to, cursor };
      const part = replyOf(await this.client.call("GET /api/v1/runs/:run/stream", { run }, { query, singleAttempt: true, signal }));
      signal.throwIfAborted();
      if (!this.current(call)) return;
      if (part.unavailable === "forbidden") throw new RpeError(403, part.unavailable);
      if (part.agent !== agent || part.attempt !== attempt || part.call !== head.call
        || revision !== undefined && revision !== part.revision) throw new RpeError(409, "stale");
      const text = checkedText(part, head, path, field, from, to);
      if (!part.revision?.trim()) throw new RpeError(409, "stale");
      revision = part.revision;
      put(call[field], { at: from, text }, rows, chars);
      from = part.to;
      cursor = part.cursor;
      this.changed();
    }
    if (from < to) call[field].missing = true;
  }

  get(head: BoardStream) {
    const call = this.calls.get(streamId(head));
    if (!call) return null;
    return { text: call.text.text, thinking: call.thinking.text, at: call.at,
      missing: fields.some(f => call[f].missing || call[f].at > 0 || call[f].end > end(call[f])) };
  }
}

/** The parent already redraws on the watch clock. No per-token subscription. */
export function useStreamed(streams: Streams | null, head?: BoardStream) {
  return head ? streams?.get(head) ?? null : null;
}
