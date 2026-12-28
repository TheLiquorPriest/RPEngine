// CORE §§2.1, 9.1–9.2 and API §7. One indexed selection drives reads, host
// cursors, aggregates and extension joins, including the current envelope's edits.
import type { Fragment, Row } from "postgres";
import { blueprintRows, type BlueprintDelta } from "../../kernel/cow/projections";
import { headers, json, lineage, type Database, type Cut, type Scope } from "../../kernel/cow/read";
import type { HostSlotQuery } from "../forge";
import { packV54, type PackV54Declarations } from "./declarations";
import { atReadCut, declarationsAt, mountsAt } from "./store";

export type ViewerMembrane = HostSlotQuery["viewerMembrane"];
export interface TableKey { blueprintId:string; tableId:string }
export interface RecordKey extends TableKey { recordId:string }
export interface RecordQuery extends TableKey {
  viewerMembrane?:ViewerMembrane;
  sortBy?:"sortNum"|"sortText"|"recordId";
  direction?:"asc"|"desc";
  cursor?:string;
  limit?:number;
  q?:string;
  filters?:Record<string,string|number|string[]>;
  parentIds?:string[];
  // Hints from the mounted declaration prune impossible joins on named reads.
  parentField?:string|null;
  collective?:boolean;
}
export interface AggregateQuery extends RecordQuery {
  aggregate?:"count"|"sum"|"min"|"max";
  field?:"sortNum"|"numA"|"numB";
  groupBy?:string;
  byCurrency?:boolean;
}
export type RecordEdit = BlueprintDelta<"record">;
type Pending = Iterable<BlueprintDelta>;
const columns = {
  ownerEntityId:"owner_entity_id",targetEntityId:"target_entity_id",parentRecordId:"parent_record_id",
  placeId:"place_id",statusKey:"status_key",sortNum:"num_a",numA:"num_a",numB:"num_b",sortText:"text_a",
  uniqueKey:"unique_key",recordId:"record_id",tags:"tags",
};
function indexed(key:string) {
  if (!Object.hasOwn(columns,key)) throw new TypeError("Choose an indexed record field");
  return columns[key as keyof typeof columns];
}
function pageLimit(n=50) {
  if (!Number.isSafeInteger(n) || n<1 || n>50) throw new RangeError("Choose a page of one to fifty records");
  return n;
}

// CORE §§2.1, 9.1. Resolve each layer at its own frozen cutoff. A later
// layer masks a key even if its record is deleted, hidden or no longer
// matches the query. A first write *after* that layer's cutoff masks nothing.
function liveFork(sql:Database,c:Cut,q:RecordQuery,cols:Fragment,skip:Fragment,where:Fragment,
  window:Fragment,restricted:boolean) {
  const scope=sql`h.world_id=${c.worldId} AND h.reality_id=${c.realityId}
    AND h.blueprint_id=${q.blueprintId} AND h.table_id=${q.tableId}`;
  const sameKey=sql`r.world_id=h.world_id AND r.branch_id=h.branch_id AND r.reality_id=h.reality_id
    AND r.blueprint_id=h.blueprint_id AND r.table_id=h.table_id AND r.record_id=h.record_id`;
  const unmasked=sql`NOT EXISTS (
    SELECT FROM layers n JOIN rpe_v5.rpe_blueprint_head_ptr h ON h.branch_id=n.branch_id
    WHERE n.ord>l.ord AND ${scope} AND h.record_id=p.record_id
      AND (h.state_seq<=n.max_seq OR EXISTS (SELECT FROM rpe_v5.rpe_blueprint_record_rev r
        WHERE ${sameKey} AND r.state_seq<=n.max_seq)))`;
  // Keep the live arm independently searchable on the partial indexes.
  // Only an advanced branch can require per-key predecessor seeks.
  const current=sql`SELECT h.*${restricted ? sql`,data.data_jsonb,data.refs_jsonb` : sql``} FROM rpe_v5.rpe_blueprint_head_ptr h
    ${restricted ? sql`CROSS JOIN LATERAL (SELECT data_jsonb,refs_jsonb FROM rpe_v5.rpe_blueprint_record_rev v
      WHERE v.rev_id=h.rev_id LIMIT 1) data` : sql``}
    WHERE h.branch_id=l.branch_id AND ${scope} AND h.state_seq<=l.max_seq AND NOT h.deleted`;
  const previous=sql`SELECT prior.* FROM rpe_v5.rpe_blueprint_head_ptr h
    CROSS JOIN LATERAL (
      SELECT r.* FROM rpe_v5.rpe_blueprint_record_rev r WHERE ${sameKey} AND r.state_seq<=l.max_seq
      ORDER BY r.state_seq DESC LIMIT 1
    ) prior
    WHERE l.diverged AND h.branch_id=l.branch_id AND ${scope} AND h.state_seq>l.max_seq AND NOT prior.deleted
      ${typeof q.filters?.recordId==="string" ? sql`AND h.record_id=${q.filters.recordId}` : sql``}`;
  // Apply the viewer predicate and cursor before limiting any individual
  // slice. Unrestricted pages need only the winning revision IDs until then.
  const selected=sql`${cols},${restricted ? sql`p.data_jsonb` : sql`p.rev_id`}`;
  const narrow=sql`WHERE ${unmasked} ${skip} AND ${where} ${window}`;
  return sql`WITH layers AS (
      SELECT a.*,b.head_seq>a.max_seq AS diverged FROM (${lineage(sql,c)}) a
      JOIN rpe_v5.rpe_branch b ON b.world_id=${c.worldId} AND b.branch_id=a.branch_id
    ) SELECT hit.* FROM layers l CROSS JOIN LATERAL (
      (SELECT ${selected} FROM (${current}) p ${narrow})
      UNION ALL
      (SELECT ${selected} FROM (${previous}) p ${narrow})
    ) hit ${window}`;
}

// CORE §§3.3, 9.3. Find only the actor's candidate relationships, then resolve
// their winning revisions before checking either endpoint, expiry or authority.
type Policy={bp:string;tbl:string;publication:boolean;actor:boolean;privateCopy:boolean;
  observer:boolean;grants:string[];member:boolean;modifiers:boolean;actorFields:string[]};
type Provider=NonNullable<PackV54Declarations["authorityProvider"]> & {bp:string};
async function policiesAt(sql:Database,c:Cut) {
  const mounts=await declarationsAt(sql,c),policies:Policy[]=[],providers:Provider[]=[];
  for (const m of mounts) {
    const meta=packV54(m),bp=m.blueprintId;
    if (meta.authorityProvider) providers.push({...meta.authorityProvider,bp});
    for (const t of m.tables) {
      if (!t.pov) continue;
      const tbl=t.tableId;
      const projectors=meta.actorBriefProjectors?.filter(p=>p.tableId===tbl) ?? [];
      const contributions=meta.competenceContributors?.filter(p=>p.tableId===tbl) ?? [];
      const targets=m.verbs.flatMap(v=>(v.authorityTargets ?? []).filter(a=>(a.blueprintId ?? bp)===bp &&
        (a.tableId===tbl || a.backingTableId===tbl)).map(a=>({...a,grant:v.authorityGrant})));
      const grants=new Set<string>(targets.flatMap(a=>[...a.grant ? [a.grant] : [],...a.alternateGrants ?? []]));
      if (grants.has("treasury_spend")) {grants.add("inspect_ledgers");grants.add("disburse_up_to");}
      const actorFields=projectors.flatMap(p=>p.matchMode==="field_equals_actor" && p.matchField ? [p.matchField] : []);
      // Table public is inter-pack access only. Publication requires an
      // explicit row signal. An actor's own invitation stays private even
      // when its parent proceeding is readable by every member.
      const privateCopy=!!meta.authorityProvider && t.ownerField==="actorEntityId" ||
        !!meta.artifactArchetypeBindings?.some(b=>b.fallbackTableId===tbl || b.threadTableId===tbl)
        || projectors.some(p=>p.slot==="unread_comms") || t.fields.includes("inboxState");
      policies.push({bp,tbl,
        publication:t.fields.some(f=>["public","publicVisibility","publication","lens","visibility"].includes(f)),
        actor:t.fields.includes("actorEntityId") || targets.some(a=>a.lookupMode==="actor_key_match"),
        privateCopy,observer:targets.some(a=>a.lookupMode==="actor_pair") || t.fields.includes("observerEntityId"),
        member:!!meta.authorityProvider && t.fields.some(f=>["charterId","officeId","motionId"].includes(f)) && !t.fields.includes("jurisdictionId"),
        grants:[...grants],actorFields,modifiers:contributions.some(p=>p.mode==="ranked_skills_map") ||
          targets.some(t=>t.lookupMode==="actor_modifier") || t.fields.some(f=>f==="activeModifiers" || f==="modifiers")});
    }
  }
  return {policies,providers};
}
function policies(sql:Database,rules:Policy[]) {
  return sql`select * from jsonb_to_recordset(${json(sql,rules)}) x(bp text,tbl text,publication boolean,
    actor boolean,"privateCopy" boolean,observer boolean,member boolean,grants jsonb,"actorFields" jsonb)`;
}
function memberships(sql:Database,c:Cut,actor:string|Fragment,providers:Provider[]) {
  if (!providers.length) return sql`select links.*,null::jsonb as declared from (${liveEdges(sql,c,actor)}) links where relation_type='member_of'`;
  return sql`select links.*,o.data_jsonb->(provider->>'grantsField') as declared
    from (${liveEdges(sql,c,actor)}) links left join lateral (
      select d.provider,r.data_jsonb from jsonb_array_elements(${json(sql,providers)}) d(provider)
      join (${blueprintRows(sql,c,"record")}) r on r.blueprint_id=d.provider->>'bp' and r.table_id=d.provider->>'officeTableId'
      where links.relation_type=d.provider->>'relationType' and r.data_jsonb->>(d.provider->>'holderField')=${actor}
        and r.data_jsonb->>(d.provider->>'collectiveField')=links.to_entity_id
        and (d.provider->'activeStatuses') ? r.status_key
        and (r.data_jsonb->>(d.provider->>'validUntilField') is null or
          (r.data_jsonb->>(d.provider->>'validUntilField'))::float8>links.clock_ms)
        and links.relation_id=(d.provider->>'relationIdPrefix')||'['||to_json(r.blueprint_id)::text||','||to_json(r.record_id)::text||']'
      limit 1
    ) o on true where links.relation_type='member_of' or o.data_jsonb is not null`;
}
function liveEdges(sql:Database,c:Cut,actor:string|Fragment) {
  if (c.seq===c.headSeq && !c.parentBranchId) return sql`
    SELECT e.relation_id,e.to_entity_id,e.relation_type,e.attributes_jsonb,h.clock_epoch_ms clock_ms
    FROM rpe_v5.rpe_relation_rev e JOIN rpe_v5.rpe_reality h USING(world_id,branch_id,reality_id)
    WHERE e.world_id=${c.worldId} AND e.branch_id=${c.branchId} AND e.reality_id=${c.realityId}
      AND e.from_entity_id=${actor} AND e.relation_type IN ('member_of','holds_office_in') AND NOT e.deleted
      AND e.valid_from_clock_ms<=h.clock_epoch_ms AND (e.valid_until_clock_ms IS NULL OR e.valid_until_clock_ms>h.clock_epoch_ms)
      AND (e.relation_type<>'holds_office_in' OR e.attributes_jsonb->>'validUntilClockMs' IS NULL
        OR (e.attributes_jsonb->>'validUntilClockMs')::float8>h.clock_epoch_ms)
      AND NOT EXISTS (SELECT FROM rpe_v5.rpe_relation_rev n WHERE
        (n.world_id,n.branch_id,n.reality_id,n.relation_id)=(e.world_id,e.branch_id,e.reality_id,e.relation_id)
        AND n.state_seq>e.state_seq)`;
  return sql`WITH layers AS (${lineage(sql,c)}), clock AS (
    SELECT (header->>'clockEpochMs')::float8 AS ms FROM (${headers(sql,c)}) realities WHERE reality_id=${c.realityId}
  ), candidates AS (
    SELECT DISTINCT e.relation_id FROM layers l JOIN rpe_v5.rpe_relation_rev e USING(branch_id)
      WHERE e.world_id=${c.worldId} AND e.reality_id=${c.realityId} AND e.state_seq<=l.max_seq
        AND e.from_entity_id=${actor} AND e.relation_type IN ('member_of','holds_office_in')
  ) SELECT e.relation_id,e.to_entity_id,e.relation_type,e.attributes_jsonb,ms clock_ms FROM candidates k CROSS JOIN clock
    CROSS JOIN LATERAL (
      SELECT r.* FROM layers l JOIN rpe_v5.rpe_relation_rev r USING(branch_id)
      WHERE r.world_id=${c.worldId} AND r.reality_id=${c.realityId}
        AND r.relation_id=k.relation_id AND r.state_seq<=l.max_seq
      ORDER BY l.ord DESC,r.state_seq DESC LIMIT 1
    ) e WHERE NOT e.deleted AND e.from_entity_id=${actor} AND e.relation_type IN ('member_of','holds_office_in')
      AND e.valid_from_clock_ms<=ms AND (e.valid_until_clock_ms IS NULL OR e.valid_until_clock_ms>ms)
      AND (e.relation_type<>'holds_office_in' OR e.attributes_jsonb->>'validUntilClockMs' IS NULL
        OR (e.attributes_jsonb->>'validUntilClockMs')::float8>ms)`;
}

function presumedOwner(sql:Database,alias:"p"|"r") {
  const data=alias==="p" ? sql`p.data_jsonb` : sql`r.data_jsonb`;
  const owner=alias==="p" ? sql`p.owner_entity_id` : sql`r.owner_entity_id`;
  return sql`coalesce(${data}#>>'{whoseOf,presumedEntityId}',${data}->>'presumedHolderEntityId',
    ${data}#>>'{whoseOf,legalEntityId}',${data}->>'primaryHolderEntityId',${owner},${data}->>'ownerEntityId',${data}->>'holderEntityId')`;
}
// Apply before any page, aggregate or projection, including a public
// overlay, a parent join or a newly staged record in the same transaction.
export function revealedRow(sql:Database,data:Fragment) {
  return sql`(${data}->'hidden' IS DISTINCT FROM 'true'::jsonb
    AND ${data}->'revealed' IS DISTINCT FROM 'false'::jsonb
    AND ${data}->>'lens' IS DISTINCT FROM 'legal_omniscient'
    AND ${data}->>'visibility' IS DISTINCT FROM 'secret'
    AND ${data}->>'audience' IS DISTINCT FROM 'gm_steward'
    AND ${data}->'discoveredByPov' IS DISTINCT FROM 'false'::jsonb
    AND ${data}->'discoveredByHolder' IS DISTINCT FROM 'false'::jsonb)`;
}
function visible(sql:Database,actor:string|Fragment,q:TableKey|null,field?:string|null,collective=true,parent=false):Fragment {
  const data=parent ? sql`parent.data_jsonb` : sql`p.data_jsonb`;
  const owner=parent ? sql`parent.owner_entity_id` : sql`p.owner_entity_id`;
  const pack=parent ? sql`parent.blueprint_id` : q ? sql`${q.blueprintId}::text` : sql`p.blueprint_id`;
  const table=parent ? sql`parent.table_id` : q ? sql`${q.tableId}::text` : sql`p.table_id`;
  const id=parent ? sql`parent.record_id` : sql`p.record_id`;
  const grants=sql`CASE WHEN jsonb_typeof(${data}->'accessGrants')='array' THEN ${data}->'accessGrants' ELSE '[]'::jsonb END`;
  const presumed=sql`coalesce(${data}#>>'{whoseOf,presumedEntityId}',${data}->>'presumedHolderEntityId')`;
  const trust=sql`(${data}->>'heldInTrustForEntityId' IS NOT NULL OR coalesce(${data}->>'kind','')='trust_escrow'
    OR coalesce(${data}->>'holdingKind','')='trust_beneficiary')`;
  const group=sql`coalesce(${data}->>'collectiveEntityId',${owner})`;
  return sql`(EXISTS (SELECT FROM policies rule WHERE rule.bp=${pack} AND rule.tbl=${table}
    AND (NOT rule.observer OR coalesce(${data}->>'observerEntityId',${data}->>'observerId',${owner})=${actor})
    AND (NOT rule."privateCopy" OR ${owner} IS NULL OR ${owner}=${actor})
    AND ${revealedRow(sql,data)}
    AND (NOT ${trust} OR ${data}->'trustRevealed'='true'::jsonb OR ${data}->>'trusteeEntityId'=${actor}
      OR EXISTS (SELECT FROM jsonb_array_elements(${grants}) g WHERE g->>'actorEntityId'=${actor} AND g->>'kind'='trustee'))
    AND (coalesce(${presumed},${data}#>>'{whoseOf,legalEntityId}',${data}->>'primaryHolderEntityId',
           ${owner},${data}->>'ownerEntityId',${data}->>'holderEntityId')=${actor}
      OR (rule.actor AND ${data}->>'actorEntityId'=${actor})
      OR EXISTS (SELECT FROM jsonb_array_elements_text(rule."actorFields") f(key) WHERE ${data}->>f.key=${actor})
      OR (rule.publication AND (${data}->>'lens'='public' OR ${data}->'public'='true'::jsonb OR ${data}->>'visibility'='public'
         OR ${data}->'publicVisibility'='true'::jsonb OR ${data}->>'publication'='public'))
      OR ${data}->'signatoryEntityIds' ? ${actor}
      OR ${data}->'visibleToEntityIds' ? ${actor} OR ${data}->>'custodianEntityId'=${actor}
      OR ((${owner} IS NULL OR ${owner}=${actor}) AND
        (${data}->>'senderEntityId'=${actor} OR ${data}->'recipientEntityIds' ? ${actor}))
      OR ${data}->>'trusteeEntityId'=${actor}
      OR (${data}->>'heldInTrustForEntityId'=${actor} AND ${data}->'trustRevealed'='true'::jsonb)
      OR ${data}->'useGrants' @> jsonb_build_array(${actor}::text)
      OR EXISTS (SELECT FROM jsonb_array_elements(${grants}) g WHERE
        (g=to_jsonb(${actor}::text) OR g->>'actorEntityId'=${actor}) AND g->>'kind' IS DISTINCT FROM 'bearer_access'
        AND (g->>'kind' IS DISTINCT FROM 'legal_owner' OR ${presumed} IS NULL))
      ${!collective ? sql`` : sql`OR (rule.member AND ${data} ? 'collectiveEntityId'
        AND ${group} IN (SELECT to_entity_id FROM memberships))
      OR (EXISTS (
        SELECT FROM memberships m CROSS JOIN LATERAL jsonb_array_elements(m.attributes_jsonb->'authorityGrants') g
        WHERE m.relation_type='holds_office_in' AND m.to_entity_id=${group}
          AND rule.grants ? coalesce(g->>'kind',g#>>'{}')
          AND EXISTS (SELECT FROM jsonb_array_elements(m.declared) declared
            WHERE coalesce(declared->>'kind',declared#>>'{}')=coalesce(g->>'kind',g#>>'{}')
              AND (declared->>'currency' IS NULL OR declared->>'currency'=${data}->>'currency')
              AND (NOT declared ? 'scopeEntityIds' OR declared->'scopeEntityIds' ? ${group} OR declared->'scopeEntityIds' ? ${id}))
          AND (g->>'currency' IS NULL OR g->>'currency'=${data}->>'currency')
          AND (NOT g ? 'scopeEntityIds' OR g->'scopeEntityIds' ? ${group} OR g->'scopeEntityIds' ? ${id})))`}
      ${parent || field===null ? sql`` : sql`OR (p.parent_record_id IS NOT NULL AND EXISTS (
        SELECT FROM jsonb_array_elements(p.refs_jsonb) ref
        CROSS JOIN LATERAL (
          SELECT * FROM parent_records pr WHERE pr.blueprint_id=split_part(ref->>'toNs',':',1)
            AND pr.table_id=split_part(ref->>'toNs',':',2) AND pr.record_id=p.parent_record_id
        ) parent WHERE ref->>'toId'=p.parent_record_id AND ref->>'toNs'<>'kernel_entity'
          ${field ? sql`AND ref->>'fieldName'=${field}` : sql``}
          AND ${visible(sql,actor,q,null,true,true)}
      ))`}
    )))`;
}

// A fragment can reveal the existence of a record. Resolve the same live
// actor, parent and grant predicates as a workspace read before activating it.
export async function witnessedPacks(sql:Database,c:Cut,actors:string[],scene:string[],tables:{bp:string;tbl:string;component:boolean}[]) {
  if (!tables.length || !actors.length) return [];
  const {policies:rules,providers}=await policiesAt(sql,c);
  const records=blueprintRows(sql,c,"record");
  return sql<{actor:string;bp:string}[]>`with policies as (${policies(sql,rules)}),
    tbls as materialized (select * from jsonb_to_recordset(${json(sql,tables)}) t(bp text,tbl text,component boolean)),
    scene_records as materialized (
      select p.* from (${records}) p
      where not p.deleted
        and exists(select 1 from tbls t where t.bp=p.blueprint_id and t.tbl=p.table_id)
        and (p.record_id=any(${scene}::text[]) or p.owner_entity_id=any(${scene}::text[]) or
          p.target_entity_id=any(${scene}::text[]) or p.place_id=any(${scene}::text[]))
    )
    select distinct a.actor,p.blueprint_id as bp from unnest(${actors}::text[]) a(actor)
    cross join lateral (
      with memberships as materialized (${memberships(sql,c,sql`a.actor`,providers)}),
        parent_records as not materialized (select * from (${records}) pr where not deleted)
      select distinct p.blueprint_id from scene_records p
      join tbls t on t.bp=p.blueprint_id and t.tbl=p.table_id
      where ((t.component and p.record_id=a.actor and ${revealedRow(sql,sql`p.data_jsonb`)}) or ${visible(sql,sql`a.actor`,null)})
    ) p limit ${actors.length*tables.length}`;
}

async function selection(sql:Database,c:Cut,q:RecordQuery,edits:Pending,seek=sql``,window=sql``) {
  if (!q.blueprintId || !q.tableId) throw new TypeError("Choose a Blueprint and a table");
  const viewer=q.viewerMembrane;
  const restricted=!!viewer && (viewer.veilState!=="open" || !viewer.audiences.some(a=>a!=="pov_actor"));
  const {policies:rules,providers}=restricted || q.q ? await policiesAt(sql,c) : {policies:[],providers:[]};
  const rule=rules.find(r=>r.bp===q.blueprintId && r.tbl===q.tableId);
  // SQL fragments are thenables. Keep the selection lazy until its caller
  // supplies the page limit, aggregate or join.
  return {source:buildSelection(sql,c,q,edits,seek,window,restricted,rule,rules,providers)};
}
function buildSelection(sql:Database,c:Cut,q:RecordQuery,edits:Pending,seek:Fragment,window:Fragment,
  restricted:boolean,rule:Policy|undefined,rules:Policy[],providers:Provider[]) {
  const viewer=q.viewerMembrane;
  const changes=[...edits];
  const staged = changes.flatMap(d=>d.kind==="record" && d.key.blueprint_id===q.blueprintId &&
    d.key.table_id===q.tableId && d.key.reality_id===c.realityId ? [{...d.key,...d.value,
      state_seq:c.seq+1,deleted:!d.value || !!d.value.deleted,tags:d.value?.tags ?? []}] : []);
  const skip=staged.length ? sql`AND NOT p.record_id=ANY(${staged.map(r=>r.record_id)}::text[])` : sql``;
  const cols=sql`p.record_id,p.state_seq,p.owner_entity_id,p.target_entity_id,p.parent_record_id,p.place_id,
    p.status_key,p.num_a,p.num_b,p.text_a,p.tags,p.unique_key`;
  let where=sql`TRUE ${seek}`;
  if (q.parentIds) where=sql`${where} AND parent_record_id=ANY(${q.parentIds}::text[])`;
  if (q.q) {
    // sortText is stored in text_a. Custom records can also carry their own sort text.
    const literal=q.q.replace(/[\\%_]/g,"\\$&");
    const pattern=sql`'%' || ${literal}::text || '%'`;
    where=sql`${where} AND (p.text_a ILIKE ${pattern} OR p.record_id ILIKE ${pattern}
      OR p.data_jsonb->>'sort_text' ILIKE ${pattern} OR p.data_jsonb->>'sortText' ILIKE ${pattern}
      ${rule?.modifiers ? sql`OR EXISTS (
        SELECT FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p.data_jsonb->'activeModifiers')='array'
          THEN p.data_jsonb->'activeModifiers' WHEN jsonb_typeof(p.data_jsonb->'modifiers')='array'
          THEN p.data_jsonb->'modifiers' ELSE '[]'::jsonb END) m
        WHERE ${revealedRow(sql,sql`m`)} AND (m->>'label' ILIKE ${pattern} OR m->>'source' ILIKE ${pattern}))` : sql``})`;
  }
  for (const [key,v] of Object.entries(q.filters ?? {})) {
    // Filtering a player-visible portfolio must use the same owner the
    // player can see. A legal owner hidden by a presumed one is not a match.
    const col=key==="ownerEntityId" && restricted
      ? presumedOwner(sql,"p")
      : sql.identifier(indexed(key));
    if (key==="tags") {
      if (typeof v==="number") throw new TypeError("Choose text tags");
      where=sql`${where} AND tags @> ${Array.isArray(v) ? v : [v]}::text[]`;
    } else if (Array.isArray(v)) {
      if (v.length>50 || ["num_a","num_b"].includes(indexed(key))) throw new TypeError("Invalid selection");
      where=sql`${where} AND ${col}=ANY(${v}::text[])`;
    } else where=sql`${where} AND ${col}=${v}`;
  }
  const actor=viewer?.povEntityId;
  const permitted=actor && viewer.audiences.includes("pov_actor") &&
    (!viewer.visibleEntityIds || viewer.visibleEntityIds.includes(actor));
  const field=rule?.privateCopy ? null : q.parentField;
  const collective=q.collective!==false || !!rule?.grants.length || !!rule?.member;
  if (restricted) where=sql`${where} AND ${permitted ? visible(sql,actor,q,field,collective) : sql`FALSE`}`;
  // A cursor or extension may explicitly pin the current head. Only an
  // earlier state cut needs the full historical projection.
  const payload=restricted || q.q ? sql`p.data_jsonb` : sql`(SELECT v.data_jsonb
    FROM rpe_v5.rpe_blueprint_record_rev v WHERE v.rev_id=p.rev_id)`;
  const source=c.seq!==c.headSeq
    ? sql`SELECT ${cols},p.data_jsonb FROM (${blueprintRows(sql,c,"record",{blueprintId:q.blueprintId,
      componentId:q.tableId,entityIds:typeof q.filters?.recordId==="string" ? [q.filters.recordId] : undefined})}) p
      WHERE NOT p.deleted ${skip} AND ${where}`
    : c.parentBranchId!=null
    ? sql`SELECT ${cols},${payload} AS data_jsonb FROM (${liveFork(sql,c,q,cols,skip,where,window,restricted || !!q.q)}) p`
    : sql`SELECT ${cols},p.data_jsonb FROM (SELECT ${cols},v.data_jsonb,v.refs_jsonb FROM rpe_v5.rpe_blueprint_head_ptr p
      JOIN rpe_v5.rpe_blueprint_record_rev v USING(rev_id)
      WHERE p.world_id=${c.worldId} AND p.branch_id=${c.branchId} AND p.reality_id=${c.realityId}
        AND p.blueprint_id=${q.blueprintId} AND p.table_id=${q.tableId} AND NOT p.deleted ${skip}) p WHERE ${where}`;
  const rows=staged.length ? sql`${source} UNION ALL SELECT ${cols},p.data_jsonb FROM
    jsonb_populate_recordset(NULL::rpe_v5.rpe_blueprint_record_rev,${json(sql,staged)}) p
    WHERE NOT p.deleted AND ${where}` : source;
  if (!restricted || !permitted) return rows;
  if (field===null) return sql`WITH policies AS (${policies(sql,rules)})
    ${collective ? sql`, memberships AS (${memberships(sql,c,actor,providers)})` : sql``} ${rows}`;
  // Only a declared, same-reality record reference can convey visibility.
  // Currency codes and schedules also occupy parent_record_id but are not links.
  const pending=changes.flatMap(d=>d.kind==="record" && d.key.reality_id===c.realityId ?
    [{...d.key,...d.value,deleted:!d.value || !!d.value.deleted}] : []);
  const parents=blueprintRows(sql,{...c,historical:c.seq!==c.headSeq},"record");
  return sql`WITH policies AS (${policies(sql,rules)}), memberships AS (${memberships(sql,c,actor,providers)}),
    ${pending.length ? sql`pending AS (SELECT * FROM jsonb_populate_recordset(NULL::rpe_v5.rpe_blueprint_record_rev,${json(sql,pending)})),` : sql``}
    parent_records AS NOT MATERIALIZED (
      SELECT * FROM (${parents}) v ${pending.length ? sql`WHERE NOT EXISTS (
        SELECT FROM pending d WHERE (d.blueprint_id,d.table_id,d.record_id)=(v.blueprint_id,v.table_id,v.record_id))
        UNION ALL SELECT * FROM pending WHERE NOT deleted` : sql``}
    ) ${rows}`;
}

function decode(cursor:string) {
  if (typeof cursor!=="string" || cursor.length>8192) throw new TypeError("Invalid record cursor");
  const v=JSON.parse(Buffer.from(cursor,"base64url").toString());
  if (!Array.isArray(v) || v.length!==4 && (v.length!==5 || typeof v[4]!=="string") || !Number.isSafeInteger(v[0]) || typeof v[1]!=="string" ||
    v[2]!==null && typeof v[2]!=="string" || typeof v[3]!=="string") throw new TypeError("Invalid record cursor");
  return {seq:Number(v[0]),scope:String(v[1]),value:v[2] as string|null,id:String(v[3]),query:v[4] as string|undefined};
}
// Related grids share the same head cut but have independent orderings.
export function cursorQuery(cursor:string) { return decode(cursor).query; }
export function namedCursor(name:string,cursor:string) {
  const {seq,scope,value,id}=decode(cursor);
  return Buffer.from(JSON.stringify([seq,scope,value,id,name])).toString("base64url");
}
export function pinnedScope<T extends Scope & {cursor?:string}>(q:T):T {
  return q.cursor && q.asOfStateSeq==null && q.asOfTurnSeq==null ? {...q,asOfStateSeq:decode(q.cursor).seq} : q;
}
// Only outward reads pass this boundary. The transaction must retain grant
// lists, legal holders and lookup tags for subsequent edits and linked calls.
export function projectPovOutput(value:unknown,actor?:string):unknown {
  if (!value || typeof value!=="object") return value;
  if (Array.isArray(value)) return value.map(v=>projectPovOutput(v,actor)).filter((v,i)=>v!==undefined || value[i]===undefined);
  const data=value as Record<string,unknown>;
  const observer=data.observerEntityId ?? data.observerId;
  if (actor && observer && observer!==actor || data.lens==="legal_omniscient" || data.audience==="gm_steward" ||
      data.hidden===true || data.revealed===false || data.discoveredByPov===false || data.discoveredByHolder===false) return;
  const presumed=data.presumedHolderEntityId || (data.whoseOf as {presumedEntityId?:string})?.presumedEntityId;
  return Object.fromEntries(Object.entries(data).flatMap(([key,v])=>{
    if (key==="visibleToEntityIds") return actor && Array.isArray(v) && v.includes(actor) ? [[key,[actor]]] : [];
    if (["accessGrants","useGrants","authorityGrants","lastKnownBy"].includes(key) ||
        presumed && ["ownerEntityId","primaryHolderEntityId","holderEntityId","legalEntityId"].includes(key) ||
        data.presumedEntityId && key==="legalEntityId") return [];
    if ((key==="tags" || key==="positionTags") && Array.isArray(v))
      return [[key,v.filter(t=>typeof t==="string" && !/^(interest|trust_beneficiary):/.test(t))]];
    const shown=projectPovOutput(v,actor);
    return shown===undefined ? [] : [[key,shown]];
  }));
}
function record(q:TableKey,c:Cut,r:Row,viewer?:ViewerMembrane) {
  const restricted=viewer && (viewer.veilState!=="open" || !viewer.audiences.some(a=>a!=="pov_actor"));
  const data=restricted ? projectPovOutput(r.data_jsonb,viewer.povEntityId) : r.data_jsonb;
  return {blueprintId:q.blueprintId,tableId:q.tableId,recordId:String(r.record_id),realityId:c.realityId,
    stateSeq:Number(r.state_seq),parentRecordId:r.parent_record_id as string|null,data:data as unknown};
}
export async function queryRecordsAt(sql:Database,c:Cut,q:RecordQuery,edits:Pending=[]) {
  const limit=pageLimit(q.limit), sort=q.sortBy ?? "recordId", desc=q.direction==="desc";
  if (!["sortNum","sortText","recordId"].includes(sort)) throw new TypeError("Invalid sort column");
  const key=sql.identifier(indexed(sort)), scope=String(Bun.hash(JSON.stringify([c.worldId,c.branchId,c.realityId,q.blueprintId,q.tableId,
    sort,desc,q.filters,q.q,q.parentIds,q.viewerMembrane])));
  const after=q.cursor ? decode(q.cursor) : undefined;
  if (after && (after.scope!==scope || after.seq!==c.seq)) throw new RangeError("The cursor belongs to another page");
  const cmp=desc ? sql`<` : sql`>`;
  const seek=!after ? sql`` : sort==="recordId" ? sql`AND record_id ${cmp} ${after.id}`
    : after.value==null ? sql`AND ${key} IS NULL AND record_id>${after.id}`
    : sql`AND (${key} ${cmp} ${after.value} OR (${key}=${after.value} AND record_id>${after.id}) OR ${key} IS NULL)`;
  const order=sql`${key} ${desc ? sql`DESC` : sql`ASC`} ${sort==="recordId" ? sql`` : sql`NULLS LAST,record_id ASC`}`;
  const window=sql`ORDER BY ${order} LIMIT ${limit+1}`;
  const rows=await sql`WITH page AS (SELECT * FROM (${(await selection(sql,c,q,edits,seek,window)).source}) live ${window}), sized AS (
      SELECT *,sum(octet_length(data_jsonb::text)) OVER (ORDER BY ${order}) AS bytes FROM page)
    SELECT record_id,state_seq,parent_record_id,${key}::text AS anchor,bytes,
      CASE WHEN bytes<=262144 THEN data_jsonb END AS data_jsonb FROM sized ORDER BY ${order} LIMIT ${limit+1}`;
  const page=rows.slice(0,limit).filter(r=>Number(r.bytes)<=262144);
  if (rows.length && !page.length) throw new RangeError("A record exceeds the host response budget");
  const last=page.at(-1);
  const nextCursor=last && page.length<rows.length ?
    Buffer.from(JSON.stringify([c.seq,scope,last.anchor,last.record_id])).toString("base64url") : null;
  return {items:page.map(r=>record(q,c,r,q.viewerMembrane)),nextCursor,asOfStateSeq:c.seq,
    asOfTurnSeq:c.asOfTurnSeq,realityId:c.realityId};
}

export async function aggregateAt(sql:Database,c:Cut,q:AggregateQuery,edits:Pending=[]) {
  const key=indexed(q.field ?? "sortNum");
  if (!["num_a","num_b"].includes(key)) throw new TypeError("Choose a numeric column");
  const viewer=q.viewerMembrane;
  const restricted=viewer && (viewer.veilState!=="open" || !viewer.audiences.some(a=>a!=="pov_actor"));
  const field=sql.identifier(key),group=q.groupBy==="ownerEntityId" && restricted
    ? presumedOwner(sql,"r") : q.groupBy && sql.identifier(indexed(q.groupBy));
  const op=q.aggregate ?? "count",limit=pageLimit(q.limit);
  const expr=op==="sum" ? sql`sum(${field})` : op==="min" ? sql`min(${field})` :
    op==="max" ? sql`max(${field})` : op==="count" ? sql`count(*)` : undefined;
  if (!expr || q.groupBy==="tags") throw new TypeError("Unsupported aggregation");
  const rows=await sql`SELECT ${group || sql`NULL`} AS bucket,${expr} AS value
    ${q.byCurrency ? sql`,max((data_jsonb->>'minorUnits')::int) AS scale` : sql``} FROM (${(await selection(sql,c,q,edits)).source}) r
    ${group ? sql`GROUP BY ${group} ORDER BY ${group}` : sql``} LIMIT ${limit+1}`;
  if (rows.length>limit) throw new RangeError("Narrow the grouping to fit the response");
  return rows.map(r=>{
    const value=r.value===null ? null : Number(r.value);
    if (value!==null && !Number.isSafeInteger(value)) throw new RangeError("Aggregate exceeds safe precision");
    return {group:r.bucket as string|number|null,value,...(r.scale!=null && {minorUnits:Number(r.scale)})};
  });
}
function readTable<T>(sql:Database,q:Scope & RecordQuery,read:(tx:Database,c:Cut)=>Promise<T>) {
  return atReadCut(sql,pinnedScope(q),async (tx,c)=>{
    const viewer=q.viewerMembrane;
    if (viewer) {
      const [mount]=await mountsAt(tx,c,q.blueprintId);
      const table=mount?.bundle?.tables?.find(t=>t.tableId===q.tableId);
      if (!mount?.enabled || mount.granularity==="off" || !table || table.audiences &&
        !table.audiences.some(a=>viewer.audiences.includes(a) && (viewer.veilState==="open" || a==="pov_actor")))
        throw new Error("Table unavailable to this viewer");
    }
    return read(tx,c);
  });
}
export function queryBlueprintRecords(sql:Database,q:Scope & RecordQuery) {
  return readTable(sql,q,(tx,c)=>queryRecordsAt(tx,c,q));
}
export async function getBlueprintRecord(sql:Database,q:Scope & RecordKey & {viewerMembrane?:ViewerMembrane}) {
  return (await queryBlueprintRecords(sql,{...q,filters:{recordId:q.recordId},limit:1})).items[0] ?? null;
}
export function aggregateBlueprintRecords(sql:Database,q:Scope & AggregateQuery) {
  return readTable(sql,q,(tx,c)=>aggregateAt(tx,c,q));
}
export async function countBlueprintRecords(sql:Database,q:Scope & RecordQuery) {
  return (await aggregateBlueprintRecords(sql,{...q,aggregate:"count",groupBy:undefined}))[0].value!;
}

// One representative and the complete rollup per visible parent. Row numbers
// are assigned *after* the contributor membrane, never on the parent's page.
export async function joinedAt(sql:Database,c:Cut,q:AggregateQuery,parentIds:string[]) {
  const source=(await selection(sql,c,{...q,parentIds},[])).source;
  const key=sql.identifier(indexed(q.sortBy ?? "recordId"));
  const field=sql.identifier(indexed(q.field ?? "sortNum"));
  const rollup=q.aggregate==="sum" ? sql`sum(${field})` : q.aggregate==="min" ? sql`min(${field})` :
    q.aggregate==="max" ? sql`max(${field})` : sql`count(*)`;
  const rows=await sql`WITH ranked AS (
      SELECT record_id,parent_record_id,data_jsonb,state_seq,${rollup} OVER (PARTITION BY parent_record_id) AS total,
        row_number() OVER (PARTITION BY parent_record_id ORDER BY ${key} ${q.direction==="desc" ? sql`DESC` : sql`ASC`}
          NULLS LAST, record_id ASC) AS ordinal FROM (${source}) r
    ), page AS (
      SELECT *,sum(octet_length(data_jsonb::text)) OVER () AS bytes FROM ranked WHERE ordinal=1
    ) SELECT parent_record_id,record_id,state_seq,total,bytes,CASE WHEN bytes<=262144 THEN data_jsonb END AS data_jsonb
      FROM page ORDER BY parent_record_id LIMIT ${pageLimit(parentIds.length || 1)}`;
  return rows.map(r=>{
    if (Number(r.bytes)>262144 || r.total!=null && !Number.isSafeInteger(Number(r.total)))
      throw new RangeError("Narrow the extension results");
    return {...record(q,c,r,q.viewerMembrane),aggregate:r.total==null ? null : Number(r.total)};
  });
}
