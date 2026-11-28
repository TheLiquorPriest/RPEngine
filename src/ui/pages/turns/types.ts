// The Turn page's shared shapes: what a section is drawn from, what a section is, and the turn's folder as the page holds it.

import type { ComponentChildren } from "preact";
import type { FolderEntry, RequestReply, StageTurn, TurnLoreRow, TurnReply, TurnUseReply } from "../../../shared/api";
import type { ReviewShown } from "./review";
import type { RunNode } from "../../live-model";
import type { NoticeLines } from "../../notice-words";

/** A model call's request as the harness kept it and rebuilt it: every message as it was sent, and each tool declared with the file its words came from. */
export type RequestShown = Pick<RequestReply, "same" | "messages" | "tools">;

/** The file open: a file of the turn's folder by its text, or a model call's request rebuilt as it was sent; read, or RPE's reason it gave none. */
export interface OpenShown {
  name: string;
  text: string | null;
  request: RequestShown | null;
  problem: string | null;
}

/**
 * A turn's folder as the page has read it: its entries as RPE lists them (null until read), why the
 * list could not be read, and the file open, with its text once read or RPE's reason it gave none.
 */
export interface FolderShown {
  files: FolderEntry[] | null;
  problem: string | null;
  open: OpenShown | null;
}

export const NO_FOLDER: FolderShown = { files: null, problem: null, open: null };

/** What a part of the Turn page is drawn from: the turn as last read, its runs as the page holds them (the first first), now, and its folder. */
export interface TurnParts {
  turn: TurnReply;
  runs: readonly RunNode[];
  now: number;
  folder: FolderShown;
  /** The notices file's words, for the records of a run's trace that are notices. */
  notices?: NoticeLines;
  /** The lead's first request rebuilt as it was sent, whose prompt messages hold the text of each slice; null until read, and where it cannot be shown. */
  lead?: RequestShown | null;
  /** The lore Lumiverse activated for the turn's prompt, entry by entry; null until read. */
  loreRows?: readonly TurnLoreRow[] | null;
  /** Who was on stage for the turn and who has a perception of it; null until read. */
  stage?: StageTurn | null;
  /** The turn's review card and the record an old engine kept for a carried reply; read once the spoiler gate is open. */
  review?: ReviewShown;
  /** Where the turn's tokens went, from the rows kept of its model calls, read once the spoiler gate is open; null until read. */
  use?: TurnUseReply | null;
  onOpenQuest?(id: string): void;
  /** Opens a setting on the Settings page, by its key. */
  onOpenSetting?: ((key: string) => void) | undefined;
  onOpenFile(name: string): void;
  /** Opens the turn's folder on the Files page, where it is read only. */
  onOpenFolder?(): void;
  onOpenRequest(name: string, held: string | null): void;
  onCloseFile(): void;
}

/** One part of the Turn page, a module of its own under `sections/`: its place, its title, whether it sits behind the spoiler gate, and its body (null when the turn has nothing for it). */
export interface TurnSection {
  id: string;
  /** Where it stands among the sections, the lowest first. */
  order: number;
  title: string;
  spoiler: boolean;
  body(parts: TurnParts): ComponentChildren | null;
}
