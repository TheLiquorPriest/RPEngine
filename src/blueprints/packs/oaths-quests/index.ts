// CORE §§9, 15.3–4 and UX §13.3. Private vows, favors and steward-held threads share the story clock.
import { bool, obj, oneOf, opt } from "@earendil-works/pi-schema";
import { definePackV54 } from "../../sdk/declarations";
import { defineBlueprintTable, text } from "../../sdk/schema";
import { packViews } from "../views-v3-registry";
import { STUDIO_BINDINGS } from "./views-v3";
import { entity, guestTools, integer, link, positive, record } from "../economy-core/authoring";
import { rules, verb } from "../sheets/authoring";
import { mapGeometry, mapGuestHelper, tickGuestHelper, type PackV53Meta } from "../v53-domain";
import { oathSource } from "./domain";

const id = "oaths-quests";
const commitmentAuthority = {
  authorityTargets: [{ arg: "commitmentId", tableId: "commitment_records" }],
  authorityTargetResolvers: [{ arg: "commitmentId", blueprintId: id, tableId: "commitment_records", lookupMode: "record_id" }],
} as const;

const v54 = {
  studioBindings: STUDIO_BINDINGS,
  periodSchedules: [{
    scheduleId: "commitment_deadline", event: "onPeriodTick", cadence: "interval_elapsed", minGranularity: "narrative",
    sourceTableId: "commitment_records", activeStatuses: ["active"], entitySelector: "all_active_owners",
    excludedStatuses: ["fulfilled", "broken", "waived", "cancelled", "expired", "completed", "closed", "archived"],
  }],
  actorBriefProjectors: [{
    slot: "urgent_vows", tableId: "commitment_records", matchMode: "owner",
    includeStatuses: ["active"], excludeStatuses: ["fulfilled", "broken", "waived", "closed", "archived"],
    textFields: ["title", "label", "promise", "summary", "termsSummary"],
  }],
  promiseBindings: [{
    promiseKinds: ["clock_obligation", "consequence_ruling"], tableId: "commitment_records",
    hookId: "commitment_deadline", linkField: "storyPromiseId",
  }],
} as const;

export const v53Meta = {
  v54,
  declarations: v54,
  verbAuthority: {
    record_promise_or_vow: {
      authorityTargets: [{ arg: "actorEntityId" }],
      authorityTargetResolvers: [{ arg: "actorEntityId" }],
    },
    mark_favor_settled: commitmentAuthority,
    update_ambition_milestone: commitmentAuthority,
  },
  epistemicLenses: ["presumed_self", "witnessed_only"], hostEngines: ["WorkspaceShell", "ClockAndTrackGrid", "MapCanvas"],
  suiteId: "commitments", workspaceAppId: "caseboard-vows-calendar",
  mapOverlayProjections: [{ layerId: "vows", label: "Promises and quests", tableId: "commitment_records",
    geometryField: "geometry", placeRefField: "placeId", fogPolicy: "witnessed_only" }],
  artifactContracts: [], povAuthorityGrants: [],
  pressureEmitters: [
    { emitterId: "vow_due", tableId: "commitment_records", actorField: "holderEntityId", lens: "presumed_self",
      templateKey: "vow_due", fields: ["title", "dueClockMs", "overdue"],
      requires: { status: "active", hidden: false, revealed: true, lens: "presumed_self", dueClockMs: { present: true },
        kind: ["spoken_promise", "blood_oath", "contractual_duty", "personal_ambition", "quest_thread"] } },
    { emitterId: "favor_due", tableId: "commitment_records", actorField: "holderEntityId", lens: "presumed_self",
      templateKey: "favor_due", fields: ["title", "dueClockMs", "overdue"],
      requires: { status: "active", hidden: false, revealed: true, lens: "presumed_self", dueClockMs: { present: true }, kind: ["favor_owed", "favor_held"] } },
  ],
} as const satisfies PackV53Meta;

const terms = {
  kind: oneOf(["spoken_promise","blood_oath","favor_owed","favor_held","contractual_duty","personal_ambition","quest_thread"]),
  counterpartyEntityId: link, title: text, termsSummary: text, placeId: link, dueClockMs: opt(integer),
  weight: oneOf(["minor","binding","sacred"]), publicVisibility: bool(),
  geometry: opt(mapGeometry), storyPromiseId: opt(text),
};
const commitment = obj({ ...terms, commitmentId: text, holderEntityId: text, hidden: opt(bool()), revealed: opt(bool()),
  status: oneOf(["active","fulfilled","broken","waived"]), lens: oneOf(["legal_omniscient","presumed_self"]),
  resolution: opt(text), overdue: bool(), pendingDueClockMs: opt(integer), pressureGroup: opt(oneOf(["favor_due","vow_due"])) });
const own = { actorEntityId: text, commitmentId: text };
const stage = { ordinal: positive, label: text, completed: bool(), note: opt(text) };
const milestone = obj({ ...stage, milestoneId: text, commitmentId: text });

export const oathsQuestsBlueprint = definePackV54({
  ...rules(id,"Vows and quests","Remember terms, obligations, favors and progress toward long-held ambitions."),
  components: [], guestSource: guestTools + tickGuestHelper + mapGuestHelper + oathSource,
  evolveState: 'row => input.tableId === "commitment_records" ? projectVow(row) : row',
  tables: [
    defineBlueprintTable({ tableId: "commitment_records", schema: commitment, uniqueBy: "commitmentId",
      indexMap: { ownerEntityId: "holderEntityId", targetEntityId: "counterpartyEntityId", placeId: "placeId",
        statusKey: "status", parentRecordId: "pressureGroup", numA: "pendingDueClockMs", numB: "dueClockMs", sortText: "title" },
      refs: [entity("holderEntityId"),entity("counterpartyEntityId"),entity("placeId")],
      omnibarIndex: { label: "title", subtitle: "termsSummary" } }),
    defineBlueprintTable({ tableId: "milestone_entries", schema: milestone, uniqueBy: ["commitmentId","ordinal"],
      indexMap: { parentRecordId: "commitmentId", numA: "ordinal", sortText: "label" },
      refs: [record("commitmentId","commitment_records","cascade")], omnibarIndex: { label: "label" } }),
  ],
  verbs: [
    verb("record_promise_or_vow","Record a promise","Keep the words you gave and when they come due.","pov_actor",
      obj({ ...terms, actorEntityId: text }),commitment,"makeVow"),
    verb("mark_favor_settled","Settle a favor","Record how a favor was returned or forgiven.","pov_actor",
      obj({ ...own, outcome: oneOf(["fulfilled","waived"]), resolution: text }),commitment,"settleFavor"),
    verb("update_ambition_milestone","Update a milestone","Record progress and whether this step completes your aim.","pov_actor",
      obj({ ...own, ...stage, final: opt(bool()) }),milestone,"updateMilestone"),
    verb("register_hidden_plot_or_quest","Record a hidden quest","Keep the thread private until the holder discovers it.","gm_steward",
      obj({ ...terms, holderEntityId: text, commitmentId: opt(text), discoveredByHolder: opt(bool()) }),commitment,"registerQuest"),
    verb("mark_commitment_breached","Record a broken promise","Record what broke the agreement.","gm_steward",
      obj({ commitmentId: text, resolution: text }),commitment,"breach"),
  ],
  hooks: [{ hookId: "commitment_deadline", scheduleId: "commitment_deadline", event: "onPeriodTick", priority: 40,
    minGranularity: "narrative", hookClass: "transactional", handlerSource: "deadlines" }],
  salienceEmitters: v53Meta.pressureEmitters.map(({emitterId}) => ({emitterId, maxSlotsPerActor: 1})),
  viewSpecs: packViews(id),
}, v53Meta);
