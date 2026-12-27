// CORE §9.1, API ch. 7, UX §4. Authoring, stored bundles and the JSON-only guest ABI.
import { arr, bool, compile, int, lit, map, num, obj, oneOf, opt, str, union, unknown, type Static } from "@earendil-works/pi-schema";
import {
  blueprintGranularitySchema, entityKindSchema, ruleBindingPolicySchema, portalPermeabilitySchema,
  physicalParentEdgeSchema, competenceEnvelopeSchema, scalarAmountSchema, type ScalarAmount,
} from "../../kernel/types";
import { formatMacroValue } from "../../macros/evaluator/render";
import { SUITE_IDS, ViewSpecV3NodeSchema, WORKSPACE_APP_IDS, OFFICE_AUTHORITY_GRANTS, MapOverlayProjectionSchema, BlueprintAudienceSchema, VIEW_SPEC_V2_HOST_SLOTS, ViewNodeSchema, viewMetadata } from "../viewspec";

export type { BlueprintGranularity, RuleBindingPolicy, ScalarAmount } from "../../kernel/types";
export { scalarAmountSchema } from "../../kernel/types";
export const blueprintBudgetFaultSchema=obj({
  blueprintId:str(), hookOrVerb:str(), rollbackConfirmed:lit(true), plainRemediation:str(),
  limitKind:oneOf([
  "cpu_fuel","host_query_cap","host_write_cap","cascade_budget","cyclic_reentrancy","wasm_memory","timeout",
  ]),
  reason:opt(oneOf(["host_query_budget","host_write_budget","verb_depth_budget","reentrancy_cycle"])),
});
export type BlueprintBudgetFault=Readonly<Static<typeof blueprintBudgetFaultSchema>>;
export const id = str({ pattern: "^[a-zA-Z][a-zA-Z0-9_-]*$" });
export const text = str({ pattern: "\\S" });
export const identifiers = arr(id, { uniqueItems: true });
const audiences = arr(BlueprintAudienceSchema, { minItems: 1, uniqueItems: true });
const hostSlot = oneOf(VIEW_SPEC_V2_HOST_SLOTS);
const semver = str({ pattern: "^(0|[1-9]\\d*)\\.(0|[1-9]\\d*)\\.(0|[1-9]\\d*)(?:-[\\w.-]+)?(?:\\+[\\w.-]+)?$" });
const schema = map(unknown());
export const approvalPolicySchema = oneOf(["auto","preview_before_commit","owner_confirm"]);
export const BlueprintVerbSpecSchema = obj({
  name: id, title: text, description: text, inputSchema: schema, outputSchema: schema,
  audience: BlueprintAudienceSchema, approvalPolicy: approvalPolicySchema,
  readOnly:opt(bool()),
  authorityGrant:opt(oneOf(OFFICE_AUTHORITY_GRANTS)),
  authorityTargets:opt(arr(obj({arg:id,tableId:opt(id),blueprintId:opt(id),
    lookupMode:opt(oneOf(["record_id","actor_pair","actor_key_match","actor_modifier"])),backingTableId:opt(id),
    alternateGrants:opt(arr(oneOf(OFFICE_AUTHORITY_GRANTS)))}),{minItems:1})),
  public:opt(bool()), wordedStepTemplate: opt(text), wordedReceiptTemplate: opt(text), handlerSource: text,
});
export type BlueprintVerbSpec = Static<typeof BlueprintVerbSpecSchema>;
// CORE §15.4. The named inspections also cover already mounted definitions.
export const inspections = new Set(["preview_odds","check_authority","read_sky","check_schedule","project_date","lint_loadout",
  "check_language_fluency","trace_known_bridge","inspect_room_stash","check_local_etiquette","check_local_forecast",
  "inspect_cover_and_range","inspect_charter_and_laws"]);
export function isInspection(spec:Pick<BlueprintVerbSpec,"name"|"readOnly">) {
  return spec.readOnly===true || inspections.has(spec.name);
}
export const hookEventSchema = oneOf(["beforeEvent","onEvent","onClockTick","onTurnClose","onBeforeVerb","onAfterVerb","onPeriodTick","onEntityDeath"]);
export const BlueprintHookSpecSchema = obj({
  hookId: id, hookClass: opt(oneOf(["transactional","advisory"])), event: hookEventSchema, priority: int(), eventFilter: opt(text), scheduleId: opt(id),
  minGranularity: oneOf(["narrative","detailed","simulation"]), handlerSource: text,
});
export type BlueprintHookSpec = Static<typeof BlueprintHookSpecSchema>;

// Target paths are relative to the nodes array. Values come only from the
// selected entity in this Blueprint. No expressions or dynamic code on GET.
const binding = obj({ target: text, componentId: id, path: str() });
export const BlueprintViewSpecTemplateSchema = obj({
  ...viewMetadata, hostSlot, specId: id, title: text, entityKindFilter: opt(entityKindSchema), audiences,
  nodes: arr(union([ViewNodeSchema,ViewSpecV3NodeSchema]),{ minItems: 1 }), bindings: opt(arr(binding)),
});
export type BlueprintPackViewSpec=Static<typeof BlueprintViewSpecTemplateSchema>;
// A v52 authoring helper builds bound nodes directly. Declarations are
// validated as a whole and expanded by the host after the named reads.
export type BlueprintViewSpecTemplate<Node extends BlueprintPackViewSpec["nodes"][number]=Static<typeof ViewNodeSchema>> =
  Omit<BlueprintPackViewSpec,"nodes">&{nodes:Node[]};
export const BlueprintComponentSpecSchema = obj({ componentId: id, schema, audiences: opt(audiences) });
export const BlueprintRelationSpecSchema = obj({ relationId: id, schema, audiences: opt(audiences) });
export const BlueprintArchetypeSchema = obj({
  archetypeId: id, label: text, entityKind: entityKindSchema, defaultComponents: map(unknown()), competenceTags: opt(identifiers),
});
export type BlueprintArchetype = Static<typeof BlueprintArchetypeSchema>;
export type BlueprintComponentSpec = Static<typeof BlueprintComponentSpecSchema>;
export type BlueprintRelationSpec = Static<typeof BlueprintRelationSpecSchema>;
export const BlueprintConfigSchema = obj({
  granularity:opt(blueprintGranularitySchema),ruleBindingPolicy:opt(ruleBindingPolicySchema),
  pausedHooks:opt(identifiers),pausedVerbs:opt(identifiers),verbApprovalPolicies:opt(map(approvalPolicySchema)),enabled:opt(bool()),
});
export type BlueprintConfig = Static<typeof BlueprintConfigSchema>;

const creative = {
  suiteId:opt(oneOf(SUITE_IDS)),workspaceAppId:opt(oneOf(WORKSPACE_APP_IDS)),mapOverlayProjections:opt(arr(MapOverlayProjectionSchema)),
  id, semver, defaultGranularity: blueprintGranularitySchema,
  guidanceFragments: arr(obj({
    fragmentId: id, audiences, loadCondition: oneOf(["always_when_active","scene_entity_present","on_tool_search"]),
    markdownPath: str({ pattern: "^(?!/)(?!.*(?:^|/)\\.\\.(?:/|$))[^\\\\]+\\.md$" }),
  })),
  salienceEmitters: opt(arr(obj({ emitterId: id, maxSlotsPerActor: int({ minimum: 1, maximum: 12 }) }))),
  competenceContributors: opt(arr(str({ pattern: "^[a-zA-Z][a-zA-Z0-9_.-]*$" }), { uniqueItems: true })),
  bestiaryTables: opt(arr(obj({ tableId: id, schemaRef: text }))),
};
const indexMap = obj({
  ownerEntityId:opt(text),targetEntityId:opt(text),parentRecordId:opt(text),placeId:opt(text),statusKey:opt(text),
  sortNum:opt(text),sortText:opt(text),numA:opt(text),numB:opt(text),textA:opt(text),tags:opt(text),
});
const reference = obj({ field:text, targetKind:oneOf(["entity","blueprint_record"]), targetBlueprintId:opt(id),
  targetTableId:opt(id), onDelete:oneOf(["restrict","cascade","set_null"]) });
export const BlueprintTableSpecSchema = obj({
  tableId:id, schema, indexMap:opt(indexMap), uniqueBy:opt(union([text,arr(text,{minItems:1,uniqueItems:true})])),
  refs:opt(arr(reference)), audiences:opt(audiences), public:opt(bool()),
  omnibarIndex:opt(obj({ label:text,subtitle:opt(text),tags:opt(text) })),
});
export type BlueprintTableSpec = Static<typeof BlueprintTableSpecSchema>;
const validTable = compile(BlueprintTableSpecSchema);
export function defineBlueprintTable(table:BlueprintTableSpec):BlueprintTableSpec {
  if (!validTable.check(table)) throw new TypeError("Invalid Blueprint table");
  compile(table.schema);
  const refs=table.refs ?? [];
  if (new Set(refs.map(r=>r.field)).size!==refs.length || refs.some(r=>r.targetKind==="blueprint_record"
    ? !r.targetTableId : r.targetTableId || r.targetBlueprintId)) throw new TypeError("Invalid table references");
  const paths=[...Object.values(table.indexMap ?? {}),...Object.values(table.omnibarIndex ?? {}),
    ...[table.uniqueBy ?? []].flat(),...refs.map(r=>r.field)];
  if (paths.some(path=>path.split(".").some(k=>!k || ["__proto__","prototype","constructor"].includes(k))))
    throw new TypeError("Invalid table field path");
  return table;
}
const slot = {key:text,label:text,priority:opt(int()),query:opt(id),field:opt(text),specId:opt(id)};
export const ExtendsWorkspaceSchema = obj({
  target:text,titleOverride:opt(text),after:opt(identifiers),maxPriority:opt(int()),query:opt(id),tableId:opt(id),
  subTabs:opt(arr(obj(slot),{maxItems:5})),
  joinedColumns:opt(arr(obj({...slot,sortable:bool(),indexed:opt(bool())}),{maxItems:2})),
  badges:opt(arr(obj(slot),{maxItems:2})),detailSections:opt(arr(obj(slot))),
  rowActions:opt(arr(obj({...slot,verb:id}),{maxItems:1})),
});
export const BlueprintCreativeExportsSchema = obj({ ...creative, extendsWorkspace:opt(ExtendsWorkspaceSchema), viewSpecs: arr(obj({ hostSlot, specAstRef: text })) });
type DeepReadonly<T> = { readonly [K in keyof T]: DeepReadonly<T[K]> };
export type BlueprintCreativeExports = DeepReadonly<Static<typeof BlueprintCreativeExportsSchema>>;
// CORE 16.4. Host metadata is validated and persisted with the bundle.
export const PackStudioBindingsSchema = obj({
  quickDockTile:opt(obj({workspaceAppId:opt(text),title:text,coreRoute:opt(text),summarySlot:opt(text),alertSlot:opt(text),order:num()})),
  workspaceTitleOverride:opt(obj({targetWorkspaceAppId:text,title:text,priority:num()})),
  entityInspectorTargets:opt(arr(obj({entityKind:oneOf(["collective","place","item","vehicle","person"]),
    workspaceAppId:text,targetSpecId:text,priority:opt(num()),label:opt(text)}))),
  conservationSlotActions:opt(arr(obj({slotKind:opt(text),label:text,verb:text,argKey:opt(text),recordTableId:opt(text),icon:opt(text)}))),
  sceneHeaderSlots:opt(obj({
    storyDate:opt(obj({label:opt(text),timeLabel:opt(text),tableId:opt(text),projectorSlot:opt(text)})),
    weather:opt(obj({label:opt(text),projectorSlot:opt(text)})),
  })),
});
// The vocabulary names projection slots, including the scene header's weather slot.
const projectorSlots = {spendable_cash:1,card_alert:1,vehicle:1,weather:1,unread_comms:1,conditions:1,
  urgent_vows:1,offices:1,story_date:1,custom_pressure:1};
export const PackV54DeclarationsSchema = obj({
  authorityProvider:opt(obj({officeTableId:text,holderField:text,collectiveField:text,grantsField:text,
    validUntilField:opt(text),activeStatuses:arr(text),relationType:lit("holds_office_in"),relationIdPrefix:str()})),
  clockBoundaryDriver:opt(obj({calendarTableId:text,localStatusKey:text,configField:text,scheduleId:text,
    participantListFields:arr(text),periodKind:lit("calendar_day")})),
  periodSchedules:opt(arr(obj({scheduleId:text,event:oneOf(["onClockTick","onPeriodTick"]),
    cadence:oneOf(["daily","hourly","payday_1_15","scheduled_timestamps","interval_elapsed"]),
    minGranularity:opt(oneOf(["narrative","detailed","simulation"])),sourceTableId:text,activeStatuses:opt(arr(text)),
    excludedStatuses:opt(arr(text)),entitySelector:oneOf(["place","owner","target","all_active_owners"]),
    startAtField:opt(text),endAtField:opt(text),timestampArrayField:opt(text),expiryField:opt(text),
    participantClosure:opt(obj({linkFields:arr(text),targetTableId:text,parentFilterValue:opt(text)})),stoppingHingeVerb:opt(text)}))),
  actorBriefProjectors:opt(arr(obj({slot:oneOf(Object.keys(projectorSlots) as (keyof typeof projectorSlots)[]),
    customSlotKey:opt(text),label:opt(text),tableId:text,matchMode:oneOf(["owner","target","place","field_equals_actor","global_active"]),
    matchField:opt(text),includeStatuses:opt(arr(text)),excludeStatuses:opt(arr(text)),textFields:opt(arr(text)),
    countField:opt(text),currencyFields:opt(arr(text)),vehicleFields:opt(arr(text))}))),
  competenceContributors:opt(arr(obj({tableId:text,mode:oneOf(["ranked_skills_map","trait_row","office_authority","condition_limitation"]),
    activeStatusKey:opt(text),validUntilField:opt(text),skillsField:opt(text),idField:opt(text),titleField:opt(text),summaryField:opt(text)}))),
  promiseBindings:opt(arr(obj({promiseKinds:arr(text),tableId:text,hookId:opt(text),linkField:opt(text)}))),
  artifactArchetypeBindings:opt(arr(obj({archetypes:arr(text),deliveryMode:oneOf(["advisory_hook","message_copy_fallback"]),
    fallbackTableId:opt(text),threadTableId:opt(text)}))),
  studioBindings:opt(PackStudioBindingsSchema),
});
export const briefSlots=Object.fromEntries(Object.keys(projectorSlots).map(key=>[key,key])) as {[K in keyof typeof projectorSlots]: K};
const definition = {
  v54:opt(PackV54DeclarationsSchema),
  tables:opt(arr(BlueprintTableSpecSchema)),extendsWorkspace:opt(ExtendsWorkspaceSchema),
  dependencyRanges:opt(map(text)),
  ...creative, title: text, description: text, defaultRuleBindingPolicy: ruleBindingPolicySchema,
  components: arr(BlueprintComponentSpecSchema), relations: arr(BlueprintRelationSpecSchema),
  archetypes: arr(BlueprintArchetypeSchema), verbs: arr(BlueprintVerbSpecSchema), hooks: arr(BlueprintHookSpecSchema),
  viewSpecs: arr(BlueprintViewSpecTemplateSchema), evolveState: opt(text), guestSource: opt(str()), guestModuleSource: opt(str()),
};
const dependencies = union([identifiers,arr(obj({blueprintId:id,semverRange:text}))]);
export const BlueprintDefinitionSchema = obj({...definition,dependencies:opt(dependencies)});
// The installed format preserves stable dependency IDs for catalog traversal.
export const BlueprintBundleSchema = obj({...definition,dependencies:opt(identifiers)});
export type BlueprintDefinition = Static<typeof BlueprintDefinitionSchema>;
export type BlueprintBundle = Static<typeof BlueprintBundleSchema>;
const bundleValidator = compile(BlueprintDefinitionSchema);
export function defineBlueprint(definition: BlueprintDefinition): BlueprintBundle {
  const parsed = bundleValidator.validate(definition);
  if (!parsed.ok) throw new TypeError("Invalid Blueprint " + parsed.errors.map(e => e.path + " " + e.message).join(", "));
  if (definition.guestSource!=null && definition.guestModuleSource!=null) throw new TypeError("Choose one guest source");
  for (const t of definition.tables ?? []) defineBlueprintTable(t);
  const ranges = new Map(Object.entries(definition.dependencyRanges ?? {}));
  const ids = definition.dependencies?.map(d=>{
    if (typeof d==="string") return d;
    if (ranges.has(d.blueprintId)) throw new TypeError("Duplicate dependency range");
    ranges.set(d.blueprintId,d.semverRange);
    return d.blueprintId;
  });
  if (new Set(ids).size!==(ids?.length ?? 0) || [...ranges.keys()].some(k=>!ids?.includes(k)))
    throw new TypeError("Check dependency names and ranges");
  const {dependencies:declared,...fields}=definition;
  const declaredWorkspace=definition.viewSpecs.find(s=>s.partialAudienceStrip);
  if (declaredWorkspace) {
    fields.workspaceAppId??=declaredWorkspace.workspaceAppId;
    fields.suiteId??=declaredWorkspace.suiteId;
  }
  const panels=definition.viewSpecs.filter(s=>s.extendsWorkspace);
  if (panels.length) {
    const target=panels[0].extendsWorkspace!.target;
    if (panels.some(s=>s.extendsWorkspace!.target!==target) || fields.extendsWorkspace && fields.extendsWorkspace.target!==target)
      throw new TypeError("Choose a single provider for this workspace extension");
    const subTabs=[...fields.extendsWorkspace?.subTabs ?? []];
    for (const panel of panels) if (!subTabs.some(t=>t.specId===panel.specId)) {
      const {tabId,priority}=panel.extendsWorkspace!;
      subTabs.push({key:definition.id+"."+(tabId ?? panel.specId),label:panel.title,specId:panel.specId,priority});
    }
    if (subTabs.length>5) throw new TypeError("Choose up to five workspace tabs");
    fields.extendsWorkspace={...fields.extendsWorkspace,target,subTabs};
    const title=panels.map(p=>p.extendsWorkspace!).filter(p=>p.titleOverride)
      .sort((a,b)=>(b.priority ?? 0)-(a.priority ?? 0))[0];
    const studio=fields.v54?.studioBindings;
    if (title && !studio?.workspaceTitleOverride) {
      const [prefix]=target.split(":",1);
      const targetWorkspaceAppId=WORKSPACE_APP_IDS.find(id=>id===prefix) ?? target;
      fields.v54={...fields.v54,studioBindings:{...studio,
        workspaceTitleOverride:{targetWorkspaceAppId,title:title.titleOverride!,priority:title.priority ?? 0}}};
    }
  }
  const studio=fields.v54?.studioBindings;
  if (fields.v54 && studio?.conservationSlotActions) {
    fields.v54={...fields.v54,studioBindings:{...studio,
      conservationSlotActions:studio.conservationSlotActions.map(action=>({...action,argKey:action.argKey ?? "recordId"}))}};
  }
  return {...fields,...(declared && {dependencies:ids}),...(ranges.size && {dependencyRanges:Object.fromEntries(ranges)})};
}
export function creativeExports(b: BlueprintBundle): BlueprintCreativeExports {
  const { id, semver, defaultGranularity, guidanceFragments, salienceEmitters, competenceContributors, bestiaryTables } = b;
  return { extendsWorkspace:b.extendsWorkspace,suiteId:b.suiteId,workspaceAppId:b.workspaceAppId,mapOverlayProjections:b.mapOverlayProjections,id, semver, defaultGranularity, guidanceFragments, salienceEmitters, competenceContributors,
    bestiaryTables, viewSpecs: b.viewSpecs.map(({ hostSlot, specId }) => ({ hostSlot, specAstRef: specId })) };
}

export const BlueprintEventSchema = obj({
  blueprintId:opt(id),
  type: text, entityId: opt(text), scheduleId: opt(text), periodKey: opt(text), data: opt(unknown()),
  phase: opt(hookEventSchema),
});
export type BlueprintEvent = Static<typeof BlueprintEventSchema>;
export const CausalEnvelopeSchema = obj({
  output: opt(unknown()), hasMore:opt(bool()),remainingSteps:opt(int({minimum:0})), centDrift: opt(union([num(),map(num())])),
  componentWrites: opt(arr(obj({ componentId: id, entityId: text, data: unknown() }))),
  archetypeWrites: opt(arr(BlueprintArchetypeSchema)),
  entityPatches: opt(arr(obj({ entityId: text, attributes: opt(map(unknown())), physicalParent: opt(physicalParentEdgeSchema),
    competence: opt(competenceEnvelopeSchema), aliveOrIntact: opt(bool()), presence: opt(oneOf(["present","away"])) }))),
  salienceSignals: opt(arr(obj({ actorId: text, text, emitterId: id }))),
  portalModifiers: opt(arr(obj({ portalId: text, permeability: portalPermeabilitySchema }))),
  authorityGrants: opt(arr(obj({ entityId: text, authority: text, revoke: opt(bool()) }))),
  horizonUpdates: opt(arr(obj({ horizonId: text, kind: oneOf(["arc","thread","horizon","quest"]), title: text,
    payload: map(unknown()), dueClockMs: opt(num()), discoveredBySeatIds: opt(arr(text)) }))),
  emitEvents: opt(arr(BlueprintEventSchema)), wordedSummary: opt(text),
});
export type CausalEnvelope = Static<typeof CausalEnvelopeSchema>;
export const bp = Object.freeze({ defineBlueprint,defineBlueprintTable,formatScalarAmount,addScalarAmounts,isVagueAmount });

export function isVagueAmount(value: unknown): value is Extract<ScalarAmount,{ kind: "vague" }> {
  return amount.check(value) && value.kind === "vague";
}
const amount = compile(scalarAmountSchema);
export function formatScalarAmount(value: ScalarAmount) {
  if (!amount.check(value)) throw new TypeError("Invalid amount");
  return formatMacroValue(value);
}
export function addScalarAmounts(a: ScalarAmount, b: ScalarAmount): ScalarAmount {
  if (!amount.check(a) || !amount.check(b)) throw new TypeError("Invalid amount");
  if (a.kind === "vague" || b.kind === "vague") {
    const bands = ["trivial","modest","significant","heavy","ruinous"] as const;
    const band = bands[Math.max(a.kind === "vague" ? bands.indexOf(a.band) : -1,
      b.kind === "vague" ? bands.indexOf(b.band) : -1)];
    return { kind: "vague", band, prose: [a,b].map(formatScalarAmount).join(" + ") };
  }
  if (a.unit !== b.unit) throw new RangeError("Amounts have different units");
  const digits = Math.max(a.minorUnits ?? 0,b.minorUnits ?? 0);
  const fixed = a.minorUnits != null && b.minorUnits != null;
  const value = fixed ? Number((a.value + b.value).toFixed(digits)) : a.value + b.value;
  if (!Number.isFinite(value)) throw new RangeError("Amount overflow");
  return { kind: "exact", unit: a.unit, value, ...(fixed && { minorUnits: digits }) };
}
