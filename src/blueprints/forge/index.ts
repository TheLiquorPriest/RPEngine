// API ch. 7, UX §§4.2–4.3. The host sees only bound data for its active
// membrane. Neither guest code nor other panel definitions travel on GET.
import type { TransactionSql } from "postgres";
import { obj, str } from "@earendil-works/pi-schema";
import { atomic, type Cut, effective, json, readState, type Database, type Scope } from "../../kernel/cow/read";
import { hydrateViewSpecAt } from "../sdk/hydrate";
import { atReadCut } from "../sdk/store";
import { blueprintRows } from "../../kernel/cow/projections";
import { HOST_SLOT_ALLOWED_AUDIENCES, type BlueprintAudience, type ViewSpecV2HostSlot } from "../viewspec";
import { defineBlueprint, type BlueprintBundle, type BlueprintTableSpec, type BlueprintViewSpecTemplate } from "../sdk/schema";
import { bindValue, lookupPath, validatePanel } from "./validate";
export { validateBlueprintBundle } from "./validate";

export interface HostSlotQuery extends Scope {
  hostSlot: ViewSpecV2HostSlot;
  readOnlyCompanion?:boolean;
  entityId?: string;
  blueprintId?: string;
  viewerMembrane: {
    audiences: readonly BlueprintAudience[];
    veilState: "down" | "open";
    povEntityId?: string;
    visibleEntityIds?: readonly string[];
  };
}

export async function bindHostSlotViewSpecs(sql: Database, q: HostSlotQuery) {
  const {hostSlot,viewerMembrane:viewer,entityId} = q;
  const audiences = HOST_SLOT_ALLOWED_AUDIENCES[hostSlot].filter(a=>viewer.audiences.includes(a)
    && (a==="pov_actor" || viewer.veilState==="open"));
  if (!audiences.length || (hostSlot==="play.pov.folio" && (!entityId || viewer.povEntityId!==entityId)) ||
    (entityId && viewer.visibleEntityIds && !viewer.visibleEntityIds.includes(entityId)) ||
    (entityId && audiences.every(a=>a==="pov_actor") && viewer.povEntityId!==entityId &&
      !viewer.visibleEntityIds?.includes(entityId))) return [];
  return atReadCut(sql,q,(tx,c)=>bindPanel(tx,c,q,audiences));
}

// CORE §9.2. Resolve the active mounts once, including contributors outside
// an optional parent filter. Only matching extensions need their complete
// declaration for validateExtension. Parent panels need no handlers or schemas.
async function slotPanels(sql:TransactionSql,c:Cut,q:HostSlotQuery,audiences:BlueprintAudience[]) {
  const rows=await sql`WITH mounts AS MATERIALIZED (
      SELECT m.blueprint_id,m.semver,m.bundle_jsonb,b.*
      FROM (${blueprintRows(sql,c,"mount")}) m
      CROSS JOIN LATERAL jsonb_to_record(m.bundle_jsonb) b("viewSpecs" jsonb,verbs jsonb,tables jsonb,
        components jsonb,"extendsWorkspace" jsonb)
      WHERE m.enabled AND m.granularity<>'off' ORDER BY m.blueprint_id LIMIT 201
    ), panels AS MATERIALIZED (
      SELECT m.blueprint_id,v.spec,v.i
      FROM mounts m CROSS JOIN LATERAL jsonb_array_elements(m."viewSpecs") WITH ORDINALITY v(spec,i)
      WHERE v.spec->>'hostSlot'=${q.hostSlot} AND v.spec->'audiences' ?| ${audiences}::text[]
        ${q.blueprintId ? sql`AND m.blueprint_id=${q.blueprintId}` : sql``}
        AND NOT EXISTS (SELECT FROM jsonb_array_elements(
          coalesce(m."extendsWorkspace"->'subTabs','[]'::jsonb) ||
          coalesce(m."extendsWorkspace"->'detailSections','[]'::jsonb)) tab
          WHERE tab->>'specId'=v.spec->>'specId')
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
            'tableId',t->'tableId','audiences',t->'audiences'))) FROM jsonb_array_elements(m.tables) t) END,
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

type Panel={
  blueprint_id:string;semver:string;spec:BlueprintViewSpecTemplate;verbs:Record<string,BlueprintAudience>;
  tables:Pick<BlueprintTableSpec,"tableId"|"audiences">[]|null;
  components:string[]|null;
  data?:Record<string,unknown>;
};

async function componentData(sql:TransactionSql,c:Cut,q:HostSlotQuery,audiences:BlueprintAudience[],
  panels:Panel[],discover:boolean,bytes:number) {
  const {entityId,blueprintId,viewerMembrane:viewer}=q;
  const permitted = viewer.visibleEntityIds ?? (audiences.every(a=>a==="pov_actor")
    ? viewer.povEntityId ? [viewer.povEntityId] : [] : undefined);
  const entityIds = entityId ? [entityId] : discover ? permitted : [];
  // Components share the record store. Their mount version is already in
  // hand, so use the record projection without another mount join.
  const parts=sql`SELECT record_id AS entity_id,table_id AS component_id,blueprint_id,data_jsonb
    FROM (${blueprintRows(sql,c,"record",{blueprintId,entityIds})}) records`;
  const candidates = discover ? sql`SELECT p.*,e.kind FROM (
      SELECT entity_id,blueprint_id,component_id,data_jsonb FROM (${parts}) part
      WHERE part.blueprint_id=v.blueprint_id AND (part.component_id=ANY(v.bindings)
        OR (v.kind IS NOT NULL AND cardinality(v.bindings)=0))
      ORDER BY component_id,entity_id LIMIT 50
    ) p JOIN (${effective(sql,c)}) e USING(entity_id) WHERE NOT e.deleted` : parts;
  const requests=panels.map(({blueprint_id,spec,components},i)=>({i,blueprint_id,fields:components,
    kind:spec.entityKindFilter,bindings:spec.bindings?.map(b=>b.componentId) ?? []}));
  const rows=await sql`WITH selected AS (
      SELECT v.i,(SELECT jsonb_object_agg(p.component_id,CASE WHEN p.component_id=ANY(v.bindings)
          THEN p.data_jsonb ELSE 'true'::jsonb END)
        FROM (${candidates}) p WHERE p.blueprint_id=v.blueprint_id AND p.component_id=ANY(v.fields)
        ${discover ? sql`AND (v.kind IS NULL OR p.kind=v.kind)
          GROUP BY p.entity_id,p.kind HAVING array_agg(p.component_id) @> v.bindings
          ORDER BY (p.entity_id=${c.worldId}) DESC,(p.kind='place') DESC,p.entity_id LIMIT 1` : sql``}) AS data
      FROM jsonb_to_recordset(${json(sql,requests)}) v(i int,blueprint_id text,fields text[],kind text,bindings text[])
    ), sized AS (SELECT *,sum(octet_length(data::text)) OVER () AS bytes FROM selected)
    SELECT i,bytes,CASE WHEN bytes<=${262144-bytes} THEN data END AS data FROM sized LIMIT 200`;
  for (const row of rows) {
    if (Number(row.bytes)+bytes>262144) throw new RangeError("Select a smaller panel");
    panels[row.i].data=row.data;
  }
}

async function bindPanel(sql:TransactionSql,c:Cut,q:HostSlotQuery,audiences:BlueprintAudience[]) {
  const {hostSlot,entityId}=q;
  const discover = !entityId && (hostSlot==="world.atlas.lens" || hostSlot==="gm.desk.panel");
  const {panels,extensions,bytes:inputBytes}=await slotPanels(sql,c,q,audiences);
  const components=panels.filter(row=>!row.spec.queries);
  if (components.length) await componentData(sql,c,q,audiences,components,discover,inputBytes);
  const kind = entityId && panels.some(r=>r.spec.entityKindFilter) ? (await readState(sql,c,entityId))?.kind : undefined;
  async function bindOne(row:Panel) {
    const {spec,verbs}=row;
    let nodes=spec.nodes;
    if (spec.queries) {
      if (spec.entityKindFilter && spec.entityKindFilter!==kind) return;
      const target=row.blueprint_id+":"+(spec.workspace?.id ?? spec.specId);
      const page=await hydrateViewSpecAt(sql,c,{id:row.blueprint_id,spec,verbs,
        tables:row.tables ?? undefined,contributors:extensions.get(target) ?? []},
        {...q,blueprintId:row.blueprint_id,specId:spec.specId,selectedId:entityId});
      if (!page) return;
      // A saved loadout can be active without a worn garment. A person can
      // also hold property without having a single bank account.
      if (!page.items.length && ["play.pov.folio","cast.dossier.tab","wiki.entity.infobox"].includes(hostSlot)
        && !Object.values(page.related).some(p=>p.items.length)
        && !Object.values(page.aggregations).some(v=>Array.isArray(v) ? v.length : !!v)) return;
      nodes=page.spec.nodes;
    } else {
      if ((spec.entityKindFilter && (discover ? !row.data : spec.entityKindFilter!==kind)) ||
          (!row.data && ["play.pov.folio","cast.dossier.tab","wiki.entity.infobox"].includes(hostSlot))) return;
      for (const binding of spec.bindings ?? []) {
        if (!row.data || !Object.hasOwn(row.data,binding.componentId)) return;
        const value = lookupPath(row.data[binding.componentId],binding.path);
        if (value===undefined) return;
        bindValue(spec.nodes,binding.target,value);
      }
      validatePanel(spec,verbs,spec.audiences.filter(a=>audiences.includes(a)));
    }
    return {blueprintId:row.blueprint_id,semver:row.semver,specId:spec.specId,hostSlot,title:spec.title,nodes};
  }
  // Pipeline independent reads on this connection within the 4 MiB batch
  // budget. Extension savepoints must never overlap another panel's reads.
  const batch=extensions.size ? 1 : 4194304/262144;
  const bound=[]; let bytes=0;
  for (let i=0;i<panels.length;i+=batch) {
    const results=await Promise.allSettled(panels.slice(i,i+batch).map(bindOne));
    for (const result of results) {
      if (result.status==="rejected") throw result.reason;
      if (!result.value) continue;
      bytes+=Buffer.byteLength(JSON.stringify(result.value.nodes));
      if (bytes>262144) throw new RangeError("Select a smaller panel");
      bound.push(result.value);
    }
  }
  return bound;
}

export async function seedBlueprintFromFriction(sql: Database, q: Scope & { frictionIds: string[]; title?: string }) {
  const ids = [...new Set(q.frictionIds)];
  if (!ids.length || ids.length>200 || q.asOfTurnSeq!=null || q.asOfStateSeq!=null) throw new RangeError("Select up to 200 live entries");
  return atomic(sql,async tx=>{
    const rows = await tx`SELECT friction_id,summary FROM rpe_v5.rpe_engine_friction
      WHERE world_id=${q.worldId} AND branch_id=${q.branchId} AND friction_id=ANY(${ids}::uuid[])
        AND seeded_blueprint_draft_id IS NULL ORDER BY created_at,friction_id LIMIT ${ids.length} FOR UPDATE`;
    if (rows.length!==ids.length) throw new Error("Missing or already linked friction entry");
    const id = "draft" + crypto.randomUUID().replaceAll("-","");
    const title = q.title ?? "Rulings";
    const description = rows.map(r=>r.summary).join("\n");
    const eventType = id + ".ruling";
    const ruling = obj({ note:str({pattern:"\\S"}) });
    const bundle = defineBlueprint({
      id,semver:"1.0.0",title,description,defaultGranularity:"narrative",defaultRuleBindingPolicy:"log_and_reconcile",
      components:[{componentId:"ruling",schema:ruling,audiences:["gm_steward"]}],
      relations:[],archetypes:[],guidanceFragments:[],
      verbs:[{ name:"record",title,description,approvalPolicy:"preview_before_commit",audience:"gm_steward",
        inputSchema:obj({entityId:str({minLength:1}),note:str({pattern:"\\S"})}),outputSchema:ruling,
        handlerSource:'return { output:{note:args.note}, emitEvents:[{type:'+JSON.stringify(eventType)+',entityId:args.entityId,data:{note:args.note}}] };' }],
      hooks:[{hookId:"recordRuling",event:"onEvent",eventFilter:eventType,priority:0,minGranularity:"narrative",
        handlerSource:'return { componentWrites:[{componentId:"ruling",entityId:event.entityId,data:event.data}] };'}],
      viewSpecs:[{hostSlot:"gm.desk.panel",specId:"rulings",title,audiences:["gm_steward"],
        nodes:[{type:"Callout",tone:"info",title,body:title}],bindings:[{target:"0.body",componentId:"ruling",path:"note"}]}],
    });
    validatePanel(bundle.viewSpecs[0],{record:"gm_steward"});
    await tx`UPDATE rpe_v5.rpe_engine_friction SET seeded_blueprint_draft_id=${id}
      WHERE world_id=${q.worldId} AND branch_id=${q.branchId} AND friction_id=ANY(${ids}::uuid[])`;
    return bundle;
  });
}
