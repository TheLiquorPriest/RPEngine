// CORE §§5.2, 6.1–2, 8.3. Build material for exactly one standing actor at
// its perceptual cut. Only the turn owner can inspect the raw per-call archive.
import type { Sql } from "postgres";
import { resolve } from "node:path";
import { activateBeatCanon, readWikiSettings, simulateBeatActivation } from "../../wiki/activation";
import { applyContinuity } from "../../wiki/compiler/fences";
import { companyRole, reminderPath, visibleDocument } from "../../guidance/studio";
import { compileZonedPrompt, type CompileZonedPromptOptions } from "rp-harness";
import type { CastSeatConfig, RetconFence } from "../../kernel/types";
import type { WikiScope } from "../../wiki/search/scope";
import { recallMemories } from "../../minds/tiers";
import { storedSeat } from "../../minds/tiers/seat";
import { lineage } from "../../minds/tiers/access";
import { listPendingSensoryReceipts } from "../../minds/membrane";
import { extractAndStripThoughtSpans } from "../prose";
import { compileSeatPrompt, type SeatPrompt } from "../zones";
import { json, problem, storedBeats, visibleTurn, type BranchRef, type DB } from "./store";
import type { Deliberation } from "./index";
import type { RphHostOptions } from "../company/orchestrator";
import type { Participant } from "../company/workflows";

// CORE §§5.2, 8.3. Project only the stored self into the stable prefix.
// Keep the original JSON byte-for-byte whenever it already fits.
function formatTier3Self(geologicalSelf:CastSeatConfig["geologicalSelf"] | undefined,
  fallbackName:string,config:CompileZonedPromptOptions) {
  const fits=(content:string)=>compileZonedPrompt([{id:"z1.tier3",slot:"TIER3_SELF",role:"system",
    content,zone:1,volatility:"session_stable"}],config).totalEstimatedTokens<=1150;
  const original=JSON.stringify(geologicalSelf ?? {name:fallbackName});
  if (fits(original)) return original;

  function shorten(value:string,limit:number) {
    if (value.length<=limit) return value;
    let end=Math.max(0,limit-1);
    while (end>0 && !/\s/u.test(value[end])) end--;
    return value.slice(0,end).trimEnd()+"…";
  }
  // Search serialized candidates so JSON escaping and array overhead count too.
  function largest(size:number,render:(size:number)=>string) {
    let low=0,high=size,best=render(0);
    if (!fits(best)) return undefined;
    while (low<high) {
      const mid=Math.ceil((low+high)/2);
      const candidate=render(mid);
      if (fits(candidate)) {
        best=candidate;
        low=mid;
      } else high=mid-1;
    }
    return best;
  }
  const nameOnly=()=>largest(fallbackName.length,n=>JSON.stringify({name:shorten(fallbackName,n)}))
    ?? JSON.stringify({name:"…"});
  if (!geologicalSelf) return nameOnly();

  const {pendingGrowthProposals,standingGraph,...identity}=geologicalSelf;
  const graph=Object.fromEntries(Object.keys(standingGraph).sort().map(key=>{
    const {trust,affection,summary}=standingGraph[key];
    return [key,{trust,affection,summary:shorten(summary.trim(),80)}];
  }));
  const compact=JSON.stringify({...identity,standingGraph:graph});
  if (fits(compact)) return compact;
  const alone=JSON.stringify(identity);
  if (fits(alone)) return alone;

  const {voiceFingerprint,coreConvictions,scarsAndTraumas,instinctiveReflexes,...fixed}=identity;
  const length=(items:readonly string[])=>items.reduce((n,item)=>n+item.length+1,0);
  const convictions=length(coreConvictions),scars=length(scarsAndTraumas),reflexes=length(instinctiveReflexes);
  const total=voiceFingerprint.length+convictions+scars+reflexes;
  function prefix(items:readonly string[],remaining:number) {
    const result:string[]=[];
    for (const item of items) {
      if (remaining<=item.length) {
        result.push(shorten(item,Math.max(0,remaining-1)));
        break;
      }
      result.push(item);
      remaining-=item.length+1;
    }
    return result;
  }
  // Oversized metadata (including ideal or lens IDs) can itself exhaust the budget.
  const project=(metadata:typeof fixed | {name:string})=>largest(total,n=>{
    const share=(size:number)=>Math.floor(n/Math.max(1,total)*size);
    return JSON.stringify({...metadata,voiceFingerprint:shorten(voiceFingerprint,share(voiceFingerprint.length)),
      coreConvictions:prefix(coreConvictions,share(convictions)),scarsAndTraumas:prefix(scarsAndTraumas,share(scars)),
      instinctiveReflexes:prefix(instinctiveReflexes,share(reflexes))});
  });
  return project(fixed) ?? project({name:shorten(fallbackName,80)}) ?? nameOnly();
}

export type SeatRun=Pick<Deliberation,"worldId"|"branchId"|"turnSeq"|"takeId"|"stateSeq"|"cast"|"realityId"|
  "endClock"|"alerts"|"entries"|"callPayloads"|"recordExternal"|"consulted"> &
  Partial<Pick<Deliberation,"preparePrompt"|"directPassThroughSeatId"|"workflowText">> & {historical?:boolean};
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

export async function materialize(sql:Sql,options:RphHostOptions,actor:string,role:string,text:string,stateless:boolean,
  tools:string[],toolSchema:string,
  plan?:SeatRun,person?:Participant,placeId?:string,beatIndex=0) {
  const {worldId,branchId}=options;
  const ref={worldId,branchId},seat=person?.entityId,cast=!!person;
  const read=options.guidance ?? (async (path:string)=>Bun.file(resolve(import.meta.dir,"../../../guidance",path)).text());
  const load=(file:string)=>read("chat-defaults/"+file+".md");
  const company=cast ? undefined : companyRole(role);
  const pillar=(name:string)=>visibleDocument(name+".md",company,[]) ? load(name) : "";
  const [roleGuidance,world,boundaries,writing,simulation,showrunnerNotes,closingCraftReminder]=await Promise.all([
    read(".agents/"+role+"/system-prompt.md"),load("WORLD"),load("BOUNDARIES"),
    pillar("WRITING"),pillar("SIMULATION"),pillar("SHOWRUNNER_NOTES"),
    options.studio ? options.studio.reminder : company==="narrator" ? read(reminderPath) : undefined]);
  if (!roleGuidance) throw problem("seat_fault",502);
  const [branch]=await sql`SELECT b.active_reality_id,b.head_turn_seq,b.head_seq,r.clock_epoch_ms FROM rpe_v5.rpe_branch b
    LEFT JOIN rpe_v5.rpe_reality r ON r.world_id=b.world_id AND r.branch_id=b.branch_id AND r.reality_id=b.active_reality_id
    WHERE b.world_id=${worldId} AND b.branch_id=${branchId} LIMIT 1`;
  const realityId=plan?.realityId ?? branch.active_reality_id,worldClockMs=plan?.endClock ?? branch.clock_epoch_ms;
  const scope:WikiScope={...ref,realityId,seatRole:role,principal:{authenticated:true,principalKind:"owner",
    allowedPostures:["play"],veilPolicy:cast?"down":"open"},veilState:cast?"down":"open",viewerSeatId:cast ? actor : undefined};
  const present=plan?.cast.filter(p=>p.placeId===placeId) ?? [];
  const turnSeq=plan?.turnSeq ?? Number(branch.head_turn_seq);
  const context={...ref,realityId,callerSeatId:seat,actorId:seat!,asOfStateSeq:plan?.historical ? plan.stateSeq:undefined};
  // Stateless calls need the complete working set. Standing actors use the
  // Wiki compiler's actual per-render hashes, including retraction tombstones.
  const previous=stateless ? {} : plan?.entries[actor]?.activeCanonRevs ?? {};
  const [self,memories,pending,history,revisions,wikiSettings]=await Promise.all([
    cast ? storedSeat(sql,context) : undefined,
    cast ? recallMemories(sql,{...context,query:text,entityRefs:present.map(p=>p.entityId),limit:8}) : [],
    cast ? listPendingSensoryReceipts(sql,{...context,limit:32}) : [],
    plan && !cast ? chronicle(sql,plan,placeId) : {tail:[],digests:[]},
    cast ? [] : canonRevisions(sql,ref,[],true),readWikiSettings(sql,ref)]);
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
    sampleText:text,turnSeq,worldClockMs,placeId,sceneId:placeId ?? realityId,presentEntityIds:present.map(p=>p.entityId),
    priorTurns,inlineTokenBudget,maxRecursionPasses,asOfStateSeq:context.asOfStateSeq,audience:cast ? "public_cast":undefined});
  const {activeCanonRevs,rememberedSlugs:remembered,availableOnRequest}=activation;
  const entered=[...new Set(activation.activated.map(a=>a.slug))];
  const unopened=availableOnRequest.map(a=>a.slug);
  const wiki=activation.activated.flatMap(a=>{
    if (a.trigger==="retcon_fence") return [];
    return [{id:a.slug,promptSlot:a.promptSlot,content:cast ? a.markdown : applyContinuity(a.markdown,fences)}];
  });
  const config={statelessWindow:stateless};
  const input:SeatPrompt={role,seatId:seat,roleGuidance,toolSchemas:[toolSchema],guidanceFragments:[],boundaries,
    publicWorld:world,showrunnerNotes,closingCraftReminder,studio:company ? options.studio?.config : undefined,
    personas:present.flatMap(p=>p.persona ? [{seatId:p.entityId,...p.persona}]:[]),
    identity:cast ? {originLens:self?.geologicalSelf.originLensIds.join("\n") ?? "",
      tier3Self:formatTier3Self(self?.geologicalSelf,person.canonicalName,config)} : {world,writing,simulation},
    competence:self?.competenceEnvelope,sceneFrame:JSON.stringify({placeId,realityId,
      present:present.map(p=>({id:p.entityId,name:p.canonicalName}))}),topology:placeId ?? "",
    wiki,retconFences:fences,availableOnRequest:tools.includes("canon_read") ? availableOnRequest : [],
    digests:role==="narrator" ? history.digests.map(d=>applyContinuity(d,fences)) : history.digests,
    verbatimTail:role==="narrator" ? history.tail.map(b=>({...b,text:applyContinuity(b.text,fences)})) : history.tail,
    tier2Memories:memories.map(m=>m.subjectiveText),
    tier1Slots:self?.workingSlots.map(s=>s.text) ?? [],salience:seat ? [plan?.alerts.get(seat) ?? ""] : [],
    worldClockMs,sensoryReceipts:pending.map(r=>extractAndStripThoughtSpans(r.perceivedText).publicProse),newestBeat:!cast && plan?.workflowText ? plan.workflowText+"\n\n"+text:text};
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
  return {prompt,activeCanonRevs,trace,canon:{remembered,entered,unopened,withheld}};
}
