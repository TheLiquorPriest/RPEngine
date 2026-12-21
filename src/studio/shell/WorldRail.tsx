// UX 3–4, 10 and API 7. Keep the fixed World surfaces and mounted workspaces
// in one branch, with the same cut on the rail, record page and extensions.
import { useContext, useLayoutEffect, useRef, useState } from "preact/hooks";
import { Dialog, ViewSpecRenderer, type ViewHost, type WorkspacePage } from "../components";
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
type Summary={blueprintId:string;specId:string;specIds?:string[];specs?:{specId:string;title:string}[];title:string;favoritePinned?:boolean;viewSpec?:WorkspacePage["spec"]};
const names:Record<string,string>={journal:"Payment history",upcoming:"Invoices & Upcoming",property:"Property & Shares",
  offices:"Offices & Succession",charters:"Group charters",cargo:"Cargo spaces",passengers:"People aboard",
  clocks:"Personal clocks",openVotes:"Open votes",observedCalendar:"Observed calendar",observedWeather:"Observed weather"};
function siblings(item:Summary) {
  const titles=new Map(item.specs?.map(spec=>[spec.specId,spec.title]));
  return [...new Set([item.specId,...item.specIds ?? [],...titles.keys()])].map(specId=>({
    specId,title:words(titles.get(specId) ?? (specId===item.specId ? item.title : names[specId] ?? specId),"Workspace"),
  }));
}
type Manifest={worldSystemsRail:Summary[];nextCursor?:string;hostSlotSpecs?:Record<string,Summary[]>;asOfStateSeq:number};
type Legacy={items:Summary[];nextCursor:string|null;asOfStateSeq:number};
type Workspace=WorkspacePage & {asOfStateSeq:number};
interface Props {
  scope:StudioScope & {asOfTurnSeq?:number};client:Client;worldClient:StageClient;sub?:string;focus?:string;at:number;turn?:number;latest:number;
  enter(id:string,name:string):void;jump():void;refresh():void;live():void;keyhole?:string;readOnly?:string;
  seat():void;params:URLSearchParams;specId?:string;recordId?:string;
}
async function manifest(client:Client,base:string,at:number,cursor:string|undefined,signal:AbortSignal) {
  try {
    // A manifest can split one Blueprint across two packets. Merge siblings
    // by their identity before resolving a deep link or displaying the rail.
    const groups=new Map<string,Summary>(),seen=new Set<string>();
    let next=cursor;
    do {
      const data:Manifest=await client.get<Manifest>(base+"/viewspecs/manifest"+query({asOfStateSeq:at,cursor:next}),signal);
      if (data.asOfStateSeq!==at || !Array.isArray(data.worldSystemsRail)) throw Error("Unexpected workspace list");
      for (const entry of data.worldSystemsRail) {
        const item={...data.hostSlotSpecs?.[slot]?.find(s=>s.blueprintId===entry.blueprintId && s.specId===entry.specId),...entry};
        const prior=groups.get(item.blueprintId);
        groups.set(item.blueprintId,prior ? {...prior,specs:[...siblings(prior),...siblings(item)]} : item);
      }
      next=data.nextCursor;
      if (next && seen.has(next)) throw Error("Workspace list changed");
      if (next) seen.add(next);
    } while (next);
    return {rail:[...groups.values()],nextCursor:null,legacy:false};
  } catch (error) { if (!(error instanceof Unavailable)) throw error; }
  const data=await client.get<Legacy>(base+"/viewspecs/"+slot+query({asOfStateSeq:at,cursor,limit:50}),signal);
  if (data.asOfStateSeq!==at) throw Error("Workspace list changed");
  return {rail:data.items,nextCursor:data.nextCursor,legacy:true};
}
export function worldRoute(root:string,route:string,id?:string) {
  const sub=route==="conservation" ? "belongings" : route==="quests" ? "story" : route==="turns" ? "forensics" : route;
  return root+(core.some(([key])=>key===sub) ? "/world/" : "/stage/")+sub+(id?"/"+enc(id):"");
}
export function WorldRail(props:Props) {
  const {scope,client,worldClient,at,sub,focus,enter,readOnly,turn,params}=props;
  const {onNavigate}=scope,root=home(scope),base=branchPath(scope);
  const pages=usePages(),pin=useAction();
  const list=useRead(signal=>manifest(client,base,at,pages.cursor,signal),[client,base,at,pages.cursor]);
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
  const rail=[...list.data?.rail ?? []].sort((a,b)=>Number(favorite(b))-Number(favorite(a)));
  const [blueprint,suffix]=focus?.split(":",2) ?? [];
  const specId=suffix || props.specId, recordId=suffix ? props.specId : props.recordId;
  const active=sub==="systems" ? (blueprint ? rail.find(item=>item.blueprintId===blueprint) ??
    rail.find(item=>item.specId===focus) : rail[0]) : undefined;
  const mounts=useRef<HTMLDivElement>(null);
  useLayoutEffect(()=>{
    const container=mounts.current,link=container?.querySelector<HTMLElement>("[aria-current]");
    if (!container || !link) return;
    const box=container.getBoundingClientRect(),row=link.getBoundingClientRect();
    if (row.bottom>box.bottom) container.scrollTop+=row.bottom-box.bottom;
    else if (row.top<box.top) container.scrollTop-=box.top-row.top;
  },[active]);
  const panelVisible=active && (!specId || siblings(active).some(s=>s.specId===specId));
  const noSystems=!rail.length && !pages.previous && !list.data?.nextCursor;
  function link(path:string) {
    return root+"/world/"+path+query({asOfTurnSeq:turn,realityId:params.get("realityId") ?? undefined});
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
      <a key={path} href={link(path)} aria-current={sub===path?"page":undefined}>{label}</a>)}</div>
    <div class="world-heading"><h2>World Systems</h2><button onClick={props.jump} aria-label="Jump to a world system">⌘K</button></div>
    {!list.data ? loading :
      noSystems ? empty :
      <div ref={mounts} class="world-mounts">{rail.map(item=><div key={item.blueprintId}>
        <a href={link("systems/"+enc(item.blueprintId)+"/"+enc(item.specId))} aria-current={active===item?"page":undefined}>
          {words(item.title,"Workspace")}</a>
        {!readOnly && <button class="ghost" aria-label={"Pin "+words(item.title,"workspace")}
          aria-pressed={favorite(item)} disabled={pin.busy} onClick={()=>void pin.run(()=>toggle(item))}>
          {favorite(item)?"★":"☆"}</button>}
      </div>)}</div>}
    {pin.error && <p role="alert">{explain(pin.error)}</p>}
    <PageButtons {...pages} next={list.data?.nextCursor ?? null}/>
  </nav>;
  const body=sub==="wiki" ? <LivingWikiPosture key={focus} {...scope} asOfTurnSeq={turn} focusId={focus}/> :
    sub==="systems" ? !list.data ? null : active && panelVisible ?
      <Systems key={JSON.stringify([active.blueprintId,specId,recordId,params.get("record")])} {...props} specId={specId} recordId={recordId} item={active}/> :
      noSystems ? empty :
      <Panel {...panel} missing/> :
    core.some(([id])=>id===sub) ? <StagePosture {...scope} {...{readOnly:!!readOnly}} client={worldClient}
      subRoute={sub==="belongings"?"conservation":sub} focusId={focus} onStepIntoSeat={enter}
      onNavigate={(route,id)=>onNavigate(worldRoute(root,route,id)+query({asOfTurnSeq:turn}))}/> : null;
  return <div class={"world-frame"+(sub?" selected":"")}>
    {picker}
    {sub && <div class="world-body">
      <a class="world-up" href={root+"/world"+query({asOfTurnSeq:turn})}>← World · {words(active?.title ?? "",""+(core.find(([id])=>id===sub)?.[1] ?? "World Systems"))}</a>
      {sub==="systems" && !list.data && <div class="world-error">{loading}</div>}
      {unbound && sub==="belongings" ? <Panel {...panel} seat={props.seat}/> :
        body}
    </div>}
  </div>;
}

function Systems({client,scope,item,at,readOnly,params,refresh,...rest}:Props & {item:Summary}) {
  const base=branchPath(scope),root=home(scope);
  const pages=usePages(),showReceipt=useContext(Receipts);
  const [term,search]=useState("");
  const [receipt,inspect]=useState<string>();
  const tabs=siblings(item);
  const selected=rest.specId ?? item.specId;
  const strip=useRef<HTMLElement>(null);
  useLayoutEffect(()=>{
    const bar=strip.current,tab=bar?.querySelector<HTMLElement>("[aria-current]");
    if (bar && tab && bar.scrollWidth>bar.clientWidth)
      bar.scrollLeft+=tab.getBoundingClientRect().left-bar.getBoundingClientRect().left-(bar.clientWidth-tab.offsetWidth)/2;
  },[selected]);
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
  const workspace=result && <ViewSpecRenderer document={result.spec} {...{...result,specId:selected,
    blueprintId:item.blueprintId,entityId:entityId ?? scope.seatId,asOfStateSeq:at,extensions:result.extensions,extensionFaults:result.extensionFaults}} host={hostFor(item.blueprintId)} scope={{hostSlot:slot,
    audiences:scope.veilOpen?["pov_actor","gm_steward","author_horizon","workshop_architect"]:["pov_actor"],readOnly:!!readOnly}}/>;
  const title=words(result?.spec?.title ?? item.title,"World system");
  const ledger=result?.spec?.workspace && result.spec.nodes.some(node=>node.type==="LedgerTable");
  return <section class="stack" title={readOnly}>
    {tabs.length>1 && <nav ref={strip} class="world-siblings" aria-label={words(item.title,"Workspace")}>
      {tabs.map(tab=><a key={tab.specId} aria-current={tab.specId===selected?"page":undefined}
        href={root+"/world/systems/"+enc(item.blueprintId)+"/"+enc(tab.specId)+
          query({asOfTurnSeq:rest.turn,realityId:params.get("realityId") ?? undefined})}>{tab.title}</a>)}
    </nav>}
    <h1>{title}</h1>
    {!item.viewSpec && !record && !ledger && (result || term) && <label>Search {title}<input type="search" value={term} onInput={e=>{
      pages.reset();search(e.currentTarget.value);
    }}/></label>}
    {!result ? <Panel {...panel} error={read.error} missing={read.error instanceof Unavailable}/> : <>
      {record ? <Dialog drawer title={title} close={()=>scope.onNavigate(root+"/world/systems/"+enc(item.blueprintId)+"/"+enc(selected)+
        query({asOfTurnSeq:rest.turn,realityId:params.get("realityId") ?? undefined}))}>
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
