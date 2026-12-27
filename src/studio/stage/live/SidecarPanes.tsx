// UX §6.7 and API §§3.5, 6.5. Only the selected surface fetches bodies.
// The seven named windows retain independent follow/pin and page state.
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { ReadStatus } from "../../workshop/state";
import type { Chronicle } from "../client";
import { enc, query } from "../client";
import { human, title, useList, useStage, useStageRead } from "../state";
import { FloorPlanMapEditor } from "../FloorPlanMapEditor";
import { ForensicReport } from "../ForensicsAndActors";
import { Campfire } from "./Campfire";
import { OffscreenSettlingPane } from "./OffscreenSettlingPane";
import { Horizon } from "../PromiseLedger";
import type { HorizonTier } from "../../../kernel/types";
import { Outline, type OutlineEditor } from "./Outline";
import { ContextWindows, displaySlice, PagedText, useRevisionChoice, type Slice } from "./WindowReader";
import { laneHeld, nameOf, prose, retain, seatName, useRetained, type Desk, type Focus } from "./board";

export const windows={
  outline:"BeatOutline",reply:"ReplyDraft","author-notebook":"Author Notebook","gm-table":"GM Table",
  "stage-director-tables":"Stage Director Tables","clerk-desk":"Clerk Desk",plot:"Plot",
};
export const panes={...windows,inspector:"Agent Inspector",context:"Context Windows",campfire:"Campfire",
  spatial:"Spatial Tabletop",promises:"Pending world details",effects:"Blueprint & Wiki Effects"};
export type Pane=keyof typeof panes;
export const paneNames=Object.keys(panes) as Pane[];
export const windowNames=Object.keys(windows) as (keyof typeof windows)[];
export type PanelProps={desk:Desk;editor:OutlineEditor;chronicle?:Chronicle;focus?:Focus;select(focus:Focus):void;
  pane:Pane;open(pane:Pane):void;wide?:boolean;expand?():void;close():void};

// Compare complete short revisions at line boundaries, in linear time.
// For longer documents page both revisions independently, never concatenate.
function Difference({route,takeId,before,revision}:{route:string;takeId?:string;before:number;revision:number}) {
  const earlier=useStageRead<Slice>(query(route,{takeId,revision:before,byteOffset:0}),undefined,0,true);
  const latest=useStageRead<Slice>(query(route,{takeId,revision,byteOffset:0}),undefined,0,true);
  if (!earlier.data) return <ReadStatus label="Earlier version" {...earlier}/>;
  if (!latest.data) return <ReadStatus label="Current version" {...latest}/>;
  if (earlier.data.nextByteOffset!=null || latest.data.nextByteOffset!=null) return <>
    <p>Compare one page at a time.</p>
    <PagedText {...{route,takeId}} revision={before} initial={earlier.data}/>
  </>;
  const a=prose(displaySlice(earlier.data)).split("\n"),b=prose(displaySlice(latest.data)).split("\n");
  let start=0,end=0;
  while (start<a.length && a[start]===b[start]) start++;
  while (end<a.length-start && end<b.length-start && a.at(-1-end)===b.at(-1-end)) end++;
  if (start===a.length && start===b.length) return <p>No text changed.</p>;
  return <div class="live-diff stack">
    {a.length>start+end && <del>{a.slice(start,a.length-end).join("\n")}</del>}
    {b.length>start+end && <ins>{b.slice(start,b.length-end).join("\n")}</ins>}
  </div>;
}

function Versioned({desk,editor,chronicle,windowId}:{desk:Desk;editor:OutlineEditor;chronicle?:Chronicle;windowId:keyof typeof windows}) {
  const {view,memory}=desk;
  const pane=view.panes.find(p=>p.windowId===windowId);
  const latest=pane?.revision ?? 0;
  const takeId=windowId==="reply" || windowId==="outline" ? view.runEnvelope?.takeId ?? chronicle?.items[0]?.activeTakeId : undefined;
  const key=memory+"revision:"+JSON.stringify([windowId,takeId]);
  const {revision,controls,pin,pinned}=useRevisionChoice(key,latest);
  const route="live/panes/"+enc(windowId);
  const [prior,set]=useRetained<{current:number;previous?:number}>(key+":previous",{current:latest});
  const [compare,toggle]=useState(false);
  useLayoutEffect(()=>{
    if (latest && latest!==prior.current) set({current:latest,previous:prior.current || undefined});
  },[key,latest,prior.current]);
  const old=prior.previous && prior.previous<revision ? prior.previous : revision-1;
  const [version,choose]=useState("");
  const history=windowId==="reply" || windowId==="outline";
  const before=+version>0 && +version<revision ? +version : old;
  return <section class="stack">
    <div class="row"><h3>{windows[windowId]}</h3>{revision>0 && <span class="pill">v{revision}</span>}</div>
    {windowId==="outline" && <Outline desk={desk} editor={editor} scene={chronicle?.scene} pinned={pinned && latest!==revision}/>}
    {revision>0 || !history && pane?.revision!=null ? <>
      {controls}
      {history && revision>1 && <div class="row">
        <input type="number" aria-label="Earlier revision" value={version} min={1} max={revision-1} placeholder={"v"+old}
          onInput={e=>choose(e.currentTarget.value)}/>
        <button disabled={!!version && (!Number.isInteger(+version) || +version<1 || +version>=revision)}
          onClick={()=>{pin(before);choose("");toggle(false);}}>Read v{before}</button>
        <button aria-pressed={compare} onClick={()=>toggle(!compare)}>Compare v{before} → v{revision}</button>
      </div>}
      {history && revision>1 && (compare || !pinned && !!prior.previous) &&
        <details class="live-before" open={compare}>
          <summary>Changes · v{before} → v{revision}</summary>
          {compare ? <Difference key={before} {...{route,takeId,before,revision}}/> :
            <button onClick={()=>toggle(true)}>Load previous version</button>}
        </details>}
      {compare && <strong>After · v{revision}</strong>}
      <PagedText key={key+revision} {...{route,takeId,revision}}/>
    </> : <p>{view.runEnvelope ? "Waiting for the first version." : "No version has been published yet."}</p>}
  </section>;
}

function Inspector({desk,focus,select,open}:PanelProps) {
  const {view}=desk;
  const [pin,fix]=useRetained<string|undefined>(desk.memory+"inspector",undefined);
  const {go}=useStage();
  const lane=view.lanes.find(l=>l.laneId===focus?.id);
  const id=pin ?? (focus?.kind==="seat" ? focus.id : lane?.seatIds[0] ?? view.seats[0]?.seatId);
  const seat=view.seats.find(s=>s.seatId===id);
  function name(key:string) {
    const actor=key.replace(/^actor:/,"");
    const lane=view.lanes.find(l=>key==="room:lane-"+l.laneId);
    return lane ? human(lane.label) : nameOf(view,actor);
  }
  const node="actor:"+id;
  return <div class="stack">
    <h3>Agent Inspector</h3>
    <div class="row">
      <select aria-label="Inspect seat" value={id ?? ""} onChange={e=>{
        const id=e.currentTarget.value;
        select({kind:"seat",id});
        if (pin) fix(id);
      }}>
        {!seat && <option value={id ?? ""}>Select a participant</option>}
        {view.seats.map(s=><option value={s.seatId}>{seatName(s)} · {title(s.status)}</option>)}
      </select>
      <button aria-pressed={!!pin} disabled={!seat && !pin} onClick={()=>fix(pin ? undefined : id)}>{pin ? "Follow selection" : "Pin seat"}</button>
    </div>
    {seat ? <>
      <h4>{seatName(seat)} · {title(seat.status)}</h4>
      <p>{human(seat.connectionName,"Default connection")} · {human(seat.modelId,"Model unreported")} · {human(seat.effort,"Default effort")}</p>
      {seat.currentToolLabel && <p>Working on {human(seat.currentToolLabel,"a tool call")}</p>}
      {view.holds.actorHeldIds.includes(seat.seatId) && <strong>Seat held for this run</strong>}
      {laneHeld(view,seat.laneId) && <strong>Lane held for this run</strong>}
      {view.holds.sessionHeld && <strong>Whole run held</strong>}
      {view.holds.standingPausedActorIds.includes(seat.seatId) && <strong>Standing seat paused</strong>}
      <h4>Model context</h4>
      {seat.zoneTokens ? seat.zoneTokens.map((n,i)=><div class="row">
        <span>{["Static","Session","Scene","Current turn"][i]} · {n.toLocaleString()} tokens</span>
        <progress value={n} max={Math.max(1,seat.zoneTokens!.reduce((a,b)=>a+b,0))}/>
      </div>) : <p>Token use has not been reported yet.</p>}
      {seat.cacheHitRatio!=null && <small>Cache hit · {Math.round(seat.cacheHitRatio*100)}%</small>}
      <h4>Lane & company</h4>
      {view.lanes.filter(l=>l.seatIds.includes(seat.seatId)).map(l=><div class="row">
        <strong>{human(l.label,"Lane")}</strong>
        {view.seats.filter(s=>s.seatId!==id && l.seatIds.includes(s.seatId)).map(peer=>
          <button onClick={()=>{select({kind:"seat",id:peer.seatId});if (pin) fix(peer.seatId);}}>{seatName(peer)}</button>)}
      </div>)}
      <h4>Waits & dependencies</h4>
      {!view.waitEdges.some(e=>e.fromNodeId===node || e.toNodeIds.includes(node)) && <p>No current waits.</p>}
      {view.waitEdges.map(e=>(e.fromNodeId===node || e.toNodeIds.includes(node)) &&
        <p>{name(e.fromNodeId)} → {e.toNodeIds.map(name).join(", ")}</p>)}
      <div class="row"><button onClick={()=>open("context")}>Context Windows</button>
        <button onClick={()=>go("actors",seat.seatId)}>Standing Session</button></div>
    </> : <p>{pin ? "This pinned seat has left the run." : "No active participants."}</p>}
  </div>;
}

type PromiseRow={promiseId:string;realityId:string;turnSeq:number;beatIndex:number;wave:number;status:string;publicTitle:string;
  horizonTier:HorizonTier;dueClockMs?:number;
  dependsOnIds:string[];landedOtherwise?:{source:string;receiptId?:string;witnesses?:string[]}};
function Promises({desk}:{desk:Desk}) {
  const {go}=useStage();
  const [status,set]=useState(""),[filter,turn]=useState("");
  const {stage,pendingWorldDetailsCount,settlingTurnSeq}=desk.view.settlement;
  const list=useList<PromiseRow>("promises",{limit:25,status,turnSeq:filter || undefined},filter ? 180 : 0);
  const statusLabel=(s:string)=>s==="promised" ? "Pending" : title(s);
  return <div class="stack">
    <h3>Pending world details ({pendingWorldDetailsCount})</h3>
    {stage!=="idle" && <p>{title(stage)} · Turn #{settlingTurnSeq}</p>}
    <button onClick={()=>go("gm","promises")}>Promise Ledger ↗</button>
    <OffscreenSettlingPane desk={desk}/>
    <h4>Promise history</h4>
    <div class="row">
      <select aria-label="Pending world details status" value={status} onChange={e=>{set(e.currentTarget.value);list.reset();}}>
        <option value="">All statuses</option>
        {["promised","claimed","settled","landed_otherwise","superseded","dropped"].map(s=><option value={s}>{statusLabel(s)}</option>)}
      </select>
      <input aria-label="Turn number" type="number" min={1} value={filter} placeholder="Turn" onInput={e=>{
        turn(e.currentTarget.value);list.reset();
      }}/>
    </div>
    {!list.data ? <ReadStatus label="Pending world details" {...list}/> : <>
      {!list.data.items.length && <p>No pending world details match this view.</p>}
      {list.data.items.map(p=><article class="st-panel stack" key={p.promiseId}>
        <small>Turn #{p.turnSeq} · Beat {p.beatIndex+1} · Wave {p.wave}</small>
        <button onClick={()=>go("gm","promise/"+p.promiseId+"/"+p.realityId)}>{human(p.publicTitle,"World update")} ↗</button>
        <div class="row"><Horizon entry={p}/>{statusLabel(p.status)}</div>
        {p.dependsOnIds.map(id=>{
          const prior=list.data!.items.find(other=>other.promiseId===id);
          return <p>↳ Depends on {prior ? human(prior.publicTitle,"another update")+" · "+statusLabel(prior.status) : "an update outside this page"}</p>;
        })}
        {p.status==="landed_otherwise" && <>
          <p>{human(p.landedOtherwise?.source,"The final result differs from the planned update.")}</p>
          <button onClick={()=>go("gm")}>Review in GM Desk & Triage</button>
        </>}
        {p.turnSeq>0 && <button onClick={()=>go("turns",String(p.turnSeq))}>Inspect turn</button>}
      </article>)}
      {list.pagination}
    </>}
  </div>;
}

export function SidecarPanes(props:PanelProps) {
  const {desk,chronicle,pane,open,expand,wide,close}=props;
  const {go}=useStage();
  const turn=chronicle?.items[0];
  const port=useRef<HTMLDivElement>(null);
  const key=desk.memory+"panel:"+pane;
  const [scroll]=useRetained(key,0);
  useLayoutEffect(()=>{
    const element=port.current!;
    const observer=new ResizeObserver(()=>{
      if (element.scrollTop<scroll && element.scrollHeight>element.clientHeight) element.scrollTop=scroll;
      if (element.scrollTop>=scroll) observer.disconnect();
    });
    if (element.firstElementChild) observer.observe(element.firstElementChild);
    element.scrollTop=scroll;
    return ()=>observer.disconnect();
  },[key]);
  return <aside class="live-side stack">
    <div class="row live-side-tools">
      <select aria-label="Sidecar pane" value={pane} onChange={e=>open(e.currentTarget.value as Pane)}>
        {paneNames.map((id,i)=>{
          const rev=desk.view.panes.find(p=>p.windowId===id)?.revision;
          return <option value={id}>{i<9 ? (i+1)+" · " : ""}{panes[id]}{rev ? " v"+rev : ""}</option>;
        })}
      </select>
      {expand && <button onClick={expand}>{wide ? "Split view" : "Expand"}</button>}
      {expand && <button onClick={close}>Hide</button>}
    </div>
    <div class="live-side-body" ref={port} tabIndex={0} onScroll={e=>retain(key,e.currentTarget.scrollTop)}>
      <div class="stack" key={pane}>
        {Object.hasOwn(windows,pane) && <Versioned desk={desk} editor={props.editor} chronicle={chronicle} windowId={pane as keyof typeof windows}/>}
        {pane==="inspector" && <Inspector {...props}/>}
        {pane==="context" && <ContextWindows desk={desk}/>}
        {pane==="campfire" && <Campfire desk={desk}/>}
        {pane==="promises" && <Promises desk={desk}/>}
        {pane==="spatial" && <><button onClick={()=>go("map")}>Open Atlas & Maps</button><FloorPlanMapEditor/></>}
        {pane==="effects" && <>
          <h3>Blueprint & Wiki Effects</h3>
          {turn ? <ForensicReport seq={turn.turnSeq} turn={turn}/> : <p>No released turn yet.</p>}
        </>}
      </div>
    </div>
  </aside>;
}
