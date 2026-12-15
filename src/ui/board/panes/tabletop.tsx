// Live §5.5. A window onto the recorded room. Like Places, column and row
// start at one. Native scrolling pans the map without moving any pieces.
import { useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import type { SceneEvent, SceneRoom, SceneSquare } from "../../../shared/scene-events";
import { Icon } from "../../icons";
import { useUiSetting } from "../../ui-settings";
import { Pages, type Events } from "./campfire";
import { labels, preview, sameRef, shortcut, square, words } from "./scene-facts";

function onMap(e: SceneEvent, room: SceneRoom): SceneSquare[] {
  switch (e.kind) {
    case "position": return e.place !== room.place ? [] : e.path ?? [e.from, e.to].filter((s): s is SceneSquare => !!s);
    case "sight": return [e.from, e.to];
    case "speech": case "aside": case "intent": case "reaction":
      return room.positions.filter(p => p.id === e.actor).map(p => p.square);
    case "ruling": return e.at ? [e.at] : [];
    case "attempt": return [
      ...room.positions.filter(p => p.id === e.actor).map(p => p.square),
      ...[...room.positions, ...room.fixtures].filter(p => p.id === e.target).map(p => p.square),
    ];
    default: return [];
  }
}

const doors = { open: "'", closed: "+", locked: "×" };
const clamp = (n: number, max: number) => Math.max(1, Math.min(n, max));

function Room({ room, selected, items, select, pause }: Events & { room: SceneRoom }) {
  const { width, height } = room;
  const brief = useUiSetting("briefChars");
  const port = useRef<HTMLDivElement>(null);
  const cell = useRef<HTMLButtonElement>(null);
  const [zoom, scale] = useState(1);
  const marked = useMemo(() => onMap(selected, room).filter(([col, row]) =>
    Number.isInteger(col) && Number.isInteger(row) && col >= 1 && col <= width && row >= 1 && row <= height), [selected, room]);
  const highlight = useMemo(() => new Set(marked.map(square)), [marked]);
  const origin: SceneSquare = marked.at(-1) ?? [Math.ceil(width / 2), Math.ceil(height / 2)];
  const [picked, pick] = useState<SceneSquare>(origin);
  const [x, y] = picked;
  const focus = useRef(false);
  const [area, setArea] = useState({ left: 1, top: 1, across: 1, down: 1, unit: 44 });

  // The first cell measures the actual host-scaled target, even at large text.
  function measure() {
    const el = port.current;
    if (!el) return;
    const unit = el.querySelector("button")?.getBoundingClientRect().width || 44 * zoom;
    const left = clamp(1 + Math.floor((el.scrollLeft || 0) / unit), width);
    const top = clamp(1 + Math.floor(el.scrollTop / unit), height);
    const across = Math.min(width - left + 1, Math.ceil((el.clientWidth || unit) / unit) + 1);
    const down = Math.min(height - top + 1, Math.ceil((el.clientHeight || unit) / unit) + 1);
    setArea(old => old.left === left && old.top === top && old.unit === unit && old.across === across && old.down === down
      ? old : { left, top, across, down, unit });
  }

  function center([col, row]: SceneSquare) {
    const el = port.current;
    if (!el) return;
    el.scrollLeft = Math.max(0, (col - 0.5) * area.unit - (el.clientWidth || area.unit) / 2);
    el.scrollTop = Math.max(0, (row - 0.5) * area.unit - (el.clientHeight || area.unit) / 2);
    measure();
  }

  useLayoutEffect(() => {
    const observer = new ResizeObserver(measure);
    observer.observe(port.current!);
    measure();
    return () => observer.disconnect();
  }, [zoom]);
  useLayoutEffect(() => { center(picked); }, [area.unit, x, y]);
  useLayoutEffect(() => {
    if (focus.current && cell.current) {
      focus.current = false;
      cell.current.focus({ preventScroll: true });
    }
  });

  function choose(at: SceneSquare, keyboard = false) {
    pause();
    focus.current = keyboard;
    pick(at);
    center(at);
  }

  const pieces = useMemo(() => [
    ...room.positions.map(p => ({ at: p.square, text: "Position · " + p.id, mark: "●" })),
    ...room.doors.map(p => ({ at: p.square, text: "Door · " + p.state, mark: doors[p.state] })),
    ...room.exits.map(p => ({ at: p.square, text: "Exit · " + p.state, mark: doors[p.state] })),
    ...room.fixtures.map(p => ({ at: p.square, text: "Fixture · " + p.id, mark: "◆" })),
  ], [room]);
  const bySquare = useMemo(() => {
    const result = new Map<string, typeof pieces>();
    for (const piece of pieces) {
      const key = square(piece.at);
      const here = result.get(key) ?? [];
      here.push(piece);
      result.set(key, here);
    }
    return result;
  }, [pieces]);
  const here = bySquare.get(square(picked)) ?? [];
  const linked = useMemo(() => items.filter(e => sameRef(e.roomRev, selected.roomRev)
    && onMap(e, room).some(at => square(at) === square(picked))), [items, selected, room, picked]);
  const visible = x >= area.left && x < area.left + area.across && y >= area.top && y < area.top + area.down;
  const rows = useMemo(() => room.rows.map(row => Array.from(row)), [room]);
  const { unit, top, left, across, down } = area;
  return <>
    <div class="sc-bar">
      <button aria-label="Zoom out" disabled={zoom <= 1} onClick={() => { pause(); scale(zoom - 0.25); }}><Icon name="minus" /></button>
      <span>{zoom * 100}%</span>
      <button aria-label="Zoom in" onClick={() => { pause(); scale(zoom + 0.25); }}><Icon name="plus" /></button>
      <button onClick={() => choose(origin)}><Icon name="compass" /> Recenter</button>
    </div>
    <div class="sc-map" ref={port} role="grid" aria-label={preview(room.place, brief) + " · " + width + " × " + height}
      aria-rowcount={height} aria-colcount={width} onScroll={measure} onPointerDown={pause} onWheel={pause} onFocusIn={pause} style={{ "--zoom": zoom }}
      onKeyDown={event => {
        if (!shortcut(event)) return;
        const dx = Number(event.key === "ArrowRight") - Number(event.key === "ArrowLeft");
        const dy = Number(event.key === "ArrowDown") - Number(event.key === "ArrowUp");
        if (!dx && !dy) return;
        event.preventDefault();
        event.stopPropagation();
        choose([clamp((visible ? x : left) + dx, width), clamp((visible ? y : top) + dy, height)], true);
      }}>
      <div role="presentation" style={{ width: width * unit, height: height * unit }}>
        {Array.from({ length: down }, (_, r) => {
          const row = top + r;
          return <div role="row" key={row} aria-rowindex={row} style={{ top: (row - 1) * unit, left: (left - 1) * unit }}>
            {Array.from({ length: across }, (_, c) => {
              const col = left + c;
              const key = col + "," + row;
              const active = col === x && row === y;
              const group = bySquare.get(key);
              const mark = group?.[0]?.mark ?? rows[row - 1][col - 1];
              const title = [key, rows[row - 1][col - 1], group?.map(p => p.text).join(", "),
                highlight.has(key) ? labels[selected.kind] : ""].filter(Boolean).join(" · ");
              return <div role="gridcell" key={col} aria-colindex={col} aria-selected={active}>
                <button ref={active ? cell : undefined} data-square={key} data-marked={highlight.has(key) ? "yes" : undefined}
                  aria-label={preview(title, brief)} tabIndex={active || (!visible && !r && !c) ? 0 : -1}
                  onClick={() => choose([col, row])}>{mark}{group && group.length > 1 && <sup>{group.length}</sup>}</button>
              </div>;
            })}
          </div>;
        })}
      </div>
    </div>
    <div class="sc-meta">● Position · ◆ Fixture · ' Open · + Closed · × Locked</div>
    <div key={square(picked)} class="sc-links" role="group" aria-label="Selected square">
      <strong>Square {square(picked)} · {rows[y - 1][x - 1]}</strong>
      <Pages name="occupants" items={here} render={p => <span>{preview(p.text, brief)}</span>} />
      <Pages name="events" items={linked} render={e =>
        <button key={e.id} onClick={() => select(e, true)}>#{e.seq} · {labels[e.kind]} · {preview(words(e), brief)}</button>} />
    </div>
    {!room.exitsKnown ? <span>Exits unknown</span> : room.exits.length === 0 && <span>No exits</span>}
    <details class="sc-links">
      <summary>Positions, fixtures, doors and exits ({pieces.length})</summary>
      <Pages name="positions" items={pieces} render={p =>
        <button aria-pressed={square(p.at) === square(picked)} onClick={() => choose(p.at, true)}>
          {square(p.at)} · {preview(p.text, brief)}
        </button>} />
    </details>
  </>;
}

export function Tabletop(props: Events) {
  const { selected, items } = props;
  const size = useUiSetting("briefChars");
  const record = selected.kind === "room" ? selected : items.find(e =>
    e.kind === "room" && sameRef(e.roomRev, selected.roomRev));
  const room = record?.kind === "room" && record.roomRev ? record.room : null;
  const usable = room && room.width > 0 && room.height > 0 && room.rows.length === room.height
    && room.rows.every(row => Array.from(row).length === room.width)
    && [...room.positions, ...room.fixtures, ...room.doors, ...room.exits].every(({ square: [x, y] }) =>
      Number.isInteger(x) && Number.isInteger(y) && x >= 1 && x <= room.width && y >= 1 && y <= room.height);
  return <section class="sc-room" aria-label="Spatial Tabletop">
    {usable && selected.roomRev && record ? <>
      <strong>{preview(room.place, size)} · {preview(room.grid, size)}</strong>
      <span class="sc-meta">Revision {preview(selected.roomRev.rev, size)} · Clock {record.clock ?? "unknown"}</span>
      <Room key={JSON.stringify([record.id, selected.id])} room={room} {...props} />
    </> : <p>{selected.roomRev ? "This room revision is unavailable here." : "No grid recorded for this exchange."}</p>}
    <div class="sc-meta">{selected.kind === "attempt" && <>Actor {preview(selected.actor ?? "unknown", size)} · </>}
      {selected.kind === "sight" || selected.kind === "attempt" || selected.kind === "position"
      || selected.kind === "ruling" ? preview(words(selected), size) : "Sight and reach unknown for this exchange."}</div>
  </section>;
}
