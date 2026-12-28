// API ch. 2 and CORE §§2.1, 3.2, 10.2. Bind short public branch names to the kernel's durable keys.
import { arr, bool, int, map, num, obj, oneOf, opt, str, union, unknown, type Static } from "@earendil-works/pi-schema";
import { postureModeSchema, sovereigntyProfileSchema, storySourceModeSchema, worldSurfaceVoiceSchema } from "../../kernel/types";
import { clearBranch, branch as readBranch, commitKernelMutation, createWorld, createOpening, createBranch, createRehearsalFork, compareBranches,
  promoteRehearsalToCanon, discardRehearsal, keepDiscoveriesAndDiscardTake, type BranchHeader } from "../../kernel/cow";
import { atomic, branchHeader, effective, headers, json, readCut } from "../../kernel/cow/read";
import { knownPortals, playContext } from "./perception";
import { realityViewer, skipTarget, visiblePreview } from "./skip-preview";
import { previewTimeSkip, settleTimeSkip } from "../../pipeline/promises/skip";
import { lockedCut } from "../../blueprints/sdk/store";
import { flightLog } from "../../kernel/log";
import { portalAt } from "../../kernel/spatial";
import { createReality, updateReality, advanceRealityClock, transitCrossReality } from "../../kernel/realities";
import { blueprintGuestExecutor, instantiateStarterWorld, STARTER_WORLD_MANIFESTS, ALL_FIRST_PARTY_BLUEPRINTS } from "../../blueprints";
import { writeArticle } from "../../wiki/compiler/articles";
import { directory, directoryPage, position } from "./collections";
import { scope } from "../server/template";
import { manualRule } from "../../wiki/compiler";
import { branch, branchKey, conflict, empty, head, id, invalid, key, label, missing, one, slice, ref, revision, route,
  seq, shortId, wire, world, write, type Context, type Route } from "../server/wire";
import type { TransactionSql } from "postgres";

const worldFields = { surfaceVoice: opt(worldSurfaceVoiceSchema), defaultSovereignty: opt(sovereigntyProfileSchema),
  defaultPostureMode: opt(postureModeSchema) };
const forkAsk = obj({ parentBranchId: id, forkTurnSeq: opt(seq), label, openingId: opt(id), branchId: opt(id) });
const rehearsal = obj({ forkTurnSeq: opt(seq), label: opt(label), expectedParentHeadSeq: opt(seq) });

const openings = world + "/openings", opening = openings + "/:openingId";
const modes = union([postureModeSchema,oneOf(["play","table","showrun","workshop"])]);
const preset = { play:"solo_play", table:"vtt_table", showrun:"book_showrun", workshop:"world_forge" } as const;
const openingFields = { initialPlaceId:opt(id),initialClockMs:opt(num()),sortOrder:opt(int()),
  initialPovEntityIds:opt(arr(id)),initialCastPlacements:opt(arr(obj({entityId:id,pose:opt(map(unknown()))}))) };
const discovery = union([label,obj({ title:label,text:str(),slug:opt(id) })]);
const discoveries = obj({ expectedParentHeadSeq: seq, promoteReferencedEntityIds: opt(arr(id)),
  layer1Truths: opt(arr(discovery)), layer4Horizons: opt(arr(discovery)) });
const promoteAsk = obj({ expectedParentHeadSeq: opt(seq) });
const take = branch + "/rehearsals/:rehearsalId";


function header({ branchId,parentBranchId,ancestry,rphSessionId,baseSnapshotId,...row }: BranchHeader) {
  return { ...row,branchId:shortId(branchId),parentBranchId:parentBranchId && shortId(parentBranchId) };
}
async function fork(c: Context, q: Static<typeof forkAsk> | Static<typeof rehearsal>) {
  const live = "parentBranchId" in q, name = live ? q.branchId! : c.params.rehearsalId;
  const request = { ...q,worldId:c.w,parentBranchId:live ? branchKey(c.w,q.parentBranchId) : c.b,
    branchId:branchKey(c.w,name),label:q.label ?? "Rehearsal",rphSessionId:c.session!,
    supervisor:c.supervisor,connectionUrl:c.connectionUrl };
  const child = live ? await createBranch(c.sql,request) : await createRehearsalFork(c.sql,request);
  return { ...header(child), ...(!live && { rehearsalId:name,scopeEstimate:{
    forkTurnSeq:child.forkTurnSeq,inheritedSlices:child.ancestry.length } }) };
}
async function rehearsalHead(c: Context) {
  const child = await readBranch(c.sql,{ worldId:c.w,branchId:branchKey(c.w,c.params.rehearsalId) });
  if (child.parentBranchId !== c.b || child.disposition !== "rehearsal") missing();
  return child;
}
async function settle(c: Context, mode: string, q: Partial<Static<typeof discoveries>> = {}) {
  const child = await rehearsalHead(c);
  const parent=await write(c,{});
  const ask = { ...parent, branchId:child.branchId,expectedHeadSeq:child.headSeq,
    expectedParentHeadSeq:q.expectedParentHeadSeq ?? (mode==="keep" ? invalid() : parent.expectedHeadSeq),realityId:child.activeRealityId };
  const result = mode === "discard" ? await discardRehearsal(c.sql,ask) :
    mode === "promote" ? await promoteRehearsalToCanon(c.sql,ask) :
      await c.sql.begin(async tx=>{
      const layer1Truths=(q.layer1Truths ?? []).map(d => ({ slug:typeof d === "string" ? key() : d.slug ?? key(),
          title:typeof d === "string" ? d : d.title,markdownTemplate:typeof d === "string" ? d : d.text,activationRule:manualRule }));
      const kept=await keepDiscoveriesAndDiscardTake(tx,{ ...ask,
        ...(q.promoteReferencedEntityIds && { promoteReferencedEntityIds: q.promoteReferencedEntityIds }),
        layer1Truths,
        layer4Horizons:(q.layer4Horizons ?? []).map(d => ({ horizonId:key(),kind:"horizon",title:typeof d === "string" ? d : d.title,
          payload:typeof d === "string" ? { text:d } : d })),
      });
      const h=await head(c,{ realityId:ask.realityId },tx);
      const stamp={ seq:kept.headSeq,clock:h.clock,take:key(),sovereignty:h.cut.sovereigntyProfile,now:Date.now() };
      for (const article of layer1Truths) await writeArticle(tx,scope(c,h),stamp,{ ...article,layer:1 });
      return kept;
    });
  // The kernel has already exchanged the two session pointers under both branch locks.
  if ("archivedParentRphSessionId" in result) {
    const { archivedParentRphSessionId:oldParentSessionId,...promoted }=result;
    const catalog=c.owner!.daemon.catalog;
    const session=await catalog.getSession(child.rphSessionId);
    if (session && !session.archived) {
      try { await catalog.updateSession(child.rphSessionId,{scope:ref(c)}); }
      catch (error) {
        // The session may disappear after the catalog read. The kernel swap is committed.
        if (!(error instanceof Error && error.message==="session_missing")) throw error;
      }
    }
    return {...promoted,branchId:shortId(child.branchId),parentBranchId:shortId(c.b),archiveSessions:[oldParentSessionId]};
  }
  return { ...result,branchId:shortId(child.branchId),parentBranchId:shortId(c.b),archiveSessions:[child.rphSessionId] };
}

export const worlds: Route[] = [
  route("GET", "/worlds", "owner", directory, async ({ sql }, q) => {
    const rows = await sql`select w.*,counted.*, (select count(*)::int from rpe_v5.rpe_branch b where b.world_id=w.world_id
      and disposition='live') as active_branch_count, (select jsonb_agg(o) from (select opening_id as "openingId",label,
      mode_preset as "modePreset" from rpe_v5.rpe_world_opening where world_id=w.world_id order by sort_order,opening_id limit 50) o)
      as openings from rpe_v5.rpe_world w cross join lateral (select count(*)::int as entity_count,
        count(*) filter(where kind='place')::int as place_count,count(*) filter(where kind='person')::int as cast_count
        from rpe_v5.rpe_kernel_head_ptr where world_id=w.world_id and branch_id=w.world_id||':main' and not deleted) counted
      where w.world_id>${q.cursor ?? ""} ${q.q ? sql`and strpos(lower(w.title),lower(${q.q}))>0` : sql``}
      order by w.world_id limit ${(q.limit ?? 50)+1}`;
    return directoryPage(rows.map(row=>wire({...row,openings:row.openings ?? []})),q.limit ?? 50,r=>r.worldId);
  }),
  route("POST","/worlds","owner",obj({ title:opt(label),starterId:opt(id),...worldFields }),async (c,q) => {
    const defaultPostureMode=q.defaultPostureMode ?? "solo_play";
    if (q.starterId) {
      const starterId=q.starterId,starter=STARTER_WORLD_MANIFESTS.find(m=>m.starterId===starterId) ?? invalid();
      return c.sql.begin(async tx=>{
        const created=await instantiateStarterWorld(tx,{ ...q,starterId,worldId:c.w,
          rphSessionId:c.session!,signal:c.signal,availableBlueprints:ALL_FIRST_PARTY_BLUEPRINTS,
          customStarter:q.defaultSovereignty ? {...starter,defaultSovereignty:q.defaultSovereignty} : undefined });
        if (defaultPostureMode!=="solo_play") await tx`update rpe_v5.rpe_world
          set default_posture_mode=${defaultPostureMode} where world_id=${c.w}`;
        if (defaultPostureMode==="book_showrun") await tx`update rpe_v5.rpe_branch set story_source_mode='replies'
          where world_id=${c.w} and branch_id=${created.branchId}`;
        return { ...header(created),defaultPostureMode };
      });
    }
    const main = await createWorld(c.sql,{ ...q,title:q.title ?? invalid(),...ref(c),rphSessionId:c.session! });
    return { ...header(main),title:q.title,realityId:main.activeRealityId,surfaceVoice:q.surfaceVoice ?? "parchment",defaultPostureMode };
  },"terminal"),
  route("GET", world, "owner", empty, async ({ sql, w }) => wire(one(await sql`select * from rpe_v5.rpe_world where world_id=${w} limit 1`))),
  route("PATCH", world, "owner", obj({ title: opt(label), archived: opt(bool()), ...worldFields }), async ({ sql, w }, q) => {
    if (!Object.keys(q).length) invalid();
    return wire(one(await sql`update rpe_v5.rpe_world set title=coalesce(${q.title ?? null},title),
      archived=coalesce(${q.archived ?? null},archived), surface_voice=coalesce(${q.surfaceVoice ?? null},surface_voice),
      default_posture_mode=coalesce(${q.defaultPostureMode ?? null},default_posture_mode),
      default_sovereignty=coalesce(${q.defaultSovereignty ? sql.json(q.defaultSovereignty) : null},default_sovereignty),
      updated_at=${Date.now()},canon_rev=canon_rev+1 where world_id=${w} returning *`));
  }, "main"),
  route("DELETE", world, "owner", obj({ confirmationToken: id }), async ({ sql, w }, q) => {
    if (q.confirmationToken !== w) invalid("Confirm the world you want to delete.");
    return sql.begin(async tx => {
      one(await tx`select 1 from rpe_v5.rpe_world where world_id=${w} for update`);
      const archiveSessions:string[]=[];
      let cursor="";
      for (;;) {
        const sessions=await tx`select branch_id,rph_session_id from rpe_v5.rpe_branch where world_id=${w}
          and branch_id>${cursor} and disposition in ('live','rehearsal','archived') order by branch_id limit 200 for update`;
        archiveSessions.push(...sessions.map(s=>s.rph_session_id));
        if (sessions.length<200) break;
        cursor=sessions.at(-1)!.branch_id;
      }
      await clearBranch(tx,w);
      one(await tx`delete from rpe_v5.rpe_world where world_id=${w} returning world_id`);
      return { worldId:w, archiveSessions:[...new Set(archiveSessions)] };
    });
  }),
  route("GET",openings,"owner",directory,async ({sql,w},q)=>{
    const after=q.cursor && position(q.cursor),limit=q.limit ?? 50;
    const rows=await sql`select * from rpe_v5.rpe_world_opening where world_id=${w}
      ${after ? sql`and (sort_order,opening_id)>(${after.order},${after.id})` : sql``}
      ${q.q ? sql`and strpos(lower(label),lower(${q.q}))>0` : sql``}
      order by sort_order,opening_id limit ${limit+1}`;
    return directoryPage(rows.map(wire),limit,r=>r.sortOrder+":"+r.openingId);
  }),
  route("POST",openings,"owner",obj({ openingId:opt(id),label,modePreset:modes,proseTemplate:str(),...openingFields }),
    async ({sql,w},q) => await createOpening(sql,{ ...q,worldId:w,openingId:q.openingId ?? key() }),"main"),
  route("GET",opening,"owner",empty,async ({sql,w,params:p}) => wire(one(await sql`select * from rpe_v5.rpe_world_opening
    where world_id=${w} and opening_id=${p.openingId} limit 1`))),
  route("PATCH",opening,"owner",obj({ label:opt(label),modePreset:opt(modes),proseTemplate:opt(str()),...openingFields }),
    async ({sql,w,params:p},q) => {
    if (!Object.keys(q).length) invalid();
    const mode=q.modePreset && q.modePreset in preset ? preset[q.modePreset as keyof typeof preset] : q.modePreset;
    return wire(one(await sql`update rpe_v5.rpe_world_opening set label=coalesce(${q.label ?? null},label),
      mode_preset=coalesce(${mode ?? null},mode_preset),prose_template=coalesce(${q.proseTemplate ?? null},prose_template),
      initial_pov_entity_ids=coalesce(${q.initialPovEntityIds ?? null}::text[],initial_pov_entity_ids),
      initial_cast_placements=coalesce(${q.initialCastPlacements ? json(sql,q.initialCastPlacements) : null},initial_cast_placements),
      initial_place_id=coalesce(${q.initialPlaceId ?? null},initial_place_id),initial_clock_ms=coalesce(${q.initialClockMs ?? null},initial_clock_ms),
      sort_order=coalesce(${q.sortOrder ?? null},sort_order) where world_id=${w} and opening_id=${p.openingId} returning *`));
  },"main"),
  route("DELETE",opening,"owner",empty,async ({sql,w,params:p}) => wire(one(await sql`delete from rpe_v5.rpe_world_opening
    where world_id=${w} and opening_id=${p.openingId} returning opening_id`)),"main"),
  route("GET",world+"/branches","owner",directory,async ({sql,w},q)=>{
    const limit=q.limit ?? 50;
    const rows=await sql`select b.*,(select chapter_title from rpe_v5.rpe_chronicle_turn t
      where t.world_id=${w} and t.branch_id=b.branch_id and chapter_title is not null
      order by turn_seq desc limit 1) as chapter_milestone from rpe_v5.rpe_branch b
      where world_id=${w} and disposition not in ('discarded','promoted') and branch_id>${branchKey(w,q.cursor ?? "")}
      ${q.q ? sql`and strpos(lower(label),lower(${q.q}))>0` : sql``} order by branch_id limit ${limit+1}`;
    return directoryPage(rows.map(row=>({...header(branchHeader(row)),storySourceMode:row.story_source_mode,
      chapterMilestone:row.chapter_milestone})),limit,r=>r.branchId);
  }),
  route("GET",world+"/branches/compare","owner",obj({ left:id,right:id }),async ({sql,w},q) =>
    await compareBranches(sql,{ worldId:w,left:branchKey(w,q.left),right:branchKey(w,q.right) }),"terminal"),
  route("POST", world + "/branches", "owner", forkAsk, fork, "main"),
  route("PATCH", branch, "owner", obj({ label: opt(label), pinned: opt(bool()), archived: opt(bool()),
    storySourceMode: opt(storySourceModeSchema) }), async ({ sql, w, b }, q) => {
    if (!Object.keys(q).length) invalid();
    const updated = one(await sql`update rpe_v5.rpe_branch set label=coalesce(${q.label ?? null},label),pinned=coalesce(${q.pinned ?? null},pinned),
      disposition=coalesce(${q.archived == null ? null : q.archived ? "archived" : "live"},disposition),
      story_source_mode=coalesce(${q.storySourceMode ?? null},story_source_mode),updated_at=${Date.now()}
      where world_id=${w} and branch_id=${b} and disposition in ('live','archived') returning branch_id,label,pinned,disposition,story_source_mode,rph_session_id`);
    const { rph_session_id,...row } = updated;
    return { ...wire(row), updateSession:rph_session_id };
  }, "main"),
  route("DELETE", branch, "owner", empty, async ({ sql, w, b }) => sql.begin(async tx => {
    if (shortId(b) === "main") invalid("Delete the world to remove its main branch.");
    one(await tx`select 1 from rpe_v5.rpe_branch where world_id=${w} and branch_id=${b} limit 1 for update`);
    if ((await tx`select 1 from rpe_v5.rpe_branch where world_id=${w} and parent_branch_id=${b} and disposition in ('live','rehearsal','archived') limit 1`).length) conflict();
    await clearBranch(tx, w, b);
    const row = one(await tx`delete from rpe_v5.rpe_branch where world_id=${w} and branch_id=${b} returning rph_session_id`);
    return { branchId:shortId(b), archiveSessions:[row.rph_session_id] };
  })),
  route("GET",branch+"/realities","play",directory,async (caller,q)=>{
    const c=await realityViewer(caller);
    const {sql,viewer}=c,h=await head(c,{}),limit=q.limit ?? 50,seat=viewer.seatId;
    const open=viewer.veilPolicy==="open";
    const visible=open ? sql`` : seat && h.seen.length ? sql`and exists (
      select from (${effective(sql,h.cut,true)}) e where e.reality_id=r.reality_id and not deleted and kind='person'
      and (entity_id=${seat.replace(/^(character|ensemble|understudy|player):/,"")} or state_json->'seatIds' ? ${seat})
      and (state_json->>'presence' in ('present','away') or physical_parent is not null))` : sql`and reality_id=${h.r}`;
    const rows=await sql`select header from (${headers(sql,h.cut)}) r where reality_id>${q.cursor ?? ""} ${visible}
      ${q.q ? sql`and strpos(lower(header->>'label'),lower(${q.q}))>0` : sql``}
      order by reality_id limit ${limit+1}`;
    return slice(rows.map(({header:r})=>open ? {...r,branchId:shortId(c.b)} :
      {realityId:r.realityId,label:r.label,clockEpochMs:r.clockEpochMs,paused:r.clockRateRatio===0,activeScene:h.seen.length<=1 || r.activeScene}),
      limit,r=>r.realityId,h.at,h.r,h.cut.asOfTurnSeq);
  }),
  route("GET",branch+"/realities/:realityId","play",obj({asOfStateSeq:opt(seq),cursor:opt(id),limit:opt(int({minimum:1,maximum:200}))}),async(caller,q)=>{
    const c=await realityViewer(caller,q.asOfStateSeq);
    const h=await head(c,{...q,realityId:c.params.realityId}),limit=q.limit ?? 50,{sql}=c;
    const rows=await sql`select * from (${knownPortals(await playContext(c,h),h,true)}) p where portal_id>${q.cursor ?? ""}
      and (from_reality_id=${h.r} or bidirectional and to_reality_id=${h.r}) order by portal_id limit ${limit+1}`;
    const header=c.viewer.veilPolicy==="open" ? {...h.reality,branchId:shortId(c.b)} :
      {label:h.reality.label,realityId:h.r,clockEpochMs:h.clock,activeScene:h.seen.length<=1 || h.reality.activeScene};
    return {...header,clockMs:h.clock,paused:h.rate===0,asOfStateSeq:h.at,portals:rows.slice(0,limit).map(wire),
      nextCursor:rows[limit]?rows[limit-1].portal_id:null};
  }),
  route("POST",branch+"/realities/:realityId/advance-clock","owner_any_veil",obj({expectedHeadSeq:opt(seq),
    deltaMs:opt(num({minimum:0})),targetClockMs:opt(num()),dryRun:opt(bool())}),async(caller,q)=>{
    const c=await realityViewer(caller);
    const h=await head(c,{realityId:c.params.realityId});
    const target=skipTarget(h.clock,q,true);
    const wr=await write(c,{realityId:h.r,expectedHeadSeq:q.expectedHeadSeq ?? h.n});
    const options={signal:c.signal,executor:blueprintGuestExecutor(c.supervisor,c.signal),conservationGroupId:crypto.randomUUID()};
    const result=await atomic(c.sql,async tx=>{
      const cut=await lockedCut(tx,wr);
      const preview=await previewTimeSkip(tx,cut,h.clock,target,options);
      if (q.dryRun) return {...visiblePreview(c,preview,true),dryRun:true,headSeq:h.n,paused:h.rate===0};
      const clockMs=preview.throughClockMs;
      if (clockMs>h.clock) await settleTimeSkip(tx,cut,h.clock,clockMs,options);
      const expectedHeadSeq=(await readCut(tx,wr)).seq;
      const receipt=await advanceRealityClock(tx,{...wr,expectedHeadSeq,elapsedMs:clockMs-h.clock,direct:true,
        conservationGroupId:options.conservationGroupId});
      return {...receipt,clockMs,paused:h.rate===0,throughClockMs:clockMs,stoppedEarly:preview.stoppedEarly};
    });
    if (!caller.rollbackOnly && !q.dryRun) flightLog.info({...ref(c),area:"turn",event:"reality.clock_advanced",message:"Advanced reality clock",
      data:{realityId:h.r,clockMs:result.throughClockMs,livedDeltaMs:Math.round(result.throughClockMs-h.clock)}});
    return result;
  },"actor"),
  route("POST",branch+"/realities/:realityId/transit","owner_any_veil",obj({expectedHeadSeq:opt(seq),portalId:id,
    actorIds:opt(arr(id,{minItems:1,uniqueItems:true})),entityId:opt(id)}),async(c,q)=>{
    if (!!q.actorIds===!!q.entityId) invalid();
    const h=await head(c,{realityId:c.params.realityId}),p=await portalAt(c.sql,h.cut,q.portalId) ?? missing();
    const destination=p.fromRealityId===h.r ? p.toRealityId : p.fromRealityId;
    const wr=await write(c,{realityId:h.r,expectedHeadSeq:q.expectedHeadSeq ?? h.n});
    return c.sql.begin(async tx=>{
      const conservationGroupId=crypto.randomUUID(),legs=[];
      let expectedHeadSeq=h.n;
      const actors=q.actorIds ?? [q.entityId!];
      for (const entityId of actors) {
        const leg=await transitCrossReality(tx,{...wr,entityId,expectedHeadSeq,portalId:q.portalId,conservationGroupId,
          activateDestination:h.reality.activeScene && entityId===actors.at(-1)});
        legs.push(leg);
        expectedHeadSeq=leg.headSeq;
      }
      return {...legs[0],headSeq:legs.at(-1)!.headSeq,destinationRealityId:destination,receiptIds:legs.map(l=>l.receiptId)};
    });
  },"actor"),
  route("POST",branch+"/realities","owner_any_veil",obj({ ...revision,label,sourceKind:opt(oneOf(["world_revision","turn_snapshot_copy","blank_pocket"])),
    sourceWorldId:opt(id),sourceRevisionId:opt(id),sourceTurnSeq:opt(seq),clockMs:opt(num()),clockEpochMs:opt(num()),clockRateRatio:opt(num({minimum:0})),
    activeScene:opt(bool()),linkedWorldId:opt(id) }),async (c,{ expectedHeadSeq,clockMs,...q }) => {
    if (clockMs!=null && q.clockEpochMs!=null && clockMs!==q.clockEpochMs) invalid();
    const reality = { ...q,realityId:q.realityId ?? key(),sourceKind:q.sourceKind ?? "blank_pocket" as const,
      sourceWorldId:q.sourceWorldId ?? c.w,clockEpochMs:q.clockEpochMs ?? clockMs ?? 0,clockRateRatio:q.clockRateRatio ?? 1,activeScene:q.activeScene ?? false };
    return { ...await createReality(c.sql,{ ...await write(c,{expectedHeadSeq}),reality }),...reality };
  }),
  route("PATCH",branch+"/realities/:realityId","owner_any_veil",obj({ expectedHeadSeq:opt(seq),label:opt(label),clockRateRatio:opt(num({minimum:0})),
    activeScene:opt(bool()),linkedWorldId:opt(id) }),async (c,{ expectedHeadSeq,...changes }) =>
    await updateReality(c.sql,{ ...await write(c,{ expectedHeadSeq,realityId:c.params.realityId }),changes })),
  route("GET", branch + "/sovereignty", "owner", empty, async ({ sql, w, b }) => {
    const r = one(await sql`select sovereignty_profile,forged_sovereignty from rpe_v5.rpe_branch join rpe_v5.rpe_world using(world_id)
      where world_id=${w} and branch_id=${b} limit 1`);
    return { ...r.sovereignty_profile, forgedSovereignty: r.forged_sovereignty };
  }),
  route("PUT",branch+"/sovereignty","owner",sovereigntyProfileSchema,async (c,q) => ({
    master:q.master,sovereigntyProfile:q,
    ...await commitKernelMutation(c.sql,{ ...await write(c,{}),opKind:"sovereignty",sovereignty:q }),
  }),"main"),
  route("POST",branch+"/rehearsals","owner",rehearsal,fork,"main"),
  route("GET",take+"/diff","owner",empty,async c => await compareBranches(c.sql,{ worldId:c.w,left:c.b,right:(await rehearsalHead(c)).branchId })),
  route("POST",take+"/promote","owner",promoteAsk,async (c,q) => await settle(c,"promote",q),"main"),
  route("POST",take+"/discard","owner",empty,async c => await settle(c,"discard"),"main"),
  route("POST",take+"/keep-discoveries","owner",discoveries,async (c,q) => await settle(c,"keep",q)),
];
