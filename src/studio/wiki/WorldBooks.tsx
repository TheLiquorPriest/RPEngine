// UX §13.7 and API §13.1. A book and its switch are separate keyboard
// stops. Entry changes preserve the complete activation rule at the read cut.
import { useRef, useState } from "preact/hooks";
import type { NativeCanonActivation } from "../../kernel/types";
import { explain, words } from "../workshop/http";
import { useAction } from "../workshop/state";
import { CollectionForm, type Collection } from "./WikiActivationSimulator";
import { enc, query, type Lens } from "./reader";

type Policy=NativeCanonActivation["presencePolicy"];
export interface Entry {
  slug:string;title:string;enabled?:boolean;presencePolicy?:string;estimatedTokens?:number;
  keywords?:readonly string[];epistemicTier?:string;needsPublicReview?:boolean;collectionId?:string;
}
export const tiers={objective_truth:"Objective Truth",meta_secret:"Behind the Curtain",shared_belief:"Shared & Faction Belief"};
export const views={all:"All Entries",review:"Needs Public Review",retcons:"Retcons"};
export type View=keyof typeof views;
export const enabled=(b:Collection)=>b.enabled && !b.archived;

export function Activation({entry}:{entry:Entry}) {
  const [tone,label]=entry.epistemicTier==="meta_secret" ? ["warn","▲ Behind the Curtain"] :
    entry.presencePolicy==="always_active" ? ["info","● Always Active"] :
    entry.presencePolicy==="when_connected_to_scene" ? ["pos","◆ Keyword/Scene-Bound"] :
    entry.presencePolicy==="reference_only" ? ["muted","○ Reference Only"] : ["muted","Reader view"];
  return <span class="wiki-trigger" data-mark={tone}>{label}</span>;
}

function Switch({title,on,busy,toggle}:{title:string;on:boolean;busy:boolean;toggle():void}) {
  return <button type="button" class="wiki-switch" aria-label={"Enable "+title}
    aria-pressed={on} disabled={busy} onClick={toggle}>{on ? "ON" : "OFF"}</button>;
}
export function Books({rows,current,open,toggle,busy}:{
  rows:readonly Collection[];current?:string;open(book:Collection):void;toggle?:(book:Collection)=>void;busy:boolean;
}) {
  const active=rows.filter(enabled),inactive=rows.filter(book=>!enabled(book));
  function render(book:Collection) {
    return <div class="book-row" key={book.collectionId}>
      <button aria-pressed={book.collectionId===current} onClick={()=>open(book)}>
        <strong>{words(book.title,"World Book")}</strong>
        <small>{book.entryCount.toLocaleString()} entries · {book.activeTokens.toLocaleString()} active tokens</small>
        {book.reviewCount>0 && <small>Needs Public Review ({book.reviewCount})</small>}
      </button>
      {toggle && <Switch title={book.title} on={enabled(book)} busy={busy} toggle={()=>toggle(book)}/>}
    </div>;
  }
  return <>
    <h3>Active Books ({active.length})</h3>
    {active.map(render)}
    <details><summary>Archived / Inactive Books ({inactive.length})</summary>{inactive.map(render)}</details>
  </>;
}

export function Entries({rows,open,current,toggle,busy}:{
  rows:readonly Entry[];open(slug:string):void;current?:string;toggle?:(entry:Entry)=>void;busy:boolean;
}) {
  return <nav aria-label="Book entries">
    {rows.map(entry=><div class="book-row" key={entry.slug}>
      <button onClick={()=>open(entry.slug)} aria-current={current===entry.slug ? "page" : undefined}>
        <strong>{words(entry.title,"Article")}</strong>
        <Activation entry={entry}/>
        {!!entry.keywords?.length && <span class="row">
          {entry.keywords.slice(0,3).map(term=><small class="pill">{term}</small>)}
          {entry.keywords.length>3 && <small>+{entry.keywords.length-3}</small>}
        </span>}
        {entry.estimatedTokens!=null && <small>~{entry.estimatedTokens.toLocaleString()} tokens</small>}
      </button>
      {toggle && entry.enabled!=null && <Switch title={entry.title} on={entry.enabled} busy={busy} toggle={()=>toggle(entry)}/>}
    </div>)}
    {!rows.length && <p>No visible entries match this view.</p>}
  </nav>;
}

export function useBookActions({base,head,lens,refresh}:{base:string;head:number;lens:Lens;refresh():void}) {
  const action=useAction();
  const [notice,report]=useState("");
  const path=base+"/wiki/collections";
  const previous=useRef(new Map<string,Policy>());
  function triage(book:Collection,operation:"clear_review_queue"|"bulk_set_tier"|"enable_book"|"archive_book",tier?:string) {
    return action.run(async()=>{
      report("");
      const result=await lens.post<{updatedCount:number}>(path+"/"+enc(book.collectionId)+"/bulk-triage",
        {expectedHeadSeq:head,action:operation,tier});
      report(book.title+" · "+result.updatedCount.toLocaleString()+" entries updated.");
      refresh();
    });
  }
  function toggle(entry:Entry) {
    return action.run(async()=>{
      report("");
      const url=base+"/wiki/articles/"+enc(entry.slug);
      const {nativeActivation:rule}=await lens.get<{nativeActivation:NativeCanonActivation}>(
        url+query({lens:"omniscient",asOfStateSeq:head}),new AbortController().signal);
      if (!rule) throw Error("Cannot read this activation rule. Refresh the book.");
      const presencePolicy=entry.enabled ? "reference_only" : previous.current.get(entry.slug) ?? "when_connected_to_scene";
      await lens.post(url,{expectedHeadSeq:head,nativeActivation:{...rule,presencePolicy}},undefined,"PATCH");
      if (entry.enabled) previous.current.set(entry.slug,rule.presencePolicy);
      else previous.current.delete(entry.slug);
      report(entry.title+(entry.enabled ? " is now reference only." : " can now activate."));
      refresh();
    });
  }
  function form(book?:Collection) {
    return <CollectionForm {...{base,lens}} key={book?.collectionId} item={book} busy={action.busy}
      save={fields=>void action.run(async()=>{
        await lens.post(path+(book ? "/"+enc(book.collectionId) : ""),{...fields,expectedHeadSeq:head},undefined,book ? "PATCH" : "POST");
        report(book ? "Book saved." : "Book created.");refresh();
      })}/>;
  }
  const status=action.error ? <p role="alert">{explain(action.error)} <button onClick={()=>refresh()}>Refresh</button></p> :
    <small role="status">{action.busy ? "Updating…" : notice}</small>;
  return {busy:action.busy,status,form,toggle,triage};
}

export function BookHeader({book,actions}:{book:Collection;actions:ReturnType<typeof useBookActions>}) {
  const [menu,set]=useState<"review"|"tier">();
  return <div class="stack">
    <button aria-expanded={menu==="review"} onClick={()=>set(menu==="review" ? undefined : "review")}>
      Clear Review Queue for This Book</button>
    {menu==="review" && <>
      <p>Mark all {book.reviewCount} pending entries reviewed. Their visibility will stay the same.</p>
      <button disabled={actions.busy} onClick={()=>{set(undefined);void actions.triage(book,"clear_review_queue");}}>Confirm Clear Queue</button>
    </>}
    <button aria-expanded={menu==="tier"} onClick={()=>set(menu==="tier" ? undefined : "tier")}>Bulk Set Visibility</button>
    {menu==="tier" && <>
      <p>Apply to all {book.entryCount} entries and clear their review flags.</p>
      {Object.entries(tiers).map(([tier,label])=><button key={tier} disabled={actions.busy}
        onClick={()=>{set(undefined);void actions.triage(book,"bulk_set_tier",tier);}}>{label}</button>)}
    </>}
    <details><summary>Edit Book</summary>{actions.form(book)}</details>
  </div>;
}
