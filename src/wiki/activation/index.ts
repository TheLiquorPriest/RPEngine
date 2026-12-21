// CORE §§8.2–8.4. The simulator and standing seats share the same prefiltered activation pass.
import { createHash } from "node:crypto";
import { Xoshiro128StarStar } from "../../kernel/sovereignty/prng";
import { readCut } from "../../kernel/cow/read";
import type { CanonActivationRule as Rule, NativeCanonActivation, LegacyTriggerFacetReadOnly,
  Tier3SharedBeliefScope, WikiEpistemicTier } from "../../kernel/types";
import { names, revisions, visibleDoc, visibleText } from "../compiler/articles";
import { renderer, type MacroEvaluator } from "../compiler/markup";
import { socialGraph, resolveTier3Scopes, readWikiPerspectives, type Attribution } from "../compiler/perspectives";
import { applyContinuity, formatRetconFenceForSeat, readRetconFences } from "../compiler/fences";
import { shelf } from "../modules";
import { hybridSearch, type Embedding } from "../search";
import { atomic, castRole, HeadSeqConflictError, lineage, requireOwner, viewer, type Db, type WikiScope } from "../search/scope";
import { conceptualKeyword, expandLegacyOutlets, matchesLegacyTrigger, matchesNativeKeyword, prepareRegex, scanText } from "./rules";
import { recordSeatContextTrace } from "./trace";
export { recordSeatContextTrace, markCanonSlugOpened, readCanonArticleForSeat, type SeatContextTrace } from "./trace";
export { previewBindWizard, applyBindWizard, retireLegacyTriggers } from "./bind";
export { formatRetconFenceForSeat } from "../compiler/fences";
export { resolveTier3Scopes } from "../compiler/perspectives";
export { matchesLegacyTrigger, matchesNativeKeyword, validateNativeActivation, expandLegacyOutlets } from "./rules";

export type PromptCacheZone = 1 | 2 | 3;
export function promptCacheZone(slot: Rule["promptSlot"]): PromptCacheZone {
  if (slot === "WORLD_LAW" || slot === "CRAFT_VOICE") return 1;
  if (slot === "POST_HISTORY_CRAFT") return 3;
  return 2;
}
export interface BeatAsk {
  sampleText: string;
  asOfStateSeq?: number;
  stateSeq?: number;
  seatRole?: string;
  seatId?: string;
  takeId?: string;
  beatIndex?: number;
  recalledEntityIds?: readonly string[];
  collectiveIds?: readonly string[];
  originLensIds?: readonly string[];
  activeCanonRevs?: Readonly<Record<string,string>>;
  zoneHashes?: object;
  zoneTokens?: object;
  cacheHitRatio?: number;
  cacheBreakCause?: string;
  greeting?: boolean;
  turnSeq: number;
  worldClockMs: number;
  sceneId?: string;
  placeId?: string;
  presentEntityIds?: readonly string[];
  blueprintIds?: readonly string[];
  horizonIds?: readonly string[];
  /** Newest first, already projected for the same seat. */
  priorTurns?: readonly string[];
  queryEmbedding?: Embedding;
  semanticHits?: readonly string[];
  manualSlugs?: readonly string[];
  audience?: Rule["audienceLayers"][number];
  macroEvaluator?: MacroEvaluator;
}
type Trigger = "graph_bound"|"always_on"|"keyword"|"semantic"|"sticky_linger"|"manual"|"retcon_fence"|"perspective";
interface Candidate {
  id:string;
  slug:string;
  title:string;
  revision:string;
  tier:WikiEpistemicTier;
  scope?:Tier3SharedBeliefScope;
  native:NativeCanonActivation;
  legacy?:LegacyTriggerFacetReadOnly;
  active:number|null;
  until:number|null;
  cooldown:number|null;
  tokens:number;
}
export interface ActiveArticle {
  slug:string;
  title:string;
  markdown:string;
  trigger:Trigger;
  promptSlot:Rule["promptSlot"];
  cacheZone:PromptCacheZone;
  public:boolean;
  estimatedTokens:number;
  depth:number;
  rank?:number;
  epistemicTier?:WikiEpistemicTier;
  attribution?:Attribution;
  diamondConflict?:boolean;
}

export function estimatedTokens(text:string) { return Math.ceil(Buffer.byteLength(text)/4); }

function select(rows:Candidate[],beat:BeatAsk,present:Set<string>,semantic:Set<string>,social:Map<string,Attribution[]>,branchId:string) {
  const selected=new Map<Candidate,Trigger>();
  const groups=new Map<string,Candidate[]>();
  const draw=(key:string)=>new Xoshiro128StarStar(branchId,beat.turnSeq,key).nextFloat();
  const sample=scanText(beat.sampleText),prior=(beat.priorTurns ?? []).map(scanText);
  const fullScan=[sample,...prior].join("\n"),afterGreeting=prior.join("\n");
  for (const c of rows) {
    const n=c.native, legacy=c.legacy;
    const scan=legacy?.excludeGreeting && beat.greeting ? afterGreeting : fullScan;
    if (c.tier==="shared_belief" && !social.has(c.slug)) continue;
    let trigger:Trigger|undefined;
    if (n.presencePolicy==="always_active") trigger="always_on";
    else if (n.presencePolicy==="reference_only") {
      if (beat.manualSlugs?.includes(c.slug)) trigger="manual";
    } else if (n.boundEntityIds.some(id=>present.has(id)) || social.has(c.slug)) trigger="graph_bound";
    else if (n.customKeywordRule && matchesNativeKeyword(n.customKeywordRule,scan)) trigger="keyword";
    else if (n.vectorSemanticEnabled && semantic.has(c.slug)) trigger="semantic";
    if (legacy && trigger!=="always_on") {
      if (c.until!=null && beat.turnSeq<=c.until) trigger="sticky_linger";
      else {
        const delay=legacy.delayTurns ?? 0;
        if (delay>0 && beat.turnSeq<delay || c.cooldown!=null && beat.turnSeq<=c.cooldown) continue;
        if (!trigger && matchesLegacyTrigger(legacy,scan)) trigger="keyword";
        if (legacy.useProbability && draw("activation:"+c.id)>=legacy.probability) continue;
      }
    }
    if (!trigger) continue;
    const group=legacy?.inclusionGroup;
    if (group) {
      const bucket=groups.get(group.groupId) ?? [];
      bucket.push(c);
      groups.set(group.groupId,bucket);
    }
    selected.set(c,trigger);
  }
  for (const [id,bucket] of groups) {
    const group=(c:Candidate)=>c.legacy!.inclusionGroup!;
    const sticky=bucket.filter(c=>selected.get(c)==="sticky_linger");
    const pool=sticky.length ? sticky : bucket;
    const override=pool.filter(c=>group(c).groupOverride).sort((a,b)=>group(b).priority-group(a).priority);
    const total=pool.reduce((n,c)=>n+group(c).weight,0);
    const fraction=draw("group:"+id);
    let pick=fraction*total;
    const winner=override[0] ?? (total===0 ? pool[Math.floor(fraction*pool.length)] : pool.find(c=>(pick-=group(c).weight)<0));
    for (const c of bucket) if (c!==winner) selected.delete(c);
  }
  return selected;
}

async function run(sql:Db,initial:WikiScope,beat:BeatAsk,persist:boolean,allAudiences=false) {
  const role=beat.seatRole ?? initial.seatRole ?? beat.audience ?? "company";
  const cast=castRole(role) || castRole(initial.seatRole) || castRole(beat.seatId) || beat.audience==="public_cast";
  const s=cast ? {...initial,viewerSeatId:initial.viewerSeatId ?? initial.principal.seatId ?? beat.seatId,
    veilState:"down" as const} : initial;
  const v=viewer(s),seat=v.seat || beat.seatId || role;
  const audience=!v.omniscient ? "public_cast" : beat.audience ?? (role==="Narrator" ? "narrator" : role==="GM" ? "gm" : "company");
  const cut=await readCut(sql,{...s,asOfStateSeq:beat.asOfStateSeq ?? beat.stateSeq});
  if (persist && (cut.seq!==cut.headSeq || !["live","rehearsal"].includes(cut.disposition))) throw new HeadSeqConflictError();
  const graph=await socialGraph(sql,s,v,cut.seq,beat);
  const present=new Set([...beat.presentEntityIds ?? [],...graph.places.keys(),...graph.collectives.keys(),
    ...graph.roots,...beat.blueprintIds ?? [],...v.omniscient ? beat.horizonIds ?? [] : []]);
  if (graph.placeId) present.add(graph.placeId);
  const semantic=new Set(beat.semanticHits),sample=scanText(beat.sampleText);
  if (beat.queryEmbedding && sample.trim()) {
    const hits=await hybridSearch(sql,s,{query:sample,queryEmbedding:beat.queryEmbedding,asOfStateSeq:cut.seq,layers:[1,2]});
    for (const h of hits.items) if (h.sourceKind==="wiki" && h.ranks.semantic) semantic.add(h.sourceId);
  }
  const rows:Candidate[]=[],excluded:string[]=[],withheldItems:{slug:string;reason:string}[]=[];
  let cursor="";
  for (;;) {
    const page=await sql`with ${lineage(sql,s,v,cut.seq)},
      collections as (${shelf(sql,s,"collection",true)}),
      latest as (${revisions(sql,s,sql`a.slug>${cursor}`)}),
      catalog as (
        select slug as id,${names(sql,v)},state_seq,native_activation as native,legacy_trigger_facet as legacy,
          epistemic_tier as tier,tier3_scope as scope,needs_public_review,
          retcon_fence is not null and not coalesce((retcon_fence->>'retracted')::boolean,false) as fenced,
          ceil(octet_length(${v.omniscient ? sql`markdown_template` : visibleText(sql,v)})/4.0)::int tokens,
          branch_id||':'||state_seq::text as revision,
          (${visibleDoc(sql,v)} and (${v.omniscient && allAudiences} or native_activation->'audienceLayers' ? ${audience})) permitted
        from latest where not deleted and not exists(select from collections c where c.collection_id=latest.collection_id
          and (not c.enabled or c.deleted))
        order by id limit 200
      )
      select a.*,z.last_activated_turn_seq::float8 active,z.sticky_until_turn_seq::float8 until,
        z.cooldown_until_turn_seq::float8 cooldown from catalog a left join lateral (
        select state.* from lineage x join rpe_v5.rpe_wiki_activation_state state on state.branch_id=x.branch_id
          and state.state_seq<=x.cap and state.literary_turn_seq<${beat.turnSeq}
        where state.world_id=${s.worldId} and state.slug=a.id and state.state_seq>=a.state_seq
        order by x.hop desc,state.state_seq desc limit 1
      ) z on a.permitted and a.legacy is not null order by a.id limit 200`;
    for (const r of page) {
      if (persist && r.fenced && !v.omniscient) withheldItems.push({slug:r.id,reason:"continuity_retcon"});
      if (!r.permitted) {
        if (v.omniscient) excluded.push(r.id);
        if (persist) withheldItems.push({slug:r.id,reason:r.needs_public_review ? "protected_mystery" : "curtain"});
        continue;
      }
      if (r.legacy && r.native.customKeywordRule && !r.native.boundEntityIds.length)
        r.native.customKeywordRule=conceptualKeyword(r.native.customKeywordRule,r.legacy);
      if (r.legacy?.retired || r.legacy?.fallbackOnlyWhenUnbound && r.native.boundEntityIds.length) r.legacy=undefined;
      rows.push(r as Candidate);
    }
    if (page.length<200) break;
    cursor=page.at(-1)!.id;
  }
  if (rows.some(c=>c.native.customKeywordRule || c.legacy?.useRegex)) await prepareRegex();
  const social=resolveTier3Scopes(rows.flatMap(c=>c.tier==="shared_belief" && c.scope ? [{slug:c.slug,tier3Scope:c.scope}] : []),graph);
  const selected=select(rows,beat,present,semantic,social,s.branchId);
  const activated:ActiveArticle[]=[],remembered:string[]=[],entered:string[]=[];
  const activeCanonRevs:Record<string,string>=Object.create(null);
  const fences=v.omniscient ? await readRetconFences(sql,s,cut.seq,true) : [];
  const availableOnRequest=rows.filter(c=>!selected.has(c) && (c.tier!=="shared_belief" || social.has(c.slug)))
    .map(c=>({slug:c.slug,title:applyContinuity(c.title,fences),estimatedTokens:c.tokens,opened:false}));
  const recalled=new Set([...present,...beat.recalledEntityIds ?? []]);
  for (const c of selected.keys()) for (const id of c.native.boundEntityIds) recalled.add(id);
  function deliver(article:ActiveArticle,revision:string) {
    activeCanonRevs[article.slug] ??= revision;
    if (beat.activeCanonRevs?.[article.slug]===revision && article.rank!==0) remembered.push(article.slug);
    else { activated.push(article); entered.push(article.slug); }
  }
  const retractedSlugs:string[]=[];
  for (const f of fences) {
    if (f.retracted) {
      if (beat.activeCanonRevs?.[f.slug]!=="retracted") retractedSlugs.push(f.slug);
      continue;
    }
    if (f.effectiveTurnSeq<=cut.contextHorizonTurnSeq && !f.entityRefs.some(id=>recalled.has(id))) continue;
    const markdown=formatRetconFenceForSeat([f],role);
    deliver({slug:f.slug,title:"",markdown,trigger:"retcon_fence",rank:0,cacheZone:2,promptSlot:"ACTIVE_CANON",
      public:false,estimatedTokens:estimatedTokens(markdown),depth:0},f.revId);
  }
  const bodies=new Map<string,string>(),providers=new Map<string,string>();
  const choices=[...selected.keys()];
  for (let offset=0;offset<choices.length;offset+=100) {
    const ids=choices.slice(offset,offset+100).map(c=>c.id);
    const docs=await sql`with ${lineage(sql,s,v,cut.seq)},
      latest as (${revisions(sql,s,sql`a.slug=any(${ids}::text[])`)})
      select slug,${visibleText(sql,v)} body from latest where ${visibleDoc(sql,v)} limit ${ids.length}`;
    if (docs.length!==ids.length) throw new HeadSeqConflictError();
    for (const doc of docs) bodies.set(doc.slug,doc.body);
  }
  for (const c of choices) {
    const outlet=c.legacy?.outletName;
    if (outlet) providers.set(outlet,[providers.get(outlet),bodies.get(c.id)].filter(Boolean).join("\n"));
  }
  for (let offset=0;offset<choices.length;offset+=50) {
    const batch=choices.slice(offset,offset+50);
    const texts=batch.map(c=>c.legacy ? expandLegacyOutlets(bodies.get(c.id)!,providers) : bodies.get(c.id)!);
    const render=await renderer(sql,s,v,cut.seq,texts,beat.macroEvaluator,beat.turnSeq);
    for (const [index,c] of batch.entries()) {
      const body=applyContinuity(render(c.slug,texts[index]).resolvedText,fences);
      const parts=social.get(c.slug) ?? [undefined];
      for (const attribution of parts) {
        const markdown=attribution ? attribution.header+"\n"+body : body;
        const revision=createHash("sha256").update(c.revision).update(markdown).digest("hex");
        deliver({slug:c.slug,title:applyContinuity(c.title,fences),markdown,epistemicTier:c.tier,trigger:selected.get(c)!,depth:0,
          promptSlot:"ACTIVE_CANON",cacheZone:2,public:c.tier!=="meta_secret" && c.native.audienceLayers.includes("public_cast"),
          estimatedTokens:estimatedTokens(markdown),...(attribution && {attribution,diamondConflict:attribution.diamondConflict})},revision);
      }
    }
  }
  if (!v.omniscient && v.seat && present.size) {
    const actor=v.seat.replace(/^(character|ensemble|understudy):/,"");
    let cursor:string|undefined;
    do {
      const page=await readWikiPerspectives(sql,s,actor,{asOfStateSeq:cut.seq,subjectIds:[...present],cursor,limit:200});
      for (const belief of page.items) {
        const markdown="["+belief.epistemicMode+"] "+belief.claimMd;
        deliver({slug:"belief:"+belief.beliefRevId,title:belief.claimFacet,markdown,epistemicTier:"character_perspective",
          trigger:"perspective",depth:0,promptSlot:"ACTIVE_CANON",cacheZone:2,public:false,estimatedTokens:estimatedTokens(markdown)},
          belief.beliefRevId);
      }
      cursor=page.nextCursor ?? undefined;
    } while (cursor);
  }
  for (const f of fences) if (f.retracted) activeCanonRevs[f.slug]="retracted";
  const zone2Tokens=activated.reduce((n,a)=>n+a.estimatedTokens,0);
  if (persist && "savepoint" in sql) {
    const states=choices.flatMap(c=>{
      if (!c.legacy) return [];
      const start=selected.get(c)==="sticky_linger" ? c.active! : beat.turnSeq;
      const until=start+Math.max(0,(c.legacy.stickyTurns ?? 0)-1);
      return [{slug:c.id,start,until,cooldown:until+(c.legacy.cooldownTurns ?? 0)}];
    });
    if (states.length) await sql`insert into rpe_v5.rpe_wiki_activation_state
      (world_id,branch_id,slug,state_seq,literary_turn_seq,last_activated_turn_seq,sticky_until_turn_seq,cooldown_until_turn_seq)
      select ${s.worldId},${s.branchId},slug,${cut.seq},${beat.turnSeq},start,until,cooldown
      from jsonb_to_recordset(${JSON.stringify(states)}::text::jsonb)
        x(slug text,start bigint,until bigint,cooldown bigint)
      on conflict(world_id,branch_id,slug,state_seq) do update set literary_turn_seq=excluded.literary_turn_seq,
        last_activated_turn_seq=excluded.last_activated_turn_seq,sticky_until_turn_seq=excluded.sticky_until_turn_seq,
        cooldown_until_turn_seq=excluded.cooldown_until_turn_seq`;
    await recordSeatContextTrace(sql,{worldId:s.worldId,branchId:s.branchId,stateSeq:cut.seq,turnSeq:beat.turnSeq,
      seatId:seat,seatRole:role,beatIndex:beat.beatIndex ?? 0,takeId:beat.takeId ?? "initial",
      rememberedSlugs:remembered,enteredOrUpdatedSlugs:entered,availableUnopenedSlugs:availableOnRequest.map(a=>a.slug),
      withheldItems,cacheHitRatio:beat.cacheHitRatio,
      cacheBreakCause:beat.cacheBreakCause,zoneTokens:beat.zoneTokens ?? {2:zone2Tokens},
      zoneHashes:beat.zoneHashes ?? {2:createHash("sha256").update(JSON.stringify(activated)).digest("hex")}});
  }
  return {activated,zone2Tokens,activeCanonRevs,availableOnRequest,rememberedSlugs:remembered,
    ...(v.omniscient && {retractedSlugs}),membraneExcludedSlugs:v.omniscient ? excluded : null};
}

export function simulateBeatActivation(sql:Db,s:WikiScope,beat:BeatAsk & {allAudiences?:boolean}) {
  return run(sql,s,beat,false,beat.allAudiences);
}
export function activateBeatCanon(sql:Db,s:WikiScope,beat:BeatAsk) {
  requireOwner(s,true);
  return atomic(sql,async tx=>{
    await tx`select pg_advisory_xact_lock(hashtext(${s.worldId+":"+s.branchId}))`;
    return run(tx,s,beat,true);
  });
}

export type Curation = "keep" | "drop_to_ref" | "bring_back";
export interface CanonDelivery {
  turnSeq: number;
  entries: { slug: string; full: boolean; text: string }[];
}
export function curateActivatedCanon(turnSeq: number, activated: readonly ActiveArticle[],
  actions: Readonly<Record<string, Curation>> = {}, prior?: CanonDelivery): CanonDelivery {
  const sent = new Set(prior?.turnSeq === turnSeq ? prior.entries.map(e => e.slug) : []);
  return {
    turnSeq, entries: activated.map(a => {
      const action = Object.hasOwn(actions, a.slug) ? actions[a.slug] : undefined;
      const full = a.rank===0 || (action ? action !== "drop_to_ref" : !sent.has(a.slug));
      return { slug: a.slug, full, text: full ? a.markdown : `[[${a.slug}|${a.title.replace(/\s+/g, " ")}]]` };
    })
  };
}
