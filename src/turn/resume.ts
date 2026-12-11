// Going on with a turn that stopped before it finished, and with a job that failed or was cancelled (patch 3.2.1.3.06, the
// owner's word: a failure should not throw away an hour's work). RPH keeps the work and goes on with it (`Harness.resumable`,
// `TurnRequest.resume`, `JobsApi.resume`/`resumable`); RPE keeps the attempt in the chat, offers it under its reply, and asks Lumiverse
// for the reply again so that RPH can go on with it.
//
// RPE reaches RPH's resume through one seam (`ResumeSeam`), given to the lane: four calls, over RPH's own shapes. The lane is built
// with the seam over the harness (`harnessResumes`); tests give a seam of their own.
//
// What of a turn stopped and can be gone on with is kept in RPE's database (`turn_halted`), one row by turn while it stands: the run
// that stopped, the message it wrote (where it went on with one), the cause RPH gave, and the Assistant's job that tried it first,
// which stays with the turn so that a turn is tried once, whatever becomes of the runs after it.

import type { Database } from "bun:sqlite";
import type { HaltCause, Harness, JobRefusal, JobResumeOptions, JobView, ReplySink, ResumableTurn, ResumeOptions, ResumePoint, Scope, TurnOutcome, TurnRequest } from "rp-harness/contract";
import type { Writes } from "./kv";
import type { HaltedShown } from "./shapes";

/** RPH's resume as the lane reaches it. */
export interface ResumeSeam {
  /** The newest run of the scope's session that can be gone on with; none where nothing can. A read. */
  resumable(scope: Scope): Promise<ResumableTurn | undefined>;
  /** Plays the request as going on with its turn's last run (`TurnRequest.resume`). */
  answer(request: TurnRequest, resume: ResumeOptions, sink: ReplySink, signal: AbortSignal): Promise<TurnOutcome>;
  /** Goes on with a job that was interrupted, failed or was cancelled. */
  jobResume(user: string, id: string, options: JobResumeOptions): Promise<JobView | JobRefusal>;
  /** What of a job can be gone on with: its points, and whether its work is whole. */
  jobResumable(user: string, id: string): Promise<{ points: ResumePoint[]; whole: boolean } | JobRefusal>;
}

/** The seam over the harness: `Harness.resumable`, `TurnRequest.resume`, and `JobsApi.resume`/`resumable`. */
export function harnessResumes(harness: () => Harness): ResumeSeam {
  return {
    resumable: (scope) => harness().resumable(scope),
    answer: (request, resume, sink, signal) => harness().answer({ ...request, resume }, sink, signal),
    jobResume: (user, id, options) => harness().jobs.resume(user, id, options),
    jobResumable: (user, id) => harness().jobs.resumable(user, id),
  };
}

/** A turn that stopped and can be gone on with, as RPE keeps it. */
export interface HaltedRow {
  user: string;
  turn: string;
  chat: string;
  /** The run that stopped: the turn's reply run as it stood. */
  run: string;
  session: string;
  /** The message its generation wrote (`RunRecord.target`); null where Lumiverse kept none. */
  message: string | null;
  cause: HaltCause;
  at: number;
  /** The Assistant's job that tried it first (`assistant.tryFirst`); null where none did. */
  tried: string | null;
}

interface HaltedDbRow {
  turn: string;
  chat: string;
  run: string;
  session: string;
  message: string | null;
  cause: string;
  at: number;
  tried: string | null;
}

const rowOf = (user: string, r: HaltedDbRow): HaltedRow => ({ user, turn: r.turn, chat: r.chat, run: r.run, session: r.session, message: r.message, cause: r.cause as HaltCause, at: r.at, tried: r.tried });

/** The turns of each chat that stopped and can be gone on with (`turn_halted`). */
export class HaltedTurns {
  constructor(
    private readonly db: Database,
    private readonly writes: Writes,
  ) {}

  /** One turn's row; null where it is not halted. */
  of(user: string, turn: string): HaltedRow | null {
    const r = this.db.query<HaltedDbRow, [string, string]>("SELECT turn, chat, run, session, message, cause, at, tried FROM turn_halted WHERE user = ? AND turn = ?").get(user, turn);
    return r === null ? null : rowOf(user, r);
  }

  /** A chat's halted turns, the newest first. */
  ofChat(user: string, chat: string): HaltedRow[] {
    return this.db.query<HaltedDbRow, [string, string]>("SELECT turn, chat, run, session, message, cause, at, tried FROM turn_halted WHERE user = ? AND chat = ? ORDER BY at DESC, turn").all(user, chat).map((r) => rowOf(user, r));
  }

  /** The halted turn whose generation wrote `message`; null where none did. */
  byMessage(user: string, chat: string, message: string): HaltedRow | null {
    const r = this.db.query<HaltedDbRow, [string, string, string]>("SELECT turn, chat, run, session, message, cause, at, tried FROM turn_halted WHERE user = ? AND chat = ? AND message = ? ORDER BY at DESC LIMIT 1").get(user, chat, message);
    return r === null ? null : rowOf(user, r);
  }

  /** Keeps a turn as halted, inside a queued write: the job that tried it first stays with it. */
  put(into: Database, row: Omit<HaltedRow, "tried">): void {
    into.run(
      `INSERT INTO turn_halted (user, turn, chat, run, session, message, cause, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (user, turn) DO UPDATE SET run = excluded.run, session = excluded.session, message = excluded.message, cause = excluded.cause, at = excluded.at`,
      [row.user, row.turn, row.chat, row.run, row.session, row.message, row.cause, row.at],
    );
  }

  /** The job that tries a turn first. */
  async tried(user: string, turn: string, job: string): Promise<void> {
    await this.writes.run((db) => db.run("UPDATE turn_halted SET tried = ? WHERE user = ? AND turn = ?", [job, user, turn]), "keeping the job that tries a turn first");
  }

  /** The turn is no longer halted, inside a queued write: let go, or gone on with to its end. */
  drop(into: Database, user: string, turn: string): void {
    into.run("DELETE FROM turn_halted WHERE user = ? AND turn = ?", [user, turn]);
  }
}

/** A halted turn as the routes, the line under its reply and the Assistant show it: its row, with what RPH keeps of it. */
export function haltedShownOf(row: HaltedRow, r: ResumableTurn): HaltedShown {
  return {
    turn: row.turn,
    message: row.message,
    cause: r.cause,
    ...(r.error !== undefined ? { error: r.error } : {}),
    ...(r.limit !== undefined ? { limit: r.limit } : {}),
    at: r.at,
    calls: r.calls,
    usage: r.usage,
    ms: r.ms,
    shown: r.shown,
    lead: r.lead,
    points: r.points,
    whole: r.whole,
    parked: r.parked,
    tried: row.tried,
  };
}
