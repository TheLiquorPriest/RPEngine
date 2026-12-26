// CORE §15.4. Keep the grammar at the kernel boundary. Only Keeper publishes
// a committed artifact to a mounted Blueprint, never a speculative preview.
import type { TransactionSql } from "postgres";
import type { DiegeticArtifact } from "../../kernel/prose";
import { json, readCut } from "../../kernel/cow/read";
import { deriveDeterministicSeed } from "../../kernel/sovereignty/prng";
import { mountsAt, persistDeltas } from "../sdk/store";
import { RecordSession } from "../sdk/records";
import { advisoryChannel } from "../sdk/cascade";
export { ARTIFACT_ARCHETYPES, extractProseArtifactsAndSpeakers, type ArtifactSpec, type DiegeticArtifact } from "../../kernel/prose";

export function artifactTranscript(a:DiegeticArtifact) {
  const text:string[]=[a.title];
  function visit(v:unknown) {
    if (v && typeof v==="object") {
      for (const [key,value] of Object.entries(v)) if (!/Ids?$|^visibleTo|^(?:css|style|html)$/i.test(key)) visit(value);
    } else if (typeof v==="string" || typeof v==="number") text.push(String(v));
  }
  visit(a.payload);
  return text.join("\n");
}
type Origin={worldId:string;branchId:string;realityId:string;turnSeq:number;takeId:string;pathEpoch:number;beatIndex:number;clockMs:number};
export async function syncArtifact(tx:TransactionSql,origin:Origin,a:DiegeticArtifact) {
  const messaging=["MessageThread","TransmissionLog","BroadcastClip"].includes(a.archetype);
  const blueprintId=messaging ? "comms-media" : a.archetype==="ReceiptLedger" ? "economy-core" : undefined;
  if (!blueprintId) return;
  const {worldId,branchId,realityId,turnSeq,takeId,pathEpoch,beatIndex,clockMs}=origin;
  const c=await readCut(tx,{worldId,branchId,realityId});
  const mounts=await mountsAt(tx,c,blueprintId);
  const b=mounts.find(m=>m.enabled && m.granularity!=="off")?.bundle;
  if (!b) return;
  const p=a.participants;
  const record={blueprintId,tableId:"message_record",recordId:a.artifactId};
  let receiptId:string|undefined;
  if (messaging && b.tables?.some(t=>t.tableId===record.tableId)) {
    const records=new RecordSession(tx,c,mounts);
    if (!await records.get(record)) {
      const audience=new Set(p.visibleToEntityIds);
      await records.put(record,{messageId:a.artifactId,channelId:p.channelId ?? a.artifactId,
        ...(p.senderEntityId && audience.has(p.senderEntityId) && {senderEntityId:p.senderEntityId}),
        recipientEntityIds:p.recipientEntityIds.filter(id=>audience.has(id)),
        medium:p.medium,title:a.title,bodyText:artifactTranscript(a),sentAt:clockMs,sourceArtifactId:a.artifactId});
      const result=await persistDeltas(tx,c,{worldId,branchId,realityId,takeId,beatIndex,actorSeat:"Keeper"},
        b,"blueprint.record",[...records.edits.values()]);
      receiptId=result.receiptId;
    }
  }
  // A receipt is evidence, never a second financial posting. Store the
  // advisory and wake only declared post-commit handlers for its owning pack.
  const event={type:"artifact.extracted",phase:"onEvent",data:{sourceArtifactId:a.artifactId,
    archetype:a.archetype,artifactKind:a.artifactKind,receiptId}};
  const [logged]=await tx`insert into rpe_v5.rpe_system_firing_log
    (rule_id,world_id,branch_id,turn_seq,trigger_facts,outcome,created_at)
    values(${blueprintId+".artifact"},${worldId},${branchId},${turnSeq},${json(tx,{event,takeId,beatIndex})},
      'artifact.advisory',${Date.now()}) returning firing_id`;
  for (const hook of b.hooks) {
    if (hook.event!=="onEvent" || hook.hookClass!=="advisory" || hook.eventFilter!==event.type ||
      mounts[0].pausedHooks.includes(hook.hookId)) continue;
    const item={blueprintId,hookId:hook.hookId,semver:b.semver,args:{},event,ancestors:[]};
    const facts={item,order:0,actorSeat:"Keeper",takeId,pathEpoch,beatIndex,literaryTurnSeq:turnSeq,
      entityIds:p.visibleToEntityIds,realityId,clockMs,seed:String(deriveDeterministicSeed(branchId,c.seq,a.artifactId))};
    await tx`with queued as (insert into rpe_v5.rpe_system_firing_log
      (rule_id,world_id,branch_id,turn_seq,trigger_facts,outcome,created_at)
      values('blueprint.hook.queued',${worldId},${branchId},${turnSeq},${json(tx,facts)},'blueprint.hook.queued',${Date.now()})
      returning firing_id) select pg_notify(${advisoryChannel},firing_id::text) from queued limit 1`;
  }
  return {blueprintId,receiptId,firingId:logged.firing_id};
}
