// The file tree's settings (plan §5.2, §5.5, Appendix D.1): each of its limits, and which files are in
// force, as a config file writes them. The tree reads its limits at each use, through the one reader of
// the config levels (`src/app/config-read.ts`), so a change holds from the next use on. The files'
// keys (`stack.off`, `stack.layered`, `stack.added`, `stack.instructions`, `stack.pins`) are the files layer's: RPH reads them as
// it loads guidance for a turn, and they are declared here so the Settings page shows and writes them
// at each level, in their own shapes.
//
// The tree also says where the config files of a chat's levels are (`levelFiles`, `sharedLevels`), and
// makes the reader the composition hands every area (`treeReader`).

import { statSync } from "node:fs";
import { join } from "node:path";
import type { Log } from "rp-harness/contracts";
import { type ConfigRead, diskTextsNow, type LevelFile, type LevelText, readConfig, type SettingsReader } from "../app/config-read";
import { readText } from "../app/disk";
import type { Declared, NumberSettings, Setting } from "../app/setting-list";
import type { ChatFolders } from "./chats";
import { FILE_KEYS } from "./layout";
import { type ChatLocation, levelBase, locate, treeLayers, viewPath } from "./view";

/** Every limit of the tree, each a setting with this default. */
export const TREE_DEFAULTS = Object.freeze({
  /** How many of a chat's newest turn folders are kept whole (plan §5.5, Appendix D.1). */
  turnFolders: 50,
  /** The most hits a find gives when its query names no number: a listing, a glob or a grep, an agent's or RPH's own. */
  findLimit: 200,
  /** Files larger than this many bytes are passed over by a grep. */
  grepBytes: 1024 * 1024,
  /** A grep hit's line is cut to this many UTF-16 code units, and a grep tests no more of a line than that. */
  grepLineChars: 1000,
  /** A grep stops once it has run this many milliseconds, with the hits it found by then: a pattern can take long on long lines. */
  grepMs: 2000,
  /** The most line pairs a difference the Files page shows compares one by one; past it, the changed middle is shown removed, then added whole. */
  diffCells: 4_000_000,
  /** How many note files each of the Storage page's lists gives when the page names no number. */
  notesListed: 20,
  /** The most note files each of those lists gives. */
  notesMost: 200,
  /** The longest id that names a folder: a session's, a turn's. RPE's own are 36 (a UUID), so it takes no less. */
  idChars: 128,
  /** Files and folders one page of the Files page's listing holds when it names no number (plan §5, §14). */
  listPage: 200,
  /** The most one page of that listing holds. */
  listMost: 1000,
  /** Lines of a file the Files page reads when it names none. */
  readLines: 500,
  /** The most suggestions of a chat open at once (plan §5.1): a new one past it is not kept. */
  suggestionsOpenMost: 50,
  /** How many decided suggestions of a chat are kept. */
  suggestionsDecidedKept: 500,
  /** Chats the Storage page lists in one page. */
  chatsListed: 50,
  /** Hours between checks of the kept sizes against the disk. */
  recheckHours: 6,
  /** How many files' running hash, size and lines RPE keeps in hand, those it touched last (each a few hundred bytes), so an append costs only what it appends. */
  hashStates: 256,
  /** How much of a shipped text a copy of the user's must still be, in hundredths, for a merge of an update into it to be offered (D58). */
  updateAlike: 50,
});

export type TreeSettings = { -readonly [K in keyof typeof TREE_DEFAULTS]: number };

/** Each of the tree's limits as a config file writes it, read at every level, at each use. */
export const TREE_SETTING_DEFS = {
  turnFolders: {
    key: "retention.turnFolders",
    default: TREE_DEFAULTS.turnFolders,
    takes: { type: "whole", least: 0 },
    perConnection: false,
    name: "Turn folders kept whole",
    about: "How many of a chat's newest turn folders keep everything; each older one keeps its turn.json, output, transcripts and trace.jsonl. The next turn's prompt is compared over the folders kept.",
    effect: "use",
    row: "Turn folders kept whole",
  },
  findLimit: { key: "files.findHits", default: TREE_DEFAULTS.findLimit, takes: { type: "whole", least: 1 }, perConnection: false, name: "Hits a find gives", about: "The most files a listing, a glob or a grep of the agents' files gives when it asks for no number.", effect: "use" },
  grepBytes: { key: "files.grepBytes", default: TREE_DEFAULTS.grepBytes, takes: { type: "whole", least: 0 }, perConnection: false, name: "Largest file a grep reads", about: "Bytes past which a file is passed over by a grep of the agents' files.", effect: "use" },
  grepLineChars: { key: "files.grepLineChars", default: TREE_DEFAULTS.grepLineChars, takes: { type: "whole", least: 1 }, perConnection: false, name: "Line a grep tests", about: "Characters of a line a grep tests and shows of a hit; the rest of the line is cut.", effect: "use" },
  grepMs: { key: "files.grepMs", default: TREE_DEFAULTS.grepMs, takes: { type: "whole", least: 1 }, perConnection: false, name: "Time a grep runs", about: "Milliseconds a grep runs before it stops with the hits it has found.", effect: "use" },
  diffCells: { key: "files.diffCells", default: TREE_DEFAULTS.diffCells, takes: { type: "whole", least: 0 }, perConnection: false, name: "Lines a difference compares", about: "Line pairs the Files page's difference compares one by one; past it, the changed middle is shown removed, then added whole.", effect: "use" },
  updateAlike: {
    key: "files.updateAlike",
    default: TREE_DEFAULTS.updateAlike,
    takes: { type: "whole", least: 0 },
    advice: [{ above: 100, says: "No copy shares more than all of its lines: above 100 a merge is offered for no copy but one you never changed." }],
    perConnection: false,
    name: "Likeness a copy needs for an update to be merged into it",
    about:
      "How much of a shipped file a copy of your own must still be for RPE to offer to bring an update's changes into it by a merge: the lines the two share, in hundredths of the fewer of their lines, blank lines aside. A copy less like every text the shipped file has held is taken as written from nothing, and is offered whole: to keep, or to replace with the shipped file. 0 offers a merge for every copy.",
    effect: "use",
  },
  notesListed: { key: "notes.page", default: TREE_DEFAULTS.notesListed, takes: { type: "whole", least: 1 }, perConnection: false, name: "Notes listed", about: "Note files each of the Storage page's lists gives when the page asks for no number.", effect: "use" },
  notesMost: { key: "notes.maxPage", default: TREE_DEFAULTS.notesMost, takes: { type: "whole", least: 1 }, perConnection: false, name: "Most notes listed", about: "The most note files one of the Storage page's lists gives.", effect: "use" },
  idChars: {
    key: "files.maxIdChars",
    default: TREE_DEFAULTS.idChars,
    takes: { type: "whole", least: 1 },
    advice: [
      { below: 36, says: "RPE's own ids are 36 characters: a shorter bound refuses them, and a session's or a turn's folder cannot be named." },
      { above: 240, says: "Most disks refuse a name over 255 characters: a folder named by an id this long may not be made." },
    ],
    perConnection: false,
    name: "Longest id that names a folder",
    about: "Characters of a session's or a turn's id, which names its folder; RPE's own ids are 36, and an id is letters, digits, _ and - whatever this says.",
    effect: "use",
  },
  listPage: { key: "files.list.page", default: TREE_DEFAULTS.listPage, takes: { type: "whole", least: 1 }, perConnection: false, name: "Entries a Files page lists", about: "Files and folders the Files page lists in one page of a folder, or of a search, when it asks for no number.", effect: "use" },
  listMost: { key: "files.list.maxPage", default: TREE_DEFAULTS.listMost, takes: { type: "whole", least: 1 }, perConnection: false, name: "Most entries a Files page lists", about: "The most files and folders one page of the Files page's listing gives, whatever number it asks for.", effect: "use" },
  readLines: { key: "files.readLines", default: TREE_DEFAULTS.readLines, takes: { type: "whole", least: 1 }, perConnection: false, name: "Lines of a file read at once", about: "Lines of a file the Files page reads in one go when it names none: a long file is read a part at a time, never whole.", effect: "use" },
  suggestionsOpenMost: { key: "suggestions.maxOpen", default: TREE_DEFAULTS.suggestionsOpenMost, takes: { type: "whole", least: 0 }, perConnection: false, name: "Open suggestions kept", about: "The most suggestions of a chat that wait for you at once; past it an agent's new suggestion is not kept, and the agent is told so.", effect: "use" },
  suggestionsDecidedKept: { key: "suggestions.decidedKept", default: TREE_DEFAULTS.suggestionsDecidedKept, takes: { type: "whole", least: 0 }, perConnection: false, name: "Decided suggestions kept", about: "How many accepted and dismissed suggestions of a chat are kept, the oldest going after each decision and when the Storage page prunes them.", effect: "use" },
  chatsListed: { key: "storage.page", default: TREE_DEFAULTS.chatsListed, takes: { type: "whole", least: 1 }, perConnection: false, name: "Chats a Storage page lists", about: "Chats the Storage page lists in one page, with what each takes on the disk and in the database.", effect: "use" },
  recheckHours: { key: "storage.recheckHours", default: TREE_DEFAULTS.recheckHours, takes: { type: "whole", least: 1 }, perConnection: false, name: "Hours between checks of the kept sizes", about: "How often what each chat's folder takes, as RPE keeps it, is checked against the disk in the background, so an edit made in your own editor shows.", effect: "use" },
  hashStates: {
    key: "files.hashStatesKept",
    default: TREE_DEFAULTS.hashStates,
    takes: { type: "whole", least: 1 },
    perConnection: false,
    levels: ["shipped", "global"],
    name: "Files whose hash RPE keeps in hand",
    about: "How many files RPE keeps the running hash, size and lines of, those it touched last, a few hundred bytes each: an append to one of them, such as a session file or a transcript, costs only what it appends; a file past them is read whole once when next appended to.",
    effect: "start",
  },
} as const satisfies NumberSettings<keyof TreeSettings>;

/** A name of a file in force as the files layer reads it: an instruction file by its own name, anything else by its folder and name. */
const NAMES = { type: "texts" } as const;

/**
 * Which files are in force (plan §5.2, R-30, R-174), as the files layer reads them at each level's
 * config: RPH reads them as it loads a turn's guidance, so a change is in force from the next turn.
 */
export const FILE_SETTINGS = [
  {
    key: FILE_KEYS.off,
    default: [],
    takes: NAMES,
    perConnection: false,
    joined: true,
    name: "Files switched off",
    about: "Files switched off by name, an instruction file by its own (WORLD), anything else by its folder and name (rules/perceptions-owed); a name in any level's list is off everywhere.",
    effect: "turn",
  },
  { key: FILE_KEYS.layered, default: [], takes: NAMES, perConnection: false, joined: true, name: "Files read at every level", about: "Instruction files read at every level that has one, the farther first, in place of the nearest alone.", effect: "turn" },
  {
    key: FILE_KEYS.added,
    default: {},
    takes: { type: "table", of: NAMES },
    perConnection: false,
    name: "Files added for a situation",
    about: "For each situation of a turn (its kind, such as swipe or regenerate; what happened since, such as an edit or a delete; or one RPE names, such as group), the instruction files added to its briefing beside TURN.md; a nearer level's entry for a situation replaces the farther one's. A workflow names its own situations in its header and needs no entry here.",
    effect: "turn",
  },
  {
    key: FILE_KEYS.instructions,
    default: [],
    takes: { type: "table", of: NAMES, whole: true },
    perConnection: false,
    joined: true,
    name: "Files added to stacks",
    about: "Files added to the stack of every agent that reads instruction files, or, as a table, to each named agent's alone; every level's list applies.",
    effect: "turn",
  },
  {
    key: FILE_KEYS.pins,
    default: [],
    takes: {
      type: "records",
      fields: [
        { name: "file", takes: { type: "text" }, about: "The file, by its path in the chat's view." },
        { name: "agent", takes: { type: "text" }, about: "The agent it is pinned for, by its definition's name." },
      ],
    },
    perConnection: false,
    joined: true,
    name: "Pinned files",
    about: "Files handed whole to an agent at the start of each of its runs, each a file and the agent it is pinned for; every level's list applies.",
    effect: "turn",
  },
] as const satisfies readonly Setting[];

/** How many turns back the versions of notes are kept (plan §3.2 P10: a swipe, delete or branch rewinds notes wherever it reaches); none keeps all. */
export const NOTE_VERSIONS = {
  key: "notes.versionsKept",
  default: null,
  takes: { type: "whole", least: 1 },
  orNone: true,
  none: "all of them",
  perConnection: false,
  name: "Turns back note versions are kept",
  about: "How many turns back the versions of notes an agent wrote are kept. Past it, the versions of a turn that far back on every path that reaches it are folded into the notes as they stand and let go, after each turn and when the Storage page prunes them; a swipe or a branch reaching further back leaves the notes as they stand. Empty keeps every version.",
  effect: "use",
} as const satisfies Setting;

/** The levels every chat shares: what spans chats, or the tree's folders of no chat, is set there alone. */
const SHARED = ["shipped", "global"] as const;

/**
 * What is kept of the tree beyond its turn folders (item 10): closed sessions, files of the lasting workspace, and the sessions of jobs
 * of no chat. Each keeps everything as shipped (none); a number is what a prune by the setting, Tidy now and the tidy by itself keep.
 */
export const RETENTION_SETTING_DEFS = {
  closedSessions: {
    key: "retention.closedSessions",
    default: null,
    takes: { type: "whole", least: 0 },
    orNone: true,
    none: "all of them",
    perConnection: false,
    name: "Closed sessions kept",
    about:
      "How many of a chat's closed sessions are kept, the newest closed first; a prune by it removes each older one's folder whole (its database, its cache, its scratch, its turn folders, or an earlier build's session file). Never an open session, one still at work, the one the chat's newest scene is in, nor any while a turn of the chat goes on. Empty keeps them all.",
    effect: "use",
  },
  workspaceDays: {
    key: "retention.workspaceDays",
    default: null,
    takes: { type: "whole", least: 1 },
    orNone: true,
    none: "kept for good",
    perConnection: false,
    name: "Days a workspace file is kept untouched",
    about: "Files of a chat's lasting workspace (workspace/) that nobody has written for this many days are listed and go at a prune by it. The notes (persistent-workspace/) are never pruned. Empty keeps every workspace file for good.",
    effect: "use",
  },
  jobSessionsDays: {
    key: "retention.jobSessionsDays",
    default: null,
    takes: { type: "whole", least: 0 },
    orNone: true,
    none: "kept for good",
    perConnection: false,
    levels: SHARED,
    name: "Days the sessions of jobs of no chat are kept",
    about: "The session folders of your jobs of no chat (files/jobs/sessions/: Build's model jobs and others), each with its database, go at a prune by it once their job ended this many days ago. Never one whose job is waiting, running or asking. Their notes are never pruned. Empty keeps them for good.",
    effect: "use",
  },
} as const satisfies Readonly<Record<string, Setting>>;

/** The tidy of the tree (item 10): every kind pruned by its own setting in one plan, on his press, or by itself where he switched it on. */
export const TIDY_SETTING_DEFS = {
  auto: {
    key: "storage.tidy.auto",
    default: false,
    takes: { type: "yesNo" },
    perConnection: false,
    levels: SHARED,
    name: "Tidy by itself",
    about: "Whether RPE tidies the tree by itself after a turn's reply has landed, once Hours between tidies have passed: every kind as its setting keeps it, exactly as Tidy now on the Storage page would, never a chat with a turn going on. Off as shipped: nothing is removed but on your press.",
    effect: "use",
  },
  everyHours: {
    key: "storage.tidy.everyHours",
    default: 24,
    takes: { type: "whole", least: 0 },
    perConnection: false,
    levels: SHARED,
    name: "Hours between tidies",
    about: "Hours the tidy by itself waits after its last run before it runs again at a turn's end; 0 tidies after every turn.",
    effect: "use",
  },
  emptyFolders: {
    key: "storage.tidy.emptyFolders",
    default: true,
    takes: { type: "yesNo" },
    perConnection: false,
    levels: SHARED,
    name: "Tidy removes empty folders",
    about: "Whether a tidy removes the empty folders RPE does not draw: a pruned turn's working folders, an emptied session's or turn's folder. Never a folder the layout makes with a chat or the tree, nor any of a session open or at work.",
    effect: "use",
  },
} as const satisfies Readonly<Record<string, Setting>>;

/** How many earlier versions of each of the user's own files are kept (plan §5.2: a save through the Files routes keeps the text before it); `~` keeps all of them, 0 none. */
export const FILE_VERSIONS = {
  key: "files.versionsKept",
  default: 20,
  takes: { type: "whole", least: 0 },
  orNone: true,
  none: "all of them",
  perConnection: false,
  name: "Earlier versions of a file kept",
  about: "How many earlier versions of each of your own files RPE keeps: each save through the Files page keeps the text the file held before it, and a delete keeps its last text. Past the number, the oldest of that file go. 0 keeps none; empty keeps every version. A deleted file's versions stay, and are listed by its name, until you delete them.",
  effect: "use",
} as const satisfies Setting;

/** The chat's setting of how many earlier versions of each of the user's files are kept; null for all of them. */
export async function fileVersionsKeptOf(loc: ChatLocation, log: Log | null = null): Promise<number | null> {
  return readConfig(await levelTexts(loc), log, TREE_SETTINGS).value(FILE_VERSIONS) as number | null;
}

/** Every setting the tree declares, as a config file writes it. */
export const TREE_SETTINGS: readonly Setting[] = [...Object.values(TREE_SETTING_DEFS), ...FILE_SETTINGS, NOTE_VERSIONS, FILE_VERSIONS, ...Object.values(RETENTION_SETTING_DEFS), ...Object.values(TIDY_SETTING_DEFS)];

/** What the tree keeps beyond its turn folders, and how it tidies, as one level's view reads them: a number, or null for none (all kept). */
export interface KeepSettings {
  closedSessions: number | null;
  workspaceDays: number | null;
  jobSessionsDays: number | null;
  tidy: { auto: boolean; everyHours: number; emptyFolders: boolean };
}

/** The keep settings as a chat's levels set them (the shared levels' alone, for a location of no chat). */
export async function keepSettingsOf(loc: ChatLocation, log: Log | null = null): Promise<KeepSettings> {
  const read = readConfig(await levelTexts(loc), log, TREE_SETTINGS);
  const n = (def: Setting): number | null => read.value(def) as number | null;
  return {
    closedSessions: n(RETENTION_SETTING_DEFS.closedSessions),
    workspaceDays: n(RETENTION_SETTING_DEFS.workspaceDays),
    jobSessionsDays: n(RETENTION_SETTING_DEFS.jobSessionsDays),
    tidy: { auto: read.value(TIDY_SETTING_DEFS.auto) === true, everyHours: read.value(TIDY_SETTING_DEFS.everyHours) as number, emptyFolders: read.value(TIDY_SETTING_DEFS.emptyFolders) === true },
  };
}

/** Where the config files of a chat's levels are on disk, farthest first; a level the chat has no folder for yet is left out. */
export function levelFiles(loc: ChatLocation): LevelFile[] {
  return treeLayers().flatMap((layer) => {
    const base = levelBase(loc, layer.level);
    return layer.config === undefined || base === null ? [] : [{ level: layer.level, file: `${layer.mount}${layer.config}`, disk: join(loc.files, ...base, layer.config) }];
  });
}

/** The config files of the levels every chat shares, the shipped one and the user's own. */
export function sharedLevels(files: string): LevelFile[] {
  return levelFiles({ files, character: null, chat: null });
}

/** The texts of a chat's levels' config files as the agents' view holds them: a file the view refuses (a link) holds nothing. */
export async function levelTexts(loc: ChatLocation): Promise<LevelText[]> {
  const out: LevelText[] = [];
  for (const layer of treeLayers()) {
    if (layer.config === undefined) continue;
    const view = viewPath(layer.level, [layer.config]);
    const lookup = await locate(loc, view);
    if (lookup.ok && lookup.at.disk === null) continue;
    const text = lookup.ok && lookup.at.is === "file" && lookup.at.disk !== null ? await readText(lookup.at.disk) : null;
    out.push({ level: layer.level, file: view, text });
  }
  return out;
}

/** The tree's limits for a chat, as its levels' config files set them over the defaults; `log` hears of what is passed over. */
export async function treeSettingsOf(loc: ChatLocation, log: Log | null = null): Promise<TreeSettings> {
  return readConfig(await levelTexts(loc), log, TREE_SETTINGS).numbers(TREE_SETTING_DEFS);
}

/** The chat's setting of how many turns back note versions are kept; null for all of them. */
export async function versionsKeptOf(loc: ChatLocation, log: Log | null = null): Promise<number | null> {
  return readConfig(await levelTexts(loc), log, TREE_SETTINGS).value(NOTE_VERSIONS) as number | null;
}

/** What the reader the composition hands every area reads by. */
export interface TreeReaderDeps {
  /** The tree's folder. */
  files(): string;
  /** A chat's folders; null for a chat not placed yet. */
  folders(user: string, chat: string): ChatFolders | null | Promise<ChatFolders | null>;
  log(): Log;
  /** Every setting of the registry: the short forms a section may hold. */
  known(): readonly Declared[];
}

/** What a file on disk is now, to tell whether it changed since it was read: its inode, size and time of change; "-" where there is none. */
function stampOf(disk: string): string {
  try {
    const s = statSync(disk, { bigint: true });
    return `${s.ino}:${s.size}:${s.mtimeNs}:${s.ctimeNs}`;
  } catch {
    return "-";
  }
}

/**
 * The one reader of the config levels, over the tree's levels: a chat's as they stand now, or those
 * every chat shares. The shared levels are read for parts that ask at every use, some many times a
 * second, so their read is kept until one of their files changes on disk: a change holds from the
 * next use on, as for every other read.
 */
export function treeReader(deps: TreeReaderDeps): SettingsReader {
  let shared: { stamp: string; read: ConfigRead } | null = null;
  return {
    read: async (user: string, chat: string | null): Promise<ConfigRead> => {
      const folders = chat === null ? null : await deps.folders(user, chat);
      return readConfig(await levelTexts({ files: deps.files(), character: folders?.character ?? null, chat: folders?.chat ?? null }), deps.log(), deps.known());
    },
    shared: (): ConfigRead => {
      const files = sharedLevels(deps.files());
      const stamp = files.map((f) => `${f.disk}=${stampOf(f.disk)}`).join("\n");
      if (shared?.stamp !== stamp) shared = { stamp, read: readConfig(diskTextsNow(files), deps.log(), deps.known()) };
      return shared.read;
    },
  };
}
