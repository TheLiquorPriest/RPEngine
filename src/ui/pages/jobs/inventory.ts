import type { JobRow, JobState } from "../../../shared/api";
import { RpeError, type RpeClient } from "../../client";
import { deadline } from "../../board/read";
import { browserDeps } from "../../roads";
import { PAGE_DEFAULTS } from "../../../shared/page-settings";
import { readRecord } from "../../job-watch";
import { issueJob, jobControls, jobReceipt, jobOutcome, jobPress, observedJob, sameJob, type JobControls, type JobPress } from "./actions";
import { errorWords } from "../../words";
import { cancellable } from "./words";

/** The jobs as a page holds them: the list read last, what could not be read, the Cancel out, and what RPE answered to the last one. */
export interface JobsShown {
  jobs: JobRow[] | null;
  loading: boolean;
  next?: () => void;
  first?: () => void;
  problem: string | null;
  cancelling: string | null;
  /** The job a Cancel was for, and RPE's refusal in its words (null: it was taken). */
  cancelled: { job: string; refused: string | null } | null;
}

export const NO_JOBS: JobsShown = { jobs: null, loading: true, problem: null, cancelling: null, cancelled: null };

export interface JobsReader {
  refresh(): void;
  cancel(job: string): void;
  stop(): void;
}

/** Retain only the visible page and one pending operation. Read again
 * after a verified change instead of splicing a reply into another page. */
export function readJobs(client: Pick<RpeClient, "call" | "onReset" | "state">, chat: string | null, onChange: (shown: JobsShown) => void,
  options: { limit?: number; state?: JobState; controls?: JobControls } = {}): JobsReader {
  const { timers } = browserDeps();
  const { controls: supplied, state, limit = PAGE_DEFAULTS.rowsAtOnce } = options;
  let shown = NO_JOBS;
  let alive = true;
  let reading: AbortController | undefined;
  let writing: AbortController | undefined;
  let pending: JobPress | undefined;
  let again = false;
  let recover = false;
  let cursor: string | undefined;
  function show(next: Partial<JobsShown>) {
    if (!alive) return;
    shown = { ...shown, ...next };
    onChange(shown);
  }
  async function read(after: string | undefined) {
    if (!alive) return;
    if (reading) {
      again = true;
      return;
    }
    const request = reading = new AbortController();
    const release = deadline(timers, PAGE_DEFAULTS.startMs, request);
    if (after !== cursor) retire();
    cursor = after;
    show({ loading: true, next: undefined, first: undefined });
    try {
      const { items, next } = await client.call("GET /api/v1/jobs", {}, { query: { chat: chat ?? undefined, state, limit, cursor },
        signal: request.signal, singleAttempt: true });
      request.signal.throwIfAborted();
      const previous = pending?.job;
      if (previous && items.filter(row => sameJob(previous, row)).length !== 1) retire();
      if (items.length > limit || items.some(item => chat !== null && item.scope.chat !== chat || state && item.state !== state)) throw Error("stale");
      show({ jobs: items, loading: false, problem: null,
        next: next && next !== cursor ? () => void read(next) : undefined,
        first: cursor ? () => void read(undefined) : undefined });
    } catch (error) {
      if (error instanceof RpeError && [401, 403, 410].includes(error.status)) retire();
      show({ jobs: null, loading: false, problem: errorWords(error), first: () => void read(undefined) });
    } finally {
      release();
      reading = undefined;
      if (again) {
        again = false;
        void read(cursor);
      } else if (recover && pending && shown.jobs) {
        recover = false;
        void cancel(pending.job.id);
      }
    }
  }
  async function cancel(job: string) {
    if (!alive || writing || supplied?.signal?.aborted) return;
    const rows = shown.jobs?.filter(j => j.id === job);
    const row = rows?.length === 1 ? rows[0] : undefined;
    const prior = pending;
    if (!row || (prior ? !sameJob(row, prior.job) : shown.loading || !cancellable(row))) {
      show({ cancelled: { job, refused: prior ? "uncertain" : "unavailable" } });
      return;
    }
    const request = writing = new AbortController();
    const release = deadline(timers, PAGE_DEFAULTS.startMs, request);
    const signal = request.signal;
    let selecting = true;
    show({ cancelling: job, cancelled: null });
    try {
      // Only the selected row needs a bounded point read. Recheck the
      // original page after it returns, before generating any operation.
      const record = supplied ? undefined : await readRecord(client, job, signal, row.scope, prior?.press.generation);
      signal.throwIfAborted();
      if (prior && record && (!sameJob(record.job, prior.job) || record.observation
        && (record.observation.press.epoch !== prior.press.epoch || record.observation.press.attempt !== prior.press.attempt)
        || !record.observation && cancellable(record.job))) throw new RpeError(409, "stale");
      const current = () => alive && !signal.aborted && !!shown.jobs?.includes(row) && !shown.loading;
      const controls = supplied ?? (record && jobControls(client, record.job, record.observation, current));
      const press = prior ?? (controls && current() && (!record || sameJob(row, record.job) && record.job.state === row.state)
        ? jobPress(record?.job ?? row, "cancel", observedJob(row, controls)) : undefined);
      if (!controls || !press || !current()) throw Error("unavailable");
      selecting = false;
      pending = press;
      const answer = prior ? await controls.receipt(press.press.op, signal) : await issueJob(client, press, "", signal, controls);
      signal.throwIfAborted();
      const visible = shown.jobs?.find(j => j.id === job);
      const latest = visible && observedJob(visible, controls);
      const stale = !visible || !sameJob(visible, press.job) || latest && latest.generation !== press.press.generation;
      const recovered = prior && record?.job.state === "cancelled" && !jobReceipt(press, answer);
      const refused = stale ? "stale" : recovered ? null : jobOutcome(press, answer);
      if (!refused || refused === "refused" || stale) pending = undefined;
      show({ cancelling: null, cancelled: { job, refused } });
      if (!refused) void read(cursor);
    } catch (error) {
      if (request !== writing) return;
      const refused = pending ? errorWords(error) : "unavailable";
      if (error instanceof RpeError && ([401, 403, 410].includes(error.status) || selecting && [404, 409].includes(error.status))) pending = undefined;
      show({ cancelling: null, cancelled: { job, refused } });
    } finally {
      release();
      if (writing === request) writing = undefined;
    }
  }
  function retire() {
    recover = false;
    pending = undefined;
    writing?.abort();
    writing = undefined;
    show({ cancelling: null, cancelled: null });
  }
  function revoke() {
    retire();
    reading?.abort();
    show({ jobs: null });
  }
  const off = client.onReset(() => {
    if (!pending) return;
    writing?.abort();
    writing = undefined;
    if (reading || !shown.jobs) {
      recover = true;
      if (!reading) void read(cursor);
    } else void cancel(pending.job.id);
  });
  const session = client.state.subscribe(s => {
    if (s.phase === "signed-out") revoke();
  });
  supplied?.signal?.addEventListener("abort", revoke, { once: true });
  void read(cursor);
  return {
    refresh: () => void read(cursor),
    cancel,
    stop() {
      alive = false;
      revoke();
      session();
      off();
      supplied?.signal?.removeEventListener("abort", revoke);
    },
  };
}
