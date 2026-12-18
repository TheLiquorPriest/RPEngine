// Money (the skill `economy`): what today's money tools and the economy's own effects do besides a
// payment (`world_apply` `pay`): a correction to an account, accounts opened and closed, credit and
// loans, a tax status, a gift to an organization, and what a thing costs where. Each runs today's
// economy (`packs/economy`). What today's economy would refuse for what it means (a correction or a
// gift past what is held, an account closed with money on it, credit its lending rules turn down)
// is applied all the same and reported.

import type { JsonObject, JsonValue } from "rp-harness/contracts";
import { CLASS_TRAITS, FINANCE_EVENTS, isAccountClass, isCredit, ROLE_RIGHTS } from "../../shared/finance";
import { isRecord } from "../../shared/json";
import type { LedgerEvent, PostingLine } from "../../shared/ledger";
import { formatMoney } from "../../shared/world";
import { labelOf, numOf, objOf, optionalService, own, rowOf, sliceOf, strOf } from "../../engine/pack-kit";
import { calendarOf, dateAt, MINUTES_PER_DAY } from "../../engine/calendar";
import type { ReadContext } from "../../engine/registry";
import { isGone, placeOfEntity } from "../../engine/scope";
import { applyItemOp } from "../../engine/thing-ops";
import { isThing, possessorOf } from "../../engine/things";
import { EXTERNAL_ACCOUNT_PREFIX } from "../../engine/events";
import { creditApplication } from "../../packs/economy/core/actions";
import { currentScore } from "../../packs/economy/core/credit";
import { DONATION, donateFindings, exemptStatuses, exemptStatusOf, foundationTerms, taxFindings } from "../../packs/economy/core/exempt";
import { matchCatalog, placeTrade } from "../../packs/economy/core/index";
import { allPostings, findPosting, isOpened, journalOf, orderOf } from "../../packs/economy/core/journal";
import { accountsOf, balance, dayPriceOf, holdersOf, openerOf, outsideName, ownersOf, priceOf, statusOf, worldProducts } from "../../packs/economy/core/model";
import { asUnit, cardsOn, featureFor, isParty, NO_WAY_TO_PAY } from "../../packs/economy/core/pay";
import { bracketTax, CORPORATE_PCT, federalTables, filingStatusOf, salesTaxOn, salesTaxPct, stateTaxPct, taxExempt, taxRegionOf } from "../../packs/economy/core/taxes";
import { NUMBER, TEXT, WHOLE, YES_NO } from "../kit";
import { find, isUnread, itemOptions, minorUnits, missed, named, notAs, numberArg, outsideList, refusedAs, textArg, type OpContext, type OpDef, type Unread } from "../ops";
import { clockText, timeFrom } from "../ops-time";
import { openAuthored, paidLines, payPastCover } from "../ops-values";
import { nearestOf, type Reading } from "../reading";
import { textOf } from "../texts";
import { shownClock } from "../../engine/time";
import { editChange, effectTool, notApplicable, optionalId, readTool, type WriteDef, writeTool } from "./run";

const FAMILY = "money";

/** A sum as the answer gives it: in the world's smallest unit, and in its currency's words. */
function amount(r: Reading, cents: number): JsonObject {
  return { cents, amount: formatMoney(cents, r.doc.currency) };
}

const adjust: WriteDef = {
  name: "gm_adjust_money",
  family: FAMILY,
  lane: "engine",
  properties: { account: TEXT, amount: NUMBER },
  required: ["account", "amount"],
  example: { account: "Wren's coin", amount: -3, source: { from: "gm" } },
  run(o) {
    const account = find(o, "account", "thing");
    if (isUnread(account)) return account;
    const given = numberArg(o.args, "amount");
    const cents = given === undefined ? 0 : minorUnits(o.reading, given);
    if (cents === 0) return notAs(o, "amount", o.args.amount ?? null, "amount_not_zero");
    const w = o.draft.w;
    const from = w.events.length;
    // What the world authored for the account's holder and nobody has opened opens first, each a change of its own: the owner's authored opening, established and from the player (`openAuthored`).
    const opener = openerOf(w.state, account.id);
    if (opener !== null && !isOpened(w.state, account.id, opener)) {
      const unopened = openAuthored(o, [opener]);
      if (unopened) return unopened;
    }
    // The funds guard advises, never declines: a correction out of an account that is not open, or past what it held, stands as given, and the guard's advice (`account_not_open`, `corrected_past_held`) is its one report.
    const refused = editChange(o, { op: "adjust", account: account.id, cents });
    if (refused !== null) return notApplicable(o, refused.code);
    o.draft.record(o.n, o.op, "engine", o.prov, from);
    return undefined;
  },
};

const openAccount = effectTool({
  name: "open_account",
  family: FAMILY,
  lane: "engine",
  effect: "economy.open_account",
  opensMoney: true,
  args: [{ field: "who", arg: "party", want: "party" }, { field: "product" }, { field: "name" }, { field: "due_day" }, { field: "statement_day" }, { field: "autopay_from", want: "thing" }],
  properties: { who: TEXT, product: TEXT, name: TEXT, due_day: WHOLE, statement_day: WHOLE, autopay_from: TEXT },
  required: ["who", "product"],
  example: { who: "bram", product: "checking", name: "Bram's till account", source: { from: "prose", message: "m-0201" } },
  // A day that is not a day of the month is answered naming it, never dropped.
  bend(o, code) {
    if (code !== "bad_day") return null;
    const field = ["due_day", "statement_day"].find((f) => o.args[f] !== undefined && o.args[f] !== null && !(typeof o.args[f] === "number" && Number.isInteger(o.args[f]) && Number(o.args[f]) >= 1 && Number(o.args[f]) <= 31)) ?? "due_day";
    return notAs(o, field, o.args[field] ?? null, "day_of_month");
  },
});

const closeAccount = effectTool({
  name: "close_account",
  family: FAMILY,
  lane: "engine",
  effect: "economy.close_account",
  args: [{ field: "account", want: "thing" }],
  shows: (_o, state, args) => ({ status: statusOf(state.world, String(args.account)) }),
  properties: { account: TEXT },
  required: ["account"],
  example: { account: "Bram's till account", source: { from: "prose", message: "m-0202" } },
  // With money on it, or an opening still to post, today's economy keeps it open: it is closed all
  // the same, its cards cancelled as today's closing cancels them, and the answer says what is on it.
  bend(o, code, args) {
    if (code !== "not_empty") return null;
    const ctx = o.draft.w.ctx;
    const account = String(args.account);
    const held = balance(ctx.state, account);
    const left = held !== 0 ? held : Math.round(numOf(own(ctx.state.entities, account)?.fields.opening));
    const cards = cardsOn(ctx.state, account).map((c): LedgerEvent => ({ type: "set", entity: c, field: "state", value: "cancelled" }));
    const bad = o.draft.applyAll([{ type: FINANCE_EVENTS.status, data: { account, status: "closed" } }, ...cards]);
    if (bad) return notApplicable(o, bad.code);
    o.reply.report("closed_with_money", { n: o.n, op: o.op, what: named(o.reading, account), amount: formatMoney(left, o.reading.doc.currency) });
    return undefined;
  },
});

/** What a product is called as the world's products name it, else its class's own name. */
function productLabel(ctx: ReadContext, product: string): string {
  const def = own(worldProducts(ctx.world), product);
  const cls = def?.class ?? (isAccountClass(product) ? product : null);
  return def?.label ?? (cls !== null ? CLASS_TRAITS[cls].label : product);
}

/** Every product that is credit: the world's, and the kinds of credit themselves. */
function creditProducts(ctx: ReadContext): string[] {
  const world = Object.entries(worldProducts(ctx.world)).filter(([, def]) => isCredit(def.class)).map(([id]) => id);
  const kinds = (Object.keys(CLASS_TRAITS) as (keyof typeof CLASS_TRAITS)[]).filter((k) => isCredit(k));
  return [...new Set([...world, ...kinds])].sort();
}

/**
 * Credit asked for, opened through the economy's own path (`creditApplication`) with what the call gives: its amount,
 * term, rate (`apr`) and limit. Where the lending rules turn the application down, the credit is opened all the same,
 * with the same fields and events as an approved one, and the answer says the rules would have refused it. What the
 * call leaves out and the world's tables supply (the rate for the person's score, the product's limit) is recorded
 * apart, as filled in; a person with no score is read at `engine.creditScoreAssumed`, and the answer says so.
 */
const applyCredit: WriteDef = {
  name: "apply_credit",
  family: FAMILY,
  lane: "engine",
  properties: { who: TEXT, product: TEXT, amount: NUMBER, term: WHOLE, secured_by: TEXT, apr: NUMBER, limit: NUMBER },
  required: ["who", "product"],
  example: { who: "wren", product: "loan", amount: 40, term: 12, source: { from: "prose", message: "m-0203" } },
  run(o) {
    const who = find(o, "who", "party");
    if (isUnread(who)) return who;
    const product = textArg(o.args, "product") ?? "";
    // An amount, a rate, a limit and a term that cannot be read are answered naming the field and what it takes; none is rounded or dropped.
    const sum = (field: string, floor: "above" | "least"): number | undefined | Unread => {
      const said = o.args[field];
      if (said === undefined || said === null) return undefined;
      const n = numberArg(o.args, field);
      return n === undefined || (floor === "above" ? n <= 0 : n < 0) ? notAs(o, field, said, field === "apr" ? "apr" : "amount") : n;
    };
    const amount = sum("amount", "above");
    if (isUnread(amount)) return amount;
    const limit = sum("limit", "above");
    if (isUnread(limit)) return limit;
    const apr = sum("apr", "least");
    if (isUnread(apr)) return apr;
    const said = o.args.term;
    if (said !== undefined && said !== null && !(typeof said === "number" && Number.isInteger(said) && said > 0)) return notAs(o, "term", said, "term");
    const term = typeof said === "number" ? said : undefined;
    const secured = optionalId(o, "secured_by", "thing");
    if (isUnread(secured)) return secured;
    const w = o.draft.w;
    const from = w.events.length;
    const unopened = openAuthored(o, [who.id]);
    if (unopened) return unopened;
    const ctx = w.ctx;
    const name = productLabel(ctx, product);
    const assumed = o.call.settings.creditScoreAssumed;
    const made = creditApplication(ctx, who.id, {
      product,
      ...(amount !== undefined ? { cents: minorUnits(o.reading, amount) } : {}),
      ...(term !== undefined ? { term_months: term } : {}),
      ...(secured !== undefined ? { secured_by: secured } : {}),
      ...(apr !== undefined ? { apr_pct: apr } : {}),
      ...(limit !== undefined ? { limit: minorUnits(o.reading, limit) } : {}),
      scoreAssumed: assumed,
      force: true,
      apart: true,
      memo: o.call.lines.line("loan_paid_out", { name }) ?? "",
      card_name: o.call.lines.line("credit_card_name", { name }) ?? name,
    });
    if ("code" in made) {
      if (made.code === "not_credit") return outsideList(o, "product", product, creditProducts(ctx));
      return notApplicable(o, o.draft.note(made).code);
    }
    const bad = o.draft.applyAll(made.events);
    if (bad) return notApplicable(o, o.draft.note(bad).code);
    const filled = o.draft.fillWith(made.filled);
    if (filled) return notApplicable(o, o.draft.note(filled).code);
    const d = made.decision;
    const score = featureFor(ctx, who.id, "credit") ? currentScore(ctx, who.id) : null;
    if (!d.approved) o.reply.report("against_rules", { n: o.n, op: o.op, what: named(o.reading, who.id), code: "declined", class: d.cls, ...(score !== null ? { score } : {}), reason: d.reason });
    if (score === null && featureFor(ctx, who.id, "credit")) o.reply.report("score_assumed", { n: o.n, op: o.op, what: named(o.reading, who.id), score: assumed });
    o.draft.record(o.n, o.op, "engine", o.prov, from);
    return undefined;
  },
};

const taxStatus = effectTool({
  name: "tax_status",
  family: FAMILY,
  lane: "engine",
  effect: "economy.tax_status",
  args: [{ field: "org", want: "organization" }, { field: "status" }],
  properties: { org: TEXT, status: TEXT },
  required: ["org"],
  example: { org: "The Lamplighters", status: "charity", source: { from: "lore", lore: "lore-lamplighters" } },
  // A status on one the world's rule says cannot hold it (a household, a party) is recorded and reported.
  watch(o, args) {
    const found = taxFindings(o.draft.w.ctx, args);
    return () => {
      for (const f of found) o.reply.report(f.code, { n: o.n, op: o.op, ...f.values });
    };
  },
  // A status the world's table does not hold is answered with the table's, and names `fact`.
  bend(o, code, args) {
    return code === "unknown_status" ? outsideList(o, "status", args.status ?? null, exemptStatuses(o.draft.w.ctx).map((s) => s.id)) : null;
  },
});

/**
 * A gift between any two parties, from the one the call names, with the memo the call gives, else the answers file's line
 * for a gift or a grant filled with the receiver's name. A grant to a person by one who is no exempt organization and a
 * party's gift to itself are recorded all the same and reported.
 */
const donate = effectTool({
  name: "donate",
  family: FAMILY,
  lane: "engine",
  effect: "economy.donate",
  opensMoney: true,
  args: [{ field: "to", want: "party" }, { field: "amount", arg: "cents", money: true }, { field: "from", want: "party" }, { field: "method" }, { field: "memo" }],
  properties: { to: TEXT, amount: NUMBER, from: TEXT, method: TEXT, memo: TEXT },
  required: ["to", "amount", "from"],
  example: { to: "The Lamplighters", amount: 5, from: "wren", source: { from: "prose", message: "m-0204" } },
  watch(o, args) {
    const ctx = o.draft.w.ctx;
    const to = String(args.to);
    // The memo is the call's; with none it is the answers file's line for a gift or a grant.
    if (typeof args.memo !== "string" || args.memo.trim() === "") args.memo = o.call.lines.line(o.reading.isPerson(to) ? "grant_memo" : "gift_memo", { to: o.reading.nameOf(to) }) ?? "";
    const found = donateFindings(ctx, args);
    return () => {
      for (const f of found) o.reply.report(f.code, { n: o.n, op: o.op, ...f.values });
    };
  },
  // An amount not above 0 is answered naming `amount`. Past what the giver has to hand, today's economy declines it: the gift
  // (or an exempt group's grant to a person) is posted all the same from the giver's own money, as a payment past cover
  // is (`payPastCover`), with today's record of it, and what did not add up is reported (`paidLines`).
  bend(o, code, args) {
    if (code === "bad_amount") return notAs(o, "amount", o.args.amount ?? null, "amount");
    if (code !== "declined" && code !== NO_WAY_TO_PAY) return null;
    const ctx = o.draft.w.ctx;
    const to = String(args.to);
    const from = String(args.from);
    const cents = Number(args.cents);
    const grant = o.reading.isPerson(to);
    const deductible = !grant && o.reading.isPerson(from) && exemptStatusOf(ctx, to)?.deductible === true;
    const pf = deductible && foundationTerms(ctx, to) !== null;
    const record: LedgerEvent = { type: DONATION, data: { donor: from, org: to, cents, year: dateAt(calendarOf(ctx.world), ctx.state.clock).year, deductible, ...(pf ? { pf: true } : {}) } };
    const before = o.draft.w.events.length;
    const failed = payPastCover(o, { payer: from, payee: to, cents, memo: String(args.memo ?? ""), kind: "payment", category: "donations", with: [record] });
    if (failed) return failed;
    paidLines(o, from, cents, before);
    return undefined;
  },
});

/** An item priced at a place as today's `money_prices` prices it: a catalog item, a price category, or the catalog item a purchase of it would be; null when nothing prices it. */
function priced(r: Reading, item: string, place: string | null): JsonObject | null {
  const ctx = r.ctx;
  const byId = rowOf(ctx, "economy.catalog", item) !== undefined;
  const category = !byId && rowOf(ctx, "economy.categories", item) !== undefined ? item : null;
  const catalog = byId ? item : category === null ? matchCatalog(ctx, item, place) : null;
  const price = catalog !== null ? dayPriceOf(ctx, { catalog, place }) : category !== null ? priceOf(ctx, { category, place }) : null;
  if (!price) return null;
  const trade = placeTrade(ctx, place);
  const unit = catalog === null ? "" : strOf(rowOf(ctx, "economy.catalog", catalog)?.unit);
  return {
    ...(catalog !== null ? { catalog } : {}),
    category: price.category,
    name: price.name,
    ...(unit !== "" ? { unit } : {}),
    source: price.source,
    ...amount(r, price.unitCents),
    band: { min: amount(r, price.band.min), typical: amount(r, price.band.typical), max: amount(r, price.band.max) },
    sold: trade.categories.includes(price.category) || (catalog !== null && trade.sells.includes(catalog)),
  };
}

/** Everything a place sells, each at its price there, in the order its trade lists them. */
function sells(r: Reading, place: string | null): JsonObject[] {
  const ctx = r.ctx;
  const trade = placeTrade(ctx, place);
  const rows = ctx.tables.get("economy.catalog")?.rows ?? {};
  const ids = Object.keys(rows).sort();
  const listed = new Set<string>();
  const out: JsonObject[] = [];
  for (const category of trade.categories) {
    for (const id of ids) {
      const row = own(rows, id);
      if (!row || listed.has(id) || (strOf(row.category) !== category && !trade.sells.includes(id))) continue;
      const price = dayPriceOf(ctx, { catalog: id, place });
      if (!price) continue;
      listed.add(id);
      out.push({ catalog: id, name: price.name, category: price.category, ...(strOf(row.unit) !== "" ? { unit: strOf(row.unit) } : {}), ...amount(r, price.unitCents) });
    }
  }
  return out;
}

const prices = readTool({
  name: "money_prices",
  family: FAMILY,
  replay: "safe",
  properties: { item: TEXT, place: TEXT },
  required: [],
  example: { item: "a mug of cider", place: "The Common Room" },
  read(r, args, reply) {
    let place: string | null = placeOfEntity(r.state.world, r.doc.pov);
    if (textArg(args, "place") !== undefined) {
      const found = r.find(textArg(args, "place") ?? "", "place");
      if (!("id" in found)) return { line: "unknown", fields: missed(r.lines, "place", found, "place") };
      place = found.id;
    }
    const at: JsonValue = place === null ? null : { ref: `place:${place}`, name: r.nameOf(place) };
    const item = textArg(args, "item");
    reply.data(item === undefined ? { place: at, sells: sells(r, place) } : { place: at, item, price: priced(r, item, place) });
    return undefined;
  },
});

/** Parses a story time for `money_journal`: now, yesterday, "N days/hours/minutes ago", shownClock, or `timeFrom`. */
function parseJournalTime(r: Reading, raw: string, base: number): number | null {
  const s = raw.trim();
  const lower = s.toLowerCase();
  if (lower === "now" || lower === "today") return base;
  if (lower === "yesterday") return Math.max(0, base - MINUTES_PER_DAY);
  const ago = /^(\d+(?:\.\d+)?)\s*(minute|minutes|min|mins|hour|hours|hr|hrs|day|days|week|weeks)\s+ago$/.exec(lower);
  if (ago) {
    const n = Number(ago[1]);
    const u = ago[2] ?? "day";
    const mult = u.startsWith("min") ? 1 : u.startsWith("h") ? 60 : u.startsWith("w") ? 7 * MINUTES_PER_DAY : MINUTES_PER_DAY;
    return Math.max(0, Math.round(base - n * mult));
  }
  const shown = shownClock(calendarOf(r.doc), s);
  if (shown !== null) return shown;
  return timeFrom(r, r.state.world, s);
}

/** Human-readable name for a journal line's counterparty (entity in the world or outside payee). */
function counterpartyLabel(r: Reading, side: string | undefined): string {
  if (!side || side === "") return "outside";
  if (own(r.state.world.entities, side)) return r.nameOf(side);
  return outsideName(r.ctx, side, null);
}

/** Reads postings on a party's accounts or one named account over a story-time span (`money_journal`, 4.74). */
const moneyJournal = readTool({
  name: "money_journal",
  family: FAMILY,
  replay: "safe",
  properties: { who: TEXT, account: TEXT, from: TEXT, to: TEXT },
  required: [],
  example: { who: "wren", from: "yesterday" },
  read(r, args, reply) {
    const whoText = textArg(args, "who");
    const accText = textArg(args, "account");
    if (whoText === undefined && accText === undefined) return { line: "needs_field", fields: { field: "who" } };
    const now = r.state.world.clock;
    const toRaw = textArg(args, "to");
    const toClock = toRaw === undefined ? now : parseJournalTime(r, toRaw, now);
    if (toClock === null) return { line: "unreadable", fields: { field: "to", value: JSON.stringify(args.to), wants: r.lines.line("wants_time") ?? "" } };
    const fromRaw = textArg(args, "from");
    const fromClock = fromRaw === undefined ? Math.max(0, toClock - MINUTES_PER_DAY) : parseJournalTime(r, fromRaw, toClock);
    if (fromClock === null) return { line: "unreadable", fields: { field: "from", value: JSON.stringify(args.from), wants: r.lines.line("wants_time") ?? "" } };
    const lo = Math.min(fromClock, toClock);
    const hi = Math.max(fromClock, toClock);

    let accounts: string[] = [];
    let whose = "";
    let accountLabel: string | undefined;
    let accountId: string | undefined;
    let partyId: string | undefined;

    if (accText !== undefined) {
      const found = r.find(accText, "entity");
      if (!("id" in found)) return { line: "unknown", fields: missed(r.lines, "account", found, "entity") };
      if (own(r.state.world.entities, found.id)?.kind !== "account") {
        return { line: "unreadable", fields: { field: "account", value: JSON.stringify(accText), wants: "an account" } };
      }
      accountId = found.id;
      accounts = [found.id];
      const owner = ownersOf(r.state.world, found.id).find((x) => ROLE_RIGHTS[x.role].worth)?.party ?? openerOf(r.state.world, found.id);
      whose = owner ? named(r, owner) : named(r, found.id);
      accountLabel = named(r, found.id);
    } else {
      const found = r.find(whoText ?? "", "party");
      if (!("id" in found)) return { line: "unknown", fields: missed(r.lines, "who", found, "party") };
      partyId = found.id;
      whose = named(r, found.id);
      accounts = accountsOf(r.ctx, found.id, "sees");
    }

    const entries = accounts
      .flatMap((acc) => journalOf(r.state.world, acc).map((entry) => ({ acc, entry })))
      .filter(({ entry }) => entry.at >= lo && entry.at <= hi)
      .sort((a, b) => a.entry.at - b.entry.at || a.entry.id.localeCompare(b.entry.id));

    const fromText = clockText({ reading: r }, lo);
    const toText = clockText({ reading: r }, hi);
    if (entries.length === 0) {
      reply.line("journal_none", { whose, ...(accountLabel !== undefined ? { account: accountLabel } : {}), from: fromText, to: toText });
    } else {
      reply.line("journal_head", { whose, ...(accountLabel !== undefined ? { account: accountLabel } : {}), from: fromText, to: toText, count: entries.length, one: entries.length === 1 });
      for (const { acc, entry } of entries) {
        const accName = named(r, acc);
        const other = counterpartyLabel(r, entry.counterparty);
        const fromSide = entry.cents < 0 ? accName : other;
        const toSide = entry.cents < 0 ? other : accName;
        reply.line("journal_item", {
          when: clockText({ reading: r }, entry.at),
          what: entry.memo || entry.kind || "posting",
          amount: formatMoney(Math.abs(entry.cents), r.doc.currency),
          from: fromSide,
          to: toSide,
          id: entry.id,
        });
      }
    }

    reply.data({
      ...(partyId !== undefined ? { who: partyId } : {}),
      ...(accountId !== undefined ? { account: accountId } : {}),
      from: fromText,
      to: toText,
      count: entries.length,
      postings: entries.map(({ acc, entry }) => ({
        id: entry.id,
        at: entry.at,
        when: clockText({ reading: r }, entry.at),
        account: acc,
        accountName: r.nameOf(acc),
        cents: entry.cents,
        amount: formatMoney(Math.abs(entry.cents), r.doc.currency),
        what: entry.memo || entry.kind || "posting",
        ...(entry.kind ? { kind: entry.kind } : {}),
        ...(entry.counterparty ? { counterparty: entry.counterparty } : {}),
        ...(entry.payer ? { payer: entry.payer } : {}),
        from: entry.cents < 0 ? r.nameOf(acc) : counterpartyLabel(r, entry.counterparty),
        to: entry.cents < 0 ? counterpartyLabel(r, entry.counterparty) : r.nameOf(acc),
      })),
    });
    return undefined;
  },
});

/** Core runner for `money_move`, shared by the searchable tool and `world_apply` `{ op: "money_move" }`. */
function runMoneyMove(o: OpContext): Unread | undefined {
  const postingId = textArg(o.args, "posting");
  if (postingId === undefined) return { line: "needs", fields: { n: o.n, op: o.op, fields: ["posting"] } };
  const w = o.draft.w;
  const hit = findPosting(w.state, postingId);
  if (hit === null) {
    const allIds = allPostings(w.state).map((p) => p.entry.id);
    const near = nearestOf(postingId, allIds, o.call.settings).slice(0, o.call.settings.nearMatches);
    return { line: "money_move_none", fields: { id: postingId, ...(near.length > 0 ? { near: textOf(near) } : {}) }, data: { id: postingId, near } };
  }
  const toFound = find(o, "to", "entity");
  if (isUnread(toFound)) return toFound;
  let toAcc = toFound.id;
  if (own(w.state.entities, toAcc)?.kind !== "account") {
    if (isParty(w.ctx, toAcc)) {
      const first = accountsOf(w.ctx, toAcc, "spend")[0] ?? accountsOf(w.ctx, toAcc, "sees")[0];
      if (first === undefined) return notAs(o, "to", o.args.to ?? null, "account");
      toAcc = first;
    } else {
      return notAs(o, "to", o.args.to ?? null, "account");
    }
  }
  const why = textArg(o.args, "why") ?? "";
  if (toAcc === hit.account) {
    o.reply.line("already_so", { n: o.n, op: o.op, what: `${hit.entry.id} on ${named(o.reading, toAcc)}` });
    return undefined;
  }
  const from = w.events.length;
  const fromOpener = openerOf(w.state, hit.account);
  const toOpener = openerOf(w.state, toAcc);
  const openers = [fromOpener, toOpener].filter((x): x is string => x !== null);
  const unopened = openAuthored(o, openers);
  if (unopened) return unopened;

  const lines: PostingLine[] = [
    { account: hit.account, amount: -hit.entry.cents },
    { account: toAcc, amount: hit.entry.cents },
  ];
  const moveEvent: LedgerEvent = {
    type: FINANCE_EVENTS.txn,
    data: {
      memo: hit.entry.memo,
      move: { id: hit.entry.id, from: hit.account, to: toAcc, ...(why !== "" ? { why } : {}) },
    },
  };
  const bad = o.draft.applyAll(asUnit([{ type: "post", lines, memo: why || hit.entry.memo || `Move ${hit.entry.id}` }, moveEvent]));
  if (bad) return notApplicable(o, bad.code);

  const what = hit.entry.memo || hit.entry.kind || "posting";
  const amountStr = formatMoney(Math.abs(hit.entry.cents), o.reading.doc.currency);
  o.reply.line("money_moved", {
    id: hit.entry.id,
    what,
    amount: amountStr,
    from: named(o.reading, hit.account),
    to: named(o.reading, toAcc),
  });
  o.draft.record(o.n, o.op, "engine", o.prov, from);
  o.after(() => ({
    posting: hit.entry.id,
    from: hit.account,
    to: toAcc,
    cents: hit.entry.cents,
    amount: amountStr,
    at: hit.entry.at,
    what,
    ...(why !== "" ? { why } : {}),
  }));
  return undefined;
}

/** `money_move` as a `world_apply` operation (`paid_from` hints `world_apply` with it). */
export const moneyMoveOp: OpDef = {
  name: "money_move",
  lane: "engine",
  needs: ["posting", "to"],
  takes: ["posting", "to", "why"],
  example: { op: "money_move", posting: "j1", to: "acct_wren", why: "personal supper paid from the shop till", source: { from: "prose", message: "m-0205" } },
  run: runMoneyMove,
};

const moneyMove: WriteDef = {
  name: "money_move",
  family: FAMILY,
  lane: "engine",
  properties: { posting: TEXT, to: TEXT, why: TEXT },
  required: ["posting", "to"],
  example: { posting: "j1", to: "acct_wren", why: "personal supper paid from the shop till", source: { from: "prose", message: "m-0205" } },
  run: runMoneyMove,
};

/** Exact matching recorded things by id or full name, for `order` receive. */
function orderThingNamed(o: OpContext, said: string): string[] {
  const w = o.draft.w;
  const key = said.trim().replace(/\s+/g, " ").toLowerCase();
  if (key === "") return [];
  return Object.entries(w.state.entities)
    .filter(([id, e]) => isThing(w.ctx, id) && !isGone(w.state, id) && (id === said.trim() || e.name.trim().replace(/\s+/g, " ").toLowerCase() === key))
    .map(([id]) => id);
}

/** Core runner for `order`, shared by the searchable tool and `world_apply` `{ op: "order" }`. */
function runOrder(o: OpContext): Unread | undefined {
  const w = o.draft.w;
  const receiveId = textArg(o.args, "receive");

  // Receive mode: make or move the goods, settle what was owed, and mark the order received.
  if (receiveId !== undefined) {
    const existing = orderOf(w.state, receiveId);
    if (existing === null) {
      const ids = Object.keys(objOf(sliceOf(w.state, "economy").orders));
      const near = nearestOf(receiveId, ids, o.call.settings).slice(0, o.call.settings.nearMatches);
      return { line: "unknown", fields: { n: o.n, op: o.op, field: "receive", name: receiveId, want: "an order", near: textOf(near) }, data: { field: "receive", near } };
    }
    if (existing.receivedAt !== undefined) {
      o.reply.line("already_so", { n: o.n, op: o.op, what: `order ${existing.id}` });
      return undefined;
    }

    let destPlace: string | undefined;
    let destEntity: string | undefined;
    let whereWords = named(o.reading, existing.who);
    let whereRef = `entity:${existing.who}`;
    const atRaw = textArg(o.args, "at");
    if (atRaw !== undefined) {
      const atFound = find(o, "at", "point");
      if (isUnread(atFound)) return atFound;
      whereWords = named(o.reading, atFound.id);
      whereRef = atFound.ref;
      if (atFound.ref.startsWith("place:")) destPlace = atFound.id;
      else destEntity = atFound.id;
    } else {
      destEntity = existing.who;
    }

    const from = w.events.length;
    const fromParty = existing.from !== "" && own(w.state.entities, existing.from) && isParty(w.ctx, existing.from) ? existing.from : undefined;

    // Settle payment if not yet paid.
    if (!existing.paid && existing.cents > 0) {
      const unopened = openAuthored(o, [existing.who, ...(fromParty ? [fromParty] : [])]);
      if (unopened) return unopened;
      const charge = optionalService(w.ctx, "economy.charge");
      if (charge !== null) {
        const beforePay = w.events.length;
        const events = charge(w.ctx, existing.who, existing.cents, existing.what, {
          given: true,
          kind: "purchase",
          ...(fromParty !== undefined ? { payee: fromParty } : { counterparty: existing.from || `${EXTERNAL_ACCOUNT_PREFIX}world` }),
        });
        if (!Array.isArray(events)) return refusedAs(o, events, "who", "party");
        const bad = o.draft.applyAll(events);
        if (bad) return notApplicable(o, bad.code);
        paidLines(o, existing.who, existing.cents, beforePay);
      }
    }

    // Move existing recorded thing if it exists, else spawn a new thing.
    const found = orderThingNamed(o, existing.what);
    const heldBySeller = fromParty ? found.filter((id) => possessorOf(w.ctx, id) === fromParty) : [];
    const matched = found.length === 1 ? found[0] : heldBySeller.length === 1 ? heldBySeller[0] : undefined;
    let made = false;
    let thingId: string | undefined;

    if (matched !== undefined) {
      thingId = matched;
      const itemOp = destPlace !== undefined
        ? { do: "move" as const, item: matched, to: { place: destPlace }, why: "" }
        : destEntity !== undefined && o.reading.isPerson(destEntity)
          ? { do: "hand" as const, item: matched, to: destEntity, basis: "sale" as const, why: "" }
          : { do: "move" as const, item: matched, to: { in: destEntity ?? existing.who }, why: "" };
      const out = applyItemOp(w, itemOp, { ...itemOptions(o), advise: true });
      if ("code" in out && out.code !== "no_change") return refusedAs(o, out, "at", "point");
      if (!("code" in out) && out.filled !== undefined) o.draft.markFilled(out.filled);
      if (own(w.state.entities, matched)?.fields.owner !== existing.who) {
        const owned = applyItemOp(w, { do: "own", item: matched, owner: existing.who, why: "" }, { ...itemOptions(o), advise: true });
        if ("code" in owned && owned.code !== "no_change") return refusedAs(o, owned, "who", "party");
      }
    } else {
      made = true;
      const place = destPlace ?? placeOfEntity(w.state, destEntity ?? existing.who);
      const catalog = rowOf(w.ctx, "economy.catalog", existing.what) !== undefined ? existing.what : matchCatalog(w.ctx, existing.what, place);
      const makeOp = {
        do: "make" as const,
        name: existing.what,
        ...(catalog !== null ? { type: catalog } : {}),
        ...(existing.qty > 1 ? { qty: existing.qty } : {}),
        owner: existing.who,
        at: destPlace !== undefined ? { place: destPlace } : { in: destEntity ?? existing.who },
        why: "",
      };
      const out = applyItemOp(w, makeOp, { ...itemOptions(o), advise: true });
      if ("code" in out) return refusedAs(o, out, "what", "thing");
      thingId = out.made;
      if (out.filled !== undefined) o.draft.markFilled(out.filled);
      for (const advice of out.advice ?? []) o.draft.adviseOp(o.n, advice);
    }

    const recEvent: LedgerEvent = {
      type: FINANCE_EVENTS.order,
      data: {
        action: "receive",
        id: existing.id,
        what: existing.what,
        receivedAt: w.state.clock,
        ...(atRaw !== undefined ? { at: whereRef } : {}),
        ...(thingId !== undefined ? { thing: thingId } : {}),
      },
    };
    const bad = o.draft.applyAll([recEvent]);
    if (bad) return notApplicable(o, bad.code);

    const whatWords = existing.qty > 1 ? `${existing.qty} × ${existing.what}` : existing.what;
    o.reply.line("order_received", {
      id: existing.id,
      what: whatWords,
      made,
      where: destPlace !== undefined ? `at ${whereWords}` : `with ${whereWords}`,
    });
    o.draft.record(o.n, o.op, "engine", o.prov, from);
    o.after(() => ({
      order: existing.id,
      received: true,
      made,
      ...(thingId !== undefined ? { thing: thingId } : {}),
      where: whereRef,
      paid: true,
    }));
    return undefined;
  }

  // Place mode: keep an order with due time, charging now if `paid: true`.
  const who = find(o, "who", "party");
  if (isUnread(who)) return who;
  const what = textArg(o.args, "what");
  if (what === undefined) return { line: "needs", fields: { n: o.n, op: o.op, fields: ["what"] } };
  const fromRaw = textArg(o.args, "from");
  if (fromRaw === undefined) return { line: "needs", fields: { n: o.n, op: o.op, fields: ["from"] } };
  const dueRaw = textArg(o.args, "due");
  if (dueRaw === undefined) return { line: "needs", fields: { n: o.n, op: o.op, fields: ["due"] } };
  const dueClock = timeFrom(o.reading, w.state, dueRaw);
  if (dueClock === null) return notAs(o, "due", o.args.due ?? null, "time");
  const amt = numberArg(o.args, "amount");
  if (amt === undefined || amt < 0) return notAs(o, "amount", o.args.amount ?? null, "amount");
  if (o.args.qty !== undefined && !(typeof o.args.qty === "number" && Number.isInteger(o.args.qty) && o.args.qty >= 1)) return notAs(o, "qty", o.args.qty, "qty");
  const qty = typeof o.args.qty === "number" ? o.args.qty : 1;
  const cents = minorUnits(o.reading, amt);
  const paid = o.args.paid === true;

  // `from` may name an entity in the world or an outside supplier in words.
  const fromLookup = o.reading.find(fromRaw, "party");
  const fromParty = "id" in fromLookup ? fromLookup : undefined;
  const fromStored = fromParty?.id ?? fromRaw;
  const fromShown = fromParty !== undefined ? named(o.reading, fromParty.id) : fromRaw;

  const existingOrders = objOf(sliceOf(w.state, "economy").orders);
  let idx = Object.keys(existingOrders).length + 1;
  while (own(existingOrders, `ord-${idx}`) !== undefined) idx += 1;
  const orderId = `ord-${idx}`;

  const fromIdx = w.events.length;
  if (paid && cents > 0) {
    const unopened = openAuthored(o, [who.id, ...(fromParty ? [fromParty.id] : [])]);
    if (unopened) return unopened;
    const charge = optionalService(w.ctx, "economy.charge");
    if (charge !== null) {
      const beforePay = w.events.length;
      const events = charge(w.ctx, who.id, cents, what, {
        given: true,
        kind: "purchase",
        ...(fromParty !== undefined ? { payee: fromParty.id } : { counterparty: fromRaw }),
      });
      if (!Array.isArray(events)) return refusedAs(o, events, "who", "party");
      const bad = o.draft.applyAll(events);
      if (bad) return notApplicable(o, bad.code);
      paidLines(o, who.id, cents, beforePay);
    }
  }

  const placeEvent: LedgerEvent = {
    type: FINANCE_EVENTS.order,
    data: {
      action: "place",
      id: orderId,
      who: who.id,
      what,
      qty,
      from: fromStored,
      due: dueClock,
      cents,
      paid,
      placedAt: w.state.clock,
    },
  };
  const bad = o.draft.applyAll([placeEvent]);
  if (bad) return notApplicable(o, bad.code);

  const receiveCall: JsonObject = { op: "order", receive: orderId };
  const whatWords = qty > 1 ? `${qty} × ${what}` : what;
  o.reply.line("order_kept", {
    id: orderId,
    who: named(o.reading, who.id),
    what: whatWords,
    from: fromShown,
    due: clockText({ reading: o.reading }, dueClock),
    paid,
    receive: JSON.stringify(receiveCall),
  });
  o.draft.record(o.n, o.op, "engine", o.prov, fromIdx);
  o.after(() => ({
    order: orderId,
    who: who.id,
    what,
    qty,
    from: fromStored,
    due: dueClock,
    dueText: clockText({ reading: o.reading }, dueClock),
    cents,
    amount: formatMoney(cents, o.reading.doc.currency),
    paid,
    receive: receiveCall,
  }));
  return undefined;
}

/** `order` as a `world_apply` operation (`order_kept` hints `world_apply` with it). */
export const orderOp: OpDef = {
  name: "order",
  lane: "engine",
  needs: [],
  takes: ["who", "what", "qty", "from", "due", "amount", "paid", "receive", "at"],
  example: { op: "order", who: "wren", what: "Barrel of nails", qty: 1, from: "Bram", due: "tomorrow at 10:00", amount: 12, paid: false, source: { from: "prose", message: "m-0206" } },
  run: runOrder,
};

const orderTool: WriteDef = {
  name: "order",
  family: FAMILY,
  lane: "engine",
  properties: { who: TEXT, what: TEXT, qty: WHOLE, from: TEXT, due: TEXT, amount: NUMBER, paid: YES_NO, receive: TEXT, at: TEXT },
  required: [],
  example: { who: "wren", what: "Barrel of nails", qty: 1, from: "Bram", due: "tomorrow at 10:00", amount: 12, paid: false, source: { from: "prose", message: "m-0206" } },
  run: runOrder,
};

/** Pure figure calculator (`calc`, 4.74): sums, shares with world currency rounding, percentages, and world tax tables. */
const calc = readTool({
  name: "calc",
  family: FAMILY,
  replay: "safe",
  properties: {
    work: {
      type: "array",
      items: {
        type: "object",
        properties: {
          name: TEXT,
          sum: { type: "array", items: NUMBER },
          amounts: { type: "array", items: NUMBER },
          share: NUMBER,
          amount: NUMBER,
          among: WHOLE,
          percent: NUMBER,
          pct: NUMBER,
          of: NUMBER,
          tax: { anyOf: [TEXT, YES_NO] },
          who: TEXT,
          place: TEXT,
          kind: TEXT,
          category: TEXT,
        },
      },
    },
  },
  required: ["work"],
  example: { work: [{ name: "round of drinks", sum: [4.5, 4.5, 3.25] }, { name: "split", share: 12.25, among: 3 }] },
  read(r, args, reply) {
    if (!Array.isArray(args.work) || args.work.length === 0) return { line: "needs_field", fields: { field: "work" } };
    const money = (cents: number): string => formatMoney(cents, r.doc.currency);
    const results: JsonObject[] = [];

    for (let i = 0; i < args.work.length; i++) {
      const raw = args.work[i];
      if (!isRecord(raw)) {
        const what = `line ${i + 1}`;
        reply.line("calc_cannot", { what, why: "each line must be an object with a name and a calculation" });
        results.push({ name: what, ok: false, why: "not an object" });
        continue;
      }
      const what = typeof raw.name === "string" && raw.name.trim() !== "" ? raw.name.trim() : `line ${i + 1}`;

      // 1. Sum of amounts
      const list = Array.isArray(raw.sum) ? raw.sum : Array.isArray(raw.amounts) ? raw.amounts : undefined;
      if (list !== undefined) {
        const nums = list.filter((x): x is number => typeof x === "number" && Number.isFinite(x));
        if (nums.length !== list.length || nums.length === 0) {
          reply.line("calc_cannot", { what, why: "sum needs a list of finite numbers" });
          results.push({ name: what, ok: false, why: "bad sum" });
          continue;
        }
        const totalCents = nums.reduce((acc, n) => acc + minorUnits(r, n), 0);
        const figure = money(totalCents);
        reply.line("calc_line", { what, figure });
        results.push({ name: what, ok: true, kind: "sum", cents: totalCents, figure });
        continue;
      }

      // 2. Share of a sum among N people (with world currency rounding & remainder)
      const shareBase = typeof raw.share === "number" && Number.isFinite(raw.share) ? raw.share : typeof raw.amount === "number" && Number.isFinite(raw.amount) && typeof raw.among === "number" ? raw.amount : undefined;
      if (shareBase !== undefined && raw.among !== undefined) {
        const among = typeof raw.among === "number" && Number.isInteger(raw.among) && raw.among >= 1 ? raw.among : null;
        if (among === null) {
          reply.line("calc_cannot", { what, why: "among must be a positive whole number" });
          results.push({ name: what, ok: false, why: "bad among" });
          continue;
        }
        const totalCents = minorUnits(r, shareBase);
        const sign = totalCents < 0 ? -1 : 1;
        const abs = Math.abs(totalCents);
        const base = Math.floor(abs / among);
        const rem = abs - base * among;
        const shares = Array.from({ length: among }, (_, k) => sign * (base + (k < rem ? 1 : 0)));
        const figure = rem === 0
          ? `${money(sign * base)} each (${among} shares, total ${money(totalCents)})`
          : `${money(sign * base)} each, ${money(sign * (base + 1))} for ${rem} (total ${money(totalCents)})`;
        reply.line("calc_line", { what, figure });
        results.push({ name: what, ok: true, kind: "share", totalCents, among, shares, sharesFormatted: shares.map(money), figure });
        continue;
      }

      // 3. Percentage of a sum
      const pct = typeof raw.percent === "number" && Number.isFinite(raw.percent) ? raw.percent : typeof raw.pct === "number" && Number.isFinite(raw.pct) ? raw.pct : undefined;
      const pctBase = typeof raw.of === "number" && Number.isFinite(raw.of) ? raw.of : typeof raw.amount === "number" && Number.isFinite(raw.amount) ? raw.amount : undefined;
      if (pct !== undefined && pctBase !== undefined) {
        const baseCents = minorUnits(r, pctBase);
        const partCents = Math.round((baseCents * pct) / 100);
        const figure = `${money(partCents)} (${pct}% of ${money(baseCents)}; total ${money(baseCents + partCents)})`;
        reply.line("calc_line", { what, figure });
        results.push({ name: what, ok: true, kind: "percent", pct, baseCents, cents: partCents, totalCents: baseCents + partCents, figure });
        continue;
      }

      // 4. Tax from the world's tax tables
      if (raw.tax !== undefined && raw.tax !== false) {
        const baseNum = typeof raw.amount === "number" && Number.isFinite(raw.amount) ? raw.amount : typeof raw.of === "number" && Number.isFinite(raw.of) ? raw.of : undefined;
        if (baseNum === undefined || baseNum < 0) {
          reply.line("calc_cannot", { what, why: "tax needs a non-negative amount" });
          results.push({ name: what, ok: false, why: "bad amount" });
          continue;
        }
        const baseCents = minorUnits(r, baseNum);
        const taxKind = (typeof raw.tax === "string" && raw.tax.trim() !== "" ? raw.tax.trim() : typeof raw.kind === "string" && raw.kind.trim() !== "" ? raw.kind.trim() : "sales").toLowerCase();

        let whoId: string | undefined;
        if (typeof raw.who === "string" && raw.who.trim() !== "") {
          const found = r.find(raw.who, "party");
          if (!("id" in found)) {
            reply.line("calc_cannot", { what, why: `no party named ${raw.who}` });
            results.push({ name: what, ok: false, why: "unknown party" });
            continue;
          }
          whoId = found.id;
        }
        let placeId: string | null = whoId !== undefined ? placeOfEntity(r.state.world, whoId) : placeOfEntity(r.state.world, r.doc.pov);
        if (typeof raw.place === "string" && raw.place.trim() !== "") {
          const found = r.find(raw.place, "place");
          if (!("id" in found)) {
            reply.line("calc_cannot", { what, why: `no place named ${raw.place}` });
            results.push({ name: what, ok: false, why: "unknown place" });
            continue;
          }
          placeId = found.id;
        }

        if (taxKind === "corporate") {
          const configured = objOf(objOf(r.doc.packs.economy?.config).taxes).corporatePct;
          const rate = typeof configured === "number" && Number.isFinite(configured) && configured >= 0 ? configured : CORPORATE_PCT;
          const taxCents = Math.round((baseCents * rate) / 100);
          const figure = `${money(taxCents)} (${rate}% corporate tax on ${money(baseCents)}; net ${money(baseCents - taxCents)})`;
          reply.line("calc_line", { what, figure });
          results.push({ name: what, ok: true, kind: "tax", taxKind, ratePct: rate, baseCents, taxCents, totalCents: baseCents + taxCents, netCents: baseCents - taxCents, figure });
          continue;
        }

        if (taxKind === "income" || taxKind === "federal" || taxKind === "state") {
          const fed = federalTables(r.ctx);
          const status = whoId !== undefined ? filingStatusOf(r.ctx, whoId) : "single";
          const taxable = Math.max(0, baseCents - fed.standardDeduction[status]);
          const fedTax = taxKind === "state" ? 0 : bracketTax(fed.brackets[status], taxable);
          const st = whoId !== undefined ? stateTaxPct(r.ctx, whoId) : { state: 0, local: 0 };
          const stateTax = taxKind === "federal" ? 0 : Math.round((baseCents * (st.state + st.local)) / 100);
          const taxCents = fedTax + stateTax;
          const figure = `${money(taxCents)} (${taxKind} income tax on ${money(baseCents)}; net ${money(baseCents - taxCents)})`;
          reply.line("calc_line", { what, figure });
          results.push({ name: what, ok: true, kind: "tax", taxKind, baseCents, fedTaxCents: fedTax, stateTaxCents: stateTax, taxCents, netCents: baseCents - taxCents, figure });
          continue;
        }

        // Default: sales tax at place / region
        const category = typeof raw.category === "string" ? raw.category.trim() : "";
        const exempt = category !== "" && taxExempt(r.ctx, placeId, category);
        const region = taxRegionOf(r.ctx, placeId);
        const rate = exempt ? 0 : salesTaxPct(r.ctx, placeId);
        const taxCents = salesTaxOn(baseCents, rate);
        const figure = `${money(taxCents)} (${rate}% sales tax${exempt ? ", exempt" : ""} on ${money(baseCents)}; total ${money(baseCents + taxCents)})`;
        reply.line("calc_line", { what, figure });
        results.push({ name: what, ok: true, kind: "tax", taxKind: "sales", region, exempt, ratePct: rate, baseCents, taxCents, totalCents: baseCents + taxCents, figure });
        continue;
      }

      reply.line("calc_cannot", { what, why: "give sum, share + among, percent + of, or tax + amount" });
      results.push({ name: what, ok: false, why: "unrecognized calculation" });
    }

    reply.data({ results });
    return undefined;
  },
});

/** The family's tools, as RPH's search finds them. */
export const MONEY_TOOLS = [writeTool(adjust), openAccount, closeAccount, writeTool(applyCredit), taxStatus, donate, prices, moneyJournal, writeTool(moneyMove), writeTool(orderTool), calc];
