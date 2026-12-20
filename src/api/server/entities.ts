// API §4, CORE §3. Resolve branch deltas by ancestry, then apply the seat membrane to the winning revision.
import { arr, bool, map, obj, opt, str, unknown, type Static } from "@earendil-works/pi-schema";
import { entityKindSchema, entityStandingSchema, physicalParentEdgeSchema, poseSchema, type PhysicalParentEdge } from "../../kernel/types";
import { ancestry, commit, conflict, head, id, invalid, key, label, missing, one, page, revision, slice, wire,
  type Context, type Head, type Change } from "./wire";
import type { Sql, TransactionSql } from "postgres";

const data = map(unknown());
const fields = { ...revision, canonicalName: opt(label), humanHandle: opt(id), standing: opt(entityStandingSchema),
  speakerColor: opt(str()), physicalParent: opt(physicalParentEdgeSchema), state: opt(data), stateJson: opt(data),
  pose: opt(poseSchema), public: opt(bool()), knownBySeatIds: opt(arr(id)) };
export const createEntity = obj({ ...fields, kind: entityKindSchema, entityId: opt(id), canonicalName: label });
export const createPlace = obj({ ...fields, placeId: opt(id), canonicalName: label });
export const patchEntity = obj({ ...fields, mergeIntoEntityId: opt(id), retract: opt(bool()) });
export const ask = obj({ ...page, kind: opt(entityKindSchema), standing: opt(entityStandingSchema), q: opt(label), placeId: opt(id) });

export function revisions(db: Sql | TransactionSql, w: string, h: Head, entityId?: string, cursor = "") {
  return db`select distinct on (e.entity_id) e.* from (${ancestry(db,h)}) l join rpe_v5.rpe_entity_rev e
    on e.world_id=${w} and e.branch_id=l.bid and e.reality_id=${h.r} and e.turn_seq<=l.cap
    where e.entity_id>${cursor} ${entityId ? db`and e.entity_id=${entityId}` : db``}
    order by e.entity_id,l.ord desc,e.turn_seq desc`;
}
export async function entity(c: Context, h: Head, target: string, kind?: string, db: Sql | TransactionSql = c.sql) {
  const row = one(await db`select * from (${revisions(db,c.w,h,target)}) candidate where not deleted`);
  if (kind && row.kind !== kind) missing();
  return row;
}
export async function list(c: Context, q: Static<typeof ask>, cast = false) {
  const { sql, w, b, viewer } = c, h = await head(c,q), limit = q.limit ?? 50;
  const open = viewer.veilPolicy === "open", seat = viewer.seatId ?? "";
  const current = h.n === h.at && h.lineage.length === 1;
  const source = current ? sql`select e.*,p.place_id from rpe_v5.rpe_kernel_head_ptr p join rpe_v5.rpe_entity_rev e
    using(world_id,branch_id,reality_id,entity_id,turn_seq) where p.branch_id=${b} and p.reality_id=${h.r}
      and p.entity_id>${q.cursor ?? ""} and not p.deleted` :
    sql`select e.*,physical_parent#>>'{pose,placeId}' as place_id from (${revisions(sql,w,h,undefined,q.cursor)}) e where not deleted`;
  const rows = await sql`with visible as (select * from (${source}) e where
    (${open} or entity_id=${seat} or state_json->>'public'='true' or state_json->'knownBySeatIds' ? ${seat})
    ${q.kind ? sql`and kind=${q.kind}` : sql``} ${q.standing ? sql`and standing=${q.standing}` : sql``}
    ${q.placeId ? sql`and place_id=${q.placeId}` : sql``}
    ${q.q ? sql`and (canonical_name ilike ${"%"+q.q+"%"} or human_handle ilike ${q.q+"%"})` : sql``}
    order by entity_id limit ${limit+1})
    select e.entity_id,e.kind,e.canonical_name,e.human_handle,e.standing,e.speaker_color,e.turn_seq,e.reality_id,
      case when ${open} or e.entity_id=${seat} then e.place_id end as place_id
      ${open ? sql`,e.state_json as state,e.physical_parent` : sql``}
      ${cast && open ? sql`,coalesce(s.seat_tier,'extra') as seat_tier,s.ensemble_group_id,s.understudy_mode,
        (select count(*) from rpe_v5.rpe_growth_proposal where branch_id=${b} and actor_id=e.entity_id and status='pending') as growth_count,
        (select count(*) from rpe_v5.rpe_cast_objection where branch_id=${b} and actor_id=e.entity_id and disposition='pending') as objection_count` : sql``}
    from visible e ${cast && open ? sql`left join rpe_v5.rpe_cast_tier3_self s on s.branch_id=${b} and s.actor_id=e.entity_id` : sql``}
    order by e.entity_id`;
  const items = rows.map(wire);
  return slice(items,limit,item => item.entityId,h.at,h.r);
}

function parent(edge?: PhysicalParentEdge) {
  return !edge ? undefined : edge.mode === "at_place" ? edge.pose.placeId : edge.mode === "inside"
    ? edge.parentEntityId : edge.mode === "upon" ? edge.surfaceEntityId : edge.hostEntityId;
}
async function location(c: Context, h: Change, target: string, edge?: PhysicalParentEdge) {
  if (!edge) return;
  const { tx } = h;
  if (edge.mode === "at_place") {
    if (edge.pose.realityId !== h.r || edge.pose.placeId === target) invalid();
    await entity(c,h,edge.pose.placeId,"place",tx);
  }
  const [result] = await tx`with recursive objects as (${revisions(tx,c.w,h)}),
    chain as (select entity_id,physical_parent,array[entity_id] as path from objects where entity_id=${parent(edge)!} and not deleted
      union all select e.entity_id,e.physical_parent,path||e.entity_id from chain t join objects e on e.entity_id=coalesce(
        t.physical_parent#>>'{pose,placeId}',t.physical_parent->>'parentEntityId',t.physical_parent->>'surfaceEntityId',t.physical_parent->>'hostEntityId')
        where not e.deleted and not e.entity_id=any(path))
      select bool_or(entity_id=${target}) as cycle, (array_agg(physical_parent#>>'{pose,placeId}' order by cardinality(path))
        filter(where physical_parent->>'mode'='at_place'))[1] as place from chain`;
  if (result.cycle === null) missing();
  if (result.cycle) invalid("An object cannot contain itself.");
  return edge.mode === "at_place" ? edge.pose.placeId : result.place;
}

type Edit = Static<typeof createEntity> | Static<typeof createPlace> | Static<typeof patchEntity>;
export async function save(c: Context, q: Edit, kind?: string) {
  const { w,b,params } = c, target = params.entityId ?? params.placeId;
  const entityId = target ?? ("entityId" in q && q.entityId || "placeId" in q && q.placeId || key());
  if (q.state && q.stateJson || q.pose && q.physicalParent) invalid();
  return commit(c,q,target ? "entity_update" : "entity_create",async h => {
    const { tx,n,r,receiptId } = h;
    const old = (await tx`select * from (${revisions(tx,w,h,entityId)}) e where not deleted`)[0];
    if (target && (!old || kind && old.kind !== kind)) missing();
    if (!target && old) conflict();
    const type = kind ?? ("kind" in q ? q.kind : old.kind);
    const state = { ...old?.state_json, ...q.state, ...q.stateJson, ...q.public !== undefined && { public: q.public },
      ...q.knownBySeatIds && { knownBySeatIds: q.knownBySeatIds } };
    const merged = "mergeIntoEntityId" in q && q.mergeIntoEntityId;
    const deleted = !!(merged || "retract" in q && q.retract);
    if (merged) {
      if (merged === entityId) invalid();
      await entity(c,h,merged,type,tx);
      state.mergeIntoEntityId = merged;
    }
    if (deleted && (await tx`select 1 from rpe_v5.rpe_kernel_head_ptr where branch_id=${b} and reality_id=${r}
      and (parent_entity_id=${entityId} or place_id=${entityId}) and not deleted limit 1`).length)
      invalid("Move the contents first.");
    let edge: PhysicalParentEdge | undefined = q.physicalParent ?? old?.physical_parent;
    if (q.pose) {
      const known = edge?.mode === "at_place" && edge.pose.placeId === q.pose.placeId ? edge.pose : {};
      edge = { mode: "at_place", pose: { ...known,...q.pose } };
    }
    const place = await location(c,h,entityId,edge);
    const row = one(await tx`insert into rpe_v5.rpe_entity_rev values
      (${w},${b},${r},${entityId},${n},${receiptId},${type},${q.canonicalName ?? old.canonical_name},
       ${q.humanHandle ?? old?.human_handle ?? null},${q.standing ?? old?.standing ?? "established"},
       ${q.speakerColor ?? old?.speaker_color ?? null},${tx.json(state)},${edge ? tx.json(edge as never) : null},${deleted}) returning *`);
    await tx`insert into rpe_v5.rpe_kernel_head_ptr values
      (${w},${b},${r},${entityId},${n},${receiptId},${type},${row.canonical_name},${row.human_handle},${row.standing},
       ${place ?? null},${edge?.mode === "at_place" ? null : parent(edge) ?? null},${edge?.mode ?? null},${deleted})
      on conflict(branch_id,reality_id,entity_id) do update set turn_seq=excluded.turn_seq,receipt_id=excluded.receipt_id,
       canonical_name=excluded.canonical_name,human_handle=excluded.human_handle,standing=excluded.standing,
       place_id=excluded.place_id,parent_entity_id=excluded.parent_entity_id,parent_mode=excluded.parent_mode,deleted=excluded.deleted`;
    if (target) await tx`with recursive children(id) as (select ${entityId}::text union
      select p.entity_id from rpe_v5.rpe_kernel_head_ptr p join children on parent_entity_id=id
      where branch_id=${b} and reality_id=${r} and not deleted)
      update rpe_v5.rpe_kernel_head_ptr set place_id=${place ?? null} where branch_id=${b} and reality_id=${r}
        and parent_entity_id in (select id from children)`;
    if (type === "person" && !deleted) await tx`insert into rpe_v5.rpe_cast_tier3_self
      (branch_id,actor_id,seat_tier,payload_jsonb,updated_at_turn_seq) values (${b},${entityId},'extra',${tx.json({
        voiceFingerprint: "", coreConvictions: [], scarsAndTraumas: [], instinctiveReflexes: [],
        originLensIds: [], standingGraph: {}, ...state.tier3,
      })},${n})
      on conflict do nothing`;
    return { after: { ...wire(row), state, ...(type === "place" && { placeId: entityId }) },
      before: old, targets: [entityId], place, summary: deleted ? "Retracted a record." : "Saved a record." };
  });
}

export async function conservation(c: Context, h: Head, target: string) {
  const { sql,w } = c;
  await entity(c,h,target);
  const rows = await sql`with recursive objects as (select *,coalesce(physical_parent#>>'{pose,placeId}',
    physical_parent->>'parentEntityId',physical_parent->>'surfaceEntityId',physical_parent->>'hostEntityId') as parent
    from (${revisions(sql,w,h)}) e where not deleted), chain as (
    select entity_id,canonical_name,parent,physical_parent,0 as depth from objects where entity_id=${target}
    union all select e.entity_id,e.canonical_name,e.parent,e.physical_parent,depth+1 from objects e join chain on e.entity_id=chain.parent)
    cycle entity_id set looped using path, contents as (select entity_id,state_json from objects where parent=${target}
      union all select e.entity_id,e.state_json from objects e join contents x on e.parent=x.entity_id)
      cycle entity_id set looped using path
    select (select jsonb_agg(jsonb_build_object('entityId',entity_id,'canonicalName',canonical_name,'physicalParent',physical_parent)
      order by depth) from chain where not looped) as breadcrumb,coalesce(sum((state_json->>'massKg')::float8),0) as mass_kg,
      coalesce(sum((state_json->>'volumeL')::float8),0) as volume_l from contents where not looped`;
  const relations = await sql`select * from (select distinct on(relation_id) e.* from (${ancestry(sql,h)}) l join
    rpe_v5.rpe_entity_relation e on e.branch_id=l.bid and turn_seq<=l.cap where world_id=${w} and reality_id=${h.r}
    and from_entity_id=${target} order by relation_id,l.ord desc,turn_seq desc) r where not deleted and type in
    ('owned_by','held_in_trust','leased_to','granted_use','home_place') limit 200`;
  return { ...wire(one(rows)), relations: relations.map(wire) };
}
