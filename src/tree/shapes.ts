// What the Files and Storage pages' routes take and answer (plan §5, §14), declared field by field and
// held to the tree's own types, so that the pages' types and the API reference say what a page sends and
// is sent, and a change to one stops this compiling until the declaration says the same.

import type { CompactView, FileKind, PartPreview, RuleView, StackPart } from "../shared/host-contracts";
import type { GuidanceKind } from "rp-harness/contracts";
import { agentRef, type Exactly, type Holds, hookEvent, type Infer, layerLevel, seatUnkept, shape } from "../app";
import type { TreeFileEntry, TreeFileProblem } from "./catalog";
import type { DiffLine } from "./defaults";
import type { Listed, ListedPage } from "./listing";
import type { MergeConflict } from "./merge";
import type { StorageKind, StorageKinds } from "./kinds";
import type { PruneItem, PruneSpared, PruneWhat } from "./prune";
import type { TidyRun } from "./tidy";
import type { Pruned } from "./retention";
import type { ChatDatabaseKept, ChatKeeping, EarlierStoreKept, StandingKept, WindowKept } from "./keeping";
import type { ChatStorage, NoteFile, NoteFiles, TreeStorage } from "./storage";
import type { SuggestionState, TreeSuggestion } from "./suggestions";
import type { MovesProblem } from "./moves";
import type { ApplyAllItem, ApplyAllResult } from "./service";
import type { SplitOverrideChoice, WholeFileSplitPreview, WholeFileSplitResult } from "./split";
import type { FileUpdate, MovedSettings, SettledFile, UpdateDid, UpdateHow } from "./updates";
import type { FileVersionRow } from "./versions";

const T = shape.text();
const N = shape.number();
const field = shape.field;
const opt = shape.optional;
const nullable = shape.nullable;

const fileKind = shape.named("TreeFileKind", "What a file of the tree is: one the user writes, a note an agent keeps, or one RPE makes again.", shape.oneOf("yours", "notes", "generated"));
type KindMirrored = Holds<Exactly<Infer<typeof fileKind>, FileKind>>;

/** The chat a route names, where it names one: a chat's id; left out, none (the shipped level and the user's own). */
export const chatQuery = opt(T, "The chat whose view of the tree is read; left out, the shipped level and the user's own.");

// ---------------------------------------------------------------- files

const fileProblem = shape.named("TreeFileProblem", "One thing RPH found wrong with a file, in its own words: the line it is on where it names one, and what it says.", shape.object({ line: opt(N, "The line it is on, from 1; absent for a problem of the file as a whole."), message: T }));
type ProblemMirrored = Holds<Exactly<Infer<typeof fileProblem>, TreeFileProblem>>;

const treeFileRow = shape.named(
  "TreeFileRow",
  "One file of the agents' tree as the Files page lists it: its path in the chat's view, its level and kind, its size, whether RPH takes it, and what stands beside it at other levels.",
  shape.object({
    path: field(T, "Its path in the chat's view, as the file routes take it: `@shipped/…`, `@global/…`, `@character/…`, or below the chat's folder."),
    level: layerLevel,
    kind: fileKind,
    bytes: N,
    item: field(nullable(T), "The name RPH loads it by, and a `stack.off` list names it by; null for a file RPH does not load by its name."),
    applies: field(shape.yesNo(), "Whether RPH takes it: a named file when it is the nearest of its name, not switched off and not an example; any other file as it is."),
    replacedBy: field(nullable(T), "The nearer file of the same name taken in its place; null when none is."),
    off: field(shape.yesNo(), "Its name is in a config's `stack.off` list, which switches it off at every level."),
    offIn: field(shape.list(layerLevel), "The levels whose config's `stack.off` list names it, farthest first: switching it on at one of these takes the name out there; at any other level it changes nothing."),
    editable: field(shape.yesNo(), "Whether the user may write it where it is: never a shipped file or a generated one."),
    shipped: field(nullable(T), "The shipped file of the same name, for a file of another level that has one; null otherwise."),
    defaultChanged: field(nullable(N), "For a file of the user's in place of a shipped one: when the latest update that changed that shipped file did so, if it did since this file was last written; null otherwise."),
    defaultRemoved: opt(nullable(N), "For a file of the user's in place of a default an update has since taken away: when the update that removed it ran, if it did since this file was last written."),
    pinnedFor: opt(shape.list(shape.object({ agent: field(T, "The agent it is pinned for, by its definition's name."), level: field(layerLevel, "The level whose config's `stack.pins` list says so.") })), "The agents it is pinned for: each is handed the file whole at the start of its runs. Empty for a file pinned for none."),
    isConfig: opt(shape.yesNo(), "Whether it is a level's config file, which the Settings page edits too."),
    placeable: opt(shape.list(layerLevel), "The levels where a file of its kind and name has a place that the user may write: \"save as\" offers only those."),
    editedOn: opt(nullable(T), "For a generated file, the page where what it shows is edited, if one is; null otherwise."),
    held: opt(nullable(shape.oneOf("needs", "broken")), "Why RPH leaves it out though it is the nearest of its name and not switched off: what its `needs:` names is not in force, or its header does not parse; null when nothing does."),
    problems: opt(shape.list(fileProblem), "What RPH found wrong with it, in its own words, each with the line it is on where RPH names one."),
    joins: opt(shape.list(T), "The agents whose stacks it joins: a file `stack.instructions` names or an agent reads."),
    hooks: opt(
      shape.list(
        shape.named(
          "TreeHook",
          "A hook as a hooks file names it: its name (a `stack.off` list names it `hooks/<name>`), the moment it runs at and its command line as written; switched off, and by which levels; the nearer level's hooks file that names it in its place; whether RPH runs it; and, where RPH lists it, whether its command is switched on.",
          shape.object({ name: T, on: hookEvent, runs: T, off: shape.yesNo(), offIn: shape.list(layerLevel), replacedBy: nullable(T), applies: shape.yesNo(), state: opt(shape.oneOf("on", "waiting", "off")) }),
        ),
      ),
      "For a level's hooks file (`hooks.yml` in its hooks folder): each hook it names, as RPH's hook reader takes it.",
    ),
  }),
);
type EntryMirrored = Holds<Exactly<Infer<typeof treeFileRow>, TreeFileEntry>>;

const listedRow = shape.named(
  "TreeListed",
  "One entry of a folder, or of a search: a folder, or a file with its entry.",
  shape.object({ name: T, path: field(T, "Its path in the chat's view, as the file routes take it."), folder: shape.yesNo(), level: layerLevel, entry: field(nullable(treeFileRow), "The file as the listing shows it; null for a folder.") }),
);
type ListedMirrored = Holds<Exactly<Infer<typeof listedRow>, Listed>>;
export const treeListedReply = shape.named(
  "TreeListedReply",
  "A page of a folder of the chat's view, folders first and each by name, or of a search across every level: its entries, where the next page starts, the levels the view has, and whether a search stopped before it had looked everywhere.",
  shape.object({
    folder: field(T, "The folder listed, \"\" for the chat's own top (which holds the other levels' folders beside its files); empty for a search."),
    items: shape.list(listedRow),
    next: field(nullable(T), "Where the next page starts: send it as `after`; null at the end."),
    levels: field(shape.list(layerLevel), "The levels the view has now: a chat's and its character's once the chat has its folders."),
    stopped: field(nullable(shape.oneOf("time")), "A search that ran out of its time with the entries it had found, and did not look everywhere."),
  }),
);
type ListedPageMirrored = Holds<Exactly<Infer<typeof treeListedReply>, ListedPage>>;

export const treeListingReply = shape.named("TreeListingReply", "Every file of the chat's view of the tree; with no chat, of the shipped level and the user's own.", shape.object({ files: shape.list(treeFileRow) }));

export const treeFileReply = shape.named(
  "TreeFileReply",
  "One file of the tree, as text: the whole of a short one, and of a long one the lines or bytes asked for (the page's setting `files.readLines` of its lines when none is asked), with its size, its count of lines and the hash of the whole file, which a write names to be made only if the file is still as it was read.",
  shape.object({
    path: T,
    level: layerLevel,
    kind: fileKind,
    bytes: field(N, "The file's size in bytes."),
    hash: field(T, "The SHA-256 of the whole file, not of the part read, lower-case hex: send it as a write's `expect`."),
    editable: shape.yesNo(),
    text: field(T, "The part read, whole lines or the bytes asked for."),
    lines: opt(N, "The file's lines in all."),
    from: opt(N, "The first line the text holds; with `offset`, the first byte."),
    to: opt(N, "The last line the text holds; with `offset`, the byte after the last."),
    more: opt(shape.yesNo(), "Whether the file goes on past what was read."),
  }),
);
/** A file the Files page reads. */
export type TreeFileText = Infer<typeof treeFileReply>;

const diffRow = shape.named("DiffRow", "One line of a difference between two texts: in both, only in the second, or only in the first.", shape.object({ op: shape.oneOf("same", "added", "removed"), text: T }));
type DiffMirrored = Holds<Exactly<Infer<typeof diffRow>, DiffLine>>;

export const treeDiffReply = shape.named(
  "TreeDiffReply",
  "A file's differences: from the shipped file of its name to this one; and what the updates that changed the shipped file since this one was written changed of it, together and one by one.",
  shape.object({
    path: T,
    shipped: field(nullable(T), "The shipped file of the same name; null when there is none, or the file is the shipped one."),
    lines: field(shape.list(diffRow), "From the shipped file to this one, line by line; none without a shipped file."),
    update: field(nullable(shape.object({ at: N, lines: shape.list(diffRow) })), "Every change to the shipped file since this one was last written, as one difference: when the latest update ran, and from the shipped file as it stood when this one was written to the shipped file now."),
    updates: opt(shape.list(shape.object({ at: N, lines: shape.list(diffRow) })), "The same changes one update at a time, oldest first: when each ran, and from the shipped file before it to the shipped file after it."),
  }),
);

/** A file's differences (plan §5.4 "Defaults"). */
export type TreeFileDiff = Infer<typeof treeDiffReply>;

export const fileWriteBody = shape.named(
  "FileWriteAsk",
  "The whole text of a file, written as the user at a level (for a file of another level, the user's own file of its name there); a chat's level names the chat.",
  shape.object({
    level: layerLevel,
    chat: opt(nullable(T)),
    text: T,
    expect: opt(T, "The `hash` a read of the file gave. The write is made only if the file is still as that read found it; if it has changed since (or is gone), nothing is written and the answer is 409 with `hash`, the file's hash now (null where it is gone). Left out, the file is written whatever it holds."),
  }),
);
export const fileSwitchBody = shape.named(
  "FileSwitchAsk",
  "A file's name switched off or on again in the `stack.off` list of a level's config: the global level's, or a chat's, which names the chat.",
  shape.object({ level: shape.oneOf("global", "chat"), chat: opt(nullable(T)), off: shape.yesNo(), hook: opt(shape.text({ blank: false }), "For a hooks file: the hook of it switched, by its name.") }),
);
export const filePinBody = shape.named(
  "FilePinAsk",
  "A file pinned for an agent, or the pin taken away, in the `stack.pins` list of a level's config: the global level's, or a chat's, which names the chat.",
  shape.object({ level: shape.oneOf("global", "chat"), chat: opt(nullable(T)), agent: field(T, "The agent, by its definition's name."), pinned: shape.yesNo() }),
);
export const pinsReply = shape.named(
  "FilePins",
  "Every pin the levels' configs hold for a chat, the file and the agent each names, with whether the file is in the chat's view now and whether a definition names the agent: a pin of a file that is gone or of an agent no definition names is listed as such, never dropped.",
  shape.object({
    pins: shape.list(
      shape.object({
        file: T,
        agent: T,
        level: layerLevel,
        fileFound: field(shape.yesNo(), "Whether the file is in the chat's view."),
        agentNamed: field(nullable(shape.yesNo()), "Whether a definition names the agent; null where RPH was not asked."),
      }),
    ),
  }),
);
export const fileWrittenReply = shape.named("FileWrittenReply", "What writing a file or switching its name answers: the file as the listing now shows it.", shape.object({ file: nullable(treeFileRow) }));
export const fileRemovedReply = shape.object({
  removed: field(T, "The path of the file removed; for a shipped file, the path of the one switched off."),
  switchedOff: opt(layerLevel, "For a shipped file: the level whose `stack.off` list now names it. The file itself stays."),
});

const versionRow = shape.named(
  "FileVersionRow",
  "One earlier version of a file of the user's: when it was kept, its size and its hash.",
  shape.object({
    at: field(N, "When it was kept, epoch milliseconds: the time of the save (or the delete) that replaced it. It names the version of this file, and `at` asks for it whole."),
    bytes: field(N, "Its size in bytes."),
    hash: field(T, "Its SHA-256, lower-case hex, as a read of a file gives it."),
  }),
);
type VersionMirrored = Holds<Exactly<Infer<typeof versionRow>, FileVersionRow>>;
export const fileVersionsReply = shape.named(
  "FileVersionsReply",
  "A file's earlier versions, the newest first, each with its time, size and hash; and, when one is asked for by its time, that version whole.",
  shape.object({
    path: field(T, "The file's path in the chat's view."),
    gone: field(shape.yesNo(), "Whether the file is not there now: it was deleted, and its versions were kept."),
    versions: shape.list(versionRow),
    version: field(
      nullable(shape.named("FileVersionText", "One earlier version of a file, whole.", shape.object({ at: N, bytes: N, hash: T, text: field(T, "The file's text as it was.") }))),
      "The version `at` asked for, whole; null when none was asked for.",
    ),
  }),
);
export const versionedFilesReply = shape.named(
  "VersionedFilesReply",
  "The files of the chat's view that have earlier versions kept, by path, each with how many, when the newest was kept and whether the file is gone (deleted, its versions kept): where a deleted file's versions are found by its name.",
  shape.object({ files: shape.list(shape.object({ path: field(T, "The file's path in the chat's view."), versions: field(N, "How many versions are kept."), last: field(N, "When the newest was kept, epoch milliseconds."), gone: field(shape.yesNo(), "Whether the file is not there now.") })) }),
);

const ruleBase = shape.object({
  name: T,
  title: opt(T, "What the rule is called in a person's words, its file's title; absent where its file gives none."),
  path: T,
  level: layerLevel,
  description: T,
  agents: shape.union(shape.literal("all"), shape.list(T)),
  trigger: opt(shape.oneOf("always", "pattern", "question", "moment", "command", "interval")),
  command: opt(shape.object({ runs: T, state: shape.oneOf("on", "waiting", "off") })),
  inForce: shape.yesNo(),
  why: opt(shape.oneOf("off", "needs", "example", "broken", "judge")),
  judge: opt(shape.oneOf("part", "yes", "connection")),
  classifier: opt(shape.oneOf("part", "connection", "classifies_none", "unknown_model")),
  replaces: shape.list(shape.object({ level: layerLevel, path: T })),
  skills: opt(shape.list(T), "The skills whose whole text follows the rule's own, by name; absent where it names none."),
});
type RuleMirrored = Holds<Exactly<Infer<typeof ruleBase>, RuleView>>;
export const ruleView = shape.named("RuleView", "A rule as the Rules page lists it: where it is, whom it is for, how it is triggered, a command rule's command and where its switch stands, whether it is in force and why not, and the farther files it replaces.", ruleBase);
export const ruleSwitchBody = shape.named("RuleSwitch", "On or off, at which level, and the chat for the chat's level.", shape.object({ on: shape.yesNo(), level: shape.oneOf("chat", "global"), chat: opt(T) }));
export const ruleSwitchedReply = shape.named("RuleSwitched", "The rule as it stands after the switch.", shape.object({ rule: ruleView }));

const guidanceKind = shape.named("GuidanceKind", "A kind of guidance a folder of the tree holds: the agents' definitions, skills, rules, hooks, prompt parts, tools, workflows or profiles.", shape.oneOf("agents", "skills", "rules", "hooks", "prompts", "tools", "workflows", "profiles"));
type GuidanceMirrored = Holds<Exactly<Infer<typeof guidanceKind>, GuidanceKind>>;
export const folderBody = shape.named("FolderAsk", "A folder of the user's to make, by its path in the chat's view; a chat's level names the chat.", shape.object({ chat: opt(nullable(T)), path: T }));
export const folderMadeReply = shape.object({ path: field(T, "The path of the folder, as the view names it.") });
export const fileMoveBody = shape.named(
  "FileMoveAsk",
  "A file or folder of the user's to rename, move or copy: its path in the chat's view, and the path it goes to, which nothing stands at; a chat's level names the chat.",
  shape.object({ chat: opt(nullable(T)), from: T, to: T }),
);
export const fileMovedReply = shape.named(
  "FileMovedReply",
  "Where a file or folder went: its path, the file as the listing now shows it (none for a folder), and the kind of guidance it now is when it went into a folder of one.",
  shape.object({ path: T, file: nullable(treeFileRow), guidance: field(nullable(guidanceKind), "The kind of guidance the place is a folder of: a file moved into `rules/` is a rule; null for any other.") }),
);
export const applyBody = shape.named("ApplyNowAsk", "The chat whose open session starts its opening block afresh.", shape.object({ chat: shape.text({ blank: false }) }));
export const applyReply = shape.named(
  "ApplyNowReply",
  "What \"Apply now\" did: the session whose opening block was made afresh at the press, which the next run of each agent takes, or none when no session is open, and what that means in words.",
  shape.object({ session: nullable(T), note: T }),
);

// ---------------------------------------------------------------- updates under the user's own files

const ownLevel = shape.oneOf("global", "character", "chat");

const mergeConflict = shape.named(
  "MergeConflict",
  "One place a merge of an update into a file of the user's left for him to settle: where it is in the merged text, and his lines and the update's as they stand between its marks.",
  shape.object({
    line: field(N, "The line of its opening mark (`<<<<<<<`) in the merged text, from 1."),
    part: field(shape.oneOf("header", "body"), "Whether it is in the file's header or in its text."),
    key: opt(T, "For a key of the header: its name, a key inside a key as `skills.voice`."),
    mine: field(shape.list(T), "His lines, as they stand between the opening mark and the middle one (`=======`)."),
    theirs: field(shape.list(T), "The update's lines, as they stand between the middle mark and the closing one (`>>>>>>>`)."),
  }),
);
type ConflictMirrored = Holds<Exactly<Infer<typeof mergeConflict>, MergeConflict>>;

const mergedText = shape.named(
  "MergedText",
  "What merging an update's changes into a file of the user's comes to: the merged text, and the places left for him to settle, each marked in it.",
  shape.object({ text: field(T, "The merged text; a place left to settle holds his lines, then the update's, between marks."), conflicts: shape.list(mergeConflict) }),
);

const fileUpdate = shape.named(
  "FileUpdate",
  "One of the user's own files that stands behind the shipped file of its name: a copy made from a shipped text that updates have changed since, or taken away, so that what they brought is not in it. Which shipped text it was made from is told by its lines: the nearest of every text the shipped file has held.",
  shape.object({
    chat: field(nullable(T), "A chat whose view names the file by `path`, to send with it; null for a file of every chat."),
    chats: field(shape.list(T), "Every chat whose view holds the file: none for a file of every chat, one for a chat's own, each chat of the character for a character's."),
    path: field(T, "Its path in that chat's view, as the file routes take it."),
    level: ownLevel,
    character: field(nullable(T), "The folder of the character (or group) its level is or sits in, as the tree names it; null for a file of every chat."),
    folder: field(nullable(T), "For a chat's own file, the chat's folder as the tree names it; null otherwise."),
    shipped: field(nullable(T), "The shipped file of its name; null where an update took it away."),
    hash: field(T, "The SHA-256 of the user's file now: send it as an apply's `expect`."),
    at: field(N, "When the latest update that changed the shipped file, or took it away, came, epoch milliseconds."),
    since: field(N, "When the update came that first changed the shipped file from the text this copy was made from."),
    updates: field(N, "How many updates changed the shipped file since that text."),
    gone: field(shape.yesNo(), "An update took the shipped file away: there is nothing to merge, and taking the shipped file is taking this one away too."),
    arrived: field(shape.yesNo(), "An update brought the shipped file new under the name of this file, made before it came: there is no shipped text it was made from and nothing to merge; compare the two, take the shipped file, or keep this one."),
    untouched: field(shape.yesNo(), "The copy is byte for byte the shipped file as it was before the update of `since`: nothing in it is the user's."),
    base: field(shape.yesNo(), "Whether the copy is enough of a shipped text to have been made from it (the setting `files.updateAlike`); where it is not, no merge is offered."),
    added: field(N, "Lines the updates added to the shipped file since the text this copy was made from."),
    removed: field(N, "Lines the updates took out of it."),
    merge: field(
      nullable(
        shape.object({
          clean: field(shape.yesNo(), "Whether the update's changes go into the copy with nothing left to settle."),
          conflicts: field(N, "How many places would be left to settle."),
          same: field(shape.yesNo(), "The merge comes out the shipped file itself: applying it takes the copy away, since nothing of the user's would be left in it."),
        }),
      ),
      "What merging the updates' changes into the copy would come to; null where no merge is offered (`base` false, or `gone`). For a moved file, what merging them into the copy at its new name comes to: the shipped text it was made from, the copy, and the shipped file at the new name.",
    ),
    settled: field(nullable(N), "When the user settled it (took the update into it, or chose to keep it as it is), where no update changed the shipped file since; null while it waits."),
    moved: opt(
      shape.object({
        to: field(T, "The new place of the file at the user's own level, in that chat's view; where that level has no place for it, the shipped file at the new name."),
        shipped: field(T, "The shipped file at the new name."),
        taken: field(shape.yesNo(), "A file or folder of the user's own stands at the new place already: the copy is not carried over it."),
        placed: field(shape.yesNo(), "Whether the user's level has a place for a file of the new name: where it has none, the copy cannot be carried at that level."),
        configs: field(
          shape.list(shape.object({ level: layerLevel, key: shape.oneOf("stack.off", "stack.pins"), entry: T, to: field(T, "What carrying writes in its place: the new name, or for a pin the file at the new place.") })),
          "Each entry of his own config at the copy's level that names the old item: the level whose config holds it, the key, the entry as written, and what carrying writes in its place.",
        ),
        readBy: field(shape.list(T), "The agents whose stacks the copy joins where it stands, as RPH says: what keeping it where it is keeps it for. None where nothing reads it there."),
        blocked: field(nullable(T), "Why carrying cannot be done now, in RPE's words: the names of his config that carrying would write cannot be written as the config stands (a list that is not a plain list, a layout RPE cannot change without losing his comments). Nothing is carried until he mends it; null where carrying can be done."),
      }),
      "Where an update took the shipped file away and the shippers' moves lists move it to a new name: the new place, and what carrying the copy there would take with it. Carrying writes the merge at the new place, carries his config's names, and takes the copy away where it stood, its text kept as an earlier version.",
    ),
    splitInto: opt(shape.list(T), "Where the shippers' moves lists split the shipped file into others: the shipped files its parts went to. Said, never carried."),
    lines: opt(shape.list(diffRow), "Asked for one file: what the updates changed of the shipped file, line by line, from the text the copy was made from to the shipped file now (for a moved file, to the shipped file at the new name)."),
    merged: opt(nullable(mergedText), "Asked for one file: the merged text, with the places left to settle marked; null where no merge is offered."),
  }),
);
type UpdateMirrored = Holds<Exactly<Infer<typeof fileUpdate>, FileUpdate>>;

/** What the route that lists the updates takes: a chat, and for one file alone its path (and the level his file of that name is at). */
export const fileUpdatesQuery = {
  chat: opt(T, "The chat whose levels are read beside the user's own: its own and its character's. Left out, the levels of every chat."),
  path: opt(T, "One file alone, by its path in the chat's view: answered with what the updates changed line by line and what a merge would come to."),
  level: opt(ownLevel, "With `path`: the level the user's own file of that name is at, where the path names another level's file of the name (the shipped one's)."),
};
const settledFile = shape.named(
  "SettledFile",
  "A file of the user's whose update he settled since the last update (took it into his file, kept his as it is, or wrote it as he settled it), as RPE keeps it: where it is, and when. One that is gone since is not listed.",
  shape.object({
    path: field(T, "Its path in the view of the chat that holds it, as the file routes take it."),
    level: ownLevel,
    chat: field(nullable(T), "A chat whose view names the file by `path`; null for a file of every chat."),
    chats: field(shape.list(T), "Every chat whose view holds the file: none for a file of every chat."),
    character: field(nullable(T), "The folder of the character (or group) its level is or sits in; null for a file of every chat."),
    folder: field(nullable(T), "For a chat's own file, the chat's folder; null otherwise."),
    at: field(N, "When he settled it, epoch milliseconds."),
  }),
);
type SettledMirrored = Holds<Exactly<Infer<typeof settledFile>, SettledFile>>;

const moveProblem = shape.named(
  "MoveProblem",
  "An entry of the shippers' moves lists that is offered nothing, and why: the list does not read (`unread`), an entry is not of the list's shape (`malformed`), a `from` is named twice (`twice`), a chain of moves comes back on itself (`loop`), or the shipped level does not hold the file a move ends at (`missing`).",
  shape.object({
    list: field(T, "The list, by its path below the shipped level (`moves/rpe.yml`)."),
    from: field(nullable(T), "The entry's `from`; null for the list as a whole."),
    kind: shape.oneOf("unread", "malformed", "twice", "loop", "missing"),
    detail: field(nullable(T), "For `unread`, the parser's words; for `missing`, the file the move ends at; for `malformed` of the list's `moves` or `splits`, that key; null otherwise."),
  }),
);
type MoveProblemMirrored = Holds<Exactly<Infer<typeof moveProblem>, MovesProblem>>;

const movedSettings = shape.named(
  "MovedSettings",
  "One of the user's configs whose settings name shipped files the shippers' moves lists moved: until he carries them, those settings no longer reach the files under their new names. Carrying them (an apply of the config's path with `carry`) writes each new name in place of the old in one write, the config's old text kept as an earlier version.",
  shape.object({
    chat: field(nullable(T), "A chat whose view names the config by `path`, to send with it; null for the global level's."),
    chats: field(shape.list(T), "Every chat whose view holds the config: none for the global level's, one for a chat's, each chat of the character for a character's."),
    path: field(T, "The config's path in that chat's view."),
    level: ownLevel,
    character: field(nullable(T), "The folder of the character (or group) its level is or sits in; null for the global level's."),
    folder: field(nullable(T), "For a chat's config, the chat's folder; null otherwise."),
    hash: field(T, "The SHA-256 of the config now: send it as an apply's `expect`."),
    names: field(
      shape.list(
        shape.object({
          key: shape.oneOf("stack.off", "stack.pins"),
          entry: field(T, "The entry as written."),
          to: field(T, "What carrying writes in its place: the new name, or for a pin the file at the new place."),
          from: field(T, "The shipped file the entry names, which moved."),
          moved: field(T, "The shipped file it moved to."),
        }),
      ),
      "Each setting of the config that names a moved file.",
    ),
  }),
);
type SettingsMirrored = Holds<Exactly<Infer<typeof movedSettings>, MovedSettings>>;

export const fileUpdatesReply = shape.named(
  "FileUpdatesReply",
  "The user's own files that stand behind the shipped files of their names, those he settled among them, how many wait, what he settled since the last update, and what of the shippers' moves lists is offered nothing.",
  shape.object({
    waiting: field(N, "How many of them wait: are not settled."),
    files: shape.list(fileUpdate),
    done: field(shape.list(settledFile), "Every file whose update he settled since the last update that changed a shipped file, oldest first, whether or not it still stands behind; none where one file alone was asked for."),
    settings: field(shape.list(movedSettings), "Each config of the user's, at his global level and the levels read, whose settings name shipped files that moved, waiting to be carried to the new names; with `path` naming a config, that one."),
    moveProblems: field(shape.list(moveProblem), "Each entry of the shippers' moves lists (`@shipped/moves/*.yml`) that is offered nothing, with why: a copy of the file it names is listed as its shipped file being taken away, with nothing to carry it to."),
  }),
);
/** A file of the user's that stands behind the shipped file of its name, as the Files page lists it. */
export type FileUpdateRow = Infer<typeof fileUpdate>;

const updateHow = shape.named(
  "FileUpdateHow",
  "What is done with an update that waits for a file of the user's: `merge` brings its changes into his file, `shipped` takes his file away so the shipped one is taken, `keep` leaves his as it is, `text` writes a text he settled by hand, `carry` takes a moved file's copy to its new name with the update's changes merged in.",
  shape.oneOf("merge", "shipped", "keep", "text", "carry"),
);
type HowMirrored = Holds<Exactly<Infer<typeof updateHow>, UpdateHow>>;
const updateDid = shape.oneOf("merged", "shipped", "kept", "written", "carried", "none");
type DidMirrored = Holds<Exactly<Infer<typeof updateDid>, UpdateDid>>;

export const fileUpdateApplyBody = shape.named(
  "FileUpdateApplyAsk",
  "One of the user's own files that stands behind the shipped file of its name, and what to do with the update that waits for it.",
  shape.object({
    chat: opt(nullable(T), "The chat whose view names the file; none for a file of every chat."),
    path: field(T, "The file's path in that view, as the list gives it; with `carry`, a config's path to carry its settings that name moved files."),
    level: opt(ownLevel, "The level the user's own file is at, where `path` names another level's file of its name; left out, the file at `path` itself."),
    how: updateHow,
    expect: opt(T, "The `hash` the list gave for the file. Nothing is written or removed unless the file is still as it was then: if it has changed since (or is gone), the answer is 409 with `hash`, the file's hash now (null where it is gone). Left out, the file as this call reads it."),
    text: opt(T, "With `text`: the whole text to write, the merge as he settled it. With `carry`: the whole text to write at the new name, as he settled it; left out, the merge."),
  }),
);
export const fileUpdateAppliedReply = shape.named(
  "FileUpdateApplied",
  "What was done with an update that waited for a file of the user's, and how the file stands after it.",
  shape.object({
    path: T,
    level: ownLevel,
    chat: field(nullable(T), "A chat whose view names the file; null for a file of every chat."),
    did: field(
      updateDid,
      "`merged`: the file was written with the update's changes brought into it. `shipped`: the file was taken away and the shipped one is in force (also where a merge came out the shipped file itself, or the copy was never changed; for a moved file, the shipped file at the new name, `to`). `kept`: the file stands as it was, and the update is settled for it. `written`: the text sent was written. `carried`: a moved file's copy was written at its new name (`to`) with the update's changes, its config names carried, and the copy taken away where it stood. `none`: the merge left places to settle, so nothing was written and `merged` holds the text with them marked.",
    ),
    hash: field(nullable(T), "The file's hash now (for `carried`, the file at the new name's); null where it was taken away."),
    gone: field(shape.yesNo(), "Whether an update took away the shipped file this one stood in place of: where it did, no file of the name is in force once this one is taken away."),
    version: field(nullable(N), "The earlier version that keeps the file's text as it was before this (its time, as the versions route names it), where this replaced or removed that text; null otherwise."),
    file: field(nullable(treeFileRow), "The file as the listing now shows it (for `carried`, the file at the new name); null where it was taken away."),
    merged: field(nullable(mergedText), "For `none`: the merged text with the places to settle marked; null otherwise."),
    to: opt(T, "For a moved file carried or taken away: where the file in force now is, the user's at the new name (`carried`) or the shipped one there (`shipped`)."),
    names: opt(N, "For a moved file carried or taken away: how many entries of the user's config at its level that named the old item now name the new one. For a config's settings carried: how many were."),
    config: opt(T, "For a moved file carried or taken away: the config whose names of the old file were carried to the new one, where any were."),
  }),
);

// ---------------------------------------------------------------- whole-file definition splits & apply-all

const splitOverrideChoice = shape.named(
  "SplitOverrideChoice",
  "One header line of a whole-file definition overridden by a profile or a connection's effort setting in some chat: carried only on the user's explicit choice, warning that as a key it stands over both.",
  shape.object({
    key: shape.oneOf("connection", "effort"),
    field: shape.oneOf("model", "effort"),
    value: T,
    chats: shape.list(T),
    by: shape.oneOf("profile", "connection-effort", "both"),
    warning: T,
  }),
);
type SplitOverrideMirrored = Holds<Exactly<Infer<typeof splitOverrideChoice>, SplitOverrideChoice>>;

const wholeFileSplitPreview = shape.named(
  "WholeFileSplitPreview",
  "One whole-file agent definition from an earlier build at a user's level, with what \"Split into its own files\" would carry and what it would leave.",
  shape.object({
    chat: nullable(T),
    chats: shape.list(T),
    path: T,
    level: ownLevel,
    character: nullable(T),
    folder: nullable(T),
    name: T,
    targetName: T,
    hash: T,
    known: shape.yesNo(),
    shippedExists: shape.yesNo(),
    clean: shape.yesNo(),
    carry: shape.list(T),
    leave: shape.list(T),
    overridden: shape.list(splitOverrideChoice),
    orderChanges: shape.list(T),
    bodyDiffers: shape.yesNo(),
    shippedParts: shape.list(T),
    summary: T,
    speaks: opt(shape.list(T)),
    starts: opt(shape.list(T)),
  }),
);
type SplitPreviewMirrored = Holds<Exactly<Infer<typeof wholeFileSplitPreview>, WholeFileSplitPreview>>;

const wholeFileSplitResult = shape.named(
  "WholeFileSplitResult",
  "What splitting a whole-file definition into its own folder wrote, what it removed, and the version keeping the removed file.",
  shape.object({
    path: T,
    level: ownLevel,
    chat: nullable(T),
    name: T,
    targetName: T,
    written: shape.list(T),
    removed: T,
    version: nullable(N),
    bodyKept: shape.yesNo(),
    shippedParts: shape.list(T),
    carried: shape.list(T),
    left: shape.list(T),
    overridden: shape.list(splitOverrideChoice),
  }),
);
type SplitResultMirrored = Holds<Exactly<Infer<typeof wholeFileSplitResult>, WholeFileSplitResult>>;

export const fileSplitsQuery = {
  chat: opt(T, "The chat whose levels are read beside the user's own; left out, every chat."),
  path: opt(T, "One whole-file definition alone, by its path in the chat's view."),
  level: opt(ownLevel, "The level the whole-file definition stands at."),
};

export const fileSplitsReply = shape.named(
  "FileSplitsReply",
  "Every whole-file definition from an earlier build at a user's level, with what splitting each would carry and leave.",
  shape.object({ splits: shape.list(wholeFileSplitPreview) }),
);

export const fileSplitBody = shape.named(
  "FileSplitAsk",
  "Splits a whole-file agent definition from an earlier build into its own folder at its level, or previews it without writing.",
  shape.object({
    chat: opt(nullable(T)),
    path: T,
    level: opt(ownLevel),
    expect: opt(T),
    carry: opt(shape.list(T)),
    carryOverridden: opt(shape.yesNo()),
    preview: opt(shape.yesNo()),
  }),
);

export const fileSplitReply = shape.named(
  "FileSplitReply",
  "The split preview and, when applied (not preview), what was written and removed.",
  shape.object({ preview: wholeFileSplitPreview, result: nullable(wholeFileSplitResult) }),
);

const applyAllItem = shape.named(
  "ApplyAllItem",
  "One waiting update, moved-settings carry, or whole-file split handled or left by \"Bring all up to date\".",
  shape.object({
    kind: shape.oneOf("update", "settings", "split"),
    path: T,
    level: ownLevel,
    chat: nullable(T),
    did: opt(T),
    reason: opt(T),
  }),
);
type ApplyAllItemMirrored = Holds<Exactly<Infer<typeof applyAllItem>, ApplyAllItem>>;

export const fileUpdatesApplyAllBody = shape.named(
  "FileUpdatesApplyAllAsk",
  "Applies every clean waiting file update and every clean whole-file split (or previews them without writing).",
  shape.object({
    chat: opt(nullable(T)),
    preview: opt(shape.yesNo()),
  }),
);

export const fileUpdatesApplyAllReply = shape.named(
  "FileUpdatesApplyAllReply",
  "What \"Bring all up to date\" applied (or would apply) cleanly, and what was left for manual choice.",
  shape.object({
    preview: shape.yesNo(),
    applied: shape.list(applyAllItem),
    remaining: shape.list(applyAllItem),
  }),
);
type ApplyAllResultMirrored = Holds<Exactly<Infer<typeof fileUpdatesApplyAllReply>, ApplyAllResult>>;

// ---------------------------------------------------------------- suggestions

export const suggestionState = shape.named("SuggestionStatus", "Where an agent's suggestion stands: waiting on the user, accepted, or dismissed.", shape.oneOf("open", "accepted", "dismissed"));
type StateMirrored = Holds<Exactly<Infer<typeof suggestionState>, SuggestionState>>;

const suggestionFields = {
  id: N,
  chat: T,
  turn: field(nullable(shape.turnId()), "The turn it was filed in; null for one filed outside a turn."),
  agent: agentRef,
  path: field(T, "The file it would change, as the agent named it in the chat's view."),
  text: field(T, "The proposed text, whole."),
  reason: T,
  at: N,
  state: suggestionState,
  decided: field(nullable(N), "When the user accepted or dismissed it; null while open."),
} as const;
const suggestionRow = shape.named("SuggestionRow", "An agent's suggestion for a file: the file as the agent named it in the chat's view, the text proposed whole, and why.", shape.object(suggestionFields));
type SuggestionMirrored = Holds<Exactly<Infer<typeof suggestionRow>, TreeSuggestion>>;

const suggestionShown = shape.named(
  "SuggestionShown",
  "A suggestion with what it would change: from the file as it is now to the text proposed.",
  shape.object({
    ...suggestionFields,
    lines: shape.list(diffRow),
    level: opt(layerLevel, "The level accepting it writes at when no level is named: its file's own, or for a shipped file the chat's."),
    levels: opt(shape.list(layerLevel), "The levels that have a place for its file, any of which accepting it may name."),
  }),
);
/** An agent's suggestion as the Files page shows it: with the difference from its file as it is now to the text proposed. */
export type TreeSuggestionView = Infer<typeof suggestionShown>;
export const suggestionsReply = shape.named("SuggestionsReply", "A chat's suggestions (every chat's when none is named), newest first.", shape.object({ suggestions: shape.list(suggestionShown) }));
export const suggestionAcceptBody = shape.named(
  "SuggestionAcceptAsk",
  "The text as accepted, when it was edited, and the level it is written at (absent: the file's own).",
  shape.object({ text: opt(nullable(T)), level: opt(layerLevel) }),
);
export const suggestionAcceptedReply = shape.named("SuggestionAcceptedReply", "A suggestion accepted: it as it now stands, and the file as the listing now shows it.", shape.object({ suggestion: nullable(suggestionRow), file: nullable(treeFileRow) }));
export const suggestionDismissedReply = shape.named("SuggestionDismissedReply", "A suggestion dismissed: it as it now stands.", shape.object({ suggestion: nullable(suggestionRow) }));

// ---------------------------------------------------------------- storage

const chatStorageRow = shape.named(
  "ChatStorageRow",
  "What a chat's folder takes in all, and by area: its notes, its lasting workspace, its turn folders (its turns' shared windows with them), its sessions' own files, its standing sessions' own files, its scenes' and its own shared windows, and the rest of its files.",
  shape.object({
    chat: T,
    folder: field(T, "Its folder below the tree's `chats/`."),
    bytes: N,
    areas: shape.object({ notes: N, workspace: N, turns: N, sessions: N, standing: field(N, "Its standing sessions' databases and their other files, their turns' and scenes' windows apart."), windows: field(N, "Its scenes' shared windows and its own."), files: N }),
    deleted: opt(nullable(N), "When RPE heard that Lumiverse deleted the chat, epoch milliseconds; its sessions' files are gone, and its other files, its standing sessions and its shared windows stay until he prunes them."),
    rows: opt(N, "What the chat's rows take of the database, by the length of its rows in every table that carries the chat."),
    measured: opt(nullable(N), "When the sizes were last checked against the disk, epoch milliseconds; null for a chat not measured yet, whose sizes are then none and come at the next read."),
  }),
);
type ChatStorageMirrored = Holds<Exactly<Infer<typeof chatStorageRow>, ChatStorage>>;

export const storageReply = shape.named(
  "StorageReply",
  "A page of chats, each with what its folder takes by area and what its rows take of the database; the user's own level, its notes and the shipped level; and RPE's database file, with its write-ahead log and what no chat's rows take of it.",
  shape.object({
    chats: shape.list(chatStorageRow),
    next: opt(nullable(T), "The chat after which the next page starts: send it as `after`; null at the end."),
    global: field(N, "The user's own level, the chats' folders, the shipped level and its notes apart."),
    globalNotes: field(N, "The global level's notes, which every chat's agents read."),
    shipped: N,
    database: field(N, "RPE's database file, with its write-ahead log."),
    rest: opt(N, "What the database takes beyond the chats' rows: the installation's own tables, and what no chat owns. The chats' rows and this add up to the database."),
  }),
);
type StorageMirrored = Holds<Exactly<Infer<typeof storageReply>, TreeStorage>>;

const noteRow = shape.named(
  "NoteRow",
  "A note file of a chat: its path in the chat's view, its size now (0 for one no longer there), and how many times agents wrote it in turns.",
  shape.object({ path: T, bytes: N, writes: N }),
);
type NoteMirrored = Holds<Exactly<Infer<typeof noteRow>, NoteFile>>;
export const notesReply = shape.named("NotesReply", "A chat's largest notes, and those agents rewrote most.", shape.object({ largest: shape.list(noteRow), rewritten: shape.list(noteRow) }));
type NotesMirrored = Holds<Exactly<Infer<typeof notesReply>, NoteFiles>>;

const standingKept = shape.named(
  "StandingKept",
  "A standing session of a chat, as the Storage page lists it: its folder and what it holds (its database apart), and what RPH says of it, each null where RPH lists no session of that folder. It lives as long as its chat.",
  shape.object({
    session: field(T, "Its session's id, its folder's name."),
    path: field(T, "Its folder, as a path of the chat's view."),
    files: N,
    bytes: field(N, "All its folder holds: its database, the folders of the turns its stretches ran in, its scenes' windows."),
    database: field(N, "Its database, with the log and shared memory beside it."),
    key: field(nullable(T), "Its key (character:c-12, gm)."),
    definition: nullable(T),
    plays: field(nullable(T), "The id of whom it plays."),
    state: field(nullable(shape.oneOf("idle", "working", "waiting", "listening", "paused")), "Whether it is at work now."),
    stretches: field(nullable(N), "How many stretches it has worked."),
    last: field(nullable(shape.object({ turn: T, status: T, began: N, ended: nullable(N) })), "Its newest stretch on the chat's line that has ended: the turn it is recorded under, how it ended, when it began and ended."),
    waiting: field(nullable(shape.object({ words: N, payloads: N })), "Words said to it that no stretch took yet, on the chat's line: those that wake it, and those that wait for its next stretch."),
  }),
);
type StandingKeptMirrored = Holds<Exactly<Infer<typeof standingKept>, StandingKept>>;
const windowKept = shape.named(
  "WindowKept",
  "A scene's or the chat's own shared window, as the Storage page lists it: its name, its life, its folder (what a press to remove it names), the session whose folder keeps a scene's and whether that session is closed, its own files and when one was last written, and the windows inside it.",
  shape.object({
    name: T,
    life: shape.oneOf("scene", "chat"),
    path: field(T, "Its folder, as a path of the chat's view, ending in \"/\"."),
    session: nullable(T),
    closed: field(nullable(shape.yesNo()), "Whether the session keeping it is closed; null for the chat's own, or a session RPH lists no more."),
    files: N,
    bytes: N,
    written: nullable(N),
    inside: shape.list(T),
  }),
);
type WindowKeptMirrored = Holds<Exactly<Infer<typeof windowKept>, WindowKept>>;
const chatDatabaseKept = shape.named(
  "ChatDatabaseKept",
  "A chat's database (rph.sqlite) with its write-ahead log and shared-memory sizes.",
  shape.object({ path: T, bytes: N, wal: N, shm: N }),
);
type ChatDatabaseKeptMirrored = Holds<Exactly<Infer<typeof chatDatabaseKept>, ChatDatabaseKept>>;
const earlierStoreState = shape.union(
  shape.object({ carried: N, inPart: opt(seatUnkept), namedChat: opt(T) }),
  shape.object({ uncarried: seatUnkept }),
  shape.object({ forgotten: N }),
  shape.object({ duplicate: shape.object({ of: T, written: N }) }),
);
const earlierStoreKept = shape.named(
  "EarlierStoreKept",
  "An earlier per-session database (sessions/<id>/rph.sqlite) and what RPH says became of carrying it into the chat's database.",
  shape.object({
    session: field(T, "The root session id whose database it was."),
    sessions: shape.list(T),
    keys: shape.list(T),
    path: T,
    bytes: N,
    state: earlierStoreState,
  }),
);
type EarlierStoreKeptMirrored = Holds<Exactly<Infer<typeof earlierStoreKept>, EarlierStoreKept>>;
export const chatKeepingReply = shape.named(
  "ChatKeepingReply",
  "What a chat keeps beyond its turns: its database, any earlier per-session databases and what became of them, its standing sessions, its scenes' and its own shared windows, and its turns' windows by their count and size.",
  shape.object({
    database: nullable(chatDatabaseKept),
    earlierStores: shape.list(earlierStoreKept),
    standing: shape.list(standingKept),
    windows: shape.list(windowKept),
    turnWindows: shape.object({ count: N, bytes: N }),
  }),
);
type ChatKeepingMirrored = Holds<Exactly<Infer<typeof chatKeepingReply>, ChatKeeping>>;

export const compactBody = shape.named("CompactAsk", "The chat whose database is compacted.", shape.object({ chat: shape.field(shape.text({ blank: false }), "The chat whose database is compacted.") }));
export const compactReply = shape.named(
  "CompactReply",
  "Result of compacting a chat's database (VACUUM): bytes before and after, or why compaction was refused (working or none).",
  shape.union(
    shape.object({ bytes: shape.object({ before: N, after: N }) }),
    shape.object({ refused: shape.literal("working"), sessions: shape.list(T), jobs: shape.list(T) }),
    shape.object({ refused: shape.literal("none") }),
  ),
);
type CompactMirrored = Holds<Exactly<Infer<typeof compactReply>, CompactView>>;

const prunedShown = shape.named("PrunedShown", "What pruning a chat's old turn folders took away: of how many folders, how many files, how many bytes.", shape.object({ folders: N, files: N, bytes: N }));
type PrunedMirrored = Holds<Exactly<Infer<typeof prunedShown>, Pruned>>;
export const pruneBody = shape.named("PruneAsk", "The chat whose old turn folders are pruned.", shape.object({ chat: shape.text({ blank: false }) }));
export const pruneReply = shape.object({ pruned: prunedShown });

const keptFor = shape.named(
  "KeptFor",
  "How long a kind is kept: for good, until the chat is deleted or he prunes it, as long as its chat with no prune of its own (`chat-only`: it goes only with what is left of a deleted chat), or by a setting, which gives its key and what it is now (null: none, all kept; for a switch, on or off).",
  shape.union(shape.object({ by: shape.literal("never") }), shape.object({ by: shape.literal("chat") }), shape.object({ by: shape.literal("chat-only") }), shape.object({ by: shape.literal("setting"), setting: T, value: nullable(shape.union(N, shape.yesNo())) })),
);
/** What a prune asks for: his presses of one chat, the prunes by a setting (of one chat or every chat), and Tidy now. */
const pruneWhat = shape.named(
  "PruneWhat",
  "What a prune takes: a chat's old turn folders (turns), its sessions' files whatever is kept (sessions; never a standing session nor a scene's shared window), carried earlier per-session databases (earlier-stores; never uncarried ones), a deleted chat's other files (chat), one scene's or the chat's own shared window he names by its folder (window), a backup (backup), decided suggestions (suggestions) and note versions (versions) past what is kept, a deleted chat's rows (rows), a chat's derived rows (derived); by its setting, closed sessions past Closed sessions kept (closed-sessions), workspace files past their days (workspace), jobs of no chat's sessions past their days (job-sessions), empty folders RPE drew (empty-folders); or every kind by its setting at once (tidy).",
  shape.oneOf("turns", "sessions", "earlier-stores", "chat", "window", "backup", "suggestions", "versions", "rows", "derived", "closed-sessions", "workspace", "job-sessions", "empty-folders", "tidy"),
);
type PruneWhatMirrored = Holds<Exactly<Infer<typeof pruneWhat>, PruneWhat>>;
const pruneItemKind = shape.oneOf("turn-folder", "session", "earlier-store", "standing-session", "chat", "window", "suggestions", "note-versions", "chat-rows", "derived-rows", "workspace-file", "job-session", "empty-folder", "backup");
const pruneSpared = shape.named(
  "PruneSpared",
  "A session spared during prune planning (for example because work is under way in its chat or an earlier store is uncarried).",
  shape.object({
    session: T,
    why: shape.oneOf("working", "held", "uncarried", "unwritten"),
    sessions: shape.list(T),
    jobs: shape.list(T),
  }),
);
type PruneSparedMirrored = Holds<Exactly<Infer<typeof pruneSpared>, PruneSpared>>;
const storageKindRow = shape.named(
  "StorageKindRow",
  "One kind RPE keeps: its id, the name the page calls it, how many, how big, the oldest of it, how long it is kept, a word more on that where its setting does not say it all, and what its press prunes by that setting.",
  shape.object({
    kind: field(T, "Its id: notes, workspace, note-versions, suggestions, turn-folders, turn-folders-pruned, session-stores, session-stores-earlier, session-store-copies, session-files-earlier, sessions, standing-sessions, windows, job-sessions, empty-folders, yours, imported, shipped, database, migration-backups, database-copies or archives."),
    name: field(T, "What the page calls it."),
    count: field(N, "How many: files, rows, folders, sessions or backups, by what the kind is."),
    bytes: N,
    oldest: field(nullable(N), "When the oldest of it was made, epoch milliseconds; null where there is none."),
    kept: keptFor,
    note: opt(T, "A word more on how it is kept, where its setting does not say it all."),
    prune: opt(pruneWhat, "What its press prunes by its setting, of every chat; absent for a kind no setting prunes."),
  }),
);
type KindMirrored2 = Holds<Exactly<Infer<typeof storageKindRow>, StorageKind>>;
const tidyRun = shape.named(
  "TidyRun",
  "The tidy's last run by itself: when, how many files and bytes it took, and what it took by kind of place (none, where nothing was due).",
  shape.object({ at: N, files: N, bytes: N, took: shape.list(shape.object({ kind: pruneItemKind, places: N, files: N, bytes: N })) }),
);
type TidyMirrored = Holds<Exactly<Infer<typeof tidyRun>, TidyRun>>;
export const storageKindsReply = shape.named(
  "StorageKindsReply",
  "Each kind RPE keeps, with its count, size, oldest and how long it is kept, when the user last pruned, and the tidy's last run by itself.",
  shape.object({
    kinds: shape.list(storageKindRow),
    lastPrune: field(nullable(N), "When the user last pruned anything the page offers, epoch milliseconds; null when never."),
    lastTidy: field(nullable(tidyRun), "The tidy's last run by itself and what it took; null where it never ran."),
  }),
);
type KindsMirrored = Holds<Exactly<Infer<typeof storageKindsReply>, StorageKinds>>;

const pruneItem = shape.named(
  "PruneItem",
  "One place a prune takes from: a turn folder's snapshots, a closed session (its shared windows left where they are), a deleted chat's standing session or shared window (named apart, its files counted there, gone with the folder), the rest of a deleted chat's folder, a shared window he named, a chat's decided suggestions, old note versions, a deleted chat's rows or a living chat's derived rows, a workspace file, a job of no chat's session, an empty folder, or a backup; its path below the tree's folder (a backup's, its name), and the files (or rows) and bytes that go.",
  shape.object({ kind: pruneItemKind, path: T, files: N, bytes: N }),
);
type PruneItemMirrored = Holds<Exactly<Infer<typeof pruneItem>, PruneItem>>;
export const storagePruneBody = shape.named(
  "StoragePruneAsk",
  "What to prune (`what`), of the chat named (a prune by a setting with no chat is of every chat with no turn going on; a backup's by its name; a window's by its folder as `name`, a path of the chat's view as the chat's keeping lists it). Without `plan` it only says what would go; with the `plan` that answer gave, it takes exactly that, or nothing if what there is to prune has changed since.",
  shape.object({ what: pruneWhat, chat: opt(nullable(T)), name: opt(nullable(T)), plan: opt(T) }),
);
export const storagePruneReply = shape.named(
  "StoragePruneReply",
  "What a prune would take (its places, files and bytes, and the `plan` that stands for exactly that), or, when asked with the plan, took; and how many closed sessions Closed sessions kept keeps where the plan goes by it.",
  shape.object({
    plan: T,
    removed: field(shape.yesNo(), "False: this is what would go. True: this went."),
    files: N,
    bytes: N,
    items: shape.list(pruneItem),
    sessionsKept: field(nullable(N), "Where the plan goes by `retention.closedSessions` (of a chat whose setting keeps a number): how many closed sessions that setting keeps, which stay; those spared whatever it says (open, at work, the newest scene's, a sub-agent's) are not counted. Null where the plan goes by no such setting."),
    spared: opt(shape.list(pruneSpared), "Sessions spared during planning (because work is under way or an earlier database is uncarried)."),
  }),
);

/** What a part of an agent's stack is, as RPH's `StackPartKind` names it. */
export const stackPartKind = shape.named(
  "StackPartKind",
  "What a part of an agent's stack is: its definition, an instruction file, an always-on rule, the reply contract, a family's guide, a held tool's description, the skills' index, what `opening:` names (`given`), the workflows' index (`workflows`), or a workflow the briefing is handed whole for the situations it names (`workflow`).",
  shape.oneOf("definition", "instruction", "rule", "contract", "guide", "description", "skills", "given", "workflows", "workflow"),
);
const stackPartRow = shape.named(
  "StackPartRow",
  "One part of an agent's stack: its kind, which part, the file it came from, its level, whether it sits in the opening block or comes with the briefing, its text, and the situations that hand it to the briefing; a part left out is listed with why.",
  shape.object({
    kind: field(stackPartKind, "What the part is."),
    part: field(T, "Its name as `stack.off` lists name it (a workflow's `workflows/<name>`); for `given`, the item as `opening:` writes it."),
    path: field(T, "The file it came from; for a part left out as `missing`, where it would be; for `given`, the definition that names it."),
    level: layerLevel,
    hash: opt(T, "SHA-256 of the file (for `given`, of its text), lower-case hex; absent for a part left out as `missing`."),
    where: field(shape.oneOf("opening", "briefing"), "Where it sits, or for a part left out, where it would."),
    left: opt(shape.oneOf("missing", "off", "empty", "broken", "needs"), "Why it is left out; absent for a part in the stack."),
    text: opt(T, "Its text as the agent gets it; absent when left out, and for `given` outside a session."),
    situations: opt(shape.list(T), "For a part the briefing is handed: the situations that add it (a workflow's own `situations:` among them)."),
  }),
);
const stackHandedRow = shape.named(
  "StackHandedRow",
  "One thing an agent is handed whole at the start of each of its runs, after its stack: a name its definition lists in `given:`, or a file pinned for it; for a pin, the file as the view holds it now, or why nothing is handed.",
  shape.object({
    from: field(shape.oneOf("definition", "pin"), "Why it is handed: its definition names it in `given:`, or a file is pinned for the agent in a level's config."),
    ref: field(T, "What is handed: the name its definition lists, or the file as the pin writes its path."),
    pinnedAt: opt(layerLevel, "For a pin: the level whose config holds it."),
    path: opt(T, "For a pin whose file is in the view: its path there."),
    level: opt(layerLevel, "For a pin whose file is in the view: the level the file is at."),
    text: opt(T, "For a pin whose file is in the view: its whole text, as the agent is handed it."),
    problem: opt(T, "For a pin whose file is not a file in the view: why the agent is handed nothing for it."),
  }),
);
export const stackReply = shape.named(
  "StackReply",
  "The exact stack an agent gets in the chat, part by part in order, each with the file it comes from, its level, and whether it sits in the opening block or comes with the briefing; a part left out is listed with why. After it, what the agent is handed whole at the start of each run, in the order it is handed: what its definition lists in `given:`, then each file pinned for it, each with why it is there.",
  shape.object({ agent: T, parts: shape.list(stackPartRow), handed: shape.list(stackHandedRow) }),
);
type StackMirrored = Holds<Exactly<Infer<typeof stackPartRow>, StackPart>>;

export const partPreviewBody = shape.object({
  path: field(shape.text({ blank: false }), "The part's file, as its path in the agents' view: a prompt part (`@shipped/.prompts/briefing.md`) or a tool's description (`@global/.tools/lore_read.md`)."),
  chat: opt(shape.text({ blank: false }), "The chat whose last use fills its fields; left out, none."),
  text: opt(T, "The part as he is drafting it, header and body; left out, the one in force."),
});
const partProblem = shape.object({ line: opt(shape.number()), message: T });
const partPreview = shape.object({ fields: shape.list(T), text: opt(T), missing: shape.list(T), problems: shape.list(partProblem) });
export const partPreviewReply = shape.named(
  "PartPreviewReply",
  "A prompt part or a tool's description rendered as RPH renders it for the chat: which it is, every field it names, the values of its last use in the chat (null before it was ever used there), its text with them filled in (none where it does not read), the fields it put in that had no value, and why it does not read or what of it is shown as written, each with its line.",
  shape.object({ kind: shape.oneOf("prompt", "tool"), name: T, values: nullable(shape.json()), fields: shape.list(T), text: opt(T), missing: shape.list(T), problems: shape.list(partProblem) }),
);
type PreviewMirrored = Holds<Exactly<Infer<typeof partPreview>, PartPreview>>;

/** The checks above hold, and are read by no one. */
export type Mirrors = [KindMirrored, GuidanceMirrored, ProblemMirrored, VersionMirrored, EntryMirrored, ListedMirrored, ListedPageMirrored, DiffMirrored, StateMirrored, SuggestionMirrored, ChatStorageMirrored, StorageMirrored, KindMirrored2, PruneItemMirrored, NoteMirrored, NotesMirrored, PrunedMirrored, StackMirrored, PreviewMirrored, RuleMirrored, SplitOverrideMirrored, SplitPreviewMirrored, SplitResultMirrored, ApplyAllItemMirrored, ApplyAllResultMirrored];
