// GM (plan §14, the GM view): the chat as the GM sees it, secrets included, and the controls that change it, each change his own
// edit with its Undo: People (everyone and everything, one opened whole, Spawn, what the player claimed), and every other section
// the kept chunk lists (`src/ui/kept/gm/`). The whole page is behind the spoiler gate. Open, it mounts the GM view from the kept
// chunk (`kept/gm/mount.tsx`) through the kept slot, as the World page mounts its things browser. Its address is a section and an
// id within it (`at: [section, id]`), so a link lands on one person, party or track; the view's own moves go into the address.

import { useEffect, useRef, useState } from "preact/hooks";
import { Gated, PageHeader } from "../../../frontend/components";
import { useApp } from "../../app";
import type { GmPlace } from "../../kept/gm/section";
import { KeptSlot } from "../../kept/slot";
import type { PageEntry } from "../../page-entry";
import { createStore, useSelect } from "../../store";
import { useUiSettings } from "../../ui-settings";

const GATE_WHY = "The GM view shows everything as it stands, secrets included: who everyone is and what they hold, where each part of the story stands, and every edit you made. Any of it can give away what comes next.";

/** The GM view's place as the route's names: the section, then the id within it. */
export function gmAtOf(place: GmPlace): string[] {
  if (place.section === null) return [];
  return place.id === null ? [place.section] : [place.section, place.id];
}

/** The place the route's names lead to: a section and an id within it, each null where the names give none. */
export function gmPlaceOf(at: readonly string[] | undefined): GmPlace {
  const [section, id] = at ?? [];
  return { section: section === undefined || section === "" ? null : section, id: id === undefined || id === "" ? null : id };
}

const samePlace = (a: GmPlace, b: GmPlace): boolean => a.section === b.section && a.id === b.id;

export function GmPage(props: { chat: string; at?: readonly string[] }) {
  const app = useApp();
  const { chat } = props;
  const settings = useUiSettings();
  const gateOpen = useSelect(app.gate, (opened) => opened.has(chat));
  const [place] = useState(() => createStore<GmPlace>(gmPlaceOf(props.at)));
  // A route that moved (Back, a link, a reload) moves the view; the view's own move goes into the route, once.
  const routed = useRef(gmPlaceOf(props.at));
  routed.current = gmPlaceOf(props.at);
  if (!samePlace(routed.current, place.get())) place.set(routed.current);
  useEffect(() => place.subscribe((next) => (samePlace(next, routed.current) ? undefined : app.go({ page: "gm", chat, at: gmAtOf(next) }))), [chat]);
  return (
    <div class="lre-stack rpe-page" data-page="gm">
      <PageHeader title="GM" subtitle="This chat as the GM sees it, secrets included, and everything you can change in it." />
      <Gated open={gateOpen} onOpen={() => app.gate.open(chat)} onClose={() => app.gate.close(chat)} why={GATE_WHY}>
        <div class="rpe-play rpe-kept-gm">
          <KeptSlot class="rpe-kept-gm-body" keys={[chat]} mount={(kept, root) => kept.mountGm(root, { client: app.client, chat, host: app.keptHost(), timers: app.timers, settings: () => settings.values.get(), openBuild: () => app.go({ page: "build", chat }), open: app.go, place })} />
        </div>
      </Gated>
    </div>
  );
}

export const entry: PageEntry = { id: "gm", title: "GM", icon: "sliders", shells: ["web", "drawer"], needsChat: true, often: true, order: 45, render: (route) => <GmPage chat={route.chat} at={route.at} /> };
