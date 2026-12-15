// Economy pack (DESIGN §9.2 Money, §9.3, §25): the money foundation. One double-entry ledger with
// an external-economy counterparty; parties (people, businesses, trusts, households) holding
// accounts through owners and roles; accounts whose products (data, not code) set their behaviour;
// payment cards; flows for every scheduled movement of money; one statement cycle for every
// credit product; a transaction journal with holds; credit reports and scores; payment
// preferences; cash machines and branches; catalog and category-band pricing. The work and
// holdings modules (`modules.ts`) register through the `FinanceRegistry` this pack hands them.
//
// Level contract (domain `money`; every party posts at its own effective level):
//   0  off: charges are no-ops
//   1  a wealth band. Parties without accounts post against their external account
//      (`economy.external:<id>`) and their band follows a continuous notional net worth.
//   2  cash plus one account (the ledger is live; declines on insufficient funds, except for a
//      payment the story made, which runs a debt instead: DESIGN §9.5)
//   3  every account, cards, flows, payment preferences, households, living costs
//   4  statements, interest, fees, delinquency, credit, cash machines, holds and limits, overdrafts
// What each feature needs and where a world's Custom toggles may move it is `FEATURE_DEFS`.
// Demotion stops processes and narrows rendering; balances stay live, so promotion restores
// nothing stale. The trial balance is 0 at every level mix.

import { validProjectSteps } from "../../../shared/projects";
import type { JsonObject, JsonValue } from "../../../shared/json";
import { hasOwn, isRecord } from "../../../shared/json";
import type { EntityId } from "../../../shared/ids";
import type { LedgerEvent, PostingLine } from "../../../shared/ledger";
import { CLASS_TRAITS, FEATURE_DEFS, FINANCE_FEATURES, isAccountClass, isOwnerRole, LEGACY_TYPE_CLASS, ownersIn, heldBy, PARTY_KINDS, PRICES_SOURCE, UNPAID, worthShares, type FinanceFeature, type FinanceView, type MoneySummary, type PartyKind } from "../../../shared/finance";
import { pointerOf } from "../../../shared/json-patch";
import type { LintIssue } from "../../../shared/lint";
import type { OrgMember } from "../../../shared/org";
import { formatMoney } from "../../../shared/world";
import { minorUnitPlural } from "../../../shared/money";
import { calendarIn, chatWorld } from "../../../engine/holidays";
import { isMaterialized } from "../../../engine/materialize";
import { labelOf, numOf, objOf, optionalQuery, optionalService, own, rowOf, strOf } from "../../../engine/pack-kit";
import type { CoreRegistry, EffectContext, FeedLine, PackDef, ReadContext, Rejection } from "../../../engine/registry";
import type { Rng } from "../../../engine/rng";
import { isGone, kindIs, placeOfEntity } from "../../../engine/scope";
import { together } from "../../../engine/presence";
import { placeSaid } from "../../../engine/place-names";
import { applyItemOp } from "../../../engine/thing-ops";
import { findThings } from "../../../engine/thing-resolve";
import { possessorOf, sizeOfDef, whoseOf } from "../../../engine/things";
import { Working } from "../../../engine/working";
import { canSeeEntity } from "../../../engine/visibility";
import type { FeedScope } from "../../../shared/world";
import { propertyLines } from "./feed";
import { propertyAt } from "./property";
import { FINANCE_MODULES } from "./modules";
import type { FinanceApi, FinanceHooks, FinanceKind, FinanceRegistry, OpenAccount, Payment, PostMeta } from "./module";
import { ASK_PARAM } from "../../../shared/org-motions";
import { actAs, asParam, mayAs, moneyWords, namedOrgSource, partyOf } from "./acting";
import { applyForCredit, closeAccount, createFlow, creditApplication, deposit, editFlow, interestsOf, landsInReach, openAccount, paysFor, releaseHold, replaceCard, setAutopay, setCardState, setFlowStatus, setPayPrefs, setStatus, updateFlow, withdraw } from "./actions";
import { creditProducts, currentScore } from "./credit";
import type { ParamChoicesQuery } from "../../../engine/param-words";
import { allFlows, businessDay, livingCost, occurrences, splitAmount } from "./flows";
import { EVENTS, isOpened, reject } from "./journal";
import { financeKinds } from "./kinds";
import { businessAt } from "../../../engine/org";
import type { MembershipContext } from "../../../engine/selector";
import { type CatalogName, catalogName, itemName } from "./items";
import { isSize, sizeRank, stem, thingsConfigOf } from "../../../shared/things";
import type { VehicleDetails, VehiclePrice } from "../../../shared/vehicles";
import {
  CORRECTION_ACCOUNT,
  WORLD_ACCOUNT,
  accountsOf,
  availableOf,
  balance,
  canSpend,
  classOf,
  derivedClaimCap,
  derivedUnpricedCap,
  external,
  hasLedger,
  holdersOf,
  managesAccount,
  managesParty,
  openerOf,
  ownersOf,
  dayPriceOf,
  FOOD_AND_DRINK,
  priceOf,
  productOf,
  rightsOf,
  shareOf,
  traitsOf,
  unpricedCap,
  type Price,
  type PriceRef,
  worldProducts,
} from "./model";
import { accountLevel, asUnit, cardsOn, carriedCash, charge, claimCash, featureFor, fundsAdvice, isParty, isRejection, l1Move, loseWith, mayUse, move, namedSource, otherWay, overdraftRoom, paidFrom, payMethodOf, posting, reprice, setCash, signal, transfer, transferParty, depositAccount, type ChargeOptions, type ChargeService, type PaidFrom, type PayMethod, notice } from "./pay";
import { materializeMoney, MONEY_STEP_LEVEL, moneyStep, openAccounts, openingEvent, planStep } from "./process";
import { moneySummary } from "./summary";
import { buildFinanceView, buildMoneyView, buildPeopleMoney } from "./view";
import { canAfford, netWorth, wealthOf } from "./worth";
import catalog from "./tables/modern-us/catalog.json";
import categories from "./tables/modern-us/categories.json";
import exempt from "./tables/modern-us/exempt.json";
import finance from "./tables/modern-us/finance.json";
import history from "./tables/modern-us/index_history.json";
import occupations from "./tables/modern-us/occupations.json";
import regions from "./tables/modern-us/regions.json";
import shipped from "./tables/modern-us/shipped.json";
import type { DataTable, ShippedRevision } from "../../../shared/tables";
import { registerCashRule } from "./cash-rule";
import { say, wordedParam } from "../../../shared/lines";

const TABLES: DataTable[] = [catalog, categories, occupations, regions, finance, exempt, history] as unknown as DataTable[];
/** Every revision each table has shipped as (the table build's record). */
const SHIPPED = shipped as unknown as Readonly<Record<string, readonly ShippedRevision[]>>;

export type { ChargeOptions, ChargeService, PaidFrom, PayMethod };
export { payMethodOf };

/**
 * A narrated transfer's sum in minor units, rounded: `cents` when given (already minor units),
 * else `amount` as the extract step sends it (scaled to minor units there); NaN when neither is a
 * number. The transfer moves this sum and its chip states it.
 */
export function transferCents(p: JsonObject): number {
  return Math.round(typeof p.cents === "number" ? p.cents : typeof p.amount === "number" ? p.amount : NaN);
}

export interface Offer {
  item: string;
  name: string;
  cents: number;
  category: string;
}

/**
 * Categories a place sells by its tags (template place tags); a place's own `sells` list overrides them.
 * Home furnishings (furniture, appliances, TVs) are sold wherever the household goods and electronics
 * they came from are.
 */
const TAG_CATEGORIES: Readonly<Record<string, readonly string[]>> = {
  grocery: ["groceries_staples", "groceries_baskets", "household_goods", "personal_care", "alcohol", "home_furnishings"],
  cafe: ["coffee", "meals_out"],
  bar: ["alcohol", "meals_out"],
  restaurant: ["meals_out", "alcohol"],
  fuel: ["fuel", "groceries_staples"],
  hardware: ["tools_hardware", "household_goods", "home_furnishings"],
  marina: ["fuel", "transport"],
  clinic: ["medical"],
  pharmacy: ["medical", "personal_care"],
  shop: ["clothing", "gifts", "household_goods", "home_furnishings"],
  store: ["clothing", "electronics", "household_goods", "home_furnishings"],
  market: ["groceries_staples", "groceries_baskets", "gifts"],
  inn: ["lodging", "meals_out", "alcohol"],
  workplace: ["vehicle_services", "tools_hardware"],
};
const OFFER_CAP = 24;

/** What a place sells: its own `sells` list (categories or catalog ids), else the categories its tags sell, and its tags. */
export function placeTrade(ctx: ReadContext, place: string | null): { categories: string[]; sells: string[]; tags: string[] } {
  const p = place ? own(ctx.world.places, place) : undefined;
  const sells = Array.isArray(p?.fields.sells) ? p.fields.sells.filter((x): x is string => typeof x === "string") : [];
  const tags = Array.isArray(p?.fields.tags) ? p.fields.tags.filter((x): x is string => typeof x === "string") : [];
  return { categories: [...new Set(sells.length > 0 ? sells : tags.flatMap((t) => own(TAG_CATEGORIES, t) ?? []))], sells, tags };
}

function offersAtPlace(ctx: ReadContext, place: string | null): Offer[] {
  if (!place || !own(ctx.world.places, place)) return [];
  const { categories, sells } = placeTrade(ctx, place);
  const rows = ctx.tables.get("economy.catalog")?.rows ?? {};
  const out: Offer[] = [];
  for (const category of categories) {
    for (const id of Object.keys(rows).sort()) {
      if (out.length >= OFFER_CAP) return out;
      const row = rows[id];
      if (!row || (strOf(row.category) !== category && !sells.includes(id))) continue;
      const price = dayPriceOf(ctx, { catalog: id, place });
      if (price) out.push({ item: id, name: price.name, cents: price.unitCents, category });
    }
  }
  return out;
}

/**
 * The catalog row a free-text item names (DESIGN §9.5), or null. A row is named by its name or by
 * one of its aliases ("TV" for a television, "fridge" for a refrigerator). A row fits only when the
 * item's main noun is one the row names, word for word with simple plurals ("bran muffin" fits
 * "Pastry or muffin"; "desk lamp" doesn't fit "Desk", nor "chocolate bar" "Bar or club cover
 * charge"), and isn't another kind of it: an item with a qualifier the row lacks doesn't fit a row
 * with qualifiers of its own ("lantern oil" isn't "Vegetable or canola oil"; "coffee" is "Drip
 * coffee"). A qualifier no row of the noun names ("large" in "large coffee") tells none of them
 * apart, so the place may: where it sells the category of a row kept out by that qualifier alone
 * and of no row that fits outright, that row fits too (a large coffee at a cafe is a drip coffee, at
 * a grocery ground coffee). Of the rows that fit, the one holding the most of the item's words wins
 * ("pint of beer" is "Beer at a bar", by its id); then one whose own noun is that noun, one in the
 * category the purchase gives, one the place sells, one that mentions a place tag (a pint at a
 * bar), one an alias names whole (a "TV" is a television, not "Cable or satellite TV"), then the
 * first id.
 */
export function matchCatalog(ctx: ReadContext, text: string, place: string | null, category = ""): string | null {
  const item = itemName(text);
  if (!item) return null;
  const said = new Set([...item.words, ...(item.trailing?.words ?? [])]);
  const rows = ctx.tables.get("economy.catalog")?.rows ?? {};
  const trade = placeTrade(ctx, place);
  const tags = trade.tags.map((t) => stem(t.toLowerCase()));
  // Each row by its name, then by each alias it goes by, as an alternative name of the same row.
  const nouns = Object.keys(rows)
    .sort()
    .flatMap((id) => {
      const row = rows[id];
      const aliases = Array.isArray(row?.aliases) ? row.aliases.filter((a): a is string => typeof a === "string" && a.trim() !== "") : [];
      return [{ id, name: catalogName(id, strOf(row?.name, id)), alias: false }, ...aliases.map((a) => ({ id, name: catalogName(id, a), alias: true }))];
    })
    .filter((r) => r.name.heads.has(item.head));
  const unnamed = (name: CatalogName): string[] => [...item.words].filter((w) => w !== item.head && !name.words.has(w));
  const otherKind = (name: CatalogName): boolean => unnamed(name).length > 0 && [...name.qualifiers].some((q) => !said.has(q));
  const sold = (id: string): boolean => trade.categories.includes(strOf(rows[id]?.category));
  const outright = nouns.filter((r) => !otherKind(r.name));
  // Only the place lets a row back in, and only over rows it doesn't sell: with none fitting outright the item is another kind than every one ("lantern oil").
  const placeChooses = outright.length > 0 && !outright.some((r) => sold(r.id));
  const known = (w: string): boolean => nouns.some((r) => r.name.words.has(w));
  let best: { id: string; score: number[] } | null = null;
  for (const { id, name, alias } of nouns) {
    if (otherKind(name) && !(placeChooses && sold(id) && unnamed(name).every((w) => !known(w)))) continue;
    const rowCategory = strOf(rows[id]?.category);
    const whole = alias && [...name.heads, ...name.qualifiers].every((w) => said.has(w)) ? 1 : 0;
    const score = [[...said].filter((w) => name.words.has(w)).length, name.main === item.head ? 1 : 0, rowCategory === category ? 1 : 0, trade.categories.includes(rowCategory) ? 1 : 0, tags.some((t) => name.words.has(t)) ? 1 : 0, whole];
    const first = best ? score.findIndex((s, i) => s !== best?.score[i]) : 0;
    if (!best || (first >= 0 && (score[first] ?? 0) > (best.score[first] ?? 0))) best = { id, score };
  }
  return best?.id ?? null;
}

declare module "../../../engine/registry" {
  interface ServiceMap {
    /** Pay `cents`: a no-op at level 0, a band check plus adjustment at 1, a posting (with declines) from 2. */
    "economy.charge": ChargeService;
    /** Move money between two parties, each at its own level; each a party, or an account a party holds. */
    "economy.transfer": (ctx: ReadContext, from: EntityId, to: EntityId, cents: number, memo: string, method?: PayMethod) => LedgerEvent[] | Rejection;
    /** The cash inside `item` goes with it: lost to the outside world, or stolen by `thief`. */
    "economy.lose": (ctx: ReadContext, item: EntityId, thief?: EntityId) => LedgerEvent[] | Rejection;
    /**
     * A correction that makes `holder`'s cash (the sum of their cash accounts, as the Money panel and
     * the HUD show it) come to `cents`: a balanced posting between their cash and the outside
     * correction account. Empty when it already does; null when the holder has no cash account.
     */
    "economy.set_cash": (ctx: ReadContext, holder: EntityId, cents: number) => LedgerEvent[] | Rejection | null;
    /**
     * Money the player said they had (DESIGN §9.4 player claims): `cents` into `holder`'s carried
     * cash, a balanced posting against the outside correction account. The account it went into, with
     * its events; refused when the holder carries no cash account or the amount isn't whole and above zero.
     */
    "economy.claim_cash": (ctx: ReadContext, holder: EntityId, cents: number) => { entity: EntityId; events: LedgerEvent[] } | Rejection;
    /** A purchase that applied (its events) repriced to `cents` in all: the difference moves between the two accounts its payment used. */
    "economy.reprice": (ctx: ReadContext, events: readonly LedgerEvent[], cents: number) => LedgerEvent[] | Rejection;
    /** A GM money edit: `cents` into (positive) or out of an account, posted against the outside correction account, with its journal line. */
    "economy.adjust": (ctx: ReadContext, account: EntityId, cents: number) => LedgerEvent[] | Rejection;
    /**
     * An Upgrade's new opening balance for an account (DESIGN §4.3 `migrate`): once the account is
     * open, `cents` (the new opening less the old) moves into or out of it against its opener's
     * outside account, with its journal line. Empty before, when the opening posts the new amount itself.
     */
    "economy.reopen": (ctx: ReadContext, account: EntityId, cents: number) => LedgerEvent[];
    /**
     * Pay another way (DESIGN §9.5): for a payment the story made (its events), the first of its
     * payer's ways that covers it now and isn't an account it touched (`from`): the account its words
     * named when it went elsewhere, then savings, cards, checking or cash, in that order. With it, the
     * correction that moves it there once it has applied, and takes back the overdraft transfer and
     * fee it brought.
     */
    "economy.other_way": (ctx: ReadContext, events: readonly LedgerEvent[]) => { from: EntityId; repay: LedgerEvent[] } | Rejection;
    /** Open an account from a product for its owners (`openAccount`): its spawn and opening events (a loan's principal, a card), for a turn's effect to make one unit of (a party's purse, ORG-SPEC §3.12). */
    "economy.open_account": (ctx: ReadContext, spec: OpenAccount) => LedgerEvent[] | Rejection;
  }
  interface QueryMap {
    wealth: (ctx: ReadContext, who: EntityId) => string;
    can_afford: (ctx: ReadContext, who: EntityId, cents: number) => boolean;
    "economy.net_worth": (ctx: ReadContext, who: EntityId) => number | null;
    "economy.price": (ctx: ReadContext, ref: PriceRef, rng?: Rng) => Price | null;
    /** What `who` can buy where they are (the palette's Buy options): catalog items the place sells, quoted at the place, stable order, at most 24. */
    "economy.offers": (ctx: ReadContext, who: EntityId) => Offer[];
    /** What a place sells, quoted there: `economy.offers` for a place, not a person. */
    "economy.offers_at": (ctx: ReadContext, place: string) => Offer[];
    /** The credit `who` may apply for (Apply for credit's product), each its id and the name the Money panel's offers show for it. */
    "economy.credit_products": ParamChoicesQuery;
    /** The range a Buy recorded as "Bought `name`" can be charged for `qty` where `who` is: its catalog row's (else its category's) regional band. Null for an item neither prices. */
    "economy.bought_band": (ctx: ReadContext, name: string, qty: number, who: EntityId) => { min: number; max: number } | null;
    /** Catalog items to pick for a purchase nothing priced: rows sharing a word with `item` first, then what `who` can buy where they are; at most 12, quoted where `who` is. */
    "economy.item_choices": (ctx: ReadContext, item: string, who: EntityId) => Offer[];
    /** Every party's money for the GM view (`core.gm`), the POV first, each at their own Money level. */
    "economy.people_money": (ctx: ReadContext) => FinanceView[];
    /** One party's money at their own Money level; `player` hides who the POV can't see behind "someone". */
    "economy.finance": (ctx: ReadContext, party: EntityId, player: boolean) => FinanceView;
    /** What a payment the story made (its events) did with the money, after it: the account `viewer` holds it took it from, or a purchase of `viewer`'s nothing could pay; null for anyone else's money (DESIGN §9.5). */
    "economy.paid_from": (ctx: ReadContext, events: readonly LedgerEvent[], viewer: EntityId) => PaidFrom | null;
    /** Whether nothing prices a narrated purchase where its payer is, who keeps money (DESIGN §9.5): it's then theirs with nothing charged until a price is set. */
    "economy.unpriced": (ctx: ReadContext, purchase: JsonObject) => boolean;
    /** The cash `who` has on them to hand over (`carriedCash`): what a payment in cash takes first and a cash claim tops up (DESIGN §9.4). Null when they keep no cash account. */
    "economy.carried_cash": (ctx: ReadContext, who: EntityId) => number | null;
    /** Who pays for a narrated purchase (DESIGN §9.5): its payer, the holder of an account or card it names as one, or the owner of a thing it names; the player character when it names no one. */
    "economy.purchaser": (ctx: ReadContext, purchase: JsonObject) => EntityId;
    /** Whom `who`'s fiduciary duty guards (DESIGN §25.1): them, their household and its members, and what any of them owns, four holders deep (`mayAct`'s fiduciary rule, ORG-SPEC §3.4). */
    "economy.interests": (ctx: ReadContext, who: EntityId) => EntityId[];
    /** Whom money given to a thing or a place goes to (DESIGN §9.4 typed money): a thing's owner (its `owner`, else the first of its `owners`), a place's business (`businessAt`); null for neither. */
    "economy.payee_of": (ctx: ReadContext, id: string) => EntityId | null;
    /**
     * The catalog row a thing's words name (`matchCatalog`), when it names a thing one keeps or hands
     * over (goods, food and drink, never a service such as "Cable or satellite TV"): its id, category,
     * price there and whether it is food or drink (ITEMS-SPEC §4.6, §5.3). Null when none does.
     */
    "economy.thing_type": (ctx: ReadContext, words: string, place: string | null) => { catalog: string; category: string; cents: number | null; food: boolean } | null;
  }
}

/** The catalog row, else the category, whose name a "Bought …" memo carries (the name `priceOf` gives it). */
function boughtRef(ctx: ReadContext, name: string): PriceRef | null {
  const named = (table: string): string | undefined => Object.entries(ctx.tables.get(table)?.rows ?? {}).find(([id, row]) => strOf(row?.name, id) === name)?.[0];
  const row = named("economy.catalog");
  if (row) return { catalog: row };
  const category = named("economy.categories");
  return category ? { category } : null;
}

function amountOf(v: JsonValue | undefined): number {
  return typeof v === "number" ? Math.round(v) : NaN;
}

/** Purchases in these categories become gear items. */
const PHYSICAL = new Set(["groceries_staples", "clothing", "electronics", "tools_hardware", "household_goods", "home_furnishings", "personal_care", "gifts", "alcohol", "medical"]);

/** What a vehicle purchase is charged under: no price category of the world's, so it never becomes a gear thing. */
const VEHICLE_CATEGORY = "vehicles";

/**
 * The vehicle class a purchase's words name as what it buys (DESIGN §9.5, `vehicles.named`): one
 * whose name ends the item's main noun ("flatbed truck", "jet ski", "a truck for work"), never one
 * that only says what another thing is of or for ("plane ticket", "bus pass", "car insurance",
 * "groceries for the boat"), nor when the purchase gives another category the world prices.
 */
function vehicleNamed(ctx: ReadContext, item: string, category: string): string | null {
  if (category !== "" && category !== VEHICLE_CATEGORY && rowOf(ctx, "economy.categories", category)) return null;
  const noun = itemName(item)?.noun;
  return noun ? (optionalQuery(ctx, "vehicles.named")?.(ctx, noun) ?? null) : null;
}

/** An `economy.buy`'s price, the catalog row it is priced as, a narrated price the charge doesn't match, and the vehicle class it buys. */
interface Quote {
  price: Price;
  row: string | null;
  narrated?: ChargeOptions["narrated"];
  vehicle?: VehiclePrice;
}

/**
 * What an `economy.buy` of `qty` costs (DESIGN §9.5). A price the player set on a chip (`exact`) is
 * charged as set. Otherwise the item's catalog row prices it: the row it names by id, or the row
 * that names it (`matchCatalog`); in lenient worlds a narrated price inside the row's band is
 * taken and one outside it clamped. Without a row, the stated price: the player's own (`stated`)
 * in full, the narration's alone capped at the world's `unpricedCap`. Then the band of the category
 * the purchase gives, or that the item names. Null when nothing prices it. A vehicle
 * (category `vehicles`, a class given, or words no catalog row names that name one as what they
 * buy, `vehicleNamed`) is one, at its class's used price, or its new price when the words say new; a
 * narrated price inside the class's band is taken and one outside it clamped.
 */
function quote(ctx: EffectContext, args: JsonObject, payer: EntityId, qty: number): Quote | null {
  const place = placeOfEntity(ctx.state, payer);
  const named = strOf(args.item);
  const given = strOf(args.category);
  const cls = strOf(args.class);
  const catalogRow = named === "" ? null : rowOf(ctx, "economy.catalog", named) ? named : matchCatalog(ctx, named, place, given);
  const vehicleFirst = given === VEHICLE_CATEGORY || cls !== "";
  const said = typeof args.price === "number" && args.price > 0 ? Math.round(args.price) : undefined;
  const wordsClass = vehicleFirst || catalogRow !== null ? null : vehicleNamed(ctx, named, given);
  const vehicle = vehicleFirst || wordsClass !== null ? (optionalQuery(ctx, "vehicles.priced")?.(ctx, [named, strOf(args.name)].filter((w) => w !== "").join(" "), place, cls || (wordsClass ?? undefined), args.new === true) ?? null) : null;
  if (vehicle) {
    const unit = said === undefined ? vehicle.cents : args.exact === true ? said : Math.min(vehicle.band.max, Math.max(vehicle.band.min, said));
    const clamped = said !== undefined && unit !== said;
    const price: Price = { cents: unit, unitCents: unit, band: vehicle.band, source: "catalog", clamped, name: vehicle.name, category: VEHICLE_CATEGORY };
    return { price, row: null, vehicle, ...(clamped && said !== undefined ? { narrated: { cents: said, limited: "band" as const } } : {}) };
  }
  const row = catalogRow;
  const category = given !== "" ? given : !row && rowOf(ctx, "economy.categories", named) ? named : "";
  const rowDef = row ? rowOf(ctx, "economy.catalog", row) : undefined;
  // A price taken as it is: the item keeps its row's name and category, else its own words and the category it gives.
  const asIs = (cents: number): Price => ({ cents, unitCents: Math.round(cents / qty), band: { min: cents, typical: cents, max: cents }, source: row ? "catalog" : "category", clamped: false, name: strOf(rowDef?.name, named || "something"), category: rowDef ? strOf(rowDef.category) : rowOf(ctx, "economy.categories", category) ? category : "misc" });
  if (said !== undefined && args.exact === true) return { price: asIs(said), row };
  if (row) {
    // The row's price there today, as the Buy options and the narrator's prices list it (`dayPriceOf`).
    const price = dayPriceOf(ctx, { catalog: row, qty, place, ...(said !== undefined ? { narrated: said } : {}) });
    if (price) return { price, row, ...(price.clamped && said !== undefined ? { narrated: { cents: said, limited: "band" as const } } : {}) };
  }
  if (said !== undefined) {
    const cents = Math.min(said, args.stated === true ? Infinity : unpricedCap(ctx.world));
    return { price: { ...asIs(cents), clamped: cents !== said }, row: null, ...(cents !== said ? { narrated: { cents: said, limited: "cap" as const } } : {}) };
  }
  const banded = category !== "" ? priceOf(ctx, { category, qty, place }, ctx.rng) : null;
  return banded ? { price: banded, row: null } : null;
}

/** A vehicle's details as a purchase or a make gives them: only the vehicle kind's own fields, each of its type. */
function vehicleDetails(v: JsonValue | undefined): VehicleDetails {
  const o = objOf(v);
  const out: VehicleDetails = {};
  for (const k of ["make", "model", "color", "plate", "tires", "fluids"] as const) {
    const raw = k === "color" ? (o.color ?? o.colour) : o[k];
    if (typeof raw === "string" && raw.trim() !== "") out[k] = raw.trim();
  }
  for (const k of ["year", "odometer_mi", "engine_hours", "condition", "fuel_pct", "value"] as const) if (typeof o[k] === "number" && Number.isFinite(o[k])) out[k] = o[k];
  return out;
}

/** What a payer may pay from, for a refusal to list: each account and card of theirs that pays, by name and id. */
function payChoices(ctx: ReadContext, payer: EntityId): string {
  const ways = accountsOf(ctx, payer, "spend").filter((id) => traitsOf(ctx, id)?.pays === true).flatMap((id) => [id, ...cardsOn(ctx.state, id).filter((c) => strOf(own(ctx.state.entities, c)?.fields.holder) === payer)]);
  return ways.length > 0 ? ways.map((id) => `${labelOf(ctx, id)} (${id})`).join(", ") : say("econ_nothing_of_theirs_pays");
}

/**
 * The account or card a buy's `method` names by id (DESIGN §9.5): one the payer may pay from is the
 * source; an id of anything else, or an id-shaped method naming nothing, is refused with the
 * choices. Words that aren't an id go by `namedSource` and `payMethodOf` as before (null here).
 */
function methodSource(ctx: ReadContext, payer: EntityId, words: string): { source: EntityId } | Rejection | null {
  const id = words.trim();
  const e = own(ctx.state.entities, id);
  if (e && (e.kind === "account" || e.kind === "card")) {
    const account = e.kind === "card" ? strOf(e.fields.account) : id;
    const holder = e.kind === "card" ? strOf(e.fields.holder) : payer;
    if (holder === payer && canSpend(ctx.state, account, payer)) return { source: id };
    return reject("bad_method", say("why_payer_cant_pay_from_id_they_can", { payer: labelOf(ctx, payer), id: labelOf(ctx, id), payer2: payChoices(ctx, payer) }));
  }
  if (/^[a-z][a-z0-9]*(?:_[a-z0-9]+)+$/.test(id)) return reject("bad_method", say("why_no_account_or_card_id_payer_can", { id: id, payer: labelOf(ctx, payer), payer2: payChoices(ctx, payer) }));
  return null;
}

function emptyHooks(): FinanceHooks {
  return { fields: {}, flows: [], amounts: {}, worth: [], sales: [], views: [], summaries: [], tasks: [] };
}

function partyKindOf(ctx: ReadContext, id: EntityId): PartyKind | null {
  const kind = own(ctx.state.entities, id)?.kind ?? "";
  if (!kind || !isParty(ctx, id)) return null;
  for (const k of ["business", "trust", "household", "group"] as const) if (kindIs(ctx.registry, ctx.world, kind, k)) return k;
  return "person";
}

/** The foundation's money surface for modules (`FinanceRegistry.api`). */
function makeApi(hooks: FinanceHooks): FinanceApi {
  return {
    classOf: (books, account) => classOf(books, account),
    traitsOf: (books, account) => traitsOf(books, account),
    ownersOf: (state, entity) => ownersOf(state, entity),
    shareOf: (state, entity, party) => shareOf(state, entity, party),
    interestsOf: (ctx, who) => interestsOf(ctx, who),
    paysFor: (ctx, who, to, from, deposit) => paysFor(ctx, who, to, from, { deposit }),
    landsInReach: (ctx, who, account, from) => landsInReach(ctx, who, account, from),
    accountsOf: (books, party, right) => accountsOf(books, party, right ?? "sees"),
    balance: (state, account) => balance(state, account),
    available: (ctx, account) => availableOf(ctx, account) + overdraftRoom(ctx, account),
    product: (ctx, account) => productOf(ctx, account),
    depositAccount: (ctx, party, except) => depositAccount(ctx, party, except),
    partyKind: (ctx, id) => partyKindOf(ctx, id),
    feature: (ctx, party, feature) => featureFor(ctx, party, feature),
    outside: (id) => external(id),
    mayUse: (ctx, party, account, side) => mayUse(ctx, party, account, side),
    pay: (ctx, p) => payWith(hooks, ctx, p),
    post: (ctx, lines, meta) => postWith(ctx, lines, meta),
    note: (ctx, who, cls, line, fields, at = ctx.state.clock) => notice(cls, line, fields, who, at),
    money: (ctx, cents) => formatMoney(cents, ctx.world.currency),
    split: (cents, splits, rest) => splitAmount(cents, splits, rest),
    occurrences: (ctx, schedule, from, to, start, most) => occurrences(chatWorld(ctx), schedule, from, to, start, undefined, most).map((o) => o.at),
    businessDay: (ctx, day, roll) => businessDay(calendarIn(ctx), day, roll),
    flows: (ctx) => allFlows(hooks, ctx),
    openAccount: (ctx, spec) => openAccount(ctx, spec),
    applyCredit: (ctx, who, app) => {
      const made = creditApplication(ctx, who, app);
      if ("code" in made) return made;
      return made.decision.approved ? made.events : reject("declined", made.decision.reason);
    },
    securedBy: (state, asset) =>
      Object.keys(state.entities)
        .filter((id) => own(state.entities, id)?.kind === "account" && own(state.entities, id)?.fields.secured_by === asset)
        .sort(),
    netWorth: (ctx, party) => netWorth(hooks, ctx, party),
  };
}

/** A module's payment, paid the way the foundation pays everything. */
function payWith(hooks: FinanceHooks, ctx: ReadContext, p: Payment): LedgerEvent[] | Rejection {
  const from = own(ctx.state.entities, p.from);
  if (!from) return reject("missing_entity", say("why_no_party", { party: labelOf(ctx, p.from) }));
  const account = from.kind === "account" ? p.from : undefined;
  const payer = account ? holdersOf(ctx.state, account).find((h) => canSpend(ctx.state, account, h)) : p.from;
  if (!payer) return reject("not_owner", say("why_no_one_can_pay_from_from", { from: labelOf(ctx, p.from) }));
  const to = own(ctx.state.entities, p.to);
  const opts: ChargeOptions = { method: (p.method as PayMethod | undefined) ?? (account ? "auto" : "account"), ...(account ? { source: account } : {}), ...(p.kind ? { kind: p.kind } : {}), ...(p.category ? { category: p.category } : {}), ...(p.flow ? { flow: p.flow } : {}) };
  if (to?.kind === "account") {
    const holder = holdersOf(ctx.state, p.to)[0];
    if (holder === payer) return move(ctx, account ?? depositAccount(ctx, payer) ?? "", p.to, p.cents, p.memo, { cap: true });
    return charge(hooks, ctx, payer, p.cents, p.memo, { ...opts, ...(holder ? { payee: holder } : {}), deposit: p.to });
  }
  if (to && isParty(ctx, p.to)) return charge(hooks, ctx, payer, p.cents, p.memo, { ...opts, payee: p.to, ...(p.deposit ? { deposit: p.deposit } : {}) });
  return charge(hooks, ctx, payer, p.cents, p.memo, { ...opts, counterparty: p.counterparty ?? p.to });
}

/**
 * A module's posting of any lines: checked as the fold checks it (unless unchecked), with its journal
 * lines, and the bands of band-only parties whose outside accounts it moves.
 */
function postWith(ctx: ReadContext, lines: PostingLine[], meta: PostMeta): LedgerEvent[] | Rejection {
  const clean = lines.filter((l) => l.amount !== 0);
  if (clean.length < 2 || clean.reduce((a, l) => a + l.amount, 0) !== 0) return reject("unbalanced", say("why_flow_doesnt_balance", { flow: meta.memo }));
  const bands: LedgerEvent[] = [];
  for (const l of clean) {
    const party = l.account.startsWith("economy.external:") ? l.account.slice("economy.external:".length) : "";
    if (party !== "" && own(ctx.state.entities, party) && !hasLedger(ctx, party) && ctx.levelOf(party, "money") >= 1) bands.push(...l1Move(ctx.state, party, l.amount));
  }
  return asUnit([...posting(clean, { memo: meta.memo, ...(meta.kind ? { kind: meta.kind } : {}), ...(meta.category ? { category: meta.category } : {}), ...(meta.counterparty ? { counterparty: meta.counterparty } : {}), ...(meta.payer ? { payer: meta.payer } : {}), ...(meta.flow ? { flow: meta.flow } : {}) }), ...bands]);
}

/** A party's money that's spendable now: what they can spend from (cash carried, accounts, credit left). */
function spendableNow(ctx: ReadContext, who: EntityId): number {
  let total = 0;
  for (const id of accountsOf(ctx, who, "spend")) {
    const t = traitsOf(ctx, id);
    if (!t?.pays || t.locked) continue;
    total += Math.max(0, availableOf(ctx, id) + overdraftRoom(ctx, id));
  }
  return Math.min(total, Number.MAX_SAFE_INTEGER);
}

/**
 * What a seller sells by those words (ITEMS-SPEC §6.3): the one thing of theirs (on them, or theirs
 * where they are) the words name, as the resolver reads them from the seller; null when the seller
 * is no one, is the payer, or has no such thing (a shop's goods are made new).
 */
function soldThing(ctx: ReadContext, seller: EntityId, words: string, payer: EntityId): EntityId | null {
  if (seller === "" || seller === payer || !own(ctx.state.entities, seller) || words.trim() === "") return null;
  const theirs = (id: EntityId): boolean => possessorOf(ctx, id) === seller || (possessorOf(ctx, id) === null && whoseOf(ctx, id).owners.includes(seller));
  const found = findThings(ctx, words, { actor: seller, viewer: ctx.world.pov, scope: "here" }).filter((c) => theirs(c.id) && !c.secret);
  const first = found[0];
  const best = first ? found.filter((c) => c.full === first.full && c.rank === first.rank) : [];
  return best.length === 1 && best[0] ? best[0].id : null;
}

/**
 * Where a new thing bought ends up (ITEMS-SPEC §4.1, §5.3 step 4): where the purchase says (`at`: a
 * place by id or name, or "home"); else on the buyer when they can carry it, at the buyer's home when
 * it is too big to carry (by its type, volume, name or category; where they stand when they have no
 * home), and where they stand when nothing says how big it is.
 */
function boughtSpot(ctx: ReadContext, payer: EntityId, fields: JsonObject, atWords: string, name: string): { in: EntityId } | { place: string } {
  const here = placeOfEntity(ctx.state, payer);
  const homeOf = own(ctx.state.entities, payer)?.fields.home;
  const home = typeof homeOf === "string" && own(ctx.world.places, homeOf) ? homeOf : null;
  let said = "";
  try {
    const v = atWords === "" ? "" : (JSON.parse(atWords) as unknown);
    said = typeof v === "string" ? v.trim() : "";
  } catch {
    said = atWords.trim();
  }
  if (said !== "") {
    if (/^(?:home|(?:their|his|her|my|your) home)$/i.test(said) && home !== null) return { place: home };
    const place = placeSaid(ctx.registry, ctx.world, ctx.state, said);
    if (place !== null) return { place };
  }
  const size = sizeOfDef(ctx, "item", fields, name).size;
  const ceiling = thingsConfigOf(ctx.world).sizes.ceiling;
  if (size === "unknown") return here !== null ? { place: here } : { in: payer };
  if (size === "part" || size === "vehicle" || sizeRank(size) > sizeRank(ceiling)) {
    if (home !== null) return { place: home };
    return here !== null ? { place: here } : { in: payer };
  }
  return { in: payer };
}

/**
 * The payer of a narrated purchase, and the account or card it names (DESIGN §9.5): a card or an
 * account named as the payer is its holder's, paying with it, and so is a card's plastic in gear (the
 * card whose `item` it is); a way of paying named as the payer is the player character's.
 */
function purchaser(p: JsonObject, ctx: ReadContext): { payer: EntityId; from?: EntityId; method?: string } {
  const named = strOf(p.payer);
  const said = { ...(typeof p.method === "string" ? { method: p.method } : {}), ...(typeof p.from === "string" ? { from: p.from } : {}) };
  if (named === "") return { payer: ctx.world.pov, ...said };
  const e = own(ctx.state.entities, named);
  const direct = e?.kind === "account" || e?.kind === "card";
  const plastic = e && !direct && !isParty(ctx, named) ? Object.keys(ctx.state.entities).find((id) => own(ctx.state.entities, id)?.kind === "card" && own(ctx.state.entities, id)?.fields.item === named) : undefined;
  const instrument = direct ? named : plastic;
  if (instrument !== undefined) {
    const card = own(ctx.state.entities, instrument);
    const holder = card?.kind === "card" ? strOf(card.fields.holder) : (holdersOf(ctx.state, instrument).find((h) => canSpend(ctx.state, instrument, h)) ?? "");
    if (holder !== "" && own(ctx.state.entities, holder)) return { payer: holder, method: said.method ?? "auto", from: said.from ?? instrument };
  }
  const pov = ctx.world.pov;
  if (!e) return payMethodOf(named) !== "auto" || namedSource(ctx, pov, named) !== null ? { payer: pov, method: said.method ?? named, ...(said.from ? { from: said.from } : {}) } : { payer: named, ...said };
  const owner = strOf(e.fields.owner);
  if (!isParty(ctx, named) && owner !== "" && own(ctx.state.entities, owner)) {
    return { payer: owner, method: said.method ?? payMethodOf(`${e.name} ${named.replace(/_/g, " ")}`), ...(said.from ? { from: said.from } : {}) };
  }
  return { payer: named, ...said };
}

/** An id as authors write one (lower snake_case, no spaces): what a misspelt reference looks like, unlike an outside party's name in words. */
const ID_SHAPED = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/;

function registerRest(r: CoreRegistry, hooks: FinanceHooks): void {
  const chargeService: ChargeService = (ctx, payer, cents, memo, opts) => charge(hooks, ctx, payer, cents, memo, opts);
  r.service("economy.charge", chargeService);
  r.service("economy.transfer", (ctx, from, to, cents, memo, method) => transfer(hooks, ctx, from, to, cents, memo, method));
  r.service("economy.lose", loseWith);
  r.service("economy.set_cash", setCash);
  r.service("economy.claim_cash", claimCash);
  r.service("economy.reprice", reprice);
  r.service("economy.adjust", (ctx, account, cents) => {
    if (own(ctx.state.entities, account)?.kind !== "account") return reject("not_account", say("why_account_isnt_an_account", { account: labelOf(ctx, account) }));
    if (!Number.isSafeInteger(cents) || cents === 0) return reject("bad_amount", say("why_an_adjustment_is_a_whole_amount_other"));
    const lines: PostingLine[] = [
      { account, amount: cents },
      { account: CORRECTION_ACCOUNT, amount: -cents },
    ];
    // An account not yet open opens first, as showing it would: the correction moves the balance the GM sees on it.
    const opener = openerOf(ctx.state, account);
    const opening = opener !== null && !isOpened(ctx.state, account, opener) ? openingEvent(ctx, opener) : null;
    return asUnit([...(opening ? [opening] : []), ...posting(lines, { memo: say("memo_correction"), kind: "adjustment", category: "correction" })]);
  });
  r.service("economy.reopen", (ctx, account, cents) => {
    const opener = ownersOf(ctx.state, account)[0]?.party ?? "";
    if (own(ctx.state.entities, account)?.kind !== "account" || !own(ctx.state.entities, opener) || !isMaterialized(ctx.state, opener, "money") || !Number.isSafeInteger(cents) || cents === 0) return [];
    const lines: PostingLine[] = [
      { account, amount: cents },
      { account: external(opener), amount: -cents },
    ];
    return posting(lines, { memo: say("memo_opening_balance_changed"), kind: "adjustment", category: "opening" });
  });
  r.service("economy.other_way", otherWay);
  r.service("economy.open_account", openAccount);

  r.query("wealth", (ctx, who) => wealthOf(hooks, ctx, who));
  r.query("can_afford", (ctx, who, cents) => canAfford(hooks, ctx, who, cents, spendableNow(ctx, who)));
  r.query("economy.net_worth", (ctx, who) => (hasLedger(ctx, who) ? netWorth(hooks, ctx, who) : null));
  r.query("economy.price", (ctx, ref, rng) => priceOf(ctx, ref, rng));
  r.query("economy.interests", (ctx, who) => [...interestsOf(ctx, who)].sort());
  // Organizations' members (ORG-SPEC §3.2): a business's and a trust's owners; a business's `member_of` officers come from the group's, and every employer's staff from employment's.
  const ownerRows = (ctx: MembershipContext, org: EntityId): OrgMember[] => {
    const owners = ownersIn(own(ctx.state.entities, org)?.fields ?? {});
    // A listed company's owners hold their units' share of all of them, the public's included (§27.10 Listing).
    return owners.map((o) => ({ who: o.party, how: "owner", role: o.role, share: shareOf(ctx.state, org, o.party) }));
  };
  r.membership("business", ownerRows);
  r.membership("trust", ownerRows);
  r.query("economy.bought_band", (ctx, name, qty, who) => {
    const ref = boughtRef(ctx, name);
    const price = ref ? priceOf(ctx, { ...ref, place: placeOfEntity(ctx.state, who) }) : null;
    return price ? { min: price.band.min * qty, max: price.band.max * qty } : null;
  });
  r.query("economy.offers", (ctx, who) => offersAtPlace(ctx, placeOfEntity(ctx.state, who)));
  r.query("economy.credit_products", (ctx) => creditProducts(ctx).map((p) => ({ value: p.product, label: p.label })));
  r.query("economy.offers_at", (ctx, place) => offersAtPlace(ctx, place));
  r.query("economy.item_choices", (ctx, text, who) => {
    const place = placeOfEntity(ctx.state, who);
    const item = itemName(text);
    const said = new Set(item ? [...item.words, ...(item.trailing?.words ?? [])] : []);
    const rows = ctx.tables.get("economy.catalog")?.rows ?? {};
    const near = Object.keys(rows)
      .sort()
      .map((id) => ({ id, shared: [...catalogName(id, strOf(rows[id]?.name, id)).words].filter((w) => said.has(w)).length }))
      .filter((x) => x.shared > 0)
      .sort((a, b) => b.shared - a.shared)
      .slice(0, 6);
    const out: Offer[] = [];
    for (const { id } of near) {
      const price = dayPriceOf(ctx, { catalog: id, place });
      if (price) out.push({ item: id, name: price.name, cents: price.unitCents, category: price.category });
    }
    for (const offer of offersAtPlace(ctx, place)) if (!out.some((o) => o.item === offer.item)) out.push(offer);
    return out.slice(0, 12);
  });
  r.query("economy.people_money", (ctx) => buildPeopleMoney(hooks, ctx));
  r.query("economy.finance", (ctx, party, player) => buildFinanceView(hooks, ctx, party, player));
  r.query("economy.summary", (ctx, who): MoneySummary => moneySummary(hooks, ctx, who));
  r.query("economy.holders", (ctx, entity) => holdersOf(ctx.state, entity));
  r.query("economy.paid_from", paidFrom);
  r.query("economy.carried_cash", carriedCash);
  r.query("economy.unpriced", (ctx, p) => {
    const { payer } = purchaser(p, ctx);
    const item = strOf(p.item);
    const category = strOf(p.category);
    // Priced as `economy.buy` prices it: a price set or narrated, a catalog row that names the item, a category's band, or a vehicle class; a property by its asking price or its value.
    const set = (typeof p.price === "number" && p.price > 0) || (typeof p.playerPrice === "number" && p.playerPrice > 0);
    if (typeof p.property === "string" && p.property !== "") {
      const id = own(ctx.state.entities, p.property)?.kind === "property" ? p.property : propertyAt(ctx.state, p.property);
      const f = id ? (own(ctx.state.entities, id)?.fields ?? {}) : {};
      return !set && !(numOf(f.asking_price) > 0 || numOf(f.value) > 0) && own(ctx.state.entities, payer) !== undefined && ctx.levelOf(payer, "money") >= 1;
    }
    // A vehicle as `quote` takes one: the category or a class given, else a class the words name as what they buy (`vehicleNamed`).
    const cls = strOf(p.class) || (category === VEHICLE_CATEGORY || rowOf(ctx, "economy.catalog", item) ? "" : (vehicleNamed(ctx, item, category) ?? ""));
    const vehicle = item !== "" && (category === VEHICLE_CATEGORY || cls !== "") && optionalQuery(ctx, "vehicles.priced")?.(ctx, item, placeOfEntity(ctx.state, payer), cls || undefined, p.new === true) != null;
    const priced = set || vehicle || !!rowOf(ctx, "economy.categories", category) || (item !== "" && (!!rowOf(ctx, "economy.catalog", item) || !!rowOf(ctx, "economy.categories", item) || matchCatalog(ctx, item, placeOfEntity(ctx.state, payer), category) !== null));
    return !priced && own(ctx.state.entities, payer) !== undefined && ctx.levelOf(payer, "money") >= 1;
  });
  r.query("economy.purchaser", (ctx, p) => purchaser(p, ctx).payer);
  r.query("economy.payee_of", (ctx, id) => {
    const thing = own(ctx.state.entities, id);
    if (thing) return strOf(thing.fields.owner) || (ownersIn(thing.fields)[0]?.party ?? null);
    return own(ctx.world.places, id) ? businessAt(ctx, id) : null;
  });
  r.query("economy.thing_type", (ctx, words, place) => {
    const row = matchCatalog(ctx, words, place);
    const def = row ? rowOf(ctx, "economy.catalog", row) : undefined;
    const category = strOf(def?.category);
    if (!row || !(PHYSICAL.has(category) || hasOwn(FOOD_AND_DRINK, category))) return null;
    return { catalog: row, category, cents: priceOf(ctx, { catalog: row, place })?.unitCents ?? null, food: hasOwn(FOOD_AND_DRINK, category) };
  });

  // Ledger 1.10 as an adviser: a posting that draws on an account that is not open, or past what it covers, stands and says so.
  r.guard({ type: "post", validate: () => null, advise: (e, ctx) => (e.type === "post" ? fundsAdvice(ctx, e.lines) : null) });
  r.formula("wealth", (ctx, who) => wealthOf(hooks, ctx, String(who ?? ctx.world.pov)));
  r.formula("can_afford", (ctx, who, cents) => ctx.query("can_afford")(ctx, String(who ?? ctx.world.pov), Number(cents ?? 0)));
  r.formula("net_worth", (ctx, who) => netWorth(hooks, ctx, String(who ?? ctx.world.pov)));
  r.formula("balance", (ctx, account) => balance(ctx.state, String(account ?? "")));
  r.formula("price", (ctx, item) => priceOf(ctx, { catalog: String(item ?? "") })?.cents ?? priceOf(ctx, { category: String(item ?? "") })?.cents ?? 0);
  // Whether `who` holds a thing (any role on an owners list, its owner, a card's holder) or can spend from an account.
  r.formula("holds", (ctx, who, thing) => heldBy(ctx.state.entities, String(thing ?? ""), String(who ?? ctx.world.pov)));
  r.formula("spends", (ctx, who, account) => canSpend(ctx.state, String(account ?? ""), String(who ?? ctx.world.pov)));
  // Whether `who` manages an account (by a managing role on it, or on the business or trust that holds it) or a business or a trust (DESIGN §25.1).
  r.formula("manages", (ctx, who, thing) => {
    const id = String(thing ?? "");
    const by = String(who ?? ctx.world.pov);
    return own(ctx.state.entities, id)?.kind === "account" ? managesAccount(ctx, id, by) : managesParty(ctx.state, id, by);
  });
  r.formula("is_credit", (ctx, account) => traitsOf(ctx, String(account ?? ""))?.liability === true);
  r.formula("money_feature", (ctx, feature, who) => (FINANCE_FEATURES as readonly string[]).includes(String(feature)) && featureFor(ctx, String(who ?? ctx.world.pov), String(feature) as FinanceFeature));
  r.formula("credit_score", (ctx, who) => currentScore(ctx, String(who ?? ctx.world.pov)) ?? 0);

  registerEffects(r, hooks);
  registerActions(r);

  // Openings first, so the money engine sees every authored balance.
  r.process({ id: "economy.accounts", domain: "money", minLevel: 3, standing: true, step: (slot, ctx) => openAccounts(ctx, slot) });
  r.process({ id: "economy.money", domain: "money", minLevel: MONEY_STEP_LEVEL, standing: true, step: (slot, ctx, rng) => moneyStep(hooks, slot, ctx, rng) });
  // Below the money step, a character's plan to pay or lend is still carried out and settled.
  r.process({ id: "economy.plans", domain: "money", minLevel: 0, standing: true, step: (slot, ctx, rng) => planStep(hooks, slot, ctx, rng) });
  r.materializer({ domain: "money", version: 2, versions: [1, 2], materialize: (entity, ctx, rng, version) => materializeMoney(entity, ctx, rng, version) });

  /**
   * The Money section (DESIGN §6, §6.11): the POV's money at its Money level. In `scene` scope, the
   * money of each person with it, as theirs to know (their wealth band); in `gm`, that of anyone there.
   */
  const moneyLines = (ctx: ReadContext, scope: FeedScope): FeedLine[] => {
    const pov = ctx.world.pov;
    const level = ctx.levelOf(pov, "money");
    if (level === 0) return [];
    const lines: FeedLine[] = [];
    if (level === 1 || !hasLedger(ctx, pov)) lines.push({ text: say("feed_how_well_off_you_are_pov", { pov: wealthOf(hooks, ctx, pov) }), known: "pov" });
    else {
      const mine = accountsOf(ctx, pov);
      const firstTransactional = mine.find((id) => traitsOf(ctx, id)?.transactional);
      const shown = mine.filter((id) => level >= 3 || classOf(ctx, id) === "cash" || id === firstTransactional);
      const parts = shown.map((id) => {
        const b = balance(ctx.state, id);
        const name = own(ctx.state.entities, id)?.name ?? id;
        return traitsOf(ctx, id)?.liability ? say("feed_name_owes_currency", { name: name, currency: formatMoney(-b, ctx.world.currency) }) : `${name} ${formatMoney(b, ctx.world.currency)}`;
      });
      if (parts.length > 0) lines.push({ text: say("feed_balances_now_parts", { parts: parts.join("; ") }), known: "pov" });
    }
    if (scope === "player") return lines;
    const here = placeOfEntity(ctx.state, pov);
    for (const id of Object.keys(ctx.state.entities).sort()) {
      const e = own(ctx.state.entities, id);
      if (!e || id === pov || !kindIs(ctx.registry, ctx.world, e.kind, "person") || isGone(ctx.state, id) || !together(ctx.world, here, placeOfEntity(ctx.state, id))) continue;
      const text = say("feed_name_s_money_id", { name: e.name, id: wealthOf(hooks, ctx, id) });
      if (canSeeEntity(ctx.registry, ctx.world, ctx.state, pov, id)) lines.push({ text, known: "scene", who: e.name });
      else if (scope === "gm") lines.push({ text, known: "gm" });
    }
    return lines;
  };
  r.renderer({ slot: "money", label: "Your character's money", render: (ctx) => moneyLines(ctx, "player").map((l) => l.text), feed: moneyLines });
  // What is sold where the player character is, at the engine's price there today (DESIGN §9.5): the
  // narrator states these when a purchase or a price comes up, while Settings → Narrator → Prices is on.
  r.renderer({
    slot: "money",
    source: PRICES_SOURCE,
    label: "Prices of what is sold where your character is",
    render(ctx) {
      const pov = ctx.world.pov;
      const place = placeOfEntity(ctx.state, pov);
      const offers = ctx.levelOf(pov, "money") === 0 || place === null ? [] : offersAtPlace(ctx, place);
      if (place === null || offers.length === 0) return [];
      const taxed = featureFor(ctx, pov, "sales_tax") ? say("feed_before_sales_tax") : "";
      return [say("feed_prices_at", { place: labelOf(ctx, place), taxed, offers: offers.map((o) => `${o.name} ${formatMoney(o.cents, ctx.world.currency)}`).join("; ") })];
    },
  });
  r.renderer({ slot: "property", label: "Property your character holds a part in", render: (ctx) => propertyLines(ctx, "player").map((l) => l.text), feed: propertyLines });
  r.view({ panel: "economy.money", build: (ctx) => buildMoneyView(hooks, ctx) as unknown as JsonValue });

  // A narrated purchase or transfer is the story's (DESIGN §9.5): it never fails for cover. It goes
  // the payer's way, and when nothing covers it, it runs a debt on a way that can
  // (`ChargeOptions.story`); with none, a purchase is the payer's with nothing charged and a transfer
  // moves nothing, a Not tracked receipt. Cash and savings never go below zero.
  r.proposal({
    type: "purchase",
    boundField: "money",
    validate(p, ctx) {
      const { payer } = purchaser(p, ctx);
      if (!own(ctx.state.entities, payer)) return reject("missing_entity", say("why_no_payer_payer", { payer: labelOf(ctx, payer) }));
      if (!isParty(ctx, payer)) return reject("bad_payer", say("why_a_payer_must_be_an_account_holder"));
      // Nothing pricing it doesn't refuse it: what was bought is the payer's, with nothing charged
      // until a price is set (`economy.unpriced`).
      // A property bought (`property`: a property, or a place one is made of) needs the property or place.
      if (typeof p.property === "string" && p.property !== "") return own(ctx.state.entities, p.property)?.kind === "property" || own(ctx.world.places, p.property) ? null : reject("missing_property", say("why_no_property_or_place_property", { property: labelOf(ctx, p.property) }));
      return strOf(p.item) === "" && strOf(p.category) === "" ? reject("bad_proposal", say("why_a_purchase_needs_an_item_or_a")) : null;
    },
    // `playerPrice` (minor units) is the price the player set on a chip, charged as set; `owned` says
    // the thing is the payer's already (an unpriced purchase priced later), so only its charge is
    // made. The engine adds both, never a model (`inMinorUnits` drops them from model output). A
    // `seller` who has the thing sells it (ITEMS-SPEC §6.3); `size` and `at` say how big a new thing
    // is and where it ends up (§5.2). A vehicle (`class`, `details`) may be financed (`finance`:
    // `down`, `term` in months), a loan it secures. A property (`property`, with `down`,
    // `term_months` and `live`) is bought by `economy.property_buy`, made from a place that has none;
    // one the payer has already is only charged there, as a property is bought, never at a till.
    toEffects: (p, ctx) => {
      const { payer, from, method } = purchaser(p, ctx);
      const set = typeof p.playerPrice === "number" && p.playerPrice > 0 ? p.playerPrice : undefined;
      const price = set ?? (typeof p.price === "number" ? p.price : undefined);
      const seller = strOf(p.seller);
      const finance = objOf(p.finance);
      const down = typeof finance.down === "number" ? finance.down : typeof p.down === "number" ? p.down : undefined;
      const term = typeof finance.term === "number" ? finance.term : typeof p.term_months === "number" ? p.term_months : undefined;
      const property = strOf(p.property);
      if (property !== "") {
        return [{ type: "economy.property_buy", args: { party: payer, property, ...(price !== undefined ? { price } : {}), ...(down !== undefined ? { down } : {}), ...(term !== undefined ? { term_months: term } : {}), ...(from !== undefined ? { from } : {}), ...(p.live === true ? { live: true } : {}), ...(strOf(p.item) !== "" ? { name: strOf(p.item) } : {}), ...(p.owned === true ? { owned: true } : {}), story: true } }];
      }
      const financed = down !== undefined || term !== undefined ? { ...(down !== undefined ? { down } : {}), ...(term !== undefined ? { term_months: term } : {}), finance: true } : {};
      return [{ type: "economy.buy", args: { payer, item: strOf(p.item), category: strOf(p.category), name: strOf(p.name), qty: typeof p.qty === "number" ? p.qty : 1, ...(price !== undefined ? { price } : {}), ...(set !== undefined ? { exact: true } : {}), ...(method !== undefined ? { method } : {}), ...(from !== undefined ? { from } : {}), ...(p.owned === true ? { keep: false } : {}), ...(seller !== "" && seller !== payer ? { seller } : {}), ...(isSize(p.size) ? { size: p.size } : {}), ...(typeof p.at === "string" && p.at.trim() !== "" ? { at: JSON.stringify(p.at.trim()) } : {}), ...(typeof p.class === "string" && p.class !== "" ? { class: p.class } : {}), ...(p.new === true ? { new: true } : {}), ...(isRecord(p.details) ? { details: p.details } : {}), ...financed, story: true } }];
    },
  });
  r.proposal({
    type: "transfer",
    boundField: "money",
    validate(p, ctx) {
      if (!own(ctx.state.entities, strOf(p.from)) || !own(ctx.state.entities, strOf(p.to))) return reject("missing_entity", say("why_a_transfer_needs_a_payer_and_a"));
      const payer = transferParty(ctx, strOf(p.from), "from");
      if ("code" in payer) return payer;
      const payee = transferParty(ctx, strOf(p.to), "to");
      if ("code" in payee) return payee;
      const cents = transferCents(p);
      return Number.isFinite(cents) && cents > 0 ? null : reject("bad_amount", say("why_a_transfer_needs_a_positive_amount"));
    },
    // `method`: how the money changed hands ("cash" for bills handed over).
    toEffects: (p) => [{ type: "economy.transfer", args: { from: strOf(p.from), to: strOf(p.to), cents: transferCents(p), memo: strOf(p.memo, say("memo_payment")), ...(typeof p.method === "string" ? { method: p.method } : {}), story: true } }],
  });

  r.lint({
    code: "economy.accounts",
    check(world) {
      const issues: LintIssue[] = [];
      const isPartyDef = (id: string): boolean => {
        const e = own(world.entities, id);
        return !!e && e.kind !== "account" && e.kind !== "card" && e.kind !== "flow";
      };
      const products = objOf(objOf(world.packs.economy?.config).products);
      for (const e of Object.values(world.entities)) {
        if (e.kind !== "account") continue;
        const owners = ownersIn(e.fields);
        if (owners.length === 0) issues.push({ severity: "error" as const, code: "economy.accounts", message: say("lint_account_name_has_no_owners", { name: e.name }), path: `entities.${e.id}.fields.owners` });
        for (const [i, o] of owners.entries()) if (!isPartyDef(o.party)) issues.push({ severity: "error" as const, code: "economy.accounts", message: say("lint_account_name_s_owner_party_isnt_someone", { name: e.name, party: o.party }), path: `entities.${e.id}.fields.owners.${i}` });
        if (Array.isArray(e.fields.owners)) for (const [i, o] of e.fields.owners.entries()) if (!isOwnerRole(objOf(o).role)) issues.push({ severity: "warning" as const, code: "economy.accounts", message: say("lint_account_name_s_owner_i_has_no", { name: e.name, i: i + 1 }), path: `entities.${e.id}.fields.owners.${i}.role` });
        const product = strOf(e.fields.product);
        if (product !== "" && !own(products, product) && !isAccountClass(product)) issues.push({ severity: "error" as const, code: "economy.accounts", message: say("lint_account_name_names_a_product_product_thats", { name: e.name, product: product }), path: `entities.${e.id}.fields.product` });
        if (product === "" && strOf(e.fields.type) === "") issues.push({ severity: "error" as const, code: "economy.accounts", message: say("lint_account_name_has_no_product", { name: e.name }), path: `entities.${e.id}.fields.product` });
        for (const field of ["autopay_from", "overdraft_link", "secured_by"]) {
          const v = strOf(e.fields[field]);
          if (v !== "" && !own(world.entities, v)) issues.push({ severity: "error" as const, code: "economy.accounts", message: say("lint_account_name_s_field_names_v_which", { name: e.name, field: field.replace(/_/g, " "), v: v }), path: `entities.${e.id}.fields.${field}` });
        }
        // A loan's, a card's or a line's opening is what's owed, a negative amount: entered positive, it opens in credit, owes nothing and closes as paid off at its first bill.
        const productClass = objOf(own(products, product)).class;
        const cls = isAccountClass(productClass) ? productClass : isAccountClass(product) ? product : LEGACY_TYPE_CLASS[strOf(e.fields.type)];
        const opening = e.fields.opening;
        if (cls !== undefined && CLASS_TRAITS[cls].liability && typeof opening === "number" && opening > 0) {
          const owed = formatMoney(opening, world.currency);
          issues.push({ severity: "warning", code: "economy.accounts", message: say("lint_account_name_is_a_cls_opened_in", { name: e.name, cls: CLASS_TRAITS[cls].label.toLowerCase(), owed: owed }), path: `entities.${e.id}.fields.opening`, fix: { label: `Make it ${owed} owed`, ops: [{ op: "add", path: pointerOf(["entities", e.id, "fields", "opening"]), value: -opening }] } });
        }
        // How a loan is paid back, when its author says nothing of it: on its product's statement day, over its product's term, or all at its first bill where the product sets none.
        if (cls !== undefined && CLASS_TRAITS[cls].installment && ["due_day", "payment", "months_left"].every((k) => e.fields[k] === undefined || e.fields[k] === "")) issues.push({ severity: "info", code: "economy.accounts", message: say("lint_loan_name_sets_no_due_day_payment", { name: e.name }), path: `entities.${e.id}.fields.due_day` });
      }
      for (const [id, p] of Object.entries(products)) if (!isAccountClass(objOf(p).class)) issues.push({ severity: "error" as const, code: "economy.accounts", message: say("lint_product_id_has_no_class_the_engine", { id: id }), path: `packs.economy.config.products.${id}.class` });
      for (const key of Object.keys(objOf(objOf(world.packs.economy?.config).features))) if (!(key in FEATURE_DEFS)) issues.push({ severity: "warning" as const, code: "economy.accounts", message: say("lint_theres_no_money_feature_key_the_toggle", { key: key }), path: `packs.economy.config.features.${key}` });
      for (const e of Object.values(world.entities)) {
        if (e.kind === "card") {
          const account = own(world.entities, strOf(e.fields.account));
          if (!account || account.kind !== "account") issues.push({ severity: "error" as const, code: "economy.accounts", message: say("lint_card_name_isnt_on_an_account", { name: e.name }), path: `entities.${e.id}.fields.account` });
          else if (!ownersIn(account.fields).some((o) => o.party === strOf(e.fields.holder))) issues.push({ severity: "error" as const, code: "economy.accounts", message: say("lint_card_name_s_holder_doesnt_hold_name2", { name: e.name, name2: account.name }), path: `entities.${e.id}.fields.holder` });
          const item = strOf(e.fields.item);
          if (item !== "" && !own(world.entities, item)) issues.push({ severity: "error" as const, code: "economy.accounts", message: say("lint_card_name_s_gear_card_item_isnt", { name: e.name, item: item }), path: `entities.${e.id}.fields.item` });
        }
        if (e.kind === "flow") {
          for (const side of ["from", "to"]) if (strOf(e.fields[side]) === "") issues.push({ severity: "error" as const, code: "economy.accounts", message: say("lint_flow_name_has_no_side", { name: e.name, side: side }), path: `entities.${e.id}.fields.${side}` });
          // A payer or payee that names no entity is an outside party by that name: money from or to nowhere when it was meant as an id.
          for (const side of ["from", "to"]) {
            const v = strOf(e.fields[side]);
            if (ID_SHAPED.test(v) && !own(world.entities, v)) issues.push({ severity: "warning" as const, code: "economy.accounts", message: say("lint_flow_name_s_side_v_names_no", { name: e.name, side: side, v: v }), path: `entities.${e.id}.fields.${side}` });
          }
          // A revenue stream's model is its amount (the revenue module lints the model itself).
          const amount = ["amount_cents", "amount_formula", "amount_table", "amount_min", "amount_pct", "amount_due", "revenue"].some((k) => e.fields[k] !== undefined && e.fields[k] !== "");
          if (!amount) issues.push({ severity: "error" as const, code: "economy.accounts", message: say("lint_flow_name_has_no_amount", { name: e.name }), path: `entities.${e.id}.fields.amount_cents` });
          if ((e.fields.every === undefined || e.fields.every === "") && (e.fields.once === undefined || e.fields.once === "")) issues.push({ severity: "error" as const, code: "economy.accounts", message: say("lint_flow_name_has_no_schedule_give_it", { name: e.name }), path: `entities.${e.id}.fields.every` });
          const link = strOf(e.fields.link);
          if (link !== "" && !own(world.entities, link)) issues.push({ severity: "error" as const, code: "economy.accounts", message: say("lint_flow_name_belongs_to_link_which_isnt", { name: e.name, link: link }), path: `entities.${e.id}.fields.link` });
          // A fallback is drawn on when the payer can't pay: it must be in the world, never an outside name.
          const fallback = strOf(e.fields.fallback);
          if (fallback !== "" && !own(world.entities, fallback)) issues.push({ severity: "error" as const, code: "economy.accounts", message: say("lint_flow_name_s_fallback_fallback_isnt_in", { name: e.name, fallback: fallback }), path: `entities.${e.id}.fields.fallback` });
        }
        if (e.kind === "job") {
          // An employer is a business, a place (the business there), or an outside employer named in words.
          const employer = strOf(e.fields.employer);
          if (ID_SHAPED.test(employer) && !own(world.entities, employer) && !own(world.places, employer)) issues.push({ severity: "warning" as const, code: "economy.accounts", message: say("lint_job_name_s_employer_employer_names_no", { name: e.name, employer: employer }), path: `entities.${e.id}.fields.employer` });
          // A title nobody is paid for (a director, a trustee) is Unpaid: a job at a rate of nothing still runs a payroll of $0 paydays.
          const tipped = numOf(e.fields.tips_per_hour) > 0 || (strOf(e.fields.basis) === "commission" && numOf(e.fields.commission_pct) > 0);
          if (e.fields.rate === 0 && strOf(e.fields.pay_every) !== UNPAID && !tipped) issues.push({ severity: "info", code: "economy.accounts", message: say("lint_job_name_pays_a_rate_of_nothing", { name: e.name }), path: `entities.${e.id}.fields.pay_every`, fix: { label: "Make it unpaid", ops: [{ op: "add", path: pointerOf(["entities", e.id, "fields", "pay_every"]), value: UNPAID }] } });
        }
      }
      return issues;
    },
  });
  r.lint({
    code: "economy.unpriced_cap",
    check(world) {
      const cap = world.packs.economy?.config.unpricedCap;
      if (cap === undefined || (typeof cap === "number" && Number.isSafeInteger(cap) && cap > 0)) return [];
      // The engine reads a fraction rounded and anything else not above zero as unset (`unpricedCap`).
      const fallback = typeof cap === "number" && Number.isFinite(cap) && cap > 0 ? say("eng2_money_rounded", { money: formatMoney(Math.round(cap), world.currency) }) : say("eng2_the_default_money", { money: formatMoney(derivedUnpricedCap(world), world.currency) });
      return [{ severity: "warning" as const, code: "economy.unpriced_cap", message: say("lint_the_narrated_price_cap_should_be_a", { currency: minorUnitPlural(world.currency), fallback: fallback }), path: "packs.economy.config.unpricedCap" }];
    },
  });
  r.lint({
    code: "economy.claim_cap",
    check(world) {
      const cap = world.packs.economy?.config.claimCap;
      if (cap === undefined || (typeof cap === "number" && Number.isSafeInteger(cap) && cap > 0)) return [];
      // As with the narrated-price cap, the engine reads a fraction rounded and anything else not above zero as unset (`claimCap`).
      const fallback = typeof cap === "number" && Number.isFinite(cap) && cap > 0 ? say("eng2_money_rounded", { money: formatMoney(Math.round(cap), world.currency) }) : `the default, ${formatMoney(derivedClaimCap(world), world.currency)}`;
      return [{ severity: "warning" as const, code: "economy.claim_cap", message: say("lint_the_claim_cap_should_be_a_whole", { currency: minorUnitPlural(world.currency), fallback: fallback }), path: "packs.economy.config.claimCap" }];
    },
  });
}

function actor(ctx: EffectContext, args: Record<string, JsonValue>, key = "who"): EntityId {
  return strOf(args[key]) || ctx.world.pov;
}

function registerEffects(r: CoreRegistry, hooks: FinanceHooks): void {
  r.effect({
    type: "economy.buy",
    args: ["item?", "category?", "qty?", "price?", "exact?", "stated?", "name?", "payer?", "method?", "from?", "payee?", "keep?", "cashback?", "story?", "seller?", "size?", "at?", "by?", "class?", "new?", "details?", "finance?", "down?", "term_months?"],
    resolve(args, ctx) {
      // Bought `as` an organization (ORG-SPEC §3.6), or with an account of one the words name: it
      // pays and owns what was bought, and its buyer (`by`) is where it is bought and takes it.
      const by = strOf(args.by);
      const words = strOf(args.method);
      const asked = strOf(args.payer) || ctx.world.pov;
      const named = asked === by ? namedOrgSource(ctx, by, words) : null;
      const payer = named?.party ?? asked;
      const buyer = by !== "" && by !== payer && own(ctx.state.entities, by) ? by : payer;
      // A method that names an account or card by id pays from it when the payer may; any other id is
      // refused, with the choices. Words that name a way of paying, or one of the payer's own by its
      // words, go as before (`namedSource`, `payMethodOf`).
      const idKind = own(ctx.state.entities, words.trim())?.kind;
      const byId = words === "" ? null : idKind === "account" || idKind === "card" || (payMethodOf(words.replace(/_/g, " ")) === "auto" && namedSource(ctx, payer, words.replace(/_/g, " ")) === null) ? methodSource(ctx, payer, words) : null;
      if (byId && "code" in byId) return byId;
      // A sale (ITEMS-SPEC §6.3): the seller's own thing by those words changes hands at the price
      // they agreed, the money to the seller, as one unit; nothing is made twice.
      const sold = soldThing(ctx, strOf(args.seller), strOf(args.item) || strOf(args.name), payer);
      const priced = quote(ctx, sold && typeof args.price === "number" ? { ...args, exact: true } : args, buyer, typeof args.qty === "number" && args.qty > 0 ? args.qty : 1);
      // One vehicle a purchase, whatever the count said.
      const vehicle = sold ? undefined : priced?.vehicle;
      const qty = vehicle ? 1 : typeof args.qty === "number" && args.qty > 0 ? args.qty : 1;
      // A purchase the story made (`story`, DESIGN §9.5) stands without a price too: what was bought
      // is the payer's, with nothing charged until a price is set. So does one nothing of the payer's
      // can pay: `charge` charges nothing, and its journal line says what it would have cost.
      const story = args.story === true;
      if (!priced && !story) return reject("unpriced", say("why_no_price_for_category", { category: labelOf(ctx, strOf(args.item) || strOf(args.category)) }));
      const name = sold ? (own(ctx.state.entities, sold)?.name ?? "something") : strOf(args.name) || priced?.price.name || strOf(args.item) || strOf(args.category) || "something";
      const what = `${name}${qty > 1 ? ` ×${qty}` : ""}`;
      const seller = strOf(args.seller);
      // A vehicle financed (`finance`, `down`, `term_months`): the down payment now (the finance tables' typical share when none is said) with the sales tax on its whole price, the rest a car loan the vehicle secures, over a term lenders offer.
      // Only a vehicle the purchase makes is financed: one owned already (`keep: false`), or where vehicles are off, is only charged.
      const spawnVehicle = vehicle !== undefined && args.keep !== false && ctx.levelOf(buyer, "vehicles") >= 1 ? optionalService(ctx, "vehicles.spawn") : null;
      const auto = objOf(objOf(ctx.tables.get("economy.finance")?.rows.loans?.values).auto);
      const terms = objOf(auto.term_months);
      const financing = spawnVehicle !== null && priced !== null && (args.finance === true || typeof args.down === "number" || typeof args.term_months === "number");
      const term = Math.round(typeof args.term_months === "number" ? args.term_months : numOf(terms.typical, 60));
      if (financing && (term < numOf(terms.min, 12) || term > numOf(terms.max, 96))) return reject("bad_term", say("why_car_loans_run_min_to_max_months", { min: numOf(terms.min, 12), max: numOf(terms.max, 96) }));
      const down = financing && priced ? Math.max(0, Math.min(priced.price.cents, Math.round(typeof args.down === "number" ? args.down : (priced.price.cents * numOf(auto.down_payment_pct_typical, 12)) / 100))) : 0;
      const financed = financing && priced ? priced.price.cents - down : 0;
      return actAs(ctx, { by, party: payer, power: "money.spend", ...(seller !== "" ? { target: seller } : {}), line: (paid) => say("org_log_bought_what_for_paid", { what: what, paid: paid !== undefined ? moneyWords(ctx, paid) : undefined, if_paid: paid !== undefined }) }, () => {
        const out: LedgerEvent[] = [];
        if (priced && priced.price.cents > 0) {
          const { price, row } = priced;
          // Pay another way names the account it pays from (`from`); the Buy action passes the player's
          // words ("with my card"), and a narrated purchase the prose's. A card or account of the payer's
          // those words name pays (`namedSource`, "with my Visa"); words that name only a way of paying
          // go by that way and the payer's order.
          const from = strOf(args.from) || byId?.source || named?.source || (namedSource(ctx, payer, words) ?? "");
          const payee = sold ? seller : typeof args.payee === "string" ? args.payee : undefined;
          // A sale between people pays its seller what they agreed: no till, so no business takes it and no sales tax is added. A financed one is taxed on its whole price, paid with the down payment (alone when nothing is put down).
          const till = sold ? {} : { sale: { place: placeOfEntity(ctx.state, buyer), item: row ?? name, ...(financed > 0 ? { price: price.cents } : {}) } };
          const paid = charge(hooks, ctx, payer, price.cents - financed, financed > 0 ? say("econ_bought_what_down", { what, down: down > 0 ? moneyWords(ctx, down) : say("econ_nothing") }) : say("econ_bought_what", { what }), { method: payMethodOf(words), category: price.category, kind: "purchase", ...till, ...(priced.narrated ? { narrated: priced.narrated } : {}), ...(payee !== undefined ? { payee } : {}), ...(from !== "" ? { source: from } : {}), ...(typeof args.cashback === "number" && args.cashback > 0 ? { cashback: args.cashback } : {}), ...(story ? { story } : {}) });
          if (isRejection(paid)) return paid;
          out.push(...paid);
        }
        if (sold) {
          // Handed over as a sale: the payer's from now, with them (a thing too big to carry where they stand; a vehicle where it stands).
          const w = new Working(ctx.registry, ctx.world, ctx.state);
          const handed = applyItemOp(w, { do: "hand", item: sold, to: payer, basis: "sale", why: "" }, { by: seller, confirmed: false, gm: false, salt: ctx.rng.seed });
          if ("code" in handed) return handed;
          return [...out, ...w.events];
        }
        if (vehicle) {
          // A vehicle of its class (DESIGN §9.3), the payer's, standing where the purchase says, else at
          // the buyer's home, else where they stand; worth what it was bought for, unless the story says.
          if (!spawnVehicle || !priced) return out;
          const where = boughtSpot(ctx, buyer, { size: "furniture" }, strOf(args.at), name);
          const place = "place" in where ? where.place : placeOfEntity(ctx.state, buyer);
          const made = spawnVehicle(ctx, { class: vehicle.class, name, owner: payer, place, new: vehicle.new, details: { value: priced.price.cents, ...vehicleDetails(args.details) }, salt: `buy:${ctx.rng.seed}`, fields: { got: { how: "bought", at: ctx.state.clock }, made: { by: story ? "story" : buyer, ...(place ? { at: { place } } : {}) } } as unknown as JsonObject });
          if ("code" in made) return made;
          out.push(...made.events);
          if (financed > 0) {
            // The lender decides at the payer's credit, up to what the vehicle is worth.
            const w = new Working(ctx.registry, ctx.world, ctx.state);
            w.applyAll(made.events);
            const loan = makeApi(hooks).applyCredit(w.ctx, payer, { product: "loan", cents: financed, term_months: term, secured_by: made.entity, into: external(`seller:${made.entity}`), id: `${made.entity}:loan`, name: say("name_car_loan_name", { name }) });
            if (isRejection(loan)) return loan;
            out.push(...loan);
          }
          return out;
        }
        // A thing in a category of things is kept. So is what the story bought that nothing says is
        // anything else: no price, or no category the world knows ("misc").
        const thing = priced ? PHYSICAL.has(priced.price.category) || (story && priced.price.category === "misc") : story;
        const spawn = args.keep !== false && thing ? optionalService(ctx, "gear.spawn") : null;
        if (spawn && ctx.levelOf(buyer, "gear") >= 1) {
          const where = boughtSpot(ctx, buyer, { ...(priced?.row ? { catalog: priced.row } : {}), ...(priced ? { category: priced.price.category } : {}), ...(isSize(args.size) ? { size: args.size } : {}) }, strOf(args.at), name);
          const bought = { got: { how: "bought", at: ctx.state.clock }, made: { by: story ? "story" : buyer, at: "in" in where ? { in: where.in } : { place: where.place } } } as unknown as JsonObject;
          // A second of the same thing on them joins the stack the payer has (gear's stacking, DESIGN §9.4).
          const made = spawn(ctx, { name, owner: payer, ...("in" in where ? { holder: where.in } : { holder: null, place: where.place }), ...(priced?.row ? { catalog: priced.row } : {}), ...(priced ? { category: priced.price.category } : {}), qty, salt: `buy:${ctx.rng.seed}`, stack: "in" in where, ...(isSize(args.size) ? { size: args.size } : {}), fields: bought });
          if (Array.isArray(made)) out.push(...made);
        }
        return out;
      });
    },
  });
  r.effect({
    type: "economy.transfer",
    args: ["to", "cents", "from?", "memo?", "method?", "story?", "by?"],
    resolve(a, ctx) {
      // Paid `as` an organization (ORG-SPEC §3.6), or from an account of one the words name.
      const by = strOf(a.by);
      const words = typeof a.method === "string" ? a.method : "";
      const asked = strOf(a.from) || ctx.world.pov;
      const org = asked === by ? namedOrgSource(ctx, by, words) : null;
      const from = org?.party ?? asked;
      // A card or account of the payer's its words name pays it ("from my savings fund"): a card by its account.
      const named = org?.source ?? (isParty(ctx, from) ? namedSource(ctx, from, words) : null);
      const card = named !== null ? own(ctx.state.entities, named) : undefined;
      const source = card?.kind === "card" ? strOf(card.fields.account) : named;
      const to = strOf(a.to);
      const cents = amountOf(a.cents);
      return actAs(ctx, { by, party: partyOf(ctx, from), power: "money.spend", target: to, amount: cents, line: () => say("org_log_paid_partyof_cents", { partyOf: labelOf(ctx, partyOf(ctx, to)), cents: moneyWords(ctx, cents) }), names: [partyOf(ctx, to)] }, () => transfer(hooks, ctx, source || from, to, cents, strOf(a.memo, say("org_log_payment")), words !== "" ? payMethodOf(words) : "auto", a.story === true));
    },
  });
  // Between accounts of one holder; `party` the organization it is moved for, `by` who moves it (ORG-SPEC §3.6).
  r.effect({
    type: "economy.move",
    args: ["from", "to", "cents", "memo?", "by?", "party?"],
    resolve(a, ctx) {
      const from = strOf(a.from);
      const to = strOf(a.to);
      const cents = amountOf(a.cents);
      return actAs(ctx, { by: strOf(a.by), party: strOf(a.party) || partyOf(ctx, from), power: "money.manage", account: from, line: () => say("org_log_moved_cents_from_from_to_to", { cents: moneyWords(ctx, cents), from: labelOf(ctx, from), to: labelOf(ctx, to) }) }, () => move(ctx, from, to, cents, strOf(a.memo, say("org_log_transfer"))));
    },
  });
  // Template `price_modifier`: `percent` (+25 = 25 % dearer) for a `scope` (a category, or all) at a `place`, for `minutes` or until cleared (`percent: 0` or `clear`).
  r.effect({
    type: "economy.price_modifier",
    args: ["percent", "scope?", "place?", "minutes?", "id?", "clear?"],
    resolve(a, ctx) {
      const scope = strOf(a.scope, "all");
      const place = strOf(a.place);
      if (place !== "" && !own(ctx.world.places, place)) return reject("missing_place", say("why_no_place_place", { place: labelOf(ctx, place) }));
      const id = strOf(a.id) || `${place || "*"}:${scope}`;
      const percent = numOf(a.percent);
      if (a.clear === true || percent === 0) return [{ type: "economy.modifier", data: { id } }];
      if (percent <= -100) return reject("bad_amount", say("why_a_price_modifier_cant_make_things_free"));
      const minutes = numOf(a.minutes);
      return [{ type: "economy.modifier", data: { id, scope, place, mult: Math.round((1 + percent / 100) * 10000) / 10000, ...(minutes > 0 ? { until: ctx.state.clock + Math.round(minutes) } : {}) } }];
    },
  });
  // Cash lost or stolen with what holds it (a wallet, a purse): lost cash goes to the outside world, stolen cash to the thief.
  r.effect({ type: "economy.lose", args: ["item", "thief?"], resolve: (a, ctx) => loseWith(ctx, strOf(a.item), strOf(a.thief) || undefined) });
  r.effect({
    // A card or loan paid by `who` (its first holder when no one is named), from an account of theirs: the one named, else their own deposit account; `by` who pays it for an organization.
    type: "economy.pay_card",
    args: ["card", "from?", "cents?", "who?", "by?"],
    resolve(a, ctx) {
      const card = strOf(a.card);
      if (!traitsOf(ctx, card)?.liability) return reject("not_a_liability", say("why_account_isnt_a_card_or_a_loan", { account: labelOf(ctx, card) }));
      const who = strOf(a.who) || holdersOf(ctx.state, card).find((h) => own(ctx.state.entities, h)) || "";
      const owed = Math.max(0, -balance(ctx.state, card));
      const cents = typeof a.cents === "number" && a.cents > 0 ? Math.round(a.cents) : owed;
      return actAs(ctx, { by: strOf(a.by), party: who, power: "money.manage", account: card, line: () => say("org_log_paid_cents_toward_card", { cents: moneyWords(ctx, cents), card: labelOf(ctx, card) }) }, () => {
        if (rightsOf(ctx.state, card, who) === null) return reject("not_owner", say("why_card_isnt_who_s_to_pay", { card: labelOf(ctx, card), who: labelOf(ctx, who) }));
        const from = strOf(a.from) || depositAccount(ctx, who, card) || "";
        if (from === "") return reject("missing_account", say("why_who_has_no_account_to_pay_card", { who: labelOf(ctx, who), card: labelOf(ctx, card) }));
        const unusable = mayUse(ctx, who, from, "from");
        if (unusable) return unusable;
        return move(ctx, from, card, cents, say("econ_card_payment", { card: own(ctx.state.entities, card)?.name ?? say("econ_card") }));
      });
    },
  });
  // Each of these is `who`'s, or, `by` someone acting for it, an organization's (ORG-SPEC §3.6): managing its accounts, cards and standing payments, or borrowing in its name.
  const managed = (a: Record<string, JsonValue>, ctx: EffectContext, line: string, run: () => LedgerEvent[] | Rejection, account?: EntityId): LedgerEvent[] | Rejection => actAs(ctx, { by: strOf(a.by), party: actor(ctx, a), power: "money.manage", ...(account !== undefined && account !== "" ? { account } : {}), line: () => line }, run);
  r.effect({ type: "economy.withdraw", args: ["account", "cents", "who?", "by?"], resolve: (a, ctx) => managed(a, ctx, say("org_log_took_cents_out_of_account", { cents: moneyWords(ctx, amountOf(a.cents)), account: labelOf(ctx, strOf(a.account)) }), () => withdraw(ctx, actor(ctx, a), strOf(a.account), amountOf(a.cents)), strOf(a.account)) });
  r.effect({ type: "economy.deposit", args: ["account", "cents", "who?", "by?"], resolve: (a, ctx) => managed(a, ctx, say("org_log_put_cents_into_account", { cents: moneyWords(ctx, amountOf(a.cents)), account: labelOf(ctx, strOf(a.account)) }), () => deposit(ctx, actor(ctx, a), strOf(a.account), amountOf(a.cents)), strOf(a.account)) });
  r.effect({ type: "economy.card_state", args: ["card", "state", "who?", "by?"], resolve: (a, ctx) => managed(a, ctx, say("org_log_a_changed_card", { a: say(`word_card_${strOf(a.state)}`), card: labelOf(ctx, strOf(a.card)) }), () => setCardState(ctx, actor(ctx, a), strOf(a.card), strOf(a.state))) });
  r.effect({ type: "economy.card_replace", args: ["card", "who?", "by?"], resolve: (a, ctx) => managed(a, ctx, say("org_log_ordered_a_replacement_for_card", { card: labelOf(ctx, strOf(a.card)) }), () => replaceCard(ctx, actor(ctx, a), strOf(a.card))) });
  r.effect({ type: "economy.set_autopay", args: ["account", "mode", "from?", "cents?", "who?", "by?"], resolve: (a, ctx) => managed(a, ctx, say("org_log_set_account_s_autopay_to_none", { account: labelOf(ctx, strOf(a.account)), none: strOf(a.mode, "none") }), () => setAutopay(ctx, actor(ctx, a), strOf(a.account), strOf(a.mode), strOf(a.from), numOf(a.cents)), strOf(a.account)) });
  const FLOW_ARGS = ["label?", "kind?", "from?", "to?", "amount?", "every?", "interval?", "weekday?", "day?", "month?", "at?", "once?", "start?", "end?", "count?", "shortfall?", "retry_days?", "retries?", "fallback?", "roll?", "category?", "who?", "by?"];
  r.effect({ type: "economy.flow_create", args: FLOW_ARGS, resolve: (a, ctx) => managed(a, ctx, say("org_log_set_up_a_standing_payment_label", { label: strOf(a.label), if_label: strOf(a.label) !== "" }), () => createFlow(ctx, actor(ctx, a), a)) });
  r.effect({ type: "economy.flow_update", args: ["flow", ...FLOW_ARGS, "clear?"], resolve: (a, ctx) => managed(a, ctx, say("org_log_changed_the_standing_payment_flow", { flow: labelOf(ctx, strOf(a.flow)) }), () => updateFlow(ctx, actor(ctx, a), strOf(a.flow), a)) });
  r.effect({ type: "economy.flow_status", args: ["flow", "status", "who?", "by?"], resolve: (a, ctx) => managed(a, ctx, say("org_log_status_resumed_the_standing_payment_flow", { status: say(`word_flow_${strOf(a.status)}`), flow: labelOf(ctx, strOf(a.flow)) }), () => setFlowStatus(ctx, actor(ctx, a), strOf(a.flow), a.status === "paused" ? "paused" : a.status === "ended" ? "ended" : "active")) });
  r.effect({
    type: "economy.apply_credit",
    args: ["product", "cents?", "term?", "secured_by?", "who?", "by?"],
    resolve: (a, ctx) =>
      actAs(ctx, { by: strOf(a.by), party: actor(ctx, a), power: "money.borrow", line: () => say("org_log_applied_for_product_credit_of_cents", { product: strOf(a.product).replace(/_/g, " "), cents: typeof a.cents === "number" ? moneyWords(ctx, a.cents) : undefined, if_number: typeof a.cents === "number" && a.cents > 0 }) }, () =>
        applyForCredit(ctx, actor(ctx, a), strOf(a.product), typeof a.cents === "number" && a.cents > 0 ? Math.round(a.cents) : undefined, typeof a.term === "number" && a.term > 0 ? Math.round(a.term) : undefined, strOf(a.secured_by) || undefined),
      ),
  });
  r.effect({ type: "economy.set_pay_prefs", args: ["tiers", "who?"], resolve: (a, ctx) => setPayPrefs(ctx, actor(ctx, a), a.tiers) });
  // The GM's controls that aren't fields (DESIGN §7): open or close an account, set its status, release a hold.
  r.effect({ type: "economy.open_account", args: ["party", "product", "name?", "due_day?", "statement_day?", "autopay_from?"], gm: true, resolve: (a, ctx) => gmOpenAccount(ctx, a) });
  r.effect({ type: "economy.close_account", args: ["account"], gm: true, resolve: (a, ctx) => closeAccount(ctx, strOf(a.account)) });
  r.effect({ type: "economy.flow_edit", args: ["flow", "name?", "clear?"], gm: true, resolve: (a, ctx) => editFlow(ctx, strOf(a.flow), typeof a.name === "string" ? a.name : undefined, a.clear) });
  r.effect({ type: "economy.set_status", args: ["account", "status"], gm: true, resolve: (a, ctx) => setStatus(ctx, strOf(a.account), strOf(a.status)) });
  r.effect({ type: "economy.release_hold", args: ["account", "hold"], gm: true, resolve: (a, ctx) => releaseHold(ctx, strOf(a.account), strOf(a.hold)) });
}

/**
 * The GM's Open an account (6.15): an empty account the party owns, of the product given, named as given, else as the world's
 * products name it. Its due day, statement day and the account its minimum is paid from are the call's, set only when given.
 */
function gmOpenAccount(ctx: ReadContext, a: Record<string, JsonValue>): LedgerEvent[] | Rejection {
  const party = strOf(a.party);
  if (!partyKindOf(ctx, party)) return reject("missing_entity", say("why_party_cant_hold_money", { party: labelOf(ctx, party) }));
  const product = strOf(a.product).trim();
  const def = own(worldProducts(ctx.world), product);
  const cls = def?.class ?? (isAccountClass(product) ? product : null);
  if (cls === null) return { code: "bad_product", reason: say("why_theres_no_product_g", { g: product.replace(/_/g, " ") }), choices: Object.keys(worldProducts(ctx.world)).sort(), said: product };
  const day = (v: JsonValue | undefined): number | undefined => (typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= 31 ? v : undefined);
  // A day the call gave that is no day of the month is refused, never dropped.
  for (const field of ["due_day", "statement_day"]) if (a[field] !== undefined && a[field] !== null && day(a[field]) === undefined) return { code: "bad_day", reason: say("why_g_is_a_day_of_the_month", { g: field.replace(/_/g, " ") }) };
  const due = day(a.due_day);
  const statement = day(a.statement_day);
  const from = strOf(a.autopay_from);
  return openAccount(ctx, { name: strOf(a.name).trim() || (def?.label ?? CLASS_TRAITS[cls].label), product, owners: [{ party, role: "owner" }], plain: true, ...(due !== undefined ? { due_day: due } : {}), ...(statement !== undefined ? { statement_day: statement } : {}), ...(from !== "" ? { autopay_from: from } : {}) });
}

function registerActions(r: CoreRegistry): void {
  // The phone's actions are the player's own bookkeeping, done alone: a panel tap records them at once (`mechanical`).
  const phone = { duration: "2", observable: "checks their phone", mechanical: true } as const;
  // Acting for an organization (ORG-SPEC §3.6): an `as` the input implies makes it who pays, owns and holds, `by` the actor.
  const payingAs = asParam("money.spend", "param_paying_as");
  const managingAs = asParam("money.manage", "param_managing_as");
  r.action({ id: "buy", pack: "economy", params: { item: { type: "text" }, qty: { type: "number", optional: true }, price: { type: "money", optional: true }, method: { type: "text", optional: true }, cashback: { type: "money", optional: true }, as: payingAs, ask: ASK_PARAM }, requires: ["level.money >= 1", mayAs("money.spend")], outcomes: { default: [{ type: "economy.buy", args: { payer: "self", item: "=item", qty: "=qty", price: "=price", method: "=params.method", cashback: "=params.cashback", stated: true, by: "actor" } }] }, duration: "5", lexicon: ["buy", "purchase", "order", "pick up a"], observable: "pays for something" });
  // Paid with a way the player names ("in cash"), else the way the purchase implies (the read's, else cash for a receiver in front of them that their cash covers), else their pay order; money they said they had is handed over in cash (DESIGN §9.4).
  // Any party the player character can see is paid as themselves: a person, a business, a household, a trust (`PARTY_KINDS`). A thing or a place they know pays whoever it belongs to (`economy.payee_of`: a shop's tip jar pays the shop), else World, the world's catch-all, as does a receiver the story hasn't established (`outside`, DESIGN §9.4 typed money).
  r.action({ id: "pay", pack: "economy", params: { to: { type: "ref", of: { kind: [...PARTY_KINDS] }, outside: WORLD_ACCOUNT }, amount: { type: "money" }, method: { type: "text", optional: true }, as: payingAs, ask: ASK_PARAM }, requires: ["amount > 0", "can_afford(self, amount)", mayAs("money.spend")], outcomes: { default: [{ type: "economy.transfer", args: { from: "self", to: "to", cents: "=amount", get memo() { return say("memo_payment"); }, method: "=params.method", by: "actor" } }] }, duration: "1", lexicon: ["pay", "give money", "send money", "venmo"], observable: "pays someone" });
  r.action({ id: "move_money", pack: "economy", params: { from: { type: "ref", ref: "account" }, to: { type: "ref", ref: "account" }, amount: { type: "money" }, as: managingAs, ask: ASK_PARAM }, requires: ["spends(self, from)", "holds(self, to)", "amount > 0", mayAs("money.manage")], outcomes: { default: [{ type: "economy.move", args: { from: "from", to: "to", cents: "=amount", get memo() { return say("memo_transfer"); }, party: "self", by: "actor" } }] }, lexicon: ["transfer", "move money", "put into savings"], ...phone });
  r.action({ id: "pay_card", pack: "economy", params: { card: { type: "ref", ref: "account" }, from: { type: "ref", ref: "account", optional: true }, amount: { type: "money", optional: true }, as: managingAs }, requires: ["holds(self, card)", "is_credit(card)", "level.money >= 3", mayAs("money.manage")], outcomes: { default: [{ type: "economy.pay_card", args: { card: "card", from: "=params.from", cents: "=amount > 0 ? amount : 0 - balance(card)", who: "self", by: "actor" } }] }, lexicon: ["pay off the card", "pay the card", "pay my credit card", "make a loan payment"], ...phone });
  r.action({ id: "withdraw_cash", pack: "economy", params: { account: { type: "ref", ref: "account" }, amount: { type: "money" }, as: managingAs }, requires: ["spends(self, account)", "amount > 0", "level.money >= 2", mayAs("money.manage")], outcomes: { default: [{ type: "economy.withdraw", args: { account: "account", cents: "=amount", who: "self", by: "actor" } }] }, duration: "3", lexicon: ["withdraw", "take out cash", "hit the atm", "get cash"], observable: "takes out cash" });
  r.action({ id: "deposit_cash", pack: "economy", params: { account: { type: "ref", ref: "account" }, amount: { type: "money" }, as: managingAs }, requires: ["holds(self, account)", "amount > 0", "level.money >= 2", mayAs("money.manage")], outcomes: { default: [{ type: "economy.deposit", args: { account: "account", cents: "=amount", who: "self", by: "actor" } }] }, duration: "3", lexicon: ["deposit", "pay in cash", "bank the cash"], observable: "pays cash into the bank" });
  const card = { card: { type: "ref" as const, ref: "card" }, as: managingAs };
  // A card is changed by its holder, or by whoever manages its account (a business's card by the business's owner), where cards run.
  const cardBy = ["holds(self, card) or manages(self, card.account)", "money_feature('cards', self)", mayAs("money.manage")];
  r.action({ id: "card_freeze", pack: "economy", params: card, requires: cardBy, outcomes: { default: [{ type: "economy.card_state", args: { card: "card", state: "frozen", who: "self", by: "actor" } }] }, lexicon: ["freeze my card", "lock my card"], ...phone });
  r.action({ id: "card_unfreeze", pack: "economy", params: card, requires: cardBy, outcomes: { default: [{ type: "economy.card_state", args: { card: "card", state: "active", who: "self", by: "actor" } }] }, lexicon: ["unfreeze my card", "unlock my card"], ...phone });
  r.action({ id: "card_report_lost", pack: "economy", params: card, requires: cardBy, outcomes: { default: [{ type: "economy.card_state", args: { card: "card", state: "lost", who: "self", by: "actor" } }] }, lexicon: ["report my card lost", "my card was stolen", "cancel my card"], ...phone });
  r.action({ id: "card_replace", pack: "economy", params: card, requires: cardBy, outcomes: { default: [{ type: "economy.card_replace", args: { card: "card", who: "self", by: "actor" } }] }, lexicon: ["replace my card", "order a new card"], ...phone });
  r.action({ id: "set_autopay", pack: "economy", params: { account: { type: "ref", ref: "account" }, mode: { type: "text" }, from: { type: "ref", ref: "account", optional: true }, amount: { type: "money", optional: true }, as: managingAs }, requires: ["manages(self, account)", "is_credit(account)", "level.money >= 3", mayAs("money.manage")], outcomes: { default: [{ type: "economy.set_autopay", args: { account: "account", mode: "=params.mode", from: "=params.from", cents: "=params.amount", who: "self", by: "actor" } }] }, lexicon: ["set up autopay", "turn on autopay", "turn off autopay"], ...phone });
  const flowParams = {
    label: { type: "text" as const, optional: true },
    kind: { type: "text" as const, optional: true },
    from: { type: "ref" as const, ref: "account", optional: true },
    to: wordedParam({ type: "text" as const, optional: true }, "param_flow_to"),
    amount: { type: "money" as const, optional: true },
    every: wordedParam({ type: "text" as const, optional: true }, "param_flow_every"),
    interval: { type: "number" as const, optional: true },
    weekday: { type: "number" as const, optional: true },
    day: { type: "number" as const, optional: true },
    month: { type: "number" as const, optional: true },
    at: { type: "text" as const, optional: true },
    once: { type: "text" as const, optional: true },
    start: { type: "text" as const, optional: true },
    end: { type: "text" as const, optional: true },
    count: { type: "number" as const, optional: true },
    shortfall: { type: "text" as const, optional: true },
    retry_days: { type: "number" as const, optional: true },
    retries: { type: "number" as const, optional: true },
    fallback: { type: "text" as const, optional: true },
    roll: { type: "text" as const, optional: true },
    category: { type: "text" as const, optional: true },
  };
  const flowArgs = Object.fromEntries(Object.keys(flowParams).map((k) => [k, `=params.${k}`]));
  // Standing payments are actions wherever they run: from Money 3, or lower where a world's Custom switches run them (DESIGN §25.12).
  const flowsRun = ["money_feature('flows', self)", mayAs("money.manage")];
  r.action({ id: "flow_create", pack: "economy", params: { ...flowParams, as: managingAs }, requires: flowsRun, outcomes: { default: [{ type: "economy.flow_create", args: { ...flowArgs, who: "self", by: "actor" } }] }, lexicon: ["set up a standing order", "schedule a payment", "set up a recurring transfer"], ...phone });
  r.action({ id: "flow_update", pack: "economy", params: { flow: { type: "ref", ref: "flow" }, ...flowParams, clear: { type: "text", optional: true }, as: managingAs }, requires: flowsRun, outcomes: { default: [{ type: "economy.flow_update", args: { flow: "flow", ...flowArgs, clear: "=params.clear", who: "self", by: "actor" } }] }, lexicon: ["change the standing order", "change the recurring payment"], ...phone });
  const flowOnly = { flow: { type: "ref" as const, ref: "flow" }, as: managingAs };
  r.action({ id: "flow_pause", pack: "economy", params: flowOnly, requires: flowsRun, outcomes: { default: [{ type: "economy.flow_status", args: { flow: "flow", status: "paused", who: "self", by: "actor" } }] }, lexicon: ["pause the standing order"], ...phone });
  r.action({ id: "flow_resume", pack: "economy", params: flowOnly, requires: flowsRun, outcomes: { default: [{ type: "economy.flow_status", args: { flow: "flow", status: "active", who: "self", by: "actor" } }] }, lexicon: ["resume the standing order"], ...phone });
  r.action({ id: "flow_delete", pack: "economy", params: flowOnly, requires: flowsRun, outcomes: { default: [{ type: "economy.flow_status", args: { flow: "flow", status: "ended", who: "self", by: "actor" } }] }, lexicon: ["cancel the standing order", "stop the recurring payment"], ...phone });
  r.action({ id: "apply_credit", pack: "economy", params: { product: { type: "text", choices: "economy.credit_products" }, amount: { type: "money", optional: true }, term: { type: "number", optional: true }, as: asParam("money.borrow", "param_borrowing_as") }, requires: ["level.money >= 3", mayAs("money.borrow")], outcomes: { default: [{ type: "economy.apply_credit", args: { product: "=params.product", cents: "=params.amount", term: "=params.term", who: "self", by: "actor" } }] }, duration: "15", lexicon: ["apply for a credit card", "apply for a loan", "take out a loan"], observable: "fills in an application" });
  r.action({ id: "set_pay_prefs", pack: "economy", params: { tiers: { type: "text", example: [{ use: "debit", max: 100 }, { use: "cash" }] } }, requires: ["money_feature('payment_prefs', self)"], outcomes: { default: [{ type: "economy.set_pay_prefs", args: { tiers: "=params.tiers", who: "self" } }] }, lexicon: ["i'd rather pay with"], ...phone });
}

/** Literal argument shapes for GM edits, including the resets used by the money controls. */
function gmArg(type: string, key: string, value: JsonValue): boolean {
  switch (key) {
    case "remove": case "story": return typeof value === "boolean";
    case "elect": return typeof value === "boolean" || (typeof value === "string" && ["yes", "on", "true", "start", "no", "off", "false", "stop"].includes(value.trim().toLowerCase()));
    case "steps": return validProjectSteps(value);
    case "due_day": case "statement_day": return value === null || (typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 31);
    case "cents": case "rate": case "pct": case "hours_per_week": case "year": case "price": case "value": case "asking_price":
    case "share": case "units": case "votes": case "factor": case "days": return Number.isFinite(value);
    case "name": case "memo": case "clear": case "label": case "title": return typeof value === "string";
    case "status": if (type === "economy.tax_status") return value === null || typeof value === "string"; break;
    case "to": if (type === "economy.route") return value === null || typeof value === "string"; break;
  }
  return typeof value === "string" && value.trim() !== "";
}

export const economyPack: PackDef = {
  id: "economy",
  label: "Economy",
  version: 1,
  domain: "money",
  requires: ["space"],
  register(core) {
    const r: CoreRegistry = {
      ...core,
      effect: (def) => core.effect(def.gm && !def.gmArg ? { ...def, gmArg: (key, value) => gmArg(def.type, key, value) } : def),
    };
    for (const t of TABLES) r.table({ id: t.id, schema: t.schema, columns: t.columns, defaults: t, shipped: SHIPPED[t.id] ?? [] });
    for (const def of EVENTS) r.event(def);
    registerCashRule(r);
    const hooks = emptyHooks();
    const api = makeApi(hooks);
    const registry: FinanceRegistry = {
      core: r,
      api,
      fields: (kind: FinanceKind, fields) => {
        hooks.fields[kind] = { ...(hooks.fields[kind] ?? {}), ...fields };
      },
      flows: (source) => void hooks.flows.push(source),
      amount: (id, provider) => {
        if (own(hooks.amounts, id)) throw new Error(`amount provider ${id} is registered twice`);
        hooks.amounts[id] = provider;
      },
      worth: (source) => void hooks.worth.push(source),
      sale: (hook) => void hooks.sales.push(hook),
      view: (section) => void hooks.views.push(section),
      summary: (source) => void hooks.summaries.push(source),
      tasks: (source) => void (hooks.tasks ??= []).push(source),
    };
    // Living costs: a week of everyday spending for the payer's wealth band, as it stands that day.
    registry.amount("economy.living", (ctx, flow) => {
      const cents = livingCost(ctx, wealthOf(hooks, ctx, flow.from));
      return cents === null ? null : { cents, memo: say("memo_living_costs"), kind: "purchase", category: "living" };
    });
    for (const m of FINANCE_MODULES) m.register(registry);
    for (const k of financeKinds(hooks.fields)) r.kind(k);
    registerRest(r, hooks);
  },
};

export default economyPack;
