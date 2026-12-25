// CORE §6.2. Explicit target identity and current physical presence are
// preconditions for lending a single part. Cast never receive editorial input.
import type { Sql } from "postgres";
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
  if (!self?.castLineTrusted || self.seatTier!=="principal") throw problem("line_review_required",409);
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
        witness.clarity==="clear"?undefined:{clarity:witness.clarity,perceivedText:perceived(witness)};
      if (!part) continue;
      const box=inbox.get(actor) ?? [];
      box.push(JSON.stringify({...part,partName:beat.partName,playedBy:beat.playedBy}));
      inbox.set(actor,box);
    }
  }
  if (!inbox.size) return;
  const people=await roster(sql,plan,[],[...inbox.keys()],plan.stateSeq);
  const completed=await Promise.allSettled(people.map(async p=>{
    await ensure(p);
    for (const text of inbox.get(p.entityId)!) await deliver(p.entityId,text);
  }));
  const failed=completed.flatMap(r=>r.status==="rejected"?[r.reason]:[]);
  if (failed.length) throw new AggregateError(failed,"Some witnesses still need the saved scene.");
}
