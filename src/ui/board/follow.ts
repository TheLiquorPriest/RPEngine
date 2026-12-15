// Live §5.4. A scroll belongs to this list, never the drawer or its host.
// Retain only positions under the lifetime of the authorized range reader.
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { reach } from "../live-follow";
import type { Whole } from "../whole";
import type { ColumnProps } from "./column";

export { scrollerOf } from "../live-follow";

interface Position {
  following: boolean;
  anchor?: string;
  offset: number;
  cursor?: string;
  open?: string;
  newest?: { id: string; at: number; run: string; seq: number };
  unread: number;
}

const saved = new WeakMap<Whole, Map<string, Position>>();
// Minimum button height in the host theme. Measured rows correct the estimate
// at both edges. Overscan one viewport row on either side when the share allows.
const pitch = 40;
const clamp = (n: number, max: number) => Math.max(0, Math.min(max, n));

export function useFollow({ id, data, rows, active, limit, selected, pick }: ColumnProps) {
  const list = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const owner = data.whole;
  const initial = owner && saved.get(owner)?.get(id);
  const position = useRef<Position>(initial ?? { following: active, offset: 0, unread: 0 });
  const state = position.current;
  const [, draw] = useState(0);
  function set(next: Position) {
    position.current = next;
    draw(n => n + 1);
  }
  const [height, resize] = useState(0);
  const pending = useRef<string | undefined>(undefined);
  const lastSelection = useRef(initial?.cursor);
  const previous = useRef(active);
  const top = useRef(0);
  const count = rows.length;
  const size = Math.min(limit, height ? Math.ceil(height / pitch) + 2 : limit, count);
  const index = (key?: string) => key ? rows.findIndex(row => row.id === key) : -1;
  const external = lastSelection.current !== selected && index(selected) >= 0 && selected !== state.cursor;
  const following = (state.following || active && !state.anchor && !state.newest) && !external;
  const anchor = external ? selected : state.anchor ?? rows[0]?.id;
  const at = index(anchor);
  const start = following ? count - size : clamp(at - (size > 2 ? 1 : 0), count - size);
  const end = start + size;
  const visible = rows.slice(start, end);
  const chosen = external ? selected : state.cursor;
  const cursor = visible.find(row => row.id === chosen)?.id ?? (following ? visible.at(-1) : visible[0])?.id;
  const newest = rows.at(-1);
  const old = state.newest;
  // Match boardOf's display order. A repeated snapshot or an older page
  // does not increment the count, even when the prior tail has been evicted.
  const later = (row: ColumnProps["rows"][number]) => !old || row.id !== old.id &&
    (row.at - old.at || row.run.localeCompare(old.run) || row.seq - old.seq) > 0;
  const added = old && newest && later(newest) && (active || previous.current) ? rows.filter(later).length : 0;
  const unread = following ? 0 : state.unread + added;

  function buttons() {
    return Array.from(body.current?.querySelectorAll<HTMLButtonElement>("button[data-board-row]") ?? []);
  }
  function place() {
    const el = list.current;
    if (!el) return;
    // A displaced page can remove the anchor temporarily. Show its first
    // available row while keeping the original id for the return trip.
    const button = !following && buttons().find(b => b.getAttribute("data-board-row") === (at < 0 ? rows[0]?.id : anchor));
    if (following && el.clientHeight) el.scrollTop = Math.max(0, el.scrollHeight - el.clientHeight);
    else if (button && el.clientHeight) {
      const shift = button.getBoundingClientRect().top - el.getBoundingClientRect().top - (external || at < 0 ? 0 : state.offset);
      if (Math.abs(shift) >= 1) el.scrollTop += shift;
    }
    top.current = el.scrollTop;
    resize(el.clientHeight || 0);
  }
  const sync = useRef(place);
  useLayoutEffect(() => {
    sync.current = place;
    place();
    if (pending.current) {
      buttons().find(b => b.getAttribute("data-board-row") === pending.current)?.focus({ preventScroll: true });
      pending.current = undefined;
    }
    const ended = previous.current && !active;
    previous.current = active;
    lastSelection.current = index(selected) >= 0 ? selected : undefined;
    const next: Position = { ...state, anchor, unread, following: following && !ended };
    if (newest && (following || later(newest))) {
      const { id, at, run, seq } = newest;
      next.newest = { id, at, run, seq };
    }
    if (external || following) {
      next.anchor = external ? selected : newest?.id;
      next.offset = 0;
      next.cursor = external ? selected : cursor;
    }
    // Observing a watch tick must not schedule a second redraw.
    position.current = next;
    if (owner) {
      const positions = saved.get(owner) ?? new Map<string, Position>();
      saved.set(owner, positions);
      positions.delete(id);
      positions.set(id, next);
      while (positions.size > data.board.sessions.length + data.board.heads.length + 1) {
        positions.delete(positions.keys().next().value!);
      }
    }
  });
  useLayoutEffect(() => {
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => sync.current());
    if (list.current) observer.observe(list.current);
    if (body.current) observer.observe(body.current);
    return () => observer.disconnect();
  }, []);

  function scroll() {
    const el = list.current;
    if (!el || !el.clientHeight || top.current === el.scrollTop) return;
    top.current = el.scrollTop;
    if (active && reach(el).atBottom) {
      set({ ...position.current, following: true, unread: 0 });
      return;
    }
    const y = el.getBoundingClientRect().top;
    const nodes = buttons();
    const first = nodes.find(b => (b.parentElement?.getBoundingClientRect().bottom ?? 0) > y);
    const rect = first?.getBoundingClientRect();
    // A scrollbar drag can land entirely in a spacer.
    const offset = rect ? rect.top - y : 0;
    const key = first && offset < pitch ? first.getAttribute("data-board-row") : null;
    const n = first ? start - Math.ceil(offset / pitch) : count - Math.ceil((el.scrollHeight - el.scrollTop) / pitch);
    set({ ...position.current, following: false, anchor: key ?? rows[clamp(n, count - 1)]?.id, offset: key ? offset : 0 });
  }

  function go(n: number, live = false) {
    const row = rows[clamp(n, count - 1)];
    if (!row) return;
    pending.current = row.id;
    set({ ...position.current, following: live && active, cursor: row.id, anchor: row.id, offset: 0,
      unread: live ? 0 : unread });
    pick(row.id);
  }
  function toggle(key: string) {
    set({ ...position.current, following: false, cursor: key, anchor: key, offset: 0, open: state.open === key ? undefined : key });
    pick(key);
  }
  function page(direction: -1 | 1) {
    const overscan = size > 2 ? 1 : 0;
    go(direction > 0 ? end : start - size + overscan);
  }
  function focus(key: string) {
    if (pending.current || key === position.current.cursor && !following) return;
    const el = list.current;
    const button = buttons().find(b => b.getAttribute("data-board-row") === key);
    const offset = el && button ? button.getBoundingClientRect().top - el.getBoundingClientRect().top : 0;
    set({ ...position.current, following: false, anchor: key, offset, cursor: key });
    pick(key);
  }
  function follow() {
    if (!following) go(count - 1, true);
    else {
      const el = list.current;
      const last = buttons().at(-1);
      const offset = el && last ? last.getBoundingClientRect().top - el.getBoundingClientRect().top : 0;
      set({ ...position.current, following: false, anchor: newest?.id, offset });
    }
  }
  return { list, body, start, end, visible, cursor, open: state.open, following, unread,
    above: start * pitch, below: (count - end) * pitch, scroll, go, page, toggle, focus, follow };
}
