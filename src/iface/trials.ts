// Trials (`4.01.md` §8.3, `4.01-means.md` §4.1 & §4.8, task 4.65): dry-running any world-writing
// tool with `trial: true`, executing calls in a store-backed named trial with `trial: "<name>"`,
// and the `trial` tool (`open`, `keep` with optional `until`, `drop`, `list`). A named trial keeps
// its working copy, deterministic seed, ordered call log, changes, and recorded draws in SQLite so
// it survives restarts; `keep` with `until` re-runs the trial's calls up to the target hour on the
// trial's seed from the turn's staged state; keeping a table's trial never writes the turn's clock;
// and an off-stage run opens no trial and never passes the clock.

import type { AgentRef } from "../shared/host-contracts";
import type { JsonObject, JsonValue } from "rp-harness/contracts";
import { hashParts } from "../shared/hash";
import { isRecord } from "../shared/json";
import { formatMoney, type WorldDoc } from "../shared/world";
import { calendarOf, formatStamp, placeOffset } from "../engine/calendar";
import { ENGINE_EVENTS } from "../engine/engine-pack";
import { placeOfEntity } from "../engine/scope";
import { shownClock } from "../engine/time";
import { FINANCE_EVENTS } from "../shared/finance";
import { prepareBases } from "../places/prepare";
import { clockRecorded } from "../store/blank";
import { applyChecked, type FoldEnv, type Item, type Outcome } from "../store/fold";
import type { TrialAgentRef, TrialCallRecord, TrialDraw, TrialRow } from "../store/trials";
import type { ChangeInput, ChangeRow, StoreState } from "../store/types";
import { attempt, type Asked, readCall, readOperation, refusal } from "./apply";
import { readingOrOffThread, unreadable } from "./fixed";
import { type Call, Reply, TEXT, type ToolSpec, YES_NO } from "./kit";
import { type Unread, WRITE_OPS_BY_NAME } from "./ops";
import { prepareStage } from "./ops-stage";
import { reviewHead } from "./ops-things";
import { clockText, timeFrom } from "./ops-time";
import { foldInputsOnto, Reading, saysUnreadable } from "./reading";
import { realityState } from "./reality";
import { textOf } from "./texts";
import { answerDraft, changedBetween, type Committed } from "./writing";

/** The session owner key of a trial: standing sessions use `agent.key` across pieces; non-standing agents use `agent.id`. */
export function trialOwnerOf(agent: AgentRef): string {
  return agent.key !== undefined && agent.key !== "" ? agent.key : agent.id;
}

/** Human-readable owner label recorded on the turn ledger. */
export function trialWhoOf(agent: AgentRef): string {
  if (agent.key !== undefined && agent.key !== "") return agent.key;
  return agent.definition !== "" ? agent.definition : agent.id;
}

/** Formats a clock reading for the turn ledger (`setBeatHour`), using `clockText` when the clock is recorded and an exact ISO stamp otherwise. */
export function recordedHourText(reading: Reading, clock: number, state: StoreState): string {
  if (clockRecorded(state)) return clockText({ reading }, clock, state);
  const world = reading.world;
  return formatStamp(calendarOf(world), clock, placeOffset(world, clock, placeOfEntity(state.world, world.pov)));
}

/** Parses an hour string in either `timeFrom` syntax (`YYYY-MM-DD HH:MM`, `14:00`, `two hours`) or `formatClock` syntax (`Fri 16 Oct 2026, 2:00 PM`). */
function parseHourText(reading: Reading, said: string): number | null {
  const direct = timeFrom(reading, reading.state.world, said);
  if (direct !== null) return direct;
  const world = reading.world;
  const place = placeOfEntity(reading.state.world, world.pov);
  return shownClock(calendarOf(world), said, (at) => placeOffset(world, at, place));
}

/** Strips an `AgentRef` to the plain JSON fields persisted in `TrialCallRecord`. */
function stripAgent(agent: AgentRef): TrialAgentRef {
  return {
    id: agent.id,
    definition: agent.definition,
    ...(agent.parent !== undefined ? { parent: agent.parent } : {}),
    ...(agent.job !== undefined ? { job: agent.job } : {}),
    ...(agent.plays !== undefined ? { plays: agent.plays } : {}),
    ...(agent.key !== undefined ? { key: agent.key } : {}),
  };
}

/** Whether the calling run/job is an off-stage table/job (which opens no trial and never passes the clock). */
export async function isOffstageCall(call: Call): Promise<boolean> {
  if (call.deps.isOffstage !== undefined) {
    const res = await call.deps.isOffstage({
      user: call.scope.user,
      chat: call.scope.chat,
      ...(call.scope.turn !== undefined ? { turn: call.scope.turn } : {}),
      ...(call.agent.job !== undefined ? { job: call.agent.job } : {}),
      agent: call.agent,
    });
    if (res) return true;
  }
  if (call.agent.job !== undefined) {
    const purpose = await call.deps.store.jobPurpose(call.agent.job);
    if (purpose === "offscreen" || purpose === "offstage") return true;
  }
  return false;
}

/** Folds `changes` onto a cloned `base` without touching SQLite, returning both the folded state and per-change outcomes. */
export function foldTrialInputs(env: FoldEnv, base: StoreState, changes: readonly ChangeInput[], turnId: string): { state: StoreState; outcomes: Outcome[] } {
  const cloned = structuredClone(base);
  if (changes.length === 0) return { state: cloned, outcomes: [] };
  const items: Item[] = changes.map((c, i) => ({
    op: c.op,
    value: structuredClone(c.value),
    turn: turnId,
    n: 0,
    by: c.by ?? null,
    cite: c.cite ?? null,
    change: -(i + 1),
    precision: c.precision ?? null,
    standing: c.standing ?? null,
    source: c.source ?? null,
    reality: c.reality ?? null,
  }));
  const outcomes = applyChecked(env, cloned, items, new Set());
  return { state: cloned, outcomes };
}

/** Extracts chance draws/rolls from `ChangeInput[]` for ledger reporting whether a trial is kept or dropped. */
export function extractDraws(changes: readonly ChangeInput[], doc: WorldDoc): TrialDraw[] {
  const out: TrialDraw[] = [];
  for (const c of changes) {
    const val = isRecord(c.value) ? c.value : null;
    const data = val && isRecord(val.data) ? val.data : null;
    if (c.op === ENGINE_EVENTS.check && data !== null) {
      const actor = typeof data.actor === "string" ? data.actor : "";
      const check = typeof data.check === "string" && data.check !== "" ? data.check : typeof data.notation === "string" ? data.notation : "roll";
      const purpose = typeof data.for === "string" && data.for !== "" ? ` (${data.for})` : "";
      const total = data.total !== undefined ? String(data.total) : "";
      const outcome = typeof data.outcome === "string" ? ` (${data.outcome})` : "";
      out.push({ op: "check", what: `${actor ? `${actor}: ` : ""}${check}${purpose}`, result: `${total}${outcome}`.trim() });
    } else if (c.op.startsWith("d20.") && data !== null) {
      const who = typeof data.who === "string" ? data.who : "";
      const kind = typeof data.skill === "string" ? data.skill : typeof data.save === "string" ? data.save : c.op;
      const total = data.total !== undefined ? String(data.total) : "";
      const outcome = typeof data.outcome === "string" ? ` (${data.outcome})` : "";
      out.push({ op: c.op, what: `${who ? `${who}: ` : ""}${kind}`, result: `${total}${outcome}`.trim() });
    } else if (c.op === "economy.quote" && data !== null) {
      const asset = typeof data.asset === "string" ? data.asset : "";
      const price = data.price !== undefined ? String(data.price) : "";
      out.push({ op: "economy.quote", what: asset, result: price });
    } else if (c.op === FINANCE_EVENTS.txn && data !== null && (data.category === "sales" || typeof data.flow === "string")) {
      const lines = Array.isArray(data.lines) ? data.lines : [];
      const first = isRecord(lines[0]) && typeof lines[0].amount === "number" ? lines[0].amount : null;
      if (first !== null && (data.category === "sales" || (typeof data.flow === "string" && data.flow !== ""))) {
        const memo = typeof data.memo === "string" && data.memo !== "" ? data.memo : String(data.flow ?? "flow");
        const at = typeof data.at === "number" ? String(data.at) : undefined;
        out.push({ op: FINANCE_EVENTS.txn, what: memo, result: formatMoney(Math.abs(first), doc.currency), ...(at !== undefined ? { at } : {}) });
      }
    } else if (c.op === "set" && val !== null && val.field === "weather" && typeof val.entity === "string") {
      out.push({ op: "weather", what: val.entity, result: String(val.value ?? "") });
    }
  }
  return out;
}

/** Builds synthetic `ChangeRow`s for `answerDraft` during dry-run or named-trial execution (nothing persisted to `change`). */
function syntheticRows(inputs: readonly ChangeInput[], outcomes: readonly Outcome[], turnId: string, chat: string): ChangeRow[] {
  return inputs.map((c, i) => ({
    id: -(i + 1),
    turn: turnId,
    chat,
    ord: i,
    lane: c.lane,
    op: c.op,
    value: c.value,
    by: c.by ?? null,
    handle: c.handle ?? null,
    standing: c.standing ?? null,
    precision: c.precision ?? null,
    source: c.source ?? null,
    cite: c.cite ?? null,
    job: c.job ?? null,
    reality: c.reality ?? "",
    applied: outcomes[i]?.applied ?? true,
    reports: outcomes[i]?.reports ?? [],
    told: null,
    created: 0,
  }));
}

/**
 * Executes a world-writing tool's operations in a dry-run (`call.trial === true`) or inside an open
 * named trial (`typeof call.trial === "string"`). Nothing is staged onto the turn's `change` table.
 */
export async function runInTrial(
  call: Call,
  asked: readonly Asked[],
  rawTool: string,
  rawArgs: JsonObject,
  explain?: (reply: Reply, unread: Unread, reading: Reading) => void,
): Promise<Reply> {
  if (call.trial === true) {
    // Dry run: answer what would happen against the turn's current staged state and keep nothing.
    const first = call.reply();
    const base = await readingOrOffThread({ ...call, trial: undefined, wakingWindow: undefined }, first);
    if (base === null) return first;
    await prepareBases(call, asked);
    const beatHours = await prepareStage(call, asked);
    const runCall = beatHours !== undefined ? { ...call, beatHours } : call;
    if (asked.some((a) => a.def.name === "merge")) base.reviewHeadValue = await reviewHead(runCall, base.turn);
    const run = attempt(runCall, base, asked, new Set());
    if (run.unread) return refusal(call, run, explain);
    const turnId = base.turn?.id ?? "";
    const { state: wholeAfter, outcomes } = foldTrialInputs(call.deps.env, base.whole, run.draft.inputs, turnId);
    const stateAfter = realityState(wholeAfter, base.reality) ?? wholeAfter;
    const done: Committed = { rows: syntheticRows(run.draft.inputs, outcomes, turnId, call.scope.chat), state: stateAfter, whole: wholeAfter };
    const reply = run.reply;
    for (const a of asked) reply.line("trial_dry", { n: a.n, op: a.def.name });
    const added = new Map<number, JsonObject>();
    const short = new Map<number, JsonObject>();
    for (const [n, after] of run.afters) {
      added.set(n, after.add(done.state));
      if (after.receipt !== undefined) short.set(n, after.receipt(done.state));
    }
    return answerDraft(run.draft, done, reply, { added, short, sent: asked.map((a) => a.args), useViewIn: true });
  }

  // Named trial: must belong to the caller session and be open on this turn.
  const trialName = typeof call.trial === "string" ? call.trial.trim() : "";
  const first = call.reply();
  const baseCheck = await readingOrOffThread({ ...call, trial: undefined, wakingWindow: undefined }, first);
  if (baseCheck === null) return first;
  const turn = baseCheck.turn;
  if (turn === null) return call.reply().line("trial_none", { name: trialName, trials: "" }).fail();
  const owner = trialOwnerOf(call.agent);
  const existing = await call.deps.store.trials.openByName(turn.id, trialName);
  if (existing === null || existing.owner !== owner) {
    const mine = (await call.deps.store.trials.openOfOwner(turn.id, owner)).map((t) => t.name);
    return call.reply().line("trial_none", { name: trialName, trials: textOf(mine) }).fail();
  }
  await prepareBases(call, asked);
  const beatHours = await prepareStage(call, asked);
  const trialCall = beatHours !== undefined ? { ...call, beatHours } : call;

  const worked = await call.deps.writes.run(async (): Promise<{ kind: "none"; mine: string[] } | { kind: "unreadable"; why: import("./reading").Unreadable } | { kind: "refused"; reply: Reply } | { kind: "ok"; reply: Reply; spots: { kind: "beat" | "table"; key: string; spot: string; beat?: string }[] }> => {
    const cur = await call.deps.store.trials.openByName(turn.id, trialName);
    if (cur === null || cur.owner !== owner) {
      return { kind: "none", mine: (await call.deps.store.trials.openOfOwner(turn.id, owner)).map((t) => t.name) };
    }
    const trialWhole = foldInputsOnto(call.deps.env, cur.baseState, cur.changes, turn.id);
    const trialReading = Reading.overState({ ...trialCall, trial: undefined }, trialWhole, turn, true);
    if (!(trialReading instanceof Reading)) return { kind: "unreadable", why: trialReading };
    const callIndex = cur.calls.length;
    const clockBefore = trialReading.state.world.clock;
    const run = attempt(trialCall, trialReading, asked, new Set(), { seed: cur.seed, callIndex });
    if (run.unread) return { kind: "refused", reply: refusal(trialCall, run, explain) };
    const { state: wholeAfter, outcomes } = foldTrialInputs(call.deps.env, trialWhole, run.draft.inputs, turn.id);
    const stateAfter = realityState(wholeAfter, trialReading.reality) ?? wholeAfter;
    const clockAfter = stateAfter.world.clock;
    const draws = mergeDraws(run.draft.draws, extractDraws(run.draft.inputs, trialReading.doc));
    const now = call.deps.now?.() ?? Date.now();
    const record: TrialCallRecord = {
      index: callIndex,
      tool: rawTool,
      args: structuredClone(rawArgs),
      ...(call.reality !== undefined ? { reality: call.reality } : {}),
      agent: stripAgent(call.agent),
      clockBefore,
      clockAfter,
    };
    await call.deps.store.trials.appendCall(cur.id, record, run.draft.inputs, draws, now);
    const done: Committed = { rows: syntheticRows(run.draft.inputs, outcomes, turn.id, call.scope.chat), state: stateAfter, whole: wholeAfter };
    accepted(call.deps, cur, "rehearse", [], { call: callIndex, clock: clockAfter,
      rows: done.rows.filter((_, i) => outcomes[i]?.applied === true) });
    const reply = run.reply;
    for (const a of asked) reply.line("trial_in", { n: a.n, op: a.def.name, name: trialName });
    const added = new Map<number, JsonObject>();
    const short = new Map<number, JsonObject>();
    for (const [n, after] of run.afters) {
      added.set(n, after.add(done.state));
      if (after.receipt !== undefined) short.set(n, after.receipt(done.state));
    }
    return { kind: "ok", reply: await answerDraft(run.draft, done, reply, { added, short, sent: asked.map((a) => a.args), useViewIn: true }), spots: run.draft.stagedSpots };
  }, `trial:${trialName}`);

  if (worked.kind === "none") return call.reply().line("trial_none", { name: trialName, trials: textOf(worked.mine) }).fail();
  if (worked.kind === "unreadable") return unreadable(call, worked.why);
  if (worked.kind === "ok" && worked.spots.length > 0 && call.deps.recordSpot !== undefined) {
    for (const s of worked.spots) await call.deps.recordSpot(call.scope.user, turn.id, s.kind, s.key, s.spot, s.beat ?? null);
  }
  return worked.reply;
}

// §5.5. The host may capture this exact transition in the same transaction.
export interface TrialTransition {
  trial: Pick<TrialRow, "id" | "user" | "chat" | "turn" | "beat" | "atClock">;
  action: "open" | "drop" | "keep" | "keepUntil" | "rehearse";
  changes: readonly number[];
  rehearsal?: { call: number; clock: number; rows: readonly ChangeRow[] };
}

export interface TrialProducer {
  recordTrial?(source: TrialTransition): undefined;
}

function accepted(deps: Call["deps"] & TrialProducer, trial: TrialRow, action: TrialTransition["action"],
  changes: readonly number[] = [], rehearsal?: TrialTransition["rehearsal"]) {
  const { id, user, chat, turn, beat, atClock } = trial;
  deps.recordTrial?.({ trial: { id, user, chat, turn, beat, atClock }, action, changes, rehearsal });
}

// ---------------------------------------------------------------- conflict detection & clock filtering

interface KeepConflict {
  what: string;
  staged: string;
  kept: string;
}

function formatConflictValue(v: JsonValue | undefined): string {
  if (v === undefined || v === null) return "none";
  return typeof v === "string" ? v : JSON.stringify(v);
}

/**
 * Finds every value that BOTH the turn's staged state (since the trial opened) AND the trial itself
 * changed to different values (`4.01-means.md` §4.1, `trial_kept_over`).
 */
function detectConflicts(
  openState: StoreState,
  stagedNow: StoreState,
  trialBaseState: StoreState,
  trialNow: StoreState,
  doc: WorldDoc,
  stagedEvents: readonly JsonValue[],
  trialEvents: readonly JsonValue[],
  call: Call,
  excludeClock: boolean,
): KeepConflict[] {
  const stagedDiff = changedBetween(openState, stagedNow, doc, stagedEvents, call.lines, call.deps.env);
  if (stagedDiff.length === 0) return [];
  const trialDiff = changedBetween(trialBaseState, trialNow, doc, trialEvents, call.lines, call.deps.env);
  const stagedByAt = new Map<string, JsonObject>();
  for (const entry of stagedDiff) {
    if (typeof entry.at === "string") stagedByAt.set(entry.at, entry);
  }
  const conflicts: KeepConflict[] = [];
  for (const entry of trialDiff) {
    const at = typeof entry.at === "string" ? entry.at : "";
    if (at === "" || (excludeClock && at === "world")) continue;
    const stagedEntry = stagedByAt.get(at);
    if (stagedEntry === undefined) continue;
    const stagedNowVals = isRecord(stagedEntry.now) ? stagedEntry.now : {};
    const trialNowVals = isRecord(entry.now) ? entry.now : {};
    const label = typeof entry.name === "string" && entry.name !== "" ? entry.name : at;
    for (const [k, keptVal] of Object.entries(trialNowVals)) {
      if (!Object.hasOwn(stagedNowVals, k)) continue;
      const stagedVal = stagedNowVals[k];
      if (JSON.stringify(stagedVal) !== JSON.stringify(keptVal)) {
        conflicts.push({ what: `${label}.${k}`, staged: formatConflictValue(stagedVal), kept: formatConflictValue(keptVal) });
      }
    }
  }
  return conflicts;
}

/** Removes clock-moving changes when keeping a table's trial (`4.01-means.md` §4.1 & §4.8: keeping a table's trial never writes the clock). */
function stripClockChanges(changes: readonly ChangeInput[]): ChangeInput[] {
  return changes.filter((c) => c.op !== "clock" && c.op !== ENGINE_EVENTS.rewind);
}

/** Strips time-target fields from a `pass_time` operation object so an exact `_untilClock` target can replace them cleanly. */
function stripTimeTargets(op: JsonObject): JsonObject {
  const out: JsonObject = {};
  for (const [k, v] of Object.entries(op)) {
    if (k === "minutes" || k === "seconds" || k === "rounds" || k === "for" || k === "until" || k === "target" || k === "_untilClock") continue;
    out[k] = v;
  }
  return out;
}

/** Extracts any `beat` strings named by `pass_time` operations in a call record. */
function beatsInCall(rec: TrialCallRecord): string[] {
  if (rec.tool !== "world_apply" || !Array.isArray(rec.args.operations)) return [];
  const out: string[] = [];
  for (const op of rec.args.operations) {
    if (isRecord(op) && op.op === "pass_time" && typeof op.beat === "string" && op.beat.trim() !== "") out.push(op.beat.trim());
  }
  return out;
}

/** Rebuilds `Asked[]` for a recorded trial call (either `world_apply` or any of the 54 searchable write tools). */
function askedForRecord(rec: TrialCallRecord, call: Call, argsOverride?: JsonObject): Asked[] | string {
  const args = argsOverride ?? rec.args;
  if (rec.tool === "world_apply") {
    const tmp = call.reply();
    const asked = readCall(args, call, tmp);
    if (asked === null) return "call operations could no longer be read";
    return asked;
  }
  const def = WRITE_OPS_BY_NAME.get(rec.tool);
  if (def === undefined) return `unknown tool ${rec.tool}`;
  const read = readOperation(1, def, args, call);
  if ("line" in read) return `operation ${rec.tool} could not be read (${read.line})`;
  return [read];
}

/** Merges draw lists preserving order without duplicating identical entries. */
function mergeDraws(existing: readonly TrialDraw[], added: readonly TrialDraw[]): TrialDraw[] {
  const seen = new Set(existing.map((d) => JSON.stringify(d)));
  const out = [...existing];
  for (const d of added) {
    const k = JSON.stringify(d);
    if (!seen.has(k)) {
      seen.add(k);
      out.push(d);
    }
  }
  return out;
}

/** Formats a refusal `Unread` into a short plain reason for `trial_rest_dropped`. */
function unreadSummary(call: Call, unread: Unread): string {
  const rendered = call.lines.line(unread.line, unread.fields);
  return rendered !== undefined && rendered.trim() !== "" ? rendered : unread.line;
}

/**
 * Re-runs a trial's recorded calls up to `targetClock` on `trial.seed` starting from `stagedNow`,
 * returning the changes to stage up to `targetClock` and the remaining calls past `targetClock`.
 */
function replayCallsUntil(
  call: Call,
  turn: import("../store/types").TurnRow,
  trial: TrialRow,
  stagedNow: StoreState,
  targetClock: number,
):
  | { ok: true; keptChanges: ChangeInput[]; keptDraws: TrialDraw[]; remainingCalls: TrialCallRecord[]; afterKeptWhole: StoreState; keptBeats: { beat: string; clock: number }[] }
  | { ok: false; why: string } {
  let curWhole = structuredClone(stagedNow);
  const keptChanges: ChangeInput[] = [];
  const keptDraws: TrialDraw[] = [];
  const remainingCalls: TrialCallRecord[] = [];
  const keptBeats: { beat: string; clock: number }[] = [];
  let crossed = false;

  for (const rec of trial.calls) {
    if (crossed || rec.clockBefore > targetClock) {
      crossed = true;
      remainingCalls.push(rec);
      continue;
    }
    const replayCall: Call = {
      ...call,
      tool: rec.tool,
      agent: rec.agent,
      callId: `${trial.seed}:${rec.index}`,
      ...(rec.reality !== undefined ? { reality: rec.reality } : { reality: undefined }),
      trial: undefined,
    };
    const curReading = Reading.overState(replayCall, curWhole, turn, true);
    if (!(curReading instanceof Reading)) return { ok: false, why: `state unreadable (${curReading.missing})` };

    if (rec.tool === "world_apply" && Array.isArray(rec.args.operations)) {
      const ops = rec.args.operations.filter((o): o is JsonObject => isRecord(o));
      const beforeOps: JsonObject[] = [];
      const afterOps: JsonObject[] = [];
      let simWhole = structuredClone(curWhole);

      for (const rawOp of ops) {
        if (crossed) {
          afterOps.push(rawOp);
          continue;
        }
        const simReading = Reading.overState(replayCall, simWhole, turn, true);
        if (!(simReading instanceof Reading)) return { ok: false, why: `state unreadable (${simReading.missing})` };
        const opClockBefore = simReading.state.world.clock;
        if (rawOp.op === "pass_time") {
          // Dry-run this single pass_time on `simReading` to find its exact destination clock on the current state.
          const singleAsked = askedForRecord(rec, replayCall, { operations: [rawOp] });
          if (typeof singleAsked === "string") return { ok: false, why: singleAsked };
          const probe = attempt(replayCall, simReading, singleAsked, new Set(), { seed: trial.seed, callIndex: rec.index });
          if (probe.unread) return { ok: false, why: unreadSummary(replayCall, probe.unread) };
          const opClockAfter = probe.draft.w.state.clock;

          if (opClockAfter <= targetClock) {
            beforeOps.push(rawOp);
            simWhole = foldInputsOnto(call.deps.env, simWhole, probe.draft.inputs, turn.id);
          } else if (opClockBefore < targetClock && opClockAfter > targetClock) {
            // Split this span right at `targetClock` using exact `_untilClock` targets!
            const stripped = stripTimeTargets(rawOp);
            beforeOps.push({ ...stripped, _untilClock: targetClock });
            afterOps.push({ ...stripped, _untilClock: opClockAfter });
            crossed = true;
          } else {
            // Already at or past `targetClock`: this pass_time belongs to the remainder.
            afterOps.push(rawOp);
            crossed = true;
          }
        } else {
          if (opClockBefore <= targetClock) {
            beforeOps.push(rawOp);
            const singleAsked = askedForRecord(rec, replayCall, { operations: [rawOp] });
            if (typeof singleAsked === "string") return { ok: false, why: singleAsked };
            const probe = attempt(replayCall, simReading, singleAsked, new Set(), { seed: trial.seed, callIndex: rec.index });
            if (probe.unread) return { ok: false, why: unreadSummary(replayCall, probe.unread) };
            simWhole = foldInputsOnto(call.deps.env, simWhole, probe.draft.inputs, turn.id);
          } else {
            afterOps.push(rawOp);
            crossed = true;
          }
        }
      }

      if (beforeOps.length > 0) {
        const beforeAsked = askedForRecord(rec, replayCall, { operations: beforeOps });
        if (typeof beforeAsked === "string") return { ok: false, why: beforeAsked };
        const run = attempt(replayCall, curReading, beforeAsked, new Set(), { seed: trial.seed, callIndex: rec.index });
        if (run.unread) return { ok: false, why: unreadSummary(replayCall, run.unread) };
        keptChanges.push(...run.draft.inputs);
        keptDraws.push(...mergeDraws(run.draft.draws, extractDraws(run.draft.inputs, curReading.doc)));
        curWhole = foldInputsOnto(call.deps.env, curWhole, run.draft.inputs, turn.id);
        for (const b of run.draft.beats) keptBeats.push(b);
      }

      if (afterOps.length > 0) {
        remainingCalls.push({
          ...rec,
          args: { ...rec.args, operations: afterOps },
          clockBefore: Math.max(targetClock, rec.clockBefore),
          clockAfter: rec.clockAfter,
        });
      }
    } else {
      // Single-op searchable write tool (never advances the clock).
      if (rec.clockBefore <= targetClock) {
        const asked = askedForRecord(rec, replayCall);
        if (typeof asked === "string") return { ok: false, why: asked };
        const run = attempt(replayCall, curReading, asked, new Set(), { seed: trial.seed, callIndex: rec.index });
        if (run.unread) return { ok: false, why: unreadSummary(replayCall, run.unread) };
        keptChanges.push(...run.draft.inputs);
        keptDraws.push(...mergeDraws(run.draft.draws, extractDraws(run.draft.inputs, curReading.doc)));
        curWhole = foldInputsOnto(call.deps.env, curWhole, run.draft.inputs, turn.id);
      } else {
        remainingCalls.push(rec);
      }
    }
  }

  return { ok: true, keptChanges, keptDraws, remainingCalls, afterKeptWhole: curWhole, keptBeats };
}

/** Dry-runs `calls` in order from `baseState` on `seed` to compute the trial's remaining changes and verify it still holds. */
function dryRunCalls(
  call: Call,
  turn: import("../store/types").TurnRow,
  seed: string,
  baseState: StoreState,
  calls: readonly TrialCallRecord[],
): { ok: true; changes: ChangeInput[]; draws: TrialDraw[] } | { ok: false; why: string } {
  let curWhole = structuredClone(baseState);
  const changes: ChangeInput[] = [];
  const draws: TrialDraw[] = [];
  for (const rec of calls) {
    const replayCall: Call = {
      ...call,
      tool: rec.tool,
      agent: rec.agent,
      callId: `${seed}:${rec.index}`,
      ...(rec.reality !== undefined ? { reality: rec.reality } : { reality: undefined }),
      trial: undefined,
    };
    const curReading = Reading.overState(replayCall, curWhole, turn, true);
    if (!(curReading instanceof Reading)) return { ok: false, why: `state unreadable (${curReading.missing})` };
    const asked = askedForRecord(rec, replayCall);
    if (typeof asked === "string") return { ok: false, why: asked };
    const run = attempt(replayCall, curReading, asked, new Set(), { seed, callIndex: rec.index });
    if (run.unread) return { ok: false, why: unreadSummary(replayCall, run.unread) };
    changes.push(...run.draft.inputs);
    draws.push(...mergeDraws(run.draft.draws, extractDraws(run.draft.inputs, curReading.doc)));
    curWhole = foldInputsOnto(call.deps.env, curWhole, run.draft.inputs, turn.id);
  }
  return { ok: true, changes, draws };
}

// ---------------------------------------------------------------- helpers for `trial` tool

async function detectTableTrial(call: Call, name: string, purpose: string | null): Promise<boolean> {
  if (call.wakingWindow === name) return true;
  if (call.deps.isSharedWindow !== undefined && (await call.deps.isSharedWindow(call.scope, name))) return true;
  if (name.includes("/")) return true;
  if (purpose !== null && /\btable\b/i.test(purpose)) return true;
  return false;
}

async function resolveBeatOrTime(
  call: Call,
  reading: Reading,
  said: string,
  turnId: string,
): Promise<{ clock: number; beat: string | null; label: string } | null> {
  const trimmed = said.trim();
  if (trimmed === "") return null;
  if (call.deps.beatHour !== undefined) {
    const beatHour = await call.deps.beatHour({ ...call.scope, turn: turnId }, trimmed);
    if (beatHour !== null) {
      const parsed = parseHourText(reading, beatHour);
      if (parsed !== null) return { clock: parsed, beat: trimmed, label: beatHour };
    }
  }
  const parsed = parseHourText(reading, trimmed);
  if (parsed === null) return null;
  return { clock: parsed, beat: null, label: clockText({ reading }, parsed) };
}

// ---------------------------------------------------------------- the `trial` tool

export const TRIAL: ToolSpec = {
  name: "trial",
  family: "state",
  tier: "write",
  lane: "engine",
  right: "records.world",
  dataSchema: { type: "object" },
  properties: {
    open: { type: "string", minLength: 1 },
    at: TEXT,
    for: TEXT,
    keep: { type: "string", minLength: 1 },
    until: TEXT,
    drop: { type: "string", minLength: 1 },
    list: YES_NO,
  },
  required: [],
  example: { open: "span", for: "the evening span" },
  async run(args, call) {
    const reply = call.reply();
    const openName = typeof args.open === "string" && args.open.trim() !== "" ? args.open.trim() : undefined;
    const keepName = typeof args.keep === "string" && args.keep.trim() !== "" ? args.keep.trim() : undefined;
    const dropName = typeof args.drop === "string" && args.drop.trim() !== "" ? args.drop.trim() : undefined;
    const listFlag = args.list === true;
    const actions = [openName !== undefined, keepName !== undefined, dropName !== undefined, listFlag].filter(Boolean).length;
    if (actions !== 1) return reply.line("needs_one_field", { fields: ["open", "keep", "drop", "list"] }).fail();

    const stagedReading = await readingOrOffThread({ ...call, trial: undefined, wakingWindow: undefined }, reply);
    if (stagedReading === null) return reply;
    const turn = stagedReading.turn;
    if (turn === null) return reply.line("no_turn", { id: call.scope.turn ?? "", exist: "" }).fail();
    const owner = trialOwnerOf(call.agent);
    const who = trialWhoOf(call.agent);
    const now = () => call.deps.now?.() ?? Date.now();

    // ---- list ----
    if (listFlag) {
      const open = await call.deps.store.trials.openOfOwner(turn.id, owner);
      if (open.length === 0) return reply.line("trial_list_none", {}).data({ trials: [] });
      const items = open.map((t) =>
        call.lines.line("trial_item", {
          name: t.name,
          ...(t.atLabel !== null ? { hour: t.atLabel } : {}),
          count: t.changes.length,
          one: t.changes.length === 1,
          ...(t.purpose !== null ? { for: t.purpose } : {}),
        }) ?? t.name,
      );
      return reply
        .line("trial_list", { trials: items.join("; ") })
        .data({
          trials: open.map((t) => ({
            name: t.name,
            at: t.atLabel,
            for: t.purpose,
            beat: t.beat,
            table: t.isTable,
            changes: t.changes.length,
            draws: t.draws,
          })) as unknown as JsonValue,
        });
    }

    // ---- open ----
    if (openName !== undefined) {
      if (await isOffstageCall(call)) {
        return reply.line("not_applicable", { code: "offstage", reason: "An off-stage table opens no trial and never passes the clock." }).fail();
      }
      const purpose = typeof args.for === "string" && args.for.trim() !== "" ? args.for.trim() : null;
      const isTable = await detectTableTrial(call, openName, purpose);
      let atClock: number | null = null;
      let atLabel: string | null = null;
      let beat: string | null = null;
      if (typeof args.at === "string" && args.at.trim() !== "") {
        const resolved = await resolveBeatOrTime(call, stagedReading, args.at, turn.id);
        if (resolved === null) {
          return reply.line("unreadable", { field: "at", value: JSON.stringify(args.at), wants: call.lines.line("wants_time") ?? "" }).fail();
        }
        atClock = resolved.clock;
        atLabel = resolved.label;
        beat = resolved.beat;
      }

      const opened = await call.deps.writes.run(async (): Promise<{ ok: true; trial: TrialRow } | { ok: false; exists: boolean }> => {
        const dup = await call.deps.store.trials.openByName(turn.id, openName);
        if (dup !== null) return { ok: false, exists: true };
        const staged = await call.deps.store.stateFor(turn.id, call.agent.job ?? null);
        const openState = structuredClone(staged.state);
        const baseState = structuredClone(staged.state);
        if (atClock !== null && atClock !== baseState.world.clock) {
          baseState.world.clock = atClock;
        }
        const priorCount = (await call.deps.store.trials.allOfTurn(turn.id)).length;
        const seed = hashParts("rpe.trial.seed", turn.id, owner, openName, String(priorCount + 1));
        const maxChangeId = (await call.deps.store.changes(turn.id)).at(-1)?.id ?? 0;
        const row = await call.deps.store.trials.open({
          turn: turn.id,
          chat: call.scope.chat,
          name: openName,
          owner,
          who,
          seed,
          baseUpto: maxChangeId,
          openState,
          baseState,
          atClock,
          atLabel,
          beat,
          purpose,
          isTable,
          now: now(),
        });
        accepted(call.deps, row, "open");
        return { ok: true, trial: row };
      }, `trial:open:${openName}`);

      if (!opened.ok) {
        return reply.line("not_applicable", { code: "trial_open", reason: `a trial named ${openName} is already open on this turn` }).fail();
      }
      if (isTable && beat !== null) {
        await call.deps.recordTableBeat?.(call.scope.user, turn.id, openName, beat);
      }
      const hourDisplay = atLabel ?? clockText({ reading: stagedReading }, stagedReading.state.world.clock);
      return reply
        .line("trial_opened", { name: openName, hour: hourDisplay })
        .data({ trial: { name: openName, status: "open", at: hourDisplay, for: purpose, beat, table: isTable } });
    }

    // ---- drop ----
    if (dropName !== undefined) {
      const dropped = await call.deps.writes.run(async (): Promise<{ ok: true; trial: TrialRow } | { ok: false; mine: string[] }> => {
        const cur = await call.deps.store.trials.openByName(turn.id, dropName);
        if (cur === null || cur.owner !== owner) {
          return { ok: false, mine: (await call.deps.store.trials.openOfOwner(turn.id, owner)).map((t) => t.name) };
        }
        await call.deps.store.trials.setStatus(cur.id, "dropped", now());
        accepted(call.deps, cur, "drop");
        return { ok: true, trial: cur };
      }, `trial:drop:${dropName}`);

      if (!dropped.ok) return reply.line("trial_none", { name: dropName, trials: textOf(dropped.mine) }).fail();
      return reply.line("trial_dropped", { name: dropName }).data({ trial: { name: dropName, status: "dropped", draws: dropped.trial.draws as unknown as JsonValue } });
    }

    // ---- keep (with or without `until`) ----
    const untilArg = typeof args.until === "string" && args.until.trim() !== "" ? args.until.trim() : undefined;
    const job = call.agent.job ?? null;

    if (untilArg !== undefined) {
      // `keep` with `until`: re-run the trial's calls up to the target hour on the trial's seed from the staged state.
      const resolvedUntil = await resolveBeatOrTime(call, stagedReading, untilArg, turn.id);
      if (resolvedUntil === null) {
        return reply.line("unreadable", { field: "until", value: JSON.stringify(untilArg), wants: call.lines.line("wants_time") ?? "" }).fail();
      }

      const result = await call.deps.writes.run(
        async (): Promise<
          | { kind: "none"; mine: string[] }
          | { kind: "table_until" }
          | { kind: "failed"; why: string; trial: TrialRow }
          | {
              kind: "done";
              trial: TrialRow;
              keptCount: number;
              keptIds: number[];
              clockTextAfter: string;
              hasRemainder: boolean;
              restDroppedWhy: string | null;
              keptBeats: { beat: string; hour: string }[];
            }
        > => {
          const cur = await call.deps.store.trials.openByName(turn.id, keepName!);
          if (cur === null || cur.owner !== owner) {
            return { kind: "none", mine: (await call.deps.store.trials.openOfOwner(turn.id, owner)).map((t) => t.name) };
          }
          if (cur.isTable) return { kind: "table_until" };
          const stagedNow = (await call.deps.store.stateFor(turn.id, job)).state;
          const replayed = replayCallsUntil(call, turn, cur, stagedNow, resolvedUntil.clock);
          if (!replayed.ok) {
            await call.deps.store.trials.setStatus(cur.id, "dropped", now());
            accepted(call.deps, cur, "drop");
            return { kind: "failed", why: replayed.why, trial: cur };
          }

          let afterState = stagedNow;
          let keptIds: number[] = [];
          if (replayed.keptChanges.length > 0) {
            const target = await call.deps.store.writeTarget({ chat: call.scope.chat, turn: turn.id, job });
            const recorded = await call.deps.store.record(target, replayed.keptChanges);
            afterState = recorded.state;
            keptIds = recorded.changes.map((c) => c.id);
          }

          const afterReading = Reading.overState({ ...call, trial: undefined }, afterState, turn, false);
          const clockStr = afterReading instanceof Reading ? clockText({ reading: afterReading }, afterState.world.clock, afterState) : String(afterState.world.clock);
          const keptBeats = replayed.keptBeats.map((b) => ({
            beat: b.beat,
            hour: afterReading instanceof Reading ? recordedHourText(afterReading, b.clock, afterState) : String(b.clock),
          }));
          if (resolvedUntil.beat !== null) {
            keptBeats.push({ beat: resolvedUntil.beat, hour: afterReading instanceof Reading ? recordedHourText(afterReading, afterState.world.clock, afterState) : clockStr });
          }

          const mergedDraws = mergeDraws(cur.draws, replayed.keptDraws);
          if (replayed.remainingCalls.length === 0) {
            await call.deps.store.trials.setStatus(cur.id, "kept", now(), mergedDraws);
            accepted(call.deps, cur, "keepUntil", keptIds);
            return { kind: "done", trial: cur, keptCount: replayed.keptChanges.length, keptIds, clockTextAfter: clockStr, hasRemainder: false, restDroppedWhy: null, keptBeats };
          }

          // Verify the remainder still holds on the newly staged state; if invalidated, drop the remainder.
          const restCheck = dryRunCalls(call, turn, cur.seed, afterState, replayed.remainingCalls);
          if (!restCheck.ok) {
            await call.deps.store.trials.setStatus(cur.id, "dropped", now(), mergedDraws);
            accepted(call.deps, cur, "keepUntil", keptIds);
            return { kind: "done", trial: cur, keptCount: replayed.keptChanges.length, keptIds, clockTextAfter: clockStr, hasRemainder: false, restDroppedWhy: restCheck.why, keptBeats };
          }

          const newUpto = (await call.deps.store.changes(turn.id)).at(-1)?.id ?? cur.baseUpto;
          await call.deps.store.trials.updateRemainder(cur.id, {
            openState: afterState,
            baseState: afterState,
            baseUpto: newUpto,
            calls: replayed.remainingCalls,
            changes: restCheck.changes,
            draws: mergeDraws(mergedDraws, restCheck.draws),
            keptUntil: resolvedUntil.clock,
            now: now(),
          });
          accepted(call.deps, cur, "keepUntil", keptIds);
          return { kind: "done", trial: cur, keptCount: replayed.keptChanges.length, keptIds, clockTextAfter: clockStr, hasRemainder: true, restDroppedWhy: null, keptBeats };
        },
        `trial:keep_until:${keepName}`,
      );

      if (result.kind === "none") return reply.line("trial_none", { name: keepName!, trials: textOf(result.mine) }).fail();
      if (result.kind === "table_until") return reply.line("not_applicable", { code: "table_trial", reason: "a table's trial never moves the turn's clock; keep it without until" }).fail();
      if (result.kind === "failed") {
        return reply
          .line("trial_rest_dropped", { name: keepName!, until: resolvedUntil.label, why: result.why })
          .data({ trial: { name: keepName!, status: "dropped", why: result.why } })
          .fail();
      }
      for (const b of result.keptBeats) {
        await call.deps.recordBeatHour?.(call.scope.user, turn.id, b.beat, b.hour);
      }
      if (result.hasRemainder) {
        reply.line("trial_kept_until", { name: keepName!, until: resolvedUntil.label, count: result.keptCount, one: result.keptCount === 1, clock: result.clockTextAfter });
      } else {
        reply.line("trial_kept", { name: keepName!, count: result.keptCount, one: result.keptCount === 1 });
        if (result.restDroppedWhy !== null) {
          reply.line("trial_rest_dropped", { name: keepName!, until: resolvedUntil.label, why: result.restDroppedWhy });
        }
      }
      reply.details = { ...reply.details, changes: result.keptIds };
      return reply.data({
        trial: {
          name: keepName!,
          status: result.hasRemainder ? "open" : result.restDroppedWhy !== null ? "dropped" : "kept",
          until: resolvedUntil.label,
          clock: result.clockTextAfter,
          changes: result.keptIds,
          draws: result.trial.draws as unknown as JsonValue,
        },
      });
    }

    // `keep` without `until`: stage all of the trial's changes onto the turn's current staged state,
    // preserving exact draws, reporting any values the staged state changed in the meantime, and
    // never writing the clock for a table's trial.
    const kept = await call.deps.writes.run(
      async (): Promise<
        | { kind: "none"; mine: string[] }
        | { kind: "ok"; trial: TrialRow; count: number; ids: number[]; conflicts: KeepConflict[]; beats: { beat: string; hour: string }[] }
      > => {
        const cur = await call.deps.store.trials.openByName(turn.id, keepName!);
        if (cur === null || cur.owner !== owner) {
          return { kind: "none", mine: (await call.deps.store.trials.openOfOwner(turn.id, owner)).map((t) => t.name) };
        }
        const stagedNow = (await call.deps.store.stateFor(turn.id, job)).state;
        const trialNow = foldInputsOnto(call.deps.env, cur.baseState, cur.changes, turn.id);
        const toStage = cur.isTable ? stripClockChanges(cur.changes) : cur.changes;
        const stagedSince = (await call.deps.store.changes(turn.id)).filter((c) => c.id > cur.baseUpto).map((c) => c.value);
        const conflicts = detectConflicts(
          cur.openState,
          stagedNow,
          cur.baseState,
          trialNow,
          stagedReading.doc,
          stagedSince,
          toStage.map((c) => c.value),
          call,
          cur.isTable,
        );

        let afterState = stagedNow;
        let ids: number[] = [];
        if (toStage.length > 0) {
          const target = await call.deps.store.writeTarget({ chat: call.scope.chat, turn: turn.id, job });
          const recorded = await call.deps.store.record(target, toStage);
          afterState = recorded.state;
          ids = recorded.changes.map((c) => c.id);
        }
        await call.deps.store.trials.setStatus(cur.id, "kept", now());
        accepted(call.deps, cur, "keep", ids);

        const beats: { beat: string; hour: string }[] = [];
        if (!cur.isTable) {
          const afterReading = Reading.overState({ ...call, trial: undefined }, afterState, turn, false);
          for (const rec of cur.calls) {
            for (const b of beatsInCall(rec)) {
              const hour = afterReading instanceof Reading ? recordedHourText(afterReading, rec.clockAfter, afterState) : String(rec.clockAfter);
              beats.push({ beat: b, hour });
            }
          }
        }
        return { kind: "ok", trial: cur, count: toStage.length, ids, conflicts, beats };
      },
      `trial:keep:${keepName}`,
    );

    if (kept.kind === "none") return reply.line("trial_none", { name: keepName!, trials: textOf(kept.mine) }).fail();
    for (const c of kept.conflicts) reply.line("trial_kept_over", { what: c.what, staged: c.staged, kept: c.kept });
    reply.line("trial_kept", { name: keepName!, count: kept.count, one: kept.count === 1, ...(kept.trial.isTable ? { clock: true } : {}) });
    for (const b of kept.beats) await call.deps.recordBeatHour?.(call.scope.user, turn.id, b.beat, b.hour);
    reply.details = { ...reply.details, changes: kept.ids };
    return reply.data({
      trial: {
        name: keepName!,
        status: "kept",
        changes: kept.ids,
        conflicts: kept.conflicts as unknown as JsonValue,
        draws: kept.trial.draws as unknown as JsonValue,
      },
    });
  },
};
