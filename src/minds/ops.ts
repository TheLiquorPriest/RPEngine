// CORE §§1.2–1.3, 5, 7 and API ch. 5. Bind once per host on its owning plane.
// Database connections, model credentials and delivery callbacks stay off the wire.
import { arr, bool, int, lit, map, num, obj, oneOf, opt, str, union, type Schema } from "@earendil-works/pi-schema";
import { authPrincipalSchema, cognitiveProvenanceSchema, memoryRetentionSchema, seatRoleSchema,
  beliefSubjectKindSchema, beliefStanceSchema, episodeModeSchema, episodeRetentionSchema, portrayalModeSchema,
  competenceEnvelopeSchema, playerPersonaSchema, tier1WorkingSlotSchema, tier3GrowthProposalSchema, seatTierSchema, understudyModeSchema } from "../kernel/types";
import { defineAsyncOp, defineSyncOp } from "../supervisor";
import * as desk from "./desk";
import * as ensemble from "./ensemble";
import * as growth from "./growth";
import * as membrane from "./membrane";
import { runSalienceGate, type SalienceTransport } from "./salience";
import * as tiers from "./tiers";
import type { MindSql } from "./tiers/access";

const id = str({ minLength: 1 }), seq = int({ minimum: 0 }), turnSeq = seq;
const limit = opt(int({ minimum: 1, maximum: 200 })), cursor = opt(str()), asOfTurnSeq = opt(seq);
const branch = { worldId: id, branchId: id }, key = { ...branch, actorId: id };
const realityId = opt(id), asOfStateSeq = opt(seq);
const read = { ...key, asOfTurnSeq, asOfStateSeq, realityId };
const seat = { callerSeatId: opt(id), callerRole: opt(seatRoleSchema), explicitShowrunnerEdit: opt(bool()),
  callerPrincipal: opt(authPrincipalSchema) };
const write = { ...key, ...seat, realityId, expectedHeadSeq: opt(seq), stateSeq: opt(seq), literaryTurnSeq: opt(union([seq,lit(null)])) };
const veil = oneOf(["open", "down"]);
const viewer = { callerPrincipal: authPrincipalSchema, veilState: veil };
const access = { ...write, veilState: opt(veil), who: opt(id), scene: opt(bool()), inScene: opt(bool()), briefed: opt(bool()) };
const standing = obj({ targetEntityId: id, trust: num({ minimum: -1, maximum: 1 }), affection: num(),
  leverage: str(), summary: str(), updatedAtTurnSeq: seq });
const self = obj({ voiceFingerprint: str(), ideal: opt(str()), coreConvictions: arr(str()), scarsAndTraumas: arr(str()),
  instinctiveReflexes: arr(str()), originLensIds: arr(str()), standingGraph: map(standing) });
const settings = { self, turnSeq, understudyMode: opt(understudyModeSchema), castLineTrusted: opt(bool()) };
const member = { ...branch, groupId: id, memberEntityId: id };
const inbox = { realityId, throughTurnSeq: opt(seq), sensoryIds: opt(arr(id)) };
const inspect = { ...branch, ...viewer, asOfTurnSeq, asOfStateSeq, realityId };
const subject = { subjectKind: beliefSubjectKindSchema, subjectId: id, claimFacet: opt(id) };
const claim = { ...subject, claimMd: opt(id), claimText: opt(id), stance: opt(beliefStanceSchema),
  confidenceBps: opt(int({ minimum: 0, maximum: 10000 })), confidence: opt(num({ minimum: 0, maximum: 1 })),
  epistemicMode: opt(tiers.claimModeSchema), stanceKind: opt(tiers.claimModeSchema),
  supportingEpisodeIds: opt(arr(id)), derivedFromBeliefRevIds: opt(arr(id)), warpedFromBeliefRevId: opt(id),
  contradictsRefs: opt(arr(id)), divergenceNote: opt(str()) };
const beliefWrite = obj({ ...write, ...claim, turnSeq: opt(seq), veilState: opt(veil) });
const strike = { ...write, episodeId: id, veilState: opt(veil) };
const projection = { ...read, ...seat, veilState: opt(veil) };
const geologicalSelf = obj({ actorId: opt(id), voiceFingerprint: str(), ideal: opt(str()), coreConvictions: arr(str()),
  scarsAndTraumas: arr(str()), instinctiveReflexes: arr(str()), originLensIds: arr(id),
  standingGraph: map(obj({ targetEntityId: opt(id), trust: num(), affection: num(), leverage: str(), summary: str(),
    updatedAtStateSeq: seq })), pendingGrowthProposals: opt(arr(tier3GrowthProposalSchema)) });
const position = { branchId: id, realityId: id, turnSeq, beatIndex: seq };

interface MindHost {
  encode: (perceptions: readonly membrane.Perception[], signal: AbortSignal) =>
    Promise<readonly membrane.Reflection[]> | readonly membrane.Reflection[];
  wake: (receipt: membrane.Perception, signal: AbortSignal, frame: string) => Promise<void> | void;
  transport?: SalienceTransport;
}

// These declarations are local to a supervisor (runAsync/runSync). The API
// worker dispatches its serializable request and binds its own transaction here.
export function mindOperations(sql: MindSql, host: MindHost) {
  const operation = <P extends "control-main" | "worker-actor">(plane: P) => <I, O>(name: string,
    inputSchema: Schema<I>, run: (sql: MindSql, input: NoInfer<I>, signal: AbortSignal) => Promise<O>) => {
    return defineAsyncOp({
      name: "minds." + name, plane, inputSchema, timeoutMs: 30_000, memoryBudgetMiB: 128, maxInputBytes: 256 * 1024,
      async fn(ctx, input) {
        ctx.signal.throwIfAborted();
        return await run(sql, input, ctx.signal);
      },
    });
  };
  const query = operation("control-main");
  const actor = operation("worker-actor");
  return {
    checkUnderstudyAction: defineSyncOp({
      name: "minds.checkUnderstudyAction", plane: "control-main", maxSyncCpuMs: 2,
      inputSchema: obj({ mode: understudyModeSchema, kind: oneOf(["interiority", "speech", "action"]),
        withinPlayerIntent: opt(bool()), delegatedSpan: opt(bool()) }),
      fn: (_, input) => membrane.checkUnderstudyAction(input),
    }),
    serializeTier3Self: defineSyncOp({
      name: "minds.serializeTier3Self", plane: "worker-actor", maxSyncCpuMs: 10, inputSchema: self,
      fn: (_, input) => tiers.serializeTier3Self(input),
    }),
    getSeatConfig: query("getSeatConfig",obj(projection),tiers.getSeatConfig),
    upsertSeatConfig: actor("upsertSeatConfig",obj({ ...write, livedElapsedMs: opt(seq), seatTier: opt(seatTierSchema),
      ensembleGroupId: opt(union([id,lit(null)])), understudyMode: opt(understudyModeSchema), castLineTrusted: opt(bool()),
      competenceEnvelope: opt(competenceEnvelopeSchema), playerPersona: opt(union([playerPersonaSchema,lit(null)])),
      geologicalSelf: opt(geologicalSelf), workingSlots: opt(arr(tier1WorkingSlotSchema,{ maxItems: 12 })),
      crystallizedAtStateSeq: opt(seq), speakerColorOklch: opt(union([id,lit(null)])) }),tiers.upsertSeatConfig),
    recordCastEpisode: actor("recordCastEpisode",obj({ ...write, enactedBySelf:opt(bool()),portrayalMode:opt(portrayalModeSchema),sourceArtifactId:opt(id), episodeId: opt(id), turnSeq: opt(seq),
      undated: opt(bool()), worldClockMs: opt(num()), mode: episodeModeSchema, rumorHops: opt(seq),
      sourceActorId: opt(id), sourceEpisodeId: opt(id), sourceReceiptIds: opt(arr(id)), summaryMd: id, agendaLens: opt(str()),
      emotionalCharge: opt(num({minimum:0,maximum:1})), sensoryFidelity: opt(oneOf(["vivid","settled","faded","muffled","visual_only"])),
      retention: opt(episodeRetentionSchema), entityRefs: opt(arr(id)), placeId: opt(id), claims: opt(arr(obj(claim))) }),tiers.recordCastEpisode),
    listCastEpisodes: query("listCastEpisodes",obj({ ...projection, audit: opt(bool()), mode: opt(episodeModeSchema),
      episodeId: opt(id), cursor, limit }),tiers.listCastEpisodes),
    formatEpisodeForPrompt: defineSyncOp({
      name: "minds.formatEpisodeForPrompt", plane: "worker-actor", maxSyncCpuMs: 2,
      inputSchema: obj({ mode: episodeModeSchema, literaryTurnSeq: union([seq,lit(null)]), summaryMd: id,
        rumorHops: seq, sourceActorId: opt(id), sourceName: opt(id) }),
      fn: (_,input) => tiers.formatEpisodeForPrompt(input,input.sourceName),
    }),
    upsertCastBelief: actor("upsertCastBelief",beliefWrite,tiers.upsertCastBelief),
    editActorBelief: actor("editActorBelief",beliefWrite,tiers.editActorBelief),
    listCastBeliefs: query("listCastBeliefs",obj({ ...projection, subjectKind: opt(beliefSubjectKindSchema),
      subjectId: opt(id), claimFacet: opt(id), cursor, limit }),tiers.listCastBeliefs),
    previewEpisodeStrike: query("previewEpisodeStrike",obj({ ...strike, asOfStateSeq, asOfTurnSeq }),tiers.previewEpisodeStrike),
    strikeEpisode: actor("strikeEpisode",obj({ ...strike, cascadeEpisodeIds: opt(arr(id)), removeNoteIds: opt(arr(id)),
      beliefChoices: opt(map(oneOf(tiers.strikeChoices))) }),tiers.strikeEpisode),
    listTier1Slots: query("listTier1Slots", obj(read), tiers.listTier1Slots),
    upsertTier1Slot: actor("upsertTier1Slot", union([
      obj({ ...write, slotIndex:int({minimum:1,maximum:12}), slotId:id, kind:lit("active_plan"),
        text:id, because:id, updatedAtTurnSeq:seq }),
      obj({ ...write, slotIndex:int({minimum:1,maximum:12}), slotId:id,
        kind:oneOf(["scene_read","active_want","acute_fear","unspoken_subtext","material_pressure"]),
        text:id, sourceBlueprintId:opt(id), updatedAtTurnSeq:seq }),
    ]), tiers.upsertTier1Slot),
    deleteTier1Slot: actor("deleteTier1Slot", obj({ ...write, slotId: id, turnSeq }), tiers.deleteTier1Slot),
    recordTier2Memory: actor("recordTier2Memory", obj({ ...write, memoryId: opt(id), turnSeq, worldClockMs: num(),
      subjectiveText: id, emotionalCharge: num({ minimum: 0, maximum: 1 }), retention: memoryRetentionSchema,
      provenance: cognitiveProvenanceSchema, entityRefs: opt(arr(id)), placeId: opt(id) }), tiers.recordTier2Memory),
    applyMemoryDecay: actor("applyMemoryDecay", obj({ ...write, turnSeq, settleAfterTurns: seq, fadeAfterTurns: seq }), tiers.applyMemoryDecay),
    warpTier2Memory: actor("warpTier2Memory", obj({ ...write, turnSeq, memoryId: id, subjectiveText: id, driftReason: id }), tiers.warpTier2Memory),
    recallMemories: query("recallMemories", obj({ ...read, ...seat, query: str(), entityRefs: opt(arr(id)), limit }), tiers.recallMemories),
    findMemoriesByReceiptId: query("findMemoriesByReceiptId", obj({ ...branch, asOfTurnSeq, asOfStateSeq, realityId, receiptId: id,
      afterMemoryId: opt(id), limit }), tiers.findMemoriesByReceiptId),
    memoryTimeline: query("memoryTimeline", obj({ ...read, limit, cursor }), tiers.memoryTimeline),
    getTier3Self: query("getTier3Self", obj(read), tiers.getTier3Self),
    upsertTier3Self: actor("upsertTier3Self", obj({ ...write, ...settings, seatTier: opt(seatTierSchema),
      ensembleGroupId: opt(union([id,lit(null)])) }), tiers.upsertTier3Self),
    updateStanding: actor("updateStanding", obj({ ...write, standing }), tiers.updateStanding),
    listPendingGrowthProposals: query("listPendingGrowthProposals", obj({ ...read, limit }), growth.listPendingGrowthProposals),
    proposeTier3Growth: actor("proposeTier3Growth", obj({ ...write, turnSeq, field: growth.growthField, proposedText: id,
      justification: id, supportingMemoryIds: arr(id), targetEntityId: opt(id) }), growth.proposeTier3Growth),
    resolveGrowthProposal: actor("resolveGrowthProposal", obj({ ...write, turnSeq, proposalId: id,
      decision: oneOf(["accept","edit","strike"]), editedText: opt(id), reason: opt(str()) }), growth.resolveGrowthProposal),
    raiseCastObjection: actor("raiseCastObjection", obj({ ...write, turnSeq, beatIndex: seq, reason: id }), growth.raiseCastObjection),
    listCastObjections: query("listCastObjections", obj({ ...read, limit, pendingOnly: opt(bool()), objectionId: opt(id) }), growth.listCastObjections),
    resolveCastObjection: actor("resolveCastObjection", obj({ ...write, turnSeq, objectionId: id,
      disposition: oneOf(["kept","ask","revise"]) }), growth.resolveCastObjection),
    listPrivateDeskDocs: query("listPrivateDeskDocs", obj({ ...access, asOfTurnSeq, asOfStateSeq, limit, afterPath: opt(str()) }), desk.listPrivateDeskDocs),
    readPrivateDeskDoc: query("readPrivateDeskDoc", obj({ ...access, asOfTurnSeq, asOfStateSeq, docPath: id }), desk.readPrivateDeskDoc),
    writePrivateDeskDoc: actor("writePrivateDeskDoc", obj({ ...access, turnSeq, docPath: id, contentMd: str() }), desk.writePrivateDeskDoc),
    deletePrivateDeskDoc: actor("deletePrivateDeskDoc", obj({ ...access, turnSeq, docPath: id }), desk.deletePrivateDeskDoc),
    upsertEnsembleMember: actor("upsertEnsembleMember", obj({ ...member, ...seat, ...settings }), ensemble.upsertEnsembleMember),
    readEnsembleMemberMind: query("readEnsembleMemberMind", obj({ ...member, callerSeatId: id, asOfTurnSeq, asOfStateSeq,
      limit, cursor, afterPath: opt(str()) }), ensemble.readEnsembleMemberMind),
    promoteEnsembleToPrincipal: actor("promoteEnsembleToPrincipal", obj({ ...member, turnSeq }), ensemble.promoteEnsembleToPrincipal),
    enqueueSensoryReceipt: actor("enqueueSensoryReceipt", obj({ ...position, worldId: opt(id), stateSeq: opt(seq), actorId: id, sensoryId: opt(id),
      sourceReceiptId: opt(id), clarity: oneOf(["clear","muffled","visual_only","indistinct"]), perceivedText: id }), membrane.enqueueSensoryReceipt),
    listPendingSensoryReceipts: query("listPendingSensoryReceipts", obj({ ...read, ...inbox, limit }), membrane.listPendingSensoryReceipts),
    markSensoryAlerted: actor("markSensoryAlerted", obj({ ...key, turnSeq, sensoryId: id,
      trippedStakeTelemetry: opt(str()) }), membrane.markSensoryAlerted),
    consolidateSensoryInbox: actor("consolidateSensoryInbox", obj({ ...write, ...inbox, turnSeq: opt(seq) }),
      async (db, input, signal) => await membrane.consolidateSensoryInbox(db, { ...input, encode: async rows => {
        const encoded = await host.encode(rows, signal);
        signal.throwIfAborted();
        return encoded;
      } })),
    runSalienceGate: actor("runSalienceGate", obj({ ...position, worldId: id, sensoryIds: arr(id), directlyAddressedActorIds: arr(id), sceneEntityIds: opt(arr(id)) }),
      async (db, input, signal) => await runSalienceGate(db, { ...input, signal, transport: host.transport,
        wake: async (receipt,frame) => await host.wake(receipt, signal, frame) })),
    routeChannel1Thought: actor("routeChannel1Thought", obj({ ...position, ...seat, worldId: id, povActorId: id,
      thought: id, slotIndex: seq, slotId: id, telepathyAuthorized: opt(bool()), interceptActorIds: opt(arr(id)),
      sourceReceiptId: opt(id) }), membrane.routeChannel1Thought),
    readFourLensMindSheet: query("readFourLensMindSheet", obj({ ...inspect, actorId: id, cursor, limit,
      blindScope: opt(oneOf(["in_scene","all_tracked"])), sceneSourceRefs: opt(arr(id)), knowledgeCursor: opt(str()) }),
      membrane.readFourLensMindSheet),
    inspectEpistemicDivergence: query("inspectEpistemicDivergence", union([obj({ ...inspect, receiptId: id }),
      obj({ ...inspect, turnSeq, beatIndex: seq })]), membrane.inspectEpistemicDivergence),
  };
}

export { getSeatConfig, upsertSeatConfig, recordCastEpisode, listCastEpisodes, formatEpisodeForPrompt,
  upsertCastBelief, listCastBeliefs, editActorBelief, previewEpisodeStrike, strikeEpisode } from "./tiers";
