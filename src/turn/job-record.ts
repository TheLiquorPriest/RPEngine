// §5.7. The record is a point read of the job writer's last commit.
// A run id alone cannot select a generation from usage, waits or traces.
import { type CallAuth, type Infer, jobView, problemsOf, RouteError, runScope, shape } from "../app";
import { SERVER_SETTING_DEFS } from "../app/config";
import { isRecord } from "../shared/json";
import { digest, EvidenceError, requireEvidence, same } from "./evidence/scope";
import { livePress, ownerPage, ownerScope } from "./authority/owner";
import { jobFailure } from "./job-failure";
import type { JobRoutesDeps } from "./job-routes";

const id = shape.text({ blank: false });
const opt = shape.optional;
export const recordQuery = { generation: opt(id), rev: opt(id), session: opt(id), chat: opt(id), turn: opt(shape.turnId()) };
export const recordReply = shape.object({
  job: jobView,
  observation: shape.nullable(shape.object({
    job: id, scope: runScope,
    press: shape.object({ generation: id, rev: id, chat: shape.nullable(id), epoch: id, attempt: id, turn: opt(id), run: opt(id) }),
  })),
  lastCallError: shape.nullable(shape.text()),
});

type Selection = { generation?: string; rev?: string; session?: string; chat?: string; turn?: string };
type Job = Infer<typeof jobView>;
type Reply = Infer<typeof recordReply>;

function publicJob(value: unknown): value is Job {
  return problemsOf(jobView, value).length === 0;
}

function checked(job: Job, query: Selection) {
  const { id, target, scope, asks, state } = job;
  requireEvidence(id.trim() && scope.session.trim() && (scope.chat === undefined || scope.chat.trim())
    && (scope.turn === undefined || scope.turn.trim()), "unavailable");
  const waiting = state === "queued" || state === "held";
  const active = waiting || state === "running" || state === "asking";
  if (query.session !== undefined || query.chat !== undefined || query.turn !== undefined) {
    requireEvidence(scope.session === query.session && scope.chat === query.chat && scope.turn === query.turn, "stale");
  }
  requireEvidence((query.generation === undefined || query.generation === target?.generation)
    && (query.rev === undefined || query.rev === target?.rev), "stale");
  if (target) {
    requireEvidence(target.job === id && target.rev.trim() && target.generation.trim()
      && (waiting ? target.run === null : target.run === id || state === "cancelled" && target.run === null), "stale");
  }
  if (asks?.target) {
    const { question, questionRev, ...parent } = asks.target;
    requireEvidence(state === "asking" && target && same(parent, target) && question.trim() && questionRev.trim(), "stale");
  }
  return active && job.ended === undefined && (state !== "asking" || asks?.target !== undefined);
}

export function jobPoint(store: JobRoutesDeps["turns"]["store"], user: string, id: string, bytes: number) {
  // Bound the value before it crosses SQLite. The lane independently
  // validates the indexed owner, start, placement, session and turn.
  const seek = store.db.query<{ value: string | null; matches: number | null }, [number, string, string]>(
    `SELECT CASE WHEN octet_length(value)<=?1 THEN value END AS value,
      CASE WHEN octet_length(value)<=?1 THEN
        json_extract(value,'$.state')=state AND json_extract(value,'$.started')=started
        AND json_extract(value,'$.scope.chat') IS nullif(chat,'') AND json_extract(value,'$.scope.turn') IS turn
      END AS matches FROM job WHERE user=?2 AND id=?3 AND value IS NOT NULL`);
  const row = seek.get(bytes, user, id);
  if (!row) throw new RouteError(404, "absent");
  if (row.value === null) throw new RouteError(413, "oversize");
  requireEvidence(row.matches === 1, "stale");
  const value: unknown = JSON.parse(row.value);
  requireEvidence(isRecord(value), "unavailable");
  const { memberIds: _members, transcript: _transcript, carried: _carried, work: _work, ...job } = value;
  requireEvidence(publicJob(job) && job.id === id && job.scope.user === user, "unavailable");
  const size = Buffer.byteLength(row.value);
  return { job, size, get stamp() { return digest(value); }, current() {
    const end = seek.get(size, user, id);
    return end?.matches === 1 && end.value === row.value;
  } };
}

export async function readJobRecord({ turns, shared }: JobRoutesDeps, call: { auth: CallAuth; user: string; signal: AbortSignal },
  id: string, query: Selection): Promise<Reply> {
  const { user, auth, signal } = call;
  const { authority, store } = turns;
  try {
    signal.throwIfAborted();
    const owner = authority?.current();
    requireEvidence(auth.user === user && (!authority || auth.credential && owner?.user === user), "forbidden");
    const limits = authority?.jobReadLimits();
    const bytes = limits ? limits.bytes : shared().value(SERVER_SETTING_DEFS.boardReadBytes);
    requireEvidence(typeof bytes === "number" && bytes > 0 && Number.isSafeInteger(bytes), "unavailable");
    const bounded = (reply: Reply) => {
      if (Buffer.byteLength(JSON.stringify(reply)) > bytes) throw new RouteError(413, "oversize");
      return reply;
    };
    const input = Buffer.byteLength(JSON.stringify([id, query]));
    if (input > bytes) throw new RouteError(413, "oversize");

    const point = jobPoint(store, user, id, Math.min(bytes, limits?.documentBytes ?? bytes));
    const { job, size, current } = point;
    const { session, chat, turn } = job.scope;
    if (!authority) {
      ownerPage(turns.app, auth, user, signal);
      const active = checked(job, query);
      if (!active) return bounded({ job, observation: null, lastCallError: null });
      const live = turns.harness.live.running(user).find(v => v.what === "job" && v.run === id && same(v.scope, job.scope));
      const { path, generation } = ownerScope(job.scope);
      const press = live ? livePress(live) : { generation: job.target?.generation ?? generation, rev: job.target?.rev ?? point.stamp,
        chat: chat ?? null, epoch: path.epoch, turn, run: job.target?.run ?? undefined, attempt: path.attempt };
      requireEvidence(current(), "stale");
      return bounded({ job, observation: { job: id, scope: job.scope,
        press: { ...press, attempt: press.attempt ?? press.generation } }, lastCallError: null });
    }
    requireEvidence(owner, "forbidden");
    const result = await authority.read(auth, {
      kind: "run", operation: "run-heads", depth: "summary", id, run: id, session, turn, chat: chat ?? null,
      generation: owner.generation,
    }, signal, async scope => {
      requireEvidence(scope.user === user && scope.session === session && Object.hasOwn(scope, "chat")
        && scope.chat === chat && scope.turn === turn && scope.path.turn === turn && scope.generation === owner.generation, "stale");
      const active = checked(job, query);
      if (job.state === "failed") {
        // A missing trace cannot invalidate an independently authorized job.
        const reply = Buffer.byteLength(JSON.stringify({ job, observation: null, lastCallError: "" }));
        const remaining = bytes - input - 2 * size - reply;
        try {
          return { diagnostic: await jobFailure(turns, authority, auth, signal, scope, job, remaining) };
        } catch {
          signal.throwIfAborted();
          return;
        }
      }
      const { target } = job;
      const { attempt, epoch } = scope.path;
      if (!active || !authority.steering || !target || target.generation !== scope.generation || !attempt) return;
      const pin = turns.env.owner?.live?.activation(scope, { kind: "job", id, generation: target.generation });
      if (!pin) return;
      return { pin, observation: { job: id, scope: job.scope,
        press: { generation: target.generation, rev: target.rev, chat: chat ?? null, epoch, attempt,
          ...(turn && { turn }), ...(target.run && { run: target.run }) } } };
    });
    signal.throwIfAborted();
    requireEvidence(current() && same(owner, authority.current())
      && !result?.pin?.signal.aborted, "stale");
    return bounded({ job, observation: result?.observation ?? null, lastCallError: result?.diagnostic?.() ?? null });
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof RouteError) throw error;
    if (error instanceof EvidenceError && error.code === "forbidden") throw new RouteError(403, error.code);
    if (error instanceof EvidenceError && error.code === "stale") throw new RouteError(409, error.code);
    throw new RouteError(503, "unavailable");
  }
}
