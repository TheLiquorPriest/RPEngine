// CORE §§2.1, 10.1 and API §9. Stage each page and its counts in the same
// transaction as the checkpoint. The live trays never count the corpus.
import type { Row, TransactionSql } from "postgres";
import { json, type Database } from "../../kernel/cow/read";
import { checkProtectedUnknowns } from "../../kernel/entities/locks";
import { IntakeError, categories, type Proposal, type Severity, type RumorTransmissionGraph } from "../stage1/model";

const score:Record<Severity,number>={none:0,soft:0.4,hard_contradiction:0.9,causal_break:0.95,protected_unknown_clash:1};
const normal=(s:string)=>s.normalize("NFKC").replace(/\s+/gu," ").trim().toLowerCase();
export class Draft {
  constructor(readonly worldId:string,readonly jobId:string) {}
  async get(db:Database,lock=false) {
    const [row]=await db`SELECT * FROM rpe_v5.rpe_ingestion_job WHERE world_id=${this.worldId}
      AND job_id=${this.jobId} LIMIT 1 ${lock ? db`FOR UPDATE`:db``}`;
    return row ?? IntakeError.missing();
  }
  async review(tx:TransactionSql) {
    const j=await this.get(tx,true);
    if (j.status!=="review") IntakeError.stale();
    return j;
  }
  static describe(j:Row) {
    return {jobId:j.job_id,branchId:j.branch_id.slice(j.world_id.length+1),stage:j.stage,status:j.status,
      checkpoint:j.checkpoint,preflight:j.preflight,spendCapUsd:j.spend_cap_usd==null ? null:Number(j.spend_cap_usd),
      spentUsd:Number(j.spent_usd),pauseReason:j.pause_reason,createdAt:Number(j.created_at),updatedAt:Number(j.updated_at),
      readinessScorecard:j.scorecard,asOfTurnSeq:Number(j.base_seq),realityId:j.reality_id};
  }

  async add(tx:TransactionSql,j:Row,proposals:Proposal[]) {
    const job=this.jobId;
    const page:Row[]=[];
    for (const p of proposals) {
      // One roster proposal per actor. Subsequent observations may add
      // aliases, a color or a dossier, but do not create duplicate people.
      if (p.kind==="person" && p.actorId) {
        const [person]=await tx`SELECT candidate_id,payload FROM rpe_v5.rpe_ingestion_candidate
          WHERE job_id=${job} AND actor_id=${p.actorId} AND kind='person' ORDER BY ordinal LIMIT 1`;
        if (person) {
          const old=person.payload;
          const aliases=[...old.aliases ?? []];
          for (const a of p.payload.aliases ?? []) {
            if (!aliases.some(b=>b.alias===a.alias && b.validFromClockMs===a.validFromClockMs)) aliases.push(a);
          }
          const speakerColor=old.speakerColor ?? p.payload.speakerColor,dossier=old.dossier ?? p.payload.dossier;
          if (aliases.length!==(old.aliases?.length ?? 0) || speakerColor!==old.speakerColor || dossier!==old.dossier)
            await tx`UPDATE rpe_v5.rpe_ingestion_candidate SET payload=${json(tx,{...old,aliases,speakerColor,dossier})}
              WHERE job_id=${job} AND candidate_id=${person.candidate_id}`;
          continue;
        }
      }
      let severity=p.severity ?? "none";
      const subject=p.subject ? normal(p.subject):null, value=p.value ? normal(p.value):null;
      const conflicts=[];
      if (p.kind==="scene" && p.payload.causedBySceneId!=null) {
        const prior=await tx`SELECT candidate_id,citation,payload->>'clockMs' AS clock FROM rpe_v5.rpe_ingestion_candidate
          WHERE job_id=${job} AND kind='scene' AND payload->>'sourceSceneId'=${String(p.payload.causedBySceneId)}
          ORDER BY ordinal LIMIT 2`;
        const earlier=page.filter(v=>v.kind==="scene" && v.payload.sourceSceneId===p.payload.causedBySceneId);
        for (const v of earlier) prior.push({candidate_id:v.candidate_id,citation:v.citation,clock:v.payload.clockMs});
        if (prior.length!==1 || Number(prior[0].clock)>p.payload.clockMs) {
          severity="causal_break";
          for (const s of prior) conflicts.push({candidateId:s.candidate_id,citation:s.citation});
        } else {
          p.payload.sourceReceiptIds=[prior[0].candidate_id];
          if (earlier.length) earlier[0].dependents++;
          else await tx`UPDATE rpe_v5.rpe_ingestion_candidate SET causal_dependents_count=causal_dependents_count+1
            WHERE job_id=${job} AND candidate_id=${prior[0].candidate_id}`;
        }
      }
      if (subject) {
        const prior=await tx`SELECT candidate_id,citation,kind,claim_value FROM rpe_v5.rpe_ingestion_candidate
          WHERE job_id=${job} AND subject_key=${subject} AND claim_value IS DISTINCT FROM ${value}
          ORDER BY ordinal LIMIT 16`;
        const others=page.filter(v=>v.subject===subject && v.value!==value);
        for (const match of [...prior,...others].slice(0,16)) {
          const unknown=p.kind==="unknown" || match.kind==="unknown";
          if (unknown || severity!=="protected_unknown_clash") severity=unknown ? "protected_unknown_clash":"hard_contradiction";
          conflicts.push({candidateId:match.candidate_id,citation:match.citation});
        }
        if (p.kind==="claim") {
          const verdict=await checkProtectedUnknowns(tx,{worldId:j.world_id,branchId:j.branch_id,claimSummary:p.payload.text});
          if (verdict.verdict==="LOCKED_UNKNOWN") {
            severity="protected_unknown_clash";
            conflicts.push({lockId:verdict.lockId});
          }
        }
      }
      if (p.authority==="unreliable_testimony" && severity==="none" && p.kind!=="person") severity="soft";
      const candidate_id=crypto.randomUUID();
      const payload=p.kind==="scene" ? {...p.payload,sceneId:candidate_id}:p.payload;
      if (Buffer.byteLength(JSON.stringify(payload))>180*1024) IntakeError.invalid("Split the candidate into smaller passages.");
      page.push({candidate_id,category:categories[p.kind],kind:p.kind,payload,citation:p.citation,authority:p.authority,
        actor:p.actorId,confidence:p.confidence ?? (p.authority==="unreliable_testimony" ? 0.45:0.95),
        dependents:p.dependents ?? 0,severity,score:score[severity],conflicts,subject,value});
    }
    if (!page.length) return [];
    // Bound each insert independently of model fan-out or source record size.
    for (let n=0; n<page.length; n+=16) {
      const records=page.slice(n,n+16);
      const rows=await tx`WITH added AS (
        INSERT INTO rpe_v5.rpe_ingestion_candidate
          (job_id,candidate_id,category,kind,payload,citation,authority,actor_id,confidence,causal_dependents_count,
           conflict_severity,conflict_score,conflicts,subject_key,claim_value)
        SELECT ${job},candidate_id,category,kind,payload,citation,authority,actor,confidence,dependents,
          severity,score,conflicts,subject,value FROM jsonb_to_recordset(${json(tx,records)}) p(
          candidate_id text,category text,kind text,payload jsonb,citation jsonb,authority text,actor text,confidence float8,
          dependents int,severity text,score float8,conflicts jsonb,subject text,value text)
        LIMIT 16 RETURNING candidate_id,ordinal,category,conflict_severity
      ), counts AS (
        INSERT INTO rpe_v5.rpe_ingestion_tray AS t (job_id,category,total,pending,conflicts)
        SELECT ${job},category,count(*),count(*),count(*) FILTER(WHERE conflict_severity<>'none')
          FROM added GROUP BY category LIMIT 5 ON CONFLICT(job_id,category) DO UPDATE SET
          total=t.total+excluded.total,pending=t.pending+excluded.pending,conflicts=t.conflicts+excluded.conflicts
      ) SELECT * FROM added LIMIT 16`;
      const actors=[],edges=[];
      for (const r of records) {
        if (r.kind==="person") actors.push({id:r.actor,name:r.payload.name,citation:r.citation});
        if (r.kind!=="scene") continue;
        const ordinal=rows.find(x=>x.candidate_id===r.candidate_id)!.ordinal;
        for (const actor of r.payload.witnesses) {
          if (r.payload.text) edges.push({scene:r.candidate_id,actor,ordinal,mode:"firsthand",source:"",
            message:r.payload.text,spin:"",hops:0});
        }
        const reports=new Map<string,RumorTransmissionGraph>();
        for (const a of r.payload.rumors as RumorTransmissionGraph[]) {
          const key=JSON.stringify([a.from,a.to]);
          const prev=reports.get(key);
          if (prev && prev.hops!==a.hops) IntakeError.invalid("Split reports with different paths into distinct scenes.");
          reports.set(key,prev ? {...a,message:prev.message+"\n"+a.message,spin:[prev.spin,a.spin].filter(Boolean).join("\n")}:a);
        }
        for (const a of reports.values()) {
          edges.push({scene:r.candidate_id,actor:a.to,ordinal,mode:"rumor",source:a.from,
            message:a.message,spin:a.spin,hops:a.hops});
        }
      }
      if (actors.length) await tx`INSERT INTO rpe_v5.rpe_ingestion_actor
        SELECT ${job},id,name,citation FROM jsonb_to_recordset(${json(tx,actors)}) a(id text,name text,citation jsonb)
        LIMIT 16 ON CONFLICT DO NOTHING`;
      for (let i=0;i<edges.length;i+=16) {
        await tx`INSERT INTO rpe_v5.rpe_ingestion_edge
          SELECT ${job},scene,actor,ordinal,mode,source,message,spin,hops FROM jsonb_to_recordset(${json(tx,edges.slice(i,i+16))})
            e(scene text,actor text,ordinal bigint,mode text,source text,message text,spin text,hops int) LIMIT 16`;
      }
    }
    return page.map(r=>r.candidate_id as string);
  }
}
