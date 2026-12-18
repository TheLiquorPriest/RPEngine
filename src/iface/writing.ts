// The write path every engine tool shares. A call's operations are worked out in order on a working
// copy of the state at its turn, by today's own engine (its item ops, effects, moves and handlers),
// each operation's events kept apart; then everything is recorded in one write through the queue,
// each change with its lane and provenance. The answer says what changed (each touched thing as it
// was and as it is now), what it now looks like in the tree, and any reports.

import type { JsonObject, JsonValue } from "rp-harness/contracts";
import { hashParts } from "../shared/hash";
import type { DomainId, EntityId, InterruptClass, InterruptPolicy } from "../shared/ids";
import { isRecord } from "../shared/json";
import type { ClockEvent, LedgerEvent } from "../shared/ledger";
import { FINANCE_EVENTS } from "../shared/finance";
import { formatMoney, type PlaceDef, type WorldDoc } from "../shared/world";
import { calendarOf, formatClock } from "../engine/calendar";
import { materializeIfNeeded } from "../engine/materialize";
import { own } from "../engine/pack-kit";
import { playedWorld } from "../engine/places-in-play";
import type { Advice, Rejection } from "../engine/registry";
import { advance, type AdvanceResult, timedProcesses } from "../engine/simulate";
import { standingRun, type StandingResult } from "../engine/standing";
import type { EntityState, WorldState } from "../engine/state";
import { waysOpened, wayOnFields } from "../engine/tracks";
import { Working } from "../engine/working";
import { followOf } from "../packs/castlife/core/routines";
import { fighterOf, fightsOf } from "../packs/combat/core/model";
import { statusOf } from "../packs/economy/core/model";
import { promiseOf as readPromiseOf, type PromiseMark } from "../places/fold";
import { clockRecorded } from "../store/blank";
import { type ChangeInput, type ChangeRow, JoinedTurnError, type Lane, StoreInputError, type StoreState } from "../store/types";
import type { FoldEnv } from "../store/fold";
import { horizonOf, type TreeView } from "../store/view";
import type { Call, KeptReport, Reply } from "./kit";
import { fromNow } from "./ops-time";
import { Reading, type Unreadable } from "./reading";
import { realityState } from "./reality";
import { citeOf, FILLED_IN, type Provenance, provenanceData } from "./source";
import type { Lines } from "./texts";

/** One piece of advice kept with an operation: a code with values, and the change (an index into the draft's inputs) it advised on. */
export interface AdviceKept {
  code: string;
  values?: Record<string, JsonValue>;
  input: number;
}

/** One operation's part of a draft: what it is, its lane and provenance, and where its changes sit among the draft's. */
export interface Recorded {
  n: number;
  op: string;
  lane: Lane;
  prov: Provenance;
  /** Indexes into the draft's inputs. */
  inputs: number[];
  /** What the engine advised on its changes: the events applied all the same. */
  advice: AdviceKept[];
  /** The reports its work made, as data with their words (`Reply.kept`), for the store to keep with its changes and list as unsettled. */
  reports: KeptReport[];
  /** What the operation made, by id: a spawned person or thing. */
  made?: string;
}

/**
 * Whether the event at `i` is the economy's bookkeeping for a party it keeps no accounts for
 * (`l1Move`): the band and typical worth that party's money is taken to start from (an anchor, at
 * the world's default band where nothing gives one), and the band a payment moves it to, set right
 * after its anchor. The engine works both out from the world's tables; no call says either.
 */
export function bookkeeping(events: readonly LedgerEvent[], i: number): boolean {
  const ev = events[i];
  if (ev === undefined) return false;
  if (ev.type === FINANCE_EVENTS.anchor) return true;
  const anchor = events[i - 1];
  return ev.type === "set" && ev.field === "wealth" && anchor !== undefined && anchor.type === FINANCE_EVENTS.anchor && "data" in anchor && anchor.data.entity === ev.entity && anchor.data.band === ev.value;
}

/** A call's operations worked out on a copy of the state, before anything is recorded. */
export class Draft {
  readonly w: Working;
  readonly inputs: ChangeInput[] = [];
  readonly recorded: Recorded[] = [];
  /** Store operations worked out beside the engine's state (the horizon), in order. */
  readonly storeState: { horizon: string[] };
  /** The events the engine filled in from the world itself (`fill`), by identity, with the provenance each is recorded with, whichever operation records them. */
  private readonly filled = new Map<LedgerEvent, Provenance>();
  /** Advice that came with an operation, not with one of its events, by the operation's number, until the operation is recorded. */
  private readonly advised = new Map<number, Advice[]>();
  /** The engine's refusals the work met, by code. */
  private readonly refusals = new Map<string, Rejection>();
  /** The answer being made, when the work has one: advice becomes a report in it as the operation is recorded. */
  reply: Reply | null = null;
  /** The last handler of the engine's that threw while this draft was worked out: a fault, which the answer says is one. */
  fault: { op: string; error: unknown } | null = null;
  /** Beats named by `pass_time` operations in this draft, paired with the exact clock reached by each. */
  readonly beats: { beat: string; clock: number }[] = [];
  /** Spots staged by `stage` operations in this draft, to record on the turn ledger after commit. */
  readonly stagedSpots: { kind: "beat" | "table"; key: string; spot: string; beat?: string }[] = [];
  /** Promise refs whose `begun` delivery marker was completed in this draft, to clear on the ledger after commit. */
  readonly finishedDeliveries: string[] = [];
  /** Pending Promise marks written or cleared during this draft, so later ops in the same call see them. */
  private readonly pendingPromises = new Map<string, PromiseMark | null>();
  /** Chance draws/checks rolled during this draft (e.g., `act` checks not emitted as separate `engine.check` events). */
  readonly draws: { op: string; what: string; result: string; at?: string }[] = [];

  constructor(
    readonly base: Reading,
    readonly call: Call,
    readonly trialSeed?: { seed: string; callIndex: number },
  ) {
    // Working clones its input. Resolve the projected entity dictionary
    // before it crosses that boundary, leaving the read-only head intact.
    const world = base.state.world;
    this.w = new Working(base.registry, base.doc, { ...world, entities: { ...world.entities } });
    this.storeState = { horizon: horizonOf(call.deps.env, base.state).map((h) => h.at) };
  }

  /** A reading over the draft as it stands: names made by an earlier operation are found by a later one. */
  reading(): Reading {
    return this.base.over({ ...this.base.state, world: this.w.state }, this.w.ctx);
  }

  /** The Promise mark currently standing on `ref` in this draft (reflecting earlier ops in the same call). */
  promiseOf(ref: string): PromiseMark | null {
    if (this.pendingPromises.has(ref)) return this.pendingPromises.get(ref) ?? null;
    return readPromiseOf(this.base.state, ref);
  }

  /** Records a Promise mark change in this draft's in-memory overlay so subsequent ops in the same call see it. */
  setPromiseMark(ref: string, mark: PromiseMark | null): void {
    this.pendingPromises.set(ref, mark);
  }

  /**
   * Moves the clock to `to` on the working copy and runs over the span what the world's own records arrange (`standingRun`): pay,
   * bills, standing payments and the rest that a record of the world carries out. A handler that throws is met as in `applyAll`: the copy
   * is put back and the rejection carries only the code `failed`. `first` marks the first clock move (a move that sets the date).
   */
  runStanding(n: number, to: number, first?: (move: ClockEvent) => LedgerEvent): StandingResult | Rejection {
    const mark = this.w.lightMark();
    try {
      return standingRun(this.base.registry, this.w, to, { runSeed: this.spanSeed(), cause: "advance", ...(first !== undefined ? { first } : {}) });
    } catch (error) {
      this.w.restore(mark);
      this.broke("standing", error);
      return { code: "failed", reason: "" };
    }
  }

  /**
   * Moves the clock to `to` on the working copy by the engine's whole step over the span (`advance`, as a timelapse runs it): the world's
   * processes, every LOD1 agent and the POV through their routines, slot and day rules, then tracks, stopped where `interrupts` or the
   * world's unit cap stops it. Its processes are timed as Check world times them, so the result names each that ran. A handler that throws
   * is met as in `runStanding`.
   */
  runStep(n: number, to: number, opts: { povRoutine: boolean; interrupts: Partial<Record<InterruptClass, InterruptPolicy>> }): AdvanceResult | Rejection {
    const mark = this.w.lightMark();
    try {
      return timedProcesses(() => performance.now(), () => advance(this.base.registry, this.w, to, { runSeed: this.spanSeed(), mode: "timelapse", cause: "advance", includePov: true, ...opts }));
    } catch (error) {
      this.w.restore(mark);
      this.broke("step", error);
      return { code: "failed", reason: "" };
    }
  }

  /** An error of the engine's own, met as a handler ran: logged by the store's sink, and kept so the call is answered as a fault. */
  private broke(op: string, error: unknown): void {
    this.fault = { op, error };
    this.call.deps.env.failed?.({ op, error, turn: this.call.scope.turn ?? "", change: null });
  }

  /**
   * Applies events in order on the working copy; the first that does not apply undoes the rest and is returned. A handler that throws
   * is an error in the engine, not in the story: the working copy is put back the same way, the error goes to the store's own sink
   * (`FoldEnv.failed`: the log and the live view), and the rejection carries only the code `failed`, which the answers file words.
   * Each refusal is kept (`refusedBy`), so an answer that names its code gives the engine's reason and choices with it.
   */
  applyAll(events: readonly LedgerEvent[]): Rejection | null {
    const mark = this.w.lightMark();
    for (const ev of events) {
      let rejection: Rejection | null;
      try {
        rejection = this.w.apply(ev);
      } catch (error) {
        this.w.restore(mark);
        this.broke(ev.type, error);
        return { code: "failed", reason: "" };
      }
      if (rejection) {
        this.w.restore(mark);
        return this.note(rejection);
      }
    }
    return null;
  }

  /** Keeps a refusal of the engine's, by its code, so the answer that names the code can give its reason and choices (`refusedBy`). It is returned. */
  note(rejection: Rejection): Rejection {
    this.refusals.set(rejection.code, rejection);
    return rejection;
  }

  /** The engine's own refusal with this code, as the work on this draft last met it; undefined when none was. */
  refusedBy(code: string): Rejection | undefined {
    return this.refusals.get(code);
  }

  /**
   * Fills in a part of someone's or something's detail from the world itself, as today's engine
   * does where nobody has yet (`materializeIfNeeded`: an account's authored opening, or values drawn
   * from the world's tables): no call said any of it, so each of its events is recorded as a change
   * of its own, with `FILLED_IN`, whichever operation records it. A handler that throws is met as in
   * `applyAll`.
   */
  fill(n: number, entity: EntityId, domain: DomainId, prov: Provenance = FILLED_IN): Rejection | null {
    const mark = this.w.lightMark();
    try {
      materializeIfNeeded(this.base.registry, this.w, entity, domain, this.seed(n));
    } catch (error) {
      this.w.restore(mark);
      this.broke("materialize", error);
      return { code: "failed", reason: "" };
    }
    for (const ev of this.w.events.slice(mark.events)) this.filled.set(ev, prov);
    return null;
  }

  /**
   * Applies what the engine works out from the world itself as the economy would post it (an
   * account's authored opening), each event recorded as a change of its own with `prov` (`FILLED_IN`
   * when none is given: assumed, from the default), as `fill` records what it fills in; a world's
   * authored value is given its own, established. What does not apply undoes the rest and is returned.
   */
  fillWith(events: readonly LedgerEvent[], prov: Provenance = FILLED_IN): Rejection | null {
    const at = this.w.events.length;
    const bad = this.applyAll(events);
    if (bad) return bad;
    for (const ev of this.w.events.slice(at)) this.filled.set(ev, prov);
    return null;
  }

  /** Marks events an item op hands back as filled in from the world (`ItemOpApplied.filled`) to be recorded apart from the call's own, with `prov` (`FILLED_IN`: assumed, from the default, when none is given). */
  markFilled(events: readonly LedgerEvent[], prov: Provenance = FILLED_IN): void {
    for (const ev of events) if (!this.filled.has(ev)) this.filled.set(ev, prov);
  }

  /**
   * Records the events applied since `from` as one operation's changes. Events that came with no
   * unit of their own become one unit, so a later path keeps or drops the operation whole, as
   * today's GM edits are; what was filled in (`fill`) stays a change of its own, out of that unit.
   * The economy's bookkeeping for a party it keeps no accounts for stays in the unit it came in,
   * and is recorded with `FILLED_IN` too (`bookkeeping`).
   */
  record(n: number, op: string, lane: Lane, prov: Provenance, from: number, extra: { made?: string } = {}): Recorded {
    const events = this.w.events.slice(from);
    const own = events.filter((e) => !this.filled.has(e));
    const loose = own.length > 1 && own.every((e) => e.group === undefined);
    const group = loose ? `op:${hashParts(this.call.callId, String(n), JSON.stringify(own)).slice(0, 10)}` : undefined;
    const rec: Recorded = { n, op, lane, prov, inputs: [], advice: [], reports: [], ...(extra.made !== undefined ? { made: extra.made } : {}) };
    events.forEach((ev, i) => {
      const filledWith = this.filled.get(ev);
      if (filledWith !== undefined) this.push(rec, lane, filledWith, { op: ev.type, value: ev as unknown as JsonValue });
      else this.push(rec, lane, bookkeeping(events, i) ? FILLED_IN : prov, { op: ev.type, value: (group ? { ...ev, group } : ev) as unknown as JsonValue });
      // What its validator advised of the event, kept with the change it advised on.
      const advised = this.w.advice[from + i];
      if (advised) this.advise(rec, advised, rec.inputs.length - 1);
    });
    for (const advised of this.advised.get(n) ?? []) this.advise(rec, advised, rec.inputs.length - 1);
    this.advised.delete(n);
    this.recorded.push(rec);
    return rec;
  }

  /** Advice that comes with an operation rather than with one of its events (what an item op hands back): kept for the operation `n` when it is recorded. */
  adviseOp(n: number, advice: Advice): void {
    const list = this.advised.get(n) ?? [];
    list.push(advice);
    this.advised.set(n, list);
  }

  /** One piece of advice kept with an operation and said in the answer as a report: the line named by its code, else the general one. */
  private advise(rec: Recorded, advice: Advice, input: number): void {
    rec.advice.push({ code: advice.code, ...(advice.values !== undefined ? { values: advice.values } : {}), input });
    const reply = this.reply;
    if (reply === null) return;
    // The advice's own values come last: a bent rule's `code` is the rule's, the line named by the advice's code.
    const fields = { n: rec.n, op: rec.op, code: advice.code, ...(advice.values ?? {}) };
    if (reply.says(advice.code)) reply.report(advice.code, fields);
    else reply.report("advised", fields);
  }

  /** Keeps with each recorded operation the reports its work made (`Reply.report`): data, with its words, for the store to list with the change. */
  keepReports(reply: Reply): void {
    for (const rec of this.recorded) {
      rec.reports = reply.kept.filter((r) => r.n === rec.n);
      // The store lists a report once with its operation: on its first change only, never once per change of a unit.
      const first = this.inputs[rec.inputs[0] ?? -1];
      if (first !== undefined && rec.reports.length > 0) first.reports = rec.reports.map((r) => ({ code: r.line, values: JSON.parse(JSON.stringify(r.fields)) }));
    }
  }

  /**
   * Records one of the store's own operations (the horizon), or a change the store's fact store applies (a fact, `src/store/facts.ts`).
   * An operation that writes several changes of the store's areas (a quest's open, its what, its stage) is recorded once, each change
   * added to the record it already has.
   */
  recordStoreOp(n: number, opName: string, lane: Lane, prov: Provenance, change: Pick<ChangeInput, "op" | "value">): Recorded {
    const known = this.recorded.find((r) => r.n === n);
    const rec: Recorded = known ?? { n, op: opName, lane, prov, inputs: [], advice: [], reports: [] };
    this.push(rec, lane, prov, change);
    // What the operation advised (a value past its scale, one the world's setup does not list) is kept with the change.
    for (const advised of this.advised.get(n) ?? []) this.advise(rec, advised, rec.inputs.length - 1);
    this.advised.delete(n);
    if (known === undefined) this.recorded.push(rec);
    return rec;
  }

  /** One change of an operation, with who made it, its lane, its provenance and what it cites; and the reality the call names, where it names one (none: the store stamps the scene's). */
  private push(rec: Recorded, lane: Lane, prov: Provenance, change: Pick<ChangeInput, "op" | "value">): void {
    rec.inputs.push(this.inputs.length);
    const reality = this.call.reality;
    this.inputs.push({ lane, op: change.op, value: change.value, by: this.call.agent.definition, handle: this.call.agent.id, standing: prov.standing, precision: prov.precision, source: prov.source?.from ?? null, cite: citeOf(prov), job: this.call.agent.job ?? null, ...(reality !== undefined ? { reality } : {}) });
  }

  /** A seed for a span's draws (`runStanding`, `runStep`), without the call id so time passed in pieces matches time passed whole; in a trial, uses the trial's own seed. */
  spanSeed(): string {
    if (this.trialSeed !== undefined) return this.trialSeed.seed;
    return hashParts("rpe.iface.span", this.base.turn?.id ?? this.call.agent.job ?? this.call.scope.session);
  }

  /** A seed for what an operation draws (a made thing's id, a level-up's dice): in a trial, from the trial's seed and call index; else the turn (a call of no turn: its job, else its session), the call and the operation. */
  seed(n: number): string {
    if (this.trialSeed !== undefined) return hashParts("rpe.trial", this.trialSeed.seed, String(this.trialSeed.callIndex), String(n));
    return hashParts("rpe.iface", this.base.turn?.id ?? this.call.agent.job ?? this.call.scope.session, this.call.callId, String(n));
  }
}

/** What recording a draft came to. */
export interface Committed {
  rows: ChangeRow[];
  /** The state after it, in the reality the draft was worked out in (`realityState`): `whole` itself where that is the scene's. */
  state: StoreState;
  /** The state after it as the store folded it, the scene's reality at its top. */
  whole: StoreState;
}

/** What working a call out inside its write came to: what the work gave, and what was recorded (null when it gave nothing to record, or the scope could not take it: `gone`). */
export interface Worked<T> {
  out: T;
  done: Committed | null;
  /** Why the write was not recorded when its scope could not take it: its turn's staged changes were dropped, its job has ended, or its turn was joined to another. */
  gone?: Unreadable;
}

/**
 * Works a call out and records it in one write through the queue, which runs one write at a time.
 * `work` runs inside the write, so it reads the state as it stands then: a call made at the same
 * time as another of the turn is worked out on what the other left, never on the state both read
 * before either was recorded. The draft it gives is recorded on that same state; none records nothing.
 * It goes where the store's one write target says (`writeTarget`, R-73): a call of a turn to the turn, a job's to the turn that
 * started it with the job, a call of no turn (a job he started, a Talk) to his own changes of the chat, never refused for that.
 * A turn dropped, a job ended or a turn joined to another by the time it records is told (`gone`), never thrown.
 */
export async function commit<T>(call: Call, work: () => Promise<{ out: T; draft: Draft | null }> | { out: T; draft: Draft | null }): Promise<Worked<T>> {
  const { store, writes } = call.deps;
  return writes.run(async (db): Promise<Worked<T>> => {
    const { out, draft } = await work();
    if (draft === null) return { out, done: null };
    const turn = draft.base.turn;
    const job = call.agent.job ?? null;
    const chat = call.scope.chat;
    // What the call is answered with is read in the reality it worked in, wherever the scene stands once it is recorded.
    const done = (rows: ChangeRow[], whole: StoreState): Committed => ({ rows, state: realityState(whole, draft.base.reality) ?? whole, whole });
    try {
      if (draft.inputs.length === 0) return { out, done: done([], (turn === null ? await store.headFor(chat, job) : await store.stateFor(turn.id, job)).state) };
      const { changes, state } = await store.record(await store.writeTarget({ chat, turn: turn?.id ?? null, job }), draft.inputs);
      await call.keepChanges?.(db, changes.map((row) => row.id));
      return { out, done: done(changes, state) };
    } catch (error) {
      if (error instanceof JoinedTurnError) return { out, done: null, gone: { missing: "joined", id: error.turn, into: error.joined } };
      if (!(error instanceof StoreInputError)) throw error;
      // What the store refuses for what is no longer there: a turn dropped with its staged changes, a job that has ended, or the chat itself.
      if (turn !== null && (await store.turn(turn.id))?.status === "dropped") return { out, done: null, gone: { missing: "gone", id: turn.id, what: "turn" } };
      if (job !== null) return { out, done: null, gone: { missing: "gone", id: job, what: "job" } };
      if ((await store.chat(chat)) === null) return { out, done: null, gone: { missing: "chat", id: chat, exist: (await store.chats()).slice(-call.settings.nearMatches).map((c) => c.id) } };
      throw error;
    }
  }, call.tool, undefined, `${call.scope.user}:${call.scope.chat}`);
}

// ---------------------------------------------------------------- what changed

/** A value as an answer shows it: a string as it is, a list of plain values joined, anything else as JSON. */
function shown(v: JsonValue | undefined): JsonValue {
  if (v === undefined) return null;
  if (Array.isArray(v) && v.every((x) => x === null || typeof x !== "object")) return v.map((x) => String(x)).join(", ");
  return v;
}

/** Every entity id an event names, wherever it names it. */
function idsIn(value: unknown, entities: Readonly<Record<string, unknown>>, out: Set<string>): void {
  if (typeof value === "string") {
    if (Object.hasOwn(entities, value)) out.add(value);
  } else if (Array.isArray(value)) for (const v of value) idsIn(v, entities, out);
  else if (isRecord(value)) for (const [k, v] of Object.entries(value)) if (k !== "type" && k !== "group") idsIn(v, entities, out);
}

/** An entity's relations, by type, each as the names it points at. */
function relationsOf(e: EntityState, name: (id: string) => string): Record<string, string> {
  const by: Record<string, string[]> = {};
  for (const r of e.relations) (by[r.type] ??= []).push(name(r.to));
  return Object.fromEntries(Object.entries(by).map(([type, names]) => [type, names.sort().join(", ")]));
}

/**
 * What a thing is, as a diff compares it: its name, tier and life, its fields, its relations, its account's balance, and what the
 * packs keep apart from its fields: an account's status, the fight it is in, how it follows its routine, its classes and tags.
 */
function aspects(id: string, state: WorldState, doc: WorldDoc, name: (id: string) => string): Record<string, JsonValue> {
  const e = own(state.entities, id);
  if (!e) return {};
  const out: Record<string, JsonValue> = { name: e.name, tier: e.tier };
  if (e.life !== undefined) out.life = e.life;
  for (const [k, v] of Object.entries(e.fields)) out[k] = shown(v);
  for (const [k, v] of Object.entries(relationsOf(e, name))) out[`${k}`] = v;
  const posted = state.accounts[id];
  if (posted !== undefined) out.balance = formatMoney(posted, doc.currency);
  if (e.kind === "account") out.status = statusOf(state, id);
  const fight = fightsOf(state).find((f) => fighterOf(f, id) !== undefined);
  if (fight !== undefined) out.fight = `${fight.id} (${String(fighterOf(fight, id)?.side)})`;
  const follows = followOf({ world: doc, state }, id).chat;
  if (follows !== null) out.routine = JSON.stringify(follows);
  if (e.class !== undefined) out.class = Object.entries(e.class).map(([facet, values]) => `${facet}: ${values.join(", ")}`).join("; ");
  if (e.tags !== undefined) out.tags = e.tags.join(", ");
  return out;
}

/** What a place is, as a diff compares it: its name, the place it is in, and its fields. */
function placeAspects(def: PlaceDef | undefined, name: (id: string) => string): Record<string, JsonValue> {
  if (!def) return {};
  const out: Record<string, JsonValue> = { name: def.name };
  if (def.parent !== undefined) out.in = name(def.parent);
  for (const [k, v] of Object.entries(def.fields)) out[k] = shown(v);
  return out;
}

/** What changed of one thing or place, by the keys that differ: null when none does. */
function diffEntry(at: string, name: string, was: Record<string, JsonValue>, now: Record<string, JsonValue>, isNew: boolean): JsonObject | null {
  const keys = [...new Set([...Object.keys(was), ...Object.keys(now)])].filter((k) => JSON.stringify(was[k] ?? null) !== JSON.stringify(now[k] ?? null));
  if (keys.length === 0) return null;
  const entry: JsonObject = { at, name };
  if (isNew) entry.new = true;
  else entry.was = Object.fromEntries(keys.map((k) => [k, was[k] ?? null]));
  entry.now = Object.fromEntries(keys.map((k) => [k, now[k] ?? null]));
  return entry;
}

/**
 * What the call changed, from the state it started on to the state recorded: each touched thing
 * with the keys that changed, as they were and as they are now; each place made or changed in the
 * world as the chat plays it; the clock (on one nobody has set, each time as how long it is from now,
 * in the answers' `lines`); quests' stages; the horizon.
 */
export function changedBetween(before: StoreState, after: StoreState, doc: WorldDoc, events: readonly JsonValue[], lines: Lines, env: Pick<FoldEnv, "areas">): JsonObject[] {
  const out: JsonObject[] = [];
  const ids = new Set<string>();
  for (const ev of events) {
    idsIn(ev, before.world.entities, ids);
    idsIn(ev, after.world.entities, ids);
  }
  const placesBefore = playedWorld(doc, before.world).places;
  const placesAfter = playedWorld(doc, after.world).places;
  const name = (id: string): string => own(after.world.entities, id)?.name ?? own(before.world.entities, id)?.name ?? own(placesAfter, id)?.name ?? own(placesBefore, id)?.name ?? id;
  for (const id of [...ids].sort()) {
    const entry = diffEntry(`entity:${id}`, name(id), aspects(id, before.world, doc, name), aspects(id, after.world, doc, name), own(before.world.entities, id) === undefined);
    if (entry) out.push(entry);
  }
  for (const id of [...new Set([...Object.keys(placesBefore), ...Object.keys(placesAfter)])].sort()) {
    // A place neither the draft nor play touched is the same object in both.
    if (own(placesBefore, id) === own(placesAfter, id)) continue;
    const entry = diffEntry(`place:${id}`, name(id), placeAspects(own(placesBefore, id), name), placeAspects(own(placesAfter, id), name), own(placesBefore, id) === undefined);
    if (entry) out.push(entry);
  }
  if (before.world.clock !== after.world.clock) {
    const cal = calendarOf(doc);
    const time = (clock: number): string => (clockRecorded(after) ? formatClock(cal, clock) : fromNow(lines, clock - after.world.clock));
    out.push({ at: "world", name: doc.name, was: { time: time(before.world.clock) }, now: { time: time(after.world.clock) } });
  }
  for (const [track, t] of Object.entries(after.world.tracks)) {
    const was = own(before.world.tracks, track)?.stage ?? own(doc.tracks, track)?.start;
    if (was === t.stage) continue;
    const def = own(doc.tracks, track);
    const label = (stage: string | undefined): JsonValue => (stage === undefined ? null : (own(def?.stages ?? {}, stage)?.label ?? stage));
    out.push({ at: `track:${track}`, name: def?.label ?? track, was: { stage: label(was) }, now: { stage: label(t.stage) } });
  }
  const was = horizonOf(env, before);
  const now = horizonOf(env, after);
  if (JSON.stringify(was) !== JSON.stringify(now)) out.push({ at: "horizon", was: { list: was.map((h) => h.at) }, now: { list: now.map((h) => h.at) } });
  return out;
}

/** The tree refs an answer shows as they now stand: each touched thing and place. */
export function touchedRefs(changed: readonly JsonObject[]): string[] {
  return changed.flatMap((c) => (typeof c.at === "string" && (c.at.startsWith("entity:") || c.at.startsWith("place:")) ? [c.at] : []));
}

/** Every text a call sent, wherever in its arguments, trimmed; a list of plain values also as an answer shows one (`shown`). */
function textsSent(value: JsonValue, out: Set<string>): void {
  if (typeof value === "string") out.add(value.trim());
  else if (Array.isArray(value)) {
    for (const v of value) textsSent(v, out);
    if (value.length > 0 && value.every((x) => x === null || typeof x !== "object")) out.add(value.map((x) => String(x)).join(", "));
  } else if (isRecord(value)) for (const v of Object.values(value)) textsSent(v as JsonValue, out);
}

/**
 * What changed as a receipt says it (plan §5.2): every thing that changed, with the values the engine made of the call. A value that
 * is a text the call itself sent is not said again, nor what stood there before it: its key is named in `as_sent`, so the thing still
 * says all that changed of it.
 */
function unsaid(changed: readonly JsonObject[], sent: readonly JsonValue[]): JsonObject[] {
  const texts = new Set<string>();
  for (const value of sent) textsSent(value, texts);
  return changed.map((entry) => {
    const { was, now, ...rest } = entry;
    if (!isRecord(now)) return entry;
    const given = Object.keys(now).filter((k) => {
      const v = now[k];
      return typeof v === "string" && texts.has(v.trim());
    });
    if (given.length === 0) return entry;
    const others = (from: Record<string, unknown>): JsonObject => Object.fromEntries(Object.entries(from).flatMap(([k, v]) => (given.includes(k) ? [] : [[k, v as JsonValue]])));
    const before = isRecord(was) ? others(was) : {};
    const after = others(now);
    return { ...rest, ...(Object.keys(before).length > 0 ? { was: before } : {}), ...(Object.keys(after).length > 0 ? { now: after } : {}), as_sent: given };
  });
}

/**
 * The answer to a draft recorded: each operation with its lane and provenance, what changed, how it now stands, and what did not apply.
 * A turn joined to another after the write was recorded still says what it recorded; in place of how things now stand it says the fact
 * (`turn_joined`), since nothing reads the turn it was joined to here. Its receipt (plan §5.2) is each operation with whether it applied,
 * what it made, the ids of its changes and what it adds to its entry (`extra.short` where the operation names what a receipt holds of
 * that), then every thing that changed, without the texts the call itself sent (`extra.sent`, its operations' arguments). How each
 * thing now stands, and the lane and provenance the call sent, are the whole answer's.
 */
export interface AnswerDraftExtra {
  operations?: JsonObject[];
  added?: ReadonlyMap<number, JsonObject>;
  short?: ReadonlyMap<number, JsonObject>;
  sent?: readonly JsonValue[];
  useViewIn?: boolean;
  /** Pre-resolved post-commit tree view (e.g. resolved off-thread by `answerDraftOffThread`). */
  view?: TreeView | null;
  /** Pre-captured joined-turn error when the post-commit view could not be read. */
  joined?: JoinedTurnError;
}

export async function answerDraft(draft: Draft, done: Committed, reply: Reply, extra: AnswerDraftExtra = {}): Promise<Reply> {
  const store = draft.call.deps.store;
  let view: TreeView | null = null;
  if (extra.joined !== undefined) {
    reply.line("turn_joined", { id: extra.joined.turn, into: extra.joined.joined });
  } else if (extra.view !== undefined) {
    view = extra.view;
  } else {
    try {
      const turn = draft.base.turn;
      const job = draft.call.agent.job ?? null;
      // A call in a trial or a reality the scene is not in reads how things now stand in its own state.
      if (extra.useViewIn === true || done.state !== done.whole) view = store.viewIn(done.state);
      else view = turn === null ? await store.viewHeadFor(draft.call.scope.chat, job) : await store.viewFor(turn.id, job);
    } catch (error) {
      if (!(error instanceof JoinedTurnError)) throw error;
      reply.line("turn_joined", { id: error.turn, into: error.joined });
    }
  }
  const changed = changedBetween(draft.base.state, done.state, draft.base.doc, draft.inputs.map((i) => i.value), draft.base.lines, draft.call.deps.env);
  const operations: JsonObject[] = [...(extra.operations ?? [])];
  const receipt: JsonObject[] = [...(extra.operations ?? [])];
  for (const rec of draft.recorded) {
    const rows = rec.inputs.map((i) => done.rows[i]).filter((r): r is ChangeRow => r !== undefined);
    // An operation that recorded nothing did not apply.
    const applied = rows.length > 0 && rows.every((r) => r.applied);
    const entry: JsonObject = { n: rec.n, op: rec.op, lane: rec.lane, applied, ...provenanceData(rec.prov) };
    const short: JsonObject = { n: rec.n, op: rec.op, applied };
    if (rec.made !== undefined) entry.made = short.made = rec.made;
    Object.assign(entry, extra.added?.get(rec.n) ?? {});
    Object.assign(short, extra.short?.get(rec.n) ?? extra.added?.get(rec.n) ?? {});
    if (rows.length > 0) entry.changes = short.changes = rows.map((r) => r.id);
    operations.push(entry);
    receipt.push(short);
    for (const r of rows) {
      for (const rep of r.reports) {
        // The store's own codes are said by their own lines (`store_<code>`), with their values; a
        // code of today's engine's checks says why the change did not apply.
        const line = `store_${rep.code}`;
        if (reply.says(line)) reply.report(line, { n: rec.n, op: rec.op, ...(rep.values ?? {}) });
        else if (!r.applied) reply.report("not_applied", { n: rec.n, op: rec.op, code: rep.code });
      }
    }
  }
  operations.sort((a, b) => Number(a.n) - Number(b.n));
  receipt.sort((a, b) => Number(a.n) - Number(b.n));
  // A world's quest whose way on this call made hold (an action's outcome that set a flag its stage reads): nothing moves it but an
  // agent's call (plan §8.3), so the answer says so, with the call that moves it, and a stage that now fails by its own condition the same.
  const env = draft.call.deps.env;
  const after = env.worlds(done.state.world.revision);
  if (after !== undefined) {
    const now = { state: done.state.world, ctx: env.registry.context(after, done.state.world) };
    for (const opened of waysOpened(env.registry, { state: draft.base.state.world, ctx: draft.base.ctx }, now)) reply.line("quest_way_on", wayOnFields(opened.def, opened.track, opened.way));
  }
  const now =
    view === null
      ? []
      : touchedRefs(changed).flatMap((ref) => {
          const node = view.node(ref);
          return node ? [{ ref: node.ref, name: node.name, what: node.what, reflection: node.reflection, values: node.values.map((v) => ({ key: v.key, value: v.value, ...(v.from !== undefined ? { from: v.from } : {}) })) } as unknown as JsonObject] : [];
        });
  reply.data({ operations, changed, now }).receipt({ operations: receipt, changed: unsaid(changed, extra.sent ?? []) });
  reply.details = { ...reply.details, changes: done.rows.map((r) => r.id) };
  return reply;
}

/**
 * Like `answerDraft`, resolving the post-commit `TreeView` off RPE's main thread via `deps.offThread`
 * when `extra.useViewIn !== true && done.state === done.whole` so large turn nodes never trigger a
 * synchronous main-thread fold after `commit`.
 */
export async function answerDraftOffThread(draft: Draft, done: Committed, reply: Reply, extra: Omit<AnswerDraftExtra, "view" | "joined"> = {}): Promise<Reply> {
  if (extra.useViewIn === true || done.state !== done.whole) {
    return answerDraft(draft, done, reply, extra);
  }
  const store = draft.call.deps.store;
  const turn = draft.base.turn;
  const job = draft.call.agent.job ?? null;
  let view: TreeView | null = null;
  let joined: JoinedTurnError | undefined;
  try {
    view = turn === null ? await store.viewHeadFor(draft.call.scope.chat, job) : await store.viewFor(turn.id, job);
  } catch (error) {
    if (!(error instanceof JoinedTurnError)) throw error;
    joined = error;
  }
  return answerDraft(draft, done, reply, { ...extra, ...(joined !== undefined ? { joined } : { view }) });
}
