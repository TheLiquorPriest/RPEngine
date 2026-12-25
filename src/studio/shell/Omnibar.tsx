// UX 10.2, API 6. Match only the current viewer's projected results. The
// listbox keeps keyboard focus in the input while moving its active option.
import { useEffect, useId, useState } from "preact/hooks";
import { Dialog } from "../components";
import { PageButtons, usePages, useRead } from "../workshop/state";
import { words } from "../workshop/http";
import { Panel, type Client } from "./lens";

export function Shortcuts({close,restricted}:{close():void;restricted:boolean}) {
  return <Dialog title="Keyboard shortcuts" close={close}>
    <dl class="shell-keys">
      <dt>⌘ / Ctrl + K</dt><dd>Search this story</dd>
      <dt>⌘ / Ctrl + F</dt><dd>Find in this story or article</dd>
      <dt>Esc</dt><dd>Close or leave the seat</dd>
      <dt>?</dt><dd>Keyboard shortcuts</dd>
      <dt>Alt + 1</dt><dd>Play</dd><dt>Alt + 2</dt><dd>World</dd>
      {!restricted && <><dt>Alt + 3</dt><dd>Stage</dd><dt>Alt + 4</dt><dd>Workshop</dd></>}
      <dt>Alt + A</dt><dd>Assistant</dd><dt>F6</dt><dd>Switch focus between Assistant and the story</dd>
    </dl>
  </Dialog>;
}
const surfaces={
  workspacesAndActions:"Workspaces & Actions",peoplePlacesBelongings:"People, Places & Belongings",
  wiki:"Wiki",worldSystemsRecords:"World Systems Records",chronicleTurns:"Chronicle Turns",
};
const keys=Object.keys(surfaces) as (keyof typeof surfaces)[];
type Hit={title:string;route:string};
type Bucket={items:Hit[];totalCount:number;viewAllRoute:string;nextCursor?:string};
type Reply=Record<keyof typeof surfaces,Bucket>;
type Props={home:string;base:string;client:Client;at?:number;realityId?:string;turn?:number;go(hash:string):void};
function withTurn(route:string,turn?:number) {
  if (turn==null) return route;
  const [path,q]=route.split("?"),params=new URLSearchParams(q);
  params.set("asOfTurnSeq",String(turn));
  return path+"?"+params;
}

export function SearchPage({params,home,base,client,at,realityId,turn,go}:Props & {params:URLSearchParams}) {
  const pages=usePages(),q=params.get("q") ?? "",bucket=keys.find(k=>k===params.get("omnibar"));
  const result=useRead(signal=>client.write<Reply>(base+"/omnibar",{q,realityId,asOfStateSeq:at,limitPerBucket:10,
    cursor:pages.cursor},signal),[client,base,at,realityId,q,pages.cursor]);
  const data=bucket && result.data?.[bucket];
  return <main class="wrap shell-page stack">
    <a href={withTurn(home+"/world",turn)}>← World</a>
    <h1>{bucket ? surfaces[bucket] : "Search"}</h1>
    {!data ? <Panel home={home} {...result}/> : <>
      <p>{data.totalCount} results {q && "for “"+q+"”"}</p>
      {data.items.map(hit=><button onClick={()=>go(withTurn(hit.route,turn))}>{words(hit.title,"View result")}</button>)}
      <PageButtons {...pages} next={data.nextCursor ?? null}/>
    </>}
  </main>;
}

export function Omnibar({home,base,at,realityId,turn,client,close,article,go}:Props & {article:boolean;close():void}) {
  const [query,edit]=useState(""),[active,set]=useState(0);
  const [bucket,filter]=useState(0);
  const grouped=!!home && !article;
  const term=query.trim(),id=useId();
  const result=useRead(async signal=>{
    if (!home || article) return;
    return client.write<Reply>(base+"/omnibar",{q:term,asOfStateSeq:at,realityId},signal);
  },[term,client,base,article,at,realityId],term?160:0);
  type Choice={title:string;run():void;more?:boolean};
  const groups:{title:string;options:Choice[]}[]=[];
  if (article) {
    const options:Choice[]=[];
    if (term) for (const line of document.querySelectorAll(".wiki-body article .wiki-prose > *")) {
      const text=line.textContent ?? "",index=text.toLowerCase().indexOf(term.toLowerCase());
      if (index>=0) options.push({title:text.slice(Math.max(0,index-45),index+130),run:()=>{
        close();requestAnimationFrame(()=>line.scrollIntoView({block:"center"}));
      }});
    }
    groups.push({title:"This article",options});
  } else if (!home) {
    const links=[["Worlds","#/worlds"],["Start a world","#/start"],["Assistant","#/assistant"],["System","#/system"]];
    groups.push({title:"Go to",options:links.filter(([name])=>name.toLowerCase().includes(term.toLowerCase()))
      .map(([title,path])=>({title,run:()=>go(path)}))});
  } else if (result.data) for (const key of keys) {
    if (bucket && keys[bucket-1]!==key) continue;
    const {items,totalCount,viewAllRoute}=result.data[key];
    const options:Choice[]=items.map(hit=>({title:words(hit.title,"View result"),run:()=>go(withTurn(hit.route,turn))}));
    if (totalCount>items.length) options.push({title:"View all "+totalCount+" in "+surfaces[key],more:true,
      run:()=>go(withTurn(viewAllRoute,turn))});
    groups.push({title:surfaces[key],options});
  }
  const choices=groups.flatMap(g=>g.options);
  const count=result.data ? keys.reduce((sum,key,i)=>sum+(!bucket || i===bucket-1 ? result.data![key].totalCount : 0),0) : choices.length;
  const current=choices[active]?id+"-"+active:undefined;
  useEffect(()=>{
    const option=current && document.getElementById(current),list=document.getElementById(id);
    if (!option || !list) return;
    const row=option.getBoundingClientRect(),box=list.getBoundingClientRect();
    if (row.bottom>box.bottom) list.scrollTop+=row.bottom-box.bottom;
    else if (row.top<box.top) list.scrollTop+=row.top-box.top;
  },[current,id]);
  let index=0;
  const title=article?"Find in this article":home?"Search this story":"Quick navigation";
  return <Dialog title={title} close={close}>
    <input class="shell-query" type="search" role="combobox" list={undefined} aria-label={title} aria-expanded="true" aria-autocomplete="list"
      aria-controls={id} aria-activedescendant={current} maxLength={512} autoFocus value={query}
      onInput={e=>{edit(e.currentTarget.value);set(0);}} onKeyDown={e=>{
        if (e.isComposing) return;
        if (e.key==="Tab" && grouped && !e.ctrlKey && !e.altKey && !e.metaKey) {
          filter(i=>(i+(e.shiftKey?keys.length:1))%(keys.length+1));
          set(0);
        } else if (e.key==="Escape") close();
        else if (e.key==="Enter") choices[active]?.run();
        else if ((e.key==="ArrowUp" || e.key==="ArrowDown") && choices.length)
          set((active+choices.length+(e.key==="ArrowUp"?-1:1))%choices.length);
        else return;
        e.preventDefault();
        e.stopPropagation();
      }}/>
    <small role="status" aria-live="polite" aria-atomic="true">
      {grouped && (bucket ? surfaces[keys[bucket-1]] : "All results")+" · Tab to filter"}
      {groups.length>0 && (grouped?" · ":"")+count+(count===1?" result":" results")}
    </small>
    {!groups.length && <Panel home={home} {...result}/>}
    <div class="shell-results" role="listbox" aria-label={title} id={id}>
      {groups.map(group=><section role="group" aria-label={group.title}>
        <h4>{group.title}</h4>
        {!group.options.length && <small>{article && !term?"Enter a phrase":"No matches"}</small>}
        {group.options.map(choice=>{
          const i=index++;
          return <div id={id+"-"+i} role="option" aria-selected={active===i} class={choice.more?"more-results":""}
            onMouseMove={()=>set(i)} onMouseDown={e=>e.preventDefault()} onClick={choice.run}>{choice.title}</div>;
        })}
      </section>)}
    </div>
  </Dialog>;
}
