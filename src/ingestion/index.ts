// CORE §§1.3, 10.1 and API §9. The terminal worker owns the corpus and
// bounded excavation batches. Each checkpoint and its effects commit together.
import { obj, str, arr, opt } from "@earendil-works/pi-schema";
import { createPostgresPool } from "rp-harness";
import type { Row, Sql, TransactionSql } from "postgres";
import { defineAsyncOp } from "../supervisor";
import { json, readCut } from "../kernel/cow/read";
import { SourceParser } from "./stage1";
import { sourceSchema, spend, IntakeError, Identity, type Chunk, type Extractors, type Source, type Proposal } from "./stage1/model";
import { StatCompiler } from "./stage1/mechanics";
import { Excavation } from "./excavate";
import { Minds } from "./crystallize";
import { Review } from "./trays";
import { Draft } from "./trays/store";

export { parseSourceOp } from "./stage1";
export * from "./stage1/model";
export { Review, Minds };
export { EpochForge, epochOp, epochConfig, epochResponse, type EpochConfig } from "./epoch";
export { Publication, rehearsalOp } from "./trays/commit";
export type { Decision } from "./trays";

export interface JobKey {worldId:string;branchId:string}
type Command="start"|"resume"|"pause"|"cancel";
const block=4;
export class IngestionJobs {
  constructor(readonly sql:Sql,readonly signal:AbortSignal,readonly hooks?:Extractors) {
    if (hooks && (!(hooks.maxCostUsd>=0) || !Number.isFinite(hooks.maxCostUsd))) IntakeError.invalid("Check the extraction budget.");
  }
  async upload(worldId:string,part:number,content:string,uploadId=crypto.randomUUID() as string) {
    const sql=this.sql;
    await sql`INSERT INTO rpe_v5.rpe_ingestion_upload VALUES(${worldId},${uploadId},${part},${content})
      ON CONFLICT(world_id,upload_id,part) DO UPDATE SET content=excluded.content
      WHERE rpe_ingestion_upload.content=excluded.content RETURNING part`.then(rows=>{
        if (!rows.length) IntakeError.stale();
      });
    return {uploadId,part};
  }
  private async materialize(tx:TransactionSql,worldId:string,s:Source) {
    if (!s.uploadId) return s;
    if (!s.parts || s.content!=null) IntakeError.invalid("Supply the upload part count.");
    const parts:string[]=[];
    let bytes=0;
    while (parts.length<s.parts!) {
      const rows=await tx`SELECT part,content FROM rpe_v5.rpe_ingestion_upload
        WHERE world_id=${worldId} AND upload_id=${s.uploadId} AND part>=${parts.length} ORDER BY part LIMIT 32 FOR UPDATE`;
      if (!rows.length) IntakeError.invalid("The upload is incomplete.");
      for (const r of rows) {
        if (r.part!==parts.length) IntakeError.invalid("The upload has missing parts.");
        bytes+=Buffer.byteLength(r.content);
        if (bytes>32*1024*1024) IntakeError.invalid("Split the upload into smaller sources.");
        parts.push(r.content);
      }
    }
    if (parts.length!==s.parts) IntakeError.invalid("Check the upload size.");
    await tx`DELETE FROM rpe_v5.rpe_ingestion_upload WHERE world_id=${worldId} AND upload_id=${s.uploadId}`;
    return {...s,content:parts.join("")};
  }

  async create(scope:JobKey,sources:Source[],cap?:number) {
    if (!sources.length || cap!=null && !(cap>=0)) IntakeError.invalid("Check the sources and budget.");
    return await this.sql.begin(async tx=>{
      const cut=await readCut(tx,scope);
      if (cut.disposition!=="live") IntakeError.stale();
      const jobId=crypto.randomUUID(), now=Date.now();
      await tx`INSERT INTO rpe_v5.rpe_ingestion_job(job_id,world_id,branch_id,reality_id,base_seq,status,stage,
        preflight,spend_cap_usd,created_at,updated_at) VALUES(${jobId},${scope.worldId},${scope.branchId},
        ${cut.realityId},${cut.seq},'preflight',1,'{}',${cap ?? null},${now},${now})`;
      let chunkCount=0,tokenCount=0;
      const detected=new Set<string>(),artifacts=new Set<string>(),seen=new Set<string>();
      let page:Chunk[]=[],bytes=0;
      async function flush() {
        if (!page.length) return;
        await tx`INSERT INTO rpe_v5.rpe_ingestion_source
          SELECT ${jobId},ordinal,citation->>'sourceId',authority,kind,passage,citation,converted
          FROM jsonb_to_recordset(${json(tx,page)}) s(ordinal int,authority text,kind text,passage text,citation jsonb,converted jsonb)
          LIMIT ${page.length}`;
        page=[];
        bytes=0;
      }
      for (const [index,source] of sources.entries()) {
        const sourceId=source.sourceId ?? "source-"+(index+1);
        if (seen.has(sourceId)) IntakeError.invalid("Each source needs a distinct ID.");
        seen.add(sourceId);
        const doc=await this.materialize(tx,scope.worldId,source);
        this.signal.throwIfAborted();
        for (const c of new SourceParser().chunks(doc,sourceId,this.signal)) {
          c.ordinal=++chunkCount;
          const d=c.converted;
          for (const name of [d.actorId ?? d.name,...d.witnesses ?? [],
            ...(d.rumors ?? []).flatMap((r:Row)=>[r.from,r.to])]) if (name) detected.add(Identity.key(name));
          for (const match of String(d.literal ?? "").matchAll(/^(?:present|witnesses|cast|person|character|attendance):\s*([^\n]+)/gim))
            for (const name of Identity.people(match[1])) detected.add(Identity.key(name));
          if (d.card?.speakerColor || d.speakerColor) artifacts.add("speakerColor");
          if (d.secret || d.card?.greetings?.some((g:Row)=>g.secret)) artifacts.add("secret");
          if (d.outlets?.length || d.article) artifacts.add("promptSlot");
          if (d.fields?.length) artifacts.add("fields");
          if (d.card?.greetings?.length) artifacts.add("openings");
          tokenCount+=Math.ceil(Buffer.byteLength(c.passage)/3.5);
          bytes+=Buffer.byteLength(JSON.stringify(c));
          page.push(c);
          if (page.length>=64 || bytes>=2*1024*1024) await flush();
        }
      }
      await flush();
      const estimatedCalls=(this.hooks?.excavate ? chunkCount:0)+(this.hooks?.crystallize ? detected.size:0);
      const estimatedTokens=tokenCount+estimatedCalls*1024;
      const preflight={chunkCount,detectedPrincipals:detected.size,tokenCount,estimatedCalls,estimatedTokens,
        estimatedCostUsdBand:[0,estimatedCalls*(this.hooks?.maxCostUsd ?? 0)],detectedArtifacts:[...artifacts],
        spendCapUsd:cap ?? null,maxCostUsd:this.hooks?.maxCostUsd ?? 0,
        excavation:!!this.hooks?.excavate,crystallization:!!this.hooks?.crystallize};
      const [row]=await tx`UPDATE rpe_v5.rpe_ingestion_job SET preflight=${json(tx,preflight)}
        WHERE job_id=${jobId} RETURNING *`;
      return Draft.describe(row);
    });
  }

  async list(worldId:string,cursor="",limit=50) {
    const sql=this.sql;
    const [active,created,id]=cursor.split(":");
    if (cursor && !/^[01]:\d{1,16}:[0-9a-f-]{36}$/.test(cursor)) IntakeError.invalid("Invalid job cursor.");
    const rows=await sql`SELECT *,((status='running') AND (preflight ? 'epoch')) AS active
      FROM rpe_v5.rpe_ingestion_job WHERE world_id=${worldId}
      ${cursor ? sql`AND (((status='running') AND (preflight ? 'epoch')),created_at,job_id) <
        (${active==="1"},${created},${id})`:sql``}
      ORDER BY active DESC,created_at DESC,job_id DESC LIMIT ${limit+1}`;
    const items=rows.slice(0,limit).map(Draft.describe),last=rows[limit-1];
    return {items,nextCursor:rows.length>limit ? [Number(last.active),last.created_at,last.job_id].join(":"):null,
      asOfTurnSeq:items[0]?.asOfTurnSeq ?? 0,realityId:items[0]?.realityId ?? "r1"};
  }
  async status(worldId:string,jobId:string) { return Draft.describe(await new Draft(worldId,jobId).get(this.sql)); }

  async control(worldId:string,jobId:string,action:Command,cap?:number) {
    const draft=new Draft(worldId,jobId);
    const sql=this.sql;
    const initial=await sql.begin(async tx=>{
      const j=await draft.get(tx,true);
      if (j.preflight.epoch || j.status==="committed" || j.status==="cancelled" ||
        action==="start" && j.status!=="preflight" ||
        action==="resume" && !(j.status==="paused" || j.status==="running" && Date.now()-Number(j.updated_at)>30000) ||
        action==="pause" && !["running","preflight"].includes(j.status)) IntakeError.stale();
      if (cap!=null && (cap<Number(j.spent_usd) || !Number.isFinite(cap))) IntakeError.invalid("Check the remaining budget.");
      const run=action==="start" || action==="resume";
      if (run && (j.preflight.maxCostUsd!==(this.hooks?.maxCostUsd ?? 0) ||
        j.preflight.excavation!==!!this.hooks?.excavate || j.preflight.crystallization!==!!this.hooks?.crystallize))
        IntakeError.invalid("Resume with the same extraction configuration.");
      const status=run ? "running":action==="pause" ? "paused":"cancelled";
      const [updated]=await tx`UPDATE rpe_v5.rpe_ingestion_job SET generation=generation+1,
        status=${status},stage=greatest(stage,${run ? 2:1}),pause_reason=NULL,updated_at=${Date.now()},
        spend_cap_usd=coalesce(${cap ?? null},spend_cap_usd) WHERE job_id=${jobId} RETURNING *`;
      return updated;
    });
    if (initial.status!=="running") return Draft.describe(initial);
    const current=(j:Row)=>j.status==="running" && j.generation===initial.generation;
    try {
      let j=initial;
      while (current(j)) {
        this.signal.throwIfAborted();
        const checkpoint=Number(j.checkpoint);
        const actors=j.stage===4 ? await sql<{actor_id:string;name:string;citation:Chunk["citation"];has_evidence:boolean}[]>`
          SELECT actor_id,name,citation,EXISTS(SELECT 1 FROM rpe_v5.rpe_ingestion_edge e
            WHERE e.job_id=a.job_id AND e.actor_id=a.actor_id LIMIT 1) AS has_evidence
          FROM rpe_v5.rpe_ingestion_actor a WHERE job_id=${jobId}
          AND actor_id>${j.actor_cursor} ORDER BY actor_id LIMIT ${block}` : [];
        const chunks=j.stage===2 ? await sql<Chunk[]>`SELECT ordinal,authority,kind,passage,citation,converted
          FROM rpe_v5.rpe_ingestion_source WHERE job_id=${jobId} AND ordinal>${checkpoint}
          ORDER BY ordinal LIMIT ${block}` : [];
        const bills=this.hooks?.excavate ? chunks.map(c=>jobId+":chunk:"+c.ordinal):[];
        if (this.hooks?.crystallize) bills.push(...actors.filter(a=>a.has_evidence).map(a=>jobId+":actor:"+a.actor_id+":life"));
        if (bills.length && !await this.reserve(draft,initial.generation,bills)) break;
        const pages=await Excavation.batch(jobId,chunks,this.signal,this.hooks);
        const minds=await new Minds(jobId).batch(sql,actors,this.signal,this.hooks);
        j=await sql.begin(async tx=>{
          const locked=await draft.get(tx,true);
          if (!current(locked)) return locked;
          let {stage,actor_cursor:cursor}=locked, next=checkpoint;
          if (stage===2) {
            for (const page of pages) await draft.add(tx,locked,page);
            next+=chunks.length;
            if (next===locked.preflight.chunkCount) stage=3;
          } else if (stage===3) {
            const cut=await readCut(tx,{worldId,branchId:locked.branch_id});
            const stats=await tx`SELECT ordinal,payload FROM rpe_v5.rpe_ingestion_candidate
              WHERE job_id=${jobId} AND kind='mechanics' AND ordinal>${locked.actor_cursor || "0"}
              ORDER BY ordinal LIMIT 16`;
            for (const stat of stats) await StatCompiler.trial(tx,cut,stat.payload);
            cursor=stats.at(-1)?.ordinal ?? "";
            if (stats.length<16) { stage=4; cursor=""; }
          } else {
            const proposals:Proposal[]=minds.map((m,i)=>({kind:"mind",actorId:m.actorId,payload:m,
              citation:actors[i].citation,authority:"story_transcript"}));
            await draft.add(tx,locked,proposals);
            cursor=actors.at(-1)?.actor_id ?? cursor;
            if (actors.length<block) stage=5;
          }
          this.signal.throwIfAborted();
          const [result]=await tx`UPDATE rpe_v5.rpe_ingestion_job SET checkpoint=${next},actor_cursor=${cursor},
            stage=${stage},status=${stage===5 ? "review":"running"},updated_at=${Date.now()} WHERE job_id=${jobId} RETURNING *`;
          return result;
        });
      }
      return await this.status(worldId,jobId);
    } catch (error) {
      await sql`UPDATE rpe_v5.rpe_ingestion_job SET status='paused',pause_reason='interrupted',updated_at=${Date.now()}
        WHERE job_id=${jobId} AND generation=${initial.generation} AND status='running'`;
      throw error;
    }
  }

  private async reserve(draft:Draft,generation:number,requests:string[]) {
    return await this.sql.begin(async tx=>{
      const j=await draft.get(tx,true);
      if (j.generation!==generation || j.status!=="running") return false;
      const price=this.hooks!.maxCostUsd;
      const [cost]=await tx`SELECT count(*)::int n FROM unnest(${requests}::text[]) r WHERE NOT EXISTS
        (SELECT 1 FROM rpe_v5.rpe_ingestion_charge WHERE job_id=${j.job_id} AND request_id=r LIMIT 1) LIMIT 1`;
      const [updated]=await tx`UPDATE rpe_v5.rpe_ingestion_job SET spent_usd=spent_usd+${price}::numeric*${cost.n}
        WHERE job_id=${j.job_id} AND (spend_cap_usd IS NULL OR spent_usd+${price}::numeric*${cost.n}<=spend_cap_usd)
        RETURNING job_id`;
      if (!updated) {
        await tx`UPDATE rpe_v5.rpe_ingestion_job SET status='paused',pause_reason='spend_cap',updated_at=${Date.now()}
          WHERE job_id=${j.job_id}`;
        return false;
      }
      await tx`INSERT INTO rpe_v5.rpe_ingestion_charge SELECT ${j.job_id},r,${price} FROM unnest(${requests}::text[]) r
        LIMIT ${requests.length} ON CONFLICT DO NOTHING`;
      return true;
    });
  }
}

export const preflightOp=defineAsyncOp({
  name:"ingestion.preflight",plane:"worker-terminal",moduleUrl:import.meta.url,
  inputSchema:obj({worldId:str(),branchId:str(),connectionUrl:str(),sources:arr(sourceSchema,{minItems:1}),spendCapUsd:opt(spend)}),
  memoryBudgetMiB:128,maxInputBytes:4194304,timeoutMs:30000,
  async fn(ctx,q) {
    await using sql=createPostgresPool(q.connectionUrl,{max:1});
    return await new IngestionJobs(sql,ctx.signal).create(q,q.sources,q.spendCapUsd);
  },
});
