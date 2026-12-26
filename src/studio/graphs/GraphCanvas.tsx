// UX §13.3. A stable layered drawing, a radial network and the spatial
// investigation share navigation, lenses, selection and an accessible list.
import { useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import type { NodeOf } from "../../blueprints/viewspec";
import { createHttpPlayClient } from "../play/client";
import { Dialog, useView } from "../components/interactive-primitives";
import { readPage } from "../components/reads";
import { ToolbarActions } from "../components/WorkspaceShell";
import { PageButtons, ReadStatus, useAction, usePages, useRead } from "../workshop/state";
import { explain } from "../workshop/http";

type Graph=NodeOf<"GraphCanvas">;
type Vertex=Graph["nodes"][number];
type Link=Graph["edges"][number];
type Point={x:number;y:number};
import type { CaseboardSource } from "./PinToCaseboard";
type Pin=CaseboardSource & {pinId:string;posX:number;posY:number;stateSeq:number};
type Page={items:Pin[];nextCursor:string|null;asOfStateSeq:number};
const names:Record<string,string>={chronicle_beat:"Story",diegetic_artifact:"Evidence",entity:"People & places",wiki_article:"Wiki",manual:"Notes"};
const path="/caseboard/pins";
function clueRef() {
  const bytes=crypto.getRandomValues(new Uint8Array(16));
  bytes[6]=(bytes[6]&15)|64;
  bytes[8]=(bytes[8]&63)|128;
  return [...bytes].map((n,i)=>([4,6,8,10].includes(i)?"-":"")+n.toString(16).padStart(2,"0")).join("");
}
const byId=(a:Vertex,b:Vertex)=>a.id<b.id?-1:a.id>b.id?1:0;
const gap=184,step=122;
function neighbours(nodes:Vertex[],links:Link[]) {
  const to=new Map(nodes.map(v=>[v.id,[] as string[]]));
  const from=new Map(nodes.map(v=>[v.id,[] as string[]]));
  for (const link of links) if (to.has(link.to) && from.has(link.from)) {
    from.get(link.from)!.push(link.to);
    to.get(link.to)!.push(link.from);
  }
  return {from,to};
}
// Sugiyama layering. Break cycles deterministically for placement only,
// then alternate downward and upward barycentre sweeps. Retain arrow direction.
function hierarchy(nodes:Vertex[],links:Link[]) {
  const {from,to}=neighbours(nodes,links);
  const rank=new Map<string,number>(),rows:string[][]=[];
  const pending=new Map(nodes.map(v=>[v.id,to.get(v.id)!.length]));
  const queue=nodes.filter(v=>!pending.get(v.id)).map(v=>v.id);
  let head=0,next=0;
  while (pending.size) {
    if (head===queue.length) {
      while (!pending.has(nodes[next].id)) next++;
      queue.push(nodes[next].id);
    }
    const id=queue[head++];
    if (!pending.delete(id)) continue;
    const level=rank.get(id) ?? 0;
    (rows[level] ??=[]).push(id);
    for (const child of from.get(id)!) if (pending.has(child)) {
      rank.set(child,Math.max(level+1,rank.get(child) ?? 0));
      pending.set(child,pending.get(child)!-1);
      if (!pending.get(child)) queue.push(child);
    }
  }
  const order=new Map<string,number>();
  const index=(row:string[])=>row.forEach((id,i)=>order.set(id,i));
  rows.forEach(index);
  for (let pass=0;pass<6;pass++) for (const row of pass%2?[...rows].reverse():rows) {
    const average=new Map(row.map(id=>{
      const near=(pass%2?from:to).get(id)!;
      return [id,near.length?near.reduce((s,k)=>s+order.get(k)!,0)/near.length:order.get(id)!];
    }));
    row.sort((a,b)=>average.get(a)!-average.get(b)!);
    index(row);
  }
  const positions=new Map<string,Point>();
  const width=Math.max(1,...rows.map(row=>row.length));
  rows.forEach((row,j)=>row.forEach((id,i)=>positions.set(id,{x:(i+(width-row.length)/2)*gap,y:j*step})));
  return positions;
}
function drawing(mode:Graph["mode"],vertices:Vertex[],links:Link[],focus?:string) {
  const nodes=[...vertices].sort(byId);
  if (mode==="hierarchy") return hierarchy(nodes,links);
  const points=new Map<string,Point>();
  if (mode==="caseboard") {
    const columns=Math.ceil(Math.sqrt(nodes.length));
    nodes.forEach((v,i)=>points.set(v.id,v.posX!=null || v.posY!=null?{x:v.posX ?? 0,y:v.posY ?? 0}:
      {x:i%columns*gap,y:Math.floor(i/columns)*step}));
    return points;
  }
  const {from,to}=neighbours(nodes,links);
  const degree=(v:Vertex)=>from.get(v.id)!.length+to.get(v.id)!.length;
  nodes.sort((a,b)=>Number(b.id===focus)-Number(a.id===focus) || degree(b)-degree(a));
  const centre=nodes.shift();
  if (!centre) return points;
  const radius=Math.ceil((Math.sqrt(1+nodes.length*4/3)-1)/2)*gap;
  points.set(centre.id,{x:radius,y:radius});
  for (let ring=1,start=0;start<nodes.length;ring++) {
    const count=Math.min(nodes.length-start,ring*6);
    for (let i=0;i<count;i++) {
      const angle=2*Math.PI*i/count-Math.PI/2;
      points.set(nodes[start++].id,{x:radius+ring*gap*Math.cos(angle),y:radius+ring*gap*Math.sin(angle)});
    }
  }
  return points;
}
function linkText(link:Link) {
  return [link.label ?? link.kind,link.polarity,link.tension!=null?"Tension "+link.tension:undefined].filter(Boolean).join(" · ");
}
export function GraphCanvas({node}:{node:Graph}) {
  const {host}=useView();
  return <Board key={JSON.stringify([node.boardId,node.mode,host.worldId,host.branchId,host.realityId,host.seatId,host.veil,host.povEntityId])} node={node}/>;
}
function Board({node}:{node:Graph}) {
  const {host,mobile,readOnly}=useView(),board=node.mode==="caseboard";
  const [canvas,display]=useState(!mobile),[lens,filter]=useState(""),[query,search]=useState("");
  const [selected,select]=useState(""),[focus,centre]=useState(""),[scale,zoom]=useState(1);
  const [editing,edit]=useState(false),[title,name]=useState(""),[note,write]=useState("");
  const [active,drag]=useState<{id:string;point:Point}>();
  const [revision,refresh]=useState<number>();
  const [local,layout]=useState<Record<string,Point>>({});
  const dragStart=useRef<{id:string;pointer:number;left:number;top:number;start:Point;point?:Point}>(undefined);
  const scroller=useRef<HTMLDivElement>(null);
  const buttons=useRef(new Map<string,HTMLButtonElement>());
  const pages=usePages(),action=useAction();
  const {worldId,branchId,seatId,veil,realityId,asOfStateSeq}=host;
  const client=useMemo(()=>worldId && branchId ? createHttpPlayClient({worldId,branchId,seatId,
    principalKind:veil==="open"?"owner":"seat_player",veilOpen:veil==="open"}):undefined,[worldId,branchId,seatId,veil]);
  const writable=board && !readOnly && !!client;
  const cut=revision==null || readOnly ? asOfStateSeq : Math.max(asOfStateSeq ?? 0,revision);
  const pins=useRead(async signal=>{
    if (!board || !client) return;
    const q=new URLSearchParams({boardId:node.boardId ?? "default",q:query});
    if (pages.cursor) q.set("cursor",pages.cursor);
    return readPage<Page>({...host,asOfStateSeq:cut},path,q,signal);
  },[board,client,node.boardId,query,pages.cursor,cut,realityId],query?180:0);
  const saved=useMemo(()=>new Map(pins.data?.items.map(p=>[p.pinId,p])),[pins.data]);
  const all=useMemo(()=>{
    const merged=new Map(node.nodes.map(v=>[v.id,v]));
    for (const pin of saved.values()) merged.set(pin.pinId,{...merged.get(pin.pinId),id:pin.pinId,label:pin.title,
      group:names[pin.sourceKind],summary:pin.excerptMd,posX:pin.posX,posY:pin.posY,
      ...(pin.sourceKind==="entity" && {entityId:pin.sourceRef})});
    return [...merged.values()];
  },[node.nodes,saved]);
  const lenses=[...new Set([...all,...node.edges].flatMap(v=>v.lens?[v.lens]:[]))];
  const vertices=useMemo(()=>all.filter(n=>(!lens || !n.lens || lens===n.lens) &&
    [n.label,n.summary,n.group].join(" ").toLowerCase().includes(query.toLowerCase())),[all,lens,query]);
  const byKey=new Map(vertices.map(v=>[v.id,v]));
  const links=useMemo(()=>{
    const ids=new Set(vertices.map(v=>v.id));
    return node.edges.filter(e=>ids.has(e.from) && ids.has(e.to) && (!lens || !e.lens || e.lens===lens));
  },[node.edges,vertices,lens]);
  const auto=useMemo(()=>drawing(node.mode,vertices,links,focus),[node.mode,vertices,links,focus]);
  useLayoutEffect(()=>{
    const el=scroller.current;
    if (!canvas || !el || node.mode==="caseboard") return;
    const root=auto.values().next().value;
    if (root) el.scrollTo(root.x*scale+gap/2-el.clientWidth/2,root.y*scale+step/2-el.clientHeight/2);
  },[canvas,auto,node.mode]);
  const at=(id:string)=>active?.id===id?active.point:Object.hasOwn(local,id)?local[id]:auto.get(id)!;
  const coords=vertices.map(v=>at(v.id));
  const width=Math.max(0,...coords.map(p=>p.x))*scale+gap+36;
  const height=Math.max(0,...coords.map(p=>p.y))*scale+step+36;
  const centreOf=(id:string)=>({x:at(id).x*scale+gap/2,y:at(id).y*scale+step/2});
  const current=byKey.get(selected),pin=saved.get(selected);
  const groups=new Map<string,Vertex[]>();
  for (const v of vertices) {
    const key=v.group ?? "Connections";
    if (!groups.has(key)) groups.set(key,[]);
    groups.get(key)!.push(v);
  }
  const busy=action.busy;
  function save(data:CaseboardSource & {pinId?:string;posX?:number;posY?:number},remove=false) {
    if (!writable || !client) return;
    void action.run(async()=>{
      const body={realityId,expectedHeadSeq:pins.data?.asOfStateSeq ?? cut};
      const result=await client.write<{headSeq:number}>(remove?path+"/"+encodeURIComponent(data.pinId!):path,
        remove?body:{...body,...data},undefined,remove?"DELETE":"POST");
      refresh(result.headSeq);
      if (remove) select("");
      if (editing) {name("");write("");edit(false);search("");pages.reset();}
      await host.refresh?.();
    });
  }
  function move(id:string,point:Point) {
    const prior=saved.get(id);
    if (prior) {
      const {pinId,sourceKind,sourceRef,title,boardId}=prior;
      save({pinId,sourceKind,sourceRef,title,boardId,posX:point.x,posY:point.y});
    } else layout(old=>({...old,[id]:point}));
  }
  function go(id:string) {
    select(id);
    const {x,y}=centreOf(id),el=scroller.current;
    if (el) el.scrollTo(x-el.clientWidth/2,y-el.clientHeight/2);
  }
  return <section class="ws-spatial stack">
    <div class="row">
      <input type="search" value={query} placeholder={board?"Find evidence":"Find a connection"} aria-label="Search graph"
        onInput={e=>{search(e.currentTarget.value);pages.reset();}}/>
      {!!lenses.length && <label>Perspective<select value={lens} onChange={e=>filter(e.currentTarget.value)}>
        <option value="">All known</option>{lenses.map(l=><option>{l}</option>)}</select></label>}
      <button aria-pressed={!canvas} onClick={()=>display(false)}>List / Group</button>
      <button aria-pressed={canvas} onClick={()=>display(true)}>Canvas</button>
      {writable && <button disabled={busy} onClick={()=>edit(true)}>Add clue</button>}
    </div>
    <ToolbarActions actions={node.actions ?? []}/>
    {action.error && <p role="alert">{explain(action.error)}</p>}
    {busy && <output>Saving to Caseboard…</output>}
    {board && client && !pins.data && <ReadStatus {...pins} label="Caseboard pins"/>}
    {!vertices.length && (!board || !client || pins.data) && <p>{query?"No matches. Try another search.":"No visible connections yet."}</p>}
    {!!vertices.length && (canvas ? <>
      <div class="row">
        <button onClick={()=>zoom(Math.max(.6,scale-.2))} aria-label="Zoom out">−</button>
        <button onClick={()=>{zoom(1);centre("");layout({});scroller.current?.scrollTo(0,0);}}>Reset view</button>
        <button onClick={()=>zoom(Math.min(3,scale+.2))} aria-label="Zoom in">+</button>
        <label>Find on canvas<select value={current?.id ?? ""} onChange={e=>go(e.currentTarget.value)}>
          <option value="" disabled>Choose</option>{vertices.map(v=><option value={v.id}>{v.label}</option>)}
        </select></label>
      </div>
      <div ref={scroller} class="ws-web" data-mode={node.mode}>
        <div style={{width,height,position:"relative"}}>
          <svg width={width} height={height} aria-label="Connections">
            {links.map(e=>{
              const a=centreOf(e.from),b=centreOf(e.to),hot=e.from===selected || e.to===selected;
              const stroke=e.kind==="contradicts" || e.polarity==="negative"?"var(--tone-neg)":
                e.kind==="supports" || e.polarity==="positive"?"var(--tone-pos)":"var(--fg-muted)";
              const x=(a.x+b.x)/2,y=(a.y+b.y)/2;
              return <g><title>{linkText(e)}</title>
                <path d={"M"+a.x+" "+a.y+" L"+b.x+" "+b.y} stroke={stroke}
                  strokeDasharray={e.kind==="suspect"?"5 4":e.polarity==="negative"?"10 4":undefined}
                  strokeWidth={(hot?3:1.5)+Math.min(4,Math.abs(e.tension ?? 0)*2)}/>
                <path transform={"translate("+x+" "+y+") rotate("+Math.atan2(b.y-a.y,b.x-a.x)*180/Math.PI+")"}
                  d="M-7 -6 L6 0 L-7 6Z" fill={stroke}/>
                {(hot || board) && <text x={x} y={y-9} textAnchor="middle">{e.label ?? e.kind}</text>}
              </g>;
            })}
          </svg>
          {vertices.map((v,index)=>{
            const pos=centreOf(v.id),free=!busy && (node.mode==="network" || writable && saved.has(v.id));
            const selected=current ? current.id===v.id : index===0;
            return <button class="ws-vertex" key={v.id} aria-pressed={current?.id===v.id} data-drag={free}
              ref={el=>{if (el) buttons.current.set(v.id,el);else buttons.current.delete(v.id);}}
              tabIndex={selected ? 0 : -1} onKeyDown={event=>{
                const count=vertices.length;
                const next=event.key==="Home" ? 0 : event.key==="End" ? count-1 :
                  event.key==="ArrowLeft" || event.key==="ArrowUp" ? (index+count-1)%count :
                  event.key==="ArrowRight" || event.key==="ArrowDown" ? (index+1)%count : undefined;
                if (next===undefined) return;
                event.preventDefault();
                const id=vertices[next].id;
                go(id);
                buttons.current.get(id)?.focus({preventScroll:true});
              }}
              title={v.label} style={{left:pos.x,top:pos.y,width:Math.max(92,Math.min(160,scale*158))}}
              onClick={()=>select(v.id)}
              onPointerDown={e=>{
                if (!free || e.button!==0) return;
                e.currentTarget.setPointerCapture(e.pointerId);
                dragStart.current={id:v.id,pointer:e.pointerId,left:e.clientX,top:e.clientY,start:at(v.id)};
              }} onPointerMove={e=>{
                const d=dragStart.current;
                if (!d || d.pointer!==e.pointerId) return;
                if (Math.hypot(e.clientX-d.left,e.clientY-d.top)<6) return;
                d.point={x:Math.max(0,d.start.x+(e.clientX-d.left)/scale),y:Math.max(0,d.start.y+(e.clientY-d.top)/scale)};
                drag({id:d.id,point:d.point});
              }} onPointerCancel={()=>{dragStart.current=undefined;drag(undefined);}}
              onPointerUp={e=>{
                const d=dragStart.current;
                if (d?.pointer!==e.pointerId) return;
                dragStart.current=undefined;drag(undefined);
                if (d.point) move(d.id,d.point);
              }}><span>{v.label}</span></button>;
          })}
        </div>
      </div>
    </>:<div class="ws-grid">{[...groups].map(([group,rows])=><section class="ws-panel stack">
      <h4>{group}</h4>{rows.map(v=><button key={v.id} aria-pressed={selected===v.id} onClick={()=>select(v.id)}>{v.label}</button>)}
    </section>)}</div>)}
    {current && <aside class="ws-panel stack">
      <h4>{current.label}</h4>{current.summary && <p>{current.summary}</p>}
      <div class="row">
        {node.mode==="network" && <button onClick={()=>{centre(current.id);layout({});}}>Centre network here</button>}
        {current.entityId && <button onClick={()=>host.openEntity(current.entityId!)}>Inspect</button>}
        {writable && pin && <>
          {([[0,-1,"↑"],[-1,0,"←"],[1,0,"→"],[0,1,"↓"]] as const).map(([dx,dy,label])=>
            <button aria-label={"Move "+label} disabled={busy} onClick={()=>move(current.id,{
              x:Math.max(0,at(current.id).x+dx*gap),y:Math.max(0,at(current.id).y+dy*step)})}>{label}</button>)}
          <button disabled={busy} onClick={()=>{if (confirm("Remove this pin from the board?")) save(pin,true);}}>Remove pin</button>
        </>}
      </div>
      {links.filter(e=>e.from===selected || e.to===selected).map(e=>{
        const out=e.from===selected,id=out?e.to:e.from;
        return <button onClick={()=>go(id)}>{out?"→":"←"} {linkText(e)} · {byKey.get(id)?.label}</button>;
      })}
    </aside>}
    {board && <PageButtons {...pages} next={pins.data?.nextCursor ?? null}/>}
    {editing && <Dialog drawer title="Add clue" busy={busy} close={()=>edit(false)}>
      <form class="stack" onSubmit={e=>{e.preventDefault();save({sourceKind:"manual",sourceRef:clueRef(),
        boardId:node.boardId,title:title.trim(),excerptMd:note});}}>
        <label>Title<input required maxLength={512} value={title} onInput={e=>name(e.currentTarget.value)}/></label>
        <label>Details<textarea rows={5} value={note} onInput={e=>write(e.currentTarget.value)}/></label>
        {action.error && <p role="alert">{explain(action.error)}</p>}
        <button disabled={busy || !title.trim()}>{busy?"Pinning…":"Pin to Caseboard"}</button>
      </form>
    </Dialog>}
  </section>;
}
