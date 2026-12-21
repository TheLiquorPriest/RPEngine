// API §§4–5, 12.3. Physical graph, cast memories, personal desks and the spoiler-safe companion view.
import { bindHostSlotViewSpecs, computeWeatherPortalPermeability, readBlueprintComponents, readBlueprintMounts } from "../../blueprints";
import { arr, bool, int, num, map, obj, oneOf, opt, str, union, unknown, type Static } from "@earendil-works/pi-schema";
import { crossRealityPortalKindSchema, physicalParentEdgeSchema, portalPermeabilitySchema, poseSchema } from "../../kernel/types";
import { solveActorSensoryEnvelope, solveSensoryEnvelope, type SensoryInput } from "../../kernel/spatial/sensory";
import { bindMediaAsset } from "../../kernel/media";
import { relationsAt } from "../../kernel/entities/relations";
import { blueprintRows } from "../../kernel/cow/projections";
import { upsertEntity } from "../../kernel/entities";
import { advance, mutate } from "../../kernel/cow/write";
import { effective, lineage, readCut, readState, storyRevisions, visibleTurn, type EntityState } from "../../kernel/cow/read";
import { createCrossRealityPortal, transitCrossReality } from "../../kernel/realities";
import { getPlaceFloorPlan, listPlaceSubtree, savePlaceFloorPlan, setEntityPose, portalAt, upsertPortal, deletePortal } from "../../kernel/spatial";
import { belongings, transferPhysicalEntity } from "../../kernel/conservation";
import { beliefSubjectKindSchema, beliefStanceSchema, playerPersonaSchema,
  cognitiveProvenanceSchema, memoryRetentionSchema, seatTierSchema, understudyModeSchema } from "../../kernel/types";
import { consolidateSensoryInbox, readFourLensMindSheet, inspectEpistemicDivergence } from "../../minds/membrane";
import { resolveCastObjection, resolveGrowthProposal } from "../../minds/growth";
import { listPrivateDeskDocs, readPrivateDeskDoc, writePrivateDeskDoc, deletePrivateDeskDoc } from "../../minds/desk";
import { promoteEnsembleToPrincipal } from "../../minds/ensemble";
import { selfRow, listTier1Slots, upsertTier1Slot, upsertSeatConfig, getSeatConfig, storedSeat,
  listCastBeliefs, previewEpisodeStrike, strikeEpisode, strikeChoices, upsertCastBelief, claimModeSchema, recordTier2Memory, memories, memoryColumns, livedMemory } from "../../minds/tiers";
import { recordChanges } from "../../minds/tiers/access";
import { storedBeats } from "../../pipeline/phase-a/store";
import { scope } from "../server/template";
import { ref, write, change, branch, conflict, head, id, invalid, key, label, missing, one, page, revision, route, seq,
  shortId, slice, wire, type Context, type Head, type Route } from "../server/wire";
import { ask, interaction, inventory, conservation, createEntity, createPlace, entity, list, patchEntity, save } from "../server/entities";

const entities = branch + "/entities", item = entities + "/:entityId", places = branch + "/places", place = places + "/:placeId";
const portal = branch + "/portals", cast = branch + "/cast", actor = cast + "/:actorId", desk = actor + "/desk/*";
const shapes = arr(map(unknown()));
const xy = obj({ x:num(),y:num() });
const floor = obj({ ...revision, geometryMode:opt(oneOf(["metric_grid","hex_grid","node_route_map"])), scaleMeters: oneOf([0.74,1,1.5,3]), rooms: shapes, walls:arr(obj({ from:xy,to:xy })), fixtures: shapes,
  anchorZones:arr(obj({ name:label,posM:obj({ x:num(),y:num(),z:num() }),portalId:opt(id) })) });
const fields = { ...revision, kind: opt(crossRealityPortalKindSchema), fromRealityId: opt(id), toRealityId: opt(id),
  bidirectional: opt(bool()), transitRuleBlueprint: opt(id) };
const create = obj({ ...fields, portalId: opt(id), fromPlaceId: id, toPlaceId: id, permeability: portalPermeabilitySchema });
const patch = obj({ ...fields, fromPlaceId: opt(id), toPlaceId: opt(id), permeability: opt(portalPermeabilitySchema) });
const focus = obj({ realityId: opt(id), asOfStateSeq: opt(seq), focusActorId: opt(id), focusTurnSeq: opt(seq), focusBeatIndex: opt(seq) });
const cutFields = { asOfStateSeq:page.asOfStateSeq,asOfTurnSeq:page.asOfTurnSeq,realityId:page.realityId };
const mindAsk = obj({ ...page, knowledgeCursor:page.cursor, blindScope: opt(oneOf(["in_scene","all_tracked"])) });


async function writePortal(c: Context, q: Static<typeof create> | Static<typeof patch>) {
  const portalId = c.params.portalId ?? ("portalId" in q && q.portalId || key());
  const wr = await write(c,q), h = await head(c,q), old = await portalAt(c.sql,h.cut,portalId);
  if (c.params.portalId && !old) missing();
  if (!c.params.portalId && old) conflict();
  const { expectedHeadSeq,realityId,...fields } = q;
  const p = { ...old,...fields,portalId,fromRealityId:q.fromRealityId ?? old?.fromRealityId ?? h.r,
    toRealityId:q.toRealityId ?? old?.toRealityId ?? h.r,bidirectional:q.bidirectional ?? old?.bidirectional ?? true,
    fromPlaceId:q.fromPlaceId ?? old!.fromPlaceId,toPlaceId:q.toPlaceId ?? old!.toPlaceId,
    permeability:q.permeability ?? old!.permeability };
  const result = p.fromRealityId === p.toRealityId ? await upsertPortal(c.sql,{ ...wr,portal:p }) :
    await createCrossRealityPortal(c.sql,{ ...wr,portal:{ ...p,kind:p.kind ?? invalid() } });
  return { ...p,...result };
}
const poseOf = (e:EntityState) => e.physicalParent?.mode === "at_place" ? e.physicalParent.pose : undefined;

async function focusBeat(c: Context, turnSeq: number, beatIndex: number) {
  const { sql,w,params } = c, cut = await readCut(sql,ref(c));
  // Select the turn first. A missing beat on a newer take must never fall
  // through to a different version of that turn on an ancestor.
  const turn = visibleTurn(sql,cut,turnSeq);
  const beats = storedBeats(sql,{ worldId:w,branchId:sql`t.branch_id` },turnSeq,sql`t.active_take_id`);
  return one(await sql`select coalesce(a.speaker_spans->0->>'speakerEntityId',t.seat) actor,
      t.state_seq::float8 as state_seq,a.reality_id
    from (${turn}) t cross join lateral (${beats}) a
    where a.beat_index=${beatIndex} and a.place_id=${params.placeId} limit 1`);
}

export async function envelope(c: Context, q: Static<typeof focus>) {
  const { sql,w,params,runSync } = c, origin = params.placeId;
  if (!runSync) throw new Error("Sensory reads require the control plane.");
  if (q.focusActorId ? q.focusTurnSeq != null || q.focusBeatIndex != null : q.focusTurnSeq == null || q.focusBeatIndex == null) invalid();
  const beat = q.focusTurnSeq == null ? undefined : await focusBeat(c,q.focusTurnSeq,q.focusBeatIndex!);
  const h = await head(c,{ ...q,asOfStateSeq:beat?.state_seq ?? q.asOfStateSeq });
  if (beat && beat.reality_id !== h.r) missing();
  await entity(c,h,origin,"place");
  const actorId = q.focusActorId ?? beat?.actor ?? missing();
  const source = poseOf(await entity(c,h,actorId,"person"));
  if (source?.placeId !== origin) invalid("Select someone in this place.");
  const paths = await sql`with recursive portals as (select distinct on(portal_id) p.*,
      jsonb_build_object('traversal',p.traversal_jsonb,'visual',p.visual_jsonb,
        'acoustic',jsonb_build_object('attenuationDb',p.attenuation_db)) AS permeability from (${lineage(sql,h.cut)}) l
    join rpe_v5.rpe_portal p on p.branch_id=l.branch_id and p.state_seq<=l.max_seq where p.world_id=${w}
    order by portal_id,ord desc,p.state_seq desc), edges as (
      select from_reality_id a,from_place_id x,to_reality_id z,to_place_id y,permeability p,portal_id from portals where not deleted
      union all select to_reality_id,to_place_id,from_reality_id,from_place_id,permeability,portal_id from portals where bidirectional and not deleted),
    reach(reality_id,place_id,passages,hops) as (select ${h.r}::text,${origin}::text,'[]'::jsonb,0
      union all select z,y,passages||jsonb_build_array(jsonb_build_object('base',p,'id',portal_id,'from',x,'to',y)),hops+1 from reach join edges on a=reality_id and x=place_id
      where hops<2 and (z,y)<>(${h.r},${origin}))
    select * from reach order by hops,place_id,reality_id limit 201`;
  const scopeAtFocus={...ref(c),realityId:h.r,asOfStateSeq:h.at,blueprintId:"weather"};
  const [mount]=await readBlueprintMounts(sql,scopeAtFocus);
  type Base=SensoryInput["portals"][number];
  type Sky=Parameters<typeof computeWeatherPortalPermeability>[1] & {outdoorPortals:{portalId:string;basePermeability:Base}[]};
  const weather=new Map<string,Sky>();
  if (mount?.bundle) {
    const entityIds=[...new Set(paths.filter(p=>p.reality_id===h.r).map(p=>String(p.place_id)))];
    for (const row of await readBlueprintComponents(sql,{...scopeAtFocus,entityIds,componentId:"weatherState"}))
      weather.set(row.entityId,row.data as Sky);
  }
  const active=mount?.enabled && mount.granularity!=="off";
  function passage({base,id,from,to}:{base:Base;id:string;from:string;to:string}) {
    const skies=[weather.get(from),weather.get(to)].filter((s):s is Sky=>!!s);
    const registered=skies.flatMap(s=>s.outdoorPortals).find(p=>p.portalId===id);
    const sky=skies.sort((a,b)=>b.ambientNoiseDb-a.ambientNoiseDb || a.visibilityMeters-b.visibilityMeters)[0];
    const dry=registered?.basePermeability ?? base;
    return active && sky ? computeWeatherPortalPermeability(dry,sky) : dry;
  }
  const walls = (await getPlaceFloorPlan(sql,{ ...ref(c),placeId:origin,realityId:h.r,asOfStateSeq:h.at }))?.walls;
  const listeners = await sql`select entity_id,physical_parent->'pose' pose from (${effective(sql,h.cut)}) e
    where kind='person' and not deleted and entity_id<>${actorId}
      and physical_parent#>>'{pose,placeId}'=any(${paths.map(p => p.place_id)}::text[]) order by entity_id limit 201`;
  function solve(listener: SensoryInput["listener"], portals: SensoryInput["portals"]) {
    const local=active && !portals.length ? weather.get(origin) : undefined;
    const input:SensoryInput = { source:source!,listener,portals,ambientNoiseDb:local?.ambientNoiseDb,visibilityMeters:local?.visibilityMeters,voice:"normal_speech",...(walls && { walls }) };
    const result = Bun.isMainThread ? runSync!(solveSensoryEnvelope,input) : runSync!(solveActorSensoryEnvelope,input);
    return { ...result, visible:result.lineOfSight, sensoryClarity:result.clarity,
      clarity:result.clarity === "clear" || result.clarity === "muffled" ? result.clarity : "out_of_earshot" };
  }
  const zones = new Map<string, ReturnType<typeof solve> & { realityId:string; placeId:string; hops:number; actorId?:string }>();
  for (const path of paths.slice(0,200)) {
    const { reality_id:realityId, place_id:placeId, hops, passages } = path;
    const present = listeners.slice(0,200).filter(p => p.pose.realityId === realityId && p.pose.placeId === placeId);
    const points = present.length ? present : [{ entity_id:undefined,pose:{ realityId,placeId,...source.anchorZone && { anchorZone:source.anchorZone } } }];
    for (const p of points) {
      const id = JSON.stringify([realityId,placeId,p.entity_id]);
      const reading = solve(p.pose,passages.map(passage)), old = zones.get(id);
      if (old && (old.effectiveDb ?? -Infinity) >= (reading.effectiveDb ?? -Infinity)) {
        old.visible ||= reading.visible;
      } else zones.set(id,{ ...reading,realityId,placeId,hops,actorId:p.entity_id,visible:reading.visible || !!old?.visible });
    }
  }
  return { focus:q,zones:[...zones.values()],partial:paths.length>200 || listeners.length>200 };
}

async function mind(c: Context, q: Static<typeof mindAsk>) {
  const { sql,b,params,viewer } = c, actorId = params.actorId, h = await head(c,q), s = scope(c,h);
  const person = await entity(c,h,actorId,"person"), open = viewer.veilPolicy === "open";
  if (q.cursor != null && (!/^\d+\/[0-9a-f-]{36}$/.test(q.cursor) || !Number.isSafeInteger(Number(q.cursor.split("/")[0])))) invalid();
  const self = (await selfRow(sql,{ ...ref(c),actorId,asOfStateSeq:h.at }))?.payloadJsonb;
  if (!self) missing();
  const sheet = await readFourLensMindSheet(sql,{ ...q, worldId:c.w,branchId:b,realityId:h.r,asOfStateSeq:h.at,actorId,
    callerPrincipal:s.principal,veilState:viewer.veilPolicy });
  const { pendingGrowthProposals, ...now } = sheet.rightNow;
  const { blindTo, ...knowledge } = sheet.whatTheyKnow;
  const { pendingSensoryCount, ...timeline } = sheet.whatTheyRemember;
  return {
    actorId, asOfStateSeq:h.at, rightNow:{ ...now, tier3:self && { ...JSON.parse(now.tier3Summary), ...(open ? self : { ideal:self.ideal }) }, slots:now.tier1Slots, competence:now.competenceEnvelope,
      ...(open && { growth:pendingGrowthProposals, pendingGrowthProposals }) },
    whatTheyRemember:{ ...timeline,asOfStateSeq:h.at,pendingCount:pendingSensoryCount,pendingSensoryCount },
    whatTheyKnow:{ ...knowledge,...(open && { blindTo }),facts:timeline.items.map(m => ({ memoryId:m.memoryId,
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
    const args = { ...access(c),turnSeq,docPath:c.params.docPath };
    if (q.contentMd != null) return await writePrivateDeskDoc(tx,{ ...args,contentMd:q.contentMd });
    if (!await deletePrivateDeskDoc(tx,args)) missing();
    return { docPath:args.docPath,deleted:true };
  });
}
const settings=obj({ ...revision,speakerColorOklch:opt(label),playerPersona:opt(playerPersonaSchema),seatTier:opt(seatTierSchema),ensembleGroupId:opt(id),speakerColor:opt(label),
  understudyMode:opt(understudyModeSchema),castLineTrusted:opt(bool()),ideal:opt(str()),voiceFingerprint:opt(str()),
  portraitMediaSha256:opt(str({ pattern:"^[a-f0-9]{64}$" })),expressionMedia:opt(map(str({ pattern:"^[a-f0-9]{64}$" }))) });
// Starter-world people may predate their first seat configuration. Preserve the
// same tier, skills and self that the entity creation path uses (API §5).
function initialSeat(person:EntityState) {
  return {seatTier:"extra" as const,competenceEnvelope:person.competence,speakerColorOklch:person.speakerColor,
    geologicalSelf:{voiceFingerprint:"",ideal:undefined,coreConvictions:[],scarsAndTraumas:[],instinctiveReflexes:[],
      originLensIds:[],standingGraph:{},...person.attributes?.tier3 as object}};
}
async function configure(c:Context,q:Static<typeof settings>) {
  if (q.speakerColor && q.speakerColorOklch && q.speakerColor !== q.speakerColorOklch) invalid();
  const speakerColor = q.speakerColorOklch ?? q.speakerColor;
  const request=await write(c,q),h=await head(c,q),actorId=c.params.actorId;
  const person=await readState(c.sql,h.cut,actorId);
  if (person?.kind!=="person") missing();
  const media=Object.entries(q.expressionMedia ?? {}).map(([expressionTag,mediaSha256])=>({ expressionTag,mediaSha256 }));
  if (q.portraitMediaSha256) media.push({ expressionTag:"",mediaSha256:q.portraitMediaSha256 });
  return await c.sql.begin(async tx=>{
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
    if (q.ensembleGroupId && prior?.ensembleGroupId !== q.ensembleGroupId) invalid();
    const next=await upsertSeatConfig(tx,{ ...access(c),...author(c),realityId:request.realityId,literaryTurnSeq:null,
      seatTier:q.seatTier ?? old.seatTier,competenceEnvelope:old.competenceEnvelope,ensembleGroupId:q.ensembleGroupId,understudyMode:q.understudyMode,castLineTrusted:q.castLineTrusted,
      playerPersona:q.playerPersona,speakerColorOklch:speakerColor ?? old.speakerColorOklch,geologicalSelf:{ ...old.geologicalSelf,
        ideal:q.ideal ?? old.geologicalSelf.ideal,voiceFingerprint:q.voiceFingerprint ?? old.geologicalSelf.voiceFingerprint } });
    return { ...next.geologicalSelf,...next,branchId:shortId(c.b),speakerColor:next.speakerColorOklch ?? person.speakerColor,headSeq,bindings };
  });
}

const claimFields = { ...revision,subjectKind:beliefSubjectKindSchema,subjectId:id,claimFacet:opt(id),
  claimMd:str({ minLength:1 }),stance:opt(beliefStanceSchema),confidenceBps:opt(int({ minimum:0,maximum:10000 })),
  supportingEpisodeIds:opt(arr(id)),derivedFromBeliefRevIds:opt(arr(id)),warpedFromBeliefRevId:opt(id),
  contradictsRefs:opt(arr(id)),divergenceNote:opt(str()) };
const createClaim = obj({ ...claimFields,epistemicMode:opt(claimModeSchema) });
const editClaim = obj({ ...claimFields,epistemicMode:opt(oneOf(["authored_stance"])) });
const strike = obj({ ...revision,beliefChoices:opt(map(oneOf(strikeChoices))),
  cascadeEpisodeIds:opt(arr(id)),removeNoteIds:opt(arr(str())) });
const persona = obj({ ...revision,observableIdentity:str(),privateBackstory:str(),
  outlets:arr(obj({ name:str({ minLength:1 }),audience:oneOf(["public","company","self"]),content:str() })) });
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
const picker = obj({ ...page, q:opt(str({maxLength:512})), kinds:opt(str({maxLength:160})) });
const kinds = ["person","place","item","container","vehicle","collective","parcel","phenomenon"];
function knownName({sql}:Context,h:Head,seat:string) {
  return sql`coalesce((
    select a->>'alias' from jsonb_array_elements(e.state_json->'aliases') with ordinality u(a,i)
    where (a->>'knownByScope'='public' or (a->>'knownByScope'<>'collective' and a->'knownBySeatIds' ? ${seat}))
      and coalesce((a->>'validFromClockMs')::float8,'-Infinity')<=${h.clock}
      and coalesce((a->>'validUntilClockMs')::float8,'Infinity')>${h.clock}
    order by coalesce(a->'knownBySeatIds' ? ${seat},false) desc,i limit 1), e.canonical_name)`;
}
function visibleEntities(c:Context,h:Head,only?:string) {
  const {sql}=c, seat=c.viewer.seatId ?? "", open=c.viewer.principalKind==="owner" && c.viewer.veilPolicy==="open";
  const name=open ? sql`e.canonical_name` : knownName(c,h,seat);
  return sql`select e.entity_id,e.kind,${name} as display_name,
    ${open ? sql`e.place_id` : sql`case when e.entity_id=${seat} then e.place_id end`} place_id
    from (${effective(sql,h.cut,false,only)}) e where not e.deleted
    ${open ? sql`` : sql`and (e.entity_id=${seat} or e.state_json#>>'{attributes,public}'='true'
      or e.state_json#>'{attributes,knownBySeatIds}' ? ${seat})`}`;
}
async function pick(c:Context,q:Static<typeof picker>) {
  const {sql}=c,h=await head(c,q),limit=q.limit ?? 25;
  const requested=q.kinds?.split(",").map(k=>k.trim());
  if (requested?.some(k=>!kinds.includes(k))) invalid("Choose a supported kind.");
  const rows=await sql`select entity_id,kind,display_name,initcap(kind) subtitle from (${visibleEntities(c,h)}) names
    where entity_id>${q.cursor ?? ""} ${requested ? sql`and kind=any(${requested}::text[])` : sql``}
    ${q.q ? sql`and strpos(lower(display_name),lower(${q.q.trim()}))>0` : sql``}
    order by entity_id limit ${limit+1}`;
  return slice(rows.map(wire),limit,row=>row.entityId,h.at,h.r,h.cut.asOfTurnSeq);
}

async function inspector(c:Context,q:Static<typeof seatRead>) {
  const {sql}=c,h=await head(c,q),entityId=c.params.entityId;
  const open=c.viewer.veilPolicy==="open", seat=c.viewer.seatId;
  const row=one(await sql`select * from (${visibleEntities(c,h,entityId)}) names limit 1`);
  const scopeAt={...ref(c),entityId,realityId:h.r,asOfStateSeq:h.at};
  const facets=(hostSlot:"cast.dossier.tab"|"wiki.entity.infobox")=>bindHostSlotViewSpecs(sql,{
    ...scopeAt,hostSlot,viewerMembrane:{veilState:c.viewer.veilPolicy,povEntityId:seat,
      visibleEntityIds:[entityId],audiences:open ? ["gm_steward","author_horizon","pov_actor"] : ["pov_actor"]},
  });
  const [relations,cast,wiki,beliefs]=await Promise.all([
    relationsAt(sql,h.cut,{rootEntityIds:[entityId],clockMs:h.clock,publicOnly:!open,
      types:["legal_owner","presumed_owner","home_place","borrowed_from","holds_office_in"]}),
    facets("cast.dossier.tab"),facets("wiki.entity.infobox"),
    seat ? listCastBeliefs(sql,{...access(c),...scopeAt,actorId:seat,subjectId:entityId,limit:8}) : undefined,
  ]);
  const ids=relations.map(r=>r.fromEntityId===entityId ? r.toEntityId : r.fromEntityId);
  if (row.place_id) ids.push(row.place_id);
  const names=await namesOf(c,h,ids);
  const edges=relations.flatMap(r=>{
    const id=r.fromEntityId===entityId ? r.toEntityId : r.fromEntityId;
    return names.has(id) ? [{type:r.type,entityId:id,displayName:names.get(id),
      ...(r.type==="holds_office_in" && {officeTitle:r.attributes.officeTitle,authorityGrants:r.attributes.authorityGrants})}] : [];
  });
  return {entityId,displayName:row.display_name,kind:row.kind,asOfStateSeq:h.at,asOfTurnSeq:h.cut.asOfTurnSeq,realityId:h.r,
    location:names.has(row.place_id) ? {entityId:row.place_id,displayName:names.get(row.place_id)} : null,
    ownership:edges.filter(e=>e.type!=="holds_office_in"),roles:edges.filter(e=>e.type==="holds_office_in"),
    perceivedStance:beliefs?.items.filter(b=>b.claimFacet!=="custody").map(b=>({claimFacet:b.claimFacet,stance:b.stance,claimMd:b.claimMd})),
    facets:{"cast.dossier.tab":cast,"wiki.entity.infobox":wiki}};
}
async function namesOf(c:Context,h:Head,ids:string[]) {
  const {sql}=c;
  const names=new Map<string,string>();
  if (ids.length) for (const x of await sql`select entity_id,display_name from (${visibleEntities(c,h)}) names
    where entity_id=any(${ids}::text[]) limit ${ids.length}`) names.set(x.entity_id,x.display_name);
  return names;
}

// CORE §3.3. Use the kernel's perceived tree, including its original
// weights, breadcrumb and check dates. Never use objective children here.
const packPage=obj({...page,viewerLens:opt(oneOf(["veil_open","veil_down"])),viewerActorId:opt(id),entityId:opt(id),outfitCursor:page.cursor});
async function belongingsView(c:Context,q:Static<typeof packPage>) {
  type Checked={entityId:string;canonicalName:string;lastCheckedTurnSeq:number;perceivedDiscrepancy?:{takenAtTurnSeq:number}};
  type Index={items:{entityId:string}[];asOfStateSeq:number;nextCursor:string|null};
  type Contents=Omit<Index,"items"> & Checked & {viewerLens:string;viewerActorId?:string;realityId:string;rollups:unknown[];items:Checked[];
    breadcrumb:{entityId:string;name:string}[];legalRelations:Awaited<ReturnType<typeof relationsAt>>};
  const {outfitCursor,...input}=q;
  const result=await inventory(c,input) as Contents | Index;
  if (!("rollups" in result)) return {...result,ownedVehicles:await vehicles(c,await head(c,{...q,asOfStateSeq:result.asOfStateSeq}),
    result.items.map(i=>i.entityId))};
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
  const vehicleIds=rights.flatMap(r=>r.fromEntityId===entityId && ["legal_owner","presumed_owner","granted_use","leased_to"].includes(r.type)
    ? [r.toEntityId] : r.toEntityId===entityId && ["granted_use","leased_to"].includes(r.type) ? [r.fromEntityId] : []);
  const [ownedVehicles,outfits]=await Promise.all([vehicles(view,h,vehicleIds),loadouts(view,h,entityId,outfitCursor)]);
  return {...result,nextCursor:result.nextCursor,...check(result),ownedVehicles,outfits,canonicalName:names.get(entityId),
    breadcrumb:breadcrumb.map(b=>({...b,name:names.get(b.entityId) ?? (down ? undefined : b.name)})),
    legalRelations:rights.map(r=>({...r,displayName:names.get(r.fromEntityId===entityId ? r.toEntityId : r.fromEntityId)})),
    items:items.map(i=>({...i,...check(i),canonicalName:names.get(i.entityId) ?? (down ? "Stored item" : i.canonicalName)}))};
}
async function vehicles(c:Context,h:Head,ids:string[]) {
  const {sql}=c;
  if (!ids.length) return [];
  return (await sql`select entity_id,display_name from (${visibleEntities(c,h)}) v
    where kind='vehicle' and entity_id=any(${ids}::text[]) order by entity_id limit ${ids.length}`).map(wire);
}
async function loadouts(c:Context,h:Head,entityId:string,cursor?:string) {
  if (c.viewer.veilPolicy!=="open" && entityId!==c.viewer.seatId) return;
  const {sql}=c,blueprintId="outfits-edc";
  const rows=await sql`select record_id as id,data_jsonb->>'title' title,status_key as selection
    from (${blueprintRows(sql,h.cut,"record",{blueprintId,componentId:"edc_loadouts"})}) r
    where owner_entity_id=${entityId} and record_id>${cursor ?? ""} and exists(select 1 from (${blueprintRows(sql,h.cut,"mount",{blueprintId})}) m
      where enabled and granularity<>'off') order by record_id limit 51`;
  return slice(rows.map(wire),50,x=>x.id,h.at,h.r,h.cut.asOfTurnSeq);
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
  route("GET",places,"play",ask,(c,q)=>list(c,{ ...q,kind:"place" })),
  route("GET",place,"owner",obj(page),async (c,q)=>{
    const placeId = c.params.placeId,h = await head(c,q);
    return { ...await entity(c,h,placeId,"place"),placeId,
      subtree:await listPlaceSubtree(c.sql,{ ...ref(c),...q,placeId,asOfStateSeq:h.at }) };
  }),
  route("POST",places,"owner",createPlace,(c,q)=>save(c,q,"place")),
  route("PATCH",place,"owner",patchEntity,(c,q)=>save(c,q,"place")),
  route("GET",place+"/floor-plan","owner",obj({ realityId:opt(id),asOfTurnSeq:opt(seq),asOfStateSeq:opt(seq) }),async (c,q)=>{
    const h=await head(c,q),placeId=c.params.placeId,{sql}=c;
    const plan=await getPlaceFloorPlan(sql,{...ref(c),placeId,realityId:h.r,asOfStateSeq:h.at}) ?? missing();
    const ids=plan.anchorZones.flatMap(z=>z.portalId ? [z.portalId] : []);
    const portals=ids.length ? await sql`select portal_id,from_place_id,to_place_id,
      jsonb_build_object('traversal',traversal_jsonb,'visual',visual_jsonb,'acoustic',
        jsonb_build_object('attenuationDb',attenuation_db)) permeability from (
        select distinct on (p.portal_id) p.* from (${lineage(sql,h.cut)}) l join rpe_v5.rpe_portal p using(branch_id)
        where p.world_id=${c.w} and p.state_seq<=l.max_seq and portal_id=any(${ids}::text[])
        order by p.portal_id,l.ord desc,p.state_seq desc) latest where not deleted
        and (from_place_id=${placeId} or to_place_id=${placeId}) limit ${ids.length}` : [];
    return {...plan,asOfStateSeq:h.at,portals:portals.map(wire)};
  }),
  route("PUT",place+"/floor-plan","owner",floor,async (c,q)=>{
    const { expectedHeadSeq,realityId,...plan } = q,placeId = c.params.placeId;
    return { placeId,...plan,...await savePlaceFloorPlan(c.sql,{ ...await write(c,q),placeId,plan }) };
  }),
  route("POST",portal,"owner",create,writePortal),
  route("PATCH",portal+"/:portalId","owner",patch,writePortal),
  route("DELETE",portal+"/:portalId","owner",obj(revision),async (c,q)=>
    await deletePortal(c.sql,{ ...await write(c,q),portalId:c.params.portalId })),
  route("GET",place+"/sensory-envelope","owner",focus,envelope),
  route("GET",cast,"play",ask,(c,q)=>list(c,{ ...q,kind:"person" },true)),
  route("GET",actor+"/mind","mind",mindAsk,mind),
  route("GET",actor+"/settings","owner",seatRead,readSeat),
  route("GET",actor+"/persona","mind",seatRead,async (c,q)=>(await readSeat(c,q)).playerPersona ?? missing()),
  route("PUT",actor+"/persona","mind",persona,(c,q)=>change(c,q,async (tx,stateSeq,realityId)=>{
    const key = access(c);
    const person=await readState(tx,await readCut(tx,{...ref(c),realityId}),key.actorId);
    if (person?.kind!=="person") missing();
    const prior=await storedSeat(tx,key);
    const permission = c.viewer.seatId ? { callerSeatId:key.actorId } : author(c);
    const { observableIdentity,privateBackstory,outlets } = q;
    const next = await upsertSeatConfig(tx,{ ...key,...permission,stateSeq,realityId,literaryTurnSeq:null,
      ...(!prior && initialSeat(person)),
      playerPersona:{ observableIdentity,privateBackstory,outlets } });
    return next.playerPersona!;
  })),
  route("GET",actor+"/beliefs","mind",obj({ ...page,subjectKind:opt(beliefSubjectKindSchema),subjectId:opt(id),
    claimFacet:opt(id),q:opt(label) }),async (c,q)=>{
    const h = await head(c,q);
    await entity(c,h,c.params.actorId,"person");
    const result = await listCastBeliefs(c.sql,{ ...access(c),...q,realityId:h.r,asOfStateSeq:h.at });
    const rows = result.items.map(b => ({ ...b,branchId:shortId(b.branchId) }));
    const out = slice(rows,q.limit ?? 50,b=>JSON.stringify([b.subjectKind,b.subjectId,b.claimFacet]),h.at,h.r,h.cut.asOfTurnSeq);
    return { ...out,nextCursor:out.nextCursor ?? result.nextCursor };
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
    kind:opt(oneOf(["scene_read","active_want","acute_fear","unspoken_subtext","material_pressure","active_plan"])),text:label }),
    (c,q)=>change(c,q,async (tx,updatedAtTurnSeq)=>{
      const slotId = c.params.slotId,old = (await listTier1Slots(tx,author(c))).find(x=>x.slotId===slotId);
      const slot = { ...old,slotId,updatedAtTurnSeq,text:q.text,slotIndex:q.slotIndex ?? old?.slotIndex ?? invalid(),
        kind:q.kind ?? old?.kind ?? invalid() };
      await upsertTier1Slot(tx,{ ...author(c),...slot });
      return slot;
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
    return await resolveGrowthProposal(tx,{ ...author(c),...q,turnSeq,proposalId:c.params.proposalId });
  })),
  route("POST",actor+"/objections/:objectionId","owner",obj({ ...revision,disposition:oneOf(["kept","ask","revise"]) }),
    (c,q)=>change(c,q,async (tx,turnSeq)=>await resolveCastObjection(tx,{ ...author(c),...q,turnSeq,objectionId:c.params.objectionId }))),
  route("GET",branch+"/epistemics/inspect","owner",obj({ receiptId:opt(id),turnSeq:opt(seq),beatIndex:opt(seq),realityId:opt(id) }),
    async (c,q)=>{
      if (q.receiptId ? q.turnSeq != null || q.beatIndex != null : q.turnSeq == null || q.beatIndex == null) invalid();
      return await inspectEpistemicDivergence(c.sql,{ ...access(c),realityId:q.realityId,...q.receiptId ?
        { receiptId:q.receiptId } : { turnSeq:q.turnSeq!,beatIndex:q.beatIndex! } });
    }),
  route("GET","/hud/state","hud",obj({ worldId: opt(id),branchId: opt(id) }),async (c,q) => {
    const { sql,w,viewer } = c, h = await head(c,{}), seat = viewer.seatId ?? "";
    const [[live],quests,bound,components] = await Promise.all([
      sql`select turn_seq,phase_b1_status,phase_b2_status from (${visibleTurn(sql,h.cut)}) t limit 1`,
      sql`select horizon_id,title from (${storyRevisions(sql,h.cut)}) t
        where kind='quest' and not deleted and ${seat}=any(discovered_by_seat_ids) order by horizon_id limit 50`,
      bindHostSlotViewSpecs(sql,{worldId:w,branchId:c.b,realityId:h.r,entityId:seat,hostSlot:"play.pov.folio",
        viewerMembrane:{veilState:"down",audiences:["pov_actor"],povEntityId:seat,visibleEntityIds:[seat]}}),
      readBlueprintComponents(sql,{...ref(c),entityIds:[seat],asOfStateSeq:h.at,realityId:h.r}),
    ]);
    const folio=[...bound.map(({blueprintId,hostSlot,nodes})=>({blueprintId,viewSpec:{hostSlot,nodes}})),
      ...components.flatMap(({blueprintId,data})=>{
        const value=data as {public?:boolean;viewSpec?:{hostSlot:string;audience:string}};
        return value?.public===true && value.viewSpec?.hostSlot==="play.pov.folio" && value.viewSpec.audience==="pov_actor" &&
          !bound.some(v=>v.blueprintId===blueprintId) ? [{blueprintId,viewSpec:{hostSlot:value.viewSpec.hostSlot,audience:value.viewSpec.audience}}] : [];
      })];
    return { now:{ label:h.reality.label,clockEpochMs:h.clock }, headSeq: h.n, live: live ? wire(live) : null, quests: quests.map(wire), folio,
      studioUrl: "#/w/"+w+"/b/"+(viewer.branchId ?? q.branchId ?? "main")+"/play" };
  }),
];
