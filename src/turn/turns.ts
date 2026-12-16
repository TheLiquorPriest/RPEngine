// A turn, from a tagged request to a saved message (plan §10.1, §10.7, §10.8, §6.3). Code gathers what
// the Author is shown and records what it did; it decides nothing about how a turn is run.
//
// Intake: the chat in RPE's store (a fork of a chat RPE knows shares its tree), the generations that
// ended unheard tied to what they saved, the chat's path compared with the turn tree, the turns that
// left the path cancelled, the wait for the previous turn's run (a swipe or regenerate does not wait for
// the attempt it replaces: it stops it), the new turn at the point the generation starts from (`start.ts`;
// a continue goes on with the turn its message is tied to, as a run of its own), the chat's session, the
// briefing's blocks (the turn's facts, the lore map, the world state, and from the story record the story
// so far and the story brief) with what has happened since the last turn. Intake's steps and its waits
// for the turn before are kept on the run apart.
//
// The run: RPH answers, its reply streamed to Lumiverse as it is written, the turn's folder (`folder.ts`)
// written alongside once the Author's first model call has gone out; the run may go on after the reply
// is out whole, and Lumiverse stopping before then stops it. A run that ends with no reply ends
// the reply with a plain line from a file.
//
// Commit: when Lumiverse says the generation ended, the saved message is read back and the turn tied
// to it by the hash of what was stored; an impersonation, which saves no message, leaves an attempt with
// no state. If the event was missed, the next intake ties it the same way.

import type { Database } from "bun:sqlite";
import { type Fields, type Guidance, type LinesPart, loadGuidance, type TemplatePart } from "../app/guidance";
import type { AgentRef, Clock, ContextBlock, DefinitionsApi, FilesPort, Harness, HistoryRange, JobState, JsonObject, LimitHit, Log, ModelLimits, PromptMessage, RawLayout, ReleasedPart, ReplyError, ReplySink, ResumableTurn, ResumeOptions, RunScope, Scope, SinceItem, ThinkingPiece, TraceRecord, TurnKind, TurnRequest, Usage } from "rp-harness/contract";
import { keptLoreFile, movesOf } from "rp-harness/helpers";
import { AsyncLocalStorage } from "node:async_hooks";
import { reconcile, type ChatChange, type ChatChanges, type ShownSwipe } from "../adapter/lumiverse/events";
import type { Feedback } from "../adapter/lumiverse/feedback";
import type { TaggedTurn, TurnPlayer } from "../adapter/lumiverse/provider";
import type { LumiverseReads, LvStep } from "../adapter/lumiverse/reads";
import type { Cut, PromptNotice } from "../adapter/lumiverse/receipt";
import type { LvMessage } from "../adapter/lumiverse/rows";
import { LumiverseError } from "../adapter/lumiverse/session";
import type { ReplyStream } from "../adapter/lumiverse/stream";
import { type TagLore, textHash } from "../adapter/lumiverse/wire";
import { type LiveHub, liveKind, shape } from "../app";
import { CAST_VIEWS, castPresentViews, castViews, type CastViewName, chatLine, findCharacter, type MemorySearch, type SourceReader, TAKE_IN_VIEW } from "../cast";
import { groupAt, playsGroup } from "../cast/ensemble";
import { calendarOf, formatClock } from "../engine/calendar";
import { placeOfEntity } from "../engine/scope";
import { mapView, mapWording, timelapseOperation } from "../iface";
import { knowledgeChange, type Lore, type LoreIndex, loreLines, loreMapFields, type LoreProjection, scanMark, type SecretSettingsFor } from "../lore";
import { placeLinesAt } from "../places";
import { tidyHolds } from "../play/path-events";
import type { ActivatedRead, TurnLoreMap } from "../lore/indexing";
import { isRecord, type JsonValue } from "../shared/json";
import { playAnswers } from "../play/service";
import { type ChangeRow, clockRecorded, type DueSource, type MapText, type PathReport, type Report, REVISE_TURN, type ShownMessage, type Store, StoreInputError, type StoreState, type TreeView, type TurnRow, type UserStore, worldState, type WorldStateInput } from "../store";
import { aboutOf } from "../store/fold";
import { type SceneSession, sceneSession, storyBrief, storyCoverage, storyRecordParts } from "../story";
import { storyAt } from "../story/path";
import { type StorySoFar, storySoFar } from "../story/sofar";
import type { HistoryHide } from "../story/hide";
import { firstHeld, withRpeMarks } from "../story/window";
import { type ChatFolders, mergeTurnRecord, type Pruned, RPE_GUIDANCE, type TreeChats, type TreeFiles, type TreeNotes, turnFolderName, type TurnRecordMessage, type TurnRecordTokens } from "../tree";
import { changeSaid } from "./card-words";
import { type Attempt, type AttemptFeedback, type CastFolder, type FolderAsk, type FolderLore, writeAlongside, writeTurnFolder } from "./folder";
import { ACTIVATED_LORE_FILE, ACTIVATED_LORE_PART, goneSince, type HeldLore, type LeadChoice, leadChoices, loreHash, type SceneBefore, sceneFields, type SceneKept, sceneOf, sceneRead, SESSION_CACHE, standingLetGo } from "./lore-kept";
import { jobsEndedBetween } from "./jobs";
import { ownerEditsBefore } from "./owner-changes";
import type { OffstageSettings } from "../shared/offstage";
import type { Writes } from "./kv";
import type { TurnPrompts } from "./prompt";
import type { TurnMarks } from "./marks";
import type { ComposerAsk, PanelAsk, Requests } from "./requests";
import { writeTurnRecord } from "./record";
import { leftOutOf, maxTokensOf, prefillOf, promptOf, samplingOf, summarizedOf, textOf } from "./request";
import type { TurnLedgerStore } from "./ledger";
import { livedText, placeAttempt, type Refused, REVISE_ASKED, REVISE_LINES, REVISE_SITUATION, revisedText, type RevisionViewDeps } from "./revise";
import { endRevision, keepRevision, type RevisionReport, type RevisionRow, revisionFor, revisionOf, revisionsToFinish, runningRevisions } from "./revisions";
import { bestUsage, CARRIED_SESSION, endedError, type IntakeStep, type NotGiven, type Run, type RunRecord, type Runs, type Stretch } from "./runs";
import type { HaltedRow, HaltedTurns, ResumeSeam } from "./resume";
import { recordTurnWholeFiles, type WholeFileGate, type WholeFileInForce } from "./whole-files";
import { maskWorldInfoScanExclusions, SCAN_SETTING, scannedSteps, scanSettingsOf } from "./scan";
import type { Approvals } from "./approvals";
import type { FactsRegistry } from "./facts";
import { readSituations, type SituationReads, situationsOf } from "./situations";
import { type ReviseReply, type TurnSettings, turnSettings } from "./settings";
import { ThinkingOut, type ThinkingOutOptions } from "./thinking-out";
import { type FoundItem, foundItems, type GoneTurn, type KeptItem, type SinceKept } from "./since";
import { stageAt, stageCues } from "./stage";
import { generationStart, seenOf } from "./start";
import { guidanceTexts } from "./texts";
import type { NextMessageGate } from "./next-message";
import { type EndedWork, isWholeFileDefinition, leftOutMessages, prepareCarriedWindow, promptChars, promptMessageText, type TurnStartSnapshot, TurnStartStore } from "./turn-start";
import { previousRunWait, recordDurableInterrupted, type StopTurnOptions, stopTurnThroughHarness } from "./waits";

/** Whether a prompt message looks like a post-history preset/system injection rather than player chat text. */
function isPresetInjectionUserMessage(text: string): boolean {
  const trimmed = text.trimStart();
  return /^<(?:critical_guidance|post_history|system_instructions|author_note|jailbreak)\b/i.test(trimmed);
}

/** Finds the latest real player or assistant chat message index in `messages`, preferring `layout`'s `history` parts over post-history preset injections. */
function lastHistoryMessageIndex(messages: readonly PromptMessage[], layout: RawLayout | undefined, role: "user" | "assistant", before?: number): number {
  const end = before !== undefined ? Math.min(before, messages.length) : messages.length;
  const hasHistoryMarks =
    layout !== undefined &&
    layout.messages.some((m) => m.parts.some((p) => p.kind === "history" && p.summarized !== true));
  if (hasHistoryMarks && layout !== undefined) {
    for (let i = end - 1; i >= 0; i--) {
      if (messages[i]?.role !== role) continue;
      const marked = layout.messages[i]?.parts.some((p) => p.kind === "history" && p.summarized !== true) === true;
      if (marked) return i;
    }
    return -1;
  }
  let fallback = -1;
  for (let i = end - 1; i >= 0; i--) {
    const m = messages[i];
    if (m?.role !== role) continue;
    const text = promptMessageText(m).trim();
    if (text === "") continue;
    if (role === "user" && isPresetInjectionUserMessage(text)) {
      if (fallback === -1) fallback = i;
      continue;
    }
    return i;
  }
  return fallback;
}

/**
 * A turn ended before a word of its reply went out, and the empty reply Lumiverse kept for it (for the progress lines in its thinking)
 * stays in the chat: `lumiverse.reply.removeEmpty` is off (it is on as shipped), or the reply could not be taken away. The chat's page
 * says what to do with it.
 */
export const EMPTY_REPLY_KIND = liveKind("empty_reply", {
  data: shape.object({ turn: shape.text(), message: shape.text(), off: shape.yesNo() }),
  does: "A turn ended before a word of its reply went out, and the empty reply Lumiverse kept for it stays in the chat, by its turn and message; `off` says the setting lumiverse.reply.removeEmpty is off (false: it is on, and taking the reply away failed). The page says what to do with it.",
});

export const TURN_HALTED_KIND = liveKind("turn_halted", {
  data: shape.union(
    shape.object({ turn: shape.text(), message: shape.nullable(shape.text()), cause: shape.oneOf("failed", "stopped", "limit", "restart") }),
    shape.object({ turn: shape.text(), gone: shape.literal(true) }),
  ),
  does: "A turn of the chat stopped before it finished and its work can be gone on with, by its turn, the message its reply went to (null where Lumiverse kept none) and why it stopped; or such a turn was gone on with to its end or let go (`gone`). The line under its reply, the HUD and the drawer offer Resume while it stands.",
});

/** How a press to go on with a turn asked Lumiverse for the chat's reply again: as a continue of the message that holds what went out, a regenerate of it, or a reply after the player's message. */
export type GoOnAs = "continue" | "regenerate" | "new";

/** What a press to go on with a turn did: the generation Lumiverse began, how it was asked, and what becomes of the reply shown; or why nothing began. */
export type GoOnAnswer =
  | { started: { generation: string; as: GoOnAs; shown: "keep" | "drop" } }
  | { refused: "none" | "left" | "running" | "asked" }
  | { refused: "point"; call: number }
  | { refused: "not-started"; words: string };

/** A request for a turn refused because RPE is stopping: nothing of it was begun or changed. Its message is the turn-errors part's `rpe_stopping`. */
class RefusedAsStopping extends Error {
  override name = "RefusedAsStopping";
}

/** A press to go on with a turn, waiting for the request Lumiverse sends for it: known by the generation's id once Lumiverse gives it. */
interface GoOnAsk {
  turn: string;
  run: string;
  session: string;
  options: ResumeOptions;
  /** Optional steer words kept for non-standing leads when `live.tell` returned `false`, delivered via `live.say` once `traceRun` starts. */
  say?: string;
  as: GoOnAs;
  /** The message the reply goes on in, and what it held before (`keep`); null where none. */
  message: string | null;
  base: string;
  started: Promise<string | null>;
}

/** The run kinds whose stopped work RPE keeps to go on with: a continue's and an impersonation's are not, nor a Settle now's, which owes no reply. */
const HALTABLE: Readonly<Record<string, true>> = { new: true, swipe: true, regenerate: true, resume: true };

/** The prompt parts the turn lane lays its texts out by (each under `.prompts/`). */
export const PARTS = {
  progress: "progress",
  notices: "notices",
  errors: "reply-errors",
  turnFacts: "turn-facts",
  loreMap: "lore-map",
  worldState: "world-state",
  /** Outstanding Promises laid out by `guidance/.prompts/world-promises.md` (`world:promises`, task 4.69 (f)). */
  worldPromises: "world-promises",
  storySoFar: "story-so-far",
  storyBrief: "story-brief",
  briefing: "briefing",
  turnErrors: "turn-errors",
  /** The turn's reply as saved, as an agent is given it by name (`turn:reply(saved)`). */
  turnReply: "turn-reply",
  /** The turn's result, the beats it opened and its staged changes in both lanes, as an agent is given it by name (`turn:result`). */
  turnResult: "turn-result",
  /** The scene digest, the scene before and what of this scene lies before the messages handed over, as an agent is given it by name (`story:scene-digest`). */
  sceneDigest: "scene-digest",
  /** The ruleset's parts with their sizes, as an agent is given it by name (`ruleset:index`). */
  rulesetIndex: "ruleset-index",
} as const;

/** The names the briefing's template places the host's blocks by. */
export const BLOCKS = { turnFacts: "turn-facts", loreMap: "lore-map", worldState: "world-state", storySoFar: "story-so-far", storyBrief: "story-brief", onStage: "on-stage", notGiven: "not-given", promptCut: "prompt-cut" } as const;

/** The briefing's header field that names the cast's views of the characters on stage the Author is given (`castPresentViews`). */
export const ON_STAGE_VIEWS = "on_stage_views";

/** What a turn keeps of the feedback typed in Lumiverse's regenerate dialog, in `turn_told`: a `Feedback`, the newest the word that stands. */
export const FEEDBACK_TOLD = "feedback";
/** The told kinds of the breakdown's word on a turn's feedback: it disagreed (`{ was, now }`), or agreed (the feedback). */
export const FEEDBACK_CORRECTED = "feedback-corrected";
export const FEEDBACK_CONFIRMED = "feedback-confirmed";

/**
 * A text's tokens as the model layer counts a prompt (`ModelsApi.count`): at RPH's characters to a token for the chat
 * (`tokens.charsPerToken`, `TurnSettings.charsPerToken`). Every budget the turn fills is counted by it, and by no figure of RPE's own.
 */
export function tokenCount(charsPerToken: number): (text: string) => number {
  return (text) => Math.ceil(text.length / charsPerToken);
}

/** The name an agent is given the drawn layer of the map the player's character stands on by (the Author's opening, plan §10.2). */
export const DRAWN_MAP = "map:drawn";

/**
 * The drawn layer of the map the player's character stands on, at the scope's turn's start or the chat's head, with its grid and version;
 * null where the chat has no world, or no map is drawn where he stands.
 */
export function drawnLayer(store: Store, scope: Scope, map: MapText): { grid: string; drawn: string; text: string } | null {
  const user = store.user(scope.user);
  if (user.chat(scope.chat) === null) return null;
  const turn = scope.turn === undefined ? null : user.turn(scope.turn);
  const { state } = turn === null || turn.chat !== scope.chat ? user.headState(scope.chat) : user.stateAt(turn.id);
  const doc = store.env.worlds(state.world.revision);
  const place = doc === undefined ? null : placeOfEntity(state.world, doc.pov);
  return place === null ? null : map.text({ state, env: store.env, place, layer: "drawn" });
}

/**
 * What the briefing's world state carries beside the store's own lines at `turn` (or in `given`, a state read after it: the chat's head):
 * the host's record of each place it shows in full (`src/places`), and, with the chat's tidy-up on, the holds that cannot be, each with
 * the fix the tidy-up would make, listed and never applied (R-173). The turn's briefing and the World page's Overview both take them.
 */
export function worldStateBeside(store: Store, user: string, chat: string, turn: string, settings: Pick<TurnSettings, "places" | "map" | "taps">, given?: StoreState, times?: Map<string, string | null>, missedCache?: Map<string, Set<number>>): Required<Pick<WorldStateInput, "placeLines" | "holds">> {
  return { placeLines: placeLinesAt(store.user(user), store.env, chat, turn, settings.places, settings.map, given, times), holds: tidyHolds(store, user, turn, settings.taps.tidy, given, missedCache) };
}

/** The first `count` words of a text, joined by single spaces. */
function firstWords(text: string, count: number): string {
  return text.trim().split(/\s+/).slice(0, count).join(" ");
}

/**
 * The parts in force that lay out the cast's views `names` names, by view: a view by its own name, or a view of one casting
 * (`history:principal`). A view whose part is switched off has none, and is given no text.
 */
export async function castLayouts(guidance: Pick<Guidance, "part">, names: readonly string[]): Promise<Partial<Record<CastViewName, TemplatePart>>> {
  const layouts: Partial<Record<CastViewName, TemplatePart>> = {};
  for (const view of Object.keys(CAST_VIEWS) as CastViewName[]) {
    // A view asked with an argument (`imported[core.md]`, a range of perceptions) and the plan of what waits (`take-in`, which gives the perceptions where they fit one batch) are laid out by the same parts.
    const asks = (name: string): boolean => name === view || name.startsWith(`${view}:`) || name.startsWith(`${view}[`) || (name === TAKE_IN_VIEW && view === "unprocessed-perceptions");
    if (!names.some(asks)) continue;
    const part = await guidance.part(CAST_VIEWS[view]);
    if (part?.format === "template") layouts[view] = part;
  }
  return layouts;
}

/** A session's id while a chat has none yet: the settings are read before the turn that opens one, and no file of theirs is a session's. */
export const NO_SESSION = "none";

/**
 * How a run's reply ends where none went out whole: the reply-errors part's lines; whether `reply.lastText` sends the Author's last
 * plain text in their place; and, for a reply asked for whole, its hold in milliseconds from its arrival, null for none. And the line
 * that heads a stretch of an agent's thinking in the chat's thinking block, with how that thinking is gathered and how much of it the
 * block is given (`thinking-out.ts`); null where the run's reply goes to no chat (a Settle now), which then takes no thinking.
 * `resumes`: RPH keeps a turn that stopped to go on with (`resume.turns`), so its line can say so.
 */
interface Ending {
  errors: LinesPart | undefined;
  notices?: LinesPart | undefined;
  lastText: boolean;
  hold: number | null;
  heading: ((agent: AgentRef) => readonly string[]) | null;
  thinking: Omit<ThinkingOutOptions, "clock"> | null;
  resumes: boolean;
}

/** The definitions the progress part's rows name by their own words; any other agent is named by its definition. */
const THINKERS: Readonly<Record<string, true>> = { author: true, gm: true, narrator: true, character: true };

/**
 * What a person calls `agent`, as the fields the progress part's rows name it by: whose it is (`is.<definition>`, or `is.other`) and
 * its name, the character's it plays, by `character`, or its definition's. A character agent whose character cannot be found is named
 * by its definition, as another agent is. The one naming of an agent for a person: the thinking block's headings take it, and the
 * harness's progress lines about an agent take it through `names`.
 */
export function agentNaming(agent: AgentRef, character: (id: string) => string | null): JsonObject {
  const played = agent.plays === undefined ? null : character(agent.plays);
  const kind = agent.definition === "character" && played === null ? "other" : Object.hasOwn(THINKERS, agent.definition) ? agent.definition : "other";
  return { is: { [kind]: true }, name: played ?? agent.definition };
}

/** A chat's character by its id or its name, as the cast names it there, the chats it carries on from among them; null for one it does not know. */
export function characterName(store: Store, user: string, chat: string): (id: string) => string | null {
  return (id) => findCharacter(store.db, user, chatLine(store.user(user), chat), id)?.name ?? null;
}

/** One heading sequence per reply. A missing row suppresses only its own line. */
export function thinkingHeadings(progress: Pick<LinesPart, "line"> | undefined, character: (agent: AgentRef, id: string) => string | null) {
  let headed: { lane: string | undefined } | null = null;
  return (agent: AgentRef): readonly string[] => {
    const lane = agent.agentLane;
    const rows: string[] = [];
    if (headed === null || headed.lane !== lane) {
      const known = lane !== undefined && ["gm", "story", "record", "reply", "cast", "world"].includes(lane);
      const fields = lane === undefined ? { is: { other: true } } : { is: { [known ? lane : "other"]: true }, lane };
      const band = progress?.line("lane", fields);
      if (band) rows.push(band);
      headed = { lane };
    }
    const name = progress?.line("thinking", agentNaming(agent, (id) => character(agent, id)));
    if (name) rows.push(name);
    return rows;
  };
}

/**
 * One of the turn's own failures, refusals and stops (a turn RPE cannot play, a run stopped, a read of Lumiverse it cannot make) in the
 * words of the turn-errors part in force for the chat; the case's name alone where the part has no line for it or cannot be read, so
 * that a stop is never held up by its words.
 */
export async function turnErrorWords(files: FilesPort, at: { user: string; chat: string }, name: string, fields: Fields = {}): Promise<string> {
  try {
    return lines(await loadGuidance(files, { user: at.user, chat: at.chat, session: NO_SESSION }).part(PARTS.turnErrors))?.line(name, fields) ?? name;
  } catch {
    return name;
  }
}

/**
 * A limit reached, as the fields of a line that tells it: which (`limit`, and `is.<limit>`), over what, the limit and the count; and,
 * where the limit was not passed but too little was left under it for an answer, the least room an answer is given (`floor`) and what
 * was left (`left`), for a line of its own.
 */
export function limitFields(hit: LimitHit): Fields {
  return { limit: hit.limit, is: { [hit.limit]: true }, per: hit.per, max: hit.max, value: hit.value, ...(hit.floor !== undefined ? { floor: hit.floor, left: hit.max - hit.value } : {}) };
}

/**
 * How a turn's run ended, in the words of the reply-errors part: why it ended with no reply; or, `after` its reply began to go out, why
 * the turn's record of that reply was not finished (the part's line of the same name ending `-after`). A provider that failed after its
 * call was made more than once gives the line `tries` and what broke the last (`is.<kind>`, `too-long` as `tooLong`). A call the provider
 * refused under its own policy gives `is.refused` however many tries were made, with the category the provider gave it (`category`) and
 * the connection its last try was made on (`connection`), where they came. A limit with too little left under it for an answer is told by
 * its own line, `limit-floor`. A request that went on with its turn and was refused that (`resume`) gives `is.<why>` with its `call` or
 * `connection`. `resumable`: the turn's work is kept to go on with, which the line says where it has the words. "" where the part has no
 * such line.
 */
export function replyErrorWords(e: ReplyError, errors: LinesPart | undefined, after = false, resumable = false): string {
  const said = e.broke;
  const refused = said?.failure === "refused";
  const broke =
    said !== undefined && (said.tries > 1 || refused)
      ? { ...(said.tries > 1 ? { tries: said.tries } : {}), is: { [said.failure === "too-long" ? "tooLong" : said.failure]: true }, ...(said.category !== undefined ? { category: said.category } : {}), ...(said.connection !== undefined ? { connection: said.connection } : {}) }
      : {};
  const resume = e.resume === undefined ? {} : { is: { [e.resume.refused]: true }, ...("call" in e.resume ? { call: e.resume.call } : {}), ...("connection" in e.resume ? { connection: e.resume.connection } : {}) };
  const fields = { ...(e.detail !== undefined ? { detail: e.detail } : {}), ...(e.limit !== undefined ? limitFields(e.limit) : {}), ...broke, ...resume, ...(resumable ? { resumable: true } : {}) };
  const code = e.code === "limit" && e.limit?.floor !== undefined ? "limit-floor" : e.code;
  return errors?.line(after ? `${code}-after` : code, fields) ?? "";
}

/**
 * The line of a reply asked for whole that its hold stopped before a word of it was written (`hold`): the hold, in seconds, and how the
 * lead's model call stood (`run.leadCall`): the times it was made, the one under way counted, where one of them failed, what broke the last
 * that failed, and whether the one under way had had no answer yet. "" where the part has no such line, or the hold did not stop the run.
 */
function holdWords(run: Pick<Run, "stoppedBy" | "leadCall">, errors: LinesPart | undefined, resumable = false): string {
  if (run.stoppedBy === null || !("hold" in run.stoppedBy)) return "";
  const { failed, open } = run.leadCall;
  const broke = failed === null ? {} : { tries: failed.tries + (open !== null ? 1 : 0), is: { [failed.failure === "too-long" ? "tooLong" : failed.failure]: true } };
  return errors?.line("hold", { seconds: Math.round(run.stoppedBy.hold / 1000), ...broke, ...(open !== null && !open.heard ? { waiting: true } : {}), ...(resumable ? { resumable: true } : {}) }) ?? "";
}

/** The connection the harness runs a lead's definition on for the scope (`definitions.list`'s `runsOn`), by its id: null for his default, or where none resolves. */
export async function leadConnection(definitions: Pick<DefinitionsApi, "list">, scope: Scope, lead: string | null): Promise<string | null> {
  if (lead === null) return null;
  return (await definitions.list(scope)).find((d) => d.name === lead)?.runsOn.connection?.id ?? null;
}

/**
 * The first history message the prompt holds, on the chat's path: the window's cut, or past it, where the model's own window trimmed
 * the oldest of what the window kept, the message after the newest it trimmed. Null where neither left anything out.
 */
function keptFirst(cut: TaggedTurn["cut"], steps: readonly LvStep[]): { id: string } | null {
  if (cut.trimmed === null) return cut.keep;
  const after = steps[steps.findIndex((s) => s.id === cut.trimmed?.to.id) + 1];
  return after === undefined ? cut.keep : { id: after.id };
}

/** The notice that tells each way a job can end (plan §13.5): a job that did not finish is never told as finished. */
const JOB_ENDS: Readonly<Partial<Record<JobState, string>>> = { done: "job_finished", failed: "job_failed", cancelled: "job_cancelled", interrupted: "job_interrupted", "off-path": "job_off_path" };

export interface TurnLaneDeps {
  leadAnswer?: import("./authority").LeadLaunch;
  playOwner?: import("./authority").InstalledPlay;
  firstLead?: import("./authority").LeadIssuer["first"];
  store: Store;
  writes: Writes;
  files: TreeFiles;
  chats: TreeChats;
  /** The records a turn's folder keeps of what ran in it, without what the transcripts hold (`TurnTrace.kept`): read at a turn's start for what the lead of the turn before did to its own window (plan 3.2 §6.2). */
  kept(scope: RunScope): Promise<TraceRecord[]>;
  /** The one way a chat is taken on (`chatTaker`): its row in the store and its folders, made by its first turn unless a page, a job or a write named it first. */
  place(user: string, chat: string): Promise<ChatFolders>;
  prompts: TurnPrompts;
  lore: Lore;
  /** The lore index, whose full lore map the briefing holds. */
  loreIndex: LoreIndex;
  runs: Runs;
  /** What he asks for beside his words (`requests.ts`): told to the turn that answers it, and kept with it. */
  requests: Requests;
  /** The marks each turn carries apart from its run's status (`marks.ts`). */
  marks: TurnMarks;
  /** The turn ledger (`ledger.ts`): message header at intake, message updates, settlement, owed queries, and path-departure notifications. */
  ledger?: Pick<TurnLedgerStore, "beginTurn" | "updateMessage" | "turnLeft" | "settled" | "owedOnPath">;
  /** The next-message gate (`next-message.ts`, 4.58 (d)): asks, waits, or stops owed work at next request when a new message arrives while work is owed. */
  nextMessage?: NextMessageGate;
  /** In-memory holder of per-turn intake snapshots for the standing Author's `turn:start` view (`turn-start.ts`). */
  starts?: TurnStartStore;
  /** What the store keeps of a chat's secrecy (`secretSettings`): the knowledge switch and threshold recorded at each turn's start. */
  secretSettings: SecretSettingsFor;
  /** What comparisons of a chat's path found, kept with the chat. */
  since: SinceKept;
  /** The questions a lane set to Confirm waits on, kept with the turn's card: what is waiting is told at a turn's start. */
  approvals: Approvals;
  /** The notes agents write, put as they stand at each turn's start (plan §5.4). */
  notes: TreeNotes;
  /** The projection book (`lore.projection`), brought up to date after a run's reply and at each change of the path, never on the reply's path. */
  projection: Pick<LoreProjection, "refresh">;
  /** What the index file derives of a chat (the state's search index, the vectors of search by meaning), dropped when Lumiverse deletes the chat. */
  forgetChat(user: string, chat: string): Promise<void>;
  /** Prunes the chat's older turn folders (plan §5.5), sparing these folders of turns going on. */
  pruneTurns(user: string, chat: string, spare: ReadonlySet<string>): Promise<Pruned>;
  /** What time brings due, for the world state's due section. */
  due: DueSource;
  /** What a migration carried of a chat, for its first briefing on RPE. */
  migrated: MigratedSource;
  /** A character's sources read live, for a view of those on stage that shows them (`base`). */
  sources: SourceReader;
  /** The facts every area counts, read for the situations a turn names (`situations.ts`). */
  facts: Pick<FactsRegistry, "read">;
  /** The cast's search of a character's memories by the words of a cue, through the index file. */
  search?: MemorySearch;
  live: LiveHub;
  /** The adapter's reads of Lumiverse; null before it is mounted, or when RPE is not set up for a Lumiverse. */
  reads(): LumiverseReads | null;
  /** Stops a generation of the user's in Lumiverse, as the user's own Stop does; false when it was not going on. */
  stopGeneration(generation: string): Promise<boolean>;
  /**
   * Takes away the reply a turn's generation staged in the chat, where it still holds no text (the whole message, `swipe` null, or that
   * swipe), as the user's own delete does, and only where `lumiverse.reply.removeEmpty` is on: null where it is off (or RPE cannot reach
   * Lumiverse) and nothing was asked; else whether it was taken away.
   */
  removeEmptyReply(user: string, chat: string, message: string, swipe: number | null): Promise<boolean | null>;
  /**
   * Old messages hidden in Lumiverse by RPE (plan 3.2.1 item 11): what it holds as hidden of a chat, whose text agents read; what Lumiverse
   * tells of the chat, which keeps that record true; and the hide after a turn's reply has landed, never during a run.
   */
  hide: Pick<HistoryHide, "rpeHidden" | "heard" | "afterTurn">;
  /** The tidy of the tree that runs by itself (item 10), asked after each turn's reply has landed: it decides by his settings whether it is due, and never holds the turn back. */
  tidy(user: string): void;
  /** RPH's resume, through RPE's one seam to it (`resume.ts`). */
  resumes: ResumeSeam;
  /** The turns that stopped before they finished and can be gone on with. */
  halted: HaltedTurns;
  /**
   * A generation started in the chat through Lumiverse's own route, as the user (`Writes.startGeneration`): its kind, the message it
   * writes in, and the Lumiverse connection it goes to (the chat's own where null); Lumiverse's id of it. Throws where RPE cannot reach
   * Lumiverse, or Lumiverse refuses it.
   */
  startGeneration(user: string, chat: string, how: { type: "normal" | "regenerate" | "continue"; message: string | null; connection: string | null }): Promise<string>;
  /**
   * A revision's reply added as a new swipe of the reply it revises, through Lumiverse's own route as the user (`Writes.addSwipe`): the
   * message as Lumiverse stored it, showing the new swipe. Throws where RPE cannot reach Lumiverse, or Lumiverse refuses it, its answer whole.
   */
  addSwipe(user: string, chat: string, message: string, text: string): Promise<LvMessage>;
  /**
   * A turn of the chat stopped on a failure and was kept to go on with (`assistant.tryFirst`): where the chat's setting is on and the
   * turn was never tried, the Assistant is started in a job of the chat to try it first. Never holds the lane up; its own failures are its own.
   */
  tryFirst?(halted: HaltedRow, resumable: ResumableTurn): void;
  /** The first-message whole-file definition gate (`4.01-crossing.md` §2.6, `whole-files.ts`). */
  wholeFiles?: WholeFileGate;
  /** The harness, once built. */
  harness(): Harness;
  /** The Lumiverse user this RPE plays for; null before one is set. */
  owner(): string | null;
  clock: Pick<Clock, "now" | "setTimeout" | "clearTimeout">;
  log: Log;
}

/** What a migration carried of a chat, as the composition gives it: the turn lane reads no migration of its own. */
export interface MigratedSource {
  /** The prompt part that lays it out. */
  part: string;
  /** The notice that tells it, with the part's text as its `carried`. */
  notice: string;
  /** The part's fields; null where no migration imported the chat. Whether a turn is told them is the turn lane's to judge, by its own line. */
  fields(user: string, chat: string): Fields | null;
}

/** RPH's usage as an OpenAI-compatible one, for the reply's end. */
function usageOut(u: Usage): { prompt_tokens: number; completion_tokens: number; total_tokens: number } {
  return { prompt_tokens: u.input, completion_tokens: u.output, total_tokens: u.input + u.output };
}

function lines(part: TemplatePart | LinesPart | undefined): LinesPart | undefined {
  return part?.format === "lines" ? part : undefined;
}

/** The notices part's line that tells each thing a lead was not given (`NotGiven`). */
const NOT_GIVEN_LINES: Readonly<Record<NotGiven["what"], string>> = {
  pictures: "pictures_not_taken",
  parts: "parts_not_carried",
  "world-state": "world_state_failed",
  "on-stage": "on_stage_failed",
};

/** What a lead was not given, one line of the notices part each: the messages that held it and how many, or why a block could not be made. */
function notGivenText(notGiven: readonly NotGiven[], notices: LinesPart | undefined): string {
  return notGiven
    .flatMap((n) => {
      const line = notices?.line(NOT_GIVEN_LINES[n.what], "error" in n ? { error: n.error } : { count: n.count, messages: n.messages.join(", ") });
      return line === undefined || line.trim() === "" ? [] : [line];
    })
    .join("\n");
}

/** The notices part's line that tells each thing the receipt found of the prompt (`PromptNotice`, R-103). */
const CUT_LINES: Readonly<Record<PromptNotice["kind"], string>> = {
  unmatched: "cut_unmatched",
  pictures: "cut_pictures",
  uncut: "cut_uncut",
  "joining-unread": "cut_joining_unread",
  "room-unknown": "cut_room_unknown",
};

/**
 * What the receipt found of the prompt, one line of the notices part each, with its fields; then what Lumiverse's own clipping left
 * out inside the window, by its line for what clipped it (`cut_clipped_<by>`), where it left any out.
 */
function cutText(cut: Pick<Cut, "notices" | "clipped">, notices: LinesPart | undefined): string {
  const clipped = cut.clipped !== null && cut.clipped.count > 0 && cut.clipped.by !== null ? [notices?.line(`cut_clipped_${cut.clipped.by.replaceAll("-", "_")}`, { count: cut.clipped.count })] : [];
  return [...cut.notices.map(({ kind, ...fields }) => notices?.line(CUT_LINES[kind], fields)), ...clipped].flatMap((line) => (line === undefined || line.trim() === "" ? [] : [line])).join("\n");
}

function words(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Whether the turn `before` is on `turn`'s own line ahead of it: among the turns it was made after. */
function madeAfter(store: UserStore, turn: TurnRow, before: string): boolean {
  const ahead = store.turn(before);
  if (ahead === null) return false;
  let at: TurnRow | null = turn;
  while (at !== null && at.depth > ahead.depth) at = at.parent === null ? null : store.turn(at.parent);
  return at !== null && at.id === ahead.id && at.id !== turn.id;
}

/**
 * The swipe a generation wrote, as Lumiverse saved it (plan §6.3): the one it was given at its start, which need not be the one shown
 * now; for a message Lumiverse made only when it saved, its one swipe; for a continue its tag could not place, the swipe its generation
 * named on the message its end names. Null when which swipe it wrote cannot be told.
 */
function writtenOf(run: RunRecord, saved: LvMessage): LvMessage["saves"][number] | null {
  if (run.target === saved.id && run.swipe !== null) return saved.saves[run.swipe] ?? null;
  if (saved.saves.length === 1 && (run.target === null || run.kind === "continue")) return saved.saves[0] ?? null;
  return run.kind === "continue" && run.target === null && run.swipe !== null ? (saved.saves[run.swipe] ?? null) : null;
}

/** The text a message shows: its showing swipe's, where its hash is the one the message shows by, else its content. */
function shownText(m: LvMessage): string {
  const save = m.saves[m.swipe]?.text;
  return save !== undefined && textHash(save) === m.shown.hash ? save : m.text;
}

/**
 * How Lumiverse saved a continue's reply (plan §10.8): the text the swipe held, the preset's continue postfix, then the new text
 * (`generate.service.ts:4129-4147`, `:3636-3642`). The postfixes Lumiverse offers are none, a space or newlines, and one is left out
 * where the text already ends with it (`prompt-assembly.service.ts:662-670`). Gives that join where `saved` is `base`, whitespace or
 * nothing, then `reply`; null where it is anything else.
 */
function joinOf(saved: string, base: string, reply: string): string | null {
  if (saved.length < base.length + reply.length || !saved.startsWith(base) || !saved.endsWith(reply)) return null;
  const join = saved.slice(base.length, saved.length - reply.length);
  return join.trim() === "" ? join : null;
}

/** Where what a run that goes on with a turn records begins (`RunRecord.mark`, which holds the story's and the cast's changes with the engine's): taken inside the write that keeps the run. */
function marksOf(store: UserStore, turn: string): Pick<RunRecord, "mark"> {
  return { mark: store.changes(turn).at(-1)?.ord ?? -1 };
}

/** What a turn's intake found that the block of what has happened since the last turn tells. */
interface Found {
  steps: readonly LvStep[];
  notices: LinesPart | undefined;
  /** The chat's guidance, for the parts a notice's text is laid out by. */
  guidance: Guidance;
  /** The last turn's run, as kept before this turn began. */
  last: RunRecord | null;
  /** A continue of a turn: its first run was told what came before it. */
  again: boolean;
  /** The message a swipe or a regenerate writes again; null for any other turn. */
  replaced: string | null;
  /** Whether the chat lets agents read its hidden messages. */
  hiddenReadable: boolean;
  /** Tokens the replies edited after their turns may take in full (`briefing.editedTokens`); null for no bound. */
  editedBudget: number | null;
  /** The turns a delete took, quoted while they fit (`briefing.deletedTokens`, `briefing.deletedWords`), and what a flip stopped, listed while it fits (`briefing.notAppliedTokens`). */
  deleted: { budget: number; words: number };
  notAppliedBudget: number;
  /** What each finished job changed, listed while it fits (`briefing.jobTokens`); the rest counted. */
  jobBudget: number;
  /** Characters of each finished job's report told (`briefing.jobReportChars`); past them, `job_read` reads the rest. */
  jobReport: number;
  /** A text's tokens as the model layer counts them (`tokenCount`). */
  tokens: (text: string) => number;
  /** The chat's out-of-play settings, by which an edit of his he made no choice on is told or not. */
  tell: OffstageSettings;
}

/**
 * What a briefing is built for: the kind its turn's facts give, who speaks, the message the reply is saved to, the message being
 * written now (left out of the lore scan), and the first history message the prompt kept (the story so far tells what is before it).
 */
interface BriefingFor {
  kind: string;
  speaker: string | null;
  message: string | null;
  writing: string | null;
  keep: string | null;
  /** The lead's model's limits, read when first asked (`TurnLane.#leadLimits`). */
  limits: () => Promise<ModelLimits | null>;
  /** What of the prompt the lead's model is not given (`promptOf`); none for a run given no prompt. */
  notGiven: NotGiven[];
  /** What the receipt found of the prompt that is not as the chat application listed it (R-103), and what Lumiverse's own clipping left out; none for a run given no prompt. */
  cut: Pick<Cut, "notices" | "clipped">;
  /**
   * For a turn's own first run: what its prompt carried of each entry that activated, in the tag's order (`TagLore.text`; none for one not
   * found in it), and the turn before it on the path. With it the lore map says how each entry stands against that turn, and the scene's
   * list is made (`#sceneLore`). Null for a run given no prompt.
   */
  held: { texts: readonly (string | undefined)[]; parent: string | null } | null;
}

/** What a Settle now gives back: the turn its run is on and the run's id, or the words it was refused in. */
export type Settling = { turn: string; run: string } | { refused: string };

/** What starting a revision gives back (plan 3.2.2 build 4 §2.1.10): the revision kept and its run's id, or the words it was refused in. */
export type Revising = { revision: string; run: string } | Refused;

/**
 * What lands a revision (`TurnLane.#landRevision`): its run's end, with its reply and where it goes, or with why it released none; his
 * apply; or the finishing of one whose swipe Lumiverse added before RPE stopped.
 */
type Landing = { from: "apply" | "finish" } | { from: "end"; told: string[]; text: string; how: ReviseReply } | { from: "end"; told: string[]; failed: string };

/** Where a Settle now run's reply would go: nowhere, since nothing of it is written into the chat. Its run's record keeps what it wrote. */
const NO_CHAT: ReplyStream = { reasoning: () => undefined, content: () => undefined, progress: () => undefined, toolCalls: () => undefined, finish: () => undefined, error: () => undefined };

/** Waits for `ready`; false, at once, when `signal` aborts first. */
async function unlessAborted(ready: Promise<unknown>, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) return false;
  const aborted = Promise.withResolvers<false>();
  const onAbort = (): void => aborted.resolve(false);
  signal.addEventListener("abort", onAbort, { once: true });
  try {
    return await Promise.race([ready.then(() => true), aborted.promise]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

type Ended = Extract<ChatChange, { kind: "generation-ended" }>;

export class TurnLane implements TurnPlayer, ChatChanges {
  readonly #d: TurnLaneDeps;
  /** Ends heard for a generation whose intake goes on and has no run yet; recorded once its run has given its reply. */
  readonly #early = new Map<string, Ended>();
  /** How many runs of the turn before each turn stopped at the wait's limit as it began (`previous.run.stopped`), by user and turn. */
  readonly #stoppedAt = new Map<string, number>();
  /** The drawn layer's versions each turn's world state left given to its session (`drawnGiven` and what it printed), by user and turn; lost on restart, when a layer is printed once more. */
  readonly #drawnAfter = new Map<string, Record<string, string>>();
  /** The generations whose intake goes on and has no run yet. */
  readonly #taking = new Set<string>();
  // Only the refresh that is opening this very session may account for its
  // own queued intake and host generation. Drain and every other caller
  // continue to see the full counts, including a successor on the same chat.
  readonly #opening = new AsyncLocalStorage<() => boolean>();

  get activity(): number {
    const count = Number(this.generating) + this.pending;
    return this.#opening.getStore()?.() ? count - 2 : count;
  }

  /** By chat: the intakes going on, the newest last; each waits for the one before it to hold its run, or to end. */
  readonly #intakes = new Map<string, Promise<void>>();
  /** Changes being recorded, so the next intake can wait for them. */
  readonly #recording = new Set<Promise<unknown>>();
  /** By chat: the turns whose deleted message was heard of, cancelled and told to RPH then, until the chat's next comparison. */
  readonly #deletedTold = new Map<string, Set<string>>();
  /** By user and chat: the generations Lumiverse told as begun and not yet as ended (`#generatingIn`). */
  readonly #generating = new Map<string, Set<string>>();
  /** Non-final reply parts released on each active `(user, turn)` (`TurnEvents.partReleased`), for `reply.wholeHoldSeconds` / `reply_held`. */
  readonly #partCounts = new Map<string, number>();
  /** Finished remainder of a non-streaming reply whose HTTP generation ended at `reply.wholeHoldSeconds` with `reply_held`; delivered on Go on. */
  readonly #heldWholeRest = new Map<string, { rest: string; full: string; chat: string; session: string; message: string | null }>();
  /**
   * By user and chat: the newest generation whose intake goes on and has not kept its request yet, with the lore Lumiverse said
   * activated for it, heard after the request was taken in; the intake keeps it with the request's own.
   */
  readonly #lateLore = new Map<string, { generation: string; lore: TagLore[] }>();
  /** By user and chat: a press to go on with a turn of the chat, waiting for the request Lumiverse sends for it (`goOn`). */
  readonly #asks = new Map<string, GoOnAsk>();
  /** RPE is going down (`stopping`): a run that ends stopped from now on was stopped by RPE's own stop, and says so. */
  readonly #stop = new AbortController();
  get #stopping(): boolean {
    return this.#stop.signal.aborted;
  }
  readonly #preparing = new Set<Promise<void>>();

  constructor(deps: TurnLaneDeps) {
    this.#d = deps;
  }

  /**
   * RPE is going down, before RPH stops its runs: each run it stops says, in the turn-errors part's words (`stopped_mid_run`), that RPE
   * stopped while it went on, and no run's end starts a hide or a tidy after it. `wound()` then waits for every run's own wrap-up (its
   * record, its turn's, its folder's prune), so it lands before RPE's writes and database close.
   */
  stopping(): void {
    this.#stop.abort();
  }

  /** RPH refuses session changes and turnLeft as soon as close starts. Finish admitted preparation
   * first, but never wait here for an answer that needs RPH's close to stop it. */
  async prepared(): Promise<void> {
    await Promise.all([...this.#preparing]);
  }

  #prepare(): () => void {
    const done = Promise.withResolvers<void>();
    this.#preparing.add(done.promise);
    return () => {
      this.#preparing.delete(done.promise);
      done.resolve();
    };
  }

  /**
   * Once every run going on is over and its wrap-up landed, and every change heard is recorded. A request taken in as RPE stops holds
   * its run after the runs going on were counted: each intake under way is waited for until it has held its run or ended, and the runs
   * are counted again, until none is left whose wrap-up would land after RPE's writes and database close.
   */
  async wound(): Promise<void> {
    for (;;) {
      await Promise.allSettled([...this.#intakes.values()]);
      await this.#d.runs.settled();
      await this.settled();
      await Promise.allSettled([...this.#callbacks]);
      if (this.pending === 0 && this.#d.runs.going === 0) return;
    }
  }

  /** Host generations can remain active after our own run has ended. */
  get generating(): boolean {
    for (const generations of this.#generating.values()) if (generations.size) return true;
    return false;
  }

  /** Pending changes and final callbacks, including those whose runs already ended. */
  get pending(): number {
    return this.#intakes.size + this.#recording.size + this.#callbacks.size;
  }

  readonly #callbacks = new Set<Promise<unknown>>();

  #track(work: Promise<unknown>): void {
    this.#callbacks.add(work);
    const end = (): void => { this.#callbacks.delete(work); };
    void work.then(end, end);
  }

  /**
   * What the lane does once at a start, before any chat is played. Every run kept as going on is one RPE stopped during (plan §10.10
   * "RPE restarted mid-turn", R-87), whatever became of its generation: each is closed, failed in the words of the turn-errors part
   * (`stopped_mid_run`), so its record and the pages say it ended and how, and its turn is marked interrupted with what the run had
   * staged dropped (`#interrupt`). One whose generation's end was recorded keeps its turn as it was tied; one whose end was not is
   * tied to the part Lumiverse saved, as cut short, or dropped, at its chat's next intake (`#catchUp`). A run whose work RPH keeps to go
   * on with (`resumable`) keeps what it staged: its turn is gone on with or let go as any stopped turn is, at its generation's end.
   */
  async preload(): Promise<void> {
    const left = this.#d.runs.leftGoing();
    const leftTurns = new Set<string>();
    if (left.length > 0) {
      const ended = await Promise.all(left.map(async (r): Promise<RunRecord> => ({ ...r, status: "failed", ended: r.ended ?? this.#d.clock.now(), error: { code: "failed", detail: await turnErrorWords(this.#d.files, r, "stopped_mid_run") } })));
      const halts = new Map<string, ResumableTurn>();
      for (const r of ended) {
        leftTurns.add(`${r.user}\0${r.turn}`);
        const halt = await this.#resumableOf(r);
        if (halt !== undefined) halts.set(r.id, halt);
      }
      await this.#d.writes.run((db) => {
        for (const r of ended) {
          const halt = halts.get(r.id);
          this.#interrupt(db, r, halt !== undefined);
          if (halt !== undefined && HALTABLE[r.kind] === true && r.held === null && this.#d.halted.of(r.user, r.turn) === null) {
            this.#d.halted.put(db, { user: r.user, turn: r.turn, chat: r.chat, run: r.id, session: r.session, message: r.target, cause: halt.cause, at: halt.at });
          }
        }
      }, "ending the runs RPE stopped during");
    }
    await recordDurableInterrupted({
      db: this.#d.store.db,
      writes: this.#d.writes,
      store: this.#d.store,
      runs: this.#d.runs,
      marks: this.#d.marks,
      halted: this.#d.halted,
      resumes: this.#d.resumes,
      harness: this.#d.harness(),
      owner: this.#d.owner(),
      skipTurns: leftTurns,
      haltable: HALTABLE,
      now: this.#d.clock.now(),
    });
    // A revision whose run RPE stopped during ends failed, its cause in the turn-errors part's words; its attempt stays open with its copies,
    // what its run had recorded taken back as any stopped run's is (`#interrupt`), and the row can be tried again or discarded. A swipe it
    // holds, and a try of one, stay on it: once RPE listens, one whose swipe was added is finished (`finishRevisions`).
    const revising = runningRevisions(this.#d.store.db);
    if (revising.length > 0) {
      const now = this.#d.clock.now();
      const causes = await Promise.all(revising.map((r) => turnErrorWords(this.#d.files, { user: r.user, chat: r.chat }, "stopped_mid_run")));
      await this.#d.writes.run((db) => revising.forEach((r, i) => endRevision(db, r.user, r.id, { status: "failed", report: { notApplied: [], rebased: null, told: [], swipe: null, ...r.report, error: causes[i] ?? null } }, now)), "ending the revisions RPE stopped during");
    }
  }

  /**
   * A run RPE stopped during, inside a write: kept as ended; its turn (a continue's, its held turn) marked interrupted; and what the
   * run had staged there taken back in every lane, its jobs' rows left (R-87): a continue's held turn whole, any other run's from its
   * marks (a first run's, the whole turn's own).
   */
  #interrupt(db: Database, r: RunRecord, keep = false): void {
    this.#d.runs.put(db, r);
    const turn = r.held ?? r.turn;
    this.#d.marks.set(db, r.user, [turn], "interrupted", this.#d.clock.now());
    const store = this.#d.store.user(r.user);
    const row = store.turn(turn);
    if (row === null || row.status === "dropped" || row.joined !== null || keep) return;
    const own = r.held !== null;
    store.takeBack(turn, own ? -1 : (r.mark ?? -1));
  }

  async play(tagged: TaggedTurn, out: ReplyStream, signal: AbortSignal): Promise<void> {
    const received = this.#d.clock.now();
    // Intake's own steps and its waits for the turn before, each a stretch of the run's time, one after another from `received`
    // (plan §4.7: intake is timed "not counting any wait for the previous turn's work, which is reported on its own"): kept on the
    // run and logged; measured, never acted on.
    const took: IntakeStep[] = [];
    const waits: Stretch[] = [];
    let mark = received;
    const lap = (step: string): void => {
      const now = this.#d.clock.now();
      took.push({ step, from: mark, to: now });
      mark = now;
    };
    /** `work`, awaited; while the turn before has work going on (`going`), a wait of its own, never part of a step. */
    const waited = async <T>(work: Promise<T>, going: boolean): Promise<T> => {
      try {
        return await work;
      } finally {
        if (going) {
          const now = this.#d.clock.now();
          waits.push({ from: mark, to: now });
          mark = now;
        }
      }
    };
    const { tag } = tagged;
    const { user, chat } = tag;
    const reads = this.#d.reads();
    if (reads === null) throw new Error(await turnErrorWords(this.#d.files, tag, "no_lumiverse"));
    const store = this.#d.store.user(user);
    // RPE is stopping: nothing of the request is taken, let go or written. A press waiting to go on with a stopped turn stays waiting, and
    // every stopped turn of the chat stays to be gone on with.
    if (this.#stopping) throw await this.#refusedAsStopping(tag);
    // One intake at a time for a chat (plan §10.1): from here until its run is held, which the next one then waits for as the turn
    // before. A request Lumiverse stops listening to before its turn begins ends there, having begun nothing.
    const intake = this.#queue(user, chat);
    this.#taking.add(tag.generation);
    const chatKey = `${user}\u0000${chat}`;
    this.#lateLore.set(chatKey, { generation: tag.generation, lore: [] });
    const admitted = (): void => {
      intake.done();
      this.#taking.delete(tag.generation);
      if (this.#lateLore.get(chatKey)?.generation === tag.generation) this.#lateLore.delete(chatKey);
    };
    let held = false;
    let prepared: (() => void) | undefined;
    const stop = this.#stop.signal;
    const preparing = AbortSignal.any([signal, stop]);
    let interruptedWords: Promise<string> | undefined;
    const interrupted = (): Promise<string> => (interruptedWords ??= turnErrorWords(this.#d.files, tag, "rpe_interrupted_intake"));
    let firstLead: import("./authority").FirstLead | undefined;
    let attempt: string | undefined;
    let dropped: Promise<void> | undefined;
    // A fresh attempt has no run to recover until the hold lands. Settle it on stop even if
    // the session call in flight has yet to return. A resume always belongs to the earlier turn.
    const abandon = (): void => {
      const id = attempt;
      if (id === undefined || held || dropped !== undefined) return;
      dropped = this.#d.writes.run(() => {
        if (store.turn(id)?.status === "open") store.dropTurn(id);
      }, "dropping a turn interrupted before its run");
      this.#track(dropped.catch((error: unknown) => this.#d.log.error("An interrupted turn could not be dropped.", { turn: id, error: words(error) })));
    };
    try {
      // What the turn is doing is said from its first moment, in the words of the progress part as it stands before the chat's own
      // levels are read: that this request waits for another of the chat's, and then that the chat is being read for the briefing,
      // which the harness's first line follows. The part is read beside the intake's own steps, so that it holds none of them up, and
      // a part that cannot be read says nothing rather than stop the turn.
      const firstLines = loadGuidance(this.#d.files, { user, chat, session: NO_SESSION })
        .part(PARTS.progress)
        .then(lines, () => undefined);
      if (intake.waiting) {
        const line = (await firstLines)?.line("waiting_previous");
        if (line !== undefined) out.progress(line);
      }
      lap("queue");
      const ready = await waited(unlessAborted(intake.turn, preparing), intake.waiting);
      // A press to go on with a stopped turn of the chat waits for the request Lumiverse sends for it, known by the generation's id: this
      // request goes on with that turn, or it is a turn as ever, which lets the chat's stopped turns go (`#letGoChat`).
      if (this.#stopping) throw await this.#refusedAsStopping(tag);
      if (!ready) return;
      const { press, resuming } = await this.#askFor(user, chat, tag.generation, preparing);
      if (this.#stopping) throw await this.#refusedAsStopping(tag);
      if (signal.aborted) return;
      // If Go on is bringing the finished remainder of a non-streaming reply that ended at `reply.wholeHoldSeconds` with `reply_held`,
      // send the remaining reply cleanly without running the turn again (`4.59 (b)`).
      if (resuming !== null) {
        const heldKey = `${user}\0${resuming.turn}`;
        const ready = this.#heldWholeRest.get(heldKey);
        if (ready !== undefined) {
          if (this.#asks.get(chatKey) === resuming) this.#asks.delete(chatKey);
          this.#heldWholeRest.delete(heldKey);
          await this.#unhalt(user, chat, resuming.turn);
          const text = resuming.options.shown === "keep" ? ready.rest : ready.full;
          if (text !== "") out.content(text);
          out.finish({ reason: "stop" });
          return;
        }
      }
      const introduced = firstLines.then((part) => {
        const reading = part?.line("intake");
        if (reading !== undefined) out.progress(reading);
      });

      if (this.#d.playOwner) {
        if (resuming || tag.kind !== "new") throw new Error("forbidden");
        preparing.throwIfAborted();
        firstLead = this.#d.playOwner.begin(tagged, preparing);
      }
      // The chat taken on, and its folders.
      await this.#d.place(user, chat);
      lap("chat");
      // What Lumiverse saved for generations whose end was not recorded (`#catchUp`), once every change heard so far is recorded: the
      // turn before's end among them, so waiting for those is a wait for the turn before's work, kept apart from the steps.
      await waited(this.settled(), this.#recording.size > 0);
      if (this.#stopping) throw await this.#refusedAsStopping(tag);
      await this.#catchUp(reads, user, chat);
      lap("catch-up");

      // The chat's path compared with the turn tree, what it found kept with the chat, and the turns that left it told (`#compare`). A
      // new reply's message is the turn at hand; a swipe or a regenerate writes a new swipe of the message its attempts were tied to.
      const heardUpTo = this.#d.store.user(user).heardCount(chat);
      const steps = await reads.path(chat);
      if (steps === null) throw new Error(await turnErrorWords(this.#d.files, tag, "no_chat", { chat }));
      lap("path");
      const replaced = tag.kind === "swipe" || tag.kind === "regenerate" ? tag.target.message : null;
      // A stop that began while the chat was read: the request ends refused before the press is taken or a stopped turn let go.
      if (this.#stopping) throw await this.#refusedAsStopping(tag);
      prepared = this.#prepare();
      if (press !== undefined && this.#asks.get(chatKey) === press) this.#asks.delete(chatKey);
      firstLead ??= resuming === null && tag.kind === "new" ? this.#d.firstLead?.(user, chat, tag.generation) : undefined;
      if (firstLead) firstLead.check();
      else if (resuming === null) await this.#letGoChat(user, chat);
      stop.throwIfAborted();
      await this.#compare(user, chat, steps, tag.kind === "new" ? tag.target.message : null, replaced, heardUpTo, resuming?.turn ?? null);
      stop.throwIfAborted();
      lap("compare");

      // The chat's settings and texts, read before the turn is made: they are its levels' files, whatever session the turn plays in.
      const base: Scope = { user, chat, session: NO_SESSION };
      const guidance = loadGuidance(this.#d.files, base);
      const [settings, progress, notices, errors] = await Promise.all([turnSettings(this.#d.files, base, this.#d.log), guidance.part(PARTS.progress), guidance.part(PARTS.notices), guidance.part(PARTS.errors)]);
      lap("settings");
      stop.throwIfAborted();

      // First-message whole-file definition gate (`4.01-crossing.md` §2.6): ask before running when any enabled
      // turn-runnable definition in force is still a whole file from an earlier build (or keeps `system-prompt.md`).
      let wholeFiles: WholeFileInForce[] = [];
      if (resuming === null && this.#d.wholeFiles !== undefined) {
        const [defs, moved] = await Promise.all([
          this.#d.harness().definitions.list(base),
          this.#d.files.moved?.(base) ?? Promise.resolve({}),
        ]);
        stop.throwIfAborted();
        const moves = movesOf(moved);
        const gate = await this.#d.wholeFiles.check(user, chat, defs, preparing, {
          lead: settings.lead,
          reader: settings.reader,
          resolve: (name) => moves.definition(name),
          onWait: () => {
            void introduced.finally(() => out.progress("Waiting for your choice on agent files from an earlier build."));
          },
        });
        stop.throwIfAborted();
        if (gate.action === "aborted" || gate.action === "open_files" || signal.aborted) return;
        wholeFiles = gate.items;
      }

      // The previous turn's run: waited for up to its limit, then stopped where it stands; Lumiverse stopping this request first ends the
      // wait, and the request, there, the previous run going on. The last turn's run as kept, before this one's joins it.
      if (firstLead?.prepare) await firstLead.prepare(base);
      firstLead?.check();
      const stopped = firstLead ? [] : await waited(this.#previous(user, chat, settings, lines(progress), out, preparing, resuming?.turn ?? null), this.#d.runs.ofChat(user, chat).length > 0);
      stop.throwIfAborted();
      if (stopped === null || signal.aborted) return;
      lap("previous");
      // The next-message gate (4.58 (d)): if active owed work from an earlier reply is still running, ask, wait, or stop it at next request (`turn.onNextMessage`).
      // Any wait at this gate is a wait for the previous turn's work, kept apart from intake's own steps (`plan §4.7`).
      const nextGate =
        firstLead || resuming !== null || this.#d.nextMessage === undefined
          ? ({ choice: "none" } as const)
          : await this.#d.nextMessage.gate(user, chat, { mode: settings.onNextMessage, lead: settings.lead }, lines(notices), out, preparing);
      stop.throwIfAborted();
      if (nextGate === null || signal.aborted) return;
      if (nextGate.choice !== "none") {
        const now = this.#d.clock.now();
        waits.push({ from: mark, to: now });
        mark = now;
      }
      const last = this.#d.runs.ofChatKept(user, chat, 1)[0] ?? null;

      // The turn: a new attempt, begun at the point the generation starts from (`generationStart`): the point the extension's question
      // is answered at, on the path just read, with the same answer. A continue too plays on a turn of its own, held open until
      // Lumiverse's end names the message it was saved to, which decides its turn (plan §10.10 "Continue", R-192 (e)): what it changes is
      // held there, and no other turn is written to before then. The message its tag names is a first word only: the held turn is begun
      // after that message's turn and plays in that turn's session (`#goingOn`); where the tag could not tell, after the path's last
      // turn. A reply a branch shares with the chat it was made from is that chat's turn (plan §6.3, §10.10 "Branch"): a continue of it
      // plays on in a turn of the branch's own, begun after it at that point, and the chat it came from keeps it as it was.
      // A request that goes on with a stopped turn plays on that turn, in its session: no turn is begun for it.
      const start = resuming === null ? generationStart(store, chat, seenOf(steps), { kind: tag.kind, target: tag.target }) : null;
      const goesOn = start?.goesOn ?? null;
      const target = tag.kind === "impersonate" ? null : tag.target.message;
      const tied = goesOn === null ? null : this.#tiedTo(user, chat, goesOn);
      // The turn the tag's message is tied to, of this chat: a continue's held turn is told as a continue of it, and plays in its session.
      const named = tied !== null && tied.turn.chat === chat ? tied.turn : null;
      const begun = start === null ? await this.#resumedTurn(user, chat, resuming?.turn, lines(errors)) : await this.#d.writes.run(() => {
        stop.throwIfAborted();
        firstLead?.check();
        return store.beginTurn({ chat, kind: tag.kind, generation: tag.generation, on: start.node });
      }, "beginning a turn");
      if (start !== null) {
        attempt = begun.id;
        stop.addEventListener("abort", abandon, { once: true });
      }
      stop.throwIfAborted();
      if (wholeFiles.length > 0) {
        await recordTurnWholeFiles(this.#d.writes, user, begun.id, wholeFiles);
        stop.throwIfAborted();
      }
      if (stopped.length > 0) this.#stoppedAt.set(`${user}\n${begun.id}`, stopped.length);
      if (resuming === null) {
        // The knowledge switch and threshold in force are recorded at the turn's start where the state there differs, so every reader
        // judges a secret by what held at its point of the path.
        const startWorld = (await this.#d.store.afar(() => store.stateFor(begun.id, null))).state.world;
        stop.throwIfAborted();
        const knowledge = knowledgeChange(startWorld, await this.#d.secretSettings({ user, chat, world: this.#d.store.env.worlds(startWorld.revision) ?? null }));
        stop.throwIfAborted();
        if (knowledge.length > 0) {
          await this.#d.writes.run(() => store.record(store.writeTarget({ chat, turn: begun.id }), knowledge), "recording the knowledge settings");
          stop.throwIfAborted();
        }
      }
      // The session the turn plays in (plan §11): the one in force at it (`#sessionAt`), or one opened now for the scene the story record
      // holds open there (or for none), starting from the summary of the scene before it. A swipe or a regenerate may play on in the
      // session an earlier attempt at its message played in, any turn in the turn it follows; a continue plays in the session of the turn
      // its tag names (`#goingOn`). A branch's first turn begins its session as the one it follows stood there (`#forkFrom`): a continue of
      // a reply the branch shares, as that reply's turn left it. A turn gone on with plays on in the session its stopped run played in.
      const earlierAttempts = replaced === null ? [] : store.swipes(chat, replaced).flatMap((t) => (t.id === begun.id ? [] : [t.id]));
      let session: { id: string };
      if (resuming !== null) session = { id: resuming.session };
      else {
        const inForce = named !== null ? this.#goingOn(user, chat, named.id) : this.#sessionAt(user, chat, begun.id, [begun.id, begun.parent, ...earlierAttempts]);
        const create = () => {
          stop.throwIfAborted();
          return store.openSession({ chat, scene: inForce.scene, turn: begun.id });
        };
        const opening = firstLead?.open;
        if (opening && inForce.session) throw new Error("conflict");
        const reserve = async <T>(publish: () => Promise<T>) => {
          let reserving = true;
          const own = () => {
            const here = this.#generating.get(chatKey);
            if (!reserving || !intake.current() || preparing.aborted || !this.#taking.has(tag.generation)
              || !here?.has(tag.generation) || here.size !== 1) return false;
            for (const group of this.#generating.values()) if (group !== here && group.size) return false;
            return true;
          };
          try { return await this.#opening.run(own, publish); }
          finally { reserving = false; }
        };
        const opened = inForce.session ?? (opening
          ? await opening(begun.id, inForce.scene, create, reserve)
          : await this.#d.writes.run(create, "opening a session"));
        session = opened;
        const at = { user, chat, session: opened.id, turn: begun.id };
        // A session already open is told the summary it opens with as the story record now holds it (the same again writes nothing).
        if (inForce.session === null) await this.#begin(at, begun, inForce);
        else await this.#d.harness().sessions.opensWith(at, inForce.summary ?? "");
        stop.throwIfAborted();
      }
      const scope = { user, chat, session: session.id, turn: begun.id };
      // The chat's notes as they stand at the turn's start (plan §5.4): the writes of each turn before it on its path, and a continue's
      // own; a branch starts with its branch point's. Notes that cannot be put there are logged, and the turn goes on with them as they are.
      const cutAt = replaced === null ? -1 : store.path(chat).findIndex((e) => e.message === replaced);
      const earlier = store.line(chat).flatMap((l) => ((cutAt >= 0 && l.at >= cutAt) || l.turn === begun.id ? [] : [l.turn]));
      await this.#d.notes.follow(user, chat, { turns: [...earlier, begun.id], branchOf: store.chat(chat)?.sourceChat ?? null }).catch((error: unknown) =>
        this.#d.log.error("The chat's notes could not be put as they stand at this turn's start.", { turn: begun.id, error: words(error) }),
      );

      stop.throwIfAborted();
      // The prompt as the lead's model takes it (plan §4.2 "A prompt with pictures"): a picture, in any message, goes to it only where its
      // model is known to take pictures. Its limits are read once, and only where something needs them.
      let leadLimits: Promise<ModelLimits | null> | undefined;
      const limits = (): Promise<ModelLimits | null> => (leadLimits ??= this.#leadLimits(scope, settings.lead));
      // A continue that goes on with a stopped turn carries, last, the reply that went out of it: the harness holds that as what was shown.
      const promptIn = resuming?.as === "continue" && tagged.prompt.at(-1)?.role === "assistant" ? tagged.prompt.slice(0, -1) : tagged.prompt;
      const pictured = promptIn.some((m) => typeof m.content !== "string" && m.content.some((part) => isRecord(part) && part.type === "image_url"));
      const { messages, left } = promptOf(promptIn, pictured && (await limits())?.pictures?.takes === true);
      stop.throwIfAborted();
      const prefill = resuming?.as === "continue" ? undefined : prefillOf(tagged, messages);
      // What Lumiverse puts in front of the reply when it saves it: for a continue, the text the swipe of the message its tag names held
      // (none where the tag named none: what it was is read at the end, from the turn the end names), else the prefill; for a continue that
      // goes on with a stopped turn, what its message held when it was asked.
      const goneOn = goesOn === null ? undefined : (await reads.messagesById(chat, [goesOn]))[0];
      const front = resuming?.as === "continue" ? resuming.base : tag.kind === "continue" ? ((tag.target.swipe === null ? undefined : goneOn?.saves[tag.target.swipe]?.text) ?? goneOn?.text ?? "") : (prefill ?? "");

      const over = Promise.withResolvers<void>();
      const run: Run = {
        id: crypto.randomUUID(),
        traceRun: null,
        lead: settings.lead,
        user,
        turn: begun.id,
        chat,
        session: session.id,
        generation: tag.generation,
        target,
        swipe: target === null && tag.kind !== "continue" ? null : tag.target.swipe,
        kind: resuming !== null ? "resume" : tag.kind,
        status: "running",
        received,
        started: null,
        firstWord: null,
        released: null,
        finished: null,
        ended: null,
        intent: null,
        thinking: [],
        withoutIntent: false,
        intake: null,
        wait: null,
        folder: null,
        usage: null,
        lookups: { searches: 0, reads: 0 },
        reply: "",
        progress: [],
        error: null,
        stoppedBy: null,
        lastText: false,
        notGiven: [],
        base: front,
        saved: null,
        settled: null,
        held: tag.kind === "continue" && resuming === null ? begun.id : null,
        mark: null,
        intentRecord: null,
        lvConnection: tag.connection,
        stop: new AbortController(),
        over: over.promise,
        firstCall: null,
        leadCall: { failed: null, open: null },
      };
      // The run is held in the one write that keeps it: a panel's tap, refused while a run of the chat is held, lands before it or not at all.
      await this.#d.writes
        .run((db) => {
          stop.throwIfAborted();
          // The lore Lumiverse said activated for the generation: heard before the request, and since; heard from now on, it joins the kept record.
          const late = this.#lateLore.get(chatKey);
          if (late?.generation === tag.generation) this.#lateLore.delete(chatKey);
          // A turn gone on with keeps the request its turn began with.
          if (resuming === null) {
            this.#d.prompts.keep(db, { user, turn: begun.id, chat, layout: tagged.layout, prompt: tagged.prompt.map(({ role, content }) => ({ role, content })), lore: [...tagged.lore, ...(late?.generation === tag.generation ? late.lore : [])], cut: tagged.cut, summarized: summarizedOf(tag, steps), speaker: tag.speaker.id, persona: tag.persona, at: received });
            const lastUserIdx = lastHistoryMessageIndex(messages, tagged.layout, "user");
            const lastUser = lastUserIdx >= 0 ? messages[lastUserIdx] : undefined;
            this.#d.ledger?.beginTurn(db, {
              user,
              turn: begun.id,
              chat,
              session: session.id,
              message: {
                text: lastUser === undefined ? null : textOf(lastUser),
                id: null,
                kind: run.kind,
                whole: tagged.whole === true,
                speaker: tag.speaker.name ?? tag.speaker.id,
                target,
                swipe: run.swipe,
                workflow: null,
                feedback: tagged.feedback?.found === "separated" ? tagged.feedback.text : null,
                received,
              },
              understudy: settings.understudy,
            });
          }
          this.#d.runs.put(db, run);
          this.#d.runs.hold(run);
          held = true;
        }, "keeping the turn's request")
        .catch((error: unknown) => {
          over.resolve();
          throw error;
        });
      admitted();
      stop.removeEventListener("abort", abandon);
      lap("begin");
      // The chat's PROMPT-MAP.md follows the preset this turn's prompt came from and its map, written only where its text changed.
      void this.#d.prompts.mapFile(user, chat);

      let request: TurnRequest;
      let ask: FolderAsk;
      try {
        stop.throwIfAborted();
        // Who leads is the config's line alone (`turn.lead`): where no level names one, no agent is chosen here, and the turn ends with the
        // turn-errors line that says so.
        if (settings.lead === null) throw new Error(await turnErrorWords(this.#d.files, { user, chat }, "no_lead"));
        const leadKind = await this.#leadKind(scope, settings.lead);
        stop.throwIfAborted();
        // The briefing's blocks (skipped for a standing folder lead that uses `turn:start`), and what has happened since the last turn.
        const found = { steps, notices: lines(notices), guidance, last, again: named !== null || resuming !== null, replaced, hiddenReadable: settings.hiddenReadable, editedBudget: settings.editedBudget, deleted: { budget: settings.deletedBudget, words: settings.deletedWords }, notAppliedBudget: settings.notAppliedBudget, jobBudget: settings.jobBudget, jobReport: settings.jobReport, tokens: tokenCount(settings.charsPerToken), tell: settings.taps.tell };
        const writes = tag.target.message !== null && (tag.kind === "new" || tag.kind === "swipe" || tag.kind === "regenerate");
        // A turn gone on with is its own kind still, whatever Lumiverse asked its reply as; a revision's attempt is a swipe of its reply.
        const kind: TurnKind = resuming === null ? tag.kind : begun.kind === REVISE_TURN ? "swipe" : (begun.kind as TurnKind);
        const at: BriefingFor = { kind, speaker: tag.speaker.name, message: target, writing: writes ? tag.target.message : null, keep: tagged.cut.keep?.id ?? null, limits, notGiven: left, cut: tagged.cut, held: { texts: tagged.lore.map((l) => l.text), parent: begun.parent } };
        // A continue whose tag names a turn's message is told what is new since that turn's runs were told, as a continue of it. The
        // situations the turn names are read beside them, at the turn (`situations.ts`).
        const [{ blocks: briefing, loreMap, loreMapText, loreMapRaw, activated, scene, storyTime, storyTimeText, notGiven }, { items: sinceBase, endedWork, told, answeredText }, situated] = await Promise.all([
          this.#briefing(reads, guidance, scope, at, steps, settings, leadKind),
          this.#since(reads, user, named ?? begun, found),
          this.#situated(reads, scope),
        ]);
        stop.throwIfAborted();
        const since: SinceItem[] =
          nextGate.choice !== "none" && nextGate.notice !== undefined && nextGate.notice.trim() !== ""
            ? [...sinceBase, { kind: "request", text: nextGate.notice.trim() }]
            : sinceBase;
        run.notGiven = notGiven;
        // What he asked for beside his words (`requests.ts`): a turn that answers a new message is told what waits; a swipe or a regenerate,
        // what the earlier attempts at its message were told and the swipe's mode that waits; a continue is told nothing again. Each is one
        // line of `asked`, in the notices part's words: a panel's tap, a depth asked for the message, a swipe's mode with what he typed.
        // Ignore and clear stale unconsumed `depth` rows (`turn = NULL`) left behind by an earlier aborted turn before `last.received`.
        const rawAsking = tag.kind === "continue" || resuming !== null ? [] : this.#d.requests.forTurn(user, chat, replaced === null ? null : earlierAttempts);
        const staleDepthIds = new Set<string>();
        const isStaleDepth = (r: { kind: string; turn: string | null; played: boolean; at: number }): boolean =>
          r.kind === "depth" && r.turn === null && !r.played && last !== null && r.at < last.received;
        const asking = rawAsking.filter((r) => {
          if (isStaleDepth(r)) {
            staleDepthIds.add(r.id);
            return false;
          }
          return true;
        });
        if (replaced !== null) {
          for (const w of this.#d.requests.waiting(user, chat)) {
            if (isStaleDepth(w)) staleDepthIds.add(w.id);
          }
        }
        const said = (line: string | undefined): string[] => (line === undefined || line.trim() === "" ? [] : [line]);
        // Whether a panel's press is among the lines: the situation `request`.
        let pressed = false;
        const pressParts: string[] = [];
        const swipeWords: string[] = [];
        const startAsked: string[] = [];
        const asked = asking.flatMap((r) => {
          if (r.kind !== "panel") {
            const { choice, words: typed } = r.asked as ComposerAsk;
            // A depth he asked for is a workflow's name: the line gives it as both, so a notices part that names it either way reads it.
            const line = said(lines(notices)?.line(r.kind === "depth" ? "depth_asked" : "swipe_asked", { ...(r.kind === "depth" ? { depth: choice, workflow: choice } : { mode: choice }), ...(typed !== null && typed.trim() !== "" ? { words: typed } : {}) }));
            if (r.kind === "swipe") {
              if (typed !== null && typed.trim() !== "") swipeWords.push(typed.trim());
              if (choice.trim() !== "") startAsked.push(...said(lines(notices)?.line("swipe_asked", { mode: choice })));
            } else if (typed !== null && typed.trim() !== "") {
              startAsked.push(typed.trim());
            }
            return line;
          }
          // A tap played now went into the chat as his message: the line marks it so (`sent`), with the values the message may not carry.
          const tap = r.asked as PanelAsk;
          const values = Object.entries(tap.values).map(([key, value]) => `${key}: ${typeof value === "string" ? value : JSON.stringify(value)}`);
          // A skip of time is told as the operation that carries it out and its values as that operation reads them, in place of the press's own action and values.
          const pass = timelapseOperation(tap.action, tap.values);
          const how = pass !== null ? { pass: JSON.stringify(pass) } : { ...(tap.action !== null ? { action: tap.action } : {}), ...(values.length > 0 ? { values: values.join(", ") } : {}) };
          const line = said(lines(notices)?.line("panel_request", { what: tap.what, from: tap.from, ...(tap.on !== null ? { on: tap.on } : {}), ...how, ...(r.played ? { sent: true } : {}) }));
          if (r.played) pressParts.push(tap.on !== null ? `${tap.what} on ${tap.on}` : tap.what);
          else startAsked.push(...line);
          pressed ||= line.length > 0;
          return line;
        });
        const situations = situationsOf(situated, { pressed, prefill });
        // The feedback he typed in Lumiverse's regenerate dialog, where the door told it apart for certain (R-198): a line of `asked` too,
        // before the Author's first call. Not told apart, it stands where Lumiverse put it in the prompt, and no line comes from it.
        const typed = tagged.feedback;
        if (typed?.found === "separated") {
          asked.push(...said(lines(notices)?.line("feedback_typed", { text: typed.text, position: typed.position })));
          if (typed.text.trim() !== "") swipeWords.push(typed.text.trim());
        }
        lap("briefing");
        const sampling = samplingOf(tagged.parameters);
        const maxTokens = maxTokensOf(tagged.parameters);
        // The first history message the prompt holds: past what the model's own window trimmed and, where agents may read hidden messages, past the hidden ones after it, and always past those RPE hid (`firstHeld`).
        const trimmedTo = keptFirst(tagged.cut, steps);
        const keptAt = trimmedTo === null ? 0 : steps.findIndex((s) => s.id === trimmedTo.id);
        const heldAt = keptAt < 0 ? keptAt : firstHeld(withRpeMarks(steps, this.#d.hide.rpeHidden(user, chat)), keptAt, settings.hiddenReadable);
        const firstKept = heldAt === keptAt ? trimmedTo : (steps[heldAt] ?? null);
        const leftOut = leftOutOf(firstKept, steps.map((s) => s.id), firstKept === null ? new Set() : storyCoverage({ store: this.#d.store, user, chat, turn: begun.id }).covered);
        request = {
          scope,
          // RPE keeps a tree, so a turn always says what it follows: null, for a chat's first turn and a swipe of it, is no earlier turn.
          parent: begun.parent,
          kind,
          ...(tag.speaker.name !== null ? { speaker: tag.speaker.name } : {}),
          lead: settings.lead,
          prompt: messages,
          // Each stretch before the first message the prompt holds, and whether the story record covers each, read at this turn along its
          // own line.
          leftOut,
          briefing,
          // `sessions.carry` and `lore.choiceStands` are read only for a whole-file definition kept from an earlier build (`4.57 (e)`).
          carry: leadKind.wholeFile ? settings.carry : "nothing",
          since,
          ...(asked.length > 0 ? { asked } : {}),
          ...(situations.length > 0 ? { situations } : {}),
          // The entries the lead itself let go last turn, whose text stands, start this turn as their lines where the user lets its choice stand (`lore.choiceStands`).
          ...(leadKind.wholeFile && settings.choiceStands && scene !== null && standingLetGo(scene).length > 0 ? { letGo: standingLetGo(scene) } : {}),
          ...(prefill !== undefined ? { prefill } : {}),
          ...(sampling !== undefined ? { presetSampling: sampling } : {}),
          ...(maxTokens !== undefined ? { replyMaxTokens: maxTokens } : {}),
        };
        // Kept before the run: what the turn was told, so no later turn is told it again (for a continue of a named turn, what that turn
        // was told), and the requests it was told, kept with it; and on the turn's row, the story time its briefing gave (plan Appendix B
        // `turn`), as the migration keeps a carried turn's. A continue's held turn is a row of its own: joined to the turn it extended,
        // that turn keeps its own.
        const timed = storyTime !== null;
        // The feedback is kept with this attempt, so the attempts after it carry it with the one it replaced.
        const kept = typed !== undefined && typed.found !== "none";
        const depthAsked = asking.findLast((r) => r.kind === "depth");
        const workflowAsked = depthAsked === undefined ? null : (depthAsked.asked as ComposerAsk).choice;
        if (workflowAsked !== null) firstLead?.workflow(workflowAsked);
        firstLead?.capture?.(run, request);
        if (this.#d.starts !== undefined && (leadKind.standing || !leadKind.wholeFile)) {
          const carried = await this.#carriedForFirstStanding(scope, settings.lead);
          this.#d.starts.set(user, begun.id, this.#buildStartSnapshot({
            kind,
            speaker: tag.speaker.name,
            messageRef: target,
            storyTime: storyTimeText,
            parent: begun.parent,
            workflowAsked,
            press: pressParts.length > 0 ? pressParts.join("; ") : null,
            regenerateWords: swipeWords.length > 0 ? swipeWords.join("\n") : null,
            asked: startAsked,
            prefill,
            messages,
            layout: tagged.layout,
            playerMessage: answeredText,
            chatMessages: steps.length,
            since,
            ended: endedWork,
            situations,
            leftOut,
            charsPerToken: settings.charsPerToken,
            loreMap: loreMapRaw,
            scene,
            heldLoreTexts: tagged.lore.map((l) => l.text ?? ""),
            ...(carried !== undefined ? { carriedText: carried.text, carriedWindow: carried.window } : {}),
          }, user));
        }
        if (told.length > 0 || asking.length > 0 || staleDepthIds.size > 0 || timed || kept || scene !== null) {
          await this.#d.writes.run((db) => {
            stop.throwIfAborted();
            if (told.length > 0) this.#d.since.told(db, user, (named ?? begun).id, told);
            if (staleDepthIds.size > 0) {
              db.run("DELETE FROM request WHERE user = ? AND id IN (SELECT value FROM json_each(?))", [user, JSON.stringify([...staleDepthIds])]);
            }
            this.#d.requests.tell(db, user, asking.map((r) => r.id), begun.id);
            if (workflowAsked !== null) this.#d.ledger?.updateMessage(db, user, begun.id, { workflow: workflowAsked });
            if (timed) store.updateTurn(begun.id, { storyTime });
            if (kept) db.run("INSERT INTO turn_told (user, turn, kind, body, at) VALUES (?, ?, ?, ?, ?)", [user, begun.id, FEEDBACK_TOLD, JSON.stringify(typed), this.#d.clock.now()]);
            // The lore the scene's prompts have held, as this turn found it: the turn after it is compared with it.
            if (scene !== null) this.#d.prompts.keepScene(db, user, begun.id, scene);
          }, "keeping what a turn was told and its story time");
          if (asking.length > 0 || staleDepthIds.size > 0) this.#d.requests.changed(user, chat);
        }
        // The cast's views for the folder are read now, at the turn's start, beside the Author's first call; the folder awaits them.
        const cast = this.#castFolder(scope, guidance, settings);
        cast.catch(() => undefined);
        // The scene's list of activated lore is in the session's cache before the lead's first call, so the briefing names it among the host's files.
        const cache = scene === null ? null : await this.#sceneFile(scope, guidance, scene, settings);
        // The turn's lore file names, for each entry that activated, the file of the session's cache that holds its text as the lead reads it
        // in full: the text itself is written once, there, by RPH. An entry with no such file (it could not be read) is listed without one.
        const here = new Map((scene?.entries ?? []).flatMap((e) => (e.here ? [[e.id, e] as const] : [])));
        const lore = activated.map(({ id, title, source, how, text }): FolderLore => {
          const e = here.get(id);
          return { id, title, source, ...(how !== undefined ? { how } : {}), ...(text !== undefined ? { text } : {}), ...(e !== undefined && e.hash !== null ? { tokens: Math.ceil(e.chars / settings.charsPerToken) } : {}), ...(e !== undefined && e.file !== null && cache !== null ? { file: `${cache.folder}${e.file}` } : {}) };
        });
        ask = { scope, guidance, tagged, messages, request, loreMap, ...(loreMapText !== undefined ? { loreMapText } : {}), lore, ...(cache !== null && cache.path !== null ? { sceneList: cache.path } : {}), attempts: replaced === null ? [] : this.#attempts(user, chat, replaced, begun.id), cast, received };
        lap("kept");
        await introduced;
        stop.throwIfAborted();
      } catch (error) {
        // The run is held, but RPH has not been asked for an answer. Settle an interrupted
        // attempt here, before releasing the next intake. A resumed turn stays halted.
        const stopped = stop.aborted && error === stop.reason;
        run.status = stopped ? "stopped" : "failed";
        run.error = stopped ? { code: "stopped", detail: await interrupted() } : { code: "failed", detail: words(error) };
        run.ended = this.#d.clock.now();
        if (stopped) run.settled = run.ended;
        else this.#runEnded(run, lines(errors));
        run.intake = took;
        run.wait = waits;
        await this.#d.writes.run((db) => {
          this.#d.runs.put(db, run);
          if (stopped && resuming === null && store.turn(begun.id)?.status === "open") store.dropTurn(begun.id);
        }, "keeping a turn's run that never began").catch((e: unknown) => this.#d.log.error("A turn's run could not be kept.", { turn: run.turn, error: words(e) }));
        over.resolve();
        throw error;
      }
      run.intake = took;
      run.wait = waits;
      this.#d.log.debug("A turn's intake, in milliseconds by step.", { turn: begun.id, ...Object.fromEntries(took.map((s) => [s.step, s.to - s.from])), wait: waits.reduce((ms, w) => ms + w.to - w.from, 0) });
      // The turn's folder (plan §5.3), for the agents it delegates to and for the player: the Author has the same in its context. It is
      // written alongside the Author once the Author's first model call has gone out (§10.1 step 6), so nothing of it is read or written
      // before that call; one that cannot be written is told on the run and in the log, and the turn goes on. The run is over for the
      // chat once its folder is written too: `#run` is given an `over` it resolves when the lead's run is over, which resolves the real
      // one only then, so the turn after this one and a stop wait for both, and the run's record keeps how the writing went.
      const ended = Promise.withResolvers<void>();
      const began = () => { run.folder = { from: this.#d.clock.now(), to: null, error: null }; };
      // The protected writer has no ambient subscription. The end of
      // its run is a safe boundary for writing the folder.
      const folder = (firstLead
        ? ended.promise.then(() => { began(); return writeTurnFolder({ files: this.#d.files }, ask); })
        : writeAlongside({ files: this.#d.files, live: this.#d.harness().live }, ask, ended.promise, began))
        .then(
          () => null,
          (error: unknown) => words(error),
        )
        .then((error) => {
          run.folder = { from: run.folder?.from ?? this.#d.clock.now(), to: this.#d.clock.now(), error };
          if (error !== null) this.#d.log.error("The turn's folder could not be written in full.", { turn: run.turn, error });
        });
      const afterFolder: PromiseWithResolvers<void> = {
        promise: over.promise,
        reject: over.reject,
        resolve: () => {
          ended.resolve();
          void folder
            .then(() => this.#d.runs.save(run, "keeping how a turn's folder was written"))
            .catch((error: unknown) => this.#d.log.error("A turn's run could not be kept.", { turn: run.turn, error: words(error) }))
            .finally(() => over.resolve());
        },
      };
      // The projection book follows the story once the run's work is over, beside the chat, never on the reply's path.
      void over.promise.then(() => this.#project(user, chat));
      // Each stretch of an agent's thinking is headed in the progress part's words, a character by the name the cast gives it in this chat.
      const progressLines = lines(progress);
      const characterOf = characterName(this.#d.store, user, chat);
      const heading = thinkingHeadings(progressLines, (agent, plays) => playsGroup(agent) ? groupAt(this.#d.store, user, chat, run.turn, plays)?.name ?? null : characterOf(plays));
      const thinking = { everyMs: settings.thinkingEveryMs, chars: settings.thinkingChars, held: progressLines?.line("thinking_held", {}), still: (fields: { elapsed: string }) => progressLines?.line("still", fields), silenceMs: settings.silenceMs };
      const wholeHoldMs = tagged.whole === true ? (settings.wholeHoldSet ? settings.wholeHoldSeconds * 1000 : (tagged.hold ?? settings.wholeHoldSeconds * 1000)) : null;
      prepared();
      prepared = undefined;
      await this.#run(run, request, out, signal, { errors: lines(errors), notices: lines(notices), lastText: settings.lastText, hold: wholeHoldMs, heading, thinking, resumes: settings.resumeTurns }, afterFolder, resuming?.options, resuming?.say, firstLead?.launch);
      const early = this.#early.get(tag.generation);
      if (early !== undefined) {
        this.#early.delete(tag.generation);
        this.changed(early);
      }
    } catch (error) {
      if (prepared !== undefined) {
        abandon();
        await dropped;
        if (stop.aborted && error === stop.reason) {
          this.#d.log.info("RPE stopped while preparing a turn.", { chat, kind: tag.kind, generation: tag.generation, ...(attempt === undefined ? {} : { turn: attempt }) });
          throw new Error(await interrupted());
        }
      }
      // A turn that fails before its run is held has no run to tell it by: told here, once, as the run that ends is (`#runEnded`).
      if (!held && !(error instanceof RefusedAsStopping)) this.#d.log.warn(`A turn could not be prepared: ${words(error)}`, { chat, kind: tag.kind, generation: tag.generation });
      throw error;
    } finally {
      firstLead?.close?.();
      stop.removeEventListener("abort", abandon);
      prepared?.();
      admitted();
      this.#early.delete(tag.generation);
    }
  }

  // ---------------------------------------------------------------- Lumiverse's changes

  changed(change: ChatChange): void {
    if (this.#stopping) return;
    const user = this.#d.owner();
    if (user === null) return;
    let work: Promise<unknown> | null = null;
    this.#d.playOwner?.changed(change);
    if (change.kind === "generation-started") this.#generatingIn(user, change.chat).add(change.generation);
    else if (change.kind === "generation-ended") {
      this.#generatingIn(user, change.chat).delete(change.generation);
      work = this.#ended(user, change);
    } else if (change.kind === "message-deleted") work = this.#deleted(user, change.chat, change.message).then(() => this.#atRest(user, change.chat));
    else if (change.kind === "message-edited") work = this.#edited(user, change.chat, change.message, change.hidden, change.shown);
    // A swipe flipped, added or deleted changes only which swipe shows, which the question's path carries; his edit of the swipe that
    // shows, through the swipe route and outside a generation, is his edit. The empty swipe a swipe or a regenerate stages is told
    // before its generation is, and is the one it is about to write: that generation's own intake compares the path, the reply held
    // as it showed before; compared now, the staged swipe would be read as another swipe the player turned to.
    else if (change.kind === "message-swiped" && change.updated === true) work = this.#edited(user, change.chat, change.message, null, change.shown);
    else if (change.kind === "message-swiped" && change.staged !== true) work = this.#atRest(user, change.chat);
    // A message put in before the newest: the comparison between turns places it and keeps it to be told at the next turn's start.
    else if (change.kind === "message-inserted") work = this.#atRest(user, change.chat);
    else if (change.kind === "chat-forked") work = this.#forked(user, change.chat, change.from, change.ids);
    else if (change.kind === "lore-activated") work = this.#loreHeard(user, change.chat, change.lore);
    // Lumiverse's breakdown of a saved reply names the feedback typed in its regenerate dialog: its word governs what the turn kept.
    else if (change.kind === "feedback-told") work = this.#feedbackTold(user, change.generation, change.feedback);
    // A chat deleted in Lumiverse: its folders are kept as a deleted chat's, and its turns stay in the store.
    else if (change.kind === "chat-deleted") work = this.#chatDeleted(user, change.chat);
    // What RPE holds of the messages it hid follows the change: one he showed again released, a deleted message's row and a deleted chat's
    // gone, a fork's copied. Each turn's hide reads the path afresh too, so a change missed here is found there.
    if (change.kind === "message-edited" || change.kind === "message-deleted" || change.kind === "chat-forked" || change.kind === "chat-deleted") {
      const kept = this.#d.hide.heard(user, change).catch((error: unknown) => this.#d.log.error("A change Lumiverse told of a message RPE hid could not be kept; the chat's next hide reads it again.", { chat: change.chat, change: change.kind, error: words(error) }));
      this.#recording.add(kept);
      void kept.finally(() => this.#recording.delete(kept));
    }
    if (work === null) return;
    const done = work.catch((error: unknown) => this.#d.log.error("A change Lumiverse told of could not be recorded; the chat's next turn finds it again.", { chat: change.chat, change: change.kind, error: words(error) }));
    this.#recording.add(done);
    void done.finally(() => this.#recording.delete(done));
    // A change of the path (a delete, a swipe, an edit, an insert, a branch) brings the projection book into step with it, and the chat's
    // followers are told its state changed: the head of the path may now be another turn, and a page shows the state it last read.
    if (change.kind === "message-deleted" || change.kind === "message-edited" || change.kind === "message-swiped" || change.kind === "message-inserted" || change.kind === "chat-forked")
      void done.then(() => {
        if (this.#stopping) return;
        this.#stateChanged(change.chat);
        this.#project(user, change.chat);
      });
  }

  /**
   * Lumiverse deleted the chat: its session files go, but for those of its turns and jobs still under way, which go on writing them
   * (code stops neither); what they write lands whole, among the deleted chat's files the Storage page prunes on his word.
   */
  async #chatDeleted(user: string, chat: string): Promise<void> {
    const jobs = await this.#d.harness().jobs.list({ user, chat, states: ["queued", "held", "running", "asking"] });
    const going = new Set([...this.#d.runs.ofChat(user, chat).map((r) => r.session), ...jobs.jobs.map((j) => j.scope.session)]);
    await this.#d.chats.deleted(user, chat, this.#d.clock.now(), going);
    await this.#d.forgetChat(user, chat);
  }

  /**
   * The breakdown's word on the feedback typed in Lumiverse's regenerate dialog for a regeneration's generation (R-198): where it
   * disagrees with what the turn kept (told apart at its start, not told apart, or nothing kept), the turn keeps the breakdown's, which
   * the attempts after it carry, and the correction is told on the turn (`feedback-corrected`) for the Turn page; where it agrees, the
   * turn keeps that it was confirmed (`feedback-confirmed`). A generation of no regeneration of RPE's is passed over.
   */
  async #feedbackTold(user: string, generation: string, said: { position: "system" | "user"; text: string } | null): Promise<void> {
    const run = this.#d.runs.byGeneration(user, generation);
    if (run === null || (run.kind !== "swipe" && run.kind !== "regenerate")) return;
    const was = this.#feedbackOf(user, run.turn);
    const now: Feedback = said === null ? { found: "none" } : { found: "separated", position: said.position, text: said.text };
    // Nothing kept and none typed is no correction.
    if (was === null && now.found === "none") return;
    const at = this.#d.clock.now();
    if (was !== null && JSON.stringify(was) === JSON.stringify(now)) {
      await this.#d.writes.run((db) => db.run("INSERT INTO turn_told (user, turn, kind, body, at) VALUES (?, ?, ?, ?, ?)", [user, run.turn, FEEDBACK_CONFIRMED, JSON.stringify(now), at]), "keeping the breakdown's word on a regeneration's feedback");
      return;
    }
    await this.#d.writes.run((db) => {
      db.run("INSERT INTO turn_told (user, turn, kind, body, at) VALUES (?, ?, ?, ?, ?)", [user, run.turn, FEEDBACK_TOLD, JSON.stringify(now), at]);
      db.run("INSERT INTO turn_told (user, turn, kind, body, at) VALUES (?, ?, ?, ?, ?)", [user, run.turn, FEEDBACK_CORRECTED, JSON.stringify({ was, now }), at]);
    }, "keeping the breakdown's word on a regeneration's feedback");
  }

  /** The projection book (`lore.projection`) brought up to date for the chat, beside everything else: a failure is logged and touches no turn. */
  #project(user: string, chat: string): void {
    if (this.#stopping) return;
    this.#track(this.#d.projection.refresh(user, chat).catch((error: unknown) => this.#d.log.error("The chat's projection book could not be brought up to date.", { chat, error: words(error) })));
  }

  /**
   * What was missed while the event socket was closed is found again at each chat's next intake, by the comparison and by `#catchUp`. A
   * generation whose end was missed is no longer known to run: what is heard next is taken as heard outside one.
   */
  reopened(): void {
    if (this.#stopping) return;
    this.#generating.clear();
    this.#d.playOwner?.changed();
    // What changed while the socket was closed may have moved any chat's path: each chat played on RPE has its projection book checked.
    const user = this.#d.owner();
    if (user !== null) for (const { chat } of this.#d.runs.chats(user)) this.#project(user, chat);
  }

  /** The generations Lumiverse told as begun in the user's chat and not yet as ended: while one runs, its writes to the chat are its own. */
  #generatingIn(user: string, chat: string): Set<string> {
    const key = `${user}\u0000${chat}`;
    let going = this.#generating.get(key);
    if (going === undefined) {
      going = new Set();
      this.#generating.set(key, going);
    }
    return going;
  }

  /**
   * A message's text, hidden mark or `extra` changed (plan §4.2, R-21): the hidden mark is kept for the next question; outside a
   * generation in the chat, the text of the swipe it shows is kept as an edit of the turn played on it (`heardEdit`), which a change
   * that left the text as it was does not change. Lumiverse's own writes while a generation runs (its save, a continue's appended
   * text, its macro re-save) are no edit of his: the generation's end ties them. Both set facts mirrored from Lumiverse, and no world
   * state; a chat the store does not know keeps nothing. Whether it is his edit is told by what was heard before it; both go to the
   * write queue at once, in the order heard.
   */
  #edited(user: string, chat: string, message: string, hidden: boolean | null, shown: ShownSwipe): Promise<void> {
    const store = this.#d.store.user(user);
    const his = this.#generatingIn(user, chat).size === 0;
    return this.#d.writes.run(() => {
      if (hidden !== null) store.markHidden(chat, message, hidden);
      if (his) store.heardEdit(chat, message, shown.date, shown.hash);
    }, "keeping a mark or an edit Lumiverse told of");
  }

  /**
   * A chat forked from another, heard when it is made (plan §6.3, §10.10 "Branch"): where the store holds the source and not yet the
   * branch, the branch is made sharing the source's tree up to the last message of the source's path the id map names, so its first
   * question is answered as the source stood there. A source the store never saw is left to the branch's first turn (`#chat`).
   */
  async #forked(user: string, chat: string, from: string, ids: Record<string, string>): Promise<void> {
    const store = this.#d.store.user(user);
    await this.#d.writes.run(() => {
      if (store.chat(chat) === null && store.chat(from) !== null) store.branchChat({ id: chat, from, map: ids });
    }, "making a chat forked from another");
  }

  /**
   * Lore Lumiverse said activated for a generation of the chat, heard after its request was taken in (plan §9: "heard after it, it is
   * joined to the turn's record then"): an intake still under way keeps it with the request's own; else it joins the record of the
   * chat's newest turn going on. Heard before, the door handed it with the request, and nothing is left to do.
   */
  async #loreHeard(user: string, chat: string, lore: readonly TagLore[]): Promise<void> {
    await this.#d.writes.run((db) => {
      const taking = this.#lateLore.get(`${user}\u0000${chat}`);
      if (taking !== undefined) {
        taking.lore.push(...lore);
        return;
      }
      const going = this.#d.runs.ofChat(user, chat).sort((a, b) => b.received - a.received)[0];
      if (going !== undefined) this.#d.prompts.addLore(db, user, going.turn, lore);
    }, "joining lore heard late to its turn's record");
  }

  /** Resolves once every change heard so far is recorded. */
  async settled(): Promise<void> {
    while (this.#recording.size > 0) await Promise.allSettled([...this.#recording]);
  }

  /** How many intakes go on now and have no run held yet: a restart waits for them as for the runs (none of them is a run yet). */
  intakesGoing(): number {
    return this.#taking.size;
  }

  /**
   * Whether a turn of the chat goes on now, as far as RPE can know it: a run held, an intake that has not held its run yet, or a generation
   * Lumiverse told begun and not yet ended that is no ended run's (the generation of a reply that has just landed ends a moment after its
   * run). For the hide of old messages, which never goes on beside a turn.
   */
  busy(user: string, chat: string): boolean {
    const key = `${user}\u0000${chat}`;
    if (this.#d.runs.ofChat(user, chat).length > 0 || this.#intakes.has(key)) return true;
    return [...(this.#generating.get(key) ?? [])].some((generation) => this.#d.runs.byGeneration(user, generation) === null);
  }

  /** How many runs of the turn before `turn` it stopped at the wait's limit as it began, for the fact `previous.run.stopped`; 0 once RPE restarted. */
  stoppedAt(user: string, turn: string): number {
    return this.#stoppedAt.get(`${user}\n${turn}`) ?? 0;
  }

  /**
   * The prompt's window for the chat as its latest prompt put it (the Story page's coverage): the first history message it held, past
   * what the model's own window trimmed and, where agents may read the messages he hid, past the hidden ones after it (`firstHeld`; null
   * where nothing lies before it), whether agents may read the messages he hid, and the messages hidden on the chat's path as it was
   * read now to find that edge (left out where RPE is not set up to read it), so the page tells of the same marks the edge was worked from.
   */
  async windowOf(user: string, chat: string): Promise<{ edge: string | null; hiddenReadable: boolean; hidden?: string[]; hiddenByRpe?: string[] }> {
    const { hiddenReadable } = await turnSettings(this.#d.files, { user, chat, session: NO_SESSION }, this.#d.log);
    const cut = this.#d.prompts.latestCut(user, chat);
    const keep = isRecord(cut) && isRecord(cut.keep) && typeof cut.keep.id === "string" ? cut.keep.id : null;
    const read = (await this.#d.reads()?.path(chat)) ?? null;
    if (read === null) return { edge: keep, hiddenReadable };
    // The messages RPE hid are told apart from his: their text is the story's, so the edge passes them whatever his setting.
    const steps = withRpeMarks(read, this.#d.hide.rpeHidden(user, chat));
    const hidden = steps.flatMap((s) => (s.hidden === true ? [s.id] : []));
    const hiddenByRpe = steps.flatMap((s) => (s.hidden === "rpe" ? [s.id] : []));
    const first = isRecord(cut) && isRecord(cut.trimmed) ? (keptFirst(cut as unknown as TaggedTurn["cut"], read)?.id ?? null) : keep;
    const kept = first === null ? 0 : steps.findIndex((s) => s.id === first);
    const at = kept < 0 ? kept : firstHeld(steps, kept, hiddenReadable);
    return { edge: at === kept ? first : (steps[at]?.id ?? null), hiddenReadable, hidden, hiddenByRpe };
  }

  /**
   * The story so far at the chat's head, as the next briefing lays it out (the Story page's route): for the history before the first
   * message the latest prompt held (`windowOf`), by the part `story-so-far` in force for the chat, within the size its setting gives it.
   * Empty where nothing lies before it, the part is off, or RPE is not set up for a Lumiverse to read the chat's path from.
   */
  async soFarAt(user: string, chat: string): Promise<StorySoFar> {
    const scope = { user, chat, session: NO_SESSION };
    const [settings, part, { edge }] = await Promise.all([turnSettings(this.#d.files, scope, this.#d.log), loadGuidance(this.#d.files, scope).part(PARTS.storySoFar), this.windowOf(user, chat)]);
    const reads = this.#d.reads();
    const steps = edge === null || reads === null ? null : await reads.path(chat);
    const kept = steps === null ? -1 : steps.findIndex((s) => s.id === edge);
    if (part?.format !== "template" || kept <= 0) return { text: "", tokens: 0, budget: settings.storySoFar.tokens, leftOut: [] };
    return storySoFar({ record: storyRecordParts({ store: this.#d.store, user, chat, turn: null }), keptFrom: kept, settings: settings.storySoFar, tokens: tokenCount(settings.charsPerToken), layout: part });
  }

  /** Records a released reply part (`TurnEvents.partReleased`) so whole-reply hold knows whether partial parts have already gone out (`4.59 (b)`). */
  onPartReleased(user: string, turn: string, part: ReleasedPart): void {
    if (part.final) return;
    const key = `${user}\0${turn}`;
    this.#partCounts.set(key, (this.#partCounts.get(key) ?? 0) + 1);
  }

  // The owner writer has already stopped the pinned Harness work. Never
  // invoke the positional Harness stop a second time for the same tag.
  async stopAdapter(user: string, turn: string, traceRun: string) {
    const run = this.#d.runs.running(user, turn);
    if (!run || run.traceRun !== traceRun || run.finished !== null || run.generation === null) return false;
    return this.#d.stopGeneration(run.generation);
  }

  /**
   * Stops a turn's run where it stands (plan §10.10 "Stop"); false when it is not going on. While its
   * reply is not out, Lumiverse is told first: its generation ends as stopped, keeping what it had, and
   * the run stops with the request Lumiverse drops. The run is stopped here in any case.
   * With `{ only: "owed" }`, stops only post-reply owed work tagged with the turn (`4.59 (d)`).
   */
  async stop(user: string, turn: string, options?: StopTurnOptions): Promise<boolean> {
    return stopTurnThroughHarness(
      { runs: this.#d.runs, harness: this.#d.harness(), files: this.#d.files, log: this.#d.log, stopGeneration: this.#d.stopGeneration },
      user,
      turn,
      options,
    );
  }

  /**
   * The empty reply a turn dropped with nothing saved left in the chat, where it still stands there empty, read from Lumiverse now: the
   * message its generation staged (plan §10.10; it stays unless `lumiverse.reply.removeEmpty` took it away). Null for any other turn, and
   * where that reply was taken away, written in or swiped off its message, or Lumiverse cannot be read.
   */
  async emptyReplyLeft(user: string, turn: string): Promise<string | null> {
    const row = this.#d.store.user(user).turn(turn);
    const run = this.#d.runs.reply(user, turn);
    const reads = this.#d.reads();
    if (row?.status !== "dropped" || run === null || run.reply !== "" || run.target === null || run.kind === "continue" || run.kind === "impersonate" || reads === null) return null;
    const saved = (await reads.messagesById(run.chat, [run.target]).catch(() => []))[0];
    return saved !== undefined && saved.role !== "user" && writtenOf(run, saved)?.text === "" ? saved.id : null;
  }

  /**
   * Settle now (plan §10.10 "Edit of a reply", §14 the Turn page): the chat's path compared as a turn's intake compares it, then a run
   * on the newest turn of the path, in the session that turn played in, which holds the scene so far. The run is given no prompt; the
   * briefing a turn is given; what was found since that turn's runs were told, as a continue of it is; and what the player asked, in
   * the words of the notices part (`settle_asked`). Its writes are that turn's, so the World page shows them at once, and nothing of it
   * is written into the chat. It holds the chat's intake until its run is held, and the next turn waits for it as for any run of the
   * turn before it. Refused, in the words of the turn-errors part, while a turn of the chat goes on, where no turn RPE played or
   * carried is on the chat's path, and in a branch whose newest turn is the one it shares with the chat it was made from: that turn is
   * that chat's history too (plan §6.3, shared, not copied), and the branch has no turn of its own for the run's writes.
   */
  async settle(user: string, chat: string): Promise<Settling> {
    const refused = async (name: string, fields: Fields = {}): Promise<Settling> => ({ refused: await turnErrorWords(this.#d.files, { user, chat }, name, fields) });
    if (this.#stopping) return await refused("rpe_stopping");
    const reads = this.#d.reads();
    if (reads === null) return await refused("no_lumiverse");
    const intake = this.#queue(user, chat);
    try {
      if (intake.waiting || this.#d.runs.ofChat(user, chat).length > 0) return await refused("settle_running");
      await this.#d.place(user, chat);
      if (this.#stopping) return await refused("rpe_stopping");
      await this.#catchUp(reads, user, chat);
      const heardUpTo = this.#d.store.user(user).heardCount(chat);
      const steps = await reads.path(chat);
      if (this.#stopping) return await refused("rpe_stopping");
      if (steps === null) return await refused("no_chat", { chat });
      await this.#compare(user, chat, steps, null, null, heardUpTo);
      const store = this.#d.store.user(user);
      const onPath = store.line(chat).map((l) => l.turn);
      const newest = onPath.at(-1);
      const turn = newest === undefined ? null : store.turn(newest);
      if (turn === null) return await refused("settle_nothing");
      if (turn.chat !== chat) return await refused("settle_shared");
      // A stop that began while the chat was read: refused before its session or its run is begun.
      if (this.#stopping) return await refused("rpe_stopping");

      const base: Scope = { user, chat, session: NO_SESSION };
      const guidance = loadGuidance(this.#d.files, base);
      const [settings, notices, errors] = await Promise.all([turnSettings(this.#d.files, base, this.#d.log), guidance.part(PARTS.notices), guidance.part(PARTS.errors)]);
      if (this.#stopping) return await refused("rpe_stopping");
      const last = this.#d.runs.ofChatKept(user, chat, 1)[0] ?? null;
      const inForce = this.#goingOn(user, chat, turn.id);
      const session = inForce.session ?? (await this.#d.writes.run(() => store.openSession({ chat, scene: inForce.scene, turn: turn.id }), "opening a session"));
      const scope = { user, chat, session: session.id, turn: turn.id };
      if (inForce.session === null) await this.#d.harness().sessions.open(scope, inForce.summary === null ? {} : { summary: inForce.summary });
      else await this.#d.harness().sessions.opensWith(scope, inForce.summary ?? "");
      await this.#d.notes.follow(user, chat, { turns: onPath, branchOf: store.chat(chat)?.sourceChat ?? null }).catch((error: unknown) =>
        this.#d.log.error("The chat's notes could not be put as they stand at this turn's start.", { turn: turn.id, error: words(error) }),
      );

      // Record now (4.58 (e)): on folder definitions (not legacy whole-file), begin whatever the chat's
      // path still owes via `harness.jobs.owe` with the briefs of `guidance/.prompts/company-jobs.md`.
      if (settings.lead !== null && this.#d.ledger !== undefined) {
        const settleLeadKind = await this.#leadKind(scope, settings.lead);
        if (!settleLeadKind.wholeFile) {
          await this.#d.ledger.settled();
          const openOwed = this.#d.ledger.owedOnPath(user, chat);
          const openLanes = new Set(openOwed.map((o) => o.lane));
          const defs = await this.#d.harness().definitions.list(scope).catch(() => []);
          const standingHeads = new Set(defs.filter((d) => !d.off && d.standing === true).map((d) => d.name));
          const companyJobsPart = await guidance.part("company-jobs");
          const companyJobs = lines(companyJobsPart);
          const laneBriefs: { lane: "keeper" | "clerk" | "director"; key: "owed_story" | "owed_engine" | "owed_offstage" }[] = [
            { lane: "keeper", key: "owed_story" },
            { lane: "clerk", key: "owed_engine" },
            { lane: "director", key: "owed_offstage" },
          ];
          const startedIds: string[] = [];
          for (const { lane: headLane, key: briefKey } of laneBriefs) {
            if (!openLanes.has(headLane) || !standingHeads.has(headLane)) continue;
            const brief = companyJobs?.line(briefKey);
            if (brief === undefined || brief.trim() === "") continue;
            const started = await this.#d.harness().jobs.owe(scope, { agent: headLane, brief: brief.trim(), for: "owed" });
            if ("id" in started) startedIds.push(started.id);
          }
          if (startedIds.length > 0) {
            intake.done();
            return { turn: turn.id, run: startedIds[0]! };
          }
        }
      }

      const over = Promise.withResolvers<void>();
      const run: Run = {
        id: crypto.randomUUID(),
        traceRun: null,
        lead: settings.lead,
        user,
        turn: turn.id,
        chat,
        session: session.id,
        generation: null,
        target: null,
        swipe: null,
        kind: "settle",
        status: "running",
        received: this.#d.clock.now(),
        started: null,
        firstWord: null,
        released: null,
        finished: null,
        ended: null,
        intent: null,
        thinking: [],
        withoutIntent: false,
        // A Settle now run has no intake of its own, and writes no folder.
        intake: null,
        wait: null,
        folder: null,
        usage: null,
        lookups: { searches: 0, reads: 0 },
        reply: "",
        progress: [],
        error: null,
        stoppedBy: null,
        lastText: false,
        notGiven: [],
        base: "",
        saved: null,
        settled: null,
        held: null,
        // What it records is the turn's, counted from marks taken as a continue's are, in the write that keeps it and holds it.
        mark: null,
        intentRecord: null,
        stop: new AbortController(),
        over: over.promise,
        firstCall: null,
        leadCall: { failed: null, open: null },
      };
      await this.#d.writes
        .run((db) => {
          Object.assign(run, marksOf(store, turn.id));
          this.#d.runs.put(db, run);
          this.#d.runs.hold(run);
        }, "keeping a Settle now run")
        .catch((error: unknown) => {
          over.resolve();
          throw error;
        });
      intake.done();

      let request: TurnRequest;
      try {
        if (settings.lead === null) throw new Error(await turnErrorWords(this.#d.files, { user, chat }, "no_lead"));
        const leadKind = await this.#leadKind(scope, settings.lead);
        const found = { steps, notices: lines(notices), guidance, last, again: true, replaced: null, hiddenReadable: settings.hiddenReadable, editedBudget: settings.editedBudget, deleted: { budget: settings.deletedBudget, words: settings.deletedWords }, notAppliedBudget: settings.notAppliedBudget, jobBudget: settings.jobBudget, jobReport: settings.jobReport, tokens: tokenCount(settings.charsPerToken), tell: settings.taps.tell };
        const limits = (): Promise<ModelLimits | null> => this.#leadLimits(scope, settings.lead);
        const at: BriefingFor = { kind: run.kind, speaker: null, message: null, writing: null, keep: this.#d.prompts.keptFrom(user, turn.id), limits, notGiven: [], cut: { notices: [], clipped: null }, held: null };
        const [{ blocks: briefing, loreMapRaw, storyTimeText, notGiven }, { items, endedWork, told }, situated] = await Promise.all([this.#briefing(reads, guidance, scope, at, steps, settings, leadKind), this.#since(reads, user, turn, found), this.#situated(reads, scope)]);
        // The situations of the turn it settles; its ask is the `request` item since, a situation the harness names itself.
        const situations = situationsOf(situated, { pressed: false });
        run.notGiven = notGiven;
        const asked = lines(notices)?.line("settle_asked");
        const settleSince = asked === undefined || asked.trim() === "" ? items : [...items, { kind: "request" as const, text: asked }];
        if (this.#d.starts !== undefined && (leadKind.standing || !leadKind.wholeFile)) {
          const carried = await this.#carriedForFirstStanding(scope, settings.lead);
          this.#d.starts.set(user, turn.id, this.#buildStartSnapshot({
            kind: "continue",
            settle: true,
            speaker: null,
            messageRef: null,
            storyTime: storyTimeText,
            parent: turn.parent,
            workflowAsked: null,
            press: null,
            regenerateWords: null,
            asked: [],
            messages: [],
            playerMessage: null,
            chatMessages: steps.length,
            since: settleSince,
            ended: endedWork,
            situations,
            leftOut: [],
            charsPerToken: settings.charsPerToken,
            loreMap: loreMapRaw,
            scene: null,
            heldLoreTexts: [],
            ...(carried !== undefined ? { carriedText: carried.text, carriedWindow: carried.window } : {}),
          }, user));
        }
        request = {
          scope,
          parent: turn.parent,
          // To the harness the run goes on with the turn, as a continue does: its work goes on from the turn's newest entry in the session.
          kind: "continue",
          // A Settle now run writes nothing into the chat: it owes the player no reply, so its closing calls end it.
          owesReply: false,
          lead: settings.lead,
          prompt: [],
          briefing,
          carry: leadKind.wholeFile ? settings.carry : "nothing",
          since: settleSince,
          ...(situations.length > 0 ? { situations } : {}),
        };
        if (told.length > 0) await this.#d.writes.run((db) => this.#d.since.told(db, user, turn.id, told), "keeping what a turn was told");
      } catch (error) {
        run.status = "failed";
        run.error = { code: "failed", detail: words(error) };
        run.ended = this.#d.clock.now();
        this.#runEnded(run, lines(errors));
        await this.#d.runs.save(run, "keeping a Settle now run that never began").catch((e: unknown) => this.#d.log.error("A turn's run could not be kept.", { turn: run.turn, error: words(e) }));
        over.resolve();
        throw error;
      }
      void over.promise.then(() => this.#project(user, chat));
      // It writes nothing into the chat: never the Author's last text in place of a line either.
      void this.#run(run, request, NO_CHAT, new AbortController().signal, { errors: lines(errors), lastText: false, hold: null, heading: null, thinking: null, resumes: false }, over).catch((error: unknown) => this.#d.log.error("A Settle now run failed.", { turn: run.turn, error: words(error) }));
      return { turn: turn.id, run: run.id };
    } finally {
      intake.done();
    }
  }

  /**
   * A revision of a past turn he asked for (plan 3.2.2 build 4 §2.1.10): the chat held as a Settle now holds it, the path compared as an
   * intake compares it, then the attempt begun beside the turn it revises with a copy of its changes (`reviseTurn`), the revision kept
   * (`running`), the attempt's folder placed (`previous-attempts/` holding the revised attempt, the reply draft seeded with its saved
   * text), and the lead run on it: the revised turn's kept prompt, the briefing at the attempt, his words as the request in the notices
   * part's words (`revise_asked`, with `turn:revised` and `turn:lived` laid out), the situation `revise`. RPH places it after the turn's
   * parent, as a swipe of that reply (`kind: "new"`). Its reply is kept by RPE and nothing of it goes to Lumiverse while it runs; at its
   * end it lands as `turn.revise.reply` says (`#revisionEnded`). Refused, in the words of the turn-errors part, while a turn of the chat
   * goes on, for a turn RPE does not hold or that is off the chat's path, in a branch for a turn it shares with the chat it was made
   * from (that chat's history too, as a Settle now refuses it), for a turn whose own prompt was pruned with its folder (its reply cannot be
   * written again as the chat then stood), and where the store refuses it (a turn not tied to a reply, a job of it that has not ended),
   * naming why.
   */
  async revise(user: string, chat: string, ask: { turn: string; asked: string }): Promise<Revising> {
    const refused = async (name: string, fields: Fields = {}): Promise<Refused> => ({ refused: await turnErrorWords(this.#d.files, { user, chat }, name, fields) });
    if (this.#stopping) return await refused("rpe_stopping");
    const reads = this.#d.reads();
    if (reads === null) return await refused("no_lumiverse");
    const intake = this.#queue(user, chat);
    try {
      // What holds the chat's queue before it (a comparison Lumiverse's own event started, a landing, a discard, a turn's intake) is waited
      // for: only a run of the chat going on then refuses it.
      await intake.turn;
      if (this.#stopping) return await refused("rpe_stopping");
      if (this.#d.runs.ofChat(user, chat).length > 0) return await refused(REVISE_LINES.running);
      await this.#d.place(user, chat);
      if (this.#stopping) return await refused("rpe_stopping");
      await this.#catchUp(reads, user, chat);
      const heardUpTo = this.#d.store.user(user).heardCount(chat);
      const steps = await reads.path(chat);
      if (this.#stopping) return await refused("rpe_stopping");
      if (steps === null) return await refused("no_chat", { chat });
      await this.#compare(user, chat, steps, null, null, heardUpTo);
      const store = this.#d.store.user(user);
      const revised = store.turn(ask.turn);
      if (revised === null) return await refused(REVISE_LINES.noTurn, { turn: ask.turn });
      if (!store.line(chat).some((l) => l.turn === revised.id)) return await refused(REVISE_LINES.offPath, { turn: revised.id });
      if (revised.chat !== chat) return await refused(REVISE_LINES.shared, { turn: revised.id });
      // The reply is written again on the prompt the turn was played on (its preset, its card, the chat as it then stood): a revision's
      // attempt keeps none of its own and was played on the prompt of the turn it revised, and so on back. Where that prompt was pruned
      // with its turn's folder, nothing is begun, since no other prompt is that turn's.
      let playedOn: string | null = revised.id;
      for (const seen = new Set<string>(); playedOn !== null && !seen.has(playedOn) && store.turn(playedOn)?.kind === REVISE_TURN; ) {
        seen.add(playedOn);
        playedOn = revisionFor(this.#d.store.db, user, playedOn)?.revises ?? null;
      }
      const kept = playedOn === null ? null : (this.#d.prompts.carried(user, playedOn)?.prompt ?? null);
      if (kept === null || playedOn === null) return await refused(REVISE_LINES.noPrompt, { turn: revised.id });
      const keptFrom = this.#d.prompts.keptFrom(user, playedOn);
      // A stop that began while the chat was read: refused before its attempt or its run is begun.
      if (this.#stopping) return await refused("rpe_stopping");

      const base: Scope = { user, chat, session: NO_SESSION };
      const guidance = loadGuidance(this.#d.files, base);
      const [settings, notices, errors] = await Promise.all([turnSettings(this.#d.files, base, this.#d.log), guidance.part(PARTS.notices), guidance.part(PARTS.errors)]);
      if (this.#stopping) return await refused("rpe_stopping");
      const id = crypto.randomUUID();
      let attempt: TurnRow;
      try {
        attempt = await this.#d.writes.run((db) => {
          const made = store.reviseTurn(revised.id);
          keepRevision(db, user, { id, chat, turn: made.id, revises: revised.id, asked: ask.asked, created: this.#d.clock.now() });
          return made;
        }, "beginning a revision's attempt");
      } catch (error) {
        if (error instanceof StoreInputError) return await refused(REVISE_LINES.store, { turn: revised.id, why: error.message });
        throw error;
      }

      // The session it plays in: the one in force at the attempt, as a swipe of the revised reply plays on in the session its attempts played in.
      const inForce = this.#sessionAt(user, chat, attempt.id, [attempt.id, attempt.parent, revised.id]);
      const opened = inForce.session ?? (await this.#d.writes.run(() => store.openSession({ chat, scene: inForce.scene, turn: attempt.id }), "opening a session"));
      const scope = { user, chat, session: opened.id, turn: attempt.id };
      if (inForce.session === null) await this.#begin(scope, attempt, inForce);
      else await this.#d.harness().sessions.opensWith(scope, inForce.summary ?? "");
      // The chat's notes as they stand at the attempt's start: the writes of each turn before the reply it revises.
      const cutAt = revised.message === null ? -1 : store.path(chat).findIndex((e) => e.message === revised.message);
      const earlier = store.line(chat).flatMap((l) => ((cutAt >= 0 && l.at >= cutAt) || l.turn === attempt.id ? [] : [l.turn]));
      await this.#d.notes.follow(user, chat, { turns: [...earlier, attempt.id], branchOf: store.chat(chat)?.sourceChat ?? null }).catch((error: unknown) =>
        this.#d.log.error("The chat's notes could not be put as they stand at this turn's start.", { turn: attempt.id, error: words(error) }),
      );

      const over = Promise.withResolvers<void>();
      const run: Run = {
        id: crypto.randomUUID(),
        traceRun: null,
        lead: settings.lead,
        user,
        turn: attempt.id,
        chat,
        session: opened.id,
        generation: null,
        // The reply it revises: a delete of that message, or a swipe of it, stops the run as it stops any run writing to it.
        target: revised.message,
        swipe: null,
        kind: "revise",
        status: "running",
        received: this.#d.clock.now(),
        started: null,
        firstWord: null,
        released: null,
        finished: null,
        ended: null,
        intent: null,
        thinking: [],
        withoutIntent: false,
        // A revision's run has no intake of its own.
        intake: null,
        wait: null,
        folder: null,
        usage: null,
        lookups: { searches: 0, reads: 0 },
        reply: "",
        progress: [],
        error: null,
        stoppedBy: null,
        lastText: false,
        notGiven: [],
        base: "",
        saved: null,
        settled: null,
        held: null,
        // Its marks are taken after the copies, so what a restart takes back of its run is its run's own, never the copies.
        mark: null,
        intentRecord: null,
        stop: new AbortController(),
        over: over.promise,
        firstCall: null,
        leadCall: { failed: null, open: null },
      };
      await this.#d.writes
        .run((db) => {
          Object.assign(run, marksOf(store, attempt.id));
          this.#d.ledger?.beginTurn(db, {
            user,
            turn: attempt.id,
            chat,
            session: opened.id,
            message: {
              text: ask.asked,
              id: revised.message,
              kind: run.kind,
              whole: false,
              speaker: null,
              target: revised.message,
              swipe: null,
              workflow: null,
              feedback: ask.asked,
              received: run.received,
            },
          });
          this.#d.runs.put(db, run);
          this.#d.runs.hold(run);
        }, "keeping a revision's run")
        .catch((error: unknown) => {
          over.resolve();
          throw error;
        });
      intake.done();

      let request: TurnRequest;
      try {
        if (settings.lead === null) throw new Error(await turnErrorWords(this.#d.files, { user, chat }, "no_lead"));
        const limits = (): Promise<ModelLimits | null> => this.#leadLimits(scope, settings.lead);
        const pictured = kept.some((m) => typeof m.content !== "string" && m.content.some((part) => isRecord(part) && part.type === "image_url"));
        const { messages, left } = promptOf(kept as TaggedTurn["prompt"], pictured && (await limits())?.pictures?.takes === true);
        // The briefing reads it as a swipe of the reply it revises (`REVISE_TURN`).
        const at: BriefingFor = { kind: "swipe", speaker: null, message: revised.message, writing: null, keep: keptFrom, limits, notGiven: left, cut: { notices: [], clipped: null }, held: null };
        const row = revisionOf(this.#d.store.db, user, id);
        if (row === null) throw new Error(`The revision ${id} was not kept.`);
        const viewDeps = this.revisionViewDeps();
        const leadKind = await this.#leadKind(scope, settings.lead);
        const [{ blocks: briefing, loreMapRaw, storyTimeText, notGiven }, laidRevised, laidLived, saved] = await Promise.all([this.#briefing(reads, guidance, scope, at, steps, settings, leadKind), revisedText(viewDeps, scope, row), livedText(viewDeps, scope, row), this.#savedText(reads, user, revised)]);
        run.notGiven = notGiven;
        await placeAttempt(this.#d.files, scope, guidance, { turn: revised.id, reply: saved, intent: revised.intent });
        // A line is one line of its file: the two views, each laid out by its own part, follow the line's words as paragraphs of their own.
        const asked = lines(notices)?.line(REVISE_ASKED, { words: ask.asked, turn: revised.id, ...(revised.message !== null ? { message: revised.message } : {}), ...(laidRevised !== "" ? { revised: `\n\n${laidRevised}` } : {}), ...(laidLived !== "" ? { lived: `\n\n${laidLived}` } : {}) });
        const reviseSince: SinceItem[] = [{ kind: "request", text: asked?.trim() ?? "" }];
        if (this.#d.starts !== undefined && (leadKind.standing || !leadKind.wholeFile)) {
          const carried = await this.#carriedForFirstStanding(scope, settings.lead);
          this.#d.starts.set(user, attempt.id, this.#buildStartSnapshot({
            kind: "new",
            speaker: null,
            messageRef: null,
            storyTime: storyTimeText,
            parent: revised.parent,
            workflowAsked: null,
            press: null,
            regenerateWords: null,
            asked: [],
            messages,
            chatMessages: steps.length,
            since: reviseSince,
            ended: [],
            situations: [REVISE_SITUATION],
            leftOut: [],
            charsPerToken: settings.charsPerToken,
            loreMap: loreMapRaw,
            scene: null,
            heldLoreTexts: [],
            ...(carried !== undefined ? { carriedText: carried.text, carriedWindow: carried.window } : {}),
          }, user));
        }
        request = {
          scope,
          // RPH places a new turn after the turn its parent names: beside the turn it revises, as a swipe of that reply.
          parent: revised.parent,
          kind: "new",
          owesReply: true,
          lead: settings.lead,
          prompt: messages,
          briefing,
          carry: leadKind.wholeFile ? settings.carry : "nothing",
          // An item is kept whatever its line's words: a line emptied hides only its words.
          since: reviseSince,
          situations: [REVISE_SITUATION],
        };
      } catch (error) {
        run.status = "failed";
        run.error = { code: "failed", detail: words(error) };
        run.ended = this.#d.clock.now();
        this.#runEnded(run, lines(errors));
        await this.#d.runs.save(run, "keeping a revision's run that never began").catch((e: unknown) => this.#d.log.error("A turn's run could not be kept.", { turn: run.turn, error: words(e) }));
        await this.#d.writes.run((db) => endRevision(db, user, id, { status: "failed", report: { notApplied: [], rebased: null, told: [], swipe: null, error: words(error) } }, this.#d.clock.now()), "ending a revision that never began");
        over.resolve();
        return { revision: id, run: run.id };
      }
      void over.promise.then(() => this.#project(user, chat));
      // At its end, its reply lands as his setting says, once the run's own wrap-up is kept.
      this.#track(over.promise.then(() => this.#revisionEnded(run, id, lines(errors))).catch((error: unknown) => this.#d.log.error("A revision's end could not be recorded.", { turn: run.turn, revision: id, error: words(error) })));
      // Nothing of it goes to Lumiverse while it runs: never the Author's last text in place of a line either.
      void this.#run(run, request, NO_CHAT, new AbortController().signal, { errors: lines(errors), lastText: false, hold: null, heading: null, thinking: null, resumes: false }, over).catch((error: unknown) => this.#d.log.error("A revision's run failed.", { turn: run.turn, error: words(error) }));
      return { revision: id, run: run.id };
    } finally {
      intake.done();
    }
  }

  /**
   * A revision's swipe tried again (plan 3.2.2 build 4 §2.1.10): after Lumiverse refused it, where its text waits for him to paste, or
   * where it failed after its run released its reply; where the revision already holds its swipe, only what is left of it is finished
   * (the tie, the comparison, its status), and no other swipe is asked. Whether a swipe is added is decided inside the chat's queue
   * (`#landRevision`). The revision as it now stands, or a refusal in the turn-errors part's words: for a revision the chat has none of,
   * one running, applied or discarded, one with no text, and while a turn of the chat goes on.
   */
  async reviseApply(user: string, chat: string, revision: string): Promise<RevisionRow | Refused> {
    if (this.#stopping) return { refused: await turnErrorWords(this.#d.files, { user, chat }, "rpe_stopping") };
    const row = revisionOf(this.#d.store.db, user, revision);
    if (row === null || row.chat !== chat) return { refused: await turnErrorWords(this.#d.files, { user, chat }, REVISE_LINES.none, { revision }) };
    if (this.#d.runs.ofChat(user, chat).length > 0) return { refused: await turnErrorWords(this.#d.files, { user, chat }, REVISE_LINES.running) };
    return await this.#landRevision(user, chat, revision, { from: "apply" });
  }

  /**
   * A revision let go (plan 3.2.2 build 4 §2.1.10), inside the chat's queue, so that it lands before or after a landing of the revision
   * and never during one: a running one is stopped, and its attempt dropped as its run ends; one that failed has its attempt dropped; one
   * whose text waits for him to paste stays tied to that text, off the path, as an earlier swipe's turn does. Nothing of the attempt's is
   * removed from the store, and nothing writes over the discard after. An applied one, or one whose swipe Lumiverse already added, is
   * undone by flipping the message back to its earlier swipe, which the refusal says; nothing is done to it here.
   */
  async reviseDiscard(user: string, chat: string, revision: string): Promise<RevisionRow | Refused> {
    const words = async (line: string, fields: Fields = {}): Promise<Refused> => ({ refused: await turnErrorWords(this.#d.files, { user, chat }, line, { revision, ...fields }) });
    if (this.#stopping) return await words("rpe_stopping");
    const intake = this.#queue(user, chat);
    try {
      await intake.turn;
      if (this.#stopping) return await words("rpe_stopping");
      const row = revisionOf(this.#d.store.db, user, revision);
      if (row === null || row.chat !== chat) return await words(REVISE_LINES.none);
      let swipe = row.report?.swipe ?? null;
      // A try whose outcome is not on the row: its swipe may stand in his chat, and is looked for before anything is let go.
      const tried = swipe === null && row.status !== "discarded" ? (row.report?.tried ?? null) : null;
      if (tried !== null) {
        const look = await this.#triedSwipe(chat, tried);
        if (this.#stopping) return await words("rpe_stopping");
        if (look === null) return await words("no_lumiverse");
        if ("many" in look) {
          const why = await words(REVISE_LINES.many, { message: tried.message, count: look.many });
          await this.#keepRevision(user, revision, "paste", { error: why.refused });
          return why;
        }
        if ("found" in look) {
          swipe = look.found;
          await this.#keepRevision(user, revision, row.status, { swipe, tried: null }, look.text);
        }
      }
      if (row.status === "applied" || swipe !== null) return await words(REVISE_LINES.undo, swipe !== null ? { message: swipe.message } : {});
      if (row.status === "discarded") return row;
      const ended = await this.#d.writes.run((db) => endRevision(db, user, revision, { status: "discarded" }, this.#d.clock.now()), "discarding a revision");
      const going = this.#d.runs.running(user, row.turn);
      // A run going on drops its attempt as it ends (`#landRevision`, which finds it discarded).
      if (going !== undefined) going.stop.abort(new Error(await turnErrorWords(this.#d.files, { user, chat }, "player_stopped")));
      else await this.#dropAttempt(user, chat, row.turn);
      return ended ?? row;
    } finally {
      intake.done();
    }
  }

  /**
   * The swipe an earlier try of a revision added, where its answer never reached RPE, read from Lumiverse now: the swipes the message holds
   * that those it held before the try (`tried.hashes`) do not account for, each kept hash accounting for one swipe of that hash wherever it
   * now stands, so that a swipe of his deleted meanwhile moves nothing; no date is compared (Lumiverse's clock is not RPE's), nor the
   * revision's text (Lumiverse's own processing may change it). A try kept before its hashes were is read by its count alone. `found`
   * where exactly one is; `many` where more than one is (he swiped in between), and none is taken by guess; `none` where there is none;
   * null where Lumiverse cannot be read.
   */
  async #triedSwipe(chat: string, tried: NonNullable<RevisionReport["tried"]>): Promise<{ found: NonNullable<RevisionReport["swipe"]>; text: string } | { many: number } | { none: true } | null> {
    const reads = this.#d.reads();
    if (reads === null) return null;
    const now = (await reads.messagesById(chat, [tried.message]))[0];
    const left = new Map<string, number>();
    for (const h of tried.hashes ?? []) left.set(h, (left.get(h) ?? 0) + 1);
    const ours = (now?.saves ?? []).flatMap((s, index) => {
      if (tried.hashes === undefined) return index >= tried.count ? [{ index, s }] : [];
      const h = textHash(s.text);
      const kept = left.get(h) ?? 0;
      if (kept === 0) return [{ index, s }];
      left.set(h, kept - 1);
      return [];
    });
    const one = ours[0];
    if (one === undefined) return { none: true };
    if (ours.length > 1) return { many: ours.length };
    return { found: { message: tried.message, index: one.index, date: one.s.date, hash: textHash(one.s.text) }, text: one.s.text };
  }

  /**
   * The revisions whose swipe Lumiverse added and whose landing did not finish (RPE stopped, or a write failed, between Lumiverse's
   * answer and the revision's end), each finished as an apply finishes it: the attempt tied to that swipe, the path compared, the
   * revision applied; no swipe is asked again. Asked once RPE listens, each chat once `ready` says it may be read.
   */
  async finishRevisions(ready: (user: string, chat: string) => Promise<void>): Promise<void> {
    const user = this.#d.owner();
    if (user === null) return;
    for (const row of revisionsToFinish(this.#d.store.db, user)) {
      if (this.#stopping) return;
      try {
        await ready(user, row.chat);
        await this.#landRevision(user, row.chat, row.id, { from: "finish" });
      } catch (error) {
        this.#d.log.error("A revision whose swipe was added could not be finished; its apply finishes it.", { revision: row.id, chat: row.chat, error: words(error) });
      }
    }
  }

  /** What a revision's run reads by name (`turn:revised`, `turn:lived`), over this lane's reads. */
  revisionViewDeps(): RevisionViewDeps {
    return {
      store: this.#d.store,
      parts: (scope) => loadGuidance(this.#d.files, scope),
      reply: (user, turn) => {
        const run = this.#d.runs.reply(user, turn);
        return run === null ? null : (run.saved ?? run.base + run.reply);
      },
      stretches: (user, chat, turn) => this.#d.harness().sessions.stretches(user, chat, turn),
    };
  }

  /** A turn's reply as saved: as its run kept it, else the swipe of its message whose text it was tied by, read from Lumiverse; null where neither holds it. */
  async #savedText(reads: LumiverseReads, user: string, turn: TurnRow): Promise<string | null> {
    const run = this.#d.runs.reply(user, turn.id);
    if (run !== null) return run.saved ?? run.base + run.reply;
    if (turn.message === null) return null;
    const saved = (await reads.messagesById(turn.chat, [turn.message]))[0];
    return saved?.saves.find((s) => textHash(s.text) === turn.hash)?.text ?? null;
  }

  /**
   * A revision's run ended: its reply lands as `turn.revise.reply` says, or, where it released none, the revision fails with the cause
   * whole and the attempt left open (`#landRevision`, which reads the revision inside the chat's queue and drops the attempt of one
   * discarded meanwhile). The sessions the run spoke to (its `spoke` records, R48) are kept with it. What cannot be recorded fails the
   * revision with why, keeping a swipe it already holds.
   */
  async #revisionEnded(run: Run, id: string, errors: LinesPart | undefined): Promise<void> {
    const { user, chat } = run;
    try {
      const told = [...new Set((await this.#d.kept({ user, chat, session: run.session, turn: run.turn })).flatMap((r) => (r.event.kind === "spoke" && r.event.window !== true && r.event.from === undefined ? [r.event.to] : [])))];
      if (run.released === null || run.reply === "") {
        const e = run.error;
        // The error in the turn-errors part's words, which carry its own words where the line names them; else its own words alone.
        const said = e === null ? "" : replyErrorWords(e, errors);
        const cause = said.trim() !== "" ? said : (e?.detail ?? "");
        await this.#landRevision(user, chat, id, { from: "end", told, failed: cause !== "" ? cause : await turnErrorWords(this.#d.files, { user, chat }, REVISE_LINES.noText, { revision: id, status: run.status }) });
        return;
      }
      const settings = await turnSettings(this.#d.files, { user, chat, session: NO_SESSION }, this.#d.log);
      await this.#landRevision(user, chat, id, { from: "end", told, text: run.reply, how: settings.reviseReply });
    } catch (error) {
      await this.#keepRevision(user, id, "failed", { error: words(error) }, run.reply !== "" ? run.reply : undefined);
      throw error;
    }
  }

  /**
   * A revision's row written as it now stands, its report's parts given over the ones it holds, so that a swipe it holds is never lost
   * by a later write; a discarded one stays discarded (`endRevision`). The row as it now stands.
   */
  #keepRevision(user: string, id: string, status: RevisionRow["status"], patch: Partial<RevisionReport>, text?: string): Promise<RevisionRow | null> {
    return this.#d.writes.run((db) => {
      const held = revisionOf(db, user, id)?.report ?? null;
      const report: RevisionReport = { notApplied: [], rebased: null, told: [], swipe: null, error: null, ...held, ...patch };
      return endRevision(db, user, id, { status, ...(text !== undefined ? { text } : {}), report }, this.#d.clock.now());
    }, "keeping where a revision stands");
  }

  /**
   * A revision's reply put where it goes, inside the chat's queue, so that nothing else of the chat (an apply, a discard, the swipe Lumiverse
   * tells of) acts on it meanwhile. The revision's row is read there, immediately before anything that may add a swipe, and a swipe is
   * asked only for one still running at its run's end (`end`), or one waiting to be pasted or failed with its text (`apply`), that holds
   * no swipe yet and was not discarded. A discarded one has its attempt dropped, and nothing else is done.
   *
   * At `swipe`: where an earlier try's outcome is not on the row (the call itself was cut off), the message is read first for a swipe
   * holding exactly the text, which is taken as the revision's; else the try is kept on the row and the swipe added (`addSwipe`), and the
   * moment Lumiverse answers, the swipe (its message, its place, its date and the stored text's hash) is kept on the row in one write,
   * before anything that can fail. Then the attempt tied by that hash and date, the path compared as an intake compares it, and the
   * revision `applied` with what no longer applies, the stretch rebased and the sessions told. A revision that holds its swipe only
   * finishes this (`finish`, or an apply). Where Lumiverse refuses the swipe, or at `paste`: the revision `paste`, its text kept with
   * the refusal whole where there was one, the attempt tied by the text's hash and no date, so the comparison after his paste finds it.
   * Nothing of the message's earlier swipes, or of the revised attempt, is changed.
   */
  async #landRevision(user: string, chat: string, id: string, landing: Landing): Promise<RevisionRow | Refused> {
    const store = this.#d.store.user(user);
    const refused = async (name: string, fields: Fields = {}): Promise<Refused> => ({ refused: await turnErrorWords(this.#d.files, { user, chat }, name, { revision: id, ...fields }) });
    if (this.#stopping) return await refused("rpe_stopping");
    const intake = this.#queue(user, chat);
    try {
      await intake.turn;
      if (this.#stopping) return await refused("rpe_stopping");
      // A finish at a start never runs beside a turn of the chat: a turn's run lets the queue go once it is held, and the finish's tie and
      // comparison would flip or rebase the path under it. His apply, or the next start, finishes it.
      if (landing.from === "finish" && this.#d.runs.ofChat(user, chat).length > 0) return await refused(REVISE_LINES.running);
      const row = revisionOf(this.#d.store.db, user, id);
      if (row === null) return await refused(REVISE_LINES.none);
      if (row.status === "discarded") {
        await this.#dropAttempt(user, chat, row.turn);
        return await refused(REVISE_LINES.discarded);
      }
      if (row.status === "applied") return await refused(REVISE_LINES.applied);
      let swipe = row.report?.swipe ?? null;
      const told = "told" in landing ? landing.told : (row.report?.told ?? []);
      let refusal: string | null = null;
      // A try whose outcome is not on the row: the swipe it may have added is looked for first, and none is added while more than one may be it.
      let mayAdd = true;
      const tried = swipe === null ? (row.report?.tried ?? null) : null;
      if (tried !== null) {
        const look = await this.#triedSwipe(chat, tried);
        if (this.#stopping) return await refused("rpe_stopping");
        if (look === null) return await refused("no_lumiverse");
        if ("found" in look) {
          swipe = look.found;
          await this.#keepRevision(user, id, row.status, { swipe, tried: null }, look.text);
        } else if ("many" in look) {
          mayAdd = false;
          refusal = (await refused(REVISE_LINES.many, { message: tried.message, count: look.many })).refused;
        }
      }
      if (swipe === null && mayAdd) {
        // At a start, only a swipe already added is finished; one never added waits for his apply. A try that added none is let go.
        if (landing.from === "finish") return (tried !== null ? await this.#keepRevision(user, id, row.status, { tried: null }) : null) ?? row;
        if (landing.from === "end" ? row.status !== "running" : row.status === "running") return await refused(REVISE_LINES.goingOn);
        if ("failed" in landing) return (await this.#keepRevision(user, id, "failed", { told, error: landing.failed })) ?? row;
      }
      const text = "text" in landing ? landing.text : row.text;
      if (swipe === null && text === null) return await refused(REVISE_LINES.noText);
      const message = store.turn(row.revises)?.message ?? null;
      if (swipe === null && mayAdd && text !== null && message !== null && ("how" in landing ? landing.how : "swipe") === "swipe") {
        const reads = this.#d.reads();
        if (reads === null) return await refused("no_lumiverse");
        // The try is kept before it is made: the hash of each swipe the message holds now, by which the swipe it adds is known again
        // should its answer never come.
        const before = (await reads.messagesById(chat, [message]))[0]?.saves ?? [];
        await this.#keepRevision(user, id, row.status, { tried: { message, count: before.length, at: this.#d.clock.now(), hashes: before.map((s) => textHash(s.text)) } }, text);
        let added: LvMessage | null = null;
        try {
          added = await this.#d.addSwipe(user, chat, message, text);
        } catch (error) {
          refusal = words(error);
          // Lumiverse answered that it would not (a 4xx): nothing was added, and nothing is looked for after. Else its answer was lost, and the try stands.
          if (error instanceof LumiverseError && error.status !== null && error.status >= 400 && error.status < 500) await this.#keepRevision(user, id, row.status, { tried: null });
        }
        if (added !== null) {
          // The text as Lumiverse stored it, its content processors run on it: the attempt is that text, tied by its hash and the swipe's date.
          const stored = added.saves[added.swipe] ?? { text, date: added.shown.date };
          swipe = { message, index: added.swipe, date: stored.date, hash: textHash(stored.text) };
          await this.#keepRevision(user, id, row.status, { swipe, tried: null }, stored.text);
        }
      }
      if (swipe !== null) {
        const at = swipe;
        await this.#d.writes.run(() => store.tieTurn(row.turn, { message: at.message, hash: at.hash, date: at.date, status: "done" }), "tying a revision's attempt to its swipe");
        const report = await this.#revisionCompared(user, chat, row);
        return (await this.#keepRevision(user, id, "applied", { notApplied: report?.notApplied ?? [], rebased: report?.rebased ?? null, told, error: null })) ?? row;
      }
      if (message !== null && text !== null) await this.#d.writes.run(() => store.tieTurn(row.turn, { message, hash: textHash(text), date: null, status: "done" }), "tying a revision's attempt to its text");
      await this.#revisionCompared(user, chat, row);
      return (await this.#keepRevision(user, id, "paste", { told, error: refusal }, text ?? undefined)) ?? row;
    } finally {
      intake.done();
      this.#stateChanged(chat);
      this.#project(user, chat);
    }
  }

  /**
   * The chat's path compared now, inside the intake the caller holds: what it found (null where Lumiverse cannot be read). Where the
   * attempt took the revised turn's place at once (a swipe of the newest reply joins the path as it is tied) and the comparison found no
   * flip from it, RPH is told the revised turn left the path, as a swipe's intake tells it of the attempt it replaces.
   */
  async #revisionCompared(user: string, chat: string, row: RevisionRow): Promise<PathReport | null> {
    const reads = this.#d.reads();
    const steps = reads === null ? null : await reads.path(chat);
    if (steps === null) return null;
    const store = this.#d.store.user(user);
    const report = await this.#compare(user, chat, steps, null, null, store.heardCount(chat));
    const flipped = report.swiped?.from === row.revises || report.flipped.some((f) => f.from === row.revises);
    const onPath = new Set(store.line(chat).map((l) => l.turn));
    if (!flipped && onPath.has(row.turn) && !onPath.has(row.revises)) await this.#cancel(user, chat, row.revises);
    return report;
  }

  /** A revision's attempt let go: dropped where it is still open, and RPH told it left the path. Its changes stay in the store. */
  async #dropAttempt(user: string, chat: string, turn: string): Promise<void> {
    const store = this.#d.store.user(user);
    if (store.turn(turn)?.status !== "open") return;
    await this.#d.writes.run(() => store.dropTurn(turn), "dropping a revision's attempt");
    const session = this.#d.runs.record(user, turn)?.session;
    if (session !== undefined) await this.#d.harness().turnLeft({ user, chat, session, turn });
    this.#d.ledger?.turnLeft(user, chat, turn);
  }

  /**
   * After a turn's writes, or a job's for the turn that started it (plan §11): the scene the story record now holds open at the turn
   * decides its session. When another session is in force there than the one the turn played in, that one is closed as the turn's
   * work; and a scene that has no session yet has one opened as the turn's work, starting from the summary of the scene before it. A
   * dropped turn has none; nor has a continue's held turn that joined the turn it extended, whose sessions are that turn's.
   */
  async sessionsAfter(user: string, chat: string, turn: string): Promise<void> {
    const store = this.#d.store.user(user);
    const played = this.#d.runs.record(user, turn)?.session;
    const row = store.turn(turn);
    if (played === undefined || row === null || row.status === "dropped" || row.status === "joined") return;
    const now = this.#sessionAt(user, chat, turn, [turn]);
    if (now.session?.id === played) return;
    const sessions = this.#d.harness().sessions;
    await this.#d.writes.run(() => store.closeSession(played, turn), "closing the session of a scene that ended");
    await sessions.close({ user, chat, session: played, turn });
    if (now.session !== null || now.scene === "") return;
    const opened = await this.#d.writes.run(() => store.openSession({ chat, scene: now.scene, turn }), "opening the session of a scene that began");
    await sessions.open({ user, chat, session: opened.id, turn }, now.summary === null ? {} : { summary: now.summary });
  }

  /**
   * The session in force at a turn (plan §11): the one the story record's open scene has on the turn's line (`sceneSession`). Where no
   * session opened on that line is for the scene, the first that a turn of `on` played in and that is the chat's, for the same scene. A
   * session opened at a turn's start (the chat's first, or the first after a scene ended with none open) is that place's, not that
   * attempt's: a swipe of the turn is a branch of the same session file, and the turns after it follow it there, so an earlier attempt
   * shown again finds in that file what followed the attempt it replaces.
   */
  #sessionAt(user: string, chat: string, turn: string, on: readonly (string | null)[]): SceneSession {
    const at = sceneSession(this.#d.store, user, chat, turn);
    if (at.session !== null) return at;
    const store = this.#d.store.user(user);
    for (const t of on) {
      const played = t === null ? undefined : this.#d.runs.record(user, t)?.session;
      const session = played === undefined ? null : store.session(played);
      if (session !== null && session.chat === chat && session.scene === at.scene) return { ...at, session: { ...session, closedBy: null } };
    }
    return at;
  }

  /**
   * The session a run that goes on with a turn plays in (a continue, a Settle now): the one the turn's first run played in, which holds
   * the turn's own work, even where that turn then moved the story to a new scene and opened its session as its work (plan §10.10
   * "Continue", §11). For a turn no run of RPE's played in this chat (one a migration carried, one a branch shares), the one in force at it.
   */
  #goingOn(user: string, chat: string, turn: string): SceneSession {
    const at = this.#sessionAt(user, chat, turn, [turn]);
    const first = this.#d.runs.ofTurn(user, turn)[0]?.session;
    const played = first === undefined ? null : this.#d.store.user(user).session(first);
    return played !== null && played.chat === chat ? { ...at, session: played } : at;
  }

  /**
   * A session opened for a turn, begun in RPH: as the session in force at the branch point stood there, forked, for a branch's first
   * turn (`#forkFrom`, plan §10.10 "Branch": sessions start as they stood at that point); else from the summary of the scene before. A
   * fork that cannot be made is logged, and the session is begun as any other is.
   */
  async #begin(scope: Scope & { turn: string }, turn: TurnRow, inForce: SceneSession): Promise<void> {
    const sessions = this.#d.harness().sessions;
    const from = this.#forkFrom(scope.user, scope.chat, turn, inForce.scene);
    if (from !== null) {
      try {
        await sessions.fork(from, { user: scope.user, chat: scope.chat, session: scope.session });
        return;
      } catch (error) {
        this.#d.log.error("A branch's session could not be begun as it stood at the branch point; it is begun from the scene's summary.", { turn: scope.turn, error: words(error) });
      }
    }
    await sessions.open(scope, inForce.summary === null ? {} : { summary: inForce.summary });
  }

  /**
   * Where a branch's first turn forks its session from: for a turn that follows a turn of the chat the branch was made from, the session
   * in force at that turn there, where that turn played in it and it is for the scene in force here. Null for any other turn, and for
   * one that follows a turn no run of RPE's played (a migrated one).
   */
  #forkFrom(user: string, chat: string, turn: TurnRow, scene: string): (Scope & { turn: string }) | null {
    const parent = turn.parent === null ? null : this.#d.store.user(user).turn(turn.parent);
    if (parent === null || parent.chat === chat) return null;
    const there = sceneSession(this.#d.store, user, parent.chat, parent.id).session;
    if (there === null || there.scene !== scene || !this.#d.runs.ofTurn(user, parent.id).some((r) => r.session === there.id)) return null;
    return { user, chat: parent.chat, session: there.id, turn: parent.id };
  }

  // ---------------------------------------------------------------- intake

  /**
   * The chat's turn to take a request in: `turn` resolves once the intake before it has held its run or ended, and `done` lets the
   * next one go on. `waiting` says whether another intake of the chat goes on.
   */
  #queue(user: string, chat: string): { waiting: boolean; turn: Promise<void>; done: () => void; current(): boolean } {
    const key = `${user}\u0000${chat}`;
    const before = this.#intakes.get(key);
    const mine = Promise.withResolvers<void>();
    const tail = (before ?? Promise.resolve()).then(() => mine.promise);
    this.#intakes.set(key, tail);
    void tail.then(() => {
      if (this.#intakes.get(key) === tail) this.#intakes.delete(key);
    });
    return { current: () => this.#intakes.get(key) === tail, waiting: before !== undefined, turn: before ?? Promise.resolve(), done: () => mine.resolve() };
  }

  /**
   * The chat's generations whose end was not recorded (plan §10.8, §10.10): one that ended unheard, and one RPE stopped during, whose
   * run is given its end now, as failed. Each is then tied to what Lumiverse saved, as its end would have tied it, or dropped. One that
   * cannot be recorded now is logged, and the next intake finds it again. What else the comparison with the messages the store holds
   * finds (a message gone, edited, inserted, or the chat deleted) is taken as Lumiverse's own telling of it would be, before the path
   * is compared.
   */
  async #catchUp(reads: LumiverseReads, user: string, chat: string): Promise<void> {
    await this.settled();
    const awaiting = this.#d.runs.unsettled(user, chat);
    if (awaiting.length === 0) return;
    const left = awaiting.filter((r) => r.status === "running");
    if (left.length > 0) {
      const stopped: ReplyError = { code: "failed", detail: await turnErrorWords(this.#d.files, { user, chat }, "stopped_mid_run") };
      await this.#d.writes.run((db) => left.forEach((r) => this.#interrupt(db, { ...r, status: "failed", ended: r.ended ?? this.#d.clock.now(), error: stopped })), "ending the runs RPE stopped during");
      this.#stateChanged(chat);
    }
    const path = this.#d.store.user(user).path(chat);
    const messages = path.map((e) => ({ id: e.message, hash: e.hash, hidden: e.hidden }));
    const at = new Map<string, string | null>();
    for (const r of awaiting) at.set(r.id, r.target ?? (r.kind === "continue" ? await this.#continuedOn(reads, chat, r, path) : null));
    const found = await reconcile(reads, { chat, messages, awaiting: awaiting.map((r) => ({ generation: r.generation ?? "", message: at.get(r.id) ?? null })) });
    for (const change of found) {
      if (change.kind !== "generation-ended") {
        this.changed(change);
        continue;
      }
      await this.#ended(user, change).catch((error: unknown) => this.#d.log.error("A generation's end could not be recorded; the chat's next turn looks again.", { chat, generation: change.generation, error: words(error) }));
    }
    await this.settled();
  }

  /**
   * Where a continue whose tag named no message went, its end missed (plan §10.8, R-192): Lumiverse continued the chat's last message
   * that is not the player's, or, where its caller named one of the player's, saved a new one. Neither is guessed: it is the newest of
   * the messages that are not the player's, from the newest reply RPE held on, whose swipe the generation wrote ends with what the run
   * released. Null where none does (it released nothing, or nothing of it was saved): its held turn is then dropped as an attempt.
   */
  async #continuedOn(reads: LumiverseReads, chat: string, run: RunRecord, path: readonly { message: string; user: boolean }[]): Promise<string | null> {
    if (run.reply === "") return null;
    const steps = await reads.path(chat);
    if (steps === null) return null;
    const newestReply = path.findLast((e) => !e.user)?.message ?? null;
    const known = new Set(path.map((e) => e.message));
    const candidates = steps.flatMap((s) => (s.role !== "user" && (s.id === newestReply || !known.has(s.id)) ? [s.id] : []));
    if (candidates.length === 0) return null;
    const read = new Map((await reads.messagesById(chat, candidates)).map((m) => [m.id, m]));
    for (const id of candidates.toReversed()) {
      const m = read.get(id);
      const written = m === undefined ? null : writtenOf(run, m);
      if (written != null && written.text.endsWith(run.reply)) return id;
    }
    return null;
  }

  /**
   * Turns that left the path since it was last compared: their work is cancelled (plan §10.9 "This work belongs to its turn"). The
   * attempt a swipe or regenerate replaces (`replacing`, the turn the path held at its message) is among them, with any run still
   * writing to that message. Then each earlier attempt a flipped swipe shows again, on the newest reply or an earlier one: RPH is told
   * it is on the path again in their place, so the session carries its work (plan §6.3, §11). The turn a request goes on with (`keep`) is
   * never among them: a regenerate that goes on with it writes its message again.
   */
  async #left(user: string, chat: string, report: PathReport, replaced: string | null, replacing: string | null, keep: string | null = null): Promise<void> {
    const gone = new Set<string>();
    for (const g of report.gone) if (g.turn !== null) gone.add(g.turn);
    if (report.swiped !== null && report.swiped.from !== null) gone.add(report.swiped.from);
    for (const f of report.flipped) if (f.from !== null) gone.add(f.from);
    if (replacing !== null) gone.add(replacing);
    if (replaced !== null) for (const r of this.#d.runs.ofChat(user, chat)) if (r.target === replaced) gone.add(r.turn);
    if (keep !== null) gone.delete(keep);
    // Turns whose deleted message was heard of were cancelled then, and RPH told: it is told once.
    const chatKey = `${user}\u0000${chat}`;
    const told = this.#deletedTold.get(chatKey);
    this.#deletedTold.delete(chatKey);
    await Promise.all([...gone].filter((turn) => told?.has(turn) !== true).map((turn) => this.#cancel(user, chat, turn)));
    const shown = [report.swiped?.to ?? null, ...report.flipped.map((f) => f.to)].filter((turn): turn is string => turn !== null);
    // RPH is told of each in the session it played in; a turn a migration carried played in none, and RPH has nothing of it.
    for (const turn of shown) {
      const session = this.#d.runs.record(user, turn)?.session;
      if (session !== undefined && session !== CARRIED_SESSION) await this.#d.harness().turnShown({ user, chat, session, turn });
    }
  }

  /**
   * The chat's path compared with the turn tree (plan §6.3). The message a reply is being written to (`writing`) is the turn at hand,
   * not yet a reply, and is left out; the message a swipe or a regenerate writes a new swipe of (`replaced`) is compared as it showed
   * before, held by the attempt being replaced: its empty new swipe, which may bear the same date, is no edit of that attempt. What the
   * comparison found is kept with the chat in the same write, under the turn then at the head of its path (`since.ts`): should the
   * intake end before the harness takes its request, the next turn is told it. A message of the player's he edited since RPE last read
   * it, or one that now stands on the path where RPE held none, marks every turn after it (plan §10.10, R-25); a reply whose text now
   * differs from what was saved when its turn was tied marks that turn edited, with the message (plan §6.3). Then the turns that left
   * the path are told (`#left`), but the turn a request goes on with (`keep`). What the comparison found is given back.
   */
  async #compare(user: string, chat: string, steps: readonly LvStep[], writing: string | null, replaced: string | null, heardUpTo: number, keep: string | null = null): Promise<PathReport> {
    const store = this.#d.store.user(user);
    // The path as RPE last held it, for the player's own edits since (the store's comparison is of replies), and for the replies no turn
    // is tied to that it held already.
    const was = store.path(chat);
    const before = replaced === null ? undefined : was.find((e) => e.message === replaced);
    const shown: ShownMessage[] = steps
      .filter((s) => s.id !== writing)
      .map((s) => (s.id === replaced && before !== undefined ? { id: s.id, user: false, hash: before.hash, date: before.date, hidden: s.hidden } : { id: s.id, user: s.role !== "assistant", hash: s.shown.hash, date: s.shown.date, hidden: s.hidden }));
    // A reply whose date ties one of its turns' while its text differs may be another swipe rather than an edit (§6.3 l.617): its swipes,
    // each with its saved text's hash and date, are read now, before the write, for the comparison to ask (`sync`'s `swipesOf`).
    const ties = shown.filter((s) => !s.user && store.swipes(chat, s.id).some((t) => t.date === s.date && t.hash !== s.hash));
    const read = ties.length === 0 ? [] : ((await this.#d.reads()?.messagesById(chat, ties.map((s) => s.id))) ?? []);
    const swipes = new Map(read.map((m) => [m.id, m.saves.map((save) => ({ hash: textHash(save.text), date: save.date }))]));
    const report = await this.#d.writes.run((db) => {
      const compared = store.sync(chat, shown, heardUpTo, (message) => swipes.get(message) ?? null);
      const path = store.path(chat);
      const head = path.findLast((e) => e.turn !== null)?.turn ?? null;
      const found = foundItems(compared, was, steps, this.#d.since.stoppedBefore(user, chat));
      this.#d.since.keep(db, user, chat, head, found, this.#d.store.now());
      // His edits since RPE last read them, and his messages the store reports inserted before a played turn, mark every turn after them.
      const marking: { message: string; kind: "edited-message" | "inserted-message" }[] = [
        ...found.flatMap((f) => (f.kind === "player_edited" ? [{ message: f.message, kind: "edited-message" as const }] : [])),
        ...found.flatMap((f) => (f.kind === "player_inserted" ? [{ message: f.message, kind: "inserted-message" as const }] : [])),
      ];
      for (const m of marking) {
        const at = path.findIndex((e) => e.message === m.message);
        if (at >= 0) this.#d.marks.set(db, user, path.slice(at + 1).flatMap((e) => (e.turn === null ? [] : [e.turn])), m.kind, this.#d.clock.now(), m.message);
      }
      // A reply edited since its turn was tied: the turn is flagged edited where the difference is found (plan §6.3).
      for (const e of compared.edited) this.#d.marks.set(db, user, [e.turn], "edited-reply", this.#d.clock.now(), e.message);
      return compared;
    }, "comparing the chat's path with its turns");
    await this.#left(user, chat, report, replaced, before?.turn ?? null, keep);
    return report;
  }

  /**
   * A turn off the chat's path: its run, if it goes on, stopped, and RPH told. A turn a branch shares with the chat it was made from
   * is that chat's (plan §6.3, shared, not copied): a swipe, a regenerate or a deletion in the branch takes it off the branch's path
   * alone, so its run and its jobs are left to that chat, and RPH is told nothing of it. A turn kept to go on with is let go with it.
   */
  async #cancel(user: string, chat: string, turn: string): Promise<void> {
    if (this.#d.store.user(user).turn(turn)?.chat !== chat) return;
    this.#heldWholeRest.delete(`${user}\0${turn}`);
    const run = this.#d.runs.running(user, turn);
    if (run !== undefined) run.stop.abort(new Error(await turnErrorWords(this.#d.files, { user, chat }, "left_path")));
    // RPH is told in the session the turn played in before `live.stopTurn`, so jobs tagged with the
    // displaced turn (including off-stage tables) end as `off-path` (`by: "engine", reason: "off-path"`)
    // rather than user-cancelled; `live.stopTurn` then stops any remaining standing/owed stretches tagged
    // with the displaced turn (`4.59 (d)`, `4.75 (c)`). A turn a migration carried played in no session,
    // and RPH has nothing of it.
    const session = run?.session ?? this.#d.runs.record(user, turn)?.session;
    if (session !== undefined && session !== CARRIED_SESSION) await this.#d.harness().turnLeft({ user, chat, session, turn });
    await this.#d.harness().live.stopTurn(user, chat, turn).catch((error: unknown) =>
      this.#d.log.warn("RPH could not stop every piece of a turn that left the path.", { turn, chat, error: words(error) }),
    );
    this.#d.ledger?.turnLeft(user, chat, turn);
    await run?.over;
    await this.#unhalt(user, chat, turn);
  }

  /**
   * The previous turn's run: a new turn waits for it, up to the limit where one is set (none by default: until it ends), with a
   * progress line, then stops it where it stands. Gives the runs that were still going at the limit, so the Author can be told; null
   * when Lumiverse stopped this request during the wait, which then leaves the previous run going.
   */
  async #previous(user: string, chat: string, settings: TurnSettings, progress: LinesPart | undefined, out: ReplyStream, signal: AbortSignal, excludeTurn: string | null = null): Promise<RunRecord[] | null> {
    return previousRunWait({
      user,
      chat,
      excludeTurn,
      before: this.#d.runs.ofChat(user, chat).filter((r) => r.turn !== excludeTurn),
      live: this.#d.harness().live,
      clock: this.#d.clock,
      previousRunMs: settings.previousRunMs,
      progressLine: progress?.line("waiting_previous"),
      out,
      signal,
      isReleased: (turn) => this.#d.runs.ofTurn(user, turn).some((r) => r.released !== null || r.status === "released"),
      limitError: async () => new Error(await turnErrorWords(this.#d.files, { user, chat }, "previous_run_limit")),
    });
  }

  /**
   * The turn tied to a message, for a continue of it, with the node the chat's path holds it at; null when none is (a continue of a
   * reply made without RPE begins a turn of its own).
   */
  #tiedTo(user: string, chat: string, message: string): { turn: TurnRow; node: string | null } | null {
    const store = this.#d.store.user(user);
    const entry = store.path(chat).find((e) => e.message === message);
    const turn = entry === undefined || entry.turn === null ? null : store.turn(entry.turn);
    return entry === undefined || turn === null ? null : { turn, node: entry.node };
  }

  /**
   * The earlier attempts at a message a swipe or regenerate writes again (every attempt but `now`, the turn writing it), oldest first: each
   * one's reply as kept, its intent record, and what he said with the attempt that replaced it (the next one, or `now`).
   */
  #attempts(user: string, chat: string, message: string, now: string): Attempt[] {
    const earlier = this.#d.store
      .user(user)
      .swipes(chat, message)
      .filter((t) => t.id !== now);
    return earlier.map((t, i) => {
      const run = this.#d.runs.reply(user, t.id);
      return { turn: t.id, intent: t.intent, reply: run === null ? null : (run.saved ?? run.base + run.reply), feedback: this.#saidWith(user, earlier[i + 1]?.id ?? now) };
    });
  }

  /**
   * What he said with an attempt that replaced another: the composer's swipe mode and his words kept with it, and the feedback kept with
   * it from Lumiverse's regenerate dialog (as told apart at its start, or as the breakdown corrected it after its reply).
   */
  #saidWith(user: string, turn: string): AttemptFeedback {
    const swipe = this.#d.requests.ofTurn(user, turn, null).find((r) => r.kind === "swipe");
    const asked = swipe === undefined ? null : (swipe.asked as ComposerAsk);
    const typed = this.#feedbackOf(user, turn);
    return {
      mode: asked?.choice ?? null,
      words: asked?.words ?? null,
      typed: typed?.found === "separated" ? typed.text : null,
      unseparated: typed?.found === "unseparated" ? { position: typed.position } : null,
    };
  }

  /** The feedback from Lumiverse's regenerate dialog kept with a turn, the newest word on it; null where none was kept. */
  #feedbackOf(user: string, turn: string): Feedback | null {
    const row = this.#d.store.db.query<{ body: string }, [string, string, string]>("SELECT body FROM turn_told WHERE user = ? AND turn = ? AND kind = ? ORDER BY id DESC LIMIT 1").get(user, turn, FEEDBACK_TOLD);
    return row === null ? null : (JSON.parse(row.body) as Feedback);
  }

  /**
   * The briefing's blocks (plan §10.2 block 4): the turn's facts, the lore map, the world state, the cast's views of those on stage,
   * the story so far and the story brief, each laid out by its part and measured by the chat's settings; and what the lead is not given,
   * of its prompt (`at.notGiven`) and of these blocks, told by the notices part. For the turn's folder and its row, the ids of the
   * entries the lore map names, the entries that activated as the lore map read them, the lore the scene's prompts have held as this
   * turn finds it (null for a run given no prompt), and the story time the turn's facts give, as the world's clock reads (null where
   * the chat keeps none); and for the run, what the lead was not given.
   */
  /**
   * Called when RPH's `TurnEvents.settled` fires once every piece tagged with `turn` (including
   * post-release standing lead close and owed lane work) has ended (`4.57 (a)`): brings scene
   * sessions up to date, flushes the turn ledger, and drops the turn's in-memory start snapshot.
   */
  async settledTurn(user: string, chat: string, turn: string): Promise<void> {
    this.#d.starts?.delete(user, turn);
    try {
      await this.sessionsAfter(user, chat, turn);
    } catch (error) {
      this.#d.log.error("The sessions of a settled turn's scene could not be brought up to date.", { turn, error: words(error) });
    }
    try {
      await this.#d.ledger?.settled();
    } catch (error) {
      this.#d.log.error("A settled turn's ledger could not be flushed.", { turn, error: words(error) });
    }
  }

  /**
   * Whether the lead definition for this scope is a whole-file legacy definition, a standing session,
   * and whether it asks for the legacy briefing. Fast-paths whole-file leads without listing all 20
   * definitions when no layer holds a folder for `lead`, avoiding intake latency on legacy chats.
   */
  async #leadKind(scope: Scope, lead: string): Promise<{ wholeFile: boolean; standing: boolean; wantsBriefing: boolean }> {
    try {
      const layers = await this.#d.files.layers(scope);
      const probes = layers.flatMap((layer) => {
        const folder = layer.folders.agents;
        if (folder === undefined) return [];
        const base = `${layer.mount}${folder}/${lead}`;
        return [`${base}/agent.yml`, `${base}/system-prompt.md`, `${base}/identity.md`];
      });
      const checks = await Promise.all(probes.map((path) => this.#d.files.read(scope, path).catch(() => ({ status: "missing" as const }))));
      if (!checks.some((r) => r.status === "read")) {
        return { wholeFile: true, standing: false, wantsBriefing: true };
      }
    } catch {
      // Fall through to full definition list on any probe error.
    }
    const defs = await this.#d.harness().definitions.list(scope).catch(() => []);
    const def = defs.find((d) => d.name === lead);
    const wholeFile = def === undefined || isWholeFileDefinition(def);
    return { wholeFile, standing: def?.standing === true, wantsBriefing: wholeFile || (def?.given.includes("briefing") ?? false) };
  }

  /**
   * Reads earlier-build carried text from the scene session before a standing lead's very first stretch (`4.57 (d)`)
   * and writes the chat-scoped shared window `<lead>/carried` before `Harness.answer` begins so RPH's window index
   * sees the lead's membership immediately when the Author calls `window({ open: [...] })`.
   */
  async #carriedForFirstStanding(scope: Scope, lead: string): Promise<{ text: string; window: string } | undefined> {
    if (scope.session === "") return undefined;
    const standing = await this.#d.harness().sessions.standing(scope.user, scope.chat).catch(() => []);
    const existing = standing.find((s) => s.definition === lead && s.plays === undefined);
    if (existing !== undefined && existing.stretches > 0) return undefined;
    const text = await this.#d.harness().sessions.carried(scope, "continuing").catch(() => "");
    if (text.trim() === "") return undefined;
    const window = await prepareCarriedWindow(this.#d.files, scope, { definition: lead, key: lead }, text, this.#d.clock.now());
    return window === null ? undefined : { text, window };
  }

  /** Builds a `TurnStartSnapshot` for `turn:start` from intake's own reads without re-reading Lumiverse. */
  #buildStartSnapshot(
    input: {
      kind: TurnKind;
      settle?: boolean;
      speaker: string | null;
      messageRef: string | null;
      storyTime: string | null;
      parent: string | null;
      workflowAsked: string | null;
      press: string | null;
      regenerateWords: string | null;
      asked: readonly string[];
      prefill?: string;
      messages: readonly PromptMessage[];
      layout?: RawLayout;
      playerMessage?: string | null;
      chatMessages?: number;
      since: readonly SinceItem[];
      ended: readonly EndedWork[];
      situations: readonly string[];
      leftOut: readonly HistoryRange[];
      charsPerToken: number;
      loreMap: TurnLoreMap | null;
      scene: SceneKept | null;
      heldLoreTexts: readonly string[];
      carriedText?: string;
      carriedWindow?: string;
    },
    user: string,
  ): TurnStartSnapshot {
    const lastUserIdx = lastHistoryMessageIndex(input.messages, input.layout, "user");
    const promptPlayerMsg = lastUserIdx >= 0 ? promptMessageText(input.messages[lastUserIdx] as PromptMessage).trim() : null;
    const playerMsg =
      input.playerMessage !== undefined
        ? (input.playerMessage !== null && input.playerMessage.trim() !== "" ? input.playerMessage.trim() : null)
        : promptPlayerMsg;
    const limit = lastUserIdx >= 0 ? lastUserIdx : input.messages.length;
    const lastAssistantIdx = lastHistoryMessageIndex(input.messages, input.layout, "assistant", limit);
    let promptLastReply: string | null =
      lastAssistantIdx >= 0 ? promptMessageText(input.messages[lastAssistantIdx] as PromptMessage).trim() : null;
    if (promptLastReply === "") promptLastReply = null;
    let lastReply = promptLastReply;
    if (lastReply === null && input.parent !== null) {
      const parentRun = this.#d.runs.ofTurn(user, input.parent).findLast((r) => r.kind !== "settle" && r.released !== null);
      if (parentRun !== undefined) {
        const saved = (parentRun.saved ?? parentRun.base + parentRun.reply).trim();
        if (saved !== "") lastReply = saved;
      }
    }
    return {
      kind: input.kind,
      ...(input.settle === true ? { settle: true } : {}),
      speaker: input.speaker,
      messageRef: input.messageRef,
      storyTime: input.storyTime,
      parent: input.parent,
      workflowAsked: input.workflowAsked,
      press: input.press,
      regenerateWords: input.regenerateWords,
      asked: input.asked,
      ...(input.prefill !== undefined ? { prefill: input.prefill } : {}),
      message: playerMsg !== "" ? playerMsg : null,
      lastReply,
      since: input.since,
      ended: input.ended,
      situations: input.situations,
      promptTokens: Math.ceil(promptChars(input.messages) / input.charsPerToken),
      chatBeforeMessages: leftOutMessages(input.leftOut),
      ...(input.chatMessages !== undefined ? { chatMessages: input.chatMessages } : {}),
      loreMap: input.loreMap,
      scene: input.scene,
      heldLoreTexts: input.heldLoreTexts,
      ...(input.carriedText !== undefined ? { carriedText: input.carriedText } : {}),
      ...(input.carriedWindow !== undefined ? { carriedWindow: input.carriedWindow } : {}),
    };
  }

  async #briefing(
    reads: LumiverseReads,
    guidance: Guidance,
    scope: Scope & { turn: string },
    at: BriefingFor,
    steps: readonly LvStep[],
    settings: TurnSettings,
    leadKind: { wholeFile: boolean; standing: boolean; wantsBriefing: boolean } = { wholeFile: true, standing: false, wantsBriefing: true },
  ): Promise<{ blocks: ContextBlock[]; loreMap: string[]; loreMapText?: string; loreMapRaw: TurnLoreMap; activated: ActivatedRead[]; scene: SceneKept | null; storyTime: number | null; storyTimeText: string | null; notGiven: NotGiven[] }> {
    const blocks: ContextBlock[] = [];
    const failed: NotGiven[] = [];
    const [factsPart, mapPart] = leadKind.wantsBriefing
      ? await Promise.all([guidance.part(PARTS.turnFacts), guidance.part(PARTS.loreMap)])
      : [undefined, await guidance.part(PARTS.loreMap)];
    const time = await this.#storyTime(scope.user, scope.chat, scope.turn);
    if (leadKind.wantsBriefing && factsPart?.format === "template") {
      const facts = factsPart.render({ kind: at.kind, ...(at.kind === "settle" ? { settle: true } : {}), ...(at.speaker !== null ? { speaker: at.speaker } : {}), ...(at.message !== null ? { message: at.message } : {}), ...(time !== null ? { story_time: time.text } : {}) }).text;
      if (facts.trim() !== "") blocks.push({ name: BLOCKS.turnFacts, text: facts.trimEnd() });
    }
    // The world's own keys are looked for in what Lumiverse scans of the chat for lore, by the user's own scan settings (`scan.ts`):
    // the visible messages but the one being written, the latest of them to the scan depth, the markup hidden from its scan blanked.
    // Each is given by its marks on the path: the lore keeps what it found in a message at its marks, and reads by id only the
    // messages new or changed since. A chat with no world has no keys of its own to look for, so nothing is read for it.
    const world = this.#d.store.user(scope.user).chat(scope.chat)?.revision ?? null;
    const scan = world === null ? null : scanSettingsOf((await reads.setting(SCAN_SETTING))?.value);
    const writing = new Set(at.writing === null ? [] : [at.writing]);
    const scanned = scan === null ? [] : scannedSteps(steps, writing, scan.depth);
    const read = await this.#d.loreIndex.loreMap({
      user: scope.user,
      chat: scope.chat,
      turn: scope.turn,
      messages: scanned.map((s) => ({ id: s.id, mark: scanMark(s) })),
      texts: async (ids) => new Map((await reads.messagesById(scope.chat, ids)).map((m) => [m.id, maskWorldInfoScanExclusions(m.text)] as const)),
      ...(scan !== null ? { matching: scan.matching } : {}),
      // Every line of the map says the size of what it names (plan 3.2 §7.1), counted as every budget of the turn is.
      tokens: tokenCount(settings.charsPerToken),
    });
    // How each entry stands against the turn before, and what its lead did with it (plan 3.2 §6.1): the map's lines say it, and the scene's list keeps it.
    const { map, scene } = at.held === null ? { map: read, scene: null } : await this.#sceneLore(scope, at.held, read, settings, leadKind.wholeFile);
    if (!leadKind.wantsBriefing) {
      // Standing folder leads receive `turn:start` instead of the legacy briefing blocks (`4.57 (b)-(c)`):
      // never lay world state whole, story so far, story brief, or the full lore map into `TurnRequest.briefing`,
      // while still rendering `loreMapText` for the turn folder (`active-wi-content.md`).
      const laidMap = mapPart?.format === "template" ? mapPart.render({ ...loreMapFields(map, await loreLines(guidance)) }).text.trimEnd() : "";
      return {
        blocks: [],
        loreMap: [...new Set([...map.inPrompt, ...map.world, ...(map.bound ?? [])].map((line) => line.id))],
        ...(laidMap !== "" ? { loreMapText: laidMap } : {}),
        loreMapRaw: map,
        activated: map.activated,
        scene,
        storyTime: time?.clock ?? null,
        storyTimeText: time?.text ?? null,
        notGiven: [...at.notGiven],
      };
    }
    if (mapPart?.format === "template") {
      const laid = mapPart.render({ ...loreMapFields(map, await loreLines(guidance)) }).text;
      if (laid.trim() !== "") blocks.push({ name: BLOCKS.loreMap, text: laid.trimEnd() });
    }
    // The world state (plan §6.9), compiled by the store and worded by the layout file in force for the chat, read whole, with each
    // place's map worded by the map's lines in force. A world state that cannot be compiled is told in this briefing in its place, and
    // the log says why.
    const statePart = await guidance.part(PARTS.worldState);
    const layout = statePart === undefined ? null : await this.#d.files.read(scope, statePart.source.path);
    if (layout?.status === "read") {
      const maps = mapView(await mapWording(guidanceTexts(this.#d.files, scope, this.#d.log)), settings.map);
      try {
        // Counted at the model layer's ratio, as every budget of the turn is: never a figure of the world state's own. A grid's drawn layer
        // the session was given already is left out; what this block printed is kept for the session's next turn.
        const drawnGiven = await this.#drawnGiven(scope, settings.lead, maps);
        const u = this.#d.store.user(scope.user);
        // A place shown in full carries its base's lines (`src/places`): its features, access and what the story changed of it; with the
        // chat's tidy-up on, the holds that cannot be, each with the fix the tidy-up would make: listed, never applied (R-173).
        // Pure reads run together inside `Store.afar` with read-local `times` / `missedCache` projections so retries cannot thrash or mix
        // stale state; keeping rendered values stays outside the retryable read so it runs once.
        const times = new Map<string, string | null>();
        const missedCache = new Map<string, Set<number>>();
        let timesMark: string | null = null;
        let renderedFields: JsonObject | null = null;
        const state = await this.#d.store.afar(() => {
          const mark = u.stateKey(scope.chat, scope.turn);
          if (mark !== timesMark) {
            times.clear();
            timesMark = mark;
          }
          renderedFields = null;
          const given = u.stateAt(scope.turn).state;
          const { placeLines, holds } = worldStateBeside(this.#d.store, scope.user, scope.chat, scope.turn, settings, given, times, missedCache);
          return worldState(u, {
            chat: scope.chat,
            turn: scope.turn,
            layout: layout.text,
            map: maps,
            drawnGiven,
            placeLines,
            holds,
            due: this.#d.due,
            settings: settings.worldState,
            charsPerToken: settings.charsPerToken,
            rendered: (fields) => {
              renderedFields = fields;
            },
          });
        });
        // The values the layout was rendered with are kept as the part's last fields (the Prompts preview reads them there).
        if (renderedFields !== null) {
          this.#track(this.#d.harness().parts.keep(scope, "prompt", PARTS.worldState, renderedFields).catch((error: unknown) => this.#d.log.warn("The world state's rendered values could not be kept.", { turn: scope.turn, error: words(error) })));
        }
        this.#drawnAfter.set(`${scope.user}\n${scope.turn}`, { ...drawnGiven, ...state.drawnShown });
        if (state.text.trim() !== "") blocks.push({ name: BLOCKS.worldState, text: state.text.trimEnd() });
      } catch (error) {
        this.#d.log.error("The world state could not be compiled for this turn's briefing.", { turn: scope.turn, error: words(error) });
        failed.push({ what: "world-state", error: words(error) });
      }
    }
    // The cast's views of the characters on stage (plan §7.1, §15.2): which views, of which castings, is what the briefing's header names
    // (`on_stage_views`), each character's laid out by its part, one after another in the order named. Nobody is on stage where the story
    // record holds no scene open at the turn. Views that cannot be read are told in this briefing in their place, and the log says why.
    const said = (await guidance.part(PARTS.briefing))?.header[ON_STAGE_VIEWS];
    const named = Array.isArray(said) ? said.flatMap((name) => (typeof name === "string" && name.trim() !== "" ? [name.trim()] : [])) : [];
    const stage = named.length === 0 ? null : await this.#d.store.afar(() => stageAt(this.#d.store, scope.user, scope.chat, scope.turn));
    if (stage !== null && stage.who.length > 0) {
      try {
        const input = { store: this.#d.store, user: scope.user, chat: scope.chat, turn: scope.turn, present: stage.who, sources: this.#d.sources, ...(this.#d.search !== undefined ? { search: this.#d.search } : {}), layouts: await castLayouts(guidance, named), tokens: tokenCount(settings.charsPerToken), settings: settings.cast };
        const views = await castPresentViews(named, { ...input, cues: stageCues(stage) });
        const text = views.flatMap((view) => (view.text.trim() === "" ? [] : [view.text.trimEnd()])).join("\n\n");
        if (text !== "") blocks.push({ name: BLOCKS.onStage, text });
      } catch (error) {
        this.#d.log.error("The cast's views of those on stage could not be read for this turn's briefing.", { turn: scope.turn, error: words(error) });
        failed.push({ what: "on-stage", error: words(error) });
      }
    }
    // The story so far, for the history before the first message the prompt holds (the window cut it, or, where agents may read hidden
    // messages, he hid it: `firstHeld`), and the story brief (plan §8.1): drawn from the story record as this turn's path holds it, each
    // laid out by its part.
    const point = { store: this.#d.store, user: scope.user, chat: scope.chat, turn: scope.turn };
    const [soFarPart, briefPart] = await Promise.all([guidance.part(PARTS.storySoFar), guidance.part(PARTS.storyBrief)]);
    if (leadKind.wholeFile && soFarPart?.format === "template") {
      const kept = at.keep === null ? 0 : steps.findIndex((s) => s.id === at.keep);
      const held = kept < 0 ? kept : firstHeld(withRpeMarks(steps, this.#d.hide.rpeHidden(scope.user, scope.chat)), kept, settings.hiddenReadable);
      const keptFrom = held > 0 ? held : null;
      const soFar =
        keptFrom === null
          ? null
          : await this.#d.store.afar(() => storySoFar({ record: storyRecordParts(point), keptFrom, settings: settings.storySoFar, tokens: tokenCount(settings.charsPerToken), layout: soFarPart }));
      if (soFar !== null && soFar.text.trim() !== "") blocks.push({ name: BLOCKS.storySoFar, text: soFar.text.trimEnd() });
    }
    if (briefPart?.format === "template") {
      // Its arcs are the principals' among those on stage as the turn reads them (R-56).
      const brief = await this.#d.store.afar(() => {
        const onStage = stageAt(this.#d.store, scope.user, scope.chat, scope.turn)?.who;
        return storyBrief({ ...point, ...(onStage !== undefined ? { stage: onStage } : {}), layout: briefPart });
      });
      if (brief.text.trim() !== "") blocks.push({ name: BLOCKS.storyBrief, text: brief.text });
    }
    // What the lead is not given (plan §4.2 "A prompt with pictures", Y6): of its prompt, and of this briefing, each told by its line of
    // the notices part, and kept on the run.
    const notGiven = [...at.notGiven, ...failed];
    const notices = lines(await guidance.part(PARTS.notices));
    const told = notGivenText(notGiven, notices);
    if (told !== "") blocks.push({ name: BLOCKS.notGiven, text: told });
    // What the receipt found of the prompt that is not as the chat application listed it (R-103), each told by its line.
    const cut = cutText(at.cut, notices);
    if (cut !== "") blocks.push({ name: BLOCKS.promptCut, text: cut });
    return { blocks, loreMap: [...new Set([...map.inPrompt, ...map.world, ...(map.bound ?? [])].map((line) => line.id))], loreMapRaw: map, activated: map.activated, scene, storyTime: time?.clock ?? null, storyTimeText: time?.text ?? null, notGiven };
  }

  /**
   * The lore the scene's prompts have held, as this turn finds it (`lore-kept.ts`), and the lore map with it told: each entry of the
   * prompt with the size of its text as the prompt carried it, how it stands against the turn before on the path, and what that turn's
   * lead did with it; and the entries that turn's prompt held that this one does not. The turn before is the turn's parent, so a swipe
   * is compared with what its attempts were. What its lead did is read from the trace its folder keeps: a trace that cannot be read
   * leaves that unsaid, and the log says which.
   */
  async #sceneLore(scope: Scope & { turn: string }, held: NonNullable<BriefingFor["held"]>, map: TurnLoreMap, settings: TurnSettings, wholeFile = true): Promise<{ map: TurnLoreMap; scene: SceneKept }> {
    const tokens = (chars: number): number => Math.ceil(chars / settings.charsPerToken);
    const now = map.activated.map((e, i): HeldLore => {
      const sent = held.texts[i];
      return { id: e.id, title: e.title, source: e.source, how: e.how ?? null, hash: sent === undefined ? null : loreHash(sent), chars: sent?.length ?? 0, file: e.whole === undefined ? null : keptLoreFile(e.id, e.whole) };
    });
    let before: SceneBefore | null = null;
    const parent = held.parent;
    const kept = parent === null ? null : sceneRead(this.#d.prompts.scene(scope.user, scope.chat, parent));
    if (kept !== null && parent !== null) {
      let did: Map<string, LeadChoice> | null = null;
      try {
        // A Settle now run of the turn before held none of the lore: what its lead did stands from the run before it.
        const settles = new Set(this.#d.runs.ofTurn(scope.user, parent).flatMap((r) => (r.kind === "settle" && r.traceRun !== null ? [r.traceRun] : [])));
        did = leadChoices(await this.#d.kept({ user: scope.user, chat: scope.chat, session: kept.session, turn: parent }), kept.entries.flatMap((e) => (e.here ? [e.id] : [])), settles);
      } catch (error) {
        this.#d.log.warn("The trace of the turn before could not be read for what its lead did with the lore, so the lore map says nothing of it.", { chat: scope.chat, turn: parent, error: words(error) });
      }
      before = { kept, did };
    }
    const scene = sceneOf(scope.session, now, before);
    const found = new Map(scene.entries.map((e) => [e.id, e] as const));
    const inPrompt = map.inPrompt.map((line) => {
      const e = found.get(line.id);
      if (e === undefined || !e.here) return line;
      const stood = e.status === "same" || e.status === "changed";
      const letGo = wholeFile && settings.choiceStands && e.status === "same" && e.lead === "let_go";
      return { ...line, ...(e.hash !== null ? { tokens: tokens(e.chars) } : {}), ...(e.status !== null && e.status !== "gone" ? { status: e.status } : {}), ...(stood && e.lead !== null ? { before: e.lead } : {}), ...(letGo ? { letGo: true } : {}) };
    });
    // What the turn before's prompt held and this one's does not, whatever scene it was in: the map says it left.
    const gone = goneSince(now, before).map((e) => ({ id: e.id, title: e.title, ...(e.hash !== null ? { tokens: tokens(e.chars) } : {}) }));
    return { map: { ...map, inPrompt, ...(gone.length > 0 ? { gone } : {}) }, scene };
  }

  /**
   * Writes the scene's list of activated lore, `ACTIVATED-LORE.md`, in the session's cache folder (plan 3.2 §6.2), laid out by its part
   * in force for the chat, as RPH's own writer: a file of the host's there, which RPH lists to the lead with the files it keeps itself.
   * Gives the cache folder as agents read it and the file's path; no path where the part is off or lays out nothing, or the file could
   * not be written, which the log says: the turn goes on, since the lore map carries the same.
   */
  async #sceneFile(scope: Scope & { turn: string }, guidance: Guidance, scene: SceneKept, settings: TurnSettings): Promise<{ folder: string; path: string | null }> {
    const places = await this.#d.files.places(scope);
    const folder = `${places.session}${SESSION_CACHE}`;
    const part = await guidance.part(ACTIVATED_LORE_PART);
    const text = part?.format === "template" ? part.render(sceneFields(scene, (chars) => Math.ceil(chars / settings.charsPerToken), folder)).text : "";
    if (text.trim() === "") return { folder, path: null };
    const path = `${folder}${ACTIVATED_LORE_FILE}`;
    try {
      const written = await this.#d.files.write(scope, path, { op: "write", text: `${text.trimEnd()}\n` }, "harness");
      if (written.status === "written") return { folder, path };
      this.#d.log.warn("The scene's list of activated lore could not be written in the session's cache.", { chat: scope.chat, turn: scope.turn, status: written.status });
    } catch (error) {
      this.#d.log.warn("The scene's list of activated lore could not be written in the session's cache.", { chat: scope.chat, turn: scope.turn, error: words(error) });
    }
    return { folder, path: null };
  }

  /**
   * The drawn layer's versions the turn's session has been given (plan §10.2): the turn's own where it was briefed already (a settle), else
   * what its parent turn left where that turn played in this session (a swipe takes them as the parent left them); else the session is new
   * and has its opening's, the drawn layer of the grid the player's character stands on where the lead's definition is given `map:drawn`.
   */
  async #drawnGiven(scope: Scope & { turn: string }, lead: string | null, map: MapText): Promise<Record<string, string>> {
    const own = this.#drawnAfter.get(`${scope.user}\n${scope.turn}`);
    if (own !== undefined) return own;
    const parent = this.#d.store.user(scope.user).turn(scope.turn)?.parent ?? null;
    const left = parent === null ? undefined : this.#drawnAfter.get(`${scope.user}\n${parent}`);
    if (left !== undefined && parent !== null && this.#d.runs.ofTurn(scope.user, parent).some((r) => r.session === scope.session)) return left;
    // The lead's opening (`opening:` in its definition, R-163) lists each item as a `given` part of its stack.
    const stack = lead === null ? [] : await this.#d.harness().definitions.stack(scope, lead);
    // A cold or long fold (the head's, after a change of the past) runs on a worker thread (`afar`).
    const opening = stack.some((p) => p.kind === "given" && p.part === DRAWN_MAP && p.left === undefined) ? await this.#d.store.afar(() => drawnLayer(this.#d.store, scope, map)) : null;
    return opening === null ? {} : { [opening.grid]: opening.drawn };
  }

  /**
   * The cast's views of each character on stage at the turn, for its folder's `cast/<name>/` (plan §5.3): every view the cast lays out,
   * each by its part in force, of every character the open scene names that the cast holds, in the scene's order; only the views that
   * hold anything. None where the story record holds no scene open at the turn. Growth is read apart, since the base lays it over itself.
   */
  async #castFolder(scope: Scope & { turn: string }, guidance: Guidance, settings: TurnSettings): Promise<CastFolder[]> {
    const stage = await this.#d.store.afar(() => stageAt(this.#d.store, scope.user, scope.chat, scope.turn));
    if (stage === null || stage.who.length === 0) return [];
    // Every view but the outlines and a standing session's own: the two the briefing lists, whose whole forms the folder holds, the character's own, whose lines name calls only its own agent makes, and what is new to its session, laid for it at its stretch. Its mind is whole here, so the mind asked whole is no second view of it.
    const all = (Object.keys(CAST_VIEWS) as CastViewName[]).filter((v) => v !== "outline" && !v.endsWith("-outline") && v !== "perceived-since" && v !== "present" && v !== "mind:all");
    const input = { store: this.#d.store, user: scope.user, chat: scope.chat, turn: scope.turn, present: stage.who, sources: this.#d.sources, ...(this.#d.search !== undefined ? { search: this.#d.search } : {}), layouts: await castLayouts(guidance, all), tokens: tokenCount(settings.charsPerToken), settings: settings.cast, cues: stageCues(stage) };
    const out: CastFolder[] = [];
    for (const name of new Set(stage.who)) {
      const [rest, growth] = await Promise.all([castViews(all.filter((v) => v !== "growth"), { ...input, character: name }), castViews(["growth"], { ...input, character: name })]);
      const views = [...rest, ...growth].filter((v) => v.text.trim() !== "");
      if (views.length > 0) out.push({ name, views });
    }
    return out;
  }

  /**
   * The lead's model's limits, as the model layer gives them for the connection the harness runs the lead's definition on for the scope
   * (its own, else his default): its window, and whether it takes pictures. Null where the model layer cannot tell them; the log says so.
   */
  async #leadLimits(scope: Scope, lead: string | null): Promise<ModelLimits | null> {
    try {
      const { models, definitions } = this.#d.harness();
      return await models.limits(scope.user, await leadConnection(definitions, scope, lead));
    } catch (error) {
      this.#d.log.info("The lead's model's limits could not be read: its window is taken as unknown, and it is given no pictures.", { chat: scope.chat, turn: scope.turn ?? null, lead, error: words(error) });
      return null;
    }
  }

  /**
   * The story's time where the chat's state keeps a clock: the clock, and as the world's calendar writes it. At the turn itself, along
   * the path it was made on, as the world state beside it is, so a swipe shows its own start and not the attempt it replaces. A chat
   * that names no world plays on the blank one, whose clock nobody set until play sets it: a time nobody set is shown to nobody.
   */
  async #storyTime(user: string, chat: string, turn: string): Promise<{ clock: number; text: string } | null> {
    const store = this.#d.store.user(user);
    if (store.chat(chat) === null) return null;
    const { state } = await this.#d.store.afar(() => store.stateAt(turn));
    const world = clockRecorded(state) ? this.#d.store.env.worlds(state.world.revision) : undefined;
    return world === undefined ? null : { clock: state.world.clock, text: formatClock(calendarOf(world), state.world.clock) };
  }

  /** What the situations a run names are read from at its turn (`situations.ts`): the chat's row, the story record, the cast's facts. */
  #situated(reads: LumiverseReads, scope: Scope & { turn: string }): Promise<SituationReads> {
    return readSituations({ store: this.#d.store, reads, facts: (at, names) => this.#d.facts.read(at, names) }, scope);
  }

  /**
   * What has happened since the last turn (plan §6.3, §10.10), each in the words of the notices part: for a chat a migration carried,
   * while no turn RPE played is on its path, what was carried, laid out by its own part; what comparisons of the path found and kept
   * for this turn (`#keptFor`: turns gone, another swipe showing on the newest reply or on an earlier one, a reply edited since its
   * turn was tied, with the text it was tied to and the text it has now, the player's own edits of their messages since RPE last read
   * them, the stretches of replies written without a turn, each told once); the last turn's reply cut short, or saved otherwise than
   * it was released (`last`, as kept before this turn began); the jobs that ended since, each by how it ended; his own edits placed
   * before it; and what the player asked for through a panel (a run this turn stopped at its limit is the fact `previous.run.stopped`,
   * no item). A continue of a turn (`again`) is not told again
   * what that turn's first run was told: its jobs and requests. `told`: what of the kept things this turn's telling is to be kept for.
   * Each item goes under its kind as the contract defines it (`SinceItem`), since RPH makes each kind a situation: the files a config
   * adds for it and the rules whose `turns:` name it are given for this turn.
   */
  async #since(reads: LumiverseReads, user: string, turn: TurnRow, found: Found): Promise<{ items: SinceItem[]; endedWork: EndedWork[]; told: string[]; answeredText: string | null }> {
    const { steps, notices, guidance, last, again, replaced, hiddenReadable, editedBudget, deleted, notAppliedBudget } = found;
    const { chat } = turn;
    const store = this.#d.store.user(user);
    const items: SinceItem[] = [];
    const place = new Map(steps.map((s, i) => [s.id, i]));
    // An item is kept whatever its line's words: a line emptied hides only its words, and the situation the item's kind carries stays.
    const add = (kind: SinceItem["kind"], line: string | undefined, extra: Partial<SinceItem> = {}): void => {
      items.push({ kind, text: line?.trim() ?? "", ...extra });
    };
    // What a migration carried (plan §12, §15), told to the first run RPE plays on the turn's own line: a swipe of that first turn is
    // told it too, and the turn after a continue of an imported reply, whose run joined the imported turn, is not; nor a second continue.
    // Played is the store's one test (`playedOf`): the record of a carried turn's run that the migration keeps is no run RPE played.
    const { migrated } = this.#d;
    const before = storyAt(store, chat, turn.id).turns.filter((t) => t !== turn.id);
    const played = store.playedOf(before).size > 0 || (again && store.playedOf([turn.id]).size > 0);
    const carried = played ? null : migrated.fields(user, chat);
    const carriedPart = carried === null ? undefined : await guidance.part(migrated.part);
    if (carried !== null && carriedPart?.format === "template") add("migrated", notices?.line(migrated.notice, { carried: carriedPart.render(carried).text.trim() }));
    // A swipe or a regenerate stands in for the earlier attempts at its message, the ones tied to it.
    const attempts = replaced === null ? [] : store.swipes(chat, replaced).filter((t) => t.id !== turn.id);
    const kept = this.#keptFor(user, turn, again, attempts);
    const of = <K extends FoundItem["kind"]>(kind: K): Extract<FoundItem, { kind: K }>[] => kept.flatMap((k) => (k.item.kind === kind ? [k.item as Extract<FoundItem, { kind: K }>] : []));
    // Turns gone, counted once each, whichever comparison found them; each named by its message's number as the chat stood before the
    // deletion (the numbers chat_read used) and the first words of its reply, the newest first, while they fit `briefing.deletedTokens`;
    // the rest by their numbers in one line.
    const gone = new Map<string, GoneTurn | null>();
    for (const d of of("deleted")) {
      for (const t of d.turns) if (!gone.has(t)) gone.set(t, null);
      for (const g of d.gone ?? []) gone.set(g.turn, g);
    }
    if (gone.size > 0) {
      const quoted: { message: number | string; words: string }[] = [];
      const more: number[] = [];
      let spent = 0;
      for (const g of [...gone.values()].flatMap((g) => (g === null ? [] : [g])).sort((a, b) => (b.n ?? -1) - (a.n ?? -1))) {
        const run = this.#d.runs.reply(user, g.turn);
        const words = run === null ? "" : firstWords(run.saved ?? run.base + run.reply, deleted.words);
        const cost = found.tokens(`${g.n ?? g.message} ${words}`);
        if (spent + cost <= deleted.budget) {
          spent += cost;
          quoted.push({ message: g.n ?? g.message, words });
        } else if (g.n !== null) more.push(g.n);
      }
      add("delete", notices?.line("deleted", { count: gone.size, turns: quoted, more: more.sort((a, b) => a - b).join(", ") }));
    }
    // Another swipe showing on the newest reply: its turn (none, for a swipe made without RPE) is the path now, with its own changes.
    for (const s of of("swiped")) add("swiped", notices?.line("swipe_shown", { message: s.message }), s.to !== null ? { turn: s.to } : {});
    // Another swipe showing on an earlier reply: the turns after it stand with their changes applied again on it, the stretch named by
    // message numbers as an unplayed stretch is. What that flip stopped from applying, change by change: what it was about (the things it
    // names, by their names at the chat's head), the change in words, the message of the turn it came from, and why, each report code
    // in the notices part's words (its `keys`), while they fit `briefing.notAppliedTokens`; the rest counted (the world state lists them all).
    const keys = isRecord(notices?.header.keys) ? notices.header.keys : {};
    let headView: TreeView | undefined;
    const namesOf = (refs: readonly string[]): string => {
      headView ??= store.view(chat);
      const view = headView;
      return refs.map((ref) => view.nameOf(ref) ?? ref).join(", ");
    };
    // A change these rows name is said as the turn's card says it (`changeSaid`), with the names the world has at the chat's head, and
    // never as it is written; read only where a row has one to say.
    const flipped = of("flipped");
    const ended = again ? [] : jobsEndedBetween(this.#d.store.db, user, chat, (turn.parent === null ? null : store.turn(turn.parent))?.created ?? Number.MIN_SAFE_INTEGER, turn.created);
    const answers = flipped.length > 0 || ended.length > 0 ? await playAnswers(RPE_GUIDANCE) : null;
    // The head's state and view, folded on a worker thread where cold or too long for RPE's (after a change of the past), and held for `namesOf` below.
    const headRead =
      answers === null
        ? null
        : await this.#d.store.afar(() => {
            const folded = store.headState(chat);
            return { world: folded.state.world, view: this.#d.store.viewOf(folded.state) };
          });
    if (headRead !== null) headView = headRead.view;
    const head = headRead?.world ?? null;
    const headDoc = head === null ? undefined : this.#d.store.env.worlds(head.revision);
    const wordsOf = (change: { op: string; value: JsonValue }): string | undefined => (answers === null || head === null ? undefined : changeSaid(answers, this.#d.store.env.registry, headDoc, head, change));
    for (const f of flipped) {
      const from = f.stretch === null || f.stretch === undefined ? undefined : place.get(f.stretch.from);
      const to = f.stretch === null || f.stretch === undefined ? undefined : place.get(f.stretch.to);
      const listed: { about?: string; words?: string; message: number | string; why: string }[] = [];
      let spent = 0;
      let left = 0;
      for (const s of f.stopped ?? []) {
        const change = store.changes(s.turn).find((c) => c.id === s.change);
        const tiedTo = store.turn(s.turn)?.message ?? null;
        const why = [...new Set(s.codes)].map((code) => (typeof keys[code] === "string" ? keys[code] : code)).join("; ");
        const about = change === undefined ? "" : namesOf(aboutOf(this.#d.store.env, change.op, change.value));
        const words = wordsOf({ op: s.op, value: change?.value ?? null });
        const entry = { ...(about !== "" ? { about } : {}), ...(words !== undefined ? { words } : {}), message: tiedTo === null ? s.turn : (place.get(tiedTo) ?? tiedTo), why };
        const cost = found.tokens(`${about} ${entry.message} ${words ?? ""} ${entry.why}`);
        if (spent + cost > notAppliedBudget) {
          left++;
          continue;
        }
        spent += cost;
        listed.push(entry);
      }
      const range = from === undefined || to === undefined ? undefined : from === to ? `${from}` : `${from}-${to}`;
      // Turns stood after the reply flipped, and were applied again on it, only where the comparison found a stretch of them.
      const again = f.stretch !== null && f.stretch !== undefined;
      add("restacked", notices?.line("swipe_flipped", { message: f.message, ...(again ? { again: true } : {}), ...(range !== undefined ? { range } : {}), stopped: listed, ...(left > 0 ? { more: left } : {}) }), f.to !== null ? { turn: f.to } : {});
    }

    // The texts Lumiverse holds now: of each reply edited since its turn was tied, of each of the player's messages edited since RPE
    // last read it, and of the player's newest message where RPE has not kept it as it reads now, so that an edit of it can later be
    // told with the text it had. A hidden message's texts are told, read and kept only where the chat lets agents read hidden
    // messages (plan §4.2), or RPE hid it: while it does not, an edit of one is told without them, and nothing of one is kept.
    const rpe = this.#d.hide.rpeHidden(user, chat);
    const hidden = new Set(steps.flatMap((s) => (s.hidden && !hiddenReadable && !rpe.has(s.id) ? [s.id] : [])));
    const edited = of("edited");
    const edits = of("player_edited");
    const inserted = of("player_inserted");
    const cutIdx = found.replaced === null ? -1 : steps.findIndex((s) => s.id === found.replaced);
    const beforeTarget = cutIdx >= 0 ? steps.slice(0, cutIdx) : steps;
    const newest = beforeTarget.findLast((s) => s.role === "user");
    // The player's newest message, which this turn answers: read now, its text kept with the turn's request record (`prompts.answered`).
    const unkept = newest !== undefined && !hidden.has(newest.id) ? [newest.id] : [];
    const ids = [...new Set([...edited.map((e) => e.message), ...edits.map((e) => e.message), ...inserted.map((e) => e.message), ...unkept])].filter((id) => !hidden.has(id));
    const now = new Map((ids.length === 0 ? [] : await reads.messagesById(chat, ids)).map((m) => [m.id, m]));
    const textNow = (message: string): { new?: string } => {
      const m = now.get(message);
      return m === undefined ? {} : { new: shownText(m) };
    };
    // Each reply edited after its turn, with what its turn was played on: a carried turn's text as the store keeps it, else what
    // Lumiverse saved, where that is not what was released, by the turn's latest run that wrote into the chat (a Settle now run writes
    // nothing there). The newest are told in full while they fit the chat's bound (`briefing.editedTokens`); the rest, which a carried chat
    // can hold by the hundred, in one line by their messages' numbers, which tells them as surely.
    const editLines = edited.map((e) => {
      const run = hidden.has(e.message) ? null : this.#d.runs.reply(user, e.turn);
      const old = hidden.has(e.message) ? undefined : (e.text ?? (run !== null ? (run.saved ?? run.base + run.reply) : undefined));
      return { edit: e, line: notices?.line("edited", { message: e.message, ...(old !== undefined ? { old } : {}), ...textNow(e.message) }) };
    });
    const inFull = new Set<(typeof editLines)[number]>();
    let spent = 0;
    for (const told of [...editLines].sort((a, b) => (place.get(b.edit.message) ?? -1) - (place.get(a.edit.message) ?? -1))) {
      spent += found.tokens(told.line ?? "");
      if (editedBudget !== null && spent > editedBudget) break;
      inFull.add(told);
    }
    const named = editLines.filter((told) => !inFull.has(told));
    if (named.length > 0) {
      const numbers = named.flatMap((told) => place.get(told.edit.message) ?? []).sort((a, b) => a - b);
      add("edit", notices?.line("edited_more", { count: named.length, messages: numbers.join(", ") }));
    }
    for (const told of editLines) if (inFull.has(told)) add("edit", told.line, { turn: told.edit.turn });
    // His edit of a message is told with its text as the turn that answered it was sent it, kept with that turn's request record and let
    // go with the turn folder's retention; a message no kept turn answered is told as edited without its old text.
    for (const e of edits) {
      const old = hidden.has(e.message) ? null : this.#d.prompts.answeredText(user, chat, e.message, e.had);
      add("edit", notices?.line("player_edited", { message: e.message, ...(old !== null ? { old } : {}), ...textNow(e.message) }));
    }
    // A message of his inserted before a played turn is a change to his earlier messages, told with its text.
    for (const i of inserted) add("edit", notices?.line("player_inserted", { message: place.get(i.message) ?? i.message, ...textNow(i.message) }));
    const answered = newest === undefined ? undefined : now.get(newest.id);
    let answeredText: string | null = null;
    if (answered !== undefined) {
      answeredText = shownText(answered);
      const keptAnsweredText = answeredText;
      await this.#d.writes.run((db) => {
        this.#d.prompts.answered(db, user, turn.id, { message: answered.id, hash: answered.shown.hash, text: keptAnsweredText });
        this.#d.ledger?.updateMessage(db, user, turn.id, { id: answered.id, text: keptAnsweredText });
      }, "keeping the message the turn answered");
    }

    // Messages are numbered as `chat_read` numbers them, the chat's first message 0. A carried reply that stands with a reason kept for
    // it (stopped, failed, restarted) is named with that reason, in the notices part's words (its `keys`, `unplayed_<why>`).
    for (const u of of("unplayed")) {
      const from = place.get(u.from);
      const to = place.get(u.to);
      if (from === undefined || to === undefined) continue;
      const why = (u.why ?? []).map((w) => ({ message: place.get(w.message) ?? w.message, why: typeof keys[`unplayed_${w.why}`] === "string" ? keys[`unplayed_${w.why}`] : w.why }));
      add("unplayed", notices?.line("unplayed", { range: from === to ? `${from}` : `${from}-${to}`, ...(why.length > 0 ? { why } : {}) }), { range: { from, to: to + 1 } });
    }
    // The last turn's reply: cut short by a stop, or saved by Lumiverse otherwise than it was released (plan §6.3, §10.8).
    const tied = last === null ? null : store.turn(last.turn);
    if (last !== null && tied !== null && tied.message !== null) {
      // A Settle now run on a cut turn was told it already: the turn after is not told again.
      if (tied.status === "cut" && last.kind !== "settle") add("cut-short", notices?.line("cut_short", { message: tied.message }), { turn: last.turn });
      if (last.saved !== null) add("saved-differs", notices?.line("saved_differs", { message: tied.message, released: last.base + last.reply, saved: last.saved }), { turn: last.turn });
    }
    const endedJobs = this.#jobsEnded(user, turn, ended, { keys, place, tokens: found.tokens, budget: found.jobBudget, report: found.jobReport, say: wordsOf, names: namesOf });
    const endedWork: EndedWork[] = endedJobs.map((job) => {
      const agent = typeof job.fields.agent === "string" ? job.fields.agent : "job";
      const plays = typeof job.fields.plays === "string" && job.fields.plays !== "" ? ` (${job.fields.plays})` : "";
      const jobId = typeof job.fields.job === "string" ? job.fields.job : undefined;
      const report = typeof job.fields.report === "string" && job.fields.report !== "" ? job.fields.report : undefined;
      return {
        what: `${agent}${plays}`,
        ...(jobId !== undefined ? { by: jobId } : {}),
        state: job.state,
        ...(report !== undefined ? { report } : {}),
        ...(jobId !== undefined ? { read: `\`job_read\` with ${jobId}` } : {}),
      };
    });
    for (const job of endedJobs) {
      add("job", notices?.line(job.line, job.fields), job.turn === null ? {} : { turn: job.turn });
      if (job.owed && job.state === "failed") {
        const lane = typeof job.fields.agent === "string" ? job.fields.agent : "lane";
        const why = typeof job.fields.report === "string" && job.fields.report.trim() !== "" ? job.fields.report.trim() : "failed";
        add("request", notices?.line("owed_failed", { lane, turn: job.turn ?? turn.id, why }), job.turn === null ? {} : { turn: job.turn });
      }
    }
    // His own edits placed before this turn (plan §6.3 l.632): each once, as his, with what he pressed by its name and what it changed,
    // in words; a swipe of the turn told them is told them again, a continue is not.
    if (!again) {
      const revision = store.chat(chat)?.revision ?? null;
      const world = revision === null ? undefined : this.#d.store.env.worlds(revision);
      for (const e of await ownerEditsBefore(this.#d.store, user, chat, turn.id, found.tell, world, this.#d.store.env.registry)) add("player-edit", notices?.line("player_edit", e.fields));
    }
    // A question that waits for his word (a lane set to Confirm) is told at each turn's start while it waits, in the notices part's words.
    for (const q of this.#d.approvals.waitingIn(user, chat)) add("awaiting", notices?.line("approval_waiting", { tool: q.tool, lane: q.lane, ...(q.turn !== null ? { turn: q.turn } : {}) }), q.turn === null ? {} : { turn: q.turn });
    // What this turn was told that decides what later turns are: a continue's found things, so the turns after the turn it continues
    // are not told them again.
    return { items, endedWork, told: again ? kept.map((k) => k.id) : [], answeredText };
  }

  /**
   * What comparisons found and kept that a turn is told (`since.ts`), oldest first. A continue: what was filed under the turn it
   * continues that the turn was not told yet. Any other turn: what was filed under the turn it follows, but what a continue of that
   * turn was told; and for a swipe or a regenerate, all that was filed under each earlier attempt at its message (`attempts`) too.
   */
  #keptFor(user: string, turn: TurnRow, again: boolean, attempts: readonly TurnRow[]): KeptItem[] {
    const { since } = this.#d;
    if (again) {
      const told = since.toldTo(user, turn.id);
      return since.found(user, turn.chat, turn.id).filter((k) => !told.has(k.id));
    }
    const told = turn.parent === null ? new Set<string>() : since.toldTo(user, turn.parent);
    const kept = new Map(since.found(user, turn.chat, turn.parent).flatMap((k) => (told.has(k.id) ? [] : [[k.id, k] as const])));
    for (const attempt of attempts) for (const k of since.found(user, turn.chat, attempt.id)) kept.set(k.id, k);
    return [...kept.values()].sort((a, b) => a.at - b.at);
  }

  /**
   * The jobs whose end a turn is told (plan §10.9, §13.5): each of `ended` (the jobs of the chat whose end the store recorded after the
   * turn before it on its own line began, and before it began itself, so that it is the first turn to begin after the job ended, where
   * what the job recorded takes effect); one a turn started, only on a line that holds that turn. Each with the notice of how it ended and
   * that notice's data: the job, what it was for in a line (the definition it ran as and whom it played; never its brief, which the one
   * who started it wrote), its report up to `briefing.jobReportChars` (past them, the line names `job_read` for the rest), and what it
   * recorded, change by change: the change in words (`say`), what it is about by name (`names`), and for one that did not take effect
   * why, each report code in the notices part's words (its `keys`), with the later turn whose value stands (by its message's number)
   * where one does. Each job's changes are listed while they fit `briefing.jobTokens`; the rest are counted, and the Jobs page lists them.
   */
  #jobsEnded(
    user: string,
    turn: TurnRow,
    ended: ReturnType<typeof jobsEndedBetween>,
    told: { keys: Record<string, unknown>; place: ReadonlyMap<string, number>; tokens: (text: string) => number; budget: number; report: number; say: (change: { op: string; value: JsonValue }) => string | undefined; names: (refs: readonly string[]) => string },
  ): { turn: string | null; line: string; state: string; owed: boolean; fields: JsonObject }[] {
    if (ended.length === 0) return [];
    const store = this.#d.store.user(user);
    const placed = new Map<string, { change: ChangeRow; about: string[]; applied: boolean; reports: Report[] }[]>();
    for (const c of store.changesBefore(turn.id)) {
      if (c.change.job === null) continue;
      const of = placed.get(c.change.job);
      if (of === undefined) placed.set(c.change.job, [c]);
      else of.push(c);
    }
    return ended.flatMap(({ view }) => {
      const started = view.scope.turn ?? null;
      const line = JOB_ENDS[view.state];
      if (line === undefined || (started !== null && !madeAfter(store, turn, started))) return [];
      const applied: JsonObject[] = [];
      const notApplied: JsonObject[] = [];
      let spent = 0;
      let more = 0;
      for (const c of placed.get(view.id) ?? []) {
        const words = told.say(c.change);
        const about = told.names(c.about);
        const entry: JsonObject = { ...(words !== undefined ? { words } : {}), ...(about !== "" ? { about } : {}) };
        if (!c.applied) {
          entry.why = [...new Set(c.reports.map((r) => r.code))].map((code) => (typeof told.keys[code] === "string" ? told.keys[code] : code)).join("; ");
          const later = c.reports.find((r) => r.code === "later_value")?.values?.turn;
          if (typeof later === "string") {
            const message = store.turn(later)?.message ?? null;
            entry.later = message === null ? later : (told.place.get(message) ?? message);
          }
        }
        const cost = told.tokens(Object.values(entry).join(" "));
        if (spent + cost > told.budget) {
          more++;
          continue;
        }
        spent += cost;
        (c.applied ? applied : notApplied).push(entry);
      }
      // The report up to the setting, cut at a word; how long it runs, where it was cut.
      const report = view.report?.trim() ?? "";
      const cut = report.length > told.report;
      const kept = cut ? report.slice(0, told.report).replace(/\s+\S*$/, "") : report;
      const fields = { job: view.id, agent: view.agent, ...(view.plays !== undefined && view.plays !== "" ? { plays: view.plays } : {}), ...(kept !== "" ? { report: kept } : {}), ...(cut ? { cut: true, chars: report.length } : {}), applied, not_applied: notApplied, ...(more > 0 ? { more } : {}) };
      return [{ turn: started, line, state: view.state, owed: view.owed === true || view.for === "owed", fields }];
    });
  }

  // ---------------------------------------------------------------- the run

  async #run(run: Run, request: TurnRequest, out: ReplyStream, signal: AbortSignal, ending: Ending, over: PromiseWithResolvers<void>, resume?: ResumeOptions, resumeSay?: string, leadAnswer = this.#d.leadAnswer): Promise<void> {
    const { live, clock } = this.#d;
    const replied = Promise.withResolvers<void>();
    // Lumiverse was given the reply's end, its finish or its line: after it, the hold has nothing left to answer.
    let answered = false;
    // Non-streaming whole reply hit `reply.wholeHoldSeconds` after >=1 part released: `reply_held` went out, and the turn continues in the background.
    let heldWhole = false;
    let heldRest = "";
    // Lumiverse stopping before the reply is out stops the turn; after it (or once heldWhole closed the HTTP generation), the run goes on (plan §10.9, 4.59 (b)).
    const onAbort = (): void => {
      if (!answered && run.finished === null) run.stop.abort(signal.reason);
    };
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
    // What went to the chat is published under RPH's own id for the run, as its records are, so a page hangs it on the run it belongs
    // to; RPH gives the run's first record before any of it.
    const piece = (data: { from: number; text: string } | { line: number; progress: string }): void => {
      if (run.traceRun !== null) live.publish(run.chat, { kind: "reply", data: { run: run.traceRun, ...data } });
    };
    // The reply began to go out (its first text reached the sink, or the harness released it, whichever came first): marked at that
    // moment, with whether any intent record of the run had ended by then, and told live while the run may go on.
    const released = (): void => {
      if (run.released !== null) return;
      // The first text is itself the release. A second clock read could put it before its own release.
      run.released = run.firstWord ?? clock.now();
      run.withoutIntent = run.intent?.to == null;
      if (run.traceRun !== null) live.publish(run.chat, { kind: "released", data: { run: run.traceRun, at: run.released } });
    };
    const { heading } = ending;
    // The thinking that goes to the chat is gathered and sent at most every so often, and only so much of it (`thinking-out.ts`); every
    // other text sends what is gathered first, so the block reads in the order the harness gave it.
    const thoughts = heading === null || ending.thinking === null ? null : new ThinkingOut(out, { clock, ...ending.thinking });
    // A protected final part cannot fall back to ordinary content or the
    // held remainder. Record only the destination's positive local result.
    const accept = (text: string, current: () => boolean) => {
      const open = () => !answered && !heldWhole && !signal.aborted && !run.stop.signal.aborted && current();
      if (!open() || !out.acceptContent) return;
      thoughts?.end();
      if (!open()) return;
      const state = out.acceptContent(text);
      if ((state !== "enqueued" && state !== "buffered") || !open()) return;
      run.firstWord = clock.now();
      released();
      piece({ from: 0, text });
      run.reply = text;
      return state;
    };
    const sink: ReplySink = {
      progress: (line) => {
        if (thoughts === null) out.progress(line);
        else thoughts.progress(line);
        piece({ line: run.progress.length, progress: line });
        run.progress.push(line);
      },
      // The agents' thinking goes into the chat's thinking block as it is written, a stretch at a time under its agent's name, as the
      // harness gives it (`progress.thinking`). It is not kept with the run's progress lines: each call's thinking is in the trace.
      ...(heading === null || thoughts === null
        ? {}
        : {
            thinking: (thought: ThinkingPiece) => {
              if (answered || run.released !== null || !thought.text) return;
              thoughts.thinking(thought.text, thought.first ? heading(thought.agent) : undefined);
            },
          }),
      content: (delta) => {
        if (heldWhole) {
          heldRest += delta;
          piece({ from: run.reply.length, text: delta });
          run.reply += delta;
          return;
        }
        if (run.firstWord === null) run.firstWord = clock.now();
        released();
        thoughts?.end();
        out.content(delta);
        piece({ from: run.reply.length, text: delta });
        run.reply += delta;
      },
      finish: (usage) => {
        released();
        run.finished = clock.now();
        answered = true;
        // What went out is kept before Lumiverse is told the reply ended: should RPE stop before the run does, the next intake ties it.
        void this.#d.runs.save(run, "keeping a released reply").catch((error: unknown) => this.#d.log.error("A released reply could not be kept.", { turn: run.turn, error: words(error) }));
        if (heldWhole) {
          this.#heldWholeRest.set(`${run.user}\0${run.turn}`, { rest: heldRest, full: run.reply, chat: run.chat, session: run.session, message: run.target });
          if (HALTABLE[run.kind] === true && run.held === null) {
            const at = clock.now();
            void this.#d.writes
              .run((db) => {
                if (this.#d.halted.of(run.user, run.turn) === null) {
                  this.#d.halted.put(db, { user: run.user, turn: run.turn, chat: run.chat, run: run.id, session: run.session, message: run.target, cause: "stopped", at });
                }
              }, "keeping a held-whole reply for Go on")
              .then(() => TURN_HALTED_KIND.publish(this.#d.live, run.chat, { turn: run.turn, cause: "stopped", message: run.target }))
              .catch(() => undefined);
          }
          replied.resolve();
          return;
        }
        thoughts?.end();
        out.finish({ reason: "stop", usage: usageOut(usage) });
        replied.resolve();
      },
      error: (e: ReplyError) => {
        answered = true;
        thoughts?.end();
        // A Settle now run owes no reply: ending with none is how it settles, its own end and no error, and nothing goes out.
        if (run.kind === "settle" && e.code === "no-reply") {
          replied.resolve();
          return;
        }
        run.error = e;
        if (e.code === "limit" && e.limit !== undefined) run.stoppedBy ??= { limit: e.limit };
        // Stopped where it stood, at a limit or at the hold: what the Author had written of the reply goes out as the whole reply.
        if (run.stoppedBy !== null && run.reply !== "") {
          run.finished = clock.now();
          out.finish({ reason: "stop" });
          replied.resolve();
          return;
        }
        // With `reply.lastText` on, the Author's last plain text, as the harness gives it with no reply, goes out in place of the line.
        if (ending.lastText && e.text !== undefined) {
          run.lastText = true;
          sink.content(e.text);
          run.finished = clock.now();
          out.finish({ reason: "stop" });
          replied.resolve();
          return;
        }
        // The message Lumiverse keeps shows the same line in its thinking, filled with no detail: a thrown error's or a provider's own
        // words go out as the error alone, since what is kept in the thinking can reach a later prompt. A stop at the hold of a reply asked
        // for whole says so, with how the Author's model call stood, which holds no provider's words.
        // The words say the turn's work is kept to go on with where RPH keeps it (`resume.turns`), for a kind of run that is kept and a stop that is no refusal of a resume.
        const resumable = ending.resumes && HALTABLE[run.kind] === true && e.code !== "no-reply" && e.code !== "resume";
        const held = holdWords(run, ending.errors, resumable);
        const { detail: _detail, ...plain } = e;
        out.error(held || replyErrorWords(e, ending.errors, false, resumable), held || replyErrorWords(plain, ending.errors, false, resumable));
        replied.resolve();
      },
    };
    // A reply asked for whole is stopped where it stands at its hold, counted from its arrival, unless the chat's limit on a turn's time
    // ends it first: nothing of it reaches Lumiverse before its end, and Lumiverse cuts a generation that sent nothing for ten minutes.
    const { hold } = ending;
    const holding =
      hold === null
        ? undefined
        : clock.setTimeout(
            () => {
              if (answered) return;
              const releasedParts = this.#partCounts.get(`${run.user}\0${run.turn}`) ?? 0;
              if (releasedParts > 0) {
                answered = true;
                heldWhole = true;
                run.stoppedBy ??= { hold };
                const notice = ending.notices?.line("reply_held", {}) ?? "(The turn is still at work on the rest of this reply. Go on brings it.)";
                thoughts?.end();
                out.content(`\n\n${notice}`);
                out.finish({ reason: "stop" });
                replied.resolve();
                return;
              }
              run.stoppedBy ??= { hold };
              run.stop.abort();
            },
            Math.max(0, run.received + hold - clock.now()),
          );
    run.started = clock.now();
    // For custom non-standing leads where `live.tell` returned `false` on Resume-with-Steer, deliver via `live.say` once `traceRun` starts.
    let unsubResumeSay: (() => void) | undefined;
    if (resumeSay !== undefined) {
      let delivered = false;
      const trySay = (traceRun: string | null): void => {
        if (delivered || traceRun === null) return;
        if (this.#d.harness().live.say(run.user, traceRun, resumeSay)) {
          delivered = true;
          unsubResumeSay?.();
          unsubResumeSay = undefined;
        }
      };
      unsubResumeSay = this.#d.harness().live.subscribe({ user: run.user, chat: run.chat }, (item) => {
        if (item.type !== "event") return;
        const { record } = item;
        if (record.scope.turn !== run.turn) return;
        if (record.event.kind === "run_started" && (record.event.run === "turn" || (record.event.run === "stretch" && (run.lead == null || record.event.lead === run.lead)))) {
          trySay(record.run);
        } else if (run.traceRun !== null) {
          trySay(run.traceRun);
        }
      });
    }
    // A request that goes on with its turn's stopped run is answered through the seam to RPH's resume (`resume.ts`).
    void (resume !== undefined ? this.#d.resumes.answer(request, resume, sink, run.stop.signal)
      : leadAnswer ? leadAnswer(run, request, sink, accept)
      : this.#d.harness().answer(request, sink, run.stop.signal))
      .then(
        (outcome) => {
          run.status = outcome.status;
          run.usage = bestUsage(run.usage, outcome.usage);
          run.error = endedError(outcome, run.error);
          if (outcome.limit !== undefined) run.stoppedBy ??= { limit: outcome.limit };
        },
        (error: unknown) => {
          run.status = "failed";
          const failed: ReplyError = leadAnswer && !resume ? { code: "failed" } : { code: "failed", detail: words(error) };
          if (run.finished === null && run.error === null) sink.error(failed);
          run.error = failed;
        },
      )
      .finally(async () => {
        unsubResumeSay?.();
        unsubResumeSay = undefined;
        this.#partCounts.delete(`${run.user}\0${run.turn}`);
        signal.removeEventListener("abort", onAbort);
        if (holding !== undefined) clock.clearTimeout(holding);
        thoughts?.end();
        run.ended ??= clock.now();
        this.#runEnded(run, ending.errors);
        replied.resolve();
        // RPE's own stop stopped it: the record says so, in the guidance's words, for the Turn page.
        if (this.#stopping && ((run.status === "stopped" && (run.error === null || run.error.code === "stopped")) || run.error?.code === "closed")) {
          run.status = "stopped";
          run.error = { code: "stopped", detail: await turnErrorWords(this.#d.files, run, "stopped_mid_run") };
        }
        try {
          await this.#d.runs.save(run, "keeping a turn's run");
          // When RPE itself is shutting down before the reply released, persist `turn_halted` right away if
          // RPH confirms the turn's work is resumable (caught quietly if seats have already closed; startup
          // `recordDurableInterrupted` also discovers it from durable state on the next boot).
          const stoppingHalt =
            this.#stopping && run.released === null && HALTABLE[run.kind] === true && run.held === null && run.session !== CARRIED_SESSION && this.#d.halted.of(run.user, run.turn) === null
              ? await this.#d.resumes.resumable({ user: run.user, chat: run.chat, session: run.session }).catch(() => undefined)
              : undefined;
          // The turn's tokens are what all its runs spent: a continue adds to the runs before it (plan §10.10 "Continue"). Its timings
          // go on its own turn's row; a continue's run that joined the turn it extended keeps its own on the run, never over that turn's.
          // Read in the write, so a join made before it or after it counts this run once.
          const timings = { received: run.received, started: run.started, firstWord: run.firstWord, released: run.released, ended: run.ended };
          await this.#d.writes.run((db) => {
            const spent = this.#d.runs.ofTurn(run.user, run.turn).flatMap((r) => (r.usage === null ? [] : [r.usage]));
            const tokens = spent.length === 0 ? {} : { tokensIn: spent.reduce((n, u) => n + u.input, 0), tokensOut: spent.reduce((n, u) => n + u.output, 0) };
            this.#d.store.user(run.user).updateTurn(run.turn, { ...(run.held === null || run.held === run.turn ? { timings } : {}), ...tokens });
            if (stoppingHalt !== undefined && stoppingHalt.scope.turn === run.turn && this.#d.halted.of(run.user, run.turn) === null) {
              this.#d.halted.put(db, {
                user: run.user,
                turn: run.turn,
                chat: run.chat,
                run: run.id,
                session: run.session,
                message: run.target,
                cause: stoppingHalt.cause,
                at: stoppingHalt.at,
              });
            }
          }, "keeping a turn's timings");
          await this.#keepRecord(run);
          await this.#recordRun(run);
        } catch (error) {
          this.#d.log.error("A turn's run could not be kept.", { turn: run.turn, error: words(error) });
        }
        try {
          await this.sessionsAfter(run.user, run.chat, run.turn);
        } catch (error) {
          this.#d.log.error("The sessions of a turn's scene could not be brought up to date.", { turn: run.turn, error: words(error) });
        }
        // The chat's older turn folders are pruned after a turn (plan §5.5), never during one: the folders of its other runs going on are spared.
        try {
          const store = this.#d.store.user(run.user);
          const going = this.#d.runs.ofChat(run.user, run.chat).flatMap((r) => (r === run ? [] : [store.turn(r.turn)]));
          await this.#d.pruneTurns(run.user, run.chat, new Set(going.flatMap((t) => (t === null ? [] : [turnFolderName(t.depth + 1, t.id)]))));
        } catch (error) {
          this.#d.log.error("The chat's older turn folders could not be pruned.", { turn: run.turn, error: words(error) });
        } finally {
          over.resolve();
        }
        // Once the reply has landed and no other run of the chat goes on (never during a run), the chat's old messages are hidden in Lumiverse
        // as his `history.hide` setting says; off as shipped. It never holds the next turn back, and stops at a batch's edge when one begins.
        if (!this.#stopping && run.released !== null && this.#d.runs.ofChat(run.user, run.chat).every((r) => r === run)) this.#track(this.#d.hide.afterTurn(run.user, run.chat, run.turn));
        if (!this.#stopping && run.released !== null) this.#d.tidy(run.user);
      });
    await replied.promise;
  }

  /**
   * A run that ended is told once in RPE's log, so the log answers why a reply failed: at warn where it failed, reached a limit or
   * released no reply, with the turn, the run, the chat, its kind and the reason in the words the player is shown (or the error's own, where
   * that part has none), said as the end of a run whose reply had begun to go out where it had (a Settle now run's always had, the run
   * before it gave it); at info where it was stopped; a run that released its reply and ended well, and a Settle now run that settled
   * (ended with no reply, which it owes none), are told in no line above debug.
   */
  #runEnded(run: Run, errors: LinesPart | undefined): void {
    if (run.status === "released" && run.stoppedBy === null) return;
    if (run.kind === "settle" && run.status === "no-reply") return;
    const e = run.error;
    const held = run.released === null ? holdWords(run, errors) : "";
    const why = held !== "" ? held : e === null ? `no reason was given (the run's status is ${run.status})` : replyErrorWords(e, errors, run.released !== null || run.kind === "settle") || `${e.code}${e.detail !== undefined ? `: ${e.detail}` : ""}`;
    const how = run.stoppedBy !== null ? "stopped where it stood" : run.status === "limit" ? "at a limit" : run.status === "no-reply" ? "with no reply" : run.status === "stopped" ? "stopped" : "failed";
    const fields = { turn: run.turn, run: run.id, chat: run.chat, kind: run.kind, generation: run.generation, status: run.status };
    if (run.status === "stopped" && run.stoppedBy === null) this.#d.log.info(`A turn's run ended ${how}: ${why}`, fields);
    else this.#d.log.warn(`A turn's run ended ${how}: ${why}`, fields);
  }

  // ---------------------------------------------------------------- commit

  /**
   * A generation ended (plan §10.8): its turn tied to what Lumiverse saved in the swipe the generation wrote, whichever one the player
   * looks at now, or, saving nothing, left an attempt with no state. A reply not released whole (stopped, failed, or RPE stopped during
   * it) is tied as cut short. Where which swipe it wrote cannot be told, the turn is left open, and the next intake looks again. A
   * continue's run that held its changes on a turn of its own is tied where its end names the message (`#continued`). An attempt
   * dropped with no text saved leaves an empty reply Lumiverse kept only for the progress lines in its thinking: where
   * `lumiverse.reply.removeEmpty` is on (as shipped) it is taken away, so the chat is left as a provider that failed, or a generation
   * stopped, before its first word leaves it (plan §10.10); else it stays, and the chat's page is told so.
   */
  async #ended(user: string, change: Ended): Promise<void> {
    const run: RunRecord | null = this.#d.runs.byGeneration(user, change.generation);
    if (run === null) {
      // An end heard while its intake goes on is recorded once that intake's run has given its reply; any other is not RPE's to record.
      if (this.#taking.has(change.generation)) this.#early.set(change.generation, change);
      return;
    }
    if (run.settled !== null) return;
    const store = this.#d.store.user(user);
    const live = this.#d.runs.running(user, run.turn);
    const held = live !== undefined && live.id === run.id ? live : undefined;
    // The end is recorded on the run going on now itself, so its own later record keeps it; else on the record as kept.
    const settle = (also: Partial<RunRecord> = {}): RunRecord => {
      const at = { ...also, settled: this.#d.clock.now() };
      return held !== undefined ? Object.assign(held, at) : { ...run, ...at };
    };
    const turn = store.turn(run.turn);
    if (turn === null || turn.status === "dropped") {
      const record = settle();
      await this.#d.writes.run((db) => this.#d.runs.put(db, record), "recording a generation's end");
      return;
    }
    const cut = change.stopped === true || run.finished === null;
    const message = run.kind === "impersonate" ? null : (change.message ?? (cut ? run.target : null));
    const reads = this.#d.reads();
    const saved = message === null || reads === null ? undefined : (await reads.messagesById(change.chat, [message]))[0];
    const written = saved === undefined ? undefined : writtenOf(run, saved);
    if (written === null) return;
    if (run.held !== null) {
      await this.#continued(user, run, run.held, held, settle, cut, saved !== undefined && written !== undefined ? { message: saved, text: written.text, date: written.date } : null);
      return;
    }
    if (saved === undefined || written === undefined || (cut && written.text === run.base)) {
      // An impersonation's draft that went out whole saves no message (plan §10.8 step 5): its run ends by itself before its attempt is
      // dropped, so it reads as the draft it released and is not stopped by the drop.
      if (run.kind === "impersonate" && !cut) await held?.over;
      // Saving nothing new, an attempt whose work RPH keeps to go on with stays, its changes staged, and is offered under its reply.
      const halt = cut ? await this.#resumableOf(run, held) : undefined;
      if (halt !== undefined) {
        await this.#halt(settle(), halt, saved?.id ?? run.target);
        return;
      }
      // Else it is dropped, and RPH told it left the path, so its jobs are cut off (plan §13.5).
      const record = settle();
      const dropped = await this.#d.writes.run((db) => {
        this.#d.runs.put(db, record);
        this.#d.halted.drop(db, user, run.turn);
        if (store.turn(run.turn)?.status !== "open") return false;
        store.dropTurn(run.turn);
        return true;
      }, "dropping an attempt that saved nothing");
      this.#stateChanged(run.chat);
      if (dropped) {
        await this.#d.harness().turnLeft({ user, chat: run.chat, session: run.session, turn: run.turn });
        this.#d.ledger?.turnLeft(user, run.chat, run.turn);
      }
      if (dropped && saved !== undefined && written !== undefined && written.text === "") await this.#dropEmpty(user, run, saved, written);
      return;
    }
    // A run that went on with its turn, after what its message held: Lumiverse saved that, the preset's join, then the reply (`#continued`).
    const joined = run.kind === "resume" && run.base !== "" ? joinOf(written.text, run.base, run.reply) : null;
    const record = settle(joined !== null ? { saved: null, base: run.base + joined } : { saved: written.text === run.base + run.reply ? null : written.text });
    // A reply cut short whose work RPH keeps to go on with stays offered under it; one that ended well, or can no longer go on, does not.
    const halt = cut ? await this.#resumableOf(record, held) : undefined;
    await this.#d.writes.run((db) => {
      store.tieTurn(run.turn, { message: saved.id, hash: textHash(written.text), date: written.date, status: cut ? "cut" : "done" });
      this.#d.runs.put(db, record);
      if (halt === undefined && !this.#heldWholeRest.has(`${user}\0${run.turn}`)) this.#d.halted.drop(db, user, run.turn);
      // Saved otherwise than released, beyond the prefill in front: a mark of its own on the turn (plan §10.8, R-25).
      if (record.saved !== null) this.#d.marks.set(db, user, [run.turn], "saved-otherwise", this.#d.clock.now());
    }, "tying a turn to its saved message");
    this.#stateChanged(run.chat);
    await this.#recordMessage(record, record.turn, { id: saved.id, hash: textHash(written.text), date: written.date });
    await this.#keepRecord(record);
    if (halt !== undefined) await this.#halt(record, halt, saved.id);
    else if (run.kind === "resume") TURN_HALTED_KIND.publish(this.#d.live, run.chat, { turn: run.turn, gone: true });
  }

  // ---------------------------------------------------------------- going on with a stopped turn

  /**
   * What RPH keeps of a run's turn to go on with, once the run is over: its answer for the run's session where it names this turn; none
   * for a run whose kind is not kept (a continue's, an impersonation's, a Settle now's), where this build keeps none, or where RPH cannot
   * be asked, which is logged.
   */
  async #resumableOf(run: RunRecord, held?: Run): Promise<ResumableTurn | undefined> {
    if (HALTABLE[run.kind] !== true || run.held !== null || run.session === CARRIED_SESSION) return undefined;
    await held?.over;
    const found = await this.#d.resumes.resumable({ user: run.user, chat: run.chat, session: run.session }).catch((error: unknown) => {
      this.#d.log.warn("RPH could not be asked whether a stopped turn's work can be gone on with; it is let go as before.", { turn: run.turn, error: words(error) });
      return undefined;
    });
    return found?.scope.turn === run.turn ? found : undefined;
  }

  /**
   * A turn whose run stopped is kept to go on with: its row (`turn_halted`) with the run, its message and the cause RPH gave, told on the
   * chat's live socket, and, where the chat's setting has the Assistant try first and it never tried this turn, handed to it.
   */
  async #halt(record: RunRecord, halt: ResumableTurn, message: string | null): Promise<void> {
    const row = { user: record.user, turn: record.turn, chat: record.chat, run: record.id, session: record.session, message, cause: halt.cause, at: halt.at };
    await this.#d.writes.run((db) => {
      this.#d.runs.put(db, record);
      this.#d.halted.put(db, row);
    }, "keeping a stopped turn to go on with");
    this.#stateChanged(record.chat);
    TURN_HALTED_KIND.publish(this.#d.live, record.chat, { turn: record.turn, message, cause: halt.cause });
    const kept = this.#d.halted.of(record.user, record.turn);
    if (kept !== null && kept.tried === null && halt.cause === "failed") this.#d.tryFirst?.(kept, halt);
  }

  /** The turn is no longer offered to go on with (it left the path, or was gone on with to its end): its row goes, and the chat is told. */
  async #unhalt(user: string, chat: string, turn: string): Promise<void> {
    if (this.#d.halted.of(user, turn) === null) return;
    await this.#d.writes.run((db) => this.#d.halted.drop(db, user, turn), "letting a stopped turn go");
    TURN_HALTED_KIND.publish(this.#d.live, chat, { turn, gone: true });
  }

  /** A turn a request goes on with, as the store holds it: the request is refused, in the reply-errors part's words, where it no longer can be. */
  async #resumedTurn(user: string, chat: string, turn: string | undefined, errors: LinesPart | undefined): Promise<TurnRow> {
    const row = turn === undefined ? null : this.#d.store.user(user).turn(turn);
    if (row === null || row.chat !== chat || row.status === "dropped" || row.joined !== null) throw new Error(replyErrorWords({ code: "resume", resume: { refused: "left" } }, errors) || "This turn can no longer be gone on with.");
    return row;
  }

  /**
   * The press waiting for the chat (`press`), left waiting: the intake takes it once it would let the chat's stopped turns go. `resuming`
   * is that press where this request is the one Lumiverse began for it (by the generation's id, which is awaited, since the request may
   * come before Lumiverse's answer to the start); null for any other request, whose arrival lets the press go.
   */
  async #askFor(user: string, chat: string, generation: string, signal: AbortSignal): Promise<{ press: GoOnAsk | undefined; resuming: GoOnAsk | null }> {
    const press = this.#asks.get(`${user}\u0000${chat}`);
    if (press === undefined || !(await unlessAborted(press.started, signal))) return { press, resuming: null };
    return { press, resuming: (await press.started) === generation ? press : null };
  }

  /** A request for a turn refused because RPE is stopping, in the turn-errors part's words; told in the log at info, since nothing of it was begun or changed. */
  async #refusedAsStopping(tag: { user: string; chat: string; kind: string; generation: string }): Promise<RefusedAsStopping> {
    const said = await turnErrorWords(this.#d.files, tag, "rpe_stopping");
    this.#d.log.info("A request for a turn came as RPE was stopping; nothing of it was begun or changed.", { chat: tag.chat, kind: tag.kind, generation: tag.generation });
    return new RefusedAsStopping(said);
  }

  /**
   * Every stopped turn of the chat let go (`letGo`): a turn begins in the chat that does not go on with one of them, so none can be gone
   * on with after it.
   */
  async #letGoChat(user: string, chat: string): Promise<void> {
    for (const row of this.#d.halted.ofChat(user, chat)) await this.letGo(user, chat, row.turn);
  }

  /**
   * Lets a stopped turn go: the offer ends, and an attempt that saved nothing is dropped with what it staged, RPH told it left the path,
   * and its empty reply taken away where `lumiverse.reply.removeEmpty` is on. A turn whose reply went out in part keeps that reply and
   * its changes. False where the turn was not kept to go on with.
   */
  async letGo(user: string, chat: string, turn: string): Promise<boolean> {
    if (this.#stopping) return false;
    const row = this.#d.halted.of(user, turn);
    if (row === null || row.chat !== chat) return false;
    await this.#d.harness().live.stopTurn(user, chat, turn).catch(() => false);
    if (this.#stopping) return false;
    // A direct discard has the same obligation to finish turnLeft as a new request.
    const prepared = this.#prepare();
    const release = this.#releaseHalted(row).finally(prepared);
    this.#track(release);
    return await release;
  }

  async #releaseHalted(row: HaltedRow): Promise<boolean> {
    const { user, chat, turn } = row;
    const store = this.#d.store.user(user);
    const dropped = await this.#d.writes.run((db) => {
      if (this.#stopping) return null;
      this.#d.halted.drop(db, user, turn);
      if (store.turn(turn)?.status !== "open") return false;
      store.dropTurn(turn);
      return true;
    }, "letting a stopped turn go");
    if (dropped === null) return false;
    this.#heldWholeRest.delete(`${user}\0${turn}`);
    this.#stateChanged(chat);
    TURN_HALTED_KIND.publish(this.#d.live, chat, { turn, gone: true });
    if (!dropped) return true;
    await this.#d.harness().turnLeft({ user, chat, session: row.session, turn });
    this.#d.ledger?.turnLeft(user, chat, turn);
    const run = this.#d.runs.reply(user, turn);
    const reads = this.#d.reads();
    if (run === null || row.message === null || reads === null) return true;
    const saved = (await reads.messagesById(chat, [row.message]).catch(() => []))[0];
    const written = saved === undefined ? null : writtenOf(run, saved);
    if (saved !== undefined && written !== null && written.text === "") await this.#dropEmpty(user, run, saved, written);
    return true;
  }

  /**
   * The chat's turns kept to go on with, each with what RPH keeps of it, the newest first; or one of them. A turn whose run goes on now
   * (a resume of it under way) is not offered; one RPH no longer keeps is let go (`letGo`).
   */
  async halted(user: string, chat: string, turn?: string): Promise<{ row: HaltedRow; resumable: ResumableTurn }[]> {
    const rows = turn === undefined ? this.#d.halted.ofChat(user, chat) : [this.#d.halted.of(user, turn)].filter((r): r is HaltedRow => r !== null && r.chat === chat);
    const out: { row: HaltedRow; resumable: ResumableTurn }[] = [];
    for (const row of rows) {
      if (this.#d.runs.running(user, row.turn) !== undefined) continue;
      const found = await this.#d.resumes.resumable({ user, chat, session: row.session }).catch(() => undefined);
      if (found?.scope.turn === row.turn) {
        out.push({ row, resumable: found });
      } else if (this.#heldWholeRest.has(`${user}\0${row.turn}`)) {
        const rec = this.#d.runs.record(user, row.turn);
        out.push({
          row,
          resumable: {
            scope: { user, chat, session: row.session, turn: row.turn },
            cause: row.cause,
            at: row.at,
            calls: rec?.usage?.calls ?? 0,
            usage: rec?.usage ?? { calls: 0, input: 0, cacheRead: 0, cacheWrite: 0, output: 0 },
            ms: rec !== null && rec.ended !== null && rec.started !== null ? Math.max(0, rec.ended - rec.started) : 0,
            shown: "",
            lead: { definition: "author", connection: "", model: "" },
            points: [],
            whole: true,
            parked: false,
          },
        });
      } else {
        await this.letGo(user, chat, row.turn);
      }
    }
    return out;
  }

  /**
   * Goes on with a stopped turn (Resume): Lumiverse is asked for the chat's reply again, and the request it sends for it goes on with the
   * turn's work (`play`). Where some of the reply went out and its message still shows it as it was saved, Lumiverse continues that
   * message and the rest is written after it (`keep`); else the message is regenerated, or where it is gone a reply is asked after the
   * player's message, and the reply is written whole (`drop`). Refused where the turn is not kept to go on with, a run of the chat goes
   * on, a press of the chat waits already, the point is none of the turn's, or Lumiverse would not begin the reply.
   */
  async goOn(user: string, chat: string, turn: string, options: Omit<ResumeOptions, "shown"> & { say?: string }): Promise<GoOnAnswer> {
    const key = `${user}\u0000${chat}`;
    if (this.#asks.has(key)) return { refused: "asked" };
    const stopping = async (): Promise<GoOnAnswer> => ({ refused: "not-started", words: await turnErrorWords(this.#d.files, { user, chat }, "rpe_stopping") });
    if (this.#stopping) return await stopping();
    if (this.#d.runs.ofChat(user, chat).length > 0 || this.#intakes.has(key)) return { refused: "running" };
    const [kept] = await this.halted(user, chat, turn);
    if (this.#stopping) return await stopping();
    if (kept === undefined) return { refused: this.#d.store.user(user).turn(turn)?.chat === chat ? "none" : "left" };
    const { row, resumable } = kept;
    if (options.from !== undefined && !resumable.points.some((p) => p.call === options.from)) return { refused: "point", call: options.from };
    const { say: rawSay, ...resumeOptions } = options;
    const say = typeof rawSay === "string" && rawSay.trim() !== "" ? rawSay.trim() : undefined;
    let fallbackSay: string | undefined;
    if (say !== undefined) {
      const lead = resumable.lead.definition || "author";
      const became = await this.#d.harness().live.tell(user, chat, `@${lead}`, say, { turn, wake: false, urgent: resumable.parked === true });
      if (became === false) fallbackSay = say;
    }
    const run = this.#d.runs.record(user, turn);
    const reads = this.#d.reads();
    const messageId = row.message ?? this.#d.store.user(user).turn(turn)?.message ?? null;
    const message = messageId === null || reads === null ? undefined : (await reads.messagesById(chat, [messageId]).catch(() => []))[0];
    const tied = this.#d.store.user(user).turn(turn);
    const text = message === undefined ? null : shownText(message);
    // Kept where the message shows, unchanged, what was saved of the reply.
    const keep = resumable.shown !== "" && message !== undefined && text !== null && tied?.hash !== null && tied?.hash === textHash(text);
    const as: GoOnAs = keep ? "continue" : message !== undefined ? "regenerate" : "new";
    const shown = keep ? "keep" : "drop";
    if (this.#stopping) return await stopping();
    const started = this.#d.startGeneration(user, chat, { type: as === "new" ? "normal" : as, message: message?.id ?? null, connection: run?.lvConnection ?? null });
    const ask: GoOnAsk = { turn, run: row.run, session: row.session, options: { ...resumeOptions, shown }, ...(fallbackSay !== undefined ? { say: fallbackSay } : {}), as, message: message?.id ?? null, base: keep && text !== null ? text : "", started: started.then((id) => id, () => null) };
    this.#asks.set(key, ask);
    try {
      return { started: { generation: await started, as, shown } };
    } catch (error) {
      if (this.#asks.get(key) === ask) this.#asks.delete(key);
      return { refused: "not-started", words: words(error) };
    }
  }

  /**
   * The reply a dropped attempt's generation staged and saved nothing in (plan §10.10 "Stop", "RPE restarted mid-turn"): Lumiverse takes
   * away its staged message, and its page a staged swipe, when a generation fails or is stopped before its first word, but keeps either
   * once thinking went out (`services/generate.service.ts:3590-3615`, `ws/useWebSocket.ts:258-266`), and the turn's progress lines are
   * thinking. Where `lumiverse.reply.removeEmpty` is on, a message of one swipe goes whole and a swipe of a message that has others goes
   * alone. One that stays (the setting off, or a removal that failed, logged) is told on the chat's live socket, so its page
   * says what to do with it.
   */
  async #dropEmpty(user: string, run: RunRecord, saved: LvMessage, written: LvMessage["saves"][number]): Promise<void> {
    const swipe = saved.saves.length === 1 ? null : saved.saves.indexOf(written);
    if (swipe === -1) return;
    const removed = await this.#d.removeEmptyReply(user, run.chat, saved.id, swipe).catch((error: unknown) => {
      this.#d.log.warn("The empty reply a turn left in the chat when it ended before a word of it went out could not be taken away; it stays until it is deleted in the chat.", { turn: run.turn, chat: run.chat, message: saved.id, error: words(error) });
      return false;
    });
    // What RPE holds of the chat follows what the drop left in it at once, as the next intake would find it: the empty reply where it
    // stands, with its line, or the reply its swipe was taken from as it shows again. Its pages then ask their lines again.
    await this.#atRest(user, run.chat, run.turn);
    this.#stateChanged(run.chat);
    if (removed !== true) EMPTY_REPLY_KIND.publish(this.#d.live, run.chat, { turn: run.turn, message: saved.id, off: removed === null });
  }

  /**
   * A continue's end (plan §10.8, §10.10 "Continue", R-192): the message Lumiverse names decides its turn, whatever its tag named. A
   * message a turn of the chat is tied to means that turn extended: the held turn joins it (`#join`), and it is tied again to the text
   * Lumiverse saved, cut short where the continue was stopped part-way. A message no turn of the chat is tied to (Lumiverse saved a new
   * one, or a reply a branch shares) means the held turn was a turn of its own, tied there with what its run changed, and the turn the
   * tag had named keeps its own message and changes as they were. Saving nothing new, the held turn's own rows go: where the end names
   * a turn's message its jobs' rows still join that turn, and it stays tied to what Lumiverse stored; else the held turn is dropped as
   * an attempt. Its text before the continue is what intake read where the end names the message the tag named, else that turn's as
   * RPE last kept it. The take-backs, the joins and the tie are one write.
   */
  async #continued(
    user: string,
    run: RunRecord,
    heldTurn: string,
    live: Run | undefined,
    settle: (also?: Partial<RunRecord>) => RunRecord,
    cut: boolean,
    written: { message: LvMessage; text: string; date: number | null } | null,
  ): Promise<void> {
    const store = this.#d.store.user(user);
    const tied = written === null ? null : this.#tiedTo(user, run.chat, written.message.id);
    const into = tied !== null && tied.turn.chat === run.chat && tied.turn.id !== heldTurn && (tied.turn.status === "done" || tied.turn.status === "cut") ? tied.turn : null;
    const kept = tied === null ? undefined : this.#d.runs.ofTurn(user, tied.turn.id).findLast((r) => r.kind !== "settle" && r.id !== run.id);
    const before = written === null || written.message.id === run.target ? run.base : kept === undefined ? "" : (kept.saved ?? kept.base + kept.reply);
    // A continue's text as Lumiverse saved it: what it went on, the preset's join, then the reply. A join is no difference, and a
    // continue that saved only its join saved nothing new (plan §10.8 step 4).
    const nothingNew = written !== null && (written.text === before || joinOf(written.text, before, "") !== null || (tied !== null && tied.turn.hash === textHash(written.text)));
    if (written === null || (cut && nothingNew)) {
      // Its own rows are taken back once its run, which may still be winding down, is over.
      if (into !== null) await live?.over;
      const record = settle();
      // Lumiverse saved its join after the text it went on: the turn is tied to what it stored, whether or not he had edited that text
      // before the continue (his edit was told to the continue's run), so the next turn hears of no edit that is only the join.
      const tiedAgain = written !== null && into !== null && written.text !== before;
      const dropped = await this.#d.writes.run((db) => {
        this.#d.runs.put(db, record);
        if (store.turn(heldTurn)?.status !== "open") return false;
        if (into === null) {
          store.dropTurn(heldTurn);
          return true;
        }
        // The held turn's own changes go first, which leave a job's; then the join moves what is left.
        store.takeBack(heldTurn, -1);
        this.#join(db, user, record, heldTurn, into.id);
        if (tiedAgain) store.tieTurn(into.id, { message: written.message.id, hash: textHash(written.text), date: written.date, status: into.status === "cut" ? "cut" : "done" });
        this.#d.runs.put(db, record);
        return false;
      }, "taking back a continue that saved nothing");
      this.#stateChanged(run.chat);
      if (tiedAgain && written !== null) await this.#recordMessage(record, record.turn, { id: written.message.id, hash: textHash(written.text), date: written.date });
      if (dropped) {
        await this.#d.harness().turnLeft({ user, chat: run.chat, session: run.session, turn: heldTurn });
        this.#d.ledger?.turnLeft(user, run.chat, heldTurn);
      }
      return;
    }
    const joined = joinOf(written.text, before, run.reply);
    const record = settle(joined !== null ? { saved: null, base: before + joined } : { base: before, saved: written.text === before + run.reply ? null : written.text });
    await this.#d.writes.run((db) => {
      if (store.turn(heldTurn)?.status !== "open") return;
      if (into !== null) this.#join(db, user, record, heldTurn, into.id);
      store.tieTurn(record.turn, { message: written.message.id, hash: textHash(written.text), date: written.date, status: cut ? "cut" : "done" });
      this.#d.runs.put(db, record);
      // Saved otherwise than released, beyond what it went on and the preset's join: a mark of its own on the turn (plan §10.8, R-25).
      if (record.saved !== null) this.#d.marks.set(db, user, [record.turn], "saved-otherwise", this.#d.clock.now());
    }, "tying a continue to its saved message");
    this.#stateChanged(run.chat);
    await this.#recordMessage(record, record.turn, { id: written.message.id, hash: textHash(written.text), date: written.date });
    // The turn's record is kept once both the run has ended and its turn is decided: here, where the run is over already; else at its end.
    if (this.#d.runs.running(user, record.turn)?.id !== record.id) await this.#keepRecord(record);
  }

  /** The message a turn was tied to, completing its record (`turn.json`, plan §5): one that cannot be written is logged, and the turn stands. */
  async #recordMessage(run: RunRecord, turn: string, message: TurnRecordMessage): Promise<void> {
    await mergeTurnRecord(this.#d.files, { user: run.user, chat: run.chat, session: run.session, turn }, { message }).catch((error: unknown) =>
      this.#d.log.error("A turn's record could not be completed with its message.", { turn, error: words(error) }),
    );
  }

  /**
   * A run's own entry in the record of the turn whose folder it played in (`turn.json`, plan §5; a continue's, its held turn's), beside
   * the turn's other runs, never over them: its timings, and the tokens each of its agents spent and all of them together, as RPH counted
   * them. One that cannot be written is logged, and the turn stands.
   */
  async #recordRun(run: Run): Promise<void> {
    const turn = run.held ?? run.turn;
    try {
      const usage = run.traceRun === null ? undefined : await this.#d.harness().usage.run(run.user, run.traceRun);
      const tokens = (u: Usage | null | undefined): TurnRecordTokens => ({ in: u?.input ?? 0, out: u?.output ?? 0, cacheRead: u?.cacheRead ?? 0 });
      await mergeTurnRecord(this.#d.files, { user: run.user, chat: run.chat, session: run.session, turn }, {
        run: {
          run: run.id,
          kind: run.kind,
          timings: { received: run.received, firstCall: run.firstCall, firstWord: run.firstWord, released: run.released, ended: run.ended },
          tokens: { agents: Object.fromEntries((usage?.agents ?? []).map((a) => [a.agent.id, tokens(a.usage)])), all: tokens(usage?.total ?? run.usage) },
        },
      });
    } catch (error) {
      this.#d.log.error("A turn's record could not be completed with its run.", { turn, run: run.id, error: words(error) });
    }
  }

  /**
   * A continue's held turn joins the turn Lumiverse's end decided it extended (plan §10.10, R-192 (e), (f), R-203), inside the caller's
   * write: the store's changes, the cast's and the story's among them, each checked again there; what the held turn was told is that
   * turn's told; the run names that turn from now on, its marks where its rows begin there, so the turn's counts are of the run's own
   * changes; and the turn's tokens are what all its runs spent, this one's among them.
   */
  #join(db: Database, user: string, run: RunRecord, held: string, into: string): void {
    const store = this.#d.store.user(user);
    const ownLast = store.changes(into).at(-1)?.ord ?? -1;
    const moved = store.joinTurn(held, into);
    this.#d.since.told(db, user, into, [...this.#d.since.toldTo(user, held)]);
    this.#d.marks.join(db, user, held, into);
    run.mark = (moved[0]?.ord ?? ownLast + 1) - 1;
    this.#d.runs.join(db, run, into);
    const spent = this.#d.runs.ofTurn(user, into).flatMap((r) => (r.usage === null ? [] : [r.usage]));
    if (spent.length > 0) store.updateTurn(into, { tokensIn: spent.reduce((n, u) => n + u.input, 0), tokensOut: spent.reduce((n, u) => n + u.output, 0) });
  }

  /**
   * Tells the chat's followers that its state changed: a turn joins the chat, or what an attempt recorded is taken back, only when
   * Lumiverse's end of its reply is heard, which can come after its run has ended.
   */
  #stateChanged(chat: string): void {
    this.#d.live.publish(chat, { kind: "state", data: {} });
  }

  /**
   * The Author's record of a tied turn, written to the turn's folder for a later turn carried in the records mode (`record.ts`): when
   * the turn is tied, and again when its run is over, since the run may record it after the reply. Either comes before the next turn of
   * the chat is answered, which waits for both. A record that cannot be written is logged; the turn stands.
   */
  async #keepRecord(run: RunRecord): Promise<void> {
    const status = this.#d.store.user(run.user).turn(run.turn)?.status;
    if (status !== "done" && status !== "cut") return;
    await writeTurnRecord(this.#d.files, this.#d.store, { user: run.user, chat: run.chat, session: run.session, turn: run.turn }).catch((error: unknown) =>
      this.#d.log.error("A turn's record could not be written to its folder.", { turn: run.turn, error: words(error) }),
    );
  }

  /**
   * A message deleted, an earlier reply's swipe flipped, or the empty reply a dropped turn left (or took away), with no turn of the chat
   * going on but the dropped one (`ending`), whose run may still be finishing: the path compared as a turn's intake compares it (keeping
   * its report with the chat, so the next turn's start still tells the Author, once), and the chat's notes put as they stand at its head
   * (plan §5.1, R-130); a note he changed in between stays as he left it. With a turn going on its own start puts the notes; a missed
   * event is caught up at the next start. `#catchUp` is not called here: it waits for `settled()`, which waits on this very work.
   */
  async #atRest(user: string, chat: string, ending: string | null = null): Promise<void> {
    const reads = this.#d.reads();
    const store = this.#d.store.user(user);
    const going = (): boolean => this.#generatingIn(user, chat).size > 0 || this.#d.runs.ofChat(user, chat).some((r) => r.turn !== ending);
    // Once RPE is stopping nothing more enters the chat's queue: the comparison is the next intake's, at RPE's next start.
    if (this.#stopping || reads === null || store.chat(chat) === null || going()) return;
    const intake = this.#queue(user, chat);
    try {
      if (intake.waiting) return;
      const steps = await reads.path(chat);
      if (steps === null) return;
      // A generation told begun while the path was read is the one to compare it, at its intake, with what it writes left out.
      if (going()) return;
      await this.#compare(user, chat, steps, null, null, store.heardCount(chat));
      await this.#d.notes.follow(user, chat, { turns: store.line(chat).map((l) => l.turn), branchOf: store.chat(chat)?.sourceChat ?? null });
    } finally {
      intake.done();
    }
  }

  /**
   * A message was deleted: the work of every turn tied to it is cancelled now, and RPH told; the next turn's comparison takes them off
   * the path without telling RPH again.
   */
  async #deleted(user: string, chat: string, message: string): Promise<void> {
    const store = this.#d.store.user(user);
    // What was heard of it goes, through the write queue as every change to the store does.
    const forgotten = this.#d.writes.run(() => store.heardDeleted(chat, message), "forgetting what was heard of a deleted message");
    const tied = store.chat(chat) === null ? [] : store.swipes(chat, message);
    const running = this.#d.runs.ofChat(user, chat).filter((r) => r.target === message);
    const turns = new Set([...tied.map((t) => t.id), ...running.map((r) => r.turn)]);
    const chatKey = `${user}\u0000${chat}`;
    const told = this.#deletedTold.get(chatKey) ?? new Set<string>();
    for (const turn of turns) told.add(turn);
    this.#deletedTold.set(chatKey, told);
    await Promise.all([forgotten, ...[...turns].map((turn) => this.#cancel(user, chat, turn))]);
    // A stopped turn whose empty reply was deleted holds no place to go on in, and is let go with what it staged.
    const halted = this.#d.halted.byMessage(user, chat, message);
    if (halted !== null) await this.letGo(user, chat, halted.turn);
  }
}
