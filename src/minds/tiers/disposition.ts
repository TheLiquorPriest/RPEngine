// CORE §5.1 BS-09. An error is genuine conviction inside the Cast membrane.
// Resolve the Company badge once per selected page, at its own frozen cut.
import { resolve } from "node:path";
import type { Row } from "postgres";
import { readCut } from "../../kernel/cow/read";
import { resolveArtifact, shipped } from "../../guidance/artifacts";
import { canInspect, type MindKey, type MindSql, type SeatCaller, type Viewer } from "./access";

export type RetconDisposition="aligned"|"excised"|"permitted_character_error";
export interface Disposition {
  retconFenceId?:string;
  retconDisposition?:RetconDisposition;
  retconBadge?:string;
  rootClaimId?:string;
  inferredByUnderstudy?:boolean;
}
export function disclosure(row:Row,template?:string):Disposition {
  if (template===undefined) return {};
  const {retcon_fence_id:fence,retcon_disposition:disposition,root_claim_id:root}=row;
  return {...(row.inferred_by_understudy && {inferredByUnderstudy:true}),...(root && {rootClaimId:root}),...(fence && {retconFenceId:fence}),
    ...(disposition && {retconDisposition:disposition}),...(fence && disposition==="permitted_character_error" &&
      {retconBadge:template.replaceAll("{{fenceId}}",()=>fence)})};
}
export async function dispositionTemplate(sql:MindSql,key:MindKey & SeatCaller & Partial<Viewer>,rows:readonly Row[]) {
  if (key.veilState==="down" || key.callerRole && !["Author","Co-Writer","Narrator","GM","Keeper"].includes(key.callerRole)) return;
  if (key.callerPrincipal ? !canInspect({callerPrincipal:key.callerPrincipal,veilState:key.veilState ?? "down"}) :
    !key.callerRole || key.callerSeatId===key.actorId || key.callerSeatId==="character:"+key.actorId) return;
  if (!rows.some(r=>r.retcon_disposition==="permitted_character_error" && r.retcon_fence_id)) return "";
  const path=".prompts/permitted-character-error.md";
  const base=await shipped(resolve(import.meta.dir,import.meta.url.endsWith(".ts") ? "../../../guidance" : "guidance"),path);
  const part=await resolveArtifact(sql,key.worldId,await readCut(sql,key),path,base);
  if (part?.off || !part?.content.includes("{{fenceId}}")) throw Error("Missing permitted character error badge");
  return part.content.trim();
}
