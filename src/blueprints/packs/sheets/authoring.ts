// CORE §§3.3, 9.1 and UX §4. Shared declarations for the five rules sheets.
// Only the selected fragments supply guidance. Guest code travels with each bundle.
import type { BlueprintBundle, BlueprintVerbSpec } from "../../sdk/schema";
import type { BlueprintAudience, Field, NodeOf } from "../../viewspec";

export function rules(id: string, title: string, description: string) {
  const fragment = (role: string, audiences: BlueprintAudience[]) => ({
    fragmentId: id + "-" + role, audiences, loadCondition: "scene_entity_present" as const,
    markdownPath: ".skills/blueprints/fragments/" + id + "-" + role + ".md",
  });
  return {
    id, title, description, semver: "1.0.0", defaultGranularity: "detailed", defaultRuleBindingPolicy: "log_and_reconcile",
    dependencies: [], relations: [], archetypes: [], hooks: [],
    guidanceFragments: [fragment("actor", ["pov_actor"]), fragment("steward", ["gm_steward", "author_horizon", "workshop_architect"])],
  } satisfies Partial<BlueprintBundle>;
}

export function verb(name: string, title: string, description: string, audience: BlueprintAudience,
  inputSchema: BlueprintVerbSpec["inputSchema"], outputSchema: BlueprintVerbSpec["outputSchema"],
  handlerSource: string, approvalPolicy: BlueprintVerbSpec["approvalPolicy"] = "auto"): BlueprintVerbSpec {
  return { name, title, description, audience, approvalPolicy, inputSchema, outputSchema, handlerSource,
    wordedStepTemplate: title };
}

export function form(action: BlueprintVerbSpec, fields: Field[], submitLabel: string): NodeOf<"VerbForm"> {
  return { type: "VerbForm", triggerLabel: action.title, title: action.title, verb: action.name, audience: action.audience,
    inputSchemaRef: action.name, fields: [{ key: "entityId", label: "Character", kind: "text", required: true }, ...fields],
    previewMode: "dry_run", submitLabel };
}

export const castAudiences: BlueprintAudience[] = ["pov_actor", "gm_steward", "author_horizon"];
export function bind(componentId: string, targets: Record<string, string>) {
  return Object.entries(targets).map(([target, path]) => ({ target, componentId, path }));
}

// A replacement retracts this contributor's previous domains only. Keep biography,
// other packs' training, grants, limitations and origin lenses in the same envelope.
export const training = `
function competencePatch(entityId, contributions) {
  const actor = bp.entity(entityId);
  if (actor?.kind !== "person") throw new Error("Select a character");
  const base = actor.competence ?? { entityId, backgroundLensIds: [], hardLimitations: [], authorityGrants: [] };
  const domains = new Map(Object.entries(base.domains ?? {}).filter(([,d]) =>
    d.source !== "blueprint" || d.blueprintId !== snapshot.blueprintId));
  for (const [name, tier, basis] of contributions) {
    if (!name.trim()) throw new Error("Missing training domain");
    if (!domains.has(name)) domains.set(name, { tier, basis, source: "blueprint", blueprintId: snapshot.blueprintId });
  }
  return { entityId, competence: { ...base, domains: Object.fromEntries(domains) } };
}
function words(label) {
  return label.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/_/g, " ");
}
`;
