// Play → People, a person's sheet: Money between you (the economy pack's part of it, `r.personPart`):
// the accounts the player shares with them and the payments that run between the two of them (wages,
// rent, what is owed). It is drawn from the player's own money, the `economy.money` panel the state
// view already carries: an account the player holds that lists the person among its owners, and a
// flow of the player's whose payer or payee is the person. No route is asked, and nothing the player
// does not hold is shown: what the engine keeps of another's own money is not here. Where there is
// nothing between them there is no section. A shared account opens the player's own page for it, a
// payment its page in Money.

import { useMemo } from "preact/hooks";
import { Section, List, ListRow } from "../../../frontend/components";
import { humanize } from "../../../frontend/format";
import type { PersonPartProps } from "../../../frontend/registry";
import { CLASS_TRAITS, OWNER_ROLE_LABELS, type FinanceView, type FlowStatus, type OwnerRole } from "../../../shared/finance";
import type { EntityId } from "../../../shared/ids";
import type { IconName } from "../../../ui/icons";
import { DEFAULT_CURRENCY, formatMoney } from "../../../shared/world";
import { decodeFinanceView } from "./decode";
import { detailPage } from "./nav";
import { routeOf } from "./routes";

/** An account the player holds that lists the person among its owners, with the part each holds. */
export interface SharedAccount {
  id: EntityId;
  name: string;
  classLabel: string;
  /** From the holder's side: negative on credit means owed. */
  cents: number;
  /** The part the player holds in it, when it is told. */
  yours: OwnerRole | null;
  theirs: OwnerRole;
}

/** A standing payment of the player's whose payer or payee is the person. */
export interface BetweenPayment {
  id: string;
  label: string;
  kind: string;
  /** The amount in words ("$995.00", "the minimum due"). */
  amount: string;
  schedule: string;
  next: string | null;
  status: FlowStatus;
  /** Who pays: the person pays the player, or the player pays the person. */
  from: "them" | "you";
}

export interface MoneyBetween {
  accounts: SharedAccount[];
  payments: BetweenPayment[];
}

/**
 * What lies between the player and `who` in the player's own money: the accounts the two share, and
 * the payments between them, those running first. Null when it is nothing: no money view, the player
 * themselves, or no account and no payment the two have in common.
 */
export function moneyBetween(view: FinanceView | null, who: EntityId): MoneyBetween | null {
  if (view === null || view.party === who) return null;
  const accounts = view.accounts.flatMap((a): SharedAccount[] => {
    const theirs = a.owners.find((o) => o.party === who);
    return theirs === undefined ? [] : [{ id: a.id, name: a.name, classLabel: a.classLabel, cents: a.cents, yours: a.role, theirs: theirs.role }];
  });
  const payments = view.flows
    .filter((f) => f.payer === who || f.payee === who)
    .map((f): BetweenPayment => ({ id: f.id, label: f.label, kind: f.kind, amount: f.amount, schedule: f.schedule, next: f.next, status: f.status, from: f.payer === who ? "them" : "you" }))
    .sort((a, b) => Number(a.status === "ended") - Number(b.status === "ended") || a.label.localeCompare(b.label) || a.id.localeCompare(b.id));
  return accounts.length === 0 && payments.length === 0 ? null : { accounts, payments };
}

const ROLE_WORDS = (role: OwnerRole | null): string => (role === null ? "" : OWNER_ROLE_LABELS[role].one.toLowerCase());

/** The icon of an account by what it does. */
function iconOf(account: SharedAccount, view: FinanceView): IconName {
  const found = view.accounts.find((a) => a.id === account.id);
  const traits = found ? CLASS_TRAITS[found.class] : null;
  return traits?.cash ? "wallet" : traits?.revolving ? "card" : traits?.liability ? "receipt" : "bank";
}

export function MoneyBetweenYou(props: PersonPartProps) {
  const raw = props.state.panels["economy.money"];
  const view = useMemo(() => (raw === undefined || raw === null ? null : decodeFinanceView(raw)), [raw]);
  const between = useMemo(() => moneyBetween(view, props.person), [view, props.person]);
  if (view === null || between === null) return null;
  const currency = props.state.currency ?? DEFAULT_CURRENCY;
  return (
    <Section title="Money between you" flush>
      <List>
        {between.accounts.map((a) => (
          <ListRow
            key={`account:${a.id}`}
            id={a.id}
            icon={iconOf(a, view)}
            title={a.name}
            subtitle={[a.classLabel, `${a.yours === null ? "you" : `you, ${ROLE_WORDS(a.yours)}`}; they, ${ROLE_WORDS(a.theirs)}`].filter((part) => part !== "").join(" · ")}
            value={formatMoney(a.cents, currency)}
            valueTone={a.cents < 0 ? "neg" : undefined}
            chevron
            onClick={() => props.open(routeOf(detailPage("account", a.id), view.party, true))}
          />
        ))}
        {between.payments.map((p) => (
          <ListRow
            key={`flow:${p.id}`}
            id={p.id}
            icon="receipt"
            title={p.label}
            subtitle={[p.from === "them" ? "They pay you" : "You pay them", humanize(p.kind), p.schedule, p.next === null ? "" : `next ${p.next}`, p.status === "active" ? "" : p.status].filter((part) => part !== "").join(" · ")}
            value={p.amount}
            valueTone={p.status === "active" ? (p.from === "them" ? "pos" : "neg") : "muted"}
            chevron
            onClick={() => props.open(routeOf(detailPage("flow", p.id), view.party, true))}
          />
        ))}
      </List>
    </Section>
  );
}
