// CORE chs. 1–3 and 10. Only plane operations and shared values cross this
// boundary. Transaction owners import SQL functions from the domain modules.
export * from "./types";
export { RPE_V5_CORE_TABLES } from "./ddl";
export { Xoshiro128StarStar, deriveDeterministicSeed } from "./sovereignty/prng";
export { branchBaseSnapshot, HeadSeqConflictError, SnapshotDispatchError } from "./cow";
export type * from "./cow";
export { ProtectedUnknownLockedError, type Affordance } from "./entities";
export { solveSensoryEnvelope, solveActorSensoryEnvelope, type ParcelMap, type Portal, type SensoryInput } from "./spatial";
export { fitVaultImage, type MediaAsset, type MediaBinding } from "./media";

export { runOfflineV4Migration, backfillV4Prose, readMigrationReport, importLorebooksToWiki, crystallizeLegacyMinds } from "./migrate";
