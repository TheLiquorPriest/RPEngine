// CORE §§5.1, 10.1, CR2.4. Only the addressed SQL edge can enter an
// actor's dossier. In particular a rumor projects no scene text or roster.
import type { IngestionSlice } from "../trays/undo";
import { batch, type ModelExtractor } from "../model";
import type { TransactionSql } from "postgres";
import { kernelValidators } from "../../kernel/types";
import { json, type Database } from "../../kernel/cow/read";
import { positions, recordCastEpisode, storedSeat, upsertCastBelief, upsertSeatConfig } from "../../minds/tiers";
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
    const old=await storedSeat(tx,scope), prior=old?.geologicalSelf;
    const standingGraph={ ...prior?.standingGraph };
    for (const [id,standing] of Object.entries(m.tier3.standingGraph)) {
      const { updatedAtTurnSeq, ...facts }=standing;
      standingGraph[id]={...facts,updatedAtStateSeq:turnSeq};
    }
    const geologicalSelf={...m.tier3,...prior,standingGraph,
      coreConvictions:[...new Set([...prior?.coreConvictions ?? [],...m.tier3.coreConvictions])],
      scarsAndTraumas:[...new Set([...prior?.scarsAndTraumas ?? [],...m.tier3.scarsAndTraumas])],
      instinctiveReflexes:[...new Set([...prior?.instinctiveReflexes ?? [],...m.tier3.instinctiveReflexes])]};
    slice?.mindActorIds.push(actorId);
    const workingSlots=positions(old?.workingSlots ?? []);
    const free=Array.from({length:12},(_,n)=>n+1).filter(n=>!workingSlots.some(s=>s.slotIndex===n));
    for (const slot of m.tier1.slice(-free.length || m.tier1.length)) {
      const slotIndex=free.shift()!,slotId="intake-"+turnSeq+"-"+slotIndex;
      workingSlots.push({...slot,slotIndex,slotId,updatedAtTurnSeq:turnSeq});
    }
    await upsertSeatConfig(tx,{ ...scope,geologicalSelf,workingSlots,crystallizedAtStateSeq:turnSeq,literaryTurnSeq:null });
    for (const [id,standing] of Object.entries(m.tier3.standingGraph)) {
      await upsertCastBelief(tx,{...scope,subjectKind:"person",subjectId:id,claimFacet:"standing",claimMd:standing.summary,
        stance:"suspects",epistemicMode:"inferred",literaryTurnSeq:null});
    }
    for (const memory of m.tier2) {
      const receiptId=receipts.get(memory.sceneId) ?? IntakeError.invalid("Approve the cited scene before importing this mind.");
      const [sensory]=await tx`INSERT INTO rpe_v5.rpe_cast_sensory_inbox
        (sensory_id,world_id,branch_id,reality_id,actor_id,state_seq,literary_turn_seq,beat_index,source_receipt_id,clarity,perceived_text,encoding_state)
        SELECT gen_random_uuid(),world_id,branch_id,reality_id,${actorId},${turnSeq},literary_turn_seq,beat_index,receipt_id,'clear',${memory.subjectiveText},'consolidated'
        FROM rpe_v5.rpe_kernel_receipt WHERE receipt_id=${receiptId} AND world_id=${key.worldId} AND branch_id=${key.branchId} LIMIT 1 RETURNING sensory_id,literary_turn_seq,reality_id`;
      if (!sensory) IntakeError.stale();
      slice?.sensoryIds.push(sensory.sensory_id);
      const {hops,sourceSeatId}=memory.provenance.epistemicChain;
      const stored=await recordCastEpisode(tx,{...scope,realityId:sensory.reality_id,mode:hops>=2?"rumor":hops?"told_by":"ingested",
        literaryTurnSeq:sensory.literary_turn_seq==null?null:Number(sensory.literary_turn_seq),worldClockMs:memory.worldClockMs,
        sourceReceiptIds:[receiptId],sourceActorId:sourceSeatId,rumorHops:hops,retention:memory.retention,entityRefs:[actorId],
        agendaLens:memory.provenance.agendaLens,emotionalCharge:memory.emotionalCharge,summaryMd:memory.subjectiveText,
        sensoryFidelity:memory.provenance.fidelityState==="warped"?"settled":memory.provenance.fidelityState});
      slice?.memoryIds.push(stored.episodeId);
    }
  }

  static async testimony(tx:TransactionSql,key:{worldId:string;branchId:string;realityId:string},actorId:string,
    turnSeq:number,clock:number,text:string,citation:unknown,id:string) {
    if (!literal(text)) IntakeError.invalid("Testimony needs literal text.");
    // The anchor deliberately contains only the citation. The text lives in
    // the target's Layer 3, never in a public summary or a Canon article.
    const [anchor]=await tx`INSERT INTO rpe_v5.rpe_kernel_receipt
      (receipt_id,world_id,branch_id,reality_id,state_seq,take_id,world_clock_ms,actor_seat,op_kind,
       before_slice,after_slice,worded_summary,sovereignty_snapshot,created_at)
      SELECT gen_random_uuid(),world_id,branch_id,${key.realityId},${turnSeq},${id},${clock},${actorId},
        'ingestion.testimony',${json(tx,{jobId:id,actorId})},${json(tx,{citation,targetActorId:actorId})},'ingestion.testimony',sovereignty_profile,${Date.now()}
      FROM rpe_v5.rpe_branch WHERE world_id=${key.worldId} AND branch_id=${key.branchId} LIMIT 1 RETURNING receipt_id`;
    const stored=await recordCastEpisode(tx,{...key,actorId,callerSeatId:actorId,mode:"ingested",worldClockMs:clock,
      summaryMd:text,emotionalCharge:0.9,retention:"secret",entityRefs:[actorId],agendaLens:text.slice(0,240),
      sensoryFidelity:"settled",sourceReceiptIds:[anchor.receipt_id],claims:[{
        subjectKind:"person",subjectId:actorId,claimFacet:"testimony:"+anchor.receipt_id,claimMd:text,
        stance:"rationalizing",epistemicMode:"testimony"}]});
    return { ...stored,memoryId:stored.episodeId };
  }
}
