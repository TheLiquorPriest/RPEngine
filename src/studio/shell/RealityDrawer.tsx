// UX §14.5, API §14.2. Use the reader's authenticated lens for both the
// directory and portal pages. The branch owns the active scene.
import { useRef, useState } from "preact/hooks";
import type { KeysetPageReply, PortalPermeability } from "../../kernel/types";
import { Dialog } from "../components";
import { encode, type PlayClient } from "../play/client";
import { StopSummary, storyTime, type Preview } from "../play/SkipPreviewDialog";
import { explain, words } from "../workshop/http";
import { PageButtons, ReadStatus, useAction, usePages, useRead } from "../workshop/state";

type Reality={realityId:string;label:string;clockEpochMs:number;clockRateRatio?:number;paused?:boolean};
type Directory=KeysetPageReply<Reality>;
type Portal={portalId:string;fromRealityId:string;toRealityId:string;bidirectional:boolean;permeability:PortalPermeability};
type Detail=Reality & {portals:Portal[];nextCursor:string|null;asOfStateSeq:number};
const path=(id:string)=>"/realities/"+encode(id);
const paused=(r:Reality)=>r.paused || r.clockRateRatio===0;
const name=(r:Reality)=>words(r.label,"Reality");

export function useRealities(client:PlayClient,head:number|undefined,showrunner:boolean,show:()=>void) {
  const read=useRead(async signal=>{
    if (head==null) return;
    const page=await client.get<Directory>("/realities?limit=25",signal);
    const multiple=page.items.length>1 || !!page.nextCursor;
    const active=page.items.find(r=>r.realityId===page.realityId) ??
      (multiple ? await client.get<Reality>(path(page.realityId)+"?limit=1&asOfStateSeq="+page.asOfStateSeq,signal) : undefined);
    return {page,active,multiple};
  },[client,head]);
  // Retain the header during a head refresh only for the same authenticated client.
  const previous=useRef({client,data:read.data});
  if (read.data || read.error || head==null || previous.current.client!==client) previous.current={client,data:read.data};
  const {active,multiple}=previous.current.data ?? {};
  const page=read.data?.page;
  const button=multiple && active && <div class="shell-reality">
    <button title={"Realities · "+name(active)} aria-haspopup="dialog" onClick={show}>
      <span>{name(active)}</span> ▾</button>
    {paused(active) && <span class="pill" data-tone="info">Clock paused</span>}
  </div>;
  const manage=head!=null && (showrunner || read.error) &&
    <button onClick={show}>{read.error ? "Check realities" : "Manage realities"}</button>;
  return {button,manage,drawer:(close:()=>void,switched:()=>void,owner:boolean)=>
    <RealityDrawer {...{client,page,active,showrunner,owner,close,switched}} error={read.error} refresh={read.refresh}/>};
}

type Write=(suffix:string,body:object,method?:string)=>void;
function Create({write,busy,current}:{write:Write;busy:boolean;current:Reality}) {
  const [label,set]=useState(""),[rate,speed]=useState("1");
  return <details><summary>Create reality</summary>
    <form class="stack fields" onSubmit={e=>{
      e.preventDefault();
      write("",{label:label.trim(),clockMs:current.clockEpochMs,clockRateRatio:Number(rate)});
    }}>
      <label>Name<input value={label} required onInput={e=>set(e.currentTarget.value)}/></label>
      <label>Starting clock rate<input type="number" required min="0" step="any" value={rate}
        onInput={e=>speed(e.currentTarget.value)}/></label>
      <small>Starts at {storyTime(current.clockEpochMs)}. Use zero to start paused.</small>
      <button disabled={busy || !label.trim() || !Number.isFinite(Number(rate))}>Create reality</button>
    </form>
  </details>;
}

function Clock({detail,client,write,busy}:{detail:Detail;client:PlayClient;write:Write;busy:boolean}) {
  const [rate,speed]=useState(String(detail.clockRateRatio ?? 1));
  const [days,setDays]=useState(""),[requested,trial]=useState<number>();
  const delta=Math.round(Number(days)*86400000);
  const suffix="/"+encode(detail.realityId),advance=suffix+"/advance-clock";
  const preview=useRead(async signal=>requested!=null ?
    client.write<Preview & {dryRun:true;headSeq:number}>("/realities"+advance,
      {deltaMs:requested,expectedHeadSeq:detail.asOfStateSeq,dryRun:true},signal) : undefined,
    [client,advance,requested,detail.asOfStateSeq]);
  const p=preview.data;
  return <div class="stack fields">
    <form class="stack" onSubmit={e=>{e.preventDefault();write(suffix,{clockRateRatio:Number(rate)},"PATCH");}}>
      <label>Clock rate<input type="number" required min="0" step="any" value={rate} onInput={e=>speed(e.currentTarget.value)}/></label>
      <small>One follows story time. Zero pauses this clock.</small>
      <div class="row">
        <button disabled={busy || Number(rate)===detail.clockRateRatio}>Save clock rate</button>
        <button disabled={busy} type="button" onClick={()=>write(suffix,{clockRateRatio:paused(detail) ? 1 : 0},"PATCH")}>
          {paused(detail) ? "Resume at normal speed" : "Pause clock"}
        </button>
      </div>
    </form>
    {!paused(detail) && <form class="stack" onSubmit={e=>{e.preventDefault();trial(delta);}}>
      <label>Days to advance<input type="number" required min="0" step="any" value={days}
        onInput={e=>{setDays(e.currentTarget.value);trial(undefined);}}/></label>
      {requested==null ? <button disabled={busy || !Number.isSafeInteger(delta) || delta<=0}>Preview clock advance</button> :
        !p ? <ReadStatus label="Clock advance" {...preview}/> : <>
          <StopSummary preview={p} open/>
          <button type="button" disabled={busy || !p.dryRun || p.headSeq!==detail.asOfStateSeq || p.throughClockMs<=p.startClockMs}
            onClick={()=>write(advance,{targetClockMs:p.throughClockMs})}>
            {p.stoppedEarly || p.stoppingHinge ? "Run to First Stop" : "Advance clock"}
          </button>
        </>}
    </form>}
  </div>;
}

interface Props {
  client:PlayClient;page?:Directory;active?:Reality;error?:unknown;owner:boolean;showrunner:boolean;
  refresh():void;close():void;switched():void;
}
export function RealityDrawer({page,active,client,owner,showrunner,error,refresh,close,switched}:Props) {
  const pages=usePages(),doors=usePages(),action=useAction();
  const [filter,search]=useState(""),[selected,select]=useState<string>();
  const id=selected ?? page?.realityId;
  const results=useRead(async signal=>{
    if (!page || !pages.cursor && !filter) return;
    const q=new URLSearchParams({limit:"25",q:filter});
    if (pages.cursor) q.set("cursor",pages.cursor);
    return client.get<Directory>("/realities?"+q,signal);
  },[client,page,filter,pages.cursor],filter ? 180 : 0);
  const rows=pages.cursor || filter ? results.data : page;
  const inspection=useRead(async signal=>{
    if (!id || !page) return;
    const q=new URLSearchParams({asOfStateSeq:String(page.asOfStateSeq),limit:"25"});
    if (doors.cursor) q.set("cursor",doors.cursor);
    return client.get<Detail>(path(id)+"?"+q,signal);
  },[client,id,page,doors.cursor]);
  const detail=inspection.data;
  const names=new Map([...active ? [active] : [],...page?.items ?? [],...rows?.items ?? []].map(r=>[r.realityId,name(r)]));
  const write:Write=(suffix,body,method)=>void action.run(async()=>{
    if (!page) return;
    const result=await client.write<{receiptId:string;realityId:string}>("/realities"+suffix,
      {...body,expectedHeadSeq:page.asOfStateSeq},undefined,method);
    if (!result.receiptId) throw Error("Missing receipt");
    if ("activeScene" in body) {switched();return;}
    if (!suffix) {select(result.realityId);pages.reset();search("");}
    doors.reset();
    refresh();
  });
  const portals=detail?.portals.filter(p=>p.fromRealityId!==p.toRealityId);
  return <Dialog title="Realities" drawer close={close} busy={action.busy}>
    <div class="stack fields">
      {!page ? <ReadStatus label="Realities" {...{error,refresh}}/> : <>
        <input aria-label="Find a reality" placeholder="Find a reality" type="search" value={filter}
          onInput={e=>{pages.reset();search(e.currentTarget.value);}}/>
        {!rows ? <ReadStatus label="Realities" {...results}/> : <>
          {rows.items.map(r=><button key={r.realityId} disabled={action.busy} aria-pressed={id===r.realityId}
            onClick={()=>{select(r.realityId);doors.reset();}}>
            {name(r)}{r.realityId===page.realityId && " · Active"}{paused(r) && " · Clock paused"}
          </button>)}
          {!rows.items.length && <p>No matching realities.</p>}
          <PageButtons {...pages} next={rows.nextCursor}/>
        </>}
        {showrunner && active && <Create write={write} busy={action.busy} current={active}/>}
        {!detail ? <ReadStatus label="Reality" {...inspection}/> : <>
          <h3>{name(detail)}</h3>
          <p>{storyTime(detail.clockEpochMs)} {paused(detail) && <span class="pill" data-tone="info">Clock paused</span>}</p>
          {owner && id!==page.realityId && <button class="primary" disabled={action.busy}
            onClick={()=>write("/"+encode(detail.realityId),{activeScene:true},"PATCH")}>Switch to {name(detail)}</button>}
          <h4>Cross-reality portals</h4>
          {!portals?.length && <p>No known crossings on this page.</p>}
          {portals?.map(p=>{
            const destination=p.fromRealityId===id ? p.toRealityId : p.fromRealityId;
            return <article key={p.portalId}>
              <strong>{p.bidirectional ? "↔" : "→"} {names.get(destination) ?? "Another reality"}</strong>
              <p>{p.bidirectional ? "Two-way" : "One-way"} · Travel {words(p.permeability.traversal.state,"unknown")} · View {words(p.permeability.visual.state,"unknown")}</p>
              <button disabled={action.busy} onClick={()=>{select(destination);doors.reset();}}>Inspect destination</button>
            </article>;
          })}
          <PageButtons {...doors} next={detail.nextCursor}/>
          {showrunner && <Clock key={JSON.stringify([id,detail.asOfStateSeq])} {...{detail,client,write}} busy={action.busy}/>}
        </>}
      </>}
      {action.busy && <p role="status">Saving…</p>}
      {action.error && <div role="alert">{explain(action.error)} <button onClick={refresh}>Refresh realities</button></div>}
    </div>
  </Dialog>;
}
