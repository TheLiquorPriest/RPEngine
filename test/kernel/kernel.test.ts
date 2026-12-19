// CORE chs. 2–3 and §10.2. Real PostgreSQL causal cuts, conservation, discovery and visibility.
import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { openV5TestDb } from "../helpers/pg-v5";
import { KernelSupervisor } from "../../src/supervisor";
import * as k from "../../src/kernel";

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
  await k.createWorld(sql, { ...key, title: "Garden", rphSessionId: "garden" });
  return k.commitKernelMutation(sql, { ...write(0), entities, opKind: "opening" });
};
const fork = (branchId: string, parentBranchId = "main") => ({
  ...key, parentBranchId, branchId, label: branchId, rphSessionId: "session-" + branchId,
});
const permeability = (attenuationDb: number, state: "clear" | "opaque" = "opaque"): k.PortalPermeability => ({
  traversal: { state: "closed" }, visual: { state },
  acoustic: { attenuationDb, muffleThresholdDb: 38, inaudibleThresholdDb: 24 },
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
    const result = await k.resolveEntitiesAsOf(sql, query);
    if (i >= 4) times.push(performance.now() - start);
    expect(result.length).toBe(10);
  }
  console.log("head_ptr median ms (10 of 252)", median(times), "p95", times[30]);
  expect(median(times)).toBeLessThan(1.5);
  await k.createBranch(sql, fork("frozen"));
  const page = await k.listEntitiesHead(sql, { ...key, limit: 200 });
  expect(page.items).toHaveLength(200);
  expect((await k.listEntitiesHead(sql, { ...key, cursor: page.nextCursor!, limit: 200 })).items).toHaveLength(52);
  let parent = "main";
  const forks = [];
  for (let i = 1; i <= 10; i++) {
    const id = "f" + i, start = performance.now();
    const b = await k.createBranch(sql, fork(id, parent));
    forks.push(performance.now() - start);
    expect(b.ancestry.length).toBeLessThanOrEqual(8);
    const [counts] = await sql`SELECT count(*)::int AS n FROM rpe_v5.rpe_kernel_head_ptr WHERE branch_id=${id}`;
    expect(counts.n).toBe(0);
    if (i === 9) expect(b.baseSnapshotId).toBeTruthy();
    await k.setEntityPose(sql, { ...write(i, id), entityId: "p" + (i - 1), pose: { realityId: "r1", placeId: "hall" } });
    parent = id;
  }
  console.log("fork median ms", median(forks), "max", forks[9]);
  expect(median(forks)).toBeLessThan(5);
  expect(await k.resolveEntitiesAsOf(sql, { ...query, branchId: parent })).toHaveLength(0);
  const branchTimes: number[] = [];
  for (let i = 0; i < 24; i++) {
    const start = performance.now();
    const batch = await k.resolveEntitiesAsOf(sql, { ...query, branchId: parent, placeId: "hall", limit: 10 });
    if (i >= 4) branchTimes.push(performance.now() - start);
    expect(batch.length).toBe(10);
  }
  console.log("forked head_ptr median ms (10 of 252)", median(branchTimes), "p95", branchTimes[18]);
  expect(median(branchTimes)).toBeLessThan(1.5);
  for (const seq of [1, 4, 9, 10, 11]) {
    expect(await k.resolveEntitiesAsOf(sql, { ...query, branchId: parent, asOfTurnSeq: seq })).toHaveLength(11 - seq);
  }
  const results = await Promise.allSettled(["one", "two"].map(id => k.upsertEntity(sql, { ...write(1), entity: entity(id) })));
  expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1);
  expect(results.find(r => r.status === "rejected")?.reason).toMatchObject({ status: 409, code: "head_seq_conflict" });
  expect((await k.listBranches(sql, key))).toHaveLength(12);
  expect(await k.compareBranches(sql, { ...key, left: "main", right: parent })).toMatchObject({ entity: 11 });
  await k.setEntityPose(sql, { ...write(2), entityId: "p1", pose: { realityId: "r1", placeId: "hall" } });
  const frozenTimes = [];
  for (let i = 0; i < 24; i++) {
    const start = performance.now();
    const batch = await k.resolveEntitiesAsOf(sql, { ...query, branchId: "frozen" });
    if (i >= 4) frozenTimes.push(performance.now() - start);
    expect(batch.length).toBe(10);
  }
  console.log("diverged head_ptr median ms (10 of 252)", median(frozenTimes), "p95", frozenTimes[18]);
  expect(median(frozenTimes)).toBeLessThan(1.5);
  expect(await k.compareBranches(sql, { ...key, left: "main", right: parent })).toMatchObject({ entity: 10 });
  const [snap] = await sql`SELECT byte_size FROM rpe_v5.rpe_branch_snapshot`;
  expect(Number(snap.byte_size)).toBeLessThan(3_000_000);
});

test("Undo appends a reversal, preserves history and refuses downstream memories and receipts", async () => {
  await using db = await openV5TestDb();
  const { sql } = db;
  const first = await seed(sql, [entity("a")]);
  const edit = await k.upsertEntity(sql, { ...write(1), entity: { ...entity("a"), canonicalName: "After" } });
  await expect(k.undoKernelReceipt(sql, { ...write(2), receiptId: first.receiptId })).rejects.toThrow("downstream");
  const undo = await k.undoKernelReceipt(sql, { ...write(2), receiptId: edit.receiptId });
  expect((await k.getEntityHead(sql, { ...key, entityId: "a" }))?.canonicalName).toBe("a");
  expect((await k.getEntityHead(sql, { ...key, entityId: "a", asOfTurnSeq: 2 }))?.canonicalName).toBe("After");
  const [r] = await sql`SELECT superseded_by_receipt_id FROM rpe_v5.rpe_kernel_receipt WHERE receipt_id=${edit.receiptId}`;
  expect(r.superseded_by_receipt_id).toBe(undo.receiptId);
  await remember(sql, "main", undo.receiptId);
  await expect(k.undoKernelReceipt(sql, { ...write(3), receiptId: undo.receiptId })).rejects.toThrow("downstream");
});

async function remember(sql: k.Database, branch: string, receiptId: string) {
  await sql`INSERT INTO rpe_v5.rpe_cast_tier2_memory(memory_id,world_id,branch_id,actor_id,turn_seq,world_clock_ms,
    subjective_text,emotional_charge,retention,source_receipt_ids,provenance)
    VALUES(gen_random_uuid(),'sample',${branch},'a',2,1.25,'A turn',0.5,'scar',ARRAY[${receiptId}::uuid],'{}')`;
  await sql`INSERT INTO rpe_v5.rpe_chronicle_turn(world_id,branch_id,turn_seq,active_take_id,workflow_kind,
    situations,phase_b1_status,phase_b2_status,created_at) VALUES('sample',${branch},2,'t','scene','{}','settled','settled',1)`;
  await sql`INSERT INTO rpe_v5.rpe_chronicle_take(world_id,branch_id,turn_seq,take_id,swipe_mode,prng_seed,provenance,created_at)
    VALUES('sample',${branch},2,'t','initial',12,'{}',1)`;
  await sql`INSERT INTO rpe_v5.rpe_chronicle_beat(world_id,branch_id,turn_seq,take_id,beat_index,part_name,reality_id,
    world_clock_ms,prose_literal) VALUES('sample',${branch},2,'t',0,'intro','r1',1.25,'A bell rang.')`;
}

test("rehearsal keeps only selected truths and horizons, promotes a different take, and discards stale takes", async () => {
  await using db = await openV5TestDb();
  const { sql } = db;
  await seed(sql, [entity("a")]);
  for (const id of ["keep", "promote", "discard"]) {
    await k.createRehearsalFork(sql, fork(id));
    const { receiptId } = await k.upsertEntity(sql, { ...write(1, id), entity: entity("b") });
    await remember(sql, id, receiptId);
  }
  await k.promoteRehearsalToCanon(sql, { ...write(2, "promote"), expectedParentHeadSeq: 1 });
  expect((await k.getEntityHead(sql, { ...key, entityId: "b" }))?.entityId).toBe("b");
  await expect(k.promoteRehearsalToCanon(sql, { ...write(2, "discard"), expectedParentHeadSeq: 2 }))
    .rejects.toMatchObject({ code: "head_seq_conflict" });
  await k.discardRehearsal(sql, write(2, "discard"));
  const kept = await k.keepDiscoveriesAndDiscardTake(sql, { ...write(2, "keep"), expectedParentHeadSeq: 2,
    layer1Truths: [{ slug: "bell", title: "Bell", markdownTemplate: "The bell is brass.",
      activationRule: { mode: "manual", caseSensitive: false, wholeWord: true, scanDepthTurns: 1, probability: 1,
        vectorSemanticEnabled: false, persistence: { kind: "none" }, recursion: { maxDepth: 0, noCascadeOut: true,
          noCascadeIn: true, cascadeOnly: false }, promptSlot: "ACTIVE_CANON", audienceLayers: ["gm"] } }],
    layer4Horizons: [{ horizonId: "loose", kind: "thread", title: "Broken rope", payload: { due: true } }],
  });
  expect(kept.headSeq).toBe(3);
  for (const table of ["rpe_kernel_receipt", "rpe_entity_rev", "rpe_chronicle_turn", "rpe_chronicle_take",
    "rpe_chronicle_beat", "rpe_cast_tier2_memory", "rpe_kernel_head_ptr"]) {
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
  await k.createProtectedUnknown(sql, { ...write(1), lock });
  const a: k.EntityState = { ...entity("maker", "person", "hall"), aliases: [
    { alias: "Red", kind: "title", validUntilClockMs: 10, knownByScope: "public" },
    { alias: "Blue", kind: "chosen_name", validFromClockMs: 10, knownByScope: "named_seats", knownBySeatIds: ["s"] }],
    competence: { entityId: "maker", backgroundLensIds: [], domains: {
      craft: { tier: "expert", basis: "Training", source: "tier0_bio" } }, hardLimitations: [], authorityGrants: [] } };
  const q = { entity: a, claimSummary: "The maker was Blue" };
  await expect(k.fencedImproviseEntity(sql, { ...write(2), ...q })).rejects.toMatchObject({
    status: 409, code: "protected_unknown_locked", lockId: "origin" });
  expect((await k.branch(sql, key)).headSeq).toBe(2);
  await k.releaseProtectedUnknown(sql, { ...write(2), lockId: "origin" });
  await k.fencedImproviseEntity(sql, { ...write(3), ...q });
  const recur = await k.fencedImproviseEntity(sql, { ...write(4), ...q });
  expect((await k.getEntityHead(sql, { ...key, entityId: "maker" }))?.standing).toBe("established");
  expect(await k.resolveAliasAtClock(sql, { ...key, alias: "Red", clockMs: 9 })).toBe("maker");
  expect(await k.resolveAliasAtClock(sql, { ...key, alias: "Red", clockMs: 10 })).toBeUndefined();
  expect(k.resolveKnownName(a, "s", 11)).toBe("Blue");
  const envelope = await k.getCompetenceEnvelope(sql, { ...key, entityId: "maker" });
  expect(k.evaluateCompetenceAffordance(envelope, { domain: "craft", minimumTier: "expert" }).allowed).toBeTrue();
  expect(k.evaluateCompetenceAffordance(envelope, { domain: "surgery", minimumTier: "expert" }).allowed).toBeFalse();
  await k.undoKernelReceipt(sql, { ...write(5), receiptId: recur.receiptId });
  expect((await k.getEntityHead(sql, { ...key, entityId: "maker" }))?.standing).toBe("provisional");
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
  expect(Math.max(...times)).toBeLessThan(5);
});

test("one physical location follows the carrier, rolls up quantity and keeps distinct legal relationships", async () => {
  await using db = await openV5TestDb();
  const { sql } = db;
  await seed(sql, [place("study"), place("lawn"), entity("owner"), entity("trustee"),
    { ...entity("porter", "person", "study"), capacity: { massKg: 4 } },
    { ...entity("pocket", "container"), capacity: { volumeL: 3 }, physicalParent: { mode: "inside", parentEntityId: "porter" } },
    { ...entity("coin", "item", "lawn"), physical: { quantity: 2, massKg: 1, volumeL: 1, stackable: true } }]);
  await k.transferPhysicalEntity(sql, { ...write(1), entityId: "coin", physicalParent: { mode: "inside", parentEntityId: "pocket" } });
  const inspect = () => k.inspectConservation(sql, { ...key, entityId: "coin" });
  expect((await inspect()).breadcrumb.map(x => x.name)).toEqual(["pocket", "porter", "study"]);
  expect((await inspect()).rollups[2]).toMatchObject({ massKg: 2, volumeL: 2 });
  await expect(k.transferPhysicalEntity(sql, { ...write(2), entityId: "porter",
    physicalParent: { mode: "inside", parentEntityId: "pocket" } })).rejects.toThrow("cycle");
  for (const physical of [{ massKg: 3, volumeL: 1 }, { massKg: 1, volumeL: 2 }]) {
    await expect(k.upsertEntity(sql, { ...write(2), entity: { ...entity("weight", "item"),
      physical: { ...physical, stackable: false, quantity: 1 }, physicalParent: { mode: "inside", parentEntityId: "pocket" } } }))
      .rejects.toThrow("capacity");
  }
  await k.createBranch(sql, fork("kid"));
  await k.createBranch(sql, fork("original"));
  const move = (branchId: string) => k.transferPhysicalEntity(sql, { ...write(2, branchId), entityId: "porter",
    physicalParent: { mode: "at_place", pose: { realityId: "r1", placeId: "lawn" } } });
  await move("kid");
  expect((await k.getEntityHead(sql, { ...key, branchId: "kid", entityId: "coin" }))?.placeId).toBe("lawn");
  expect((await k.getEntityHead(sql, { ...key, entityId: "coin" }))?.placeId).toBe("study");
  await move("main");
  expect((await k.getEntityHead(sql, { ...key, branchId: "original", entityId: "coin" }))?.placeId).toBe("study");
  expect(await k.resolveEntitiesAsOf(sql, { ...key, branchId: "original", placeId: "study" })).toHaveLength(3);
  expect(await k.resolveEntitiesAsOf(sql, { ...key, branchId: "original", placeId: "lawn" })).toHaveLength(0);
  for (const branchId of ["main", "kid"]) {
    const ptr = await sql`SELECT * FROM rpe_v5.rpe_kernel_head_ptr WHERE branch_id=${branchId} AND place_id='lawn'`;
    expect(ptr).toHaveLength(3);
    expect(ptr.find(r => r.entity_id === "coin")).toMatchObject({ parent_entity_id: "pocket", parent_mode: "inside" });
  }
  const edge = { attributes: {}, validFromClockMs: 0, visibility: "public" as const };
  await k.upsertRelation(sql, { ...write(3), relation: { ...edge, relationId: "a", type: "owned_by",
    fromEntityId: "coin", toEntityId: "owner" } });
  await k.upsertRelation(sql, { ...write(4), relation: { ...edge, relationId: "b", type: "held_in_trust",
    fromEntityId: "coin", toEntityId: "trustee" } });
  expect((await inspect()).legalRelations.map(x => x.type)).toEqual(["owned_by", "held_in_trust"]);
  expect(await k.queryRelations(sql, { ...key, rootEntityIds: ["owner"], hops: 2 })).toHaveLength(2);
  expect((await inspect()).pose?.placeId).toBe("lawn");
});

test("nested places, a portal landing, a second arrival, same-room posture and map Undo", async () => {
  await using db = await openV5TestDb();
  const { sql } = db;
  await seed(sql, [place("hall"), place("court"), entity("a", "person", "hall"), entity("b", "person", "hall")]);
  await k.upsertPlace(sql, { ...write(1), entity: { ...place("room"), place: { level: "room", parentPlaceIds: ["hall"] } } });
  expect(await k.listPlaceSubtree(sql, { ...key, placeId: "hall" })).toHaveLength(2);
  await expect(k.upsertPlace(sql, { ...write(2), entity: { ...place("hall"),
    place: { level: "floor", parentPlaceIds: ["room"] } } })).rejects.toThrow("cycle");
  const portal = { portalId: "door", fromPlaceId: "hall", fromRealityId: "r1", toPlaceId: "room", toRealityId: "r1",
    permeability: { ...permeability(5), traversal: { state: "open" as const } }, bidirectional: true };
  await k.upsertPortal(sql, { ...write(2), portal });
  const posM = { x: 2, y: 1, z: 0 };
  const plan: k.ParcelMap = { rooms: [], scaleMeters: 1.5, fixtures: [], walls: [],
    anchorZones: [{ name: "east", posM, portalId: "door" }] };
  await k.savePlaceFloorPlan(sql, { ...write(3), placeId: "room", plan });
  const edit = await k.savePlaceFloorPlan(sql, { ...write(4), placeId: "room", plan: { ...plan, scaleMeters: 3 } });
  await k.undoKernelReceipt(sql, { ...write(5), receiptId: edit.receiptId });
  expect(await k.getPlaceFloorPlan(sql, { ...key, placeId: "room" })).toEqual(plan);
  const pose = { placeId: "room", realityId: "r1" };
  await k.setEntityPose(sql, { ...write(6), entityId: "a", pose, portalId: "door" });
  await k.setEntityPose(sql, { ...write(7), entityId: "b", pose, portalId: "door" });
  await k.setEntityPose(sql, { ...write(8), entityId: "a", pose: { ...pose, posture: "ear_to_door" } });
  expect((await k.inspectConservation(sql, { ...key, entityId: "a" })).pose).toMatchObject({ posM, anchorZone: "east" });
  expect((await k.inspectConservation(sql, { ...key, entityId: "b" })).pose?.posM?.x).toBe(3.5);
  await k.deletePortal(sql, { ...write(9), portalId: "door" });
  await k.setEntityPose(sql, { ...write(10), entityId: "a", pose: { ...pose, placeId: "court" } });
  expect((await k.inspectConservation(sql, { ...key, entityId: "a" })).pose?.anchorZone).toBe("entrance");
});

test("unvisited reality is invisible, clocks dilate independently and transit retains visits", async () => {
  await using db = await openV5TestDb();
  const { sql } = db;
  await seed(sql, [place("pier"), entity("visitor", "person", "pier"), entity("other", "person", "pier")]);
  await k.createReality(sql, { ...write(1), reality: { realityId: "r2", label: "Dream", sourceKind: "blank_pocket",
    sourceWorldId: "sample", clockEpochMs: 0, clockRateRatio: 12, activeScene: false } });
  await k.upsertEntity(sql, { ...write(2, "main", "r2"), entity: place("shore") });
  const viewer = { ...key, viewerSeatId: "character:visitor" };
  expect(await k.canSeatObserveReality(sql, { ...viewer, realityId: "r2" })).toBeFalse();
  expect((await k.listRealitiesForSeat(sql, viewer)).map(h => h.realityId)).toEqual(["r1"]);
  await k.advanceRealityClock(sql, { ...write(3), elapsedMs: 1.25 });
  await k.advanceRealityClock(sql, { ...write(4, "main", "r2"), elapsedMs: 1.25 });
  await k.createCrossRealityPortal(sql, { ...write(5), portal: { portalId: "gate", kind: "dream",
    fromRealityId: "r1", fromPlaceId: "pier", toRealityId: "r2", toPlaceId: "shore", bidirectional: true,
    permeability: { ...permeability(0), traversal: { state: "open" } } } });
  await k.transitCrossReality(sql, { ...write(6), portalId: "gate", entityId: "visitor" });
  expect((await k.listRealitiesForSeat(sql, viewer)).map(h => h.clockEpochMs)).toEqual([1.25, 15]);
  expect(await k.listRealitiesForSeat(sql, { ...viewer, viewerSeatId: "character:other" })).toHaveLength(1);
  expect((await k.getEntityHead(sql, { ...key, entityId: "visitor" }))?.presence).toBe("away");
  await k.transitCrossReality(sql, { ...write(7, "main", "r2"), portalId: "gate", entityId: "visitor" });
  expect(await k.canSeatObserveReality(sql, { ...viewer, realityId: "r2" })).toBeTrue();
  expect((await k.getEntityHead(sql, { ...key, entityId: "visitor" }))?.placeId).toBe("pier");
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
    const asset = await k.storeMediaAsset(sql, arg);
    expect(asset).toMatchObject({ width: 1, height: 1, mediaSha256: new Bun.CryptoHasher("sha256").update(bytes).digest("hex") });
    expect(asset.thumbSha256).toBeTruthy();
    expect(await k.storeMediaAsset(sql, arg)).toEqual(asset);
    expect(await sql`SELECT media_sha256 FROM rpe_v5.rpe_media_asset`).toHaveLength(1);
    const read = { ...key, dataDir, mediaSha256: asset.mediaSha256, viewerSeatId: "a", veilState: "down" as const };
    expect(await k.readMediaAssetBytes(sql, read)).toBeUndefined();
    const binding = await k.bindMediaAsset(sql, { ...write(1), binding: { targetId: "a", targetKind: "entity_portrait",
      mediaSha256: asset.mediaSha256, membraneVisibility: { allowSeatIds: ["a"] } } });
    expect(await k.listMediaBindingsForSeat(sql, { ...read, viewerSeatId: "b" })).toHaveLength(0);
    expect(await k.listMediaBindingsForSeat(sql, { ...key, veilState: "open" })).toHaveLength(1);
    expect(await k.readMediaAssetBytes(sql, { ...read, viewerSeatId: "b", thumbnail: true })).toBeUndefined();
    const image = await k.readMediaAssetBytes(sql, read);
    expect(image?.bytes).toEqual(bytes);
    expect(image?.cacheControl).toBe("private, max-age=31536000, immutable");
    expect((await k.readMediaAssetBytes(sql, { ...read, thumbnail: true }))?.bytes.byteLength).toBeGreaterThan(0);
    await k.createBranch(sql, fork("illustrated"));
    await k.undoKernelReceipt(sql, { ...write(2), receiptId: binding.receiptId });
    expect(await k.readMediaAssetBytes(sql, read)).toBeUndefined();
    expect((await k.readMediaAssetBytes(sql, { ...read, branchId: "illustrated" }))?.bytes).toEqual(bytes);
    // A synthetic four-by-two 24-bit bitmap must be fitted and converted.
    const bmp = Buffer.alloc(54 + 24);
    bmp.write("BM");
    for (const [offset, value] of [[2, bmp.length], [10, 54], [14, 40], [18, 4], [22, 2], [34, 24]]) {
      bmp.writeUInt32LE(value, offset);
    }
    bmp.writeUInt16LE(1, 26);
    bmp.writeUInt16LE(24, 28);
    const fitted = await k.storeMediaAsset(sql, { ...arg, bytes: new Uint8Array(bmp), mimeType: "image/bmp",
      limits: { maxWidth: 2, maxHeight: 2, maxBytes: 4096 }, thumbnailSize: 1 });
    expect(fitted).toMatchObject({ width: 2, height: 1, mimeType: "image/png" });
    expect(fitted.mediaSha256).not.toBe(fitted.thumbSha256);
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("a 5,001st receipt checkpoints in place and older cuts survive another checkpoint", async () => {
  await using db = await openV5TestDb();
  const { sql } = db;
  await seed(sql, [entity("historian")]);
  await sql.begin(async tx => {
    await tx`INSERT INTO rpe_v5.rpe_kernel_receipt(receipt_id,world_id,branch_id,reality_id,turn_seq,take_id,
      world_clock_ms,actor_seat,op_kind,before_slice,after_slice,worded_summary,sovereignty_snapshot,created_at)
      SELECT gen_random_uuid(),'sample','main','r1',i,'t',0,'gm','observation','{}',jsonb_build_object('observation',i),
        'Observation',jsonb_build_object('master',0.5),i FROM generate_series(2,5000) i`;
    await tx`UPDATE rpe_v5.rpe_branch SET head_seq=5000 WHERE world_id='sample' AND branch_id='main'`;
  });
  const a = entity("historian");
  await k.upsertEntity(sql, { ...write(5000), entity: { ...a, canonicalName: "Archivist" } });
  expect((await k.branch(sql, key)).baseSnapshotId).toBeTruthy();
  await k.upsertEntity(sql, { ...write(5001), entity: { ...a, canonicalName: "Curator" } });
  await using supervisor = new KernelSupervisor();
  const snapshot = await supervisor.dispatch(k.branchBaseSnapshot, { ...key, connectionUrl: db.connectionUrl });
  expect(snapshot.atTurnSeq).toBe(5002);
  expect(supervisor.resources()["worker-terminal"]?.completed).toBe(1);
  expect((await k.branch(sql, key)).baseSnapshotId).toBe(snapshot.snapshotId);
  const earlier = await k.createBranch(sql, { ...fork("earlier"), forkTurnSeq: 5001 });
  expect((await k.getEntityHead(sql, { ...earlier, entityId: "historian" }))?.canonicalName).toBe("Archivist");
  for (const [asOfTurnSeq, name] of [[5000, "historian"], [5001, "Archivist"], [5002, "Curator"]] as const) {
    expect((await k.getEntityHead(sql, { ...key, entityId: "historian", asOfTurnSeq }))?.canonicalName).toBe(name);
  }
});

test("older forks stay frozen through parent moves, child tombstones, rename and active clock changes", async () => {
  await using db = await openV5TestDb();
  const { sql } = db;
  const worker = entity("worker", "person", "shop");
  await seed(sql, [place("shop"), place("yard"), worker, entity("assistant", "person", "shop")]);
  const forked = await k.createBranch(sql, fork("branch"));
  await k.setEntityPose(sql, { ...write(1), entityId: "worker", pose: { realityId: "r1", placeId: "yard" } });
  await k.advanceRealityClock(sql, { ...write(2), elapsedMs: 42 });
  expect((await k.listRealitiesForSeat(sql, { ...forked, viewerSeatId: "character:worker" }))[0].clockEpochMs).toBe(0);
  expect(await k.resolveEntitiesAsOf(sql, { ...forked, placeId: "yard" })).toHaveLength(0);
  const rename = { ...worker, canonicalName: "Rider" };
  await k.upsertEntity(sql, { ...write(1, "branch"), entity: rename });
  await k.triageProvisionalEntity(sql, { ...write(2, "branch"), action: "retract", entityId: "assistant" });
  expect(await k.resolveEntitiesAsOf(sql, { ...forked, placeId: "shop" })).toHaveLength(1);
  expect(await k.resolveEntitiesAsOf(sql, { ...forked, q: "worker" })).toHaveLength(0);
  expect(await k.resolveEntitiesAsOf(sql, { ...forked, placeId: "shop", asOfTurnSeq: 1 })).toHaveLength(2);
  expect(await k.resolveEntitiesAsOf(sql, { ...key, placeId: "shop" })).toHaveLength(1);
  await expect(k.createWorld(sql, { ...key, worldId: "other", title: "Elsewhere", rphSessionId: "other" }))
    .rejects.toThrow("already in use");
});

test("mobile frames keep interior poses, reject self-containment and preserve passengers across a move", async () => {
  await using db = await openV5TestDb();
  const { sql } = db;
  await seed(sql, [place("dock"), place("bay"), entity("ship", "vehicle", "dock")]);
  await k.upsertPlace(sql, { ...write(1), entity: { ...place("cabin"),
    place: { level: "room", parentPlaceIds: [], mobileFrameEntityId: "ship" } } });
  const pose = { realityId: "r1", placeId: "cabin", posM: { x: 1, y: 1, z: 0 },
    anchorZone: "bench", footprintM: { w: 0.5, d: 0.5 } };
  await k.upsertEntity(sql, { ...write(2), entity: { ...entity("passenger"), physicalParent: { mode: "at_place", pose } } });
  await expect(k.fencedImproviseEntity(sql, { ...write(3), claimSummary: "A visitor arrives",
    entity: { ...entity("visitor"), physicalParent: { mode: "at_place", pose } } })).rejects.toThrow("footprint");
  await expect(k.setEntityPose(sql, { ...write(3), entityId: "ship",
    pose: { ...pose, posM: { x: 5, y: 5, z: 0 } } })).rejects.toThrow("cycle");
  await k.setEntityPose(sql, { ...write(3), entityId: "ship", pose: { realityId: "r1", placeId: "bay" } });
  expect((await k.listPlaceSubtree(sql, { ...key, placeId: "bay" })).map(p => p.entityId)).toEqual(["bay", "cabin"]);
  expect(await k.listPlaceSubtree(sql, { ...key, placeId: "dock" })).toHaveLength(1);
  expect((await k.inspectConservation(sql, { ...key, entityId: "passenger" })).pose).toEqual(pose);
});

test("dependent receipts protect prior edits, merge redirects social links and all surviving aliases", async () => {
  await using db = await openV5TestDb();
  const { sql } = db;
  await seed(sql, [entity("alias"), entity("artist"), entity("patron")]);
  const first = await k.upsertEntity(sql, { ...write(1), entity: entity("stranger") });
  await k.upsertEntity(sql, { ...write(2), entity: entity("visitor"), sourceReceiptIds: [first.receiptId] });
  await expect(k.undoKernelReceipt(sql, { ...write(3), receiptId: first.receiptId })).rejects.toThrow("downstream");
  await k.upsertRelation(sql, { ...write(3), relation: { relationId: "grant", fromEntityId: "alias", toEntityId: "patron",
    type: "granted_use", visibility: "restricted", attributes: {}, validFromClockMs: 0 } });
  await k.triageProvisionalEntity(sql, { ...write(4), entityId: "alias", action: "merge", mergeIntoEntityId: "artist" });
  expect((await k.queryRelations(sql, { ...key, rootEntityIds: ["artist"], hops: 100 }))[0].toEntityId).toBe("patron");
  expect(await k.resolveAliasAtClock(sql, { ...key, alias: "alias", clockMs: 0 })).toBe("artist");
  await k.triageProvisionalEntity(sql, { ...write(5), entityId: "artist", action: "establish" });
  await k.triageProvisionalEntity(sql, { ...write(6), entityId: "artist", action: "canon" });
  expect((await k.getEntityHead(sql, { ...key, entityId: "artist" }))?.standing).toBe("canon");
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
