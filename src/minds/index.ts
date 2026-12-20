// CORE §§1.3, 5, 7.1 and API ch. 5. Declare supervised operations at the host boundary.
export { mindOperations } from "./ops";
export { MembraneForbiddenError, SeatForbiddenError, type MindSql, type MindKey, type SeatCaller } from "./tiers/access";
export type { WorkingSlot, MemoryInput, LivedMemory, GeologicalCore, SelfInput, Tier3State, MemoryPage } from "./tiers";
export type { Perception, Reflection, SheetInput } from "./membrane";
export type { DeskAccess } from "./desk";
export { salienceDecisionSchema, type SalienceDecision, type SalienceTransport } from "./salience";

// Stage 1 callers in world-cast-wiki and e2e-v5 still compose inside existing transactions.
export { consolidateSensoryInbox, readFourLensMindSheet } from "./membrane";
export { proposeTier3Growth, resolveCastObjection, resolveGrowthProposal } from "./growth";
