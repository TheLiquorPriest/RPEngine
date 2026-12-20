// API §§4–5, 12.3. Physical graph, cast memories, personal desks and the spoiler-safe companion view.
import { arr, bool, map, obj, oneOf, opt, str, union, unknown, type Static } from "@earendil-works/pi-schema";
import { crossRealityPortalKindSchema, physicalParentEdgeSchema, portalPermeabilitySchema, poseSchema } from "../../kernel/types";
import { solveSensoryEnvelope, type SensoryInput } from "../../kernel/spatial/sensory";
import { consolidateSensoryInbox, readFourLensMindSheet, resolveCastObjection, resolveGrowthProposal } from "../../minds";
import { scope } from "../server/template";
import { ancestry, branch, commit, empty, head, id, invalid, key, label, missing, one, page, revision, route, seq,
  slice, wire, type Context, type Route } from "../server/wire";
import { ask, conservation, createEntity, createPlace, entity, list, patchEntity, revisions, save } from "../server/entities";

const entities = branch + "/entities", item = entities + "/:entityId", places = branch + "/places", place = places + "/:placeId";
const portal = branch + "/portals", cast = branch + "/cast", actor = cast + "/:actorId", desk = actor + "/desk/*";
const shapes = arr(map(unknown()));
const floor = obj({ ...revision, scaleMeters: oneOf([0.74,1,1.5,3]), rooms: shapes, walls: shapes, fixtures: shapes, anchorZones: shapes });
const fields = { ...revision, kind: opt(crossRealityPortalKindSchema), fromRealityId: opt(id), toRealityId: opt(id),
  bidirectional: opt(bool()), transitRuleBlueprint: opt(id) };
const create = obj({ ...fields, portalId: opt(id), fromPlaceId: id, toPlaceId: id, permeability: portalPermeabilitySchema });
const patch = obj({ ...fields, fromPlaceId: opt(id), toPlaceId: opt(id), permeability: opt(portalPermeabilitySchema) });
const focus = obj({ realityId: opt(id), focusActorId: opt(id), focusTurnSeq: opt(seq), focusBeatIndex: opt(seq) });
const mindAsk = obj({ ...page, blindScope: opt(oneOf(["in_scene","all_tracked"])) });

async function writePortal(c: Context, q: Static<typeof create> | Static<typeof patch>, deleted = false) {
  const { w,b,params } = c, portalId = params.portalId ?? ("portalId" in q && q.portalId || key());
  return commit(c,q,"portal",async h => {
    const { tx,r,n } = h;
    const [old] = await tx`select p.* from (${ancestry(tx,h)}) l join rpe_v5.rpe_portal p on p.branch_id=l.bid and p.turn_seq<=l.cap
      where world_id=${w} and portal_id=${portalId} order by ord desc,turn_seq desc limit 1`;
    if (params.portalId && (!old || old.deleted)) missing();
    if (!params.portalId && old && !old.deleted) invalid();
    const from = q.fromPlaceId ?? old.from_place_id, to = q.toPlaceId ?? old.to_place_id;
    const left = q.fromRealityId ?? old?.from_reality_id ?? r, right = q.toRealityId ?? old?.to_reality_id ?? r;
    const kind = q.kind ?? old?.kind ?? null;
    if (left !== right && !kind || from === to && left === right) invalid();
    if (!deleted) {
      await entity(c,{ ...h,r: left },from,"place",tx);
      await entity(c,{ ...h,r: right },to,"place",tx);
    }
    const row = one(await tx`insert into rpe_v5.rpe_portal values
      (${w},${b},${portalId},${n},${left},${from},${right},${to},${kind},${q.bidirectional ?? old?.bidirectional ?? true},
       ${tx.json(q.permeability ?? old.permeability)},${q.transitRuleBlueprint ?? old?.transit_rule_blueprint ?? null},${deleted}) returning *`);
    return { before: old, after: wire(row), place: from, summary: deleted ? "Closed a passage." : "Changed a passage." };
  });
}

async function envelope(c: Context, q: Static<typeof focus>) {
  const { sql,w,b,params,runSync } = c, origin = params.placeId;
  if (!runSync) throw new Error("Sensory reads require the control plane.");
  if (q.focusActorId ? q.focusTurnSeq != null || q.focusBeatIndex != null : q.focusTurnSeq == null || q.focusBeatIndex == null) invalid();
  const h = await head(c,{ ...q,asOfTurnSeq:q.focusTurnSeq });
  await entity(c,h,origin,"place");
  const actorId = q.focusActorId ?? one(await sql`select coalesce(a.speaker_spans->0->>'speakerEntityId',
    k.provenance->>'seat') actor from rpe_v5.rpe_chronicle_beat a join rpe_v5.rpe_chronicle_turn t using(world_id,branch_id,turn_seq)
    join rpe_v5.rpe_chronicle_take k using(world_id,branch_id,turn_seq,take_id)
    where world_id=${w} and branch_id=${b} and reality_id=${h.r} and turn_seq=${q.focusTurnSeq!}
      and beat_index=${q.focusBeatIndex!} and a.take_id=t.active_take_id and place_id=${origin}`).actor;
  const source = (await entity(c,h,actorId,"person")).physical_parent?.pose;
  if (source?.placeId !== origin) invalid("Select someone in this place.");
  const paths = await sql`with recursive portals as (select distinct on(portal_id) p.* from (${ancestry(sql,h)}) l
    join rpe_v5.rpe_portal p on p.branch_id=l.bid and p.turn_seq<=l.cap where world_id=${w}
    order by portal_id,ord desc,turn_seq desc), edges as (
      select from_reality_id a,from_place_id x,to_reality_id z,to_place_id y,permeability p from portals where not deleted
      union all select to_reality_id,to_place_id,from_reality_id,from_place_id,permeability from portals where bidirectional and not deleted),
    reach(reality_id,place_id,passages,hops) as (select ${h.r}::text,${origin}::text,'[]'::jsonb,0
      union all select z,y,passages||jsonb_build_array(p),hops+1 from reach join edges on a=reality_id and x=place_id
      where hops<2 and (z,y)<>(${h.r},${origin}))
    select * from reach order by hops,place_id,reality_id limit 201`;
  const [floor] = await sql`select walls from (${ancestry(sql,h)}) l join rpe_v5.rpe_place_floor_plan f
    on f.branch_id=l.bid and f.turn_seq<=l.cap where world_id=${w} and reality_id=${h.r} and place_id=${origin}
    order by ord desc,turn_seq desc limit 1`;
  const walls = floor?.walls.flatMap(({ from, to }: Record<string, any>) =>
    [from?.x,from?.y,to?.x,to?.y].every(Number.isFinite) ? [{ from:{ x:from.x,y:from.y },to:{ x:to.x,y:to.y } }] : []);
  const listeners = await sql`select entity_id,physical_parent->'pose' pose from (${revisions(sql,w,h)}) e
    where kind='person' and not deleted and entity_id<>${actorId}
      and physical_parent#>>'{pose,placeId}'=any(${paths.map(p => p.place_id)}::text[]) order by entity_id limit 201`;
  function solve(listener: SensoryInput["listener"], portals: SensoryInput["portals"]) {
    const result = runSync!(solveSensoryEnvelope,{ source, listener, portals, voice:"normal_speech", ...(walls && { walls }) });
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
      const reading = solve(p.pose,passages), old = zones.get(id);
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
  const sheet = await readFourLensMindSheet(sql,{ ...q, worldId:c.w,branchId:b,realityId:h.r,actorId,
    callerPrincipal:s.principal,veilState:viewer.veilPolicy });
  const { pendingGrowthProposals, ...now } = sheet.rightNow;
  const { blindTo, ...knowledge } = sheet.whatTheyKnow;
  const { pendingSensoryCount, ...timeline } = sheet.whatTheyRemember;
  const [self] = await sql`select case when ${open} then payload_jsonb
      else jsonb_strip_nulls(jsonb_build_object('ideal',payload_jsonb->'ideal')) end payload_jsonb
    from rpe_v5.rpe_cast_tier3_self
    where branch_id=${b} and actor_id=${actorId} and updated_at_turn_seq<=${h.at}`;
  return {
    actorId, rightNow:{ ...now, tier3:self && { ...JSON.parse(now.tier3Summary), ...self.payload_jsonb }, slots:now.tier1Slots, competence:now.competenceEnvelope,
      ...(open && { growth:pendingGrowthProposals, pendingGrowthProposals }) },
    whatTheyRemember:{ ...timeline,pendingCount:pendingSensoryCount,pendingSensoryCount },
    whatTheyKnow:{ ...knowledge,...(open && { blindTo }),facts:timeline.items.map(m => ({ memoryId:m.memoryId,
      text:m.subjectiveText,basis:m.provenance.fidelityState === "warped" ? "warped" : m.provenance.epistemicChain.mode })) },
    inTheWorld:{ ...sheet.inTheWorld, pose:person.physical_parent?.pose, inventory:sheet.inTheWorld.carriedItems,
      ...(open && { location:await conservation(c,h,actorId) }) },
  };
}

async function writeDesk(c: Context, q: { contentMd?: string; expectedHeadSeq?: number }) {
  const { b,params: { actorId: a,docPath: d } } = c;
  return commit(c,q,"desk",async h => {
    const { tx,n } = h;
    await entity(c,h,a,"person",tx);
    const [old] = await tx`select * from rpe_v5.rpe_cast_private_desk where branch_id=${b} and actor_id=${a} and doc_path=${d}`;
    if (q.contentMd === undefined) {
      if (!old) missing();
      await tx`delete from rpe_v5.rpe_cast_private_desk where branch_id=${b} and actor_id=${a} and doc_path=${d}`;
    } else {
      await tx`insert into rpe_v5.rpe_cast_private_desk values (${b},${a},${d},${q.contentMd},${n})
        on conflict(branch_id,actor_id,doc_path) do update set content_md=excluded.content_md,updated_at_turn_seq=excluded.updated_at_turn_seq`;
    }
    return { before: old, after: { actorId: a, docPath: d, contentMd: q.contentMd, deleted: q.contentMd === undefined },
      summary: "Updated a private desk." };
  });
}

export const graph: Route[] = [
  route("GET",entities,"play",ask,list),
  route("POST",entities,"owner",createEntity,save),
  route("PATCH",item,"owner",patchEntity,save),
  route("GET",item+"/conservation","owner",obj(page),async (c,q) => conservation(c,await head(c,q),c.params.entityId)),
  route("POST",item+"/transfer","owner",union([obj({ ...revision,physicalParent: physicalParentEdgeSchema }),physicalParentEdgeSchema]),
    (c,q) => save(c,"mode" in q ? { physicalParent: q } : q)),
  route("PUT",item+"/pose","owner",union([obj({ ...revision,pose: poseSchema }),poseSchema]),
    (c,q) => save(c,"pose" in q ? q : { realityId: q.realityId,pose: q })),
  route("GET",places,"play",ask,(c,q) => list(c,{ ...q,kind: "place" })),
  route("POST",places,"owner",createPlace,(c,q) => save(c,q,"place")),
  route("PATCH",place,"owner",patchEntity,(c,q) => save(c,q,"place")),
  route("GET",place+"/floor-plan","owner",obj({ realityId: opt(id),asOfTurnSeq: opt(seq) }),async (c,q) => {
    const { sql,w,params } = c,h = await head(c,q);
    return wire(one(await sql`select p.* from (${ancestry(sql,h)}) l join rpe_v5.rpe_place_floor_plan p on branch_id=l.bid and turn_seq<=cap
      where world_id=${w} and reality_id=${h.r} and place_id=${params.placeId} order by ord desc,turn_seq desc limit 1`));
  }),
  route("PUT",place+"/floor-plan","owner",floor,(c,q) => commit(c,q,"floor",async h => {
    const { tx,n,r } = h, p = c.params.placeId;
    await entity(c,h,p,"place",tx);
    const row = one(await tx`insert into rpe_v5.rpe_place_floor_plan values (${c.w},${c.b},${r},${p},${n},${q.scaleMeters},
      ${tx.json(q.rooms as never)},${tx.json(q.walls as never)},${tx.json(q.fixtures as never)},${tx.json(q.anchorZones as never)}) returning *`);
    return { after: wire(row), place: p, summary: "Saved a floor plan." };
  })),
  route("POST",portal,"owner",create,writePortal),
  route("PATCH",portal+"/:portalId","owner",patch,writePortal),
  route("DELETE",portal+"/:portalId","owner",obj(revision),(c,q) => writePortal(c,q,true)),
  route("GET",place+"/sensory-envelope","owner",focus,envelope),
  route("GET",cast,"play",ask,(c,q) => list(c,{ ...q,kind: "person" },true)),
  route("GET",actor+"/mind","mind",mindAsk,mind),
  route("GET",desk,"desk",empty,async ({ sql,b,params }) => wire(one(await sql`select actor_id,doc_path,content_md,updated_at_turn_seq
    from rpe_v5.rpe_cast_private_desk where branch_id=${b} and actor_id=${params.actorId} and doc_path=${params.docPath}`))),
  route("PUT",desk,"desk",obj({ expectedHeadSeq: opt(seq),contentMd: str() }),writeDesk),
  route("DELETE",desk,"desk",obj({ expectedHeadSeq: opt(seq) }),writeDesk),
  route("POST",actor+"/encode-now","owner",obj(revision),(c,q) => commit(c,q,"encode",async h => {
    const { tx,r,clock } = h,a = c.params.actorId;
    await entity(c,h,a,"person",tx);
    const encoded = await consolidateSensoryInbox(tx,{ worldId:c.w,branchId:c.b,actorId:a,realityId:r,
      callerRole:"Keeper",throughTurnSeq:h.at,encode:rows => rows.map(row => ({
        sensoryId:row.sensoryId,subjectiveText:row.perceivedText,agendaLens:a,emotionalCharge:0,retention:"ephemeral",
        confidence:row.clarity === "clear" ? "certain" : "suspects",worldClockMs:clock,
      })) });
    return { after: { encoded }, targets: [a], summary: "Consolidated waiting impressions." };
  })),
  route("POST",actor+"/growth/:proposalId","owner",obj({ ...revision,decision: oneOf(["accept","edit","strike"]),
    editedText: opt(label),reason: opt(label) }),(c,q) => commit(c,q,"growth",async ({ tx,n }) => {
    if ((q.decision === "edit") !== !!q.editedText) invalid();
    const a = c.params.actorId;
    const row = await resolveGrowthProposal(tx,{ ...q,worldId:c.w,branchId:c.b,actorId:a,turnSeq:n,
      callerRole:"Author",explicitShowrunnerEdit:true,proposalId:c.params.proposalId });
    return { after: { ...row, reason:q.reason }, targets: [a], summary: "Reviewed a change of character." };
  })),
  route("POST",actor+"/objections/:objectionId","owner",obj({ ...revision,disposition: oneOf(["kept","ask","revise"]) }),
    (c,q) => commit(c,q,"objection",async ({ tx }) => {
      const row = await resolveCastObjection(tx,{ worldId:c.w,branchId:c.b,actorId:c.params.actorId,
        callerRole:"Author",objectionId:c.params.objectionId,disposition:q.disposition });
      return { after: { ...row }, targets: [c.params.actorId], summary: "Resolved an objection." };
    })),
  route("GET",branch+"/epistemics/inspect","owner",obj({ receiptId: opt(id),turnSeq: opt(seq),beatIndex: opt(seq) }),
    async ({ sql,w,b },q) => {
      if (q.receiptId ? q.turnSeq != null || q.beatIndex != null : q.turnSeq == null || q.beatIndex == null) invalid();
      const receipt = one(await sql`select * from rpe_v5.rpe_kernel_receipt where world_id=${w} and branch_id=${b} and
        ${q.receiptId ? sql`receipt_id=${q.receiptId}` : sql`turn_seq=${q.turnSeq!} and beat_index in (0,${q.beatIndex!})`}
        order by beat_index desc limit 1`);
      const witnesses = await sql`select * from rpe_v5.rpe_cast_sensory_inbox where branch_id=${b}
        and source_receipt_id=${receipt.receipt_id} and beat_index=coalesce(${q.beatIndex ?? null},beat_index) limit 200`;
      const horizons = await sql`select * from rpe_v5.rpe_story_horizon where branch_id=${b} and reality_id=${receipt.reality_id}
        and turn_seq<=${receipt.turn_seq} and not deleted order by turn_seq desc limit 50`;
      return { anchor: wire(receipt), witnesses: witnesses.map(wire), horizons: horizons.map(wire) };
    }),
  route("GET","/hud/state","hud",obj({ worldId: opt(id),branchId: opt(id) }),async (c,q) => {
    const { sql,b,w,viewer } = c, h = await head(c,{}), seat = viewer.seatId ?? "";
    const scene = one(await sql`select label,clock_epoch_ms from rpe_v5.rpe_reality where world_id=${w} and branch_id=${b} and reality_id=${h.r}`);
    const [live] = await sql`select turn_seq,phase_b1_status,phase_b2_status from rpe_v5.rpe_chronicle_turn
      where world_id=${w} and branch_id=${b} order by turn_seq desc limit 1`;
    const quests = await sql`select horizon_id,title from (select distinct on(horizon_id) * from rpe_v5.rpe_story_horizon
      where world_id=${w} and branch_id=${b} and reality_id=${h.r} and kind='quest' and turn_seq<=${h.at}
      order by horizon_id,turn_seq desc) t where ${seat}=any(discovered_by_seat_ids) and not deleted limit 50`;
    const folio = await sql`select blueprint_id,data_jsonb->'viewSpec' as view_spec from rpe_v5.rpe_blueprint_component
      where branch_id=${b} and entity_id=${seat} and reality_id=${h.r} and data_jsonb#>>'{viewSpec,hostSlot}'='play.pov.folio'
      and data_jsonb->>'public'='true' limit 50`;
    return { now: wire(scene), headSeq: h.n, live: live ? wire(live) : null, quests: quests.map(wire), folio: folio.map(wire),
      studioUrl: "#/w/"+w+"/b/"+(viewer.branchId ?? q.branchId ?? "main")+"/play" };
  }),
];
