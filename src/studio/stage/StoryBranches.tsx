// UX §6.4, API §§2 and 6. Walk only a keyset page, including detached fork points.
import { useState } from "preact/hooks";
import { PageButtons, usePages } from "../workshop/state";
import { collectionPage, type CollectionPage } from "../workshop/http";
import { DeltaStrip } from "../workshop/StoryTree";
import { enc, query } from "./client";
import { human, Status, useStage, useStageRead, useNarrowScreen } from "./state";

interface Branch { branchId:string;label:string;parentBranchId?:string;forkTurnSeq?:number;disposition:string;pinned:boolean }
interface Module {moduleId:string;label:string;estimatedTokens:number;enabled:boolean}
function Modules() {
  const {busy,save}=useStage(),pages=usePages();
  const modules=useStageRead<CollectionPage<Module>>(query("branch-modules",{cursor:pages.cursor,limit:25}));
  const page=modules.data && collectionPage(modules.data);
  return <section class="stack"><h3>Branch Modules</h3>
    {!page ? <Status label="Branch Modules" read={modules}/> : <>
      {!page.items.length && <p>No modules on this shelf.</p>}
      {page.items.map(m=><div class="row" key={m.moduleId}><strong>{m.label}</strong>
        <small>{m.estimatedTokens} estimated tokens · Spoiler-Safe</small>
        <button disabled={busy} onClick={()=>void save("branch-modules/"+enc(m.moduleId),{enabled:!m.enabled},
          m.enabled ? "Module disabled" : "Module enabled","PATCH")}>{m.enabled ? "Disable" : "Enable"}</button></div>)}
      <PageButtons {...pages} next={page.nextCursor}/>
    </>}
  </section>;
}
export function StoryBranches() {
  const {worldId,branchId,save,busy}=useStage(),pages=usePages();
  const root="/worlds/"+enc(worldId)+"/branches";
  const list=useStageRead<CollectionPage<Branch>>(query(root,{cursor:pages.cursor,limit:50}));
  const narrow=useNarrowScreen("(max-width: 767px)");
  const [q,find]=useState(""),[left,choose]=useState(branchId),[right,compare]=useState("");
  const delta=useStageRead<Record<string,number>>(right && left!==right ? query(root+"/compare",{left,right}) : undefined);
  const page=list.data && collectionPage(list.data);
  const rows=page?.items ?? [],selected=new Set(rows.map(b=>b.branchId));
  const tree:{b:Branch;level:number}[]=[];
  function append(b:Branch,level:number) {
    if (!selected.delete(b.branchId)) return;
    if (b.label.toLowerCase().includes(q.trim().toLowerCase())) tree.push({b,level});
    rows.filter(child=>child.parentBranchId===b.branchId).forEach(child=>append(child,level+1));
  }
  rows.filter(b=>!b.parentBranchId || !selected.has(b.parentBranchId)).forEach(b=>append(b,0));
  return <section class="stack">
    <h3>{narrow ? "Branch Ancestry List" : "Story Tree"}</h3>
    <input type="search" aria-label="Search branches" placeholder="Find a branch on this page" value={q} onInput={e=>find(e.currentTarget.value)}/>
    {!list.data ? <Status label="Branches" read={list}/> : <>
      <div class="st-tree" role="list">{tree.map(({b,level})=><div class="row" role="listitem" key={b.branchId}
        style={{marginInlineStart:Math.min(narrow ? 4 : 14,level)*(narrow ? 10 : 26)+"px"}}>
        <a href={"#/w/"+enc(worldId)+"/b/"+enc(b.branchId)+"/play"}>{human(b.label)}</a>
        <small>{b.forkTurnSeq!=null && "Turn #"+b.forkTurnSeq+" · "}{b.disposition==="rehearsal" ? "Rehearsal" : b.disposition}</small>
        <button disabled={busy} aria-pressed={b.pinned} onClick={()=>void save(root+"/"+enc(b.branchId),{pinned:!b.pinned},"Pin updated","PATCH")}>
          {b.pinned ? "★ Unpin" : "☆ Pin"}</button>
        {b.branchId!==branchId && b.disposition!=="rehearsal" && <button disabled={busy} onClick={()=>void save(root+"/"+enc(b.branchId),
          {archived:b.disposition!=="archived"},"Branch updated","PATCH")}>{b.disposition==="archived" ? "Restore" : "Archive"}</button>}
      </div>)}</div>
      <PageButtons {...pages} next={page?.nextCursor ?? null}/>
      <h3>Compare Two Branches</h3>
      <div class="row">{[left,right].map((value,i)=><select aria-label={i ? "Second branch" : "First branch"}
        value={value} onChange={e=>(i ? compare : choose)(e.currentTarget.value)}>
        <option value="">Choose a branch</option>{rows.map(b=><option value={b.branchId}>{b.label}</option>)}
      </select>)}</div>
      {left && right && left!==right && (delta.data ? <DeltaStrip diff={delta.data}/> :
        <Status label="Branch changes" read={delta}/>)}
    </>}
    <Modules/>
  </section>;
}
