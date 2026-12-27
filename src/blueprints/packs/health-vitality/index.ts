// CORE §§9, 15.3–4 and UX §13.3. A witnessed sign has no link back to a private diagnosis.
import { bool, obj, oneOf, opt, union } from "@earendil-works/pi-schema";
import { definePackV54 } from "../../sdk/declarations";
import { defineBlueprintTable, text } from "../../sdk/schema";
import { packViews } from "../views-v3-registry";
import { STUDIO_BINDINGS } from "./views-v3";
import { entity, guestTools, integer, names, natural, positive, record } from "../economy-core/authoring";
import { rules, verb } from "../sheets/authoring";
import type { PackV53Meta } from "../v53-domain";
import { healthSource } from "./domain";

const id = "health-vitality";
const conditionAuthority = {
  authorityTargets: [{ arg: "conditionId", tableId: "condition_entries" }],
  authorityTargetResolvers: [{ arg: "conditionId", blueprintId: id, tableId: "condition_entries", lookupMode: "record_id" }],
} as const;

const v54 = {
  studioBindings: STUDIO_BINDINGS,
  actorBriefProjectors: [{
    slot: "conditions", tableId: "condition_entries", matchMode: "owner", includeStatuses: ["active", "recovering"],
    excludeStatuses: ["resolved", "recovered", "closed", "archived"],
    textFields: ["subjectiveSensation", "sensation", "sensorySummary", "symptom", "condition", "label", "title", "kind"],
  }],
  competenceContributors: [{
    tableId: "condition_entries", mode: "condition_limitation", activeStatusKey: "active",
    idField: "conditionId", titleField: "label", summaryField: "subjectiveSensation",
  }],
} as const;

export const v53Meta = {
  v54,
  declarations: v54,
  verbAuthority: {
    log_rest_or_recovery: conditionAuthority,
    apply_treatment_or_medication: conditionAuthority,
    record_self_check: conditionAuthority,
  },
  epistemicLenses: ["personal", "presumed_self", "wound_band"], hostEngines: ["WorkspaceShell", "ClockAndTrackGrid"],
  suiteId: "vitality", workspaceAppId: "character-vitality-endeavors",
  mapOverlayProjections: [], artifactContracts: [], povAuthorityGrants: [],
  pressureEmitters: [{ emitterId: "felt_condition", tableId: "condition_entries", actorField: "actorEntityId",
    lens: "personal", templateKey: "felt_condition", fields: ["subjectiveSensation"],
    requires: { discoveredByPov: true, hidden: false, revealed: true,
      lens: ["personal", "presumed_self"], status: ["active", "recovering"] } }],
} as const satisfies PackV53Meta;

const own = { actorEntityId: text, conditionId: text };
const band = oneOf(["grazed","bloodied","staggered"]);
const facts = {
  actorEntityId: text, kind: oneOf(["injury","illness","fatigue","trauma","stress","composure","substance"]),
  severity: oneOf(["mild","moderate","severe","critical"]), visibleCue: opt(text), woundBand: opt(band),
  subjectiveSensation: text, discoveredByPov: bool(), status: oneOf(["active","recovering","resolved"]),
};
const condition = obj({ ...facts, conditionId: text, hidden: opt(bool()), revealed: opt(bool()),
  lens: oneOf(["legal_omniscient","presumed_self","personal"]),
  clockId: opt(text), label: text });
const sign = obj({ observedEntityId: text, visibleCue: text, woundBand: opt(band), useGrants: names, label: text, observedClockMs: integer });
const recovery = { label: text, segments: positive, nextCheckClockMs: opt(integer) };
const clock = obj({ ...own, ...recovery, clockId: text, filled: natural, status: oneOf(["open","complete"]) });
const log = obj({ ...own, logId: text, treatmentLabel: text, appliedByEntityId: text, clockMs: integer, note: opt(text) });
const refs = [record("conditionId","condition_entries","cascade"),entity("actorEntityId")];
const progress = { ...own, note: opt(text), nextCheckClockMs: opt(integer) };
const result = obj({ logId: text, conditionId: text, status: text, filled: opt(natural) });

export const healthVitalityBlueprint = definePackV54({
  ...rules(id, "Health and vitality", "Follow the signs you notice, the things you feel and the care you receive."),
  components: [], guestSource: guestTools + healthSource,
  evolveState: 'row => input.tableId === "condition_entries" && row.conditionId ? conditionVisibility(row) : row',
  tables: [
    defineBlueprintTable({ tableId: "condition_entries", schema: union([condition,sign]), uniqueBy: "conditionId",
      indexMap: { ownerEntityId: "actorEntityId", targetEntityId: "observedEntityId", sortText: "label",
        statusKey: "status", tags: "useGrants", numA: "observedClockMs" },
      refs: [entity("actorEntityId"),entity("observedEntityId")], omnibarIndex: { label: "label", subtitle: "visibleCue" } }),
    defineBlueprintTable({ tableId: "recovery_clocks", schema: clock, uniqueBy: "conditionId",
      indexMap: { ownerEntityId: "actorEntityId", parentRecordId: "conditionId", numA: "filled", numB: "nextCheckClockMs",
        statusKey: "status", sortText: "label" }, refs, omnibarIndex: { label: "label", subtitle: "status" } }),
    defineBlueprintTable({ tableId: "treatment_logs", schema: log, uniqueBy: "logId",
      indexMap: { ownerEntityId: "actorEntityId", parentRecordId: "conditionId", targetEntityId: "appliedByEntityId",
        sortText: "treatmentLabel", numA: "clockMs" }, refs: [...refs,entity("appliedByEntityId")],
      omnibarIndex: { label: "treatmentLabel" } }),
  ],
  verbs: [
    verb("log_rest_or_recovery","Record rest","Add completed rest to your recovery.","pov_actor",
      obj({ ...progress, steps: positive }),result,"logRest"),
    verb("apply_treatment_or_medication","Record treatment","Log the care you received and any progress you felt.","pov_actor",
      obj({ ...progress, appliedByEntityId: text, treatmentLabel: text, steps: opt(natural) }),result,"applyTreatment"),
    verb("record_self_check","Check how you feel","Keep a dated note of what you can feel.","pov_actor",
      obj({ ...own, subjectiveSensation: text }),result,"selfCheck"),
    verb("inflict_or_update_condition","Record a condition","Separate felt symptoms from signs seen by witnesses.","gm_steward",
      obj({ ...facts, conditionId: opt(text), recovery: opt(obj(recovery)), witnessedByEntityIds: opt(names) }),condition,"recordCondition"),
    verb("reveal_hidden_condition","Identify a condition","Record a discovery and start recovery when appropriate.","gm_steward",
      obj({ ...own, recovery: opt(obj(recovery)), subjectiveSensation: opt(text) }),condition,"revealCondition"),
  ],
  salienceEmitters: [{ emitterId: "felt_condition", maxSlotsPerActor: 3 }],
  viewSpecs: packViews(id),
}, v53Meta);
