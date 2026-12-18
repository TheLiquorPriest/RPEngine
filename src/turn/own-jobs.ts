// The user's own jobs (the owner's ruling for patch 3.2.1.3.01: "jobs should have the full reach"): a job he starts himself reaches the
// Assistant's families as a thread does. Which jobs: those RPH's record says he started (`startedBy` "user") and that are tied to no
// turn. A turn's runs never are; a job an agent starts with `job_start`, inside a turn's run or inside one of his jobs, is started by
// that agent, so it is not; a job the Assistant starts with `owner_job_start` is started as his. RPH tells RPE of each job as it
// changes, its first word as it is queued, before its run builds its tools (`told`); a job RPE was not told of since it started (one
// that goes on after a restart) is found by its session in the job records RPH keeps in RPE's store. They are read there, never
// through RPH's jobs: RPH builds the tools of a job a restart cut off while it finds those jobs, and its jobs wait for that finding.
//
// Each such job is kept by its session in the harness area's `own_job` table from its first word (`expect` claims it, before RPH is
// asked to start it), so it is known as his after a restart. The table's `gate` column is left from an earlier build, which kept a
// choice there that nothing reads now: a new row writes 1.

import type { PgDb } from "../app";
import type { Log } from "rp-harness/contracts";
import type { JobRecords, JobView, RunScope } from "../app/host-contracts";
import type { Writes } from "./kv";

/** A start that waits for RPH's first word of the job it starts: it is claimed by the first job of his of that chat and definition RPH tells of. */
export interface Expected {
  user: string;
  chat: string | null;
  agent: string;
}

export interface OwnJobsDeps {
  db: PgDb;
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
  /** The sessions a start of his claimed before RPH told of their job (`reaches`), until their rows are written. */
  readonly #claimed = new Set<string>();
  readonly #expected: Expected[] = [];
  readonly #assigned = new Map<string, { run: string; agent: string; chat?: string; current(): boolean }>();

  assign(scope: { user: string; session: string; chat: string | undefined }, run: string, agent: string, current: () => boolean) {
    const key = `${scope.user}\u0000${scope.session}`;
    if (this.#assigned.has(key) || this.#known.has(key)) throw new Error("conflict");
    const entry = { run, agent, chat: scope.chat, current };
    this.#assigned.set(key, entry);
    return () => { if (this.#assigned.get(key) === entry) this.#assigned.delete(key); };
  }

  constructor(deps: OwnJobsDeps) {
    this.#d = deps;
  }

  /** Before he starts a job (the Jobs page, or the Assistant's `owner_job_start`). Undo it with `forget` where RPH started nothing. */
  expect(start: Expected): Expected {
    this.#expected.push(start);
    return start;
  }

  forget(start: Expected): void {
    const at = this.#expected.indexOf(start);
    if (at >= 0) this.#expected.splice(at, 1);
  }

  /**
   * RPH's word of a job, as it changes: a job of his own is known from here, and kept. Its first word comes as it is queued, after RPH
   * has built its run's tools: a start of his claimed the session then (`reaches`), or claims it now.
   */
  told(view: JobView): void {
    const key = `${view.scope.user}\u0000${view.scope.session}`;
    const own = view.startedBy === "user" && view.scope.turn === undefined;
    const assignment = this.#assigned.get(key);
    if (assignment && (!own || !assignment.current() || assignment.run !== view.id
      || assignment.agent !== view.agent || assignment.chat !== view.scope.chat)) return;
    const known = this.#known.get(key);
    if (known !== undefined && known.job !== "") return;
    this.#known.set(key, { own, job: view.id });
    if (!own) return;
    if (!assignment && !this.#claimed.delete(key) && this.#claim(view.scope.user, view.scope.chat ?? null, view.agent) === undefined) return;
    const { user, session } = view.scope;
    this.#d.writes
      .run(async (db) => await db.run('INSERT INTO own_job ("user", session, job, gate, started) VALUES ($1, $2, $3, 1, $4) ON CONFLICT ("user", session) DO NOTHING', [user, session, view.id, this.#d.now()]), "keeping a job of yours")
      .catch((error: unknown) => this.#d.log.error("A job of yours could not be kept: after a restart it is not known as yours.", { job: view.id, error: error instanceof Error ? error.message : String(error) }));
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
   * claims the start. Else RPH's records, newest first, say who started it (a job that goes on after a restart).
   */
  async reaches(scope: RunScope): Promise<boolean> {
    if (scope.turn !== undefined) return false;
    const key = `${scope.user}\u0000${scope.session}`;
    const assigned = this.#assigned.get(key);
    if (assigned) return assigned.chat === scope.chat && assigned.current();
    const known = this.#known.get(key);
    if (known !== undefined) return known.own;
    const row = await this.#d.db.get<{ n: number }>('SELECT count(*)::bigint AS n FROM own_job WHERE "user" = $1 AND session = $2', [scope.user, scope.session]);
    if (row?.n === 1) return true;
    const start = this.#claim(scope.user, scope.chat ?? null);
    if (start !== undefined) {
      this.#known.set(key, { own: true, job: "" });
      this.#claimed.add(key);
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
}
