// CORE §§5.1, 8.4. Showrunner decisions are explicit. Keep original episodes and fork parents immutable.
import type { RetconDisposition } from "../../minds/tiers/disposition";
import { lineage as mindLineage, recordChanges, MembraneForbiddenError } from "../../minds/tiers/access";
import { episodes } from "../../minds/tiers/episodes";
import { readCut } from "../../kernel/cow/read";
import type { RetconFence } from "../../kernel/types";
import { advance, atomic, HeadSeqConflictError, invalid, missing, pageSize, receipt, requireOwner,
  type Db, type Edit, type WikiScope } from "../search/scope";
import { currentArticle, upsertWikiArticle } from "./articles";
import { applyContinuity, claimWords, dirtyDigests, type FenceInput } from "./fences";

export function changeRetconFence(sql:Db,s:WikiScope,q:Edit & {slug:string; fence:FenceInput|null}) {
  return atomic(sql,async tx=>{
    requireOwner(s);
    await tx`select pg_advisory_xact_lock(hashtext(${s.worldId+":"+s.branchId}))`;
    const article=await currentArticle(tx,s,q.slug) ?? missing();
    if (article.epistemicTier!=="objective_truth") invalid("Select an objective truth.");
    if (!q.fence && (!article.retconFence || article.retconFence.retracted)) missing();
    const result=await upsertWikiArticle(tx,s,{...article,retconFence:q.fence,expectedHeadSeq:q.expectedHeadSeq});
    return {...result,headSeq:result.stateSeq,activeCanonRevs:{[q.slug]:result.retconFence!.revId}};
  });
}

type Kind="episode"|"belief"|"desk";
export interface SweepChoice {
  kind:Kind;
  id:string;
  disposition:"align"|"excise"|"leave_unaware"|RetconDisposition;
}
interface Candidate {
  id:string; kind:Kind; actorId:string; stateSeq:number; literaryTurnSeq:number|null; text:string; docPath?:string;
}
interface SweepAsk extends Edit {
  slug:string;
  revId?:string;
  cursor?:string;
  limit?:number;
  choices?:readonly SweepChoice[];
}
async function candidates(sql:Db,s:WikiScope,f:RetconFence,q:SweepAsk) {
  const cut=await readCut(sql,s);
  const limit=q.choices?.length ?? pageSize(q.limit);
  const selected=q.choices?.map(c=>c.kind+":"+c.id);
  // A text-only alignment must carry forward the effective receipt's provenance
  // and retention. Keep those fields internal to the write, out of the preview.
  const metadata=selected ? sql`jsonb_strip_nulls(jsonb_build_object('provenance',original_provenance,
    'retention',retention,'sourceReceiptIds',source_receipt_ids))` : sql`null::jsonb`;
  const rows=await sql<(Candidate & {prior:object|null})[]>`with ${mindLineage(sql,{...s,asOfStateSeq:cut.seq})},
    boundary as (
      select coalesce(max(t.committed_state_seq),0) as seq, max(t.turn_seq) as last_turn
      from lineage l join rpe_v5.rpe_chronicle_turn t
        on t.world_id=l.wid and t.branch_id=l.bid and t.committed_state_seq<=l.cap
      where t.turn_seq<=${f.effectiveTurnSeq}
    ),
    beliefs as (
      select distinct on (b.actor_id,b.subject_kind,b.subject_id,b.claim_facet) b.*
      from lineage l join rpe_v5.rpe_cast_belief b on b.world_id=l.wid and b.branch_id=l.bid and b.state_seq<=l.cap
      where b.reality_id=${s.realityId} order by b.actor_id,b.subject_kind,b.subject_id,b.claim_facet,l.hop desc,b.state_seq desc
    ), desks as (
      select distinct on (d.actor_id,d.doc_path) d.* from lineage l join rpe_v5.rpe_cast_private_desk d
        on d.world_id=l.wid and d.branch_id=l.bid and d.state_seq<=l.cap
      order by d.actor_id,d.doc_path,l.hop desc,d.state_seq desc
    ), memories(kind,id,actor_id,state_seq,literary_turn_seq,body,refs,path,prior) as (
      select 'episode',episode_id::text,actor_id,state_seq,literary_turn_seq,summary_md,entity_refs,null,${metadata}
        from (${episodes(sql,s)}) e
      union all
      select 'belief',belief_rev_id::text,actor_id,state_seq,literary_turn_seq,claim_md,array[subject_id],null,null
        from beliefs where not deleted and retcon_disposition is distinct from 'excised'
          and (retcon_fence_id is null or retcon_disposition='permitted_character_error')
      union all
      select 'desk',actor_id||'/'||doc_path,actor_id,state_seq,null,content_md,
        regexp_split_to_array(doc_path||' '||content_md,'[^a-zA-Z0-9_@.:-]+'),doc_path,null
        from desks where not deleted and retcon_fence_id is null
    )
    select kind,id,actor_id as "actorId",state_seq::float8 as "stateSeq",literary_turn_seq::float8 as "literaryTurnSeq",
      body as text,path as "docPath",prior from memories m cross join boundary
    where (literary_turn_seq<${f.effectiveTurnSeq} or (literary_turn_seq is null and
      (${f.effectiveTurnSeq>cut.headTurnSeq} or state_seq<boundary.seq
        or (state_seq=boundary.seq and boundary.last_turn<${f.effectiveTurnSeq}))))
      and (refs && ${[...f.entityRefs]}::text[] or strpos(${claimWords(sql,sql`body`)},${claimWords(sql,sql`${f.supersededClaim}`)})>0)
      and not exists(select from lineage l join rpe_v5.rpe_kernel_receipt r
        on r.world_id=l.wid and r.branch_id=l.bid and r.state_seq<=l.cap
        where r.op_kind='wiki.retcon.sweep' and r.after_slice->>'revId'=${f.revId}
          and r.after_slice->'decided' ? (m.kind||':'||m.id))
      ${selected ? sql`and kind||':'||id=any(${selected}::text[])` : sql`and kind||':'||id>${q.cursor ?? ""}`}
    order by kind||':'||id limit ${limit+1}`;
  const previous=new Map<string,object>();
  const items=rows.slice(0,limit).map(({prior,...item})=>{
    if (prior) previous.set(item.id,prior);
    return item;
  });
  return {previous,page:{headSeq:cut.seq,candidates:items,nextCursor:rows.length>limit ? rows[limit-1].kind+":"+rows[limit-1].id : null}};
}

export async function retconSweep(sql:Db,s:WikiScope,q:SweepAsk) {
  requireOwner(s);
  return atomic(sql,async tx=>{
    if (q.choices) await tx`select pg_advisory_xact_lock(hashtext(${s.worldId+":"+s.branchId}))`;
    const article=await currentArticle(tx,s,q.slug);
    if ((article?.retconFence?.visibility==="behind_curtain" || article?.epistemicTier==="meta_secret" || article?.needsPublicReview) &&
        q.choices?.some(c=>c.disposition==="align" || c.disposition==="aligned")) throw new MembraneForbiddenError();
    const f=article?.retconFence;
    if (!f || f.retracted) missing();
    if (q.revId && q.revId!==f.revId) throw new HeadSeqConflictError();
    if (q.choices && (!q.choices.length || q.choices.length>200)) invalid("Select memories to revise.");
    const {page,previous}=await candidates(tx,s,f,q);
    if (!q.choices) return {...page,fenceId:f.fenceId,revId:f.revId};
    const choices=new Map(q.choices.map(c=>[c.kind+":"+c.id,c.disposition]));
    if (choices.size!==q.choices.length || choices.size!==page.candidates.length) throw new HeadSeqConflictError();
    const at=await advance(tx,s,{expectedHeadSeq:q.expectedHeadSeq ?? page.headSeq});
    const actions=page.candidates.map(m=>{
      const requested=choices.get(m.kind+":"+m.id)!;
      const disposition=requested==="aligned" ? "align" : requested==="excised" ? "excise" :
        requested==="permitted_character_error" ? "leave_unaware" : requested;
      const decision:RetconDisposition=disposition==="align" ? "aligned" :
        disposition==="excise" ? "excised" : "permitted_character_error";
      if (!["align","excise","leave_unaware"].includes(disposition)) invalid("Invalid sweep disposition.");
      const body=disposition==="align" ? applyContinuity(m.text,[f],true) : m.text;
      const revisedId=m.kind==="belief" && disposition!=="excise" ? crypto.randomUUID() : undefined;
      return {...m,disposition,decision,body,revisedId};
    });
    // Episodes have global UUIDs. The annotated audit revision points to the original
    // event. A branch-local mind receipt changes what this branch recalls.
    const memories=actions.filter(m=>m.kind==="episode");
    if (memories.length) {
      await tx`insert into rpe_v5.rpe_cast_episode(episode_id,world_id,branch_id,reality_id,actor_id,state_seq,
        literary_turn_seq,undated,world_clock_ms,mode,rumor_hops,source_actor_id,source_episode_id,source_receipt_ids,
        summary_md,agenda_lens,emotional_charge,sensory_fidelity,retention,entity_refs,place_id,retcon_fence_id,struck_at_state_seq,
        retcon_disposition,root_claim_id,inferred_by_understudy)
        select gen_random_uuid(),world_id,${s.branchId},reality_id,actor_id,${at.seq},literary_turn_seq,undated,
          world_clock_ms,mode,rumor_hops,source_actor_id,episode_id,source_receipt_ids,summary_md,agenda_lens,
          emotional_charge,sensory_fidelity,retention,entity_refs,place_id,${f.fenceId},
          case when m.decision='excised' then ${at.seq}::bigint end,m.decision,root_claim_id,inferred_by_understudy
        from rpe_v5.rpe_cast_episode e join jsonb_to_recordset(
          ${JSON.stringify(memories.map(({id,decision})=>({id,decision})))}::text::jsonb)
          m(id uuid,decision text) on e.episode_id=m.id`;
      await recordChanges(tx,{...s,literaryTurnSeq:null,callerSeatId:"owner"},"memory",at.seq,
        memories.filter(m=>m.disposition!=="leave_unaware").map(m=>({actorId:m.actorId,id:m.id,
          previous:{...previous.get(m.id),subjectiveText:m.text},next:{...previous.get(m.id),retconFenceId:f.fenceId,subjectiveText:m.body,
            ...(m.disposition==="excise" && {struck:true,struckAtStateSeq:at.seq})}})));
    }
    // Permitted errors are live stamped revisions. Only alignment needs a clean
    // successor. Desks store their disposition in the sweep receipt.
    const writable=actions.filter(m=>m.kind!=="episode");
    const decided=actions.flatMap(m=>[m.kind+":"+m.id,...m.revisedId ? ["belief:"+m.revisedId] : []]);
    await dirtyDigests(tx,s,at,f);
    const receiptId=await receipt(tx,s,at,"wiki.retcon.sweep",null,{fenceId:f.fenceId,revId:f.revId,decided,choices:q.choices});
    const retained=writable.filter(m=>m.disposition==="align" || m.kind==="desk" && m.disposition==="leave_unaware");
    let headSeq=at.seq;
    for (const [i,items] of [writable,retained].entries()) {
      if (!items.length) continue;
      if (i) headSeq=(await advance(tx,s,{expectedHeadSeq:at.seq})).seq;
      const input=JSON.stringify(items.map(m=>({kind:m.kind,id:m.id,actor:m.actorId,path:m.docPath,
        next_id:i || m.disposition==="leave_unaware" ? m.revisedId : undefined,body:i ? m.body : m.text,
        decision:m.decision,excise:m.disposition==="excise"})));
      await tx`insert into rpe_v5.rpe_cast_belief(belief_rev_id,world_id,branch_id,reality_id,actor_id,subject_kind,
        subject_id,claim_facet,state_seq,literary_turn_seq,stance,claim_md,confidence_bps,epistemic_mode,
        supporting_episode_ids,derived_from_belief_rev_ids,warped_from_belief_rev_id,contradicts_refs,divergence_note,retcon_fence_id,retcon_disposition,root_claim_id,deleted)
        select coalesce(m.next_id,gen_random_uuid()),b.world_id,${s.branchId},b.reality_id,b.actor_id,b.subject_kind,b.subject_id,b.claim_facet,
          ${headSeq},b.literary_turn_seq,b.stance,m.body,b.confidence_bps,b.epistemic_mode,b.supporting_episode_ids,
          array_append(b.derived_from_belief_rev_ids,b.belief_rev_id),b.warped_from_belief_rev_id,b.contradicts_refs,b.divergence_note,
          ${i ? null : f.fenceId},m.decision,b.root_claim_id,m.excise
        from jsonb_to_recordset(${input}::text::jsonb) m(kind text,id text,next_id uuid,body text,excise bool,decision text)
        join rpe_v5.rpe_cast_belief b on b.belief_rev_id=case when m.kind='belief' then m.id::uuid end`;
      await tx`insert into rpe_v5.rpe_cast_private_desk(world_id,branch_id,actor_id,doc_path,state_seq,content_md,
        retcon_fence_id,deleted) select ${s.worldId},${s.branchId},actor,path,${headSeq},body,${i ? null : f.fenceId},excise
        from jsonb_to_recordset(${input}::text::jsonb) m(kind text,actor text,path text,body text,excise bool) where kind='desk'`;
    }
    if (headSeq!==at.seq) await receipt(tx,s,{...at,seq:headSeq},"wiki.retcon.retained",null,
      {fenceId:f.fenceId,revId:f.revId,sweepReceiptId:receiptId,retained:retained.map(m=>m.revisedId ?? m.id)});
    return {...page,headSeq,receiptId,fenceId:f.fenceId,revId:f.revId,applied:q.choices,
      excise:actions.filter(m=>m.disposition!=="leave_unaware").map(m=>({actorId:m.actorId,kind:m.kind,id:m.id}))};
  });
}
