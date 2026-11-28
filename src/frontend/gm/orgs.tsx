// GM → Orgs' body (plan §14, the GM view; ORG-SPEC §6.1), which the kept section `src/ui/kept/gm/orgs.tsx` mounts: every
// organization of the chat's world as the GM sees it (every member named), found by name; one opened (the page's address names it)
// shows its page as Play draws it, its packs' tabs drawn with the GM's controls where they have them (Money, Ownership, Taxes,
// Decisions, Plan, Projects, Property), each change one edit with its Undo; and who may do what there, each power with what it rests
// on. What a tab opens lands where the GM page keeps it: another organization here, a person, an account or a thing in People, a
// party's money in Money, a place or a quest on its page.

import { useId, useState } from "preact/hooks";
import { orgRouteOf, type SheetRoute, useApp, useView } from "../app";
import { Badge, Banner, Button, Disclosure, Empty, List, ListRow, SearchField, Section } from "../components";
import { humanize } from "../format";
import type { GmSectionBody } from "./editor";
import { OrgPage } from "../../packs/orgs/ui/org";
import { POWER_WORDS } from "../../shared/org";
import type { OrgGmView } from "../../shared/org-view";

/** Who holds which power at an organization, each with what it rests on, as the GM reads it; each person opens in People. */
export function WhoMay(props: { may: OrgGmView["may"]; onPerson(id: string): void }) {
  return (
    <Section title="Who may do what here">
      {props.may.length === 0 ? (
        <p class="lre-gm-none">No one holds a power here.</p>
      ) : (
        <div class="lre-stack" data-lre-gm-org-may>
          {props.may.map((m) => (
            <Disclosure key={m.who.id} summary={`${m.who.name}: ${m.powers.length} ${m.powers.length === 1 ? "power" : "powers"}`}>
              <ul class="rpe-plain lre-stack">
                {m.powers.map((p) => (
                  <li key={p.power}>
                    {`May ${POWER_WORDS[p.power]}, as ${humanize(p.basis)}`}
                    {p.chain.length > 0 ? <span class="lre-field-help">{p.chain.join(" → ")}</span> : null}
                  </li>
                ))}
              </ul>
              <Button size="sm" variant="secondary" icon="user" onClick={() => props.onPerson(m.who.id)}>
                {`Open ${m.who.name}`}
              </Button>
            </Disclosure>
          ))}
        </div>
      )}
    </Section>
  );
}

/** One organization opened by the address: its page with the GM's tabs, and who may do what there. */
function Opened(props: GmSectionBody & { org: OrgGmView; tab: string; onTab(tab: string): void }) {
  const today = useApp();
  const state = useView();
  const panelId = useId();
  const { org } = props;
  if (state === null) return <Empty icon="hourglass">Reading this chat…</Empty>;
  const open = (route: SheetRoute): void => {
    switch (route.kind) {
      case "org": {
        const to = orgRouteOf(route.id);
        if (to.tab !== null) props.onTab(to.tab);
        props.open(to.org);
        return;
      }
      case "person":
      case "account":
      case "item":
        props.go("people", route.id);
        return;
      case "money":
        props.go("money", decodeURIComponent(route.id.split("|")[0] ?? ""));
        return;
      case "place":
        props.page({ page: "places", chat: props.chat, at: [route.id] });
        return;
      case "quest":
        props.page({ page: "quests", chat: props.chat, at: [route.id] });
        return;
      default:
        props.page({ page: "play", chat: props.chat });
    }
  };
  const pageOf = (id: string) => props.editor.gm.orgs.find((o) => o.page.id === id)?.page ?? null;
  return (
    <div class="lre-stack" data-lre-gm-org={org.page.id}>
      <OrgPage org={org.page} figure={null} defs={today.catalog.orgTabs} tab={props.tab} panelId={panelId} onTab={props.onTab} onBack={() => props.open(null)} chatId={props.chat} state={state} send={today.send} open={open} pageOf={pageOf} gm={props.gm} />
      <WhoMay may={org.may} onPerson={(id) => props.go("people", id)} />
    </div>
  );
}

/** Every organization, or the one the address names. */
export function GmOrgs(props: GmSectionBody) {
  const { editor } = props;
  const [query, setQuery] = useState("");
  const [tab, setTab] = useState("overview");
  if (props.id !== null) {
    const org = editor.gm.orgs.find((o) => o.page.id === props.id);
    if (org === undefined) {
      return (
        <Banner tone="warn" icon="alert" title="No such organization" actions={<Button onClick={() => props.open(null)}>Back to Orgs</Button>}>
          <span>{`No organization of this chat's world has the id ${props.id}.`}</span>
        </Banner>
      );
    }
    return <Opened key={org.page.id} {...props} org={org} tab={tab} onTab={setTab} />;
  }
  const words = query.trim().toLowerCase();
  const orgs = editor.gm.orgs.filter((o) => words === "" || o.page.name.toLowerCase().includes(words) || o.page.id.toLowerCase().includes(words)).sort((a, b) => Number(a.page.ended !== null) - Number(b.page.ended !== null) || a.page.name.localeCompare(b.page.name));
  return (
    <div class="lre-stack" data-lre-gm-orgs>
      <Section title="Organizations">
        <span class="lre-field-help">Every organization of this chat's world, as the GM sees it. Open one for its page with the GM's controls and who may do what there.</span>
        <SearchField label="Search by name" placeholder="Search by name" value={query} status={`${orgs.length} found`} onInput={setQuery} />
        {orgs.length === 0 ? (
          <p class="lre-gm-none">{words === "" ? "This chat's world has no organization." : "Nothing by that name."}</p>
        ) : (
          <List>
            {orgs.map((o) => (
              <ListRow key={o.page.id} row={o.page.id} id={o.page.id} icon="briefcase" title={o.page.name} subtitle={o.page.badge} badge={o.page.ended ? <Badge tone="neg">{o.page.ended.dissolved !== null ? "Dissolved" : "Winding up"}</Badge> : undefined} chevron onClick={() => props.open(o.page.id)} />
            ))}
          </List>
        )}
      </Section>
    </div>
  );
}
