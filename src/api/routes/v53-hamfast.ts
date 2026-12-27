// API §13.1, CORE §§15.1–3. Branch controls and bounded projections.
// Reading an actor's context never opens a standing conversation or a guest.
import { arr, bool, int, nullable, obj, opt, oneOf, str } from "@earendil-works/pi-schema";
import { guidanceRevision } from "../../guidance/revision";
import { resolveArtifact, shipped } from "../../guidance/artifacts";
import { castColorDistance } from "../../kernel/ddl/colors-v53";
import { castRoster } from "./world-cast-wiki";
import { effective, visibleTurn, type Cut } from "../../kernel/cow/read";
import { nativePresencePolicySchema, pacingPostureSchema, type PacingPosture } from "../../kernel/types";
import { readFourLensMindSheet } from "../../minds/membrane";
import { beliefRows, episodes } from "../../minds/tiers";
import { mergeActor } from "../../minds/merge";
import { storedSeat } from "../../minds/tiers/seat";
import { lineage } from "../../minds/tiers/access";
import { actorMaterial, currentDock } from "../../pipeline/blueprints";
import { roster } from "../../pipeline/company/workflows";
import { materialize } from "../../pipeline/phase-a/material";
import { roles } from "../../pipeline/phase-a/standing";
import { SEAT_EPISTEMIC_MATRIX } from "../../pipeline/seats";
import { auditCharacterMembrane } from "../../pipeline/zones";
import { batchTriage, bulkTriage } from "../../wiki/compiler/triage";
import { branch, change, denied, empty, head, id, invalid, missing, one, page, ref, route, seq, slice, write,
  type Context, type Route } from "../server/wire";
import { pov as initialPov } from "../server/blueprint";
import { visibleEntities } from "./perception";
import { castInline, inlineMembraneKeys } from "../actions/projection";
import { effortDocument, EffortLocked } from "../actions/actions";

const cast=branch+"/cast/:actorId",quarantine=branch+"/guidance/quarantine";
const peek=opt(oneOf(["true","false"])),paging={cursor:page.cursor,limit:page.limit};
const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
function seat(c:Context) {
  return c.viewer.seatId?.replace(/^(character|understudy|ensemble):/,"");
}
function full(c:Context,peek?:string) {
  const owner=c.viewer.authenticated && c.viewer.principalKind==="owner";
  if (peek==="true" && !owner) denied();
  return owner && (peek==="true" || c.viewer.veilPolicy==="open" && !c.viewer.seatId);
}
function inspection(c:Context) {
  if (!c.viewer.authenticated || c.viewer.principalKind!=="owner") denied();
  return {...c.viewer,branchId:c.b,seatId:undefined,veilPolicy:"open" as const};
}

export async function branchPov(c:Context) {
  const row=one(await c.sql`select active_pov_entity_id,pacing_posture,head_seq from rpe_v5.rpe_branch
    where world_id=${c.w} and branch_id=${c.b} and disposition in ('live','rehearsal') limit 1`);
  if (c.viewer.principalKind==="seat_player" && !seat(c)) denied();
  const activePovEntityId:string|null=seat(c) ?? row.active_pov_entity_id ?? await initialPov(c,(await head(c,{})).cut) ?? null;
  return {activePovEntityId,pacingPosture:row.pacing_posture as PacingPosture,headSeq:Number(row.head_seq)};
}

async function patchPov(c:Context,q:{activePovEntityId?:string;pacingPosture?:PacingPosture;expectedHeadSeq?:number}) {
  const {activePovEntityId:actor,pacingPosture}=q;
  if (!actor && !pacingPosture) invalid("Choose a point of view or pacing posture.");
  if (c.viewer.principalKind!=="owner" || seat(c) && actor && actor!==seat(c)) denied();
  return change(c,q,async tx=>{
    if (actor) {
      const {cut}=await head(c,{},tx);
      one(await tx`select 1 from (${effective(tx,cut,{kind:"person"},actor)}) p where not deleted and standing<>'retired' limit 1`);
    }
    const result=one(await tx`update rpe_v5.rpe_branch set active_pov_entity_id=coalesce(${actor ?? null},active_pov_entity_id),
      pacing_posture=coalesce(${pacingPosture ?? null},pacing_posture) where world_id=${c.w} and branch_id=${c.b}
      returning active_pov_entity_id,pacing_posture`);
    return {activePovEntityId:result.active_pov_entity_id,pacingPosture:result.pacing_posture};
  });
}

async function quickDock(c:Context) {
  const started=performance.now();
  const current=!seat(c) && c.viewer.principalKind==="owner" ? await currentDock(c.sql,ref(c)) : undefined;
  const {pov,data,clock}=current ?? await (async()=>{
    const [pov,h]=await Promise.all([branchPov(c),head(c,{})]);
    return {pov,clock:h.clock,data:await actorMaterial(c.sql,h.cut,pov.activePovEntityId ?? "")};
  })();
  const {placeName,weather,spendableCash,cardAlert,vehicle,unreadComms,conditions,urgentVows,badges}=data;
  c.owner?.flightLog?.info({...ref(c),area:"turn",event:"pov.quick_dock",message:"Read the active point of view.",
    durationMs:performance.now()-started,data:{mounted:badges.length}});
  return {...pov,location:placeName,weather,clockEpochMs:clock,spendableCash,cardAlert,vehicle:vehicle ?? null,
    unreadComms,conditions,urgentVows,workspaceBadges:badges,storyDate:data.storyDate,
    offices:data.offices,workspaceTitles:data.workspaceTitles,customPressures:data.customPressures,
    quickDockTiles:data.quickDockTiles,sceneHeaderSlots:data.sceneHeaderSlots};
}

// API §§1.3, 13.1. A seat grant or Keyhole stays pinned to that person.
// The branch POV is mutable. For an unbound historical read use the winning
// take's player, then the original player markers at that cut (CORE §15.1).
async function dossierPov(c:Context,cut:Cut):Promise<string> {
  if (!cut.historical) return (await branchPov(c)).activePovEntityId ?? denied();
  const {sql}=c;
  let actor=seat(c)?.replace(/^player:/,"");
  if (!actor) {
    if (c.viewer.principalKind!=="owner") denied();
    const [turn]=await sql`select coalesce(t.player_channels->>'authorSeatId',k.provenance->>'playerSeatId',
        z.scene_focalizer_actor_id) actor
      from (${visibleTurn(sql,cut)}) v join rpe_v5.rpe_chronicle_turn t
        on t.world_id=${c.w} and t.branch_id=v.branch_id and t.turn_seq=v.turn_seq
      join rpe_v5.rpe_chronicle_take k on k.world_id=t.world_id and k.branch_id=v.branch_id
        and k.turn_seq=v.turn_seq and k.take_id=v.active_take_id
      left join rpe_v5.rpe_chronicle_beat z on z.world_id=k.world_id and z.branch_id=k.branch_id
        and z.turn_seq=k.turn_seq and z.take_id=k.take_id and z.beat_index=0 limit 1`;
    actor=turn?.actor?.replace(/^(character|understudy|ensemble|player):/,"");
  }
  const [person]=await sql`select entity_id from (${effective(sql,cut,{kind:"person"},actor)}) p
    where not deleted ${actor ? sql`` : sql`and (state_json#>>'{attributes,pov}'='true' or state_json#>>'{attributes,playing}'='user')`}
    order by (state_json#>>'{attributes,pov}'='true') desc nulls last,entity_id limit 1`;
  return person?.entity_id ?? denied();
}

async function dossier(c:Context,q:{peek?:string;cursor?:string;limit?:number;knowledgeCursor?:string;q?:string;
  asOfStateSeq?:number;asOfTurnSeq?:number}) {
  const inspect=full(c,q.peek),actorId=c.params.actorId,{sql}=c;
  const h=await head(c,q),key={...ref(c),realityId:h.r,asOfStateSeq:h.at};
  if (!inspect) {
    const pov=await dossierPov(c,h.cut);
    const view={...c,viewer:{...c.viewer,veilPolicy:"down" as const,seatId:pov}};
    const person=one(await sql`select display_name from (${visibleEntities(view,h,actorId,"person")}) p limit 1`);
    const limit=q.limit ?? 50;
    if (q.cursor && !uuid.test(q.cursor)) invalid("Invalid memory cursor.");
    // Shared recollections are always the viewer's wording. The subject's
    // feelings, interpretation and desk never enter this projection.
    const [self,memories]=await Promise.all([storedSeat(sql,{...key,actorId:pov}),sql`with ${lineage(sql,key)}
      select mine.episode_id,mine.summary_md from (${episodes(sql,key,pov)}) mine
      where mine.episode_id>${q.cursor ?? "00000000-0000-0000-0000-000000000000"}::uuid
        and mine.mode in ('witnessed','overheard') and exists (select from (${episodes(sql,key,actorId)}) theirs
          where theirs.mode in ('witnessed','overheard') and mine.source_receipt_ids && theirs.source_receipt_ids)
      order by mine.episode_id limit ${limit+1}`]);
    const edge=self?.geologicalSelf.standingGraph[actorId];
    return {actorId,asOfStateSeq:h.at,identity:{displayName:person.display_name},
      subjectiveRelationships:edge ? [{summary:edge.summary,affection:edge.affection,trust:edge.trust,leverage:edge.leverage}] : [],
      sharedMemories:memories.slice(0,limit).map(row=>({memoryId:row.episode_id,subjectiveText:row.summary_md})),
      nextCursor:memories.length>limit ? memories[limit-1].episode_id : null};
  }
  const [person,sheet,config]=await Promise.all([
    sql`select canonical_name from (${effective(sql,h.cut,{kind:"person"},actorId)}) p where not deleted limit 1`,
    readFourLensMindSheet(sql,{...key,actorId,callerPrincipal:inspection(c),veilState:"open",limit:q.limit,
      cursor:q.cursor,knowledgeCursor:q.knowledgeCursor,q:q.q}),storedSeat(sql,{...key,actorId})]);
  const {privateDesk,...activeMind}=sheet.rightNow,identity=config?.geologicalSelf ?? missing();
  return {actorId,asOfStateSeq:h.at,identity:{displayName:one(person).canonical_name,voiceFingerprint:identity.voiceFingerprint,
      persona:config?.playerPersona,speakerColor:config?.speakerColorOklch,presence:sheet.inTheWorld},
    geologicalSelf:identity,competenceEnvelope:config!.competenceEnvelope,tier1:config!.workingSlots,livedElapsedMs:config!.livedElapsedMs,
    activeMind,subjectiveRelationships:identity.standingGraph,knowledge:sheet.whatTheyKnow,
    livedMemories:{...sheet.whatTheyRemember,privateDesk}};
}

async function preview(c:Context,q:{peek?:string}) {
  if (!full(c,q.peek)) denied();
  const {cut}=await head(c,{}),actorId=c.params.actorId;
  const person=one(await roster(c.sql,ref(c),[],[actorId],cut.seq)),role=person.role;
  const guidance=async(path:string)=>{
    const base=await shipped(c.owner!.providers.workspace,path);
    const part=await resolveArtifact(c.sql,c.w,cut,path,base);
    if (!part || part.off) missing();
    return part.content;
  };
  const spec=Bun.YAML.parse(await guidance(".agents/"+role+"/tools.yml")) as {tools:string[]};
  const allowed=SEAT_EPISTEMIC_MATRIX[roles[role]].tools;
  const tools=spec.tools.filter(t=>t!=="bp_invoke" && t!=="write_reply" && allowed.includes(t) && (role!=="understudy" || person.mode!=="off" &&
    (person.mode!=="mind" || ["canon_read","recall","desk_read","cast_objection"].includes(t))));
  const {prompt,castStakes,arrival}=await materialize(c.sql,{...ref(c),guidance},"character:"+actorId,role,"",false,
    tools,JSON.stringify({...spec,tools}),undefined,person,person.placeId);
  const zones=Object.fromEntries(prompt.breakdown.map(z=>["z"+z.zone,{tokens:z.estimatedTokens,
    percentage:prompt.totalEstimatedTokens ? 100*z.estimatedTokens/prompt.totalEstimatedTokens : 0}]));
  const blocks=[...prompt.systemBlocks.filter(b=>b.zone<2),...prompt.workingSetBlocks,...prompt.volatileBlocks];
  const inline=Object.entries(castInline).filter(([name])=>tools.includes(name));
  const membraneAudit=auditCharacterMembrane([...blocks.map(b=>b.text),JSON.stringify(Object.fromEntries(inline))].join("\n"));
  // The prose vocabulary alone does not include every host-only key.
  membraneAudit.fourthWallHits=[...new Set([...membraneAudit.fourthWallHits,...inline.flatMap(([,schema])=>inlineMembraneKeys(schema))])];
  return {actorId,zones,totalTokens:prompt.totalEstimatedTokens,sections:{"cast-stakes":castStakes,"z3.beat.0":arrival},membraneAudit};
}

async function whoKnows(c:Context,q:{peek?:string;receiptId?:string;artifactId?:string;wikiSlug?:string;claimId?:string;
  cursor?:string;limit?:number}) {
  if (!full(c,q.peek)) denied();
  if ([q.receiptId,q.artifactId,q.wikiSlug,q.claimId].filter(Boolean).length!==1) invalid("Choose one fact to inspect.");
  if (q.receiptId && !uuid.test(q.receiptId)) invalid("Invalid receiptId.");
  const {sql}=c,h=await head(c,{}),limit=q.limit ?? 50;
  const key={...ref(c),realityId:h.r,asOfStateSeq:h.at};
  const evidence=q.receiptId ? sql`${q.receiptId}::uuid=any(e.source_receipt_ids)` :
    q.artifactId ? sql`e.source_artifact_id=${q.artifactId}` :
    q.claimId ? sql`e.root_claim_id=${q.claimId}` : sql`${"wiki:"+q.wikiSlug}=any(e.entity_refs)`;
  const direct=q.wikiSlug ? sql`b.subject_kind='wiki' and b.subject_id in (${q.wikiSlug},${"wiki:"+q.wikiSlug})` :
    q.claimId ? sql`b.root_claim_id=${q.claimId} or b.belief_rev_id::text=${q.claimId}` : sql`false`;
  const rows=await sql`with ${lineage(sql,key)}, people as materialized (
      select entity_id,canonical_name from (${effective(sql,h.cut,{kind:"person"})}) p where not deleted and standing <> 'retired'
        and entity_id>${q.cursor ?? ""} order by entity_id limit ${limit+1}
    ), matching as materialized (
      select e.actor_id,e.mode,e.episode_id from (${episodes(sql,key)}) e join people p on p.entity_id=e.actor_id where ${evidence}
    )
    select p.entity_id,p.canonical_name,case
      when facts.mistaken then 'Believes False Version'
      when facts.uncertain then 'Suspects'
      when facts.firsthand or memory.witnessed then 'Witnessed'
      when facts.informed or memory.told then 'Told'
      when facts.other or memory.possible then 'Suspects'
      else 'Unaware' end as knowledge
    from people p cross join lateral (
      select bool_or(mode in ('witnessed','overheard')) witnessed,bool_or(mode in ('told_by','ingested')) told,
        bool_or(mode in ('rumor','dreamed')) possible,array_agg(episode_id) sources from matching m where m.actor_id=p.entity_id
    ) memory cross join lateral (
      select bool_or(b.stance in ('deceived','rationalizing') or b.retcon_disposition='permitted_character_error') mistaken,
        bool_or(b.stance in ('suspects','doubts','conflicted') or b.epistemic_mode in ('inferred','dreamed')) uncertain,
        bool_or(b.epistemic_mode='firsthand') firsthand,bool_or(b.epistemic_mode in ('hearsay','testimony')) informed,
        count(*)>0 other
      from (${beliefRows(sql,sql`p.entity_id`)}) b where (${direct}) or b.supporting_episode_ids && memory.sources
    ) facts order by p.entity_id limit ${limit+1}`;
  return {items:rows.slice(0,limit).map(row=>({actorId:row.entity_id,displayName:row.canonical_name,knowledge:row.knowledge})),
    nextCursor:rows.length>limit ? rows[limit-1].entity_id : null,asOfStateSeq:h.at};
}

function quarantineScope({sql,w,b}:Context) {
  return sql`(layer,world_id,branch_id) in (('global','',''),('world',${w},''),('branch',${w},${b}))`;
}
async function quarantined(c:Context,q:{limit?:number;cursor?:string;q?:string;includeContent?:string}) {
  if (q.cursor && !uuid.test(q.cursor)) invalid("Invalid quarantine cursor.");
  const {sql}=c,h=await head(c,{}),limit=q.limit ?? 50,query=q.q?.trim(),include=q.includeContent==="true";
  const rows=await sql`with matches as (
    select artifact_id from rpe_v5.rpe_guidance_artifact where ${quarantineScope(c)} and not deleted and off_flag
      and quarantine_reason='legacy_v3_tool_override' and rel_path !~* '^[.]agents/.*/config[.]ya?ml$'
      ${query ? sql`and strpos(lower(concat_ws(' ',rel_path,layer,mode,quarantine_reason)),lower(${query}))>0` : sql``}
    ), page as (select artifact_id from matches ${q.cursor ? sql`where artifact_id>${q.cursor}::uuid`:sql``}
      order by artifact_id limit ${limit+1})
    select total,a.artifact_id,a.layer,a.rel_path,a.mode,a.quarantine_reason,a.quarantined_at,octet_length(a.content) bytes
      ${include ? sql`,a.content`:sql``}
    from (select count(*)::int total from matches) n left join page p on true
      left join rpe_v5.rpe_guidance_artifact a on a.artifact_id=p.artifact_id order by a.artifact_id limit ${limit+1}`;
  const entries=await Promise.all(rows.filter(r=>r.artifact_id).map(async(r,i)=>{
    const item={artifactId:r.artifact_id,layer:r.layer,relPath:r.rel_path,mode:r.mode,
      quarantineReason:r.quarantine_reason,quarantinedAt:Number(r.quarantined_at),bytes:r.bytes};
    if (!include || i>=limit) return item;
    const shippedContent=await shipped(c.owner!.providers.workspace,r.rel_path);
    return {...item,archivedContent:r.content,shippedContent,shippedMissing:shippedContent===null};
  }));
  const {items,nextCursor}=slice(entries,limit,r=>r.artifactId,h.at,h.r,h.cut.asOfTurnSeq);
  return {total:rows[0].total,items,nextCursor};
}

async function colorCheck(c:Context,q:{actorId?:string;candidateHex:string}) {
  const {sql}=c,h=await head(c,{}),thresholdPrincipal=15,thresholdSupporting=8;
  const {cte}=await castRoster(c,h,true);
  const collisions:{actorId:string;displayName:string;tier:string;inCurrentScene:boolean;deltaE:number}[]=[];
  let after="",minDeltaE=Infinity;
  for (;;) {
    c.signal.throwIfAborted();
    const page=await sql`with ${cte}
      select distinct on (entity_id) entity_id,display_name,seat_tier,speaker_color,in_current_scene
      from ranked where not retired and entity_id>${after} and entity_id<>${q.actorId ?? ""} and speaker_color is not null
      order by entity_id,in_current_scene desc,(reality_id=${h.r}) desc,reality_id limit 200`;
    for (const row of page) {
      after=row.entity_id;
      const deltaE=castColorDistance(q.candidateHex,row.speaker_color);
      if (deltaE==null) continue;
      minDeltaE=Math.min(minDeltaE,deltaE);
      if (deltaE<(row.seat_tier==="principal" || row.in_current_scene ? thresholdPrincipal : thresholdSupporting))
        collisions.push({actorId:row.entity_id,displayName:row.display_name,tier:row.seat_tier,
          inCurrentScene:row.in_current_scene,deltaE});
    }
    if (page.length<200) break;
  }
  return {ok:!collisions.length,minDeltaE:Number.isFinite(minDeltaE) ? minDeltaE : 100,
    thresholdPrincipal,thresholdSupporting,collisions:collisions.sort((a,b)=>a.deltaE-b.deltaE)};
}

async function restore(c:Context,q:{mode:"append"|"replace"}) {
  const {artifactId}=c.params;
  if (!uuid.test(artifactId)) invalid("Invalid artifactId.");
  return c.sql.begin(async tx=>{
    const row=one(await tx`select rel_path,quarantine_reason from rpe_v5.rpe_guidance_artifact
      where artifact_id=${artifactId} and ${quarantineScope(c)} and not deleted limit 1 for update`);
    // The legacy tool archive cannot switch on a seat or profile document.
    if (effortDocument(row.rel_path)) throw new EffortLocked();
    if (row.quarantine_reason!=="legacy_v3_tool_override") missing();
    // Keep the original timestamp as the explicit restoration marker.
    const restored=one(await tx`update rpe_v5.rpe_guidance_artifact set mode=${q.mode},off_flag=false,quarantine_reason=null,
      updated_at=greatest(updated_at+1,${Date.now()}) where artifact_id=${artifactId} and off_flag returning updated_at`);
    // The artifact trigger advances this counter exactly once per transaction.
    return {artifactId,relPath:row.rel_path,mode:q.mode,restored:true,restoredAt:Number(restored.updated_at),
      guidanceRevision:await guidanceRevision(tx)};
  });
}

export const hamfastRoutes:Route[]=[
  route("POST",cast+"/merge-into/:targetActorId","owner_any_veil",obj({
    dryRun:opt(bool()),expectedHeadSeq:opt(seq),realityId:opt(id),
  }),async(c,q)=>{
    const request=await write(c,q);
    return mergeActor(c.sql,{...request,source:c.params.actorId,target:c.params.targetActorId,dryRun:q.dryRun},
      {...ref(c),realityId:request.realityId!,principal:inspection(c),veilState:"open"});
  },"actor"),
  route("POST",branch+"/wiki/articles/batch-triage","owner_any_veil",obj({
    salienceRank:opt(int({minimum:1,maximum:1000})),slugs:arr(id,{minItems:1,maxItems:100,uniqueItems:true}),collectionId:opt(nullable(id)),
    epistemicTier:opt(oneOf(["objective_truth","behind_the_curtain","character_perspective","retcon_fence","meta_secret","shared_belief"])),
    tier2Subfacet:opt(oneOf(["atmosphere_voice","locked_mystery_twist"])),
    tier3Scope:opt(obj({holderActorIds:opt(arr(id)),mode:opt(str())})),
    presencePolicy:opt(oneOf(["always","on_stage","keyword","manual","always_active","when_connected_to_scene","reference_only"])),
    boundEntityIds:opt(arr(id)),needsPublicReview:opt(bool()),retireLegacyTriggers:opt(bool()),expectedHeadSeq:opt(seq),realityId:opt(id),
  }),async(c,q)=>{
    const h=await head(c,q);
    return batchTriage(c.sql,{...ref(c),realityId:h.r,principal:inspection(c),veilState:"open"},
      {...q,expectedHeadSeq:q.expectedHeadSeq ?? h.n,worldClockMs:h.clock});
  },"actor"),
  route("GET",branch+"/pov","play",empty,branchPov),
  route("PATCH",branch+"/pov","play",obj({activePovEntityId:opt(id),pacingPosture:opt(pacingPostureSchema),expectedHeadSeq:opt(seq)}),patchPov),
  route("GET",branch+"/pov/quick-dock","play",empty,quickDock),
  route("GET",cast+"/mind-dossier","play",obj({...paging,peek,knowledgeCursor:page.cursor,q:opt(str()),
    asOfStateSeq:page.asOfStateSeq,asOfTurnSeq:page.asOfTurnSeq}),dossier),
  route("GET",cast+"/waking-context-preview","owner_any_veil",obj({peek}),preview),
  route("POST",branch+"/epistemics/who-knows","owner_any_veil",
    obj({...paging,peek,receiptId:opt(id),artifactId:opt(id),wikiSlug:opt(str()),claimId:opt(id)}),whoKnows,"main"),
  route("POST",branch+"/wiki/collections/:collectionId/bulk-triage","owner_any_veil",
    obj({action:oneOf(["enable_book","archive_book","clear_review_queue","bulk_set_tier","bulk_set_presence_policy"]),
      tier:opt(oneOf(["objective_truth","meta_secret","shared_belief"])),presencePolicy:opt(nativePresencePolicySchema),
      expectedHeadSeq:opt(seq)}),async(c,q)=>{
      const h=await head(c,{}),pov=await branchPov(c);
      const [actor]=pov.activePovEntityId ? await c.sql`select place_id from
        (${effective(c.sql,h.cut,false,pov.activePovEntityId)}) p where not deleted limit 1` : [];
      return bulkTriage(c.sql,{...ref(c),realityId:h.r,principal:inspection(c),veilState:"open"},
        {...q,collectionId:c.params.collectionId,expectedHeadSeq:q.expectedHeadSeq ?? h.at,
          worldClockMs:h.clock,turnSeq:h.cut.asOfTurnSeq+1,placeId:actor?.place_id});
    }),
  route("POST",branch+"/cast/color-check","owner",
    obj({actorId:opt(id),candidateHex:str({pattern:"^#[a-fA-F0-9]{6}$"})}),colorCheck,"main"),
  route("GET",quarantine,"owner_any_veil",obj({...paging,q:opt(str({maxLength:512})),includeContent:peek}),quarantined),
  route("POST",quarantine+"/:artifactId/restore","owner_any_veil",obj({mode:oneOf(["append","replace"])}),restore),
];
