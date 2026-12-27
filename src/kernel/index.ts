// CORE chs. 1–3 and 10. Only plane operations and shared values cross this
// boundary. Transaction owners import SQL functions from the domain modules.
export type * from "./types";
export {
  ontologicalLayerSchema, epistemicConfidenceSchema, realityIdSchema, crossRealityPortalKindSchema,
  entityKindSchema, entityStandingSchema, sensoryClaritySchema, clockRegimeSchema,
  blueprintGranularitySchema, ruleBindingPolicySchema, memoryRetentionSchema, memoryFidelitySchema,
  memoryConfidenceSchema, turnWorkflowKindSchema, beatExecutionModeSchema, pacingPolicySchema,
  storySourceModeSchema, newestInputModeSchema, swipeModeSchema, secondaryKeyLogicSchema,
  blueprintAudienceSchema, viewSpecHostSlotSchema, worldSurfaceVoiceSchema, surfaceModeSchema,
  portrayalModeSchema, horizonTierSchema, offscreenSpecSchema,
  seatTierSchema, understudyModeSchema, turnSituationSchema, seatRoleSchema,
  macroSurfaceSchema, apiErrorCodeSchema, principalKindSchema, postureModeSchema,
  vttTurnModeSchema, beatMembraneAclSchema, spatialGeometryModeSchema, viewSpecWorkspaceArchetypeSchema,
  collectiveKindSchema, collectiveMetaSchema, canonicalRelationTypeSchema, authorityGrantKindSchema,
  authorityGrantSchema, episodeModeSchema, episodeRetentionSchema, castEpisodeSchema,
  beliefSubjectKindSchema, beliefStanceSchema, beliefEpistemicModeSchema, castBeliefRevisionSchema,
  playerPersonaSchema, wikiEpistemicTierSchema, retconFenceSchema, tier3SharedBeliefScopeSchema,
  nativePresencePolicySchema, nativeCanonActivationSchema, legacyTriggerFacetReadOnlySchema, tier3GrowthProposalSchema,
  portalPermeabilitySchema, protectedUnknownLockSchema, realityHeaderSchema, crossRealityPortalSchema,
  eraAliasSchema, kernelEntitySchema, kernelRelationSchema, poseSchema,
  physicalParentEdgeSchema, physicalScalarsSchema, competenceEnvelopeSchema, sovereigntyProfileSchema,
  macroEvalContextSchema, cognitiveProvenanceSchema, tier1WorkingSlotSchema, tier2KeystoneMemorySchema,
  tier3GeologicalSelfSchema, castSeatConfigSchema, replyDraftPartSchema, canonActivationRuleSchema,
  scalarAmountSchema, blueprintBudgetFaultSchema, sensoryReceiptSchema, castObjectionSchema,
  fiveChannelInputSchema, macroDiagnosticSchema, apiErrorEnvelopeSchema, keysetPageAskSchema,
  authPrincipalSchema, keysetPageReplySchema, makeApiError, kernelValidators,
} from "./types";
export { RPE_SCHEMA_VERSION, RPE_TABLE_LIFECYCLE_REGISTRY, RPE_V5_CORE_TABLES } from "./ddl";
export { Xoshiro128StarStar, deriveDeterministicSeed } from "./sovereignty/prng";
export { branchBaseSnapshot, HeadSeqConflictError, SnapshotDispatchError } from "./cow";
export type * from "./cow";
export { artifactOperations, type ArtifactQuery } from "./artifacts";
export type { PromiseRecord } from "./promises";
export { ProtectedUnknownLockedError, type Affordance } from "./entities";
export { PORTAL_ACOUSTIC_PRESETS, solveSensoryEnvelope, solveActorSensoryEnvelope, type ParcelMap, type Portal, type SensoryInput } from "./spatial";
export { fitVaultImage, type MediaAsset, type MediaBinding } from "./media";

export { runOfflineV4Migration, backfillV4Prose, readMigrationReport, importLorebooksToWiki, crystallizeLegacyMinds } from "./migrate";
