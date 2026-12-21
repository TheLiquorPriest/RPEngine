// API §§4, 7 and CORE §9.2. A picker exposes the table's label, never its row payload.
import { queryRecordsAt, type ViewerMembrane } from "../../blueprints";
import { blueprintRows } from "../../kernel/cow/projections";
import type { Database } from "../../kernel/cow/read";
import { denied, invalid, missing, slice, type Context, type Head } from "../server/wire";

export function recordAudience(c:Context):ViewerMembrane {
  if (c.viewer.veilPolicy==="open" && !c.viewer.seatId && c.viewer.principalKind==="owner")
    return {veilState:"open",audiences:["author_horizon","gm_steward","pov_actor","workshop_architect"]};
  const actor=c.viewer.seatId ?? denied();
  return {veilState:"down",audiences:["pov_actor"],povEntityId:actor,visibleEntityIds:[actor]};
}

export function perceivedRecord(sql:Database,actor:string) {
  return sql`${!!actor} and coalesce(r.data_jsonb#>>'{whoseOf,presumedEntityId}',r.data_jsonb#>>'{whoseOf,legalEntityId}',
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
    const [decl]=await sql`select t->'omnibarIndex' fields from (${blueprintRows(sql,h.cut,"mount",{blueprintId})}) m
      cross join lateral jsonb_array_elements(m.bundle_jsonb->'tables') t
      where enabled and granularity<>'off' and t->>'tableId'=${tableId}
      and (not t ? 'audiences' or t->'audiences' ?| ${[...viewerMembrane.audiences]}::text[]) limit 1`;
    if (!decl) missing();
    const label=sql`coalesce(r.data_jsonb #>> string_to_array(${decl.fields?.label ?? null}::text,'.'),
      r.data_jsonb->>'label',r.data_jsonb->>'title',r.data_jsonb->>'name',r.text_a,r.record_id)`;
    const rows=await sql`select r.record_id,${label} name,
      coalesce(r.data_jsonb #>> string_to_array(${decl.fields?.subtitle ?? null}::text,'.'),r.status_key,${tableId}) subtitle
      from (${blueprintRows(sql,h.cut,"record",{blueprintId,componentId:tableId})}) r
      where r.record_id>${q.cursor ?? ""} and r.state_seq<=${h.at}
      ${viewerMembrane.veilState==="down" ? sql`and ${perceivedRecord(sql,viewerMembrane.povEntityId!)}` : sql``}
      ${q.q ? sql`and strpos(lower(${label}),lower(${q.q.trim()}))>0` : sql``}
      order by r.record_id limit ${limit+1}`;
    const result=await queryRecordsAt(sql,h.cut,{blueprintId,tableId,viewerMembrane,limit,
      filters:{recordId:rows.slice(0,limit).map(r=>r.record_id)}});
    const labels=new Map(rows.map(r=>[r.record_id,r]));
    const page=slice(result.items.map(({recordId})=>{
      const row=labels.get(recordId)!;
      return {entityId:recordId,displayName:row.name,kind:tableId,subtitle:row.subtitle};
    }),limit,item=>item.entityId,h.at,h.r,h.cut.asOfTurnSeq);
    if (rows.length>page.items.length && page.items.length) page.nextCursor=h.at+":"+page.items.at(-1)!.entityId;
    return page;
  });
}
