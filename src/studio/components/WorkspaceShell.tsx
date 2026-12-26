// UX §§13.3, 13.8. The same workspace and drawer controls serve authored and installed packs.
import { useEffect,useState } from "preact/hooks";
import type { ComponentChildren } from "preact";
import { validateViewSpec, type Action, type Args, type NodeOf, type ViewNode } from "../../blueprints/viewspec";
import { ActionButton, ActionDrawer, Dialog, useView } from "./interactive-primitives";
import { MetricRow, ProgressBar } from "./core-primitives";
import { CycleDial } from "./expressive-primitives";
import { ReadStatus, useRead } from "../workshop/state";
import type { WorkspacePage } from "./workspace";

type Switch=(wholeWorld:boolean,office?:string)=>void;
function portfolio(page:WorkspacePage) {
  return page.spec?.nodes.find((n):n is NodeOf<"PortfolioHeader">=>n.type==="PortfolioHeader");
}
export function ScopeSwitcher({page,change}:{page:WorkspacePage & {povName?:string};change?:Switch}) {
  const {host}=useView();
  const scope=portfolio(page)?.scopeSwitcher;
  if (scope?.enabled===false || host.veil!=="open" || !page.povEntityId) return null;
  const template=scope?.povLabelTemplate ?? "My {title}";
  const name=page.povName?.trim();
  const mine=template.replace(/\(\$povName\)|\$povName|\{title\}/g,token=>token==="{title}" ? page.spec?.title ?? "world" :
    token.startsWith("(") ? name ? "("+name+")" : "" : name ?? "you").trim();
  return <label>Scope<select disabled={!change} value={page.wholeWorld?"world":"mine"}
    onChange={e=>change?.(e.currentTarget.value==="world")}>
    <option value="mine">{mine}</option><option value="world">{scope?.worldLabel ?? "Whole World"}</option>
  </select></label>;
}
export function ActingAs({page,change}:{page:WorkspacePage;change?:Switch}) {
  const acting=portfolio(page)?.actingAs;
  const grants=new Set<string>(acting?.enabled ? acting.grants : []);
  for (const ext of Object.values(page.extensions ?? {})) if (ext.status==="ok")
    for (const kind of ext.grants ?? []) grants.add(kind);
  const offices=page.offices?.filter(o=>!acting && !grants.size || o.grants?.some(k=>grants.has(k)));
  if (!offices?.length && !page.actingAsOfficeId) return null;
  return <label>Acting as<select disabled={!change} value={page.actingAsOfficeId ?? ""}
    onChange={e=>change?.(false,e.currentTarget.value || undefined)}>
    <option value="">{acting?.personalLabel ?? "Myself"}</option>{offices?.map(o=><option key={o.id} value={o.id}>{o.label}</option>)}
  </select></label>;
}
export function ToolbarActions({actions,primaryFirst=true}:{actions:Action[];primaryFirst?:boolean}) {
  const {readOnly}=useView();
  return !readOnly && actions.length ? <div class="ws-toolbar" role="group" aria-label="Actions">
    {actions.map((node,index)=>node.type==="VerbForm" ?
      <ActionDrawer key={node.verb+":"+node.triggerLabel} node={node} primary={primaryFirst && index===0}/> :
      <ActionButton key={node.verb+":"+node.label} node={node} primary={primaryFirst && index===0}/>)}
  </div> : null;
}
export function RowActions({actions}:{actions:Action[]}) {
  const {render,readOnly}=useView();
  return !readOnly && actions.length ? <details><summary>Actions</summary><div class="row">{render(actions)}</div></details> : null;
}
export function PortfolioHeader({node}:{node:NodeOf<"PortfolioHeader">}) {
  return <header>{node.hero && <><h3>{node.hero.label}</h3><strong class="ws-stat">{node.hero.value.toString()}</strong>
    {node.hero.subtitle && <p>{node.hero.subtitle}</p>}</>}{node.items.length>0 && <MetricRow node={{type:"MetricRow",items:node.items}}/>}</header>;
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
// Canvas toolbars arrive as adjacent action nodes inside the selected tab.
// Only a leading toolbar gets a primary action. Keep adjacent content together
// so the view renderer can still group clock dials.
function tabContents(children:ViewNode[],render:(nodes:ViewNode[])=>ComponentChildren) {
  const result:ComponentChildren[]=[];
  let actions:Action[]=[],content:ViewNode[]=[];
  function toolbar() {
    if (!actions.length) return;
    result.push(<ToolbarActions actions={actions} primaryFirst={result.length===0}/>);
    actions=[];
  }
  for (const child of children) {
    if (child.type==="ActionButton" || child.type==="VerbForm" || child.type==="ToolbarActions") {
      if (content.length) result.push(render(content));
      content=[];
      if (child.type==="ToolbarActions") actions.push(...child.actions);
      else actions.push(child);
    } else {
      toolbar();
      content.push(child);
    }
  }
  toolbar();
  if (content.length) result.push(render(content));
  return result;
}
export function TabGroup({node}:{node:NodeOf<"TabGroup">}) {
  const {render}=useView();
  const [id,select]=useState(()=>new URLSearchParams(location.hash.split("?")[1]).get("tab") ?? node.defaultTabId ?? "");
  useEffect(()=>{
    const open=(event:Event)=>{const target=(event as CustomEvent<string>).detail;if (node.tabs.some(t=>t.id===target)) select(target);};
    window.addEventListener("workspace-tab",open);
    return ()=>window.removeEventListener("workspace-tab",open);
  },[node.tabs]);
  const tab=node.tabs.find(t=>t.id===id) ?? node.tabs[0];
  return tab && <section class="stack">
    <nav class="ws-tabs" aria-label="Workspace sections">{node.tabs.map(t=>
      <button key={t.id} type="button" aria-pressed={tab===t} onClick={e=>{
        select(t.id);
        const b=e.currentTarget,bar=b.parentElement!;
        bar.scrollLeft+=b.getBoundingClientRect().left-bar.getBoundingClientRect().left-(bar.clientWidth-b.offsetWidth)/2;
      }}>{t.label}</button>)}</nav>
    <div key={tab.id} class="stack">{tabContents(tab.children,render)}</div>
  </section>;
}
function PageControls({pagination}:{pagination:NodeOf<"CardGrid">["pagination"]}) {
  const {host,composition}=useView();
  if (!pagination || !pagination.next && !composition?.previous) return null;
  return <nav class="row" aria-label="Collection pages">
    {composition?.previous && <button onClick={composition.previous}>Previous</button>}
    {pagination.next && <button onClick={()=>host.page(pagination.next!,host.asOfStateSeq)}>Next</button>}
  </nav>;
}
function CardDetails({id}:{id:string}) {
  const {render,composition,host}=useView();
  const [nodes,show]=useState<ViewNode[]>(),[failed,fail]=useState(false),[attempt,retry]=useState(0);
  useEffect(()=>{
    const controller=new AbortController();
    fail(false);
    void composition?.detail?.(id,controller.signal).then(spec=>{
      if (controller.signal.aborted) return;
      const result=validateViewSpec(spec,{runtimeBound:true,povEntityId:host.povEntityId,
        audiences:host.veil==="down"?["pov_actor"]:undefined});
      if (result.ok) show(result.value.nodes);
      else fail(true);
    }).catch(()=>{if (!controller.signal.aborted) fail(true);});
    return ()=>controller.abort();
  },[id,host.asOfStateSeq,attempt]);
  if (failed) return <p role="alert">Details couldn’t load. <button onClick={()=>retry(attempt+1)}>Retry</button></p>;
  return nodes ? <>{render(nodes)}</> : <p role="status">Loading details…</p>;
}
export function CardGrid({node}:{node:NodeOf<"CardGrid">}) {
  const {render,host,composition}=useView();
  const [id,inspect]=useState<string>();
  const selected=node.cards.find(c=>id && c.detailId===id);
  return node.cards.length ? <><div class="ws-grid">{node.cards.map(c=><article class="ws-panel stack" key={c.id}>
    {c.imageMediaId && host.illustration(c.imageMediaId)}<h3>{c.title}</h3>{c.subtitle && <small>{c.subtitle}</small>}
    {c.detailId && composition?.detail && <button onClick={()=>inspect(c.detailId)}>View details</button>}
    {c.entityId && <button onClick={()=>host.openEntity(c.entityId!)}>View profile</button>}
    {c.badge && <span class="pill" data-tone={c.badge.tone}>{c.badge.label}</span>}
    {c.body && <p>{c.body}</p>}{c.gauges?.map(g=><ProgressBar node={g}/>)}<RowActions actions={c.actions ?? []}/>
  </article>)}</div><PageControls pagination={node.pagination}/>
    {selected && id && <Dialog drawer title={selected.title} close={()=>inspect(undefined)}><CardDetails key={id} id={id}/></Dialog>}
  </> : <>{render([node.emptyNotice])}</>;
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
  const transfer=node.destinationArg==="toContainerId";
  function moveArgs(item:Board["items"][number],destination?:string,slot=false) {
    const args:Args={[node.itemArg ?? "itemId"]:item.id};
    if (transfer && item.containerId) args.fromContainerId=item.containerId;
    if (destination) args[slot ? node.slotArg ?? "slotId" : node.destinationArg ?? "containerId"]=destination;
    return args;
  }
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
    <RowActions actions={i.actions ?? []}/>{node.moveAction && !readOnly && <button onClick={()=>{search("");move(i.id);}}>{node.moveLabel ?? "Move to…"}</button>}
  </div>;
  const loose=node.items.filter(i=>!i.slotId && !containers.has(i.containerId ?? ""));
  return <section class="stack">
    {!!node.slots.length && <h3>Equipped</h3>}
    <div class="ws-grid">{node.slots.map(slot=>{
      const gear=node.items.filter(i=>i.slotId===slot.id);
      return <article class="ws-panel" key={slot.id}><h4>{slot.label}</h4>{gear.length?gear.map(item):<small>Free</small>}</article>;
    })}</div>
    <h3>Carried and stored</h3>
    <div class="ws-grid">{loose.length>0 && <article class="ws-panel"><h4>On person</h4>{loose.map(item)}</article>}
      {node.containers.map(c=>{
        const contents=node.items.filter(i=>!i.slotId && i.containerId===c.id);
        return <article class="ws-panel" key={c.id}><h4>{path(c.id).name}</h4>
          {c.presumedLensNote && <small>{c.presumedLensNote}</small>}
          {c.capacity!=null && c.used!=null && <ProgressBar node={{type:"ProgressBar",label:"Capacity",current:c.used,max:c.capacity,unit:c.unit}}/>}
          {contents.length ? contents.map(item) : <small>Empty</small>}
        </article>;
      })}</div>
    {chosen && node.moveAction && !readOnly && <Dialog drawer title={"Move "+chosen.label+" to…"} close={()=>move(undefined)}>
      <label>Find a destination<input type="search" value={query} onInput={e=>search(e.currentTarget.value)}/></label>
      <div class="stack">{[...node.containers.map(c=>({id:c.id,name:path(c.id).name,slot:false})),
        ...(!node.destinationArg || node.slotArg ? node.slots : []).map(s=>({id:s.id,name:s.label,slot:true}))].filter(d=>d.name.toLowerCase().includes(query.toLowerCase()) &&
          (d.slot ? chosen.slotId!==d.id : d.id!==chosen.containerId && !path(d.id).seen.has(chosen.id))).map(d=>{
        const action=withArgs(node.moveAction!,moveArgs(chosen,d.id,d.slot));
        return render([action.type==="VerbForm" ? {...action,triggerLabel:d.name} : {...action,label:d.name}]);
      })}</div>
      {node.moveAction.type==="VerbForm" && node.destinationArg && render([withArgs({...node.moveAction,
        triggerLabel:"Choose another destination…"},moveArgs(chosen))])}
    </Dialog>}
  </section>;
}
export function ClockAndTrackGrid({node}:{node:NodeOf<"ClockAndTrackGrid">}) {
  return <><section class="ws-grid">
    {node.clocks?.map(c=><CycleDial node={c}/>)}
    {node.tracks.map(t=><article key={t.id} class="ws-panel stack" data-tone={t.tone}>
      {t.kind==="clock" ? <CycleDial node={{type:"CycleDial",label:t.label,segments:t.max,filled:t.current,
        currentPhaseLabel:t.detail ?? t.unit ?? t.label,tone:t.tone}}/> :
        t.kind==="trait" || t.kind==="skill" ? <><h4>{t.label}</h4><strong class="ws-stat">{t.current} / {t.max} {t.unit}</strong></> :
        <ProgressBar node={{type:"ProgressBar",current:t.current,max:t.max,label:t.label,unit:t.unit}}/>}
      {t.kind!=="clock" && t.detail && <p>{t.detail}</p>}
      <ToolbarActions actions={t.actions ?? []}/>
    </article>)}
  </section><PageControls pagination={node.pagination}/></>;
}
type Deck=NodeOf<"ThreadedChannelDeck">;
function findDeck(nodes:ViewNode[],id:string):Deck|undefined {
  for (const node of nodes) {
    if (node.type==="ThreadedChannelDeck" && node.channels.some(c=>c.id===id)) return node;
    if (node.type==="WorkspaceShell" || node.type==="TabGroup") {
      const deck=findDeck(node.type==="WorkspaceShell" ? node.children : node.tabs.flatMap(t=>t.children),id);
      if (deck) return deck;
    }
  }
}
export function ThreadedChannelDeck({node}:{node:Deck}) {
  const {mobile,render,readOnly,host,composition}=useView();
  const [device,filter]=useState(""),[id,open]=useState(host.selectedId ?? ""),[term,search]=useState("");
  const devices=[...new Set(node.channels.flatMap(c=>c.device?[c.device]:[]))];
  const channels=node.channels.filter(c=>(!device || device===c.device) && c.label.toLowerCase().includes(term.toLowerCase()));
  const channel=channels.find(c=>c.id===id) ?? (!mobile && channels[0] || undefined);
  const target=channel && channel.id!=="broadcasts" && channel.id!==host.selectedId && composition?.detail ? channel.id : undefined;
  const read=useRead(async signal=>{
    if (!target) return;
    const spec=await composition!.detail!(target,signal);
    const result=validateViewSpec(spec,{runtimeBound:true,povEntityId:host.povEntityId,
      audiences:host.veil==="down" ? ["pov_actor"] : undefined});
    const deck=result.ok && findDeck(result.value.nodes,target);
    if (!deck) throw Error("Conversation unavailable.");
    return deck;
  },[target,host.asOfStateSeq,host.realityId,host.blueprintId,host.specId,host.povEntityId,host.actingAsOfficeId,host.veil,host.seatId]);
  const deck=target ? read.data : node;
  const thread=deck?.messages.filter(m=>m.channelId===channel?.id);
  return <div class="ws-inbox" data-mobile={mobile}>
    {(!mobile || !channel) && <nav class="stack" aria-label="Inbox">
      {!!devices.length && <label>Device<select value={device} onChange={e=>{filter(e.currentTarget.value);open("");}}>
        <option value="">All devices</option>{devices.map(d=><option value={d}>{d}</option>)}</select></label>}
      <input type="search" aria-label="Search channels" placeholder="Filter threads…" value={term} onInput={e=>search(e.currentTarget.value)}/>
      {channels.map(c=><button key={c.id} aria-pressed={c===channel} onClick={()=>open(c.id)}>{c.label}
        {!!c.unread && <span class="pill">{c.unread} unread</span>}</button>)}
      {!channels.length && <p>No matching conversations.</p>}
    </nav>}
    {channel && <section class="stack" key={channel.id}>
      {mobile && <button onClick={()=>open("")}>{node.backLabel ?? "← Back to Inbox"}</button>}
      <h3>{channel.label}</h3><ToolbarActions actions={channel.actions ?? []}/>
      {!thread ? <ReadStatus {...read} label="Messages"/> :
      <div class="ws-thread stack">{thread.map(m=><article key={m.id} class="ws-panel" data-outgoing={m.outgoing}>
        <strong>{m.sender}</strong> <small>{m.time} {m.queued && "Queued for next turn"}</small><p>{m.body}</p><RowActions actions={m.actions ?? []}/>
      </article>)}{!thread.length && <p>No messages yet.</p>}</div>}
      {deck?.compose && channel.id!=="broadcasts" && !readOnly && render([withArgs(deck.compose,{[deck.channelArg ?? "channelId"]:channel.id})])}
    </section>}
  </div>;
}
