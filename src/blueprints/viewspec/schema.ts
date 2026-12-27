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
// CORE §15.4. Stable storage identifiers are independent of the application and its suite.
export const WORKSPACE_APP_IDS = ["atlas-maps","finances-holdings","fleet-transit","belongings-wardrobe",
  "orgs-governance-people","character-vitality-endeavors","comms-broadcasts","caseboard-vows-calendar"] as const;
export type WorkspaceAppId = typeof WORKSPACE_APP_IDS[number];
export const SUITE_IDS=["space-world","material-economy","character-vitality","society-intrigue"] as const;
export type SuiteId=typeof SUITE_IDS[number];
const autoBind=oneOf(["$povEntityId","$selectedId","$activePlaceId","$activeOfficeId"]);
export type AutoBindToken=Static<typeof autoBind>;
const semantic=oneOf(["--bg-canvas","--bg-surface","--bg-elevated","--fg-primary","--fg-muted","--accent","--fg-on-accent",
  "--border-control","--border-subtle","--tone-pos","--tone-warn","--tone-neg","--tone-info"]);
export const OFFICE_AUTHORITY_GRANTS = ["treasury_spend","fleet_dispatch","property_access",
  "roster_assign","policy_directive","comms_broadcast"] as const;
export type OfficeAuthorityGrant = typeof OFFICE_AUTHORITY_GRANTS[number];
export const MAP_SCALES=["world_region","settlement_compound","interior_floorplan","vehicle_vessel_interior"] as const;
export const MAP_BACKINGS=["vector_geometry","illustrated_underlay","geographic_tiles"] as const;
export const MapOverlayProjectionSchema=obj({layerId:text,label:text,tableId:text,geometryField:text,
  blueprintId:opt(text),iconGlyph:opt(text),semanticToken:opt(semantic),defaultVisible:opt(bool()),scales:opt(arr(oneOf(MAP_SCALES))),
  placeRefField:opt(text),fogPolicy:oneOf(["witnessed_only","last_known_turn","public_territory"])});
export type MapOverlayProjection=Static<typeof MapOverlayProjectionSchema>;
const visibility={audience:opt(BlueprintAudienceSchema),veilOpenOnly:opt(bool()),audiences:opt(arr(BlueprintAudienceSchema,{minItems:1,uniqueItems:true}))};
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
const formArg = union([arg,obj({minorUnits:int(),currency:text})]);
export type Args = Record<string, Static<typeof arg>>;
export type FormArgs = Record<string, Args[string]|string[]|{minorUnits:number;currency:string}>;

const field = { key: text, label: text, required: opt(bool()),autoBind:opt(autoBind),hiddenInVeilDown:opt(bool()),
  placeholder:opt(text),helpText:opt(text) };
const bounds = { min: opt(num()), max: opt(num()), step: opt(positive) };
export const FieldSchema = union([
  obj({ ...field, kind: lit("text"),multiline:opt(bool()) }),
  obj({ ...field, kind: lit("entity"), options: arr(obj(identity), { minItems: 1 }) }),
  obj({ ...field, kind: lit("entity_query"), entityKinds: opt(arr(text,{ minItems:1,uniqueItems:true })),
    blueprintTable: opt(text), placeholder: opt(text), allowMultiple: opt(bool()) }),
  obj({ ...field, kind: lit("number"), ...bounds, slider: opt(bool()) }),
  obj({ ...field, kind: lit("amount"), unit: text, ...bounds }),
  obj({ ...field, kind: lit("enum"), options: arr(text, { minItems: 1, uniqueItems: true }) }),
  obj({ ...field, kind: lit("toggle") }),
  obj({ ...field, kind: lit("currency"),currencyKey:opt(text),defaultCurrency:opt(text),minMajor:opt(num()),maxMajor:opt(num()), ...bounds, currency:opt(text), unit:opt(text), minorUnits:opt(int({minimum:0,maximum:100})) }),
  obj({ ...field, kind: lit("percent_bps"),minPct:opt(num()),maxPct:opt(num()),stepPct:opt(positive), ...bounds }),
  obj({ ...field, kind: lit("date_story"),includeTime:opt(bool()), format:opt(oneOf(["date","clock_ms","story"])) }),
  obj({ ...field, kind: lit("duration"), ...bounds, unit:opt(oneOf(["seconds","minutes","hours","days"])) }),
  obj({ ...field, kind: lit("toggle_pill"),options:opt(arr(obj(identity),{minItems:1})) }),
]);
export type Field = Static<typeof FieldSchema>;
const verb = { verb: text, audience: BlueprintAudienceSchema };
export const ActionButtonSchema = obj({
  type: lit("ActionButton"), inspection:opt(bool()), shortcut:opt(obj({kind:oneOf(["pin_to_caseboard","open_mind","jump_atlas","navigate"]),
    ref:opt(text),sourceKind:opt(oneOf(["chronicle_beat","diegetic_artifact","wiki_article","entity","manual"])),title:opt(text),
    app:opt(oneOf(WORKSPACE_APP_IDS)),spec:opt(text),tab:opt(text)})), label: text, ...verb, args: opt(map(arg)),
  variant: oneOf(["primary", "secondary", "ghost", "danger"]), confirm: opt(obj({ title: text, body: text })),
});
export const VerbFormSchema = obj({
  type: lit("VerbForm"), requiredAuthorityGrant:opt(oneOf(OFFICE_AUTHORITY_GRANTS)),description:opt(text),
  amountObjects:opt(arr(text)), inspection:opt(bool()), triggerLabel: text, title: text, ...verb, inputSchemaRef: text,
  fields: arr(FieldSchema), defaults:opt(map(formArg)), previewMode: oneOf(["dry_run", "none"]), submitLabel: text,
});
const action = union([ActionButtonSchema, VerbFormSchema]);
export type Action = Static<typeof action>;
export const EmptyNoticeSchema = obj({
  type: lit("EmptyNotice"), title: text, body: text, primaryAction: opt(action),
});
export const MetricRowSchema = obj({
  type: lit("MetricRow"), ...visibility, items: arr(obj({ ...visibility,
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
  type: lit("TimelineList"), pagination, items: arr(obj({actions:opt(arr(action)),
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
// UX §13.3. Data collections are bindable. Actions belong to the authored declaration.
const pin = obj({...identity,...position,layerId:opt(text),placeId:opt(text),entityId:opt(text),detail:opt(text),
  lastSeenTurn:opt(natural),visibleToEntityIds:opt(arr(text)),public:opt(bool())});
const segment=obj({...position,x2:num(),y2:num(),label:opt(text),attenuationDb:opt(num({minimum:0})),
  visual:opt(oneOf(["clear","opaque","tinted","obscured"])),traversal:opt(oneOf(["open","closed","locked","barred"]))});
// UX §13.3. Author declarations use named reads. Only bound display values
// and closed host actions are delivered to the renderer.
const actionIdentity={...identity,icon:opt(text)};
const variant=oneOf(["primary","secondary","ghost"]);
const grant=oneOf(OFFICE_AUTHORITY_GRANTS);
const drawer=obj({...actionIdentity,kind:lit("drawer"),...verb,title:text,inputSchemaRef:text,
  fields:arr(FieldSchema),defaults:opt(map(formArg)),previewMode:oneOf(["dry_run","none"]),submitLabel:text,
  variant:opt(oneOf(["primary","secondary","ghost","danger"])),confirm:opt(obj({title:text,body:text})),
  requiredAuthorityGrant:opt(grant),recordArg:opt(text),when:opt(obj({field:text,equals:union([text,arr(text)])})),
  writesManualWorldEdit:opt(bool())});
const sourceKind=oneOf(["chronicle_beat","diegetic_artifact","wiki_article","entity","manual"]);
const navigate=obj({...actionIdentity,kind:lit("navigate"),targetWorkspaceAppId:opt(oneOf(WORKSPACE_APP_IDS)),
  targetSpecId:opt(text),targetTabId:opt(text),variant:opt(variant),audience:opt(BlueprintAudienceSchema)});
const toolbar=union([drawer,navigate]);
const rowAction=union([drawer,obj({...identity,kind:lit("pin_to_caseboard"),sourceKind,recordArg:text}),
  obj({...identity,kind:lit("open_mind"),entityField:text}),obj({...identity,kind:lit("jump_atlas"),placeField:text})]);
const emptyNotice=obj({type:lit("EmptyNotice"),title:text,body:text,primaryAction:opt(toolbar)});
const format=oneOf(["text","number","currency","percent_bps","duration","date_story"]);
const dataField={field:text,label:text,format:opt(format)};
const section=obj({id:text,title:text,query:opt(text),veilOpenOnly:opt(bool()),fields:arr(obj({...dataField,
  format:opt(union([format,lit("entity_link")])),veilOpenOnly:opt(bool())}))});
const detailDrawer=obj({titleField:text,subtitleField:opt(text),sections:arr(section),actions:arr(rowAction)});
const quickDockTile=obj({tileId:text,label:text,workspaceAppId:oneOf(WORKSPACE_APP_IDS),primaryBind:text,
  secondaryBind:opt(text),alertAggKey:opt(text),icon:text});
const binding={label:text,valueBind:opt(text),valueAgg:opt(text)};
const switcher=obj({enabled:bool(),povLabelTemplate:text,worldLabel:text,defaultScope:lit("pov")});
const actingAs=obj({enabled:bool(),grants:arr(grant,{uniqueItems:true}),personalLabel:text});
const header=obj({type:lit("PortfolioHeader"),hero:obj({...binding,format:opt(oneOf(["text","number","currency"])),
  subtitle:opt(text),veilSplit:opt(obj({povLabel:text,gmLabel:text,gmAggKey:text,deltaSummary:text}))}),
  kpis:arr(obj({...binding,unit:opt(text),format:opt(format),tone:opt(tone),mobilePriority:opt(bool()),veilOpenOnly:opt(bool())}),{maxItems:4}),
  scopeSwitcher:switcher,actingAs:opt(actingAs),toolbarActions:arr(toolbar)});
const queryCollection={query:text,emptyNotice};
const actions={rowActions:opt(arr(rowAction))};
const grid=obj({type:lit("CardGrid"),...queryCollection,...actions,
  columns:opt(obj({desktop:positive,tablet:positive,mobile:positive})),
  card:obj({idField:text,titleField:text,subtitleField:opt(text),avatarEntityField:opt(text),badgeField:opt(text),
    statusToneMap:opt(map(tone)),metrics:opt(arr(obj(dataField))),footerAction:opt(rowAction),
    gauges:opt(arr(obj({label:text,currentField:text,maxField:opt(text),maxLiteral:opt(positive),unit:opt(text),
      toneThresholds:opt(arr(obj({below:num(),tone})))})))})});
const ledger=obj({type:lit("LedgerTable"),...queryCollection,...actions,
  columns:arr(obj({key:text,label:text,align:opt(oneOf(["left","center","right"])),format:opt(format)}),{minItems:2}),
  primaryColumn:text,secondaryColumn:text});
const board=obj({type:lit("TransferAndSlotBoard"),slotDeck:opt(obj({label:text,query:text,slots:arr(text),
  presetQuery:opt(text),swapPresetAction:opt(drawer)})),containers:arr(obj({...identity,query:text,capacityUsedField:opt(text),
    capacityMaxField:opt(text),unit:opt(text),presumedLensNote:opt(text)})),transferAction:drawer,mobileMoveSheetLabel:text,
  itemActions:opt(arr(rowAction)),emptyNotice});
const tracks=obj({type:lit("ClockAndTrackGrid"),...queryCollection,layout:oneOf(["clocks","tracks","mixed"]),titleField:text,
  subtitleField:opt(text),currentField:text,maxField:text,stageLabelField:opt(text),sensationSummaryField:opt(text),
  allocationBadgesField:opt(text),toneMap:opt(map(tone)),stepActions:opt(arr(rowAction))});
const deck=obj({type:lit("ThreadedChannelDeck"),deviceFilterQuery:text,threadsQuery:text,messagesQuery:text,
  broadcastsQuery:opt(text),composeAction:drawer,broadcastAction:opt(drawer),markReadAction:opt(drawer),
  pinToCaseboardEnabled:bool(),mobileBackLabel:text,emptyNotice});
const atlas=obj({type:lit("MapCanvas"),defaultScale:oneOf(MAP_SCALES),supportedScales:arr(oneOf(MAP_SCALES)),
  supportedBackings:arr(oneOf(MAP_BACKINGS)),defaultBacking:oneOf(MAP_BACKINGS),tileSource:obj({originPolicy:lit("self"),
    routeTemplate:lit("/api/v1/worlds/:w/branches/:b/atlas/tiles/:sourceId/:z/:x/:y"),defaultSourceId:text,
    fallbackBacking:lit("vector_geometry"),externalProxyOptInOnly:lit(true)}),
  fogPolicy:obj({serverFiltered:lit(true),visitedDimLabelTemplate:text,omitUnseenInVeilDown:lit(true)}),
  mobileContract:obj({activeStageTouchAction:lit("none"),inlinePreviewTouchAction:lit("pan-y"),minPinTapPx:lit(44),
    clusterOnZoomOut:lit(true),halfSheetPinDetail:lit(true),floatingScaleBreadcrumb:lit(true),explicitMoveConfirm:lit(true)}),
  overlays:arr(MapOverlayProjectionSchema),pinDetailDrawer:detailDrawer,toolbarActions:arr(toolbar)});
const graph=obj({type:lit("GraphCanvas"),mode:oneOf(["hierarchy","network","caseboard"]),
  layoutAlgorithm:oneOf(["sugiyama","force","spatial_corkboard"]),nodeQuery:text,edgeQuery:text,
  nodeGrammars:arr(obj({kind:text,label:text,glyph:text,borderToken:semantic,fillToken:semantic,badgeField:opt(text)})),
  edgeGrammars:arr(obj({kind:text,label:text,strokeStyle:oneOf(["solid","dashed","dotted"]),
    polarity:opt(oneOf(["positive","negative","neutral"])),strokeToken:semantic,arrowHead:oneOf(["none","target","both"])})),
  mobileDefaultView:lit("list_grouped"),fullscreenCanvasToggle:lit(true),rovingTabIndex:lit(true),
  pinToCaseboardSources:opt(arr(sourceKind)),nodeInspectorActions:arr(rowAction),toolbarActions:arr(toolbar),emptyNotice});
const pairs=obj({type:lit("KeyValueList"),dense:opt(bool()),entries:arr(obj({label:text,valueBind:text,
  format:opt(format),tone:opt(tone),note:opt(text),veilOpenOnly:opt(bool())}))});
const timeline=obj({type:lit("TimelineList"),...queryCollection,...actions,filters:opt(arr(text))});
const callout=obj({type:lit("Callout"),title:text,body:text,tone,actions:opt(arr(toolbar))});
const tabProps={...identity,icon:opt(text),badgeAggKey:opt(text),audiences:opt(arr(BlueprintAudienceSchema)),veilOpenOnly:opt(bool())};
const shellProps={type:lit("WorkspaceShell"),workspaceAppId:oneOf(WORKSPACE_APP_IDS),suiteId:oneOf(SUITE_IDS),
  header,detailDrawer:opt(detailDrawer),quickDockTile:opt(quickDockTile)};
const v3Leaves=[header,grid,ledger,board,tracks,deck,atlas,graph,pairs,timeline,callout,emptyNotice] as const;
const tabBase=obj(tabProps),shellBase=obj(shellProps);
export type TabGroupNode={type:"TabGroup";defaultTabId:string;localHorizontalScroll:true;
  tabs:(Static<typeof tabBase>&{nodes:ViewSpecV3Node[]})[]};
export type WorkspaceShellNode=Static<typeof shellBase>&{tabs?:TabGroupNode;body?:ViewSpecV3Node[]};
export type ViewSpecV3Node=Static<typeof v3Leaves[number]>|TabGroupNode|WorkspaceShellNode;
export const ViewSpecV3NodeSchema=recursive<ViewSpecV3Node>("ViewSpecV3Node",self=>{
  const tabs=obj({type:lit("TabGroup"),defaultTabId:text,localHorizontalScroll:lit(true),tabs:arr(obj({...tabProps,nodes:arr(self)}),{minItems:1})});
  return union([...v3Leaves,tabs,obj({...shellProps,tabs:opt(tabs),body:opt(arr(self))})]);
});
export type ViewSpecV3Field=Exclude<Field,{kind:"amount"}>;
export type ActionDrawerSpec=Static<typeof drawer>;
export type ToolbarActionSpec=Static<typeof toolbar>;
export type RowActionSpec=Static<typeof rowAction>;
export type PortfolioHeaderNode=Static<typeof header>;
export type CardGridNode=Static<typeof grid>;
export type LedgerTableV3Node=Static<typeof ledger>;
export type TransferAndSlotBoardNode=Static<typeof board>;
export type ClockAndTrackGridNode=Static<typeof tracks>;
export type ThreadedChannelDeckNode=Static<typeof deck>;
export type MapCanvasNode=Static<typeof atlas>;
export type GraphCanvasNode=Static<typeof graph>;
export type KeyValueListV3Node=Static<typeof pairs>;
export type TimelineListV3Node=Static<typeof timeline>;
export type CalloutV3Node=Static<typeof callout>;
export type QuickDockTileSpec=Static<typeof quickDockTile>;

export const MapCanvasSchema=obj({type:lit("MapCanvas"),maps:arr(obj({...identity,scale:oneOf(MAP_SCALES),backing:oneOf(MAP_BACKINGS),
  ...dimensions,metersPerPixel:positive,parentId:opt(text),placeId:opt(text),imageMediaId:opt(text),
  sourceId:opt(text),zoom:opt(natural),latitude:opt(num()),longitude:opt(num()),
  walls:opt(arr(segment)),portals:opt(arr(segment)),pins:opt(arr(pin)),tokens:opt(arr(pin)),
  speedMetersPerSecond:opt(positive),sourceDb:opt(num())})),layers:opt(arr(obj({...identity,projection:opt(bool()),nextCursor:opt(text)}))),
  moveAction:opt(action),tokenId:opt(text),inline:opt(bool())});
export const GraphCanvasSchema=obj({type:lit("GraphCanvas"),mode:oneOf(["hierarchy","network","caseboard"]),boardId:opt(text),
  nodes:arr(obj({...identity,state:opt(oneOf(["locked","available","active"])),entityId:opt(text),summary:opt(text),group:opt(text),lens:opt(text),posX:opt(num()),posY:opt(num()),...visibility})),
  edges:arr(obj({from:text,to:text,kind:text,label:opt(text),polarity:opt(oneOf(["positive","negative","neutral"])),
    tension:opt(num()),lens:opt(text),...visibility})),actions:opt(arr(action))});
export const TransferAndSlotBoardSchema=obj({type:lit("TransferAndSlotBoard"),slots:arr(obj(identity)),
  containers:arr(obj({...identity,parentId:opt(text),capacity:opt(positive),used:opt(num()),unit:opt(text),presumedLensNote:opt(text)})),
  items:arr(obj({...identity,slotId:opt(text),actions:opt(arr(action)),containerId:opt(text),detail:opt(text),quantity:opt(num())})),
  moveAction:opt(action),moveLabel:opt(text),itemArg:opt(text),destinationArg:opt(text),slotArg:opt(text)});
export const ClockAndTrackGridSchema=obj({type:lit("ClockAndTrackGrid"),pagination,clocks:opt(arr(CycleDialSchema)),
  tracks:arr(obj({...identity,kind:oneOf(["condition","recovery","trait","skill","allocation","clock"]),
    current:num(),max:positive,unit:opt(text),detail:opt(text),tone:opt(tone),actions:opt(arr(action))}))});
export const ThreadedChannelDeckSchema=obj({type:lit("ThreadedChannelDeck"),channels:arr(obj({...identity,device:opt(text),actions:opt(arr(action)),unread:opt(natural)})),
  messages:arr(obj({id:text,channelId:text,actions:opt(arr(action)),sender:text,body:text,time:opt(text),outgoing:opt(bool()),queued:opt(bool())})),
  compose:opt(VerbFormSchema),backLabel:opt(text),channelArg:opt(text)});
export const CardGridSchema=obj({type:lit("CardGrid"),pagination,cards:arr(obj({id:text,detailId:opt(text),title:text,body:opt(text),subtitle:opt(text),entityId:opt(text),badge:opt(badge),gauges:opt(arr(ProgressBarSchema)),
  imageMediaId:opt(text),actions:opt(arr(action)),...visibility})),emptyNotice:EmptyNoticeSchema});
const leaves = [
  MapCanvasSchema,GraphCanvasSchema,TransferAndSlotBoardSchema,ClockAndTrackGridSchema,ThreadedChannelDeckSchema,CardGridSchema,
  obj({type:lit("PortfolioHeader"),...visibility,hero:opt(obj({label:text,value,subtitle:opt(text)})),scopeSwitcher:opt(switcher),actingAs:opt(actingAs),items:arr(obj({...visibility,label:text,value,unit:opt(text),tone:opt(tone),
    mobilePriority:opt(bool())}),{maxItems:4})}),
  obj({type:lit("ToolbarActions"),actions:arr(action)}),obj({type:lit("RowActions"),actions:arr(action)}),
  MatrixGridSchema, BoardViewSchema,
  MetricRowSchema, ProgressBarSchema, LedgerTableSchema, KeyValueListSchema, BadgeStripSchema, CalloutSchema,
  ActionButtonSchema, VerbFormSchema, TimelineListSchema, EntityLinkSchema, EmptyNoticeSchema,
  ConstellationSchema, ParcelMapSchema, CycleDialSchema, FolioCardSchema,
] as const;
export type ViewNode = Static<typeof leaves[number]>
  | {type:"WorkspaceShell";title?:string;children:ViewNode[]}
  | {type:"TabGroup";defaultTabId?:string;tabs:({id:string;label:string;children:ViewNode[];audience?:BlueprintAudience;veilOpenOnly?:boolean;audiences?:BlueprintAudience[]})[]}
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
export const ViewNodeSchema = recursive<ViewNode>("ViewNode", self => union([...leaves, accordion(self), comparison(self),
  obj({type:lit("WorkspaceShell"),title:opt(text),children:arr(self)}),
  obj({type:lit("TabGroup"),defaultTabId:opt(text),tabs:arr(obj({...identity,...visibility,children:arr(self)}))})]));
export const AccordionSchema = accordion(ViewNodeSchema);
export const ComparisonSplitSchema = comparison(ViewNodeSchema);
export const WorkspaceArchetypeSchema = oneOf(["ledger","constellation","dossier","spatial_overlay","timeline","board"]);
export type ViewSpecWorkspaceArchetype = Static<typeof WorkspaceArchetypeSchema>;
export const NamedQuerySchema = obj({
  tableId:text,blueprintId:opt(text),lens:opt(oneOf(["presumed_self","legal_omniscient","witnessed_only"])), sortBy:opt(oneOf(["sortNum","sortText","recordId"])), direction:opt(oneOf(["asc","desc"])),
  filters:opt(map(union([text,num(),arr(text)]))), limit:opt(int({minimum:1,maximum:50})),
  aggregate:opt(oneOf(["count","sum","min","max"])), field:opt(oneOf(["sortNum","numA","numB"])),
  groupBy:opt(text), byCurrency:opt(bool()), veilOpenOnly:opt(bool()),
});
export const viewMetadata = {
  version:opt(oneOf([2,3])),blueprintId:opt(text),suiteId:opt(oneOf(SUITE_IDS)),workspaceAppId:opt(oneOf(WORKSPACE_APP_IDS)),
  extendsWorkspace:opt(obj({target:text,titleOverride:opt(text),tabId:opt(text),priority:opt(int())})),partialAudienceStrip:opt(lit(true)),
  mapOverlayProjections:opt(arr(MapOverlayProjectionSchema)),subtitle:opt(text),
  workspace:opt(obj({ archetype:WorkspaceArchetypeSchema, id:opt(text), query:opt(text), title:opt(text),
    detailQuery:opt(text), geometryMode:opt(SpatialGeometryModeSchema) })),
  queries:opt(map(NamedQuerySchema)), $bind:opt(map(text)), $agg:opt(map(text)),
  readOnlyMode:opt(oneOf(["strip_with_fallback","omit_panel"])), readOnlyCopy:opt(text),
};
export const ViewSpecDocumentSchema = obj({ ...viewMetadata, specId:opt(text),title:opt(text), hostSlot: oneOf(VIEW_SPEC_V2_HOST_SLOTS), nodes: arr(ViewNodeSchema, { minItems: 1 }) });
export type ViewSpecV2Document = Static<typeof ViewSpecDocumentSchema>;
export const ViewSpecV3DocumentSchema=obj({...viewMetadata,version:lit(3),specId:text,title:text,blueprintId:text,
  suiteId:oneOf(SUITE_IDS),workspaceAppId:oneOf(WORKSPACE_APP_IDS),audiences:arr(BlueprintAudienceSchema,{minItems:1}),
  partialAudienceStrip:lit(true),queries:map(NamedQuerySchema),readOnlyMode:oneOf(["strip_with_fallback","omit_panel"]),
  hostSlot:oneOf(VIEW_SPEC_V2_HOST_SLOTS),nodes:arr(ViewSpecV3NodeSchema,{minItems:1})});
export type ViewSpecV3Document=Static<typeof ViewSpecV3DocumentSchema>;
export type ViewSpecDocument = ViewSpecV2Document & {hostSlot:HostSlot};
