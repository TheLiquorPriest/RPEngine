// CORE §16.3. Project only character-facing arguments. The server injects
// identity into the matching closed schema arm after verifying membership.
import { arr, bool, int, lit, obj, opt, str, type Schema } from "@earendil-works/pi-schema";
import { castText, auditCharacterMembrane } from "../../guidance/world";
import { storedSeat } from "../../minds/tiers/seat";
import { readState } from "../../kernel/cow/read";
import { isInspection, povIdentities } from "../server/blueprint";
import { denied, head, id, label, seq } from "../server/wire";
import { roles, trialSeat, type Args, type Scope } from "./actions";
import type { verbs } from "./blueprints";

const hidden=new Set(["expectedHeadSeq","realityId","asActorId","blueprintId","dryRun","headSeq","asOfStateSeq",
  "concealed","seatTier","understudyMode","veilOpen","veilState","beatIndex","actingCharacterId",
  "asOfTurnSeq","actorSeat","receiptId","turnSeq","stateSeq","beforeAfterDiff","undo","branchId","worldId","approvalPolicy","actor_seat","legacyV4","privateBackstory","playerPersona","player_persona"]);
export const isCast=(s:Scope)=>s.role && roles[s.role]==="pov_actor";
export function characterView(value:unknown):unknown {
  if (typeof value==="string") return castText(value);
  if (Array.isArray(value)) return value.map(characterView);
  if (!value || typeof value!=="object") return value;
  return Object.fromEntries(Object.entries(value).filter(([k])=>!hidden.has(k)).map(([k,v])=>[k,characterView(v)]));
}
export function characterWords(text:string,fallback:string) {
  for (const candidate of [text,fallback.replaceAll("_"," ")]) {
    const words=castText(candidate);
    const audit=auditCharacterMembrane(words);
    if (words && !audit.fourthWallHits.length && !audit.foreignPersonaHits.length && !audit.unexpandedMacros.length) return words;
  }
  return "Action";
}
function project(schema:Args,omit:Set<string>,add:Args,cast:boolean,root=true,trial=false):Args {
  const next={...schema};
  const unions=["oneOf","anyOf","allOf"].filter(key=>Array.isArray(schema[key]));
  for (const key of unions) next[key]=(schema[key] as Args[]).map(arm=>project(arm,omit,add,cast,root,trial));
  if (schema.properties && typeof schema.properties==="object" || root && !unions.length && schema.type==="object") {
    const kept=(k:string)=>!omit.has(k) && (!cast || !hidden.has(k));
    next.properties={...Object.fromEntries(Object.entries(schema.properties ?? {}).filter(([k])=>kept(k))
      .map(([k,v])=>[k,cast ? project(v,new Set(),{},true,false):v])),...root && add};
    const required=Array.isArray(schema.required) ? schema.required.filter(kept) : [];
    if (root && trial) required.push("dryRun");
    if (required.length || schema.required) next.required=required;
    if (root) next.additionalProperties=false;
  }
  if (cast && schema.items && typeof schema.items==="object") next.items=project(schema.items as Args,new Set(),{},true,false);
  if (cast) for (const k of ["title","description"]) if (typeof schema[k]==="string") {
    const words=castText(schema[k]);
    if (words) next[k]=words;
    else delete next[k];
  }
  return next;
}
export const castSchema=(schema:Schema)=>project(schema as Args,new Set(),{},true) as Schema;
// The transport validates a union. Its arms overlap (notably solo and
// Ensemble), so oneOf would reject legitimate calls. The host then validates
// the actual caller's closed arm before supplying any trusted fields.
export function sessionSchema(schemas:readonly Args[]) {
  const arms:Args[]=[];
  for (const schema of schemas) if (!arms.some(arm=>Bun.deepEquals(arm,schema))) arms.push(schema);
  return arms.length===1 ? arms[0] : {type:"object",anyOf:arms};
}
// These are the inline host parameters audited in the waking preview.
export const castInline={
  recall:obj({query:label,entityRefs:opt(arr(id)),limit:opt(int({minimum:1,maximum:8}))}),
  canon_read:obj({slug:id}),
  desk_read:obj({docPath:label}),
  desk_write:obj({docPath:label,contentMd:str()}),
  cast_objection:obj({reason:label}),
  write_reply:obj({content:str({pattern:"\\S"})}),
};
export function inlineMembraneKeys(schema:Schema) {
  return Object.keys((schema as Args).properties ?? {}).filter(k=>hidden.has(k) || k==="actorId");
}
export function checkCharacterInput(args:Args,allowTrial=false) {
  if (Object.keys(args).some(k=>hidden.has(k) && k!=="actingCharacterId" && !(allowTrial && k==="dryRun"))) denied();
}
export type Target=ReturnType<typeof verbs>[number];
export function verbSchema(s:Scope,{v}:Target) {
  const pov=v.audience==="pov_actor",cast=!!isCast(s);
  const trial=!cast && !!trialSeat(s) && !isInspection(v);
  const add={...pov && {actingAsOfficeId:id},...cast ?
    {...s.role==="Ensemble" && {actingCharacterId:id},...!s.internal && !isInspection(v) && {dryRun:bool()}} :
    {expectedHeadSeq:seq,realityId:id,dryRun:trial ? lit(true) : bool(),...pov && {asActorId:id}}};
  const bound=new Set(["actingCharacterId","actingAsOfficeId","asActorId","dryRun","expectedHeadSeq","realityId",...pov ? povIdentities : []]);
  return project(v.inputSchema,bound,add,cast,true,trial) as Schema<Args>;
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
