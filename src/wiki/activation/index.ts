// CORE §8.3 and API ch. 6. A simulator runs the same deterministic selection as turn
// opening. Only the latter appends CoW persistence, and never to a peer seat's state.
import { Xoshiro128StarStar } from "../../kernel/sovereignty/prng";
import type { CanonActivationRule as Rule } from "../../kernel/types";
import { revisions, visibleDoc, visibleText } from "../compiler/articles";
import { linksOf, renderer, type MacroEvaluator } from "../compiler/markup";
import { collectionView } from "../modules";
import { hybridSearch, type Embedding } from "../search";
import {
  atomic, HeadSeqConflictError, invalid, lineage, requireOwner, viewer,
  type Db, type WikiScope
} from "../search/scope";

export type PromptCacheZone = 1 | 2 | 3;
export function promptCacheZone(slot: Rule["promptSlot"]): PromptCacheZone {
  if (slot === "WORLD_LAW" || slot === "CRAFT_VOICE") return 1;
  if (slot === "POST_HISTORY_CRAFT") return 3;
  return 2;
}
export interface BeatAsk {
  sampleText: string;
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
type Trigger = "graph_bound" | "always_on" | "keyword" | "semantic" | "sticky_linger" | "recursive" | "manual";
interface Candidate {
  revision: string;
  slug: string;
  title: string;
  handle?: string;
  rule: Rule;
  body: string;
  since: number;
  active?: number;
  until?: number;
  clock?: number;
  cooldown?: number;
  scene?: string;
}
export interface ActiveArticle {
  slug: string;
  title: string;
  markdown: string;
  trigger: Trigger;
  promptSlot: Rule["promptSlot"];
  cacheZone: PromptCacheZone;
  public: boolean;
  estimatedTokens: number;
  depth: number;
}

function keyword(rule: Rule, text: string) {
  const haystack = rule.caseSensitive ? text : text.toLowerCase();
  const matches = (key: string) => {
    if (!key) return false;
    if (!rule.wholeWord) return haystack.includes(rule.caseSensitive ? key : key.toLowerCase());
    const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp("(?<![\\p{L}\\p{N}_])" + escaped + "(?![\\p{L}\\p{N}_])", rule.caseSensitive ? "u" : "iu").test(text);
  };
  if (!rule.primaryKeys?.some(matches)) return false;
  const secondary = rule.secondaryKeys;
  if (!secondary?.length) return true;
  switch (rule.secondaryLogic ?? "AND_ANY") {
    case "AND_ANY": return secondary.some(matches);
    case "AND_ALL": return secondary.every(matches);
    case "NOT_ANY": return !secondary.some(matches);
    case "NOT_ALL": return !secondary.every(matches);
  }
}
export function estimatedTokens(text: string) {
  return Math.ceil(Buffer.byteLength(text) / 4);
}

async function select(sql: Db, s: WikiScope, beat: BeatAsk, rows: Candidate[], semantic: Set<string>) {
  const v = viewer(s);
  const present = new Set([
    beat.placeId, ...beat.presentEntityIds ?? [], ...beat.blueprintIds ?? [],
    ...(v.omniscient ? beat.horizonIds ?? [] : [])
  ]);
  const chosen = new Map<string, ActiveArticle>();
  const groups = new Set<string>();
  const draw = (id: string) => new Xoshiro128StarStar(s.branchId, beat.turnSeq, id).nextFloat();
  let frontier: Candidate[] = [];
  for (let depth = 0; depth <= 4; depth++) {
    const candidates = new Map<Candidate, Trigger>();
    const buckets = new Map<string, Candidate[]>();
    const sources = frontier.filter(c => !c.rule.recursion.noCascadeOut && c.rule.recursion.maxDepth >= depth);
    if (depth && !sources.length) break;
    const targets = new Set(sources.flatMap(c => linksOf(c.body).map(link => link.target)));
    for (const c of rows) {
      const r = c.rule, p = r.persistence, group = r.inclusionGroup;
      if (chosen.has(c.slug) || group && groups.has(group.groupId)) continue;
      const sticky = (c.until != null && beat.turnSeq <= c.until) ||
        (c.clock != null && beat.worldClockMs < c.clock) || (c.scene != null && c.scene === beat.sceneId);
      if (beat.turnSeq < c.since + (p.minTurnDelay ?? 0)) continue;
      let trigger: Trigger | undefined;
      if (!depth && sticky) trigger = "sticky_linger";
      else {
        if (c.cooldown != null && beat.turnSeq <= c.cooldown) continue;
        if (depth) {
          if (r.recursion.noCascadeIn || depth > r.recursion.maxDepth || r.mode === "manual") continue;
          if (targets.has(c.slug) || targets.has(c.title) || c.handle && targets.has(c.handle) ||
            sources.some(src => keyword(r, src.body))) trigger = "recursive";
        } else if (!r.recursion.cascadeOnly) {
          if (r.mode === "manual") {
            if (beat.manualSlugs?.includes(c.slug)) trigger = "manual";
          } else if (r.boundEntityIds?.some(id => present.has(id))) trigger = "graph_bound";
          else if (r.mode === "always_on") trigger = "always_on";
          else if (r.mode === "triggered" && keyword(r, [beat.sampleText, ...(beat.priorTurns ?? [])
            .slice(0, Math.max(0, r.scanDepthTurns - 1))].join("\n"))) trigger = "keyword";
          else if (r.vectorSemanticEnabled && semantic.has(c.slug)) trigger = "semantic";
        }
        if (!trigger || draw("activation:" + c.slug) >= r.probability) continue;
      }
      if (group) {
        if (group.weight <= 0) continue;
        const bucket = buckets.get(group.groupId) ?? [];
        bucket.push(c);
        buckets.set(group.groupId, bucket);
      }
      candidates.set(c, trigger);
    }
    for (const [id, bucket] of buckets) {
      const sticky = bucket.filter(c => candidates.get(c) === "sticky_linger");
      const pool = sticky.length ? sticky : bucket;
      const priority = Math.max(...pool.map(c => c.rule.inclusionGroup!.priority));
      const eligible = pool.filter(c => c.rule.inclusionGroup!.priority === priority);
      let pick = draw("group:" + id) * eligible.reduce((sum, c) => sum + c.rule.inclusionGroup!.weight, 0);
      const winner = eligible.find(c => (pick -= c.rule.inclusionGroup!.weight) < 0) ?? eligible.at(-1);
      for (const c of bucket) if (c !== winner) candidates.delete(c);
      groups.add(id);
    }
    // Group losers, non-matches and untriggered articles never need their text fetched or
    // evaluated. Pin each read to the immutable editorial revision used for the rule.
    frontier = [...candidates.keys()];
    const byId = new Map(frontier.map(c => [c.revision, c]));
    for (let offset = 0; offset < frontier.length; offset += 200) {
      const ids = frontier.slice(offset, offset + 200).map(c => c.revision);
      const bodies = await sql`with ${lineage(sql, s, v, beat.turnSeq)},
        docs as (
          select r.receipt_id,r.after_slice doc from lineage l join rpe_v5.rpe_kernel_receipt r
            on r.branch_id=l.branch_id and r.turn_seq<=l.cap
          where r.world_id=${s.worldId} and r.reality_id=${s.realityId} and r.op_kind='wiki.article'
            and r.receipt_id=any(${ids}::uuid[]) and r.superseded_by_receipt_id is null
        ) select receipt_id,${visibleText(sql, v)} body from docs where ${visibleDoc(sql, v)} limit 200`;
      if (bodies.length !== ids.length) throw new HeadSeqConflictError();
      const render = await renderer(sql, s, v, beat.turnSeq, bodies.map(row => row.body), beat.macroEvaluator);
      for (const row of bodies) {
        const c = byId.get(row.receipt_id)!;
        c.body = render(c.slug, row.body).resolvedText;
      }
    }
    for (const [c, trigger] of candidates) {
      const promptSlot = c.rule.promptSlot;
      chosen.set(c.slug, {
        slug: c.slug, title: c.title, markdown: c.body, trigger, depth, promptSlot,
        public: c.rule.audienceLayers.includes("public_cast"), cacheZone: promptCacheZone(promptSlot), estimatedTokens: estimatedTokens(c.body)
      });
    }
  }
  return [...chosen.values()];
}

async function run(sql: Db, s: WikiScope, beat: BeatAsk, persist: boolean, allAudiences = false) {
  const v = viewer(s), seat = v.seat || "owner";
  const audience = !v.omniscient ? "public_cast" : beat.audience ?? "company";
  const rows: Candidate[] = [], excluded: string[] = [];
  const semantic = new Set(beat.semanticHits);
  if (beat.queryEmbedding) {
    const hits = await hybridSearch(sql, s, {
      query: beat.sampleText, queryEmbedding: beat.queryEmbedding,
      asOfTurnSeq: beat.turnSeq, layers: [1, 2]
    });
    for (const h of hits.items) if (h.sourceKind === "wiki" && h.ranks.semantic) semantic.add(h.sourceId);
  }
  let cursor = "";
  for (; ;) {
    const page = await sql`with ${lineage(sql, s, v, beat.turnSeq)},
      collections as materialized (${collectionView(sql, s)}),
      latest as (${revisions(sql, s, sql`a.slug>${cursor}`)}),
      rules as (
        select a.*,coalesce(nullif(c.activation_rule,'null'::jsonb),doc->'activationRule') rule
        from latest a left join collections c on c.collection_id=a.doc->>'collectionId'
        where coalesce(c.enabled,true) and not (doc->>'deleted')::boolean
      ), catalog as (
        select *, (${visibleDoc(sql, v)} and (${v.omniscient && allAudiences}
          or rule->'audienceLayers' ? ${audience})) permitted
        from rules order by slug limit 200
      )
      select a.slug,permitted,case when permitted then doc->>'title' end title,
        case when permitted then doc->>'humanHandle' end handle,case when permitted then rule end rule,
        case when permitted then a.receipt_id end revision,a.turn_seq::float8 since,
        z.activated_at_turn_seq::float8 active,z.sticky_until_turn_seq::float8 until,
        z.sticky_until_clock_ms clock,z.cooldown_until_turn_seq::float8 cooldown,z.scene_id scene
      from catalog a left join lateral (
        select state.* from lineage x join rpe_v5.rpe_wiki_activation_state state on state.branch_id=x.branch_id
          and state.turn_seq<=x.cap and state.turn_seq<${beat.turnSeq}
        where state.world_id=${s.worldId} and state.reality_id=${s.realityId} and state.seat_id=${seat}
          and state.slug=a.slug and state.activated_at_turn_seq>=a.turn_seq
        order by x.hop desc,state.turn_seq desc limit 1
      ) z on a.permitted order by a.slug limit 200`;
    for (const r of page) {
      if (!r.permitted) excluded.push(r.slug);
      else rows.push(r as Candidate);
    }
    if (page.length < 200) break;
    cursor = page.at(-1)!.slug;
  }
  const activated = await select(sql, s, beat, rows, semantic);
  if (persist) {
    const catalog = new Map(rows.map(r => [r.slug, r]));
    const states = activated.map(a => {
      const c = catalog.get(a.slug)!, p = c.rule.persistence;
      const sticky = a.trigger === "sticky_linger";
      const start = sticky ? c.active! : beat.turnSeq;
      const until = p.kind === "turns" ? start + p.value! - 1 : null;
      const clock = p.kind === "clock_duration" ? (sticky ? c.clock : beat.worldClockMs + p.value!) : null;
      const scene = p.kind === "scene" ? beat.sceneId ?? invalid("Scene persistence needs a scene.") : null;
      return { slug: a.slug, start, until, clock, scene, cooldown: (until ?? beat.turnSeq) + (p.cooldownTurns ?? 0) };
    });
    await sql`delete from rpe_v5.rpe_wiki_activation_state where world_id=${s.worldId} and branch_id=${s.branchId}
      and reality_id=${s.realityId} and seat_id=${seat} and turn_seq>=${beat.turnSeq}`;
    if (states.length) await sql`insert into rpe_v5.rpe_wiki_activation_state
      (world_id,branch_id,reality_id,seat_id,slug,turn_seq,activated_at_turn_seq,sticky_until_turn_seq,
        sticky_until_clock_ms,cooldown_until_turn_seq,scene_id)
      select ${s.worldId},${s.branchId},${s.realityId},${seat},slug,${beat.turnSeq},start,until,clock,cooldown,scene
      from jsonb_to_recordset(${JSON.stringify(states)}::text::jsonb)
        x(slug text,start bigint,until bigint,clock float8,cooldown bigint,scene text) limit ${states.length}`;
  }
  return {
    activated, zone2Tokens: activated.reduce((sum, a) => sum + (a.cacheZone === 2 ? a.estimatedTokens : 0), 0),
    membraneExcludedSlugs: v.omniscient ? excluded : s.principal.principalKind === "owner" ? excluded.length : null
  };
}

export function simulateBeatActivation(sql: Db, s: WikiScope, beat: BeatAsk & { allAudiences?: boolean }) {
  return run(sql, s, beat, false, beat.allAudiences);
}
export function activateBeatCanon(sql: Db, s: WikiScope, beat: BeatAsk) {
  requireOwner(s, true);
  return atomic(sql, async tx => {
    await tx`select pg_advisory_xact_lock(hashtext(${s.worldId + ":" + s.branchId}))`;
    const [b] = await tx`select head_seq from rpe_v5.rpe_branch where world_id=${s.worldId}
      and branch_id=${s.branchId} and disposition<>'discarded' limit 1`;
    if (!b || ![beat.turnSeq, beat.turnSeq - 1].includes(Number(b.head_seq))) throw new HeadSeqConflictError();
    return run(tx, s, beat, true);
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
      const full = action ? action !== "drop_to_ref" : !sent.has(a.slug);
      return { slug: a.slug, full, text: full ? a.markdown : `[[${a.slug}|${a.title.replace(/\s+/g, " ")}]]` };
    })
  };
}
