// CORE-LOGIC-SPEC §9.1 and UX-SPEC §4.1–4.3. Closed, serializable Blueprint views.
// Only data crosses this boundary. The host supplies the viewer, verb bindings and media.
import { arr, bool, int, lit, map, num, obj, oneOf, opt, recursive, str, union, type Schema, type Static } from "@earendil-works/pi-schema";

export const VIEW_SPEC_HOST_SLOTS = [
  "play.pov.folio", "cast.dossier.tab", "wiki.entity.infobox", "world.atlas.lens", "gm.desk.panel", "timeline.receipt.card",
] as const;
export type HostSlot = typeof VIEW_SPEC_HOST_SLOTS[number];
export const VIEW_SPEC_V2_HOST_SLOTS = [...VIEW_SPEC_HOST_SLOTS,"world.systems.workspace"] as const;
export type ViewSpecV2HostSlot = typeof VIEW_SPEC_V2_HOST_SLOTS[number];
const audiences = ["pov_actor", "gm_steward", "author_horizon", "workshop_architect"] as const;
export const BlueprintAudienceSchema = oneOf(audiences);
export type BlueprintAudience = Static<typeof BlueprintAudienceSchema>;
// Slots bound to a lens can narrow or widen only through the trusted viewer argument.
// Without one they fall back to player-visible verbs.
export const HOST_SLOT_ALLOWED_AUDIENCES: Record<ViewSpecV2HostSlot, readonly BlueprintAudience[]> = {
  "play.pov.folio": ["pov_actor"],
  "cast.dossier.tab": ["pov_actor", "gm_steward", "author_horizon"],
  "wiki.entity.infobox": audiences,
  "world.atlas.lens": audiences,
  "gm.desk.panel": ["gm_steward", "author_horizon"],
  "timeline.receipt.card": audiences,
  "world.systems.workspace": audiences,
};

const text = str({ pattern: "\\S" });
const positive = num({ exclusiveMinimum: 0 });
const natural = int({ minimum: 0 });
const tone = oneOf(["info", "pos", "warn", "neg"]);
const badge = obj({ label: text, tone: opt(tone), icon: opt(text), tooltip: opt(text) });
const identity = { id: text, label: text };
const position = { x: num(), y: num() };
export const ScalarAmountSchema = union([
  obj({ kind: lit("exact"), value: num(), unit: text, minorUnits: opt(natural) }),
  obj({ kind: lit("vague"), prose: text, band: oneOf(["trivial", "modest", "significant", "heavy", "ruinous"]), approxBand: opt(text) }),
]);
export type ScalarAmount = Readonly<Static<typeof ScalarAmountSchema>>;
const value = union([ScalarAmountSchema, text, num()]);
export type DisplayValue = Static<typeof value>;
const arg = union([str(), num(), bool(), ScalarAmountSchema]);
export type Args = Record<string, Static<typeof arg>>;
export type FormArgs = Record<string, Args[string]|string[]>;

const field = { key: text, label: text, required: opt(bool()) };
const bounds = { min: opt(num()), max: opt(num()), step: opt(positive) };
export const FieldSchema = union([
  obj({ ...field, kind: lit("text") }),
  obj({ ...field, kind: lit("entity"), options: arr(obj(identity), { minItems: 1 }) }),
  obj({ ...field, kind: lit("entity_query"), entityKinds: opt(arr(text,{ minItems:1,uniqueItems:true })),
    blueprintTable: opt(text), placeholder: opt(text), allowMultiple: opt(bool()) }),
  obj({ ...field, kind: lit("number"), ...bounds, slider: opt(bool()) }),
  obj({ ...field, kind: lit("amount"), unit: text, ...bounds }),
  obj({ ...field, kind: lit("enum"), options: arr(text, { minItems: 1, uniqueItems: true }) }),
  obj({ ...field, kind: lit("toggle") }),
]);
export type Field = Static<typeof FieldSchema>;
const verb = { verb: text, audience: BlueprintAudienceSchema };
export const ActionButtonSchema = obj({
  type: lit("ActionButton"), label: text, ...verb, args: opt(map(arg)),
  variant: oneOf(["primary", "secondary", "ghost", "danger"]), confirm: opt(obj({ title: text, body: text })),
});
export const VerbFormSchema = obj({
  type: lit("VerbForm"), triggerLabel: text, title: text, ...verb, inputSchemaRef: text,
  fields: arr(FieldSchema, { minItems: 1 }), defaults: opt(map(arg)), previewMode: oneOf(["dry_run", "none"]), submitLabel: text,
});
const action = union([ActionButtonSchema, VerbFormSchema]);
export type Action = Static<typeof action>;
export const EmptyNoticeSchema = obj({
  type: lit("EmptyNotice"), title: text, body: text, primaryAction: opt(action),
});
export const MetricRowSchema = obj({
  type: lit("MetricRow"), items: arr(obj({
    label: text, value, unit: opt(text), delta: opt(value), tone: opt(tone), mobilePriority: opt(bool()),
  }), { minItems: 1, maxItems: 4 }),
});
export const ProgressBarSchema = obj({
  type: lit("ProgressBar"), label: text, current: num(), max: positive, unit: opt(text),
  thresholds: opt(arr(obj({ at: num(), tone }))), vagueText: opt(text),
});
const pagination = opt(obj({ next: opt(text), previous: opt(text), total: opt(natural) }));
export const LedgerTableSchema = obj({
  type: lit("LedgerTable"),
  rowAction: opt(obj({ button: ActionButtonSchema, recordArg:text, when:opt(obj({field:text,equals:text})) })),
  columns: arr(obj({
    key: text, label: text, align: opt(oneOf(["left", "center", "right"])), format: opt(oneOf(["text", "number", "amount"])),
  }), { minItems: 2 }),
  primaryColumn: text, secondaryColumn: text,
  rows: arr(obj({
    id: text, parentId: opt(text), cells: map(value), diff: opt(obj({ before: value, after: value })),
    badge: opt(badge), actions: opt(arr(action)),
  })),
  batchActions: opt(arr(action)),
  pagination,
  emptyNotice: EmptyNoticeSchema,
});
export const KeyValueListSchema = obj({
  type: lit("KeyValueList"), dense: opt(bool()), entries: arr(obj({
    label: text, value, entityRef: opt(text), tone: opt(tone), note: opt(text),
  }), { minItems: 1 }),
});
export const BadgeStripSchema = obj({ type: lit("BadgeStrip"), badges: arr(badge, { minItems: 1 }) });
export const CalloutSchema = obj({
  type: lit("Callout"), tone, title: text, body: text, actions: opt(arr(action)),
});
export const TimelineListSchema = obj({
  type: lit("TimelineList"), pagination, items: arr(obj({
    id: text, storyDate: opt(text), wallTime: opt(num({ minimum: -8.64e15, maximum: 8.64e15 })), title: text, body: opt(text),
    badges: opt(arr(badge)), sourceReceiptRef: opt(text),
  })), filters: opt(arr(text)), emptyNotice: EmptyNoticeSchema,
});
export const EntityLinkSchema = obj({
  type: lit("EntityLink"), entityId: text, label: text, kindBadge: opt(text), aliasUsed: opt(text),
});
export const ConstellationSchema = obj({
  type: lit("Constellation"), layout: oneOf(["radial", "tiered", "web", "sugiyama", "force"]),
  domainBadges: opt(arr(badge)), poolBar: opt(ProgressBarSchema),
  nodes: arr(obj({
    ...identity, entityId: opt(text), rank: opt(natural), maxRank: opt(natural), domainBadge: opt(badge), tier: opt(natural), state: opt(oneOf(["locked", "available", "active"])),
    summary: text, verbForm: opt(VerbFormSchema),
  }), { minItems: 1 }),
  edges: arr(obj({ from: text, to: text, kind: text, label: opt(text), polarity: opt(oneOf(["positive","negative","neutral"])) })),
});
const dimensions = { width: positive, height: positive };
export const SpatialGeometryModeSchema = oneOf(["metric_grid","hex_grid","node_route_map"]);
export type SpatialGeometryMode = Static<typeof SpatialGeometryModeSchema>;
export const ParcelMapSchema = obj({
  type: lit("ParcelMap"), floors: opt(arr(obj(identity), { minItems: 1 })), activeFloorId: opt(text),
  geometryMode: opt(SpatialGeometryModeSchema),
  hexMeta: opt(obj({ radius: positive, orientation: oneOf(["pointy","flat"]) })),
  routes: opt(arr(obj({ from: text, to: text, label: opt(text), weight: opt(positive), bidirectional: opt(bool()) }))),
  gridMeta: obj({ scaleMeters: positive, ...dimensions }),
  parcels: arr(obj({
    ...identity, floorId: opt(text), q:opt(int()), r:opt(int()), ...position, ...dimensions, anchorZone: text, metrics: opt(map(value)),
  }), { minItems: 1 }),
  portals: arr(obj({
    ...identity, from: text, to: text, ...position, traversal: oneOf(["open", "closed", "locked", "barred"]),
    visual: oneOf(["clear", "tinted", "obscured", "opaque"]), attenuationDb: num({ minimum: 0 }),
  })),
  tokens: arr(obj({ ...identity, parcelId: text, anchorZone: text, ...position, facingDeg: opt(num()) })),
  lenses: arr(obj({ ...identity, metricKey: text })),
  focusOverlay: opt(obj({ tokenId: text, clearMeters: positive, muffledMeters: positive, sightMeters: positive })),
});
export const CycleDialSchema = obj({
  type: lit("CycleDial"), label: text, segments: int({ minimum: 1 }), filled: natural,
  currentPhaseLabel: text, nextThresholdLabel: opt(text), tone: opt(tone), interactiveVerb: opt(action),
});
export const FolioCardSchema = obj({
  type: lit("FolioCard"), layout: oneOf(["grid", "deck"]),
  cards: arr(obj({
    id: text, title: text, provenance: opt(text), subtitle: opt(text), flavorCue: opt(text), imageMediaId: opt(text),
    metrics: opt(MetricRowSchema), badges: opt(arr(badge)), body: text, primaryAction: opt(action),
  })), emptyNotice: EmptyNoticeSchema,
});

export const MatrixGridSchema = obj({
  type: lit("MatrixGrid"), title: opt(text), rows: arr(obj(identity)), columns: arr(obj(identity)),
  cells: arr(obj({ rowId: text, columnId: text, value, tone: opt(tone), icon: opt(text), verbForm: opt(VerbFormSchema) })),
  pagination, emptyNotice: opt(EmptyNoticeSchema),
});
export const BoardViewSchema = obj({
  type: lit("BoardView"), columns: arr(obj({ ...identity, count: natural, actions: opt(arr(action)),
    cards: arr(obj({ id:text, title:text, subtitle:opt(text), body:opt(text), badges:opt(arr(badge)), actions:opt(arr(action)) })),
    pagination,
  })), emptyNotice: EmptyNoticeSchema,
});
const leaves = [
  MatrixGridSchema, BoardViewSchema,
  MetricRowSchema, ProgressBarSchema, LedgerTableSchema, KeyValueListSchema, BadgeStripSchema, CalloutSchema,
  ActionButtonSchema, VerbFormSchema, TimelineListSchema, EntityLinkSchema, EmptyNoticeSchema,
  ConstellationSchema, ParcelMapSchema, CycleDialSchema, FolioCardSchema,
] as const;
export type ViewNode = Static<typeof leaves[number]>
  | { type: "Accordion"; summary: string; badge?: Static<typeof badge>; defaultOpen?: boolean; children: ViewNode[] }
  | { type: "ComparisonSplit"; leftLabel: string; rightLabel: string; rightVeilOpenOnly?:boolean; left: ViewNode[]; right: ViewNode[]; deltaSummary?: string };
export type NodeOf<T extends ViewNode["type"]> = Extract<ViewNode, { type: T }>;
function accordion(child: Schema<ViewNode>) {
  return obj({ type: lit("Accordion"), summary: text, badge: opt(badge), defaultOpen: opt(bool()), children: arr(child) });
}
function comparison(child: Schema<ViewNode>) {
  return obj({
    type: lit("ComparisonSplit"), leftLabel: text, rightLabel: text, rightVeilOpenOnly:opt(bool()),
    left: arr(child), right: arr(child), deltaSummary: opt(text),
  });
}
export const ViewNodeSchema = recursive<ViewNode>("ViewNode", self => union([...leaves, accordion(self), comparison(self)]));
export const AccordionSchema = accordion(ViewNodeSchema);
export const ComparisonSplitSchema = comparison(ViewNodeSchema);
export const WorkspaceArchetypeSchema = oneOf(["ledger","constellation","dossier","spatial_overlay","timeline","board"]);
export type ViewSpecWorkspaceArchetype = Static<typeof WorkspaceArchetypeSchema>;
export const NamedQuerySchema = obj({
  tableId:text, sortBy:opt(oneOf(["sortNum","sortText","recordId"])), direction:opt(oneOf(["asc","desc"])),
  filters:opt(map(union([text,num(),arr(text)]))), limit:opt(int({minimum:1,maximum:50})),
  aggregate:opt(oneOf(["count","sum","min","max"])), field:opt(oneOf(["sortNum","numA","numB"])),
  groupBy:opt(text), byCurrency:opt(bool()), veilOpenOnly:opt(bool()),
});
export const viewMetadata = {
  workspace:opt(obj({ archetype:WorkspaceArchetypeSchema, id:opt(text), query:opt(text), title:opt(text),
    detailQuery:opt(text), geometryMode:opt(SpatialGeometryModeSchema) })),
  queries:opt(map(NamedQuerySchema)), $bind:opt(map(text)), $agg:opt(map(text)),
  readOnlyMode:opt(oneOf(["strip_with_fallback","omit_panel"])), readOnlyCopy:opt(text),
};
export const ViewSpecDocumentSchema = obj({ ...viewMetadata, specId:opt(text),title:opt(text), hostSlot: oneOf(VIEW_SPEC_V2_HOST_SLOTS), nodes: arr(ViewNodeSchema, { minItems: 1 }) });
export type ViewSpecV2Document = Static<typeof ViewSpecDocumentSchema>;
export type ViewSpecDocument = ViewSpecV2Document & {hostSlot:HostSlot};
