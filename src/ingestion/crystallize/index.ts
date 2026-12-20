// CORE §§5.1, 10.1, CR2.4. Only the addressed SQL edge can enter an
// actor's dossier. In particular a rumor projects no scene text or roster.
import type { IngestionSlice } from "../trays/undo";
import { batch, type ModelExtractor } from "../model";
import type { TransactionSql } from "postgres";
import { kernelValidators } from "../../kernel/types";
import { json, type Database } from "../../kernel/cow/read";
import { listTier1Slots, recordTier2Memory, selfRow, upsertTier1Slot, upsertTier3Self } from "../../minds/tiers";
import { IntakeError, type Evidence, type Keystone, type Mind } from "../stage1/model";

const literal=(s:string)=>s.trim() && !/\{\{|<\/?font\b/i.test(s);
function validate(mind:Mind,actorId:string,rows:Evidence[]) {
  if (mind.actorId!==actorId || mind.tier1.length>12 || mind.tier2.length>20 || rows.length && !mind.tier2.length ||
      Object.entries(mind.tier3.standingGraph).some(([id,v])=>id!==v.targetEntityId) ||
      !kernelValidators.tier3GeologicalSelf.check({...mind.tier3,actorId,pendingGrowthProposals:[]}))
    IntakeError.invalid("Check the character’s identity and memory tiers.");
  for (const s of mind.tier1) {
    if (!literal(s.text) || !kernelValidators.tier1WorkingSlot.check({...s,updatedAtTurnSeq:0}))
      IntakeError.invalid("Check the working memory.");
  }
  for (const m of mind.tier2) {
    const evidence=rows.find(e=>e.sceneId===m.sceneId && e.mode===m.provenance.epistemicChain.mode &&
      (e.mode==="firsthand" || e.sourceActorId===m.provenance.epistemicChain.sourceSeatId));
    if (!evidence || m.provenance.epistemicChain.hops!==evidence.hops || m.worldClockMs!==evidence.clockMs ||
      m.provenance.sourceReceiptIds.length!==1 || m.provenance.sourceReceiptIds[0]!==m.sceneId ||
      !literal(m.subjectiveText) || !["scar","oath","secret"].includes(m.retention) ||
      !(m.emotionalCharge>=0 && m.emotionalCharge<=1) || !kernelValidators.cognitiveProvenance.check(m.provenance))
      IntakeError.invalid("A memory needs a witnessed event or a report addressed to this character.");
  }
  return mind;
}

function crystallize(actorId:string,name:string,rows:Evidence[],relive?:string):Mind {
  const tier2=rows.map((e):Keystone=>{
    const {sceneId,mode,hops,sourceActorId}=e;
    const oath=/\b(vow|swore|oath|promise|promised)\b/i.test(e.text);
    const retention=oath ? "oath":mode==="rumor" || /\b(hid|secret|silence)\b/i.test(e.text) ? "secret":"scar";
    const text=e.spin ? e.text+" — "+e.spin:e.text;
    const deep=sceneId===relive;
    return {sceneId,worldClockMs:e.clockMs,subjectiveText:text,retention,emotionalCharge:deep ? 1:oath ? 0.9:0.75,
      provenance:{sourceReceiptIds:[sceneId],agendaLens:text.slice(0,240),
        epistemicChain:{mode,hops,...(sourceActorId && {sourceSeatId:sourceActorId})},
        fidelityState:deep ? "vivid":"settled",confidence:mode==="rumor" ? "suspects":"certain"}};
  });
  const memories=(tag:string)=>tier2.filter(m=>m.retention===tag).map(m=>m.subjectiveText.slice(0,300));
  const tier1:Mind["tier1"]=tier2.slice(-12).map((m,i)=>({slotId:"present-"+i,
    kind:m.retention==="oath" ? "active_plan":m.retention==="secret" ? "unspoken_subtext":"scene_read",
    text:m.subjectiveText.slice(0,512)}));
  const hinge=tier2.find(m=>m.sceneId===relive);
  if (hinge) tier1.splice(0,1,{slotId:"present-0",kind:"active_want",text:hinge.subjectiveText.slice(0,512)});
  return {actorId,tier1,tier2,tier3:{voiceFingerprint:tier1.at(-1)?.text ?? name,coreConvictions:memories("oath"),
    scarsAndTraumas:memories("scar"),instinctiveReflexes:memories("secret"),originLensIds:[],standingGraph:{}}};
}

export interface SceneChange { sceneId:string; text?:string }
export class Minds {
  constructor(readonly jobId:string) {}
  async slice(sql:Database,actorId:string,sceneId?:string,edit?:SceneChange):Promise<Evidence[]> {
    // Filter in SQL, before projection. Never fetch the underlying payload as
    // a fallback for an empty report, including on deep inspection.
    const rows=await sql<Evidence[]>`SELECT e.scene_id AS "sceneId",left(CASE WHEN e.mode='firsthand' AND e.scene_id=${edit?.sceneId ?? null}
        THEN ${edit?.text ?? null} ELSE e.message END,1200) AS text,
      left(e.spin,240) AS spin,e.mode,e.source_actor_id AS "sourceActorId",e.hops,
      (c.payload->>'clockMs')::float8 AS "clockMs",
      jsonb_build_object('sourceId',c.citation->>'sourceId','chapterOrMsg',e.ordinal::text,
        'byteRange',c.citation->'byteRange') AS citation
      FROM rpe_v5.rpe_ingestion_edge e JOIN rpe_v5.rpe_ingestion_candidate c
        ON c.job_id=e.job_id AND c.candidate_id=e.scene_id
      WHERE e.job_id=${this.jobId} AND e.actor_id=${actorId} AND c.decision NOT IN ('reject','keep_as_layer3_testimony')
        AND ((e.mode='firsthand' AND e.hops=0) OR (e.mode='rumor' AND e.hops>0 AND e.source_actor_id<>''))
        ${sceneId ? sql`AND e.scene_id=${sceneId}`:sql``}
        ${edit && !edit.text ? sql`AND e.scene_id<>${edit.sceneId}`:sql``}
      ORDER BY e.ordinal DESC,e.mode,e.source_actor_id LIMIT 20`;
    return [...rows].reverse();
  }
  async batch(sql:Database,actors:{actor_id:string;name:string}[],signal:AbortSignal,model?:ModelExtractor,
    reliveSceneId?:string,requestId?:string,edit?:SceneChange) {
    return batch(actors,signal,async ({actor_id:actorId,name},s)=>{
      const evidence=await this.slice(sql,actorId,reliveSceneId,edit);
      if (reliveSceneId && !evidence.length) throw new IntakeError("membrane_forbidden","This scene was outside their experience.");
      const action=edit ? "refresh:"+edit.sceneId+":"+new Bun.CryptoHasher("sha256").update(JSON.stringify(evidence)).digest("hex"):
        reliveSceneId ?? "life";
      const id=requestId ?? this.jobId+":actor:"+actorId+":"+action;
      const mind=model ? await model.crystallize(actorId,evidence,reliveSceneId,id,s) :
        crystallize(actorId,name,evidence,reliveSceneId);
      return validate(mind,actorId,evidence);
    });
  }

  static async persist(tx:TransactionSql,key:{worldId:string;branchId:string},turnSeq:number,m:Mind,
    receipts:Map<string,string>,slice?:IngestionSlice) {
    const actorId=m.actorId, scope={...key,actorId,callerRole:"Keeper" as const};
    const old=await selfRow(tx,scope), prior=old?.payloadJsonb;
    const self=prior ? {...prior,coreConvictions:[...new Set([...prior.coreConvictions,...m.tier3.coreConvictions])],
      scarsAndTraumas:[...new Set([...prior.scarsAndTraumas,...m.tier3.scarsAndTraumas])],
      instinctiveReflexes:[...new Set([...prior.instinctiveReflexes,...m.tier3.instinctiveReflexes])]} : m.tier3;
    if (slice) {
      const [row]=await tx`SELECT to_jsonb(t) AS previous FROM rpe_v5.rpe_cast_tier3_self t
        WHERE branch_id=${key.branchId} AND actor_id=${actorId} LIMIT 1 FOR UPDATE`;
      slice.mindActorIds.push(actorId);
      slice.tier3Keys.push({actorId,itemId:actorId,previousRow:row?.previous ?? null});
    }
    await upsertTier3Self(tx,{...scope,turnSeq,self});
    const used=await listTier1Slots(tx,scope);
    const free=Array.from({length:12},(_,n)=>n+1).filter(n=>!used.some(s=>s.slotIndex===n));
    for (const slot of m.tier1.slice(-free.length || m.tier1.length)) {
      const slotIndex=free.shift()!,slotId="intake-"+turnSeq+"-"+slotIndex;
      // Only a free index is eligible. Occupied slots stay untouched.
      slice?.tier1Keys.push({actorId,slotKey:slotId,previousRow:null});
      await upsertTier1Slot(tx,{...scope,...slot,slotIndex,slotId,updatedAtTurnSeq:turnSeq});
    }
    for (const memory of m.tier2) {
      const receiptId=receipts.get(memory.sceneId) ?? IntakeError.invalid("Approve the cited scene before importing this mind.");
      const provenance={...memory.provenance,sourceReceiptIds:[receiptId]};
      const [sensory]=await tx`INSERT INTO rpe_v5.rpe_cast_sensory_inbox
        (sensory_id,branch_id,reality_id,actor_id,turn_seq,beat_index,source_receipt_id,clarity,perceived_text,encoding_state)
        SELECT gen_random_uuid(),branch_id,reality_id,${actorId},${turnSeq},beat_index,receipt_id,'clear',${memory.subjectiveText},'consolidated'
        FROM rpe_v5.rpe_kernel_receipt WHERE receipt_id=${receiptId} AND branch_id=${key.branchId} LIMIT 1 RETURNING sensory_id`;
      if (!sensory) IntakeError.stale();
      slice?.sensoryIds.push(sensory.sensory_id);
      const stored=await recordTier2Memory(tx,{...scope,...memory,provenance,turnSeq,entityRefs:[actorId]});
      slice?.memoryIds.push(stored.memoryId);
    }
  }

  static async testimony(tx:TransactionSql,key:{worldId:string;branchId:string;realityId:string},actorId:string,
    turnSeq:number,clock:number,text:string,citation:unknown,id:string) {
    if (!literal(text)) IntakeError.invalid("Testimony needs literal text.");
    // The anchor deliberately contains only the citation. The text lives in
    // the target's Layer 3, never in a public summary or a Canon article.
    const [anchor]=await tx`INSERT INTO rpe_v5.rpe_kernel_receipt
      (receipt_id,world_id,branch_id,reality_id,turn_seq,take_id,world_clock_ms,actor_seat,op_kind,
       before_slice,after_slice,worded_summary,sovereignty_snapshot,created_at)
      SELECT gen_random_uuid(),world_id,branch_id,${key.realityId},${turnSeq},${id},${clock},${actorId},
        'ingestion.testimony',${json(tx,{jobId:id,actorId})},${json(tx,{citation,targetActorId:actorId})},'ingestion.testimony',sovereignty_profile,${Date.now()}
      FROM rpe_v5.rpe_branch WHERE world_id=${key.worldId} AND branch_id=${key.branchId} LIMIT 1 RETURNING receipt_id`;
    return await recordTier2Memory(tx,{...key,actorId,turnSeq,callerSeatId:actorId,worldClockMs:clock,subjectiveText:text,
      emotionalCharge:0.9,retention:"secret",entityRefs:[actorId],provenance:{syntheticOrigin:"ingested_testimony",
        agendaLens:text.slice(0,240),epistemicChain:{mode:"inferred",hops:0},fidelityState:"settled",
        confidence:"rationalizing",sourceReceiptIds:[anchor.receipt_id]}});
  }
}
