// PLAN §3. Durable turn and owed rows shared by the company and the Turn page.
import type { PgDb } from "../app";
import type { FilesPort, Log } from "rp-harness/contracts";
import type { AgentOperation, AgentRef, Scope, Usage, UsageCost } from "../app/host-contracts";
import type { SharedWindowView } from "../shared/host-contracts";
import { pgTextArray } from "../store/pg-sql";

import { type ObjectionMode, type UnderstudyMode } from "../cast/kit";
import { fieldsOf, sliceOf } from "../cast/fold";
import { landedItem } from "../cast/perceive";
import { isGone } from "../engine/scope";
import { own } from "../engine/pack-kit";
import { PLACE_OPS, placeSliceOf } from "../places/fold";

import { isRecord } from "../shared/json";
import { normalizeSourceKind } from "../shared/moves";

import { JoinedTurnError, type Store, StoreInputError } from "../store";
import type { Writes } from "./kv";
import { digest } from "./evidence/scope";
import { traceSelection } from "./usage";
import { playedUnder, type RunRecord, type Runs } from "./runs";
import { ChatSessionNamer } from "./session-names";
import { parseJson, type PieceRow } from "./rooms/owed";
import { TurnFacts, parseHoursWindow } from "./rooms/turn-facts";
export { parseHoursWindow, normalizePersonKey } from "./rooms/turn-facts";
export { normalizeOwedLane, postingEvidence } from "./rooms/owed";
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
async function stagedPromisesOfTurn(store: Store, user: string, turn: string): Promise<{ byRef: Map<string, LedgerPromise>; createdByRef: Map<string, number> } | null> {
  const u = store.user(user);
  if ((await u.turn(turn)) === null) return null;
  const changes = await u.changes(turn);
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
async function foldPromisesInto(
  store: Store,
  user: string,
  chat: string,
  turn: string,
  byRef: Map<string, LedgerPromise>,
  createdByRef: ReadonlyMap<string, number>,
): Promise<void> {
  const u = store.user(user);
  const atTurn = (await u.stateAt(turn)).state;
  const onChatPath = (await u.chat(chat)) !== null && (await u.path(chat)).some((e) => e.turn === turn);
  const atHead = onChatPath ? (await store.projections.state(user, chat)) ?? atTurn : atTurn;
  const headDoc = await store.env.worlds(atHead.world.revision);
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
export async function promisesOfTurn(store: Store, user: string, chat: string, turn: string): Promise<LedgerPromise[]> {
  const staged = await stagedPromisesOfTurn(store, user, turn);
  if (staged === null) return [];
  const { byRef, createdByRef } = staged;
  try {
    await foldPromisesInto(store, user, chat, turn, byRef, createdByRef);
  } catch {
  }
  return [...byRef.values()];
}
export async function promisesOfTurnOffThread(store: Store, user: string, chat: string, turn: string): Promise<LedgerPromise[]> {
  const staged = await stagedPromisesOfTurn(store, user, turn);
  if (staged === null) return [];
  const { byRef, createdByRef } = staged;
  try {
    if (!(await store.projections.isCurrent(user, chat))) await store.projections.backfillChat(user, chat);
    const copy = new Map<string, LedgerPromise>([...byRef.entries()].map(([k, v]) => [k, { ...v, owed: [...v.owed] }]));
    await foldPromisesInto(store, user, chat, turn, copy, createdByRef);
    return [...copy.values()];
  } catch (error) {
    if (!(error instanceof StoreInputError || error instanceof JoinedTurnError)) throw error;
    return [...byRef.values()];
  }
}

interface LedgerRow { session:string; message:string; released_at:number|null }
type CallDbRow = Omit<CallLedgerRow,"cacheRead"|"cacheWrite"|"imageOutput"|"cost"|"estimated"|"cutShort"> & {
  trace_scope?:string; cache_read:number; cache_write:number; image_output:number|null;
  cost:string|null; estimated:string|null; cut_short:number;
};
type SpeechDbRow = Omit<LedgerSpeech,"window"|"wait"|"wake"> & { is_window:number; wait:number; wake:number };
interface PartDbRow {
  part:string; ord:number; by_ref:string|null; beats:string; released_at:number|null;
  length:number; writer_words:string|null; played_for_user:string|null;
}
interface MetaDbRow { kind:string; key:string; value:string; extra:string|null }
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
export interface TurnLedgerDeps {
  db: PgDb;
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

export class TurnLedgerStore extends TurnFacts {
  async pieceOf(user: string, turn: string, pieceId: string, partition?: string): Promise<{ id: string; run: string; agent: string } | null> {
    const runs = await this.d.runs.ofTurn(user, turn);
    const under = playedUnder(turn, runs);
    const ids = JSON.stringify(under);
    const filter = await traceSelection(this.d.db, user, ids, partition);
    const scopeClause = filter.args.length > 0 ? " AND trace_scope = $4" : "";
    const rows = await this.d.db.all<{ id: string; run: string; agent: string }>(
      `SELECT id, run, agent FROM turn_ledger_piece WHERE "user" = $1 AND turn = ANY(${pgTextArray("$2")}) AND id = $3${scopeClause} LIMIT 2`,
      [user, ids, pieceId, ...filter.args],
    );
    return rows.length === 1 ? rows[0]! : null;
  }
  async read(user: string, chat: string, turn: string, partition?: string): Promise<TurnLedger> {
    await this.settled();
    const runs = await this.d.runs.ofTurn(user, turn);
    const latest = runs.at(-1) ?? null;
    const under = playedUnder(turn, runs);
    const underJson = JSON.stringify(under);
    const header = await this.d.db.get<LedgerRow>('SELECT turn, chat, session, message, released_at, created FROM turn_ledger WHERE "user" = $1 AND turn = $2', [user, turn]);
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
    const metaRows = await this.d.db.all<MetaDbRow>(
      `SELECT kind, key, value, extra FROM turn_ledger_meta WHERE "user" = $1 AND turn = ANY(${pgTextArray("$2")}) AND kind NOT LIKE 'scene:%'`,
      [user, underJson],
    );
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
    const filter = await traceSelection(this.d.db, user, underJson, partition);
    const selected = ` WHERE "user" = $1 AND turn = ANY(${pgTextArray("$2")})` + (filter.args.length > 0 ? " AND trace_scope = $3" : "");
    const pieceRows = await this.d.db.all<PieceRow>("SELECT * FROM turn_ledger_piece" + selected + " ORDER BY started, run, agent, trace_scope", [user, underJson, ...filter.args]);
    const callRows = (await this.d.db.all<CallDbRow>("SELECT * FROM turn_ledger_call" + selected + " ORDER BY at, call", [user, underJson, ...filter.args])).map(callRowOf);

    const keyOf = (scope: string | undefined, run: string, agent: string) => JSON.stringify([scope, run, agent]);
    const calls = Map.groupBy(callRows, (c) => keyOf(c.traceScope, c.run, c.agent));
    const now = this.d.now();
    const liveRunning = this.d.live().running(user);
    const pieces = pieceRows.map((p): LedgerPiece => {
      const live = !p.trace_scope && liveRunning.find((v) => v.run === p.run && v.scope.chat === chat);
      const waitingOn = live
        ? live.waits?.flatMap((w) => ("agent" in w && w.agent.id === p.agent ? [w.id] : [])) ?? []
        : p.ended === null
          ? parseJson<string[]>(p.waiting_on, [])
          : [];
      return {
        id: p.id, run: p.run, agent: p.agent, definition: p.definition, key: p.key, plays: p.plays,
        operation: p.operation as AgentOperation | null, purpose: p.purpose, job: p.job, owed: p.owed === 1, wokenBy: p.woken_by,
        window: p.window, state: waitingOn.length ? "waiting" : (p.state as LedgerPieceState), waitingOn, waitedOnBy: [],
        ...mergeCallsUsage(calls.get(keyOf(p.trace_scope, p.run, p.agent)) ?? []),
        started: p.started, ended: p.ended, ms: Math.max(0, (p.ended ?? now) - p.started), error: p.error,
      };
    });
    const turnUsage = callRows.length > 0 ? mergeCallsUsage(callRows).usage : (partition ? { ...NO_USAGE } : latest?.usage ?? { ...NO_USAGE });
    const said: LedgerSpeech[] = (await this.d.db.all<SpeechDbRow>(
      'SELECT "from", "to", is_window, text, wait, wake, at, run FROM turn_ledger_speech' + selected + " ORDER BY seq",
      [user, underJson, ...filter.args],
    )).map((s) => ({ from: s.from, to: s.to, window: s.is_window === 1, text: s.text, wait: s.wait === 1, wake: s.wake === 1, at: s.at, run: s.run }));
    const metaPlayedFor = new Map<string, string>();
    for (const m of metaRows) {
      if (m.kind === "played_for_user" && m.value.trim() !== "") metaPlayedFor.set(m.key, m.value.trim());
    }
    const parts: LedgerReplyPart[] = (await this.d.db.all<PartDbRow>(
      `SELECT part, ord, by_ref, beats, released_at, length, writer_words, played_for_user FROM turn_ledger_part WHERE "user" = $1 AND turn = ANY(${pgTextArray("$2")}) ORDER BY ord, part`,
      [user, underJson],
    )).map((p) => ({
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
    const started = new Set(metaRows.filter((m) => m.kind === "owed_delivery_begun").map((m) => m.key));
    for (const piece of pieces) if (piece.owed && piece.ended === null) started.add(piece.definition);
    const owed = await this.obligations(user, chat, turn, started);
    const promises = await (this.d.readPromises?.(user, chat, turn) ?? promisesOfTurnOffThread(this.d.store, user, chat, turn));
    if (promises.length) {
      const begun = await this.begunDeliveriesOfChat(user, chat);
      const failed = await this.deliveryFailuresOfChat(user, chat);
      for (const promise of promises) if (!promise.delivered) {
        const keys = [promise.ref, promise.name, promise.ref.replace(/^(?:place|entity):/, "")];
        if (keys.some((k) => begun.has(k))) promise.begun = true;
        promise.error = keys.map((k) => failed.get(k)).find(Boolean);
      }
    }
    const enginePermission = settings?.permissions.engine;
    const trials: LedgerTrial[] = (await u.trials.allOfTurns(under)).map((t) => ({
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
    const namer = await ChatSessionNamer.createOffThread(this.d.store, user, chat);
    const names: Record<string, LedgerNameEntry> = {};
    const name = (key: string) => {
      const { displayName, characterId, isUnderstudy } = namer.resolveRef(key);
      return names[key] ??= { displayName, characterId, ...(isUnderstudy && { isUnderstudy: true as const }) };
    };
    for (const piece of pieces) names[piece.agent] = name(piece.key ?? piece.definition);
    const saidToPeople = said.flatMap((line) => {
      const personKey = line.to.replace(/^@/, "");
      const fromKey = line.from.replace(/^@/, "");
      if (line.window || !/^(character|ensemble):/.test(personKey)) return [];
      const { displayName: personName, characterId } = name(personKey);
      return [{ personKey, personName, characterId, fromKey, fromName: name(fromKey).displayName, text: line.text, at: line.at }];
    });
    const objections: LedgerObjection[] = [];
    const faults: LedgerFault[] = [];
    const overwrittenLater: LedgerOverwrittenLater[] = [];
    const improvised: LedgerImprovised[] = [];
    const covered = new Set<number>();
    const accounts = new Map<string, LedgerLandedOtherwise>();
    const landed = metaRows.some((m) => m.kind === "landed_otherwise");
    const projections = this.d.store.projections;
    if (landed) await projections.ensureReady(user, chat);
    const head = landed ? (await u.projectedHead(chat)).state : false;
    const people = head && sliceOf(head.areas).items;
    for (const { kind, key, value, extra } of metaRows) {
      if (kind === "landed_otherwise") {
        const record = parseJson<{ who: string; what: string; writer?: string; target: string; source: string } | null>(value, null);
        if (!record) continue;
        const { who, writer, target, source } = record;
        const characterId = extra ?? name(who).characterId;
        let what = record.what;
        if (writer) {
          if (!characterId || !people) continue;
          const rows = people[characterId]?.[landedItem(target, source, characterId)]?.rows;
          if (!rows?.some((r) => r.turn === writer && r.value.landed === true)) continue;
          const { fields, dropped } = fieldsOf(rows);
          if (dropped || typeof fields.content !== "string") continue;
          what = fields.content;
        }
        accounts.set(writer ? JSON.stringify([target, source, who]) : key, { who: name(who).displayName, what, characterId });
      } else if (kind === "objection") {
        const o = parseJson<StoredObjection | null>(value, null);
        if (o) objections.push({ id: o.id, who: o.who, characterId: o.characterId, words: o.words, mode: o.mode, status: o.status });
      } else if (kind === "friction") {
        const fault = parseJson<LedgerFault | null>(value, null);
        if (fault) faults.push({ id: key, surface: fault.surface, needed: fault.needed, doneInPlace: fault.doneInPlace ?? fault.instead ?? "", instead: fault.instead, by: fault.by, at: fault.at });
      } else if (kind === "overwritten_later") {
        const later = parseJson<LedgerOverwrittenLater | null>(value, null);
        if (later) overwrittenLater.push({ who: later.who, what: later.what, turn: later.turn });
      } else if (kind === "improvised") {
        const item = parseJson<LedgerImprovised & { changeIds?: number[] } | null>(value, null);
        if (!item) continue;
        const { id, op, lane, what, who, near, box, kind, status } = item;
        covered.add(id);
        item.changeIds?.forEach((i) => covered.add(i));
        improvised.push({ id, op, lane, what, who, near: near ?? null, box: box ?? null, kind, status });
      }
    }
    if (await u.turn(turn)) for (const c of await u.changes(turn)) {
      if (!c.applied || !c.source || c.op === "cast.observe" || covered.has(c.id) || normalizeSourceKind(c.source) !== "improvised") continue;
      const v = isRecord(c.value) ? c.value : {};
      const what = [isRecord(v.entity) && v.entity.name, v.name, v.text, v.title].find((x) => typeof x === "string" && x.trim());
      improvised.push({ id: c.id, op: c.op, lane: c.lane, what: typeof what === "string" ? what : c.op, who: c.by ?? c.lane, status: "open", near: typeof v.near === "string" ? v.near : null, box: typeof v.box === "string" ? v.box : null });
    }
    return {
      turn, chat, state, active, releasedAt, wholeFiles: await turnWholeFiles(this.d.db, user, turn), engineOff: enginePermission === "never",
      message, outline, pieces, usage: turnUsage, said, saidToPeople, parts, hours, spots, owed, objections, promises, trials, improvised,
      landedOtherwise: [...accounts.values()], overwrittenLater, faults, names, enginePermission,
    };
  }
}
