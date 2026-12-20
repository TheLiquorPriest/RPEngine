// CORE §10.1, API §9 and UX §7.3. Depth changes the clean slice only.
// A row lock on the job orders adjudication, approval and final commit.
import type { Row, Sql, TransactionSql } from "postgres";
import { json, readCut, readState } from "../../kernel/cow/read";
import { ModelExtractor } from "../model";
import { Minds, type SceneChange } from "../crystallize";
import { StatCompiler } from "../stage1/mechanics";
import { domains, IntakeError, type Domain, type Depth, type Fields, type Mind } from "../stage1/model";
import { Draft } from "./store";

export interface Decision {
  action:"accept"|"edit"|"reject"|"keep_as_layer3_testimony";
  editedPayload?:Fields; targetActorId?:string;
}
function describe(r:Row) {
  return {candidateId:r.candidate_id,category:r.category,kind:r.kind,payload:r.payload,citation:r.citation,
    confidence:r.confidence,authority:r.authority,causalDependentsCount:r.causal_dependents_count,
    conflictSeverity:r.conflict_severity,conflictScore:r.conflict_score,conflicts:r.conflicts,decision:r.decision,
    targetActorId:r.target_actor_id,actorId:r.actor_id};
}
function locked():never {
  throw new IntakeError("conflicts_unresolved","Resolve the conflicts in this tray before approving it.");
}
async function preference(tx:TransactionSql,worldId:string,category:Domain,depth:Depth) {
  await tx`INSERT INTO rpe_v5.rpe_ingestion_domain_pref VALUES(${worldId},${category},${depth})
    ON CONFLICT(world_id,category) DO UPDATE SET review_depth=excluded.review_depth`;
}

export class Review extends Draft {
  constructor(worldId:string,jobId:string,readonly model?:ModelExtractor) { super(worldId,jobId); }
  async trays(sql:Sql,q:{reviewDepth?:Depth;category?:Domain;cursor?:string;limit?:number}) {
    const j=await this.get(sql);
    const selected=q.category ? [q.category]:[...domains];
    if (q.cursor && !q.category) IntakeError.invalid("Choose a tray for this page.");
    const [exceptionCursor,cleanCursor]=q.cursor?.split(".") ?? ["0","0"];
    const pageLimit=Math.min(q.limit ?? 50,Math.floor(200/selected.length));
    const rows=await sql`WITH requested AS (
      SELECT name,coalesce(${q.reviewDepth ?? null}::text,p.review_depth,'balanced') depth,
        coalesce(t.total,0) total,coalesce(t.conflicts,0) conflict_count,coalesce(t.pending,0) pending
      FROM unnest(${selected}::text[]) name LEFT JOIN rpe_v5.rpe_ingestion_domain_pref p
        ON p.world_id=${this.worldId} AND p.category=name
      LEFT JOIN rpe_v5.rpe_ingestion_tray t ON t.job_id=${this.jobId} AND t.category=name LIMIT 5
    ) SELECT r.*,page.* FROM requested r LEFT JOIN LATERAL (
      WITH candidates AS (
        (SELECT c.*,true AS pinned FROM rpe_v5.rpe_ingestion_candidate c
         WHERE job_id=${this.jobId} AND category=r.name AND conflict_severity<>'none' AND decision='pending'
           AND ordinal>${exceptionCursor} ORDER BY ordinal LIMIT ${pageLimit+1})
        UNION ALL
        (SELECT c.*,false AS pinned FROM rpe_v5.rpe_ingestion_candidate c
         WHERE job_id=${this.jobId} AND category=r.name AND (conflict_severity='none' OR decision<>'pending')
           AND ordinal>${cleanCursor} ORDER BY ordinal LIMIT CASE r.depth WHEN 'express' THEN least(4,${pageLimit+1}::int)
            WHEN 'balanced' THEN least(13,${pageLimit+1}::int) ELSE ${pageLimit+1}::int END)
      ), sized AS (
        SELECT c.*,count(*) OVER () AS available,sum(octet_length(row_to_json(c)::text)+256) OVER (ORDER BY pinned DESC,ordinal) bytes
        FROM candidates c ORDER BY pinned DESC,ordinal LIMIT ${pageLimit+1}
      ) SELECT * FROM sized WHERE bytes<=${Math.floor(230000/selected.length)} ORDER BY pinned DESC,ordinal LIMIT ${pageLimit+1}
    ) page ON true ORDER BY name,pinned DESC,ordinal LIMIT ${(pageLimit+1)*selected.length}`;
    const trays=selected.map(category=>{
      const group=rows.filter(r=>r.name===category), first=group[0];
      const limit=first.depth==="express" ? 3:first.depth==="balanced" ? 12:pageLimit;
      const exceptions=group.filter(r=>r.pinned).slice(0,pageLimit);
      const clean=group.filter(r=>r.pinned===false).slice(0,Math.min(limit,pageLimit-exceptions.length));
      const current=exceptions.length+clean.length;
      const total=first.total, conflictCount=first.conflict_count;
      const more=current>0 && Number(first.available)>current;
      return {category,count:total,pendingCount:first.pending,reviewDepth:first.depth,conflictCount,
        categoryApprovalLocked:conflictCount>0,topExceptions:exceptions.map(describe),items:clean.map(describe),
        nextCursor:more ? (exceptions.at(-1)?.ordinal ?? exceptionCursor)+"."+(clean.at(-1)?.ordinal ?? cleanCursor):null};
    });
    return {jobId:this.jobId,status:j.status,stage:j.stage,reviewDepth:q.reviewDepth ?? trays.find(t=>t.reviewDepth!=="balanced")?.reviewDepth ?? "balanced",trays,
      asOfTurnSeq:Number(j.base_seq),realityId:j.reality_id};
  }

  async adjudicate(sql:Sql,candidateId:string,q:Decision,signal=new AbortController().signal) {
    const base=await this.get(sql);
    if (base.status!=="review") IntakeError.stale();
    const [candidate]=await sql`SELECT kind,payload,decision FROM rpe_v5.rpe_ingestion_candidate
      WHERE job_id=${this.jobId} AND candidate_id=${candidateId} LIMIT 1`;
    if (!candidate) IntakeError.missing();
    if (candidate.decision!=="pending") IntakeError.stale();
    const testimony=q.action==="keep_as_layer3_testimony";
    if (testimony) {
      if (!q.targetActorId || !["claim","scene"].includes(candidate.kind) || !candidate.payload.text)
        IntakeError.invalid("Choose a character and a claim to retain.");
      const [actor]=await sql`SELECT 1 FROM rpe_v5.rpe_ingestion_actor
        WHERE job_id=${this.jobId} AND actor_id=${q.targetActorId!} LIMIT 1`;
      if (!actor) {
        const cut=await readCut(sql,{worldId:base.world_id,branchId:base.branch_id,realityId:base.reality_id});
        if ((await readState(sql,cut,q.targetActorId!))?.kind!=="person")
          IntakeError.invalid("Choose a character in this draft or branch.");
      }
    }
    if ((q.action==="edit")!==!!q.editedPayload || (!testimony && q.targetActorId))
      IntakeError.invalid("Check the decision and its fields.");
    const payload={...candidate.payload,...q.editedPayload};
    if (Buffer.byteLength(JSON.stringify(payload))>180*1024) IntakeError.invalid("Split the candidate into smaller passages.");
    if (q.editedPayload) {
      if (!Object.keys(q.editedPayload).length || Object.entries(q.editedPayload).some(([k,v])=>
        !Object.hasOwn(candidate.payload,k) || !["name","text","title","label","subject","value","markdownTemplate",
          "proseTemplate","dossier","speakerColor","components","traits"].includes(k) ||
        (typeof candidate.payload[k]==="string" && (typeof v!=="string" || !v.trim()))))
        IntakeError.invalid("Edit the text or values without changing the cited identity.");
    }
    const changed=candidate.kind==="scene" && q.action!=="accept";
    const edit:SceneChange={sceneId:candidateId,text:q.action==="edit" ? q.editedPayload?.text : undefined};
    if (changed && q.action==="edit" && (typeof edit.text!=="string" || !edit.text.trim() || /\{\{/.test(edit.text)
      || candidate.payload.chat && /\*\*[\s\S]*?\*\*/.test(edit.text))) IntakeError.invalid("Use literal, perceptible scene text.");
    // Project the proposed scene in the attendance query. No job lock or
    // transaction survives a provider round trip. Recheck the generation below.
    const refreshed=changed ? await this.refreshMinds(sql,base,edit,signal):[];
    return await sql.begin(async tx=>{
      const j=await this.review(tx);
      if (j.generation!==base.generation) IntakeError.stale();
      const [r]=await tx`SELECT * FROM rpe_v5.rpe_ingestion_candidate WHERE job_id=${this.jobId}
        AND candidate_id=${candidateId} LIMIT 1 FOR UPDATE`;
      if (!r) IntakeError.missing();
      if (r.decision!=="pending") IntakeError.stale();
      if (q.editedPayload) {
        if (r.kind==="mechanics") await StatCompiler.trial(tx,await readCut(tx,{worldId:j.world_id,branchId:j.branch_id}),payload);
        if (r.kind==="claim" && !q.editedPayload.text) payload.text=payload.subject+" = "+payload.value;
      }
      if (r.kind==="person" && q.editedPayload?.dossier!=null) {
        const changed=await tx`UPDATE rpe_v5.rpe_ingestion_candidate SET payload=
          jsonb_set(payload,'{markdownTemplate}',to_jsonb(${payload.dossier}::text))
          WHERE job_id=${this.jobId} AND kind='wiki' AND payload->>'slug'=${"cast-"+r.actor_id} AND decision='pending'`;
        if (!changed.count) IntakeError.stale();
      }
      if (r.kind==="scene" && q.action==="edit") {
        await tx`UPDATE rpe_v5.rpe_ingestion_edge SET message=${payload.text}
          WHERE job_id=${this.jobId} AND scene_id=${candidateId} AND mode='firsthand'`;
      }
      if (testimony) payload.syntheticOrigin="ingested_testimony";
      const [updated]=await tx`UPDATE rpe_v5.rpe_ingestion_candidate SET decision=${q.action},
        target_actor_id=${q.targetActorId ?? null},payload=${json(tx,payload)}
        WHERE job_id=${this.jobId} AND candidate_id=${candidateId} RETURNING *`;
      await tx`UPDATE rpe_v5.rpe_ingestion_tray SET pending=pending-1,
        conflicts=conflicts-${r.conflict_severity==="none" ? 0:1} WHERE job_id=${this.jobId} AND category=${r.category}`;
      if (changed) {
        for (const {mind,old} of refreshed) await this.replaceMind(tx,mind,old);
        if (q.action!=="edit") await tx`DELETE FROM rpe_v5.rpe_ingestion_edge WHERE job_id=${this.jobId} AND scene_id=${candidateId}`;
      }
      await tx`UPDATE rpe_v5.rpe_ingestion_job SET generation=generation+1 WHERE job_id=${this.jobId}`;
      if (r.conflict_severity==="none") await preference(tx,this.worldId,r.category,"exhaustive");
      return describe(updated);
    });
  }

  private async refreshMinds(sql:Sql,base:Row,edit:SceneChange,signal:AbortSignal) {
    const model=ModelExtractor.bind(this.model,base);
    const results:{mind:Mind;old:string}[]=[];
    let cursor="";
    for (;;) {
      const actors=await sql<{actor_id:string;name:string;decision:string}[]>`SELECT DISTINCT ON (e.actor_id) e.actor_id,a.name,c.decision
        FROM rpe_v5.rpe_ingestion_edge e JOIN rpe_v5.rpe_ingestion_actor a USING(job_id,actor_id)
        JOIN rpe_v5.rpe_ingestion_candidate c USING(job_id,actor_id)
        WHERE e.job_id=${this.jobId} AND e.scene_id=${edit.sceneId} AND e.actor_id>${cursor}
          AND c.kind='mind' AND c.decision<>'reject' ORDER BY e.actor_id LIMIT 8`;
      if (!actors.length) return results;
      const minds=await new Minds(this.jobId).batch(sql,actors,signal,model,undefined,undefined,edit);
      results.push(...minds.map((mind,i)=>({mind,old:actors[i].decision})));
      cursor=actors.at(-1)!.actor_id;
    }
  }
  private async replaceMind(tx:TransactionSql,mind:Fields,old:string) {
    await tx`UPDATE rpe_v5.rpe_ingestion_candidate SET payload=${json(tx,mind)},decision='pending'
      WHERE job_id=${this.jobId} AND actor_id=${mind.actorId} AND kind='mind'`;
    if (old!=="pending") await tx`UPDATE rpe_v5.rpe_ingestion_tray SET pending=pending+1
      WHERE job_id=${this.jobId} AND category='cast_minds_secrets'`;
  }

  async relive(sql:Sql,actorId:string,sceneId:string,signal:AbortSignal,requestId?:string) {
    const j=await this.get(sql);
    const epoch=j.preflight.epoch && j.status==="committed";
    if (!epoch && j.status!=="review") IntakeError.stale();
    const [row]=await sql`SELECT a.name,c.payload,c.decision FROM rpe_v5.rpe_ingestion_actor a
      JOIN rpe_v5.rpe_ingestion_candidate c USING(job_id,actor_id)
      WHERE a.job_id=${this.jobId} AND a.actor_id=${actorId} AND c.kind='mind' LIMIT 1`;
    if (!row) IntakeError.missing();
    if (row.decision==="reject") IntakeError.invalid("Choose a retained mind.");
    const id=requestId ?? this.jobId+":actor:"+actorId+":"+sceneId;
    const model=ModelExtractor.bind(this.model,j);
    const [deep]=await new Minds(this.jobId).batch(sql,[{actor_id:actorId,name:row.name}],signal,model,sceneId,id);
    return await sql.begin(async tx=>{
      const locked=await this.get(tx,true);
      if (locked.status!==j.status) IntakeError.stale();
      const [current]=await tx`SELECT payload,decision FROM rpe_v5.rpe_ingestion_candidate
        WHERE job_id=${this.jobId} AND actor_id=${actorId} AND kind='mind' LIMIT 1`;
      if (current.payload.reliveRequestId===id && current.payload.relivedSceneId===sceneId) return current.payload;
      if (locked.generation!==j.generation || current.decision!==row.decision) IntakeError.stale();
      const mind={...row.payload,tier2:[...row.payload.tier2.filter((m:Fields)=>m.sceneId!==sceneId),...deep.tier2].slice(-20),
        tier1:[...deep.tier1,...row.payload.tier1.filter((s:Fields)=>!deep.tier1.some(p=>p.slotId===s.slotId))].slice(0,12),
        relivedSceneId:sceneId,reliveRequestId:id};
      await this.replaceMind(tx,mind,row.decision);
      await tx`UPDATE rpe_v5.rpe_ingestion_job SET generation=generation+1 WHERE job_id=${this.jobId}`;
      return mind;
    });
  }

  async approve(sql:Sql,category:Domain) {
    return await sql.begin(async tx=>{
      await this.review(tx);
      const [hit]=await tx`SELECT 1 FROM rpe_v5.rpe_ingestion_candidate WHERE job_id=${this.jobId}
        AND category=${category} AND conflict_severity<>'none' AND decision='pending' LIMIT 1`;
      if (hit) locked();
      const result=await tx`UPDATE rpe_v5.rpe_ingestion_candidate SET decision='accept'
        WHERE job_id=${this.jobId} AND category=${category} AND decision='pending' AND conflict_severity='none'`;
      await tx`UPDATE rpe_v5.rpe_ingestion_tray SET pending=0 WHERE job_id=${this.jobId} AND category=${category}`;
      if (result.count) {
        await preference(tx,this.worldId,category,"express");
        await tx`UPDATE rpe_v5.rpe_ingestion_job SET generation=generation+1 WHERE job_id=${this.jobId}`;
      }
      return {category,approvedCount:result.count};
    });
  }
}
