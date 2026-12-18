// What the Files page does with the user's files, as functions: the work of the page's routes (`routes-files.ts`,
// `routes-suggestions.ts`) held in one place, so that the Assistant's tools (`src/assistant/tools/yourfiles.ts`) call the very
// service a page's route calls and never a second implementation. Every function acts for the user, at a chat's view of the tree
// (`chat`; null: the shipped and global levels), and answers what its route answers; a refusal is the `RouteError` a route
// answers with. The routes validate what they are sent, call these, and put the answer in the form their declaration takes.

import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import type { LayerLevel } from "rp-harness/contracts";
import type { RuleView, RunAs } from "../shared/host-contracts";
import { RouteError } from "../app";
import { isMissing, readText } from "../app/disk";
import { valuesAt } from "../app/yaml";
import { agentNameOfItem, configText, inForceOf, isSharedAgentFolder, itemOf, kindAt, listingContext, nameList, namesInForce, neverWaits, OFF_KEY, PINS_KEY, pinPath, pinRecords, placeAt, type TreeFileEntry, userMayWrite, writtenItem, writtenKey } from "./catalog";
import { type DefaultStanding, defaultStanding, defaultUpdateTexts, type DiffLine, type FileWritten, lineDiff, recordSettled, settledOf, settledSinceLast, updatesSince } from "./defaults";
import { walk } from "./files";
import { CHATS_FOLDER, MOUNTS, SHIPPED_FOLDER } from "./layout";
import { listFolder, searchTree } from "./listing";
import type { Merged, MergeConflict, MergeMarks } from "./merge";
import { carryMerge, type Moves, placeOfShipped, readMoves } from "./moves";
import { carriedNamesText, OFF_LEVELS, type FoundFile } from "./own-files";
import { hashOf, readBytes, readLines } from "./ranged";
import { chatOf, LEVELS, levelOf, type RouteKit, viewPathOf } from "./route-kit";
import { treeSettingsOf } from "./settings";
import { rphStanding, withStanding } from "./standing";
import { listWholeFileSplits, type OwnLevel, previewWholeFileSplit, splitWholeFile, type WholeFileSplitPreview, type WholeFileSplitResult } from "./split";
import type { TreeFileDiff } from "./shapes";
import type { TreeSuggestion } from "./suggestions";
import { type FileUpdate, type MovedName, type MovedSettings, type SettledFile, standingOf, type UpdateDid, type UpdateHow, type UpdateStanding } from "./updates";
import { heldOf } from "./versions";
import { type ChatLocation, entriesOf, kindOf, levelBase, type Located, locate, treeLayers, viewPath } from "./view";

/** What a read of one file may name of the part to read. */
export interface ReadAsk {
  line?: number;
  lines?: number;
  offset?: number;
  length?: number;
}

/** A file found, read: a short file whole, a long one the lines or the bytes asked for, `files.readLines` lines when it asks for none. */
export async function readFound(loc: ChatLocation, at: FoundFile, ask: ReadAsk) {
  if (at.is !== "file") throw new RouteError(404, `The tree has no file ${at.path}.`);
  const file = { path: at.path, level: at.level, kind: at.kind, editable: userMayWrite(at.level, at.rest, at.kind) };
  if (ask.offset !== undefined) {
    if (ask.length === undefined) throw new RouteError(400, "A read by bytes names `offset` and `length`.");
    const part = await readBytes(at.disk, ask.offset, ask.length);
    return { ...file, bytes: part.bytes, hash: part.hash, text: part.text, lines: part.lines, from: part.offset, to: part.offset + part.length, more: part.offset + part.length < part.bytes };
  }
  const part = await readLines(at.disk, ask.line ?? 1, ask.lines ?? (await treeSettingsOf(loc)).readLines);
  return { ...file, bytes: part.bytes, hash: part.hash, text: part.text, lines: part.lines, from: part.from, to: part.to, more: part.to < part.lines };
}

/**
 * What an agent is handed whole at the start of each run, in the order RPH hands it: what its definition lists in `given:`, then each file
 * pinned for it, the farthest level's first. A pin shows the file as the view holds it now, or says there is none.
 */
async function handedOf(loc: ChatLocation, agent: string, given: readonly string[]) {
  const pins = (await namesInForce(loc)).pins.filter((p) => p.agent === agent);
  const pinned = await Promise.all(
    pins.map(async (p) => {
      const found = await locate(loc, p.file);
      const text = found.ok && found.at.is === "file" && found.at.disk !== null ? await readText(found.at.disk) : null;
      if (!found.ok || text === null) return { from: "pin" as const, ref: p.file, pinnedAt: p.level, problem: "No file of this name is in the files now, so nothing is handed for it (a file of this name in a turn's own folder is found when the turn runs)." };
      return { from: "pin" as const, ref: p.file, pinnedAt: p.level, path: found.at.path, level: found.at.level, text };
    }),
  );
  return [...given.map((ref) => ({ from: "definition" as const, ref })), ...pinned];
}

/**
 * A kept file's name (its place below the tree's folder, `writtenKey`) as the chat's view names it: its path at the level it stands at,
 * and whether the file is gone. Null for a file of another chat, or of a level this view does not have.
 */
async function viewNameOf(loc: ChatLocation, key: string): Promise<{ path: string; level: "global" | "character" | "chat"; gone: boolean } | null> {
  const names = key.split("/");
  for (const level of ["chat", "character", "global"] as const) {
    const base = levelBase(loc, level);
    if (base === null || names.length <= base.length || !base.every((name, i) => names[i] === name)) continue;
    // The global level's own files are those that stand in neither the chats' folders nor the shipped level's.
    if (level === "global" && (names[0] === CHATS_FOLDER || names[0] === SHIPPED_FOLDER)) continue;
    const found = await locate(loc, viewPath(level, names.slice(base.length)));
    if (found.ok && found.at.disk === join(loc.files, ...names)) return { path: found.at.path, level, gone: found.at.is !== "file" };
  }
  return null;
}

/** The levels a suggestion's file may be taken in place of at: the user's own, never the shipped one. */
const OWN_LEVELS: readonly LayerLevel[] = ["global", "character", "chat"];

/** The words after the marks of a place to settle, as the Files page's editor shows them; the Assistant's tool gives its own, from its lines. */
const PAGE_MARKS: MergeMarks = { mine: "yours", theirs: "the update" };

/** What RPE keeps of the shipped files and of the user's own beside them: every update's change, when he wrote each of his files, and up to which update he settled each; and what the shippers' moves lists say. */
interface Kept {
  standing: DefaultStanding;
  settled: ReadonlyMap<string, FileWritten>;
  moves: Moves;
  /** The moves in force: each shipped file the lists move that the shipped level no longer holds. */
  renamed: readonly Renamed[];
}

/** What an apply answers: the file acted on, what was done, and how it stands after; for a moved file or a config's settings carried, where the file in force now is and how many names were carried. */
interface Applied {
  path: string;
  level: FileUpdate["level"];
  chat: string | null;
  did: UpdateDid;
  hash: string | null;
  gone: boolean;
  version: number | null;
  file: TreeFileEntry | null;
  merged: { text: string; conflicts: MergeConflict[] } | null;
  to?: string;
  names?: number;
  /** For a moved file carried or taken away: the config whose names were carried, where they were. */
  config?: string;
}

/** The pins of a config to carry, as `carryNames` takes them: each entry as written, to the file at the new place. */
function carriedPins(names: readonly MovedName[]): Map<string, string> {
  return new Map(names.flatMap((n) => (n.key === "stack.pins" ? [[n.entry, n.to] as const] : [])));
}

/**
 * A carry that stopped after it wrote something: the real cause, and by path what was written (the file at the new name, his config's
 * names) and what was not (the names, his copy still standing where it was), and how to finish it or bring the written part back. His
 * copy is still listed, so the carry stays offered. Its status is the cause's, else 500.
 */
function stoppedPartway(old: string, c: Carry, written: readonly { path: string; what: "file" | "names" }[], error: unknown): RouteError {
  const cause = error instanceof Error ? error.message : String(error);
  const file = written.find((w) => w.what === "file");
  const names = written.find((w) => w.what === "names");
  const left = [...(c.config !== null && names === undefined ? [{ path: c.config, what: "names" }] : []), { path: old, what: "copy" }];
  const wrote = [...(file === undefined ? [] : [`${file.path}, the file at the new name`]), ...(names === undefined ? [] : [`the names in ${names.path}`])].join(" and ");
  const notDone = [...(c.config !== null && names === undefined ? [`the names in ${c.config} were not carried`] : []), `${old} was not taken away and stands as it is`].join("; ");
  const finish = [`take ${old} away`, ...(c.config !== null && names === undefined ? [`carry the names in ${c.config}`] : [])].join(" and ");
  const back = [...(file === undefined ? [] : [`take ${file.path} away`]), ...(names === undefined ? [] : [`put ${names.path} back from its earlier version`])].join(" and ");
  return new RouteError(
    error instanceof RouteError ? error.status : 500,
    `Carrying ${old} stopped partway: ${cause} Written: ${wrote}. Not done: ${notDone}. Nothing of yours is lost. To finish, ${finish}; to undo it, ${back}.`,
    { partway: { written: written.map((w) => ({ path: w.path, what: w.what })), left } },
  );
}

/** A move in force: the shipped file that moved and the one it moved to (below the shipped level), and the names RPH loads each by. */
interface Renamed {
  path: string;
  to: string;
  from: string;
  item: string;
}

/** Where a file of the user's is: the view it was found in, a chat that view is of (none for a file of every chat), and every chat whose view holds it. */
interface Where {
  loc: ChatLocation;
  chat: string | null;
  chats: string[];
}

/** What carrying a copy of a moved shipped file to its new name comes to, at the copy's own level. */
interface Carry {
  /** The new place at his level, by its path in the view, and its names below the level; where the level has no place for it, the shipped file's path and null. */
  to: string;
  rest: string[] | null;
  /** The shipped file at the new name, by its path in the view, and its text. */
  shipped: string;
  next: string;
  /** A file or folder of his stands at the new place already. */
  taken: boolean;
  /** The name RPH loads the copy by, and the one it loads the new place by (null where the level has no place for it). */
  item: { from: string; to: string | null };
  /** Each entry of his own config at the copy's level that names the old item, and what carrying writes in its place. */
  configs: MovedName[];
  /** That config, by its path in the view, where it names the old item; null otherwise. */
  config: string | null;
  /** Why carrying cannot be done now, in RPE's words: his config's names of the old item cannot be written as they stand. Null where it can. */
  blocked: string | null;
  /** The agents whose stacks the copy joins where it stands. */
  readBy: string[];
  changes: DiffLine[];
  merged: Merged | null;
}

/** One of the user's files that stands behind the shipped file of its name, as the service holds it: where it is, and how it stands. */
interface Behind extends Where {
  at: FoundFile;
  level: FileUpdate["level"];
  /** Its place below the tree's folder, as `tree_written` and `tree_settled` name it. */
  key: string;
  /** The shipped file of its name by its path in the view, there or not. */
  shipped: string;
  /** The hash of his file as it was read. */
  hash: string;
  standing: UpdateStanding;
  /** When he settled it, where no update changed the shipped file since. */
  settled: number | null;
  /** Where the moves lists move the shipped file an update took away: carrying the copy to the new name. */
  carry?: Carry;
  /** Where the moves lists split the shipped file: the shipped files its parts went to, by their paths in the view. */
  splitInto?: string[];
}

/**
 * The files of one of the user's levels that may stand in place of a shipped file: those at the level's top, and those in its folders of
 * guidance. Nothing else of the level is read: never a chat's notes, its workspace or its sessions' folders.
 */
async function* ownGuidance(loc: ChatLocation, level: LayerLevel): AsyncGenerator<FoundFile> {
  const base = levelBase(loc, level);
  const layer = treeLayers().find((l) => l.level === level);
  if (base === null || layer === undefined) return;
  const top = join(loc.files, ...base);
  const file = (rest: string[], disk: string): FoundFile => ({ path: viewPath(level, rest), level, rest, disk, kind: kindOf(level, rest), is: "file" });
  for (const e of await entriesOf(loc, level, [], top)) {
    if (!e.folder) yield file([e.name], join(top, e.name));
    else if (kindAt(layer, e.name) !== undefined) for await (const f of walk(loc, level, [e.name], join(top, e.name), Number.POSITIVE_INFINITY)) if (!f.folder) yield file(f.rest, f.disk);
  }
}

/** What a view's files are judged by: the names its configs have read at every level, and the settings of a difference and of a merge. */
interface Judged {
  layered: ReadonlySet<string>;
  cells: number;
  alike: number;
}

/** Reads what a view's files are judged by, once, and only when a file of the view needs it. */
function judging(loc: ChatLocation): () => Promise<Judged> {
  let read: Promise<Judged> | null = null;
  return () => (read ??= Promise.all([namesInForce(loc), treeSettingsOf(loc)]).then(([names, s]) => ({ layered: names.layered, cells: s.diffCells, alike: s.updateAlike })));
}

/** One item acted on or left behind by "Bring all up to date". */
export interface ApplyAllItem {
  kind: "update" | "settings" | "split";
  path: string;
  level: OwnLevel;
  chat: string | null;
  did?: string;
  reason?: string;
}

/** Result of "Bring all up to date" (either previewed or applied). */
export interface ApplyAllResult {
  preview: boolean;
  applied: ApplyAllItem[];
  remaining: ApplyAllItem[];
}

export function yourFiles(kit: RouteKit) {
  const { deps, own, versions } = kit;

  /** A file as the listing shows it: with RPH's standing of it (held out, what it found wrong, whose stacks it joins), which an entry of the file alone does not have. */
  const shown = async (user: string, chat: string | null, loc: ChatLocation, path: string): Promise<TreeFileEntry | null> => {
    const entry = await kit.entryOf(user, loc, path);
    return entry === null || (entry.item === null && entry.hooks === undefined) ? entry : withStanding(entry, await rphStanding(deps.guidance(user, chat)));
  };

  /** The text of the shipped file of the name a path has at its level, where there is one. */
  const shippedText = async (loc: ChatLocation, at: { level: LayerLevel; rest: readonly string[] }): Promise<string | null> => {
    const place = placeAt(at.level, at.rest, "shipped");
    if (place === null) return null;
    const lookup = await locate(loc, viewPath("shipped", place));
    return lookup.ok && lookup.at.is === "file" && lookup.at.disk !== null ? await readText(lookup.at.disk) : null;
  };

  /**
   * Where accepting a suggestion may write: the levels that have a place for its file (a chat's own and its character's too for a
   * chat not placed yet, which taking it places), and the one it writes at when none is named: the file's own level, or for a shipped
   * file the chat's, which the suggestion came from.
   */
  const placesOf = async (loc: ChatLocation, s: TreeSuggestion): Promise<{ level?: LayerLevel; levels: LayerLevel[] }> => {
    const lookup = await locate(loc, s.path);
    if (!lookup.ok) return { levels: [] };
    const at = lookup.at;
    const levels = OWN_LEVELS.filter((l) => {
      const place = s.chat === null && levelBase(loc, l) === null ? null : placeAt(at.level, at.rest, l);
      return place !== null && userMayWrite(l, place, kindOf(l, place));
    });
    const level = at.level === "shipped" ? (levels.includes("chat") ? "chat" : levels[0]) : at.level;
    return level === undefined ? { levels } : { level, levels };
  };

  /** A suggestion of the user's, as the page shows it: with the difference from its file as it is now to the text proposed, and where accepting it writes. */
  const shownSuggestion = async (user: string, s: TreeSuggestion) => {
    const loc = await own.locationOf(user, s.chat);
    const lookup = await locate(loc, s.path);
    const now = lookup.ok && lookup.at.is === "file" && lookup.at.disk !== null ? await readText(lookup.at.disk) : null;
    const where = await placesOf(loc, s);
    return { ...s, lines: lineDiff(now ?? "", s.text, (await treeSettingsOf(loc)).diffCells), levels: where.levels, ...(where.level === undefined ? {} : { level: where.level }) };
  };

  /** An open suggestion of the user's; a 404 for none, a 409 for one decided already. */
  const openSuggestion = async (user: string, id: string): Promise<TreeSuggestion> => {
    const s = /^\d+$/.test(id) ? await deps.suggestions.one(user, Number(id)) : null;
    if (s === null) throw new RouteError(404, `There is no suggestion ${id}.`);
    if (s.state !== "open") throw new RouteError(409, `Suggestion ${id} was ${s.state} already.`);
    return s;
  };

  /** The earlier versions kept of one of the user's own files, the newest first; with `at`, that version whole. A deleted file is asked for by the name it had. */
  const versionsOf = async (user: string, ask: { chat: string | null; path: string; at?: number }) => {
    const loc = await own.locationOf(user, ask.chat);
    const at = await own.located(loc, viewPathOf(ask.path));
    const key = at.disk === null ? null : writtenKey(deps.files, at.disk);
    const kept = key === null ? [] : await versions.list(user, key);
    const version = ask.at === undefined || key === null ? null : await versions.read(user, key, ask.at);
    if (ask.at !== undefined && version === null) throw new RouteError(404, `${at.path} has no version kept at ${ask.at}.`);
    return { path: at.path, gone: at.is !== "file", versions: kept, version };
  };

  /**
   * Each entry of a config's text (`text`, the config of `level`, by its path in the view `where`) that names the old item of one of
   * `moves` (`stack.off`) or a file of it (`stack.pins`), with the move, and what carrying writes in its place: the new item, or the pin's
   * file at the new place, at the level the pin's path names. A config that does not read names nothing here; RPH reports it.
   */
  const namesIn = (text: string, where: string, level: LayerLevel, moves: readonly Renamed[]): (MovedName & { move: Renamed })[] => {
    const layers = treeLayers();
    let offs: unknown[];
    let pins: unknown[];
    try {
      offs = valuesAt(text, OFF_KEY.split("."), where);
      pins = valuesAt(text, PINS_KEY.split("."), where);
    } catch {
      return [];
    }
    const names: (MovedName & { move: Renamed })[] = [];
    for (const entry of offs.flatMap((v) => nameList(v) ?? [])) {
      const move = moves.find((m) => m.from === writtenItem(entry, layers));
      if (move !== undefined) names.push({ level, key: "stack.off", entry, to: move.item, move });
    }
    for (const pin of pins.flatMap((v) => pinRecords(v) ?? [])) {
      const move = moves.find((m) => m.from === writtenItem(pin.file, layers));
      if (move === undefined) continue;
      // A pin names its file by its path in a chat's view: at a level its mount names, or at the chat's own.
      const pinned = layers.find((l) => l.mount !== "" && pinPath(pin.file).startsWith(l.mount))?.level ?? "chat";
      // A pin of the shipped file itself names the shipped file at the new name, as the moves list writes it.
      const rest = pinned === "shipped" ? move.to.split("/") : placeOfShipped(move.to, pinned);
      if (rest !== null) names.push({ level, key: "stack.pins", entry: pin.file, to: viewPath(pinned, rest), move });
    }
    return names;
  };

  /** The config of `level` in a view, found, with its text; null where the level has none or no file stands there. */
  const configOf = async (loc: ChatLocation, level: LayerLevel): Promise<{ at: Located; disk: string; text: string; hash: string } | null> => {
    const config = treeLayers().find((l) => l.level === level)?.config;
    const found = config === undefined ? null : await locate(loc, viewPath(level, [config]));
    if (found === null || !found.ok || found.at.is !== "file" || found.at.disk === null) return null;
    const data = await readFile(found.at.disk).catch((error: unknown) => {
      if (isMissing(error)) return null;
      throw error;
    });
    if (data === null) return null;
    const held = heldOf(data);
    return { at: found.at, disk: found.at.disk, text: held.text, hash: held.hash };
  };

  /**
   * A config of the user's at `level` whose settings name shipped files that moved, as the list of updates gives it; null where it names
   * none. Read, never written.
   */
  const settingsAt = async (where: Where, level: LayerLevel, kept: Kept): Promise<MovedSettings | null> => {
    if (kept.renamed.length === 0 || level === "shipped") return null;
    const config = await configOf(where.loc, level);
    if (config === null) return null;
    const names = namesIn(config.text, config.at.path, level, kept.renamed);
    if (names.length === 0) return null;
    return {
      chat: level === "global" ? null : where.chat,
      chats: where.chats,
      path: config.at.path,
      level,
      character: level === "global" ? null : where.loc.character,
      folder: level === "chat" ? where.loc.chat : null,
      hash: config.hash,
      names: names.map((n) => ({ key: n.key, entry: n.entry, to: n.to, from: viewPath("shipped", n.move.path.split("/")), moved: viewPath("shipped", n.move.to.split("/")) })),
    };
  };

  /**
   * What carrying the user's copy `at` of a shipped file that moved to `to` (below the shipped level) comes to at the copy's own level: the
   * new place there and whether a file of his stands at it, the shipped file at the new name, the names of his config at that level to
   * carry, and the three-way merge of the shipped text the copy was made from, the copy, and the shipped file at the new name. With
   * `readers`, the agents whose stacks the copy joins where it stands, as RPH says. Nothing is written.
   */
  const carryOf = async (user: string, where: Where, at: FoundFile, item: string, to: string, standing: UpdateStanding, mine: string, cells: number, marks: MergeMarks, readers: boolean): Promise<Carry> => {
    const shipped = viewPath("shipped", to.split("/"));
    const theirs = await locate(where.loc, shipped);
    const next = (theirs.ok && theirs.at.is === "file" && theirs.at.disk !== null ? await readText(theirs.at.disk) : null) ?? "";
    const rest = placeOfShipped(to, at.level);
    const layer = treeLayers().find((l) => l.level === at.level);
    const target = rest === null || layer === undefined ? null : itemOf(layer, rest, kindOf(at.level, rest));
    const place = rest === null || target === null ? null : await locate(where.loc, viewPath(at.level, rest));
    const placed = place !== null && place.ok && target !== null;
    const readBy = readers ? ((await shown(user, where.chat, where.loc, at.path))?.joins ?? []) : [];
    return {
      to: placed && rest !== null ? viewPath(at.level, rest) : shipped,
      rest: placed ? rest : null,
      shipped,
      next,
      taken: placed && place !== null && place.ok && place.at.is !== "none",
      item: { from: item, to: placed ? target : null },
      ...(await (async () => {
        const config = placed && target !== null ? await configOf(where.loc, at.level) : null;
        const configs = config === null || target === null ? [] : namesIn(config.text, config.at.path, at.level, [{ path: "", to, from: item, item: target }]).map(({ move: _, ...name }) => name);
        if (config === null || target === null || configs.length === 0) return { configs, config: null, blocked: null };
        // Whether the names can be written as the config stands, asked before any press: a carry writes nothing it cannot finish for this cause.
        try {
          carriedNamesText(config.text, config.at.path, new Map([[item, target]]), carriedPins(configs));
          return { configs, config: config.at.path, blocked: null };
        } catch (error) {
          if (!(error instanceof RouteError)) throw error;
          return { configs, config: config.at.path, blocked: error.message };
        }
      })()),
      readBy,
      ...carryMerge({ base: standing.base, known: standing.known, mine, next, cells, marks }),
    };
  };

  /**
   * How one of the user's files stands behind the shipped file of its name; null where it does not: it is no file RPH loads by a name, its
   * name is read at every level (so the shipped file is read beside it), no update changed the shipped file, or it is nearest the shipped
   * file as it is now. Where the moves lists move a shipped file an update took away, what carrying the copy to the new name comes to; where
   * they split it, where its parts went. His file is read, and never written.
   */
  const behindOf = async (user: string, where: Where, at: FoundFile, kept: Kept, judged: () => Promise<Judged>, marks: MergeMarks, readers: boolean): Promise<Behind | null> => {
    const layer = treeLayers().find((l) => l.level === at.level);
    const item = layer === undefined || at.level === "shipped" || !userMayWrite(at.level, at.rest, at.kind) ? null : itemOf(layer, at.rest, at.kind);
    if (layer !== undefined && neverWaits(layer, at.rest)) return null;
    const place = item === null ? null : placeAt(at.level, at.rest, "shipped");
    if (item === null || place === null || at.level === "shipped") return null;
    const shipped = viewPath("shipped", place);
    const last = kept.standing.updates.get(shipped)?.at(-1);
    if (last === undefined) return null;
    const { layered, cells, alike } = await judged();
    if (!item.includes("/") && layered.has(item)) return null;
    const mine = await Promise.all([readFile(at.disk), stat(at.disk)]).catch((error: unknown) => {
      if (isMissing(error)) return null;
      throw error;
    });
    if (mine === null) return null;
    const held = heldOf(mine[0]);
    const theirs = await locate(where.loc, shipped);
    const now = theirs.ok && theirs.at.is === "file" && theirs.at.disk !== null ? await readText(theirs.at.disk) : null;
    const key = writtenKey(deps.files, at.disk);
    const standing = standingOf({ mine: held.text, history: await defaultUpdateTexts(deps.db, user, shipped), now, written: kept.standing.written.get(key), changed: mine[1].mtimeMs, cells, alike, marks });
    if (standing === null) return null;
    const settled = kept.settled.get(key);
    const below = place.join("/");
    const movedTo = standing.theirs === null ? kept.moves.moved.get(below) : undefined;
    const split = kept.moves.split.get(below);
    return {
      ...where,
      at,
      level: at.level,
      key,
      shipped,
      hash: held.hash,
      standing,
      settled: settled !== undefined && settled.seen >= last.seq ? settled.at : null,
      ...(movedTo === undefined ? {} : { carry: await carryOf(user, where, at, item, movedTo, standing, held.text, cells, marks, readers) }),
      ...(split === undefined ? {} : { splitInto: split.map((path) => viewPath("shipped", path.split("/"))) }),
    };
  };

  /** What RPE keeps of the shipped files and of the user's files beside them, and what the moves lists say, read once for a list or an apply. */
  const keptOf = async (user: string): Promise<Kept> => {
    const moves = await readMoves(deps.files);
    const layers = treeLayers();
    // A move is in force once the shipped level no longer holds the file it moves.
    const renamed = await Promise.all(
      [...moves.moved].map(async ([path, to]) => ((await stat(join(deps.files, SHIPPED_FOLDER, ...path.split("/"))).then((s) => s.isFile(), () => false)) ? [] : [{ path, to, from: writtenItem(path, layers), item: writtenItem(to, layers) }])),
    );
    return { standing: await defaultStanding(deps.db, user), settled: await settledOf(deps.db, user), moves, renamed: renamed.flat() };
  };

  /**
   * Every file of the user's that stands behind the shipped file of its name: at his own level, and at the levels of `chat` and its
   * character, or of every chat of his (one not deleted) where none is named. A level is read for its top and its folders of guidance
   * alone (`ownGuidance`), so a chat costs a handful of folder reads however many turns it holds, and a file is read only where an update
   * changed the shipped file of its name.
   */
  const behindAll = async (user: string, chat: string | null, marks: MergeMarks, kept: Kept): Promise<{ behind: Behind[]; settings: MovedSettings[] }> => {
    const out: Behind[] = [];
    const settings: MovedSettings[] = [];
    if (kept.standing.updates.size === 0) return { behind: out, settings };
    const scan = async (where: Where, level: LayerLevel, judged: () => Promise<Judged>): Promise<void> => {
      for await (const at of ownGuidance(where.loc, level)) {
        const behind = await behindOf(user, where, at, kept, judged, marks, true);
        if (behind !== null) out.push(behind);
      }
      const named = await settingsAt(where, level, kept);
      if (named !== null) settings.push(named);
    };
    const shared: ChatLocation = { files: deps.files, character: null, chat: null };
    await scan({ loc: shared, chat: null, chats: [] }, "global", judging(shared));
    const placed = (await deps.chats.placed(user)).filter((c) => c.deleted === null);
    const characters = new Set<string>();
    for (const c of chat === null ? placed : placed.filter((p) => p.chat === chat)) {
      const loc: ChatLocation = { files: deps.files, character: c.character, chat: c.folder };
      if (!characters.has(c.character)) {
        characters.add(c.character);
        await scan({ loc, chat: c.chat, chats: placed.filter((p) => p.character === c.character).map((p) => p.chat) }, "character", judging({ ...loc, chat: null }));
      }
      await scan({ loc, chat: c.chat, chats: [c.chat] }, "chat", judging(loc));
    }
    return { behind: out, settings };
  };

  /** The user's own file an ask names, and how it stands behind the shipped file of its name (null where it does not): the file at `path`, or with `level` his file of that name at that level. */
  const behindAt = async (user: string, ask: { chat: string | null; path: string; level?: LayerLevel }, marks: MergeMarks, readers: boolean) => {
    const loc = await own.locationOf(user, ask.chat);
    const named = await own.found(loc, viewPathOf(ask.path));
    const level = ask.level === undefined ? named.level : levelOf(ask.level, OWN_LEVELS, ask.chat);
    const place = placeAt(named.level, named.rest, level);
    const at = place === null ? null : await own.found(loc, viewPath(level, place));
    if (at === null || at.is !== "file" || !userMayWrite(at.level, at.rest, at.kind)) throw new RouteError(404, `You have no file of your own of the name of ${named.path} at the ${level} level.`);
    const chats = at.level === "chat" && ask.chat !== null ? [ask.chat] : at.level === "character" ? (await deps.chats.placed(user)).filter((c) => c.deleted === null && c.character === loc.character).map((c) => c.chat) : [];
    const where: Where = { loc, chat: at.level === "global" ? null : ask.chat, chats };
    const kept = await keptOf(user);
    // A level's config is no file of a shipped name: what may wait for it is its settings that name moved files.
    const config = at.rest.length === 1 && treeLayers().find((l) => l.level === at.level)?.config === at.rest[0];
    return { loc, at, behind: config ? null : await behindOf(user, where, at, kept, judging(loc), marks, readers), settings: config ? await settingsAt(where, at.level, kept) : null };
  };

  /** A file that stands behind, as the list of updates gives it; with `detail`, what the updates changed line by line and the merged text too. A moved file's are what carrying it to the new name comes to. */
  const updateOf = (b: Behind, detail: boolean): FileUpdate => {
    const { carry } = b;
    const changes = carry?.changes ?? b.standing.changes;
    const merged = carry === undefined ? b.standing.merged : carry.merged;
    const theirs = carry?.next ?? b.standing.theirs;
    return {
      chat: b.chat,
      chats: b.chats,
      path: b.at.path,
      level: b.level,
      character: b.level === "global" ? null : b.loc.character,
      folder: b.level === "chat" ? b.loc.chat : null,
      shipped: b.standing.theirs === null ? null : b.shipped,
      hash: b.hash,
      at: b.standing.at,
      since: b.standing.since,
      updates: b.standing.updates,
      gone: b.standing.theirs === null,
      arrived: b.standing.arrived,
      untouched: b.standing.untouched,
      base: b.standing.known,
      added: changes.filter((line) => line.op === "added").length,
      removed: changes.filter((line) => line.op === "removed").length,
      merge: merged === null ? null : { clean: merged.clean, conflicts: merged.conflicts.length, same: merged.text === theirs },
      settled: b.settled,
      ...(carry === undefined ? {} : { moved: { to: carry.to, shipped: carry.shipped, taken: carry.taken, placed: carry.rest !== null, configs: carry.configs, readBy: carry.readBy, blocked: carry.blocked } }),
      ...(b.splitInto === undefined ? {} : { splitInto: b.splitInto }),
      ...(detail ? { lines: changes, merged: merged === null ? null : { text: merged.text, conflicts: merged.conflicts } } : {}),
    };
  };

  /**
   * What he settled since the last update, as `tree_settled` keeps it (an update taken into his file, kept as it is, or written as he
   * settled it), at his own level and at the levels of `chat` and its character, or of every chat of his where none is named: each file
   * by its path in the view that holds it, and when. A file that is gone since is left out: its row stays, and says nothing to him.
   */
  const settledSince = async (user: string, chat: string | null): Promise<SettledFile[]> => {
    const rows = await settledSinceLast(deps.db, user);
    if (rows.length === 0) return [];
    const placed = (await deps.chats.placed(user)).filter((c) => c.deleted === null);
    const views: Where[] = [{ loc: { files: deps.files, character: null, chat: null }, chat: null, chats: [] }, ...(chat === null ? placed : placed.filter((c) => c.chat === chat)).map((c) => ({ loc: { files: deps.files, character: c.character, chat: c.folder }, chat: c.chat, chats: [c.chat] }))];
    const out: SettledFile[] = [];
    for (const row of rows) {
      for (const view of views) {
        const named = await viewNameOf(view.loc, row.file);
        if (named === null) continue;
        if (!named.gone) {
          const chats = named.level === "global" ? [] : named.level === "chat" ? view.chats : placed.filter((c) => c.character === view.loc.character).map((c) => c.chat);
          out.push({ path: named.path, level: named.level, chat: named.level === "global" ? null : view.chat, chats, character: named.level === "global" ? null : view.loc.character, folder: named.level === "chat" ? view.loc.chat : null, at: row.at });
        }
        break;
      }
    }
    return out;
  };

  /**
   * Carries the settings of one of the user's configs that name moved shipped files to the new names, on his word alone: one write of the
   * config (`carryNames`), its old text kept as an earlier version first, and only if it is still as the list read it (`expect`, else its
   * hash as read now). Answers as an apply does, `carried`, with how many names were carried.
   */
  const carrySettings = async (user: string, loc: ChatLocation, at: FoundFile, settings: MovedSettings, chat: string | null, expect?: string): Promise<Applied> => {
    const layers = treeLayers();
    const off = new Map(settings.names.flatMap((n) => (n.key === "stack.off" ? [[writtenItem(n.entry, layers), n.to] as const] : [])));
    const pins = carriedPins(settings.names.map((n) => ({ ...n, level: settings.level })));
    const written = await own.carryNames(user, loc, settings.level, off, pins, expect ?? settings.hash);
    if (written !== null) await kit.written(user, chat, written, settings.level);
    const now = await configOf(loc, settings.level);
    return {
      path: at.path,
      level: settings.level,
      chat: settings.chat,
      did: "carried",
      hash: now?.hash ?? null,
      gone: false,
      version: (await versions.list(user, writtenKey(deps.files, at.disk))).find((v) => v.hash === settings.hash)?.at ?? null,
      file: await shown(user, chat, loc, at.path),
      merged: null,
      names: settings.names.length,
    };
  };

  return {
    shown,
    versionsOf,

    /** What an earlier version of a file changed into the file as it is now, line by line (the file as it is now is nothing for a file that is gone). */
    async compareVersion(user: string, ask: { chat: string | null; path: string; at: number }) {
      const kept = (await versionsOf(user, ask)).version;
      if (kept === null) throw new RouteError(404, `${ask.path} has no version kept at ${ask.at}.`);
      const loc = await own.locationOf(user, ask.chat);
      const at = await own.found(loc, viewPathOf(ask.path));
      const now = at.is === "file" ? ((await readText(at.disk)) ?? "") : "";
      return { path: at.path, at: kept.at, gone: at.is !== "file", lines: lineDiff(kept.text, now, (await treeSettingsOf(loc)).diffCells) };
    },

    /** The exact stack an agent gets in a chat (for an optional scenario `run`), part by part, then what it is handed whole at the start of each run. */
    async stack(user: string, ask: { chat: string | null; agent: string; run?: RunAs }) {
      const [parts, definitions] = await Promise.all([deps.stack(user, ask.chat, ask.agent, ask.run), deps.guidance(user, ask.chat).definitions()]);
      const def = definitions.find((d) => d.name === ask.agent);
      const given = ask.run?.purpose !== undefined && def?.purposes?.[ask.run.purpose] !== undefined ? def.purposes[ask.run.purpose]! : (def?.given ?? []);
      return { agent: ask.agent, parts, handed: await handedOf(await own.locationOf(user, ask.chat), ask.agent, given) };
    },

    /** A prompt part or a tool's description rendered as RPH renders it for a chat, as saved or as drafted; nothing is written. */
    async preview(user: string, ask: { chat: string | null; path: string; text?: string }) {
      const found = await locate(await own.locationOf(user, ask.chat), viewPathOf(ask.path));
      // A part is a `.md` file right in a level's folder of prompt parts or of tools' descriptions; its name is the file's.
      const layer = found.ok ? treeLayers().find((l) => l.level === found.at.level) : undefined;
      const [folder, file] = found.ok && found.at.rest.length === 2 ? found.at.rest : [];
      const kind = layer === undefined || folder === undefined ? undefined : kindAt(layer, folder);
      if ((kind !== "prompts" && kind !== "tools") || file === undefined || !file.endsWith(".md")) throw new RouteError(400, `${ask.path} is not a prompt part or a tool's description: one is \`.prompts/<name>.md\` or \`.tools/<name>.md\` of a level.`);
      const name = file.slice(0, -".md".length);
      const partKind = kind === "prompts" ? ("prompt" as const) : ("tool" as const);
      const { part, values } = await deps.preview(user, ask.chat, partKind, name, ask.text);
      return { kind: partKind, name, values, ...part };
    },

    /** One folder of the chat's view a page at a time (the chat's own top when none is named), or a search by name and by text across every level. */
    async list(user: string, ask: { chat: string | null; folder?: string; search?: string; limit?: number; after?: string }) {
      // A chat RPE has not played yet is placed as its first turn places it; where RPE cannot (Lumiverse is out of reach), its view is the shipped and global levels' alone.
      const loc = await own.locationFor(user, ask.chat).catch(async () => await own.locationOf(user, ask.chat));
      const settings = await treeSettingsOf(loc);
      const page = { limit: Math.min(ask.limit ?? settings.listPage, settings.listMost), after: ask.after };
      const ctx = await listingContext(loc, await defaultStanding(deps.db, user));
      const wanted = ask.search?.trim() ?? "";
      const listed = wanted === "" ? await listFolder(ctx, ask.folder ?? "", page) : await searchTree(ctx, wanted, page, { grepBytes: settings.grepBytes, grepMs: settings.grepMs });
      // RPH's own standing of the guidance files on the page: what it holds out and why, what it found wrong, whose stacks they join.
      if (!listed.items.some((i) => i.entry !== null && (i.entry.item !== null || i.entry.hooks !== undefined))) return listed;
      const standing = await rphStanding(deps.guidance(user, ask.chat));
      return { ...listed, items: listed.items.map((i) => (i.entry === null ? i : { ...i, entry: withStanding(i.entry, standing) })) };
    },

    /** A file's difference from the shipped file of its name, and what the updates that changed the shipped file since it was written changed of it, together and one by one. */
    async diff(user: string, ask: { chat: string | null; path: string }): Promise<TreeFileDiff> {
      const loc = await own.locationOf(user, ask.chat);
      const at = await own.found(loc, viewPathOf(ask.path));
      const entry = await kit.entryOf(user, loc, at.path);
      const text = entry === null ? null : await readText(at.disk);
      if (entry === null || text === null) throw new RouteError(404, `The tree has no file ${at.path}.`);
      const shipped = entry.shipped === null ? null : await readText((await own.found(loc, entry.shipped)).disk);
      const { diffCells } = await treeSettingsOf(loc);
      const diff: TreeFileDiff = { path: entry.path, shipped: entry.shipped, lines: shipped === null ? [] : lineDiff(shipped, text, diffCells), update: null, updates: [] };
      if (entry.shipped === null || shipped === null) return diff;
      // Every change updates made to the default since the user wrote this file: each one's text before it is the text after the one before.
      const standing = await defaultStanding(deps.db, user);
      const since = new Set(updatesSince(standing.updates.get(entry.shipped) ?? [], standing.written.get(writtenKey(deps.files, at.disk)), (await stat(at.disk)).mtimeMs).map((u) => u.seq));
      const texts = await defaultUpdateTexts(deps.db, user, entry.shipped);
      const changes = texts.flatMap((u, i) => (since.has(u.seq) && !u.removed ? [{ at: u.at, before: u.before ?? "", after: texts[i + 1]?.before ?? shipped }] : []));
      const first = changes[0];
      const last = changes.at(-1);
      if (first !== undefined && last !== undefined) {
        diff.update = { at: last.at, lines: lineDiff(first.before, shipped, diffCells) };
        diff.updates = changes.map((c) => ({ at: c.at, lines: lineDiff(c.before, c.after, diffCells) }));
      }
      return diff;
    },

    /** One file of the tree as text, a part of it where it is long, with the hash of the whole. */
    async read(user: string, ask: ReadAsk & { chat: string | null; path: string }) {
      const loc = await own.locationOf(user, ask.chat);
      return await readFound(loc, await own.found(loc, viewPathOf(ask.path)), ask);
    },

    /** The file in force for the chat by the name of the file at a path (a shipped file's, say), read as one file is read. */
    async inForce(user: string, ask: ReadAsk & { chat: string | null; path: string }) {
      const loc = await own.locationOf(user, ask.chat);
      // The name alone is looked for: a chat with no folder yet reads as its defaults, the nearest of the shared levels' files.
      const named = await own.located(loc, viewPathOf(ask.path));
      const path = await inForceOf(await listingContext(loc), named.level, named.rest);
      if (path === null) throw new RouteError(404, `No file of the name of ${named.path} is in force for this chat: none is there, or its name is switched off.`);
      return await readFound(loc, await own.found(loc, path), ask);
    },

    /**
     * Writes a file's whole text as the user at a level (for a file of another level, his own file of its name there); the path written and
     * the file as the listing now shows it. With `expect`, the hash a read gave, only if the file is still as that read found it.
     */
    async write(user: string, ask: { chat: string | null; path: string; level: LayerLevel; text: string; expect?: string }) {
      const loc = await own.locationFor(user, ask.chat);
      const level = levelOf(ask.level, LEVELS, ask.chat);
      const written = await own.writeAsUser(user, loc, viewPathOf(ask.path), level, ask.text, ask.expect);
      await kit.written(user, ask.chat, written, level);
      return { path: written, level, file: await shown(user, ask.chat, loc, written) };
    },

    /**
     * Makes a new file of the user's at a level: blank, with the text given, or from the shipped file of its name; never over a file that
     * is there, and a folder (and the folders above it) where `folder` says so.
     */
    async make(user: string, ask: { chat: string | null; path: string; level: LayerLevel; folder?: boolean; text?: string; fromShipped?: boolean }) {
      const loc = await own.locationFor(user, ask.chat);
      const level = levelOf(ask.level, LEVELS, ask.chat);
      if (ask.folder === true) {
        const made = await own.makeFolder(loc, viewPathOf(ask.path));
        await kit.written(user, ask.chat, made.path, made.level);
        return { path: made.path, level: made.level, file: null };
      }
      const from = await own.found(loc, viewPathOf(ask.path));
      const place = placeAt(from.level, from.rest, level);
      if (place === null) throw new RouteError(400, `The ${level} level has no place for ${from.path}.`);
      const target = await own.found(loc, viewPath(level, place));
      if (target.is !== "none") throw new RouteError(409, `${target.path} is there already: a new file is never made over one.`);
      const text = ask.fromShipped === true ? await shippedText(loc, from) : (ask.text ?? "");
      if (text === null) throw new RouteError(404, `There is no shipped file of the name of ${from.path} to start from.`);
      const written = await own.writeAsUser(user, loc, viewPathOf(ask.path), level, text);
      await kit.written(user, ask.chat, written, level);
      return { path: written, level, file: await shown(user, ask.chat, loc, written) };
    },

    /** Makes a folder of the user's, and the folders above it, at a path of a chat's view. */
    async makeFolder(user: string, ask: { chat: string | null; path: string }) {
      const loc = await own.locationFor(user, ask.chat);
      return { path: (await own.makeFolder(loc, viewPathOf(ask.path))).path };
    },

    /** Renames or moves a file or folder of the user's to a path nothing stands at, or with `copy` copies it there. */
    async relocate(user: string, ask: { chat: string | null; from: string; to: string; copy: boolean }) {
      const loc = await own.locationFor(user, ask.chat);
      const { at, guidance } = await own.relocate(user, loc, viewPathOf(ask.from), viewPathOf(ask.to), ask.copy);
      await kit.written(user, ask.chat, at.path, at.level);
      return { path: at.path, file: await shown(user, ask.chat, loc, at.path), guidance };
    },

    /**
     * Removes a file of the user's (for one in place of a default, resetting to the default; for a shipped one, switching its name off at
     * `level`), or a folder (empty, or with `contents` and all it holds). The text a file held is kept as its last version unless `dropVersions`.
     */
    async remove(user: string, ask: { chat: string | null; path: string; level?: LayerLevel; contents?: boolean; dropVersions?: boolean }) {
      const { chat } = ask;
      const loc = await own.locationFor(user, chat);
      const at = await own.found(loc, viewPathOf(ask.path));
      if (at.is === "folder") {
        // "Delete" on a shipped agent folder switches the agent off via `enabled: false` in its `agent.yml`.
        const shippedLayer = at.level === "shipped" ? treeLayers().find((l) => l.level === "shipped") : undefined;
        if (shippedLayer !== undefined && at.rest.length === 2 && kindAt(shippedLayer, at.rest[0]) === "agents" && at.rest[1] !== undefined && !isSharedAgentFolder(at.rest[1])) {
          const level = levelOf(ask.level ?? (chat === null ? "global" : "chat"), OFF_LEVELS, chat);
          await own.switchAgent(user, loc, level, at.rest[1], true);
          await kit.written(user, chat, at.path, level);
          return { removed: at.path, switchedOff: level };
        }
        await own.removeFolder(user, at, ask.contents === true, ask.dropVersions === true);
        await kit.written(user, chat, at.path, at.level);
        return { removed: at.path };
      }
      if (at.is !== "file") throw new RouteError(404, `The tree has no file or folder ${at.path}.`);
      if (at.level !== "shipped") {
        await own.remove(user, loc, at, ask.dropVersions === true);
        await kit.written(user, chat, at.path, at.level);
        return { removed: at.path };
      }
      const level = levelOf(ask.level ?? (chat === null ? "global" : "chat"), OFF_LEVELS, chat);
      const listed = await kit.entryOf(user, loc, at.path);
      if (listed?.item === null || listed === null) throw new RouteError(400, `${at.path} is not a file RPH takes by its name, so no \`stack.off\` list can name it.`);
      const agent = agentNameOfItem(listed.item);
      if (agent !== null) await own.switchAgent(user, loc, level, agent, true);
      else await own.switchOff(loc, level, listed.item, true);
      await kit.written(user, chat, at.path, level);
      return { removed: at.path, switchedOff: level };
    },

    /** A file's name switched off or on again: an agent writes `enabled` in its `agent.yml`, any other file its name in the level's `stack.off`; for a hooks file, one hook of it by its name. */
    async switchName(user: string, ask: { chat: string | null; path: string; level: LayerLevel; off: boolean; hook?: string }) {
      const { chat } = ask;
      const level = levelOf(ask.level, OFF_LEVELS, chat);
      const loc = await own.locationFor(user, chat);
      const path = viewPathOf(ask.path);
      const listed = await kit.entryOf(user, loc, (await own.found(loc, path)).path);
      if (listed === null) throw new RouteError(404, `The tree has no file ${path}.`);
      // A hooks file names its hooks, each switched off by its own name (`hooks/<name>`), as RPH reads them.
      const hook = ask.hook === undefined ? undefined : listed.hooks?.find((h) => h.name === ask.hook);
      if (ask.hook !== undefined && hook === undefined) throw new RouteError(400, `${listed.path} names no hook ${ask.hook}.`);
      const name = hook === undefined ? listed.item : `hooks/${hook.name}`;
      if (name === null) throw new RouteError(400, `${listed.path} is not a file RPH takes by its name, so no \`stack.off\` list can name it${listed.hooks === undefined ? "" : ": name one of its hooks"}.`);
      const agent = hook === undefined ? agentNameOfItem(name) : null;
      if (agent !== null) await own.switchAgent(user, loc, level, agent, ask.off);
      else await own.switchOff(loc, level, name, ask.off);
      await kit.written(user, chat, listed.path, level);
      return { path: listed.path, level, file: await shown(user, chat, loc, listed.path) };
    },

    /** A rule switched on or off at a chat's level or the global one: its name goes into, or out of, the `stack.off` list of that level's config, the one list the Files page's switch writes; the rule as it then stands. */
    async switchRule(user: string, name: string, ask: { on: boolean; level: "chat" | "global"; chat?: string | null }): Promise<RuleView> {
      if (ask.level === "chat" && (ask.chat === undefined || ask.chat === null)) throw new RouteError(400, "A rule is switched at a chat's level for a chat: name it.");
      const chat = chatOf(ask.chat);
      const loc = await own.locationFor(user, chat);
      // The rule of the name that is in the stack, not an example of it that stands beside one.
      const rule = async (): Promise<RuleView> => {
        const named = (await deps.guidance(user, chat).rules()).filter((r) => r.name === name);
        const found = named.find((r) => r.why !== "example") ?? named[0];
        if (found === undefined) throw new RouteError(404, `No rule is named ${name}.`);
        return found;
      };
      const before = await rule();
      if (before.why === "example") throw new RouteError(409, `${before.name} is an example, never in force: copy it into force to use it.`);
      await own.switchOff(loc, ask.level, `rules/${before.name}`, !ask.on);
      await kit.written(user, chat, before.path, ask.level);
      return await rule();
    },

    /** A file pinned for an agent, or the pin taken away, in the agent's `context.yml` at `level`. */
    async pin(user: string, ask: { chat: string | null; path: string; level: LayerLevel; agent: string; pinned: boolean }) {
      const { chat } = ask;
      const level = levelOf(ask.level, OFF_LEVELS, chat);
      const loc = await own.locationFor(user, chat);
      const path = await own.pinAgent(user, loc, level, viewPathOf(ask.path), ask.agent, ask.pinned);
      await kit.written(user, chat, path, level);
      return { path, level, file: await shown(user, chat, loc, path) };
    },

    /** "Apply now": the open session's opening block made afresh from the files as they stand; which session, and what that means in words. */
    async apply(user: string, chat: string) {
      const { session } = await deps.apply(user, chat);
      return { session, note: session === null ? "No session of this chat is open, so the next one opens with the files as they stand." : `The opening block of session ${session} was made afresh from the files as they stand; the next run of each agent takes it.` };
    },

    /** The files of the chat's view that have earlier versions kept, each with how many, when the newest was kept and whether the file is gone. */
    async versioned(user: string, chat: string | null) {
      const loc = await own.locationOf(user, chat);
      const named = await Promise.all(
        (await versions.files(user)).map(async (f) => {
          const view = await viewNameOf(loc, f.file);
          return view === null ? null : { path: view.path, versions: f.versions, last: f.last, gone: view.gone };
        }),
      );
      return { files: named.filter((f) => f !== null) };
    },

    /** A chat's suggestions from the agents (every chat's when none is named), newest first, each with what it would change and the level accepting it writes at. */
    async suggestions(user: string, chat: string | null, state?: TreeSuggestion["state"]) {
      const listed = await deps.suggestions.list(user, chat, state);
      return { suggestions: await Promise.all(listed.map((s) => shownSuggestion(user, s))) };
    },

    /** Accepts a suggestion as it is or edited, writing it as the user at the level named, or where the suggestion says it writes. */
    async accept(user: string, id: string, ask: { text?: string | null; level?: LayerLevel }) {
      const s = await openSuggestion(user, id);
      // Taken, it is written as yours: a chat not placed yet is placed first, as any write at its level places it.
      const loc = await own.locationFor(user, s.chat);
      const level = ask.level === undefined ? (await placesOf(loc, s)).level : levelOf(ask.level, LEVELS, s.chat);
      if (level === undefined) throw new RouteError(400, `No level of this chat has a place for ${s.path}: name the level your own is written at, as \`level\`.`);
      if (!(await deps.suggestions.decide(user, s.id, "accepted"))) throw new RouteError(409, `Suggestion ${s.id} was decided already.`);
      let written: string;
      try {
        written = await own.writeAsUser(user, loc, s.path, level, ask.text ?? s.text);
      } catch (error) {
        await deps.suggestions.reopen(user, s.id);
        throw error;
      }
      await kit.written(user, s.chat, written, level);
      return { suggestion: await deps.suggestions.one(user, s.id), path: written, level, file: await kit.entryOf(user, loc, written) };
    },

    /** Dismisses a suggestion. */
    async dismiss(user: string, id: string) {
      const s = await openSuggestion(user, id);
      if (!(await deps.suggestions.decide(user, s.id, "dismissed"))) throw new RouteError(409, `Suggestion ${s.id} was decided already.`);
      return { suggestion: await deps.suggestions.one(user, s.id) };
    },

    /**
     * The user's own files that stand behind the shipped files of their names (D58): each a copy made from a shipped text that updates
     * have changed since, or taken away, so that what the updates brought is not in it. At his own level, and at the levels of `chat`
     * and its character, or of every chat where none is named; those he settled are among them, marked, and `waiting` counts the rest.
     * A copy of a shipped file the moves lists move is listed with what carrying it to the new name comes to, and one of a file they
     * split with where its parts went; what of the lists is offered nothing is `moveProblems`. With `path` (and `level`, as an apply names
     * a file), that one file alone, with what the updates changed line by line and what a merge would come to. Nothing is written.
     */
    async updatesWaiting(user: string, ask: { chat: string | null; path?: string; level?: LayerLevel; marks?: MergeMarks }) {
      const marks = ask.marks ?? PAGE_MARKS;
      const kept = await keptOf(user);
      if (ask.path !== undefined) {
        const one = await behindAt(user, { chat: ask.chat, path: ask.path, level: ask.level }, marks, true);
        const files = one.behind === null ? [] : [updateOf(one.behind, true)];
        return { waiting: files.filter((f) => f.settled === null).length, files, done: [], moveProblems: [...kept.moves.problems], settings: one.settings === null ? [] : [one.settings] };
      }
      const all = await behindAll(user, ask.chat, marks, kept);
      const files = all.behind.map((b) => updateOf(b, false));
      return { waiting: files.filter((f) => f.settled === null).length, files, done: await settledSince(user, ask.chat), moveProblems: [...kept.moves.problems], settings: all.settings };
    },

    /**
     * Does with an update that waits for a file of the user's what he chose (D58), and never anything he did not: `merge` writes his
     * file with the update's changes brought into it, by the write every save is (the text before is kept as a version, and `expect`
     * guards it); a merge that leaves places to settle writes nothing and answers the merged text with those places marked (`none`).
     * `shipped` removes his file, so the shipped one is taken, his text kept as a version as a delete keeps it. `keep` leaves his file
     * as it is and keeps that he settled it, so it waits again only when a later update changes the shipped file. `text` writes a
     * text he settled by hand. A copy he never changed, and a merge that comes out the shipped file itself, end as `shipped` does:
     * a copy left equal to the shipped file would only fall behind again at the next update. `carry`, for a copy of a shipped file the
     * moves lists move, is the merge written at the new name (`carried`): `carryTo` below.
     */
    async updateApply(user: string, ask: { chat: string | null; path: string; level?: LayerLevel; how: UpdateHow; expect?: string; text?: string; marks?: MergeMarks }): Promise<Applied> {
      const { loc, at, behind, settings } = await behindAt(user, ask, ask.marks ?? PAGE_MARKS, false);
      if (settings !== null) {
        if (ask.how !== "carry") throw new RouteError(409, `What waits for ${at.path} is its settings that name shipped files that moved: carry them to the new names.`);
        return await carrySettings(user, loc, at, settings, ask.chat, ask.expect);
      }
      if (behind === null) throw new RouteError(409, `No update waits for ${at.path}: it does not stand behind the shipped file of its name.`);
      const { standing, key, hash: before, carry } = behind;
      const offered = carry === undefined ? standing.merged : carry.merged;
      const answered = async (did: UpdateDid, hash: string | null, moved?: { to: string; names: number; config?: string }): Promise<Applied> => ({
        path: at.path,
        level: behind.level,
        chat: behind.chat,
        did,
        hash,
        gone: standing.theirs === null,
        // The version that keeps his text as it was before this, where this replaced or removed it.
        version: did === "kept" || did === "none" ? null : ((await versions.list(user, key)).find((v) => v.hash === before)?.at ?? null),
        file: did === "shipped" ? null : await shown(user, ask.chat, loc, did === "carried" && moved !== undefined ? moved.to : at.path),
        merged: did === "none" && offered !== null ? { text: offered.text, conflicts: offered.conflicts } : null,
        ...moved,
      });
      const takeShipped = async () => {
        await own.remove(user, loc, at, false, ask.expect ?? before);
        await kit.written(user, ask.chat, at.path, at.level);
        return await answered("shipped", null);
      };
      const write = async (text: string, did: "merged" | "written") => {
        await own.writeAsUser(user, loc, at.path, at.level, text, ask.expect ?? before);
        await recordSettled(deps.writes, user, key, deps.now());
        await kit.written(user, ask.chat, at.path, at.level);
        return await answered(did, heldOf(Buffer.from(text)).hash);
      };
      /**
       * Carries his copy of a moved file to its new name at its own level, on his word alone: `text` (what he settled by hand, or the merge
       * of the shipped text it was made from, his copy and the shipped file at the new name) is written at the new place first, then his
       * config's names of the old item are carried, then his copy is taken away where it stood; every text written over or taken away is
       * kept as an earlier version first. `text` null: the copy holds nothing of his, so it is taken away and the shipped file at the new
       * name is in force (`shipped`). Nothing is written over a file of his at the new place, or where his copy changed since it was read.
       */
      const carryTo = async (c: Carry, text: string | null) => {
        if (c.rest === null || c.item.to === null) throw new RouteError(409, `The ${behind.level} level has no place for ${c.shipped}, so ${at.path} cannot be carried there: keep it where it is, or take it away.`);
        const place = await own.found(loc, c.to);
        if (place.is !== "none") throw new RouteError(409, `${c.to} is a ${place.is} of yours already, so ${at.path} is not carried over it: move it or take it away, then carry this one; or keep this one where it is, or take it away.`);
        const expect = ask.expect ?? before;
        const now = await hashOf(at.disk);
        if (now !== expect) throw new RouteError(409, `${at.path} ${now === null ? "is gone" : "has changed"} since it was read: nothing was carried.`, { hash: now });
        if (c.blocked !== null) throw new RouteError(409, `${c.blocked} So nothing was carried: ${at.path} stays where it is, and nothing was written. Mend that in ${c.config ?? "the config"}, then carry it again.`);
        // Three steps, the new file first so that his text is never only in a version: what one step wrote stands if a later one fails, and the answer says so by path.
        const written: { path: string; what: "file" | "names" }[] = [];
        if (text !== null) {
          await own.writeAsUser(user, loc, c.to, behind.level, text);
          written.push({ path: c.to, what: "file" });
        }
        let config: string | null = null;
        try {
          config = c.configs.length === 0 ? null : await own.carryNames(user, loc, behind.level, new Map([[c.item.from, c.item.to]]), carriedPins(c.configs));
          if (config !== null) written.push({ path: config, what: "names" });
          await own.remove(user, loc, at, false, expect);
        } catch (error) {
          if (written.length === 0) throw error;
          throw stoppedPartway(at.path, c, written, error);
        } finally {
          for (const w of written) await kit.written(user, ask.chat, w.path, behind.level);
        }
        await kit.written(user, ask.chat, at.path, at.level);
        const moved = { to: text === null ? c.shipped : c.to, names: c.configs.length, ...(config === null ? {} : { config }) };
        return text === null ? await answered("shipped", null, moved) : await answered("carried", heldOf(Buffer.from(text)).hash, moved);
      };
      if (ask.how === "keep") {
        await recordSettled(deps.writes, user, key, deps.now());
        return await answered("kept", before);
      }
      if (ask.how === "shipped") return await takeShipped();
      if (ask.how === "text") {
        if (ask.text === undefined) throw new RouteError(400, "A text settled by hand is sent as `text`.");
        return await write(ask.text, "written");
      }
      if (ask.how === "carry") {
        if (carry === undefined) throw new RouteError(409, `No moves list moves the shipped file ${at.path} stands in place of, so there is no new name to carry it to.`);
        if (ask.text !== undefined) return await carryTo(carry, ask.text);
        // A copy he never changed holds nothing of his, nor does one whose merge is the shipped file itself: the shipped file at the new name is in force once it goes.
        if (standing.untouched || (carry.merged?.clean === true && carry.merged.text === carry.next)) return await carryTo(carry, null);
        if (carry.merged === null) throw new RouteError(409, `${at.path} is not made from any shipped text RPE has a record of, so RPE cannot bring the update's changes into it at ${carry.to}: carry it with a text you settle by hand, keep it where it is, or take it away.`);
        if (!carry.merged.clean) return await answered("none", before);
        return await carryTo(carry, carry.merged.text);
      }
      // Nothing is brought into a file whose shipped namesake an update took away, changed by him or not: such a file goes only on his word for that (`shipped`), or is carried to the name the shipped file moved to (`carry`).
      if (standing.theirs === null) {
        if (carry !== undefined) throw new RouteError(409, `An update moved the shipped file ${at.path} stands in place of to ${carry.shipped}: carry yours to ${carry.to}, keep it where it is, or take it away.`);
        throw new RouteError(409, `An update took away the shipped file ${at.path} stands in place of, so there is nothing to bring into it: take yours away too, or keep it.`);
      }
      // A copy he never changed holds nothing of his: the update's end for it is the shipped file itself.
      if (standing.untouched) return await takeShipped();
      if (standing.merged === null) throw new RouteError(409, `${at.path} is not made from any shipped text RPE has a record of, so RPE cannot bring the update's changes into it: take the shipped file, or keep yours.`);
      if (!standing.merged.clean) return await answered("none", before);
      return standing.merged.text === standing.theirs ? await takeShipped() : await write(standing.merged.text, "merged");
    },

    /** How many of the user's own files stand behind the shipped files among `changed` (their paths below the shipped level), unsettled: what a start that laid changes says of them, as a count. */
    async standingBehind(user: string, changed: readonly string[]): Promise<number> {
      const paths = new Set(changed.map((path) => `${MOUNTS.shipped}${path}`));
      return (await behindAll(user, null, PAGE_MARKS, await keptOf(user))).behind.filter((b) => b.settled === null && paths.has(b.shipped)).length;
    },

    /** Lists whole-file definitions at a user's level with split previews (`4.01-definitions.md` §8.2 & §8.3), or one specific path. */
    async wholeFileSplits(user: string, ask: { chat: string | null; path?: string; level?: OwnLevel }): Promise<{ splits: WholeFileSplitPreview[] }> {
      const splitDeps = { files: deps.files, db: deps.db, chats: deps.chats, own };
      if (ask.path !== undefined) {
        const one = await previewWholeFileSplit(splitDeps, user, { chat: ask.chat, path: viewPathOf(ask.path), level: ask.level });
        return { splits: [one] };
      }
      const splits = await listWholeFileSplits(splitDeps, user, ask.chat);
      return { splits };
    },

    /**
     * Splits a user's whole-file definition (`<agents>/<name>.md`) into its own folder (`<agents>/<targetName>/`) at
     * the copy's level, or previews the split without writing when `preview: true`.
     */
    async splitDefinition(
      user: string,
      ask: { chat: string | null; path: string; level?: OwnLevel; expect?: string; carry?: readonly string[]; carryOverridden?: boolean; preview?: boolean },
    ): Promise<{ preview: WholeFileSplitPreview; result: WholeFileSplitResult | null }> {
      const splitDeps = { files: deps.files, db: deps.db, chats: deps.chats, own };
      const path = viewPathOf(ask.path);
      const preview = await previewWholeFileSplit(splitDeps, user, { chat: ask.chat, path, level: ask.level });
      if (ask.preview === true) return { preview, result: null };
      const result = await splitWholeFile(splitDeps, user, {
        chat: ask.chat,
        path,
        level: ask.level,
        expect: ask.expect,
        carry: ask.carry,
        carryOverridden: ask.carryOverridden,
      });
      for (const writtenPath of result.written) await kit.written(user, result.chat, writtenPath, result.level);
      await kit.written(user, result.chat, result.removed, result.level);
      return { preview, result };
    },

    /**
     * "Bring all up to date" (`4.01-tasks.md` §4.62 (c), §5.5): applies every clean waiting file update, every clean
     * moved-settings carry, and every clean whole-file split (no body conflict with shipped text and no ambiguous
     * chat-profile/connection override choice needed), and lists the remaining items with why each was left.
     */
    async applyAllUpdates(user: string, ask: { chat: string | null; preview?: boolean }): Promise<ApplyAllResult> {
      const isPreview = ask.preview === true;
      const applied: ApplyAllItem[] = [];
      const remaining: ApplyAllItem[] = [];
      const splitDeps = { files: deps.files, db: deps.db, chats: deps.chats, own };

      const [waiting, splits] = await Promise.all([
        this.updatesWaiting(user, { chat: ask.chat }),
        listWholeFileSplits(splitDeps, user, ask.chat),
      ]);

      // 1. Waiting file updates (unsettled only).
      for (const f of waiting.files) {
        if (f.settled !== null) continue;
        if (f.moved !== undefined) {
          if (f.moved.blocked !== null) {
            remaining.push({ kind: "update", path: f.path, level: f.level, chat: f.chat, reason: f.moved.blocked });
            continue;
          }
          if (!f.moved.placed) {
            remaining.push({ kind: "update", path: f.path, level: f.level, chat: f.chat, reason: `The ${f.level} level has no place for ${f.moved.shipped}.` });
            continue;
          }
          if (f.moved.taken) {
            remaining.push({ kind: "update", path: f.path, level: f.level, chat: f.chat, reason: `A file already stands at ${f.moved.to}.` });
            continue;
          }
          const clean = f.untouched || (f.merge !== null && f.merge.clean);
          if (!clean) {
            remaining.push({ kind: "update", path: f.path, level: f.level, chat: f.chat, reason: f.merge === null ? "Not made from a known shipped text." : "Both changed the same lines." });
            continue;
          }
          if (isPreview) {
            applied.push({ kind: "update", path: f.path, level: f.level, chat: f.chat, did: f.untouched ? "shipped" : "carried" });
          } else {
            try {
              const res = await this.updateApply(user, { chat: f.chat, path: f.path, level: f.level, how: "carry", expect: f.hash });
              applied.push({ kind: "update", path: f.path, level: f.level, chat: f.chat, did: res.did });
            } catch (error) {
              remaining.push({ kind: "update", path: f.path, level: f.level, chat: f.chat, reason: error instanceof Error ? error.message : String(error) });
            }
          }
          continue;
        }
        if (f.gone) {
          remaining.push({ kind: "update", path: f.path, level: f.level, chat: f.chat, reason: "The shipped file was taken away and needs your choice." });
          continue;
        }
        const clean = f.untouched || (f.merge !== null && f.merge.clean);
        if (!clean) {
          remaining.push({ kind: "update", path: f.path, level: f.level, chat: f.chat, reason: f.merge === null ? "Not made from a known shipped text." : "Both changed the same lines." });
          continue;
        }
        if (isPreview) {
          applied.push({ kind: "update", path: f.path, level: f.level, chat: f.chat, did: f.untouched || f.merge?.same === true ? "shipped" : "merged" });
        } else {
          try {
            const res = await this.updateApply(user, { chat: f.chat, path: f.path, level: f.level, how: "merge", expect: f.hash });
            applied.push({ kind: "update", path: f.path, level: f.level, chat: f.chat, did: res.did });
          } catch (error) {
            remaining.push({ kind: "update", path: f.path, level: f.level, chat: f.chat, reason: error instanceof Error ? error.message : String(error) });
          }
        }
      }

      // 2. Moved settings in user configs.
      for (const s of waiting.settings) {
        if (isPreview) {
          applied.push({ kind: "settings", path: s.path, level: s.level, chat: s.chat, did: "carried" });
        } else {
          try {
            const res = await this.updateApply(user, { chat: s.chat, path: s.path, level: s.level, how: "carry", expect: s.hash });
            applied.push({ kind: "settings", path: s.path, level: s.level, chat: s.chat, did: res.did });
          } catch (error) {
            remaining.push({ kind: "settings", path: s.path, level: s.level, chat: s.chat, reason: error instanceof Error ? error.message : String(error) });
          }
        }
      }

      // 3. Whole-file definitions from an earlier build.
      for (const sp of splits) {
        if (!sp.clean) {
          const reasons: string[] = [];
          if (sp.known && sp.bodyDiffers) reasons.push("Its body differs from the shipped text and needs your review.");
          if (sp.overridden.length > 0) reasons.push("A header line is overridden by a profile or connection in some chat and needs your choice.");
          remaining.push({ kind: "split", path: sp.path, level: sp.level, chat: sp.chat, reason: reasons.join(" ") || "Needs your manual choice." });
          continue;
        }
        if (isPreview) {
          applied.push({ kind: "split", path: sp.path, level: sp.level, chat: sp.chat, did: "split" });
        } else {
          try {
            await this.splitDefinition(user, { chat: sp.chat, path: sp.path, level: sp.level, expect: sp.hash });
            applied.push({ kind: "split", path: sp.path, level: sp.level, chat: sp.chat, did: "split" });
          } catch (error) {
            remaining.push({ kind: "split", path: sp.path, level: sp.level, chat: sp.chat, reason: error instanceof Error ? error.message : String(error) });
          }
        }
      }

      return { preview: isPreview, applied, remaining };
    },
  };
}

/** The Files page's work as functions, for a route or a tool to call. */
export type YourFiles = ReturnType<typeof yourFiles>;
