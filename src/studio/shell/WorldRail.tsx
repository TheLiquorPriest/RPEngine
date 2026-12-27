// UX 3–4, 10 and API 7. Keep the fixed World surfaces and mounted workspaces
// in one branch, with the same cut on the rail, record page and extensions.
import { useContext, useLayoutEffect, useRef, useState } from "preact/hooks";
import { Dialog, ViewSpecRenderer, type ViewHost, type WorkspacePage } from "../components";
import type { ObservableLiveTurnStore } from "../live-store";
import { readWorkspaceManifest, workspacePanels as siblings, type WorkspaceSummary as Summary } from "../components/reads";
import { StagePosture, type StageClient } from "../stage";
import { LivingWikiPosture } from "../wiki";
import { ReceiptInspector, branchPath, enc, home, query, type StudioScope } from "../wiki/reader";
import { PageButtons, useAction, usePages, useRead } from "../workshop/state";
import { explain, words } from "../workshop/http";
import type { ChangeReceipt, VerbPreview } from "../workshop/client";
import { Panel, PermissionDenied, Unavailable, type Client } from "./lens";
import { tokenMove } from "../play/tokenMove";
import { Receipts } from "./ReceiptPortal";

const slot="world.systems.workspace";
const core=[["map","Atlas & Maps"],["belongings","Belongings"],["cast","Cast"],["story","Story"],["wiki","Wiki"]];
type Legacy={items:Summary[];nextCursor:string|null;asOfStateSeq:number};
type Workspace=WorkspacePage & {asOfStateSeq:number};
// UX §14.1. Group tabs by workspace, preserving the Blueprint and spec
// of every deep link. Extension priority is resolved at the manifest cut.
const tile=(row:Summary)=>row.quickDockTile ?? row.studioBindings?.quickDockTile;
const order=(row:Summary)=>tile(row)?.order ?? Infinity;
function workspaces(rows:Summary[],titles?:Record<string,string>) {
  const groups=new Map<string,Summary[]>();
  for (const item of rows) {
    const id=tile(item)?.workspaceAppId ?? item.workspaceAppId ?? item.blueprintId;
    if (!groups.has(id)) groups.set(id,[]);
    groups.get(id)!.push(item);
  }
  return [...groups].map(([id,members])=>{
    members.sort((a,b)=>order(a)-order(b));
    const primary=members[0],binding=tile(primary),route=binding?.coreRoute;
    const override=titles?.[id];
    return {id,primary,members,core:route==="map" || route==="belongings" ? route : undefined,
      title:words(override ?? binding?.title ?? primary.title,"Workspace")};
  }).sort((a,b)=>order(a.primary)-order(b.primary));
}
interface Props {
  scope:StudioScope & {asOfTurnSeq?:number};client:Client;worldClient:StageClient;liveStore?:ObservableLiveTurnStore;sub?:string;focus?:string;at:number;turn?:number;latest:number;
  enter(id:string,name:string):void;jump():void;refresh():void;live():void;keyhole?:string;readOnly?:string;
  backToPlay():void;
  seat():void;params:URLSearchParams;specId?:string;recordId?:string;
}
async function manifest(client:Client,base:string,at:number,realityId:string|undefined,cursor:string|undefined,signal:AbortSignal) {
  try {
    const {rail,workspaceTitles}=await readWorkspaceManifest({asOfStateSeq:at,realityId,get:(path,s)=>client.get(base+path,s)},signal,cursor);
    return {rail,workspaceTitles,nextCursor:null,legacy:false};
  } catch (error) { if (!(error instanceof Unavailable)) throw error; }
  const data=await client.get<Legacy>(base+"/viewspecs/"+slot+query({asOfStateSeq:at,realityId,cursor,limit:50}),signal);
  if (data.asOfStateSeq!==at) throw Error("Workspace list changed");
  return {rail:data.items,nextCursor:data.nextCursor,legacy:true};
}
function section(route?:string) {
  return route==="atlas" ? "map" : route;
}
export function worldRoute(root:string,route:string,id?:string) {
  const sub=route==="conservation" ? "belongings" : route==="quests" ? "story" : route==="turns" ? "forensics" : section(route);
  return root+(core.some(([key])=>key===sub) ? "/world/" : "/stage/")+sub+(id?"/"+enc(id):"");
}
export function WorldRail(props:Props) {
  const {scope,client,worldClient,at,focus,enter,readOnly,turn,params}=props;
  const sub=section(props.sub);
  const {onNavigate}=scope,root=home(scope),base=branchPath(scope);
  const pages=usePages(),pin=useAction();
  const realityId=params.get("realityId") ?? undefined;
  const list=useRead(signal=>manifest(client,base,at,realityId,pages.cursor,signal),[client,base,at,realityId,pages.cursor]);
  const key="studio:favorites:"+root+":"+(scope.seatId ?? "owner");
  const [local,set]=useState<string[]>(()=>{
    try {const stored=JSON.parse(localStorage.getItem(key) ?? "[]");return Array.isArray(stored)?stored:[];}
    catch {return [];}
  });
  const favorite=(s:Summary)=>scope.veilOpen && !list.data?.legacy && s.favoritePinned!=null ?
    s.favoritePinned : local.includes(s.specId);
  async function toggle(s:Summary) {
    if (scope.veilOpen && !list.data?.legacy && s.favoritePinned!=null) {
      await client.write(base+"/blueprints/"+enc(s.blueprintId)+"/config",{favoritePinned:!favorite(s),expectedHeadSeq:at},undefined,"PATCH");
      props.refresh();
      list.refresh();
    } else {
      const next=favorite(s)?local.filter(id=>id!==s.specId):[...local,s.specId];
      localStorage.setItem(key,JSON.stringify(next));
      set(next);
    }
  }
  const groups=workspaces(list.data?.rail ?? [],list.data?.workspaceTitles);
  const rail=groups.filter(g=>!g.core).sort((a,b)=>Number(favorite(b.primary))-Number(favorite(a.primary)));
  // The path after a Core World home still identifies a place or belonging.
  // Resolve systems bookmarks against every mount, including the two Core homes.
  const paired=sub==="map" || sub==="belongings";
  const [blueprint,suffix]=paired ? [params.get("blueprintId") ?? undefined] : focus?.split(":",2) ?? [];
  const specId=paired ? params.get("specId") ?? undefined : suffix || props.specId;
  const recordId=suffix ? props.specId : props.recordId;
  const inspector=params.get("workspaceAppId");
  const active=inspector && sub==="systems" ? groups.find(g=>g.id===inspector && g.members.some(m=>m.blueprintId===blueprint)) ??
    groups.find(g=>g.members.some(m=>m.blueprintId===blueprint)) ?? groups.find(g=>g.id===inspector) : paired ? groups.find(g=>g.core===sub) :
    sub==="systems" ? (blueprint ? groups.find(group=>group.id===blueprint ||
      group.members.some(m=>m.blueprintId===blueprint)) ?? groups.find(g=>g.members.some(m=>m.specId===focus)) : rail[0]) : undefined;
  const homeSection=active?.core ?? sub;
  const fixedView=homeSection==="map" ? "floor-plans" : "inventory";
  const fixed=paired && (!!focus || params.get("view")===fixedView);
  const member=active?.members.find(m=>m.blueprintId===blueprint);
  const item=member ?? (paired && blueprint ? undefined :
    active?.members.find(m=>siblings(m).some(s=>s.specId===(specId ?? focus))) ?? active?.primary);
  const selected=specId ?? item?.specId;
  const tabs=active?.members.flatMap(m=>siblings(m).map(tab=>({...tab,blueprintId:m.blueprintId}))) ?? [];
  const mounts=useRef<HTMLDivElement>(null);
  useLayoutEffect(()=>{
    const container=mounts.current,link=container?.querySelector<HTMLElement>("[aria-current]");
    if (!container || !link) return;
    const box=container.getBoundingClientRect(),row=link.getBoundingClientRect();
    if (row.bottom>box.bottom) container.scrollTop+=row.bottom-box.bottom;
    else if (row.top<box.top) container.scrollTop-=box.top-row.top;
  },[active?.id,list.data]);
  const strip=useRef<HTMLElement>(null);
  useLayoutEffect(()=>{
    const bar=strip.current,tab=bar?.querySelector<HTMLElement>("[aria-current]");
    if (bar && tab && bar.scrollWidth>bar.clientWidth)
      bar.scrollLeft+=tab.getBoundingClientRect().left-bar.getBoundingClientRect().left-(bar.clientWidth-tab.offsetWidth)/2;
  },[fixed,item?.blueprintId,selected,list.data]);
  const panelVisible=tabs.some(tab=>tab.blueprintId===item?.blueprintId && tab.specId===selected);
  const noSystems=!rail.length && !pages.previous && !list.data?.nextCursor;
  const lens={asOfTurnSeq:turn,realityId};
  function link(path:string,view?:{blueprintId?:string;specId?:string;view?:string}) {
    return root+"/world/"+path+query({...lens,...view});
  }
  function panelLink(blueprintId:string,specId:string) {
    if (!active?.core) return link("systems/"+enc(blueprintId)+"/"+enc(specId));
    return link(active.core,blueprintId===active.primary.blueprintId && specId===active.primary.specId ?
      undefined : {blueprintId,specId});
  }
  const panel={home:root,refresh:list.refresh,turn,latest:props.latest,keyhole:props.keyhole,live:props.live};
  const unbound=!scope.seatId && !scope.veilOpen;
  const loading=unbound && list.error instanceof PermissionDenied ?
    <Panel {...panel} seat={props.seat}/> : <Panel {...panel} error={list.error}/>;
  const empty=turn!=null || props.keyhole ? <Panel {...panel} missing/> :
    <div class="callout"><h3>No active World Systems yet</h3>
      {scope.veilOpen && !readOnly && <button onClick={()=>onNavigate(root+"/workshop/blueprints")}>Create or import</button>}
    </div>;
  const picker=<nav aria-label="World" class="world-rail">
    <h2>Core World</h2>
    <div class="world-core">{core.map(([path,label])=>
      <a key={path} href={link(path)} aria-current={homeSection===path?"page":undefined}>{groups.find(g=>g.core===path)?.title ?? label}</a>)}</div>
    <div class="world-heading"><h2>World Systems</h2><button onClick={props.jump} aria-label="Jump to a world system">⌘K</button></div>
    {!list.data ? loading :
      noSystems ? empty :
      <div ref={mounts} class="world-mounts">{rail.map(group=><div key={group.id}>
        <a href={link("systems/"+enc(group.primary.blueprintId)+"/"+enc(group.primary.specId))} aria-current={active===group?"page":undefined}>
          {group.title}</a>
        {!readOnly && <button class="ghost" aria-label={"Pin "+group.title}
          aria-pressed={favorite(group.primary)} disabled={pin.busy} onClick={()=>void pin.run(()=>toggle(group.primary))}>
          {favorite(group.primary)?"★":"☆"}</button>}
      </div>)}</div>}
    {pin.error && <p role="alert">{explain(pin.error)}</p>}
    <PageButtons {...pages} next={list.data?.nextCursor ?? null}/>
  </nav>;
  const views=active && (active.core || tabs.length>1) &&
    <nav ref={strip} class="world-siblings" aria-label={active.title}>
      {tabs.map(tab=><a key={tab.blueprintId+":"+tab.specId}
        aria-current={!fixed && tab.blueprintId===item?.blueprintId && tab.specId===selected?"page":undefined}
        href={panelLink(tab.blueprintId,tab.specId)}>
        {active.core==="belongings" && tab.specId==="belongings" ? "Wardrobe & stashes" : tab.title}</a>)}
      {active.core && <a href={link(active.core,{view:fixedView})} aria-current={fixed?"page":undefined}>
        {active.core==="map"?"Floor plans":"Items & ownership"}</a>}
    </nav>;
  function content() {
    if (sub==="wiki") return <LivingWikiPosture key={focus} {...scope} asOfTurnSeq={turn} focusId={focus}/>;
    if (sub==="systems" || paired && !fixed && (active || blueprint || specId)) {
      if (!list.data) return null;
      if (!active && sub==="systems" && noSystems) return empty;
      if (!item || !panelVisible) return <Panel {...panel} missing/>;
      return <Systems key={JSON.stringify([item.blueprintId,selected,recordId,params.get("record"),params.get("tab")])}
        {...props} specId={selected} recordId={recordId} item={item} panelLink={panelLink}
        workspaceTitle={active?.title}/>;
    }
    if (paired && !fixed && !list.data && !list.error) return null;
    if (!core.some(([id])=>id===sub)) return null;
    if (unbound && sub==="belongings") return <Panel {...panel} seat={props.seat}/>;
    return <StagePosture {...scope} readOnly={!!readOnly} client={worldClient}
      subRoute={sub==="belongings"?"conservation":sub} focusId={focus} onStepIntoSeat={enter}
      onNavigate={(route,id)=>onNavigate(worldRoute(root,route,id)+query(lens))}/>;
  }
  return <><div class="world-return"><button onClick={props.backToPlay}>← Back to Play</button></div>
  <div class={"world-frame"+(sub?" selected":"")}>
    {picker}
    {sub && <div class={views?"world-body stack":"world-body"}>
      <a class="world-up" href={root+"/world"+query(lens)}>← World · {active?.title ?? core.find(([id])=>id===homeSection)?.[1] ?? "World Systems"}</a>
      {views}
      {!list.data && (sub==="systems" || paired && !fixed) && <div class="world-error">{loading}</div>}
      {content()}
    </div>}
  </div></>;
}

function Systems({client,scope,item,panelLink,at,readOnly,params,refresh,workspaceTitle,...rest}:Props & {
  item:Summary;panelLink(blueprintId:string,specId:string):string;workspaceTitle?:string;
}) {
  const base=branchPath(scope),root=home(scope);
  const pages=usePages(),showReceipt=useContext(Receipts);
  const [term,search]=useState("");
  const [receipt,inspect]=useState<string>();
  const selected=rest.specId ?? item.specId;
  const record=rest.recordId ?? params.get("record"),table=params.get("table");
  const realityId=params.get("realityId") ?? undefined,entityId=params.get("entityId") ?? undefined;
  const read=useRead(async(signal):Promise<Workspace>=>{
    if (item.viewSpec && selected===item.specId) return {spec:item.viewSpec,asOfStateSeq:at,realityId:params.get("realityId") ?? undefined};
    const data=await client.get<Workspace>(base+"/viewspecs/"+enc(selected)+query({
      blueprintId:item.blueprintId,realityId,entityId,
      asOfStateSeq:at,cursor:pages.cursor,q:term || undefined,limit:50,
      filters:record ? JSON.stringify({recordId:record}) : undefined,
    }),signal);
    if (data.asOfStateSeq!==at) throw Error("Workspace changed");
    return data;
  },[item,selected,at,pages.cursor,term,record,realityId,entityId],term?160:0);
  const result=read.data;
  function hostFor(blueprintId:string):ViewHost {
    const verb=(name:string)=>base+"/blueprints/"+enc(blueprintId)+"/verbs/"+enc(name)+"/invoke";
    return {
      asOfStateSeq:at,showReceipt,forBlueprint:hostFor,refresh,worldId:scope.worldId,branchId:scope.branchId,
      veil:scope.veilOpen?"open":"down",seatId:scope.seatId,realityId:result?.realityId,
      get:(path,signal)=>client.get(base+path,signal),
      pickEntities:(field,q,cursor,signal)=>client.get(base+"/entities/picker"+query({q,kinds:field.entityKinds?.join(","),
        blueprintTable:field.blueprintTable,cursor,limit:25,asOfStateSeq:at}),signal),
      async preview(action,args,signal) {
        const data=await client.write<VerbPreview>(verb(action.verb),{args,audience:action.audience,expectedHeadSeq:at,dryRun:true},signal);
        return words(data.wordedPreview,"Review this change.");
      },
      async commit(action,args) {
        const data=await client.write<ChangeReceipt & {ok?:boolean}>(verb(action.verb),{args,audience:action.audience,expectedHeadSeq:at,dryRun:false});
        if (data.ok===false || !data.receiptId) throw Error("This change was not confirmed.");
        refresh();
        return {summary:words(data.wordedSummary,"Change saved"),undo:async()=>{
          await client.write(base+"/receipts/"+enc(data.receiptId)+"/undo",{expectedHeadSeq:data.headSeq,realityId:data.realityId});
          refresh();
        }};
      },
      openEntity:id=>scope.onNavigate(root+"/world/cast/"+enc(id)+query({asOfTurnSeq:rest.turn})),openReceipt:inspect,page:pages.move,
      illustration:id=><img alt="World illustration" src={"/api/v1"+base+"/media/"+enc(id)+"?thumbnail=true"}/>,
      moveToken:tokenMove(client.write,base,at,result?.realityId,result?.spec?.nodes ?? [],!readOnly,refresh,showReceipt),
    };
  }
  const panel={home:root,refresh:read.refresh,turn:rest.turn,latest:rest.latest,keyhole:rest.keyhole,live:rest.live};
  const workspace=result && <ViewSpecRenderer document={result.spec} {...{...result,liveStore:rest.liveStore,specId:selected,
    blueprintId:item.blueprintId,entityId:entityId ?? scope.seatId,asOfStateSeq:at,extensions:result.extensions,extensionFaults:result.extensionFaults}} host={hostFor(item.blueprintId)} scope={{hostSlot:slot,
    audiences:scope.veilOpen?["pov_actor","gm_steward","author_horizon","workshop_architect"]:["pov_actor"],readOnly:!!readOnly}}/>;
  const title=workspaceTitle ?? words(result?.spec?.title ?? item.title,"World system");
  const ledger=result?.spec?.workspace && result.spec.nodes.some(node=>node.type==="LedgerTable");
  return <section class="stack" title={readOnly}>
    <h1>{title}</h1>
    {!item.viewSpec && !record && !ledger && (result || term) && <label class="row">Search {title}<input type="search" value={term} onInput={e=>{
      pages.reset();search(e.currentTarget.value);
    }}/></label>}
    {!result ? <Panel {...panel} error={read.error} missing={read.error instanceof Unavailable}/> : <>
      {record ? <Dialog drawer title={title} close={()=>scope.onNavigate(panelLink(item.blueprintId,selected))}>
        {result.items?.length===0 ? <Panel {...panel} missing/> : <div data-table={table}>{workspace}</div>}
      </Dialog> : <>
        {result.items?.length===0 && !pages.previous && term && <p>No matching records</p>}
        {workspace}
        {!ledger && <PageButtons {...pages} next={result.nextCursor ?? null}/>}
      </>}
    </>}
    {receipt && <ReceiptInspector base={base} id={receipt} close={()=>inspect(undefined)}
      lens={{full:scope.veilOpen,step:scope.seatId,get:client.get,post:client.write}}/>}
  </section>;
}
