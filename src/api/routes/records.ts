// API §§4, 7 and CORE §9.2. A picker exposes a label and only the declared option keys.
import { queryRecordsAt, type BlueprintTableSpec, type ViewerMembrane } from "../../blueprints";
import { revealedRow } from "../../blueprints/sdk/query";
import { lookupPath } from "../../blueprints/forge/validate";
import { blueprintRows } from "../../kernel/cow/projections";
import type { Database } from "../../kernel/cow/read";
import { denied, invalid, missing, type Context, type Head } from "../server/wire";

export function recordAudience(c:Context):ViewerMembrane {
  if (c.viewer.veilPolicy==="open" && !c.viewer.seatId && c.viewer.principalKind==="owner")
    return {veilState:"open",audiences:["author_horizon","gm_steward","pov_actor","workshop_architect"]};
  const actor=c.viewer.seatId ?? denied();
  return {veilState:"down",audiences:["pov_actor"],povEntityId:actor,visibleEntityIds:[actor]};
}

export function perceivedRecord(sql:Database,actor:string) {
  return sql`${!!actor} and ${revealedRow(sql,sql`r.data_jsonb`)} and coalesce(r.data_jsonb#>>'{whoseOf,presumedEntityId}',r.data_jsonb#>>'{whoseOf,legalEntityId}',
    r.data_jsonb->>'presumedHolderEntityId',r.data_jsonb->>'primaryHolderEntityId',r.owner_entity_id)=${actor}
    and (r.data_jsonb->'trustRevealed'='true'::jsonb or (r.data_jsonb->>'heldInTrustForEntityId' is null
      and r.data_jsonb->>'kind' is distinct from 'trust_escrow'
      and r.data_jsonb->>'holdingKind' is distinct from 'trust_beneficiary'))
    and coalesce(r.data_jsonb->>'lens','') not in ('legal_omniscient','bearer_access')`;
}
export async function recordPicker(c:Context,h:Head,table:string,q:{cursor?:string;q?:string;limit?:number}) {
  const parts=table.split(":"),[blueprintId,tableId]=parts;
  if (parts.length!==2 || !blueprintId || !tableId) invalid("Choose a Blueprint and table.");
  const viewerMembrane=recordAudience(c),limit=Math.min(q.limit ?? 25,50);
  return c.sql.begin("isolation level repeatable read read only",async sql=>{
    const [decl]=await sql<Pick<BlueprintTableSpec,"omnibarIndex"|"indexMap">[]>`
      select t->'omnibarIndex' "omnibarIndex",t->'indexMap' "indexMap" from (${blueprintRows(sql,h.cut,"mount",{blueprintId})}) m
      cross join lateral jsonb_array_elements(m.bundle_jsonb->'tables') t
      where enabled and granularity<>'off' and t->>'tableId'=${tableId}
      and (not t ? 'audiences' or t->'audiences' ?| ${[...viewerMembrane.audiences]}::text[]) limit 1`;
    if (!decl) missing();
    let page;
    try {
      page=await queryRecordsAt(sql,h.cut,{blueprintId,tableId,viewerMembrane,limit,q:q.q,cursor:q.cursor});
    } catch (error) {
      if (error instanceof SyntaxError || error instanceof RangeError || error instanceof TypeError)
        invalid("Check the record search and page.");
      throw error;
    }
    const {omnibarIndex,indexMap}=decl;
    return {...page,items:page.items.map(({recordId,data})=>{
      // Resolve paths only against the SDK's redacted payload.
      function field(...paths:(string|undefined)[]) {
        for (const path of paths) {
          const value=path && lookupPath(data,path);
          if (typeof value==="string" && value.trim()) return value;
        }
      }
      const displayName=field(omnibarIndex?.label,"label","title","name",indexMap?.sortText,indexMap?.textA) ?? recordId;
      const subtitle=field(omnibarIndex?.subtitle,indexMap?.statusKey) ?? tableId;
      // Compound record keys address private rows. The corresponding
      // action takes the domain key, never the other half of that tuple.
      const key=table==="vehicles:vehicle_sightings" ? "vehicleRecordId" :
        table==="calendar-culture:language_fluency" ? "languageId" : undefined;
      const modifiers=table==="d20:ability_profiles" && lookupPath(data,"modifiers");
      const options=key && field(key) ? {[key]:field(key)} : Array.isArray(modifiers) ? {
        modifiers:modifiers.flatMap(m=>{
          if (!m || typeof m.id!=="string" || !m.id.trim()) return [];
          return [{id:m.id,...typeof m.label==="string" && {label:m.label},...typeof m.source==="string" && {source:m.source}}];
        }),
      } : undefined;
      return {entityId:recordId,displayName,kind:tableId,subtitle,...options && {data:options}};
    })};
  });
}
