// API §14.2, CORE §5. Apply linked self and belief edits at one branch revision.
import { arr, int, map, num, obj, oneOf, opt, str } from "@earendil-works/pi-schema";
import { competenceDomainSchema, type CastSeatConfig } from "../../kernel/types";
import { readState, type EntityState } from "../../kernel/cow/read";
import { deleteTier1Slot, listTier1Slots, storedSeat, upsertCastBelief, upsertSeatConfig, upsertTier1Slot } from "../../minds/tiers";
import { branch, change, conflict, head, id, invalid, key, label, missing, ref, revision, route, seq, type Context } from "../server/wire";

const standing={trust:num({minimum:-1,maximum:1}),affection:num(),leverage:str(),summary:label};
export const selfFields={
  geologicalSelf:opt(obj({ideal:opt(str()),voiceFingerprint:opt(str()),coreConvictions:opt(arr(str())),
    scarsAndTraumas:opt(arr(str())),instinctiveReflexes:opt(arr(str())),originLensIds:opt(arr(id)),
    standingGraph:opt(map(obj({...standing,targetEntityId:opt(id),updatedAtStateSeq:opt(seq)})))})),
  competenceEnvelope:opt(obj({domains:opt(map(competenceDomainSchema)),hardLimitations:opt(arr(str())),backgroundLensIds:opt(arr(id))})),
};
const actor=branch+"/cast/:actorId";
// API §5. Seed the first edit from the entity, including any pre-seat
// relationships, skills and speaker color carried across from a starter world.
export function initialSeat(person:EntityState) {
  const standingGraph:CastSeatConfig["geologicalSelf"]["standingGraph"]={};
  return {seatTier:"extra" as const,competenceEnvelope:person.competence,speakerColorOklch:person.speakerColor,
    geologicalSelf:{voiceFingerprint:"",ideal:undefined,coreConvictions:[],scarsAndTraumas:[],instinctiveReflexes:[],
      originLensIds:[],standingGraph,...person.attributes?.tier3 as object}};
}
async function target(c:Context,q:{realityId?:string;expectedHeadSeq?:number}) {
  const h=await head(c,q),actorId=c.params.actorId,who=await readState(c.sql,h.cut,actorId);
  if (who?.kind!=="person" || who.standing==="retired") missing();
  return {h,who,request:{...q,expectedHeadSeq:q.expectedHeadSeq ?? h.n},author:{...ref(c),actorId,
    callerRole:"Author" as const,explicitShowrunnerEdit:true,literaryTurnSeq:null,realityId:h.r}};
}
export const mindWrites=[
  route("POST",actor+"/tier1","owner",obj({...revision,slotId:opt(id),slotIndex:int({minimum:1,maximum:12}),
    kind:opt(oneOf(["scene_read","active_want","acute_fear","unspoken_subtext","material_pressure","active_plan"])),
    text:label,because:opt(label)}),async(c,q)=>{
    const {h,request,author}=await target(c,q);
    return change(c,request,async(tx,stateSeq)=>{
      const slots=await listTier1Slots(tx,author),old=slots.find(x=>x.slotIndex===q.slotIndex);
      if (q.slotId && slots.some(x=>x.slotId===q.slotId && x!==old)) conflict();
      const kind=q.kind ?? old?.kind ?? invalid("Select the kind of working memory.");
      const because=q.because ?? (kind===old?.kind ? old?.because : undefined);
      if ((kind==="active_plan")!==!!because?.trim()) invalid();
      return upsertTier1Slot(tx,{...author,stateSeq,slotId:q.slotId ?? old?.slotId ?? key(),slotIndex:q.slotIndex,
        kind,text:q.text,because,updatedAtTurnSeq:h.cut.asOfTurnSeq ?? 0});
    });
  }),
  route("DELETE",actor+"/tier1/:slotId","owner",obj(revision),async(c,q)=>{
    const {request,author}=await target(c,q),slotId=c.params.slotId;
    return change(c,request,async(tx,stateSeq)=>{
      if (!await deleteTier1Slot(tx,{...author,stateSeq,slotId})) missing();
      return {slotId,deleted:true};
    });
  }),
  route("POST",actor+"/relationships","owner",obj({...revision,targetEntityId:id,trust:opt(standing.trust),
    affection:opt(num()),leverage:opt(str()),summary:opt(label),claimFacet:opt(id),claimMd:opt(label)}),async(c,q)=>{
    const {h,who,request,author}=await target(c,q),other=await readState(c.sql,h.cut,q.targetEntityId);
    if (other?.kind!=="person" || other.standing==="retired") missing();
    if (q.targetEntityId===author.actorId) invalid();
    return change(c,request,async(tx,stateSeq)=>{
      const seat=await storedSeat(tx,author),seed=seat ?? initialSeat(who);
      const self=seed.geologicalSelf,prior=self.standingGraph[q.targetEntityId];
      const standing={targetEntityId:q.targetEntityId,trust:q.trust ?? prior?.trust ?? 0,affection:q.affection ?? prior?.affection ?? 0,
        leverage:q.leverage ?? prior?.leverage ?? "",summary:q.summary ?? q.claimMd ?? prior?.summary ?? invalid(),updatedAtStateSeq:stateSeq};
      await upsertSeatConfig(tx,{...author,stateSeq,...!seat && seed,
        geologicalSelf:{...self,standingGraph:{...self.standingGraph,[q.targetEntityId]:standing}}});
      const belief=await upsertCastBelief(tx,{...author,stateSeq,subjectKind:"person",subjectId:q.targetEntityId,
        claimFacet:q.claimFacet ?? "relationship",claimMd:q.claimMd ?? standing.summary,epistemicMode:"authored_stance"});
      return {standing,belief};
    });
  }),
];
