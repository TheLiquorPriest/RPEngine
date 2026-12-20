// API §4, CORE §3. Resolve branch deltas by ancestry, then apply the seat membrane to the winning revision.
import { arr, bool, map, num, oneOf, obj, opt, str, unknown, type Static } from "@earendil-works/pi-schema";
import { entityKindSchema, entityStandingSchema, physicalParentEdgeSchema, poseSchema, physicalScalarsSchema, eraAliasSchema, competenceEnvelopeSchema } from "../../kernel/types";
import { effective, readState, type EntityState } from "../../kernel/cow/read";
import { getEntityHead, listEntitiesHead, triageProvisionalEntity, upsertEntity } from "../../kernel/entities";
import { inspectConservation } from "../../kernel/conservation";
import { upsertPlace } from "../../kernel/spatial";
import { upsertTier3Self } from "../../minds/tiers";
import { lineage, transition, versions } from "../../minds/tiers/access";
import { conflict, head, id, invalid, key, label, missing, page, ref, revision, slice, wire, write,
  type Context, type Head } from "./wire";
const data = map(unknown());
const fields = { ...revision,
  aliases:opt(arr(eraAliasSchema)), physical:opt(physicalScalarsSchema),competence:opt(competenceEnvelopeSchema),
  capacity:opt(obj({ massKg:opt(num()),volumeL:opt(num()) })),pronouns:opt(obj({ subj:id,obj:id,poss:id,refl:id })),
  level:opt(oneOf(["region","settlement","property","building","floor","room","zone"])),parentPlaceIds:opt(arr(id)),
  mobileFrameEntityId:opt(id), canonicalName: opt(label), humanHandle: opt(id), standing: opt(entityStandingSchema),
  speakerColor: opt(str()), physicalParent: opt(physicalParentEdgeSchema), state: opt(data), stateJson: opt(data),
  pose: opt(poseSchema), public: opt(bool()), knownBySeatIds: opt(arr(id)) };
export const createEntity = obj({ ...fields, kind: entityKindSchema, entityId: opt(id), canonicalName: label });
export const createPlace = obj({ ...fields, placeId: opt(id), canonicalName: label });
export const patchEntity = obj({ ...fields, mergeIntoEntityId: opt(id), retract: opt(bool()) });
export const ask = obj({ ...page, kind: opt(entityKindSchema), standing: opt(entityStandingSchema), q: opt(label), placeId: opt(id) });


export async function entity(c: Context, h: Head, entityId: string, kind?: string) {
  const e = await getEntityHead(c.sql,{ ...ref(c),realityId:h.r,asOfTurnSeq:h.at,entityId }) ?? missing();
  if (kind && e.kind !== kind) missing();
  return e;
}
export async function list(c: Context, q: Static<typeof ask>, cast = false) {
  const { sql,viewer } = c, h = await head(c,q), limit = q.limit ?? 50;
  const seat = viewer.seatId ?? "", open = viewer.veilPolicy === "open";
  const result = open ? await listEntitiesHead(sql,{ ...ref(c),...q,realityId:h.r }) :
    slice((await sql`select entity_id,kind,canonical_name,human_handle,standing,state_json->>'speakerColor' speaker_color,turn_seq,reality_id,
        case when entity_id=${seat} then place_id end place_id from (${effective(sql,h.cut)}) e
      where not deleted and entity_id>${q.cursor ?? ""} and (entity_id=${seat} or state_json#>>'{attributes,public}'='true'
        or state_json#>'{attributes,knownBySeatIds}' ? ${seat})
        ${q.kind ? sql`and kind=${q.kind}` : sql``} ${q.standing ? sql`and standing=${q.standing}` : sql``}
        ${q.placeId ? sql`and place_id=${q.placeId}` : sql``}
        ${q.q ? sql`and (canonical_name ilike ${"%"+q.q+"%"} or human_handle ilike ${q.q+"%"})` : sql``}
      order by entity_id limit ${limit+1}`).map(wire),limit,item=>item.entityId,h.at,h.r);
  if (!cast || !result.items.length) return result;
  const settings = await sql`with ${lineage(sql,{ ...ref(c),asOfTurnSeq:result.asOfTurnSeq })}
    select actor,value->>'seatTier' seat_tier,value->>'ensembleGroupId' ensemble_group_id,
      value->>'understudyMode' understudy_mode
      ${open ? sql`,(select count(*)::int from lineage l join rpe_v5.rpe_growth_proposal g
        on g.world_id=l.wid and g.branch_id=l.bid and g.turn_seq<=l.cap
        ${transition(sql,"growth",sql`g.proposal_id`,sql`g.actor_id`)}
        where g.actor_id=actor and coalesce(revision.state->>'status',g.status)='pending' limit 1) growth,
        (select count(*)::int from lineage l join rpe_v5.rpe_cast_objection o
        on o.world_id=l.wid and o.branch_id=l.bid and o.turn_seq<=l.cap
        ${transition(sql,"objection",sql`o.objection_id`,sql`o.actor_id`)}
        where o.actor_id=actor and coalesce(revision.state->>'disposition',o.disposition)='pending' limit 1) objections` : sql``}
      from unnest(${result.items.map(x=>x.entityId)}::text[]) actor
    cross join lateral (${versions(sql,"tier3",sql`actor`,{ source:sql`rpe_v5.rpe_cast_tier3_self`,item:sql`p.actor_id`,
      value:sql`jsonb_build_object('seatTier',p.seat_tier,'ensembleGroupId',p.ensemble_group_id,'understudyMode',p.understudy_mode)` },1)}) s
    limit ${limit}`;
  const byId = new Map(settings.map(x=>[x.actor,x]));
  return { ...result,items:result.items.map(x=>{
    const s = byId.get(x.entityId);
    return { ...x,seatTier:s?.seat_tier ?? "extra",...(open && { ensembleGroupId:s?.ensemble_group_id,understudyMode:s?.understudy_mode,
      pendingGrowthCount:s?.growth ?? 0,pendingObjectionCount:s?.objections ?? 0 }) };
  }) };
}

type Edit = Static<typeof createEntity> | Static<typeof createPlace> | Static<typeof patchEntity>;
export async function save(c: Context, q: Edit, kind?: "place") {
  const target = c.params.entityId ?? c.params.placeId;
  const entityId = target ?? ("entityId" in q && q.entityId || "placeId" in q && q.placeId || key());
  if (q.state && q.stateJson || q.pose && q.physicalParent) invalid();
  const request = await write(c,q), h = await head(c,q), old = await readState(c.sql,h.cut,entityId);
  if (target && (!old || kind && old.kind !== kind)) missing();
  if (!target && old) conflict();
  const merge = "mergeIntoEntityId" in q ? q.mergeIntoEntityId : undefined;
  if (merge || "retract" in q && q.retract) return { entityId,deleted:true,...await triageProvisionalEntity(c.sql,
    { ...request,entityId,action:merge ? "merge" : "retract",mergeIntoEntityId:merge }) };
  const type = kind ?? ("kind" in q ? q.kind : old!.kind);
  const attributes = { ...old?.attributes,...q.state,...q.stateJson,...q.public !== undefined && { public:q.public },
    ...q.knownBySeatIds && { knownBySeatIds:q.knownBySeatIds } } as Record<string,unknown>;
  const physical = q.physical ?? (attributes.massKg != null || attributes.volumeL != null ?
    { quantity:1,stackable:false,...old?.physical,massKg:attributes.massKg as number,volumeL:attributes.volumeL as number } : old?.physical);
  const e: EntityState = { ...old, entityId,kind:type,canonicalName:q.canonicalName ?? old!.canonicalName,
    standing:q.standing ?? old?.standing ?? "established",createdAtTurnSeq:old?.createdAtTurnSeq ?? h.n+1,
    aliveOrIntact:old?.aliveOrIntact ?? true,aliases:q.aliases ?? old?.aliases ?? [],
    pronouns:q.pronouns ?? old?.pronouns ?? { subj:"they",obj:"them",poss:"their",refl:"themself" },
    speakerColor:q.speakerColor ?? old?.speakerColor,humanHandle:q.humanHandle ?? old?.humanHandle,
    physical,attributes,capacity:q.capacity ?? old?.capacity,competence:q.competence ?? old?.competence,
    physicalParent:q.pose ? { mode:"at_place",pose:q.pose } : q.physicalParent ?? old?.physicalParent };
  if (type === "place") e.place = { level:q.level ?? old?.place?.level ?? "room",parentPlaceIds:q.parentPlaceIds ?? old?.place?.parentPlaceIds ?? [],
    mobileFrameEntityId:q.mobileFrameEntityId ?? old?.place?.mobileFrameEntityId };
  const result = e.place ? await upsertPlace(c.sql,{ ...request,entity:{ ...e,place:e.place } }) :
    type !== "person" || old ? await upsertEntity(c.sql,{ ...request,entity:e }) : await c.sql.begin(async tx=>{
      const result = await upsertEntity(tx,{ ...request,entity:e });
      await upsertTier3Self(tx,{ ...ref(c),actorId:entityId,callerRole:"Author",explicitShowrunnerEdit:true,
        seatTier:"extra",turnSeq:result.headSeq,self:{ voiceFingerprint:"",coreConvictions:[],scarsAndTraumas:[],
          instinctiveReflexes:[],originLensIds:[],standingGraph:{},...attributes.tier3 as object } });
      return result;
    });
  return { ...e,state:attributes,...result,...type==="place" && { placeId:entityId } };
}

export async function conservation(c: Context, h: Head, entityId: string) {
  const request = { ...ref(c),entityId,asOfTurnSeq:h.at,realityId:h.r };
  const result = await inspectConservation(c.sql,request);
  return { ...result,...result.rollups[0],breadcrumb:[{ entityId },...result.breadcrumb],relations:result.legalRelations };
}
