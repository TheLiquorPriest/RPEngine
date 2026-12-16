// Live §5.4. A scroll belongs to this list, never the drawer or its host.
// Only ids, path coordinates and source positions survive an authorized refresh.
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import type { BoardPath } from "../../shared/board";
import { reach } from "../live-follow";
import { useUiSetting } from "../ui-settings";
import type { Whole } from "../whole";
import type { ColumnProps } from "./column";
import type { BoardItem } from "./model";
import { samePath } from "./read";

export { scrollerOf } from "../live-follow";

interface Point { id: string; path: BoardPath }
function point(item?: BoardItem): Point | undefined {
  return item && { id: item.id, path: item.head.path };
}
function matches(p: Point | undefined, item: BoardItem) {
  return p?.id === item.id && samePath(p.path, item.head.path);
}

interface Position {
  following: boolean;
  anchor?: Point;
  offset: number;
  cursor?: Point;
  open?: Point;
  through: Map<string, number>;
  calls: Set<string>;
  unread: number;
}

const saved = new WeakMap<Whole | AbortSignal, Map<string, Position>>();
// Minimum button height in the host theme. Measured rows correct the estimate
// at both edges. Overscan one viewport row on either side when the share allows.
const pitch = 40;
const clamp = (n: number, max: number) => Math.max(0, Math.min(max, n));

export function useFollow({ id, data, rows, active, limit, selected, pick, reader }: ColumnProps) {
  const list = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const owner = reader?.signal ?? data.whole;
  const slot = JSON.stringify([reader?.id, id]);
  const budget = useUiSetting("boardRows");
  const initial = owner && saved.get(owner)?.get(slot);
  const position = useRef<Position>(initial ?? { following: active, offset: 0, unread: 0, through: new Map(), calls: new Set() });
  const state = position.current;
  const [, draw] = useState(0);
  function set(next: Position) {
    position.current = next;
    draw(n => n + 1);
  }
  const [height, resize] = useState(0);
  const pending = useRef<string | undefined>(undefined);
  const lastSelection = useRef(initial?.cursor?.id);
  const previous = useRef(active);
  const top = useRef(0);
  const count = rows.length;
  const size = Math.min(limit, height ? Math.ceil(height / pitch) + 2 : limit, count);
  const choice = selected && rows.find(row => row.id === selected);
  const external = choice && lastSelection.current !== selected && selected !== state.cursor?.id ? point(choice) : undefined;
  const following = (state.following || active && !state.anchor && !state.through.size) && !external;
  const anchor = external ?? state.anchor ?? point(rows[0]);
  const at = following ? -1 : rows.findIndex(row => matches(anchor, row));
  const start = following ? count - size : clamp(at - (size > 2 ? 1 : 0), count - size);
  const end = start + size;
  const visible = rows.slice(start, end);
  const cursor = visible.find(row => matches(external ?? state.cursor, row)) ?? (following ? visible.at(-1) : visible[0]);
  const newest = rows.at(-1);
  // Display time can tie or go backwards across executions. Count new rows
  // by source sequence. Completing a visible call replaces its existing row.
  const through = new Map(state.through);
  // A start may fall outside the current page before its completion arrives.
  const calls = new Set(state.calls);
  let added = 0;
  for (const row of rows) {
    const source = row.head.id;
    const old = state.through.get(source);
    if (!following && state.through.size && (active || previous.current) && (old !== undefined || row.head.active)
      && row.seq > (old ?? 0) && !state.calls.has(row.id)) added++;
    if (row.kind === "call_started") calls.add(row.id);
    else if (row.kind === "call_ended" || row.kind === "call_failed") calls.delete(row.id);
    if (row.seq > (through.get(source) ?? 0)) {
      through.delete(source);
      through.set(source, row.seq);
    }
  }
  while (through.size > budget) through.delete(through.keys().next().value!);
  while (calls.size > budget) calls.delete(calls.keys().next().value!);
  const unread = following ? 0 : state.unread + added;

  function buttons() {
    return Array.from(body.current?.querySelectorAll<HTMLButtonElement>("button[data-board-row]") ?? []);
  }
  function place() {
    const el = list.current;
    if (!el) return;
    // A displaced page can remove the anchor temporarily. Show its first
    // available row while keeping the original id for the return trip.
    const button = !following && buttons().find(b => b.getAttribute("data-board-row") === (at < 0 ? rows[0]?.id : anchor?.id));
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
    if (!count) return;
    if (pending.current) {
      buttons().find(b => b.getAttribute("data-board-row") === pending.current)?.focus({ preventScroll: true });
      pending.current = undefined;
    }
    const ended = previous.current && !active;
    previous.current = active;
    lastSelection.current = choice ? selected : undefined;
    const next: Position = { ...state, anchor, unread, through, calls, following: following && !ended };
    if (external || following) {
      next.anchor = external ?? point(newest);
      next.offset = 0;
      next.cursor = external ?? point(cursor);
    }
    // Observing a watch tick must not schedule a second redraw.
    position.current = next;
    if (owner) {
      const positions = saved.get(owner) ?? new Map<string, Position>();
      saved.set(owner, positions);
      positions.delete(slot);
      positions.set(slot, next);
      while (positions.size > budget) {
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
    const item = key ? visible.find(row => row.id === key) : rows[clamp(n, count - 1)];
    set({ ...position.current, following: false, anchor: point(item), offset: key ? offset : 0 });
  }

  function go(n: number, live = false) {
    const row = rows[clamp(n, count - 1)];
    if (!row) return;
    pending.current = row.id;
    set({ ...position.current, following: live && active, cursor: point(row), anchor: point(row), offset: 0,
      unread: live ? 0 : unread });
    pick(row.id);
  }
  function toggle(row: BoardItem) {
    const here = point(row);
    set({ ...position.current, following: false, cursor: here, anchor: here, offset: 0, open: matches(state.open, row) ? undefined : here });
    pick(row.id);
  }
  function page(direction: -1 | 1) {
    const overscan = size > 2 ? 1 : 0;
    go(direction > 0 ? end : start - size + overscan);
  }
  function focus(row: BoardItem) {
    if (pending.current || matches(position.current.cursor, row) && !following) return;
    const el = list.current;
    const button = buttons().find(b => b.getAttribute("data-board-row") === row.id);
    const offset = el && button ? button.getBoundingClientRect().top - el.getBoundingClientRect().top : 0;
    set({ ...position.current, following: false, anchor: point(row), offset, cursor: point(row) });
    pick(row.id);
  }
  function follow() {
    if (!following) go(count - 1, true);
    else {
      const el = list.current;
      const last = buttons().at(-1);
      const offset = el && last ? last.getBoundingClientRect().top - el.getBoundingClientRect().top : 0;
      set({ ...position.current, following: false, anchor: point(newest), offset });
    }
  }
  return { list, body, start, end, visible, cursor, open: (row: BoardItem) => matches(state.open, row), following, unread,
    above: start * pitch, below: (count - end) * pitch, scroll, go, page, toggle, focus, follow };
}
