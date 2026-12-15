// Jobs §5.7. The job projection owns spend. Trace events invalidate it at
// call boundaries, without fetching traffic or guessing a current generation.
import { type JobRow, type JobState, type JobView, LIVE_JOBS, type LiveEvent, type Usage } from "../shared/api";
import { RpeError, type RpeClient } from "./client";
import { errorWords } from "./words";

/** The job a page started: its id, the chat it was started in (null: none), and the job as RPE answered the start where the page has it. */
export interface JobRef {
  id: string;
  chat: string | null;
  view?: JobView;
}

/** What a page knows of a job it started, as it goes. */
export interface JobWatched {
  /** The job as the page last heard of it, by its row (or whole, as read or as the start answered); null until RPE's word of it is in. */
  job: JobRow | null;
  /** What its run has spent so far, and in all once it ended; null before anything says. */
  spent: Usage | null;
  /** For a job that failed: what its last model call said went wrong, where its records say. */
  error: string | null;
  /** Why the job could not be read, in RPE's words. */
  problem: string | null;
}

const ENDED: readonly JobState[] = ["done", "failed", "cancelled", "interrupted", "off-path"];

/** Whether a job in this state has ended: it will not run again unless he starts it again. */
export function jobEnded(state: JobState): boolean {
  return ENDED.includes(state);
}

/** Follow both the job inventory and the run's own channel. */
export function watchJob(client: RpeClient, ref: JobRef, onChange: (watched: JobWatched) => void): () => void {
  let job: JobRow | null = ref.view?.id === ref.id && (ref.view.scope.chat ?? null) === ref.chat ? ref.view : null;
  let spent: Usage | null = job?.usage ?? null;
  let error: string | null = null;
  let problem: string | null = null;
  let alive = true;
  let denied = false;
  let reading: AbortController | undefined;
  let again = false;
  let revision = 0;

  function tell() {
    if (alive) onChange({ job, spent, error: job?.state === "failed" ? error : null, problem });
  }
  function reset(words: string | null) {
    denied = true;
    reading?.abort();
    reading = undefined;
    again = false;
    job = spent = error = null;
    problem = words;
    tell();
  }
  async function read() {
    if (!alive || denied) return;
    if (reading) {
      again = true;
      return;
    }
    const request = new AbortController();
    const at = revision;
    reading = request;
    try {
      const got = await client.call("GET /api/v1/jobs/:job", { job: ref.id }, { signal: request.signal, singleAttempt: true, query: { trace: "none" } });
      if (request.signal.aborted) return;
      if (got.job.id !== ref.id || (got.job.scope.chat ?? null) !== ref.chat) return reset("stale");
      if (revision === at) {
        job = got.job;
        spent = jobEnded(job.state) ? job.usage : got.usage?.run === ref.id ? got.usage.total : job.usage;
        problem = null;
      }
    } catch (err) {
      if (request.signal.aborted) return;
      if (err instanceof RpeError && [401, 403].includes(err.status)) return reset(err.message);
      problem = errorWords(err);
    }
    reading = undefined;
    tell();
    if (again) {
      again = false;
      void read();
    }
  }
  function events(batch: readonly LiveEvent[], missed: unknown) {
    if (!alive || denied) return;
    let changed = false;
    let reload = missed !== null;
    for (const event of batch) {
      if (event.kind === "job") {
        const row = event.data.job;
        if (row.id !== ref.id || (row.scope.chat ?? null) !== ref.chat) continue;
        revision++;
        job = row;
        spent = row.usage;
        changed = true;
        reload ||= !!reading;
      } else if (event.kind === "trace" && event.data.run === ref.id && (event.data.scope.chat ?? null) === ref.chat) {
        const record = event.data.event;
        if (record.kind === "call_ended") {
          reload = true;
          if (record.error && job && job.scope.session === event.data.scope.session && job.scope.user === event.data.scope.user
            && job.scope.turn === event.data.scope.turn) error = record.error;
        }
      }
    }
    if (changed) tell();
    if (reload) void read();
  }
  const listener = {
    events,
    attached() {
      denied = false;
      void read();
    },
    reset: () => void read(),
    refused: reset,
  };
  const channel = ref.chat ?? LIVE_JOBS;
  const stops = [client.follow(channel, listener), client.state.subscribe(state => {
    if (state.phase === "signed-out" || state.phase === "failed") reset(state.error);
    else if (state.phase === "connecting") reset(null);
  })];
  if (channel !== LIVE_JOBS) stops.push(client.follow(LIVE_JOBS, listener));
  tell();
  void read();
  return () => {
    alive = false;
    reading?.abort();
    for (const stop of stops) stop();
  };
}
