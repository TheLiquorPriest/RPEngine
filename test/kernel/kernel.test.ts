// CORE chs. 2–3 and §10.2. Real PostgreSQL causal cuts, conservation, discovery and visibility.
import { latencyLimit } from "../../scripts/test/limits";
import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { openV5TestDb } from "../helpers/pg-v5";
import { KernelSupervisor } from "../../src/supervisor";
import * as k from "../../src/kernel";
import * as cow from "../../src/kernel/cow";
import * as entities from "../../src/kernel/entities";
import * as conservation from "../../src/kernel/conservation";
import * as spatial from "../../src/kernel/spatial";
import * as realities from "../../src/kernel/realities";
import * as media from "../../src/kernel/media";

const key = { worldId: "sample", branchId: "main" };
const write = (expectedHeadSeq: number, branchId = "main", realityId = "r1") =>
  ({ ...key, branchId, expectedHeadSeq, realityId, actorSeat: "gm" });
const entity = (entityId: string, kind: k.EntityKind = "person", placeId?: string): k.EntityState => ({
  entityId, kind, canonicalName: entityId, aliases: [], standing: "provisional", aliveOrIntact: true,
  createdAtTurnSeq: 1, pronouns: { subj: "they", obj: "them", poss: "their", refl: "themself" },
  ...(placeId && { physicalParent: { mode: "at_place" as const, pose: { realityId: "r1", placeId } } }),
});
const place = (id: string) => entity(id, "place");
const seed = async (sql: k.Database, entities: k.EntityState[]) => {
  await cow.createWorld(sql, { ...key, title: "Garden", rphSessionId: "garden" });
  return cow.commitKernelMutation(sql, { ...write(0), entities, opKind: "opening" });
};
const fork = (branchId: string, parentBranchId = "main") => ({
  ...key, parentBranchId, branchId, label: branchId, rphSessionId: "session-" + branchId,
});
const permeability = (attenuationDb: number, state: "clear" | "opaque" = "opaque"): k.PortalPermeability => ({
  traversal: { state: "closed" }, visual: { state },
  acoustic: { attenuationDb },
});
function median(times: number[]) { return times.sort((a, b) => a - b)[Math.floor(times.length / 2)]; }

test("head pointer room read on 252 entities, bounded cuts, historical shadowing and a real CAS race", async () => {
  await using db = await openV5TestDb();
  const { sql } = db;
  expect(db.pgVersion).toStartWith("17.");
  await seed(sql, [place("lawn"), place("hall"),
    ...Array.from({ length: 250 }, (_, i) => entity("p" + i, "person", i < 10 ? "lawn" : "hall"))]);
  const query = { ...key, realityId: "r1", placeId: "lawn" };
  const times: number[] = [];
  for (let i = 0; i < 36; i++) {
    const start = performance.now();
    const result = await cow.resolveEntitiesAsOf(sql, query);
    if (i >= 4) times.push(performance.now() - start);
    expect(result.length).toBe(10);
  }
  console.log("head_ptr median ms (10 of 252)", median(times), "p95", times[30]);
  expect(median(times)).toBeLessThan(latencyLimit(1.5));
  await cow.createBranch(sql, fork("frozen"));
  const page = await entities.listEntitiesHead(sql, { ...key, limit: 200 });
  expect(page.items).toHaveLength(200);
  expect((await entities.listEntitiesHead(sql, { ...key, cursor: page.nextCursor!, limit: 200 })).items).toHaveLength(52);
  let parent = "main";
  const forks = [];
  for (let i = 1; i <= 10; i++) {
    const id = "f" + i, start = performance.now();
    const b = await cow.createBranch(sql, fork(id, parent));
    forks.push(performance.now() - start);
    expect(b.ancestry.length).toBeLessThanOrEqual(8);
    const [counts] = await sql`SELECT count(*)::int AS n FROM rpe_v5.rpe_kernel_head_ptr WHERE branch_id=${id}`;
    expect(counts.n).toBe(0);
    if (i === 9) expect(b.baseSnapshotId).toBeTruthy();
    await spatial.setEntityPose(sql, { ...write(i, id), entityId: "p" + (i - 1), pose: { realityId: "r1", placeId: "hall" } });
    parent = id;
  }
  console.log("fork median ms", median(forks), "max", forks[9]);
  expect(median(forks)).toBeLessThan(latencyLimit(5));
  expect(await cow.resolveEntitiesAsOf(sql, { ...query, branchId: parent })).toHaveLength(0);
  const branchTimes: number[] = [];
  for (let i = 0; i < 24; i++) {
    const start = performance.now();
    const batch = await cow.resolveEntitiesAsOf(sql, { ...query, branchId: parent, placeId: "hall", limit: 10 });
    if (i >= 4) branchTimes.push(performance.now() - start);
    expect(batch.length).toBe(10);
  }
  console.log("forked head_ptr median ms (10 of 252)", median(branchTimes), "p95", branchTimes[18]);
  expect(median(branchTimes)).toBeLessThan(latencyLimit(1.5));
  for (const seq of [1, 4, 9, 10, 11]) {
    expect(await cow.resolveEntitiesAsOf(sql, { ...query, branchId: parent, asOfStateSeq: seq })).toHaveLength(11 - seq);
  }
  const results = await Promise.allSettled(["one", "two"].map(id => entities.upsertEntity(sql, { ...write(1), entity: entity(id) })));
  expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1);
  expect(results.find(r => r.status === "rejected")?.reason).toMatchObject({ status: 409, code: "head_seq_conflict" });
  expect((await cow.listBranches(sql, key))).toHaveLength(12);
  expect(await cow.compareBranches(sql, { ...key, left: "main", right: parent })).toMatchObject({ entity: 11 });
  await spatial.setEntityPose(sql, { ...write(2), entityId: "p1", pose: { realityId: "r1", placeId: "hall" } });
  const frozenTimes = [];
  for (let i = 0; i < 24; i++) {
    const start = performance.now();
    const batch = await cow.resolveEntitiesAsOf(sql, { ...query, branchId: "frozen" });
    if (i >= 4) frozenTimes.push(performance.now() - start);
    expect(batch.length).toBe(10);
  }
  console.log("diverged head_ptr median ms (10 of 252)", median(frozenTimes), "p95", frozenTimes[18]);
  expect(median(frozenTimes)).toBeLessThan(latencyLimit(1.5));
  expect(await cow.compareBranches(sql, { ...key, left: "main", right: parent })).toMatchObject({ entity: 10 });
  const [snap] = await sql`SELECT byte_size FROM rpe_v5.rpe_branch_snapshot`;
  expect(Number(snap.byte_size)).toBeLessThan(3_000_000);
});

test("Undo appends a reversal, preserves history and refuses downstream memories and receipts", async () => {
  await using db = await openV5TestDb();
  const { sql } = db;
  const first = await seed(sql, [entity("a")]);
  const edit = await entities.upsertEntity(sql, { ...write(1), entity: { ...entity("a"), canonicalName: "After" } });
  await expect(cow.undoKernelReceipt(sql, { ...write(2), receiptId: first.receiptId })).rejects.toThrow("downstream");
  const undo = await cow.undoKernelReceipt(sql, { ...write(2), receiptId: edit.receiptId });
  expect((await entities.getEntityHead(sql, { ...key, entityId: "a" }))?.canonicalName).toBe("a");
  expect((await entities.getEntityHead(sql, { ...key, entityId: "a", asOfStateSeq: 2 }))?.canonicalName).toBe("After");
  const [r] = await sql`SELECT superseded_by_receipt_id FROM rpe_v5.rpe_kernel_receipt WHERE receipt_id=${edit.receiptId}`;
  expect(r.superseded_by_receipt_id).toBe(undo.receiptId);
  await remember(sql, "main", undo.receiptId);
  await expect(cow.undoKernelReceipt(sql, { ...write(3), receiptId: undo.receiptId })).rejects.toThrow("downstream");
});

test("story and sovereignty receipts capture the inherited preimage and reverse on the writing branch", async () => {
  await using db = await openV5TestDb();
  const { sql } = db;
  const original = { master: 0.4, domainOverrides: { coincidenceAndTiming: 0.2 } };
  await cow.createWorld(sql, { ...key, title: "Garden", rphSessionId: "garden", defaultSovereignty: original });
  const story = { horizonId: "bell", kind: "thread" as const, title: "A distant bell", payload: { count: 2 },
    dueClockMs: 3.25, discoveredBySeatIds: ["watch"] };
  const first = await cow.commitKernelMutation(sql, { ...write(0), opKind: "story.create", story });
  await cow.createBranch(sql, fork("east"));
  await cow.undoKernelReceipt(sql, { ...write(1), receiptId: first.receiptId });
  const edit = await cow.commitKernelMutation(sql, { ...write(1, "east"), opKind: "story.update",
    story: { ...story, title: "The chime", payload: { pitch: "low" }, discoveredBySeatIds: [] } });
  expect(edit.story?.payload).toEqual({ count: 2, pitch: "low" });
  const sovereignty = { master: 1 };
  const dial = await cow.commitKernelMutation(sql, { ...write(2, "east"), opKind: "sovereignty", sovereignty });
  expect((await cow.branch(sql, fork("east"))).sovereigntyProfile).toEqual(sovereignty);
  const [receipt] = await sql`SELECT before_slice,after_slice FROM rpe_v5.rpe_kernel_receipt
    WHERE receipt_id=${dial.receiptId} LIMIT 1`;
  expect(receipt).toEqual({ before_slice: { sovereignty: original }, after_slice: { sovereignty } });
  await cow.undoKernelReceipt(sql, { ...write(3, "east"), receiptId: dial.receiptId });
  expect((await cow.branch(sql, fork("east"))).sovereigntyProfile).toEqual(original);
  await cow.undoKernelReceipt(sql, { ...write(4, "east"), receiptId: edit.receiptId });
  const rows = await sql`SELECT branch_id,title,payload_jsonb,due_clock_ms,discovered_by_seat_ids,deleted
    FROM rpe_v5.rpe_story_horizon WHERE world_id='sample' AND horizon_id='bell'
      AND (branch_id,state_seq) IN (('east',5),('main',2)) ORDER BY branch_id LIMIT 2`;
  expect(rows[0]).toEqual({ branch_id: "east", title: story.title, payload_jsonb: story.payload,
    due_clock_ms: 3.25, discovered_by_seat_ids: ["watch"], deleted: false });
  expect(rows[1]).toMatchObject({ branch_id: "main", deleted: true });
  const newer = await cow.commitKernelMutation(sql, { ...write(2), opKind: "story.create", story });
  await cow.commitKernelMutation(sql, { ...write(3), opKind: "story.update", story: { ...story, title: "Echo" } });
  await expect(cow.undoKernelReceipt(sql, { ...write(4), receiptId: newer.receiptId })).rejects.toThrow("downstream");
  const prior = await cow.commitKernelMutation(sql, { ...write(4), opKind: "sovereignty", sovereignty });
  await cow.commitKernelMutation(sql, { ...write(5), opKind: "sovereignty", sovereignty: { master: 0 } });
  await expect(cow.undoKernelReceipt(sql, { ...write(6), receiptId: prior.receiptId })).rejects.toThrow("downstream");
  expect((await cow.branch(sql, key)).headSeq).toBe(6);
});

async function remember(sql: k.Database, branch: string, receiptId: string) {
  await sql`INSERT INTO rpe_v5.rpe_cast_episode(episode_id,world_id,branch_id,reality_id,actor_id,state_seq,literary_turn_seq,world_clock_ms,
    mode,summary_md,emotional_charge,sensory_fidelity,retention,source_receipt_ids)
    VALUES(gen_random_uuid(),'sample',${branch},'r1','a',2,2,1.25,'witnessed','A turn',0.5,'vivid','scar',ARRAY[${receiptId}::uuid])`;
  await sql`INSERT INTO rpe_v5.rpe_chronicle_turn(world_id,branch_id,turn_seq,committed_state_seq,active_take_id,workflow_kind,
    situations,phase_b1_status,phase_b2_status,created_at) VALUES('sample',${branch},2,2,'t','scene','{}','settled','settled',1)`;
  await sql`INSERT INTO rpe_v5.rpe_chronicle_take(world_id,branch_id,turn_seq,take_id,pre_turn_state_seq,post_turn_state_seq,swipe_mode,prng_seed,provenance,created_at)
    VALUES('sample',${branch},2,'t',1,2,'initial',12,'{}',1)`;
  await sql`INSERT INTO rpe_v5.rpe_chronicle_beat(world_id,branch_id,turn_seq,take_id,beat_index,part_name,reality_id,
    world_clock_ms,prose_literal) VALUES('sample',${branch},2,'t',0,'intro','r1',1.25,'A bell rang.')`;
}

test("rehearsal keeps only selected truths and horizons, promotes a different take, and discards stale takes", async () => {
  await using db = await openV5TestDb();
  const { sql } = db;
  await seed(sql, [entity("a")]);
  for (const id of ["keep", "promote", "discard"]) {
    await cow.createRehearsalFork(sql, fork(id));
    const { receiptId } = await entities.upsertEntity(sql, { ...write(1, id), entity: entity("b") });
    await remember(sql, id, receiptId);
  }
  await cow.promoteRehearsalToCanon(sql, { ...write(2, "promote"), expectedParentHeadSeq: 1 });
  expect((await entities.getEntityHead(sql, { ...key, entityId: "b" }))?.entityId).toBe("b");
  await expect(cow.promoteRehearsalToCanon(sql, { ...write(2, "discard"), expectedParentHeadSeq: 2 }))
    .rejects.toMatchObject({ code: "head_seq_conflict" });
  await cow.discardRehearsal(sql, write(2, "discard"));
  const kept = await cow.keepDiscoveriesAndDiscardTake(sql, { ...write(2, "keep"), expectedParentHeadSeq: 2,
    layer1Truths: [{ slug: "bell", title: "Bell", markdownTemplate: "The bell is brass.",
      activationRule: { mode: "manual", caseSensitive: false, wholeWord: true, scanDepthTurns: 1, probability: 1,
        vectorSemanticEnabled: false, persistence: { kind: "none" }, recursion: { maxDepth: 0, noCascadeOut: true,
          noCascadeIn: true, cascadeOnly: false }, promptSlot: "ACTIVE_CANON", audienceLayers: ["gm"] } }],
    layer4Horizons: [{ horizonId: "loose", kind: "thread", title: "Broken rope", payload: { due: true } }],
  });
  expect(kept.headSeq).toBe(3);
  for (const table of ["rpe_kernel_receipt", "rpe_entity_rev", "rpe_chronicle_turn", "rpe_chronicle_take",
    "rpe_chronicle_beat", "rpe_cast_episode", "rpe_kernel_head_ptr"]) {
    expect(await sql`SELECT 1 FROM ${sql("rpe_v5." + table)} WHERE branch_id IN ('keep','discard')`).toHaveLength(0);
  }
  expect(await sql`SELECT 1 FROM rpe_v5.rpe_chronicle_beat WHERE branch_id='main'`).toHaveLength(1);
  expect(await sql`SELECT 1 FROM rpe_v5.rpe_wiki_article WHERE branch_id='main' AND slug='bell'`).toHaveLength(1);
  expect(await sql`SELECT 1 FROM rpe_v5.rpe_story_horizon WHERE branch_id='main' AND horizon_id='loose'`).toHaveLength(1);
});

test("world lock, JIT reversibility, recurring standing, aliases and bounded competence", async () => {
  await using db = await openV5TestDb();
  const { sql } = db;
  await seed(sql, [place("hall")]);
  const lock = { ...key, branchId: null, lockId: "origin", subject: "Who forged the bell?", scopeTags: ["bell"],
    forbiddenResolutionClaims: ["the maker was blue"], lockedBy: "owner" as const };
  await entities.createProtectedUnknown(sql, { ...write(1), lock });
  const a: k.EntityState = { ...entity("maker", "person", "hall"), aliases: [
    { alias: "Red", kind: "title", validUntilClockMs: 10, knownByScope: "public" },
    { alias: "Blue", kind: "chosen_name", validFromClockMs: 10, knownByScope: "named_seats", knownBySeatIds: ["s"] }],
    competence: { entityId: "maker", backgroundLensIds: [], domains: {
      craft: { tier: "expert", basis: "Training", source: "tier0_bio" } }, hardLimitations: [], authorityGrants: [] } };
  const q = { entity: a, claimSummary: "The maker was Blue" };
  await expect(entities.fencedImproviseEntity(sql, { ...write(2), ...q })).rejects.toMatchObject({
    status: 409, code: "protected_unknown_locked", lockId: "origin" });
  expect((await cow.branch(sql, key)).headSeq).toBe(2);
  await entities.releaseProtectedUnknown(sql, { ...write(2), lockId: "origin", callerRole: "owner", confirmProtectedUnlock: true });
  await entities.fencedImproviseEntity(sql, { ...write(3), ...q });
  const recur = await entities.fencedImproviseEntity(sql, { ...write(4), ...q });
  expect((await entities.getEntityHead(sql, { ...key, entityId: "maker" }))?.standing).toBe("established");
  expect(await entities.resolveAliasAtClock(sql, { ...key, alias: "Red", clockMs: 9 })).toBe("maker");
  expect(await entities.resolveAliasAtClock(sql, { ...key, alias: "Red", clockMs: 10 })).toBeUndefined();
  expect(entities.resolveKnownName(a, "s", 11)).toBe("Blue");
  const envelope = await entities.getCompetenceEnvelope(sql, { ...key, entityId: "maker" });
  expect(entities.evaluateCompetenceAffordance(envelope, { domain: "craft", minimumTier: "expert" }).allowed).toBeTrue();
  expect(entities.evaluateCompetenceAffordance(envelope, { domain: "surgery", minimumTier: "expert" }).allowed).toBeFalse();
  await cow.undoKernelReceipt(sql, { ...write(5), receiptId: recur.receiptId });
  expect((await entities.getEntityHead(sql, { ...key, entityId: "maker" }))?.standing).toBe("provisional");
});

test("one focus, two portal hops, independent sight and acoustic thresholds", async () => {
  await using supervisor = new KernelSupervisor();
  const base: k.SensoryInput = { source: { realityId: "r1", placeId: "a" }, listener: { realityId: "r1", placeId: "b" },
    voice: "normal_speech", portals: [permeability(24)] };
  const times: number[] = [];
  function hear(input: Partial<k.SensoryInput>) {
    const start = performance.now(), result = supervisor.runSync(k.solveSensoryEnvelope, { ...base, ...input });
    times.push(performance.now() - start);
    return result;
  }
  expect(hear({}).clarity).toBe("clear");
  expect(hear({ portals: [permeability(28), permeability(10)] }).clarity).toBe("muffled");
  expect(hear({ portals: [permeability(38)], listener: { ...base.listener, posture: "ear_to_door" } }).effectiveDb).toBe(38);
  expect(hear({ ambientNoiseDb: 15 }).clarity).toBe("inaudible");
  expect(hear({ portals: [permeability(28, "clear")], ambientNoiseDb: 12 }).clarity).toBe("visual_only");
  expect(hear({ portals: [], listener: base.source, voice: "whisper", zoneHops: 1 }).effectiveDb).toBe(20);
  expect(hear({ source: { ...base.source, posM: { x: 0, y: 0, z: 0 } },
    listener: { ...base.listener, posM: { x: 6, y: 8, z: 0 } } }).effectiveDb).toBe(18);
  console.log("supervised solver ms median", median(times), "max", Math.max(...times));
  expect(Math.max(...times)).toBeLessThan(latencyLimit(5));
});

test("inspection pages through deep containment to the final pose without losing the outer rollup", async () => {
  await using db = await openV5TestDb();
  const boxes = Array.from({ length: 30 }, (_, i) => ({
    ...entity(String(i), "container"), physicalParent: { mode: "inside" as const, parentEntityId: String(i + 1) },
  }));
  await seed(db.sql, [place("room"), entity("30", "container", "room"), ...boxes,
    { ...entity("stone", "item"), physical: { massKg: 3, volumeL: 1, quantity: 1, stackable: false },
      physicalParent: { mode: "inside", parentEntityId: "0" } }]);
  const result = await conservation.inspectConservation(db.sql, { ...key, entityId: "stone" });
  expect(result.breadcrumb.map((x: { name: string }) => x.name)).toEqual([...boxes.map(b => b.entityId), "30", "room"]);
  expect(result.rollups.at(-1)).toMatchObject({ entityId: "30", massKg: 3 });
  expect(result.pose?.placeId).toBe("room");
});

test("one physical location follows the carrier, rolls up quantity and keeps distinct legal relationships", async () => {
  await using db = await openV5TestDb();
  const { sql } = db;
  await seed(sql, [place("study"), place("lawn"), entity("owner"), entity("trustee"),
    { ...entity("porter", "person", "study"), capacity: { massKg: 4 } },
    { ...entity("pocket", "container"), capacity: { volumeL: 3 }, physicalParent: { mode: "inside", parentEntityId: "porter" } },
    { ...entity("coin", "item", "lawn"), physical: { quantity: 2, massKg: 1, volumeL: 1, stackable: true } }]);
  await conservation.transferPhysicalEntity(sql, { ...write(1), entityId: "coin", physicalParent: { mode: "inside", parentEntityId: "pocket" } });
  const inspect = () => conservation.inspectConservation(sql, { ...key, entityId: "coin" });
  expect((await inspect()).breadcrumb.map((x: { name: string }) => x.name)).toEqual(["pocket", "porter", "study"]);
  expect((await inspect()).rollups[2]).toMatchObject({ massKg: 2, volumeL: 2 });
  await expect(conservation.transferPhysicalEntity(sql, { ...write(2), entityId: "porter",
    physicalParent: { mode: "inside", parentEntityId: "pocket" } })).rejects.toThrow("cycle");
  for (const physical of [{ massKg: 3, volumeL: 1 }, { massKg: 1, volumeL: 2 }]) {
    await expect(entities.upsertEntity(sql, { ...write(2), entity: { ...entity("weight", "item"),
      physical: { ...physical, stackable: false, quantity: 1 }, physicalParent: { mode: "inside", parentEntityId: "pocket" } } }))
      .rejects.toThrow("capacity");
  }
  await cow.createBranch(sql, fork("kid"));
  await cow.createBranch(sql, fork("original"));
  const move = (branchId: string) => conservation.transferPhysicalEntity(sql, { ...write(2, branchId), entityId: "porter",
    physicalParent: { mode: "at_place", pose: { realityId: "r1", placeId: "lawn" } } });
  await move("kid");
  expect((await entities.getEntityHead(sql, { ...key, branchId: "kid", entityId: "coin" }))?.placeId).toBe("lawn");
  expect((await entities.getEntityHead(sql, { ...key, entityId: "coin" }))?.placeId).toBe("study");
  await move("main");
  expect((await entities.getEntityHead(sql, { ...key, branchId: "original", entityId: "coin" }))?.placeId).toBe("study");
  expect(await cow.resolveEntitiesAsOf(sql, { ...key, branchId: "original", placeId: "study" })).toHaveLength(3);
  expect(await cow.resolveEntitiesAsOf(sql, { ...key, branchId: "original", placeId: "lawn" })).toHaveLength(0);
  for (const branchId of ["main", "kid"]) {
    const ptr = await sql`SELECT * FROM rpe_v5.rpe_kernel_head_ptr WHERE branch_id=${branchId} AND place_id='lawn'`;
    expect(ptr).toHaveLength(3);
    expect(ptr.find(r => r.entity_id === "coin")).toMatchObject({ parent_entity_id: "pocket", parent_mode: "inside" });
  }
  const edge = { attributes: {}, validFromClockMs: 0, visibility: "public" as const };
  await entities.upsertRelation(sql, { ...write(3), relation: { ...edge, relationId: "a", type: "legal_owner",
    fromEntityId: "coin", toEntityId: "owner" } });
  await entities.upsertRelation(sql, { ...write(4), relation: { ...edge, relationId: "b", type: "held_in_trust_for",
    fromEntityId: "coin", toEntityId: "trustee" } });
  expect((await inspect()).legalRelations.map((x: { type: string }) => x.type)).toEqual(["legal_owner", "held_in_trust_for"]);
  expect(await entities.queryRelations(sql, { ...key, rootEntityIds: ["owner"], hops: 2 })).toHaveLength(2);
  expect((await inspect()).pose?.placeId).toBe("lawn");
});

test("nested places, a portal landing, a second arrival, same-room posture and map Undo", async () => {
  await using db = await openV5TestDb();
  const { sql } = db;
  await seed(sql, [place("hall"), place("court"), entity("a", "person", "hall"), entity("b", "person", "hall")]);
  await spatial.upsertPlace(sql, { ...write(1), entity: { ...place("room"), place: { level: "room", parentPlaceIds: ["hall"] } } });
  expect(await spatial.listPlaceSubtree(sql, { ...key, placeId: "hall" })).toHaveLength(2);
  await expect(spatial.upsertPlace(sql, { ...write(2), entity: { ...place("hall"),
    place: { level: "floor", parentPlaceIds: ["room"] } } })).rejects.toThrow("cycle");
  const portal = { portalId: "door", fromPlaceId: "hall", fromRealityId: "r1", toPlaceId: "room", toRealityId: "r1",
    permeability: { ...permeability(5), traversal: { state: "open" as const } }, bidirectional: true };
  await spatial.upsertPortal(sql, { ...write(2), portal });
  const posM = { x: 2, y: 1, z: 0 };
  const plan: k.ParcelMap = { rooms: [], scaleMeters: 1.5, fixtures: [], walls: [],
    anchorZones: [{ name: "east", posM, portalId: "door" }] };
  await spatial.savePlaceFloorPlan(sql, { ...write(3), placeId: "room", plan });
  const edit = await spatial.savePlaceFloorPlan(sql, { ...write(4), placeId: "room", plan: { ...plan, scaleMeters: 3 } });
  await cow.undoKernelReceipt(sql, { ...write(5), receiptId: edit.receiptId });
  expect(await spatial.getPlaceFloorPlan(sql, { ...key, placeId: "room" })).toEqual({ ...plan, geometryMode: "metric_grid" });
  const pose = { placeId: "room", realityId: "r1" };
  await spatial.setEntityPose(sql, { ...write(6), entityId: "a", pose, portalId: "door" });
  await spatial.setEntityPose(sql, { ...write(7), entityId: "b", pose, portalId: "door" });
  await spatial.setEntityPose(sql, { ...write(8), entityId: "a", pose: { ...pose, posture: "ear_to_door" } });
  expect((await conservation.inspectConservation(sql, { ...key, entityId: "a" })).pose).toMatchObject({ posM, anchorZone: "east" });
  expect((await conservation.inspectConservation(sql, { ...key, entityId: "b" })).pose?.posM?.x).toBe(3.5);
  await spatial.deletePortal(sql, { ...write(9), portalId: "door" });
  await spatial.setEntityPose(sql, { ...write(10), entityId: "a", pose: { ...pose, placeId: "court" } });
  expect((await conservation.inspectConservation(sql, { ...key, entityId: "a" })).pose?.anchorZone).toBe("entrance");
});

test("unvisited reality is invisible, clocks dilate independently and transit retains visits", async () => {
  await using db = await openV5TestDb();
  const { sql } = db;
  await seed(sql, [place("pier"), entity("visitor", "person", "pier"), entity("other", "person", "pier")]);
  await realities.createReality(sql, { ...write(1), reality: { realityId: "r2", label: "Dream", sourceKind: "blank_pocket",
    sourceWorldId: "sample", clockEpochMs: 0, clockRateRatio: 12, activeScene: false } });
  await entities.upsertEntity(sql, { ...write(2, "main", "r2"), entity: place("shore") });
  const viewer = { ...key, viewerSeatId: "character:visitor" };
  expect(await realities.canSeatObserveReality(sql, { ...viewer, realityId: "r2" })).toBeFalse();
  expect((await realities.listRealitiesForSeat(sql, viewer)).map(h => h.realityId)).toEqual(["r1"]);
  await realities.advanceRealityClock(sql, { ...write(3), elapsedMs: 1.25 });
  await realities.advanceRealityClock(sql, { ...write(4, "main", "r2"), elapsedMs: 1.25 });
  await realities.createCrossRealityPortal(sql, { ...write(5), portal: { portalId: "gate", kind: "dream",
    fromRealityId: "r1", fromPlaceId: "pier", toRealityId: "r2", toPlaceId: "shore", bidirectional: true,
    permeability: { ...permeability(0), traversal: { state: "open" } } } });
  await realities.transitCrossReality(sql, { ...write(6), portalId: "gate", entityId: "visitor" });
  expect((await realities.listRealitiesForSeat(sql, viewer)).map(h => h.clockEpochMs)).toEqual([1.25, 15]);
  expect(await realities.listRealitiesForSeat(sql, { ...viewer, viewerSeatId: "character:other" })).toHaveLength(1);
  expect((await entities.getEntityHead(sql, { ...key, entityId: "visitor" }))?.presence).toBe("away");
  await realities.transitCrossReality(sql, { ...write(7, "main", "r2"), portalId: "gate", entityId: "visitor" });
  expect(await realities.canSeatObserveReality(sql, { ...viewer, realityId: "r2" })).toBeTrue();
  expect((await entities.getEntityHead(sql, { ...key, entityId: "visitor" }))?.placeId).toBe("pier");
});

test("Pi image fitting, content deduplication, thumbnail and pre-read binding membrane", async () => {
  await using db = await openV5TestDb();
  await using supervisor = new KernelSupervisor();
  const dataDir = await mkdtemp(join(tmpdir(), "vault-"));
  try {
    const { sql } = db;
    await seed(sql, [entity("a")]);
    const bytes = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
    const arg = { dataDir, supervisor, mimeType: "image/png", bytes: new Uint8Array(bytes) };
    const asset = await media.storeMediaAsset(sql, arg);
    expect(asset).toMatchObject({ width: 1, height: 1, mediaSha256: new Bun.CryptoHasher("sha256").update(bytes).digest("hex") });
    expect(asset.thumbSha256).toBeTruthy();
    expect(await media.storeMediaAsset(sql, arg)).toEqual(asset);
    expect(await sql`SELECT media_sha256 FROM rpe_v5.rpe_media_asset`).toHaveLength(1);
    const read = { ...key, dataDir, mediaSha256: asset.mediaSha256, viewerSeatId: "a", veilState: "down" as const };
    expect(await media.readMediaAssetBytes(sql, read)).toBeUndefined();
    const binding = await media.bindMediaAsset(sql, { ...write(1), binding: { targetId: "a", targetKind: "entity_portrait",
      mediaSha256: asset.mediaSha256, membraneVisibility: { allowSeatIds: ["a"] } } });
    expect(await media.listMediaBindingsForSeat(sql, { ...read, viewerSeatId: "b" })).toHaveLength(0);
    expect(await media.listMediaBindingsForSeat(sql, { ...key, veilState: "open" })).toHaveLength(1);
    expect(await media.readMediaAssetBytes(sql, { ...read, viewerSeatId: "b", thumbnail: true })).toBeUndefined();
    const image = await media.readMediaAssetBytes(sql, read);
    expect(image?.bytes).toEqual(bytes);
    expect(image?.cacheControl).toBe("private, max-age=31536000, immutable");
    expect((await media.readMediaAssetBytes(sql, { ...read, thumbnail: true }))?.bytes.byteLength).toBeGreaterThan(0);
    await cow.createBranch(sql, fork("illustrated"));
    await cow.undoKernelReceipt(sql, { ...write(2), receiptId: binding.receiptId });
    expect(await media.readMediaAssetBytes(sql, read)).toBeUndefined();
    expect((await media.readMediaAssetBytes(sql, { ...read, branchId: "illustrated" }))?.bytes).toEqual(bytes);
    // A synthetic four-by-two 24-bit bitmap must be fitted and converted.
    const bmp = Buffer.alloc(54 + 24);
    bmp.write("BM");
    for (const [offset, value] of [[2, bmp.length], [10, 54], [14, 40], [18, 4], [22, 2], [34, 24]]) {
      bmp.writeUInt32LE(value, offset);
    }
    bmp.writeUInt16LE(1, 26);
    bmp.writeUInt16LE(24, 28);
    const fitted = await media.storeMediaAsset(sql, { ...arg, bytes: new Uint8Array(bmp), mimeType: "image/bmp",
      limits: { maxWidth: 2, maxHeight: 2, maxBytes: 4096 }, thumbnailSize: 1 });
    expect(fitted).toMatchObject({ width: 2, height: 1, mimeType: "image/png" });
    expect(fitted.mediaSha256).not.toBe(fitted.thumbSha256);
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("a ninth fork and a 5,001st receipt dispatch committed cuts on the terminal worker", async () => {
  await using db = await openV5TestDb({ maxConnections: 1 });
  await using supervisor = new KernelSupervisor();
  const { sql, connectionUrl } = db;
  const worker = { supervisor, connectionUrl };
  const completed = () => supervisor.resources()["worker-terminal"]?.completed;
  await seed(sql, [entity("guide")]);
  let parent = "main";
  for (let n = 1; n <= 9; n++) {
    const child = await cow.createBranch(sql, { ...fork("layer" + n, parent), ...worker });
    expect(child.ancestry).toHaveLength(n === 9 ? 0 : n);
    expect(completed()).toBe(n === 9 ? 1 : 0);
    parent = child.branchId;
  }
  const cut = { ...key, branchId: parent };
  expect((await cow.branch(sql, cut)).baseSnapshotId).toBeTruthy();
  await sql`INSERT INTO rpe_v5.rpe_kernel_receipt(receipt_id,world_id,branch_id,reality_id,state_seq,take_id,
    world_clock_ms,actor_seat,op_kind,before_slice,after_slice,worded_summary,sovereignty_snapshot,created_at)
    SELECT gen_random_uuid(),'sample',${parent},'r1',2,'t',0,'gm','observation','{}',jsonb_build_object('observation',i),
      'Observation','{}',i FROM generate_series(1,4999) i`;
  const edit = (n: number) => cow.commitKernelMutation(sql, { ...write(n, parent), ...worker, opKind: "rename",
    entities: [{ ...entity("guide"), canonicalName: "Guide " + n }] });
  await edit(1);
  expect(completed()).toBe(1);
  await edit(2);
  expect(completed()).toBe(2);
  const { baseSnapshotId } = await cow.branch(sql, cut);
  const [base] = await sql`SELECT at_state_seq FROM rpe_v5.rpe_branch_snapshot WHERE snapshot_id=${baseSnapshotId}`;
  expect(Number(base.at_state_seq)).toBe(3);
  for (const [asOfStateSeq, name] of [[1, "guide"], [2, "Guide 1"], [3, "Guide 2"]] as const) {
    expect((await entities.getEntityHead(sql, { ...cut, asOfStateSeq, entityId: "guide" }))?.canonicalName).toBe(name);
  }
  expect(baseSnapshotId).toBe((await supervisor.dispatch(k.branchBaseSnapshot, { ...cut, connectionUrl })).snapshotId);
  const nested = { ...fork("nested", "layer8"), ...worker };
  await expect(sql.begin(async tx => {
    expect((await cow.createBranch(tx, nested)).baseSnapshotId).toBeTruthy();
    throw new Error("Roll back the outer transaction");
  })).rejects.toThrow("Roll back the outer transaction");
  expect(completed()).toBe(3);
  await expect(cow.branch(sql, nested)).rejects.toThrow("Branch not found");
  await supervisor.close();
  await expect(cow.createBranch(sql, nested)).rejects.toMatchObject({
    name: "SnapshotDispatchError", committed: { ...key, branchId: "nested", headSeq: 1 },
  });
  expect((await cow.branch(sql, nested)).headSeq).toBe(1);
});

test("a 5,001st receipt checkpoints in place and older cuts survive another checkpoint", async () => {
  await using db = await openV5TestDb();
  const { sql } = db;
  await seed(sql, [entity("historian")]);
  await sql.begin(async tx => {
    await tx`INSERT INTO rpe_v5.rpe_kernel_receipt(receipt_id,world_id,branch_id,reality_id,state_seq,take_id,
      world_clock_ms,actor_seat,op_kind,before_slice,after_slice,worded_summary,sovereignty_snapshot,created_at)
      SELECT gen_random_uuid(),'sample','main','r1',i,'t',0,'gm','observation','{}',jsonb_build_object('observation',i),
        'Observation',jsonb_build_object('master',0.5),i FROM generate_series(2,5000) i`;
    await tx`UPDATE rpe_v5.rpe_branch SET head_seq=5000 WHERE world_id='sample' AND branch_id='main'`;
  });
  const a = entity("historian");
  await entities.upsertEntity(sql, { ...write(5000), entity: { ...a, canonicalName: "Archivist" } });
  expect((await cow.branch(sql, key)).baseSnapshotId).toBeTruthy();
  await entities.upsertEntity(sql, { ...write(5001), entity: { ...a, canonicalName: "Curator" } });
  await using supervisor = new KernelSupervisor();
  const snapshot = await supervisor.dispatch(k.branchBaseSnapshot, { ...key, connectionUrl: db.connectionUrl });
  expect(snapshot.atStateSeq).toBe(5002);
  expect(snapshot.atTurnSeq).toBe(0);
  expect(supervisor.resources()["worker-terminal"]?.completed).toBe(1);
  expect((await cow.branch(sql, key)).baseSnapshotId).toBe(snapshot.snapshotId);
  const earlier = await cow.createBranch(sql, { ...fork("earlier"), forkStateSeq: 5001 });
  expect((await entities.getEntityHead(sql, { ...earlier, entityId: "historian" }))?.canonicalName).toBe("Archivist");
  for (const [asOfStateSeq, name] of [[5000, "historian"], [5001, "Archivist"], [5002, "Curator"]] as const) {
    expect((await entities.getEntityHead(sql, { ...key, entityId: "historian", asOfStateSeq }))?.canonicalName).toBe(name);
  }
});

test("older forks stay frozen through parent moves, child tombstones, rename and active clock changes", async () => {
  await using db = await openV5TestDb();
  const { sql } = db;
  const worker = entity("worker", "person", "shop");
  await seed(sql, [place("shop"), place("yard"), worker, entity("assistant", "person", "shop")]);
  const forked = await cow.createBranch(sql, fork("branch"));
  await spatial.setEntityPose(sql, { ...write(1), entityId: "worker", pose: { realityId: "r1", placeId: "yard" } });
  await realities.advanceRealityClock(sql, { ...write(2), elapsedMs: 42 });
  expect((await realities.listRealitiesForSeat(sql, { ...forked, viewerSeatId: "character:worker" }))[0].clockEpochMs).toBe(0);
  expect(await cow.resolveEntitiesAsOf(sql, { ...forked, placeId: "yard" })).toHaveLength(0);
  const rename = { ...worker, canonicalName: "Rider" };
  await entities.upsertEntity(sql, { ...write(1, "branch"), entity: rename });
  await entities.triageProvisionalEntity(sql, { ...write(2, "branch"), action: "retract", entityId: "assistant" });
  expect(await cow.resolveEntitiesAsOf(sql, { ...forked, placeId: "shop" })).toHaveLength(1);
  expect(await cow.resolveEntitiesAsOf(sql, { ...forked, q: "worker" })).toHaveLength(0);
  expect(await cow.resolveEntitiesAsOf(sql, { ...forked, placeId: "shop", asOfStateSeq: 1 })).toHaveLength(2);
  expect(await cow.resolveEntitiesAsOf(sql, { ...key, placeId: "shop" })).toHaveLength(1);
  await expect(cow.createWorld(sql, { ...key, worldId: "other", title: "Elsewhere", rphSessionId: "other" }))
    .rejects.toThrow("already in use");
});

test("mobile frames keep interior poses, reject self-containment and preserve passengers across a move", async () => {
  await using db = await openV5TestDb();
  const { sql } = db;
  await seed(sql, [place("dock"), place("bay"), entity("ship", "vehicle", "dock")]);
  await spatial.upsertPlace(sql, { ...write(1), entity: { ...place("cabin"),
    place: { level: "room", parentPlaceIds: [], mobileFrameEntityId: "ship" } } });
  const pose = { realityId: "r1", placeId: "cabin", posM: { x: 1, y: 1, z: 0 },
    anchorZone: "bench", footprintM: { w: 0.5, d: 0.5 } };
  await entities.upsertEntity(sql, { ...write(2), entity: { ...entity("passenger"), physicalParent: { mode: "at_place", pose } } });
  await expect(entities.fencedImproviseEntity(sql, { ...write(3), claimSummary: "A visitor arrives",
    entity: { ...entity("visitor"), physicalParent: { mode: "at_place", pose } } })).rejects.toThrow("footprint");
  await expect(spatial.setEntityPose(sql, { ...write(3), entityId: "ship",
    pose: { ...pose, posM: { x: 5, y: 5, z: 0 } } })).rejects.toThrow("cycle");
  await spatial.setEntityPose(sql, { ...write(3), entityId: "ship", pose: { realityId: "r1", placeId: "bay" } });
  expect((await spatial.listPlaceSubtree(sql, { ...key, placeId: "bay" })).map(p => p.entityId)).toEqual(["bay", "cabin"]);
  expect(await spatial.listPlaceSubtree(sql, { ...key, placeId: "dock" })).toHaveLength(1);
  expect((await conservation.inspectConservation(sql, { ...key, entityId: "passenger" })).pose).toEqual(pose);
});

test("dependent receipts protect prior edits, merge redirects social links and all surviving aliases", async () => {
  await using db = await openV5TestDb();
  const { sql } = db;
  await seed(sql, [entity("alias"), entity("artist"), entity("patron")]);
  const first = await entities.upsertEntity(sql, { ...write(1), entity: entity("stranger") });
  await entities.upsertEntity(sql, { ...write(2), entity: entity("visitor"), sourceReceiptIds: [first.receiptId] });
  await expect(cow.undoKernelReceipt(sql, { ...write(3), receiptId: first.receiptId })).rejects.toThrow("downstream");
  await entities.upsertRelation(sql, { ...write(3), relation: { relationId: "grant", fromEntityId: "alias", toEntityId: "patron",
    type: "granted_use", visibility: "restricted", attributes: {}, validFromClockMs: 0 } });
  await entities.triageProvisionalEntity(sql, { ...write(4), entityId: "alias", action: "merge", mergeIntoEntityId: "artist" });
  expect((await entities.queryRelations(sql, { ...key, rootEntityIds: ["artist"], hops: 100 }))[0].toEntityId).toBe("patron");
  expect(await entities.resolveAliasAtClock(sql, { ...key, alias: "alias", clockMs: 0 })).toBe("artist");
  await entities.triageProvisionalEntity(sql, { ...write(5), entityId: "artist", action: "establish" });
  await entities.triageProvisionalEntity(sql, { ...write(6), entityId: "artist", action: "canon" });
  expect((await entities.getEntityHead(sql, { ...key, entityId: "artist" }))?.standing).toBe("canon");
});

test("actor and control planes share focus geometry, weather and wall occlusion", async () => {
  await using supervisor = new KernelSupervisor();
  const input: k.SensoryInput = {
    source: { placeId: "porch", realityId: "r1", posM: { x: 3, y: 1, z: 0 } },
    listener: { placeId: "porch", realityId: "r1", facingDeg: 0, posM: { x: 1, y: 1, z: 0 } },
    voice: "raised_voice", ambientNoiseDb: 50, portals: [],
    walls: [{ from: { x: 2, y: 0 }, to: { x: 2, y: 3 } }],
  };
  const result = await supervisor.dispatch(k.solveActorSensoryEnvelope, input, { actorKey: "porch" });
  expect(result).toEqual(supervisor.runSync(k.solveSensoryEnvelope, input));
  expect(result.clarity).toBe("inaudible");
  expect(supervisor.runSync(k.solveSensoryEnvelope, { ...input, walls: [] }).clarity).toBe("visual_only");
});
