// What the Files page holds and does over RPE's routes (plan §5, §14): the tree read like a filesystem, a
// folder at a time and a page at a time, with a search across every level; a file opened in pieces; and every
// change the page makes to one (saved at a level, deleted or reset, switched off and on, compared with the
// default), with the agents' suggestions and an agent's stack. The page shows what RPE answers, in its
// words: what RPH does with a file is RPH's own list, never worked out here from names.

import type { LayerLevel, ApplyNowReply, DiffRow, FilePinAsk, FileSwitchAsk, FilePins, FileVersionRow, FileVersionsReply, FileWrittenReply, StackReply, SuggestionAcceptedReply, SuggestionDismissedReply, SuggestionsReply, SuggestionShown, TreeDiffReply, TreeFileReply, TreeFileRow, TreeListed, TreeListedReply, VersionedFilesReply } from "../../../shared/api";
import { RpeError, type RpeClient } from "../../client";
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
  kind: "shipped" | "update" | "version" | "conflict";
  label: string;
  /** The other text; null while it is read. */
  text: string | null;
  problem: string | null;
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
  /** The pin form: the agent chosen or typed, and the level of the config that holds the pin (null: the default for the chat). */
  pinning: { agent: string; level: "global" | "chat" | null };
}

export const NO_BROWSE: BrowseShown = { folder: "", search: "", items: [], next: null, loading: true, problem: null, levels: [], stopped: null };
export const NO_APPLY: ApplyShown = { busy: false, note: null, problem: null };
export const NO_FILES: FilesShown = { browse: NO_BROWSE, tabs: [], active: null, open: null, closing: null, tree: {}, acting: null, pins: null, versioned: null, uploadLimit: null, suggestions: { list: null, problem: null, editing: null, levels: {} }, agents: null, stack: null, apply: NO_APPLY, busy: false, refusal: null, deleting: null, pinning: { agent: "", level: null } };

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
  /** Pins the file for an agent at a level, or takes the pin away. */
  pin(path: string, level: FilePinAsk["level"], agent: string, pinned: boolean): void;
  /** What the pin form holds: the agent chosen or typed, and the level (null: this chat's, or his own with none open). */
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
 * left, or moved to another chat).
 */
export function filesControl(calls: FilesCalls, limits: () => FilesLimits, onChange: (shown: FilesShown) => void, start: { folder: string; file: string | null; search?: string } = { folder: "", file: null }, deliver: (name: string, text: string) => void = () => undefined): FilesControl {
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
  const refresh = (): void => {
    read(shown.browse.folder, shown.browse.search, undefined);
    readSuggestions();
    for (const path of Object.keys(shown.tree)) readTree(path, undefined);
    if (shown.pins !== null) readPins();
    if (shown.versioned !== null) readVersioned();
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
    const fresh: OpenFile = { id, path, file: null, piece: false, problem: null, mode: "read", draft: { text: "", level: level === "shipped" ? "global" : level }, saved: "", hash: null, revision: 0, conflict: null, compare: null, versions: null, diff: null };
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
    calls.save(tab.path, tab.draft.level, text, expect).then(
      (answer) => {
        show({ ...shown, busy: false });
        const path = answer.file?.path ?? tab.path;
        change(id, () => ({ path, saved: text, conflict: null, compare: null, versions: null, mode: "read" }));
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
  read(start.search === undefined ? start.folder : "", start.search ?? "", undefined);
  readSuggestions();
  readAgents();
  calls.bodyLimit().then((limit) => show({ ...shown, uploadLimit: limit }));
  if (start.file !== null) openFile(start.file, false);
  const active = (): OpenFile | null => shown.open;
  return {
    folder: (folder) => read(folder, "", undefined),
    search: (words) => read(words === "" ? shown.browse.folder : "", words, undefined),
    more() {
      const { next, folder, search, loading } = shown.browse;
      if (next !== null && !loading) read(folder, search, next);
    },
    open: (path) => openFile(path, true),
    select: (path) => show({ ...shown, active: path, refusal: null }),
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
    pin(path, level, agent, pinned) {
      ask(
        "file",
        () => calls.pin(path, level, agent, pinned),
        () => {
          if (pinned) show({ ...shown, pinning: { ...shown.pinning, agent: "" } });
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
    refresh,
    stop() {
      alive = false;
    },
  };
}
