// CORE §§8.2–8.4. The simulator and standing seats share the same prefiltered activation pass.
import { createHash } from "node:crypto";
import { Xoshiro128StarStar } from "../../kernel/sovereignty/prng";
import { effective, readCut } from "../../kernel/cow/read";
import type { CanonActivationRule as Rule, NativeCanonActivation, LegacyTriggerFacetReadOnly,
  Tier3SharedBeliefScope, WikiEpistemicTier } from "../../kernel/types";
import { entryEnabled, suppressedLegacy, unboundLegacy, worldBookDisclaimer, names, revisions, visibleDoc, visibleText } from "../compiler/articles";
import { renderer, type MacroEvaluator } from "../compiler/markup";
import { socialGraph, resolveTier3Scopes, readWikiPerspectives, type Attribution } from "../compiler/perspectives";
import { applyContinuity, formatRetconFenceForSeat, readRetconFences } from "../compiler/fences";
import { inEnabledCollection, shelf } from "../modules";
import { hybridSearch, type Embedding } from "../search";
import { atomic, castRole, HeadSeqConflictError, lineage, requireOwner, viewer, type Tier2BackstageSubfacet, type Db, type WikiScope } from "../search/scope";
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
export async function readWikiSettings(sql:Db,scope:{worldId:string;branchId:string}) {
  const {worldId:w,branchId}=scope;
  const fullBranchId=branchId.startsWith(w+":") ? branchId : w+":"+branchId;
  const rows=await sql`select distinct on (key) key,value from rpe_v5.rpe_system_setting
    where (scope,world_id,branch_id) in (('global','',''),('world',${w},''),('branch',${w},${fullBranchId}))
      and key in ('wiki.inlineTokenBudget','wiki.scanDepthTurns','wiki.maxRecursionPasses')
    order by key,case scope when 'branch' then 0 when 'world' then 1 else 2 end limit 3`;
  const settings={inlineTokenBudget:50000,scanDepthTurns:2,maxRecursionPasses:3};
  for (const key of Object.keys(settings) as (keyof typeof settings)[]) {
    const value=rows.find(r=>r.key==="wiki."+key)?.value;
    if (Number.isInteger(value) && value>=0) settings[key]=value;
  }
  return settings;
}
export interface BeatAsk {
  signal?:AbortSignal;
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
  inlineTokenBudget?: number;
  maxRecursionPasses?: number;
  queryEmbedding?: Embedding;
  semanticHits?: readonly string[];
  manualSlugs?: readonly string[];
  audience?: Rule["audienceLayers"][number];
  macroEvaluator?: MacroEvaluator;
}
type Trigger = "graph_bound"|"always_on"|"keyword"|"semantic"|"recursive"|"sticky_linger"|"manual"|"retcon_fence"|"perspective";
type Match = {trigger:Trigger;depth:number};
type DropReason = "inline_budget"|"outlet_only"|"inclusion_group"|"cooldown"|"probability";
type Dropped = {slug:string;title:string;estimatedTokens:number;reason:DropReason};
interface Candidate {
  id:string;
  entityId?:string|null;
  slug:string;
  title:string;
  revision:string;
  tier:WikiEpistemicTier;
  subfacet?:Tier2BackstageSubfacet;
  category?:string;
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
  tier2Subfacet?:Tier2BackstageSubfacet;
  attribution?:Attribution;
  diamondConflict?:boolean;
}

export function estimatedTokens(text:string) { return Math.ceil(Buffer.byteLength(text)/4); }

// Binding retires the fallback triggers and clocks. Keep the import facet
// itself for rank, recursion boundaries and outlet rendering.
function fallbackTriggers(c:Candidate) {
  return c.legacy?.fallbackOnlyWhenUnbound && c.native.boundEntityIds.length ? undefined : c.legacy;
}

function keyword(c:Candidate,text:string) {
  const rule=c.native.customKeywordRule,legacy=fallbackTriggers(c);
  return rule && matchesNativeKeyword(rule,text) || legacy &&
    matchesLegacyTrigger(legacy,text,{caseSensitive:rule?.caseSensitive,wholeWord:rule?.wholeWord});
}

async function select(rows:Candidate[],beat:BeatAsk,present:Set<string>,semantic:Set<string>,
  social:Map<string,Attribution[]>,branchId:string,maxPasses:number,loadBodies:(rows:Candidate[])=>Promise<Map<string,string>>,
  drop:(c:Candidate,reason:DropReason)=>void) {
  const selected=new Map<Candidate,Match>(),blocked=new Set<Candidate>();
  const groups=new Map<string,Candidate[]>();
  const draw=(key:string)=>new Xoshiro128StarStar(branchId,beat.turnSeq,key).nextFloat();
  function choose(c:Candidate,trigger:Trigger,depth:number) {
    const legacy=fallbackTriggers(c);
    if (legacy && trigger!=="always_on" && trigger!=="sticky_linger") {
      const delay=legacy.delayTurns ?? 0;
      if (beat.turnSeq<delay || c.cooldown!=null && beat.turnSeq<=c.cooldown) {
        blocked.add(c);
        drop(c,"cooldown");
        return;
      }
      if (legacy.useProbability && draw("activation:"+c.id)>=legacy.probability) {
        blocked.add(c);
        drop(c,"probability");
        return;
      }
    }
    selected.set(c,{trigger,depth});
  }
  const sample=scanText(beat.sampleText),prior=(beat.priorTurns ?? []).map(scanText);
  const fullScan=[sample,...prior].join("\n"),afterGreeting=prior.join("\n");
  for (const c of rows) {
    const n=c.native,legacy=fallbackTriggers(c);
    if (c.tier==="shared_belief" && !social.has(c.slug)) continue;
    let trigger:Trigger|undefined;
    if (n.presencePolicy==="always_active") trigger="always_on";
    else if (legacy && c.until!=null && beat.turnSeq<=c.until) trigger="sticky_linger";
    else if (n.presencePolicy==="reference_only") {
      if (beat.manualSlugs?.includes(c.slug)) trigger="manual";
    } else if (n.boundEntityIds.some(id=>present.has(id)) || social.has(c.slug)) trigger="graph_bound";
    else {
      if (!legacy?.delayUntilRecursion) {
        const skipSample=legacy?.excludeGreeting && beat.greeting;
        let scan=skipSample ? afterGreeting : fullScan;
        if (legacy?.scanDepthMessages && legacy.scanDepthMessages>0) {
          const priorSlice=prior.slice(0,Math.ceil(legacy.scanDepthMessages/2));
          scan=(skipSample ? priorSlice : [sample,...priorSlice]).join("\n");
        }
        if (keyword(c,scan)) trigger="keyword";
      }
      if (!trigger && n.vectorSemanticEnabled && semantic.has(c.slug)) trigger="semantic";
    }
    if (trigger) choose(c,trigger,0);
  }

  // A candidate joins exactly one frontier. Its seeded draw and clocks are
  // constant within the beat, even if several paths reach the same article.
  let frontier=[...selected.keys()].filter(c=>!c.legacy?.preventRecursion);
  for (let pass=1;pass<=maxPasses && frontier.length;pass++) {
    const bodies=await loadBodies(frontier);
    const scan=frontier.map(c=>scanText(bodies.get(c.id)!)).filter(Boolean).join("\n");
    if (!scan.trim()) break;
    const next:Candidate[]=[];
    for (const c of rows) {
      if (selected.has(c) || blocked.has(c) || c.tier==="shared_belief" && !social.has(c.slug) ||
          c.native.presencePolicy!=="when_connected_to_scene" || c.legacy?.excludeRecursion) continue;
      if (!keyword(c,scan)) continue;
      choose(c,"recursive",pass);
      if (selected.has(c) && !c.legacy?.preventRecursion) next.push(c);
    }
    frontier=next;
  }

  for (const c of selected.keys()) {
    const group=fallbackTriggers(c)?.inclusionGroup;
    if (group) {
      const bucket=groups.get(group.groupId) ?? [];
      bucket.push(c);
      groups.set(group.groupId,bucket);
    }
  }
  for (const [id,bucket] of groups) {
    const group=(c:Candidate)=>fallbackTriggers(c)!.inclusionGroup!;
    const sticky=bucket.filter(c=>selected.get(c)?.trigger==="sticky_linger");
    const pool=sticky.length ? sticky : bucket;
    const override=pool.filter(c=>group(c).groupOverride).sort((a,b)=>group(b).priority-group(a).priority);
    const total=pool.reduce((n,c)=>n+group(c).weight,0);
    const fraction=draw("group:"+id);
    let pick=fraction*total;
    const winner=override[0] ?? (total===0 ? pool[Math.floor(fraction*pool.length)] : pool.find(c=>(pick-=group(c).weight)<0));
    for (const c of bucket) if (c!==winner) {
      selected.delete(c);
      drop(c,"inclusion_group");
    }
  }
  return selected;
}

function priorityOrder(selected:Map<Candidate,Match>,kind:Map<Candidate,number>) {
  const rank=(trigger:Trigger)=>trigger==="always_on" ? 0 :
    trigger==="graph_bound" || trigger==="manual" || trigger==="sticky_linger" ? 1 : 2;
  return (a:Candidate,b:Candidate)=>{
    const x=selected.get(a)!,y=selected.get(b)!;
    return rank(x.trigger)-rank(y.trigger) || x.depth-y.depth ||
      (a.native.salienceRank ?? a.legacy?.priority ?? 100)-(b.native.salienceRank ?? b.legacy?.priority ?? 100) ||
      (x.depth===0 ? (kind.get(a) ?? 4)-(kind.get(b) ?? 4) : (a.legacy?.orderValue ?? 100)-(b.legacy?.orderValue ?? 100)) ||
      (a.slug<b.slug ? -1 : a.slug>b.slug ? 1 : 0);
  };
}

async function run(sql:Db,initial:WikiScope,beat:BeatAsk,persist:boolean,allAudiences=false) {
  beat.signal?.throwIfAborted();
  const role=beat.seatRole ?? initial.seatRole ?? beat.audience ?? "company";
  const cast=castRole(role) || castRole(initial.seatRole) || castRole(beat.seatId) || beat.audience==="public_cast";
  const s=cast ? {...initial,viewerSeatId:initial.viewerSeatId ?? initial.principal.seatId ?? beat.seatId,
    veilState:"down" as const} : {...initial,currentTurnSeq:beat.turnSeq,
      seatRole:/^(narrator|editor)$/i.test(role) ? role : initial.seatRole ?? role};
  const v=viewer(s),seat=v.seat || beat.seatId || role;
  const normRole=String(role).toLowerCase();
  const audience=!v.omniscient ? "public_cast" : beat.audience ?? (normRole==="narrator" ? "narrator" : normRole==="gm" ? "gm" : "company");
  const settings=beat.inlineTokenBudget==null || beat.maxRecursionPasses==null ? await readWikiSettings(sql,s) : undefined;
  const inlineTokenBudget=beat.inlineTokenBudget ?? settings!.inlineTokenBudget;
  const maxRecursionPasses=beat.maxRecursionPasses ?? settings!.maxRecursionPasses;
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
    beat.signal?.throwIfAborted();
    const page=await sql`with ${lineage(sql,s,v,cut.seq)},
      collections as (${shelf(sql,s,"collection",true)}),
      latest as materialized (${revisions(sql,s,sql`a.slug>${cursor}`,200)}),
      catalog as (
        select slug as id,entity_id as "entityId",${names(sql,v)},state_seq,native_activation as native,legacy_trigger_facet as legacy,
          epistemic_tier as tier,tier2_subfacet as subfacet,tier3_scope as scope,needs_public_review,
          coalesce(collection_id,tier3_scope->>'axis') as category,${suppressedLegacy(sql,s)} as suppressed,
          retcon_fence is not null and not coalesce((retcon_fence->>'retracted')::boolean,false) as fenced,
          ceil(octet_length(${visibleText(sql,v)})/4.0)::int tokens,
          branch_id||':'||state_seq::text as revision,
          (${visibleDoc(sql,v)} and (${v.omniscient && allAudiences} or native_activation->'audienceLayers' ? ${audience})) permitted
        from latest where not deleted and ${entryEnabled(sql)} and ${inEnabledCollection(sql)}
        order by id limit 200
      )
      select a.*,scan.page_slug,z.last_activated_turn_seq::float8 active,z.sticky_until_turn_seq::float8 until,
        z.cooldown_until_turn_seq::float8 cooldown from latest scan left join catalog a on a.id=scan.page_slug left join lateral (
        select state.* from lineage x join rpe_v5.rpe_wiki_activation_state state on state.branch_id=x.branch_id
          and state.state_seq<=x.cap and state.literary_turn_seq<${beat.turnSeq}
        where state.world_id=${s.worldId} and state.slug=a.id and state.state_seq>=a.state_seq
        order by x.hop desc,state.state_seq desc limit 1
      ) z on a.permitted and a.legacy is not null and a.legacy->>'retired' is distinct from 'true'
        and (a.legacy->>'fallbackOnlyWhenUnbound' is distinct from 'true' or jsonb_array_length(a.native->'boundEntityIds')=0)
      order by scan.page_slug limit 200`;
    beat.signal?.throwIfAborted();
    for (const r of page) {
      if (r.id==null) continue;
      if (persist && r.fenced && !v.omniscient) withheldItems.push({slug:r.id,reason:"continuity_retcon"});
      if (r.suppressed) continue;
      if (!r.permitted) {
        if (v.omniscient) excluded.push(r.id);
        if (persist) withheldItems.push({slug:r.id,reason:r.needs_public_review ? "protected_mystery" : "curtain"});
        continue;
      }
      if (r.legacy && r.native.customKeywordRule && !r.native.boundEntityIds.length)
        r.native.customKeywordRule=conceptualKeyword(r.native.customKeywordRule,r.legacy);
      if (r.legacy?.retired && r.legacy.outletOnly) continue;
      if (r.native.presencePolicy==="reference_only" && r.legacy?.retired===true && !beat.manualSlugs?.includes(r.slug)) continue;
      if (r.legacy?.retired) r.legacy=undefined;
      rows.push(r as Candidate);
    }
    if (page.length<200) break;
    cursor=page.at(-1)!.page_slug;
  }
  const topic=(value:string)=>value.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu," ").trim();
  const bound=new Set<string>();
  for (const c of rows) if (c.native.boundEntityIds.length) {
    bound.add(topic(c.title));
    for (const id of c.native.boundEntityIds) bound.add(topic(id));
  }
  bound.delete("");
  const legacy=(c:Candidate)=>unboundLegacy(c.native,c.legacy);
  const eligible=rows.filter(c=>!legacy(c) || ![c.title,...c.legacy?.primaryKeys ?? []].some(k=>bound.has(topic(k))));
  if (eligible.some(c=>c.native.customKeywordRule?.matchMode==="re2" || fallbackTriggers(c)?.useRegex)) await prepareRegex();
  const social=resolveTier3Scopes(eligible.flatMap(c=>c.tier==="shared_belief" && c.scope ? [{slug:c.slug,tier3Scope:c.scope}] : []),graph);
  const fences=v.omniscient ? await readRetconFences(sql,s,cut.seq,true) : [];
  const dropped:Dropped[]=[];
  function drop(c:Candidate,reason:DropReason,tokens=c.tokens) {
    dropped.push({slug:c.slug,title:applyContinuity(c.title,fences),estimatedTokens:tokens,reason});
  }
  const bodies=new Map<string,string>();
  async function loadBodies(candidates:Candidate[]) {
    const missing=candidates.filter(c=>!bodies.has(c.id));
    for (let offset=0;offset<missing.length;offset+=100) {
      beat.signal?.throwIfAborted();
      const ids=missing.slice(offset,offset+100).map(c=>c.id);
      const docs=await sql`with ${lineage(sql,s,v,cut.seq)},
        latest as (${revisions(sql,s,sql`a.slug=any(${ids}::text[])`)})
        select slug,${visibleText(sql,v)} body from latest where ${visibleDoc(sql,v)} limit ${ids.length}`;
      if (docs.length!==ids.length) throw new HeadSeqConflictError();
      for (const doc of docs) bodies.set(doc.slug,v.omniscient ? applyContinuity(doc.body,fences) : doc.body);
    }
    return bodies;
  }
  const scanBeat=allAudiences && fences.length && beat.priorTurns
    ? {...beat,priorTurns:beat.priorTurns.map(text=>applyContinuity(text,fences))} : beat;
  const selected=await select(eligible,scanBeat,present,semantic,social,s.branchId,maxRecursionPasses,loadBodies,drop);
  const activated:ActiveArticle[]=[],remembered:string[]=[],entered:string[]=[];
  const activeCanonRevs:Record<string,string>=Object.create(null);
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
  const providers=new Map<string,string>(),outletOnly:Candidate[]=[],standalone:Candidate[]=[];
  await loadBodies([...selected.keys()]);
  const stamp=[...selected.keys()].some(legacy) ? await worldBookDisclaimer(sql,s,cut.seq) : undefined;
  const stamped=(c:Candidate,body:string)=>legacy(c) ? stamp+"\n\n"+body : body;
  for (const c of selected.keys()) {
    const outlet=c.legacy?.outletName;
    if (outlet) providers.set(outlet,[providers.get(outlet),stamped(c,bodies.get(c.id)!)].filter(Boolean).join("\n"));
    if (c.legacy?.outletOnly) {
      outletOnly.push(c);
      drop(c,"outlet_only");
    } else standalone.push(c);
  }
  // Charge the full rendered match before checking what this seat remembers.
  // All social attributions for one article are admitted together.
  const direct=standalone.filter(c=>selected.get(c)?.depth===0);
  const entityIds=(c:Candidate)=>[c.entityId,...(c.native.boundEntityIds ?? [])].filter((id):id is string=>!!id);
  const bindings=[...new Set(direct.flatMap(entityIds))];
  const kindRank=new Map([["person",0],["collective",1],["item",2],["place",3]]);
  const kinds=new Map<string,number>();
  if (bindings.length) {
    const rows=await sql`select entity_id,kind from (${effective(sql,cut)}) e
      where not deleted and entity_id=any(${bindings}::text[]) limit ${bindings.length}`;
    for (const row of rows) kinds.set(row.entity_id,kindRank.get(row.kind) ?? 4);
  }
  const priority=new Map(direct.map(c=>[c,entityIds(c).reduce((n,id)=>Math.min(n,kinds.get(id) ?? 4),4)]));
  standalone.sort(priorityOrder(selected,priority));
  const budgetKept:Candidate[]=[],budgetOverflow:{c:Candidate;estimatedTokens:number}[]=[];
  let usedTokens=0;
  for (let offset=0;offset<standalone.length;offset+=50) {
    beat.signal?.throwIfAborted();
    const batch=standalone.slice(offset,offset+50);
    const texts=batch.map(c=>c.legacy ? expandLegacyOutlets(bodies.get(c.id)!,providers) : bodies.get(c.id)!);
    const render=await renderer(sql,s,v,cut.seq,texts,beat.macroEvaluator,beat.turnSeq);
    for (const [index,c] of batch.entries()) {
      const body=stamped(c,applyContinuity(render(c.slug,texts[index]).resolvedText,fences));
      const {trigger,depth}=selected.get(c)!;
      const parts:ActiveArticle[]=(social.get(c.slug) ?? [undefined]).map(attribution=>{
        const markdown=attribution ? attribution.header+"\n"+body : body;
        return {slug:c.slug,title:applyContinuity(c.title,fences),markdown,epistemicTier:c.tier,trigger,depth,
          ...(legacy(c) && {rank:2}),...(v.omniscient && c.subfacet && {tier2Subfacet:c.subfacet}),
          promptSlot:"ACTIVE_CANON",cacheZone:2,public:c.tier!=="meta_secret" && c.native.audienceLayers.includes("public_cast"),
          estimatedTokens:estimatedTokens(markdown),...(attribution && {attribution,diamondConflict:attribution.diamondConflict})};
      });
      const tokens=parts.reduce((sum,p)=>sum+p.estimatedTokens,0);
      if (trigger!=="always_on" && inlineTokenBudget>0 && usedTokens+tokens>inlineTokenBudget) {
        budgetOverflow.push({c,estimatedTokens:tokens});
        drop(c,"inline_budget",tokens);
        continue;
      }
      usedTokens+=tokens;
      budgetKept.push(c);
      for (const part of parts) {
        const revision=createHash("sha256").update(c.revision).update(part.markdown).digest("hex");
        deliver(part,revision);
      }
    }
  }
  const available=(c:Candidate,tokens=c.tokens)=>({
    slug:c.slug,title:applyContinuity(c.title,fences),estimatedTokens:tokens,opened:false,
    category:(v.omniscient && c.category) || c.tier,
    proximity:4*c.native.boundEntityIds.filter(id=>present.has(id)).length +
      (social.has(c.slug) ? 3 : 0)+(semantic.has(c.slug) ? 2 : 0)+(selected.has(c) ? 1 : 0),
  });
  const availableOnRequest=budgetOverflow.map(({c,estimatedTokens})=>available(c,estimatedTokens));
  for (const c of eligible) if (!selected.has(c) && !c.legacy?.outletOnly && (c.tier!=="shared_belief" || social.has(c.slug)))
    availableOnRequest.push(available(c));
  if (!v.omniscient && v.seat && present.size) {
    const actor=v.seat.replace(/^(character|ensemble|understudy):/,"");
    const page=await readWikiPerspectives(sql,s,actor,{asOfStateSeq:cut.seq,subjectIds:[...present],limit:8,signal:beat.signal});
    for (const belief of page.items) {
      const markdown="["+belief.epistemicMode+"] "+belief.claimMd;
      deliver({slug:"belief:"+belief.beliefRevId,title:belief.claimFacet,markdown,epistemicTier:"character_perspective",
        trigger:"perspective",depth:0,promptSlot:"ACTIVE_CANON",cacheZone:2,public:false,estimatedTokens:estimatedTokens(markdown)},
        belief.beliefRevId);
    }
  }
  for (const f of fences) if (f.retracted) activeCanonRevs[f.slug]="retracted";
  const zone2Tokens=activated.reduce((n,a)=>n+a.estimatedTokens,0);
  beat.signal?.throwIfAborted();
  if (persist && "savepoint" in sql) {
    const states=[...budgetKept,...outletOnly].flatMap(c=>{
      const legacy=fallbackTriggers(c);
      if (!legacy) return [];
      const start=selected.get(c)?.trigger==="sticky_linger" ? c.active! : beat.turnSeq;
      const until=start+Math.max(0,(legacy.stickyTurns ?? 0)-1);
      return [{slug:c.id,start,until,cooldown:until+(legacy.cooldownTurns ?? 0)}];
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
  return {activated,zone2Tokens,inlineTokenBudget,dropped,activeCanonRevs,availableOnRequest,rememberedSlugs:remembered,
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
