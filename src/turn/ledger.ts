// Each turn's ledger (patch 4.01 §4.1, 4.01-means.md §5.1, task 4.56): a turn is a tag on every
// piece of work, every write and every word said for it, and a small structured ledger that RPE keeps
// without embedding any trace. The ledger holds:
//   - the message and how the host sent it;
//   - the outline read from the shared window `turn.outlineWindow` names (`outline` as shipped): each
//     beat by its part's name, its first line as written, and the keys of the people it names
//     (`@character:<id>`, `@ensemble:<group>` — code reads keys and nothing else of a beat's prose);
//   - every piece of work tagged with the turn (whose, woken by whom, state, who waits on it, calls,
//     tokens, spend/cost, estimates and time), holding to 4.87's kill make-up rulings: a call's end is
//     counted once by `(run, agent, call)` even if told twice across a kill, a run ended by a kill
//     arrives under its own id with its spend belonging to its turn, and a call cut short with spend
//     unknown keeps its estimate as an estimate, never as money;
//   - what was said between sessions (who to whom, and the words);
//   - the reply's parts (who wrote each, the beats it tells, when each went out, the words its writer
//     ended with, and what was played for the user's character);
//   - each beat's hour (from `turn.hoursWindow` and 4.65's seam) and each beat's and table's spot
//     (4.65 / 4.68's seams);
//   - what is owed after the reply goes out, item by item, with the piece that closed each, where an
//     item closed by a piece of a turn that later leaves the chat's path opens again;
//   - Promises made by the turn, read directly from the store record and held nowhere in the ledger.
//
// A turn's lifecycle state is `open` until its reply is released, `replied` while anything is owed,
// and `settled` when nothing is owed.

import type { Database } from "bun:sqlite";
import type { AgentOperation, AgentRef, FilesPort, JobView, LiveApi, Log, Release, ReleasedPart, RunView, Scope, SharedWindowView, TraceRecord, Usage, UsageCost, WaitView, WindowsApi } from "rp-harness/contract";
import { appendScene, type SceneAdmission, type SceneMark } from "./scene-events/record";
import { markScene } from "./scene-events/owner-ledger";
import { portTexts, readConfig } from "../app/config-read";
import type { Setting } from "../app/setting-list";
import { groupAt } from "../cast/ensemble";
import { CAST_OBJECTIONS, CAST_PLAYER_MIND, CAST_UNDERSTUDY, type ObjectionMode, objectionsOf, type UnderstudyMode } from "../cast/kit";
import { CastRecord, type Character, charactersOf, chatLine, findCharacter } from "../cast/record";
import { castAt } from "../cast/path";
import { fieldsOf, sliceOf } from "../cast/fold";
import { landedItem, perceivedTurn } from "../cast/perceive";
import { isGone } from "../engine/scope";
import { own } from "../engine/pack-kit";
import { PLACE_OPS, placeSliceOf } from "../places/fold";
import { STORY_OPS } from "../story/fold";
import { keyedItemId, StoryRecord, untoldCommitments, type UntoldCommitment } from "../story/record";
import { storyAt } from "../story/path";
import { FINANCE_EVENTS } from "../shared/finance";
import { isRecord } from "../shared/json";
import type { ImprovisedStatus, ImproviseKind } from "../shared/improvise";
import { normalizeSourceKind } from "../shared/moves";
import { canonicalDefinitionName } from "../shared/session-name";
import { understudyFirstKvKey } from "../shared/state-view";
import { type ChangeRow, type Folded, JoinedTurnError, type Store, StoreInputError } from "../store";
import type { Writes } from "./kv";
import { digest } from "./evidence/scope";
import { projected, projectionFailed, traceKey, traceSelection } from "./trace-projection";
import { playedUnder, type RunKind, type RunRecord, type Runs } from "./runs";
import { ChatSessionNamer } from "./session-names";
import { turnSettings } from "./settings";
import { turnWholeFiles } from "./whole-files";

/** A turn's lifecycle state on its ledger (4.01 §4.1, task 4.56 (d)). */
export type LedgerTurnState = "open" | "replied" | "settled";

/** Where a piece of work tagged with a turn stands. */
export type LedgerPieceState = "working" | "waiting" | "done" | "failed" | "stopped";

/** The five beat fill marks settled by 4.01-tasks §1.4. */
export type BeatMode = "told" | "asked" | "campfire" | "tabletop" | "ruled";

const BEAT_MODES: ReadonlySet<string> = new Set<BeatMode>(["told", "asked", "campfire", "tabletop", "ruled"]);

/** The message that opened a turn and how the host sent it. */
export interface LedgerMessage {
  text: string | null;
  id: string | null;
  kind: RunKind;
  whole: boolean;
  speaker: string | null;
  target: string | null;
  swipe: number | null;
  workflow: string | null;
  feedback: string | null;
  received: number;
}

/** One beat (or `end`) of a turn's outline, read from `turn.outlineWindow`. */
export interface LedgerBeat {
  part: string;
  order: number;
  firstLine: string;
  mode: BeatMode | null;
  weighty: boolean;
  people: string[];
  locked: boolean;
  version: number;
  hour: string | null;
  spot: string | null;
}

/** The turn's outline read from the shared window `turn.outlineWindow` names. */
export interface LedgerOutline {
  window: string;
  present: boolean;
  locked: boolean;
  beats: LedgerBeat[];
}

/** One piece of work tagged with a turn. */
export interface LedgerPiece {
  id: string;
  run: string;
  agent: string;
  definition: string;
  key: string | null;
  plays: string | null;
  operation: AgentOperation | null;
  purpose: string | null;
  job: string | null;
  owed: boolean;
  wokenBy: string | null;
  window: string | null;
  state: LedgerPieceState;
  waitingOn: string[];
  waitedOnBy: string[];
  usage: Usage;
  cutShort: number;
  started: number;
  ended: number | null;
  ms: number;
  error: string | null;
}

/** Words said between sessions (or into a shared window) during a turn. */
export interface LedgerSpeech {
  from: string;
  to: string;
  window: boolean;
  text: string;
  wait: boolean;
  wake: boolean;
  at: number;
  run: string;
}

/** One part of a turn's reply. */
export interface LedgerReplyPart {
  part: string;
  order: number;
  by: AgentRef | null;
  beats: string[];
  releasedAt: number | null;
  length: number;
  writerWords: string | null;
  playedForUser: string | null;
}

/** A beat's hour, read from `turn.hoursWindow` or recorded by 4.65. */
export interface LedgerHour {
  beat: string;
  hour: string;
  window: string | null;
}

/** A beat's or table's spot, recorded by 4.65 / 4.68. */
export interface LedgerSpot {
  kind: "beat" | "table";
  key: string;
  spot: string;
  beat: string | null;
}

/** The piece that closed an owed item, with the turn that piece belongs to. */
export interface LedgerOwedClosure {
  piece: string;
  run: string;
  agent: string;
  turn: string;
  at: number;
}

/** One item owed after a reply goes out, resolved against the chat's current path. */
export interface LedgerOwedItem {
  item: string;
  lane: string;
  person: string | null;
  status: "open" | "begun" | "closed";
  closedBy: LedgerOwedClosure | null;
}

/** A Promise made by a turn, read from the store record and held nowhere in the ledger. */
export interface LedgerPromise {
  ref: string;
  name: string;
  kind: string;
  settled: string | null;
  owed: string[];
  delivered: boolean;
  /** Wall-clock ms when first promised (for "outstanding for {time}" on the Turn page). */
  at?: number;
  /** True when a delivery was begun and stopped before finishing (task 4.69 (g)). */
  begun?: boolean;
  /** True when a background delivery is waiting on the user's Confirm word (task 4.69 (h)). */
  waitingConfirm?: boolean;
  /** Failure reason when the latest delivery attempt failed (Promise still stands, task 4.69 (g)). */
  error?: string;
}

/** One draw or chance outcome recorded inside a turn's trial (kept or dropped). */
export interface LedgerTrialDraw {
  op: string;
  what: string;
  result: string;
  at?: string;
}

/** One named trial opened during a turn, kept on the ledger whether open, kept, or dropped (`4.01-means.md` §4.1, task 4.65 (f)). */
export interface LedgerTrial {
  name: string;
  who: string;
  status: "open" | "kept" | "dropped";
  at: string | null;
  for: string | null;
  table: boolean;
  draws: LedgerTrialDraw[];
}

/** One improvised change recorded during a turn (`4.67`: Accept / Mend / Strike). */
export interface LedgerImprovised {
  id: number;
  op: string;
  lane: string;
  what: string;
  who: string;
  near: string | null;
  box: string | null;
  kind?: ImproviseKind | null;
  status?: ImprovisedStatus;
}

/** One line said by a lane to a person during the turn (`4.01-tasks.md` §5.2 "Said to each person"). */
export interface LedgerSaidToPerson {
  personKey: string;
  personName: string;
  characterId?: string;
  fromKey: string;
  fromName: string;
  text: string;
  at: number;
}

/** A person's objection to what was settled for them (`cast.objections`, task 4.73 (d)). */
export interface LedgerObjection {
  id?: string;
  who: string;
  characterId?: string;
  words: string;
  status?: "open" | "kept" | "revised";
  mode?: ObjectionMode;
}

/** Persisted objection record kept in `turn_ledger_meta` (`kind = 'objection'`, `extra = chat`). */
export interface StoredObjection {
  id: string;
  chat: string;
  turn: string;
  who: string;
  characterId?: string;
  words: string;
  mode: ObjectionMode;
  status: "open" | "kept" | "revised";
  delivered: boolean;
  created: number;
  resolvedAt: number | null;
}

/** First-turn understudy tracking persisted once per chat in `kv` (`understudyFirstKvKey(chat)`). */
export interface FirstUnderstudyState {
  turn: string;
  value: UnderstudyMode;
  at: number;
  seen: boolean;
}

/** What a person was told had landed otherwise than they played it (seam for 4.72). */
export interface LedgerLandedOtherwise {
  who: string;
  characterId?: string;
  what: string;
}

/** A write that replaced a value a later turn had set (seam for 4.72). */
export interface LedgerOverwrittenLater {
  who: string;
  turn: string;
  what: string;
}

/** One engine fault line recorded via `friction` (`4.01-means.md` §4.11, task 4.70 (c)). */
export interface LedgerFault {
  id?: string;
  surface: string;
  needed: string;
  instead?: string;
  doneInPlace: string;
  by: string;
  at?: number;
}

/** Pre-resolved display name for any session/agent key appearing on the ledger. */
export interface LedgerNameEntry {
  displayName: string;
  characterId?: string;
  isUnderstudy?: boolean;
}

/** The complete ledger for a single turn: small, structured, with no trace embedded. */
export interface TurnLedger {
  turn: string;
  chat: string;
  state: LedgerTurnState;
  /** Whether any piece or standing stretch belonging to this turn is still active (`working` or `waiting`). */
  active?: boolean;
  releasedAt: number | null;
  wholeFiles: string[];
  engineOff: boolean;
  message: LedgerMessage;
  outline: LedgerOutline;
  pieces: LedgerPiece[];
  usage: Usage;
  said: LedgerSpeech[];
  saidToPeople: LedgerSaidToPerson[];
  parts: LedgerReplyPart[];
  hours: LedgerHour[];
  spots: LedgerSpot[];
  owed: LedgerOwedItem[];
  objections: LedgerObjection[];
  promises: LedgerPromise[];
  trials: LedgerTrial[];
  improvised: LedgerImprovised[];
  landedOtherwise: LedgerLandedOtherwise[];
  overwrittenLater: LedgerOverwrittenLater[];
  faults: LedgerFault[];
  names: Record<string, LedgerNameEntry>;
  /** Effective write permission for the `engine` lane on this chat (`auto`, `confirm`, or `never`; task 4.69 (h)). */
  enginePermission?: "auto" | "confirm" | "never";
}

// ---------------------------------------------------------------- pure parsing & aggregation

/** Stable piece id within a turn: URL-safe without slashes, unique per `(run, agent)`. */
export function pieceIdOf(run: string, agent: string, partition?: string): string {
  if (partition) return digest([partition, run, agent]);
  return `${run}::${agent}`;
}

/** Matches `@character:<id>` and `@ensemble:<group>` keys without consuming trailing sentence punctuation. */
const PEOPLE_KEY_RE = /@(?:character|ensemble):[A-Za-z0-9_-]+(?:[:.][A-Za-z0-9_-]+)*/g;

/** Extracts `@character:<id>` and `@ensemble:<group>` keys from a beat's text, deduplicated in order. Code reads keys and nothing else of prose (§1.4). */
export function extractPeopleKeys(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const match of text.matchAll(PEOPLE_KEY_RE)) {
    const key = match[0];
    if (!seen.has(key)) {
      seen.add(key);
      out.push(key);
    }
  }
  return out;
}

/** Parses the first non-empty line of an outline part: keeps the line verbatim and extracts its beat mark and optional `weighty` flag. */
export function parseBeatFirstLine(text: string): { firstLine: string; mode: BeatMode | null; weighty: boolean } {
  const firstLine = text.split(/\r?\n/).map((line) => line.trim()).find((line) => line !== "") ?? "";
  if (firstLine === "") return { firstLine: "", mode: null, weighty: false };
  const tokens = firstLine.toLowerCase().split(/[\s,;:|/()[\]]+/).filter((t) => t !== "");
  const mode = (tokens.find((t) => BEAT_MODES.has(t)) as BeatMode | undefined) ?? null;
  const weighty = tokens.includes("weighty");
  return { firstLine, mode, weighty };
}

/** Reads a turn's outline from its shared window (`turn.outlineWindow`): part name, first line as written, and people keys only. */
export function parseOutline(windowName: string, view: SharedWindowView | undefined): LedgerOutline {
  if (view === undefined) return { window: windowName, present: false, locked: false, beats: [] };
  const parts = [...view.parts].sort((a, b) => a.order - b.order || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const beats: LedgerBeat[] = parts.map((part) => {
    const latest = part.versions.at(-1);
    const text = latest?.text ?? "";
    const { firstLine, mode, weighty } = parseBeatFirstLine(text);
    return {
      part: part.name,
      order: part.order,
      firstLine,
      mode,
      weighty,
      people: extractPeopleKeys(text),
      locked: part.lock !== undefined || view.lock !== null,
      version: latest?.version ?? 0,
      hour: null,
      spot: null,
    };
  });
  return { window: windowName, present: true, locked: view.lock !== null, beats };
}

/** Reads beat hours from the shared window `turn.hoursWindow` (`sandbox` holds GM rulings `r01`… and beat hour parts named for each beat). */
export function parseHoursWindow(windowName: string, view: SharedWindowView | undefined, beatNames?: ReadonlySet<string>): LedgerHour[] {
  if (view === undefined) return [];
  const parts = [...view.parts].sort((a, b) => a.order - b.order || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const out: LedgerHour[] = [];
  for (const part of parts) {
    const isRuling = /^r\d+$/i.test(part.name);
    if (isRuling && (beatNames === undefined || !beatNames.has(part.name))) continue;
    const text = part.versions.at(-1)?.text ?? "";
    const first = text.split(/\r?\n/).map((line) => line.trim()).find((line) => line !== "") ?? "";
    if (first !== "") out.push({ beat: part.name, hour: first, window: windowName });
  }
  return out;
}

/** Normalizes a person reference into its standing key (`character:<id>` or `ensemble:<group>`); null for non-person keys. */
export function normalizePersonKey(raw: string, definition?: string): string | null {
  const clean = raw.trim().replace(/^@/, "");
  if (clean === "") return null;
  if (clean.startsWith("character:") || clean.startsWith("ensemble:")) return clean;
  if (definition === "ensemble") return `ensemble:${clean}`;
  if (definition === "character") return `character:${clean}`;
  return null;
}

/** Whether a reply part was written by a person speaking as themselves (character or ensemble playing their own persona). */
export function isPersonSpeakingAsSelf(by: AgentRef | null): boolean {
  if (by === null) return false;
  if (by.definition !== "character" && by.definition !== "ensemble") return false;
  if (by.plays !== undefined && by.plays.trim() !== "") return true;
  return by.key !== undefined && (by.key.startsWith("character:") || by.key.startsWith("ensemble:"));
}

interface CallLedgerRow {
  traceScope?: string;
  run: string;
  agent: string;
  call: number;
  calls: number;
  input: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
  reasoning: number | null;
  imageOutput: number | null;
  cost: UsageCost | null;
  estimated: { calls: number; input: number; output: number } | null;
  cutShort: boolean;
  ms: number;
  at: number;
}

const NO_USAGE: Usage = { calls: 0, input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };

/**
 * Sums call rows (already unique by `(run, agent, call)`) into `Usage`:
 * - reported tokens stay strictly separate from estimates;
 * - a call cut short with spend unknown shows its estimate as an estimate, never as money (`cost`);
 * - `cost` is present only when at least one call had known price or provider bill.
 */
export function mergeCallsUsage(rows: readonly CallLedgerRow[]): { usage: Usage; cutShort: number } {
  if (rows.length === 0) return { usage: { ...NO_USAGE }, cutShort: 0 };
  const usage: Usage = { ...NO_USAGE };
  let reasoning: number | undefined;
  let imageOutput: number | undefined;
  let cost: UsageCost | undefined;
  let hasCost = false;
  let allFromProvider = true;
  let unpricedCalls = 0;
  let estimated: { calls: number; input: number; output: number } | undefined;
  let cutShort = 0;

  for (const row of rows) {
    usage.calls += row.calls;
    usage.input += row.input;
    usage.cacheRead += row.cacheRead;
    usage.cacheWrite += row.cacheWrite;
    usage.output += row.output;
    if (row.reasoning !== null) reasoning = (reasoning ?? 0) + row.reasoning;
    if (row.imageOutput !== null) imageOutput = (imageOutput ?? 0) + row.imageOutput;
    if (row.cutShort) cutShort += 1;

    if (row.estimated !== null) {
      estimated ??= { calls: 0, input: 0, output: 0 };
      estimated.calls += row.estimated.calls;
      estimated.input += row.estimated.input;
      estimated.output += row.estimated.output;
    }

    // 4.87 ruling: a call cut short with spend unknown shows its estimate as an estimate, never as money.
    const unknownCutShort = row.cutShort && row.estimated !== null && row.input === 0 && row.output === 0 && row.cacheRead === 0 && row.cacheWrite === 0;
    if (row.cost !== null && !unknownCutShort) {
      hasCost = true;
      cost ??= { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };
      cost.input += row.cost.input;
      cost.output += row.cost.output;
      cost.cacheRead += row.cost.cacheRead;
      cost.cacheWrite += row.cost.cacheWrite;
      cost.total += row.cost.total;
      if (row.cost.billed !== undefined) cost.billed = (cost.billed ?? 0) + row.cost.billed;
      if (row.cost.unpriced !== undefined) unpricedCalls += row.cost.unpriced;
      if (row.cost.totalFromProvider !== true) allFromProvider = false;
    } else if (row.calls > 0 && !unknownCutShort) {
      allFromProvider = false;
      unpricedCalls += row.calls;
    }
  }

  if (reasoning !== undefined) usage.reasoning = reasoning;
  if (imageOutput !== undefined) usage.imageOutput = imageOutput;
  if (hasCost && cost !== undefined) {
    if (unpricedCalls > 0) cost.unpriced = unpricedCalls;
    if (allFromProvider && unpricedCalls === 0) cost.totalFromProvider = true;
    usage.cost = cost;
  }
  if (estimated !== undefined) usage.estimated = estimated;
  return { usage, cutShort };
}

/** Phase 1 of `promisesOfTurn`: extracts promise entries staged directly in `turn`'s applied changes (no fold). */
function stagedPromisesOfTurn(store: Store, user: string, turn: string): { byRef: Map<string, LedgerPromise>; createdByRef: Map<string, number> } | null {
  const u = store.user(user);
  if (u.turn(turn) === null) return null;
  const changes = u.changes(turn);
  const byRef = new Map<string, LedgerPromise>();
  const createdByRef = new Map<string, number>();

  const formatSettled = (raw: unknown): string | null => {
    if (typeof raw === "string" && raw.trim() !== "") return raw.trim();
    if (Array.isArray(raw)) {
      const parts = raw.filter((x): x is string => typeof x === "string" && x.trim() !== "").map((s) => s.trim());
      return parts.length > 0 ? parts.join("; ") : null;
    }
    return null;
  };

  // 1. Inspect changes recorded under `turn` that write or clear a Promise (`place.promise` or legacy `promised` fact/field).
  for (const c of changes) {
    if (!c.applied) continue;
    const isPromiseOp = c.op === PLACE_OPS.promise || c.op === "promise" || c.op.endsWith(".promise");
    const val = isRecord(c.value) ? c.value : null;
    const isPromisedFact = c.op === "store.fact" && val?.key === "promised";
    if (!isPromiseOp && !isPromisedFact && !(val !== null && isRecord(val.promised))) continue;
    const parsedFact = isPromisedFact && typeof val?.value === "string" ? parseJson<Record<string, unknown> | null>(val.value, null) : null;
    const src = parsedFact ?? (isRecord(val?.promised) ? val.promised : val);
    const ref = typeof src?.ref === "string" ? src.ref : typeof val?.about === "string" ? val.about : typeof src?.id === "string" ? src.id : `change:${c.id}`;
    if (!createdByRef.has(ref)) createdByRef.set(ref, c.created);
    if (src?.clear === true) {
      const prev = byRef.get(ref);
      if (prev !== undefined) prev.delivered = true;
      continue;
    }
    const name = typeof src?.name === "string" ? src.name : ref;
    const kind = typeof src?.what === "string" ? src.what : typeof src?.kind === "string" ? src.kind : "thing";
    const settled = formatSettled(src?.settled) ?? (typeof val?.value === "string" && parsedFact === null ? val.value : null);
    const owed = Array.isArray(src?.owed) ? src.owed.filter((x): x is string => typeof x === "string") : [];
    const prev = byRef.get(ref);
    const mergedSettled =
      prev !== undefined && prev.settled !== null && settled !== null && !prev.settled.includes(settled)
        ? `${prev.settled}; ${settled}`
        : (settled ?? prev?.settled ?? null);
    byRef.set(ref, {
      ref,
      name,
      kind,
      settled: mergedSettled,
      owed,
      delivered: owed.length === 0,
      at: createdByRef.get(ref),
    });
  }

  return { byRef, createdByRef };
}

/** Phase 2 of `promisesOfTurn`: reconciles fold-backed `place` area Promises at `turn` and chat head (may fold). */
function foldPromisesInto(
  store: Store,
  user: string,
  chat: string,
  turn: string,
  byRef: Map<string, LedgerPromise>,
  createdByRef: ReadonlyMap<string, number>,
): void {
  const u = store.user(user);
  const atTurn = u.stateAt(turn).state;
  const onChatPath = u.chat(chat) !== null && u.path(chat).some((e) => e.turn === turn);
  const atHead = onChatPath ? u.headState(chat).state : atTurn;
  const headDoc = store.env.worlds(atHead.world.revision);
  const headCtx = headDoc !== undefined ? store.env.registry.context(headDoc, atHead.world) : null;
  const isLiveAtHead = (ref: string): boolean => {
    if (headCtx === null) return true;
    if (ref.startsWith("place:")) return own(headCtx.world.places, ref.slice("place:".length)) !== undefined;
    if (ref.startsWith("entity:")) {
      const id = ref.slice("entity:".length);
      return own(atHead.world.entities, id) !== undefined && !isGone(atHead.world, id);
    }
    return true;
  };

  const headPromises = placeSliceOf(atHead).promises ?? {};
  const turnPromises = placeSliceOf(atTurn).promises ?? {};

  for (const [ref, mark] of Object.entries(turnPromises)) {
    if (mark.turn !== "" && mark.turn !== turn) continue;
    const stillAtHead = Object.hasOwn(headPromises, ref) && isLiveAtHead(ref);
    const settled = mark.settled.length > 0 ? mark.settled.join("; ") : null;
    const headMark = stillAtHead ? headPromises[ref] : undefined;
    byRef.set(ref, {
      ref,
      name: headMark?.name ?? mark.name,
      kind: headMark?.what ?? mark.what,
      settled: headMark !== undefined && headMark.settled.length > 0 ? headMark.settled.join("; ") : settled,
      owed: headMark !== undefined ? [...headMark.owed] : [...mark.owed],
      delivered: !stillAtHead,
      ...(createdByRef.has(ref) ? { at: createdByRef.get(ref) } : {}),
    });
  }

  // Reconcile fold-backed promises against head state (delivered if cleared at head or struck).
  for (const [ref, p] of byRef) {
    if (!Object.hasOwn(turnPromises, ref)) continue;
    if (!isLiveAtHead(ref) || !Object.hasOwn(headPromises, ref)) {
      p.delivered = true;
    } else {
      const hm = headPromises[ref];
      if (hm !== undefined) {
        p.delivered = false;
        p.owed = [...hm.owed];
        if (hm.settled.length > 0) p.settled = hm.settled.join("; ");
      }
    }
  }
}

/**
 * Reads Promises made by `turn` directly from the store record (never stored in the ledger, task 4.56 (b), 4.69 (f)).
 * Inspects `place.promise` changes staged on `turn` and the fold-backed `place` area slice at `turn` and chat head.
 */
export function promisesOfTurn(store: Store, user: string, chat: string, turn: string): LedgerPromise[] {
  const staged = stagedPromisesOfTurn(store, user, turn);
  if (staged === null) return [];
  const { byRef, createdByRef } = staged;
  // 2. Inspect fold-backed `place` area Promises at `turn` and at chat head (struck records filtered out).
  try {
    foldPromisesInto(store, user, chat, turn, byRef, createdByRef);
  } catch {
    // A turn whose state cannot be folded (e.g. dropped or missing revision) contributes no folded promises.
  }

  return [...byRef.values()];
}

/**
 * Async off-thread variant of `promisesOfTurn`: runs the `stateAt(turn)` + `headState(chat)` promise extraction
 * inside `store.afar(...)` so callers like `TurnLedgerStore.read` never trigger main-thread cold or long folds.
 */
export async function promisesOfTurnOffThread(store: Store, user: string, chat: string, turn: string): Promise<LedgerPromise[]> {
  const staged = stagedPromisesOfTurn(store, user, turn);
  if (staged === null) return [];
  const { byRef, createdByRef } = staged;
  try {
    const folded = await store.afar(() => {
      const copy = new Map<string, LedgerPromise>([...byRef.entries()].map(([k, v]) => [k, { ...v, owed: [...v.owed] }]));
      foldPromisesInto(store, user, chat, turn, copy, createdByRef);
      return copy;
    });
    return [...folded.values()];
  } catch (error) {
    if (!(error instanceof StoreInputError || error instanceof JoinedTurnError)) throw error;
    // A turn whose state cannot be folded (e.g. dropped or missing revision) contributes no folded promises.
    return [...byRef.values()];
  }
}

// ---------------------------------------------------------------- SQLite row shapes

interface LedgerRow {
  turn: string;
  chat: string;
  session: string;
  message: string;
  released_at: number | null;
  created: number;
}

interface PieceRow {
  trace_scope?: string;
  turn: string;
  id: string;
  run: string;
  agent: string;
  definition: string;
  key: string | null;
  plays: string | null;
  operation: string | null;
  purpose: string | null;
  job: string | null;
  owed: number;
  woken_by: string | null;
  window: string | null;
  state: string;
  waiting_on: string;
  started: number;
  ended: number | null;
  error: string | null;
  listed_turns: string | null;
}

interface CallDbRow {
  trace_scope?: string;
  turn: string;
  run: string;
  agent: string;
  call: number;
  calls: number;
  input: number;
  cache_read: number;
  cache_write: number;
  output: number;
  reasoning: number | null;
  image_output: number | null;
  cost: string | null;
  estimated: string | null;
  cut_short: number;
  ms: number;
  at: number;
}

interface SpeechDbRow {
  from: string;
  to: string;
  is_window: number;
  text: string;
  wait: number;
  wake: number;
  at: number;
  run: string;
}

interface PartDbRow {
  part: string;
  ord: number;
  by_ref: string | null;
  beats: string;
  released_at: number | null;
  length: number;
  writer_words: string | null;
  played_for_user: string | null;
}

interface MetaDbRow {
  kind: string;
  key: string;
  value: string;
  extra: string | null;
}

interface OwedDbRow {
  turn: string;
  chat: string;
  item: string;
  lane: string;
  person: string | null;
  created: number;
}

interface OwedCloseDbRow {
  turn: string;
  item: string;
  closing_turn: string;
  closing_piece: string;
  closing_run: string;
  closing_agent: string;
  at: number;
}

function parseJson<T>(raw: string | null, fallback: T): T {
  if (raw === null) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function readStringList(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter((v): v is string => typeof v === "string" && v.trim() !== "").map((v) => v.trim());
  if (typeof value === "string" && value.trim() !== "") return value.split(/[\s,]+/).filter((v) => v !== "");
  return [];
}

function callRowOf(r: CallDbRow): CallLedgerRow {
  return {
    traceScope: r.trace_scope,
    run: r.run,
    agent: r.agent,
    call: r.call,
    calls: r.calls,
    input: r.input,
    cacheRead: r.cache_read,
    cacheWrite: r.cache_write,
    output: r.output,
    reasoning: r.reasoning,
    imageOutput: r.image_output,
    cost: parseJson<UsageCost | null>(r.cost, null),
    estimated: parseJson<{ calls: number; input: number; output: number } | null>(r.estimated, null),
    cutShort: r.cut_short === 1,
    ms: r.ms,
    at: r.at,
  };
}

/** Setting definition for `offscreen.on`, read via config-read without importing the `company` zone. */
const OFFSCREEN_ON_DEF: Setting = {
  key: "offscreen.on",
  default: true,
  takes: { type: "yesNo" },
  perConnection: false,
  name: "Off-screen life",
  about: "",
  effect: "turn",
};

/** Maps a piece's definition/key to the owed lane it closes when begun for `owed`. */
function laneOfPiece(piece: Pick<PieceRow, "definition" | "key" | "operation">): "keeper" | "clerk" | "director" | "author" | null {
  const name = piece.key ?? piece.definition;
  if (name === "keeper" || piece.definition === "keeper") return "keeper";
  if (name === "clerk" || piece.definition === "clerk") return "clerk";
  if (name === "director" || piece.definition === "director") return "director";
  if (name === "author" || piece.definition === "author" || piece.operation === "lead") return "author";
  return null;
}

/** Normalizes a lane alias (`story`/`keeper`, `engine`/`clerk`, `roleplay`/`offstage`/`director`) to its canonical head lane name. */
export function normalizeOwedLane(raw: string): "keeper" | "clerk" | "director" | null {
  const clean = raw.trim().toLowerCase().replace(/^@/, "");
  if (clean === "story" || clean === "keeper" || clean === "cast") return "keeper";
  if (clean === "engine" || clean === "clerk") return "clerk";
  if (clean === "roleplay" || clean === "offstage" || clean === "director") return "director";
  return null;
}

/** The Clerk can check either half independently: a balanced posting is not its journal annotation. */
export function postingEvidence(change: ChangeRow) {
  const v = change.value;
  if (change.op === "post" && isRecord(v) && Array.isArray(v.lines)) return { group: v.group, lines: v.lines, memo: v.memo };
  if (change.op !== FINANCE_EVENTS.txn || !isRecord(v) || !isRecord(v.data)) return undefined;
  const { payer, counterparty, kind, status, settles, unpaid, move, memo } = v.data;
  return { group: v.group, payer, counterparty, kind, status, settles, unpaid, move, memo };
}

/** The Author can record the answer to a ruling without changing the story. A correction to another turn still counts. */
function ownRulingRecord(change: ChangeRow, turn: string): boolean {
  if (change.by !== "author" || change.job !== null || change.lane !== "story" || change.op !== STORY_OPS.write || !change.applied) return false;
  const write = change.value;
  if (!isRecord(write) || write.part !== "record" || write.item !== keyedItemId("record", turn) || !isRecord(write.value)) return false;
  return Object.entries(write.value).every(([field, text]) => ["intent", "decided", "why", "rulings", "next"].includes(field) && typeof text === "string");
}

/** Canonical head lane order for `turn.owed.untold.names` and summaries. */
const HEAD_LANES = ["keeper", "clerk", "director"] as const;

/** Max characters kept for a writer's ending words in the ledger so a whole chapter never bloats the ledger route. */
const MAX_WRITER_WORDS_CHARS = 500;
/** Max characters kept per speech text in the ledger so a 50-piece turn ledger stays compact. */
const MAX_SPEECH_CHARS = 400;

function trimCompact(text: string, max: number): string {
  const clean = text.trim();
  if (clean.length <= max) return clean;
  return `${clean.slice(0, max - 1).trimEnd()}…`;
}

/** Whether a line spoken to the keeper or Co-writer expresses an objection to what was settled for a person (`4.73 (d)`). */
function looksLikeObjection(text: string): boolean {
  const lower = text.toLowerCase();
  return (
    lower.includes("not what i would have done") ||
    lower.includes("not what they would have done") ||
    lower.includes("not what he would have done") ||
    lower.includes("not what she would have done") ||
    lower.includes("would not have done") ||
    lower.includes("wouldn't have done") ||
    lower.includes("out of character") ||
    /\bobjection\b/.test(lower)
  );
}

/** Active state tracked in memory for runs currently in flight; released as each run ends. */
interface LiveAgentState {
  user: string;
  chat: string | undefined;
  turn: string;
  run: string;
  agent: string;
  definition: string;
  key: string | null;
  plays: string | null;
  operation: AgentOperation | null;
  purpose: string | null;
  owed: boolean;
  lastText: string | null;
  waits: Map<string, string[]>;
  writeReplyCalls: Map<string, { part: string; beats: string[] }>;
  perceiveCalls: Map<string, { people: string[]; targetTurn: string | null }>;
  error: string | null;
}

export interface TurnLedgerDeps {
  db: Database;
  writes: Writes;
  store: Store;
  runs: Runs;
  files: FilesPort;
  windows: () => Pick<WindowsApi, "read">;
  live: () => Pick<LiveApi, "waiting" | "running">;
  now: () => number;
  log: Log;
  /** Optional hook to read Promises from the record (defaults to `promisesOfTurnOffThread`, extensible by 4.69). */
  readPromises?: (user: string, chat: string, turn: string) => LedgerPromise[] | Promise<LedgerPromise[]>;
  /** Optional callback whenever a chat's chip-visible state changes (first-turn understudy notice, objection ask chip, played_for). */
  changed?: (chat: string) => void;
  /** After commit, only to an independently authorized subscriber of this feed. */
  sceneChanged?: (chat: string, mark: SceneMark) => void;
  /** Optional callback when an objection should trigger Co-writer revision (`cast.objections === "revise"` or user pressed "Have that part written again"). */
  onObjectionRevise?: (input: { user: string; chat: string; turn: string; objection: StoredObjection }) => Promise<void> | void;
}

export class TurnLedgerStore {
  readonly #pending = new Set<Promise<unknown>>();
  readonly #runRoot = new Map<string, string>();
  readonly #agents = new Map<string, LiveAgentState>();
  readonly #agentLastText = new Map<string, string>();
  readonly #pendingStretch = new Map<string, { wokenBy: string | null; key: string; turn: string }>();
  readonly #jobMeta = new Map<string, { owed: boolean; purpose: string | null; wokenBy: string | null; brief: string; turn: string | undefined; chat: string | undefined }>();
  readonly #partBeats = new Map<string, string[]>();
  /** Ordered reply part names per `(user, turn)` as `reply:part(...)` / `write_reply` hands beats to them. */
  readonly #partOrder = new Map<string, string[]>();
  /** Agents/pieces actively writing the telling (reply prose) for a turn, for §5.7 narrator secret enforcement. */
  readonly #tellingWriters = new Set<string>();
  /** Per-turn serial queue so `onReleased` always creates owed rows before a trailing `agent_ended` closes `close`. */
  readonly #turnChain = new Map<string, Promise<unknown>>();
  /** Turns explicitly marked left in this process (supplements `store.path(chat)`). */
  readonly #leftTurns = new Set<string>();
  /** Listed turns captured when `turn:owed(<lane>)` renders before `agent_started` inserts the piece row. */
  readonly #pendingOwedTurns = new Map<string, string[]>();
  /** Head lanes for which an owed piece has been begun since a turn's release (immediate in-memory view, mirrored in `turn_ledger_meta`). */
  readonly #owedBegun = new Map<string, Set<string>>();
  /** Pre-reply staged change watermark (`maxOrd`, `at`) captured synchronously when a turn's reply goes out (RPE 4.75 `play_carry`). */
  readonly #releaseWatermark = new Map<string, { ord: number; at: number }>();
  /** Earlier attempt id carried onto a swipe/regenerate via `play_carry` (mirrored in `turn_ledger_meta`). */
  readonly #carriedFrom = new Map<string, string>();
  /** In-flight `workflow` tool calls keyed by `run\0callId` -> workflow name, committed on clean `tool_ended`. */
  readonly #workflowCalls = new Map<string, string>();
  /** Short-lived off-thread `ChatSessionNamer` cache per `(user, chat)` so `#handleTrace` never triggers synchronous folds. */
  readonly #namers = new Map<string, { mark: string; at: number; pending: Promise<ChatSessionNamer> }>();

  #namerOffThread(user: string, chat: string): Promise<ChatSessionNamer> {
    const key = `${user}\0${chat}`;
    const mark = this.d.store.markOf(user, chat);
    const now = this.d.now();
    const cached = this.#namers.get(key);
    if (cached !== undefined && cached.mark === mark && now - cached.at < 5_000) return cached.pending;
    const pending = ChatSessionNamer.createOffThread(this.d.store, user, chat).catch((err) => {
      if (this.#namers.get(key)?.pending === pending) this.#namers.delete(key);
      throw err;
    });
    this.#namers.set(key, { mark, at: now, pending });
    return pending;
  }

  constructor(private readonly d: TurnLedgerDeps) {}

  #track(p: Promise<unknown>): Promise<unknown> {
    this.#pending.add(p);
    void p.finally(() => this.#pending.delete(p));
    return p;
  }

  #queue(work: (db: Database) => void, label: string): Promise<void> {
    const p = projected(this.d.writes.run(work, label))
      .catch((error: unknown) => this.d.log.warn(`Turn ledger write failed (${label}).`, { error: error instanceof Error ? error.message : String(error) }));
    this.#track(p);
    return p;
  }

  #onTurn(user: string, turn: string, work: () => Promise<void>): Promise<void> {
    const key = `${user}\0${turn}`;
    const prev = this.#turnChain.get(key) ?? Promise.resolve();
    const next = projected(prev.catch(() => undefined).then(work))
      .catch((error: unknown) => this.d.log.warn("Turn ledger transition failed.", { turn, error: error instanceof Error ? error.message : String(error) }));
    this.#turnChain.set(key, next);
    this.#track(next);
    void next.finally(() => {
      if (this.#turnChain.get(key) === next) this.#turnChain.delete(key);
    });
    return next;
  }

  /** Resolves once all queued ledger writes and transitions have settled. */
  async settled(): Promise<void> {
    while (this.#pending.size > 0) await Promise.allSettled([...this.#pending]);
  }

  // ---------------------------------------------------------------- turn lifecycle & message

  /** Records the turn's header and message at intake; called inside a queued write. */
  beginTurn(db: Database, info: { user: string; turn: string; chat: string; session: string; message: LedgerMessage; understudy?: UnderstudyMode }): void {
    db.run(
      `INSERT INTO turn_ledger (user, turn, chat, session, message, released_at, created)
       VALUES (?, ?, ?, ?, ?, NULL, ?)
       ON CONFLICT (user, turn) DO UPDATE SET session = excluded.session, message = excluded.message`,
      [info.user, info.turn, info.chat, info.session, JSON.stringify(info.message), info.message.received],
    );
    if (info.understudy !== undefined) {
      this.ensureFirstUnderstudyTurnSync(db, info.user, info.chat, info.turn, info.understudy, info.message.received);
    }
  }

  /** Updates fields on the turn's message record (e.g., once answered user message id/text or workflow is known); inside a queued write. */
  updateMessage(db: Database, user: string, turn: string, patch: Partial<LedgerMessage>): void {
    const row = db.query<{ message: string }, [string, string]>("SELECT message FROM turn_ledger WHERE user = ? AND turn = ?").get(user, turn);
    if (row === null) return;
    const current = parseJson<LedgerMessage>(row.message, { text: null, id: null, kind: "new", whole: false, speaker: null, target: null, swipe: null, workflow: null, feedback: null, received: this.d.now() });
    const next: LedgerMessage = { ...current, ...patch };
    db.run("UPDATE turn_ledger SET message = ? WHERE user = ? AND turn = ?", [JSON.stringify(next), user, turn]);
  }

  /** Notes beats associated with a reply part (from `write_reply`, `TurnEvents.attachments`, or `reply:part`). */
  notePartBeats(user: string, turn: string, part: string, beats: readonly string[] | undefined): void {
    if (beats === undefined || beats.length === 0) return;
    const clean = [...new Set(beats.map((b) => b.trim()).filter((b) => b !== ""))];
    if (clean.length === 0) return;
    const turnKey = `${user}\0${turn}`;
    let orderList = this.#partOrder.get(turnKey);
    if (orderList === undefined) {
      orderList = [];
      this.#partOrder.set(turnKey, orderList);
    }
    if (!orderList.includes(part)) orderList.push(part);
    const ord = orderList.indexOf(part) + 1;
    this.#partBeats.set(`${user}\0${turn}\0${part}`, clean);
    void this.#queue((db) => {
      db.run("UPDATE turn_ledger_part SET beats = ? WHERE user = ? AND turn = ? AND part = ?", [JSON.stringify(clean), user, turn, part]);
      db.run("INSERT OR REPLACE INTO turn_ledger_meta (user, turn, kind, key, value, extra) VALUES (?, ?, 'part_beats', ?, ?, ?)", [
        user,
        turn,
        part,
        JSON.stringify(clean),
        String(ord),
      ]);
    }, "updating reply part beats");
  }

  /** Explicit beats already recorded for `part` on `turn`, or null when none were named yet. */
  beatsForPart(user: string, turn: string, part: string): string[] | null {
    const live = this.#partBeats.get(`${user}\0${turn}\0${part}`);
    if (live !== undefined && live.length > 0) return [...live];
    const meta = this.d.db
      .query<{ value: string }, [string, string, string]>("SELECT value FROM turn_ledger_meta WHERE user = ? AND turn = ? AND kind = 'part_beats' AND key = ?")
      .get(user, turn, part);
    if (meta !== null) {
      const parsed = parseJson<string[]>(meta.value, []);
      if (parsed.length > 0) return parsed;
    }
    const row = this.d.db
      .query<{ beats: string }, [string, string, string]>("SELECT beats FROM turn_ledger_part WHERE user = ? AND turn = ? AND part = ?")
      .get(user, turn, part);
    if (row !== null) {
      const parsed = parseJson<string[]>(row.beats, []);
      if (parsed.length > 0) return parsed;
    }
    return null;
  }

  /** Every beat id already handed to earlier reply parts of `turn` (excluding `part` itself). */
  beatsGivenBefore(user: string, turn: string, part: string): Set<string> {
    const out = new Set<string>();
    const turnKey = `${user}\0${turn}`;
    const orderList = this.#partOrder.get(turnKey);
    const targetIdx = orderList === undefined ? -1 : orderList.indexOf(part);
    // 1. In-memory parts recorded before `part` (or all recorded parts other than `part` when `part` is new).
    if (orderList !== undefined) {
      for (let i = 0; i < orderList.length; i++) {
        if (targetIdx >= 0 && i >= targetIdx) break;
        const other = orderList[i]!;
        if (other === part) continue;
        for (const b of this.#partBeats.get(`${turnKey}\0${other}`) ?? []) out.add(b);
      }
    }
    // 2. Persisted `turn_ledger_meta` (`part_beats`) entries recorded before `part`.
    const metaRows = this.d.db
      .query<{ key: string; value: string; extra: string | null }, [string, string]>(
        "SELECT key, value, extra FROM turn_ledger_meta WHERE user = ? AND turn = ? AND kind = 'part_beats' ORDER BY CAST(COALESCE(extra, '999999') AS INTEGER), rowid",
      )
      .all(user, turn);
    const targetMeta = metaRows.find((r) => r.key === part);
    const targetOrd = targetMeta !== undefined && targetMeta.extra !== null ? Number(targetMeta.extra) : Number.POSITIVE_INFINITY;
    for (const r of metaRows) {
      if (r.key === part) continue;
      const ord = r.extra !== null ? Number(r.extra) : 0;
      if (ord < targetOrd) {
        for (const b of parseJson<string[]>(r.value, [])) out.add(b);
      }
    }
    // 3. Persisted `turn_ledger_part` rows with earlier order.
    const partRows = this.d.db
      .query<{ part: string; ord: number; beats: string }, [string, string]>(
        "SELECT part, ord, beats FROM turn_ledger_part WHERE user = ? AND turn = ? ORDER BY ord, rowid",
      )
      .all(user, turn);
    const targetPartRow = partRows.find((r) => r.part === part);
    const targetPartOrd = targetPartRow !== undefined ? targetPartRow.ord : Number.POSITIVE_INFINITY;
    for (const r of partRows) {
      if (r.part === part) continue;
      if (r.ord < targetPartOrd) {
        for (const b of parseJson<string[]>(r.beats, [])) out.add(b);
      }
    }
    return out;
  }

  /** Records that `agent` is writing the telling (reply prose) for `turn`, for §5.7 narrator secret enforcement. */
  noteTellingWriter(user: string, turn: string, agent: Pick<AgentRef, "id" | "definition" | "key" | "plays">, partition?: string): void {
    this.#tellingWriters.add(`${user}\0${turn}\0${partition ?? ""}\0id:${agent.id}`);
    if (agent.key !== undefined && agent.key !== "") this.#tellingWriters.add(`${user}\0${turn}\0${partition ?? ""}\0key:${agent.key}`);
    if (agent.plays !== undefined && agent.plays !== "") this.#tellingWriters.add(`${user}\0${turn}\0${partition ?? ""}\0plays:${agent.plays}`);
    if (this.#tellingWriters.size > 1024) {
      const oldest = this.#tellingWriters.keys().next().value;
      if (oldest !== undefined) this.#tellingWriters.delete(oldest);
    }
  }

  /** Whether `agent` is known to be writing the telling (reply prose) for `turn`. */
  isTellingWriter(user: string, turn: string | undefined, agent: Pick<AgentRef, "id" | "definition" | "key" | "plays">, partition?: string): boolean {
    if (agent.definition === "narrator" || agent.key === "narrator") return true;
    if (turn === undefined) return false;
    if (this.#tellingWriters.has(`${user}\0${turn}\0${partition ?? ""}\0id:${agent.id}`)) return true;
    if (agent.key !== undefined && this.#tellingWriters.has(`${user}\0${turn}\0${partition ?? ""}\0key:${agent.key}`)) return true;
    if (agent.plays !== undefined && this.#tellingWriters.has(`${user}\0${turn}\0${partition ?? ""}\0plays:${agent.plays}`)) return true;
    const filter = traceKey(this.d.db, partition);
    const row = this.d.db
      .query<{ operation: string | null; purpose: string | null }, string[]>(
        "SELECT operation, purpose FROM turn_ledger_piece WHERE user = ? AND turn = ? AND agent = ?" + filter.where + " ORDER BY started DESC LIMIT 1",
      )
      .get(user, turn, agent.id, ...filter.args);
    if (row !== null && (row.operation === "writer" || row.purpose === "part" || row.purpose === "reply")) return true;
    return false;
  }

  /** Records a turn leaving the chat's path (swipe, delete, drop). */
  turnLeft(user: string, _chat: string, turn: string): void {
    this.#leftTurns.add(`${user}\0${turn}`);
  }

  // ---------------------------------------------------------------- seams for 4.58 / 4.65 / 4.68 / 4.72 / 4.73

  /** Seam for 4.65: records a beat's hour on the ledger (beside `turn.hoursWindow`). */
  async setBeatHour(user: string, turn: string, beat: string, hour: string): Promise<void> {
    await this.#queue((db) => {
      db.run("INSERT OR REPLACE INTO turn_ledger_meta (user, turn, kind, key, value, extra) VALUES (?, ?, 'hour', ?, ?, NULL)", [user, turn, beat, hour]);
    }, "recording beat hour on ledger");
  }

  /** Seam for 4.65 / 4.68: records a beat's or table's spot (and optional beat id for a table). */
  async setSpot(user: string, turn: string, kind: "beat" | "table", key: string, spot: string, beat: string | null = null): Promise<void> {
    await this.#queue((db) => {
      db.run("INSERT OR REPLACE INTO turn_ledger_meta (user, turn, kind, key, value, extra) VALUES (?, ?, ?, ?, ?, ?)", [user, turn, `spot:${kind}`, key, spot, beat]);
    }, "recording spot on ledger");
  }

  /** Resolves a beat id or table window name to its staged spot ref on the turn ledger (`turn_ledger_meta`); null when none is recorded. */
  async spotOf(user: string, turn: string, key: string): Promise<string | null> {
    await this.settled();
    const runs = this.d.runs.ofTurn(user, turn);
    const under = playedUnder(turn, runs);
    const jsonTurns = JSON.stringify(under);
    const direct = this.d.db
      .query<{ kind: string; value: string; extra: string | null }, [string, string, string]>(
        "SELECT kind, value, extra FROM turn_ledger_meta WHERE user = ? AND turn IN (SELECT value FROM json_each(?)) AND kind IN ('spot:table', 'spot:beat') AND key = ? ORDER BY CASE kind WHEN 'spot:table' THEN 0 ELSE 1 END LIMIT 1",
      )
      .get(user, jsonTurns, key);
    if (direct === null) return null;
    if (direct.value.trim() !== "") return direct.value.trim();
    if (direct.kind === "spot:table" && direct.extra !== null && direct.extra.trim() !== "") {
      const viaBeat = this.d.db
        .query<{ value: string }, [string, string, string]>(
          "SELECT value FROM turn_ledger_meta WHERE user = ? AND turn IN (SELECT value FROM json_each(?)) AND kind = 'spot:beat' AND key = ? LIMIT 1",
        )
        .get(user, jsonTurns, direct.extra.trim());
      if (viaBeat !== null && viaBeat.value.trim() !== "") return viaBeat.value.trim();
    }
    return null;
  }

  /** Seam for 4.65: records a table's beat association on the ledger, preserving any spot already recorded for that table. */
  async setTableBeat(user: string, turn: string, table: string, beat: string): Promise<void> {
    await this.#queue((db) => {
      const existing = db
        .query<{ value: string }, [string, string, string]>("SELECT value FROM turn_ledger_meta WHERE user = ? AND turn = ? AND kind = 'spot:table' AND key = ?")
        .get(user, turn, table);
      db.run("INSERT OR REPLACE INTO turn_ledger_meta (user, turn, kind, key, value, extra) VALUES (?, ?, 'spot:table', ?, ?, ?)", [user, turn, table, existing?.value ?? "", beat]);
    }, "recording table beat on ledger");
  }

  /** Resolves a beat id to its recorded hour from the turn ledger (`turn_ledger_meta`) or `turn.hoursWindow`; null when unknown. */
  async beatHour(user: string, chat: string, session: string, turn: string, beat: string): Promise<string | null> {
    await this.settled();
    const runs = this.d.runs.ofTurn(user, turn);
    const under = playedUnder(turn, runs);
    const row = this.d.db
      .query<{ value: string }, [string, string, string]>("SELECT value FROM turn_ledger_meta WHERE user = ? AND turn IN (SELECT value FROM json_each(?)) AND kind = 'hour' AND key = ?")
      .get(user, JSON.stringify(under), beat);
    if (row !== null && row.value.trim() !== "") return row.value.trim();
    if (session === "") return null;
    const scope: Scope & { turn: string } = { user, chat, session, turn };
    const settings = await turnSettings(this.d.files, scope, this.d.log).catch(() => null);
    const hoursName = settings?.hoursWindow ?? "sandbox";
    const view = await this.d.windows().read(scope, hoursName).catch(() => undefined);
    const found = parseHoursWindow(hoursName, view).find((h) => h.beat === beat);
    return found?.hour ?? null;
  }

  /** Whether a running piece or job recorded on the ledger is an off-stage run (`purpose === "offscreen"` / `"offstage"`). */
  isOffstagePiece(user: string, turn: string | undefined, agent: AgentRef, partition?: string): boolean {
    const filter = traceKey(this.d.db, partition);
    if (agent.job !== undefined) {
      const byJob = this.d.db
        .query<{ purpose: string | null }, string[]>("SELECT purpose FROM turn_ledger_piece WHERE user = ? AND job = ?" + filter.where + " LIMIT 1")
        .get(user, agent.job, ...filter.args);
      if (byJob?.purpose === "offscreen" || byJob?.purpose === "offstage") return true;
    }
    if (turn !== undefined) {
      const byAgent = this.d.db
        .query<{ purpose: string | null }, string[]>("SELECT purpose FROM turn_ledger_piece WHERE user = ? AND turn = ? AND agent = ?" + filter.where + " ORDER BY started DESC LIMIT 1")
        .get(user, turn, agent.id, ...filter.args);
      if (byAgent?.purpose === "offscreen" || byAgent?.purpose === "offstage") return true;
    }
    return false;
  }

  /** Whether `agent`'s standing session already ran a prior piece in any of `turns` (for `scene.opened.carried`, task 4.71 (e)). */
  hasPriorPieceInTurns(user: string, turns: readonly string[], agent: AgentRef, partition?: string): boolean {
    if (turns.length === 0) return false;
    const filter = traceKey(this.d.db, partition);
    const turnsJson = JSON.stringify(turns);
    const key = agent.key ?? (agent.plays !== undefined ? normalizePersonKey(agent.plays, agent.definition) : null);
    if (key !== null) {
      const byKey = this.d.db
        .query<{ n: number }, string[]>(
          "SELECT 1 AS n FROM turn_ledger_piece WHERE user = ? AND turn IN (SELECT value FROM json_each(?)) AND agent != ? AND key = ?" + filter.where + " LIMIT 1",
        )
        .get(user, turnsJson, agent.id, key, ...filter.args);
      if (byKey !== null) return true;
    }
    if (agent.plays !== undefined) {
      const byPlays = this.d.db
        .query<{ n: number }, string[]>(
          "SELECT 1 AS n FROM turn_ledger_piece WHERE user = ? AND turn IN (SELECT value FROM json_each(?)) AND agent != ? AND definition = ? AND plays = ?" + filter.where + " LIMIT 1",
        )
        .get(user, turnsJson, agent.id, agent.definition, agent.plays, ...filter.args);
      if (byPlays !== null) return true;
    }
    return false;
  }

  /** Records the chat's first turn under `cast.understudy` once in `kv` (sync, inside a queued write). Returns true iff this turn is that first turn. */
  ensureFirstUnderstudyTurnSync(db: Database, user: string, chat: string, turn: string, value: UnderstudyMode, at: number): boolean {
    const hasKv = db.query<{ n: number }, []>("SELECT count(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'kv'").get()?.n === 1;
    if (!hasKv) return false;
    const key = understudyFirstKvKey(chat);
    const existing = db.query<{ value: string }, [string, string]>("SELECT value FROM kv WHERE user = ? AND key = ?").get(user, key);
    if (existing !== null) {
      const parsed = parseJson<FirstUnderstudyState | null>(existing.value, null);
      return parsed !== null && parsed.turn === turn;
    }
    const state: FirstUnderstudyState = { turn, value, at, seen: false };
    db.run("INSERT OR IGNORE INTO kv (user, key, value) VALUES (?, ?, ?)", [user, key, JSON.stringify(state)]);
    return true;
  }

  /** Async wrapper for `ensureFirstUnderstudyTurnSync`, publishing a live state update when the first-turn notice opens. */
  async ensureFirstUnderstudyTurn(user: string, chat: string, turn: string, value: UnderstudyMode): Promise<boolean> {
    const key = understudyFirstKvKey(chat);
    const existing = this.d.db.query<{ value: string }, [string, string]>("SELECT value FROM kv WHERE user = ? AND key = ?").get(user, key);
    if (existing !== null) {
      const parsed = parseJson<FirstUnderstudyState | null>(existing.value, null);
      return parsed !== null && parsed.turn === turn;
    }
    let isFirst = false;
    await this.#queue((db) => {
      isFirst = this.ensureFirstUnderstudyTurnSync(db, user, chat, turn, value, this.d.now());
    }, "recording first understudy turn");
    if (isFirst) this.d.changed?.(chat);
    return isFirst;
  }

  /** Whether `turn` is the recorded first turn under `cast.understudy` for `chat` (read-only, for preview/checks). */
  isFirstUnderstudyTurn(user: string, chat: string, turn: string | undefined): boolean {
    if (turn === undefined) return false;
    const hasKv = this.d.db.query<{ n: number }, []>("SELECT count(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'kv'").get()?.n === 1;
    if (!hasKv) return false;
    const existing = this.d.db.query<{ value: string }, [string, string]>("SELECT value FROM kv WHERE user = ? AND key = ?").get(user, understudyFirstKvKey(chat));
    if (existing === null) return true;
    const parsed = parseJson<FirstUnderstudyState | null>(existing.value, null);
    return parsed !== null && parsed.turn === turn;
  }

  /** Marks the chat's first-turn understudy chip dismissed/seen. */
  async markUnderstudyNoticeSeen(user: string, chat: string): Promise<boolean> {
    const key = understudyFirstKvKey(chat);
    let updated = false;
    await this.#queue((db) => {
      const row = db.query<{ value: string }, [string, string]>("SELECT value FROM kv WHERE user = ? AND key = ?").get(user, key);
      if (row === null) return;
      const parsed = parseJson<FirstUnderstudyState | null>(row.value, null);
      if (parsed === null || parsed.seen) return;
      db.run("INSERT OR REPLACE INTO kv (user, key, value) VALUES (?, ?, ?)", [user, key, JSON.stringify({ ...parsed, seen: true })]);
      updated = true;
    }, "marking understudy notice seen");
    if (updated) this.d.changed?.(chat);
    return updated;
  }

  /** Seam for 4.73: records what the understudy played for the user's character in a reply part. */
  async setUserCharacterPlay(user: string, turn: string, part: string, what: string): Promise<void> {
    await this.#queue((db) => {
      db.run("UPDATE turn_ledger_part SET played_for_user = ? WHERE user = ? AND turn = ? AND part = ?", [what, user, turn, part]);
      db.run("INSERT OR REPLACE INTO turn_ledger_meta (user, turn, kind, key, value, extra) VALUES (?, ?, 'played_for_user', ?, ?, NULL)", [user, turn, part, what]);
    }, "recording user-character play on ledger");
  }

  /** Reads what the understudy played for the user's character in a reply part (`4.73` / `reply:part`), or null. */
  playedForUser(user: string, turn: string, part: string): string | null {
    const meta = this.d.db
      .query<{ value: string }, [string, string, string]>("SELECT value FROM turn_ledger_meta WHERE user = ? AND turn = ? AND kind = 'played_for_user' AND key = ?")
      .get(user, turn, part);
    if (meta !== null && meta.value.trim() !== "") return meta.value.trim();
    const row = this.d.db
      .query<{ played_for_user: string | null }, [string, string, string]>("SELECT played_for_user FROM turn_ledger_part WHERE user = ? AND turn = ? AND part = ?")
      .get(user, turn, part);
    return row !== null && row.played_for_user !== null && row.played_for_user.trim() !== "" ? row.played_for_user.trim() : null;
  }

  /**
   * Reads understudy lines/actions recorded during `turn` (optionally narrowed to specific `tables`, e.g. `play/b01`).
   * Returns `{ name, what }` or null when the understudy said/did nothing in those tables.
   */
  understudyPlayForTurn(user: string, turn: string, tables?: ReadonlySet<string>): { name: string; what: string } | null {
    const runs = this.d.runs.ofTurn(user, turn);
    const under = playedUnder(turn, runs);
    const rows = this.d.db
      .query<{ value: string }, [string, string]>(
        "SELECT value FROM turn_ledger_meta WHERE user = ? AND turn IN (SELECT value FROM json_each(?)) AND kind = 'understudy_table_play' ORDER BY rowid",
      )
      .all(user, JSON.stringify(under));
    let name = "";
    const lines: string[] = [];
    for (const r of rows) {
      const parsed = parseJson<{ name?: string; window?: string | null; text?: string } | null>(r.value, null);
      if (parsed === null || typeof parsed.text !== "string" || parsed.text.trim() === "") continue;
      if (tables !== undefined && tables.size > 0 && parsed.window !== null && parsed.window !== undefined && !tables.has(parsed.window)) continue;
      if (name === "" && typeof parsed.name === "string" && parsed.name.trim() !== "") name = parsed.name.trim();
      const t = parsed.text.trim();
      if (!lines.includes(t)) lines.push(t);
    }
    if (lines.length === 0) return null;
    return { name, what: trimCompact(lines.join(" / "), 400) };
  }

  /** Records a person's objection (`cast.objections`, task 4.73 (d)) on the turn's ledger, notifies chat if `ask`, and triggers revision callback if `revise`. */
  async recordObjection(input: {
    user: string;
    chat: string;
    turn: string;
    who: string;
    characterId?: string;
    words: string;
    mode?: ObjectionMode;
  }, source?: string): Promise<StoredObjection> {
    let mode: ObjectionMode | undefined = input.mode;
    if (mode === undefined) {
      try {
        const read = readConfig(await portTexts(this.d.files, { user: input.user, chat: input.chat, session: "" }), this.d.log, [CAST_OBJECTIONS, CAST_UNDERSTUDY, CAST_PLAYER_MIND]);
        mode = objectionsOf(read);
      } catch {
        mode = "kept";
      }
    }
    const namer = await this.#namerOffThread(input.user, input.chat);
    const resolved = namer.resolveRef(input.who);
    const whoName = resolved.displayName || input.who.trim();
    const characterId = input.characterId ?? resolved.characterId;
    const words = input.words.trim();
    const now = this.d.now();
    const id = source ? `obj-${source}` : `obj-${now.toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
    const stored: StoredObjection = {
      id,
      chat: input.chat,
      turn: input.turn,
      who: whoName,
      ...(characterId !== undefined ? { characterId } : {}),
      words,
      mode,
      status: mode === "kept" ? "kept" : mode === "revise" ? "revised" : "open",
      delivered: false,
      created: now,
      resolvedAt: mode === "ask" ? null : now,
    };
    let inserted = false;
    await this.#queue((db) => {
      inserted = db.run(
        "INSERT INTO turn_ledger_meta (user, turn, kind, key, value, extra) VALUES (?, ?, 'objection', ?, ?, ?) ON CONFLICT DO NOTHING",
        [input.user, input.turn, id, JSON.stringify(stored), input.chat],
      ).changes > 0;
    }, "recording character objection on ledger");
    if (!inserted) return stored;
    this.d.changed?.(input.chat);
    if (mode === "revise") {
      await this.d.onObjectionRevise?.({ user: input.user, chat: input.chat, turn: input.turn, objection: stored });
    }
    return stored;
  }

  /** Open `ask`-mode objections for `chat` whose turn is on the chat's path or still open. */
  openObjections(user: string, chat: string): StoredObjection[] {
    const s = this.d.store.user(user);
    if (s.chat(chat) === null) return [];
    const allowed = new Set<string>(s.path(chat).flatMap((e) => (e.turn === null ? [] : [e.turn])));
    for (const r of this.d.db.query<{ id: string }, [string, string]>("SELECT id FROM turn WHERE user = ? AND chat = ? AND status = 'open'").all(user, chat)) {
      allowed.add(r.id);
    }
    const rows = this.d.db
      .query<{ turn: string; value: string }, [string, string]>(
        "SELECT turn, value FROM turn_ledger_meta WHERE user = ? AND kind = 'objection' AND extra = ? ORDER BY rowid",
      )
      .all(user, chat);
    const out: StoredObjection[] = [];
    for (const r of rows) {
      const parsed = parseJson<StoredObjection | null>(r.value, null);
      if (parsed === null || parsed.status !== "open" || parsed.mode !== "ask") continue;
      if (r.turn !== "" && !allowed.has(r.turn)) continue;
      out.push(parsed);
    }
    return out;
  }

  /** Objections on `chat`'s path or open turns not yet laid before the Co-writer. */
  undeliveredObjections(user: string, chat: string): StoredObjection[] {
    const s = this.d.store.user(user);
    if (s.chat(chat) === null) return [];
    const allowed = new Set<string>(s.path(chat).flatMap((e) => (e.turn === null ? [] : [e.turn])));
    for (const r of this.d.db.query<{ id: string }, [string, string]>("SELECT id FROM turn WHERE user = ? AND chat = ? AND status = 'open'").all(user, chat)) {
      allowed.add(r.id);
    }
    const rows = this.d.db
      .query<{ turn: string; value: string }, [string, string]>(
        "SELECT turn, value FROM turn_ledger_meta WHERE user = ? AND kind = 'objection' AND extra = ? ORDER BY rowid",
      )
      .all(user, chat);
    const out: StoredObjection[] = [];
    for (const r of rows) {
      const parsed = parseJson<StoredObjection | null>(r.value, null);
      if (parsed === null || parsed.delivered) continue;
      if (r.turn !== "" && !allowed.has(r.turn)) continue;
      out.push(parsed);
    }
    return out;
  }

  /** Marks objections as laid before the Co-writer. */
  async markObjectionsDelivered(user: string, chat: string, ids: readonly string[]): Promise<void> {
    if (ids.length === 0) return;
    const set = new Set(ids);
    await this.#queue((db) => {
      const rows = db
        .query<{ turn: string; key: string; value: string }, [string, string]>(
          "SELECT turn, key, value FROM turn_ledger_meta WHERE user = ? AND kind = 'objection' AND extra = ?",
        )
        .all(user, chat);
      for (const r of rows) {
        if (!set.has(r.key)) continue;
        const parsed = parseJson<StoredObjection | null>(r.value, null);
        if (parsed === null || parsed.delivered) continue;
        db.run(
          "INSERT OR REPLACE INTO turn_ledger_meta (user, turn, kind, key, value, extra) VALUES (?, ?, 'objection', ?, ?, ?)",
          [user, r.turn, r.key, JSON.stringify({ ...parsed, delivered: true }), chat],
        );
      }
    }, "marking objections delivered to Co-writer");
  }

  /** Resolves an `ask`-mode objection when the player presses Keep it as theirs (`keep`) or Have that part written again (`revise`). */
  async resolveObjection(user: string, chat: string, turn: string, id: string, action: "keep" | "revise"): Promise<StoredObjection | null> {
    const row = this.d.db
      .query<{ turn: string; key: string; value: string }, [string, string, string]>(
        "SELECT turn, key, value FROM turn_ledger_meta WHERE user = ? AND kind = 'objection' AND key = ? AND extra = ?",
      )
      .get(user, id, chat);
    if (row === null) return null;
    const parsed = parseJson<StoredObjection | null>(row.value, null);
    if (parsed === null) return null;
    const nextStatus = action === "revise" ? "revised" : "kept";
    const updated: StoredObjection = {
      ...parsed,
      status: nextStatus,
      // Re-deliver to Co-writer when user explicitly chooses revision so Co-writer hears the user's decision.
      delivered: action === "revise" ? false : parsed.delivered,
      resolvedAt: this.d.now(),
    };
    await this.#queue((db) => {
      db.run(
        "INSERT OR REPLACE INTO turn_ledger_meta (user, turn, kind, key, value, extra) VALUES (?, ?, 'objection', ?, ?, ?)",
        [user, row.turn || turn, row.key, JSON.stringify(updated), chat],
      );
    }, "resolving character objection");
    this.d.changed?.(chat);
    if (action === "revise") {
      await this.d.onObjectionRevise?.({ user, chat, turn: row.turn || turn, objection: updated });
    }
    return updated;
  }

  /** Seam for 4.58: registers the list of turns an owed piece's start listed so its clean end closes them all. */
  async recordOwedStart(user: string, info: { run?: string; agent: string; job?: string; turns: readonly string[] }, partition?: string): Promise<void> {
    const filter = traceKey(this.d.db, partition);
    const clean = [...new Set(info.turns.filter((t) => t !== ""))];
    if (clean.length === 0) return;
    if (info.job !== undefined) this.#pendingOwedTurns.set(`${user}\0${partition ?? ""}\0job:${info.job}`, clean);
    this.#pendingOwedTurns.set(`${user}\0${partition ?? ""}\0agent:${info.agent}`, clean);
    if (this.#pendingOwedTurns.size > 512) {
      const oldest = this.#pendingOwedTurns.keys().next().value;
      if (oldest !== undefined) this.#pendingOwedTurns.delete(oldest);
    }
    await this.#queue((db) => {
      if (info.run !== undefined) {
        db.run("UPDATE turn_ledger_piece SET owed = 1, listed_turns = ? WHERE user = ? AND run = ? AND agent = ?" + filter.where, [JSON.stringify(clean), user, info.run, info.agent, ...filter.args]);
      } else if (info.job !== undefined) {
        db.run("UPDATE turn_ledger_piece SET owed = 1, listed_turns = ? WHERE user = ? AND job = ? AND agent = ?" + filter.where, [JSON.stringify(clean), user, info.job, info.agent, ...filter.args]);
      } else {
        db.run("UPDATE turn_ledger_piece SET owed = 1, listed_turns = ? WHERE user = ? AND agent = ? AND ended IS NULL" + filter.where, [JSON.stringify(clean), user, info.agent, ...filter.args]);
      }
    }, "recording owed piece listed turns");
  }

  /** Marks an owed item or delivery as begun on the ledger (e.g., when Go on stops an owed piece or delivery helper mid-work, 4.01-means §5.3). */
  async markOwedBegun(user: string, turn: string, item: string, detail = "begun"): Promise<void> {
    await this.#queue((db) => {
      db.run("INSERT OR REPLACE INTO turn_ledger_meta (user, turn, kind, key, value, extra) VALUES (?, ?, 'owed_delivery_begun', ?, ?, NULL)", [user, turn, item, detail]);
    }, "marking owed delivery as begun on ledger");
  }

  /** Marks a specific Promise delivery as begun on the ledger when cut by a stop (`4.01-means.md` §4.10, task 4.69 (g)). */
  async markDeliveryBegun(user: string, turn: string, ref: string, detail = "begun"): Promise<void> {
    await this.#queue((db) => {
      db.run("INSERT OR REPLACE INTO turn_ledger_meta (user, turn, kind, key, value, extra) VALUES (?, ?, 'promise_delivery_begun', ?, ?, NULL)", [user, turn, ref, detail]);
    }, "marking promise delivery as begun on ledger");
  }

  /** Clears a `begun` delivery marker once `deliver` finishes it (across all turns of `chat`, task 4.69 (g)). */
  async clearDeliveryBegun(user: string, chat: string, ref: string): Promise<void> {
    await this.#queue((db) => {
      db.run(
        `DELETE FROM turn_ledger_meta
         WHERE user = ? AND kind IN ('promise_delivery_begun', 'owed_delivery_begun') AND key = ?
           AND turn IN (SELECT turn FROM turn_ledger WHERE user = ? AND chat = ?)`,
        [user, ref, user, chat],
      );
    }, "clearing finished promise delivery marker on ledger");
  }

  /** All Promise refs/names currently marked `begun` for `chat` (task 4.69 (g)). */
  begunDeliveriesOfChat(user: string, chat: string): Set<string> {
    const rows = this.d.db
      .query<{ key: string }, [string, string, string]>(
        `SELECT key FROM turn_ledger_meta
         WHERE user = ? AND kind IN ('promise_delivery_begun', 'owed_delivery_begun')
           AND turn IN (SELECT turn FROM turn_ledger WHERE user = ? AND chat = ?)`,
      )
      .all(user, user, chat);
    return new Set(rows.map((r) => r.key));
  }

  /** Records a delivery failure on the ledger while the Promise stands (`4.01-means.md` §4.10, task 4.69 (g)). */
  async recordDeliveryFailure(user: string, turn: string, ref: string, why: string): Promise<void> {
    await this.#queue((db) => {
      db.run("INSERT OR REPLACE INTO turn_ledger_meta (user, turn, kind, key, value, extra) VALUES (?, ?, 'promise_delivery_failed', ?, ?, NULL)", [user, turn, ref, why]);
    }, "recording promise delivery failure on ledger");
  }

  /** Clears a prior delivery failure marker once the Promise is delivered (task 4.69 (g)). */
  async clearDeliveryFailure(user: string, chat: string, ref: string): Promise<void> {
    await this.#queue((db) => {
      db.run(
        `DELETE FROM turn_ledger_meta
         WHERE user = ? AND kind = 'promise_delivery_failed' AND key = ?
           AND turn IN (SELECT turn FROM turn_ledger WHERE user = ? AND chat = ?)`,
        [user, ref, user, chat],
      );
    }, "clearing resolved promise delivery failure on ledger");
  }

  /** Map of Promise ref/name -> latest failure reason for `chat`. */
  deliveryFailuresOfChat(user: string, chat: string): Map<string, string> {
    const rows = this.d.db
      .query<{ key: string; value: string }, [string, string, string]>(
        `SELECT key, value FROM turn_ledger_meta
         WHERE user = ? AND kind = 'promise_delivery_failed'
           AND turn IN (SELECT turn FROM turn_ledger WHERE user = ? AND chat = ?)`,
      )
      .all(user, user, chat);
    return new Map(rows.map((r) => [r.key, r.value]));
  }

  /** Records one `friction` fault line on `turn`'s ledger (`4.01-means.md` §4.11, task 4.70 (c)); mutates no world/story/cast state. */
  async recordFriction(
    user: string,
    turn: string,
    entry: { surface: string; needed: string; instead: string; by: string; at?: number },
  ): Promise<string> {
    const at = entry.at ?? this.d.now();
    const id = `${at}-${crypto.randomUUID().slice(0, 8)}`;
    const payload = JSON.stringify({
      surface: entry.surface,
      needed: entry.needed,
      instead: entry.instead,
      doneInPlace: entry.instead,
      by: entry.by,
      at,
    });
    await this.#queue((db) => {
      db.run("INSERT OR REPLACE INTO turn_ledger_meta (user, turn, kind, key, value, extra) VALUES (?, ?, 'friction', ?, ?, ?)", [
        user,
        turn,
        id,
        payload,
        entry.by,
      ]);
    }, "recording engine friction fault on ledger");
    return id;
  }

  /** Strikes (removes) one `friction` fault line from `turn`'s ledger on the user's word (§4.11). */
  async strikeFriction(user: string, turn: string, faultId: string): Promise<boolean> {
    let removed = false;
    await this.#queue((db) => {
      const res = db.run("DELETE FROM turn_ledger_meta WHERE user = ? AND turn = ? AND kind = 'friction' AND key = ?", [
        user,
        turn,
        faultId,
      ]);
      removed = res.changes > 0;
    }, "striking engine friction fault on ledger");
    return removed;
  }

  /** Records immediately that a head lane's owed piece has begun for `turn` (for `turn.owed.untold`). */
  #noteOwedBegun(user: string, turn: string, lane: "keeper" | "clerk" | "director", at: number): void {
    const key = `${user}\0${turn}`;
    let set = this.#owedBegun.get(key);
    if (set === undefined) {
      set = new Set();
      this.#owedBegun.set(key, set);
    }
    set.add(lane);
    if (this.#owedBegun.size > 256) {
      const oldest = this.#owedBegun.keys().next().value;
      if (oldest !== undefined) this.#owedBegun.delete(oldest);
    }
    void this.#queue((db) => {
      db.run("INSERT OR REPLACE INTO turn_ledger_meta (user, turn, kind, key, value, extra) VALUES (?, ?, 'owed_begun', ?, ?, NULL)", [user, turn, lane, String(at)]);
      // If the Author explicitly wakes `@clerk` with `for: "owed"` (e.g. alongside `reply_release`), ensure the `engine` owed row exists so completion closes it and failures keep it open/retryable.
      if (lane === "clerk") {
        db.run(
          "INSERT OR IGNORE INTO turn_ledger_owed (user, turn, chat, item, lane, person, created) SELECT user, turn, chat, 'engine', 'clerk', NULL, ? FROM turn_ledger WHERE user = ? AND turn = ?",
          [at, user, turn],
        );
      }
    }, "recording owed piece begun on ledger");
  }

  /** Seam for 4.72 / 4.58 / tests: explicitly closes one owed item on `turn` by a piece of `closingTurn`. */
  async closeOwed(user: string, turn: string, item: string, closer: LedgerOwedClosure): Promise<void> {
    await this.#queue((db) => {
      db.run(
        `INSERT OR REPLACE INTO turn_ledger_owed_close (user, turn, item, closing_turn, closing_piece, closing_run, closing_agent, at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [user, turn, item, closer.turn, closer.piece, closer.run, closer.agent, closer.at],
      );
    }, "closing an owed item on ledger");
  }

  /** Seam for 4.72 (b): records what a person was told had landed otherwise than they played it ("What landed otherwise"). */
  recordLanded(db: Database, user: string, turn: string, entry: { who: string; characterId?: string; what: string; window?: string; line?: string; source: string; writer: string }): void {
    // Keep alternatives separate: showing another swipe must not destroy the earlier account.
    const { characterId, ...account } = entry;
    const key = JSON.stringify([entry.who, entry.source, entry.writer]);
    db.run("INSERT OR REPLACE INTO turn_ledger_meta (user, turn, kind, key, value, extra) VALUES (?, ?, 'landed_otherwise', ?, ?, ?)", [
      user, turn, key, JSON.stringify({ ...account, target: turn }), characterId ?? null,
    ]);
  }

  /** Seam for 4.72 (b): closes `landed:<person>` owed items for the reached people on released turns of `chat`. */
  closeLanded(db: Database, user: string, chat: string, people: readonly string[], targetTurn: string, closer: LedgerOwedClosure): void {
    this.#closePeople(db, user, chat, "landed", people, targetTurn, closer);
  }

  /** Seam for 4.72 (d): records a write that overwrote a value a later turn had set ("Written over a later turn"). */
  async recordOverwrittenLater(user: string, turn: string, entry: { who: string; turn: string; what: string; was?: string }): Promise<void> {
    const key = `${entry.who}\0${entry.turn}\0${this.d.now()}\0${crypto.randomUUID().slice(0, 8)}`;
    await this.#queue((db) => {
      db.run("INSERT OR REPLACE INTO turn_ledger_meta (user, turn, kind, key, value, extra) VALUES (?, ?, 'overwritten_later', ?, ?, ?)", [
        user,
        turn,
        key,
        JSON.stringify({
          who: entry.who,
          turn: entry.turn,
          what: entry.what,
          ...(entry.was !== undefined ? { was: entry.was } : {}),
        }),
        entry.turn,
      ]);
    }, "recording overwritten later turn on ledger");
  }

  /** Seam for 4.72 (a): resolves a table window's associated beat id from `turn_ledger_meta`, or null. */
  tableBeat(user: string, turn: string, table: string): string | null {
    const runs = this.d.runs.ofTurn(user, turn);
    const under = playedUnder(turn, runs);
    const stripped = table.startsWith("play/") ? table.slice("play/".length) : table;
    const withPrefix = table.startsWith("play/") ? table : `play/${table}`;
    const row = this.d.db
      .query<{ extra: string | null }, [string, string, string, string]>(
        "SELECT extra FROM turn_ledger_meta WHERE user = ? AND turn IN (SELECT value FROM json_each(?)) AND kind = 'spot:table' AND key IN (?, ?) AND extra IS NOT NULL AND extra <> '' LIMIT 1",
      )
      .get(user, JSON.stringify(under), withPrefix, stripped);
    return row?.extra ?? null;
  }

  /** Collects known shared play window names for a turn (tables, knots, asides) for `perceive` `table` and `landed`. */
  async playWindowNames(user: string, chat: string, session: string, turn: string, partition?: string): Promise<string[]> {
    await this.settled();
    const runs = this.d.runs.ofTurn(user, turn);
    const under = playedUnder(turn, runs);
    const underJson = JSON.stringify(under);
    const candidates = new Set<string>();
    const addCandidate = (raw: string | null | undefined): void => {
      if (raw === null || raw === undefined) return;
      const clean = raw.trim().replace(/^window:/, "");
      if (clean === "") return;
      if (clean.startsWith("play/")) candidates.add(clean);
      else candidates.add(`play/${clean}`);
    };
    const metaSpots = this.d.db
      .query<{ key: string }, [string, string]>("SELECT key FROM turn_ledger_meta WHERE user = ? AND turn IN (SELECT value FROM json_each(?)) AND kind IN ('spot:table', 'carried_table')")
      .all(user, underJson);
    for (const r of metaSpots) addCandidate(r.key);
    for (const t of this.d.store.user(user).trials.allOfTurns(under)) {
      if (t.isTable && t.name !== "") addCandidate(t.name);
    }
    const filter = traceSelection(this.d.db, user, underJson, partition);
    const pieceWindows = this.d.db
      .query<{ window: string | null }, string[]>("SELECT DISTINCT window FROM turn_ledger_piece WHERE user = ? AND turn IN (SELECT value FROM json_each(?)) AND window IS NOT NULL" + filter.where)
      .all(user, underJson, ...filter.args);
    for (const r of pieceWindows) {
      if (r.window !== null && r.window.startsWith("play/")) candidates.add(r.window);
    }
    const speechWindows = this.d.db
      .query<{ to: string }, string[]>('SELECT DISTINCT "to" FROM turn_ledger_speech WHERE user = ? AND turn IN (SELECT value FROM json_each(?)) AND is_window = 1' + filter.where)
      .all(user, underJson, ...filter.args);
    for (const r of speechWindows) {
      if (r.to.startsWith("play/")) candidates.add(r.to);
    }
    if (session !== "") {
      const scope: Scope & { turn: string } = { user, chat, session, turn };
      const windows = this.d.windows();
      const settings = await turnSettings(this.d.files, scope, this.d.log).catch(() => null);
      const outlineView = await windows.read(scope, settings?.outlineWindow ?? "outline").catch(() => undefined);
      if (outlineView !== undefined) {
        for (const p of outlineView.parts) {
          const text = p.versions.at(-1)?.text ?? "";
          for (const m of text.matchAll(/(?:window:)?(play\/[A-Za-z0-9_/-]+)/g)) {
            if (m[1]) candidates.add(m[1]);
          }
          if (p.name !== "end") candidates.add(`play/${p.name}`);
        }
      }
      const rootPlay = await windows.read(scope, "play").catch(() => undefined);
      if (rootPlay !== undefined) {
        for (const child of rootPlay.inside) candidates.add(child);
      }
      const found: string[] = [];
      const visited = new Set<string>();
      const queue = [...candidates];
      while (queue.length > 0) {
        const name = queue.shift()!;
        if (visited.has(name)) continue;
        visited.add(name);
        const view = await windows.read(scope, name).catch(() => undefined);
        if (view === undefined) continue;
        found.push(view.name);
        for (const inner of view.inside) {
          if (!visited.has(inner)) queue.push(inner);
        }
      }
      return found;
    }
    return [...candidates];
  }

  /**
   * Seam for 4.87 kill make-up: records a run ended by a kill as a finished run under its own id with
   * its spend belonging to `turn`, counting each `(run, agent, call)` once and keeping estimates separate from money.
   */
  async recordKilledRun(info: {
    user: string;
    turn: string;
    run: string;
    agent: AgentRef;
    wokenBy?: string | null;
    started: number;
    ended: number;
    status?: "stopped" | "failed";
    error?: string | null;
    calls: readonly { call: number; usage: Usage; cutShort?: boolean; ms?: number; at: number }[];
  }): Promise<void> {
    const id = pieceIdOf(info.run, info.agent.id);
    const state = info.status ?? "stopped";
    await this.#queue((db) => {
      db.run(
        `INSERT INTO turn_ledger_piece (user, turn, id, run, agent, definition, key, plays, operation, purpose, job, owed, woken_by, window, state, waiting_on, started, ended, error, listed_turns)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, 0, ?, NULL, ?, '[]', ?, ?, ?, NULL)
         ON CONFLICT DO UPDATE SET
           state = excluded.state,
           ended = COALESCE(turn_ledger_piece.ended, excluded.ended),
           error = COALESCE(excluded.error, turn_ledger_piece.error)`,
        [info.user, info.turn, id, info.run, info.agent.id, info.agent.definition, info.agent.key ?? null, info.agent.plays ?? null, info.agent.job ?? null, info.wokenBy ?? null, state, info.started, info.ended, info.error ?? null],
      );
      for (const c of info.calls) {
        this.#upsertCall(db, info.user, info.turn, info.run, info.agent.id, c.call, c.usage, c.cutShort === true, c.ms ?? 0, c.at);
      }
    }, "recording killed run spend on ledger");
  }

  // ---------------------------------------------------------------- trace & events ingestion

  /** §5.5. A Stock record needs its accepted revision and served scope. Never
   * promote a best-effort TraceRecord or a carry hint into scene evidence. */
  async recordScene(admission: SceneAdmission): Promise<SceneMark[]> {
    const marks = await this.d.writes.run(db => appendScene(db, admission), "recording an accepted scene event");
    const chat = admission.evidence.scope.chat;
    if (chat) for (const mark of marks) this.d.sceneChanged?.(chat, mark);
    return marks;
  }

  /** Consumes every `TraceRecord` as it arrives; never blocks or throws into the trace. */
  record(record: TraceRecord, partition?: string): void {
    try {
      this.#handleTrace(record, partition);
    } catch (error) {
      projectionFailed();
      this.d.log.warn("Turn ledger could not process a trace record.", { run: record.run, kind: record.event.kind, error: error instanceof Error ? error.message : String(error) });
    }
  }

  #upsertCall(db: Database, user: string, turn: string, run: string, agent: string, call: number, usage: Usage, cutShort: boolean, ms: number, at: number, partition?: string): void {
    const filter = traceKey(db, partition);
    if (usage.calls === 0 && usage.estimated === undefined && !cutShort) return;
    const unknownCutShort = cutShort && usage.estimated !== undefined && usage.input === 0 && usage.output === 0 && usage.cacheRead === 0 && usage.cacheWrite === 0;
    const costJson = usage.cost === undefined || unknownCutShort ? null : JSON.stringify(usage.cost);
    const estJson = usage.estimated === undefined ? null : JSON.stringify(usage.estimated);
    const existing = db
      .query<{ input: number; output: number; cache_read: number; cache_write: number; cost: string | null }, (string | number)[]>(
        "SELECT input, output, cache_read, cache_write, cost FROM turn_ledger_call WHERE user = ? AND run = ? AND agent = ? AND call = ?" + filter.where,
      )
      .get(user, run, agent, call, ...filter.args);
    if (partition && existing) return;
    const incomingReported = usage.input + usage.output + usage.cacheRead + usage.cacheWrite;
    const existingReported = existing === null ? -1 : existing.input + existing.output + existing.cache_read + existing.cache_write;
    // Deduplicate by `(user, run, agent, call)`: keep existing if it already holds reported tokens/cost and the duplicate is empty/cut-short.
    if (existing !== null && existingReported > 0 && incomingReported === 0) return;
    db.run(
      `INSERT INTO turn_ledger_call (user, turn, run, agent, call, calls, input, cache_read, cache_write, output, reasoning, image_output, cost, estimated, cut_short, ms, at${filter.column})
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?${filter.slot})
       ON CONFLICT DO UPDATE SET
         calls = excluded.calls,
         input = excluded.input,
         cache_read = excluded.cache_read,
         cache_write = excluded.cache_write,
         output = excluded.output,
         reasoning = COALESCE(excluded.reasoning, turn_ledger_call.reasoning),
         image_output = COALESCE(excluded.image_output, turn_ledger_call.image_output),
         cost = COALESCE(excluded.cost, turn_ledger_call.cost),
         estimated = COALESCE(excluded.estimated, turn_ledger_call.estimated),
         cut_short = CASE WHEN excluded.cut_short = 1 OR turn_ledger_call.cut_short = 1 THEN 1 ELSE 0 END,
         ms = CASE WHEN excluded.ms > turn_ledger_call.ms THEN excluded.ms ELSE turn_ledger_call.ms END`,
      [user, turn, run, agent, call, Math.max(1, usage.calls), usage.input, usage.cacheRead, usage.cacheWrite, usage.output, usage.reasoning ?? null, usage.imageOutput ?? null, costJson, estJson, cutShort ? 1 : 0, ms, at, ...filter.args],
    );
  }

  #rememberLastText(user: string, turn: string, agent: AgentRef, text: string): void {
    const trimmed = trimCompact(text, MAX_WRITER_WORDS_CHARS);
    const idKey = `${user}\0${turn}\0id:${agent.id}`;
    this.#agentLastText.set(idKey, trimmed);
    if (agent.key !== undefined) this.#agentLastText.set(`${user}\0${turn}\0key:${agent.key}`, trimmed);
    this.#agentLastText.set(`${user}\0${turn}\0def:${agent.definition}`, trimmed);
    if (this.#agentLastText.size > 512) {
      const oldest = this.#agentLastText.keys().next().value;
      if (oldest !== undefined) this.#agentLastText.delete(oldest);
    }
  }

  #lastTextOf(user: string, turn: string, agent: AgentRef | undefined): string | null {
    if (agent === undefined) return null;
    return (
      this.#agentLastText.get(`${user}\0${turn}\0id:${agent.id}`) ??
      (agent.key !== undefined ? this.#agentLastText.get(`${user}\0${turn}\0key:${agent.key}`) : undefined) ??
      this.#agentLastText.get(`${user}\0${turn}\0def:${agent.definition}`) ??
      null
    );
  }

  #agentKey(run: string, agent: string): string {
    return `${run}\0${agent}`;
  }

  #syncWaits(user: string, live: LiveAgentState, partition?: string): void {
    const filter = traceKey(this.d.db, partition);
    const waitingOn = [...new Set([...live.waits.values()].flat())];
    const state: LedgerPieceState = waitingOn.length > 0 ? "waiting" : "working";
    void this.#queue((db) => {
      db.run("UPDATE turn_ledger_piece SET state = ?, waiting_on = ? WHERE user = ? AND run = ? AND agent = ? AND ended IS NULL" + filter.where, [state, JSON.stringify(waitingOn), user, live.run, live.agent, ...filter.args]);
    }, "updating piece waiting state");
  }

  forgetTrace(identity: string): void {
    this.#dropTrace(identity);
    this.#jobMeta.delete(identity);
  }

  #dropTrace(identity: string): LiveAgentState[] {
    const ended: LiveAgentState[] = [];
    for (const [key, state] of this.#agents) {
      if (key === this.#agentKey(identity, state.agent)) {
        ended.push(state);
        this.#agents.delete(key);
      }
    }
    this.#runRoot.delete(identity);
    this.#pendingStretch.delete(identity);
    for (const key of this.#workflowCalls.keys()) {
      if (key.startsWith(identity + "\0")) this.#workflowCalls.delete(key);
    }
    return ended;
  }

  #handleTrace(record: TraceRecord, partition?: string): void {
    // Isolate transient parents, waits and open pieces across generations.
    // Persistent keys and links continue to use the actual run and agent.
    const scoped = (run: string) => partition === undefined ? run : JSON.stringify([partition, run]);
    const identity = scoped(record.run);
    const { event, scope, agent } = record;
    const user = scope.user;
    const turn = scope.turn;

    if (event.kind === "job") {
      this.onJob(scope, event.job, scoped(event.job.id), partition);
      return;
    }
    // A paired Talk with no turn has no ledger pieces. Its terminal record
    // must never close pieces belonging to another producer with this run id.
    if (partition !== undefined && turn === undefined) return;
    const filter = traceKey(this.d.db, partition);

    if (event.kind === "run_started") {
      if (agent !== undefined) this.#runRoot.set(identity, agent.key ?? agent.definition ?? agent.id);
      return;
    }

    if (event.kind === "stretch_began") {
      const cause = event.stretch.cause;
      if (!("owner" in cause) && agent?.tier === "top" && !this.#runRoot.has(scoped(cause.run))) {
        this.#runRoot.set(scoped(cause.run), agent.key ?? agent.definition ?? agent.id);
      }
      const wokenBy = "owner" in cause ? "owner" : (agent?.tier === "top" ? "user" : (this.#runRoot.get(scoped(cause.run)) ?? cause.run));
      this.#pendingStretch.set(identity, { wokenBy, key: event.stretch.key, turn: event.stretch.turn });
      if (agent !== undefined) {
        void this.#queue((db) => {
          db.run("UPDATE turn_ledger_piece SET woken_by = COALESCE(woken_by, ?), key = COALESCE(key, ?) WHERE user = ? AND run = ? AND agent = ?" + filter.where, [wokenBy, event.stretch.key, user, record.run, agent.id, ...filter.args]);
        }, "recording stretch waker");
      }
      return;
    }

    if (event.kind === "run_ended") {
      const finalState: LedgerPieceState = event.outcome.status === "failed" ? "failed" : event.outcome.status === "stopped" || event.outcome.status === "limit" ? "stopped" : "done";
      const errDetail = event.outcome.error?.detail ?? (event.outcome.error !== undefined ? event.outcome.error.code : null);
      const endedAgents = this.#dropTrace(identity);
      const endedWrite = this.#queue((db) => {
        db.run(
          "UPDATE turn_ledger_piece SET state = ?, waiting_on = '[]', ended = COALESCE(ended, ?), error = COALESCE(error, ?) WHERE user = ? AND run = ? AND ended IS NULL" + filter.where,
          [finalState, record.at, finalState === "failed" ? errDetail : null, user, record.run, ...filter.args],
        );
        if (finalState === "done" && turn !== undefined && endedAgents.some((st) => st.key === "co-writer" || st.definition === "co-writer")) {
          const latest = db.query<{ seq: number | null }, string[]>("SELECT MAX(seq) AS seq FROM turn_ledger_speech WHERE user = ? AND turn = ?" + filter.where).get(user, turn, ...filter.args);
          db.run("INSERT OR REPLACE INTO turn_ledger_meta (user, turn, kind, key, value, extra) VALUES (?, ?, 'raised_weighed', ?, ?, ?)", [user, turn, partition ?? "co-writer", String(latest?.seq ?? 0), String(record.at)]);
        }
      }, "ending run pieces on ledger");
      if (finalState === "done" && turn !== undefined) {
        for (const st of endedAgents) {
          if (st.definition === "author" || st.key === "author" || st.operation === "lead" || st.owed) {
            void this.#onTurn(user, turn, async () => {
              await endedWrite;
              await this.#closeOnCleanEnd(user, st.chat ?? scope.chat ?? "", turn, st.run, st.agent, record.at, partition);
            });
          }
        }
      }
      return;
    }

    if (turn === undefined) return;

    switch (event.kind) {
      case "agent_started": {
        if (agent === undefined) return;
        const jobMeta = agent.job !== undefined ? this.#jobMeta.get(scoped(agent.job)) : undefined;
        const pending = this.#pendingStretch.get(identity);
        const parentKey = record.parent !== undefined ? this.#agentKey(scoped(record.parent.run), record.parent.agent) : null;
        const parentLive = parentKey !== null ? this.#agents.get(parentKey) : undefined;
        let wokenBy: string | null = null;
        if (record.parent !== undefined) {
          wokenBy = parentLive?.key ?? parentLive?.definition ?? this.#runRoot.get(scoped(record.parent.run)) ?? record.parent.agent;
        } else if (pending !== undefined) {
          wokenBy = pending.wokenBy;
        } else if (jobMeta?.wokenBy !== undefined && jobMeta.wokenBy !== null) {
          wokenBy = jobMeta.wokenBy;
        } else if (event.operation === "lead") {
          wokenBy = "user";
        } else {
          wokenBy = this.#runRoot.get(identity) ?? null;
        }
        const key = agent.key ?? pending?.key ?? null;
        const purpose = event.for ?? jobMeta?.purpose ?? null;
        const owed = purpose === "owed" || jobMeta?.owed === true;
        if (event.operation === "writer" || purpose === "part" || purpose === "reply" || event.definition === "narrator") {
          this.noteTellingWriter(user, turn, { id: agent.id, definition: event.definition, ...(key !== null ? { key } : {}), ...(agent.plays !== undefined ? { plays: agent.plays } : {}) }, partition);
        }
        const id = pieceIdOf(record.run, agent.id, partition);
        const state: LiveAgentState = {
          user,
          chat: scope.chat,
          turn,
          run: record.run,
          agent: agent.id,
          definition: event.definition,
          key,
          plays: agent.plays ?? null,
          operation: event.operation ?? null,
          purpose,
          owed,
          lastText: null,
          waits: new Map(),
          writeReplyCalls: new Map(),
          perceiveCalls: new Map(),
          error: null,
        };
        this.#agents.set(this.#agentKey(identity, agent.id), state);
        if (!this.#runRoot.has(identity)) this.#runRoot.set(identity, key ?? event.definition);
        if (owed) {
          const pieceLane = laneOfPiece({ definition: event.definition, key, operation: event.operation ?? null });
          if (pieceLane === "keeper" || pieceLane === "clerk" || pieceLane === "director") {
            this.#noteOwedBegun(user, turn, pieceLane, record.at);
          }
        }
        const pendingListed =
          (agent.job !== undefined ? this.#pendingOwedTurns.get(`${user}\0${partition ?? ""}\0job:${agent.job}`) : undefined) ??
          this.#pendingOwedTurns.get(`${user}\0${partition ?? ""}\0agent:${agent.id}`);
        if (agent.job !== undefined) this.#pendingOwedTurns.delete(`${user}\0${partition ?? ""}\0job:${agent.job}`);
        this.#pendingOwedTurns.delete(`${user}\0${partition ?? ""}\0agent:${agent.id}`);
        const listedFromBrief =
          pendingListed !== undefined
            ? [...new Set([...pendingListed, turn])]
            : (owed || purpose === "take-in") && jobMeta?.brief !== undefined
              ? this.#turnsMentioned(user, scope.chat, jobMeta.brief, turn)
              : owed
                ? [turn]
                : null;
        void this.#queue((db) => {
          db.run(
            `INSERT INTO turn_ledger_piece (user, turn, id, run, agent, definition, key, plays, operation, purpose, job, owed, woken_by, window, state, waiting_on, started, ended, error, listed_turns${filter.column})
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 'working', '[]', ?, NULL, NULL, ?${filter.slot})
             ON CONFLICT DO UPDATE SET
               key = COALESCE(turn_ledger_piece.key, excluded.key),
               plays = COALESCE(turn_ledger_piece.plays, excluded.plays),
               operation = COALESCE(turn_ledger_piece.operation, excluded.operation),
               purpose = COALESCE(excluded.purpose, turn_ledger_piece.purpose),
               job = COALESCE(turn_ledger_piece.job, excluded.job),
               owed = CASE WHEN excluded.owed = 1 THEN 1 ELSE turn_ledger_piece.owed END,
               woken_by = COALESCE(turn_ledger_piece.woken_by, excluded.woken_by),
               state = CASE WHEN excluded.operation = 'save' AND turn_ledger_piece.state = 'done' THEN turn_ledger_piece.state ELSE 'working' END,
               ended = CASE WHEN excluded.operation = 'save' AND turn_ledger_piece.state = 'done' THEN turn_ledger_piece.ended ELSE NULL END,
               listed_turns = COALESCE(turn_ledger_piece.listed_turns, excluded.listed_turns)
             ${partition ? "WHERE turn_ledger_piece.ended IS NULL" : ""}`,
            [user, turn, id, record.run, agent.id, event.definition, key, agent.plays ?? null, event.operation ?? null, purpose, agent.job ?? null, owed ? 1 : 0, wokenBy, record.at, listedFromBrief === null ? null : JSON.stringify(listedFromBrief), ...filter.args],
          );
        }, "recording started piece on ledger");
        return;
      }

      case "heard": {
        if (agent === undefined || event.taken !== "start") return;
        const live = this.#agents.get(this.#agentKey(identity, agent.id));
        const extraTurns = live?.owed ? this.#turnsMentioned(user, scope.chat, event.text, turn) : null;
        void this.#queue((db) => {
          const existing = db.query<{ woken_by: string | null; listed_turns: string | null }, string[]>("SELECT woken_by, listed_turns FROM turn_ledger_piece WHERE user = ? AND run = ? AND agent = ?" + filter.where).get(user, record.run, agent.id, ...filter.args);
          const mergedTurns = extraTurns === null ? null : [...new Set([...parseJson<string[]>(existing?.listed_turns ?? null, []), ...extraTurns])];
          // Prefer an explicit speaker from waking `heard` over a raw run id fallback.
          const updateWaker = event.wake || existing?.woken_by === null;
          db.run(
            `UPDATE turn_ledger_piece
             SET woken_by = CASE WHEN ? = 1 THEN ? ELSE woken_by END,
                 window = COALESCE(window, ?),
                 listed_turns = COALESCE(?, listed_turns)
             WHERE user = ? AND run = ? AND agent = ?${filter.where}`,
            [updateWaker ? 1 : 0, event.from, event.window ?? null, mergedTurns === null ? null : JSON.stringify(mergedTurns), user, record.run, agent.id, ...filter.args],
          );
        }, "recording heard waker on ledger");
        return;
      }

      case "spoke": {
        const from = event.from === "owner" ? "owner" : (agent?.key ?? agent?.definition ?? agent?.id ?? "unknown");
        void this.#queue((db) => {
          const line = db.run(
            `INSERT INTO turn_ledger_speech (user, turn, run, "from", "to", is_window, text, wait, wake, at${partition ? ", trace_scope, source_seq" : ""})
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?${partition ? ", ?, ?" : ""}) ON CONFLICT DO NOTHING`,
            [user, turn, record.run, from, event.to, event.window === true ? 1 : 0, trimCompact(event.text, MAX_SPEECH_CHARS), event.wait ? 1 : 0, event.wake ? 1 : 0, record.at, ...(partition ? [partition, record.seq] : [])],
          );
          if (line.changes && !partition && event.window && /^play\/[^/]+$/.test(event.to))
            markScene(db, record, { speech: Number(line.lastInsertRowid), actor: from });
        }, "recording inter-session speech on ledger");
        if (scope.chat !== undefined && event.from !== "owner" && event.text.trim() !== "") {
          const chatId = scope.chat;
          const spokeText = event.text;
          const spokeTo = event.to;
          const spokeIsWindow = event.window === true;
          const spokeAt = record.at;
          const agentDef = agent?.definition;
          const agentPlays = agent?.plays;
          const classify = this.#namerOffThread(user, chatId)
            .then((namer) => {
              const fromRes = namer.resolve({ key: from, definition: agentDef, plays: agentPlays });
              // 4.73 (c): record what the understudy says or does at a table (or when played during a turn).
              const toClean = spokeTo.trim().replace(/^@/, "");
              const isTableWindow = spokeIsWindow && toClean.startsWith("play/");
              const isPlaySpeech = isTableWindow || (!spokeIsWindow && toClean !== "keeper" && toClean !== "clerk" && canonicalDefinitionName(toClean) !== "co-writer");
              if (fromRes.isUnderstudy === true && isPlaySpeech) {
                const char = fromRes.characterId !== undefined ? namer.findPerson(fromRes.characterId) : null;
                const playKey = partition ? digest([identity, record.seq]) : `${isTableWindow ? toClean : "direct"}:${spokeAt}:${Math.random().toString(36).slice(2, 6)}`;
                const payload = {
                  who: from,
                  ...(fromRes.characterId !== undefined ? { characterId: fromRes.characterId } : {}),
                  name: char?.name ?? fromRes.displayName,
                  window: isTableWindow ? toClean : null,
                  text: trimCompact(spokeText, 300),
                  at: spokeAt,
                };
                void this.#queue((db) => {
                  db.run(
                    "INSERT OR REPLACE INTO turn_ledger_meta (user, turn, kind, key, value, extra) VALUES (?, ?, 'understudy_table_play', ?, ?, ?)",
                    [user, turn, playKey, JSON.stringify(payload), chatId],
                  );
                }, "recording understudy table play on ledger");
              }
              // 4.73 (d): capture a person's word that what was settled for them is not what they would have done.
              const targetDef = canonicalDefinitionName(toClean);
              const isObjectionTarget = !spokeIsWindow && (targetDef === "co-writer" || targetDef === "keeper");
              const isObjectionSpeaker = fromRes.role === "person" || canonicalDefinitionName(from) === "keeper";
              if (isObjectionTarget && isObjectionSpeaker && looksLikeObjection(spokeText)) {
                return this.recordObjection({
                  user,
                  chat: chatId,
                  turn,
                  who: fromRes.role === "person" ? (fromRes.characterId ? `character:${fromRes.characterId}` : from) : from,
                  ...(fromRes.characterId !== undefined ? { characterId: fromRes.characterId } : {}),
                  words: trimCompact(spokeText, 400),
                }, partition ? digest([identity, record.seq]) : undefined);
              }
            })
            .catch(() => {
              projectionFailed();
            });
          this.#pending.add(projected(classify));
          void classify.finally(() => this.#pending.delete(classify));
        }
        if (event.wait && event.callId !== undefined && agent !== undefined) {
          const live = this.#agents.get(this.#agentKey(identity, agent.id));
          if (live !== undefined) {
            live.waits.set(`call:${event.callId}`, [event.to]);
            this.#syncWaits(user, live, partition);
          }
        }
        return;
      }

      case "waiting": {
        if (agent === undefined) return;
        const live = this.#agents.get(this.#agentKey(identity, agent.id));
        if (live === undefined) return;
        const key = `wait:${event.callId}`;
        if (event.ms === undefined) live.waits.set(key, [event.tool]);
        else live.waits.delete(key);
        this.#syncWaits(user, live, partition);
        return;
      }

      case "approval_asked": {
        if (agent === undefined) return;
        const live = this.#agents.get(this.#agentKey(identity, agent.id));
        if (live === undefined) return;
        live.waits.set(`approval:${event.callId}`, ["user"]);
        this.#syncWaits(user, live, partition);
        return;
      }

      case "approval_answered": {
        if (agent === undefined) return;
        const live = this.#agents.get(this.#agentKey(identity, agent.id));
        if (live === undefined) return;
        live.waits.delete(`approval:${event.callId}`);
        this.#syncWaits(user, live, partition);
        return;
      }

      case "paused": {
        if (agent === undefined) return;
        const live = this.#agents.get(this.#agentKey(identity, agent.id));
        if (live === undefined) return;
        live.waits.set("pause", ["paused"]);
        this.#syncWaits(user, live, partition);
        return;
      }

      case "resumed": {
        if (agent === undefined || "run" in event) return;
        const live = this.#agents.get(this.#agentKey(identity, agent.id));
        if (live === undefined) return;
        live.waits.delete("pause");
        this.#syncWaits(user, live, partition);
        return;
      }

      case "workflow": {
        const wf = typeof event.workflow === "string" ? event.workflow.trim() : "";
        if (wf !== "") {
          void this.#queue((db) => {
            db.run("INSERT OR REPLACE INTO turn_ledger_meta (user, turn, kind, key, value, extra) VALUES (?, ?, 'workflow', 'chosen', ?, ?)", [
              user,
              turn,
              wf,
              String(record.at),
            ]);
          }, "recording chosen workflow on ledger");
        }
        return;
      }

      case "tool_started": {
        if (event.tool === "workflow" && isRecord(event.args)) {
          const raw = typeof event.args.name === "string" ? event.args.name : typeof event.args.workflow === "string" ? event.args.workflow : null;
          const wf = raw?.trim() ?? "";
          if (wf !== "") this.#workflowCalls.set(`${identity}\0${event.callId}`, wf);
        }
        if (agent === undefined) return;
        const live = this.#agents.get(this.#agentKey(identity, agent.id));
        if (live === undefined) return;
        if (event.tool === "write_reply" && isRecord(event.args)) {
          const part = typeof event.args.part === "string" && event.args.part.trim() !== "" ? event.args.part.trim() : "whole";
          const beats = readStringList(event.args.beats);
          live.writeReplyCalls.set(event.callId, { part, beats });
          if (beats.length > 0) this.notePartBeats(user, turn, part, beats);
        } else if (event.tool === "perceive" && isRecord(event.args) && event.args.landed === undefined) {
          const people = this.#perceivePeople(user, scope.chat, turn, event.args);
          const targetTurn = typeof event.args.turn === "string" ? event.args.turn : null;
          if (people.length > 0) live.perceiveCalls.set(event.callId, { people, targetTurn });
        } else if ((event.tool === "delegate" || event.tool === "task" || event.tool === "ask_author") && !(isRecord(event.args) && event.args.wait === false)) {
          const target = event.tool === "ask_author" ? ["author"] : isRecord(event.args) && typeof event.args.agent === "string" ? [event.args.agent] : [event.tool];
          live.waits.set(`call:${event.callId}`, target);
          this.#syncWaits(user, live, partition);
        }
        return;
      }

      case "tool_ended": {
        const wfKey = `${identity}\0${event.callId}`;
        const chosenWf = this.#workflowCalls.get(wfKey);
        this.#workflowCalls.delete(wfKey);
        if (event.clean && chosenWf !== undefined) {
          void this.#queue((db) => {
            db.run("INSERT OR REPLACE INTO turn_ledger_meta (user, turn, kind, key, value, extra) VALUES (?, ?, 'workflow', 'chosen', ?, ?)", [
              user,
              turn,
              chosenWf,
              String(record.at),
            ]);
          }, "recording workflow tool choice on ledger");
        }
        if (agent === undefined) return;
        const live = this.#agents.get(this.#agentKey(identity, agent.id));
        if (live !== undefined) {
          if (live.waits.delete(`call:${event.callId}`)) this.#syncWaits(user, live, partition);
          const perc = live.perceiveCalls.get(event.callId);
          live.perceiveCalls.delete(event.callId);
          live.writeReplyCalls.delete(event.callId);
          if (event.clean && scope.chat !== undefined) {
            if (event.tool === "perceive" && perc !== undefined) {
              const closer: LedgerOwedClosure = { piece: pieceIdOf(record.run, agent.id, partition), run: record.run, agent: agent.id, turn, at: record.at };
              void this.#closePersonItemsByCall(user, scope.chat, "landed", perc.people, perc.targetTurn, closer);
            } else if (event.tool === "remember" || event.tool === "reflect" || event.tool === "dream") {
              const cast = this.#loadCastIndex(user, scope.chat);
              const people = [
                ...new Set([
                  ...this.#personMatchKeys(user, scope.chat, agent.key ?? null, agent.definition, cast),
                  ...this.#personMatchKeys(user, scope.chat, agent.plays ?? null, agent.definition, cast),
                ]),
              ];
              if (people.length > 0) {
                const closer: LedgerOwedClosure = { piece: pieceIdOf(record.run, agent.id, partition), run: record.run, agent: agent.id, turn, at: record.at };
                void this.#closePersonItemsByCall(user, scope.chat, "take-in", people, null, closer);
              }
            }
          }
        }
        return;
      }

      case "call_ended": {
        if (agent === undefined) return;
        const live = this.#agents.get(this.#agentKey(identity, agent.id));
        if (event.text.trim() !== "") {
          const trimmed = trimCompact(event.text, MAX_WRITER_WORDS_CHARS);
          if (live !== undefined) live.lastText = trimmed;
          this.#rememberLastText(user, scoped(turn), agent, event.text);
        }
        const id = pieceIdOf(record.run, agent.id, partition);
        void this.#queue((db) => {
          // Ensure a piece row exists even if a killed run's call arrives without a prior `agent_started`.
          db.run(
            `INSERT INTO turn_ledger_piece (user, turn, id, run, agent, definition, key, plays, operation, purpose, job, owed, woken_by, window, state, waiting_on, started, ended, error, listed_turns${filter.column})
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, 0, NULL, NULL, 'working', '[]', ?, NULL, NULL, NULL${filter.slot}) ON CONFLICT DO NOTHING`,
            [user, turn, id, record.run, agent.id, agent.definition, agent.key ?? null, agent.plays ?? null, agent.job ?? null, Math.max(0, record.at - event.ms), ...filter.args],
          );
          this.#upsertCall(db, user, turn, record.run, agent.id, event.call, event.usage, event.cutShort === true, event.ms, record.at, partition);
        }, "recording model call on ledger");
        return;
      }

      case "call_failed": {
        if (agent === undefined || event.retried) return;
        const live = this.#agents.get(this.#agentKey(identity, agent.id));
        if (live !== undefined) live.error = event.words;
        return;
      }

      case "reply_part": {
        const callerKey = record.parent !== undefined ? this.#agentKey(scoped(record.parent.run), record.parent.agent) : null;
        const callerBeats = callerKey !== null ? this.#agents.get(callerKey)?.writeReplyCalls.get(event.callId)?.beats : undefined;
        const notedBeats = this.#partBeats.get(`${user}\0${turn}\0${event.part}`);
        const beats = callerBeats && callerBeats.length > 0 ? callerBeats : (notedBeats ?? []);
        const writerWords = this.#lastTextOf(user, scoped(turn), event.by);
        void this.#queue((db) => {
          db.run(
            `INSERT INTO turn_ledger_part (user, turn, part, ord, by_ref, beats, released_at, length, writer_words, played_for_user)
             VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, NULL)
             ON CONFLICT (user, turn, part) DO UPDATE SET
               ord = excluded.ord,
               by_ref = excluded.by_ref,
               beats = CASE WHEN excluded.beats <> '[]' THEN excluded.beats ELSE turn_ledger_part.beats END,
               length = excluded.length,
               writer_words = COALESCE(excluded.writer_words, turn_ledger_part.writer_words)`,
            [user, turn, event.part, event.order, JSON.stringify(event.by), JSON.stringify(beats), event.length, writerWords],
          );
          if (!partition) markScene(db, record, { part: event.part, order: event.order, stage: event.op === "written" ? "draft"
            : event.op === "edited" ? "correction" : "replacement", actor: event.by.id, beat: beats.length === 1 ? beats[0] : null });
        }, "recording reply part on ledger");
        return;
      }

      case "part_released": {
        const writerWords = this.#lastTextOf(user, scoped(turn), event.by);
        this.onPartReleased({ user, chat: scope.chat ?? "", session: scope.session, turn }, event, record.at, writerWords, partition ? undefined : record);
        return;
      }

      case "released": {
        if (scope.chat !== undefined) {
          const writerWords = this.#lastTextOf(user, scoped(turn), event.release.by);
          void this.onReleased({ user, chat: scope.chat, session: scope.session, turn }, event.release, record.at, writerWords, partition);
        }
        return;
      }

      case "agent_ended": {
        if (agent === undefined) return;
        const live = this.#agents.get(this.#agentKey(identity, agent.id));
        const state: LedgerPieceState = event.status === "failed" ? "failed" : event.status === "stopped" || event.status === "limit" ? "stopped" : "done";
        const err = state === "failed" ? (live?.error ?? "failed") : null;
        const endAt = record.at;
        const finalText = live?.lastText ?? null;
        const wasOwed = live?.owed === true;
        const isSave = live?.operation === "save";
        this.#agents.delete(this.#agentKey(identity, agent.id));
        const endedWrite = this.#queue((db) => {
          // Never let a `save-before-compaction` (`operation: "save"`) piece event clobber a stretch piece already recorded as `done`.
          db.run(
            "UPDATE turn_ledger_piece SET state = ?, waiting_on = '[]', ended = ?, error = COALESCE(?, error) WHERE user = ? AND run = ? AND agent = ? AND NOT (? = 1 AND state = 'done')" + filter.where,
            [state, endAt, err, user, record.run, agent.id, isSave ? 1 : 0, ...filter.args],
          );
          if (event.status === "done" && (agent.key === "co-writer" || agent.definition === "co-writer")) {
            const latest = db.query<{ seq: number | null }, string[]>("SELECT MAX(seq) AS seq FROM turn_ledger_speech WHERE user = ? AND turn = ?" + filter.where).get(user, turn, ...filter.args);
            db.run("INSERT OR REPLACE INTO turn_ledger_meta (user, turn, kind, key, value, extra) VALUES (?, ?, 'raised_weighed', ?, ?, ?)", [user, turn, partition ?? "co-writer", String(latest?.seq ?? 0), String(endAt)]);
          }
        }, "ending agent piece on ledger");
        // 4.73 (c): when the understudy answers during play (not an owed/background job), record what it said or did.
        if (event.status === "done" && scope.chat !== undefined && !wasOwed && agent.job === undefined && finalText !== null && finalText.trim() !== "") {
          const chatId = scope.chat;
          const agentKey = agent.key;
          const agentDef = agent.definition;
          const agentPlays = agent.plays;
          const agentId = agent.id;
          const runId = identity;
          const classify = this.#namerOffThread(user, chatId)
            .then((namer) => {
              const fromRes = namer.resolve({ key: agentKey, definition: agentDef, plays: agentPlays });
              if (fromRes.isUnderstudy === true) {
                const char = fromRes.characterId !== undefined ? namer.findPerson(fromRes.characterId) : null;
                const playKey = `piece:${runId}:${agentId}`;
                const payload = {
                  who: agentKey ?? agentId,
                  ...(fromRes.characterId !== undefined ? { characterId: fromRes.characterId } : {}),
                  name: char?.name ?? fromRes.displayName,
                  window: null,
                  text: trimCompact(finalText, 300),
                  at: endAt,
                };
                void this.#queue((db) => {
                  db.run(
                    "INSERT OR IGNORE INTO turn_ledger_meta (user, turn, kind, key, value, extra) VALUES (?, ?, 'understudy_table_play', ?, ?, ?)",
                    [user, turn, playKey, JSON.stringify(payload), chatId],
                  );
                }, "recording understudy piece play on ledger");
              }
            })
            .catch(() => {
              projectionFailed();
            });
          this.#pending.add(projected(classify));
          void classify.finally(() => this.#pending.delete(classify));
        }
        // Task 4.56 (c): a piece that was stopped or failed closes nothing; only a clean end (`done`) closes owed items.
        if (event.status === "done" && scope.chat !== undefined) {
          void this.#onTurn(user, turn, async () => {
            await endedWrite;
            await this.#closeOnCleanEnd(user, scope.chat!, turn, record.run, agent.id, endAt, partition);
          });
        }
        return;
      }
    }
  }

  /** Records a released reply part (called from trace `part_released` and `TurnEvents.partReleased`). */
  onPartReleased(scope: Scope & { turn: string }, part: ReleasedPart, at: number = this.d.now(), writerWords: string | null = null, record?: TraceRecord): void {
    const noted = this.#partBeats.get(`${scope.user}\0${scope.turn}\0${part.part}`);
    const beats = part.beats !== undefined && part.beats.length > 0 ? part.beats : (noted ?? []);
    const existingPlayedFor = this.playedForUser(scope.user, scope.turn, part.part);
    const inferredPlayedFor = existingPlayedFor ?? this.understudyPlayForTurn(scope.user, scope.turn)?.what ?? null;
    void this.#queue((db) => {
      if (record) markScene(db, record, { part: part.part, order: part.order, stage: "release",
        actor: part.by?.id ?? null, beat: beats.length === 1 ? beats[0] : null });
      db.run(
        `INSERT INTO turn_ledger_part (user, turn, part, ord, by_ref, beats, released_at, length, writer_words, played_for_user)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (user, turn, part) DO UPDATE SET
           ord = excluded.ord,
           by_ref = COALESCE(excluded.by_ref, turn_ledger_part.by_ref),
           beats = CASE WHEN excluded.beats <> '[]' THEN excluded.beats ELSE turn_ledger_part.beats END,
           released_at = COALESCE(turn_ledger_part.released_at, excluded.released_at),
           length = excluded.length,
           writer_words = COALESCE(turn_ledger_part.writer_words, excluded.writer_words),
           played_for_user = COALESCE(turn_ledger_part.played_for_user, excluded.played_for_user)`,
        [scope.user, scope.turn, part.part, part.order, part.by === undefined ? null : JSON.stringify(part.by), JSON.stringify(beats), at, part.text.length, writerWords, inferredPlayedFor],
      );
      if (inferredPlayedFor !== null) {
        db.run("INSERT OR IGNORE INTO turn_ledger_meta (user, turn, kind, key, value, extra) VALUES (?, ?, 'played_for_user', ?, ?, NULL)", [scope.user, scope.turn, part.part, inferredPlayedFor]);
      }
    }, "recording released reply part on ledger");
  }

  /** Records job metadata (owed status, starter, brief) and handles job end. */
  onJob(scope: { user: string; chat?: string; turn?: string }, job: JobView, identity = job.id, partition?: string): void {
    const filter = traceKey(this.d.db, partition);
    const wokenBy = job.startedBy === "user" ? "user" : (job.startedBy.key ?? job.startedBy.definition ?? job.startedBy.id);
    const owed = job.owed === true || job.for === "owed";
    this.#jobMeta.set(identity, { owed, purpose: job.for ?? null, wokenBy, brief: job.brief, turn: job.scope.turn, chat: job.scope.chat });
    const turn = job.scope.turn ?? scope.turn;
    const chat = job.scope.chat ?? scope.chat;
    if (owed && turn !== undefined) {
      const lane = normalizeOwedLane(job.key ?? job.agent);
      if (lane !== null) this.#noteOwedBegun(scope.user, turn, lane, job.started);
    }
    if (job.ended === undefined) return;
    const endedAt = job.ended;
    if (job.state !== "done") {
      const state: LedgerPieceState = job.state === "failed" ? "failed" : "stopped";
      void this.#queue((db) => {
        db.run("UPDATE turn_ledger_piece SET state = ?, waiting_on = '[]', ended = COALESCE(ended, ?) WHERE user = ? AND job = ? AND ended IS NULL" + filter.where, [state, endedAt, scope.user, job.id, ...filter.args]);
      }, "ending unfinished job piece on ledger");
      this.#jobMeta.delete(identity);
      return;
    }
    if ((owed || job.for === "take-in") && turn !== undefined && chat !== undefined) {
      void this.#onTurn(scope.user, turn, async () => {
        try {
          const rows = await this.d.writes.run(
            (db) => db.query<{ run: string; agent: string }, string[]>("SELECT run, agent FROM turn_ledger_piece WHERE user = ? AND job = ?" + filter.where).all(scope.user, job.id, ...filter.args),
            "reading completed job pieces on ledger",
          );
          for (const r of rows) await this.#closeOnCleanEnd(scope.user, chat, turn, r.run, r.agent, endedAt, partition);
        } finally {
          this.#jobMeta.delete(identity);
        }
      });
    } else {
      this.#jobMeta.delete(identity);
    }
  }

  /**
   * Captures the pre-reply staged change watermark synchronously when `turn`'s reply goes out
   * (RPE 4.75 `play_carry`), so post-reply keeper/Clerk writes are excluded from carry.
   */
  captureReleaseWatermark(user: string, turn: string, at: number = this.d.now()): void {
    const key = `${user}\0${turn}`;
    if (this.#releaseWatermark.has(key)) return;
    let maxOrd = -1;
    try {
      const u = this.d.store.user(user);
      if (u.turn(turn) !== null) {
        for (const c of u.changes(turn)) {
          if (c.job === null && c.ord > maxOrd) maxOrd = c.ord;
        }
      }
    } catch {
      maxOrd = -1;
    }
    this.#releaseWatermark.set(key, { ord: maxOrd, at });
    void this.#queue((db) => {
      db.run("INSERT OR IGNORE INTO turn_ledger_meta (user, turn, kind, key, value, extra) VALUES (?, ?, 'release_watermark', 'ord', ?, ?)", [user, turn, String(maxOrd), String(at)]);
    }, "recording release watermark on ledger");
  }

  /** Reads the pre-reply staged change watermark recorded when `turn`'s reply went out, or null if none was recorded. */
  async releaseWatermark(user: string, turn: string): Promise<{ ord: number; at: number } | null> {
    const mem = this.#releaseWatermark.get(`${user}\0${turn}`);
    if (mem !== undefined) return mem;
    await this.settled();
    const row = this.d.db
      .query<{ value: string; extra: string | null }, [string, string]>("SELECT value, extra FROM turn_ledger_meta WHERE user = ? AND turn = ? AND kind = 'release_watermark' AND key = 'ord'")
      .get(user, turn);
    if (row === null) return null;
    const ord = Number(row.value);
    const at = Number(row.extra ?? "0");
    if (!Number.isFinite(ord)) return null;
    const parsed = { ord, at: Number.isFinite(at) ? at : 0 };
    this.#releaseWatermark.set(`${user}\0${turn}`, parsed);
    return parsed;
  }

  /** Reads the `released_at` timestamp kept on `turn_ledger` for `turn`, or null. */
  async turnReleasedAt(user: string, turn: string): Promise<number | null> {
    await this.settled();
    const row = this.d.db.query<{ released_at: number | null }, [string, string]>("SELECT released_at FROM turn_ledger WHERE user = ? AND turn = ?").get(user, turn);
    return row?.released_at ?? null;
  }

  /** Reads the Lumiverse target message id recorded on `turn_ledger` for `turn` (for swipe/regenerate replacement), or null. */
  async turnMessageTarget(user: string, turn: string): Promise<string | null> {
    await this.settled();
    const row = this.d.db.query<{ message: string }, [string, string]>("SELECT message FROM turn_ledger WHERE user = ? AND turn = ?").get(user, turn);
    if (row === null) return null;
    const msg = parseJson<Partial<LedgerMessage>>(row.message, {});
    return typeof msg.target === "string" && msg.target.trim() !== "" ? msg.target.trim() : null;
  }

  /** Returns the earlier attempt id already carried onto `turn` via `play_carry`, or null if none. */
  async carriedFrom(user: string, turn: string): Promise<string | null> {
    const mem = this.#carriedFrom.get(`${user}\0${turn}`);
    if (mem !== undefined) return mem;
    await this.settled();
    const row = this.d.db
      .query<{ value: string }, [string, string]>("SELECT value FROM turn_ledger_meta WHERE user = ? AND turn = ? AND kind = 'play_carry' AND key = 'from'")
      .get(user, turn);
    if (row === null || row.value.trim() === "") return null;
    this.#carriedFrom.set(`${user}\0${turn}`, row.value);
    return row.value;
  }

  /**
   * Records that `toTurn` carried pre-reply play from `fromTurn` (RPE 4.75 `play_carry`), copying
   * pre-reply ledger metadata (`spot:table`, `spot:beat`, `hour`) and registering carried table windows.
   */
  async recordPlayCarry(user: string, toTurn: string, fromTurn: string, tables: readonly string[]): Promise<void> {
    this.#carriedFrom.set(`${user}\0${toTurn}`, fromTurn);
    await this.#queue((db) => {
      db.run("INSERT OR REPLACE INTO turn_ledger_meta (user, turn, kind, key, value, extra) VALUES (?, ?, 'play_carry', 'from', ?, NULL)", [user, toTurn, fromTurn]);
      db.run(
        `INSERT OR IGNORE INTO turn_ledger_meta (user, turn, kind, key, value, extra)
         SELECT user, ?1, kind, key, value, extra FROM turn_ledger_meta
         WHERE user = ?2 AND turn = ?3 AND kind IN ('spot:table', 'spot:beat', 'hour')`,
        [toTurn, user, fromTurn],
      );
      for (const table of tables) {
        db.run("INSERT OR IGNORE INTO turn_ledger_meta (user, turn, kind, key, value, extra) VALUES (?, ?, 'carried_table', ?, '', NULL)", [user, toTurn, table]);
      }
    }, "recording play_carry on ledger");
  }

  /**
   * Computes `raised.waiting` for `turn` (RPE 4.75 (e), `guidance/.rules/raised.md`):
   * - `unweighed`: direct lines said in `turn` to `co-writer` by a session other than `author`
   *   since which no piece of `co-writer` has ended cleanly (`by`, first line as `what`).
   * - `yours`: direct lines `co-writer` said to `author` in `turn` since which `author` has said
   *   nothing to `co-writer` (first line as `what`).
   */
  async raisedWaiting(user: string, chat: string, turn: string, partition?: string): Promise<{ unweighed: { by: string; what: string }[]; yours: { what: string }[] }> {
    await this.settled();
    const filter = traceKey(this.d.db, partition);
    const rows = this.d.db
      .query<{ seq: number; from: string; to: string; text: string }, string[]>(
        'SELECT seq, "from", "to", text FROM turn_ledger_speech WHERE user = ? AND turn = ? AND is_window = 0' + filter.where + ' ORDER BY seq',
      )
      .all(user, turn, ...filter.args);
    if (rows.length === 0) return { unweighed: [], yours: [] };
    const weighedRow = this.d.db
      .query<{ value: string }, [string, string, string]>("SELECT value FROM turn_ledger_meta WHERE user = ? AND turn = ? AND kind = 'raised_weighed' AND key = ?")
      .get(user, turn, partition ?? "co-writer");
    const weighedSeq = weighedRow !== null && Number.isFinite(Number(weighedRow.value)) ? Number(weighedRow.value) : 0;

    const norm = (raw: string): string => raw.trim().replace(/^@/, "").toLowerCase();
    const firstLine = (raw: string): string => raw.split(/\r?\n/).find((line) => line.trim() !== "")?.trim() ?? "";

    let lastAuthorToCoWriterSeq = 0;
    for (const r of rows) {
      if (norm(r.from) === "author" && norm(r.to) === "co-writer" && r.seq > lastAuthorToCoWriterSeq) {
        lastAuthorToCoWriterSeq = r.seq;
      }
    }

    const nameOf = (speaker: string): string => {
      const clean = speaker.trim().replace(/^@/, "");
      if (!clean.startsWith("character:")) return clean;
      const charId = clean.slice("character:".length);
      try {
        const u = this.d.store.user(user);
        if (u.chat(chat) !== null) {
          const found = charactersOf(this.d.store.db, user, chatLine(u, chat)).find((c) => c.id === charId);
          if (found !== undefined) return found.name;
        }
      } catch {
        // Fall back to the raw key when cast cannot be read.
      }
      return clean;
    };

    const unweighed: { by: string; what: string }[] = [];
    const yours: { what: string }[] = [];
    for (const r of rows) {
      const fromNorm = norm(r.from);
      const toNorm = norm(r.to);
      if (toNorm === "co-writer" && fromNorm !== "author" && fromNorm !== "owner" && fromNorm !== "co-writer" && r.seq > weighedSeq) {
        const what = firstLine(r.text);
        if (what !== "") unweighed.push({ by: nameOf(r.from), what });
      } else if (fromNorm === "co-writer" && toNorm === "author" && r.seq > lastAuthorToCoWriterSeq) {
        const what = firstLine(r.text);
        if (what !== "") yours.push({ what });
      }
    }
    return { unweighed, yours };
  }

  /**
   * Called when a turn's reply goes out (`released`): sets `released_at`, ensures at least one reply
   * part exists, and computes + stores what is owed by rule 4.56 (b).
   */
  onReleased(scope: Scope & { turn: string }, release: Release, at: number = this.d.now(), writerWords: string | null = null, partition?: string): Promise<void> {
    this.captureReleaseWatermark(scope.user, scope.turn, at);
    return this.#onTurn(scope.user, scope.turn, async () => {
      // Barrier on the write queue so pieces, speech, and parts emitted right before release are committed first.
      await this.#queue(() => undefined, "flushing ledger before release");
      const { user, chat, turn } = scope;
      const headerRow = this.d.db
        .query<{ message: string; released_at: number | null }, [string, string]>("SELECT message, released_at FROM turn_ledger WHERE user = ? AND turn = ?")
        .get(user, turn);
      if (headerRow !== null && headerRow.released_at !== null) return;
      const messageWorkflow = headerRow === null ? null : (parseJson<Partial<LedgerMessage>>(headerRow.message, {}).workflow ?? null);
      const chosenWorkflow =
        this.d.db
          .query<{ value: string }, [string, string]>("SELECT value FROM turn_ledger_meta WHERE user = ? AND turn = ? AND kind = 'workflow' AND key = 'chosen'")
          .get(user, turn)?.value ?? null;
      const workflow = (chosenWorkflow ?? messageWorkflow)?.trim().toLowerCase() ?? null;
      const settings = await turnSettings(this.d.files, scope, this.d.log).catch(() => null);
      const outlineName = settings?.outlineWindow ?? "outline";
      const toldName = settings?.toldWindow ?? "told";
      const offscreenOn = await this.#offscreenOn(scope);

      const windows = this.d.windows();
      const [outlineView, toldView] = await Promise.all([
        windows.read(scope, outlineName).catch(() => undefined),
        windows.read(scope, toldName).catch(() => undefined),
      ]);
      const outline = parseOutline(outlineName, outlineView);

      // Gather existing parts, pieces, speech from DB.
      const existingParts = this.d.db.query<PartDbRow, [string, string]>("SELECT part, ord, by_ref, beats, released_at, length, writer_words, played_for_user FROM turn_ledger_part WHERE user = ? AND turn = ? ORDER BY ord").all(user, turn);
      const filter = traceKey(this.d.db, partition);
      const pieces = this.d.db.query<PieceRow, string[]>("SELECT * FROM turn_ledger_piece WHERE user = ? AND turn = ?" + filter.where + " ORDER BY started").all(user, turn, ...filter.args);
      const speeches = this.d.db.query<SpeechDbRow, string[]>(`SELECT "from", "to", is_window, text, wait, wake, at, run FROM turn_ledger_speech WHERE user = ? AND turn = ?${filter.where} ORDER BY seq`).all(user, turn, ...filter.args);

      // Determine people who played, were asked, or were settled in a told beat -> `landed:<person>`, and everyone who lived something -> `take-in:<person>`.
      const landedPeople = new Set<string>();
      const livedPeople = new Set<string>();
      const castIndex = this.#loadCastIndex(user, chat);

      const addPerson = (raw: string, def?: string): void => {
        const key = this.#canonicalPersonKey(user, chat, raw, def, castIndex);
        if (key !== null) {
          landedPeople.add(key);
          livedPeople.add(key);
        }
      };

      // 1. From outline beats: played (`campfire`, `tabletop`), asked (`asked`), settled in a told beat (`told`).
      for (const beat of outline.beats) {
        if (beat.mode === "told" || beat.mode === "asked" || beat.mode === "campfire" || beat.mode === "tabletop") {
          for (const key of beat.people) addPerson(key);
        }
      }
      // 2. From `turn.toldWindow`: anyone named in a told beat part.
      if (toldView !== undefined) {
        for (const part of toldView.parts) {
          const text = part.versions.at(-1)?.text ?? "";
          for (const key of extractPeopleKeys(text)) addPerson(key);
        }
      }
      // 3. From pieces tagged with this turn: any character or ensemble session that played or was asked.
      for (const p of pieces) {
        if (p.key !== null) addPerson(p.key, p.definition);
        else if (p.plays !== null) addPerson(p.plays, p.definition);
      }
      // 4. From speech during this turn: any person spoken to directly (asked) or speaking into a table window (played).
      for (const s of speeches) {
        if (!s.is_window) addPerson(s.to);
        addPerson(s.from);
      }
      // 5. From cast perceptions recorded for this turn: anyone who lived something (`take-in:<person>`).
      try {
        const u = this.d.store.user(user);
        if (u.turn(turn) !== null) {
          const recordPeople = await this.d.store.afar(() => {
            const lived: string[] = [];
            const landed: string[] = [];
            const cast = CastRecord.read(this.d.store, user, castAt(u, chat, turn));
            for (const item of cast.items.values()) {
              if (item.part === "perception" && !item.dropped && perceivedTurn(item) === turn) {
                lived.push(`character:${item.character}`);
              }
            }
            // 6. From story record threads with `by` + `end` where `told !== true`: keeper owes telling each person what became of their commitment (`4.01-means.md` §3.8a, task 4.66 (d)).
            const story = StoryRecord.read(this.d.store, user, storyAt(u, chat, turn));
            const chats = chatLine(u, chat);
            for (const c of untoldCommitments(story, turn)) {
              const found = findCharacter(this.d.store.db, user, chats, c.by);
              landed.push(`character:${found?.id ?? c.by}`);
            }
            return { lived, landed };
          });
          for (const key of recordPeople.lived) livedPeople.add(key);
          for (const key of recordPeople.landed) landedPeople.add(key);
        }
      } catch (error) {
        if (!(error instanceof StoreInputError || error instanceof JoinedTurnError)) throw error;
        // Cast/story record unreadable for a turn with no store row: keep what outline/pieces gave.
      }

      // Check `offstage` / clock movement first so `owesEngine` can gate on actual world movement too.
      const u = this.d.store.user(user);
      const changes = u.turn(turn) === null ? [] : u.changes(turn);
      const stagedAnything = changes.some((c) => c.lane === "engine" && c.applied);
      const touchedPromise = changes.some((c) => c.op === "place.promise" && c.applied);
      const promises =
        this.d.readPromises !== undefined
          ? await this.d.readPromises(user, chat, turn)
          : await promisesOfTurnOffThread(this.d.store, user, chat, turn);
      const promisedAnything = promises.length > 0;

      let clockMoved = false;
      if (u.turn(turn) !== null) {
        try {
          clockMoved = await this.d.store.afar(() => u.stateAt(turn).state.world.clock !== u.startOf(turn).state.world.clock);
        } catch (error) {
          if (!(error instanceof StoreInputError || error instanceof JoinedTurnError)) throw error;
          clockMoved = false;
        }
      }
      const owesOffstage = clockMoved && offscreenOn;

      // Check `engine` owed condition: staged engine writes, time passed, Promises made/touched,
      // or explicit engine/GM/Clerk cues (spots, beat hours, trials, GM/Clerk stretches/speech).
      // Quiet pure-dialogue or ruling turns with zero world movement do not needlessly wake `@clerk`.
      const laneOf = (raw: string): string => raw.replace(/^@/, "");
      const hasEngineActivity =
        pieces.some((p) => p.definition === "gm" || p.definition === "co-gm" || p.key === "gm" || p.key === "clerk") ||
        speeches.some((s) => {
          const to = laneOf(s.to);
          const from = laneOf(s.from);
          return to === "gm" || to === "clerk" || from === "gm" || from === "clerk";
        }) ||
        (this.d.db.query<{ n: number }, [string, string]>("SELECT count(*) AS n FROM turn_ledger_meta WHERE user = ? AND turn = ? AND kind IN ('spot:table', 'spot:beat', 'hour')").get(user, turn)?.n ?? 0) > 0 ||
        (this.d.db.query<{ n: number }, [string, string]>("SELECT count(*) AS n FROM trial WHERE user = ? AND turn = ?").get(user, turn)?.n ?? 0) > 0;
      const owesEngine = stagedAnything || touchedPromise || promisedAnything || clockMoved || hasEngineActivity;

      // Build the owed list per 4.56 (b); a pure `ruling` turn that changed nothing in the story,
      // cast, or world owes no post-reply work (`workflows/ruling.md`).
      const pureRuling =
        workflow === "ruling" &&
        changes.every((change) => ownRulingRecord(change, turn)) &&
        !stagedAnything &&
        !promisedAnything &&
        !clockMoved &&
        landedPeople.size === 0 &&
        livedPeople.size === 0;
      const owed: { item: string; lane: string; person: string | null }[] = [];
      if (!pureRuling) {
        owed.push(
          { item: "story", lane: "keeper", person: null },
          { item: "cast", lane: "keeper", person: null },
        );
        for (const person of [...landedPeople].sort()) owed.push({ item: `landed:${person}`, lane: "keeper", person });
        for (const person of [...livedPeople].sort()) owed.push({ item: `take-in:${person}`, lane: person, person });
        if (owesEngine) owed.push({ item: "engine", lane: "clerk", person: null });
        if (owesOffstage) owed.push({ item: "offstage", lane: "director", person: null });
        owed.push({ item: "close", lane: "author", person: null });
      }

      const allBeatNames = outline.beats.filter((b) => b.part !== "end").map((b) => b.part);
      const turnUnderstudyPlay = this.understudyPlayForTurn(user, turn)?.what ?? null;

      await this.#queue((db) => {
        // Ensure a header exists (in case a test triggered release without `beginTurn`).
        db.run(
          `INSERT INTO turn_ledger (user, turn, chat, session, message, released_at, created)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (user, turn) DO UPDATE SET released_at = COALESCE(turn_ledger.released_at, excluded.released_at)`,
          [user, turn, chat, scope.session, JSON.stringify({ text: null, id: null, kind: "new", whole: false, speaker: null, target: null, swipe: null, workflow: null, feedback: null, received: at }), at, at],
        );
        // If no part was released individually, record the single released reply as one part.
        if (existingParts.length === 0) {
          db.run(
            `INSERT OR IGNORE INTO turn_ledger_part (user, turn, part, ord, by_ref, beats, released_at, length, writer_words, played_for_user)
             VALUES (?, ?, 'whole', 1, ?, ?, ?, ?, ?, ?)`,
            [user, turn, JSON.stringify(release.by), JSON.stringify(allBeatNames), at, release.length, writerWords, turnUnderstudyPlay],
          );
          if (turnUnderstudyPlay !== null) {
            db.run("INSERT OR IGNORE INTO turn_ledger_meta (user, turn, kind, key, value, extra) VALUES (?, ?, 'played_for_user', 'whole', ?, NULL)", [user, turn, turnUnderstudyPlay]);
          }
        } else {
          db.run("UPDATE turn_ledger_part SET released_at = COALESCE(released_at, ?) WHERE user = ? AND turn = ?", [at, user, turn]);
          if (turnUnderstudyPlay !== null && existingParts.every((p) => p.played_for_user === null)) {
            const firstPart = existingParts[0]!.part;
            db.run("UPDATE turn_ledger_part SET played_for_user = COALESCE(played_for_user, ?) WHERE user = ? AND turn = ? AND part = ?", [turnUnderstudyPlay, user, turn, firstPart]);
            db.run("INSERT OR IGNORE INTO turn_ledger_meta (user, turn, kind, key, value, extra) VALUES (?, ?, 'played_for_user', ?, ?, NULL)", [user, turn, firstPart, turnUnderstudyPlay]);
          }
        }
        for (const item of owed) {
          db.run(
            "INSERT OR IGNORE INTO turn_ledger_owed (user, turn, chat, item, lane, person, created) VALUES (?, ?, ?, ?, ?, ?, ?)",
            [user, turn, chat, item.item, item.lane, item.person, at],
          );
        }
        // Task 4.65 (f): any trial of a turn still open when its reply is released is dropped automatically.
        const under = playedUnder(turn, this.d.runs.ofTurn(user, turn));
        db.run(
          "UPDATE trial SET status = 'dropped', updated = ? WHERE user = ? AND turn IN (SELECT value FROM json_each(?)) AND status = 'open'",
          [at, user, JSON.stringify(under)],
        );
      }, "recording released reply and owed items on ledger");
    });
  }

  async #offscreenOn(scope: Scope): Promise<boolean> {
    try {
      const read = readConfig(await portTexts(this.d.files, scope), this.d.log, [OFFSCREEN_ON_DEF]);
      return read.value(OFFSCREEN_ON_DEF) === true;
    } catch {
      return true;
    }
  }

  /** Extracts any turn ids of `chat` mentioned in `text` that currently owe work, always including `ownTurn`. */
  #turnsMentioned(user: string, chat: string | undefined, text: string, ownTurn: string): string[] {
    const out = new Set<string>([ownTurn]);
    if (chat !== undefined && text !== "") {
      const owedTurns = this.d.db.query<{ turn: string }, [string, string]>("SELECT DISTINCT turn FROM turn_ledger_owed WHERE user = ? AND chat = ?").all(user, chat);
      for (const row of owedTurns) {
        if (text.includes(row.turn)) out.add(row.turn);
      }
    }
    return [...out];
  }

  /** Extracts and resolves canonical person/ensemble keys (`character:<id>`, `ensemble:<key>`) from `perceive` tool arguments. */
  #perceivePeople(user: string, chat: string | undefined, turn: string | undefined, args: Record<string, unknown>): string[] {
    const people = new Set<string>();
    const u = chat !== undefined ? this.d.store.user(user) : null;
    const hasChat = u !== null && chat !== undefined && u.chat(chat) !== null;
    const chats = hasChat && chat !== undefined ? chatLine(u, chat) : [];
    const chars = hasChat ? charactersOf(this.d.store.db, user, chats) : [];
    const atTurn = hasChat && turn !== undefined && u.turn(turn)?.chat === chat ? turn : null;

    const add = (raw: unknown): void => {
      if (Array.isArray(raw)) {
        for (const entry of raw) add(entry);
        return;
      }
      if (typeof raw !== "string") return;
      const clean = raw.trim().replace(/^@/, "");
      if (clean === "") return;
      if (clean.startsWith("ensemble:")) {
        people.add(clean);
        if (hasChat && chat !== undefined) {
          const group = groupAt(this.d.store, user, chat, atTurn, clean.slice("ensemble:".length));
          if (group !== null) people.add(`ensemble:${group.key}`);
        }
        return;
      }
      const bare = clean.startsWith("character:") ? clean.slice("character:".length) : clean;
      if (hasChat) {
        const byPerson = chars.find((c) => c.person === bare || c.id === bare);
        const found = byPerson ?? findCharacter(this.d.store.db, user, chats, bare);
        if (found !== null) {
          people.add(`character:${found.id}`);
          return;
        }
        if (!clean.startsWith("character:") && chat !== undefined) {
          const group = groupAt(this.d.store, user, chat, atTurn, bare);
          if (group !== null) {
            people.add(`ensemble:${group.key}`);
            return;
          }
        }
      }
      people.add(clean.startsWith("character:") ? clean : `character:${bare}`);
    };
    add(args.who);
    add(args.person);
    add(args.people);
    for (const key of ["perceptions", "landed", "items"]) {
      const list = args[key];
      if (Array.isArray(list)) {
        for (const entry of list) {
          if (isRecord(entry)) add(entry.who ?? entry.person);
        }
      }
    }
    return [...people];
  }

  /** Closes `landed:<person>` or `take-in:<person>` items on released turns of `chat` by the call that did it (task 4.56 (c)). */
  async #closePersonItemsByCall(user: string, chat: string, prefix: "landed" | "take-in", people: readonly string[], targetTurn: string | null, closer: LedgerOwedClosure): Promise<void> {
    if (people.length === 0) return;
    await this.#queue((db) => this.#closePeople(db, user, chat, prefix, people, targetTurn, closer), `closing ${prefix} items by call`);
  }

  #closePeople(db: Database, user: string, chat: string, prefix: "landed" | "take-in", people: readonly string[], targetTurn: string | null, closer: LedgerOwedClosure): void {
    const items = people.map((p) => `${prefix}:${p}`);
    const rows = targetTurn !== null
      ? db.query<{ turn: string; item: string }, [string, string, string]>("SELECT o.turn, o.item FROM turn_ledger_owed o JOIN turn_ledger l ON l.user = o.user AND l.turn = o.turn WHERE o.user = ? AND o.turn = ? AND l.released_at IS NOT NULL AND o.item IN (SELECT value FROM json_each(?))").all(user, targetTurn, JSON.stringify(items))
      : db.query<{ turn: string; item: string }, [string, string, string]>("SELECT o.turn, o.item FROM turn_ledger_owed o JOIN turn_ledger l ON l.user = o.user AND l.turn = o.turn WHERE o.user = ? AND o.chat = ? AND l.released_at IS NOT NULL AND o.item IN (SELECT value FROM json_each(?))").all(user, chat, JSON.stringify(items));
    for (const row of rows) {
      db.run(
        `INSERT OR REPLACE INTO turn_ledger_owed_close (user, turn, item, closing_turn, closing_piece, closing_run, closing_agent, at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [user, row.turn, row.item, closer.turn, closer.piece, closer.run, closer.agent, closer.at],
      );
    }
  }

  /** Reads the chat's lightweight SQLite cast character index (zero store folds). */
  #loadCastIndex(user: string, chat: string): { chats: string[]; chars: Character[] } {
    if (chat === "") return { chats: [], chars: [] };
    const u = this.d.store.user(user);
    if (u.chat(chat) === null) return { chats: [], chars: [] };
    const chats = chatLine(u, chat);
    const chars = chats.length > 0 ? charactersOf(this.d.store.db, user, chats) : [];
    return { chats, chars };
  }

  /** Resolves a bare character id, world person id, or display name against a chat's SQLite cast records. */
  #resolveCastCharacter(user: string, bare: string, cast: { chats: string[]; chars: Character[] }): Character | null {
    if (cast.chats.length === 0 || cast.chars.length === 0) return null;
    const byIdOrPerson = cast.chars.find((c) => c.id === bare || c.person === bare);
    if (byIdOrPerson !== undefined) return byIdOrPerson;
    return findCharacter(this.d.store.db, user, cast.chats, bare);
  }

  /** Resolves a person reference to its canonical key (`character:<id>` for known cast characters, or normalized key). */
  #canonicalPersonKey(user: string, chat: string, raw: string, def?: string, cachedCast?: { chats: string[]; chars: Character[] }): string | null {
    const key = normalizePersonKey(raw, def);
    if (key === null) return null;
    if (!key.startsWith("character:") || chat === "") return key;
    const bare = key.slice("character:".length).trim();
    if (bare === "") return null;
    const cast = cachedCast ?? this.#loadCastIndex(user, chat);
    const found = this.#resolveCastCharacter(user, bare, cast);
    return found !== null ? `character:${found.id}` : key;
  }

  /** Returns all candidate keys for matching `take-in` rows (canonical `character:<id>` plus legacy display-name key). */
  #personMatchKeys(user: string, chat: string, raw: string | null, def?: string, cachedCast?: { chats: string[]; chars: Character[] }): string[] {
    if (raw === null) return [];
    const norm = normalizePersonKey(raw, def);
    if (norm === null) return [];
    if (!norm.startsWith("character:") || chat === "") return [norm];
    const bare = norm.slice("character:".length).trim();
    if (bare === "") return [];
    const cast = cachedCast ?? this.#loadCastIndex(user, chat);
    const found = this.#resolveCastCharacter(user, bare, cast);
    if (found === null) return [norm];
    const out = new Set<string>([`character:${found.id}`, norm]);
    if (found.name.trim() !== "") out.add(`character:${found.name.trim()}`);
    return [...out];
  }

  /** Resolves the session and member person keys (`character:<id>`, `ensemble:<group>`, and ensemble members) owned by a `take-in` piece. */
  #takeInKeysOfPiece(user: string, chat: string, pieceTurn: string, piece: Pick<PieceRow, "definition" | "key" | "plays" | "job">): string[] {
    const keys = new Set<string>();
    const cast = this.#loadCastIndex(user, chat);
    for (const k of this.#personMatchKeys(user, chat, piece.key, piece.definition, cast)) keys.add(k);
    for (const k of this.#personMatchKeys(user, chat, piece.plays, piece.definition, cast)) keys.add(k);
    if (chat !== "") {
      for (const key of [...keys]) {
        if (!key.startsWith("ensemble:")) continue;
        try {
          const u = this.d.store.user(user);
          const atTurn = u.turn(pieceTurn)?.chat === chat ? pieceTurn : null;
          const group = groupAt(this.d.store, user, chat, atTurn, key, piece.job);
          if (group !== null) {
            for (const member of group.members) {
              keys.add(`character:${member.character.id}`);
              if (member.character.name.trim() !== "") keys.add(`character:${member.character.name.trim()}`);
            }
          }
        } catch {
          // Best-effort ensemble member resolution; keep the ensemble key itself.
        }
      }
    }
    return [...keys];
  }

  /** Closes a lane's owed items (or a played person's `take-in` items) when a piece ends cleanly (`status === "done"`, task 4.56 (c)). */
  async #closeOnCleanEnd(user: string, chat: string, pieceTurn: string, run: string, agent: string, at: number, partition?: string): Promise<void> {
    const filter = traceKey(this.d.db, partition);
    const piece = this.d.db.query<PieceRow, string[]>("SELECT * FROM turn_ledger_piece WHERE user = ? AND run = ? AND agent = ?" + filter.where).get(user, run, agent, ...filter.args);
    if (piece === null || piece.state !== "done") return;

    const listed = parseJson<string[]>(piece.listed_turns, []);
    const targetTurns = listed.length > 0 ? listed : [pieceTurn];
    const closer: LedgerOwedClosure = { piece: piece.id, run, agent, turn: pieceTurn, at };

    if (piece.purpose === "take-in") {
      const people = this.#takeInKeysOfPiece(user, chat, pieceTurn, piece);
      if (people.length === 0) return;
      const items = people.map((p) => `take-in:${p}`);
      const directTurns = new Set<string>(targetTurns);
      const { turns: pathTurns, onPath } = chat !== "" ? this.#activeTurnsOnPath(user, chat, pieceTurn) : { turns: [] as string[], onPath: new Set<string>() };
      const cut = pathTurns.indexOf(pieceTurn);
      const upToPiece = cut >= 0 ? pathTurns.slice(0, cut + 1) : pathTurns;
      const candidateTurns = [...new Set<string>([...targetTurns, ...upToPiece])];
      await this.#queue((db) => {
        for (const targetTurn of candidateTurns) {
          const header = db.query<{ released_at: number | null }, [string, string]>("SELECT released_at FROM turn_ledger WHERE user = ? AND turn = ?").get(user, targetTurn);
          if (header === null || header.released_at === null) continue;
          const owedRows = db
            .query<{ item: string }, [string, string, string]>(
              "SELECT item FROM turn_ledger_owed WHERE user = ? AND turn = ? AND item IN (SELECT value FROM json_each(?))",
            )
            .all(user, targetTurn, JSON.stringify(items));
          for (const row of owedRows) {
            if (!directTurns.has(targetTurn)) {
              const existingCloses = db
                .query<{ closing_turn: string }, [string, string, string]>(
                  "SELECT closing_turn FROM turn_ledger_owed_close WHERE user = ? AND turn = ? AND item = ?",
                )
                .all(user, targetTurn, row.item);
              if (existingCloses.some((c) => this.#closingTurnStands(user, chat, targetTurn, c.closing_turn, onPath))) continue;
            }
            // Preserve any earlier call-based closer on this closing_turn; close 0-write clean `take-in` completions
            // as well as any earlier unclosed on-path `take-in` items carried forward up through `pieceTurn`.
            db.run(
              `INSERT OR IGNORE INTO turn_ledger_owed_close (user, turn, item, closing_turn, closing_piece, closing_run, closing_agent, at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
              [user, targetTurn, row.item, closer.turn, closer.piece, closer.run, closer.agent, closer.at],
            );
          }
        }
      }, "closing take-in owed items on clean piece end");
      return;
    }

    const lane = laneOfPiece(piece);
    if (lane === null) return;
    const isOwedPiece = piece.owed === 1 || piece.purpose === "owed";
    // For keeper, clerk, and director: only a piece begun for `owed` closes the lane's items.
    // For author: its own piece continuing past release (or begun for `owed`) closes `close`.
    if (lane !== "author" && !isOwedPiece) return;

    await this.#queue((db) => {
      for (const targetTurn of targetTurns) {
        const header = db.query<{ released_at: number | null }, [string, string]>("SELECT released_at FROM turn_ledger WHERE user = ? AND turn = ?").get(user, targetTurn);
        if (header === null || header.released_at === null) continue;
        const owedRows = db.query<{ item: string }, [string, string, string]>("SELECT item FROM turn_ledger_owed WHERE user = ? AND turn = ? AND lane = ?").all(user, targetTurn, lane);
        for (const row of owedRows) {
          // If an item already has a valid closure on this closing_turn (e.g. a person item closed by a call), leave that closer; else record this piece.
          db.run(
            `INSERT OR IGNORE INTO turn_ledger_owed_close (user, turn, item, closing_turn, closing_piece, closing_run, closing_agent, at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            [user, targetTurn, row.item, closer.turn, closer.piece, closer.run, closer.agent, closer.at],
          );
        }
      }
    }, `closing ${lane} owed items on clean piece end`);
  }

  // ---------------------------------------------------------------- reading the ledger

  /** Whether `closingTurn` still stands on `chat`'s path when reading `ownerTurn`'s ledger (task 4.56 (c)). */
  #closingTurnStands(user: string, chat: string, ownerTurn: string, closingTurn: string, onPath: ReadonlySet<string>): boolean {
    if (this.#leftTurns.has(`${user}\0${closingTurn}`)) return false;
    const u = this.d.store.user(user);
    const row = u.turn(closingTurn);
    if (row !== null && row.status === "dropped") return false;
    // A closure by a piece of the turn itself stands while this turn itself hasn't been dropped.
    if (closingTurn === ownerTurn) return true;
    // A closure by a later turn stands iff that later turn is on the chat's current path (or still open/running before being tied).
    if (onPath.has(closingTurn)) return true;
    if (row !== null && row.status === "open" && this.d.runs.running(user, closingTurn) !== undefined) return true;
    return false;
  }

  /** Untold settled commitments (`story_record` `thread` with `by`, `end` in `stands`/`put_back`/`let_go`, and `told !== true`) at `turn` (or all open/settled untold on `chat` when `turn` is omitted). */
  untoldCommitments(user: string, chat: string, turn?: string): UntoldCommitment[] {
    try {
      const u = this.d.store.user(user);
      if (u.chat(chat) === null) return [];
      const story = StoryRecord.read(this.d.store, user, storyAt(u, chat, turn ?? null));
      return untoldCommitments(story, turn);
    } catch {
      return [];
    }
  }

  /** Assembles the complete ledger for `turn` without embedding any trace records. */
  async read(user: string, chat: string, turn: string, partition?: string): Promise<TurnLedger> {
    await this.settled();

    const runs = this.d.runs.ofTurn(user, turn);
    const latest = runs.at(-1) ?? null;
    const under = playedUnder(turn, runs);
    const underJson = JSON.stringify(under);

    const header = this.d.db.query<LedgerRow, [string, string]>("SELECT turn, chat, session, message, released_at, created FROM turn_ledger WHERE user = ? AND turn = ?").get(user, turn);
    const session = header?.session ?? latest?.session ?? "";
    const scope: Scope & { turn: string } = { user, chat, session, turn };

    // Read settings for window names (`turn.outlineWindow`, `turn.hoursWindow`).
    const settings = await turnSettings(this.d.files, scope, this.d.log).catch(() => null);
    const outlineName = settings?.outlineWindow ?? "outline";
    const hoursName = settings?.hoursWindow ?? "sandbox";

    // Read outline & hours windows from RPH's shared windows API.
    const windows = this.d.windows();
    const [outlineView, hoursView] = await Promise.all([
      session !== "" ? windows.read(scope, outlineName).catch(() => undefined) : Promise.resolve(undefined),
      session !== "" ? windows.read(scope, hoursName).catch(() => undefined) : Promise.resolve(undefined),
    ]);
    const outline = parseOutline(outlineName, outlineView);
    const beatNameSet = new Set(outline.beats.map((b) => b.part));

    // Read hours & spots metadata (seams for 4.65 & 4.68) and merge with `turn.hoursWindow`.
    const metaRows = this.d.db.query<MetaDbRow, [string, string]>("SELECT kind, key, value, extra FROM turn_ledger_meta WHERE user = ? AND turn IN (SELECT value FROM json_each(?)) AND kind NOT LIKE 'scene:%'").all(user, underJson);
    const hoursByBeat = new Map<string, LedgerHour>();
    for (const h of parseHoursWindow(hoursName, hoursView, beatNameSet)) hoursByBeat.set(h.beat, h);
    const spots: LedgerSpot[] = [];
    const beatSpot = new Map<string, string>();
    for (const m of metaRows) {
      if (m.kind === "hour") {
        hoursByBeat.set(m.key, { beat: m.key, hour: m.value, window: null });
      } else if (m.kind === "spot:beat") {
        spots.push({ kind: "beat", key: m.key, spot: m.value, beat: m.key });
        beatSpot.set(m.key, m.value);
      } else if (m.kind === "spot:table") {
        spots.push({ kind: "table", key: m.key, spot: m.value, beat: m.extra });
      }
    }
    const hours = [...hoursByBeat.values()];
    for (const beat of outline.beats) {
      beat.hour = hoursByBeat.get(beat.part)?.hour ?? null;
      beat.spot = beatSpot.get(beat.part) ?? null;
    }

    // Live runs and waits overlay from `harness.live`.
    let liveRunning: RunView[] = [];
    try {
      liveRunning = this.d.live().running(user);
    } catch {
      liveRunning = [];
    }
    let liveWaits: WaitView[] = [];
    try {
      liveWaits = await this.d.live().waiting(user, chat);
    } catch {
      liveWaits = [];
    }
    // Select and join trace rows without yielding between the scope check and the reads.
    const filter = traceSelection(this.d.db, user, underJson, partition);
    const selected = " WHERE user = ? AND turn IN (SELECT value FROM json_each(?))" + filter.where;
    const pieceRows = this.d.db.query<PieceRow, string[]>("SELECT * FROM turn_ledger_piece" + selected + " ORDER BY started, rowid").all(user, underJson, ...filter.args);
    const callRows = this.d.db.query<CallDbRow, string[]>("SELECT * FROM turn_ledger_call" + selected + " ORDER BY at, call").all(user, underJson, ...filter.args).map(callRowOf);
    const callsByPiece = new Map<string, CallLedgerRow[]>();
    for (const c of callRows) {
      const k = JSON.stringify([c.traceScope, c.run, c.agent]);
      const list = callsByPiece.get(k);
      if (list === undefined) callsByPiece.set(k, [c]);
      else list.push(c);
    }

    const liveWaitsByPiece = new Map<string, string[]>();
    for (const w of liveWaits) {
      if (w.scope.turn !== undefined && !under.includes(w.scope.turn)) continue;
      const k = this.#agentKey(w.run, w.agent.id);
      const targets =
        w.wait.on === "answer"
          ? w.wait.from
          : w.wait.on === "approval"
            ? ["user"]
            : w.wait.on === "hold"
              ? [w.wait.reason]
              : [w.wait.on];
      const existing = liveWaitsByPiece.get(k);
      if (existing === undefined) liveWaitsByPiece.set(k, [...targets]);
      else existing.push(...targets);
    }

    const now = this.d.now();
    const pieces: LedgerPiece[] = pieceRows.map((p) => {
      const k = this.#agentKey(p.run, p.agent);
      const { usage, cutShort } = mergeCallsUsage(callsByPiece.get(JSON.stringify([p.trace_scope, p.run, p.agent])) ?? []);
      const storedWaits = parseJson<string[]>(p.waiting_on, []);
      const overlaidWaits = p.trace_scope ? undefined : liveWaitsByPiece.get(k);
      const active = p.ended === null;
      const waitingOn = active ? [...new Set([...storedWaits, ...(overlaidWaits ?? [])])] : [];
      const state: LedgerPieceState = active ? (waitingOn.length > 0 ? "waiting" : (p.state as LedgerPieceState)) : (p.state as LedgerPieceState);
      return {
        id: p.id,
        run: p.run,
        agent: p.agent,
        definition: p.definition,
        key: p.key,
        plays: p.plays,
        operation: (p.operation as AgentOperation | null) ?? null,
        purpose: p.purpose,
        job: p.job,
        owed: p.owed === 1,
        wokenBy: p.woken_by,
        window: p.window,
        state,
        waitingOn,
        waitedOnBy: [],
        usage,
        cutShort,
        started: p.started,
        ended: p.ended,
        ms: Math.max(0, (p.ended ?? now) - p.started),
        error: p.error,
      };
    });

    // Populate `waitedOnBy` on each piece from all active pieces' `waitingOn`.
    const normTarget = (t: string): string => t.trim().replace(/^@/, "");
    const scopes = new Map(pieceRows.map(p => [p.id, p.trace_scope]));
    for (const waiter of pieces) {
      if (waiter.ended !== null || waiter.waitingOn.length === 0) continue;
      const waiterName = waiter.key ?? waiter.definition;
      for (const target of waiter.waitingOn) {
        const clean = normTarget(target);
        for (const p of pieces) {
          if (p.id === waiter.id || scopes.get(p.id) !== scopes.get(waiter.id)) continue;
          if (p.key === clean || p.agent === clean || p.definition === clean || p.window === target) {
            if (!p.waitedOnBy.includes(waiterName)) p.waitedOnBy.push(waiterName);
          }
        }
      }
    }

    // Aggregate usage across all deduplicated calls of the turn (falling back to RunRecord usage for legacy turns with no call rows).
    const turnUsage = callRows.length > 0 ? mergeCallsUsage(callRows).usage : (partition ? { ...NO_USAGE } : latest?.usage ?? { ...NO_USAGE });

    // Read speech and reply parts.
    const said: LedgerSpeech[] = this.d.db
      .query<SpeechDbRow, string[]>('SELECT "from", "to", is_window, text, wait, wake, at, run FROM turn_ledger_speech' + selected + " ORDER BY seq")
      .all(user, underJson, ...filter.args)
      .map((s) => ({ from: s.from, to: s.to, window: s.is_window === 1, text: s.text, wait: s.wait === 1, wake: s.wake === 1, at: s.at, run: s.run }));

    const metaPlayedFor = new Map<string, string>();
    for (const m of metaRows) {
      if (m.kind === "played_for_user" && m.value.trim() !== "") metaPlayedFor.set(m.key, m.value.trim());
    }
    const parts: LedgerReplyPart[] = this.d.db
      .query<PartDbRow, [string, string]>("SELECT part, ord, by_ref, beats, released_at, length, writer_words, played_for_user FROM turn_ledger_part WHERE user = ? AND turn IN (SELECT value FROM json_each(?)) ORDER BY ord, part")
      .all(user, underJson)
      .map((p) => ({
        part: p.part,
        order: p.ord,
        by: parseJson<AgentRef | null>(p.by_ref, null),
        beats: parseJson<string[]>(p.beats, []),
        releasedAt: p.released_at,
        length: p.length,
        writerWords: p.writer_words,
        playedForUser: p.played_for_user ?? metaPlayedFor.get(p.part) ?? null,
      }));

    // Read owed items and resolve closures against the chat's current path (task 4.56 (c)).
    const u = this.d.store.user(user);
    const onPath = new Set<string>(u.chat(chat) === null ? [] : u.path(chat).flatMap((e) => (e.turn === null ? [] : [e.turn])));
    const owedRows = this.d.db.query<OwedDbRow, [string, string]>("SELECT turn, chat, item, lane, person, created FROM turn_ledger_owed WHERE user = ? AND turn = ? ORDER BY rowid").all(user, turn);
    const closeRows = this.d.db.query<OwedCloseDbRow, [string, string]>("SELECT turn, item, closing_turn, closing_piece, closing_run, closing_agent, at FROM turn_ledger_owed_close WHERE user = ? AND turn = ? ORDER BY at DESC").all(user, turn);
    const closesByItem = new Map<string, OwedCloseDbRow[]>();
    for (const c of closeRows) {
      const list = closesByItem.get(c.item);
      if (list === undefined) closesByItem.set(c.item, [c]);
      else list.push(c);
    }

    // Active owed pieces working right now (for `status: "begun"`).
    const begunLanes = new Set<string>();
    const activeOwedRows = this.d.db.query<PieceRow, string[]>("SELECT * FROM turn_ledger_piece WHERE user = ? AND ended IS NULL AND (owed = 1 OR purpose = 'owed' OR definition = 'author' OR operation = 'lead') AND turn IN (SELECT turn FROM turn_ledger WHERE user = ? AND chat = ?)" + filter.where).all(user, user, chat, ...filter.args);
    for (const p of activeOwedRows) {
      const lane = laneOfPiece(p);
      if (lane === null) continue;
      if (lane === "author" && p.turn === turn) {
        begunLanes.add("author");
      } else if (p.owed === 1 || p.purpose === "owed") {
        const listed = parseJson<string[]>(p.listed_turns, []);
        if (listed.length === 0 ? p.turn === turn : listed.includes(turn)) begunLanes.add(lane);
      }
    }

    const begunDeliveries = new Set<string>(metaRows.filter((m) => m.kind === "owed_delivery_begun").map((m) => m.key));
    const owed: LedgerOwedItem[] = owedRows.map((o) => {
      const closures = closesByItem.get(o.item) ?? [];
      const valid = o.item.startsWith("landed:") && !onPath.has(turn) && u.turn(turn)?.status !== "open"
        ? undefined : closures.find((c) => this.#closingTurnStands(user, chat, turn, c.closing_turn, onPath));
      if (valid !== undefined) {
        return {
          item: o.item,
          lane: o.lane,
          person: o.person,
          status: "closed",
          closedBy: { piece: valid.closing_piece, run: valid.closing_run, agent: valid.closing_agent, turn: valid.closing_turn, at: valid.at },
        };
      }
      const begun = begunLanes.has(o.lane) || begunDeliveries.has(o.item) || begunDeliveries.has(o.lane);
      return { item: o.item, lane: o.lane, person: o.person, status: begun ? "begun" : "open", closedBy: null };
    });

    // Promises read dynamically from the record (never held in ledger), enriched with begun/waiting/failure status.
    const rawPromises =
      this.d.readPromises !== undefined
        ? await this.d.readPromises(user, chat, turn)
        : await promisesOfTurnOffThread(this.d.store, user, chat, turn);
    const begunPromiseRefs = this.begunDeliveriesOfChat(user, chat);
    const failedPromises = this.deliveryFailuresOfChat(user, chat);
    let waitingEngineRows: { args: string; job: string | null }[] = [];
    try {
      waitingEngineRows = this.d.db
        .query<{ args: string; job: string | null }, [string, string]>(
          "SELECT args, job FROM approval WHERE user = ? AND chat = ? AND lane = 'engine' AND state = 'waiting'",
        )
        .all(user, chat);
    } catch {
      // Minimal test databases without the `approval` table simply have no waiting approvals.
    }
    const promises: LedgerPromise[] = rawPromises.map((p) => {
      const id = p.ref.replace(/^(?:place|entity):/, "");
      const begun = !p.delivered && (begunPromiseRefs.has(p.ref) || begunPromiseRefs.has(id) || begunPromiseRefs.has(p.name));
      const err = !p.delivered ? (failedPromises.get(p.ref) ?? failedPromises.get(id) ?? failedPromises.get(p.name)) : undefined;
      const waitingConfirm =
        !p.delivered &&
        waitingEngineRows.some((row) => row.job !== null && (row.args.includes(p.name) || row.args.includes(id) || row.args.includes('"deliver"')));
      return {
        ...p,
        ...(begun ? { begun: true } : {}),
        ...(waitingConfirm ? { waitingConfirm: true } : {}),
        ...(err !== undefined ? { error: err } : {}),
      };
    });

    let enginePermission: "auto" | "confirm" | "never" | undefined;
    try {
      const settings = await turnSettings(this.d.files, { user, chat, session: header?.session ?? latest?.session ?? "none", turn }, this.d.log);
      enginePermission = settings.permissions.engine;
    } catch {
      // Leave omitted if config cannot be read.
    }

    // Named trials of the turn (open, kept, or dropped), with their recorded draws (`4.01-means.md` §4.1, task 4.65 (f)).
    const trials: LedgerTrial[] = u.trials.allOfTurns(under).map((t) => ({
      name: t.name,
      who: t.who,
      status: t.status,
      at: t.atLabel,
      for: t.purpose,
      table: t.isTable,
      draws: t.draws,
    }));

    const releasedAt = header?.released_at ?? latest?.released ?? null;
    const anyOpen = owed.some((o) => o.status !== "closed");
    const hasLiveRun = !partition && liveRunning.some((r) => r.scope.chat === chat && r.scope.turn !== undefined && under.includes(r.scope.turn));
    const active = hasLiveRun || pieces.some((p) => p.state === "working" || p.state === "waiting");
    // Task 4.56 (d): `open` until reply released, `replied` while anything is owed, `settled` when nothing is owed.
    const state: LedgerTurnState = releasedAt === null ? "open" : anyOpen ? "replied" : "settled";

    const message: LedgerMessage = header !== null
      ? parseJson<LedgerMessage>(header.message, fallbackMessage(latest, now))
      : fallbackMessage(latest, now);

    // Resolve human-readable display names for every session, agent, and person appearing on this ledger.
    const namer = await this.#namerOffThread(user, chat);
    const names: Record<string, LedgerNameEntry> = {};
    const recordName = (rawKey: string, info?: { key?: string | null; definition?: string | null; plays?: string | null }): LedgerNameEntry => {
      const clean = rawKey.trim().replace(/^@/, "");
      if (clean === "") return { displayName: "" };
      const existing = names[clean];
      if (existing !== undefined) return existing;
      const res = info !== undefined ? namer.resolve(info) : namer.resolveRef(clean);
      const entry: LedgerNameEntry = {
        displayName: res.displayName,
        ...(res.characterId !== undefined ? { characterId: res.characterId } : {}),
        ...(res.isUnderstudy === true ? { isUnderstudy: true } : {}),
      };
      names[clean] = entry;
      return entry;
    };

    for (const p of pieces) {
      const k = p.key ?? p.definition;
      recordName(k, { key: p.key, definition: p.definition, plays: p.plays });
      if (p.agent !== k) recordName(p.agent, { key: p.key, definition: p.definition, plays: p.plays });
      if (p.wokenBy !== null) recordName(p.wokenBy);
      for (const w of p.waitingOn) recordName(w);
      for (const w of p.waitedOnBy) recordName(w);
    }
    for (const part of parts) {
      if (part.by !== null) {
        recordName(part.by.key ?? part.by.definition, { key: part.by.key ?? null, definition: part.by.definition, plays: part.by.plays ?? null });
      }
    }
    for (const o of owed) {
      recordName(o.lane);
      if (o.person !== null) recordName(o.person);
      if (o.closedBy !== null) recordName(o.closedBy.agent);
    }
    for (const t of trials) {
      recordName(t.who);
    }

    // Collect direct speech to people (`Said to each person`, §5.2).
    const saidToPeople: LedgerSaidToPerson[] = [];
    for (const s of said) {
      const fromEntry = recordName(s.from);
      const toClean = s.to.trim().replace(/^@/, "");
      const toRes = namer.resolveRef(toClean);
      const toEntry = recordName(toClean);
      if (!s.window && (toRes.role === "person" || toClean.startsWith("character:") || toClean.startsWith("ensemble:"))) {
        saidToPeople.push({
          personKey: toClean,
          personName: toEntry.displayName,
          ...(toEntry.characterId !== undefined ? { characterId: toEntry.characterId } : {}),
          fromKey: s.from.trim().replace(/^@/, ""),
          fromName: fromEntry.displayName,
          text: s.text,
          at: s.at,
        });
      }
    }

    // Collect improvised writes recorded on this turn (`4.66` / `4.67`; reads metadata in `turn_ledger_meta` plus store change fallback, zero trace).
    const improvised: LedgerImprovised[] = [];
    const coveredChangeIds = new Set<number>();
    for (const m of metaRows) {
      if (m.kind !== "improvised") continue;
      const parsed = parseJson<Record<string, unknown> | null>(m.value, null);
      if (parsed === null || typeof parsed.id !== "number" || typeof parsed.what !== "string") continue;
      coveredChangeIds.add(parsed.id);
      if (Array.isArray(parsed.changeIds)) {
        for (const cid of parsed.changeIds) if (typeof cid === "number") coveredChangeIds.add(cid);
      }
      const byKey = typeof parsed.byKey === "string" ? parsed.byKey : (typeof parsed.who === "string" ? parsed.who : "");
      const whoEntry = byKey !== "" ? recordName(byKey) : null;
      const who = (typeof parsed.who === "string" && parsed.who.trim() !== "" ? parsed.who : whoEntry?.displayName) || byKey;
      const status =
        parsed.status === "accepted" || parsed.status === "mended" || parsed.status === "struck" || parsed.status === "open"
          ? (parsed.status as ImprovisedStatus)
          : "open";
      const kind =
        parsed.kind === "detail" ||
        parsed.kind === "things" ||
        parsed.kind === "past" ||
        parsed.kind === "lore" ||
        parsed.kind === "commitments" ||
        parsed.kind === "facts"
          ? (parsed.kind as ImproviseKind)
          : null;
      improvised.push({
        id: parsed.id,
        op: typeof parsed.op === "string" ? parsed.op : "",
        lane: typeof parsed.lane === "string" ? parsed.lane : "engine",
        what: parsed.what,
        who,
        near: typeof parsed.near === "string" && parsed.near.trim() !== "" ? parsed.near : null,
        box: typeof parsed.box === "string" && parsed.box.trim() !== "" ? parsed.box : null,
        kind,
        status,
      });
    }
    if (u.turn(turn) !== null) {
      for (const c of u.changes(turn)) {
        if (!c.applied || c.source === null || c.op === "cast.observe") continue;
        if (normalizeSourceKind(c.source) !== "improvised") continue;
        if (coveredChangeIds.has(c.id)) continue;
        const val = isRecord(c.value) ? c.value : null;
        const ent = val !== null && isRecord(val.entity) ? val.entity : null;
        const what =
          typeof ent?.name === "string" && ent.name.trim() !== ""
            ? ent.name.trim()
            : typeof val?.name === "string" && val.name.trim() !== ""
              ? val.name.trim()
              : typeof val?.text === "string" && val.text.trim() !== ""
                ? trimCompact(val.text, 160)
                : typeof val?.title === "string" && val.title.trim() !== ""
                  ? val.title.trim()
                  : `${c.op}`;
        const whoKey = c.by ?? c.lane;
        const whoEntry = recordName(whoKey);
        const near = typeof val?.near === "string" ? val.near : null;
        const box = typeof val?.box === "string" ? val.box : null;
        improvised.push({ id: c.id, op: c.op, lane: c.lane, what, who: whoEntry.displayName || whoKey, near, box, status: "open" });
      }
    }

    // Seams for 4.70 (`friction`), 4.72 (`landed_otherwise`, `overwritten_later`), and 4.73 (`objection`),
    // persisted in `turn_ledger_meta` when those tasks merge; empty when none exist.
    const objections: LedgerObjection[] = [];
    const landedOtherwise: LedgerLandedOtherwise[] = [];
    const accounts = new Map<string, { index: number; writer: string; order: number | undefined }>();
    let rank: Map<string, number> | undefined;
    let head: Folded | undefined;
    let jobItems: Map<string, Set<string>> | undefined;
    const overwrittenLater: LedgerOverwrittenLater[] = [];
    const faults: LedgerFault[] = [];
    for (const m of metaRows) {
      if (m.kind === "objection") {
        const parsed = parseJson<Record<string, unknown> | null>(m.value, null);
        const whoRaw = typeof parsed?.who === "string" ? parsed.who : m.key;
        const words = typeof parsed?.words === "string" ? parsed.words : m.value;
        const entry = recordName(whoRaw);
        const id = typeof parsed?.id === "string" ? parsed.id : m.key;
        const status = parsed?.status === "open" || parsed?.status === "kept" || parsed?.status === "revised" ? parsed.status : undefined;
        const mode = parsed?.mode === "kept" || parsed?.mode === "ask" || parsed?.mode === "revise" ? parsed.mode : undefined;
        objections.push({
          ...(id !== "" ? { id } : {}),
          who: entry.displayName || whoRaw,
          ...(entry.characterId !== undefined ? { characterId: entry.characterId } : {}),
          words,
          ...(status !== undefined ? { status } : {}),
          ...(mode !== undefined ? { mode } : {}),
        });
      } else if (m.kind === "landed_otherwise") {
        const parsed = parseJson<Record<string, unknown> | null>(m.value, null);
        const whoRaw = typeof parsed?.who === "string" ? parsed.who : m.key;
        const what = typeof parsed?.what === "string" ? parsed.what : m.value;
        const entry = recordName(whoRaw);
        const account = { who: entry.displayName || whoRaw, ...(entry.characterId !== undefined ? { characterId: entry.characterId } : {}), what };
        if (typeof parsed?.writer === "string" && typeof parsed.target === "string" && typeof parsed.source === "string") {
          if (!onPath.has(parsed.target) && u.turn(parsed.target)?.status !== "open") continue;
          if (!this.#closingTurnStands(user, chat, parsed.target, parsed.writer, onPath)) continue;
          const writer = parsed.writer;
          const id = m.extra ?? entry.characterId;
          if (!id) continue;
          const item = landedItem(parsed.target, parsed.source, id);
          const folded = onPath.has(writer)
            ? head ??= await this.d.store.afar(() => u.headState(chat))
            : await this.d.store.afar(() => u.stateAt(writer));
          const rows = sliceOf(folded.state.areas).items[id]?.[item]?.rows;
          const delivery = rows?.findLast((r) => r.turn === writer && r.value.landed === true);
          if (!delivery) {
            // A job commits its receipt before placement. Only a real job write
            // not rejected by this fold can stand without a delivery row.
            jobItems ??= new Map();
            let items = jobItems.get(writer);
            if (!items) {
              items = new Set();
              for (const c of u.changes(writer)) {
                if (c.job === null || !c.applied || c.op !== "cast.write" || !isRecord(c.value)) continue;
                if (typeof c.value.item !== "string" || !isRecord(c.value.value) || c.value.value.landed !== true) continue;
                if (!folded.notApplied.some((miss) => miss.change === c.id)) items.add(c.value.item);
              }
              jobItems.set(writer, items);
            }
            if (!items.has(item)) continue;
          } else if (rows && rows.at(-1) !== delivery) {
            // A player's correction or strike stands over the delivery.
            const { fields, dropped } = fieldsOf(rows);
            if (dropped || typeof fields.content !== "string") continue;
            account.what = fields.content;
          }
          const key = JSON.stringify([parsed.target, whoRaw, parsed.source]);
          const prior = accounts.get(key);
          const order = delivery?.s;
          if (prior) {
            if (order === undefined || prior.order === undefined) {
              rank ??= new Map([...onPath].map((id, i) => [id, i]));
              if ((rank.get(prior.writer) ?? rank.size) >= (rank.get(writer) ?? rank.size)) continue;
            } else if (prior.order >= order) continue;
          }
          const index = prior?.index ?? landedOtherwise.length;
          accounts.set(key, { index, writer, order });
          landedOtherwise[index] = account;
        } else landedOtherwise.push(account);
      } else if (m.kind === "overwritten_later") {
        const parsed = parseJson<Record<string, unknown> | null>(m.value, null);
        const whoRaw = typeof parsed?.who === "string" ? parsed.who : m.key;
        const laterTurn = typeof parsed?.turn === "string" ? parsed.turn : (m.extra ?? "");
        const what = typeof parsed?.what === "string" ? parsed.what : m.value;
        const entry = recordName(whoRaw);
        overwrittenLater.push({ who: entry.displayName || whoRaw, turn: laterTurn, what });
      } else if (m.kind === "friction") {
        const parsed = parseJson<Record<string, unknown> | null>(m.value, null);
        const surface = typeof parsed?.surface === "string" ? parsed.surface : m.key;
        const needed = typeof parsed?.needed === "string" ? parsed.needed : m.value;
        const instead =
          typeof parsed?.instead === "string"
            ? parsed.instead
            : typeof parsed?.doneInPlace === "string"
              ? parsed.doneInPlace
              : typeof parsed?.inPlace === "string"
                ? parsed.inPlace
                : "";
        const byRaw = typeof parsed?.by === "string" ? parsed.by : (m.extra ?? "");
        const byEntry = byRaw === "" ? null : recordName(byRaw);
        const atVal = typeof parsed?.at === "number" ? parsed.at : undefined;
        faults.push({
          id: m.key,
          surface,
          needed,
          instead,
          doneInPlace: instead,
          by: byEntry?.displayName || byRaw,
          ...(atVal !== undefined ? { at: atVal } : {}),
        });
      }
    }

    const wholeFiles = turnWholeFiles(this.d.db, user, turn);
    const engineOff = settings?.permissions.engine === "never";

    return {
      turn,
      chat,
      state,
      active,
      releasedAt,
      wholeFiles,
      engineOff,
      message,
      outline,
      pieces,
      usage: turnUsage,
      said,
      saidToPeople,
      parts,
      hours,
      spots,
      owed,
      objections,
      promises,
      trials,
      improvised,
      landedOtherwise,
      overwrittenLater,
      faults,
      names,
      ...(enginePermission !== undefined ? { enginePermission } : {}),
    };
  }

  /** Looks up one piece of `turn` by its `id` (for reading that piece's trace alone). */
  pieceOf(user: string, turn: string, pieceId: string, partition?: string): { id: string; run: string; agent: string } | null {
    const runs = this.d.runs.ofTurn(user, turn);
    const under = playedUnder(turn, runs);
    const ids = JSON.stringify(under);
    const filter = traceSelection(this.d.db, user, ids, partition);
    const rows = this.d.db
      .query<{ id: string; run: string; agent: string }, string[]>("SELECT id, run, agent FROM turn_ledger_piece WHERE user = ? AND turn IN (SELECT value FROM json_each(?)) AND id = ?" + filter.where + " LIMIT 2")
      .all(user, ids, pieceId, ...filter.args);
    return rows.length === 1 ? rows[0]! : null;
  }

  /**
   * Head lanes holding an unclosed owed item of `turn`'s reply for which no owed piece was begun
   * since its release (`turn.owed.untold` / `turn.owed.untold.names`, 4.58 (c)).
   */
  untoldOwedLanes(user: string, chat: string, turn: string, partition?: string): string[] {
    const filter = traceKey(this.d.db, partition);
    const header = this.d.db.query<{ released_at: number | null }, [string, string]>("SELECT released_at FROM turn_ledger WHERE user = ? AND turn = ?").get(user, turn);
    if (header === null || header.released_at === null) return [];
    const releasedAt = header.released_at;
    const u = this.d.store.user(user);
    const onPath = new Set<string>(u.chat(chat) === null ? [] : u.path(chat).flatMap((e) => (e.turn === null ? [] : [e.turn])));
    const owedRows = this.d.db.query<OwedDbRow, [string, string]>("SELECT turn, chat, item, lane, person, created FROM turn_ledger_owed WHERE user = ? AND turn = ? ORDER BY rowid").all(user, turn);
    if (owedRows.length === 0) return [];
    const closeRows = this.d.db.query<OwedCloseDbRow, [string, string]>("SELECT turn, item, closing_turn, closing_piece, closing_run, closing_agent, at FROM turn_ledger_owed_close WHERE user = ? AND turn = ? ORDER BY at DESC").all(user, turn);
    const closesByItem = new Map<string, OwedCloseDbRow[]>();
    for (const c of closeRows) {
      const list = closesByItem.get(c.item);
      if (list === undefined) closesByItem.set(c.item, [c]);
      else list.push(c);
    }
    const openHeadLanes = new Set<string>();
    for (const o of owedRows) {
      if (o.lane !== "keeper" && o.lane !== "clerk" && o.lane !== "director") continue;
      const closures = closesByItem.get(o.item) ?? [];
      if (closures.some((c) => this.#closingTurnStands(user, chat, turn, c.closing_turn, onPath))) continue;
      openHeadLanes.add(o.lane);
    }
    if (openHeadLanes.size === 0) return [];

    // Lanes that already had an owed piece begun since this turn's release (in-memory, meta, or piece table).
    const toldLanes = new Set<string>(this.#owedBegun.get(`${user}\0${turn}`) ?? []);
    const metaRows = this.d.db.query<{ key: string; value: string }, [string, string]>("SELECT key, value FROM turn_ledger_meta WHERE user = ? AND turn = ? AND kind = 'owed_begun'").all(user, turn);
    for (const m of metaRows) {
      const at = Number(m.value);
      if (!Number.isNaN(at) && at >= releasedAt) toldLanes.add(m.key);
    }
    const pieceRows = this.d.db
      .query<Pick<PieceRow, "definition" | "key" | "operation" | "started">, (string | number)[]>(
        "SELECT definition, key, operation, started FROM turn_ledger_piece WHERE user = ? AND turn = ? AND (owed = 1 OR purpose = 'owed') AND started >= ?" + filter.where,
      )
      .all(user, turn, releasedAt, ...filter.args);
    for (const p of pieceRows) {
      const lane = laneOfPiece(p);
      if (lane !== null) toldLanes.add(lane);
    }

    return HEAD_LANES.filter((lane) => openHeadLanes.has(lane) && !toldLanes.has(lane));
  }

  /**
   * Collects the ordered list of released turns on `chat`'s current path (plus `includeTurn` if
   * released and not dropped/left, even before `tieTurn` has placed it on `store.path(chat)`).
   */
  #activeTurnsOnPath(user: string, chat: string, includeTurn?: string, excludeTurn?: string): { turns: string[]; onPath: Set<string> } {
    const u = this.d.store.user(user);
    const pathTurns = u.chat(chat) === null ? [] : u.path(chat).flatMap((e) => (e.turn === null ? [] : [e.turn]));
    const onPath = new Set(pathTurns);
    const ordered = [...pathTurns];
    // Include any released, non-dropped, non-left turn of this chat (e.g., a turn whose reply just released before tieTurn completed).
    if (includeTurn !== undefined && !onPath.has(includeTurn) && !this.#leftTurns.has(`${user}\0${includeTurn}`)) {
      const row = u.turn(includeTurn);
      const header = this.d.db.query<{ released_at: number | null }, [string, string]>("SELECT released_at FROM turn_ledger WHERE user = ? AND turn = ?").get(user, includeTurn);
      if ((row === null || row.status !== "dropped") && header !== null && header.released_at !== null) {
        ordered.push(includeTurn);
        onPath.add(includeTurn);
      }
    }
    // Also check any other just-released open turn of this chat if no includeTurn was specified (e.g. next-message gate).
    if (includeTurn === undefined) {
      const releasedOpen = this.d.db
        .query<{ turn: string }, [string, string]>("SELECT turn FROM turn_ledger WHERE user = ? AND chat = ? AND released_at IS NOT NULL ORDER BY created, rowid")
        .all(user, chat);
      for (const r of releasedOpen) {
        if (onPath.has(r.turn) || this.#leftTurns.has(`${user}\0${r.turn}`)) continue;
        const row = u.turn(r.turn);
        if (row !== null && row.status === "open") {
          ordered.push(r.turn);
          onPath.add(r.turn);
        }
      }
    }
    const filtered = excludeTurn === undefined ? ordered : ordered.filter((t) => t !== excludeTurn);
    return { turns: filtered, onPath };
  }

  /**
   * Every released turn on `chat`'s current path (oldest first, up to `upToTurn` when named) that
   * still has unclosed owed items for `lane` (`story`/`keeper`, `engine`/`clerk`, `roleplay`/`director`).
   */
  owedTurnsForLane(user: string, chat: string, rawLane: string, upToTurn?: string): { turn: string; items: { item: string; person: string | null }[] }[] {
    const lane = normalizeOwedLane(rawLane);
    if (lane === null) return [];
    const { turns: allTurns, onPath } = this.#activeTurnsOnPath(user, chat, upToTurn);
    if (allTurns.length === 0) return [];
    const cut = upToTurn === undefined ? -1 : allTurns.indexOf(upToTurn);
    const candidateTurns = cut >= 0 ? allTurns.slice(0, cut + 1) : allTurns;
    if (candidateTurns.length === 0) return [];

    const turnsJson = JSON.stringify(candidateTurns);
    const owedRows = this.d.db
      .query<OwedDbRow, [string, string, string]>(
        "SELECT turn, chat, item, lane, person, created FROM turn_ledger_owed WHERE user = ? AND turn IN (SELECT value FROM json_each(?)) AND lane = ? ORDER BY rowid",
      )
      .all(user, turnsJson, lane);
    if (owedRows.length === 0) return [];
    const closeRows = this.d.db
      .query<OwedCloseDbRow, [string, string]>(
        "SELECT turn, item, closing_turn, closing_piece, closing_run, closing_agent, at FROM turn_ledger_owed_close WHERE user = ? AND turn IN (SELECT value FROM json_each(?)) ORDER BY at DESC",
      )
      .all(user, turnsJson);
    const closesByKey = new Map<string, OwedCloseDbRow[]>();
    for (const c of closeRows) {
      const k = `${c.turn}\0${c.item}`;
      const list = closesByKey.get(k);
      if (list === undefined) closesByKey.set(k, [c]);
      else list.push(c);
    }

    const byTurn = new Map<string, { item: string; person: string | null }[]>();
    for (const o of owedRows) {
      const closures = closesByKey.get(`${o.turn}\0${o.item}`) ?? [];
      if (closures.some((c) => this.#closingTurnStands(user, chat, o.turn, c.closing_turn, onPath))) continue;
      const list = byTurn.get(o.turn);
      if (list === undefined) byTurn.set(o.turn, [{ item: o.item, person: o.person }]);
      else list.push({ item: o.item, person: o.person });
    }
    return candidateTurns.flatMap((t) => {
      const items = byTurn.get(t);
      return items === undefined || items.length === 0 ? [] : [{ turn: t, items }];
    });
  }

  /**
   * Summarizes what an unfinished earlier owed piece (stopped or failed, or explicitly marked begun)
   * already wrote for `(turn, lane)` so `turn:owed(<lane>)` can report `{{#begun}}`.
   */
  begunSummaryFor(user: string, turn: string, rawLane: string, partition?: string): string | null {
    const filter = traceKey(this.d.db, partition);
    const lane = normalizeOwedLane(rawLane);
    if (lane === null) return null;
    const parts: string[] = [];
    const metaRows = this.d.db
      .query<{ key: string; value: string }, [string, string]>("SELECT key, value FROM turn_ledger_meta WHERE user = ? AND turn = ? AND kind = 'owed_delivery_begun'")
      .all(user, turn);
    for (const m of metaRows) {
      if (m.key === lane || m.key.startsWith(`${lane}:`) || (lane === "clerk" && (m.key === "engine" || m.key.startsWith("promise:"))) || (lane === "keeper" && (m.key === "story" || m.key === "cast"))) {
        parts.push(m.value !== "begun" ? m.value : m.key);
      }
    }
    const pieceRows = this.d.db
      .query<Pick<PieceRow, "turn" | "definition" | "key" | "operation" | "job" | "state" | "listed_turns">, string[]>(
        `SELECT turn, definition, key, operation, job, state, listed_turns
         FROM turn_ledger_piece
         WHERE user = ? AND (owed = 1 OR purpose = 'owed') AND state IN ('stopped', 'failed')
           AND turn IN (SELECT turn FROM turn_ledger WHERE user = ? AND chat = (SELECT chat FROM turn_ledger WHERE user = ? AND turn = ?))${filter.where}`,
      )
      .all(user, user, user, turn, ...filter.args);
    // A catch-up job writes on the turn that started it, not necessarily the reply
    // being recorded. Never borrow a receipt from a replacement swipe's sibling.
    type BegunJob = { listedTurns: string[]; replies?: Map<string, string>; unallocated?: object[] };
    const jobsByTurn = new Map<string, Map<string, BegunJob>>();
    for (const p of pieceRows) {
      if (laneOfPiece(p) !== lane || p.job === null) continue;
      const listedTurns = parseJson<string[]>(p.listed_turns, []);
      if (listedTurns.length === 0 ? p.turn !== turn : !listedTurns.includes(turn)) continue;
      let jobs = jobsByTurn.get(p.turn);
      if (jobs === undefined) jobsByTurn.set(p.turn, jobs = new Map());
      jobs.set(p.job, { listedTurns });
    }
    if (jobsByTurn.size === 0) return parts.length > 0 ? parts.join("; ") : null;
    const u = this.d.store.user(user);
    const owner = u.turn(turn);
    if (owner === null || owner.status === "dropped" || this.#leftTurns.has(`${user}\0${turn}`)) return null;
    let path: Set<string> | undefined;
    for (const [writerTurn, jobs] of jobsByTurn) {
      if (writerTurn !== turn) {
        path ??= this.#activeTurnsOnPath(user, owner.chat, turn).onPath;
        if (!this.#closingTurnStands(user, owner.chat, turn, writerTurn, path)) continue;
      }
      for (const c of u.changes(writerTurn)) {
        if (c.op === "cast.observe") continue;
        if (!c.applied || c.job === null) continue;
        const job = jobs.get(c.job);
        if (job === undefined) continue;
        if ((lane === "keeper" && c.lane !== "story") || (lane === "clerk" && c.lane !== "engine")) continue;
        const message = isRecord(c.cite) && typeof c.cite.message === "string" ? c.cite.message : undefined;
        if (lane === "clerk") {
          // A job's list is not an allocation. Only a saved reply ID can put a change
          // under that reply; unmatched citations stay visible with the whole job.
          if (message !== undefined && job.replies === undefined) {
            job.replies = new Map();
            for (const id of job.listedTurns) {
              const saved = id === turn ? owner.message : u.turn(id)?.message;
              if (saved) job.replies.set(saved, id);
            }
          }
          const reply = message === undefined ? undefined : job.replies?.get(message);
          if (reply !== undefined && reply !== turn) continue;
          const entry = { change: c.id, op: c.op, message, ...postingEvidence(c) };
          if (reply === undefined) (job.unallocated ??= []).push(entry);
          else parts.push(JSON.stringify({ job: c.job, writerTurn, reply, ...entry }));
          continue;
        }
        // Only identifiers for story records, never the contents of a private note.
        const detail = lane === "keeper" && isRecord(c.value) ? { part: c.value.part, item: c.value.item } : undefined;
        parts.push(JSON.stringify({ turn: writerTurn, job: c.job, change: c.id, op: c.op, message, ...detail }));
      }
      for (const [job, { listedTurns, unallocated }] of jobs) {
        if (unallocated) parts.push(JSON.stringify({ job, writerTurn, listedTurns, unallocated }));
      }
    }
    return parts.length > 0 ? parts.join("; ") : null;
  }

  /**
   * Every still-owed item on earlier turns of `chat`'s current path (excluding `excludeTurn`), oldest first,
   * together with how many distinct turns on the path still owe work for that lane (`behind`).
   */
  owedOnPath(user: string, chat: string, excludeTurn?: string): { turn: string; lane: string; item: string; person: string | null; behind: number }[] {
    const { turns: earlier, onPath } = this.#activeTurnsOnPath(user, chat, undefined, excludeTurn);
    if (earlier.length === 0) return [];
    const turnsJson = JSON.stringify(earlier);
    const owedRows = this.d.db
      .query<OwedDbRow, [string, string]>("SELECT turn, chat, item, lane, person, created FROM turn_ledger_owed WHERE user = ? AND turn IN (SELECT value FROM json_each(?)) ORDER BY rowid")
      .all(user, turnsJson);
    if (owedRows.length === 0) return [];
    const closeRows = this.d.db
      .query<OwedCloseDbRow, [string, string]>("SELECT turn, item, closing_turn, closing_piece, closing_run, closing_agent, at FROM turn_ledger_owed_close WHERE user = ? AND turn IN (SELECT value FROM json_each(?)) ORDER BY at DESC")
      .all(user, turnsJson);
    const closesByKey = new Map<string, OwedCloseDbRow[]>();
    for (const c of closeRows) {
      const k = `${c.turn}\0${c.item}`;
      const list = closesByKey.get(k);
      if (list === undefined) closesByKey.set(k, [c]);
      else list.push(c);
    }
    const open: { turn: string; lane: string; item: string; person: string | null }[] = [];
    const turnsByLane = new Map<string, Set<string>>();
    const order = new Map(earlier.map((t, i) => [t, i] as const));
    for (const o of owedRows) {
      const closures = closesByKey.get(`${o.turn}\0${o.item}`) ?? [];
      const valid = closures.find((c) => this.#closingTurnStands(user, chat, o.turn, c.closing_turn, onPath));
      if (valid !== undefined) continue;
      open.push({ turn: o.turn, lane: o.lane, item: o.item, person: o.person });
      let set = turnsByLane.get(o.lane);
      if (set === undefined) {
        set = new Set();
        turnsByLane.set(o.lane, set);
      }
      set.add(o.turn);
    }
    open.sort((a, b) => (order.get(a.turn) ?? 0) - (order.get(b.turn) ?? 0));
    return open.map((o) => ({ ...o, behind: turnsByLane.get(o.lane)?.size ?? 0 }));
  }
}

function fallbackMessage(r: RunRecord | null, now: number): LedgerMessage {
  return {
    text: null,
    id: null,
    kind: r?.kind ?? "new",
    whole: false,
    speaker: null,
    target: r?.target ?? null,
    swipe: r?.swipe ?? null,
    workflow: null,
    feedback: null,
    received: r?.received ?? now,
  };
}
