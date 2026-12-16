// Live §5.4. Measure the page inside its shell and window the rail by pixels.
import type { RefObject } from "preact";
import { useLayoutEffect, useState } from "preact/hooks";
import { brief, words } from "./desktop-words";
import type { BoardLane, BoardSession } from "./model";

export function measure(width: number, columnPx: number, panePx: number): "wide" | "split" | "mobile" {
  return width >= 2 * columnPx + panePx ? "wide" : width >= 2 * columnPx ? "split" : "mobile";
}

export function useRoom(root: RefObject<HTMLElement | null>, drawer: boolean) {
  const [room, set] = useState({ width: 0, height: 0, tap: 40 });
  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    let box = el.parentElement;
    while (box && !/auto|scroll|hidden|clip/.test(getComputedStyle(box).overflowY)) box = box.parentElement;
    const host = box ?? el.ownerDocument.documentElement;
    function read() {
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const width = el.clientWidth || rect.width;
      const top = box ? host.getBoundingClientRect().top : 0;
      const height = Math.floor(host.clientHeight - Math.max(0, rect.top - top));
      const tap = parseFloat(getComputedStyle(el).getPropertyValue("--lre-tap-lg")) || 44;
      set(old => old.width === width && old.height === height && old.tap === tap ? old : { width, height, tap });
    }
    read();
    const observer = new ResizeObserver(read);
    observer.observe(el);
    observer.observe(host);
    if (el.parentElement) observer.observe(el.parentElement);
    return () => observer.disconnect();
  }, [root, drawer]);
  return room;
}

export function nameOf(s: BoardSession) {
  const a = s.agents[0];
  return brief(s.key || (a ? [a.plays || a.definition, a.id].filter(Boolean).join(" · ") : s.work[0]?.agent || words.emptySession));
}

export function laneName(lane: BoardLane) {
  return brief(lane.name || words.emptyLane);
}

export function running(s: BoardSession) {
  return s.heads.some(h => h.active);
}

// Do not mistake a gap or an answer wait for idle.
function foldable(s: BoardSession) {
  return !s.streams.length && !s.work.length && s.heads.length > 0 &&
    s.heads.every(h => h.state === "ended" || h.ended !== undefined);
}

export function rail(lanes: BoardLane[], included: ReadonlySet<BoardSession>, width: number, strip: number, open?: string) {
  let end = 0;
  const bands = lanes.flatMap(lane => {
    const cells = lane.sessions.filter(s => included.has(s)).map(session => {
      const folded = session.id !== open && foldable(session);
      const left = end;
      end += folded ? Math.min(strip, width) : width;
      return { session, folded, left, end };
    });
    return cells.length ? [{ lane, cells }] : [];
  });
  return { bands, end };
}

// Give the current column first claim when there are fewer rows than lists.
export function budget(ids: string[], rows: number, first?: string) {
  const shares = new Map<string, number>();
  const order = first && ids.includes(first) ? [first, ...ids.filter(id => id !== first)] : ids;
  order.forEach((id, i) => shares.set(id, Math.floor(rows / ids.length) + Number(i < rows % ids.length)));
  return shares;
}
