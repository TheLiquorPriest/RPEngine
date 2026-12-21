// Stage G2 black-box proof: rpe_cast_seat_config, 6-mode episodes + provenance headers,
// multi-facet beliefs + 0-byte divergence_note membrane, $0 4-bucket strike triage,
// and Two-Tier ProtectedUnknownLock (never literal-substring-blocking subject).
import { expect, test } from "bun:test";
import { openV5TestDb } from "../helpers/pg-v5";
import * as cow from "../../src/kernel/cow";
import * as entities from "../../src/kernel/entities";
import * as locks from "../../src/kernel/entities/locks";
import * as desk from "../../src/minds/desk";
import {
  getSeatConfig,
  upsertSeatConfig,
  recordCastEpisode,
  listCastEpisodes,
  formatEpisodeForPrompt,
  upsertCastBelief,
  listCastBeliefs,
  editActorBelief,
  previewEpisodeStrike,
  strikeEpisode,
} from "../../src/minds/tiers";
import type { EntityState } from "../../src/kernel/cow/read";

const key = { worldId: "epistemic", branchId: "main" };
const showrunner = {
  callerPrincipal: {
    authenticated: true,
    principalKind: "owner" as const,
    allowedPostures: ["owner"],
    veilPolicy: "open" as const,
  },
  veilState: "open" as const,
  callerRole: "Author" as const,
  explicitShowrunnerEdit: true,
};
const castViewer = (actorId: string) => ({
  callerPrincipal: {
    authenticated: true,
    principalKind: "seat_player" as const,
    worldId: key.worldId,
    branchId: key.branchId,
    seatId: `character:${actorId}`,
    allowedPostures: ["table_player"],
    veilPolicy: "down" as const,
  },
  veilState: "down" as const,
  callerSeatId: actorId,
});

const person = (entityId: string, placeId = "hall"): EntityState => ({
  entityId,
  kind: "person",
  canonicalName: entityId,
  aliases: [],
  standing: "established",
  aliveOrIntact: true,
  createdAtTurnSeq: 0,
  pronouns: { subj: "they", obj: "them", poss: "their", refl: "themself" },
  physicalParent: { mode: "at_place", pose: { realityId: "r1", placeId } },
});

test("seat config stores OKLCH color, persona, slots <= 12, geological self <= 1200 tokens, and merges live Tier-0 grants", async () => {
  await using db = await openV5TestDb();
  const { sql } = db;
  await cow.createWorld(sql, { ...key, title: "Manor", rphSessionId: "manor-1" });
  await cow.commitKernelMutation(sql, {
    ...key,
    expectedHeadSeq: 0,
    actorSeat: "gm",
    opKind: "seed",
    entities: [
      { ...person("hall"), kind: "place", physicalParent: undefined },
      { ...person("council"), kind: "collective", physicalParent: undefined, collectiveMeta: { collectiveKind: "government" } },
      person("mara"),
    ],
  });
  await entities.upsertRelation(sql, {
    ...key,
    expectedHeadSeq: 1,
    actorSeat: "gm",
    relation: {
      relationId: "council-seat",
      fromEntityId: "mara",
      toEntityId: "council",
      type: "holds_office_in",
      visibility: "public",
      validFromClockMs: 0,
      attributes: { officeTitle: "Magistrate", authorityGrants: [{ kind: "vote" }] },
    },
  });

  await upsertSeatConfig(sql, {
    ...key,
    actorId: "mara",
    ...showrunner,
    seatTier: "principal",
    understudyMode: "mind",
    speakerColorOklch: "oklch(0.68 0.14 230)",
    playerPersona: {
      observableIdentity: "Quiet archivist",
      privateBackstory: "Former smuggler",
      outlets: [{ name: "letters", audience: "public", content: "Unsigned correspondence" }],
    },
    geologicalSelf: {
      voiceFingerprint: "Dry, clipped, careful",
      coreConvictions: ["Never owe a magistrate"],
      scarsAndTraumas: ["Fire at the old dock"],
      instinctiveReflexes: ["Check exits first"],
      originLensIds: ["dockside"],
      standingGraph: {},
    },
  });

  const seat = await getSeatConfig(sql, { ...key, actorId: "mara", ...showrunner });
  expect(seat?.speakerColorOklch).toBe("oklch(0.68 0.14 230)");
  expect(seat?.understudyMode).toBe("mind");
  expect(seat?.playerPersona?.observableIdentity).toBe("Quiet archivist");
  expect(seat?.competenceEnvelope.authorityGrants).toContainEqual(expect.objectContaining({ kind: "vote" }));

  // Exceeding 1200 token budget for geologicalSelf must fail closed.
  await expect(
    upsertSeatConfig(sql, {
      ...key,
      actorId: "mara",
      ...showrunner,
      geologicalSelf: {
        voiceFingerprint: "x".repeat(5200),
        coreConvictions: [],
        scarsAndTraumas: [],
        instinctiveReflexes: [],
        originLensIds: [],
        standingGraph: {},
      },
    }),
  ).rejects.toThrow("1200");
});

test("6-mode episodes format exact provenance headers, multi-facet beliefs coexist, and divergence_note stays 0 bytes for Cast", async () => {
  await using db = await openV5TestDb();
  const { sql } = db;
  await cow.createWorld(sql, { ...key, title: "Harbor", rphSessionId: "harbor-1" });
  await cow.commitKernelMutation(sql, {
    ...key,
    expectedHeadSeq: 0,
    actorSeat: "gm",
    opKind: "seed",
    entities: [{ ...person("dock"), kind: "place", physicalParent: undefined }, person("mara", "dock"), person("fenn", "dock")],
  });

  expect(formatEpisodeForPrompt({ mode: "witnessed", summaryMd: "Saw the lantern go dark.", literaryTurnSeq: 4 }))
    .toBe("[WITNESSED · Turn #4] Saw the lantern go dark.");
  expect(formatEpisodeForPrompt({ mode: "overheard", summaryMd: "Heard footsteps above.", literaryTurnSeq: 5 }))
    .toBe("[OVERHEARD MUFFLED · Turn #5] Heard footsteps above.");
  expect(formatEpisodeForPrompt({ mode: "told_by", summaryMd: "The bridge is washed out.", literaryTurnSeq: 6, sourceActorId: "fenn", sourceActorName: "Fenn" }))
    .toBe("[TOLD BY Fenn · Turn #6] The bridge is washed out.");
  expect(formatEpisodeForPrompt({ mode: "rumor", summaryMd: "Salt tax is doubling.", rumorHops: 3 }))
    .toBe("[RUMOR · 3 HOPS] Salt tax is doubling.");
  expect(formatEpisodeForPrompt({ mode: "dreamed", summaryMd: "A drowned bell rang." }))
    .toBe("[DREAMED — NOT WITNESSED] A drowned bell rang.");
  expect(formatEpisodeForPrompt({ mode: "ingested", summaryMd: "Trained in glassblowing." }))
    .toBe("[RECALLED MEMORY] Trained in glassblowing.");

  // Multi-facet beliefs on the SAME subject coexist across claim_facet values.
  await editActorBelief(sql, {
    ...key,
    actorId: "mara",
    ...showrunner,
    subjectKind: "person",
    subjectId: "fenn",
    claimFacet: "loyalty",
    stance: "deceived",
    claimMd: "Fenn is loyal to the harbor master.",
    confidenceBps: 9000,
    divergenceNote: "SECRET: Fenn secretly works for the smugglers.",
  });
  await editActorBelief(sql, {
    ...key,
    actorId: "mara",
    ...showrunner,
    subjectKind: "person",
    subjectId: "fenn",
    claimFacet: "location",
    stance: "certain",
    claimMd: "Fenn lives above the rope walk.",
    confidenceBps: 8500,
  });

  // Showrunner (veil open) sees BOTH facets + divergenceNote.
  const openList = await listCastBeliefs(sql, { ...key, actorId: "mara", ...showrunner, subjectKind: "person", subjectId: "fenn" });
  expect(openList.items).toHaveLength(2);
  const loyaltyOpen = openList.items.find(b => b.claimFacet === "loyalty")!;
  expect(loyaltyOpen.stance).toBe("deceived");
  expect(loyaltyOpen.divergenceNote).toContain("smugglers");

  // Cast player (veil down) sees BOTH facets, NEVER receives divergenceNote, and never sees "deceived" meta-label!
  const castList = await listCastBeliefs(sql, { ...key, actorId: "mara", ...castViewer("mara"), subjectKind: "person", subjectId: "fenn" });
  expect(castList.items).toHaveLength(2);
  const loyaltyCast = castList.items.find(b => b.claimFacet === "loyalty")!;
  expect(loyaltyCast.divergenceNote).toBeUndefined();
  expect(loyaltyCast.stance).toBe("certain");
  expect(JSON.stringify(castList)).not.toContain("smugglers");

  // Contradiction triage: conflicting unverified hearsay against confidence >= 0.7 marks belief disputed ("doubts") while preserving challenger claimMd.
  const contested = await upsertCastBelief(sql, {
    ...key,
    actorId: "mara",
    ...castViewer("mara"),
    subjectKind: "person",
    subjectId: "fenn",
    claimFacet: "location",
    epistemicMode: "hearsay",
    claimMd: "Fenn actually sleeps on the anchored barge.",
    confidenceBps: 8000,
  });
  expect(contested.disputed).toBe(true);
  expect(contested.stance).toBe("doubts");
});

test("$0 4-Bucket Deterministic Causal Impact Triage classifies and strikes all 4 buckets cleanly", async () => {
  await using db = await openV5TestDb();
  const { sql } = db;
  await cow.createWorld(sql, { ...key, title: "Triage", rphSessionId: "triage-1" });
  await cow.commitKernelMutation(sql, {
    ...key,
    expectedHeadSeq: 0,
    actorSeat: "gm",
    opKind: "seed",
    entities: [{ ...person("yard"), kind: "place", physicalParent: undefined }, person("mara", "yard"), person("fenn", "yard")],
  });

  // Episode 1 (the one we will strike) and Episode 2 (independent corroboration).
  const ep1 = await recordCastEpisode(sql, {
    ...key,
    actorId: "mara",
    ...showrunner,
    mode: "witnessed",
    summaryMd: "Saw the ledger burned in the furnace.",
    literaryTurnSeq: 1,
    claims: [
      { subjectKind: "item", subjectId: "ledger", claimFacet: "state", claimMd: "The ledger was burned.", confidenceBps: 9500 },
      { subjectKind: "person", subjectId: "fenn", claimFacet: "guilt", claimMd: "Fenn hides the accounts.", confidenceBps: 9000 },
    ],
  });
  const ep2 = await recordCastEpisode(sql, {
    ...key,
    actorId: "mara",
    ...showrunner,
    mode: "witnessed",
    summaryMd: "Found charred pages in Fenn's coat.",
    literaryTurnSeq: 2,
    claims: [
      { subjectKind: "person", subjectId: "fenn", claimFacet: "guilt", claimMd: "Fenn hides the accounts.", confidenceBps: 9000 },
    ],
  });

  // Bucket 3: Scar + Private Desk note citing ep1.episodeId.
  await upsertSeatConfig(sql, {
    ...key,
    actorId: "mara",
    ...showrunner,
    geologicalSelf: {
      voiceFingerprint: "Sharp",
      coreConvictions: [],
      scarsAndTraumas: [`Watched evidence vanish (${ep1.episodeId})`],
      instinctiveReflexes: [],
      originLensIds: [],
      standingGraph: {},
    },
  });
  await desk.writePrivateDeskDoc(sql, {
    ...key,
    actorId: "mara",
    ...showrunner,
    turnSeq: 2,
    docPath: "notes/furnace.md",
    contentMd: `Ref: ${ep1.episodeId} — ledger smoke.`,
  });

  // Bucket 4: Peer hearsay episode on Fenn referencing ep1.episodeId.
  const peerEp = await recordCastEpisode(sql, {
    ...key,
    actorId: "fenn",
    ...showrunner,
    mode: "told_by",
    sourceActorId: "mara",
    sourceEpisodeId: ep1.episodeId,
    summaryMd: "Mara told me the ledger burned.",
    literaryTurnSeq: 2,
  });

  const preview = await previewEpisodeStrike(sql, { ...key, actorId: "mara", ...showrunner, episodeId: ep1.episodeId });
  expect(preview.solelySupportedBeliefs.map(b => b.claimFacet)).toEqual(["state"]);
  expect(preview.multiSourceBeliefs.map(b => b.claimFacet)).toEqual(["guilt"]);
  expect(preview.multiSourceBeliefs[0].activeOtherEpisodeIds).toEqual([ep2.episodeId]);
  expect(preview.scarsAndDeskNotes.map(n => n.kind).sort()).toEqual(["desk", "scar"]);
  expect(preview.peerHearsayEchoes.map(e => e.episodeId)).toEqual([peerEp.episodeId]);

  const multiBeliefId = preview.multiSourceBeliefs[0].beliefRevId;
  const result = await strikeEpisode(sql, {
    ...key,
    actorId: "mara",
    ...showrunner,
    episodeId: ep1.episodeId,
    beliefChoices: { [multiBeliefId]: "downgrade_confidence" },
    cascadeEpisodeIds: [peerEp.episodeId],
    removeNoteIds: preview.scarsAndDeskNotes.map(n => n.id),
  });
  expect(result.struckEpisodeIds).toEqual([ep1.episodeId, peerEp.episodeId]);

  // Bucket 1 cleared, Bucket 2 downgraded (not deleted), Bucket 3 removed, Bucket 4 struck.
  const beliefsAfter = await listCastBeliefs(sql, { ...key, actorId: "mara", ...showrunner });
  expect(beliefsAfter.items.find(b => b.claimFacet === "state")).toBeUndefined();
  const guilt = beliefsAfter.items.find(b => b.claimFacet === "guilt")!;
  expect(guilt.confidenceBps).toBeLessThan(9000);
  const fennEps = await listCastEpisodes(sql, { ...key, actorId: "fenn", ...showrunner });
  expect(fennEps.items).toHaveLength(0);
  const seatAfter = await getSeatConfig(sql, { ...key, actorId: "mara", ...showrunner });
  expect(seatAfter?.geologicalSelf.scarsAndTraumas).toHaveLength(0);
});

test("Two-Tier ProtectedUnknownLock never literal-substring-blocks investigation of subject and enforces tier gates", async () => {
  await using db = await openV5TestDb();
  const { sql } = db;
  await cow.createWorld(sql, { ...key, title: "Mystery", rphSessionId: "mystery-1" });
  await cow.commitKernelMutation(sql, {
    ...key,
    expectedHeadSeq: 0,
    actorSeat: "gm",
    opKind: "seed",
    entities: [{ ...person("hall"), kind: "place", physicalParent: undefined }],
  });

  await locks.createProtectedUnknown(sql, {
    ...key,
    expectedHeadSeq: 1,
    actorSeat: "gm",
    lock: {
      lockId: "improv-mystery",
      worldId: key.worldId,
      branchId: key.branchId,
      lockTier: "cast_improv_lock",
      subject: "the murder of Lord Vance",
      scopeTags: ["vance_case"],
      forbiddenResolutionClaims: ["the butler poisoned Lord Vance"],
      lockedBy: "owner",
    },
  });
  await locks.createProtectedUnknown(sql, {
    ...key,
    expectedHeadSeq: 2,
    actorSeat: "gm",
    lock: {
      lockId: "hard-mystery",
      worldId: key.worldId,
      branchId: key.branchId,
      lockTier: "hard_mystery_lock",
      subject: "the identity of the Silver Mask",
      scopeTags: ["silver_mask"],
      forbiddenResolutionClaims: ["the Silver Mask is Lady Isolde"],
      lockedBy: "owner",
    },
  });

  // Investigating or asking about the subject MUST pass (never literal-substring-block subject!).
  expect((await locks.checkProtectedUnknowns(sql, {
    ...key,
    claimSummary: "Who was behind the murder of Lord Vance? I am investigating the murder of Lord Vance.",
    callerRole: "cast",
  })).verdict).toBe("clear");
  expect((await locks.checkProtectedUnknowns(sql, {
    ...key,
    claimSummary: "Could Lady Isolde possibly be the Silver Mask? I wonder if she hides something.",
    callerRole: "cast",
  })).verdict).toBe("clear");

  // Declarative resolution blocks AI cast on cast_improv_lock, while Owner/GM can author it.
  expect((await locks.checkProtectedUnknowns(sql, {
    ...key,
    claimSummary: "The butler poisoned Lord Vance at midnight.",
    callerRole: "cast",
  }))).toMatchObject({ verdict: "LOCKED_UNKNOWN", lockId: "improv-mystery", lockTier: "cast_improv_lock" });
  expect((await locks.checkProtectedUnknowns(sql, {
    ...key,
    claimSummary: "The butler poisoned Lord Vance at midnight.",
    callerRole: "owner",
  })).verdict).toBe("clear");

  // hard_mystery_lock blocks BOTH cast AND casual Owner/GM unless confirmProtectedUnlock: true!
  expect((await locks.checkProtectedUnknowns(sql, {
    ...key,
    claimSummary: "The Silver Mask is Lady Isolde.",
    callerRole: "owner",
  }))).toMatchObject({ verdict: "LOCKED_UNKNOWN", lockId: "hard-mystery", lockTier: "hard_mystery_lock" });
  expect((await locks.checkProtectedUnknowns(sql, {
    ...key,
    claimSummary: "The Silver Mask is Lady Isolde.",
    callerRole: "owner",
    confirmProtectedUnlock: true,
  })).verdict).toBe("clear");
});
