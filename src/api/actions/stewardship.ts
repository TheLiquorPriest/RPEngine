// API §13.3, CORE §§5, 15.6. Scope Cast edits to the selected desk, memory,
// seat or belief. Only a human seat owns a player persona.
import { arr, bool, int, map, obj, oneOf, opt, str, unknown, type Schema } from "@earendil-works/pi-schema";
import { eraAliasSchema, entityStandingSchema, physicalParentEdgeSchema, playerPersonaSchema } from "../../kernel/types";
import { readState } from "../../kernel/cow/read";
import { isHumanActor } from "../../minds/merge-memory";
import { storedSeat, positions } from "../../minds/tiers/seat";
import { belief, beliefRows } from "../../minds/tiers/beliefs";
import { lineage } from "../../minds/tiers/access";
import { livedMemory, memories, memoryColumns } from "../../minds/tiers";
import { readPrivateDeskDoc } from "../../minds/desk";
import { safePath } from "../../guidance/artifacts";
import { missingPlanReason } from "../routes/mind";
import { ApiFault, branch, denied, id, invalid, label, missing, ref, revision, type Route, type Context, type Head } from "../server/wire";
import { change, checked, fields, protectEffort, schemaFor, type Args, type Write } from "./actions";

const genderSchema=oneOf(["male","female"]);
export function normalizeGender(state:unknown):"male"|"female" {
  const {gender,pronouns}=(state ?? {}) as {gender?:unknown;pronouns?:{subj?:string;obj?:string}};
  if (gender==="male" || gender==="female") return gender;
  return [pronouns?.subj,pronouns?.obj].some(p=>/^(she|her)$/i.test(p ?? "")) ? "female" : "male";
}

const actor=branch+"/cast/:actorId",entity=branch+"/entities/:entityId";
export function agency():never {
  throw Object.assign(new ApiFault("player_agency_violation","A player must approve changes to their character’s agency or growth."),{status:403});
}
async function person(c:Context,h:Head,actorId:string) {
  const who=await readState(c.sql,h.cut,actorId);
  if (who?.kind!=="person" || who.standing==="retired") missing();
  const seat=await storedSeat(c.sql,{...h.cut,actorId});
  const human=who.attributes?.pov===true || who.attributes?.playing==="user" ||
    await isHumanActor(c.sql,h.cut,actorId);
  return {who,seat,human};
}
// CORE §17.7. An upsert can replace the occupant of an index even when
// the supplied ID is new. Protect both endpoints before taking a trial lock.
function workingSlot(seat:Awaited<ReturnType<typeof storedSeat>>,human:boolean,slotId:unknown,input:Args) {
  const slots=positions(seat?.workingSlots ?? []);
  const named=slots.find(s=>s.slotId===slotId),indexed=slots.find(s=>s.slotIndex===input.slotIndex);
  const old=named ?? indexed,effectiveKind=input.kind ?? old?.kind;
  if (human && (effectiveKind==="active_plan" || old?.kind==="active_plan" || indexed?.kind==="active_plan")) agency();
  return {slots,named,old,effectiveKind};
}
// Reject agency violations before a trial takes the branch lock. Live
// preparation repeats these checks against the locked revision.
const protectedSettings=["understudyMode","castLineTrusted","spiritHardHaltTriggers","ideal","voiceFingerprint","geologicalSelf","competenceEnvelope"];
export function protectAttributes(attributes:unknown) {
  if (Object.keys(attributes ?? {}).some(k=>["playing","pov","tier3","privateBackstory","playerPersona","competenceEnvelope"].includes(k))) agency();
}
export async function authorizeTrial(c:Context,h:Head,name:string,a:Args) {
  if (name==="cast_mind.curate_mind" && a.section==="tier1") {
    const {seat,human}=await person(c,h,String(a.actorId));
    workingSlot(seat,human,a.slotId,a);
  }
  if (name==="cast_mind.merge_duplicate_actor" && a.sourceActorId!==a.targetActorId) {
    const [from,to]=await Promise.all([person(c,h,String(a.sourceActorId)),person(c,h,String(a.targetActorId))]);
    if (from.human && !to.human) agency();
  }
  if (name==="cast_mind.configure_seat" && protectedSettings.some(k=>k in a) ||
      name==="cast_mind.upsert_persona" && a.voiceFingerprint!=null ||
      name==="cast_mind.curate_mind" && ["relationships","growth","tier3"].includes(String(a.section))) {
    if ((await person(c,h,String(a.actorId))).human) agency();
  }
  if (name==="world_graph.upsert_entity" && a.kind==="person") {
    protectAttributes(a.attributes);
    if (a.competence && a.entityId && await readState(c.sql,h.cut,String(a.entityId)) &&
        (await person(c,h,String(a.entityId))).human) agency();
  }
  if (name==="world_graph.update_entity" && a.attributes &&
      (await readState(c.sql,h.cut,String(a.entityId)))?.kind==="person") protectAttributes(a.attributes);
}
const pin=(h:Head)=>({expectedHeadSeq:h.n,realityId:h.r});

export function stewardship(routes:Route[],desk:boolean):Write[] {
  const settings=actor+"/settings",merge=actor+"/merge-into/:targetActorId";
  const props=(path:string,method:string)=>(schemaFor(routes,path,method) as {properties:Record<string,Schema>}).properties;
  const slots=actor+"/tier1/:slotId",claims=actor+"/beliefs",memory=actor+"/memories/:memoryId",notes=actor+"/desk/*";
  const optional=(values:Record<string,Schema>)=>Object.fromEntries(Object.entries(values).map(([k,v])=>[k,opt(v)]));
  return [{
    name:"cast_mind.configure_seat",description:"Change a character’s seat settings without changing agent configuration.",
    schema:fields(schemaFor(routes,settings,"PATCH"),{actorId:id},["playerPersona","portraitMediaSha256","expressionMedia"]),
    async prepare(c,{actorId,...input},h) {
      protectEffort(input);
      const params={actorId:String(actorId)}, {who,seat,human}=await person(c,h,params.actorId);
      if (human && protectedSettings.some(k=>k in input)) agency();
      const keys=Object.keys(input).filter(k=>!Object.hasOwn(revision,k));
      if (!keys.length) invalid();
      const prior:Args={...seat,...seat?.geologicalSelf,speakerColor:seat?.speakerColorOklch ?? who.speakerColor};
      return change("Update the seat settings for "+who.canonicalName+".","Seat settings",
        Object.fromEntries(keys.map(k=>[k,prior[k]])),input,checked(routes,c,settings,{...input,...pin(h)},"PATCH",params));
    },
  },{
    name:"cast_mind.upsert_persona",description:"Edit a character’s identity and voice. Private backstory belongs only to the player.",
    schema:obj({...revision,actorId:id,gender:opt(genderSchema),observableIdentity:opt(str()),privateBackstory:opt(str()),voiceFingerprint:opt(str()),
      outlets:opt(arr(obj({name:label,audience:oneOf(["public","company","self"]),content:str()}))),playerPersona:opt(playerPersonaSchema)}),
    async prepare(c,{actorId,gender,observableIdentity,privateBackstory,outlets,voiceFingerprint,playerPersona},h) {
      const params={actorId:String(actorId)}, {who,seat,human}=await person(c,h,params.actorId);
      const priorGender=normalizeGender(who),update=gender==null ? {} : {gender};
      if ([gender,observableIdentity,privateBackstory,outlets,voiceFingerprint,playerPersona].every(x=>x==null)) invalid();
      if (playerPersona && [observableIdentity,privateBackstory,outlets].some(x=>x!=null)) invalid();
      if (!human && (privateBackstory || playerPersona || (outlets as unknown[])?.length)) denied();
      if (human && voiceFingerprint!=null) agency();
      if (human) {
        const old=seat?.playerPersona;
        const next=playerPersona ?? {observableIdentity:observableIdentity ?? old?.observableIdentity ?? "",
          privateBackstory:privateBackstory ?? old?.privateBackstory ?? "",outlets:outlets ?? old?.outlets ?? []};
        return change("Update the player persona for "+who.canonicalName+".","Player persona",
          {...old,gender:priorGender},{...next as Args,gender:gender ?? priorGender},
          checked(routes,c,actor+"/persona",{...next as Args,...update,...pin(h)},"PUT",params));
      }
      if (observableIdentity==null && voiceFingerprint==null && gender==null) invalid();
      const prior={gender:priorGender,observableIdentity:who.attributes?.observableIdentity,voiceFingerprint:seat?.geologicalSelf.voiceFingerprint};
      const identity=(observableIdentity!=null || gender!=null) && checked(routes,c,entity,
        {...pin(h),...update,...observableIdentity!=null && {state:{observableIdentity}}},"PATCH",{entityId:params.actorId});
      return change("Update the identity of "+who.canonicalName+".","Character identity",prior,
        {...prior,...update,...observableIdentity!=null && {observableIdentity},...voiceFingerprint!=null && {voiceFingerprint}},async()=>{
        const result=identity ? await identity() : undefined;
        if (voiceFingerprint==null) return result!;
        return checked(routes,c,settings,{...pin(h),expectedHeadSeq:result?.headSeq ?? h.n,voiceFingerprint},"PATCH",params)();
      });
    },
  },{
    name:"cast_mind.curate_mind",description:"Edit a working slot, belief, memory or private desk document.",
    schema:obj({...optional({...props(actor+"/relationships","POST"),...props(slots,"PATCH"),...props(claims,"POST"),...props(memory,"PATCH")}),...revision,
      actorId:id,section:oneOf(["tier1","relationships","beliefs","memories","desk","growth","tier3"]),slotId:opt(id),slotIndex:opt(int({minimum:1,maximum:12})),
      memoryId:opt(id),docPath:opt(label),contentMd:opt(str()),proposalId:opt(id),reason:opt(label),
      action:opt(oneOf(["strike","hide_secret","edit","write","delete","accept","upsert","clear"])),editedText:opt(label)}),
    async prepare(c,{actorId,section,slotId,memoryId,docPath,action,proposalId,...input},h) {
      const id=String(actorId),params={actorId:id}, {who,seat,human}=await person(c,h,id);
      const {sql}=c,subject=who.canonicalName,args={...input,...pin(h)};
      if (slotId && section!=="tier1" || memoryId && section!=="memories" || docPath && section!=="desk" ||
        proposalId && section!=="growth" && section!=="tier3") invalid("Choose the matching section for this entry.");
      if (section==="relationships" && (!action || action==="upsert" || action==="edit")) {
        if (human) agency();
        const target=String(input.targetEntityId);
        return change("Update how "+subject+" sees this person.","Relationship",seat?.geologicalSelf.standingGraph[target],input,
          checked(routes,c,actor+"/relationships",args,"POST",params));
      }
      if (section==="tier1") {
        const {slots:occupied,named,old,effectiveKind}=workingSlot(seat,human,slotId,input);
        if (!action && (input.slotIndex!=null || slotId!=null && !named)) action="upsert";
        if (action!=="edit" && named && input.slotIndex!=null && named.slotIndex!==input.slotIndex) invalid();
        if (action==="clear" || action==="delete") {
          if (!old || slotId!=null && !named) missing();
          if (Object.keys(input).some(k=>k!=="slotIndex" && !(k in revision))) invalid();
          return change("Clear a working memory for "+subject+".","Working memory",old,null,
            checked(routes,c,slots,pin(h),"DELETE",{...params,slotId:old.slotId}));
        }
        if (action!=="upsert" && (action && action!=="edit" || !slotId)) invalid("Choose a working slot to edit.");
        const {reason,because,...values}=input;
        if (effectiveKind==="active_plan") {
          if (because!==undefined && !String(because).trim()) missingPlanReason();
          values.because=String(because ?? reason ?? old?.because ?? input.text ?? "").trim();
          if (!values.because) missingPlanReason();
        } else if (because!==undefined) invalid("Only an active plan has a 'because' reason.");
        if (action==="upsert") {
          if (values.slotIndex==null && slotId==null) invalid("Choose a working slot.");
          values.slotIndex ??= named?.slotIndex ?? Array.from({length:12},(_,i)=>i+1)
            .find(index=>!occupied.some(s=>s.slotIndex===index)) ?? invalid("Clear a working slot first.");
          if (slotId!=null) values.slotId=slotId;
        }
        const request={...values,...pin(h)};
        return change("Update what "+subject+" is keeping in mind.","Working memory",old,values,
          action==="upsert" ? checked(routes,c,actor+"/tier1",request,"POST",params) :
            checked(routes,c,slots,request,"PATCH",{...params,slotId:String(slotId)}));
      }
      if (section==="beliefs" && (!action || action==="edit")) {
        const [old]=await sql`with ${lineage(sql,h.cut)} select * from (${beliefRows(sql,sql`${id}`)}) b
          where subject_kind=${String(input.subjectKind)} and subject_id=${String(input.subjectId)}
          and claim_facet=${String(input.claimFacet ?? "general")} limit 1`;
        return change("Update a belief held by "+subject+".","Belief",old && belief(old,c.b,true),input,
          checked(routes,c,claims,args,"POST",params));
      }
      if (section==="memories" && memoryId && (!action || ["strike","hide_secret","edit"].includes(String(action)))) {
        const [row]=await sql`with ${memories(sql,h.cut,id)} select ${memoryColumns(sql)} from memories
          where memory_id=${String(memoryId)} limit 1`;
        if (!row) missing();
        const verb=action==="strike"?"Strike":action==="hide_secret"?"Make private":"Edit";
        return change(verb+" a memory for "+subject+".","Memory",livedMemory(row),{action,...input},
          checked(routes,c,memory,{...args,...action && action!=="edit"?{action}:{}},"PATCH",{...params,memoryId:String(memoryId)}));
      }
      if (section==="desk" && docPath && (action==="write" || action==="delete")) {
        if (!desk) denied();
        const path=String(docPath);
        if (!safePath(path) || path==="migration/v4.json") invalid();
        const before=await readPrivateDeskDoc(sql,{...ref(c),asOfStateSeq:h.n,docPath:path,actorId:id,
          callerPrincipal:{...c.viewer,branchId:c.b},veilState:c.viewer.veilPolicy});
        if (action==="delete" && !before) missing();
        return change((action==="write"?"Save a private note for ":"Remove a private note for ")+subject+".",
          "Private desk",before?.contentMd,input.contentMd ?? null,checked(routes,c,notes,args,action==="write"?"PUT":"DELETE",{...params,docPath:path}));
      }
      if (section==="growth" || section==="tier3") {
        if (human) agency();
        if (!proposalId || !["accept","edit","strike"].includes(String(action))) invalid();
        const [proposal]=await sql`with ${lineage(sql,h.cut)} select p.* from lineage l join rpe_v5.rpe_growth_proposal p
          on p.world_id=l.wid and p.branch_id=l.bid and p.state_seq<=l.cap
          where p.proposal_id=${String(proposalId)} and p.actor_id=${id} limit 1`;
        if (!proposal) missing();
        return change("Review a proposed change for "+subject+".","Character growth",proposal,{action,...input},
          checked(routes,c,actor+"/growth/:proposalId",{...args,decision:action},"POST",{...params,proposalId:String(proposalId)}));
      }
      return invalid("Choose the entry and the action to take.");
    },
  },{
    name:"cast_mind.merge_duplicate_actor",description:"Preview or merge a duplicate into the chosen character.",
    schema:obj({...revision,sourceActorId:id,targetActorId:id,dryRun:opt(bool())}),
    async prepare(c,{sourceActorId,targetActorId},h) {
      const params={actorId:String(sourceActorId),targetActorId:String(targetActorId)};
      const preview=await checked(routes,c,merge,{...pin(h),dryRun:true},"POST",params)();
      return {wordedPreview:String(preview.wordedPreview),beforeAfterDiff:preview.beforeAfterDiff,counts:preview.counts,
        collisionNotes:preview.collisionNotes as string[],binding:{digest:preview.binding},
        apply:checked(routes,c,merge,{...pin(h),dryRun:false},"POST",params)};
    },
  },{
    name:"world_graph.update_entity",description:"Edit a world record’s name, aliases, attributes or standing.",
    schema:obj({...revision,entityId:id,gender:opt(genderSchema),canonicalName:opt(label),aliases:opt(arr(eraAliasSchema)),
      attributes:opt(map(unknown())),standing:opt(entityStandingSchema),confirmProtectedUnlock:opt(bool())}),
    async prepare(c,{entityId,attributes,...input},h) {
      const id=String(entityId),old=await readState(c.sql,h.cut,id) ?? missing();
      if (old.standing==="retired") missing();
      if (input.gender!=null && old.kind!=="person") invalid("Only a person can have a gender.");
      if (old.kind==="person") protectAttributes(attributes);
      if (input.standing==="retired" || attributes==null && !input.canonicalName && !input.aliases && !input.standing && !input.gender) invalid();
      const before={...old.kind==="person" && {gender:normalizeGender(old)},canonicalName:old.canonicalName,aliases:old.aliases,attributes:old.attributes,standing:old.standing};
      return change("Update "+old.canonicalName+".","World record",before,{...before,...input,...attributes!=null && {attributes:{...old.attributes,...attributes as Args}}},
        checked(routes,c,entity,{...input,...pin(h),...attributes!=null && {state:attributes}},"PATCH",{entityId:id}));
    },
  },{
    name:"world_graph.transfer_entity",description:"Move a physical entity to a new container, place or portal.",
    schema:obj({...revision,entityId:id,physicalParent:opt(physicalParentEdgeSchema),portalId:opt(id)}),
    async prepare(c,{entityId,...input},h) {
      const id=String(entityId),old=await readState(c.sql,h.cut,id) ?? missing();
      if (old.standing==="retired") missing();
      return change("Move "+old.canonicalName+".","Physical location",old.physicalParent,input,
        checked(routes,c,entity+"/transfer",{...input,...pin(h)},"POST",{entityId:id}));
    },
  }];
}
