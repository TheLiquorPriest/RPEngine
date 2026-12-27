// CORE §§5.2–3, 6.1, 6.4. Declarative company plans, workflow obligations and player authority.
import type { Sql } from "postgres";
import { phaseASeats } from "../seats";
import { portrayalModeSchema, thresholdClassSchema } from "../../kernel/types";
import { compile, obj, str, opt, arr, bool, num, int, oneOf } from "@earendil-works/pi-schema";
import { parseFrontmatter } from "rp-harness";
import { parseWorkflow, workflowPath as validPath } from "../../guidance/workflows";
import { effective, readCut } from "../../kernel/cow/read";
import type { FiveChannelInput, UnderstudyMode } from "../../kernel/types";
import { lineage, seatRow } from "../../minds/tiers/access";
import { extractAndStripThoughtSpans, parseFiveChannelInput, type CastSpeaker } from "../prose";
import { problem, type Beat, type BranchRef, type DB } from "../phase-a/store";

export type PlayerInput={seatId:string;channels:FiveChannelInput;placeId?:string;quotedSpeech?:boolean};
export type Participant=CastSpeaker & {placeId?:string;human:boolean;mode:UnderstudyMode;tier:string;ensembleGroupId?:string|null;castLineTrusted?:boolean;triggers?:SpiritHardHaltTrigger[];
  role:"understudy"|"character"|"ensemble";persona?:{observableIdentity:string;privateBackstory:string}};
export const mindContract=obj({interiorThought:str(),sensoryReaction:str()});
const mind=compile(mindContract);
export function violation():never { throw problem("player_agency_violation",409); }
export function mindReply(text:string) {
  let answer:unknown;
  try { answer=JSON.parse(text); } catch { violation(); }
  if (!mind.check(answer) || Object.keys(answer).length!==2) violation();
  return answer;
}
// Quoted speech is a commitment to words. The surrounding direction is
// an intent, not a script. Never turn a negated act into permission for it.
export function quotedSpeech(rawInput:string|undefined,channels:FiveChannelInput) {
  return !!(rawInput && channels.speech && parseFiveChannelInput(rawInput).channels.speech===channels.speech);
}
export function playerIntent(player?:PlayerInput) {
  const {speech,action}=player?.channels ?? {};
  const quoted=player?.quotedSpeech;
  return [quoted && speech ? speech.split("\n").map(line=>'"'+line+'"').join("\n") : speech,action].filter(Boolean).join("\n");
}
const consequences={
  agree:/\b(?:y(?:es|eah)|agreed?|agrees|agreeing|accept(?:s|ed|ing)?|consent(?:s|ed|ing)?|assent(?:s|ed|ing)?|deal done|(?:we|you) have a deal|it(?:'s| is) a deal|i(?:'m| am) in|take the (?:deal|offer)|count me in)\b/g,
  sign:/\b(?:sign(?:s|ed|ing)?|affix(?:es|ed|ing)? (?:my |the )?signature)\b/g,
  transfer:/\b(?:hand(?:s|ed|ing)? (?:(?:\w+ ){0,4}over|(?:him|her|them|you|my|the|our|his|their)\b)|(?:it's|they're|it is) yours|take my|giv(?:e[sn]?|ing)|gave|transfer(?:s|red|ring)?|deliver(?:s|ed|ing)?|pay(?:s|ing)?|paid|sell(?:s|ing)?|sold|turn(?:s|ed|ing)? over)\b/g,
  surrender:/\b(?:surrender(?:s|ed|ing)?|conced(?:e[sd]?|ing)|yield(?:s|ed|ing)?|forfeit(?:s|ed|ing)?|relinquish(?:es|ed|ing)?|give up)\b/g,
  disclose:/\b(?:confess(?:es|ed|ing)?|admit(?:s|ted|ting)?|reveal(?:s|ed|ing)?|disclos(?:e[sd]?|ing)|tell (?:you|them) (?:everything|the truth))\b/g,
  oath:/\b(?:promis(?:e[sd]?|ing)|swear(?:s|ing)?|swore|vow(?:s|ed|ing)?|pledg(?:e[sd]?|ing)|oath|my word)\b/g,
  attack:/\b(?:attack(?:s|ed|ing)?|assault(?:s|ed|ing)?|strik(?:es?|ing)|struck|hit(?:s|ting)?|stab(?:s|bed|bing)?|shoot(?:s|ing)?|shot|punch(?:es|ed|ing)?|kill(?:s|ed|ing)?|lung(?:e[sd]?|ing)|open fire)\b/g,
};
const refusal=/\b(?:no(?: thanks| thank you)?|nay|declin(?:e[sd]?|ing)|refus(?:e[sd]?|ing)|reject(?:s|ed|ing)?|pass(?:es|ed|ing)?(?: on)?|turn (?:it |them )?down|rather not|withh(?:old(?:s|ing)?|eld)|keep (?:my|the|it)|not interested|will not|won't|can't|cannot)\b/;
const silence=/\b(?:silen(?:t|ce)|quiet|say(?:s|ing)? nothing|said nothing|no reply|without (?:speaking|a word)|wordless(?:ly)?)\b/;
const retreat=/\b(?:retreat(?:s|ed|ing)?|withdraw(?:s|ing)?|withdrew|(?:step|back|walk|pull)(?:s|ped|ked|led|ping|king|ling)? (?:away|back)|flee|fled|fall back)\b/;
const negative=/\b(?:not|never|without|cannot|won't|can't|don't|doesn't|didn't|wouldn't|shouldn't|refus(?:e[sd]?|ing) to|declin(?:e[sd]?|ing) to)(?: \w+){0,3} $/;
function mandate(text:string) {
  const acts=new Set<string>();
  const reversed=/\b(?:not|never|don't|won't|can't|cannot|didn't) (?:refuse|reject|decline|withhold|pass on)\b/.test(text);
  let declines=!reversed && refusal.test(text);
  if (reversed) acts.add("agree");
  for (const [kind,pattern] of Object.entries(consequences)) {
    for (const match of text.matchAll(pattern)) {
      const prefix=text.slice(Math.max(0,match.index-64),match.index).split(/\b(?:but|then|and|instead)\b/).at(-1)!;
      if (negative.test(prefix) || /\bno $/.test(prefix)) declines=true;
      else acts.add(kind);
    }
  }
  return {acts,declines,silent:silence.test(text),withdraws:retreat.test(text)};
}
export function withinIntent(intent:string | undefined,action:string) {
  const clean=(s:string)=>s.normalize("NFC").toLowerCase().replaceAll("’","'").replace(/[ \t]+/g," ").trim();
  const words=(s:string)=>s.match(/[\p{L}\p{N}']+/gu)?.join(" ") ?? "";
  const source=clean(intent ?? ""),reply=clean(action);
  if (!words(source) || !words(reply)) violation();
  const spoken=" "+words(reply)+" ";
  let cursor=0;
  for (const quote of source.matchAll(/"([^"]+)"|“([^”]+)”/gu)) {
    const line=words(quote[1] ?? quote[2]);
    const at=spoken.indexOf(" "+line+" ",cursor);
    if (!line || at<0 || /\b(?:not|never|won't|can't|don't) $/.test(spoken.slice(0,at+1))) violation();
    cursor=at+line.length+1;
  }
  const requested=mandate(source),actual=mandate(reply);
  for (const act of actual.acts) if (!requested.acts.has(act)) violation();
  if (actual.acts.has("transfer") || actual.acts.has("surrender")) {
    const assets=/\b(?:\d+(?:[.,]\d+)?|coins?|gold|silver|keys?|rings?|weapons?|swords?|deeds?|estates?|land|everything|all)\b/g;
    const authorized=new Set(source.match(assets));
    if (reply.match(assets)?.some(asset=>!authorized.has(asset))) violation();
  }
  if ((actual.declines || actual.withdraws || actual.silent) && !requested.declines && !requested.silent && !requested.withdraws) violation();
  if (requested.silent && !actual.silent || requested.withdraws && !actual.withdraws && !actual.declines) violation();
  if (requested.declines && !actual.declines && !actual.silent && !actual.withdraws && !cursor) violation();
  if (cursor || actual.acts.size || actual.declines || actual.silent || actual.withdraws) return;
  // A neutral description still needs a positive link to the declared act.
  const negation=/\b(?:not|never|without|don't|didn't|doesn't|wouldn't|shouldn't)\b/;
  if (negation.test(source)!==negation.test(reply)) violation();
  const terms=new Set(words(source).split(" "));
  if (!words(reply).split(" ").some(w=>terms.has(w) && !/^(?:i|a|an|the|my|to|and|of|it|in|on|you|he|she|they)$/.test(w))
    && words(source)!==words(reply)) violation();
}
export async function roster(sql:DB,ref:BranchRef,places:readonly string[],ids:readonly string[],asOfStateSeq?:number) {
  const cut=await readCut(sql,{worldId:ref.worldId,branchId:ref.branchId,asOfStateSeq});
  const cast:Participant[]=[];
  for (;;) {
  const rows=await sql`WITH ${lineage(sql,cut)}
    SELECT e.entity_id,e.canonical_name,e.human_handle,e.place_id,s.speaker_color_oklch,s.seat_tier,s.ensemble_group_id,s.spirit_hard_halt_triggers,
      coalesce(s.player_persona,case when nullif(e.state_json#>>'{attributes,observableIdentity}','') is not null then
        jsonb_build_object('observableIdentity',e.state_json#>>'{attributes,observableIdentity}','privateBackstory','') end) player_persona,
      coalesce(s.cast_line_trusted,false) AS cast_line_trusted,
      coalesce(s.understudy_mode,'off') AS mode,coalesce(e.state_json#>>'{attributes,pov}'='true',false)
      OR e.state_json#>>'{attributes,playing}'='user' OR s.understudy_mode='human_only'
      OR nullif(trim(s.player_persona->>'observableIdentity'),'') IS NOT NULL
      OR nullif(trim(s.player_persona->>'privateBackstory'),'') IS NOT NULL OR jsonb_array_length(s.player_persona->'outlets')>0
      OR EXISTS(SELECT 1 FROM rpe_v5.rpe_seat_grant g WHERE g.world_id=${ref.worldId}
        AND g.branch_id=ANY(${[ref.branchId,ref.branchId.slice(ref.branchId.indexOf(":")+1)]}::text[])
        AND regexp_replace(g.seat_id,'^(character|ensemble|understudy|player):','')=e.entity_id AND g.revoked_at IS NULL AND (g.expires_at IS NULL OR g.expires_at>${Date.now()})) AS human
    FROM (${effective(sql,cut,{kind:"person"})}) e LEFT JOIN LATERAL (${seatRow(sql,sql`e.entity_id`)}) s ON true
    WHERE NOT e.deleted AND e.standing<>'retired' AND (e.place_id=ANY(${places}::text[]) OR e.entity_id=ANY(${ids}::text[]))
      AND e.entity_id>${cast.at(-1)?.entityId ?? ""}
    ORDER BY e.entity_id LIMIT 200`;
  cast.push(...rows.map((r):Participant=>({entityId:r.entity_id,canonicalName:r.canonical_name,humanHandle:r.human_handle,
    speakerColor:r.speaker_color_oklch ?? undefined,placeId:r.place_id ?? undefined,human:!!r.human,mode:r.mode,castLineTrusted:!!r.cast_line_trusted,
    triggers:r.spirit_hard_halt_triggers,tier:r.seat_tier,ensembleGroupId:r.ensemble_group_id,persona:r.player_persona,role:r.human?"understudy":"character"})));
    if (rows.length<200) return cast;
  }
}
export async function directiveDefault(sql:Sql,ref:BranchRef) {
  const cut=await readCut(sql,ref);
  const [row]=await sql`WITH ${lineage(sql,cut)}
    SELECT w.default_posture_mode='book_showrun' OR NOT (EXISTS(
      SELECT 1 FROM (${effective(sql,cut,{kind:"person"})}) e LEFT JOIN LATERAL (${seatRow(sql,sql`e.entity_id`)}) s ON true
      WHERE NOT e.deleted AND e.standing<>'retired' AND (e.state_json#>>'{attributes,pov}'='true' OR e.state_json#>>'{attributes,playing}'='user'
        OR s.player_persona IS NOT NULL OR s.understudy_mode='human_only'))
      OR EXISTS(SELECT 1 FROM rpe_v5.rpe_seat_grant g WHERE g.world_id=w.world_id AND g.revoked_at IS NULL
        AND (g.expires_at IS NULL OR g.expires_at>${Date.now()}) AND g.branch_id=ANY(${[ref.branchId,
          ref.branchId.slice(ref.branchId.indexOf(":")+1)]}::text[]))) AS directive
      FROM rpe_v5.rpe_world w WHERE w.world_id=${ref.worldId} LIMIT 1`;
  return !!row.directive;
}
export function agency(beat:Beat,cast:readonly Participant[],players:readonly PlayerInput[],consulted:ReadonlySet<string>,
  submitted?:Beat,approved?:(actorId:string,action:string)=>boolean) {
  for (const thought of extractAndStripThoughtSpans(beat.prose).thoughts) {
    const person=cast.find(p=>p.entityId===thought.seatId);
    if (!person?.human && String(person?.mode)!=="human_only" && !players.some(p=>p.seatId===thought.seatId)) continue;
    const submittedThought=players.find(p=>p.seatId===thought.seatId)?.channels.thought;
    if (thought.text===submittedThought) continue;
    if (!person || String(person.mode)==="human_only" || person.mode==="off" || !consulted.has(person.entityId) ||
      person.mode==="mind" && !beat.inferredByUnderstudy) violation();
    beat.inferredByUnderstudy=true;
    beat.playedBy="understudy";
  }
  const check=(id:string,action:string,channel:"speech"|"action")=>{
    const seat=cast.find(p=>p.entityId===id);
    if (!seat?.human && String(seat?.mode)!=="human_only" && !players.some(p=>p.seatId===id)) return;
    if (channel==="speech" && submitted?.playerSeatId===id && submitted.prose===beat.prose) return;
    if (!seat?.human || String(seat.mode)==="human_only" || seat.mode==="off" || seat.mode==="mind") violation();
    if (seat.mode==="spirit" && !approved?.(id,action)) {
      const player=players.find(p=>p.seatId===id);
      if (channel==="speech" && !player?.channels.speech && silence.test(player?.channels.action?.toLowerCase() ?? "")) violation();
      withinIntent(channel==="speech" ? playerIntent(player) : player?.channels.action,action);
    }
    beat.playedBy="understudy";
    if (!consulted.has(id) && (seat.mode!=="free" || beat.mode==="told")) violation();
  };
  for (const act of attributedActs(beat)) check(act.actorId,act.action,act.channel);
}
export function attributedActs(beat:Beat) {
  // One declared line can span several attributions in the final prose.
  const utterances=new Map<string,string[]>();
  for (const span of beat.speakerSpans ?? []) {
    const lines=utterances.get(span.speakerEntityId) ?? [];
    lines.push(beat.prose.slice(span.start,span.end));
    utterances.set(span.speakerEntityId,lines);
  }
  return [...Array.from(utterances,([actorId,lines])=>({actorId,action:lines.join("\n"),channel:"speech" as const})),
    ...[...beat.mutations ?? [],...attributedMutations(beat.receipts)].map(m=>({...m,channel:"action" as const}))];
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
    if (typeof actor!=="string" || !actor) continue;
    result.push({actorId:actor.replace(/^(?:character|understudy|ensemble):/,""),
      action:String(receipt.action ?? receipt.wordedSummary ?? receipt.worded_summary ?? kind)});
  }
  return result;
}

export type SpiritHardHaltTrigger="irreversible_financial"|"violence"|"oath_or_contract"|"secret_disclosure"|"relational_rupture";
export function spiritTriggers(person:Participant,text:string) {
  const {acts}=mandate(text.toLowerCase()),triggers:SpiritHardHaltTrigger[]=[];
  if (acts.has("transfer") || acts.has("surrender")) triggers.push("irreversible_financial");
  if (acts.has("attack")) triggers.push("violence");
  if (acts.has("sign") || acts.has("oath") || acts.has("agree")) triggers.push("oath_or_contract");
  if (acts.has("disclose")) triggers.push("secret_disclosure");
  if (/\b(divorce|break up|disown|renounce|betray|never see you again)\b/i.test(text)) triggers.push("relational_rupture");
  return triggers.filter(t=>!person.triggers || person.triggers.includes(t));
}
export function assertGrowthAuthority(person:Participant,principalKind:string,seatId?:string,table=false) {
  if (person.human && !(table ? principalKind==="seat_player" && seatId===person.entityId : principalKind==="owner"))
    throw problem("player_agency_violation",403);
}
const name=str({minLength:1});
export function workflowPath(id:string) {
  const path="workflows/"+id+".md";
  if (!validPath(path)) throw problem("schema_invalid");
  return path;
}
export async function loadWorkflow(id:string,read:(path:string)=>Promise<string>,takeId:string) {
  const text=await read(workflowPath(id));
  const {required:raw}=parseWorkflow(text,id);
  if (parseFrontmatter(text).disabled || ["line","ruling"].includes(id) && raw.length) throw problem("invalid_workflow",409);
  const ids=new Map(raw.map(r=>[r.id,(r.kind==="BeatOutline"?"outline":r.kind==="ReplyDraft"?"reply":r.id)+"-"+takeId]));
  const required=raw.map(r=>({...r,id:ids.get(r.id)!,...r.requiresFreshLock &&
    {requiresFreshLock:ids.get(r.requiresFreshLock) ?? r.requiresFreshLock}}));
  return {workflow:id,turnId:takeId,required,text};
}

// The Author names every movement and assigns its feeds. No host inference
// from message length, punctuation, number of places or number of cast seats.
const id=str({minLength:1,maxLength:128,pattern:"^[a-zA-Z0-9_@.:-]+$"});
export const movementFields={portrayals:opt(arr(obj({actorId:id,portrayalMode:portrayalModeSchema,ensembleGroupId:opt(id)}))),
  thresholdClass:opt(thresholdClassSchema),beatIndex:opt(int({minimum:0})),
  partName:opt(name),activeCastIds:opt(arr(name)),stakesSummary:opt(str()),handoffHinge:opt(str())};
export const companyPlanSchema=obj({workflowId:name,lineActorId:opt(name),answer:opt(name),
  seats:arr(oneOf([...phaseASeats])),cast:arr(name),beats:arr(obj({...movementFields,id:name,content:name,placeId:opt(name),
    acousticZoneId:opt(name),members:opt(arr(name))})),
  movements:arr(obj({...movementFields,partId:name,writer:oneOf(["narrator"]),feedsFromSectionIds:arr(name),
    commitments:arr(name),placeId:opt(name),sceneFocalizerActorId:opt(name)}))});
const company=compile(companyPlanSchema);
export function companyPlan(text:string) {
  const plan:unknown=JSON.parse(text);
  // A recovered or standing Author may still name post-reply seats. They
  // cannot be dispatched in Phase A or appear in its actor enum.
  const stage:import("../claims").ClaimStage="castlife";
  if (plan && typeof plan==="object" && "seats" in plan && Array.isArray(plan.seats))
    plan.seats=plan.seats.filter(s=>!["keeper","clerk",stage,"stage-director:castlife"].includes(s));
  if (!company.check(plan) || plan.workflowId==="auto") throw problem("invalid_workflow",409);
  workflowPath(plan.workflowId);
  const beats=new Set(plan.beats.map(b=>b.id));
  if (beats.size!==plan.beats.length || new Set(plan.movements.map(m=>m.partId)).size!==plan.movements.length ||
    plan.movements.some(m=>/^player-(action|speech)-/.test(m.partId) || m.feedsFromSectionIds.some(id=>!beats.has(id)) || beats.size && !m.feedsFromSectionIds.length))
    throw problem("invalid_workflow",409);
  return plan;
}
export type CompanyPlan=ReturnType<typeof companyPlan>;

export const skipTrialSchema=obj({throughClockMs:num(),interrupt:opt(obj({actorId:opt(name),reason:name})),
  hinges:arr(obj({beatId:name,clockMs:num(),outcome:name}))});
const trial=compile(skipTrialSchema);
export function skipTrial(raw:string,plan:{startClock:number;endClock:number;company?:CompanyPlan}) {
  const value:unknown=JSON.parse(raw);
  if (!trial.check(value) || value.throughClockMs<plan.startClock || value.throughClockMs>plan.endClock ||
    value.throughClockMs<plan.endClock && !value.interrupt) throw problem("invalid_skip_span",409);
  let at=plan.startClock;
  for (const b of value.hinges) {
    if (b.clockMs<at || b.clockMs>value.throughClockMs || !plan.company?.beats.some(s=>s.id===b.beatId))
      throw problem("invalid_skip_span",409);
    at=b.clockMs;
  }
  const remainingMs=plan.endClock-value.throughClockMs;
  plan.endClock=value.throughClockMs;
  return {...value,remainingMs};
}

export function movementCast(plan:CompanyPlan,m:CompanyPlan["movements"][number],cast:readonly Participant[]) {
  const sections=plan.beats.filter(s=>m.feedsFromSectionIds.includes(s.id));
  const strip=(id:string)=>id.replace(/^character:/,"");
  const ids=new Set([...(m.activeCastIds ?? []),...sections.flatMap(s=>s.activeCastIds ?? s.members ?? [])].map(strip));
  const requested=plan.cast.map(strip);
  if (!ids.size) for (const id of requested) ids.add(id);
  const choices=new Map<string,NonNullable<typeof m.portrayals>[number]>();
  for (const group of [...sections,m]) {
    const seen=new Set<string>();
    for (const p of group.portrayals ?? []) {
      const id=strip(p.actorId);
      if (seen.has(id)) throw problem("invalid_workflow",409);
      seen.add(id);
      choices.set(id,p);
      ids.add(id);
    }
  }
  return [...ids].flatMap(actorId=>{
    const choice=choices.get(actorId),portrayalMode=choice?.portrayalMode ?? "dedicated_agent";
    if (portrayalMode==="post_release_agent") return [];
    const person=cast.find(p=>p.entityId===actorId);
    if (!person || m.placeId && person.placeId && person.placeId!==m.placeId) {
      if (choice) throw problem("seat_forbidden",403);
      return [];
    }
    if (person.human && portrayalMode!=="dedicated_agent") violation();
    if (!choice && person.human && !requested.includes(actorId)) return [];
    const group=choice?.ensembleGroupId ?? person.ensembleGroupId;
    if (portrayalMode==="ensemble_group" && (!group || person.ensembleGroupId && person.ensembleGroupId!==group))
      throw problem("invalid_workflow",409);
    const actor=portrayalMode==="ensemble_group" ? "ensemble:"+group : "character:"+actorId;
    return [{actor,actorId,portrayalMode,person}];
  });
}

export function requireDeferredFilings(sections:CompanyPlan["beats"],movements:CompanyPlan["movements"],
  filings:Iterable<import("./lanes").Filing>) {
  const deferred=new Set(Array.from(filings).flatMap(item=>item.offscreenSpec?.actorIds ?? []));
  for (const m of movements) {
    const assigned=new Map([...sections.filter(s=>m.feedsFromSectionIds.includes(s.id)).flatMap(s=>s.portrayals ?? []),
      ...m.portrayals ?? []].map(p=>[p.actorId.replace(/^character:/,""),p.portrayalMode]));
    for (const [actor,mode] of assigned) if (mode==="post_release_agent" && !deferred.has(actor))
      throw problem("invalid_promise",409);
  }
}
