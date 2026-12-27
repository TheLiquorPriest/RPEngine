// CORE §§9.2–9.3, 15.3–15.4, 16.4 and UX §13.3. Domain metadata and
// guest helpers shared across the first-party catalog.
import { arr, num, obj, opt, type Schema } from "@earendil-works/pi-schema";
import type { AuthorityGrantKind } from "../../kernel/types";
import { text, type BlueprintVerbSpec } from "../sdk/schema";
import type { PackV54Declarations } from "../sdk/declarations";
export type { PackV54Declarations, PackStudioBindings } from "../sdk/declarations";
export type VerbAuthorityTargetResolver = NonNullable<BlueprintVerbSpec["authorityTargets"]>[number];

export const OFFICE_AUTHORITY_GRANTS = [
  "treasury_spend", "fleet_dispatch", "property_access", "roster_assign", "policy_directive", "comms_broadcast",
] as const;
export type OfficeAuthorityGrant = typeof OFFICE_AUTHORITY_GRANTS[number];
export type V53WorkspaceAppId =
  | "atlas-maps" | "finances-holdings" | "fleet-transit" | "belongings-wardrobe"
  | "orgs-governance-people" | "character-vitality-endeavors" | "comms-broadcasts" | "caseboard-vows-calendar";

export const MAP_SCALES = ["world_region", "settlement_compound", "interior_floorplan", "vehicle_vessel_interior"] as const;
export const MAP_BACKINGS = ["vector_geometry", "illustrated_underlay", "geographic_tiles"] as const;

// CORE §15.4. Keep metric poses separate from the projected, reader-scoped pin.
const readers = arr(text, { uniqueItems: true });
export const mapGeometry = obj({
  x: num(), y: num(), label: opt(text), detail: opt(text), visibleToEntityIds: opt(readers),
  entityId: opt(text), lastKnownBy: opt(readers),
});
export const mapGuestHelper = `
function mapPoint(point,label,scope) {
  if (!Number.isFinite(point?.x) || !Number.isFinite(point?.y)) return;
  return {x:point.x,y:point.y,label,detail:point.detail,...scope};
}
function placePoint(place,geometry,label) {
  const point=geometry ?? place.physicalParent?.pose?.posM;
  return mapPoint(point,geometry?.label ?? label,{
    entityId:geometry?.entityId ?? place.entityId,
    visibleToEntityIds:geometry?.visibleToEntityIds,lastKnownBy:geometry?.lastKnownBy,
  });
}
`;

export interface MapOverlayProjection {
  readonly layerId: string;
  readonly label: string;
  readonly tableId: string;
  readonly geometryField: string;
  readonly placeRefField?: string;
  readonly fogPolicy: "witnessed_only" | "last_known_turn" | "public_territory";
}

type Lens = MapOverlayProjection["fogPolicy"] | "presumed_self" | "presumed_still_there" | "bearer_access"
  | "active_office" | "personal" | "wound_band" | "comprehension";

// Mechanical facts for the cast-stakes.md renderer. Wording belongs to
// guidance. A private amount or an unobserved event is never a template.
export interface MaterialPressureDescriptor {
  readonly emitterId: string;
  readonly tableId: string;
  readonly lens: Lens;
  readonly templateKey: string;
  readonly fields: readonly string[];
  readonly actorField?: string;
  // Each condition must hold. A list matches any member. Field comparisons
  // require both values to be present on this same reader's record.
  readonly requires?: Readonly<Record<string, string | boolean | readonly string[] |
    { readonly minValue: number } | { readonly present: true } | { readonly equalsField: string }>>;
}

export type ArtifactContract = {
  readonly tableId: string;
} & ({
  readonly archetype: "MessageThread" | "PaperDocument" | "TransmissionLog" | "BroadcastClip" | "CaseExhibit";
  readonly witnessField: "visibleToEntityIds";
  readonly sourceField: "sourceArtifactId" | "sourceRef";
} | {
  readonly archetype: "ReceiptLedger";
  readonly witnessField?: "visibleToEntityIds";
  readonly sourceField?: "sourceArtifactId";
  readonly artifactKind: string;
  readonly fields: readonly string[];
});

export interface PackV53Meta {
  readonly v54?: PackV54Declarations;
  readonly declarations: PackV54Declarations;
  readonly workspaceAppId: V53WorkspaceAppId;
  readonly secondaryWorkspaceAppIds?: readonly V53WorkspaceAppId[];
  readonly suiteId: "material_economy" | "social_institutions" | "spatial_world" | "character_rules"
    | "properties" | "vitality" | "endeavors" | "communications" | "reputation" | "investigations" | "commitments";
  readonly artifactContracts: readonly ArtifactContract[];
  readonly artifacts?: readonly ArtifactContract[];
  readonly mapOverlayProjections: readonly MapOverlayProjection[];
  readonly pressureEmitters: readonly MaterialPressureDescriptor[];
  readonly epistemicLenses: readonly Lens[];
  readonly verbAuthority?: Readonly<Record<string, {
    readonly authorityGrant?: OfficeAuthorityGrant;
    readonly authorityTargets?: readonly {
      readonly arg: string;
      readonly tableId?: string;
      readonly blueprintId?: string;
    }[];
    // The SDK projects these resolvers onto the bundled verb's authorityTargets.
    readonly authorityTargetResolvers?: readonly VerbAuthorityTargetResolver[];
    readonly readOnlyInspection?: boolean;
  }>>;
  readonly povAuthorityGrants: readonly OfficeAuthorityGrant[];
  readonly hostEngines: readonly ("WorkspaceShell" | "TransferAndSlotBoard" | "ClockAndTrackGrid" |
    "ThreadedChannelDeck" | "MapCanvas" | "GraphCanvas")[];
  readonly graphCanvas?: {
    readonly mode: "hierarchy" | "network" | "caseboard";
    readonly tableId: string;
    readonly edgeTableId?: string;
    readonly fromField: string;
    readonly toField: string;
    readonly labelField: string;
    readonly polarityField?: string;
    readonly xField?: string;
    readonly yField?: string;
  };
}

// CORE §§9.1–2. sortNum is the next pending clock, with unscheduled rows
// last. Re-read the first pending row after writes. A host cursor is valid
// only within its original state sequence, never on the following tick.
export const tickGuestHelper = `
async function dueBatch(table,field,limit) {
  const filters = {ownerEntityId:event.entityId,statusKey:"active"};
  const page = await bp.query(table,{filters,sortBy:"sortNum",direction:"asc",limit});
  return page.items.map(row=>row.data).filter(item=>item[field] != null && item[field] <= clockMs);
}
async function firstDeadline(table,group) {
  const filters = {ownerEntityId:event.entityId,statusKey:"active"};
  if (group) filters.parentRecordId = group;
  const due = await bp.aggregate(table,{filters,field:"numB",aggregate:"min"});
  if (due == null) return;
  return (await bp.query(table,{filters:{...filters,numB:due},limit:1})).items[0].data;
}
`;

// CORE §9.2. Each continuation reads its position from the steward's
// committed master. A retry cannot name an arbitrary page of recipients.
export const recipientBatchGuestHelper = `
function recipientBatch(ids, start = 0) {
  const recipients = ids.slice(start, start + 40);
  const nextRecipientIndex = start + recipients.length;
  return {recipients,nextRecipientIndex,hasMore:nextRecipientIndex < ids.length};
}
`;

// The invocation boundary binds actorId to the active POV. Other party,
// instrument and destination selectors are never accepted as the signer.
export function povVerb(name: string, title: string, description: string, fields: Parameters<typeof obj>[0],
  outputSchema: Schema, publicVerb = false): BlueprintVerbSpec {
  return { name, title, description, audience: "pov_actor", approvalPolicy: "auto", public: publicVerb,
    inputSchema: obj({ ...fields, actorId: text }), outputSchema,
    handlerSource: "async (input, bp) => " + name + "(input.args)" };
}

// No v52 grant exclusively represented fleet dispatch. In particular, an
// officer who could issue policy does not thereby gain the use of vehicles.
const legacyGrants = {
  treasury_spend: "disburse_up_to", property_access: "enter_restricted_place",
  roster_assign: "hire_or_dismiss", policy_directive: "command", comms_broadcast: "speak_for",
} satisfies Partial<Record<OfficeAuthorityGrant, AuthorityGrantKind>>;

// The kernel cursor resolves holds_office_in at the pinned world clock,
// including revocation and expiry. Never trust grants on invocation args.
export const officeAuthorityGuestHelper = `
const legacyOfficeKinds = ${JSON.stringify(legacyGrants)};
function grantsPower(g,kind) {
  return g.kind===kind || (legacyOfficeKinds[kind]!==undefined && g.kind===legacyOfficeKinds[kind]);
}
function appliesTo(g,group,resource,amount,currency) {
  const resources=Array.isArray(resource) ? resource : [resource];
  return g.collectiveEntityId===group &&
    (!g.scopeEntityIds || g.scopeEntityIds.includes(group) || resources.some(id=>g.scopeEntityIds.includes(id))) &&
    (g.currency==null || g.currency===currency) &&
    (g.capMinorUnits==null || (Number.isSafeInteger(amount) && amount>=0 && amount<=g.capMinorUnits));
}
async function* officeGrants(actorId) {
  let cursor;
  do {
    const page=await bp.authorityGrants(actorId,{cursor,limit:50});
    yield* page.items;
    cursor=page.nextCursor;
  } while (cursor);
}
async function holdsOfficeIn(actorId,group,kind,resource,amount,currency) {
  if (!group) return false;
  for await (const grant of officeGrants(actorId))
    if (grantsPower(grant,kind) && appliesTo(grant,group,resource,amount,currency)) return true;
  return false;
}
async function requireAuthority(actorId,owner,kind,resource,amount,currency) {
  if (actorId!==owner && !await holdsOfficeIn(actorId,owner,kind,resource,amount,currency))
    throw Error("You do not have permission for this action.");
}
`;
