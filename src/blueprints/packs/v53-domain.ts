// CORE §§9.2–9.3, 15.3–15.4 and UX §13.3. Workspace and pressure
// declarations are separate from the stored v2 bundle and its stable ID.
import { obj, type Schema } from "@earendil-works/pi-schema";
import type { AuthorityGrantKind } from "../../kernel/types";
import { text, type BlueprintVerbSpec } from "../sdk/schema";

export const OFFICE_AUTHORITY_GRANTS = [
  "treasury_spend", "fleet_dispatch", "property_access", "roster_assign", "policy_directive", "comms_broadcast",
] as const;
export type OfficeAuthorityGrant = typeof OFFICE_AUTHORITY_GRANTS[number];
export type V53WorkspaceAppId =
  | "atlas-maps" | "finances-holdings" | "fleet-transit" | "belongings-wardrobe"
  | "orgs-governance-people" | "character-vitality-endeavors" | "comms-broadcasts" | "caseboard-vows-calendar";

export const MAP_SCALES = ["world_region", "settlement_compound", "interior_floorplan", "vehicle_vessel_interior"] as const;
export const MAP_BACKINGS = ["vector_geometry", "illustrated_underlay", "geographic_tiles"] as const;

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
}

export interface PackV53Meta {
  readonly workspaceAppId: V53WorkspaceAppId;
  readonly suiteId: "material_economy" | "social_institutions" | "spatial_world" | "character_rules";
  readonly mapOverlayProjections: readonly MapOverlayProjection[];
  readonly pressureEmitters: readonly MaterialPressureDescriptor[];
  readonly epistemicLenses: readonly Lens[];
  readonly povAuthorityGrants: readonly OfficeAuthorityGrant[];
  readonly hostEngines: readonly ("WorkspaceShell" | "TransferAndSlotBoard" | "ClockAndTrackGrid" |
    "ThreadedChannelDeck" | "MapCanvas" | "GraphCanvas")[];
  readonly graph?: { readonly mode: "hierarchy" | "network" | "caseboard"; readonly tableId: string;
    readonly fromField: string; readonly toField: string; readonly labelField: string };
  readonly artifacts?: readonly { readonly archetype: "ReceiptLedger"; readonly artifactKind: string;
    readonly tableId: string; readonly fields: readonly string[] }[];
}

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
  return g.collectiveEntityId===group &&
    (!g.scopeEntityIds || g.scopeEntityIds.includes(group) || g.scopeEntityIds.includes(resource)) &&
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
