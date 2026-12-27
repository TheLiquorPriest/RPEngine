// CORE §15.6.4. Copy a duplicate's living memories at the caller's cut.
// Retain struck lineage as a veto and preserve the target's own beliefs.
import type { TransactionSql } from "postgres";
import type { CastSeatConfig } from "../kernel/types";
import type { Cut } from "../kernel/cow/read";
import { lineage, recordChanges, transition } from "./tiers/access";
import { proposal } from "./growth";
import { episodes } from "./tiers/episodes";
import { belief, beliefRows, commitBelief } from "./tiers/beliefs";
import { positions, saveSeat, storedSeat } from "./tiers/seat";
import { documents, writePrivateDeskDoc } from "./desk";

export async function isHumanActor(tx:Parameters<typeof storedSeat>[0],c:Cut,actorId:string) {
  const seat=await storedSeat(tx,{...c,actorId});
  const persona=seat?.playerPersona;
  if (String(seat?.understudyMode)==="human_only" || persona &&
    (persona.observableIdentity.trim() || persona.privateBackstory.trim() || persona.outlets.length)) return true;
  const [active]=await tx`select 1 from rpe_v5.rpe_seat_grant where world_id=${c.worldId}
    and branch_id=any(${[c.branchId,c.branchId.slice(c.branchId.indexOf(":")+1)]}::text[])
    and regexp_replace(seat_id,'^(character|ensemble|understudy|player):','')=${actorId}
    and revoked_at is null and (expires_at is null or expires_at>${Date.now()}) limit 1`;
  return !!active;
}

function author(c:Cut,actorId:string) {
  return {worldId:c.worldId,branchId:c.branchId,realityId:c.realityId,actorId,callerRole:"Author" as const,
    literaryTurnSeq:null,explicitShowrunnerEdit:true};
}

async function memories(tx:TransactionSql,c:Cut,source:string,target:string,track:(v:unknown)=>void) {
  const index=new Map<string,string|null>(),mapped=new Map<string,string>();
  let copied=0;
  // Both the original and edited summaries matter when either copy was
  // struck. Index identities first so a shared source cannot be revived.
  for (const actor of [target,source]) {
    let cursor:string|null=null;
    for (;;) {
      const page:import("postgres").Row[]=await tx`with ${lineage(tx,c)}
        select e.*,md5(lower(trim(original.summary_md))) original_key,md5(lower(trim(e.summary_md))) text_key
        from (${episodes(tx,c,actor,actor===target)}) e join rpe_v5.rpe_cast_episode original using(episode_id)
        where e.reality_id=${c.realityId} ${cursor?tx`and e.episode_id>${cursor}`:tx``}
        order by e.episode_id limit 100`;
      for (const e of page) {
        cursor=e.episode_id;
        const keys=[e.episode_id,e.source_episode_id,e.root_claim_id,e.original_key,e.text_key].filter(Boolean);
        track([actor,keys,e.retention,e.struck_at_state_seq,e.retcon_disposition]);
        if (actor===target) {
          const veto=e.struck_at_state_seq!=null || e.retcon_disposition==="excised";
          for (const key of keys) if (index.get(key)!==null) index.set(key,veto?null:e.episode_id);
          continue;
        }
        const hits=keys.filter(k=>index.has(k)).map(k=>index.get(k));
        if (hits.length) {
          if (!hits.includes(null) && hits[0]) mapped.set(e.episode_id,hits[0]);
          continue;
        }
        const id=crypto.randomUUID();
        mapped.set(e.episode_id,id);
        for (const key of keys) index.set(key,id);
        const refs=[...new Set<string>(e.entity_refs.map((id:string)=>id===source?target:id))];
        await tx`insert into rpe_v5.rpe_cast_episode(episode_id,world_id,branch_id,reality_id,actor_id,state_seq,
          literary_turn_seq,undated,world_clock_ms,mode,rumor_hops,source_actor_id,source_episode_id,source_receipt_ids,
          summary_md,agenda_lens,emotional_charge,sensory_fidelity,retention,entity_refs,place_id,root_claim_id,
          inferred_by_understudy,enacted_by_self,portrayal_mode,source_artifact_id,retcon_fence_id,retcon_disposition)
          values(${id},${c.worldId},${c.branchId},${c.realityId},${target},${c.seq},${e.literary_turn_seq},${e.undated},
          ${e.world_clock_ms},${e.mode},${e.rumor_hops},${e.source_actor_id===source?target:e.source_actor_id},
          ${e.source_episode_id ?? e.episode_id},
          ${e.source_receipt_ids}::uuid[],${e.summary_md},${e.agenda_lens},${e.emotional_charge},${e.sensory_fidelity},
          ${e.retention},${refs}::text[],${e.place_id},${e.root_claim_id},${e.inferred_by_understudy},${e.enacted_by_self},${e.portrayal_mode},${e.source_artifact_id},
          ${e.retcon_fence_id},${e.retcon_disposition})`;
        await recordChanges(tx,author(c,target),"memory",c.seq,[{actorId:target,id,previous:null,
          next:{episodeId:id,provenance:e.original_provenance}}]);
        copied++;
      }
      if (page.length<100) break;
    }
  }
  return {mapped,copied};
}

// Pending objects have immutable, globally unique identifiers. Move the
// pending state with a pair of receipt transitions and a fresh target row.
async function pending(tx:TransactionSql,c:Cut,source:string,target:string,mapped:Map<string,string>,track:(v:unknown)=>void) {
  let growthCount=0,objectionCount=0;
  for (;;) {
    const growth=await tx`with ${lineage(tx,c)} select p.* from lineage l join rpe_v5.rpe_growth_proposal p
      on p.world_id=l.wid and p.branch_id=l.bid and p.state_seq<=l.cap
      ${transition(tx,"growth",tx`p.proposal_id`,tx`p.actor_id`,source)}
      where p.actor_id=${source} and coalesce(revision.state->>'status',p.status)='pending' order by proposal_id limit 50`;
    const objections=await tx`with ${lineage(tx,c)} select p.* from lineage l join rpe_v5.rpe_cast_objection p
      on p.world_id=l.wid and p.branch_id=l.bid and p.state_seq<=l.cap
      ${transition(tx,"objection",tx`p.objection_id`,tx`p.actor_id`,source)}
      where p.actor_id=${source} and coalesce(revision.state->>'disposition',p.disposition)='pending' order by objection_id limit 50`;
    for (const p of growth) {
      const id=crypto.randomUUID();
      track([p.proposal_id,p.justification]);
      const {supportingMemoryIds,justification,targetEntityId}=proposal(p);
      const evidence=JSON.stringify({justification,targetEntityId:targetEntityId===source?target:targetEntityId,
        supportingMemoryIds:[...new Set(supportingMemoryIds.flatMap(id=>mapped.has(id)?[mapped.get(id)!]:[]))]});
      await tx`insert into rpe_v5.rpe_growth_proposal(proposal_id,world_id,branch_id,actor_id,state_seq,literary_turn_seq,
        target_pillar,proposed_text,justification,source_receipt_ids) values(${id},${c.worldId},${c.branchId},${target},
        ${c.seq},${p.literary_turn_seq},${p.target_pillar},${p.proposed_text},${evidence},${p.source_receipt_ids}::uuid[])`;
      await recordChanges(tx,author(c,target),"growth",c.seq,[
        {actorId:source,id:p.proposal_id,previous:{status:"pending"},next:{status:"struck"}},
        {actorId:target,id,previous:{status:"struck"},next:{status:"pending"}}]);
    }
    for (const o of objections) {
      const id=crypto.randomUUID();
      track(o.objection_id);
      await tx`insert into rpe_v5.rpe_cast_objection(objection_id,world_id,branch_id,actor_id,state_seq,literary_turn_seq,
        beat_index,reason_text,created_at) values(${id},${c.worldId},${c.branchId},${target},${c.seq},${o.literary_turn_seq},
        ${o.beat_index},${o.reason_text},${o.created_at})`;
      await recordChanges(tx,author(c,target),"objection",c.seq,[
        {actorId:source,id:o.objection_id,previous:{disposition:"pending"},next:{disposition:"kept"}},
        {actorId:target,id,previous:{disposition:"kept"},next:{disposition:"pending"}}]);
    }
    growthCount+=growth.length;
    objectionCount+=objections.length;
    if (growth.length<50 && objections.length<50) break;
  }
  return {growth:growthCount,objections:objectionCount};
}

function fillSelf(target:string,prior?:CastSeatConfig,other?:CastSeatConfig) {
  const incoming=other?.geologicalSelf;
  if (!incoming) return;
  // Proposals are re-keyed separately. Never inherit their source identities.
  if (!prior) return {...incoming,actorId:target,pendingGrowthProposals:[]};
  const self={...prior.geologicalSelf};
  let changed=false;
  for (const field of ["ideal","voiceFingerprint"] as const) {
    const value=incoming[field];
    if (!self[field]?.trim() && value?.trim()) {
      self[field]=value;
      changed=true;
    }
  }
  for (const field of ["coreConvictions","scarsAndTraumas","instinctiveReflexes","originLensIds"] as const) {
    if (!self[field].length && incoming[field].length) {
      self[field]=incoming[field];
      changed=true;
    }
  }
  if (!Object.keys(self.standingGraph).length && Object.keys(incoming.standingGraph).length) {
    self.standingGraph=incoming.standingGraph;
    changed=true;
  }
  if (changed) return self;
}

export async function mergeMemory(tx:TransactionSql,c:Cut,source:string,target:string,track:(v:unknown)=>void,targetHuman:boolean) {
  const key=author(c,target),prior=await storedSeat(tx,key),other=await storedSeat(tx,author(c,source));
  track([prior,other]);
  const slots=positions(prior?.workingSlots ?? []),start=slots.length;
  for (const slot of positions(other?.workingSlots ?? [])) {
    if (slots.length>=12) break;
    if (slot.slotIndex<1 || slot.slotIndex>12 || slots.some(s=>s.slotId===slot.slotId || s.slotIndex===slot.slotIndex)) continue;
    // Old plans predate separate reasons. Keep their own words when copying.
    slots.push(slot.kind==="active_plan" && !slot.because?.trim()?{...slot,because:slot.text}:slot);
  }
  const livedElapsedMs=Math.max(prior?.livedElapsedMs ?? 0,other?.livedElapsedMs ?? 0);
  const geologicalSelf=targetHuman ? undefined : fillSelf(target,prior,other);
  const speakerColorOklch=!prior?.speakerColorOklch?.trim() && other?.speakerColorOklch?.trim() ?
    other.speakerColorOklch:undefined;
  if (livedElapsedMs!==(prior?.livedElapsedMs ?? 0) || slots.length!==start || geologicalSelf || speakerColorOklch)
    await saveSeat(tx,key,c.seq,prior,{livedElapsedMs,workingSlots:slots,geologicalSelf,speakerColorOklch,...!prior && {seatTier:"extra"}});
  const {copied,mapped}=await memories(tx,c,source,target,track);
  const collisionNotes:string[]=[];
  // Read the pre-merge target on every page. A source can have the same
  // facet about both actors, which becomes a single self-belief on copy.
  const priorCut={...c,asOfStateSeq:c.seq-1};
  const copiedSelf=new Set<string>();
  let last=["","",""],beliefs=0;
  for (;;) {
    const rows=await tx`with ${lineage(tx,priorCut)} select b.*,t.belief_rev_id as collision
      from (${beliefRows(tx,tx`${source}`)}) b left join (${beliefRows(tx,tx`${target}`)}) t
      on b.subject_kind=t.subject_kind and b.claim_facet=t.claim_facet
        and case when b.subject_id=${source} then ${target} else b.subject_id end=t.subject_id
      where (b.subject_kind,b.subject_id,b.claim_facet)>(${last[0]},${last[1]},${last[2]})
      order by b.subject_kind,b.subject_id,b.claim_facet limit 100`;
    for (const row of rows) {
      const b=belief(row,c.branchId,true);
      last=[b.subjectKind,b.subjectId,b.claimFacet];
      track([b.beliefRevId,row.collision]);
      const subjectId=b.subjectId===source?target:b.subjectId;
      const selfKey=subjectId===target ? b.subjectKind+":"+b.claimFacet : undefined;
      if (row.collision || selfKey && copiedSelf.has(selfKey)) {
        const facet=b.claimFacet.replaceAll("_"," ").replace(/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/ig,"the selected subject");
        collisionNotes.push("Kept the existing belief about "+facet+" for this "+b.subjectKind.replaceAll("_"," ")+".");
        continue;
      }
      if (selfKey) copiedSelf.add(selfKey);
      await commitBelief(tx,key,undefined,{...b,actorId:target,subjectId,beliefRevId:crypto.randomUUID(),stateSeq:c.seq,literaryTurnSeq:null,
        supportingEpisodeIds:[...new Set(b.supportingEpisodeIds.flatMap(id=>mapped.has(id)?[mapped.get(id)!]:[]))]});
    }
    beliefs+=rows.length;
    if (rows.length<100) break;
  }
  let cursor="",desk=0;
  for (;;) {
    const docs=await tx`with ${lineage(tx,c)} select * from (${documents(tx,author(c,source),undefined,cursor)}) d
      order by doc_path limit 32`;
    for (const doc of docs) {
      cursor=doc.doc_path;
      let path=cursor;
      while ((await tx`with ${lineage(tx,c)} select 1 from (${documents(tx,key,path)}) d limit 1`).length)
        path="merged/"+source+"/"+path;
      track([cursor,path,doc.state_seq]);
      await writePrivateDeskDoc(tx,{...key,turnSeq:c.seq,docPath:path,contentMd:doc.content_md});
      desk++;
    }
    if (docs.length<32) break;
  }
  return {collisionNotes,counts:{memories:copied,beliefs:beliefs-collisionNotes.length,
    tier1:slots.length-start,desk,...await pending(tx,c,source,target,mapped,track)}};
}
