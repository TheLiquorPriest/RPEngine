// CORE §§5.1, 8.2–8.3. A social axis has its own partial order. Personal beliefs stay in Minds.
import type { Tier3SharedBeliefScope } from "../../kernel/types";
import { readCut } from "../../kernel/cow/read";
import { lineage as mindLineage, authorizeProjection } from "../../minds/tiers/access";
import { belief, beliefRows } from "../../minds/tiers/beliefs";
import { disclosure, dispositionTemplate } from "../../minds/tiers/disposition";
import { episodes } from "../../minds/tiers/episodes";
import { lineage, viewer, invalid, pageSize, SeatForbiddenError, type Db, type Viewer, type WikiScope } from "../search/scope";
import { names, revisions, visibleDoc, visibleText } from "./articles";
import { renderer } from "./markup";

export interface SceneScope {
  signal?:AbortSignal;
  placeId?:string;
  presentEntityIds?:readonly string[];
  collectiveIds?:readonly string[];
  originLensIds?:readonly string[];
  worldClockMs?:number;
}
interface Node { name:string; parents:string[] }
export interface SocialGraph {
  places:Map<string,Node>;
  collectives:Map<string,Node>;
  roots:string[];
  placeId?:string;
  origins:Set<string>;
}
export interface Attribution {
  axis:Tier3SharedBeliefScope["scopeKind"];
  id:string;
  header:string;
  hops:number;
  diamondConflict:boolean;
}
export async function socialGraph(sql:Db,s:WikiScope,v:Viewer,seq:number,scene:SceneScope):Promise<SocialGraph> {
  const actor=v.seat.replace(/^(character|ensemble|understudy):/,"");
  const ids=[...new Set([actor,...scene.presentEntityIds ?? []].filter(Boolean))];
  const [row]=await sql`with ${lineage(sql,s,v,seq)}, relations as (
    select distinct on (r.relation_id) r.* from lineage l join rpe_v5.rpe_relation_rev r
      on r.branch_id=l.branch_id and r.state_seq<=l.cap
    where r.world_id=${s.worldId} and r.reality_id=${s.realityId} and r.from_entity_id=any(${ids}::text[])
    order by r.relation_id,l.hop desc,r.state_seq desc
  ), seat as (
    select c.* from lineage l join rpe_v5.rpe_cast_seat_config c using(branch_id)
    where c.world_id=${s.worldId} and c.actor_id=${actor} and c.state_seq<=l.cap
    order by l.hop desc,c.state_seq desc limit 1
  )
  select array(select to_entity_id from relations where not deleted and (${v.omniscient} or visibility='public')
      and relation_type in ('member_of','holds_office_in') and valid_from_clock_ms<=${scene.worldClockMs ?? 0}
      and (valid_until_clock_ms is null or valid_until_clock_ms>${scene.worldClockMs ?? 0})) as memberships,
    (select geological_self->'originLensIds' from seat where not deleted) as origins`;
  const roots=new Set<string>([...scene.collectiveIds ?? [],...row.memberships]);
  const places=new Map<string,Node>(),collectives=new Map<string,Node>();
  const origins=new Set<string>([...scene.originLensIds ?? [],...row.origins ?? []]);
  let placeId=scene.placeId;
  const seen=new Set<string>();
  let frontier=[...ids,...roots,...placeId ? [placeId] : []];
  while (frontier.length) {
    scene.signal?.throwIfAborted();
    const batch=[...new Set(frontier.splice(0,200))].filter(id=>!seen.has(id));
    if (!batch.length) continue;
    for (const id of batch) seen.add(id);
    const nodes=await sql`with ${lineage(sql,s,v,seq)}, current as (
      select distinct on (e.entity_id) e.entity_id,e.canonical_name,e.state_json,e.kind,e.physical_parent,e.deleted
      from lineage l join rpe_v5.rpe_entity_rev e on e.branch_id=l.branch_id and e.state_seq<=l.cap
      where e.world_id=${s.worldId} and e.reality_id=${s.realityId} and e.entity_id=any(${batch}::text[])
      order by e.entity_id,l.hop desc,e.state_seq desc
    ) select * from current where not deleted limit 200`;
    for (const n of nodes) {
      const id=n.entity_id, state=n.state_json;
      if (id===actor && !placeId && n.physical_parent?.pose?.placeId) {
        placeId=n.physical_parent.pose.placeId;
        frontier.push(placeId!);
      }
      if (n.kind!=="place" && n.kind!=="collective") continue;
      const isPlace=n.kind==="place";
      if (!isPlace && ids.includes(id)) roots.add(id);
      const parents:string[]=isPlace ? state.place?.parentPlaceIds ?? [] :
        [state.collectiveMeta?.parentCollectiveId].filter(Boolean);
      (isPlace ? places : collectives).set(id,{name:n.canonical_name,parents});
      frontier.push(...parents.filter(p=>!seen.has(p)));
    }
  }
  return {places,collectives,roots:[...roots],placeId,origins};
}

function hops(nodes:Map<string,Node>,root:string) {
  const distance=new Map([[root,0]]);
  for (const [id,n] of distance) for (const p of nodes.get(id)?.parents ?? [])
    if (!distance.has(p)) distance.set(p,n+1);
  return distance;
}

export function resolveTier3Scopes(rows: readonly {slug:string; tier3Scope:Tier3SharedBeliefScope}[], graph:SocialGraph) {
  const result=new Map<string,Attribution[]>();
  function add(slug:string,part:Attribution) {
    const list=result.get(slug) ?? [];
    const old=list.find(a=>a.axis===part.axis && a.id===part.id);
    if (!old) list.push(part);
    else { old.diamondConflict ||= part.diamondConflict; old.hops=Math.min(old.hops,part.hops); }
    result.set(slug,list);
  }
  function axis(root:string,nodes:Map<string,Node>,kind:"place"|"collective") {
    const distances=hops(nodes,root);
    const matches=rows.flatMap(({slug,tier3Scope:t})=>t.scopeKind!==kind ? [] :
      (kind==="place" ? t.placeIds! : t.collectiveIds!).filter(id=>distances.has(id))
        .map(id=>({slug,id,hops:distances.get(id)!})));
    // Only suppress an actual ancestor. A different branch of a DAG is incomparable.
    const narrowed=new Set<string>();
    for (const id of new Set(matches.map(m=>m.id)))
      for (const ancestor of hops(nodes,id).keys()) if (ancestor!==id && distances.get(ancestor)!>distances.get(id)!)
        narrowed.add(ancestor);
    const surviving=matches.filter(m=>!narrowed.has(m.id));
    for (const m of surviving) add(m.slug,{
      axis:kind,id:m.id,hops:m.hops,diamondConflict:surviving.some(n=>n.id!==m.id && n.hops===m.hops),
      header:(kind==="place" ? "[Common talk in " : "[Doctrine of ")+(nodes.get(m.id)?.name ?? m.id)+"]",
    });
  }
  if (graph.placeId) axis(graph.placeId,graph.places,"place");
  const inherited=new Set<string>();
  for (const root of graph.roots) for (const id of hops(graph.collectives,root).keys()) {
    if (id!==root) inherited.add(id);
  }
  for (const root of graph.roots) if (!inherited.has(root)) axis(root,graph.collectives,"collective");
  for (const {slug,tier3Scope:t} of rows) {
    if (t.scopeKind==="everyone") add(slug,{axis:"everyone",id:"everyone",header:"[Common talk]",hops:0,diamondConflict:false});
    if (t.scopeKind==="origin_lens") for (const id of t.originLensIds!) if (graph.origins.has(id))
      add(slug,{axis:t.scopeKind,id,header:"[Origin Lens: "+id+"]",hops:0,diamondConflict:false});
  }
  return result;
}

// Work out ties before pagination. A narrower article on another page still wins.
export async function wikiAttributions(sql:Db,s:WikiScope,v:Viewer,seq:number,scene:SceneScope,
  page?:readonly {slug:string; tier3_scope?:Tier3SharedBeliefScope}[]) {
  const result=new Map<string,{attributions:Attribution[];diamondConflict:boolean}>();
  const scoped=(page ?? []).filter(r=>r.tier3_scope);
  if (page && !scoped.length) return result;
  const contextual=!!(scene.placeId || v.seat || scene.collectiveIds?.length || scene.originLensIds?.length);
  const placeIds=scoped.flatMap(r=>r.tier3_scope!.placeIds ?? []);
  const collectiveIds=scoped.flatMap(r=>r.tier3_scope!.collectiveIds ?? []);
  const graph=await socialGraph(sql,s,v,seq,contextual ? scene : {
    ...scene,presentEntityIds:[...placeIds,...collectiveIds],collectiveIds,
    originLensIds:scoped.flatMap(r=>r.tier3_scope!.originLensIds ?? []),
  });
  const candidates:{slug:string;tier3Scope:Tier3SharedBeliefScope}[]=[];
  if (contextual) {
    let after="";
    for (;;) {
      scene.signal?.throwIfAborted();
      const rows=await sql`with ${lineage(sql,s,v,seq)}, latest as materialized (${revisions(sql,s,sql`a.slug>${after}`,200)}),
        relevant as (select slug as key,${names(sql,v)},tier3_scope from latest
        where ${visibleDoc(sql,v)} and epistemic_tier='shared_belief' and tier3_scope is not null
          and (tier3_scope->>'scopeKind'='everyone' or tier3_scope->'placeIds' ?| ${[...graph.places.keys(),scene.placeId ?? ""]}::text[]
            or tier3_scope->'collectiveIds' ?| ${[...graph.collectives.keys(),...graph.roots]}::text[]
            or tier3_scope->'originLensIds' ?| ${[...graph.origins]}::text[])
        )
        select l.page_slug as key,r.slug,r.tier3_scope from latest l left join relevant r on l.page_slug=r.key
        order by l.page_slug limit 200`;
      scene.signal?.throwIfAborted();
      for (const r of rows) if (r.slug!=null) candidates.push({slug:r.slug,tier3Scope:r.tier3_scope});
      if (rows.length<200) break;
      after=rows[rows.length-1].key;
    }
  }
  const resolved=resolveTier3Scopes(candidates,graph);
  if (!page) {
    for (const [slug,attributions] of resolved)
      result.set(slug,{attributions,diamondConflict:attributions.some(a=>a.diamondConflict)});
    return result;
  }
  for (const r of scoped) {
    const t=r.tier3_scope!;
    const attributions=contextual ? resolved.get(r.slug) ?? [] :
      (t.placeIds ?? [undefined]).flatMap(placeId=>
        resolveTier3Scopes([{slug:r.slug,tier3Scope:t}],{...graph,placeId}).get(r.slug) ?? []);
    result.set(r.slug,{attributions,diamondConflict:attributions.some(a=>a.diamondConflict)});
  }
  return result;
}

export async function readWikiPerspectives(sql:Db,s:WikiScope,actorId:string,ask:{
  asOfStateSeq?:number; asOfTurnSeq?:number; limit?:number; cursor?:string; q?:string; subjectId?:string; subjectIds?:readonly string[];
  lens?:"spoiler_safe"|"character"|"omniscient"; characterSeatId?:string; signal?:AbortSignal;
}={}) {
  ask.signal?.throwIfAborted();
  const v=viewer(s,ask.lens,ask.characterSeatId);
  if (!v.omniscient && v.seat.replace(/^(character|understudy|ensemble):/,"")!==actorId) throw new SeatForbiddenError();
  const cut=await readCut(sql,{...s,asOfStateSeq:ask.asOfStateSeq,asOfTurnSeq:ask.asOfTurnSeq});
  const key={worldId:s.worldId,branchId:s.branchId,realityId:s.realityId,asOfStateSeq:cut.seq,actorId};
  authorizeProjection({...key,callerPrincipal:s.principal,veilState:v.omniscient ? "open" : "down"});
  const limit=pageSize(ask.limit);
  let cursor:unknown;
  if (ask.cursor) {
    try { cursor=JSON.parse(ask.cursor); } catch { invalid("Invalid perspective cursor."); }
    if (!Array.isArray(cursor) || cursor.length!==3 || cursor.some(k=>typeof k!=="string")) invalid("Invalid perspective cursor.");
  }
  // Join Wiki subjects through the same membrane before sorting and seeking. Even an
  // opaque page token must never contain the slug of a hidden article.
  const idsFilter=ask.subjectIds?.length ? [...ask.subjectIds] : undefined;
  const filter=idsFilter ? sql`b.subject_kind='wiki' or b.subject_id=any(${idsFilter}::text[])` : sql`true`;
  const wiki=sql`select subject_id from minds where subject_kind='wiki'`;
  const matching=sql`a.slug in (${wiki}) ${idsFilter ? sql`and (a.slug=any(${idsFilter}::text[])
    ${v.omniscient ? sql`` : sql`or a.slug in (select p.slug from lineage l join rpe_v5.rpe_wiki_article p
      on p.branch_id=l.branch_id and p.world_id=${s.worldId} and p.state_seq<=l.cap
      where p.public_slug=any(${idsFilter}::text[]) and p.slug in (${wiki}))`})` : sql``}`;
  ask.signal?.throwIfAborted();
  const rows=await sql`with ${mindLineage(sql,key)},
    minds as materialized (${beliefRows(sql,sql`${actorId}`,filter)}),
    docs as materialized (with ${lineage(sql,s,v,cut.seq)}, latest as (${revisions(sql,s,matching)})
      select slug as internal,${names(sql,v)} from latest where exists (${wiki}) and ${visibleDoc(sql,v)}),
    candidates as (
      select m.*,coalesce(d.slug,m.subject_id) exposed from minds m left join docs d
        on m.subject_kind='wiki' and d.internal=m.subject_id
      where (m.subject_kind<>'wiki' or d.slug is not null)
        ${v.omniscient ? sql`` : sql`and not (m.subject_kind='item' and m.claim_facet='custody' and m.stance='deceived')`}
    )
    select * from candidates where true
      ${ask.subjectIds ? sql`and exposed=any(${[...ask.subjectIds]}::text[])` : sql``}
      ${ask.subjectId ? sql`and exposed=${ask.subjectId}` : sql``}
      ${ask.q ? sql`and (exposed ilike ${"%"+ask.q+"%"} or claim_md ilike ${"%"+ask.q+"%"})` : sql``}
      ${Array.isArray(cursor) ? sql`and (subject_kind,exposed,claim_facet)>(${cursor[0]},${cursor[1]},${cursor[2]})` : sql``}
    order by subject_kind,exposed,claim_facet limit ${limit+1}`;
  ask.signal?.throwIfAborted();
  const selected=rows.slice(0,limit);
  const ids=[...new Set(selected.flatMap(r=>r.supporting_episode_ids as string[]))];
  const evidence=ids.length ? await sql<{
    episodeId:string;mode:string;sourceActorId:string|null;summaryMd:string;literaryTurnSeq:number|null;stateSeq:number;
    retcon_disposition:string|null;retcon_fence_id:string|null;
  }[]>`with ${mindLineage(sql,key)}
    select episode_id as "episodeId",mode,source_actor_id as "sourceActorId",summary_md as "summaryMd",
      retcon_disposition,retcon_fence_id,
      literary_turn_seq::float8 as "literaryTurnSeq",state_seq::float8 as "stateSeq"
    from (${episodes(sql,key,actorId)}) e where episode_id=any(${ids}::uuid[]) limit ${ids.length}` : [];
  const template=await dispositionTemplate(sql,{...key,callerPrincipal:s.principal,veilState:v.omniscient ? "open" : "down"},
    [...selected,...evidence]);
  const items=selected.map(r=>({...belief({...r,subject_id:r.exposed},s.branchId,v.omniscient),...disclosure(r,template)}));
  const last=items.at(-1);
  const page={items,nextCursor:rows.length>limit && last ? JSON.stringify([last.subjectKind,last.subjectId,last.claimFacet]) : null};
  const provenance=evidence.map(({retcon_disposition,retcon_fence_id,...episode})=>({
    ...episode,...disclosure({retcon_disposition,retcon_fence_id},template)
  }));
  ask.signal?.throwIfAborted();
  let reality:{slug:string;title:string;entityId:string|null;body:string}[]=[];
  if (v.omniscient && page.items.length) {
    const wikiSubjects=[...new Set(page.items.filter(b=>b.subjectKind==="wiki").map(b=>b.subjectId))];
    const entitySubjects=[...new Set(page.items.filter(b=>b.subjectKind!=="wiki").map(b=>b.subjectId))];
    const matches=sql`(a.slug=any(${wikiSubjects}::text[]) or a.entity_id=any(${entitySubjects}::text[]))`;
    // An article can be rebound or deleted. A newer revision of the same
    // slug still shadows a matching entity revision at this cut.
    reality=await sql`with ${lineage(sql,s,v,cut.seq)},
      docs as (${revisions(sql,s,sql`${matches} and not a.deleted`)})
      select slug,title,entity_id as "entityId",${visibleText(sql,v)} body from docs a
      where ${visibleDoc(sql,v)} and epistemic_tier='objective_truth' and ${matches}
        and not exists (select from lineage l join rpe_v5.rpe_wiki_article newer
          on newer.branch_id=l.branch_id and newer.state_seq<=l.cap
          where newer.world_id=a.world_id and newer.slug=a.slug and (l.hop,newer.state_seq)>(a.hop,a.state_seq))
      order by slug limit 200`;
  }
  const render=reality.length ? await renderer(sql,s,v,cut.seq,reality.map(r=>r.body)) : undefined;
  ask.signal?.throwIfAborted();
  return { actorId,epistemicTier:"character_perspective" as const,asOfStateSeq:cut.seq,asOfTurnSeq:cut.asOfTurnSeq,
    nextCursor:page.nextCursor,items:page.items.map(b=>({...b,
      provenance:provenance.filter(p=>b.supportingEpisodeIds.includes(p.episodeId)),
      ...(v.omniscient && {reality:reality.filter(r=>b.subjectKind==="wiki" ? r.slug===b.subjectId : r.entityId===b.subjectId)
        .map(r=>({slug:r.slug,title:r.title,markdown:render!(r.slug,r.body).resolvedText}))}),
    })) };
}
