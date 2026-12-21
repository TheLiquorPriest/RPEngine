// Stage G2 black-box proof: schemaVersion 51 Dual-Clock CoW, 73-table lifecycle registry,
// Tier-0 Collective + holds_office_in, >=38 dB acoustics, and lazy presumed_still_there inventory.
import { expect, test } from "bun:test";
import { openV5TestDb } from "../helpers/pg-v5";
import { KernelSupervisor } from "../../src/supervisor";
import * as cow from "../../src/kernel/cow";
import * as entities from "../../src/kernel/entities";
import * as conservation from "../../src/kernel/conservation";
import * as spatial from "../../src/kernel/spatial";
import {
  RPE_SCHEMA_VERSION,
  RPE_TABLE_LIFECYCLE_REGISTRY,
  SUPERSEDED_V50_TABLES,
  dropSupersededV50Tables,
  verifyTableLifecycleRegistry,
} from "../../src/kernel/ddl/registry";
import type { EntityState } from "../../src/kernel/cow/read";

const key = { worldId: "esmeralda", branchId: "main" };
const write = (expectedHeadSeq: number, branchId = "main") => ({
  ...key,
  branchId,
  expectedHeadSeq,
  actorSeat: "gm",
});
const entity = (entityId: string, kind: EntityState["kind"] = "person", placeId?: string): EntityState => ({
  entityId,
  kind,
  canonicalName: entityId,
  aliases: [],
  standing: "established",
  aliveOrIntact: true,
  createdAtTurnSeq: 0,
  pronouns: { subj: "they", obj: "them", poss: "their", refl: "themself" },
  ...(placeId && { physicalParent: { mode: "at_place" as const, pose: { realityId: "r1", placeId } } }),
});

test("v51 lifecycle registry covers 100% of rpe_v5 tables and drops all 9 superseded v50 tables cleanly", async () => {
  await using db = await openV5TestDb();
  const { sql } = db;
  expect(RPE_SCHEMA_VERSION).toBe(51);
  expect(RPE_TABLE_LIFECYCLE_REGISTRY.length).toBeGreaterThanOrEqual(60);
  expect(SUPERSEDED_V50_TABLES).toHaveLength(9);

  // Every live table in rpe_v5 must be registered in RPE_TABLE_LIFECYCLE_REGISTRY.
  await verifyTableLifecycleRegistry(sql);

  // Simulate pre-upgrade superseded v50 tables and prove dropSupersededV50Tables removes all 9 cleanly.
  for (const name of SUPERSEDED_V50_TABLES) {
    await sql.unsafe(`CREATE TABLE IF NOT EXISTS rpe_v5.${name} (id text primary key)`);
  }
  await sql.begin(async tx => {
    await dropSupersededV50Tables(tx);
  });
  const remaining = await sql`SELECT tablename FROM pg_catalog.pg_tables
    WHERE schemaname='rpe_v5' AND tablename = ANY(${[...SUPERSEDED_V50_TABLES]}::text[])`;
  expect(remaining).toHaveLength(0);
  await verifyTableLifecycleRegistry(sql);
});

test("Dual-Clock CoW advances state_seq on world mutations while literary_turn_seq stays at settled chronicle turns", async () => {
  await using db = await openV5TestDb();
  const { sql } = db;
  await cow.createWorld(sql, { ...key, title: "Dual Clock", rphSessionId: "dc-1" });
  const m1 = await cow.commitKernelMutation(sql, {
    ...write(0),
    opKind: "opening",
    entities: [entity("plaza", "place"), entity("mara", "person", "plaza")],
  });
  expect(m1.stateSeq).toBe(1);
  expect(m1.literaryTurnSeq).toBeNull();

  const m2 = await entities.upsertEntity(sql, {
    ...write(1),
    entity: { ...entity("mara", "person", "plaza"), canonicalName: "Mara Vance" },
  });
  expect(m2.stateSeq).toBe(2);
  expect(m2.literaryTurnSeq).toBeNull();

  const b = await cow.branch(sql, key);
  expect(b.headSeq).toBe(2);
  expect(b.headTurnSeq).toBe(0);

  // Historical read pinned to stateSeq 1 sees the prior name before stateSeq 2 edit.
  const at1 = await entities.getEntityHead(sql, { ...key, entityId: "mara", asOfStateSeq: 1 });
  const at2 = await entities.getEntityHead(sql, { ...key, entityId: "mara", asOfStateSeq: 2 });
  expect(at1?.canonicalName).toBe("mara");
  expect(at2?.canonicalName).toBe("Mara Vance");
});

test("Tier-0 Collective and holds_office_in authority grants work with zero blueprints mounted and enforce portal access", async () => {
  await using db = await openV5TestDb();
  const { sql } = db;
  await cow.createWorld(sql, { ...key, title: "Guild", rphSessionId: "guild-1" });
  const guild: EntityState = {
    ...entity("guild", "collective"),
    collectiveMeta: { collectiveKind: "organization" },
  };
  await cow.commitKernelMutation(sql, {
    ...write(0),
    opKind: "seed",
    entities: [
      entity("lobby", "place"),
      entity("vault", "place"),
      guild,
      entity("mara", "person", "lobby"),
      entity("fenn", "person", "lobby"),
    ],
  });
  await entities.upsertRelation(sql, {
    ...write(1),
    relation: {
      relationId: "office-treasurer",
      fromEntityId: "mara",
      toEntityId: "guild",
      type: "holds_office_in",
      visibility: "public",
      validFromClockMs: 0,
      attributes: {
        officeTitle: "Treasurer",
        authorityGrants: [
          { kind: "disburse_up_to", capMinorUnits: 50_000, currency: "USD" },
          { kind: "enter_restricted_place", scopeEntityIds: ["vault"] },
        ],
      },
    },
  });

  const cut = await cow.readCut(sql, key);
  const maraGrants = await entities.listAuthorityGrantsForActor(sql, cut, "mara");
  expect(maraGrants.length).toBe(2);
  expect(await entities.hasCollectiveAuthority(sql, cut, "mara", "enter_restricted_place", "vault")).toBe(true);
  expect(await entities.hasCollectiveAuthority(sql, cut, "mara", "enter_restricted_place", "other-room")).toBe(false);
  expect(await entities.hasCollectiveAuthority(sql, cut, "fenn", "disburse_up_to")).toBe(false);

  // Portal gated by requiredAuthorityGrant admits Mara and denies Fenn.
  await spatial.upsertPortal(sql, {
    ...write(2),
    portal: {
      portalId: "vault-door",
      fromRealityId: "r1",
      fromPlaceId: "lobby",
      toRealityId: "r1",
      toPlaceId: "vault",
      bidirectional: true,
      permeability: {
        traversal: { state: "open", requiredAuthorityGrant: "enter_restricted_place" },
        visual: { state: "opaque" },
        acoustic: { attenuationDb: 45 },
      },
    },
  });
  const maraMove = await spatial.setEntityPose(sql, {
    ...write(3),
    entityId: "mara",
    portalId: "vault-door",
    pose: { realityId: "r1", placeId: "vault" },
  });
  expect(maraMove.stateSeq).toBe(4);
  await expect(
    spatial.setEntityPose(sql, {
      ...write(4),
      entityId: "fenn",
      portalId: "vault-door",
      pose: { realityId: "r1", placeId: "vault" },
    }),
  ).rejects.toThrow();

  // >= 38 dB global acoustic law across closed heavy wall (45 dB): normal speech (60 dB) - 45 dB = 15 dB -> inaudible.
  await using supervisor = new KernelSupervisor();
  const acoustic = supervisor.runSync(spatial.solveSensoryEnvelope, {
    source: { realityId: "r1", placeId: "lobby" },
    listener: { realityId: "r1", placeId: "vault" },
    voice: "normal_speech",
    portals: [{ traversal: { state: "closed" }, visual: { state: "opaque" }, acoustic: { attenuationDb: 45 } }],
  });
  expect(acoustic.clarity).toBe("inaudible");
});

test("Q6=A lazy presumed_still_there inventory hides unseen theft from veil_down and emits surprise_missing on discovery", async () => {
  await using db = await openV5TestDb();
  const { sql } = db;
  await cow.createWorld(sql, { ...key, title: "Pocket", rphSessionId: "pocket-1" });
  await cow.commitKernelMutation(sql, {
    ...write(0),
    opKind: "seed",
    entities: [
      entity("study", "place"),
      entity("alley", "place"),
      entity("mara", "person", "study"),
      entity("thief", "person", "alley"),
      { ...entity("satchel", "container"), physicalParent: { mode: "inside", parentEntityId: "mara", slot: "stowed" } },
      { ...entity("locket", "item"), physical: { massKg: 0.2, volumeL: 0.1, quantity: 1, stackable: false },
        physicalParent: { mode: "inside", parentEntityId: "satchel", slot: "stowed" } },
    ],
  });

  // Unseen theft: witnessActorIds excludes Mara.
  await conservation.transferPhysicalEntity(sql, {
    ...write(1),
    entityId: "locket",
    physicalParent: { mode: "inside", parentEntityId: "thief", slot: "stolen" },
    witnessActorIds: ["thief"],
  });

  // Under veil_down for Mara, Mara still perceives the locket inside her satchel!
  const perceived = await conservation.inspectBelongings(sql, {
    ...key,
    entityId: "satchel",
    viewerLens: "veil_down",
    viewerActorId: "mara",
  });
  expect(perceived.items.map((i: { entityId: string }) => i.entityId)).toEqual(["locket"]);
  expect(perceived.items[0].perceivedDiscrepancy).toBeUndefined();

  // Under veil_open for Showrunner, objective contents are empty and thief holds it.
  const objective = await conservation.inspectBelongings(sql, {
    ...key,
    entityId: "satchel",
    viewerLens: "veil_open",
  });
  expect(objective.items).toHaveLength(0);

  // Mara checks her satchel and discovers the locket is missing -> surprise_missing receipt enqueued.
  const discovery = await conservation.discoverMissingItem(sql, {
    ...write(2),
    actorId: "mara",
    itemId: "locket",
  });
  expect(discovery.stateSeq).toBe(3);
  const afterDiscovery = await conservation.inspectBelongings(sql, {
    ...key,
    entityId: "satchel",
    viewerLens: "veil_down",
    viewerActorId: "mara",
  });
  expect(afterDiscovery.items).toHaveLength(0);
  const inbox = await sql`SELECT perceived_text FROM rpe_v5.rpe_cast_sensory_inbox
    WHERE world_id=${key.worldId} AND branch_id=${key.branchId} AND actor_id='mara'`;
  expect(inbox.length).toBeGreaterThanOrEqual(1);
});
