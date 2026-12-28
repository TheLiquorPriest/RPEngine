// API §§4–5, 13. Physical graph, scene-first cast, memories and personal desks.
import { initialSeat, mindWrites, selfFields } from "./mind";
import { graphWrites } from "./graph";
import { briefSlots } from "../../blueprints/sdk/schema";
import { declarationsAt, type MountedDeclarations } from "../../blueprints/sdk/store";
import { bindHostSlotViewSpecs, pinnedScope } from "../../blueprints";
import { arr, lit, bool, int, num, map, obj, oneOf, opt, str, union, unknown, type Static } from "@earendil-works/pi-schema";
import { characterGenderSchema, entityKindSchema, entityStandingSchema, physicalParentEdgeSchema, poseSchema } from "../../kernel/types";
import { bindMediaAsset } from "../../kernel/media";
import { relationsAt } from "../../kernel/entities/relations";
import { blueprintRows } from "../../kernel/cow/projections";
import { upsertEntity } from "../../kernel/entities";
import { advance, mutate } from "../../kernel/cow/write";
import { atomic, effective, hydrateEntity, lineage, readCharacterGender, readCut, readState, visibleTurn, type EntityState } from "../../kernel/cow/read";
import { transitCrossReality } from "../../kernel/realities";
import { getPlaceFloorPlan, savePlaceFloorPlan, setEntityPose } from "../../kernel/spatial";
import { belongings, transferPhysicalEntity } from "../../kernel/conservation";
import { beliefSubjectKindSchema, beliefStanceSchema, playerPersonaFields, playerPersonaSchema,
  cognitiveProvenanceSchema, memoryRetentionSchema, normalizeSeatTier, seatTierSchema, understudyModeSchema } from "../../kernel/types";
import { consolidateSensoryInbox, readFourLensMindSheet, inspectEpistemicDivergence } from "../../minds/membrane";
import { resolveCastObjection, resolveGrowthProposal } from "../../minds/growth";
import { listPrivateDeskDocs, readPrivateDeskDoc, writePrivateDeskDoc, deletePrivateDeskDoc } from "../../minds/desk";
import { promoteEnsembleToPrincipal } from "../../minds/ensemble";
import { selfRow, listTier1Slots, upsertTier1Slot, upsertSeatConfig, getSeatConfig, storedSeat,
  listCastBeliefs, previewEpisodeStrike, strikeEpisode, strikeChoices, upsertCastBelief, claimModeSchema, recordTier2Memory, memories, memoryColumns, livedMemory } from "../../minds/tiers";
import { lineage as seatLineage, recordChanges, seatRow, transition } from "../../minds/tiers/access";
import { storedBeats } from "../../pipeline/phase-a/store";
import { assertGrowthAuthority, roster } from "../../pipeline/company/workflows";
import { sharedBeliefs } from "./shared-beliefs";
import { contributions } from "./belongings";
import { recordPicker, perceivedRecord, recordAudience } from "./records";
import { knownName, knownPortals, liveOccupancy, observedRows, perceptible, playContext, sensoryField, visibleEntities } from "./perception";
import { allowed, viewer as wikiViewer, lineage as wikiLineage } from "../../wiki/search/scope";
import { names as wikiNames, revisions, visibleDoc } from "../../wiki/compiler/articles";
import { scope } from "../server/template";
import { pov } from "../server/blueprint";
import { ref, write, change, branch, conflict, denied, head, id, invalid, key, label, missing, one, page, revision, route, seq,
  shortId, slice, wire, type Context, type Head, type Route } from "../server/wire";
import { ask, interaction, inventory, conservation, createEntity, createPlace, entity, entitySummary, list, patchEntity, save } from "../server/entities";

const entities = branch + "/entities", item = entities + "/:entityId", places = branch + "/places", place = places + "/:placeId";
const cast = branch + "/cast", actor = cast + "/:actorId", desk = actor + "/desk/*";
const shapes = arr(map(unknown()));
const xy = obj({ x:num(),y:num() });
const floor = obj({ ...revision, geometryMode:opt(oneOf(["metric_grid","hex_grid","node_route_map"])), scaleMeters: oneOf([0.74,1,1.5,3]), rooms: shapes, walls:arr(obj({ from:xy,to:xy })), fixtures: shapes,
  anchorZones:arr(obj({ name:label,posM:obj({ x:num(),y:num(),z:num() }),portalId:opt(id) })) });
const focus = obj({ realityId: opt(id), asOfStateSeq: opt(seq), focusActorId: opt(id), focusTurnSeq: opt(seq), focusBeatIndex: opt(seq) });
const cutFields = { asOfStateSeq:page.asOfStateSeq,asOfTurnSeq:page.asOfTurnSeq,realityId:page.realityId };
const mindAsk = obj({ ...page, q:opt(str({maxLength:512})), knowledgeCursor:page.cursor,sharedWikiCursor:page.cursor, blindScope: opt(oneOf(["in_scene","all_tracked"])) });

// GET query values arrive as strings. Resolve the latest seat (including
// tombstones) before testing trust, and apply the cursor to eligible actors.
const castAsk=obj({...page,kind:opt(entityKindSchema),standing:opt(entityStandingSchema),q:opt(label),placeId:opt(id),
  includeRetired:opt(union([bool(),oneOf(["true","false"])])),
  trustedOnly:opt(union([bool(),oneOf(["true","false"])]))});
// Resolve scene membership before seeking. The owner picker also includes
// people in other realities, but only this reality can supply a scene mate.
export async function castRoster(c:Context,h:Head,world=false) {
  const {sql}=c,open=c.viewer.veilPolicy==="open",seat=c.viewer.seatId ?? "";
  if (world && (!open || seat || c.viewer.principalKind!=="owner")) denied();
  const focus=await pov(c,h.cut) ?? (open ? h.cut.sceneFocalizerActorId : null);
  const {predicate}=await liveOccupancy(c,h);
  const people=world ? sql`select e.*,e.canonical_name display_name from (${effective(sql,h.cut,true)}) e
    where not e.deleted and e.kind='person'` : visibleEntities(c,h,undefined,"person");
  return {cte:sql`${seatLineage(sql,{...ref(c),asOfStateSeq:h.at})}, people as not materialized (${people}),
    focus as materialized (
      select coalesce((select place_id from people where entity_id=${focus ?? ""} and reality_id=${h.r}
        and state_json->>'presence' is distinct from 'away' limit 1),${open ? sql`
        (select z.place_id from (${visibleTurn(sql,h.cut)}) t join rpe_v5.rpe_chronicle_beat z using(branch_id,turn_seq)
          where z.world_id=${c.w} and z.take_id=t.active_take_id and z.reality_id=${h.r}
            and z.place_id is not null order by z.beat_index desc limit 1),
        (select place_id from people where reality_id=${h.r} and state_json->>'presence' in ('present','on_stage')
          and place_id is not null order by state_seq desc,entity_id limit 1)`:sql`null::text`}) here
    ), roster as (
      select k.*,s.cast_line_trusted,coalesce(s.seat_tier,'extra') seat_tier,
        coalesce(nullif(trim(s.speaker_color_oklch),''),k.state_json->>'speakerColor') speaker_color,
        (${predicate}) observable, (k.standing in ('retired','archived') or k.entity_id ~ '_ret$'
          or coalesce(k.state_json#>>'{attributes,retired}','false')='true'
          or coalesce(k.state_json#>>'{attributes,archived}','false')='true') retired,
        k.reality_id=${h.r} and k.state_json->>'presence' is distinct from 'away' and
          case when here is null then coalesce(k.state_json->>'presence' in ('present','on_stage'),false)
            else k.place_id is not distinct from here end co_present
        ${open ? sql`,s.working_slots,s.lived_elapsed_ms,s.ensemble_group_id,s.understudy_mode` : sql``}
      from people k cross join focus left join lateral (${seatRow(sql,sql`k.entity_id`)}) s on true
    ), ranked as (
      select *,coalesce(observable and not retired and co_present,false) in_current_scene,
        case seat_tier when 'principal' then 0 when 'supporting' then 1 when 'extra' then 2 else 3 end tier_order
      from roster)`};
}
async function castPage(c:Context,{trustedOnly,includeRetired,...q}:Static<typeof castAsk>) {
  const {sql}=c,limit=q.limit ?? 50,h=await head(c,q);
  c=await playContext(c,h);
  const open=c.viewer.veilPolicy==="open",seat=c.viewer.seatId ?? "";
  const {cte}=await castRoster(c,h);
  const pattern=q.q && "%"+q.q.replace(/[\\%_]/g,ch=>"\\"+ch)+"%";
  const rows=await sql`WITH ${cte}, eligible AS (
    SELECT k.entity_id,k.display_name AS canonical_name,k.human_handle,k.kind,k.standing,k.reality_id,
      coalesce(k.literary_turn_seq,0) AS turn_seq,CASE WHEN ${open} OR k.entity_id=${seat} OR k.in_current_scene THEN k.place_id END place_id,
      k.in_current_scene,k.tier_order,k.speaker_color,k.seat_tier,k.cast_line_trusted,k.state_json->>'gender' gender,k.state_json->'pronouns' legacy_pronouns
      ${open ? sql`,k.lived_elapsed_ms,k.ensemble_group_id,k.understudy_mode,k.state_seq,k.receipt_id,k.literary_turn_seq,k.state_json-'legacyV4'-'pronouns'#-'{attributes,legacyV4}' state_json,
        (select w->>'text' from jsonb_array_elements(k.working_slots) w
          where w->>'kind' in ('active_want','active_plan','acute_fear','material_pressure') and trim(w->>'text')<>''
          order by (w->>'updatedAtTurnSeq')::bigint desc nulls last limit 1) active_stakes_badge` : sql``}
    FROM ranked k WHERE true
      ${q.standing==="retired" || includeRetired===true || includeRetired==="true" ? sql`` : sql`AND NOT k.retired`}
      ${q.cursor ? sql`AND (not k.in_current_scene,k.tier_order,lower(k.display_name),k.entity_id)>
        (SELECT not r.in_current_scene,r.tier_order,lower(r.display_name),r.entity_id FROM ranked r WHERE r.entity_id=${q.cursor} LIMIT 1)`:sql``}
      ${trustedOnly===true || trustedOnly==="true" ? sql`AND k.cast_line_trusted AND k.seat_tier IN ('principal','supporting')` : sql``}
      ${q.standing ? sql`AND k.standing=${q.standing}` : sql``}
      ${q.placeId ? sql`AND k.place_id=${q.placeId} AND k.observable` : sql``}
      ${pattern ? sql`AND (k.display_name ILIKE ${pattern} OR k.human_handle ILIKE ${pattern})` : sql``}
    ORDER BY k.in_current_scene DESC,k.tier_order,lower(k.display_name),k.entity_id LIMIT ${limit+1})
    SELECT e.*,place.display_name place_name ${open ? sql`,
      (SELECT count(*)::int FROM lineage l JOIN rpe_v5.rpe_growth_proposal g
        ON g.world_id=l.wid AND g.branch_id=l.bid AND g.state_seq<=l.cap
        ${transition(sql,"growth",sql`g.proposal_id`,sql`g.actor_id`)}
        WHERE g.actor_id=e.entity_id AND coalesce(revision.state->>'status',g.status)='pending') pending_growth_count,
      (SELECT count(*)::int FROM lineage l JOIN rpe_v5.rpe_cast_objection o
        ON o.world_id=l.wid AND o.branch_id=l.bid AND o.state_seq<=l.cap
        ${transition(sql,"objection",sql`o.objection_id`,sql`o.actor_id`)}
        WHERE o.actor_id=e.entity_id AND coalesce(revision.state->>'disposition',o.disposition)='pending') pending_objection_count` : sql``}
    FROM eligible e LEFT JOIN (${visibleEntities(c,h,undefined,"place")}) place ON place.entity_id=e.place_id
    ORDER BY e.in_current_scene DESC,e.tier_order,lower(e.canonical_name),e.entity_id LIMIT ${limit+1}`;
  return slice(rows.map(({state_json,tier_order,place_name,active_stakes_badge,...r})=>({
    ...state_json,...entitySummary(r),entityId:r.entity_id,castLineTrusted:Boolean(r.cast_line_trusted),
    ...(open && {livedElapsedMs:Number(r.lived_elapsed_ms ?? 0)}),
    ...(place_name && {placeName:place_name}),...(active_stakes_badge && {activeStakesBadge:active_stakes_badge})
  })),limit,p=>p.entityId,h.at,h.r,h.cut.asOfTurnSeq);
}

const poseOf = (e:EntityState) => e.physicalParent?.mode === "at_place" ? e.physicalParent.pose : undefined;

async function focusBeat(c: Context, turnSeq: number, beatIndex: number,h:Head) {
  const { sql,w,params } = c,{cut}=h;
  // Select the turn first. A missing beat on a newer take must never fall
  // through to a different version of that turn on an ancestor.
  const turn = visibleTurn(sql,cut,turnSeq);
  const beats = storedBeats(sql,{ worldId:w,branchId:sql`t.branch_id` },turnSeq,sql`t.active_take_id`);
  return one(await sql`select coalesce(a.speaker_spans->0->>'speakerEntityId',t.seat) actor,
      t.state_seq::float8 as state_seq,a.reality_id
    from (${turn}) t cross join lateral (${beats}) a
    where a.beat_index=${beatIndex} and a.place_id=${params.placeId}
      and ${allowed(sql,sql`a.membrane_acl`,wikiViewer(scope(c,h)))} limit 1`);
}

export async function envelope(c: Context, q: Static<typeof focus>) {
  const {sql,params}=c,origin=params.placeId;
  if (q.focusActorId ? q.focusTurnSeq != null || q.focusBeatIndex != null : q.focusTurnSeq == null || q.focusBeatIndex == null) invalid();
  const base=await head(c,q);
  c=await playContext(c,base);
  const open=c.viewer.veilPolicy==="open",me=c.viewer.seatId;
  if (!open && (!me || q.focusActorId && q.focusActorId!==me)) denied();
  const beat=q.focusTurnSeq==null ? undefined : await focusBeat(c,q.focusTurnSeq,q.focusBeatIndex!,base);
  const h=beat ? await head(c,{...q,asOfStateSeq:beat.state_seq}) : base;
  if (beat && beat.reality_id !== h.r) missing();
  await knownPlace(c,h,origin);
  const actorId = (open ? q.focusActorId ?? beat?.actor : me) ?? missing();
  const actor=one(await sql`select state_json from (${visibleEntities(c,h,actorId)}) e where kind='person'
    ${open ? sql`` : sql`and state_json->>'presence' is distinct from 'away'`} limit 1`).state_json;
  const source=poseOf(actor);
  if (source?.placeId !== origin || source.realityId!==h.r) invalid("Select someone in this place.");
  const field=await sensoryField(c,h,source),{routes,solve,partial}=field;
  const listeners = await sql`select entity_id,physical_parent->'pose' pose from (${visibleEntities(c,h)}) k
    where kind='person' and state_json->>'presence' is distinct from 'away' and entity_id<>${actorId}
      and physical_parent#>>'{pose,placeId}'=any(${routes.map(p=>p.placeId)}::text[])
      ${open ? sql`` : sql`and ${observedRows(c,h,field)}`} order by entity_id limit 201`;
  const zones = new Map<string, ReturnType<typeof solve> & { realityId:string; placeId:string; hops:number; actorId?:string }>();
  for (const {realityId,placeId,hops,portals} of routes) {
    const present = listeners.slice(0,200).filter(p => p.pose.realityId === realityId && p.pose.placeId === placeId);
    const points = present.length ? present : [{ entity_id:undefined,pose:{ realityId,placeId,...source.anchorZone && { anchorZone:source.anchorZone } } }];
    for (const p of points) {
      const id = JSON.stringify([realityId,placeId,p.entity_id]);
      const reading = solve(p.pose,portals), old = zones.get(id);
      if (!open && !perceptible(reading)) continue;
      if (old && (old.effectiveDb ?? -Infinity) >= (reading.effectiveDb ?? -Infinity)) {
        old.visible ||= reading.visible;
      } else zones.set(id,{ ...reading,realityId,placeId,hops,actorId:p.entity_id,visible:reading.visible || !!old?.visible });
    }
  }
  return { ...clocks(h),focus:q,zones:[...zones.values()],partial:partial || listeners.length>200 };
}

async function mind(c: Context, q: Static<typeof mindAsk>) {
  const actorId=c.params.actorId;
  if (c.viewer.principalKind==="seat_player" && ![actorId,"character:"+actorId].includes(c.viewer.seatId ?? "")) denied();
  const h=await head(c,q);
  c=await playContext(c,h);
  const {sql,b,viewer}=c,s=scope(c,h);
  if (viewer.veilPolicy!=="open" && actorId!==viewer.seatId) {
    if (viewer.principalKind!=="owner") denied();
    const {predicate:live}=await liveOccupancy(c,h);
    const actor=one(await sql`select display_name,place_id,physical_parent->'pose' pose,${live} as perceptible
      from (${visibleEntities(c,h,actorId)}) k where kind='person' limit 1`);
    const identity={actorId,displayName:actor.display_name,...clocks(h)};
    const location={realityId:h.r,displayName:actor.display_name};
    if (!actor.perceptible) return {...identity,inTheWorld:{...location,carriedItems:[],inventory:[],nextCursor:null}};
    const [places,carried]=await Promise.all([
      namesOf(c,h,actor.place_id ? [actor.place_id] : []),
      sql`select entity_id,display_name name,kind,parent_mode as mode from (${visibleEntities(c,h)}) i
        where parent_entity_id=${actorId} and entity_id>${q.cursor ?? ""} and kind in ('item','container')
        order by entity_id limit ${(q.limit ?? 50)+1}`,
    ]);
    const placeId=places.has(actor.place_id) ? actor.place_id : undefined;
    const inventory=slice(carried.map(wire),q.limit ?? 50,r=>r.entityId,h.at,h.r,h.cut.asOfTurnSeq);
    return {...identity,inTheWorld:{...location,placeId,pose:placeId ? actor.pose : undefined,
        locationBreadcrumb:placeId ? [{entityId:placeId,name:places.get(placeId)}] : [],
        carriedItems:inventory.items,inventory:inventory.items,nextCursor:inventory.nextCursor}};
  }
  const person = await entity(c,h,actorId,"person"), open = viewer.veilPolicy === "open";
  if (q.cursor != null && (!/^\d+\/[0-9a-f-]{36}$/.test(q.cursor) || !Number.isSafeInteger(Number(q.cursor.split("/")[0])))) invalid();
  const self = (await selfRow(sql,{ ...ref(c),actorId,asOfStateSeq:h.at }))?.payloadJsonb;
  if (!self) missing();
  const [sheet,shared]=await Promise.all([readFourLensMindSheet(sql,{ ...q, worldId:c.w,branchId:b,realityId:h.r,asOfStateSeq:h.at,actorId,
    callerPrincipal:s.principal,veilState:viewer.veilPolicy }),sharedBeliefs(c,h,q)]);
  const { pendingGrowthProposals, ...now } = sheet.rightNow;
  const { blindTo, ...knowledge } = sheet.whatTheyKnow;
  const { pendingSensoryCount, ...timeline } = sheet.whatTheyRemember;
  return {
    actorId, gender:person.gender, asOfStateSeq:h.at,asOfTurnSeq:h.cut.asOfTurnSeq,realityId:h.r, rightNow:{ ...now, tier3:self && { ...JSON.parse(now.tier3Summary), ...(open ? self : { ideal:self.ideal }) }, slots:now.tier1Slots, competence:now.competenceEnvelope,
      ...(open && { growth:pendingGrowthProposals, pendingGrowthProposals }) },
    whatTheyRemember:{ ...timeline,asOfStateSeq:h.at,pendingCount:pendingSensoryCount,pendingSensoryCount },
    whatTheyKnow:{ ...knowledge,...shared,...(open && { blindTo }),facts:timeline.items.map(m => ({ memoryId:m.memoryId,
      text:m.subjectiveText,basis:m.provenance.fidelityState === "warped" ? "warped" : m.provenance.epistemicChain.mode })) },
    inTheWorld:{ ...sheet.inTheWorld, pose:poseOf(person), inventory:sheet.inTheWorld.carriedItems,
      ...(open && { location:await conservation(c,h,actorId) }) },
  };
}

function access(c: Context) {
  return { ...ref(c),actorId:c.params.actorId,callerPrincipal:{ ...c.viewer,branchId:c.b },veilState:c.viewer.veilPolicy };
}
function author(c: Context) {
  return { ...ref(c),actorId:c.params.actorId,callerRole:"Author" as const,explicitShowrunnerEdit:true };
}
async function writeDesk(c: Context, q: { contentMd?: string; expectedHeadSeq?: number; realityId?:string }) {
  await entity(c,await head(c,q),c.params.actorId,"person");
  return await change(c,q,async (tx,turnSeq)=>{
    const args = { ...access(c),turnSeq,literaryTurnSeq:null,docPath:c.params.docPath };
    if (q.contentMd != null) return await writePrivateDeskDoc(tx,{ ...args,contentMd:q.contentMd });
    if (!await deletePrivateDeskDoc(tx,args)) missing();
    return { docPath:args.docPath,deleted:true };
  });
}
const settings=obj({ ...revision,...selfFields,speakerColorOklch:opt(label),playerPersona:opt(playerPersonaSchema),seatTier:opt(union([seatTierSchema,lit("ensemble_member")])),
  livedElapsedMs:opt(int({minimum:0})),ensembleGroupId:opt(union([id,lit(null)])),speakerColor:opt(label),
  spiritHardHaltTriggers:opt(arr(oneOf(["irreversible_financial","violence","oath_or_contract","secret_disclosure","relational_rupture"]),{uniqueItems:true})),
  understudyMode:opt(understudyModeSchema),castLineTrusted:opt(bool()),ideal:opt(str()),voiceFingerprint:opt(str()),
  portraitMediaSha256:opt(str({ pattern:"^[a-f0-9]{64}$" })),expressionMedia:opt(map(str({ pattern:"^[a-f0-9]{64}$" }))) });
async function configure(c:Context,q:Static<typeof settings>) {
  if (q.speakerColor && q.speakerColorOklch && q.speakerColor !== q.speakerColorOklch) invalid();
  const speakerColor = q.speakerColorOklch ?? q.speakerColor;
  const request=await write(c,q),h=await head(c,q),actorId=c.params.actorId;
  const person=await readState(c.sql,h.cut,actorId);
  if (person?.kind!=="person") missing();
  const media=Object.entries(q.expressionMedia ?? {}).map(([expressionTag,mediaSha256])=>({ expressionTag,mediaSha256 }));
  if (q.portraitMediaSha256) media.push({ expressionTag:"",mediaSha256:q.portraitMediaSha256 });
  return await c.sql.begin(async tx=>{
    // A table player's competence belongs to that player, just like an
    // accepted growth proposal. A direct settings edit also needs this check.
    if (q.competenceEnvelope) {
      const [grant]=await tx`select 1 from rpe_v5.rpe_seat_grant where world_id=${c.w}
        and branch_id=any(${[c.b,shortId(c.b)]}::text[]) and revoked_at is null
        and regexp_replace(seat_id,'^(character|ensemble|understudy|player):','')=${actorId}
        and (expires_at is null or expires_at>${Date.now()}) limit 1 for share`;
      if (grant) assertGrowthAuthority(one(await roster(tx,ref(c),[],[actorId],h.at)),
        c.viewer.principalKind,c.viewer.seatId,true);
    }
    let headSeq=request.expectedHeadSeq;
    if (speakerColor!=null)
      headSeq=(await upsertEntity(tx,{ ...request,entity:{ ...person,speakerColor } })).headSeq;
    const bindings:string[]=[];
    for (const { expressionTag,mediaSha256 } of media) {
      const bound=await bindMediaAsset(tx,{ ...request,expectedHeadSeq:headSeq,binding:{ mediaSha256,targetId:actorId,
        targetKind:expressionTag ? "entity_expression" : "entity_portrait",expressionTag:expressionTag || undefined,
        membraneVisibility:{ allowSeatIds:[actorId] } } });
      headSeq=bound.headSeq;
      bindings.push(bound.bindingId);
    }
    if (headSeq===request.expectedHeadSeq) headSeq=(await advance(tx,request)).headSeq;
    const prior=await storedSeat(tx,author(c));
    const old=prior ?? initialSeat(person);
    const {standingGraph,...pillars}=q.geologicalSelf ?? {};
    const graph=standingGraph && Object.fromEntries(Object.entries(standingGraph).map(([targetEntityId,v])=>{
      if (v.targetEntityId && v.targetEntityId!==targetEntityId) invalid();
      return [targetEntityId,{...v,targetEntityId,updatedAtStateSeq:headSeq}];
    }));
    const next=await upsertSeatConfig(tx,{ ...access(c),...author(c),realityId:request.realityId,literaryTurnSeq:null,
      livedElapsedMs:q.livedElapsedMs,seatTier:normalizeSeatTier(q.seatTier ?? old.seatTier),competenceEnvelope:q.competenceEnvelope ?
        {domains:{},hardLimitations:[],backgroundLensIds:[],authorityGrants:[],...old.competenceEnvelope,...q.competenceEnvelope,entityId:actorId} :
        old.competenceEnvelope,ensembleGroupId:q.ensembleGroupId,understudyMode:q.understudyMode,castLineTrusted:q.castLineTrusted,
      spiritHardHaltTriggers:q.spiritHardHaltTriggers,
      playerPersona:q.playerPersona,speakerColorOklch:speakerColor ?? old.speakerColorOklch,
      ...((!prior || q.geologicalSelf || q.ideal !== undefined || q.voiceFingerprint !== undefined) && {
        geologicalSelf:{ ...old.geologicalSelf,...pillars,...graph && {standingGraph:graph},ideal:q.ideal ?? pillars.ideal ?? old.geologicalSelf.ideal,
          voiceFingerprint:q.voiceFingerprint ?? pillars.voiceFingerprint ?? old.geologicalSelf.voiceFingerprint }
      }) });
    return { ...next.geologicalSelf,...next,branchId:shortId(c.b),speakerColor:next.speakerColorOklch ?? person.speakerColor,headSeq,bindings };
  });
}

const claimFields = { ...revision,subjectKind:beliefSubjectKindSchema,subjectId:id,claimFacet:opt(id),
  rootClaimId:opt(id),
  claimMd:str({ minLength:1 }),stance:opt(beliefStanceSchema),confidenceBps:opt(int({ minimum:0,maximum:10000 })),
  supportingEpisodeIds:opt(arr(id)),derivedFromBeliefRevIds:opt(arr(id)),warpedFromBeliefRevId:opt(id),
  contradictsRefs:opt(arr(id)),divergenceNote:opt(str()) };
const createClaim = obj({ ...claimFields,epistemicMode:opt(claimModeSchema) });
const editClaim = obj({ ...claimFields,epistemicMode:opt(oneOf(["authored_stance"])) });
const strike = obj({ ...revision,beliefChoices:opt(map(oneOf(strikeChoices))),
  cascadeEpisodeIds:opt(arr(id)),removeNoteIds:opt(arr(str())) });
const persona = obj({ ...revision,...playerPersonaFields,gender:opt(characterGenderSchema) });
const seatRead = obj(cutFields);

async function saveClaim(c: Context,q: Static<typeof createClaim>) {
  return change(c,q,async (tx,stateSeq,realityId)=>{
    if (!await storedSeat(tx,access(c))) missing();
    const result = await upsertCastBelief(tx,{ ...access(c),...author(c),...q,realityId,stateSeq,
      literaryTurnSeq:null,epistemicMode:q.epistemicMode ?? "authored_stance" });
    return { ...result,branchId:shortId(c.b) };
  });
}

async function readSeat(c: Context,q: Static<typeof seatRead>) {
  const h = await head(c,q);
  const seat = await getSeatConfig(c.sql,{ ...access(c),asOfStateSeq:h.at,realityId:h.r }) ?? missing();
  return { ...seat,branchId:shortId(c.b),asOfStateSeq:h.at,asOfTurnSeq:h.cut.asOfTurnSeq,realityId:h.r };
}

async function moved(c: Context, result: { headSeq:number;realityId:string;receiptId:string }) {
  return { ...await entity(c,await head(c,{ realityId:result.realityId,asOfStateSeq:result.headSeq }),c.params.entityId),...result };
}

// API §4. Search only the name the caller may see. Filtering an alias after
// applying the page limit leaks the canonical name through counts and cursors.
const picker = obj({ ...page, cursor:opt(str({maxLength:8192})), blueprintTable:opt(label), q:opt(str({maxLength:512})), kinds:opt(str({maxLength:160})) });
const kinds = ["person","place","item","container","vehicle","collective","parcel","phenomenon"];
async function pick(c:Context,q:Static<typeof picker>) {
  let pinned;
  try { pinned=q.blueprintTable ? pinnedScope({...ref(c),...q}) : q; }
  catch { invalid("Check the record page."); }
  const {sql}=c,h=await head(c,pinned);
  const limit=q.limit ?? 25;
  c=await playContext(c,h);
  if (q.blueprintTable) return recordPicker(c,h,q.blueprintTable,q);
  const requested=q.kinds?.split(",").map(k=>k.trim());
  if (requested?.some(k=>!kinds.includes(k))) invalid("Choose a supported kind.");
  const rows=await sql`select entity_id,kind,display_name,initcap(kind) subtitle,state_json->>'gender' gender,state_json->'pronouns' legacy_pronouns from (${visibleEntities(c,h)}) names
    where entity_id>${q.cursor ?? ""} ${requested ? sql`and kind=any(${requested}::text[])` : sql``}
    ${q.q ? sql`and strpos(lower(display_name),lower(${q.q.trim()}))>0` : sql``}
    order by entity_id limit ${limit+1}`;
  return slice(rows.map(entitySummary),limit,row=>row.entityId,h.at,h.r,h.cut.asOfTurnSeq);
}

function inspectorTarget(mounts:MountedDeclarations[],kind:string) {
  const match=mounts.flatMap(({blueprintId,v54})=>v54?.studioBindings?.entityInspectorTargets
    ?.filter(target=>target.entityKind===kind).map(target=>({blueprintId,...target})) ?? [])
    .sort((a,b)=>(b.priority ?? 0)-(a.priority ?? 0))[0];
  if (!match) return;
  const {blueprintId,workspaceAppId,targetSpecId,label}=match;
  return {blueprintId,workspaceAppId,targetSpecId,label};
}
async function inspector(c:Context,q:Static<typeof seatRead>) {
  const {sql}=c,h=await head(c,q),entityId=c.params.entityId;
  c=await playContext(c,h);
  const open=c.viewer.veilPolicy==="open", seat=c.viewer.seatId;
  const row=one(await sql`select * from (${visibleEntities(c,h,entityId)}) names limit 1`);
  const scopeAt={...ref(c),entityId,realityId:h.r,asOfStateSeq:h.at};
  const facets=(hostSlot:"cast.dossier.tab"|"wiki.entity.infobox")=>bindHostSlotViewSpecs(sql,{
    ...scopeAt,hostSlot,viewerMembrane:{veilState:c.viewer.veilPolicy,povEntityId:seat,
      visibleEntityIds:[entityId],audiences:open ? ["gm_steward","author_horizon","pov_actor"] : ["pov_actor"]},
  });
  const [relations,cast,wiki,beliefs,mounts]=await Promise.all([
    relationsAt(sql,h.cut,{rootEntityIds:[entityId],clockMs:h.clock,publicOnly:!open,
      types:["legal_owner","presumed_owner","home_place","borrowed_from","holds_office_in"]}),
    facets("cast.dossier.tab"),facets("wiki.entity.infobox"),
    seat ? listCastBeliefs(sql,{...access(c),...scopeAt,actorId:seat,subjectId:entityId,limit:8}) : undefined,
    declarationsAt(sql,h.cut),
  ]);
  const ids=relations.map(r=>r.fromEntityId===entityId ? r.toEntityId : r.fromEntityId);
  if (row.place_id && (open || entityId===seat)) ids.push(row.place_id);
  const names=await namesOf(c,h,ids);
  const edges=relations.flatMap(r=>{
    const id=r.fromEntityId===entityId ? r.toEntityId : r.fromEntityId;
    return names.has(id) ? [{type:r.type,entityId:id,displayName:names.get(id),
      ...(r.type==="holds_office_in" && {officeTitle:r.attributes.officeTitle,authorityGrants:r.attributes.authorityGrants})}] : [];
  });
  return {entityId,displayName:row.display_name,kind:row.kind,...row.kind==="person" && {gender:hydrateEntity(row.state_json).gender},...clocks(h),inspectorTarget:inspectorTarget(mounts,row.kind),
    location:names.has(row.place_id) ? {entityId:row.place_id,displayName:names.get(row.place_id)} : null,
    ownership:edges.filter(e=>e.type!=="holds_office_in"),roles:edges.filter(e=>e.type==="holds_office_in"),
    perceivedStance:beliefs?.items.filter(b=>b.claimFacet!=="custody").map(b=>({claimFacet:b.claimFacet,stance:b.stance,claimMd:b.claimMd})),
    facets:{"cast.dossier.tab":cast,"wiki.entity.infobox":wiki}};
}
export async function namesOf(c:Context,h:Head,ids:string[]) {
  const {sql}=c;
  const names=new Map<string,string>();
  if (ids.length) for (const x of await sql`select entity_id,display_name from (${visibleEntities(c,h)}) names
    where entity_id=any(${ids}::text[]) limit ${ids.length}`) names.set(x.entity_id,x.display_name);
  return names;
}

// CORE §3.3. Use the kernel's perceived tree, including its original
// weights, breadcrumb and check dates. Never use objective children here.
const packPage=obj({...page,viewerLens:opt(oneOf(["veil_open","veil_down"])),viewerActorId:opt(id),entityId:opt(id),outfitCursor:page.cursor,vehicleCursor:page.cursor,ownedVehiclesCursor:page.cursor});
async function belongingsView(c:Context,q:Static<typeof packPage>) {
  type Checked={entityId:string;canonicalName:string;lastCheckedTurnSeq:number;perceivedDiscrepancy?:{takenAtTurnSeq:number}};
  type Index={items:{entityId:string}[];asOfStateSeq:number;nextCursor:string|null};
  type Contents=Omit<Index,"items"> & Checked & {viewerLens:string;viewerActorId?:string;realityId:string;rollups:unknown[];items:Checked[];
    breadcrumb:{entityId:string;name:string}[];legalRelations:Awaited<ReturnType<typeof relationsAt>>};
  const {outfitCursor,vehicleCursor,ownedVehiclesCursor,...input}=q;
  const limit=Math.min(q.limit ?? 50,50),after=ownedVehiclesCursor ?? vehicleCursor;
  const result=await inventory(c,{...input,limit}) as Contents | Index;
  if (!("rollups" in result)) {
    const h=await head(c,{...q,asOfStateSeq:result.asOfStateSeq});
    const [ownedVehicles,bindings,{cells,...extension}]=await Promise.all([
      vehicles(c,h,limit,after),loadouts(c,h),contributions(c,h,result.items.map(i=>i.entityId))]);
    return {...result,nextCursor:result.nextCursor,ownedVehicles,...bindings,...extension,items:result.items.map(i=>({...i,joinedColumns:cells.get(i.entityId)}))};
  }
  const {entityId,viewerLens,legalRelations,items,breadcrumb,asOfStateSeq,realityId}=result;
  const down=viewerLens==="veil_down", seat=result.viewerActorId;
  const view:Context=down ? {...c,viewer:{...c.viewer,veilPolicy:"down",seatId:seat}} : c;
  const h=await head(view,{asOfStateSeq,realityId});
  const carried=[entityId,...items.map(i=>i.entityId),...breadcrumb.map(b=>b.entityId)];
  const names=await namesOf(view,h,[...legalRelations.flatMap(r=>[r.fromEntityId,r.toEntityId]),...down ? [] : carried]);
  if (down && seat) {
    const {sql}=c;
    // A changed name or missing row in the objective graph would reveal an unseen transfer.
    const rows=await sql`select entity_id,${knownName(view,h,seat)} as display_name
      from (${belongings(sql,h.cut,{entityId,viewerLens:"veil_down",viewerActorId:seat})}) e
      where entity_id=any(${carried}::text[]) and not deleted limit ${carried.length}`;
    for (const row of rows) names.set(row.entity_id,row.display_name);
  }
  function check(item:{lastCheckedTurnSeq:number;perceivedDiscrepancy?:{takenAtTurnSeq:number}}) {
    return !down && item.perceivedDiscrepancy ? {takenUnaware:item.perceivedDiscrepancy.takenAtTurnSeq} :
      {lastCheckedTurnSeq:item.lastCheckedTurnSeq};
  }
  const rights=legalRelations.filter(r=>!down || names.has(r.fromEntityId) && names.has(r.toEntityId));
  const [ownedVehicles,bindings,{cells,...extension}]=await Promise.all([vehicles(view,h,limit,after,entityId),
    loadouts(view,h,entityId,outfitCursor),contributions(view,h,items.map(i=>i.entityId),entityId)]);
  return {...result,nextCursor:result.nextCursor,...check(result),ownedVehicles,...bindings,...extension,canonicalName:names.get(entityId),
    breadcrumb:breadcrumb.map(b=>({...b,name:names.get(b.entityId) ?? (down ? undefined : b.name)})),
    legalRelations:rights.map(r=>({...r,displayName:names.get(r.fromEntityId===entityId ? r.toEntityId : r.fromEntityId)})),
    items:items.map(i=>({...i,...check(i),joinedColumns:cells.get(i.entityId),canonicalName:names.get(i.entityId) ?? (down ? "Stored item" : i.canonicalName)}))};
}
async function vehicles(c:Context,h:Head,limit:number,cursor?:string,owner?:string) {
  const {sql}=c;
  const rights=owner ? sql`and exists(select 1 from (
    select distinct on (relation_id) r.* from (${lineage(sql,h.cut)}) l join rpe_v5.rpe_relation_rev r using(branch_id)
    where r.world_id=${c.w} and r.reality_id=${h.r} and r.state_seq<=l.max_seq
    order by relation_id,l.ord desc,r.state_seq desc) r where not r.deleted
      and valid_from_clock_ms<=${h.clock} and (valid_until_clock_ms is null or valid_until_clock_ms>${h.clock})
      ${c.viewer.veilPolicy==="open" ? sql`` : sql`and visibility='public'`}
      and ((from_entity_id=${owner} and to_entity_id=v.entity_id
        and relation_type in ('legal_owner','presumed_owner','granted_use','leased_to'))
        or (to_entity_id=${owner} and from_entity_id=v.entity_id and relation_type in ('granted_use','leased_to'))))` : sql``;
  const rows=await sql`select entity_id,display_name from (${visibleEntities(c,h)}) v
    where kind='vehicle' and entity_id>${cursor ?? ""} ${rights} order by entity_id limit ${limit+1}`;
  return slice(rows.map(wire),limit,r=>r.entityId,h.at,h.r,h.cut.asOfTurnSeq);
}
async function loadouts(c:Context,h:Head,entityId?:string,cursor?:string) {
  const {sql}=c,open=recordAudience(c).veilState==="open";
  const [mounts,groups]=await Promise.all([declarationsAt(sql,h.cut),sql`
    select m.blueprint_id,jsonb_agg(a.action || jsonb_build_object('blueprintId',m.blueprint_id,
      'audience',v->>'audience','argKey',coalesce(a.action->>'argKey','recordId')) order by a.ord) actions
    from (${blueprintRows(sql,h.cut,"mount")}) m
    cross join lateral jsonb_array_elements(m.bundle_jsonb#>'{v54,studioBindings,conservationSlotActions}') with ordinality a(action,ord)
    join lateral jsonb_array_elements(m.bundle_jsonb->'verbs') v on v->>'name'=a.action->>'verb'
    where m.enabled and m.granularity<>'off' and (${open} or v->>'audience'='pov_actor')
    group by m.blueprint_id order by m.blueprint_id limit 201`]);
  const slotActions=groups.flatMap(g=>g.actions);
  const bindings={slotActions,vehicleInspectorTarget:inspectorTarget(mounts,"vehicle")};
  if (!entityId || !open && entityId!==c.viewer.seatId) return bindings;
  const [bp,table,...record]=(cursor ?? "").split(":");
  const sources=mounts.flatMap(({blueprintId,tables,v54})=>tables.filter(t=>(open || t.pov) &&
    (v54?.studioBindings?.conservationSlotActions?.length
      ? slotActions.some(a=>a.blueprintId===blueprintId && a.recordTableId===t.tableId) : t.tableId==="edc_loadouts"))
    .map(({tableId})=>sql`(select blueprint_id,table_id as record_table_id,record_id as id,
      coalesce(data_jsonb->>'title',data_jsonb->>'label',data_jsonb->>'name') title,status_key as selection
      from (${blueprintRows(sql,h.cut,"record",{blueprintId,componentId:tableId})}) r
      where owner_entity_id=${entityId} ${open ? sql`` : sql`and ${perceivedRecord(sql,entityId)}`}
      and (blueprint_id,table_id,record_id)>(${bp},${table ?? ""},${record.join(":")}) order by record_id limit 51)`));
  if (!sources.length) return bindings;
  const rows=await sql`select * from (${sources.reduce((a,b)=>sql`${a} union all ${b}`)}) u
    order by blueprint_id,record_table_id,id limit 51`;
  return {...bindings,outfits:slice(rows.map(wire),50,x=>[x.blueprintId,x.recordTableId,x.id].join(":"),h.at,h.r,h.cut.asOfTurnSeq)};
}

const clocks=(h:Head)=>({asOfStateSeq:h.at,asOfTurnSeq:h.cut.asOfTurnSeq,realityId:h.r});
async function knownPlace(c:Context,h:Head,id:string) {
  return one(await c.sql`select entity_id from (${visibleEntities(c,h,id)}) e where kind='place' limit 1`);
}

const atlasPage=obj({...page,q:opt(str({maxLength:512})),contentsCursor:page.cursor,occupantCursor:page.cursor,portalCursor:page.cursor,
  wayCursor:page.cursor,wikiCursor:page.cursor});
async function atlas(c:Context,q:Static<typeof ask>|Static<typeof atlasPage>) {
  const {sql}=c,h=await head(c,q),root=c.params.placeId,limit=q.limit ?? 50;
  c=await playContext(c,h);
  const open=c.viewer.veilPolicy==="open";
  const a:Static<typeof atlasPage>=q,previewLimit=Math.min(10,limit);
  const peopleLimit=root ? limit : previewLimit;
  const {predicate:live}=await liveOccupancy(c,h);
  // Keep the known DAG, but only an observed vehicle can locate a mobile
  // interior. Counts and keysets use the same observed rows as the badges.
  const rows=await sql`with recursive known as materialized (
      select * from (${visibleEntities(c,h)}) k where k.kind='place' or ${live}),
    edges as (select p.entity_id child,j.id parent from known p
      cross join lateral jsonb_array_elements_text(p.state_json#>'{place,parentPlaceIds}') j(id)
      join known a on a.entity_id=j.id and a.kind='place' where p.kind='place'
      union select p.entity_id,v.place_id from known p join known v
        on v.entity_id=p.state_json#>>'{place,mobileFrameEntityId}' and v.kind='vehicle'
        join known a on a.entity_id=v.place_id and a.kind='place' where p.kind='place'),
    tree(id) as (select entity_id from known where kind='place' ${root ? sql`and entity_id=${root}` : sql``}
      union select child from tree join edges on tree.id=edges.parent),
    page as (select p.* from tree join known p on p.entity_id=tree.id where p.entity_id>${q.cursor ?? ""}
      ${q.q ? sql`and strpos(lower(display_name),lower(${q.q}))>0` : sql``}
      ${"standing" in q && q.standing ? sql`and standing=${q.standing}` : sql``}
      ${"placeId" in q && q.placeId ? sql`and exists(select from edges where child=p.entity_id and parent=${q.placeId})` : sql``}
      order by entity_id limit ${limit+1}),
    selection as (select * from page union all select * from known where entity_id=${root ?? null} and kind='place'
      and not exists(select 1 from page where entity_id=${root ?? null}))
    select p.entity_id,p.display_name,p.standing,p.state_json#>>'{place,level}' place_type,
      case when lower(p.state_json#>>'{attributes,buildStatus}')='promised' or p.standing='provisional'
        then 'Promised' else 'Built' end build_status,${open ? sql`p.state_json,` : sql``}
      array(select parent from edges where child=p.entity_id order by parent) parents,
      (select display_name from edges join known on entity_id=parent where child=p.entity_id order by parent limit 1) parent_name,
      (select count(*)::int from known k where k.kind='person' and k.place_id=p.entity_id
        and k.state_json->>'presence' is distinct from 'away') occupant_count,
      (select coalesce(jsonb_agg(o order by o."entityId"),'[]') from (
        select k.entity_id "entityId",k.display_name "displayName",k.display_name "canonicalName",k.kind,
          k.physical_parent->'pose' pose from known k where k.kind='person' and k.place_id=p.entity_id
          and k.state_json->>'presence' is distinct from 'away'
          and k.entity_id>case when p.entity_id=${root ?? null} then ${a.occupantCursor ?? ""} else '' end
        order by k.entity_id limit ${peopleLimit+1}) o) occupants,
      (select coalesce(jsonb_agg(o order by o."entityId"),'[]') from (
        select k.entity_id "entityId",k.display_name "displayName",k.display_name "canonicalName",k.kind,
          k.physical_parent->'pose' pose from known k where k.kind in ('vehicle','item','container')
          and k.place_id=p.entity_id and k.parent_entity_id is null and k.state_json->>'presence' is distinct from 'away'
          and k.entity_id>case when p.entity_id=${root ?? null} then ${a.contentsCursor ?? ""} else '' end
        order by k.entity_id limit case when p.entity_id=${root ?? null} then ${limit+1}::int else ${previewLimit+1}::int end) o) contents,
      exists(select from page where entity_id=p.entity_id) in_page
    from selection p order by entity_id limit ${limit+2}`;
  const project=(row:typeof rows[number])=>{
    const count=row.entity_id===root ? limit : previewLimit;
    const here=row.contents.slice(0,count) as {kind:string;entityId:string}[];
    return {...row.state_json && hydrateEntity(row.state_json),kind:"place",entityId:row.entity_id,placeId:row.entity_id,
      canonicalName:row.display_name,displayName:row.display_name,standing:row.standing,placeType:row.place_type,
      parentPlaceId:row.parents[0] ?? null,parentPlaceIds:row.parents,parentName:row.parent_name,
      place:{...row.state_json?.place,level:row.place_type,parentPlaceIds:row.parents},occupantCount:row.occupant_count,
      occupants:row.occupants.slice(0,peopleLimit),
      nextOccupantCursor:row.occupants[peopleLimit] ? row.occupants[peopleLimit-1].entityId : null,
      items:here.filter(e=>e.kind!=="vehicle"),vehicles:here.filter(e=>e.kind==="vehicle"),
      nextContentsCursor:row.contents[count] ? here[count-1].entityId : null,
      buildStatus:row.build_status,realityId:h.r};
  };
  const page=slice(rows.filter(r=>r.in_page).map(project),limit,r=>r.entityId,h.at,h.r,h.cut.asOfTurnSeq);
  if (!root) return page;
  const place=project(rows.find(p=>p.entity_id===root) ?? missing());
  const s=scope(c,h),v=wikiViewer(s);
  const mounts=await declarationsAt(sql,h.cut);
  const routes=mounts.find(m=>m.tables.some(t=>t.tableId==="routes" && t.fields.includes("fromPlaceId") &&
    t.fields.includes("toPlaceId") && (open || t.pov)));
  const forecast=mounts.flatMap(m=>m.v54?.actorBriefProjectors?.flatMap(p=>p.slot===briefSlots.weather &&
    m.tables.some(t=>t.tableId===p.tableId && (open || t.pov)) ? [{blueprintId:m.blueprintId,componentId:p.tableId}] : []) ?? [])[0];
  const [portals,ways,wiki,weather,rights]=await Promise.all([
    sql`with known as (select * from (${knownPortals(c,h)}) p where ((from_reality_id=${h.r} and from_place_id=${root})
        or (to_reality_id=${h.r} and to_place_id=${root})))
      select *, (select max((permeability#>>'{visual,ambientLux}')::float8) from known) light
      from known where portal_id>${a.portalCursor ?? ""}
      order by portal_id limit ${limit+1}`,
    !routes ? [] : sql`with known as (select entity_id from (${visibleEntities(c,h)}) v where kind='place')
      select record_id,data_jsonb->>'label' label,data_jsonb->>'fromPlaceId' from_place_id,
        data_jsonb->>'toPlaceId' to_place_id,data_jsonb->>'way' way,data_jsonb->'remainingKm' remaining_km
      from (${blueprintRows(sql,h.cut,"record",{blueprintId:routes.blueprintId,componentId:"routes"})}) r
      where record_id>${a.wayCursor ?? ""} and ${root} in (data_jsonb->>'fromPlaceId',data_jsonb->>'toPlaceId')
        ${open ? sql`` : sql`and ${perceivedRecord(sql,c.viewer.seatId ?? "")}
          and data_jsonb->>'fromPlaceId' in (select entity_id from known)
          and data_jsonb->>'toPlaceId' in (select entity_id from known)`}
      order by record_id limit ${limit+1}`,
    sql`with ${wikiLineage(sql,s,v,h.at)}, docs as (select ${wikiNames(sql,v)} from (${revisions(sql,s)}) w
        where entity_id=${root} and ${visibleDoc(sql,v)}
          ${open ? sql`` : sql`and (epistemic_tier='objective_truth' or tier3_scope->>'scopeKind'='everyone')`})
      select slug,title from docs where slug>${a.wikiCursor ?? ""} order by slug limit ${limit+1}`,
    !forecast ? [] : sql`select data_jsonb->>'condition' sky,data_jsonb->'temperatureC' as "temperatureC",
        data_jsonb->'windKph' wind_kph,data_jsonb->'visibilityMeters' visibility_meters,
        data_jsonb->>'sensorySummary' sensory_summary,data_jsonb->'observedAt' observed_at
      from (${blueprintRows(sql,h.cut,"record",forecast)}) r
      where place_id=${root} ${open ? sql`` : sql`and ${perceivedRecord(sql,c.viewer.seatId ?? "")}`}
      order by state_seq desc limit 1`,
    relationsAt(sql,h.cut,{rootEntityIds:[root],types:["legal_owner","presumed_owner"],publicOnly:!open,clockMs:h.clock}),
  ]);
  const owners=await namesOf(c,h,rights.flatMap(r=>[r.fromEntityId,r.toEntityId]));
  return {...place,...clocks(h),subtree:page.items,nextCursor:page.nextCursor,
    portals:portals.slice(0,limit).map(({light,...p})=>wire(p)),nextPortalCursor:portals[limit] ? portals[limit-1].portal_id : null,
    ways:ways.slice(0,limit).map(wire),nextWayCursor:ways[limit] ? ways[limit-1].record_id : null,
    linkedWiki:wiki.slice(0,limit),nextWikiCursor:wiki[limit] ? wiki[limit-1].slug : null,
    weather:weather[0] && wire(weather[0]),light:portals[0]?.light ?? null,
    ownership:rights.flatMap(r=>{
      const entityId=r.fromEntityId===root ? r.toEntityId : r.fromEntityId;
      return owners.has(entityId) ? [{entityId,type:r.type,displayName:owners.get(entityId)}] : [];
    })};
}

export const graph: Route[] = [
  route("GET",entities+"/picker","play",picker,pick,"main"),
  route("GET",item+"/quick-inspector","play",seatRead,inspector,"main"),
  route("GET",entities,"play",ask,list),
  route("POST",entities,"owner",createEntity,save),
  route("PATCH",item,"owner",patchEntity,save),
  route("GET",branch+"/belongings","play",packPage,belongingsView,"main"),
  route("GET",item+"/belongings","play",packPage,belongingsView,"main"),
  route("POST",item+"/belongings","play",interaction,inventory),
  route("GET",item+"/conservation","owner",obj(page),async (c,q) => conservation(c,await head(c,q),c.params.entityId)),
  route("POST",item+"/transfer","owner",union([obj({ ...revision,physicalParent:physicalParentEdgeSchema,portalId:opt(id) }),
    obj({ ...revision,portalId:id }),physicalParentEdgeSchema]),async (c,input)=>{
    const q = "mode" in input ? { physicalParent:input } : input;
    const wr = { ...await write(c,q),entityId:c.params.entityId };
    if (!("physicalParent" in q)) return await transitCrossReality(c.sql,{ ...wr,portalId:q.portalId });
    return await moved(c,await transferPhysicalEntity(c.sql,{ ...wr,...q }));
  }),
  route("PUT",item+"/pose","owner",union([obj({ ...revision,pose:poseSchema,portalId:opt(id) }),poseSchema]),async (c,input)=>{
    const q = "pose" in input ? input : { realityId:input.realityId,pose:input };
    return await moved(c,await setEntityPose(c.sql,{ ...q,...await write(c,q),entityId:c.params.entityId }));
  }),
  route("GET",places,"play",ask,atlas),
  route("GET",place,"play",atlasPage,atlas),
  route("POST",places,"owner",createPlace,(c,q)=>save(c,q,"place")),
  route("PATCH",place,"owner",patchEntity,(c,q)=>save(c,q,"place")),
  route("GET",place+"/floor-plan","play",seatRead,async(c,q)=>{
    const h=await head(c,q),placeId=c.params.placeId,{sql}=c;
    c=await playContext(c,h);
    await knownPlace(c,h,placeId);
    const plan=await getPlaceFloorPlan(sql,{...ref(c),placeId,realityId:h.r,asOfStateSeq:h.at}) ?? missing();
    const ids=plan.anchorZones.flatMap(z=>z.portalId ? [z.portalId] : []);
    const portals=ids.length ? (await sql`select * from (${knownPortals(c,h)}) p where portal_id=any(${ids}::text[])
      and (from_place_id=${placeId} or to_place_id=${placeId}) order by portal_id limit ${ids.length}`).map(wire) : [];
    if (c.viewer.veilPolicy==="open") return {...plan,...clocks(h),portals};
    const refs=[...plan.rooms,...plan.fixtures].flatMap(r=>[r.entityId,r.placeId,r.roomId]).filter((v):v is string=>typeof v==="string");
    const known=await namesOf(c,h,refs),seen=new Set(portals.map(p=>p.portalId));
    const visible=(r:Record<string,unknown>)=>{
      const granted=!!c.viewer.seatId && Array.isArray(r.knownBySeatIds) && r.knownBySeatIds.includes(c.viewer.seatId);
      if (!granted && (r.secret || r.hidden || r.public===false || r.visibility==="secret" || r.knownBySeatIds)) return false;
      return (!r.portalId || seen.has(r.portalId)) && [r.entityId,r.placeId,r.roomId].every(id=>id==null || known.has(String(id)));
    };
    const project=(shape:Record<string,unknown>)=>{
      const point=(value:unknown)=>{
        if (!value || typeof value!=="object") return;
        const {x,y,z}=value as Record<string,unknown>;
        if (typeof x==="number" && typeof y==="number") return {x,y,z:typeof z==="number" ? z : undefined};
      };
      const keys=["name","label","x","y","width","height","terrain","item"];
      return {...Object.fromEntries(keys.flatMap(key=>{
        const value=shape[key];
        return typeof value==="string" || typeof value==="number" ? [[key,value]] : [];
      })),posM:point(shape.posM),at:point(shape.at)};
    };
    return {...clocks(h),scaleMeters:plan.scaleMeters,geometryMode:plan.geometryMode,walls:plan.walls,portals,
      rooms:plan.rooms.filter(visible).map(project),fixtures:plan.fixtures.filter(visible).map(project),
      anchorZones:plan.anchorZones.filter(z=>!z.portalId || seen.has(z.portalId))};
  }),
  route("PUT",place+"/floor-plan","owner",floor,async (c,q)=>{
    const { expectedHeadSeq,realityId,...plan } = q,placeId = c.params.placeId;
    return { placeId,...plan,...await savePlaceFloorPlan(c.sql,{ ...await write(c,q),placeId,plan }) };
  }),
  ...graphWrites,...mindWrites,
  route("GET",place+"/sensory-envelope","play",focus,envelope),
  route("GET",cast,"play",castAsk,castPage),
  route("GET",actor+"/mind","play",mindAsk,mind),
  route("GET",actor+"/settings","owner",seatRead,readSeat),
  route("GET",actor+"/persona","mind",seatRead,async (c,q)=>{
    const h=await head(c,q),key=access(c);
    const seat=await getSeatConfig(c.sql,{...key,asOfStateSeq:h.at,realityId:h.r});
    const gender=await readCharacterGender(c.sql,h.cut,key.actorId) ?? missing();
    return {observableIdentity:"",privateBackstory:"",outlets:[],...seat?.playerPersona,gender,asOfStateSeq:h.at};
  }),
  route("PUT",actor+"/persona","mind",persona,async (c,q)=>{
    const request=await write(c,q),key=access(c),{observableIdentity,privateBackstory,outlets,gender}=q;
    return atomic(c.sql,async tx=>{
      const person=await readState(tx,await readCut(tx,request),key.actorId);
      if (person?.kind!=="person") missing();
      const {headSeq}=gender!==undefined && gender!==person.gender ?
        await upsertEntity(tx,{...request,entity:{...person,gender}}) : await advance(tx,request);
      const permission=c.viewer.seatId ? {callerSeatId:key.actorId} : author(c);
      const next=await upsertSeatConfig(tx,{...key,...permission,stateSeq:headSeq,realityId:request.realityId,literaryTurnSeq:null,
        ...(!await storedSeat(tx,key) && initialSeat(person)),playerPersona:{observableIdentity,privateBackstory,outlets}});
      c.signal.throwIfAborted();
      return {...next.playerPersona,gender:gender ?? person.gender,headSeq};
    });
  }),
  route("GET",actor+"/beliefs","mind",obj({ ...page,subjectKind:opt(beliefSubjectKindSchema),subjectId:opt(id),
    claimFacet:opt(id),q:opt(str({maxLength:512})),sharedWikiCursor:page.cursor }),async (c,q)=>{
    const h = await head(c,q);
    await entity(c,h,c.params.actorId,"person");
    const [result,shared]=await Promise.all([
      listCastBeliefs(c.sql,{ ...access(c),...q,realityId:h.r,asOfStateSeq:h.at }),
      !q.claimFacet && (!q.subjectKind || q.subjectKind==="wiki") ? sharedBeliefs(c,h,q) : undefined,
    ]);
    const rows = result.items.map(b => ({ ...b,branchId:shortId(b.branchId) }));
    const out = slice(rows,q.limit ?? 50,b=>JSON.stringify([b.subjectKind,b.subjectId,b.claimFacet]),h.at,h.r,h.cut.asOfTurnSeq);
    return { ...out,...shared,nextCursor:out.nextCursor ?? result.nextCursor };
  }),
  route("POST",actor+"/beliefs","owner",createClaim,saveClaim),
  route("PATCH",actor+"/beliefs","owner",editClaim,saveClaim),
  route("POST",actor+"/episodes/:episodeId/strike-preview","owner",obj(cutFields),async (c,q)=>{
    const h = await head(c,q);
    return previewEpisodeStrike(c.sql,{ ...access(c),...author(c),episodeId:c.params.episodeId,realityId:h.r,asOfStateSeq:h.at });
  },"main"),
  route("POST",actor+"/episodes/:episodeId/strike","owner",strike,(c,q)=>change(c,q,async (tx,stateSeq,realityId)=>
    strikeEpisode(tx,{ ...access(c),...author(c),...q,episodeId:c.params.episodeId,stateSeq,realityId,literaryTurnSeq:null }))),
  route("GET",actor+"/desk","desk",obj(page),async (c,q)=>{
    const h = await head(c,q),limit = q.limit ?? 50;
    const items = await listPrivateDeskDocs(c.sql,{ ...access(c),asOfStateSeq:h.at,afterPath:q.cursor,limit });
    return { items,asOfStateSeq:h.at,asOfTurnSeq:h.cut.asOfTurnSeq,realityId:h.r,nextCursor:items.length===limit ? items.at(-1)!.docPath : null };
  }),
  route("GET",desk,"desk",obj({ asOfTurnSeq:opt(seq),asOfStateSeq:opt(seq) }),async (c,q)=>
    await readPrivateDeskDoc(c.sql,{ ...access(c),...q,docPath:c.params.docPath }) ?? missing()),
  route("PUT",desk,"desk",obj({ ...revision,contentMd:str() }),writeDesk),
  route("DELETE",desk,"desk",obj(revision),writeDesk),
  route("POST",cast+"/ensembles/:groupId/members/:memberEntityId/promote","owner",obj(revision),(c,q)=>
    change(c,q,async (tx,turnSeq)=>await promoteEnsembleToPrincipal(tx,{ ...ref(c),turnSeq,
      groupId:c.params.groupId,memberEntityId:c.params.memberEntityId }))),
  route("PATCH",actor+"/settings","owner",settings,configure),
  route("PATCH",actor+"/tier1/:slotId","owner",obj({ ...revision,slotIndex:opt(int({ minimum:1,maximum:12 })),
    kind:opt(oneOf(["scene_read","active_want","acute_fear","unspoken_subtext","material_pressure","active_plan"])),text:label,because:opt(label) }),
    (c,q)=>change(c,q,async (tx,updatedAtTurnSeq)=>{
      const slotId = c.params.slotId,old = (await listTier1Slots(tx,author(c))).find(x=>x.slotId===slotId);
      const kind=q.kind ?? old?.kind ?? invalid();
      if (q.because!==undefined && kind!=="active_plan") invalid();
      const slot = { ...old,slotId,updatedAtTurnSeq,text:q.text,slotIndex:q.slotIndex ?? old?.slotIndex ?? invalid(),kind,
        ...(kind!=="active_plan" ? {because:undefined} : q.because!==undefined && {because:q.because}) };
      return upsertTier1Slot(tx,{ ...author(c),...slot });
    })),
  route("PATCH",actor+"/memories/:memoryId","owner",obj({ ...revision,action:opt(oneOf(["hide_secret","strike"])),subjectiveText:opt(label),provenance:opt(cognitiveProvenanceSchema),
    emotionalCharge:opt(num()),retention:opt(memoryRetentionSchema),entityRefs:opt(arr(id)),placeId:opt(id) }),
    async (c,q)=>{
      const h = await head(c,q),memoryId = c.params.memoryId,actorId = c.params.actorId;
      if (q.action) {
        if (q.provenance || q.retention || q.emotionalCharge!=null || q.entityRefs || q.placeId) invalid();
        const request=await write(c,{...q,expectedHeadSeq:q.expectedHeadSeq ?? h.n});
        if (q.action === "strike") {
          return change(c,{ ...q,expectedHeadSeq:request.expectedHeadSeq },async (tx,stateSeq,realityId)=>{
            const [row] = await tx`WITH ${memories(tx,{ ...ref(c),realityId },actorId)}
              SELECT subjective_text FROM memories WHERE memory_id=${memoryId} LIMIT 1`;
            if (!row) missing();
            if (q.subjectiveText!==undefined && q.subjectiveText!==row.subjective_text) conflict();
            const result = await strikeEpisode(tx,{ ...access(c),...author(c),stateSeq,realityId,
              episodeId:memoryId,literaryTurnSeq:null });
            return { ...result,actorId,memoryId,action:q.action };
          });
        }
        const result=await mutate(c.sql,request,"memory."+q.action,async tx=>{
          const [row]=await tx`with ${memories(tx,ref(c),actorId)} select ${memoryColumns(tx)} from memories
            where actor_id=${actorId} and memory_id=${memoryId} limit 1`;
          if (!row) missing();
          const {subjectiveText,provenance,retention}=livedMemory(row);
          if (q.subjectiveText!==undefined && q.subjectiveText!==subjectiveText) conflict();
          const previous={subjectiveText,provenance,retention},next={...previous,retention:"secret"};
          const memory={id:memoryId,actorId,previous,next};
          return {targetEntityIds:[actorId],before:{memory:{...memory,previous:next,next:previous}},after:{memory}};
        });
        return {...result,actorId,memoryId,action:q.action};
      }
      const text=q.subjectiveText ?? invalid();
      return await change(c,q,async (tx,turnSeq)=>{
        const [row] = await tx`with ${memories(tx,ref(c))} select ${memoryColumns(tx)} from memories
          where actor_id=${actorId} and memory_id=${memoryId} limit 1`;
        if (!row) return await recordTier2Memory(tx,{ ...author(c),...q,subjectiveText:text,memoryId,turnSeq,worldClockMs:h.clock,
          provenance:q.provenance ?? missing(),retention:q.retention ?? "ephemeral",emotionalCharge:q.emotionalCharge ?? 0 });
        const { subjectiveText,provenance } = livedMemory(row);
        if (q.retention || q.emotionalCharge != null || q.entityRefs || q.placeId ||
          q.provenance && JSON.stringify(q.provenance.sourceReceiptIds)!==JSON.stringify(provenance.sourceReceiptIds)) invalid();
        const next = { subjectiveText:text,provenance:q.provenance ?? provenance,retention:row.retention };
        await recordChanges(tx,author(c),"memory",turnSeq,[{ id:memoryId,actorId,previous:{ subjectiveText,provenance,retention:row.retention },next }]);
        return { actorId,memoryId,...next };
      });
    }),
  route("POST",actor+"/encode-now","owner",obj(revision),async (c,q)=>{
    const h = await head(c,q),actorId = c.params.actorId;
    await entity(c,h,actorId,"person");
    return await change(c,q,async (tx,turnSeq,realityId)=>{
      const slots = await listTier1Slots(tx,author(c)),self = (await selfRow(tx,author(c)))?.payloadJsonb;
      const lens = (slots.find(x=>x.kind==="active_want") ?? slots[0])?.text || self?.coreConvictions[0] || self?.voiceFingerprint;
      const encoded = await consolidateSensoryInbox(tx,{ ...ref(c),actorId,realityId,turnSeq,callerRole:"Keeper",
        throughTurnSeq:h.at,encode:rows=>rows.map(row=>({ sensoryId:row.sensoryId,
          subjectiveText:lens ? lens+"\n"+row.perceivedText : row.perceivedText,agendaLens:lens || actorId,
          emotionalCharge:0,retention:"ephemeral",confidence:row.clarity==="clear" ? "certain" : "suspects",worldClockMs:h.clock })) });
      return { encoded };
    });
  }),
  route("POST",actor+"/growth/:proposalId","owner",obj({ ...revision,decision:oneOf(["accept","edit","strike"]),
    editedText:opt(label),reason:opt(label) }),(c,q)=>change(c,q,async (tx,turnSeq)=>{
    if ((q.decision==="edit")!==!!q.editedText) invalid();
    return await resolveGrowthProposal(tx,{ ...ref(c),actorId:c.params.actorId,callerPrincipal:c.viewer,...q,turnSeq,literaryTurnSeq:null,proposalId:c.params.proposalId });
  })),
  route("POST",actor+"/objections/:objectionId","owner",obj({ ...revision,disposition:oneOf(["kept","ask","revise"]) }),
    (c,q)=>change(c,q,async (tx,turnSeq)=>await resolveCastObjection(tx,{ ...author(c),...q,turnSeq,literaryTurnSeq:null,objectionId:c.params.objectionId }))),
  route("GET",branch+"/epistemics/inspect","owner",obj({ receiptId:opt(id),turnSeq:opt(seq),beatIndex:opt(seq),realityId:opt(id) }),
    async (c,q)=>{
      if (q.receiptId ? q.turnSeq != null || q.beatIndex != null : q.turnSeq == null || q.beatIndex == null) invalid();
      return await inspectEpistemicDivergence(c.sql,{ ...access(c),realityId:q.realityId,...q.receiptId ?
        { receiptId:q.receiptId } : { turnSeq:q.turnSeq!,beatIndex:q.beatIndex! } });
    }),
];
