// The user's own jobs (the owner's ruling for patch 3.2.1.3.01: "jobs should have the full reach"): a job he starts himself reaches the
// Assistant's families as a thread does. Which jobs: those RPH's record says he started (`startedBy` "user") and that are tied to no
// turn. A turn's runs never are; a job an agent starts with `job_start`, inside a turn's run or inside one of his jobs, is started by
// that agent, so it is not; a job the Assistant starts with `owner_job_start` is started as his. RPH tells RPE of each job as it
// changes, its first word as it is queued, before its run builds its tools (`told`); a job RPE was not told of since it started (one
// that goes on after a restart) is found by its session in the job records RPH keeps in RPE's store. They are read there, never
// through RPH's jobs: RPH builds the tools of a job a restart cut off while it finds those jobs, and its jobs wait for that finding.
//
// Each such job has a spoiler gate of its own, chosen at its start (`expect`, before RPH is asked to start it) and kept with it in the
// harness area's `own_job` table: the Assistant's gated reads and the view `talk:gate` answer the job by it. A job with no gate kept (one
// started before the patch, or by something that chose none) reads as shut.

import type { Database } from "bun:sqlite";
import type { JobRecords, JobView, Log, RunScope } from "rp-harness/contract";
import type { Writes } from "./kv";

/** A start that waits for RPH's first word of the job it starts: its gate goes with the first job of his of that chat and definition RPH tells of. */
export interface Expected {
  user: string;
  chat: string | null;
  agent: string;
  gate: boolean;
}

export interface OwnJobsDeps {
  db: Database;
  writes: Writes;
  log: Log;
  now(): number;
  /** The job records RPH keeps in RPE's store (`StorePort.jobs`): where a job RPE was not told of is looked for. */
  jobs(): Pick<JobRecords, "list">;
}

/** How many of RPH's job records one look reads at a time, newest first. */
const LOOK_PAGE = 50;

export class OwnJobs {
  readonly #d: OwnJobsDeps;
  /** By user and session: whether the run is a job of his own, and its job. */
  readonly #known = new Map<string, { own: boolean; job: string }>();
  /** The gates of the jobs told of since RPE started, before their rows are written. */
  readonly #gates = new Map<string, boolean>();
  readonly #expected: Expected[] = [];

  constructor(deps: OwnJobsDeps) {
    this.#d = deps;
  }

  /** Before he starts a job (the Jobs page, or the Assistant's `owner_job_start`): the gate it is to have. Undo it with `forget` where RPH started nothing. */
  expect(start: Expected): Expected {
    this.#expected.push(start);
    return start;
  }

  forget(start: Expected): void {
    const at = this.#expected.indexOf(start);
    if (at >= 0) this.#expected.splice(at, 1);
  }

  /**
   * RPH's word of a job, as it changes: a job of his own is known from here, and its gate kept with it. Its first word comes as it is
   * queued, after RPH has built its run's tools: a start of his claimed the session then (`reaches`), and the gate goes with it.
   */
  told(view: JobView): void {
    const key = `${view.scope.user}\u0000${view.scope.session}`;
    const own = view.startedBy === "user" && view.scope.turn === undefined;
    const known = this.#known.get(key);
    if (known !== undefined && known.job !== "") return;
    this.#known.set(key, { own, job: view.id });
    if (!own) return;
    let gate = this.#gates.get(key);
    if (gate === undefined) {
      const start = this.#claim(view.scope.user, view.scope.chat ?? null, view.agent);
      if (start === undefined) return;
      gate = start.gate;
      this.#gates.set(key, gate);
    }
    const { user, session } = view.scope;
    const open = gate;
    this.#d.writes
      .run((db) => db.run("INSERT OR IGNORE INTO own_job (user, session, job, gate, started) VALUES (?, ?, ?, ?, ?)", [user, session, view.id, open ? 1 : 0, this.#d.now()]), "keeping the spoiler gate of a job of yours")
      .catch((error: unknown) => this.#d.log.error("A job's spoiler gate could not be kept; it reads as shut.", { job: view.id, error: error instanceof Error ? error.message : String(error) }));
  }

  /** The first start of his waiting for its job of that chat (and definition, where known), taken from the waiting. */
  #claim(user: string, chat: string | null, agent?: string): Expected | undefined {
    const at = this.#expected.findIndex((e) => e.user === user && e.chat === chat && (agent === undefined || e.agent === agent));
    if (at < 0) return undefined;
    return this.#expected.splice(at, 1)[0];
  }

  /**
   * Whether a run is a job of his own: a run tied to a turn never is; a thread is the threads' own to say. RPH builds a job's tools before
   * it tells of the job: a run of a session RPE does not know yet, while a start of his of that chat waits for its job, is that job, and
   * takes the start's gate. Else RPH's records, newest first, say who started it (a job that goes on after a restart).
   */
  async reaches(scope: RunScope): Promise<boolean> {
    if (scope.turn !== undefined) return false;
    const key = `${scope.user}\u0000${scope.session}`;
    const known = this.#known.get(key);
    if (known !== undefined) return known.own;
    if (this.#d.db.query<{ n: number }, [string, string]>("SELECT count(*) AS n FROM own_job WHERE user = ? AND session = ?").get(scope.user, scope.session)?.n === 1) return true;
    const start = this.#claim(scope.user, scope.chat ?? null);
    if (start !== undefined) {
      this.#known.set(key, { own: true, job: "" });
      this.#gates.set(key, start.gate);
      return true;
    }
    const jobs = this.#d.jobs();
    let cursor: string | undefined;
    for (;;) {
      const page = await jobs.list({ user: scope.user }, { ...(scope.chat !== undefined ? { chat: scope.chat } : {}), limit: LOOK_PAGE, ...(cursor !== undefined ? { cursor } : {}) });
      const found = page.jobs.find((j) => j.scope.session === scope.session);
      if (found !== undefined) {
        const own = found.startedBy === "user" && found.scope.turn === undefined;
        this.#known.set(key, { own, job: found.id });
        return own;
      }
      if (page.next === undefined) return false;
      cursor = page.next;
    }
  }

  /** The spoiler gate of a job of his, as its start chose it; shut for a run that is no job of his, or one that kept no gate. */
  gate(scope: RunScope): boolean {
    const key = `${scope.user}\u0000${scope.session}`;
    const told = this.#gates.get(key);
    if (told !== undefined) return told && this.#known.get(key)?.own !== false;
    return this.#d.db.query<{ gate: number }, [string, string]>("SELECT gate FROM own_job WHERE user = ? AND session = ?").get(scope.user, scope.session)?.gate === 1;
  }

  /** The gate a job of his was started with, by its id; shut for one that kept none. */
  gateOfJob(user: string, job: string): boolean {
    for (const [key, at] of this.#known) if (at.job === job && key.startsWith(`${user}\u0000`)) return this.#gates.get(key) ?? this.gate({ user, session: key.slice(user.length + 1) });
    return this.#d.db.query<{ gate: number }, [string, string]>("SELECT gate FROM own_job WHERE user = ? AND job = ?").get(user, job)?.gate === 1;
  }
}
