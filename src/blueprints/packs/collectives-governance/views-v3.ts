// CORE §15.4 and UX §§4, 13.3, 13.9. Membership and offices remain useful even when nobody is voting.
import { defineViewSpecV3, type MapOverlayProjection, type ViewSpecV3Document, type ActionDrawerSpec } from "../views-v3-contract";

// CORE §16.4 and UX §14.1. Studio reads these bindings from the mounted pack.
interface PackStudioBindings {
  readonly quickDockTile?: {
    readonly workspaceAppId?: string;
    readonly title: string;
    readonly coreRoute?: string;
    readonly summarySlot?: string;
    readonly alertSlot?: string;
    readonly order: number;
  };
  readonly workspaceTitleOverride?: {
    readonly targetWorkspaceAppId: string;
    readonly title: string;
    readonly priority: number;
  };
  readonly entityInspectorTargets?: readonly {
    readonly entityKind: "collective" | "place" | "item" | "vehicle" | "person";
    readonly workspaceAppId: string;
    readonly targetSpecId: string;
    readonly priority?: number;
    readonly label?: string;
  }[];
  readonly conservationSlotActions?: readonly {
    readonly slotKind?: string;
    readonly label: string;
    readonly verb: string;
    readonly argKey?: string;
    readonly recordTableId?: string;
    readonly icon?: string;
  }[];
  readonly sceneHeaderSlots?: {
    readonly storyDate?: { readonly label?: string; readonly timeLabel?: string; readonly tableId?: string; readonly projectorSlot?: string };
    readonly weather?: { readonly label?: string; readonly projectorSlot?: string };
  };
}

export const STUDIO_BINDINGS = {
  quickDockTile: {
    workspaceAppId: "orgs-governance-people", title: "Organizations, Governance & People", summarySlot: "offices", order: 5,
  },
  entityInspectorTargets: [{
    entityKind: "collective", workspaceAppId: "orgs-governance-people", targetSpecId: "orgs", priority: 100, label: "Organizations",
  }],
} as const satisfies PackStudioBindings;

export const territoryOverlay: MapOverlayProjection = {
  layerId: "territories", label: "Territories", blueprintId: "collectives-governance", tableId: "charters",
  geometryField: "headquartersPlaceId", placeRefField: "headquartersPlaceId", fogPolicy: "public_territory",
  iconGlyph: "⬡", semanticToken: "--accent", defaultVisible: false,
  scales: ["world_region", "settlement_compound"],
};

const workspace = { suiteId: "society-intrigue", workspaceAppId: "orgs-governance-people" } as const;
const base = {
  ...workspace, version: 3, blueprintId: "collectives-governance", partialAudienceStrip: true,
  readOnlyMode: "strip_with_fallback", readOnlyCopy: "Manage in Full Studio ↗",
} as const;
const edit = {
  kind: "drawer", audience: "pov_actor", previewMode: "dry_run", writesManualWorldEdit: true,
} as const;
const actor = {
  key: "actorId", label: "Acting as", kind: "entity_query", entityKinds: ["person"],
  autoBind: "$povEntityId", hiddenInVeilDown: true, required: true,
} as const;
const inspect = { kind: "drawer", audience: "pov_actor", previewMode: "none", writesManualWorldEdit: false } as const;

const group = { kind: "entity_query", key: "collectiveEntityId", label: "Organization", entityKinds: ["collective"], required: true } as const;
const storyTime = { kind: "date_story", includeTime: true, format: "clock_ms" } as const;
const directive: ActionDrawerSpec = {
  ...edit, id: "directive", label: "Issue directive", title: "Issue directive",
  verb: "issue_office_directive", inputSchemaRef: "issue_office_directive", requiredAuthorityGrant: "policy_directive",
  fields: [
    actor, { key: "officeId", label: "Office", kind: "entity_query", blueprintTable: "collectives-governance:offices",
      autoBind: "$activeOfficeId", required: true },
    { key: "title", kind: "text", label: "Subject", required: true },
    { key: "instruction", kind: "text", label: "Instructions", multiline: true, required: true },
    { key: "startAtClockMs", ...storyTime, label: "Takes effect", helpText: "Leave blank to take effect right away." },
    { key: "endAtClockMs", ...storyTime, label: "Ends on", helpText: "Leave blank if this directive has no end date." },
    { key: "dueClockMs", ...storyTime, label: "Due by" },
  ],
  submitLabel: "Issue directive",
};
const propose: ActionDrawerSpec = {
  ...edit, id: "propose", label: "+ Propose motion", title: "Propose a motion", variant: "primary",
  verb: "propose_or_vote_motion", inputSchemaRef: "propose_or_vote_motion",
  fields: [
    actor, group, { key: "title", label: "Motion", kind: "text", required: true },
    { key: "summary", label: "What would change?", kind: "text", required: true, multiline: true },
    { key: "dueClockMs", ...storyTime, label: "Voting closes" },
  ],
  submitLabel: "Open vote",
};
const vote: ActionDrawerSpec = {
  ...edit, id: "vote", label: "Cast vote", title: "Cast vote",
  verb: "propose_or_vote_motion", inputSchemaRef: "propose_or_vote_motion",
  recordArg: "motionId", when: { field: "status", equals: "open" },
  fields: [
    actor, group, { key: "vote", label: "My vote", kind: "toggle_pill", required: true,
      options: [{ id: "for", label: "For" }, { id: "against", label: "Against" }] },
  ],
  submitLabel: "Cast vote",
};
const rules: ActionDrawerSpec = {
  ...inspect, id: "rules", label: "Read charter and laws", title: "Read charter and laws",
  verb: "inspect_charter_and_laws", inputSchemaRef: "inspect_charter_and_laws",
  fields: [actor, group],
  submitLabel: "Show rules",
};
// UX §14.5.5. A charter row identifies its organization separately from the charter itself.
const organizationName = { key: "label", label: "Organization name", kind: "text", required: true } as const;
const groupType = { key: "orgKind", label: "Group type", kind: "enum", required: true,
  options: ["organization", "business", "household", "faction", "trust", "government", "party", "guild", "order", "council", "clan", "syndicate"] } as const;
const votingRights = { key: "voteBasis", label: "Voting rights", kind: "enum", options: ["members", "trustees", "shares"] } as const;
const headquartersField = { key: "headquartersPlaceId", label: "Headquarters", kind: "entity_query", entityKinds: ["place"] } as const;
const organization = {
  ...edit, audience: "gm_steward", verb: "upsert_collective", inputSchemaRef: "upsert_collective",
  fields: [
    { key: "parentCollectiveEntityId", label: "Parent organization", kind: "entity_query", entityKinds: ["collective"] },
    headquartersField,
    { key: "governanceStructure", label: "Governance style", kind: "text" },
    { key: "summary", label: "Overview", kind: "text", multiline: true },
    { key: "status", label: "Status", kind: "toggle_pill", options: [
      { id: "active", label: "Active" }, { id: "suspended", label: "Suspended" }, { id: "dissolved", label: "Dissolved" },
    ] },
    votingRights,
    { key: "quorumBps", label: "Quorum (%)", kind: "percent_bps", minPct: 0, maxPct: 100 },
    { key: "passThresholdBps", label: "Approval (%)", kind: "percent_bps", minPct: 0.01, maxPct: 100 },
    { key: "signatoryThreshold", label: "Signatures required", kind: "number", min: 1, step: 1 },
    { key: "bylawsSummary", label: "Charter and purpose", kind: "text", multiline: true },
  ],
} as const;
const createOrganization: ActionDrawerSpec = {
  ...organization, id: "createOrganization", label: "+ Organization", title: "Create organization", variant: "secondary",
  fields: [
    { key: "collectiveEntityId", label: "Existing organization", kind: "entity_query", entityKinds: ["collective"],
      helpText: "Choose an existing group or leave blank to create a new one." },
    organizationName, groupType, ...organization.fields,
  ],
  submitLabel: "Save organization",
};
const editOrganization: ActionDrawerSpec = {
  ...organization, id: "editOrganization", label: "Edit organization", title: "Edit organization",
  fields: [{ ...organizationName, required: false }, { ...groupType, required: false }, ...organization.fields],
  recordArg: "collectiveEntityId", submitLabel: "Update organization",
};
const adopt: ActionDrawerSpec = {
  ...edit, id: "adopt", label: "Set charter rules", title: "Set charter rules",
  verb: "adoptCharter", inputSchemaRef: "adoptCharter",
  audience: "gm_steward",
  fields: [
    group, { key: "label", label: "Charter name", kind: "text", required: true },
    groupType, votingRights,
    { key: "quorumBps", label: "Quorum (%)", kind: "percent_bps", required: true, minPct: 0, maxPct: 100 },
    { key: "passThresholdBps", label: "Approval (%)", kind: "percent_bps", required: true, minPct: 0.01, maxPct: 100 },
    { key: "signatoryThreshold", label: "Signatures required", kind: "number", min: 1, step: 1, required: true },
    { key: "bylawsSummary", label: "Rules", kind: "text", multiline: true },
    headquartersField,
  ],
  submitLabel: "Save charter",
};

const openVotes = { tableId: "pending_votes", filters: { ownerEntityId: "$povEntityId", statusKey: "open" } } as const;
const offices = { tableId: "offices", sortBy: "sortText", limit: 25 } as const;
const headquarters = { kind: "jump_atlas", id: "headquarters", label: "Show headquarters", placeField: "headquartersPlaceId" } as const;

export const governanceViewsV3: readonly ViewSpecV3Document[] = [
  defineViewSpecV3({
    ...base, specId: "orgs", title: "Organizations, Governance & People", hostSlot: "world.systems.workspace",
    audiences: ["pov_actor", "gm_steward", "author_horizon"],
    queries: {
      charters: { tableId: "charters", sortBy: "sortText", limit: 25 }, offices,
      groups: { tableId: "charters", aggregate: "count", filters: { statusKey: "active" } },
      myOffices: { tableId: "offices", aggregate: "count", filters: { ownerEntityId: "$povEntityId", statusKey: "filled" } },
      pending: { ...openVotes, aggregate: "count" },
      motions: { tableId: "motions", sortBy: "sortText", limit: 25 },
      directives: { tableId: "directives", sortBy: "sortText", limit: 25 },
      laws: { tableId: "jurisdiction_laws", sortBy: "sortText", limit: 25 },
      agenda: { tableId: "motions", filters: { statusKey: "open" }, sortBy: "sortText", limit: 25, veilOpenOnly: true },
    },
    mapOverlayProjections: [territoryOverlay],
    nodes: [{
      type: "WorkspaceShell", ...workspace,
      header: {
        type: "PortfolioHeader",
        hero: { label: "Your Organizations", valueAgg: "groups", format: "number" },
        kpis: [
          { label: "Offices held", valueAgg: "myOffices", mobilePriority: true },
          { label: "Needs your decision", valueAgg: "pending", mobilePriority: true, tone: "warn" },
        ],
        scopeSwitcher: {
          enabled: true, povLabelTemplate: "My Organizations ($povName)", worldLabel: "Whole World", defaultScope: "pov",
        },
        actingAs: { enabled: true, grants: ["policy_directive"], personalLabel: "Myself" },
        toolbarActions: [propose, createOrganization, directive, rules, adopt],
      },
      quickDockTile: { tileId: "organizations", label: "Organizations", workspaceAppId: workspace.workspaceAppId,
        primaryBind: "charters.label", secondaryBind: "offices.title", alertAggKey: "pending", icon: "landmark" },
      tabs: { type: "TabGroup", defaultTabId: "organizations", localHorizontalScroll: true, tabs: [
        { id: "organizations", label: "Your Organizations & Offices", nodes: [
          { type: "CardGrid", query: "charters", columns: { desktop: 3, tablet: 2, mobile: 1 },
            card: { idField: "charterId", titleField: "label", subtitleField: "orgKind", avatarEntityField: "collectiveEntityId",
              badgeField: "status", statusToneMap: { active: "pos", suspended: "warn", dissolved: "neg" },
              metrics: [{ label: "Voting rights", field: "voteBasis" }, { label: "Quorum", field: "quorumBps", format: "percent_bps" }],
              footerAction: headquarters },
            rowActions: [editOrganization],
            emptyNotice: { type: "EmptyNotice", title: "No organizations in view", body: "Households, groups and offices appear here as you join them." } },
          { type: "LedgerTable", query: "offices", primaryColumn: "title", secondaryColumn: "holderLabel",
            columns: [
              { key: "title", label: "Office" },
              { key: "holderLabel", label: "Officer" },
              { key: "department", label: "Department" },
              { key: "status", label: "Appointment" },
            ],
            rowActions: [{ kind: "open_mind", id: "officer", label: "Open Mind →", entityField: "holderEntityId" }],
            emptyNotice: { type: "EmptyNotice", title: "No offices here", body: "Appointments and vacancies appear here." } },
          { type: "TimelineList", query: "directives", emptyNotice: { type: "EmptyNotice",
            title: "No directives issued", body: "Instructions from your offices appear here." } },
          { type: "TimelineList", query: "agenda", emptyNotice: { type: "EmptyNotice",
            title: "No upcoming business", body: "Scheduled business appears here." } },
        ] },
        { id: "votes", label: "Votes & Charters", badgeAggKey: "pending", nodes: [
          { type: "LedgerTable", query: "motions", primaryColumn: "title", secondaryColumn: "groupLabel",
            columns: [
              { key: "title", label: "Motion" },
              { key: "groupLabel", label: "Group" },
              { key: "voteLabel", label: "Votes" },
              { key: "status", label: "Status" },
              { key: "dueClockMs", label: "Closes", format: "date_story" },
            ],
            rowActions: [vote],
            emptyNotice: { type: "EmptyNotice", title: "No open business", body: "Propose a motion when the group needs to decide.", primaryAction: propose } },
          { type: "LedgerTable", query: "charters", primaryColumn: "label", secondaryColumn: "bylawsSummary",
            columns: [
              { key: "label", label: "Charter" },
              { key: "bylawsSummary", label: "Rules" },
              { key: "quorumBps", label: "Quorum (%)", format: "percent_bps" },
              { key: "passThresholdBps", label: "Approval (%)", format: "percent_bps" },
            ],
            rowActions: [editOrganization],
            emptyNotice: { type: "EmptyNotice", title: "No charter in view", body: "Each group’s voting rules appear here." } },
          { type: "LedgerTable", query: "laws", primaryColumn: "title", secondaryColumn: "lawText",
            columns: [
              { key: "title", label: "Law" },
              { key: "lawText", label: "Requirements" },
            ],
            emptyNotice: { type: "EmptyNotice", title: "No local rules in view", body: "Local laws and customs appear here when known." } },
        ] },
      ] },
    }],
  }),
  defineViewSpecV3({
    ...base, specId: "myDecisions", title: "My offices and votes", hostSlot: "play.pov.folio", audiences: ["pov_actor"],
    queries: {
      offices: { ...offices, filters: { ownerEntityId: "$povEntityId", statusKey: "filled" } },
      pending: { ...openVotes, sortBy: "sortText", limit: 25 },
    },
    nodes: [
      { type: "LedgerTable", query: "offices", primaryColumn: "title", secondaryColumn: "department",
        columns: [
          { key: "title", label: "Office" },
          { key: "department", label: "Department" },
        ],
        emptyNotice: { type: "EmptyNotice", title: "No offices held", body: "Your appointments appear here." } },
      { type: "LedgerTable", query: "pending", primaryColumn: "title", secondaryColumn: "groupLabel",
        columns: [
          { key: "title", label: "Needs your decision" },
          { key: "groupLabel", label: "Group" },
          { key: "summary", label: "Proposal" },
        ],
        emptyNotice: { type: "EmptyNotice", title: "No votes due", body: "You are up to date." } },
    ],
  }),
];
