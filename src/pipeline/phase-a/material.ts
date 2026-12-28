// CORE §§5.2, 6.1–2, 8.3. Build material for exactly one standing actor at
// its perceptual cut. Only the turn owner can inspect the raw per-call archive.
import type { Sql } from "postgres";
import { resolve } from "node:path";
import { curateActivatedCanon,type ActiveArticle,activateBeatCanon, readWikiSettings, simulateBeatActivation } from "../../wiki/activation";
import { applyContinuity } from "../../wiki/compiler/fences";
import { companyRole, reminderPath, visibleDocument } from "../../guidance/studio";
import { compileZonedPrompt, type CompileZonedPromptOptions } from "rp-harness";
import type { CharacterGender, CastSeatConfig, RetconFence } from "../../kernel/types";
import type { WikiScope } from "../../wiki/search/scope";
import { recallMemories } from "../../minds/tiers";
import { storedSeat } from "../../minds/tiers/seat";
import { lineage } from "../../minds/tiers/access";
import { material, actorMaterial, translateMaterialPressuresForActor } from "../blueprints";
import { effective, readCut, storedCharacterGender, type Cut } from "../../kernel/cow/read";
import { castText } from "../../guidance/world";
import { renderCastStakes } from "../../minds/salience";
import { readPrivateDeskDoc } from "../../minds/desk";
import { listPendingSensoryReceipts, sensoryDescription, witnessedArrival } from "../../minds/membrane";
import { extractAndStripThoughtSpans } from "../prose";
import { compileSeatPrompt, type SeatPrompt } from "../zones";
import { projectWitnesses } from "./spatial";
import { witnessedMoves } from "./table";
import { json, problem, storedBeats, visibleTurn, type BranchRef, type DB } from "./store";
import type { Deliberation } from "./index";
import type { RphHostOptions } from "../company/orchestrator";
import type { Participant } from "../company/workflows";

// Keep the voice, convictions and subjective relationships in human terms.
// The full geological record stays in the dossier and personal memory.
function formatTier3Self(self:CastSeatConfig["geologicalSelf"] | undefined,
  name:string,config:CompileZonedPromptOptions) {
  const lines=self ? [name,self.voiceFingerprint,self.ideal,...self.coreConvictions,...self.instinctiveReflexes,
    ...self.scarsAndTraumas,...Object.values(self.standingGraph).flatMap(edge=>[edge.summary,edge.leverage])] : [name];
  let content="";
  for (const value of lines) {
    if (!value) continue;
    const next=[content,castText(value)].filter(Boolean).join("\n");
    if (compileZonedPrompt([{id:"z1.tier3",slot:"TIER3_SELF",role:"system",
      content:next,zone:1,volatility:"session_stable"}],config).totalEstimatedTokens>1150) break;
    content=next;
  }
  return content;
}

const sensation=(text:string)=>castText(extractAndStripThoughtSpans(text).publicProse.replace(/<\/?(?:span|s)\b[^>]*>/gi,""));
export async function buildCastWakePayload(sql:Sql,ref:BranchRef & {actorId:string;realityId:string;turnSeq:number;
  asOfStateSeq?:number},placeName:string,plan?:SeatRun) {
  const past=await witnessedArrival(sql,ref);
  const moves=[...plan?.parts ?? []];
  // Line workflows do not archive player parts. Apply the same historical
  // sensory envelope before letting their direct addressee hear the input.
  if (plan?.lineActorId===ref.actorId && !moves.length) {
    for (const p of plan.players ?? []) {
      if (!p.placeId || p.seatId===ref.actorId) continue;
      const prose=[p.channels.action,p.channels.speech].filter(Boolean).join("\n");
      if (!prose) continue;
      const part={partName:"player-line",authorSeatId:p.seatId,placeId:p.placeId,prose};
      moves.push({...part,witnesses:await projectWitnesses(sql,ref,part,plan.stateSeq,undefined,p.seatId)});
    }
  }
  const current=witnessedMoves(moves,ref.actorId).map(sensation).filter(Boolean);
  const precedingDialogueLines=past.precedingDialogueLines.map(d=>({speakerName:sensation(d.speakerName),line:sensation(d.line)}))
    .filter(d=>d.line);
  const witnessedArtifacts=past.witnessedArtifacts.map(a=>({title:sensation(a.title),medium:sensation(a.medium),summary:sensation(a.summary)}));
  return {placeName:sensation(placeName),witnessedPlayerAction:current.join("\n") || sensation(past.witnessedPlayerAction),
    precedingDialogueLines,sensoryPerceptions:[...new Set([...past.sensoryPerceptions.map(sensation),...current].filter(Boolean))],
    witnessedArtifacts};
}
function renderArrival(arrival:Awaited<ReturnType<typeof buildCastWakePayload>>) {
  const {placeName,witnessedPlayerAction,precedingDialogueLines,sensoryPerceptions,witnessedArtifacts}=arrival;
  const dialogue=precedingDialogueLines.map(d=>[d.speakerName,d.line].filter(Boolean).join(" · "));
  return [...new Set([placeName,...sensoryPerceptions.filter(s=>!precedingDialogueLines.some(d=>s.includes(d.line))),
    ...dialogue,...witnessedArtifacts.map(a=>[a.medium,a.title,a.summary].filter(Boolean).join(" · ")),witnessedPlayerAction]
    .filter(Boolean))].join("\n");
}
// Only a seat's own submitted intention, interiority, steering and response
// shape survive the company envelope. Direct speech must still be witnessed.
function personalInput(text:string):string {
  if (!text.trim().startsWith("{")) return "";
  const q=JSON.parse(text);
  const voice=[q.thought,typeof q.intent==="string" ? q.intent : q.intent?.speech,q.intent?.action,q.mode,
    q.returnToSpeaker,q.outputSchema && JSON.stringify(q.outputSchema),
    ...(Array.isArray(q.steers) ? q.steers.map((s:{text?:string})=>s.text) : [])];
  if (typeof q.input==="string") voice.push(personalInput(q.input));
  return voice.filter(v=>typeof v==="string").map(sensation).filter(Boolean).join("\n");
}

export type SeatRun=Pick<Deliberation,"worldId"|"branchId"|"turnSeq"|"takeId"|"stateSeq"|"cast"|"realityId"|
  "endClock"|"alerts"|"entries"|"callPayloads"|"recordExternal"|"consulted"> &
  Partial<Pick<Deliberation,"preparePrompt"|"directPassThroughSeatId"|"workflowText"|"parts"|"lineActorId"|"players">> & {historical?:boolean};
export async function canonRevisions(sql:DB,ref:BranchRef,slugs:readonly string[],fences:boolean) {
  const rows:import("postgres").Row[]=[];
  for (;;) {
  const page=await sql`WITH ${lineage(sql,{worldId:ref.worldId,branchId:ref.branchId})}
    SELECT * FROM (SELECT DISTINCT ON (a.slug) a.slug,a.state_seq::text rev,a.retcon_fence,a.deleted FROM lineage l
      JOIN rpe_v5.rpe_wiki_article a ON a.world_id=l.wid AND a.branch_id=l.bid AND a.state_seq<=l.cap
      WHERE (a.slug=ANY(${slugs}::text[]) OR ${fences} AND EXISTS
        (SELECT FROM rpe_v5.rpe_wiki_article r WHERE r.world_id=a.world_id AND r.slug=a.slug AND r.retcon_fence IS NOT NULL))
      ORDER BY a.slug,l.hop DESC,a.state_seq DESC) v WHERE slug>${rows.at(-1)?.slug ?? ""} ORDER BY slug LIMIT 200`;
    rows.push(...page);
    if (page.length<200) return rows;
  }
}
async function chronicle(sql:Sql,p:SeatRun,placeId?:string) {
  const cut=lineage(sql,{worldId:p.worldId,branchId:p.branchId});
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
// Select turn keys first, so long sensory histories never have their bodies
// aggregated before the requested window. The simulator uses this same cut.
export async function priorSensoryTurns(sql:DB,ref:BranchRef & {realityId:string;asOfStateSeq?:number},
  seat:string,turnSeq:number,depth:number) {
  const visible=sql`i.world_id=l.wid and i.branch_id=l.bid and i.state_seq<=l.cap
    and i.actor_id=${seat} and i.reality_id=${ref.realityId} and i.literary_turn_seq<${turnSeq}
    and not exists (select from (
      select c.exclude_player_input,c.exclude_ai_reply from lineage l join rpe_v5.rpe_chronicle_turn c
        on ${visibleTurn(sql)} where c.turn_seq=i.literary_turn_seq order by l.hop desc limit 1
    ) flags where (flags.exclude_player_input or flags.exclude_ai_reply) and case when exists (
      select from rpe_v5.rpe_chronicle_beat b where b.world_id=i.world_id and b.branch_id=i.branch_id
        and b.turn_seq=i.literary_turn_seq and b.beat_index=i.beat_index and i.source_receipt_id=any(b.receipt_ids)
        and (b.part_name like 'player-%' or b.membrane_acl->>'side'='player'))
      then flags.exclude_player_input else flags.exclude_ai_reply end)`;
  const rows=await sql<{beats:string[]}[]>`with ${lineage(sql,ref)}, recent as (
    select distinct i.literary_turn_seq from lineage l join rpe_v5.rpe_cast_sensory_inbox i on ${visible}
    order by i.literary_turn_seq desc limit ${depth})
    select i.literary_turn_seq,array_agg(i.perceived_text order by i.beat_index,l.hop,i.state_seq,i.sensory_id) beats
    from lineage l join rpe_v5.rpe_cast_sensory_inbox i on ${visible} join recent using(literary_turn_seq)
    group by i.literary_turn_seq order by i.literary_turn_seq desc limit ${depth}`;
  return rows.map(r=>r.beats.map(text=>extractAndStripThoughtSpans(text).publicProse).join("\n"));
}

// CORE §17.4. Preserve planned attendance and order, including hypothetical
// moves. Resolve gender for just these people and the waking actor at this cut.
type ScenePerson=Pick<Participant,"entityId"|"canonicalName"|"persona"> & {gender?:CharacterGender};
async function sceneParticipants(sql:Sql,cut:Cut,place?:string,planned?:readonly Participant[],actor?:Participant) {
  const ids=new Set(planned?.map(p=>p.entityId));
  if (actor) ids.add(actor.entityId);
  const found=new Map<string,CharacterGender>(), nearby:ScenePerson[]=[];
  let after="";
  for (;;) {
    const rows:import("postgres").Row[]=await sql`select entity_id,canonical_name,place_id,
        state_json->>'gender' gender,state_json->'pronouns' legacy from (${effective(sql,cut,{kind:"person"})}) p
      where (entity_id=any(${[...ids]}::text[]) ${!planned && place ? sql`or place_id=${place}` : sql``})
        and entity_id>${after} and not deleted order by entity_id limit 200`;
    for (const r of rows) {
      after=r.entity_id;
      const gender=storedCharacterGender(r.gender,r.legacy);
      found.set(after,gender);
      if (!planned && place && r.place_id===place) nearby.push({entityId:after,canonicalName:r.canonical_name,gender});
    }
    if (rows.length<200) break;
  }
  const present:ScenePerson[]=planned?.map(({entityId,canonicalName,persona})=>
    ({entityId,canonicalName,persona,gender:found.get(entityId)})) ?? nearby;
  return {present,ownGender:actor && found.get(actor.entityId)};
}

type Choice="keep"|"drop_to_ref"|"bring_back";
type ActiveCanon={turnSeq:number;articles:Map<string,ActiveArticle>;actions:Record<string,Choice>};
const canonByRun=new WeakMap<object,ActiveCanon>();
export function curateCompanyCanon(run:object,request:{action:Choice;slugs:string[];reason?:string}) {
  const state=canonByRun.get(run);
  if (!state || request.slugs.some(slug=>!state.articles.has(slug))) throw new RangeError("Select activated articles from this turn");
  const articles=request.slugs.map(slug=>state.articles.get(slug)!);
  for (const a of articles) state.actions[a.slug]=a.rank===0 || a.trigger==="retcon_fence" ? "keep" : request.action;
  return {...curateActivatedCanon(state.turnSeq,articles,state.actions),reason:request.reason};
}

export async function materialize(sql:Sql,options:Pick<RphHostOptions,"worldId"|"branchId"|"guidance"|"studio">,actor:string,role:string,text:string,stateless:boolean,
  tools:string[],toolSchema:string,
  plan?:SeatRun,person?:Participant,placeId?:string,beatIndex=0,run?:object) {
  const {worldId,branchId}=options;
  const ref={worldId,branchId},seat=person?.entityId,cast=!!person;
  const read=options.guidance ?? (async (path:string)=>Bun.file(resolve(import.meta.dir,"../../../guidance",path)).text());
  const load=(file:string)=>read("chat-defaults/"+file+".md");
  const company=cast ? undefined : companyRole(role);
  const pillar=(name:string)=>!cast && visibleDocument(name+".md",company,[]) ? load(name) : "";
  const [roleGuidance,world,boundaries,writing,simulation,showrunnerNotes,closingCraftReminder]=await Promise.all([
    read(".agents/"+role+"/system-prompt.md"),cast?"":load("WORLD"),cast?"":load("BOUNDARIES"),
    pillar("WRITING"),pillar("SIMULATION"),pillar("SHOWRUNNER_NOTES"),
    cast ? undefined : options.studio ? options.studio.reminder : company==="narrator" ? read(reminderPath) : undefined]);
  if (!roleGuidance) throw problem("seat_fault",502);
  const [branch]=await sql`SELECT b.active_reality_id,b.head_turn_seq,b.head_seq,r.clock_epoch_ms FROM rpe_v5.rpe_branch b
    LEFT JOIN rpe_v5.rpe_reality r ON r.world_id=b.world_id AND r.branch_id=b.branch_id AND r.reality_id=b.active_reality_id
    WHERE b.world_id=${worldId} AND b.branch_id=${branchId} LIMIT 1`;
  const realityId=plan?.realityId ?? branch.active_reality_id,worldClockMs=plan?.endClock ?? branch.clock_epoch_ms;
  const scope:WikiScope={...ref,realityId,seatRole:role,principal:{authenticated:true,principalKind:"owner",
    allowedPostures:["play"],veilPolicy:cast?"down":"open"},veilState:cast?"down":"open",viewerSeatId:cast ? actor : undefined};
  const turnSeq=plan?.turnSeq ?? Number(branch.head_turn_seq)+1;
  const context={...ref,realityId,callerSeatId:seat,actorId:seat!,asOfStateSeq:plan?.historical ? plan.stateSeq:undefined};
  const planned=plan?.cast.filter(p=>p.placeId===placeId);
  let present:ScenePerson[]=[],ownGender:CharacterGender|undefined;
  let arrival:string|undefined,pressures:string[]=[],template="";
  if (person) {
    const cut=await readCut(sql,context),projected=actorMaterial(sql,cut,person.entityId);
    const [data,translated,stakes,scene]=await Promise.all([projected,
      translateMaterialPressuresForActor(sql,cut,person.entityId,projected),read(".prompts/cast-stakes.md"),
      sceneParticipants(sql,cut,placeId,planned,person)]);
    present=scene.present;
    ownGender=scene.ownGender;
    const wake=await buildCastWakePayload(sql,{...context,turnSeq},data.placeName,plan);
    pressures=translated;
    template=stakes;
    arrival=renderArrival(wake);
    text=personalInput(text);
  } else if (planned?.length) {
    present=(await sceneParticipants(sql,await readCut(sql,context),placeId,planned)).present;
  }
  if (!person && role==="author" && turnSeq>1) {
    const note=await readPrivateDeskDoc(sql,{...context,actorId:"lead",callerRole:"Author",callerSeatId:"lead",
      docPath:"layer-4/unplayed-horizon-"+(turnSeq-1)+".md"});
    if (note) text=[text,note.contentMd].join("\n\n");
  }
  const sampleText=[arrival,text].filter(Boolean).join("\n");
  // Stateless calls need the complete working set. Standing actors use the
  // Wiki compiler's actual per-render hashes, including retraction tombstones.
  const previous=stateless ? {} : plan?.entries[actor]?.activeCanonRevs ?? {};
  const [self,memories,pending,history,revisions,wikiSettings,{fragments}]=await Promise.all([
    cast ? storedSeat(sql,context) : undefined,
    cast ? recallMemories(sql,{...context,query:sampleText,entityRefs:present.map(p=>p.entityId),limit:8}) : [],
    cast ? listPendingSensoryReceipts(sql,{...context,limit:32}) : [],
    plan && !cast ? chronicle(sql,plan,placeId) : {tail:[],digests:[]},
    cast ? [] : canonRevisions(sql,ref,[],true),readWikiSettings(sql,ref),
    material(sql,{...ref,actorIds:seat ? [seat] : [],placeIds:placeId ? [placeId] : [],entityIds:present.map(p=>p.entityId)},
      {headSeq:context.asOfStateSeq ?? Number(branch.head_seq),realityId,clock:worldClockMs})]);
  const fences:RetconFence[]=revisions.flatMap(r=>
    !cast && !r.deleted && r.retcon_fence && !r.retcon_fence.retracted ? [r.retcon_fence] : []);
  const {scanDepthTurns,inlineTokenBudget,maxRecursionPasses}=wikiSettings;
  let priorTurns:string[]=[];
  if (scanDepthTurns>0 && cast) priorTurns=await priorSensoryTurns(sql,context,seat!,turnSeq,scanDepthTurns);
  else if (scanDepthTurns>0) {
    const beats=new Map<number,string[]>();
    for (const item of history.tail) {
      const turn=beats.get(item.turnSeq) ?? [];
      turn.push(item.text);
      beats.set(item.turnSeq,turn);
    }
    priorTurns=[...beats.keys()].sort((a,b)=>b-a).slice(0,scanDepthTurns)
      .map(seq=>applyContinuity(beats.get(seq)!.join("\n"),fences));
  }
  const activate=plan && !plan.historical && turnSeq===Number(branch.head_turn_seq)+1 ? activateBeatCanon : simulateBeatActivation;
  const activation=await activate(sql,scope,{seatId:actor,seatRole:role,takeId:plan?.takeId,beatIndex,activeCanonRevs:previous,
    sampleText,turnSeq,worldClockMs,placeId,sceneId:placeId ?? realityId,presentEntityIds:present.map(p=>p.entityId),
    priorTurns,inlineTokenBudget,maxRecursionPasses,asOfStateSeq:context.asOfStateSeq,audience:cast ? "public_cast":undefined});
  const {activeCanonRevs,rememberedSlugs:remembered,availableOnRequest}=activation;
  const entered=[...new Set(activation.activated.map(a=>a.slug))];
  const unopened=availableOnRequest.map(a=>a.slug);
  const state=run && !cast ? canonByRun.get(run) : undefined;
  const canon=state?.turnSeq===turnSeq ? state : {turnSeq,articles:new Map<string,ActiveArticle>(),actions:Object.create(null) as Record<string,Choice>};
  if (run && company==="author") {
    for (const a of activation.activated) canon.articles.set(a.slug,{...a,markdown:applyContinuity(a.markdown,fences)});
    canonByRun.set(run,canon);
  }
  const delivery=curateActivatedCanon(turnSeq,activation.activated,canon.actions);
  const wiki=activation.activated.flatMap((a,i)=>{
    if (a.trigger==="retcon_fence") return [];
    return [{id:a.slug,promptSlot:a.promptSlot,content:cast ? a.markdown : applyContinuity(delivery.entries[i].text,fences)}];
  });
  const config={statelessWindow:stateless};
  if (person && !arrival) arrival=castText(self?.workingSlots.find(s=>s.kind==="scene_read")?.text ||
    person.persona?.observableIdentity || self?.geologicalSelf.voiceFingerprint || person.canonicalName);
  const castStakes=person ? renderCastStakes(template,person.canonicalName,self?.workingSlots ?? [],pressures) : undefined;
  const input:SeatPrompt={role,seatId:seat,roleGuidance,arrival,castStakes,toolSchemas:cast ?
    tools.filter(t=>!t.includes(".")).filter(t=>t!=="write_reply" || person.role!=="ensemble" && person.castLineTrusted &&
      (person.tier==="principal" || person.tier==="supporting") && plan?.lineActorId===person.entityId && !plan.directPassThroughSeatId).map(castText).filter(Boolean):[toolSchema],guidanceFragments:fragments.zoned(cast ? actor : role)
      .map(f=>cast ? {...f,content:castText(f.content)} : f).filter(f=>f.content),boundaries,
    publicWorld:world,showrunnerNotes,closingCraftReminder,studio:company ? options.studio?.config : undefined,
    personas:(person?[{...person,gender:ownGender}]:present).flatMap(p=>p.persona ? [{seatId:p.entityId,...p.persona,gender:p.gender}]:[]),
    identity:cast ? {originLens:"",
      tier3Self:formatTier3Self(self?.geologicalSelf,[person.canonicalName,ownGender].filter(Boolean).join(" · "),config)} : {world,writing,simulation},
    competence:self?.competenceEnvelope,sceneFrame:JSON.stringify({placeId,realityId,
      present:present.map(p=>({id:p.entityId,name:p.canonicalName,gender:p.gender}))}),topology:placeId ?? "",
    wiki,retconFences:fences,availableOnRequest:tools.includes("canon_read") ? availableOnRequest : [],
    digests:role==="narrator" ? history.digests.map(d=>applyContinuity(d,fences)) : history.digests,
    verbatimTail:role==="narrator" ? history.tail.map(b=>({...b,text:applyContinuity(b.text,fences)})) : history.tail,
    tier2Memories:memories.map(m=>[m.subjectiveText,...m.beliefs.map(b=>JSON.stringify({source:b.sourceLabel,stance:b.stance,claim:b.claimMd}))].join("\n")),
    tier1Slots:self?.workingSlots.map(s=>s.kind==="active_plan" ? JSON.stringify({active_plan:s.text,because:s.because}) : s.text) ?? [],salience:seat ? [plan?.alerts.get(seat) ?? ""] : [],
    worldClockMs,sensoryReceipts:pending.filter(r=>r.turnSeq>=turnSeq).map(r=>sensation(sensoryDescription(r.perceivedText,r.clarity))),newestBeat:!cast && plan?.workflowText ? plan.workflowText+"\n\n"+text:text};
  const prepared=plan?.preparePrompt?.(actor,input,config);
  const prompt=prepared?.prompt ?? compileSeatPrompt(input,config);
  const hashes=Object.fromEntries(prompt.breakdown.map(z=>[z.zone,z.prefixHash]));
  const tokens=Object.fromEntries(prompt.breakdown.map(z=>[z.zone,z.estimatedTokens]));
  const withheld=activation.membraneExcludedSlugs;
  async function trace(cacheHitRatio:number) {
    if (!plan) return;
    const cause=cacheHitRatio>=0.8 ? null : prompt.prefixBreak ? JSON.stringify(prompt.prefixBreak).slice(0,160) :
      stateless ? "Stateless window" : "Cold prefix";
    await sql`INSERT INTO rpe_v5.rpe_turn_seat_context_trace AS t (world_id,branch_id,state_seq,literary_turn_seq,take_id,
      beat_index,seat_id,seat_role,zone_hashes,zone_tokens,cache_hit_ratio,cache_break_cause,remembered_slugs,
      entered_or_updated_slugs,available_unopened_slugs,withheld_items) VALUES
      (${worldId},${branchId},${plan.stateSeq+1},${turnSeq},${plan.takeId},${beatIndex},${actor},${role},
        ${json(sql,hashes)},${json(sql,tokens)},${cacheHitRatio},${cause},${remembered},${entered},${unopened},${json(sql,withheld ?? [])})
      ON CONFLICT (world_id,branch_id,literary_turn_seq,take_id,beat_index,seat_id) DO UPDATE SET
      state_seq=excluded.state_seq,zone_hashes=excluded.zone_hashes,zone_tokens=excluded.zone_tokens,cache_hit_ratio=excluded.cache_hit_ratio,
      cache_break_cause=excluded.cache_break_cause,remembered_slugs=excluded.remembered_slugs,
      entered_or_updated_slugs=excluded.entered_or_updated_slugs,
      available_unopened_slugs=ARRAY(SELECT unnest(excluded.available_unopened_slugs) EXCEPT SELECT unnest(t.available_opened_slugs))`;
    return cause;
  }
  await trace(0);
  return {prompt,arrival,castStakes,activeCanonRevs,trace,canon:{remembered,entered,unopened,withheld}};
}
