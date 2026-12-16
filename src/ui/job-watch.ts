// Jobs §5.7. The job projection owns spend. Trace events invalidate it at
// call boundaries, without fetching traffic or guessing a current generation.
import { type JobRow, type JobState, type JobView, LIVE_JOBS, type LiveEvent, type Usage } from "../shared/api";
import { PAGE_DEFAULTS } from "../shared/page-settings";
import { deadline } from "./board/read";
import { browserDeps } from "./roads";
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

function matches(job: JobRow, scope: JobRow["scope"]) {
  return job.scope.user === scope.user && job.scope.chat === scope.chat
    && job.scope.session === scope.session && job.scope.turn === scope.turn;
}

function bounded(text: string) {
  if (text.length * 3 <= PAGE_DEFAULTS.filePieceBytes) return text;
  const buffer = new Uint8Array(PAGE_DEFAULTS.filePieceBytes);
  return text.slice(0, new TextEncoder().encodeInto(text, buffer).read);
}

/** Follow both the job inventory and the run's own channel. */
export function watchJob(client: RpeClient, ref: JobRef, onChange: (watched: JobWatched) => void): () => void {
  const { timers } = browserDeps();
  let job: JobRow | null = ref.view?.id === ref.id && (ref.view.scope.chat ?? null) === ref.chat ? ref.view : null;
  let spent: Usage | null = job?.usage ?? null;
  let failure: { at: number; scope: JobRow["scope"]; error: string } | undefined;
  let problem: string | null = null;
  let alive = true;
  let denied = false;
  let reading: AbortController | undefined;
  let again = false;
  let revision = 0;

  function tell() {
    if (!alive) return;
    const error = job?.state === "failed" && failure && matches(job, failure.scope)
      && job.started <= failure.at && job.ended !== undefined && failure.at <= job.ended ? failure.error : null;
    onChange({ job, spent, error, problem });
  }
  function reset(words: string | null) {
    denied = true;
    reading?.abort();
    reading = undefined;
    again = false;
    job = spent = null;
    failure = undefined;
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
    const release = deadline(timers, PAGE_DEFAULTS.startMs, request);
    const at = revision;
    reading = request;
    try {
      const got = await client.call("GET /api/v1/jobs/:job/record", { job: ref.id }, { signal: request.signal, singleAttempt: true });
      request.signal.throwIfAborted();
      if (got.job.id !== ref.id || (got.job.scope.chat ?? null) !== ref.chat || job && !matches(job, got.job.scope)) return reset("stale");
      if (revision === at) {
        if (job?.state === "failed" && got.job.ended !== job.ended) failure = undefined;
        job = got.job;
        spent = job.usage;
        problem = null;
      }
    } catch (err) {
      if (request !== reading || !alive) return;
      if (err instanceof RpeError && [401, 403, 404].includes(err.status)) return reset(err.message);
      problem = errorWords(err);
    } finally {
      release();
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
        if (job && !matches(job, row.scope)) continue;
        if (job?.state === "failed" && job.ended !== row.ended) failure = undefined;
        revision++;
        job = row;
        spent = row.usage;
        changed = true;
        reload ||= !!reading;
      } else if (event.kind === "trace" && event.data.run === ref.id && (event.data.scope.chat ?? null) === ref.chat) {
        const { event: record, scope, at } = event.data;
        if (job && !matches(job, scope)) continue;
        if (record.kind === "run_started" || record.kind === "resumed" && "run" in record) failure = undefined;
        if (record.kind === "call_ended") {
          reload = true;
          if (record.error && (!failure || failure.at <= at)) failure = { scope, at, error: bounded(record.error) };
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
    reset() {
      if (denied || !alive) return;
      reading?.abort();
      reading = undefined;
      again = false;
      failure = undefined;
      tell();
      void read();
    },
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
