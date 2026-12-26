// CORE §8.4 and API §13.1. One editorial cut per collection change. Keep
// article receipts, audience ACLs, rendered twins and search chunks together.
import { readWikiSettings, simulateBeatActivation } from "../activation";
import { collectionView, saveCollection } from "../modules";
import { advance, atomic, invalid, lineage, missing, requireOwner, type Db, type WikiScope } from "../search/scope";
import { revisions, writeArticle, type StoredArticle } from "./articles";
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
