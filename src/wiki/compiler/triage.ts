// CORE §8.4 and API §13.1. One editorial cut per collection change. Keep
// article receipts, audience ACLs, rendered twins and search chunks together.
import { readWikiSettings, simulateBeatActivation } from "../activation";
import { collectionView, saveCollection } from "../modules";
import { advance, atomic, invalid, receipt, lineage, missing, requireOwner, type Db, type WikiScope } from "../search/scope";
import { revisions, reviewedText, validateReviewFacet, writeArticle, type StoredArticle } from "./articles";
import { effective, readCut } from "../../kernel/cow/read";
import type { NativePresencePolicy } from "../../kernel/types";

export interface BookTriage {
  action:"enable_book"|"archive_book"|"clear_review_queue"|"bulk_set_tier"|"bulk_set_presence_policy";
  tier?:"objective_truth"|"meta_secret"|"shared_belief";
  presencePolicy?:NativePresencePolicy;
  collectionId:string;
  expectedHeadSeq?:number;
  turnSeq:number;
  worldClockMs:number;
  placeId?:string;
}

export function bulkTriage(sql:Db,s:WikiScope,q:BookTriage) {
  const {collectionId,action,tier,presencePolicy}=q;
  if (action==="bulk_set_tier" && !tier) invalid("Choose an epistemic tier.");
  if (action==="bulk_set_presence_policy" && !presencePolicy) invalid("Choose a presence policy.");
  return atomic(sql,async tx=>{
    const at=await advance(tx,s,q),reader=requireOwner(s);
    const [book]=await tx`with ${lineage(tx,s,reader,at.seq)}
      select title,enabled,activation_rule from (${collectionView(tx,s)}) b where collection_id=${collectionId} limit 1`;
    if (!book) missing();
    const toggle=action==="archive_book" || action==="enable_book";
    const enabled=toggle ? action==="enable_book" : !!book.enabled;
    if (enabled!==book.enabled) await saveCollection(tx,s,{collectionId,title:book.title,enabled,activationRule:book.activation_rule},at);
    let updatedCount=0,after="";
    while (!toggle) {
      const rows=await tx<{slug:string;doc:StoredArticle}[]>`with ${lineage(tx,s,reader,at.seq)}
        select slug,doc from (${revisions(tx,s,tx`a.slug>${after}`)}) d
        where collection_id=${collectionId} and not deleted and epistemic_tier<>'character_perspective'
          and (${action}<>'clear_review_queue' or needs_public_review)
        order by slug limit 32`;
      if (!rows.length) break;
      for (const {slug,doc} of rows) {
        after=slug;
        const article={...doc};
        if (action==="clear_review_queue") {
          article.needsPublicReview=false;
          if (article.tier2Subfacet==="unreviewed_import_quarantine") article.tier2Subfacet="locked_mystery_twist";
        } else if (action==="bulk_set_tier") {
          if (tier==="shared_belief" && !doc.tier3Scope) invalid("Choose a social origin for "+slug+" before assigning shared belief.");
          article.epistemicTier=tier;
          article.needsPublicReview=false;
          if (tier!=="shared_belief") delete article.tier3Scope;
          if (tier!=="meta_secret") delete article.tier2Subfacet;
        } else {
          article.nativeActivation={...doc.nativeActivation,presencePolicy:presencePolicy!};
        }
        await writeArticle(tx,s,at,article);
        updatedCount++;
      }
    }
    if (s.branchId===s.worldId+":main" || s.branchId==="main")
      await tx`update rpe_v5.rpe_world set canon_rev=canon_rev+1,updated_at=${at.now} where world_id=${s.worldId}`;
    const settings=await readWikiSettings(tx,s);
    const active=enabled ? (await simulateBeatActivation(tx,s,{...settings,worldClockMs:q.worldClockMs,
      turnSeq:q.turnSeq,asOfStateSeq:at.seq,sampleText:"",seatId:"lead",seatRole:"author",placeId:q.placeId})).activated : [];
    const [counts]=await tx`with ${lineage(tx,s,reader,at.seq)}, tokens as (
      select * from jsonb_to_recordset(${tx.json(active.filter(a=>a.cacheZone===2).map(a=>({slug:a.slug,n:a.estimatedTokens})))})
        as v(slug text,n integer))
      select count(*)::int entries,count(*) filter(where needs_public_review)::int review,
        count(*) filter(where epistemic_tier='meta_secret')::int backstage,count(t.n)::int active,
        coalesce(sum(t.n),0)::int tokens from (${revisions(tx,s)}) d left join tokens t using(slug)
      where collection_id=${collectionId} and not deleted limit 1`;
    return {collectionId,enabled,headSeq:at.seq,entryCount:counts.entries,updatedCount:toggle ? counts.entries : updatedCount,
      needsPublicReviewCount:counts.review,backstageCount:counts.backstage,activeCount:counts.active,zone2Tokens:counts.tokens};
  });
}
export interface ArticleTriage {
  salienceRank?:number;
  slugs:string[];
  collectionId?:string|null;
  epistemicTier?:"objective_truth"|"behind_the_curtain"|"character_perspective"|"retcon_fence"|"meta_secret"|"shared_belief";
  tier2Subfacet?:"atmosphere_voice"|"locked_mystery_twist";
  tier3Scope?:{holderActorIds?:string[];mode?:string};
  presencePolicy?:NativePresencePolicy|"always"|"on_stage"|"keyword"|"manual";
  boundEntityIds?:string[];
  needsPublicReview?:boolean;
  retireLegacyTriggers?:boolean;
  expectedHeadSeq:number;
  worldClockMs:number;
}

function validateSelection(q:ArticleTriage) {
  const {slugs,tier3Scope}=q;
  if (!Array.isArray(slugs) || slugs.length<1 || slugs.length>100 || new Set(slugs).size!==slugs.length ||
    slugs.some(slug=>typeof slug!=="string" || !slug.trim())) invalid("Select between 1 and 100 different articles.");
  if (tier3Scope===undefined) return;
  if (!tier3Scope || typeof tier3Scope!=="object") invalid("Choose who holds this belief.");
  const {holderActorIds:holders,mode}=tier3Scope;
  if (mode==="everyone") {
    if (holders!==undefined || q.epistemicTier==="character_perspective")
      invalid("Choose either everyone or specific characters for this belief.");
    return;
  }
  if (mode!==undefined && mode!=="actors" && mode!=="restricted")
    invalid("Choose everyone or specific characters for this belief.");
  if (!Array.isArray(holders) || !holders.length || new Set(holders).size!==holders.length ||
    holders.some(id=>typeof id!=="string" || !id.trim())) invalid("Choose one or more different characters to hold this belief.");
}

function edited(doc:StoredArticle,q:ArticleTriage):StoredArticle {
  const tier=q.epistemicTier;
  const epistemicTier=tier==="behind_the_curtain"?"meta_secret":tier==="character_perspective"?"shared_belief":
    tier==="retcon_fence"?"objective_truth":tier ?? doc.epistemicTier;
  const needsPublicReview=q.needsPublicReview ?? doc.needsPublicReview ?? false;
  if (tier==="retcon_fence" && !doc.retconFence) invalid("Add a continuity fence to “"+doc.title+"” first.");
  if (q.tier2Subfacet && epistemicTier!=="meta_secret") invalid("Choose a backstage entry for the backstage category.");
  validateReviewFacet(needsPublicReview,q.tier2Subfacet);
  if (q.tier3Scope && epistemicTier!=="shared_belief") invalid("Choose a belief to set its audience.");
  const holders=q.tier3Scope?.holderActorIds;
  const mode=q.tier3Scope?.mode;
  const known=holders ?? doc.membraneAcl?.knownSeatIds;
  if (tier==="character_perspective" && !known?.length) invalid("Choose who holds the belief in “"+doc.title+"”.");
  // The social origin and the viewing seats are separate gates. Selecting
  // actors must not erase an existing place, collective or origin lens.
  const origin=mode==="everyone"?{scopeKind:"everyone" as const}:doc.tier3Scope;
  const restrict=holders!==undefined || tier==="character_perspective";
  const resetAudience=mode==="everyone" || (epistemicTier==="objective_truth" && !needsPublicReview &&
    (doc.epistemicTier==="meta_secret" || doc.epistemicTier==="shared_belief"));
  const policy=q.presencePolicy;
  const presencePolicy=policy==="always"?"always_active":policy==="manual"?"reference_only":
    policy==="on_stage" || policy==="keyword"?"when_connected_to_scene":policy ?? doc.nativeActivation.presencePolicy;
  const stripped=q.retireLegacyTriggers || q.needsPublicReview===false ?
    reviewedText(doc.title,doc.markdownTemplate,!!q.retireLegacyTriggers):doc.markdownTemplate;
  const facet=doc.legacyTriggerFacet;
  const keywords=doc.nativeActivation.customKeywordRule ?? (policy==="keyword" && facet?.primaryKeys.length ?
    {matchMode:"any" as const,terms:facet.primaryKeys,caseSensitive:false,wholeWord:false}:undefined);
  if (policy==="keyword" && !keywords) invalid("Add keywords to “"+doc.title+"” first.");
  return {...doc,epistemicTier,needsPublicReview,markdownTemplate:stripped,
    collectionId:q.collectionId===undefined?doc.collectionId:q.collectionId ?? undefined,
    tier2Subfacet:epistemicTier==="meta_secret" && !needsPublicReview ? q.tier2Subfacet ??
      (doc.tier2Subfacet==="unreviewed_import_quarantine"?"locked_mystery_twist":doc.tier2Subfacet):undefined,
    tier3Scope:epistemicTier==="shared_belief"?origin ?? {scopeKind:"everyone"}:undefined,
    membraneAcl:resetAudience ? {visibility:"public",knownSeatIds:[],hiddenFromSeatIds:[]} :
      restrict ? {...doc.membraneAcl,visibility:"restricted",knownSeatIds:known}:doc.membraneAcl,
    nativeActivation:{...doc.nativeActivation,salienceRank:q.salienceRank ?? doc.nativeActivation.salienceRank ?? 100,presencePolicy,customKeywordRule:keywords,
      boundEntityIds:q.boundEntityIds?[...new Set(q.boundEntityIds)]:doc.nativeActivation.boundEntityIds},
    legacyTriggerFacet:facet && q.retireLegacyTriggers?{...facet,retired:true}:facet};
}

export function batchTriage(sql:Db,s:WikiScope,q:ArticleTriage) {
  validateSelection(q);
  return atomic(sql,async tx=>{
    const at=await advance(tx,s,q),reader=requireOwner(s);
    const holders=q.tier3Scope?.holderActorIds;
    if (holders) {
      const cut=await readCut(tx,s);
      const actors=await tx`select entity_id from (${effective(tx,cut,{kind:"person"})}) p
        where not deleted and standing<>'retired' and entity_id=any(${holders}::text[]) limit ${holders.length}`;
      if (actors.length!==holders.length) invalid("Choose characters in this reality who have not been retired.");
    }
    if (q.collectionId && !(await tx`with ${lineage(tx,s,reader,at.seq)}
      select 1 from (${collectionView(tx,s)}) b where collection_id=${q.collectionId} limit 1`).length) missing();
    const rows=await tx<{doc:StoredArticle}[]>`with ${lineage(tx,s,reader,at.seq)}
      select doc from (${revisions(tx,s,tx`a.slug=any(${q.slugs}::text[])`)}) a
      where not deleted and epistemic_tier<>'character_perspective' order by slug limit ${q.slugs.length}`;
    if (rows.length!==q.slugs.length) missing();
    const articles=rows.map(({doc})=>edited(doc,q));
    for (const doc of articles) await writeArticle(tx,s,at,doc,false,false,q.retireLegacyTriggers?"retire":undefined);
    if (s.branchId===s.worldId+":main" || s.branchId==="main")
      await tx`update rpe_v5.rpe_world set canon_rev=canon_rev+1,updated_at=${at.now} where world_id=${s.worldId}`;
    const wordedSummary="Updated "+rows.length+" World Book "+(rows.length===1?"entry.":"entries.");
    const receiptId=await receipt(tx,s,at,"wiki.batch_triage",{slugs:q.slugs},{slugs:q.slugs,wordedSummary});
    await tx`update rpe_v5.rpe_kernel_receipt set worded_summary=${wordedSummary} where receipt_id=${receiptId}`;
    return {receiptId,headSeq:at.seq,stateSeq:at.seq,realityId:s.realityId,wordedSummary,updatedCount:articles.length,slugs:q.slugs};
  });
}
