// The Author's start view (`turn:start`, patch 4.01 task 4.57; `4.01-workflows.md` section 1,
// `4.01-context.md` section 2.1, `4.01-means.md` sections 5.2 and 5.11): laid out by
// `guidance/.prompts/start.md` for a standing lead definition in place of the legacy briefing, whole
// prompt and carried text.
//
// In the template's exact order:
//   1. The turn and how it came (`turn`, `turn_facts`, `workflow_asked`, `press`, `regenerate_words`,
//      `asked`, `previous.run.stopped`, `prefill`);
//   2. The player's message (`message`);
//   3. The last reply as it went out (`last_reply`), shown only where the Author's standing session's
//      own work no longer holds it (first standing piece, branch/handoff, edit or unplayed reply);
//   4. What changed since the Author's last work (`since`: each lane's last close line, what earlier
//      turns still owe and how many replies each lane is behind, work that ended, other items since,
//      and non-ordinary turn situations with the workflow that says how each is taken);
//   5. How far the player's understudy goes (`understudy`);
//   6. The player's settings that bear on this turn (`settings`);
//   7. Definitions kept whole from an earlier build (`whole_files`);
//   8. Neutral facts that bear on the turn (`lore.unindexed`, `cast.base.older`,
//      `cast.growth.proposed`, `history.unsummarized`);
//   9. Lore in play (`lore.new` laid whole when new or changed this turn; `lore.lines` as a single
//      line each for every other entry in play with its index gist, secrets and the Author's own
//      notes);
//  10. Files changed since last work (`files_changed`), files `stack.added` names for this turn's
//      kind (`files_added`), rules due (`rules_due`) and hooks (`hooks`);
//  11. "A call away" (`at_hand`): one line each for what is not laid whole (`prompt`, `world`,
//      `story`, `chat`, `cast`, `owed`, and on the first standing piece of a chat an earlier build
//      played, `carried` by shared window name so `window` opens it on demand);
//  12. The turn's folder (`turn_files`) and reply contract (`reply_contract`, `intent_path`).
//
// Nothing here authors prose for a model: every sentence comes from `guidance/.prompts/start.md`
// and its companion parts (`turn-facts.md`, `reply-contract.md`, `notices.md`).

import type {
  AgentRef,
  AttachMoment,
  DefinitionView,
  FactsPort,
  FilesPort,
  Harness,
  HistoryRange,
  JsonObject,
  Log,
  PromptMessage,
  Scope,
  SinceItem,
  TraceRecord,
  TurnKind,
} from "rp-harness/contract";
import { portTexts, readConfig } from "../app/config-read";
import { type Fields, type Guidance, loadGuidance, splitFile, type TemplatePart } from "../app/guidance";
import type { Setting } from "../app/setting-list";
import { CAST_PLAYER_MIND, CAST_UNDERSTUDY, chatLine, type UnderstudyMode, understudyOf } from "../cast";
import { sessionOf } from "../cast/ensemble";
import { castAt } from "../cast/path";
import { castingInForce, CastRecord, charactersOf, findCharacter, sheetSettings } from "../cast/record";
import type { TurnLoreMap } from "../lore/indexing";
import { JoinedTurnError, type Store, StoreInputError } from "../store";
import { storyAt } from "../story/path";
import { StoryRecord } from "../story/record";
import type { TreeFiles } from "../tree";
import type { TurnLedgerStore } from "./ledger";
import { leadNotes, type SceneKept } from "./lore-kept";
import type { Runs } from "./runs";
import { type TurnSettings, turnSettings } from "./settings";
import { stageAt } from "./stage";

/** The host view name the standing Author's `context.yml` names in `given:`. */
export const TURN_START_VIEW = "turn:start";

/** The prompt part that lays out `turn:start`. */
export const TURN_START_PART = "start";

/** How far the player's understudy goes (`cast.understudy`, `4.01-means.md` section 3.6). */
export type { UnderstudyMode };

/** One job or piece of background work that ended since the Author's last piece, for `since.ended`. */
export interface EndedWork {
  what: string;
  by?: string;
  state: string;
  report?: string;
  read?: string;
}

/**
 * What `TurnLane` gathers at intake for `turn:start`, held in memory for the turn until it settles:
 * the turn's own metadata, player message, last reply, what happened since, activated lore map and
 * scene diff, and any carried text read from an earlier build before the standing lead's first piece.
 */
export interface TurnStartSnapshot {
  kind: TurnKind;
  settle?: boolean;
  speaker: string | null;
  /** The chat message the reply goes into; null where none is known. */
  messageRef: string | null;
  /** Story time worded by the calendar; null where no clock is set. */
  storyTime: string | null;
  /** The parent turn id on the chat's path; null for the first turn or a swipe of it. */
  parent: string | null;
  /** Composer workflow choice (`depth` request); null where none. */
  workflowAsked: string | null;
  /** Panel press summary when the message came from a press; null where none. */
  press: string | null;
  /** Words typed with a regenerate or swipe; null where none. */
  regenerateWords: string | null;
  /** Other asks beside the player's words (already worded by `notices.md`). */
  asked: readonly string[];
  /** Prefill text the chat application puts before the reply; undefined where none. */
  prefill?: string;
  /** The player's message for this turn; null where the turn has none. */
  message: string | null;
  /** The last reply as it went out (or stands in the chat); null where there is no earlier reply. */
  lastReply: string | null;
  /** Raw `SinceItem`s (non-job items rendered into `since.items`, and all kinds for situation matching). */
  since: readonly SinceItem[];
  /** Background jobs that ended since the Author's last piece, for `since.ended`. */
  ended: readonly EndedWork[];
  /** Extra situations from `situationsOf(...)`. */
  situations: readonly string[];
  /** Prompt assembled by Lumiverse, for estimating `at_hand.prompt.tokens`. */
  promptTokens: number;
  /** Messages before the history window (`leftOut`), for `at_hand.chat.messages`. */
  chatBeforeMessages: number;
  /** Total messages on the chat's path, so `at_hand.chat` is emitted whenever the chat has messages. */
  chatMessages?: number;
  /** Activated lore map with `status`, index gist, secrets and overlays. */
  loreMap: TurnLoreMap | null;
  /** Scene lore diff, paired with `loreMap`. */
  scene: SceneKept | null;
  /** Raw activated texts from the prompt (fallback when `loreMap.activated` lacks `whole`/`text`). */
  heldLoreTexts: readonly string[];
  /** Text carried by the scene session from an earlier build, read at intake before the first standing piece. */
  carriedText?: string;
  /** Shared window name where `carriedText` was already written before `Harness.answer` began (`<lead>/carried`). */
  carriedWindow?: string;
  /** Optional files-changed text, rules-due text, or hooks text. */
  filesChanged?: string;
  rulesDue?: string;
  hooks?: string;
  /** Whether `# This turn` has already been delivered to the lead for this turn run. */
  delivered?: boolean;
}

/** In-memory holder of `TurnStartSnapshot`s, keyed by `${user}\0${turn}`. */
export class TurnStartStore {
  readonly #byTurn = new Map<string, TurnStartSnapshot>();

  #key(user: string, turn: string): string {
    return `${user}\u0000${turn}`;
  }

  set(user: string, turn: string, snapshot: TurnStartSnapshot): void {
    this.#byTurn.set(this.#key(user, turn), { ...snapshot, delivered: false });
  }

  get(user: string, turn: string): TurnStartSnapshot | undefined {
    return this.#byTurn.get(this.#key(user, turn));
  }

  delete(user: string, turn: string): void {
    this.#byTurn.delete(this.#key(user, turn));
  }
}

export interface TurnStartDeps {
  issue?: import("./authority").LeadIssuer["start"];
  store: Store;
  runs: Runs;
  files: TreeFiles;
  facts: FactsPort;
  ledger?: TurnLedgerStore;
  starts: TurnStartStore;
  harness(): Pick<Harness, "definitions" | "sessions">;
  kept(scope: Scope & { turn: string }): Promise<TraceRecord[]>;
  now(): number;
  log: Log;
}

/** Whether a definition is a whole-file definition kept from an earlier build (rather than a folder definition). */
export function isWholeFileDefinition(def: DefinitionView): boolean {
  return def.parts === undefined && def.sources === undefined;
}

/** Plain text of a `PromptMessage`, joining text parts with line breaks. */
export function promptMessageText(message: PromptMessage): string {
  return typeof message.content === "string"
    ? message.content
    : message.content
        .flatMap((part) => (part.type === "text" ? [part.text] : []))
        .join("\n");
}

/** Total character length of all prompt messages, for token estimation. */
export function promptChars(messages: readonly PromptMessage[]): number {
  let chars = 0;
  for (const m of messages) chars += promptMessageText(m).length;
  return chars;
}

/** Total messages before the prompt window, summed across `HistoryRange` stretches. */
export function leftOutMessages(leftOut: readonly HistoryRange[] | undefined): number {
  if (leftOut === undefined || leftOut.length === 0) return 0;
  let total = 0;
  for (const stretch of leftOut) {
    if ("from" in stretch && "to" in stretch) total += Math.max(0, stretch.to - stretch.from + 1);
  }
  return total;
}

/**
 * Reads `cast.understudy` from the scope's config levels (`4.01-means.md` §3.6, task 4.73 (a)),
 * carrying explicit `cast.playerMind` (`true` -> `"spirit"`, `false` -> `"off"`), defaulting to `"spirit"`.
 */
async function readUnderstudy(files: FilesPort, scope: Scope): Promise<UnderstudyMode> {
  try {
    const read = readConfig(await portTexts(files, scope), null, [CAST_UNDERSTUDY, CAST_PLAYER_MIND]);
    return understudyOf(read);
  } catch {
    // Config could not be parsed; fall through to the shipped default.
  }
  return "spirit";
}

/**
 * Writes the earlier build's carried text as a chat-scoped shared window (`<definition>/carried`) so
 * `window` opens it by name on demand without laying any of it whole (`4.57 (d)`). Uses no `turn`
 * stamp on its records so the carried window stands on every line of the chat.
 */
export async function prepareCarriedWindow(
  files: TreeFiles,
  scope: Scope,
  agent: Pick<AgentRef, "definition" | "key">,
  carriedText: string,
  now: number,
): Promise<string | null> {
  const places = await files.places(scope);
  const base = places.windows;
  if (base === undefined) return null;
  const name = `${agent.definition}/carried`;
  const folder = `${base}${name}/`;
  const existing = await files.read(scope, `${folder}record.jsonl`).catch(() => undefined);
  if (existing?.status === "read" && existing.text.trim() !== "") return name;
  const owner = agent.key !== undefined ? `@${agent.key}` : agent.definition;
  const readers = owner === agent.definition ? [] : [agent.definition];
  const records = [
    JSON.stringify({ n: 1, at: now, op: "made", by: "owner", life: "chat", owner, writers: [], readers }),
    JSON.stringify({ n: 2, at: now, op: "part", part: "carried", order: 1 }),
  ].join("\n") + "\n";
  const versions = JSON.stringify({ n: 3, at: now, by: "owner", part: "carried", version: 1, text: carriedText }) + "\n";
  const r1 = await files.write(scope, `${folder}record.jsonl`, { op: "write", text: records }, "harness");
  if (r1.status !== "written") return null;
  const r2 = await files.write(scope, `${folder}versions.jsonl`, { op: "write", text: versions }, "harness");
  if (r2.status !== "written") return null;
  return name;
}

/** Maximum characters kept for one ended job's inline report preview in `turn:start` (`since.ended`). */
const MAX_ENDED_REPORT_CHARS = 360;

/** Maximum `"player-edit"` lines kept inline before spilling the full list to `${places.turn}player-edits.md`. */
const MAX_INLINE_PLAYER_EDITS = 12;

/** Number of newest `"player-edit"` lines kept inline when `playerEditItems.length > MAX_INLINE_PLAYER_EDITS`. */
const KEPT_INLINE_PLAYER_EDITS = 10;

/** Maximum individual ended background job entries kept inline in `since.ended` before grouping older `"done"` jobs. */
const MAX_INLINE_ENDED_JOBS = 10;

/** Inline token budgets for whole `lore.new` entries in `turn:start`; oversized or overflow entries go to `lore.lines`. */
const MAX_INLINE_NEW_LORE_TOKENS = 3_000;
const MAX_SINGLE_NEW_LORE_TOKENS = 1_500;
const MAX_LORE_LINE_PREVIEW_CHARS = 180;

/** Collapses and bounds an ended job's report preview so `since.ended` never bloats `turn:start`. */
function boundEndedReport(report: string): { text: string; truncated: boolean } {
  const flat = report.replace(/\s+/g, " ").trim();
  if (flat.length <= MAX_ENDED_REPORT_CHARS) return { text: flat, truncated: false };
  return { text: `${flat.slice(0, MAX_ENDED_REPORT_CHARS - 1).trimEnd()}…`, truncated: true };
}

/** Strips trailing ` (<plays>)` suffix from an ended job's `what` label so older done jobs group by agent kind. */
function baseEndedAgent(what: string): string {
  const trimmed = what.trim();
  const paren = trimmed.indexOf(" (");
  const base = (paren > 0 && trimmed.endsWith(")") ? trimmed.slice(0, paren) : trimmed).trim();
  return base !== "" ? base : "background";
}

/** Bounds a long `since.ended` list to at most `MAX_INLINE_ENDED_JOBS` individual rows plus compact grouped summaries. */
function boundEndedWork(ended: readonly EndedWork[]): EndedWork[] {
  if (ended.length <= MAX_INLINE_ENDED_JOBS) return [...ended];
  const nonDoneIndices: number[] = [];
  const doneIndices: number[] = [];
  for (let i = 0; i < ended.length; i += 1) {
    if (ended[i]!.state === "done") doneIndices.push(i);
    else nonDoneIndices.push(i);
  }
  const keptNonDone = nonDoneIndices.slice(-MAX_INLINE_ENDED_JOBS);
  const remainingSlots = Math.max(0, MAX_INLINE_ENDED_JOBS - keptNonDone.length);
  const keptDone = remainingSlots > 0 ? doneIndices.slice(-remainingSlots) : [];
  const keptSet = new Set<number>([...keptNonDone, ...keptDone]);

  const omittedGroups = new Map<string, { agentKind: string; state: string; count: number }>();
  for (let i = 0; i < ended.length; i += 1) {
    if (keptSet.has(i)) continue;
    const item = ended[i]!;
    const agentKind = baseEndedAgent(item.what);
    const key = `${item.state}\0${agentKind}`;
    const existing = omittedGroups.get(key);
    if (existing !== undefined) existing.count += 1;
    else omittedGroups.set(key, { agentKind, state: item.state, count: 1 });
  }

  const summaries: EndedWork[] = [...omittedGroups.values()].map((g) => ({
    what: `${g.count} earlier ${g.agentKind} ${g.count === 1 ? "job" : "jobs"}`,
    state: g.state,
  }));
  const kept = ended.filter((_, i) => keptSet.has(i));
  return [...summaries, ...kept];
}

/** Collapsed single-line preview (up to 180 chars) of an unindexed lore entry's text for `lore.lines`. */
function loreLinePreview(text: string): string | undefined {
  const flat = text.replace(/\s+/g, " ").trim();
  if (flat === "") return undefined;
  if (flat.length <= MAX_LORE_LINE_PREVIEW_CHARS) return flat;
  const head = flat.slice(0, MAX_LORE_LINE_PREVIEW_CHARS);
  const sentence = /[.!?](?:\s|$)/.exec(head);
  if (sentence !== null && sentence.index + 1 >= 20) {
    return head.slice(0, sentence.index + 1).trim();
  }
  return `${flat.slice(0, MAX_LORE_LINE_PREVIEW_CHARS - 1).trimEnd()}…`;
}

/** One concise line from a standing lane session's closing words (`since.lanes`). */
function closingLine(words: string): string {
  const lines = words
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "");
  const picked = lines.at(-1) ?? "";
  return picked.length > 240 ? `${picked.slice(0, 237)}...` : picked;
}

/** What a whole-file definition's `speaks:` / `starts:` holds back, as one concise line. */
function holdsBackOf(def: DefinitionView): string | undefined {
  const parts: string[] = [];
  if (def.speaks !== undefined) {
    const unique = [...new Set(def.speaks)];
    parts.push(`speaks only to ${unique.join(", ") || "none"}`);
  }
  if (def.starts !== undefined) {
    const unique = [...new Set(def.starts)];
    parts.push(`starts only ${unique.join(", ") || "none"}`);
  }
  return parts.length > 0 ? parts.join("; ") : undefined;
}

/** Reply-invalidating `since` kinds that mean the Author's previous piece no longer holds the reply as it stands. */
const REPLY_CHANGED_SINCE: ReadonlySet<string> = new Set(["edit", "saved-differs", "unplayed", "swipe", "restacked", "cut-short"]);

/** Fast token estimate of the chat's world state without running full world-state compilation. */
function estimateWorldTokens(store: Store, user: string, chat: string, turn: string | null, charsPerToken: number): number | undefined {
  const u = store.user(user);
  const c = u.chat(chat);
  if (c === null || c.revision === null) return undefined;
  try {
    const folded = turn === null ? u.headState(chat) : u.stateAt(turn);
    const chars = JSON.stringify(folded.state.world).length;
    return Math.max(1, Math.ceil(chars / charsPerToken));
  } catch (error) {
    if (error instanceof StoreInputError || error instanceof JoinedTurnError) return undefined;
    throw error;
  }
}

/** Fast token estimate of the chat's story record without running `storySoFar` layout. */
function estimateStoryTokens(store: Store, user: string, chat: string, turn: string | null, charsPerToken: number): number | undefined {
  const u = store.user(user);
  if (u.chat(chat) === null) return undefined;
  try {
    const record = StoryRecord.read(store, user, storyAt(u, chat, turn));
    if (record.items.size === 0) return undefined;
    let chars = 0;
    for (const item of record.items.values()) chars += JSON.stringify(item.fields).length;
    return Math.max(1, Math.ceil(chars / charsPerToken));
  } catch (error) {
    if (error instanceof StoreInputError || error instanceof JoinedTurnError) return undefined;
    throw error;
  }
}

/**
 * Collects Author `window` `let_go` notes on `lore:<id>` from earlier turns on the chat's path
 * (excluding the current turn), keyed by lore entry id.
 */
async function collectWindowLoreNotes(
  deps: TurnStartDeps,
  scope: Scope,
  ids: ReadonlySet<string>,
): Promise<Map<string, { turn: number; note: string }[]>> {
  const out = new Map<string, { turn: number; note: string }[]>();
  if (ids.size === 0) return out;
  const u = deps.store.user(scope.user);
  if (u.chat(scope.chat) === null) return out;
  const path = u.path(scope.chat);
  const turns = path.flatMap((step, i) => (step.turn !== null && step.turn !== scope.turn ? [{ turn: step.turn, number: i + 1 }] : []));
  for (const { turn, number } of turns) {
    const turnRuns = deps.runs.ofTurn(scope.user, turn);
    const session = turnRuns.at(-1)?.session ?? scope.session;
    const settles = new Set(turnRuns.flatMap((r) => (r.kind === "settle" && r.traceRun !== null ? [r.traceRun] : [])));
    let records: TraceRecord[];
    try {
      records = await deps.kept({ user: scope.user, chat: scope.chat, session, turn });
    } catch {
      continue;
    }
    const found = leadNotes(records, number, settles);
    for (const [id, notes] of found) {
      if (!ids.has(id)) continue;
      const list = out.get(id) ?? [];
      for (const n of notes) {
        if (!list.some((existing) => existing.turn === n.turn && existing.note === n.note)) list.push(n);
      }
      out.set(id, list);
    }
  }
  return out;
}

/**
 * Renders the host view `turn:start` using `guidance/.prompts/start.md`.
 * Returns `null` if the `start` prompt part is absent/off, or on a non-preview post-start wake of a
 * standing lead whose turn start has already been delivered or whose turn has already released/settled
 * (`4.01-context.md` §2.10: woken by words with no purpose named receives the words and nothing else new).
 */
export async function renderTurnStart(
  deps: TurnStartDeps,
  scope: Scope,
  agent: AgentRef,
  moment: AttachMoment,
  guidanceInput?: Guidance,
): Promise<string | null> {
  const isPreview = moment.preview === true || agent.id === "preview";
  const snap = scope.turn !== undefined ? deps.starts.get(scope.user, scope.turn) : undefined;
  if (!isPreview) {
    if (snap !== undefined) {
      if (snap.delivered === true) return null;
      if (snap.settle !== true && scope.turn !== undefined) {
        const releasedAt = deps.ledger !== undefined ? await deps.ledger.turnReleasedAt(scope.user, scope.turn) : null;
        const turnRow = deps.store.user(scope.user).turn(scope.turn);
        if (releasedAt !== null || (turnRow !== null && turnRow.message !== null)) return null;
      }
    } else if (moment.stretch !== undefined) {
      return null;
    }
  }

  const guidance = (guidanceInput ?? loadGuidance(deps.files, scope)).as(agent.definition);
  const startPart = await guidance.part(TURN_START_PART);
  if (startPart?.format !== "template") return null;

  const settings: TurnSettings = await turnSettings(deps.files, scope, deps.log);
  const count = (text: string): number => Math.ceil(text.length / settings.charsPerToken);
  const harness = deps.harness();

  // Turn identity & situations.
  const kind: TurnKind = snap?.kind ?? "new";
  const speaker = snap?.speaker ?? null;
  const storyTime = snap?.storyTime ?? null;
  const parent = snap?.parent ?? null;
  const sinceItems = snap?.since ?? [];
  const situationsRaw = snap?.situations ?? [];
  const allSituations = [...new Set([kind, ...sinceItems.map((i) => i.kind), ...situationsRaw])];

  // Read facts, definitions, workflows, stack, standing sessions, understudy, places, and companion parts in parallel.
  const [
    factValues,
    defs,
    workflows,
    stackParts,
    standingList,
    understudyMode,
    places,
    factsPart,
    contractPart,
    noticesPart,
  ] = await Promise.all([
    deps.facts.read(scope, ["previous.run.stopped", "lore.unindexed", "cast.base.older", "cast.growth.proposed", "history.unsummarized"], agent).catch((): Record<string, import("rp-harness/contract").FactValue> => ({})),
    harness.definitions.list(scope).catch(() => []),
    harness.definitions.workflows(scope).catch(() => []),
    harness.definitions.stack(scope, agent.definition, { situations: allSituations }).catch(() => []),
    harness.sessions.standing(scope.user, scope.chat).catch(() => []),
    readUnderstudy(deps.files, scope),
    deps.files.places(scope),
    guidance.part("turn-facts"),
    guidance.part("reply-contract"),
    guidance.part("notices"),
  ]);

  // 1. turn & turn_facts.
  const turnField: JsonObject = {
    kind,
    ...(speaker !== null ? { speaker } : {}),
    ...(storyTime !== null ? { story_time: storyTime } : {}),
  };
  let turnFactsText: string | undefined;
  if (factsPart?.format === "template") {
    const rendered = factsPart.render({
      kind,
      ...(snap?.settle === true ? { settle: true } : {}),
      ...(snap?.messageRef !== null && snap?.messageRef !== undefined ? { message: snap.messageRef } : {}),
    }).text.trim();
    if (rendered !== "") turnFactsText = rendered;
  }

  // 2. Player's message & 3. Last reply (shown only where the Author's own standing session no longer holds it).
  const isFirstStanding = moment.stretch?.first === true;
  const replyChanged = sinceItems.some((item) => REPLY_CHANGED_SINCE.has(item.kind));
  const sessionHoldsLastReply =
    !isFirstStanding &&
    moment.stretch !== undefined &&
    parent !== null &&
    moment.stretch.since === parent &&
    !replyChanged;
  const lastReplyText =
    snap?.lastReply !== undefined && snap.lastReply !== null && snap.lastReply.trim() !== "" && !sessionHoldsLastReply
      ? snap.lastReply
      : undefined;

  // 4. Since your last work: lanes, owed, ended, items, situations.
  const defByName = new Map(defs.map((d) => [d.name, d] as const));
  const sinceAt = moment.stretch?.sinceAt;
  const laneLines: JsonObject[] = [];
  for (const s of standingList) {
    if (s.key === agent.key || s.definition === agent.definition || s.plays !== undefined) continue;
    if (s.last === undefined) continue;
    const endedAt = s.last.ended ?? s.last.began;
    if (sinceAt !== undefined && endedAt < sinceAt) continue;
    const line = closingLine(s.last.words);
    if (line === "") continue;
    const def = defByName.get(s.definition);
    const laneName = def?.lane !== undefined && def.lane !== "none" ? `${def.lane} (${s.definition})` : s.definition;
    laneLines.push({ lane: laneName, line });
  }

  const owedRows = deps.ledger !== undefined ? deps.ledger.owedOnPath(scope.user, scope.chat, scope.turn) : [];
  const owedLines: JsonObject[] = owedRows.map((o) => ({
    turn: o.turn,
    lane: o.lane,
    what: o.person !== null ? `${o.item} (${o.person})` : o.item,
    ...(o.behind > 0 ? { behind: o.behind, ...(o.behind === 1 ? { one: true } : {}) } : {}),
  }));

  const endedLines: JsonObject[] = boundEndedWork(snap?.ended ?? []).map((e) => {
    const rawReport = e.report !== undefined && e.report.trim() !== "" ? e.report : undefined;
    const bounded = rawReport !== undefined ? boundEndedReport(rawReport) : undefined;
    const baseRead = e.read !== undefined && e.read !== "" ? e.read : e.by !== undefined && e.by !== "" ? `\`job_read\` with ${e.by}` : undefined;
    const read =
      baseRead !== undefined && bounded?.truncated === true && rawReport !== undefined
        ? `${baseRead}, ~${count(rawReport)} tokens`
        : baseRead;
    return {
      what: e.what,
      ...(e.by !== undefined ? { by: e.by } : {}),
      state: e.state,
      ...(bounded !== undefined && bounded.text !== "" ? { report: bounded.text } : {}),
      ...(read !== undefined && read !== "" ? { read } : {}),
    };
  });

  // Non-job since items go into `since.items`; job items are already rendered under `since.ended`.
  // Bound large bursts of `"player-edit"` bullets so `turn:start` stays compact and inline.
  const nonJobSince = sinceItems.filter((item) => item.kind !== "job" && item.text.trim() !== "");
  const playerEditItems = nonJobSince.filter((item) => item.kind === "player-edit");
  const otherSinceLines: string[] = [];
  if (playerEditItems.length > MAX_INLINE_PLAYER_EDITS) {
    const nonPlayerEditLines = nonJobSince.filter((item) => item.kind !== "player-edit").map((item) => item.text.trim());
    const playerEditTexts = playerEditItems.map((item) => item.text.trim());
    const playerEditsPath = places.turn !== undefined ? `${places.turn}player-edits.md` : undefined;
    let wroteFile = false;
    if (!isPreview && playerEditsPath !== undefined) {
      const fullText = `${playerEditTexts.map((line) => `- ${line}`).join("\n")}\n`;
      const written = await deps.files.write(scope, playerEditsPath, { op: "write", text: fullText }, "harness").catch(() => undefined);
      wroteFile = written?.status === "written";
    }
    const keptEdits = playerEditTexts.slice(-KEPT_INLINE_PLAYER_EDITS);
    const omittedCount = playerEditTexts.length - keptEdits.length;
    const summaryLine = `${omittedCount} earlier player edits before this turn (${playerEditTexts.length} in all)${wroteFile && playerEditsPath !== undefined ? `: \`${playerEditsPath}\`` : ""}.`;
    otherSinceLines.push(...nonPlayerEditLines, summaryLine, ...keptEdits);
  } else {
    otherSinceLines.push(...nonJobSince.map((item) => item.text.trim()));
  }

  // Non-ordinary situations paired with the workflow whose `situations:` matches them.
  const handedWorkflows = new Set(
    stackParts
      .filter((p) => p.kind === "workflow" && p.where === "briefing" && p.left === undefined && p.text !== undefined)
      .map((p) => (p.part.includes("/") ? p.part.slice(p.part.indexOf("/") + 1) : p.part)),
  );
  const situationLines: JsonObject[] = [];
  const seenSitPair = new Set<string>();
  for (const situation of allSituations) {
    if (situation === "new") continue;
    const matching = workflows.filter((w) => w.situations?.includes(situation));
    for (const wf of matching) {
      const pairKey = `${situation}\0${wf.name}`;
      if (seenSitPair.has(pairKey)) continue;
      seenSitPair.add(pairKey);
      situationLines.push({
        situation,
        workflow: wf.name,
        ...(handedWorkflows.has(wf.name) ? { given: true } : {}),
      });
    }
  }

  // 5. Understudy (first turn under `cast.understudy` tracked once per chat, task 4.73 (a)).
  let isFirstUnderstudy = false;
  if (deps.ledger !== undefined && scope.turn !== undefined) {
    isFirstUnderstudy =
      moment.preview === true
        ? deps.ledger.isFirstUnderstudyTurn(scope.user, scope.chat, scope.turn)
        : await deps.ledger.ensureFirstUnderstudyTurn(scope.user, scope.chat, scope.turn, understudyMode);
  } else {
    isFirstUnderstudy = isFirstStanding;
  }
  if (isFirstUnderstudy && noticesPart?.format === "lines") {
    const doesLine = noticesPart.line(`understudy_does_${understudyMode}`, {}) ?? "";
    const firstNotice = noticesPart.line("understudy_first", { value: understudyMode, does: doesLine });
    if (firstNotice !== undefined && firstNotice.trim() !== "" && !otherSinceLines.includes(firstNotice.trim())) {
      otherSinceLines.push(firstNotice.trim());
    }
  }
  const hasSince =
    laneLines.length > 0 ||
    owedLines.length > 0 ||
    endedLines.length > 0 ||
    otherSinceLines.length > 0 ||
    situationLines.length > 0;
  const sinceField: JsonObject | undefined = hasSince
    ? {
        ...(laneLines.length > 0 ? { lanes: { lines: laneLines } } : {}),
        ...(owedLines.length > 0 ? { owed: { lines: owedLines } } : {}),
        ...(endedLines.length > 0 ? { ended: { lines: endedLines } } : {}),
        ...(otherSinceLines.length > 0 ? { items: { lines: otherSinceLines } } : {}),
        ...(situationLines.length > 0 ? { situations: { lines: situationLines } } : {}),
      }
    : undefined;

  const understudyField: JsonObject = {
    [understudyMode]: true,
    ...(isFirstUnderstudy ? { first: true } : {}),
  };

  // 6. Settings that bear on this turn (including `cast.line` and on-stage cast allowed for `line` replies).
  const u = deps.store.user(scope.user);
  const chatRow = u.chat(scope.chat);
  const lineAllowedNames: string[] = [];
  if (settings.cast.line && chatRow !== null) {
    try {
      const allowed = await deps.store.afar(() => {
        const names: string[] = [];
        const stage = stageAt(deps.store, scope.user, scope.chat, scope.turn ?? null);
        if (stage !== null && stage.who.length > 0) {
          const chats = chatLine(u, scope.chat);
          const castRec = CastRecord.read(deps.store, scope.user, castAt(u, scope.chat, scope.turn ?? null));
          const seenLine = new Set<string>();
          for (const who of stage.who) {
            const character = findCharacter(deps.store.db, scope.user, chats, who);
            if (character === null || seenLine.has(character.id)) continue;
            const casting = castingInForce(castRec, character);
            if (casting === null || casting.as === "extra" || casting.parked) continue;
            const session = sessionOf(character, casting);
            if (session === null) continue;
            const sheet = sheetSettings(deps.store.db, scope.user, chats, character.id);
            if (!sheet.line) continue;
            seenLine.add(character.id);
            names.push(character.name);
          }
        }
        return names;
      });
      lineAllowedNames.push(...allowed);
    } catch (error) {
      if (!(error instanceof StoreInputError || error instanceof JoinedTurnError)) throw error;
      // Best-effort on-stage line trust resolution; omit when stage/cast cannot be folded.
    }
  }
  const settingsObj: JsonObject = {
    ...(settings.askAtOutline ? { ask_at_outline: true } : {}),
    ...(settings.replyPartsAtOnce > 1 ? { parts_at_once: settings.replyPartsAtOnce } : {}),
    ...(settings.replyReleaseParts ? { release_parts: true } : {}),
    ...(settings.permissions.engine === "never" ? { engine_off: true } : {}),
    ...(settings.permissions.engine === "confirm" ? { engine_confirm: true } : {}),
    ...(settings.permissions.story === "never" ? { story_off: true } : {}),
    ...(!settings.cast.line ? { line_off: true } : {}),
    ...(settings.cast.line && lineAllowedNames.length > 0 ? { line_allowed: lineAllowedNames.join(", ") } : {}),
  };
  const settingsField = Object.keys(settingsObj).length > 0 ? settingsObj : undefined;

  // 7. Definitions kept whole from an earlier build (excluding off definitions).
  const wholeFileLines: JsonObject[] = defs
    .filter((d) => !d.off && isWholeFileDefinition(d))
    .map((d) => {
      const holdsBack = holdsBackOf(d);
      return { name: d.name, ...(holdsBack !== undefined ? { holds_back: holdsBack } : {}) };
    });

  // 8. Neutral facts.
  const prevStopped = factValues["previous.run.stopped"]?.count ?? 0;
  const loreUnindexed = factValues["lore.unindexed"]?.count ?? 0;
  const castBaseOlderVal = factValues["cast.base.older"];
  const castGrowthVal = factValues["cast.growth.proposed"];
  const historyUnsumVal = factValues["history.unsummarized"];

  // 9. Lore in play: new/changed whole (within inline token budget) vs unchanged/overflow as a single line with index gist, secrets, and Author's notes.
  const loreNewEntries: JsonObject[] = [];
  const loreLineEntries: JsonObject[] = [];
  if (snap?.loreMap !== null && snap?.loreMap !== undefined) {
    const activatedById = new Map(snap.loreMap.activated.map((e, idx) => [e.id, { entry: e, heldText: snap.heldLoreTexts[idx] }] as const));
    type ClassifiedLore =
      | { mode: "new"; line: (typeof snap.loreMap.inPrompt)[number]; text: string; tokens?: number }
      | { mode: "line"; line: (typeof snap.loreMap.inPrompt)[number]; text?: string; tokens?: number };
    const classified: ClassifiedLore[] = [];
    const lineIds = new Set<string>();
    let inlineNewLoreTokens = 0;

    for (const line of snap.loreMap.inPrompt) {
      if (line.status === "same") {
        classified.push({ mode: "line", line, ...(line.tokens !== undefined ? { tokens: line.tokens } : {}) });
        lineIds.add(line.id);
      } else {
        const found = activatedById.get(line.id);
        const text = (found?.entry.whole ?? found?.entry.text ?? found?.heldText ?? "").trim();
        const entryTokens = line.tokens ?? (text !== "" ? count(text) : 0);
        const reportedTokens = line.tokens ?? (text !== "" ? count(text) : undefined);
        if (entryTokens <= MAX_SINGLE_NEW_LORE_TOKENS && inlineNewLoreTokens + entryTokens <= MAX_INLINE_NEW_LORE_TOKENS) {
          inlineNewLoreTokens += entryTokens;
          classified.push({ mode: "new", line, text, ...(reportedTokens !== undefined ? { tokens: reportedTokens } : {}) });
        } else {
          classified.push({ mode: "line", line, text, tokens: entryTokens });
          lineIds.add(line.id);
        }
      }
    }

    const windowNotes = await collectWindowLoreNotes(deps, scope, lineIds);

    for (const item of classified) {
      if (item.mode === "new") {
        loreNewEntries.push({
          id: item.line.id,
          title: item.line.title,
          ...(item.line.status === "changed" ? { changed: true } : {}),
          ...(item.tokens !== undefined ? { tokens: item.tokens } : {}),
          text: item.text,
        });
      } else {
        const { line } = item;
        const mergedNotes: { turn: number; note: string }[] = [];
        for (const n of line.notes ?? []) mergedNotes.push({ turn: n.turn, note: n.note });
        for (const n of windowNotes.get(line.id) ?? []) {
          if (!mergedNotes.some((existing) => existing.turn === n.turn && existing.note === n.note)) mergedNotes.push(n);
        }
        const secrets = line.secrets?.map((s) => ({
          id: s.id,
          ...(s.holders.length > 0 ? { holders: s.holders.join(", ") } : {}),
        }));
        const indexText =
          line.line !== undefined && line.line.trim() !== ""
            ? line.line.trim()
            : item.text !== undefined
              ? loreLinePreview(item.text)
              : undefined;
        loreLineEntries.push({
          id: line.id,
          title: line.title,
          ...(item.tokens !== undefined ? { tokens: item.tokens } : {}),
          ...(indexText !== undefined && indexText !== "" ? { index: indexText } : {}),
          ...(secrets !== undefined && secrets.length > 0 ? { secrets } : {}),
          ...(mergedNotes.length > 0 ? { notes: mergedNotes } : {}),
        });
      }
    }
  }
  const hasLoreInPlay = loreNewEntries.length > 0 || loreLineEntries.length > 0;
  const loreField: JsonObject | undefined =
    hasLoreInPlay || loreUnindexed > 0
      ? {
          ".": hasLoreInPlay,
          ...(loreUnindexed > 0 ? { unindexed: loreUnindexed } : {}),
          ...(loreNewEntries.length > 0 ? { new: { entries: loreNewEntries } } : {}),
          ...(loreLineEntries.length > 0 ? { lines: { entries: loreLineEntries } } : {}),
        }
      : undefined;

  const castObj: JsonObject = {};
  if (castBaseOlderVal !== undefined && castBaseOlderVal.count > 0) {
    const sources = Array.isArray(castBaseOlderVal.fields?.sources) ? castBaseOlderVal.fields.sources : [];
    castObj.base = { older: { ".": castBaseOlderVal.count, sources } };
  }
  if (castGrowthVal !== undefined && castGrowthVal.count > 0 && snap?.workflowAsked !== "ruling") {
    const names = (castGrowthVal.names ?? []).join(", ");
    castObj.growth = { proposed: { ".": castGrowthVal.count, names } };
  }
  const castField = Object.keys(castObj).length > 0 ? castObj : undefined;

  const historyField: JsonObject | undefined =
    historyUnsumVal !== undefined && historyUnsumVal.count > 0
      ? {
          unsummarized: {
            ".": historyUnsumVal.count,
            ...(historyUnsumVal.fields?.range !== undefined ? { range: historyUnsumVal.fields.range } : {}),
          },
        }
      : undefined;

  // 10. Files added by `stack.added` for this turn's kind/situations.
  const addedFileLines: JsonObject[] = [];
  for (const part of stackParts) {
    if (part.where !== "briefing" || part.left !== undefined || part.kind !== "instruction") continue;
    let about: string | undefined;
    if (part.text !== undefined) {
      try {
        const read = await deps.files.read(scope, part.path);
        if (read.status === "read") {
          const split = splitFile(read.text, part.path);
          if (typeof split.header.description === "string" && split.header.description.trim() !== "") {
            about = split.header.description.trim();
          }
        }
      } catch {
        // Header description optional.
      }
    }
    addedFileLines.push({
      name: part.part,
      ...(part.text !== undefined ? { tokens: count(part.text) } : {}),
      ...(about !== undefined ? { about } : {}),
      read: `\`file_read\` on \`${part.path}\``,
    });
  }

  // 11. "A call away" (`at_hand`).
  const promptTokens = snap?.promptTokens ?? 0;
  const hasWorld = chatRow !== null && chatRow.revision !== null;
  const { worldTokens, storyTokens } = await deps.store.afar(() => ({
    worldTokens: hasWorld ? estimateWorldTokens(deps.store, scope.user, scope.chat, scope.turn ?? null, settings.charsPerToken) : undefined,
    storyTokens: estimateStoryTokens(deps.store, scope.user, scope.chat, scope.turn ?? null, settings.charsPerToken),
  }));
  const chatBeforeMessages = snap?.chatBeforeMessages ?? 0;
  const chatTotalMessages = snap?.chatMessages ?? (chatRow !== null ? u.path(scope.chat).length : 0);
  const chatMessages = chatBeforeMessages > 0 ? chatBeforeMessages : chatTotalMessages;
  let castPeople = 0;
  if (chatRow !== null) {
    try {
      const chats = chatLine(u, scope.chat);
      castPeople = charactersOf(deps.store.db, scope.user, chats).length;
    } catch {
      castPeople = 0;
    }
  }

  // 4.57 (d): On the first standing piece in a chat an earlier build played, expose carried text as one line by name.
  let carriedField: JsonObject | undefined;
  if (isFirstStanding) {
    let carriedText = snap?.carriedText;
    if (carriedText === undefined && scope.session !== "") {
      carriedText = await harness.sessions.carried(scope, "continuing").catch(() => "");
    }
    if (carriedText !== undefined && carriedText.trim() !== "") {
      const windowName = snap?.carriedWindow ?? (await prepareCarriedWindow(deps.files, scope, agent, carriedText, deps.now()));
      if (windowName !== null) {
        carriedField = { tokens: count(carriedText), name: windowName };
      }
    }
  }

  const atHandObj: JsonObject = {
    ...(promptTokens > 0 ? { prompt: { tokens: promptTokens } } : {}),
    ...(hasWorld ? { world: { ".": true, ...(worldTokens !== undefined ? { tokens: worldTokens } : {}) } } : {}),
    ...(storyTokens !== undefined ? { story: { tokens: storyTokens } } : {}),
    ...(chatMessages > 0 ? { chat: { messages: chatMessages } } : {}),
    ...(castPeople > 0 ? { cast: { people: castPeople, ...(castPeople === 1 ? { one: true } : {}) } } : {}),
    ...(owedLines.length > 0 ? { owed: true } : {}),
    ...(carriedField !== undefined ? { carried: carriedField } : {}),
  };
  const atHandField = Object.keys(atHandObj).length > 0 ? atHandObj : undefined;

  // 12. Turn folder & reply contract / intent path.
  const leadDef = defByName.get(agent.definition);
  const conn = leadDef?.runsOn.connection;
  const form: "tags" | "two-step" =
    (conn !== null && conn !== undefined ? (settings.replyForms[conn.id] ?? settings.replyForms[conn.name]) : undefined) ??
    settings.replyForm;
  let replyContractText: string | undefined;
  let intentPath: string | undefined;
  if (contractPart?.format === "template") {
    const rendered = (contractPart as TemplatePart).render({
      form: { tags: form === "tags", two_step: form === "two-step" },
    }).text.trim();
    if (rendered !== "") replyContractText = rendered;
    const intentFile = typeof contractPart.header.intent_file === "string" && contractPart.header.intent_file !== "" ? contractPart.header.intent_file : undefined;
    if (form === "two-step" && intentFile !== undefined && places.turn !== undefined) {
      intentPath = `${places.turn}${intentFile}`;
    }
  }

  const fields: Fields = {
    turn: turnField,
    ...(turnFactsText !== undefined ? { turn_facts: turnFactsText } : {}),
    ...(snap?.workflowAsked !== null && snap?.workflowAsked !== undefined ? { workflow_asked: snap.workflowAsked } : {}),
    ...(snap?.press !== null && snap?.press !== undefined ? { press: snap.press } : {}),
    ...(snap?.regenerateWords !== null && snap?.regenerateWords !== undefined ? { regenerate_words: snap.regenerateWords } : {}),
    ...(snap !== undefined && snap.asked.length > 0 ? { asked: [...snap.asked] } : {}),
    ...(prevStopped > 0 ? { previous: { run: { stopped: prevStopped } } } : {}),
    ...(snap?.prefill !== undefined && snap.prefill !== "" ? { prefill: snap.prefill } : {}),
    ...(snap?.message !== null && snap?.message !== undefined && snap.message.trim() !== "" ? { message: snap.message } : {}),
    ...(lastReplyText !== undefined ? { last_reply: lastReplyText } : {}),
    ...(sinceField !== undefined ? { since: sinceField } : {}),
    understudy: understudyField,
    ...(settingsField !== undefined ? { settings: settingsField } : {}),
    ...(wholeFileLines.length > 0 ? { whole_files: { lines: wholeFileLines } } : {}),
    ...(loreField !== undefined ? { lore: loreField } : {}),
    ...(castField !== undefined ? { cast: castField } : {}),
    ...(historyField !== undefined ? { history: historyField } : {}),
    ...(snap?.filesChanged !== undefined && snap.filesChanged.trim() !== "" ? { files_changed: snap.filesChanged } : {}),
    ...(addedFileLines.length > 0 ? { files_added: { lines: addedFileLines } } : {}),
    ...(snap?.rulesDue !== undefined && snap.rulesDue.trim() !== "" ? { rules_due: snap.rulesDue } : {}),
    ...(snap?.hooks !== undefined && snap.hooks.trim() !== "" ? { hooks: snap.hooks } : {}),
    ...(atHandField !== undefined ? { at_hand: atHandField } : {}),
    ...(places.turn !== undefined ? { turn_files: places.turn } : {}),
    ...(replyContractText !== undefined ? { reply_contract: replyContractText } : {}),
    ...(intentPath !== undefined ? { intent_path: intentPath } : {}),
  };

  const issue = !isPreview && snap && await deps.issue?.(scope, agent, moment);
  const rendered = issue ? issue(outline_refs => startPart.render({ ...fields, outline_refs }).text) : startPart.render(fields).text.trim();
  if (rendered === "") return null;
  if (!isPreview && snap !== undefined) snap.delivered = true;
  return rendered;
}
