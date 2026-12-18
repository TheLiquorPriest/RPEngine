// The turn lane's settings (plan §5.4 "Config", Appendix D.1), from the config files of the chat's
// levels (`RPE-global.yml` shipped and global, the chat's `RPE.yml`), the nearer level's value over the
// farther one's, mapping by mapping. Each is a setting with a default, declared in `TURN_SETTINGS`, which
// the reader takes every value through and the Settings page lists; the defaults are here and nowhere
// else. A value a setting does not take is logged with its file and passed over, and the default
// holds; it never stops a turn.
//
//   turn:
//     lead: null                 the agent definition that leads a turn, RPH's setting; the shipped RPE-global.yml names it
//                                (author), and nothing in code does: with no level naming one, no turn is played
//     passConnection: <name>     the connection a request with no tag is passed on to (global level only;
//                                absent: the default connection)
//     maxRequestChars: 2000      the most characters a request beside his words may hold
//     askAtOutline: false        whether to ask the player about the outline
//     outlineWindow: outline     the shared window that holds a turn's outline
//     hoursWindow: sandbox       the shared window that holds each beat's hour
//     toldWindow: told           the shared window that holds what was settled for those who are told
//     onNextMessage: ask         what happens to a message sent while the last turn is still being recorded (ask, wait, go on)
//   sessions:
//     carry: continuing          what a session carries between turns: continuing, records or nothing
//   limits:
//     previousRunSeconds: ~      seconds a turn waits for the run of the turn before it, then stops it; none: until it ends
//   history:
//     hiddenReadable: false      agents may read the messages the player hid from the prompt
//     window: 40                 the latest this many of the chat's messages stay in the prompt; null keeps them all
//     windowTokens: null         the most tokens the kept history messages may take; null is off
//     step: null                 lets the window grow by this many before it is cut back to its size; null is off
//     hold: false                keeps a message the story record does not cover in the prompt: true or false,
//                                or { on: true, maxMessages: 40 }, maxMessages being the most it holds past the window
//     hide:                      old messages RPE hides in Lumiverse after a turn (they leave its prompt and its own chat memory)
//       by: off                  off, messages or tokens: what counts what stays shown since the latest message
//       keep: 200                messages kept shown, by messages
//       keepTokens: 100000       tokens of text kept shown, by tokens
//       coveredOnly: true        only messages the story record covers are hidden
//       batch: 100               ids a call to Lumiverse (at most 500, which it takes)
//       pauseMs: 1000            milliseconds between two calls
//   briefing:
//     editedTokens: null         tokens the briefing's "Since the last turn" spends on replies edited after their
//                                turns, told in full, the newest first; the rest named in one line; null tells all
//     deletedTokens: 1000        tokens it spends quoting the first words of the replies of turns a delete took; the rest
//                                by message numbers in one line
//     deletedWords: 24           words of each such reply it quotes
//     notAppliedTokens: 1500     tokens it spends listing what no longer applies after a flip; past it, a count
//     jobTokens: 1500            tokens it spends listing, thing by thing, what each finished job changed; past it, a count
//     jobReportChars: 1500       characters of each finished job's report it carries; past them, job_read reads the rest
//   reply:
//     lastText: false            a turn that ends with no reply sends the Author's last plain text in place of the error line
//     thinkingEveryMs: 250       milliseconds the agents' thinking is gathered before it goes to the chat's thinking block
//     thinkingChars: ~           characters of a turn's thinking the chat's thinking block is given; none: all of it
//   tools:
//     receiptTokens: 1500        tokens a tool that writes answers with at most, as a receipt: what it wrote, under which ids, and what
//                                did not add up; the whole answer is kept in a file of the turn the receipt names; null: every tool
//                                answers whole
//   lore:
//     choiceStands: false        the lore entries the Author let go last turn, whose text has not changed since, start the next turn
//                                let go, each as its one line, to come back whole when it asks; false: every turn starts with every
//                                entry whole
//   usage:
//     rowsKeptDays: ~            days the row of each model call is kept (global level only); null: for good
//     weights:                   what each kind of token counts in the weighted figure, a token sent fresh counting 1 (global
//                                level only); shipped as the terms of one provider, and a connection can have its own under
//                                connections.<connection>.usage.weights
//       cacheRead: 0.1           a token read from the provider's cache
//       cacheWrite: 1.25         a token written to it
//       cacheWriteLong: 2        a token written to it by a call that asked the cache's long lifetime
//       output: 5                a token the model wrote
//
// With them, the settings of the areas the turn lane hands a chat's work to, each group declared by its
// area (`cast:`, `story:`, `worldState:`, `engine:`): read here for the chat, at every level. The areas
// the lane makes once for every chat (the store, the lore and its index, the story's facts) are given
// theirs from the levels every chat shares (`globalConfig`), when RPE starts. Every value is read
// through the one reader of the config levels (`src/app/config-read.ts`), which logs what it passes over.

import type { FilesPort, Log } from "rp-harness/contracts";
import type { Carry, LanePermission, Scope } from "../app/host-contracts";
import { type ConfigRead, diskTextsNow, portTexts, readConfig } from "../app/config-read";
import type { Setting } from "../app/setting-list";
import { CAST_OBJECTIONS, CAST_PLAYER_MIND, CAST_SETTINGS_RETIRED, CAST_START_DEFAULTS, CAST_UNDERSTUDY, CAST_VIEW_DEFAULTS, castSettingsOf, type CastStart, castStartOf, type CastViewSettings, type ObjectionMode, objectionsOf, type UnderstudyMode, understudyOf } from "../cast";
import { IFACE_DEFAULTS, IFACE_SETTING_DEFS, type IfaceSettings } from "../iface";
import { MAP_DEFAULTS, MAP_SETTINGS, type MapConfig, mapConfigRead } from "../iface/map";
import { type BuildFurtherMode, WORLD_STATE_DEFAULTS, WORLD_STATE_SETTING_DEFS, type WorldStateSettings } from "../store";
import { TAP_DEFAULTS, TAP_SETTINGS, type TapSettings, tapSettingsRead } from "../play/settings";
import { PLACES_DEFAULTS, PLACES_SETTING_DEFS, type PlacesSettings } from "../places";
import { QUESTS_DEFAULTS, QUESTS_SETTING_DEFS, type QuestsSettings } from "../quests/settings";
import { STORY_DEFAULTS, STORY_SETTING_DEFS, STORY_SETTINGS_RETIRED, STORY_SO_FAR_SETTING_DEFS, type StorySettings } from "../story";
import { STORY_SO_FAR_DEFAULTS, type StorySoFarSettings } from "../story/sofar";
import { HIDE_BY, HIDE_DEFAULTS, type HideBy, type HideSettings } from "../story/hide/plan";
import { WINDOW_DEFAULTS, type WindowSettings } from "../story/window";
import {
  IMPROVISE_COMMITMENTS_CHOICES,
  IMPROVISE_DEFAULTS,
  IMPROVISE_DETAIL_CHOICES,
  IMPROVISE_FACTS_CHOICES,
  IMPROVISE_LORE_CHOICES,
  IMPROVISE_PAST_CHOICES,
  IMPROVISE_THINGS_CHOICES,
  type ImproviseBoxes,
  type ImproviseCommitmentsBox,
  type ImproviseDetailBox,
  type ImproviseFactsBox,
  type ImproviseLoreBox,
  type ImprovisePastBox,
  type ImproviseThingsBox,
} from "../shared/improvise";
import { sharedLevels } from "../tree";
import type { UsageWeights, Weights } from "./usage";
import { SETTINGS as RPH_SETTINGS } from "rp-harness/helpers";

/** RPH's room kept for the answer (`compaction.reserveTokens`), declared by RPH alone: the room the door's trim leaves a reply whose request names none. */
const RESERVE =
  RPH_SETTINGS.find((s) => s.key === "compaction.reserveTokens") ??
  (() => {
    throw new Error("rp-harness declares no compaction.reserveTokens setting.");
  })();

/** The agent definition that leads a turn (`turn.lead`), declared by RPH alone (its jobs read it too): RPE reads it for each turn. */
const LEAD =
  RPH_SETTINGS.find((s) => s.key === "turn.lead") ??
  (() => {
    throw new Error("rp-harness declares no turn.lead setting.");
  })();

/** The agent definition that answers a reading tool's question (`tools.reader`), declared by RPH alone. */
const READER = RPH_SETTINGS.find((s) => s.key === "tools.reader");

/** RPH's switch for going on with a turn that stopped (`resume.turns`), read so that the line of a stopped turn says its work is kept only where it is. */
const RESUME_TURNS =
  RPH_SETTINGS.find((s) => s.key === "resume.turns") ??
  (() => {
    throw new Error("rp-harness declares no resume.turns setting.");
  })();

/** RPH's silence before a progress line (`progress.silenceSeconds`): while the chat's block is given no more thinking, RPE keeps the turn alive by it. */
const SILENCE =
  RPH_SETTINGS.find((s) => s.key === "progress.silenceSeconds") ??
  (() => {
    throw new Error("rp-harness declares no progress.silenceSeconds setting.");
  })();

/** RPH's ratio of characters to a token (`tokens.charsPerToken`), at which its model layer counts a prompt (`ModelsApi.count`): every budget a turn fills is counted at it. */
const CHARS_PER_TOKEN =
  RPH_SETTINGS.find((s) => s.key === "tokens.charsPerToken") ??
  (() => {
    throw new Error("rp-harness declares no tokens.charsPerToken setting.");
  })();

/** RPH's reply settings read by the Author's start (`turn:start`, patch 4.01 §1): how many parts may be written at once, whether parts release in order, and the reply form. */
const REPLY_PARTS_AT_ONCE = RPH_SETTINGS.find((s) => s.key === "reply.partsAtOnce");
const REPLY_RELEASE_PARTS = RPH_SETTINGS.find((s) => s.key === "reply.releaseParts");
const REPLY_FORM = RPH_SETTINGS.find((s) => s.key === "reply.form");
const REPLY_FORMS = RPH_SETTINGS.find((s) => s.key === "connections.<connection>.reply.form");

export interface TurnSettings {
  /** The agent definition that leads a turn, as the config names it; null where no level does, and no turn is played. */
  lead: string | null;
  /** The agent definition that answers a reading tool's question (`tools.reader`), or null when set to none. */
  reader: string | null;
  /** Whether a turn that stopped before it finished is kept to go on with (RPH's `resume.turns`). */
  resumeTurns: boolean;
  carry: Carry;
  /** How long a turn waits for the previous turn's run, in milliseconds; null: until it ends. */
  previousRunMs: number | null;
  hiddenReadable: boolean;
  /** A turn that ends with no reply sends the Author's last plain text to Lumiverse in place of the error line (plan §10.7). */
  lastText: boolean;
  /** The most milliseconds the agents' thinking is gathered before it goes to the chat's thinking block. */
  thinkingEveryMs: number;
  /** The characters of a turn's thinking the chat's thinking block is given; null: all of it. */
  thinkingChars: number | null;
  /** RPH's silence before its progress line (`progress.silenceSeconds`), in milliseconds: the same silence keeps a turn alive while the chat is given no thinking. */
  silenceMs: number;
  /** Tokens the replies edited after their turns may take in full in a briefing; null for no bound. */
  editedBudget: number | null;
  /** Tokens the briefing spends quoting the first words of the replies of turns a delete took. */
  deletedBudget: number;
  /** Words of each deleted turn's reply the briefing quotes. */
  deletedWords: number;
  /** Tokens the briefing spends listing what no longer applies after a flip. */
  notAppliedBudget: number;
  /** Tokens the briefing spends listing what each finished job changed, change by change. */
  jobBudget: number;
  /** Characters of each finished job's report the briefing carries; the rest is read with `job_read`. */
  jobReport: number;
  /** The history window (`src/story/window`). */
  window: WindowSettings;
  /** Old messages RPE hides in Lumiverse after a turn (`history.hide.*`, plan 3.2.1 item 11); off as shipped. */
  hide: HideSettings;
  /** The cast's tools and views, for the chat: its numbers, and whether a trusted character may answer as the reply (`cast.line`). */
  cast: CastViewSettings;
  /** What a character's own agent is handed whole of its record when it starts, for the chat (`cast.newlyPerceivedTokens`, `cast.importedTokens`; plan 3.2 §6.4): null, all of it. */
  castStart: CastStart;
  /** The story's tools, for the chat. */
  story: StorySettings;
  /** What a place's answers and lines show, for the chat (`places.*`, registered by the story's area). */
  places: PlacesSettings;
  /** What the quests' answers and records page show, for the chat (`quests.*`). */
  quests: QuestsSettings;
  /** The story so far in the briefing. */
  storySoFar: StorySoFarSettings;
  /** The world state in the briefing. */
  worldState: WorldStateSettings;
  /** The engine's tools, for the chat. */
  engine: IfaceSettings;
  /** The map's settings, for the chat. */
  map: MapConfig;
  /** RPH's room kept for the answer, in tokens (`compaction.reserveTokens`). */
  reserve: number;
  /** RPH's characters to a token for the chat (`tokens.charsPerToken`), the model layer's count: every budget the turn fills is counted at it. */
  charsPerToken: number;
  /** The turns a chat's list gives when the page names no limit (`turns.page`), and the most one page may ask (`turns.maxPage`). */
  turnsPage: { size: number; most: number };
  /** The most characters a request's words may hold (`turn.maxRequestChars`); one past it is not kept. */
  requestsTextMost: number;
  /** The taps' bounds, for the chat (`src/play/settings.ts`). */
  taps: TapSettings;
  /** Whose messages are the chat's story (`story.from`), and, read with `replies`, whether his newest message is the turn's direction (`story.newest`): briefing facts (R-176). */
  storyFrom: StoryFrom;
  storyNewest: StoryNewest;
  /** The most characters of a gap check's hit in the state or the story record (`tools.gap.snippetChars`). */
  gapSnippet: number;
  /** Tokens a tool that writes answers with at most, as a receipt whose whole answer is kept in a file of the turn (`tools.receiptTokens`, plan §5.2); null: every tool answers whole. */
  receiptTokens: number | null;
  /** Whether the lead's choice of the lore stands into the next turn (`lore.choiceStands`, plan 3.2 §6.1): the entries it let go last turn, their text unchanged, start the turn let go. */
  choiceStands: boolean;
  /** What a write to each lane does (`permissions.<lane>`), and a call of a tool outside RPE (`external`): the user's, per chat, read at every level. */
  permissions: Readonly<Record<"story" | "engine" | "external", LanePermission>>;
  /** Where a revision's reply goes once its run released it (`turn.revise.reply`, plan 3.2.2 build 4 §2.1.10): a new swipe of the revised reply, or text kept for him to paste. */
  reviseReply: ReviseReply;
  /** The name of the shared window that holds a turn's outline (`turn.outlineWindow`, patch 4.01 §4.2). */
  outlineWindow: string;
  /** Whether the player wants to be asked about the outline. */
  askAtOutline: boolean;
  /** The name of the shared window that holds each beat's hour (`turn.hoursWindow`, patch 4.01 §4.2). */
  hoursWindow: string;
  /** The name of the shared window that holds what was settled for those who are told (`turn.toldWindow`, patch 4.01 §4.2). */
  toldWindow: string;
  /** What happens to a message sent while the last turn's record is still being written (`turn.onNextMessage`, patch 4.01 §4.2). */
  onNextMessage: OnNextMessage;
  /** Whether agents are shown the calls, tokens and minutes of a turn's work (`turn.figuresToAgents`, patch 4.01 §4.2). */
  figuresToAgents: boolean;
  /** How many parts of one reply may be written at once (`reply.partsAtOnce`, RPH setting). */
  replyPartsAtOnce: number;
  /** Whether a reply may be released part by part, in order (`reply.releaseParts`, RPH setting). */
  replyReleaseParts: boolean;
  /** Seconds a non-streaming reply waits before ending the generation with `reply_held` while the turn goes on (`reply.wholeHoldSeconds`, patch 4.01 §4.2). */
  wholeHoldSeconds: number;
  /** Whether `reply.wholeHoldSeconds` was explicitly set in a config file (over the shipped default). */
  wholeHoldSet: boolean;
  /** How replies are marked on the default connection (`reply.form`, RPH setting), and any per-connection overrides. */
  replyForm: "tags" | "two-step";
  replyForms: Readonly<Record<string, "tags" | "two-step">>;
  /** The six improvising boxes (`improvise.<kind>`, patch 4.01 §4.2, task 4.67): chat's value over user's over shipped. */
  improvise: ImproviseBoxes;
  /** How far the user's character's understudy plays them (`cast.understudy`, carrying `cast.playerMind`, task 4.73 (a)). */
  understudy: UnderstudyMode;
  /** What becomes of a person's objection to what was settled for them (`cast.objections`, task 4.73 (d)). */
  objections: ObjectionMode;
}

/** Whose messages are the story: as Lumiverse has it, everyone's, or the replies alone (R-176). */
export type StoryFrom = "lumiverse" | "everyone" | "replies";
/** With the replies as the story, his newest message: the turn's direction, or left out. */
export type StoryNewest = "directive" | "leave_out";
export const STORY_FROM: readonly StoryFrom[] = ["lumiverse", "everyone", "replies"];
export const STORY_NEWEST: readonly StoryNewest[] = ["directive", "leave_out"];
/** What a lane's writes may be set to, as the contract names them. */
export const LANE_PERMISSIONS: readonly LanePermission[] = ["auto", "confirm", "never"];
/** Where a revision's reply goes: a new swipe of the reply it revises, added through Lumiverse's route, or text kept for him to paste. */
export type ReviseReply = "swipe" | "paste";
export const REVISE_REPLY: readonly ReviseReply[] = ["swipe", "paste"];
/** What happens to a message sent while the last turn's record is still being written (`turn.onNextMessage`, patch 4.01 §4.2). */
export type OnNextMessage = "ask" | "wait" | "stop" | "go on";
export const ON_NEXT_MESSAGE: readonly OnNextMessage[] = ["ask", "wait", "stop", "go on"];

/** The defaults, where no level sets a value. */
export const TURN_DEFAULTS: Readonly<TurnSettings> = Object.freeze({
  // Plan §13.1, §17.2: who leads is the shipped config's line (`RPE-global.yml` `turn.lead: author`), never code's choice.
  lead: null,
  // RPH's own default (`tools.reader`), read from its file where a level sets it.
  reader: "reader",
  // RPH's own default (`resume.turns`), read from its file where a level sets it.
  resumeTurns: true,
  // Appendix D.1: continuing, until the session measurement says otherwise.
  carry: "continuing",
  // §2.1 point 4 (17 Nov): the next turn waits for the previous turn's run to end.
  previousRunMs: null,
  // Appendix D.1: as today's setting, which is off.
  hiddenReadable: false,
  // Appendix D.1: "When the Author ends with no reply: a plain error line in Lumiverse".
  lastText: false,
  // Lumiverse lays its thinking block out again at each piece: gathered over a quarter of a second, it is sent at most four times a
  // second, which a reader cannot tell from as it is written (measured, release 3.2.2 build 1: 15 ms a piece at 300K characters).
  thinkingEveryMs: 250,
  // The owner's word: an agent's thinking reaches him as it arrives. All of it goes to the chat as shipped; a bound is his to set.
  thinkingChars: null,
  // RPH's own default (`progress.silenceSeconds`), read from its file where a level sets it.
  silenceMs: (SILENCE.default as number) * 1000,
  // Plan §6.3 l.628: every edited reply is told with its old and new text whole, however many a carried chat brings to its first turn.
  // A bound is his to set, off as shipped.
  editedBudget: null,
  // PlanTurnKinds-3: the turns a delete took, quoted while they fit; what a flip stopped, listed while it fits.
  deletedBudget: 1000,
  deletedWords: 24,
  notAppliedBudget: 1500,
  // PlanTurnKinds-5: what each finished job changed, listed while it fits; the rest counted, and all of it on the Jobs page.
  jobBudget: 1500,
  // A finished job's report is the job's own accounting, of any length: an ordinary one (a paragraph or two) is carried whole, a long one
  // cut, the line naming job_read for the rest. Its brief is the starter's own words, never told back.
  jobReport: 1500,
  // Appendix D.1, as the window's own module keeps them.
  window: WINDOW_DEFAULTS,
  // Plan 3.2.1 item 11: off as shipped; the rest as the hide's own module keeps them.
  hide: HIDE_DEFAULTS,
  // Appendix D.1, as each area keeps its own.
  cast: CAST_VIEW_DEFAULTS,
  castStart: CAST_START_DEFAULTS,
  story: STORY_DEFAULTS,
  places: PLACES_DEFAULTS,
  quests: QUESTS_DEFAULTS,
  storySoFar: STORY_SO_FAR_DEFAULTS,
  worldState: WORLD_STATE_DEFAULTS,
  engine: IFACE_DEFAULTS,
  map: MAP_DEFAULTS,
  // RPH's own default.
  reserve: RESERVE.default as number,
  charsPerToken: CHARS_PER_TOKEN.default as number,
  // The first build's fixed page sizes, made settings.
  turnsPage: { size: 10, most: 500 },
  requestsTextMost: 2000,
  taps: TAP_DEFAULTS,
  // R-176: today's values, carried.
  storyFrom: "lumiverse",
  storyNewest: "directive",
  gapSnippet: 240,
  // The plan's §5.2: a receipt of a call of a few dozen operations, its ids and its report lines, fits it; the answers it replaces ran to tens of thousands of characters.
  receiptTokens: 1500,
  // The plan's §6.1: off as shipped, so a turn starts with every activated entry whole unless the user says the Author's choice stands.
  choiceStands: false,
  // Appendix D.1: "Write permission, each lane: Auto"; the external tier has its own, with the same three values.
  permissions: { story: "auto", engine: "auto", external: "auto" } satisfies TurnSettings["permissions"],
  // Ruled by the lead (plan 3.2.2 build 4 §2.1.10): the revised reply goes as a new swipe over RPE's own connection; paste is his choice.
  reviseReply: "swipe",
  // Patch 4.01 §1.4 & §4.2: the three shared windows RPE reads for a turn's outline, hours and told beats.
  outlineWindow: "outline",
  askAtOutline: false,
  hoursWindow: "sandbox",
  toldWindow: "told",
  onNextMessage: "ask",
  figuresToAgents: false,
  replyPartsAtOnce: 1,
  replyReleaseParts: false,
  wholeHoldSeconds: 540,
  wholeHoldSet: false,
  replyForm: "tags",
  replyForms: {},
  understudy: "spirit",
  objections: "kept",
  improvise: IMPROVISE_DEFAULTS,
});

const CARRIES: readonly Carry[] = ["continuing", "records", "nothing"];

/** Each setting as the files write it, by the name this file reads it under. Each is in force from the next turn, but the connection for requests with no tag, read at each. */
const DEFS = {
  carry: {
    key: "sessions.carry",
    default: TURN_DEFAULTS.carry,
    takes: { type: "oneOf", values: CARRIES },
    perConnection: false,
    name: "Context carried in a session",
    about: "What an agent's session carries between turns: continuing, records or nothing. It is read only for an agent whose definition you keep whole from an earlier build. Every other agent that stands goes on from its own earlier work.",
    effect: "turn",
    row: "How context is carried in a session",
  },
  previousRun: {
    key: "limits.previousRunSeconds",
    default: null,
    takes: { type: "number", least: 0 },
    orNone: true,
    none: "until it ends",
    perConnection: false,
    name: "Wait for the previous run",
    about: "Seconds a turn waits for the run of the turn before it; then that run is stopped. None: it waits until that run ends.",
    effect: "turn",
    row: "Wait for the previous turn's run",
  },
  hiddenReadable: {
    key: "history.hiddenReadable",
    default: TURN_DEFAULTS.hiddenReadable,
    takes: { type: "yesNo" },
    perConnection: false,
    name: "Hidden messages readable",
    about: "Agents may read the messages you hid from the prompt. Then what you hid before the first message the prompt holds counts as history out of the prompt: the story so far stands in for it, and the Story page and the window's marker count it.",
    effect: "turn",
    row: "Hidden messages readable by agents",
  },
  lastText: {
    key: "reply.lastText",
    default: TURN_DEFAULTS.lastText,
    takes: { type: "yesNo" },
    perConnection: false,
    name: "Last text as the reply",
    about: "A turn that ends with no reply sends the Author's last plain text in place of the error line.",
    effect: "turn",
    row: "When the Author ends with no reply",
  },
  thinkingEveryMs: {
    key: "reply.thinkingEveryMs",
    default: TURN_DEFAULTS.thinkingEveryMs,
    takes: { type: "whole", least: 1 },
    advice: [
      { below: 50, says: "The thinking goes to the chat almost as it is written: Lumiverse lays its thinking block out again at each piece, and a long turn's thinking makes the chat's page slow." },
      { above: 10_000, says: "The chat's thinking block moves only every ten seconds or more." },
    ],
    perConnection: false,
    name: "Thinking sent to the chat every",
    about: "Milliseconds the agents' thinking is gathered before it goes to the chat's thinking block, in order and whole; a progress line or the reply's text sends what is gathered at once.",
    effect: "turn",
    row: "Thinking block in the chat",
  },
  thinkingChars: {
    key: "reply.thinkingChars",
    default: TURN_DEFAULTS.thinkingChars,
    takes: { type: "whole", least: 0 },
    orNone: true,
    none: "all of it",
    advice: [{ above: 400_000, says: "Lumiverse lays its whole thinking block out again at each piece it is sent: past a few hundred thousand characters, each costs the chat's page tens of milliseconds." }],
    perConnection: false,
    name: "Thinking the chat's block is given",
    about:
      "Characters of a turn's thinking the chat's thinking block is given; past them it says once that the thinking goes on and shows only the progress lines. None, as shipped: all of it. Lumiverse lays the whole block out again at each piece it is sent, so with the thinking sent every quarter of a second the block costs the chat's page about 6% of its time once it holds 300,000 characters, a fifth at a million and two fifths at two million: set a number here if the chat's page grows slow in long turns. The Live and Turn pages hold the thinking whole either way.",
    effect: "turn",
    row: "Thinking block in the chat",
  },
  editedBudget: {
    key: "briefing.editedTokens",
    default: TURN_DEFAULTS.editedBudget,
    takes: { type: "whole", least: 0 },
    orNone: true,
    none: "every one in full",
    perConnection: false,
    name: "Edited replies in the briefing",
    about: "Off as shipped, every edited reply is told with both its texts whole. Set, the tokens the briefing spends on replies edited after their turns, told in full, the newest first; the rest are named by message in one line, with no text.",
    effect: "turn",
  },
  deletedBudget: {
    key: "briefing.deletedTokens",
    default: TURN_DEFAULTS.deletedBudget,
    takes: { type: "whole", least: 0 },
    perConnection: false,
    name: "Deleted turns in the briefing",
    about: "The tokens the briefing spends naming the turns a delete took with the first words of each one's reply, the newest first; the rest are named by message number in one line.",
    effect: "turn",
  },
  deletedWords: {
    key: "briefing.deletedWords",
    default: TURN_DEFAULTS.deletedWords,
    takes: { type: "whole", least: 1 },
    perConnection: false,
    name: "Words quoted of a deleted turn",
    about: "How many of the first words of each deleted turn's reply the briefing quotes to name it.",
    effect: "turn",
  },
  notAppliedBudget: {
    key: "briefing.notAppliedTokens",
    default: TURN_DEFAULTS.notAppliedBudget,
    takes: { type: "whole", least: 0 },
    perConnection: false,
    name: "What a flip stopped, in the briefing",
    about: "The tokens the briefing spends listing, change by change, what no longer applies after an earlier reply was flipped to another swipe; past them the rest are counted, and the world state lists them.",
    effect: "turn",
  },
  jobBudget: {
    key: "briefing.jobTokens",
    default: TURN_DEFAULTS.jobBudget,
    takes: { type: "whole", least: 0 },
    perConnection: false,
    name: "What a finished job changed, in the briefing",
    about: "The tokens the briefing spends on each finished job's changes, thing by thing, with why one did not take effect; past them the rest are counted, and the Jobs page lists them all.",
    effect: "turn",
  },
  jobReport: {
    key: "briefing.jobReportChars",
    default: TURN_DEFAULTS.jobReport,
    takes: { type: "whole", least: 0 },
    perConnection: false,
    name: "A finished job's report, in the briefing",
    about: "How many characters of each finished job's report the next briefing carries; past them the line names job_read, which reads the report whole. The job's brief is not told again: the one who started it wrote it.",
    effect: "turn",
  },
  window: {
    key: "history.window",
    default: TURN_DEFAULTS.window.size,
    takes: { type: "whole", least: 1 },
    orNone: true,
    none: "every message kept",
    perConnection: false,
    name: "History window",
    about: "The latest this many of the chat's messages stay in the prompt.",
    effect: "turn",
    row: "History window",
  },
  windowTokens: {
    key: "history.windowTokens",
    default: TURN_DEFAULTS.window.tokens,
    takes: { type: "whole", least: 1 },
    orNone: true,
    none: "no token bound",
    advice: [{ below: 1_000, says: "Under 1,000 tokens the window may keep only the newest covered exchange or two; messages the story record does not cover yet are still kept whole." }],
    perConnection: false,
    name: "History window in tokens",
    about: "Keeps the prompt's history within this many tokens, counted by the harness against the lead's model, in addition to the message window; messages the story record does not cover yet are never cut, and with a window step set the cut keeps to the step. None, as shipped: no token bound.",
    effect: "turn",
  },
  step: {
    key: "history.step",
    default: TURN_DEFAULTS.window.step,
    takes: { type: "whole", least: 1 },
    orNone: true,
    none: "off",
    perConnection: false,
    name: "Window step",
    about: "Lets the window grow by this many messages before it is cut back to its size.",
    effect: "turn",
    row: "The window's step",
  },
  // `hold: true` is `hold: { on: true }`, its cap the default.
  holdOn: {
    key: "history.hold.on",
    default: TURN_DEFAULTS.window.hold.on,
    takes: { type: "yesNo" },
    short: true,
    perConnection: false,
    name: "Hold uncovered messages",
    about: "Keeps a message the story record does not cover yet in the prompt.",
    effect: "turn",
    row: "Hold a message in the prompt until the record covers it",
  },
  holdCap: {
    key: "history.hold.maxMessages",
    default: TURN_DEFAULTS.window.hold.cap,
    takes: { type: "whole", least: 0 },
    perConnection: false,
    name: "Hold's most",
    about: "The most messages the hold keeps past the window.",
    effect: "turn",
    row: "Hold a message in the prompt until the record covers it",
  },
  hideBy: {
    key: "history.hide.by",
    default: TURN_DEFAULTS.hide.by,
    takes: { type: "oneOf", values: HIDE_BY },
    perConnection: false,
    name: "Hide old messages in Lumiverse",
    about:
      "After a turn's reply has landed, RPE hides the chat's older messages in Lumiverse: off (as shipped), past a number of messages since the latest (messages), or past a number of tokens of their text (tokens). A hidden message leaves Lumiverse's prompt and its own chat memory, and anything else of yours that skips hidden messages; its text stays readable to RPE's agents, and the story so far stands in for it. RPE never hides the chat's history anchor or anything after it, and never hides again a message you showed again yourself; an anchor you set on a message RPE has already hidden protects nothing in Lumiverse. With Lumiverse's own chat memory set to vectorize, a first hide of a long chat may make Lumiverse cut the chat's shown messages into chunks and embed them again once for each call, through your embedding provider (an inference from Lumiverse's code, not measured): fewer, larger calls mean fewer. Turning this off shows nothing again: the Story page's Unhide all does.",
    effect: "turn",
  },
  hideKeep: {
    key: "history.hide.keep",
    default: TURN_DEFAULTS.hide.keep,
    takes: { type: "whole", least: 1 },
    advice: [{ below: TURN_DEFAULTS.window.size ?? 40, says: "Fewer than the history window's messages as shipped: hiding takes messages out of the prompt before the window would." }],
    perConnection: false,
    name: "Messages kept shown",
    about: "With hiding by messages: how many of the chat's latest messages stay shown in Lumiverse, the latest among them; the shown ones before them are hidden. Messages already hidden are not counted.",
    effect: "turn",
  },
  hideKeepTokens: {
    key: "history.hide.keepTokens",
    default: TURN_DEFAULTS.hide.keepTokens,
    takes: { type: "whole", least: 1 },
    advice: [{ below: 20_000, says: "So few tokens may be fewer than the history window's messages hold: hiding then takes messages out of the prompt before the window would." }],
    perConnection: false,
    name: "Tokens kept shown",
    about: "With hiding by tokens: how many tokens of the latest messages' text stay shown in Lumiverse, counted as every budget is, the latest message always among them; the shown ones before them are hidden.",
    effect: "turn",
  },
  hideCoveredOnly: {
    key: "history.hide.coveredOnly",
    default: TURN_DEFAULTS.hide.coveredOnly,
    takes: { type: "yesNo" },
    perConnection: false,
    name: "Hide only what the story covers",
    about: "Only messages the story record covers are hidden; one it does not cover yet stays shown until it does.",
    effect: "turn",
  },
  hideBatch: {
    key: "history.hide.batch",
    default: TURN_DEFAULTS.hide.batch,
    takes: { type: "whole", least: 1, most: 500 },
    advice: [
      { above: 100, says: "Lumiverse tells every message it hides, swipes and all, to each of your open pages and to RPE at once, and closes one with more than 8 MiB waiting (it opens again). The heaviest 100 messages in a row measured came to about 4 MB; where messages carry many long swipes (past about 80 KB each), 100 a call can pass it, and fewer is safer." },
    ],
    perConnection: false,
    name: "Messages hidden a call",
    about: "How many messages RPE asks Lumiverse to hide or show again in one call; Lumiverse takes at most 500. Each call makes Lumiverse cut the chat into chunks again from the earliest message it changed, so fewer, larger calls do less of that, where your messages are light enough for them.",
    effect: "use",
  },
  hidePause: {
    key: "history.hide.pauseMs",
    default: TURN_DEFAULTS.hide.pauseMs,
    takes: { type: "whole", least: 0 },
    advice: [{ below: 200, says: "With so short a pause, the events of one call may still be coming when the next call's begin." }],
    perConnection: false,
    name: "Pause between calls",
    about: "Milliseconds RPE waits between two calls that hide or show messages again, so your pages and RPE's event socket read what one call told before the next.",
    effect: "use",
  },
  // Read with no chat (`passConnection` below), so from the global level alone.
  passConnection: {
    key: "turn.passConnection",
    default: null,
    takes: { type: "text" },
    orNone: true,
    none: "the default connection",
    levels: ["shipped", "global"],
    perConnection: false,
    name: "Connection for requests with no tag",
    about: "The connection a request with no tag is passed on to.",
    effect: "use",
  },
  turnsPage: {
    key: "turns.page",
    default: 10,
    takes: { type: "whole", least: 1 },
    levels: ["shipped", "global"],
    perConnection: false,
    name: "Turns on a page",
    about: "The turns a chat's list on the Turn page gives when the page names no number.",
    effect: "use",
  },
  turnsPageMost: {
    key: "turns.maxPage",
    default: 500,
    takes: { type: "whole", least: 1 },
    levels: ["shipped", "global"],
    perConnection: false,
    name: "Most turns on a page",
    about: "The most turns one page of a chat's list may ask for.",
    effect: "use",
  },
  jobsPage: {
    key: "jobs.page",
    default: 50,
    takes: { type: "whole", least: 1 },
    levels: ["shipped", "global"],
    perConnection: false,
    name: "Jobs on a page",
    about: "The jobs a list of jobs gives when the page names no number, each by its line; a page reads a job whole when it opens it.",
    effect: "use",
  },
  jobsPageMost: {
    key: "jobs.maxPage",
    default: 500,
    takes: { type: "whole", least: 1 },
    levels: ["shipped", "global"],
    perConnection: false,
    name: "Most jobs on a page",
    about: "The most jobs one page of a list of jobs may ask for.",
    effect: "use",
  },
  usageRowsKept: {
    key: "usage.rowsKeptDays",
    default: null,
    takes: { type: "whole", least: 0 },
    advice: [{ below: 7, says: "Under a week of rows the Usage page has no earlier week to compare a week with; at 0 every row goes as its turn ends, and the pages that read them show nothing." }],
    orNone: true,
    none: "kept for good",
    levels: ["shipped", "global"],
    perConnection: false,
    name: "Rows of model calls kept",
    about: "Days RPE keeps the row of each model call (its tokens, its request by part, what it asked of the provider's cache) and of what each agent was handed, which the Usage page and a turn's use read. After a turn, the rows of calls that began longer ago are removed; what each run spent in all stays with its turn. None: the rows are kept for good.",
    effect: "use",
  },
  requestsTextMost: {
    key: "turn.maxRequestChars",
    default: TURN_DEFAULTS.requestsTextMost,
    takes: { type: "whole", least: 1 },
    perConnection: false,
    name: "Longest request",
    about: "The most characters a request may hold beside your words (what was pressed and on what, or a composer control's choice and words); one past it is not kept, and the answer says so.",
    effect: "use",
  },
  storyFrom: {
    key: "story.from",
    default: TURN_DEFAULTS.storyFrom,
    takes: { type: "oneOf", values: STORY_FROM },
    perConnection: false,
    name: "Whose messages are the story",
    about: "Whose messages the chat's story is made of: as Lumiverse has it (lumiverse), everyone's, or the replies alone (replies). A briefing fact the guidance reads.",
    effect: "turn",
  },
  storyNewest: {
    key: "story.newest",
    default: TURN_DEFAULTS.storyNewest,
    takes: { type: "oneOf", values: STORY_NEWEST },
    perConnection: false,
    name: "Your newest message",
    about: "With the story made of the replies: whether your newest message is the turn's direction (directive) or left out (leave_out). A briefing fact the guidance reads.",
    effect: "turn",
  },
  gapSnippet: {
    key: "tools.gap.snippetChars",
    default: TURN_DEFAULTS.gapSnippet,
    takes: { type: "whole", least: 1 },
    perConnection: false,
    name: "Gap check hit length",
    about: "The most characters of a gap check's hit in the world state or the story record that the agent reads and the evidence keeps.",
    effect: "turn",
  },
  receiptTokens: {
    key: "tools.receiptTokens",
    default: TURN_DEFAULTS.receiptTokens,
    takes: { type: "whole", least: 0 },
    advice: [{ below: 100, says: "Under 100 tokens a receipt of more than a few operations leaves their ids to the file, and the agent opens the file for them." }],
    orNone: true,
    none: "every tool answers whole",
    perConnection: false,
    name: "A writing tool's receipt",
    about: "The most tokens a tool that writes answers with: a receipt of what it wrote and under which ids, with each thing that did not add up in a line. The whole answer is kept in a file of the turn, which the receipt names and the agent reads with its file tool; a receipt past the size says how many ids it left to that file, and no report line is ever cut. None: every tool answers whole, giving back what it was sent and how each thing now stands.",
    effect: "turn",
  },
  choiceStands: {
    key: "lore.choiceStands",
    default: TURN_DEFAULTS.choiceStands,
    takes: { type: "yesNo" },
    perConnection: false,
    name: "The Author's choice of lore stands",
    about: "Read only where the Author's definition is kept whole from an earlier build. On: an entry it let go last turn, whose text has not changed since, starts the next turn let go, so it is not sent whole again. Off: every turn starts with every activated entry whole. An Author of this build is always laid the lore in play so: an entry new or changed this turn whole, and every other entry as a line with its own note.",
    effect: "turn",
  },
  reviseReply: {
    key: "turn.revise.reply",
    default: TURN_DEFAULTS.reviseReply,
    takes: { type: "oneOf", values: REVISE_REPLY },
    perConnection: false,
    name: "Where a revised reply goes",
    about: "When you have a past turn revised, where its new reply goes once the Author has written it: swipe adds it as a new swipe of that reply in Lumiverse and shows it; paste keeps it for you to paste in as the message's text yourself. A swipe Lumiverse refuses is kept to paste too, with Lumiverse's answer, and can be tried again. Flipping the message back to its earlier swipe undoes a revision.",
    effect: "turn",
  },
  askAtOutline: {
    key: "turn.askAtOutline",
    default: TURN_DEFAULTS.askAtOutline,
    takes: { type: "yesNo" },
    perConnection: false,
    name: "Ask me about the outline",
    about: "In workflows that use this preference, the Author asks you about the locked outline. Only the caller waits for your answer. This leaves the workflow’s outline requirements unchanged.",
    effect: "turn",
  },
  outlineWindow: {
    key: "turn.outlineWindow",
    default: TURN_DEFAULTS.outlineWindow,
    takes: { type: "text" },
    perConnection: false,
    name: "The window that holds a turn's outline",
    about: "The name of the shared window in which the Author writes a turn's outline, a part for each beat. RPE reads it for the turn's page, for what each lane is laid of a beat, and for the beats a part of the reply tells. Change it only together with the texts that name the window.",
    effect: "turn",
  },
  hoursWindow: {
    key: "turn.hoursWindow",
    default: TURN_DEFAULTS.hoursWindow,
    takes: { type: "text" },
    perConnection: false,
    name: "The window that holds each beat's hour",
    about: "The name of the shared window in which the GM writes down each beat's hour as the clock reaches it: the hour, the weather, the light and what fell due, in a part named for the beat. The narrator is laid a beat's hour from there. Change it only together with the texts that name the window.",
    effect: "turn",
  },
  toldWindow: {
    key: "turn.toldWindow",
    default: TURN_DEFAULTS.toldWindow,
    takes: { type: "text" },
    perConnection: false,
    name: "The window that holds what was settled for those who are told",
    about: "The name of the shared window in which the Co-writer's helpers write what each person of a told beat does, in a part named for the beat. The narrator and the keeper are laid it from there. Change it only together with the texts that name the window.",
    effect: "turn",
  },
  onNextMessage: {
    key: "turn.onNextMessage",
    default: TURN_DEFAULTS.onNextMessage,
    takes: { type: "oneOf", values: ON_NEXT_MESSAGE },
    perConnection: false,
    name: "When you write before the last turn is recorded",
    about: "What happens to a message you send while the last turn's record is still being written. ask: you are asked each time, under the last reply, with what is still owed. wait: the message is held until nothing is owed. go on: the work still owed stops where it stands, what it recorded is kept, your message is played at once, and the rest is recorded after the new reply. Nothing owed is dropped either way.",
    effect: "turn",
  },
  figuresToAgents: {
    key: "turn.figuresToAgents",
    default: TURN_DEFAULTS.figuresToAgents,
    takes: { type: "yesNo" },
    perConnection: false,
    name: "Show the agents what their work took",
    about: "Off: the calls, tokens and minutes of a turn's work are yours alone, on the turn's page. On: at a turn's close the Author and each head are shown those of their own work in that turn, beside what they keep of how the work went, and an agent that reads a turn's work is answered them too.",
    effect: "turn",
  },
  wholeHoldSeconds: {
    key: "reply.wholeHoldSeconds",
    default: TURN_DEFAULTS.wholeHoldSeconds,
    takes: { type: "number", least: 1 },
    advice: [{ above: 590, says: "Lumiverse ends a generation that has shown nothing for ten minutes. At this value its own limit comes first, and the reply is lost to it." }],
    perConnection: false,
    name: "A reply asked for whole: how long the chat is held",
    about:
      "For a chat set to receive its reply whole and not as a stream: the seconds after which RPE ends the generation with one line saying the turn is still at work. The turn goes on, and Go on, on the turn's page, brings the reply. Lumiverse ends a generation that has shown nothing for ten minutes, so a value past 600 means nothing.",
    effect: "turn",
  },
  permissionStory: {
    key: "permissions.story",
    default: TURN_DEFAULTS.permissions.story,
    takes: { type: "oneOf", values: LANE_PERMISSIONS },
    perConnection: false,
    name: "Write permission, the story lane",
    about: "What the agents' writes to the story record do: go ahead (auto), wait for your word on the turn's card (confirm), or are left out (never).",
    effect: "turn",
  },
  permissionEngine: {
    key: "permissions.engine",
    default: TURN_DEFAULTS.permissions.engine,
    takes: { type: "oneOf", values: LANE_PERMISSIONS },
    perConnection: false,
    name: "Write permission, the engine lane",
    about: "What the agents' writes to the world's state do: go ahead (auto), wait for your word on the turn's card (confirm), or are left out (never).",
    effect: "turn",
  },
  permissionExternal: {
    key: "permissions.external",
    default: TURN_DEFAULTS.permissions.external,
    takes: { type: "oneOf", values: LANE_PERMISSIONS },
    perConnection: false,
    name: "Permission for tools that reach outside RPE",
    about: "What a call of a tool outside RPE (the web, a command, an MCP server) does: go ahead (auto), wait for your word (confirm), or is refused (never).",
    effect: "turn",
  },
  improviseDetail: {
    key: "improvise.detail",
    default: TURN_DEFAULTS.improvise.detail,
    takes: { type: "oneOf", values: IMPROVISE_DETAIL_CHOICES },
    perConnection: false,
    name: "Improvising: passing detail",
    about: "What has no name and nobody comes back to: the light, a gesture, a stranger passing. free: it is told, and nothing is recorded. marked: it is recorded as improvised, with who made it, and listed on the turn's page. asked: it is put to you before it stands. A place is never passing detail.",
    effect: "turn",
  },
  improviseThings: {
    key: "improvise.things",
    default: TURN_DEFAULTS.improvise.things,
    takes: { type: "oneOf", values: IMPROVISE_THINGS_CHOICES },
    perConnection: false,
    name: "Improvising: people, places and things",
    about: "A person, a place or a way, a thing or a price that the lore, the story's record and the world do not hold. The look at all three comes first, whatever this is set to. marked: it is made, recorded as improvised with who made it, in force until you strike it, and listed on the turn's page. raised: marked, and said to the Co-writer, which weighs it before the reply goes out. asked: it is put to you under the reply; play goes on, and it stands as improvised and awaiting your word until you answer.",
    effect: "turn",
  },
  improvisePast: {
    key: "improvise.past",
    default: TURN_DEFAULTS.improvise.past,
    takes: { type: "oneOf", values: IMPROVISE_PAST_CHOICES },
    perConnection: false,
    name: "Improvising: a person's own past",
    about: "What a person says of their own past that their record does not hold. marked: it is kept as theirs and recorded as improvised, and whoever leads the table raises it to the Co-writer where it is not small. raised: every such thing is raised. asked: it is put to you before it stands.",
    effect: "turn",
  },
  improviseLore: {
    key: "improvise.lore",
    default: TURN_DEFAULTS.improvise.lore,
    takes: { type: "oneOf", values: IMPROVISE_LORE_CHOICES },
    perConnection: false,
    name: "Improvising: what bears on the lore or the story's course",
    about: "Something made up that bears on the lore or on where the story is going. raised: it is recorded as improvised and said to the Co-writer, which weighs it before the reply goes out and brings to the Author what bears on the story's course. marked: it is recorded and listed, and nobody weighs it. asked: it is put to you before it stands.",
    effect: "turn",
  },
  improviseCommitments: {
    key: "improvise.commitments",
    default: TURN_DEFAULTS.improvise.commitments,
    takes: { type: "oneOf", values: IMPROVISE_COMMITMENTS_CHOICES },
    perConnection: false,
    name: "Improvising: what a person takes on for later",
    about: "A promise, a plan made with someone, a debt, an errand or a talk put off that reaches past the scene. raised: it is said to the Co-writer, which weighs it as a contract before the reply goes out: it stands, it is put back to the person to say now what they have to say, or it is let go. marked: it is kept as the person's plan and listed, and nobody weighs it. asked: it is put to you before it stands.",
    effect: "turn",
  },
  improviseFacts: {
    key: "improvise.facts",
    default: TURN_DEFAULTS.improvise.facts,
    takes: { type: "oneOf", values: IMPROVISE_FACTS_CHOICES },
    perConnection: false,
    name: "Improvising: facts of the real world",
    about: "A fact of the real world, in a story set in it, that nothing has established. plausible: what is plausible is told, and recorded as a guess. looked up: it is looked up first, where a web search is set up and allowed, and recorded with where it was found. asked: it is put to you before it stands.",
    effect: "turn",
  },
} as const satisfies Record<string, Setting>;

/**
 * One weight of the weighted figure as two settings (plan §4 "The pages show"): every connection's (`usage.weights.<of>`), shipped
 * as the terms of the provider the owner uses, and one connection's own (`connections.<connection>.usage.weights.<of>`), which
 * stands over it for that connection's calls. A weight below nothing means nothing; no other bound is put on one.
 */
function weightSettings(of: keyof Weights, shipped: number, what: string, named: string): { general: Setting; own: Setting } {
  return {
    general: {
      key: `usage.weights.${of}`,
      default: shipped,
      takes: { type: "number", least: 0 },
      levels: ["shipped", "global"],
      perConnection: false,
      name: `Weight of ${named}`,
      about: `What ${what} counts in the weighted figure the Usage page and a turn's use show beside the tokens, a token sent fresh counting 1. Shipped as the terms of one provider: another's differ, and a connection can have its own (connections.<connection>.usage.weights.${of}). The figure is worked out as a page reads it, so a change shows at once, for every row kept.`,
      effect: "use",
    },
    own: {
      key: `connections.<connection>.usage.weights.${of}`,
      default: null,
      takes: { type: "number", least: 0 },
      orNone: true,
      none: "no weight of its own",
      levels: ["shipped", "global"],
      perConnection: true,
      name: `Weight of ${named}, on a connection`,
      about: `What ${what} counts in the weighted figure for the calls made on this connection, in place of usage.weights.${of}: for a provider whose terms differ.`,
      effect: "use",
    },
  };
}

const WEIGHT_DEFS: Readonly<Record<keyof Weights, { general: Setting; own: Setting }>> = {
  cacheRead: weightSettings("cacheRead", 0.1, "a token read from the provider's cache", "a token read from the cache"),
  cacheWrite: weightSettings("cacheWrite", 1.25, "a token written to the provider's cache", "a token written to the cache"),
  cacheWriteLong: weightSettings("cacheWriteLong", 2, "a token written to the provider's cache by a call that asked its long lifetime", "a token written to the cache for its long lifetime"),
  output: weightSettings("output", 5, "a token the model wrote (its reasoning is among them)", "a token the model wrote"),
};

/** The four weights, each by what `value` gives for it. */
const weightsFrom = (value: (of: keyof Weights) => number): Weights => ({ cacheRead: value("cacheRead"), cacheWrite: value("cacheWrite"), cacheWriteLong: value("cacheWriteLong"), output: value("output") });

/** Every setting the turn lane lists, as a config file writes it: its own, the weights of the weighted figure, the map's and the taps'. `turn.lead` is RPH's, read here and listed once, by RPH. */
export const TURN_SETTINGS: readonly Setting[] = [...Object.values(DEFS), ...Object.values(WEIGHT_DEFS).flatMap((w) => [w.general, w.own]), ...MAP_SETTINGS, ...TAP_SETTINGS];

/** A list of jobs' page when the caller names none, and the most one page may ask (`jobs.page`, `jobs.maxPage`), as `read` sets them. */
export function jobsPage(read: ConfigRead): { default: number; most: number } {
  return { default: read.value(DEFS.jobsPage) as number, most: read.value(DEFS.jobsPageMost) as number };
}

/** The days the rows of model calls are kept (`usage.rowsKeptDays`), as `read` sets it at the levels every chat shares; null: for good. */
export function usageRowsKeptDays(read: ConfigRead): number | null {
  return read.value(DEFS.usageRowsKept) as number | null;
}

/** The setting that says how long the rows of model calls are kept, as a page names it beside what it does: its key, and what the Settings page calls it. */
export const USAGE_ROWS_KEPT = { key: DEFS.usageRowsKept.key, name: DEFS.usageRowsKept.name } as const;

/** The names and the ids connections are given weights of their own under, in the levels every chat shares; none where no connection has any. */
export function weighedConnections(read: ConfigRead): string[] {
  return [...new Set(Object.values(WEIGHT_DEFS).flatMap((w) => read.named(w.own)))];
}

/**
 * The weights of the weighted figure as `read` sets them at the levels every chat shares: every connection's, and those of each
 * connection that has its own, by its name, which is what the row of a call carries. A connection's own weight is the one set
 * under its id, else the one under its name, else every connection's (as RPH reads a connection's settings); a name no connection
 * in `connections` has (one since renamed or removed, whose rows still carry it) keeps the weights set under it.
 */
export function usageWeights(read: ConfigRead, connections: readonly { id: string; name: string }[]): UsageWeights {
  const general = weightsFrom((of) => read.value(WEIGHT_DEFS[of].general) as number);
  const named = new Set(weighedConnections(read));
  const under = (keys: readonly string[]): Weights => weightsFrom((of) => keys.map((key) => read.value(WEIGHT_DEFS[of].own, key) as number | null).find((value) => value !== null) ?? general[of]);
  const own = new Map<string, Weights>();
  for (const c of connections) {
    const keys = [c.id, c.name].filter((key) => named.has(key));
    if (keys.length > 0) own.set(c.name, under(keys));
  }
  const known = new Set(connections.flatMap((c) => [c.id, c.name]));
  for (const key of named) if (!known.has(key)) own.set(key, under([key]));
  return { general, connections: own };
}

/** The turn's settings for a scope, as its levels' config files set them over the defaults. */
export async function turnSettings(files: FilesPort, scope: Scope, log: Log): Promise<TurnSettings> {
  const extraRph = [LEAD, READER, RESUME_TURNS, SILENCE, REPLY_PARTS_AT_ONCE, REPLY_RELEASE_PARTS, REPLY_FORM, REPLY_FORMS].filter((s): s is NonNullable<typeof s> => s !== undefined);
  const read = readConfig(await portTexts(files, scope), log, [...TURN_SETTINGS, CAST_UNDERSTUDY, CAST_OBJECTIONS, CAST_PLAYER_MIND, ...extraRph]);
  read.retired(STORY_SETTINGS_RETIRED);
  read.retired(CAST_SETTINGS_RETIRED);
  const previousRun = read.value(DEFS.previousRun) as number | null;
  const replyForms: Record<string, "tags" | "two-step"> = {};
  if (REPLY_FORMS !== undefined) {
    for (const key of read.named(REPLY_FORMS)) {
      const val = read.value(REPLY_FORMS, key);
      if (val === "tags" || val === "two-step") replyForms[key] = val;
    }
  }
  // Each value is one its setting takes, so it is of the type the setting's `takes` says.
  return {
    lead: read.value(LEAD) as string | null,
    reader: READER === undefined ? "reader" : (read.value(READER) as string | null),
    resumeTurns: read.value(RESUME_TURNS) === true,
    carry: read.value(DEFS.carry) as Carry,
    previousRunMs: previousRun === null ? null : previousRun * 1000,
    hiddenReadable: read.value(DEFS.hiddenReadable) as boolean,
    lastText: read.value(DEFS.lastText) as boolean,
    thinkingEveryMs: read.value(DEFS.thinkingEveryMs) as number,
    thinkingChars: read.value(DEFS.thinkingChars) as number | null,
    silenceMs: (read.value(SILENCE) as number) * 1000,
    editedBudget: read.value(DEFS.editedBudget) as number | null,
    deletedBudget: read.value(DEFS.deletedBudget) as number,
    deletedWords: read.value(DEFS.deletedWords) as number,
    notAppliedBudget: read.value(DEFS.notAppliedBudget) as number,
    jobBudget: read.value(DEFS.jobBudget) as number,
    jobReport: read.value(DEFS.jobReport) as number,
    window: {
      size: read.value(DEFS.window) as number | null,
      step: read.value(DEFS.step) as number | null,
      hold: { on: read.value(DEFS.holdOn) as boolean, cap: read.value(DEFS.holdCap) as number },
      tokens: read.value(DEFS.windowTokens) as number | null,
    },
    hide: {
      by: read.value(DEFS.hideBy) as HideBy,
      keep: read.value(DEFS.hideKeep) as number,
      keepTokens: read.value(DEFS.hideKeepTokens) as number,
      coveredOnly: read.value(DEFS.hideCoveredOnly) as boolean,
      batch: read.value(DEFS.hideBatch) as number,
      pauseMs: read.value(DEFS.hidePause) as number,
    },
    cast: castSettingsOf(read),
    castStart: castStartOf(read),
    story: read.numbers(STORY_SETTING_DEFS),
    places: read.numbers(PLACES_SETTING_DEFS),
    quests: read.numbers(QUESTS_SETTING_DEFS),
    storySoFar: read.numbers(STORY_SO_FAR_SETTING_DEFS),
    worldState: {
      budget: read.value(WORLD_STATE_SETTING_DEFS.budget) as number,
      dueAhead: read.value(WORLD_STATE_SETTING_DEFS.dueAhead) as number,
      foldTokens: read.value(WORLD_STATE_SETTING_DEFS.foldTokens) as number,
      spotLines: read.value(WORLD_STATE_SETTING_DEFS.spotLines) as number,
      besideLines: read.value(WORLD_STATE_SETTING_DEFS.besideLines) as number,
      spotSmall: read.value(WORLD_STATE_SETTING_DEFS.spotSmall) as string,
      spotMedium: read.value(WORLD_STATE_SETTING_DEFS.spotMedium) as string,
      spotLarge: read.value(WORLD_STATE_SETTING_DEFS.spotLarge) as string,
      buildFurther: read.value(WORLD_STATE_SETTING_DEFS.buildFurther) as BuildFurtherMode,
    },
    engine: read.numbers(IFACE_SETTING_DEFS),
    map: mapConfigRead(read),
    reserve: read.value(RESERVE) as number,
    charsPerToken: read.value(CHARS_PER_TOKEN) as number,
    turnsPage: { size: read.value(DEFS.turnsPage) as number, most: read.value(DEFS.turnsPageMost) as number },
    requestsTextMost: read.value(DEFS.requestsTextMost) as number,
    taps: tapSettingsRead(read),
    storyFrom: read.value(DEFS.storyFrom) as StoryFrom,
    storyNewest: read.value(DEFS.storyNewest) as StoryNewest,
    gapSnippet: read.value(DEFS.gapSnippet) as number,
    receiptTokens: read.value(DEFS.receiptTokens) as number | null,
    choiceStands: read.value(DEFS.choiceStands) === true,
    reviseReply: read.value(DEFS.reviseReply) as ReviseReply,
    askAtOutline: read.value(DEFS.askAtOutline) === true,
    outlineWindow: ((read.value(DEFS.outlineWindow) as string).trim() || TURN_DEFAULTS.outlineWindow),
    hoursWindow: ((read.value(DEFS.hoursWindow) as string).trim() || TURN_DEFAULTS.hoursWindow),
    toldWindow: ((read.value(DEFS.toldWindow) as string).trim() || TURN_DEFAULTS.toldWindow),
    onNextMessage: read.value(DEFS.onNextMessage) as OnNextMessage,
    figuresToAgents: read.value(DEFS.figuresToAgents) === true,
    replyPartsAtOnce: REPLY_PARTS_AT_ONCE === undefined ? TURN_DEFAULTS.replyPartsAtOnce : (read.value(REPLY_PARTS_AT_ONCE) as number),
    replyReleaseParts: REPLY_RELEASE_PARTS === undefined ? TURN_DEFAULTS.replyReleaseParts : read.value(REPLY_RELEASE_PARTS) === true,
    wholeHoldSeconds: read.value(DEFS.wholeHoldSeconds) as number,
    wholeHoldSet: read.deciding(DEFS.wholeHoldSeconds) !== null && read.deciding(DEFS.wholeHoldSeconds)?.level !== "shipped",
    replyForm: REPLY_FORM === undefined ? TURN_DEFAULTS.replyForm : (read.value(REPLY_FORM) as "tags" | "two-step"),
    replyForms,
    permissions: {
      story: read.value(DEFS.permissionStory) as LanePermission,
      engine: read.value(DEFS.permissionEngine) as LanePermission,
      external: read.value(DEFS.permissionExternal) as LanePermission,
    },
    improvise: {
      detail: read.value(DEFS.improviseDetail) as ImproviseDetailBox,
      things: read.value(DEFS.improviseThings) as ImproviseThingsBox,
      past: read.value(DEFS.improvisePast) as ImprovisePastBox,
      lore: read.value(DEFS.improviseLore) as ImproviseLoreBox,
      commitments: read.value(DEFS.improviseCommitments) as ImproviseCommitmentsBox,
      facts: read.value(DEFS.improviseFacts) as ImproviseFactsBox,
    },
    understudy: understudyOf(read),
    objections: objectionsOf(read),
  };
}

/**
 * The levels every chat shares, the user's `RPE-global.yml` over the shipped one, read from the files as they are asked for, since what
 * reads them is made for no chat (requests with no tag; the store, the lore and the story's facts, made when RPE starts).
 */
export function globalConfig(files: string, log: Log): ConfigRead {
  return readConfig(diskTextsNow(sharedLevels(files)), log);
}

/** The connection a request with no tag is passed on to, as the global level's config names it; null for the default connection. */
export function passConnection(files: string, log: Log): string | null {
  return globalConfig(files, log).value(DEFS.passConnection) as string | null;
}
