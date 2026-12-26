// UX §13.3, CORE §15.4. Keep map coordinates in calibrated pixels. Changing
// scale, pan or backing never changes an authored position or movement target.
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import type { NodeOf } from "../../blueprints/viewspec";
import { Dialog, useView } from "../components/interactive-primitives";
import { withArgs } from "../components/WorkspaceShell";
import { usePages, useRead, ReadStatus, PageButtons } from "../workshop/state";
import { branchBase, readPage } from "../components/reads";

type Atlas=NodeOf<"MapCanvas">;
type Frame=Atlas["maps"][number];
type Pin=NonNullable<Frame["pins"]>[number];
type Segment=NonNullable<Frame["walls"]>[number];
type Point={x:number;y:number};
const titles={world_region:"World & region",settlement_compound:"Settlement & grounds",
  interior_floorplan:"Floor plan",vehicle_vessel_interior:"Vehicle & vessel"};
const clamp=(v:number,min:number,max:number)=>Math.max(min,Math.min(max,v));
const dist=(a:Point,b:Point)=>Math.hypot(a.x-b.x,a.y-b.y);
const metric=(m:number)=>m>=1000?+(m/1000).toPrecision(3)+" km":+m.toPrecision(3)+" m";
function crosses(a:Point,b:Point,s:Segment) {
  const dx=b.x-a.x,dy=b.y-a.y,wx=s.x2-s.x,wy=s.y2-s.y;
  const d=dx*wy-dy*wx;
  if (!d) return;
  const t=((s.x-a.x)*wy-(s.y-a.y)*wx)/d,u=((s.x-a.x)*dy-(s.y-a.y)*dx)/d;
  if (t>=0 && t<=1 && u>=0 && u<=1) return t;
}
function measure(frame:Frame,a:Point,b:Point) {
  const d=dist(a,b)*frame.metersPerPixel;
  let loss=20*Math.log10(Math.max(1,d)),sight="Clear",blocked=false;
  const portals=(frame.portals ?? []).flatMap(s=>{
    const at=crosses(a,b,s);
    return at===undefined?[]:[{at,s}];
  });
  const walls=(frame.walls ?? []).filter(w=>{
    const at=crosses(a,b,w);
    return at!==undefined && !portals.some(p=>Math.abs(p.at-at)<1e-6);
  });
  for (const s of [...walls,...portals.map(p=>p.s)]) {
    const open=s.traversal==="open";
    loss+=s.attenuationDb ?? (open?0:18);
    if (!open) blocked=true;
    if ((s.visual ?? (open?"clear":"opaque"))==="opaque") sight="Blocked";
    else if (s.visual && s.visual!=="clear" && sight!=="Blocked") sight="Obscured";
  }
  const seconds=Math.ceil(d/(frame.speedMetersPerSecond ?? 1.4));
  const eta=seconds<60?seconds+" sec":Math.ceil(seconds/60)+" min";
  return metric(d)+" · "+(blocked?"Route obstructed":"ETA "+eta)+" · "+sight+" sightline · "+
    Math.round((frame.sourceDb ?? 60)-loss)+" dB from "+(frame.sourceDb ?? 60)+" dB";
}

function tiles(frame:Frame,root:string,width:number,height:number,scale:number,left:number,top:number) {
  const base=frame.zoom ?? 0,z=clamp(Math.round(base+Math.log2(scale)),0,26);
  const n=2**z,size=256*scale*2**(base-z);
  const lat=clamp(frame.latitude ?? 0,-85.0511,85.0511)*Math.PI/180;
  const u=((frame.longitude ?? 0)+180)/360,v=(1-Math.asinh(Math.tan(lat))/Math.PI)/2;
  const originX=left+frame.width*scale/2-u*n*size,originY=top+frame.height*scale/2-v*n*size;
  const result=[];
  for (let y=Math.max(0,Math.floor(-originY/size));y<Math.min(n,Math.ceil((height-originY)/size));y++) {
    for (let x=Math.max(0,Math.floor(-originX/size));x<Math.min(n,Math.ceil((width-originX)/size));x++) {
      const url=root+"/atlas/tiles/"+encodeURIComponent(frame.sourceId ?? "natural-earth")+"/"+[z,x,y].join("/");
      result.push(<img key={url} src={url} alt="" draggable={false}
        style={{left:originX+x*size,top:originY+y*size,width:size+.5,height:size+.5}}/>);
    }
  }
  return result;
}

function clusters(pins:Pin[],screen:(p:Point)=>Point,width:number,height:number) {
  const groups=new Map<string,{x:number;y:number;pins:Pin[]}>();
  for (const p of pins) {
    let {x,y}=screen(p);
    if (x<0 || y<0 || x>width || y>height) continue;
    x=clamp(x,22,width-22);y=clamp(y,22,height-22);
    const i=Math.floor(x/45),j=Math.floor(y/45);
    let found:ReturnType<typeof groups.get>;
    for (let a=i-1;a<=i+1 && !found;a++) for (let b=j-1;b<=j+1;b++) {
      const group=groups.get(a+":"+b);
      if (group && Math.abs(group.x-x)<45 && Math.abs(group.y-y)<45) {found=group;break;}
    }
    if (found) found.pins.push(p);
    else groups.set(i+":"+j,{x,y,pins:[p]});
  }
  return [...groups.values()];
}
export function MapCanvas({node}:{node:Atlas}) {
  const [id,select]=useState<string>(),[full,expand]=useState(false);
  const frame=node.maps.find(m=>m.id===id) ?? node.maps[0];
  if (!frame) return <p>No maps in this view.</p>;
  const stage=<section class="ws-spatial stack">
    <div class="row">
      {frame.parentId && <button onClick={()=>select(frame.parentId)}>↑ Up one level</button>}
      <label>Map<select value={frame.id} onChange={e=>select(e.currentTarget.value)}>
        {node.maps.map(m=><option value={m.id}>{titles[m.scale]} · {m.label}</option>)}
      </select></label>
      {!full && <button onClick={()=>expand(true)}>Full map</button>}
    </div>
    <MapStage key={frame.id} frame={frame} node={node} full={full} select={select}/>
  </section>;
  return full?<Dialog title={frame.label} fullscreen close={()=>expand(false)}>{stage}</Dialog>:stage;
}
function MapStage({frame,node,full,select}:{frame:Frame;node:Atlas;full:boolean;select:(id:string)=>void}) {
  const {host,readOnly,render}=useView(),root=branchBase(host);
  const stage=useRef<HTMLDivElement>(null);
  const [{width,height},resize]=useState({width:0,height:0});
  const [{zoom,x,y},position]=useState({zoom:1,x:0,y:0});
  const [source,browse]=useState("");
  const pages=usePages();
  const [hidden,hide]=useState<string[]>([]),[selected,pick]=useState<Pin[]>([]);
  const [layers,configure]=useState(false),[query,search]=useState("");
  const [tool,choose]=useState<"pan"|"ruler"|"move">("pan"),[points,mark]=useState<Point[]>([]);
  const [error,fail]=useState("");
  const [reload,retry]=useState(0);
  const pointers=useRef(new Map<number,Point>()),moved=useRef(false),origin=useRef<Point>({x:0,y:0});
  useLayoutEffect(()=>{
    const observer=new ResizeObserver(([e])=>resize({width:e.contentRect.width,height:e.contentRect.height}));
    observer.observe(stage.current!);
    return ()=>observer.disconnect();
  },[]);
  const geo=frame.backing==="geographic_tiles",fit=Math.min(width/frame.width,height/frame.height);
  const scale=(fit || 1)*zoom,left=(width-frame.width*scale)/2+x,top=(height-frame.height*scale)/2+y;
  const screen=(p:Point)=>({x:left+p.x*scale,y:top+p.y*scale});
  const local=(p:Point)=>({x:clamp((p.x-left)/scale,0,frame.width),y:clamp((p.y-top)/scale,0,frame.height)});
  const overlay=useRead(async signal=>{
    if (!source || !host.specId) return;
    const params=new URLSearchParams({overlayLayer:source,q:query});
    if (host.blueprintId) params.set("blueprintId",host.blueprintId);
    if (pages.cursor) params.set("overlayCursor",pages.cursor);
    return readPage<{asOfStateSeq:number;pins:Pin[];nextCursor?:string}>(host,
      "/viewspecs/"+encodeURIComponent(host.specId),params,signal);
  },[host.specId,host.blueprintId,host.asOfStateSeq,host.povEntityId,source,pages.cursor,source && query],query && source?180:0);
  const projected=overlay.data?.pins.filter(p=>p.placeId?p.placeId===(frame.placeId ?? frame.id):frame.scale==="world_region");
  const pins=[...projected ?? [],...(frame.pins ?? []).filter(p=>!source || p.layerId!==source),...frame.tokens ?? []].filter(p=>!p.layerId || !hidden.includes(p.layerId));
  const groups=clusters(pins,screen,width,height);
  const inline=node.inline && !full;
  function pan(dx:number,dy:number,factor=1,at={x:width/2,y:height/2}) {
    const next=clamp(zoom*factor,.5,Math.max(64,geo?2**(26-(frame.zoom ?? 0)):64)),k=next/zoom;
    const a=frame.width*scale*k/2,b=frame.height*scale*k/2;
    position({zoom:next,x:clamp(x*k+(at.x-width/2)*(1-k)+dx,-a,a),y:clamp(y*k+(at.y-height/2)*(1-k)+dy,-b,b)});
  }
  function tap(p:Point) {
    if (tool==="pan") return;
    mark(tool==="ruler" && points.length===1?[points[0],p]:[p]);
  }
  function point(e:PointerEvent) {
    const r=stage.current!.getBoundingClientRect();
    return {x:e.clientX-r.left,y:e.clientY-r.top};
  }
  const tick=10**Math.floor(Math.log10(100*frame.metersPerPixel/scale));
  const bar=[5,2,1].map(k=>k*tick).find(m=>m*scale/frame.metersPerPixel<=100) ?? tick;
  const segment=(s:Segment,portal:boolean)=><line x1={s.x} y1={s.y} x2={s.x2} y2={s.y2}
    stroke={portal?"var(--accent)":"var(--fg-primary)"} strokeWidth={portal?6:3} strokeDasharray={s.traversal==="open"?"5 4":undefined}
    vectorEffect="non-scaling-stroke"><title>{[s.label,s.visual,s.traversal].filter(Boolean).join(" · ")}</title></line>;
  const move=node.moveAction && points[0] && withArgs(node.moveAction,{mapId:frame.id,...points[0],...(node.tokenId && {tokenId:node.tokenId})});
  return <>
    <div class="row">
      <button aria-label="Zoom out" onClick={()=>pan(0,0,.5)}>−</button>
      <button onClick={()=>position({zoom:1,x:0,y:0})}>Fit</button>
      <button aria-label="Zoom in" onClick={()=>pan(0,0,2)}>+</button>
      <button onClick={()=>{configure(true);search("");}}>Layers & pins</button>
      <button aria-pressed={tool==="ruler"} onClick={()=>{mark([]);choose(tool==="ruler"?"pan":"ruler");}}>Measure</button>
      {!readOnly && node.moveAction && <button aria-pressed={tool==="move"}
        onClick={()=>{mark([]);choose(tool==="move"?"pan":"move");}}>Move</button>}
    </div>
    <div ref={stage} tabIndex={0} class="ws-map" aria-label={frame.label+". Use arrows to pan and Enter to select the centre."}
      style={{touchAction:inline?"pan-y":"none"}} data-full={full}
      onKeyDown={e=>{
        if (e.target!==stage.current) return;
        const step:Record<string,number[]>={ArrowLeft:[60,0],ArrowRight:[-60,0],ArrowUp:[0,60],ArrowDown:[0,-60]};
        if (step[e.key]) {e.preventDefault();pan(step[e.key][0],step[e.key][1]);}
        if (e.key==="Enter") tap(local({x:width/2,y:height/2}));
        if (e.key==="+" || e.key==="-") pan(0,0,e.key==="+"?2:.5);
      }}
      onPointerDown={e=>{
        if (e.target!==stage.current || e.button!==0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        origin.current=point(e);moved.current=!!pointers.current.size;
        pointers.current.set(e.pointerId,origin.current);
      }}
      onPointerMove={e=>{
        const before=pointers.current.get(e.pointerId);
        if (!before) return;
        const now=point(e);
        if (!moved.current && dist(origin.current,now)<5) return;
        moved.current=true;
        const other=[...pointers.current.values()].find(p=>p!==before);
        if (other) pan(0,0,dist(now,other)/Math.max(1,dist(before,other)),other);
        else pan(now.x-before.x,now.y-before.y);
        pointers.current.set(e.pointerId,now);
      }}
      onPointerCancel={e=>pointers.current.delete(e.pointerId)}
      onPointerUp={e=>{if (pointers.current.delete(e.pointerId) && !moved.current) tap(local(point(e)));}}>
      {!!width && geo && root && tiles(frame,root,width,height,scale,left,top)}
      {frame.backing==="illustrated_underlay" && frame.imageMediaId &&
        <div class="ws-underlay" style={{left,top,width:frame.width*scale,height:frame.height*scale}}>
          {root?<img key={reload} alt={frame.label} src={root+"/media/"+encodeURIComponent(frame.imageMediaId)}
            onError={()=>fail("The map illustration couldn’t load.")}/>:host.illustration(frame.imageMediaId)}
        </div>}
      <svg width="100%" height="100%" aria-hidden="true">
        <g transform={"translate("+left+" "+top+") scale("+scale+")"}>
          {frame.walls?.map(w=>segment(w,false))}{frame.portals?.map(p=>segment(p,true))}
          {points.length===2 && <line x1={points[0].x} x2={points[1].x} y1={points[0].y} y2={points[1].y}
            stroke="var(--accent)" strokeWidth="3" vectorEffect="non-scaling-stroke"/>}
          {points.map(p=><circle cx={p.x} cy={p.y} r={6/scale} fill="var(--accent)" stroke="var(--bg-surface)" strokeWidth={2/scale}/>)}
        </g>
      </svg>
      {groups.map(g=><button class="ws-pin" style={{left:g.x,top:g.y}}
        aria-label={g.pins.length===1?g.pins[0].label:g.pins.length+" pins"} title={g.pins[0].label}
        onClick={()=>tool==="pan"?pick(g.pins):tap(g.pins[0])}>{g.pins.length===1?"◆":g.pins.length}</button>)}
      <small class="ws-scale"><i style={{width:bar*scale/frame.metersPerPixel}}/>{metric(bar)}</small>
      {tool!=="pan" && <span class="ws-crosshair">+</span>}
    </div>
    {(error || geo && !root) && <p role="alert">{error || "Open a world to load its geographic tiles."}
      {error && <button onClick={()=>{fail("");retry(n=>n+1);}}>Retry</button>}</p>}
    {geo && <small>Offline overview · Natural Earth</small>}
    {tool==="ruler" && <output>{points.length===2?measure(frame,points[0],points[1]):points.length?"Choose the end point.":"Choose a start point."}</output>}
    {tool==="move" && !readOnly && <div class="row">{move ?
      render([move.type==="VerbForm"?{...move,triggerLabel:"Move here",submitLabel:"Move here",previewMode:"dry_run"}:
        {...move,label:"Move here",confirm:move.confirm ?? {title:"Move here?",body:"Confirm this destination on "+frame.label+"."}}]):
      "Select a destination, then confirm."}</div>}
    {(layers || !!selected.length) && <Dialog drawer title={layers?"Layers & pins":selected.length>1?"Nearby pins":selected[0].label}
      close={()=>{pick([]);configure(false);}}>
      <div class="ws-half stack">
        {layers && <>{node.layers?.map(l=><label class="row"><input type="checkbox" checked={!hidden.includes(l.id)}
          onChange={e=>hide(e.currentTarget.checked?hidden.filter(id=>id!==l.id):[...hidden,l.id])}/>{l.label}</label>)}
          {host.specId && node.layers?.some(l=>l.projection) && <label>Browse a layer<select value={source}
            onChange={e=>{browse(e.currentTarget.value);search("");pages.reset();}}>
            <option value="">All visible pins</option>
            {node.layers.filter(l=>l.projection).map(l=><option value={l.id}>{l.label}{l.nextCursor?" · more pins":""}</option>)}
          </select></label>}
          <input type="search" placeholder="Find a pin" aria-label="Find a pin" value={query} onInput={e=>{search(e.currentTarget.value);pages.reset();}}/>
          {source && !overlay.data && <ReadStatus {...overlay} label="Map pins"/>}
          {source && <PageButtons {...pages} next={overlay.data?.nextCursor ?? null}/>}</>}
        {(layers?pins:selected).filter(p=>!layers || (!source || p.layerId===source) && p.label.toLowerCase().includes(query.toLowerCase())).map(p=>
          <article key={p.id} class="ws-panel stack">
            <strong>{p.label}</strong>{p.detail && <p>{p.detail}</p>}
            {p.lastSeenTurn!=null && <small>Last seen Turn #{p.lastSeenTurn}</small>}
            <button onClick={()=>{const zoom=Math.max(2,1/fit);
              position({zoom,x:(frame.width/2-p.x)*zoom*fit,y:(frame.height/2-p.y)*zoom*fit});pick([]);configure(false);}}>Locate</button>
            {p.entityId && <button onClick={()=>{pick([]);configure(false);host.openEntity(p.entityId!);}}>Inspect</button>}
            {p.placeId && node.maps.filter(m=>m!==frame && m.placeId===p.placeId).map(m=>
              <button onClick={()=>select(m.id)}>Enter {m.label}</button>)}
          </article>)}
        {!pins.length && <p>No pins on the visible layers.</p>}
      </div>
    </Dialog>}
  </>;
}
