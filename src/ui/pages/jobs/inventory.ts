import type { JobRow, JobState } from "../../../shared/api";
import type { RpeClient } from "../../client";
import { deadline } from "../../board/read";
import { browserDeps } from "../../roads";
import { PAGE_DEFAULTS } from "../../../shared/page-settings";
import { issueJob, jobOutcome, jobPress, observedJob, sameJob, type JobControls, type JobPress } from "./actions";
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
export function readJobs(client: Pick<RpeClient, "call">, chat: string | null, onChange: (shown: JobsShown) => void,
  options: { limit?: number; state?: JobState; controls?: JobControls } = {}): JobsReader {
  const { timers } = browserDeps();
  const { controls, state, limit = PAGE_DEFAULTS.rowsAtOnce } = options;
  let shown = NO_JOBS;
  let alive = true;
  let reading: AbortController | undefined;
  let writing: AbortController | undefined;
  let pending: JobPress | undefined;
  let again = false;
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
    cursor = after;
    show({ loading: true, next: undefined, first: undefined });
    try {
      const { items, next } = await client.call("GET /api/v1/jobs", {}, { query: { chat: chat ?? undefined, state, limit, cursor },
        signal: request.signal, singleAttempt: true });
      request.signal.throwIfAborted();
      if (items.length > limit || items.some(item => chat !== null && item.scope.chat !== chat || state && item.state !== state)) throw Error("stale");
      show({ jobs: items, loading: false, problem: null,
        next: next && next !== cursor ? () => void read(next) : undefined,
        first: cursor ? () => void read(undefined) : undefined });
    } catch (error) {
      show({ jobs: null, loading: false, problem: errorWords(error), first: () => void read(undefined) });
    } finally {
      release();
      reading = undefined;
      if (again) {
        again = false;
        void read(cursor);
      }
    }
  }
  void read(cursor);
  return {
    refresh: () => void read(cursor),
    async cancel(job) {
      if (!alive || writing) return;
      const row = shown.jobs?.find(j => j.id === job);
      const prior = pending;
      const press = prior ?? (row && cancellable(row) && !shown.loading ? jobPress(row, "cancel", observedJob(row, controls)) : undefined);
      if (!controls || !press || press.job.id !== job) {
        show({ cancelled: { job, refused: prior ? "uncertain" : "unavailable" } });
        return;
      }
      const request = writing = new AbortController();
      const release = deadline(timers, PAGE_DEFAULTS.startMs, request);
      pending = press;
      show({ cancelling: job, cancelled: null });
      try {
        const answer = prior ? await controls.receipt(press.press.op, request.signal)
          : await issueJob(client, press, "", request.signal, controls);
        request.signal.throwIfAborted();
        const visible = shown.jobs?.find(j => j.id === job);
        const latest = visible && observedJob(visible, controls);
        const refused = !visible || !sameJob(visible, press.job) || latest && latest.generation !== press.press.generation
          ? "stale" : jobOutcome(press, answer);
        if (!refused || refused === "refused") pending = undefined;
        show({ cancelling: null, cancelled: { job, refused } });
        if (!refused) void read(cursor);
      } catch (error) {
        show({ cancelling: null, cancelled: { job, refused: errorWords(error) } });
      } finally {
        release();
        writing = undefined;
      }
    },
    stop() {
      alive = false;
      reading?.abort();
      writing?.abort();
    },
  };
}
