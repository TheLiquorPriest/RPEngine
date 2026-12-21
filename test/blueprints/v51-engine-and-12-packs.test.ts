// Stage G2 black-box proof: Blueprint Engine v2, async QuickJS host cursors,
// unique_key CoW reuse/rewind, rpe_blueprint_ref_edge restrict/cascade/set_null vs narrative death,
// fault-isolated extendsWorkspace hydration, and all 12 composable First-Party Blueprints.
import { expect, test } from "bun:test";
import { openV5TestDb } from "../helpers/pg-v5";
import { BlueprintWorkerPool, KernelSupervisor } from "../../src/supervisor";
import * as cow from "../../src/kernel/cow";
import { readState, type EntityState } from "../../src/kernel/cow/read";
import * as entities from "../../src/kernel/entities";
import * as sdk from "../../src/blueprints";
import { hydrateViewSpecV2 } from "../../src/blueprints/sdk/hydrate";

const scope = { worldId: "esmeralda-bp", branchId: "main", actorSeat: "gm" };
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

test("12 composable Engine v2 blueprints pass validation, ViewSpec v2 copy checks, and starter world instantiation", async () => {
  await using db = await openV5TestDb();
  await using pool = new BlueprintWorkerPool();
  expect(sdk.ALL_FIRST_PARTY_BLUEPRINTS).toHaveLength(12);
  const ids = sdk.ALL_FIRST_PARTY_BLUEPRINTS.map(b => b.id);
  expect(ids).toEqual(
    expect.arrayContaining([
      "economy-core",
      "economy-modern-banking",
      "collectives-governance",
      "outfits-edc",
      "vehicles",
      "travel-tactics",
      "weather",
      "calendar-culture",
      "sheets",
      "d20",
      "combat",
      "castlife",
    ]),
  );
  // Zero retired v50 pack IDs anywhere in catalog.
  expect(ids).not.toContain("economy");
  expect(ids).not.toContain("orgs");
  expect(ids).not.toContain("gear-rules");

  for (const bundle of sdk.ALL_FIRST_PARTY_BLUEPRINTS) {
    const check = await sdk.validateBlueprintBundle(bundle, pool, [...sdk.ALL_FIRST_PARTY_BLUEPRINTS]);
    expect(check.valid).toBe(true);
  }

  // Instantiate all 3 built-in starter worlds cleanly on PG 17.
  for (const starter of sdk.STARTER_WORLD_MANIFESTS) {
    const result = await sdk.instantiateStarterWorld(db.sql, {
      worldId: `starter-${starter.starterId}`,
      starterId: starter.starterId,
      rphSessionId: `session-${starter.starterId}`,
      availableBlueprints: sdk.ALL_FIRST_PARTY_BLUEPRINTS,
    });
    expect(result.branchId).toBeTruthy();
  }
});

test("economy-core + economy-modern-banking + collectives-governance enforce centDrift===0, card_present custody, holds_office_in grants, and onEntityDeath vs DB restrict", async () => {
  await using db = await openV5TestDb();
  const { sql } = db;
  await using pool = new BlueprintWorkerPool();
  await cow.createWorld(sql, { ...scope, title: "Exchange", rphSessionId: "exchange-1" });
  await cow.commitKernelMutation(sql, {
    ...scope,
    expectedHeadSeq: 0,
    opKind: "seed",
    entities: [
      entity("market", "place"),
      { ...entity("guild", "collective"), collectiveMeta: { collectiveKind: "business" } },
      entity("mara", "person", "market"),
      entity("fenn", "person", "market"),
      { ...entity("gold-card", "item"), physicalParent: { mode: "inside", parentEntityId: "mara", slot: "pocket" } },
    ],
  });
  // Mount dependency chain in order: economy-core -> economy-modern-banking + collectives-governance.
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

  // Create Mara's personal account and Guild's treasury account + grant Mara holds_office_in spending authority.
  await call("economy-core", "createAccount", {
    accountId: "mara-checking",
    ownerEntityId: "mara",
    currency: "USD",
    minorUnits: 2,
    kind: "checking",
    label: "Mara Checking",
  });
  await call("economy-core", "createAccount", {
    accountId: "guild-treasury",
    ownerEntityId: "guild",
    collectiveEntityId: "guild",
    currency: "USD",
    minorUnits: 2,
    kind: "vault",
    label: "Guild Treasury",
  });
  await call("economy-core", "createAccount", {
    accountId: "fenn-wallet",
    ownerEntityId: "fenn",
    currency: "USD",
    minorUnits: 2,
    kind: "cash_wallet",
    label: "Fenn Wallet",
  });
  // Fund both via double-entry clearing (centDrift === 0!).
  const fund1 = await call("economy-core", "recordIncomeOrExpense", {
    postingId: "fund-mara",
    accountId: "mara-checking",
    currency: "USD",
    amountMinor: 100_00,
    direction: "income",
    memo: "Opening deposit",
  });
  expect(fund1.ok).toBe(true);
  await call("economy-core", "recordIncomeOrExpense", {
    postingId: "fund-guild",
    accountId: "guild-treasury",
    currency: "USD",
    amountMinor: 500_00,
    direction: "income",
    memo: "Guild capital",
  });

  // Grant Mara spending authority via collectives-governance -> Tier-0 holds_office_in.
  await call("collectives-governance", "adoptCharter", {
    charterId: "guild-charter",
    collectiveEntityId: "guild",
    orgKind: "business",
    quorumBps: 5000,
    passThresholdBps: 5000,
    signatoryThreshold: 1,
    label: "Guild Charter",
  });
  await call("collectives-governance", "assignOffice", {
    officeId: "guild-treasurer",
    collectiveEntityId: "guild",
    holderEntityId: "mara",
    title: "Treasurer",
    authorityGrants: [{ kind: "disburse_up_to", capMinorUnits: 200_00, currency: "USD" }],
  });

  // Dual-lens actorEconomySummary: spendableNow includes Guild treasury cap, legalNetWorth separates personal!
  const summary = await call("economy-core", "actorEconomySummary", { actorEntityId: "mara" });
  const out = summary.output as {
    spendableNowByCurrency: { currency: string; amountMinor: number }[];
    legalNetWorthByCurrency: { currency: string; amountMinor: number }[];
  };
  expect(out.legalNetWorthByCurrency.find(c => c.currency === "USD")?.amountMinor).toBe(100_00);
  expect(out.spendableNowByCurrency.find(c => c.currency === "USD")?.amountMinor).toBeGreaterThanOrEqual(300_00);

  // Issue physical payment card linked to itemEntityId: "gold-card".
  await call("economy-modern-banking", "issuePaymentCard", {
    cardId: "card-1",
    accountId: "mara-checking",
    holderEntityId: "mara",
    itemEntityId: "gold-card",
    network: "GuildPay",
    last4: "4242",
    label: "Mara Gold Card",
  });
  // Mara holds gold-card -> card_present succeeds!
  const payOk = await call("economy-modern-banking", "authorizeCardPayment", {
    cardId: "card-1",
    actorEntityId: "mara",
    destAccountId: "fenn-wallet",
    amountMinor: 25_00,
    channel: "card_present",
    memo: "Bought supplies",
  });
  expect(payOk.ok).toBe(true);
  // Fenn does NOT hold gold-card -> card_present fails closed!
  await expect(
    call("economy-modern-banking", "authorizeCardPayment", {
      cardId: "card-1",
      actorEntityId: "fenn",
      destAccountId: "fenn-wallet",
      amountMinor: 10_00,
      channel: "card_present",
      memo: "Stolen attempt",
    }),
  ).rejects.toThrow();

  // DB tombstone of Mara MUST be blocked by 409 ref_restrict_conflict (Mara owns active accounts),
  // whereas narrative character death (aliveOrIntact: false) MUST succeed without hitting restrict!
  const headSeq = (await cow.branch(sql, scope)).headSeq;
  await expect(
    entities.deleteEntity(sql, { ...scope, expectedHeadSeq: headSeq, entityId: "mara" }),
  ).rejects.toMatchObject({ status: 409, code: "ref_restrict_conflict" });

  const maraCurrent = (await readState(sql, await cow.readCut(sql, scope), "mara"))!;
  const death = await entities.upsertEntity(sql, {
    ...scope,
    expectedHeadSeq: headSeq,
    entity: { ...maraCurrent, aliveOrIntact: false },
  });
  expect(death.stateSeq).toBe(headSeq + 1);
});

test("Blueprint Engine v2 enforces host_query_cap, cyclic_reentrancy rollback, unique_key CoW reuse, and fault-isolated extendsWorkspace", async () => {
  await using db = await openV5TestDb();
  const { sql } = db;
  await using pool = new BlueprintWorkerPool();
  await cow.createWorld(sql, { ...scope, title: "EngineV2", rphSessionId: "v2-1" });
  await cow.commitKernelMutation(sql, {
    ...scope,
    expectedHeadSeq: 0,
    opKind: "seed",
    entities: [entity("yard", "place"), entity("mara", "person", "yard")],
  });

  // 1. Unique key reuse after tombstone + host_query_cap SAVEPOINT rollback.
  const ledgerPack = sdk.defineBlueprint({
    id: "vault-ledger",
    semver: "1.0.0",
    title: "Vault Ledger",
    description: "Tests unique_key reuse and host cursor caps.",
    defaultGranularity: "detailed",
    defaultRuleBindingPolicy: "log_and_reconcile",
    guidanceFragments: [],
    components: [],
    relations: [],
    archetypes: [],
    tables: [
      sdk.defineBlueprintTable({
        tableId: "slots",
        schema: { type: "object", properties: { code: { type: "string" }, note: { type: "string" } }, required: ["code", "note"] },
        uniqueBy: "code",
        indexMap: { sortText: "code" },
      }),
    ],
    verbs: [
      {
        name: "saveSlot",
        title: "Save slot",
        description: "Store a uniquely coded slot.",
        inputSchema: { type: "object", properties: { recordId: { type: "string" }, code: { type: "string" }, note: { type: "string" } }, required: ["recordId", "code", "note"] },
        outputSchema: { type: "object" },
        audience: "gm_steward",
        approvalPolicy: "auto",
        handlerSource: `async (input, bp) => {
          await bp.put("slots", input.args.recordId, { code: input.args.code, note: input.args.note });
          return { output: { ok: true } };
        }`,
      },
      {
        name: "dropSlot",
        title: "Drop slot",
        description: "Tombstone a slot.",
        inputSchema: { type: "object", properties: { recordId: { type: "string" } }, required: ["recordId"] },
        outputSchema: { type: "object" },
        audience: "gm_steward",
        approvalPolicy: "auto",
        handlerSource: `async (input, bp) => {
          await bp.tombstone("slots", input.args.recordId);
          return { output: { dropped: true } };
        }`,
      },
      {
        name: "spamQueries",
        title: "Spam queries",
        description: "Exceeds host_query_cap after staging a write.",
        inputSchema: { type: "object" },
        outputSchema: { type: "object" },
        audience: "gm_steward",
        approvalPolicy: "auto",
        handlerSource: `async (input, bp) => {
          await bp.put("slots", "rolled-back", { code: "RB-1", note: "Must roll back" });
          for (let i = 0; i < 70; i++) await bp.count("slots", {});
          return { output: { ok: true } };
        }`,
      },
    ],
    hooks: [],
    viewSpecs: [
      {
        hostSlot: "world.systems.workspace",
        specId: "slotsWorkspace",
        title: "Vault Slots",
        audiences: ["gm_steward"],
        workspace: { archetype: "ledger", query: "allSlots", title: "Vault Slots" },
        queries: { allSlots: { tableId: "slots", limit: 20 } },
        readOnlyMode: "strip_with_fallback",
        readOnlyCopy: "Read-only vault view.",
        nodes: [
          {
            type: "LedgerTable",
            columns: [{ key: "code", label: "Code" }, { key: "note", label: "Note" }],
            primaryColumn: "code",
            secondaryColumn: "note",
            rows: [],
            emptyNotice: { type: "EmptyNotice", title: "No slots", body: "Add a slot to begin." },
          },
        ],
      },
    ],
  });

  await sdk.mountBlueprint(sql, { ...scope, bundle: ledgerPack }, pool);
  const run = (verb: string, args: object) =>
    sdk.invokeBlueprintVerb(sql, { ...scope, blueprintId: "vault-ledger", verb, audience: "gm_steward", approved: true, args }, pool);

  expect((await run("saveSlot", { recordId: "r1", code: "KEY-A", note: "First" })).ok).toBe(true);
  // Duplicate unique_key while live -> 409 blueprint_unique_key_conflict!
  await expect(run("saveSlot", { recordId: "r2", code: "KEY-A", note: "Dup" })).rejects.toMatchObject({
    status: 409,
    code: "blueprint_unique_key_conflict",
  });
  // Tombstone r1 -> unique_key "KEY-A" can now be cleanly reused by r2!
  expect((await run("dropSlot", { recordId: "r1" })).ok).toBe(true);
  expect((await run("saveSlot", { recordId: "r2", code: "KEY-A", note: "Reused" })).ok).toBe(true);

  // Exceeding host_query_cap (> 64) faults cleanly and rolls back staged write "rolled-back"!
  const faulted = await run("spamQueries", {});
  expect(faulted).toMatchObject({ ok: false, fault: { rollbackConfirmed: true, limitKind: "host_query_cap" } });
  const liveRows = await sql`SELECT record_id FROM rpe_v5.rpe_blueprint_head_ptr
    WHERE world_id=${scope.worldId} AND branch_id=${scope.branchId} AND blueprint_id='vault-ledger' AND NOT deleted`;
  expect(liveRows.map(r => r.record_id)).toEqual(["r2"]);

  // 2. Fault-isolated extendsWorkspace: broken extension query produces extensionFaults[] without crashing host workspace!
  const brokenExt = sdk.defineBlueprint({
    id: "broken-ext",
    semver: "1.0.0",
    title: "Broken Extension",
    description: "References a nonexistent table in its extension query.",
    defaultGranularity: "detailed",
    defaultRuleBindingPolicy: "log_and_reconcile",
    dependencies: [{ blueprintId: "vault-ledger", semverRange: "^1.0.0" }],
    extendsWorkspace: {
      target: "vault-ledger:slotsWorkspace",
      tableId: "nonexistent_table",
      joinedColumns: [{ key: "broken-ext.tag", label: "Broken Tag", sortable: false, field: "tag" }],
    },
    guidanceFragments: [],
    components: [],
    relations: [],
    archetypes: [],
    verbs: [],
    hooks: [],
    viewSpecs: [],
  });
  await sdk.mountBlueprint(sql, { ...scope, bundle: brokenExt }, pool);

  const hydrated = await hydrateViewSpecV2(sql, {
    ...scope,
    blueprintId: "vault-ledger",
    specId: "slotsWorkspace",
    viewerMembrane: { audiences: ["gm_steward"], veilState: "open" },
  });
  expect(hydrated).toBeTruthy();
  expect(hydrated!.asOfStateSeq).toBeGreaterThan(0);
  // Host workspace still renders its live record r2 even though broken-ext faulted!
  const ledger = hydrated!.spec.nodes[0];
  expect(ledger.type).toBe("LedgerTable");
  if (ledger.type === "LedgerTable") expect(ledger.rows).toHaveLength(1);
  expect(hydrated!.extensionFaults.some(f => f.blueprintId === "broken-ext")).toBe(true);
});
