// UX-SPEC §§4.1, 6.2 and 11. Spatial views and their small-screen reading orders.
import type { ComponentChildren, TargetedPointerEvent } from "preact";
import { useEffect, useId, useRef, useState } from "preact/hooks";
import type { NodeOf } from "../../blueprints/viewspec";
import { displayText } from "./core-primitives";
import { Dialog, useView } from "./interactive-primitives";

type Point = { x: number; y: number };
type Parcel = NodeOf<"ParcelMap">;
type ConstellationData = NodeOf<"Constellation">;
const between = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n));
function polar(radius: number, degrees: number): Point {
  const radians = degrees * Math.PI / 180;
  return { x: radius * Math.cos(radians), y: radius * Math.sin(radians) };
}

// One coordinate space for pan, pinch, and dropping tokens in an authored grid.
function Canvas({ width, height, label, children, drop, clear }: {
  width: number; height: number; label: string; children: ComponentChildren;
  drop?(token: string, point: Point): void; clear?(): void;
}) {
  const initial = { x: 0, y: 0, zoom: 1 };
  const [camera, set] = useState(initial);
  const pointers = useRef(new Map<number, Point>());
  const drag = useRef<{ id?: string; moved: boolean }>({ moved: false });
  const frame = (zoom: number, x = camera.x, y = camera.y) => {
    const k = between(zoom, 1, 6);
    return { x: between(x, 0, width - width / k), y: between(y, 0, height - height / k), zoom: k };
  };
  function zoom(factor: number) {
    const next = between(camera.zoom * factor, 1, 6);
    const d = (1 / camera.zoom - 1 / next) / 2;
    set(frame(next, camera.x + width * d, camera.y + height * d));
  }
  type Pointer = TargetedPointerEvent<SVGSVGElement>;
  function point(e: Pointer) {
    return new DOMPoint(e.clientX, e.clientY).matrixTransform(e.currentTarget.getScreenCTM()!.inverse());
  }
  function down(e: Pointer) {
    const target = e.target as Element;
    const id = target.closest("[data-token]")?.getAttribute("data-token") ?? undefined;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    drag.current = { id: pointers.current.size === 1 ? id : undefined, moved: false };
    if (target instanceof Element) target.setPointerCapture(e.pointerId);
  }
  function move(e: Pointer) {
    const prev = pointers.current.get(e.pointerId);
    if (!prev) return;
    const dx = e.clientX - prev.x, dy = e.clientY - prev.y;
    if (!drag.current.moved && Math.hypot(dx, dy) < 4) return;
    drag.current.moved = true;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const other = [...pointers.current].find(([id]) => id !== e.pointerId)?.[1];
    if (other) zoom(Math.hypot(e.clientX - other.x, e.clientY - other.y) / Math.max(1, Math.hypot(prev.x - other.x, prev.y - other.y)));
    else if (!drag.current.id) {
      const scale = e.currentTarget.getScreenCTM()!.a;
      set(frame(camera.zoom, camera.x - dx / scale, camera.y - dy / scale));
    }
  }
  function up(e: Pointer) {
    pointers.current.delete(e.pointerId);
    if (drag.current.moved && drag.current.id) drop?.(drag.current.id, point(e));
    else if (!drag.current.moved && !(e.target as Element).closest('[role="button"]')) clear?.();
  }
  return <div class="canvas">
    <svg role="group" aria-label={label} viewBox={[camera.x, camera.y, width / camera.zoom, height / camera.zoom].join(" ")}
      onPointerDown={down} onPointerMove={move} onPointerUp={up}
      onClickCapture={e => { if (e.detail && drag.current.moved) e.stopPropagation(); }}
      onPointerCancel={e => pointers.current.delete(e.pointerId)}>{children}</svg>
    <div class="row zoom">
      <button aria-label="Zoom out" disabled={camera.zoom === 1} onClick={() => zoom(0.75)}>−</button>
      <button onClick={() => set(initial)}>Fit</button>
      <button aria-label="Zoom in" disabled={camera.zoom === 6} onClick={() => zoom(1.5)}>+</button>
    </div>
  </div>;
}
function activate(fn: () => void) {
  return {
    role: "button" as const, tabIndex: 0, onClick: fn,
    onKeyDown: (e: KeyboardEvent) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        fn();
      }
    },
  };
}
function Inspector({ title, close, children }: { title: string; close(): void; children: ComponentChildren }) {
  const { desktop } = useView();
  return !desktop ? <Dialog drawer title={title} close={close}><div class="fields inspector-fields">{children}</div></Dialog> :
    <aside class="inspector stack"><h3>{title}</h3>{children}<button onClick={close}>Close</button></aside>;
}

function coordinates(node: ConstellationData) {
  const tiers = [...new Set(node.nodes.map(n => n.tier ?? 0))].sort((a, b) => a - b);
  const points = new Map<string, Point>();
  tiers.forEach((tier, j) => {
    const group = node.nodes.filter(n => (n.tier ?? 0) === tier);
    group.forEach((n, i) => {
      const offset = polar(115 * j / Math.max(1, tiers.length - 1), i * 360 / group.length - 90);
      const web = polar(115, node.nodes.indexOf(n) * 360 / node.nodes.length - 90);
      const pos = node.layout === "tiered" ? {
        x: 560 * (i + 1) / (group.length + 1), y: 42 + 220 * j / Math.max(1, tiers.length - 1),
      } : node.layout === "web" || (j === 0 && group.length > 1)
        ? { x: 280 + 1.7 * web.x, y: 155 + web.y } : { x: 280 + 1.7 * offset.x, y: 155 + offset.y };
      points.set(n.id, pos);
    });
  });
  return { tiers, points };
}
export function Constellation({ node }: { node: ConstellationData }) {
  const { mobile, desktop, render } = useView();
  const [id, set] = useState(desktop ? node.nodes[0].id : "");
  const [inspect, show] = useState(false);
  useEffect(() => { if (desktop || mobile) show(false); }, [desktop, mobile]);
  const selected = node.nodes.find(n => n.id === id);
  const { tiers, points } = coordinates(node);
  const path: typeof node.nodes = [];
  for (let step = selected; step && !path.includes(step);) {
    path.unshift(step);
    const parent = node.edges.find(e => e.to === step!.id)?.from;
    step = node.nodes.find(n => n.id === parent);
  }
  const details = selected && <>
    <span class="pill">{selected.state}</span><p>{selected.summary}</p>
    {selected.state === "available" && selected.verbForm && render([selected.verbForm])}
  </>;
  if (mobile) return <section class="stack">
    {selected && <nav class="row" aria-label="Branch trail">{path.map((n, i) => <>
      {i > 0 && "→"}<button class="ghost" onClick={() => set(n.id)}>{n.label}</button>
    </>)}</nav>}
    {tiers.map(tier => <section class="stack">
      <h4>Tier {tier + 1}</h4>
      {node.nodes.filter(n => (n.tier ?? 0) === tier).map(n => <div>
        <button class="branch" aria-expanded={id === n.id} onClick={() => set(n.id === id ? "" : n.id)}>
          {n.label} <span>{n.state} {id === n.id ? "−" : "+"}</span>
        </button>
        {id === n.id && <div class="inspector stack">{details}</div>}
      </div>)}
    </section>)}
  </section>;
  return <div class="spatial">
    <Canvas width={560} height={320} label="Skills and prerequisites" clear={() => set("")}>
      {node.edges.map(e => {
        const a = points.get(e.from)!, b = points.get(e.to)!;
        const lit = node.nodes.find(n => n.id === e.from)?.state === "active";
        return <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke={lit ? "var(--accent)" : "var(--border-control)"}
          stroke-width={lit ? 2 : 1} stroke-dasharray={lit ? undefined : "4 4"}><title>{e.kind}</title></line>;
      })}
      {node.nodes.map(n => {
        const { x, y } = points.get(n.id)!;
        return <g {...activate(() => { set(n.id); show(!desktop); })} aria-label={n.label + ", " + n.state} aria-pressed={id === n.id}
          class="skill" data-state={n.state} transform={`translate(${x} ${y})`}>
          <circle r="19" /><circle r="14" />
          <text y="5">{n.state === "active" ? "✦" : n.state === "locked" ? "−" : "+"}</text>
          <text y="37" class="caption">{n.label}</text>
        </g>;
      })}
    </Canvas>
    {selected && (desktop || inspect) && <Inspector title={selected.label} close={() => { set(""); show(false); }}>{details}</Inspector>}
  </div>;
}

function Overlay({ node, focus }: { node: Parcel; focus: Parcel["tokens"][number] }) {
  const { scaleMeters: scale } = node.gridMeta;
  const overlay = node.focusOverlay;
  if (!overlay) return null;
  const radius = overlay.sightMeters / scale;
  const end = polar(radius, 33);
  return <g pointer-events="none" transform={`translate(${focus.x} ${focus.y}) rotate(${focus.facingDeg ?? 0})`}>
    <path d={`M0 0 L${end.x} ${-end.y} A${radius} ${radius} 0 0 1 ${end.x} ${end.y} Z`}
      fill="var(--tone-warn)" fill-opacity=".23" stroke="var(--tone-warn)" stroke-width=".05" />
    <g fill="none" stroke="var(--tone-info)" stroke-width=".08">
      <circle r={overlay.clearMeters / scale} /><circle r={overlay.muffledMeters / scale} stroke-dasharray=".24 .16" />
    </g>
  </g>;
}

export function ParcelMap({ node }: { node: Parcel }) {
  const { mobile, desktop, host } = useView();
  const [drawing, draw] = useState(false);
  const [floorId, floor] = useState(node.activeFloorId ?? node.floors?.[0].id);
  const [lens, pick] = useState(node.lenses[0]?.id);
  const [focusId, focus] = useState(node.focusOverlay?.tokenId ?? "");
  const [inspect, show] = useState(false);
  const grid = useId();
  const { width, height, scaleMeters } = node.gridMeta;
  const rooms = node.parcels.filter(p => p.floorId === floorId);
  const tokens = node.tokens.filter(t => rooms.some(r => r.id === t.parcelId));
  const portals = node.portals.filter(p => rooms.some(r => r.id === p.from));
  const selected = tokens.find(t => t.id === focusId);
  const metric = node.lenses.find(l => l.id === lens)?.metricKey;
  const read = (room: Parcel["parcels"][number]) => metric && room.metrics?.[metric] !== undefined ?
    displayText(room.metrics[metric]) : "";
  function clear() { focus(""); show(false); }
  function choose(id: string) { focus(id); show(!desktop); }
  useEffect(() => { if (desktop) show(false); }, [desktop]);
  useEffect(() => {
    const dismiss = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !document.querySelector("dialog[open]")) clear();
    };
    document.addEventListener("keydown", dismiss);
    return () => document.removeEventListener("keydown", dismiss);
  }, []);
  const strip = <div class="row floors">
    {node.floors?.map(f => <button aria-pressed={floorId === f.id} onClick={() => { floor(f.id); clear(); }}>{f.label}</button>)}
  </div>;
  const panel = selected && <Inspector title={selected.label} close={() => desktop ? clear() : show(false)}>
    <p>{rooms.find(r => r.id === selected.parcelId)?.label} · {selected.anchorZone}</p>
    {node.focusOverlay && <div class="stack legend">
      <span data-tone="warn">◢ Sightline · {node.focusOverlay.sightMeters} m</span>
      <span>— Clear speech · {node.focusOverlay.clearMeters} m</span>
      <span>┄ Muffled speech · {node.focusOverlay.muffledMeters} m</span>
    </div>}
    <label>Move to<select value={selected.parcelId} onChange={e => {
      const r = rooms.find(room => room.id === e.currentTarget.value)!;
      host.moveToken(selected.id, r.id, r.x + r.width / 2, r.y + r.height / 2);
    }}>{rooms.map(r => <option value={r.id}>{r.label}</option>)}</select></label>
  </Inspector>;
  return <section class="stack">
    {mobile && <div class="row segments">{["Zone Clusters", "Floor Plan"].map((name, i) =>
      <button aria-pressed={drawing === !!i} onClick={() => draw(!!i)}>{name}</button>)}</div>}
    {strip}
    <div class="row lenses">{node.lenses.map(l =>
      <button aria-pressed={lens === l.id} onClick={() => pick(l.id)}>{l.label}</button>)}
      <small>One square · {scaleMeters} m</small>
    </div>
    {mobile && !drawing ? <div class="stack">{rooms.map(r => {
      const group = tokens.filter(t => t.parcelId === r.id);
      return <div class="zone stack"><h4>{r.label} · {group.length} {group.length === 1 ? "person" : "people"}</h4>
        <small>{r.anchorZone} · {read(r)}</small>
        <div class="row">{group.map(t => <button aria-pressed={t === selected} onClick={() => choose(t.id)}>{t.label}</button>)}</div>
      </div>;
    })}</div> :
      <div class="spatial">
        <Canvas key={floorId} width={width} height={height} label="Floor plan" clear={clear} drop={(id, pt) => {
          const room = rooms.find(r => pt.x >= r.x && pt.x <= r.x + r.width && pt.y >= r.y && pt.y <= r.y + r.height);
          if (room) {
            host.moveToken(id, room.id, pt.x, pt.y);
            focus(id);
          }
        }}>
          <defs><pattern id={grid} width="1" height="1" patternUnits="userSpaceOnUse">
            <path d="M1 0H0V1" stroke="var(--border-subtle)" stroke-width=".055" fill="none" />
          </pattern></defs>
          {rooms.map(r => <rect x={r.x} y={r.y} width={r.width} height={r.height}
            fill={`url(#${grid})`} stroke="currentColor" stroke-width=".16" />)}
          {portals.map(p => <g transform={`translate(${p.x} ${p.y})`}>
            <path d="M0 -1V1" stroke="var(--bg-elevated)" stroke-width=".22" />
            <path d="M0 -1H2 A2 2 0 0 1 0 1" fill="none" stroke="var(--accent)" stroke-width=".08" />
            {p.traversal !== "open" && <path d="M0 -1V1" stroke="var(--tone-neg)" stroke-width=".22" />}
          </g>)}
          {selected && <Overlay node={node} focus={selected} />}
          {rooms.map(r => <g pointer-events="none" paint-order="stroke" stroke="var(--bg-elevated)" stroke-width=".2">
            <text x={r.x + r.width / 2} y={r.y + 1.4} font-size={mobile ? 1 : .82}>{r.label}</text>
            <text x={r.x + r.width / 2} y={r.y + 2.6} font-size={mobile ? .95 : .72} fill="var(--accent)">{read(r)}</text>
          </g>)}
          {tokens.map(t => <g transform={`translate(${t.x} ${t.y})`} data-token={t.id} class="person"
            aria-label={t.label} aria-pressed={selected === t} {...activate(() => choose(t.id))}>
            <circle r={width * (mobile ? .08 : .04)} fill="transparent" />
            <circle r=".8" stroke="var(--bg-elevated)" stroke-width=".1" fill="var(--accent)" />
            <text y=".25" font-size=".75" fill="var(--fg-on-accent)">{t.label[0]}</text>
          </g>)}
        </Canvas>
        {!mobile && (inspect || desktop) && panel}
      </div>}
    {mobile && inspect && panel}
    {(!mobile || drawing) && <div class="row">{tokens.map(t =>
      <button aria-pressed={t === selected} onClick={() => choose(t.id)}>{t.label}</button>)}</div>}
    {!!portals.length && <details><summary>Doors and sound</summary>
      {portals.map(p => <p><strong>{p.label}</strong> · {p.traversal} · {p.visual} · {p.attenuationDb} dB loss</p>)}
    </details>}
  </section>;
}

export function CycleDial({ node }: { node: NodeOf<"CycleDial"> }) {
  const { render } = useView();
  const [open, set] = useState(false);
  const percent = 100 * node.filled / node.segments;
  const segment = 100 / node.segments;
  return <article class="clock stack">
    <button class="dial" aria-expanded={open} onClick={() => set(!open)}>
      <svg viewBox="-60 -60 120 120" aria-hidden="true" data-tone={node.tone}>
        <g transform="rotate(-90)" fill="none" stroke-width="20">
          <circle r="43" stroke="var(--border-subtle)" />
          <circle r="43" pathLength="100" stroke="currentColor" stroke-dasharray={`${percent} 100`} />
          <circle r="43" pathLength="100" stroke="var(--bg-canvas)" stroke-dasharray={`${segment * .06} ${segment * .94}`} />
        </g>
        <text y="5" font-size="15" fill="currentColor">{node.filled}/{node.segments}</text>
      </svg>
      <strong>{node.label}</strong><small>{node.currentPhaseLabel}</small>
    </button>
    {open && <div class="stack">{node.nextThresholdLabel ?? `${node.segments - node.filled} marks left`}
      {node.interactiveVerb && render([node.interactiveVerb])}</div>}
  </article>;
}

export function FolioCard({ node }: { node: NodeOf<"FolioCard"> }) {
  const { mobile, render, host } = useView();
  const [layout, set] = useState<"grid" | "deck">();
  const [index, select] = useState(0);
  const track = useRef<HTMLDivElement>(null);
  const deck = (layout ?? (mobile ? "deck" : node.layout)) === "deck";
  if (!node.cards.length) return <>{render([node.emptyNotice])}</>;
  return <section class="stack">
    <div class="row segments layout">
      <button aria-pressed={deck} onClick={() => { set("deck"); select(0); }}>Deck</button>
      <button aria-pressed={!deck} onClick={() => set("grid")}>{mobile ? "List" : "Grid"}</button>
    </div>
    <div ref={track} class={deck ? "plates carousel" : "plates"} onScroll={e => {
      const el = e.currentTarget;
      const stride = (el.children[1] as HTMLElement)?.offsetLeft - (el.children[0] as HTMLElement).offsetLeft;
      if (stride > 0) select(el.scrollLeft >= el.scrollWidth - el.clientWidth - 1 ? node.cards.length - 1 :
        el.scrollLeft < 1 ? 0 : Math.round((el.scrollLeft + (el.clientWidth - stride) / 2) / stride));
    }}>
      {node.cards.map(card => <article key={card.id} class="plate">
        {card.imageMediaId && host.illustration(card.imageMediaId)}
        <div class="stack">
          {card.subtitle && <small class="eyebrow">{card.subtitle}</small>}
          <h3>{card.title}</h3>
          {card.flavorCue && <em>{card.flavorCue}</em>}
          <p>{card.body}</p>
          {card.badges?.length ? render([{ type: "BadgeStrip", badges: card.badges }]) : null}
          {card.metrics && render([card.metrics])}
          {card.primaryAction && render([card.primaryAction])}
        </div>
      </article>)}
    </div>
    {deck && <div class="row dots">{node.cards.map((card, i) =>
      <button aria-label={`Show ${card.title}`} aria-pressed={index === i}
        onClick={() => track.current?.children[i].scrollIntoView({ block: "nearest", inline: "center" })}>●</button>)}</div>}
  </section>;
}
