// Businesses (DESIGN §26.2): a business is a party with its own accounts and books. A purchase at a
// place it trades at pays it, with sales tax collected and remitted monthly; walk-in customers from
// outside the world bring it takings on its trading days; it pays its suppliers monthly for what it
// sold; it issues invoices, paid as flows, that go late with a fee; it pays its staff (`employment`)
// and its expenses (flows its owners set up); and it pays its owners by draws, or distributions by
// share, as a trust pays its beneficiaries a stated amount by share (§29.7). Its net worth counts
// what its customers owe it and what it owes (§27.10). Every money movement here goes through the
// foundation's flows and postings.

import { say } from "../../../shared/lines";
import type { JsonObject, JsonValue } from "../../../shared/json";
import type { EntityId } from "../../../shared/ids";
import type { LedgerEvent, PackEvent, PostingLine } from "../../../shared/ledger";
import type { EntityDef, FieldDef, WorldDoc } from "../../../shared/world";
import { DEFAULT_ACCOUNT_PRODUCT, INVOICE_STATES, ownersIn, type AlertLine, type BusinessView, type Flow, type FlowSchedule, type Invoice, type InvoiceState, type JournalLine, type OwnerLine } from "../../../shared/finance";
import { pointerOf } from "../../../shared/json-patch";
import type { LintIssue } from "../../../shared/lint";
import { hashParts } from "../../../shared/hash";
import { calendarOf, clockAt, clockOfLocal, dateAt, dayIndexOf, formatClock, MINUTES_PER_DAY } from "../../../engine/calendar";
import { chatWorld } from "../../../engine/holidays";
import { labelOf, numOf, objOf, optionalQuery, optionalService, own, sliceOf, sliceRecord, strOf } from "../../../engine/pack-kit";
import { passMemo } from "../../../engine/read-pass";
import type { EffectContext, EventTypeDef, ReadContext, Rejection, SlotInfo } from "../../../engine/registry";
import type { Registry } from "../../../engine/registry-impl";
import type { Rng } from "../../../engine/rng";
import { isGone, kindIs, placeOfEntity, placeWithin } from "../../../engine/scope";
import type { WorldState } from "../../../engine/state";
import { addToBooks, addToPayables, businessBooks, firstBookedMonth, monthBook, monthOf, monthsBetween, operatingAccount, owedOf, payablesOf } from "./books";
import { UNBOOK, UNBOOK_EVENT, unbooking } from "./unbook";
import { allJobs, jobBlocks, payrollProblem, staffViews, type Job } from "./employment";
import { businessAt, businessIds, orgTypeOf, placesOf, tradingDays, windingUpSince } from "../../../engine/org";
import type { FinanceApi, FinanceRegistry, FlowPosting } from "./module";
import type { CycleTask } from "./cycle";
import { hiddenFrom, managesParty, shownLabel, unpricedCap } from "./model";
import { actAs, moneyWords } from "./acting";
import { corporateTax, salesTaxAccount, salesTaxOn, salesTaxPct, structureOf, taxExempt, taxRegionOf } from "./taxes";
import { trustDistribution } from "./gains";

/** The foundation's invoice kind (`kinds.ts`): one invoice a business issued. */
export const INVOICE_KIND = "invoice";

/** What the work module adds to the foundation's `business` kind. */
const BUSINESS_FIELDS: Record<string, FieldDef> = {
  daily_sales: { type: "money", label: "Walk-in takings a trading day", min: 0, domain: "money", level: 3 },
  sales_spread_pct: { type: "number", label: "Takings vary by up to ± %", min: 0, max: 100, default: 30, domain: "money", level: 3 },
  trading_days: { type: "list", of: "number", label: "Trading days (0 is Sunday)", domain: "money", level: 3 },
};

/** Net terms on an invoice when its business sets none. */
const INVOICE_DAYS = 30;
/** A late invoice takes its fee again for every this many days it stays unpaid. */
const LATE_FEE_EVERY = 30;
/** When the day's walk-in takings are counted, local time. */
const CLOSING = "17:00";
/** Recent sales kept per business, for its dashboard. */
const SALES_KEPT = 20;

function reject(code: string, reason: string): Rejection {
  return { code, reason };
}

function str(e: PackEvent, k: string): string {
  return typeof e.data[k] === "string" ? (e.data[k] as string) : "";
}

/** Bookkeeping in the same unit as a payment: one group, so a view that drops the payment drops it too. */
function unit(events: readonly LedgerEvent[], extra: readonly LedgerEvent[]): LedgerEvent[] {
  const all = [...events, ...extra];
  if (all.length < 2) return all;
  const group = events.find((e) => e.group)?.group ?? `work:${hashParts(JSON.stringify(all)).slice(0, 10)}`;
  return all.map((e) => ({ ...e, group }));
}

// ---------------------------------------------------------------- reading businesses

export function isBusiness(ctx: Pick<ReadContext, "registry" | "world" | "state">, id: EntityId): boolean {
  const e = own(ctx.state.entities, id);
  return !!e && !isGone(ctx.state, id) && kindIs(ctx.registry, ctx.world, e.kind, "business");
}

/** The share of a sale a business keeps, percent; the rest is the cost of the goods. All of it when no margin is set. */
function marginOf(state: Readonly<WorldState>, business: EntityId): number {
  return Math.min(100, Math.max(0, numOf(own(state.entities, business)?.fields.margin_pct, 100)));
}

// ---------------------------------------------------------------- sales

/**
 * `economy.sale`: a sale a business made, booked: its price, the tax it collected (owed until it is
 * remitted), the cost of the goods (owed to its suppliers until they are paid), and the line on its
 * dashboard. Its posting travels beside it in one unit.
 */
export const SALE: EventTypeDef<PackEvent> = {
  type: "economy.sale",
  validate: (e, ctx) => (own(ctx.state.entities, str(e, "business")) && typeof e.data.cents === "number" ? null : reject("bad_event", say("why_a_sale_needs_its_business_and_price"))),
  apply: (e, state, ctx) => {
    const business = str(e, "business");
    const cents = numOf(e.data.cents);
    const tax = numOf(e.data.tax);
    const cogs = numOf(e.data.cogs);
    const at = typeof e.data.at === "number" ? e.data.at : state.clock;
    addToBooks(state, business, monthOf(ctx.world, at), { sales: cents, cogs, tax_collected: tax, takings: numOf(e.data.takings) });
    addToPayables(state, business, { sales_tax: tax, suppliers: cogs });
    const sales = sliceRecord(state, "economy", "sales");
    const list = Array.isArray(own(sales, business)) ? (own(sales, business) as JsonValue[]) : [];
    sales[business] = [...list.slice(-(SALES_KEPT - 1)), { at, cents, tax, memo: str(e, "memo"), payer: str(e, "payer"), category: str(e, "category") }];
  },
  // The book of a sale is the GM's line; the player reads its posting.
  describe: (e, ctx, viewer) => (viewer ? "" : str(e, "payer") === "" ? say("business_sale_walkin", { business: labelOf(ctx, str(e, "business")) }) : say("business_sale", { business: labelOf(ctx, str(e, "business")), memo: str(e, "memo"), payer: labelOf(ctx, str(e, "payer")) })),
};

/** `economy.remit`: a business paid what it owed its suppliers, or the sales tax it collected. */
export const REMIT: EventTypeDef<PackEvent> = {
  type: "economy.remit",
  validate: (e, ctx) => (own(ctx.state.entities, str(e, "business")) && (e.data.what === "sales_tax" || e.data.what === "suppliers") ? null : reject("bad_event", say("why_a_remittance_needs_its_business_and_what"))),
  apply: (e, state, ctx) => {
    const business = str(e, "business");
    const cents = numOf(e.data.cents);
    if (e.data.what === "sales_tax") {
      const at = typeof e.data.at === "number" ? e.data.at : state.clock;
      addToPayables(state, business, { sales_tax: -cents });
      addToBooks(state, business, monthOf(ctx.world, at), { tax_remitted: cents });
    } else addToPayables(state, business, { suppliers: -cents });
  },
  describe: (e, ctx, viewer) => (viewer ? "" : say(e.data.what === "sales_tax" ? "business_remit_tax" : "business_remit_suppliers", { business: labelOf(ctx, str(e, "business")) })),
};

/** Commission on a sale for each commission job at the business whose worker is `working`, split evenly. */
function commissions(ctx: ReadContext, business: EntityId, cents: number, working: (job: Job) => boolean): LedgerEvent[] {
  const jobs = allJobs(ctx).filter((j) => j.business === business && j.status === "active" && (j.commissionPct > 0 || j.basis === "commission") && working(j));
  if (jobs.length === 0 || cents <= 0) return [];
  const each = Math.floor(cents / jobs.length);
  return jobs.map((j, i) => ({ type: "economy.commission", data: { job: j.id, cents: i === 0 ? cents - each * (jobs.length - 1) : each, since: numOf(objOf(own(objOf(sliceOf(ctx.state, "economy").payroll), j.id)).through) } }));
}

/**
 * The sale hook (DESIGN §26.2, §26.3): a purchase at a place a business trades at pays the business,
 * into its operating account, with the sales tax it collects on top; anywhere else the tax goes
 * straight to the region's tax authority. Sales tax runs at the payer's level; a business below the
 * level it runs at neither collects nor remits it, so its customer's tax goes to the region too. A
 * financed purchase is taxed on its whole price (`price`), the business booking what it was paid.
 */
function saleTerms(ctx: ReadContext, api: FinanceApi, sale: { payer: EntityId; place: string | null; category: string; cents: number; price?: number; item: string }) {
  const seller = businessAt(ctx, sale.place);
  const business = seller !== null && seller !== sale.payer ? seller : null;
  const collects = business === null || own(ctx.state.entities, business)?.fields.collects_sales_tax !== false;
  const taxed = collects && api.feature(ctx, sale.payer, "sales_tax") && !taxExempt(ctx, sale.place, sale.category);
  const tax = taxed ? salesTaxOn(sale.price ?? sale.cents, salesTaxPct(ctx, sale.place)) : 0;
  const authority = salesTaxAccount(api, taxRegionOf(ctx, sale.place));
  if (!business) return tax > 0 ? { tax, taxAccount: authority } : null;
  const deposit = operatingAccount(api, ctx, business);
  const held = deposit !== null && api.feature(ctx, business, "sales_tax") ? tax : 0;
  const cogs = Math.round((sale.cents * (100 - marginOf(ctx.state, business))) / 100);
  const here = (j: Job): boolean => j.workplaces.some((w) => placeWithin(ctx.world, placeOfEntity(ctx.state, j.worker), w));
  const extra: LedgerEvent[] = [{ type: "economy.sale", data: { business, cents: sale.cents, tax: held, cogs, takings: deposit ? sale.cents + held : 0, payer: sale.payer, memo: sale.item, category: sale.category } }, ...commissions(ctx, business, sale.cents, here)];
  return { seller: business, ...(deposit ? { deposit } : {}), tax, taxAccount: held > 0 && deposit ? deposit : authority, extra };
}

/**
 * Walk-in takings: a business with `daily_sales` takes that much, give or take its spread, from
 * customers outside the world at closing on each trading day, with the tax they pay on top (at the
 * business's own level). Its commission staff who worked that day share the commission.
 */
function walkInFlow(ctx: ReadContext, api: FinanceApi, business: EntityId): Flow | null {
  // A company winding up takes no more walk-in custom (ORG-SPEC §3.13).
  if (windingUpSince(ctx.state, business) !== null) return null;
  const daily = numOf(own(ctx.state.entities, business)?.fields.daily_sales);
  const deposit = operatingAccount(api, ctx, business);
  if (daily <= 0 || !deposit) return null;
  const closed = chatWorld(ctx).calendar.holidays.filter((h) => h.dayOff).map((h) => h.id);
  return { id: `walkin:${business}`, label: say("flow_label_walk_in_takings"), kind: "income", from: say("party_walk_in_customers"), to: deposit, amount: { provider: "walk_in_sales", args: { business } }, schedule: { every: "week", weekdays: tradingDays(ctx.state, business), at: CLOSING, roll: "none", ...(closed.length > 0 ? { except: closed } : {}) }, shortfall: "skip", category: "sales", link: business, status: "active", source: "business" };
}

function walkInPosting(ctx: ReadContext, api: FinanceApi, business: EntityId, at: number, rng: Rng): FlowPosting | null {
  const e = own(ctx.state.entities, business);
  const deposit = operatingAccount(api, ctx, business);
  const daily = numOf(e?.fields.daily_sales);
  if (!e || !deposit || daily <= 0) return null;
  const spread = Math.min(100, Math.max(0, numOf(e.fields.sales_spread_pct, 30))) / 100;
  // A day's takings: triangular around the typical, so most days are near it.
  const cents = Math.max(0, Math.round(daily * (1 + spread * (rng.next() + rng.next() - 1))));
  if (cents === 0) return null;
  const place = placesOf(ctx, business)[0] ?? null;
  const collects = e.fields.collects_sales_tax !== false;
  const tax = collects && api.feature(ctx, business, "sales_tax") ? salesTaxOn(cents, salesTaxPct(ctx, place)) : 0;
  const cal = calendarOf(ctx.world);
  const day = dateAt(cal, at).dayIndex;
  const worked = (j: Job): boolean => jobBlocks(ctx, j, clockAt(cal, day, 0), clockAt(cal, day + 1, 0)).length > 0;
  const lines: PostingLine[] = [
    { account: api.outside(`customers:${business}`), amount: -(cents + tax) },
    { account: deposit, amount: cents + tax },
  ];
  const extra: LedgerEvent[] = [{ type: "economy.sale", data: { business, cents, tax, cogs: Math.round((cents * (100 - marginOf(ctx.state, business))) / 100), takings: 0, payer: "", memo: say("memo_walk_in_customers"), category: "sales", walkin: true, at } }, ...commissions(ctx, business, cents, worked)];
  return { cents: cents + tax, lines, memo: say("memo_walk_in_takings"), kind: "sale", category: "sales", extra };
}

/** The monthly payments that settle a business's payables: its suppliers on the 10th, the sales tax it collected on the 20th. */
function settleFlows(ctx: ReadContext, api: FinanceApi, business: EntityId): Flow[] {
  const deposit = operatingAccount(api, ctx, business);
  if (!deposit) return [];
  const out: Flow[] = [];
  // A stream's own margin can leave it owing its suppliers even where its own `margin_pct` keeps everything.
  if (marginOf(ctx.state, business) < 100 || payablesOf(ctx.state, business).suppliers > 0) out.push({ id: `suppliers:${business}`, label: say("flow_label_suppliers"), kind: "bill", from: deposit, to: say("party_suppliers"), amount: { provider: "settle", args: { business, what: "suppliers" } }, schedule: { every: "month", days: [10], roll: "after" }, shortfall: "skip", category: "cogs", link: business, status: "active", source: "business" });
  // The tax is paid to its region's authority, which the flow names as the account its posting pays.
  if (own(ctx.state.entities, business)?.fields.collects_sales_tax !== false) out.push({ id: `salestax:${business}`, label: say("flow_label_sales_tax"), kind: "tax", from: deposit, to: `tax:sales:${taxRegionOf(ctx, placesOf(ctx, business)[0] ?? null)}`, amount: { provider: "settle", args: { business, what: "sales_tax" } }, schedule: { every: "month", days: [20], roll: "after" }, shortfall: "skip", category: "sales_tax", link: business, status: "active", source: "business" });
  return out;
}

export function settlePosting(ctx: ReadContext, api: FinanceApi, business: EntityId, what: "suppliers" | "sales_tax", at?: number): FlowPosting | null {
  const deposit = operatingAccount(api, ctx, business);
  const cents = payablesOf(ctx.state, business)[what];
  if (!deposit || cents <= 0) return null;
  const to = what === "sales_tax" ? salesTaxAccount(api, taxRegionOf(ctx, placesOf(ctx, business)[0] ?? null)) : api.outside(`suppliers:${business}`);
  return { cents, lines: [{ account: deposit, amount: -cents }, { account: to, amount: cents }], memo: what === "sales_tax" ? say("memo_sales_tax") : say("memo_suppliers"), kind: "payment", category: what === "sales_tax" ? "sales_tax" : "cogs", extra: [{ type: "economy.remit", data: { business, what, cents, ...(at !== undefined ? { at } : {}) } }] };
}

// ---------------------------------------------------------------- invoices

export interface InvoiceRec extends Invoice {
  /** The customer when they are a party in the world. */
  party: EntityId | null;
  paid: number;
  late_fee: number;
  /** What is still to pay, late fees included. */
  left: number;
  fees: number;
}

/** A date field as a clock reading: a number as it is, a `YYYY-MM-DD[THH:MM]` as its local time. */
function clockOf(ctx: Pick<ReadContext, "world">, v: JsonValue | undefined): number | null {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v !== "string" || v === "") return null;
  try {
    return clockOfLocal(calendarOf(ctx.world), v);
  } catch {
    return null;
  }
}

export function readInvoice(ctx: Pick<ReadContext, "registry" | "world" | "state">, id: EntityId): InvoiceRec | null {
  const e = own(ctx.state.entities, id);
  if (!e || isGone(ctx.state, id) || !kindIs(ctx.registry, ctx.world, e.kind, INVOICE_KIND)) return null;
  const f = e.fields;
  const business = strOf(f.business);
  const customer = strOf(f.customer);
  const issued = clockOf(ctx, f.issued) ?? 0;
  const cal = calendarOf(ctx.world);
  // Due on the day it names: payments run that morning, and it is late once the day is over.
  const due = clockAt(cal, dateAt(cal, clockOf(ctx, f.due) ?? issued + INVOICE_DAYS * MINUTES_PER_DAY).dayIndex, 0);
  const state: InvoiceState = (INVOICE_STATES as readonly string[]).includes(strOf(f.state)) ? (strOf(f.state) as InvoiceState) : "open";
  const cents = Math.max(0, Math.round(numOf(f.cents)));
  const lateFee = Math.max(0, Math.round(numOf(f.late_fee)));
  const paid = Math.max(0, Math.round(numOf(f.paid)));
  const party = customer !== "" && own(ctx.state.entities, customer) && !isGone(ctx.state, customer) ? customer : null;
  return { id, business, customer, party, cents, memo: strOf(f.memo, say("memo_invoice")), issued, due, state, paid, late_fee: lateFee, left: state === "open" || state === "late" ? Math.max(0, cents + lateFee - paid) : 0, fees: Math.round(numOf(f.fees)) };
}

export function invoiceIds(ctx: Pick<ReadContext, "registry" | "world" | "state">): EntityId[] {
  return Object.keys(ctx.state.entities)
    .filter((id) => kindIs(ctx.registry, ctx.world, own(ctx.state.entities, id)?.kind ?? "", INVOICE_KIND) && !isGone(ctx.state, id))
    .sort();
}

function allInvoices(ctx: Pick<ReadContext, "registry" | "world" | "state">): InvoiceRec[] {
  return invoiceIds(ctx).flatMap((id) => readInvoice(ctx, id) ?? []);
}

/**
 * `economy.invoice_paid`: an invoice paid, booked: revenue for the business that issued it, and a
 * bill paid for a business it was billed to. The invoice's own state changes are plain field sets
 * beside it in the unit.
 */
export const INVOICE_PAID: EventTypeDef<PackEvent> = {
  type: "economy.invoice_paid",
  validate: (e, ctx) => (own(ctx.state.entities, str(e, "invoice")) && typeof e.data.cents === "number" ? null : reject("bad_event", say("why_an_invoice_payment_needs_its_invoice_and"))),
  apply: (e, state, ctx) => {
    const at = typeof e.data.at === "number" ? e.data.at : state.clock;
    const month = monthOf(ctx.world, at);
    const cents = numOf(e.data.cents);
    if (own(state.entities, str(e, "business"))) addToBooks(state, str(e, "business"), month, { invoices: cents });
    const customer = str(e, "customer");
    if (own(state.entities, customer) && kindIs(ctx.registry, ctx.world, own(state.entities, customer)?.kind ?? "", "business")) addToBooks(state, customer, month, { bills: cents });
  },
  describe: (e, ctx, viewer) => (viewer ? "" : say("business_invoice_paid", { business: labelOf(ctx, str(e, "business")), customer: own(ctx.state.entities, str(e, "customer")) ? labelOf(ctx, str(e, "customer")) : str(e, "customer") })),
  // What it booked comes off the month it was paid in: the business's invoices, and the customer's bills where it keeps books.
  reverse: (e, before, now) => {
    const business = str(e, "business");
    const customer = str(e, "customer");
    const kept = objOf(sliceOf(now, "economy").books);
    const books = [...(own(now.entities, business) ? [{ business, entries: { invoices: numOf(e.data.cents) } }] : []), ...(own(now.entities, customer) && own(kept, customer) !== undefined ? [{ business: customer, entries: { bills: numOf(e.data.cents) } }] : [])];
    return books.length === 0 ? [] : [{ type: UNBOOK, data: unbooking({ at: before.clock, books }) }];
  },
};

/** The events that mark an invoice paid in full with a payment of `cents`, and book it. */
export function invoiceSettled(inv: InvoiceRec, cents: number, at?: number): LedgerEvent[] {
  return [
    { type: "set", entity: inv.id, field: "paid", value: inv.paid + cents },
    { type: "set", entity: inv.id, field: "state", value: "paid" },
    { type: "economy.invoice_paid", data: { invoice: inv.id, business: inv.business, customer: inv.customer, cents, ...(at !== undefined ? { at } : {}) } },
  ];
}

function dateText(ctx: Pick<ReadContext, "world">, day: number): string {
  const d = dateAt(calendarOf(ctx.world), clockAt(calendarOf(ctx.world), day, 0));
  return `${String(d.year).padStart(4, "0")}-${String(d.month).padStart(2, "0")}-${String(d.day).padStart(2, "0")}`;
}

/**
 * An unpaid invoice's payment as a flow: from its customer (as a bill: from an account, never wallet
 * cash), on its due date and every week after until it is paid. A customer outside the world pays on
 * the due date; one in the world pays when their money covers it.
 */
function invoiceFlow(ctx: ReadContext, api: FinanceApi, inv: InvoiceRec): Flow | null {
  if (inv.left <= 0 || !isBusiness(ctx, inv.business)) return null;
  const cal = calendarOf(ctx.world);
  const day = dateAt(cal, inv.due).dayIndex;
  return {
    id: `invoice:${inv.id}`,
    label: say("flow_label_invoice_memo", { memo: inv.memo }),
    kind: "invoice",
    from: inv.party ?? inv.customer,
    to: operatingAccount(api, ctx, inv.business) ?? inv.business,
    amount: { provider: "invoice", args: { invoice: inv.id } },
    schedule: { every: "week", weekdays: [dateAt(cal, inv.due).weekday], roll: "none" },
    start: dateText(ctx, day),
    shortfall: "skip",
    category: "invoice",
    link: inv.id,
    status: "active",
    method: "account",
    source: "invoice",
  };
}

/**
 * Late invoices (Money 3+, at the issuing business's level): an invoice not paid by the end of its
 * due day goes late and takes the business's late fee at midnight of the next day, then the fee
 * again at midnight for every 30 days more it stays unpaid. Each runs at its own instant so
 * passing a span in pieces matches passing it whole.
 */
function lateInvoiceTasks(slot: SlotInfo, ctx: ReadContext, api: FinanceApi): CycleTask[] {
  const tasks: CycleTask[] = [];
  const cal = calendarOf(ctx.world);
  const today = dateAt(cal, slot.end).dayIndex;
  for (const inv of allInvoices(ctx)) {
    if (inv.left <= 0 || !isBusiness(ctx, inv.business) || ctx.levelOf(inv.business, "money") < 3) continue;
    const dueDay = dateAt(cal, inv.due).dayIndex;
    const daysLate = today - dueDay;
    if (daysLate < 1) continue;
    const owed = 1 + Math.floor((daysLate - 1) / LATE_FEE_EVERY);
    const pct = numOf(own(ctx.state.entities, inv.business)?.fields.late_fee_pct);
    const fees = pct > 0 ? owed : inv.fees;
    if (inv.state === "late" && fees <= inv.fees) continue;
    const feeDay = dueDay + 1 + (pct > 0 ? Math.max(0, owed - 1) * LATE_FEE_EVERY : 0);
    const at = clockAt(cal, feeDay, 0);
    const days = Math.max(1, feeDay - dueDay);
    tasks.push({
      at,
      rank: 0,
      key: `invoice_late:${inv.id}:${fees}`,
      run: (r) => {
        const cur = readInvoice(r.ctx, inv.id);
        if (!cur || cur.left <= 0) return;
        const curPct = numOf(own(r.ctx.state.entities, cur.business)?.fields.late_fee_pct);
        const targetFees = curPct > 0 ? owed : cur.fees;
        if (cur.state === "late" && targetFees <= cur.fees) return;
        const fee = curPct > 0 ? Math.round((cur.cents * curPct * (targetFees - cur.fees)) / 100) : 0;
        const out: LedgerEvent[] = [];
        if (cur.state !== "late") out.push({ type: "set", entity: cur.id, field: "state", value: "late" });
        if (targetFees > cur.fees) out.push({ type: "set", entity: cur.id, field: "fees", value: targetFees }, ...(fee > 0 ? [{ type: "set" as const, entity: cur.id, field: "late_fee", value: cur.late_fee + fee }] : []));
        const amount = api.money(r.ctx, cur.left + fee);
        const reader = (party: EntityId): EntityId | null => (party === r.ctx.world.pov ? party : null);
        if (cur.party) out.push(...api.note(r.ctx, cur.party, "bill", "invoice_late", { memo: cur.memo, business: shownName(r.ctx, reader(cur.party), cur.business, ""), days, ...(days === 1 ? { one: true } : {}), amount }, at));
        for (const o of api.ownersOf(r.ctx.state, cur.business)) if (o.role === "owner" || o.role === "joint") out.push(...api.note(r.ctx, o.party, "bill", "invoice_late_owner", { memo: cur.memo, customer: cur.party ? shownName(r.ctx, reader(o.party), cur.party, "") : cur.customer, days, ...(days === 1 ? { one: true } : {}), amount }, at));
        r.emit(out);
      },
    });
  }
  return tasks;
}

function issueInvoice(ctx: EffectContext, api: FinanceApi, args: Record<string, JsonValue>): LedgerEvent[] | Rejection {
  const business = strOf(args.business);
  if (!isBusiness(ctx, business)) return reject("missing_entity", say("why_no_business_business", { business: labelOf(ctx, business) }));
  const by = strOf(args.by);
  const customer = strOf(args.customer) || strOf(args.customer_name).trim();
  const cents = typeof args.cents === "number" ? Math.round(args.cents) : NaN;
  // Sent by someone who may bill for the business (`money.invoice`, ORG-SPEC §3.6), and told in its History.
  return actAs(ctx, { by, party: business, power: "money.invoice", line: () => say("org_log_sent_customer_an_invoice_for_cents", { customer: labelOf(ctx, customer), cents: moneyWords(ctx, cents) }), names: [customer] }, () => {
    if (customer === "" || customer === business) return reject("bad_party", say("why_an_invoice_needs_someone_to_bill"));
    // A business the manager runs for others can't be billed by one that is theirs, nor by one whose till they hold a card on: its money would pay them (DESIGN §25.1).
    if (by !== "" && customer !== by && managesParty(ctx.state, customer, by) && api.paysFor(ctx, by, business, customer, operatingAccount(api, ctx, business) ?? undefined)) return reject("not_owner", say("why_pov_runs_customer_for_others_so_cant", { pov: shownLabel(ctx, ctx.world.pov, by), customer: shownLabel(ctx, ctx.world.pov, customer), business: shownLabel(ctx, ctx.world.pov, business) }));
    if (!(cents > 0)) return reject("bad_amount", say("why_an_invoice_needs_an_amount"));
    // A customer outside the world pays what it is billed from money nobody in the world had, so what a
    // business bills such customers in a month is bounded by the world's cap on prices nothing lists.
    if (!own(ctx.state.entities, customer)) {
      const cap = unpricedCap(ctx.world);
      const month = monthOf(ctx.world, ctx.state.clock);
      const billed = allInvoices(ctx)
        .filter((i) => i.business === business && i.party === null && i.state !== "void" && monthOf(ctx.world, i.issued) === month)
        .reduce((a, i) => a + i.cents, 0);
      if (billed + cents > cap) return reject("over_cap", say("why_business_can_bill_customers_outside_the_world", { business: labelOf(ctx, business), cap: api.money(ctx, cap), billed: api.money(ctx, billed) }));
    }
    const days = typeof args.days === "number" && args.days >= 0 ? Math.round(args.days) : Math.round(numOf(own(ctx.state.entities, business)?.fields.invoice_days, INVOICE_DAYS));
    const cal = calendarOf(ctx.world);
    const due = dateText(ctx, dateAt(cal, ctx.state.clock).dayIndex + days);
    const memo = strOf(args.memo).trim() || say("memo_business_invoice", { business: labelOf(ctx, business) });
    const id = `invoice:${hashParts(ctx.rng.seed, "invoice", business, customer, String(ctx.state.clock), String(cents)).slice(0, 10)}`;
    const entity: EntityDef = { id, kind: INVOICE_KIND, name: memo, tier: "background", fields: { business, customer, cents, memo, issued: ctx.state.clock, due, state: "open", paid: 0, late_fee: 0, fees: 0 }, relations: [] };
    return [{ type: "spawn", entity }];
  });
}

function payInvoice(ctx: EffectContext, api: FinanceApi, args: Record<string, JsonValue>): LedgerEvent[] | Rejection {
  const inv = readInvoice(ctx, strOf(args.invoice));
  if (!inv) return reject("missing_entity", say("why_no_invoice_invoice", { invoice: labelOf(ctx, strOf(args.invoice)) }));
  if (inv.left <= 0) return reject("settled", say("why_memo_is_voidpaid", { memo: inv.memo, void: inv.state === "void" }));
  const by = strOf(args.by);
  const payer = inv.party ?? inv.customer;
  // Paid by its customer, or for an organization billed by someone who may spend for it (`money.spend`, ORG-SPEC §3.6); the fiduciary rule is `paysFor`'s, in its words.
  if (by !== "" && by !== inv.party && !(inv.party && orgTypeOf(ctx, inv.party) !== null)) return reject("not_customer", say("why_by_isnt_billed_for_memo", { by: labelOf(ctx, by), memo: inv.memo }));
  const deposit = operatingAccount(api, ctx, inv.business);
  return actAs(ctx, { by, party: inv.party ?? payer, power: "money.spend", amount: inv.left, line: () => say("org_log_paid_business_s_invoice_for_left", { business: labelOf(ctx, inv.business), left: moneyWords(ctx, inv.left) }), names: [inv.business] }, () => {
    if (by !== "" && inv.party && by !== inv.party && api.paysFor(ctx, by, inv.business, inv.party, deposit ?? undefined)) return reject("not_owner", say("why_party_pays_for_itself_not_for_pov", { party: shownLabel(ctx, ctx.world.pov, inv.party), pov: shownLabel(ctx, ctx.world.pov, by) }));
    const paid = inv.party ? api.pay(ctx, { from: inv.party, to: inv.business, cents: inv.left, memo: say("memo_invoice_memo", { memo: inv.memo }), kind: "payment", category: "invoice", method: "account", ...(deposit ? { deposit } : {}) }) : api.post(ctx, [{ account: api.outside(`customer:${payer}`), amount: -inv.left }, { account: deposit ?? api.outside(inv.business), amount: inv.left }], { memo: say("memo_invoice_memo", { memo: inv.memo }), kind: "payment", category: "invoice", payer });
    if (!Array.isArray(paid)) return paid;
    return unit(paid, invoiceSettled(inv, inv.left));
  });
}

function voidInvoice(ctx: EffectContext, api: FinanceApi, args: Record<string, JsonValue>): LedgerEvent[] | Rejection {
  const inv = readInvoice(ctx, strOf(args.invoice));
  if (!inv) return reject("missing_entity", say("why_no_invoice_invoice", { invoice: labelOf(ctx, strOf(args.invoice)) }));
  // Voided by someone who may bill for the business that sent it (`money.invoice`).
  return actAs(ctx, { by: strOf(args.by), party: inv.business, power: "money.invoice", line: () => say("org_log_voided_the_invoice_to_customer_for_cents", { customer: labelOf(ctx, inv.customer), cents: moneyWords(ctx, inv.cents) }), names: [inv.customer] }, () => {
    if (inv.state === "paid" || inv.state === "void") return reject("settled", say("why_name_is_already_to", { name: inv.memo, to: inv.state }));
    return [{ type: "set", entity: inv.id, field: "state", value: "void" }];
  });
}

// ---------------------------------------------------------------- owners: draws and distributions

/**
 * `economy.payout`: an owner's draw, or a distribution of profit by share, booked. A distribution
 * books what it paid of each month's profit (`months`), so no month's profit is paid out twice; one
 * without them books it all to the month it was paid.
 */
export const PAYOUT: EventTypeDef<PackEvent> = {
  type: "economy.payout",
  validate: (e, ctx) => (own(ctx.state.entities, str(e, "business")) && typeof e.data.cents === "number" ? null : reject("bad_event", say("why_a_payout_needs_its_business_and_amount"))),
  apply: (e, state, ctx) => {
    const business = str(e, "business");
    const at = typeof e.data.at === "number" ? e.data.at : state.clock;
    const now = monthOf(ctx.world, at);
    if (e.data.what === "draw") {
      addToBooks(state, business, now, { draws: numOf(e.data.cents) });
      return;
    }
    const months = Object.entries(objOf(e.data.months)).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    if (months.length === 0) addToBooks(state, business, now, { distributions: numOf(e.data.cents) });
    for (const [month, cents] of months) addToBooks(state, business, month, { distributions: numOf(cents) });
    sliceRecord(state, "economy", "distributed")[business] = at;
  },
  describe: (e, ctx, viewer) => (viewer ? "" : say(e.data.what === "draw" ? "business_draw" : "business_profit", { business: labelOf(ctx, str(e, "business")) })),
  // What it booked comes off the months it went to, and a distribution's clock goes back to what it was.
  reverse: (e, before) => {
    const business = str(e, "business");
    const months = Object.entries(objOf(e.data.months));
    if (e.data.what === "draw") return [{ type: UNBOOK, data: unbooking({ at: before.clock, books: [{ business, entries: { draws: numOf(e.data.cents) } }] }) }];
    const was = own(objOf(sliceOf(before, "economy").distributed), business);
    const books = months.length === 0 ? [{ business, entries: { distributions: numOf(e.data.cents) } }] : months.map(([month, cents]) => ({ business, month, entries: { distributions: numOf(cents) } }));
    return [{ type: UNBOOK, data: unbooking({ at: before.clock, books, distributed: [{ business, was: typeof was === "number" ? was : null }] }) }];
  },
};

/** Whether an owner may draw on a business: an owner or joint owner; a corporation pays its owners by salary or dividends instead. */
export function mayDraw(api: FinanceApi, state: Readonly<WorldState>, who: EntityId, business: EntityId): boolean {
  return structureOf(state, business) !== "c_corp" && api.ownersOf(state, business).some((o) => o.party === who && (o.role === "owner" || o.role === "joint"));
}

function ownerDraw(ctx: EffectContext, api: FinanceApi, args: Record<string, JsonValue>): LedgerEvent[] | Rejection {
  const business = strOf(args.business);
  const owner = strOf(args.owner) || strOf(args.by);
  if (!isBusiness(ctx, business)) return reject("missing_entity", say("why_no_business_business", { business: labelOf(ctx, business) }));
  if (!mayDraw(api, ctx.state, owner, business)) return reject("not_owner", structureOf(ctx.state, business) === "c_corp" ? say("why_business_is_a_corporation_it_pays_its", { business: labelOf(ctx, business) }) : say("why_owner_doesnt_own_business", { owner: labelOf(ctx, owner), business: labelOf(ctx, business) }));
  const cents = typeof args.cents === "number" ? Math.round(args.cents) : NaN;
  if (!(cents > 0)) return reject("bad_amount", say("why_a_draw_needs_an_amount"));
  const from = operatingAccount(api, ctx, business);
  if (!from) return reject("no_account", say("why_business_has_no_account_to_draw_on", { business: labelOf(ctx, business) }));
  const paid = api.pay(ctx, { from, to: owner, cents, memo: say("memo_owner_s_draw"), kind: "income", category: "draw" });
  if (!Array.isArray(paid)) return paid;
  return unit(paid, [{ type: "economy.payout", data: { business, what: "draw", cents } }]);
}

/**
 * What each month's profit from the one holding `from` to the one holding `to - 1` has left to pay
 * out at `pct`: its share of the month's profit, less what distributions already paid of it.
 */
function undistributed(api: FinanceApi, ctx: ReadContext, business: EntityId, from: number, to: number, pct: number): JsonObject {
  const cal = calendarOf(ctx.world);
  const out: JsonObject = {};
  for (const month of monthsBetween(ctx.world, from, to)) {
    const [y = 0, m = 1] = month.split("-").map(Number);
    const start = clockAt(cal, dayIndexOf(cal, y, m, 1), 0);
    const b = businessBooks(api, ctx, business, start, start + 1);
    const left = Math.round((Math.max(0, b.profit) * pct) / 100) - b.distributions;
    if (left > 0) out[month] = left;
  }
  return out;
}

/**
 * A distribution from a business's operating account to its owners by their share of its worth,
 * paying `months` of its profit, or a trust's stated amount from its account to its beneficiaries by
 * their shares (`trust`). Each owner's part goes where the holdings module routes their stake (an
 * account of theirs, else their deposit account); a part they reinvest stays in the business and
 * only its stake records it. A listed company's public holds the float's part (§27.10 Listing): its
 * holders in the world are paid it by their units, the market the rest. Null when there is nothing
 * to pay or no account to pay from.
 */
function distribution(ctx: ReadContext, api: FinanceApi, business: EntityId, months: JsonObject, trust = false, at?: number): { lines: PostingLine[]; extra: LedgerEvent[]; paid: number } | null {
  const total = Object.values(months).reduce((a: number, c) => a + numOf(c), 0);
  const from = operatingAccount(api, ctx, business);
  if (!from || total <= 0) return null;
  const owners = api.ownersOf(ctx.state, business).map((o) => ({ party: o.party, share: api.shareOf(ctx.state, business, o.party) })).filter((o) => o.share > 0);
  const shareSum = owners.reduce((a, o) => a + o.share, 0);
  if (owners.length === 0 || shareSum <= 0) return null;
  const pub = trust ? null : (optionalService(ctx, "economy.public_payout")?.(ctx, business, total) ?? null);
  const owed = total - (pub?.cents ?? 0);
  const route = trust ? undefined : optionalQuery(ctx, "economy.stake_route");
  // A business's payout is its owners' income from it; what a trust pays out carries its income out to its beneficiaries as trusts are taxed (§26.3), not as a business's profit.
  const stakePaid = trust ? undefined : optionalService(ctx, "economy.stake_paid");
  const lines: PostingLine[] = [];
  const extra: LedgerEvent[] = [];
  const parts: { party: EntityId; cents: number }[] = [];
  let given = 0;
  let paid = 0;
  for (const [i, o] of owners.entries()) {
    const cents = i === owners.length - 1 ? owed - given : Math.round((owed * o.share) / shareSum);
    given += cents;
    if (cents <= 0) continue;
    const r = route?.(ctx, o.party, business) ?? null;
    const reinvest = r !== null && "reinvest" in r;
    if (!reinvest) {
      const to = r !== null && "account" in r ? r.account : (api.depositAccount(ctx, o.party) ?? api.outside(o.party));
      const line = lines.find((l) => l.account === to);
      if (line) line.amount += cents;
      else lines.push({ account: to, amount: cents });
      paid += cents;
    }
    if (trust) parts.push({ party: o.party, cents });
    extra.push(...(stakePaid?.(ctx, o.party, business, cents, reinvest) ?? []));
  }
  extra.push(...trustDistribution(business, parts));
  if (pub) {
    for (const l of pub.lines) {
      const line = lines.find((x) => x.account === l.account);
      if (line) line.amount += l.amount;
      else lines.push({ account: l.account, amount: l.amount });
    }
    paid += pub.cents;
    extra.push(...pub.extra);
  }
  if (paid > 0) lines.unshift({ account: from, amount: -paid });
  extra.push({ type: "economy.payout", data: { business, what: "distribution", cents: total, months, ...(at !== undefined ? { at } : {}) } });
  return { lines, extra, paid };
}

function distribute(ctx: EffectContext, api: FinanceApi, args: Record<string, JsonValue>): LedgerEvent[] | Rejection {
  const business = strOf(args.business);
  const trust = api.partyKind(ctx, business) === "trust" && !isGone(ctx.state, business);
  if (!isBusiness(ctx, business) && !trust) return reject("missing_entity", say("why_no_business_or_trust_business", { business: labelOf(ctx, business) }));
  const stated = typeof args.cents === "number" && args.cents > 0 ? Math.round(args.cents) : null;
  // A trust pays out what it holds, not a profit (§29.7): a stated amount, by its beneficiaries' shares.
  if (trust && stated === null) return reject("bad_amount", say("why_business_pays_out_a_stated_amount_say", { business: labelOf(ctx, business) }));
  // Paid out by someone who may pay out its profit (`money.payout`, ORG-SPEC §3.6), and told in its History.
  let total = 0;
  return actAs(ctx, { by: strOf(args.by), party: business, power: "money.payout", line: () => (trust ? say("org_log_paid_total_out_to_its_beneficiaries", { total: moneyWords(ctx, total) }) : say("org_log_paid_total_of_profit_out_to_its", { total: moneyWords(ctx, total) })) }, () => {
    const since = numOf(own(objOf(sliceOf(ctx.state, "economy").distributed), business), monthStart(ctx, ctx.state.clock));
    const pct = numOf(own(ctx.state.entities, business)?.fields.distribution_pct, 100);
    // A stated amount pays out of this month; otherwise the profit of every month since the last payout that no payout has paid.
    const months: JsonObject = stated !== null ? { [monthOf(ctx.world, ctx.state.clock)]: stated } : undistributed(api, ctx, business, since, ctx.state.clock + 1, pct);
    if (Object.keys(months).length === 0) return reject("bad_amount", say("why_business_has_no_profit_to_distribute", { business: labelOf(ctx, business) }));
    const d = distribution(ctx, api, business, months, trust);
    if (!d) return reject("no_owners", trust ? say("why_business_has_no_beneficiaries_with_a_share", { business: labelOf(ctx, business) }) : say("why_business_has_no_owners_with_a_share", { business: labelOf(ctx, business) }));
    total = d.paid;
    if (d.lines.length === 0) return d.extra;
    const posted = api.post(ctx, d.lines, { memo: trust ? say("memo_trust_distribution") : say("memo_profit_distribution"), kind: "income", category: "distribution" });
    if (!Array.isArray(posted)) return posted;
    return unit(posted, d.extra);
  });
}

function monthStart(ctx: Pick<ReadContext, "world">, clock: number): number {
  const cal = calendarOf(ctx.world);
  const d = dateAt(cal, clock);
  return clockAt(cal, dayIndexOf(cal, d.year, d.month, 1), 0);
}

/** The period a distribution on `at` pays from: the month, quarter or year just closed. */
function distributionPeriod(ctx: Pick<ReadContext, "world">, every: string, at: number): { from: number; to: number } {
  const cal = calendarOf(ctx.world);
  const d = dateAt(cal, at);
  const months = every === "year" ? 12 : every === "quarter" ? 3 : 1;
  const firstOfMonth = (y: number, m: number): number => clockAt(cal, dayIndexOf(cal, y, m, 1), 0);
  let y = d.year;
  let m = d.month - months;
  while (m < 1) {
    m += 12;
    y--;
  }
  return { from: firstOfMonth(y, m), to: firstOfMonth(d.year, d.month) };
}

/** A business's distribution policy as a flow: its `distribution_pct` of the profit of each month, quarter or year, on the 10th after it closes. */
function distributionFlow(ctx: ReadContext, api: FinanceApi, business: EntityId): Flow | null {
  const f = own(ctx.state.entities, business)?.fields;
  const pct = numOf(f?.distribution_pct);
  const from = operatingAccount(api, ctx, business);
  // A company winding up pays out no profit: what is left goes to its owners when it is wound up (ORG-SPEC §3.13).
  if (!f || pct <= 0 || !from || windingUpSince(ctx.state, business) !== null) return null;
  const every = strOf(f.distribution_every, "quarter");
  const schedule: FlowSchedule = every === "month" ? { every: "month", days: [10], roll: "after" } : every === "year" ? { every: "year", months: [1], days: [10], roll: "after" } : { every: "year", months: [1, 4, 7, 10], days: [10], roll: "after" };
  return { id: `distribute:${business}`, label: say("flow_label_profit_distribution"), kind: "distribution", from, to: say("party_owners"), amount: { provider: "distribution", args: { business } }, schedule, shortfall: "skip", category: "distribution", link: business, status: "active", source: "business" };
}

// ---------------------------------------------------------------- views

/** A name as `viewer` may read it: anyone hidden from them reads as `fallback`; the GM's views name everyone. */
function shownName(ctx: ReadContext, viewer: EntityId | null, id: string, fallback: string): string {
  if (!own(ctx.state.entities, id)) return id;
  return hiddenFrom(ctx, viewer, id) ? fallback : labelOf(ctx, id);
}

function ownerLines(ctx: ReadContext, api: FinanceApi, viewer: EntityId | null, business: EntityId): OwnerLine[] {
  // A company counting units (ORG-SPEC §3.10) gives each row its units, so selling its shares can count them.
  return api.ownersOf(ctx.state, business).map((o) => ({ party: hiddenFrom(ctx, viewer, o.party) ? null : o.party, name: shownName(ctx, viewer, o.party, say("econ_an_owner")), role: o.role, share: api.shareOf(ctx.state, business, o.party), ...(o.units !== undefined ? { units: o.units } : {}) }));
}

/**
 * The people `viewer` sees whom `party` may neither hire nor raise at `business`, as `hire` and
 * `job_raise` refuse (`payrollProblem`, DESIGN §25.1): of the party's own interests, whoever holds an
 * account the party may spend, and the business's workers, each judged by where their pay lands.
 */
function selfDealing(ctx: ReadContext, api: FinanceApi, viewer: EntityId | null, party: EntityId, business: EntityId): EntityId[] {
  const jobs = allJobs(ctx).filter((j) => j.business === business && j.status !== "ended");
  const spendable = api.accountsOf(ctx, party, "spend").flatMap((a) => api.ownersOf(ctx.state, a).map((o) => o.party));
  const candidates = new Set<EntityId>([...api.interestsOf(ctx, party), ...spendable, ...jobs.map((j) => j.worker)]);
  return [...candidates].filter((id) => {
    if (!kindIs(ctx.registry, ctx.world, own(ctx.state.entities, id)?.kind ?? "", "person") || hiddenFrom(ctx, viewer, id)) return false;
    const job = jobs.find((j) => j.worker === id);
    return payrollProblem(ctx, api, party, business, id, job?.splits ?? [], job ? "raise" : "hire") !== null;
  });
}

/** The next time a flow of this business falls due, as the dashboards print it. */
function nextDue(ctx: ReadContext, api: FinanceApi, flowId: string): string | null {
  const flow = api.flows(ctx).find((f) => f.id === flowId);
  const next = flow ? api.occurrences(ctx, flow.schedule, ctx.state.clock, ctx.state.clock + 400 * MINUTES_PER_DAY, flow.start, 1)[0] : undefined;
  return next === undefined ? null : formatClock(calendarOf(ctx.world), next);
}

/**
 * A business on `party`'s dashboard (its own, or one it holds a role on): books this year and by
 * month, sales, invoices, staff and taxes, with names as `viewer` may read them.
 */
export function businessView(ctx: ReadContext, api: FinanceApi, business: EntityId, party: EntityId, viewer: EntityId | null): BusinessView {
  const cal = calendarOf(ctx.world);
  const now = ctx.state.clock;
  const d = dateAt(cal, now);
  const yearStart = clockAt(cal, dayIndexOf(cal, d.year, 1, 1), 0);
  const year = businessBooks(api, ctx, business, yearStart, now + 1);
  const deposit = operatingAccount(api, ctx, business);
  const role = api.ownersOf(ctx.state, business).find((o) => o.party === party)?.role ?? null;
  const salesList = own(objOf(sliceOf(ctx.state, "economy").sales), business);
  const sales: JournalLine[] = (Array.isArray(salesList) ? salesList : [])
    .map((raw, i) => ({ raw: objOf(raw), i }))
    .reverse()
    .map(({ raw, i }) => ({ id: `${business}:sale:${i}`, at: formatClock(cal, numOf(raw.at)), memo: strOf(raw.memo, say("memo_sale")), cents: numOf(raw.cents) + numOf(raw.tax), account: deposit ? labelOf(ctx, deposit) : labelOf(ctx, business), accountId: deposit ?? business, kind: "sale" as const, category: strOf(raw.category) || null, counterparty: strOf(raw.payer) === "" ? say("party_walk_in_customers") : shownName(ctx, viewer, strOf(raw.payer), "a customer"), card: null, status: "posted" as const }));
  const invoices = allInvoices(ctx)
    .filter((i) => i.business === business || i.party === business)
    .sort((a, b) => b.issued - a.issued)
    .map((i) => ({ id: i.id, business: hiddenFrom(ctx, viewer, i.business) ? "" : i.business, customer: i.party !== null && hiddenFrom(ctx, viewer, i.party) ? "" : i.customer, cents: i.cents, memo: i.memo, issued: i.issued, due: i.due, state: i.state, paid: i.paid, late_fee: i.late_fee, ...(i.state === "late" ? { days_late: dateAt(cal, now).dayIndex - dateAt(cal, i.due).dayIndex } : {}), flow: `invoice:${i.id}`, customerName: i.party ? shownName(ctx, viewer, i.party, "a customer") : i.customer, issuedAt: formatClock(cal, i.issued), dueAt: formatClock(cal, i.due) }));
  const employees = staffViews(ctx, api, business, viewer);
  const owed = payablesOf(ctx.state, business);
  const taxes: BusinessView["taxes"] = [];
  if (owed.sales_tax !== 0) taxes.push({ label: "Sales tax collected, to pay", cents: owed.sales_tax, due: nextDue(ctx, api, `salestax:${business}`) });
  if (owed.suppliers !== 0) taxes.push({ label: "Owed to suppliers", cents: owed.suppliers, due: nextDue(ctx, api, `suppliers:${business}`) });
  if (structureOf(ctx.state, business) === "c_corp" && api.feature(ctx, business, "business_tax")) taxes.push({ label: "Income tax on this year's profit", cents: corporateTax(ctx, business, year.profit), due: nextDue(ctx, api, `esttax:${business}`) });
  // The months since its books began, the chat's start or its own, and at most the last 12: before them it had nothing to book. This month counts while nothing has yet.
  const since = firstBookedMonth(api, ctx, business) ?? monthOf(ctx.world, now);
  const months = monthsBetween(ctx.world, now - 335 * MINUTES_PER_DAY, now + 1)
    .filter((m) => m >= since)
    .reverse()
    .map((m) => {
      const [y, mo] = m.split("-").map(Number);
      const from = clockAt(cal, dayIndexOf(cal, y ?? d.year, mo ?? 1, 1), 0);
      const b = businessBooks(api, ctx, business, from, from + 1);
      return { period: m, revenue: b.revenue, expenses: b.expenses, profit: b.profit };
    });
  // Where the party's share of its profit goes, when they hold one: the holdings module routes it (`economy.stake_route`).
  const routed = api.shareOf(ctx.state, business, party) > 0 ? (optionalQuery(ctx, "economy.stake_route")?.(ctx, party, business) ?? null) : undefined;
  return {
    id: business,
    name: labelOf(ctx, business),
    role,
    mayDraw: mayDraw(api, ctx.state, party, business),
    selfDealing: selfDealing(ctx, api, viewer, party, business),
    owners: ownerLines(ctx, api, viewer, business),
    accounts: api.accountsOf(ctx, business, "sees"),
    // The finance view fills these: it knows which accounts it already shows as the viewer's own.
    managed: [],
    places: placesOf(ctx, business).map((p) => ({ id: p, name: own(ctx.world.places, p)?.name ?? p })),
    books: { period: String(d.year), revenue: year.revenue, expenses: year.expenses, payroll: year.payroll, taxes: year.taxes, profit: year.profit, lines: year.lines },
    months,
    sales,
    invoices,
    employees,
    taxes,
    route: routed === undefined ? null : routed === null ? { to: null, reinvest: false } : "reinvest" in routed ? { to: null, reinvest: true } : { to: routed.account, reinvest: false },
  };
}

/** The businesses a party sees on its dashboard: itself, when it is one, and every business it holds a role on. */
function businessesOf(ctx: ReadContext, api: FinanceApi, party: EntityId): EntityId[] {
  if (isBusiness(ctx, party)) return [party];
  return businessIds(ctx).filter((b) => api.ownersOf(ctx.state, b).some((o) => o.party === party));
}

/** Late invoices a party owes, or that its businesses are owed, with names as `viewer` may read them. */
function invoiceAlerts(ctx: ReadContext, api: FinanceApi, party: EntityId, viewer: EntityId | null): AlertLine[] {
  const mine = businessesOf(ctx, api, party);
  const out: AlertLine[] = [];
  for (const inv of allInvoices(ctx)) {
    if (inv.state !== "late" || inv.left <= 0) continue;
    if (inv.party === party || (inv.party !== null && mine.includes(inv.party))) out.push({ tone: "neg", text: say("econ_memo_from_viewer_is_late_left", { memo: inv.memo, viewer: shownName(ctx, viewer, inv.business, say("econ_a_business")), left: api.money(ctx, inv.left) }), flow: `invoice:${inv.id}` });
    else if (mine.includes(inv.business)) out.push({ tone: "warn", text: say("econ_memo_billed_to_is_late", { memo: inv.memo, customer: inv.party ? shownName(ctx, viewer, inv.party, say("econ_a_customer")) : inv.customer, left: api.money(ctx, inv.left) }), flow: `invoice:${inv.id}` });
  }
  return out;
}

// ---------------------------------------------------------------- registration

/** Businesses: invoices, sales and takings, settling payables, owners' draws and distributions, the books queries, views and summaries. */
export function registerBusiness(r: FinanceRegistry): void {
  const { api, core } = r;
  r.fields("business", BUSINESS_FIELDS);
  for (const def of [SALE, REMIT, INVOICE_PAID, PAYOUT, UNBOOK_EVENT]) core.event(def);

  r.sale((ctx, sale) => saleTerms(ctx, api, sale));
  r.flows({
    id: "business",
    flows: (ctx) =>
      businessIds(ctx).flatMap((b) => {
        const out: Flow[] = [...settleFlows(ctx, api, b)];
        const walkIn = walkInFlow(ctx, api, b);
        if (walkIn) out.push(walkIn);
        const dist = distributionFlow(ctx, api, b);
        if (dist) out.push(dist);
        return out;
      }),
  });
  r.flows({ id: "invoice", flows: (ctx) => allInvoices(ctx).flatMap((inv) => invoiceFlow(ctx, api, inv) ?? []) });
  r.amount("walk_in_sales", (ctx, flow, at, rng) => walkInPosting(ctx, api, strOf("provider" in flow.amount ? objOf(flow.amount.args).business : undefined, flow.link ?? ""), at, rng));
  r.amount("settle", (ctx, flow, at) => {
    const args = "provider" in flow.amount ? objOf(flow.amount.args) : {};
    return settlePosting(ctx, api, strOf(args.business), args.what === "sales_tax" ? "sales_tax" : "suppliers", at);
  });
  r.amount("invoice", (ctx, flow, at) => {
    const inv = readInvoice(ctx, strOf("provider" in flow.amount ? objOf(flow.amount.args).invoice : undefined, flow.link ?? ""));
    if (!inv || inv.left <= 0) return null;
    return { cents: inv.left, memo: say("memo_invoice_memo", { memo: inv.memo }), kind: "payment", category: "invoice", extra: invoiceSettled(inv, inv.left, at) };
  });
  r.amount("distribution", (ctx, flow, at) => {
    const business = strOf("provider" in flow.amount ? objOf(flow.amount.args).business : undefined, flow.link ?? "");
    const f = own(ctx.state.entities, business)?.fields;
    if (!f) return null;
    const period = distributionPeriod(ctx, strOf(f.distribution_every, "quarter"), at);
    const d = distribution(ctx, api, business, undistributed(api, ctx, business, period.from, period.to, numOf(f.distribution_pct)), false, at);
    return d ? { cents: d.paid, lines: d.lines, memo: say("memo_profit_distribution"), kind: "income", category: "distribution", extra: d.extra } : null;
  });
  r.tasks((slot, ctx) => lateInvoiceTasks(slot, ctx, api));

  core.effect({ type: "economy.invoice_issue", args: ["business", "customer?", "customer_name?", "cents", "memo?", "days?", "by?"], resolve: (args, ctx) => issueInvoice(ctx, api, args) });
  core.effect({ type: "economy.invoice_pay", args: ["invoice", "by?"], resolve: (args, ctx) => payInvoice(ctx, api, args) });
  core.effect({ type: "economy.invoice_void", args: ["invoice", "by?"], resolve: (args, ctx) => voidInvoice(ctx, api, args) });
  core.effect({ type: "economy.owner_draw", args: ["business", "cents", "owner?", "by?"], resolve: (args, ctx) => ownerDraw(ctx, api, args) });
  // The GM pays out too (GM → Orgs → People's Pay out on a trust): a GM edit runs it with no one acting for it.
  core.effect({ type: "economy.distribute", args: ["business", "cents?", "by?"], gm: true, resolve: (args, ctx) => distribute(ctx, api, args) });
  core.formula("may_draw", (ctx, who, business) => mayDraw(api, ctx.state, String(who ?? ""), String(business ?? "")));
  // Who may do each for a business (ORG-SPEC §3.4, §3.6): whoever holds the power there; with no positions authored, its managing owners, as before.
  core.action({ id: "invoice_issue", pack: "economy", params: { business: { type: "ref", ref: "business" }, customer: { type: "ref", optional: true }, customer_name: { type: "text", optional: true }, amount: { type: "money" }, memo: { type: "text", optional: true }, days: { type: "number", optional: true } }, requires: ["may(self, business, 'money.invoice')", "amount > 0", "level.money >= 3"], outcomes: { default: [{ type: "economy.invoice_issue", args: { business: "business", customer: "=params.customer", customer_name: "=params.customer_name", cents: "=amount", memo: "=params.memo", days: "=params.days", by: "self" } }] }, duration: "10", lexicon: ["send an invoice", "invoice", "bill them"], observable: "does paperwork" });
  core.action({ id: "invoice_pay", pack: "economy", params: { invoice: { type: "ref", ref: INVOICE_KIND } }, requires: ["invoice.customer == self or may(self, invoice.customer, 'money.spend')", "invoice.state == 'open' or invoice.state == 'late'", "level.money >= 3"], outcomes: { default: [{ type: "economy.invoice_pay", args: { invoice: "invoice", by: "self" } }] }, duration: "5", lexicon: ["pay the invoice", "settle the bill"], observable: "checks their phone" });
  core.action({ id: "invoice_void", pack: "economy", params: { invoice: { type: "ref", ref: INVOICE_KIND } }, requires: ["may(self, invoice.business, 'money.invoice')", "invoice.state == 'open' or invoice.state == 'late'", "level.money >= 3"], outcomes: { default: [{ type: "economy.invoice_void", args: { invoice: "invoice", by: "self" } }] }, duration: "5", lexicon: ["void the invoice", "cancel the invoice", "write it off"], observable: "does paperwork" });
  core.action({ id: "owner_draw", pack: "economy", params: { business: { type: "ref", ref: "business" }, amount: { type: "money" } }, requires: ["may_draw(self, business)", "amount > 0", "level.money >= 3"], outcomes: { default: [{ type: "economy.owner_draw", args: { business: "business", cents: "=amount", owner: "self", by: "self" } }] }, duration: "5", lexicon: ["take a draw", "pay myself", "take money out of the business"], observable: "checks their phone" });
  core.action({ id: "distribute_profit", pack: "economy", params: { business: { type: "ref", of: { kind: ["business", "trust"] } }, amount: { type: "money", optional: true } }, requires: ["may(self, business, 'money.payout')", "level.money >= 3"], outcomes: { default: [{ type: "economy.distribute", args: { business: "business", cents: "=params.amount", by: "self" } }] }, duration: "10", lexicon: ["distribute profit", "pay dividends", "pay out the owners", "pay the beneficiaries"], observable: "does paperwork" });

  core.query("economy.business_books", (ctx, business, from, to) => {
    const b = businessBooks(api, ctx, business, from, to);
    return { revenue: b.revenue, expenses: b.expenses, profit: b.profit, receivables: b.receivables, payables: b.payables };
  });
  core.query("economy.operating_account", (ctx, business) => operatingAccount(api, ctx, business));
  // A company's net worth counts what its customers owe it and what it owes (§27.10), so its Summary is its Valuation's books.
  r.worth((ctx, party) => {
    if (!isBusiness(ctx, party)) return { assets: 0, liabilities: 0, lines: [] };
    const { receivables, payables } = owedOf(ctx.state, party);
    return { assets: receivables, liabilities: payables, lines: [...(receivables > 0 ? [{ label: "Owed to it", cents: receivables }] : []), ...(payables > 0 ? [{ label: "What it owes", cents: -payables }] : [])] };
  });

  r.view((ctx, party, _view, viewer) => {
    const mine = businessesOf(ctx, api, party);
    const alerts = invoiceAlerts(ctx, api, party, viewer);
    return { ...(mine.length > 0 ? { businesses: mine.map((b) => businessView(ctx, api, b, party, viewer)) } : {}), ...(alerts.length > 0 ? { alerts } : {}) };
  });

  // An organization's page (ORG-SPEC §4.4): its money, as any party's (§3.8), behind `money.view`, as the organization's Money level allows (§4.7). A company's Ownership is the shares module's, Taxes the taxes module's, Payroll (every employer's) employment's.
  core.orgSection({
    id: "money",
    label: "Money",
    power: "money.view",
    build: (ctx, org, viewer) => {
      const view = ctx.query("economy.finance")(ctx, org, viewer !== null);
      const holds = view.accounts.length > 0 || view.household !== null || view.businesses.length > 0;
      return view.level >= 2 && holds ? (view as unknown as JsonValue) : null;
    },
  });
  r.summary((ctx, who) => {
    const out: string[] = [];
    const now = ctx.state.clock;
    for (const b of businessesOf(ctx, api, who)) {
      if (b === who) continue;
      const month = monthBook(ctx.state, b, monthOf(ctx.world, now));
      const books = businessBooks(api, ctx, b, monthStart(ctx, now), now + 1);
      out.push(say("feed_b_which_they_own_has_madelost_profit", { b: labelOf(ctx, b), profit: api.money(ctx, Math.abs(books.profit)), revenue: api.money(ctx, books.revenue), payroll: api.money(ctx, month.payroll), if_profit: books.profit >= 0, if_payroll: month.payroll > 0 }));
      const acct = operatingAccount(api, ctx, b);
      if (acct) out.push(say("feed_its_account_holds_acct", { acct: api.money(ctx, api.balance(ctx.state, acct)) }));
    }
    for (const inv of allInvoices(ctx)) {
      if (inv.left <= 0) continue;
      if (inv.party === who) out.push(say("feed_they_owe_business_left_for_memo_and", { business: labelOf(ctx, inv.business), left: api.money(ctx, inv.left), memo: inv.memo, due: formatClock(calendarOf(ctx.world), inv.due), if_late: inv.state === "late" }));
    }
    return out;
  });

  core.lint({
    code: "economy.business",
    check(world, registry) {
      const issues: LintIssue[] = [];
      for (const e of Object.values(world.entities)) {
        if (e.kind === INVOICE_KIND) {
          if (typeof e.fields.business !== "string" || own(world.entities, e.fields.business)?.kind !== "business") issues.push({ severity: "error" as const, code: "economy.business", message: say("lint_invoice_name_isnt_from_a_business", { name: e.name }), path: `entities.${e.id}.fields.business` });
          if (typeof e.fields.customer !== "string" || e.fields.customer === "") issues.push({ severity: "error" as const, code: "economy.business", message: say("lint_invoice_name_bills_nobody", { name: e.name }), path: `entities.${e.id}.fields.customer` });
          if (!(typeof e.fields.cents === "number" && e.fields.cents > 0)) issues.push({ severity: "error" as const, code: "economy.business", message: say("lint_invoice_name_needs_an_amount", { name: e.name }), path: `entities.${e.id}.fields.cents` });
        }
        if (e.kind !== "business") continue;
        const places = e.fields.places;
        if (Array.isArray(places)) for (const p of places) if (typeof p !== "string" || !own(world.places, p)) issues.push({ severity: "error" as const, code: "economy.business", message: say("lint_name_trades_at_a_place_that_doesnt", { name: e.name, p: String(p) }), path: `entities.${e.id}.fields.places` });
        const operating = e.fields.operating_account;
        if (typeof operating === "string" && operating !== "" && !own(world.entities, operating)) issues.push({ severity: "error" as const, code: "economy.business", message: say("lint_name_s_operating_account_doesnt_exist", { name: e.name }), path: `entities.${e.id}.fields.operating_account` });
        const margin = e.fields.margin_pct;
        if (margin !== undefined && !(typeof margin === "number" && margin >= 0 && margin <= 100)) issues.push({ severity: "error" as const, code: "economy.business", message: say("lint_name_s_margin_must_be_a_percentage", { name: e.name }), path: `entities.${e.id}.fields.margin_pct` });
      }
      issues.push(...noAccountIssues(world, registry));
      return issues;
    },
  });
}

/** The lint code for a company, a trust or an employer holding no account. */
export const NO_ACCOUNT_LINT = "economy.no_account";

/**
 * A company or a trust, or any organization that employs someone, holding no account of its own
 * (6.15): its takings would leave the world and its payroll be paid from nowhere. The Fix adds a
 * checking account it owns, empty, so its money has somewhere to land.
 */
function noAccountIssues(world: WorldDoc, registry: Registry | undefined): LintIssue[] {
  const is = (kind: string, base: string): boolean => (registry ? kindIs(registry, world, kind, base) : kind === base);
  const held = new Set<EntityId>();
  const employers = new Set<EntityId>();
  for (const e of Object.values(world.entities)) {
    if (e.kind === "account") for (const o of ownersIn(e.fields)) held.add(o.party);
    if (is(e.kind, "job") && typeof e.fields.employer === "string" && e.fields.status !== "ended") employers.add(e.fields.employer);
  }
  const out: LintIssue[] = [];
  for (const id of Object.keys(world.entities).sort()) {
    const e = own(world.entities, id);
    if (!e || held.has(id)) continue;
    const company = is(e.kind, "business");
    const trust = is(e.kind, "trust");
    const employer = employers.has(id) && (is(e.kind, "group") || is(e.kind, "household"));
    if (!company && !trust && !employer) continue;
    let account = `${id}_checking`;
    for (let n = 2; own(world.entities, account); n++) account = `${id}_checking_${n}`;
    const def: EntityDef = { id: account, kind: "account", name: say("name_name_checking", { name: e.name }), tier: "background", fields: { owners: [{ party: id, role: "owner" }], product: DEFAULT_ACCOUNT_PRODUCT[company ? "business" : trust ? "trust" : "group"], opening: 0 }, relations: [] };
    const why = company ? say("reason_its_takings_leave_the_world_and") : trust ? say("reason_what_it_holds_and_pays_out") : say("reason_its_payroll_is_paid_from_nowhere");
    out.push({ severity: "warning", code: NO_ACCOUNT_LINT, path: `entities.${id}`, message: say("lint_name_holds_no_bank_account_so_why", { name: e.name, why: why }), fix: { label: `Open ${def.name}`, ops: [{ op: "add", path: pointerOf(["entities", account]), value: def as unknown as JsonValue }] } });
  }
  return out;
}

