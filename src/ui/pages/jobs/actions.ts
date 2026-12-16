// Job controls and receipts (build 5, §5.1 and §5.7). A press keeps its operation ID through reconnects.
import type { CardQuestion, JobRow, JobView } from "../../../shared/api";
import { isRecord } from "../../../shared/json";
import type { SteerPress, SteerReply } from "../../../shared/steer";
import { changeJob, type JobSwitch } from "../../board/command-client";
import type { BoardHead } from "../../board/model";
import type { RpeClient } from "../../client";
import { jobTarget, matches, type JobObservation } from "../../job-watch";
import { uuidV4 } from "../../uuid";

type Action = JobSwitch | "word" | "on" | "end";
type Receipt = SteerReply["receipt"];
type Observed = Omit<SteerPress, "op">;

const requested: Record<Action, Receipt["requested"]> = {
  cancel: "cancelJob", pause: "pauseJob", hold: "pauseJob", release: "letGoJob",
  word: "say", on: "answerJob", end: "answerJob",
};

/** The registered questions read owns the helper selection. */
export interface JobControls {
  signal?: AbortSignal;
  observation(row: JobRow): { job: string; scope: JobRow["scope"]; press: Observed } | undefined;
  approval?(job: JobView, question: CardQuestion, selection?: unknown): { id: string; call: string; press: Observed } | undefined;
  change(action: JobSwitch, id: string, press: SteerPress, signal: AbortSignal): Promise<{ job: JobView } | SteerReply & { job?: JobView }>;
  receipt(op: string, signal: AbortSignal): Promise<Pick<SteerReply, "receipt">>;
}

export function jobControls(client: Pick<RpeClient, "call">, job: JobView, observation: JobObservation | undefined,
  current: () => boolean, owner?: JobControls): JobControls {
  const observed = (row: JobRow) => {
    if (!current() || !observation || owner?.signal?.aborted || !sameJob(job, row) || row.state !== job.state) return;
    if (owner) {
      const pin = observedJob(row, owner);
      const p = observation.press;
      if (!pin || pin.generation !== p.generation || pin.rev !== p.rev || pin.run !== p.run || pin.chat !== p.chat
        || pin.turn !== p.turn || pin.epoch !== p.epoch || pin.attempt !== p.attempt) return;
    }
    return observation;
  };
  return {
    signal: owner?.signal,
    observation: observed,
    approval(view, question, selection) {
      const pin = observed(view)?.press;
      if (!pin?.run || pin.run !== view.id || !pin.attempt || question.state !== "waiting" || question.answer !== null
        || !isRecord(selection) || selection.id !== question.id || !question.id.trim()
        || typeof selection.call !== "string" || !selection.call.trim() || !isRecord(selection.press)) return;
      const { generation, epoch, attempt, run, turn, chat, rev, sessionIncarnation } = selection.press;
      if (chat !== null && typeof chat !== "string" || turn !== undefined && typeof turn !== "string"
        || generation !== pin.generation || epoch !== pin.epoch || attempt !== pin.attempt || run !== pin.run
        || chat !== pin.chat || turn !== pin.turn || typeof rev !== "string" || !rev.trim()
        || sessionIncarnation !== undefined && (typeof sessionIncarnation !== "string" || !sessionIncarnation.trim())) return;
      return { id: selection.id, call: selection.call, press: { generation, epoch, attempt, run, turn, chat, rev, sessionIncarnation } };
    },
    change(action, id, press, signal) {
      const pin = observed(job)?.press;
      if (id !== job.id || !pin || pin.rev !== press.rev || pin.generation !== press.generation
        || pin.run !== press.run || pin.epoch !== press.epoch || pin.turn !== press.turn || pin.chat !== press.chat
        || pin.attempt !== press.attempt) throw Error("stale");
      return changeJob(client, action, id, press, signal);
    },
    receipt: (op, signal) => client.call("GET /api/v1/live/receipts/:op", { op }, { signal, singleAttempt: true }),
  };
}

export function observedJob(row: JobRow, controls?: JobControls): Observed | undefined {
  if (controls?.signal?.aborted) return;
  const selected = controls?.observation(row);
  if (selected?.job === row.id && matches(row, selected.scope)) return selected.press;
}

export function jobObservation(job: JobView, head: BoardHead | undefined, action: Action, controls: JobControls): Observed | undefined {
  const pin = observedJob(job, controls);
  if (!pin || action !== "word") return pin;
  if (!head?.active || head.what !== "job" || !head.liveRev || pin.run !== head.run || !matches(job, head.scope)
    || pin.generation !== head.generation || head.path.epoch !== pin.epoch || head.path.attempt !== pin.attempt
    || head.path.turn !== job.scope.turn) return;
  return { ...pin, rev: head.liveRev };
}

function questionOf(job: JobView, press: SteerPress) {
  const asks = job.asks;
  if (!asks || !("target" in asks) || !isRecord(asks.target)) return;
  const { job: id, run, rev, generation, question, questionRev } = asks.target;
  if (id === job.id && run === job.id && run === press.run && rev === press.rev && generation === press.generation
    && typeof question === "string" && question.trim() && typeof questionRev === "string" && questionRev.trim()) {
    return { question, questionRev };
  }
}

export function sameJob(job: JobRow, next: JobRow) {
  return next?.id === job.id && !!next.scope && matches(job, next.scope) && job.started === next.started && job.agent === next.agent;
}

export interface JobPress extends Pending {
  job: JobView;
  action: Action;
}

export function jobPress(job: JobView, action: Action, observed?: Observed): JobPress | undefined {
  const target = jobTarget(job);
  if (!target && (action !== "cancel" || "target" in job)) return;
  if (job.ended !== undefined || (action === "hold" && job.state !== "queued") || (action === "release" && job.state !== "held")
    || action === "pause" && job.state !== "running" || action === "word" && job.state !== "running" && job.state !== "asking"
    || (action === "on" || action === "end") && job.state !== "asking") return;
  if (!observed || !observed.rev.trim() || !observed.generation.trim() || !observed.epoch.trim() || !observed.attempt?.trim()
    || (job.scope.chat ?? null) !== observed.chat || job.scope.turn !== observed.turn
    || (job.state === "queued" || job.state === "held" ? observed.run !== undefined : observed.run !== job.id)
    || target && (target.generation !== observed.generation || target.run !== (observed.run ?? null)
      || action !== "word" && target.rev !== observed.rev)) return;
  const press = { ...observed, op: uuidV4() };
  if ((action === "on" || action === "end") && !questionOf(job, press)) return;
  return { job, action, press };
}

export async function issueJob(client: Pick<RpeClient, "call">, pending: JobPress, text: string, signal: AbortSignal, controls?: JobControls, askAt?: number) {
  const { job, action, press } = pending;
  const params = { job: job.id };
  const options = { signal, singleAttempt: true };
  signal.throwIfAborted();
  if (action === "word") {
    const body = { text, press };
    return client.call("POST /api/v1/jobs/:job/word", params, { ...options, body });
  }
  if (action === "on" || action === "end") {
    const question = questionOf(job, press);
    if (!question) throw Error("stale");
    const body = { go: action, press, ...question, ...(action === "on" && askAt !== undefined && { askAt }) };
    return client.call("POST /api/v1/jobs/:job/answer", params, { ...options, body });
  }
  if (!controls) throw Error("unavailable");
  return controls.change(action, job.id, press, signal);
}

export interface Pending {
  press: SteerPress;
  digest?: string;
}

/** Only the original command can settle this press. Receipt-only recovery
 * can report a refusal but cannot supply a missing job. */
export function outcome(pending: Pending, command: Receipt["requested"], target: string, answer: unknown): string | null {
  if (!isRecord(answer) || !isRecord(answer.receipt)) return "uncertain";
  const { press } = pending;
  const r = answer.receipt;
  if (r.op !== press.op || r.observed !== press.rev || r.generation !== press.generation
    || r.requested !== command || r.target !== target && !(r.state === "refused" && r.target === "")
    || typeof r.argsDigest !== "string" || !r.argsDigest.trim()
    || pending.digest !== undefined && pending.digest !== r.argsDigest) return "uncertain";
  pending.digest = r.argsDigest;
  if (r.state === "refused") return "refused";
  if (r.state === "pending" || r.state === "requested") return "pending";
  return r.state === "effective" ? null : "uncertain";
}

export function jobReceipt(pending: JobPress, answer: unknown): string | null {
  const { action, job, press } = pending;
  const target = action === "word" ? press.run : job.id;
  if (!target) return "uncertain";
  return outcome(pending, requested[action], target, answer);
}

export function jobOutcome(pending: JobPress, answer: unknown): string | null {
  const { job, press } = pending;
  const state = jobReceipt(pending, answer);
  if (state || !isRecord(answer)) return state ?? "uncertain";
  const next = answer.job;
  if (answer.done !== true || !isRecord(next) || !isRecord(next.scope)
    || !isRecord(next.usage) || typeof next.state !== "string" || next.id !== job.id || next.started !== job.started || next.agent !== job.agent
    || next.scope.user !== job.scope.user || next.scope.session !== job.scope.session
    || next.scope.chat !== job.scope.chat || next.scope.turn !== job.scope.turn
    || next.target !== undefined && (!isRecord(next.target) || next.target.generation !== press.generation
      || next.target.job !== job.id || next.target.run !== (press.run ?? null))) return "uncertain";
  return null;
}
