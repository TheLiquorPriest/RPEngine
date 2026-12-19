// API §§4–5, 12.3. Physical graph, cast memories, personal desks and the spoiler-safe companion view.
import { arr, bool, map, obj, oneOf, opt, str, union, unknown, type Static } from "@earendil-works/pi-schema";
import { crossRealityPortalKindSchema, physicalParentEdgeSchema, portalPermeabilitySchema, poseSchema } from "../../kernel/types";
import { ancestry, branch, commit, empty, head, id, invalid, key, label, missing, one, page, revision, route, seq,
  slice, wire, type Context, type Route } from "../server/wire";
import { ask, conservation, createEntity, createPlace, entity, list, patchEntity, save } from "../server/entities";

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
  const { sql,w,b,params } = c, h = await head(c,q), origin = params.placeId;
  if (q.focusActorId ? q.focusTurnSeq != null || q.focusBeatIndex != null : q.focusTurnSeq == null || q.focusBeatIndex == null) invalid();
  await entity(c,h,origin,"place");
  if (q.focusActorId) {
    const row = await entity(c,h,q.focusActorId,"person");
    if (row.physical_parent?.pose?.placeId !== origin) invalid("Select someone in this place.");
  } else {
    one(await sql`select 1 from rpe_v5.rpe_chronicle_beat a join rpe_v5.rpe_chronicle_turn t using(world_id,branch_id,turn_seq)
      where world_id=${w} and branch_id=${b} and reality_id=${h.r} and turn_seq=${q.focusTurnSeq!}
        and beat_index=${q.focusBeatIndex!} and a.take_id=t.active_take_id and place_id=${origin}`);
  }
  const rows = await sql`with recursive portals as (select distinct on(portal_id) p.* from (${ancestry(sql,h)}) l
    join rpe_v5.rpe_portal p on p.branch_id=l.bid and p.turn_seq<=l.cap where world_id=${w}
    order by portal_id,ord desc,turn_seq desc), edges as (
      select from_reality_id a,from_place_id x,to_reality_id z,to_place_id y,permeability p from portals where not deleted
      union all select to_reality_id,to_place_id,from_reality_id,from_place_id,permeability from portals where bidirectional and not deleted),
    reach(reality_id,place_id,db,sight,hops) as (select ${h.r}::text,${origin}::text,62::float8,true,0
      union all select z,y,db-(p#>>'{acoustic,attenuationDb}')::float8,sight and p#>>'{visual,state}' in ('clear','tinted'),hops+1
        from reach join edges on a=reality_id and x=place_id where hops<2)
    select reality_id,place_id,max(db) as effective_db,bool_or(sight) as visible,min(hops) as hops
      from reach group by reality_id,place_id order by hops,place_id limit 200`;
  return { focus: q, zones: rows.map(r => ({ ...wire(r), clarity: r.effective_db>=38 ? "clear" :
    r.effective_db>=24 ? "muffled" : "out_of_earshot" })) };
}

async function mind(c: Context, q: Static<typeof mindAsk>) {
  const { sql,b,params,viewer } = c, a = params.actorId, h = await head(c,q), limit = q.limit ?? 50;
  const person = await entity(c,h,a,"person");
  const cursor = q.cursor?.split("/");
  if (cursor && (cursor.length !== 2 || !/^\d+$/.test(cursor[0]))) invalid();
  const [self,slots,memories,waiting,growth,inventory] = await Promise.all([
    sql`select * from rpe_v5.rpe_cast_tier3_self where branch_id=${b} and actor_id=${a} and updated_at_turn_seq<=${h.at}`,
    sql`select * from rpe_v5.rpe_cast_tier1_slot where branch_id=${b} and actor_id=${a} and updated_at_turn_seq<=${h.at}
      order by slot_index limit 12`,
    sql`select memory_id,turn_seq,world_clock_ms,subjective_text,retention,provenance,emotional_charge
      from (${ancestry(sql,h)}) l join rpe_v5.rpe_cast_tier2_memory m on m.branch_id=l.bid and turn_seq<=l.cap
      where actor_id=${a} and (turn_seq,memory_id)<(${cursor?.[0] ?? h.at+1},${cursor?.[1] ?? "00000000-0000-0000-0000-000000000000"}::uuid)
      order by turn_seq desc,memory_id desc limit ${limit+1}`,
    sql`select count(*)::int as count from rpe_v5.rpe_cast_sensory_inbox where branch_id=${b} and actor_id=${a}
      and turn_seq<=${h.at} and encoding_state<>'consolidated'`,
    sql`select * from rpe_v5.rpe_growth_proposal where branch_id=${b} and actor_id=${a}
      and turn_seq<=${h.at} and status='pending' limit 50`,
    sql`select entity_id,canonical_name from rpe_v5.rpe_kernel_head_ptr where branch_id=${b} and parent_entity_id=${a}
      and reality_id=${h.r} and turn_seq<=${h.at} and not deleted limit 200`,
  ]);
  const timeline = slice(memories.map(wire),limit,m => m.turnSeq+"/"+m.memoryId,h.at,h.r);
  const open = viewer.veilPolicy === "open";
  const blind = open ? await sql`select k.receipt_id,k.worded_summary from rpe_v5.rpe_kernel_receipt k
    where k.world_id=${c.w} and k.branch_id=${b} and k.reality_id=${h.r} and turn_seq<=${h.at}
      and (${q.blindScope === "all_tracked"} or target_place_id=${person.physical_parent?.pose?.placeId ?? null})
      and not exists(select 1 from rpe_v5.rpe_cast_sensory_inbox i where i.branch_id=${b} and i.actor_id=${a}
        and i.source_receipt_id=k.receipt_id) order by turn_seq desc limit 50` : [];
  return { actorId: a, rightNow: { tier3: self[0]?.payload_jsonb, slots: slots.map(wire), growth: open ? growth.map(wire) : undefined,
      competence: person.state_json.competence },
    whatTheyRemember: { ...timeline, pendingCount: waiting[0].count },
    whatTheyKnow: { facts: timeline.items.map(r => ({ memoryId: r.memoryId, text: r.subjectiveText,
      basis: r.provenance.fidelityState === "warped" ? "warped" : r.provenance.epistemicChain?.mode })),
      blindTo: open ? blind.map(wire) : undefined },
    inTheWorld: { pose: person.physical_parent?.pose, inventory: inventory.map(wire),
      ...(open && { location: await conservation(c,h,a) }) } };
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
    const rows = await tx`with selected as (update rpe_v5.rpe_cast_sensory_inbox set encoding_state='consolidated'
      where branch_id=${c.b} and actor_id=${a} and reality_id=${r} and encoding_state='heard_waiting' returning *)
      insert into rpe_v5.rpe_cast_tier2_memory(memory_id,world_id,branch_id,actor_id,turn_seq,world_clock_ms,subjective_text,
        emotional_charge,retention,source_receipt_ids,provenance)
      select gen_random_uuid(),${c.w},branch_id,actor_id,turn_seq,${clock},perceived_text,0,'ephemeral',
        array_remove(array[source_receipt_id],null),jsonb_build_object('sourceReceiptIds',array_remove(array[source_receipt_id],null),
        'agendaLens',actor_id,'epistemicChain',jsonb_build_object('mode','firsthand','hops',0),
        'confidence',case when clarity='clear' then 'certain' else 'suspects' end,'fidelityState','vivid')
      from selected returning memory_id`;
    return { after: { encoded: rows.length }, targets: [a], summary: "Consolidated waiting impressions." };
  })),
  route("POST",actor+"/growth/:proposalId","owner",obj({ ...revision,decision: oneOf(["accept","edit","strike"]),
    editedText: opt(label),reason: opt(label) }),(c,q) => commit(c,q,"growth",async ({ tx,n }) => {
    if ((q.decision === "edit") !== !!q.editedText) invalid();
    const a = c.params.actorId, status = { accept: "accepted", edit: "edited", strike: "struck" }[q.decision];
    const row = one(await tx`update rpe_v5.rpe_growth_proposal set status=${status},resolved_at=${Date.now()},
      resolved_text=case when ${status}='struck' then null else coalesce(${q.editedText ?? null},proposed_text) end
      where branch_id=${c.b} and actor_id=${a} and proposal_id=${c.params.proposalId} and status='pending' returning *`);
    if (q.decision !== "strike") one(await tx`update rpe_v5.rpe_cast_tier3_self set updated_at_turn_seq=${n},
      payload_jsonb=jsonb_set(payload_jsonb,array[${row.target_pillar}::text],to_jsonb(${row.resolved_text}::text))
      where branch_id=${c.b} and actor_id=${a} returning actor_id`);
    return { after: { ...wire(row), reason: q.reason }, targets: [a], summary: "Reviewed a change of character." };
  })),
  route("POST",actor+"/objections/:objectionId","owner",obj({ ...revision,disposition: oneOf(["kept","ask","revise"]) }),
    (c,q) => commit(c,q,"objection",async ({ tx }) => {
      const row = one(await tx`update rpe_v5.rpe_cast_objection set disposition=${q.disposition} where branch_id=${c.b}
        and actor_id=${c.params.actorId} and objection_id=${c.params.objectionId} and disposition='pending' returning *`);
      return { after: wire(row), targets: [c.params.actorId], summary: "Resolved an objection." };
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
