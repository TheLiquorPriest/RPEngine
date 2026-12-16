// Jobs §5.7. The job projection owns spend. Trace events invalidate it at
// call boundaries, without fetching traffic or guessing a current generation.
import { type JobRow, type JobState, type JobView, LIVE_JOBS, type LiveEvent, type Usage } from "../shared/api";
import type { JobTarget } from "rp-harness/contract";
import { isRecord } from "../shared/json";
import { PAGE_DEFAULTS } from "../shared/page-settings";
import { jobRecord } from "./board/command-client";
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
  /** Invalidated synchronously on loss, refresh, replacement or teardown. */
  current(): boolean;
  lifetime: AbortSignal;
  request: AbortSignal;
  connection: number;
  observation?: JobObservation;
  /** The record or the start response. An inventory row only invalidates this view. */
  job: JobView | null;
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

export function matches(job: Pick<JobRow, "scope">, scope: JobRow["scope"]) {
  return job.scope.user === scope.user && job.scope.chat === scope.chat
    && job.scope.session === scope.session && job.scope.turn === scope.turn;
}

function bounded(text: string) {
  if (text.length * 3 <= PAGE_DEFAULTS.filePieceBytes) return text;
  const buffer = new Uint8Array(PAGE_DEFAULTS.filePieceBytes);
  return text.slice(0, new TextEncoder().encodeInto(text, buffer).read);
}

/** The record carries the public job target when the producer pinned it.
 * Inventory rows, reports and timestamps never supply execution identity. */
export function jobTarget(job: JobView | null | undefined): JobTarget | undefined {
  if (!job || !("target" in job) || !isRecord(job.target)) return;
  const { job: id, generation, rev, run } = job.target;
  if (id !== job.id || typeof generation !== "string" || !generation.trim()
    || typeof rev !== "string" || !rev.trim() || run !== null && run !== job.id) return;
  return { job: id, generation, rev, run };
}

export interface JobObservation {
  job: string;
  scope: JobRow["scope"];
  press: { generation: string; rev: string; chat: string | null; epoch: string; attempt: string; turn?: string; run?: string };
}

function observationOf(job: JobView, raw: unknown): JobObservation | undefined {
  const target = jobTarget(job);
  if (!target || !isRecord(raw) || raw.job !== job.id || !isRecord(raw.scope) || !isRecord(raw.press)
    || raw.scope.user !== job.scope.user || raw.scope.session !== job.scope.session || raw.scope.chat !== job.scope.chat
    || raw.scope.turn !== job.scope.turn || job.ended !== undefined || jobEnded(job.state)) return;
  const { generation, rev, chat, epoch, attempt, turn, run } = raw.press;
  if (typeof chat !== "string" && chat !== null || turn !== undefined && typeof turn !== "string"
    || run !== undefined && typeof run !== "string" || generation !== target.generation || rev !== target.rev || chat !== (job.scope.chat ?? null)
    || turn !== job.scope.turn || run !== (target.run ?? undefined) || (target.run === null) !== (job.state === "queued" || job.state === "held")
    || typeof epoch !== "string" || !epoch.trim() || typeof attempt !== "string" || !attempt.trim()) return;
  return { job: job.id, scope: job.scope, press: { generation, rev, chat, epoch, attempt, turn, run } };
}

export async function readRecord(client: Pick<RpeClient, "call">, id: string, signal: AbortSignal,
  scope?: JobRow["scope"], generation?: string) {
  const { chat, turn, session } = scope ?? {};
  const reply = await jobRecord(client, id, { chat, turn, session, generation }, signal);
  signal.throwIfAborted();
  const job = reply.job;
  const target = jobTarget(job);
  if (!job?.scope || !job.usage || job.id !== id || scope && !matches(job, scope) || generation && target?.generation !== generation)
    throw new RpeError(409, "stale");
  const observation = observationOf(job, "observation" in reply ? reply.observation : undefined);
  const error = "lastCallError" in reply && typeof reply.lastCallError === "string" && job.state === "failed"
    && target?.run === id ? bounded(reply.lastCallError) : null;
  return { job, observation, error };
}

/** An inventory update and a call or run boundary invalidate the record.
 * Only an authenticated read can replace it. */
export function jobHeard(events: readonly LiveEvent[], missed: unknown, job: string): boolean {
  return missed !== null || events.some(event => {
    if (event.kind === "job") return event.data.job.id === job;
    if (event.kind !== "trace" || event.data.run !== job) return false;
    const record = event.data.event;
    return record.kind === "job" || record.kind === "call_ended" || record.kind === "run_started"
      || record.kind === "run_ended" || record.kind === "resumed" && "run" in record;
  });
}

/** An open page may have only the route id. Learn its channel from the
 * authenticated record, never from the chat the page was opened from. */
export function watchJob(client: RpeClient, ref: JobRef | { id: string; chat?: undefined; view?: undefined },
  onChange: (watched: JobWatched) => void) {
  const { timers } = browserDeps();
  let job = ref.view?.id === ref.id && (ref.view.scope.chat ?? null) === ref.chat ? ref.view : null;
  let generation = jobTarget(job)?.generation;
  let observation: JobObservation | undefined;
  let reader: JobObservation["press"] | undefined;
  let error: string | null = null;
  const lifetime = new AbortController();
  let link = new AbortController();
  let connection = 0;
  let scope = job?.scope;
  let last: { seq: number; generation: string; scope: JobRow["scope"]; at: number; error: string | null } | undefined;
  let problem: string | null = null;
  let alive = true;
  let denied = false;
  let revoked = false;
  let reading: AbortController | undefined;
  let again = false;
  let version = 0;
  let chatStop: (() => void) | undefined;

  function tell() {
    if (!alive) return;
    const target = jobTarget(job);
    const liveError = job?.state === "failed" && last && matches(job, last.scope)
      && target?.run === job.id && target.generation === last.generation
      && job.started <= last.at && job.ended !== undefined && last.at <= job.ended ? last.error : null;
    const selected = job;
    const at = version;
    const current = () => alive && !denied && !revoked && !reading && !again && !problem && job === selected && version === at;
    onChange({ job, spent: job?.usage ?? null, error: error ?? liveError, problem,
      current, lifetime: lifetime.signal, request: link.signal, connection, observation: current() ? observation : undefined });
  }
  function reset(words: string | null) {
    denied = true;
    version++;
    link.abort();
    if (revoked) lifetime.abort();
    observation = undefined;
    error = null;
    reading?.abort();
    reading = undefined;
    again = false;
    job = null;
    last = undefined;
    problem = words;
    tell();
  }
  async function read() {
    if (!alive || denied) return;
    if (reading) {
      again = true;
      return;
    }
    const at = version;
    const request = new AbortController();
    const release = deadline(timers, PAGE_DEFAULTS.startMs, request);
    reading = request;
    try {
      const got = await readRecord(client, ref.id, request.signal, scope, generation);
      const next = got.job;
      const target = jobTarget(next);
      if (ref.chat !== undefined && (next.scope.chat ?? null) !== ref.chat) throw new RpeError(409, "stale");
      if (version === at) {
        generation ??= target?.generation;
        const press = got.observation?.press;
        if (reader && press && (reader.epoch !== press.epoch || reader.attempt !== press.attempt)) throw new RpeError(409, "stale");
        if (reader && !press && !jobEnded(next.state)) {
          // An active record lost its authenticated control projection.
          link.abort();
          link = new AbortController();
          connection++;
          reader = undefined;
        }
        reader ??= press;
        observation = got.observation;
        error = got.error;
        if (last && (target?.generation !== last.generation || !matches(next, last.scope))) last = undefined;
        scope = next.scope;
        job = next;
        problem = null;
        if (!chatStop && scope.chat) chatStop = client.follow(scope.chat, listener);
      }
    } catch (err) {
      if (request !== reading || !alive) return;
      if (err instanceof RpeError && [401, 403, 404, 409, 410].includes(err.status)) {
        revoked = true;
        return reset(err.message);
      }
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
    if (!jobHeard(batch, missed, ref.id)) return;
    observation = undefined;
    if (missed !== null) {
      version++;
      last = undefined;
    }
    for (const event of batch) {
      if (event.kind === "job" && event.data.job.id === ref.id) version++;
      if (event.kind !== "trace" || event.data.run !== ref.id) continue;
      const { event: record, scope: atScope, at, generation, seq } = event.data;
      if (ref.chat !== undefined && (atScope.chat ?? null) !== ref.chat || scope && !matches({ scope: atScope }, scope)) continue;
      const target = jobTarget(job);
      if (target && generation && generation !== target.generation) continue;
      if (record.kind === "run_started" || record.kind === "resumed" && "run" in record) {
        version++;
        last = undefined;
      }
      if (record.kind !== "call_ended") continue;
      if (!generation) {
        last = undefined;
        continue;
      }
      if (!last || last.generation !== generation || last.seq < seq) {
        last = { generation, scope: atScope, at, seq, error: record.error ? bounded(record.error) : null };
      }
    }
    tell();
    void read();
  }
  const listener = {
    events,
    attached() {
      if (revoked || !alive) return;
      if (denied) {
        link = new AbortController();
        connection++;
      }
      denied = false;
      void read();
    },
    reset() {
      if (denied || !alive) return;
      reset(null);
      link = new AbortController();
      connection++;
      denied = false;
      void read();
    },
    refused(words: string) {
      revoked = true;
      reset(words);
    },
  };
  const stops = [client.follow(LIVE_JOBS, listener), client.state.subscribe(state => {
    if (state.phase === "signed-out" || state.phase === "failed") {
      if (state.phase === "signed-out") revoked = true;
      reset(state.error);
    }
    else if (state.phase === "connecting") reset(null);
  })];
  if (ref.chat) chatStop = client.follow(ref.chat, listener);
  tell();
  void read();
  return Object.assign(() => {
    alive = false;
    link.abort();
    lifetime.abort();
    reading?.abort();
    chatStop?.();
    for (const stop of stops) stop();
  }, { refresh: read });
}
