// CORE §§5, 7.1, CR1.1–6 and API §5. Real PostgreSQL projections, seat fences,
// review transitions, one-shot sensory delivery and promotion without a key change.
import { expect, test } from "bun:test";
import type { AuthPrincipal, CognitiveProvenance, MemoryRetention, SensoryReceipt } from "../../src/kernel/types";
import * as minds from "../../src/minds";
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
function self(id: string): minds.GeologicalCore {
  return {
    voiceFingerprint: `${id} speaks in questions`, coreConvictions: ["A debt must be paid."],
    scarsAndTraumas: [], instinctiveReflexes: [], originLensIds: ["wharf"], standingGraph: {},
  };
}
const origin: CognitiveProvenance = {
  sourceReceiptIds: [], syntheticOrigin: "inference", agendaLens: "Enough to keep the boat.",
  epistemicChain: { mode: "firsthand", hops: 0 }, fidelityState: "vivid", confidence: "certain",
};
function memory(id = a.actorId, provenance = origin): minds.MemoryInput {
  return { ...actor(id), turnSeq: 7, worldClockMs: 23.25, subjectiveText: `${id} saw a silver hook`,
    emotionalCharge: 0.42, retention: "ephemeral", entityRefs: ["net"], provenance };
}
const slot = { slotId: "rent", slotIndex: 1, kind: "material_pressure", text: "The lease runs out.",
  sourceBlueprintId: "economy", updatedAtTurnSeq: 7 } as const;

function incoming(actorId: string, sourceReceiptId = crypto.randomUUID(), perceivedText = "The nets are gone.") {
  return { ...here, actorId, sourceReceiptId, perceivedText, clarity: "muffled" } as const;
}

async function branch(sql: minds.MindSql) {
  await sql`INSERT INTO rpe_v5.rpe_world (world_id, title, forged_sovereignty, default_sovereignty, created_at, updated_at)
    VALUES (${worldId}, 'Harbor', '{}', '{}', 0, 0)`;
  await sql`INSERT INTO rpe_v5.rpe_branch (world_id, branch_id, lineage_path, disposition, label, sovereignty_profile,
    rph_session_id, head_seq, created_at, updated_at) VALUES (${worldId}, ${branchId}, 'winter', 'live', 'Winter', '{}', 'run', 99, 0, 0)`;
}

test("one writer, twelve fixed positions including concurrent replacements, and no peer writes through another tier", async () => {
  await using db = await openV5TestDb();
  const { sql } = db;
  expect(db.pgVersion).toStartWith("17.");
  const peer = { ...a, callerSeatId: b.actorId };
  await expect(minds.upsertTier1Slot(sql, { ...peer, ...slot })).rejects.toMatchObject(forbidden);
  await expect(minds.deleteTier1Slot(sql, { ...peer, slotId: slot.slotId })).rejects.toMatchObject(forbidden);
  await expect(minds.recordTier2Memory(sql, { ...memory(), ...peer })).rejects.toMatchObject(forbidden);
  await expect(minds.warpTier2Memory(sql, { ...peer, memoryId: crypto.randomUUID(), turnSeq: 8,
    subjectiveText: "It was a ring.", driftReason: "Guilt" })).rejects.toMatchObject(forbidden);
  await expect(minds.applyMemoryDecay(sql, { ...peer, turnSeq: 90, settleAfterTurns: 5, fadeAfterTurns: 60 })).rejects.toMatchObject(forbidden);
  await expect(minds.upsertTier3Self(sql, { ...peer, self: self("bad"), turnSeq: 7 })).rejects.toMatchObject(forbidden);
  await expect(minds.upsertTier1Slot(sql, { ...peer, ...slot, callerRole: "Author" })).rejects.toMatchObject(forbidden);
  await minds.upsertTier1Slot(sql, { ...a, ...slot });
  await minds.upsertTier1Slot(sql, { ...peer, ...choice, ...slot, text: "The lease is up." });
  await Promise.all(Array.from({ length: 13 }, (_, i) => minds.upsertTier1Slot(sql, {
    ...peer, callerRole: "Keeper", ...slot, slotId: `pressure-${i}`, slotIndex: 2 + (i % 11),
  })));
  const slots = await minds.listTier1Slots(sql, a);
  expect(slots[0]).toEqual({ ...slot, text: "The lease is up." });
  expect(slots.map(s => s.slotIndex)).toEqual(Array.from({ length: 12 }, (_, i) => i + 1));
  expect((await sql`SELECT count(*)::int AS n FROM rpe_v5.rpe_cast_tier1_slot`)[0].n).toBe(12);
  for (const slotIndex of [0, 13, 1.5]) {
    await expect(minds.upsertTier1Slot(sql, { ...a, ...slot, slotIndex })).rejects.toThrow();
  }
  expect(await minds.deleteTier1Slot(sql, { ...a, slotId: "rent" })).toBeTrue();
  expect(await minds.listTier1Slots(sql, a)).toHaveLength(11);
});

test("receipt GIN, warp history, drift, charge threshold, permanent retention and scoped scene recall", async () => {
  await using db = await openV5TestDb({ maxConnections: 1 });
  const { sql } = db;
  const receiptId = crypto.randomUUID();
  const { syntheticOrigin, ...unlinked } = origin;
  const source = { ...unlinked, sourceReceiptIds: [receiptId, crypto.randomUUID()] };
  const m = await minds.recordTier2Memory(sql, memory(a.actorId, source));
  expect(m.provenance).toEqual(source);
  expect(m.worldClockMs).toBe(23.25);
  expect((await minds.recordTier2Memory(sql, memory(b.actorId, unlinked))).driftWarning).toBeTrue();
  expect((await minds.recordTier2Memory(sql, memory())).driftWarning).toBeFalse();
  await expect(minds.recordTier2Memory(sql, memory(a.actorId, { ...origin, agendaLens: "" }))).rejects.toThrow();
  await expect(minds.recordTier2Memory(sql, memory(a.actorId, { ...origin,
    epistemicChain: { mode: "heard", hops: -1 } }))).rejects.toThrow();
  const warp = { ...a, memoryId: m.memoryId, subjectiveText: "I saw a silver clasp.", turnSeq: 20, driftReason: "Pride" };
  await expect(minds.warpTier2Memory(sql, warp)).rejects.toThrow();
  const decay = { ...a, settleAfterTurns: 5, fadeAfterTurns: 60 };
  expect(await minds.applyMemoryDecay(sql, { ...decay, turnSeq: 12 })).toBe(2);
  const warped = await minds.warpTier2Memory(sql, warp);
  expect(warped.provenance).toEqual({ ...source, fidelityState: "warped",
    warpedFrom: { priorText: m.subjectiveText, warpedAtTurnSeq: warp.turnSeq, driftReason: warp.driftReason } });
  expect(warped.driftWarning).toBeFalse();
  expect(warped.dramaticIrony).toBeTrue();
  await expect(minds.warpTier2Memory(sql, warp)).rejects.toThrow();
  for (const retention of ["scar", "oath", "secret", "ephemeral"] as MemoryRetention[]) {
    await minds.recordTier2Memory(sql, { ...memory(), retention, subjectiveText: `Tin ${retention}`,
      emotionalCharge: retention === "ephemeral" ? 0.65 : 0.01 });
  }
  expect(await minds.applyMemoryDecay(sql, { ...decay, turnSeq: 1100 })).toBe(1);
  const permanent = await minds.recallMemories(sql, { ...a, query: "tin" });
  expect(permanent).toHaveLength(4);
  expect(permanent.every(r => r.provenance.fidelityState === "vivid")).toBeTrue();
  expect((await minds.recallMemories(sql, { ...a, query: "hooks" }))[0].provenance.fidelityState).toBe("faded");
  expect(await minds.recallMemories(sql, { ...b, query: "clasp" })).toHaveLength(0);
  await expect(minds.recallMemories(sql, { ...a, callerSeatId: b.actorId, query: "clasp" })).rejects.toMatchObject(forbidden);
  await expect(minds.recallMemories(sql, { ...a, callerRole: "GM", query: "clasp" })).rejects.toMatchObject(forbidden);
  expect(await minds.recallMemories(sql, { ...a, branchId: "elsewhere", query: "clasp" })).toHaveLength(0);
  expect((await minds.recallMemories(sql, { ...a, query: "absent", entityRefs: ["net"] }))[0].emotionalCharge).toBe(0.65);

  // Give the planner a selective target. No disabled seqscans or timing of a different query.
  await sql`INSERT INTO rpe_v5.rpe_cast_tier2_memory (memory_id, world_id, branch_id, actor_id, turn_seq,
    world_clock_ms, subjective_text, emotional_charge, retention, source_receipt_ids, provenance)
    SELECT gen_random_uuid(), ${worldId}, ${branchId}, ${a.actorId}, n, n, 'wooden box', 0.1, 'ephemeral',
      ARRAY[gen_random_uuid()], ${JSON.stringify(origin)}::text::jsonb FROM generate_series(1,3000) n`;
  await sql`VACUUM ANALYZE rpe_v5.rpe_cast_tier2_memory`;
  expect(await minds.recallMemories(sql, { ...a, query: "wooden", limit: 30 })).toHaveLength(8);
  const plan = await sql`EXPLAIN (ANALYZE, FORMAT JSON) SELECT * FROM rpe_v5.rpe_cast_tier2_memory
    WHERE source_receipt_ids @> ARRAY[${receiptId}]::uuid[] AND world_id = ${worldId} AND branch_id = ${branchId}
    ORDER BY memory_id LIMIT 200`;
  expect(JSON.stringify(plan)).toContain("rpe_tier2_receipts_gin");
  const find = () => minds.findMemoriesByReceiptId(sql, { ...a, receiptId });
  expect(await find()).toEqual([warped]);
  const times: number[] = [];
  for (let i = 0; i < 11; i++) {
    const start = performance.now();
    const found = await find();
    times.push(performance.now() - start);
    expect(found[0].provenance.sourceReceiptIds).toEqual(source.sourceReceiptIds);
  }
  times.sort((x, y) => x - y);
  console.log(`rpe_tier2_receipts_gin, 3007 rows, 11 warm reads: median ${times[5].toFixed(3)} ms, max ${times[10].toFixed(3)} ms`);
  expect(times[5]).toBeLessThan(1);
});

test("Channel 1 stays in the POV slot unless a Blueprint authorizes the named intercept. Understudy parks without speech", async () => {
  await using db = await openV5TestDb();
  const { sql } = db;
  const thought = { ...here, povActorId: a.actorId, callerSeatId: a.actorId, thought: "**I kept the coin.**",
    slotIndex: 2, slotId: "thought", interceptActorIds: [b.actorId] };
  const result = await minds.routeChannel1Thought(sql, thought);
  expect(result.receipts).toEqual([]);
  expect((await minds.listTier1Slots(sql, a))[0].text).toBe(thought.thought);
  expect(await sql`SELECT * FROM rpe_v5.rpe_cast_sensory_inbox`).toHaveLength(0);
  await expect(minds.routeChannel1Thought(sql, { ...thought, callerSeatId: b.actorId })).rejects.toMatchObject(forbidden);
  const intercepted = await minds.routeChannel1Thought(sql, { ...thought, telepathyAuthorized: true });
  expect(intercepted.receipts.map(r => r.actorId)).toEqual([b.actorId]);
  expect(await minds.listPendingSensoryReceipts(sql, c)).toHaveLength(0);
  for (const kind of ["speech", "action"] as const) {
    expect(minds.checkUnderstudyAction({ mode: "mind", kind })).toEqual({ allowed: false, callLlm: false, parkOn: "@player" });
  }
  expect(minds.checkUnderstudyAction({ mode: "off", kind: "interiority" }).callLlm).toBeFalse();
  expect(minds.checkUnderstudyAction({ mode: "mind", kind: "interiority" }).allowed).toBeTrue();
  expect(minds.checkUnderstudyAction({ mode: "spirit", kind: "speech" }).allowed).toBeFalse();
  expect(minds.checkUnderstudyAction({ mode: "spirit", kind: "speech", withinPlayerIntent: true }).playedBy).toBe("understudy");
  expect(minds.checkUnderstudyAction({ mode: "free", kind: "action", withinPlayerIntent: true }).allowed).toBeFalse();
  expect(minds.checkUnderstudyAction({ mode: "free", kind: "action", withinPlayerIntent: true,
    delegatedSpan: true }).playedBy).toBe("understudy");
});

test("one stateless decision, direct wake first, private stakes, oblique cue, atomic consolidation and inspector states", async () => {
  await using db = await openV5TestDb();
  const { sql } = db;
  const receiptId = crypto.randomUUID();
  await sql`INSERT INTO rpe_v5.rpe_kernel_receipt (receipt_id, world_id, branch_id, reality_id, turn_seq, take_id,
    beat_index, world_clock_ms, actor_seat, op_kind, target_place_id, before_slice, after_slice, worded_summary,
    sovereignty_snapshot, blueprint_id, created_at) VALUES (${receiptId}, ${worldId}, ${branchId}, 'r1', 7, 'take', 2, 2.5,
    'speaker', 'speech', 'pier', '{}', '{}', 'The silver fleet sails at dawn.', '{}', 'shipping', 10)`;
  await sql`INSERT INTO rpe_v5.rpe_kernel_head_ptr (world_id, branch_id, reality_id, entity_id, turn_seq, receipt_id,
    kind, canonical_name, standing, place_id)
    SELECT ${worldId}, ${branchId}, 'r1', name, 7, ${receiptId}, 'person', name, 'canon', 'pier'
    FROM unnest(ARRAY['cora','fenn','lark','rue']) name`;
  await sql`INSERT INTO rpe_v5.rpe_story_horizon (world_id, branch_id, reality_id, horizon_id, turn_seq, kind, title, payload_jsonb)
    VALUES (${worldId}, ${branchId}, 'r1', 'tide', 7, 'horizon', 'Flood', '{}')`;
  await minds.upsertTier1Slot(sql, { ...b, ...slot, text: "Catch the smuggler before departure" });
  await minds.upsertTier1Slot(sql, { ...c, ...slot, text: "Hide the portrait" });
  const receipts = await Promise.all([a, b, c].map(k => minds.enqueueSensoryReceipt(sql,
    incoming(k.actorId, receiptId, k === b ? "Sails ... dawn" : "Voices on the wharf"))));
  let calls = 0;
  const delivered: SensoryReceipt[] = [];
  const gate = { ...here, sensoryIds: receipts.map(r => r.sensoryId), directlyAddressedActorIds: [a.actorId],
    wake: (r: minds.Perception) => { delivered.push(r); } };
  const result = await minds.runSalienceGate(sql, { ...gate, transport: {
    instructions: "Choose the stake threatened by the cue.", noMatch: "Unrelated",
    async classify({ state, questions }) {
      calls++;
      expect(delivered.map(r => r.actorId)).toEqual([a.actorId]);
      expect(Object.keys(questions)).toEqual(["w0", "w1"]);
      expect(state.w0).toEqual({ seatId: b.actorId, perceivedText: "Sails ... dawn", clarity: "muffled",
        activeTier1Stakes: ["Catch the smuggler before departure"] });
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
  expect(JSON.stringify(result)).not.toMatch(/tripped|smuggler|portrait|silver/i);
  const byBeat = await minds.inspectEpistemicDivergence(sql, { ...here, ...open });
  expect(byBeat.anchor.text).toBe("The silver fleet sails at dawn.");
  expect(byBeat.anchor.hookChain[0].blueprintId).toBe("shipping");
  expect(byBeat.horizon[0].title).toBe("Flood");
  expect(byBeat.witnesses.map(w => w.encodingState)).toEqual(["alerted_mid_scene", "alerted_mid_scene", "heard_waiting"]);
  expect(byBeat.witnesses[1].trippedStakeTelemetry).toBe("Catch the smuggler before departure");
  expect(byBeat.outOfEarshotActorIds).toEqual(["rue"]);
  await expect(minds.inspectEpistemicDivergence(sql, { ...location, ...open, receiptId,
    callerPrincipal: player(a.actorId) })).rejects.toMatchObject(seatForbidden);
  const encode = (rows: readonly minds.Perception[]): minds.Reflection[] => rows.map(r => ({
    sensoryId: r.sensoryId, subjectiveText: "I heard people coming.", agendaLens: "Hide the portrait",
    emotionalCharge: 0.2, retention: "ephemeral", confidence: "suspects", worldClockMs: 2.5,
  }));
  const flush = () => minds.consolidateSensoryInbox(sql, { ...c, callerSeatId: "keeper", callerRole: "Keeper", encode });
  await expect(minds.consolidateSensoryInbox(sql, { ...c, encode: () => encode([receipts[1]]) })).rejects.toMatchObject(forbidden);
  const counts = await Promise.all([flush(), flush()]);
  expect(counts.sort()).toEqual([0, 1]);
  const kept = await minds.findMemoriesByReceiptId(sql, { ...location, receiptId });
  expect(kept).toHaveLength(1);
  expect(kept[0].provenance.sourceReceiptIds).toEqual([receiptId]);
  expect(kept[0].provenance.epistemicChain).toEqual({ mode: "firsthand", hops: 0 });
  expect(await flush()).toBe(0);
  expect(await minds.listPendingSensoryReceipts(sql, c)).toHaveLength(0);
  await minds.recordTier2Memory(sql, memory(b.actorId, { ...origin, sourceReceiptIds: [receiptId],
    epistemicChain: { mode: "rumor", hops: 2 } }));
  const byId = await minds.inspectEpistemicDivergence(sql, { ...location, ...open, receiptId });
  expect(byId.witnesses[1].dramaticIrony).toBeTrue();
  expect(byId.witnesses[2]).toMatchObject({ encodingState: "consolidated", memories: kept, driftWarning: false });
  const next = await minds.enqueueSensoryReceipt(sql, incoming(c.actorId, crypto.randomUUID(), "A portrait for sale"));
  const local = await minds.runSalienceGate(sql, { ...gate, sensoryIds: [next.sensoryId] });
  expect(local[0].receipt.perceivedText).toBe("A portrait for sale");
  expect(await minds.markSensoryAlerted(sql, { ...c, sensoryId: next.sensoryId })).toBeUndefined();
});

test("ensemble reads bind one member, promotion preserves every row and cannot silently re-enroll", async () => {
  await using db = await openV5TestDb();
  const { sql } = db;
  await branch(sql);
  const groupId = "porters";
  const member = (id: string) => ({ branchId, groupId, memberEntityId: id });
  for (const id of ["M1", "M2"]) {
    const key = actor(id);
    await minds.upsertEnsembleMember(sql, { ...key, ...member(id), self: self(id), turnSeq: 7 });
    await minds.upsertTier1Slot(sql, { ...key, ...slot, text: id });
    const r = await minds.enqueueSensoryReceipt(sql, incoming(id, crypto.randomUUID(), `${id} saw rain`));
    await minds.recordTier2Memory(sql, memory(id, { ...origin, sourceReceiptIds: [r.sourceReceiptId!] }));
    await minds.writePrivateDeskDoc(sql, { ...key, docPath: `letters/${id}`, contentMd: `${id} alone`, turnSeq: 7 });
  }
  const first = await minds.readEnsembleMemberMind(sql, member("M1"));
  const second = await minds.readEnsembleMemberMind(sql, member("M2"));
  expect(JSON.stringify(first)).not.toContain("M2");
  expect(JSON.stringify(second)).not.toContain("M1");
  expect(first.tier1[0].text).toBe("M1");
  expect(first.tier2.items[0].subjectiveText).toContain("M1");
  expect(first.tier3?.voiceFingerprint).toContain("M1");
  expect(first.sensoryInbox[0].perceivedText).toContain("M1");
  expect(first.desk[0].docPath).toBe("letters/M1");
  await expect(minds.readEnsembleMemberMind(sql, { ...member("M1"), groupId: "crew" })).rejects.toMatchObject(forbidden);
  await expect(minds.readEnsembleMemberMind(sql, { ...member("M1"), callerSeatId: "M2" })).rejects.toMatchObject(forbidden);
  const snapshot = async () => Promise.all(["tier1_slot", "tier2_memory", "sensory_inbox", "private_desk"].map(async table =>
    [...await sql`SELECT * FROM rpe_v5.${sql("rpe_cast_" + table)} WHERE actor_id = 'M1'`]));
  const original = await snapshot();
  const promote = { ...member("M1"), worldId, turnSeq: 8 };
  await expect(minds.promoteEnsembleToPrincipal(sql, { ...promote, worldId: "other" })).rejects.toMatchObject(forbidden);
  await expect(minds.promoteEnsembleToPrincipal(sql, { ...promote, groupId: "elsewhere" })).rejects.toMatchObject(forbidden);
  expect((await minds.promoteEnsembleToPrincipal(sql, promote)).seatId).toBe("character:M1");
  expect(await snapshot()).toEqual(original);
  expect(await minds.getTier3Self(sql, actor("M1"))).toEqual({
    ...first.tier3, seatTier: "principal", ensembleGroupId: null, updatedAtTurnSeq: 8,
  });
  await expect(minds.readEnsembleMemberMind(sql, member("M1"))).rejects.toMatchObject(forbidden);
  await expect(minds.upsertEnsembleMember(sql, { ...actor("M1"), ...member("M1"), self: self("M1"), turnSeq: 9 }))
    .rejects.toMatchObject(forbidden);
  expect(await minds.readEnsembleMemberMind(sql, member("M2"))).toEqual(second);
});

test("D49 checks authorization before any listing, body, write or deletion, even with spoofed seat hints", async () => {
  await using db = await openV5TestDb();
  const { sql } = db;
  const doc = { ...a, docPath: "letters/unsent.md", contentMd: "I owe you.", turnSeq: 9 };
  await minds.writePrivateDeskDoc(sql, doc);
  for (const peer of [
    { callerSeatId: b.actorId }, { callerSeatId: "ensemble:crew" }, { callerPrincipal: player(b.actorId) },
    { callerPrincipal: owner, veilState: "down" as const }, { callerPrincipal: player(a.actorId), branchId: "other" },
  ]) {
    const attack = { ...doc, ...peer };
    await expect(minds.listPrivateDeskDocs(sql, attack)).rejects.toMatchObject(forbidden);
    await expect(minds.readPrivateDeskDoc(sql, attack)).rejects.toMatchObject(forbidden);
    await expect(minds.writePrivateDeskDoc(sql, attack)).rejects.toMatchObject(forbidden);
    await expect(minds.deletePrivateDeskDoc(sql, attack)).rejects.toMatchObject(forbidden);
  }
  await expect(minds.readPrivateDeskDoc(sql, { ...doc, docPath: "../fenn" })).rejects.toThrow();
  expect((await minds.readPrivateDeskDoc(sql, { ...doc, ...open }))?.contentMd).toBe(doc.contentMd);
  expect(await minds.listPrivateDeskDocs(sql, { ...a, callerSeatId: "keeper", callerRole: "Keeper" })).toHaveLength(1);
  expect(await minds.deletePrivateDeskDoc(sql, { ...doc, ...choice })).toBeTrue();
  expect(await minds.listPrivateDeskDocs(sql, a)).toHaveLength(0);
});

test("only Author decisions apply growth, maintain asymmetric standing, and settle objections once", async () => {
  await using db = await openV5TestDb();
  const { sql } = db;
  for (const key of [a, b]) await minds.upsertTier3Self(sql, { ...key, self: self(key.actorId), turnSeq: 1 });
  const standing = { targetEntityId: b.actorId, affection: 0, trust: -0.4, leverage: "The boat", summary: "Wary", updatedAtTurnSeq: 6 };
  await minds.updateStanding(sql, { ...a, standing });
  expect((await minds.getTier3Self(sql, a))?.standingGraph[b.actorId]).toEqual(standing);
  expect((await minds.getTier3Self(sql, b))?.standingGraph).toEqual({});
  const sourceReceiptIds = [crypto.randomUUID()];
  const m = await minds.recordTier2Memory(sql, memory(a.actorId, { ...origin, sourceReceiptIds }));
  const growth = { ...a, turnSeq: 8, proposedText: "I can trust the pilot.", field: "conviction" as const,
    supportingMemoryIds: [m.memoryId], justification: "She came back." };
  await expect(minds.proposeTier3Growth(sql, { ...growth, ...b })).rejects.toMatchObject(forbidden);
  const initial = (await minds.getTier3Self(sql, a))!;
  const pending = await minds.proposeTier3Growth(sql, growth);
  expect(pending.sourceReceiptIds).toEqual(sourceReceiptIds);
  expect(await minds.listPendingGrowthProposals(sql, a)).toEqual([pending]);
  const staged = (await minds.getTier3Self(sql, a))!;
  expect(staged.pendingGrowthProposals).toHaveLength(1);
  expect(minds.serializeTier3Self(staged)).toBe(minds.serializeTier3Self(initial));
  const accept = { ...a, turnSeq: 9, proposalId: pending.proposalId, decision: "accept" as const };
  await expect(minds.resolveGrowthProposal(sql, { ...accept, callerRole: "Keeper" })).rejects.toMatchObject(forbidden);
  await expect(minds.resolveGrowthProposal(sql, { ...accept, callerRole: "Author", callerSeatId: "author" }))
    .rejects.toMatchObject(forbidden);
  const races = await Promise.allSettled([1, 2].map(() => minds.resolveGrowthProposal(sql, { ...accept, ...choice })));
  expect(races.filter(r => r.status === "fulfilled")).toHaveLength(1);
  expect(minds.serializeTier3Self((await minds.getTier3Self(sql, a))!)).toContain(growth.proposedText);
  const shift = await minds.proposeTier3Growth(sql, { ...growth, field: "standing_shift", targetEntityId: b.actorId });
  const edit = await minds.resolveGrowthProposal(sql, { ...accept, ...choice, proposalId: shift.proposalId,
    decision: "edit", editedText: "Cautiously warm", reason: "Not yet certain" });
  expect(edit.decisionReason).toBe("Not yet certain");
  expect((await minds.getTier3Self(sql, a))?.standingGraph[b.actorId]).toEqual({
    ...standing, updatedAtTurnSeq: 9, summary: "Cautiously warm",
  });
  const rejected = await minds.proposeTier3Growth(sql, { ...growth, field: "voice_shift", proposedText: "New voice" });
  await minds.resolveGrowthProposal(sql, { ...accept, ...choice, proposalId: rejected.proposalId, decision: "strike" });
  expect((await minds.getTier3Self(sql, a))?.voiceFingerprint).toBe(initial.voiceFingerprint);
  const missing = await minds.proposeTier3Growth(sql, { ...growth, field: "standing_shift", targetEntityId: c.actorId });
  await expect(minds.resolveGrowthProposal(sql, { ...accept, ...choice, proposalId: missing.proposalId })).rejects.toThrow();
  expect(await minds.listPendingGrowthProposals(sql, a)).toEqual([missing]);
  const long = minds.serializeTier3Self({ ...initial, voiceFingerprint: "⚓".repeat(2200) });
  expect(Buffer.byteLength(long)).toBeLessThanOrEqual(1200);
  expect(JSON.parse(long).voiceFingerprint).toContain("⚓");
  for (const disposition of ["kept", "ask", "revise"] as const) {
    const objection = await minds.raiseCastObjection(sql, { ...a, turnSeq: 11, beatIndex: 1, reason: "I never consented." });
    expect(objection.disposition).toBe("pending");
    const resolve = { ...a, objectionId: objection.objectionId, disposition };
    await expect(minds.resolveCastObjection(sql, resolve)).rejects.toMatchObject(forbidden);
    expect((await minds.resolveCastObjection(sql, { ...resolve, ...choice })).disposition).toBe(disposition);
  }
  expect(await minds.listCastObjections(sql, a)).toHaveLength(3);
  expect(await minds.listCastObjections(sql, { ...a, pendingOnly: true })).toHaveLength(0);
});

test("four lenses bind the viewer, scene secrets, capabilities, status, location and tied-turn memory pages", async () => {
  await using db = await openV5TestDb();
  const { sql } = db;
  await branch(sql);
  await minds.upsertTier3Self(sql, { ...a, self: self(a.actorId), turnSeq: 7, understudyMode: "mind", castLineTrusted: true });
  await minds.upsertTier1Slot(sql, { ...a, ...slot });
  await minds.proposeTier3Growth(sql, { ...a, field: "reflex", proposedText: "Flinch at bells", turnSeq: 8,
    supportingMemoryIds: [], justification: "Too many storms" });
  const { syntheticOrigin, ...base } = origin;
  const provenance = { ...base, sourceReceiptIds: [crypto.randomUUID()] };
  const truth = await minds.recordTier2Memory(sql, memory(a.actorId, provenance));
  const rumor = await minds.recordTier2Memory(sql, memory(a.actorId, { ...provenance, confidence: "suspects",
    epistemicChain: { mode: "rumor", hops: 3 } }));
  const falsehood = await minds.recordTier2Memory(sql, memory(a.actorId, { ...provenance,
    epistemicChain: { mode: "rumor", hops: 2 } }));
  await minds.enqueueSensoryReceipt(sql, incoming(a.actorId));
  const receiptId = crypto.randomUUID();
  const competenceEnvelope = { entityId: a.actorId, backgroundLensIds: ["wharf"], domains: {
    sailing: { tier: "expert", basis: "Years at sea", source: "tier0_bio" },
  }, hardLimitations: ["Night blindness"], authorityGrants: [] } as const;
  await sql`INSERT INTO rpe_v5.rpe_kernel_head_ptr
    (world_id, branch_id, reality_id, entity_id, turn_seq, receipt_id, kind, canonical_name, standing, place_id, parent_entity_id)
    SELECT ${worldId}, ${branchId}, 'r1', id, 7, ${receiptId}, kind, id, 'canon', place, parent FROM
      (VALUES ('cora','person','pier',NULL),('pier','place','town',NULL),('town','place',NULL,NULL),
        ('bucket','item','pier','cora')) AS heads(id,kind,place,parent)`;
  await sql`INSERT INTO rpe_v5.rpe_entity_rev
    (world_id, branch_id, reality_id, entity_id, turn_seq, receipt_id, kind, canonical_name, standing, state_json)
    VALUES (${worldId}, ${branchId}, 'r1', 'cora', 7, ${receiptId}, 'person', 'Cora', 'canon', ${sql.json({ competenceEnvelope })}::jsonb)`;
  await sql`INSERT INTO rpe_v5.rpe_secret_twin_hash VALUES
    (${worldId}, ${branchId}, 'a', '{}', '{cora}', 'pier'),
    (${worldId}, ${branchId}, 'b', '{fenn}', '{}', 'orchard'),
    (${worldId}, ${branchId}, 'c', '{cora}', '{}', 'attic')`;
  const read = { ...a, ...open };
  await expect(minds.readFourLensMindSheet(sql, { ...read, callerPrincipal: player(b.actorId) })).rejects.toMatchObject(seatForbidden);
  await expect(minds.readFourLensMindSheet(sql, { ...read, branchId: "other",
    callerPrincipal: player(a.actorId) })).rejects.toMatchObject(seatForbidden);
  const sheet = await minds.readFourLensMindSheet(sql, read);
  expect(sheet.rightNow.tier1Slots).toEqual([slot]);
  expect(sheet.rightNow.competenceEnvelope).toEqual(competenceEnvelope);
  expect(sheet.rightNow.pendingGrowthProposals).toHaveLength(1);
  expect(sheet.rightNow.tier3Summary).not.toContain("Flinch");
  expect(sheet.whatTheyKnow).toEqual({ blindScope: "in_scene", blindTo: ["pier"], grounded: [truth], nextCursor: null,
    rumor: [rumor], believesWronglyWarped: [falsehood] });
  expect(sheet.whatTheyRemember.pendingSensoryCount).toBe(1);
  expect(sheet.inTheWorld.locationBreadcrumb.map(p => p.name)).toEqual(["town", "pier"]);
  expect(sheet.inTheWorld.carriedItems[0].name).toBe("bucket");
  expect(sheet.inTheWorld).toMatchObject({ seatTier: "principal", understudyMode: "mind", castLineTrusted: true });
  const all = await minds.readFourLensMindSheet(sql, { ...read, blindScope: "all_tracked", limit: 2 });
  expect(all.whatTheyKnow.blindTo).toEqual(["orchard", "pier"]);
  const next = await minds.readFourLensMindSheet(sql, { ...read, limit: 2, cursor: all.whatTheyRemember.nextCursor! });
  expect(next.whatTheyKnow).toEqual(sheet.whatTheyKnow);
  expect(next.whatTheyRemember.nextCursor).toBeNull();
  expect([...all.whatTheyRemember.items, ...next.whatTheyRemember.items]).toEqual(sheet.whatTheyRemember.items);
  const own = await minds.readFourLensMindSheet(sql, { ...read, callerPrincipal: player("character:cora"), blindScope: "all_tracked" });
  expect(own.whatTheyKnow.blindTo).toEqual([]);
});

test("Encode Now drains more than one batch without swallowing another reality or a newer turn", async () => {
  await using db = await openV5TestDb();
  const { sql } = db;
  await sql`INSERT INTO rpe_v5.rpe_cast_sensory_inbox
    (sensory_id, branch_id, reality_id, actor_id, turn_seq, beat_index, clarity, perceived_text, encoding_state)
    SELECT gen_random_uuid(), ${branchId}, 'r1', ${a.actorId}, 7, n, 'visual_only', 'A light', 'heard_waiting'
    FROM generate_series(1,201) n`;
  await minds.enqueueSensoryReceipt(sql, { ...incoming(a.actorId), realityId: "r2" });
  const sizes: number[] = [];
  const count = await minds.consolidateSensoryInbox(sql, { ...a, realityId, async encode(rows) {
    if (!sizes.length) await minds.enqueueSensoryReceipt(sql, { ...incoming(a.actorId), turnSeq: 8 });
    sizes.push(rows.length);
    return rows.map(r => ({ sensoryId: r.sensoryId, subjectiveText: "I saw a light.", confidence: "certain",
      emotionalCharge: 0.1, retention: "ephemeral", worldClockMs: 36, agendaLens: "Hoping for help" }));
  } });
  expect(count).toBe(201);
  expect(sizes).toEqual([200, 1]);
  expect((await minds.listPendingSensoryReceipts(sql, a)).map(s => [s.realityId, s.turnSeq])).toEqual([["r2", 7], ["r1", 8]]);
});

test("Inspector uses the active spoken beat, separates turn drift from evidence, and excludes later arrivals", async () => {
  await using db = await openV5TestDb();
  const { sql } = db;
  await sql`INSERT INTO rpe_v5.rpe_chronicle_turn
    (world_id, branch_id, turn_seq, active_take_id, workflow_kind, situations, phase_b1_status, phase_b2_status, created_at)
    VALUES (${worldId}, ${branchId}, 7, 'second', 'line', '{}', 'settled', 'settled', 0)`;
  await sql`INSERT INTO rpe_v5.rpe_chronicle_beat
    (world_id, branch_id, turn_seq, take_id, beat_index, part_name, reality_id, place_id, world_clock_ms, prose_literal)
    VALUES (${worldId}, ${branchId}, 7, 'first', 2, 'end', 'r1', 'pier', 3, 'First words.'),
      (${worldId}, ${branchId}, 7, 'second', 2, 'end', 'r1', 'pier', 3, 'Second words.')`;
  await sql`INSERT INTO rpe_v5.rpe_kernel_head_ptr (world_id, branch_id, reality_id, entity_id, turn_seq, receipt_id,
    kind, canonical_name, standing, place_id)
    VALUES (${worldId}, ${branchId}, 'r1', 'rue', 8, gen_random_uuid(), 'person', 'Rue', 'canon', 'pier')`;
  const r = await minds.enqueueSensoryReceipt(sql, { ...here, actorId: a.actorId, clarity: "clear", perceivedText: "Second words." });
  const { syntheticOrigin, ...orphan } = origin;
  const claim = await minds.recordTier2Memory(sql, memory(a.actorId, orphan));
  await minds.recordTier2Memory(sql, memory(b.actorId, orphan));
  const result = await minds.inspectEpistemicDivergence(sql, { ...open, ...here });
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
  const sensory = await minds.enqueueSensoryReceipt(sql, incoming(a.actorId));
  const { syntheticOrigin, ...base } = origin;
  const p = { ...base, sourceReceiptIds: [sensory.sourceReceiptId!] };
  const keeper = { callerRole: "Keeper" as const, callerSeatId: "keeper" };
  await expect(minds.recordTier2Memory(sql, { ...memory(b.actorId, p), ...keeper })).rejects.toMatchObject(forbidden);
  await minds.upsertTier3Self(sql, { ...a, ...keeper, self: self(a.actorId), turnSeq: 1 });
  for (let i = 0; i < 5; i++) {
    await minds.recordTier2Memory(sql, { ...memory(a.actorId, p), ...keeper, subjectiveText: "I stayed. ".repeat(3200) });
  }
  const sheet = await minds.readFourLensMindSheet(sql, { ...a, ...open, limit: 200 });
  expect(Buffer.byteLength(JSON.stringify(sheet))).toBeLessThanOrEqual(256 * 1024);
  const page = sheet.whatTheyRemember;
  expect(page.items.length).toBeLessThan(5);
  const next = await minds.readFourLensMindSheet(sql, { ...a, ...open, cursor: page.nextCursor!,
    knowledgeCursor: sheet.whatTheyKnow.nextCursor! });
  const memories = [...page.items, ...next.whatTheyRemember.items];
  expect(new Set(memories.map(m => m.memoryId)).size).toBe(5);
  expect(next.whatTheyKnow.grounded).toEqual(next.whatTheyRemember.items);
});
