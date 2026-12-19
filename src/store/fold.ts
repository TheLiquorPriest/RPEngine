// The new fold (plan §6.3): state at a point is a starting state plus the changes along a path,
// applied in order by the engine's own handlers. It reuses today's apply logic as it is: each
// event type's validator and reducer from the registry (`validateEvent`, `applyEvent`), the rule
// that a unit of grouped events lands whole or not at all, with today's helpers for units kept
// apart and units tied to others (`apartHost`, `tiesOf`), and today's marker code (`applyMarker`).
// What it does not carry is everything today's fold needs because it distrusts its own storage:
// path hashes over message texts, tombstones, pauses, Keep overlays and requests worked out again.
//
// A turn standing on the path it was made on, with nothing added before it since its changes were
// recorded, folds as it was recorded: each change that applied then applies again, unchecked, as
// today's fold re-applies a record that re-converges (validation is a function of the state). Any
// other turn is checked change by change, and a change that no longer applies is listed, never
// dropped silently. Nothing here throws on a change, and nothing refuses one.
//
// Each change belongs to a reality (plan §6.6; `routed`): the scene's is applied to the state itself, another's to that reality's
// slice, through the same handlers, on a draft over the state as it would be were the scene there (`inReality`). A change of a
// reality not open on the path is listed, never applied elsewhere. A chat that never opened a second reality folds as it always did.

import type { JsonValue } from "../shared/json";
import { isRecord } from "../shared/json";
import { changeValue } from "../shared/cast-projection";
import { normalizeSourceKind } from "../shared/moves";
import type { LedgerEvent } from "../shared/ledger";
import type { RevisionId } from "../shared/ids";
import type { WorldDoc } from "../shared/world";
import { adviseEvent, apartHost, applyEvent, applyMarker, tiesOf, validateEvent, validMarkerBody } from "../engine/events";
import type { ReadContext, Touch } from "../engine/registry";
import { own } from "../engine/pack-kit";
import type { Registry } from "../engine/registry-impl";
import type { WorldState } from "../engine/state";
import { definitionsLag } from "../engine/upgrade";
import { forgetWhereabouts } from "../engine/whereabouts";
import { initialState, minutesBetween } from "../engine/world-state";
import { kindsNotDefined, travel, type Travelled, type TravelRefused } from "../engine/realities";
import { AWAY_FIELD } from "../engine/scope";
import { readKnowledge } from "../packs/minds/core/state";
import { BLANK_REVISION, CLOCK_SET, setsClock, unsetsClock } from "./blank";
import { applyFact } from "./facts";
import { firstMeta, inCommon, inReality, sceneOf, selfIn, sliceOf } from "./realities";
import { FIRST_REALITY, PRECISIONS, STORE_OPS, type Lane, type NotApplied, type Precision, type RealityId, type RealityMeta, type RealityState, type Report, type Source, type Standing, type StoreState } from "./types";
import { claim, draft, knownWrites, thawWorld, tryUnit } from "./working";
import type { AreaOutcome, AreaPart, Areas, Away } from "./areas";

/** A handler that threw while a change applied: the change's turn, and its id once it is kept (null before). */
export interface FoldFailure {
  op: string;
  error: unknown;
  turn: string;
  change: number | null;
}

/** What a fold reads besides the changes: the engine's registry, world documents by revision, and the areas the store opened with. */
export interface FoldEnv {
  registry: Registry;
  worlds: (revision: RevisionId) => WorldDoc | undefined;
  /** The areas whose operations (`<area>.<op>`) fold beside the engine's; none: no area's. */
  areas?: Areas;
  /**
   * Told when an engine handler, or a pack's code the fold calls (its read context, what its event touches), throws: an error in the
   * engine, whose text is for people (the log, the live view), never for a model.
   */
  failed?: (failure: FoldFailure) => void;
  /** The reality a change opened from another (`STORE_OPS.realityOpen` with `from`), as its snapshot row of kind `reality` keeps it. */
  reality?: (change: number) => RealityState | undefined;
  /** The ids of what a reality opened as a copy of another held at its making (`Store.tookAt`); undefined where none is kept. */
  took?: (reality: RealityId) => ReadonlySet<string> | undefined;
}

/** How a change came to be, as its row records it: how exact, how sure, from where. Absent: none given. */
export interface Provenance {
  precision?: Precision | null;
  standing?: Standing | null;
  source?: Source | null;
}

/** A change as the fold reads it. */
export interface StoredChange extends Provenance {
  id: number;
  op: string;
  lane: Lane;
  value: JsonValue;
  by: string | null;
  /** What its source cites; absent: none. */
  cite?: JsonValue | null;
  /** Whether it applied when it was recorded, on its own path. */
  applied: boolean;
  /** The reality it belongs to; absent or null: the first (`FIRST_REALITY`). */
  reality?: RealityId | null;
}

/** A job's change, with the turn that started the job: recorded with that turn, it takes effect later (plan §10.9). */
export interface JobChange extends StoredChange {
  turn: string;
  /** The number on the path of the turn that started the job. */
  from: number;
  /** Only a marked write can depend on a reply missing where the job lands. */
  away?: Away;
}

/** His own change (plan §6.3 l.632): of no turn, kept with its chat and the moment it took effect (a job of his: when the job ended). */
export interface OwnerChange extends StoredChange {
  chat: string;
  at: number;
  /** One written again after an import forgot its chat (`restoreOwn`): the depth of its chat's turn it stands just before; null: placed by `at`. */
  placed: number | null;
}

/** One turn of a path to fold. */
export interface FoldStep {
  node: string;
  turn: string;
  /** Its number on the path (1 for the first turn). */
  n: number;
  /** Whether this node is the one the turn was made on. */
  own: boolean;
  /** Where it stands rebased (`own` false): what of the path it was made on this path does not have, which its areas' changes are told (`AreaChange.away`). */
  away?: Away;
  changes: readonly StoredChange[];
  /** Jobs' changes that take effect just before this turn: the first on the path to begin after their job ended. */
  jobs?: readonly JobChange[];
  /** His own changes that take effect just before this turn, after the jobs': the first on his chat's path to begin after each. */
  owner?: readonly OwnerChange[];
}

/**
 * Applies his own changes where they take effect (before the turn numbered `n`, or after a path's end), each checked as any change
 * placed anew is; what did not apply, listed. They belong to no turn: their marks name none.
 */
export function applyOwner(env: FoldEnv, state: StoreState, owner: readonly OwnerChange[], n: number): NotApplied[] {
  const items = owner.map((c): Item => ({ op: c.op, value: c.value, turn: "", n, by: c.by, cite: c.cite ?? null, change: c.id, precision: c.precision ?? null, standing: c.standing ?? null, source: c.source ?? null, reality: c.reality ?? null }));
  const out: NotApplied[] = [];
  applyChecked(env, state, items, new Set()).forEach((o, k) => {
    const c = owner[k];
    if (!o.applied && c) out.push(notAppliedOf(env, c, "", o.reports));
  });
  return out;
}

/** What applying one change came to. */
export interface Outcome {
  applied: boolean;
  reports: Report[];
}

/** One change to apply, with what the fold keeps beside the state. */
export interface Item extends Provenance {
  op: string;
  value: JsonValue;
  turn: string;
  n: number;
  by: string | null;
  cite?: JsonValue | null;
  /** The change's id once it is kept; null (or absent) before. */
  change?: number | null;
  /** Where its turn stands rebased, as its step says (`FoldStep.away`): an area's change is told it. */
  away?: Away;
  /** The reality it belongs to; absent or null: the first (`FIRST_REALITY`). */
  reality?: RealityId | null;
  /**
   * For a reality opened from another, the reality it copies, as found where the change is recorded (null: not open there); absent, it
   * is read from the change's own snapshot row (`FoldEnv.reality`).
   */
  slice?: RealityState | null;
}

/** The state a chat starts from: the world revision's own, as today's engine builds it, and each area's starting slice. */
export function initialStoreState(env: FoldEnv, revision: RevisionId): StoreState | null {
  const world = env.worlds(revision);
  if (!world) return null;
  const state: StoreState = { world: initialState(world, revision, env.registry), notes: {}, touched: {}, marks: {}, facts: {} };
  const areas = env.areas?.initial();
  if (areas && Object.keys(areas).length > 0) state.areas = areas;
  return state;
}

const isStoreOp = (op: string): boolean => op.startsWith("store.");

/** The event a change carries, or null for a store operation or a value that is not one. */
export function eventOf(op: string, value: JsonValue): LedgerEvent | null {
  if (isStoreOp(op) || !isRecord(value) || value.type !== op) return null;
  return value as unknown as LedgerEvent;
}

/** A handler, or a pack's code the fold calls, that threw: the error goes to whoever keeps the log; the report says it was a fault, never that a rule refused. */
function failed(env: FoldEnv, op: string, error: unknown, item: Pick<Item, "turn" | "change">): Report {
  env.failed?.({ op, error, turn: item.turn, change: item.change ?? null });
  return { code: "failed", values: { fault: true } };
}

/**
 * Every code a validator can refuse an event with, ruled (plan §6.7: the world's rules advise, and code leaves no change unapplied for
 * one). A structural code is one where what the change names is not there or it cannot be read, so there is nothing to apply it to: the
 * change is recorded unapplied, with the code as its report. Any other is a rule of the world, however it is worded (the funds guard's
 * declined and not_open, a stage that moved, a detail already materialized, an entity that already exists): the change is applied and the
 * code kept as its report.
 */
const STRUCTURAL_PREFIXES: readonly string[] = ["bad_", "missing_", "unknown_"];
const STRUCTURAL_CODES: Readonly<Record<string, true>> = { not_found: true, tied: true, failed: true, no_world: true, no_handler: true, not_materialized: true, unbalanced: true };

/** How the fold rules a code a validator refuses an event with. */
export function ruling(code: string): "structural" | "content" {
  return Object.hasOwn(STRUCTURAL_CODES, code) || STRUCTURAL_PREFIXES.some((p) => code.startsWith(p)) ? "structural" : "content";
}

/**
 * The tracks a marker set back (an Upgrade to a revision that no longer has the stage one was at), as
 * data: today's marker code journals the same in its own words, for public tracks only.
 */
function tracksReset(env: FoldEnv, was: RevisionId, world: WorldState, stages: Readonly<Record<string, string>>): Report[] {
  const before = env.worlds(was);
  const after = env.worlds(world.revision);
  const out: Report[] = [];
  for (const [id, t] of Object.entries(world.tracks)) {
    const from = stages[id];
    if (from === undefined || from === t.stage) continue;
    const def = after ? own(after.tracks, id) : undefined;
    const old = before ? own(before.tracks, id) : undefined;
    out.push({ code: "track_reset", values: { track: id, label: def?.label ?? id, from: (old ? own(old.stages, from)?.label : undefined) ?? from, to: (def ? own(def.stages, t.stage)?.label : undefined) ?? t.stage } });
  }
  return out;
}

const noWorld = (revision: string): Report => ({ code: "unknown_revision", values: { revision } });

const noHandler = (op: string): Report => ({ code: "no_handler", values: { op } });

/**
 * One read context per state, as today's `Working` keeps one while it applies event after event:
 * the context reads the state it was made over, which the fold changes in place, and reads the world
 * as the chat plays it again whenever that changes. A change of the revision in force makes a new one.
 */
const contexts = new WeakMap<WorldState, { env: FoldEnv; revision: string; ctx: ReadContext }>();

function contextOf(env: FoldEnv, world: WorldState): ReadContext | null {
  const kept = contexts.get(world);
  if (kept && kept.env === env && kept.revision === world.revision) return kept.ctx;
  const doc = env.worlds(world.revision);
  if (!doc) return null;
  const ctx = env.registry.context(doc, world);
  contexts.set(world, { env, revision: world.revision, ctx });
  return ctx;
}

/** The least exact of two precisions; one not given leaves the other. */
function lessExact(a: Precision | null, b: Precision | null): Precision | null {
  if (a === null) return b;
  if (b === null) return a;
  return PRECISIONS.indexOf(a) >= PRECISIONS.indexOf(b) ? a : b;
}

/** Normalizes a stored source kind (e.g. legacy `"invented"` -> `"improvised"`). */
function normSource(source: Source | string | null | undefined): Source | null {
  return typeof source === "string" ? (normalizeSourceKind(source) as Source) : null;
}

/**
 * The tree refs a change is about: the entities its event touches, an area operation's parts, a fact's or a note's level, the world
 * for a world value or a marker. None where a pack's code that says so throws (the fold reports that fault where it applies).
 */
export function aboutOf(env: Pick<FoldEnv, "registry" | "areas">, op: string, value: JsonValue): string[] {
  const v = isRecord(value) ? value : {};
  try {
    const area = env.areas?.of(op);
    if (area) return [...new Set((area.def.touches?.(value) ?? []).map((p) => p.ref))];
    if (op === STORE_OPS.fact) return typeof v.about === "string" ? [v.about] : [];
    if (op === STORE_OPS.note) return typeof v.at === "string" ? [v.at] : [];
    if (op === STORE_OPS.value || op === STORE_OPS.marker) return ["world"];
    if (op === STORE_OPS.travel) return travellersOf(v.who).map((id) => `entity:${id}`);
    const ev = eventOf(op, value);
    return ev ? [...new Set((env.registry.get(ev.type)?.touches?.(ev) ?? []).map((t) => `entity:${t.entity}`))] : [];
  } catch {
    return [];
  }
}

/** What did not apply of a stored change, named by its thing and its value. */
export function notAppliedOf(env: Pick<FoldEnv, "registry" | "areas">, c: Pick<StoredChange, "id" | "op" | "lane" | "value">, turn: string, reports: Report[]): NotApplied {
  return { change: c.id, turn, op: c.op, lane: c.lane, reports, about: aboutOf(env, c.op, c.value), value: changeValue(c.op, c.value) };
}

/**
 * Keeps which turn last touched what an applied event declares it writes (`touches`), and the world
 * when it moved the clock; and, for each part it writes (a field, a relation type, an aspect, the
 * world's time), the change that wrote it last. A move of the clock that states the date and time it
 * reaches (`settingClock`) is marked as the one that last set it, too. A balance sums every posting
 * into it, so its precision is the least exact of them. Each record it writes is a new one: the
 * state's records may be another state's too.
 */
function markTouched(state: StoreState, touches: readonly Touch[], item: WritingItem, clockMoved: boolean, grant?: string): void {
  if (item.op === "minds.learn" || item.op === "minds.forget") {
    const data = isRecord(item.value) ? item.value.data : null;
    if (isRecord(data) && typeof data.fact === "string" && Array.isArray(data.who)) {
      for (const who of data.who) {
        if (typeof who !== "string") continue;
        const ref = grantRef(who, data.fact);
        if (grant) state.marks[ref] = { [grant]: holdingMark(item) };
        else if (state.marks[ref]) {
          if (item.op === "minds.forget") delete state.marks[ref];
          else if (item.change != null) state.marks[ref] = { [`change:${item.change}`]: holdingMark(item) };
          else {
            // A fresh slot masks the grant immediately. A later event can replace it
            // or discard the entire draft before SQLite gives this learn its id.
            const slot = {};
            state.marks[ref] = slot;
            (item.pendingHoldings ??= []).push(slot);
          }
        }
      }
    }
  }
  if (item.op === "engine.put" && isRecord(item.cite) && typeof item.cite.undoes === "number" && Array.isArray(item.cite._rpeTableGrant)) {
    for (const prior of item.cite._rpeTableGrant) {
      if (!isRecord(prior) || typeof prior.who !== "string" || typeof prior.fact !== "string") continue;
      const ref = grantRef(prior.who, prior.fact);
      if (grantToken(prior.grant) || (typeof prior.grant === "string" && /^change:[1-9]\d*$/.test(prior.grant))) state.marks[ref] = { [prior.grant]: holdingMark(item) };
      else if (prior.grant === null) delete state.marks[ref];
    }
  }
  const mark = { turn: item.turn, n: item.n };
  const provenance = { standing: item.standing ?? null, source: normSource(item.source) };
  // A change that sets the clock is its mark even where it states the moment the clock already shows (A156); the Undo of one where
  // nothing had set it before takes the setting off (A155).
  if (clockMoved || setsClock(item.value) || unsetsClock(item.value)) {
    state.touched.world = mark;
    const time = { ...mark, precision: item.precision ?? null, ...provenance };
    const { [CLOCK_SET]: _set, ...kept } = state.marks.world ?? {};
    state.marks.world = { ...(unsetsClock(item.value) ? kept : state.marks.world), time, ...(setsClock(item.value) ? { [CLOCK_SET]: { ...time } } : {}) };
  }
  // A change from the old value (an add, a subtract, a posting) keeps the least exact of the old precision and its own: about 20 less
  // an exact 4 is about 16.
  const relative = isRecord(item.value) && item.value.type === "add";
  for (const t of touches) {
    const ref = `entity:${t.entity}`;
    state.touched[ref] = mark;
    const name = "field" in t ? t.field : "rel" in t ? t.rel : t.aspect;
    const marks = state.marks[ref];
    const precision = item.precision ?? null;
    state.marks[ref] = { ...marks, [name]: { ...mark, precision: name === "posted" || relative ? lessExact(marks?.[name]?.precision ?? null, precision) : precision, ...provenance } };
  }
  // A quest's stage, which no entity holds, is marked on its track.
  if (isRecord(item.value) && item.value.type === "stage" && typeof item.value.track === "string") {
    const ref = `track:${item.value.track}`;
    state.touched[ref] = mark;
    state.marks[ref] = { ...state.marks[ref], stage: { ...mark, precision: item.precision ?? null, ...provenance } };
  }
}

/** What applying one event came to, its marks not kept yet: why it did not apply, or what it touches and whether the clock moved. */
type Applied = { report: Report } | { touches: readonly Touch[]; clockMoved: boolean; grant?: string };

// A private, non-tree ref in the current reality. It never touches an entity or changes a holding.
// Only successful events update it, in fold order (after the whole unit has landed).
export const grantRef = (who: string, fact: string) => `\0table:${JSON.stringify([who, fact])}`;
const grantToken = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(v);

// A proved holding has one last cause: a table UUID or an independent change id.
// Only the transient write item holds unfinished slots, never the stored change.
type WritingItem = Item & { pendingHoldings?: StoreState["marks"][string][] };
const holdingMark = (item: Item) => ({ turn: item.turn, n: item.n, precision: null, standing: null, source: null });

export function bindHoldingChange(item: WritingItem, id: number): void {
  if (!item.pendingHoldings) return;
  for (const slot of item.pendingHoldings) slot[`change:${id}`] = holdingMark(item);
}

function introducedGrant(state: StoreState, item: Item): string | undefined {
  const cite = item.cite;
  if (!isRecord(cite)) return;
  const grant = tableGrant(cite._rpeTableGrant);
  if (!grant || (Object.keys(cite).length !== 1 && correctionTarget(cite) === undefined)) return;
  const data = isRecord(item.value) ? item.value.data : null;
  if (!isRecord(data) || !Array.isArray(data.who) || data.who.length !== 1 || typeof data.who[0] !== "string" || typeof data.fact !== "string") return;
  if (!readKnowledge(state.world).holdings[data.who[0]]?.[data.fact]) return grant;
}

function tableGrant(value: JsonValue | undefined): string | undefined {
  if (grantToken(value)) return value;
  if (isRecord(value) && grantToken(value.grant) && typeof value.character === "string") return value.grant;
}

/** A different path can have a different last cause. A revised line retaining
 * a secret can replace a cut, but never overwrite an existing holding. */
function maskedHolding(env: FoldEnv, state: StoreState, item: Item): boolean {
  const cite = item.cite;
  if (!isRecord(cite)) return false;
  const restore = item.op === "minds.learn" && isRecord(cite._rpeTableGrant);
  if (!restore && item.op !== "minds.forget") return false;
  const claim = restore ? cite._rpeTableGrant : cite._rpeWithdraw;
  const grant = tableGrant(claim);
  if (!grant || (Object.keys(cite).length !== 1 && correctionTarget(cite) === undefined)) return false;
  const data = isRecord(item.value) ? item.value.data : null;
  if (!isRecord(data) || typeof data.fact !== "string" || !Array.isArray(data.who) || data.who.length !== 1 || typeof data.who[0] !== "string") return false;
  if (restore ? !!readKnowledge(state.world).holdings[data.who[0]]?.[data.fact] : !state.marks[grantRef(data.who[0], data.fact)]?.[grant]) return true;
  const cast = state.areas?.cast;
  const supported = !!cast && isRecord(claim) && env.areas?.get("cast")?.reads?.supported?.(cast, { character: claim.character!, fact: data.fact }) === true;
  return restore ? !supported : supported;
}

/**
 * Applies one event with today's reducer, without checking it. Every call into the event's pack is guarded as the reducer is: the read
 * context made, what the event touches, the reducer itself. One that throws leaves the change not applied, reported as failed. What
 * the event writes is made the state's own first (`claim`).
 */
function applyEv(env: FoldEnv, state: StoreState, ev: LedgerEvent, item: Item): Applied {
  let ctx: ReadContext | null;
  let touches: readonly Touch[];
  try {
    ctx = contextOf(env, state.world);
    touches = env.registry.get(ev.type)?.touches?.(ev) ?? [];
  } catch (e) {
    return { report: failed(env, ev.type, e, item) };
  }
  if (!ctx) return { report: noWorld(state.world.revision) };
  const grant = ev.type === "minds.learn" ? introducedGrant(state, item) : undefined;
  claim(state.world, ev);
  const clock = state.world.clock;
  try {
    applyEvent(env.registry, ev, state.world, ctx);
  } catch (e) {
    return { report: failed(env, ev.type, e, item) };
  }
  return { touches, clockMoved: state.world.clock !== clock, grant };
}

/** Applies one event with today's reducer, without checking it, and keeps its marks; a handler that throws is reported. `advice` is kept as the applied change's reports. */
function applyOne(env: FoldEnv, state: StoreState, ev: LedgerEvent, item: Item, advice: readonly Report[]): Outcome {
  const a = applyEv(env, state, ev, item);
  if ("report" in a) return { applied: false, reports: [a.report] };
  markTouched(state, a.touches, item, a.clockMoved, a.grant);
  return { applied: true, reports: [...advice] };
}

/** What today's validators and advisers say of an event on a state: the structural code it is refused with, or the advice it applies with. */
interface Verdict {
  refused: Report | null;
  advice: Report[];
}

/** Private dependency of a correction on an earlier reply. Ordinary source citations are descriptive only. */
export function correctionTarget(cite: JsonValue | undefined): string | undefined {
  if (!isRecord(cite) || typeof cite._rpeLandedTarget !== "string" || !cite._rpeLandedTarget) return;
  const size = Object.keys(cite).length;
  return size === 1 || (size === 2 && (tableGrant(cite._rpeWithdraw) || (isRecord(cite._rpeTableGrant) && tableGrant(cite._rpeTableGrant)))) ? cite._rpeLandedTarget : undefined;
}

/**
 * Whether an event may apply to this state, by today's validator (its type's own check and every pack's guard). A code of a rule of
 * the world is advice (`ruling`): the event applies, and the code is kept as its report, with what the event's own adviser says of it.
 */
function checkOne(env: FoldEnv, world: WorldState, ev: LedgerEvent, item: Item): Verdict {
  if (item.away !== undefined) {
    const target = correctionTarget(item.cite);
    if (target !== undefined && item.away.turns.includes(target)) return { refused: { code: "another_swipe" }, advice: [] };
  }
  try {
    const ctx = contextOf(env, world);
    if (!ctx) return { refused: noWorld(world.revision), advice: [] };
    const r = validateEvent(env.registry, ev, ctx);
    if (r) return ruling(r.code) === "structural" ? { refused: { code: r.code }, advice: [] } : { refused: null, advice: [{ code: r.code }] };
    const a = adviseEvent(env.registry, ev, ctx);
    return { refused: null, advice: a === null ? [] : [a.values === undefined ? { code: a.code } : { code: a.code, values: a.values }] };
  } catch (e) {
    return { refused: failed(env, ev.type, e, item), advice: [] };
  }
}

/** Check and apply on the same state. A masked event still depends on its target reply. */
function checkedEvent(env: FoldEnv, state: StoreState, ev: LedgerEvent, item: Item): Outcome {
  const verdict = checkOne(env, state.world, ev, item);
  if (verdict.refused?.code !== "another_swipe" && maskedHolding(env, state, item)) return { applied: true, reports: [] };
  if (verdict.refused) return { applied: false, reports: [verdict.refused] };
  return applyOne(env, state, ev, item, verdict.advice);
}

/** Units whose writes are known can be tried in place. For other packs apply once
 * on a draft, publishing marks and world together only when every event lands. */
function landUnit(env: FoldEnv, state: StoreState, unit: readonly LedgerEvent[], items: readonly Item[], out: Outcome[], at: number): Report | null {
  if (!knownWrites(unit)) {
    const scratch = draft(state);
    for (const [k, ev] of unit.entries()) {
      const result = checkedEvent(env, scratch, ev, items[k]!);
      if (!result.applied) return result.reports[0]!;
      out[at + k] = result;
    }
    state.world = scratch.world;
    state.marks = scratch.marks;
    state.touched = scratch.touched;
    return null;
  }
  const applied: Extract<Applied, { touches: readonly Touch[] }>[] = [];
  const advised: Report[][] = [];
  const found = tryUnit(state.world, (): Report | null => {
    for (const [k, ev] of unit.entries()) {
      const item = items[k] as Item;
      const verdict = checkOne(env, state.world, ev, item);
      if (verdict.refused) return verdict.refused;
      const a = applyEv(env, state, ev, item);
      if ("report" in a) return a.report;
      applied.push(a);
      advised.push(verdict.advice);
    }
    return null;
  });
  if (found) return found;
  applied.forEach((a, k) => {
    markTouched(state, a.touches, items[k] as Item, a.clockMoved, a.grant);
    out[at + k] = { applied: true, reports: advised[k] ?? [] };
  });
  return null;
}

/** Applies a store operation; its shape was checked when it was recorded. */
function applyStoreOp(env: FoldEnv, state: StoreState, item: Item): Outcome {
  const v = isRecord(item.value) ? item.value : {};
  switch (item.op) {
    case STORE_OPS.note: {
      const at = typeof v.at === "string" ? v.at : "";
      const text = typeof v.text === "string" ? v.text : "";
      if (text === "") delete state.notes[at];
      else state.notes[at] = { text, by: item.by, turn: item.turn };
      return { applied: true, reports: [] };
    }
    case STORE_OPS.marker: {
      const body = validMarkerBody(item.value);
      if (!body) return { applied: false, reports: [{ code: "bad_marker" }] };
      if (body.kind === "migrate" && !env.worlds(body.to)) return { applied: false, reports: [noWorld(body.to)] };
      const was = state.world.revision;
      const lag = definitionsLag(state.world);
      if (!env.worlds(was)) return { applied: false, reports: [noWorld(was)] };
      if (lag && !env.worlds(lag)) return { applied: false, reports: [noWorld(lag)] };
      const stages = Object.fromEntries(Object.entries(state.world.tracks).map(([id, t]) => [id, t.stage]));
      // A marker may write anything of the world, and move anyone.
      thawWorld(state.world);
      try {
        applyMarker(state.world, body, { worlds: env.worlds, types: env.registry });
      } catch (e) {
        return { applied: false, reports: [failed(env, item.op, e, item)] };
      } finally {
        forgetWhereabouts(state.world);
      }
      state.touched.world = { turn: item.turn, n: item.n };
      // A world attached to a chat whose clock nobody set takes the world's own start; one whose clock was set keeps it.
      const to = body.kind === "migrate" ? env.worlds(body.to) : undefined;
      if (to !== undefined && was === BLANK_REVISION && state.marks.world?.[CLOCK_SET] === undefined) state.world.clock = minutesBetween(to.calendar.epoch, to.start.at);
      return { applied: true, reports: tracksReset(env, was, state.world, stages) };
    }
    case STORE_OPS.fact: {
      const reports = applyFact(state, item.value, { turn: item.turn, n: item.n, by: item.by, precision: item.precision ?? null, standing: item.standing ?? null, source: item.source ?? null });
      const about = typeof v.about === "string" ? v.about : "";
      if (about !== "") state.touched[about] = { turn: item.turn, n: item.n };
      return { applied: true, reports };
    }
    case STORE_OPS.value: {
      const key = typeof v.key === "string" ? v.key : "";
      const values = { ...state.values };
      if (v.value === null || v.value === undefined) delete values[key];
      else values[key] = v.value;
      state.values = values;
      markParts(state, [{ ref: "world", part: key }], item);
      return { applied: true, reports: [] };
    }
    case STORE_OPS.realityOpen:
      return openReality(env, state, item);
    case STORE_OPS.realityScene: {
      const id = typeof v.id === "string" ? v.id : "";
      return moveScene(state, id) ? { applied: true, reports: [] } : { applied: false, reports: [unknownReality(id)] };
    }
    case STORE_OPS.travel:
      return travelOp(env, state, item);
    case STORE_OPS.realityLink:
      return linkReality(env, state, item);
    default:
      return { applied: false, reports: [noHandler(item.op)] };
  }
}

/** Keeps, for each part a change wrote, the turn that wrote it last and how (as `markTouched` keeps an event's). */
function markParts(state: StoreState, parts: readonly AreaPart[], item: Item): void {
  const mark = { turn: item.turn, n: item.n };
  const source = normSource(item.source);
  for (const { ref, part } of parts) {
    state.touched[ref] = mark;
    state.marks[ref] = { ...state.marks[ref], [part]: { ...mark, precision: item.precision ?? null, standing: item.standing ?? null, source } };
  }
}

const unknownReality = (reality: string): Report => ({ code: "unknown_reality", values: { reality } });

/** The travellers a travel names: one id, or a list of them. */
export function travellersOf(who: JsonValue | undefined): string[] {
  if (typeof who === "string") return who === "" ? [] : [who];
  return Array.isArray(who) ? who.filter((w): w is string => typeof w === "string" && w !== "") : [];
}

/**
 * Changes reality `id`'s slice through `change`: the scene's is the state itself; another's is changed on a draft over the state as it
 * would be were the scene there (`inReality`), which then stands as that reality's slice. The reality must be open in the state.
 */
function inSlice<T>(state: StoreState, id: RealityId, change: (s: StoreState) => T): T {
  if (id === sceneOf(state)) return change(state);
  const view = draft(inReality(state, id) as StoreState);
  const out = change(view);
  state.others = { ...state.others, [id]: sliceOf(view) };
  return out;
}

/** Opens a reality (`STORE_OPS.realityOpen`): from a world revision, made as a chat's first state is, or a copy of another as it stood at a turn; with `scene: true`, the scene moved into it. */
function openReality(env: FoldEnv, state: StoreState, item: Item): Outcome {
  const v = isRecord(item.value) ? item.value : {};
  const id = typeof v.id === "string" ? v.id : "";
  const name = typeof v.name === "string" ? v.name : "";
  if (id === sceneOf(state) || state.others?.[id] !== undefined) return { applied: false, reports: [{ code: "reality_open", values: { reality: id } }] };
  let slice: RealityState;
  if (isRecord(v.from)) {
    const from = { reality: String(v.from.reality), turn: String(v.from.turn) };
    const found = item.slice !== undefined ? item.slice : item.change === null || item.change === undefined ? undefined : env.reality?.(item.change);
    if (found === undefined || found === null) return { applied: false, reports: [{ code: "unknown_reality", values: from }] };
    slice = { ...found, reality: { id, name, world: { id: found.reality.world.id, revision: found.world.revision }, opened: { turn: item.turn, from } } };
  } else {
    const w = isRecord(v.world) ? v.world : {};
    const revision = typeof w.revision === "string" ? w.revision : "";
    const doc = env.worlds(revision);
    if (!doc) return { applied: false, reports: [noWorld(revision)] };
    let world: WorldState;
    try {
      world = initialState(doc, revision, env.registry);
    } catch (e) {
      return { applied: false, reports: [failed(env, item.op, e, item)] };
    }
    slice = { reality: { id, name, world: { id: typeof w.id === "string" ? w.id : doc.id, revision }, opened: { turn: item.turn } }, world, notes: {}, touched: {}, marks: {}, facts: {} };
  }
  // The first reality is named where a second is opened: from then on every reality stands with its meta.
  state.reality ??= firstMeta(state, env.worlds);
  state.others = { ...state.others, [id]: slice };
  // `scene: true` moves the scene into it in the same act.
  if (v.scene === true) moveScene(state, id);
  return { applied: true, reports: [] };
}

/** Moves the scene to reality `id` (`STORE_OPS.realityScene`): its slice and the scene's change places, nothing copied. False: not open. */
function moveScene(state: StoreState, id: RealityId): boolean {
  if (id === sceneOf(state)) return true;
  const there = inReality(state, id);
  if (there === undefined) return false;
  // The new top's world is the fold's to change from here on: a draft over the slice, copying what a change writes.
  const own = draft(there);
  state.reality = own.reality as StoreState["reality"];
  state.world = own.world;
  state.notes = own.notes;
  state.touched = own.touched;
  state.marks = own.marks;
  state.facts = own.facts;
  if (own.values === undefined) delete state.values;
  else state.values = own.values;
  state.others = there.others as NonNullable<StoreState["others"]>;
  return true;
}

/** Applies a travel (`STORE_OPS.travel`): one act in both realities, by the engine's own (`travel`), or not at all. */
function travelOp(env: FoldEnv, state: StoreState, item: Item): Outcome {
  const v = isRecord(item.value) ? item.value : {};
  const who = travellersOf(v.who);
  const fromId = typeof v.from === "string" ? v.from : "";
  const toId = typeof v.to === "string" ? v.to : "";
  const at = typeof v.at === "string" ? v.at : "";
  const as: Record<string, string> = typeof v.as === "string" ? (who.length === 1 ? { [who[0] as string]: v.as } : {}) : isRecord(v.as) ? Object.fromEntries(Object.entries(v.as).filter((e): e is [string, string] => typeof e[1] === "string")) : {};
  const carry = Array.isArray(v.carry) ? v.carry.filter((c): c is string => typeof c === "string") : undefined;
  if (fromId === toId) return { applied: false, reports: [{ code: "same_reality", values: { reality: toId } }] };
  const from = inReality(state, fromId);
  const to = inReality(state, toId);
  if (from === undefined || to === undefined) return { applied: false, reports: [unknownReality(from === undefined ? fromId : toId)] };
  const fromDoc = env.worlds(from.world.revision);
  const toDoc = env.worlds(to.world.revision);
  if (!fromDoc || !toDoc) return { applied: false, reports: [noWorld(fromDoc ? to.world.revision : from.world.revision)] };
  let done: Travelled | TravelRefused;
  try {
    done = travel(env.registry, { id: fromId, world: from.world, doc: fromDoc }, { id: toId, world: to.world, doc: toDoc }, { who, at, ...(carry === undefined ? {} : { carry }), as, selves: selfIn(state, fromId, toId), common: inCommon(state, fromId, toId, env.worlds, env.took) });
  } catch (e) {
    return { applied: false, reports: [failed(env, item.op, e, item)] };
  }
  if ("code" in done) return { applied: false, reports: [done.values === undefined ? { code: done.code } : { code: done.code, values: done.values }] };
  const { from: left, to: reached, moved } = done;
  // Each reality's world as the act leaves it, the fold's to change from here on (a draft over it), with what went marked in each.
  inSlice(state, fromId, (s) => {
    s.world = draft({ ...s, world: left }).world;
    markParts(s, moved.map((m) => ({ ref: `entity:${m.id}`, part: AWAY_FIELD })), item);
  });
  inSlice(state, toId, (s) => {
    s.world = draft({ ...s, world: reached }).world;
    markParts(s, moved.flatMap((m) => [{ ref: `entity:${m.as}`, part: AWAY_FIELD }, ...(who.includes(m.id) ? [{ ref: `entity:${m.as}`, part: "place" }] : [])]), item);
  });
  if (v.scene === true) moveScene(state, toId);
  return { applied: true, reports: [] };
}

/**
 * Links reality `id` to a world revision (`STORE_OPS.realityLink`): from here on its meta names that world, and its state is read
 * against that revision. Nothing else of the state changes: a thing of a kind the world does not define stays as it is, and the change
 * lists those things as not applying (`kinds_not_defined`), so a swipe of its turn leaves the reality as it was before, whole. The chat's
 * first reality is never linked (`reality_first`): it follows the chat's own world, which only its owner moves, in Build.
 */
function linkReality(env: FoldEnv, state: StoreState, item: Item): Outcome {
  const v = isRecord(item.value) ? item.value : {};
  const id = typeof v.id === "string" ? v.id : "";
  const w = isRecord(v.world) ? v.world : {};
  const revision = typeof w.revision === "string" ? w.revision : "";
  const world = { id: typeof w.id === "string" ? w.id : "", revision };
  if (id === FIRST_REALITY) return { applied: false, reports: [{ code: "reality_first", values: { reality: id } }] };
  if (id !== sceneOf(state) && state.others?.[id] === undefined) return { applied: false, reports: [unknownReality(id)] };
  const doc = env.worlds(revision);
  if (!doc) return { applied: false, reports: [noWorld(revision)] };
  const outside = inSlice(state, id, (s) => {
    const listed = kindsNotDefined(env.registry, s.world, doc);
    s.reality = { ...(s.reality as RealityMeta), world };
    s.world = draft({ ...s, world: { ...s.world, revision } }).world;
    s.touched.world = { turn: item.turn, n: item.n };
    return listed;
  });
  return { applied: true, reports: outside.things.length === 0 ? [] : [{ code: "kinds_not_defined", values: { reality: id, kinds: outside.kinds, things: outside.things } }] };
}

/**
 * Applies changes, each in its reality (plan §6.6), by `apply`: the scene's, an area's and a reality's own operation on the state; another
 * reality's on its slice (`inSlice`), in runs of consecutive changes of one reality; a change of a reality not open in the state is not
 * applied, and says so. A state of one reality whose changes all belong to it is applied as it always was.
 */
function routed(env: FoldEnv, state: StoreState, items: readonly Item[], apply: (state: StoreState, items: readonly Item[]) => Outcome[]): Outcome[] {
  const own = (item: Item): boolean => item.op.startsWith(REALITY_OPS);
  // An area's operation and a reality's own belong to no reality: the areas are one across realities.
  const target = (item: Item): RealityId | null => (own(item) || env.areas?.owns(item.op) === true ? null : (item.reality ?? FIRST_REALITY));
  if (state.others === undefined && items.every((item) => !own(item) && (target(item) ?? FIRST_REALITY) === sceneOf(state))) return apply(state, items);
  const out: Outcome[] = [];
  let i = 0;
  while (i < items.length) {
    const first = items[i] as Item;
    const at = target(first);
    // A reality's own operation stands alone: it may move the scene, which the next run's target is read against.
    let end = i + 1;
    if (!own(first)) while (end < items.length && !own(items[end] as Item) && target(items[end] as Item) === at) end++;
    const run = items.slice(i, end);
    if (at === null || at === sceneOf(state)) out.push(...apply(state, run));
    else if (state.others?.[at] === undefined) out.push(...run.map((): Outcome => ({ applied: false, reports: [unknownReality(at)] })));
    else out.push(...inSlice(state, at, (s) => apply(s, run)));
    i = end;
  }
  return out;
}

const REALITY_OPS = "store.reality.";

/**
 * Applies an area's operation (`<area>.<op>`) by its area's reducer, to the area's slice: a new slice in its place, the parts it
 * touches marked. One that no longer applies is reported as its area says; a reducer, or what it touches, that throws is a fault.
 */
function applyAreaOp(env: FoldEnv, state: StoreState, item: Item): Outcome {
  const found = env.areas?.of(item.op);
  if (!found) return { applied: false, reports: [noHandler(item.op)] };
  const { area, name, def } = found;
  const slice = state.areas?.[area.id] ?? area.initial?.() ?? {};
  let parts: readonly AreaPart[];
  let outcome: AreaOutcome;
  try {
    parts = def.touches?.(item.value) ?? [];
    outcome = def.apply(slice, { op: name, value: item.value, turn: item.turn, n: item.n, by: item.by, standing: item.standing ?? null, precision: item.precision ?? null, source: item.source ?? null, cite: item.cite ?? null, ...(item.away === undefined ? {} : { away: item.away }) });
  } catch (e) {
    return { applied: false, reports: [failed(env, item.op, e, item)] };
  }
  if ("applied" in outcome) return { applied: false, reports: outcome.reports };
  state.areas = { ...state.areas, [area.id]: outcome.slice };
  markParts(state, parts, item);
  return { applied: true, reports: outcome.reports ?? [] };
}

/** The event a change carries; null for a store operation, an area's, or a value that is not one. */
function eventIn(env: FoldEnv, item: Pick<Item, "op" | "value">): LedgerEvent | null {
  return env.areas?.owns(item.op) ? null : eventOf(item.op, item.value);
}

/** Applies a change that is no engine event: a store operation, or an area's. */
function applyOther(env: FoldEnv, state: StoreState, item: Item): Outcome {
  if (isStoreOp(item.op)) return applyStoreOp(env, state, item);
  if (env.areas?.owns(item.op)) return applyAreaOp(env, state, item);
  return { applied: false, reports: [noHandler(item.op)] };
}

/** Applies changes as they were recorded: each one that applied then, unchecked, in its reality. */
export function applyUnchecked(env: FoldEnv, state: StoreState, items: readonly Item[]): Outcome[] {
  return routed(env, state, items, (s, run) =>
    run.map((item) => {
      if (maskedHolding(env, s, item)) return { applied: true, reports: [] };
      const ev = eventIn(env, item);
      return ev ? applyOne(env, s, ev, item, []) : applyOther(env, s, item);
    }),
  );
}

/**
 * Applies changes checked one by one with today's validators, in order, each in its reality. A run of events that share
 * a group is one unit and lands whole or not at all; a unit kept apart lands only with the unit it
 * stands with; a unit tied to one that did not land does not land either (today's rules, with
 * today's helpers). `fell` holds the groups that did not land so far in the turn, and grows.
 */
export function applyChecked(env: FoldEnv, state: StoreState, items: readonly Item[], fell: Set<string>): Outcome[] {
  return routed(env, state, items, (s, run) => checkedOn(env, s, run, fell));
}

function checkedOn(env: FoldEnv, state: StoreState, items: readonly Item[], fell: Set<string>): Outcome[] {
  const out: Outcome[] = new Array(items.length);
  let i = 0;
  while (i < items.length) {
    const item = items[i] as Item;
    if (!eventIn(env, item)) {
      out[i] = applyOther(env, state, item);
      i++;
      continue;
    }
    // A run of events between store and area operations: today's unit rules hold inside it.
    let end = i;
    while (end < items.length && eventIn(env, items[end] as Item)) end++;
    runEvents(env, state, items, i, end, fell, out);
    i = end;
  }
  return out;
}

function runEvents(env: FoldEnv, state: StoreState, items: readonly Item[], from: number, to: number, fell: Set<string>, out: Outcome[]): void {
  const events = items.slice(from, to).map((x) => eventIn(env, x) as LedgerEvent);
  const drop = (start: number, end: number, report: Report): void => {
    for (let k = start; k < end; k++) out[from + k] = { applied: false, reports: [report] };
    const group = events[start]?.group;
    if (group !== undefined && end > start) fell.add(group);
  };
  const unitAt = (start: number, end: number): Report | null => landUnit(env, state, events.slice(start, end), items.slice(from + start, from + end), out, from + start);
  let k = 0;
  while (k < events.length) {
    const group = events[k]?.group;
    let end = k + 1;
    if (group !== undefined) while (end < events.length && events[end]?.group === group) end++;
    const host = apartHost(events, [k, end]);
    if (host) {
      const together = unitAt(k, host[1]);
      if (together !== null) {
        drop(k, end, together);
        const alone = unitAt(host[0], host[1]);
        if (alone !== null) drop(host[0], host[1], alone);
      }
      k = host[1];
      continue;
    }
    const unit = events.slice(k, end);
    if (tiesOf(unit).some((t) => fell.has(t))) drop(k, end, { code: "tied" });
    else if (unit.length === 1) {
      const item = items[from + k] as Item;
      const result = checkedEvent(env, state, unit[0] as LedgerEvent, item);
      if (!result.applied) drop(k, end, result.reports[0]!);
      else out[from + k] = result;
    } else {
      const found = unitAt(k, end);
      if (found) drop(k, end, found);
    }
    k = end;
  }
}

/** What folding a path came to. `upto` is the newest change id folded in. */
export interface FoldResult {
  state: StoreState;
  upto: number;
  notApplied: NotApplied[];
  rebased: string[];
}

/**
 * The last change on record that wrote one of the parts a job's change writes, when a turn after the job's own wrote it: its value
 * stands. A pack that throws while what its event touches is read leaves the change failed, by its report.
 */
export function laterWrite(env: FoldEnv, whole: StoreState, c: JobChange): number | null | Report {
  // The marks and facts of the change's own reality; an area's are the chat's, at the top.
  const state = env.areas?.owns(c.op) === true ? whole : (inReality(whole, c.reality ?? FIRST_REALITY) ?? whole);
  const ev = eventIn(env, c);
  const area = env.areas?.of(c.op) ?? null;
  const touched: { ref: string; part: string }[] = [];
  if (ev) {
    let touches: readonly Touch[];
    try {
      touches = env.registry.get(ev.type)?.touches?.(ev) ?? [];
    } catch (e) {
      return failed(env, ev.type, e, { turn: c.turn, change: c.id });
    }
    for (const t of touches) touched.push({ ref: `entity:${t.entity}`, part: "field" in t ? t.field : "rel" in t ? t.rel : t.aspect });
  } else if (area !== null) {
    try {
      touched.push(...(area.def.touches?.(c.value) ?? []));
    } catch (e) {
      return failed(env, c.op, e, { turn: c.turn, change: c.id });
    }
  } else if (c.op === STORE_OPS.fact && isRecord(c.value)) {
    const { about, key } = c.value;
    const later = (state.facts[String(about)] ?? []).filter((f) => f.key === key && f.replacedBy === undefined && f.n > c.from);
    return later.length > 0 ? Math.max(...later.map((f) => f.n)) : null;
  }
  let latest: number | null = null;
  for (const { ref, part } of touched) {
    const n = state.marks[ref]?.[part]?.n;
    if (n !== undefined && n > c.from && (latest === null || n > latest)) latest = n;
  }
  return latest;
}

/**
 * Applies jobs' changes where they take effect, just before a turn (plan §10.9). A unit of them that
 * a turn since the job's own has written a part of does not apply: the later value stands, and the
 * report says which turn wrote it. The rest are checked as any change placed anew is, and are marked
 * as the job's own turn's, so a job's later change is never taken for a later turn's.
 */
function applyJobs(env: FoldEnv, state: StoreState, jobs: readonly JobChange[]): Outcome[] {
  const out: Outcome[] = new Array(jobs.length);
  const unitOf = (c: JobChange): string => (isRecord(c.value) && typeof c.value.group === "string" ? `g:${c.value.group}` : `c:${c.id}`);
  const later = new Map<string, number>();
  const faulted = new Map<number, Report>();
  for (const c of jobs) {
    const at = laterWrite(env, state, c);
    if (typeof at === "object" && at !== null) faulted.set(c.id, at);
    else if (at !== null) later.set(unitOf(c), Math.max(at, later.get(unitOf(c)) ?? at));
  }
  const go: { k: number; item: Item }[] = [];
  jobs.forEach((c, k) => {
    const at = later.get(unitOf(c));
    const fault = faulted.get(c.id);
    if (fault) out[k] = { applied: false, reports: [fault] };
    else if (at !== undefined) out[k] = { applied: false, reports: [{ code: "later_value", values: { turn: at } }] };
    else go.push({ k, item: { op: c.op, value: c.value, turn: c.turn, n: c.from, by: c.by, cite: c.cite ?? null, change: c.id, precision: c.precision ?? null, standing: c.standing ?? null, source: c.source ?? null, reality: c.reality ?? null, ...(c.away === undefined ? {} : { away: c.away }) } });
  });
  applyChecked(env, state, go.map((g) => g.item), new Set()).forEach((o, i) => {
    const k = go[i]?.k;
    if (k !== undefined) out[k] = o;
  });
  return out;
}

/**
 * Folds `steps` onto `start` (whose state it changes: pass a copy of anything shared). `start.upto`
 * is the newest change id already folded into the start. `visit` sees each step's state, with what
 * did not apply and what stood rebased so far.
 */
export function foldSteps(env: FoldEnv, start: { state: StoreState; upto: number }, steps: readonly FoldStep[], visit?: (step: FoldStep, state: StoreState, upto: number, notApplied: readonly NotApplied[], rebased: readonly string[]) => void): FoldResult {
  const state = start.state;
  let upto = start.upto;
  const notApplied: NotApplied[] = [];
  const rebased: string[] = [];
  for (const step of steps) {
    if (!step.own) rebased.push(step.turn);
    const jobs = step.jobs ?? [];
    if (jobs.length > 0) {
      applyJobs(env, state, jobs).forEach((o, k) => {
        const c = jobs[k];
        if (!o.applied && c) notApplied.push(notAppliedOf(env, c, c.turn, o.reports));
      });
      for (const c of jobs) if (c.id > upto) upto = c.id;
    }
    const owner = step.owner ?? [];
    if (owner.length > 0) {
      notApplied.push(...applyOwner(env, state, owner, step.n));
      for (const c of owner) if (c.id > upto) upto = c.id;
    }
    const first = step.changes[0]?.id ?? Number.POSITIVE_INFINITY;
    // Recorded on this very path, after everything before it: it folds as it was recorded.
    const clean = step.own && upto < first;
    const live = step.changes.filter((c) => c.applied);
    const items = live.map((c): Item => ({ op: c.op, value: c.value, turn: step.turn, n: step.n, by: c.by, cite: c.cite ?? null, change: c.id, precision: c.precision ?? null, standing: c.standing ?? null, source: c.source ?? null, reality: c.reality ?? null, ...(step.own || step.away === undefined ? {} : { away: step.away }) }));
    const outcomes = clean ? applyUnchecked(env, state, items) : applyChecked(env, state, items, new Set());
    outcomes.forEach((o, k) => {
      const c = live[k];
      if (!o.applied && c) notApplied.push(notAppliedOf(env, c, step.turn, o.reports));
    });
    for (const c of step.changes) if (c.id > upto) upto = c.id;
    visit?.(step, state, upto, notApplied, rebased);
  }
  return { state, upto, notApplied, rebased };
}
