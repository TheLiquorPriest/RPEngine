// UX 3–4, 10 and API 7. Keep the fixed World surfaces and mounted workspaces
// in one branch, with the same cut on the rail, record page and extensions.
import { useContext, useState } from "preact/hooks";
import { Dialog, ViewSpecRenderer, type ViewHost, type WorkspacePage } from "../components";
import { StagePosture, type StageClient } from "../stage";
import { LivingWikiPosture } from "../wiki";
import { ReceiptInspector, branchPath, enc, home, query, type StudioScope } from "../wiki/reader";
import { PageButtons, useAction, usePages, useRead } from "../workshop/state";
import { explain, words } from "../workshop/http";
import type { ChangeReceipt, VerbPreview } from "../workshop/client";
import { Panel, PermissionDenied, Unavailable, type Client } from "./lens";
import { Receipts } from "./ReceiptPortal";

const slot="world.systems.workspace";
const core=[["map","Atlas & Maps"],["belongings","Belongings"],["cast","Cast"],["story","Story"],["wiki","Wiki"]];
type Summary={blueprintId:string;specId:string;specIds?:string[];title:string;favoritePinned?:boolean;viewSpec?:WorkspacePage["spec"]};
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
    const data=await client.get<Manifest>(base+"/viewspecs/manifest"+query({asOfStateSeq:at,cursor}),signal);
    if (data.asOfStateSeq!==at || !Array.isArray(data.worldSystemsRail)) throw Error("Unexpected workspace list");
    return {rail:data.worldSystemsRail.map(item=>({
      ...data.hostSlotSpecs?.[slot]?.find(s=>s.blueprintId===item.blueprintId && (!item.specId || s.specId===item.specId)),
      ...item,
    })),nextCursor:data.nextCursor ?? null,legacy:false};
  } catch (error) { if (!(error instanceof Unavailable)) throw error; }
  const data=await client.get<Legacy>(base+"/viewspecs/"+slot+query({asOfStateSeq:at,cursor,limit:50}),signal);
  if (data.asOfStateSeq!==at) throw Error("Workspace list changed");
  return {rail:data.items,nextCursor:data.nextCursor,legacy:true};
}
export function worldRoute(root:string,route:string,id?:string) {
  const sub=route==="conservation" ? "belongings" : route==="quests" ? "story" : route;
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
  const active=sub==="systems" ? (focus ? rail.find(item=>item.blueprintId===focus &&
    (!props.specId || item.specId===props.specId || item.specIds?.includes(props.specId)))
    ?? rail.find(item=>item.specId===focus) : rail[0]) : undefined;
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
      <div class="world-mounts">{rail.map(item=><div key={item.specId}>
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
    sub==="systems" ? !list.data ? null : active ?
      <Systems key={JSON.stringify([focus,at,props.specId,props.recordId,params.get("record")])} {...props} item={active}/> :
      noSystems ? empty :
      <Panel {...panel} missing/> :
    core.some(([id])=>id===sub) ? <StagePosture {...scope} client={worldClient}
      subRoute={sub==="belongings"?"conservation":sub} focusId={focus} onStepIntoSeat={enter}
      onNavigate={(route,id)=>onNavigate(worldRoute(root,route,id))}/> : null;
  return <div class={"world-frame"+(sub?" selected":"")}>
    {picker}
    {sub && <div class="world-body">
      <a class="world-up" href={root+"/world"+query({asOfTurnSeq:turn})}>← World · {words(active?.title ?? "",""+(core.find(([id])=>id===sub)?.[1] ?? "World Systems"))}</a>
      {sub==="systems" && !list.data && <div class="world-error">{loading}</div>}
      {unbound && sub==="belongings" ? <Panel {...panel} seat={props.seat}/> :
        readOnly && sub!=="systems" ? <fieldset disabled title={readOnly}>{body}</fieldset> : body}
    </div>}
  </div>;
}

function Systems({client,scope,item,at,readOnly,params,refresh,...rest}:Props & {item:Summary}) {
  const base=branchPath(scope),root=home(scope);
  const pages=usePages(),showReceipt=useContext(Receipts);
  const [term,search]=useState("");
  const [receipt,inspect]=useState<string>();
  const [position,move]=useState<string>();
  const selected=rest.specId && item.specIds?.includes(rest.specId) ? rest.specId : item.specId;
  const record=rest.recordId ?? params.get("record"),table=params.get("table");
  const read=useRead(async(signal):Promise<Workspace>=>{
    if (item.viewSpec) return {spec:item.viewSpec,asOfStateSeq:at};
    const data=await client.get<Workspace>(base+"/viewspecs/"+enc(selected)+query({
      blueprintId:item.blueprintId,
      asOfStateSeq:at,cursor:pages.cursor,q:term || undefined,limit:50,
      filters:record ? JSON.stringify({recordId:record}) : undefined,
    }),signal);
    if (data.asOfStateSeq!==at) throw Error("Workspace changed");
    return data;
  },[item,selected,at,pages.cursor,term,record],term?160:0);
  const result=read.data;
  function hostFor(blueprintId:string):ViewHost {
    const verb=(name:string)=>base+"/blueprints/"+enc(blueprintId)+"/verbs/"+enc(name)+"/invoke";
    return {
      asOfStateSeq:at,showReceipt,forBlueprint:hostFor,
      get:(path,signal)=>client.get(base+path,signal),
      pickEntities:(field,q,cursor,signal)=>client.get(base+"/entities/picker"+query({q,kinds:field.entityKinds?.join(","),
        cursor,limit:25,asOfStateSeq:at}),signal),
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
      openEntity:id=>scope.onNavigate(root+"/world/cast/"+enc(id)),openReceipt:inspect,page:pages.move,
      illustration:id=><img alt="World illustration" src={"/api/v1"+base+"/media/"+enc(id)+"?thumbnail=true"}/>,
      moveToken:(_id,_parcel,x,y)=>move("Preview position · "+x+" × "+y),
    };
  }
  const panel={home:root,refresh:read.refresh,turn:rest.turn,latest:rest.latest,keyhole:rest.keyhole,live:rest.live};
  const workspace=result && <ViewSpecRenderer document={result} host={hostFor(item.blueprintId)} scope={{hostSlot:slot,
    audiences:scope.veilOpen?["pov_actor","gm_steward","author_horizon","workshop_architect"]:["pov_actor"],readOnly:!!readOnly}}/>;
  const title=words(result?.spec?.title ?? item.title,"World system");
  const ledger=result?.spec?.workspace && result.spec.nodes.some(node=>node.type==="LedgerTable");
  return <section class="stack" title={readOnly}>
    <h1>{title}</h1>
    {!item.viewSpec && !record && !ledger && (result || term) && <label>Search {title}<input type="search" value={term} onInput={e=>{
      pages.reset();search(e.currentTarget.value);
    }}/></label>}
    {!result ? <Panel {...panel} error={read.error} missing={read.error instanceof Unavailable}/> : <>
      {record ? <Dialog drawer title={title} close={()=>scope.onNavigate(root+"/world/systems/"+enc(item.blueprintId)+"/"+enc(selected)+
        query({asOfTurnSeq:rest.turn,realityId:params.get("realityId") ?? undefined}))}>
        {result.items?.length===0 ? <Panel {...panel} missing/> : <div data-table={table}>{workspace}</div>}
      </Dialog> : <>
        {result.items?.length===0 && !pages.previous && (term ? <p>No matching records</p> :
          <Panel {...panel} missing create={scope.veilOpen && !readOnly ? ()=>scope.onNavigate(root+"/workshop/blueprints") : undefined}/>)}
        {workspace}
        {!ledger && <PageButtons {...pages} next={result.nextCursor ?? null}/>}
      </>}
    </>}
    {position && <p role="status">{position}</p>}
    {receipt && <ReceiptInspector base={base} id={receipt} close={()=>inspect(undefined)}
      lens={{full:scope.veilOpen,step:scope.seatId,get:client.get,post:client.write}}/>}
  </section>;
}
