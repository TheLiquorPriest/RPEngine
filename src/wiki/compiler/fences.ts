// CORE §§7.2, 8.4. Editorial data stays behind the curtain. Seat projections carry truth only.
import type { TransactionSql } from "postgres";
import { kernelValidators, type RetconFence } from "../../kernel/types";
import { castRole, invalid, lineage, viewer, type Db, type Stamp, type WikiScope } from "../search/scope";
import { normalizeSecretText } from "../../macros/secrets/twins";

export type FenceInput = Omit<RetconFence,"revId"|"retracted"|"fenceId"> & { fenceId?:string };
export type ArticleFence = RetconFence & { slug:string };

export function mintFence(input: FenceInput, previous?: RetconFence): RetconFence {
  const {supersededClaim,canonicalTruth,effectiveTurnSeq,visibility,entityRefs}=input;
  const fence = { supersededClaim,canonicalTruth,effectiveTurnSeq,visibility,entityRefs,fenceId:input.fenceId ?? previous?.fenceId ?? crypto.randomUUID(), revId:crypto.randomUUID() };
  if (!kernelValidators.retconFence.check(fence) || !normalizeSecretText(fence.supersededClaim) ||
      !fence.canonicalTruth.trim() || previous && !previous.retracted && previous.fenceId!==fence.fenceId)
    invalid("Invalid continuity change.");
  return fence;
}

export function containsClaim(text:string, claim:string) {
  return normalizeSecretText(text).includes(normalizeSecretText(claim));
}

// Render only the winning truth for seats. Never construct a negation prompt.
export function applyContinuity(text:string,fences:readonly RetconFence[]) {
  for (const f of fences) {
    if (f.retracted || !containsClaim(text,f.supersededClaim)) continue;
    const escaped=f.supersededClaim.trim().split(/\s+/u).map(w=>w.replace(/[.*+?^${}()|[\]\\]/g,"\\$&")).join("\\s+");
    const revised=text.replace(new RegExp(escaped,"giu"),()=>f.canonicalTruth);
    text=revised===text ? f.canonicalTruth : revised;
  }
  return text;
}

export function matchingRetcons(fences: readonly RetconFence[], literaryTurnSeq: number | null,
  entityIds: readonly string[], text: string) {
  return fences.filter(f=>!f.retracted && literaryTurnSeq!=null && literaryTurnSeq<f.effectiveTurnSeq &&
    (f.entityRefs.some(id=>entityIds.includes(id)) || containsClaim(text,f.supersededClaim)));
}

export function formatRetconFenceForSeat(fences: readonly RetconFence[], role: string) {
  if (castRole(role)) return "";
  return fences.filter(f=>!f.retracted).map(f=>f.canonicalTruth).join("\n");
}

export function retconAnnotation(f: RetconFence) {
  return "[Continuity Retcon @ Turn #" + f.effectiveTurnSeq + " -> " + f.canonicalTruth + "]";
}

export function retconContinuityBadge(f: RetconFence, literaryTurnSeq: number, showrunner: boolean | string) {
  if (!(showrunner===true || showrunner==="Showrunner" || showrunner==="owner") ||
      f.retracted || literaryTurnSeq>=f.effectiveTurnSeq) return null;
  return { fenceId:f.fenceId, effectiveTurnSeq:f.effectiveTurnSeq, label:"Continuity note · Turn #"+f.effectiveTurnSeq };
}

// Restrict the seek to keys which ever held a fence, then test the winning row, including retractions.
export function fenceRows(sql: Db, s: WikiScope,all=false) {
  // The all-branches search has a different editorial cut for each hit.
  const local=all ? sql`with lineage as (
    select branch_id,cut cap,(jsonb_array_length(sources)+1)::bigint hop from branches where branch_id=c.branch_id
    union all
    select e->>'branchId',least((e->>'maxStateSeq')::bigint,b.cut),n
    from branches b,jsonb_array_elements(b.sources) with ordinality a(e,n)
    where b.branch_id=c.branch_id and coalesce((e->>'fromStateSeq')::bigint,0)<=b.cut
  )` : sql``;
  return sql`${local} select slug,retcon_fence from (
    select distinct on (a.slug) a.slug,a.retcon_fence,a.deleted,a.epistemic_tier
    from lineage l join rpe_v5.rpe_wiki_article a on a.branch_id=l.branch_id and a.state_seq<=l.cap
    where a.world_id=${s.worldId} and a.slug in (
      select w.slug from lineage x join rpe_v5.rpe_wiki_article w on w.branch_id=x.branch_id
      where w.world_id=${s.worldId} and w.state_seq<=x.cap and w.retcon_fence is not null)
    order by a.slug,l.hop desc,a.state_seq desc
  ) current where epistemic_tier='objective_truth' and retcon_fence is not null
    and (not deleted or retcon_fence->>'retracted'='true')`;
}

export async function readRetconFences(sql: Db, s: WikiScope, asOfStateSeq?:number) {
  const v=viewer(s);
  if (!v.omniscient) return [];
  const fences:ArticleFence[]=[];
  for (;;) {
    const rows=await sql`with ${lineage(sql,s,v,asOfStateSeq)}
      select * from (${fenceRows(sql,s)}) f where slug>${fences.at(-1)?.slug ?? ""} order by slug limit 200`;
    for (const row of rows) fences.push({...row.retcon_fence,slug:row.slug});
    if (rows.length<200) return fences;
  }
}

export async function checkRetconFence(sql:Db, s:WikiScope, q:{
  claimSummary:string; proposedName?:string; entityRefs?:readonly string[]; asOfStateSeq?:number;
}) {
  const hit=(await readRetconFences(sql,s,q.asOfStateSeq)).find(f=>!f.retracted &&
    (containsClaim(q.claimSummary,f.supersededClaim) || !!q.proposedName && containsClaim(q.proposedName,f.supersededClaim)
      || f.entityRefs.some(id=>q.entityRefs?.includes(id))));
  return hit ? { verdict:"retcon_fenced" as const,fenceId:hit.fenceId,citations:[hit.slug],conflictDetail:hit.canonicalTruth }
    : { verdict:"clear" as const,citations:[] as string[] };
}

// Digest ranges can straddle the effective turn. A fork dirties its own copies only.
export async function dirtyDigests(tx: TransactionSql,s: WikiScope,at: Stamp,f: RetconFence) {
  await tx`with ${lineage(tx,s,viewer(s),at.seq)}, latest as (
    select distinct on (h.horizon_id) h.* from lineage l join rpe_v5.rpe_story_horizon h
      on h.branch_id=l.branch_id and h.state_seq<=l.cap
    where h.world_id=${s.worldId} and h.reality_id=${s.realityId}
    order by h.horizon_id,l.hop desc,h.state_seq desc
  )
  insert into rpe_v5.rpe_story_horizon(world_id,branch_id,reality_id,horizon_id,state_seq,literary_turn_seq,
    kind,title,payload_jsonb,due_clock_ms,discovered_by_seat_ids,deleted)
  select world_id,${s.branchId},reality_id,horizon_id,${at.seq},literary_turn_seq,kind,title,
    payload_jsonb||jsonb_build_object('dirty',true,'retconFenceId',${f.fenceId}::text),
    due_clock_ms,discovered_by_seat_ids,false from latest where not deleted and
    (payload_jsonb ? 'digest' or horizon_id ~* '^(digest|lumibooks?)[:/.-]' or
      concat_ws(' ',payload_jsonb->>'kind',payload_jsonb->>'type',payload_jsonb->>'sourceKind',payload_jsonb->>'source')
        ~* '(digest|lumibooks?)')
    and coalesce((payload_jsonb->>'fromTurnSeq')::bigint,(payload_jsonb->>'startTurnSeq')::bigint,
      literary_turn_seq,0)<=${f.effectiveTurnSeq}
  on conflict(world_id,branch_id,reality_id,horizon_id,state_seq) do update set payload_jsonb=excluded.payload_jsonb`;
}
