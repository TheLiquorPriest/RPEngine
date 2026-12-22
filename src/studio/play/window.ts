// UX §§3.5, 5.1 and API ch. 3. Keep a bounded two-way keyset window around the reader.
// Heights are sparse differences from an estimate. Prefix sums and offset lookup are logarithmic.
import { useEffect, useRef, useState } from "preact/hooks";
import type { ChroniclePage, PlayClient, Turn } from "./client";

export class Heights {
  private tree = new Map<number, number>();
  private rows = new Map<number, number>();
  constructor(readonly count: number, private estimate = 300) {}
  top(index: number) {
    let sum = index * this.estimate;
    for (let i = index; i > 0; i -= i & -i) sum += this.tree.get(i) ?? 0;
    return sum;
  }
  measure(index: number, height: number) {
    if (height <= 0 || index < 0 || index >= this.count) return false;
    const change = height - (this.rows.get(index) ?? this.estimate);
    if (!change) return false;
    this.rows.set(index, height);
    for (let i = index + 1; i <= this.count; i += i & -i) this.tree.set(i, (this.tree.get(i) ?? 0) + change);
    return true;
  }
  index(y: number) {
    let lo = 0, hi = this.count;
    while (lo + 1 < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (this.top(mid) <= y) lo = mid;
      else hi = mid;
    }
    return lo;
  }
}

export interface Anchor { seq: number; offset: number }
export function restoreAnchor(key: string): Anchor | undefined {
  try {
    const anchor = JSON.parse(sessionStorage.getItem(key) ?? "null");
    if (anchor && Number.isSafeInteger(anchor.seq) && Number.isFinite(anchor.offset)) return anchor;
  } catch { /* A private browser can disallow session storage. */ }
}
export function saveAnchor(key: string, anchor?: Anchor) {
  try {
    if (anchor && key.startsWith('["play",') && !key.endsWith(":prior") && anchor.offset===0) {
      const old=restoreAnchor(key);
      if (old && old.seq>anchor.seq) sessionStorage.setItem(key+":prior",JSON.stringify(old));
    }
    if (anchor) sessionStorage.setItem(key, JSON.stringify(anchor));
    else sessionStorage.removeItem(key);
  } catch { /* In-memory scrolling still works. */ }
}
export function locate(items: readonly Turn[], seq: number) {
  let lo = 0, hi = items.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (items[mid].turnSeq < seq) lo = mid + 1;
    else hi = mid;
  }
  return Math.max(0, Math.min(items.length - 1, lo));
}

type Seek = "older" | "newer" | "latest" | "refresh" | number;
interface Shelf {
  page?: ChroniclePage;
  older: boolean;
  newer: boolean;
  target?: Anchor;
}
const size = 32;
export function useChronicle(client: PlayClient, initial: ChroniclePage | undefined, active: boolean,
  position: { current: Anchor | undefined }, liveHead: number | undefined, following: {current: boolean}) {
  const [shelf, set] = useState<Shelf>(() => ({ page: initial, older: !!initial?.nextCursor,
    newer: !!initial && (initial.items.at(-1)?.turnSeq ?? 0) < initial.asOfTurnSeq, target: position.current }));
  const current = useRef(shelf);
  const [loading, wait] = useState(false);
  const [failure, fail] = useState<{ error: unknown; seek: Seek }>();
  const running = useRef<AbortController | undefined>(undefined);
  const dirty = useRef(false);
  const visible = useRef(active);
  visible.current = active;
  async function load(requested: Seek, followOnly = false) {
    const seek = followOnly && !following.current ? "refresh" : requested;
    const edge = seek === "older" || seek === "newer";
    if (!visible.current || document.hidden) {
      if (!edge) dirty.current = true;
      return;
    }
    const old = current.current, items = old.page?.items ?? [];
    if (edge && (running.current || !items.length || !old[seek])) return;
    running.current?.abort();
    const ctrl = running.current = new AbortController();
    wait(true);
    fail(undefined);
    const anchor = seek === "refresh" ? position.current : undefined;
    const seq = typeof seek === "number" ? seek : anchor?.seq;
    const forward = seq !== undefined && seq !== old.page?.asOfTurnSeq;
    const query = new URLSearchParams({ limit: String(size) });
    if (seek === "older") query.set("beforeTurnSeq", String(items[0].turnSeq));
    else if (seek === "newer") query.set("afterTurnSeq", String(items.at(-1)!.turnSeq));
    else if (forward) query.set("afterTurnSeq", String(seq - 1));
    try {
      const page = await client.get<ChroniclePage>("/chronicle?" + query, ctrl.signal);
      if (ctrl.signal.aborted) return;
      const fetched = [...page.items].sort((a, b) => a.turnSeq - b.turnSeq);
      let older = !!page.nextCursor, newer = (fetched.at(-1)?.turnSeq ?? 0) < page.asOfTurnSeq;
      if (forward) {
        if (!fetched.length && page.asOfTurnSeq) {
          await load("latest");
          return;
        }
        older = seq > 1;
        newer = !!page.nextCursor;
      }
      let rows = fetched;
      if (edge && old.page?.headSeq !== page.headSeq) {
        await load("refresh");
        return;
      }
      if (seek === "older") {
        rows = [...fetched, ...items].slice(0, size * 3);
        newer = old.newer || rows.length < items.length + fetched.length;
      } else if (seek === "newer") {
        rows = [...items, ...fetched].slice(-size * 3);
        older = old.older || rows.length < items.length + fetched.length;
        newer = !!page.nextCursor;
      }
      const target = edge || followOnly && !following.current ? position.current : anchor ?? (seq ? { seq, offset: 0 } : undefined);
      current.current = { page: { ...page, items: rows }, older, newer, target };
      set(current.current);
      dirty.current = false;
    } catch (error) {
      if (!ctrl.signal.aborted) fail({ error, seek });
    } finally {
      if (running.current === ctrl) {
        running.current = undefined;
        wait(false);
      }
    }
  }
  useEffect(() => {
    function resume() {
      if (!active || document.hidden) return;
      const page = current.current.page;
      if (running.current) return;
      if (!page) void load("refresh");
      else if (dirty.current || liveHead != null && liveHead > page.headSeq) void load("latest", true);
    }
    resume();
    document.addEventListener("visibilitychange", resume);
    return () => {
      document.removeEventListener("visibilitychange", resume);
    };
  }, [client, active, liveHead, shelf.page?.headSeq]);
  useEffect(() => {
    return () => {
      if (running.current) {
        dirty.current = true;
        running.current.abort();
        running.current = undefined;
      }
    };
  }, [client, active]);
  return { ...shelf, load, loading, failure };
}
