// CORE §9.2 #2, §14.1 CR1.7 and UX §4. Keep charter votes separate from
// disbursement authority. A passed motion alone never grants a seat.
import { arr, bool, int, num, obj, oneOf, opt, str } from "@earendil-works/pi-schema";
import { defineBlueprint, text, type BlueprintBundle } from "../../sdk/schema";
import { governanceSource } from "./governance";

const count = int({ minimum: 0 });
const people = arr(text, { uniqueItems: true });
const power = str({ pattern: "^[a-zA-Z][a-zA-Z0-9_.-]*$" });
const powers = arr(power, { uniqueItems: true });
const seat = obj({
  seatId: text, title: text, rank: int(), holderEntityId: opt(text), delegatedToEntityId: opt(text),
  delegationUntilClockMs: opt(num()), authorities: powers,
});
const payment = obj({ bookEntityId: text, accountId: text, amountMinorUnits: int({ minimum: 1 }), spendId: text });
const tally = {
  motionId: text, title: text, votesFor: count, votesAgainst: count, presentEntityIds: opt(people),
  proxyEntityIds: opt(people), signatoryEntityIds: opt(people), payment: opt(payment),
};
const motion = obj({ ...tally, status: oneOf(["passed", "rejected", "no_quorum"]), passedAtClockMs: opt(num()),
  eligible: count, present: count, quorumRequired: count });
const charter = {
  orgType: oneOf(["company", "guild", "household", "crew", "watch", "court", "faction", "trust", "llc", "llp"]),
  parentOrgId: opt(text), quorumPercent: num({ minimum: 0, maximum: 100 }), signatoryThreshold: int({ minimum: 1 }),
  agendas: arr(obj({ agendaId: text, title: text, dueClockMs: opt(num()) })), seats: arr(seat),
  memberships: arr(obj({ entityId: text, role: text, standing: text, voting: opt(bool()), proxyToEntityId: opt(text) })),
};
const charterSchema = obj({
  ...charter, status: oneOf(["active", "founding", "winding_down", "dissolved"]), motions: arr(motion),
  statusDisplay: text, rosterDisplay: text, seatCount: count, memberCount: count,
});
const standing = obj({
  seats: arr(obj({ orgId: text, organization: text, seatId: text, title: text, rank: int(), delegated: bool(),
    delegatedToEntityId: opt(text), delegationUntilClockMs: opt(num()), authorities: people })),
  authorities: people, seatsDisplay: text, powersDisplay: text,
});
const roster = (target: string, path: string) => ({ target, path, componentId: "orgCharter" });

export const orgsBlueprint: BlueprintBundle = defineBlueprint({
  id: "orgs", semver: "1.0.0", dependencies: [], title: "Organizations",
  description: "Membership, offices, votes and signing powers.",
  defaultGranularity: "detailed", defaultRuleBindingPolicy: "log_and_reconcile",
  competenceContributors: ["orgs_signatory"],
  guidanceFragments: [
    { fragmentId: "orgs-actor", audiences: ["pov_actor"], loadCondition: "scene_entity_present",
      markdownPath: ".skills/blueprints/fragments/orgs-actor.md" },
    { fragmentId: "orgs-steward", audiences: ["gm_steward", "author_horizon", "workshop_architect"],
      loadCondition: "scene_entity_present", markdownPath: ".skills/blueprints/fragments/orgs-steward.md" },
  ],
  components: [{ componentId: "orgCharter", schema: charterSchema }, { componentId: "memberStanding", schema: standing }],
  relations: [], archetypes: [], guestSource: governanceSource,
  verbs: [
    { name: "found_org", title: "Set the charter", description: "Organization charter, electorate and agendas.",
      audience: "gm_steward", approvalPolicy: "preview_before_commit", handlerSource: "found",
      inputSchema: obj({ entityId: text, ...charter, status: opt(oneOf(["active", "founding"])) }),
      outputSchema: charterSchema, wordedReceiptTemplate: "Charter recorded for {{output.memberCount}} members." },
    { name: "assign_seat", title: "Assign an office", description: "Office holder and any delegated powers.",
      audience: "gm_steward", approvalPolicy: "preview_before_commit", handlerSource: "assign",
      inputSchema: obj({ entityId: text, seatId: text, holderEntityId: opt(text), delegatedToEntityId: opt(text),
        delegationUntilClockMs: opt(num()), removeDelegation: opt(bool()) }),
      outputSchema: seat, wordedReceiptTemplate: "Updated the office of {{output.title}}." },
    { name: "record_motion", title: "Record a vote", description: "Quorum, votes and any signed payment decision.",
      audience: "gm_steward", approvalPolicy: "auto", handlerSource: "recordMotion",
      inputSchema: obj({ entityId: text, ...tally }), outputSchema: motion,
      wordedReceiptTemplate: "{{output.title}} · {{output.votesFor}} for, {{output.votesAgainst}} against." },
    { name: "wind_down_org", title: "Wind down", description: "End active powers and record the closing status.",
      audience: "gm_steward", approvalPolicy: "owner_confirm", handlerSource: "windDown",
      inputSchema: obj({ entityId: text, status: oneOf(["winding_down", "dissolved"]) }), outputSchema: charterSchema,
      wordedReceiptTemplate: "Signing powers retired. {{output.statusDisplay}}." },
    { name: "check_authority", title: "Check a power", description: "Current direct or delegated authority.",
      audience: "pov_actor", approvalPolicy: "auto", handlerSource: "checkAuthority",
      inputSchema: obj({ entityId: text, orgId: text, authority: power }),
      outputSchema: obj({ authorized: bool(), delegated: bool() }), wordedReceiptTemplate: "Authority held · {{output.authorized}}" },
  ],
  hooks: [{ event: "onEvent", eventFilter: "orgs.agenda_shift", hookId: "agenda_shift", priority: 0,
    minGranularity: "narrative", handlerSource: "shiftAgendas" }],
  viewSpecs: [
    { hostSlot: "wiki.entity.infobox", specId: "charter", title: "Charter",
      audiences: ["gm_steward", "author_horizon", "workshop_architect"],
      nodes: [
        { type: "KeyValueList", entries: [{ label: "Status", value: "Unknown" }, { label: "Offices", value: "None" }] },
        { type: "BadgeStrip", badges: [{ label: "Chartered offices", tooltip: "The roster includes delegated powers." }] },
      ], bindings: [roster("0.entries.0.value", "statusDisplay"), roster("0.entries.1.value", "rosterDisplay")] },
    { hostSlot: "cast.dossier.tab", specId: "offices", title: "Offices and powers",
      audiences: ["pov_actor", "gm_steward", "author_horizon"],
      nodes: [{ type: "KeyValueList", entries: [{ label: "Offices", value: "None" }, { label: "Powers", value: "None" }] }],
      bindings: [{ target: "0.entries.0.value", path: "seatsDisplay", componentId: "memberStanding" },
        { target: "0.entries.1.value", path: "powersDisplay", componentId: "memberStanding" }] },
    { hostSlot: "gm.desk.panel", specId: "governance", title: "Governance", audiences: ["gm_steward"],
      nodes: [
        { type: "KeyValueList", entries: [{ label: "Members", value: 0 }, { label: "Roster", value: "None" },
          { label: "Signatures required", value: 1 }] },
        { type: "VerbForm", title: "Assign an office", triggerLabel: "Assign an office", submitLabel: "Save appointment",
          verb: "assign_seat", inputSchemaRef: "bp.orgs.assign_seat", previewMode: "dry_run", audience: "gm_steward",
          fields: [{ key: "entityId", label: "Organization", kind: "text", required: true },
            { key: "seatId", label: "Office", kind: "text", required: true },
            { key: "holderEntityId", label: "Office holder", kind: "text", required: true },
            { key: "delegatedToEntityId", label: "Delegate", kind: "text" }] },
      ], bindings: [roster("0.entries.0.value", "memberCount"), roster("0.entries.1.value", "rosterDisplay"),
        roster("0.entries.2.value", "signatoryThreshold")] },
  ],
});
