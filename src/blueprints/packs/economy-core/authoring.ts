// CORE §§9.1–9.3, UX §4. Shared declaration helpers only. Each shipped
// bundle carries its own schemas, guest code and named query definitions.
import { arr, int, nullable, opt, type Schema } from "@earendil-works/pi-schema";
import { text, type BlueprintTableSpec, type BlueprintVerbSpec, type BlueprintViewSpecTemplate } from "../../sdk/schema";
import type { Field, NodeOf, ViewNode } from "../../viewspec";

export const natural = int({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER });
export const positive = int({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER });
export const integer = int({ minimum: Number.MIN_SAFE_INTEGER, maximum: Number.MAX_SAFE_INTEGER });
export const bps = int({ minimum: 0, maximum: 10000 });
export const names = arr(text, { uniqueItems: true });
export const link = opt(nullable(text));
type Ref = NonNullable<BlueprintTableSpec["refs"]>[number];

export function entity(field: string, onDelete: Ref["onDelete"] = "restrict"): Ref {
  return { field, targetKind: "entity", onDelete };
}
export function record(field: string, targetTableId: string, onDelete: Ref["onDelete"] = "restrict",
  targetBlueprintId?: string): Ref {
  return { field, targetKind: "blueprint_record", targetTableId, onDelete,
    ...(targetBlueprintId && { targetBlueprintId }) };
}

export function verb(name: string, title: string, description: string, inputSchema: Schema, outputSchema: Schema,
  publicVerb = false): BlueprintVerbSpec {
  return { name, title, description, inputSchema, outputSchema, public: publicVerb,
    audience: "gm_steward", approvalPolicy: "auto", handlerSource: "async (input, bp) => " + name + "(input.args)" };
}

export const guestTools = `
function key(prefix) {
  return prefix + ":" + (input.asOfStateSeq + 1) + ":" + Math.random().toString(36).slice(2);
}
function safe(n) {
  if (!Number.isSafeInteger(n)) throw Error("Choose a whole amount within the supported range.");
  return n;
}
function labelFor(key) {
  return key[0].toUpperCase() + key.slice(1).replaceAll("_"," ");
}
async function find(table,id) {
  const row = await bp.get(table,id);
  if (!row) throw Error("The selected record is unavailable.");
  return row.data;
}
async function fresh(table,id) {
  if (await bp.get(table,id)) throw Error("This record already exists.");
}
async function* rows(table,filters) {
  let cursor;
  do {
    const page = await bp.query(table,{filters,cursor,limit:50});
    for (const item of page.items) yield item.data;
    cursor = page.nextCursor;
  } while (cursor);
}
async function live(id,...kinds) {
  const entity = await bp.readEntity(id);
  if (!entity?.aliveOrIntact || entity.presence === "away" || !kinds.includes(entity.kind))
    throw Error("Choose an available " + kinds.join(" or ") + ".");
  return entity;
}
async function save(table,id,data,wordedSummary) {
  await bp.put(table,id,data);
  return {output:data,wordedSummary};
}
`;

export function pick(key: string, label: string, source: string, required = true, allowMultiple = false): Field {
  return { key, label, kind: "entity_query", required, allowMultiple,
    ...(source.includes(":") ? { blueprintTable: source } : { entityKinds: source.split(" ") }) };
}
export function numberField(key: string, label: string, min = 0, required = true, max?: number): Field {
  return { kind: "number", key, label, required, min, ...(max != null && { max }) };
}
export function words(key: string, label: string, required = true): Field {
  return { kind: "text", key, label, required };
}
export function choice(key: string, label: string, options: readonly string[]): Field {
  return { kind: "enum", key, label, required: true, options: [...options] };
}
export function form(verb: string, title: string, fields: Field[], defaults?: NodeOf<"VerbForm">["defaults"]): NodeOf<"VerbForm"> {
  return { type: "VerbForm", verb, title, triggerLabel: title, submitLabel: title, inputSchemaRef: verb,
    audience: "gm_steward", previewMode: "dry_run", fields, ...(defaults && { defaults }) };
}
export function ledger(columns: Record<string, string>, empty: string, body: string): NodeOf<"LedgerTable"> {
  const [primaryColumn, secondaryColumn] = Object.keys(columns);
  return { type: "LedgerTable", primaryColumn, secondaryColumn, columns: Object.entries(columns).map(([key,label]) => ({key,label})),
    rows: [], pagination: {}, emptyNotice: { type: "EmptyNotice", title: empty, body } };
}
export function metrics(...labels: string[]): NodeOf<"MetricRow"> {
  return { type: "MetricRow", items: labels.map((label,i) => ({ label, value: "—", mobilePriority: i < 3 })) };
}
export type Panel = BlueprintViewSpecTemplate;
export function panel(specId: string, title: string, tableId: string, nodes: ViewNode[],
  options: Partial<Panel> = {}): Panel {
  return {
    specId, title, hostSlot: "world.systems.workspace", audiences: ["gm_steward"],
    workspace: { id: specId, title, archetype: "ledger", query: "entries" },
    queries: { entries: { tableId, sortBy: "sortText", limit: 25 } },
    readOnlyMode: "strip_with_fallback", readOnlyCopy: "Manage in Full Studio ↗", nodes, ...options,
  };
}
