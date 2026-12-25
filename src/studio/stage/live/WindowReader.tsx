// UX §6.7 and API §§3.5, 11.2b. Never assemble a window in the browser.
// Retain the server's exact byte cursor across multibyte character boundaries.
import { useState } from "preact/hooks";
import { PageButtons, ReadStatus, usePages } from "../../workshop/state";
import { enc, query } from "../client";
import { human, title, useList, useStageRead } from "../state";
import { prose, useRetained, type Desk } from "./board";

const maxBytes=64*1024;
export type Slice={sliceText:string;byteOffset:number;totalBytes:number;nextByteOffset:number|null;matchByteOffset?:number|null};
type Summary={windowId:string;title:string;revision:number;byteSize:number;partCount:number;
  tokenEstimate:number;capacityTokens?:number;kind:"standing"|"window_desk"|"mux.artifact.part";isColdArchive:boolean};
type Part={partId:string;path:string;byteSize:number;isColdArchive:boolean};
type Detail={meta:Summary & {partId?:string;parts?:Part[];nextCursor?:string|null};
  initialSlice?:Slice;items?:{entryId:number;preview:string;tokens:number}[];nextCursor?:string|null};
type Position={offset:number;search?:string};

export function useRevisionChoice(key:string,latest:number) {
  const [choice,set]=useRetained<{mode:"sticky_pinned"|"follow_latest";revision?:number}>(key,{mode:"follow_latest"});
  const pinned=choice.mode==="sticky_pinned";
  const revision=pinned && choice.revision!=null ? choice.revision : latest;
  const pin=(value:number)=>set({mode:"sticky_pinned",revision:value});
  const follow=()=>set({mode:"follow_latest"});
  const controls=<div class="row">
    <button disabled={!revision} aria-pressed={pinned} onClick={()=>pin(revision)}>Pin v{revision}</button>
    {pinned && latest>revision && <small role="status">Newer revision available · v{latest}</small>}
    <button aria-pressed={!pinned} onClick={follow}>Follow latest</button>
  </div>;
  return {revision,controls,pin,follow,pinned};
}

export function displaySlice(page:Slice) {
  const text=page.sliceText;
  if (!page.byteOffset && page.nextByteOffset===null && text.trimStart().startsWith("{")) {
    try {
      const data:unknown=JSON.parse(text);
      if (data && typeof data==="object") {
        if ("text" in data && typeof data.text==="string") return data.text;
        if ("content" in data && typeof data.content==="string") return data.content;
      }
    } catch (error) {
      // Free-form notes can start with a brace. Keep their literal contents.
      if (!(error instanceof SyntaxError)) throw error;
    }
  }
  return text;
}

export function PagedText({route,revision,takeId,partId,initial,cold,searchable=false}:{
  route:string;revision:number;takeId?:string;partId?:string;initial?:Slice;cold?:boolean;searchable?:boolean;
}) {
  const [trail,set]=useState<Position[]>([]);
  const [jump,change]=useState(""),[term,find]=useState("");
  const pos=trail.at(-1);
  const read=useStageRead<Slice>(initial && !pos ? undefined : query(route,{
    revision:revision>0 ? revision : undefined,partId,takeId,byteOffset:pos?.offset ?? 0,
    q:pos?.search,maxBytes:partId!=null ? maxBytes : undefined,
  }),undefined,0,true);
  const page=pos ? read.data : initial ?? read.data;
  function move(offset:number,search?:string) {
    set([...trail,{offset,search}]);
    change("");
  }
  const previous=trail.length>0 && <button onClick={()=>set(trail.slice(0,-1))}>Previous slice</button>;
  if (!page) return <><ReadStatus label="Window slice" {...read}/>{previous}</>;
  const next=page.nextByteOffset;
  const search=term.trim();
  return <section class="stack live-page">
    {(cold || page.totalBytes>4*maxBytes) && <strong>Cold Archive (Paged View)</strong>}
    <small>Bytes {page.byteOffset.toLocaleString()} – {(next ?? page.totalBytes).toLocaleString()} · {page.totalBytes.toLocaleString()} total</small>
    {searchable && <form class="row" onSubmit={e=>{e.preventDefault();if (search) move(0,search);}}>
      <input type="search" aria-label="Search this part" placeholder="Find in this part" value={term} maxLength={256}
        onInput={e=>find(e.currentTarget.value)}/>
      <button disabled={!search}>Find</button>
      {pos?.search && page.matchByteOffset!=null && page.matchByteOffset+1<page.totalBytes &&
        <button type="button" onClick={()=>move(page.matchByteOffset!+1,pos.search)}>Find next</button>}
      {page.matchByteOffset===null && <small role="status">No more matches.</small>}
    </form>}
    {(trail.length>0 || next!=null || page.totalBytes>maxBytes) && <form class="row" onSubmit={e=>{
      e.preventDefault();if (jump && Number.isSafeInteger(+jump)) move(+jump);
    }}>
      <input type="number" inputMode="numeric" aria-label="Jump to byte" min="0" max={page.totalBytes}
        placeholder="Byte offset" value={jump} onInput={e=>change(e.currentTarget.value)}/>
      <button disabled={!jump}>Jump</button>
    </form>}
    <p class="st-prose live-copy">{prose(displaySlice(page)) || "This page is empty."}</p>
    <div class="row">{previous}{next!=null && <button onClick={()=>move(next)}>Next slice</button>}</div>
  </section>;
}

function Contents({item,revision}:{item:Summary;revision:number}) {
  const pages=usePages(),[part,select]=useState<string>(),[filter,set]=useState("");
  const standing=item.kind==="standing";
  const path="windows/"+enc(item.windowId);
  const read=useStageRead<Detail>(query(path,{revision:revision || undefined,limit:25,cursor:pages.cursor,maxBytes,q:filter.trim()}),undefined,filter ? 180 : 0,true);
  const data=read.data;
  const key=part ?? data?.meta.partId ?? item.windowId;
  const parts=data?.meta.parts;
  return <section class="stack">
    {standing && <input type="search" value={filter} placeholder="Search entries" aria-label="Search window entries"
      onInput={e=>{set(e.currentTarget.value);select(undefined);pages.reset();}}/>}
    {!data ? <ReadStatus label="Window contents" {...read}/> : <>
      <small>{data.meta.tokenEstimate?.toLocaleString()} {data.meta.capacityTokens ? " / "+data.meta.capacityTokens.toLocaleString() : ""} tokens</small>
      {standing && !data.items?.length && <p>No matching entries.</p>}
      {standing && data.items?.map((entry,i)=><button key={entry.entryId} aria-pressed={part===String(entry.entryId)}
        onClick={()=>select(String(entry.entryId))}>{human(entry.preview,"Entry "+(i+1))} · {entry.tokens} tokens</button>)}
      {parts?.map((p,i)=><button key={p.path} aria-pressed={p.path===key || p.partId===key}
        onClick={()=>select(p.path)}>{human(p.partId,"Part "+(i+1))} · {p.byteSize.toLocaleString()} bytes</button>)}
      <PageButtons {...pages} move={cursor=>{pages.move(cursor);select(undefined);}}
        next={data.nextCursor ?? data.meta.nextCursor ?? null}/>
      {(!standing || part) && <PagedText key={key} route={path+"/slice"} revision={revision} partId={key}
        initial={part ? undefined : data.initialSlice} cold={data.meta.isColdArchive} searchable={!standing}/>}
    </>}
  </section>;
}

export function ContextWindows({desk}:{desk:Desk}) {
  const [filter,set]=useState("");
  const [choice,choose]=useRetained<Summary|undefined>(desk.memory+"window",undefined);
  const list=useList<Summary>("windows",{q:filter.trim(),limit:25},filter ? 180 : 0);
  const selected=choice && (list.data?.items.find(item=>item.windowId===choice.windowId) ?? choice);
  const revision=useRevisionChoice(desk.memory+"window-version:"+selected?.windowId,selected?.revision ?? 0);
  return <div class="stack">
    <h3>Context Windows</h3>
    <label>Find a seat or shared desk<input type="search" value={filter} maxLength={256}
      onInput={e=>{set(e.currentTarget.value);list.reset();}}/></label>
    {!list.data ? <ReadStatus label="Window directory" {...list}/> : <>
      <div class="live-picker stack">
        {list.data.items.map((item,i)=><button key={item.windowId} aria-pressed={selected?.windowId===item.windowId}
          onClick={()=>choose(item)}>{title(human(item.title,"Window "+(i+1)))} · v{item.revision}
          <small>{item.kind==="standing" ? "Session" : "Shared desk"} · {item.partCount} parts · {item.byteSize.toLocaleString()} bytes</small></button>)}
        {!list.data.items.length && <p>No matching windows.</p>}
      </div>
      {list.pagination}
    </>}
    {selected && <>
      <h4>{human(selected.title,"Selected window")} · v{revision.revision}</h4>
      {revision.controls}
      <Contents key={selected.windowId+":"+revision.revision} item={selected} revision={revision.revision}/>
    </>}
  </div>;
}
