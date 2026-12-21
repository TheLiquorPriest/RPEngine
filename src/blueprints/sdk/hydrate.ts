// CORE §9.2, API ch. 7, UX §§4.1–4.3. Resolve the parent before any
// contributors. Only page keys, never an extension predicate, cross the join.
import type { TransactionSql } from "postgres";
import { type Scope,type Database,type Cut } from "../../kernel/cow/read";
import { compositionOrder, lookupPath, validateExtension } from "../forge/validate";
import { HOST_SLOT_ALLOWED_AUDIENCES, readOnlyView, validateViewSpec, type ViewSpecV2HostSlot, type BlueprintAudience,
  type DisplayValue, type ViewNode } from "../viewspec";
import { aggregateAt, joinedAt, pinnedScope, queryRecordsAt, type RecordQuery, type ViewerMembrane } from "./query";
import { atReadCut, mountsAt } from "./store";
import type { BlueprintBundle, BlueprintTableSpec, BlueprintViewSpecTemplate } from "./schema";

export interface HydrationRequest extends Scope {
  blueprintId:string;specId:string;hostSlot?:ViewSpecV2HostSlot;viewerMembrane:ViewerMembrane;
  cursor?:string;limit?:number;q?:string;filters?:RecordQuery["filters"];selectedId?:string;readOnlyCompanion?:boolean;
}
type Template=BlueprintViewSpecTemplate;
// A slot read only needs table permissions from the parent, never its guest source.
type QueryOwner={id:string;tables?:Pick<BlueprintTableSpec,"tableId"|"audiences">[]};
type SlotPanel=QueryOwner & {spec:Template;verbs:Record<string,BlueprintAudience>;contributors:BlueprintBundle[]};
type NamedQuery=NonNullable<Template["queries"]>[string];
type Page=Awaited<ReturnType<typeof queryRecordsAt>>;
type ExtensionData=Awaited<ReturnType<typeof joinedAt>>;
type Fault={blueprintId:string;status:"faulted";reason:string};
type Contribution={status:"ok";data:ExtensionData;queries:Record<string,ExtensionData>;
  slots:BlueprintBundle["extendsWorkspace"]}|{status:"faulted";error:string};
const size=(v:unknown)=>Buffer.byteLength(JSON.stringify(v));
function permitted(viewer:ViewerMembrane,a:BlueprintAudience) {
  return viewer.audiences.includes(a) && (viewer.veilState==="open" || a==="pov_actor");
}
function access(spec:Template,viewer:ViewerMembrane) {
  return spec.audiences.some(a=>permitted(viewer,a) && HOST_SLOT_ALLOWED_AUDIENCES[spec.hostSlot].includes(a));
}
function source(q:HydrationRequest,b:QueryOwner,query:NamedQuery) {
  const table=b.tables?.find(t=>t.tableId===query.tableId);
  if (!table || table.audiences && !table.audiences.some(a=>permitted(q.viewerMembrane,a))) throw new Error("Unavailable table");
  const filters={...query.filters};
  for (const [key,v] of Object.entries(filters)) if (v==="$selectedId") {
    if (!q.selectedId) throw new Error("Choose a record first");
    filters[key]=q.selectedId;
  }
  return {...query,blueprintId:b.id,viewerMembrane:q.viewerMembrane,filters};
}

// Only data fields may come from records. In particular a board cannot add
// an action to a read-only view, even if its payload passes the node schema.
const structured = {
  ParcelMap:["floors","activeFloorId","geometryMode","hexMeta","routes","gridMeta","parcels","portals","tokens","lenses","focusOverlay"],
  CycleDial:["label","segments","filled","currentPhaseLabel","nextThresholdLabel","tone"],
  BoardView:["columns"],
  ProgressBar:["label","current","max","unit","thresholds","vagueText"],
  Constellation:["nodes","edges","domainBadges","poolBar"],
} as const;
function dataOnly(value:unknown) {
  if (!value || typeof value!=="object") return;
  for (const [key,child] of Object.entries(value)) {
    if (["actions","primaryAction","batchActions","verbForm","interactiveVerb","verb"].includes(key))
      throw new TypeError("Declare actions in the panel");
    dataOnly(child);
  }
}

function bind(spec:Template,primary:string,pages:Record<string,Page>,aggregations:Record<string,unknown>,q:HydrationRequest,
  verbs:SlotPanel["verbs"]) {
  const resolve=(path:string,row?:Page["items"][number])=>{
    if (path==="$selectedId") return q.selectedId;
    const [query,...parts]=path.split(".");
    const item=query===primary && row ? row : pages[query]?.items[0];
    if (!item) return;
    return lookupPath(item.data,parts.join(".")) ?? lookupPath(item,parts.join("."));
  };
  const display=(value:unknown):DisplayValue=>{
    if (typeof value==="string" || typeof value==="number" || value && typeof value==="object" && "kind" in value)
      return value as DisplayValue;
    throw new TypeError("Choose a display value for this field");
  };
  const page=pages[primary];
  function metric<T extends {label:string;value:DisplayValue}>(item:T) {
    const aggregate=spec.$agg?.[item.label],binding=spec.$bind?.[item.label];
    if (!aggregate && !binding) return item;
    const value=aggregate ? aggregations[aggregate] : resolve(binding!);
    return {...item,value:Array.isArray(value) && aggregate ? value.map(v=>[v.group,v.value ?? "—"].join(" ")).join(" · ") || "—"
      : display(value ?? "—")};
  }
  function fill(node:ViewNode):ViewNode {
    if (Object.hasOwn(structured,node.type)) {
      node={...node};
      for (const key of structured[node.type as keyof typeof structured]) {
        const path=spec.$bind?.[node.type+"."+key] ?? spec.$bind?.[key];
        if (!path) continue;
        const query=path.split(".")[0];
        const rows=pages[query]?.items;
        if (rows && !rows.length) {
          return {type:"EmptyNotice",title:spec.title,body:"No entries match this view."};
        }
        let value=resolve(path);
        if (node.type==="Constellation" && query===primary && (key==="nodes" || key==="edges")) {
          const fields=page.items.flatMap(row=>resolve(path,row));
          value=key==="edges" ? fields : [...new Map(fields.map(v=>[lookupPath(v,"id"),v])).values()];
        }
        if (value===undefined) throw new TypeError("Choose a matching field for this panel");
        dataOnly(value);
        Reflect.set(node,key,value);
      }
    }
    if (node.type==="Accordion") return {...node,children:node.children.map(fill)};
    if (node.type==="ComparisonSplit") return {...node,left:node.left.map(fill),right:node.right.map(fill)};
    if (node.type==="LedgerTable" && page) {
      const rows=page.items.map(item=>({id:item.recordId,cells:Object.fromEntries(node.columns.map(col=>
        [col.key,display(resolve(spec.$bind?.[col.key] ?? primary+"."+col.key,item))]))}));
      return {...node,rows,pagination:{...(page.nextCursor && {next:page.nextCursor})}};
    }
    if (node.type==="TimelineList" && page) {
      const items=page.items.map(item=>{
        const title=resolve(spec.$bind?.title ?? primary+".title",item),body=resolve(spec.$bind?.body ?? primary+".body",item);
        if (typeof title!=="string") throw new TypeError("Choose a timeline title");
        return {id:item.recordId,title,...(typeof body==="string" && {body})};
      });
      return {...node,items,pagination:{...(page.nextCursor && {next:page.nextCursor})}};
    }
    if (node.type==="MetricRow") return {...node,items:node.items.map(metric)};
    if (node.type==="KeyValueList") return {...node,entries:node.entries.map(metric)};
    return node;
  }
  const {specId,audiences,title,bindings,entityKindFilter,...document}=spec;
  if (bindings?.length) throw new TypeError("Choose named bindings for this workspace");
  const allowed=audiences.filter(a=>permitted(q.viewerMembrane,a));
  // Shared workspaces declare their editors alongside the display nodes.
  // Omit inaccessible controls before binding. Validation still checks the
  // complete document, including every nested action, against the active lens.
  const nodes=spec.nodes.filter(node=>node.type!=="VerbForm" && node.type!=="ActionButton" || allowed.includes(node.audience));
  const result=validateViewSpec({...document,title,nodes:nodes.map(fill)},{hostSlot:q.hostSlot,
    audiences:allowed,
    verbAudience:name=>Object.hasOwn(verbs,name) ? verbs[name] : undefined});
  if (!result.ok) throw new TypeError(result.errors.join(" "));
  return {...result.value,specId,title};
}

async function parent(tx:TransactionSql,c:Cut,q:HydrationRequest,b:QueryOwner,raw:Template,verbs:SlotPanel["verbs"]) {
  if (b.id!==q.blueprintId || raw.specId!==q.specId || !access(raw,q.viewerMembrane) || q.hostSlot && raw.hostSlot!==q.hostSlot)
    throw new Error("Workspace unavailable to this viewer");
  const spec=q.readOnlyCompanion ? readOnlyView(raw) : raw;
  if (!spec) return null;
  const queries=Object.entries(spec.queries ?? {});
  const primary=spec.workspace?.query ?? queries.find(([,v])=>!v.aggregate)?.[0];
  if (!primary || !spec.queries?.[primary] || queries.length>64) throw new TypeError("Choose a primary workspace query");
  const ask=source(q,b,spec.queries[primary]);
  for (const key of Object.keys(q.filters ?? {})) if (Object.hasOwn(ask.filters,key)) throw new TypeError("Fixed filter");
  const page=await queryRecordsAt(tx,c,{...ask,filters:{...ask.filters,...q.filters},q:q.q,cursor:q.cursor,limit:q.limit ?? ask.limit});
  const pages:Record<string,Page>=Object.create(null),aggregations:Record<string,unknown>=Object.create(null);
  pages[primary]=page;
  for (const [name,query] of queries) {
    if (name===primary || name===spec.workspace?.detailQuery && !q.selectedId) continue;
    const request=source(q,b,query);
    if (query.aggregate) {
      const values=await aggregateAt(tx,c,request);
      aggregations[name]=query.groupBy ? values : values[0].value;
    } else pages[name]=await queryRecordsAt(tx,c,request);
    if (size(pages)+size(aggregations)>262144) throw new RangeError("Narrow the workspace selection");
  }
  const { [primary]:main,...related }=pages;
  const response={...main,spec:bind(spec,primary,pages,aggregations,q,verbs),related,aggregations,
    extensions:Object.create(null) as Record<string,Contribution>,extensionFaults:[] as Fault[]};
  if (size(response)>262144) throw new RangeError("Narrow the workspace selection");
  return response;
}

async function extension(tx:TransactionSql,c:Cut,b:BlueprintBundle,q:HydrationRequest,pageIds:string[]):Promise<Contribution> {
  return tx.savepoint(async sub=>{
    validateExtension(b);
    const x=b.extendsWorkspace!;
    const panels=b.viewSpecs.filter(s=>access(s,q.viewerMembrane) && (!q.readOnlyCompanion || s.readOnlyMode!=="omit_panel"));
    const spec=panels.find(s=>s.queries && (!x.query || Object.hasOwn(s.queries,x.query)));
    const queries=Object.entries(spec?.queries ?? {});
    if (!queries.length && x.tableId) queries.push(["rows",{tableId:x.tableId}]);
    const name=x.query ?? spec?.workspace?.query ?? queries[0]?.[0];
    if (!name || queries.length>64) throw new Error("Missing extension query");
    const data:Record<string,ExtensionData>=Object.create(null);
    for (const [key,query] of queries) {
      data[key]=await joinedAt(sub,c,source(q,b,query),pageIds);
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
    const {[name]:rows,...other}=data;
    return {status:"ok" as const,data:rows,queries:other,slots};
  });
}

async function compose(sql:Database,c:Cut,q:HydrationRequest,response:NonNullable<Awaited<ReturnType<typeof parent>>>,
  contributors:BlueprintBundle[]) {
  if (!contributors.length) return response;
  const fail=(b:BlueprintBundle)=>{
    const reason=b.title+" couldn’t load. Try again.";
    response.extensionFaults.push({blueprintId:b.id,reason,status:"faulted"});
    response.extensions[b.id]={status:"faulted",error:reason};
  };
  let ordered:BlueprintBundle[];
  try {ordered=compositionOrder(contributors);}
  catch {
    for (const b of contributors) fail(b);
    return response;
  }
  const pageIds=response.items.map(r=>r.recordId);
  const run=async(b:BlueprintBundle)=>{
    try {
      if ("savepoint" in sql) return await extension(sql,c,b,q,pageIds);
      return await atReadCut(sql,{...q,asOfStateSeq:response.asOfStateSeq,realityId:response.realityId},
        (tx,c)=>extension(tx,c,b,q,pageIds));
    } catch {return null;}
  };
  // Savepoints form a stack on a single connection. A pool can dispatch all
  // four pinned reads in parallel, a caller-owned transaction must serialize.
  const results:(Contribution|null)[]=[];
  if ("savepoint" in sql) for (const b of ordered) results.push(await run(b));
  else results.push(...await Promise.all(ordered.map(run)));
  ordered.forEach((b,i)=>{
    const result=results[i];
    if (!result) return fail(b);
    response.extensions[b.id]=result;
    if (size(response)>262144) fail(b);
  });
  return response;
}

export async function hydrateViewSpecAt(tx:TransactionSql,c:Cut,panel:SlotPanel,q:HydrationRequest) {
  const response=await parent(tx,c,q,panel,panel.spec,panel.verbs);
  return response && compose(tx,c,q,response,panel.contributors);
}

export async function hydrateViewSpecV2(sql:Database,input:HydrationRequest) {
  const q=pinnedScope(input);
  const {c,response,contributors}=await atReadCut(sql,q,async (tx,c)=>{
    const mounted=(await mountsAt(tx,c)).flatMap(m=>m.enabled && m.granularity!=="off" && m.bundle ? [m.bundle] : []);
    const b=mounted.find(b=>b.id===q.blueprintId),raw=b?.viewSpecs.find(s=>s.specId===q.specId);
    if (!b || !raw) throw new Error("Workspace unavailable to this viewer");
    const target=b.id+":"+(raw.workspace?.id ?? raw.specId);
    const verbs=Object.fromEntries(b.verbs.flatMap(v=>[[v.name,v.audience],["bp."+b.id+"."+v.name,v.audience]]));
    return {c,response:await parent(tx,c,q,b,raw,verbs),contributors:mounted.filter(m=>m.extendsWorkspace?.target===target)};
  });
  return response && compose(sql,c,q,response,contributors);
}
