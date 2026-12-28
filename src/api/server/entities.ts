// API §4, CORE §3. Resolve branch deltas by ancestry, then apply the seat membrane to the winning revision.
import { arr, bool, map, num, oneOf, obj, opt, str, union, unknown, type Static } from "@earendil-works/pi-schema";
import { characterGenderSchema, entityKindSchema, entityStandingSchema, physicalParentEdgeSchema, poseSchema, physicalScalarsSchema, eraAliasSchema, competenceEnvelopeSchema } from "../../kernel/types";
import { effective, readState, storedCharacterGender, type EntityState } from "../../kernel/cow/read";
import { getEntityHead, listEntitiesHead, triageProvisionalEntity, upsertEntity } from "../../kernel/entities";
import { inspectBelongings, mayInspectBelongings } from "../../kernel/conservation";
import { upsertPlace } from "../../kernel/spatial";
import { upsertTier3Self } from "../../minds/tiers";
import { lineage, transition, seatRow } from "../../minds/tiers/access";
import { pov } from "./blueprint";
import { liveOccupancy, playContext, visibleEntities } from "../routes/perception";
import { denied, conflict, head, id, invalid, key, label, missing, page, ref, revision, slice, wire, write,
  type Context, type Head } from "./wire";
const data = map(unknown());
const fields = { ...revision, confirmProtectedUnlock:opt(bool()),
  aliases:opt(arr(union([label,eraAliasSchema]))),eraAliases:opt(arr(eraAliasSchema)),
  attributes:opt(data),concealed:opt(bool()),place:opt(obj({
    level:oneOf(["region","settlement","property","building","floor","room","zone"]),
    parentPlaceIds:opt(arr(id)),mobileFrameEntityId:opt(id) })), physical:opt(physicalScalarsSchema),competence:opt(competenceEnvelopeSchema),
  capacity:opt(obj({ massKg:opt(num()),volumeL:opt(num()) })),gender:opt(characterGenderSchema),
  level:opt(oneOf(["region","settlement","property","building","floor","room","zone"])),parentPlaceIds:opt(arr(id)),
  mobileFrameEntityId:opt(id), canonicalName: opt(label), humanHandle: opt(id), standing: opt(entityStandingSchema),
  speakerColor: opt(str()), physicalParent: opt(physicalParentEdgeSchema), state: opt(data), stateJson: opt(data),
  pose: opt(poseSchema), public: opt(bool()), knownBySeatIds: opt(arr(id)) };
export const createEntity = obj({ ...fields, kind: entityKindSchema, entityId: opt(id), canonicalName: label });
export const createPlace = obj({ ...fields, placeId: opt(id), canonicalName: label });
export const patchEntity = obj({ ...fields, mergeIntoEntityId: opt(id), retract: opt(bool()) });
export const ask = obj({ ...page, parentEntityId:opt(id),concealed:opt(union([bool(),oneOf(["true","false"])])), kind: opt(entityKindSchema), standing: opt(entityStandingSchema), q: opt(label), placeId: opt(id) });


export async function entity(c: Context, h: Head, entityId: string, kind?: string) {
  const e = await getEntityHead(c.sql,{ ...ref(c),realityId:h.r,asOfStateSeq:h.at,entityId }) ?? missing();
  if (kind && e.kind !== kind) missing();
  return e;
}
// API §15.2. Project only the identity fields from a visible row, even for legacy cuts.
export function entitySummary({gender,legacy_pronouns,...row}:Record<string,any>) {
  const item = wire(row);
  if (row.kind === "person") item.gender = storedCharacterGender(gender,legacy_pronouns);
  return item;
}
export async function list(c: Context, q: Static<typeof ask>, cast = false) {
  const {sql}=c,h=await head(c,q),limit=q.limit ?? 50;
  c=await playContext(c,h);
  const seat=c.viewer.seatId ?? "",open=c.viewer.veilPolicy==="open";
  if (!open && q.concealed!=null) denied();
  const live=!open && q.placeId ? await liveOccupancy(c,h,q.placeId) : undefined;
  const result = open && q.parentEntityId==null && q.concealed==null ? await listEntitiesHead(sql,{ ...ref(c),...q,asOfStateSeq:h.at,realityId:h.r }) :
    slice((await sql`select entity_id,kind,display_name as canonical_name,human_handle,standing,state_json->>'speakerColor' speaker_color,literary_turn_seq AS turn_seq,reality_id,
        state_json->>'gender' gender,state_json->'pronouns' legacy_pronouns,
        case when ${open} or entity_id=${seat} then place_id end place_id from (${visibleEntities(c,h)}) k
      where entity_id>${q.cursor ?? ""}
        ${q.kind ? sql`and kind=${q.kind}` : sql``} ${q.standing ? sql`and standing=${q.standing}` : sql``}
        ${q.concealed==null ? sql`` : sql`and coalesce(state_json#>>'{attributes,concealed}','false')=${String(q.concealed)}`}
        ${q.parentEntityId ? sql`and parent_entity_id=${q.parentEntityId}
          ${open ? sql`` : sql`and exists(select from (${visibleEntities(c,h,q.parentEntityId)}) parent)`}` : sql``}
        ${open && q.placeId ? sql`and place_id=${q.placeId}` : sql``}
        ${live ? sql`and place_id=${q.placeId!} and ${live.predicate}` : sql``}
        ${q.q ? sql`and (display_name ilike ${"%"+q.q+"%"} or human_handle ilike ${q.q+"%"})` : sql``}
      order by entity_id limit ${limit+1}`).map(entitySummary),limit,item=>item.entityId,h.at,h.r,h.cut.asOfTurnSeq);
  if (!cast || !result.items.length) return result;
  const settings = await sql`with ${lineage(sql,{ ...ref(c),asOfStateSeq:h.at })}
    select actor,s.seat_tier,s.ensemble_group_id,s.understudy_mode,s.speaker_color_oklch
      ${open ? sql`,(select count(*)::int from lineage l join rpe_v5.rpe_growth_proposal g
        on g.world_id=l.wid and g.branch_id=l.bid and g.state_seq<=l.cap
        ${transition(sql,"growth",sql`g.proposal_id`,sql`g.actor_id`)}
        where g.actor_id=actor and coalesce(revision.state->>'status',g.status)='pending' limit 1) growth,
        (select count(*)::int from lineage l join rpe_v5.rpe_cast_objection o
        on o.world_id=l.wid and o.branch_id=l.bid and o.state_seq<=l.cap
        ${transition(sql,"objection",sql`o.objection_id`,sql`o.actor_id`)}
        where o.actor_id=actor and coalesce(revision.state->>'disposition',o.disposition)='pending' limit 1) objections` : sql``}
      from unnest(${result.items.map(x=>x.entityId)}::text[]) actor
    cross join lateral (${seatRow(sql,sql`actor`)}) s
    limit ${limit}`;
  const byId = new Map(settings.map(x=>[x.actor,x]));
  return { ...result,items:result.items.map(x=>{
    const s = byId.get(x.entityId);
    return { ...x,speakerColor:s?.speaker_color_oklch ?? x.speakerColor,seatTier:s?.seat_tier ?? "extra",...(open && { ensembleGroupId:s?.ensemble_group_id,understudyMode:s?.understudy_mode,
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
  const type = kind ?? ("kind" in q ? q.kind : old!.kind);
  if (type !== "person" && q.gender !== undefined) invalid("Only people have a character gender.");
  const merge = "mergeIntoEntityId" in q ? q.mergeIntoEntityId : undefined;
  if (merge || "retract" in q && q.retract) return { entityId,deleted:true,...await triageProvisionalEntity(c.sql,
    { ...request,entityId,action:merge ? "merge" : "retract",mergeIntoEntityId:merge }) };
  const attributes = { ...old?.attributes,...q.state,...q.stateJson,...q.attributes,...q.concealed!==undefined && {concealed:q.concealed},...q.public !== undefined && { public:q.public },
    ...q.knownBySeatIds && { knownBySeatIds:q.knownBySeatIds } } as Record<string,unknown>;
  const physical = q.physical ?? (attributes.massKg != null || attributes.volumeL != null ?
    { quantity:1,stackable:false,...old?.physical,massKg:attributes.massKg as number,volumeL:attributes.volumeL as number } : old?.physical);
  const e: EntityState = { ...old, entityId,kind:type,canonicalName:q.canonicalName ?? old!.canonicalName,
    standing:q.standing ?? old?.standing ?? "established",createdAtTurnSeq:old?.createdAtTurnSeq ?? h.n+1,
    aliveOrIntact:old?.aliveOrIntact ?? true,aliases:q.aliases || q.eraAliases ? [...(q.aliases ?? []).map(a=>typeof a==="string" ?
      {alias:a,kind:"nickname" as const,knownByScope:"public" as const}:a),...q.eraAliases ?? []] : old?.aliases ?? [],
    ...(type === "person" && { gender:q.gender ?? old?.gender ?? "male" }),
    speakerColor:q.speakerColor ?? old?.speakerColor,humanHandle:q.humanHandle ?? old?.humanHandle,
    physical,attributes,capacity:q.capacity ?? old?.capacity,competence:q.competence ?? old?.competence,
    physicalParent:q.pose ? { mode:"at_place",pose:q.pose } : q.physicalParent ?? old?.physicalParent };
  if (q.place && type!=="place") invalid();
  if (type === "place") e.place = { level:q.place?.level ?? q.level ?? old?.place?.level ?? "room",parentPlaceIds:q.place?.parentPlaceIds ?? q.parentPlaceIds ?? old?.place?.parentPlaceIds ?? [],
    mobileFrameEntityId:q.place?.mobileFrameEntityId ?? q.mobileFrameEntityId ?? old?.place?.mobileFrameEntityId };
  const result = e.place ? await upsertPlace(c.sql,{ ...request,entity:{ ...e,place:e.place } }) :
    type !== "person" || old ? await upsertEntity(c.sql,{ ...request,entity:e }) : await c.sql.begin(async tx=>{
      const result = await upsertEntity(tx,{ ...request,entity:e });
      await upsertTier3Self(tx,{ ...ref(c),actorId:entityId,callerRole:"Author",explicitShowrunnerEdit:true,
        seatTier:"extra",turnSeq:result.headSeq,speakerColor:e.speakerColor,competenceEnvelope:e.competence,self:{ voiceFingerprint:"",coreConvictions:[],scarsAndTraumas:[],
          instinctiveReflexes:[],originLensIds:[],standingGraph:{},...attributes.tier3 as object } });
      return result;
    });
  return { ...e,state:attributes,...result,...type==="place" && { placeId:entityId } };
}

export async function conservation(c: Context, h: Head, entityId: string) {
  const request = { ...ref(c),entityId,asOfStateSeq:h.at,realityId:h.r };
  const result = await inspectBelongings(c.sql,{ ...request, viewerLens:"veil_open" });
  return { ...result,...result.rollups[0],breadcrumb:[{ entityId },...result.breadcrumb],relations:result.legalRelations };
}

const viewerLens = opt(oneOf(["veil_down","veil_open"]));
export const belongingsPage = obj({ ...page,viewerLens,viewerActorId:opt(id),entityId:opt(id) });
export const interaction = obj({ ...revision,viewerActorId:opt(id),action:oneOf(["reach","draw","use","inspect"]) });

export async function inventory(c: Context, q: Static<typeof belongingsPage> | Static<typeof interaction>) {
  const h = await head(c,q), open = c.viewer.principalKind === "owner" && c.viewer.veilPolicy === "open";
  const active = "action" in q;
  const lens = active ? "veil_down" : q.viewerLens ?? (open ? "veil_open" : "veil_down");
  const seat = !open || (lens === "veil_down" && !q.viewerActorId) ? await pov(c,h.cut) : undefined;
  if (!open && (lens === "veil_open" || !seat || (q.viewerActorId && q.viewerActorId !== seat))) denied();
  const viewerActorId = q.viewerActorId ?? (lens === "veil_down" ? seat : undefined);
  if (lens === "veil_down" && !viewerActorId) invalid("Choose whose belongings to inspect.");
  if (!active && q.entityId && c.params.entityId && q.entityId !== c.params.entityId) invalid();
  const entityId = c.params.entityId ?? (active ? undefined : q.entityId ?? viewerActorId);
  if (!entityId) {
    if (active || !open) invalid();
    // The open world index lists the roots. Child pages use their parent as the anchor.
    const { sql } = c, limit = q.limit ?? 50;
    const rows = await sql`SELECT entity_id,canonical_name,kind,place_id FROM (${effective(sql,h.cut)}) e
      WHERE NOT deleted AND parent_entity_id IS NULL AND kind IN ('person','container','item','vehicle')
        AND entity_id>${q.cursor ?? ""} ORDER BY entity_id LIMIT ${limit+1}`;
    return slice(rows.map(wire),limit,r=>r.entityId,h.at,h.r,h.cut.asOfTurnSeq);
  }
  if (!open && !await mayInspectBelongings(c.sql,h.cut,viewerActorId!,entityId,h.clock)) denied();
  if (active) {
    const wr = await write(c,{ ...q,expectedHeadSeq:q.expectedHeadSeq ?? h.n });
    return inspectBelongings(c.sql,{ ...wr,entityId,viewerActorId:viewerActorId!,action:q.action });
  }
  const result = await inspectBelongings(c.sql,{ ...ref(c),entityId,asOfStateSeq:h.at,realityId:h.r,
    viewerActorId,viewerLens:lens,cursor:q.cursor,limit:q.limit });
  return { ...result,entityId,viewerLens:lens,viewerActorId };
}
