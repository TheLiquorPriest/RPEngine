// What the cast's tools are made of, the same kind of thing as the engine's and the story's (plan
// §6.8): a spec in code (name, family, tier, lane, the shape of the arguments, a worked call, what it
// runs) and the words in files (the description and each argument's text from `.tools/<name>.md`,
// every sentence of an answer from `.prompts/cast-answers.md`). An answer is data from the record
// plus those lines, made with the engine's own answer builder, so every lane answers in one shape.

import type { Database } from "bun:sqlite";
import type { ApprovalsPort, SharedWindowView } from "../shared/host-contracts";
import type { JsonObject, Scope } from "rp-harness/contracts";
import type { ConfigRead } from "../app/config-read";
import type { NumberSettings, Setting } from "../app/setting-list";
import { calendarOf, formatClock, formatDay, placeOffset } from "../engine/calendar";
import { placeOfEntity } from "../engine/scope";
import { type AreaCall, type AreaSpec, type AreaWords, IFACE_DEFAULTS, type IfaceSettings, type LastUseKeeper, type Reply, type Writes } from "../iface/kit";
import { dedupeOverwrites, formatWasValue, isLaterTurn, laterPathContext, type OverwriteHit, reportOverwrites } from "../iface/replaced-later";
import type { ReceiptKeeper } from "../iface/receipt";
import type { NearLookPort } from "../iface/near";
import type { ImprovisePort } from "../iface/improvise";
import { nearestOf } from "../iface/reading";
import { type GuidanceFiles, Lines } from "../iface/texts";
import { clockRecorded, JoinedTurnError, type Store, StoreInputError, type UserStore } from "../store";
import { castAt } from "./path";
import { groupsOn, type JobMembers, obsoletePersonal, playsGroup } from "./ensemble";
import { groupKey } from "../shared/cast-group";
import { IMPORTED_KIND } from "./carried";
import { importedText } from "./imported";
import { type BaseVersion, type CastItem, CastRecord, type Character, charactersOf, chatLine, findCharacter, type Member, type RowPart } from "./record";
import { castFields } from "../shared/cast-projection";
import type { FactId } from "../shared/minds";
import type { MapConfig } from "../shared/map-config";
import type { MemorySearch } from "./search";
import type { BookReader, SecretFactOf } from "./secrets";
import type { SourceReader, SourceState } from "./sources";
import type { JobsOf } from "./waiting";

/** Every fixed value of the cast's tools, each a setting with this default. */
export const CAST_DEFAULTS = Object.freeze({
  /** The most items of one part one `cast_query` answers with; the answer says how many more there are. */
  queryItems: 50,
  /**
   * How sure, from 0 to 1, a character is of a secret a perception says they now know: the
   * confidence of the holding written for it. 1, the confidence today's build gives a holding whose
   * confidence is unset (`src/shared/minds.ts:293`).
   */
  secretConfidence: 1,
  /** The most memories a character holds at top of mind (plan §7.4, Appendix D.1). */
  topOfMind: 9,
  /** Story days a memory stays short term, unless a dream settles it sooner (plan §7.4, Appendix D.1). */
  shortTermDays: 3,
  /** Story days in which a memory of weight 1, never recalled, falls to half its strength. Each point of weight doubles it; each recall adds as much again. */
  fadeDays: 3,
  /** The strength, from 0 to 1, under which a memory is faint, and is shown as its gist. */
  faintBelow: 0.25,
  /** The strength, from 0 to 1, under which a memory formed since the character's last dream is weak: the next dream lets it fade at once. */
  weakBelow: 0.5,
  /** The share, from 0 to 1, of its strength a memory keeps when a dream lets it fade at once (a weak one of the stretch, or one the character names). */
  dreamFade: 0.5,
  /** The weight a memory gains when a dream keeps it. */
  dreamKeep: 1,
  /** The weight of a memory given none. */
  memoryWeight: 1,
  /** The highest weight a memory can have; weights run from 1. */
  weightMax: 5,
  /** What comes to mind for a scene, in tokens (plan §7.4, Appendix D.1). */
  comesToMindTokens: 2000,
  /** What an outline of a character's record may fill, in tokens: past it, the rest is counted with its size and the call that reads it. */
  outlineTokens: 1500,
  /** What one batch of a backlog may hold, in tokens, where a character's agent takes in what it perceived (plan 3.2 §6.5): what waits is cut into batches of at most this, each for one instance of the agent. */
  takeInTokens: 30000,
  /** The most memories one recall brings back; the answer says how many more touch the cue. */
  recallItems: 10,
  /** The scale a relationship's dimensions are read and reported against: from minus this to this (`src/packs/relationships/core/index.ts:41-45` keeps today's regard on it). */
  dimensionScale: 100,
  /** Story hours after a character last dreamt (or first perceived, if it never has) from which the fact `dream.due` counts it, slept or not: "days pass for it" (plan §7.4). */
  dreamAfterHours: 24,
});

export type CastSettings = { -readonly [K in keyof typeof CAST_DEFAULTS]: number };

/**
 * Each of the cast's settings as a config file writes it, under `cast:`, read at every level and
 * taken in by the host (the turn lane) for the chat a call is in, at each turn.
 */
export const CAST_SETTING_DEFS = {
  queryItems: { key: "cast.queryItems", default: CAST_DEFAULTS.queryItems, takes: { type: "whole", least: 1 }, perConnection: false, name: "Items a cast query gives", about: "The most items of one part one cast_query answers with; the answer says how many more there are.", effect: "turn" },
  secretConfidence: { key: "cast.secretConfidence", default: CAST_DEFAULTS.secretConfidence, takes: { type: "number", least: 0, most: 1 }, perConnection: false, name: "Sureness of a secret learned", about: "How sure, from 0 to 1, a character is of a secret a perception or cast_update says they now hold, used only when the one who writes it says nothing of how sure they are.", effect: "turn" },
  topOfMind: { key: "cast.topOfMind", default: CAST_DEFAULTS.topOfMind, takes: { type: "whole", least: 0 }, perConnection: false, name: "Top of mind", about: "The most memories a character holds at top of mind.", effect: "turn", row: "Top of mind" },
  shortTermDays: { key: "cast.shortTermDays", default: CAST_DEFAULTS.shortTermDays, takes: { type: "number", least: 0 }, perConnection: false, name: "Short-term memory", about: "Days of story time a memory stays short term, unless a dream settles it sooner.", effect: "turn", row: "Short-term memory" },
  // A memory that fades in no time at all would have no strength to measure.
  fadeDays: { key: "cast.fadeDays", default: CAST_DEFAULTS.fadeDays, takes: { type: "number", least: 1 }, perConnection: false, name: "Days a memory takes to fade", about: "Story days in which a memory of weight 1, never recalled, falls to half its strength; each point of weight doubles it, each recall adds as much again.", effect: "turn" },
  faintBelow: { key: "cast.faintBelow", default: CAST_DEFAULTS.faintBelow, takes: { type: "number", least: 0, most: 1 }, perConnection: false, name: "Faint below", about: "The strength, from 0 to 1, under which a memory is faint and shown as its gist.", effect: "turn" },
  weakBelow: { key: "cast.weakBelow", default: CAST_DEFAULTS.weakBelow, takes: { type: "number", least: 0, most: 1 }, perConnection: false, name: "Weak below", about: "The strength, from 0 to 1, under which a memory formed since a character's last dream is weak, and the next dream lets it fade at once.", effect: "turn" },
  dreamFade: { key: "cast.dreamFade", default: CAST_DEFAULTS.dreamFade, takes: { type: "number", least: 0, most: 1 }, perConnection: false, name: "Share a dream leaves", about: "The share, from 0 to 1, of its strength a memory keeps when a dream lets it fade: the weak ones of the stretch and each the character names. 1 lets none fade.", effect: "turn" },
  dreamKeep: { key: "cast.dreamKeep", default: CAST_DEFAULTS.dreamKeep, takes: { type: "whole", least: 0 }, perConnection: false, name: "Weight a dream adds", about: "The weight a memory gains when a dream keeps it.", effect: "turn" },
  memoryWeight: { key: "cast.memoryWeight", default: CAST_DEFAULTS.memoryWeight, takes: { type: "whole", least: 1 }, perConnection: false, name: "Weight of a memory given none", about: "The weight a memory has when it is written with none.", effect: "turn" },
  weightMax: { key: "cast.maxMemoryWeight", default: CAST_DEFAULTS.weightMax, takes: { type: "whole", least: 1 }, perConnection: false, name: "Highest weight of a memory", about: "The highest weight a memory can have; weights run from 1.", effect: "turn" },
  takeInTokens: { key: "cast.takeInTokens", default: CAST_DEFAULTS.takeInTokens, takes: { type: "whole", least: 1 }, perConnection: false, name: "A batch of what a character takes in", about: "Tokens of perceptions in one batch, where a character's agent takes in what it perceived and has not yet made memories of: what waits is cut into batches of at most this, oldest first, and its agent hands each to an instance of itself. A perception larger than this is a batch alone.", effect: "turn" },
  comesToMindTokens: { key: "cast.comesToMindTokens", default: CAST_DEFAULTS.comesToMindTokens, takes: { type: "whole", least: 0 }, perConnection: false, name: "What comes to mind", about: "Tokens of a character's memories that come to mind for a scene.", effect: "turn", row: "What comes to mind" },
  outlineTokens: { key: "cast.outlineTokens", default: CAST_DEFAULTS.outlineTokens, takes: { type: "whole", least: 0 }, perConnection: false, name: "An outline of a character's record", about: "Tokens an outline of a character's record may fill. A character's own agent starts with an outline of the rest of its record: what it perceived earlier and has not taken in is listed by day and scene, the newest first, as far as this holds, and what is not listed is counted in the line above it. The one line for each part of the record, with its count, its size and the call that reads it, is given whatever this is. In the briefing, a principal's history is given newest first up to it, and the earlier entries are counted with their size and the call that reads them.", effect: "turn" },
  recallItems: { key: "cast.recallItems", default: CAST_DEFAULTS.recallItems, takes: { type: "whole", least: 1 }, perConnection: false, name: "Memories one recall brings back", about: "The most memories one recall brings back; the answer says how many more touch the cue.", effect: "turn" },
  dimensionScale: { key: "cast.dimensionScale", default: CAST_DEFAULTS.dimensionScale, takes: { type: "number", least: 1 }, perConnection: false, name: "Scale of a relationship's dimensions", about: "The scale a relationship's trust, warmth, respect and fear are read and reported against: from minus this to this. A value past it is kept as sent, and said to be past.", effect: "turn" },
  dreamAfterHours: { key: "cast.dreamAfterHours", default: CAST_DEFAULTS.dreamAfterHours, takes: { type: "number", least: 1 }, perConnection: false, name: "Story hours before a dream is due", about: "Story hours after a character last dreamt (or first perceived something, if it never has) from which the fact dream.due counts it, whether or not it slept; a sleep begun since its last dream counts it sooner. Only a rule that names the fact reads it.", effect: "turn" },
} as const satisfies NumberSettings<keyof CastSettings>;

/** The four settings of `cast.understudy` (`4.01.md` §6.5, `4.01-tasks.md` §4.2). */
export const UNDERSTUDY_MODES = ["off", "mind", "spirit", "free"] as const;
export type UnderstudyMode = (typeof UNDERSTUDY_MODES)[number];

/** The sentence of each `cast.understudy` value from the setting's own words, for the first-turn notice (§5.1). */
export const UNDERSTUDY_VALUE_SENTENCE: Readonly<Record<UnderstudyMode, string>> = Object.freeze({
  off: "Never. They are your words alone, no mind is kept for them, and where play needs more of them the reply stops on that moment.",
  mind: "A session keeps their mind, their memories and how they regard people, as any principal's, and never speaks or acts for them; the reply stops as with off.",
  spirit: "That session also plays them where a moment needs more of them than you wrote, in the spirit of what you wrote and true to who they are, and the reply does not stop for it.",
  free: "It also plays them as any principal where you leave a span open.",
});

/**
 * How far the user's own character is played when their message does not say what they do (`4.01.md` §6.5,
 * `4.01-means.md` §3.6, `4.01-tasks.md` §4.2). The one setting for how the user's character is played; chat
 * value stands over user global value.
 */
export const CAST_UNDERSTUDY: Setting = {
  key: "cast.understudy",
  default: "spirit",
  takes: { type: "oneOf", values: UNDERSTUDY_MODES },
  perConnection: false,
  name: "Your character's understudy",
  about:
    "How far your own character is played when your message does not say what they do. off: never. They are your words alone, no mind is kept for them, and where play needs more of them the reply stops on that moment. mind: a session keeps their mind, their memories and how they regard people, as any principal's, and never speaks or acts for them; the reply stops as with off. spirit: that session also plays them where a moment needs more of them than you wrote, in the spirit of what you wrote and true to who they are, and the reply does not stop for it. free: it also plays them as any principal where you leave a span open. A line out of character in a message bounds it for that turn. Whatever it says or does for them is marked on the reply and on the turn's page.",
  effect: "turn",
};

/** The three settings of `cast.objections` (`4.01-means.md` §5.10, `4.01-tasks.md` §4.2). */
export const OBJECTION_MODES = ["kept", "ask", "revise"] as const;
export type ObjectionMode = (typeof OBJECTION_MODES)[number];

/**
 * What becomes of a person's word that what was settled for them, in a moment that was told and not played,
 * is not what they would have done (`4.01-means.md` §5.10, `4.01-tasks.md` §4.2).
 */
export const CAST_OBJECTIONS: Setting = {
  key: "cast.objections",
  default: "kept",
  takes: { type: "oneOf", values: OBJECTION_MODES },
  perConnection: false,
  name: "When a person says it is not what they would have done",
  about:
    "What becomes of a person's word that what was settled for them, in a moment that was told and not played, is not what they would have done. kept: it is theirs all the same, with their own reading of it; their word is shown on the turn's page and goes to the Co-writer, which puts a revision to you where it finds the telling false to them. ask: you are asked each time. revise: the Co-writer has that part of the reply written again, as a revision of the turn.",
  effect: "turn",
};

/**
 * Retired setting read only to carry a chat or user into `cast.understudy` (`4.01-means.md` §3.6, `4.01-tasks.md` §4.2):
 * not shown on the Settings page; explicit `true` carries to `"spirit"`, explicit `false` carries to `"off"`.
 */
export const CAST_PLAYER_MIND: Setting = {
  key: "cast.playerMind",
  default: false,
  takes: { type: "yesNo" },
  perConnection: false,
  name: "Your character has a mind",
  about: "Your character's mind is kept by their understudy now: set cast.understudy.",
  effect: "turn",
};

/** Keys the cast read once and reads no longer except to carry them (`ConfigRead.retired`, `4.01-tasks.md` §4.2). */
export const CAST_SETTINGS_RETIRED: Readonly<Record<string, string>> = Object.freeze({
  "cast.playerMind": "Your character's mind is kept by their understudy now: set cast.understudy.",
});

/**
 * Resolves `cast.understudy` across config levels with legacy carry from `cast.playerMind` (`4.01-means.md` §3.6, task 4.73 (a)):
 * - Explicit `cast.understudy` at any non-shipped level (`global`, `character`, `chat`) stands as set.
 * - Otherwise, if `cast.playerMind` was explicitly set at any non-shipped level: `true` -> `"spirit"`, `false` -> `"off"`.
 * - Otherwise (neither explicitly set): `"spirit"`.
 */
export function understudyOf(read: Pick<ConfigRead, "value" | "setAt">): UnderstudyMode {
  const explicitUnderstudy = read.setAt(CAST_UNDERSTUDY).filter((s) => s.level !== "shipped");
  if (explicitUnderstudy.length > 0) {
    return read.value(CAST_UNDERSTUDY) as UnderstudyMode;
  }
  const explicitPlayerMind = read.setAt(CAST_PLAYER_MIND).filter((s) => s.level !== "shipped");
  if (explicitPlayerMind.length > 0) {
    return read.value(CAST_PLAYER_MIND) === true ? "spirit" : "off";
  }
  return read.value(CAST_UNDERSTUDY) as UnderstudyMode;
}

/** Resolves `cast.objections` across config levels (`kept`, `ask`, or `revise`). */
export function objectionsOf(read: Pick<ConfigRead, "value">): ObjectionMode {
  return read.value(CAST_OBJECTIONS) as ObjectionMode;
}

/** Whether the user's own character has a mind kept (`cast.understudy !== "off"`, following carry from `cast.playerMind`). */
export function playerMindOf(read: Pick<ConfigRead, "value" | "setAt">): boolean {
  return understudyOf(read) !== "off";
}

/**
 * What a character's own agent is handed whole of its record when it starts (plan 3.2 §6.4), each a size in tokens that takes `~`
 * for all of it: the newest of what it has perceived and not taken in, the newest of what is on its mind, and its old mind files.
 * Nothing is cut to fit: what passes a size waits whole, counted in a line of its view and listed, one `self_read` call away.
 */
export interface CastStart {
  /** Tokens of the newest perceptions not yet taken in that are handed over whole; null: all of them. */
  newlyPerceivedTokens: number | null;
  /** Tokens of what is on the character's mind that are handed over whole, the newest touched first; null: all of it. */
  mindTokens: number | null;
  /** Tokens of the old mind files not yet filed that are handed over whole; null: every one. */
  importedTokens: number | null;
}

/** The sizes of a character's start, as shipped: ordinary play hands every perception over whole, and a backlog waits in the outline; a mind's newest whole and the rest listed; an old mind file is listed, never loaded. */
export const CAST_START_DEFAULTS: Readonly<CastStart> = Object.freeze({ newlyPerceivedTokens: 6000, mindTokens: 1500, importedTokens: 0 });

/** Each size of a character's start as a config file writes it, under `cast:`. */
export const CAST_START_DEFS = {
  newlyPerceivedTokens: {
    key: "cast.newlyPerceivedTokens",
    default: CAST_START_DEFAULTS.newlyPerceivedTokens,
    takes: { type: "whole", least: 0 },
    orNone: true,
    none: "all of it, on every start",
    perConnection: false,
    name: "Newest perceptions a character starts with",
    about: "Tokens of what a character has perceived and not yet taken in that its own agent is handed whole when it starts, the newest first. Nothing is cut to fit: what passes this waits whole, counted in a line with its size and listed in the character's outline, and the character opens it with self_read. An agent whose definition holds no self_read is handed all of it, since it could not open what waits. None: all of it is handed over on every start, however much waits.",
    effect: "turn",
  },
  mindTokens: {
    key: "cast.mindTokens",
    default: CAST_START_DEFAULTS.mindTokens,
    takes: { type: "whole", least: 0 },
    orNone: true,
    none: "all of it whole",
    perConnection: false,
    name: "What is on a character's mind, shown whole",
    about: "Tokens of what is on a character's mind that its own agent is handed whole, the newest first, each time its mind has changed. Nothing is cut to fit: what passes this is listed, one line each with its id and its size, and the character opens it with self_read. An agent whose definition holds no self_read is handed all of it. None: all of it whole.",
    effect: "turn",
  },
  importedTokens: {
    key: "cast.importedTokens",
    default: CAST_START_DEFAULTS.importedTokens,
    takes: { type: "whole", least: 0 },
    orNone: true,
    none: "every one whole, on every start",
    perConnection: false,
    name: "Old mind files a character starts with",
    about: "Tokens of a migrated character's old mind files, not yet filed, that its own agent is handed whole when it starts, in the order they were carried. As shipped none is: each is listed by its name and size, and the character opens one with self_read. An agent whose definition holds no self_read is handed every one whole, since it could not open them. None: every one is handed over whole on every start.",
    effect: "turn",
  },
} as const satisfies Record<keyof CastStart, Setting>;

/** The sizes of a character's start, as the levels set them. */
export function castStartOf(read: Pick<ConfigRead, "value">): CastStart {
  return {
    newlyPerceivedTokens: read.value(CAST_START_DEFS.newlyPerceivedTokens) as number | null,
    mindTokens: read.value(CAST_START_DEFS.mindTokens) as number | null,
    importedTokens: read.value(CAST_START_DEFS.importedTokens) as number | null,
  };
}

/**
 * Whether the Author may let a character's own words go out as the reply (the workflow `line`, plan 3.2.2 §2.1.5): where it is on, the
 * `role` view marks a character whose sheet trusts it as one that may answer as the reply; off, it marks none. Code refuses nothing by
 * it: the workflow says to use `line` only where the mark stands.
 */
export const CAST_LINE: Setting = {
  key: "cast.line",
  default: true,
  takes: { type: "yesNo" },
  perConnection: false,
  name: "Trusted characters may answer as the reply",
  about: "Whether the Author may let a character's own words go out as the reply, where you trusted that character on its sheet on the Cast page. On, the role the Author is given of a character on stage says that it may answer as the reply where its sheet trusts it; off, it says so of none, whatever their sheets say.",
  effect: "turn",
};

/** The cast's settings as its views read them: its numbers, and whether a trusted character may answer as the reply (`cast.line`). */
export interface CastViewSettings extends CastSettings {
  line: boolean;
}

/** The cast's views' settings as shipped. */
export const CAST_VIEW_DEFAULTS: Readonly<CastViewSettings> = Object.freeze({ ...CAST_DEFAULTS, line: CAST_LINE.default === true });

/** The cast's settings as the levels set them, for its tools and its views. */
export function castSettingsOf(read: Pick<ConfigRead, "value" | "numbers">): CastViewSettings {
  return { ...read.numbers(CAST_SETTING_DEFS), line: read.value(CAST_LINE) === true };
}

/** Every setting the cast lists on the Settings page, as a config file writes it (`cast.playerMind` is retired and read only for carry). */
export const CAST_SETTINGS: readonly Setting[] = [...Object.values(CAST_SETTING_DEFS), ...Object.values(CAST_START_DEFS), CAST_UNDERSTUDY, CAST_OBJECTIONS, CAST_LINE];

/** The prompt part every answer's sentences come from. */
export const CAST_ANSWERS = "cast-answers";

/** What the cast's tools are given by the host (the turn lane). */
export interface CastDeps {
  /** The store: its database holds the cast; each call reads its scope's user. */
  store: Store;
  /** The application's write queue: every write goes through it. */
  writes: Writes;
  /** The guidance files in force for the chat: the tools' descriptions and the answers' lines. */
  files: GuidanceFiles;
  /** Reads a bound source live in Lumiverse. */
  sources: SourceReader;
  /** Reads a Lumiverse book entry's text live, for a secret its marks hold that the chat holds no fact of yet; without it, such a secret cannot be held. */
  books?: BookReader;
  /** Turns the id the lore shows a secret by (`e-112#2`, `w-31`) into the fact it is; without it only today's own forms of a fact id are read. */
  secretFact?: SecretFactOf;
  /** The id the lore shows a secret's fact by (`e-112#2`, `w-31`; `world`: the chat's, for a world entry's), null for none; without it a held secret is shown by its fact alone. */
  secretShown?: (user: string, fact: FactId, world?: string) => Promise<string | null>;
  /** Finds a character's memories by the words of a cue through the index file; without it, recall reads every memory. */
  search?: MemorySearch;
  /** What keeps the values each line of the answers part was last said with in a chat, for the Prompts preview; none: nothing is kept. */
  lastUse?: LastUseKeeper;
  /** Where the whole of a write's answer is kept when its caller reads a receipt (plan §5.2), and a receipt's size; none: every answer is given whole. */
  receipts?: ReceiptKeeper;
  /** The user's setting for each lane in the chat: only `recall` asks it (the strengthening it records is a change of the story lane, which a Never holds back); the tools that write are held by the harness's gate before they run. */
  approvals?: Pick<ApprovalsPort, "permission">;
  /** Settings over `CAST_DEFAULTS`. */
  settings?: Partial<CastSettings>;
  /** The sizes of a character's start over `CAST_START_DEFAULTS`: what `cast_query` judges a mind grown by (`mindTokens`). */
  start?: Partial<CastStart>;
  /** The chat's jobs, as the Cast page reads them (`JobsOf`): what `cast_query` counts in hand and when a record was last put in order; absent: none. */
  jobs?: JobsOf;
  jobMembers?: JobMembers;
  /** A text's tokens at the chat's characters to a token (RPH's `tokens.charsPerToken`): what an answer counts the size of what it names by (plan 3.2 §7.1). Absent: no size is said. */
  tokens?: (text: string) => number;
  /**
   * The scene each of `turns` lies in as the story record stands at a reading of the chat (`at`: a turn, or its head for null), by its
   * id; null for a turn in none. The story record is the host's to read (the cast may not), so the host says it, and names a scene by its
   * id alone: its title is the record's words, which `self_read` never gives the character. Absent: nothing is read by scene.
   */
  scenes?: (scope: { user: string; chat: string }, at: string | null, turns: readonly string[]) => ReadonlyMap<string, string | null>;
  /** How an answer about a name, an id or a day that is not there offers the nearest (`engine.nearMatches`, `engine.nearDistance`), as the chat sets it for the engine's tools; the shipped values where absent. */
  near?: NearSettings;
  /** Milliseconds since 1970, for a row's time; `Date.now` when absent. */
  now?: () => number;
  /** Four-source look before making (`near: true` and post-make near list across world, caller-visible lore, story, and chat; task 4.66 (a)). */
  nearLook?: NearLookPort;
  /** The chat's map settings, for grid line of sight in `look`. */
  mapSettings?: MapConfig;
  /** The chat's improvising boxes and non-blocking improvised item recorder (`4.01-tasks.md` §4.67). */
  improvise?: ImprovisePort;
  /** Shared window reader for `perceive` (`table` and `landed`, task 4.72 (a)–(b)). */
  windows?: {
    read(scope: Scope, name: string): Promise<SharedWindowView | undefined>;
    /** The released reply's own session for a Keeper reading a turn's play; null when there is none. */
    playSession?(scope: Scope): string | null;
    playWindows?(scope: Scope): Promise<string[]>;
  };
  /** Turn ledger hooks for `perceive` (`landed` closures and "What landed otherwise", `table` beat lookup, and `replaced_later`; task 4.72). */
  ledger?: {
    recordLanded?(db: Database, user: string, turn: string, entry: { who: string; characterId?: string; what: string; window?: string; line?: string; source: string; writer: string }): void;
    closeLanded?(db: Database, user: string, chat: string, people: readonly string[], targetTurn: string, closer: { piece: string; run: string; agent: string; turn: string; at: number }): void;
    recordOverwrittenLater?(user: string, turn: string, entry: { who: string; turn: string; what: string; was?: string }): Promise<void> | void;
    tableBeat?(user: string, turn: string, table: string): string | null;
  };
}

/** How many near matches an answer lists, and how near a match must be. */
export type NearSettings = Pick<IfaceSettings, "nearMatches" | "nearDistance">;

/** How a call's answers offer near matches: the chat's settings for them, or the shipped values where the host gives none. */
export function nearOf(call: Pick<CastCall, "deps">): NearSettings {
  return call.deps.near ?? IFACE_DEFAULTS;
}

/** One call of a cast tool. */
export interface CastCall extends AreaCall {
  deps: CastDeps;
  settings: CastSettings;
}

/** A cast tool as code holds it: everything but its words. */
export type CastToolSpec = AreaSpec<CastCall>;

/** The answers' lines in force for the chat, as an agent of `as` is answered in where it is given (its own lines over the general ones); none when the part is switched off, so every answer is given with no words. */
export async function castLines(files: GuidanceFiles, as?: string): Promise<Lines> {
  const text = await files.read("prompts", CAST_ANSWERS, as);
  return text === undefined ? Lines.none() : Lines.parse(text, `.prompts/${CAST_ANSWERS}.md`);
}

/** What the one builder of host tools is given for the cast's: its answers' part and lines (each calling agent answered in its definition's), its call, and the throws it answers as the facts they are. */
export function castWords(deps: CastDeps, lines: Lines): AreaWords<CastCall> {
  const settings: CastSettings = { ...CAST_DEFAULTS, ...(deps.settings ?? {}) };
  // Each definition's lines read once for these tools: a character's own agent is answered in the character's wording, the Author in the general one.
  const byDefinition = new Map<string, Promise<Lines>>();
  return {
    part: CAST_ANSWERS,
    lines,
    linesAs: (definition) => {
      let read = byDefinition.get(definition);
      if (read === undefined) {
        read = castLines(deps.files, definition);
        byDefinition.set(definition, read);
      }
      return read;
    },
    ...(deps.lastUse !== undefined ? { lastUse: deps.lastUse } : {}),
    ...(deps.receipts !== undefined ? { receipts: deps.receipts } : {}),
    failed: (fault) => deps.store.env.failed?.(fault),
    call: (base) => ({ ...base, deps, settings }),
    // A turn joined to another, met unresolved: told as the fact, naming both, and nothing is written. Input the store cannot read: told in the cast's words.
    told: (error, call) => {
      if (error instanceof JoinedTurnError) return call.reply().line("turn_joined", { turn: error.turn, joined: error.joined }).line("nothing_recorded", {}).fail();
      if (error instanceof StoreInputError) return call.reply().line("store_unread", { why: error.message }).line("nothing_recorded", {}).fail();
      return undefined;
    },
  };
}

// ---------------------------------------------------------------- reading

/** Story time, where the chat keeps a clock: now, and a time as answers show it. */
export interface CastClock {
  /** Minutes since the world's epoch. */
  now: number;
  /** A time as answers show it; null while play has not set the clock (the blank world's, until a change moves it): a date nobody set is shown to nobody. */
  text(at: number): string | null;
  /** The day a time falls on as answers show it, which is how `text` opens (`Sat 1 Mar 2031`): what a long record is laid out and read by day under; null as `text` is. */
  day(at: number): string | null;
}

/**
 * The chat's story time at a turn, or at its head, read as the story record reads it (`storyClock`): from the world the state is
 * played on, the blank one for a chat that names none, and a world attached later once the state is upgraded to it. Null for a
 * chat the store does not hold, or a state whose world it cannot find. Shown as the engine's own tools show a time, once the
 * clock is a recorded value (`clockRecorded`); its minutes count from the first, so memories are dated and fade all the same.
 */
export function castClock(store: Store, user: string, chat: string, turn: string | null): CastClock | null {
  const u = store.user(user);
  if (u.chat(chat) === null) return null;
  const folded = (turn === null ? u.projectedHead(chat) : u.stateAt(turn)).state;
  const state = folded.world;
  const doc = store.env.worlds(state.revision);
  if (doc === undefined) return null;
  const world = store.env.registry.context(doc, state).world;
  const cal = calendarOf(world);
  const shown = clockRecorded(folded);
  const here = placeOfEntity(state, world.pov);
  return { now: state.clock, text: (at) => (shown ? formatClock(cal, at, placeOffset(world, at, here)) : null), day: (at) => (shown ? formatDay(cal, at, placeOffset(world, at, here)) : null) };
}

/** Async off-thread version of `castClock`: runs long uncached folds on a worker thread so RPE's event loop is never blocked. */
export function castClockOffThread(store: Store, user: string, chat: string, turn: string | null): Promise<CastClock | null> {
  return store.afar(() => castClock(store, user, chat, turn));
}

/** A row's date in story time as answers and views show it (`{ date }`), or nothing: it has none, or the clock shows none yet. */
export function datedAt(clock: CastClock | null, at: number | null): { date: string } | Record<string, never> {
  const text = at === null || clock === null ? null : clock.text(at);
  return text === null ? {} : { date: text };
}

/** What a call reads: the user's store, the chats whose characters it knows, the rows on its path, and story time. */
export interface CastReading {
  store: Store;
  user: UserStore;
  /** The call's chat, then each chat it was branched from. */
  chats: string[];
  record: CastRecord;
  jobMembers?: Member[];
  clock: CastClock | null;
}

/**
 * The cast a call reads: at its turn, or at the chat's head when it has none; a call made in a job reads what that job wrote at
 * once. A line says what is missing when the scope names a chat or a turn the store does not have.
 */
export function readingOr(call: CastCall, reply: Reply): CastReading | null {
  const user = call.deps.store.user(call.scope.user);
  if (user.chat(call.scope.chat) === null) {
    reply.line("no_chat", { id: call.scope.chat }).fail();
    return null;
  }
  const turn = call.scope.turn ?? null;
  if (turn !== null && user.turn(turn)?.chat !== call.scope.chat) {
    reply.line("no_turn", { id: turn }).fail();
    return null;
  }
  return {
    store: call.deps.store,
    user,
    chats: chatLine(user, call.scope.chat),
    record: CastRecord.read(call.deps.store, call.scope.user, castAt(user, call.scope.chat, turn), call.agent.job ?? null),
    clock: castClock(call.deps.store, call.scope.user, call.scope.chat, turn),
  };
}

/** Like `readingOr`, running cold or long folds off RPE's main thread via `store.afar` so cast tools never stall the event loop. */
export async function readingOrOffThread(call: CastCall, reply: Reply): Promise<CastReading | null> {
  const user = call.deps.store.user(call.scope.user);
  if (user.chat(call.scope.chat) === null) {
    reply.line("no_chat", { id: call.scope.chat }).fail();
    return null;
  }
  const turn = call.scope.turn ?? null;
  if (turn !== null && user.turn(turn)?.chat !== call.scope.chat) {
    reply.line("no_turn", { id: turn }).fail();
    return null;
  }
  const chats = chatLine(user, call.scope.chat);
  const { record, clock } = await call.deps.store.afar(() => ({
    record: CastRecord.read(call.deps.store, call.scope.user, castAt(user, call.scope.chat, turn), call.agent.job ?? null),
    clock: castClock(call.deps.store, call.scope.user, call.scope.chat, turn),
  }));
  const reading: CastReading = { store: call.deps.store, user, chats, record, clock };
  const { agent, scope, deps } = call;
  if (await deps.store.afar(() => obsoletePersonal(deps.store, scope, agent))) {
    reply.line("plays_none", { tool: call.tool }).fail();
    return null;
  }
  if (agent.job !== undefined && playsGroup(agent)) {
    const group = agent.plays === undefined ? undefined : groupsOn(record, charactersOf(deps.store.db, scope.user, chats)).get(groupKey(agent.plays));
    reading.jobMembers = group && deps.jobMembers ? await deps.jobMembers(scope, agent.job, group) : [];
  }
  return reading;
}

/** The nearest of `ids` to what was said, no more than an answer about a name that is not there lists (`near`, the chat's `engine.nearMatches`): offered where an id is none of the character's. */
export function nearIds(said: string, ids: readonly string[], near: NearSettings): string[] {
  return nearestOf(said, ids, near).slice(0, near.nearMatches);
}

// ---------------------------------------------------------------- what answers show

/** A character as answers name it. */
export function whoView(character: Pick<Character, "id" | "name">): JsonObject {
  return { id: character.id, name: character.name };
}

/** An item's fields as answers show them: a carried mind file shows its text, as it was attached, where the item names its version. */
function fields(reading: CastReading, item: CastItem): JsonObject {
  if (item.fields.kind !== IMPORTED_KIND) return castFields(item.part, item.fields);
  const { version: _version, ...rest } = item.fields;
  return { ...rest, text: importedText(reading.store.db, reading.user.id, item) };
}

/**
 * An item as it stands, as answers show it: its id, its fields, its date in story time, the message
 * of the turn that first wrote it and of the one that last did (null: this turn's reply, not saved
 * yet), and whether it was dropped. With `history`, every write of it on the path, oldest first.
 */
export function itemView(reading: CastReading, item: CastItem, history = false): JsonObject {
  const { record, clock } = reading;
  const out: JsonObject = { id: item.id, ...fields(reading, item), ...datedAt(clock, item.at) };
  out.since = record.at.replyOf(item.opened);
  out.touched = record.at.replyOf(item.touched);
  if (item.dropped) out.dropped = true;
  if (history) out.history = item.rows.map((r) => ({ touched: record.at.replyOf(r.turn), by: r.by, wrote: castFields(item.part, r.value) }));
  return out;
}

/** The base as answers show it: each part's text and version; with `history`, every version of each, oldest first. */
export function baseView(current: ReadonlyMap<string, BaseVersion>, all: readonly BaseVersion[] | null): JsonObject {
  const out: JsonObject = {};
  for (const [part, v] of current) {
    out[part] = all === null ? { text: v.text, version: v.version } : all.filter((x) => x.part === part).map((x) => ({ version: x.version, text: x.text, by: x.by }));
  }
  return out;
}

/** The growth the Author accepted for a character, each change with its date in story time: what is laid over the base wherever the base is shown (one a reflection only proposed counts once the Author accepts it). */
export function growthOver(reading: Pick<CastReading, "record" | "clock">, character: string): JsonObject[] {
  return reading.record
    .of(character, "growth")
    .filter((g) => g.fields.proposed !== true)
    .map((g) => ({ ...g.fields, ...datedAt(reading.clock, g.at) }));
}

/** A source as answers show it: what it is, which side it defines, its title now, and whether it is gone or newer than the base. */
export function sourceView(s: SourceState): JsonObject {
  return {
    kind: s.kind,
    id: s.ref,
    ...(s.defines !== null ? { defines: s.defines } : {}),
    ...(s.title !== null ? { title: s.title } : { gone: true }),
    ...(s.newer ? { newer_than_base: true } : {}),
  };
}

/** Detects cast item field writes tagged to an earlier turn that overwrite values last set by a later turn on the active chat path (`4.01-means.md` §5.6, task 4.72 (d)). */
export function findCastOverwrites(
  store: Store,
  user: string,
  chat: string,
  writerTurn: string | null,
  writes: readonly { n?: number; op?: string; name?: string; character: string; part: RowPart; item: string | null; value: JsonObject }[],
): { writerTurn: string; hits: OverwriteHit[] } | null {
  const userStore = store.user(user);
  const ctx = laterPathContext(userStore, chat, writerTurn);
  if (ctx === null) return null;
  const headCast = CastRecord.read(store, user, castAt(userStore, chat, null));
  const chats = chatLine(userStore, chat);
  const hits: OverwriteHit[] = [];
  for (const w of writes) {
    if (w.item === null) continue;
    const headItem = headCast.items.get(w.item);
    if (headItem === undefined) continue;
    for (const field of Object.keys(w.value)) {
      if (field.startsWith("_") || field === "tokens" || field === "standing") continue;
      const latestRow = headItem.rows.findLast((row) => Object.hasOwn(row.value, field));
      const rowOrder = latestRow === undefined ? -1 : (headCast.at.order.get(latestRow.turn) ?? -1) + 1;
      if (latestRow !== undefined && isLaterTurn({ turn: latestRow.turn, n: rowOrder }, ctx)) {
        const prevVal = field === "drop" ? headItem.dropped : headItem.fields[field];
        if (JSON.stringify(w.value[field] ?? null) === JSON.stringify(prevVal ?? null)) continue;
        const whoLabel = w.name ?? findCharacter(store.db, user, chats, w.character)?.name ?? w.character;
        const was = field === "drop" ? (headItem.dropped ? "dropped" : "standing") : formatWasValue(headItem.fields[field]);
        hits.push({
          ...(w.n !== undefined ? { n: w.n } : {}),
          ...(w.op !== undefined ? { op: w.op } : {}),
          turn: latestRow.turn,
          what: `${whoLabel}'s ${w.part} (${field})`,
          was,
        });
      }
    }
  }
  return { writerTurn: ctx.writerTurn, hits: dedupeOverwrites(hits) };
}

/** Emits `replaced_later` lines on `reply` and records each cast overwrite on the turn ledger when wired. */
export async function reportCastOverwrites(call: CastCall, reply: Reply, found: { writerTurn: string; hits: OverwriteHit[] } | null): Promise<void> {
  if (found === null || found.hits.length === 0) return;
  await reportOverwrites(reply, found.hits, {
    user: call.scope.user,
    writerTurn: found.writerTurn,
    who: call.agent.key ?? call.agent.definition,
    record: call.deps.ledger?.recordOverwrittenLater,
  });
}
