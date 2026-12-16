// Live §5.3. An expanded row owns just one range. Only immutable, complete
// fields can outlive that row, and only within this watch's access lifetime.
import { useEffect, useState } from "preact/hooks";
import type { BoardRange, BoardRow } from "../shared/board";
import type { BoardItem } from "./board/model";
import type { Timers } from "./roads";
import { check, checkedText, deadline, samePath, sourceId, where } from "./board/read";
import { replyOf, RpeError, type RpeClient } from "./client";
import { errorWords } from "./words";

type Field = BoardRange["field"];
interface Chunk {
  text: string;
  next?: { from: number; cursor: string; row: BoardRow };
}

function identity(row: BoardRow, field: Field) {
  return JSON.stringify([sourceId(row), row.seq, row.detail?.rev, field]);
}

export class Whole {
  private cache = new Map<string, string>();
  private pending = new Set<AbortController>();
  private closed = false;

  constructor(private client: RpeClient, private limits: () => { rows: number; chars: number; parallel: number; timers: Timers; readMs: number },
    private failed: (error: RpeError) => void) {}

  close() {
    this.closed = true;
    this.cache.clear();
    for (const request of this.pending) request.abort();
    this.pending.clear();
  }

  async read(item: BoardItem, field: Field, signal: AbortSignal, next?: Chunk["next"]): Promise<Chunk> {
    signal.throwIfAborted();
    if (this.closed) throw new RpeError(403, "forbidden");
    const { rows, chars, parallel, timers, readMs } = this.limits();
    if (this.pending.size >= parallel) throw new RpeError(503, "overloaded");
    const request = new AbortController();
    const release = deadline(timers, readMs, request);
    const cancel = () => request.abort();
    this.pending.add(request);
    signal.addEventListener("abort", cancel);
    try {
      const { run, head, seq } = item;
      check(sourceId(head) === sourceId(item) && head.path.epoch && head.path.space && head.path.branch);
      const base = where(item);
      let row = next?.row ?? item;
      check(sourceId(row) === sourceId(item) && row.seq === seq && (!item.detail || item.detail.rev === row.detail?.rev));
      if (!row.detail || !row.truncated) {
        let cursor: string | undefined;
        for (let i = 0; i < rows; i++) {
          const page = replyOf(await this.client.call("GET /api/v1/runs/:run/whole", { run },
            { query: { ...base, seqs: String(seq), cursor }, singleAttempt: true, signal: request.signal }));
          request.signal.throwIfAborted();
          check(page.scope.space === head.path.space && page.scope.branch === head.path.branch && page.epoch === head.path.epoch && page.scope.epoch === page.epoch);
          const gap = page.gaps[0];
          if (gap) throw new RpeError(gap.reason === "forbidden" ? 403 : gap.reason === "expired" || gap.reason === "stale" ? 409 : 503, gap.reason);
          const found = page.rows[0];
          if (found) {
            check(found.seq === seq && sourceId(found) === sourceId(item) && found.kind === item.kind
              && page.runs.some(r => sourceId(r) === sourceId(item) && samePath(r.path, head.path))
              && (!item.detail || item.detail.rev === found.detail?.rev));
            row = found;
            break;
          }
          if (!page.more) break;
          check(page.next && page.next !== cursor);
          cursor = page.next;
        }
      }
      const detail = row.detail;
      const entry = row.truncated?.find(t => t.field === field);
      if (!detail || !entry) throw new RpeError(503, "unavailable");
      check(detail.rev && detail.space === head.path.space && detail.kind === "trace" && detail.digest === detail.rev && !detail.part
        && entry.ref.id === detail.id && entry.ref.rev === detail.rev && entry.ref.digest === detail.digest
        && entry.ref.space === detail.space && entry.ref.kind === detail.kind && !entry.ref.part
        && Number.isSafeInteger(entry.size) && entry.size >= 0);
      const key = identity(row, field);
      const hit = this.cache.get(key);
      if (hit !== undefined && !next) {
        this.cache.delete(key);
        this.cache.set(key, hit);
        return { text: hit };
      }
      if (!entry.size) return { text: "" };
      const from = next?.from ?? 0;
      const query = { ...base, seq, field, rev: detail.rev, from, to: entry.size, cursor: next?.cursor };
      const part = replyOf(await this.client.call("GET /api/v1/runs/:run/range", { run }, { query, singleAttempt: true, signal: request.signal }));
      request.signal.throwIfAborted();
      check(part.seq === seq && part.revision === detail.rev);
      const text = checkedText(part, item, head.path, field, from, entry.size);
      if (part.to < entry.size && part.cursor) return { text, next: { row, from: part.to, cursor: part.cursor } };
      if (!from && text.length <= chars) {
        this.cache.set(key, text);
        while (this.cache.size > rows || [...this.cache.values()].reduce((n, s) => n + s.length, 0) > chars) {
          this.cache.delete(this.cache.keys().next().value!);
        }
      }
      return { text };
    } catch (error) {
      if (!request.signal.aborted && error instanceof RpeError && [401, 403, 409, 410].includes(error.status)) this.failed(error);
      throw error;
    } finally {
      release();
      signal.removeEventListener("abort", cancel);
      this.pending.delete(request);
    }
  }
}

interface Selection {
  owner: Whole;
  key: string;
  chunk?: Chunk;
  problem?: string;
  after?: Chunk["next"];
}

export function useWhole(owner: Whole | null, item: BoardItem, open: boolean, field: Field = "event") {
  const [shown, show] = useState<Selection | null>(null);
  const key = identity(item, field);
  const current = open && shown?.owner === owner && shown?.key === key ? shown : null;
  const after = current?.after;
  useEffect(() => {
    if (!open || !owner) {
      show(null);
      return;
    }
    const request = new AbortController();
    const selection = { owner, key, after };
    owner.read(item, field, request.signal, after).then(
      chunk => { if (!request.signal.aborted) show({ ...selection, chunk }); },
      error => { if (!request.signal.aborted) show({ ...selection, problem: errorWords(error) }); },
    );
    return () => request.abort();
  }, [owner, key, open, after]);
  const next = current?.chunk?.next;
  return {
    text: current?.chunk?.text ?? null, problem: current?.problem ?? null,
    loading: open && !!owner && !current?.chunk && !current?.problem, more: !!next,
    next: () => { if (owner && next) show({ owner, key, after: next }); },
  };
}
