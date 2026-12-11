// How the economy's modules plug into the money foundation (DESIGN §25.12). The work module
// (employment, payroll, businesses, taxes) and the holdings module (holdings, prices, options,
// distributions, property) each export one `register…(r: FinanceRegistry)` function, listed in
// `modules.ts`; the economy pack calls each from its own registration, once per registry.
//
// `r.core` is the economy pack's registry: a module's kinds, events (`economy.*`), effects,
// actions, processes, queries and lints go there. The hooks below feed the foundation's own
// engines: the flow engine processes a module's derived flows with the same schedule, shortfall
// and journal as authored ones; net worth adds what a module values; a purchase asks the sale hooks
// who sells; every party's dashboard view takes the sections modules fill. `r.api` is the
// foundation's money surface, the one way a module moves or reads money.

import type { LineFields } from "../../../shared/lines";
import type { EntityId } from "../../../shared/ids";
import type { LedgerEvent, PostingLine } from "../../../shared/ledger";
import type { AccountClass, AlertLine, ClassTraits, CreditApplication, FilingStatus, FinanceFeature, FinanceView, Flow, FlowSchedule, FlowSplit, MoneySummary, Owner, PartyKind, ResolvedProduct, TxnKind, UpcomingLine, WorthLine } from "../../../shared/finance";
import type { RevenueStreamView } from "../../../shared/revenue";
import type { FieldDef } from "../../../shared/world";
import type { CoreRegistry, ReadContext, Rejection, SlotInfo } from "../../../engine/registry";
import type { WorldState } from "../../../engine/state";
import type { Rng } from "../../../engine/rng";
import type { CycleTask } from "./cycle";

/** One occurrence's money, as a module's amount provider gives it. */
export interface FlowPosting {
  /** What it moves in all (the gross), for the flow's record and views. */
  cents: number;
  /**
   * The whole posting, when it isn't simply `from` to `to` (payroll's gross, net, withholding and
   * deductions; a dividend reinvested). Its lines balance. Absent: the engine posts `cents` from the
   * flow's `from` to its `to` and splits, as for any flow.
   */
  lines?: PostingLine[];
  memo?: string;
  kind?: TxnKind;
  category?: string;
  /** Bookkeeping that goes with the posting as one unit (a lot bought, a business's books). */
  extra?: LedgerEvent[];
  /**
   * Its posting is the only line it needs: no "paid" or "received" note follows it. A holding's
   * payouts are routine and many (every holding, several times a year), so, like living costs, a
   * note each would crowd paydays and statements out of a turn's lines.
   */
  quiet?: boolean;
}

/**
 * Builds an occurrence of a flow whose amount is `{provider: id}`. Null skips the occurrence (no pay
 * this period); a rejection is a shortfall the flow's policy handles. `rng` is the occurrence's own
 * draw, seeded from the run seed, the flow and the occurrence, as the engine's `range` amounts are.
 */
export type AmountProvider = (ctx: ReadContext, flow: Flow, at: number, rng: Rng) => FlowPosting | Rejection | null;

/** Flows a module derives from its records each time the engine reads them (paychecks from jobs, rent from leases, property tax). */
export interface FlowSource {
  id: string;
  flows(ctx: ReadContext): Flow[];
}

/** What a module adds to a party's net worth beyond its accounts' balances: holdings at market, property and business shares, the debts against them. */
export type WorthSource = (ctx: ReadContext, party: EntityId) => { assets: number; liabilities: number; lines: WorthLine[] };

/** A purchase about to post. */
export interface Sale {
  payer: EntityId;
  place: string | null;
  category: string;
  /** What is paid now, before any sales tax: the price, or a financed purchase's down payment. */
  cents: number;
  /** A financed purchase's whole price, of which `cents` is the down payment: its sales tax is on all of it. */
  price?: number;
  item: string;
}

/** Who sells it, and what tax comes on top: the business's party and account the price lands in, and the tax to its authority. */
export interface SaleTerms {
  seller?: EntityId;
  deposit?: EntityId;
  tax: number;
  /** The outside account the tax goes to (`economy.external:tax:sales:<region>`). */
  taxAccount?: string;
  /** Bookkeeping that goes with the sale (the business's books). */
  extra?: LedgerEvent[];
}

export type SaleHook = (ctx: ReadContext, sale: Sale) => SaleTerms | null;

/** The sections of a party's dashboard view a module fills, and its lines in the overview. */
export interface ViewSectionResult extends Partial<Pick<FinanceView, "jobs" | "businesses" | "investments" | "properties">> {
  upcoming?: UpcomingLine[];
  alerts?: AlertLine[];
  /** Revenue streams the party earns (`revenue.ts`). */
  streams?: RevenueStreamView[];
}

/**
 * A module's sections of `party`'s dashboard view. `viewer` is who reads it: the POV for the
 * player's view, whose sections leave out what the POV can't see; null for the GM's, which name everyone.
 */
export type ViewSection = (ctx: ReadContext, party: EntityId, view: Readonly<FinanceView>, viewer: EntityId | null) => ViewSectionResult;

/** Sentences a module adds to a character's money summary (their job, their business, their investments). */
export type SummarySource = (ctx: ReadContext, who: EntityId) => string[];

/** Scheduled money-engine tasks a module contributes at their own instants (sorted by `at` inside `moneyStep`). */
export type TaskSource = (slot: SlotInfo, ctx: ReadContext) => CycleTask[];

/** A payment between parties (or a party and the outside), paid the way the foundation pays everything. */
export interface Payment {
  /** A party (paying as their preferences choose), or one of their accounts. */
  from: EntityId;
  /** A party (into their deposit account), an account of theirs, or an outside payee by name. */
  to: string;
  cents: number;
  memo: string;
  kind?: TxnKind;
  category?: string;
  /** How the payer pays (`cash`, `card`, `checking`, `savings`, `account`: a bill's way, never wallet cash). */
  method?: string;
  /** The payee's account it lands in. */
  deposit?: EntityId;
  /** The outside counterparty, when `to` isn't one. */
  counterparty?: string;
  flow?: string;
}

/** What a posting is, for its journal lines; a side it doesn't name is whoever holds its biggest line. */
export interface PostMeta {
  memo: string;
  kind?: TxnKind;
  category?: string;
  /** Who the money goes to: someone in the world by id, else an outside payee by name. */
  counterparty?: string;
  /** Who it comes from, the same way. */
  payer?: string;
  flow?: string;
  /** Skip the funds check (an opening balance, a correction); a posting is otherwise refused when a paying account can't cover its line. */
  unchecked?: boolean;
}

/** Opening an account from a product: a loan's disbursement, a new card, a mortgage secured by a property. */
export interface OpenAccount {
  id?: EntityId;
  name: string;
  product: string;
  owners: Owner[];
  /** A loan's principal paid out to `into` (or to the outside, when buying something), or a card's limit. */
  cents?: number;
  into?: string;
  term_months?: number;
  apr_pct?: number;
  secured_by?: EntityId;
  /** Issue a card (a debit card on checking, a credit card on a card account), with its gear item. */
  card?: boolean;
  /** The day of the month a loan is due, a card's statement closes, and an account the minimum is paid from. */
  due_day?: number;
  statement_day?: number;
  autopay_from?: EntityId;
  /** The words of a loan's payout in the journal, and of its card's name: the caller's; none given, the engine's own. */
  memo?: string;
  card_name?: string;
  /** An agent's tool opens it: only what is given is set (no due day, statement day or autopay of the engine's own). */
  plain?: true;
}

/** What a read of the books needs: the world (its products and features) and the state. */
export type Books = Pick<ReadContext, "world" | "state">;

/** The foundation's money surface for modules. Every function is pure. */
export interface FinanceApi {
  classOf(books: Books, account: EntityId): AccountClass | null;
  traitsOf(books: Books, account: EntityId): ClassTraits | null;
  /** The owners of any entity with an `owners` list (accounts, businesses, holdings, properties); an older single `owner` reads as the owner. */
  ownersOf(state: Readonly<WorldState>, entity: EntityId): Owner[];
  /** A party's share of an entity's worth, percent (0 when its role carries none). */
  shareOf(state: Readonly<WorldState>, entity: EntityId, party: EntityId): number;
  /** Whom a party's own interests are: them, their household and its members, and each party any of those counts the worth of (DESIGN §25.1). */
  interestsOf(ctx: ReadContext, who: EntityId): ReadonlySet<EntityId>;
  /**
   * Whether money from `from`, which `who` only manages, paid to `to` would be for `who` rather than
   * for whom the money is (DESIGN §25.1). A payee in the world is judged where the payment lands too:
   * `deposit`, the account the payment names, where it's theirs, else their deposit account.
   */
  paysFor(ctx: ReadContext, who: EntityId, to: string, from: string, deposit?: EntityId): boolean;
  /** Whether money from `from` paid into `account` would land where `who` could move it on: an account they may spend by a role of their own that isn't wholly the money's own people's, while the money isn't wholly theirs (DESIGN §25.1). */
  landsInReach(ctx: ReadContext, who: EntityId, account: EntityId, from: string): boolean;
  /** The accounts a party holds with a right (`spend`, `worth` or `sees`), in class order. */
  accountsOf(books: Books, party: EntityId, right?: "spend" | "worth" | "sees"): EntityId[];
  balance(state: Readonly<WorldState>, account: EntityId): number;
  /** What can be spent or drawn now: the balance (or credit left), less holds, plus overdraft room. */
  available(ctx: ReadContext, account: EntityId): number;
  product(ctx: ReadContext, account: EntityId): ResolvedProduct | null;
  /** Where money paid to a party lands by default: their best deposit account, never `except`. */
  depositAccount(ctx: ReadContext, party: EntityId, except?: EntityId): EntityId | null;
  partyKind(ctx: ReadContext, id: EntityId): PartyKind | null;
  /** Whether a feature runs for a party at its Money level and the world's toggles. */
  feature(ctx: ReadContext, party: EntityId, feature: FinanceFeature): boolean;
  /** The outside account for a counterparty (`employer:acme`, `tax:federal`). */
  outside(id: string): string;
  /**
   * Whether a party may use an account on one side of a payment: `from` needs it open, theirs to
   * spend from, and not locked (a CD or a retirement account); `into` needs it not closed, theirs,
   * and not a CD. Null when it may; check every account a module pays from or into.
   */
  mayUse(ctx: ReadContext, party: EntityId, account: EntityId, side: "from" | "into"): Rejection | null;
  pay(ctx: ReadContext, payment: Payment): LedgerEvent[] | Rejection;
  /** A posting of any number of lines with its journal lines, as one unit. */
  post(ctx: ReadContext, lines: PostingLine[], meta: PostMeta): LedgerEvent[] | Rejection;
  /** A payday, bill or decline note: a signal for the POV, a secret note in anyone else's record. */
  /** A signal for `who` worded by the line `line` of the history lines, filled with `fields`; none where the line is not said. */
  note(ctx: ReadContext, who: EntityId, cls: "bill" | "decline", line: string, fields: LineFields, at?: number): LedgerEvent[];
  money(ctx: ReadContext, cents: number): string;
  /** Splits an amount: fixed amounts first, then percentages of the rest; what's left to `rest`. */
  split(cents: number, splits: readonly FlowSplit[], rest: string): { to: string; cents: number }[];
  /** The clock instants a schedule falls due in `(from, to]`, counting intervals from `start`; with `most`, only the soonest that many, walked no further than needed. */
  occurrences(ctx: ReadContext, schedule: FlowSchedule, from: number, to: number, start?: string, most?: number): number[];
  /** The business day a day rolls to (`before` or `after` a weekend or day-off holiday). */
  businessDay(ctx: ReadContext, day: number, roll: "before" | "after"): number;
  /** Every flow in force: flow entities and every module's derived flows. */
  flows(ctx: ReadContext): Flow[];
  openAccount(ctx: ReadContext, spec: OpenAccount): LedgerEvent[] | Rejection;
  /**
   * An application for credit, as the player's makes it: where credit reports run, a hard inquiry
   * and the lender's decision at the applicant's score; anywhere, no more than a lender extends (a
   * card's limit for the score, a loan no larger than what secures it is worth or the most it lends
   * unsecured). A decline is a `declined` rejection and applies nothing; an approval is the inquiry
   * and the opened account at the decided APR, a loan's principal paid to `into`.
   */
  applyCredit(ctx: ReadContext, who: EntityId, app: CreditApplication & { into?: string; id?: EntityId; name?: string }): LedgerEvent[] | Rejection;
  /** The loans and mortgages an asset secures. */
  securedBy(state: Readonly<WorldState>, asset: EntityId): EntityId[];
  /** A party's net worth with every module's assets. */
  netWorth(ctx: ReadContext, party: EntityId): number;
}

/** What a module registers. */
export interface FinanceRegistry {
  readonly core: CoreRegistry;
  readonly api: FinanceApi;
  /** Declared fields a module adds to one of the foundation's kinds. */
  fields(kind: FinanceKind, fields: Record<string, FieldDef>): void;
  flows(source: FlowSource): void;
  amount(id: string, provider: AmountProvider): void;
  worth(source: WorthSource): void;
  sale(hook: SaleHook): void;
  view(section: ViewSection): void;
  summary(source: SummarySource): void;
  tasks(source: TaskSource): void;
}

export type FinanceModule = (r: FinanceRegistry) => void;

/** The hooks every module registered, as the foundation reads them. */
export interface FinanceHooks {
  fields: Record<string, Record<string, FieldDef>>;
  flows: FlowSource[];
  amounts: Record<string, AmountProvider>;
  worth: WorthSource[];
  sales: SaleHook[];
  views: ViewSection[];
  summaries: SummarySource[];
  tasks?: TaskSource[];
}

/** The kinds the foundation registers, whose fields modules may add to. */
export type FinanceKind = "account" | "card" | "flow" | "trust" | "business" | "job" | "holding" | "property" | "invoice";

declare module "../../../engine/registry" {
  interface QueryMap {
    /** A character's own money in plain words, for their mind (DESIGN §24, §25.11). */
    "economy.summary": (ctx: ReadContext, who: EntityId) => MoneySummary;
    /** Every party an account (or any owned entity) names on its owners list. */
    "economy.holders": (ctx: ReadContext, entity: EntityId) => EntityId[];
    /** Where an owner's share of a business's profit goes (the holdings module). */
    "economy.stake_route": (ctx: ReadContext, owner: EntityId, business: EntityId) => { account: EntityId } | { reinvest: true } | null;
    /** A business's books over `[from, to)` (the work module). */
    "economy.business_books": (ctx: ReadContext, business: EntityId, from: number, to: number) => { revenue: number; expenses: number; profit: number; receivables: number; payables: number };
    /** The account a business's takings land in and its payroll comes from (the work module). */
    "economy.operating_account": (ctx: ReadContext, business: EntityId) => EntityId | null;
    /** A person's ordinary income in a tax year (the work module). */
    "economy.ordinary_income": (ctx: ReadContext, person: EntityId, year: number) => { gross: number; taxable: number; filing: FilingStatus };
    /** Income tax on a taxable amount for a filing status (the work module). */
    "economy.income_tax": (ctx: ReadContext, filing: FilingStatus, taxable: number) => number;
  }
  interface ServiceMap {
    /** Books an owner's share of a business's profit paid out (the holdings module). */
    "economy.stake_paid": (ctx: ReadContext, owner: EntityId, business: EntityId, cents: number, reinvested: boolean) => LedgerEvent[];
  }
}
