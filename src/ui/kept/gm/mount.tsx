// The GM page's view (plan §14, the GM view; PlanChatUI-P6, -P7): a section bar over the
// sections of this folder (`list.ts`, one module each, `section.ts`), and the open section over the GM's editor the things browser
// shares (`../editor.tsx`), which reads the section's parts of the GM view and sends every change as his own edit with its Undo.
// Where it stands (a section, an id in it) is the page's address: the page moves it in `place` and the view moves `place` back, as
// Build's inner place moves. A link from a GM view to a character's page (`gmOpen`) opens them in People.

import { useEffect, useId, useRef } from "preact/hooks";
import { useApp as useToday } from "../../../frontend/app";
import { Empty, IdsSurface, Tabs, tabPanel } from "../../../frontend/components";
import { Skeleton } from "../../../frontend/skeleton";
import { useGmFocus } from "../../../frontend/gm/ui";
import { RealityNames } from "../../../frontend/gm/entity";
import type { RealitiesHeld } from "../../../shared/state-view";
import type { Readable, Store } from "../../store";
import { createStore, useSelect } from "../../store";
import { type KeptEditorMount, type Limits, mountKept, useKeptEditor } from "../editor";
import { GM_SECTIONS } from "./list";
import type { GmPageSection, GmPlace } from "./section";

/**
 * What the GM view is given to mount: what the Play view is, and where the page's address stands; the reality it shows where the page
 * picked another than the scene's (`reality`, fixed while it shows: the page mounts it again for another, and `looking`: it only looks,
 * and offers no edit); the names of the chat's realities, to name where one away went; and what to tell the page of the realities the
 * chat's state says it holds (`onHeld`: null for one alone), so the page asks their list only then.
 */
export interface GmMount extends KeptEditorMount {
  place: Store<GmPlace>;
  looking?: boolean;
  names?: Readable<ReadonlyMap<string, string>>;
  onHeld?(held: RealitiesHeld | null): void;
}

/** No names of realities: a chat of one reality, or a view mounted with none. */
const NO_NAMES: Readable<ReadonlyMap<string, string>> = createStore<ReadonlyMap<string, string>>(new Map());

/** The section the address names; the first when it names none, or one there is not. */
export function sectionAt(sections: readonly GmPageSection[], id: string | null): GmPageSection | undefined {
  return sections.find((s) => s.id === id) ?? sections[0];
}

function GmBody(props: { mount: GmMount; limits: Limits | null; section: GmPageSection; place: GmPlace }) {
  const { mount, section, place } = props;
  const { editor, gm, notice } = useKeptEditor(mount.chat, props.limits, section.parts, mount.looking === true);
  const panel = useId();
  const go = (to: string, id: string | null = null) => mount.place.set({ section: to, id });
  useGmFocus((entity) => go("people", entity));
  // Keep the last rendered section while another is reading its own parts.
  // Inactive sections retain local selection and drafts without observing new heads.
  const visited = useRef(new Map<string, import("preact").VNode>());
  const Section = section.component;
  if (editor && gm) visited.current.set(section.id,
    <Section chat={mount.chat} editor={editor} gm={gm} id={place.section === section.id ? place.id : null} open={(id) => go(section.id, id)} go={go} page={mount.open} />,
  );
  return (
    <div class="lre-stack lre-gm" data-lre-kept-gm={mount.chat} data-lre-gm-section={section.id}>
      <Tabs value={section.id} tabs={GM_SECTIONS.map((s) => ({ id: s.id, label: s.title }))} onChange={(id) => go(id)} label="GM sections" panelId={panel} />
      <div class="lre-stack" {...tabPanel(panel, section.id)}>
        {notice}
        {editor === null || gm === null ? <Skeleton label={`Loading ${section.title}`} /> : null}
        {[...visited.current].map(([id, body]) => (
          <div key={id} hidden={id !== section.id || !editor || !gm}>{body}</div>
        ))}
      </div>
    </div>
  );
}

function GmView(props: { mount: GmMount; limits: Limits | null }) {
  const place = useSelect(props.mount.place, (p) => p);
  const names = useSelect(props.mount.names ?? NO_NAMES, (n) => n);
  // What the chat's state says of its realities, told to the page as it changes: the page asks their list only where there are more than one.
  const held = useSelect(useToday().sync, (s) => s.view?.realities ?? null);
  const { onHeld } = props.mount;
  useEffect(() => onHeld?.(held), [held?.count, held?.scene]);
  const section = sectionAt(GM_SECTIONS, place.section);
  if (section === undefined) return <Empty icon="sliders">This build has no GM sections.</Empty>;
  return (
    <IdsSurface.Provider value={true}>
      <RealityNames.Provider value={names}>
        <GmBody mount={props.mount} limits={props.limits} section={section} place={place} />
      </RealityNames.Provider>
    </IdsSurface.Provider>
  );
}

/** The active reality shares the chat's state. Its sections can be read
 * while the request for edit settings is still in flight. */
export function mountGm(root: HTMLElement, mount: GmMount): () => void {
  return mountKept(root, mount, "The GM view could not be read", (limits) => <GmView mount={mount} limits={limits} />);
}
