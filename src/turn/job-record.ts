// §5.7. The record is a point read of the job writer's last commit.
// A run id alone cannot select a generation from usage, waits or traces.
import { type CallAuth, type Infer, jobView, problemsOf, RouteError, runScope, shape } from "../app";
import { SERVER_SETTING_DEFS } from "../app/config";
import { isRecord } from "../shared/json";
import { JoinedTurnError, refuseJoined } from "../store";
import { digest, EvidenceError, requireEvidence, same } from "./evidence/scope";
import { livePress, ownerPage, ownerScope } from "./auth-scope";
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

export async function jobPoint(store: JobRoutesDeps["turns"]["store"], user: string, id: string, bytes: number) {
  // Bound the value before it crosses PostgreSQL. The lane independently
  // validates the indexed owner, start, placement, session and turn.
  const sql = `SELECT CASE WHEN octet_length(value)<=$1 THEN value END AS value,
      CASE WHEN octet_length(value)<=$1 THEN
        (public.rpe_json_text(value, 'state') = state
         AND (public.rpe_try_jsonb(value)->>'started')::bigint = started
         AND (public.rpe_try_jsonb(value)#>>'{scope,chat}') IS NOT DISTINCT FROM nullif(chat, '')
         AND (public.rpe_try_jsonb(value)#>>'{scope,turn}') IS NOT DISTINCT FROM turn)
      END AS matches FROM job WHERE "user"=$2 AND id=$3 AND value IS NOT NULL`;
  const row = await store.db.get<{ value: string | null; matches: boolean | null }>(sql, [bytes, user, id]);
  if (!row) throw new RouteError(404, "absent");
  if (row.value === null) throw new RouteError(413, "oversize");
  requireEvidence(row.matches === true, "stale");
  const value: unknown = JSON.parse(row.value);
  requireEvidence(isRecord(value), "unavailable");
  const { memberIds: _members, transcript: _transcript, carried: _carried, work: _work, ...job } = value;
  requireEvidence(publicJob(job) && job.id === id && job.scope.user === user, "unavailable");
  const size = Buffer.byteLength(row.value);
  return {
    job,
    size,
    get stamp() { return digest(value); },
    async current() {
      const end = await store.db.get<{ value: string | null; matches: boolean | null }>(sql, [size, user, id]);
      return end?.matches === true && end.value === row.value;
    },
  };
}

export async function readJobRecord({ turns, shared }: JobRoutesDeps, call: { auth: CallAuth; user: string; signal: AbortSignal },
  id: string, query: Selection): Promise<Reply> {
  const { user, auth, signal } = call;
  const { store } = turns;
  try {
    signal.throwIfAborted();
    requireEvidence(auth.user === user, "forbidden");
    const bytes = shared().value(SERVER_SETTING_DEFS.boardReadBytes);
    requireEvidence(typeof bytes === "number" && bytes > 0 && Number.isSafeInteger(bytes), "unavailable");
    const bounded = (reply: Reply) => {
      if (Buffer.byteLength(JSON.stringify(reply)) > bytes) throw new RouteError(413, "oversize");
      return reply;
    };
    const input = Buffer.byteLength(JSON.stringify([id, query]));
    if (input > bytes) throw new RouteError(413, "oversize");

    if (query.turn) {
      await ownerPage(turns.app, auth, user, signal);
      await refuseJoined(store.db, user, query.turn, query.chat);
    }
    const point = await jobPoint(store, user, id, bytes);
    const { job, size, current } = point;
    const { session, chat, turn } = job.scope;
    {
      await ownerPage(turns.app, auth, user, signal);
      const active = checked(job, query);
      if (!active) return bounded({ job, observation: null, lastCallError: null });
      const live = turns.harness.live.running(user).find(v => v.what === "job" && v.run === id && same(v.scope, job.scope));
      const { path, generation } = ownerScope(job.scope);
      const press = live ? livePress(live) : { generation: job.target?.generation ?? generation, rev: job.target?.rev ?? point.stamp,
        chat: chat ?? null, epoch: path.epoch, turn, run: job.target?.run ?? undefined, attempt: path.attempt };
      requireEvidence(await current(), "stale");
      return bounded({ job, observation: { job: id, scope: job.scope,
        press: { ...press, attempt: press.attempt ?? press.generation } }, lastCallError: null });
    }
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof RouteError || error instanceof JoinedTurnError) throw error;
    if (error instanceof EvidenceError && error.code === "forbidden") throw new RouteError(403, error.code);
    if (error instanceof EvidenceError && error.code === "stale") throw new RouteError(409, error.code);
    throw new RouteError(503, "unavailable");
  }
}
