// CORE §§7.2, 8.4. Editorial data stays behind the curtain. Seat projections carry truth only.
import type { Fragment, TransactionSql } from "postgres";
import { kernelValidators, type RetconFence } from "../../kernel/types";
import { castRole, invalid, lineage, viewer, type Db, type Stamp, type WikiScope } from "../search/scope";
import { normalizeSecretText } from "../../macros/secrets/twins";

export type FenceInput = Omit<RetconFence,"revId"|"retracted"|"fenceId"> & { fenceId?:string };
export type ArticleFence = RetconFence & { slug:string; stateSeq:number };

export function mintFence(input: FenceInput, previous?: RetconFence): RetconFence {
  const {supersededClaim,canonicalTruth,effectiveTurnSeq,visibility,entityRefs}=input;
  const fence = { supersededClaim,canonicalTruth,effectiveTurnSeq,visibility,entityRefs,fenceId:input.fenceId ?? previous?.fenceId ?? crypto.randomUUID(), revId:crypto.randomUUID() };
  if (!kernelValidators.retconFence.check(fence) || !normalizeSecretText(fence.supersededClaim) ||
      !fence.canonicalTruth.trim() || previous && !previous.retracted && previous.fenceId!==fence.fenceId)
    invalid("Invalid continuity change.");
  return fence;
}

// Literal tokens and the separator class are disjoint. Neither punctuation in a
// claim nor replacement metacharacters in the truth can become instructions.
function claimPattern(claim:string) {
  const tokens=claim.match(/[^\s\p{P}]+/gu);
  if (!tokens) return;
  const span=tokens.map(token=>token.replace(/[.*+?^${}()|[\]\\]/g,"\\$&")).join("[\\s\\p{P}]+");
  return new RegExp("(?<![^\\s\\p{P}])"+span+"(?![^\\s\\p{P}])","giu");
}

export function containsClaim(text:string, claim:string) {
  return claimPattern(claim)?.test(text) ?? false;
}

// Seek whole words in SQL before applying a page limit. The managed cluster
// uses the C locale, where smart quotes and dashes are outside [:punct:].
export function claimWords(sql:Db,value:Fragment) {
  return sql`(' '||btrim(regexp_replace(lower(${value}),'[[:space:][:punct:]“”‘’«»…—–]+',' ','g'))||' ')`;
}

// Keep marks around the whole claim. If only the first or last word was
// quoted or emphasized, its other delimiter is inside the replaced span.
const pairs=[["“","”"],["‘","’"],['"','"'],["'","'"],["«","»"],["(",")"],
  ["**","**"],["__","__"],["*","*"],["_","_"],["`","`"]];
function claimBounds(text:string,span:string,start:number) {
  let end=start+span.length;
  for (const [open,close] of pairs) {
    if (!text.endsWith(open,start) && !text.startsWith(close,end)) continue;
    const openings=span.split(open).length-1,closings=span.split(close).length-1;
    if (open===close ? openings%2===0 : openings===closings) continue;
    if (text.startsWith(close,end) && openings) end+=close.length;
    else if (text.endsWith(open,start) && closings) start-=open.length;
  }
  return {start,end};
}

// A sweep may explicitly align an entity match. Ordinary article/title reads
// need a textual match, and must never consume a Markdown block boundary.
export function applyContinuity(text:string,fences:readonly RetconFence[],alignEntity=false) {
  for (const f of fences) {
    if (f.retracted) continue;
    const pattern=claimPattern(f.supersededClaim);
    if (!pattern) continue;
    let matched=false,cursor=0,revised="";
    for (const match of text.matchAll(pattern)) {
      matched=true;
      const span=match[0],offset=match.index;
      if (span.includes("\n") && (/\n[ \t\r]*(?:\n|#|>|[-*+] )/u.test(span) ||
          /^ {0,3}#+\s/u.test(text.slice(text.lastIndexOf("\n",offset)+1,offset)))) continue;
      const {start,end}=claimBounds(text,span,offset);
      const truth=/[,;:]/u.test(text.charAt(end)) ? f.canonicalTruth.replace(/[.!?]$/u,"") : f.canonicalTruth;
      revised+=text.slice(cursor,start)+truth;
      cursor=end+Number(/[.!?]$/u.test(truth) && /[.!?]/u.test(text.charAt(end)));
    }
    if (cursor) text=revised+text.slice(cursor);
    else if ((matched || alignEntity) && !text.includes(f.canonicalTruth))
      text+="\n\n[Continuity: "+f.canonicalTruth+"]";
  }
  return text;
}

export function matchingRetcons(fences: readonly (RetconFence & {stateSeq?:number})[], literaryTurnSeq: number | null,
  entityIds: readonly string[], text: string, stateSeq?:number) {
  return fences.filter(f=>!f.retracted && (literaryTurnSeq!=null ? literaryTurnSeq<f.effectiveTurnSeq :
    stateSeq!=null && f.stateSeq!=null && stateSeq<=f.stateSeq) &&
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
export function fenceRows(sql: Db, s: WikiScope,allBranches=false,includeRetracted=false) {
  // The all-branches search has a different editorial cut for each hit.
  const local=allBranches ? sql`with lineage as (
    select branch_id,cut cap,(jsonb_array_length(sources)+1)::bigint hop from branches where branch_id=c.branch_id
    union all
    select e->>'branchId',least((e->>'maxStateSeq')::bigint,b.cut),n
    from branches b,jsonb_array_elements(b.sources) with ordinality a(e,n)
    where b.branch_id=c.branch_id and coalesce((e->>'fromStateSeq')::bigint,0)<=b.cut
  )` : sql``;
  // Unrelated article edits carry the same fence revision, not a new boundary.
  return sql`${local} select slug,retcon_fence,fence_state_seq from (
    select distinct on (a.slug) a.slug,a.retcon_fence,a.deleted,a.epistemic_tier,
      min(a.state_seq) over(partition by a.slug,a.retcon_fence->>'revId') as fence_state_seq
    from lineage l join rpe_v5.rpe_wiki_article a on a.branch_id=l.branch_id and a.state_seq<=l.cap
    where a.world_id=${s.worldId} and a.slug in (
      select w.slug from lineage x join rpe_v5.rpe_wiki_article w on w.branch_id=x.branch_id
      where w.world_id=${s.worldId} and w.state_seq<=x.cap and w.retcon_fence is not null)
    order by a.slug,l.hop desc,a.state_seq desc
  ) current where epistemic_tier='objective_truth' and retcon_fence is not null
    and ${includeRetracted ? sql`(not deleted or retcon_fence->>'retracted'='true')` :
      sql`not deleted and retcon_fence->>'retracted' is distinct from 'true'`}`;
}

export async function readRetconFences(sql: Db, s: WikiScope, asOfStateSeq?:number, all=false) {
  const v=viewer(s);
  if (!v.omniscient) return [];
  const fences:ArticleFence[]=[];
  for (;;) {
    const rows=await sql`with ${lineage(sql,s,v,asOfStateSeq)}
      select * from (${fenceRows(sql,s,false,all)}) f where slug>${fences.at(-1)?.slug ?? ""} order by slug limit 200`;
    for (const row of rows) fences.push({...row.retcon_fence,slug:row.slug,stateSeq:Number(row.fence_state_seq)});
    if (rows.length<200) return fences;
  }
}

export async function checkRetconFence(sql:Db, s:WikiScope, q:{
  claimSummary:string; proposedName?:string; entityRefs?:readonly string[]; asOfStateSeq?:number;
}) {
  const hit=(await readRetconFences(sql,s,q.asOfStateSeq)).find(f=>!f.retracted &&
    (!q.entityRefs?.length || !f.entityRefs.length || f.entityRefs.some(id=>q.entityRefs!.includes(id))) &&
    containsClaim(q.claimSummary,f.supersededClaim));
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
