// The GM page's view (plan §14, the GM view; PlanChatUI-P6, -P7): a section bar over the
// sections of this folder (`list.ts`, one module each, `section.ts`), and the open section over the GM's editor the things browser
// shares (`../editor.tsx`), which reads the section's parts of the GM view and sends every change as his own edit with its Undo.
// Where it stands (a section, an id in it) is the page's address: the page moves it in `place` and the view moves `place` back, as
// Build's inner place moves. A link from a GM view to a character's page (`gmOpen`) opens them in People.

import { useId } from "preact/hooks";
import { Empty, IdsSurface, Tabs, tabPanel } from "../../../frontend/components";
import { useGmFocus } from "../../../frontend/gm/ui";
import { RealityNames } from "../../../frontend/gm/entity";
import type { Store } from "../../store";
import { useSelect } from "../../store";
import { type KeptEditorMount, type Limits, mountKept, useKeptEditor } from "../editor";
import { GM_SECTIONS } from "./list";
import type { GmPageSection, GmPlace } from "./section";

/**
 * What the GM view is given to mount: what the Play view is, and where the page's address stands; the reality it shows where the chat
 * holds more than one (`reality`, fixed while it shows: the page mounts it again for another), whether that is another than the scene's
 * (`looking`: it only looks, and offers no edit), and the chat's realities, to name where one away went.
 */
export interface GmMount extends KeptEditorMount {
  place: Store<GmPlace>;
  looking?: boolean;
  realities?: readonly { id: string; name: string }[];
}

/** The section the address names; the first when it names none, or one there is not. */
export function sectionAt(sections: readonly GmPageSection[], id: string | null): GmPageSection | undefined {
  return sections.find((s) => s.id === id) ?? sections[0];
}

function GmBody(props: { mount: GmMount; limits: Limits; section: GmPageSection; place: GmPlace }) {
  const { mount, section, place } = props;
  const { editor, gm, notice } = useKeptEditor(mount.chat, props.limits, section.parts, mount.looking === true);
  const panel = useId();
  const go = (to: string, id: string | null = null) => mount.place.set({ section: to, id });
  useGmFocus((entity) => go("people", entity));
  const Section = section.component;
  return (
    <div class="lre-stack lre-gm" data-lre-kept-gm={mount.chat} data-lre-gm-section={section.id}>
      <Tabs value={section.id} tabs={GM_SECTIONS.map((s) => ({ id: s.id, label: s.title }))} onChange={(id) => go(id)} label="GM sections" panelId={panel} />
      <div class="lre-stack" {...tabPanel(panel, section.id)}>
        {notice}
        {editor === null || gm === null ? (
          <Empty icon="hourglass">{`Reading this chat's ${section.title.toLowerCase()}…`}</Empty>
        ) : (
          <Section key={section.id} chat={mount.chat} editor={editor} gm={gm} id={place.section === section.id ? place.id : null} open={(id) => go(section.id, id)} go={go} page={mount.open} />
        )}
      </div>
    </div>
  );
}

function GmView(props: { mount: GmMount; limits: Limits }) {
  const place = useSelect(props.mount.place, (p) => p);
  const section = sectionAt(GM_SECTIONS, place.section);
  if (section === undefined) return <Empty icon="sliders">This build has no GM sections.</Empty>;
  return (
    <IdsSurface.Provider value={true}>
      <RealityNames.Provider value={new Map((props.mount.realities ?? []).map((r) => [r.id, r.name]))}>
        <GmBody mount={props.mount} limits={props.limits} section={section} place={place} />
      </RealityNames.Provider>
    </IdsSurface.Provider>
  );
}

/**
 * The GM view for `mount.chat` in `root`: a kept App of its own while it shows, taken away with all it started. It reads the bounds
 * first; if they cannot be read it says so where the view would be.
 */
export function mountGm(root: HTMLElement, mount: GmMount): () => void {
  return mountKept(root, mount, "The GM view could not be read", (limits) => <GmView mount={mount} limits={limits} />);
}
