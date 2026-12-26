// UX §§4.1–4.3, API §7. Page cuts, bounded extension joins and isolated retries.
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import type { BlueprintBundle } from "../../blueprints/sdk/schema";
import type { FormArgs, MountScope, ViewSpecV2Document, ViewNode } from "../../blueprints/viewspec";
import type { ObservableLiveTurnStore, SettlementSummary } from "../live-store";
import { useRead } from "../workshop/state";
import { words } from "../workshop/http";
import { Dialog, type ViewHost } from "./interactive-primitives";
import { branchBase, readPage, slotParams } from "./reads";
import { ViewSpecRenderer } from "./ViewSpecRenderer";

type Host=ViewHost<FormArgs>;
type Slots=NonNullable<BlueprintBundle["extendsWorkspace"]>;
type Row={tableId?:string;recordId:string;parentRecordId?:string|null;data:unknown;aggregate?:number|null};
type Extension={status:"ok";slots?:Slots;grants?:string[];data?:Row[];queries?:Record<string,Row[]>}|{status:"faulted";error?:unknown};
export interface WorkspacePage {
  offices?:{id:string;label:string;grants?:string[]}[];
  selectedId?:string;activePlaceId?:string;related?:Record<string,{items:Row[]}>;
  povEntityId?:string;wholeWorld?:boolean;actingAsOfficeId?:string;workspaceAppId?:string;suiteId?:string;
  liveStore?: ObservableLiveTurnStore;
  spec?:ViewSpecV2Document|null;
  asOfStateSeq?:number;
  realityId?:string;
  blueprintId?:string;
  specId?:string;
  entityId?:string;
  nextCursor?:string|null;
  items?:Row[];
  extensions?:Record<string,Extension>;
  extensionFaults?:{blueprintId:string;reason?:string}[];
}
type Part=NonNullable<Slots["subTabs"]>[number] & {blueprintId:string;verb?:string;value(id:string):string;tone(id:string):"info"|"neg"|"warn"|"pos"|undefined};
type Filter={wholeWorld?:boolean;actingAsOfficeId?:string;q:string;filters:Record<string,string>};
type Selection={part:Part;id?:string;parentTable?:string};
export interface Composition {
  columns:Part[];
  badges:Part[];
  sections:Part[];
  actions:Part[];
  tabs:Part[];
  select(part:Part,id?:string):void;
  search?(filter:Filter):void;
  previous?():void;
  detail?(id:string,signal:AbortSignal):Promise<ViewSpecV2Document|undefined>;
}
function field(data:unknown,key:string):unknown {
  return key.split(".").reduce<unknown>((v,k)=>v && typeof v==="object" && Object.hasOwn(v,k) ?
    (v as Record<string,unknown>)[k] : undefined,data);
}
function combine(page:WorkspacePage) {
  const faults=new Set((page.extensionFaults ?? []).map(f=>f.blueprintId));
  const columns:Part[]=[],badges:Part[]=[],sections:Part[]=[],actions:Part[]=[],tabs:Part[]=[];
  for (const [blueprintId,ext] of Object.entries(page.extensions ?? {})) {
    if (ext.status==="faulted") faults.add(blueprintId);
    if (faults.has(blueprintId) || ext.status!=="ok" || !ext.slots) continue;
    const slots=ext.slots;
    const indexes=new Map<string,Map<string,Row>>();
    function collect(parts:Slots["subTabs"],out:Part[]) {
      if (ext.status!=="ok") return;
      for (const part of parts ?? []) {
        const key=part.query ?? slots.query ?? "";
        const data=key===slots.query || !key ? ext.data : ext.queries?.[key];
        if (!indexes.has(key)) indexes.set(key,new Map((data ?? []).flatMap(r=>r.parentRecordId ? [[r.parentRecordId,r]] : [])));
        const index=indexes.get(key)!;
        out.push({...part,blueprintId,specId:part.specId ?? slots.subTabs?.[0]?.specId,tone(id){
          const row=index.get(id),v=part.field ? field(row?.data,part.field) : undefined;
          const tone=field(v,"tone") ?? field(row?.data,"tone");
          if (tone==="neg" || tone==="warn" || tone==="pos" || tone==="info") return tone;
        },value(id){
          const row=index.get(id);
          if (!row) return "";
          const v=part.field ? field(row.data,part.field) : row.aggregate;
          const label=field(v,"label") ?? field(v,"prose");
          const unit=field(v,"unit"),amount=field(v,"value");
          if (typeof label==="string") return words(label,"");
          if (typeof unit==="string" && typeof amount==="number") return words(amount+" "+unit,"");
          return typeof v==="number" ? String(v) : typeof v==="string" ? words(v,"") : "";
        }});
      }
    }
    collect(slots.joinedColumns,columns);collect(slots.badges,badges);
    collect(slots.detailSections,sections);collect(slots.rowActions,actions);collect(slots.subTabs,tabs);
  }
  for (const list of [columns,badges,sections,actions,tabs]) list.sort((a,b)=>(a.priority ?? 0)-(b.priority ?? 0));
  return {columns,badges,sections,actions,tabs,faults};
}
function request(host:Host,specId:string,blueprintId:string|undefined,signal:AbortSignal,
    {q,filters,wholeWorld,actingAsOfficeId}:Filter, cursor?:string,selectedId?:string) {
  const params=new URLSearchParams();
  if (wholeWorld) params.set("scope","world");
  if (actingAsOfficeId) params.set("actingAsOfficeId",actingAsOfficeId);
  if (blueprintId) params.set("blueprintId",blueprintId);
  if (q) params.set("q",q);
  if (Object.keys(filters).length) params.set("filters",JSON.stringify(filters));
  if (cursor) params.set("cursor",cursor);
  if (selectedId) params.set("selectedId",selectedId);
  return readPage<WorkspacePage>(host,"/viewspecs/"+encodeURIComponent(specId),params,signal);
}
const empty:Filter={q:"",filters:{}};
function aborted(error:unknown) {
  return error instanceof Error && error.name==="AbortError";
}
function ExtensionView({selection,host,scope}:{selection:Selection;host:Host;scope?:MountScope}) {
  const {part,id}=selection;
  const [page,load]=useState<WorkspacePage>();
  const [failed,fail]=useState(false),[attempt,retry]=useState(0);
  useEffect(()=>{
    const controller=new AbortController();
    const {signal}=controller;
    fail(false);
    async function fetchPanel() {
      if (!part.specId) throw Error("Choose a view.");
      const next=await request(host,part.specId,part.blueprintId,signal,{...empty,actingAsOfficeId:host.actingAsOfficeId},undefined,id);
      if (!next.spec) throw Error("View unavailable.");
      if (part.verb) {
        function action(value:unknown):Extract<ViewNode,{type:"VerbForm"|"ActionButton"}>|undefined {
          if (!value || typeof value!=="object") return;
          if ("type" in value && (value.type==="VerbForm" || value.type==="ActionButton")) {
            const n=value as Extract<ViewNode,{type:"VerbForm"|"ActionButton"}>;
            if (n.verb===part.verb || n.verb.endsWith("."+part.verb)) return n;
            return;
          }
          for (const [key,child] of Object.entries(value)) if (!["defaults","args","cells"].includes(key)) {
            const result=action(child);
            if (result) return result;
          }
        }
        const form=action(next.spec.nodes);
        if (!form) throw Error("Action unavailable.");
        if (form.type==="VerbForm" && selection.parentTable && id) {
          const references=form.fields.filter(f=>f.kind==="entity_query" && f.blueprintTable===selection.parentTable && !f.allowMultiple);
          if (references.length===1) form.defaults={...form.defaults,[references[0].key]:id};
        }
        next.spec={...next.spec,nodes:[form]};
      }
      if (!signal.aborted) load(next);
    }
    void fetchPanel().catch(error=>{if (!signal.aborted && !aborted(error)) fail(true);});
    return ()=>controller.abort();
  },[attempt,part.key,id,host.asOfStateSeq,host.actingAsOfficeId]);
  if (failed) return <div role="alert">{part.label} couldn’t load. <button onClick={()=>retry(attempt+1)}>Retry</button></div>;
  if (!page) return <p role="status">Loading {part.label}…</p>;
  const owner=host.forBlueprint?.(part.blueprintId);
  return <ViewSpecRenderer document={page} host={owner ?? host} scope={{...scope,readOnly:scope?.readOnly || !owner}}/>;
}

function project(page:WorkspacePage) {
  const spec=page.spec;
  if (!spec || !Array.isArray(spec.nodes)) return spec;
  if (spec.nodes.some(n=>!n || typeof n!=="object")) return spec;
  const records=new Map(page.items?.map(r=>[r.recordId,r.data]));
  const nodes=spec.nodes.map((node):ViewNode=>{
    if (node.type!=="TimelineList" && node.type!=="LedgerTable" && node.type!=="MatrixGrid") return node;
    const pagination={...node.pagination,...(!spec.partialAudienceStrip && page.nextCursor && {next:page.nextCursor})};
    if (node.type==="TimelineList" && Array.isArray(node.items) && node.items.every(i=>i && typeof i==="object")) return {...node,pagination,items:node.items.map(i=>{
      const data=records.get(i.id),turn=field(data,"turnSeq"),date=field(data,"storyDate");
      const receipt=field(data,"sourceReceiptRef") ?? field(data,"receiptId");
      return {...i,...(typeof date==="string" ? {storyDate:date} : typeof turn==="number" && {storyDate:"Turn "+turn}),
        ...(typeof receipt==="string" && {sourceReceiptRef:receipt})};
    })};
    if (node.type==="LedgerTable" && "statusBadgeColumn" in node && Array.isArray(node.rows) && node.rows.every(r=>r && typeof r==="object")) {
      const {statusBadgeColumn:key,...table}=node;
      if (typeof key==="string") return {...table,pagination,rows:node.rows.map(row=>{
        const v=row.cells?.[key];
        return !row.badge && typeof v==="string" ? {...row,badge:{label:v}} : row;
      })};
    }
    return {...node,pagination};
  });
  // Already-projected panels contain their fallback. Validate again on the
  // client, without appending the same notice on every read-only boundary.
  if (spec.readOnlyCopy && nodes.some(n=>n.type==="Callout" && n.title==="Read only" && n.body===spec.readOnlyCopy)) {
    const {readOnlyCopy,...projected}=spec;
    return {...projected,nodes};
  }
  return {...spec,nodes};
}
// UX §5.1. The DOWN live pulse is branch-wide. Only the witnessed projection
// can associate that pulse with this particular workspace, even for the owner.
type PromiseStatus = {veil:"down";updating:boolean;witnessedWorkspaceIds:readonly string[]} |
  ({veil:"showrunner"} & SettlementSummary);
function WorkspaceSettlement({specId,blueprintId,host,store}:{
  specId:string;blueprintId?:string;host:Host;store?:ObservableLiveTurnStore;
}) {
  const [,redraw]=useState(0);
  const veil=host.veil==="open" ? "showrunner" : "down";
  const scoped=store && store.scope.worldId===host.worldId && store.scope.branchId===host.branchId &&
    store.scope.veil===veil ? store : undefined;
  useEffect(()=>{
    if (!scoped) return;
    // A lens change may dispose the old store before this effect attaches.
    try {
      const detach=scoped.subscribe(()=>redraw(n=>n+1));
      return ()=>{try {detach();} catch (error) {if (!aborted(error)) throw error;}};
    } catch (error) {if (!aborted(error)) throw error;}
  },[scoped]);
  const snapshot=scoped?.snapshot;
  const read=!!host.get && (!scoped || snapshot?.veil==="down" && snapshot.settlementStatus==="updating");
  const status=useRead(async signal=>{
    if (read) return host.get!<PromiseStatus>("/promises?limit=1",signal);
  },[read,scoped,host.worldId,host.branchId,host.seatId,host.realityId,veil,scoped?.headStateSeq ?? host.asOfStateSeq]);
  const result=status.data;
  if (aborted(status.error)) return null;
  if (read && status.error) return <div class="row" role="status">Update status unavailable.
    <button onClick={status.refresh}>Retry</button></div>;
  const matches=(ids:readonly string[])=>ids.includes(specId) || !!blueprintId &&
    (ids.includes(blueprintId) || ids.includes(blueprintId+":"+specId));
  let turnSeq:number|null|undefined;
  if (veil==="down") {
    if (!read || result?.veil!=="down" || !result.updating || !matches(result.witnessedWorkspaceIds)) return null;
  } else {
    const settlement=snapshot?.veil==="showrunner" ? snapshot.settlement : result?.veil==="showrunner" ? result : undefined;
    if (!settlement || settlement.stage==="idle" || !matches(settlement.affectedWorkspaceIds)) return null;
    turnSeq=settlement.settlingTurnSeq;
  }
  return <p class="workspace-settlement" role="status">{veil==="down" ? "World updating…" :
    turnSeq!=null ? "Settling Turn #"+turnSeq+" · updating…" : "Updating world details…"}</p>;
}

export function useWorkspace(input:WorkspacePage,source:Host,scope?:MountScope) {
  const [active,show]=useState<{input:WorkspacePage;page:WorkspacePage;trail:string[];filter:Filter}>();
  const current=useMemo(()=>active?.input===input ? active : {page:input,trail:[],filter:empty},[active,input]);
  const {page,trail,filter}=current;
  const [pending,wait]=useState(false),[error,fail]=useState("");
  const [selection,select]=useState<Selection>();
  const [entity,inspect]=useState("");
  const controller=useRef<AbortController|undefined>(undefined);
  const specId=page.specId ?? page.spec?.specId;
  const slot=page.spec?.hostSlot;
  const embedded=slot && slot!=="world.systems.workspace";
  const connected=!!source.get || !!branchBase(source);
  const remote=!!specId && connected && !scope?.readOnlyCompanion;
  const host=useMemo(()=>({...source,specId,blueprintId:page.blueprintId,povEntityId:page.povEntityId ?? source.povEntityId ?? source.seatId,
    activePlaceId:page.activePlaceId,selectedId:page.selectedId,grants:page.offices?.find(o=>o.id===page.actingAsOfficeId)?.grants,
    account(id:string) {
      const r=[...page.items ?? [],...Object.values(page.related ?? {}).flatMap(p=>p.items)].find(r=>r.recordId===id && r.tableId==="accounts");
      const currency=field(r?.data,"currency"),minorUnits=field(r?.data,"minorUnits");
      return typeof currency==="string" && typeof minorUnits==="number" ? {currency,minorUnits} : undefined;
    },
    actingAsOfficeId:page.actingAsOfficeId,entityId:page.entityId ?? source.entityId,asOfStateSeq:page.asOfStateSeq ?? source.asOfStateSeq,
    realityId:page.realityId ?? source.realityId,...(connected && !scope?.readOnlyCompanion && {openEntity:inspect})}),
    [source,specId,page,page.blueprintId,page.povEntityId,page.actingAsOfficeId,page.entityId,page.asOfStateSeq,page.realityId,connected,scope?.readOnlyCompanion]);
  const parts=useMemo(()=>combine(page),[page]);
  const document=useMemo(()=>project(page),[page]);
  async function load(next:string[],search:Filter,extension?:string,wake=false) {
    if (!specId) return;
    controller.current?.abort();
    const {signal}=controller.current=new AbortController();
    wait(true);fail("");
    try {
      const reader=wake ? {...host,asOfStateSeq:undefined} : host;
      let result:WorkspacePage;
      if (embedded && page.blueprintId) {
        type Card=WorkspacePage & {viewSpec:ViewSpecV2Document};
        const params=slotParams(reader,page.blueprintId,specId,next.at(-1));
        const response=await readPage<{items:Card[];asOfStateSeq:number;realityId:string}>(reader,
          "/viewspecs/"+encodeURIComponent(slot),params,signal);
        const card=response.items.find(c=>c.specId===specId && c.blueprintId===page.blueprintId);
        if (!card) throw Error("Unavailable");
        result={...card,spec:card.viewSpec,asOfStateSeq:response.asOfStateSeq,realityId:response.realityId,
          entityId:card.entityId ?? host.entityId};
      } else result=await request(reader,specId,page.blueprintId,signal,search,next.at(-1));
      if (!result.spec) throw Error("Unavailable");
      if (extension) {
        const fixed=result.extensions?.[extension];
        if (!fixed || fixed.status!=="ok") throw Error("Unavailable");
        result={...page,extensions:{...page.extensions,[extension]:fixed},
          extensionFaults:page.extensionFaults?.filter(f=>f.blueprintId!==extension)};
      }
      if (!signal.aborted) show({input,page:result,trail:next,filter:search});
    } catch (error) {
      if (!signal.aborted && !aborted(error)) fail(extension ? "This addition is still unavailable." : "Couldn’t update this view. Refresh to try again.");
    } finally {if (!signal.aborted) wait(false);}
  }
  useEffect(()=>{wait(false);fail("");return ()=>controller.current?.abort();},[input]);
  useEffect(()=>{
    if (scope?.readOnlyCompanion || !source.refresh && !remote) return;
    let timer:ReturnType<typeof setTimeout>;
    const wake=()=>{
      clearTimeout(timer);
      if (globalThis.document.visibilityState==="hidden") return;
      timer=setTimeout(()=>{
        if (source.refresh) void Promise.resolve().then(()=>source.refresh!()).catch(error=>{
          if (!aborted(error)) fail("Couldn’t refresh this view.");
        });
        else void load([],filter,undefined,true);
      },40);
    };
    globalThis.document.addEventListener("visibilitychange",wake);
    window.addEventListener("pageshow",wake);
    return ()=>{clearTimeout(timer);window.removeEventListener("pageshow",wake);globalThis.document.removeEventListener("visibilitychange",wake);};
  },[source,page,remote]);
  const reader=useMemo(()=>{
    const bind=(a:{audience:string},args:FormArgs)=>page.actingAsOfficeId && a.audience==="pov_actor" ?
      {...args,actingAsOfficeId:page.actingAsOfficeId} : args;
    return {...host,preview:(a,args,signal)=>host.preview(a,bind(a,args),signal),
      commit:(a,args)=>host.commit(a,bind(a,args)),page:(cursor:string)=>{
    if (!remote) return source.page(cursor,host.asOfStateSeq);
    const prev=trail.at(-2) ?? "";
    void load(trail.length && cursor===prev ? trail.slice(0,-1) : [...trail,cursor],filter);
  }} satisfies Host;},[host,current.page,remote,trail]);
  const composition:Composition={...parts,select:(part,id)=>{
    const table=page.items?.find(item=>item.recordId===id)?.tableId;
    select({part,id,parentTable:table && page.blueprintId ? page.blueprintId+":"+table : undefined});
  },
    actions:scope?.readOnly || scope?.readOnlyCompanion || !source.forBlueprint ? [] : parts.actions,
    previous:remote && trail.length ? ()=>void load(trail.slice(0,-1),filter) : undefined,
    detail:remote && !embedded && (page.spec?.workspace?.detailQuery || page.spec?.partialAudienceStrip) ? async(id,signal)=>{
      const result=await request(host,specId,page.blueprintId,signal,filter,trail.at(-1),id);
      if (!result.spec) throw Error("Unavailable");
      return {...result.spec,nodes:result.spec.nodes.filter(n=>n.type!=="LedgerTable")};
    } : undefined,
    search:remote && !embedded && (page.spec?.workspace?.query || page.spec?.partialAudienceStrip) ? search=>void load([],{...filter,...search}) : undefined};
  async function retry(id:string) {
    try {
      if (source.retryExtension) await source.retryExtension(id,host.asOfStateSeq);
      else if (remote) await load(trail,filter,id);
      else if (source.refresh) await source.refresh();
      else fail("Reconnect to the world to retry this addition.");
    } catch (error) {if (!aborted(error)) fail("This addition is still unavailable.");}
  }
  const tab=selection && !selection.id ? selection.part : undefined;
  const header=<>
    {scope?.hostSlot==="world.systems.workspace" && !scope.readOnly && !scope.readOnlyCompanion &&
      !embedded && specId && host.veil && <WorkspaceSettlement specId={specId} blueprintId={page.blueprintId ?? input.blueprintId}
        host={host} store={input.liveStore}/>}
    {[...parts.faults].map(id=><div class="row extension-warning" role="status" key={id}>
      {words(id.replace(/([a-z])([A-Z])/g,"$1 $2").replace(/[.-]/g," ").replace(/^./,c=>c.toUpperCase()),"This addition")} couldn’t load ·
      <button disabled={pending} onClick={()=>retry(id)}>Retry</button></div>)}
    {error && <p role="alert">{error}</p>}
    {pending && <small role="status">Updating…</small>}
    {!!parts.tabs.length && <nav class="row segments" aria-label="Views">
      <button aria-pressed={!tab} onClick={()=>select(undefined)}>{page.spec?.title ?? "Overview"}</button>
      {parts.tabs.length<=4 && parts.tabs.map(p=><button aria-pressed={p.key===tab?.key} onClick={()=>select({part:p})}>{p.label}</button>)}
      {parts.tabs.length>4 && <select aria-label="More views" value={tab?.key ?? ""} onChange={e=>{
        const part=parts.tabs.find(t=>t.key===e.currentTarget.value);
        select(part ? {part} : undefined);
      }}><option value="">Choose view ▾</option>{parts.tabs.map(p=><option value={p.key}>{p.label}</option>)}</select>}
    </nav>}
  </>;
  const panel=selection && <ExtensionView key={selection.part.key+selection.id} selection={selection} host={host} scope={scope}/>;
  return {host:reader,composition,document,header,entity,inspect,page,
    switchScope:remote && !embedded && !pending ? (wholeWorld:boolean,actingAsOfficeId?:string)=>{
      select(undefined);void load([],{...filter,wholeWorld,actingAsOfficeId});
    } : undefined,tab:tab && panel,
    dialog:selection?.id && <Dialog drawer title={selection.part.label} close={()=>select(undefined)}>{panel}</Dialog>};
}
