// The jobs RPH runs, as RPE keeps its one record of each (plan §13.5, Appendix B `job`): RPH's own record
// (its view, kept through the store port's typed part, `kv.ts`), with its chat, the turn that started it
// (none for his own) and when the store recorded its end (`endJob`, in the same write as RPH's word that
// it ended), so what the job recorded takes effect just before the first turn to begin after it (plan
// §10.9); that turn is told how the job ended, and the store's record of when it ended places both alike.

import type { PgDb, PgQueryable, PgTx } from "../app";
import type { JobState, JobView } from "../app/host-contracts";
import { type Infer, jobRow, liveKind, shape } from "../app";
import type { ConfigRead } from "../app/config-read";
import { PAGE_SETTINGS } from "../app/page-settings";
import { PAGE_SETTING_DEFS } from "../shared/page-settings";
import { pgTextArray } from "../store/pg-sql";
import { placeIn, placeOf } from "./kv";

/** A job's change of state (started, held, paused, carried on, ended, stopped at a limit), told to every page that follows his jobs (`LIVE_JOBS`), in every chat, by its row: a page that has the job open reads it whole by its id. */
export const JOB_KIND = liveKind("job", { data: shape.object({ job: jobRow }), does: "One of his jobs changed: its row as a list shows it now; its whole is read by its id." });

/** The characters of a job's brief the Jobs list shows (`pages.briefChars`), as the shared levels set it. */
const BRIEF_CHARS = PAGE_SETTINGS.find((s) => s.key === PAGE_SETTING_DEFS.briefChars.key);

/**
 * A job as a list shows it, and no more (`jobRow`), for the jobs list and the word of a job's change: its brief's first characters, one
 * past those the Jobs list shows at the shared levels (`shared`) so a page marks a brief it cut; none of its report, what it wrote or what
 * its start was not given, which a page reads with the job whole.
 */
export function jobRowOf(job: JobView, shared: ConfigRead): Infer<typeof jobRow> {
  const briefChars = BRIEF_CHARS === undefined ? PAGE_SETTING_DEFS.briefChars.default : (shared.value(BRIEF_CHARS) as number);
  return {
    id: job.id,
    agent: job.agent,
    brief: job.brief.slice(0, briefChars + 1),
    state: job.state,
    scope: job.scope,
    startedBy: job.startedBy,
    started: job.started,
    ...(job.ended !== undefined ? { ended: job.ended } : {}),
    usage: job.usage,
    ...(job.limit !== undefined ? { limit: job.limit } : {}),
    ...(job.stoppedBy !== undefined ? { stoppedBy: job.stoppedBy } : {}),
    ...(job.attach !== undefined ? { attach: job.attach } : {}),
    ...(job.limits !== undefined ? { limits: job.limits } : {}),
  };
}

/** A job that has ended: its view as RPH last kept it, and when the store recorded its end. */
export interface EndedJob {
  view: JobView;
  ended: number;
}

/** A job the earlier build ran, as the migration carries it into RPE's job history: its chat, the turn of RPE it belonged to (null: none), its agent and whole task, how it ended, who started it, when, what it spent as that build counted it, and its report and transcript. */
export interface CarriedJob {
  id: string;
  chat: string;
  turn: string | null;
  agent: string;
  brief: string;
  state: "ended" | "failed" | "cancelled";
  startedBy: "user" | { agent: string; role: string };
  started: number;
  ended: number;
  usage: { tokensIn: number; tokensOut: number; calls?: number };
  report: string | null;
  transcript: string | null;
}

/** How a carried job ended, as RPH's states say it. */
const CARRIED_STATES: Readonly<Record<CarriedJob["state"], JobState>> = { ended: "done", failed: "failed", cancelled: "cancelled" };

/**
 * Writes one job the migration carried as a row of the job table: a record the Jobs page lists, marked `carried`, with its transcript
 * beside its report, its turn kept where it belonged to one. Its end is not recorded as the store's (`ended` stays empty): it recorded
 * nothing in RPE, so no turn is told of it and nothing of it is placed. A job already there is left as it is.
 */
export async function carryJob(into: PgQueryable, user: string, job: CarriedJob): Promise<void> {
  const view: JobView & { carried: true; transcript?: string } = {
    id: job.id,
    agent: job.agent,
    brief: job.brief,
    state: CARRIED_STATES[job.state],
    scope: { user, chat: job.chat, session: "carried", ...(job.turn !== null ? { turn: job.turn } : {}) },
    startedBy: job.startedBy === "user" ? "user" : { id: job.startedBy.agent, definition: job.startedBy.role },
    started: job.started,
    ended: job.ended,
    usage: { calls: job.usage.calls ?? 0, input: job.usage.tokensIn, cacheRead: 0, cacheWrite: 0, output: job.usage.tokensOut },
    ...(job.report !== null ? { report: job.report } : {}),
    carried: true,
    ...(job.transcript !== null ? { transcript: job.transcript } : {}),
  };
  await into.run(
    'INSERT INTO job ("user", id, started, chat, turn, state, value) VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT ("user", id) DO NOTHING',
    [user, view.id, view.started, job.chat, job.turn, view.state, JSON.stringify(view)],
  );
}

/** The chat's jobs whose end the store recorded at or after `from` and before `to`, the earliest end first. */
export async function jobsEndedBetween(db: PgQueryable, user: string, chat: string, from: number, to: number): Promise<EndedJob[]> {
  return (await db.all<{ value: string; ended: number }>(
    'SELECT value, ended FROM job WHERE "user" = $1 AND chat = $2 AND value IS NOT NULL AND ended >= $3 AND ended < $4 ORDER BY ended, id',
    [user, chat, from, to],
  )).map((r) => ({ view: JSON.parse(r.value) as JobView, ended: r.ended }));
}

/**
 * The jobs started under any of these turns, the first started first, each as RPH last kept it: read through each job's own record,
 * which names the turn that started it. A carried job's transcript is left in the database, as a list of jobs leaves it.
 */
export async function jobsOfTurns(db: PgQueryable, user: string, turns: readonly string[]): Promise<JobView[]> {
  if (turns.length === 0) return [];
  return (await db.all<{ value: string }>(
    `SELECT ((value::jsonb) - 'transcript')::text AS value FROM job WHERE "user" = $1 AND value IS NOT NULL AND turn = ANY(${pgTextArray("$2")}) ORDER BY started, id`,
    [user, JSON.stringify(turns)],
  )).map((r) => JSON.parse(r.value) as JobView);
}

/**
 * The user's jobs that ended and keep fewer rows of model calls (`usage.ts`) than the calls their use tells (none, where a job told no
 * use), the first started first, each as RPH last kept it: the jobs whose own kept traces a reading in of past use has still to read.
 * A job runs in a session of its own, and its records are kept under that session (in the turn's folder there, for a job a turn
 * started), apart from the records of the turn's own runs. A job a migration carried has no trace of RPE's, and is none of them.
 */
export async function jobsShortOfCalls(db: PgQueryable, user: string): Promise<JobView[]> {
  return (await db.all<{ value: string }>(
    `SELECT j.value AS value FROM job j
     WHERE j."user" = $1 AND j.value IS NOT NULL
       AND ((j.value::jsonb)->>'ended') IS NOT NULL
       AND ((j.value::jsonb)->>'carried') IS NULL
       AND (SELECT count(*)::bigint FROM call c WHERE c."user" = j."user" AND c.run = j.id) < COALESCE(((j.value::jsonb)->'usage'->>'calls')::bigint, 1)
     ORDER BY j.started, j.id`,
    [user],
  )).map((r) => JSON.parse(r.value) as JobView);
}

/**
 * A page of the user's jobs among `ids` (one chat's bootstrap jobs), the newest started first, read from the one record in one query:
 * at most `limit` from after the place `after` names (a page's `next`, `<started>~<id>`), and the place of its last when more follow.
 */
export async function jobsAmong(db: PgQueryable, user: string, ids: readonly string[], limit: number, after?: string): Promise<{ jobs: JobView[]; next: string | null }> {
  if (ids.length === 0) return { jobs: [], next: null };
  const from = after === undefined ? null : placeIn(after);
  const args: (string | number)[] = [user, JSON.stringify(ids)];
  let cursorClause = "";
  if (from !== null) {
    args.push(from.started, from.id);
    const sIdx = args.length - 1;
    const iIdx = args.length;
    cursorClause = ` AND (started < $${sIdx} OR (started = $${sIdx} AND id < $${iIdx}))`;
  }
  args.push(limit + 1);
  const rows = (await db.all<{ value: string }>(
    `SELECT value FROM job WHERE "user" = $1 AND value IS NOT NULL AND id = ANY(${pgTextArray("$2")})${cursorClause} ORDER BY started DESC, id DESC LIMIT $${args.length}`,
    args,
  )).map((r) => JSON.parse(r.value) as JobView);
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return { jobs: page, next: rows.length > limit && last !== undefined ? placeOf(last) : null };
}
