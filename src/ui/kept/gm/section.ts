// What a section of the GM page is (plan §14, the GM view): a module of its own in this folder that exports `section`, listed in
// `list.ts` by `bun scripts/ui/gm-sections.ts` (the build writes it again), so a section added here needs no edit to a shared file.
// The page shows one section at a time under its section bar, the lowest `order` first; the page's address names the section by
// its `id` and, within it, one id of its own (an entity, a party, an organization, a track), which the section reads as `id`.
// Inside a section the kept App is today's (`useApp()` from `frontend/app`): its state view (`sync`), `request`, `toast`.

import type { ComponentType } from "preact";
import type { BulkEditor } from "../../../frontend/gm/editor";
import type { GmSectionProps } from "../../../frontend/registry";
import type { GmReadPart } from "../../../shared/gm-parts";

/** Where the GM page stands: a section by its id (null: the first) and an id within it (null: the section's own list). */
export interface GmPlace {
  section: string | null;
  id: string | null;
}

/** What a section's component is given. */
export interface GmSectionView {
  chat: string;
  /** The GM's editor over the section's `parts` (and `edits`): the view, the currency, busy, edit and editAll, need, the bounds. */
  editor: BulkEditor;
  /** The same as a pack's GM view gets (`GmHub`'s controls, an organization's GM tabs): edit, reload, changed, send. */
  gm: GmSectionProps;
  /** The id the page's address names within this section; null for its list. */
  id: string | null;
  /** Moves the address to `id` within this section (null: back to its list). */
  open(id: string | null): void;
  /** Moves the address to another section, at `id` within it (none: its list). */
  go(section: string, id?: string | null): void;
  /** Shows one of RPE's other pages (World → For this chat, a turn). */
  page(route: { page: string; chat?: string | null; at?: readonly string[] }): void;
}

/** A section of the GM page. */
export interface GmPageSection {
  /** Its name in the page's address; unique among the sections. */
  id: string;
  /** Its name in the section bar. */
  title: string;
  /** Its place in the bar, the lowest first; ties by id. */
  order: number;
  /** The parts of the GM view it reads (`edits` is read besides, for the notice); what it reads by id it asks through `editor.need`. */
  parts: readonly GmReadPart[];
  component: ComponentType<GmSectionView>;
}
