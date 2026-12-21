// CORE §§1.3, 10.1 and API §9. The terminal worker owns the corpus and
// bounded excavation batches. Each checkpoint and its effects commit together.
import { obj, str, arr, opt, bool, union, oneOf, lit, map, unknown } from "@earendil-works/pi-schema";
import { createPostgresPool, tokens } from "rp-harness";
import type { Row, Sql, TransactionSql } from "postgres";
import { defineAsyncOp } from "../supervisor";
import { json, readCut } from "../kernel/cow/read";
import { SourceParser } from "./stage1";
import { sourceSchema, spend, IntakeError, Identity, type Chunk, type Source, type Proposal } from "./stage1/model";
import { StatCompiler } from "./stage1/mechanics";
import { Excavation } from "./excavate";
import { Minds } from "./crystallize";
import { ModelExtractor, SpendLimit, bindings } from "./model";
import { EpochForge } from "./epoch";
import { Review } from "./trays";
import { Draft } from "./trays/store";

export { parseSourceOp } from "./stage1";
export * from "./stage1/model";
export { ModelExtractor, type Bindings } from "./model";
export { Review, Minds };
export { EpochForge, epochPreviewOp, epochOp, epochConfig, epochResponse, type EpochConfig } from "./epoch";
export { undoIngestionCommit } from "./trays/undo";
export { Publication, rehearsalOp } from "./trays/commit";
export type { Decision } from "./trays";

export interface JobKey {worldId:string;branchId:string}
type Command="start"|"resume"|"pause"|"cancel";
const block=4;
export class IngestionJobs {
  constructor(readonly sql:Sql,readonly signal:AbortSignal,readonly model?:ModelExtractor) {}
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

  async create(scope:JobKey,sources:Source[],cap?:number,useDeterministicOnly=false) {
    if (!sources.length || cap!=null && !(cap>=0)) IntakeError.invalid("Check the sources and budget.");
    return await this.sql.begin(async tx=>{
      const cut=await readCut(tx,scope);
      if (cut.disposition!=="live") IntakeError.stale();
      const jobId=crypto.randomUUID(), now=Date.now();
      await tx`INSERT INTO rpe_v5.rpe_ingestion_job(job_id,world_id,branch_id,reality_id,base_seq,status,stage,
        preflight,spend_cap_usd,created_at,updated_at) VALUES(${jobId},${scope.worldId},${scope.branchId},
        ${cut.realityId},${cut.seq},'preflight',1,'{}',${cap ?? null},${now},${now})`;
      let chunkCount=0,tokenCount=0,modelChunks=0,modelTokens=0;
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
          if (d.card?.greetings?.length || d.openings?.length) artifacts.add("openings");
          for (const page of d.guidance ?? []) artifacts.add(page.relPath);
          const cost=tokens(Buffer.byteLength(c.passage));
          tokenCount+=cost;
          if (!d.guidance) { modelChunks++; modelTokens+=cost; }
          bytes+=Buffer.byteLength(JSON.stringify(c));
          page.push(c);
          if (page.length>=64 || bytes>=2*1024*1024) await flush();
        }
      }
      await flush();
      const preflight={chunkCount,detectedPrincipals:detected.size,tokenCount,
        ...ModelExtractor.estimate(useDeterministicOnly || !modelChunks ? undefined:this.model,modelChunks,detected.size,modelTokens),
        detectedArtifacts:[...artifacts],spendCapUsd:cap ?? null,useDeterministicOnly};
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
      if (run) ModelExtractor.bind(this.model,j);
      const status=run ? "running":action==="pause" ? "paused":"cancelled";
      const [updated]=await tx`UPDATE rpe_v5.rpe_ingestion_job SET generation=generation+1,
        status=${status},stage=greatest(stage,${run ? 2:1}),pause_reason=NULL,updated_at=${Date.now()},
        spend_cap_usd=coalesce(${cap ?? null},spend_cap_usd) WHERE job_id=${jobId} RETURNING *`;
      return updated;
    });
    if (initial.status!=="running") return Draft.describe(initial);
    const model=ModelExtractor.bind(this.model,initial);
    const current=(j:Row)=>j.status==="running" && j.generation===initial.generation;
    try {
      let j=initial;
      while (current(j)) {
        this.signal.throwIfAborted();
        const checkpoint=Number(j.checkpoint);
        const actors=j.stage===4 ? await sql<{actor_id:string;name:string;citation:Chunk["citation"] }[]>`
          SELECT actor_id,name,citation
          FROM rpe_v5.rpe_ingestion_actor a WHERE job_id=${jobId}
          AND actor_id>${j.actor_cursor} ORDER BY actor_id LIMIT ${block}` : [];
        const chunks=j.stage===2 ? await sql<Chunk[]>`SELECT ordinal,authority,kind,passage,citation,converted
          FROM rpe_v5.rpe_ingestion_source WHERE job_id=${jobId} AND ordinal>${checkpoint}
          ORDER BY ordinal LIMIT ${block}` : [];
        const pages=await Excavation.batch(jobId,chunks,this.signal,model);
        const minds=await new Minds(jobId).batch(sql,actors,this.signal,model);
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
      await sql`UPDATE rpe_v5.rpe_ingestion_job SET status='paused',pause_reason=${error instanceof SpendLimit ? "spend_cap":"interrupted"},updated_at=${Date.now()}
        WHERE job_id=${jobId} AND generation=${initial.generation} AND status='running'`;
      const latest=await this.status(worldId,jobId);
      if (error instanceof SpendLimit || latest.status==="cancelled" || latest.status==="paused" && !latest.pauseReason)
        return latest;
      throw error;
    }
  }
}

// Supervisor IPC carries resolved targets only. The browser cannot supply
// credentials or choose the worker module, workspace or connection URL.
export const decision=obj({action:oneOf(["accept","edit","reject","keep_as_layer3_testimony"]),
  editedPayload:opt(map(unknown())),targetActorId:opt(str({pattern:"^[a-zA-Z0-9_@.:-]{1,128}$"}))});
export const ingestionOp=defineAsyncOp({
  name:"ingestion.run",plane:"worker-terminal",moduleUrl:import.meta.url,
  inputSchema:obj({worldId:str(),branchId:str(),connectionUrl:str(),models:opt(bindings),request:union([
    obj({action:lit("create"),sources:arr(sourceSchema,{minItems:1}),spendCapUsd:opt(spend),useDeterministicOnly:opt(bool())}),
    obj({action:oneOf(["start","resume"]),jobId:str(),spendCapUsd:opt(spend)}),
    obj({action:lit("relive"),jobId:str(),sceneId:str(),actorId:str(),requestId:opt(str())}),
    obj({action:lit("adjudicate"),jobId:str(),candidateId:str(),decision}),
    obj({action:lit("settle"),jobId:str()}),
  ])}),
  memoryBudgetMiB:128,maxInputBytes:4194304,timeoutMs:300000,
  async fn(ctx,{worldId,branchId,connectionUrl,models,request:q}) {
    await using sql=createPostgresPool(connectionUrl,{max:4});
    const model=await ModelExtractor.load(sql,models);
    const jobs=new IngestionJobs(sql,ctx.signal,model);
    if (q.action==="create") return await jobs.create({worldId,branchId},q.sources,q.spendCapUsd,q.useDeterministicOnly);
    if (q.action==="settle") return await new EpochForge({worldId,branchId},model).settle(sql,q.jobId,ctx.signal);
    const review=new Review(worldId,q.jobId,model);
    if (q.action==="relive") return await review.relive(sql,q.actorId,q.sceneId,ctx.signal,q.requestId);
    if (q.action==="adjudicate") return await review.adjudicate(sql,q.candidateId,q.decision,ctx.signal);
    return await jobs.control(worldId,q.jobId,q.action,q.spendCapUsd);
  },
});
