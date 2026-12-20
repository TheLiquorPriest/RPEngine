// CORE §9 and CR1.7–8, API Ch. 7, UX §4. Metered QuickJS on real PG 17.
import { latencyLimit } from "../../scripts/test/limits";
import { expect, test } from "bun:test";
import { openV5TestDb } from "../helpers/pg-v5";
import { BlueprintWorkerPool, KernelSupervisor } from "../../src/supervisor";
import { createWorld, commitKernelMutation, createBranch } from "../../src/kernel/cow";
import { readState, readCut, storyRevisions, type Database, type EntityState } from "../../src/kernel/cow/read";
import * as sdk from "../../src/blueprints";
import { calendarCultureBlueprint as calendar } from "../../src/blueprints/packs/calendar-culture";
import { orgsBlueprint as orgs } from "../../src/blueprints/packs/orgs";
import { economyBlueprint as economy } from "../../src/blueprints/packs/economy";

const scope = { worldId: "valley", branchId: "main", actorSeat: "steward" };
const child = { ...scope, branchId: "spring" };
const start = Date.UTC(2026, 1, 28, 23);
const march = Date.UTC(2026, 2, 1);
const mid = Date.UTC(2026, 2, 15);
const ids = ["mara", "fin", "lane", "mill", "trust", "town"];
const bundles = [calendar, orgs, economy];

function success(result: Awaited<ReturnType<typeof sdk.invokeBlueprintVerb>>) {
  if (!result.ok) throw Error(JSON.stringify(result));
  return result;
}
async function mount(sql: Database, pool: BlueprintWorkerPool) {
  await createWorld(sql, { ...scope, title: "Mill valley", rphSessionId: "mill-valley" });
  await commitKernelMutation(sql, { ...scope, expectedHeadSeq: 0, opKind: "opening",
    entities: ids.map((entityId): EntityState => ({
      entityId, canonicalName: entityId[0].toUpperCase() + entityId.slice(1), aliases: [], standing: "established",
      kind: entityId === "town" ? "place" : ["mill", "trust"].includes(entityId) ? "organization" : "person",
      pronouns: { subj: "they", obj: "them", poss: "their", refl: "themself" }, aliveOrIntact: true, createdAtTurnSeq: 1,
    })) });
  for (const bundle of bundles) await sdk.mountBlueprint(sql, { ...scope, bundle }, pool);
  const base = { ...scope, entityIds: ids, clockMs: start };
  return {
    base,
    async verb(bundle: sdk.BlueprintBundle, verb: string, args: object, options: Partial<sdk.BlueprintInvocation> = {}) {
      const audience = bundle.verbs.find(v => v.name === verb)!.audience;
      const actorSeat = audience === "pov_actor" && "entityId" in args ? String(args.entityId) : scope.actorSeat;
      return success(await sdk.invokeBlueprintVerb(sql, { ...base, approved: true, actorSeat,
        blueprintId: bundle.id, verb, audience, args, ...options }, pool));
    },
    async component(entityId: string, componentId: string, q = scope) {
      const [row] = await sdk.readBlueprintComponents(sql, { ...q, entityIds: [entityId], componentId });
      return row?.data;
    },
    async tick(events: sdk.BlueprintEvent[], clockMs = mid, q = scope) {
      return success(await sdk.runBlueprintHooks(sql, { ...base, ...q, events, clockMs }, pool));
    },
    async grants(actor: string) {
      return (await readState(sql, await readCut(sql, scope), actor))?.competence?.authorityGrants ?? [];
    },
  };
}

const charter = {
  entityId: "mill", orgType: "llc", quorumPercent: 60, signatoryThreshold: 1,
  seats: [{ seatId: "chief", title: "Treasurer", rank: 2, authorities: ["signatory", "disburse"] },
    { seatId: "clerk", title: "Clerk", rank: 1, authorities: ["approve", "signatory"] }],
  memberships: ["mara", "fin", "lane"].map(entityId => ({ entityId, role: "Director", standing: "active" })),
  agendas: [{ agendaId: "water", title: "Secure the water rights", dueClockMs: mid }],
};
const seat = { entityId: "mill", seatId: "chief", holderEntityId: "mara" };
const card = { cardId: "blue", accountId: "bank", authorizedEntityIds: ["mara", "fin"], limitMinorUnits: 5000, frozen: false };
const cash = { accountId: "bank", kind: "checking", balanceMinorUnits: 50000 };
const books = { entityId: "mill", currency: "USD", accounts: [cash], cards: [card] };
const purchase = { entityId: "mara", bookEntityId: "mill", id: "oats", cardId: "blue", description: "Oats",
  amount: { kind: "exact", value: 19.99, minorUnits: 2, unit: "USD" } };
const vague = { kind: "vague", prose: "most of a week's wages", band: "heavy" };

test("three worker-validated bundles mount in dependency order with all six host slots", async () => {
  await using db = await openV5TestDb();
  await using pool = new BlueprintWorkerPool();
  await using supervisor = new KernelSupervisor();
  for (const bundle of bundles) {
    expect((await sdk.validateBlueprintBundle(bundle, pool, bundles)).valid).toBe(true);
    expect((await supervisor.dispatch(sdk.validateBlueprintOp, { bundle, peers: bundles })).valid).toBe(true);
    for (const { hostSlot, nodes, audiences } of bundle.viewSpecs) {
      expect(sdk.validateViewSpec({ hostSlot, nodes }, { audiences,
        verbAudience: name => bundle.verbs.find(v => v.name === name)?.audience }).errors).toEqual([]);
    }
  }
  await mount(db.sql, pool);
  const mounted = await sdk.readBlueprintMounts(db.sql, scope);
  expect(Object.fromEntries(sdk.topologicalRanks(mounted.map(m => m.bundle!).reverse())))
    .toEqual({ "calendar-culture": 0, orgs: 0, economy: 1 });
  expect(new Set(bundles.flatMap(b => b.viewSpecs.map(s => s.hostSlot)))).toEqual(new Set(sdk.VIEW_SPEC_HOST_SLOTS));
});

test("agendas, quorum, shared powers, reassignment and owner-confirmed retirement", async () => {
  await using db = await openV5TestDb();
  const { sql } = db;
  await using pool = new BlueprintWorkerPool();
  const { base, verb, tick, component, grants } = await mount(sql, pool);
  await verb(orgs, "found_org", charter);
  const agenda = async () => {
    const cut = await readCut(sql, scope);
    const [row] = await sql`SELECT title,payload_jsonb AS data FROM
      (${storyRevisions(sql, cut, { horizonId: "org:mill:agenda:water" })}) h WHERE NOT deleted LIMIT 1`;
    return row;
  };
  expect(await agenda()).toMatchObject({ title: charter.agendas[0].title, data: { orgId: "mill", active: true } });
  await tick([{ type: "orgs.agenda_shift", entityId: "mill", data: { agendas: [
    { ...charter.agendas[0], title: "Repair the weir" },
  ] } }]);
  expect((await agenda()).title).toBe("Repair the weir");
  await verb(orgs, "assign_seat", { ...seat, delegatedToEntityId: "fin", delegationUntilClockMs: mid });
  expect(await grants("mara")).toContain("org:mill:signatory");
  expect(await grants("fin")).toContain("org:mill:disburse");
  const check = { entityId: "fin", orgId: "mill", authority: "disburse" };
  expect((await verb(orgs, "check_authority", check)).output).toEqual({ authorized: true, delegated: true });
  expect((await verb(orgs, "check_authority", check, { clockMs: mid })).output).toMatchObject({ authorized: false });
  await verb(orgs, "assign_seat", { ...seat, seatId: "clerk" });
  const office = { entityId: seat.entityId, seatId: seat.seatId };
  expect((await verb(orgs, "assign_seat", { ...seat, holderEntityId: "lane" })).output)
    .toMatchObject({ holderEntityId: "lane", delegatedToEntityId: "fin", delegationUntilClockMs: mid });
  expect(await grants("fin")).toContain("org:mill:disburse");
  expect((await verb(orgs, "assign_seat", { ...office, delegationUntilClockMs: mid + 1 })).output)
    .toMatchObject({ delegatedToEntityId: "fin", delegationUntilClockMs: mid + 1 });
  await verb(orgs, "assign_seat", { ...office, removeDelegation: true });
  expect(await grants("fin")).toEqual([]);
  expect(await grants("mara")).toEqual(["org:mill:signatory", "org:mill:approve"]);
  expect(await component("lane", "memberStanding")).toMatchObject({ seats: [{ seatId: "chief", rank: 2 }] });
  for (const [status, votesFor, votesAgainst] of [["no_quorum", 1, 0], ["rejected", 1, 1], ["passed", 2, 1]] as const) {
    const motion = { entityId: "mill", title: "Approve repairs", votesFor, votesAgainst, motionId: status };
    expect((await verb(orgs, "record_motion", motion)).output)
      .toMatchObject({ status, quorumRequired: 2, ...(status === "passed" && { passedAtClockMs: start }) });
  }
  const close = { ...base, blueprintId: "orgs", verb: "wind_down_org", audience: "gm_steward" as const,
    args: { entityId: "mill", status: "winding_down" } };
  const pending = await sdk.invokeBlueprintVerb(sql, close, pool);
  if (pending.ok || !pending.pending) throw Error("Owner approval was not requested");
  expect(await grants("lane")).toContain("org:mill:signatory");
  await sql`UPDATE rpe_v5.rpe_pending_external_request SET status='approved' WHERE request_id=${pending.requestId}`;
  success(await sdk.invokeBlueprintVerb(sql, { ...close, approvalRequestId: pending.requestId }, pool));
  expect(await grants("lane")).toEqual([]);
  expect(await grants("mara")).toEqual([]);
  expect(await component("mill", "orgCharter")).toMatchObject({ status: "winding_down" });
});

test("authorized-user cards cannot bypass signatory powers, expiry, limits or reassignment", async () => {
  await using db = await openV5TestDb();
  await using pool = new BlueprintWorkerPool();
  const { verb, component } = await mount(db.sql, pool);
  await verb(orgs, "found_org", charter);
  await verb(economy, "set_opening_baseline", books);
  const spend = (entityId: string, clockMs = start) => verb(economy, "record_spend", { ...purchase, entityId }, { clockMs });
  await expect(spend("mara")).rejects.toThrow("authority");
  await expect(verb(economy, "record_spend", { ...purchase, amount: vague })).rejects.toThrow("authority");
  await verb(orgs, "assign_seat", { ...seat, delegatedToEntityId: "fin", delegationUntilClockMs: mid });
  await expect(spend("fin", mid)).rejects.toThrow("authority");
  const paid = await spend("mara");
  expect(paid.output).toMatchObject({ amountMinorUnits: 1999 });
  expect(await component("mill", "financialBook")).toMatchObject({
    accounts: [{ balanceMinorUnits: 48001 }, { kind: "expense", balanceMinorUnits: 1999 }],
    ledger: [{ debitAccountId: "spending", creditAccountId: "bank", amountMinorUnits: 1999 }],
    totals: { netWorthMinorUnits: 48001, equityMinorUnits: 48001 },
  });
  await expect(spend("mara")).rejects.toThrow("already");
  await expect(verb(economy, "record_spend", { ...purchase, amount: { ...purchase.amount, value: 50.01 } }))
    .rejects.toThrow("limit");
  const frozen = await verb(economy, "reconcile_account_group", { entityId: "mill", cards: [{ ...card, frozen: true }] });
  expect(frozen.salienceSignals.map(s => s.actorId)).toEqual(["mara", "fin"]);
  await expect(spend("fin")).rejects.toThrow("frozen");
  expect((await verb(orgs, "assign_seat", { ...seat, holderEntityId: "lane" }, { clockMs: mid })).output)
    .toMatchObject({ delegatedToEntityId: "fin", delegationUntilClockMs: mid });
  await expect(spend("fin", mid)).rejects.toThrow("authority");
  await expect(spend("mara")).rejects.toThrow("authority");
});

test("native vague estimates reach the wallet, pressure and receipt without changing any cents", async () => {
  await using db = await openV5TestDb();
  await using pool = new BlueprintWorkerPool();
  const { verb, component } = await mount(db.sql, pool);
  const entityId = "mara";
  const early = await verb(economy, "record_spend", { entityId: "fin", description: "Lodging", amount: vague });
  expect(early.wordedPreview).toContain(vague.prose);
  expect(await component("fin", "walletSummary")).toMatchObject({ liquidDisplay: "Uncounted", recentSpend: vague });
  await verb(economy, "set_opening_baseline", { entityId: "fin", currency: "coins", minorUnits: 0,
    accountId: "pouch", kind: "cash_wallet", balanceMinorUnits: 8 });
  expect(await component("fin", "financialBook")).toMatchObject({ vagueSpends: [{ amount: vague }], netWorthMinorUnits: 8 });
  await verb(economy, "set_opening_baseline", { entityId, currency: "USD", accounts: [{ ...cash, kind: "cash_wallet" }] });
  const args = { entityId, id: "fare", description: "Ferry", amount: vague };
  const result = await verb(economy, "record_spend", args);
  expect(result.wordedPreview).toContain(vague.prose);
  expect(result.salienceSignals).toEqual([{ actorId: entityId, blueprintId: "economy", emitterId: "financial_pressure", text: vague.prose }]);
  const wallet = await component(entityId, "walletSummary");
  expect(wallet).toMatchObject({ liquidDisplay: "500.00 USD", recentSpend: vague, acutePressure: vague.prose });
  expect(JSON.stringify([result.wordedPreview, wallet, result.output])).not.toMatch(/\$0\.00|NaN/);
  expect(await component(entityId, "financialBook")).toMatchObject({
    accounts: [{ balanceMinorUnits: 50000 }], ledger: [], vagueSpends: [{ id: "fare", amount: vague, clockMs: start }],
  });
  await expect(verb(economy, "record_spend", { ...args, amount: { ...purchase.amount, value: 0.001 } }))
    .rejects.toThrow("fraction");
  const negative = await verb(economy, "record_spend", { ...args, id: "supplies", amount: { ...purchase.amount, value: 500.01 } });
  expect(negative.salienceSignals).toMatchObject([{ actorId: entityId, text: "Account overdrawn" }]);
});

test("a second signature must cover this exact payment and remain valid at disbursement", async () => {
  await using db = await openV5TestDb();
  await using pool = new BlueprintWorkerPool();
  const { verb } = await mount(db.sql, pool);
  await verb(orgs, "found_org", { ...charter, signatoryThreshold: 2 });
  await verb(orgs, "assign_seat", seat);
  await verb(orgs, "assign_seat", { ...seat, holderEntityId: "fin", seatId: "clerk" });
  await verb(economy, "set_opening_baseline", books);
  const order = { ...purchase, motionId: "stock" };
  await expect(verb(economy, "record_spend", order)).rejects.toThrow("signatures");
  await verb(orgs, "record_motion", { entityId: "mill", motionId: "stock", title: "Buy winter feed",
    votesFor: 2, votesAgainst: 1, signatoryEntityIds: ["mara", "fin"],
    payment: { bookEntityId: "mill", accountId: "bank", amountMinorUnits: 1999, spendId: "oats" } });
  await expect(verb(economy, "record_spend", { ...order, id: "other" })).rejects.toThrow("signatures");
  expect((await verb(economy, "record_spend", order, { dryRun: true })).output).toMatchObject({ amountMinorUnits: 1999 });
  await verb(orgs, "assign_seat", { ...seat, holderEntityId: "lane", seatId: "clerk" });
  await expect(verb(economy, "record_spend", order)).rejects.toThrow("signatures");
});

const holdings = {
  whoseOf: { legalEntityId: "mill", presumedEntityId: "fin" }, heldInTrustFor: "mara",
  holdings: [{ entityId: "trust", orgType: "trust", name: "Valley Trust", stakes: [] },
    { entityId: "mill", orgType: "llc", parentOrgId: "trust", name: "Willow Mill",
      stakes: [{ holderEntityId: "trust", shareClass: "Common", shares: 50, percentBps: 10000 }] }],
  properties: [{ propertyId: "pasture", name: "West pasture", valueMinorUnits: 5000321,
    costMinorUnits: 30001, salvageMinorUnits: 1, usefulLifeYears: 3, serviceYear: 2026 }],
  leases: [{ leaseId: "grazing", propertyId: "pasture", kind: "agrarian", leasedTo: "lane",
    rentMinorUnits: 555, royaltyBps: 250, scheduleId: "payday_1_15" }],
};
test("batch recovery, evidenced adjustments, consolidation and fiscal close are cent-exact", async () => {
  await using db = await openV5TestDb();
  await using pool = new BlueprintWorkerPool();
  const { base, component, verb } = await mount(db.sql, pool);
  const entityId = "mill";
  const baseline = { ...books, holdingStructure: holdings, accounts: [cash,
    { accountId: "fund", kind: "trust_account", orgId: "trust", balanceMinorUnits: 3751 },
    { accountId: "debt", kind: "loan", balanceMinorUnits: 30000 },
    { accountId: "income", kind: "revenue", balanceMinorUnits: 52701 }] };
  const amendment = { entityId, reason: "Correct the deposit slip", originalRef: "slip-2", targetAccountId: "bank", deltaMinorUnits: -555 };
  const group = { entityId, balances: [{ accountId: "bank", balanceMinorUnits: 49446 }], expectedNetWorthMinorUnits: 5023518 };
  const close = { entityId, year: 2026, taxRateBps: 2500, sales: [{ proceedsMinorUnits: 1200, basisMinorUnits: 700 }] };
  const call = (verb: string, args: object) => ({ blueprintId: "economy", verb, args });
  const batch = { ...base, runId: "year-end", audience: "gm_steward" as const, approved: true, calls: [
    call("set_opening_baseline", baseline), call("amend_prior_ledger", amendment),
    call("reconcile_account_group", group), call("close_fiscal_year", close),
  ] };
  const result = await sdk.runBlueprintCodemodeBatch(db.sql, batch, pool);
  const data = result.map(r => success(r.result).output);
  expect(data).toMatchObject([
    { after: { netWorthMinorUnits: 5024072 }, balanced: true },
    { beforeMinorUnits: 50000, afterMinorUnits: 49445, applied: true },
    { before: { netWorthMinorUnits: 5023517 }, after: { netWorthMinorUnits: 5023518, equityMinorUnits: 5023518 }, balanced: true },
    { revenueMinorUnits: 52701, capitalGainsMinorUnits: 500, depreciationMinorUnits: 10000,
      taxableIncomeMinorUnits: 43201, taxLiabilityMinorUnits: 10800, netWorthMinorUnits: 5023518 },
  ]);
  expect(JSON.stringify(result)).not.toMatch(/paid_past_held|corrected_past_held/);
  const replay = await sdk.runBlueprintCodemodeBatch(db.sql, batch, pool);
  expect(replay.map(r => r.replayed)).toEqual([true, true, true, true]);
  expect((await verb(economy, "amend_prior_ledger", amendment)).output).toMatchObject({ applied: false });
  const before = await component("mill", "financialBook");
  await expect(verb(economy, "reconcile_account_group", { ...group, openingEquityOffsetMinorUnits: 0 })).rejects.toThrow("balance");
  expect(await component("mill", "financialBook")).toEqual(before);
  const physical = await readState(db.sql, await readCut(db.sql, scope), entityId);
  const rights = { whoseOf: { legalEntityId: "trust", presumedEntityId: "fin" }, heldInTrustFor: "mara", leasedTo: "lane" };
  await verb(economy, "transfer_ownership", { entityId, ...rights });
  expect(await component(entityId, "holdingStructure")).toMatchObject(rights);
  expect(await readState(db.sql, await readCut(db.sql, scope), entityId)).toEqual(physical);
});

test("local days, leap dates and a custom holiday move the payday without changing its key", async () => {
  await using db = await openV5TestDb();
  await using pool = new BlueprintWorkerPool();
  const { verb, component } = await mount(db.sql, pool);
  const entityId = "town";
  await verb(calendar, "configure_calendar", { entityId, kind: "gregorian", offsetMinutes: 120, dayStartMinutes: 60 });
  const leap = Date.UTC(2024, 1, 28, 23) + 0.25;
  expect((await verb(calendar, "project_date", { entityId, clockMs: leap })).output)
    .toMatchObject({ clockMs: leap, dateKey: "2024-02-29", weekday: "Thursday", nextPayday: "2024-03-01" });
  const day = 86400000;
  const config = { entityId, kind: "custom", eras: [{ name: "River", startYear: 87 }], epochYear: 90,
    months: [{ name: "Flood", days: 5, season: "Rain" }, { name: "Dust", days: 5, season: "Sun" }],
    weekLength: 3, weekdays: ["First", "Second", "Last"], workweekDays: [0, 1, 2],
    payCycle: "custom", payDays: [1, 4], payAdjustment: "next_workday", paydayEntityIds: [],
    festivals: [{ name: "Boat lights", month: 1, day: 1, holiday: true }],
    lunarCycleDays: 8, lunarAnchorClockMs: 0, astronomicalCycles: [{ name: "Comet", periodDays: 20, anchorClockMs: 0 }] };
  await verb(calendar, "configure_calendar", config, { clockMs: 9 * day });
  const projected = await verb(calendar, "project_date", { entityId, clockMs: 10 * day });
  expect(projected.output).toMatchObject({ era: "River", eraYear: 5, year: 91, month: 1, day: 1, workingDay: false,
    season: "Rain", lunarPhaseIndex: 2, cycles: [{ name: "Comet", fraction: 0.5 }], activeFestivals: ["Boat lights"],
    payPeriodKey: "0090-02-04", nextPayday: "0091-01-02", nextPeriodKey: "0091-01-01" });
  const advance = { entityId, fromClockMs: 9 * day, toClockMs: 13 * day };
  const preview = await verb(calendar, "advance_pay_period", advance, { approved: false });
  expect(preview.dryRun).toBe(true);
  expect(await component(entityId, "clockProjection")).toMatchObject({ clockMs: 9 * day });
  expect(preview.output).toMatchObject({ periodKeys: ["0091-01-01", "0091-01-04"] });
  expect((await verb(calendar, "advance_pay_period", advance)).output).toEqual(preview.output);
  expect(await component(entityId, "clockProjection")).toMatchObject({ payPeriodKey: "0091-01-04" });
});

test("the 1st and 15th settle once across calendar ticks, direct paydays, a CoW fork and all read panels", async () => {
  await using db = await openV5TestDb();
  const { sql } = db;
  await using pool = new BlueprintWorkerPool();
  const { verb, tick, component } = await mount(sql, pool);
  const entityId = "mara";
  const scheduleId = "payday_1_15";
  const due = { scheduleId, active: true };
  const config = { entityId: "town", kind: "gregorian", payCycle: "1st_and_15th", paydayEntityIds: [entityId],
    observerEntityIds: [entityId], festivals: [{ name: "Opening day", month: 3, day: 15 }] };
  await verb(calendar, "configure_calendar", config);
  expect((await verb(calendar, "project_date", { entityId, calendarEntityId: "town", clockMs: mid })).output)
    .toMatchObject({ dateKey: "2026-03-15", activeFestivals: ["Opening day"] });
  await verb(orgs, "found_org", charter);
  await verb(orgs, "assign_seat", seat);
  await verb(economy, "set_opening_baseline", { entityId, employment: "employed", currency: "USD", holdingStructure: holdings,
    accounts: [{ ...cash, balanceMinorUnits: 100 }, { accountId: "wages", kind: "revenue", balanceMinorUnits: 0 },
      { accountId: "cost", kind: "expense", balanceMinorUnits: 0 }],
    flows: [{ ...due, flowId: "pay", kind: "wage", payerAccountId: "wages", payeeAccountId: "bank", amountMinorUnits: 2000 },
      { ...due, flowId: "land", kind: "lease", leaseId: "grazing", productionMinorUnits: 1000,
        payerAccountId: "bank", payeeAccountId: "cost", amountMinorUnits: 580 },
      { ...due, flowId: "rent", kind: "rent", payerAccountId: "bank", payeeAccountId: "cost", amountMinorUnits: 4000 }] });
  const periodKey = "2026-03-15";
  const daily = { type: "onClockTick", entityId: "town", scheduleId: "calendar_day", periodKey };
  const payday = { type: "onClockTick", entityId, scheduleId, periodKey };
  const first = await tick([{ ...daily, periodKey: "2026-03-01" }], march);
  expect(first.hookOrder).toEqual(["calendar-culture.calendar_day", "economy.payday_tick"]);
  expect(first.salienceSignals).toMatchObject([{ actorId: entityId, emitterId: "financial_pressure", text: "Payment overdue" }]);
  const second = await tick([daily, payday, daily]);
  expect(second.hookOrder).toEqual(first.hookOrder);
  expect(await component("town", "clockProjection")).toMatchObject({ dateKey: periodKey, activeFestivals: ["Opening day"] });
  const prior = await component(entityId, "financialBook");
  expect(prior).toMatchObject({ accounts: [{ balanceMinorUnits: 2940 }, { balanceMinorUnits: 4000 }, { balanceMinorUnits: 1160 }],
    ledger: [{ amountMinorUnits: 2000 }, { amountMinorUnits: 580 }, { periodKey }, { periodKey }] });
  expect((await tick([daily, payday])).hookCalls).toBe(0);
  await createBranch(sql, { ...child, parentBranchId: "main", label: "Spring", rphSessionId: "spring" });
  const key = { blueprintId: "economy", scheduleId, entityId, periodKey };
  expect((await sdk.readBlueprintTick(sql, { ...child, ...key }))?.receiptId).toBe(second.receiptId);
  expect((await tick([payday], mid, child)).hookCalls).toBe(0);
  expect((await verb(economy, "run_payday_cycle", { entityId, periodKey })).output)
    .toMatchObject({ posted: [], skipped: ["pay", "land"], overdue: ["rent"], transferredMinorUnits: 0 });
  await verb(economy, "record_spend", { entityId, accountId: "bank", amount: vague, description: "Holiday meal" });
  expect(await component(entityId, "financialBook", child)).toEqual(prior);

  const viewerMembrane = { audiences: ["pov_actor", "gm_steward"] as sdk.BlueprintAudience[], veilState: "open" as const,
    povEntityId: entityId };
  // Release the only QuickJS worker before crossing the read plane.
  await pool[Symbol.asyncDispose]();
  const timings: Record<string, number> = {};
  for (const hostSlot of sdk.VIEW_SPEC_HOST_SLOTS) {
    const times: number[] = [];
    for (let i = 0; i < 11; i++) {
      const start = performance.now();
      const panels = await sdk.bindHostSlotViewSpecs(sql, { ...child, viewerMembrane, hostSlot, entityId });
      times.push(performance.now() - start);
      expect(panels.map(p => p.blueprintId)).toEqual(
        hostSlot === "cast.dossier.tab" ? ["economy", "orgs"] : hostSlot === "world.atlas.lens" ? ["calendar-culture"] :
          hostSlot === "play.pov.folio" ? ["calendar-culture", "economy"] : ["economy"]);
    }
    timings[hostSlot] = times.sort((a,b) => a-b)[5];
  }
  console.log("Inherited panel medians (ms)", timings);
  expect(Math.max(...Object.values(timings))).toBeLessThan(latencyLimit(5));
  const folio = await sdk.bindHostSlotViewSpecs(sql, { ...scope, viewerMembrane, entityId, hostSlot: "play.pov.folio" });
  expect(folio[1].nodes[0]).toMatchObject({ items: [{ value: "29.40 USD" }, { value: vague }] });
  for (const hostSlot of ["gm.desk.panel", "wiki.entity.infobox"] as const) {
    const rows = await sdk.bindHostSlotViewSpecs(sql, { ...scope, viewerMembrane, hostSlot, entityId: "mill" });
    expect(rows[0].blueprintId).toBe("orgs");
  }
  expect(await sdk.bindHostSlotViewSpecs(sql, { ...scope, hostSlot: "gm.desk.panel", entityId,
    viewerMembrane: { ...viewerMembrane, veilState: "down" } })).toEqual([]);
});

test("two custom schedules reaching the same account on the same date post independently and retry once", async () => {
  await using db = await openV5TestDb();
  await using pool = new BlueprintWorkerPool();
  const { verb, component, tick } = await mount(db.sql, pool);
  const entityId = "mara", schedules = ["weekly", "bonus"];
  const calendars = ["town", "mill"];
  await verb(economy, "set_opening_baseline", { entityId, currency:"USD",
    accounts:[cash,{accountId:"income",kind:"revenue",balanceMinorUnits:0}],
    flows:schedules.map(scheduleId=>({scheduleId,flowId:scheduleId,kind:"allowance",active:true,
      payerAccountId:"income",payeeAccountId:"bank",amountMinorUnits:250})) });
  for (const [i,id] of calendars.entries()) await verb(calendar, "configure_calendar", {
    entityId:id, kind:"gregorian", payCycle:"custom", payDays:[1], scheduleId:schedules[i], paydayEntityIds:[entityId],
  });
  const events = calendars.map(id=>({type:"onClockTick",entityId:id,scheduleId:"calendar_day",periodKey:"march"}));
  expect((await tick(events,march)).hookCalls).toBe(4);
  expect((await tick(events,march)).hookCalls).toBe(0);
  for (const scheduleId of schedules) {
    const key = { ...scope,blueprintId:"economy",entityId,scheduleId:"payday_1_15",periodKey:scheduleId+":2026-03-01" };
    expect(await sdk.readBlueprintTick(db.sql,key)).toBeDefined();
    expect((await verb(economy,"run_payday_cycle",{entityId,scheduleId,periodKey:"2026-03-01"})).output)
      .toMatchObject({posted:[],skipped:[scheduleId]});
  }
  expect(await component(entityId,"financialBook")).toMatchObject({accounts:[{balanceMinorUnits:50500},{balanceMinorUnits:500}]});
});

test("direct payday, scheduled retry and a baseline reset keep completed flow identities", async () => {
  await using db = await openV5TestDb();
  await using pool = new BlueprintWorkerPool();
  const { verb, tick, component } = await mount(db.sql, pool);
  const entityId = "mara", periodKey = "2026-03-15", scheduleId = "payday_1_15";
  const payment = { flowId: "installment", kind: "loan_payment", payerAccountId: "bank", payeeAccountId: "note",
    amountMinorUnits: 201, scheduleId, active: true };
  const baseline = { entityId, currency: "USD", accounts: [cash, { accountId: "note", kind: "note", balanceMinorUnits: 401 }],
    flows: [payment, { ...payment, flowId: "inactive", active: false }, { ...payment, flowId: "later", scheduleId: "yearly" }] };
  await verb(economy, "set_opening_baseline", baseline);
  const run = () => verb(economy, "run_payday_cycle", { entityId, periodKey }, { clockMs: mid });
  expect((await run()).output).toMatchObject({ posted: ["installment"], transferredMinorUnits: 201 });
  const paid = await component(entityId, "financialBook");
  expect(paid).toMatchObject({ netWorthMinorUnits: 49599, accounts: [{ balanceMinorUnits: 49799 }, { balanceMinorUnits: 200 }] });
  const event = { type: "onClockTick", entityId, scheduleId, periodKey };
  expect((await tick([event])).hookCalls).toBe(1);
  expect((await tick([event])).hookCalls).toBe(0);
  expect(await component(entityId, "financialBook")).toEqual(paid);
  await verb(economy, "set_opening_baseline", baseline);
  expect((await run()).output).toMatchObject({ posted: [], skipped: ["installment"], transferredMinorUnits: 0 });
  expect(await component(entityId, "financialBook")).toMatchObject({ accounts: [cash, { balanceMinorUnits: 401 }] });
});
