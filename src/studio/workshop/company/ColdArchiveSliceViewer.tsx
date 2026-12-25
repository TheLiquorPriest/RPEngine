// UX §7.3 and API §11. Keep only one UTF-8 page and a stack of seek
// positions. A conflicting save leaves that exact range and the draft intact.
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { count, Dialog, Problem, query, ReadStatus, useAction, useRead, type StudioClient } from "../../system/controls";
import { useUnsavedChanges } from "../../shell/SheetStack";
import { byteLength, sliceBytes, type WindowEdit, type WindowDetail, type WindowSlice } from "../client";

type Position={byteOffset:number; q?:string};
type Props={
  client:StudioClient; path:string; revision:number; initial?:WindowSlice; partId?:string;
  cold:boolean; searchable:boolean; curate?(edit:WindowEdit,expectedRevision?:number):Promise<void>;
};

type Range={revision:number;page:WindowSlice};
function Compare({client,path,partId,offset,adopt}:Pick<Props,"client"|"path"|"partId"> & {
  offset:number;adopt(latest:Range):void;
}) {
  const read=useRead(signal=>client.get<WindowDetail>(path+query({
    partId,byteOffset:offset,maxBytes:sliceBytes,limit:1,
  }),signal),[client,path,partId,offset]);
  const current=read.data;
  return <section class="stack"><h4>Current text at this offset</h4>
    {current?.initialSlice ? <>
      <pre>{current.initialSlice.sliceText}</pre>
      <p>Check both ends of this page. Other changes can move text across the page boundary.</p>
      <button onClick={()=>adopt({page:current.initialSlice!,revision:current.meta.revision})}>
        Compare my draft against v{current.meta.revision}</button>
      <button onClick={read.refresh}>Refresh comparison</button>
    </> : <ReadStatus {...read} label="Current text"/>}
  </section>;
}

export function ColdArchiveSliceViewer({client,path,revision,initial,partId,cold,searchable,curate}:Props) {
  const [positions,seek]=useState<Position[]>([]);
  const [term,search]=useState("");
  const [draft,edit]=useState<string>();
  const [archive,confirm]=useState(false);
  const [latest,adopt]=useState<Range>();
  const marker=useRef<HTMLElement>(null);
  const action=useAction();
  const position=positions.at(-1);
  const url=path+"/slice"+query({partId,revision:revision>0 ? revision : undefined,
    byteOffset:position?.byteOffset ?? 0,maxBytes:sliceBytes,q:position?.q});
  const read=useRead(signal=>!position && initial ? Promise.resolve(initial) : client.get<WindowSlice>(url,signal),
    [client,url,initial]);
  const page=read.data;
  const guard=useUnsavedChanges(draft!==undefined && draft!==page?.sliceText,action.busy);
  const base=latest?.page ?? page;
  useLayoutEffect(()=>{
    const mark=marker.current,box=mark?.parentElement;
    if (!mark || !box) return;
    box.scrollTop+=mark.getBoundingClientRect().top-box.getBoundingClientRect().top-box.clientHeight/3;
  },[page,draft]);
  function move(next?:Position) {
    guard(()=>{edit(undefined);adopt(undefined);seek(next ? [...positions,next] : positions.slice(0,-1));});
  }
  const match=page?.matchByteOffset;
  const bytes=page ? byteLength(page.sliceText) : 0;
  const hit=page && match!=null && position?.q ? page.sliceText.indexOf(position.q) : -1;
  const replacement=draft==null ? 0 : byteLength(draft);
  return <section class="stack archive-view" data-draft-owner>
    <h4>{cold || page && page.totalBytes>262144 ? "Cold Archive (Paged View)" : "Paged view"}</h4>
    {searchable && <form class="row" onSubmit={e=>{
      e.preventDefault();
      if (term) move({byteOffset:0,q:term});
    }}>
      <label>Search across pages<input type="search" maxLength={256} value={term}
        onInput={e=>search(e.currentTarget.value)}/></label>
      <button disabled={!term || action.busy}>Find from start</button>
      {match!=null && term===position?.q && <button type="button" disabled={action.busy}
        onClick={()=>move({byteOffset:match+byteLength(String.fromCodePoint(term.codePointAt(0)!)),q:term})}>
        Next match</button>}
    </form>}
    {!page ? <ReadStatus {...read} label="Window page"/> : <>
      <small>{count(page.byteOffset)}–{count(page.byteOffset+bytes)} of {count(page.totalBytes)} bytes ·
        {page.nextByteOffset===null && !page.byteOffset ? " Whole" : " Ranged"}</small>
      {position?.q && <p role="status">{match==null ? "No more matches." : "Match at byte "+count(match)}</p>}
      {draft===undefined ? <pre>{hit<0 ? page.sliceText : <>
        {page.sliceText.substring(0,hit)}<mark ref={marker}>{position!.q}</mark>{page.sliceText.substring(hit+position!.q!.length)}
      </>}</pre> : <div class={action.error ? "company-compare" : "stack"}>
        <label>Your replacement
          <textarea rows={14} value={draft} disabled={action.busy} onInput={e=>edit(e.currentTarget.value)}/>
          <small>{count(replacement)} of {count(sliceBytes)} bytes</small>
        </label>
        {latest ? <section><h4>Replacing the range from v{latest.revision}</h4><pre>{latest.page.sliceText}</pre></section> :
          action.error && <Compare {...{client,path,partId,adopt}} offset={page.byteOffset}/>}
      </div>}
      {curate && partId && <div class="row">
        {draft===undefined ? <>
          <button onClick={()=>edit(page.sliceText)}>Edit this slice</button>
          <button onClick={()=>confirm(true)}>Archive part</button>
        </> : <>
          <button class="primary" disabled={action.busy || replacement>sliceBytes || draft===base?.sliceText}
            onClick={()=>action.run(async ()=>{
              const selected=base!;
              try {
                await curate({action:"replace_slice",partId,text:draft,byteOffset:selected.byteOffset,
                  byteLength:byteLength(selected.sliceText)},latest?.revision ?? revision);
              } catch (error) {adopt(undefined);throw error;}
            })}>{action.busy?"Saving…":"Replace slice"}</button>
          <button disabled={action.busy} onClick={()=>{edit(undefined);adopt(undefined);}}>Discard edits</button>
        </>}
        {archive && <Dialog title="Archive the entire part?" close={()=>confirm(false)} busy={action.busy}>
          <p>This removes every page of this part from the shared desk.</p>
          <div class="row"><button disabled={action.busy} onClick={()=>confirm(false)}>Cancel</button>
            <button disabled={action.busy} onClick={()=>action.run(()=>curate({action:"archive_part",partId}))}>Archive part</button></div>
          <Problem error={action.error}/>
        </Dialog>}
      </div>}
      {!archive && !latest && <Problem error={action.error}/>}
    </>}
    <div class="row">
      {!!positions.length && <button disabled={action.busy} onClick={()=>move()}>Previous page</button>}
      {page?.nextByteOffset!=null && <button disabled={action.busy} onClick={()=>move({byteOffset:page.nextByteOffset!})}>Next page</button>}
    </div>
  </section>;
}
