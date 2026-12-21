// CORE §§5.2, 6.1–2, 8.3. Build material for exactly one standing actor at
// its perceptual cut. Only the turn owner can inspect the raw per-call archive.
import type { Sql } from "postgres";
import { resolve } from "node:path";
import { activateBeatCanon, simulateBeatActivation, curateActivatedCanon } from "../../wiki/activation";
import type { WikiScope } from "../../wiki/search/scope";
import { recallMemories } from "../../minds/tiers";
import { storedSeat } from "../../minds/tiers/seat";
import { lineage } from "../../minds/tiers/access";
import { listPendingSensoryReceipts } from "../../minds/membrane";
import { extractAndStripThoughtSpans } from "../prose";
import { compileSeatPrompt, type SeatPrompt } from "../zones";
import { json, problem, storedBeats, visibleTurn, type BranchRef, type DB } from "./store";
import type { Deliberation } from "./index";
import type { RphHostOptions } from "./coordinator";
import type { Participant } from "./agency";

export type SeatRun=Pick<Deliberation,"worldId"|"branchId"|"turnSeq"|"takeId"|"stateSeq"|"cast"|"realityId"|
  "endClock"|"alerts"|"entries"|"callPayloads"|"recordExternal"|"consulted"> &
  Partial<Pick<Deliberation,"preparePrompt"|"charge"|"remaining">> & {historical?:boolean};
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
  const rows=await sql`WITH ${lineage(sql,{worldId:p.worldId,branchId:p.branchId})}, recent AS (
    SELECT DISTINCT ON(c.turn_seq) c.turn_seq,c.branch_id,c.active_take_id FROM lineage l JOIN rpe_v5.rpe_chronicle_turn c
    ON ${visibleTurn(sql)} WHERE c.turn_seq<${p.turnSeq} AND c.turn_seq>=(
      SELECT context_horizon_turn_seq FROM rpe_v5.rpe_branch WHERE world_id=${p.worldId} AND branch_id=${p.branchId})
    ORDER BY c.turn_seq DESC,l.hop DESC LIMIT 12)
    SELECT c.turn_seq,b.prose_literal FROM recent c CROSS JOIN LATERAL
      (${storedBeats(sql,{worldId:p.worldId,branchId:sql`c.branch_id`},sql`c.turn_seq`,sql`c.active_take_id`)}) b
    WHERE b.reality_id=${p.realityId} AND (${placeId ?? null}::text IS NULL OR b.place_id=${placeId ?? null})
    ORDER BY c.turn_seq DESC,b.beat_index DESC LIMIT 64`;
  const tail:string[]=[],digests:string[]=[];
  let bytes=0;
  for (const row of rows) {
    const prose=extractAndStripThoughtSpans(row.prose_literal).publicProse;
    bytes+=Buffer.byteLength(prose);
    if (bytes<=16384) tail.unshift(prose);
    else digests.unshift(prose.split("\n",1)[0].slice(0,320));
  }
  return {tail,digests};
}
export async function materialize(sql:Sql,options:RphHostOptions,actor:string,role:string,text:string,stateless:boolean,
  plan?:SeatRun,person?:Participant,placeId?:string,beatIndex=0) {
  const {worldId,branchId}=options;
  const ref={worldId,branchId},seat=person?.entityId,cast=!!person;
  const read=options.guidance ?? (async (path:string)=>Bun.file(resolve(import.meta.dir,"../../../guidance",path)).text());
  const load=(file:string)=>read("chat-defaults/"+file+".md");
  const [roleGuidance,doc,world,boundaries,writing,simulation,showrunnerNotes,closingCraftReminder,directorNotes]=await Promise.all([
    read(".agents/"+role+"/system-prompt.md"),read(".agents/"+role+"/tools.yml"),load("WORLD"),load("BOUNDARIES"),
    cast ? "" : load("WRITING"),cast ? "" : load("SIMULATION"),cast ? "" : load("SHOWRUNNER_NOTES"),
    role==="narrator" ? read(".prompts/closing-craft-reminder.md") : "",cast ? undefined : options.directorNotes?.()]);
  if (!roleGuidance || !doc) throw problem("seat_fault",502);
  const tools=(Bun.YAML.parse(doc) as {tools?:unknown})?.tools;
  if (!Array.isArray(tools) || tools.some(t=>typeof t!=="string")) throw problem("schema_invalid");
  const [branch]=await sql`SELECT b.active_reality_id,b.head_turn_seq,b.head_seq,r.clock_epoch_ms FROM rpe_v5.rpe_branch b
    LEFT JOIN rpe_v5.rpe_reality r ON r.world_id=b.world_id AND r.branch_id=b.branch_id AND r.reality_id=b.active_reality_id
    WHERE b.world_id=${worldId} AND b.branch_id=${branchId} LIMIT 1`;
  const realityId=plan?.realityId ?? branch.active_reality_id,worldClockMs=plan?.endClock ?? branch.clock_epoch_ms;
  const scope:WikiScope={...ref,realityId,principal:{authenticated:true,principalKind:"owner",
    allowedPostures:["play"],veilPolicy:cast?"down":"open"},veilState:cast?"down":"open",viewerSeatId:seat};
  const present=plan?.cast.filter(p=>p.placeId===placeId) ?? [];
  const turnSeq=plan?.turnSeq ?? Number(branch.head_turn_seq);
  const context={...ref,realityId,callerSeatId:seat,actorId:seat!,asOfStateSeq:plan?.historical ? plan.stateSeq:undefined};
  const [self,memories,pending,history,activation]=await Promise.all([
    cast ? storedSeat(sql,context) : undefined,
    cast ? recallMemories(sql,{...context,query:text,entityRefs:present.map(p=>p.entityId),limit:8}) : [],
    cast ? listPendingSensoryReceipts(sql,{...context,limit:32}) : [],
    plan && !cast ? chronicle(sql,plan,placeId) : {tail:[],digests:[]},
    (plan && !plan.historical && turnSeq===Number(branch.head_turn_seq)+1 ? activateBeatCanon : simulateBeatActivation)(sql,scope,
      {sampleText:text,turnSeq,worldClockMs,placeId,sceneId:placeId ?? realityId,presentEntityIds:present.map(p=>p.entityId),
        audience:cast?"public_cast":role==="gm"?"gm":role==="narrator"?"narrator":"company"})]);
  const slugs=activation.activated.map(a=>a.slug);
  const revisions=await canonRevisions(sql,ref,slugs,!cast);
  const activeCanonRevs=Object.fromEntries(revisions.filter(r=>slugs.includes(r.slug) || !cast)
    .map(r=>[r.slug,r.deleted || !r.retcon_fence && !slugs.includes(r.slug) ? "retracted":String(!cast && r.retcon_fence?.revId || r.rev)]));
  const previous=plan?.entries[actor]?.activeCanonRevs ?? {};
  const remembered=slugs.filter(s=>!stateless && activeCanonRevs[s] && previous[s]===activeCanonRevs[s]);
  const entered=slugs.filter(s=>!remembered.includes(s));
  const canon=curateActivatedCanon(turnSeq,activation.activated,Object.fromEntries(remembered.map(s=>[s,"drop_to_ref"])));
  const wiki=activation.activated.flatMap((a,i)=>{
    const fence=revisions.find(r=>r.slug===a.slug)?.retcon_fence;
    if (fence) return [];
    return [{id:a.slug,promptSlot:a.promptSlot,content:canon.entries[i].text}];
  });
  const fences=revisions.flatMap(r=>r.retcon_fence && !r.deleted ? [r.retcon_fence]:[]);
  const input:SeatPrompt={role,seatId:seat,roleGuidance,toolSchemas:[doc],guidanceFragments:[],boundaries,
    publicWorld:world,showrunnerNotes,closingCraftReminder,directorNotes,
    personas:present.flatMap(p=>p.persona ? [{seatId:p.entityId,...p.persona}]:[]),
    identity:cast ? {originLens:self?.geologicalSelf.originLensIds.join("\n") ?? "",
      tier3Self:JSON.stringify(self?.geologicalSelf ?? {name:person.canonicalName})} : {world,writing,simulation},
    competence:self?.competenceEnvelope,sceneFrame:JSON.stringify({placeId,realityId,
      present:present.map(p=>({id:p.entityId,name:p.canonicalName}))}),topology:placeId ?? "",
    wiki,retconFences:cast ? [] : fences,
    digests:history.digests,verbatimTail:history.tail,tier2Memories:memories.map(m=>m.subjectiveText),
    tier1Slots:self?.workingSlots.map(s=>s.text) ?? [],salience:seat ? [plan?.alerts.get(seat) ?? ""] : [],
    worldClockMs,sensoryReceipts:pending.map(r=>extractAndStripThoughtSpans(r.perceivedText).publicProse),newestBeat:text};
  const config={statelessWindow:stateless};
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
        ${json(sql,hashes)},${json(sql,tokens)},${cacheHitRatio},${cause},${remembered},${entered},${remembered},${json(sql,withheld ?? [])})
      ON CONFLICT (world_id,branch_id,literary_turn_seq,take_id,beat_index,seat_id) DO UPDATE SET
      zone_hashes=excluded.zone_hashes,zone_tokens=excluded.zone_tokens,cache_hit_ratio=excluded.cache_hit_ratio,
      cache_break_cause=excluded.cache_break_cause,remembered_slugs=excluded.remembered_slugs,
      entered_or_updated_slugs=excluded.entered_or_updated_slugs,withheld_items=excluded.withheld_items,
      available_unopened_slugs=ARRAY(SELECT unnest(excluded.available_unopened_slugs) EXCEPT SELECT unnest(t.available_opened_slugs))`;
    return cause;
  }
  await trace(0);
  return {tools:tools as string[],prompt,activeCanonRevs,trace,canon:{remembered,entered,withheld}};
}
