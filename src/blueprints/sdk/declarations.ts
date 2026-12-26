// CORE §15.4 / UX §13.3. Compile declarative packs against already projected
// rows. Never interpret a record as an action or let it choose a verb.
import { lookupPath } from "../forge/validate";
import type { Action, ActionDrawerSpec, BlueprintAudience, NodeOf, RowActionSpec, ToolbarActionSpec, ViewNode,
  ViewSpecV3Node, WorkspaceShellNode } from "../viewspec";
import type { queryRecordsAt } from "./query";
import { defineBlueprint, type BlueprintDefinition, type BlueprintVerbSpec } from "./schema";
import type { WorkspaceAppId, SuiteId, OfficeAuthorityGrant, MapOverlayProjection } from "../viewspec";

// CORE §15.4. A pack's subject area and the four user-facing suites have
// different vocabularies. A declared primary workspace supplies its suite.
const suites={
  spatial_world:"space-world",properties:"space-world",material_economy:"material-economy",
  character_rules:"character-vitality",vitality:"character-vitality",endeavors:"character-vitality",
  social_institutions:"society-intrigue",communications:"society-intrigue",reputation:"society-intrigue",
  investigations:"society-intrigue",commitments:"society-intrigue",
} as const satisfies Record<string,SuiteId>;

// Structural subset of the pack-owned PackV53Meta. Only host declarations
// enter bundle_jsonb, using the same schema as authored and mounted bundles.
export interface PackV53Declarations {
  readonly workspaceAppId:WorkspaceAppId;
  readonly suiteId:keyof typeof suites;
  readonly mapOverlayProjections:readonly MapOverlayProjection[];
  readonly verbAuthority?:Readonly<Record<string,{
    readonly authorityGrant?:OfficeAuthorityGrant;
    readonly authorityTargets?:readonly string[];
    readonly readOnlyInspection?:boolean;
  }>>;
}
export function definePackV53(definition:BlueprintDefinition,meta:PackV53Declarations) {
  const workspaceAppId=meta.workspaceAppId;
  const primary=definition.viewSpecs.find(s=>s.workspaceAppId===workspaceAppId && !s.extendsWorkspace);
  const verbs=definition.verbs.map((v):BlueprintVerbSpec=>{
    const rule=meta.verbAuthority?.[v.name];
    if (!rule) return v;
    const targets=rule.authorityTargets?.map(arg=>v.authorityTargets?.find(t=>t.arg===arg) ?? {arg});
    return {...v,...rule.authorityGrant && {authorityGrant:rule.authorityGrant},
      ...targets?.length && {authorityTargets:targets},
      ...rule.readOnlyInspection!=null && {readOnly:rule.readOnlyInspection}};
  });
  return defineBlueprint({...definition,workspaceAppId,suiteId:primary?.suiteId ?? suites[meta.suiteId],
    mapOverlayProjections:meta.mapOverlayProjections.map(p=>({...p})),verbs});
}

type Page=Awaited<ReturnType<typeof queryRecordsAt>>;
type Row=Page["items"][number];
type Command=RowActionSpec|ToolbarActionSpec;
type Scope={allowed:BlueprintAudience[];selectedId?:string;readOnly?:boolean;primary:string;
  pages:Record<string,Page>;aggregates:Record<string,unknown>;resolve:(path:string,row?:Row,name?:string)=>unknown;
  money:(amount:number,currency:string,places:number)=>string;maps:()=>unknown[]};
const get=(r:Row,k?:string)=>k && (lookupPath(r.data,k) ?? lookupPath(r,k));
const str=(v:unknown)=>typeof v==="number" || typeof v==="string" && v.trim() ? String(v) : undefined;
const label=(r:Row)=>str(get(r,"label") ?? get(r,"title") ?? get(r,"name")) ?? "Entry";
function numeric(v:unknown) {
  if (typeof v!=="number" || !Number.isFinite(v)) throw new TypeError("Choose a numeric workspace field");
  return v;
}
export function bindDeclarations(nodes:ViewSpecV3Node[],ctx:Scope):ViewNode[] {
  const {pages,allowed,resolve,aggregates}=ctx;
  const down=allowed.every(a=>a==="pov_actor");
  const rows=(q:string)=>pages[q]?.items ?? [];
  const show=(v:unknown,format?:string,r?:Row)=>{
    if (format==="currency" && v && typeof v==="object" && "currency" in v && "minorUnits" in v)
      return ctx.money(numeric(v.minorUnits),String(v.currency),Number((r && get(r,"minorUnits")) ?? 2));
    if (typeof v==="number") {
      if (format==="currency") return ctx.money(v,str(r && get(r,"currency")) ?? "$",Number((r && get(r,"minorUnits")) ?? 2));
      if (format==="percent_bps") return (v/100).toFixed(2)+"%";
      if (format==="duration") return v/60000+" min";
      if (format==="date_story") return new Date(v).toISOString().slice(0,10);
      return v.toLocaleString("en-US");
    }
    return str(v) ?? str(lookupPath(v,"prose")) ?? "—";
  };
  function form(a:ActionDrawerSpec,r?:Row):NodeOf<"VerbForm"> {
    const defaults={...a.defaults},id=r?.recordId ?? ctx.selectedId;
    const selected=(key:string)=>r && typeof get(r,key)==="string" ? String(get(r,key)) : id;
    if (id && a.recordArg) defaults[a.recordArg]=selected(a.recordArg)!;
    const fields=a.fields.filter(f=>!down || !f.hiddenInVeilDown);
    if (down) for (const f of a.fields) if (f.hiddenInVeilDown) delete defaults[f.key];
    for (const f of fields) if (f.autoBind==="$selectedId" && id) defaults[f.key]=selected(f.key)!;
    return {type:"VerbForm",triggerLabel:a.label,title:a.confirm?.title ?? a.title,description:a.confirm?.body,
      requiredAuthorityGrant:a.requiredAuthorityGrant,verb:a.verb,audience:a.audience,inputSchemaRef:a.inputSchemaRef,
      fields,defaults,previewMode:a.previewMode,submitLabel:a.submitLabel};
  }
  function actions(commands:Command[]=[],r?:Row):Action[] {
    if (ctx.readOnly) return [];
    return commands.flatMap((a):Action[]=>{
      if ("audience" in a && a.audience && !allowed.includes(a.audience)) return [];
      if (a.kind==="drawer") {
        const rule=a.when;
        if (rule && (!r || ![rule.equals].flat().includes(String(get(r,rule.field))))) return [];
        return [form(a,r)];
      }
      const ref=r && a.kind!=="navigate" ? str(get(r,a.kind==="open_mind"?a.entityField:
        a.kind==="jump_atlas"?a.placeField:a.recordArg)) ?? (a.kind==="pin_to_caseboard"?r.recordId:undefined) : undefined;
      if (!ref && a.kind!=="navigate") return [];
      return [{type:"ActionButton",variant:"secondary",label:a.label,verb:a.kind,audience:allowed[0],
        shortcut:{kind:a.kind,ref,title:r && label(r),sourceKind:a.kind==="pin_to_caseboard"?a.sourceKind:undefined,
          ...(a.kind==="navigate" && {app:a.targetWorkspaceAppId,spec:a.targetSpecId,tab:a.targetTabId})}}];
    });
  }
  const detail=(shell:WorkspaceShellNode):ViewNode[]=>{
    const drawer=shell.detailDrawer,id=ctx.selectedId;
    if (!drawer || !id) return [];
    const selected=rows(ctx.primary).find(r=>r.recordId===id) ?? Object.values(pages).flatMap(p=>p.items).find(r=>r.recordId===id);
    if (!selected) return [];
    const out:ViewNode[]=[{type:"Callout",tone:"info",title:show(get(selected,drawer.titleField)),
      body:str(get(selected,drawer.subtitleField)) ?? label(selected),actions:actions(drawer.actions,selected)}];
    for (const s of drawer.sections) {
      if (down && s.veilOpenOnly) continue;
      const entries=(s.query?rows(s.query):[selected]).flatMap(r=>s.fields.filter(f=>!down || !f.veilOpenOnly).map(f=>({
        label:f.label,value:show(get(r,f.field),f.format,r),entityRef:f.format==="entity_link"?str(get(r,f.field)):undefined})));
      if (entries.length) out.push({type:"Accordion",summary:s.title,defaultOpen:true,children:[{type:"KeyValueList",entries}]});
    }
    return out;
  };
  const kpi=(i:{valueBind?:string;valueAgg?:string;format?:string})=>{
    const v=i.valueAgg ? aggregates[i.valueAgg] : i.valueBind ? resolve(i.valueBind) : undefined;
    return Array.isArray(v) ? v.map(g=>i.format==="currency" && g.value!=null && g.group!=null ?
      ctx.money(numeric(g.value),String(g.group),g.minorUnits ?? 2) : show(g.value,i.format)+" "+g.group).join(" · ") || "—" :
      show(v,i.format,i.valueBind ? rows(i.valueBind.split(".")[0])[0] : undefined);
  };
  const details=nodes.some(n=>n.type==="WorkspaceShell" && n.detailDrawer);
  function bind(n:ViewSpecV3Node):ViewNode[] {
    if ("query" in n && !rows(n.query).length) return bind(n.emptyNotice);
    switch (n.type) {
      case "WorkspaceShell": {
        const selected=detail(n);
        return selected.length ? selected : [...bind(n.header),...(n.tabs ? bind(n.tabs) : []),...(n.body ?? []).flatMap(bind)];
      }
      case "PortfolioHeader": {
        const h=n.hero,split=!down && h.veilSplit;
        return [{type:n.type,hero:{label:split ? split.gmLabel : h.veilSplit?.povLabel ?? h.label,
          value:split ? kpi({valueAgg:split.gmAggKey,format:h.format}) : kpi(h),subtitle:split ? split.deltaSummary : h.subtitle},
          items:n.kpis.filter(i=>!down || !i.veilOpenOnly).map(i=>({label:i.label,tone:i.tone,unit:i.unit,
            mobilePriority:i.mobilePriority,value:kpi(i)})),actingAs:n.actingAs,scopeSwitcher:n.scopeSwitcher},...actions(n.toolbarActions)];
      }
      case "TabGroup": {
        const tabs=n.tabs.filter(t=>(!down || !t.veilOpenOnly) && (!t.audiences || t.audiences.some(a=>allowed.includes(a))))
          .map(t=>({id:t.id,label:t.label+(t.badgeAggKey && aggregates[t.badgeAggKey]!=null?" · "+show(aggregates[t.badgeAggKey]):""),
            children:t.nodes.flatMap(bind)}));
        return tabs.length ? [{type:n.type,tabs,defaultTabId:n.defaultTabId}] : [];
      }
      case "EmptyNotice": return [{type:n.type,title:n.title,body:n.body,primaryAction:n.primaryAction && actions([n.primaryAction])[0]}];
      case "Callout": return [{...n,actions:actions(n.actions)}];
      case "KeyValueList": {
        const entries=n.entries.filter(i=>!down || !i.veilOpenOnly).map(i=>({label:i.label,note:i.note,tone:i.tone,value:kpi(i)}));
        return entries.length ? [{type:n.type,dense:n.dense,entries}] : [];
      }
      case "LedgerTable": return [{type:n.type,primaryColumn:n.primaryColumn,secondaryColumn:n.secondaryColumn,
        columns:n.columns.map(({format,...c})=>c),rows:rows(n.query).map(r=>({id:r.recordId,actions:actions(n.rowActions,r),
          cells:Object.fromEntries(n.columns.map(c=>[c.key,show(get(r,c.key),c.format,r)]))})),
        pagination:{next:pages[n.query]?.nextCursor ?? undefined},emptyNotice:bind(n.emptyNotice)[0] as NodeOf<"EmptyNotice">}];
      case "TimelineList": return [{type:n.type,filters:n.filters,items:rows(n.query).map(r=>({id:r.recordId,title:label(r),
        storyDate:str(get(r,"storyDate")),body:str(get(r,"body") ?? get(r,"summary")),actions:actions(n.rowActions,r),
        sourceReceiptRef:str(get(r,"sourceReceiptRef") ?? get(r,"receiptId"))})),pagination:{next:pages[n.query]?.nextCursor ?? undefined},
        emptyNotice:bind(n.emptyNotice)[0] as NodeOf<"EmptyNotice">}];
      case "CardGrid": {
        const c=n.card;
        return [{type:n.type,pagination:{next:pages[n.query]?.nextCursor ?? undefined},cards:rows(n.query).map(r=>{
          const badge=str(get(r,c.badgeField));
          return {id:str(get(r,c.idField)) ?? r.recordId,detailId:details?r.recordId:undefined,title:show(get(r,c.titleField)),subtitle:str(get(r,c.subtitleField)),
            entityId:str(get(r,c.avatarEntityField)),badge:badge ? {label:badge,tone:c.statusToneMap?.[badge]} : undefined,
            body:c.metrics?.map(m=>m.label+" · "+show(get(r,m.field),m.format,r)).join("\n") || undefined,
            gauges:c.gauges?.map(g=>{
              const current=numeric(get(r,g.currentField)),max=numeric(g.maxLiteral ?? get(r,g.maxField));
              return {type:"ProgressBar" as const,label:g.label,current,max,unit:g.unit,
                thresholds:g.toneThresholds?.map(t=>({at:t.below,tone:t.tone}))};
            }),actions:actions([...(n.rowActions ?? []),...(c.footerAction?[c.footerAction]:[])],r)};
        }),emptyNotice:bind(n.emptyNotice)[0] as NodeOf<"EmptyNotice">}];
      }
      case "ClockAndTrackGrid": return [{type:n.type,pagination:{next:pages[n.query]?.nextCursor ?? undefined},tracks:rows(n.query).map(r=>{
        const stage=str(get(r,n.stageLabelField));
        return {id:r.recordId,label:show(get(r,n.titleField)),kind:n.layout==="clocks" || n.layout==="mixed" && get(r,"kind")==="clock" ? "clock" : "condition",
          current:numeric(get(r,n.currentField)),max:numeric(get(r,n.maxField)),tone:stage ? n.toneMap?.[stage] : undefined,
          detail:[get(r,n.subtitleField),stage,get(r,n.sensationSummaryField),get(r,n.allocationBadgesField)].flat().filter(Boolean).join(" · ") || undefined,
          actions:actions(n.stepActions,r)};
      })}];
      case "TransferAndSlotBoard": {
        const deck=n.slotDeck,items=new Map<string,NodeOf<"TransferAndSlotBoard">["items"][number]>();
        for (const c of [...n.containers,...(deck?[{id:undefined,query:deck.query}]:[])]) for (const r of rows(c.query))
          items.set(r.recordId,{id:r.recordId,label:label(r),slotId:str(get(r,"slotId") ?? get(r,"slot")),
            containerId:str(get(r,"containerId")) ?? c.id,actions:actions(n.itemActions,r),detail:str(get(r,"detail"))});
        return [{type:n.type,slots:deck?.slots.map(id=>({id,label:id})) ?? [],items:[...items.values()],
          containers:n.containers.map(c=>{const r=rows(c.query)[0];return {id:c.id,label:c.label,unit:c.unit,
            used:r && c.capacityUsedField ? numeric(get(r,c.capacityUsedField)) : undefined,
            capacity:r && c.capacityMaxField ? numeric(get(r,c.capacityMaxField)) : undefined};}),
          moveAction:actions([n.transferAction])[0],itemArg:n.transferAction.recordArg,moveLabel:n.mobileMoveSheetLabel},
          ...actions(deck?.swapPresetAction?[deck.swapPresetAction]:[]),...(!items.size?bind(n.emptyNotice):[])];
      }
      case "ThreadedChannelDeck": {
        const devices=new Map(rows(n.deviceFilterQuery).map(r=>[r.recordId,label(r)]));
        const channels=rows(n.threadsQuery).map(r=>({id:r.recordId,label:label(r),device:devices.get(String(get(r,"deviceId"))),
          actions:actions(n.markReadAction?[n.markReadAction]:[],r)}));
        if (n.broadcastsQuery) channels.push({id:"broadcasts",label:"Broadcasts",actions:[],device:undefined});
        return [{type:n.type,channels,backLabel:n.mobileBackLabel,messages:[...rows(n.messagesQuery),...n.broadcastsQuery?rows(n.broadcastsQuery):[]]
          .map(r=>({id:r.recordId,channelId:str(get(r,"threadId") ?? get(r,"channelId")) ?? "broadcasts",
            sender:show(get(r,"sender") ?? get(r,"senderName")),body:show(get(r,"body") ?? get(r,"text")),time:str(get(r,"time")),
            outgoing:get(r,"outgoing")===true,queued:get(r,"queued")===true,
            actions:n.pinToCaseboardEnabled ? actions([{id:"pin",label:"Pin to Caseboard",kind:"pin_to_caseboard",
              sourceKind:"diegetic_artifact",recordArg:"artifactId"}],r) : undefined})),
          compose:actions([n.composeAction])[0] as NodeOf<"VerbForm">|undefined,channelArg:n.composeAction.recordArg ?? "threadId"},
          ...actions(n.broadcastAction?[n.broadcastAction]:[]),...(!channels.length?bind(n.emptyNotice):[])];
      }
      case "MapCanvas": {
        const projected=ctx.maps();
        const maps=(projected.length ? projected : rows(ctx.primary).flatMap(r=>{
          const frame=r.data;
          return frame && typeof frame==="object" && "scale" in frame && "backing" in frame ? [frame] : [];
        })) as NodeOf<"MapCanvas">["maps"];
        return [...actions(n.toolbarActions),{type:n.type,maps:maps.filter(m=>n.supportedScales.includes(m.scale) &&
          n.supportedBackings.includes(m.backing)).sort((a,b)=>Number(b.scale===n.defaultScale)-Number(a.scale===n.defaultScale))}];
      }
      case "GraphCanvas": {
        const nodes=rows(n.nodeQuery).map(r=>({id:str(get(r,"id")) ?? r.recordId,label:label(r),summary:str(get(r,"summary")),
          entityId:str(get(r,"entityId")),group:n.nodeGrammars.find(g=>g.kind===get(r,"kind"))?.label}));
        const ids=new Set(nodes.map(v=>v.id));
        const edges=rows(n.edgeQuery).flatMap(r=>{
          const from=str(get(r,"from") ?? get(r,"fromEntityId")),to=str(get(r,"to") ?? get(r,"toEntityId"));
          const kind=str(get(r,"kind")) ?? "Link",g=n.edgeGrammars.find(e=>e.kind===kind);
          return from && to && ids.has(from) && ids.has(to) ? [{from,to,kind,label:g?.label,polarity:g?.polarity}] : [];
        });
        return [...actions(n.toolbarActions),{type:n.type,mode:n.mode,nodes,edges},
          ...(!nodes.length && n.mode!=="caseboard" ? bind(n.emptyNotice) : []),
          ...rows(n.nodeQuery).filter(r=>r.recordId===ctx.selectedId).flatMap(r=>actions(n.nodeInspectorActions,r))];
      }
    }
  }
  return nodes.flatMap(bind);
}
