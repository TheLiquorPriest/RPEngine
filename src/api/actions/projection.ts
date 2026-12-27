// CORE §16.3. Project only character-facing arguments. The server injects
// identity into the matching closed schema arm after verifying membership.
import { bool, type Schema } from "@earendil-works/pi-schema";
import { castText, auditCharacterMembrane } from "../../guidance/world";
import { storedSeat } from "../../minds/tiers/seat";
import { readState } from "../../kernel/cow/read";
import { povIdentities } from "../server/blueprint";
import { denied, head, id, seq } from "../server/wire";
import { roles, type Args, type Scope } from "./actions";
import type { verbs } from "./blueprints";

const hidden=new Set(["expectedHeadSeq","realityId","asActorId","blueprintId","dryRun","headSeq","asOfStateSeq",
  "asOfTurnSeq","actorSeat","receiptId","turnSeq","stateSeq","beforeAfterDiff","undo","branchId","worldId","approvalPolicy","actor_seat","legacyV4","privateBackstory","playerPersona","player_persona"]);
export const isCast=(s:Scope)=>s.role && roles[s.role]==="pov_actor";
export function characterView(value:unknown):unknown {
  if (typeof value==="string") return castText(value);
  if (Array.isArray(value)) return value.map(characterView);
  if (!value || typeof value!=="object") return value;
  return Object.fromEntries(Object.entries(value).filter(([k])=>!hidden.has(k)).map(([k,v])=>[k,characterView(v)]));
}
export function characterWords(text:string,fallback:string) {
  const words=castText(text) || castText(fallback.replaceAll("_"," ")) || castText(fallback);
  const audit=auditCharacterMembrane(words);
  if (audit.fourthWallHits.length || audit.foreignPersonaHits.length || audit.unexpandedMacros.length) denied();
  return words;
}
function project(schema:Args,omit:Set<string>,add:Args,cast:boolean,root=true):Args {
  const next={...schema};
  for (const key of ["oneOf","anyOf","allOf"]) if (Array.isArray(schema[key]))
    next[key]=schema[key].map(arm=>project(arm,omit,add,cast,root));
  if (schema.properties && typeof schema.properties==="object") {
    const kept=(k:string)=>!omit.has(k) && (!cast || !hidden.has(k));
    next.properties={...Object.fromEntries(Object.entries(schema.properties).filter(([k])=>kept(k))
      .map(([k,v])=>[k,cast ? project(v,new Set(),{},true,false):v])),...root && add};
    if (Array.isArray(schema.required)) next.required=schema.required.filter(kept);
  }
  if (cast && schema.items && typeof schema.items==="object") next.items=project(schema.items as Args,new Set(),{},true,false);
  if (cast) for (const k of ["title","description"]) if (typeof schema[k]==="string") next[k]=castText(schema[k]);
  return next;
}
export const castSchema=(schema:Schema)=>project(schema as Args,new Set(),{},true) as Schema;
// A session has a single transport schema even when its standing actors
// have different ceilings. Leave room for the server-bound controls in
// every root variant. Invocation still validates the exact seat schema.
export function sessionSchema(schema:Schema):Schema {
  const next:Args={...schema,additionalProperties:true};
  for (const k of ["oneOf","anyOf","allOf"]) if (Array.isArray(next[k]))
    next[k]=next[k].map(sessionSchema);
  return next as Schema;
}
export function checkCharacterInput(args:Args) {
  if (Object.keys(args).some(k=>hidden.has(k))) denied();
}
export type Target=ReturnType<typeof verbs>[number];
export function verbSchema(s:Scope,{v}:Target) {
  const pov=v.audience==="pov_actor",cast=!!isCast(s);
  const add=cast ? s.role==="Ensemble" ? {actingCharacterId:id}:{} :
    {expectedHeadSeq:seq,realityId:id,dryRun:bool(),...pov && {actingAsOfficeId:id,...s.role!=="Author" && {asActorId:id}}};
  return project(v.inputSchema,new Set(pov ? povIdentities : []),add,cast) as Schema<Args>;
}

export async function asCharacter(s:Scope,actingCharacterId?:string) {
  if (!isCast(s)) {
    if (actingCharacterId) denied();
    return s;
  }
  const c=s.context,seat=c.viewer.seatId?.replace(/^(character|ensemble|understudy|player):/,"") ?? denied();
  const h=await head(c,{asOfStateSeq:s.asOfStateSeq});
  const self=await storedSeat(c.sql,{...h.cut,actorId:seat,asOfStateSeq:h.at});
  if (s.role==="Understudy" && (!self || self.understudyMode==="mind" || self.understudyMode==="off")) denied();
  const actorId=actingCharacterId ?? seat;
  if (actingCharacterId) {
    if (s.role!=="Ensemble") denied();
    const target=await storedSeat(c.sql,{...h.cut,actorId,asOfStateSeq:h.at});
    if (!target?.ensembleGroupId || target.seatTier!=="supporting" ||
        target.ensembleGroupId!==(self?.ensembleGroupId ?? (!self && seat))) denied();
  }
  const actor=await readState(c.sql,h.cut,actorId);
  if (actor?.kind!=="person" || actor.standing==="retired" || actor.attributes?.retired===true) denied();
  return {...s,actingCharacterId,context:{...c,viewer:{...c.viewer,seatId:actorId}}};
}
