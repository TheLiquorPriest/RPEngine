// RPE's file tree on disk (plan §5): one folder under the data folder, `files/`, whose root is the
// global level. Under it, `defaults/` is the shipped level (read-only, laid out again at every start),
// and `chats/<character or group>-<id8>/` a character level, with each of its chats' levels in it as
// `<chat>-<id8>/`. A chat's folder is the agents' root; the other levels appear under their mounts.
//
//   files/RPE-global.yml        the user's global config (connections live in it too)
//   files/ALL-AGENTS.md …       the user's own global files, beside .agents/ .rules/ .skills/ …
//   files/persistent-workspace/ the global notes (R-175): every chat's agents read them, he writes them
//   files/defaults/             every shipped file: RPH's own, with RPE's laid over them
//   files/chats/<c>/            RPE.yml, AGENTS.md, agents/, rules/, skills/ of a character
//   files/chats/<c>/<chat>/     RPE.yml, the chat's files, rules/ skills/ agents/ hooks/,
//                               persistent-workspace/{story,engine,prose,notes}/,
//                               workspace/{shared,agents/<definition>,cast/<character id8>,ensembles/<group key>}/, sessions/
//
// Every folder the plan draws is made with its level: the global level's at every start, a character's
// and a chat's when the chat is first placed (and again at each placing, should one have gone); no file
// is made, and the folders of `workspace/agents/`, `workspace/cast/` and `workspace/ensembles/` are made by the first write in each. The folder names
// of a chat are chosen once, when RPE first meets the chat, and kept (`chats.ts`): a character or chat
// renamed in Lumiverse keeps its folder.

import { createHash } from "node:crypto";
import type { GuidanceKind, LayerLevel } from "rp-harness/contracts";
import { GLOBAL_CONFIG_FILE, SHIPPED_FOLDER } from "../app/config";

/** Where each level other than the chat's appears in the agents' view: the same in every host. */
export const MOUNTS = { shipped: "@shipped/", global: "@global/", character: "@character/" } as const satisfies Record<Exclude<LayerLevel, "chat">, string>;

/** The shipped level's folder under the tree's root, as the data folder's own layout names it (`src/app/config.ts`). */
export { SHIPPED_FOLDER };
/** The folder of the character levels under the tree's root. */
export const CHATS_FOLDER = "chats";
/** The config file of the shipped and global levels (plan §5.4 "Config"), as the data folder's own layout names it. */
export const GLOBAL_CONFIG = GLOBAL_CONFIG_FILE;
/** A chat's config file. */
export const CHAT_CONFIG = "RPE.yml";
/** A character's config file: the settings of every chat of that character, between the user's own and a chat's. */
export const CHARACTER_CONFIG = "RPE.yml";
/** The keys of a level's config file the files layer reads, as a config writes them (RPH's `CONFIG_KEYS`, under `stack`): the files switched off, read at every level, added for a kind of turn, added to stacks, and pinned. */
export const FILE_KEYS = { off: "stack.off", layered: "stack.layered", added: "stack.added", instructions: "stack.instructions", pins: "stack.pins" } as const;
/** The name a scope gives for "no chat" where the harness asks for a chat's stack but a page names none: no chat has an id that begins with `~`, so it is never placed, and its view is the shipped and global levels alone. */
export const NO_CHAT = "~no-chat";
/** The chat's notes (plan §5 `persistent-workspace/`): agents read and write them. */
export const NOTES_FOLDER = "persistent-workspace";
/** The folders of a chat's notes (plan §5 `story/ engine/ prose/ notes/`), each of the notes kind. */
export const NOTE_FOLDERS = ["story", "engine", "prose", "notes"] as const;
/** The chat's lasting workspace (item 10): working files agents keep across swipes, turns and sessions. Never taken back with a turn (`followsTurn` in `view.ts`): only the notes are. */
export const WORKSPACE_FOLDER = "workspace";
/** The folder of a chat's workspace for every agent of the chat but a character's. */
export const SHARED_WORKSPACE = "shared";
/** The folder of a chat's workspace whose `<definition>/` folders are each one agent definition's own, written by its agents alone. */
export const AGENTS_WORKSPACE = "agents";
/** The folders of a chat's workspace made with it. */
export const WORKSPACE_FOLDERS = [SHARED_WORKSPACE, AGENTS_WORKSPACE] as const;
/** The folder of a chat's workspace that holds each cast character's own (`<character id8>/`): read and written by the agent that plays that character and by every agent that plays no character, and reached by no other character's agent. */
export const CAST_WORKSPACE = "cast";
/** The folder of a chat's workspace that holds each ensemble's own (`<group key>/`): read and written by the ensemble's agent and by every agent that plays no one, and reached by no character's agent nor another ensemble's. */
export const ENSEMBLES_WORKSPACE = "ensembles";
/** The chat's sessions (plan §5 `sessions/<session-id>/`), each with its turns' folders. */
export const SESSIONS_FOLDER = "sessions";
/** The chat's own shared windows (those whose life is the chat: `Places.windows`), each a folder RPH writes as itself; an agent reads them through the window tool. A scene's windows are this folder of its session's (`sessions/<id>/windows/`), a turn's this folder of its turn's (`…/turns/<turn>/windows/`). */
export const WINDOWS_FOLDER = "windows";
/** What a standing session's id begins with (RPH's `st-<key>`, each character of its key outside letters, digits, `_` and `-` written `-`): a root session of its own that lives as long as its chat, its database in its folder. */
export const STANDING_PREFIX = "st-";

/** Whether a session's id (its folder's name) is a standing session's, as RPH names them. */
export function isStandingSession(id: string | undefined): boolean {
  return id !== undefined && id.startsWith(STANDING_PREFIX) && id.length > STANDING_PREFIX.length;
}

/** The folder of shared windows a file of a chat is in, by its segments below the chat's folder, as a path of the chat's view ending in "/": the chat's own (`windows/`), a session's (`sessions/<id>/windows/`) or a turn's (`sessions/<id>/turns/<turn>/windows/`); null for a file in none. */
export function windowsFolderOf(rest: readonly string[]): string | null {
  if (rest[0] === WINDOWS_FOLDER) return `${WINDOWS_FOLDER}/`;
  if (rest[0] !== SESSIONS_FOLDER || rest[1] === undefined) return null;
  if (rest[2] === WINDOWS_FOLDER) return `${SESSIONS_FOLDER}/${rest[1]}/${WINDOWS_FOLDER}/`;
  if (rest[2] === TURNS_FOLDER && rest[3] !== undefined && rest[4] === WINDOWS_FOLDER) return `${SESSIONS_FOLDER}/${rest[1]}/${TURNS_FOLDER}/${rest[3]}/${WINDOWS_FOLDER}/`;
  return null;
}
/** Where the owner's jobs of no chat keep their notes and sessions (C-23), under the tree's folder: in such a job's view its notes folder and `sessions/` stand at the root, and nothing else of a chat's level. RPE serves one user, so it is one folder. */
export const JOBS_FOLDER = "jobs";
/** What the migration carried of the user's own files (agents, skills, edited texts), under the tree's folder as `src/migrate/own-files.ts` names it: in force only where he switches a file on, and never removed by RPE. */
export const IMPORTED_FOLDER = "imported";
/** A session's turn folders. */
export const TURNS_FOLDER = "turns";
/** The folders of a turn agents may write in (plan §5.1). */
export const TURN_WRITABLE = ["queries", "scratch", "output", "cache"] as const;
/** The folders of a session an agent of no turn may write in (a job's, whose pieces share their notes file there: plan 3.2 design §3.6). */
export const SESSION_WRITABLE = ["scratch"] as const;
/** The turn's transcripts (plan §5.3): each agent's own traffic, RPH's alone to write (`<definition>-<handle>.jsonl`, and the requests beside them). */
export const TURN_TRANSCRIPTS = "transcripts";
/** RPE's trace of the turn at the top of its folder (or of a session's, for a job of no turn): each record as RPH gave it, its agent's traffic left to the transcripts. */
export const TURN_TRACE = "trace.jsonl";
/**
 * The folders of a turn's (a session's, for a run with no turn) where the whole of a tool's answer is kept, a file to a call named by
 * its id (`keptAnswerFile`): RPH's gate keeps an answer it clipped in `cache/results/`, and RPE's receipts (`src/iface/receipt.ts`)
 * theirs in `cache/answers/`.
 */
export const KEPT_ANSWER_FOLDERS = ["cache/results/", "cache/answers/"] as const;
/** Maximum stem length (excluding `.md`) for `keptAnswerFile`, keeping every filename strictly under 100 bytes. */
const MAX_KEPT_STEM = 80;
/** The file a call's kept answer is in, in each of `KEPT_ANSWER_FOLDERS`: its id, any character but a letter, a digit, `.`, `_` or `-` made a `_`, truncated and SHA-256-suffixed past `MAX_KEPT_STEM` so long ids never hit `ENAMETOOLONG`. */
export function keptAnswerFile(callId: string): string {
  const clean = callId.replace(/[^A-Za-z0-9._-]/g, "_");
  if (clean.length <= MAX_KEPT_STEM) return `${clean}.md`;
  const digest = createHash("sha256").update(callId).digest("hex").slice(0, 16);
  return `${clean.slice(0, MAX_KEPT_STEM - 1 - digest.length)}-${digest}.md`;
}
/** The agent definition whose agents each play a character of the cast (`AgentRef.plays`): its own folder is that character's, `workspace/cast/<character id8>/`, and one that plays no one has none. */
export const CHARACTER_DEFINITION = "character";
/** Generated files at the top of a chat's folder (plan §5.1). */
export const GENERATED_FILES: readonly string[] = ["LORE-INDEX.md", "PROMPT-MAP.md"];

/** The guidance folders of the global level, each a dot folder (a workflow's `.workflows/`, a profile's `.profiles/`). */
export const GLOBAL_FOLDERS = { agents: ".agents", skills: ".skills", rules: ".rules", hooks: ".hooks", prompts: ".prompts", tools: ".tools", workflows: ".workflows", profiles: ".profiles" } as const satisfies Record<GuidanceKind, string>;
/** The guidance folders of the shipped level: the global level's, but for its workflows, which stay `workflows/`, where RPE's `chat-defaults/workflows/` lands and where a user's copies and the update history know them. */
export const SHIPPED_FOLDERS = { ...GLOBAL_FOLDERS, workflows: "workflows" } as const satisfies Record<GuidanceKind, string>;
/** The guidance folders of a character level (plan §5: `AGENTS.md, rules/, agents/, skills/`, and `workflows/`). Its other folders are its chats. */
export const CHARACTER_FOLDERS = { agents: "agents", rules: "rules", skills: "skills", workflows: "workflows" } as const satisfies Partial<Record<GuidanceKind, string>>;
/** The guidance folders of a chat (plan §5): a prompt part and a tool's description written for the chat alone among them; a tool's manifest is read at the shipped and global levels only. */
export const CHAT_FOLDERS = { agents: "agents", rules: "rules", skills: "skills", hooks: "hooks", prompts: "prompts", tools: "tools", workflows: "workflows" } as const satisfies Partial<Record<GuidanceKind, string>>;

/** Fixed: how many characters of a name a folder keeps before its id. */
const NAME_CHARS = 40;

/** The first eight letters and digits of an id: enough to tell a character's chats apart by eye. */
export function id8(id: string): string {
  const kept = id.replace(/[^A-Za-z0-9]/g, "").toLowerCase().slice(0, 8);
  return kept === "" ? "0" : kept;
}

/** A name as a folder holds it: plain lower-case letters and digits joined by "-", so that no two spellings of one name on a case-blind disk differ. */
export function slug(name: string): string {
  return name
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, NAME_CHARS)
    .replace(/-+$/g, "");
}

/** A folder named for a thing and its id: `<name>-<id8>`, or `<id8>` alone for a name with nothing a folder keeps. */
export function folderFor(name: string, id: string): string {
  const named = slug(name);
  return named === "" ? id8(id) : `${named}-${id8(id)}`;
}

/** A turn's folder: its number on its path (from 1) and its id's first letters, as plan §5 writes it. */
export function turnFolderName(n: number, turn: string): string {
  return `turn-${n}-${id8(turn)}`;
}

/** What a chat's folder takes is told by area (the Storage page): its notes, its lasting workspace, its turn folders (a turn's windows with them), its sessions' own files, its standing sessions' own files (their databases), its scenes' and its own shared windows, and the rest of its files. */
export type StorageArea = "notes" | "workspace" | "turns" | "sessions" | "standing" | "windows" | "files";

/** The area of a file of a chat by its segments below the chat's folder. */
export function areaOf(rest: readonly string[]): StorageArea {
  if (rest[0] === NOTES_FOLDER) return "notes";
  if (rest[0] === WORKSPACE_FOLDER) return "workspace";
  if (rest[0] === WINDOWS_FOLDER) return "windows";
  if (rest.length === 1 && (rest[0] === "rph.sqlite" || rest[0] === "rph.sqlite-wal" || rest[0] === "rph.sqlite-shm" || rest[0] === "rph.schema-2.sqlite")) return "sessions";
  if (rest[0] !== SESSIONS_FOLDER) return "files";
  if (rest[2] === TURNS_FOLDER) return "turns";
  if (rest[2] === WINDOWS_FOLDER) return "windows";
  return isStandingSession(rest[1]) ? "standing" : "sessions";
}
