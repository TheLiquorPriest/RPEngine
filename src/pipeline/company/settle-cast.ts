// CORE §16.5. Reconstruct the released perception from its frozen audience.
// A passive append is recoverable even if the room acknowledgement was lost.
import type { Sql } from "postgres";
import { parseFrontmatter,seatId,type SessionClient } from "rp-harness";
import { BACKGROUND_CONTEXT,withAbortSignal } from "@earendil-works/chord/context";
import { artifactTranscript } from "../../blueprints/artifacts";
import { auditCharacterMembrane,castText } from "../../guidance/world";
import { flightLog } from "../../kernel/log";
import { branch } from "../../kernel/cow/read";
import { sensoryDescription } from "../../minds/membrane";
import { lineage } from "../../minds/tiers/access";
import { projectProse } from "../prose";
import { json,lockBranch,problem,storedBeats,type EntryPoints,type StoredBeat,type TakeState,type Witness } from "../phase-a/store";
import { resolveSeat } from "../phase-a/standing";
import { pendingCharacter,retireProgress,type Target } from "../promises/settling-registry";
import { openManagedSessionClient } from "./session";
import { roster } from "./workflows";
import type { RphHostOptions } from "./orchestrator";

export type CastOptions=RphHostOptions & {guidance:(path:string)=>Promise<string>};
export function livedText(text:string) {
  return castText(text).split(/\r?\n/).filter(line=>!/\b(?:ensemble|company rationale|backstage)\b/i.test(line)).join("\n").trim();
}
export function renderLived(source:string,values:Record<string,string>) {
  const doc=parseFrontmatter(source);
  if (doc.disabled || !doc.body.trim()) throw problem("seat_fault",502);
  const frame=livedText(doc.body.replace(/\{\{#(\w+)\}\}([\s\S]*?)\{\{\/\1\}\}/g,(_,name,block)=>values[name]?block:"")
    .replace(/\{\{(\w+)\}\}/g,(_,key)=>livedText(values[key] ?? "")));
  const audit=auditCharacterMembrane(frame);
  if (!frame || audit.fourthWallHits.length || audit.foreignPersonaHits.length || audit.unexpandedMacros.length)
    throw problem("membrane_forbidden",403);
  return frame;
}
export async function entryHead(sql:Sql,sessionId:string,conversationId:number) {
  const [h]=await sql`SELECT coalesce((SELECT id FROM rph_entries WHERE session_id=c.session_id AND
    conversation_id=c.id ORDER BY id DESC LIMIT 1),(c.record::jsonb->'parent'->>'at')::bigint,0) AS id
    FROM rph_conversations c WHERE c.session_id=${sessionId} AND c.id=${conversationId} LIMIT 1`;
  if (!h) throw problem("target_changed",409);
  return Number(h.id);
}
type Point=EntryPoints[string];
type Observation=Witness & {actions?:{actorId:string;action:string}[];receipts?:string[]};
async function mark(sql:Sql,ref:Target,index:number,key:string,point:Point) {
  await sql.begin(async tx=>{
    await lockBranch(tx,ref);
    const saved=await tx`UPDATE rpe_v5.rpe_chronicle_beat b SET beat_actor_entry_points=
        jsonb_set(b.beat_actor_entry_points,ARRAY[${key}]::text[],${json(tx,point)})
      FROM rpe_v5.rpe_chronicle_turn t WHERE b.world_id=${ref.worldId} AND b.branch_id=${ref.branchId}
        AND b.turn_seq=${ref.turnSeq} AND b.take_id=${ref.takeId} AND b.beat_index=${index}
        AND (t.world_id,t.branch_id,t.turn_seq,t.active_take_id,t.path_epoch)=
          (b.world_id,b.branch_id,b.turn_seq,b.take_id,${ref.pathEpoch}) RETURNING b.beat_actor_entry_points`;
    if (!saved.length) throw problem("target_changed",409);
    await tx`UPDATE rpe_v5.rpe_chronicle_take SET beat_actor_entry_points=jsonb_set(beat_actor_entry_points,
        ARRAY[${String(index)}]::text[],${json(tx,saved[0].beat_actor_entry_points)})
      WHERE world_id=${ref.worldId} AND branch_id=${ref.branchId} AND turn_seq=${ref.turnSeq} AND take_id=${ref.takeId}`;
  });
}
async function takeIn(sql:Sql,client:SessionClient,session:string,ref:Target,index:number,key:string,
  conversationId:number,point:Point,text:string) {
  const roomId="perception/"+key.slice(10);
  if (!point.delivery) {
    const before=await entryHead(sql,session,conversationId);
    point.delivery={before,conversationId,roomId};
    if (!point.firstEntryId) Object.assign(point,{conversationId,previousEntryId:String(before),entryId:String(before)});
    await mark(sql,ref,index,key,point);
  }
  const delivery=point.delivery;
  if (delivery.conversationId!==conversationId) throw problem("target_changed",409);
  const find=async()=>{
    const [entry]=await sql`SELECT id FROM rph_entries WHERE session_id=${session} AND conversation_id=${conversationId}
      AND id>${delivery.before} AND record::jsonb#>>'{data,roomId}'=${roomId}
      AND record::jsonb#>>'{data,text}'=${text} AND record::jsonb#>>'{data,actorId}'='lead' ORDER BY id LIMIT 1`;
    return entry && Number(entry.id);
  };
  let id=await find();
  if (!id) {
    if (!(await client.listRoomsForActor({actorId:key})).some(r=>r.id===roomId))
      await client.createChannel({id:roomId,archetype:"private",members:["lead",seatId(key)]});
    const room=await client.openRoom(roomId);
    try {
      const current=room.getSnapshot().room;
      if (current.archetype!=="private" || current.members.length!==2 || !current.members.includes("lead") ||
        !current.members.some(id=>id===key || id===seatId(key))) throw problem("seat_forbidden",403);
      await room.postMessage({actorId:"lead",to:key,text,delivery:"passive"});
      id=await find();
      if (!id) throw problem("missing_turn_checkpoint",409);
    } finally {await room.close();}
  }
  delivery.entryId=id;
  point.needsSettlement=false;
  if (!point.firstEntryId) point.firstEntryId=point.entryId=String(id);
  await mark(sql,ref,index,key,point);
}

export async function settleBeatActors(sql:Sql,ref:Target,state:TakeState,options:CastOptions,signal?:AbortSignal) {
  const {worldId,branchId}=ref,{realityId}=state;
  retireProgress(sql,ref,ref.turnSeq,ref.takeId);
  const {rphSessionId:session}=await branch(sql,{worldId,branchId});
  const context=signal ? withAbortSignal(signal,BACKGROUND_CONTEXT) : BACKGROUND_CONTEXT;
  const client=await openManagedSessionClient(options.daemon,session,context,()=>({worldId,branchId}));
  const frames=new Map<string,string>();
  try {
    // Player moves precede the wake, possibly by several pages. Phase A
    // already delivered those moves to every dedicated seat that ran.
    const dedicatedInTurn=new Set<string>();
    let afterBeat=-1;
    for (;;) {
      signal?.throwIfAborted();
      const page=await sql<{beat_index:number;keys:string[]}[]>`SELECT beat_index,
        ARRAY(SELECT key FROM jsonb_each(beat_actor_entry_points) WHERE starts_with(key,'character:')
          AND value->>'portrayalMode'='dedicated_agent' AND value->>'entryId'<>'0') AS keys
        FROM rpe_v5.rpe_chronicle_beat
        WHERE world_id=${worldId} AND branch_id=${branchId} AND turn_seq=${ref.turnSeq}
          AND take_id=${ref.takeId} AND reality_id=${realityId} AND beat_index>${afterBeat}
        ORDER BY beat_index LIMIT 64`;
      for (const row of page) for (const key of row.keys) dedicatedInTurn.add(key.slice(10));
      if (page.length<64) break;
      afterBeat=page.at(-1)!.beat_index;
    }
    let cursor=-1,source:Promise<string>|undefined;
    for (;;) {
      const beats:StoredBeat[]=await sql`SELECT * FROM (${storedBeats(sql,ref,ref.turnSeq,ref.takeId)}) b
        WHERE beat_index>${cursor} AND take_id=${ref.takeId} AND reality_id=${realityId} ORDER BY beat_index LIMIT 24`;
      for (const b of beats) {
        signal?.throwIfAborted();
        cursor=b.beat_index;
        const witnesses=new Map<string,Observation>();
        let after="";
        for (;;) {
          const heard=await sql<Observation[]>`WITH ${lineage(sql,ref)} SELECT i.actor_id AS "actorId",
          i.perceived_text AS "perceivedText",i.clarity,r.after_slice->'actions' actions,
          ARRAY(SELECT extra.perceived_text FROM lineage s JOIN rpe_v5.rpe_cast_sensory_inbox extra
            ON extra.world_id=s.wid AND extra.branch_id=s.bid AND extra.state_seq<=s.cap
            JOIN rpe_v5.rpe_kernel_receipt effect ON effect.receipt_id=extra.source_receipt_id
            WHERE extra.reality_id=i.reality_id AND extra.literary_turn_seq=i.literary_turn_seq
              AND extra.actor_id=i.actor_id AND extra.beat_index=i.beat_index AND effect.take_id=${ref.takeId}
              AND (effect.op_kind='promise_delivery' OR effect.blueprint_id IS NOT NULL)
              AND extra.clarity IN ('clear','visual_only') AND effect.superseded_by_receipt_id IS NULL
            ORDER BY extra.state_seq,extra.sensory_id) receipts
          FROM lineage l JOIN rpe_v5.rpe_cast_sensory_inbox i ON i.world_id=l.wid AND i.branch_id=l.bid AND i.state_seq<=l.cap
          JOIN rpe_v5.rpe_kernel_receipt r ON r.receipt_id=i.source_receipt_id AND r.take_id=${ref.takeId}
          WHERE i.reality_id=${realityId} AND i.literary_turn_seq=${ref.turnSeq} AND i.beat_index=${cursor}
            AND i.source_receipt_id=ANY(${b.receipt_ids}::uuid[]) AND i.actor_id>${after}
            ORDER BY i.actor_id LIMIT 200`;
          for (const w of heard) witnesses.set(w.actorId,w);
          if (heard.length<200) break;
          after=heard.at(-1)!.actorId;
        }
        const ids=new Set([...witnesses.keys(),...Object.keys(b.beat_actor_entry_points).filter(k=>k.startsWith("character:")).map(k=>k.slice(10))]);
        if (!ids.size) continue;
        const people=await roster(sql,ref,[],[...ids],state.stateSeq);
        for (const actorId of ids) if (b.beat_actor_entry_points["character:"+actorId]?.needsSettlement &&
          !people.some(p=>p.entityId===actorId)) throw problem("seat_forbidden",403);
        const results=await Promise.allSettled(people.map(async p=>{
          if (p.human && (p.mode==="off" || String(p.mode)==="human_only")) return;
          const actorId=p.entityId,key="character:"+actorId,w=witnesses.get(actorId);
          if (b.part_name.startsWith("player-") && dedicatedInTurn.has(actorId)) return;
          const point:Point=b.beat_actor_entry_points[key] ?? {entryId:"0",activeCanonRevs:{}};
          if (point.portrayalMode==="dedicated_agent" && !point.needsSettlement && !point.delivery &&
            point.conversationId===client.getSnapshot().actors.find(a=>a.id===key)?.conversationId) return;
          const equitable=!p.human && ["principal","supporting"].includes(p.tier) && point.enactedBySelf && point.portrayalMode;
          if (equitable) pendingCharacter(sql,ref,realityId,actorId,p.canonicalName,cursor,equitable,b.place_id ?? undefined);
          const view=projectProse(b.prose_literal,b.speaker_spans,actorId,false,b.artifacts_jsonb,actorId);
          const ownActions=livedText([...view.speakerSpans.filter(s=>s.speakerEntityId===actorId)
            .map(s=>view.proseLiteral.slice(s.start,s.end)),...(w?.actions ?? []).filter(a=>a.actorId===actorId).map(a=>a.action)].join("\n"));
          const seen=w && b.membrane_acl.knownSeatIds.includes(actorId) ? view.proseLiteral :
            w && w.clarity!=="clear" ? sensoryDescription(w.perceivedText,w.clarity) : "";
          const witnessedEvents=livedText([seen,...w?.receipts ?? [],...view.artifacts.map(a=>artifactTranscript(a))].join("\n"));
          if (!witnessedEvents && !ownActions) {
            if (equitable) throw problem("membrane_forbidden",403);
            return;
          }
          const text=equitable ? renderLived(await (source??=options.guidance(".prompts/cast-equitable-settle.md")),
            {witnessedEvents,ownActions}) : witnessedEvents || ownActions;
          if (auditCharacterMembrane(text).fourthWallHits.length) throw problem("membrane_forbidden",403);
          if (equitable) frames.set(JSON.stringify([b.receipt_ids[0],actorId]),text);
          if (!point.delivery?.entryId) {
            const seat=await resolveSeat(sql,options,key,p);
            const standing=await client.ensureActor({...seat.settings,tools:seat.disabled?[]:
              seat.tools.filter(t=>!auditCharacterMembrane(t).fourthWallHits.length)});
            signal?.throwIfAborted();
            await takeIn(sql,client,session,ref,cursor,key,standing.conversationId,point,text);
          }
          flightLog.info({...ref,area:"turn",event:"keeper.take_in",message:"A witness received the lived moment.",
            data:{actorId,beatIndex:cursor,enacted_by_self:!!point.enactedBySelf,portrayal_mode:point.portrayalMode,
              beat_actor_entry_points:point.delivery,auditCharacterMembrane:0}});
        }));
        const failed=results.find(r=>r.status==="rejected");
        if (failed) throw failed.reason;
      }
      if (beats.length<24) break;
    }
    return frames;
  } finally {await client.close();}
}
