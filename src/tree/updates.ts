// How one of the user's own files stands against the shipped file of its name after updates (D58): which shipped text his copy
// was made from, what the updates changed of it since, and what bringing those changes into his copy would come to. Nothing
// here reads a file or the database (`service.ts` does); these are the judgements, as functions of the texts.
//
// The shipped text a copy was made from is the nearest of those RPE has a record of: every text the shipped file held before
// an update changed it (`tree_default`), and the shipped file now. Nearest is fewest lines differing. When the copy was last
// written says it only between texts equally near: a copy saved again after an update, with a line changed, is still the text
// of the shipped file it was made from, and a merge from the text the save's time points at would stop everywhere. A copy
// nearest the shipped file as it is now holds what the updates brought, and nothing waits for it, unless an update since he wrote it
// added lines his copy lacks: then the text he wrote against is its base, and a merge brings them in.

import type { LayerLevel } from "rp-harness/contracts";
import { type DefaultUpdateText, diffOf, type DiffLine, type FileWritten, linesOf, updatesSince } from "./defaults";
import { merge, type MergeConflict, type Merged, type MergeMarks, plainText } from "./merge";

/** How many lines stand in one text and not in the other. */
export function linesApart(a: string, b: string, cells: number): number {
  return a === b ? 0 : diffOf(linesOf(plainText(a)), linesOf(plainText(b)), cells).filter((line) => line.op !== "same").length;
}

/**
 * Which of `texts` (a shipped file's, oldest first) a copy is nearest to, by lines differing; of those equally near, the one
 * nearest in order to `pointed`, the text the shipped file held when the copy was last written, and of two as near to that, the
 * earlier.
 */
export function nearestText(mine: string, texts: readonly string[], pointed: number, cells: number): number {
  let best = -1;
  let least = Number.POSITIVE_INFINITY;
  texts.forEach((text, i) => {
    const apart = linesApart(text, mine, cells);
    if (apart < least || (apart === least && Math.abs(i - pointed) < Math.abs(best - pointed))) {
      best = i;
      least = apart;
    }
  });
  return best;
}

/**
 * How much of a shipped text a copy still is, in hundredths: the lines the two share, in order, against the fewer of their lines,
 * blank lines and the header's fences aside. So a copy cut down from a shipped text, and one with blocks of the user's own added
 * to it, are both wholly of it, and a file written from nothing is hardly of it at all.
 */
export function alikeness(shipped: string, mine: string, cells: number): number {
  const telling = (text: string): string[] => linesOf(plainText(text)).filter((line) => line.trim() !== "" && line.trim() !== "---");
  const [a, b] = [telling(shipped), telling(mine)];
  if (a.length === 0 || b.length === 0) return a.length === b.length ? 100 : 0;
  return Math.floor((100 * diffOf(a, b, cells).filter((line) => line.op === "same").length) / Math.min(a.length, b.length));
}

/** How a copy of the user's stands behind the shipped file of its name. */
export interface UpdateStanding {
  /** The shipped text the copy is made from: the nearest of those RPE has a record of. */
  base: string;
  /** When the update came that first changed the shipped file from that text. */
  since: number;
  /** When the latest update that changed the shipped file, or took it away, came. */
  at: number;
  /** How many updates changed the shipped file from that text on. */
  updates: number;
  /** The shipped file now; null where an update took it away. */
  theirs: string | null;
  /** The copy is that shipped text byte for byte: nothing in it is the user's. */
  untouched: boolean;
  /** Whether the copy is enough of that shipped text to have been made from it (the setting `files.updates.alike`): a merge is offered only then. */
  known: boolean;
  /** What the updates changed of the shipped file from that text to the file now, line by line (to nothing, where it is gone). */
  changes: DiffLine[];
  /** What merging those changes into the copy comes to; null where no merge is offered: the copy is not known to be made from a shipped text, or the shipped file is gone. */
  merged: Merged | null;
  /** An update brought the shipped file new under the name of his file, after he wrote it: there is no shipped text it was made from, nothing to merge, `base` is empty, and `changes` run from his file to the shipped one. */
  arrived: boolean;
}

export interface StandingAsk {
  /** The user's file. */
  mine: string;
  /** Every change updates made to the shipped file of its name, with its text before each, oldest first. */
  history: readonly DefaultUpdateText[];
  /** The shipped file now; null where there is none. */
  now: string | null;
  /** RPE's record of when he wrote his file through it, and the file's time of change on disk. */
  written: FileWritten | undefined;
  changed: number;
  /** The settings `files.diffCells` and `files.updates.alike`. */
  cells: number;
  alike: number;
  marks?: MergeMarks;
}

/**
 * How the user's file stands behind the shipped file of its name; null where no update changed that file, or his copy is nearest the
 * shipped file as it is now and holds every line the updates since he wrote it added.
 */
export function standingOf(ask: StandingAsk): UpdateStanding | null {
  const last = ask.history.at(-1);
  if (last === undefined) return null;
  // The latest update that brought the shipped file new: what came before it is no history of a file of his of that name.
  const brought = ask.history.findLastIndex((u) => u.before === null);
  if (brought >= 0) {
    const arrival = ask.history[brought];
    // Written after it came, his file was written with the shipped one there: it stands against the updates since alone.
    if (arrival === undefined || !updatesSince(ask.history, ask.written, ask.changed).includes(arrival)) return standingOf({ ...ask, history: ask.history.slice(brought + 1) });
    // Written before it came, against no shipped file: it is offered as such, to compare (its changes are from his file to the shipped
    // one), take the shipped file or keep, unless the two are one text.
    if (ask.now === null || plainText(ask.mine) === plainText(ask.now)) return null;
    return { base: "", since: arrival.at, at: last.at, updates: ask.history.length - brought, theirs: ask.now, untouched: false, known: false, changes: diffOf(linesOf(plainText(ask.mine)), linesOf(plainText(ask.now)), ask.cells), merged: null, arrived: true };
  }
  const texts = [...ask.history.map((u) => ({ text: u.before ?? "", until: u.at as number | null })), ...(ask.now === null ? [] : [{ text: ask.now, until: null }])];
  // The text the shipped file held when he last wrote his: after as many updates as came before that.
  const pointed = Math.min(ask.history.length - updatesSince(ask.history, ask.written, ask.changed).length, texts.length - 1);
  let at = nearestText(ask.mine, texts.map((t) => t.text), pointed, ask.cells);
  let made = texts[at];
  if (made === undefined) return null;
  if (made.until === null) {
    // Nearest the shipped file now, his copy may still lack lines an update since he wrote it added (his own changes brought it near):
    // then it waits, made from the text he wrote against.
    const wrote = texts[pointed];
    if (wrote === undefined || wrote.until === null || ask.now === null) return null;
    const his = new Set(linesOf(plainText(ask.mine)));
    const lacks = diffOf(linesOf(plainText(wrote.text)), linesOf(plainText(ask.now)), ask.cells).some((line) => line.op === "added" && line.text.trim() !== "" && !his.has(line.text));
    if (!lacks) return null;
    at = pointed;
    made = wrote;
  }
  const since = made.until;
  if (since === null) return null;
  // An update that changed the shipped file and one that changed it back leave nothing to bring in.
  if (ask.now !== null && plainText(made.text) === plainText(ask.now)) return null;
  const untouched = ask.mine === made.text;
  const known = untouched || alikeness(made.text, ask.mine, ask.cells) >= ask.alike;
  return {
    base: made.text,
    since,
    at: last.at,
    updates: ask.history.length - at,
    theirs: ask.now,
    untouched,
    known,
    changes: diffOf(linesOf(plainText(made.text)), ask.now === null ? [] : linesOf(plainText(ask.now)), ask.cells),
    merged: ask.now === null || !known ? null : merge(made.text, ask.mine, ask.now, { cells: ask.cells, ...(ask.marks === undefined ? {} : { marks: ask.marks }) }),
    arrived: false,
  };
}

/** What can be done with an update that waits for a file of the user's: merged into it, the shipped file taken in its place, the file kept as it is, a text he settled by hand written as it, or a moved file's copy carried to its new name with the update's changes merged in. */
export const UPDATE_HOWS = ["merge", "shipped", "keep", "text", "carry"] as const;
export type UpdateHow = (typeof UPDATE_HOWS)[number];

/** One of the user's own files that stands behind the shipped file of its name, as the Files page's list of updates gives it. */
export interface FileUpdate {
  /** A chat whose view names the file by `path`: none for a file of every chat. */
  chat: string | null;
  /** Every chat whose view holds the file: none for a file of every chat, one for a chat's own, each chat of the character for a character's. */
  chats: string[];
  path: string;
  level: "global" | "character" | "chat";
  /** The folders its level is, as the tree names them: the character's (or group's), and for a chat's own file the chat's. */
  character: string | null;
  folder: string | null;
  /** The shipped file of its name; null where an update took it away. */
  shipped: string | null;
  /** The hash of the user's file now: an apply's `expect`. */
  hash: string;
  at: number;
  since: number;
  updates: number;
  gone: boolean;
  arrived: boolean;
  untouched: boolean;
  base: boolean;
  added: number;
  removed: number;
  merge: { clean: boolean; conflicts: number; same: boolean } | null;
  settled: number | null;
  /**
   * Where the shippers' moves lists move the shipped file an update took away to a new name: the new place at his own level (`to`; where
   * his level has no place for it, `placed` is false and `to` is the shipped file), the shipped file there, whether a file of his own
   * stands there already, each entry of his own config at the file's level that names the old item and what carrying writes in its
   * place, the agents whose stacks his copy joins where it stands, and why carrying cannot be done now (his config's names cannot be
   * written as they stand; null where it can).
   */
  moved?: { to: string; shipped: string; taken: boolean; placed: boolean; configs: MovedName[]; readBy: string[]; blocked: string | null };
  /** Where the moves lists split the shipped file into others: the shipped files its parts went to. Said, never carried. */
  splitInto?: string[];
  lines?: DiffLine[];
  merged?: { text: string; conflicts: MergeConflict[] } | null;
}

/** An entry of the user's own config that names a moved file's old item: the level whose config holds it, the key, the entry as written, and what carrying writes in its place. */
export interface MovedName {
  level: LayerLevel;
  key: "stack.off" | "stack.pins";
  entry: string;
  to: string;
}

/** A setting of the user's that names a shipped file the moves lists moved: the key, the entry as written, what carrying writes in its place, and the shipped file it named and the one it moved to, by their paths in the view. */
export interface SettingName {
  key: "stack.off" | "stack.pins";
  entry: string;
  to: string;
  from: string;
  moved: string;
}

/**
 * One of the user's configs whose settings name shipped files the moves lists moved, as the list of updates gives it: where it is (as a
 * file of the list is), its hash (an apply's `expect`), and each such name. Until he carries them, those settings no longer reach the
 * files under their new names.
 */
export interface MovedSettings {
  chat: string | null;
  chats: string[];
  path: string;
  level: "global" | "character" | "chat";
  character: string | null;
  folder: string | null;
  hash: string;
  names: SettingName[];
}

/** A file of the user's whose update he settled since the last update, as the list of updates gives it: where it is, and when he settled it. */
export interface SettledFile {
  path: string;
  level: "global" | "character" | "chat";
  chat: string | null;
  chats: string[];
  character: string | null;
  folder: string | null;
  at: number;
}

/** What an apply did. `none`: a merge that left places to settle, so nothing was written and the merged text is answered. `carried`: a moved file's copy written at its new name, and taken away where it stood. */
export type UpdateDid = "merged" | "shipped" | "kept" | "written" | "carried" | "none";
