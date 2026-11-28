// GM → Money's body (plan §14, the GM view; DESIGN §7, §25), which the kept section `src/ui/kept/gm/money.tsx` mounts: whose money,
// every party of the chat's world (people, businesses, trusts, households, groups) found by name; one opened (the page's address
// names it) shows its money as the economy pack's GM hub draws it, at that party's own level, with the GM's controls: money in and
// out, statuses, autopay, cards, flows, jobs, prices and fields, each one edit with its Undo. A way out of money to an organization
// opens it in GM → Orgs.

import { useEffect, useState } from "preact/hooks";
import { Banner, Button, Empty, List, ListRow, PageHeader, SearchField, Section } from "../components";
import { humanize } from "../format";
import { type GmSectionBody, nameOf } from "./editor";
import { GmHub } from "../../packs/economy/ui/gm";
import { gmParties, possessive } from "../../packs/economy/ui/layout";
import type { Elsewhere } from "../../packs/economy/ui/nav";
import { PARTY_KINDS } from "../../shared/finance";

/** One party opened by the address: its money asked for while it shows, Reading… until it lands. */
function Party(props: GmSectionBody & { party: string }) {
  const { editor } = props;
  useEffect(() => editor.need({ money: [props.party] }), [props.party]);
  const party = gmParties(editor.gm, PARTY_KINDS).find((p) => p.id === props.party);
  if (party === undefined) {
    const known = editor.gm.entities.some((e) => e.id === props.party);
    return (
      <Banner tone="warn" icon="alert" title="No money kept here" actions={<Button onClick={() => props.open(null)}>Back to Whose money</Button>}>
        <span>{known ? `${nameOf(editor.gm, props.party)} is no person, business, trust, household or group still in the world, so the economy keeps no money for it.` : `Nothing in this chat's world has the id ${props.party}.`}</span>
      </Banner>
    );
  }
  const view = editor.gm.money.find((m) => m.party === props.party);
  if (view === undefined) return <Empty icon="hourglass">{`Reading ${possessive(party.name, party.kind === "household")} money…`}</Empty>;
  const elsewhere = (to: Elsewhere): void => {
    if ("org" in to) props.go("orgs", to.org);
    else props.page({ page: "play", chat: props.chat });
  };
  return (
    <GmHub
      key={view.party}
      view={view}
      controls={{ mode: "gm", busy: editor.busy, currency: editor.currency, edit: (ops) => editor.edit(ops), gm: editor.gm, need: editor.need }}
      onElsewhere={elsewhere}
      above={<PageHeader title={`${possessive(view.name, view.partyKind === "household")} money`} subtitle={humanize(party.kind)} onBack={() => props.open(null)} backLabel="Whose money" />}
    />
  );
}

/** Whose money, or the party the address names. */
export function GmMoney(props: GmSectionBody) {
  const { editor } = props;
  const [query, setQuery] = useState("");
  if (props.id !== null) return <Party key={props.id} {...props} party={props.id} />;
  const pov = editor.gm.entities.find((e) => e.pov)?.id ?? null;
  const words = query.trim().toLowerCase();
  const parties = gmParties(editor.gm, PARTY_KINDS)
    .filter((p) => words === "" || p.name.toLowerCase().includes(words) || p.id.toLowerCase().includes(words))
    .sort((a, b) => Number(b.id === pov) - Number(a.id === pov) || a.name.localeCompare(b.name));
  return (
    <div class="lre-stack" data-lre-gm-whose-money>
      <Section title="Whose money">
        <span class="lre-field-help">Everyone and everything the economy keeps money for. Open one to see and change its money as the GM.</span>
        <SearchField label="Search by name" placeholder="Search by name" value={query} status={`${parties.length} found`} onInput={setQuery} />
        {parties.length === 0 ? (
          <p class="lre-gm-none">{words === "" ? "No one in this world keeps money." : "Nothing by that name."}</p>
        ) : (
          <List>
            {parties.map((p) => (
              <ListRow key={p.id} row={p.id} id={p.id} icon={p.kind === "person" ? "user" : "users"} title={p.name} subtitle={p.id === pov ? `${humanize(p.kind)} · the player character` : humanize(p.kind)} chevron onClick={() => props.open(p.id)} />
            ))}
          </List>
        )}
      </Section>
    </div>
  );
}
