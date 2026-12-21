// API ch. 7, UX §§4.2–4.3. The host sees only bound data for its active
// membrane. Neither guest code nor other panel definitions travel on GET.
import { obj, str } from "@earendil-works/pi-schema";
import { atomic, type Cut, effective, readState, type Database, type Scope } from "../../kernel/cow/read";
import { hydrateViewSpecV2 } from "../sdk/hydrate";
import { atReadCut } from "../sdk/store";
import { blueprintRows } from "../../kernel/cow/projections";
import { HOST_SLOT_ALLOWED_AUDIENCES, type BlueprintAudience, type ViewSpecV2HostSlot } from "../viewspec";
import { defineBlueprint, type BlueprintViewSpecTemplate } from "../sdk/schema";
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

async function bindPanel(sql:Database,c:Cut,q:HostSlotQuery,audiences:BlueprintAudience[]) {
  const { hostSlot,entityId,blueprintId,viewerMembrane:viewer } = q;
  const discover = !entityId && (hostSlot==="world.atlas.lens" || hostSlot==="gm.desk.panel");
  const permitted = viewer.visibleEntityIds ?? (audiences.every(a=>a==="pov_actor")
    ? viewer.povEntityId ? [viewer.povEntityId] : [] : undefined);
  const entityIds = entityId ? [entityId] : discover ? permitted : [];
  // Keep the componentsAt slice in SQL. Scope it to this panel's bindings
  // before the limit so e.g. localSky observers cannot hide weatherState.
  const parts = blueprintRows(sql,c,"component",{blueprintId,entityIds});
  const candidates = discover ? sql`SELECT p.*,e.kind FROM (
      SELECT entity_id,blueprint_id,component_id,data_jsonb FROM (${parts}) part
      WHERE part.blueprint_id=m.blueprint_id AND (part.component_id=ANY(ARRAY(
        SELECT link->>'componentId' FROM jsonb_array_elements(v.spec->'bindings') link
      )) OR (v.spec ? 'entityKindFilter' AND coalesce(jsonb_array_length(v.spec->'bindings'),0)=0))
      ORDER BY component_id,entity_id LIMIT 50
    ) p JOIN (${effective(sql,c)}) e USING(entity_id) WHERE NOT e.deleted` : parts;
  const rows = await sql`WITH mounts AS (${blueprintRows(sql,c,"mount",{ blueprintId })}),
    panels AS (
      SELECT m.blueprint_id,m.semver,v.spec,
        (SELECT jsonb_object_agg(verb->>'name',verb->'audience') FROM jsonb_array_elements(m.bundle_jsonb->'verbs') verb) verbs,
        CASE WHEN NOT v.spec ? 'queries' THEN (SELECT jsonb_object_agg(p.component_id,CASE WHEN EXISTS (
          SELECT 1 FROM jsonb_array_elements(v.spec->'bindings') link WHERE link->>'componentId'=p.component_id LIMIT 1
        ) THEN p.data_jsonb ELSE 'true'::jsonb END)
          FROM (${candidates}) p JOIN jsonb_array_elements(m.bundle_jsonb->'components') field ON field->>'componentId'=p.component_id
          WHERE p.blueprint_id=m.blueprint_id AND (NOT field ? 'audiences' OR field->'audiences' ?| ${audiences}::text[])
          ${discover ? sql`AND (NOT v.spec ? 'entityKindFilter' OR p.kind=v.spec->>'entityKindFilter')
            GROUP BY p.entity_id,p.kind
            HAVING array_agg(p.component_id) @> ARRAY(SELECT link->>'componentId' FROM jsonb_array_elements(v.spec->'bindings') link)
            ORDER BY (p.entity_id=${c.worldId}) DESC,(p.kind='place') DESC,p.entity_id LIMIT 1` : sql``}) END AS data
      FROM mounts m CROSS JOIN LATERAL jsonb_array_elements(m.bundle_jsonb->'viewSpecs') WITH ORDINALITY v(spec,i)
      WHERE m.enabled AND m.granularity<>'off' AND v.spec->>'hostSlot'=${hostSlot}
        AND v.spec->'audiences' ?| ${audiences}::text[]
        AND NOT EXISTS (SELECT FROM jsonb_array_elements(
          coalesce(m.bundle_jsonb#>'{extendsWorkspace,subTabs}','[]'::jsonb) ||
          coalesce(m.bundle_jsonb#>'{extendsWorkspace,detailSections}','[]'::jsonb)) tab
          WHERE tab->>'specId'=v.spec->>'specId')
      ORDER BY m.blueprint_id,v.i LIMIT 201
    ), sized AS (SELECT *,sum(octet_length(to_jsonb(panels)::text)) OVER () AS bytes FROM panels)
    SELECT blueprint_id,semver,CASE WHEN bytes<=262144 THEN spec END AS spec,
      CASE WHEN bytes<=262144 THEN data END AS data,CASE WHEN bytes<=262144 THEN verbs END AS verbs
    FROM sized LIMIT 201`;
  if (rows.length>200 || rows.some(r=>!r.spec)) throw new RangeError("Select a smaller panel");
  const kind = entityId && rows.some(r=>r.spec.entityKindFilter) ? (await readState(sql,c,entityId))?.kind : undefined;
  const bound=[]; let bytes=0;
  for (const row of rows) {
    const spec: BlueprintViewSpecTemplate = row.spec;
    if (spec.queries) {
      if (spec.entityKindFilter && spec.entityKindFilter!==kind) continue;
      const page=await hydrateViewSpecV2(sql,{...q,asOfStateSeq:c.seq,realityId:c.realityId,blueprintId:row.blueprint_id,
        specId:spec.specId,selectedId:q.entityId});
      if (!page) continue;
      // A saved loadout can be active without a worn garment. A person can
      // also hold property without having a single bank account.
      if (!page.items.length && ["play.pov.folio","cast.dossier.tab","wiki.entity.infobox"].includes(hostSlot)
        && !Object.values(page.related).some(p=>p.items.length)
        && !Object.values(page.aggregations).some(v=>Array.isArray(v) ? v.length : !!v)) continue;
      spec.nodes=page.spec.nodes;
    } else {
      if ((spec.entityKindFilter && (discover ? !row.data : spec.entityKindFilter!==kind)) ||
          (!row.data && ["play.pov.folio","cast.dossier.tab","wiki.entity.infobox"].includes(hostSlot))) continue;
      let missing=false;
      for (const binding of spec.bindings ?? []) {
        if (!row.data || !Object.hasOwn(row.data,binding.componentId)) {missing=true;break;}
        const value = lookupPath(row.data[binding.componentId],binding.path);
        if (value===undefined) {missing=true;break;}
        bindValue(spec.nodes,binding.target,value);
      }
      if (missing) continue;
    }
    const verbs = row.verbs ?? {};
    for (const name of Object.keys(verbs)) verbs["bp."+row.blueprint_id+"."+name] = verbs[name];
    validatePanel(spec,verbs,spec.audiences.filter(a=>audiences.includes(a)));
    bytes+=Buffer.byteLength(JSON.stringify(spec.nodes));
    if (bytes>262144) throw new RangeError("Select a smaller panel");
    bound.push({blueprintId:row.blueprint_id as string,semver:row.semver as string,
      specId:spec.specId,hostSlot,title:spec.title,nodes:spec.nodes});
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
