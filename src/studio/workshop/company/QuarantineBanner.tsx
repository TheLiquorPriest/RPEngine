// UX §13.8 and API §13.1. Read the count on entry. Only the review drawer
// loads override text, with a single explicit, append-only restoration path.
import { useMemo, useState } from "preact/hooks";
import { presentableDiff, type Change } from "@codemirror/merge";
import { branch, count, Dialog, id, PageButtons, Problem, query, ReadStatus, stamp,
  useAction, useGet, usePages, type StudioClient, type Story } from "../../system/controls";

type Item = {
  artifactId:string; layer:string; relPath:string; mode:string; quarantineReason:string;
  quarantinedAt:number; bytes:number; archivedContent?:string; shippedContent?:string|null; shippedMissing?:boolean;
};
type Archive = {total:number;items:Item[];nextCursor:string|null};

function Highlight({text,changes,side}:{text:string;changes:readonly Change[];side:"A"|"B"}) {
  let last=0;
  return <pre>{changes.map(change=>{
    const from=side==="A" ? change.fromA : change.fromB;
    const to=side==="A" ? change.toA : change.toB;
    const before=text.slice(last,from);
    last=to;
    return <>{before}<mark>{text.slice(from,to)}</mark></>;
  })}{text.slice(last)}</pre>;
}

function Comparison({item}:{item:Item}) {
  const {archivedContent:a,shippedContent:b}=item;
  const changes=useMemo(()=>a!=null && b!=null ? presentableDiff(a,b,{timeout:25}) : [],[a,b]);
  return <section class="stack">
    <h3>{item.relPath}</h3>
    <small>{item.layer} · {item.mode} · {count(item.bytes)} bytes · Archived {stamp(item.quarantinedAt)}</small>
    <div class="archive-comparison">
      <section><h4>Archived override</h4>
        {a!=null ? <Highlight text={a} changes={changes} side="A"/> : <p role="alert">Override text unavailable.</p>}
      </section>
      <section><h4>Shipped guidance</h4>
        {b!=null ? <Highlight text={b} changes={changes} side="B"/> :
          <p>{item.shippedMissing ? "No corresponding shipped file." : "Shipped text unavailable."}</p>}
      </section>
    </div>
  </section>;
}

function ArchiveDrawer({client,path,close,refresh}:{client:StudioClient;path:string;close():void;refresh():void}) {
  const [q,search]=useState("");
  const [selection,select]=useState<string>();
  const [saved,report]=useState("");
  const pages=usePages(),action=useAction();
  const read=useGet<Archive>(client,path+query({limit:10,includeContent:true,q:q.trim(),cursor:pages.cursor}),q ? 200 : 0);
  const page=read.data;
  const item=page?.items.find(row=>row.artifactId===selection) ?? page?.items[0];
  async function restore(row:Item) {
    const result=await client.write<{artifactId:string;restored:boolean;mode:string}>(path+"/"+id(row.artifactId)+"/restore",{mode:"append"});
    if (!result.restored || result.artifactId!==row.artifactId || result.mode!=="append") throw Error("Restore could not be confirmed.");
    report(row.relPath+" restored as an append supplement.");
    select(undefined);
    if (page?.items.length===1 && pages.previous) pages.move();
    else read.refresh();
    refresh();
  }
  return <Dialog drawer close={close} title="Review archive" busy={action.busy}>
    <div class="archive-review fields stack">
      <label>Search overrides<input type="search" disabled={action.busy} value={q} onInput={e=>{
        search(e.currentTarget.value);pages.reset();select(undefined);
      }}/></label>
      {saved && <p role="status">{saved}</p>}
      {!page ? <ReadStatus {...read} label="Archived overrides"/> : <>
        <strong>{count(page.total)} archived overrides</strong>
        <nav aria-label="Archived overrides" class="stack">
          {page.items.map(row=><button key={row.artifactId} disabled={action.busy}
            aria-pressed={row===item} onClick={()=>select(row.artifactId)}>{row.relPath} · {row.layer}</button>)}
          {!page.items.length && <p>{q ? "No matching overrides." : "No overrides remain on this page."}</p>}
        </nav>
        {!action.busy && <PageButtons {...pages} next={page.nextCursor} move={cursor=>{pages.move(cursor);select(undefined);}}/>}
        {item && <>
          <Comparison item={item}/>
          <p>This adds the archived text after the shipped guidance at the {item.layer} level.</p>
          <button disabled={action.busy || item.archivedContent==null} onClick={()=>void action.run(()=>restore(item))}>
            {action.busy ? "Restoring…" : "Restore as Append Supplement"}</button>
        </>}
      </>}
      <Problem error={action.error}/>
    </div>
  </Dialog>;
}

export function QuarantineBanner({client,story}:{client:StudioClient;story:Story}) {
  const path=branch(story)+"/guidance/quarantine";
  const summary=useGet<Archive>(client,path+query({limit:1}));
  const [dismissed,dismiss]=useState(false),[open,review]=useState(false);
  const total=summary.data?.total;
  return <>
    {summary.error && <ReadStatus {...summary} label="Guidance archive"/>}
    {!!total && !dismissed && <aside class="archive-banner row">
      <p>{count(total)} outdated 3.2.2 tool {total===1 ? "override was" : "overrides were"} safely archived — your effort settings and world prose were untouched</p>
      <button onClick={()=>review(true)}>Review archive</button>
      <button onClick={()=>dismiss(true)}>Dismiss</button>
    </aside>}
    {open && <ArchiveDrawer {...{path,client}} close={()=>review(false)} refresh={summary.refresh}/>}
  </>;
}
