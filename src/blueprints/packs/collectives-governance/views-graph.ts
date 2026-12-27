// CORE §§3.3, 9.3 #3, 15.4 and UX §§4.2, 11.2, 13.3. Extend the
// organizations workspace without changing its opening tab or its voting views.
import type { ActionDrawerSpec, GraphCanvasNode, ViewSpecV3Document } from "../views-v3-contract";

const storyTime = { kind: "date_story", includeTime: true, format: "clock_ms" } as const;
const directive: ActionDrawerSpec = {
  kind: "drawer", id: "collectives-governance.directive", label: "Issue Office Directive",
  title: "Issue Office Directive", verb: "issue_office_directive", inputSchemaRef: "issue_office_directive",
  audience: "pov_actor", requiredAuthorityGrant: "policy_directive", variant: "primary",
  fields: [
    { kind: "entity_query", key: "actorId", label: "Officer", entityKinds: ["person"],
      autoBind: "$povEntityId", hiddenInVeilDown: true, required: true },
    { kind: "entity_query", key: "officeId", label: "Acting through", blueprintTable: "collectives-governance:offices",
      autoBind: "$activeOfficeId", required: true },
    { kind: "text", key: "title", label: "Subject", required: true },
    { kind: "text", key: "instruction", label: "Instructions", multiline: true, required: true },
    { key: "startAtClockMs", ...storyTime, label: "Takes effect", helpText: "Leave blank to take effect right away." },
    { key: "endAtClockMs", ...storyTime, label: "Ends on", helpText: "Leave blank if this directive has no end date." },
    { key: "dueClockMs", ...storyTime, label: "Due by" },
  ],
  previewMode: "dry_run", submitLabel: "Issue directive", writesManualWorldEdit: true,
};

const assign: ActionDrawerSpec = {
  kind: "drawer", id: "collectives-governance.assign", label: "Assign Office", title: "Assign Office",
  verb: "assignOffice", inputSchemaRef: "assignOffice", audience: "gm_steward",
  fields: [
    { kind: "entity_query", key: "collectiveEntityId", label: "Organization", entityKinds: ["collective"], required: true },
    { kind: "entity_query", key: "officeId", label: "Existing office", blueprintTable: "collectives-governance:offices",
      helpText: "Leave this blank to create an office." },
    { kind: "text", key: "title", label: "Office title", required: true },
    { kind: "text", key: "department", label: "Department" },
    { kind: "toggle_pill", key: "status", label: "Appointment", required: true, options: [
      { id: "filled", label: "Filled" }, { id: "vacant", label: "Vacant" }, { id: "suspended", label: "Suspended" },
    ] },
    { kind: "entity_query", key: "holderEntityId", label: "Officer", entityKinds: ["person"],
      helpText: "Choose a person for a filled office. Leave a vacancy empty." },
    { key: "validUntilClockMs", ...storyTime, label: "Term ends" },
    { kind: "toggle", key: "canVote", label: "May vote" },
    { kind: "text", key: "currency", label: "Spending currency" },
    { kind: "currency", key: "spendingLimitMinor", label: "Spending limit", currencyKey: "currency", minMajor: 0 },
  ],
  previewMode: "dry_run", submitLabel: "Save appointment", writesManualWorldEdit: true,
};

const hierarchy: GraphCanvasNode = {
  type: "GraphCanvas", mode: "hierarchy", layoutAlgorithm: "sugiyama",
  nodeQuery: "organizations", edgeQuery: "offices",
  mobileDefaultView: "list_grouped", fullscreenCanvasToggle: true, rovingTabIndex: true,
  nodeGrammars: [
    { kind: "collective", label: "Organization, household or faction", glyph: "⬡",
      borderToken: "--accent", fillToken: "--bg-elevated", badgeField: "orgKind" },
    { kind: "office", label: "Office", glyph: "⚿",
      borderToken: "--tone-info", fillToken: "--bg-elevated", badgeField: "authorityGrants" },
    { kind: "person", label: "Officer or member", glyph: "●",
      borderToken: "--border-control", fillToken: "--bg-surface", badgeField: "title" },
    { kind: "treasury", label: "Linked treasury", glyph: "◈",
      borderToken: "--tone-pos", fillToken: "--bg-elevated", badgeField: "statusLabel" },
    { kind: "property", label: "Headquarters or holding", glyph: "⌂",
      borderToken: "--tone-warn", fillToken: "--bg-surface", badgeField: "kind" },
    { kind: "fleet", label: "Assigned vehicle or vessel", glyph: "⚓",
      borderToken: "--tone-info", fillToken: "--bg-surface", badgeField: "statusLabel" },
  ],
  edgeGrammars: [
    { kind: "parent_collective", label: "Parent of", strokeStyle: "solid",
      polarity: "neutral", strokeToken: "--accent", arrowHead: "target" },
    { kind: "holds_office_in", label: "Holds office in", strokeStyle: "solid",
      polarity: "neutral", strokeToken: "--tone-info", arrowHead: "target" },
    { kind: "member_of", label: "Member of", strokeStyle: "dotted",
      polarity: "neutral", strokeToken: "--border-control", arrowHead: "target" },
    { kind: "controls_treasury", label: "Controls treasury", strokeStyle: "solid",
      polarity: "neutral", strokeToken: "--tone-pos", arrowHead: "target" },
    { kind: "controls_property", label: "Controls property", strokeStyle: "solid",
      polarity: "neutral", strokeToken: "--tone-warn", arrowHead: "target" },
    { kind: "controls_fleet", label: "Dispatches", strokeStyle: "dashed",
      polarity: "neutral", strokeToken: "--tone-info", arrowHead: "target" },
    { kind: "delegates_authority", label: "Delegates authority to", strokeStyle: "dashed",
      polarity: "neutral", strokeToken: "--accent", arrowHead: "target" },
  ],
  nodeInspectorActions: [
    { kind: "open_mind", id: "collectives-governance.mind", label: "Open Mind →", entityField: "holderEntityId" },
    { kind: "jump_atlas", id: "collectives-governance.atlas", label: "Show Headquarters", placeField: "headquartersPlaceId" },
    { ...directive, id: "collectives-governance.officeDirective", when: { field: "kind", equals: "office" },
      recordArg: "officeId", fields: directive.fields.filter(field => field.key !== "officeId") },
  ],
  toolbarActions: [directive, assign],
  emptyNotice: { type: "EmptyNotice", title: "No organizations to map yet",
    body: "As you join a group, its known members, offices and holdings will appear here." },
};

export const governanceGraphViewsV3: readonly ViewSpecV3Document[] = [{
  version: 3, specId: "hierarchy", blueprintId: "collectives-governance", title: "Offices & Authority",
  suiteId: "society-intrigue", workspaceAppId: "orgs-governance-people", hostSlot: "world.systems.workspace",
  extendsWorkspace: { target: "orgs-governance-people:orgs", tabId: "hierarchy", priority: 20 },
  audiences: ["pov_actor", "gm_steward", "author_horizon"], partialAudienceStrip: true, readOnlyMode: "strip_with_fallback",
  readOnlyCopy: "Browse the offices and powers you know. Open Organizations in Full Studio to act.",
  queries: {
    organizations: { tableId: "charters", lens: "witnessed_only", sortBy: "sortText", limit: 25 },
    offices: { tableId: "offices", lens: "witnessed_only", sortBy: "sortText", limit: 50 },
    myOffices: { tableId: "offices", filters: { ownerEntityId: "$povEntityId", statusKey: "filled" },
      lens: "witnessed_only", aggregate: "count" },
    directives: { tableId: "directives", lens: "witnessed_only", sortBy: "sortText", limit: 25 },
  },
  $bind: { title: "directives.title", body: "directives.instruction" },
  nodes: [{
    type: "WorkspaceShell", workspaceAppId: "orgs-governance-people", suiteId: "society-intrigue",
    header: {
      type: "PortfolioHeader", hero: { label: "Offices held", valueAgg: "myOffices", format: "number" },
      kpis: [], toolbarActions: [],
      scopeSwitcher: { enabled: true, povLabelTemplate: "My Organizations ($povName)", worldLabel: "Whole World", defaultScope: "pov" },
      actingAs: { enabled: true, grants: ["policy_directive"], personalLabel: "Myself" },
    },
    body: [hierarchy, {
      type: "TimelineList", query: "directives",
      emptyNotice: { type: "EmptyNotice", title: "No directives here",
        body: "Orders from the offices you know will appear here as they are issued." },
    }],
  }],
}];
