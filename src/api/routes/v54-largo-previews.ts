// CORE §§17.4–5, API §15.4. Simulate a pinned scene without opening a
// standing conversation, publishing an activation trace or running a turn.
import { arr, bool, int, obj, oneOf, opt, str, union, type Static } from "@earendil-works/pi-schema";
import { compileZonedPrompt } from "rp-harness";
import { logicalPath, overrides, resolveArtifact, resolveParts, shipped, type Part } from "../../guidance/artifacts";
import { companyRole, filePins, pinnedText, parseStudio, reminderPath, reminderRoles, studioPath, visibleDocument } from "../../guidance/studio";
import { castText } from "../../guidance/world";
import { packV54 } from "../../blueprints";
import { readBlueprintMounts } from "../../blueprints/sdk/store";
import { artifactAt } from "../../kernel/artifacts";
import { lockRevisions } from "../../kernel/entities/locks";
import { listPromises } from "../../kernel/promises";
import { getPlaceFloorPlan } from "../../kernel/spatial";
import type { CharacterGender, Pose } from "../../kernel/types";
import { effective, lineage as slices, storedCharacterGender } from "../../kernel/cow/read";
import { readPrivateDeskDoc } from "../../minds/desk";
import { listPendingSensoryReceipts, sensoryDescription } from "../../minds/membrane";
import { renderCastStakes } from "../../minds/salience";
import { recallMemories } from "../../minds/tiers";
import { lineage } from "../../minds/tiers/access";
import { storedSeat } from "../../minds/tiers/seat";
import { actorMaterial, material, translateMaterialPressuresForActor } from "../../pipeline/blueprints";
import { directiveDefault, loadWorkflow, roster, type Participant } from "../../pipeline/company/workflows";
import { buildCastWakePayload, canonRevisions, priorSensoryTurns } from "../../pipeline/phase-a/material";
import { routeTurn } from "../../pipeline/phase-a";
import { resolveSeat, roles } from "../../pipeline/phase-a/standing";
import { storedBeats, visibleTurn } from "../../pipeline/phase-a/store";
import { extractAndStripThoughtSpans, parseFiveChannelInput } from "../../pipeline/prose";
import { SEAT_EPISTEMIC_MATRIX } from "../../pipeline/seats";
import { auditCharacterMembrane, compileSeatPrompt } from "../../pipeline/zones";
import { curateActivatedCanon, estimatedTokens, readWikiSettings, simulateBeatActivation } from "../../wiki/activation";
import { entryEnabled, revisions, visibleDoc } from "../../wiki/compiler/articles";
import { applyContinuity, readRetconFences } from "../../wiki/compiler/fences";
import { inEnabledCollection, shelf } from "../../wiki/modules";
import { lineage as wikiLineage, viewer, type WikiScope } from "../../wiki/search/scope";
import { castInline, inlineMembraneKeys } from "../actions/projection";
import { list as connections } from "../acp/connections";
import { turnsFor } from "../server/active-turns";
import { defaultSavedModel } from "../server/history";
import { pov } from "../server/blueprint";
import { branch, denied, head, id, invalid, missing, one, page, ref, route, type Context, type Head, type Route } from "../server/wire";
import { playContext, sensoryField, visibleEntities } from "./perception";

export const contextPreviewAsk=obj({placeId:opt(id),presentEntityIds:opt(arr(id)),sampleText:opt(str()),
  worldClockMs:opt(int()),asOfStateSeq:page.asOfStateSeq,cursor:page.cursor,limit:page.limit,peek:opt(union([bool(),oneOf(["true","false"])]))});
type Scene=Static<typeof contextPreviewAsk>;
const companySlugs=["author","gm","co-gm","stage-director","narrator","keeper","clerk"] as const;
export const companyPreviewRoles=[...companySlugs,...companySlugs.map(slug=>roles[slug])];
export function companyPreviewSlug(name:string) {
  return companySlugs.find(slug=>slug===companyRole(name)) ?? invalid("Select a Company seat.");
}
function inspect(c:Context,q:Scene) {
  c.signal.throwIfAborted();
  if (!c.viewer.authenticated || c.viewer.principalKind!=="owner" ||
    (q.peek!==true && q.peek!=="true" && (c.viewer.veilPolicy!=="open" || c.viewer.seatId))) denied();
}

async function guidanceFor(c:Context,h:Head,role:keyof typeof roles,person?:Participant) {
  const files:{relPath:string;layer:string;mode:string;bytes:number}[]=[];
  const root=c.owner?.providers.workspace ?? c.workspace ?? missing();
  const company=companyRole(role),agent=".agents/"+role+"/",system=agent+"system-prompt.md";
  const pins=await c.sql.begin(tx=>filePins(tx,c.w,c.b));
  const pinned=[...pins].filter(([,seats])=>seats.includes(role)).map(([path])=>path);
  const pillars=["WORLD","BOUNDARIES","WRITING","SIMULATION","SHOWRUNNER_NOTES"]
    .map(name=>"chat-defaults/"+name+".md").filter(path=>company && visibleDocument(path,company,[]) &&
      !pins.get(logicalPath(path))?.length);
  const paths=[...new Set([system,agent+"tools.yml",...pinned,...pillars,
    ...company ? [studioPath,reminderPath] : [".prompts/cast-stakes.md"]])];
  const {sql}=c;
  const [base,parts]=await Promise.all([Promise.all(paths.map(path=>shipped(root,path))),
    sql<(Part & {path:string})[]>`select path,layer,content,off,mode from
      (${overrides(sql,c.w,h.cut,paths)}) resolved limit ${paths.length*3}`]);
  c.signal.throwIfAborted();
  const contents=new Map(paths.map((path,i)=>[path,resolveParts(path,parts.filter(r=>r.path===logicalPath(path)),base[i])]));
  const read=(relPath:string,optional=false)=>{
    const part=contents.get(relPath);
    if (!part || part.off) return optional ? "" : missing();
    if (!files.some(f=>f.relPath===relPath))
      files.push({relPath,layer:part.layer,mode:part.mode,bytes:Buffer.byteLength(part.content)});
    return part.content;
  };
  const extra=pinned.flatMap(path=>{
    const part=contents.get(path);
    const text=part && !part.off && pinnedText(path,part.content,role);
    if (!text) return [];
    read(path);
    return [text];
  });
  const roleGuidance=[read(system),...extra].filter(Boolean).join("\n\n"),yaml=read(agent+"tools.yml");
  const template=person ? read(".prompts/cast-stakes.md") : "";
  const [world,boundaries,writing,simulation,showrunnerNotes]=["WORLD","BOUNDARIES","WRITING","SIMULATION","SHOWRUNNER_NOTES"]
    .map(name=>"chat-defaults/"+name+".md").map(path=>pillars.includes(path) ? read(path,true) : "");
  const profile=company ? read(studioPath,true) : "";
  const studio=profile ? parseStudio(profile) : {slots:[]};
  const closingCraftReminder=company && reminderRoles(studio).includes(company) ? read(reminderPath,true) : undefined;
  const spec=Bun.YAML.parse(yaml) as {tools:string[]};
  const allowed=SEAT_EPISTEMIC_MATRIX[roles[role]].tools;
  const tools=spec.tools.filter(t=>allowed.includes(t) && (!person || t!=="bp_invoke" && t!=="write_reply" &&
    (role!=="understudy" || person.mode!=="off" && (person.mode!=="mind" ||
      ["canon_read","recall","desk_read","cast_objection"].includes(t)))));
  return {roleGuidance,world,boundaries,writing,simulation,showrunnerNotes,studio,closingCraftReminder,tools,template,
    effectiveGuidanceFiles:files.sort((a,b)=>a.relPath.localeCompare(b.relPath)),toolSchema:JSON.stringify({...spec,tools})};
}

async function authorNotes(c:Context,h:Head) {
  const {sql}=c,turn=h.cut.asOfTurnSeq;
  const [privateNote,parts]=await Promise.all([turn ? readPrivateDeskDoc(sql,{...ref(c),realityId:h.r,asOfStateSeq:h.at,
    actorId:"lead",callerRole:"Author",callerSeatId:"lead",docPath:"layer-4/unplayed-horizon-"+turn+".md"}) : undefined,
    sql`select rel_path,content_inline from (select distinct on (a.rel_path) a.rel_path,a.content_inline,a.deleted,a.state_seq
        from (${slices(sql,h.cut)}) s join rpe_v5.rpe_workspace_artifact a using(branch_id)
        where a.world_id=${c.w} and a.scope_kind='window_desk' and a.state_seq<=s.max_seq
          and (a.metadata_jsonb->>'windowName' in ('author-notebook','author/notebook')
            or a.rel_path like 'windows/author-notebook/%' or a.rel_path like 'windows/author/notebook/%')
        order by a.rel_path,s.ord desc,a.state_seq desc) a where not deleted and content_inline is not null
      order by state_seq desc,rel_path limit 12`]);
  return [...new Set<string>([...privateNote ? [privateNote.contentMd] : [],...parts.map(p=>p.content_inline)])];
}

// Mirror the live history window at the requested cut, including excluded turns
// that invalidate an otherwise clean inherited digest.
async function previewHistory({sql}:Context,h:Head,placeId?:string) {
  const p={...h.cut,turnSeq:h.cut.asOfTurnSeq+1},cut=lineage(sql,h.cut);
  const [rows,rolling]=await Promise.all([sql`WITH ${cut}, recent AS (
    SELECT DISTINCT ON(c.turn_seq) c.turn_seq,c.branch_id,c.active_take_id,c.exclude_player_input,c.exclude_ai_reply FROM lineage l JOIN rpe_v5.rpe_chronicle_turn c
    ON ${visibleTurn(sql)} WHERE c.turn_seq<${p.turnSeq} AND c.turn_seq>=(
      SELECT context_horizon_turn_seq FROM rpe_v5.rpe_branch WHERE world_id=${p.worldId} AND branch_id=${p.branchId})
    ORDER BY c.turn_seq DESC,l.hop DESC LIMIT 12)
    SELECT c.turn_seq,b.prose_literal,r.target_entity_ids,b.speaker_spans FROM recent c CROSS JOIN LATERAL
      (${storedBeats(sql,{worldId:p.worldId,branchId:sql`c.branch_id`},sql`c.turn_seq`,sql`c.active_take_id`)}) b
    LEFT JOIN rpe_v5.rpe_kernel_receipt r ON r.world_id=b.world_id AND r.receipt_id=b.receipt_ids[1]
    WHERE NOT (CASE WHEN b.part_name LIKE 'player-%' OR b.membrane_acl->>'side'='player' THEN c.exclude_player_input ELSE c.exclude_ai_reply END)
      AND b.reality_id=${p.realityId} AND (${placeId ?? null}::text IS NULL OR b.place_id=${placeId ?? null})
    ORDER BY c.turn_seq DESC,b.beat_index DESC LIMIT 64`,
    // A dirty or deleted winning revision must shadow a clean inherited digest.
    sql`WITH ${cut}, latest AS (
      SELECT DISTINCT ON (h.horizon_id) h.horizon_id,h.literary_turn_seq,h.payload_jsonb,h.deleted
      FROM lineage l JOIN rpe_v5.rpe_story_horizon h ON h.world_id=l.wid AND h.branch_id=l.bid AND h.state_seq<=l.cap
      WHERE h.reality_id=${p.realityId} ORDER BY h.horizon_id,l.hop DESC,h.state_seq DESC
    ), spans AS (
      SELECT horizon_id,coalesce((payload_jsonb->>'toTurnSeq')::bigint,(payload_jsonb->>'endTurnSeq')::bigint,
        literary_turn_seq,0) AS through_turn,
        coalesce((payload_jsonb->>'fromTurnSeq')::bigint,(payload_jsonb->>'startTurnSeq')::bigint)-1 AS prior,
        coalesce((payload_jsonb->>'dirty')::boolean,false) AS dirty,
        coalesce(CASE WHEN jsonb_typeof(payload_jsonb->'digest')='string' THEN payload_jsonb->>'digest' END,
          payload_jsonb#>>'{digest,text}',payload_jsonb->>'summary',payload_jsonb->>'text',payload_jsonb->>'content') AS body
      FROM latest WHERE NOT deleted
        AND (payload_jsonb ? 'digest' OR horizon_id ~* '^(digest|lumibooks?)[:/.-]' OR
          concat_ws(' ',payload_jsonb->>'kind',payload_jsonb->>'type',payload_jsonb->>'sourceKind',payload_jsonb->>'source')
          ~* '(digest|lumibooks?)')
    ), digests AS (
      SELECT *,coalesce(prior,max(through_turn) over (order by through_turn groups between unbounded preceding and 1 preceding),-1)
        AS prev_through_turn FROM spans
    ) SELECT body FROM digests d WHERE NOT dirty AND through_turn<${p.turnSeq} AND body<>'' AND NOT EXISTS (
        SELECT FROM (SELECT DISTINCT ON (c.turn_seq) c.exclude_player_input,c.exclude_ai_reply
          FROM lineage l JOIN rpe_v5.rpe_chronicle_turn c ON ${visibleTurn(sql)}
          WHERE c.turn_seq>d.prev_through_turn AND c.turn_seq<=d.through_turn ORDER BY c.turn_seq,l.hop DESC) flags
        WHERE flags.exclude_player_input OR flags.exclude_ai_reply)
      ORDER BY through_turn DESC,horizon_id LIMIT 12`]);
  const tail:{turnSeq:number;text:string;entityIds:string[]}[]=[];
  const digests=rolling.map(row=>String(row.body)).reverse();
  let bytes=0;
  for (const row of rows) {
    const text=extractAndStripThoughtSpans(row.prose_literal).publicProse;
    bytes+=Buffer.byteLength(text);
    if (bytes>16384) break;
    tail.unshift({turnSeq:Number(row.turn_seq),text,entityIds:[...row.target_entity_ids ?? [],
      ...row.speaker_spans.map((span:{speakerEntityId:string})=>span.speakerEntityId)]});
  }
  return {tail,digests};
}

type Explanation={slug:string;title:string;reason:string};
async function exclusions(c:Context,h:Head,scope:WikiScope,allowMinds:boolean,allowHorizon:boolean) {
  const v=viewer(scope),{sql}=c;
  const audience=!v.omniscient ? "public_cast" : scope.seatRole==="narrator" ? "narrator" :
    scope.seatRole==="gm" ? "gm" : "company";
  const blocked=new Map<string,Explanation>();
  // Only the inspecting owner receives this metadata. Nothing from these
  // rows may become a prompt block, an at-hand handle or an activation.
  let cursor="";
  for (;;) {
    c.signal.throwIfAborted();
    const rows=await sql`with ${wikiLineage(sql,scope,v,h.at)},
      collections as (${shelf(sql,scope,"collection",true)}),
      latest as materialized (${revisions(sql,scope,sql`a.slug>${cursor}`,200)}),
      denied as (select slug,title,public_slug,case
        when (${!allowMinds} and (epistemic_tier in ('character_perspective','shared_belief') or doc->>'layer'='3'))
          or (${!allowHorizon} and doc->>'layer'='4' and retcon_fence is null) then 'Excluded by seat epistemic ceiling'
        when ${!v.omniscient} and retcon_fence is not null and retcon_fence->>'retracted' is distinct from 'true'
          then 'Superseded by retcon fence'
        when not (${visibleDoc(sql,v)} and native_activation->'audienceLayers' ? ${audience}) then
          case when needs_public_review then 'Needs review before sharing'
            when epistemic_tier='meta_secret' then 'Private to story staff' else 'Outside this seat’s view' end
        end reason from latest where slug is not null and not deleted and ${entryEnabled(sql)} and ${inEnabledCollection(sql)})
      select scan.page_slug,d.slug,d.title,d.public_slug,d.reason from latest scan
        left join denied d on d.slug=scan.page_slug and d.reason is not null
      order by scan.page_slug limit 200`;
    for (const r of rows) {
      if (r.slug!=null && r.reason!=null) {
        const entry={slug:r.slug,title:r.title,reason:r.reason};
        blocked.set(r.slug,entry);
        if (!v.omniscient && r.public_slug) blocked.set(r.public_slug,entry);
      }
      cursor=r.page_slug;
    }
    if (rows.length<200) return blocked;
  }
}

async function activeFences(c:Context,h:Head,scope:WikiScope) {
  if (h.cut.historical) return readRetconFences(c.sql,scope,h.at);
  const rows=await canonRevisions(c.sql,ref(c),[],true);
  // The branch may have advanced while the other input readers were running.
  if (rows.some(r=>Number(r.rev)>h.at)) return readRetconFences(c.sql,scope,h.at);
  return rows.flatMap(r=>r.deleted || !r.retcon_fence || r.retcon_fence.retracted ? [] :
    [{...r.retcon_fence,slug:r.slug,stateSeq:Number(r.rev)}]);
}

function arrivalText(wake:Awaited<ReturnType<typeof buildCastWakePayload>>) {
  const dialogue=wake.precedingDialogueLines;
  return [...new Set([wake.placeName,...wake.sensoryPerceptions.filter(text=>!dialogue.some(d=>text.includes(d.line))),
    ...dialogue.map(d=>[d.speakerName,d.line].filter(Boolean).join(" · ")),
    ...wake.witnessedArtifacts.map(a=>[a.medium,a.title,a.summary].filter(Boolean).join(" · ")),wake.witnessedPlayerAction]
    .filter(Boolean))].join("\n");
}

function identity(name:string,seat:Awaited<ReturnType<typeof storedSeat>>) {
  const self=seat?.geologicalSelf;
  const lines=self ? [name,self.voiceFingerprint,self.ideal,...self.coreConvictions,...self.instinctiveReflexes,
    ...self.scarsAndTraumas,...Object.values(self.standingGraph).flatMap(edge=>[edge.summary,edge.leverage])] : [name];
  let content="";
  for (const value of lines) {
    if (!value) continue;
    const next=[content,castText(value)].filter(Boolean).join("\n");
    if (compileZonedPrompt([{id:"z1.tier3",slot:"TIER3_SELF",role:"system",content:next,zone:1,
      volatility:"session_stable"}]).totalEstimatedTokens>1150) break;
    content=next;
  }
  return {originLens:"",tier3Self:content};
}

async function scenePeople(c:Context,h:Head,placeId?:string,present?:string[]) {
  const {sql}=c;
  if (!placeId && !present?.length) return [];
  const rows=await sql`select entity_id,canonical_name,kind,state_json->>'gender' gender,state_json->'pronouns' legacy
    from (${effective(sql,h.cut,present ? false : {kind:"person"})}) p
    where not deleted and standing<>'retired' and ${present ? sql`entity_id=any(${present}::text[])` :
      sql`place_id=${placeId!} and state_json->>'presence' is distinct from 'away'`}
    order by entity_id limit 201`;
  if (rows.length>200) invalid("Select a smaller group for this scene.");
  if (present && rows.length!==new Set(present).size) missing();
  return rows.map(p=>({id:String(p.entity_id),name:String(p.canonical_name),
    gender:p.kind==="person" ? storedCharacterGender(p.gender,p.legacy) : undefined}));
}

const dropReasons={inline_budget:"Token budget reached",outlet_only:"Available through another entry",
  inclusion_group:"Another entry was selected for this group",cooldown:"Waiting for the next eligible turn",
  probability:"Not selected for this scene"};

async function compilePreview(c:Context,h:Head,q:Scene,role:keyof typeof roles,person?:Participant & {gender:CharacterGender},
  scene?:Awaited<ReturnType<typeof scenePeople>>) {
  c.signal.throwIfAborted();
  const {sql}=c,actorId=person?.entityId,seatId=actorId ? "character:"+actorId : role;
  const seatRole=roles[role],matrix=SEAT_EPISTEMIC_MATRIX[seatRole],cast=!!person;
  const placeId=q.placeId ?? person?.placeId,turnSeq=h.cut.asOfTurnSeq+1,worldClockMs=q.worldClockMs ?? h.clock;
  const key={...ref(c),realityId:h.r,asOfStateSeq:h.at},context={...key,actorId:actorId!,callerSeatId:actorId!};
  const veil=cast ? "down" : "open";
  const scope:WikiScope={...key,seatRole:role,principal:{authenticated:true,principalKind:"owner",allowedPostures:["play"],
    veilPolicy:veil},veilState:veil,viewerSeatId:cast ? seatId : undefined};
  const projected=actorId ? actorMaterial(sql,h.cut,actorId) : undefined;
  const [self,horizonNotes,history,fences,settings,present,data,place]=await Promise.all([
    cast ? storedSeat(sql,context) : undefined,
    role==="author" ? authorNotes(c,h) : [],
    cast ? {tail:[],digests:[]} : previewHistory(c,h,placeId),
    cast ? [] : activeFences(c,h,scope),readWikiSettings(sql,ref(c)),
    scene ?? scenePeople(c,h,placeId,q.presentEntityIds),projected,
    placeId ? sql`select canonical_name from (${effective(sql,h.cut,{kind:"place"},placeId)}) p where not deleted limit 1` : []]);
  c.signal.throwIfAborted();
  const placeName=q.placeId ? one(place).canonical_name : data?.placeName ?? place[0]?.canonical_name ?? "";
  const presentEntityIds=present.map(p=>p.id);
  const {scanDepthTurns,inlineTokenBudget,maxRecursionPasses}=settings;
  const prior=new Map<number,string[]>();
  for (const b of history.tail) prior.set(b.turnSeq,[...prior.get(b.turnSeq) ?? [],b.text]);
  const [guidance,pending,blocked,pressures,{fragments},{arrival,text,memories,activation}]=await Promise.all([
    guidanceFor(c,h,role,person),
    cast ? listPendingSensoryReceipts(sql,{...context,limit:32}) : [],
    exclusions(c,h,scope,matrix.layers.includes(3),matrix.layers.includes(4)),
    actorId ? translateMaterialPressuresForActor(sql,h.cut,actorId,projected) : [],
    material(sql,{...ref(c),actorIds:actorId ? [actorId] : [],placeIds:placeId ? [placeId] : [],entityIds:presentEntityIds},
      {headSeq:h.at,realityId:h.r,clock:worldClockMs}),
    (async()=>{
      const [wake,priorTurns]=await Promise.all([
        cast ? buildCastWakePayload(sql,{...context,turnSeq},placeName) : undefined,
        cast && scanDepthTurns ? priorSensoryTurns(sql,context,actorId!,turnSeq,scanDepthTurns) :
          [...prior.values()].reverse().slice(0,scanDepthTurns).map(turn=>applyContinuity(turn.join("\n"),fences))]);
      const arrival=person && wake ? arrivalText(wake) || castText(self?.workingSlots.find(s=>s.kind==="scene_read")?.text ||
        person.persona?.observableIdentity || self?.geologicalSelf.voiceFingerprint || person.canonicalName) : undefined;
      const text=cast ? castText(extractAndStripThoughtSpans(q.sampleText ?? "").publicProse) :
        [q.sampleText,...horizonNotes].filter(Boolean).join("\n\n");
      const sampleText=[arrival,text].filter(Boolean).join("\n");
      c.signal.throwIfAborted();
      const [memories,activation]=await Promise.all([
        cast ? recallMemories(sql,{...context,query:sampleText,entityRefs:presentEntityIds,limit:8}) : [],
        simulateBeatActivation(sql,scope,{signal:c.signal,seatId,seatRole:role,sampleText,turnSeq,worldClockMs,placeId,sceneId:placeId ?? h.r,
          presentEntityIds,priorTurns,inlineTokenBudget,maxRecursionPasses,asOfStateSeq:h.at,audience:cast ? "public_cast" : undefined})]);
      return {arrival,text,memories,activation};
    })()]);
  c.signal.throwIfAborted();
  const articles=activation.activated.filter(a=>a.trigger==="retcon_fence" || !blocked.has(a.slug));
  const delivery=curateActivatedCanon(turnSeq,articles);
  const available=activation.availableOnRequest.filter(a=>!blocked.has(a.slug));
  const dropped=activation.dropped.filter(a=>!blocked.has(a.slug)).map(a=>({slug:a.slug,title:a.title,reason:dropReasons[a.reason]}));
  const skipped=new Set(dropped.map(a=>a.slug));
  // Keep explanation pages below the MCP double-encoding budget. The prompt
  // always uses the full eligible set, independent of the inspector's cursor.
  const withheld=[...new Set(blocked.values()),...available.filter(a=>!skipped.has(a.slug))
    .map(({slug,title})=>({slug,title,reason:"No matching trigger in scene"}))]
    .sort((a,b)=>a.slug<b.slug ? -1 : a.slug>b.slug ? 1 : 0);
  const start=q.cursor ? withheld.findIndex(a=>a.slug>q.cursor!) : 0;
  const limit=q.limit ?? 100;
  const withheldItems=start<0 ? [] : withheld.slice(start,start+limit);
  const nextCursor=start>=0 && start+limit<withheld.length ? withheldItems.at(-1)!.slug : null;
  const {roleGuidance,world,boundaries,writing,simulation,showrunnerNotes,studio,closingCraftReminder,tools,template}=guidance;
  const castStakes=person ? renderCastStakes(template,person.canonicalName,self?.workingSlots ?? [],pressures) : undefined;
  const guidanceFragments=fragments.zoned(cast ? seatId : role).map(f=>cast ? {...f,content:castText(f.content)} : f).filter(f=>f.content);
  const digests=history.digests.map(d=>applyContinuity(d,fences));
  const verbatimTail=history.tail.map(b=>({...b,text:applyContinuity(b.text,fences)}));
  const ownGender=person?.gender;
  const personas=person?.persona ? [{seatId:person.entityId,...person.persona,gender:ownGender}] : [];
  const prompt=compileSeatPrompt({role,seatId:actorId,roleGuidance,arrival,castStakes,boundaries,publicWorld:world,
    showrunnerNotes,studio,closingCraftReminder,guidanceFragments,
    toolSchemas:cast ? tools.filter(t=>!t.includes(".")).map(castText).filter(Boolean) : [guidance.toolSchema],
    personas,identity:person ? identity([person.canonicalName,ownGender].filter(Boolean).join(" · "),self) : {world,writing,simulation},
    competence:self?.competenceEnvelope,
    sceneFrame:JSON.stringify({placeId,realityId:h.r,present:present.map(({id,name,gender})=>({id,name,gender}))}),topology:placeId ?? "",
    wiki:articles.flatMap((a,i)=>a.trigger==="retcon_fence" ? [] : [{id:a.slug,promptSlot:a.promptSlot,
      content:cast ? a.markdown : applyContinuity(delivery.entries[i].text,fences)}]),
    retconFences:fences,availableOnRequest:tools.includes("canon_read") ? available : [],digests,verbatimTail,
    tier2Memories:memories.map(m=>[m.subjectiveText,...m.beliefs.map(b=>JSON.stringify({
      source:b.sourceLabel,stance:b.stance,claim:b.claimMd}))].join("\n")),
    tier1Slots:self?.workingSlots.map(s=>s.kind==="active_plan" ? JSON.stringify({active_plan:s.text,because:s.because}) : s.text) ?? [],
    worldClockMs,sensoryReceipts:pending.filter(r=>r.turnSeq>=turnSeq).map(r=>castText(sensoryDescription(r.perceivedText,r.clarity))),
    newestBeat:text},{statelessWindow:false});
  const totalTokens=prompt.totalEstimatedTokens;
  const zones=Object.fromEntries(prompt.breakdown.map(z=>["z"+z.zone,{tokens:z.estimatedTokens,
    percentage:totalTokens ? 100*z.estimatedTokens/totalTokens : 0}]));
  const blocks=[...prompt.systemBlocks.filter(b=>b.zone<2),...prompt.workingSetBlocks,...prompt.volatileBlocks];
  const inline=Object.entries(castInline).filter(([name])=>tools.includes(name));
  const membraneAudit=auditCharacterMembrane([...blocks.map(b=>b.text),JSON.stringify(Object.fromEntries(inline))].join("\n"));
  membraneAudit.fourthWallHits=[...new Set([...membraneAudit.fourthWallHits,...inline.flatMap(([,schema])=>inlineMembraneKeys(schema))])];
  const common={zones,totalTokens,activated:articles.map(a=>({slug:a.slug,title:a.title || a.markdown,tokens:a.estimatedTokens,
    reason:a.trigger.replaceAll("_"," ")})),dropped,withheldItems,totalWithheld:withheld.length,nextCursor,asOfStateSeq:h.at};
  return {common,character:{sections:{"cast-stakes":castStakes,"z3.beat.0":arrival},membraneAudit,
    remembered:memories.map(m=>({memoryId:m.memoryId,summary:m.subjectiveText,tokens:estimatedTokens(m.subjectiveText)})),
    recalledMemories:memories,beliefs:memories.flatMap(m=>m.beliefs),guidanceFragments,actorBriefProjectors:data},
    company:{seatRole,effectiveGuidanceFiles:guidance.effectiveGuidanceFiles,
      remembered:activation.rememberedSlugs.filter(slug=>!blocked.has(slug)),activeRetconFences:fences,horizonNotes,
      ...role==="author" && {authorNotebook:horizonNotes,curateActivatedCanon:delivery.entries.map(({slug,full})=>({slug,full}))},
      digestVsTail:{digestCount:digests.length,digestTokens:digests.reduce((n,d)=>n+estimatedTokens(d),0),
        verbatimTurnCount:prior.size,verbatimTokens:verbatimTail.reduce((n,b)=>n+estimatedTokens(b.text),0)}}};
}

export async function wakingContextPreview(c:Context,q:Scene) {
  inspect(c,q);
  const started=performance.now(),actorId=c.params.actorId,h=await head(c,q);
  const [people,actors]=await Promise.all([roster(c.sql,ref(c),[],[actorId],h.at),scenePeople(c,h,undefined,[actorId])]);
  const person=one(people),gender=one(actors).gender ?? missing();
  const {common,character}=await compilePreview(c,h,q,person.role,{...person,gender});
  c.owner?.flightLog?.info({...ref(c),area:"turn",event:"waking-context-preview",message:"Compiled a waking context.",
    durationMs:performance.now()-started,data:{tokens:common.totalTokens}});
  return {actorId,gender,...common,...character};
}

async function companyPreview(c:Context,q:Scene) {
  inspect(c,q);
  const h=await head(c,q),role=companyPreviewSlug(c.params.seatRole);
  const placeId=q.placeId ?? await activePlace(c,h) ?? undefined;
  const {common,company}=await compilePreview(c,h,{...q,placeId},role);
  return {...common,...company};
}

const sensoryAsk=obj({speakerActorId:opt(id),volume:opt(oneOf(["whisper","normal_speech","shout","silent_action"])),
  proseOrAction:opt(str()),knotParticipantIds:opt(arr(id)),asOfStateSeq:page.asOfStateSeq,realityId:page.realityId});
type Occupant={away:boolean;actorId:string;displayName:string;placeId:string|null;pose:Pose|null};
async function occupants(c:Context,h:Head,places?:string[]) {
  const {sql}=c;
  const rows=await sql<Occupant[]>`select entity_id as "actorId",display_name as "displayName",place_id as "placeId",
    physical_parent->'pose' as pose,state_json->>'presence' is not distinct from 'away' as away
    from (${visibleEntities(c,h,undefined,"person")}) p where standing<>'retired'
      ${places ? sql`and state_json->>'presence' is distinct from 'away' and place_id=any(${places}::text[])` : sql``}
    order by entity_id limit 201`;
  if (rows.length>200) invalid("Narrow the preview to a smaller cast.");
  return rows;
}

async function sensoryPreview(c:Context,q:Static<typeof sensoryAsk>) {
  c.signal.throwIfAborted();
  const h=await head(c,q),placeId=c.params.placeId,view=await playContext(c,h),{sql}=c;
  const [place,floor,local]=await Promise.all([
    sql`select entity_id from (${visibleEntities(view,h,placeId,"place")}) p limit 1`,
    getPlaceFloorPlan(sql,{...ref(c),placeId,realityId:h.r,asOfStateSeq:h.at}),occupants(view,h,[placeId])]);
  one(place);
  const speaker=local.find(p=>p.actorId===q.speakerActorId);
  if (q.speakerActorId && !speaker) missing();
  const focus=speaker?.pose ?? {placeId,realityId:h.r},volume=q.volume ?? "normal_speech";
  const knot=new Set(q.knotParticipantIds);
  const usedFloorPlanGeometry=!!floor && floor.geometryMode!=="node_route_map" || local.some(p=>!!p.pose?.posM);
  const run=c.runSync ?? c.owner!.kernel.runSync.bind(c.owner!.kernel);
  // The field owns weather, walls and portal permeability. Supply the proposed
  // voice to the same kernel operation it normally runs for ordinary speech.
  const field=usedFloorPlanGeometry ? await sensoryField({...view,runSync:(op,input,options)=>
    run(op,{...input,voice:volume==="silent_action" ? "normal_speech" : volume},options)},h,focus) : undefined;
  if (field?.partial) invalid("The scene has too many connected passages to preview.");
  const routes=field?.routes.filter(r=>r.realityId===h.r);
  const listeners=routes?.some(r=>r.hops) ? await occupants(view,h,routes.map(r=>r.placeId)) : local;
  const privateOnly=q.proseOrAction!==undefined && !extractAndStripThoughtSpans(q.proseOrAction).publicProse.trim();
  const witnesses=listeners.map(({actorId,displayName,placeId:room,pose})=>{
    c.signal.throwIfAborted();
    const person={actorId,displayName,placeId:room};
    if (actorId===q.speakerActorId) return {...person,clarity:"clear",reason:"This is the speaker."};
    if (privateOnly) return {...person,clarity:"unaware",reason:"There is no outward speech or action."};
    const outside=volume==="whisper" && !knot.has(actorId);
    if (!field) {
      if (volume==="silent_action") return {...person,clarity:"visual_only",reason:"Visible in the same space."};
      return {...person,clarity:outside ? "muffled" : "clear",
        reason:outside ? "Nearby, but outside the whispered conversation." : "Sharing the same space."};
    }
    const readings=routes!.filter(r=>r.placeId===room).map(r=>field.solve(pose ?? {placeId:room!,realityId:h.r},r.portals));
    const visible=readings.some(r=>r.lineOfSight);
    const best=readings.sort((a,b)=>(b.effectiveDb ?? -Infinity)-(a.effectiveDb ?? -Infinity))[0];
    const level=volume==="silent_action" ? -Infinity : best?.effectiveDb ?? -Infinity;
    const clarity=level>=38 && !outside ? "clear" : level>=24 ? "muffled" : visible ? "visual_only" : "unaware";
    const reason=clarity==="clear" ? "Speech reaches this listener clearly." :
      clarity==="muffled" ? outside ? "Outside the whispered conversation." : "Only the sound of speech carries." :
      visible ? "The action is visible, but no words carry." : "Out of sight and earshot.";
    return {...person,clarity,attenuationDb:best?.attenuationDb,reason};
  });
  return {placeId,usedFloorPlanGeometry,witnesses};
}

const deliveryAsk=obj({artifactId:opt(id),archetype:opt(id),blueprintId:opt(id),artifactKind:opt(id),placeId:opt(id),
  senderEntityId:opt(id),recipientEntityIds:opt(arr(id)),visibleToEntityIds:opt(arr(id)),concealed:opt(bool()),
  asOfStateSeq:page.asOfStateSeq});
async function deliveryPreview(c:Context,q:Static<typeof deliveryAsk>) {
  c.signal.throwIfAborted();
  const h=await head(c,q),view=await playContext(c,h),{sql}=c;
  const old=q.artifactId ? await artifactAt(sql,h.cut,q.artifactId,
    {povEntityId:view.viewer.seatId,veilState:view.viewer.veilPolicy}) ?? missing() : undefined;
  const archetype=q.archetype ?? old?.archetype ?? q.artifactKind ?? invalid("Choose an artifact or an archetype.");
  const concealed=q.concealed ?? old?.concealed ?? false,placeId=q.placeId ?? old?.placeId;
  const sender=q.senderEntityId ?? old?.senderEntityId;
  const explicit=new Set([sender,...q.visibleToEntityIds ?? old?.visibleToEntityIds ?? [],...q.recipientEntityIds ?? []]);
  const [people,mounts,container,room]=await Promise.all([occupants(view,h),
    readBlueprintMounts(sql,{...ref(c),realityId:h.r,asOfStateSeq:h.at,blueprintId:q.blueprintId}),
    old?.containerEntityId ? sql`select state_json->'attributes' attrs from (${visibleEntities(view,h,old.containerEntityId)}) item limit 1` : [],
    placeId ? sql`select entity_id from (${visibleEntities(view,h,placeId,"place")}) p limit 1` : []]);
  if (placeId) one(room);
  c.signal.throwIfAborted();
  const attrs=container[0]?.attrs;
  const observable=!concealed && (!old?.containerEntityId || attrs && !attrs.concealed && !attrs.closed && attrs.open!==false);
  const source=people.find(p=>!p.away && p.actorId===sender && p.placeId===placeId)?.pose;
  const field=observable && source ? await sensoryField({...view,runSync:c.runSync ?? c.owner!.kernel.runSync.bind(c.owner!.kernel)},h,source) : undefined;
  const witnesses=people.map(({actorId,displayName,placeId:room,pose,away})=>{
    if (explicit.has(actorId)) return {actorId,displayName,classification:"firsthand_recipient",
      reason:actorId===sender ? "Sent the item." : "Included in the delivery."};
    const visible=observable && !away && placeId && room===placeId && pose?.posture!=="asleep" && (!field || !pose || field.solve(pose,[]).lineOfSight);
    return {actorId,displayName,classification:visible ? "co_present_visual" : "unaware",reason:visible ?
      "Can see the delivery in the same place." : concealed ? "The delivery is concealed." : "Cannot see the delivery."};
  });
  const levels={off:0,narrative:1,detailed:2,simulation:3};
  const blueprintSyncTargets=mounts.flatMap(m=>{
    if (!m.enabled || !m.bundle || m.granularity==="off") return [];
    const bindings=packV54(m.bundle).artifactArchetypeBindings?.filter(b=>b.archetypes.includes(archetype));
    if (!bindings?.length) return [];
    const advisory=bindings.some(b=>b.deliveryMode==="advisory_hook");
    const hooks=m.bundle.hooks.filter(h=>advisory && h.event==="onEvent" && h.hookClass==="advisory" &&
      (!h.eventFilter || ["artifact.extracted","onEvent"].includes(h.eventFilter)));
    if (hooks.length ? !hooks.some(h=>!m.pausedHooks.includes(h.hookId) && levels[m.granularity]>=levels[h.minGranularity]) :
      !bindings.some(b=>b.deliveryMode==="message_copy_fallback" && b.fallbackTableId)) return [];
    return [{packId:m.blueprintId,label:m.bundle.title}];
  });
  return {artifactId:q.artifactId,archetype,artifactKind:q.artifactKind ?? old?.artifactKind,concealed,witnesses,blueprintSyncTargets};
}

const preflightAsk=obj({rawInput:opt(str()),workflowOverride:opt(id),placeId:opt(id),realityId:page.realityId});

async function activePlace(c:Context,h:Head) {
  const {sql}=c,actor=await pov(c,h.cut) ?? h.cut.sceneFocalizerActorId;
  if (actor) {
    const [current]=await sql`select place_id from (${effective(sql,h.cut,{kind:"person"},actor)}) p where not deleted limit 1`;
    if (current?.place_id) return String(current.place_id);
  }
  const [last]=await sql`with ${lineage(sql,h.cut)}, recent as (
    select distinct on (c.turn_seq) c.turn_seq,c.branch_id,c.active_take_id from lineage l join rpe_v5.rpe_chronicle_turn c
      on ${visibleTurn(sql)} order by c.turn_seq desc,l.hop desc limit 12)
    select b.place_id from recent c cross join lateral (${storedBeats(sql,{worldId:c.w,branchId:sql`c.branch_id`},
      sql`c.turn_seq`,sql`c.active_take_id`)}) b where b.reality_id=${h.r} and b.place_id is not null
    order by c.turn_seq desc,b.beat_index desc limit 1`;
  return last ? String(last.place_id) : null;
}

function eligibility(person:Participant) {
  const line=person.castLineTrusted && ["principal","supporting"].includes(person.tier);
  if (person.human && (person.mode==="off" || String(person.mode)==="human_only")) return [];
  return ["dedicated_agent",...person.human ? [] : ["direct_authorial","post_release_agent",
    ...person.ensembleGroupId ? ["ensemble_group"] : []],...line && (!person.human || person.mode!=="mind") ? ["line"] : []];
}

async function preflight(c:Context,q:Static<typeof preflightAsk>) {
  c.signal.throwIfAborted();
  const {sql}=c,owner=c.owner!,h=await head(c,q),view=await playContext(c,h);
  const blockers:string[]=[],warnings:string[]=[];
  const key={...ref(c),asOfStateSeq:h.at,realityId:h.r};
  const guidance=async(path:string)=>{
    const doc=await resolveArtifact(sql,c.w,h.cut,path,await shipped(owner.providers.workspace,path));
    c.signal.throwIfAborted();
    if (!doc || doc.off) missing();
    return doc.content;
  };
  const [activePlaceId,model,profiles,directive,locks,fences,promises]=await Promise.all([
    q.placeId ?? activePlace(view,h),owner.providers.model ?? defaultSavedModel(sql),connections(c),directiveDefault(sql,ref(c)),
    sql`select count(*)::int n from (${lockRevisions(sql,h.cut)}) locks where status='locked'`,
    canonRevisions(sql,ref(c),[],true),listPromises(sql,{...key,openOnly:true,dueClockMs:h.clock,limit:200})]);
  const parsed=parseFiveChannelInput(q.rawInput,{},undefined,directive ? "directive" : "normal");
  const resolvedWorkflow=routeTurn({workflowOverride:q.workflowOverride},parsed,false);
  if (resolvedWorkflow!=="auto") {
    try { await loadWorkflow(resolvedWorkflow,guidance,"preview"); }
    catch (error) {
      if (!["invalid_workflow","not_found","schema_invalid"].includes((error as {code:string}).code)) throw error;
      blockers.push("Choose an enabled workflow with valid requirements.");
    }
  }
  if (turnsFor(owner.daemon).activity(c.b).working) blockers.push("A turn is already running here.");
  if (!activePlaceId) warnings.push("No active scene location was found.");
  else one(await sql`select entity_id from (${visibleEntities(view,h,activePlaceId,"place")}) p limit 1`);
  const people=activePlaceId ? await occupants(view,h,[activePlaceId]) : [];
  const ids=people.map(p=>p.actorId);
  const [cast,scene]=ids.length ? await Promise.all([roster(sql,ref(c),[],ids,h.at),scenePeople(c,h,activePlaceId!,ids)]) : [[],[]];
  const options={...ref(c),model,daemon:owner.daemon,guidance};
  const rolesToCheck=[...companySlugs,"co-writer","editor","referee"] as const;
  const bindings=await Promise.all(rolesToCheck.map(role=>resolveSeat(sql,options,role==="author" ? "lead" : role)));
  for (const role of new Set(cast.map(p=>p.role))) {
    const person=cast.find(p=>p.role===role)!;
    bindings.push(await resolveSeat(sql,options,"character:"+person.entityId,person));
  }
  const seats=bindings.flatMap(({info,role,disabled,settings,selected,person})=>{
    const profile=profiles.find(p=>p.id===selected?.provider);
    const acp=profile && "acpStatus" in profile ? profile : undefined;
    const probe=acp?.acpProbe as {passed?:boolean;modelId?:string}|undefined;
    const connectionStatus=disabled ? "disabled" : !selected ? "unbound" :
      acp?.acpStatus==="approval_required" ? "approval_required" :
      acp ? probe?.passed===false ? "probe_failed" : probe?.passed && (!probe.modelId || probe.modelId===selected.modelId) ?
        "probe_passed" : "unverified" : "configured";
    const label=person ? roles[role] : info.displayName;
    const required=role===(resolvedWorkflow==="ruling" ? "gm" : "author");
    if (["unbound","disabled","approval_required","probe_failed"].includes(connectionStatus))
      (required ? blockers : warnings).push(label+" needs an enabled, available connection.");
    if (acp && connectionStatus==="unverified") warnings.push(label+" has no current connection check.");
    const seatIds=person ? cast.filter(p=>p.role===role).map(p=>"character:"+p.entityId) : [info.seatId];
    return seatIds.map(seatId=>({seatId,role,connectionId:selected?.provider ?? null,connectionStatus,
      modelId:selected?.modelId ?? null,thinkingLevel:settings.thinkingLevel}));
  });
  if (profiles.some(p=>"acpStatus" in p && seats.some(s=>s.connectionId===p.id)))
    warnings.push("Connected app checks use saved approvals and probes. Live quota is unavailable offline.");
  const participants=async(person:Participant)=>{
    c.signal.throwIfAborted();
    const actorId=person.entityId,started=performance.now();
    const displayName=people.find(p=>p.actorId===actorId)!.displayName;
    const gender=scene.find(p=>p.id===actorId)?.gender ?? missing();
    let membraneClean=false,wakingTokens=0;
    try {
      const {common,character}=await compilePreview(c,h,{placeId:activePlaceId ?? undefined,sampleText:parsed.diegeticText},
        person.role,{...person,gender},scene);
      wakingTokens=common.totalTokens;
      membraneClean=Object.values(character.membraneAudit).every(hits=>!hits.length);
      if (!membraneClean) blockers.push(displayName+" has private material in their waking context.");
    } catch (error) {
      c.signal.throwIfAborted();
      if (error instanceof TypeError && error.message==="Character perception failed the membrane audit")
        blockers.push(displayName+" failed the waking context privacy check.");
      else if (error instanceof RangeError && error.message==="Tier 3 exceeds the live seat budget")
        blockers.push(displayName+" has more identity material than their seat can hold.");
      else throw error;
    }
    const wakingContextMs=performance.now()-started;
    if (wakingContextMs>=100) warnings.push(displayName+" took at least 100 ms to prepare.");
    return {actorId,displayName,gender,seatTier:person.tier ?? "extra",
      ensembleGroupId:person.ensembleGroupId ?? undefined,castLineTrusted:!!person.castLineTrusted,
      portrayalEligibility:eligibility(person),wakingContextMs,wakingTokens,membraneClean};
  };
  const sceneParticipants:Awaited<ReturnType<typeof participants>>[]=[];
  // Bound pressure on the shared Postgres pool, even for crowded rooms.
  for (let i=0;i<cast.length;i+=4) sceneParticipants.push(...await Promise.all(cast.slice(i,i+4).map(participants)));
  if (resolvedWorkflow==="line" && !sceneParticipants.some(p=>p.portrayalEligibility.includes("line")))
    blockers.push("No one present is trusted to deliver a line.");
  if (promises.nextCursor) warnings.push("More than 200 promises are due. Review the full promise ledger.");
  const duePromises=promises.items.filter(p=>view.viewer.veilPolicy==="open" ||
    p.witnessSeatIds.includes(view.viewer.seatId ?? "")).map(p=>({promiseId:p.promiseId,title:p.publicTitle,kind:p.kind,
    horizonTier:p.horizonTier,dueClockMs:p.dueClockMs}));
  const activeLocks={protectedUnknownCount:one(locks).n,
    retconFenceCount:fences.filter(r=>!r.deleted && r.retcon_fence && !r.retcon_fence.retracted).length};
  c.signal.throwIfAborted();
  owner.flightLog?.info({...ref(c),area:"turn",event:"turns.preflight_turn",message:"Checked turn readiness.",
    data:{participants:cast.length,blockers:blockers.length,membraneFailures:sceneParticipants.filter(p=>!p.membraneClean).length}});
  return {ready:!blockers.length,blockers,warnings,resolvedWorkflow,activePlaceId,realityId:h.r,seats,sceneParticipants,
    duePromises,activeLocks};
}

export const largoPreviewRoutes:Route[]=[
  route("POST",branch+"/company/:seatRole/context-preview","owner_any_veil",contextPreviewAsk,companyPreview,"main"),
  route("POST",branch+"/places/:placeId/sensory-preview","owner_any_veil",sensoryAsk,sensoryPreview,"main"),
  route("POST",branch+"/artifacts/preview-delivery","owner_any_veil",deliveryAsk,deliveryPreview,"main"),
  route("POST",branch+"/turns/preflight","owner_any_veil",preflightAsk,preflight,"main"),
];
