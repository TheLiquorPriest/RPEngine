// CORE §§3.3, 9.1 and UX §4. Shared declarations for the five rules sheets.
// Only the selected fragments supply guidance. Guest code travels with each bundle.
import type { BlueprintBundle, BlueprintVerbSpec } from "../../sdk/schema";
import type { BlueprintAudience, Field, NodeOf } from "../../viewspec";

export function guidanceFragments(id: string): BlueprintBundle["guidanceFragments"] {
  const fragment = (role: string, audiences: BlueprintAudience[]) => ({
    fragmentId: id + "-" + role, audiences, loadCondition: "scene_entity_present" as const,
    markdownPath: ".skills/blueprints/fragments/" + id + "-" + role + ".md",
  });
  return [fragment("actor", ["pov_actor"]), fragment("steward", ["gm_steward", "author_horizon", "workshop_architect"])];
}

export function rules(id: string, title: string, description: string) {
  return {
    id, title, description, semver: "1.0.0", defaultGranularity: "detailed", defaultRuleBindingPolicy: "log_and_reconcile",
    dependencies: [], relations: [], archetypes: [], hooks: [],
    guidanceFragments: guidanceFragments(id),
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
    inputSchemaRef: action.name, fields: [person(), ...fields],
    previewMode: "dry_run", submitLabel };
}

export const castAudiences: BlueprintAudience[] = ["pov_actor", "gm_steward", "author_horizon"];
export function bind(componentId: string, targets: Record<string, string>) {
  return Object.entries(targets).map(([target, path]) => ({ target, componentId, path }));
}

// Story clocks count elapsed time. Do not infer an Earth date from their origin.
export const storyTime = `
function storyStamp(ms) {
  const day=Math.floor(ms/86400000);
  const minutes=Math.floor((ms-day*86400000)/60000);
  const hour=Math.floor(minutes/60);
  return "Day "+(day+1)+" · "+(hour%12 || 12)+":"+String(minutes%60).padStart(2,"0")+(hour<12 ? " AM" : " PM");
}
`;

export const kernelReads = `
const scene = new Map();
async function readEntity(id) {
  if (!id) throw Error("Choose a character or place.");
  if (bp.readEntity) {
    if (!scene.has(id)) scene.set(id,await bp.readEntity(id));
    return scene.get(id);
  }
  if (snapshot.entities) return bp.entity(id);
  throw Error("This action needs access to the current scene.");
}
async function requireEntity(id, kind) {
  const item = await readEntity(id);
  if (item?.kind !== kind) throw Error("Select a " + kind + " in this world.");
  return item;
}
async function physicalPlace(actor) {
  const visited = new Set();
  let item = actor;
  while (item && !visited.has(item.entityId)) {
    visited.add(item.entityId);
    const edge = item.physicalParent;
    const parent = item.attributes?.aboardVehicleId ?? edge?.parentEntityId ?? edge?.surfaceEntityId ?? edge?.hostEntityId;
    if (!parent) return edge?.pose?.placeId;
    item = await readEntity(parent);
  }
}
`;

// Replacements retract only their own domains. Preserve biography and other grants.
export const training = kernelReads + `
function competencePatch(actor, contributions) {
  const entityId = actor.entityId;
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

// CORE §§9.1–9.3, UX §4. Named queries supply page anchors and display values.
// Table pickers carry the qualified name so identical local keys cannot collide.
export function person(key = "entityId", label = "Character"): Field {
  return { kind: "entity_query", key, label, entityKinds: ["person"], required: true };
}
export function place(key = "placeId", label = "Place"): Field {
  return { kind: "entity_query", key, label, entityKinds: ["place"], required: true };
}
export function record(key: string, label: string, blueprintTable: string): Field {
  return { kind: "entity_query", key, label, blueprintTable, required: true };
}
export function fieldsFor(action: BlueprintVerbSpec, fields: Field[]): NodeOf<"VerbForm"> {
  return { type: "VerbForm", triggerLabel: action.title, title: action.title, verb: action.name, audience: action.audience,
    inputSchemaRef: action.name, fields, previewMode: "dry_run", submitLabel: action.title };
}
export function ledger(columns: Record<string,string>, title: string, body: string): NodeOf<"LedgerTable"> {
  const [primaryColumn,secondaryColumn] = Object.keys(columns);
  return { type: "LedgerTable", rows: [], pagination: {}, primaryColumn, secondaryColumn,
    columns: Object.entries(columns).map(([key,label]) => ({ key,label })),
    emptyNotice: { type: "EmptyNotice", title, body } };
}
export function timeline(title: string, body: string): NodeOf<"TimelineList"> {
  return { type: "TimelineList", items: [], pagination: {}, emptyNotice: { type: "EmptyNotice", title, body } };
}
export function details(...labels: string[]): NodeOf<"KeyValueList"> {
  return { type: "KeyValueList", entries: labels.map(label => ({ label, value: "—" })) };
}
export function metrics(...labels: string[]): NodeOf<"MetricRow"> {
  return { type: "MetricRow", items: labels.map(label => ({ label, value: "—" })) };
}
export const ownerRef = { field: "ownerEntityId", targetKind: "entity", onDelete: "cascade" } as const;
export const placeRef = { field: "placeId", targetKind: "entity", onDelete: "restrict" } as const;
export function parentRef(field: string, targetTableId: string) {
  return { field, targetKind: "blueprint_record", targetTableId, onDelete: "cascade" } as const;
}
export const workspaceAudiences: BlueprintAudience[] = ["gm_steward", "pov_actor"];
export const steward: BlueprintAudience[] = ["gm_steward"];
export const companion = { readOnlyMode: "strip_with_fallback", readOnlyCopy: "Manage in Full Studio ↗" } as const;

// Tick, death and close hooks page over a fixed indexed selection. A budget
// fault rolls back the full envelope instead of silently dropping its tail.
export const pageSource = `
async function* records(table, filters, order = {}) {
  let cursor;
  do {
    const page = await bp.query(table, { filters, ...order, cursor, limit: 50 });
    yield* page.items;
    cursor = page.nextCursor;
  } while (cursor);
}
const keyFor = (...parts) => JSON.stringify(parts);
`;
