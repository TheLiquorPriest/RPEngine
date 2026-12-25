// UX §7.3, API §§11–12. Subscribe to the shared live feed for revision
// notices. Reading, handoff and curation all stay on the direct read plane.
import { useEffect, useRef, useState } from "preact/hooks";
import { getLiveTurnStore } from "../../live-store";
import { useShowrunnerGate } from "../../shell/lens";
import { useUnsavedChanges } from "../../shell/SheetStack";
import { branch, Checks, count, Dialog, id, PageButtons, Problem, query, ReadStatus, Search, title, useAction,
  useGet, usePages, useWatch, words, type Page, type StudioClient } from "../../system/controls";
import type { Workspace } from "../WorkshopPosture";
import { sliceBytes, type WindowDetail, type WindowEdit, type WindowMeta, type ContextEntry } from "../client";
import { ColdArchiveSliceViewer } from "./ColdArchiveSliceViewer";

const name=(row:WindowMeta)=>words(row.title,row.role ? title(row.role,"Private window") : "Shared desk");
function Size({row,estimate}:{row:WindowMeta;estimate?:boolean}) {
  return <small>{row.tokenEstimate==null ? "Token count unavailable" :
    (estimate ? "About " : "")+count(row.tokenEstimate)+(row.capacityTokens ? " / "+count(row.capacityTokens) : "")+" tokens"}
    {" · "}{count(row.byteSize)} bytes</small>;
}
function coverage(row:ContextEntry) {
  if (!row.inContext) return "Outside active memory";
  if (row.kind==="compaction" || row.attachment==="required_outlined") return "Summary";
  if (row.attachment==="required_read") return "Whole";
  return "Coverage unknown";
}

type Pane={client:StudioClient; path:string; row:WindowMeta; curate(edit:WindowEdit,expectedRevision?:number):Promise<void>};
function Standing({client,path,row,curate}:Pane) {
  const pages=usePages();
  const [q,search]=useState("");
  const [selected,pick]=useState<number[]>([]);
  const [expanded,show]=useState<number>();
  const [handoff,start]=useState<"Compact"|"Start fresh window">();
  const [notes,edit]=useState({"Compact":"","Start fresh window":""});
  const text=handoff ? notes[handoff] : "";
  const drafting=!!notes.Compact || !!notes["Start fresh window"];
  const action=useAction();
  useUnsavedChanges(drafting || !!selected.length,action.busy);
  const read=useGet<WindowDetail>(client,path+query({revision:row.revision>0 ? row.revision : undefined,q:q.trim(),cursor:pages.cursor,limit:25}),q ? 220 : 0);
  const data=read.data;
  return <>
    <Search label="Search entry previews" value={q} change={v=>{search(v.substring(0,256));show(undefined);pages.reset();}}/>
    <div class="row">
      <button disabled={action.busy} onClick={()=>start("Compact")}>Compact{notes.Compact && " · Draft"}</button>
      <button disabled={action.busy} onClick={()=>start("Start fresh window")}>Start fresh window{notes["Start fresh window"] && " · Draft"}</button>
      {!!selected.length && <button onClick={()=>pick([])}>Clear selection ({selected.length})</button>}
    </div>
    {(drafting || !!selected.length) && <small>Finish or clear the handoff before changing individual entries.</small>}
    {!data ? <ReadStatus {...read} label="Active memory"/> : <>
      <Size row={data.meta}/>
      {!data.items?.length && <p>{q?"No matching entries.":"This window has no active entries yet."}</p>}
      {!handoff && <Problem error={action.error}/>}
      {data.items?.map(item=>{
        const marker=["reset","rph.window","rph.excise"].includes(item.kind);
        const checked=selected.includes(item.entryId);
        return <article key={item.entryId} class="sys-line stack">
          <div class="row">
            <strong>{title(item.tool || item.role || item.kind,"Window entry")}</strong>
            <span class="pill">{coverage(item)}</span>
            {item.tokens!=null && <small>{count(item.tokens)} tokens</small>}
          </div>
          <p>{words(item.preview,"Open the entry to read its contents.")}</p>
          <div class="row">
            <button onClick={()=>show(expanded===item.entryId ? undefined : item.entryId)}>
              {expanded===item.entryId?"Close entry":"Read entry"}</button>
            {!marker && <button disabled={action.busy || drafting || !!selected.length} onClick={()=>action.run(()=>curate({
              action:item.inContext?"drop_entry":"restore_entry",entryIds:[item.entryId],
            }))}>{item.inContext?"Drop from memory":"Restore"}</button>}
            {!marker && <Checks label="Carry into compact window" selected={checked}
              change={v=>pick(v ? [...selected,item.entryId] : selected.filter(n=>n!==item.entryId))}/>}
          </div>
          {expanded===item.entryId && <ColdArchiveSliceViewer client={client} path={path} revision={row.revision}
            partId={String(item.entryId)} cold={false} searchable={false}/>}
        </article>;
      })}
      <PageButtons {...pages} next={data.nextCursor ?? null} move={cursor=>{show(undefined);pages.move(cursor);}}/>
    </>}
    {handoff && <Dialog title={handoff} busy={action.busy} close={()=>start(undefined)}>
      <p>{handoff==="Compact" ? "Write a summary to start the next window. Selected entries carried over · "+selected.length :
        "Only your opening note will be carried into the next window."} Existing history stays on record.</p>
      <p>A handoff always starts a new checkpoint. No agent will run.</p>
      {(handoff==="Compact" ? notes["Start fresh window"] : notes.Compact) &&
        <p>Starting this window also discards your other unsaved handoff note.</p>}
      <label>{handoff==="Compact"?"Summary":"Opening note"}
        <textarea rows={7} value={text} disabled={action.busy} onInput={e=>edit({...notes,[handoff]:e.currentTarget.value})}/></label>
      <div class="row"><button disabled={action.busy} onClick={()=>start(undefined)}>Keep draft</button>
        {!!text && <button disabled={action.busy} onClick={()=>{edit({...notes,[handoff]:""});start(undefined);}}>Discard note</button>}
        <button class="primary" disabled={action.busy || !text.trim()} onClick={()=>action.run(()=>curate({
          action:"handoff",text,entryIds:handoff==="Compact" ? selected : undefined,
        }))}>{action.busy?"Saving…":handoff}</button></div>
      <Problem error={action.error}/>
    </Dialog>}
  </>;
}

function Desk({client,path,row,curate}:Pane) {
  const pages=usePages();
  const [part,choose]=useState<string>();
  const guard=useUnsavedChanges(false);
  const read=useGet<WindowDetail>(client,path+query({revision:row.revision>0 ? row.revision : undefined,cursor:pages.cursor,limit:25,
    maxBytes:pages.cursor ? 4 : sliceBytes}));
  if (!read.data) return <ReadStatus {...read} label="Shared desk"/>;
  const {meta,initialSlice}=read.data;
  const writable=row.kind==="window_desk";
  const current=part ?? (pages.cursor ? meta.parts?.[0]?.path : meta.relPath);
  const selected=meta.parts?.find(item=>item.path===current);
  return <>
    {meta.parts && <>
      <nav class="row" aria-label="Window parts">
        {meta.parts.map((entry,i)=><button key={entry.path} aria-pressed={entry.path===current}
          onClick={()=>guard(()=>choose(entry.path))}>{words(entry.partId,"Part "+(i+1))} · {count(entry.byteSize)} bytes</button>)}
      </nav>
      <PageButtons {...pages} next={meta.nextCursor ?? null}
        move={cursor=>guard(()=>{choose(undefined);pages.move(cursor);})}/>
    </>}
    {!writable && <small>Shared working document · Read only</small>}
    <ColdArchiveSliceViewer key={current} {...{client,path}} revision={row.revision} partId={current}
      initial={!pages.cursor && current===meta.relPath ? initialSlice : undefined}
      cold={selected?.isColdArchive ?? row.isColdArchive} searchable curate={writable ? curate : undefined}/>
  </>;
}

export function ContextWindowsCurator({story,client,active=true}:Workspace) {
  const {connection}=useShowrunnerGate();
  const [q,search]=useState("");
  const pages=usePages();
  const [row,select]=useState<WindowMeta>();
  const [checkpoint,check]=useState(true);
  const [notice,report]=useState("");
  const [fault,warn]=useState<unknown>();
  const guard=useUnsavedChanges(false);
  const root=branch(story)+"/windows";
  const list=useWatch<Page<WindowMeta>>(client,root+query({q:q.trim(),cursor:pages.cursor,limit:30}),false,q ? 200 : 0);
  const refresh=useRef(list.refresh);
  refresh.current=list.refresh;
  useEffect(()=>{
    if (!connection || !active) return;
    const store=getLiveTurnStore({...story,veil:"showrunner"},connection);
    let previous:string|undefined,timer:ReturnType<typeof setTimeout>|undefined;
    function update() {
      if (document.hidden) return;
      warn(store.error);
      const snapshot=store.snapshot;
      if (snapshot?.veil!=="showrunner") return;
      const mark=JSON.stringify([store.headStateSeq,snapshot.panes.map(p=>[p.windowId,p.revision])]);
      if (previous!==undefined && previous!==mark) {
        timer??=setTimeout(()=>{timer=undefined;refresh.current();},250);
      }
      previous=mark;
    }
    const release=store.subscribe(update);
    update();
    const wake=()=>{if (!document.hidden) refresh.current();};
    document.addEventListener("visibilitychange",wake);
    return ()=>{release();clearTimeout(timer);document.removeEventListener("visibilitychange",wake);};
  },[connection,story,active]);
  const latest=list.data?.items.find(item=>item.windowId===row?.windowId);
  const path=root+"/"+id(row?.windowId ?? "");
  const curate=async (edit:WindowEdit,expectedRevision=row!.revision)=>{
    const result=await client.write<{revision:number}>(path+"/curate",{
      ...edit,expectedRevision,housekeepingCheckpoint:checkpoint,
    });
    report("Saved changes to "+name(row!)+".");
    select(edit.action==="archive_part" ? undefined : {...row!,revision:result.revision});
    list.refresh();
  };
  return <section class="stack" data-draft-owner>
    <div class="row"><h2>Context Windows</h2><button onClick={list.refresh}>Refresh windows</button></div>
    <p>Active memory is what a role can use in its next call. Shared desks hold working documents separately.</p>
    <Search label="Find a window or desk" value={q} change={v=>{search(v.substring(0,256));pages.reset();}}/>
    {notice && <p role="status">{notice}</p>}
    {!!fault && <p role="status">Live updates interrupted. Refresh windows to check for changes.</p>}
    <div class="sys-files">
      <nav aria-label="Context windows">
        {(!list.data || list.error) && <ReadStatus {...list} label="Windows"/>}
        {list.data && <>
          {!list.data.items.length && <p>No matching windows.</p>}
          {list.data.items.map(item=><button key={item.windowId} class="sys-file"
            aria-pressed={item.windowId===row?.windowId} onClick={()=>guard(()=>{report("");select(item);})}>
            <strong>{name(item)}</strong>
            <small>{item.kind==="standing"?"Private · Active memory":"Shared desk"} · v{item.revision}</small>
            <Size row={item} estimate/>
            {item.isColdArchive && <span class="pill">Cold Archive (Paged View)</span>}
          </button>)}
          <PageButtons {...pages} next={list.data.nextCursor}/>
        </>}
      </nav>
      {row && <article class="sys-card stack" key={path+":"+row.revision}>
        <h3>{name(row)} · v{row.revision}</h3>
        {latest && latest.revision>row.revision && <div class="row" role="status">
          Newer revision available <button onClick={()=>guard(()=>select(latest))}>Follow latest</button></div>}
        {row.kind!=="mux.artifact.part" && <Checks label="Save edits as housekeeping checkpoint" selected={checkpoint} change={check}/>}
        {row.kind==="standing" ? <Standing {...{client,path,row,curate}}/> : <Desk {...{client,path,row,curate}}/>}
      </article>}
    </div>
  </section>;
}
