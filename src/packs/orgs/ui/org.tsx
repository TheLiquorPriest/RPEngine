// An organization's page (ORG-SPEC §4.3; the `org` sheet): Back, its name, its type badge and your
// title there, then a tab row with only the tabs it has and you may see: Overview, People, Chart
// (where it has positions of its own or organizations above or below it, item 8) and Rules, drawn
// here, and the packs' tabs (`r.orgTab`: Money, Ownership, Taxes…), each while the page holds the
// section it draws, which the backend builds only for a reader who holds its power. A pack's part of
// one of the shell's tabs (People's Payroll) follows that tab's own content. The page is one of the
// `orgs.org` view's, read when the sheet opens (the state view carries only each page's summary), as
// the player character may see the organization, opened on the tab its route
// names (`orgRoute`), else on Overview. The header's overflow holds Rename where you may govern it
// and Leave where you're a member of your own (each done at once, off screen, with Undo: DESIGN §11)
// and Open in GM, which opens RPE's GM page at it (its Orgs section), behind the spoiler gate. Given the GM view's props (`gm`, GM →
// Orgs), each pack's tab draws its GM form (`OrgTabDef.gm`) where it has one, with the GM's edits.

import type { ComponentChildren } from "preact";
import { useId, useState } from "preact/hooks";
import { orgRoute, orgRouteOf, useApp, type App, type SheetRoute } from "../../../frontend/app";
import { OverflowMenu, type MenuItem } from "../../../frontend/build/chrome";
import { Banner, Button, Empty, Field, IdText, PageHeader, Section, Tabs, tabPanel, useBusy } from "../../../frontend/components";
import type { GmSectionProps, OrgShellTab, OrgTabDef, Send, SheetProps } from "../../../frontend/registry";
import type { ChatId } from "../../../shared/ids";
import type { JsonObject } from "../../../shared/json";
import { ORG_ACTIONS } from "../../../shared/org";
import { ORGS_LIST_PANEL, ORGS_SUMMARY_PANEL, type OrgView } from "../../../shared/org-view";
import type { StateView } from "../../../shared/state-view";
import { OFFSTAGE_NOTE } from "../../../shared/offstage";
import { toastQueued } from "../../../frontend/queued";
import { useReadApart } from "../../../frontend/read-apart";
import { hasChart, isWholePage, type ChartPage } from "./chart-model";
import { OrgChart } from "./chart";
import { decodeOrgList, decodeOrgSummaryOf, decodeOrgView } from "./decode";
import { OrgOverview } from "./overview";
import type { PartyAct } from "./party";
import { OrgPeople } from "./people";
import { OrgRules } from "./rules";

/** The page's own tabs, placed among the packs' by `order`; the Chart only where the page has one. */
const SHELL_TABS: readonly { id: OrgShellTab | "chart"; label: string; order: number }[] = [
  { id: "overview", label: "Overview", order: 10 },
  { id: "people", label: "People", order: 20 },
  { id: "chart", label: "Chart", order: 25 },
  { id: "rules", label: "Rules", order: 90 },
];

/** The tabs a page shows, in order: its own (the Chart where it has one), and each pack's whose section it holds. */
export function orgTabs(org: OrgView, defs: readonly OrgTabDef[]): { id: string; label: string; def: OrgTabDef | null }[] {
  const packs = defs.filter((d) => d.within === undefined && org.sections[d.section] !== undefined);
  const shell = SHELL_TABS.filter((t) => t.id !== "chart" || hasChart(org));
  return [...shell.map((t) => ({ ...t, def: null })), ...packs.map((def) => ({ id: def.id, label: def.label, order: def.order, def }))]
    .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id))
    .map(({ id, label, def }) => ({ id, label, def }));
}

export interface OrgPageProps {
  org: OrgView;
  /** The one figure the home shows for it (`orgs.list`), under the Overview's first line. */
  figure: string | null;
  /** Every pack's tab and part (the UI catalog's `orgTabs`). */
  defs: readonly OrgTabDef[];
  /** The tab chosen; one the page doesn't show reads as Overview. */
  tab: string;
  panelId: string;
  onTab(id: string): void;
  onBack(): void;
  chatId: ChatId;
  state: StateView;
  send: Send;
  open(route: SheetRoute): void;
  /** The header's overflow (Play's: Rename, Leave, Open in GM); none in GM → Orgs. */
  menu?: readonly MenuItem[];
  /** Drawn under the header, above the tabs: Rename's form while it is open. */
  above?: ComponentChildren;
  /** Plays one of the party's own controls (Play's sheet); absent, the party's page reads only, as GM → Orgs draws it. */
  act?: PartyAct;
  /** Another organization as the reader holds it, for the Chart's ownership tree (Play's summaries, `orgs.summary`; GM → Orgs' every page); absent, only this one. */
  pageOf?(id: string): ChartPage | null;
  /** The GM view's props (GM → Orgs): each pack's tab then draws its GM form (`OrgTabDef.gm`) where it has one, else its own. */
  gm?: GmSectionProps;
}

/** What the header's overflow does, as the sheet wires it. */
export interface OrgMenuActions {
  rename(): void;
  leave(): void;
  openInGm(): void;
}

/**
 * The header's overflow (§4.3): Rename where the reader may govern it (`org.govern`) and it is in the
 * world, Leave where they're a member by a link of their own (an owner sells, staff quit their job),
 * and Open in GM.
 */
export function orgMenu(org: OrgView, actions: OrgMenuActions): MenuItem[] {
  const governs = org.exists && org.you.powers.some((p) => p.power === "org.govern");
  const member = org.type !== "party" && org.people.some((p) => p.you && p.hows.includes("member"));
  const items: MenuItem[] = [];
  if (governs) items.push({ label: "Rename", icon: "edit", onSelect: actions.rename });
  if (member) items.push({ label: "Leave", icon: "minus", danger: true, onSelect: actions.leave });
  items.push({ label: "Open in GM", icon: "eye", onSelect: actions.openInGm });
  return items;
}

/** Rename's form: the new name, applied at once. */
export function OrgRenameForm(props: { name: string; busy: boolean; onSave(name: string): void; onCancel(): void }) {
  const [name, setName] = useState(props.name);
  const id = useId();
  const next = name.trim();
  const changed = next !== "" && next !== props.name;
  return (
    <form
      class="lre-stack"
      data-lre-org-rename
      onSubmit={(event) => {
        event.preventDefault();
        if (changed) props.onSave(next);
      }}
    >
      <Field label="New name" for={id}>
        <input id={id} class="lre-input" type="text" maxLength={80} value={name} onInput={(event) => setName(event.currentTarget.value)} />
      </Field>
      <Button variant="primary" type="submit" block disabled={!changed} busy={props.busy}>
        Rename
      </Button>
      <Button variant="ghost" block onClick={props.onCancel}>
        Cancel
      </Button>
    </form>
  );
}

export function OrgPage(props: OrgPageProps) {
  const { org, defs } = props;
  const tabs = orgTabs(org, defs);
  // A tab the page no longer shows (its section went with a change in powers) reads as Overview.
  const current = tabs.some((t) => t.id === props.tab) ? props.tab : "overview";
  const def = tabs.find((t) => t.id === current)?.def ?? null;
  const draw = (d: OrgTabDef) => {
    const tab = { chatId: props.chatId, org, section: org.sections[d.section] ?? null, state: props.state, send: props.send, open: props.open };
    return props.gm && d.gm ? <d.gm {...tab} gm={props.gm} /> : <d.component {...tab} />;
  };
  const ownership = tabs.find((t) => t.def?.section === "ownership")?.id;
  // Where another page's Ownership forms are: the tab drawing the economy's `ownership` section, while that page holds it (a summary says
  // so by `stakes`, which also holds that the reader manages its stakes there).
  const ownershipDef = defs.find((d) => d.section === "ownership" && d.within === undefined);
  const pageOf = (id: string): ChartPage | null => (id === org.id ? org : (props.pageOf?.(id) ?? null));
  const body = def ? (
    draw(def)
  ) : current === "people" ? (
    <OrgPeople org={org} ownership={ownership === undefined ? null : () => props.onTab(ownership)} open={props.open} />
  ) : current === "chart" ? (
    <OrgChart key={org.id} org={org} pageOf={pageOf} ownershipTab={(o) => (ownershipDef && (isWholePage(o) ? o.sections[ownershipDef.section] !== undefined : o.stakes) ? ownershipDef.id : null)} open={props.open} onTab={props.onTab} />
  ) : current === "rules" ? (
    <OrgRules org={org} currency={props.state.currency ?? null} open={props.open} />
  ) : (
    <OrgOverview org={org} figure={props.figure} currency={props.state.currency ?? null} {...(props.act ? { act: props.act } : {})} tabs={tabs.map(({ id, label }) => ({ id, label }))} onTab={props.onTab} open={props.open} />
  );
  const parts = defs.filter((d) => d.within === current && org.sections[d.section] !== undefined);
  return (
    <div class="lre-stack" data-lre-sheet-org={org.id} data-lre-org-type={org.type}>
      <PageHeader title={org.name} subtitle={[org.badge, org.you.title].filter((part) => part).join(" · ") || undefined} onBack={props.onBack} actions={props.menu && props.menu.length > 0 ? <OverflowMenu label={`${org.name}: more`} items={props.menu} /> : undefined} />
      {org.exists ? <IdText id={org.id} /> : null}
      {org.ended ? (
        <div data-lre-org-ended={org.id}>
          <Banner tone={org.ended.dissolved !== null ? "neg" : "warn"} icon={org.ended.dissolved !== null ? "close" : "hourglass"} title={org.ended.dissolved !== null ? `Dissolved on ${org.ended.dissolved}` : `Winding up since ${org.ended.winding ?? ""}`} {...(org.ended.mergedInto ? { actions: <Button size="sm" onClick={() => props.open(orgRoute(org.ended?.mergedInto?.id ?? ""))}>Open {org.ended.mergedInto.name}</Button> } : {})}>
            {org.ended.dissolved !== null ? (org.ended.mergedInto ? `Merged into ${org.ended.mergedInto.name}.` : "Wound up: its debts paid and the rest paid out to its owners.") : "It trades no more while it winds up."}
          </Banner>
        </div>
      ) : null}
      {props.above}
      <Tabs label={`${org.name}: tabs`} panelId={props.panelId} value={current} tabs={tabs.map(({ id, label }) => ({ id, label }))} onChange={props.onTab} />
      <div {...tabPanel(props.panelId, current)} class="lre-stack" data-lre-org-tab={current}>
        {body}
        {parts.map((part) => (
          <div key={part.id} data-lre-org-part={part.id}>
            <Section title={part.label}>{draw(part)}</Section>
          </div>
        ))}
      </div>
    </div>
  );
}

/**
 * Plays a control of the party's page or of Start something… as the palette plays an action: done at
 * once, off screen, with its Undo (DESIGN §11).
 */
export function playOrgAction(app: App, chatId: ChatId): PartyAct {
  return (action, params) =>
    void app.request({ type: "lre.action", chatId, action, params, source: "palette" }).then((result) => {
      toastQueued(app, result && "pending" in result ? result : null);
    });
}

/**
 * The `org` sheet: the page of the organization the route names, read when the sheet opens and again when the state it shows changes
 * (the state view carries only each page's summary), opened on the tab the route names (Overview while the page doesn't show that
 * one), the tab chosen kept while the sheet is open, and the header's overflow.
 */
export function OrgSheet(props: SheetProps) {
  const app = useApp();
  const target = orgRouteOf(props.id);
  const [tab, setTab] = useState<string>(target.tab ?? "overview");
  const [renaming, setRenaming] = useState(false);
  const [busy, run] = useBusy();
  const panelId = useId();
  const read = useReadApart({ type: "lre.org", chatId: props.chatId, org: target.org }, props.state);
  const summaries = props.state.panels[ORGS_SUMMARY_PANEL];
  const org = read.status === "read" ? decodeOrgView(read.value.page) : null;
  if (!org) {
    return (
      <div class="lre-stack">
        <PageHeader title={decodeOrgSummaryOf(summaries, target.org)?.name ?? "Organization"} onBack={props.close} />
        <Empty icon={read.status === "reading" ? "hourglass" : "briefcase"}>{read.status === "reading" ? "Reading its page…" : read.status === "failed" ? "Its page could not be read." : "You don't know of it any more."}</Empty>
      </div>
    );
  }
  const list = decodeOrgList(props.state.panels[ORGS_LIST_PANEL]);
  const figure = [...(list?.belong ?? []), ...(list?.known ?? [])].find((r) => r.id === org.id)?.figure ?? null;
  // Rename and Leave are done at once, off screen, with Undo (§4.6; DESIGN §11).
  const act = (action: string, params: JsonObject, done?: () => void) =>
    run(async () => {
      const result = await app.request({ type: "lre.action", chatId: props.chatId, action, params, source: "palette" });
      toastQueued(app, result && "pending" in result ? result : null);
      if (result !== null) done?.();
    });
  const menu = orgMenu(org, {
    rename: () => setRenaming(true),
    leave: () => void app.host.confirm("Leave", `Leave ${org.name}? ${OFFSTAGE_NOTE}`, "danger", "Leave").then((yes) => (yes ? act(ORG_ACTIONS.leave, { org: org.id }) : undefined)),
    openInGm: () => app.open?.({ page: "gm", chat: props.chatId, at: ["orgs", org.id] }),
  });
  const above = renaming ? <OrgRenameForm name={org.name} busy={busy} onSave={(name) => act(ORG_ACTIONS.rename, { org: org.id, name }, () => setRenaming(false))} onCancel={() => setRenaming(false)} /> : null;
  // The other organizations the Chart's ownership tree walks, each read once a render.
  const pages = new Map<string, ChartPage | null>();
  const pageOf = (id: string): ChartPage | null => {
    if (!pages.has(id)) pages.set(id, decodeOrgSummaryOf(summaries, id));
    return pages.get(id) ?? null;
  };
  return <OrgPage org={org} figure={figure} defs={app.catalog.orgTabs} tab={tab} panelId={panelId} onTab={setTab} onBack={props.close} chatId={props.chatId} state={props.state} send={props.send} open={props.open} menu={menu} above={above} act={playOrgAction(app, props.chatId)} pageOf={pageOf} />;
}
