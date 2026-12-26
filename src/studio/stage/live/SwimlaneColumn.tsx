// UX §6.7 S-CDO-1 and API §12.1. The store counts new calls by source
// sequence. A component only owns its viewport and the row it is reading.
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { EventRows } from "../../play/LiveTurnSheet";
import type { LiveSeat } from "../../live-store";
import type { CampfireScene } from "../client";
import { human, title } from "../state";
import { ended, laneHeld, prose, recall, retain, seatName, type Board, type Desk, type Focus, type Lane } from "./board";

type Column={name:string;lanes:Lane[]};
type Group=[string,string[]];
const starter:Group[]=[
  ["Author & Plot",["author","gm","story","stage-director"]],
  ["Cast & Scenes",["reply","cast","world"]],
];
const expanded:Group[]=[
  ["Planning & Plot",["author","story"]],["Direction & GM",["gm","stage-director"]],
  ["Cast",["cast"]],["Reply & Editing",["reply"]],["Post-Release",["world"]],
];
function working(s:LiveSeat) {return s.status!=="idle" && !ended(s);}
export function columnGroups(view:Board,onlyRun:boolean):Column[] {
  const active=(lane:Lane)=>view.seats.some(s=>lane.seatIds.includes(s.seatId) && working(s)) ||
    lane.laneId==="world" && view.settlement.stage!=="idle" ||
    lane.laneId==="stage-director" && view.settlement.stage==="castlife";
  const open=expanded.filter(([,ids])=>view.lanes.some(l=>ids.includes(l.laneId) && active(l)));
  const groups=open.length>2 ? expanded : starter;
  const columns=groups.map(([name,ids])=>({name,lanes:ids.flatMap(id=>view.lanes.filter(l=>l.laneId===id))}));
  for (const lane of view.lanes) if (!groups.some(([,ids])=>ids.includes(lane.laneId)))
    columns.push({name:human(lane.label,"Additional lane"),lanes:[lane]});
  return onlyRun ? columns.map(c=>({...c,lanes:c.lanes.filter(active)})).filter(c=>c.lanes.length) : columns;
}
export function held(view:Board,focus?:Focus) {
  return focus?.kind==="seat" ? view.holds.actorHeldIds.includes(focus.id) :
    focus ? laneHeld(view,focus.id) : view.holds.sessionHeld;
}
export function seatOf(view:Board,focus?:Focus) {
  return focus?.kind==="seat" ? view.seats.find(s=>s.seatId===focus.id) : undefined;
}
export function laneOf(view:Board,focus?:Focus) {
  return view.lanes.find(l=>l.laneId===(focus?.kind==="lane" ? focus.id : seatOf(view,focus)?.laneId));
}

type Row={key:string;text:string};
type Streams=Map<string,Row[]>;
export function rowsBySource(store:Desk["store"]):Streams {
  const streams:Streams=new Map();
  for (const [key,text] of store.streams) {
    const [id]=JSON.parse(key) as [string,string];
    if (!streams.has(id)) streams.set(id,[]);
    streams.get(id)!.push({key,text});
  }
  return streams;
}
export type ColumnProps={desk:Desk;typed?:Map<string,readonly import("../../live-store/watermark").ActorRow[]>;column:Column;columnTake?:string;scene?:CampfireScene;focus?:Focus;
  select(focus:Focus):void;inspect(focus:Focus):void;follow:number;sourceIds:Map<string,string>;streams:Streams};
type Anchor={item:string|null;offset:number;top:number};
function Seat({seat,props}:{seat:LiveSeat;props:ColumnProps}) {
  const {desk:{view},focus,select,inspect,streams,sourceIds,scene}=props;
  const id=seat.seatId;
  const active=focus?.kind==="seat" && focus.id===id;
  const detail=scene?.activeTurn?.seats.find(s=>s.seatId===id);
  const [collapsed,toggle]=useState(false);
  const rows=streams.get(sourceIds.get(id) ?? id) ?? streams.get(id);
  const typed=props.typed ? props.typed.get(id) ?? [] : props.desk.store.actorEvents.rows(seat);
  const address={kind:"seat" as const,id};
  const visible=active ? !collapsed : working(seat) || !!rows?.length || !!typed.length;
  const author=seatName(seat);
  return <article class="live-seat" data-anchor={id} data-selected={active}>
    <div class="row">
      <button class="live-seat-name" aria-pressed={active} aria-expanded={visible}
        onClick={()=>{select(address);toggle(active && !collapsed);}}>{author} · {title(seat.status)}</button>
      <button class="ghost" aria-label={"Inspect "+author} onClick={()=>inspect(address)}>Inspect</button>
    </div>
    {visible && <div class="stack">
      <small>{human(seat.connectionName,"Default connection")} · {human(seat.modelId,"Model pending")}
        {seat.effort && " · "+human(seat.effort,"Default effort")}</small>
      {held(view,address) && <strong>Seat held · this run</strong>}
      {view.holds.standingPausedActorIds.includes(id) && <strong>Standing pause · across turns</strong>}
      {seat.currentToolLabel && <span class="pill">{human(seat.currentToolLabel,"Tool in progress")}</span>}
      {detail?.errorSummary && <p data-tone="warn">{human(detail.errorSummary,"Call interrupted")}</p>}
      {typed.length ? <div class="turn-events"><EventRows rows={typed} board={view}/></div> : rows?.length ? rows.map((r,i)=><div class="live-stream" data-anchor={r.key} key={r.key}>
        <small>Call {i+1}</small><p>{prose(r.text)}</p>
      </div>) : null}
    </div>}
  </article>;
}
export function SwimlaneColumn(props:ColumnProps) {
  const {desk:{store,view,memory},sourceIds,column,select,focus,follow}=props;
  const ids=[...new Set(column.lanes.flatMap(l=>[l.laneId,...l.seatIds.flatMap(id=>[id,sourceIds.get(id) ?? id])]))];
  const key=memory+"column:"+JSON.stringify([props.columnTake,column.name]);
  const port=useRef<HTMLDivElement>(null);
  const [initial]=useState(()=>recall<Anchor|undefined>(key,undefined));
  const saved=useRef(initial);
  const last=useRef(follow);
  const [lost,missing]=useState(false);
  const prior=ids.map(id=>store.columnFollow.get(id));
  const frozen=prior.some(state=>state?.followMode==="user_frozen");
  const unread=prior.reduce((n,state)=>n+(state?.unreadCount ?? 0),0);
  function mark(anchor?:Anchor) {
    if (saved.current!==anchor) retain(key,anchor);
    saved.current=anchor;
    for (const id of ids) {
      const column=store.columnFollow.get(id);
      if (anchor) {
        if (column?.followMode!=="user_frozen" || column.anchorItemId!==anchor.item) store.setColumnFrozen(id,anchor.item);
      } else if (column?.followMode==="user_frozen") store.returnColumnLive(id);
    }
  }
  function jump() {
    mark();
    missing(false);
    port.current!.scrollTop=port.current!.scrollHeight;
  }
  function anchor() {
    const el=port.current!;
    const top=el.getBoundingClientRect().top;
    let first:HTMLElement|undefined;
    for (const child of el.querySelectorAll<HTMLElement>("[data-anchor]")) {
      if (child.getBoundingClientRect().top>top+4 && first) break;
      if (child.getBoundingClientRect().bottom>top) first=child;
    }
    return {item:first?.dataset.anchor ?? null,offset:first ? first.getBoundingClientRect().top-top : 0,top:el.scrollTop};
  }
  function scroll() {
    const el=port.current!;
    if (el.scrollHeight-el.clientHeight-el.scrollTop<4) {
      if (el.scrollTop && saved.current && !lost) mark();
    } else if (!lost || !saved.current) mark(anchor());
  }
  useLayoutEffect(()=>{
    const el=port.current!;
    const savedRow=saved.current;
    if (last.current!==follow) {
      last.current=follow;
      jump();
    } else if (savedRow) {
      mark(savedRow);
      const row=Array.from(el.querySelectorAll<HTMLElement>("[data-anchor]")).find(r=>r.dataset.anchor===savedRow.item);
      missing(!!savedRow.item && !row);
      if (row) el.scrollTop+=row.getBoundingClientRect().top-el.getBoundingClientRect().top-savedRow.offset;
      else el.scrollTop=savedRow.top;
    } else if (frozen) mark(anchor());
    else if (ids.some(id=>props.streams.has(id)) || view.seats.some(s=>ids.includes(s.seatId) && store.actorEvents.rows(s).length)) el.scrollTop=el.scrollHeight;
  },[key,follow,JSON.stringify(ids),store.headEventSeq,props.scene,frozen]);
  useLayoutEffect(()=>{
    const active=port.current?.querySelector<HTMLElement>("[data-selected=true]");
    active?.scrollIntoView({block:"nearest",inline:"nearest"});
  },[focus?.kind,focus?.id]);
  return <section class="live-column" aria-label={column.name}>
    <header class="row">
      <h3>{column.name}</h3>
      {frozen ? <button class="primary" title="Jump to bottom" onClick={jump}>{unread} new ↓ Return Live</button> :
        <button class="ghost" onClick={()=>mark(anchor())}>Freeze</button>}
    </header>
    {lost && <small>Earlier row is outside the live window. Return Live to follow the latest calls.</small>}
    <div class="live-scroll" tabIndex={0} ref={port} onScroll={scroll}>
      {column.lanes.map(l=>{
        const selected=focus?.kind==="lane" && focus.id===l.laneId;
        const seats=l.seatIds.flatMap(id=>view.seats.filter(s=>s.seatId===id));
        return <section key={l.laneId} class="live-lane">
          <button class="live-lane-label" data-selected={selected} data-anchor={"lane:"+l.laneId}
            aria-pressed={selected} onClick={()=>select({kind:"lane",id:l.laneId})}>
            {human(l.label,"Lane")} · {seats.filter(working).length} active{laneHeld(view,l.laneId) && " · Held"}
          </button>
          {seats.length ? seats.map(seat=><Seat key={seat.seatId} {...{seat,props}}/>) : <p>No seats in this lane.</p>}
        </section>;
      })}
      {!column.lanes.length && <p>No active lanes here.</p>}
    </div>
  </section>;
}
