// CORE §§7.2, 8.4. One row per seat and beat. Concurrent opens survive a late statistics update.
import type { TransactionSql } from "postgres";
import { applyContinuity, readRetconFences } from "../compiler/fences";
import { entryEnabled, revisions, suppressedLegacy, unboundLegacy, visibleDoc, worldBookDisclaimer } from "../compiler/articles";
import { compileWikiArticle } from "../compiler";
import { atomic, lineage, castRole, missing, seatKeys, SeatForbiddenError, viewer, visibleTier, type Db, type WikiScope } from "../search/scope";

interface SeatKey {
  worldId:string;
  branchId:string;
  turnSeq:number;
  takeId:string;
  beatIndex:number;
  seatId:string;
}
export interface SeatContextTrace extends SeatKey {
  stateSeq:number;
  seatRole:string;
  zoneHashes:object;
  zoneTokens:object;
  cacheHitRatio?:number;
  cacheBreakCause?:string | null;
  rememberedSlugs:readonly string[];
  enteredOrUpdatedSlugs:readonly string[];
  availableOpenedSlugs?:readonly string[];
  availableUnopenedSlugs:readonly string[];
  withheldItems:readonly unknown[];
}
export async function recordSeatContextTrace(tx:TransactionSql,t:SeatContextTrace) {
  const opened=[...new Set(t.availableOpenedSlugs)];
  const unopened=[...new Set(t.availableUnopenedSlugs)].filter(k=>!opened.includes(k));
  await tx`insert into rpe_v5.rpe_turn_seat_context_trace as prior
    (world_id,branch_id,state_seq,literary_turn_seq,take_id,beat_index,seat_id,seat_role,zone_hashes,zone_tokens,
      cache_hit_ratio,cache_break_cause,remembered_slugs,entered_or_updated_slugs,available_opened_slugs,available_unopened_slugs,withheld_items)
    values(${t.worldId},${t.branchId},${t.stateSeq},${t.turnSeq},${t.takeId},${t.beatIndex},${t.seatId},${t.seatRole},
      ${JSON.stringify(t.zoneHashes)}::text::jsonb,${JSON.stringify(t.zoneTokens)}::text::jsonb,${t.cacheHitRatio ?? 0},
      ${t.cacheBreakCause ?? null},${[...t.rememberedSlugs]}::text[],${[...t.enteredOrUpdatedSlugs]}::text[],
      ${opened}::text[],${unopened}::text[],${JSON.stringify(t.withheldItems)}::text::jsonb)
    on conflict(world_id,branch_id,literary_turn_seq,take_id,beat_index,seat_id) do update set
      state_seq=excluded.state_seq,seat_role=excluded.seat_role,zone_hashes=excluded.zone_hashes,zone_tokens=excluded.zone_tokens,
      cache_hit_ratio=excluded.cache_hit_ratio,cache_break_cause=excluded.cache_break_cause,
      remembered_slugs=excluded.remembered_slugs,entered_or_updated_slugs=excluded.entered_or_updated_slugs,
      available_opened_slugs=array(select distinct k from unnest(prior.available_opened_slugs||excluded.available_opened_slugs) k),
      available_unopened_slugs=array(select k from unnest(excluded.available_unopened_slugs) k
        where not k=any(prior.available_opened_slugs)),withheld_items=excluded.withheld_items`;
}

export async function markCanonSlugOpened(tx:TransactionSql,t:SeatKey & {slug:string}) {
  const result=await tx`update rpe_v5.rpe_turn_seat_context_trace set
    available_unopened_slugs=array_remove(available_unopened_slugs,${t.slug}),
    available_opened_slugs=case when ${t.slug}=any(available_opened_slugs) then available_opened_slugs
      else array_append(available_opened_slugs,${t.slug}) end
    where world_id=${t.worldId} and branch_id=${t.branchId} and literary_turn_seq=${t.turnSeq}
      and take_id=${t.takeId} and beat_index=${t.beatIndex} and seat_id=${t.seatId}
      and (${t.slug}=any(available_unopened_slugs) or ${t.slug}=any(available_opened_slugs))`;
  return result.count===1;
}

export async function readCanonArticleForSeat(sql:Db,s:WikiScope,q:{
  slug:string; asOfStateSeq?:number; seatId?:string; turnSeq?:number; takeId?:string; beatIndex?:number;
}) {
  return atomic(sql,async tx=>{
    const v=viewer(s);
    if (!v.omniscient && q.seatId && !seatKeys(q.seatId).some(id=>seatKeys(v.seat).includes(id)))
      throw new SeatForbiddenError();
    const seatId=q.seatId ?? v.seat;
    // A live trace records the pending commit, one state beyond the caller's
    // read cut. Standing reads must not mark an unrelated previous take.
    const [trace]=seatId && (q.takeId || q.turnSeq!=null) ? await tx`select seat_role,literary_turn_seq,take_id,beat_index
      from rpe_v5.rpe_turn_seat_context_trace where world_id=${s.worldId} and branch_id=${s.branchId}
      and seat_id=${seatId} ${q.takeId || q.asOfStateSeq==null ? tx`` : tx`and state_seq<=${q.asOfStateSeq}`}
      ${q.turnSeq==null ? tx`` : tx`and literary_turn_seq=${q.turnSeq}`}
      ${q.takeId ? tx`and take_id=${q.takeId}` : tx``}
      ${q.beatIndex==null ? tx`` : tx`and beat_index=${q.beatIndex}`}
      order by state_seq desc,literary_turn_seq desc,beat_index desc limit 1 for update` : [];
    // A historical handle can only narrow the running seat's authority.
    // Check both roles so a stale high-privilege trace cannot widen a tool.
    const cast=castRole(s.seatRole) || castRole(trace?.seat_role) || castRole(seatId);
    const scope=cast ? {...s,viewerSeatId:v.seat || seatId,veilState:"down" as const} : s;
    const lens=viewer(scope);
    const doc=await compileWikiArticle(tx,scope,{slugOrHandle:q.slug,
      asOfStateSeq:q.asOfStateSeq,lens:lens.omniscient ? "omniscient" : "spoiler_safe"});
    const [info]=await tx`with ${lineage(tx,scope,lens,doc.asOfStateSeq)},
      latest as (${revisions(tx,scope,tx`a.slug=${doc.slug} or a.public_slug=${doc.slug}`)})
      select native_activation,legacy_trigger_facet,${suppressedLegacy(tx,scope)} suppressed
      from latest where ${visibleDoc(tx,lens)} and ${entryEnabled(tx)}
        ${trace ? tx`and ${visibleTier(tx,{...lens,seatRole:trace.seat_role})}` : tx``}
        and state_seq=${doc.stateSeq} and
        ${lens.omniscient ? tx`slug` : tx`coalesce(public_slug,slug)`}=${doc.slug} limit 1`;
    if (!info || info.suppressed) missing();
    const stamp=unboundLegacy(info.native_activation,info.legacy_trigger_facet)
      ? await worldBookDisclaimer(tx,scope,doc.asOfStateSeq) : undefined;
    // Remembered and newly written articles need no available-on-request entry.
    if (trace) await markCanonSlugOpened(tx,{worldId:s.worldId,branchId:s.branchId,seatId,slug:doc.slug,
      turnSeq:Number(trace.literary_turn_seq),takeId:trace.take_id,beatIndex:trace.beat_index});
    const fences=await readRetconFences(tx,scope,doc.asOfStateSeq);
    return {slug:doc.slug,title:applyContinuity(doc.title,fences),markdown:[stamp,applyContinuity(doc.markdown,fences)].filter(Boolean).join("\n\n"),
      ...(stamp && {rank:2}),
      epistemicTier:doc.epistemicTier,
      stateSeq:doc.stateSeq,asOfStateSeq:doc.asOfStateSeq,opened:true};
  });
}
