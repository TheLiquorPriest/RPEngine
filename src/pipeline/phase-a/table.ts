// CORE §6.3, API §3. The empty seat (never a valid actor id) is the round's roster.
// Its successor and the literary turn commit under the same branch lock.
import type { Sql, TransactionSql } from "postgres";
import type { FiveChannelInput } from "../../kernel/types";
import { sensoryDescription } from "../../minds/membrane";
import { parseFiveChannelInput } from "../prose";
import { perceived, type Beat, json, lockBranch, problem, type BranchRef, type DB } from "./store";
import { roster } from "../company/workflows";

export type TableMode="free_form"|"turn_order"|"simultaneous_collect";
type Staged={seatId:string;rawInput:string;channels:FiveChannelInput;ready:boolean;submittedAt:number};
export type TableRound={mode:TableMode;roundSeq:number;turnOrderSeatIds:string[];staged:Staged[]};
export async function readTable(sql:DB,ref:BranchRef):Promise<TableRound> {
  const rows:import("postgres").Row[]=[];
  for (;;) {
  const page=await sql`SELECT b.vtt_turn_mode,s.* FROM rpe_v5.rpe_branch b
    LEFT JOIN LATERAL (SELECT round_seq FROM rpe_v5.rpe_table_turn_staging r WHERE r.world_id=b.world_id AND
      r.branch_id=b.branch_id ORDER BY round_seq DESC LIMIT 1) latest ON true
    LEFT JOIN rpe_v5.rpe_table_turn_staging s ON s.world_id=b.world_id AND s.branch_id=b.branch_id
      AND s.round_seq=latest.round_seq WHERE b.world_id=${ref.worldId} AND b.branch_id=${ref.branchId}
      AND (${rows.at(-1)?.seat_id ?? null}::text IS NULL OR s.seat_id>${rows.at(-1)?.seat_id ?? null})
    ORDER BY s.seat_id LIMIT 200`;
    rows.push(...page);
    if (page.length<200) break;
  }
  if (!rows.length) throw problem("not_found",404);
  const turnOrderSeatIds=[...new Set<string>(rows.find(s=>s.seat_id==="")?.parsed_channels.turnOrderSeatIds ?? [])];
  const staged=rows.filter(s=>s.seat_id).map(s=>({seatId:String(s.seat_id),rawInput:s.raw_input,
    channels:s.parsed_channels,ready:s.ready,submittedAt:Number(s.submitted_at)}));
  const order=new Map(turnOrderSeatIds.map((id,i)=>[id,i]));
  staged.sort((a,b)=>(order.get(a.seatId) ?? Infinity)-(order.get(b.seatId) ?? Infinity) || a.submittedAt-b.submittedAt);
  return {mode:rows[0].vtt_turn_mode,roundSeq:Number(rows[0].round_seq ?? 1),turnOrderSeatIds,staged};
}
// One ordered move per resolved round. Toggling Ready never transfers
// the turn. The branch transaction advances the round only on commit.
export function canStage(round:TableRound,seatId:string) {
  const order=round.turnOrderSeatIds;
  return round.mode!=="turn_order" || order.length>0 && order[(round.roundSeq-1)%order.length]===seatId;
}

// CORE §§6.3, 15.3. Preserve submission order at a simultaneous table.
// Each listener gets only their personal sensory projection of each move.
export function witnessedMoves(parts:readonly Beat[],actorId:string) {
  return parts.flatMap(part=>(part.witnesses ?? []).filter(w=>w.actorId===actorId)
    .map(w=>sensoryDescription(perceived(w),w.clarity))).filter(Boolean);
}

export function tableView(round:TableRound,open:boolean,seatId?:string) {
  return {...round,staged:round.staged.map(s=>open || seatId===s.seatId ? s :
    {seatId:s.seatId,ready:s.ready,submittedAt:s.submittedAt})};
}
async function save(tx:TransactionSql,ref:BranchRef,round:TableRound,seat?:Staged) {
  await tx`INSERT INTO rpe_v5.rpe_table_turn_staging
      (world_id,branch_id,round_seq,seat_id,mode,raw_input,parsed_channels,ready,submitted_at)
    VALUES (${ref.worldId},${ref.branchId},${round.roundSeq},${seat?.seatId ?? ""},${round.mode},${seat?.rawInput ?? ""},
      ${json(tx,seat?.channels ?? {turnOrderSeatIds:round.turnOrderSeatIds})},${seat?.ready ?? false},${Date.now()})
    ON CONFLICT(world_id,branch_id,round_seq,seat_id) DO UPDATE SET mode=excluded.mode,raw_input=excluded.raw_input,
      parsed_channels=excluded.parsed_channels,ready=excluded.ready,submitted_at=excluded.submitted_at`;
}
export async function updateTable(sql:Sql,ref:BranchRef,q:{mode:TableMode;turnOrderSeatIds?:string[]} |
  {seatId:string;rawInput?:string;channels?:FiveChannelInput;ready:boolean;roundSeq?:number}) {
  return sql.begin(async tx=>{
    await lockBranch(tx,ref);
    const round=await readTable(tx,ref);
    if (!("mode" in q) && !canStage(round,q.seatId)) throw problem("conflicts_unresolved",409);
    const ids="mode" in q ? [...new Set(q.turnOrderSeatIds ?? round.turnOrderSeatIds)] : [q.seatId];
    if (ids.length && (await roster(tx,ref,[],ids)).length!==ids.length) throw problem("schema_invalid");
    if ("mode" in q) {
      if (q.mode==="turn_order" && !ids.length) throw problem("schema_invalid");
      await tx`UPDATE rpe_v5.rpe_branch SET vtt_turn_mode=${q.mode} WHERE world_id=${ref.worldId} AND branch_id=${ref.branchId}`;
      await save(tx,ref,{...round,mode:q.mode,turnOrderSeatIds:ids});
    } else {
      if (q.roundSeq!=null && q.roundSeq!==round.roundSeq) throw problem("conflicts_unresolved",409);
      const last=round.staged.find(s=>s.seatId===q.seatId);
      const keep=q.rawInput==null && !q.channels;
      const rawInput=q.rawInput ?? (keep && last ? last.rawInput : "");
      const channels=parseFiveChannelInput(rawInput,keep ? last?.channels : q.channels).channels;
      if (q.ready && !Object.values(channels).some(v=>v.trim())) throw problem("schema_invalid");
      await save(tx,ref,round,{seatId:q.seatId,ready:q.ready,rawInput,channels,submittedAt:Date.now()});
    }
    return readTable(tx,ref);
  });
}
export async function advanceRound(tx:TransactionSql,ref:BranchRef,round:TableRound) {
  if (JSON.stringify(await readTable(tx,ref))!==JSON.stringify(round)) throw problem("conflicts_unresolved",409);
  const next={...round,roundSeq:round.roundSeq+1};
  await save(tx,ref,next);
  for (const waiting of round.staged) if (!waiting.ready || !canStage(round,waiting.seatId)) await save(tx,ref,next,waiting);
}
