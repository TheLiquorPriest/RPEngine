// UX §6.5 and API §6. Preview each committed continuity revision before selecting any follow-up edits.
import { useState } from "preact/hooks";
import type { RetconFence, LegacyTriggerFacetReadOnly } from "../../kernel/types";
import { Dialog } from "../components";
import { PageButtons, ReadStatus, useAction, usePages, useRead } from "../workshop/state";
import { explain } from "../workshop/http";
import { enc, type Lens } from "./reader";
import { Subjects } from "./WikiActivationSimulator";

type Base={base:string;lens:Lens;head:number;refresh():void};
interface SweepPage {headSeq:number;revId:string;nextCursor:string|null;candidates:{kind:string;id:string;text:string}[]}
function Sweep({base,lens,slug,head,close}:Base & {slug:string;close():void}) {
  const pages=usePages(),action=useAction(),path=base+"/wiki/retcon-sweep";
  const preview=useRead(signal=>lens.post<SweepPage>(path+"/preview",{slug,expectedHeadSeq:head,cursor:pages.cursor,limit:25},signal),
    [slug,head,pages.cursor]);
  const [draft,set]=useState<Record<string,string>>({}),data=preview.data;
  const choices=data?.candidates.flatMap(({kind,id})=>draft[kind+id] ? [{kind,id,disposition:draft[kind+id]}] : []);
  return <Dialog drawer title="Showrunner Retcon Sweep Preview · $0" close={close} busy={action.busy}>
    {!data ? <ReadStatus {...preview} label="Continuity check"/> : <>
      <p>Only selected memories, beliefs and notes on this page will change.</p>
      {!data.candidates.length && <p>No affected records found.</p>}
      {data.candidates.map(c=><label class="stack">{c.kind==="desk" ? "Private Desk" : c.kind==="belief" ? "Belief" : "Memory"} · {c.text}
        <select value={draft[c.kind+c.id] ?? ""} onChange={e=>set({...draft,[c.kind+c.id]:e.currentTarget.value})}>
          <option value="">Skip</option><option value="align">Align with truth</option>
          <option value="excise">Remove</option><option value="leave_unaware">Leave unaware</option>
        </select></label>)}
      <PageButtons {...pages} next={data.nextCursor}/>
      <button disabled={action.busy || !choices?.length} onClick={()=>void action.run(async()=>{
        await lens.post(path+"/apply",{slug,expectedHeadSeq:data.headSeq,revId:data.revId,choices});close();
      })}>Apply selected changes</button>
      {action.error && <p role="alert">{explain(action.error)}</p>}
    </>}
  </Dialog>;
}

export function Continuity(p:Base & {slug:string;body:string;latest:number;fence?:RetconFence}) {
  const {slug,base,head,lens}=p,f=p.fence?.retracted ? undefined : p.fence;
  const [editor,open]=useState(false),[claim,set]=useState(f?.supersededClaim ?? ""),[ids,link]=useState<readonly string[]>(f?.entityRefs ?? []);
  const [revision,review]=useState<number>(),action=useAction(),path=base+"/wiki/articles/"+enc(slug)+"/retcon-fence";
  const lint=!!claim.trim() && p.body.toLowerCase().includes(claim.toLowerCase());
  return <aside class="wiki-card stack">
    <strong>Continuity Retcon</strong>
    {f && <p><s>{f.supersededClaim}</s> → {f.canonicalTruth} · Turn #{f.effectiveTurnSeq}</p>}
    <div class="row"><button onClick={()=>open(true)}>{f ? "Edit" : "Create"} Retcon</button>
      {f && <button onClick={()=>review(head)}>Preview sweep · $0</button>}</div>
    {editor && <Dialog title="Continuity Retcon" close={()=>open(false)} busy={action.busy}>
      <form class="stack" onSubmit={e=>{
        e.preventDefault();
        const data=new FormData(e.currentTarget);
        void action.run(async()=>{
          const saved=await lens.post<{headSeq:number}>(path,{expectedHeadSeq:head,fenceId:f?.fenceId,
            supersededClaim:claim,canonicalTruth:data.get("truth"),visibility:data.get("visibility"),
            effectiveTurnSeq:Number(data.get("turn")),entityRefs:ids});
          open(false);review(saved.headSeq);
        });
      }}>
        <label>Superseded claim<textarea required value={claim} onInput={e=>set(e.currentTarget.value)}/></label>
        <label>Canonical truth<textarea name="truth" required defaultValue={f?.canonicalTruth}/></label>
        <label>Effective turn<input type="number" name="turn" min={0} required defaultValue={f?.effectiveTurnSeq ?? p.latest}/></label>
        <select name="visibility" aria-label="Visibility" defaultValue={f?.visibility ?? "behind_curtain"}>
          <option value="behind_curtain">Behind the Curtain</option><option value="public_continuity">Public continuity</option>
        </select>
        <Subjects base={base} lens={lens} selected={ids} change={link}/>
        {lint && <p data-tone="warn">The article still mentions the superseded claim. Review the wording when ready.</p>}
        <button disabled={action.busy}>Save and preview sweep</button>
        {f && <button type="button" disabled={action.busy} onClick={()=>void action.run(async()=>{
          await lens.post(path,{expectedHeadSeq:head},undefined,"DELETE");p.refresh();
        })}>Retract Retcon</button>}
        {action.error && <p role="alert">{explain(action.error)}</p>}
      </form>
    </Dialog>}
    {revision!=null && <Sweep {...p} head={revision} close={()=>{review(undefined);p.refresh();}}/>}
  </aside>;
}

type Match={slug:string;title:string;candidates:{entityId:string;name:string;kind:string}[]};
type BindPage={headSeq:number;bucket1Exact:Match[];bucket2Ambiguous:Match[];bucket3Conceptual:Match[];nextCursor:string|null};
export function BindingWizard(p:Base & {close():void;collectionId?:string}) {
  const {base,lens,collectionId}=p;
  const pages=usePages(),[q,find]=useState(""),[retire,toggle]=useState(false),[changed,mark]=useState(false);
  const path=base+"/wiki/bind-wizard",action=useAction();
  const read=useRead(signal=>lens.post<BindPage>(path+"/preview",{q,collectionId,cursor:pages.cursor,limit:25},signal),
    [base,collectionId,pages.cursor,q],q ? 180 : 0);
  const data=read.data;
  const apply=(bindings:object[])=>void action.run(async()=>{
    await lens.post(path+"/apply",{bindings,retire,expectedHeadSeq:data!.headSeq});mark(true);pages.reset();read.refresh();
  });
  return <Dialog title="Guided Graph-Binding Wizard" drawer close={()=>{p.close();if (changed) p.refresh();}} busy={action.busy}>
    <input type="search" value={q} aria-label="Find legacy entries" onInput={e=>{find(e.currentTarget.value);pages.reset();}}/>
    <label><input type="checkbox" checked={retire} onChange={()=>toggle(!retire)}/>Retire legacy triggers</label>
    {!data ? <ReadStatus {...read} label="Matches"/> : <div class="stack">
      <h3>Exact Bulk Bind ({data.bucket1Exact.length})</h3>
      {data.bucket1Exact.map(m=><p>{m.title} → {m.candidates[0].name}</p>)}
      <button disabled={!data.bucket1Exact.length || action.busy} onClick={()=>apply(data.bucket1Exact.map(m=>({slug:m.slug,entityId:m.candidates[0].entityId})))}>
        Bind exact matches on this page</button>
      <h3>Ambiguous Disambiguation ({data.bucket2Ambiguous.length})</h3>
      {data.bucket2Ambiguous.map(m=><article><h4>{m.title}</h4>{m.candidates.map(c=>
        <button disabled={action.busy} onClick={()=>apply([{slug:m.slug,entityId:c.entityId}])}>{c.name} · {c.kind}</button>)}</article>)}
      <h3>Conceptual / Tier-3 ({data.bucket3Conceptual.length})</h3>
      {data.bucket3Conceptual.map(m=><article><h4>{m.title}</h4>
        <button disabled={action.busy} onClick={()=>apply([{slug:m.slug,action:"keep_semantic_keyword"}])}>Keep keyword</button>
        <button disabled={action.busy} onClick={()=>apply([{slug:m.slug,action:"promote_tier3_shared_belief",tier3Scope:{scopeKind:"everyone"}}])}>Promote to Shared Belief</button>
      </article>)}
      <PageButtons {...pages} next={data.nextCursor}/>
      {changed && <small role="status">Bindings saved</small>}
    </div>}
    {action.error && <p role="alert">{explain(action.error)}</p>}
  </Dialog>;
}
export function LegacyTriggers({rule,base,lens,head,slug,refresh}:Base & {slug:string;rule:LegacyTriggerFacetReadOnly}) {
  const act=useAction();
  return <details><summary>Legacy Trigger Facet · Read only</summary>
    <p>{rule.retired ? "Retired" : rule.fallbackOnlyWhenUnbound ? "Fallback Only" : "Active"} · {rule.primaryKeys.join(", ")}</p>
    <p>{rule.secondaryKeys?.join(", ")} {rule.useRegex && " · Pattern matching"}</p>
    {!rule.retired && <button disabled={act.busy} onClick={()=>void act.run(async()=>{
      await lens.post(base+"/wiki/articles/"+enc(slug)+"/retire-legacy-triggers",{expectedHeadSeq:head});refresh();
    })}>Retire legacy triggers</button>}
    {act.error && <p role="alert">{explain(act.error)}</p>}
  </details>;
}
