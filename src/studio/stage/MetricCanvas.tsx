// UX §§4.1, 6.2, 11 & CORE §3.3. The authored geometry, pointers and
// server-solved earshot radii share one metric coordinate system.
import type { TargetedPointerEvent } from "preact";
import { Dialog } from "../components";
import { useEffect, useId, useRef, useState } from "preact/hooks";
import type { Pose, PortalPermeability } from "../../kernel/types";
import { human } from "./state";

export type Point = { x: number; y: number };
type Shape = { name?: string; label?: string; x?: number; y?: number; width?: number; height?: number;
  posM?: Point & { z?: number }; at?: number[]; terrain?: string; item?: string };
export type Plan = {
  geometryMode?:"metric_grid"|"hex_grid"|"node_route_map";
  scaleMeters: number; rooms: Shape[]; fixtures: Shape[]; walls: { from: Point; to: Point }[];
  anchorZones: { name: string; posM: Point & { z: number }; portalId?: string }[];
};
export type Portal = { portalId: string; fromPlaceId: string; toPlaceId: string; permeability: PortalPermeability };
export type Token = { name: string; id: string; pose: Pose };
export type Zone = {
  placeId: string; actorId?: string; clarity: "clear" | "muffled" | "out_of_earshot";
  distanceM?: number; effectiveDb?: number; visible: boolean; hops: number;
  acousticOverlay: { origin: Pose; clearRadiusM: number; muffledRadiusM: number };
};
export const tools = ["Inspect", "Wall", "Room", "Zone", "Fixture", "Portal", "Token"] as const;
export type Tool = typeof tools[number];
export type ElementKey = { tool: Tool; index: number };
const snap = (v: number, scale: number) => Math.round(Math.round(v / scale) * scale * 1000) / 1000;
const transform = (p: Point) => "translate(" + p.x + " " + p.y + ")";
function position(shape: Shape, scale: number) {
  return shape.posM ?? { x: (shape.x ?? shape.at?.[0] ?? 0) * scale, y: (shape.y ?? shape.at?.[1] ?? 0) * scale };
}
export function locate(plan: Plan, pose: Pose) {
  return pose.posM ?? plan.anchorZones.find(z => z.name === pose.anchorZone)?.posM;
}
function Overlay({ zone, plan }: { zone: Zone; plan: Plan }) {
  const { origin, clearRadiusM, muffledRadiusM } = zone.acousticOverlay;
  const pos = locate(plan, origin);
  if (!pos) return null;
  // The endpoint describes each listener's cone separately. Only the
  // acoustic origin is the selected speaker. CORE §3.3 uses a full field
  // without a facing, and 180 degrees for a directed pose.
  const radius = 4 * plan.scaleMeters;
  const direction = origin.facingDeg != null;
  const arc = "A" + radius + " " + radius + " 0 0 1 0 ";
  const field = "M0 " + -radius + arc + radius + (direction ? "L0 0" : arc + -radius) + "Z";
  return <g class="st-overlay" transform={transform(pos)} pointer-events="none">
    <path aria-label="Sightline cone" transform={"rotate(" + (origin.facingDeg ?? 0) + ")"}
      d={field}
      fill="var(--tone-warn)" fill-opacity=".21" stroke="var(--tone-warn)" />
    <circle aria-label="Clear speech" r={clearRadiusM} />
    <circle aria-label="Muffled speech" r={muffledRadiusM} stroke-dasharray="6 5" />
  </g>;
}

export function MetricCanvas({ plan, people, zone, active, editing, pick, select, place, origin, draw, clear }: {
  plan: Plan; people: Token[]; zone?: Zone; active?: string; editing: Tool;
  pick(key: ElementKey): void; select(id: string): void; place(id: string, p: Point): void;
  origin?: Point; draw(p: Point): void; clear(): void;
}) {
  const grid = useId();
  const scale = plan.scaleMeters;
  const hex=plan.geometryMode==="hex_grid",nodes=plan.geometryMode==="node_route_map";
  const [proposal,propose]=useState<{id:string;at:Point}>();
  const timer=useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const held=useRef(false);
  function cancel() {clearTimeout(timer.current);held.current=false;drag(undefined);}
  useEffect(()=>()=>clearTimeout(timer.current),[]);
  const [camera, setCamera] = useState({ zoom: 1, x: 0, y: 0 });
  const [hearing, fit] = useState(false);
  const [ghost, drag] = useState<Point>();
  const pointers = useRef(new Map<number, Point>());
  const gesture = useRef<{ token?: string; moved: boolean }>({ moved: false });
  const points: Point[] = [{ x: 0, y: 0 }, { x: 20 * scale, y: 12 * scale },
    ...plan.walls.flatMap(w => [w.from, w.to]), ...plan.anchorZones.map(a => a.posM),
    ...plan.fixtures.map(f => position(f, scale)), ...plan.rooms.flatMap(r => {
      const p = position(r, scale);
      return [p, { x: p.x + (r.width ?? 1) * scale, y: p.y + (r.height ?? 1) * scale }];
    }), ...people.flatMap(t => locate(plan, t.pose) ?? [])];
  if (zone) {
    const a = zone.acousticOverlay;
    const pos = locate(plan, a.origin);
    const r = hearing || a.muffledRadiusM <= 10 * scale ? a.muffledRadiusM : 0;
    if (pos) points.push({ x: pos.x - r, y: pos.y - r }, { x: pos.x + r, y: pos.y + r });
  }
  const bounds = points.reduce((b, p) => ({ left: Math.min(b.left, p.x), top: Math.min(b.top, p.y),
    right: Math.max(b.right, p.x), bottom: Math.max(b.bottom, p.y) }), { left: 0, top: 0, right: 0, bottom: 0 });
  const width = (bounds.right - bounds.left + 3 * scale) / camera.zoom;
  const height = (bounds.bottom - bounds.top + 3 * scale) / camera.zoom;
  const left = (bounds.left + bounds.right - width) / 2 + camera.x;
  const top = (bounds.top + bounds.bottom - height) / 2 + camera.y;
  const reset = (sound: boolean) => { fit(sound); setCamera({ zoom: 1, x: 0, y: 0 }); };
  const zoom = (factor: number) => setCamera(c => ({ ...c, zoom: Math.max(.25, c.zoom * factor) }));
  type Pointer = TargetedPointerEvent<SVGSVGElement>;
  function point(e: Pointer) {
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(e.currentTarget.getScreenCTM()!.inverse());
    if (hex) {
      const column=Math.round(p.x/(scale*1.5)), offset=(Math.abs(column)%2)*Math.sqrt(3)*scale/2;
      return {x:column*scale*1.5,y:snap(p.y-offset,Math.sqrt(3)*scale)+offset};
    }
    return { x: snap(p.x, scale), y: snap(p.y, scale) };
  }
  function down(e: Pointer) {
    const el = e.target as Element;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    gesture.current = { token: pointers.current.size === 1 ? el.closest("[data-token]")?.getAttribute("data-token") ?? undefined : undefined,
      moved: pointers.current.size > 1 };
    cancel();
    if (pointers.current.size>1) propose(undefined);
    else if (gesture.current.token && e.pointerType==="touch") {
      const token=gesture.current.token;
      timer.current=setTimeout(()=>{held.current=true;select(token);},350);
    }
    el.setPointerCapture(e.pointerId);
  }
  function move(e: Pointer) {
    const prev = pointers.current.get(e.pointerId);
    if (!prev) return;
    const dx = e.clientX - prev.x, dy = e.clientY - prev.y;
    if (!gesture.current.moved && Math.hypot(dx, dy) < 4) return;
    if (!held.current) clearTimeout(timer.current);
    gesture.current.moved = true;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const other = [...pointers.current].find(([id]) => id !== e.pointerId)?.[1];
    if (other) zoom(Math.hypot(e.clientX-other.x, e.clientY-other.y) / Math.max(1, Math.hypot(prev.x-other.x, prev.y-other.y)));
    else if (gesture.current.token && (e.pointerType!=="touch" || held.current)) drag(point(e));
    else {
      const unit = e.currentTarget.getScreenCTM()!.a;
      setCamera(c => ({ ...c, x: c.x - dx / unit, y: c.y - dy / unit }));
    }
  }
  function up(e: Pointer) {
    if (!pointers.current.delete(e.pointerId)) return;
    const { token, moved } = gesture.current;
    clearTimeout(timer.current);
    if (moved && token) {
      if (e.pointerType!=="touch") place(token,point(e));
      else if (held.current) propose({id:token,at:point(e)});
    }
    else if (!moved && !(e.target as Element).closest('[role="button"]')) {
      if (editing==="Inspect" && e.pointerType==="touch" && active) propose({id:active,at:point(e)});
      else if (editing === "Inspect") { clear(); fit(false); }
      else draw(point(e));
    }
    drag(undefined);
  }
  function button(name: string, activate: () => void) {
    return { role: "button" as const, tabIndex: 0, "aria-label": name, onClick: activate,
      onKeyDown: (e: KeyboardEvent) => {
        if (e.key === "Enter" || e.key === " ") { e.preventDefault(); activate(); }
      } };
  }
  const shape = (tool: Tool, index: number) => editing === "Inspect" ?
    button(tool + " " + (index + 1), () => pick({ tool, index })) : {};
  return <div class="stack">
    <svg class="st-map" role="group" aria-label="Metric floor plan" viewBox={[left, top, width, height].join(" ")}
      onPointerDown={down} onPointerMove={move} onPointerUp={up}
      onClickCapture={e => { if (e.detail && gesture.current.moved) e.stopPropagation(); }}
      onPointerCancel={e => { pointers.current.delete(e.pointerId); cancel(); gesture.current={moved:true}; }}>
      <defs><pattern id={grid} width={hex ? 3*scale : scale} height={hex ? Math.sqrt(3)*scale : scale} patternUnits="userSpaceOnUse">
        {hex ? <path transform={"scale("+scale+")"} d="M.5 0L1 .8660254H2L2.5 0M.5 1.73205L1 .8660254M2 .8660254L2.5 1.73205"
          fill="none" stroke="var(--border-control)" stroke-width=".035"/> :
          <path d={"M" + scale + " 0H0V" + scale} stroke="var(--border-control)" fill="none" stroke-width={scale * .035} />}
      </pattern></defs>
      <rect x={left} y={top} width={width} height={height} fill={nodes ? "transparent" : "url(#" + grid + ")"} />
      {plan.rooms.map((r,i) => <g {...shape("Room",i)} transform={transform(position(r, scale))}>
        {nodes ? <circle r={scale*.65} fill="var(--bg-elevated)" stroke="var(--accent)" stroke-width={scale*.1}/> :
        <rect width={(r.width ?? 1)*scale} height={(r.height ?? 1)*scale} fill="var(--bg-surface)" fill-opacity=".64"
          stroke="var(--border-control)" stroke-width={scale*.07} />}
        <text x={scale*.35} y={scale*.9} font-size={scale*.65}>{human(r.name ?? r.label, "Room " + (i+1))}</text>
      </g>)}
      {plan.walls.map(({ from, to },i) => <line {...shape("Wall",i)} x1={from.x} y1={from.y} x2={to.x} y2={to.y}
        stroke="var(--fg-primary)" stroke-dasharray={nodes ? ".4 .18" : undefined} stroke-linecap="round" stroke-width={scale * .18} />)}
      {plan.fixtures.map((f,i) => <g {...shape("Fixture",i)} transform={transform(position(f, scale))}>
        <rect width={scale} height={scale} fill="var(--border-control)" />
        <text y={scale*1.6} font-size={scale*.55}>{human(f.name ?? f.terrain ?? f.item, "Fixture")}</text>
      </g>)}
      {plan.anchorZones.map((z,i) => <g {...shape("Zone",i)} transform={transform(z.posM)}>
        {z.portalId ? <path d={"M0 0V" + -scale + "a" + scale + " " + scale + " 0 0 1 " + scale + " " + scale + "Z"}
          stroke="var(--accent)" fill="var(--bg-elevated)" stroke-width={scale*.12} /> :
          <circle r={scale*.16} fill="var(--tone-info)" />}
        <text x={scale*.25} y={-scale*.22} font-size={scale*.58}>{human(z.name,"Zone")}</text>
      </g>)}
      {zone && <Overlay zone={zone} plan={plan} />}
      {people.map(token => {
        const p = locate(plan, token.pose);
        return p && <g key={token.id} {...button(token.name, () => select(token.id))} aria-pressed={active === token.id}
          data-token={token.id} transform={transform(p)}>
          <circle r={scale*.74} fill={active === token.id ? "var(--tone-info)" : "var(--accent)"}
            stroke="var(--bg-elevated)" stroke-width={scale*.09} />
          <text y={scale*.23} font-size={scale*.65} text-anchor="middle" fill="var(--fg-on-accent)">{token.name[0]}</text>
          <title>{token.name}</title>
        </g>;
      })}
      {(ghost ?? origin) && <circle pointer-events="none" transform={transform((ghost ?? origin)!)}
        r={scale*.38} fill="var(--tone-info)" />}
    </svg>
    <div class="row">
      <button aria-label="Zoom out" onClick={() => zoom(.8)}>−</button><button onClick={() => reset(false)}>Fit</button>
      <button aria-label="Zoom in" onClick={() => zoom(1.25)}>+</button>
      {zone && <button aria-pressed={hearing} onClick={() => reset(!hearing)}>Fit earshot</button>}
      <small>{nodes ? "Route scale" : hex ? "Hex radius" : "One square"} · {scale} m</small>
      {proposal && <Dialog title="Move here?" close={()=>propose(undefined)}>
        <p>{people.find(t=>t.id===proposal.id)?.name} · {proposal.at.x.toFixed(2)}, {proposal.at.y.toFixed(2)} m</p>
        <button onClick={()=>propose(undefined)}>Cancel</button>
        <button onClick={()=>{place(proposal.id,proposal.at);propose(undefined);}}>Confirm move</button>
      </Dialog>}
    </div>
  </div>;
}
