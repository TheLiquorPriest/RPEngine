// CORE §§5.2–3, 6.1, 6.4. One player mandate and one cast budget for every transport.
import type { Sql } from "postgres";
import { compile, obj, str } from "@earendil-works/pi-schema";
import { effective, readCut } from "../../kernel/cow/read";
import type { FiveChannelInput, TurnWorkflowKind, UnderstudyMode } from "../../kernel/types";
import { lineage, seatRow } from "../../minds/tiers/access";
import type { CastSpeaker } from "../prose";
import { problem, type Beat, type BranchRef, type DB } from "./store";

export type PlayerInput={seatId:string;channels:FiveChannelInput;placeId?:string};
export type Participant=CastSpeaker & {placeId?:string;human:boolean;mode:UnderstudyMode;tier:string;
  role:"understudy"|"character"|"ensemble";persona?:{observableIdentity:string;privateBackstory:string}};
export const budget={line:[1,2],scene:[3,8],production:[6,24],skip:[2,8],ruling:[0,2]} as const satisfies
  Record<TurnWorkflowKind,readonly [number,number]>;
export const mindContract=obj({interiorThought:str(),sensoryReaction:str()});
const mind=compile(mindContract);
export function violation():never { throw problem("player_agency_violation",409); }
export function mindReply(text:string) {
  let answer:unknown;
  try { answer=JSON.parse(text); } catch { violation(); }
  if (!mind.check(answer) || Object.keys(answer).length!==2) violation();
  return answer;
}
export function withinIntent(intent:string | undefined,action:string) {
  const plain=(s:string)=>s.normalize("NFC").trim().replace(/^[“"]|[”"]$/g,"").trim();
  if (!intent || !plain(action) || !intent.split("\n").some(line=>plain(line)===plain(action))) violation();
}
export async function roster(sql:DB,ref:BranchRef,places:readonly string[],ids:readonly string[],asOfStateSeq?:number) {
  const cut=await readCut(sql,{worldId:ref.worldId,branchId:ref.branchId,asOfStateSeq});
  const cast:Participant[]=[];
  for (;;) {
  const rows=await sql`WITH ${lineage(sql,cut)}
    SELECT e.entity_id,e.canonical_name,e.human_handle,e.place_id,s.speaker_color_oklch,s.seat_tier,s.player_persona,
      coalesce(s.understudy_mode,'off') AS mode,coalesce(e.state_json#>>'{attributes,pov}'='true',false)
      OR e.state_json#>>'{attributes,playing}'='user' OR s.player_persona IS NOT NULL OR s.understudy_mode<>'off'
      OR EXISTS(SELECT 1 FROM rpe_v5.rpe_seat_grant g WHERE g.world_id=${ref.worldId}
        AND g.branch_id=ANY(${[ref.branchId,ref.branchId.slice(ref.branchId.indexOf(":")+1)]}::text[])
        AND g.seat_id=e.entity_id AND g.revoked_at IS NULL AND (g.expires_at IS NULL OR g.expires_at>${Date.now()})) AS human
    FROM (${effective(sql,cut,{kind:"person"})}) e LEFT JOIN LATERAL (${seatRow(sql,sql`e.entity_id`)}) s ON true
    WHERE NOT e.deleted AND (e.place_id=ANY(${places}::text[]) OR e.entity_id=ANY(${ids}::text[]))
      AND e.entity_id>${cast.at(-1)?.entityId ?? ""}
    ORDER BY e.entity_id LIMIT 200`;
  cast.push(...rows.map((r):Participant=>({entityId:r.entity_id,canonicalName:r.canonical_name,humanHandle:r.human_handle,
    speakerColor:r.speaker_color_oklch ?? undefined,placeId:r.place_id ?? undefined,human:!!r.human,mode:r.mode,
    tier:r.seat_tier,persona:r.player_persona,role:r.human?"understudy":r.seat_tier==="ensemble_member"?"ensemble":"character"})));
    if (rows.length<200) return cast;
  }
}
export async function directiveDefault(sql:Sql,ref:BranchRef) {
  const cut=await readCut(sql,ref);
  const [row]=await sql`WITH ${lineage(sql,cut)}
    SELECT w.default_posture_mode='book_showrun' OR NOT (EXISTS(
      SELECT 1 FROM (${effective(sql,cut,{kind:"person"})}) e LEFT JOIN LATERAL (${seatRow(sql,sql`e.entity_id`)}) s ON true
      WHERE NOT e.deleted AND (e.state_json#>>'{attributes,pov}'='true' OR e.state_json#>>'{attributes,playing}'='user'
        OR s.player_persona IS NOT NULL OR s.understudy_mode<>'off'))
      OR EXISTS(SELECT 1 FROM rpe_v5.rpe_seat_grant g WHERE g.world_id=w.world_id AND g.revoked_at IS NULL
        AND (g.expires_at IS NULL OR g.expires_at>${Date.now()}) AND g.branch_id=ANY(${[ref.branchId,
          ref.branchId.slice(ref.branchId.indexOf(":")+1)]}::text[]))) AS directive
      FROM rpe_v5.rpe_world w WHERE w.world_id=${ref.worldId} LIMIT 1`;
  return !!row.directive;
}
export function agency(beat:Beat,cast:readonly Participant[],players:readonly PlayerInput[],consulted:ReadonlySet<string>,
  submitted?:Beat) {
  const check=(id:string,action:string,channel:"speech"|"action")=>{
    const seat=cast.find(p=>p.entityId===id);
    if (channel==="speech" && submitted?.playerSeatId===id && submitted.prose===beat.prose) return;
    if (seat?.human || players.some(p=>p.seatId===id)) {
      if (!seat || seat.mode==="off" || seat.mode==="mind") violation();
      if (seat.mode==="spirit") withinIntent(players.find(p=>p.seatId===id)?.channels[channel],action);
      beat.playedBy="understudy";
    }
    if (!consulted.has(id) && (!seat?.human || seat.mode!=="free" || beat.mode==="told")) violation();
  };
  for (const span of beat.speakerSpans ?? []) check(span.speakerEntityId,beat.prose.slice(span.start,span.end),"speech");
  for (const m of [...beat.mutations ?? [],...attributedMutations(beat.receipts)]) check(m.actorId,m.action,"action");
}

// Mechanical receipts can come from a resolution or a host tool. Only an
// attributed act binds its actor. Being a target of another seat is not an act.
export function attributedMutations(receipts:unknown) {
  const result:{actorId:string;action:string}[]=[];
  if (!Array.isArray(receipts)) return result;
  for (const receipt of receipts) {
    if (!receipt || typeof receipt!=="object") continue;
    const kind=String(receipt.opKind ?? receipt.op_kind ?? receipt.kind ?? "");
    if (!/^(?:pose[._]|physical[._]|item[._]|asset[._]|belongings[._]|move$|transfer$|concession$)/.test(kind)) continue;
    const actor=receipt.actorEntityId ?? receipt.actorId ?? receipt.actorSeat ?? receipt.actor_seat;
    if (typeof actor!=="string" || !actor) violation();
    result.push({actorId:actor.replace(/^(?:character|understudy|ensemble):/,""),
      action:String(receipt.action ?? receipt.wordedSummary ?? receipt.worded_summary ?? kind)});
  }
  return result;
}
