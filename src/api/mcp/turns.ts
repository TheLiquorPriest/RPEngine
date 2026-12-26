// API §§3, 3.5, 13.2. Read live deltas from the session event page, never
// the truncated activity preview. Resolve usage and friction on the winning take.
import { obj, opt } from "@earendil-works/pi-schema";
import { turnAt } from "../../pipeline/phase-a/store";
import { branch, conflict, id, invalid, one, page, ref, seq, shortId, wire, type Context, type Route } from "../server/wire";
import { change, checked, fields, inverse, schemaFor, usingRoute, type Write } from "./actions";

type Seat = {seatId:string;role:string;status:string};
type Board = {headEventSeq:number;view:{seats:Seat[];runEnvelope?:{takeId:string;turnSeq:number;pathEpoch:number;beatIndex:number}}};
const author = (seat: Seat) => seat.seatId==="lead" || seat.seatId==="author" || seat.role==="Author";

export async function liveTurn(routes: Route[], c: Context, q: {afterEventSeq?:number;limit?:number}) {
  const board = await usingRoute(routes,c,"/live") as Board;
  const {seats,runEnvelope} = board.view;
  const stream = await usingRoute(routes,c,"/live/events",{afterEventSeq:q.afterEventSeq ?? 0,...q.limit && {limit:q.limit}});
  const events = stream.events as {eventSeq:number}[];
  const active = seats.filter(s=>!author(s) && !["idle","done"].includes(s.status));
  return {runEnvelope,turnSeq:runEnvelope?.turnSeq,author:seats.find(author),activeSeats:active,...stream,
    nextAfterEventSeq:events.at(-1)?.eventSeq ?? stream.headEventSeq};
}

export async function forensics(c: Context, q: { turnSeq:number; cursor?:string; limit?:number }) {
  const {sql} = c, limit = q.limit ?? 50;
  const take = one(await sql`with ${turnAt(sql,{...ref(c),turnSeq:q.turnSeq})}
    select k.take_id,k.created_at::float8 as "createdAt",k.provenance->'startClock' as "startClock",
      k.provenance->'endClock' as "endClock",k.provenance->'elapsedMs' as "elapsedMs",totals.*,friction.rows
    from chosen t join rpe_v5.rpe_chronicle_take k using(world_id,branch_id,turn_seq)
    cross join lateral (
      select count(*)::int as "totalCalls",sum((call->>'durationMs')::float8) as "callDurationMs",
        min((call->>'timestamp')::float8) filter (where jsonb_typeof(call->'timestamp')='number') as "firstCallAt",
        max((call->>'timestamp')::float8) filter (where jsonb_typeof(call->'timestamp')='number') as "lastCallAt",
        sum((call->>'weightedTokens')::float8) as "weightedTokens",avg((call->>'cacheHitRatio')::float8) as "cacheHitRatio",
        sum(coalesce(u->>'input',u->>'inputTokens')::float8) as input,
        sum(coalesce(u->>'output',u->>'outputTokens')::float8) as output,
        sum(coalesce(u->>'reasoning',u->>'reasoningTokens')::float8) as reasoning,
        sum(coalesce(u->>'cacheRead',u->>'cacheReadTokens')::float8) as "cacheRead",
        sum(coalesce(u->>'cacheWrite',u->>'cacheWriteTokens')::float8) as "cacheWrite"
      from jsonb_array_elements(k.provenance->'calls') call
      cross join lateral (select coalesce(call->'usage',call) u) usage
    ) totals
    cross join lateral (
      select coalesce(jsonb_agg(f order by f.friction_id),'[]'::jsonb) as rows from (
        select e.* from lineage l join rpe_v5.rpe_engine_friction e on e.world_id=l.wid and e.branch_id=l.bid
        where e.literary_turn_seq=${q.turnSeq} and e.state_seq<=l.cap
          ${q.cursor ? sql`and e.friction_id>${q.cursor}` : sql``}
        order by e.friction_id limit ${limit+1}
      ) f
    ) friction where k.take_id=t.active_take_id limit 1`);
  const {rows,take_id,createdAt,startClock,endClock,elapsedMs,callDurationMs,firstCallAt,lastCallAt,...tokens} = take;
  const timing = {createdAt,startClock,endClock,elapsedMs,callDurationMs,firstCallAt,lastCallAt};
  return {turnSeq:q.turnSeq,takeId:take_id,timing,tokens,
    friction:rows.slice(0,limit).map(wire),nextCursor:rows.length>limit ? rows[limit-1].friction_id : null};
}

export const liveAsk = obj({afterEventSeq:opt(seq),limit:page.limit});
export const forensicAsk = obj({turnSeq:seq,cursor:page.cursor,limit:page.limit});
export function turnWrites(routes: Route[]): Write[] {
  const send = branch+"/turns/send", steer = branch+"/live/steers", hand = branch+"/live/hand-back";
  const writes: Write[] = [{
    name:"turns.send_turn",description:"Submit a turn at the observed branch revision. Acceptance starts work asynchronously.",
    schema:fields(schemaFor(routes,send,"POST"),{},["async"]),
    async prepare(c,args,h) {
      if (!args.rawInput && !args.channels && !(args.attachmentMediaHashes as string[]|undefined)?.length) invalid();
      return change("Send a new turn in "+shortId(c.b)+".","Story","Through turn "+h.cut.asOfTurnSeq,args,
        checked(routes,c,send,{...args,async:true},"POST"));
    },
  }];
  for (const handBack of [false,true]) writes.push({
    name:handBack ? "turns.hand_back_live_turn":"turns.steer_live_turn",
    description:handBack ? "Hand back after the current beat." : "Send an addressed steer to the observed turn.",
    schema:handBack ? schemaFor(routes,hand,"POST",obj({opId:opt(id)})) : schemaFor(routes,steer,"POST"),
    async prepare(c,args) {
      const {view,headEventSeq} = await usingRoute(routes,c,"/live") as Board;
      const current = view.runEnvelope ?? invalid("There is no active turn.");
      if (Number(args.observedEventSeq)>headEventSeq) conflict();
      const {turnSeq,takeId,pathEpoch,beatIndex} = current;
      const summary = handBack ? "Hand back turn "+turnSeq+" after this beat." : "Steer turn "+turnSeq+".";
      const plan = change(summary,"Turn "+turnSeq,"Beat "+beatIndex,handBack ? {action:summary,...args} : args,
        checked(routes,c,handBack ? hand:steer,args,"POST"),handBack ? undefined :
          result=>["waiting_to_send","held_at_seat"].includes(String(result.status)) ?
            inverse(c,"/live/steers/"+args.opId,"DELETE",{}) : undefined);
      return {...plan,binding:{turnSeq,takeId,pathEpoch,beatIndex}};
    },
  });
  return writes;
}
