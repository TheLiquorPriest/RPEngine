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
export const entityKindSchema = oneOf(["person", "place", "item", "container", "vehicle", "organization",
  "parcel", "abstract_concept"]);
export type EntityKind = Static<typeof entityKindSchema>;
export const entityStandingSchema = oneOf(["provisional", "established", "canon"]);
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
export const seatTierSchema = oneOf(["principal", "ensemble_member", "extra", "parked"]);
export type SeatTier = Static<typeof seatTierSchema>;
export const understudyModeSchema = oneOf(["off", "mind", "spirit", "free"]);
export type UnderstudyMode = Static<typeof understudyModeSchema>;
export const turnSituationSchema = oneOf(["new", "line", "scene", "production", "skip", "ruling",
  "swipe", "revise", "continue", "prefill", "impersonate", "edited",
  "earlier", "delete", "unplayed", "group", "request", "no-premise",
  "base-older", "growth"]);
export type TurnSituation = Static<typeof turnSituationSchema>;
export const seatRoleSchema = oneOf(["Author", "Co-Writer", "GM", "Co-GM", "Narrator", "Editor",
  "Keeper", "Clerk", "Director", "Referee", "Principal Character", "Ensemble",
  "Understudy", "Assistant", "Workshop Architect", "Corpus Excavator"]);
export type SeatRole = Static<typeof seatRoleSchema>;
export const macroSurfaceSchema = oneOf(["markdown_prose", "plain_text", "viewspec_label"]);
export type MacroSurface = Static<typeof macroSurfaceSchema>;
export const apiErrorCodeSchema = oneOf(["auth_required", "seat_forbidden", "membrane_forbidden", "veil_locked", "owner_consent_required", "not_found",
  "head_seq_conflict", "protected_unknown_locked", "conflicts_unresolved", "blueprint_budget_fault", "schema_invalid", "provider_policy_refusal",
  "seat_fault", "internal_fault"]);
export type ApiErrorCode = Static<typeof apiErrorCodeSchema>;
export const principalKindSchema = oneOf(["owner", "seat_player", "hud_companion"]);
export type PrincipalKind = Static<typeof principalKindSchema>;

export interface Tier3GrowthProposal {
  readonly proposalId: string;
  readonly actorId: string;
  readonly proposedAtTurnSeq: number;
  readonly field: "conviction" | "trauma" | "reflex" | "voice_shift" | "standing_shift";
  readonly proposedText: string;
  readonly supportingMemoryIds: readonly string[];
  readonly status: "pending" | "accepted" | "struck";
  readonly decidedAtTurnSeq?: number;
  readonly decisionReason?: string;
}
export const tier3GrowthProposalSchema: Schema<Tier3GrowthProposal> = obj({
  proposalId: str(), actorId: str(), proposedAtTurnSeq: seq,
  field: oneOf(["conviction", "trauma", "reflex", "voice_shift", "standing_shift"]),
  proposedText: str(), supportingMemoryIds: arr(str()),
  status: oneOf(["pending", "accepted", "struck"]), decidedAtTurnSeq: opt(seq),
  decisionReason: opt(str()),
});

export interface PortalPermeability {
  readonly traversal: {
    state: "open" | "closed" | "locked" | "barred" | "sealed";
    clearanceM?: number;
    keyEntityIds?: readonly string[];
  };
  readonly visual: {
    state: "clear" | "tinted" | "obscured" | "opaque";
    ambientLux?: number;
    lineOfSightMaxM?: number;
  };
  readonly acoustic: {
    attenuationDb: number;
    muffleThresholdDb: number;
    inaudibleThresholdDb: number;
  };
}
export const portalPermeabilitySchema: Schema<PortalPermeability> = obj({
  traversal: obj({
    state: oneOf(["open", "closed", "locked", "barred", "sealed"]), clearanceM: opt(nonnegative),
    keyEntityIds: opt(arr(str())),
  }),
  visual: obj({
    state: oneOf(["clear", "tinted", "obscured", "opaque"]), ambientLux: opt(nonnegative),
    lineOfSightMaxM: opt(nonnegative),
  }),
  acoustic: obj({
    attenuationDb: num(), muffleThresholdDb: num(), inaudibleThresholdDb: num(),
  }),
});

export interface ProtectedUnknownLock {
  readonly lockId: string;
  readonly worldId: string;
  readonly branchId: string | null;
  readonly subject: string;
  readonly scopeTags: readonly string[];
  readonly forbiddenResolutionClaims: readonly string[];
  readonly lockedBy: "owner" | "ingestion" | "author_ruling";
  readonly status: "locked" | "released";
  readonly releasedAtTurnSeq?: number;
}
export const protectedUnknownLockSchema: Schema<ProtectedUnknownLock> = obj({
  lockId: str(), worldId: str(), branchId: nullable(str()), subject: str(), scopeTags: arr(str()),
  forbiddenResolutionClaims: arr(str()), lockedBy: oneOf(["owner", "ingestion", "author_ruling"]),
  status: oneOf(["locked", "released"]), releasedAtTurnSeq: opt(seq),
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
  readonly knownByScope: "public" | "faction" | "named_seats" | "secret";
  readonly knownBySeatIds?: readonly string[];
}
export const eraAliasSchema: Schema<EraAlias> = obj({
  alias: str(),
  kind: oneOf(["birth_name", "chosen_name", "title", "nickname", "cover_identity", "handle"]),
  validFromClockMs: opt(num()), validUntilClockMs: opt(num()),
  knownByScope: oneOf(["public", "faction", "named_seats", "secret"]), knownBySeatIds: opt(arr(str())),
});

export interface KernelEntity {
  readonly entityId: string;
  readonly kind: EntityKind;
  readonly canonicalName: string;
  readonly humanHandle?: string;
  readonly aliases: readonly EraAlias[];
  readonly pronouns: { subj: string; obj: string; poss: string; refl: string };
  readonly speakerColor?: string;
  readonly voiceStyleTag?: string;
  readonly standing: EntityStanding;
  readonly originBlueprintId?: string;
  readonly aliveOrIntact: boolean;
  readonly createdAtTurnSeq: number;
}
export const kernelEntitySchema: Schema<KernelEntity> = obj({
  entityId: str(), kind: entityKindSchema, canonicalName: str(), humanHandle: opt(str()),
  aliases: arr(eraAliasSchema), pronouns: obj({ subj: str(), obj: str(), poss: str(), refl: str() }),
  speakerColor: opt(str()), voiceStyleTag: opt(str()), standing: entityStandingSchema,
  originBlueprintId: opt(str()), aliveOrIntact: bool(), createdAtTurnSeq: seq,
});

export interface KernelRelation {
  readonly relationId: string;
  readonly type: string;
  readonly fromEntityId: string;
  readonly toEntityId: string;
  readonly attributes: Readonly<Record<string, unknown>>;
  readonly validFromClockMs: number;
  readonly validUntilClockMs?: number;
  readonly visibility: "public" | "restricted" | "secret";
}
export const kernelRelationSchema: Schema<KernelRelation> = obj({
  relationId: str(), type: str(), fromEntityId: str(), toEntityId: str(), attributes: map(unknown()),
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
}
export const poseSchema: Schema<Pose> = obj({
  realityId: realityIdSchema, placeId: str(), anchorZone: opt(str()), posM: opt(positions),
  footprintM: opt(obj({ w: num(), d: num(), h: opt(num()) })),
  posture: opt(oneOf(["standing", "seated", "prone", "kneeling", "ear_to_door", "crouched", "asleep", "mounted"])),
  facingDeg: opt(num()),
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
  readonly authorityGrants: readonly string[];
}
export const competenceEnvelopeSchema: Schema<CompetenceEnvelope> = obj({
  entityId: str(), backgroundLensIds: arr(str()),
  domains: map(obj({
    tier: oneOf(["untrained", "novice", "competent", "practitioner", "expert", "master"]), basis: str(),
    source: oneOf(["tier0_bio", "blueprint"]), blueprintId: opt(str()),
  })),
  hardLimitations: arr(str()), authorityGrants: arr(str()),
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

export interface CognitiveProvenance {
  readonly sourceReceiptIds: readonly string[];
  readonly syntheticOrigin?: "inference" | "rationalization" | "dream" | "migrated_v4" | "ingested_testimony";
  readonly agendaLens: string;
  readonly epistemicChain: {
    readonly mode: "firsthand" | "heard" | "rumor" | "inferred";
    readonly hops: number;
    readonly sourceSeatId?: string;
  };
  readonly fidelityState: MemoryFidelity;
  readonly confidence: MemoryConfidence;
  readonly warpedFrom?: {
    readonly priorText: string;
    readonly warpedAtTurnSeq: number;
    readonly driftReason: string;
  };
}
export const cognitiveProvenanceSchema: Schema<CognitiveProvenance> = obj({
  sourceReceiptIds: arr(str()),
  syntheticOrigin: opt(oneOf(["inference", "rationalization", "dream", "migrated_v4", "ingested_testimony"])),
  agendaLens: str(),
  epistemicChain: obj({
    mode: oneOf(["firsthand", "heard", "rumor", "inferred"]), hops: seq, sourceSeatId: opt(str()),
  }),
  fidelityState: memoryFidelitySchema, confidence: memoryConfidenceSchema,
  warpedFrom: opt(obj({ priorText: str(), warpedAtTurnSeq: seq, driftReason: str() })),
});

export interface Tier1WorkingSlot {
  readonly slotId: string;
  readonly kind: "scene_read" | "active_want" | "acute_fear" | "unspoken_subtext" | "material_pressure" | "active_plan";
  readonly text: string;
  readonly sourceBlueprintId?: string;
  readonly updatedAtTurnSeq: number;
}
export const tier1WorkingSlotSchema: Schema<Tier1WorkingSlot> = obj({
  slotId: str(),
  kind: oneOf(["scene_read", "active_want", "acute_fear", "unspoken_subtext", "material_pressure", "active_plan"]),
  text: str(), sourceBlueprintId: opt(str()), updatedAtTurnSeq: seq,
});

export interface Tier2KeystoneMemory {
  readonly memoryId: string;
  readonly actorId: string;
  readonly branchId: string;
  readonly worldClockMs: number;
  readonly turnSeq: number;
  readonly subjectiveText: string;
  readonly emotionalCharge: number;
  readonly retention: MemoryRetention;
  readonly provenance: CognitiveProvenance;
  readonly entityRefs: readonly string[];
  readonly placeId?: string;
}
export const tier2KeystoneMemorySchema: Schema<Tier2KeystoneMemory> = obj({
  memoryId: str(), actorId: str(), branchId: str(), worldClockMs: num(), turnSeq: seq,
  subjectiveText: str(), emotionalCharge: fraction, retention: memoryRetentionSchema,
  provenance: cognitiveProvenanceSchema, entityRefs: arr(str()), placeId: opt(str()),
});

export interface Tier3GeologicalSelf {
  readonly actorId: string;
  readonly voiceFingerprint: string;
  readonly coreConvictions: readonly string[];
  readonly scarsAndTraumas: readonly string[];
  readonly instinctiveReflexes: readonly string[];
  readonly originLensIds: readonly string[];
  readonly standingGraph: Readonly<Record<string, {
    readonly targetEntityId: string;
    readonly trust: number;
    readonly affection: number;
    readonly leverage: string;
    readonly summary: string;
    readonly updatedAtTurnSeq: number;
  }>>;
  readonly pendingGrowthProposals: readonly Tier3GrowthProposal[];
}
export const tier3GeologicalSelfSchema: Schema<Tier3GeologicalSelf> = obj({
  actorId: str(), voiceFingerprint: str(), coreConvictions: arr(str()), scarsAndTraumas: arr(str()),
  instinctiveReflexes: arr(str()), originLensIds: arr(str()),
  standingGraph: map(obj({
    targetEntityId: str(), trust: num({ minimum: -1, maximum: 1 }), affection: num(), leverage: str(),
    summary: str(), updatedAtTurnSeq: seq,
  })),
  pendingGrowthProposals: arr(tier3GrowthProposalSchema),
});

export interface ReplyDraftPart {
  readonly partName: string;
  readonly orderIndex: number;
  readonly beatIds: readonly string[];
  readonly authorSeatId: string;
  readonly status: "drafting" | "ready" | "edited" | "released";
  readonly prose: string;
  readonly speakerSpans: readonly { start: number; end: number; speakerEntityId: string }[];
  readonly revision: number;
}
export const replyDraftPartSchema: Schema<ReplyDraftPart> = obj({
  partName: str(), orderIndex: seq, beatIds: arr(str()), authorSeatId: str(),
  status: oneOf(["drafting", "ready", "edited", "released"]), prose: str(),
  speakerSpans: arr(obj({ start: seq, end: seq, speakerEntityId: str() })), revision: seq,
});

export interface CanonActivationRule {
  readonly mode: "graph_bound" | "always_on" | "triggered" | "semantic_only" | "manual";
  readonly boundEntityIds?: readonly string[];
  readonly primaryKeys?: readonly string[];
  readonly secondaryKeys?: readonly string[];
  readonly secondaryLogic?: SecondaryKeyLogic;
  readonly caseSensitive: boolean;
  readonly wholeWord: boolean;
  readonly scanDepthTurns: number;
  readonly probability: number;
  readonly vectorSemanticEnabled: boolean;
  readonly persistence: {
    readonly kind: "none" | "scene" | "turns" | "clock_duration";
    readonly value?: number;
    readonly cooldownTurns?: number;
    readonly minTurnDelay?: number;
  };
  readonly inclusionGroup?: {
    readonly groupId: string;
    readonly weight: number;
    readonly priority: number;
  };
  readonly recursion: {
    readonly maxDepth: number;
    readonly noCascadeOut: boolean;
    readonly noCascadeIn: boolean;
    readonly cascadeOnly: boolean;
  };
  readonly promptSlot:
    | "WORLD_LAW" | "CRAFT_VOICE" | "SCENE_FRAME" | "ACTIVE_CANON"
    | "PERSONA" | "DIRECTOR_NOTE" | "POST_HISTORY_CRAFT" | `OUTLET:${string}`;
  readonly audienceLayers: readonly ("company" | "narrator" | "gm" | "public_cast")[];
}
export const canonActivationRuleSchema: Schema<CanonActivationRule> = obj({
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

export interface BlueprintBudgetFault {
  readonly blueprintId: string;
  readonly hookOrVerb: string;
  readonly limitKind: "cpu_fuel" | "cascade_budget" | "wasm_memory" | "timeout";
  readonly rollbackConfirmed: true;
  readonly plainRemediation: string;
}
export const blueprintBudgetFaultSchema: Schema<BlueprintBudgetFault> = obj({
  blueprintId: str(), hookOrVerb: str(),
  limitKind: oneOf(["cpu_fuel", "cascade_budget", "wasm_memory", "timeout"]),
  rollbackConfirmed: lit(true), plainRemediation: str(),
});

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

export interface CastObjection {
  readonly objectionId: string;
  readonly actorId: string;
  readonly beatId: string;
  readonly reason: string;
  readonly disposition: "kept" | "ask" | "revise";
}
export const castObjectionSchema: Schema<CastObjection> = obj({
  objectionId: str(), actorId: str(), beatId: str(), reason: str(),
  disposition: oneOf(["kept", "ask", "revise"]),
});

export interface FiveChannelInput {
  readonly thought?: string;
  readonly speech?: string;
  readonly action?: string;
  readonly proseGuidance?: string;
  readonly ooc?: string;
}
export const fiveChannelInputSchema: Schema<FiveChannelInput> = obj({
  thought: opt(str()), speech: opt(str()), action: opt(str()), proseGuidance: opt(str()),
  ooc: opt(str()),
});

export interface MacroDiagnostic {
  readonly code: string;
  readonly severity: "error" | "warning";
  readonly message: string;
  readonly start: number;
  readonly end: number;
}
export const macroDiagnosticSchema: Schema<MacroDiagnostic> = obj({
  code: str(), severity: oneOf(["error", "warning"]), message: str(), start: seq, end: seq,
});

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
  readonly asOfTurnSeq?: number;
  readonly realityId?: string;
}
export const keysetPageAskSchema: Schema<KeysetPageAsk> = obj({
  cursor: opt(str()), limit: opt(int({ minimum: 1, maximum: 200, default: 50 })), asOfTurnSeq: opt(seq),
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
  readonly asOfTurnSeq: number;
  readonly realityId: string;
}

export function keysetPageReplySchema<T>(item: Schema<T>): Schema<KeysetPageReply<T>> {
  return obj({ items: arr(item, { maxItems: 200 }), nextCursor: nullable(str()), asOfTurnSeq: seq, realityId: str() });
}

export function makeApiError(code: ApiErrorCode, message: string, details?: Record<string, unknown>): ApiErrorEnvelope {
  return { error: { code, message, ...(details && { details }) } };
}

export const kernelValidators = {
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
