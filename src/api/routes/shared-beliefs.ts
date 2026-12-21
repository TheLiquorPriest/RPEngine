// CORE §5.1 and UX §6.4. Personal knowledge is a separate projection.
// Check the entire winning facet set, even when the override is on a later page.
import { lineage as mindLineage } from "../../minds/tiers/access";
import { beliefRows } from "../../minds/tiers/beliefs";
import { effective } from "../../kernel/cow/read";
import { names, revisions, visibleDoc } from "../../wiki/compiler/articles";
import { socialGraph, resolveTier3Scopes, wikiAttributions } from "../../wiki/compiler/perspectives";
import { lineage as wikiLineage, viewer } from "../../wiki/search/scope";
import { scope } from "../server/template";
import { ref, slice, type Context, type Head } from "../server/wire";

export async function sharedBeliefs(c:Context,h:Head,q:{
  limit?:number;sharedWikiCursor?:string;q?:string;subjectId?:string;subjectKind?:string;claimFacet?:string;
}) {
  const {sql}=c,actorId=c.params.actorId,s=scope(c,h),v=viewer(s),limit=q.limit ?? 50;
  const graph=await socialGraph(sql,s,{...v,seat:actorId},h.at,{worldClockMs:h.clock});
  const key={...ref(c),actorId,realityId:h.r,asOfStateSeq:h.at};
  const rows=await sql`with ${wikiLineage(sql,s,v,h.at)}, articles as (
    select slug as internal,${names(sql,v)},entity_id,tier3_scope->>'scopeKind' as axis
    from (${revisions(sql,s)}) a where epistemic_tier='shared_belief' and ${visibleDoc(sql,v)}
      and case tier3_scope->>'scopeKind'
        when 'everyone' then true
        when 'place' then tier3_scope->'placeIds' ?| ${[...graph.places.keys()]}::text[]
        when 'collective' then tier3_scope->'collectiveIds' ?| ${[...graph.collectives.keys(),...graph.roots]}::text[]
        when 'origin_lens' then tier3_scope->'originLensIds' ?| ${[...graph.origins]}::text[]
        else false end
  ), page as (
    select * from articles where slug>${q.sharedWikiCursor ?? ""}
      ${q.subjectId ? sql`and slug=${q.subjectId}` : sql``}
      ${q.q ? sql`and (strpos(lower(title),lower(${q.q}))>0 or strpos(lower(slug),lower(${q.q}))>0)` : sql``}
      order by slug limit ${limit+1}
  ), personal as (with ${mindLineage(sql,key)}
    select subject_kind,subject_id from (${beliefRows(sql,sql`${actorId}`,sql`b.subject_id in
      (select internal from page union all select entity_id from page)`)}) b
    ${v.omniscient ? sql`` : sql`where not (subject_kind='item' and claim_facet='custody' and stance='deceived')`})
  select slug,title,axis,exists(select from personal b where
    (b.subject_kind='wiki' and b.subject_id=p.internal) or (b.subject_kind<>'wiki' and b.subject_id=p.entity_id))
    as "overriddenByPersonalBelief" from page p order by slug limit ${limit+1}`;
  const page=slice(rows.map(r=>({slug:r.slug,title:r.title,subjectKind:"wiki",subjectId:r.slug,
    epistemicTier:"shared_belief",scopeKind:r.axis,overriddenByPersonalBelief:r.overriddenByPersonalBelief})),
    limit,r=>r.slug,h.at,h.r,h.cut.asOfTurnSeq);
  return {sharedWiki:page.items,sharedWikiNextCursor:page.nextCursor};
}

// UX §6.4. An empty attribution can mean either a different community or
// a more specific one. Compare applicability alone with the resolved set.
export async function narrowedArticle(c:Context,h:Head,v:ReturnType<typeof viewer>,placeId?:string) {
  const s=scope(c,h),{sql}=c,key=c.params.slug;
  const [row]=await sql`with ${wikiLineage(sql,s,v,h.at)}, visible as (
    select ${names(sql,v)},tier3_scope from (${revisions(sql,s,sql`a.slug in (
      select w.slug from lineage l join rpe_v5.rpe_wiki_article w using(branch_id)
      where w.world_id=${c.w} and w.state_seq<=l.cap and ${key} in (w.slug,w.public_slug,w.human_handle))`)}) w
    where ${visibleDoc(sql,v)} and epistemic_tier='shared_belief')
    select * from visible where slug=${key} or handle=${key} order by (slug=${key}) desc limit 1`;
  const axis=row?.tier3_scope?.scopeKind;
  if (axis!=="place" && axis!=="collective") return false;
  if (placeId || v.seat) {
    const scene={placeId,worldClockMs:h.clock};
    const graph=await socialGraph(sql,s,v,h.at,scene);
    if (!resolveTier3Scopes([{slug:row.slug,tier3Scope:row.tier3_scope}],graph).has(row.slug)) return false;
    const resolved=await wikiAttributions(sql,s,v,h.at,scene);
    return !resolved.has(row.slug);
  }
  if (!v.omniscient) return false;
  // In the editor there is no focal seat. Look for a strictly descending
  // edge chain on the same axis, excluding siblings and unrelated axes.
  const field=axis==="place" ? "placeIds" : "collectiveIds";
  const [match]=await sql`with recursive ${wikiLineage(sql,s,v,h.at)}, edges as (
    select entity_id child,parent from (${effective(sql,h.cut,{kind:axis})}) e
      cross join lateral jsonb_array_elements_text(case when e.kind='place' then e.state_json#>'{place,parentPlaceIds}'
        else jsonb_build_array(e.state_json#>>'{collectiveMeta,parentCollectiveId}') end) as p(parent)
    where not deleted and parent is not null
  ), narrower(id) as (
    select child from edges where parent=any(${row.tier3_scope[field]}::text[])
    union select child from edges join narrower on parent=id
  ) select 1 from (${revisions(sql,s)}) a where ${visibleDoc(sql,v)} and slug<>${row.slug}
    and epistemic_tier='shared_belief' and tier3_scope->>'scopeKind'=${axis}
    and (tier3_scope->${field}::text) ?| array(select id from narrower) limit 1`;
  return !!match;
}
