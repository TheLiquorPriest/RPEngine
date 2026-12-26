// UX §7.3 and API §§6, 11. The same file, company and prompt editors
// serve both entry points. Inactive imports never become guidance on read.
import { useState } from "preact/hooks";
import { AgentsProfilesSection, FilesSection, PromptStudioSection } from "../../system";
import { branch, id, PageButtons, query, ReadStatus, Search, useGet, usePages, words, type Page } from "../../system/controls";
import { home } from "../../wiki/reader";
import { QuarantineBanner } from "./QuarantineBanner";
import { References } from "../References";
import type { Workspace } from "../WorkshopPosture";

const facets={
  atmosphere_voice:"Atmosphere & voice",
  locked_mystery_twist:"Locked mystery or twist",
  unreviewed_import_quarantine:"Unreviewed import · Quarantined",
};
type Article={slug:string; title:string; tier2Subfacet?:keyof typeof facets};
function TierTwo(p:Workspace) {
  const [q,search]=useState("");
  const pages=usePages();
  const read=useGet<Page<Article>>(p.client,branch(p.story)+"/wiki/articles"+
    query({lens:"omniscient",tier:"meta_secret",q:q.trim(),cursor:pages.cursor,limit:25}),q ? 200 : 0);
  return <section class="sys-card stack">
    <h2>Behind the Curtain</h2>
    <p>Review backstage material in the Living Wiki. Quarantined imports still need review.</p>
    <div class="row">{Object.values(facets).map(label=><span class="pill">{label}</span>)}</div>
    <Search label="Find backstage articles" value={q} change={v=>{search(v);pages.reset();}}/>
    {!read.data ? <ReadStatus {...read} label="Backstage articles"/> : <>
      {!read.data.items.length && <p>No matching backstage articles.</p>}
      {read.data.items.map(article=><div key={article.slug} class="row sys-line">
        <a href={home(p)+"/world/wiki/"+id(article.slug)}>{words(article.title,"Wiki article")}</a>
        <span class="pill">{article.tier2Subfacet ? facets[article.tier2Subfacet] : "Facet unassigned"}</span>
      </div>)}
      <PageButtons {...pages} next={read.data.nextCursor}/>
    </>}
  </section>;
}

export function GuidanceWorkflowsPane(p:Workspace) {
  const panels={workflows:"Guidance Files",company:"Role Roster",layers:"Prompt Cache Layers",archive:"Imported Reference",facets:"Behind the Curtain"};
  const current=p.focusId && Object.hasOwn(panels,p.focusId) ? p.focusId : "workflows";
  return <section class="stack">
    <h2>Guidance &amp; Workflows</h2>
    <QuarantineBanner {...p}/>
    <nav class="row" aria-label="Guidance & Workflows">{Object.entries(panels).map(([key,label])=>
      <button key={key} aria-pressed={current===key} onClick={()=>p.onNavigate(home(p)+"/workshop/guidance/"+key)}>
        {label}</button>)}</nav>
    {current==="workflows" && <FilesSection {...p}/>}
    {current==="company" && <AgentsProfilesSection {...p}/>}
    {current==="layers" && <PromptStudioSection {...p} inspector/>}
    {current==="archive" && <><span class="pill">Imported Reference · Inactive</span><References {...p}/></>}
    {current==="facets" && <TierTwo {...p}/>}
  </section>;
}
