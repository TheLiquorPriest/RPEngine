// UX §13.5, API §§12.1, 13.1 and CONTRACT §10.4. The owner opens one
// temporary view. Transport, catch-up and command identities stay in the store.
import type { ComponentChildren } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { LiveSeat, ObservableLiveTurnStore, SettlingView, ShowrunnerLiveBoardView } from "../live-store";
import { createHttpPlayClient } from "./client";
import type { ActorRow } from "../live-store/watermark";
import { Dialog } from "../components";
import { changed, problem, prose, retain, recall, seatName, useCommand } from "../stage/live/board";
import { states } from "../stage/live/QuickSteerBar";
import "./live-sheet.css";

type Props={
  store:ObservableLiveTurnStore; close():void; mind(actorId:string):void; jump(turn:number):void;
  controls:ComponentChildren; sessionId?:string; released?:number;
  stop?():void; stopping?:boolean; stopError?:unknown; select?(id:string):void;
};

export function LiveTurnSheet(props:Props) {
  const {store}=props;
  useLayoutEffect(()=>store.openLiveSheet(),[store]);
  const board=store.sheetBoard;
  const fault=store.sheetError ?? store.error;
  return <Dialog drawer title={"Live Turn"+(board?.runEnvelope ? " #"+board.runEnvelope.turnSeq : "")} close={props.close}>
    <div class="turn-sheet">
      {!!fault && <div role="alert">{problem(fault)} <button onClick={()=>void store.refresh()}>Reconnect</button></div>}
      {board ? <Feed {...props} board={board} key={JSON.stringify([board.runEnvelope?.takeId,board.runEnvelope?.pathEpoch])}/> :
        !fault && <p role="status">Connecting to the live turn…</p>}
    </div>
  </Dialog>;
}
// A Peek leases the seat feed, but its header always reads the down projection.
// Use the shared live transition to wake the check, even after release.
function WorldUpdating({store}:{store:ObservableLiveTurnStore}) {
  const updating=store.snapshot?.veil==="down" && store.snapshot.settlementStatus==="updating";
  const [settling,set]=useState(updating);
  const [failed,fail]=useState(false);
  const [attempt,retry]=useState(0);
  useEffect(()=>{
    const client=createHttpPlayClient({...store.scope,principalKind:"owner",veilOpen:false});
    let timer:ReturnType<typeof setTimeout>|undefined;
    let controller:AbortController|undefined;
    async function read() {
      clearTimeout(timer);
      controller?.abort();
      if (document.hidden) return;
      controller=new AbortController();
      const {signal}=controller;
      try {
        const state=await client.get<Pick<SettlingView,"settling">>("/live/settling",signal);
        if (signal.aborted) return;
        fail(false);
        set(state.settling);
        if (state.settling) timer=setTimeout(read,1500);
      } catch {
        if (!signal.aborted) {set(updating);fail(true);}
      }
    }
    document.addEventListener("visibilitychange",read);
    void read();
    return ()=>{document.removeEventListener("visibilitychange",read);clearTimeout(timer);controller?.abort();};
  },[store,store.headTurnSeq,updating,attempt]);
  return <>{settling && <span role="status"> · World updating…</span>}
    {failed && <button onClick={()=>retry(n=>n+1)}>Retry world status</button>}</>;
}
function seconds(ms:number) {
  return (ms/1000).toLocaleString(undefined,{maximumFractionDigits:1})+" s";
}
export function EventRows({rows,hidden=false,board}:{rows:readonly ActorRow[];hidden?:boolean;board:ShowrunnerLiveBoardView}) {
  return <>{rows.map(row=>{
    switch (row.kind) {
      case "thought": return hidden ? null : row.durationMs==null ?
        <article class="turn-thought" key={row.key}><strong>Thinking…</strong><p>{prose(row.text)}</p></article> :
        <details key={row.key}><summary>Thought for {seconds(row.durationMs)}</summary><p>{prose(row.text)}</p></details>;
      case "output": return <p key={row.key}>{prose(row.text)}</p>;
      case "tool": return <details key={row.key}>
        <summary>{row.result ? row.result.isError ? "✕ " : "✓ " : "◔ "}
          {row.name.replaceAll("_"," ")} · {row.result ? seconds(row.result.durationMs) : "Running…"}</summary>
        {row.args!=null && <><strong>Arguments</strong><pre>{prose(row.args)}</pre></>}
        {row.result && <><strong>{row.result.isError ? "Error" : "Result"}</strong><p>{prose(row.result.summaryText)}</p></>}
      </details>;
      case "room_message": {
        const from=board.seats.find(s=>s.seatId===row.fromActorId);
        return <details key={row.key}><summary>Room message{from && " from "+seatName(from)}</summary>
          <p>{prose(row.bodyPreview)}</p></details>;
      }
      case "error": return <p key={row.key} role="alert" data-tone="neg">✕ {prose(row.message)}</p>;
    }
  })}</>;
}

type Scroll={top:number;seen:number};
const glyphs={thinking:"◐",writing:"✎",tool:"⚙",listening:"◌",waiting:"◔",asking:"?",paused:"Ⅱ",idle:"○",failed:"✕",stopped:"■",done:"✓"};
const isAuthor=(s:LiveSeat)=>s.seatId==="lead" || s.seatId==="author";
function Feed(props:Props & {board:ShowrunnerLiveBoardView}) {
  const {board,store,sessionId}=props;
  const down=store.scope.veil==="down",run=board.runEnvelope;
  const {worldId,branchId,veil}=store.scope;
  const actors=store.actorEvents;
  const [selected,choose]=useState<string>();
  const [hidden,hide]=useState(false),[tools,show]=useState(false);
  const order=useRef(new Map<string,number>()).current;
  const positions=useRef(new Map<string,Scroll>()).current;
  const read=useRef(new Map<string,number>()).current;
  const [,update]=useState(0);
  const seats=board.seats.filter(s=>s.portrayalMode!=="post_release_agent" &&
    (isAuthor(s) || s.status!=="idle" || s.portrayalMode==="ensemble_group" || s.portrayalMode==="direct_authorial" ||
      actors.rows(s).length || order.has(s.seatId)));
  for (const s of seats) if (!order.has(s.seatId)) order.set(s.seatId,order.size);
  seats.sort((a,b)=>Number(isAuthor(b))-Number(isAuthor(a)) || order.get(a.seatId)!-order.get(b.seatId)!);
  const seat=seats.find(s=>s.seatId===selected) ?? seats[0];
  const id=seat?.seatId;
  useLayoutEffect(()=>{if (id) props.select?.(id);},[id]);
  const rows=seat ? actors.rows(seat) : [];
  const count=seat ? actors.count(seat) : 0;
  const key=sessionId && run && id ? "stage:live:"+JSON.stringify([sessionId,worldId,branchId,veil])+":sheet:"+
    JSON.stringify([run.takeId,run.pathEpoch,id]) : undefined;
  const drafts=useRef(new Map<string,string>()).current;
  const draft=id ? drafts.get(id) ?? (key ? recall(key,"") : "") : "";
  const edit=(value:string)=>{
    drafts.set(id,value);
    if (key) retain(key,value || undefined);
    update(n=>n+1);
  };
  const port=useRef<HTMLDivElement>(null);
  const frozen=positions.get(id);
  if (id && !frozen) read.set(id,count);
  function follow() {
    positions.delete(id);
    read.set(id,count);
    update(n=>n+1);
  }
  useLayoutEffect(()=>{
    const el=port.current;
    if (el) el.scrollTop=frozen?.top ?? el.scrollHeight;
  },[id,store.revision,hidden,tools,frozen]);
  const steer=useCommand(),cut=useCommand(),stop=useCommand();
  const [cutSent,sent]=useState(false);
  const [receipt,track]=useState<string>();
  const result=receipt && store.commandReceipts.get(receipt);
  const pending=[...store.commandReceipts.values()].filter(r=>r.status==="verify_status" || r.status==="needs_check");
  const blocked=!!store.error || !!store.sheetError || !run;
  const sending=steer.busy || [...store.commandReceipts.values()].some(r=>r.kind?.startsWith("/live/steers") && r.status==="waiting_to_send");
  const released=Math.max(props.released ?? 0,store.snapshot?.veil==="down" ? store.snapshot.streamedBeats.length : 0,
    board.obligations?.movements.filter(m=>m.readiness==="released").length ?? 0);
  function current() {
    const now=store.sheetBoard?.runEnvelope;
    return !!run && now?.takeId===run.takeId && now.turnSeq===run.turnSeq && now.pathEpoch===run.pathEpoch;
  }
  function handBack() {
    void cut.run(async()=>{
      if (!current()) return changed;
      const reply=await store.handBack();
      if (!reply.ok || reply.state==="stale_target") return changed;
      sent(true);
      return reply.state==="already_released" ? "Already released." : "Handing back after Beat "+reply.cutoffAfterBeatIndex+".";
    });
  }
  function send() {
    if (!draft.trim() || !seat || blocked || sending || pending.length) return;
    track(undefined);
    void steer.run(async()=>{
      const target=store.sheetBoard?.seats.find(s=>s.seatId===id);
      if (!current() || target?.executionRev!==seat.executionRev) return changed;
      const value=await store.sendSteer({text:draft,target:{kind:"seat",id},delivery:"urgent_next_request",idlePolicy:"leave_idle"});
      track(value.opId);
      if (!["rejected","verify_status","needs_check"].includes(value.status) &&
          (!key || recall(key,draft)===draft)) edit("");
      return states[value.status];
    });
  }
  const busy=props.stopping || stop.busy;
  const hand=<button disabled={blocked || cutSent || store.handBackPending || !!pending.length} onClick={handBack}>
    {store.handBackPending ? "Handing back…" : cutSent ? "Hand-back requested" : "Hand Back After This Beat"}</button>;
  function chip(s:LiveSeat) {
    const name=seatName(s);
    const unread=Math.max(0,actors.count(s)-(positions.get(s.seatId)?.seen ?? read.get(s.seatId) ?? 0));
    const actor=/^(?:character|ensemble|understudy):(.+)$/.exec(s.seatId)?.[1];
    const mode=s.portrayalMode==="ensemble_group" ? "Ensemble" : s.portrayalMode==="direct_authorial" ? "Direct" : undefined;
    return <div key={s.seatId} data-author={isAuthor(s)}>
      <button aria-pressed={s===seat} onClick={()=>choose(s.seatId)}>
        <span aria-label={s.status}>{glyphs[s.status]}</span> <span class="turn-name">{name}</span>
        {mode && <span class="pill" title="Settling to this character's own session and mind after release.">{mode}</span>}
        {unread>0 && <b> {unread}</b>}</button>
      {actor && <button title="Open Mind" aria-label={"Open Mind · "+name} onClick={()=>props.mind(actor)}>◎</button>}
    </div>;
  }
  return <>
    <div class="turn-meta">
      {down && <small>Peeking live turn · Play stays Veil DOWN<WorldUpdating store={store}/></small>}
      <button aria-pressed={hidden} onClick={()=>hide(!hidden)}>{hidden ? "Show Reasoning" : "Hide Reasoning"}</button>
    </div>
    <nav class="turn-seats" aria-label="Active agents">
      {seats.filter(isAuthor).map(chip)}
      <div class="turn-others">{seats.filter(s=>!isAuthor(s)).map(chip)}</div>
    </nav>
    {tools && <section class="turn-options stack">
      {!released && run && hand}
      {props.controls}
      {pending.map(r=><button key={r.opId} disabled={steer.busy} onClick={()=>void steer.run(async()=>{
        const verified=await store.verifyReceipt(r.opId);
        return states[verified.status];
      })}>Verify Status</button>)}
    </section>}
    <div class="turn-feed" key={id} ref={port} onClick={event=>{
      if (frozen || !port.current || !(event.target instanceof Element) || !event.target.closest("summary")) return;
      positions.set(id,{top:port.current.scrollTop,seen:count});
      update(n=>n+1);
    }} role="region" tabIndex={0} aria-label={seat ? seatName(seat)+" activity" : "Live activity"}
      onScroll={e=>{
        const el=e.currentTarget;
        if (el.scrollHeight-el.scrollTop-el.clientHeight<4) {if (frozen) follow();}
        else {
          positions.set(id,{top:el.scrollTop,seen:frozen?.seen ?? count});
          if (!frozen) update(n=>n+1);
        }
      }}>
      {actors.gap && <small>Earlier activity is outside the live window.</small>}
      {!rows.length && <p role="status">{run ? "Waiting for activity…" : "No active turn. Start a turn in Play."}</p>}
      <EventRows {...{rows,hidden,board}}/>
      {!run && !!rows.length && <p role="status">Turn ended. Released beats are in Play.</p>}
      {run && released>0 && <aside class="turn-beat">
        <strong>Beat {released} live in Play · Beat {released+1} unfolding…</strong>
        <button onClick={()=>props.jump(run.turnSeq)}>Jump to Beat 1</button>{hand}
      </aside>}
    </div>
    {frozen && <button onClick={follow}>{Math.max(0,count-frozen.seen)} new ↓ Return Live</button>}
    {(cut.note || stop.note || steer.note || pending.length>0 || !!props.stopError) && <div class="turn-note" role="status">
      {cut.note} {stop.note} {result ? states[result.status] : steer.note}
      {!!props.stopError && problem(props.stopError)} {!!pending.length && "Needs check · Open Controls to verify."}
    </div>}
    <div class="turn-bar" data-draft-owner>
      <textarea rows={1} value={draft} disabled={!seat || !run || sending}
        aria-label={seat ? "Steer @"+seatName(seat) : "Steer"} placeholder={seat ? "Steer @"+seatName(seat)+"…" : "Steer…"}
        onInput={e=>edit(e.currentTarget.value)}/>
      <button disabled={blocked || !draft.trim() || sending || !!pending.length} onClick={send}>{sending ? "Sending…" : "Send"}</button>
      <button class="danger" aria-label="Stop Turn" disabled={busy || !run} onClick={()=>{
        if (!current() || !run) return;
        if (props.stop) return props.stop();
        void stop.run(async()=>{
          const r=await store.requestStop({scope:"run_all",confirmTurnSeq:run.turnSeq,expectedExecutionRev:run.executionRev});
          return r.stopped ? "Turn stopped" : "Review the released beats in Play.";
        });
      }}>{busy ? "Stopping…" : "■ Stop"}</button>
      <button aria-label="Controls" aria-expanded={tools} onClick={()=>show(!tools)}>⋯<span> Controls</span></button>
    </div>
  </>;
}
