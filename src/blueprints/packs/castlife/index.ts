// CORE §§3.3, 6.1, 9.1–9.2 and UX §4. One agenda reducer for off-stage
// clock ticks, intersecting actors and explicit stewardship. All times are world time.
import { arr, bool, int, num, obj, oneOf, opt, union } from "@earendil-works/pi-schema";
import { defineBlueprint, text, type BlueprintBundle } from "../../sdk/schema";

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
const schedule = obj({ currentRoutine: text, nextCommitment: text, physicalNeeds: obj(condition) });
const target = obj({ entityId: text });
const setRoutine = union([
  obj({ entityId: text, routines: opt(lists.routines), commitments: opt(lists.commitments),
    occasions: opt(lists.occasions), usualHaunts: opt(lists.usualHaunts) }),
  obj({ entityId: text, ...routine }),
]);
const updateNeeds = obj({
  entityId: text, hunger: opt(score), fatigue: opt(score), stress: opt(score),
  elapsedHours: opt(num({ minimum: 0 })), meal: opt(bool()), restHours: opt(num({ minimum: 0 })), strain: opt(score),
});

// Guest functions share the SDK's frozen snapshot. No host callbacks, timers or
// lookups outside the selected slice. Higher priority wins, then stable id.
const guestSource = `
const hourMs = 3600000;
const active = c => ["pending", "scheduled", "confirmed"].includes(c.status);
const compare = (a,b) => a < b ? -1 : a > b ? 1 : 0;
function routineAt(a) {
  const hour = ((clockMs / hourMs) % 24 + 24) % 24;
  return a.routines.filter(r => r.startHour < r.endHour
    ? hour >= r.startHour && hour < r.endHour
    : hour >= r.startHour || hour < r.endHour)
    .sort((p,q) => q.priority - p.priority || compare(p.routineId,q.routineId))[0];
}
function next(a) {
  return a.commitments.find(c => active(c) && c.dueClockMs >= clockMs)?.label ?? "Nothing booked";
}
function describe(a) {
  return { ...a, nextCommitment: next(a),
    routineSummary: a.routines.map(r => r.label).join(" · ") || "No regular plans",
    hauntSummary: a.usualHaunts.join(" · ") || "No usual places" };
}
function person(id) {
  const actor = bp.entity(id);
  if (actor?.kind !== "person" || !actor.aliveOrIntact || actor.presence === "away") throw Error("Person unavailable");
  return actor;
}
function initial() {
  return { hunger: 20, fatigue: 20, stress: 0, statusSummary: "Rested", lastUpdatedClockMs: clockMs };
}
function emptyAgenda() {
  return { routines: [], commitments: [], occasions: [], usualHaunts: [], lastSettledClockMs: clockMs, settled: false };
}
function setRoutine() {
  const { entityId, ...input } = args;
  person(entityId);
  const a = bp.component(entityId,"routineAgenda") ?? emptyAgenda();
  if (clockMs < a.lastSettledClockMs) throw Error("The clock has already passed this point");
  if (!Object.keys(input).length) throw Error("Choose a routine or change a list");
  const data = { ...a,settled: false };
  if (input.routineId) {
    const old = a.routines.find(r => r.routineId === input.routineId);
    const same = old && old.targetPlaceId === input.targetPlaceId && old.anchorZone === input.anchorZone;
    const replacement = same ? { ...old,...input } : input;
    data.routines = [...a.routines.filter(r => r !== old),replacement];
  } else Object.assign(data,input);
  for (const [rows,key] of [[data.routines,"routineId"],[data.commitments,"commitmentId"],[data.occasions,"occasionId"]]) {
    if (new Set(rows.map(r => r[key])).size !== rows.length) throw Error("Duplicate schedule entry");
  }
  data.commitments = [...data.commitments].sort((p,q) => p.dueClockMs - q.dueClockMs || compare(p.commitmentId,q.commitmentId));
  const componentWrites = [{ entityId, componentId: "routineAgenda", data: describe(data) }];
  if (!bp.component(entityId,"physicalNeeds")) componentWrites.push({entityId, componentId: "physicalNeeds", data: initial()});
  return { componentWrites, output: { routines: data.routines.length, nextCommitment: next(data) } };
}
function physical(entityId, change = {}) {
  const old = bp.component(entityId,"physicalNeeds") ?? initial();
  if (clockMs < old.lastUpdatedClockMs) throw Error("The clock has already passed this point");
  const hours = change.elapsedHours ?? (clockMs - old.lastUpdatedClockMs) / hourMs;
  const rest = change.restHours ?? 0;
  const clamp = n => Math.max(0,Math.min(100,n));
  const data = {
    hunger: change.meal ? 0 : clamp((change.hunger ?? old.hunger) + hours * 4),
    fatigue: clamp((change.fatigue ?? old.fatigue) + 3 * Math.max(0,hours-rest) - rest * 12.5),
    stress: clamp((change.stress ?? old.stress) + (change.strain ?? 0) - rest * 5),
    lastUpdatedClockMs: clockMs
  };
  const cues = { hunger: "My stomach is growling.", fatigue: "I can barely keep my eyes open.",
    stress: "I can't get my shoulders to relax." };
  const acute = Object.keys(cues).filter(k => data[k] >= 75);
  data.statusSummary = acute.length ? acute.map(k => cues[k]).join(" ")
    : Math.max(data.hunger,data.fatigue,data.stress) >= 50 ? "Feeling the strain" : "Rested";
  return { output: data, componentWrites: [{ entityId, componentId: "physicalNeeds", data }],
    salienceSignals: acute.filter(k => old[k] < 75).map(k => ({
      actorId: entityId, emitterId: "physical_need_pressure", text: cues[k] })) };
}
function updateNeeds() {
  const { entityId } = args;
  person(entityId);
  const effects = physical(entityId,args);
  if (!bp.component(entityId,"routineAgenda"))
    effects.componentWrites.push({ entityId, componentId: "routineAgenda", data: describe(emptyAgenda()) });
  return effects;
}
function checkSchedule() {
  const actor = person(args.entityId);
  if (entities.some(e => e.kind === "person" && e !== actor)) throw Error("Select one viewpoint");
  const a = bp.component(actor.entityId,"routineAgenda");
  const n = bp.component(actor.entityId,"physicalNeeds");
  if (!n) throw Error("No condition recorded");
  const { hunger, fatigue, stress, statusSummary } = n;
  return { output: { currentRoutine: a && routineAt(a)?.label || "Free time",
    nextCommitment: a ? next(a) : "Nothing booked", physicalNeeds: { hunger, fatigue, stress, statusSummary } } };
}
function waypoint(a) {
  // Catch up to the last due waypoint without replaying every intermediate move.
  const due = a.commitments.filter(c => active(c) && c.dueClockMs >= a.lastSettledClockMs && c.dueClockMs <= clockMs).at(-1);
  if (due) return due;
  const invite = a.occasions.filter(o => o.rsvp === "accepted" &&
    (o.startClockMs > a.lastSettledClockMs || !a.settled && o.startClockMs === a.lastSettledClockMs)
    && o.startClockMs <= clockMs)
    .sort((p,q) => q.startClockMs - p.startClockMs || compare(p.occasionId,q.occasionId))[0];
  if (invite) return { label: invite.label, targetPlaceId: invite.hostPlaceId, anchorZone: "entrance" };
  return routineAt(a);
}
function settle(actor, a, target) {
  const { entityId, physicalParent } = actor;
  const old = physicalParent?.pose;
  const effects = physical(entityId);
  const output = { moved: false, statusSummary: effects.output.statusSummary };
  if (a) {
    if (a.lastSettledClockMs > clockMs) throw Error("Schedule already settled beyond this time");
    const data = describe({ ...a, settled: true, lastSettledClockMs: clockMs, commitments: a.commitments.map(c =>
      active(c) && c.dueClockMs <= clockMs ? { ...c, status: c === target ? "arrived" : "missed" } : c) });
    effects.componentWrites.push({ entityId, componentId: "routineAgenda", data });
    if (target) {
      const placeId = target.targetPlaceId;
      output.placeId = placeId;
      output.moved = old?.placeId !== placeId;
      if (output.moved || !old.posM || !old.anchorZone) {
        const current = output.moved ? undefined : old;
        const realityId = old?.realityId ?? components.find(c => c.entityId === entityId).realityId;
        const pose = { ...old, realityId, placeId, anchorZone: current?.anchorZone ?? target.anchorZone ?? "entrance",
          posM: current?.posM ?? target.defaultPosM ?? { x: 1.5, y: 1, z: 0 } };
        effects.entityPatches = [{ entityId, physicalParent: { mode: "at_place", pose } }];
        if (output.moved) effects.emitEvents = [{ type: "pose_move", phase: "onEvent", entityId }];
      }
    }
  }
  return { ...effects, output, wordedSummary: target ? "Reached " + target.label : output.statusSummary };
}
function settleWaypoint() {
  const entityId = event?.entityId ?? args.entityId;
  const actor = bp.entity(entityId);
  const a = bp.component(entityId,"routineAgenda");
  const n = bp.component(entityId,"physicalNeeds");
  if (event && (actor?.kind !== "person" || actor.presence === "away" || !actor.aliveOrIntact || !a && !n))
    return { output: { settled: false } };
  person(entityId);
  if (!a && !n) throw Error("No schedule or needs recorded");
  if (a?.settled && a.lastSettledClockMs === clockMs && n?.lastUpdatedClockMs === clockMs)
    return { output: { moved: false, statusSummary: n.statusSummary }, wordedSummary: "Schedule already up to date" };
  const here = actor.physicalParent?.pose?.placeId;
  const target = a && waypoint(a);
  const place = event?.data?.placeId;
  if (event?.type === "castlife.causal_intersection" && place && place !== here && place !== target?.targetPlaceId)
    return { output: { settled: false } };
  // A reality's "away" flag is not an off-stage actor. Scene participants,
  // passengers and carried people keep their physical parent.
  const held = event?.data?.onStage || actor.attributes?.onStage || actor.attributes?.aboardVehicleId ||
    actor.physicalParent && !here;
  if (!held) return settle(actor,a,target);
  const effects = settle(actor,undefined,undefined);
  if (a && a.nextCommitment !== next(a)) {
    effects.componentWrites.push({ entityId, componentId: "routineAgenda", data: describe(a) });
  }
  return effects;
}
`;

export const castlifeBlueprint: BlueprintBundle = defineBlueprint({
  id: "castlife", semver: "1.0.0", dependencies: [], title: "Daily life",
  description: "Routines, commitments and physical needs.", defaultGranularity: "narrative",
  defaultRuleBindingPolicy: "log_and_reconcile", guestSource,
  guidanceFragments: [
    { fragmentId: "castlife-actor", audiences: ["pov_actor"], loadCondition: "scene_entity_present",
      markdownPath: ".skills/blueprints/fragments/castlife-actor.md" },
    { fragmentId: "castlife-steward", audiences: ["gm_steward","author_horizon","workshop_architect"],
      loadCondition: "scene_entity_present", markdownPath: ".skills/blueprints/fragments/castlife-steward.md" },
  ],
  components: [{ componentId: "routineAgenda", schema: agenda }, { componentId: "physicalNeeds", schema: needs }],
  relations: [], archetypes: [], salienceEmitters: [{ emitterId: "physical_need_pressure", maxSlotsPerActor: 3 }],
  verbs: [
    { name: "set_routine", title: "Edit schedule", description: "Replace selected lists or edit one routine.",
      inputSchema: setRoutine, outputSchema: obj({ routines: int(), nextCommitment: text }),
      audience: "gm_steward", approvalPolicy: "auto", handlerSource: "setRoutine",
      wordedReceiptTemplate: "Schedule updated. Next commitment is {{output.nextCommitment}}." },
    { name: "settle_waypoint", title: "Follow schedule", description: "Apply the current stop and elapsed time.",
      inputSchema: target, outputSchema: obj({ moved: bool(), placeId: opt(text), statusSummary: text }),
      audience: "gm_steward", approvalPolicy: "auto", handlerSource: "settleWaypoint" },
    { name: "update_needs", title: "Update condition", description: "Account for time, meals, rest or strain.",
      inputSchema: updateNeeds, outputSchema: needs, audience: "gm_steward", approvalPolicy: "auto",
      handlerSource: "updateNeeds", wordedReceiptTemplate: "Condition updated. {{output.statusSummary}}" },
    { name: "check_schedule", title: "My day", description: "Current routine, next commitment and condition.",
      inputSchema: target, outputSchema: schedule, audience: "pov_actor", approvalPolicy: "auto", handlerSource: "checkSchedule" },
  ],
  hooks: [
    { event: "onClockTick", hookId: "castlife_waypoint_tick", scheduleId: "castlife_hourly",
      priority: 0, minGranularity: "narrative", handlerSource: "settleWaypoint" },
    { event: "onEvent", hookId: "castlife_intersection_settle", eventFilter: "castlife.causal_intersection",
      priority: 0, minGranularity: "narrative", handlerSource: "settleWaypoint" },
  ],
  viewSpecs: [
    { hostSlot: "play.pov.folio", specId: "myDay", title: "My day", audiences: ["pov_actor"],
      nodes: [
        { type: "KeyValueList", entries: [{ label: "Condition", value: "Unknown" }, { label: "Next commitment", value: "Nothing booked" }] },
        { type: "ProgressBar", label: "Hunger", current: 0, max: 100, thresholds: [{ at: 75, tone: "warn" }] },
        { type: "ProgressBar", label: "Fatigue", current: 0, max: 100, thresholds: [{ at: 75, tone: "warn" }] },
        { type: "ProgressBar", label: "Stress", current: 0, max: 100, thresholds: [{ at: 75, tone: "warn" }] },
      ],
      bindings: [
        { target: "0.entries.0.value", componentId: "physicalNeeds", path: "statusSummary" },
        { target: "0.entries.1.value", componentId: "routineAgenda", path: "nextCommitment" },
        ...["hunger","fatigue","stress"].map((path,i) => ({ target: (i+1)+".current", componentId: "physicalNeeds", path })),
      ] },
    { hostSlot: "cast.dossier.tab", specId: "dailyLife", title: "Daily life", audiences: ["gm_steward","author_horizon"],
      nodes: [{ type: "KeyValueList", entries: [
        { label: "Routines", value: "No regular plans" }, { label: "Usual haunts", value: "No usual places" },
        { label: "Condition", value: "Unknown" }, { label: "Next commitment", value: "Nothing booked" },
      ] }],
      bindings: [
        { target: "0.entries.0.value", componentId: "routineAgenda", path: "routineSummary" },
        { target: "0.entries.1.value", componentId: "routineAgenda", path: "hauntSummary" },
        { target: "0.entries.2.value", componentId: "physicalNeeds", path: "statusSummary" },
        { target: "0.entries.3.value", componentId: "routineAgenda", path: "nextCommitment" },
      ] },
    { hostSlot: "gm.desk.panel", specId: "schedule", title: "Off-stage plans", audiences: ["gm_steward"],
      nodes: [
        { type: "VerbForm", title: "Follow schedule", triggerLabel: "Follow schedule", submitLabel: "Apply",
          audience: "gm_steward", verb: "bp.castlife.settle_waypoint", inputSchemaRef: "settle_waypoint", previewMode: "dry_run",
          fields: [{ kind: "text", key: "entityId", label: "Person", required: true }] },
        { type: "VerbForm", title: "Edit routine", triggerLabel: "Edit routine", submitLabel: "Save routine",
          audience: "gm_steward", verb: "bp.castlife.set_routine", inputSchemaRef: "set_routine", previewMode: "dry_run",
          defaults: { anchorZone: "entrance", priority: 3 }, fields: [
            { kind: "text", key: "entityId", label: "Person", required: true },
            { kind: "text", key: "routineId", label: "Routine reference", required: true },
            { kind: "text", key: "label", label: "Name", required: true },
            { kind: "number", key: "startHour", label: "Start hour", min: 0, max: 23, step: 1, required: true },
            { kind: "number", key: "endHour", label: "End hour", min: 0, max: 24, step: 1, required: true },
            { kind: "text", key: "targetPlaceId", label: "Place", required: true },
            { kind: "text", key: "anchorZone", label: "Arrival point", required: true },
            { kind: "number", key: "priority", label: "Priority", required: true },
          ] },
      ] },
  ],
});
