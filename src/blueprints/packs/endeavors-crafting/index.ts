// CORE §§9, 15.4 and UX §13.3. Projects track resources set aside and spent, distinct from a bank transfer.
import { arr, bool, lit, obj, oneOf, opt } from "@earendil-works/pi-schema";
import { definePackV54 } from "../../sdk/declarations";
import { defineBlueprintTable, text } from "../../sdk/schema";
import { packViews } from "../views-v3-registry";
import { STUDIO_BINDINGS } from "./views-v3";
import { entity, guestTools, integer, names, natural, positive, record } from "../economy-core/authoring";
import { rules, verb } from "../sheets/authoring";
import { officeAuthorityGuestHelper, tickGuestHelper, type PackV53Meta } from "../v53-domain";
import { endeavorSource } from "./domain";

const id = "endeavors-crafting";
const projectAuthority = {
  authorityTargets: [{ arg: "projectId", tableId: "endeavor_projects" }],
  authorityTargetResolvers: [{ arg: "projectId", blueprintId: id, tableId: "endeavor_projects", lookupMode: "record_id" }],
} as const;

const v54 = {
  studioBindings: STUDIO_BINDINGS,
  periodSchedules: [{
    scheduleId: "endeavor_progress", event: "onPeriodTick", cadence: "interval_elapsed", minGranularity: "narrative",
    sourceTableId: "endeavor_projects", activeStatuses: ["active"],
    excludedStatuses: ["ready", "completed", "cancelled", "closed", "archived"], entitySelector: "all_active_owners",
  }],
  promiseBindings: [{
    promiseKinds: ["clock_obligation", "entity_detail"], tableId: "endeavor_projects", hookId: "endeavor_progress",
  }],
} as const;

export const v53Meta = {
  v54,
  declarations: v54,
  verbAuthority: {
    start_endeavor: { authorityTargets: [{ arg: "actorEntityId" }], authorityTargetResolvers: [{ arg: "actorEntityId" }] },
    allocate_materials_or_budget: { ...projectAuthority, authorityGrant: "treasury_spend" },
    assign_collaborator: projectAuthority,
    log_downtime_step: projectAuthority,
  },
  epistemicLenses: ["personal", "active_office"], hostEngines: ["WorkspaceShell", "ClockAndTrackGrid"],
  suiteId: "endeavors", workspaceAppId: "character-vitality-endeavors",
  mapOverlayProjections: [], artifactContracts: [], povAuthorityGrants: ["treasury_spend"],
  pressureEmitters: [
    { emitterId: "endeavor_deadline", tableId: "endeavor_projects", actorField: "ownerEntityId", lens: "personal",
      templateKey: "endeavor_deadline", fields: ["title", "dueClockMs"], requires: { status: "active", dueClockMs: { present: true } } },
    { emitterId: "material_shortage", tableId: "endeavor_projects", actorField: "ownerEntityId", lens: "personal",
      templateKey: "material_shortage", fields: ["title", "shortage"], requires: { status: "active", shortage: { present: true } } },
  ],
} as const satisfies PackV53Meta;

const material = obj({ label: text, quantity: positive });
const recipeFields = {
  title: text, category: text, requiredMaterials: arr(material), segments: positive,
  requiredPlaceKind: opt(oneOf(["region","settlement","property","building","floor","room","zone"])),
  knownByEntityIds: arr(text,{uniqueItems:true,minItems:1}),
};
const knownRecipe = obj({ ...recipeFields, recipeId: text, ownerEntityId: text });
const recipeReceipt = obj({ recipeId: text, copies: arr(obj({ ownerEntityId: text, recipeId: text })) });
const fields = {
  kind: oneOf(["craft","research","training","construction","scheme","downtime"]), title: text, goalSummary: text,
  workshopPlaceId: opt(text), recipeId: opt(text), currency: opt(text), dueClockMs: opt(integer),
  periodMs: opt(positive), costPerStepMinor: opt(natural),
};
const project = obj({
  ...fields, projectId: text, ownerEntityId: text, filled: natural, segments: positive, collaboratorEntityIds: names,
  allocatedBudgetMinor: natural, spentMinor: natural, allocatedMaterials: arr(material), consumedMaterials: arr(material),
  requiredMaterials: arr(material), shortage: opt(text), nextStepClockMs: opt(integer),
  pendingStepClockMs: opt(integer), remainingSteps: opt(natural), pressureGroup: opt(lit("material_shortage")),
  status: oneOf(["active","ready","completed"]), outputLabel: opt(text), outputEntityId: opt(text), progress: text,
});
const step = obj({ stepId: text, projectId: text, ordinal: positive, label: text, completed: bool(), note: opt(text) });
const own = { projectId: text, actorEntityId: text };

export const endeavorsCraftingBlueprint = definePackV54({
  ...rules(id, "Projects and crafting", "Plan work, gather supplies, share tasks and see what remains."),
  components: [], guestSource: guestTools + officeAuthorityGuestHelper + tickGuestHelper + endeavorSource,
  tables: [
    defineBlueprintTable({ tableId: "endeavor_projects", schema: project, uniqueBy: "projectId",
      indexMap: { ownerEntityId: "ownerEntityId", placeId: "workshopPlaceId", statusKey: "status",
        sortText: "title", parentRecordId: "pressureGroup", numA: "pendingStepClockMs", numB: "dueClockMs" },
      refs: [entity("ownerEntityId"),entity("workshopPlaceId"),entity("outputEntityId"),record("recipeId","recipes_blueprints")],
      omnibarIndex: { label: "title", subtitle: "progress" } }),
    defineBlueprintTable({ tableId: "recipes_blueprints", schema: knownRecipe, uniqueBy: "recipeId",
      indexMap: { ownerEntityId: "ownerEntityId", sortText: "title", statusKey: "category", numA: "segments" },
      refs: [entity("ownerEntityId")], omnibarIndex: { label: "title", subtitle: "category" } }),
    defineBlueprintTable({ tableId: "milestone_steps", schema: step, uniqueBy: ["projectId","ordinal"],
      indexMap: { parentRecordId: "projectId", numA: "ordinal", sortText: "label" },
      refs: [record("projectId","endeavor_projects","cascade")], omnibarIndex: { label: "label" } }),
  ],
  verbs: [
    verb("start_endeavor","Start a project","Set a goal and choose a known plan or a number of steps.","pov_actor",
      obj({ ...fields, actorEntityId: text, segments: opt(positive) }),project,"startProject"),
    verb("allocate_materials_or_budget","Set aside supplies","Add materials or funds to this project.","pov_actor",
      obj({ ...own, materials: opt(arr(material)), budgetMinor: opt(positive), currency: opt(text) }),project,"allocate"),
    verb("assign_collaborator","Manage collaborators","Invite a person to help or end their assignment.","pov_actor",
      obj({ ...own, collaboratorEntityId: text, assigned: bool() }),project,"assign"),
    verb("log_downtime_step","Record progress","Record one completed step and use the supplies it needs.","pov_actor",
      obj({ ...own, label: text, note: opt(text) }),step,"downtime"),
    verb("register_recipe_or_blueprint","Record a plan","Specify the materials, work site and people who know this plan.","gm_steward",
      obj({ ...recipeFields, recipeId: opt(text) }),recipeReceipt,"registerRecipe"),
    verb("complete_endeavor_output","Finish a project","Record the outcome of the completed work.","gm_steward",
      obj({ projectId: text, outputLabel: text, outputEntityId: opt(text) }),project,"completeProject"),
  ],
  hooks: [{ hookId: "endeavor_progress", scheduleId: "endeavor_progress", event: "onPeriodTick", priority: 30,
    minGranularity: "narrative", hookClass: "transactional", handlerSource: "periodProgress" }],
  salienceEmitters: v53Meta.pressureEmitters.map(({emitterId}) => ({emitterId, maxSlotsPerActor: 1})),
  viewSpecs: packViews(id),
}, v53Meta);
