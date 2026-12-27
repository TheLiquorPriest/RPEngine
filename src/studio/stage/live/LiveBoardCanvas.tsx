// UX §§3.5–3.6, 6.7, 11 and API §§3.5, 12.1. The shell owns the
// connection, StageScope observes its one live store, and each lens mounts
// only the readers, commands and draft space it is entitled to use.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import type { CatalogClient } from "rp-harness/client";
import { route, encode } from "../../play/client";
import { LiveTurnSheet } from "../../play/LiveTurnSheet";
import { Dialog } from "../../components";
import { ReadStatus, useRead } from "../../workshop/state";
import { plainProse } from "../../play/thought";
import type { Chronicle } from "../client";
import { human, title, useNarrowScreen, useStage, useStageRead } from "../state";
import { SpoilerSafeSceneView } from "./SpoilerSafeSceneView";
import { useOutline, type OutlineEditor } from "./Outline";
import { decisionTitle, NeedsYouNow } from "./NeedsYouNow";
import { QuickSteerBar, Receipts, type Intent, type QueuedSteer, type Slash } from "./QuickSteerBar";
import { paneNames, panes, SidecarPanes, windowNames, type Pane } from "./SidecarPanes";
import { SwimlaneColumn, columnGroups, held, laneOf, seatOf, rowsBySource } from "./SwimlaneColumn";
import { HotSwapModal } from "./HotSwapModal";
import { StopBlastDialog } from "./StopBlastDialog";
import { changed, clearScope, matches, problem, prose, retain, seatName, target, useCommand, useRetained,
  type Board, type Desk, type Focus, type Store, type Target } from "./board";

const connections={direct_ws:null,relay_fallback:null,offline:"Offline",reconnecting:"Reconnecting…"};
const links=[["map","Atlas & Maps"],["cast","Cast dossiers"],["belongings","Belongings"],
  ["story","Story"],["story","Branches & Modules","branches"],["epistemics","Epistemics"]] as const;

function PhoneSheet({store,sessionId,controls,select,released}:{store:Store;sessionId?:string;
  controls:import("preact").ComponentChildren;select?(id:string):void;released?:number}) {
  const stage=useStage();
  const play=route({...stage,principalKind:"owner",veilOpen:!!stage.veilOpen});
  return <LiveTurnSheet {...{store,sessionId,controls,select,released}} close={()=>location.replace(play)}
    mind={id=>stage.go("cast",id)} jump={seq=>location.replace(play+"?liveBeat="+encode(String(seq)))}/>;
}

export function LiveBoardCanvas() {
  const {live:store,veilOpen,onRequestShowrunner,go,readOnly,principalKind,ownerSessionId}=useStage();
  const mobile=useNarrowScreen("(max-width: 767px)");
  const view=store?.snapshot;
  if (!store || !view || view.veil!==(veilOpen ? "showrunner" : "down")) {
    const signedOut=store?.transportState==="offline" && !store.error;
    return <section class="stack st-panel">
      <h2>{veilOpen ? "Live" : "Live scene · Veil DOWN"}</h2>
      <p role="status">{!store ? "Open Stage through the connected Studio to follow this turn." :
        signedOut ? "The live session ended. Reopen Studio to reconnect." :
        store.error ? "The scene couldn’t reconnect. Your turn may still be running." : "Connecting to the scene…"}</p>
      <div class="row">
        {store && !signedOut ? <button onClick={()=>void store.refresh()}>Refresh scene</button> :
          <button onClick={()=>location.reload()}>Reopen Studio</button>}
        {!veilOpen && onRequestShowrunner && <button onClick={onRequestShowrunner}>Switch to Showrunner</button>}
        {veilOpen && links.map(([route,label,focus])=><button onClick={()=>go(route,focus)}>{label}</button>)}
      </div>
    </section>;
  }
  if (mobile && !readOnly && principalKind==="owner" && view.veil==="down")
    return <PhoneSheet store={store} sessionId={ownerSessionId} controls={<SpoilerSafeSceneView embedded {...{store,view}}/>}/>;
  return <>
    {store.error!=null && <div class="row callout" data-tone="warn" role="alert">
      <p>Showing the last connected view. Verify pending commands before continuing.</p>
      <button onClick={()=>void store.refresh()}>Reconnect</button>
    </div>}
    {view.veil==="down" ? <>
      <SpoilerSafeSceneView {...{store,view}}/>
      <Receipts store={store}/>
    </> : <AuthenticatedBoard {...{store,view}}/>}
  </>;
}

function AuthenticatedBoard({store,view}:{store:Store;view:Board}) {
  const {client,worldId,branchId,connection,ownerSessionId}=useStage();
  const session=useRead(async signal=>{
    if (ownerSessionId) return ownerSessionId;
    const {sessionId}=await client.get<{sessionId:string}>("/auth/session",signal);
    if (!sessionId) throw Error("Sign in to reopen the board.");
    return sessionId;
  },[connection,store,ownerSessionId]);
  const memory="stage:live:"+JSON.stringify([session.data,worldId,branchId,store.scope.veil])+":";
  useLayoutEffect(()=>()=>{
    if (!store.snapshot && session.data) clearScope(memory);
  },[memory,store]);
  const chronicle=useStageRead<Chronicle>("chronicle?limit=1");
  if (!session.data) return <ReadStatus label="Studio session" {...session}/>;
  return <>
    {chronicle.error!=null && <ReadStatus label="Scene history" {...chronicle}/>}
    <Canvas ownerSession={session.data} desk={{store,view,memory,sessionId:chronicle.data?.rphSessionId}} chronicle={chronicle.data}/>
  </>;
}

// The branch and the Assistant can be active together. Reading the shell's
// already attached catalog does not create a worker or open a conversation.
function useSources({sessionId,view,store}:Desk) {
  const {connection,worldId,branchId}=useStage();
  const [catalog,set]=useState<CatalogClient>();
  const [,changed]=useState(0);
  const streaming=!!view.runEnvelope || view.settlement.stage!=="idle";
  // The same take keeps its column anchors and source IDs through release.
  // A board opened during settlement can also start directly from the roster.
  const lastRun=useRef<Board["runEnvelope"]>(null);
  const sourceRun=view.runEnvelope ?? (streaming && lastRun.current?.turnSeq===view.settlement.settlingTurnSeq ? lastRun.current : null);
  useLayoutEffect(()=>{lastRun.current=sourceRun;},[sourceRun]);
  const columnTake=sourceRun?.takeId;
  const columnKey=JSON.stringify([columnTake,sourceRun?.pathEpoch]);
  const actors=useRead(async signal=>{
    if (!connection) throw Error("Studio is disconnected.");
    const current=await connection.opened;
    signal.throwIfAborted();
    set(current);
    const mapped=new Map(view.seats.flatMap(s=>s.conversationId ? [[s.seatId,s.conversationId] as const] : []));
    if (mapped.size===view.seats.length) return mapped;
    const rows=sessionId && streaming ? await current.readActors({id:sessionId}) : [];
    return new Map([...rows.map(a=>[a.id,String(a.conversationId)] as const),...mapped]);
  },[connection,sessionId,streaming,columnKey,JSON.stringify(view.seats.map(s=>[s.seatId,s.conversationId]))]);
  const prior=useRef<{store:Store;sessionId:string;ids:Map<string,string>} | undefined>(undefined);
  useLayoutEffect(()=>{
    if (!streaming || !sessionId) prior.current=undefined;
    else if (actors.data) prior.current={store,sessionId,ids:actors.data};
  },[store,sessionId,streaming,actors.data]);
  const sourceIds=actors.data ?? (view.settlement.stage!=="idle" && prior.current?.store===store &&
    prior.current.sessionId===sessionId ? prior.current.ids : new Map<string,string>());
  useLayoutEffect(()=>catalog?.subscribe(()=>changed(n=>n+1)),[catalog]);
  const snapshot=catalog?.getSnapshot();
  const assistants=snapshot?.sessions.filter(s=>!s.archived && s.kind==="assistant" &&
    (s.scope.scope==="general" || s.scope.worldId===worldId && s.scope.branchId===worldId+":"+branchId) &&
    ["running","starting"].includes(snapshot.workers[s.id]?.status)) ?? [];
  const streams=useMemo(()=>rowsBySource(store),[store,store.headEventSeq,store.streams.size,view.runEnvelope?.takeId]);
  return {actors,assistants,streams,sourceIds,columnTake,columnKey};
}
function Elapsed({since}:{since:number}) {
  const [now,tick]=useState(Date.now());
  useEffect(()=>{
    const timer=setInterval(()=>{if (!document.hidden) tick(Date.now());},1000);
    return ()=>clearInterval(timer);
  },[since]);
  const sec=Math.floor(Math.max(0,now-since)/1000);
  return <span>{Math.floor(sec/60)}m {sec%60}s</span>;
}
function OutlineHold({desk,chronicle,open,editor}:{desk:Desk;chronicle?:Chronicle;open():void;editor:OutlineEditor}) {
  const {readOnly,connection}=useStage();
  const {store,view}=desk;
  const run=view.runEnvelope;
  const command=useCommand();
  const [lockReceipt,record]=useState<number>();
  const locked=!!run && (!!view.obligations?.lockedRevision || !!lockReceipt);
  const seq=run && !locked ? run.turnSeq : Math.max(store.headTurnSeq,run?.turnSeq ?? 0)+1;
  const [armed,mark]=useRetained(desk.memory+"hold:"+seq,false);
  const free=run && (["line","ruling","direct_passthrough"].includes(run.workflowId) ||
    chronicle?.scene?.activeTurn?.provisionalAuthorReview);
  const busy=!!readOnly || command.busy || !!store.error;
  async function toggle() {
    const now=store.snapshot;
    if (now?.veil!=="showrunner" || now.runEnvelope?.takeId!==run?.takeId ||
      now.runEnvelope?.pathEpoch!==run?.pathEpoch || now.runEnvelope?.turnSeq!==run?.turnSeq) return changed;
    const result=await store.toggleOutlineHold(!armed,seq);
    if (result.alreadyLocked) {
      record(result.lockedRevision);
      return "Outline already locked for Turn #"+seq;
    }
    if (result.armed==null) return "Refresh to check whether the hold was set.";
    mark(result.armed);
    return result.armed ? "Hold requested for Turn #"+seq : "Outline hold cleared";
  }
  return <div class="row">
    {locked ? <>
      {!command.note && <small>Outline already locked for Turn #{run.turnSeq}</small>}
      {readOnly || editor.draft ? <button onClick={open}>{readOnly ? "Review outline" : "Review amendment"}</button> :
        <button disabled={busy || editor.busy || !desk.sessionId || !connection || !view.obligations?.lockedRevision}
          onClick={()=>{open();void editor.amend();}}>Amend Outline</button>}
      <button aria-pressed={armed} disabled={busy} onClick={()=>void command.run(toggle)}>
        {armed ? "Clear Next Turn Hold" : "Hold Next Turn"}</button>
    </> : free ? <>
      <button disabled>Hold at Outline</button><small>This workflow has no outline.</small>
    </> : <button aria-pressed={armed} disabled={busy}
      onClick={()=>void command.run(toggle)}>{armed ? "Clear Outline Hold" : "Hold at Outline"}{!run && " · Next turn"}</button>}
    {command.note && <small role="status">{command.note}</small>}
  </div>;
}

type Modal={kind:"stop"|"swap";pin:Target};
type Sheet="side"|"steer"|"answer"|"help"|"controls";
function blocked(e:KeyboardEvent,root:HTMLElement) {
  const typing="input,textarea,select,[contenteditable]:not([contenteditable=false])";
  const active=document.activeElement;
  return e.defaultPrevented || e.repeat || e.altKey || e.metaKey || e.ctrlKey || e.isComposing || e.keyCode===229 ||
    e.shiftKey && !["P","S","G","W","?","@","#"].includes(e.key) || document.hidden || root.closest("[hidden],[inert]") ||
    active?.closest(typing+",.assistant-dock") || e.target instanceof Element && e.target.closest(typing) ||
    active instanceof HTMLElement && active.isContentEditable || !!window.getSelection()?.toString() ||
    document.querySelector("dialog[open],[aria-modal=true],[data-command-panel]") ||
    e.key==="Enter" && active?.closest("button,a,summary,[role=button]");
}
function Help() {
  return <dl class="live-help">
    {[
      ["j / k","Next / previous seat"],["h / l","Previous / next lane"],["g / G","First seat / Return Live"],
      ["Enter · o","Inspect selection"],["1–9","Open a numbered pane"],["0","Hide panes"],
      ["w / W","Next / previous window"],["f","Follow live"],["a","Answer oldest request"],
      ["p / P","Pause or resume selection / run"],["s / S","Stop selection / turn"],
      ["r","Retry interrupted turn"],["m","Model & effort"],["@ / #","Choose seat / window"],
      ["/","Commands"],["/go","Continue the story"],["?","Shortcuts"],
    ].map(([key,action])=><><dt><kbd>{key}</kbd></dt><dd>{action}</dd></>)}
  </dl>;
}
function Scene({desk,chronicle,inspect,open}:{desk:Desk;chronicle?:Chronicle;inspect(focus:Focus):void;open(p:Pane):void}) {
  const {view}=desk;
  const scene=chronicle?.scene;
  const run=view.runEnvelope;
  const active=scene?.activeTurn?.takeId===run?.takeId ? scene?.activeTurn : undefined;
  const beats=active?.completedBeats?.length ? active.completedBeats : chronicle?.items[0]?.beats;
  return <section class="live-scene stack">
    <div class="row">{scene?.onStage.map(p=>{
      const seat=view.seats.find(s=>s.seatId===p.seatId || s.seatId==="character:"+p.actorId);
      return seat ? <button onClick={()=>inspect({kind:"seat",id:seat.seatId})}>{seatName(seat)}</button> :
        <span class="pill">{human(p.displayName,"On stage")}</span>;
    })}</div>
    {run && <div class="row"><strong>Beat {run.beatIndex+1}</strong>
      <button onClick={()=>open("reply")}>ReplyDraft</button><button onClick={()=>open("outline")}>BeatOutline</button></div>}
    {!!run && !active?.completedBeats.length && !!beats?.length && <small>Last released scene</small>}
    {beats?.length ? beats.map(b=><p class="st-prose" key={b.beatIndex}>{plainProse(b.proseLiteral)}</p>) :
      <p>{run ? "The company is preparing this scene…" : "Start a turn in Play to follow the scene here."}</p>}
    <button onClick={()=>open("campfire")}>Campfire · Table & Seats</button>
  </section>;
}

function Canvas({desk,chronicle,ownerSession}:{desk:Desk;chronicle?:Chronicle;ownerSession:string}) {
  const {memory,store,view}=desk;
  const {runEnvelope:run,settlement}=view;
  const stage=useStage();
  const root=useRef<HTMLElement>(null);
  const compact=useNarrowScreen("(max-width: 1199px)");
  const tablet=useNarrowScreen("(max-width: 959px)");
  const phone=useNarrowScreen("(max-width: 767px)") && !stage.readOnly;
  const [sheet,show]=useState<Sheet>();
  const [modal,preview]=useState<Modal>();
  const [focus,select]=useRetained<Focus|undefined>(memory+"focus",undefined);
  const [pane,setPane]=useRetained<Pane>(memory+"pane","outline");
  const [hide,collapse]=useRetained(memory+"collapse",false);
  const [wide,expand]=useRetained(memory+"expand",false);
  const [width,resize]=useRetained(memory+"side-width",34);
  const [intent,steer]=useState<{kind:Intent}>();
  const [follow,snap]=useState(0);
  const [paused,pause]=useState(false);
  const [onlyRun,filter]=useState(false);
  const [operator,operators]=useState(!phone);
  const [tab,switchTo]=useState("");
  const command=useCommand();
  const editor=useOutline(desk);
  const {actors,streams,assistants,sourceIds,columnTake,columnKey}=useSources(desk);
  const [savedRows,saveRows]=useState<{streams:typeof streams;typed:Map<string,readonly import("../../live-store/watermark").ActorRow[]>}>();
  const groups=columnGroups(view,onlyRun && (!!run || settlement.stage!=="idle"));
  const lanes=groups.flatMap(c=>c.lanes);
  const seats=lanes.flatMap(l=>l.seatIds.flatMap(id=>view.seats.filter(s=>s.seatId===id)));
  const queue=store.needsYouNow;
  const rawRecovery=chronicle?.scene?.recovery;
  const fault=rawRecovery && rawRecovery.faultKind!=="stopped" ? rawRecovery : null;
  const current=chronicle?.items[0];
  const picked=focus && target(view,focus);
  const all=target(view);
  const selected=seatOf(view,focus);
  const lane=laneOf(view,focus);
  const shown=groups.find(c=>c.name===tab) ?? groups.find(c=>lane && c.lanes.includes(lane)) ?? groups[0];
  const frozen=!!stage.readOnly || !!store.error;
  const busy=frozen || command.busy || stage.busy;
  const multiple=assistants.length>0 || settlement.stage!=="idle" && settlement.settlingTurnSeq!==run?.turnSeq;
  const label=focus ? selected ? seatName(selected) : lane ? human(lane.label,"Lane") : "Unavailable target" : "No selection";
  const key=JSON.stringify([run?.takeId,run?.pathEpoch]);
  const close=()=>show(undefined);
  function open(p:Pane) {
    setPane(p);
    collapse(false);
    show(tablet ? "side" : undefined);
  }
  function choose(next:Focus) {
    select(next);
    switchTo("");
    operators(true);
    if (!tablet) expand(false);
  }
  function inspect(next?:Focus) {
    if (next) choose(next);
    open("inspector");
  }
  function jump() {
    pause(false);
    saveRows(undefined);
    snap(n=>n+1);
    for (const [id,record] of store.columnFollow) if (record.followMode==="user_frozen") store.returnColumnLive(id);
    for (const column of columnGroups(view,false))
      retain(memory+"column:"+JSON.stringify([columnTake,column.name]),undefined);
  }
  function update() {
    if (paused) jump();
    else {
      const typed=new Map(view.seats.map(s=>[s.seatId,store.actorEvents.rows(s).map(row=>({...row}))]));
      saveRows({streams,typed});pause(true);
    }
  }
  function hold(which?:Focus,action?:"hold"|"resume") {
    const pin=target(view,which);
    if (!pin || !run || busy) return;
    const verb=action ?? (held(view,which) ? "resume" : "hold");
    void command.run(async()=>{
      if (!matches(store,pin)) return changed;
      const scope=pin.scope==="run_all" ? "run_all" : pin.scope==="seat" ? "run_seat" : "run_lane";
      await store.changeHold({scope,targetId:pin.targetId,expectedExecutionRev:pin.expectedExecutionRev,action:verb});
      return pin.label+(verb==="hold" ? " held for this run" : " · Hold released for this scope");
    });
  }
  function confirm(kind:Modal["kind"],pin?:Target) {
    if (!pin || frozen || kind==="swap" && pin.scope!=="seat") return;
    close();
    preview({kind,pin});
  }
  function message(kind:Intent) {
    steer({kind});
    if (tablet) show("steer");
  }
  function invoke(action:Slash) {
    if (action==="help") return show("help");
    if (action==="answer" || action==="go" && queue.length) return show("answer");
    if (busy) return command.report("Controls are unavailable while this view is read-only or waiting for a response.");
    if (action==="retry" || action==="go") {
      if (run) return command.report("A turn is already running.");
      if (action==="retry" && !fault) return command.report("No interrupted turn is ready to retry.");
      if (action==="go" && (!current || !chronicle || fault)) return command.report("Open Play to review this scene first.");
      close();
      const path="turns/"+(action==="retry" ? fault!.turnSeq+"/recover" : current!.turnSeq+"/continue");
      void command.run(async()=>{
        const result=await stage.save(path,action==="retry" ? {action:"retry",artifactId:fault!.artifactId,async:true} :
          {expectedHeadSeq:chronicle!.headSeq,async:true},action==="retry" ? "Retry requested" : "Continuation requested");
        if (result) await store.refresh();
      });
      return;
    }
    if (!picked || !focus) return command.report("Choose an active seat or lane first.");
    if (action==="pause" || action==="resume") hold(focus,action==="pause" ? "hold" : "resume");
    else if (action==="stop") confirm("stop",picked);
    else if (picked.scope==="seat") confirm("swap",picked);
    else command.report("Choose a seat to change its model.");
  }
  function step(kind:Focus["kind"],dir:number) {
    const ids=kind==="lane" ? lanes.map(l=>l.laneId) : seats.map(s=>s.seatId);
    if (!ids.length) return;
    const index=ids.indexOf(kind==="lane" ? lane?.laneId ?? "" : selected?.seatId ?? "");
    choose({kind,id:ids[dir===0 ? 0 : index<0 ? dir===1 ? 0 : ids.length-1 : (index+dir+ids.length)%ids.length]});
  }
  function cycle(dir:number) {
    const i=windowNames.findIndex(name=>name===pane);
    open(windowNames[i<0 ? dir>0 ? 0 : windowNames.length-1 : (i+dir+windowNames.length)%windowNames.length]);
  }
  function toggleSide() {
    if (tablet || hide) open(pane);
    else {expand(false);collapse(true);}
  }
  const keys:Record<string,()=>void>={
    j:()=>step("seat",1),k:()=>step("seat",-1),h:()=>step("lane",-1),l:()=>step("lane",1),
    g:()=>step("seat",0),G:jump,f:jump,Enter:()=>inspect(focus),o:()=>inspect(focus),
    w:()=>cycle(1),W:()=>cycle(-1),"0":toggleSide,a:()=>show("answer"),
    p:()=>{if (focus) hold(focus);},P:()=>hold(),s:()=>confirm("stop",picked),S:()=>confirm("stop",all),
    m:()=>confirm("swap",picked),r:()=>invoke("retry"),"?":()=>show("help"),
    "/":()=>message("/"),"@":()=>message("@"),"#":()=>message("#"),
  };
  useLayoutEffect(()=>{
    function handle(event:KeyboardEvent) {
      if (!root.current || blocked(event,root.current)) return;
      const action=/^[1-9]$/.test(event.key) ? ()=>open(paneNames[Number(event.key)-1]) :
        Object.hasOwn(keys,event.key) ? keys[event.key] : undefined;
      if (!action) return;
      event.preventDefault();
      action();
    }
    document.addEventListener("keydown",handle);
    return ()=>document.removeEventListener("keydown",handle);
  });
  useLayoutEffect(()=>{operators(!phone);},[phone]);
  useLayoutEffect(()=>{if (!tablet && (sheet==="steer" || sheet==="side")) close();},[tablet]);
  useLayoutEffect(()=>{pause(false);saveRows(undefined);filter(false);},[columnKey]);
  useLayoutEffect(()=>{
    if (stage.focusId?.startsWith("offscreen/")) open("promises");
  },[stage.focusId]);

  const pending=useRef(new Map<string,QueuedSteer>()).current;
  const steerProps={desk,focus,intent,invoke,multiple,pending};
  const panelProps={desk,editor,chronicle,pane,focus,select:choose,open,close};
  const metrics=view.seats.flatMap(s=>s.zoneTokens ?? []);
  const spend=queue.find(item=>item.spendSnapshot)?.spendSnapshot;
  const actionButtons=<div class="row live-controls">
    <strong>{label}</strong>
    <button onClick={()=>inspect(focus)}>Inspect</button>
    <button disabled={!picked || busy} onClick={()=>hold(focus)}>{held(view,focus) ? "Resume" : "Pause"} {focus?.kind==="lane" ? "lane" : "seat"}</button>
    <button disabled={!picked || frozen} onClick={keys.s}>Stop selection</button>
    <button disabled={picked?.scope!=="seat" || frozen} onClick={keys.m}>Model</button>
    <button disabled={!fault || !!run || busy} onClick={keys.r}>Retry</button>
    <button disabled={busy || !current || !!run || !!fault} onClick={()=>invoke("go")}>Continue · /go</button>
    <button disabled={busy || !run} onClick={keys.P}>{view.holds.sessionHeld ? "Resume" : "Pause"} run</button>
    {!phone && <><button onClick={jump}>Follow</button>
    <button aria-pressed={paused} onClick={update}>{paused ? "Resume Live Updates" : "Pause Live Updates"}</button></>}
    {!phone && <button onClick={()=>show("help")}>? Shortcuts</button>}
  </div>;
  const navigation=<div class="row live-navigation">
    {!phone && <><button onClick={keys.g}>First seat</button>
    <button onClick={keys.k}>Previous seat</button><button onClick={keys.j}>Next seat</button>
    <button onClick={keys.h}>Previous lane</button><button onClick={keys.l}>Next lane</button>
    <button onClick={keys.W}>Previous window</button><button onClick={keys.w}>Next window</button>
    <button onClick={jump}>Return Live</button>
    <button onClick={()=>select(undefined)} disabled={!focus}>Clear selection</button></>}
    {links.map(([route,name,id])=><button onClick={()=>stage.go(route,id)}>{name}</button>)}
  </div>;
  const characters=view.characterSettling?.length ?? 0;
  const simulations=view.offscreenSimulations?.length ?? 0;
  const settling=settlement.stage!=="idle" || view.characterSettling?.some(c=>c.status==="pending") ||
    view.offscreenSimulations?.some(s=>s.status==="waiting_release" || s.status==="running");
  const filters=<div class="row">
    {!phone && <><button aria-pressed={!onlyRun} onClick={()=>filter(false)}>All</button>
    <button aria-pressed={onlyRun} disabled={!run && settlement.stage==="idle"} onClick={()=>filter(true)}>Run</button>
    {!onlyRun && assistants.map(s=><span class="pill">Assistant · {human(s.title,"Session")}</span>)}</>}
    {(settling || characters>0 || simulations>0 || settlement.pendingWorldDetailsCount>0) &&
      <button onClick={()=>open("promises")}>
        {settlement.stage!=="idle" && title(settlement.stage)+" · "}Pending world details ({settlement.pendingWorldDetailsCount})
        {characters>0 && " · Character Settling ("+characters+")"}
        {simulations>0 && " · Off-Screen Simulations ("+simulations+")"}
      </button>}
  </div>;
  const holdButton=<OutlineHold key={key} {...{desk,chronicle,editor}} open={()=>open("outline")}/>;
  const answer=<button class={queue.length ? "primary" : ""} onClick={keys.a}>
    {queue.length ? "Needs You Now ("+queue.length+")" : "Answer (0)"}</button>;
  const controls=<div class="stack">
    {run && <div class="row"><strong>{human(chronicle?.scene?.activeTurn?.workflowLabel,title(run.workflowId))}</strong>
      {run.startedAtMs!=null && <Elapsed since={run.startedAtMs}/>}
      <span>{store.streams.size} streamed calls · {metrics.length ? metrics.reduce((a,b)=>a+b,0).toLocaleString()+" tokens" : "Tokens pending"}</span>
      {spend && <span>${spend.currentUsd.toFixed(2)} spent</span>}
    </div>}
    {filters}{holdButton}{actionButtons}{navigation}
  </div>;
  const badge=paused ? "Updates paused" : store.error ? "Last known state" : connections[store.transportState];
  const lifecycle=run ? "Running · Turn #"+run.turnSeq : !settling ? "Idle" :
    settlement.settlingTurnSeq!=null ? "Settling · Turn #"+settlement.settlingTurnSeq : "Settling";
  return <section class="live-board" ref={root} aria-label="Live turn">
    {phone ? <PhoneSheet store={store} sessionId={ownerSession} select={id=>choose({kind:"seat",id})}
      released={chronicle?.scene?.activeTurn?.completedBeats.length}
      controls={<>
        <div class="row">{answer}<button onClick={toggleSide}>Panes</button>
          <button onClick={()=>message("#")}>Steer a window</button></div>
        {controls}{command.note && <p role="status">{command.note}</p>}
        <Receipts store={store} pending={pending}/>
      </>}/> : <>
    <header class="live-head stack">
      <div class="row">
        <h2>{lifecycle}</h2>
        {run && <span>Beat {run.beatIndex+1}</span>}
        {badge && <span class="pill">{badge}</span>}
        {run && <strong>{human(chronicle?.scene?.activeTurn?.workflowLabel,title(run.workflowId))}</strong>}
          {run?.startedAtMs && <Elapsed since={run.startedAtMs}/>}
          {!!run && <small>{store.streams.size} streamed calls · {metrics.length ? metrics.reduce((a,b)=>a+b,0).toLocaleString()+" tokens" : "Tokens pending"}
            {spend ? " · $"+spend.currentUsd.toFixed(2) : " · Spend unreported"}</small>}
        {answer}
        <button class="danger" disabled={!all || frozen} onClick={keys.S}>■ Stop Turn</button>
        {tablet && <button onClick={()=>show("controls")}>Controls</button>}
      </div>
      {queue[0] && <button class="live-banner" onClick={keys.a}>
        {decisionTitle[queue[0].kind]} · {human(queue[0].seatDisplayName,"Company")} · Answer now</button>}
      {fault && !run && <div class="row" data-tone="warn"><strong>{human(fault.headline,"Turn interrupted")}</strong>
        <button onClick={()=>stage.go("turns",String(fault.turnSeq))}>Review recovery</button></div>}
      {!tablet && <>
        <div class="row">{filters}{holdButton}<button onClick={toggleSide}>{hide ? "Show panes" : "Hide panes"}</button>
          <details class="live-nav"><summary>Navigate</summary>{navigation}</details></div>
        {actionButtons}
      </>}
      {command.note && <small role="status">{command.note}</small>}
      {actors.error!=null && <div class="row" role="alert">{problem(actors.error)}<button onClick={actors.refresh}>Reconnect seats</button></div>}
      {!paused && <Announcer {...{view,streams}}/>}
    </header>
    {tablet && <div class="row">
      <button aria-pressed={!operator} onClick={()=>operators(false)}>Scene</button>
      <button aria-pressed={operator} onClick={()=>operators(true)}>Operators</button>
      <button onClick={toggleSide}>Panes</button><button onClick={()=>message("")}>Quick Steer</button>
    </div>}
    {tablet && !operator ? <Scene {...{desk,chronicle,inspect,open}}/> :
      <div class="live-workspace" style={{"--live-side":width+"%"}} data-layout={tablet || hide ? "board" : wide ? "wide" : "split"}>
        {(tablet || hide || !wide) && <div class="live-operators">
          {compact && <div class="row" aria-label="Operator columns">
            {groups.map(g=><button aria-pressed={shown===g} onClick={()=>switchTo(g.name)}>{g.name}</button>)}
          </div>}
          <div class="live-columns">
            {!groups.length && <p>No active lanes. Choose All to inspect idle seats.</p>}
            {groups.map(column=>(!compact || column===shown) && <SwimlaneColumn
              key={columnKey+column.name} {...{desk,column,columnTake,focus,follow,inspect,sourceIds}} scene={chronicle?.scene}
              select={choose} streams={paused && savedRows ? savedRows.streams : streams} typed={paused ? savedRows?.typed : undefined}/>)}
          </div>
        </div>}
        {!tablet && !hide && <>
          {!wide && <input class="live-resize" aria-label="Sidecar width" type="range" min={25} max={65}
            value={width} onInput={e=>resize(+e.currentTarget.value)}/>}
          <SidecarPanes {...panelProps} wide={wide} expand={()=>expand(!wide)} close={toggleSide}/>
        </>}
      </div>}
    <footer class="live-footer stack">
      <div class="live-history stack"><Receipts store={store} pending={pending}/></div>
      {!tablet && <QuickSteerBar {...steerProps}/>}
    </footer>
    </>}
    {sheet==="help" && <Dialog title="Live shortcuts" close={close}><Help/></Dialog>}
    {sheet==="answer" && <Dialog drawer title="Answer" close={close} busy={!!store.pendingAnswerPin}>
      <NeedsYouNow store={store} done={close}/>
    </Dialog>}
    {sheet==="side" && tablet && <Dialog drawer title={panes[pane]} close={close}><SidecarPanes {...panelProps}/></Dialog>}
    {sheet==="steer" && tablet && <Dialog drawer title="Steer this turn" close={close}>
      <QuickSteerBar {...steerProps}/>{command.note && <p role="status">{command.note}</p>}
    </Dialog>}
    {sheet==="controls" && <Dialog drawer title="Turn controls" close={close}>
      {controls}{command.note && <p role="status">{command.note}</p>}
    </Dialog>}
    {modal?.kind==="stop" && <StopBlastDialog {...desk} pin={modal.pin} close={()=>preview(undefined)}/>}
    {modal?.kind==="swap" && <HotSwapModal {...desk} pin={modal.pin} close={()=>preview(undefined)}/>}
  </section>;
}

function Announcer({view,streams}:{view:Board;streams:ReturnType<typeof rowsBySource>}) {
  const [paragraph,set]=useState("");
  const latest=Array.from(streams.values()).at(-1)?.at(-1)?.text;
  const beat=view.runEnvelope?.beatIndex;
  const text=latest && prose(latest.split(/\n\s*\n/).at(-2) ?? "");
  useEffect(()=>{
    const timer=setTimeout(()=>set(text || (beat!=null ? "Beat "+(beat+1) : "Turn idle")),850);
    return ()=>clearTimeout(timer);
  },[beat,text]);
  return <span class="live-announce" aria-live="polite" aria-atomic="true">{paragraph}</span>;
}
