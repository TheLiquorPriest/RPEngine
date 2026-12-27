// CORE §§3.3, 6.1, 9.1–9.3 and UX §4. One agenda reducer for off-stage
// clock ticks, intersecting actors and explicit stewardship. All times are world time.
import { arr, bool, int, num, obj, oneOf, opt } from "@earendil-works/pi-schema";
import { definePackV54 } from "../../sdk/declarations";
import { defineBlueprintTable, text, type BlueprintBundle, type BlueprintViewSpecTemplate } from "../../sdk/schema";
import { packViews } from "../views-v3-registry";
import { STUDIO_BINDINGS } from "./views-v3";
import { officeAuthorityGuestHelper, povVerb, type PackV53Meta } from "../v53-domain";
import { entity, natural } from "../economy-core/authoring";
import { BoardViewSchema } from "../../viewspec";
import { companion, details, fieldsFor, kernelReads, storyTime, metrics, ownerRef, pageSource, person, place,
  placeRef, record, rules, steward, timeline, verb } from "../sheets/authoring";

const position = obj({ x: num(), y: num(), z: num() });
const landing = { targetPlaceId: text, anchorZone: text, defaultPosM: opt(position) };
const routine = {
  routineId: text, label: text, startHour: num({ minimum: 0, exclusiveMaximum: 24 }),
  endHour: num({ minimum: 0, maximum: 24 }), ...landing, priority: num(),
};
const commitment = obj({
  commitmentId: text, label: text, dueClockMs: num(), ...landing,
  status: oneOf(["scheduled", "pending", "confirmed", "arrived", "fulfilled", "missed", "cancelled"]),
});
const occasion = obj({
  occasionId: text, label: text, hostPlaceId: text, startClockMs: num(),
  rsvp: oneOf(["pending", "accepted", "declined", "tentative"]),
});
const lists = {
  routines: arr(obj(routine)), commitments: arr(commitment), occasions: arr(occasion),
  usualHaunts: arr(text, { uniqueItems: true }),
};
const agenda = obj({
  ...lists, lastSettledClockMs: num(), settled: bool(), routineSummary: text, hauntSummary: text, nextCommitment: text,
});
const score = num({ minimum: 0, maximum: 100 });
const condition = { hunger: score, fatigue: score, stress: score, statusSummary: text };
const needs = obj({ ...condition, lastUpdatedClockMs: num() });
const hours = num({ minimum: 0 });
const rates = obj({ hunger: hours, fatigue: hours, stress: hours, social: hours });
const physical = obj({ ...condition, social: score, rates, lastUpdatedClockMs: int() });
const common = { ownerEntityId: text, placeId: text, label: text, title: text, body: text };
const destination = { anchorZone: opt(text), defaultPosM: opt(position) };
const time = { startHour: routine.startHour, endHour: routine.endHour, priority: routine.priority };
const daily = obj({ ...common, ...destination, ...time, routineId: text, status: oneOf(["active","held","retired"]),
  nextClockMs: int(), offsetMinutes: int(), workingDays: opt(arr(int({ minimum: 0, maximum: 6 }),{ uniqueItems: true })),
  rates: opt(rates) });
const duty = obj({ ...common, ...destination, obligationId: text, placeName: text,
  dueClockMs: int(), nextSignalClockMs: int(), alertHours: hours, alerted: bool(),
  status: oneOf(["scheduled","arrived","missed","fulfilled","cancelled"]), board: BoardViewSchema });
const beat = obj({ ...common, sequence: int(), clockMs: int(), moved: bool(), status: text, needs: physical,
  nextCommitment: text, currentRoutine: text, missed: int(), upcoming: int() });
const where = { entityId: text, placeId: text, label: text, ...destination };
const upsert = verb("upsertRoutine","Edit routine","Set a regular stop and its priority or put it on hold.","gm_steward",
  obj({ ...where, ...time, routineId: opt(text), storyHold: opt(bool()), offsetMinutes: opt(int()),
    workingDays: opt(arr(int({ minimum: 0, maximum: 6 }),{ uniqueItems: true })), rates: opt(rates) }),daily,"upsertRoutine");
const add = verb("addObligation","Add a commitment","Schedule a visit or duty and choose when to give notice.","gm_steward",
  obj({ ...where, dueClockMs: opt(int()), hoursFromNow: opt(hours), alertHours: opt(hours) }),duty,"addObligation");
const complete = verb("completeObligation","Complete a commitment","Mark the selected duty as fulfilled.","gm_steward",
  obj({ entityId: text, obligationId: text }),duty,"completeObligation");
const simulate = verb("simulateOffscreenBeat","Follow the schedule","Update needs and settle the next off-stage stop.","gm_steward",
  obj({ entityId: text, storyHold: opt(bool()), meal: opt(bool()), restHours: opt(hours), strain: opt(score),
    companyHours: opt(hours), rates: opt(rates), hunger: opt(score), fatigue: opt(score), stress: opt(score), social: opt(score) }),
  beat,"simulateOffscreenBeat");
const check = verb("check_schedule","My day","Read the current routine and the next commitment.","pov_actor",
  obj({ entityId: text }),obj({ currentRoutine: text, nextCommitment: text, physicalNeeds: physical }),"checkSchedule");
const stopFields = [person(),place(),{ kind: "text" as const, key: "label", label: "Name", required: true },
  { kind: "text" as const, key: "anchorZone", label: "Arrival point" }];
const controls = [
  fieldsFor(upsert,[...stopFields,{ ...record("routineId","Existing routine","castlife:routines"), required: false },
    { kind: "number", key: "startHour", label: "Start hour", min: 0, max: 23, step: 1, required: true },
    { kind: "number", key: "endHour", label: "End hour", min: 0, max: 24, step: 1, required: true },
    { kind: "number", key: "priority", label: "Priority", required: true },{ kind: "toggle", key: "storyHold", label: "Put on hold" }]),
  fieldsFor(add,[...stopFields,{ kind: "number", key: "hoursFromNow", label: "Hours from now", min: 0, required: true },
    { kind: "number", key: "alertHours", label: "Hours of notice", min: 0 }]),
  fieldsFor(complete,[person(),record("obligationId","Commitment","castlife:obligations")]),
  fieldsFor(simulate,[person(),{ kind: "toggle", key: "storyHold", label: "Keep current position" },
    { kind: "toggle", key: "meal", label: "Had a meal" },{ kind: "number", key: "restHours", label: "Hours of rest", min: 0 },
    { kind: "number", key: "companyHours", label: "Hours with company", min: 0 }]),
];
function schedule(hostSlot: "cast.dossier.tab" | "gm.desk.panel",specId: string): BlueprintViewSpecTemplate {
  const cast = hostSlot==="cast.dossier.tab";
  const filters = cast ? { ownerEntityId: "$selectedId" } : undefined;
  return { hostSlot, specId, title: "Daily life", audiences: cast ? ["gm_steward","author_horizon"] : steward, ...companion,
    workspace: { archetype: "board", query: "duties", ...(!cast && { detailQuery: "selected" }) },
    queries: { duties: { tableId: "obligations", sortBy: "sortNum", limit: 20, filters },
      ...(!cast && { selected: { tableId: "obligations", filters: { recordId: "$selectedId" } } }),
      outstanding: { tableId: "obligations", filters: { ...filters,statusKey: "scheduled" }, aggregate: "count" },
      missed: { tableId: "obligations", filters: { ...filters,statusKey: "missed" }, aggregate: "count" },
      fulfilled: { tableId: "obligations", filters: { ...filters,statusKey: "fulfilled" }, aggregate: "count" },
      latest: { tableId: "offscreen_beats", sortBy: "sortNum", direction: "desc", filters, limit: 8 },
      routine: { tableId: "routines", sortBy: "sortNum", filters: { ...filters, statusKey: "active" } } },
    $agg: { Scheduled: "outstanding", Missed: "missed", Completed: "fulfilled" },
    $bind: { "BoardView.columns": "duties.board.columns", Routine: "routine.body",
      ...(!cast && { "Selected commitment": "selected.body" }),
      "Last update": "latest.body", Hunger: "latest.needs.hunger", Fatigue: "latest.needs.fatigue",
      Stress: "latest.needs.stress", "Need for company": "latest.needs.social" },
    nodes: [metrics("Scheduled","Missed","Completed"),{ type: "BoardView", columns: [], emptyNotice: { type: "EmptyNotice", title: "No commitments", body: "Plan a visit or a duty." } },
      details("Routine","Last update"),metrics("Hunger","Fatigue","Stress","Need for company"),
      timeline("Nothing scheduled","Visits and deadlines appear here in order."),...(cast ? [] : [details("Selected commitment"),...controls])] };
}
const refs = [ownerRef,placeRef];
const indexMap = { ownerEntityId: "ownerEntityId", placeId: "placeId", statusKey: "status", sortText: "title" };
const omnibarIndex = { label: "title", subtitle: "body" };
const retinueMember = obj({
  retinueId:text, principalEntityId:text, memberEntityId:text, roleTitle:text, assignment:text,
  wageMinor:opt(natural), currency:opt(text), provisions:opt(text), observedMorale:text,
  status:oneOf(["active","on_watch","escort","away","dismissed"]),
});
const retinueAuthority = {
  authorityGrant: "roster_assign",
  authorityTargets: [{ arg: "retinueId", tableId: "retinue_members" }],
  authorityTargetResolvers: [{ arg: "retinueId", blueprintId: "castlife", tableId: "retinue_members", lookupMode: "record_id" }],
} as const;

const castlifeV54 = {
  studioBindings: STUDIO_BINDINGS,
  periodSchedules: [
    { scheduleId: "castlife_hourly", event: "onPeriodTick", cadence: "hourly", minGranularity: "narrative",
      sourceTableId: "routines", activeStatuses: ["active", "held"], excludedStatuses: ["retired", "cancelled", "archived"],
      entitySelector: "owner", expiryField: "nextClockMs" },
    { scheduleId: "castlife_hourly", event: "onPeriodTick", cadence: "scheduled_timestamps", minGranularity: "narrative",
      sourceTableId: "obligations", activeStatuses: ["scheduled"], excludedStatuses: ["arrived", "missed", "fulfilled", "cancelled", "archived"],
      entitySelector: "owner", startAtField: "nextSignalClockMs", expiryField: "dueClockMs" },
  ],
  promiseBindings: [{
    promiseKinds: ["offscreen_character_beat"], tableId: "offscreen_beats", hookId: "castlife_intersection_settle",
  }],
} as const;

export const castlifeV53Meta: PackV53Meta = {
  workspaceAppId: "orgs-governance-people", suiteId: "social_institutions",
  v54: castlifeV54,
  declarations: castlifeV54,
  verbAuthority: {
    assign_retinue_task: retinueAuthority,
    adjust_wages_or_provisions: retinueAuthority,
    set_escort_or_watch: retinueAuthority,
    check_schedule: {
      readOnlyInspection: true,
      authorityTargets: [{ arg: "entityId" }],
      authorityTargetResolvers: [{ arg: "entityId" }],
    },
  },
  epistemicLenses: ["personal", "active_office", "witnessed_only"], povAuthorityGrants: ["roster_assign"],
  hostEngines: ["WorkspaceShell"],
  artifactContracts: [],
  mapOverlayProjections: [],
  pressureEmitters: [
    {emitterId:"retinue_duty",tableId:"retinue_members",lens:"witnessed_only",templateKey:"retinue_duty",
      fields:["roleTitle","assignment","status","observedMorale"]},
    {emitterId:"upcoming_commitment",tableId:"routines",lens:"personal",templateKey:"routine_due",fields:["label","nextClockMs"]},
    {emitterId:"missed_commitment",tableId:"obligations",lens:"personal",templateKey:"missed_duty",fields:["label","status","dueClockMs"]},
  ],
};
export { castlifeV53Meta as v53Meta };

export const castlifeBlueprint: BlueprintBundle = definePackV54({
  ...rules("castlife","Daily life","Routines, commitments, social and physical needs."),semver: "2.2.0",defaultGranularity: "narrative",
  components: [{ componentId: "routineAgenda", schema: agenda },{ componentId: "physicalNeeds", schema: needs }],
  tables: [
    defineBlueprintTable({tableId:"retinue_members",schema:retinueMember,uniqueBy:["principalEntityId","memberEntityId"],
      indexMap:{ownerEntityId:"principalEntityId",targetEntityId:"memberEntityId",statusKey:"status",sortText:"roleTitle"},
      refs:[entity("principalEntityId"),entity("memberEntityId")]}),
    defineBlueprintTable({ tableId: "routines", schema: daily, refs, omnibarIndex,
      uniqueBy: ["ownerEntityId","label"], indexMap: { ...indexMap, sortNum: "nextClockMs", numB: "nextClockMs" } }),
    defineBlueprintTable({ tableId: "obligations", schema: duty, refs, omnibarIndex,
      uniqueBy: ["ownerEntityId","label","dueClockMs"], indexMap: { ...indexMap, sortNum: "nextSignalClockMs", numB: "dueClockMs" } }),
    defineBlueprintTable({ tableId: "offscreen_beats", schema: beat, refs, omnibarIndex,
      indexMap: { ...indexMap, sortNum: "sequence", numB: "clockMs" } }),
  ],
  salienceEmitters: [{ emitterId:"retinue_duty",maxSlotsPerActor:1 },{ emitterId: "physical_need_pressure", maxSlotsPerActor: 4 },
    { emitterId: "missed_commitment", maxSlotsPerActor: 2 },{ emitterId: "upcoming_commitment", maxSlotsPerActor: 2 }],
  verbs: [upsert,add,complete,simulate,check,
    verb("recordRetinueMember","Record a retainer","Record the agreed role and observed morale of a retainer.",
      "gm_steward",retinueMember,retinueMember,"recordRetinueMember"),
    povVerb("assign_retinue_task","Assign a task","Give a retainer a duty.",{retinueId:text,assignment:text},retinueMember),
    povVerb("adjust_wages_or_provisions","Change pay or provisions","Update the terms agreed with a retainer.",
      {retinueId:text,wageMinor:opt(natural),currency:opt(text),provisions:opt(text)},retinueMember),
    povVerb("set_escort_or_watch","Arrange an escort or watch","Post someone on watch, request an escort or end a shift.",
      {retinueId:text,status:oneOf(["active","on_watch","escort"])},retinueMember),
  ],
  hooks: [
    { hookId: "castlife_waypoint_tick", event: "onPeriodTick", scheduleId: "castlife_hourly", priority: 0,
      minGranularity: "narrative", hookClass: "advisory", handlerSource: "simulateOffscreenBeat" },
    { hookId: "castlife_intersection_settle", event: "onEvent", eventFilter: "castlife.causal_intersection",
      priority: 0, minGranularity: "narrative", hookClass: "advisory", handlerSource: "simulateOffscreenBeat" },
    { hookId: "cancelCommitments", event: "onEntityDeath", priority: 0,
      minGranularity: "narrative", handlerSource: "cancelCommitments" },
  ],
  viewSpecs: [...packViews("castlife"), schedule("cast.dossier.tab","dailyLife"), schedule("gm.desk.panel","schedule")],
  guestSource: kernelReads + pageSource + storyTime + officeAuthorityGuestHelper + `
async function recordRetinueMember() {
  const {principalEntityId,memberEntityId,retinueId}=args;
  const principal=await readEntity(principalEntityId);
  const old=(await bp.get("retinue_members",retinueId))?.data;
  if (!["collective","person"].includes(principal?.kind) || memberEntityId===principalEntityId ||
      old && (old.principalEntityId!==principalEntityId || old.memberEntityId!==memberEntityId))
    throw Error("Check the principal and the retainer.");
  await requireEntity(memberEntityId,"person");
  return storeRetainer(args);
}
async function storeRetainer(member) {
  if ((member.wageMinor!=null)!==!!member.currency) throw Error("Give the wage and its currency together.");
  await bp.put("retinue_members",member.retinueId,member);
  return {output:member,wordedSummary:member.roleTitle+" · "+member.assignment+" · "+member.status.replaceAll("_"," ")};
}
async function retained({actorId,retinueId},wage,currency) {
  const member=(await bp.get("retinue_members",retinueId))?.data;
  if (!member || member.status==="dismissed") throw Error("Choose a current retainer.");
  await requireAuthority(actorId,member.principalEntityId,"roster_assign",member.memberEntityId,wage,currency);
  return member;
}
async function assign_retinue_task(request) {
  const member=await retained(request);
  return storeRetainer({...member,assignment:request.assignment});
}
async function adjust_wages_or_provisions({actorId,retinueId,...changes}) {
  if (changes.wageMinor==null && !changes.provisions || (changes.wageMinor!=null)!==!!changes.currency)
    throw Error("Enter provisions or a wage with its currency.");
  const member=await retained({actorId,retinueId},changes.wageMinor,changes.currency);
  return storeRetainer({...member,...changes});
}
async function set_escort_or_watch(request) {
  const member=await retained(request);
  if (member.status==="away" || member.status===request.status) throw Error("Choose an available retainer for a different shift.");
  const actor=await person(request.actorId),retainer=await person(member.memberEntityId);
  const here=await physicalPlace(actor);
  const result=await storeRetainer({...member,status:request.status});
  if (!here || here!==await physicalPlace(retainer)) return result;
  return {...result,salienceSignals:[{actorId:member.memberEntityId,emitterId:"retinue_duty",text:result.wordedSummary}]};
}
const hour = 3600000;
const mod = (n,d)=>((n%d)+d)%d;
const stamp = storyStamp;
async function person(id) {
  const actor = await requireEntity(id,"person");
  if (!actor.aliveOrIntact || actor.presence==="away") throw Error("Choose a living character in this reality.");
  return actor;
}
async function location() {
  const actor = await person(args.entityId), place = await requireEntity(args.placeId,"place");
  return {ownerEntityId:args.entityId,placeId:args.placeId,label:args.label,title:actor.canonicalName+" · "+args.label,
    body:place.canonicalName,anchorZone:args.anchorZone ?? "entrance",defaultPosM:args.defaultPosM};
}
function nextStart(r) {
  const local = clockMs+r.offsetMinutes*60000;
  const midnight = Math.floor(local/(24*hour))*24*hour;
  for (let i=0;i<=7;i++) {
    const start = midnight+i*24*hour+Math.round(r.startHour*hour);
    if (start>=local && (!r.workingDays || r.workingDays.includes(mod(Math.floor(start/(24*hour))+4,7))))
      return start-r.offsetMinutes*60000;
  }
  throw Error("Choose a day for the routine.");
}
async function upsertRoutine() {
  const {entityId,priority,startHour,endHour,storyHold} = args;
  const routineId = args.routineId ?? keyFor(entityId,args.label);
  const old = (await bp.get("routines",routineId))?.data;
  if (old && (old.ownerEntityId!==entityId || old.status==="retired")) throw Error("Choose this character’s routine.");
  const base = await location();
  const output = {...base,routineId,priority,startHour,endHour,status:(storyHold ?? old?.status==="held") ? "held" : "active",
    offsetMinutes:args.offsetMinutes ?? old?.offsetMinutes ?? 0,workingDays:args.workingDays ?? old?.workingDays,
    rates:args.rates ?? old?.rates,body:base.body+" · "+startHour+"–"+endHour};
  output.nextClockMs = nextStart(output);
  await bp.put("routines",routineId,output);
  return {output,wordedSummary:output.title+" · "+output.body};
}
async function writeDuty(item,status) {
  const body = item.placeName+" · "+stamp(item.dueClockMs)+" · "+status;
  const nextSignalClockMs = item.dueClockMs - (status==="scheduled" && !item.alerted ? Math.round(item.alertHours*hour) : 0);
  const board = {type:"BoardView",emptyNotice:{type:"EmptyNotice",title:"No commitments",body:"Choose a commitment."},
    columns:[{id:"duty",label:"Commitment",count:1,cards:[{id:"visit",title:item.title,body}]},
      {id:"deadline",label:"Due",count:1,cards:[{id:"time",title:stamp(item.dueClockMs),body:item.alertHours+" hours of notice"}]},
      {id:"state",label:"Progress",count:1,cards:[{id:"state",title:status,body:item.anchorZone}]}]};
  const output = {...item,status,body,board,nextSignalClockMs};
  await bp.put("obligations",item.obligationId,output);
  return output;
}
async function addObligation() {
  const {dueClockMs,hoursFromNow,entityId,label} = args;
  if ((dueClockMs===undefined)===(hoursFromNow===undefined)) throw Error("Choose one due date.");
  const due = dueClockMs ?? clockMs+Math.round(hoursFromNow*hour);
  const obligationId = keyFor(entityId,label,due);
  if (await bp.get("obligations",obligationId)) throw Error("Already scheduled.");
  const base = await location();
  const output = await writeDuty({...base,obligationId,dueClockMs:due,alertHours:args.alertHours ?? 1,alerted:false,
    placeName:base.body},"scheduled");
  return {output,wordedSummary:output.title+" · "+output.body};
}
async function completeObligation() {
  const item = (await bp.get("obligations",args.obligationId))?.data;
  if (!item || item.ownerEntityId!==args.entityId || !["scheduled","arrived"].includes(item.status))
    throw Error("Choose an open commitment for this character.");
  const output = await writeDuty(item,"fulfilled");
  return {output,wordedSummary:"Completed "+item.label};
}
async function cancelCommitments() {
  const ownerEntityId=event.entityId;
  if (!ownerEntityId) throw Error("Missing character for the schedule change.");
  let cancelled=0, retired=0;
  for await (const {data} of records("obligations",{ownerEntityId,statusKey:["scheduled","arrived"]})) {
    await writeDuty(data,"cancelled"); cancelled++;
  }
  for await (const {recordId,data} of records("routines",{ownerEntityId,statusKey:["active","held"]})) {
    await bp.put("routines",recordId,{...data,status:"retired"}); retired++;
  }
  return {output:{cancelled,retired}};
}
async function latest(ownerEntityId) {
  const page = await bp.query("offscreen_beats",{filters:{ownerEntityId},sortBy:"sortNum",direction:"desc",limit:2});
  return page.items[0]?.data;
}
async function routineAt(ownerEntityId) {
  let best;
  for await (const {recordId,data:r} of records("routines",{ownerEntityId,statusKey:"active"})) {
    const local = clockMs/hour+r.offsetMinutes/60, h=mod(local,24);
    const overnight = r.endHour<=r.startHour;
    const day = mod(Math.floor(local/24)+4-(overnight && h<r.endHour ? 1 : 0),7);
    if (r.nextClockMs<clockMs) await bp.put("routines",recordId,{...r,nextClockMs:nextStart(r)});
    if (r.workingDays && !r.workingDays.includes(day)) continue;
    if (overnight ? h>=r.startHour || h<r.endHour : h>=r.startHour && h<r.endHour)
      if (!best || r.priority>best.priority || r.priority===best.priority && r.routineId<best.routineId) best=r;
  }
  return best;
}
function needsAt(old,change,routine,signals,actorId) {
  const rates=change.rates ?? routine?.rates ?? old?.rates ?? {hunger:4,fatigue:3,stress:0,social:2};
  const elapsed=(clockMs-(old?.lastUpdatedClockMs ?? clockMs))/hour;
  if (elapsed<0) throw Error("This schedule already advanced beyond that time.");
  const rest=change.restHours ?? 0, company=change.companyHours ?? 0;
  const clamp=n=>Math.max(0,Math.min(100,n));
  const next={rates,lastUpdatedClockMs:clockMs,
    hunger:change.meal ? 0 : clamp((change.hunger ?? old?.hunger ?? 20)+elapsed*rates.hunger),
    fatigue:clamp((change.fatigue ?? old?.fatigue ?? 20)+Math.max(0,elapsed-rest)*rates.fatigue-rest*12.5),
    stress:clamp((change.stress ?? old?.stress ?? 0)+elapsed*rates.stress+(change.strain ?? 0)-rest*5),
    social:clamp((change.social ?? old?.social ?? 0)+Math.max(0,elapsed-company)*rates.social-company*10)};
  const cues = {hunger:"Hungry",fatigue:"Exhausted",stress:"Under strain",social:"Lonely"};
  const acute = Object.keys(cues).filter(k=>next[k]>=75);
  for (const k of acute) if ((old?.[k] ?? 0)<75) signals.push({actorId,emitterId:"physical_need_pressure",text:cues[k]});
  return {...next,statusSummary:acute.map(k=>cues[k]).join(" · ") || "Comfortable"};
}
async function nextDuty(ownerEntityId) {
  const filters={ownerEntityId,statusKey:"scheduled"};
  const due=await bp.aggregate("obligations",{aggregate:"min",field:"numB",filters});
  if (due==null) return "Nothing booked";
  const first=await bp.query("obligations",{filters:{...filters,numB:due},limit:1});
  return first.items[0].data.label;
}
async function checkSchedule() {
  const row=await latest(args.entityId);
  if (!row) throw Error("No recent schedule.");
  return {output:{currentRoutine:row.currentRoutine,nextCommitment:await nextDuty(args.entityId),physicalNeeds:row.needs},
    wordedSummary:row.body};
}
async function simulateOffscreenBeat() {
  const ownerEntityId=event?.entityId ?? args.entityId, change=event ? event.data ?? {} : args;
  if (!ownerEntityId) throw Error("Choose a character to update.");
  const actor=await readEntity(ownerEntityId);
  if (actor?.kind!=="person" || !actor.aliveOrIntact || actor.presence==="away") {
    if (event) return {output:{settled:false}};
    throw Error("Choose a living character in this reality.");
  }
  const prior=await latest(ownerEntityId), pose=actor.physicalParent?.pose;
  if (event && prior?.clockMs===clockMs) return {output:prior};
  const actualPlace=await physicalPlace(actor);
  const routine=await routineAt(ownerEntityId);
  const held=change.storyHold || change.onStage || actor.attributes?.storyHold || actor.attributes?.onStage ||
    actor.attributes?.aboardVehicleId || actor.physicalParent && !pose;
  const due=[], upcoming=[];
  for await (const {data:d} of records("obligations",{ownerEntityId,statusKey:"scheduled"},{sortBy:"sortNum"})) {
    if (d.nextSignalClockMs>clockMs) break;
    if (d.dueClockMs<=clockMs) due.push(d);
    else upcoming.push(d);
  }
  const current=due.filter(d=>d.dueClockMs===clockMs).at(-1), target=current ?? routine;
  if (event?.type==="castlife.causal_intersection" && change.placeId && change.placeId!==actualPlace && change.placeId!==target?.placeId)
    return {output:{settled:false}};
  const placeId=(!held && target?.placeId) || actualPlace;
  if (!placeId) {
    if (event) return {output:{settled:false}};
    throw Error("A daily update needs a current place.");
  }
  const signals=[], missed=[];
  for (const d of due) {
    const arrived=d.dueClockMs===clockMs && d.placeId===placeId;
    await writeDuty(d,arrived ? "arrived" : "missed");
    if (!arrived) missed.push(d);
  }
  for (const d of upcoming) await writeDuty({...d,alerted:true},"scheduled");
  for (const [list,emitterId,label] of [[missed,"missed_commitment","Missed"],[upcoming,"upcoming_commitment","Upcoming"]])
    if (list.length) signals.push({actorId:ownerEntityId,emitterId,text:label+" · "+list[0].label+(list.length>1 ? " and "+(list.length-1)+" more" : "")});
  const needs=needsAt(prior?.needs,change,routine,signals,ownerEntityId);
  const moved=placeId!==actualPlace && !held;
  const entityPatches=[],emitEvents=[];
  if (moved) {
    const next={...pose,realityId:snapshot.realityId,placeId,anchorZone:target.anchorZone ?? "entrance"};
    if (target.defaultPosM) next.posM=target.defaultPosM;
    entityPatches.push({entityId:ownerEntityId,physicalParent:{mode:"at_place",pose:next}});
    emitEvents.push({type:"pose_move",entityId:ownerEntityId});
  }
  const currentRoutine=held ? "On hold" : target?.label ?? "Free time", sequence=snapshot.asOfStateSeq+1;
  const output={ownerEntityId,placeId,label:actor.canonicalName,title:actor.canonicalName+" · "+stamp(clockMs),sequence,clockMs,moved,
    status:held ? "held" : "settled",needs,currentRoutine,nextCommitment:await nextDuty(ownerEntityId),
    missed:missed.length,upcoming:upcoming.length,body:currentRoutine+" · "+needs.statusSummary+" · "+missed.length+" missed"};
  await bp.put("offscreen_beats",keyFor(ownerEntityId,sequence),output);
  return {output,entityPatches,emitEvents,salienceSignals:signals,wordedSummary:output.title+" · "+output.body};
}
`,
}, castlifeV53Meta);
