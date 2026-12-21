// CORE §9.3, API Ch. 7, UX §4. Composable economy-core, economy-modern-banking,
// collectives-governance, and calendar-culture on real PG 17 + QuickJS WASM.
import { expect, test } from "bun:test";
import { openV5TestDb } from "../helpers/pg-v5";
import { BlueprintWorkerPool, KernelSupervisor } from "../../src/supervisor";
import { createWorld, commitKernelMutation } from "../../src/kernel/cow";
import type { Database, EntityState } from "../../src/kernel/cow/read";
import * as sdk from "../../src/blueprints";
import { calendarCultureBlueprint as calendar } from "../../src/blueprints/packs/calendar-culture";
import { collectivesGovernanceBlueprint as governance } from "../../src/blueprints/packs/collectives-governance";
import { economyCoreBlueprint as economyCore } from "../../src/blueprints/packs/economy-core";
import { economyModernBankingBlueprint as banking } from "../../src/blueprints/packs/economy-modern-banking";

const scope = { worldId: "valley-v2", branchId: "main", actorSeat: "steward" };
const start = Date.UTC(2026, 1, 28, 23);
const ids = ["mara", "fin", "lane", "mill", "trust", "town"];
const bundles = [calendar, governance, economyCore, banking];

function success(result: Awaited<ReturnType<typeof sdk.invokeBlueprintVerb>>) {
  if (!result.ok) throw Error(JSON.stringify(result));
  return result;
}

async function mount(sql: Database, pool: BlueprintWorkerPool) {
  await createWorld(sql, { ...scope, title: "Mill valley", rphSessionId: "mill-valley-v2" });
  await commitKernelMutation(sql, {
    ...scope,
    expectedHeadSeq: 0,
    opKind: "opening",
    entities: ids.map((entityId): EntityState => ({
      entityId,
      canonicalName: entityId[0].toUpperCase() + entityId.slice(1),
      aliases: [],
      standing: "established",
      kind: entityId === "town" ? "place" : ["mill", "trust"].includes(entityId) ? "collective" : "person",
      ...( ["mill", "trust"].includes(entityId) && { collectiveMeta: { collectiveKind: entityId === "trust" ? "trust" : "business" } }),
      pronouns: { subj: "they", obj: "them", poss: "their", refl: "themself" },
      aliveOrIntact: true,
      createdAtTurnSeq: 1,
    })),
  });
  for (const bundle of bundles) await sdk.mountBlueprint(sql, { ...scope, bundle }, pool);
  return {
    async verb(bundle: sdk.BlueprintBundle, verb: string, args: object, options: Partial<sdk.BlueprintInvocation> = {}) {
      const audience = bundle.verbs.find(v => v.name === verb)!.audience;
      return success(
        await sdk.invokeBlueprintVerb(
          sql,
          { ...scope, approved: true, blueprintId: bundle.id, verb, audience, args, clockMs: start, ...options },
          pool,
        ),
      );
    },
  };
}

test("four composable v2 bundles validate on workers and mount in dependency order", async () => {
  await using db = await openV5TestDb();
  await using pool = new BlueprintWorkerPool();
  await using supervisor = new KernelSupervisor();
  for (const bundle of bundles) {
    expect((await sdk.validateBlueprintBundle(bundle, pool, bundles)).valid).toBe(true);
    expect((await supervisor.dispatch(sdk.validateBlueprintOp, { bundle, peers: bundles })).valid).toBe(true);
  }
  await mount(db.sql, pool);
  const mounted = await sdk.readBlueprintMounts(db.sql, scope);
  expect(Object.fromEntries(sdk.topologicalRanks(mounted.map(m => m.bundle!).reverse()))).toEqual({
    "calendar-culture": 0,
    "collectives-governance": 0,
    "economy-core": 0,
    "economy-modern-banking": 1,
  });
});

test("collectives-governance charter, offices, motions and quorum update needsDecisionActorIds cleanly", async () => {
  await using db = await openV5TestDb();
  await using pool = new BlueprintWorkerPool();
  const { verb } = await mount(db.sql, pool);
  await verb(governance, "adoptCharter", {
    charterId: "mill-charter",
    collectiveEntityId: "mill",
    orgKind: "business",
    quorumBps: 6000,
    passThresholdBps: 5000,
    signatoryThreshold: 1,
    label: "Mill Charter",
  });
  await verb(governance, "assignOffice", {
    officeId: "mill-treasurer",
    collectiveEntityId: "mill",
    holderEntityId: "mara",
    title: "Treasurer",
    authorityGrants: [{ kind: "vote" }, { kind: "disburse_up_to", capMinorUnits: 50_000, currency: "USD" }],
  });
  await verb(governance, "assignOffice", {
    officeId: "mill-clerk",
    collectiveEntityId: "mill",
    holderEntityId: "fin",
    title: "Clerk",
    authorityGrants: [{ kind: "vote" }],
  });
  await verb(governance, "assignOffice", {
    officeId: "mill-director",
    collectiveEntityId: "mill",
    holderEntityId: "lane",
    title: "Director",
    authorityGrants: [{ kind: "vote" }],
  });
  const opened = await verb(governance, "proposeMotion", {
    motionId: "weir-repair",
    collectiveEntityId: "mill",
    proposerEntityId: "mara",
    title: "Repair the weir",
    summary: "Allocate timber and funds for spring repairs.",
    eligibleActorIds: ["mara", "fin", "lane"],
  });
  expect((opened.output as { status: string; needsDecisionActorIds: string[] }).status).toBe("open");
  expect((opened.output as { needsDecisionActorIds: string[] }).needsDecisionActorIds).toHaveLength(3);

  await verb(governance, "castVote", { motionId: "weir-repair", actorEntityId: "mara", vote: "for" });
  const passed = await verb(governance, "castVote", { motionId: "weir-repair", actorEntityId: "fin", vote: "for" });
  expect((passed.output as { status: string }).status).toBe("passed");
});

test("economy-core cross-currency FX transfer maintains zero drift per currency", async () => {
  await using db = await openV5TestDb();
  await using pool = new BlueprintWorkerPool();
  const { verb } = await mount(db.sql, pool);
  await verb(economyCore, "createAccount", {
    accountId: "usd-acct",
    ownerEntityId: "mara",
    currency: "USD",
    minorUnits: 2,
    kind: "checking",
    label: "USD Checking",
  });
  await verb(economyCore, "createAccount", {
    accountId: "eur-acct",
    ownerEntityId: "fin",
    currency: "EUR",
    minorUnits: 2,
    kind: "checking",
    label: "EUR Checking",
  });
  await verb(economyCore, "recordIncomeOrExpense", {
    accountId: "usd-acct",
    currency: "USD",
    amountMinor: 100_00,
    direction: "income",
    memo: "Initial funds",
  });
  const fx = await verb(economyCore, "postTransfer", {
    sourceAccountId: "usd-acct",
    destAccountId: "eur-acct",
    amountMinor: 50_00,
    fxRate: 0.9,
    memo: "Cross-currency payment",
  });
  expect((fx.output as { centDrift: number; driftByCurrency: Record<string, number> })).toMatchObject({
    centDrift: 0,
    driftByCurrency: { USD: 0, EUR: 0 },
  });
});
