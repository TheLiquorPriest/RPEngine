// UX §13.3. The same workspace and drawer controls serve authored and installed packs.
import { useState } from "preact/hooks";
import type { ComponentChildren } from "preact";
import type { Action, Args, NodeOf, ViewNode } from "../../blueprints/viewspec";
import { Dialog, useView } from "./interactive-primitives";
import { MetricRow, ProgressBar } from "./core-primitives";
import { CycleDial } from "./expressive-primitives";
import type { WorkspacePage } from "./workspace";

type Switch=(wholeWorld:boolean,office?:string)=>void;
export function ScopeSwitcher({page,change}:{page:WorkspacePage;change?:Switch}) {
  const {host}=useView();
  if (host.veil!=="open" || !page.povEntityId) return null;
  return <label>Scope<select disabled={!change} value={page.wholeWorld?"world":"mine"}
    onChange={e=>change?.(e.currentTarget.value==="world")}>
    <option value="mine">My {page.spec?.title ?? "world"}</option><option value="world">Whole World</option>
  </select></label>;
}
export function ActingAs({page,change}:{page:WorkspacePage;change?:Switch}) {
  if (!page.offices?.length) return null;
  return <label>Acting as<select disabled={!change} value={page.actingAsOfficeId ?? ""}
    onChange={e=>change?.(false,e.currentTarget.value || undefined)}>
    <option value="">Myself</option>{page.offices.map(o=><option key={o.id} value={o.id}>{o.label}</option>)}
  </select></label>;
}
export function ToolbarActions({actions}:{actions:Action[]}) {
  const {render,readOnly}=useView();
  return !readOnly && actions.length ? <div class="row ws-actions" role="group" aria-label="Actions">{render(actions)}</div> : null;
}
export function RowActions({actions}:{actions:Action[]}) {
  const {render,readOnly}=useView();
  return !readOnly && actions.length ? <details><summary>Actions</summary><div class="row">{render(actions)}</div></details> : null;
}
export function PortfolioHeader({node}:{node:NodeOf<"PortfolioHeader">}) {
  return <header><MetricRow node={{...node,type:"MetricRow"}}/></header>;
}
export function WorkspaceShell({page,change,nodes,children}:{page?:WorkspacePage;change?:Switch;nodes:ViewNode[];children?:ComponentChildren}) {
  const {render,host}=useView();
  const actions=nodes.filter((n):n is Action=>n.type==="ActionButton" || n.type==="VerbForm");
  const rest=nodes.filter(n=>n.type!=="ActionButton" && n.type!=="VerbForm");
  return <section class="ws-shell stack">
    {page && <div class="ws-controls row"><ScopeSwitcher page={page} change={change}/><ActingAs page={page} change={change}/></div>}
    {children}
    <div class="stack" key={JSON.stringify([page?.specId,host.povEntityId,host.actingAsOfficeId,page?.wholeWorld])}>
      <ToolbarActions actions={actions}/>{render(rest)}
    </div>
  </section>;
}
export function TabGroup({node}:{node:NodeOf<"TabGroup">}) {
  const {render}=useView();
  const [id,select]=useState("");
  const tab=node.tabs.find(t=>t.id===id) ?? node.tabs[0];
  return tab && <section class="stack">
    <nav class="ws-tabs" aria-label="Workspace sections">{node.tabs.map(t=>
      <button key={t.id} type="button" aria-pressed={tab===t} onClick={e=>{
        select(t.id);
        const b=e.currentTarget,bar=b.parentElement!;
        bar.scrollLeft+=b.getBoundingClientRect().left-bar.getBoundingClientRect().left-(bar.clientWidth-b.offsetWidth)/2;
      }}>{t.label}</button>)}</nav>
    <div key={tab.id} class="stack">{render(tab.children)}</div>
  </section>;
}
export function CardGrid({node}:{node:NodeOf<"CardGrid">}) {
  const {render,host}=useView();
  return node.cards.length ? <div class="ws-grid">{node.cards.map(c=><article class="ws-panel stack" key={c.id}>
    {c.imageMediaId && host.illustration(c.imageMediaId)}<h3>{c.title}</h3>{c.subtitle && <small>{c.subtitle}</small>}
    <p>{c.body}</p><RowActions actions={c.actions ?? []}/>
  </article>)}</div> : <>{render([node.emptyNotice])}</>;
}

export function withArgs(action:Action,args:Args):Action {
  return action.type==="VerbForm" ? {...action,defaults:{...action.defaults,...args}} : {...action,args:{...action.args,...args}};
}
type Board=NodeOf<"TransferAndSlotBoard">;
export function TransferAndSlotBoard({node}:{node:Board}) {
  const {render,readOnly}=useView();
  const [moving,move]=useState<string>(),[query,search]=useState("");
  const chosen=node.items.find(i=>i.id===moving);
  const containers=new Map(node.containers.map(c=>[c.id,c]));
  const path=(id:string)=>{
    const names:string[]=[],seen=new Set<string>();
    let entry=containers.get(id);
    while (entry && !seen.has(entry.id)) {
      seen.add(entry.id);names.unshift(entry.label);
      entry=entry.parentId ? containers.get(entry.parentId) : undefined;
    }
    return {name:names.join(" › "),seen};
  };
  const item=(i:Board["items"][number])=><div key={i.id} class="row ws-item">
    <span>{i.label}{i.quantity!=null && " × "+i.quantity}{i.detail && <small>{i.detail}</small>}</span>
    {node.moveAction && !readOnly && <button onClick={()=>{search("");move(i.id);}}>Move to…</button>}
  </div>;
  const loose=node.items.filter(i=>!i.slotId && !containers.has(i.containerId ?? ""));
  return <section class="stack">
    <h3>Equipped</h3>
    <div class="ws-grid">{node.slots.map(slot=>{
      const gear=node.items.filter(i=>i.slotId===slot.id);
      return <article class="ws-panel" key={slot.id}><h4>{slot.label}</h4>{gear.length?gear.map(item):<small>Free</small>}</article>;
    })}</div>
    <h3>Carried and stored</h3>
    <div class="ws-grid">{loose.length>0 && <article class="ws-panel"><h4>On person</h4>{loose.map(item)}</article>}
      {node.containers.map(c=>{
        const contents=node.items.filter(i=>!i.slotId && i.containerId===c.id);
        return <article class="ws-panel" key={c.id}><h4>{path(c.id).name}</h4>
          {c.capacity!=null && c.used!=null && <ProgressBar node={{type:"ProgressBar",label:"Capacity",current:c.used,max:c.capacity,unit:c.unit}}/>}
          {contents.length ? contents.map(item) : <small>Empty</small>}
        </article>;
      })}</div>
    {chosen && node.moveAction && !readOnly && <Dialog drawer title={"Move "+chosen.label+" to…"} close={()=>move(undefined)}>
      <label>Find a destination<input type="search" value={query} onInput={e=>search(e.currentTarget.value)}/></label>
      <div class="stack">{[...node.containers.map(c=>({id:c.id,name:path(c.id).name,slot:false})),
        ...node.slots.map(s=>({id:s.id,name:s.label,slot:true}))].filter(d=>d.name.toLowerCase().includes(query.toLowerCase()) &&
          (d.slot ? chosen.slotId!==d.id : d.id!==chosen.containerId && !path(d.id).seen.has(chosen.id))).map(d=>{
        const action=withArgs(node.moveAction!,{[node.itemArg ?? "itemId"]:chosen.id,
          [d.slot ? node.slotArg ?? "slotId" : node.destinationArg ?? "containerId"]:d.id});
        return render([action.type==="VerbForm" ? {...action,triggerLabel:d.name} : {...action,label:d.name}]);
      })}</div>
    </Dialog>}
  </section>;
}
export function ClockAndTrackGrid({node}:{node:NodeOf<"ClockAndTrackGrid">}) {
  return <section class="ws-grid">
    {node.clocks?.map(c=><CycleDial node={c}/>)}
    {node.tracks.map(t=><article key={t.id} class="ws-panel stack" data-tone={t.tone}>
      {t.kind==="clock" ? <CycleDial node={{type:"CycleDial",label:t.label,segments:t.max,filled:t.current,
        currentPhaseLabel:t.detail ?? t.unit ?? t.label,tone:t.tone}}/> :
        t.kind==="trait" || t.kind==="skill" ? <><h4>{t.label}</h4><strong class="ws-stat">{t.current} / {t.max} {t.unit}</strong></> :
        <ProgressBar node={{type:"ProgressBar",current:t.current,max:t.max,label:t.label,unit:t.unit}}/>}
      {t.kind!=="clock" && t.detail && <p>{t.detail}</p>}
      <ToolbarActions actions={t.actions ?? []}/>
    </article>)}
  </section>;
}
export function ThreadedChannelDeck({node}:{node:NodeOf<"ThreadedChannelDeck">}) {
  const {mobile,render,readOnly}=useView();
  const [device,filter]=useState(""),[id,open]=useState(""),[term,search]=useState("");
  const devices=[...new Set(node.channels.flatMap(c=>c.device?[c.device]:[]))];
  const channels=node.channels.filter(c=>(!device || device===c.device) && c.label.toLowerCase().includes(term.toLowerCase()));
  const channel=channels.find(c=>c.id===id) ?? (!mobile && channels[0] || undefined);
  const thread=node.messages.filter(m=>m.channelId===channel?.id);
  return <div class="ws-inbox" data-mobile={mobile}>
    {(!mobile || !channel) && <nav class="stack" aria-label="Inbox">
      {!!devices.length && <label>Device<select value={device} onChange={e=>{filter(e.currentTarget.value);open("");}}>
        <option value="">All devices</option>{devices.map(d=><option value={d}>{d}</option>)}</select></label>}
      <input type="search" aria-label="Search channels" value={term} onInput={e=>search(e.currentTarget.value)}/>
      {channels.map(c=><button key={c.id} aria-pressed={c===channel} onClick={()=>open(c.id)}>{c.label}
        {!!c.unread && <span class="pill">{c.unread} unread</span>}</button>)}
      {!channels.length && <p>No matching conversations.</p>}
    </nav>}
    {channel && <section class="stack" key={channel.id}>
      {mobile && <button onClick={()=>open("")}>← Back to Inbox</button>}
      <h3>{channel.label}</h3>
      <div class="ws-thread stack">{thread.map(m=><article key={m.id} class="ws-panel" data-outgoing={m.outgoing}>
        <strong>{m.sender}</strong> <small>{m.time} {m.queued && "Queued for next turn"}</small><p>{m.body}</p>
      </article>)}{!thread.length && <p>No messages yet.</p>}</div>
      {node.compose && !readOnly && render([withArgs(node.compose,{[node.channelArg ?? "channelId"]:channel.id})])}
    </section>}
  </div>;
}
