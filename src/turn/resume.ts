// Going on with a turn that stopped before it finished, and with a job that failed or was cancelled (patch 3.2.1.3.06, the
// owner's word: a failure should not throw away an hour's work). RPH keeps the work and goes on with it (`Harness.resumable`,
// `TurnRequest.resume`, `JobsApi.resume`/`resumable`); RPE keeps the attempt in the chat, offers it under its reply, and asks Lumiverse
// for the reply again so that RPH can go on with it.
//
// RPE reaches RPH's resume through one seam (`ResumeSeam`), given to the lane: RPE's own copies of the shapes RPH gives for it, and
// four calls. Until RPE's pin moves to the RPH build that goes on with work, the seam the lane is built with (`harnessResumes`) knows
// no turn that can be gone on with, goes on with a job only as RPH does today (an interrupted one, as it stood), and refuses a resume
// of a turn, which it is never asked for while it knows none. Tests give a seam of their own.
//
// What of a turn stopped and can be gone on with is kept in RPE's database (`turn_halted`), one row by turn while it stands: the run
// that stopped, the message it wrote (where it went on with one), the cause RPH gave, and the Assistant's job that tried it first,
// which stays with the turn so that a turn is tried once, whatever becomes of the runs after it.

import type { Database } from "bun:sqlite";
import type { CallFailureKind, Effort, Harness, JobLimits, JobRefusal, JobView, LimitHit, ReplyError, ReplySink, Scope, TurnOutcome, TurnRequest, Usage } from "rp-harness/contract";
import type { Writes } from "./kv";
import type { HaltedShown } from "./shapes";

/** Why a turn's run ended without finishing its work: a failure after its tries, a stop, one of the turn's limits, a restart that cut it off. */
export type HaltCause = "failed" | "stopped" | "limit" | "restart";

/** A whole answer of the lead's in the work a resume goes on with: a point the work can go back to (`call` counts the lead's whole answers, from 1; `tools`, what it called). */
export interface ResumePoint {
  call: number;
  at: number;
  tools: string[];
}

/** More of the turn's own limits for the run that goes on, added to what they are. */
export interface TurnMore {
  calls?: number;
  tokensIn?: number;
  tokensOut?: number;
  toolRounds?: number;
  seconds?: number;
}

/** Why a resume did not go on: nothing of the turn can be gone on with; it left the path or a later run let it go; a run is under way; no such point; a connection named none of his. */
export type ResumeRefusal = { refused: "none" } | { refused: "left" } | { refused: "running" } | { refused: "point"; call: number } | { refused: "connection"; connection: string };

/** A reply's error as RPH gives it once it goes on with work: a refusal of the provider's carries its category and connection, and a resume refused says why. */
export type HaltError = Omit<ReplyError, "code" | "broke"> & {
  code: ReplyError["code"] | "resume";
  broke?: { failure: CallFailureKind | "refused"; tries: number; category?: string; connection?: string };
  resume?: ResumeRefusal;
};

/** A turn's run that ended unfinished and can be gone on with, as RPH answers it. */
export interface ResumableTurn {
  scope: Scope & { turn: string };
  cause: HaltCause;
  error?: HaltError;
  limit?: LimitHit;
  at: number;
  calls: number;
  usage: Usage;
  ms: number;
  shown: string;
  lead: { definition: string; connection: string; model: string; effort?: Effort };
  points: ResumePoint[];
  whole: boolean;
}

/** How a resumed run goes on, each absent as it stood; `shown` is RPE's own word on the reply already shown (`keep`: the rest is written after it). */
export interface ResumeOptions {
  connection?: string;
  model?: string;
  effort?: Effort;
  from?: number;
  more?: TurnMore;
  shown?: "keep" | "drop";
}

/** How a job that is gone on with goes on, each absent as it stood. */
export interface JobResumeOptions {
  connection?: string;
  model?: string;
  effort?: Effort;
  from?: number;
  more?: JobLimits;
}

/** Why a job was not gone on with: RPH's refusals, and a point its work does not hold. */
export type JobResumeRefusal = JobRefusal | { refused: "point"; id: string; call: number };

/** RPH's resume as the lane reaches it. */
export interface ResumeSeam {
  /** Whether this build's harness goes on with a turn at all: the lane keeps no attempt for it where it does not. */
  readonly turns: boolean;
  /** The newest run of the scope's session that can be gone on with; none where nothing can. A read. */
  resumable(scope: Scope): Promise<ResumableTurn | undefined>;
  /** Plays the request as going on with its turn's last run (`TurnRequest.resume`). */
  answer(request: TurnRequest, resume: ResumeOptions, sink: ReplySink, signal: AbortSignal): Promise<TurnOutcome>;
  /** Goes on with a job that was interrupted, failed or was cancelled. */
  jobResume(user: string, id: string, options: JobResumeOptions): Promise<JobView | JobResumeRefusal>;
  /** What of a job can be gone on with: its points, and whether its work is whole. */
  jobResumable(user: string, id: string): Promise<{ points: ResumePoint[]; whole: boolean } | JobResumeRefusal>;
}

/**
 * The seam over the harness this build is pinned to, which keeps no turn's work to go on with: no turn is resumable, a turn's resume is
 * refused (never asked for while none is), and a job goes on only as it stood, interrupted, as `JobsApi.resume` takes it. Wired to
 * `Harness.resumable`, `TurnRequest.resume` and the widened `JobsApi.resume`/`resumable` when the pin moves.
 */
export function harnessResumes(harness: () => Harness): ResumeSeam {
  return {
    turns: false,
    resumable: async () => undefined,
    answer: async () => {
      throw new Error("This build's harness cannot go on with a turn's work.");
    },
    jobResume: async (user, id, options) => {
      if (Object.values(options).some((value) => value !== undefined)) throw new Error("This build's harness goes on with a job only as it stood.");
      return await harness().jobs.resume(user, id);
    },
    jobResumable: async (user, id): Promise<{ points: ResumePoint[]; whole: boolean } | JobResumeRefusal> => {
      const job = await harness().jobs.get(user, id);
      if (job === undefined) return { refused: "no-job", id };
      return job.state === "interrupted" ? { points: [], whole: true } : { refused: "state", id, state: job.state, applies: ["interrupted"] };
    },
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
    tried: row.tried,
  };
}
