// CORE §9.2, API ch. 7, UX §§4.1–4.3. Resolve the parent before any
// contributors. Only page keys, never an extension predicate, cross the join.
import type { TransactionSql } from "postgres";
import { projectMaps, scrubSupplement } from "./overlays";
import { effective,type Scope,type Database,type Cut } from "../../kernel/cow/read";
import { compositionOrder, lookupPath, validateExtension } from "../forge/validate";
import { HOST_SLOT_ALLOWED_AUDIENCES, projectAudience, readOnlyView, validateViewSpec, type ViewSpecV2HostSlot, type BlueprintAudience,
  type DisplayValue, type NodeOf, type ViewNode } from "../viewspec";
import { aggregateAt, joinedAt, pinnedScope, queryRecordsAt, type RecordQuery, type ViewerMembrane } from "./query";
import { atReadCut } from "./store";
import { blueprintRows } from "../../kernel/cow/projections";
import { flightLog } from "../../kernel/log";
import type { BlueprintBundle, BlueprintTableSpec, BlueprintViewSpecTemplate } from "./schema";

export interface HydrationRequest extends Scope {
  blueprintId:string;specId:string;hostSlot?:ViewSpecV2HostSlot;viewerMembrane:ViewerMembrane;
  portfolioId?:string;wholeWorld?:boolean;cursor?:string;limit?:number;q?:string;filters?:RecordQuery["filters"];selectedId?:string;readOnlyCompanion?:boolean;
}
type Template=BlueprintViewSpecTemplate;
// A slot read only needs table permissions from the parent, never its guest source.
type QueryOwner={id:string;tables?:Pick<BlueprintTableSpec,"tableId"|"audiences"|"refs"|"indexMap">[]};
type SlotPanel=QueryOwner & {spec:Template;verbs:Record<string,BlueprintAudience>;contributors:BlueprintBundle[];itemFields?:string[]};
type NamedQuery=NonNullable<Template["queries"]>[string];
type Page=Awaited<ReturnType<typeof queryRecordsAt>>;
type ExtensionData=Awaited<ReturnType<typeof joinedAt>>;
type Fault={blueprintId:string;status:"faulted";reason:string};
type Contribution={status:"ok";data:ExtensionData;queries:Record<string,ExtensionData>;
  slots:BlueprintBundle["extendsWorkspace"]}|{status:"faulted";error:string};
const size=(v:unknown)=>Buffer.byteLength(JSON.stringify(v));

// Both the kernel inventory and Blueprint workspaces report the same isolated
// fault. Database diagnostics can quote stored values, so keep those out of logs.
export function extensionFault(b:BlueprintBundle,error:unknown):Fault {
  const reason=error instanceof Error ? error.name+": "+("severity" in error ? "Database query failed" :
    error instanceof SyntaxError ? "Invalid data" : error.message.slice(0,120)) : "Error";
  flightLog.warn({area:"runtime",event:"blueprint.extension_fault",message:"Workspace extension failed to load",
    data:{blueprintId:b.id,reason}});
  return {blueprintId:b.id,status:"faulted",reason:b.title+" couldn’t load. Try again."};
}
function permitted(viewer:ViewerMembrane,a:BlueprintAudience) {
  return viewer.audiences.includes(a) && (viewer.veilState==="open" || a==="pov_actor");
}
function access(spec:Template,viewer:ViewerMembrane) {
  return spec.audiences.some(a=>permitted(viewer,a) && HOST_SLOT_ALLOWED_AUDIENCES[spec.hostSlot].includes(a));
}
export function viewQuerySource(q:Pick<HydrationRequest,"viewerMembrane"|"selectedId"|"wholeWorld"|"portfolioId">,b:QueryOwner,query:NamedQuery) {
  const table=b.tables?.find(t=>t.tableId===query.tableId);
  if (!table || table.audiences && !table.audiences.some(a=>permitted(q.viewerMembrane,a))) throw new Error("Unavailable table");
  const filters={...query.filters};
  for (const [key,v] of Object.entries(filters)) {
    if (v==="$selectedId") {
      if (!q.selectedId) throw new Error("Choose a record first");
      filters[key]=q.selectedId;
    } else if (v==="$povEntityId") {
      const viewer=q.viewerMembrane;
      if (q.wholeWorld && viewer.veilState==="open" && viewer.audiences.some(a=>a!=="pov_actor")) delete filters[key];
      else filters[key]=q.portfolioId ?? viewer.povEntityId ?? [];
    }
  }
  return {...query,blueprintId:b.id,viewerMembrane:q.viewerMembrane,filters,
    parentField:table.refs?.find(r=>r.targetKind==="blueprint_record" && r.field===table.indexMap?.parentRecordId)?.field ?? null,
    collective:Boolean(table.refs?.some(r=>r.field==="collectiveEntityId"))};
}

// Embedded ledgers and joins only need their declared fields on the wire.
// Project after the membrane and binding, retaining page keys and cursor order.
export function projectViewRows<T extends {data:unknown}>(rows:T[],fields:string[]) {
  const keys=[...new Set(fields.map(path=>path.split(".")[0]))];
  return rows.map(row=>{
    const data=row.data;
    if (!data || typeof data!=="object") return row;
    return {...row,data:Object.fromEntries(keys.filter(key=>Object.hasOwn(data,key)).map(key=>[key,Reflect.get(data,key)]))};
  });
}

// Only data fields may come from records. In particular a board cannot add
// an action to a read-only view, even if its payload passes the node schema.
const structured = {
  MapCanvas:["maps"], GraphCanvas:["nodes","edges"], CardGrid:["cards"],
  TransferAndSlotBoard:["items","slots","containers"], ClockAndTrackGrid:["tracks","clocks"],
  ThreadedChannelDeck:["channels","messages"],
  ParcelMap:["floors","activeFloorId","geometryMode","hexMeta","routes","gridMeta","parcels","portals","tokens","lenses","focusOverlay"],
  CycleDial:["label","segments","filled","currentPhaseLabel","nextThresholdLabel","tone"],
  BoardView:["columns"],
  ProgressBar:["label","current","max","unit","thresholds","vagueText"],
  MatrixGrid:["rows","columns","cells"],
  FolioCard:["cards"],
  Constellation:["nodes","edges","domainBadges","poolBar"],
} as const;
function dataOnly(value:unknown) {
  if (!value || typeof value!=="object") return;
  for (const [key,child] of Object.entries(value)) {
    if (["actions","rowAction","primaryAction","batchActions","verbForm","interactiveVerb","moveAction","compose","verb"].includes(key))
      throw new TypeError("Declare actions in the panel");
    dataOnly(child);
  }
}

// Preserve every digit of integral balances, including custom story currencies.
const currencies=new Set(Intl.supportedValuesOf("currency"));
type CurrencyFormats=Map<string,Intl.NumberFormat>;
function money(formats:CurrencyFormats,value:number,unit:string,scale?:number) {
  if (!Number.isSafeInteger(value)) throw new RangeError("Check this amount");
  if (currencies.has(unit) && !formats.has(unit))
    formats.set(unit,new Intl.NumberFormat("en-US",{style:"currency",currency:unit}));
  const format=formats.get(unit);
  const places=scale ?? format?.resolvedOptions().maximumFractionDigits;
  if (places==null) return value+" minor units · "+unit;
  if (!Number.isInteger(places) || places<0 || places>100) throw new RangeError("Check this currency scale");
  const digits=String(Math.abs(value)).padStart(places+1,"0");
  const whole=digits.slice(0,digits.length-places).replace(/\B(?=(\d{3})+(?!\d))/g,",");
  const amount=whole+(places ? "."+digits.slice(-places) : "");
  const sign=value<0 ? "−" : "";
  if (!format) return sign+amount+" "+unit;
  const symbol=format.formatToParts(0).find(p=>p.type==="currency")!.value;
  return sign+symbol+(/[A-Z]$/.test(symbol) ? " " : "")+amount;
}
function byCurrency(formats:CurrencyFormats,...terms:unknown[]) {
  const totals=new Map<string,{value:number;places?:number}>();
  terms.forEach((rows,index)=>{
    if (!Array.isArray(rows)) return;
    for (const {group,value,minorUnits} of rows) {
      const prior=totals.get(group);
      if (prior?.places!=null && minorUnits!=null && prior.places!==minorUnits) throw new Error("Mixed currency scales");
      totals.set(group,{value:(prior?.value ?? 0)+(index===2 ? -value : value),places:minorUnits ?? prior?.places});
    }
  });
  return Array.from(totals,([unit,{value,places}])=>money(formats,value,unit,places)).join(" · ") || "—";
}

function bind(spec:Template,primary:string,pages:Record<string,Page>,aggregations:Record<string,unknown>,q:HydrationRequest,
  verbs:SlotPanel["verbs"]) {
  const resolve=(path:string,row?:Page["items"][number],rowQuery=primary)=>{
    if (path==="$povEntityId") return q.viewerMembrane.povEntityId;
    if (path==="$selectedId") return q.selectedId;
    const [query,...parts]=path.split(".");
    const item=query===rowQuery && row ? row : pages[query]?.items[0];
    if (!item) return;
    return lookupPath(item.data,parts.join(".")) ?? lookupPath(item,parts.join("."));
  };
  const display=(value:unknown):DisplayValue=>{
    if (typeof value==="string" || typeof value==="number" || value && typeof value==="object" && "kind" in value)
      return value as DisplayValue;
    throw new TypeError("Choose a display value for this field");
  };
  const page=pages[primary];
  const formats:CurrencyFormats=new Map();
  const bindings=Object.entries(spec.$bind ?? {});
  const allowed=spec.audiences.filter(a=>permitted(q.viewerMembrane,a));
  function collection(path:string) {
    const [name]=path.split(".");
    const items=pages[name]?.items ?? [];
    const values=items.flatMap(item=>resolve(path,item,name));
    dataOnly(values);
    return values;
  }
  // A named collection may hold a complete array, or bind its individual
  // display fields from each record. The output is always schema-checked.
  function project(prefix:string) {
    const fields=bindings.filter(([key])=>key.startsWith(prefix+"."));
    if (!fields.length) return [];
    const [name]=fields[0][1].split(".");
    return (pages[name]?.items ?? []).map(item=>{
      const data=Object.fromEntries(fields.map(([key,path])=>[key.slice(prefix.length+1),resolve(path,item,name)]));
      dataOnly(data);
      return data;
    });
  }
  function graph(node:NodeOf<"Constellation">) {
    const nodes=new Map(node.nodes.map(n=>[n.id,n]));
    const edges=[...node.edges];
    const sets=new Set(bindings.flatMap(([key])=>key.startsWith("Constellation.nodes.") ? [key.split(".")[2]] : []));
    for (const set of sets) {
      for (const row of project("Constellation.nodes."+set)) {
        const entityId=row.entityId;
        if (typeof entityId!=="string" || typeof row.label!=="string" || typeof row.summary!=="string") continue;
        const id=set+":"+entityId;
        nodes.set(id,{id,entityId,label:row.label,summary:row.summary,
          ...(typeof row.badge==="string" && {domainBadge:{label:row.badge}})});
      }
    }
    // Endpoint namespaces are part of the declaration, so an office and
    // a vote can refer to the same person across different named queries.
    const links=new Set(bindings.flatMap(([key])=>key.startsWith("Constellation.edges.") ? [key.split(".").slice(2,5).join(".")] : []));
    for (const link of links) {
      const [a,b,kind]=link.split(".");
      for (const row of project("Constellation.edges."+link)) {
        const from=a+":"+row.from,to=b+":"+row.to;
        if (nodes.has(from) && nodes.has(to) && typeof row.label==="string")
          edges.push({from,to,kind,label:row.label,polarity:"neutral"});
      }
    }
    return {...node,nodes:[...nodes.values()],edges};
  }
  function matrix(node:NodeOf<"MatrixGrid">) {
    const link=bindings.find(([key])=>key.startsWith("MatrixGrid.links."));
    if (!link) return node;
    const kind=link[0].slice("MatrixGrid.links.".length);
    const points=new Map(collection(spec.$bind!["MatrixGrid.points"]).map(p=>[lookupPath(p,"id"),lookupPath(p,"label")]));
    const rows=new Map<string,string>(),columns=new Map<string,string>(),cells:typeof node.cells=[];
    for (const e of collection(link[1])) {
      if (lookupPath(e,"kind")!==kind) continue;
      const from=lookupPath(e,"from"),to=lookupPath(e,"to"),polarity=lookupPath(e,"polarity");
      const row=points.get(to),column=points.get(from);
      if (typeof row!=="string" || typeof column!=="string" || typeof from!=="string" || typeof to!=="string")
        throw new TypeError("Choose labels for both ends of each link");
      rows.set(to,row);columns.set(from,column);
      cells.push({rowId:to,columnId:from,value:display(lookupPath(e,"label") ?? kind),
        tone:polarity==="positive" ? "pos" : polarity==="negative" ? "neg" : "info",
        icon:polarity==="positive" ? "✓" : polarity==="negative" ? "×" : "◷"});
    }
    return {...node,rows:Array.from(rows,([id,label])=>({id,label})),columns:Array.from(columns,([id,label])=>({id,label})),cells};
  }
  function metric<T extends {label:string;value:DisplayValue}>(item:T) {
    const aggregate=spec.$agg?.[item.label],binding=spec.$bind?.[item.label];
    if (!aggregate && !binding) return item;
    const value=aggregate ? aggregations[aggregate] : resolve(binding!);
    if (aggregate && spec.queries?.[aggregate]?.byCurrency) {
      const plus=spec.$agg?.[item.label+".plus"],minus=spec.$agg?.[item.label+".minus"];
      return {...item,value:byCurrency(formats,value,plus && aggregations[plus],minus && aggregations[minus])};
    }
    return {...item,value:Array.isArray(value) && aggregate ? value.map(v=>[v.group,v.value ?? "—"].join(" ")).join(" · ") || "—"
      : display(value ?? "—")};
  }
  function expand(node:ViewNode):ViewNode[] {
    if (node.type==="ComparisonSplit" && node.rightVeilOpenOnly && !allowed.some(a=>a!=="pov_actor"))
      return node.left.flatMap(expand);
    if (node.type==="CycleDial") {
      const path=spec.$bind?.["CycleDial.label"] ?? spec.$bind?.["CycleDial.filled"];
      if (path) {
        const [name]=path.split(".");
        return (pages[name]?.items ?? []).flatMap(item=>resolve(path,item,name)==null ? [] : [fill(node,item,name)]);
      }
    }
    return [fill(node)];
  }
  function fill(node:ViewNode,row?:Page["items"][number],name=primary):ViewNode {
    if (node.type==="WorkspaceShell") return {...node,children:node.children.flatMap(expand)};
    if (node.type==="TabGroup") return {...node,tabs:node.tabs.map(t=>({...t,children:t.children.flatMap(expand)}))};
    if (Object.hasOwn(structured,node.type)) {
      node={...node};
      for (const key of structured[node.type as keyof typeof structured]) {
        const path=spec.$bind?.[node.type+"."+key] ?? spec.$bind?.[key];
        if (!path) {
          if (bindings.some(([k])=>k.startsWith(node.type+"."+key+".")) &&
            ["MapCanvas","GraphCanvas","CardGrid","TransferAndSlotBoard","ClockAndTrackGrid","ThreadedChannelDeck"].includes(node.type))
            Reflect.set(node,key,project(node.type+"."+key));
          continue;
        }
        const many=["MapCanvas","GraphCanvas","CardGrid","TransferAndSlotBoard","ClockAndTrackGrid","ThreadedChannelDeck"].includes(node.type) || node.type==="Constellation" && (key==="nodes" || key==="edges") ||
          node.type==="MatrixGrid" || node.type==="FolioCard";
        if (!many && !pages[path.split(".")[0]]?.items.length)
          return {type:"EmptyNotice",title:spec.title,body:"No entries match this view."};
        let value=many ? collection(path) : resolve(path,row,name);
        if (Array.isArray(value) && ["nodes","rows","columns"].includes(key))
          value=[...new Map(value.map(v=>[lookupPath(v,"id"),v])).values()];
        if (value===undefined) throw new TypeError("Choose a matching field for this panel");
        dataOnly(value);
        Reflect.set(node,key,value);
      }
    }
    if (node.type==="Constellation") {
      const result=graph(node);
      return result.nodes.length ? result : {type:"EmptyNotice",title:spec.title,body:"No connections match this view."};
    }
    if (node.type==="MatrixGrid") return matrix(page.nextCursor ? {...node,pagination:{next:page.nextCursor}} : node);
    if (node.type==="FolioCard" && spec.$bind?.["FolioCard.cards.title"])
      return {...node,cards:project("FolioCard.cards") as typeof node.cards};
    if (node.type==="Accordion") return {...node,children:node.children.flatMap(expand)};
    if (node.type==="ComparisonSplit") return {...node,left:node.left.flatMap(expand),right:node.right.flatMap(expand)};
    if (node.type==="LedgerTable" && page) {
      const {rowAction,...table}=node;
      const rows=page.items.map(item=>{
        const cells=Object.fromEntries(node.columns.map(col=>{
          const value=resolve(spec.$bind?.[col.key] ?? primary+"."+col.key,item);
          const currency=lookupPath(item.data,"currency"),scale=lookupPath(item.data,"minorUnits");
          if (col.format==="amount" && typeof currency==="string" && typeof value==="number") {
            const vague=lookupPath(item.data,"vagueProse");
            return [col.key,lookupPath(item.data,"amountMode")==="vague" && typeof vague==="string" ?
              vague+" · "+currency : money(formats,value,currency,typeof scale==="number" ? scale : undefined)];
          }
          return [col.key,display(value==null || typeof value==="string" && !value.trim() ? "—" : value)];
        }));
        const action=rowAction && !q.readOnlyCompanion && allowed.includes(rowAction.button.audience)
          && (!rowAction.when || lookupPath(item.data,rowAction.when.field)===rowAction.when.equals)
          ? {...rowAction.button,args:{...rowAction.button.args,[rowAction.recordArg]:item.recordId}} : undefined;
        return {id:item.recordId,cells,...(action && {actions:[action]})};
      });
      return {...table,rows,pagination:{...(page.nextCursor && {next:page.nextCursor})}};
    }
    if (node.type==="TimelineList" && page) {
      const items=page.items.map(item=>{
        const title=resolve(spec.$bind?.title ?? primary+".title",item),body=resolve(spec.$bind?.body ?? primary+".body",item);
        if (typeof title!=="string") throw new TypeError("Choose a timeline title");
        return {id:item.recordId,title,...(typeof body==="string" && {body})};
      });
      return {...node,items,pagination:{...(page.nextCursor && {next:page.nextCursor})}};
    }
    if (node.type==="MetricRow" || node.type==="PortfolioHeader") return {...node,items:node.items.map(metric)};
    if (node.type==="KeyValueList") return {...node,entries:node.entries.map(metric)};
    return node;
  }
  const {specId,audiences,title,bindings:legacy,entityKindFilter,...document}=spec;
  if (legacy?.length) throw new TypeError("Choose named bindings for this workspace");
  // Shared workspaces declare their editors alongside the display nodes.
  // Omit inaccessible controls before binding. Validation still checks the
  // complete document, including every nested action, against the active lens.
  const nodes=spec.nodes.filter(node=>node.type!=="VerbForm" && node.type!=="ActionButton" || allowed.includes(node.audience));
  const expanded=nodes.flatMap(expand);
  if (!expanded.length) expanded.push({type:"EmptyNotice",title,body:"No entries match this view."});
  const result=validateViewSpec({...document,title,nodes:expanded},{hostSlot:q.hostSlot,
    audiences:allowed,povEntityId:q.viewerMembrane.povEntityId,runtimeBound:true,
    verbAudience:name=>Object.hasOwn(verbs,name) ? verbs[name] : undefined});
  if (!result.ok) throw new TypeError(result.errors.join(" "));
  return {...result.value,specId,title};
}

async function parent(tx:TransactionSql,c:Cut,q:HydrationRequest,b:QueryOwner,raw:Template,verbs:SlotPanel["verbs"],itemFields?:string[]) {
  if (b.id!==q.blueprintId || raw.specId!==q.specId || !access(raw,q.viewerMembrane) || q.hostSlot && raw.hostSlot!==q.hostSlot)
    throw new Error("Workspace unavailable to this viewer");
  let spec=q.readOnlyCompanion ? readOnlyView(raw) : raw;
  if (!spec) return null;
  const allowed=spec.audiences.filter(a=>permitted(q.viewerMembrane,a));
  spec=projectAudience(spec,allowed,q.viewerMembrane.povEntityId);
  if (!spec.nodes.length) return null;
  const queries=Object.entries(spec.queries ?? {});
  const primary=spec.workspace?.query ?? queries.find(([,v])=>!v.aggregate)?.[0];
  if (!primary || !spec.queries?.[primary] || queries.length>64) throw new TypeError("Choose a primary workspace query");
  const ask=viewQuerySource(q,b,spec.queries[primary]);
  for (const key of Object.keys(q.filters ?? {})) if (Object.hasOwn(ask.filters,key)) throw new TypeError("Fixed filter");
  const page=await queryRecordsAt(tx,c,{...ask,filters:{...ask.filters,...q.filters},q:q.q,cursor:q.cursor,limit:q.limit ?? ask.limit});
  const pages:Record<string,Page>=Object.create(null),aggregations:Record<string,unknown>=Object.create(null);
  pages[primary]=page;
  // Pipeline independent named reads in small batches inside the same snapshot.
  const relatedQueries=queries.filter(([name])=>name!==primary && (name!==spec.workspace?.detailQuery || q.selectedId));
  for (let i=0;i<relatedQueries.length;i+=4) {
    await Promise.all(relatedQueries.slice(i,i+4).map(async ([name,query])=>{
      const request=viewQuerySource(q,b,query);
      for (const [key,value] of Object.entries(request.filters))
        if (value==="$pageIds") request.filters[key]=q.selectedId ? [q.selectedId] : page.items.map(item=>item.recordId);
      if (query.aggregate) {
        const values=await aggregateAt(tx,c,request);
        aggregations[name]=query.groupBy ? values : values[0].value;
      } else pages[name]=await queryRecordsAt(tx,c,request);
    }));
    if (size(pages)+size(aggregations)>262144) throw new RangeError("Narrow the workspace selection");
  }
  const down=!allowed.some(a=>a!=="pov_actor");
  const { [primary]:main,...related }=pages;
  const response={...main,spec:bind(spec,primary,pages,aggregations,q,verbs),related,aggregations,
    items:itemFields ? projectViewRows(main.items,itemFields) : main.items,
    extensions:Object.create(null) as Record<string,Contribution>,extensionFaults:[] as Fault[]};
  await projectMaps(tx,c,q.viewerMembrane,response.spec.nodes);
  if (down) {
    scrubSupplement(response.items);
    scrubSupplement(response.related);
  }
  if (size(response)>262144) throw new RangeError("Narrow the workspace selection");
  return response;
}

async function extension(tx:TransactionSql,c:Cut,b:BlueprintBundle,q:HydrationRequest,pageIds:string[]):Promise<Contribution> {
  return tx.savepoint(async sub=>{
    validateExtension(b);
    const x=b.extendsWorkspace!;
    const panels=b.viewSpecs.filter(s=>access(s,q.viewerMembrane) && (!q.readOnlyCompanion || s.readOnlyMode!=="omit_panel"))
      .map(s=>projectAudience(s,s.audiences.filter(a=>permitted(q.viewerMembrane,a)),q.viewerMembrane.povEntityId))
      .filter(s=>s.nodes.length);
    if (!panels.length) return {status:"ok" as const,data:[],queries:{},slots:{target:x.target}};
    const spec=panels.find(s=>s.queries && (!x.query || Object.hasOwn(s.queries,x.query)));
    const queries=Object.entries(spec?.queries ?? {});
    if (!queries.length && x.tableId) queries.push(["rows",{tableId:x.tableId}]);
    const name=x.query ?? spec?.workspace?.query ?? queries[0]?.[0];
    if (!name || queries.length>64) throw new Error("Missing extension query");
    const data:Record<string,ExtensionData>=Object.create(null);
    for (const [key,query] of queries) {
      const request=viewQuerySource(q,b,query);
      data[key]=pageIds.length ? await joinedAt(sub,c,request,pageIds) : [];
      if (size(data)>262144) throw new RangeError("Narrow this extension");
    }
    if (!data[name]) throw new Error("Unknown extension query");
    const slots={...x};
    const visible=new Set(panels.map(s=>s.specId));
    const available=(slot:{specId?:string})=>!slot.specId || visible.has(slot.specId);
    if (slots.subTabs) slots.subTabs=slots.subTabs.filter(available);
    if (slots.detailSections) slots.detailSections=slots.detailSections.filter(available);
    if (slots.joinedColumns) slots.joinedColumns=slots.joinedColumns.filter(available);
    if (slots.badges) slots.badges=slots.badges.filter(available);
    if (slots.rowActions) {
      slots.rowActions=slots.rowActions.filter(action=>!q.readOnlyCompanion && available(action)
        && b.verbs.some(v=>v.name===action.verb && permitted(q.viewerMembrane,v.audience)));
      if (!slots.rowActions.length) delete slots.rowActions;
    }
    if (q.viewerMembrane.veilState==="down") scrubSupplement(data);
    const {[name]:rows,...other}=data;
    return {status:"ok" as const,data:rows,queries:other,slots};
  });
}

async function compose(sql:Database,c:Cut,q:HydrationRequest,response:NonNullable<Awaited<ReturnType<typeof parent>>>,
  contributors:BlueprintBundle[]) {
  if (!contributors.length) return response;
  const fail=(b:BlueprintBundle,error:unknown)=>{
    const fault=extensionFault(b,error);
    response.extensionFaults.push(fault);
    response.extensions[b.id]={status:"faulted",error:fault.reason};
  };
  let ordered:BlueprintBundle[];
  try {ordered=compositionOrder(contributors);}
  catch (error) {
    for (const b of contributors) fail(b,error);
    return response;
  }
  const pageIds=response.items.map(r=>r.recordId);
  const run=async(b:BlueprintBundle)=>{
    try {
      if ("savepoint" in sql) return await extension(sql,c,b,q,pageIds);
      return await atReadCut(sql,{...q,asOfStateSeq:response.asOfStateSeq,realityId:response.realityId},
        (tx,c)=>extension(tx,c,b,q,pageIds));
    } catch (error) {return {status:"faulted" as const,error};}
  };
  // Savepoints form a stack on a single connection. A pool can dispatch all
  // four pinned reads in parallel, a caller-owned transaction must serialize.
  const results:Awaited<ReturnType<typeof run>>[]=[];
  if ("savepoint" in sql) for (const b of ordered) results.push(await run(b));
  else results.push(...await Promise.all(ordered.map(run)));
  ordered.forEach((b,i)=>{
    const result=results[i];
    if (result.status==="faulted") return fail(b,result.error);
    response.extensions[b.id]=result;
    if (size(response)>262144) fail(b,new RangeError("Narrow the extension page"));
  });
  return response;
}

// CORE §9.2. Resolve the active mounts once, including contributors outside
// an optional parent filter. Only matching extensions need their complete
// declaration for validateExtension. Parent panels need no handlers or schemas.
export async function slotPanels(sql:TransactionSql,c:Cut,q:{hostSlot?:ViewSpecV2HostSlot;blueprintId?:string;specId?:string},
  audiences:readonly BlueprintAudience[]) {
  const rows=await sql`WITH mounts AS MATERIALIZED (
      SELECT m.blueprint_id,m.semver,m.bundle_jsonb,b.*
      FROM (${blueprintRows(sql,c,"mount")}) m
      CROSS JOIN LATERAL jsonb_to_record(m.bundle_jsonb) b("viewSpecs" jsonb,verbs jsonb,tables jsonb,
        components jsonb,"extendsWorkspace" jsonb)
      WHERE m.enabled AND m.granularity<>'off' ORDER BY m.blueprint_id LIMIT 201
    ), panels AS MATERIALIZED (
      SELECT m.blueprint_id,v.spec,v.i
      FROM mounts m CROSS JOIN LATERAL jsonb_array_elements(m."viewSpecs") WITH ORDINALITY v(spec,i)
      WHERE ${q.hostSlot ? sql`v.spec->>'hostSlot'=${q.hostSlot} AND` : sql``} v.spec->'audiences' ?| ${audiences}::text[]
        ${q.blueprintId ? sql`AND m.blueprint_id=${q.blueprintId}` : sql``}
        ${q.specId ? sql`AND v.spec->>'specId'=${q.specId}` : sql`AND NOT EXISTS (SELECT FROM jsonb_array_elements(
          coalesce(m."extendsWorkspace"->'subTabs','[]'::jsonb) ||
          coalesce(m."extendsWorkspace"->'detailSections','[]'::jsonb)) tab
          WHERE tab->>'specId'=v.spec->>'specId')`}
      ORDER BY m.blueprint_id,v.i LIMIT 201
    ), grouped AS (
      SELECT blueprint_id,jsonb_agg(spec ORDER BY i) AS specs,bool_or(spec ? 'queries') AS named,
        bool_or(NOT spec ? 'queries') AS components
      FROM panels GROUP BY blueprint_id
    ), inputs AS (
      SELECT m.blueprint_id,CASE WHEN g.specs IS NOT NULL THEN jsonb_build_object(
          'semver',m.semver,'specs',g.specs,
          'verbs',(SELECT jsonb_object_agg(verb->>'name',verb->'audience') FROM jsonb_array_elements(m.verbs) verb),
          'tables',CASE WHEN g.named THEN (SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
            'tableId',t->'tableId','audiences',t->'audiences','indexMap',t->'indexMap','refs',t->'refs'))) FROM jsonb_array_elements(m.tables) t) END,
          'components',CASE WHEN g.components THEN (SELECT jsonb_agg(field->'componentId') FROM jsonb_array_elements(m.components) field
            WHERE NOT field ? 'audiences' OR field->'audiences' ?| ${audiences}::text[]) END
        ) END AS slot,
        CASE WHEN m."extendsWorkspace"->>'target' IN (
          SELECT blueprint_id||':'||coalesce(spec#>>'{workspace,id}',spec->>'specId') FROM panels WHERE spec ? 'queries')
          THEN m.bundle_jsonb END AS contributor
      FROM mounts m LEFT JOIN grouped g USING(blueprint_id)
    ), sized AS (
      SELECT *,sum(octet_length(slot::text)) OVER () AS bytes,
        sum(octet_length(contributor::text)) OVER () AS extension_bytes FROM inputs
    )
    SELECT blueprint_id,bytes,extension_bytes,CASE WHEN bytes<=262144 THEN slot END AS slot,
      CASE WHEN extension_bytes<=4194304 THEN contributor END AS contributor
    FROM sized ORDER BY blueprint_id LIMIT 201`;
  const panels:Panel[]=[];
  const extensions=new Map<string,BlueprintBundle[]>();
  const bytes=Number(rows[0]?.bytes ?? 0);
  if (rows.length>200 || bytes>262144 || Number(rows[0]?.extension_bytes)>4194304)
    throw new RangeError("Select a smaller panel");
  for (const row of rows) {
    if (row.contributor) {
      const b:BlueprintBundle=row.contributor,target=b.extendsWorkspace!.target;
      const group=extensions.get(target) ?? [];
      group.push(b);
      extensions.set(target,group);
    }
    if (!row.slot) continue;
    const {semver,specs,tables,components}=row.slot;
    const verbs:Record<string,BlueprintAudience>=row.slot.verbs ?? {};
    for (const name of Object.keys(verbs)) verbs["bp."+row.blueprint_id+"."+name]=verbs[name];
    for (const spec of specs) panels.push({blueprint_id:row.blueprint_id,semver,spec,verbs,tables,components});
  }
  if (panels.length>200) throw new RangeError("Select a smaller panel");
  return {panels,extensions,bytes};
}

export type Panel={
  blueprint_id:string;semver:string;spec:BlueprintViewSpecTemplate;verbs:Record<string,BlueprintAudience>;
  tables:QueryOwner["tables"]|null;
  components:string[]|null;
  data?:Record<string,unknown>;
};

export async function hydrateViewSpecAt(tx:TransactionSql,c:Cut,panel:SlotPanel,q:HydrationRequest) {
  const response=await parent(tx,c,q,panel,panel.spec,panel.verbs,panel.itemFields);
  return response && compose(tx,c,q,response,panel.contributors);
}

export async function hydrateViewSpecV2(sql:Database,input:HydrationRequest) {
  const q={...pinnedScope(input)};
  const {c,response,contributors}=await atReadCut(sql,q,async (tx,c)=>{
    if (q.viewerMembrane.veilState==="down" && !q.viewerMembrane.povEntityId && q.viewerMembrane.audiences.includes("pov_actor")) {
      const [row]=await tx`select active_pov_entity_id id from rpe_v5.rpe_branch where world_id=${c.worldId} and branch_id=${c.branchId}`;
      const actor=row?.id ?? (await tx`select entity_id from (${effective(tx,c,{kind:"person"})}) e where not deleted
        and state_json#>>'{attributes,pov}'='true' order by entity_id limit 1`)[0]?.entity_id;
      if (actor) q.viewerMembrane={...q.viewerMembrane,povEntityId:actor,visibleEntityIds:[actor]};
    }
    const {panels,extensions}=await slotPanels(tx,c,q,q.viewerMembrane.audiences);
    const row=panels[0];
    if (!row || panels.length!==1) throw new Error("Workspace unavailable to this viewer");
    const target=row.blueprint_id+":"+(row.spec.workspace?.id ?? row.spec.specId);
    const owner={id:row.blueprint_id,tables:row.tables ?? undefined};
    return {c,response:await parent(tx,c,q,owner,row.spec,row.verbs),contributors:extensions.get(target) ?? []};
  });
  return response && compose(sql,c,q,response,contributors);
}

export const hydrateViewSpecV3=hydrateViewSpecV2;
