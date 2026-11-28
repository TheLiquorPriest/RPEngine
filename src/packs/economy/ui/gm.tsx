// A party's money with the GM's controls (DESIGN §7, §25; ORG-SPEC §6.2), the hub an organization's
// Money tab draws for the GM (`OrgTabDef.gm`): the same segments the player sees at that party's own
// level, with money in and out, statuses, autopay, card states, flows, jobs, prices and every
// declared field, each one edit with its own GM edit chip. Its pages stack over the segments as GM
// pages, each kept mounted under the one over it.

import type { ComponentChildren } from "preact";
import { useEffect, useId, useRef, useState } from "preact/hooks";
import type { FinanceView } from "../../../shared/finance";
import { useApp, useView } from "../../../frontend/app";
import { gmOpen } from "../../../frontend/gm/gate";
import { MoneyHub, type GmControls } from "./hub";
import { ALL_ACTIVITY, possessive, type ActivityFilter, type MoneySegment } from "./layout";
import type { Elsewhere, HubNav, HubPage } from "./nav";
import { HubPageView, pageLabel } from "./pages";

/** GM → Orgs (ORG-SPEC §6.1), where a person's organizations open. */
const GM_ORGS = "orgs.orgs";

/**
 * The GM pages as a stack (the World page's `usePages` holds one page; money's go deeper: a thing, an
 * action), with its focus rules: opening a page focuses its Back, Back returns focus to what
 * opened the page, and Escape goes back one.
 */
function usePageStack() {
  const [stack, setStack] = useState<readonly HubPage[]>([]);
  const ref = useRef<HTMLDivElement>(null);
  const openers = useRef<(HTMLElement | null)[]>([]);
  const shown = useRef(0);
  useEffect(() => {
    const was = shown.current;
    shown.current = stack.length;
    if (stack.length > was) {
      ref.current?.querySelector<HTMLElement>(`:scope > [data-lre-money-level="${stack.length}"] .lre-page-header button`)?.focus();
      return;
    }
    const back = openers.current.splice(stack.length);
    if (back[0]?.isConnected) back[0].focus();
  }, [stack.length]);
  // Back from a page only while it's the top one, so an answer that comes after Back was tapped doesn't go back twice.
  const backFrom = (level: number) => setStack((s) => (s.length === level ? s.slice(0, -1) : s));
  return {
    stack,
    open: (page: HubPage) => {
      openers.current.push(document.activeElement instanceof HTMLElement ? document.activeElement : null);
      setStack((s) => [...s, page]);
    },
    backFrom,
    ref,
    onKeyDown: (event: KeyboardEvent) => {
      if (event.key !== "Escape" || stack.length === 0 || event.defaultPrevented) return;
      event.preventDefault();
      event.stopPropagation();
      backFrom(stack.length);
    },
  };
}

/**
 * One party's money in a GM view: what goes above it, its segments, and the pages opened over them, all in
 * the page. Where it leaves money (an organization, a panel of Play), `onElsewhere` takes it, as the page
 * hosting it routes (the GM page's Orgs section); absent, an organization is asked for as a GM section of
 * the UI state (`gmOpen`), and a panel is not opened.
 */
export function GmHub(props: { view: FinanceView; controls: GmControls; above?: ComponentChildren; below?: ComponentChildren; onElsewhere?(to: Elsewhere): void }) {
  const { view, controls } = props;
  const app = useApp();
  const now = useView()?.hud?.clock.minutes ?? null;
  const pages = usePageStack();
  const [segment, setSegment] = useState<MoneySegment>("summary");
  const [filter, setFilter] = useState<ActivityFilter>(ALL_ACTIVITY);
  const panelId = useId();
  const label = `${possessive(view.name, view.partyKind === "household")} money`;
  const top = pages.stack.length;
  const elsewhere = (to: Elsewhere) => {
    if (props.onElsewhere) props.onElsewhere(to);
    else if ("org" in to) app.ui.update((ui) => (to.org === null ? { ...ui, gm: { ...ui.gm, section: GM_ORGS } } : gmOpen(ui, GM_ORGS, to.org)));
  };
  const navAt = (level: number): HubNav => {
    const under = level >= 2 ? pages.stack[level - 2] : undefined;
    return { page: pages.stack[level - 1] ?? null, open: pages.open, back: () => pages.backFrom(level), elsewhere, frame: "gm", backLabel: under ? pageLabel(view, under) : label };
  };
  return (
    <div ref={pages.ref} class="lre-gm-pages lre-money-root" onKeyDown={pages.onKeyDown} data-lre-gm-money={view.party}>
      <div class="lre-stack lre-gm-list" hidden={top > 0}>
        {props.above}
        <MoneyHub view={view} controls={controls} nav={navAt(0)} segment={segment} onSegment={setSegment} filter={filter} onFilter={setFilter} now={now} garage={false} panelId={panelId} />
        {props.below}
      </div>
      {pages.stack.map((page, i) => (
        <div key={`${i}:${page.type}:${page.path.join("/")}`} class="lre-money-level" data-lre-money-level={i + 1} hidden={i !== top - 1}>
          <HubPageView page={page} view={view} controls={controls} nav={navAt(i + 1)} />
        </div>
      ))}
    </div>
  );
}
