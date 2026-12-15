// The state view: everything the frontend renders for one chat, computed by the backend from
// the fold and pushed as a snapshot plus deltas (ARCHITECTURE §5). Player-facing views are
// filtered to what the POV knows (DESIGN §7); GM previews are labelled and never recorded.

import type { ClaimsPolicy } from "./claims";
import type { JsonObject, JsonValue } from "./json";
import type { MindCallTrace, MindsGmView } from "./minds";
import type { GmHeldWrite } from "./gm-parts";
import type {
  ActionId,
  Band,
  ChatId,
  ChipId,
  DomainId,
  EntityId,
  FieldId,
  InterruptClass,
  InterruptPolicy,
  Level,
  MessageId,
  PackId,
  PanelId,
  PlaceId,
  RealismPresetId,
  RevisionId,
  SceneTypeId,
  WorldId,
} from "./ids";
import type { FinanceView } from "./finance";
import type { GmPlaceEntry, OrgGmView } from "./org-view";
import type { KeepLine, TimelapseTarget } from "./ledger";
import type { RoutineRole } from "./routines";
import type { AdjudicationDef, FacetDef, FacetId, FacetValueId, FieldType, SectionFeed, StepPurpose, WorldCurrency } from "./world";
import type { NarratorView } from "./narrator-view";
import type { OffstageSettings } from "./offstage";
import type { PlaceRef } from "./character";

/**
 * How the frontend starts a generation the guard stopped, once the engine prepared it (DESIGN §5.1):
 * `regenerate` and `continue` run Lumiverse's own commands; a new reply after a reply only the
 * player can start again, with Send.
 */
export type GenerateAs = "regenerate" | "continue" | "send";

/** What a step does with the world's lore (DESIGN §5.4): nothing; a prefetch from its own inputs, at no extra call; lookups the model asks for, on the phase's lookup budget; or both. */
export type LorePolicy = "none" | "prefetch" | "lookup" | "prefetch+lookup";

export type ChatStatus = "not_world" | "idle" | "in_flight" | "paused";

export interface ClockView {
  /** Minutes since the world epoch. */
  minutes: number;
  /** Local date-time text in the POV's place time zone. */
  label: string;
  dayPart: string;
  paused: boolean;
  /** Time scale when not 1×. */
  scale: number;
}

/** A ✎ fix target (DESIGN §12): a field `lre.fix` sets, or the clock. */
export type FixTarget = FieldFixTarget | TimeFixTarget;

/** A field a ✎ fix sets: what `lre.fix` writes as one typed `set` (DESIGN §12 HUD, §9.2). */
export interface FieldFixTarget {
  entity: EntityId;
  field: FieldId;
  type: FieldType;
  value: JsonValue;
  options?: { value: JsonValue; label: string }[];
  /**
   * A place fix's places for the place sheet (search, paths, browsing by level): the same places
   * `options` offers, each with its path and parent through places the POV may know only, and every
   * one shown as public, so nothing hidden is named and no visibility is told.
   */
  places?: PlaceRef[];
  min?: number;
  max?: number;
}

/**
 * The clock's ✎ (DESIGN §9.2, §12): a date and a time of day in the world's calendar, local to the
 * POV's place as the HUD reads it, which `lre.fix` sends as `time`.
 */
export interface TimeFixTarget {
  type: "time";
  /** Now, `YYYY-MM-DD HH:MM`: where the editor starts. */
  value: string;
  /** The calendar's months in order, each with its name and days (February's 29 in a Gregorian calendar). */
  months: { name: string; days: number }[];
  /** A Gregorian calendar, whose February has 29 days only in a leap year. */
  gregorian: boolean;
}

/** One row of a character sheet: Play → You, the Sheet Designer's preview, anyone's sheet in a GM view. */
export interface SheetRowView {
  label: string;
  value: string;
  detail?: string;
  /** A pool's bar: its current value between its min and its max (null when the max can't be read). */
  pool?: { current: number; min: number; max: number | null };
  /** A progression: the level, the XP, the XP that level needed and the next level needs (null at the top). */
  progress?: { level: number; xp: number; from: number; next: number | null };
  fix?: FieldFixTarget;
}

export interface SheetSectionView {
  title: string;
  rows: SheetRowView[];
}

export interface HudView {
  clock: ClockView;
  /** The POV's place: its id and name, or no id and "Somewhere" when the POV can't see it (DESIGN §7). */
  place: { id: PlaceId | null; name: string } | null;
  weather: string | null;
  /** Cash shown at the POV's Money level: a band at level 1, cents from level 2. */
  cash: { band: string } | { cents: number } | null;
  /** ✎ fix targets for the HUD values that have one: the clock and the fields. */
  fixes: Partial<Record<"place" | "weather" | "cash" | "scene", FieldFixTarget>> & { time?: TimeFixTarget };
  /** The reality its values are of, by its id and name, where the chat holds more than one (plan 3.2.2.4 §2.1.9); absent for a chat of one. */
  reality?: { id: string; name: string };
}

export interface SceneView {
  /** The POV's place, or null when it is nowhere or somewhere it can't see. */
  placeId: PlaceId | null;
  sceneType: string;
  /** People here the POV can see; `life`: their life state as the POV knows it, when that isn't alive (DESIGN §8). */
  present: { id: EntityId; name: string; label: string; life?: string }[];
  /** The last turn's elapsed time in minutes. */
  elapsed: number;
}

export type ChipKind =
  | "change"
  | "elapsed"
  | "roll"
  | "price"
  | "confirm"
  | "decline"
  /**
   * What the engine keeps nothing of while the story stands, nothing is asked and no reply is told it
   * didn't happen: a change the reply told that the engine has no place for (a fact told in prose, a
   * thing as a newcomer, a place it doesn't have, DESIGN §9.5), or a typed action the engine couldn't
   * play, which played as plain roleplay (DESIGN §9.4, §11).
   */
  | "untracked"
  | "undo"
  | "retry_read"
  | "not_action"
  | "swipe_option"
  | "overdue"
  | "timelapse_offer"
  | "continue_timelapse"
  | "keep_report"
  | "reread"
  | "retry"
  | "degraded"
  | "pending"
  /** D4 learning flipped a type on this connection ("Purchases now apply automatically — undo"). */
  | "mode_change"
  /** A suggested next move (DESIGN §5.2 `choices`); Send posts it as the player's message. */
  | "choice"
  /** The call that reads typed text failed, so the turn ran as plain roleplay; Retry runs it again (DESIGN §9.4). */
  | "read_failed"
  /** The engine run before the reply failed, so nothing was generated; Retry runs the engine and then the reply (DESIGN §5.1). */
  | "engine_failed"
  /** The reply failed (an error, or it came back empty) and its turn is kept: Retry the reply writes it again from that same turn, Re-run the engine runs the engine first (DESIGN §5.1). */
  | "reply_failed"
  /** A typed action uses a thing the world doesn't have and the turn waits, nothing generated, on Add or Not an action; either resumes it (DESIGN §9.4 player claims). */
  | "claim"
  /** A thing the player said they had, made real for their action ("Added: a coffee"), or their own thing brought along or fetched from elsewhere ("Brought along: phone", ITEMS-SPEC §4.5), with Undo (DESIGN §9.4 player claims). */
  | "claimed"
  /** An older chat's one-time fix at its first turn (ITEMS-SPEC §9): what someone had on them that is too big to carry, put down, with Undo. */
  | "tidied"
  /** A typed attempt the chat reads as a check only suggests it ("Roll Persuasion?"): the turn waits, nothing generated, on Roll or No roll; either resumes it (DESIGN §11 inferred checks). */
  | "check"
  /** A routine change the player's own message states ("Would you like to add this to your routine?"): Yes records it, No drops it; the turn doesn't wait on it (DESIGN §9.4). */
  | "routine_ask"
  /** A routine change the player said Yes to, with Undo (DESIGN §9.4). */
  | "routine_added"
  /** A ✎ fix or GM edit on the head ("Corrected …"), with Undo (DESIGN §12). */
  | "fix"
  /** What a harness turn's agents changed in the world's document, made when the author committed (`backend/harness/card.ts`), with Open in Build, which the page does without asking the backend. Undoing the turn leaves it. */
  | "world_made"
  /** A harness reply's footer (DEPTH2-PLAN §2): one line of what its turn did (time passed, beats, people, things, world edits), its record's turns for the page that opens it (`turns`), and on the latest reply Undo, which takes the reply and its whole turn away. */
  | "turn"
  /** A write held during a reply that couldn't be made when the reply finished (P2), with Dismiss. */
  | "refused"
  /** The intent gate (DESIGN §5.1 preview gates): a typed message's read action waits, nothing generated, on Play, Edit (its params) or Cancel; Play and Edit resume the turn. */
  | "intent_gate"
  /** The outline gate (DESIGN §5.1 preview gates): the turn's outline waits, no reply written, on Play, Edit (its lines) or Cancel; Play and Edit resume the turn with that outline. */
  | "outline_gate"
  /** An agent turn's review card (INC2-SPEC C13): its changes that ask first, with Apply all and No (a pick through `lre.review`); at a gate the turn waits on it. */
  | "review"
  /** Next-message gate while an earlier turn's owed work is still being recorded (`turn.onNextMessage`, patch 4.01 §5.1): asks Wait or Go on with "Do this every time", or shows waiting state with Go on. */
  | "next_message"
  /** Something improvised whose box is `asked` (`4.01-tasks.md` §4.67 (c), §5.1): non-blocking Accept / Mend / Strike under the reply while play goes on. */
  | "improvised_ask"
  /** First-turn understudy notice (`4.01-tasks.md` §4.73 (a), §5.1): shows the active `cast.understudy` value and where to change it. */
  | "understudy_notice"
  /** A person's objection where `cast.objections` is `ask` (`4.01-tasks.md` §4.73 (d), §5.1): Keep it as theirs / Have that part written again. */
  | "objection_ask"
  /** Quiet reply mark showing what the understudy played for the user's character in a turn (`4.01-tasks.md` §4.73 (c)). */
  | "played_for_user";

/**
 * A value a chip action asks for before it's sent, in its `lre.chip` payload: an amount in the
 * world's currency (`{cents}`, minor units; `value` is the amount it starts at), one of `options`
 * (`{value}`), text the player edits (`{text}`; `value` is the text it starts with; `optional`: it
 * may be sent empty, as a swipe's "What should change?" is), or an action picked again in the
 * Actions palette, opened at `action` with `params` already picked (`{params}`). Or no value at all:
 * `org` opens an organization's page in Orgs, at its `tab` when named (the Plan's Edit, ORG-SPEC
 * §4.4), and sends nothing.
 */
export type ChipInput = { type: "money"; label: string; value?: number } | { type: "choice"; label: string; options: { value: string; label: string }[] } | { type: "text"; label: string; value: string; optional?: true } | { type: "action"; label: string; action: string; params: JsonObject } | { type: "org"; label: string; org: string; tab?: string };

export interface ChipAction {
  id: string;
  label: string;
  style?: "primary" | "danger";
  input?: ChipInput;
}

export interface Chip {
  id: ChipId;
  kind: ChipKind;
  messageId: MessageId;
  /** The swipe the chip belongs to; views show a message's chips only for its displayed swipe. Absent: the message as a whole. */
  swipeId?: number;
  label: string;
  detail?: string;
  /** A suggestion carrying a secret (DESIGN §5.2, §7.1), as a migrated chip marks it; it shows as any suggestion does. */
  spoiler?: true;
  /** The lines of its detail carrying a secret (the outline gate's), as a migrated chip keeps them; each shows as a plain line. */
  spoilers?: string[];
  actions: ChipAction[];
  /**
   * How the reply this chip's choices wait for starts (`chipStarts`): Lumiverse's Regenerate (as
   * when it's absent), its Continue, or Send, which only the player can press. A failed reply's card,
   * a failed engine run's and the outline gate say it, from how the stopped generation started
   * (DESIGN §5.1).
   */
  as?: GenerateAs;
  /** Confirm and action chips lapse at the next send (DESIGN §11). */
  expires: "next_send" | "never";
  /** A harness reply's footer (`turn`): the harness turns that wrote the reply's record, the reply's and each Continue's, oldest first: with the chip's message and swipe, what a page opens the turn's record by. */
  turns?: string[];
}

/** The id a press on a stopped turn's Resume goes by as a chip's (`lre.chip`, choice `resume`): this, then the turn's id. RPE asks Lumiverse for the reply itself. */
export const HALTED_CHIP = "halted:";

/** The id a press on the first-message whole-file definitions question goes by as a chip (`4.01-tasks.md` §5.1 line 597): this, then the chat id. */
export const WHOLE_FILES_CHIP = "whole-files:";

/** The id a press on the per-agent carry report chip goes by (`4.01-tasks.md` §5.1 line 598): this, then the chat id. */
export const CARRY_REPORT_CHIP = "carry-report:";

/** Safe `kv` key for per-chat whole-file gate state (`waiting` or `accepted`), matching `kv.ts`'s segment grammar. */
export function wholeFilesKvKey(kind: "waiting" | "accepted", chat: string): string {
  let hex = "";
  for (let i = 0; i < chat.length; i++) hex += chat.charCodeAt(i).toString(16).padStart(4, "0");
  return `whole-files/${kind}/${hex || "0"}`;
}

/** The id a press on the next-message chip goes by (`lre.chip`, choice `wait` or `go on`): this, then the gate's id. */
export const NEXT_MESSAGE_CHIP = "next-message:";

/** The id a press on an improvised-asked chip goes by (`lre.chip`, choice `accept`, `mend`, or `strike`): this, then `<turn>:<id>`. */
export const IMPROVISED_CHIP = "improvised:";

/** The id a press on the first-turn understudy notice chip goes by (`4.01-tasks.md` §5.1 line 601): this, then the chat id. */
export const UNDERSTUDY_CHIP = "understudy:";

/** The id a press on an objection-asked chip goes by (`4.01-tasks.md` §5.1 line 600, choice `keep` or `revise`): this, then `<turn>:<id>`. */
export const OBJECTION_CHIP = "objection:";

/** The id of a quiet reply mark chip showing what the understudy played for the user's character (`4.01-tasks.md` §4.73 (c)). */
export const PLAYED_FOR_CHIP = "played-for:";

/** Safe `kv` key for per-chat first-turn understudy notice tracking (`4.01-tasks.md` §4.73 (a), §5.1). */
export function understudyFirstKvKey(chat: string): string {
  let hex = "";
  for (let i = 0; i < chat.length; i++) hex += chat.charCodeAt(i).toString(16).padStart(4, "0");
  return `understudy/first/${hex || "0"}`;
}

/** The sentence of each `cast.understudy` value from the setting's own words (`4.01-tasks.md` §4.2, §5.1). */
export const UNDERSTUDY_VALUE_WORDS: Readonly<Record<"off" | "mind" | "spirit" | "free", string>> = Object.freeze({
  off: "Never. They are your words alone, no mind is kept for them, and where play needs more of them the reply stops on that moment.",
  mind: "A session keeps their mind, their memories and how they regard people, as any principal's, and never speaks or acts for them; the reply stops as with off.",
  spirit: "That session also plays them where a moment needs more of them than you wrote, in the spirit of what you wrote and true to who they are, and the reply does not stop for it.",
  free: "It also plays them as any principal where you leave a span open.",
});

/**
 * How a chip's choice is finished by a reply Lumiverse starts, which only a page can start; null
 * when it waits for none. `regenerate` and `continue` are nothing but that command; the others set
 * up what the next reply does, then start it as the chip says (`Chip.as`): Regenerate, Continue, or
 * the player's own Send. The frontend starts it after them; an outside client tells the user to.
 */
export function chipStarts(chip: Pick<Chip, "kind" | "as">, choice: string): GenerateAs | null {
  if (choice === "regenerate" || choice === "continue") return choice;
  const kind = chip.kind;
  const starts = (kind === "reply_failed" && choice === "rerun") || (kind === "swipe_option" && (choice === "renarrate" || choice === "rerun")) || (kind === "read_failed" && choice === "rerun") || (kind === "claim" && (choice === "add" || choice === "drop")) || (kind === "check" && (choice === "roll" || choice === "drop")) || ((kind === "intent_gate" || kind === "outline_gate") && (choice === "play" || choice === "edit")) || (kind === "review" && chip.as !== undefined && (choice === "apply" || choice === "reject"));
  return starts ? (chip.as ?? "regenerate") : null;
}

/** Detail opened during an in-flight window shows "pending" until it closes (DESIGN §9.2). */
export interface PendingMark {
  panel: PanelId;
  entity: EntityId | null;
}

export interface CallMeterView {
  turn: { calls: number; tokens: number; ms: number; lookups: number };
  average: { calls: number; tokens: number; ms: number; lookups: number };
  p95: { calls: number; tokens: number; ms: number; lookups: number };
}

// ---------------------------------------------------------------- palette (DESIGN §12)

/** Exact outcome odds; the `p`s sum to 1. */
export interface OutcomeOdds {
  outcome: string;
  p: number;
}

export interface PaletteOption {
  label: string;
  /** Sent verbatim as `lre.action` params. */
  params: JsonObject;
  detail?: string;
  odds?: OutcomeOdds[];
  cents?: number;
  minutes?: number;
  /** Why the option can't be taken now; absent when it can. Never set on an option with `next` (only the final pick is judged). */
  disabled?: string;
  /**
   * A second pick (Drive's destination, Lend's borrower): at most 12 options, nearest first. Each
   * holds `{[param]: id}`; the UI sends the merged params of the whole picked chain.
   */
  next?: { param: string; label: string; options: PaletteOption[] };
  /** The option picks a person (a ref target of a person's kind), for a picker that takes only people where its action takes others too (the Money panel's, from Pay's). */
  person?: true;
}

export interface PaletteEntry {
  action: ActionId;
  label: string;
  /** `combat`: a world's combat actions (DESIGN §11), in its Combat tab. */
  group: "action" | "buy" | "pay" | "transfer" | "drive" | "lend" | "combat";
  /** One per target; one when the action has no target. */
  options: PaletteOption[];
  /** A free amount in cents, merged into params under `param`. */
  amount?: { param: string; min: number; max: number | null };
  /** A required number (Lend's days), pre-filled with `default` and merged into params under `param`; options are judged with the default. */
  number?: { param: string; label: string; min: number; max: number | null; default: number };
  /**
   * Who comes along (Go's `With`): the people in the scene the POV can see, any of whom the player
   * may tick; their ids are merged into params under `param` as a list. Absent with no one here.
   */
  people?: { param: string; label: string; options: { id: EntityId; name: string }[] };
  /**
   * Paying as (ORG-SPEC §3.6, Pay and Buy): the organizations the POV may spend for, any of which the
   * player may pick to pay instead of themselves (You, the sheet's first choice, sends none); its id
   * is merged into params under `param`. Absent when the POV may spend for none.
   */
  acting?: { param: string; label: string; options: { id: EntityId; name: string }[] };
  /** Done at once as your own edit, with its Undo, when pressed with no words (a tap that manages, plan §10.10); absent, it waits for your next message. */
  atOnce?: true;
}

/** A panel's press that waits for your next message, as the state view shows it (`StateView.staged`). */
export interface StagedPress {
  /** The request RPE holds for it. */
  request: string;
  /** The world's action pressed; null for a press of none. */
  action: string | null;
  /** Its values as the request keeps them (an amount of money as the world prints it). */
  values: JsonObject;
  /** Where it was pressed: the palette, the map or a panel. */
  from: string;
  /** What was pressed, and on what (null: on nothing), as the briefing gives them to the Author. */
  what: string;
  on: string | null;
  /** Both as one line: what was pressed, then on what. */
  label: string;
}

/** An omitted step runs on the books. Only an explicit world step runs the full simulation. */
export type TimelapseStep = "books" | "world";

/**
 * The Timelapse sheet. Its request is `lre.action {action, params: {target, overrides, followRoutine?, step?}}`:
 * `followRoutine` true lets the POV live its routine through the skip; false holds it where the story
 * has it, as a typed span does (DESIGN §8, §9.2). Absent, the world's `paletteFollowsRoutine` decides.
 */
export interface TimelapseView {
  action: ActionId;
  /** Why a timelapse can't start now (e.g. "Resume the clock first"); null when it can. */
  blocked: string | null;
  durations: number[];
  until: { label: string; detail?: string; target: TimelapseTarget }[];
  interrupts: Record<InterruptClass, InterruptPolicy>;
  /** Calendar level 1 rounds to day parts. */
  dayParts: boolean;
  /** "Follow my routine" as the sheet opens: the world's `routineSettings.paletteFollowsRoutine`. */
  followRoutine: boolean;
}

/** A fight under way, as the palette heads its Combat tab (DESIGN §11): the round, whose turn it is and what the POV has left. */
export interface PaletteEncounter {
  round: number;
  /** Whose turn it is, as the POV names them ("you", a name, or "someone"). */
  turn: string;
  yours: boolean;
  economy: { id: string; label: string; left: number; of: number }[];
}

export interface PaletteView {
  entries: PaletteEntry[];
  timelapse: TimelapseView | null;
  /** The fight under way, when there is one. */
  encounter?: PaletteEncounter;
}

/** The running chat's folded realism, time controls and adjudication policy (Play → Calendar, the World page). */
export interface ControlsView {
  realism: {
    preset: RealismPresetId;
    levels: Record<DomainId, Level>;
    /** Caps per detail band. */
    tierCaps: Record<Band, Partial<Record<DomainId, Level>>>;
    /** The world's tiers each band's caps reach, in order. */
    bandTiers: Record<Band, string[]>;
    /** The world's floors on effective levels (DESIGN §9.1, §11): its ruleset's, and Space 3 while the grid system is on; the sliders don't go below them either. */
    floors: Partial<Record<DomainId, Level>>;
    /** What this chat makes of a typed action's thing the world doesn't have (DESIGN §9.4): its own marker's, else the world's default, else its realism preset's. */
    claims: ClaimsPolicy;
  };
  time: {
    sceneType: SceneTypeId;
    sceneTicks: Record<SceneTypeId, number>;
    scale: number;
    paused: boolean;
    interrupts: Record<InterruptClass, InterruptPolicy>;
    speedThrough: Record<string, { mode: "offer" | "auto"; thresholdMinutes: number }>;
    montage: "key" | "day" | "week";
    unitCap: { agentDays: number; events: number };
  };
  /** The policy deciding this chat's checks (DESIGN §11): its own marker's, else the world's, else plain rolling. */
  adjudication: AdjudicationDef;
  /**
   * The chat's sections in rank order with their feed (DESIGN §6.11): the world's settings and the
   * GM's in this chat (null when the chat follows the world's). Settings, never what a section holds.
   */
  sections: { id: string; label: string; world: SectionFeed; chat: SectionFeed | null }[];
  /** Every renderer source a section can take (`include`), with the section it fills by itself and what it tells in plain words. */
  sources: { id: string; slot: string; label: string }[];
  /**
   * This chat's knowledge choices (DESIGN §6.11), each as the chat sets
   * it (null where it follows) beside what it follows: knowledge tracking, the user's switch
   * (the Track who knows what setting); the narrator's knowledge, the world's default (null when it sets
   * none), else the user's (the Narrator's knowledge and Narrator's secrets settings). The chat's wins, then the world's.
   */
  knowledge: {
    tracking: { chat: boolean | null; user: boolean };
    narrator: { chat: NarratorView | null; world: NarratorView | null; user: NarratorView };
  };
  /**
   * This chat's things choices (GM → This chat → Things, ITEMS-SPEC §9, §11): whether its impossible
   * holds are tidied automatically, the one-time Things tidied fix, as the chat sets it (null where it
   * follows) beside the world's (`tidy.auto`, Build → Packs → gear → Tidy up). The chat's wins.
   */
  things: {
    tidy: { chat: boolean | null; world: boolean };
  };
  /**
   * Where cash needs a machine or a branch (GM → This chat → Money, DESIGN §25.8): the chat's own
   * rule (null where it follows the world's) beside the world's switch (`features.atm`: on, off, or
   * null for its usual Money level), and the player character's Money level; null in a world without money.
   */
  cash?: { chat: boolean | null; world: boolean | null; level: number; usual: number } | null;
  /** The Tell the Author settings, the user's: what each confirm step's Tell switch starts from (DESIGN §11). */
  offstage: OffstageSettings;
}

/** A chat's realities as its answers carry them where it holds more than one: how many, and the scene's, by its id. */
export interface RealitiesHeld {
  count: number;
  scene: string;
}

export interface StateView {
  v: 1;
  chatId: ChatId;
  worldId: WorldId | null;
  revision: RevisionId | null;
  /** The revision the chat's entity definitions still come from, when an Upgrade left them behind `revision` (DESIGN §4.3 `migrate`). */
  definitionsFrom?: RevisionId;
  status: ChatStatus;
  /**
   * Retired: which of the previous builds' engines played this chat's turns (its classic steps, agents, or
   * the harness). Nothing sets it now; RPE plays every chat itself. Absent on a chat that isn't a world's.
   */
  engine?: "classic" | "agents" | "harness";
  hud: HudView | null;
  scene: SceneView | null;
  chips: Chip[];
  /** Under each reply the engine ran, the world's date and time once its turn ended, for the swipe shown, local to where the POV is (as the HUD reads it): `formatClock`'s "Tue 15 Sep 2026, 12:25 PM". */
  replyClocks: Record<MessageId, string>;
  keepReport: KeepLine[];
  pending: PendingMark[];
  /** Pack panel views keyed by `<packId>.<panel>`; each pack's `core/view.ts` owns the shape. */
  panels: Record<PanelId, JsonValue>;
  palette: PaletteView | null;
  /**
   * What waits for your next message from a panel (plan §10.10, "A panel action"): the request RPE holds (its id, which Send now and
   * Take it back name), the press as it was made (its action, its values as the request keeps them, where it was made), and what was
   * pressed and on what, the words the next briefing gives the Author (`what`, `on`), joined as one line (`label`). Absent or null: none.
   */
  staged?: StagedPress | null;
  /**
   * The panel's presses a turn of the chat's path was told and did not carry out, nor had refused, oldest first, each as `staged` gives
   * one: shown as not carried out until you send it again (`POST …/requests/:request/again`) or drop it (`…/drop`). A turn whose run
   * goes on shows none yet. Absent or empty: none.
   */
  notCarried?: StagedPress[];
  controls: ControlsView | null;
  meter: CallMeterView | null;
  packs: Record<PackId, number>;
  /** The attached revision's money display; format amounts with `formatMoney` from `shared/world`. */
  currency: WorldCurrency | null;
  /**
   * Where the chat holds more than one reality (plan §6.6): how many, and the scene's: what the pages ask the list of realities on, and
   * again only when either changes. Absent for a chat of one reality, whose view is what it always was.
   */
  realities?: RealitiesHeld;
  /**
   * What the GM page shows changes only with this (`gmKeyOf`): the state as the GM view reads it,
   * the chain's edits and the held and refused writes. A status flip, a message sent or a chip
   * answered that leaves them as they were doesn't move it, so the page isn't loaded again for it.
   * Absent on a chat that isn't a world's.
   */
  gmKey?: string;
}

/** A field on the GM view's entity form: as the entity's kind defines it (when it does) and as stored. */
export interface GmField {
  id: FieldId;
  label: string;
  type: FieldType;
  /** Stored, else the definition's default, else null; a derived field's value as read now. */
  value: JsonValue;
  /** `enum` values. */
  values?: string[];
  /** The bounds an edit is held to (a pool's evaluated max included). */
  min?: number;
  max?: number;
  /** A `ref` field's kind, when its definition names one. */
  ref?: string;
  /** Worked out from other values: shown, never edited. */
  derived?: true;
  /** Never offered to a model; the GM edits it like any other. */
  locked?: true;
  /** A progression's level: set from this field (its XP, by label) as that changes, never edited itself. */
  follows?: string;
  /** A value the kind doesn't declare (a pack's bookkeeping, an authored extra), edited as JSON. */
  extra?: true;
}

/** One relation an entity holds, with its fields; a regard's current value where the relationships pack reads one. */
export interface GmRelation {
  type: string;
  to: EntityId;
  toName: string;
  fields?: JsonObject;
  until?: number;
  value?: number;
}

/** Everything about one entity, secrets included (DESIGN §7). */
export interface GmEntity {
  id: EntityId;
  name: string;
  kind: string;
  tier: string;
  agent: boolean;
  pov: boolean;
  /** A person, who may travel with the player character (its party, DESIGN §9.3). */
  person: boolean;
  /** Removed by a GM, travelled to another reality, or inside something that did either: out of the world here until restored or back. */
  gone: boolean;
  /** The reality it travelled to from this one, by its id (plan §6.6): it stays known here, away, owning what it owned; absent where it is not away. */
  away?: string;
  /** Not in the world document: spawned while this chat ran. */
  spawned: boolean;
  /** `public`, `known_by`, `secret`, or `discoverable` (a thing hidden until searched for, DESIGN §7). */
  visibility: "public" | "known_by" | "secret" | "discoverable";
  /** A `discoverable` thing: whether the player character has found it. */
  found?: boolean;
  place: PlaceId | null;
  /** What holds it (`in`), if anything. */
  holder: EntityId | null;
  /** What it holds as (DESIGN §7 containment): a person carries, a vehicle or a container holds; absent, it holds nothing. */
  holds?: "person" | "vehicle" | "container";
  /** Where it may be put: only in a vehicle (a person riding, a vehicle carried on another), or nowhere (built in, fixed, or no thing at all); absent, inside anything that holds. */
  goes?: "vehicle" | "nowhere";
  /** A thing the player said they had, made real for their action (`fields.claimed`, DESIGN §9.4 player claims). */
  claimed: boolean;
  /** The posting total on it, for an account (minor units). */
  balance?: number;
  fields: GmField[];
  relations: GmRelation[];
  /** Each domain's effective level, and the override set on the entity (null: its tier decides). */
  levels: { domain: DomainId; level: number; override: number | null }[];
  /** Its classes, every facet's (hidden ones too), and tags, as selectors read them now. */
  class: Record<FacetId, FacetValueId[]>;
  tags: string[];
  /** The world ruleset's designed sheet read on this entity; null when the world designs none. */
  sheet: SheetSectionView[] | null;
  /** Its life state (DESIGN §8), and who knows it as it is: everyone but `unaware`, or only `aware` (people). */
  life: { state: string; label: string; acts: boolean; everyone: boolean; aware: { id: EntityId; name: string }[]; unaware: { id: EntityId; name: string }[] };
}

/**
 * One entity as GM → World's list shows it (`lre.gm.part` `roster`, `gmRosterEntry`): its name,
 * kind, tier and where it is, with its badges, a few hundred bytes; its page reads the full entry
 * (`entities` by id). What is false, empty or as most are (public, alive) is left out.
 */
export interface GmRosterEntry {
  id: EntityId;
  name: string;
  kind: string;
  tier: string;
  place: PlaceId | null;
  holder?: EntityId;
  visibility?: Exclude<GmEntity["visibility"], "public">;
  found?: boolean;
  /** Its life state when it isn't alive. */
  life?: { state: string; label: string; acts: boolean };
  holds?: NonNullable<GmEntity["holds"]>;
  goes?: NonNullable<GmEntity["goes"]>;
  tags?: string[];
  pov?: true;
  person?: true;
  agent?: true;
  gone?: true;
  away?: string;
  spawned?: true;
  claimed?: true;
}

/**
 * The GM view (DESIGN §7): everything as it stands, secrets and removed entities included, with
 * what the editor needs to change it. Loaded on request (`lre.gm`), never part of a state push.
 */
export interface GmView {
  entities: GmEntity[];
  /** Every kind, built in and the world's own, with the kind it extends (null for a root): a kind matches another when it is it or extends it, as the engine's `kindIs` walks the chain. */
  kinds: { id: string; label: string; extends: string | null }[];
  tiers: { id: string; label: string }[];
  /** The world's life states, built in and its own, in order: what the life editor offers. */
  lifeStates: { id: string; label: string; acts: boolean }[];
  domains: { id: DomainId; label: string }[];
  /** The world's classification facets, hidden ones too: what the classification editor offers. */
  classifications: Record<FacetId, FacetDef>;
  /** `pins`: how many lore entries are pinned to the place (DESIGN §24.5); `entry`: who may enter it, and whose it is (the orgs pack's `orgs.place_entry`, ORG-SPEC §3.9), absent without the pack. */
  places: { id: PlaceId; name: string; visibility: string; parent: PlaceId | null; pins: number; entry?: GmPlaceEntry }[];
  tracks: { id: string; label: string; kind: string; visibility: string; owner: string | null; stage: string; stages: { id: string; label: string; truth?: string }[] }[];
  relationTypes: { id: string; label: string; from: string; to: string; fields: { id: string; label: string; type: FieldType; min?: number; max?: number; values?: string[] }[] }[];
  /** Every party's money, the POV first, each at their own Money level (the economy pack's `economy.people_money`); empty without it. */
  money: FinanceView[];
  /** Every organization as the GM sees it (GM → Orgs, the orgs pack's `orgs.gm`): the party first, then each in id order, with who holds each power there and why; empty without the pack. */
  orgs: OrgGmView[];
  /** The fight under way as the GM sees it, everyone named and HP exact (the combat pack's `combat.gm`); null without one. Its shape is the Encounter card's. */
  encounter: JsonValue | null;
  /** Everyone this chat set a routine role for (`routine_follow`, DESIGN §8), with it, by entity id; one following their level's role, as the world sets it, isn't listed. Empty without the castlife pack. */
  routineRoles: { entity: EntityId; role: RoutineRole }[];
  /**
   * The ✎ fixes and GM edits in force on this chat's path, newest first, worded in full; `by`: a mechanical action of the player's, by how it reads,
   * rather than a correction (DESIGN §11); `undo`: the chat's chip that undoes it, for one on the latest reply (Undo covers the latest reply), else null.
   */
  edits: { messageId: string; seq: number; lines: string[]; by?: string; undo: string | null }[];
  /** Writes held during a reply that didn't apply when it finished, with the validator's reason. */
  refused: { id: string; reason: string }[];
  /** Writes made while a turn was under way and waiting for it (DESIGN §5.1, P2), oldest first: what each does, worded, and what it waits on. */
  held: GmHeldWrite[];
  /** Character minds (DESIGN §24.9): every character's fidelity and why, their latest mind, plans, notes, commitments and summary. */
  minds: MindsGmView;
}

/**
 * What one model step read of the world's lore (DESIGN §5.4, §6.5). It is shown to the player, so
 * an unrevealed secret entry is left out, never listed or counted; a query carrying a secret or
 * naming someone or somewhere the POV doesn't know is withheld, and so is a lookup naming a secret
 * entry; and `npc.choose`, which reads an NPC's private options, is `private`: its searches go
 * uncounted and its entries unlisted.
 */
export interface LoreStepTrace {
  step: StepPurpose;
  phase: "pre" | "post";
  policy: LorePolicy;
  /** How lookups reached the model: `none` when none were offered. */
  transport: "none" | "tools" | "need";
  /** Each search: the prefetch over the step's inputs, or a lookup the model asked for (with no text when the step may read an unrevealed secret or reads private inputs), and how many entries it matched that the player may know of, unless the step is `private`. */
  queries: { kind: "prefetch" | "search" | "get" | "list"; text: string; matched?: number }[];
  /** The entries the step was given, in order, with their token cost: no unrevealed secret, and none for a `private` step. `pinned`: pinned to where the player character is (DESIGN §24.5), given before any search. */
  entries: { title: string; tokens: number; cut: boolean; pinned?: true }[];
  /** The step read someone's private plans: how much it found, and how big, would say what those are. */
  private?: true;
  /** Lookup rounds made: one model call each, on the phase's lookup budget. */
  lookups: number;
  /** Why lookups stopped or changed course (the lookup budget ran out, the connection refused tools). */
  notes: string[];
}

/** One engine run's sections in the context inspector (`core.context`, DESIGN §6.5). */
export interface ContextGeneration {
  /** The generation id, or `dry:<n>` for a dry-run assembly. */
  id: string;
  at: number;
  /** `confirmed` once `WORLD_INFO_ACTIVATED` showed every forced entry; `unconfirmed` until then, or when one didn't activate. */
  activation: "confirmed" | "unconfirmed";
  /** `delivery`: found in a dry-run assembly when the inspector opened (`verified`), not found (`unverified`), or not yet checked. `cut`: lines left out over the section's own budget (the Minds section, DESIGN §24.3). */
  sections: { slot: string; label: string; tokens: number; clipped: boolean; cut?: number; delivery: "verified" | "unverified" | "unchecked" }[];
  budget: { sections: number; used: number };
  /** What the turn's model steps read of the world's lore, step by step (absent: none read any). */
  lore?: LoreStepTrace[];
  /** The turn's minds calls (DESIGN §24.5), with no text (absent: none ran). */
  minds?: MindCallTrace[];
}

/** The `core.context` panel: the last ten engine runs' sections, newest first, and standing warnings (book attachment and slot repair, preset caveats, journal notices). */
export interface ContextView {
  generations: ContextGeneration[];
  warnings: string[];
}
