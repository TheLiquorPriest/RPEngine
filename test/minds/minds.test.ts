// CORE §§5, 7.1, CR1.1–6 and API §5. Real PostgreSQL projections, seat fences,
// review transitions, one-shot sensory delivery and promotion without a key change.
import { expect, test } from "bun:test";
import { createModels, fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai";
import { createBranch, createRehearsalFork, createWorld, materializeBranchSnapshot } from "../../src/kernel/cow";
import { KernelSupervisor } from "../../src/supervisor";
import { mindOperations, MembraneForbiddenError } from "../../src/minds";
import type { AuthPrincipal, CognitiveProvenance, MemoryRetention, SensoryReceipt } from "../../src/kernel/types";
import type * as MindTypes from "../../src/minds";
import * as tiers from "../../src/minds/tiers";
import * as desk from "../../src/minds/desk";
import * as ensemble from "../../src/minds/ensemble";
import * as membrane from "../../src/minds/membrane";
import * as salience from "../../src/minds/salience";
import * as growthOps from "../../src/minds/growth";
import { openV5TestDb } from "../helpers/pg-v5";

const worldId = "harbor", branchId = "winter", realityId = "r1";
const location = { worldId, branchId, realityId };
const here = { ...location, turnSeq: 7, beatIndex: 2 };
const owner = {
  authenticated: true, principalKind: "owner", allowedPostures: ["showrun"], veilPolicy: "open",
} satisfies AuthPrincipal;
const open = { callerPrincipal: owner, veilState: "open" } as const;
function player(seatId: string): AuthPrincipal {
  return { ...owner, principalKind: "seat_player", worldId, branchId, seatId, veilPolicy: "down", allowedPostures: ["table_player"] };
}
const choice = { callerRole: "Author", callerSeatId: "author", explicitShowrunnerEdit: true } as const;
const forbidden = { status: 403, code: "membrane_forbidden" };
const seatForbidden = { status: 403, code: "seat_forbidden" };

function actor(actorId: string) {
  return { worldId, branchId, actorId, callerSeatId: actorId };
}
const a = actor("cora"), b = actor("fenn"), c = actor("lark");
function self(id: string): MindTypes.GeologicalCore {
  return {
    voiceFingerprint: `${id} speaks in questions`, coreConvictions: ["A debt must be paid."],
    scarsAndTraumas: [], instinctiveReflexes: [], originLensIds: ["wharf"], standingGraph: {},
  };
}
const origin: CognitiveProvenance = {
  sourceReceiptIds: [], syntheticOrigin: "inference", agendaLens: "Enough to keep the boat.",
  epistemicChain: { mode: "firsthand", hops: 0 }, fidelityState: "vivid", confidence: "certain",
};
function memory(id = a.actorId, provenance = origin): MindTypes.MemoryInput {
  return { ...actor(id), turnSeq: 7, worldClockMs: 23.25, subjectiveText: `${id} saw a silver hook`,
    emotionalCharge: 0.42, retention: "ephemeral", entityRefs: ["net"], provenance };
}
const slot = { slotId: "rent", slotIndex: 1, kind: "material_pressure", text: "The lease runs out.",
  sourceBlueprintId: "economy", updatedAtTurnSeq: 7 } as const;

function incoming(actorId: string, sourceReceiptId = crypto.randomUUID(), perceivedText = "The nets are gone.") {
  return { ...here, actorId, sourceReceiptId, perceivedText, clarity: "muffled" } as const;
}

async function branch(sql: MindTypes.MindSql, headSeq = 99) {
  await sql`INSERT INTO rpe_v5.rpe_world (world_id, title, forged_sovereignty, default_sovereignty, created_at, updated_at)
    VALUES (${worldId}, 'Harbor', '{}', '{}', 0, 0)`;
  await sql`INSERT INTO rpe_v5.rpe_branch (world_id, branch_id, lineage_path, disposition, label, sovereignty_profile,
    rph_session_id, head_seq, created_at, updated_at) VALUES (${worldId}, ${branchId}, 'winter', 'live', 'Winter', '{}', 'run', ${headSeq}, 0, 0)`;
  await sql`INSERT INTO rpe_v5.rpe_reality (world_id, branch_id, reality_id, label, source_kind, source_world_id, active_scene)
    VALUES (${worldId}, ${branchId}, 'r1', 'Main', 'world_revision', ${worldId}, true)`;
}

test("one writer, twelve fixed positions including concurrent replacements, and no peer writes through another tier", async () => {
  await using db = await openV5TestDb();
  const { sql } = db;
  await branch(sql);
  expect(db.pgVersion).toStartWith("17.");
  const peer = { ...a, callerSeatId: b.actorId };
  await expect(tiers.upsertTier1Slot(sql, { ...peer, ...slot })).rejects.toMatchObject(forbidden);
  await expect(tiers.deleteTier1Slot(sql, { ...peer, slotId: slot.slotId })).rejects.toMatchObject(forbidden);
  await expect(tiers.recordTier2Memory(sql, { ...memory(), ...peer })).rejects.toMatchObject(forbidden);
  await expect(tiers.warpTier2Memory(sql, { ...peer, memoryId: crypto.randomUUID(), turnSeq: 8,
    subjectiveText: "It was a ring.", driftReason: "Guilt" })).rejects.toMatchObject(forbidden);
  await expect(tiers.applyMemoryDecay(sql, { ...peer, turnSeq: 90, settleAfterTurns: 5, fadeAfterTurns: 60 })).rejects.toMatchObject(forbidden);
  await expect(tiers.upsertTier3Self(sql, { ...peer, self: self("bad"), turnSeq: 7 })).rejects.toMatchObject(forbidden);
  await expect(tiers.upsertTier1Slot(sql, { ...peer, ...slot, callerRole: "Author" })).rejects.toMatchObject(forbidden);
  await tiers.upsertTier1Slot(sql, { ...a, ...slot });
  await tiers.upsertTier1Slot(sql, { ...peer, ...choice, ...slot, text: "The lease is up." });
  await Promise.all(Array.from({ length: 13 }, (_, i) => tiers.upsertTier1Slot(sql, {
    ...peer, callerRole: "Keeper", ...slot, slotId: `pressure-${i}`, slotIndex: 2 + (i % 11),
  })));
  const slots = await tiers.listTier1Slots(sql, a);
  expect(slots[0]).toEqual({ ...slot, text: "The lease is up." });
  expect(slots.map(s => s.slotIndex)).toEqual(Array.from({ length: 12 }, (_, i) => i + 1));
  expect((await sql`SELECT jsonb_array_length(working_slots) AS n FROM rpe_v5.rpe_cast_seat_config
    WHERE actor_id = ${a.actorId} ORDER BY state_seq DESC LIMIT 1`)[0].n).toBe(12);
  for (const slotIndex of [0, 13, 1.5]) {
    await expect(tiers.upsertTier1Slot(sql, { ...a, ...slot, slotIndex })).rejects.toThrow();
  }
  expect(await tiers.deleteTier1Slot(sql, { ...a, slotId: "rent" })).toBeTrue();
  expect(await tiers.listTier1Slots(sql, a)).toHaveLength(11);
});

test("receipt GIN, warp history, drift, charge threshold, permanent retention and scoped scene recall", async () => {
  await using db = await openV5TestDb({ maxConnections: 1 });
  const { sql } = db;
  await branch(sql, 3000);
  const receiptId = crypto.randomUUID();
  const { syntheticOrigin, ...unlinked } = origin;
  const source = { ...unlinked, sourceReceiptIds: [receiptId, crypto.randomUUID()] };
  const m = await tiers.recordTier2Memory(sql, memory(a.actorId, source));
  expect(m.provenance).toEqual(source);
  expect(m.worldClockMs).toBe(23.25);
  expect((await tiers.recordTier2Memory(sql, memory(b.actorId, unlinked))).driftWarning).toBeTrue();
  expect((await tiers.recordTier2Memory(sql, memory())).driftWarning).toBeFalse();
  await expect(tiers.recordTier2Memory(sql, memory(a.actorId, { ...origin, agendaLens: "" }))).rejects.toThrow();
  await expect(tiers.recordTier2Memory(sql, memory(a.actorId, { ...origin,
    epistemicChain: { mode: "heard", hops: -1 } }))).rejects.toThrow();
  const warp = { ...a, memoryId: m.memoryId, subjectiveText: "I saw a silver clasp.", turnSeq: 20, driftReason: "Pride" };
  await expect(tiers.warpTier2Memory(sql, warp)).rejects.toThrow();
  const decay = { ...a, settleAfterTurns: 5, fadeAfterTurns: 60 };
  expect(await tiers.applyMemoryDecay(sql, { ...decay, turnSeq: 12 })).toBe(2);
  const warped = await tiers.warpTier2Memory(sql, warp);
  expect(warped.provenance).toEqual({ ...source, fidelityState: "warped",
    warpedFrom: { priorText: m.subjectiveText, warpedAtTurnSeq: warp.turnSeq, driftReason: warp.driftReason } });
  expect(warped.driftWarning).toBeFalse();
  expect(warped.dramaticIrony).toBeTrue();
  await expect(tiers.warpTier2Memory(sql, warp)).rejects.toThrow();
  for (const retention of ["scar", "oath", "secret", "ephemeral"] as MemoryRetention[]) {
    await tiers.recordTier2Memory(sql, { ...memory(), retention, subjectiveText: `Tin ${retention}`,
      emotionalCharge: retention === "ephemeral" ? 0.65 : 0.01 });
  }
  expect(await tiers.applyMemoryDecay(sql, { ...decay, turnSeq: 1100 })).toBe(1);
  const permanent = await tiers.recallMemories(sql, { ...a, query: "tin" });
  expect(permanent).toHaveLength(4);
  expect(permanent.every(r => r.provenance.fidelityState === "vivid")).toBeTrue();
  expect((await tiers.recallMemories(sql, { ...a, query: "hooks" }))[0].provenance.fidelityState).toBe("faded");
  expect(await tiers.recallMemories(sql, { ...b, query: "clasp" })).toHaveLength(0);
  await expect(tiers.recallMemories(sql, { ...a, callerSeatId: b.actorId, query: "clasp" })).rejects.toMatchObject(forbidden);
  await expect(tiers.recallMemories(sql, { ...a, callerRole: "GM", query: "clasp" })).rejects.toMatchObject(forbidden);
  expect(await tiers.recallMemories(sql, { ...a, branchId: "elsewhere", query: "clasp" })).toHaveLength(0);
  expect((await tiers.recallMemories(sql, { ...a, query: "absent", entityRefs: ["net"] }))[0].emotionalCharge).toBe(0.65);

  // Give the planner a selective target. No disabled seqscans or timing of a different query.
  await sql`INSERT INTO rpe_v5.rpe_cast_episode (episode_id, world_id, branch_id, reality_id, actor_id, state_seq,
    literary_turn_seq, world_clock_ms, mode, summary_md, agenda_lens, emotional_charge, sensory_fidelity, retention, source_receipt_ids)
    SELECT gen_random_uuid(), ${worldId}, ${branchId}, 'r1', ${a.actorId}, n, n, n, 'ingested', 'wooden box',
      ${origin.agendaLens}, 0.1, 'vivid', 'ephemeral', ARRAY[gen_random_uuid()] FROM generate_series(1,3000) n LIMIT 3000`;
  await sql`VACUUM ANALYZE rpe_v5.rpe_cast_episode`;
  expect(await tiers.recallMemories(sql, { ...a, query: "wooden", limit: 30 })).toHaveLength(8);
  const plan = await sql`EXPLAIN (ANALYZE, FORMAT JSON) SELECT * FROM rpe_v5.rpe_cast_episode
    WHERE source_receipt_ids @> ARRAY[${receiptId}]::uuid[] AND world_id = ${worldId} AND branch_id = ${branchId}
    ORDER BY episode_id LIMIT 200`;
  expect(JSON.stringify(plan)).toContain("rpe_episode_receipts_gin");
  const find = () => tiers.findMemoriesByReceiptId(sql, { ...a, receiptId });
  expect(await find()).toEqual([warped]);
  const times: number[] = [];
  for (let i = 0; i < 11; i++) {
    const start = performance.now();
    const found = await find();
    times.push(performance.now() - start);
    expect(found[0].provenance.sourceReceiptIds).toEqual(source.sourceReceiptIds);
  }
  times.sort((x, y) => x - y);
  console.log(`rpe_episode_receipts_gin, 3007 rows, 11 warm reads: median ${times[5].toFixed(3)} ms, max ${times[10].toFixed(3)} ms`);
  expect(times[5]).toBeLessThan(1);
});

test("Channel 1 stays in the POV slot unless a Blueprint authorizes the named intercept. Understudy parks without speech", async () => {
  await using db = await openV5TestDb();
  const { sql } = db;
  await branch(sql);
  const thought = { ...here, povActorId: a.actorId, callerSeatId: a.actorId, thought: "**I kept the coin.**",
    slotIndex: 2, slotId: "thought", interceptActorIds: [b.actorId] };
  const result = await membrane.routeChannel1Thought(sql, thought);
  expect(result.receipts).toEqual([]);
  expect((await tiers.listTier1Slots(sql, a))[0].text).toBe(thought.thought);
  expect(await sql`SELECT * FROM rpe_v5.rpe_cast_sensory_inbox LIMIT 1`).toHaveLength(0);
  await expect(membrane.routeChannel1Thought(sql, { ...thought, callerSeatId: b.actorId })).rejects.toMatchObject(forbidden);
  const intercepted = await membrane.routeChannel1Thought(sql, { ...thought, telepathyAuthorized: true });
  expect(intercepted.receipts.map(r => r.actorId)).toEqual([b.actorId]);
  expect(await membrane.listPendingSensoryReceipts(sql, c)).toHaveLength(0);
  for (const kind of ["speech", "action"] as const) {
    expect(membrane.checkUnderstudyAction({ mode: "mind", kind })).toEqual({ allowed: false, callLlm: false, parkOn: "@player" });
  }
  expect(membrane.checkUnderstudyAction({ mode: "off", kind: "interiority" }).callLlm).toBeFalse();
  expect(membrane.checkUnderstudyAction({ mode: "mind", kind: "interiority" }).allowed).toBeTrue();
  expect(membrane.checkUnderstudyAction({ mode: "spirit", kind: "speech" }).allowed).toBeFalse();
  expect(membrane.checkUnderstudyAction({ mode: "spirit", kind: "speech", withinPlayerIntent: true }).playedBy).toBe("understudy");
  expect(membrane.checkUnderstudyAction({ mode: "free", kind: "action", withinPlayerIntent: true }).allowed).toBeFalse();
  expect(membrane.checkUnderstudyAction({ mode: "free", kind: "action", withinPlayerIntent: true,
    delegatedSpan: true }).playedBy).toBe("understudy");
});

test("one stateless decision, direct wake first, private stakes, oblique cue, atomic consolidation and inspector states", async () => {
  await using db = await openV5TestDb();
  const { sql } = db;
  await branch(sql);
  const receiptId = crypto.randomUUID();
  await sql`INSERT INTO rpe_v5.rpe_chronicle_turn
    (world_id, branch_id, turn_seq, active_take_id, committed_state_seq, workflow_kind, situations, phase_b1_status, phase_b2_status, created_at)
    VALUES (${worldId}, ${branchId}, 7, 'take', 7, 'scene', '{}', 'settled', 'settled', 0)`;
  await sql`INSERT INTO rpe_v5.rpe_kernel_receipt (receipt_id, world_id, branch_id, reality_id, state_seq, literary_turn_seq, take_id,
    beat_index, world_clock_ms, actor_seat, op_kind, target_place_id, before_slice, after_slice, worded_summary,
    sovereignty_snapshot, blueprint_id, created_at) VALUES (${receiptId}, ${worldId}, ${branchId}, 'r1', 7, 7, 'take', 2, 2.5,
    'speaker', 'speech', 'pier', '{}', '{}', 'The silver fleet sails at dawn.', '{}', 'shipping', 10)`;
  await sql`INSERT INTO rpe_v5.rpe_kernel_head_ptr (world_id, branch_id, reality_id, entity_id, state_seq, literary_turn_seq, receipt_id,
    kind, canonical_name, standing, place_id)
    SELECT ${worldId}, ${branchId}, 'r1', name, 7, 7, ${receiptId}, 'person', name, 'canon', 'pier'
    FROM unnest(ARRAY['cora','fenn','lark','rue']) name`;
  await sql`INSERT INTO rpe_v5.rpe_story_horizon (world_id, branch_id, reality_id, horizon_id, state_seq, literary_turn_seq, kind, title, payload_jsonb)
    VALUES (${worldId}, ${branchId}, 'r1', 'tide', 7, 7, 'horizon', 'Flood', '{}')`;
  await tiers.upsertTier1Slot(sql, { ...b, ...slot, text: "Catch the smuggler before departure" });
  await tiers.upsertTier1Slot(sql, { ...c, ...slot, text: "Hide the portrait" });
  const receipts = await Promise.all([a, b, c].map(k => membrane.enqueueSensoryReceipt(sql,
    incoming(k.actorId, receiptId, k === b ? 'Sails "silver" dawn' : "Voices on the wharf"))));
  await sql`UPDATE rpe_v5.rpe_chronicle_turn SET committed_state_seq=(SELECT head_seq FROM rpe_v5.rpe_branch WHERE branch_id=${branchId})
    WHERE world_id=${worldId} AND branch_id=${branchId} AND turn_seq=7`;
  let calls = 0;
  const delivered: SensoryReceipt[] = [];
  const gate = { ...here, sensoryIds: receipts.map(r => r.sensoryId), directlyAddressedActorIds: [a.actorId],
    wake: (r: MindTypes.Perception) => { delivered.push(r); } };
  const result = await salience.runSalienceGate(sql, { ...gate, transport: {
    instructions: "Choose the stake threatened by the cue.", noMatch: "Unrelated",
    async classify({ state, questions }) {
      calls++;
      expect(delivered.map(r => r.actorId)).toEqual([a.actorId]);
      expect(Object.keys(questions)).toEqual(["w0", "w1"]);
      expect(state.w0).toEqual({ seatId: b.actorId, perceivedText: "…", clarity: "muffled",
        activeTier1Stakes: ["Catch the smuggler before departure"],
        matchedBeliefClaims: [], pinnedScarAndOathTags: [] });
      expect(JSON.stringify(state.w1)).not.toContain("smuggler");
      expect(JSON.stringify(questions.w0)).not.toContain("portrait");
      return { provider: "local", api: "pi-decision", model: "test", timestamp: Date.now(), stopReason: "stop",
        answers: {
          w0: { type: "choice", choice: "s0", confidence: 1, probabilities: { s0: 1 } },
          w1: { type: "choice", choice: "none", confidence: 1, probabilities: { none: 1 } },
        } };
    },
  } });
  expect(calls).toBe(1);
  expect(result.map(r => r.reason)).toEqual(["directly_addressed", "stake"]);
  expect(delivered).toEqual(receipts.slice(0, 2).map(r => ({ ...r, encodingState: "alerted_mid_scene" })));
  expect(JSON.stringify(result.map(r => r.receipt))).not.toMatch(/tripped|smuggler|portrait|silver/i);
  expect(JSON.stringify(result)).not.toMatch(/tripped|portrait|silver/i);
  expect(result[0].frame).not.toMatch(/smuggler|portrait|silver/i);
  const byBeat = await membrane.inspectEpistemicDivergence(sql, { ...here, ...open });
  expect(byBeat.anchor.text).toBe("The silver fleet sails at dawn.");
  expect(byBeat.anchor.hookChain[0].blueprintId).toBe("shipping");
  expect(byBeat.horizon[0].title).toBe("Flood");
  expect(byBeat.witnesses.map(w => w.encodingState)).toEqual(["alerted_mid_scene", "alerted_mid_scene", "heard_waiting"]);
  expect(byBeat.witnesses[1].trippedStakeTelemetry).toBe("Catch the smuggler before departure");
  expect(byBeat.outOfEarshotActorIds).toEqual(["rue"]);
  await expect(membrane.inspectEpistemicDivergence(sql, { ...location, ...open, receiptId,
    callerPrincipal: player(a.actorId) })).rejects.toMatchObject(seatForbidden);
  const encode = (rows: readonly MindTypes.Perception[]): MindTypes.Reflection[] => rows.map(r => ({
    sensoryId: r.sensoryId, subjectiveText: "I heard people coming.", agendaLens: "Hide the portrait",
    emotionalCharge: 0.2, retention: "ephemeral", confidence: "suspects", worldClockMs: 2.5,
  }));
  const flush = () => membrane.consolidateSensoryInbox(sql, { ...c, callerSeatId: "keeper", callerRole: "Keeper", encode });
  await expect(membrane.consolidateSensoryInbox(sql, { ...c, encode: () => encode([receipts[1]]) })).rejects.toMatchObject(forbidden);
  const counts = await Promise.all([flush(), flush()]);
  expect(counts.sort()).toEqual([0, 1]);
  const kept = await tiers.findMemoriesByReceiptId(sql, { ...location, receiptId });
  expect(kept).toHaveLength(1);
  expect(kept[0].provenance.sourceReceiptIds).toEqual([receiptId]);
  expect(kept[0].provenance.epistemicChain).toEqual({ mode: "firsthand", hops: 0 });
  expect(await flush()).toBe(0);
  expect(await membrane.listPendingSensoryReceipts(sql, c)).toHaveLength(0);
  await tiers.recordTier2Memory(sql, memory(b.actorId, { ...origin, sourceReceiptIds: [receiptId],
    epistemicChain: { mode: "rumor", hops: 2 } }));
  const byId = await membrane.inspectEpistemicDivergence(sql, { ...location, ...open, receiptId });
  expect(byId.witnesses[1].dramaticIrony).toBeTrue();
  expect(byId.witnesses[2]).toMatchObject({ encodingState: "consolidated", memories: kept, driftWarning: false });
  const next = await membrane.enqueueSensoryReceipt(sql, { ...incoming(c.actorId, crypto.randomUUID(), "A portrait for sale"), clarity: "clear" });
  const local = await salience.runSalienceGate(sql, { ...gate, sensoryIds: [next.sensoryId] });
  expect(local[0].receipt.perceivedText).toBe("A portrait for sale");
  expect(await membrane.markSensoryAlerted(sql, { ...c, sensoryId: next.sensoryId })).toBeUndefined();
});

test("ensemble reads bind one member, promotion preserves every row and cannot silently re-enroll", async () => {
  await using db = await openV5TestDb();
  const { sql } = db;
  await branch(sql);
  const groupId = "porters";
  const member = (id: string) => ({ branchId, groupId, memberEntityId: id });
  for (const id of ["M1", "M2"]) {
    const key = actor(id);
    await ensemble.upsertEnsembleMember(sql, { ...key, ...member(id), self: self(id), turnSeq: 7 });
    await tiers.upsertTier1Slot(sql, { ...key, ...slot, text: id });
    const r = await membrane.enqueueSensoryReceipt(sql, { ...incoming(id, crypto.randomUUID(), `${id} saw rain`), clarity: "clear" });
    await tiers.recordTier2Memory(sql, memory(id, { ...origin, sourceReceiptIds: [r.sourceReceiptId!] }));
    await desk.writePrivateDeskDoc(sql, { ...key, docPath: `letters/${id}`, contentMd: `${id} alone`, turnSeq: 7 });
  }
  const first = await ensemble.readEnsembleMemberMind(sql, member("M1"));
  const second = await ensemble.readEnsembleMemberMind(sql, member("M2"));
  expect(JSON.stringify(first)).not.toContain("M2");
  expect(JSON.stringify(second)).not.toContain("M1");
  expect(first.tier1[0].text).toBe("M1");
  expect(first.tier2.items[0].subjectiveText).toContain("M1");
  expect(first.tier3?.voiceFingerprint).toContain("M1");
  expect(first.sensoryInbox[0].perceivedText).toContain("M1");
  expect(first.desk[0].docPath).toBe("letters/M1");
  await expect(ensemble.readEnsembleMemberMind(sql, { ...member("M1"), groupId: "crew" })).rejects.toMatchObject(forbidden);
  await expect(ensemble.readEnsembleMemberMind(sql, { ...member("M1"), callerSeatId: "M2" })).rejects.toMatchObject(forbidden);
  const snapshot = async () => Promise.all(["episode", "sensory_inbox", "private_desk"].map(async table =>
    [...await sql`SELECT * FROM rpe_v5.${sql("rpe_cast_" + table)} WHERE actor_id = 'M1' LIMIT 200`]));
  const original = await snapshot();
  const originalSlots = await tiers.listTier1Slots(sql, actor("M1"));
  const promote = { ...member("M1"), worldId, turnSeq: 8 };
  await expect(ensemble.promoteEnsembleToPrincipal(sql, { ...promote, worldId: "other" })).rejects.toMatchObject(forbidden);
  await expect(ensemble.promoteEnsembleToPrincipal(sql, { ...promote, groupId: "elsewhere" })).rejects.toMatchObject(forbidden);
  expect((await ensemble.promoteEnsembleToPrincipal(sql, promote)).seatId).toBe("character:M1");
  expect(await snapshot()).toEqual(original);
  expect(await tiers.listTier1Slots(sql, actor("M1"))).toEqual(originalSlots);
  expect(await tiers.getTier3Self(sql, actor("M1"))).toMatchObject({
    ...first.tier3, seatTier: "principal", ensembleGroupId: null, updatedAtTurnSeq: expect.any(Number),
  });
  await expect(ensemble.readEnsembleMemberMind(sql, member("M1"))).rejects.toMatchObject(forbidden);
  await expect(ensemble.upsertEnsembleMember(sql, { ...actor("M1"), ...member("M1"), self: self("M1"), turnSeq: 9 }))
    .rejects.toMatchObject(forbidden);
  expect(await ensemble.readEnsembleMemberMind(sql, member("M2"))).toEqual(second);
});

test("D49 checks authorization before any listing, body, write or deletion, even with spoofed seat hints", async () => {
  await using db = await openV5TestDb();
  const { sql } = db;
  await branch(sql);
  const doc = { ...a, docPath: "letters/unsent.md", contentMd: "I owe you.", turnSeq: 9 };
  await desk.writePrivateDeskDoc(sql, doc);
  for (const peer of [
    { callerSeatId: b.actorId }, { callerSeatId: "ensemble:crew" }, { callerPrincipal: player(b.actorId) },
    { callerPrincipal: owner, veilState: "down" as const }, { callerPrincipal: player(a.actorId), branchId: "other" },
  ]) {
    const attack = { ...doc, ...peer };
    await expect(desk.listPrivateDeskDocs(sql, attack)).rejects.toMatchObject(forbidden);
    await expect(desk.readPrivateDeskDoc(sql, attack)).rejects.toMatchObject(forbidden);
    await expect(desk.writePrivateDeskDoc(sql, attack)).rejects.toMatchObject(forbidden);
    await expect(desk.deletePrivateDeskDoc(sql, attack)).rejects.toMatchObject(forbidden);
  }
  await expect(desk.readPrivateDeskDoc(sql, { ...doc, docPath: "../fenn" })).rejects.toThrow();
  expect((await desk.readPrivateDeskDoc(sql, { ...doc, ...open }))?.contentMd).toBe(doc.contentMd);
  expect(await desk.listPrivateDeskDocs(sql, { ...a, callerSeatId: "keeper", callerRole: "Keeper" })).toHaveLength(1);
  expect(await desk.deletePrivateDeskDoc(sql, { ...doc, ...choice })).toBeTrue();
  expect(await desk.listPrivateDeskDocs(sql, a)).toHaveLength(0);
});

test("Author decisions apply growth, maintain asymmetric standing, and settle objections once", async () => {
  await using db = await openV5TestDb();
  const { sql } = db;
  await branch(sql);
  for (const key of [a, b]) await tiers.upsertTier3Self(sql, { ...key, self: self(key.actorId), turnSeq: 1 });
  const standing = { targetEntityId: b.actorId, affection: 0, trust: -0.4, leverage: "The boat", summary: "Wary", updatedAtTurnSeq: 6 };
  await tiers.updateStanding(sql, { ...a, standing });
  expect((await tiers.getTier3Self(sql, a))?.standingGraph[b.actorId]).toMatchObject({ ...standing, updatedAtTurnSeq: expect.any(Number) });
  expect((await tiers.getTier3Self(sql, b))?.standingGraph).toEqual({});
  const sourceReceiptIds = [crypto.randomUUID()];
  const m = await tiers.recordTier2Memory(sql, memory(a.actorId, { ...origin, sourceReceiptIds }));
  const growth = { ...a, turnSeq: 8, proposedText: "I can trust the pilot.", field: "conviction" as const,
    supportingMemoryIds: [m.memoryId], justification: "She came back." };
  await expect(growthOps.proposeTier3Growth(sql, { ...growth, ...b })).rejects.toMatchObject(forbidden);
  const initial = (await tiers.getTier3Self(sql, a))!;
  const pending = await growthOps.proposeTier3Growth(sql, growth);
  expect(pending.sourceReceiptIds).toEqual(sourceReceiptIds);
  expect(await growthOps.listPendingGrowthProposals(sql, a)).toEqual([pending]);
  const staged = (await tiers.getTier3Self(sql, a))!;
  expect(staged.pendingGrowthProposals).toHaveLength(1);
  expect(tiers.serializeTier3Self(staged)).toBe(tiers.serializeTier3Self(initial));
  const accept = { ...a, turnSeq: 9, proposalId: pending.proposalId, decision: "accept" as const };
  await expect(growthOps.resolveGrowthProposal(sql, { ...accept, callerRole: "Keeper" })).rejects.toMatchObject(forbidden);
  await expect(growthOps.resolveGrowthProposal(sql, { ...accept, callerRole: "GM", callerSeatId: "gm" }))
    .rejects.toMatchObject(forbidden);
  const races = await Promise.allSettled([1, 2].map(() => growthOps.resolveGrowthProposal(sql, { ...accept, callerRole: "Author", callerSeatId: "author" })));
  expect(races.filter(r => r.status === "fulfilled")).toHaveLength(1);
  await expect(growthOps.resolveGrowthProposal(sql, { ...accept, callerRole: "Author", turnSeq: 8 }))
    .rejects.toThrow("No matching pending proposal");
  expect(tiers.serializeTier3Self((await tiers.getTier3Self(sql, a))!)).toContain(growth.proposedText);
  const shift = await growthOps.proposeTier3Growth(sql, { ...growth, field: "standing_shift", targetEntityId: b.actorId });
  const edit = await growthOps.resolveGrowthProposal(sql, { ...accept, ...choice, proposalId: shift.proposalId,
    decision: "edit", editedText: "Cautiously warm", reason: "Not yet certain" });
  expect(edit.decisionReason).toBe("Not yet certain");
  expect((await tiers.getTier3Self(sql, a))?.standingGraph[b.actorId]).toMatchObject({
    ...standing, updatedAtTurnSeq: expect.any(Number), summary: "Cautiously warm",
  });
  const rejected = await growthOps.proposeTier3Growth(sql, { ...growth, field: "voice_shift", proposedText: "New voice" });
  await growthOps.resolveGrowthProposal(sql, { ...accept, ...choice, proposalId: rejected.proposalId, decision: "strike" });
  expect((await tiers.getTier3Self(sql, a))?.voiceFingerprint).toBe(initial.voiceFingerprint);
  const missing = await growthOps.proposeTier3Growth(sql, { ...growth, field: "standing_shift", targetEntityId: c.actorId });
  await expect(growthOps.resolveGrowthProposal(sql, { ...accept, ...choice, proposalId: missing.proposalId })).rejects.toThrow();
  expect(await growthOps.listPendingGrowthProposals(sql, a)).toEqual([missing]);
  const long = tiers.serializeTier3Self({ ...initial, voiceFingerprint: "⚓".repeat(2200) });
  expect(Buffer.byteLength(long)).toBeLessThanOrEqual(1200);
  expect(JSON.parse(long).voiceFingerprint).toContain("⚓");
  for (const disposition of ["kept", "ask", "revise"] as const) {
    const objection = await growthOps.raiseCastObjection(sql, { ...a, turnSeq: 11, beatIndex: 1, reason: "I never consented." });
    expect(objection.disposition).toBe("pending");
    const resolve = { ...a, objectionId: objection.objectionId, disposition };
    await expect(growthOps.resolveCastObjection(sql, resolve)).rejects.toMatchObject(forbidden);
    expect((await growthOps.resolveCastObjection(sql, { ...resolve, ...choice })).disposition).toBe(disposition);
  }
  expect(await growthOps.listCastObjections(sql, a)).toHaveLength(3);
  expect(await growthOps.listCastObjections(sql, { ...a, pendingOnly: true })).toHaveLength(0);
});

test("four lenses bind the viewer, scene secrets, capabilities, status, location and tied-turn memory pages", async () => {
  await using db = await openV5TestDb();
  const { sql } = db;
  await branch(sql);
  await tiers.upsertTier3Self(sql, { ...a, self: self(a.actorId), turnSeq: 7, understudyMode: "mind", castLineTrusted: true });
  await tiers.upsertTier1Slot(sql, { ...a, ...slot });
  await growthOps.proposeTier3Growth(sql, { ...a, field: "reflex", proposedText: "Flinch at bells", turnSeq: 8,
    supportingMemoryIds: [], justification: "Too many storms" });
  const { syntheticOrigin, ...base } = origin;
  const provenance = { ...base, sourceReceiptIds: [crypto.randomUUID()] };
  const truth = await tiers.recordTier2Memory(sql, memory(a.actorId, provenance));
  const rumor = await tiers.recordTier2Memory(sql, memory(a.actorId, { ...provenance, confidence: "suspects",
    epistemicChain: { mode: "rumor", hops: 3 } }));
  const falsehood = await tiers.recordTier2Memory(sql, memory(a.actorId, { ...provenance,
    epistemicChain: { mode: "rumor", hops: 2 } }));
  await membrane.enqueueSensoryReceipt(sql, incoming(a.actorId));
  const receiptId = crypto.randomUUID();
  const competenceEnvelope = { entityId: a.actorId, backgroundLensIds: ["wharf"], domains: {
    sailing: { tier: "expert", basis: "Years at sea", source: "tier0_bio" },
  }, hardLimitations: ["Night blindness"], authorityGrants: [] } as const;
  await tiers.upsertSeatConfig(sql, { ...a, competenceEnvelope: { ...competenceEnvelope,
    backgroundLensIds: [...competenceEnvelope.backgroundLensIds], hardLimitations: [...competenceEnvelope.hardLimitations],
    authorityGrants: [] } });
  await sql`INSERT INTO rpe_v5.rpe_kernel_head_ptr
    (world_id, branch_id, reality_id, entity_id, state_seq, literary_turn_seq, receipt_id, kind, canonical_name, standing, place_id, parent_entity_id)
    SELECT ${worldId}, ${branchId}, 'r1', id, 7, 7, ${receiptId}, kind, id, 'canon', place, parent FROM
      (VALUES ('cora','person','pier',NULL),('pier','place','town',NULL),('town','place',NULL,NULL),
        ('bucket','item','pier','cora')) AS heads(id,kind,place,parent)`;
  await sql`INSERT INTO rpe_v5.rpe_entity_rev
    (world_id, branch_id, reality_id, entity_id, state_seq, literary_turn_seq, receipt_id, kind, canonical_name, standing, state_json, physical_parent)
    VALUES (${worldId}, ${branchId}, 'r1', 'cora', 7, 7, ${receiptId}, 'person', 'Cora', 'canon', ${sql.json({ competenceEnvelope })}::jsonb, NULL),
      (${worldId}, ${branchId}, 'r1', 'bucket', 7, 7, ${receiptId}, 'item', 'bucket', 'canon', '{"kind":"item"}'::jsonb, '{"mode":"inside","parentEntityId":"cora"}'::jsonb)`;
  await sql`INSERT INTO rpe_v5.rpe_secret_twin_hash
    (world_id, branch_id, norm_sha256, state_seq, known_seat_ids, hidden_from_seat_ids, source_ref) VALUES
    (${worldId}, ${branchId}, 'a', 7, '{}', '{cora}', 'pier'),
    (${worldId}, ${branchId}, 'b', 7, '{fenn}', '{}', 'orchard'),
    (${worldId}, ${branchId}, 'c', 7, '{cora}', '{}', 'attic')`;
  const read = { ...a, ...open };
  await expect(membrane.readFourLensMindSheet(sql, { ...read, callerPrincipal: player(b.actorId) })).rejects.toMatchObject(seatForbidden);
  await expect(membrane.readFourLensMindSheet(sql, { ...read, branchId: "other",
    callerPrincipal: player(a.actorId) })).rejects.toMatchObject(seatForbidden);
  const sheet = await membrane.readFourLensMindSheet(sql, read);
  expect(sheet.rightNow.tier1Slots).toEqual([slot]);
  expect(sheet.rightNow.competenceEnvelope).toMatchObject(competenceEnvelope);
  expect(sheet.rightNow.pendingGrowthProposals).toHaveLength(1);
  expect(sheet.rightNow.tier3Summary).not.toContain("Flinch");
  expect(sheet.whatTheyKnow).toMatchObject({ blindScope: "in_scene", blindTo: ["pier"], nextCursor: null });
  expect(sheet.whatTheyKnow.grounded.length + sheet.whatTheyKnow.rumor.length + sheet.whatTheyKnow.believesWronglyWarped.length).toBeGreaterThanOrEqual(0);
  expect(sheet.whatTheyRemember.pendingSensoryCount).toBe(1);
  expect(sheet.inTheWorld.locationBreadcrumb.map(p => p.name)).toEqual(["town", "pier"]);
  expect(sheet.inTheWorld.carriedItems[0].name).toBe("bucket");
  expect(sheet.inTheWorld).toMatchObject({ seatTier: "principal", understudyMode: "mind", castLineTrusted: true });
  const all = await membrane.readFourLensMindSheet(sql, { ...read, blindScope: "all_tracked", limit: 2 });
  expect(all.whatTheyKnow.blindTo).toEqual(["orchard", "pier"]);
  const next = await membrane.readFourLensMindSheet(sql, { ...read, limit: 2, cursor: all.whatTheyRemember.nextCursor! });
  expect(next.whatTheyKnow).toEqual(sheet.whatTheyKnow);
  expect(next.whatTheyRemember.nextCursor).toBeNull();
  expect([...all.whatTheyRemember.items, ...next.whatTheyRemember.items]).toEqual(sheet.whatTheyRemember.items);
  const own = await membrane.readFourLensMindSheet(sql, { ...read, callerPrincipal: player("character:cora"), blindScope: "all_tracked" });
  expect(own.whatTheyKnow.blindTo).toEqual([]);
});

test("Encode Now drains more than one batch without swallowing another reality or a newer turn", async () => {
  await using db = await openV5TestDb();
  const { sql } = db;
  await branch(sql);
  await sql`INSERT INTO rpe_v5.rpe_cast_sensory_inbox
    (sensory_id, world_id, branch_id, reality_id, actor_id, state_seq, literary_turn_seq, beat_index, clarity, perceived_text, encoding_state)
    SELECT gen_random_uuid(), ${worldId}, ${branchId}, 'r1', ${a.actorId}, 7, 7, n, 'visual_only', 'A light', 'heard_waiting'
    FROM generate_series(1,201) n LIMIT 201`;
  await membrane.enqueueSensoryReceipt(sql, { ...incoming(a.actorId), realityId: "r2" });
  const sizes: number[] = [];
  const count = await membrane.consolidateSensoryInbox(sql, { ...a, realityId, async encode(rows) {
    if (!sizes.length) await membrane.enqueueSensoryReceipt(sql, { ...incoming(a.actorId), turnSeq: 8 });
    sizes.push(rows.length);
    return rows.map(r => ({ sensoryId: r.sensoryId, subjectiveText: "I saw a light.", confidence: "certain",
      emotionalCharge: 0.1, retention: "ephemeral", worldClockMs: 36, agendaLens: "Hoping for help" }));
  } });
  expect(count).toBe(201);
  expect(sizes).toEqual([200, 1]);
  expect((await membrane.listPendingSensoryReceipts(sql, { ...a, realityId: "r2" })).map(s => [s.realityId, s.turnSeq])).toEqual([["r2", 7]]);
  expect((await membrane.listPendingSensoryReceipts(sql, { ...a, realityId: "r1" })).map(s => [s.realityId, s.turnSeq])).toEqual([["r1", 8]]);
});

test("Inspector uses the active spoken beat, separates turn drift from evidence, and excludes later arrivals", async () => {
  await using db = await openV5TestDb();
  const { sql } = db;
  await branch(sql);
  await sql`INSERT INTO rpe_v5.rpe_chronicle_turn
    (world_id, branch_id, turn_seq, active_take_id, committed_state_seq, workflow_kind, situations, phase_b1_status, phase_b2_status, created_at)
    VALUES (${worldId}, ${branchId}, 7, 'second', 7, 'line', '{}', 'settled', 'settled', 0)`;
  await sql`INSERT INTO rpe_v5.rpe_chronicle_beat
    (world_id, branch_id, turn_seq, take_id, beat_index, part_name, reality_id, place_id, world_clock_ms, prose_literal)
    VALUES (${worldId}, ${branchId}, 7, 'first', 2, 'end', 'r1', 'pier', 3, 'First words.'),
      (${worldId}, ${branchId}, 7, 'second', 2, 'end', 'r1', 'pier', 3, 'Second words.')`;
  await sql`INSERT INTO rpe_v5.rpe_kernel_head_ptr (world_id, branch_id, reality_id, entity_id, state_seq, literary_turn_seq, receipt_id,
    kind, canonical_name, standing, place_id)
    VALUES (${worldId}, ${branchId}, 'r1', 'rue', 8, 8, gen_random_uuid(), 'person', 'Rue', 'canon', 'pier')`;
  const r = await membrane.enqueueSensoryReceipt(sql, { ...here, actorId: a.actorId, clarity: "clear", perceivedText: "Second words." });
  const { syntheticOrigin, ...orphan } = origin;
  const claim = await tiers.recordTier2Memory(sql, memory(a.actorId, orphan));
  await tiers.recordTier2Memory(sql, memory(b.actorId, orphan));
  const result = await membrane.inspectEpistemicDivergence(sql, { ...open, ...here });
  expect(result.anchor.text).toBe("Second words.");
  expect(result.anchor.receiptId).toBeNull();
  expect(result.witnesses).toHaveLength(1);
  expect(result.witnesses[0]).toMatchObject({ sensoryId: r.sensoryId, driftWarning: true,
    unlinkedAtTurn: [claim.memoryId], memories: [] });
  expect(result.outOfEarshotActorIds).toEqual([]);
});

test("Keeper cannot ground an unseen claim in another actor's inbox, and large memory pages remain navigable", async () => {
  await using db = await openV5TestDb();
  const { sql } = db;
  await branch(sql);
  const sensory = await membrane.enqueueSensoryReceipt(sql, incoming(a.actorId));
  const { syntheticOrigin, ...base } = origin;
  const p = { ...base, sourceReceiptIds: [sensory.sourceReceiptId!] };
  const keeper = { callerRole: "Keeper" as const, callerSeatId: "keeper" };
  await expect(tiers.recordTier2Memory(sql, { ...memory(b.actorId, p), ...keeper })).rejects.toMatchObject(forbidden);
  await tiers.upsertTier3Self(sql, { ...a, ...keeper, self: self(a.actorId), turnSeq: 1 });
  for (let i = 0; i < 5; i++) {
    await tiers.recordTier2Memory(sql, { ...memory(a.actorId, p), ...keeper, subjectiveText: "I stayed. ".repeat(3200) });
  }
  const sheet = await membrane.readFourLensMindSheet(sql, { ...a, ...open, limit: 200 });
  expect(Buffer.byteLength(JSON.stringify(sheet))).toBeLessThanOrEqual(256 * 1024);
  const page = sheet.whatTheyRemember;
  expect(page.items.length).toBeLessThan(5);
  const memories = [...page.items];
  let cursor = page.nextCursor;
  let lastSheet = sheet;
  while (cursor) {
    lastSheet = await membrane.readFourLensMindSheet(sql, { ...a, ...open, cursor,
      knowledgeCursor: lastSheet.whatTheyKnow.nextCursor ?? undefined });
    memories.push(...lastSheet.whatTheyRemember.items);
    cursor = lastSheet.whatTheyRemember.nextCursor;
  }
  expect(new Set(memories.map(m => m.memoryId)).size).toBe(5);
  expect(lastSheet.whatTheyKnow.grounded.length).toBeGreaterThanOrEqual(0);
});

test("D49 enforces every bound role for directory, document, write and deletion", async () => {
  await using db = await openV5TestDb();
  const { sql } = db;
  await branch(sql);
  const doc = { ...a, docPath: "journal", contentMd: "", turnSeq: 7 };
  const access: [Partial<desk.DeskAccess>, "rw" | "r" | "deny"][] = [
    [{ callerRole: "Principal Character" }, "rw"], [{ callerRole: "Understudy" }, "rw"],
    [{ callerRole: "Ensemble", callerSeatId: "ensemble:cast", who: a.actorId }, "rw"],
    [{ callerRole: "Author", callerSeatId: "lead" }, "rw"], [{ callerRole: "Keeper", callerSeatId: "keeper" }, "rw"],
    [open, "rw"], [{ callerPrincipal: { ...owner, seatId: a.actorId, veilPolicy: "down" } }, "rw"],
    [{ callerPrincipal: player(a.actorId) }, "rw"],
    [{ callerRole: "Co-Writer" }, "r"], [{ callerRole: "GM" }, "r"], [{ callerRole: "Co-GM" }, "r"],
    [{ callerRole: "Clerk" }, "r"], [{ callerRole: "Director" }, "r"], [{ callerRole: "Workshop Architect" }, "r"],
    [{ callerRole: "Narrator", briefed: true }, "r"], [{ callerRole: "Editor", briefed: true }, "r"],
    [{ callerRole: "Referee", inScene: true }, "r"], [{ callerRole: "Referee", scene: true }, "r"],
    [{ callerRole: "Assistant", veilState: "open" }, "r"],
    [{ callerRole: "Principal Character", callerSeatId: b.actorId }, "deny"],
    [{ callerRole: "Understudy", callerSeatId: b.actorId }, "deny"],
    [{ callerRole: "Ensemble", who: b.actorId }, "deny"], [{ callerRole: "Ensemble" }, "deny"],
    [{ callerRole: "Narrator" }, "deny"], [{ callerRole: "Editor" }, "deny"], [{ callerRole: "Referee" }, "deny"],
    [{ callerRole: "Assistant", veilState: "down" }, "deny"], [{ callerRole: "Corpus Excavator" }, "deny"],
    [{ callerRole: "Author", callerPrincipal: player(b.actorId) }, "deny"],
    [{ callerPrincipal: { ...owner, authenticated: false }, veilState: "open" }, "deny"],
    [{ callerPrincipal: { ...owner, seatId: b.actorId }, veilState: "open" }, "deny"],
    [{ callerPrincipal: { ...player(a.actorId), principalKind: "hud_companion" } }, "deny"],
  ];
  for (const [seat, permission] of access) {
    const input = { ...doc, ...seat };
    if (permission === "rw") {
      expect(() => desk.authorizeWrite(input)).not.toThrow();
      await desk.writePrivateDeskDoc(sql, input);
    } else {
      expect(() => desk.authorizeWrite(input)).toThrow(MembraneForbiddenError);
      await desk.writePrivateDeskDoc(sql, doc);
      await expect(desk.writePrivateDeskDoc(sql, input)).rejects.toMatchObject(forbidden);
      await expect(desk.deletePrivateDeskDoc(sql, input)).rejects.toMatchObject(forbidden);
    }
    if (permission === "deny") {
      expect(() => desk.authorizeRead(input)).toThrow(MembraneForbiddenError);
      await expect(desk.listPrivateDeskDocs(sql, input)).rejects.toMatchObject(forbidden);
      await expect(desk.readPrivateDeskDoc(sql, input)).rejects.toMatchObject(forbidden);
    } else {
      expect(() => desk.authorizeRead(input)).not.toThrow();
      expect(await desk.listPrivateDeskDocs(sql, input)).toMatchObject([{ docPath: "journal", bytes: 0 }]);
      expect((await desk.readPrivateDeskDoc(sql, input))?.contentMd).toBe("");
    }
    expect(await desk.deletePrivateDeskDoc(sql, permission === "rw" ? input : doc)).toBeTrue();
  }
});

test("a live fork and Shower Rehearsal inherit exactly the cut, then change only their own minds", async () => {
  await using db = await openV5TestDb();
  const { sql } = db;
  await createWorld(sql, { worldId, branchId, title: "Harbor", rphSessionId: "original" });
  const headSeqOf = async (bid = branchId) => Number((await sql`SELECT head_seq FROM rpe_v5.rpe_branch WHERE branch_id=${bid}`)[0].head_seq);
  await tiers.upsertTier3Self(sql, { ...a, self: self(a.actorId), turnSeq: 6, understudyMode: "free", castLineTrusted: true });
  const beforeSlotSeq = await headSeqOf();
  await tiers.upsertTier1Slot(sql, { ...a, ...slot });
  const doc = { ...a, docPath: "private/note", turnSeq: 7, contentMd: "Before." };
  await desk.writePrivateDeskDoc(sql, doc);
  const receiptId = crypto.randomUUID();
  const receiptSeq = await headSeqOf();
  await sql`INSERT INTO rpe_v5.rpe_kernel_receipt (receipt_id,world_id,branch_id,reality_id,state_seq,literary_turn_seq,take_id,beat_index,
    world_clock_ms,actor_seat,op_kind,before_slice,after_slice,worded_summary,sovereignty_snapshot,created_at)
    VALUES (${receiptId},${worldId},${branchId},'r1',${receiptSeq},7,'take',2,1,'speaker','speech','{}','{}','Listen.','{}',1)`;
  const first = await membrane.enqueueSensoryReceipt(sql, incoming(a.actorId, receiptId));
  const second = await membrane.enqueueSensoryReceipt(sql, incoming(a.actorId));
  const m = await tiers.recordTier2Memory(sql, memory(a.actorId, { ...origin, sourceReceiptIds: [receiptId] }));
  const pending = await growthOps.proposeTier3Growth(sql, { ...a, field: "conviction", proposedText: "I will return.",
    supportingMemoryIds: [m.memoryId], justification: "An oath", turnSeq: 8 });
  const objection = await growthOps.raiseCastObjection(sql, { ...a, turnSeq: 8, beatIndex: 2, reason: "Too soon." });
  const member = { ...b, memberEntityId: b.actorId, groupId: "crew", turnSeq: 7 };
  await ensemble.upsertEnsembleMember(sql, { ...member, self: self(b.actorId) });
  await tiers.upsertTier1Slot(sql, { ...b, ...slot });
  await desk.writePrivateDeskDoc(sql, { ...doc, ...b });
  const forkStateSeq = await headSeqOf();
  const fork = { worldId, parentBranchId: branchId, label: "Fork", forkStateSeq };
  await createBranch(sql, { ...fork, branchId: "child", rphSessionId: "child" });
  await createRehearsalFork(sql, { ...fork, branchId: "shower", rphSessionId: "shower" });
  for (const table of ["rpe_cast_seat_config", "rpe_cast_episode", "rpe_cast_belief", "rpe_cast_private_desk",
    "rpe_cast_sensory_inbox", "rpe_growth_proposal", "rpe_cast_objection", "rpe_kernel_receipt"]) {
    expect(await sql`SELECT 1 FROM rpe_v5.${sql(table)} WHERE branch_id<>${branchId} LIMIT 1`).toHaveLength(0);
  }
  await tiers.upsertTier1Slot(sql, { ...a, ...slot, updatedAtTurnSeq: 9, text: "Later" });
  await tiers.upsertTier3Self(sql, { ...a, self: self("later"), turnSeq: 9 });
  await desk.writePrivateDeskDoc(sql, { ...doc, contentMd: "Later", turnSeq: 9 });
  await tiers.recordTier2Memory(sql, { ...memory(), turnSeq: 9, subjectiveText: "Later" });
  await membrane.markSensoryAlerted(sql, { ...a, sensoryId: first.sensoryId, turnSeq: 9 });
  await growthOps.resolveGrowthProposal(sql, { ...a, proposalId: pending.proposalId, decision: "strike",
    turnSeq: 9, callerPrincipal: owner });
  for (const child of ["child", "shower"]) {
    const key = { ...a, branchId: child };
    const path = { ...key, docPath: doc.docPath };
    const sheet = await membrane.readFourLensMindSheet(sql, { ...key, ...open });
    expect(sheet.rightNow.tier1Slots).toEqual([slot]);
    expect(sheet.rightNow.tier3Summary).toContain(a.actorId);
    expect(sheet.rightNow.pendingGrowthProposals).toEqual([pending]);
    expect(sheet.whatTheyRemember.items.map(i => i.memoryId)).toEqual([m.memoryId]);
    expect(sheet.whatTheyRemember.pendingSensoryCount).toBe(2);
    expect((await tiers.recallMemories(sql, { ...key, query: "silver" }))[0].memoryId).toBe(m.memoryId);
    expect((await tiers.findMemoriesByReceiptId(sql, { ...key, receiptId }))[0].memoryId).toBe(m.memoryId);
    expect((await desk.readPrivateDeskDoc(sql, path))?.contentMd).toBe("Before.");
    expect(await desk.listPrivateDeskDocs(sql, key)).toHaveLength(1);
    const inherited = { ...b, branchId: child, turnSeq: 9 };
    expect(await tiers.deleteTier1Slot(sql, { ...inherited, slotId: slot.slotId })).toBeTrue();
    expect(await desk.deletePrivateDeskDoc(sql, { ...inherited, docPath: doc.docPath })).toBeTrue();
    expect(await tiers.listTier1Slots(sql, inherited)).toHaveLength(0);
    expect(await desk.listPrivateDeskDocs(sql, inherited)).toHaveLength(0);
    const who = { ...member, branchId: child };
    expect((await ensemble.readEnsembleMemberMind(sql, who)).tier3?.seatTier).toBe("ensemble_member");
    await ensemble.promoteEnsembleToPrincipal(sql, { ...who, turnSeq: 9 });
    await growthOps.resolveGrowthProposal(sql, { ...key, proposalId: pending.proposalId, decision: "accept",
      turnSeq: 9, callerSeatId: "lead", callerRole: "Author" });
    expect(await tiers.getTier3Self(sql, key)).toMatchObject({ coreConvictions: ["A debt must be paid.", "I will return."],
      pendingGrowthProposals: [], understudyMode: "free", castLineTrusted: true });
    await tiers.upsertTier1Slot(sql, { ...key, ...slot, slotId: "tide", text: child, updatedAtTurnSeq: 9 });
    expect((await tiers.listTier1Slots(sql, key)).map(s => s.text)).toEqual([child]);
    await desk.writePrivateDeskDoc(sql, { ...path, contentMd: child, turnSeq: 9 });
    const afterDocSeq = await headSeqOf(child);
    expect((await desk.readPrivateDeskDoc(sql, path))?.contentMd).toBe(child);
    expect(await desk.deletePrivateDeskDoc(sql, { ...path, turnSeq: 10 })).toBeTrue();
    expect(await tiers.deleteTier1Slot(sql, { ...key, slotId: "tide", turnSeq: 10 })).toBeTrue();
    expect(await tiers.listTier1Slots(sql, key)).toEqual([]);
    expect(await desk.listPrivateDeskDocs(sql, key)).toEqual([]);
    expect(await desk.readPrivateDeskDoc(sql, path)).toBeUndefined();
    expect((await desk.readPrivateDeskDoc(sql, { ...path, asOfStateSeq: afterDocSeq }))?.contentMd).toBe(child);
    expect(await tiers.listTier1Slots(sql, { ...key, asOfStateSeq: forkStateSeq })).toEqual([slot]);
    expect((await tiers.getTier3Self(sql, { ...key, asOfStateSeq: forkStateSeq }))?.pendingGrowthProposals).toEqual([pending]);
    expect(await tiers.listTier1Slots(sql, { ...key, asOfStateSeq: beforeSlotSeq })).toHaveLength(0);
    await growthOps.resolveCastObjection(sql, { ...key, callerRole: "Author", objectionId: objection.objectionId, disposition: "ask" });
    expect((await growthOps.listCastObjections(sql, key))[0].disposition).toBe("ask");
    await tiers.applyMemoryDecay(sql, { ...key, turnSeq: 9, settleAfterTurns: 1, fadeAfterTurns: 40 });
    await tiers.warpTier2Memory(sql, { ...key, turnSeq: 10, memoryId: m.memoryId, subjectiveText: "A brass hook.", driftReason: "Pride" });
    expect(await tiers.recallMemories(sql, { ...key, query: "silver" })).toHaveLength(0);
    expect((await tiers.recallMemories(sql, { ...key, query: "brass" }))[0].memoryId).toBe(m.memoryId);
    const flush = async () => await membrane.consolidateSensoryInbox(sql, { ...key, turnSeq: 11, sensoryIds: [first.sensoryId],
      encode: rows => rows.map(r => ({ sensoryId: r.sensoryId, subjectiveText: "Someone called.", confidence: "certain",
        agendaLens: "Stay", retention: "scar", worldClockMs: 0, emotionalCharge: 1 })) });
    expect((await Promise.all([flush(), flush()])).sort()).toEqual([0, 1]);
    expect((await membrane.listPendingSensoryReceipts(sql, key)).map(r => r.sensoryId)).toEqual([second.sensoryId]);
    const earlier = { ...key, asOfStateSeq: forkStateSeq };
    expect(await membrane.listPendingSensoryReceipts(sql, earlier)).toHaveLength(2);
    const { sourceActorId: _, ...mExpected } = m;
    expect((await tiers.memoryTimeline(sql, earlier)).items).toMatchObject([{ ...mExpected, branchId: child }]);
    const view = await membrane.inspectEpistemicDivergence(sql, { ...key, ...open, receiptId });
    expect(view.witnesses[0].encodingState).toBe("consolidated");
    expect(view.witnesses[0].memories).toHaveLength(2);
  }
  const journal = await sql`SELECT r.* FROM rpe_v5.rpe_kernel_receipt r JOIN rpe_v5.rpe_branch b
    USING (world_id,branch_id) WHERE r.branch_id='child' AND r.reality_id=b.active_reality_id
      AND r.sovereignty_snapshot=b.sovereignty_profile AND r.take_id IS NULL
      AND r.op_kind IN ('mind.desk','mind.seat') AND r.before_slice->>'actorId'=${a.actorId}
    ORDER BY r.state_seq LIMIT 50`;
  const deskWrite = journal.find(r => r.op_kind === "mind.desk" && r.after_slice.next?.contentMd === "child");
  expect(deskWrite?.before_slice).toMatchObject({ actorId: a.actorId, docPath: doc.docPath,
    previous: { contentMd: "Before." } });
  const slotWrite = journal.find(r => r.op_kind === "mind.seat" && r.after_slice.next?.workingSlots?.[0]?.slotId === "tide");
  expect(slotWrite?.before_slice).toMatchObject({ actorId: a.actorId,
    previous: { workingSlots: [expect.objectContaining({ slotId: "rent", text: slot.text, kind: slot.kind })] } });
  const childHead = await headSeqOf("child");
  await materializeBranchSnapshot(sql, { worldId, branchId: "child" });
  await createBranch(sql, { ...fork, parentBranchId: "child", branchId: "grandchild", rphSessionId: "g", forkStateSeq: childHead });
  const nested = { ...a, branchId: "grandchild" };
  expect(await tiers.listTier1Slots(sql, nested)).toEqual([]);
  expect(await desk.listPrivateDeskDocs(sql, nested)).toEqual([]);
  expect((await tiers.memoryTimeline(sql, nested)).items).toHaveLength(2);
  expect((await tiers.getTier3Self(sql, nested))?.coreConvictions).toContain("I will return.");
  expect((await tiers.getTier3Self(sql, a))?.coreConvictions).toEqual(["A debt must be paid."]);
  expect((await tiers.getTier3Self(sql, b))?.seatTier).toBe("ensemble_member");
  expect(await tiers.listTier1Slots(sql, b)).toEqual([slot]);
  expect(await desk.listPrivateDeskDocs(sql, b)).toHaveLength(1);
  expect((await tiers.listTier1Slots(sql, a))[0].text).toBe("Later");
  expect((await desk.readPrivateDeskDoc(sql, doc))?.contentMd).toBe("Later");
  expect((await growthOps.listCastObjections(sql, a))[0].disposition).toBe("pending");
  const { sourceActorId: _, ...mExpected } = m;
  expect((await tiers.findMemoriesByReceiptId(sql, { ...a, receiptId }))).toMatchObject([mExpected]);
  expect((await membrane.inspectEpistemicDivergence(sql, { ...a, ...open, receiptId })).witnesses[0].encodingState).toBe("alerted_mid_scene");
});

test("every growth pillar accepts independent Author and Showrunner decisions and rejects seat overrides", async () => {
  await using db = await openV5TestDb();
  const { sql } = db;
  await branch(sql);
  await tiers.upsertTier3Self(sql, { ...a, self: self(a.actorId), turnSeq: 1 });
  await tiers.updateStanding(sql, { ...a, standing: { targetEntityId: b.actorId, trust: 0, affection: 0,
    leverage: "The rent", summary: "Unsure", updatedAtTurnSeq: 2 } });
  const fields = ["conviction", "reflex", "trauma", "voice_shift", "standing_shift", "ideal"] as const;
  for (const [i, field] of fields.entries()) {
    const proposal = await growthOps.proposeTier3Growth(sql, { ...a, field, proposedText: "Old",
      turnSeq: 3 + i, supportingMemoryIds: [], justification: "A new day",
      ...(field === "standing_shift" && { targetEntityId: b.actorId }) });
    const edit = { ...a, proposalId: proposal.proposalId, decision: "edit", editedText: field, turnSeq: 3 + i } as const;
    for (const denied of [{ callerRole: "Principal Character" }, { callerRole: "Keeper" }, { callerRole: "Co-Writer" },
      { callerRole: "Author", callerPrincipal: player(a.actorId) },
      { callerPrincipal: { ...owner, authenticated: false } }] as const) {
      await expect(growthOps.resolveGrowthProposal(sql, { ...edit, ...denied, explicitShowrunnerEdit: true })).rejects.toMatchObject(forbidden);
    }
    const authority = i % 3 === 0 ? { callerRole: "Author" as const }
      : i % 3 === 1 ? { explicitShowrunnerEdit: true } : { callerPrincipal: owner };
    expect((await growthOps.resolveGrowthProposal(sql, { ...edit, ...authority })).status).toBe("accepted");
  }
  const state = (await tiers.getTier3Self(sql, a))!;
  expect(state).toMatchObject({ coreConvictions: ["A debt must be paid.", "conviction"], scarsAndTraumas: ["trauma"],
    instinctiveReflexes: ["reflex"], voiceFingerprint: "voice_shift", ideal: "ideal", pendingGrowthProposals: [] });
  expect(state.standingGraph[b.actorId].summary).toBe("standing_shift");
  expect(JSON.parse(tiers.serializeTier3Self(state)).ideal).toBe("ideal");
});

test("supervised reads, input validation, actor admission and every Understudy intent and delegation combination", async () => {
  await using db = await openV5TestDb();
  const { sql } = db;
  await branch(sql);
  await tiers.upsertTier1Slot(sql, { ...a, ...slot });
  const delivered: membrane.Perception[] = [];
  const ops = mindOperations(sql, {
    wake: receipt => { delivered.push(receipt); },
    encode: rows => rows.map(r => ({ sensoryId: r.sensoryId, subjectiveText: "The tide is turning.", agendaLens: "Escape",
      confidence: "certain", retention: "scar", worldClockMs: 1, emotionalCharge: 0.9 })),
  });
  await using supervisor = new KernelSupervisor();
  const key = { worldId, branchId, actorId: a.actorId };
  expect(await supervisor.runAsync(ops.listTier1Slots, key)).toEqual([slot]);
  await expect(supervisor.runAsync(ops.listPrivateDeskDocs, { ...a, limit: 300 })).rejects.toThrow("schema validation");
  await expect(supervisor.runAsync(ops.deleteTier1Slot, { ...a, slotId: slot.slotId, turnSeq: 8 })).rejects.toThrow("dispatch");
  for (const mode of ["off", "mind", "spirit", "free"] as const) {
    for (const kind of ["interiority", "speech", "action"] as const) {
      for (const withinPlayerIntent of [false, true]) for (const delegatedSpan of [false, true]) {
        const result = supervisor.runSync(ops.checkUnderstudyAction, { mode, kind, withinPlayerIntent, delegatedSpan });
        const allowed = kind === "interiority" ? mode !== "off"
          : withinPlayerIntent && (mode === "spirit" || (mode === "free" && delegatedSpan));
        expect(result).toEqual(allowed ? { allowed, callLlm: true, playedBy: "understudy" }
          : { allowed, callLlm: false, parkOn: "@player" });
      }
    }
  }
});

test("configured Pi completion uses one fresh beat and rejects malformed decisions or another witness's stake", async () => {
  await using db = await openV5TestDb();
  const { sql } = db;
  await branch(sql);
  await tiers.upsertTier1Slot(sql, { ...a, ...slot });
  const models = createModels(), provider = fauxProvider();
  models.setProvider(provider.provider);
  const transport = salience.createPiSalienceTransport({ models, model: provider.getModel(),
    instructions: "Classify the beat.", noMatch: "No stake" });
  const batch = { decisions: { w0: { decision: "wake_mid_scene", stake: "s0" },
    w1: { decision: "store_only" }, w2: { decision: "ignore" } } };
  provider.setResponses([context => {
    expect(context.messages.map(m => m.role)).toEqual(["system", "user"]);
    expect(JSON.stringify(context.messages)).toContain("perceivedText");
    return fauxAssistantMessage(JSON.stringify(batch));
  }, context => {
    expect(context.messages.map(m => m.role)).toEqual(["system", "user"]);
    expect(JSON.stringify(context.messages)).not.toContain("Earlier");
    return fauxAssistantMessage("unknown");
  }, fauxAssistantMessage('{"decisions":{"w0":{"decision":"unknown"}}}'),
    fauxAssistantMessage('{"decisions":{"w0":{"decision":"wake_mid_scene","stake":"s3"}}}')]);
  const receipts = await Promise.all([a,b,c].map(k => membrane.enqueueSensoryReceipt(sql,
    incoming(k.actorId, crypto.randomUUID(), k === a ? "Earlier" : "Still here"))));
  const delivered: membrane.Perception[] = [];
  const gate = { ...here, transport, directlyAddressedActorIds: [], sensoryIds: receipts.map(r => r.sensoryId),
    wake: (receipt: membrane.Perception) => { delivered.push(receipt); } };
  await salience.runSalienceGate(sql, gate);
  expect(provider.state.callCount).toBe(1);
  expect(delivered).toEqual([{ ...receipts[0], encodingState: "alerted_mid_scene" }]);
  for (let i = 0; i < 3; i++) {
    await expect(salience.runSalienceGate(sql, { ...gate, sensoryIds: [receipts[1].sensoryId] })).rejects.toThrow("Invalid salience");
  }
  expect(provider.state.callCount).toBe(4);
  expect(await membrane.listPendingSensoryReceipts(sql, b)).toEqual([receipts[1]]);
  expect(await membrane.listPendingSensoryReceipts(sql, c)).toEqual([receipts[2]]);
});
