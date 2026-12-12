// What the Files page holds and does over RPE's routes (plan §5, §14): the tree read like a filesystem, a
// folder at a time and a page at a time, with a search across every level; a file opened in pieces; and every
// change the page makes to one (saved at a level, deleted or reset, switched off and on, compared with the
// default), with the agents' suggestions and an agent's stack. The page shows what RPE answers, in its
// words: what RPH does with a file is RPH's own list, never worked out here from names.

import type { LayerLevel, ApplyNowReply, DiffRow, FilePinAsk, FileSplitReply, FileSplitsReply, FileSwitchAsk, FilePins, FileUpdate, FileUpdateApplied, FileUpdateHow, FileUpdatesApplyAllReply, FileUpdatesReply, FileVersionRow, FileVersionsReply, FileWrittenReply, MovedSettings, MoveProblem, SettledFile, StackReply, SuggestionAcceptedReply, SuggestionDismissedReply, SuggestionsReply, SuggestionShown, TreeDiffReply, TreeFileReply, TreeFileRow, TreeListed, TreeListedReply, VersionedFilesReply, WholeFileSplitPreview, WholeFileSplitResult } from "../../../shared/api";
import { RpeError, type RpeClient } from "../../client";
import { filesUpdatesOf, inViewOf, updateKey } from "../../updates";
import { bytesWords, errorWords, when } from "../../words";

export type { DiffRow };

/** The levels a file is written at on this page. */
export type WriteLevel = Exclude<LayerLevel, "shipped">;

/** The levels a file may be written at on this page: yours alone with no chat open, and the chat's levels with one. */
export function writeLevels(chat: string | null): WriteLevel[] {
  return chat === null ? ["global"] : ["global", "character", "chat"];
}

/** The levels an accepted suggestion may be written at: it is always a chat's. */
export const SUGGESTION_LEVELS: readonly WriteLevel[] = ["global", "character", "chat"];

/** Where accepting a suggestion writes it unless another level is chosen: the level it names, else the level its path names (a chat's own file names none), and yours for a shipped file. */
export function suggestedLevel(path: string, named?: LayerLevel): WriteLevel {
  if (named !== undefined && named !== "shipped") return named;
  if (path.startsWith("@global/") || path.startsWith("@shipped/")) return "global";
  return path.startsWith("@character/") ? "character" : "chat";
}

/** The folder a path stands in, as the listing names a folder: `@global/rules/x.md` stands in `@global/rules`; a file at the chat's top in `""`. */
export function folderOf(path: string): string {
  const at = path.lastIndexOf("/");
  return at < 0 ? "" : path.slice(0, at);
}

// ---------------------------------------------------------------- the calls

/** The Files page's calls to RPE, for the chat it shows. */
export interface FilesCalls {
  /** The chat the calls are for; null: the shipped level and yours alone. */
  readonly chat: string | null;
  /** One folder's entries a page at a time, or (with `search`) every level searched by name and by text. */
  folder(folder: string, search: string | null, after: string | undefined, limit: number): Promise<TreeListedReply>;
  /** A piece of a file: `length` bytes from byte `offset`. */
  read(path: string, offset: number, length: number): Promise<TreeFileReply>;
  diff(path: string): Promise<TreeDiffReply>;
  /** Saves `text` at `level`; with `expect`, the `hash` a read of `path` gave, only if the file is still as that read found it (else RPE answers 409 with the file's `hash` now, in the error's `fields`, and writes nothing). */
  save(path: string, level: WriteLevel, text: string, expect?: string): Promise<FileWrittenReply>;
  /** Deletes a file or folder of his; `contents` lets a folder go with all it holds, `dropVersions` takes the file's earlier versions with it (else they are kept). */
  remove(path: string, contents?: boolean, dropVersions?: boolean): Promise<{ removed: string }>;
  switchName(path: string, level: FileSwitchAsk["level"], off: boolean): Promise<FileWrittenReply>;
  pin(path: string, level: FilePinAsk["level"], agent: string, pinned: boolean): Promise<FileWrittenReply>;
  suggestions(): Promise<SuggestionsReply>;
  accept(id: number, level: WriteLevel, text: string | null): Promise<SuggestionAcceptedReply>;
  dismiss(id: number): Promise<SuggestionDismissedReply>;
  stack(agent: string): Promise<StackReply>;
  applyNow(): Promise<ApplyNowReply>;
  makeFolder(path: string): Promise<{ path: string }>;
  move(from: string, to: string): Promise<{ path: string }>;
  copy(from: string, to: string): Promise<{ path: string }>;
  /** A file of his earlier versions, newest first; a deleted file is asked for by the name it had. */
  versions(path: string): Promise<FileVersionsReply>;
  /** One of them whole, by when it was kept. */
  version(path: string, at: number): Promise<FileVersionsReply>;
  /** Every file of the view that has earlier versions kept, those of deleted files among them. */
  allVersions(): Promise<VersionedFilesReply>;
  /** Every pin of every level, with whether its file and its agent are there. */
  pins(): Promise<FilePins>;
  /** A file as RPE gives it for a download, its text. */
  raw(path: string): Promise<string>;
  /** The most bytes a request RPE takes may carry (`server.maxBodyBytes`); null where RPE does not say. */
  bodyLimit(): Promise<number | null>;
  /** His own files that stand behind shipped files an update changed, of every chat's levels, those he settled among them. */
  updates(): Promise<FileUpdatesReply>;
  /** One of them alone, with what the update changed line by line and the merged text. */
  updateOf(file: UpdateAt): Promise<FileUpdatesReply>;
  /** Does with the update that waits for one of them what he chose; with `expect`, only if his file is still as the list read it. `text`: the merge as he settled it. */
  applyUpdate(file: UpdateAt, how: FileUpdateHow, expect?: string, text?: string): Promise<FileUpdateApplied>;
  /** Puts one of them back as the earlier version kept at `at` holds it, and settles the update for it: the way back from an update applied or a shipped file taken. */
  putBack(file: UpdateAt, at: number): Promise<void>;
  /** Lists whole-file definitions from an earlier build at a user's level with split previews. */
  splits?(): Promise<FileSplitsReply>;
  /** Splits one whole-file definition into its own folder. */
  splitDefinition?(ask: { chat: string | null; path: string; level: WriteLevel; expect?: string; carry?: readonly string[] }): Promise<FileSplitReply>;
  /** "Bring all up to date": applies every clean waiting update and every clean whole-file split. */
  applyAll?(preview?: boolean): Promise<FileUpdatesApplyAllReply>;
}

/** The calls for `chat` (null: the shipped level and yours alone). */
export function filesCalls(client: Pick<RpeClient, "call"> & Partial<Pick<RpeClient, "raw">>, chat: string | null): FilesCalls {
  const query = chat === null ? {} : { chat };
  const body = chat === null ? {} : { chat };
  return {
    chat,
    folder: (folder, search, after, limit) => client.call("GET /api/v1/files-list", {}, { query: { ...query, ...(search === null ? { folder } : { search }), limit, ...(after === undefined ? {} : { after }) } }),
    read: (path, offset, length) => client.call("GET /api/v1/files/*", { "*": path }, { query: { ...query, offset, length } }),
    diff: (path) => client.call("GET /api/v1/files-diff/*", { "*": path }, { query }),
    save: (path, level, text, expect) => client.call("PUT /api/v1/files/*", { "*": path }, { body: { level, text, ...(expect === undefined ? {} : { expect }), ...query } }),
    remove: (path, contents, dropVersions) => client.call("DELETE /api/v1/files/*", { "*": path }, { query: { ...query, ...(contents === true ? { contents: true } : {}), ...(dropVersions === true ? { dropVersions: true } : {}) } }),
    switchName: (path, level, off) => client.call("PUT /api/v1/files-off/*", { "*": path }, { body: { level, off, ...query } }),
    pin: (path, level, agent, pinned) => client.call("PUT /api/v1/files-pin/*", { "*": path }, { body: { level, agent, pinned, ...query } }),
    suggestions: () => client.call("GET /api/v1/suggestions", {}, { query: { ...query, state: "open" } }),
    accept: (id, level, text) => client.call("POST /api/v1/suggestions/:id/accept", { id: String(id) }, { body: text === null ? { level } : { level, text } }),
    dismiss: (id) => client.call("POST /api/v1/suggestions/:id/dismiss", { id: String(id) }),
    // With no chat open RPE refuses it in its own words; the page offers it only with one.
    stack: (agent) => client.call("GET /api/v1/files-stack", {}, { query: { chat: chat ?? "", agent } }),
    applyNow: () => client.call("POST /api/v1/files-apply", {}, { body: { chat: chat ?? "" } }),
    makeFolder: (path) => client.call("POST /api/v1/files-folder", {}, { body: { path, ...body } }),
    move: (from, to) => client.call("POST /api/v1/files-move", {}, { body: { from, to, ...body } }),
    copy: (from, to) => client.call("POST /api/v1/files-copy", {}, { body: { from, to, ...body } }),
    versions: (path) => client.call("GET /api/v1/files-versions/*", { "*": path }, { query }),
    version: (path, at) => client.call("GET /api/v1/files-versions/*", { "*": path }, { query: { ...query, at } }),
    allVersions: () => client.call("GET /api/v1/files-versions", {}, { query }),
    pins: () => client.call("GET /api/v1/files-pins", {}, { query }),
    raw: (path) => (client.raw === undefined ? Promise.reject(new Error("This page cannot download a file.")) : client.raw(`/api/v1/files-raw/${path.split("/").map(encodeURIComponent).join("/")}${chat === null ? "" : `?chat=${encodeURIComponent(chat)}`}`)),
    bodyLimit: () =>
      client.call("GET /api/v1/settings/values", {}, { query: { under: "server.maxBodyBytes" } }).then(
        (got) => (typeof got.values["server.maxBodyBytes"] === "number" ? got.values["server.maxBodyBytes"] : null),
        () => null,
      ),
    // One of those files may be another chat's: each is asked for by the chat whose view names it, whatever chat the page is on.
    updates: () => client.call("GET /api/v1/files-updates", {}, {}).then(filesUpdatesOf),
    updateOf: (file) => client.call("GET /api/v1/files-updates", {}, { query: { ...(file.chat === null ? {} : { chat: file.chat }), path: file.path, level: file.level } }).then(filesUpdatesOf),
    applyUpdate: (file, how, expect, text) => client.call("POST /api/v1/files-updates/apply", {}, { body: { ...(file.chat === null ? {} : { chat: file.chat }), path: file.path, level: file.level, how, ...(expect === undefined ? {} : { expect }), ...(text === undefined ? {} : { text }) } }),
    async putBack(file, at) {
      const of = file.chat === null ? {} : { chat: file.chat };
      const kept = (await client.call("GET /api/v1/files-versions/*", { "*": file.path }, { query: { ...of, at } })).version;
      if (kept === null) throw new Error("RPE no longer keeps that version.");
      await client.call("PUT /api/v1/files/*", { "*": file.path }, { body: { level: file.level, text: kept.text, ...of } });
      // Back as it was, on his own word: the update is settled for it, and stays offered among those settled. A file that came back up to date has nothing to settle.
      await client.call("POST /api/v1/files-updates/apply", {}, { body: { ...of, path: file.path, level: file.level, how: "keep" } }).catch(() => undefined);
    },
    splits: () => client.call("GET /api/v1/files-splits", {}, { query }),
    splitDefinition: (ask) =>
      client.call("POST /api/v1/files-split", {}, {
        body: {
          ...(ask.chat === null ? {} : { chat: ask.chat }),
          path: ask.path,
          level: ask.level,
          ...(ask.expect === undefined ? {} : { expect: ask.expect }),
          ...(ask.carry === undefined || ask.carry.length === 0 ? {} : { carry: [...ask.carry] }),
        },
      }),
    applyAll: (preview) => client.call("POST /api/v1/files-updates/apply-all", {}, { body: { ...body, ...(preview === true ? { preview: true } : {}) } }),
  };
}

// ---------------------------------------------------------------- what the page holds

/** The folder shown, or the search made: its entries as read so far, and where the next page begins. */
export interface BrowseShown {
  /** The folder listed; `""` for the chat's own top. */
  folder: string;
  /** The words searched for across every level; "" when browsing. */
  search: string;
  items: TreeListed[];
  next: string | null;
  loading: boolean;
  problem: string | null;
  /** The levels the view has now. */
  levels: LayerLevel[];
  /** A search that ran out of its time. */
  stopped: "time" | null;
}

/** The bytes of the request that writes `text` at `level`, as the page sends it: the body is the text as JSON, with the level and the chat. */
export function bodySize(level: WriteLevel, text: string, chat: string | null): number {
  return new TextEncoder().encode(JSON.stringify({ level, text, ...(chat === null ? {} : { chat }) })).length;
}

/** A file's text read whole: its pieces, one after another, from the first. */
export async function readWhole(calls: Pick<FilesCalls, "read">, path: string, piece: number): Promise<string> {
  let text = "";
  for (let from = 0; ; ) {
    const got = await calls.read(path, from, piece);
    text += got.text;
    if (got.more !== true) return text;
    from = got.to ?? from + piece;
  }
}

/** What stands beside the text of a file in the editor: another text to compare it with, read only, and what it is. */
export interface Compared {
  kind: "shipped" | "update" | "version" | "conflict" | "settle";
  label: string;
  /** The other text; null while it is read. */
  text: string | null;
  problem: string | null;
}

/** One of the user's own files that stands behind a shipped file, as a call names it: its path, the chat whose view names it so (none for a file of every chat), and its level. */
export type UpdateAt = Pick<FileUpdate, "chat" | "path" | "level">;

/** What was done with the update of one of those files since the page opened, as its row says it: the file as the list gave it, and the earlier version that keeps its text as it was (the way back), where one does. */
export interface UpdateDone {
  file: FileUpdate;
  did: Exclude<FileUpdateApplied["did"], "none"> | "back";
  version: number | null;
}

/** What a carry that stopped partway wrote (the file at the new name, a config's names) and left (the names, his copy where it stood), each by path. */
export interface Partway {
  written: readonly { path: string; what: string }[];
  left: readonly { path: string; what: string }[];
}

/** The `partway` a refusal carries, where it carries one: a carry that stopped after it wrote something. */
function partwayOf(error: unknown): Partway | null {
  if (!(error instanceof RpeError)) return null;
  const said = error.fields.partway;
  if (typeof said !== "object" || said === null || !("written" in said) || !("left" in said)) return null;
  const list = (value: unknown) => (Array.isArray(value) ? value.flatMap((v: unknown) => (typeof v === "object" && v !== null && "path" in v && "what" in v && typeof v.path === "string" && typeof v.what === "string" ? [{ path: v.path, what: v.what }] : [])) : []);
  return { written: list(said.written), left: list(said.left) };
}

/** The user's own files that stand behind shipped files an update changed, on the Files page. */
export interface UpdatesShown {
  /** Whether the list of them is shown in place of the folder. */
  viewing: boolean;
  /** The files as last read; null until they have been. */
  files: FileUpdate[] | null;
  loading: boolean;
  problem: string | null;
  /** The file whose difference is open: what the update changed of the shipped file, line by line, once read. */
  open: { key: string; lines: DiffRow[] | null; problem: string | null } | null;
  /** What was done since the page opened, by file (`updateKey`): the way back where there is one. */
  done: Readonly<Record<string, UpdateDone>>;
  /** What he settled since the last update, as RPE keeps it, as last read: each file still there. */
  settledSince: readonly SettledFile[];
  /** What of the shippers' moves lists is offered nothing, and why, as last read. */
  moveProblems: readonly MoveProblem[];
  /** His configs whose settings name shipped files that moved, as last read. */
  settings: readonly MovedSettings[];
  /** The configs whose settings he carried since the page opened, by `updateKey`: the config as the list gave it, and the earlier version that keeps its text as it was. */
  settingsDone: Readonly<Record<string, { settings: MovedSettings; version: number | null }>>;
  /** The files a press is out for. */
  busy: readonly string[];
  /** What RPE refused, in its words, by file. */
  refused: Readonly<Record<string, string>>;
  /** A carry that stopped after it wrote something, by file: what it wrote and what it left, each by path, as RPE said. */
  partway: Readonly<Record<string, Partway>>;
  /** Whole-file definitions from an earlier build waiting to be split. */
  splits?: readonly WholeFileSplitPreview[];
  /** Whole-file definitions split since the page opened, by `updateKey`. */
  splitsDone?: Readonly<Record<string, WholeFileSplitResult>>;
  /** Result of "Bring all up to date". */
  applyAll?: { busy: boolean; result: FileUpdatesApplyAllReply | null; problem: string | null };
}

/** What he can press for an update that waits: the update merged into his copy, the shipped file taken in its place, his kept, or a moved file's copy carried to its new name. */
export type UpdatePress = "merge" | "shipped" | "keep" | "carry";

/**
 * Whether applying the update to one of those files asks nothing more of him: its changes go into his copy with no place to settle,
 * or he never changed the copy. Never a file whose shipped namesake the update took away: nothing merges into that one, and it goes
 * only on his own press for it; but a moved file's copy is carried so to its new name, where his level has a place there and no file
 * of his stands at it.
 */
export function appliesCleanly(file: Pick<FileUpdate, "untouched" | "merge" | "gone" | "moved">): boolean {
  if (file.moved !== undefined) return file.moved.placed && !file.moved.taken && file.moved.blocked === null && (file.untouched || file.merge?.clean === true);
  return !file.gone && (file.untouched || file.merge?.clean === true);
}

/** The places of a merge still marked in a text, by the line each begins at (from 1): a line that opens with the mark his lines follow. */
export function placesMarked(text: string): number[] {
  return text.split("\n").flatMap((line, i) => (line.startsWith("<<<<<<<") ? [i + 1] : []));
}

/** A save refused because the file changed since it was read: the file as it is now (`hash` null where it is gone), once read. */
export interface Conflict {
  hash: string | null;
  text: string | null;
  problem: string | null;
}

/** A file's earlier versions, once read, and the one shown beside the text (by when it was kept). */
export interface VersionsShown {
  list: FileVersionRow[] | null;
  gone: boolean;
  problem: string | null;
}

/**
 * A file opened as a tab: its pieces read so far, or RPE's reason it gave none; what is being done with it; the text in the editor
 * (the draft) and the text as last read or saved, which tell whether it is unsaved; the hash of the file as it was, a save's `expect`;
 * and its difference from the shipped default once asked for.
 */
export interface OpenFile {
  /** Which tab it is, whatever its path becomes (a save of a shipped file is a file of his by another path). */
  id: number;
  path: string;
  /** The file as the first piece read it, with the text of every piece read so far; null until the first. */
  file: TreeFileReply | null;
  /** The next piece is being read. */
  piece: boolean;
  problem: string | null;
  mode: "read" | "delete";
  draft: { text: string; level: WriteLevel };
  /** The text as last read from the file or saved to it. */
  saved: string;
  /** The hash of the file as last read or saved; null until read. */
  hash: string | null;
  /** Counts each time the draft is replaced from outside the editor (the file read, a version restored, the file's own text taken): the editor then shows the draft afresh. */
  revision: number;
  conflict: Conflict | null;
  compare: Compared | null;
  versions: VersionsShown | null;
  diff: { answer: TreeDiffReply | null; problem: string | null } | null;
  /**
   * Set while the tab holds an update's merge to settle: the draft is his file with the update's changes brought in, each place both
   * changed marked in it, his file as it is stands beside it, and Save writes the draft as the update settled (`applyUpdate`, `text`; for a
   * moved file's copy, `carry`, which writes it at the new name and takes the copy away where it stands).
   */
  settling: { file: UpdateAt; places: number; carry: boolean } | null;
}

/** Whether a tab holds text that is not in the file. */
export const unsaved = (tab: Pick<OpenFile, "file" | "draft" | "saved">): boolean => tab.file !== null && tab.draft.text !== tab.saved;

/** The open suggestions once read, or why they could not be; the one being edited before it is accepted, and the level each is to be written at where another than its own was chosen. */
export interface SuggestionsShown {
  list: SuggestionShown[] | null;
  problem: string | null;
  editing: { id: number; text: string } | null;
  levels: Readonly<Record<number, WriteLevel>>;
}

/** An agent's stack, as asked for: the agent, its parts and what it is handed at a run's start once read, or why they could not be. */
export interface StackShown {
  agent: string;
  parts: StackReply["parts"] | null;
  handed: StackReply["handed"] | null;
  problem: string | null;
}

/** What "Apply now" came to, or why it did not. */
export interface ApplyShown {
  busy: boolean;
  note: string | null;
  problem: string | null;
}

/** A folder opened in place in the tree: its entries as read so far, and where the next page starts. */
export interface TreeFolder {
  items: TreeListed[];
  next: string | null;
  loading: boolean;
  problem: string | null;
}

/** Every pin of every level, once read. */
export interface PinsShown {
  list: FilePins["pins"] | null;
  problem: string | null;
}

/** The files that have earlier versions kept, those of deleted files among them, once read; and the one whose versions are open, with the version read. */
export interface VersionedShown {
  files: VersionedFilesReply["files"] | null;
  problem: string | null;
  open: { path: string; list: FileVersionRow[] | null; gone: boolean; problem: string | null; read: { at: number; text: string } | null } | null;
}

export interface FilesShown {
  browse: BrowseShown;
  /** The files open, in the order they were opened. */
  tabs: OpenFile[];
  /** The path of the tab shown; null when the folder is (the tabs stay open). */
  active: string | null;
  /** The tab shown, or null: always `tabs` at `active`. */
  open: OpenFile | null;
  /** A tab with unsaved text that is being closed, asked about before it goes. */
  closing: string | null;
  /** The folders opened in place in the tree, by path. */
  tree: Readonly<Record<string, TreeFolder>>;
  /** The row whose panel of actions is open (move, copy, delete, download), and whether its delete asks. */
  acting: { path: string; deleting: boolean } | null;
  /** The pins of every level once asked for; null until then. */
  pins: PinsShown | null;
  /** The earlier versions of files once asked for; null until then. */
  versioned: VersionedShown | null;
  /** The most bytes one request may carry, as RPE says; null until read, and where it does not say. */
  uploadLimit: number | null;
  suggestions: SuggestionsShown;
  /** The definitions the chat's view holds, by name; null until read. */
  agents: string[] | null;
  stack: StackShown | null;
  apply: ApplyShown;
  busy: boolean;
  refusal: { at: "file" | "make" | number; words: string } | null;
  /** A folder that holds files, asked about before it is deleted: its path, and what RPE says it holds. */
  deleting: { path: string; words: string } | null;
  /** The pin form: the agents ticked, or the names typed where the page knows none, and the level of the config that holds the pins (null: the default for the chat). */
  pinning: { agents: string[]; typed: string; level: "global" | "chat" | null };
  updates: UpdatesShown;
}

export const NO_BROWSE: BrowseShown = { folder: "", search: "", items: [], next: null, loading: true, problem: null, levels: [], stopped: null };
export const NO_APPLY: ApplyShown = { busy: false, note: null, problem: null };
export const NO_UPDATES: UpdatesShown = { viewing: false, files: null, loading: false, problem: null, open: null, done: {}, settledSince: [], moveProblems: [], settings: [], settingsDone: {}, busy: [], refused: {}, partway: {}, splits: [], splitsDone: {}, applyAll: { busy: false, result: null, problem: null } };
export const NO_FILES: FilesShown = { browse: NO_BROWSE, tabs: [], active: null, open: null, closing: null, tree: {}, acting: null, pins: null, versioned: null, uploadLimit: null, suggestions: { list: null, problem: null, editing: null, levels: {} }, agents: null, stack: null, apply: NO_APPLY, busy: false, refusal: null, deleting: null, pinning: { agents: [], typed: "", level: null }, updates: NO_UPDATES };

/** The entry the listing holds for a path, among those read. */
export function entryOf(browse: BrowseShown, path: string): TreeFileRow | undefined {
  return browse.items.find((item) => item.path === path)?.entry ?? undefined;
}

export interface FilesControl {
  /** Opens a folder (`""`: the chat's top), from its first page. */
  folder(folder: string): void;
  /** Searches every level by name and by text; "" goes back to the folder. */
  search(words: string): void;
  /** Reads the next page of the folder or the search. */
  more(): void;
  /** Opens a file as a tab, its folder with it where that is not the one shown; a file already open is shown as it stands. */
  open(path: string): void;
  /** Shows the tab of a file already open. */
  select(path: string): void;
  /** Goes back to the folder; the tabs stay open. */
  close(): void;
  /** Closes a tab; one with unsaved text is asked about first (`closing`). */
  closeTab(path: string): void;
  /** Closes the tab asked about, its unsaved text with it. */
  discard(): void;
  /** Leaves the tab asked about open. */
  keepOpen(): void;
  /** Reads the next piece of the file open. */
  piece(): void;
  mode(mode: OpenFile["mode"]): void;
  draft(draft: OpenFile["draft"]): void;
  /** Saves the open file's text at its level, as the file was read: if it changed since, nothing is written and the file as it is now is read to be shown beside the text. */
  save(): void;
  /** After a refused save: saves the text over the file as it now is. */
  keepMine(): void;
  /** After a refused save: takes the file's own text in place of the text in the editor. */
  takeTheirs(): void;
  /** Deletes the open file (a shipped one: switches its name off), keeping its earlier versions. */
  remove(): void;
  /** Deletes a folder of his: at once where it is empty; where it holds anything, RPE says what, and the page asks, then sends it again with `contents`. */
  removeFolder(path: string, contents: boolean): void;
  /** Leaves the folder asked about where it is. */
  keepFolder(): void;
  switchName(path: string, level: FileSwitchAsk["level"], off: boolean): void;
  /** Pins the file for each agent at a level, or takes each pin away: one pin after another, so that each is written in the config the last one left. */
  pin(path: string, level: FilePinAsk["level"], agents: readonly string[], pinned: boolean): void;
  /** What the pin form holds: the agents ticked or typed, and the level (null: this chat's, or his own with none open). */
  pinning(next: FilesShown["pinning"]): void;
  diff(): void;
  /** Shows the shipped file of the open file's name beside its text. */
  compareShipped(): void;
  /** Shows the shipped file as the update of `at` left it. */
  compareUpdate(at: number): void;
  /** Shows an earlier version of the open file, by when it was kept, beside its text. */
  compareVersion(at: number): void;
  /** Takes the comparison away. */
  compareOff(): void;
  /** Reads the earlier versions of the open file. */
  versions(): void;
  /** Saves an earlier version of the open file as its new text, a new save of it. */
  restore(at: number): void;
  edit(id: number | null): void;
  editText(text: string): void;
  level(id: number, level: WriteLevel): void;
  accept(id: number): void;
  dismiss(id: number): void;
  stack(agent: string): void;
  /** "Apply now": starts the open session's opening block afresh from the files as they stand. */
  applyNow(): void;
  /** Makes a folder, renames or moves a file or folder of his, or copies one. */
  makeFolder(path: string): void;
  /** Makes a file at a level, blank or from the shipped default at `shippedPath`, and opens it. */
  make(path: string, level: WriteLevel, shippedPath: string | null): void;
  move(from: string, to: string): void;
  copy(from: string, to: string): void;
  /** Opens or shuts the panel of actions of a row. */
  act(acting: FilesShown["acting"]): void;
  /** Opens a folder in place in the tree, or shuts it; and reads the next page of one opened. */
  expand(path: string): void;
  expandMore(path: string): void;
  /** Deletes a file of his by its row; its earlier versions are kept unless `dropVersions`. */
  removeFile(path: string, dropVersions: boolean): void;
  /** Saves a file read in the page at a level, if it fits in a request RPE takes, and opens it. */
  upload(path: string, level: WriteLevel, text: string): void;
  /** Gives the file whole for download. */
  download(path: string): void;
  /** Reads every level's pins. */
  readPins(): void;
  /** Reads the files that have earlier versions, and opens the versions of one (null shuts it), reads one, or restores a deleted file as it was at one. */
  readVersioned(): void;
  openVersions(path: string | null): void;
  readVersion(at: number): void;
  restoreVersion(at: number): void;
  /** Reads his own files that stand behind shipped files an update changed. */
  readUpdates(): void;
  /** Shows the list of them in place of the folder, or goes back to the folder. */
  viewUpdates(viewing: boolean): void;
  /** Opens what the update changed under one of them (by `updateKey`), or shuts it. */
  updateLines(key: string): void;
  /** Does with the update of one of them what he chose; a merge that leaves places to settle opens the file with the merged text, to settle and save. */
  applyUpdate(key: string, how: UpdatePress): void;
  /** Applies the update to every one of them it merges into cleanly (carrying each moved copy that merges cleanly to its new name), and takes the shipped file for each copy he never changed. */
  applyClean(): void;
  /** Puts one of them back as it was before what was done with its update. */
  putBack(key: string): void;
  /** Splits a whole-file definition from an earlier build into its own folder. */
  splitDefinition(path: string, level: WriteLevel, chat: string | null, expect: string, carry?: readonly string[]): void;
  /** "Bring all up to date": applies every clean waiting update and every clean whole-file split. */
  bringAllUpToDate(): void;
  /** Leaves a merge being settled in the open file: the editor holds his file's own text again, and nothing was written. */
  leaveSettling(): void;
  /** Reads the folder and the suggestions again. */
  refresh(): void;
  stop(): void;
}

/** What the page reads at a time: entries of a folder, and bytes of a file. */
export interface FilesLimits {
  entries: number;
  bytes: number;
}

/** The text a diff's lines leave as the second of the two texts it compares: what the shipped file was after the update that made it. */
export function afterOf(lines: readonly DiffRow[]): string {
  return lines.filter((line) => line.op !== "removed").map((line) => line.text).join("\n");
}

/**
 * The page's state over its calls: the folder and the open suggestions at once, and again after each change RPE
 * makes; each file opened as a tab, a piece at a time (a file he can change is read to its end, so the editor holds all of it). A
 * tab's answer that comes after it was closed is let go, and so is all that comes back once `stop()` is called (the page has
 * left, or moved to another chat). His own files that stand behind shipped files an update changed are read with them, and again
 * after each change; `elsewhere` is told of one whose merge is to be settled and that another chat's view holds, so the page goes there.
 */
export function filesControl(
  calls: FilesCalls,
  limits: () => FilesLimits,
  onChange: (shown: FilesShown) => void,
  start: { folder: string; file: string | null; search?: string; updates?: boolean } = { folder: "", file: null },
  deliver: (name: string, text: string) => void = () => undefined,
  elsewhere: (file: FileUpdate) => void = () => undefined,
): FilesControl {
  let shown = NO_FILES;
  let alive = true;
  /** The number of the tab opened last. */
  let tabs = 0;
  /** The number of the listing asked for now: each folder, search and refresh counts one. */
  let listing = 0;
  const show = (next: FilesShown): void => {
    if (!alive) return;
    shown = { ...next, open: next.tabs.find((t) => t.path === next.active) ?? null };
    onChange(shown);
  };
  /** Changes the tab `id`, if it is still open. */
  const change = (id: number, next: (now: OpenFile) => Partial<OpenFile>): void => {
    const now = shown.tabs.find((t) => t.id === id);
    if (now === undefined) return;
    const patched = { ...now, ...next(now) };
    show({ ...shown, tabs: shown.tabs.map((t) => (t.id === id ? patched : t)), active: shown.active === now.path ? patched.path : shown.active });
  };
  const tabOf = (id: number): OpenFile | undefined => shown.tabs.find((t) => t.id === id);
  const drop = (path: string): void => {
    const left = shown.tabs.filter((t) => t.path !== path);
    show({ ...shown, tabs: left, active: shown.active === path ? (left.at(-1)?.path ?? null) : shown.active, closing: shown.closing === path ? null : shown.closing, refusal: null });
  };
  /** Reads a page of the folder or the search: the first replaces what is held, a later one goes behind it. */
  const read = (folder: string, search: string, after: string | undefined): void => {
    listing += 1;
    const n = listing;
    show({ ...shown, browse: { ...(after === undefined ? { ...shown.browse, items: [], next: null } : shown.browse), folder, search, loading: true, problem: null } });
    calls.folder(folder, search === "" ? null : search, after, limits().entries).then(
      (got) => {
        if (n !== listing) return;
        const held = after === undefined ? [] : shown.browse.items;
        show({ ...shown, browse: { folder, search, items: [...held, ...got.items], next: got.next, loading: false, problem: null, levels: got.levels, stopped: got.stopped } });
      },
      (error: unknown) => {
        if (n === listing) show({ ...shown, browse: { ...shown.browse, loading: false, problem: errorWords(error) } });
      },
    );
  };
  const readSuggestions = (): void => {
    calls.suggestions().then(
      (got) => show({ ...shown, suggestions: { ...shown.suggestions, list: got.suggestions, problem: null } }),
      (error: unknown) => show({ ...shown, suggestions: { ...shown.suggestions, problem: errorWords(error) } }),
    );
  };
  const readAgents = (): void => {
    // The definitions of each level the view holds, merged by name: the shipped and the global level keep theirs in `.agents`, a character's and a chat's in `agents`. A chat's two stand only with a chat open; one with no folder yet is read as empty.
    const levels = ["@shipped/.agents", "@global/.agents", ...(calls.chat === null ? [] : ["@character/agents", "agents"])];
    Promise.all(levels.map((folder) => calls.folder(folder, null, undefined, 1000).then((got) => got.items, () => [] as TreeListed[]))).then((lists) => {
      const names = lists.flat().flatMap((item) => (item.entry?.item?.startsWith("agents/") === true ? [item.entry.item.slice("agents/".length)] : []));
      show({ ...shown, agents: [...new Set(names)].sort() });
    });
  };
  /** Reads a folder opened in place: its first page, or the page after `after`. What it held stays while it is read. */
  const readTree = (path: string, after: string | undefined): void => {
    const held = shown.tree[path];
    show({ ...shown, tree: { ...shown.tree, [path]: { items: held?.items ?? [], next: held?.next ?? null, loading: true, problem: null } } });
    calls.folder(path, null, after, limits().entries).then(
      (got) => {
        const now = shown.tree[path];
        if (now === undefined) return;
        show({ ...shown, tree: { ...shown.tree, [path]: { items: after === undefined ? got.items : [...now.items, ...got.items], next: got.next, loading: false, problem: null } } });
      },
      (error: unknown) => {
        const now = shown.tree[path];
        if (now !== undefined) show({ ...shown, tree: { ...shown.tree, [path]: { ...now, loading: false, problem: errorWords(error) } } });
      },
    );
  };
  const readPins = (): void => {
    show({ ...shown, pins: { list: shown.pins?.list ?? null, problem: null } });
    calls.pins().then(
      (got) => show({ ...shown, pins: { list: got.pins, problem: null } }),
      (error: unknown) => show({ ...shown, pins: { list: shown.pins?.list ?? null, problem: errorWords(error) } }),
    );
  };
  const readVersioned = (): void => {
    show({ ...shown, versioned: { files: shown.versioned?.files ?? null, problem: null, open: shown.versioned?.open ?? null } });
    calls.allVersions().then(
      (got) => show({ ...shown, versioned: { ...(shown.versioned ?? { open: null }), files: got.files, problem: null } }),
      (error: unknown) => show({ ...shown, versioned: { ...(shown.versioned ?? { files: null, open: null }), problem: errorWords(error) } }),
    );
  };
  const updates = (next: Partial<UpdatesShown>): void => show({ ...shown, updates: { ...shown.updates, ...next } });
  const readUpdates = (): void => {
    updates({ loading: true, problem: null });
    calls.updates().then(
      (got) => updates({ files: got.files, settledSince: got.done, moveProblems: got.moveProblems, settings: got.settings, loading: false, problem: null }),
      (error: unknown) => updates({ loading: false, problem: errorWords(error) }),
    );
    calls.splits?.().then(
      (got) => updates({ splits: got.splits }),
      () => undefined,
    );
  };
  const refresh = (): void => {
    read(shown.browse.folder, shown.browse.search, undefined);
    readSuggestions();
    for (const path of Object.keys(shown.tree)) readTree(path, undefined);
    if (shown.pins !== null) readPins();
    if (shown.versioned !== null) readVersioned();
    if (shown.updates.files !== null) readUpdates();
  };
  /** Reads the next piece of the tab's file and puts it behind what is read; whether it was read. */
  const pieceOf = async (id: number): Promise<boolean> => {
    const now = tabOf(id);
    if (now === undefined || now.file === null || now.piece || now.file.more !== true) return false;
    const from = now.file.to ?? 0;
    change(id, () => ({ piece: true }));
    try {
      const next = await calls.read(now.path, from, limits().bytes);
      change(id, (held) => {
        const file = held.file === null ? next : { ...held.file, text: held.file.text + next.text, to: next.to, more: next.more };
        // Nothing of his is in the editor before the file has been read to its end: it is shown read only until then.
        return { piece: false, file, draft: { ...held.draft, text: file.text }, saved: file.text, revision: held.revision + 1 };
      });
      return true;
    } catch (error) {
      change(id, () => ({ piece: false, problem: errorWords(error) }));
      return false;
    }
  };
  const changeable = (file: TreeFileReply): boolean => file.editable || file.level === "shipped";
  /** The pieces of a file he can change are read on until the file is whole, so that the editor holds all of it. */
  const readOn = async (id: number): Promise<void> => {
    for (let held = tabOf(id)?.file; held != null && held.more === true && changeable(held); held = tabOf(id)?.file) if (!(await pieceOf(id))) return;
  };
  const openFile = (path: string, folder: boolean): void => {
    if (folder && folderOf(path) !== shown.browse.folder && shown.browse.search === "") read(folderOf(path), "", undefined);
    const held = shown.tabs.find((t) => t.path === path);
    if (held !== undefined) {
      show({ ...shown, active: path, refusal: null });
      return;
    }
    tabs += 1;
    const id = tabs;
    // Saving writes a file at its own level unless another is chosen, and a shipped file as yours.
    const level = entryOf(shown.browse, path)?.level ?? (path.startsWith("@shipped/") ? "shipped" : path.startsWith("@global/") ? "global" : path.startsWith("@character/") ? "character" : "chat");
    const fresh: OpenFile = { id, path, file: null, piece: false, problem: null, mode: "read", draft: { text: "", level: level === "shipped" ? "global" : level }, saved: "", hash: null, revision: 0, conflict: null, compare: null, versions: null, diff: null, settling: null };
    show({ ...shown, tabs: [...shown.tabs, fresh], active: path, refusal: null });
    calls.read(path, 0, limits().bytes).then(
      (file) => {
        change(id, (now) => ({ file, draft: { ...now.draft, text: file.text }, saved: file.text, hash: file.hash, revision: now.revision + 1 }));
        void readOn(id);
      },
      (error: unknown) => change(id, () => ({ problem: errorWords(error) })),
    );
  };
  /** Asks RPE for a change; once it is made, `after`, and the listing and suggestions read again. A refusal is kept in RPE's words, under what it was asked for. */
  const ask = <T,>(at: "file" | "make" | number, run: () => Promise<T>, after: (answer: T) => void): void => {
    show({ ...shown, busy: true, refusal: null });
    run().then(
      (answer) => {
        show({ ...shown, busy: false });
        after(answer);
        refresh();
      },
      (error: unknown) => show({ ...shown, busy: false, refusal: { at, words: errorWords(error) } }),
    );
  };
  const suggestions = (next: Partial<SuggestionsShown>): void => show({ ...shown, suggestions: { ...shown.suggestions, ...next } });
  /** Writes `text` as the tab's file at its level; what was written is read again for its hash, and for a shipped file's save, the path it now has. */
  const saveTab = (id: number, text: string, expect: string | undefined): void => {
    const tab = tabOf(id);
    if (tab === undefined) return;
    show({ ...shown, busy: true, refusal: null });
    const { settling } = tab;
    // A merge he settled is written by the route of the updates, which keeps that he settled it; any other text by the save.
    const written =
      settling === null
        ? calls.save(tab.path, tab.draft.level, text, expect).then((answer) => answer.file?.path ?? tab.path)
        : calls.applyUpdate(settling.file, settling.carry ? "carry" : "text", expect, text).then((answer) => {
            const file = shown.updates.files?.find((f) => updateKey(f) === updateKey(settling.file));
            if (file !== undefined && answer.did !== "none") updates({ done: { ...shown.updates.done, [updateKey(file)]: { file, did: answer.did, version: answer.version } } });
            // A moved file's copy settled is written at its new name: the tab follows it there.
            return answer.did === "carried" ? (answer.to ?? answer.path) : answer.path;
          });
    written.then(
      (path) => {
        show({ ...shown, busy: false });
        change(id, () => ({ path, saved: text, conflict: null, compare: null, versions: null, mode: "read", settling: null }));
        calls.read(path, 0, limits().bytes).then(
          (file) => change(id, () => ({ file: { ...file, text, more: false }, hash: file.hash, problem: null })),
          () => change(id, () => ({ hash: null })),
        );
        refresh();
      },
      (error: unknown) => {
        // A file that changed since it was read (409 with its hash now; null where it is gone): nothing was written; the file as it is now is read, to be shown beside his text.
        if (error instanceof RpeError && error.status === 409 && "hash" in error.fields) {
          const theirs = typeof error.fields.hash === "string" ? error.fields.hash : null;
          show({ ...shown, busy: false });
          change(id, () => ({ conflict: { hash: theirs, text: null, problem: null }, compare: null }));
          if (theirs !== null) {
            readWhole(calls, tab.path, limits().bytes).then(
              (now) => change(id, (held) => ({ conflict: held.conflict === null ? null : { ...held.conflict, text: now }, compare: { kind: "conflict", label: "The file as it is now", text: now, problem: null } })),
              (failed: unknown) => change(id, (held) => ({ conflict: held.conflict === null ? null : { ...held.conflict, problem: errorWords(failed) } })),
            );
          }
          return;
        }
        show({ ...shown, busy: false, refusal: { at: "file", words: errorWords(error) } });
      },
    );
  };
  const comparing = (id: number, kind: Compared["kind"], label: string, text: () => Promise<string>): void => {
    change(id, () => ({ compare: { kind, label, text: null, problem: null } }));
    const settled = (next: Compared): void => change(id, (held) => (held.compare?.kind === kind && held.compare.label === label ? { compare: next } : {}));
    text().then(
      (got) => settled({ kind, label, text: got, problem: null }),
      (error: unknown) => settled({ kind, label, text: null, problem: errorWords(error) }),
    );
  };
  const fileOf = (key: string): FileUpdate | undefined => shown.updates.files?.find((f) => updateKey(f) === key);
  const refuse = (key: string, error: unknown): void => {
    const partway = partwayOf(error);
    updates({ busy: shown.updates.busy.filter((k) => k !== key), refused: { ...shown.updates.refused, [key]: errorWords(error) }, ...(partway === null ? {} : { partway: { ...shown.updates.partway, [key]: partway } }) });
  };
  /** Says, under a file's row, that it is open here with text not saved, and whether it is: no update is brought into such a file, nor is it taken away, under his hands. */
  const heldOpen = (file: Pick<FileUpdate, "chat" | "path" | "level" | "chats">): boolean => {
    const held = inViewOf(file, calls.chat) && shown.tabs.some((t) => t.path === file.path && unsaved(t));
    if (held) refuse(updateKey(file), new Error(`${file.path} is open with changes you have not saved: save them or close it first.`));
    return held;
  };
  /** A tab of a file of this view whose text RPE has just changed or taken away, where it holds nothing unsaved: read again where it stands, or closed. */
  const reread = (file: Pick<FileUpdate, "path" | "level" | "chats">, gone: boolean): void => {
    const tab = shown.tabs.find((t) => t.path === file.path);
    if (tab === undefined || unsaved(tab) || !inViewOf(file, calls.chat)) return;
    const was = shown.active;
    drop(tab.path);
    if (gone) return;
    openFile(file.path, false);
    show({ ...shown, active: was });
  };
  /** Does `how` with the update of each of `files`, one after another; each row then says what was done, and the list is read again. */
  const applying = async (files: readonly FileUpdate[], how: (file: FileUpdate) => UpdatePress): Promise<void> => {
    const keys = files.map(updateKey);
    updates({ busy: [...shown.updates.busy, ...keys], refused: Object.fromEntries(Object.entries(shown.updates.refused).filter(([key]) => !keys.includes(key))) });
    for (const file of files) {
      const key = updateKey(file);
      try {
        const got = await calls.applyUpdate(file, how(file), file.hash);
        const busy = shown.updates.busy.filter((k) => k !== key);
        // A merge RPE finds places to settle in, though the list said it had none: nothing was written, and the list read again says so.
        if (got.did === "none") updates({ busy });
        else {
          updates({ busy, done: { ...shown.updates.done, [key]: { file, did: got.did, version: got.version } } });
          if (got.did !== "kept") reread(file, got.did === "shipped" || got.did === "carried");
        }
      } catch (error) {
        refuse(key, error);
      }
    }
    refresh();
  };
  /** Carries the settings of each of `configs` that name moved files to the new names, one after another; each row then says so, and the list is read again. */
  const carrying = async (configs: readonly MovedSettings[]): Promise<void> => {
    const keys = configs.map(updateKey);
    updates({ busy: [...shown.updates.busy, ...keys] });
    for (const config of configs) {
      const key = updateKey(config);
      try {
        const got = await calls.applyUpdate(config, "carry", config.hash);
        updates({ busy: shown.updates.busy.filter((k) => k !== key), settingsDone: { ...shown.updates.settingsDone, [key]: { settings: config, version: got.version } } });
        reread(config, false);
      } catch (error) {
        refuse(key, error);
      }
    }
    refresh();
  };
  /** Opens a file of this view with an update's merge to settle: the merged text in the editor, each place marked, and his file as it is beside it. */
  const settle = (file: FileUpdate, carry: boolean): void => {
    const key = updateKey(file);
    if (!inViewOf(file, calls.chat)) return elsewhere(file);
    updates({ busy: [...shown.updates.busy, key] });
    Promise.all([calls.updateOf(file), readWhole(calls, file.path, limits().bytes)]).then(([got, mine]) => {
      const now = got.files[0];
      const merged = now?.merged ?? null;
      if (now === undefined || merged === null) return refuse(key, new Error("RPE offers no merge for this file now: read the list again."));
      tabs += 1;
      const at: UpdateAt = { chat: file.chat, path: file.path, level: file.level };
      const tab: OpenFile = {
        id: tabs,
        path: file.path,
        file: { path: file.path, level: file.level, kind: "yours", bytes: new TextEncoder().encode(mine).length, hash: now.hash, editable: true, text: mine, more: false },
        piece: false,
        problem: null,
        mode: "read",
        draft: { text: merged.text, level: file.level },
        saved: mine,
        hash: now.hash,
        revision: 1,
        conflict: null,
        compare: { kind: "settle", label: "Your file as it is now", text: mine, problem: null },
        versions: null,
        diff: null,
        settling: { file: at, places: merged.conflicts.length, carry },
      };
      show({ ...shown, tabs: [...shown.tabs.filter((t) => t.path !== file.path), tab], active: file.path, refusal: null, updates: { ...shown.updates, viewing: false, busy: shown.updates.busy.filter((k) => k !== key) } });
      if (folderOf(file.path) !== shown.browse.folder && shown.browse.search === "") read(folderOf(file.path), "", undefined);
    }, (error: unknown) => refuse(key, error));
  };
  read(start.search === undefined ? start.folder : "", start.search ?? "", undefined);
  readSuggestions();
  readAgents();
  calls.bodyLimit().then((limit) => show({ ...shown, uploadLimit: limit }));
  if (start.updates === true) updates({ viewing: true });
  readUpdates();
  if (start.file !== null) openFile(start.file, false);
  const active = (): OpenFile | null => shown.open;
  /** The folder, a search or a file takes the list's place. */
  const leaveList = (): void => {
    if (shown.updates.viewing) updates({ viewing: false });
  };
  return {
    folder(folder) {
      leaveList();
      read(folder, "", undefined);
    },
    search(words) {
      leaveList();
      read(words === "" ? shown.browse.folder : "", words, undefined);
    },
    more() {
      const { next, folder, search, loading } = shown.browse;
      if (next !== null && !loading) read(folder, search, next);
    },
    open(path) {
      leaveList();
      openFile(path, true);
    },
    select: (path) => show({ ...shown, active: path, refusal: null, updates: { ...shown.updates, viewing: false } }),
    close: () => show({ ...shown, active: null, refusal: null }),
    closeTab(path) {
      const tab = shown.tabs.find((t) => t.path === path);
      if (tab !== undefined && unsaved(tab)) show({ ...shown, closing: path });
      else drop(path);
    },
    discard() {
      if (shown.closing !== null) drop(shown.closing);
    },
    keepOpen: () => show({ ...shown, closing: null }),
    piece() {
      const now = active();
      if (now !== null) void pieceOf(now.id);
    },
    mode(mode) {
      const now = active();
      if (now !== null) change(now.id, () => ({ mode }));
      show({ ...shown, refusal: null });
    },
    draft(draft) {
      const now = active();
      if (now !== null) change(now.id, () => ({ draft }));
    },
    save() {
      const now = active();
      if (now !== null) saveTab(now.id, now.draft.text, now.hash ?? undefined);
    },
    keepMine() {
      const now = active();
      if (now?.conflict != null) saveTab(now.id, now.draft.text, now.conflict.hash ?? undefined);
    },
    takeTheirs() {
      const now = active();
      const theirs = now?.conflict;
      if (now === null || theirs === null || theirs === undefined || theirs.text === null) return;
      const text = theirs.text;
      change(now.id, (held) => ({ draft: { ...held.draft, text }, saved: text, hash: theirs.hash, revision: held.revision + 1, conflict: null, compare: null }));
    },
    remove() {
      const now = active();
      if (now === null) return;
      ask("file", () => calls.remove(now.path), () => drop(now.path));
    },
    removeFolder(path, contents) {
      show({ ...shown, busy: true, refusal: null, deleting: null });
      calls.remove(path, contents).then(
        () => {
          show({ ...shown, busy: false });
          refresh();
        },
        (error: unknown) => {
          // A folder that holds something is asked about, in what RPE says it holds; any other refusal is kept in its words.
          if (error instanceof RpeError && error.status === 409) show({ ...shown, busy: false, deleting: { path, words: errorWords(error) } });
          else show({ ...shown, busy: false, refusal: { at: "make", words: errorWords(error) } });
        },
      );
    },
    keepFolder() {
      show({ ...shown, deleting: null });
    },
    switchName(path, level, off) {
      ask("file", () => calls.switchName(path, level, off), () => undefined);
    },
    pin(path, level, agents, pinned) {
      ask(
        "file",
        async () => {
          for (const agent of agents) await calls.pin(path, level, agent, pinned);
        },
        () => {
          if (pinned) show({ ...shown, pinning: { ...shown.pinning, agents: [], typed: "" } });
        },
      );
    },
    pinning(next) {
      show({ ...shown, pinning: next });
    },
    diff() {
      const now = active();
      if (now === null) return;
      change(now.id, () => ({ diff: { answer: null, problem: null } }));
      calls.diff(now.path).then(
        (answer) => change(now.id, () => ({ diff: { answer, problem: null } })),
        (error: unknown) => change(now.id, () => ({ diff: { answer: null, problem: errorWords(error) } })),
      );
    },
    compareShipped() {
      const now = active();
      const shipped = now === null ? undefined : entryOf(shown.browse, now.path)?.shipped;
      if (now === null || shipped === undefined || shipped === null) return;
      comparing(now.id, "shipped", "The shipped file", () => readWhole(calls, shipped, limits().bytes));
    },
    compareUpdate(at) {
      const now = active();
      if (now === null) return;
      const label = `The shipped file as the update of ${when(at)} left it`;
      comparing(now.id, "update", label, async () => {
        const answer = now.diff?.answer ?? (await calls.diff(now.path));
        const update = (answer.updates ?? (answer.update === null ? [] : [answer.update])).find((u) => u.at === at);
        if (update === undefined) throw new Error("That update is not among the changes read.");
        return afterOf(update.lines);
      });
    },
    compareVersion(at) {
      const now = active();
      if (now === null) return;
      comparing(now.id, "version", `Saved on ${when(at)}`, async () => (await calls.version(now.path, at)).version?.text ?? Promise.reject(new Error("RPE no longer keeps that version.")));
    },
    compareOff() {
      const now = active();
      if (now !== null) change(now.id, () => ({ compare: null }));
    },
    versions() {
      const now = active();
      if (now === null) return;
      change(now.id, () => ({ versions: { list: null, gone: false, problem: null } }));
      calls.versions(now.path).then(
        (got) => change(now.id, () => ({ versions: { list: got.versions, gone: got.gone, problem: null } })),
        (error: unknown) => change(now.id, () => ({ versions: { list: null, gone: false, problem: errorWords(error) } })),
      );
    },
    restore(at) {
      const now = active();
      if (now === null) return;
      calls.version(now.path, at).then(
        (got) => {
          const text = got.version?.text;
          if (text === undefined) return change(now.id, () => ({ compare: { kind: "version", label: `Saved on ${when(at)}`, text: null, problem: "RPE no longer keeps that version." } }));
          // The version is the editor's text, then saved as a new save of the file.
          change(now.id, (held) => ({ draft: { ...held.draft, text }, revision: held.revision + 1, compare: null }));
          saveTab(now.id, text, tabOf(now.id)?.hash ?? undefined);
        },
        (error: unknown) => change(now.id, () => ({ compare: { kind: "version", label: `Saved on ${when(at)}`, text: null, problem: errorWords(error) } })),
      );
    },
    edit(id) {
      const s = id === null ? undefined : shown.suggestions.list?.find((one) => one.id === id);
      suggestions({ editing: s === undefined ? null : { id: s.id, text: s.text } });
    },
    editText(text) {
      const editing = shown.suggestions.editing;
      if (editing !== null) suggestions({ editing: { ...editing, text } });
    },
    level(id, level) {
      suggestions({ levels: { ...shown.suggestions.levels, [id]: level } });
    },
    accept(id) {
      const s = shown.suggestions.list?.find((one) => one.id === id);
      if (s === undefined) return;
      const editing = shown.suggestions.editing;
      const text = editing !== null && editing.id === id ? editing.text : null;
      ask(
        id,
        () => calls.accept(id, shown.suggestions.levels[id] ?? suggestedLevel(s.path, s.level), text),
        () => suggestions({ editing: null }),
      );
    },
    dismiss(id) {
      ask(id, () => calls.dismiss(id), () => undefined);
    },
    stack(agent) {
      const asking: StackShown = { agent, parts: null, handed: null, problem: null };
      show({ ...shown, stack: asking });
      // Only the stack asked for last is shown.
      const answered = (stack: StackShown): void => {
        if (shown.stack === asking) show({ ...shown, stack });
      };
      calls.stack(agent).then(
        (got) => answered({ agent, parts: got.parts, handed: got.handed, problem: null }),
        (error: unknown) => answered({ agent, parts: null, handed: null, problem: errorWords(error) }),
      );
    },
    applyNow() {
      show({ ...shown, apply: { busy: true, note: null, problem: null } });
      calls.applyNow().then(
        (got) => show({ ...shown, apply: { busy: false, note: got.note, problem: null } }),
        (error: unknown) => show({ ...shown, apply: { busy: false, note: null, problem: errorWords(error) } }),
      );
    },
    makeFolder(path) {
      ask("make", () => calls.makeFolder(path), () => undefined);
    },
    make(path, level, shippedPath) {
      // A new file starts blank, or from the shipped default of its name, which it then replaces.
      const start = shippedPath === null ? Promise.resolve("") : readWhole(calls, shippedPath, limits().bytes).catch(() => "");
      ask("make", () => start.then((text) => calls.save(path, level, text)), (made) => openFile(made.file?.path ?? path, true));
    },
    move(from, to) {
      // A file of his that is open under its old name is open again under the new.
      ask("make", () => calls.move(from, to), (moved) => (shown.tabs.some((t) => t.path === from) ? (drop(from), openFile(moved.path, false)) : undefined));
    },
    copy(from, to) {
      ask("make", () => calls.copy(from, to), () => undefined);
    },
    act: (acting) => show({ ...shown, acting }),
    expand(path) {
      if (shown.tree[path] !== undefined) {
        const { [path]: _shut, ...rest } = shown.tree;
        show({ ...shown, tree: rest });
      } else readTree(path, undefined);
    },
    expandMore(path) {
      const now = shown.tree[path];
      if (now !== undefined && now.next !== null && !now.loading) readTree(path, now.next);
    },
    removeFile(path, dropVersions) {
      ask("make", () => calls.remove(path, false, dropVersions), () => (shown.tabs.some((t) => t.path === path) ? drop(path) : undefined));
    },
    upload(path, level, text) {
      // A file past what one request may carry is not sent: the size is the body's own (the text as JSON, as the page writes it).
      const size = bodySize(level, text, calls.chat);
      const limit = shown.uploadLimit;
      if (limit !== null && size > limit) {
        show({ ...shown, refusal: { at: "make", words: `${path} is ${bytesWords(size)} as RPE is sent it, more than the ${bytesWords(limit)} a request may carry (the setting server.maxBodyBytes). Nothing was uploaded.` } });
        return;
      }
      ask("make", () => calls.save(path, level, text), (made) => openFile(made.file?.path ?? path, true));
    },
    download(path) {
      calls.raw(path).then(
        (text) => deliver(path.slice(path.lastIndexOf("/") + 1), text),
        (error: unknown) => show({ ...shown, refusal: { at: "make", words: errorWords(error) } }),
      );
    },
    readPins,
    readVersioned,
    openVersions(path) {
      const held = shown.versioned ?? { files: null, problem: null, open: null };
      if (path === null) {
        show({ ...shown, versioned: { ...held, open: null } });
        return;
      }
      show({ ...shown, versioned: { ...held, open: { path, list: null, gone: false, problem: null, read: null } } });
      const settle = (next: Partial<NonNullable<VersionedShown["open"]>>): void => {
        const now = shown.versioned;
        if (now?.open?.path === path) show({ ...shown, versioned: { ...now, open: { ...now.open, ...next } } });
      };
      calls.versions(path).then(
        (got) => settle({ list: got.versions, gone: got.gone }),
        (error: unknown) => settle({ problem: errorWords(error) }),
      );
    },
    readVersion(at) {
      const path = shown.versioned?.open?.path;
      if (path === undefined) return;
      calls.version(path, at).then(
        (got) => {
          const now = shown.versioned;
          if (now?.open?.path === path && got.version !== null) show({ ...shown, versioned: { ...now, open: { ...now.open, read: { at, text: got.version.text } } } });
        },
        (error: unknown) => {
          const now = shown.versioned;
          if (now?.open?.path === path) show({ ...shown, versioned: { ...now, open: { ...now.open, problem: errorWords(error) } } });
        },
      );
    },
    restoreVersion(at) {
      const path = shown.versioned?.open?.path;
      if (path === undefined) return;
      // A deleted file comes back as the file it was at that time, its name and its level as they were.
      ask(
        "make",
        async () => {
          const got = await calls.version(path, at);
          if (got.version === null) throw new Error("RPE no longer keeps that version.");
          return calls.save(path, suggestedLevel(path), got.version.text);
        },
        (made) => openFile(made.file?.path ?? path, true),
      );
    },
    readUpdates,
    viewUpdates(viewing) {
      // The list stands where the folder does: the tabs stay open, and none is shown over it.
      show({ ...shown, active: viewing ? null : shown.active, updates: { ...shown.updates, viewing } });
      if (viewing && shown.updates.files === null && !shown.updates.loading) readUpdates();
    },
    updateLines(key) {
      if (shown.updates.open?.key === key) return updates({ open: null });
      const file = fileOf(key);
      if (file === undefined) return;
      updates({ open: { key, lines: null, problem: null } });
      const read = (next: { lines: DiffRow[] | null; problem: string | null }): void => {
        if (shown.updates.open?.key === key) updates({ open: { key, ...next } });
      };
      calls.updateOf(file).then(
        (got) => read(got.files[0]?.lines === undefined ? { lines: null, problem: "Nothing waits for this file now: read the list again." } : { lines: got.files[0].lines, problem: null }),
        (error: unknown) => read({ lines: null, problem: errorWords(error) }),
      );
    },
    applyUpdate(key, how) {
      const named = shown.updates.settings.find((c) => updateKey(c) === key);
      if (named !== undefined) {
        if (how === "carry" && !shown.updates.busy.includes(key) && !heldOpen(named)) void carrying([named]);
        return;
      }
      const file = fileOf(key);
      if (file === undefined || shown.updates.busy.includes(key) || (how !== "keep" && heldOpen(file))) return;
      // Places both changed are his to settle, in the editor; everything else is done at the press.
      if ((how === "merge" || how === "carry") && !file.untouched && file.merge !== null && !file.merge.clean) settle(file, how === "carry");
      else void applying([file], () => how);
    },
    applyClean() {
      const clean = (shown.updates.files ?? []).filter((f) => f.settled === null && shown.updates.done[updateKey(f)] === undefined && !shown.updates.busy.includes(updateKey(f)) && appliesCleanly(f) && !heldOpen(f));
      if (clean.length > 0) void applying(clean, (f) => (f.moved === undefined ? "merge" : "carry"));
      // Settings that name moved files carry with nothing to settle: they go at the same press.
      const named = shown.updates.settings.filter((c) => shown.updates.settingsDone[updateKey(c)] === undefined && !shown.updates.busy.includes(updateKey(c)) && !heldOpen(c));
      if (named.length > 0) void carrying(named);
    },
    putBack(key) {
      const done = shown.updates.done[key];
      if (done === undefined || done.version === null || shown.updates.busy.includes(key)) return;
      updates({ busy: [...shown.updates.busy, key] });
      calls.putBack(done.file, done.version).then(
        () => {
          updates({ busy: shown.updates.busy.filter((k) => k !== key), done: { ...shown.updates.done, [key]: { file: done.file, did: "back", version: null } } });
          reread(done.file, false);
          refresh();
        },
        (error: unknown) => refuse(key, error),
      );
    },
    splitDefinition(path, level, chat, expect, carry) {
      const key = updateKey({ chat, path });
      if (calls.splitDefinition === undefined || shown.updates.busy.includes(key)) return;
      updates({ busy: [...shown.updates.busy, key], refused: Object.fromEntries(Object.entries(shown.updates.refused).filter(([k]) => k !== key)) });
      calls.splitDefinition({ chat, path, level, expect, carry }).then(
        (got) => {
          const nextBusy = shown.updates.busy.filter((k) => k !== key);
          if (got.result !== null) {
            updates({
              busy: nextBusy,
              splits: (shown.updates.splits ?? []).filter((s) => updateKey(s) !== key),
              splitsDone: { ...(shown.updates.splitsDone ?? {}), [key]: got.result },
            });
            drop(path);
            refresh();
          } else {
            updates({ busy: nextBusy });
          }
        },
        (error: unknown) => refuse(key, error),
      );
    },
    bringAllUpToDate() {
      if (calls.applyAll === undefined || shown.updates.applyAll?.busy) return;
      updates({ applyAll: { busy: true, result: null, problem: null } });
      calls.applyAll(false).then(
        (result) => {
          updates({ applyAll: { busy: false, result, problem: null } });
          refresh();
        },
        (error: unknown) => updates({ applyAll: { busy: false, result: null, problem: errorWords(error) } }),
      );
    },
    leaveSettling() {
      const now = active();
      if (now !== null && now.settling !== null) change(now.id, (held) => ({ draft: { ...held.draft, text: held.saved }, revision: held.revision + 1, compare: null, settling: null }));
    },
    refresh,
    stop() {
      alive = false;
    },
  };
}
