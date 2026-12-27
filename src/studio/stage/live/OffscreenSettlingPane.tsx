// UX §14.2, API §14.2. Only the visible Showrunner sidecar reads these
// details. Follow Live consumes the board's existing /live/events subscription.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import type { ActorFeed, CharacterSettling, EventPage, OffscreenSimulation, SettlingView } from "../../live-store";
import { ActorEvents } from "../../live-store/watermark";
import { EventRows } from "../../play/LiveTurnSheet";
import { Dialog } from "../../components";
import { enc } from "../client";
import { EntityLabel } from "../MindEditors";
import { human, Status, useNarrowScreen, useStage, useStageRead } from "../state";
import { changed, seatName, useCommand, type Desk } from "./board";

const labels={waiting_release:"Waiting for reply release",running:"Running live",settled:"Settled ✓",
  preempted:"Preempted on overlap",stopped:"Stopped",failed:"Needs attention"};
const progress={pending:"Pending",settled:"Settled ✓",failed:"Needs retry"};

function Elapsed({start}:{start:number}) {
  const [now,set]=useState(Date.now());
  useEffect(()=>{
    const update=()=>{if (!document.hidden) set(Date.now());};
    const timer=setInterval(update,1000);
    document.addEventListener("visibilitychange",update);
    return ()=>{clearInterval(timer);document.removeEventListener("visibilitychange",update);};
  },[start]);
  const seconds=Math.floor(Math.max(0,now-start)/1000);
  return <time>{Math.floor(seconds/60)}:{String(seconds%60).padStart(2,"0")}</time>;
}

function FollowLive({desk,row,close}:{desk:Desk;row:OffscreenSimulation;close():void}) {
  const {view,store}=desk;
  const [frozen,pause]=useState(false);
  const port=useRef<HTMLDivElement>(null);
  // The phone board already holds the sheet lease. Keep deltas alive on
  // desktop even after the main turn has left the board.
  const phone=useNarrowScreen("(max-width: 767px)");
  useLayoutEffect(()=>phone ? undefined : store.openLiveSheet(),[store,phone]);
  const source={conversationId:row.conversationId,seatId:"character:"+row.actorIds[0]};
  const rows=store.actorEvents.rows(source);
  // A board opened after release starts at the current event head. Read
  // one preceding page for context, leaving new activity to the live store.
  const [cut]=useState(()=>!rows.length && !view.runEnvelope ? store.headEventSeq : 0);
  const catchup=useStageRead<EventPage>(cut ? "live/events?afterEventSeq="+Math.max(0,cut-200)+"&limit=200" : undefined,
    undefined,0,true);
  const previous=useMemo(()=>{
    const history=new ActorEvents();
    history.append(catchup.data?.actorEvents?.filter(e=>e.eventSeq<=cut && e.conversationId===row.conversationId) ?? []);
    const feed:ActorFeed=history;
    return feed.rows(source);
  },[catchup.data,cut,row.conversationId]);
  useLayoutEffect(()=>{
    if (!frozen && port.current) port.current.scrollTop=port.current.scrollHeight;
  },[frozen,store.revision,rows.length,previous]);
  return <Dialog drawer title={human(row.title,"Off-screen simulation")} close={close}>
    <div class="turn-sheet">
    <div class="turn-meta">
      <strong>{labels[row.status]}</strong>
      {row.status==="running" && row.startedAtMs!=null && <Elapsed start={row.startedAtMs}/>}
      <button aria-pressed={frozen} onClick={()=>pause(!frozen)}>{frozen ? "Return Live" : "Pause scrolling"}</button>
    </div>
    <div class="turn-feed turn-events" role="region" aria-label="Live conversation" tabIndex={0} ref={port}
      onScroll={e=>{
        const el=e.currentTarget;
        if (el.scrollHeight-el.clientHeight-el.scrollTop>4) pause(true);
      }}>
      {(store.actorEvents.gap || catchup.data?.gapDetected) && <small>Earlier activity is outside the live window.</small>}
      {catchup.error!=null && <Status read={catchup} label="Earlier conversation"/>}
      {!!store.error && <button onClick={()=>void store.refresh()}>Reconnect</button>}
      {!rows.length && !previous.length && <p role="status">{row.status==="running" ?
        "Waiting for conversation activity…" : "No conversation activity remains in the live window."}</p>}
      <EventRows rows={previous} board={view}/>
      <EventRows rows={rows} board={view}/>
    </div>
    </div>
  </Dialog>;
}

function Character({desk,row,refresh}:{desk:Desk;row:CharacterSettling;refresh():void}) {
  const {go,readOnly,path,client}=useStage();
  const command=useCommand();
  const [retrying,set]=useState<number>();
  const pending=command.busy || retrying!=null && row.retryCount<retrying;
  async function retry() {
    if (desk.store.snapshot?.veil!=="showrunner" || pending || row.status!=="failed") return changed;
    try {
      const result=await client.write<Pick<CharacterSettling,"actorId"|"retryCount"|"status">>(
        path("live/settling/"+enc(row.actorId)+"/retry"),{});
      if (result.actorId!==row.actorId) return changed;
      set(result.retryCount);
      return progress[result.status];
    } finally {refresh();}
  }
  return <article class="stack st-panel">
    <div class="row">
      <button onClick={()=>go("cast",row.actorId)}>{human(row.displayName,"Character")} · Open Mind →</button>
      <span class="pill">{row.portrayalMode==="ensemble_group" ? "Ensemble" : "Direct"}</span>
    </div>
    <small>Turn #{row.turnSeq} · Beat {row.beatIndex+1}</small>
    <strong role="status" data-tone={row.status==="failed" ? "warn" : row.status==="settled" ? "pos" : undefined}>
      {pending ? "Retrying…" : progress[row.status]}</strong>
    {row.status==="failed" && !pending && <>
      {row.error && <small>{human(row.error,"This character needs another attempt.")}</small>}
      {!readOnly && <button disabled={!!desk.store.error} onClick={()=>void command.run(retry)}>Retry</button>}
    </>}
    {command.note && row.status==="failed" && <small role="status">{command.note}</small>}
  </article>;
}

function Simulation({desk,row,refresh,realityId}:{desk:Desk;row:OffscreenSimulation;refresh():void;realityId:string}) {
  const {go,client,path,readOnly}=useStage();
  const [following,follow]=useState<string>();
  const [stopping,mark]=useState(false);
  const command=useCommand();
  const active=row.status==="waiting_release" || row.status==="running";
  async function stop() {
    if (desk.store.snapshot?.veil!=="showrunner" || !active || stopping) return changed;
    try {
      const result=await client.write<{promiseId:string;status:"stopping"|"stopped"}>(path("live/offscreen/"+enc(row.promiseId)+"/stop"),{});
      if (result.promiseId!==row.promiseId || !["stopping","stopped"].includes(result.status)) return changed;
      mark(true);
    } finally {refresh();}
  }
  return <article class="st-panel stack">
    <button onClick={()=>go("gm","promise/"+row.promiseId+"/"+realityId)}>Promise · {human(row.title,"Open in ledger")} ↗</button>
    <div class="row">{row.actorIds.map(id=>{
      const seat=desk.view.seats.find(s=>s.seatId==="character:"+id);
      return <span class="pill" key={id}><EntityLabel id={id} label={seat && seatName(seat)} realityId={realityId}/></span>;
    })}</div>
    <small>Location · {row.placeId ? <EntityLabel id={row.placeId} realityId={realityId}/> : "Not specified"}</small>
    <div class="row">
      <strong role="status" data-tone={row.status==="settled" ? "pos" : row.status==="failed" ? "warn" : undefined}>
        {active && (command.busy || stopping) ? "Stopping…" : labels[row.status]}</strong>
      {row.status==="running" && row.startedAtMs!=null && <Elapsed start={row.startedAtMs}/>}
    </div>
    <div class="row">
      {row.status==="running" && row.conversationId && <button onClick={()=>follow(row.conversationId)}>Follow Live</button>}
      {active && !readOnly && <button class="danger" disabled={command.busy || stopping || !!desk.store.error}
        onClick={()=>void command.run(stop)}>Stop</button>}
    </div>
    {following && row.conversationId===following && <FollowLive key={following} {...{desk,row}} close={()=>follow(undefined)}/>}
    {command.note && active && <small role="alert">{command.note}</small>}
  </article>;
}

export function OffscreenSettlingPane({desk}:{desk:Desk}) {
  const {veilOpen,focusId,readOnly}=useStage();
  const {store,view}=desk;
  const enabled=veilOpen===true && !readOnly && store.scope.veil==="showrunner";
  const read=useStageRead<SettlingView>(enabled ? "live/settling" : undefined);
  const data=read.data;
  const active=data?.settling || view.settlement.stage!=="idle" ||
    view.characterSettling?.some(s=>s.status==="pending") ||
    view.offscreenSimulations?.some(s=>s.status==="running" || s.status==="waiting_release");
  useEffect(()=>{
    if (!enabled || read.pending || read.error || !active) return;
    const timer=setTimeout(read.refresh,1500);
    return ()=>clearTimeout(timer);
  },[enabled,active,read.pending,read.error,data]);
  useEffect(()=>{
    if (!enabled) return;
    const wake=()=>{if (!document.hidden) read.refresh();};
    document.addEventListener("visibilitychange",wake);
    return ()=>document.removeEventListener("visibilitychange",wake);
  },[enabled]);
  if (!enabled) return null;
  if (!data) return <Status read={read} label="World updates"/>;
  const refresh=()=>{read.refresh();void store.refresh();};
  const characters=(data.characterSettling ?? view.characterSettling ?? [])
    .filter(r=>r.portrayalMode==="ensemble_group" || r.portrayalMode==="direct_authorial");
  const runs=data.offscreenSimulations ?? view.offscreenSimulations ?? [];
  const linked=focusId?.startsWith("offscreen/") ? focusId.slice("offscreen/".length) : undefined;
  const ordered=linked ? runs.toSorted((a,b)=>Number(b.promiseId===linked)-Number(a.promiseId===linked)) : runs;
  const simulations=<section class="stack">
    <h4>Off-Screen Simulations ({runs.length})</h4>
    {linked && !runs.some(r=>r.promiseId===linked) && <small>This promise has no simulation in the live window.</small>}
    {ordered.map(row=><Simulation key={row.promiseId} {...{desk,row,refresh}} realityId={data.realityId}/>)}
  </section>;
  return <>
    {linked && simulations}
    <section class="stack">
      <h4>Character Settling ({characters.length})</h4>
      {characters.map(row=><Character key={JSON.stringify([row.actorId,row.turnSeq,row.beatIndex])} {...{desk,row,refresh}}/>)}
    </section>
    {!linked && simulations}
  </>;
}
