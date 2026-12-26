// CORE §9.1, UX §§4.2–4.3. Validate authoring data and every nested action
// before allowing the batch arena to evaluate an otherwise inert declaration.
import { auditHumanCopy } from "../viewspec/human-copy";
import { compile } from "@earendil-works/pi-schema";
import { validateDeclaration,HOST_SLOT_ALLOWED_AUDIENCES, WORKSPACE_APP_IDS, validateViewSpec, type BlueprintAudience, type ViewNode } from "../viewspec";
import { creativeExports, defineBlueprint, type BlueprintBundle, type BlueprintDefinition, type BlueprintViewSpecTemplate } from "../sdk/schema";
import { compileGuest, topologicalRanks, type BlueprintExecutor } from "../sdk/runtime";

export function lookupPath(source: unknown, path: string): unknown {
  let node = source;
  if (path) for (const key of path.split(".")) {
    if (!node || typeof node !== "object" || !Object.hasOwn(node,key)) return;
    node = (node as Record<string,unknown>)[key];
  }
  return node;
}

// Bind only existing display fields. In particular a value may never supply an
// action, a path, an identifier, a node type or a viewer permission.
export function bindValue(nodes: unknown[], target: string, value: unknown) {
  const parts = target.split("."), key = parts.pop()!;
  const parent = lookupPath(nodes,parts.join("."));
  const dial = parent && typeof parent === "object" && "type" in parent && parent.type === "CycleDial"
    && ["segments","currentPhaseLabel","nextThresholdLabel"].includes(key);
  const strip = key === "label" && parts.at(-2) === "badges" && lookupPath(nodes,[...parts.slice(0,-2),"type"].join(".")) === "BadgeStrip";
  if (!parent || typeof parent !== "object" || !Object.hasOwn(parent,key) ||
    !dial && !strip && !/^(?:value|delta|body|current|max|filled|vagueText|subtitle|note|summary|text|after|before)$/.test(key) &&
    (parts.at(-1)!=="cells" && parts.at(-1)!=="metrics")) throw new TypeError("Invalid display binding");
  (parent as Record<string,unknown>)[key] = value;
}

export function validatePanel(spec: BlueprintBundle["viewSpecs"][number], verbs: Record<string,BlueprintAudience>,
  audiences: readonly BlueprintAudience[] = spec.audiences) {
  const {hostSlot,nodes,title,queries,workspace,$bind,$agg,readOnlyMode,readOnlyCopy} = spec;
  if ((queries || workspace) && spec.bindings?.length) throw new TypeError("Choose named bindings for this workspace");
  const result = validateViewSpec({ hostSlot,...(spec.version && {version:spec.version}),...(queries && {queries}),...(workspace && {workspace}),...($bind && {$bind}),...($agg && {$agg}),
    ...(readOnlyMode && {readOnlyMode}),...(readOnlyCopy && {readOnlyCopy}),nodes:[{type:"EmptyNotice",title,body:title},...nodes] },
    { hostSlot,audiences,authoring:audiences===spec.audiences,verbAudience:name=>Object.hasOwn(verbs,name) ? verbs[name] : undefined });
  if (!result.ok) throw new TypeError(result.errors.join(" "));
  return result.value.nodes.slice(1);
}

function unique(ids: string[]) {
  if (new Set(ids).size!==ids.length) throw new TypeError("Duplicate Blueprint definition");
}

// CORE §15.4.1. A qualified read can only name the table of its own provider.
export function queryTableId(provider:string,tableId:string) {
  const local=tableId.startsWith(provider+":") ? tableId.slice(provider.length+1) : tableId;
  if (!/^[A-Za-z][\w-]*$/.test(local)) throw new TypeError("Choose a table from the named Blueprint");
  return local;
}

export function validateExtension(b:BlueprintBundle,providers:readonly {id:string;workspaceAppId?:string;viewSpecs:Pick<BlueprintViewSpecTemplate,"specId"|"hostSlot">[]}[]=[]) {
  const x=b.extendsWorkspace;
  if (!x) return;
  const [owner,workspace,...extra]=x.target.split(":");
  // Workspace membership survives independent install order. A Blueprint can
  // also contribute a tab to a workspace it hosts itself.
  const app=WORKSPACE_APP_IDS.some(id=>id===owner && id===b.workspaceAppId);
  const match=[b,...providers].some(p=>p.viewSpecs.some(s=>s.hostSlot==="world.systems.workspace" &&
    (p.id===owner || p.workspaceAppId===owner && s.specId===workspace)));
  if (!/^[A-Za-z][\w-]*$/.test(workspace ?? "") || extra.length || owner!=="kernel" && !app && !match)
    throw new TypeError("Choose a valid workspace and panel");
  const slots=[...x.joinedColumns ?? [],...x.badges ?? [],...x.detailSections ?? [],...x.rowActions ?? [],...x.subTabs ?? []];
  unique(slots.map(s=>s.key));
  for (const s of slots) {
    if (!s.key.startsWith(b.id+".") || !/^[\w-]+\.[A-Za-z][\w-]*$/.test(s.key) || auditHumanCopy(s.label).length ||
      (x.maxPriority!=null && (s.priority ?? 0)>x.maxPriority)) throw new TypeError("Check the extension name, priority and label");
    if (s.specId && !b.viewSpecs.some(v=>v.specId===s.specId)) throw new TypeError("Unknown extension panel");
  }
  if (x.after?.includes(b.id)) throw new TypeError("An extension cannot follow itself");
  for (const col of x.joinedColumns ?? []) {
    if (!col.sortable) continue;
    // Match extension hydration. A named query is local to its panel and
    // different audiences can select different panels for the same extension.
    const targets=b.viewSpecs.flatMap(s=>{
      const {queries}=s;
      if (!queries || col.specId && s.specId!==col.specId || x.query && !Object.hasOwn(queries,x.query)) return [];
      const name=col.query ?? x.query ?? s.workspace?.query ?? Object.keys(queries)[0];
      return name && Object.hasOwn(queries,name) ? [queries[name].tableId] : [];
    });
    if (!targets.length && x.tableId && !col.specId && (!col.query || col.query==="rows") && (!x.query || x.query==="rows"))
      targets.push(x.tableId);
    const {field}=col;
    if (!col.indexed || !field || !targets.length || !targets.every(tableId=>{
      const table=b.tables?.find(t=>t.tableId===tableId);
      return table && Object.values(table.indexMap ?? {}).includes(field);
    })) throw new TypeError("Disable sorting for columns without an index on the selected table");
  }
  for (const action of x.rowActions ?? []) if (!b.verbs.some(v=>v.name===action.verb)) throw new TypeError("Unknown row action");
}
export function compositionOrder(contributors:BlueprintBundle[]) {
  if (contributors.length>4 || contributors.reduce((n,b)=>n+(b.extendsWorkspace?.joinedColumns?.length ?? 0),0)>8 ||
    contributors.reduce((n,b)=>n+(b.extendsWorkspace?.subTabs?.length ?? 0)+(b.extendsWorkspace?.detailSections?.length ?? 0),0)>6)
    throw new RangeError("This workspace has too many extensions, columns or panels");
  const pending=new Map(contributors.map(b=>[b.id,b])),out:BlueprintBundle[]=[];
  while (pending.size) {
    const ready=[...pending.values()].filter(b=>!b.extendsWorkspace?.after?.some(id=>pending.has(id)))
      .sort((a,b)=>a.id<b.id ? -1 : 1);
    if (!ready.length) throw new Error("Circular extension order");
    for (const b of ready) {out.push(b);pending.delete(b.id);}
  }
  return out;
}

function declares(schema:Record<string,unknown>,field:string):boolean {
  const variants=schema.anyOf ?? schema.oneOf;
  return Object.hasOwn(schema.properties ?? {},field) ||
    Array.isArray(variants) && variants.some(arm=>arm && typeof arm==="object" && declares(arm,field));
}
export async function validateBlueprintBundle(bundle: BlueprintDefinition, executor: BlueprintExecutor,
  peers: readonly BlueprintBundle[] = [], signal?: AbortSignal) {
  const b = defineBlueprint(bundle);
  topologicalRanks([...peers.filter(p=>p.id!==b.id),b]);
  validateExtension(b,peers);
  if (b.extendsWorkspace) compositionOrder([...peers.filter(p=>p.id!==b.id && p.extendsWorkspace?.target===b.extendsWorkspace!.target),b]);
  for (const label of [b.title,...b.verbs.map(v=>v.title),...b.archetypes.map(a=>a.label)])
    if (auditHumanCopy(label).length) throw new TypeError("Use a readable Blueprint label");
  for (const t of b.tables ?? []) for (const ref of t.refs ?? []) if (ref.targetKind==="blueprint_record") {
    const bp=ref.targetBlueprintId ?? b.id;
    const target=bp===b.id ? b : peers.find(p=>p.id===bp && b.dependencies?.includes(bp));
    if (!target?.tables?.some(t=>t.tableId===ref.targetTableId)) throw new TypeError("Choose a declared reference target");
  }
  unique([...(b.tables ?? []).map(t=>t.tableId),...b.components.map(d=>d.componentId),...b.relations.map(d=>d.relationId)]);
  unique((b.mapOverlayProjections ?? []).map(p=>p.layerId));
  for (const overlay of b.mapOverlayProjections ?? []) if (!b.tables?.some(t=>t.tableId===overlay.tableId) ||
    auditHumanCopy(overlay.label).length || [overlay.geometryField,overlay.placeRefField].some(p=>p?.split(".").some(k=>!k || ["__proto__","constructor","prototype"].includes(k))))
    throw new TypeError("Choose a declared table, geometry field and readable map layer name.");
  unique(b.archetypes.map(a=>a.archetypeId));
  unique(b.verbs.map(v=>v.name));
  unique(b.hooks.map(h=>h.hookId));
  unique(b.viewSpecs.map(v=>v.specId));
  unique(b.guidanceFragments.map(f=>f.fragmentId));
  unique((b.salienceEmitters ?? []).map(e=>e.emitterId));
  const fields = new Map(b.components.map(d=>[d.componentId,compile(d.schema)]));
  for (const relation of b.relations) compile(relation.schema);
  for (const a of b.archetypes) for (const [key,value] of Object.entries(a.defaultComponents)) {
    if (!fields.get(key)?.check(value)) throw new TypeError("Invalid archetype default " + key);
  }
  for (const hook of b.hooks) {
    if ((hook.event==="onClockTick" || hook.event==="onPeriodTick")!==!!hook.scheduleId) throw new TypeError("Clock hooks require a schedule");
  }
  for (const v of b.verbs) {
    if (v.authorityTargets) {
      // A record argument may name alternative tables. An unqualified
      // entity target has no table identity and must stand alone.
      for (const sources of Map.groupBy(v.authorityTargets,t=>t.arg).values()) {
        if (sources.length===1) continue;
        if (sources.some(t=>!t.tableId)) throw new TypeError("Name a table for every alternative authority source.");
        unique(sources.map(t=>(t.blueprintId ?? b.id)+":"+t.tableId));
      }
      for (const t of v.authorityTargets) {
        if (!declares(v.inputSchema,t.arg) ||
          t.blueprintId && (!t.tableId || t.blueprintId!==b.id && !b.dependencies?.includes(t.blueprintId)) ||
          t.tableId && (!t.blueprintId || t.blueprintId===b.id) && !b.tables?.some(table=>table.tableId===t.tableId))
          throw new TypeError("Declare the authority source on this verb and its owning table.");
      }
    }
    compile(v.inputSchema);
    compile(v.outputSchema);
  }
  const verbs = Object.fromEntries(b.verbs.map(v=>[v.name,v.audience]));
  for (const v of b.verbs) verbs["bp."+b.id+"."+v.name] = v.audience;
  for (const spec of b.viewSpecs) {
    if (spec.audiences.some(a=>!HOST_SLOT_ALLOWED_AUDIENCES[spec.hostSlot].includes(a)))
      throw new TypeError("Audience outside host slot");
    if (spec.partialAudienceStrip) {
      if (spec.blueprintId!==b.id || spec.workspaceAppId!==b.workspaceAppId || spec.suiteId!==b.suiteId)
        throw new TypeError("Match this workspace to its provider");
      validateDeclaration(spec,verbs);
    } else validatePanel(b.workspaceAppId ? {...spec,version:3} : spec,verbs);
    for (const [name,query] of Object.entries(spec.queries ?? {})) {
      const id=query.blueprintId ?? b.id,tableId=queryTableId(id,query.tableId);
      const optional=spec.partialAudienceStrip && id!==b.id && !b.dependencies?.includes(id);
      if (![name,id].every(key=>/^[A-Za-z][\w-]*$/.test(key))) throw new TypeError("Choose a valid query and provider name");
      const provider=id===b.id ? b : peers.find(p=>p.id===id && (optional || b.dependencies?.includes(id)));
      if (!provider && optional) continue;
      const table=provider?.tables?.find(t=>t.tableId===tableId);
      if (!table || table.audiences && spec.audiences.some(a=>(!query.veilOpenOnly || a!=="pov_actor") && !table.audiences!.includes(a)))
        throw new TypeError("Choose a table available to everyone who can see this panel");
    }
    for (const name of [spec.workspace?.query,spec.workspace?.detailQuery])
      if (name && !Object.hasOwn(spec.queries ?? {},name)) throw new TypeError("Unknown workspace query");
    const targets = structuredClone(spec.nodes);
    unique((spec.bindings ?? []).map(b=>b.target));
    for (const binding of spec.bindings ?? []) {
      const field = b.components.find(d=>d.componentId===binding.componentId);
      if (!field || field.audiences && spec.audiences.some(a=>!field.audiences!.includes(a)))
        throw new TypeError("Component not available to this panel");
      bindValue(targets,binding.target,lookupPath(targets,binding.target));
    }
  }
  await compileGuest(executor,b,signal);
  return { valid:true,creativeExports:creativeExports(b) };
}
