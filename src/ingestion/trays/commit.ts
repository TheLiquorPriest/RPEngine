// CORE §§2.1, 5, 8–10, UX §7.3. Write directly into the versioned kernel,
// Wiki and mind projections in a single serialized branch transaction.
import type { Row, Sql, TransactionSql } from "postgres";
import { obj, str } from "@earendil-works/pi-schema";
import { createPostgresPool } from "rp-harness";
import { defineAsyncOp } from "../../supervisor";
import { createOpening, createRehearsalFork, type EntityState } from "../../kernel/cow";
import { json, readCut, readState, realityAt, visibleTurn, type Cut } from "../../kernel/cow/read";
import { advance, commitKernelMutation, lockBranch, mutate } from "../../kernel/cow/write";
import { createProtectedUnknown, upsertEntity } from "../../kernel/entities";
import { checkProtectedUnknowns, ProtectedUnknownLockedError } from "../../kernel/entities/locks";
import { manualRule, writeArticle } from "../../wiki/compiler/articles";
import { receipt, requireOwner, type WikiScope, type Stamp } from "../../wiki/search/scope";
import type { BlueprintBundle, BlueprintExecutor } from "../../blueprints";
import { normalizeCharacterGender, type AuthPrincipal } from "../../kernel/types";
import { compileMacro } from "../../macros/parser/cache";
import { appendContent, overrides } from "../../guidance/artifacts";
import { Identity, IntakeError, type Fields, type ProposalKind, type Mind } from "../stage1/model";
import { StatCompiler } from "../stage1/mechanics";
import { Minds } from "../crystallize";
import { capturePublication, IngestionSlice } from "./undo";
import { Draft } from "./store";

async function* approved(tx:TransactionSql,job:string,kinds:ProposalKind[]) {
  let cursor="0";
  for (;;) {
    const rows=await tx`SELECT * FROM rpe_v5.rpe_ingestion_candidate WHERE job_id=${job}
      AND kind=ANY(${kinds}::text[]) AND decision IN ('accept','edit','keep_as_layer3_testimony')
      AND ordinal>${cursor} ORDER BY ordinal LIMIT 16`;
    for (const row of rows) yield row;
    if (rows.length<16) break;
    cursor=rows.at(-1)!.ordinal;
  }
}

async function putEntity(tx:TransactionSql,cut:Cut,row:Row,head:number) {
  const p=row.payload;
  const kind=p.entityKind==="organization" ? "collective" : p.entityKind ?? (row.kind==="field" ? "phenomenon":row.kind);
  const field=row.kind==="field";
  const entityId=field ? "field:"+Identity.key(p.key):p.entityId;
  const prior=await readState(tx,cut,entityId);
  const name=field ? p.key:p.name;
  const priorField=prior?.attributes?.field as Fields|undefined;
  const definition=p.operation==="getvar" && priorField ? {...priorField,referenced:true}:
    {...priorField,...p,...(priorField?.operation==="getvar" && {referenced:true})};
  const attributes={...prior?.attributes,...(p.traits && {traits:{...prior?.attributes?.traits as Fields,...p.traits}}),
    ...(field && {field:definition})};
  const entity:EntityState={entityId,kind,canonicalName:name,standing:"canon",aliases:[],
    aliveOrIntact:true,createdAtTurnSeq:cut.headTurnSeq,
    ...(kind==="collective" && {collectiveMeta:{collectiveKind:p.orgType ?? p.collectiveKind ?? "institution"}}),
    ...(kind==="place" && {place:{level:"zone" as const,parentPlaceIds:[]}}),...prior,attributes,
    ...(kind==="person" && {gender:normalizeCharacterGender(p.gender ?? p.traits?.gender ?? p.traits?.Gender ?? prior?.gender)}),
    ...(row.kind==="person" && row.decision==="edit" && {canonicalName:p.name}),
    ...(p.aliases?.length && {aliases:[...prior?.aliases ?? [],...p.aliases]}),
    ...(p.speakerColor && {speakerColor:p.speakerColor})};
  if (prior && prior.kind!==kind) IntakeError.invalid("Choose a distinct identity for this record.");
  return await upsertEntity(tx,{worldId:cut.worldId,branchId:cut.branchId,realityId:cut.realityId,expectedHeadSeq:head,
    actorSeat:"owner",entity,wordedSummary:name});
}

async function wiki(tx:TransactionSql,s:WikiScope,stamp:Stamp,slice:IngestionSlice,seen:Set<string>,p:Fields) {
  if (p.collectionId && !seen.has(p.collectionId)) {
    seen.add(p.collectionId);
    const [record]=await tx`INSERT INTO rpe_v5.rpe_wiki_collection
      (world_id,branch_id,collection_id,title,enabled,activation_rule,updated_at,state_seq)
      SELECT ${s.worldId},${s.branchId},${p.collectionId},${p.collectionTitle ?? p.collectionId},true,
        ${json(tx,p.activationRule ?? manualRule)},${stamp.now},${stamp.seq}
      WHERE NOT EXISTS (SELECT 1 FROM rpe_v5.rpe_wiki_collection
        WHERE world_id=${s.worldId} AND branch_id=${s.branchId} AND collection_id=${p.collectionId})
      ON CONFLICT DO NOTHING RETURNING *`;
    const collection={collectionId:p.collectionId,existed:!record};
    slice.collections.push(collection);
    if (record) await receipt(tx,s,stamp,"wiki.collection",collection,{record});
  }
  const [old]=await tx`SELECT to_jsonb(a) AS previous FROM rpe_v5.rpe_wiki_article a
    WHERE world_id=${s.worldId} AND branch_id=${s.branchId} AND slug=${p.slug} ORDER BY state_seq DESC LIMIT 1 FOR UPDATE`;
  const {receiptId}=await writeArticle(tx,s,stamp,{slug:p.slug,title:p.title,entityId:p.entityId,collectionId:p.collectionId,
    markdownTemplate:p.markdownTemplate,layer:1,activationRule:p.activationRule ?? {...manualRule,
      promptSlot:p.promptSlot ?? manualRule.promptSlot}},false,true);
  slice.articles.push({slug:p.slug,previousRev:old?.previous.state_seq ?? null});
  await tx`UPDATE rpe_v5.rpe_kernel_receipt SET before_slice=${json(tx,{slug:p.slug,previousRow:old?.previous ?? null})}
    WHERE receipt_id=${receiptId}`;
}

// Publish one revision per page. Preserve branch edits, inheritance and the
// user's on/off choice, and record the exact new revisions for Undo.
async function publishGuidance(tx:TransactionSql,cut:Cut,pages:Map<string,string[]>,stamp:Stamp) {
  const ids:string[]=[];
  for (const [path,parts] of pages) {
    const [prior]=await tx`select content,mode,off,base_shipped_sha256
      from (${overrides(tx,cut.worldId,cut,path)}) f where layer='branch' limit 1`;
    const content=appendContent(path,prior?.content ?? "",parts.join("\n\n"));
    const id=crypto.randomUUID();
    await tx`insert into rpe_v5.rpe_guidance_artifact
      (artifact_id,layer,world_id,branch_id,rel_path,state_seq,content,off_flag,mode,base_shipped_sha256,updated_at)
      values(${id},'branch',${cut.worldId},${cut.branchId},${path},${stamp.seq},${content},
        ${prior?.off ?? false},${prior?.mode ?? "append"},${prior?.base_shipped_sha256 ?? null},${stamp.now})`;
    ids.push(id);
  }
  return ids;
}

export class Publication extends Draft {
  async commit(sql:Sql,principal:AuthPrincipal,executor:BlueprintExecutor,signal:AbortSignal,expectedHeadSeq?:number) {
    return await sql.begin(async tx=>{
      const initial=await this.get(tx);
      await lockBranch(tx,{worldId:this.worldId,branchId:initial.branch_id});
      const j=await this.get(tx,true);
      const key={worldId:this.worldId,branchId:j.branch_id,realityId:j.reality_id};
      const s={...key,principal};
      requireOwner(s);
      if (j.preflight.epoch) IntakeError.stale();
      if (j.status==="committed") return {jobId:this.jobId,headSeq:j.scorecard.headSeq,
        commitReceiptId:j.scorecard.commitReceiptId,readinessScorecard:j.scorecard};
      if (j.status!=="review") IntakeError.stale();
      const [remaining]=await tx`SELECT coalesce(sum(conflicts),0)::int AS conflicts,coalesce(sum(pending),0)::int AS pending
        FROM rpe_v5.rpe_ingestion_tray WHERE job_id=${this.jobId} LIMIT 1`;
      if (remaining.conflicts) throw new IntakeError("conflicts_unresolved","Resolve the remaining conflicts before committing.");
      if (remaining.pending) IntakeError.invalid("Review the remaining proposals before committing.");
      await tx`SELECT pg_advisory_xact_lock(2,hashtext(${this.worldId}))`;
      let cut=await readCut(tx,key);
      if (cut.disposition!=="live" || cut.seq!==Number(j.base_seq) || expectedHeadSeq!=null && cut.seq!==expectedHeadSeq)
        IntakeError.stale();
      const clock=(await realityAt(tx,cut))?.clockEpochMs ?? IntakeError.missing();
      let head=cut.seq;
      const slice=new IngestionSlice(this.jobId),collections=new Set<string>(),scenes=new Map<string,string>();
      const request=()=>({...key,expectedHeadSeq:head,actorSeat:"owner",takeId:this.jobId,signal});
      const pages=new Map<string,string[]>();
      const counts={entities:0,guidance:0,openings:0,articles:0,statBlocks:0,memories:0,testimonies:0,scenes:0,threads:0,locks:0};
      const mounts=new Set<string>(),drafts=new Map<string,BlueprintBundle>();
      for await (const r of approved(tx,this.jobId,["mechanics"])) {
        if (r.payload.blueprintDraft) drafts.set(r.payload.blueprintDraft.id,r.payload.blueprintDraft);
        for (const field of r.payload.components) mounts.add(field.blueprintId);
      }
      if (mounts.size) head=await StatCompiler.install(tx,cut,executor,signal,[...mounts],drafts);
      for await (const row of approved(tx,this.jobId,["unknown"])) {
        head=(await createProtectedUnknown(tx,{...request(),lock:{lockId:row.candidate_id,worldId:key.worldId,
          branchId:key.branchId,subject:row.payload.subject,scopeTags:[],forbiddenResolutionClaims:[],lockedBy:"ingestion"}})).headSeq;
        counts.locks++;
      }
      for await (const row of approved(tx,this.jobId,["person","place","field","mechanics","thread"])) {
        signal.throwIfAborted();
        const p=row.payload;
        if (row.kind==="thread") {
          head=(await commitKernelMutation(tx,{...request(),opKind:"story.create",
            story:{horizonId:row.candidate_id,kind:"thread",title:p.text,payload:{citation:row.citation,summary:p.text}}})).headSeq;
          counts.threads++;
          continue;
        }
        cut=await readCut(tx,key);
        head=(await putEntity(tx,cut,row,head)).headSeq;
        counts.entities++;
        if (row.kind==="mechanics") {
          head=(await StatCompiler.write(tx,key,head,p)).headSeq;
          counts.statBlocks++;
        }
      }
      cut=await advance(tx,request());
      head=cut.seq;
      const stamp={seq:head,take:this.jobId,clock,sovereignty:cut.sovereigntyProfile,now:Date.now()};
      for await (const row of approved(tx,this.jobId,["scene","claim","wiki","opening","guidance"])) {
        signal.throwIfAborted();
        const p=row.payload;
        if (row.decision==="keep_as_layer3_testimony") {
          if ((await readState(tx,cut,row.target_actor_id))?.kind!=="person")
            IntakeError.invalid("Approve the character before importing their testimony.");
          const memory=await Minds.testimony(tx,key,row.target_actor_id,head,clock,p.text,row.citation,this.jobId);
          slice.memoryIds.push(memory.memoryId);
          counts.testimonies++;
          continue;
        }
        const hit=await checkProtectedUnknowns(tx,{...key,claimSummary:p.text ?? p.markdownTemplate ?? p.proseTemplate ?? ""});
        if (hit.verdict==="LOCKED_UNKNOWN") throw new ProtectedUnknownLockedError(hit.lockId);
        if (row.kind==="guidance") {
          if (p.relPath!=="WORLD.md" && p.relPath!=="WRITING.md") IntakeError.invalid("Check the destination of this passage.");
          const parts=pages.get(p.relPath) ?? [];
          parts.push(p.text);
          pages.set(p.relPath,parts);
          counts.guidance++;
        } else if (row.kind==="opening") {
          await createOpening(tx,{worldId:this.worldId,openingId:row.candidate_id,label:p.label,proseTemplate:p.proseTemplate,
            modePreset:p.modePreset,sortOrder:p.sortOrder,initialPovEntityIds:p.initialPovEntityIds,
            initialCastPlacements:p.initialCastPlacements});
          slice.openings.push(row.candidate_id);
          counts.openings++;
        } else if (row.kind==="scene") {
          const sourceReceiptIds=p.sourceReceiptIds?.map((id:string)=>scenes.get(id) ??
            IntakeError.invalid("Approve the cited cause before importing its consequences."));
          // A recommit keeps the prior, superseded event's immutable receipt.
          const [old]=await tx`SELECT 1 FROM rpe_v5.rpe_kernel_receipt WHERE receipt_id=${row.candidate_id} LIMIT 1`;
          const eventId=old ? crypto.randomUUID():row.candidate_id;
          scenes.set(row.candidate_id,eventId);
          if (!counts.scenes) slice.sceneTurnSeqs.push(head);
          const after={...p,sourceReceiptIds,citation:row.citation,membraneAcl:{visibility:"restricted",knownSeatIds:p.witnesses}};
          await tx`INSERT INTO rpe_v5.rpe_kernel_receipt
            (receipt_id,world_id,branch_id,reality_id,state_seq,literary_turn_seq,take_id,beat_index,world_clock_ms,actor_seat,op_kind,
              target_entity_ids,target_place_id,before_slice,after_slice,worded_summary,sovereignty_snapshot,created_at)
            VALUES(${eventId},${key.worldId},${key.branchId},${key.realityId},${head},NULL,${this.jobId},
              ${counts.scenes++},${p.clockMs},'owner','ingestion.scene',${p.witnesses}::text[],
              ${p.place ? Identity.key(p.place):null},${json(tx,{jobId:this.jobId,candidateId:row.candidate_id})},${json(tx,after)},${p.text},${json(tx,stamp.sovereignty)},${stamp.now})`;
        } else {
          await wiki(tx,s,stamp,slice,collections,row.kind==="wiki" ? p : {slug:"claim-"+row.candidate_id,
            title:p.subject ?? row.citation.chapterOrMsg,markdownTemplate:p.text});
          counts.articles++;
        }
      }
      let grounded=0, total=0;
      for await (const row of approved(tx,this.jobId,["mind"])) {
        signal.throwIfAborted();
        const m:Mind=row.payload;
        if ((await readState(tx,cut,m.actorId))?.kind!=="person") IntakeError.invalid("Approve the character before importing their mind.");
        await Minds.persist(tx,key,head,m,scenes,slice);
        counts.memories+=m.tier2.length;
        if (m.tier2.length) grounded++;
        total++;
      }
      const [world]=await tx`UPDATE rpe_v5.rpe_world SET canon_rev=canon_rev+1,updated_at=${stamp.now}
        WHERE world_id=${this.worldId} RETURNING canon_rev`;
      const guidanceIds=await publishGuidance(tx,cut,pages,stamp);
      const scorecard={worldReady:counts.entities+counts.guidance+counts.openings+counts.articles+counts.scenes>0,
        castMindsGrounded:{grounded,total},rulesMapped:counts.statBlocks,conflictsResolved:remaining.conflicts===0,
        counts,headSeq:head,canonRev:Number(world.canon_rev)};
      const before=await capturePublication(tx,cut,Number(j.base_seq),Object.assign(slice,{guidanceIds}));
      const commitReceiptId=await receipt(tx,s,stamp,"ingestion.commit",before,{jobId:this.jobId,scorecard},
        before.revisions.map(r=>r.entity.entityId));
      const readinessScorecard={...scorecard,commitReceiptId};
      await tx`UPDATE rpe_v5.rpe_ingestion_job SET status='committed',scorecard=${json(tx,readinessScorecard)},updated_at=${stamp.now}
        WHERE job_id=${this.jobId}`;
      signal.throwIfAborted();
      return {jobId:this.jobId,headSeq:head,commitReceiptId,readinessScorecard};
    });
  }

  // Select only the opening or the first witnessed beat. A rehearsal never
  // imports the rest of the corpus, nor writes global opening rows.
  async rehearse(sql:Sql,branchId:string,sessionId:string,parentBranchId:string) {
    return await sql.begin(async tx=>{
      const j=await this.review(tx);
      if (j.branch_id!==parentBranchId) IntakeError.stale();
      const parent={worldId:this.worldId,branchId:parentBranchId};
      await lockBranch(tx,parent);
      if ((await readCut(tx,parent)).seq!==Number(j.base_seq)) IntakeError.stale();
      const [r]=await tx`SELECT * FROM rpe_v5.rpe_ingestion_candidate WHERE job_id=${this.jobId} AND kind='opening'
        AND decision IN ('accept','edit','pending') AND conflict_severity='none' ORDER BY ordinal LIMIT 1`;
      const first=r ?? (await tx`SELECT * FROM rpe_v5.rpe_ingestion_candidate WHERE job_id=${this.jobId}
        AND kind='scene' AND decision IN ('accept','edit','pending') AND conflict_severity='none' ORDER BY ordinal LIMIT 1`)[0];
      if (!first) IntakeError.invalid("Stage an opening or scene first.");
      const child=await createRehearsalFork(tx,{worldId:this.worldId,parentBranchId,branchId,rphSessionId:sessionId,
        forkStateSeq:Number(j.base_seq),label:"First beat"});
      const p=first.payload;
      const prose=compileMacro(p.proseTemplate ?? p.text).nodes.flatMap(n=>n.kind==="text" ? [n.value]:[]).join("").trim();
      if (!prose || /\{\{/.test(prose)) IntakeError.invalid("Choose an opening with visible prose.");
      const take=crypto.randomUUID();
      const prior=await readCut(tx,parent);
      const [last]=await visibleTurn(tx,prior);
      const turnSeq=child.headTurnSeq+1;
      const beat=await mutate(tx,{worldId:this.worldId,branchId,actorSeat:"owner",expectedHeadSeq:child.headSeq,
        takeId:take,literaryTurnSeq:turnSeq,wordedSummary:prose},"ingestion.rehearsal",async ()=>({
        after:{revisions:[],citation:first.citation,candidateId:first.candidate_id},targetEntityIds:p.witnesses ?? p.initialPovEntityIds ?? (p.actorId ? [p.actorId]:[]),
      }));
      const values={w:this.worldId,n:turnSeq};
      await tx`INSERT INTO rpe_v5.rpe_chronicle_turn(world_id,branch_id,turn_seq,active_take_id,workflow_kind,situations,
        phase_b1_status,phase_b2_status,committed_state_seq,prior_committed_state_seq,created_at) VALUES(${values.w},${branchId},${values.n},${take},
          'rehearsal','{}','settled','settled',${beat.headSeq},${last?.state_seq ?? 0},${Date.now()})`;
      await tx`INSERT INTO rpe_v5.rpe_chronicle_take(world_id,branch_id,turn_seq,take_id,swipe_mode,pre_turn_state_seq,post_turn_state_seq,prng_seed,provenance,created_at)
        VALUES(${values.w},${branchId},${values.n},${take},'initial',${child.headSeq},${beat.headSeq},${values.n},${json(tx,{stateSeq:beat.headSeq,jobId:this.jobId})},${Date.now()})`;
      await tx`INSERT INTO rpe_v5.rpe_chronicle_beat(world_id,branch_id,turn_seq,take_id,beat_index,part_name,reality_id,
        world_clock_ms,prose_literal,receipt_ids) VALUES(${values.w},${branchId},${values.n},${take},0,'opening',${beat.realityId},
        ${p.clockMs ?? 0},${prose},ARRAY[${beat.receiptId}::uuid])`;
      const rehearsalId=branchId.slice(this.worldId.length+1);
      return {jobId:this.jobId,rehearsalId,branchId:rehearsalId,disposition:child.disposition,headSeq:beat.headSeq,firstBeat:prose};
    });
  }
}

export const rehearsalOp=defineAsyncOp({
  plane:"worker-actor",name:"ingestion.rehearse",moduleUrl:import.meta.url,
  inputSchema:obj({connectionUrl:str(),worldId:str(),parentBranchId:str(),branchId:str(),jobId:str(),sessionId:str()}),
  memoryBudgetMiB:128,maxInputBytes:262144,timeoutMs:30000,
  async fn(ctx,q) {
    await using sql=createPostgresPool(q.connectionUrl,{max:1});
    ctx.signal.throwIfAborted();
    return await new Publication(q.worldId,q.jobId).rehearse(sql,q.branchId,q.sessionId,q.parentBranchId);
  },
});
