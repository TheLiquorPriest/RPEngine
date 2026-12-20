// CORE §9.1, API ch. 7, UX §4. Authoring, stored bundles and the JSON-only guest ABI.
import { arr, bool, compile, int, map, num, obj, oneOf, opt, str, unknown, type Static } from "@earendil-works/pi-schema";
import {
  blueprintGranularitySchema, entityKindSchema, ruleBindingPolicySchema, portalPermeabilitySchema,
  physicalParentEdgeSchema, competenceEnvelopeSchema, scalarAmountSchema, type ScalarAmount,
} from "../../kernel/types";
import { formatMacroValue } from "../../macros/evaluator/render";
import { BlueprintAudienceSchema, VIEW_SPEC_HOST_SLOTS, ViewNodeSchema } from "../viewspec";

export type { BlueprintGranularity, BlueprintBudgetFault, RuleBindingPolicy, ScalarAmount } from "../../kernel/types";
export { blueprintBudgetFaultSchema, scalarAmountSchema } from "../../kernel/types";
export const id = str({ pattern: "^[a-zA-Z][a-zA-Z0-9_-]*$" });
export const text = str({ pattern: "\\S" });
export const identifiers = arr(id, { uniqueItems: true });
const audiences = arr(BlueprintAudienceSchema, { minItems: 1, uniqueItems: true });
const hostSlot = oneOf(VIEW_SPEC_HOST_SLOTS);
const semver = str({ pattern: "^(0|[1-9]\\d*)\\.(0|[1-9]\\d*)\\.(0|[1-9]\\d*)(?:-[\\w.-]+)?(?:\\+[\\w.-]+)?$" });
const schema = map(unknown());
export const approvalPolicySchema = oneOf(["auto","preview_before_commit","owner_confirm"]);
export const BlueprintVerbSpecSchema = obj({
  name: id, title: text, description: text, inputSchema: schema, outputSchema: schema,
  audience: BlueprintAudienceSchema, approvalPolicy: approvalPolicySchema,
  wordedStepTemplate: opt(text), wordedReceiptTemplate: opt(text), handlerSource: text,
});
export type BlueprintVerbSpec = Static<typeof BlueprintVerbSpecSchema>;
export const hookEventSchema = oneOf(["beforeEvent","onEvent","onClockTick","onTurnClose"]);
export const BlueprintHookSpecSchema = obj({
  hookId: id, event: hookEventSchema, priority: int(), eventFilter: opt(text), scheduleId: opt(id),
  minGranularity: oneOf(["narrative","detailed","simulation"]), handlerSource: text,
});
export type BlueprintHookSpec = Static<typeof BlueprintHookSpecSchema>;

// Target paths are relative to the nodes array. Values come only from the
// selected entity in this Blueprint. No expressions or dynamic code on GET.
const binding = obj({ target: text, componentId: id, path: str() });
export const BlueprintViewSpecTemplateSchema = obj({
  hostSlot, specId: id, title: text, entityKindFilter: opt(entityKindSchema), audiences,
  nodes: arr(ViewNodeSchema,{ minItems: 1 }), bindings: opt(arr(binding)),
});
export type BlueprintViewSpecTemplate = Static<typeof BlueprintViewSpecTemplateSchema>;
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
  id, semver, defaultGranularity: blueprintGranularitySchema,
  guidanceFragments: arr(obj({
    fragmentId: id, audiences, loadCondition: oneOf(["always_when_active","scene_entity_present","on_tool_search"]),
    markdownPath: str({ pattern: "^(?!/)(?!.*(?:^|/)\\.\\.(?:/|$))[^\\\\]+\\.md$" }),
  })),
  salienceEmitters: opt(arr(obj({ emitterId: id, maxSlotsPerActor: int({ minimum: 1, maximum: 12 }) }))),
  competenceContributors: opt(arr(str({ pattern: "^[a-zA-Z][a-zA-Z0-9_.-]*$" }), { uniqueItems: true })),
  bestiaryTables: opt(arr(obj({ tableId: id, schemaRef: text }))),
};
export const BlueprintCreativeExportsSchema = obj({ ...creative, viewSpecs: arr(obj({ hostSlot, specAstRef: text })) });
type DeepReadonly<T> = { readonly [K in keyof T]: DeepReadonly<T[K]> };
export type BlueprintCreativeExports = DeepReadonly<Static<typeof BlueprintCreativeExportsSchema>>;
export const BlueprintDefinitionSchema = obj({
  ...creative, title: text, description: text, dependencies: opt(identifiers), defaultRuleBindingPolicy: ruleBindingPolicySchema,
  components: arr(BlueprintComponentSpecSchema), relations: arr(BlueprintRelationSpecSchema),
  archetypes: arr(BlueprintArchetypeSchema), verbs: arr(BlueprintVerbSpecSchema), hooks: arr(BlueprintHookSpecSchema),
  viewSpecs: arr(BlueprintViewSpecTemplateSchema), evolveState: opt(text), guestSource: opt(str()), guestModuleSource: opt(str()),
});
export const BlueprintBundleSchema = BlueprintDefinitionSchema;
export type BlueprintDefinition = Static<typeof BlueprintDefinitionSchema>;
export type BlueprintBundle = Static<typeof BlueprintBundleSchema>;
const bundleValidator = compile(BlueprintBundleSchema);
export function defineBlueprint(definition: BlueprintDefinition): BlueprintBundle {
  const parsed = bundleValidator.validate(definition);
  if (!parsed.ok) throw new TypeError("Invalid Blueprint " + parsed.errors.map(e => e.path + " " + e.message).join(", "));
  if (definition.guestSource!=null && definition.guestModuleSource!=null) throw new TypeError("Choose one guest source");
  return definition;
}
export function creativeExports(b: BlueprintBundle): BlueprintCreativeExports {
  const { id, semver, defaultGranularity, guidanceFragments, salienceEmitters, competenceContributors, bestiaryTables } = b;
  return { id, semver, defaultGranularity, guidanceFragments, salienceEmitters, competenceContributors,
    bestiaryTables, viewSpecs: b.viewSpecs.map(({ hostSlot, specId }) => ({ hostSlot, specAstRef: specId })) };
}

export const BlueprintEventSchema = obj({
  type: text, entityId: opt(text), scheduleId: opt(text), periodKey: opt(text), data: opt(unknown()),
  phase: opt(hookEventSchema),
});
export type BlueprintEvent = Static<typeof BlueprintEventSchema>;
export const CausalEnvelopeSchema = obj({
  output: opt(unknown()),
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
export const bp = Object.freeze({ defineBlueprint,formatScalarAmount,addScalarAmounts,isVagueAmount });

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
