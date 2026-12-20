// CORE §§2.1, 3.3, 5 and 10.1. One preimage per affected identity, even
// when several sources update the same record in a single publication.
import type { Sql, TransactionSql } from "postgres";
import type { AuthPrincipal } from "../../kernel/types";
import type { BlueprintDelta, Delta, Revision, StoryHorizon } from "../../kernel/cow/projections";
import { json, type Cut } from "../../kernel/cow/read";
import { lockBranch, mutate } from "../../kernel/cow/write";
import { requireOwner } from "../../wiki/search/scope";
import { IntakeError } from "../stage1/model";
import { Draft } from "./store";

export class IngestionSlice {
  constructor(readonly jobId:string) {}
  openings:string[]=[];
  articles:{slug:string;previousRev:number|null}[]=[];
  collections:{collectionId:string;existed:boolean}[]=[];
  mindActorIds:string[]=[];
  memoryIds:string[]=[];
  sensoryIds:string[]=[];
  tier1Keys:{actorId:string;slotKey:string;previousRow:object|null}[]=[];
  tier3Keys:{actorId:string;itemId:string;previousRow:object|null}[]=[];
  sceneTurnSeqs:number[]=[];
}

// A publication holds both branch and world fences for this entire range.
// Earlier turns contain the individual kernel writes and their CoW preimages.
export async function capturePublication(tx:TransactionSql,c:Cut,base:number,ingestion:IngestionSlice) {
  const entities=new Map<string,Revision>(),components=new Map<string,BlueprintDelta>(),horizons:StoryHorizon[]=[];
  let cursor=base;
  while (cursor<c.seq-1) {
    const page=await tx`SELECT turn_seq,before_slice FROM rpe_v5.rpe_kernel_receipt
      WHERE world_id=${c.worldId} AND branch_id=${c.branchId} AND turn_seq>${cursor} AND turn_seq<${c.seq}
      ORDER BY turn_seq LIMIT 32`;
    if (!page.length) IntakeError.stale();
    for (const row of page) {
      const before:Delta=row.before_slice;
      for (const rev of before.revisions ?? []) {
        if (!entities.has(rev.entity.entityId)) entities.set(rev.entity.entityId,rev);
      }
      if (before.story) horizons.push(before.story);
      for (const effect of before.blueprints ?? []) {
        const k=JSON.stringify([effect.kind,effect.key]);
        if (!components.has(k)) components.set(k,effect);
      }
      cursor=Number(row.turn_seq);
    }
  }
  await tx`UPDATE rpe_v5.rpe_kernel_receipt SET take_id=${ingestion.jobId} WHERE world_id=${c.worldId}
    AND branch_id=${c.branchId} AND turn_seq>${base} AND turn_seq<=${c.seq} AND take_id<>${ingestion.jobId}`;
  return {revisions:[...entities.values()],blueprints:[...components.values()],horizons,ingestion};
}

async function retract(tx:TransactionSql,c:Cut,b:IngestionSlice,turn:number) {
  const {worldId:w,branchId:id}=c;
  await tx`DELETE FROM rpe_v5.rpe_world_opening WHERE world_id=${w} AND opening_id=ANY(${b.openings}::text[])`;
  const slugs=b.articles.map(a=>a.slug);
  await tx`DELETE FROM rpe_v5.rpe_wiki_backlink WHERE world_id=${w} AND branch_id=${id}
    AND from_slug=ANY(${slugs}::text[])`;
  await tx`DELETE FROM rpe_v5.rpe_search_chunk WHERE world_id=${w} AND branch_id=${id}
    AND turn_seq=${turn} AND source_kind='wiki' AND source_id=ANY(${slugs}::text[])`;
  await tx`DELETE FROM rpe_v5.rpe_secret_twin_hash WHERE world_id=${w} AND branch_id=${id}
    AND source_ref=ANY(${slugs.map(s=>"wiki:"+s)}::text[])`;
  await tx`DELETE FROM rpe_v5.rpe_wiki_article WHERE world_id=${w} AND branch_id=${id}
    AND turn_seq=${turn} AND slug=ANY(${slugs}::text[])`;
  // Publication creates articles only. A previous local row is a tombstone.
  const prior=b.articles.filter(a=>a.previousRev!=null);
  if (prior.length) await tx`INSERT INTO rpe_v5.rpe_wiki_article
    SELECT (jsonb_populate_record(null::rpe_v5.rpe_wiki_article,before_slice->'previousRow')).*
    FROM rpe_v5.rpe_kernel_receipt WHERE world_id=${w} AND branch_id=${id} AND turn_seq=${turn}
      AND op_kind='wiki.article' AND after_slice->>'slug'=ANY(${prior.map(a=>a.slug)}::text[]) LIMIT ${prior.length}`;
  await tx`DELETE FROM rpe_v5.rpe_wiki_collection WHERE world_id=${w} AND branch_id=${id}
    AND collection_id=ANY(${b.collections.filter(o=>!o.existed).map(o=>o.collectionId)}::text[])`;
  await tx`DELETE FROM rpe_v5.rpe_cast_tier2_memory WHERE world_id=${w} AND branch_id=${id}
    AND memory_id=ANY(${b.memoryIds}::uuid[])`;
  await tx`DELETE FROM rpe_v5.rpe_cast_sensory_inbox WHERE branch_id=${id} AND sensory_id=ANY(${b.sensoryIds}::uuid[])`;
  await tx`DELETE FROM rpe_v5.rpe_cast_tier1_slot s USING jsonb_to_recordset(${json(tx,b.tier1Keys)})
    k("actorId" text,"slotKey" text) WHERE s.branch_id=${id} AND s.actor_id=k."actorId" AND s.slot_id=k."slotKey"`;
  await tx`DELETE FROM rpe_v5.rpe_cast_tier3_self WHERE branch_id=${id}
    AND actor_id=ANY(${b.tier3Keys.map(k=>k.actorId)}::text[])`;
  const slots=b.tier1Keys.map(k=>k.previousRow).filter(Boolean),selves=b.tier3Keys.map(k=>k.previousRow).filter(Boolean);
  if (slots.length) await tx`INSERT INTO rpe_v5.rpe_cast_tier1_slot SELECT * FROM
    jsonb_populate_recordset(null::rpe_v5.rpe_cast_tier1_slot,${json(tx,slots)}) LIMIT ${slots.length}`;
  if (selves.length) await tx`INSERT INTO rpe_v5.rpe_cast_tier3_self SELECT * FROM
    jsonb_populate_recordset(null::rpe_v5.rpe_cast_tier3_self,${json(tx,selves)}) LIMIT ${selves.length}`;
  await tx`DELETE FROM rpe_v5.rpe_protected_unknown u USING rpe_v5.rpe_ingestion_candidate r
    WHERE u.world_id=${w} AND u.branch_id=${id} AND u.lock_id=r.candidate_id AND u.locked_by='ingestion'
      AND r.job_id=${b.jobId} AND r.kind='unknown'`;
}

export async function undoIngestionCommit(sql:Sql,worldId:string,jobId:string,principal:AuthPrincipal,
  signal:AbortSignal,expectedHeadSeq?:number) {
  return await sql.begin(async tx=>{
    const draft=new Draft(worldId,jobId);
    const initial=await draft.get(tx);
    const key={worldId,branchId:initial.branch_id,realityId:initial.reality_id};
    requireOwner({...key,principal});
    await lockBranch(tx,key);
    const j=await draft.get(tx,true);
    if (j.status!=="committed" || j.preflight.epoch || !j.scorecard?.commitReceiptId) IntakeError.stale();
    const {headSeq,commitReceiptId}=j.scorecard;
    if (expectedHeadSeq!=null && headSeq!==expectedHeadSeq) IntakeError.stale();
    const undo=await mutate(tx,{...key,actorSeat:"owner",expectedHeadSeq:headSeq,signal},"undo",async (sub,c)=>{
      const [r]=await sub`SELECT before_slice,after_slice,target_entity_ids FROM rpe_v5.rpe_kernel_receipt
        WHERE world_id=${worldId} AND branch_id=${key.branchId} AND receipt_id=${commitReceiptId}
          AND op_kind='ingestion.commit' AND turn_seq=${headSeq} AND take_id=${jobId}
          AND superseded_by_receipt_id IS NULL LIMIT 1 FOR UPDATE`;
      if (r?.before_slice?.ingestion?.jobId!==jobId || c.disposition!=="live") IntakeError.stale();
      const {ingestion,revisions,blueprints,horizons}=r.before_slice;
      await retract(sub,c,ingestion,headSeq);
      return {before:r.after_slice,after:{revisions,blueprints,horizons},supersedes:commitReceiptId,
        targetEntityIds:r.target_entity_ids};
    });
    await tx`UPDATE rpe_v5.rpe_kernel_receipt SET superseded_by_receipt_id=${undo.receiptId}
      WHERE world_id=${worldId} AND branch_id=${key.branchId} AND turn_seq>${j.base_seq} AND turn_seq<=${headSeq}
        AND take_id=${jobId} AND superseded_by_receipt_id IS NULL`;
    await tx`UPDATE rpe_v5.rpe_world SET canon_rev=canon_rev+1,updated_at=${Date.now()} WHERE world_id=${worldId}`;
    await tx`UPDATE rpe_v5.rpe_ingestion_job SET status='review',base_seq=${undo.headSeq},scorecard=NULL,
      generation=generation+1,updated_at=${Date.now()} WHERE job_id=${jobId}`;
    signal.throwIfAborted();
    return {jobId,status:"review",commitReceiptId,...undo};
  });
}
