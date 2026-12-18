// PLAN §3. Durable turn and owed rows shared by the company and the Turn page.
import type { Database } from "bun:sqlite";
import type { FilesPort, Log } from "rp-harness/contracts";
import type { AgentOperation, AgentRef, RunView, Scope, Usage, UsageCost, WaitView } from "../app/host-contracts";
import type { SharedWindowView } from "../shared/host-contracts";

import { type ObjectionMode, type UnderstudyMode } from "../cast/kit";
import { charactersOf, chatLine } from "../cast/record";

import { fieldsOf, sliceOf } from "../cast/fold";
import { landedItem } from "../cast/perceive";
import { isGone } from "../engine/scope";
import { own } from "../engine/pack-kit";
import { PLACE_OPS, placeSliceOf } from "../places/fold";

import { StoryRecord, untoldCommitments, type UntoldCommitment } from "../story/record";
import { storyAt } from "../story/path";
import { FINANCE_EVENTS } from "../shared/finance";
import { isRecord } from "../shared/json";
import type { ImprovisedStatus, ImproviseKind } from "../shared/improvise";
import { normalizeSourceKind } from "../shared/moves";

import { understudyFirstKvKey } from "../shared/state-view";
import { type ChangeRow, type Folded, JoinedTurnError, type Store, StoreInputError } from "../store";
import type { Writes } from "./kv";
import { digest } from "./evidence/scope";
import { traceKey, traceSelection } from "./usage";
import { playedUnder, type RunRecord, type Runs } from "./runs";
import { ChatSessionNamer } from "./session-names";
import { turnSettings } from "./settings";
import { turnWholeFiles } from "./whole-files";
import type { LedgerTurnState, LedgerPieceState, LedgerMessage, LedgerBeat, LedgerOutline, LedgerPiece, LedgerSpeech, LedgerReplyPart, LedgerHour, LedgerSpot, LedgerOwedClosure, LedgerOwedItem, LedgerPromise, LedgerTrialDraw, LedgerTrial, LedgerImprovised, LedgerSaidToPerson, LedgerObjection, LedgerLandedOtherwise, LedgerOverwrittenLater, LedgerFault, LedgerNameEntry, TurnLedgerReply } from "../shared/api";
export type { LedgerTurnState, LedgerPieceState, LedgerMessage, LedgerBeat, LedgerOutline, LedgerPiece, LedgerSpeech, LedgerReplyPart, LedgerHour, LedgerSpot, LedgerOwedClosure, LedgerOwedItem, LedgerPromise, LedgerTrialDraw, LedgerTrial, LedgerImprovised, LedgerSaidToPerson, LedgerObjection, LedgerLandedOtherwise, LedgerOverwrittenLater, LedgerFault, LedgerNameEntry } from "../shared/api";
export type TurnLedger = Omit<TurnLedgerReply, "turn"> & { turn: string };
export type BeatMode = "told" | "asked" | "campfire" | "tabletop" | "ruled";
const BEAT_MODES: ReadonlySet<string> = new Set<BeatMode>(["told", "asked", "campfire", "tabletop", "ruled"]);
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
export interface FirstUnderstudyState {
  turn: string;
  value: UnderstudyMode;
  at: number;
  seen: boolean;
}
export function pieceIdOf(run: string, agent: string, partition?: string): string {
  if (partition) return digest([partition, run, agent]);
  return `${run}::${agent}`;
}
const PEOPLE_KEY_RE = /@(?:character|ensemble):[A-Za-z0-9_-]+(?:[:.][A-Za-z0-9_-]+)*/g;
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
export function parseBeatFirstLine(text: string): { firstLine: string; mode: BeatMode | null; weighty: boolean } {
  const firstLine = text.split(/\r?\n/).map((line) => line.trim()).find((line) => line !== "") ?? "";
  if (firstLine === "") return { firstLine: "", mode: null, weighty: false };
  const tokens = firstLine.toLowerCase().split(/[\s,;:|/()[\]]+/).filter((t) => t !== "");
  const mode = (tokens.find((t) => BEAT_MODES.has(t)) as BeatMode | undefined) ?? null;
  const weighty = tokens.includes("weighty");
  return { firstLine, mode, weighty };
}
export function parseOutline(windowName: string, view: SharedWindowView | undefined): LedgerOutline {
  if (view == null) return { window: windowName, present: false, locked: false, beats: [] };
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
export function parseHoursWindow(windowName: string, view: SharedWindowView | undefined, beatNames?: ReadonlySet<string>): LedgerHour[] {
  if (view == null) return [];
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
export function normalizePersonKey(raw: string, definition?: string): string | null {
  const clean = raw.trim().replace(/^@/, "");
  if (clean === "") return null;
  if (clean.startsWith("character:") || clean.startsWith("ensemble:")) return clean;
  if (definition === "ensemble") return `ensemble:${clean}`;
  if (definition === "character") return `character:${clean}`;
  return null;
}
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
export function promisesOfTurn(store: Store, user: string, chat: string, turn: string): LedgerPromise[] {
  const staged = stagedPromisesOfTurn(store, user, turn);
  if (staged === null) return [];
  const { byRef, createdByRef } = staged;
  try {
    foldPromisesInto(store, user, chat, turn, byRef, createdByRef);
  } catch {
  }
  return [...byRef.values()];
}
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
    return [...byRef.values()];
  }
}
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
function laneOfPiece(piece: Pick<PieceRow, "definition" | "key" | "operation">): "keeper" | "clerk" | "director" | "author" | null {
  const name = piece.key ?? piece.definition;
  if (name === "keeper" || piece.definition === "keeper") return "keeper";
  if (name === "clerk" || piece.definition === "clerk") return "clerk";
  if (name === "director" || piece.definition === "director") return "director";
  if (name === "author" || piece.definition === "author" || piece.operation === "lead") return "author";
  return null;
}
export function normalizeOwedLane(raw: string): "keeper" | "clerk" | "director" | null {
  const clean = raw.trim().toLowerCase().replace(/^@/, "");
  if (clean === "story" || clean === "keeper" || clean === "cast") return "keeper";
  if (clean === "engine" || clean === "clerk") return "clerk";
  if (clean === "roleplay" || clean === "offstage" || clean === "director") return "director";
  return null;
}
export function postingEvidence(change: ChangeRow) {
  const v = change.value;
  if (change.op === "post" && isRecord(v) && Array.isArray(v.lines)) return { group: v.group, lines: v.lines, memo: v.memo };
  if (change.op !== FINANCE_EVENTS.txn || !isRecord(v) || !isRecord(v.data)) return undefined;
  const { payer, counterparty, kind, status, settles, unpaid, move, memo } = v.data;
  return { group: v.group, payer, counterparty, kind, status, settles, unpaid, move, memo };
}
export interface TurnLedgerDeps {
  db: Database;
  writes: Writes;
  store: Store;
  runs: Runs;
  files: FilesPort;
  windows: () => {
    read(scope: import("rp-harness/contracts").Scope, name: string): Promise<SharedWindowView | undefined>;
    list(scope: import("rp-harness/contracts").Scope): Promise<{ id: string }[]>;
  };
  live: () => Pick<import("./lane").PlacingHarness["live"], "waiting" | "running">;
  now: () => number;
  log: Log;
  readPromises?: (user: string, chat: string, turn: string) => LedgerPromise[] | Promise<LedgerPromise[]>;
  changed?: (chat: string) => void;
  onObjectionRevise?: (input: { user: string; chat: string; turn: string; objection: StoredObjection }) => Promise<void> | void;
}
export class TurnLedgerStore {
  readonly #pending = new Set<Promise<unknown>>();
  readonly #partBeats = new Map<string, string[]>();
  readonly #partOrder = new Map<string, string[]>();
  readonly #tellingWriters = new Set<string>();
  readonly #leftTurns = new Set<string>();
  readonly #pendingOwedTurns = new Map<string, string[]>();
  readonly #owedBegun = new Map<string, Set<string>>();
  readonly #releaseWatermark = new Map<string, { ord: number; at: number }>();
  readonly #carriedFrom = new Map<string, string>();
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
    const p = (this.d.writes.run(work, label))
      .catch((error: unknown) => this.d.log.warn(`Turn ledger write failed (${label}).`, { error: error instanceof Error ? error.message : String(error) }));
    this.#track(p);
    return p;
  }
  async settled(): Promise<void> {
    while (this.#pending.size > 0) await Promise.allSettled([...this.#pending]);
  }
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
  updateMessage(db: Database, user: string, turn: string, patch: Partial<LedgerMessage>): void {
    const row = db.query<{ message: string }, [string, string]>("SELECT message FROM turn_ledger WHERE user = ? AND turn = ?").get(user, turn);
    if (row === null) return;
    const current = parseJson<LedgerMessage>(row.message, { text: null, id: null, kind: "new", whole: false, speaker: null, target: null, swipe: null, workflow: null, feedback: null, received: this.d.now() });
    const next: LedgerMessage = { ...current, ...patch };
    db.run("UPDATE turn_ledger SET message = ? WHERE user = ? AND turn = ?", [JSON.stringify(next), user, turn]);
  }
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
  beatsGivenBefore(user: string, turn: string, part: string): Set<string> {
    const out = new Set<string>();
    const turnKey = `${user}\0${turn}`;
    const orderList = this.#partOrder.get(turnKey);
    const targetIdx = orderList === undefined ? -1 : orderList.indexOf(part);
    if (orderList !== undefined) {
      for (let i = 0; i < orderList.length; i++) {
        if (targetIdx >= 0 && i >= targetIdx) break;
        const other = orderList[i]!;
        if (other === part) continue;
        for (const b of this.#partBeats.get(`${turnKey}\0${other}`) ?? []) out.add(b);
      }
    }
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
  noteTellingWriter(user: string, turn: string, agent: Pick<AgentRef, "id" | "definition" | "key" | "plays">, partition?: string): void {
    this.#tellingWriters.add(`${user}\0${turn}\0${partition ?? ""}\0id:${agent.id}`);
    if (agent.key !== undefined && agent.key !== "") this.#tellingWriters.add(`${user}\0${turn}\0${partition ?? ""}\0key:${agent.key}`);
    if (agent.plays !== undefined && agent.plays !== "") this.#tellingWriters.add(`${user}\0${turn}\0${partition ?? ""}\0plays:${agent.plays}`);
    if (this.#tellingWriters.size > 1024) {
      const oldest = this.#tellingWriters.keys().next().value;
      if (oldest !== undefined) this.#tellingWriters.delete(oldest);
    }
  }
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
  turnLeft(user: string, _chat: string, turn: string): void {
    this.#leftTurns.add(`${user}\0${turn}`);
  }
  async setBeatHour(user: string, turn: string, beat: string, hour: string): Promise<void> {
    await this.#queue((db) => {
      db.run("INSERT OR REPLACE INTO turn_ledger_meta (user, turn, kind, key, value, extra) VALUES (?, ?, 'hour', ?, ?, NULL)", [user, turn, beat, hour]);
    }, "recording beat hour on ledger");
  }
  async setSpot(user: string, turn: string, kind: "beat" | "table", key: string, spot: string, beat: string | null = null): Promise<void> {
    await this.#queue((db) => {
      db.run("INSERT OR REPLACE INTO turn_ledger_meta (user, turn, kind, key, value, extra) VALUES (?, ?, ?, ?, ?, ?)", [user, turn, `spot:${kind}`, key, spot, beat]);
    }, "recording spot on ledger");
  }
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
  async setTableBeat(user: string, turn: string, table: string, beat: string): Promise<void> {
    await this.#queue((db) => {
      const existing = db
        .query<{ value: string }, [string, string, string]>("SELECT value FROM turn_ledger_meta WHERE user = ? AND turn = ? AND kind = 'spot:table' AND key = ?")
        .get(user, turn, table);
      db.run("INSERT OR REPLACE INTO turn_ledger_meta (user, turn, kind, key, value, extra) VALUES (?, ?, 'spot:table', ?, ?, ?)", [user, turn, table, existing?.value ?? "", beat]);
    }, "recording table beat on ledger");
  }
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
  isFirstUnderstudyTurn(user: string, chat: string, turn: string | undefined): boolean {
    if (turn === undefined) return false;
    const hasKv = this.d.db.query<{ n: number }, []>("SELECT count(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'kv'").get()?.n === 1;
    if (!hasKv) return false;
    const existing = this.d.db.query<{ value: string }, [string, string]>("SELECT value FROM kv WHERE user = ? AND key = ?").get(user, understudyFirstKvKey(chat));
    if (existing === null) return true;
    const parsed = parseJson<FirstUnderstudyState | null>(existing.value, null);
    return parsed !== null && parsed.turn === turn;
  }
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
  async setUserCharacterPlay(user: string, turn: string, part: string, what: string): Promise<void> {
    await this.#queue((db) => {
      db.run("UPDATE turn_ledger_part SET played_for_user = ? WHERE user = ? AND turn = ? AND part = ?", [what, user, turn, part]);
      db.run("INSERT OR REPLACE INTO turn_ledger_meta (user, turn, kind, key, value, extra) VALUES (?, ?, 'played_for_user', ?, ?, NULL)", [user, turn, part, what]);
    }, "recording user-character play on ledger");
  }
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
  async markDeliveryBegun(user: string, turn: string, ref: string, detail = "begun"): Promise<void> {
    await this.#queue((db) => {
      db.run("INSERT OR REPLACE INTO turn_ledger_meta (user, turn, kind, key, value, extra) VALUES (?, ?, 'promise_delivery_begun', ?, ?, NULL)", [user, turn, ref, detail]);
    }, "marking promise delivery as begun on ledger");
  }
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
  async recordDeliveryFailure(user: string, turn: string, ref: string, why: string): Promise<void> {
    await this.#queue((db) => {
      db.run("INSERT OR REPLACE INTO turn_ledger_meta (user, turn, kind, key, value, extra) VALUES (?, ?, 'promise_delivery_failed', ?, ?, NULL)", [user, turn, ref, why]);
    }, "recording promise delivery failure on ledger");
  }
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
  recordLanded(db: Database, user: string, turn: string, entry: { who: string; characterId?: string; what: string; window?: string; line?: string; source: string; writer: string }): void {
    const { characterId, ...account } = entry;
    const key = JSON.stringify([entry.who, entry.source, entry.writer]);
    db.run("INSERT OR REPLACE INTO turn_ledger_meta (user, turn, kind, key, value, extra) VALUES (?, ?, 'landed_otherwise', ?, ?, ?)", [
      user, turn, key, JSON.stringify({ ...account, target: turn }), characterId ?? null,
    ]);
  }
  closeLanded(db: Database, user: string, chat: string, people: readonly string[], targetTurn: string, closer: LedgerOwedClosure): void {
    this.#closePeople(db, user, chat, "landed", people, targetTurn, closer);
  }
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
  async playWindowNames(user:string,chat:string,session:string,turn:string,_partition?:string): Promise<string[]> {
    const windows = await this.d.windows().list({user,chat,session,turn});
    return windows.filter(w => /^play\/[^/]+$/.test(w.id)).map(w => w.id);
  }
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
      this.d.store.user(user).trials.dropOpenForTurn(turn, at);
      db.run("INSERT OR IGNORE INTO turn_ledger_meta (user, turn, kind, key, value, extra) VALUES (?, ?, 'release_watermark', 'ord', ?, ?)", [user, turn, String(maxOrd), String(at)]);
    }, "recording release watermark on ledger");
  }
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
  async turnReleasedAt(user: string, turn: string): Promise<number | null> {
    await this.settled();
    const row = this.d.db.query<{ released_at: number | null }, [string, string]>("SELECT released_at FROM turn_ledger WHERE user = ? AND turn = ?").get(user, turn);
    return row?.released_at ?? null;
  }
  async turnMessageTarget(user: string, turn: string): Promise<string | null> {
    await this.settled();
    const row = this.d.db.query<{ message: string }, [string, string]>("SELECT message FROM turn_ledger WHERE user = ? AND turn = ?").get(user, turn);
    if (row === null) return null;
    const msg = parseJson<Partial<LedgerMessage>>(row.message, {});
    return typeof msg.target === "string" && msg.target.trim() !== "" ? msg.target.trim() : null;
  }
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
  #agentKey(run: string, agent: string): string {
    return `${run}\0${agent}`;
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
  async read(user: string, chat: string, turn: string, partition?: string): Promise<TurnLedger> {
    await this.settled();
    const runs = this.d.runs.ofTurn(user, turn);
    const latest = runs.at(-1) ?? null;
    const under = playedUnder(turn, runs);
    const underJson = JSON.stringify(under);
    const header = this.d.db.query<LedgerRow, [string, string]>("SELECT turn, chat, session, message, released_at, created FROM turn_ledger WHERE user = ? AND turn = ?").get(user, turn);
    const session = header?.session ?? latest?.session ?? "";
    const scope: Scope & { turn: string } = { user, chat, session, turn };
    const settings = await turnSettings(this.d.files, scope, this.d.log).catch(() => null);
    const outlineName = settings?.outlineWindow ?? "outline";
    const hoursName = settings?.hoursWindow ?? "sandbox";
    const windows = this.d.windows();
    const [outlineView, hoursView] = await Promise.all([
      session !== "" ? windows.read(scope, outlineName).catch(() => undefined) : Promise.resolve(undefined),
      session !== "" ? windows.read(scope, hoursName).catch(() => undefined) : Promise.resolve(undefined),
    ]);
    const outline = parseOutline(outlineName, outlineView);
    const beatNameSet = new Set(outline.beats.map((b) => b.part));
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
    const turnUsage = callRows.length > 0 ? mergeCallsUsage(callRows).usage : (partition ? { ...NO_USAGE } : latest?.usage ?? { ...NO_USAGE });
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
    }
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
    const state: LedgerTurnState = releasedAt === null ? "open" : anyOpen ? "replied" : "settled";
    const message: LedgerMessage = header !== null
      ? parseJson<LedgerMessage>(header.message, fallbackMessage(latest, now))
      : fallbackMessage(latest, now);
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
  #activeTurnsOnPath(user: string, chat: string, includeTurn?: string, excludeTurn?: string): { turns: string[]; onPath: Set<string> } {
    const u = this.d.store.user(user);
    const pathTurns = u.chat(chat) === null ? [] : u.path(chat).flatMap((e) => (e.turn === null ? [] : [e.turn]));
    const onPath = new Set(pathTurns);
    const ordered = [...pathTurns];
    if (includeTurn !== undefined && !onPath.has(includeTurn) && !this.#leftTurns.has(`${user}\0${includeTurn}`)) {
      const row = u.turn(includeTurn);
      const header = this.d.db.query<{ released_at: number | null }, [string, string]>("SELECT released_at FROM turn_ledger WHERE user = ? AND turn = ?").get(user, includeTurn);
      if ((row === null || row.status !== "dropped") && header !== null && header.released_at !== null) {
        ordered.push(includeTurn);
        onPath.add(includeTurn);
      }
    }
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
        const detail = lane === "keeper" && isRecord(c.value) ? { part: c.value.part, item: c.value.item } : undefined;
        parts.push(JSON.stringify({ turn: writerTurn, job: c.job, change: c.id, op: c.op, message, ...detail }));
      }
      for (const [job, { listedTurns, unallocated }] of jobs) {
        if (unallocated) parts.push(JSON.stringify({ job, writerTurn, listedTurns, unallocated }));
      }
    }
    return parts.length > 0 ? parts.join("; ") : null;
  }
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

const HEAD_LANES = ["keeper","clerk","director"] as const;
function trimCompact(text: string, max: number) {
  const clean = text.trim();
  return clean.length <= max ? clean : clean.slice(0, max - 1).trimEnd() + "…";
}
