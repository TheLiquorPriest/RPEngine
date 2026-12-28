// CORE chs. 2–9 and API chs. 1–8. Browser-safe shared contracts and their compiled Pi validators.
import { arr, bigint, bool, compile, int, lit, map, nullable, num, obj, oneOf, opt, str,
  union, unknown, type Schema, type Static } from "@earendil-works/pi-schema";

const seq = int({ minimum: 0 });
const fraction = num({ minimum: 0, maximum: 1 });
const nonnegative = num({ minimum: 0 });
const positions = obj({ x: num(), y: num(), z: num() });
const outlet: Schema<`OUTLET:${string}`> = { type: "string", pattern: "^OUTLET:" };

export const ontologicalLayerSchema = oneOf([1, 2, 3, 4]);
export type OntologicalLayer = Static<typeof ontologicalLayerSchema>;
export const epistemicConfidenceSchema = oneOf(["verified_canon", "character_testimony", "rumor_chain", "unresolved_contradiction"]);
export type EpistemicConfidence = Static<typeof epistemicConfidenceSchema>;
export const realityIdSchema = str();
export type RealityId = Static<typeof realityIdSchema>;
export const crossRealityPortalKindSchema = oneOf(["dimensional", "temporal", "dream", "astral"]);
export type CrossRealityPortalKind = Static<typeof crossRealityPortalKindSchema>;
export const entityKindSchema = oneOf(["person", "place", "item", "container", "vehicle", "collective",
  "parcel", "phenomenon"]);
export type EntityKind = Static<typeof entityKindSchema>;
export const characterGenderSchema = oneOf(["male", "female"]);
export type CharacterGender = "male" | "female";
export function derivePronouns(gender: CharacterGender): { subj: string; obj: string; poss: string; refl: string } {
  return gender === "female" ? { subj: "she", obj: "her", poss: "her", refl: "herself" }
    : { subj: "he", obj: "him", poss: "his", refl: "himself" };
}
export function normalizeCharacterGender(rawGender?: unknown, legacyPronouns?: unknown): CharacterGender {
  if (typeof rawGender === "string" && rawGender.trim().toLowerCase() === "female") return "female";
  if (legacyPronouns && typeof legacyPronouns === "object") {
    const { subj, obj } = legacyPronouns as { subj?: unknown; obj?: unknown };
    if ([subj, obj].some(v => typeof v === "string" && /^(?:she|her)$/i.test(v))) return "female";
  }
  return "male";
}
export const entityStandingSchema = oneOf(["provisional", "established", "canon", "retired"]);
export type EntityStanding = Static<typeof entityStandingSchema>;
export const sensoryClaritySchema = oneOf(["clear", "muffled", "visual_only", "indistinct", "inaudible"]);
export type SensoryClarity = Static<typeof sensoryClaritySchema>;
export const clockRegimeSchema = oneOf(["micro_beat", "scene", "downtime", "macro_epoch"]);
export type ClockRegime = Static<typeof clockRegimeSchema>;
export const blueprintGranularitySchema = oneOf(["off", "narrative", "detailed", "simulation"]);
export type BlueprintGranularity = Static<typeof blueprintGranularitySchema>;
export const ruleBindingPolicySchema = oneOf(["log_and_reconcile", "hard_stop_before_release"]);
export type RuleBindingPolicy = Static<typeof ruleBindingPolicySchema>;
export const memoryRetentionSchema = oneOf(["ephemeral", "scar", "oath", "secret"]);
export type MemoryRetention = Static<typeof memoryRetentionSchema>;
export const memoryFidelitySchema = oneOf(["vivid", "settled", "faded", "warped"]);
export type MemoryFidelity = Static<typeof memoryFidelitySchema>;
export const memoryConfidenceSchema = oneOf(["certain", "suspects", "rationalizing"]);
export type MemoryConfidence = Static<typeof memoryConfidenceSchema>;
export const turnWorkflowKindSchema = oneOf(["line", "scene", "production", "skip", "ruling"]);
export type TurnWorkflowKind = Static<typeof turnWorkflowKindSchema>;
export const beatExecutionModeSchema = oneOf(["told", "asked", "campfire", "tabletop", "ruled"]);
export type BeatExecutionMode = Static<typeof beatExecutionModeSchema>;
export const pacingPolicySchema = oneOf(["reply_first_stream_early", "full_table_before_release"]);
export type PacingPolicy = Static<typeof pacingPolicySchema>;
export const pacingPostureSchema = oneOf(["adaptive","unhurried","taut"]);
export type PacingPosture = Static<typeof pacingPostureSchema>;
export const thresholdClassSchema = oneOf(["lived","elastic","transit"]);
export type ThresholdClass = Static<typeof thresholdClassSchema>;
export const storySourceModeSchema = oneOf(["everyone", "replies"]);
export type StorySourceMode = Static<typeof storySourceModeSchema>;
export const newestInputModeSchema = oneOf(["normal", "directive", "leave_out"]);
export type NewestInputMode = Static<typeof newestInputModeSchema>;
export const swipeModeSchema = oneOf(["another_telling", "afresh"]);
export type SwipeMode = Static<typeof swipeModeSchema>;
export const secondaryKeyLogicSchema = oneOf(["AND_ANY", "AND_ALL", "NOT_ANY", "NOT_ALL"]);
export type SecondaryKeyLogic = Static<typeof secondaryKeyLogicSchema>;
export const blueprintAudienceSchema = oneOf(["pov_actor", "gm_steward", "author_horizon", "workshop_architect"]);
export type BlueprintAudience = Static<typeof blueprintAudienceSchema>;
export const viewSpecHostSlotSchema = oneOf(["play.pov.folio", "cast.dossier.tab", "wiki.entity.infobox", "world.atlas.lens", "gm.desk.panel", "timeline.receipt.card"]);
export type ViewSpecHostSlot = Static<typeof viewSpecHostSlotSchema>;
export const worldSurfaceVoiceSchema = oneOf(["parchment", "arcane", "editorial", "noir"]);
export type WorldSurfaceVoice = Static<typeof worldSurfaceVoiceSchema>;
export const surfaceModeSchema = oneOf(["light", "dark"]);
export type SurfaceMode = Static<typeof surfaceModeSchema>;
export const seatTierSchema = oneOf(["principal", "supporting", "extra", "parked"]);
export type SeatTier = Static<typeof seatTierSchema>;
export const understudyModeSchema = oneOf(["off", "mind", "spirit", "free"]);
export type UnderstudyMode = Static<typeof understudyModeSchema>;
export const turnSituationSchema = oneOf(["new", "line", "scene", "production", "skip", "ruling",
  "swipe", "revise", "continue", "prefill", "impersonate", "edited",
  "earlier", "delete", "unplayed", "group", "request", "no-premise",
  "base-older", "growth"]);
export type TurnSituation = Static<typeof turnSituationSchema>;
export const seatRoleSchema = oneOf(["Author", "Co-Writer", "GM", "Co-GM", "Narrator", "Editor",
  "Keeper", "Clerk", "Stage Director", "Referee", "Principal Character", "Ensemble",
  "Understudy", "Assistant", "Workshop Architect", "Corpus Excavator"]);
export type SeatRole = Static<typeof seatRoleSchema>;
export const macroSurfaceSchema = oneOf(["markdown_prose", "plain_text", "viewspec_label"]);
export type MacroSurface = Static<typeof macroSurfaceSchema>;
export const apiErrorCodeSchema = oneOf(["auth_required", "effort_locked", "seat_forbidden", "membrane_forbidden", "veil_locked", "owner_consent_required", "not_found",
  "head_seq_conflict", "blueprint_unique_key_conflict", "branch_job_active", "protected_unknown_locked", "conflicts_unresolved", "blueprint_budget_fault", "schema_invalid", "provider_policy_refusal",
  "seat_fault", "player_agency_violation", "ref_restrict_conflict", "swipe_causal_conflict", "schema_rollback_requires_backup",
  "conservation_undo_conflict", "referential_closure_conflict", "target_changed", "already_answered", "already_delivered",
  "turn_lead_stop_confirm_required", "outline_free_workflow", "workflow_obligation_pending", "movement_not_ready",
  "missing_reconciliation_unit", "promise_epoch_conflict", "promise_state_conflict", "line_review_required",
  "promise_dependency_conflict", "promise_canon_conflict", "promise_posting_conflict", "missing_promise_delivery",
  "line_scene_required", "draft_unapproved", "invalid_artifact", "auto_mend_unavailable",
  "missing_revision", "confirmation_required", "page_too_large",
  "invalid_workflow", "invalid_skip_span", "invalid_promise", "missing_outline", "empty_reply", "missing_outcomes",
  "missing_turn_checkpoint", "claim_schema_unavailable", "internal_fault"]);
export type ApiErrorCode = Static<typeof apiErrorCodeSchema>;
export const principalKindSchema = oneOf(["owner", "seat_player", "hud_companion"]);
export type PrincipalKind = Static<typeof principalKindSchema>;

// CORE §§3.3, 5.1, 6.3, 8.2–8.3 and 9.2. Infer wire types from the same schema used for validation.
type Immutable<T> = { readonly [K in keyof T]: Immutable<T[K]> };
const name = str({ minLength: 1 });
const ids = arr(name);
export function normalizeSeatTier(value: unknown): SeatTier {
  if (value === "ensemble_member") return "supporting";
  if (!kernelValidators.seatTier.check(value)) throw new TypeError("Invalid seat tier");
  return value;
}
export const portrayalModeSchema = oneOf(["dedicated_agent", "ensemble_group", "direct_authorial", "post_release_agent"]);
export type PortrayalMode = Static<typeof portrayalModeSchema>;
export const horizonTierSchema = oneOf(["turn", "short", "medium", "long"]);
export type HorizonTier = Static<typeof horizonTierSchema>;
export const offscreenSpecSchema = obj({
  actorIds: arr(name, { minItems: 1 }), placeId: opt(name), stakesSummary: name, maxExchanges: opt(int({minimum:1})),
});
export type OffscreenSpec = Immutable<Static<typeof offscreenSpecSchema>>;
export interface DiegeticArtifactRecord {
  worldId: string; branchId: string; realityId: string; artifactId: string; stateSeq: number;
  archetype: string; blueprintId?: string; artifactKind?: string; title: string; medium: string;
  placeId?: string; containerEntityId?: string; senderEntityId?: string; visibleToEntityIds: readonly string[];
  concealed: boolean; payload: Readonly<Record<string, unknown>>; tombstoned: boolean; createdAt: number;
}
const uuid = str({ pattern: "^[A-Fa-f0-9]{8}-[A-Fa-f0-9]{4}-[A-Fa-f0-9]{4}-[A-Fa-f0-9]{4}-[A-Fa-f0-9]{12}$" });
export const postureModeSchema = oneOf(["solo_play", "vtt_table", "book_showrun", "world_forge"]);
export type PostureMode = Static<typeof postureModeSchema>;
export const vttTurnModeSchema = oneOf(["free_form", "turn_order", "simultaneous_collect"]);
export type VttTurnMode = Static<typeof vttTurnModeSchema>;
export const beatMembraneAclSchema = obj({ visibility: oneOf(["public", "restricted"]), knownSeatIds: ids });
export type BeatMembraneAcl = Immutable<Static<typeof beatMembraneAclSchema>>;
export const spatialGeometryModeSchema = oneOf(["metric_grid", "hex_grid", "node_route_map"]);
export type SpatialGeometryMode = Static<typeof spatialGeometryModeSchema>;
export const viewSpecWorkspaceArchetypeSchema = oneOf(["ledger", "constellation", "dossier", "spatial_overlay", "timeline", "board"]);
export type ViewSpecWorkspaceArchetype = Static<typeof viewSpecWorkspaceArchetypeSchema>;
export type CollectiveKind = "household" | "family" | "party" | "crew" | "company" | "holding" | "trust" | "guild" |
  "faction" | "institution" | "court" | (string & {});
export const collectiveKindSchema: Schema<CollectiveKind> = name;
export const collectiveMetaSchema = obj({ collectiveKind: collectiveKindSchema, parentCollectiveId: opt(name) });
export type CanonicalRelationType = "member_of" | "holds_office_in" | "legal_owner" | "presumed_owner" |
  "held_in_trust_for" | "home_place" | "borrowed_from" | "parent_of" | "spouse_of" | "leased_to" |
  "granted_use" | "wiki_ref" | (string & {});
export const canonicalRelationTypeSchema: Schema<CanonicalRelationType> = name;
export const authorityGrantKindSchema = oneOf(["disburse_up_to", "hire_or_dismiss", "enter_restricted_place",
  "speak_for", "inspect_ledgers", "vote", "proxy", "command", "executor",
  "treasury_spend", "fleet_dispatch", "property_access", "roster_assign", "policy_directive", "comms_broadcast"]);
export type AuthorityGrantKind = Static<typeof authorityGrantKindSchema>;
export const authorityGrantSchema = obj({ kind: authorityGrantKindSchema, scopeEntityIds: opt(ids),
  capMinorUnits: opt(seq), currency: opt(name), note: opt(str()) });
export type AuthorityGrant = Immutable<Static<typeof authorityGrantSchema>>;
export function normalizeAuthorityGrant(grant: AuthorityGrant | AuthorityGrantKind): AuthorityGrant;
export function normalizeAuthorityGrant(grant: AuthorityGrant | string): Omit<AuthorityGrant,"kind"> & { readonly kind: string };
export function normalizeAuthorityGrant(grant: AuthorityGrant | string) {
  return typeof grant === "string" ? { kind: grant } : grant;
}
export function matchesAuthorityGrant(envelope: Pick<CompetenceEnvelope, "authorityGrants"> | undefined,
  kind: string, scopeEntityId?: string): boolean {
  return !!envelope?.authorityGrants.some(grant => {
    const g = normalizeAuthorityGrant(grant);
    return g.kind === kind && (g.scopeEntityIds == null ||
      scopeEntityId !== undefined && g.scopeEntityIds.includes(scopeEntityId));
  });
}

export const episodeModeSchema = oneOf(["witnessed", "overheard", "told_by", "rumor", "dreamed", "ingested"]);
export type EpisodeMode = Static<typeof episodeModeSchema>;
export const episodeRetentionSchema = oneOf(["ephemeral", "standard", "scar", "oath", "secret"]);
export type EpisodeRetention = Static<typeof episodeRetentionSchema>;
export const retconDispositionSchema = oneOf(["aligned", "excised", "permitted_character_error"]);
export type RetconDisposition = Static<typeof retconDispositionSchema>;
const mindScope = { worldId: name, branchId: name, actorId: name, stateSeq: seq };
const datedMind = { ...mindScope, realityId: name, literaryTurnSeq: nullable(seq), retconFenceId: opt(name),
  retconDisposition: opt(retconDispositionSchema), rootClaimId: opt(name) };
export const castEpisodeSchema = obj({
  enactedBySelf: opt(bool()), portrayalMode: opt(portrayalModeSchema), sourceArtifactId: opt(name),
  ...datedMind, episodeId: uuid, undated: bool(), worldClockMs: num(), mode: episodeModeSchema, rumorHops: seq,
  sourceActorId: opt(name), sourceEpisodeId: opt(uuid), sourceReceiptIds: arr(uuid), summaryMd: str(), agendaLens: str(),
  emotionalCharge: fraction, sensoryFidelity: oneOf(["vivid", "settled", "faded", "muffled", "visual_only"]),
  retention: episodeRetentionSchema, entityRefs: ids, placeId: opt(name), struckAtStateSeq: opt(seq),
  inferredByUnderstudy: opt(bool()),
});
export type CastEpisode = Immutable<Static<typeof castEpisodeSchema>>;
export const beliefSubjectKindSchema = oneOf(["person", "collective", "place", "item", "wiki"]);
export type BeliefSubjectKind = Static<typeof beliefSubjectKindSchema>;
export const beliefStanceSchema = oneOf(["certain", "suspects", "rationalizing", "conflicted", "doubts", "dismisses", "deceived"]);
export type BeliefStance = Static<typeof beliefStanceSchema>;
export const beliefEpistemicModeSchema = oneOf(["firsthand", "hearsay", "testimony", "authored_stance", "inferred", "dreamed", "rationalized"]);
export type BeliefEpistemicMode = Static<typeof beliefEpistemicModeSchema>;
export const castBeliefRevisionSchema = obj({
  ...datedMind, beliefRevId: uuid, subjectKind: beliefSubjectKindSchema, subjectId: name, claimFacet: name,
  stance: beliefStanceSchema, claimMd: str(), confidenceBps: int({ minimum: 0, maximum: 10000 }),
  epistemicMode: beliefEpistemicModeSchema, supportingEpisodeIds: arr(uuid), derivedFromBeliefRevIds: arr(uuid),
  warpedFromBeliefRevId: opt(uuid), contradictsRefs: ids, divergenceNote: opt(str()), deleted: bool(),
});
export type CastBeliefRevision = Immutable<Static<typeof castBeliefRevisionSchema>>;
export const playerPersonaFields = { observableIdentity: str(), privateBackstory: str(),
  outlets: arr(obj({ name, audience: oneOf(["public", "company", "self"]), content: str() })) };
export const playerPersonaSchema = obj(playerPersonaFields);
export type PlayerPersona = Immutable<Static<typeof playerPersonaSchema>>;

export const wikiEpistemicTierSchema = oneOf(["objective_truth", "meta_secret", "shared_belief", "character_perspective"]);
export type WikiEpistemicTier = Static<typeof wikiEpistemicTierSchema>;
export const tier2BackstageSubfacetSchema = oneOf(["atmosphere_voice", "unreviewed_import_quarantine", "locked_mystery_twist"]);
export type Tier2BackstageSubfacet = Static<typeof tier2BackstageSubfacetSchema>;
export const retconFenceSchema = obj({ fenceId: name, supersededClaim: name, canonicalTruth: name, effectiveTurnSeq: seq,
  visibility: oneOf(["public_continuity", "behind_curtain"]), entityRefs: ids, revId: name, retracted: opt(bool()) });
export type RetconFence = Immutable<Static<typeof retconFenceSchema>>;
export const tier3SharedBeliefScopeSchema = obj({ scopeKind: oneOf(["everyone", "place", "collective", "origin_lens"]),
  placeIds: opt(ids), collectiveIds: opt(ids), originLensIds: opt(ids) });
export type Tier3SharedBeliefScope = Immutable<Static<typeof tier3SharedBeliefScopeSchema>>;
export const nativePresencePolicySchema = oneOf(["always_active", "when_connected_to_scene", "reference_only"]);
export type NativePresencePolicy = Static<typeof nativePresencePolicySchema>;
export const nativeCanonActivationSchema = obj({ salienceRank: opt(int({ minimum: 1, maximum: 1000 })), presencePolicy: nativePresencePolicySchema, paused: opt(bool()), boundEntityIds: ids,
  customKeywordRule: opt(obj({ matchMode: oneOf(["any", "all", "re2"]), terms: arr(name, { minItems: 1 }),
    caseSensitive: bool(), wholeWord: bool() })), vectorSemanticEnabled: bool(),
  audienceLayers: arr(oneOf(["company", "narrator", "gm", "public_cast"])) });
export type NativeCanonActivation = Immutable<Static<typeof nativeCanonActivationSchema>>;
export const legacyTriggerFacetReadOnlySchema = obj({ readOnlyMigrationFacet: lit(true), retired: bool(), memberCollectionIds: opt(ids),
  fallbackOnlyWhenUnbound: bool(), primaryKeys: arr(str()), secondaryKeys: opt(arr(str())), selective: bool(),
  selectiveLogic: secondaryKeyLogicSchema, useProbability: bool(), probability: fraction, stickyTurns: opt(seq),
  cooldownTurns: opt(seq), delayTurns: opt(seq), excludeGreeting: bool(), useRegex: bool(), outletName: opt(str()),
  priority: opt(num()), orderValue: opt(num()), scanDepthMessages: opt(seq), preventRecursion: opt(bool()),
  excludeRecursion: opt(bool()), delayUntilRecursion: opt(bool()), outletOnly: opt(bool()),
  inclusionGroup: opt(obj({ groupId: name, weight: nonnegative, priority: num(), groupOverride: bool() })) });
export type LegacyTriggerFacetReadOnly = Immutable<Static<typeof legacyTriggerFacetReadOnlySchema>>;

export const tier3GrowthProposalSchema = obj({
  proposalId: str(), actorId: str(), proposedAtTurnSeq: seq,
  field: oneOf(["conviction", "trauma", "reflex", "voice_shift", "standing_shift"]),
  proposedText: str(), supportingMemoryIds: arr(str()),
  status: oneOf(["pending", "accepted", "struck"]), decidedAtTurnSeq: opt(seq),
  decisionReason: opt(str()),
});
export type Tier3GrowthProposal = Immutable<Static<typeof tier3GrowthProposalSchema>>;

export interface PortalPermeability {
  readonly traversal: {
    state: "open" | "closed" | "locked" | "barred" | "sealed";
    concealed?: boolean;
    visibleToEntityIds?: readonly string[];
    clearanceM?: number;
    keyEntityIds?: readonly string[];
    requiredAuthorityGrant?: AuthorityGrantKind;
  };
  readonly visual: {
    state: "clear" | "tinted" | "obscured" | "opaque";
    ambientLux?: number;
    lineOfSightMaxM?: number;
  };
  readonly acoustic: { attenuationDb: number };
}
export const portalPermeabilitySchema: Schema<PortalPermeability> = obj({
  traversal: obj({
    state: oneOf(["open", "closed", "locked", "barred", "sealed"]), clearanceM: opt(nonnegative),
    concealed: opt(bool()), visibleToEntityIds: opt(ids),
    keyEntityIds: opt(arr(str())), requiredAuthorityGrant: opt(authorityGrantKindSchema),
  }),
  visual: obj({
    state: oneOf(["clear", "tinted", "obscured", "opaque"]), ambientLux: opt(nonnegative),
    lineOfSightMaxM: opt(nonnegative),
  }),
  acoustic: obj({ attenuationDb: nonnegative }),
});

export const lockTierSchema = oneOf(["cast_improv_lock", "hard_mystery_lock"]);
export type LockTier = Static<typeof lockTierSchema>;
export interface ProtectedUnknownLock {
  readonly lockTier?: LockTier;
  readonly lockId: string;
  readonly worldId: string;
  readonly branchId: string | null;
  readonly subject: string;
  readonly scopeTags: readonly string[];
  readonly forbiddenResolutionClaims: readonly string[];
  readonly lockedBy: "owner" | "ingestion" | "author_ruling";
  readonly status: "locked" | "released";
  readonly releasedAtStateSeq?: number;
  readonly releasedAtTurnSeq?: number;
}
export const protectedUnknownLockSchema: Schema<ProtectedUnknownLock> = obj({
  lockTier: opt(lockTierSchema), lockId: str(), worldId: str(), branchId: nullable(str()), subject: str(), scopeTags: arr(str()),
  forbiddenResolutionClaims: arr(str()), lockedBy: oneOf(["owner", "ingestion", "author_ruling"]),
  status: oneOf(["locked", "released"]), releasedAtStateSeq: opt(seq), releasedAtTurnSeq: opt(seq),
});

export interface RealityHeader {
  readonly worldId: string;
  readonly branchId: string;
  readonly realityId: RealityId;
  readonly label: string;
  readonly sourceKind: "world_revision" | "turn_snapshot_copy" | "blank_pocket";
  readonly sourceWorldId: string;
  readonly sourceRevisionId?: string;
  readonly sourceTurnSeq?: number;
  readonly clockEpochMs: number;
  readonly clockRateRatio: number;
  readonly activeScene: boolean;
  readonly linkedWorldId?: string;
}
export const realityHeaderSchema: Schema<RealityHeader> = obj({
  worldId: str(), branchId: str(), realityId: realityIdSchema, label: str(),
  sourceKind: oneOf(["world_revision", "turn_snapshot_copy", "blank_pocket"]), sourceWorldId: str(),
  sourceRevisionId: opt(str()), sourceTurnSeq: opt(seq), clockEpochMs: num(),
  clockRateRatio: nonnegative, activeScene: bool(), linkedWorldId: opt(str()),
});

export interface CrossRealityPortal {
  readonly portalId: string;
  readonly fromRealityId: RealityId;
  readonly fromPlaceId: string;
  readonly toRealityId: RealityId;
  readonly toPlaceId: string;
  readonly kind: CrossRealityPortalKind;
  readonly bidirectional: boolean;
  readonly permeability: PortalPermeability;
  readonly transitRuleBlueprint?: string;
}
export const crossRealityPortalSchema: Schema<CrossRealityPortal> = obj({
  portalId: str(), fromRealityId: realityIdSchema, fromPlaceId: str(), toRealityId: realityIdSchema,
  toPlaceId: str(), kind: crossRealityPortalKindSchema, bidirectional: bool(),
  permeability: portalPermeabilitySchema, transitRuleBlueprint: opt(str()),
});

export interface EraAlias {
  readonly alias: string;
  readonly kind: "birth_name" | "chosen_name" | "title" | "nickname" | "cover_identity" | "handle";
  readonly validFromClockMs?: number;
  readonly validUntilClockMs?: number;
  readonly knownByScope: "public" | "collective" | "named_seats" | "secret";
  readonly knownByCollectiveIds?: readonly string[];
  readonly knownBySeatIds?: readonly string[];
}
export const eraAliasSchema: Schema<EraAlias> = obj({
  alias: str(),
  kind: oneOf(["birth_name", "chosen_name", "title", "nickname", "cover_identity", "handle"]),
  validFromClockMs: opt(num()), validUntilClockMs: opt(num()),
  knownByScope: oneOf(["public", "collective", "named_seats", "secret"]), knownByCollectiveIds: opt(ids), knownBySeatIds: opt(arr(str())),
});

export interface KernelEntity {
  readonly entityId: string;
  readonly kind: EntityKind;
  readonly canonicalName: string;
  readonly humanHandle?: string;
  readonly aliases: readonly EraAlias[];
  readonly gender?: CharacterGender;
  readonly speakerColor?: string;
  readonly voiceStyleTag?: string;
  readonly standing: EntityStanding;
  readonly collectiveMeta?: Immutable<Static<typeof collectiveMetaSchema>>;
  readonly isPublicBaseline?: boolean;
  readonly createdAtStateSeq?: number;
  readonly originBlueprintId?: string;
  readonly aliveOrIntact: boolean;
  readonly createdAtTurnSeq: number;
}
export const kernelEntitySchema: Schema<KernelEntity> = obj({
  entityId: str(), kind: entityKindSchema, canonicalName: str(), humanHandle: opt(str()),
  aliases: arr(eraAliasSchema), gender: opt(characterGenderSchema),
  speakerColor: opt(str()), voiceStyleTag: opt(str()), standing: entityStandingSchema,
  collectiveMeta: opt(collectiveMetaSchema), isPublicBaseline: opt(bool()), createdAtStateSeq: opt(seq),
  originBlueprintId: opt(str()), aliveOrIntact: bool(), createdAtTurnSeq: seq,
});

export interface KernelRelation {
  readonly relationId: string;
  readonly type: CanonicalRelationType;
  readonly fromEntityId: string;
  readonly toEntityId: string;
  readonly attributes: Readonly<Record<string, unknown>>;
  readonly validFromClockMs: number;
  readonly validUntilClockMs?: number;
  readonly visibility: "public" | "restricted" | "secret";
}
export const kernelRelationSchema: Schema<KernelRelation> = obj({
  relationId: name, type: canonicalRelationTypeSchema, fromEntityId: str(), toEntityId: str(), attributes: map(unknown()),
  validFromClockMs: num(), validUntilClockMs: opt(num()),
  visibility: oneOf(["public", "restricted", "secret"]),
});

export interface Pose {
  readonly realityId: RealityId;
  readonly placeId: string;
  readonly anchorZone?: string;
  readonly posM?: { x: number; y: number; z: number };
  readonly footprintM?: { w: number; d: number; h?: number };
  readonly posture?: "standing" | "seated" | "prone" | "kneeling" | "ear_to_door" | "crouched" | "asleep" | "mounted";
  readonly facingDeg?: number;
  readonly placementSource?: "authored" | "live_play" | "inferred_from_turn_597";
}
export const poseSchema: Schema<Pose> = obj({
  realityId: realityIdSchema, placeId: str(), anchorZone: opt(str()), posM: opt(positions),
  footprintM: opt(obj({ w: num(), d: num(), h: opt(num()) })),
  posture: opt(oneOf(["standing", "seated", "prone", "kneeling", "ear_to_door", "crouched", "asleep", "mounted"])),
  facingDeg: opt(num()), placementSource: opt(oneOf(["authored", "live_play", "inferred_from_turn_597"])),
});

export type PhysicalParentEdge =
  | { readonly mode: "at_place"; readonly pose: Pose }
  | { readonly mode: "inside"; readonly parentEntityId: string; readonly slot?: string }
  | { readonly mode: "upon"; readonly surfaceEntityId: string; readonly offsetM?: { x: number; y: number; z: number } }
  | { readonly mode: "part_of"; readonly hostEntityId: string; readonly mountPoint?: string };
export const physicalParentEdgeSchema: Schema<PhysicalParentEdge> = union([
  obj({ mode: lit("at_place"), pose: poseSchema }),
  obj({ mode: lit("inside"), parentEntityId: str(), slot: opt(str()) }),
  obj({
    mode: lit("upon"), surfaceEntityId: str(), offsetM: opt(positions),
  }),
  obj({
    mode: lit("part_of"), hostEntityId: str(), mountPoint: opt(str()),
  }),
]);

export interface PhysicalScalars {
  readonly massKg?: number;
  readonly volumeL?: number;
  readonly dimensionsM?: { l: number; w: number; h: number };
  readonly quantity: number;
  readonly stackable: boolean;
}
export const physicalScalarsSchema: Schema<PhysicalScalars> = obj({
  massKg: opt(nonnegative), volumeL: opt(nonnegative),
  dimensionsM: opt(obj({ l: num(), w: num(), h: num() })), quantity: nonnegative, stackable: bool(),
});

export interface CompetenceEnvelope {
  readonly entityId: string;
  readonly backgroundLensIds: readonly string[];
  readonly domains: Readonly<Record<string, {
    tier: "untrained" | "novice" | "competent" | "practitioner" | "expert" | "master";
    basis: string;
    source: "tier0_bio" | "blueprint";
    blueprintId?: string;
  }>>;
  readonly hardLimitations: readonly string[];
  readonly conditions?: readonly string[];
  readonly authorityGrants: readonly (AuthorityGrant | string)[];
}
export const competenceDomainSchema = obj({
    tier: oneOf(["untrained", "novice", "competent", "practitioner", "expert", "master"]), basis: str(),
    source: oneOf(["tier0_bio", "blueprint"]), blueprintId: opt(str()),
  });
export const competenceEnvelopeSchema: Schema<CompetenceEnvelope> = obj({
  entityId: str(), backgroundLensIds: arr(str()),
  domains: map(competenceDomainSchema),
  hardLimitations: arr(str()), conditions: opt(arr(str())), authorityGrants: arr(union([authorityGrantSchema, name])),
});

export interface SovereigntyProfile {
  readonly master: number;
  readonly domainOverrides?: {
    epistemicsAndMemory?: number;
    physicalAndEconomicConsequence?: number;
    coincidenceAndTiming?: number;
    logisticalPacing?: number;
  };
  readonly temporaryScope?: {
    kind: "scene" | "epoch_run";
    profileOverride: number;
    expiresAtEvent: "scene_end" | "epoch_complete";
  };
}
export const sovereigntyProfileSchema: Schema<SovereigntyProfile> = obj({
  master: fraction,
  domainOverrides: opt(obj({
    epistemicsAndMemory: opt(fraction), physicalAndEconomicConsequence: opt(fraction),
    coincidenceAndTiming: opt(fraction), logisticalPacing: opt(fraction),
  })),
  temporaryScope: opt(obj({
    kind: oneOf(["scene", "epoch_run"]), profileOverride: fraction,
    expiresAtEvent: oneOf(["scene_end", "epoch_complete"]),
  })),
});

export interface MacroEvalContext {
  readonly worldId: string;
  readonly branchId: string;
  readonly realityId: RealityId;
  readonly asOfTurnSeq: number;
  readonly viewerSeatId: string;
  readonly viewerRole: SeatRole;
  readonly veilState: "down" | "open";
  readonly cacheZone?: 0 | 1 | 2 | 3;
  readonly surface: MacroSurface;
  readonly prngSeed: bigint;
  readonly maxDepth: 8;
}
export const macroEvalContextSchema: Schema<MacroEvalContext> = obj({
  worldId: str(), branchId: str(), realityId: realityIdSchema, asOfTurnSeq: seq, viewerSeatId: str(),
  viewerRole: seatRoleSchema, veilState: oneOf(["down", "open"]), cacheZone: opt(oneOf([0, 1, 2, 3])),
  surface: macroSurfaceSchema, prngSeed: bigint(), maxDepth: lit(8),
});

export const cognitiveProvenanceSchema = obj({
  sourceReceiptIds: arr(str()),
  syntheticOrigin: opt(oneOf(["inference", "rationalization", "dream", "migrated_v4", "ingested_testimony"])),
  agendaLens: str(),
  epistemicChain: obj({
    mode: oneOf(["firsthand", "heard", "rumor", "inferred"]), hops: seq, sourceSeatId: opt(str()),
  }),
  fidelityState: memoryFidelitySchema, confidence: memoryConfidenceSchema,
  warpedFrom: opt(obj({ priorText: str(), warpedAtTurnSeq: seq, driftReason: str() })),
});
export type CognitiveProvenance = Immutable<Static<typeof cognitiveProvenanceSchema>>;

const slotFields = {
  slotId: str(), slotIndex: opt(int({ minimum: 1, maximum: 12 })),
  text: str(), sourceBlueprintId: opt(str()), updatedAtTurnSeq: seq,
};
const slotKinds=["scene_read","active_want","acute_fear","unspoken_subtext","material_pressure"] as const;
export const tier1WorkingSlotSchema = union([
  obj({ ...slotFields, kind:oneOf(slotKinds) }),
  obj({ ...slotFields, kind:lit("active_plan"), because:name }),
]);
// Existing v52 plans retain their original wording until their owner revises them.
const storedWorkingSlotSchema=obj({...slotFields,kind:oneOf([...slotKinds,"active_plan"]),because:opt(name)});
export type Tier1WorkingSlot = Immutable<Static<typeof storedWorkingSlotSchema>>;

export const tier2KeystoneMemorySchema = obj({
  memoryId: str(), actorId: str(), branchId: str(), worldClockMs: num(), turnSeq: seq,
  subjectiveText: str(), emotionalCharge: fraction, retention: memoryRetentionSchema,
  provenance: cognitiveProvenanceSchema, entityRefs: arr(str()), placeId: opt(str()),
});
export type Tier2KeystoneMemory = Immutable<Static<typeof tier2KeystoneMemorySchema>>;

export const tier3GeologicalSelfSchema = obj({
  actorId: str(), voiceFingerprint: str(), coreConvictions: arr(str()), scarsAndTraumas: arr(str()),
  instinctiveReflexes: arr(str()), originLensIds: arr(str()),
  standingGraph: map(obj({
    targetEntityId: str(), trust: num({ minimum: -1, maximum: 1 }), affection: num(), leverage: str(),
    summary: str(), updatedAtTurnSeq: seq,
  })),
  pendingGrowthProposals: arr(tier3GrowthProposalSchema),
});
export type Tier3GeologicalSelf = Immutable<Static<typeof tier3GeologicalSelfSchema>>;

export const castSeatConfigSchema = obj({
  ...mindScope, seatTier: seatTierSchema, ensembleGroupId: opt(name), understudyMode: understudyModeSchema,
  livedElapsedMs: seq, castLineTrusted: bool(), competenceEnvelope: competenceEnvelopeSchema, playerPersona: opt(playerPersonaSchema),
  geologicalSelf: obj({ actorId: opt(name), ideal: opt(str()), voiceFingerprint: str(), coreConvictions: arr(str()),
    scarsAndTraumas: arr(str()), instinctiveReflexes: arr(str()), originLensIds: ids,
    standingGraph: map(obj({ targetEntityId: opt(name), trust: num(), affection: num(), leverage: str(),
      summary: str(), updatedAtStateSeq: seq })), pendingGrowthProposals: arr(tier3GrowthProposalSchema) }),
  speakerColorOklch: opt(name), workingSlots: arr(storedWorkingSlotSchema, { maxItems: 12 }), crystallizedAtStateSeq: opt(seq),
  spiritHardHaltTriggers: opt(arr(str())), deleted: bool(),
});
export type CastSeatConfig = Immutable<Static<typeof castSeatConfigSchema>>;

export interface ReplyDraftPart {
  readonly partName: string;
  readonly orderIndex: number;
  readonly movementIndex?: number;
  readonly placeId?: string;
  readonly beatIds: readonly string[];
  readonly authorSeatId: string;
  readonly status: "drafting" | "ready" | "edited" | "released";
  readonly prose: string;
  readonly speakerSpans: readonly { start: number; end: number; speakerEntityId: string; source?: "tag" | "clause" | "alternation" | "sole" }[];
  readonly artifacts?: readonly import("./prose").DiegeticArtifact[];
  readonly revision: number;
}
export const replyDraftPartSchema: Schema<ReplyDraftPart> = obj({
  partName: str(), orderIndex: seq, movementIndex: opt(seq), placeId: opt(str()), beatIds: arr(str()), authorSeatId: str(),
  status: oneOf(["drafting", "ready", "edited", "released"]), prose: str(),
  speakerSpans: arr(obj({ start: seq, end: seq, speakerEntityId: str(), source: opt(oneOf(["tag","clause","alternation","sole"])) })),
  artifacts: opt(arr(unknown() as Schema<import("./prose").DiegeticArtifact>)), revision: seq,
});

export const canonActivationRuleSchema = obj({
  mode: oneOf(["graph_bound", "always_on", "triggered", "semantic_only", "manual"]),
  boundEntityIds: opt(arr(str())), primaryKeys: opt(arr(str())), secondaryKeys: opt(arr(str())),
  secondaryLogic: opt(secondaryKeyLogicSchema), caseSensitive: bool(), wholeWord: bool(),
  scanDepthTurns: seq, probability: fraction, vectorSemanticEnabled: bool(),
  persistence: obj({
    kind: oneOf(["none", "scene", "turns", "clock_duration"]), value: opt(num()), cooldownTurns: opt(seq),
    minTurnDelay: opt(seq),
  }),
  inclusionGroup: opt(obj({ groupId: str(), weight: num(), priority: num() })),
  recursion: obj({
    maxDepth: int({ minimum: 0, maximum: 4 }), noCascadeOut: bool(), noCascadeIn: bool(),
    cascadeOnly: bool(),
  }),
  promptSlot: union([oneOf(["WORLD_LAW", "CRAFT_VOICE", "SCENE_FRAME", "ACTIVE_CANON", "PERSONA", "DIRECTOR_NOTE", "POST_HISTORY_CRAFT"]), outlet]),
  audienceLayers: arr(oneOf(["company", "narrator", "gm", "public_cast"])),
});
export type CanonActivationRule = Immutable<Static<typeof canonActivationRuleSchema>>;

export type ScalarAmount =
  | { readonly kind: "exact"; readonly value: number; readonly unit: string; readonly minorUnits?: number }
  | { readonly kind: "vague"; readonly prose: string; readonly band: "trivial" | "modest" | "significant" | "heavy" | "ruinous" };
export const scalarAmountSchema: Schema<ScalarAmount> = union([
  obj({
    kind: lit("exact"), value: num(), unit: str(), minorUnits: opt(num()),
  }),
  obj({
    kind: lit("vague"), prose: str(),
    band: oneOf(["trivial", "modest", "significant", "heavy", "ruinous"]),
  }),
]);

export const blueprintBudgetFaultSchema = obj({
  blueprintId: str(), hookOrVerb: str(),
  limitKind: oneOf(["cpu_fuel", "host_query_cap", "host_write_cap", "cyclic_reentrancy", "cascade_budget", "wasm_memory", "timeout"]),
  rollbackConfirmed: lit(true), plainRemediation: str(),
});
export type BlueprintBudgetFault = Immutable<Static<typeof blueprintBudgetFaultSchema>>;

export interface SensoryReceipt {
  readonly sensoryId: string;
  readonly branchId: string;
  readonly realityId: RealityId;
  readonly actorId: string;
  readonly turnSeq: number;
  readonly beatIndex: number;
  readonly sourceReceiptId?: string;
  readonly clarity: Exclude<SensoryClarity, "inaudible">;
  readonly perceivedText: string;
  readonly encodingState: "heard_waiting" | "alerted_mid_scene" | "consolidated";
  readonly trippedStakeTelemetry?: string;
}
export const sensoryReceiptSchema: Schema<SensoryReceipt> = obj({
  sensoryId: str(), branchId: str(), realityId: realityIdSchema, actorId: str(), turnSeq: seq,
  beatIndex: seq, sourceReceiptId: opt(str()),
  clarity: oneOf(["clear", "muffled", "visual_only", "indistinct"]), perceivedText: str(),
  encodingState: oneOf(["heard_waiting", "alerted_mid_scene", "consolidated"]),
  trippedStakeTelemetry: opt(str()),
});

export const castObjectionSchema = obj({
  objectionId: str(), actorId: str(), beatId: str(), reason: str(),
  disposition: oneOf(["kept", "ask", "revise"]),
});
export type CastObjection = Immutable<Static<typeof castObjectionSchema>>;

export const fiveChannelInputSchema = obj({
  thought: opt(str()), speech: opt(str()), action: opt(str()), proseGuidance: opt(str()),
  ooc: opt(str()),
});
export type FiveChannelInput = Immutable<Static<typeof fiveChannelInputSchema>>;

export const macroDiagnosticSchema = obj({
  code: str(), severity: oneOf(["error", "warning"]), message: str(), start: seq, end: seq,
});
export type MacroDiagnostic = Immutable<Static<typeof macroDiagnosticSchema>>;

export interface ApiErrorEnvelope {
  readonly error: {
    readonly code: ApiErrorCode;
    readonly message: string;
    readonly details?: Record<string, unknown>;
  };
}
export const apiErrorEnvelopeSchema: Schema<ApiErrorEnvelope> = obj({
  error: obj({
    code: apiErrorCodeSchema, message: str(), details: opt(map(unknown())),
  }),
});

export interface KeysetPageAsk {
  readonly cursor?: string;
  readonly limit?: number;
  readonly q?: string;
  readonly asOfStateSeq?: number;
  readonly asOfTurnSeq?: number;
  readonly realityId?: string;
}
export const keysetPageAskSchema: Schema<KeysetPageAsk> = obj({
  cursor: opt(str()), q: opt(str()), asOfStateSeq: opt(seq), limit: opt(int({ minimum: 1, maximum: 200, default: 50 })), asOfTurnSeq: opt(seq),
  realityId: opt(str()),
});

export interface AuthPrincipal {
  readonly authenticated: boolean;
  readonly principalKind: PrincipalKind;
  readonly worldId?: string;
  readonly branchId?: string;
  readonly seatId?: string;
  readonly allowedPostures: readonly string[];
  readonly veilPolicy: "down" | "open";
}
export const authPrincipalSchema: Schema<AuthPrincipal> = obj({
  authenticated: bool(), principalKind: principalKindSchema, worldId: opt(str()), branchId: opt(str()),
  seatId: opt(str()), allowedPostures: arr(str()), veilPolicy: oneOf(["down", "open"]),
});

export interface KeysetPageReply<T> {
  readonly items: readonly T[];
  readonly nextCursor: string | null;
  readonly asOfStateSeq: number;
  readonly asOfTurnSeq: number;
  readonly realityId: string;
}

export function keysetPageReplySchema<T>(item: Schema<T>): Schema<KeysetPageReply<T>> {
  return obj({ items: arr(item, { maxItems: 200 }), nextCursor: nullable(str()), asOfStateSeq: seq, asOfTurnSeq: seq, realityId: str() });
}

export function makeApiError(code: ApiErrorCode, message: string, details?: Record<string, unknown>): ApiErrorEnvelope {
  return { error: { code, message, ...(details && { details }) } };
}

export const kernelValidators = {
  postureMode: compile(postureModeSchema),
  vttTurnMode: compile(vttTurnModeSchema),
  beatMembraneAcl: compile(beatMembraneAclSchema),
  spatialGeometryMode: compile(spatialGeometryModeSchema),
  viewSpecWorkspaceArchetype: compile(viewSpecWorkspaceArchetypeSchema),
  collectiveKind: compile(collectiveKindSchema),
  collectiveMeta: compile(collectiveMetaSchema),
  canonicalRelationType: compile(canonicalRelationTypeSchema),
  authorityGrantKind: compile(authorityGrantKindSchema),
  authorityGrant: compile(authorityGrantSchema),
  episodeMode: compile(episodeModeSchema),
  episodeRetention: compile(episodeRetentionSchema),
  castEpisode: compile(castEpisodeSchema),
  beliefSubjectKind: compile(beliefSubjectKindSchema),
  beliefStance: compile(beliefStanceSchema),
  beliefEpistemicMode: compile(beliefEpistemicModeSchema),
  castBeliefRevision: compile(castBeliefRevisionSchema),
  playerPersona: compile(playerPersonaSchema),
  characterGender: compile(characterGenderSchema),
  wikiEpistemicTier: compile(wikiEpistemicTierSchema),
  retconFence: compile(retconFenceSchema),
  tier3SharedBeliefScope: compile(tier3SharedBeliefScopeSchema),
  nativePresencePolicy: compile(nativePresencePolicySchema),
  nativeCanonActivation: compile(nativeCanonActivationSchema),
  legacyTriggerFacetReadOnly: compile(legacyTriggerFacetReadOnlySchema),
  castSeatConfig: compile(castSeatConfigSchema),
  ontologicalLayer: compile(ontologicalLayerSchema),
  epistemicConfidence: compile(epistemicConfidenceSchema),
  protectedUnknownLock: compile(protectedUnknownLockSchema),
  realityId: compile(realityIdSchema),
  crossRealityPortalKind: compile(crossRealityPortalKindSchema),
  realityHeader: compile(realityHeaderSchema),
  crossRealityPortal: compile(crossRealityPortalSchema),
  entityKind: compile(entityKindSchema),
  entityStanding: compile(entityStandingSchema),
  eraAlias: compile(eraAliasSchema),
  kernelEntity: compile(kernelEntitySchema),
  kernelRelation: compile(kernelRelationSchema),
  portalPermeability: compile(portalPermeabilitySchema),
  sensoryClarity: compile(sensoryClaritySchema),
  pose: compile(poseSchema),
  physicalParentEdge: compile(physicalParentEdgeSchema),
  physicalScalars: compile(physicalScalarsSchema),
  competenceEnvelope: compile(competenceEnvelopeSchema),
  clockRegime: compile(clockRegimeSchema),
  sovereigntyProfile: compile(sovereigntyProfileSchema),
  blueprintGranularity: compile(blueprintGranularitySchema),
  ruleBindingPolicy: compile(ruleBindingPolicySchema),
  macroEvalContext: compile(macroEvalContextSchema),
  memoryRetention: compile(memoryRetentionSchema),
  memoryFidelity: compile(memoryFidelitySchema),
  memoryConfidence: compile(memoryConfidenceSchema),
  cognitiveProvenance: compile(cognitiveProvenanceSchema),
  tier1WorkingSlot: compile(tier1WorkingSlotSchema),
  tier2KeystoneMemory: compile(tier2KeystoneMemorySchema),
  tier3GrowthProposal: compile(tier3GrowthProposalSchema),
  tier3GeologicalSelf: compile(tier3GeologicalSelfSchema),
  turnWorkflowKind: compile(turnWorkflowKindSchema),
  beatExecutionMode: compile(beatExecutionModeSchema),
  pacingPolicy: compile(pacingPolicySchema),
  storySourceMode: compile(storySourceModeSchema),
  newestInputMode: compile(newestInputModeSchema),
  swipeMode: compile(swipeModeSchema),
  replyDraftPart: compile(replyDraftPartSchema),
  secondaryKeyLogic: compile(secondaryKeyLogicSchema),
  canonActivationRule: compile(canonActivationRuleSchema),
  scalarAmount: compile(scalarAmountSchema),
  blueprintAudience: compile(blueprintAudienceSchema),
  blueprintBudgetFault: compile(blueprintBudgetFaultSchema),
  viewSpecHostSlot: compile(viewSpecHostSlotSchema),
  worldSurfaceVoice: compile(worldSurfaceVoiceSchema),
  surfaceMode: compile(surfaceModeSchema),
  offscreenSpec: compile(offscreenSpecSchema), horizonTier: compile(horizonTierSchema),
  seatTier: compile(seatTierSchema),
  understudyMode: compile(understudyModeSchema),
  turnSituation: compile(turnSituationSchema),
  seatRole: compile(seatRoleSchema),
  macroSurface: compile(macroSurfaceSchema),
  apiErrorCode: compile(apiErrorCodeSchema),
  principalKind: compile(principalKindSchema),
  sensoryReceipt: compile(sensoryReceiptSchema),
  castObjection: compile(castObjectionSchema),
  fiveChannelInput: compile(fiveChannelInputSchema),
  macroDiagnostic: compile(macroDiagnosticSchema),
  apiErrorEnvelope: compile(apiErrorEnvelopeSchema),
  keysetPageAsk: compile(keysetPageAskSchema),
  authPrincipal: compile(authPrincipalSchema),
  keysetPageReply: <T>(item: Schema<T>) => compile(keysetPageReplySchema(item)),
} as const;
