// UX §§3.2–3.4, 10 and API §5. Choose a search audience before issuing
// the bounded request and discard its results whenever the viewer changes.
import { useState } from "preact/hooks";
import { Dialog } from "../components";
import { ReadStatus, useRead } from "../workshop/state";
import { headers, type Identity } from "./transport";

export function Shortcuts({close,restricted}:{close():void;restricted:boolean}) {
  return <Dialog title="Keyboard shortcuts" close={close}>
    <dl class="shell-keys">
      <dt>⌘ / Ctrl + K</dt><dd>Search this story</dd>
      <dt>⌘ / Ctrl + F</dt><dd>Find in this story or article</dd>
      <dt>Esc</dt><dd>Close or leave the seat</dd>
      <dt>?</dt><dd>Keyboard shortcuts</dd>
      <dt>Alt + 1</dt><dd>Play</dd>
      {!restricted && <><dt>Alt + 2</dt><dd>Stage</dd></>}
      <dt>Alt + 3</dt><dd>Wiki</dd>
      {!restricted && <><dt>Alt + 4</dt><dd>Workshop</dd><dt>Alt + A</dt><dd>Assistant</dd></>}
    </dl>
  </Dialog>;
}
type Hit = {chunkId:string;sourceKind:string;sourceId:string;titleOrHandle:string;snippet:string;turnSeq:number};
export function Omnibar({home,identity,close,article,restricted}:{
  home:string;identity:Identity;article:boolean;restricted:boolean;close():void;
}) {
  const [query,edit]=useState("");
  const term=query.trim();
  const result=useRead(async signal=>{
    if (!term || !home || article) return;
    const response=await fetch("/api/v1"+home.replace("#/w/","/worlds/").replace("/b/","/branches/")+"/search",
      {method:"POST",headers:headers(identity),signal,body:JSON.stringify({query:term,
        lens:identity.down?"spoiler_safe":"omniscient",branchScope:"current",limit:12})});
    if (!response.ok) throw Error("Search failed");
    return (await response.json()).items as Hit[];
  },[term,home,article,identity.down,identity.seatId],180);
  const links=home ? [["Play",home+"/play"],["Wiki",home+"/wiki"],
    ...restricted?[]:[["Stage",home+"/stage"],["Workshop",home+"/workshop"],["Assistant",home+"/assistant"]]] :
    [["Worlds","#/worlds"],["Start a world","#/start"],["Assistant","#/assistant"],["System","#/system"]];
  if (article) {
    // Search only the rendered projection, including its selected turn and lens.
    const hits:{line:Element;excerpt:string}[]=[];
    if (term) for (const line of document.querySelectorAll(".wiki-body article .wiki-prose > *")) {
      const text=line.textContent ?? "",index=text.toLowerCase().indexOf(term.toLowerCase());
      if (index>=0) hits.push({line,excerpt:text.slice(Math.max(0,index-45),index+130)});
      if (hits.length===12) break;
    }
    return <Dialog title="Find in this article" close={close}>
      <input type="search" aria-label="This article" autoFocus value={query} onInput={e=>edit(e.currentTarget.value)}/>
      {term && !hits.length && <p>No matches in this article.</p>}
      <div class="stack">{hits.map(({line,excerpt})=><button onClick={()=>{
        close();requestAnimationFrame(()=>line.scrollIntoView({block:"center"}));
      }}>{excerpt}</button>)}</div>
    </Dialog>;
  }
  return <Dialog title={home?"Search this story":"Quick navigation"} close={close}>
    <label class="stack">{!home?"Go to":identity.down?"Spoiler-safe results":"All layers"}
      <input type="search" maxLength={512} autoFocus value={query} onInput={e=>edit(e.currentTarget.value)} /></label>
    {(!term || !home) && <ul class="shell-results">{links.filter(([title])=>title.toLowerCase().includes(term.toLowerCase()))
      .map(([title,path])=><li><a href={path} onClick={e=>{e.preventDefault();location.hash=path;close();}}>{title}</a></li>)}</ul>}
    {home && term && (!result.data ? <ReadStatus label="Search" {...result}/> : !result.data.length ? <p>No matches.</p> :
      <ul class="shell-results">{result.data.map(hit=><li key={hit.chunkId}>
        <a href={home+(hit.sourceKind==="wiki" ? "/wiki/"+encodeURIComponent(hit.sourceId) : "/play?turn="+hit.turnSeq)}
          onClick={e=>{e.preventDefault();location.hash=e.currentTarget.hash;close();}}><strong>{hit.titleOrHandle || "Turn "+hit.turnSeq}</strong>
          <span>{hit.snippet.slice(0,220)}</span></a>
      </li>)}</ul>)}
  </Dialog>;
}
