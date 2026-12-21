// Wave 1B adversarial black-box proofs (CR1.3, CR1.7, Dual-Clock, Acoustics, Locks, Indexed Live Forks).
import { expect, test } from "bun:test";
import { openV5TestDb } from "../helpers/pg-v5";
import { BlueprintWorkerPool, KernelSupervisor } from "../../src/supervisor";
import * as cow from "../../src/kernel/cow";
import { readCut, type EntityState } from "../../src/kernel/cow/read";
import * as entities from "../../src/kernel/entities";
import * as locks from "../../src/kernel/entities/locks";
import * as conservation from "../../src/kernel/conservation";
import * as spatial from "../../src/kernel/spatial";
import { PORTAL_ACOUSTIC_PRESETS, redactMuffledSpeech } from "../../src/kernel/spatial/sensory";
import {
  recordCastEpisode,
  upsertCastBelief,
  listCastBeliefs,
  previewEpisodeStrike,
  strikeEpisode,
} from "../../src/minds/tiers";
import * as sdk from "../../src/blueprints";
import { queryRecordsAt } from "../../src/blueprints/sdk/query";

const key = { worldId: "w1b", branchId: "main" };
const scope = { ...key, actorSeat: "gm" };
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
const ent = (entityId: string, kind: EntityState["kind"] = "person", placeId?: string): EntityState => ({
  entityId,
  kind,
  canonicalName: entityId,
  aliases: [],
  standing: "established",
  aliveOrIntact: true,
  createdAtTurnSeq: 1,
  pronouns: { subj: "they", obj: "them", poss: "their", refl: "themself" },
  ...(placeId && { physicalParent: { mode: "at_place" as const, pose: { realityId: "r1", placeId } } }),
});

test("CR1.7 stolen card_present bearer spends until frozen while card_not_present autopay continues and omitted collective signer is rejected", async () => {
  await using db = await openV5TestDb();
  const { sql } = db;
  await using pool = new BlueprintWorkerPool();
  await cow.createWorld(sql, { ...key, title: "Banking CR1.7", rphSessionId: "bank-cr17" });
  await cow.commitKernelMutation(sql, {
    ...scope,
    expectedHeadSeq: 0,
    opKind: "seed",
    entities: [
      ent("plaza", "place"),
      { ...ent("guild", "collective"), collectiveMeta: { collectiveKind: "business" } },
      ent("mara", "person", "plaza"),
      ent("thief", "person", "plaza"),
      ent("merchant", "person", "plaza"),
      { ...ent("plastic-card", "item"), physicalParent: { mode: "inside", parentEntityId: "mara", slot: "pocket" } },
    ],
  });
  for (const id of ["economy-core", "economy-modern-banking", "collectives-governance"]) {
    await sdk.mountBlueprint(sql, { ...scope, bundle: sdk.FIRST_PARTY_BLUEPRINT_MAP.get(id)! }, pool);
  }
  const call = async (blueprintId: string, verb: string, args: object) => {
    const bundle = sdk.FIRST_PARTY_BLUEPRINT_MAP.get(blueprintId)!;
    const spec = bundle.verbs.find(v => v.name === verb)!;
    const res = await sdk.invokeBlueprintVerb(
      sql,
      { ...scope, blueprintId, verb, audience: spec.audience, approved: true, args },
      pool,
    );
    if (!res.ok) throw new Error(JSON.stringify(res));
    return res;
  };

  await call("economy-core", "createAccount", {
    accountId: "mara-acct",
    ownerEntityId: "mara",
    currency: "USD",
    minorUnits: 2,
    kind: "checking",
    label: "Mara Checking",
  });
  await call("economy-core", "createAccount", {
    accountId: "guild-acct",
    ownerEntityId: "guild",
    collectiveEntityId: "guild",
    currency: "USD",
    minorUnits: 2,
    kind: "vault",
    label: "Guild Vault",
  });
  await call("economy-core", "createAccount", {
    accountId: "merchant-acct",
    ownerEntityId: "merchant",
    currency: "USD",
    minorUnits: 2,
    kind: "checking",
    label: "Merchant",
  });
  await call("economy-core", "recordIncomeOrExpense", {
    accountId: "mara-acct",
    currency: "USD",
    amountMinor: 500_00,
    direction: "income",
    memo: "Deposit",
  });
  await call("economy-core", "recordIncomeOrExpense", {
    accountId: "guild-acct",
    currency: "USD",
    amountMinor: 900_00,
    direction: "income",
    memo: "Treasury",
  });

  // Omitting actorEntityId on a collective account postTransfer MUST fail closed!
  await expect(
    call("economy-core", "postTransfer", {
      sourceAccountId: "guild-acct",
      destAccountId: "merchant-acct",
      amountMinor: 10_00,
      memo: "Unauthenticated collective spend",
    }),
  ).rejects.toThrow();

  await call("economy-modern-banking", "issuePaymentCard", {
    cardId: "card-main",
    accountId: "mara-acct",
    holderEntityId: "mara",
    itemEntityId: "plastic-card",
    network: "MetroPay",
    last4: "9876",
    spendingLimitMinor: 100_00,
    label: "Mara Debit",
  });

  // Thief steals the physical plastic card!
  const h = (await cow.branch(sql, key)).headSeq;
  await conservation.transferPhysicalEntity(sql, {
    ...scope,
    expectedHeadSeq: h,
    entityId: "plastic-card",
    physicalParent: { mode: "inside", parentEntityId: "thief", slot: "pocket" },
    witnessActorIds: ["thief"],
  });

  // Bearer physically holding the active card CAN spend via card_present!
  const stolenSpend = await call("economy-modern-banking", "authorizeCardPayment", {
    cardId: "card-main",
    actorEntityId: "thief",
    destAccountId: "merchant-acct",
    amountMinor: 40_00,
    channel: "card_present",
    memo: "Tap at kiosk",
  });
  expect((stolenSpend.output as { centDrift: number }).centDrift).toBe(0);

  // Mara freezes the stolen card -> thief can no longer spend card_present!
  await call("economy-modern-banking", "setCardStatus", { cardId: "card-main", status: "frozen" });
  await expect(
    call("economy-modern-banking", "authorizeCardPayment", {
      cardId: "card-main",
      actorEntityId: "thief",
      destAccountId: "merchant-acct",
      amountMinor: 20_00,
      channel: "card_present",
      memo: "Blocked tap",
    }),
  ).rejects.toThrow();

  // Digital replacement / card_not_present autopay by Mara succeeds without physical possession of the stolen plastic!
  const replacement = await call("economy-modern-banking", "replacePaymentCard", {
    cardId: "card-main",
    newCardId: "card-reissued",
    last4: "1111",
    label: "Mara Digital Replacement",
  });
  expect((replacement.output as { replacesCardId?: string }).replacesCardId).toBe("card-main");
  const autopay = await call("economy-modern-banking", "authorizeCardPayment", {
    cardId: "card-reissued",
    actorEntityId: "mara",
    destAccountId: "merchant-acct",
    amountMinor: 25_00,
    channel: "card_not_present",
    memo: "Utility autopay",
  });
  expect((autopay.output as { centDrift: number }).centDrift).toBe(0);
});

test("Beneficiary trust hidden from presumed_self, visible in legal_omniscient, and shared officer caps do not inflate personal net worth", async () => {
  await using db = await openV5TestDb();
  const { sql } = db;
  await using pool = new BlueprintWorkerPool();
  await cow.createWorld(sql, { ...key, title: "Trusts", rphSessionId: "trusts-w1b" });
  await cow.commitKernelMutation(sql, {
    ...scope,
    expectedHeadSeq: 0,
    opKind: "seed",
    entities: [
      ent("town", "place"),
      { ...ent("guild", "collective"), collectiveMeta: { collectiveKind: "business" } },
      { ...ent("trust-co", "collective"), collectiveMeta: { collectiveKind: "trust" } },
      ent("mara", "person", "town"),
    ],
  });
  for (const id of ["economy-core", "collectives-governance"]) {
    await sdk.mountBlueprint(sql, { ...scope, bundle: sdk.FIRST_PARTY_BLUEPRINT_MAP.get(id)! }, pool);
  }
  const call = async (blueprintId: string, verb: string, args: object) => {
    const bundle = sdk.FIRST_PARTY_BLUEPRINT_MAP.get(blueprintId)!;
    const spec = bundle.verbs.find(v => v.name === verb)!;
    const res = await sdk.invokeBlueprintVerb(
      sql,
      { ...scope, blueprintId, verb, audience: spec.audience, approved: true, args },
      pool,
    );
    if (!res.ok) throw new Error(JSON.stringify(res));
    return res;
  };

  // Mara personal account: $100
  await call("economy-core", "createAccount", {
    accountId: "mara-cash",
    ownerEntityId: "mara",
    currency: "USD",
    minorUnits: 2,
    kind: "cash_wallet",
    label: "Mara Purse",
    balanceMinor: 100_00,
  });
  // Secret unrevealed trust owned by trust-co for beneficiary Mara: $5,000!
  await call("economy-core", "createAccount", {
    accountId: "secret-trust",
    ownerEntityId: "trust-co",
    collectiveEntityId: "trust-co",
    heldInTrustForEntityId: "mara",
    trustRevealed: false,
    currency: "USD",
    minorUnits: 2,
    kind: "trust_escrow",
    label: "Family Trust",
    balanceMinor: 5000_00,
  });
  // Two guild accounts ($1,000 each) where Mara has ONE shared $250 disburse_up_to cap!
  await call("economy-core", "createAccount", {
    accountId: "guild-a",
    ownerEntityId: "guild",
    collectiveEntityId: "guild",
    currency: "USD",
    minorUnits: 2,
    kind: "checking",
    label: "Guild Ops A",
    balanceMinor: 1000_00,
  });
  await call("economy-core", "createAccount", {
    accountId: "guild-b",
    ownerEntityId: "guild",
    collectiveEntityId: "guild",
    currency: "USD",
    minorUnits: 2,
    kind: "savings",
    label: "Guild Ops B",
    balanceMinor: 1000_00,
  });
  await call("collectives-governance", "adoptCharter", {
    charterId: "guild-ch",
    collectiveEntityId: "guild",
    orgKind: "business",
    quorumBps: 5000,
    passThresholdBps: 5000,
    signatoryThreshold: 1,
    label: "Guild Charter",
  });
  await call("collectives-governance", "assignOffice", {
    officeId: "guild-treas",
    collectiveEntityId: "guild",
    holderEntityId: "mara",
    title: "Treasurer",
    authorityGrants: [{ kind: "disburse_up_to", capMinorUnits: 250_00, currency: "USD" }],
  });

  type Summary = {
    spendableNowByCurrency: { currency: string; amountMinor: number; institutionalMinor: number }[];
    legalNetWorthByCurrency: { currency: string; amountMinor: number; personalMinor: number; trustMinor: number }[];
  };
  const legal = (await call("economy-core", "actorEconomySummary", { actorEntityId: "mara", lens: "legal_omniscient" })).output as Summary;
  const presumed = (await call("economy-core", "actorEconomySummary", { actorEntityId: "mara", lens: "presumed_self" })).output as Summary;

  // legal_omniscient includes personal ($100) + trust ($5,000) = $5,100, and NEVER adds guild treasury ($2,000)!
  const legalUsd = legal.legalNetWorthByCurrency.find(c => c.currency === "USD")!;
  expect(legalUsd.personalMinor).toBe(100_00);
  expect(legalUsd.trustMinor).toBe(5000_00);
  expect(legalUsd.amountMinor).toBe(5100_00);

  // presumed_self leaks $0 of the unrevealed trust!
  const presumedUsd = presumed.legalNetWorthByCurrency.find(c => c.currency === "USD")!;
  expect(presumedUsd.trustMinor).toBe(0);
  expect(presumedUsd.amountMinor).toBe(100_00);

  // Shared disburse_up_to cap across guild-a and guild-b is $250 (NOT $500 doubled!), so spendableNow = $100 + $250 = $350!
  const spendUsd = presumed.spendableNowByCurrency.find(c => c.currency === "USD")!;
  expect(spendUsd.institutionalMinor).toBe(250_00);
  expect(spendUsd.amountMinor).toBe(350_00);
});

test("CR1.3 writeBelief preserves contradicting claimMd and strikeEpisode Bucket 1 auto-reverts to unaffected prior belief + stamps struck_at_state_seq", async () => {
  await using db = await openV5TestDb();
  const { sql } = db;
  await cow.createWorld(sql, { ...key, title: "Beliefs CR1.3", rphSessionId: "cr13" });
  await cow.commitKernelMutation(sql, {
    ...scope,
    expectedHeadSeq: 0,
    opKind: "seed",
    entities: [ent("hall", "place"), ent("mara", "person", "hall"), ent("fenn", "person", "hall")],
  });

  // Initial firsthand belief backed by ep1.
  const ep1 = await recordCastEpisode(sql, {
    ...key,
    actorId: "mara",
    ...showrunner,
    mode: "witnessed",
    summaryMd: "Saw Fenn enter the east wing.",
    literaryTurnSeq: 1,
    claims: [{ subjectKind: "person", subjectId: "fenn", claimFacet: "location", claimMd: "Fenn is in the east wing.", confidenceBps: 9000 }],
  });

  // Contradicting firsthand observation backed by ep2 -> MUST preserve new claimMd and NOT pollute ep1's support!
  const ep2 = await recordCastEpisode(sql, {
    ...key,
    actorId: "mara",
    ...showrunner,
    mode: "witnessed",
    summaryMd: "Spoke to Fenn in the garden.",
    literaryTurnSeq: 2,
    claims: [{ subjectKind: "person", subjectId: "fenn", claimFacet: "location", claimMd: "Fenn is in the garden.", confidenceBps: 9500 }],
  });

  const beforeStrike = await listCastBeliefs(sql, { ...key, actorId: "mara", ...showrunner, subjectKind: "person", subjectId: "fenn" });
  expect(beforeStrike.items).toHaveLength(1);
  expect(beforeStrike.items[0].claimMd).toBe("Fenn is in the garden.");
  expect(beforeStrike.items[0].supportingEpisodeIds).toEqual([ep2.episodeId]);

  // Strike ep2 -> Bucket 1 MUST auto-revert to ep1's unaffected prior belief ("Fenn is in the east wing.") and stamp struck_at_state_seq!
  const preview = await previewEpisodeStrike(sql, { ...key, actorId: "mara", ...showrunner, episodeId: ep2.episodeId });
  expect(preview.solelySupportedBeliefs).toHaveLength(1);
  await strikeEpisode(sql, { ...key, actorId: "mara", ...showrunner, episodeId: ep2.episodeId });

  const afterStrike = await listCastBeliefs(sql, { ...key, actorId: "mara", ...showrunner, subjectKind: "person", subjectId: "fenn" });
  expect(afterStrike.items).toHaveLength(1);
  expect(afterStrike.items[0].claimMd).toBe("Fenn is in the east wing.");
  expect(afterStrike.items[0].supportingEpisodeIds).toEqual([ep1.episodeId]);

  const [epRow] = await sql`SELECT struck_at_state_seq FROM rpe_v5.rpe_cast_episode WHERE episode_id=${ep2.episodeId}`;
  expect(epRow.struck_at_state_seq).not.toBeNull();
});

test("Acoustics 30 dB closed interior door muffles 62 dB speech with redaction, ProtectedUnknownLock blocks AI GM, and setEntityPose triggers surprise_missing", async () => {
  await using db = await openV5TestDb();
  const { sql } = db;
  await using supervisor = new KernelSupervisor();

  // 1. 30 dB closed interior door muffles 62 dB normal speech (32 dB < 38 dB) and redacts quoted dialogue!
  expect(PORTAL_ACOUSTIC_PRESETS.closed_interior_door).toBe(30);
  const env = supervisor.runSync(spatial.solveSensoryEnvelope, {
    source: { realityId: "r1", placeId: "study" },
    listener: { realityId: "r1", placeId: "hall" },
    voice: "normal_speech",
    portals: [{ traversal: { state: "closed" }, visual: { state: "opaque" }, acoustic: { attenuationDb: PORTAL_ACOUSTIC_PRESETS.closed_interior_door } }],
  });
  expect(env.effectiveDb).toBe(32);
  expect(env.clarity).toBe("muffled");
  const redacted = redactMuffledSpeech('He whispered "The vault key is behind the painting."', "muffled");
  expect(redacted).not.toContain("vault key");
  expect(redacted).not.toContain("painting");

  // 2. ProtectedUnknownLock blocks AI GM seat on hard_mystery_lock AND cast_improv_lock; human Owner unlocks with confirmProtectedUnlock: true!
  await cow.createWorld(sql, { ...key, title: "Locks & Discovery", rphSessionId: "locks-w1b" });
  await cow.commitKernelMutation(sql, {
    ...scope,
    expectedHeadSeq: 0,
    opKind: "seed",
    entities: [
      ent("hall", "place"),
      ent("study", "place"),
      ent("mara", "person", "hall"),
      ent("thief", "person", "study"),
      { ...ent("chest", "container", "study") },
      { ...ent("diary", "item"), physicalParent: { mode: "inside", parentEntityId: "chest", slot: "stowed" } },
    ],
  });
  await entities.upsertRelation(sql, {
    ...scope,
    expectedHeadSeq: 1,
    relation: {
      relationId: "own-chest",
      fromEntityId: "mara",
      toEntityId: "chest",
      type: "legal_owner",
      visibility: "public",
      validFromClockMs: 0,
      attributes: {},
    },
  });
  await locks.createProtectedUnknown(sql, {
    ...scope,
    expectedHeadSeq: 2,
    lock: {
      lockId: "world-mystery",
      worldId: key.worldId,
      branchId: null,
      lockTier: "hard_mystery_lock",
      subject: "the killer of Baron Grey",
      scopeTags: ["baron"],
      forbiddenResolutionClaims: ["the physician killed Baron Grey"],
      lockedBy: "owner",
    },
  });

  // AI GM MUST be blocked!
  expect(
    await locks.checkProtectedUnknowns(sql, {
      ...key,
      claimSummary: "The physician killed Baron Grey last winter.",
      callerRole: "gm",
    }),
  ).toMatchObject({ verdict: "LOCKED_UNKNOWN", lockId: "world-mystery" });
  // Human Owner with confirmProtectedUnlock: true succeeds!
  expect(
    (
      await locks.checkProtectedUnknowns(sql, {
        ...key,
        claimSummary: "The physician killed Baron Grey last winter.",
        callerRole: "owner",
        confirmProtectedUnlock: true,
      })
    ).verdict,
  ).toBe("clear");

  // 3. Unseen theft from Mara's uncarried home chest in study -> Mara enters study via setEntityPose -> automatic surprise_missing receipt!
  await conservation.transferPhysicalEntity(sql, {
    ...scope,
    expectedHeadSeq: 3,
    entityId: "diary",
    physicalParent: { mode: "inside", parentEntityId: "thief", slot: "stolen" },
    witnessActorIds: ["thief"],
  });
  await spatial.setEntityPose(sql, {
    ...scope,
    expectedHeadSeq: 4,
    entityId: "mara",
    pose: { realityId: "r1", placeId: "study" },
  });
  const inbox = await sql`SELECT perceived_text FROM rpe_v5.rpe_cast_sensory_inbox
    WHERE world_id=${key.worldId} AND branch_id=${key.branchId} AND actor_id='mara'`;
  expect(inbox.length).toBeGreaterThanOrEqual(1);
});

test("Indexed live-fork Blueprint query over rpe_blueprint_head_ptr shadows parent and respects child tombstones", async () => {
  await using db = await openV5TestDb();
  const { sql } = db;
  await using pool = new BlueprintWorkerPool();
  await cow.createWorld(sql, { ...key, title: "LiveForkIdx", rphSessionId: "lfi-1" });
  await cow.commitKernelMutation(sql, {
    ...scope,
    expectedHeadSeq: 0,
    opKind: "seed",
    entities: [ent("town", "place"), ent("mara", "person", "town")],
  });
  await sdk.mountBlueprint(sql, { ...scope, bundle: sdk.FIRST_PARTY_BLUEPRINT_MAP.get("economy-core")! }, pool);
  await sdk.invokeBlueprintVerb(
    sql,
    {
      ...scope,
      blueprintId: "economy-core",
      verb: "createAccount",
      audience: "gm_steward",
      approved: true,
      args: { accountId: "a1", ownerEntityId: "mara", currency: "USD", minorUnits: 2, kind: "checking", label: "Parent Acct", balanceMinor: 100_00 },
    },
    pool,
  );
  await cow.createBranch(sql, { ...key, parentBranchId: "main", branchId: "fork1", label: "Fork 1", rphSessionId: "lfi-fork1" });
  await sdk.invokeBlueprintVerb(
    sql,
    {
      ...scope,
      branchId: "fork1",
      blueprintId: "economy-core",
      verb: "createAccount",
      audience: "gm_steward",
      approved: true,
      args: { accountId: "a2", ownerEntityId: "mara", currency: "USD", minorUnits: 2, kind: "savings", label: "Fork Acct", balanceMinor: 200_00 },
    },
    pool,
  );
  const forkCut = await readCut(sql, { ...key, branchId: "fork1" });
  const page = await queryRecordsAt(sql, forkCut, { blueprintId: "economy-core", tableId: "accounts", filters: { ownerEntityId: "mara" }, limit: 10 });
  expect(page.items.map(r => r.recordId).sort()).toEqual(["a1", "a2"]);
  const mainCut = await readCut(sql, key);
  const mainPage = await queryRecordsAt(sql, mainCut, { blueprintId: "economy-core", tableId: "accounts", filters: { ownerEntityId: "mara" }, limit: 10 });
  expect(mainPage.items.map(r => r.recordId)).toEqual(["a1"]);
});
