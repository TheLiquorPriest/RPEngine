// GM (plan §14, the GM view): the chat as the GM sees it, secrets included, and the controls that change it, each change his own
// edit with its Undo: People (everyone and everything, one opened whole, Spawn, what the player claimed), and every other section
// the kept chunk lists (`src/ui/kept/gm/`). It mounts the GM view from the kept
// chunk (`kept/gm/mount.tsx`) through the kept slot, as the World page mounts its things browser. Its address is a section and an
// id within it (`at: [section, id]`), so a link lands on one person, party or track; the view's own moves go into the address.
// Where the chat holds more than one reality (plan §6.6), a picker above the view offers each, the scene's first: the view is
// mounted again for the one picked, reads it, and while it is another than the scene's only looks, offering no edit, and says so.

import { useEffect, useRef, useState } from "preact/hooks";
import { PageHeader } from "../../../frontend/components";
import { LookingNote, RealityPicker, realityLook, useOffered } from "../../../frontend/realities";
import type { RealitiesHeld } from "../../../shared/state-view";
import { useApp } from "../../app";
import type { GmPlace } from "../../kept/gm/section";
import { KeptSlot } from "../../kept/slot";
import type { PageEntry } from "../../page-entry";
import { createStore } from "../../store";
import { useUiSettings } from "../../ui-settings";
import { readRealities } from "../world/read";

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
  const [place] = useState(() => createStore<GmPlace>(gmPlaceOf(props.at)));
  // A route that moved (Back, a link, a reload) moves the view; the view's own move goes into the route, once.
  const routed = useRef(gmPlaceOf(props.at));
  routed.current = gmPlaceOf(props.at);
  if (!samePlace(routed.current, place.get())) place.set(routed.current);
  useEffect(() => place.subscribe((next) => (samePlace(next, routed.current) ? undefined : app.go({ page: "gm", chat, at: gmAtOf(next) }))), [chat]);
  // What the view's state says of the chat's realities (none for one alone), the list read only then, and the one he picked, none at first.
  const [held, setHeld] = useState<RealitiesHeld | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  useEffect(() => {
    setHeld(null);
    setPicked(null);
  }, [chat]);
  const realities = useOffered(held, () => readRealities(app.client, chat, null), chat);
  const look = realityLook(realities, picked);
  // The view is mounted for the scene's reality, following it, and again only for another he picks, which it then only looks into.
  const other = look.looking ? look.shown : null;
  const [names] = useState(() => createStore<ReadonlyMap<string, string>>(new Map()));
  useEffect(() => names.set(new Map(realities.map((r) => [r.id, r.name]))), [realities]);
  return (
    <div class="lre-stack rpe-page" data-page="gm">
      <PageHeader title="GM" subtitle="This chat as the GM sees it, secrets included, and everything you can change in it." />
      <RealityPicker offered={realities} look={look} onPick={(id) => setPicked(id)} />
      <LookingNote look={look} onScene={() => setPicked(null)} />
      <div class="rpe-play rpe-kept-gm">
        <KeptSlot
          class="rpe-kept-gm-body"
          keys={[chat, other]}
          mount={(kept, root) =>
            kept.mountGm(root, { client: app.client, shared: !other ? app.chatApp?.(chat) : undefined, chat, host: app.keptHost(), timers: app.timers, settings: () => settings.values.get(), openBuild: () => app.go({ page: "build", chat }), open: app.go, place, reality: other, looking: other !== null, names, onHeld: setHeld })
          }
        />
      </div>
    </div>
  );
}

export const entry: PageEntry = { id: "gm", title: "GM", icon: "sliders", shells: ["web", "drawer"], needsChat: true, often: true, order: 45, render: (route) => <GmPage chat={route.chat} at={route.at} /> };
