// What the history window is now, for the chat's window marker (`GET /api/v1/chats/:chat/window`, STANDALONE-PLAN §4.2, §8.1; READINGS R-181): whether the window is on for the chat, the first history
// message it keeps on the chat's current path (the step and the hold as the chat's settings set them), how many messages lie above it, and how many of those the story record does not cover yet.
// The turn lane gives the window's facts (`WindowView`: the setting, the first message kept, what the record covers at the chat's head); the counts are made here from the chat's path as Lumiverse's rows
// have it. A hidden message is counted only where the chat's setting lets agents read hidden messages (R-181, D-52), and is not otherwise above the window at all; one RPE hid (`hidden: "rpe"`, plan
// 3.2.1 item 11) is always counted, as its text is the story's.

import type { WindowStep } from "./answer";
import type { KeepPoint } from "./wire";

export const CHAT_WINDOW_PATH = "/api/v1/chats/:chat/window";

/** The window's facts for a chat's path, from the turn lane: its setting, where it cuts, and what the story record covers. */
export interface WindowView {
  /** The chat's window is on: its setting keeps a number of messages. */
  on: boolean;
  /**
   * The first message the prompt holds on the path given: the window's first kept, with the step and the hold as set, or, where agents may
   * read hidden messages, the first after it the user did not hide, and always past those RPE hid (`firstHeld` in `src/story/window`); null where nothing lies before it.
   */
  first: KeepPoint | null;
  /** The ids of the messages on the path the story record covers, read at the chat's head. */
  covered: ReadonlySet<string>;
}

/** The turn lane: the window as it stands for a chat's current path (every message of it, in order, each with its hidden mark). */
export type WindowViewOf = (chat: string, path: readonly WindowStep[]) => Promise<WindowView>;

/** What the marker reads. */
export interface WindowShown {
  on: boolean;
  /** Lumiverse's id of the first history message the window keeps; null where it keeps all, or is off. */
  first: string | null;
  /** The history message just above `first`, the one the marker stands under; null where nothing is above it. */
  before: string | null;
  /** History messages above the window. */
  above: number;
  /** Of those, how many the story does not cover yet. */
  uncovered: number;
  /** Messages of the chat RPE hid in Lumiverse past his `history.hide` threshold (plan 3.2.1 item 11), wherever they lie. */
  hiddenByRpe: number;
}

/** The chat's window as its marker reads it, for a chat of the signed-in user: the route serves it, and the Assistant's tools of the story call it. */
export type ChatWindow = (user: string, chat: string) => Promise<WindowShown>;

/** The marker's counts from the window's facts and the path: `readable` is the chat's setting that lets agents read the messages the user hid. */
export function windowShown(path: readonly { id: string; index: number; hidden: boolean | "rpe" }[], view: WindowView, readable: boolean): WindowShown {
  const hiddenByRpe = path.filter((s) => s.hidden === "rpe").length;
  if (!view.on || view.first === null) return { on: view.on, first: null, before: null, above: 0, uncovered: 0, hiddenByRpe };
  const edge = view.first.index;
  const above = path.filter((s) => s.index < edge && (readable || s.hidden !== true));
  return {
    on: true,
    first: view.first.id,
    before: above.at(-1)?.id ?? null,
    above: above.length,
    uncovered: above.filter((s) => !view.covered.has(s.id)).length,
    hiddenByRpe,
  };
}
