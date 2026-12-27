// CORE §6.2. Explicit target identity and current physical presence are
// preconditions for lending a single part. Cast never receive editorial input.
import { sensoryDescription } from "../../minds/membrane";
import { castText } from "../../guidance/world";
import type { Sql } from "postgres";
import type { SessionClient } from "rp-harness";
import { advance } from "../../kernel/cow/write";
import { lockBranch, json, receipt } from "../phase-a/store";
import { getTier3Self } from "../../minds/tiers";
import { projectProse } from "../prose";
import { beatAudience, perceived, problem, type Beat } from "../phase-a/store";
import type { Deliberation } from "../phase-a";
import { roster, violation, type Participant } from "./workflows";
export async function trustedSpeaker(sql:Sql,plan:Deliberation,target:string) {
  const id=target.replace(/^character:/,"");
  const person=plan.cast.find(p=>p.entityId===id);
  if (!person?.placeId || !plan.places.includes(person.placeId)) throw problem("membrane_forbidden",403);
  const self=await getTier3Self(sql,{worldId:plan.worldId,branchId:plan.branchId,actorId:id,asOfStateSeq:plan.stateSeq});
  if (self?.castLineTrusted!==true || (self.seatTier!=="principal" && self.seatTier!=="supporting")) throw problem("line_review_required",409);
  if (person.human && (person.mode==="off" || person.mode==="mind")) violation();
  return person;
}
export function directInput(plan:Deliberation,id:string) {
  if (id==="narrator") return plan.inputFor("Narrator",true);
  const actor=id.replace(/^character:/,"");
  const own=plan.players.find(p=>p.seatId===actor);
  return {story:plan.inputFor("Principal Character").story,thought:own?.channels.thought,
    intent:own && {speech:own.channels.speech,action:own.channels.action}};
}

// Take-in begins only once the World and Chronicle transaction has committed.
// Different actors advance independently. Each actor sees its own beats in order.
export async function takeIn(sql:Sql,plan:Deliberation,beats:Beat[],
  ensure:(p:Participant)=>Promise<void>,deliver:(actor:string,text:string)=>Promise<void>) {
  const inbox=new Map<string,string[]>();
  for (const beat of beats) {
    const known=new Set(beatAudience(beat).knownSeatIds);
    for (const witness of beat.witnesses ?? []) {
      const actor=witness.actorId;
      const part=known.has(actor)?projectProse(beat.prose,beat.speakerSpans ?? [],actor):
        witness.clarity==="clear"?undefined:{clarity:witness.clarity,perceivedText:sensoryDescription(perceived(witness),witness.clarity)};
      if (!part) continue;
      const box=inbox.get(actor) ?? [];
      const text=castText("proseLiteral" in part ? part.proseLiteral : part.perceivedText);
      if (!text) continue;
      box.push(text);
      inbox.set(actor,box);
    }
  }
  if (!inbox.size) return;
  const people=await roster(sql,plan,[],[...inbox.keys()],plan.stateSeq);
  const completed=await Promise.allSettled(people.map(async p=>{
    if (p.human && p.mode==="off") return;
    await ensure(p);
    for (const text of inbox.get(p.entityId)!) await deliver(p.entityId,text);
  }));
  const failed=completed.flatMap(r=>r.status==="rejected"?[r.reason]:[]);
  if (failed.length) throw new AggregateError(failed,"Some witnesses still need the saved scene.");
}

// An immutable notebook entry belongs to the take whose horizon the Author
// reviewed. Keep earlier entries and curated or cold desks intact. The Live
// pane is the latest view, while Context Windows retains the durable entries.
export async function saveHorizon(sql:Sql,client:SessionClient,plan:Deliberation,pathEpoch:number,body:string) {
  if (!body.trim()) throw problem("empty_reply",409);
  const {worldId,branchId,turnSeq,takeId}=plan;
  const publish=await sql.begin(async tx=>{
    const head=await lockBranch(tx,plan);
    const [current]=await tx`SELECT 1 FROM rpe_v5.rpe_chronicle_turn
      WHERE world_id=${worldId} AND branch_id=${branchId} AND turn_seq=${turnSeq}
        AND active_take_id=${takeId} AND path_epoch=${pathEpoch} LIMIT 1`;
    if (!current) return false;
    const next=await advance(tx,{worldId,branchId,expectedHeadSeq:head.headSeq,actorSeat:"lead"});
    await receipt(tx,plan,{actor:"lead",kind:"settlement.author_notebook",summary:"Author updated notebook horizon",
      realityId:plan.realityId,clock:plan.endClock});
    const hash=new Bun.CryptoHasher("sha256").update(body).digest("hex");
    await tx`INSERT INTO rpe_v5.rpe_workspace_artifact(world_id,branch_id,scope_kind,rel_path,state_seq,
      owner_seat_id,visibility,content_inline,byte_size,content_sha256,metadata_jsonb,updated_at)
      VALUES(${worldId},${branchId},'window_desk','windows/author-notebook/parts/horizon.md',${next.seq},
        'lead','company',${body},${Buffer.byteLength(body)},${hash},
        ${json(tx,{windowName:"author-notebook",title:"Author Notebook",role:"author",turnSeq,takeId,pathEpoch})},${Date.now()})`;
    return head.lastTurnSeq===turnSeq;
  });
  if (!publish) return;
  const artifactId="author-notebook";
  const notebook=await client.readArtifact({id:artifactId}) ?? (await client.mutateArtifact({
    action:"create",artifactId,kind:"AuthorNotebook",expectedRevision:0,membrane:{allowSeats:["lead"]}})).artifact;
  if (!notebook || notebook.locked) throw problem("target_changed",409);
  const posted=await client.mutateArtifact({action:"upsertPart",artifactId,partId:"horizon",
    expectedRevision:notebook.revision,authorSeatId:"lead",content:body,metadata:{turnSeq,takeId,pathEpoch}});
  if (!posted.ok) throw problem("target_changed",409);
}
