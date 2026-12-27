// CORE §15.4. Keep the grammar at the kernel boundary. Only Keeper publishes
// a committed artifact to a mounted Blueprint, never a speculative preview.
import type { TransactionSql } from "postgres";
import type { DiegeticArtifact } from "../../kernel/prose";
import { blueprintRows } from "../../kernel/cow/projections";
import { effective, json, readCut, type Cut } from "../../kernel/cow/read";
import { deriveDeterministicSeed } from "../../kernel/sovereignty/prng";
import { mountsAt, persistDeltas, type BlueprintMount } from "../sdk/store";
import { RecordSession } from "../sdk/records";
import { packV54 } from "../sdk/declarations";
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
type Origin={sourceReceiptId:string;worldId:string;branchId:string;realityId:string;turnSeq:number;takeId:string;pathEpoch:number;beatIndex:number;clockMs:number};
// A pack with an advisory handler owns delivery. For a table-only pack,
// never borrow the sender's thread for a different witness's inbox.
async function deliverCopies(tx:TransactionSql,cut:Cut,mount:BlueprintMount,origin:Origin,a:DiegeticArtifact,body:string,
  tableId:string,threadTableId?:string) {
  const {blueprintId,bundle}=mount;
  const messages=bundle?.tables?.find(t=>t.tableId===tableId);
  const {senderEntityId,channelId,medium,visibleToEntityIds}=a.participants;
  if (!bundle || !messages || !senderEntityId || !visibleToEntityIds.length) return;
  const [sender]=await tx`select 1 from (${effective(tx,cut,false,senderEntityId)}) e where not deleted limit 1`;
  if (!sender) return;
  const hasThreads=threadTableId && bundle.tables?.some(t=>t.tableId===threadTableId);
  const needsThread=messages.refs?.some(r=>r.field==="threadId" && r.targetTableId===threadTableId);
  const {worldId,branchId,realityId,takeId,beatIndex,clockMs}=origin;
  let receiptId:string|undefined;
  for (let i=0;i<visibleToEntityIds.length;i+=40) {
    const ids=visibleToEntityIds.slice(i,i+40);
    const records=new RecordSession(tx,cut,[mount]);
    const threads=hasThreads ? await tx`select owner_entity_id,record_id,data_jsonb from (
        select t.*,count(*) over (partition by owner_entity_id) as choices
        from (${blueprintRows(tx,cut,"record",{blueprintId,componentId:threadTableId})}) t
        where owner_entity_id=any(${ids}::text[]) and
          (record_id=${channelId ?? null} or (${!channelId} and data_jsonb->>'medium'=${medium}
            and data_jsonb->>'title'=${a.title} and data_jsonb->'participantEntityIds' ? ${senderEntityId}))
      ) candidates where choices=1 limit ${ids.length}` : [];
    for (const ownerEntityId of ids) {
      const thread=threads.find(t=>t.owner_entity_id===ownerEntityId);
      if (!thread && needsThread) continue;
      const threadId=thread?.record_id ?? JSON.stringify([channelId ?? a.artifactId,ownerEntityId]);
      const messageId=JSON.stringify([a.artifactId,ownerEntityId]),outgoing=ownerEntityId===senderEntityId;
      const key={blueprintId,tableId,recordId:messageId};
      if (await records.get(key)) continue;
      await records.put(key,{messageId,threadId,ownerEntityId,senderEntityId,visibleToEntityIds:[ownerEntityId],
        threadTitle:thread?.data_jsonb.title ?? a.title,body,clockMs,sourceArtifactId:a.artifactId,messageIndex:0,
        status:outgoing ? "sent" : "delivered",inboxState:outgoing ? "outgoing" : "unread"});
      if (thread && threadTableId) await records.put({blueprintId,tableId:threadTableId,recordId:threadId},{...thread.data_jsonb,
        unreadCount:thread.data_jsonb.unreadCount+(outgoing ? 0 : 1),
        lastMessageClockMs:Math.max(thread.data_jsonb.lastMessageClockMs,clockMs)});
    }
    if (!records.edits.size) continue;
    const result=await persistDeltas(tx,cut,{worldId,branchId,realityId,takeId,beatIndex,actorSeat:"Keeper"},
      bundle,"blueprint.record",[...records.edits.values()]);
    receiptId=result.receiptId;
    cut={...cut,seq:result.headSeq,headSeq:result.headSeq,asOfStateSeq:result.headSeq};
  }
  return receiptId;
}

export async function syncArtifact(tx:TransactionSql,origin:Origin,a:DiegeticArtifact) {
  const cut=await readCut(tx,origin);
  const deliveries=[];
  for (const m of await mountsAt(tx,cut)) {
    if (!m.enabled || !m.bundle || m.granularity==="off") continue;
    const bindings=packV54(m.bundle).artifactArchetypeBindings?.filter(b=>b.archetypes.includes(a.archetype));
    if (!bindings?.length) continue;
    const advisory=bindings.some(b=>b.deliveryMode==="advisory_hook");
    const fallback=bindings.find(b=>b.deliveryMode==="message_copy_fallback");
    const current:Cut=deliveries.length ? await readCut(tx,origin) : cut;
    deliveries.push(await publish(tx,current,m,origin,a,advisory,fallback));
  }
  return deliveries.length>1 ? {deliveries} : deliveries[0];
}

async function publish(tx:TransactionSql,c:Cut,mount:BlueprintMount,origin:Origin,a:DiegeticArtifact,advisory:boolean,
  fallback?:{fallbackTableId?:string;threadTableId?:string}) {
  const {worldId,branchId,realityId,turnSeq,takeId,pathEpoch,beatIndex,clockMs}=origin;
  const {blueprintId}=mount;
  if (!mount.bundle) throw new Error("Missing artifact bundle");
  const b=mount.bundle,p=a.participants,transcript=artifactTranscript(a);
  const levels={off:0,narrative:1,detailed:2,simulation:3};
  const handlers=b.hooks.filter(h=>advisory && h.event==="onEvent" && h.hookClass==="advisory" &&
    (!h.eventFilter || h.eventFilter==="artifact.extracted" || h.eventFilter==="onEvent"));
  if (!handlers.length && !fallback?.fallbackTableId) throw new Error("Missing artifact delivery handler or table");
  const receiptId=fallback?.fallbackTableId && !handlers.length ?
    await deliverCopies(tx,c,mount,origin,a,transcript,fallback.fallbackTableId,fallback.threadTableId) : undefined;
  // A receipt is evidence, never a second financial posting. Store the
  // advisory and wake only declared post-commit handlers for its owning pack.
  const event={type:"artifact.extracted",phase:"onEvent",data:{sourceArtifactId:a.artifactId,
    archetype:a.archetype,artifactKind:a.artifactKind,title:a.title,participants:p,transcript,payload:a.payload,
    clockMs,turnSeq,beatIndex,receiptId:receiptId ?? origin.sourceReceiptId}};
  const [logged]=await tx`insert into rpe_v5.rpe_system_firing_log
    (rule_id,world_id,branch_id,turn_seq,trigger_facts,outcome,created_at)
    values(${blueprintId+".artifact"},${worldId},${branchId},${turnSeq},${json(tx,{event,takeId,beatIndex})},
      'artifact.advisory',${Date.now()}) returning firing_id`;
  for (const hook of handlers) {
    if (mount.pausedHooks.includes(hook.hookId) || levels[mount.granularity]<levels[hook.minGranularity]) continue;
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
