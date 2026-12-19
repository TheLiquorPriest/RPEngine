// 4.1.1 W4. The RPE record authenticates domain controls and spend.
// Session watches and the transcript belong entirely to RPH.
import { type CallFailureKind, type JobRow, type JobState, type JobView, type Usage } from "../../../shared/api";
import { isRecord } from "../../../shared/json";
import { PAGE_DEFAULTS } from "../../../shared/page-settings";
import { deadline } from "./requests";
import { browserDeps } from "../../roads";
import { RpeError, type RpeClient } from "../../client";
import type { CatalogClient, SessionClient } from "rp-harness/client";
import { acquireSession, catalogRevision } from "../../rph/use-rpe-daemon";
import { errorWords } from "../../words";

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
  session?: import("rp-harness/client").SessionSummary;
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

// The record wire is nullable text. Only the writer's terminal failure
// codes are public. Provider text and unpositioned events are not evidence.
const failures: readonly CallFailureKind[] = ["connection", "timeout", "overloaded", "server", "other", "credit",
  "key", "invalid", "too-long", "unmade", "refused", "restarted"];

/** The record carries the public job target when the producer pinned it.
 * Inventory rows, reports and timestamps never supply execution identity. */
export function jobTarget(job: JobView | null | undefined) {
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
  const reply = await client.call("GET /api/v1/jobs/:job/record", { job: id }, {
    signal, singleAttempt: true, query: { chat, turn, session, generation },
  });
  signal.throwIfAborted();
  if ("joined" in reply) throw new RpeError(409, "stale");
  const job = reply.job;
  const target = jobTarget(job);
  if (!job?.scope || !job.usage || job.id !== id || scope && !matches(job, scope) || generation && target?.generation !== generation)
    throw new RpeError(409, "stale");
  const observation = observationOf(job, "observation" in reply ? reply.observation : undefined);
  const error = "lastCallError" in reply && job.state === "failed" && job.ended !== undefined && target?.run === id
    ? failures.find(code => code === reply.lastCallError) ?? null : null;
  return { job, observation, error };
}

/** A record refresh follows its own Pi task graph, gate or worker changes.
 * Spend and authenticated operations are read from the domain record only. */
export function observeRecord(catalog: CatalogClient, client: RpeClient, ref: JobRef | { id: string; chat?: undefined; view?: undefined },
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
  let problem: string | null = null;
  let attached = false;
  let alive = true;
  let reading: AbortController | undefined;
  let again = false;
  let version = 0;

  let held: ReturnType<typeof acquireSession> | undefined;
  let sessionId: string | undefined;
  let offSession: (() => void) | undefined;
  function detach() {
    offSession?.();
    offSession = undefined;
    held?.release();
    held = undefined;
    sessionId = undefined;
  }
  function invalidate() {
    if (!alive || !attached || lifetime.signal.aborted) return;
    version++;
    observation = undefined;
    error = null;
    void read();
    tell();
  }
  function sessionFor(record: JobView) {
    return catalog.getSnapshot().sessions.find(s => s.kind === "job" &&
      s.scope.user === record.scope.user && s.scope.chat === record.scope.chat &&
      (s.id === record.scope.session || s.scope.job === ref.id || s.scope.legacyId === ref.id));
  }
  function watchSession(record: JobView) {
    const id = sessionFor(record)?.id ?? record.scope.session;
    if (jobEnded(record.state)) return detach();
    if (!id || sessionId === id) return;
    detach();
    sessionId = id;
    const handle = held = acquireSession(catalog, id);
    void handle.opening.then(session => {
      if (handle !== held) return;
      let last = progress(session);
      offSession = session.subscribe(() => {
        const current = progress(session);
        if (current === last) return;
        last = current;
        invalidate();
      });
      // Cover a change between the first record and attaching to the session.
      invalidate();
    }).catch(err => {
      if (held !== handle) return;
      problem = errorWords(err);
      tell();
    });
  }

  function tell() {
    if (!alive) return;
    const at = version;
    const current = () => alive && attached && !reading && !again && !problem && version === at;
    onChange({ job, session: job ? sessionFor(job) : undefined, spent: job?.usage ?? null, error: current() ? error : null, problem,
      current, lifetime: lifetime.signal, request: link.signal, connection, observation: current() ? observation : undefined });
  }
  function release(words: string | null, permanent = false) {
    detach();
    attached = false;
    version++;
    link.abort();
    if (permanent) lifetime.abort();
    reading?.abort();
    reading = undefined;
    again = false;
    observation = undefined;
    error = null;
    job = null;
    problem = words;
    tell();
  }
  async function read() {
    if (!alive || !attached) return;
    if (reading) {
      again = true;
      return;
    }
    const at = version;
    const request = new AbortController();
    const stopDeadline = deadline(timers, PAGE_DEFAULTS.startMs, request);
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
        scope = next.scope;
        job = next;
        problem = null;
        watchSession(next);
      }
    } catch (err) {
      if (request !== reading || !alive) return;
      if (err instanceof RpeError && [401, 403, 404, 409, 410].includes(err.status)) {
        return release(err.message, true);
      }
      problem = errorWords(err);
    } finally {
      stopDeadline();
    }
    reading = undefined;
    tell();
    if (again) {
      again = false;
      void read();
    }
  }
  // Attach first. One catch-up read is enough, including after a drawer nap.
  const attach = () => {
    if (!alive || attached || lifetime.signal.aborted) return;
    if (link.signal.aborted) {
      link = new AbortController();
      connection++;
    }
    attached = true;
    void read();
  };
  const fingerprint = () => catalogRevision(catalog, "job", ref.chat, ref.id);
  let previous = fingerprint();
  const update = () => {
    const now = fingerprint();
    if (catalog.getSnapshot().status !== "live") {
      if (attached) release(null);
    } else if (!attached) attach();
    else if (previous !== now) invalidate();
    previous = now;
  };
  const stops = [catalog.subscribe(update), client.state.subscribe(state => {
    if (state.phase === "signed-out" || state.phase === "failed") release(state.error, state.phase === "signed-out");
    else if (state.phase === "connecting" && attached) release(null);
  })];
  update();
  tell();
  return Object.assign(() => {
    alive = false;
    release(null, true);
    for (const stop of stops) stop();
  }, { refresh: read });
}

function progress(client: SessionClient) {
  const { status, taskGraph, pendingApprovals, pendingQuestions } = client.getSnapshot();
  return JSON.stringify([status, Object.keys(taskGraph.tasks), pendingApprovals.map(g => g.digest), pendingQuestions.map(q => q.key)]);
}
