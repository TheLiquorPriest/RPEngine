// UX-SPEC §§4.2–4.3. Validate the entire bound document, including hidden panels,
// row actions, empty states and both sides of comparisons, before rendering any of it.
import { compile } from "@earendil-works/pi-schema";
import {
  HOST_SLOT_ALLOWED_AUDIENCES, ViewSpecDocumentSchema, type BlueprintAudience, type ViewSpecV2HostSlot,
  ViewSpecV3DocumentSchema, type ViewSpecV3Document, type ViewSpecV2Document, type ViewSpecDocument, type HostSlot, type ViewNode,
} from "./schema";
import { auditHumanCopy } from "./human-copy";

const declarations=compile(ViewSpecV3DocumentSchema);
export function validateDeclaration(input:unknown,verbs?:Record<string,BlueprintAudience>):ViewSpecV3Document {
  const result=declarations.validate(input);
  if (!result.ok) throw new TypeError("Check the workspace declaration at "+result.errors[0].path);
  const spec=result.value;
  function visit(v:unknown,k="") {
    if (typeof v==="string") {
      if (!isPlainViewText(v) || primary.test(k) && auditHumanCopy(v).length) throw new TypeError("Use plain, readable workspace copy");
      if ((k==="query" || k.endsWith("Query")) && !Object.hasOwn(spec.queries,v)) throw new TypeError("Unknown named read");
    }
    if (!v || typeof v!=="object") return;
    const o=v as Record<string,unknown>;
    if (o.type==="TabGroup" && Array.isArray(o.tabs) && (!unique(o.tabs.map(t=>t.id)) || !o.tabs.some(t=>t.id===o.defaultTabId)))
      throw new TypeError("Choose a default tab from this group");
    if (o.type==="PortfolioHeader" && Array.isArray(o.kpis) && o.kpis.filter(i=>i.mobilePriority).length>3)
      throw new TypeError("Choose up to three priority figures");
    if (o.kind==="drawer") {
      const errors=new Set<string>();
      const form={...o,type:"VerbForm",triggerLabel:o.label} as NodeForm;
      inspect(form,spec.audiences,{verbAudience:verbs ? name=>verbs[name] : undefined},errors);
      humanFields(structuredClone(form),true,errors);
      if (errors.size) throw new TypeError([...errors].join(" "));
    }
    for (const [key,value] of Object.entries(v)) visit(value,key);
  }
  visit(spec);
  return spec;
}
type NodeForm=Extract<ViewNode,{type:"VerbForm"}>;
const documentValidator = compile(ViewSpecDocumentSchema);
const executable = /<\s*(?:\/?\s*[a-z][\w:-]*(?:\s|\/?>|$)|[!?])|javascript\s*:|\bon\w+\s*=|@import\b|url\s*\(|[{}]\s*[-\w]+\s*:/i;
const inlineStyle = /(?:^|[;\s])(?:--[\w-]+|(?:background|border|font|margin|padding|text|grid|flex|animation)(?:-[\w-]+)?|display|position|color|opacity|width|height|transform|visibility|z-index)\s*:/i;
const primary = /^(?:title|subtitle|label|summary|triggerLabel|submitLabel|leftLabel|rightLabel|currentPhaseLabel|nextThresholdLabel|readOnlyCopy|placeholder|kindBadge|aliasUsed)$/;
const keyName = /\b[a-z][a-z0-9]*[A-Z]\w*\b/;
const recordContainers = new Set(["rows", "cells", "cards", "items", "defaults", "args", "tokens", "parcels", "routes"]);

export function isPlainViewText(text: string) {
  return !executable.test(text) && !inlineStyle.test(text);
}

export interface MountScope {
  hostSlot?: ViewSpecV2HostSlot;
  readOnly?:boolean|string;
  readOnlyCompanion?:boolean;
  // Only the host may distinguish hydrated record text from authored panel copy.
  runtimeBound?: boolean;
  povEntityId?:string;
  authoring?:boolean;
  // Taken from the host's active veil / viewer membrane, never from Blueprint data.
  audiences?: readonly BlueprintAudience[];
  verbAudience?: (verb: string) => BlueprintAudience | undefined;
}
export type ValidationResult<T=ViewSpecV2Document> =
  | { ok: true; value: T; errors: [] }
  | { ok: false; errors: string[] };

function unique(values: string[]) {
  return new Set(values).size === values.length;
}

function inspect(node: ViewNode, allowed: readonly BlueprintAudience[], scope: MountScope, errors: Set<string>) {
  if (node.type === "ActionButton" || node.type === "VerbForm") {
    if (!allowed.includes(node.audience) || (!(node.type==="ActionButton" && node.shortcut) && scope.verbAudience && scope.verbAudience(node.verb) !== node.audience)) {
      errors.add("Match the action to its declared audience and panel.");
    }
    if (node.type === "VerbForm" && (!unique(node.fields.map(f => f.key)) || node.fields.some(f =>
      ["__proto__", "constructor", "prototype"].includes(f.key) ||
      ("min" in f && f.min !== undefined && f.max !== undefined && f.min > f.max)))) {
      errors.add("Give each input its own name and check the minimum and maximum values.");
    }
  }
  if ((node.type === "MetricRow" || node.type==="PortfolioHeader") && node.items.filter(item => item.mobilePriority).length > 3) {
    errors.add("Choose at most three figures to show first on phones.");
  }
  if (node.type === "LedgerTable") {
    const keys = node.columns.map(c => c.key);
    if (!unique(keys) || node.primaryColumn === node.secondaryColumn ||
        ![node.primaryColumn, node.secondaryColumn].every(k => keys.includes(k) && node.rows.every(r => Object.hasOwn(r.cells, k)))) {
      errors.add("Choose two different populated columns for the heading and subtitle of each mobile card.");
    }
    const ids = new Set<string>();
    for (const row of node.rows) {
      if (ids.has(row.id) || (row.parentId && !ids.has(row.parentId))) {
        errors.add("Give every entry a unique reference and put it after its parent.");
      }
      ids.add(row.id);
    }
  }
  if (node.type==="MatrixGrid") {
    const rows=node.rows.map(r=>r.id),columns=node.columns.map(r=>r.id);
    if (!unique(rows) || !unique(columns) || !unique(node.cells.map(c=>JSON.stringify([c.rowId,c.columnId]))) ||
      node.cells.some(c=>!rows.includes(c.rowId) || !columns.includes(c.columnId)))
      errors.add("Give each cell a single matching row and column.");
  }
  if (node.type==="BoardView" && (!unique(node.columns.map(c=>c.id)) ||
    !unique(node.columns.flatMap(c=>c.cards.map(card=>card.id))) ||
    node.columns.some(c=>c.count<c.cards.length || c.count>c.cards.length && !c.pagination)))
    errors.add("Check each stage count and give every card a different reference. Add pages for more cards.");
  if (node.type === "CycleDial" && node.filled > node.segments) errors.add("Use at most one mark per clock segment.");
  if (node.type === "Constellation") {
    const ids = node.nodes.map(n => n.id);
    if (!unique(ids) || node.edges.some(e => !ids.includes(e.from) || !ids.includes(e.to))) {
      errors.add("Give each point its own reference and connect only points on the chart.");
    }
  }
  if (node.type==="MapCanvas" && (!unique(node.maps.map(m=>m.id)) ||
    node.maps.some(m=>m.backing==="illustrated_underlay" && !m.imageMediaId || m.zoom!=null && m.zoom>26)))
    errors.add("Give each map a unique name, an illustration when needed and a supported zoom.");
  if (node.type==="GraphCanvas" && (!unique(node.nodes.map(n=>n.id)) || node.mode==="caseboard" &&
    node.edges.some(e=>!["supports","contradicts","suspect","alibi","motive","timeline"].includes(e.kind))))
    errors.add("Check point names and the connection type on the board.");
  if (node.type==="TabGroup" && !unique(node.tabs.map(t=>t.id))) errors.add("Give each tab its own name.");
  if (node.type === "ParcelMap") {
    const floors = node.floors?.map(f => f.id) ?? [];
    const rooms = node.parcels.map(p => p.id);
    const ids = node.tokens.map(t => t.id);
    if (node.geometryMode==="hex_grid" && !node.hexMeta || node.geometryMode==="node_route_map" && !node.routes ||
        node.routes?.some(r=>!rooms.includes(r.from) || !rooms.includes(r.to)))
      errors.add("Check the map scale and connect routes to places on this map.");
    if (!unique(floors) || !unique(rooms) || !unique(ids) || (node.activeFloorId && !floors.includes(node.activeFloorId)) ||
        node.parcels.some(p => floors.length ? !floors.includes(p.floorId ?? "") : !!p.floorId) ||
        node.tokens.some(t => !rooms.includes(t.parcelId)) ||
        node.portals.some(p => !rooms.includes(p.from) || !rooms.includes(p.to)) ||
        (node.focusOverlay && !ids.includes(node.focusOverlay.tokenId))) {
      errors.add("Check the floors, rooms and people on the plan. Each needs a matching location and a unique reference.");
    }
  }
}

// Project only schema-declared action positions. Payload fields named actions
// in data maps must not disappear just because this is a Companion view.
export function readOnlyView<T extends ViewSpecV2Document>(view:T):T|null {
  if (view.readOnlyMode==="omit_panel") return null;
  const copy=structuredClone(view);
  function strip(value:unknown) {
    if (!value || typeof value!=="object") return;
    for (const [key,child] of Object.entries(value)) {
      if (["args","defaults","cells","metrics"].includes(key) && !Array.isArray(child)) continue;
      if (["actions","batchActions","rowAction","primaryAction","verbForm","interactiveVerb","moveAction","compose"].includes(key)) {
        Reflect.deleteProperty(value,key);
      } else if (Array.isArray(child)) {
        const kept=child.filter(v=>v?.type!=="ActionButton" && v?.type!=="VerbForm" && v?.type!=="RowActions" && v?.type!=="ToolbarActions");
        Reflect.set(value,key,kept);
        kept.forEach(strip);
      } else strip(child);
    }
  }
  strip(copy.nodes);
  copy.nodes=copy.nodes.filter(n=>n.type!=="ActionButton" && n.type!=="VerbForm" && n.type!=="ToolbarActions" && n.type!=="RowActions");
  const fallback=copy.readOnlyCopy?.trim();
  const generic=!fallback || fallback==="Manage in Full Studio ↗" || fallback==="Manage these details in Full Studio.";
  if (generic) {
    delete copy.readOnlyCopy;
    copy.nodes=copy.nodes.filter(n=>n.type!=="Callout" || n.title!=="Read only" ||
      !["Manage in Full Studio ↗","Manage these details in Full Studio."].includes(n.body));
  } else if (!copy.nodes.some(n=>n.type==="Callout" && n.title==="Read only" && n.body===fallback)) {
    copy.nodes.push({type:"Callout",title:"Read only",tone:"info",body:fallback});
  }
  return copy.nodes.length ? copy : null;
}

// Project before executing named reads. Strip the reference as well as its
// value, including the empty container left by a removed action or metric.
export function projectAudience<T extends ViewSpecV2Document>(input:T,allowed:readonly BlueprintAudience[],pov?:string):T {
  const view=structuredClone(input);
  const down=!allowed.some(a=>a!=="pov_actor");
  const hidden=new Set(Object.entries(view.queries ?? {}).filter(([,q])=>down && (q.veilOpenOnly || q.lens==="legal_omniscient")).map(([name])=>name));
  const privateLabels=new Set<string>();
  for (const bindings of [view.$agg,view.$bind]) for (const [key,path] of Object.entries(bindings ?? {})) {
    if (hidden.has(path.split(".")[0])) {
      privateLabels.add(key.replace(/\.(plus|minus)$/,""));
      delete bindings![key];
    }
  }
  for (const name of hidden) delete view.queries![name];
  if (view.workspace?.detailQuery && hidden.has(view.workspace.detailQuery)) delete view.workspace.detailQuery;
  if (view.workspace?.query && hidden.has(view.workspace.query)) view.nodes=[];
  function keep(item:unknown):boolean {
    if (!item || typeof item!=="object") return true;
    const value=item as Record<string,unknown>;
    if (down && value.veilOpenOnly || Array.isArray(value.audiences) && !value.audiences.some(a=>allowed.includes(a)) ||
      value.audience && !allowed.includes(value.audience as BlueprintAudience)) return false;
    if (typeof value.label==="string" && privateLabels.has(value.label)) return false;
    for (const [key,child] of Object.entries(value)) {
      if (key==="args" || key==="defaults") {
        if (pov && child && typeof child==="object") for (const [k,v] of Object.entries(child))
          if (v==="$povEntityId") Reflect.set(child,k,pov);
        continue;
      }
      if (key==="cells" && !Array.isArray(child)) continue;
      if (Array.isArray(child)) {
        const result=[];
        for (const member of child) {
          if (down && member?.type==="ComparisonSplit" && member.rightVeilOpenOnly)
            result.push(...projectAudience({hostSlot:view.hostSlot,nodes:member.left},allowed,pov).nodes);
          else if (keep(member)) result.push(member);
        }
        value[key]=result;
      } else if (!keep(child)) delete value[key];
    }
    if (value.type==="GraphCanvas" && down) {
      const nodes=new Set((value.nodes as {id:string}[]).map(n=>n.id));
      value.edges=(value.edges as {from:string;to:string}[]).filter(e=>nodes.has(e.from) && nodes.has(e.to));
    }
    if (value.type==="ComparisonSplit" && down && Array.isArray(value.right) && !value.right.length) {
      const children=value.left;
      for (const key of Object.keys(value)) delete value[key];
      value.type="WorkspaceShell";value.children=children;
    }
    if (value.type==="LedgerTable" && value.rowAction && !Object.hasOwn(value.rowAction,"button")) delete value.rowAction;
    if (value.type==="MetricRow" || value.type==="PortfolioHeader") return !!value.hero || !!(value.items as unknown[]).length;
    if (down && (value.hiddenInVeilDown || value.lens==="legal_omniscient")) return false;
    if (value.type==="RowActions" || value.type==="ToolbarActions") return !!(value.actions as unknown[]).length;
    if (value.type==="TabGroup") return !!(value.tabs as unknown[]).length;
    return !Array.isArray(value.children) || !!value.children.length;
  }
  const root={nodes:view.nodes};
  keep(root);
  view.nodes=root.nodes;
  return view;
}

// Persisted v2 declarations keep their storage keys and defaults. Lift only
// their human-facing numeric controls when opening an existing workspace.
function humanFields(value:unknown,strict:boolean,errors:Set<string>) {
  if (!value || typeof value!=="object") return;
  if ("type" in value && value.type==="VerbForm") {
    const form=value as Extract<ViewNode,{type:"VerbForm"}>;
    form.fields=form.fields.flatMap((field):typeof form.fields=>{
      if (field.kind!=="number" && field.kind!=="text" && field.kind!=="amount") return [field];
      const percent=/(bps|basispoints)$/i.test(field.key) || /parts per ten thousand|\bbps\b/i.test(field.label);
      if (!percent && !/(?:cents|minor(?:units)?)$/i.test(field.key) && !/smallest (?:currency )?unit|\bcents\b/i.test(field.label)) return [field];
      if (strict) errors.add("Use a formatted amount or percentage for this input.");
      if (field.key==="minorUnits" && field.kind==="number") return [{...field,label:"Decimal places"}];
      const label=field.label.replace(/ in (?:the smallest (?:currency )?unit|parts per ten thousand).*$/i,"").replace(/\b(cents|bps)\b/gi,"").trim();
      const {key,required}=field;
      const limits=field.kind==="number" ? {min:field.min,max:field.max,step:field.step} : {};
      return [{key,required,...limits,kind:percent?"percent_bps":"currency",label:(label || (percent?"Share":"Amount"))+(percent?" (%)":"")}];
    });
  }
  for (const v of Object.values(value)) humanFields(v,strict,errors);
}

export function validateViewSpec(input:unknown,scope:MountScope & {hostSlot:HostSlot}):ValidationResult<ViewSpecDocument>;
export function validateViewSpec(input:unknown,scope?:MountScope):ValidationResult;
export function validateViewSpec(input: unknown, scope: MountScope = {}): ValidationResult {
  const errors = new Set<string>();
  try {
    const parsed = documentValidator.validate(input);
    if (!parsed.ok) {
      for (const { path, keyword } of parsed.errors) {
        if (/\/(primaryColumn|secondaryColumn)$/.test(path)) errors.add("Choose a heading and a subtitle column for mobile ledger cards.");
        else if (path.endsWith("/emptyNotice")) errors.add("Add an empty notice explaining what this collection will hold.");
        else if (keyword === "maxItems") errors.add("Split the figures into groups of up to four.");
        else errors.add("Check the required fields and value types for this component in Blueprint Forge.");
      }
      return { ok: false, errors: [...errors] };
    }
    const { hostSlot } = parsed.value;
    const permissions = HOST_SLOT_ALLOWED_AUDIENCES[hostSlot];
    const viewer=scope.audiences ?? (hostSlot==="wiki.entity.infobox" || hostSlot==="world.atlas.lens" ||
      hostSlot==="timeline.receipt.card" ? ["pov_actor"] : permissions);
    const allowed=permissions.filter(a=>viewer.includes(a));
    const projected=scope.authoring ? structuredClone(parsed.value) : projectAudience(parsed.value,allowed,scope.povEntityId);
    humanFields(projected.nodes,projected.version===3,errors);
    const view=scope.readOnlyCompanion ? readOnlyView(projected) : projected;
    if (!view) return scope.hostSlot && scope.hostSlot!==hostSlot ? {ok:false,errors:["Choose the correct panel."]} :
      {ok:true,value:{...parsed.value,nodes:[]},errors:[]};
    if ((view.workspace || view.queries) && !view.readOnlyMode) errors.add("Choose how this panel appears on a read-only screen.");
    for (const binding of [...Object.values(view.$bind ?? {}),...Object.values(view.$agg ?? {})]) {
      const [query]=binding.split(".");
      if (/(^|\.)\d+(\.|$)/.test(binding) || !["$selectedId","$povEntityId","$activePlaceId","$activeOfficeId"].includes(query) && !Object.hasOwn(view.queries ?? {},query))
        errors.add("Bind the panel to a named query without numbered positions.");
    }
    if (scope.hostSlot && hostSlot !== scope.hostSlot) errors.add("Choose a view made for this panel.");


    function visit(value: unknown, key = "", recordText = false) {
      if (typeof value === "string") {
        if (!isPlainViewText(value)) errors.add("Use plain text. Remove markup, styles and scripts.");
        if (!recordText && primary.test(key) && (keyName.test(value) || auditHumanCopy(value).length)) {
          errors.add("Use a readable name such as “Soil fertility” in place of an internal key or identifier.");
        }
      } else if (Array.isArray(value)) {
        for (const item of value) visit(item, "", recordText);
      } else if (value && typeof value === "object") {
        if ("type" in value && typeof value.type === "string" && key !== "cells" && key !== "defaults" && key !== "args") {
          inspect(value as ViewNode, allowed, scope, errors);
        }
        for (const [name, item] of Object.entries(value)) {
          if (!isPlainViewText(name)) errors.add("Remove markup and styles from field names.");
          visit(item, name, recordText || (scope.runtimeBound === true && recordContainers.has(name)));
        }
      }
    }
    visit(view);
    return errors.size ? { ok: false, errors: [...errors] } : { ok: true, value: view, errors: [] };
  } catch {
    return { ok: false, errors: ["Check for circular references or excessive nesting in Blueprint Forge."] };
  }
}
