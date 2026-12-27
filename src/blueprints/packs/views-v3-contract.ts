// CORE-LOGIC-SPEC §15.4, UX-SPEC §13.3–13.4. Declarative ViewSpec v3, MapCanvas,
// GraphCanvas and ArtifactSpec contracts for user-space Blueprint packs.
import type { BlueprintAudience, ViewSpecV2HostSlot } from "../viewspec";
export type { PackStudioBindings } from "../sdk/declarations";

export const WORKSPACE_APP_IDS = [
  "atlas-maps",
  "finances-holdings",
  "fleet-transit",
  "belongings-wardrobe",
  "orgs-governance-people",
  "character-vitality-endeavors",
  "comms-broadcasts",
  "caseboard-vows-calendar",
] as const;
export type WorkspaceAppId = typeof WORKSPACE_APP_IDS[number];

export const SUITE_IDS = [
  "space-world",
  "material-economy",
  "character-vitality",
  "society-intrigue",
] as const;
export type SuiteId = typeof SUITE_IDS[number];

export const OFFICE_AUTHORITY_GRANTS = [
  "treasury_spend",
  "fleet_dispatch",
  "property_access",
  "roster_assign",
  "policy_directive",
  "comms_broadcast",
] as const;
export type OfficeAuthorityGrant = typeof OFFICE_AUTHORITY_GRANTS[number];

export const ARTIFACT_ARCHETYPES = [
  "MessageThread",
  "PaperDocument",
  "ReceiptLedger",
  "BroadcastClip",
  "TransmissionLog",
  "CaseExhibit",
] as const;
export type ArtifactArchetype = typeof ARTIFACT_ARCHETYPES[number];

export const SURFACE_VOICE_IDS = ["parchment", "arcane", "editorial", "noir"] as const;
export type SurfaceVoiceId = typeof SURFACE_VOICE_IDS[number];

export type SemanticTone = "info" | "pos" | "warn" | "neg";
export type SemanticCssToken =
  | "--bg-canvas"
  | "--bg-surface"
  | "--bg-elevated"
  | "--fg-primary"
  | "--fg-muted"
  | "--accent"
  | "--fg-on-accent"
  | "--border-control"
  | "--border-subtle"
  | "--tone-pos"
  | "--tone-warn"
  | "--tone-neg"
  | "--tone-info";

export type CaseboardSourceKind =
  | "chronicle_beat"
  | "diegetic_artifact"
  | "wiki_article"
  | "entity"
  | "manual";

export type AutoBindToken =
  | "$povEntityId"
  | "$selectedId"
  | "$activePlaceId"
  | "$activeOfficeId";

interface BaseFieldV3 {
  readonly key: string;
  readonly label: string;
  readonly required?: boolean;
  readonly autoBind?: AutoBindToken;
  readonly hiddenInVeilDown?: boolean;
  readonly placeholder?: string;
  readonly helpText?: string;
}

// Raw minor-unit integer and basis-point integer fields are forbidden in v3.
export type ViewSpecV3Field =
  | (BaseFieldV3 & { readonly kind: "text"; readonly multiline?: boolean })
  | (BaseFieldV3 & { readonly kind: "entity"; readonly options: readonly { readonly id: string; readonly label: string }[] })
  | (BaseFieldV3 & {
      readonly kind: "entity_query";
      readonly entityKinds?: readonly string[];
      readonly blueprintTable?: string;
      readonly allowMultiple?: boolean;
    })
  | (BaseFieldV3 & { readonly kind: "number"; readonly min?: number; readonly max?: number; readonly step?: number; readonly slider?: boolean })
  | (BaseFieldV3 & { readonly kind: "enum"; readonly options: readonly string[] })
  | (BaseFieldV3 & { readonly kind: "toggle" })
  | (BaseFieldV3 & {
      readonly kind: "currency";
      readonly currencyKey?: string;
      readonly defaultCurrency?: string;
      readonly minorUnits?: number;
      readonly minMajor?: number;
      readonly maxMajor?: number;
    })
  | (BaseFieldV3 & {
      readonly kind: "percent_bps";
      readonly minPct?: number;
      readonly maxPct?: number;
      readonly stepPct?: number;
    })
  | (BaseFieldV3 & { readonly kind: "date_story"; readonly includeTime?: boolean; readonly format?: "date" | "clock_ms" | "story" })
  | (BaseFieldV3 & { readonly kind: "duration"; readonly unit: "minutes" | "hours" | "days"; readonly min?: number; readonly max?: number })
  | (BaseFieldV3 & { readonly kind: "toggle_pill"; readonly options: readonly { readonly id: string; readonly label: string }[] });

export type ActionScalarDefault = string | number | boolean;

export interface ActionDrawerSpec {
  readonly kind: "drawer";
  readonly id: string;
  readonly label: string;
  readonly title: string;
  readonly verb: string;
  readonly audience: BlueprintAudience;
  readonly requiredAuthorityGrant?: OfficeAuthorityGrant;
  readonly inputSchemaRef: string;
  readonly fields: readonly ViewSpecV3Field[];
  readonly defaults?: Readonly<Record<string, ActionScalarDefault>>;
  readonly previewMode: "dry_run" | "none";
  readonly submitLabel: string;
  readonly variant?: "primary" | "secondary" | "ghost" | "danger";
  readonly confirm?: { readonly title: string; readonly body: string };
  readonly icon?: string;
  readonly recordArg?: string;
  readonly when?: { readonly field: string; readonly equals: string | readonly string[] };
  readonly writesManualWorldEdit?: boolean;
}

export type ToolbarActionSpec =
  | ActionDrawerSpec
  | {
      readonly kind: "navigate";
      readonly id: string;
      readonly label: string;
      readonly targetWorkspaceAppId?: WorkspaceAppId;
      readonly targetSpecId?: string;
      readonly targetTabId?: string;
      readonly variant?: "primary" | "secondary" | "ghost";
      readonly icon?: string;
      readonly audience?: BlueprintAudience;
    };

export type RowActionSpec =
  | ActionDrawerSpec
  | {
      readonly kind: "pin_to_caseboard";
      readonly id: string;
      readonly label: string;
      readonly sourceKind: CaseboardSourceKind;
      readonly recordArg: string;
    }
  | {
      readonly kind: "open_mind";
      readonly id: string;
      readonly label: string;
      readonly entityField: string;
    }
  | {
      readonly kind: "jump_atlas";
      readonly id: string;
      readonly label: string;
      readonly placeField: string;
    };

export interface EmptyNoticeV3 {
  readonly type: "EmptyNotice";
  readonly title: string;
  readonly body: string;
  readonly primaryAction?: ToolbarActionSpec;
}

export interface PortfolioKpiItem {
  readonly label: string;
  readonly valueBind?: string;
  readonly valueAgg?: string;
  readonly unit?: string;
  readonly format?: "text" | "number" | "currency" | "percent_bps" | "duration" | "date_story";
  readonly tone?: SemanticTone;
  readonly mobilePriority?: boolean;
  readonly veilOpenOnly?: boolean;
}

export interface PortfolioHeaderNode {
  readonly type: "PortfolioHeader";
  readonly hero: {
    readonly label: string;
    readonly valueBind?: string;
    readonly valueAgg?: string;
    readonly format?: "text" | "number" | "currency";
    readonly subtitle?: string;
    readonly veilSplit?: {
      readonly povLabel: string;
      readonly gmLabel: string;
      readonly gmAggKey: string;
      readonly deltaSummary: string;
    };
  };
  // At most 4 desktop KPIs and at most 3 marked mobilePriority.
  readonly kpis: readonly PortfolioKpiItem[];
  readonly scopeSwitcher: {
    readonly enabled: boolean;
    readonly povLabelTemplate: string;
    readonly worldLabel: string;
    readonly defaultScope: "pov";
  };
  readonly actingAs?: {
    readonly enabled: boolean;
    readonly grants: readonly OfficeAuthorityGrant[];
    readonly personalLabel: string;
  };
  readonly toolbarActions: readonly ToolbarActionSpec[];
}

export interface TabSpecV3 {
  readonly id: string;
  readonly label: string;
  readonly icon?: string;
  readonly badgeAggKey?: string;
  readonly audiences?: readonly BlueprintAudience[];
  readonly veilOpenOnly?: boolean;
  readonly nodes: readonly ViewSpecV3Node[];
}

export interface TabGroupNode {
  readonly type: "TabGroup";
  readonly defaultTabId: string;
  readonly localHorizontalScroll: true;
  readonly tabs: readonly TabSpecV3[];
}

export interface DetailSectionSpec {
  readonly id: string;
  readonly title: string;
  readonly query?: string;
  readonly fields: readonly {
    readonly label: string;
    readonly field: string;
    readonly format?: "text" | "number" | "currency" | "percent_bps" | "duration" | "date_story" | "entity_link";
    readonly veilOpenOnly?: boolean;
  }[];
  readonly veilOpenOnly?: boolean;
}

export interface QuickDockTileSpec {
  readonly tileId: string;
  readonly label: string;
  readonly workspaceAppId: WorkspaceAppId;
  readonly primaryBind: string;
  readonly secondaryBind?: string;
  readonly alertAggKey?: string;
  readonly icon: string;
}

export interface WorkspaceShellNode {
  readonly type: "WorkspaceShell";
  readonly workspaceAppId: WorkspaceAppId;
  readonly suiteId: SuiteId;
  readonly header: PortfolioHeaderNode;
  readonly tabs?: TabGroupNode;
  readonly body?: readonly ViewSpecV3Node[];
  readonly detailDrawer?: {
    readonly titleField: string;
    readonly subtitleField?: string;
    readonly sections: readonly DetailSectionSpec[];
    readonly actions: readonly RowActionSpec[];
  };
  readonly quickDockTile?: QuickDockTileSpec;
}

export interface CardGridNode {
  readonly type: "CardGrid";
  readonly query: string;
  readonly columns?: { readonly desktop: number; readonly tablet: number; readonly mobile: number };
  readonly card: {
    readonly idField: string;
    readonly titleField: string;
    readonly subtitleField?: string;
    readonly avatarEntityField?: string;
    readonly badgeField?: string;
    readonly statusToneMap?: Readonly<Record<string, SemanticTone>>;
    readonly metrics?: readonly {
      readonly label: string;
      readonly field: string;
      readonly format?: "text" | "number" | "currency" | "percent_bps" | "duration" | "date_story";
    }[];
    readonly gauges?: readonly {
      readonly label: string;
      readonly currentField: string;
      readonly maxField?: string;
      readonly maxLiteral?: number;
      readonly unit?: string;
      readonly toneThresholds?: readonly { readonly below: number; readonly tone: SemanticTone }[];
    }[];
    readonly footerAction?: RowActionSpec;
  };
  readonly rowActions?: readonly RowActionSpec[];
  readonly emptyNotice: EmptyNoticeV3;
}

export interface LedgerColumnV3 {
  readonly key: string;
  readonly label: string;
  readonly align?: "left" | "center" | "right";
  readonly format?: "text" | "number" | "currency" | "percent_bps" | "duration" | "date_story";
}

export interface LedgerTableV3Node {
  readonly type: "LedgerTable";
  readonly query: string;
  readonly columns: readonly LedgerColumnV3[];
  readonly primaryColumn: string;
  readonly secondaryColumn: string;
  readonly rowActions?: readonly RowActionSpec[];
  readonly emptyNotice: EmptyNoticeV3;
}

export interface TransferAndSlotBoardNode {
  readonly type: "TransferAndSlotBoard";
  readonly slotDeck?: {
    readonly label: string;
    readonly query: string;
    readonly slots: readonly string[];
    readonly presetQuery?: string;
    readonly swapPresetAction?: ActionDrawerSpec;
  };
  readonly containers: readonly {
    readonly id: string;
    readonly label: string;
    readonly query: string;
    readonly capacityUsedField?: string;
    readonly capacityMaxField?: string;
    readonly unit?: string;
    readonly presumedLensNote?: string;
  }[];
  readonly transferAction: ActionDrawerSpec;
  readonly mobileMoveSheetLabel: string;
  readonly itemActions?: readonly RowActionSpec[];
  readonly emptyNotice: EmptyNoticeV3;
}

export interface ClockAndTrackGridNode {
  readonly type: "ClockAndTrackGrid";
  readonly query: string;
  readonly layout: "clocks" | "tracks" | "mixed";
  readonly titleField: string;
  readonly subtitleField?: string;
  readonly currentField: string;
  readonly maxField: string;
  readonly stageLabelField?: string;
  readonly sensationSummaryField?: string;
  readonly allocationBadgesField?: string;
  readonly toneMap?: Readonly<Record<string, SemanticTone>>;
  readonly stepActions?: readonly RowActionSpec[];
  readonly emptyNotice: EmptyNoticeV3;
}

export interface ThreadedChannelDeckNode {
  readonly type: "ThreadedChannelDeck";
  readonly deviceFilterQuery: string;
  readonly threadsQuery: string;
  readonly messagesQuery: string;
  readonly broadcastsQuery?: string;
  readonly composeAction: ActionDrawerSpec;
  readonly broadcastAction?: ActionDrawerSpec;
  readonly markReadAction?: ActionDrawerSpec;
  readonly pinToCaseboardEnabled: boolean;
  readonly mobileBackLabel: string;
  readonly emptyNotice: EmptyNoticeV3;
}

export const MAP_SCALES = [
  "world_region",
  "settlement_compound",
  "interior_floorplan",
  "vehicle_vessel_interior",
] as const;
export type MapScale = typeof MAP_SCALES[number];

export const MAP_BACKINGS = [
  "vector_geometry",
  "illustrated_underlay",
  "geographic_tiles",
] as const;
export type MapBacking = typeof MAP_BACKINGS[number];

export interface MapOverlayProjection {
  readonly layerId: string;
  readonly label: string;
  readonly blueprintId: string;
  readonly tableId: string;
  readonly geometryField: string;
  readonly placeRefField?: string;
  readonly fogPolicy: "witnessed_only" | "last_known_turn" | "public_territory";
  readonly iconGlyph: string;
  readonly semanticToken: SemanticCssToken;
  readonly defaultVisible: boolean;
  readonly scales: readonly MapScale[];
}

export interface MapCanvasNode {
  readonly type: "MapCanvas";
  readonly defaultScale: MapScale;
  readonly supportedScales: readonly MapScale[];
  readonly supportedBackings: readonly MapBacking[];
  readonly defaultBacking: MapBacking;
  readonly tileSource: {
    readonly originPolicy: "self";
    readonly routeTemplate: "/api/v1/worlds/:w/branches/:b/atlas/tiles/:sourceId/:z/:x/:y";
    readonly defaultSourceId: string;
    readonly fallbackBacking: "vector_geometry";
    readonly externalProxyOptInOnly: true;
  };
  readonly fogPolicy: {
    readonly serverFiltered: true;
    readonly visitedDimLabelTemplate: string;
    readonly omitUnseenInVeilDown: true;
  };
  readonly mobileContract: {
    readonly activeStageTouchAction: "none";
    readonly inlinePreviewTouchAction: "pan-y";
    readonly minPinTapPx: 44;
    readonly clusterOnZoomOut: true;
    readonly halfSheetPinDetail: true;
    readonly floatingScaleBreadcrumb: true;
    readonly explicitMoveConfirm: true;
  };
  readonly overlays: readonly MapOverlayProjection[];
  readonly pinDetailDrawer: {
    readonly titleField: string;
    readonly subtitleField?: string;
    readonly sections: readonly DetailSectionSpec[];
    readonly actions: readonly RowActionSpec[];
  };
  readonly toolbarActions: readonly ToolbarActionSpec[];
}

export type GraphMode = "hierarchy" | "network" | "caseboard";

export interface GraphNodeGrammar {
  readonly kind: string;
  readonly label: string;
  readonly glyph: string;
  readonly borderToken: SemanticCssToken;
  readonly fillToken: SemanticCssToken;
  readonly badgeField?: string;
}

export interface GraphEdgeGrammar {
  readonly kind: string;
  readonly label: string;
  readonly strokeStyle: "solid" | "dashed" | "dotted";
  readonly polarity?: "positive" | "negative" | "neutral";
  readonly strokeToken: SemanticCssToken;
  readonly arrowHead: "none" | "target" | "both";
}

export interface GraphCanvasNode {
  readonly type: "GraphCanvas";
  readonly mode: GraphMode;
  readonly layoutAlgorithm: "sugiyama" | "force" | "spatial_corkboard";
  readonly nodeQuery: string;
  readonly edgeQuery: string;
  readonly nodeGrammars: readonly GraphNodeGrammar[];
  readonly edgeGrammars: readonly GraphEdgeGrammar[];
  readonly mobileDefaultView: "list_grouped";
  readonly fullscreenCanvasToggle: true;
  readonly rovingTabIndex: true;
  readonly pinToCaseboardSources?: readonly CaseboardSourceKind[];
  readonly nodeInspectorActions: readonly RowActionSpec[];
  readonly toolbarActions: readonly ToolbarActionSpec[];
  readonly emptyNotice: EmptyNoticeV3;
}

export interface KeyValueListV3Node {
  readonly type: "KeyValueList";
  readonly dense?: boolean;
  readonly entries: readonly {
    readonly label: string;
    readonly valueBind: string;
    readonly format?: "text" | "number" | "currency" | "percent_bps" | "duration" | "date_story";
    readonly tone?: SemanticTone;
    readonly note?: string;
    readonly veilOpenOnly?: boolean;
  }[];
}

export interface TimelineListV3Node {
  readonly type: "TimelineList";
  readonly query: string;
  readonly filters?: readonly string[];
  readonly rowActions?: readonly RowActionSpec[];
  readonly emptyNotice: EmptyNoticeV3;
}

export interface CalloutV3Node {
  readonly type: "Callout";
  readonly tone: SemanticTone;
  readonly title: string;
  readonly body: string;
  readonly actions?: readonly ToolbarActionSpec[];
}

export type ViewSpecV3Node =
  | WorkspaceShellNode
  | PortfolioHeaderNode
  | TabGroupNode
  | CardGridNode
  | LedgerTableV3Node
  | TransferAndSlotBoardNode
  | ClockAndTrackGridNode
  | ThreadedChannelDeckNode
  | MapCanvasNode
  | GraphCanvasNode
  | KeyValueListV3Node
  | TimelineListV3Node
  | CalloutV3Node
  | EmptyNoticeV3;

export interface NamedQueryV3 {
  readonly tableId: string;
  readonly blueprintId?: string;
  readonly sortBy?: "sortNum" | "sortText" | "recordId";
  readonly direction?: "asc" | "desc";
  readonly filters?: Readonly<Record<string, string | number | readonly string[]>>;
  readonly limit?: number;
  readonly aggregate?: "count" | "sum" | "min" | "max";
  readonly field?: "sortNum" | "numA" | "numB";
  readonly groupBy?: string;
  readonly byCurrency?: boolean;
  readonly lens?: "presumed_self" | "legal_omniscient" | "witnessed_only";
  readonly veilOpenOnly?: boolean;
}

export interface ViewSpecV3Document {
  readonly version: 3;
  readonly specId: string;
  readonly blueprintId: string;
  readonly suiteId: SuiteId;
  readonly workspaceAppId: WorkspaceAppId;
  readonly extendsWorkspace?: {
    readonly target: string;
    readonly titleOverride?: string;
    readonly tabId?: string;
    readonly priority?: number;
  };
  readonly title: string;
  readonly subtitle?: string;
  readonly hostSlot: ViewSpecV2HostSlot;
  readonly audiences: readonly BlueprintAudience[];
  readonly partialAudienceStrip: true;
  readonly readOnlyMode: "strip_with_fallback" | "omit_panel";
  readonly readOnlyCopy?: string;
  readonly queries: Readonly<Record<string, NamedQueryV3>>;
  readonly $bind?: Readonly<Record<string, string>>;
  readonly $agg?: Readonly<Record<string, string>>;
  readonly mapOverlayProjections?: readonly MapOverlayProjection[];
  readonly nodes: readonly ViewSpecV3Node[];
}

export interface ArtifactTokenBinding {
  readonly cardBg: SemanticCssToken;
  readonly headerBg: SemanticCssToken;
  readonly bodyFg: SemanticCssToken;
  readonly mutedFg: SemanticCssToken;
  readonly border: SemanticCssToken;
  readonly accent: SemanticCssToken;
  readonly outgoingBubbleBg?: SemanticCssToken;
  readonly outgoingBubbleFg?: SemanticCssToken;
  readonly incomingBubbleBg?: SemanticCssToken;
  readonly incomingBubbleFg?: SemanticCssToken;
  readonly stampTone?: SemanticCssToken;
  // Optional clamped OKLCH accent seed (always clamped >= 4.5:1 across all 8 palettes).
  readonly accentOklchSeed?: { readonly C: number; readonly hDeg: number };
}

export interface ArtifactSkinSpec {
  readonly skinId: string;
  readonly packId: string;
  readonly artifactKind: string;
  readonly archetype: ArtifactArchetype;
  readonly label: string;
  readonly description: string;
  readonly genreTags: readonly string[];
  readonly eraTags: readonly string[];
  readonly voiceCompat: readonly SurfaceVoiceId[];
  readonly typography: {
    readonly headerFont: "editorial" | "ui" | "mono";
    readonly bodyFont: "editorial" | "ui" | "mono";
    readonly tabularNums: boolean;
  };
  readonly tokens: ArtifactTokenBinding;
  readonly layout: {
    readonly maxWidthPx: number;
    readonly narrowSafe356px: true;
    readonly borderStyle: "hairline" | "editorial_rule" | "receipt_edge" | "terminal_frame" | "masthead";
    readonly showTimestamp: boolean;
    readonly showDeliveryStatus?: boolean;
    readonly showSealOrStamp?: boolean;
    readonly supportInlineMedia?: boolean;
  };
  readonly pinToCaseboardEnabled: boolean;
  readonly plainTranscriptHeaderTemplate: string;
  readonly historicalAdapterTokens?: readonly string[];
  readonly keeperWitnessContract: {
    readonly witnessFields: readonly ("senderEntityId" | "recipientEntityIds" | "visibleToEntityIds")[];
    readonly overTheShoulderRequiresVisualClear: boolean;
    readonly syncBlueprintTable?: string;
  };
  readonly samplePayload: Readonly<Record<string, unknown>>;
}

export function defineViewSpecV3(doc: ViewSpecV3Document): ViewSpecV3Document {
  return doc;
}

export function defineArtifactSkin(skin: ArtifactSkinSpec): ArtifactSkinSpec {
  return skin;
}
