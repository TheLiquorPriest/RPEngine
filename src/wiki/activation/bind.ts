// CORE §8.3 and API §6. Preview and apply classify the same immutable article and entity revisions.
import { currentArticle, publicLayers, revisions, writeArticle } from "../compiler/articles";
import { advance, atomic, HeadSeqConflictError, invalid, lineage, missing, pageSize, requireOwner,
  type Db, type Edit, type WikiScope } from "../search/scope";
import type { Tier3SharedBeliefScope } from "../../kernel/types";

export interface BindSelection {
  slug:string;
  entityId?:string;
  boundEntityIds?:readonly string[];
  action?:"bind"|"keep_semantic_keyword"|"promote_tier3_shared_belief";
  tier3Scope?:Tier3SharedBeliefScope;
  retire?:boolean;
}
interface Preview {
  slug:string;
  title:string;
  stateSeq:number;
  candidates:{entityId:string; name:string; kind:string}[];
}
interface Ask { cursor?:string; limit?:number; collectionId?:string; q?:string; asOfStateSeq?:number }

export async function previewBindWizard(sql:Db,s:WikiScope,q:Ask={},slugs?:string[]) {
  const limit=pageSize(q.limit),v=requireOwner(s);
  const rows=await sql<(Preview & {headSeq:number})[]>`with ${lineage(sql,s,v,q.asOfStateSeq)},
    latest as (${revisions(sql,s,sql`a.slug>${q.cursor ?? ""} ${slugs ? sql`and a.slug=any(${slugs}::text[])` : sql``}`)}),
    page as materialized (
      select slug,title,human_handle,legacy_trigger_facet as facet,state_seq from latest
      where not deleted and legacy_trigger_facet->>'readOnlyMigrationFacet'='true'
        and legacy_trigger_facet->>'retired'='false'
        ${q.collectionId ? sql`and collection_id=${q.collectionId}` : sql``}
        ${q.q ? sql`and (title ilike ${"%"+q.q+"%"} or slug ilike ${"%"+q.q+"%"})` : sql``}
      order by slug limit ${limit+1}
    ), terms as (
      select distinct slug,lower(btrim(term)) term from page,
        unnest(array[title,slug,human_handle]||array(select jsonb_array_elements_text(facet->'primaryKeys'))) term
      where btrim(term)<>''
    ), people as (
      select distinct on (r.entity_id) r.entity_id,r.kind,r.canonical_name,r.human_handle,r.state_json,r.deleted
      from lineage l join rpe_v5.rpe_entity_rev r on r.branch_id=l.branch_id and r.state_seq<=l.cap
      where r.world_id=${s.worldId} and r.reality_id=${s.realityId}
      order by r.entity_id,l.hop desc,r.state_seq desc
    ), matches as (
      select distinct t.slug,p.entity_id,p.kind,p.canonical_name from people p,
        unnest(array[p.canonical_name,p.human_handle,p.entity_id]||array(select coalesce(a->>'name',a#>>'{}')
          from jsonb_array_elements(p.state_json->'aliases') a)) n,terms t
      where not p.deleted and lower(btrim(n))=t.term
    )
    select p.slug,p.title,p.state_seq::float8 as "stateSeq",(select cut::float8 from branches) as "headSeq",
      array(select json_build_object('entityId',m.entity_id,'name',m.canonical_name,'kind',m.kind)
        from matches m where m.slug=p.slug order by m.kind,m.entity_id) candidates
    from page p order by p.slug limit ${limit+1}`;
  const items=rows.slice(0,limit);
  return {headSeq:items[0]?.headSeq,nextCursor:rows.length>limit ? items.at(-1)!.slug : null,
    bucket1Exact:items.filter(a=>a.candidates.length===1),
    bucket2Ambiguous:items.filter(a=>a.candidates.length>1),
    bucket3Conceptual:items.filter(a=>!a.candidates.length).map(a=>({...a,
      choices:["keep_semantic_keyword","promote_tier3_shared_belief"]}))};
}

export async function applyBindWizard(sql:Db,s:WikiScope,q:Edit & {bindings:readonly BindSelection[]; retire?:boolean}) {
  return atomic(sql,async tx=>{
    const at=await advance(tx,s,q),slugs=[...new Set(q.bindings.map(b=>b.slug))];
    if (!slugs.length || slugs.length!==q.bindings.length) invalid("Select distinct articles.");
    const result=await previewBindWizard(tx,s,{limit:slugs.length},slugs);
    const candidates=new Map([...result.bucket1Exact,...result.bucket2Ambiguous,...result.bucket3Conceptual]
      .map(row=>[row.slug,row.candidates]));
    const articles=[];
    for (const item of q.bindings) {
      const choices=candidates.get(item.slug);
      const article=await currentArticle(tx,s,item.slug),facet=article?.legacyTriggerFacet;
      if (!choices || !article || !facet || facet.retired) throw new HeadSeqConflictError();
      const bind=(item.action ?? "bind")==="bind", promote=item.action==="promote_tier3_shared_belief";
      const ids=item.boundEntityIds ?? (item.entityId ? [item.entityId] : choices.length===1 ? [choices[0].entityId] : []);
      if (bind ? !ids.length || ids.some(id=>!choices.some(c=>c.entityId===id)) : choices.length || ids.length)
        invalid("Choose a matching candidate or a conceptual action.");
      const constant=article.nativeActivation.presencePolicy==="always_active";
      const nativeActivation={...article.nativeActivation,
        ...(promote && {audienceLayers:publicLayers}),
        presencePolicy:constant ? "always_active" as const : "when_connected_to_scene" as const,
        boundEntityIds:ids,...(!bind && {vectorSemanticEnabled:true,...(facet.primaryKeys.length && {
          customKeywordRule:{terms:facet.primaryKeys,matchMode:facet.useRegex ? "re2" as const : "any" as const,
            caseSensitive:article.nativeActivation.customKeywordRule?.caseSensitive ?? false,
            wholeWord:article.nativeActivation.customKeywordRule?.wholeWord ?? false},
        })})};
      const legacyTriggerFacet={...facet,retired:item.retire ?? q.retire ?? false,fallbackOnlyWhenUnbound:bind || constant,
        ...((bind || constant) && {cooldownTurns:0,delayTurns:0,stickyTurns:0,useProbability:false})};
      articles.push(await writeArticle(tx,s,at,{...article,nativeActivation,legacyTriggerFacet,
        ...(promote && {epistemicTier:"shared_belief",needsPublicReview:false,tier3Scope:item.tier3Scope ?? {scopeKind:"everyone"}})},
        false,false,"bind"));
    }
    if (s.branchId==="main" || s.branchId===s.worldId+":main")
      await tx`update rpe_v5.rpe_world set canon_rev=canon_rev+1,updated_at=${at.now} where world_id=${s.worldId}`;
    return {headSeq:at.seq,articles};
  });
}

export function retireLegacyTriggers(sql:Db,s:WikiScope,q:Edit & {slug:string}) {
  return atomic(sql,async tx=>{
    const at=await advance(tx,s,q);
    const article=await currentArticle(tx,s,q.slug);
    if (!article?.legacyTriggerFacet) missing();
    const legacyTriggerFacet={...article.legacyTriggerFacet,retired:true};
    const result=await writeArticle(tx,s,at,{...article,legacyTriggerFacet},false,false,"retire");
    if (s.branchId==="main" || s.branchId===s.worldId+":main")
      await tx`update rpe_v5.rpe_world set canon_rev=canon_rev+1,updated_at=${at.now} where world_id=${s.worldId}`;
    return {...result,headSeq:at.seq,legacyTriggerFacet};
  });
}
