// UX-SPEC §§4.1, 6.2 and 11. Spatial views and their small-screen reading orders.
import type { ComponentChildren, TargetedPointerEvent } from "preact";
import { useEffect, useLayoutEffect, useId, useMemo, useRef, useState } from "preact/hooks";
import type { NodeOf } from "../../blueprints/viewspec";
import { displayText } from "./core-primitives";
import { Dialog, useView, type Receipt } from "./interactive-primitives";

type Point = { x: number; y: number };
type Parcel = NodeOf<"ParcelMap">;
type ConstellationData = NodeOf<"Constellation">;
const between = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n));
function polar(radius: number, degrees: number): Point {
  const radians = degrees * Math.PI / 180;
  return { x: radius * Math.cos(radians), y: radius * Math.sin(radians) };
}

// A drag only pans. A second pointer always cancels a pending hold.
function Canvas({ width,height,label,children,hold,clear,fullscreen=false,anchor }: {
  width:number;height:number;label:string;children:ComponentChildren;fullscreen?:boolean;
  hold?(point:Point):void;clear?():void;anchor?:Point;
}) {
  const {desktop}=useView();
  const interactive=desktop || fullscreen || !!anchor;
  const svg=useRef<SVGSVGElement>(null);
  const [bounds,measure]=useState({width:0,height:0});
  useLayoutEffect(()=>{
    if (!anchor) return;
    const observer=new ResizeObserver(([entry])=>{
      const {width,height}=entry.contentRect;
      if (width && height) measure({width,height});
    });
    observer.observe(svg.current!);
    return ()=>observer.disconnect();
  },[!!anchor]);
  // Fit every column when the inspector takes space. Tall graphs still pan
  // through the ranks. Maps keep their original world coordinates.
  const pad=anchor ? 24 : 0;
  const w=anchor ? Math.max(width,bounds.width || width)+2*pad : width;
  const h=anchor && bounds.width ? Math.min(height,w*bounds.height/bounds.width) : height;
  const initial={x:(width-w)/2,
    y:anchor ? between(anchor.y-h/2,0,height-h) : 0,zoom:1};
  const [camera,set]=useState(initial);
  useLayoutEffect(()=>set(initial),[width,height,w,h,anchor]);
  const pointers=useRef(new Map<number,Point>());
  const moved=useRef(false);
  const timer=useRef<ReturnType<typeof setTimeout>|undefined>(undefined);
  const maxZoom=Math.max(6,width/260,height/360);
  const cancel=()=>clearTimeout(timer.current);
  useEffect(()=>{
    const interrupt=(e:PointerEvent)=>{ if (!e.isPrimary) cancel(); };
    window.addEventListener("pointerdown",interrupt,true);
    window.addEventListener("blur",cancel);
    return ()=>{cancel();window.removeEventListener("pointerdown",interrupt,true);window.removeEventListener("blur",cancel);};
  },[hold,interactive]);
  const frame = (zoom: number, x = camera.x, y = camera.y) => {
    const k = between(zoom, 1, maxZoom);
    const remaining=width-w/k;
    return { x: remaining < -2*pad ? remaining/2 : between(x,-pad,remaining+pad),
      y: between(y, 0, height - h / k), zoom: k };
  };
  function zoom(factor: number) {
    const next = between(camera.zoom * factor, 1, maxZoom);
    const d = (1 / camera.zoom - 1 / next) / 2;
    set(frame(next, camera.x + w * d, camera.y + h * d));
  }
  type Pointer = TargetedPointerEvent<SVGSVGElement>;
  function point(e: Pointer) {
    return new DOMPoint(e.clientX, e.clientY).matrixTransform(e.currentTarget.getScreenCTM()!.inverse());
  }
  function down(e: Pointer) {
    const target = e.target as Element;
    cancel();
    moved.current=false;
    if (!interactive) return;
    pointers.current.set(e.pointerId,{x:e.clientX,y:e.clientY});
    if (pointers.current.size>1) moved.current=true;
    else if (hold && !target.closest('[role="button"]')) {
      const destination=point(e);
      timer.current=setTimeout(()=>{moved.current=true;hold(destination);},350);
    }
    target.setPointerCapture(e.pointerId);
  }
  function move(e: Pointer) {
    const prev = pointers.current.get(e.pointerId);
    if (!prev) return;
    const dx = e.clientX - prev.x, dy = e.clientY - prev.y;
    if (!moved.current && Math.hypot(dx, dy) < 4) return;
    cancel();moved.current = true;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const other = [...pointers.current].find(([id]) => id !== e.pointerId)?.[1];
    if (other) zoom(Math.hypot(e.clientX - other.x, e.clientY - other.y) / Math.max(1, Math.hypot(prev.x - other.x, prev.y - other.y)));
    else {
      const scale = e.currentTarget.getScreenCTM()!.a;
      set(frame(camera.zoom, camera.x - dx / scale, camera.y - dy / scale));
    }
  }
  function up(e: Pointer) {
    pointers.current.delete(e.pointerId);
    cancel();
    if (!moved.current && !(e.target as Element).closest('[role="button"]')) clear?.();
  }
  return <div class="canvas">
    <svg ref={svg} class={anchor && "connections"} role="group" style={{touchAction:desktop || fullscreen ? "none" : "pan-y"}}
      onKeyDown={e=>{
        if (e.key==="+" || e.key==="-" || e.key==="=") {
          e.preventDefault();
          zoom(e.key==="-" ? .75 : 1.5);
          return;
        }
        if (!e.key.startsWith("Arrow")) return;
        const items=[...e.currentTarget.querySelectorAll<SVGGElement>('[role="button"]')];
        const index=items.indexOf(e.target as SVGGElement);
        if (index<0) return;
        e.preventDefault();
        const offset=["ArrowDown","ArrowRight"].includes(e.key) ? 1 : -1;
        const next=items[(index+offset+items.length)%items.length];
        items[index].tabIndex=-1;next.tabIndex=0;next.focus({preventScroll:true});
        const {e:x,f:y}=next.transform.baseVal.consolidate()!.matrix;
        set(frame(camera.zoom,x-w/(2*camera.zoom),y-h/(2*camera.zoom)));
      }} aria-label={label} viewBox={[camera.x, camera.y, w / camera.zoom, h / camera.zoom].join(" ")}
      onPointerDown={down} onPointerMove={move} onPointerUp={up}
      onClickCapture={e => { if (e.detail && moved.current) e.stopPropagation(); }}
      onPointerCancel={e => {cancel();moved.current=true;pointers.current.delete(e.pointerId);}}>{children}</svg>
    <div class="row zoom">
      {anchor && h/camera.zoom<height && <button aria-label="Pan up" disabled={camera.y<=0}
        onClick={()=>set(frame(camera.zoom,camera.x,camera.y-.72*h/camera.zoom))}>↑</button>}
      <button aria-label="Zoom out" disabled={camera.zoom === 1} onClick={() => zoom(0.75)}>−</button>
      <button onClick={() => set(initial)}>{anchor ? "Reset" : "Fit"}</button>
      <button aria-label="Zoom in" disabled={camera.zoom === maxZoom} onClick={() => zoom(1.5)}>+</button>
      {anchor && h/camera.zoom<height && <button aria-label="Pan down" disabled={camera.y>=height-h/camera.zoom}
        onClick={()=>set(frame(camera.zoom,camera.x,camera.y+.72*h/camera.zoom))}>↓</button>}
    </div>
  </div>;
}
function activate(fn: () => void,first=true) {
  return {
    role: "button" as const, tabIndex: first ? 0 : -1, onClick: fn,
    onFocus:(e:FocusEvent)=>{
      const target=e.currentTarget as SVGGElement;
      for (const item of target.ownerSVGElement!.querySelectorAll<SVGGElement>('[role="button"]')) item.tabIndex=item===target ? 0 : -1;
    },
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

// Greedy feedback arc ordering. Peel sources and sinks; when a cycle
// remains choose the vertex with the greatest outgoing surplus. Reverse
// only the ranking constraints, never the displayed relationships.
function rankGraph(node:ConstellationData,levels:Map<string,number>) {
  const incoming=Map.groupBy(node.edges,e=>e.to),outgoing=Map.groupBy(node.edges,e=>e.from);
  const open=new Set(levels.keys()),left:string[]=[],right:string[]=[];
  const degree=new Map([...open].map(id=>[id,{in:incoming.get(id)?.length ?? 0,out:outgoing.get(id)?.length ?? 0}]));
  while (open.size) {
    let pick="",best=-Infinity,sink=false;
    for (const id of open) {
      const d=degree.get(id)!;
      if (!d.in || !d.out) {pick=id;sink=!!d.in;break;}
      if (d.out-d.in>best) {pick=id;best=d.out-d.in;}
    }
    open.delete(pick);
    (sink ? right : left).push(pick);
    for (const {to} of outgoing.get(pick) ?? []) degree.get(to)!.in--;
    for (const {from} of incoming.get(pick) ?? []) degree.get(from)!.out--;
  }
  const order=left.concat(right.reverse()),seen=new Set<string>();
  const parents=new Map<string,string[]>();
  for (const id of order) {
    const prior=[...(incoming.get(id) ?? []).map(e=>e.from),...(outgoing.get(id) ?? []).map(e=>e.to)]
      .filter(p=>seen.has(p));
    for (const p of prior) levels.set(id,Math.max(levels.get(id)!,levels.get(p)!+1));
    parents.set(id,prior);
    seen.add(id);
  }
  return parents;
}

export function coordinates(node: ConstellationData) {
  const force=node.layout==="force";
  const layered=!force && (node.layout==="sugiyama" || node.layout==="tiered" || node.nodes.length>10);
  const index=new Map(node.nodes.map((n,i)=>[n.id,i]));
  const levels=new Map(node.nodes.map(n=>[n.id,n.tier ?? 0]));
  const parents=layered ? rankGraph(node,levels) : new Map<string,string[]>();
  const byLevel=Map.groupBy(node.nodes,n=>levels.get(n.id)!);
  const tiers=[...byLevel.keys()].sort((a,b)=>a-b);
  const across=Math.max(4,Math.ceil(Math.sqrt(node.nodes.length*1.2)));
  // Keep independent groups in a grid below the connected ranks. A single
  // office should not turn dozens of unrelated charters into one long row.
  const linked=new Set(node.edges.flatMap(e=>[e.from,e.to]));
  const loose=layered ? node.nodes.filter(n=>!linked.has(n.id)) : [];
  const ranks=layered ? tiers.map(t=>byLevel.get(t)!.filter(n=>linked.has(n.id))).filter(group=>group.length) :
    tiers.map(t=>byLevel.get(t)!);
  const widest=Math.max(Math.min(across,loose.length),...ranks.map(n=>n.length));
  const width=layered ? Math.max(400,widest*180+160) : force ? across*165 : 560;
  const height=layered ? Math.max(260,(ranks.length+Math.ceil(loose.length/across))*140) :
    force ? Math.max(3,Math.ceil(node.nodes.length/across)+1)*120 : 320;
  const points = new Map<string, Point>();
  ranks.forEach((group,j) => {
    if (layered) {
      const center=(id:string)=>{
        const edges=parents.get(id) ?? [];
        return edges.reduce((n,e)=>n+(points.get(e)?.x ?? 0),0)/Math.max(1,edges.length);
      };
      group.sort((a,b)=>center(a.id)-center(b.id));
    }
    group.forEach((n, i) => {
      const offset = polar(115 * j / Math.max(1, tiers.length - 1), i * 360 / group.length - 90);
      const web = polar(115, index.get(n.id)! * 360 / node.nodes.length - 90);
      const spiral=polar(Math.sqrt((points.size+.5)/node.nodes.length)*.41,137.508*points.size);
      const pos=force ? {x:width*(.5+spiral.x),y:height*(.5+spiral.y)} :
        layered ? {x:width/2+(i-(group.length-1)/2)*180,y:(j+.5)*140} : node.layout === "web" || (j === 0 && group.length > 1)
        ? { x: 280 + 1.7 * web.x, y: 155 + web.y } : { x: 280 + 1.7 * offset.x, y: 155 + offset.y };
      points.set(n.id, pos);
    });
  });
  loose.forEach((n,i)=>{
    const row=Math.floor(i/across),count=Math.min(across,loose.length-row*across);
    points.set(n.id,{x:width/2+(i%across-(count-1)/2)*180,y:70+(ranks.length+row)*140});
  });
  if (force) for (let step=0;step<7;step++) {
    // Spring relaxation before collision resolution. Stable input order,
    // no wall clock or random source, including for disconnected graphs.
    for (const e of node.edges) {
      const a=points.get(e.from)!,b=points.get(e.to)!;
      const dx=b.x-a.x,dy=b.y-a.y;
      const k=.03*(1-145/Math.max(1,Math.hypot(dx,dy)));
      a.x+=dx*k;a.y+=dy*k;b.x-=dx*k;b.y-=dy*k;
    }
  }
  if (force) {
    // Settle the relaxed points into the nearest free label-sized cell.
    // Springs alone can bunch parents together where many links converge.
    const rows=height/120;
    const occupied=new Uint8Array(across*rows);
    for (const p of points.values()) {
      const x=between(Math.floor(p.x/165),0,across-1),y=between(Math.floor(p.y/120),0,rows-1);
      let best=Infinity,cell=-1;
      for (let r=0;cell===-1 && r<Math.max(across,rows);r++) {
        for (let j=Math.max(0,y-r);j<=Math.min(rows-1,y+r);j++) {
          for (let i=Math.max(0,x-r);i<=Math.min(across-1,x+r);i++) {
            if (occupied[j*across+i] || Math.max(Math.abs(i-x),Math.abs(j-y))!==r) continue;
            const distance=((i+.5)*165-p.x)**2+((j+.5)*120-p.y)**2;
            if (distance<best) {best=distance;cell=j*across+i;}
          }
        }
      }
      occupied[cell]=1;
      p.x=(cell%across+.5)*165;
      p.y=(Math.floor(cell/across)+.5)*120;
    }
  }
  return {tiers,points,width,height,byLevel,levels,layered};
}
function routeEdge(a:Point,b:Point,span:number,width:number,lane:number) {
  if (a===b) return {d:`M${a.x-20} ${a.y-14} c-68 -65 108 -65 40 0`,x:a.x,y:a.y-52};
  const dx=b.x-a.x,dy=b.y-a.y,length=Math.hypot(dx,dy);
  const offset=26/length;
  if (span<=1) return {d:`M${a.x+dx*offset} ${a.y+dy*offset} L${b.x-dx*offset} ${b.y-dy*offset}`,
    x:a.x+dx*.5,y:a.y+dy*.5+12};
  // Use the space below the source and above the target, with a separate
  // outside channel across intermediate ranks. Incoming arrows retain direction.
  const side=a.x+b.x===width ? (dy<0 ? -1 : 1) : a.x+b.x<width ? -1 : 1;
  const gutter=side<0 ? 54+lane%6*7 : width-54-lane%6*7;
  const start=a.y+(dy>0 ? 72 : -52),end=b.y+(dy>0 ? -52 : 72);
  return {d:`M${a.x+side*26} ${a.y} H${a.x+side*78} V${start} H${gutter} V${end} H${b.x+side*78} V${b.y} H${b.x+side*26}`,
    x:(gutter+b.x+side*78)/2,y:end-6};
}
function caption(e:ConstellationData["edges"][number]) {
  return (e.polarity==="positive" ? "+ " : e.polarity==="negative" ? "− " : "")+(e.label ?? e.kind);
}
function category(label:string) {
  return label.replace(/\b[a-z]/g, c=>c.toUpperCase());
}
export function Constellation({ node }: { node: ConstellationData }) {
  const { mobile, desktop, render,host } = useView();
  const marker=useId();
  const first=node.edges[0]?.from ?? node.nodes[0].id;
  const [id, set] = useState(desktop ? first : "");
  const [inspect, show] = useState(false);
  useEffect(() => { if (desktop || mobile) show(false); }, [desktop, mobile]);
  const nodes=useMemo(()=>new Map(node.nodes.map(n=>[n.id,n])),[node]);
  const selected=nodes.get(id);
  const {tiers,points,width,height,byLevel,levels,layered}=useMemo(()=>coordinates(node),[node]);
  const [canvas,toggle]=useState(false);
  useEffect(()=>{if (desktop) toggle(false);},[desktop]);
  const paths=useMemo(()=>{
    const routes=node.edges.map((edge,i)=>{
      const span=layered ? Math.abs(levels.get(edge.to)!-levels.get(edge.from)!) : 1;
      return {...routeEdge(points.get(edge.from)!,points.get(edge.to)!,span,width,i),edge};
    });
    // Siblings are only half a node spacing apart at the midpoint. Pack
    // their captions into separate lines, reusing space after each label.
    for (const row of Map.groupBy(routes,path=>path.y).values()) {
      if (row.length<2) continue;
      const ends:number[]=[];
      for (const path of row.sort((a,b)=>a.x-b.x)) {
        const half=caption(path.edge).length*4+8;
        let line=0;
        while (ends[line]>path.x-half) line++;
        ends[line]=path.x+half;
        path.y+=line*20-6;
      }
    }
    return routes;
  },[node,points,levels,layered,width]);
  const header=<>
    {node.poolBar && render([node.poolBar])}
    {node.domainBadges?.length ? render([{type:"BadgeStrip",badges:node.domainBadges}]) : null}
    {!desktop && !canvas && <button onClick={()=>toggle(true)}>{mobile ? "Inspect Graph" : "Fullscreen Graph"}</button>}
  </>;
  const details = selected && <>
    {selected.domainBadge ? render([{type:"BadgeStrip",badges:[{...selected.domainBadge,label:category(selected.domainBadge.label)}]}]) :
      selected.state && <span class="pill">{category(selected.state)}</span>}
    {selected.rank!=null && <strong>Rank {selected.rank}{selected.maxRank!=null && " / "+selected.maxRank}</strong>}
    <p>{selected.summary.replace(/^./,c=>c.toUpperCase())}</p>
    {selected.entityId && <button onClick={()=>{show(false);toggle(false);host.openEntity(selected.entityId!);}}>Inspect Entity ↗</button>}
    {node.edges.filter(e=>e.from===id || e.to===id).map(e=>{
      const other=nodes.get(e.from===id ? e.to : e.from)!;
      return <button class="ghost" onClick={()=>set(other.id)}>{e.from===id ? "→ " : "← "}{caption(e)} · {other.label}</button>;
    })}
    {selected.state !== "locked" && selected.verbForm && render([selected.verbForm])}
  </>;
  if (mobile && !canvas) return <section class="stack">{header}
    <h4>Tree List</h4>
    {tiers.map(tier => <section class="stack">
      {tiers.length>1 && <h4>Tier {tier + 1}</h4>}
      {byLevel.get(tier)!.map(n => <div>
        <button class="branch" aria-expanded={id === n.id} onClick={() => set(n.id === id ? "" : n.id)}>
          {n.label} {n.rank!=null && <small>Rank {n.rank}{n.maxRank && "/"+n.maxRank}</small>} <span>{n.domainBadge?.label ?? n.state} {id === n.id ? "−" : "+"}</span>
        </button>
        {id === n.id && <div class="inspector stack">{details}</div>}
      </div>)}
    </section>)}
  </section>;
  const graph=<section class="stack">{header}<div class="spatial">
    <Canvas fullscreen={canvas} width={width} height={height} label="Connections" clear={() => set("")}
      anchor={points.get(first)}>
      <defs>{["pos","neg","info","muted"].map(tone=>
        <marker id={marker+tone} markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto">
          <path d="M0 0 L8 4 L0 8 Z" fill={tone==="muted" ? "var(--fg-muted)" : "var(--tone-"+tone+")"}/>
        </marker>)}</defs>
      {paths.map(path => {
        const e=path.edge;
        const tone=e.polarity==="positive" ? "pos" : e.polarity==="negative" ? "neg" :
          e.kind==="office" || e.kind==="deliberation" ? "info" : "muted";
        const color=tone==="muted" ? "var(--fg-muted)" : "var(--tone-"+tone+")";
        return <g><path d={path.d} stroke={color} stroke-width="1.8" fill="none" marker-end={`url(#${marker+tone})`}
          stroke-dasharray={tone==="neg" ? "6 3" : tone==="muted" ? "3 4" : undefined}><title>{caption(e)}</title></path>
          <text x={path.x} y={path.y} font-size="12" fill={color}
            paint-order="stroke" stroke="var(--bg-elevated)" stroke-width="4">{caption(e)}</text></g>;
      })}
      {node.nodes.map(n => {
        const { x, y } = points.get(n.id)!;
        return <g {...activate(() => { set(n.id); show(!desktop); },n.id===first)} aria-label={[n.label,n.domainBadge?.label ?? n.state].filter(Boolean).join(", ")} aria-pressed={id === n.id}
          class="skill" data-state={n.state} transform={`translate(${x} ${y})`}>
          <circle r="24" /><circle r="18" />
          <title>{n.label}</title>
          <text y="5">{n.rank ?? (n.state === "active" ? "✦" : n.state === "locked" ? "−" : "+")}</text>
          <text y="41" class="caption">{n.label.length>22 ? n.label.slice(0,21)+"…" : n.label}</text>
          {(n.domainBadge || n.rank!=null) && <text y="56" class="caption" data-tone={n.domainBadge?.tone}>
            {[n.domainBadge?.label,n.rank!=null && "Rank "+n.rank+(n.maxRank ? "/"+n.maxRank : "")].filter(Boolean).join(" · ")}
          </text>}
        </g>;
      })}
    </Canvas>
    {selected && (desktop || inspect) && <Inspector title={selected.label} close={() => { set(""); show(false); }}>{details}</Inspector>}
  </div></section>;
  return canvas ? <Dialog title="Connections" fullscreen close={()=>{toggle(false);show(false);}}>{graph}</Dialog> : graph;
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
  const { mobile, desktop, host, readOnly } = useView();
  const [drawing, draw] = useState(false);
  const [plan,setPlan]=useState(false);
  const list=mobile && !plan && !drawing;
  const [armed,arm]=useState(false);
  const [destination,pickDestination]=useState("");
  const [receipt,record]=useState<Receipt>(),[busy,wait]=useState(false),[error,fail]=useState("");
  const compact=!desktop;
  const [floorId, floor] = useState(node.activeFloorId ?? node.floors?.[0].id);
  const [lens, pick] = useState(node.lenses[0]?.id);
  const [focusId, focus] = useState(node.focusOverlay?.tokenId ?? "");
  const [inspect, show] = useState(false);
  const grid = useId();
  const { width, height, scaleMeters } = node.gridMeta;
  const route=node.geometryMode==="node_route_map",hex=node.geometryMode==="hex_grid" && node.hexMeta;
  const rooms = node.parcels.filter(p=>p.floorId===floorId).map(p=>{
    if (!hex || p.q==null || p.r==null) return p;
    const {radius:s,orientation}=hex;
    const x=orientation==="flat" ? 1.5*p.q : Math.sqrt(3)*(p.q+p.r/2);
    const y=orientation==="flat" ? Math.sqrt(3)*(p.r+p.q/2) : 1.5*p.r;
    return {...p,x:width/2+(x-1)*s,y:height/2+(y-1)*s,width:2*s,height:2*s};
  });
  const tokens = node.tokens.filter(t => rooms.some(r => r.id === t.parcelId));
  const portals = node.portals.filter(p => rooms.some(r => r.id === p.from));
  const selected = tokens.find(t => t.id === focusId);
  const metric = node.lenses.find(l => l.id === lens)?.metricKey;
  const read = (room: Parcel["parcels"][number]) => metric && room.metrics?.[metric] !== undefined ?
    displayText(room.metrics[metric]) : "";
  function clear() { focus(""); show(false);pickDestination("");arm(false); }
  function choose(id: string) { focus(id); show(!desktop);pickDestination("");arm(true); }
  async function move(room:typeof rooms[number],point?:Point) {
    if (!selected || readOnly || busy) return;
    wait(true);fail("");
    try {
      const change=await host.moveToken(selected.id,room.id,point?.x ?? room.x+room.width/2,point?.y ?? room.y+room.height/2);
      if (change && host.showReceipt) host.showReceipt(change);
      else if (change) record(change);
      else draw(false);
      show(false);pickDestination("");arm(false);
    } catch {fail("Couldn’t move this person. Check the destination and try again.");}
    finally {wait(false);}
  }
  function held(p:Point) {
    const room=rooms.find(r=>{
      const dx=Math.abs(p.x-r.x-r.width/2),dy=Math.abs(p.y-r.y-r.height/2);
      if (hex) {
        const [a,b]=hex.orientation==="flat" ? [dx,dy] : [dy,dx];
        return b<=Math.sqrt(3)*hex.radius/2 && a+b/Math.sqrt(3)<=hex.radius;
      }
      if (route) return (2*dx/r.width)**2+(2*dy/r.height)**2<=1;
      return dx<=r.width/2 && dy<=r.height/2;
    });
    if (room) void move(room,route || hex ? undefined : p);
  }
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
    {!readOnly && <>
      <label>Move to<select value={destination} onChange={e=>pickDestination(e.currentTarget.value)}>
        <option value="">Choose a destination</option>
        {rooms.filter(r=>r.id!==selected.parcelId).map(r=><option value={r.id}>{r.label}</option>)}
      </select></label>
      <button class="primary" disabled={!destination || busy} onClick={()=>{
        const room=rooms.find(r=>r.id===destination);
        if (room) void move(room);
      }}>Move here</button>
      {error && <p role="alert">{error}</p>}
    </>}
  </Inspector>;
  const content=<section class="stack">
    {mobile && !drawing && <div class="row segments" role="group" aria-label="Map display">
      <button aria-pressed={list} onClick={()=>{setPlan(false);clear();}}>Room List</button>
      <button aria-pressed={!list} onClick={()=>{setPlan(true);clear();}}>Floor Plan</button>
    </div>}
    {compact && !drawing && !list && <div class="row">
      <button class="primary" onClick={()=>draw(true)}>Interact / Fullscreen Map</button>
    </div>}
    {strip}
    <div class="row lenses">{node.lenses.map(l =>
      <button aria-pressed={lens === l.id} onClick={() => pick(l.id)}>{l.label}</button>)}
      <small>{route ? "Travel routes" : (hex ? "One hex" : "One square")+" · "+scaleMeters+" m"}</small>
    </div>
    {list && <div class="stack">{rooms.map(r => {
      const group = tokens.filter(t => t.parcelId === r.id);
      return <div class="zone stack"><h4>{r.label} · {group.length} {group.length === 1 ? "person" : "people"}</h4>
        <small>{[r.anchorZone,read(r)].filter(Boolean).join(" · ")}</small>
        {route && node.routes?.filter(e=>e.from===r.id || e.bidirectional && e.to===r.id).map(e=>
          <p>{e.label ?? "Route"} → {node.parcels.find(t=>t.id===(e.from===r.id ? e.to : e.from))?.label}</p>)}
        <div class="row">{group.map(t => <button aria-pressed={t === selected} onClick={() => choose(t.id)}>{t.label}</button>)}</div>
      </div>;
    })}</div>}
      {!list && <div class="spatial">
        <Canvas key={floorId} width={width} height={height} fullscreen={drawing}
          label={route ? "Travel routes" : hex ? "Regions" : "Floor plan"} clear={clear}
          hold={!readOnly && selected && armed && !busy ? held : undefined}>
          <defs><pattern id={grid} width="1" height="1" patternUnits="userSpaceOnUse">
            <path d="M1 0H0V1" stroke="var(--border-subtle)" stroke-width=".055" fill="none" />
          </pattern></defs>
          {route && node.routes?.map(edge=>{
            const a=rooms.find(r=>r.id===edge.from),b=rooms.find(r=>r.id===edge.to);
            if (!a || !b) return null;
            const x=a.x+a.width/2,y=a.y+a.height/2,u=b.x+b.width/2,v=b.y+b.height/2;
            return <g><line x1={x} y1={y} x2={u} y2={v} stroke="var(--accent)" stroke-width=".14"/>
              <text x={(x+u)/2} y={(y+v)/2-.3} font-size=".8" paint-order="stroke"
                stroke="var(--bg-elevated)" stroke-width=".32">{edge.bidirectional ? "↔ " : "→ "}{edge.weight} {edge.label}</text></g>;
          })}
          {rooms.map(r => route ? <ellipse cx={r.x+r.width/2} cy={r.y+r.height/2} rx={r.width/2} ry={r.height/2}
            fill="var(--bg-surface)" stroke="currentColor" stroke-width=".14"/> : hex ?
            <polygon points={Array.from({length:6},(_,i)=>{
              const p=polar(hex.radius,i*60+(hex.orientation==="flat"?0:30));
              return [r.x+r.width/2+p.x,r.y+r.height/2+p.y].join(",");
            }).join(" ")} fill="var(--bg-surface)" stroke="currentColor" stroke-width=".12"/> : <rect x={r.x} y={r.y} width={r.width} height={r.height}
            fill={`url(#${grid})`} stroke="currentColor" stroke-width=".16" />)}
          {portals.map(p => <g transform={`translate(${p.x} ${p.y})`}>
            <path d="M0 -1V1" stroke="var(--bg-elevated)" stroke-width=".22" />
            <path d="M0 -1H2 A2 2 0 0 1 0 1" fill="none" stroke="var(--accent)" stroke-width=".08" />
            {p.traversal !== "open" && <g>
              <title>{p.label} · {p.traversal} · {p.attenuationDb} dB loss</title>
              <path d="M0 -1V1" stroke="var(--tone-neg)" stroke-width=".22" />
              <rect x="-2.8" y="1.2" width="5.6" height="1.55" rx=".35" fill="var(--bg-elevated)" stroke="var(--tone-neg)" stroke-width=".08"/>
              <text y="2.3" font-size=".92" fill="var(--tone-neg)">{p.traversal==="closed" ? "▣" : "🔒"} {p.attenuationDb} dB</text>
            </g>}
          </g>)}
          {selected && <Overlay node={node} focus={selected} />}
          {rooms.map(r => <g pointer-events="none" paint-order="stroke" stroke="var(--bg-elevated)" stroke-width=".2">
            <text x={r.x + r.width / 2} y={r.y + (hex || route ? r.height/2 : 1.4)} font-size={mobile ? 1 : .82}>{r.label}</text>
            <text x={r.x + r.width / 2} y={r.y + (hex || route ? r.height/2+1.2 : 2.6)} font-size={mobile ? .95 : .72} fill="var(--accent)">{read(r)}</text>
          </g>)}
          {tokens.map((t,i) => <g transform={`translate(${t.x} ${t.y})`} data-token={readOnly ? undefined : t.id} class="person"
            aria-label={t.label} aria-pressed={selected === t} {...activate(() => choose(t.id),i===0)}>
            <circle r={width * (mobile ? .08 : .04)} fill="transparent" />
            <circle r=".8" stroke="var(--bg-elevated)" stroke-width=".1" fill="var(--accent)" />
            <text y=".25" font-size=".75" fill="var(--fg-on-accent)">{t.label[0]}</text>
          </g>)}
        </Canvas>
        {desktop && panel}
      </div>}
    {compact && inspect && panel}
    {!inspect && error && <p role="alert">{error}</p>}
    {receipt && <div role="status" class="row">{receipt.summary}
      <button disabled={busy} onClick={async()=>{
        wait(true);fail("");
        try {await receipt.undo();record(undefined);}
        catch {fail("Couldn’t undo this move. Check for newer changes.");}
        finally {wait(false);}
      }}>Undo</button></div>}
    {(desktop || drawing) && !readOnly && selected && armed && <small>Hold a destination to move {selected.label} there.</small>}
    {(desktop || drawing) && <div class="row">{tokens.map(t =>
      <button aria-pressed={t === selected} onClick={() => choose(t.id)}>{t.label}</button>)}</div>}
    {!!portals.length && <details><summary>Doors and sound</summary>
      {portals.map(p => <p><strong>{p.label}</strong> · {p.traversal} · {p.visual} · {p.attenuationDb} dB loss</p>)}
    </details>}
  </section>;
  return drawing ? <Dialog title={route ? "Travel routes" : hex ? "Regions" : "Floor plan"} fullscreen busy={busy}
    close={()=>{draw(false);show(false);}}>{content}</Dialog> : content;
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
  const multiple=node.cards.length>1;
  const deck = multiple && (layout ?? (mobile ? "deck" : node.layout)) === "deck";
  if (!node.cards.length) return <>{render([node.emptyNotice])}</>;
  return <section class="stack">
    {multiple && <div class="row segments layout">
      <button aria-pressed={deck} onClick={() => { set("deck"); select(0); }}>Deck</button>
      <button aria-pressed={!deck} onClick={() => set("grid")}>{mobile ? "List" : "Grid"}</button>
    </div>}
    <div ref={track} class={deck ? "plates carousel" : "plates"} onScroll={e => {
      const el = e.currentTarget;
      const stride = (el.children[1] as HTMLElement)?.offsetLeft - (el.children[0] as HTMLElement).offsetLeft;
      if (stride > 0) select(el.scrollLeft >= el.scrollWidth - el.clientWidth - 1 ? node.cards.length - 1 :
        el.scrollLeft < 1 ? 0 : Math.round((el.scrollLeft + (el.clientWidth - stride) / 2) / stride));
    }}>
      {node.cards.map(card => <article key={card.id} class="plate" title={card.provenance}>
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
