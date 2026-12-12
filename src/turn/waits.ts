// Waits and stops that follow the harness's durable record (`LiveApi.waiting`, `Harness.resumable`,
// `harness.live.stopTurn`, `harness.live.running`, patch 4.01 task 4.99): waiting on a chat's previous
// run up to `previousRunMs`, routing stops through the harness so they reach parked pieces whose seat
// is not open, and deriving interrupted turn marks on startup from durable state alongside `leftGoing`.

import type { Database } from "bun:sqlite";
import type { Clock, FilesPort, Harness, JobView, LiveApi, Log } from "rp-harness/contract";

/** Options accepted by `harness.live.stopTurn` (e.g. `{ only: "owed", atNextRequest: true }`). */
export type StopTurnOptions = Parameters<LiveApi["stopTurn"]>[3];
import type { Store } from "../store";
import { storeUsers, type Writes } from "./kv";
import type { TurnMarks } from "./marks";
import type { HaltedRow, HaltedTurns, ResumeSeam } from "./resume";
import type { Run, RunRecord, Runs } from "./runs";
import { turnErrorWords } from "./turns";

export interface DurableInterruptedDeps {
  db: Database;
  writes: Writes;
  store: Store;
  runs: Runs;
  marks: TurnMarks;
  halted: HaltedTurns;
  resumes: ResumeSeam;
  harness: Harness;
  owner: string | null;
  skipTurns: ReadonlySet<string>;
  haltable: Readonly<Record<string, true>>;
  now: number;
}

/**
 * Discovers interrupted or parked turns from the harness's durable records (`LiveApi.waiting`,
 * `Harness.resumable` with `parked: true`), ensures their turns are marked `interrupted` in `turn_mark`,
 * and populates `turn_halted` where missing so Resume/stop find them immediately after a restart.
 */
export async function recordDurableInterrupted(deps: DurableInterruptedDeps): Promise<void> {
  const users = new Set<string>(storeUsers(deps.db));
  if (deps.owner !== null) users.add(deps.owner);

  const candidates = new Map<string, { user: string; chat: string; turn: string; session: string }>();
  for (const user of users) {
    const waiting = await deps.harness.live.waiting(user).catch(() => []);
    for (const w of waiting) {
      // Owed and off-stage jobs continue automatically across a restart via RPH's durable job recovery;
      // never mark an already-replied turn interrupted or halted because of a job wait (`4.59 (c)`).
      if (w.what === "job" || w.scope.chat === undefined || w.scope.turn === undefined) continue;
      const key = `${user}\0${w.scope.turn}`;
      if (!deps.skipTurns.has(key) && !candidates.has(key)) {
        // Standing-lead stretches park on the standing session (`st-author`, `st-gm`, …), while `rph.turn`
        // and `rph.spent` live on the turn run's root session (`latest.session`).
        const latest = deps.runs.ofTurn(user, w.scope.turn).at(-1);
        candidates.set(key, { user, chat: w.scope.chat, turn: w.scope.turn, session: latest?.session ?? w.scope.session });
      }
    }
  }
  const openTurns = deps.db.query<{ user: string; id: string }, []>("SELECT user, id FROM turn WHERE status = 'open'").all();
  for (const row of openTurns) {
    const key = `${row.user}\0${row.id}`;
    if (deps.skipTurns.has(key) || candidates.has(key)) continue;
    const latest = deps.runs.ofTurn(row.user, row.id).at(-1);
    if (latest === undefined || latest.released !== null || latest.status === "released") continue;
    if (deps.haltable[latest.kind] !== true || latest.held !== null) continue;
    candidates.set(key, { user: row.user, chat: latest.chat, turn: latest.turn, session: latest.session });
  }
  const storedHalts = deps.db.query<{ user: string; turn: string; chat: string; session: string }, []>("SELECT DISTINCT user, turn, chat, session FROM turn_halted").all();
  for (const h of storedHalts) {
    const key = `${h.user}\0${h.turn}`;
    if (!deps.skipTurns.has(key) && !candidates.has(key)) {
      candidates.set(key, h);
    }
  }

  const toMark: { user: string; turn: string; at: number }[] = [];
  const toHalt: Omit<HaltedRow, "tried">[] = [];
  for (const candidate of candidates.values()) {
    const userStore = deps.store.user(candidate.user);
    const turnRow = userStore.turn(candidate.turn);
    if (turnRow === null) continue;
    const halt = await deps.resumes.resumable({ user: candidate.user, chat: candidate.chat, session: candidate.session }).catch(() => undefined);
    if (halt === undefined || halt.scope.turn !== candidate.turn || !(halt.parked === true || (halt.cause === "restart" && turnRow.status === "open"))) continue;
    const latest = deps.runs.ofTurn(candidate.user, candidate.turn).at(-1);
    // An already-replied turn whose only remaining work is post-release owed work must NOT be marked
    // interrupted or halted (`4.59 (c)`): its owed work goes on automatically across restart.
    if (latest !== undefined && (latest.released !== null || latest.status === "released")) continue;
    if (deps.marks.ofTurn(candidate.user, candidate.turn).every((m) => m.kind !== "interrupted")) {
      toMark.push({ user: candidate.user, turn: candidate.turn, at: halt.at });
    }
    if (latest !== undefined && deps.haltable[latest.kind] === true && latest.held === null && deps.halted.of(candidate.user, candidate.turn) === null) {
      toHalt.push({
        user: candidate.user,
        turn: candidate.turn,
        chat: candidate.chat,
        run: latest.id,
        session: candidate.session,
        message: latest.target,
        cause: halt.cause,
        at: halt.at,
      });
    }
  }

  if (toMark.length === 0 && toHalt.length === 0) return;
  await deps.writes.run((db) => {
    for (const m of toMark) deps.marks.set(db, m.user, [m.turn], "interrupted", m.at);
    for (const h of toHalt) deps.halted.put(db, h);
  }, "recording interrupted turns from the harness");
}

export interface PreviousRunWaitDeps {
  user: string;
  chat: string;
  excludeTurn: string | null;
  before: readonly Run[];
  live: LiveApi;
  onJob?: (listener: (job: JobView) => void) => () => void;
  clock: Pick<Clock, "setTimeout" | "clearTimeout">;
  previousRunMs: number | null;
  progressLine: string | undefined;
  out: { progress(line: string): void };
  signal: AbortSignal;
  /** Whether a turn's reply has already released (post-release stretches belong to NextMessageGate, not previousRunWait). */
  isReleased?: (turn: string) => boolean;
  limitError(): Promise<Error>;
}

/**
 * Waits for a chat's previous runs (both in-memory `Run`s and live/waiting harness work) up to
 * `previousRunMs`, clearing any unrunning parked turns through `harness.live.stopTurn`, and stopping
 * timed-out work through the harness as well as aborting in-memory runs.
 * Post-release owed jobs and stretches are left to `NextMessageGate` (`turn.onNextMessage`), and
 * off-stage jobs are never paused or waited on.
 */
export async function previousRunWait(deps: PreviousRunWaitDeps): Promise<RunRecord[] | null> {
  const { user, chat, excludeTurn, before, live, onJob, clock, previousRunMs, progressLine, out, signal, isReleased, limitError } = deps;
  const activeRphRuns = () =>
    live.running(user).filter(
      (r) =>
        r.scope.chat === chat &&
        r.scope.turn !== excludeTurn &&
        (r.what === "turn" || (r.what === "stretch" && r.scope.turn !== undefined && isReleased?.(r.scope.turn) !== true)),
    );

  const waiting = await live.waiting(user, chat).catch(() => []);
  const activeTurns = new Set<string>([...before.map((r) => r.turn), ...activeRphRuns().flatMap((r) => (r.scope.turn === undefined ? [] : [r.scope.turn]))]);
  const parkedToClear = new Set<string>();
  for (const w of waiting) {
    if (w.what === "job" || w.scope.chat !== chat || w.scope.turn === undefined || w.scope.turn === excludeTurn) continue;
    if (isReleased?.(w.scope.turn) === true) continue;
    if (w.wait.on === "taken-up" || !activeTurns.has(w.scope.turn)) parkedToClear.add(w.scope.turn);
  }
  if (parkedToClear.size > 0) {
    await Promise.all([...parkedToClear].map((turn) => live.stopTurn(user, chat, turn).catch(() => false)));
  }

  const initialActive = activeRphRuns();
  if (before.length === 0 && initialActive.length === 0) return [];
  if (progressLine !== undefined) out.progress(progressLine);

  const going = new Set<Run>(before);
  const idle = Promise.withResolvers<void>();
  const isIdle = () => going.size === 0 && activeRphRuns().length === 0;
  const checkIdle = () => {
    if (isIdle()) idle.resolve();
  };
  for (const r of before) {
    void r.over.then(() => {
      going.delete(r);
      checkIdle();
    });
  }
  const unsubLive = live.subscribe({ user, chat }, () => checkIdle());
  const unsubJob = onJob?.(() => checkIdle()) ?? (() => undefined);
  checkIdle();

  const late = Promise.withResolvers<void>();
  const aborted = Promise.withResolvers<void>();
  const onAbort = () => aborted.resolve();
  if (signal.aborted) aborted.resolve();
  else signal.addEventListener("abort", onAbort, { once: true });
  const timer = previousRunMs === null ? undefined : clock.setTimeout(late.resolve, previousRunMs);
  try {
    await Promise.race([idle.promise, late.promise, aborted.promise]);
  } finally {
    signal.removeEventListener("abort", onAbort);
    unsubLive();
    unsubJob();
    if (timer !== undefined) clock.clearTimeout(timer);
  }
  if (signal.aborted) return null;
  if (isIdle()) return [];

  const stopped = [...going];
  const limit = await limitError();
  const turnsToStop = new Set<string>([...before.map((r) => r.turn), ...activeRphRuns().flatMap((r) => (r.scope.turn === undefined ? [] : [r.scope.turn]))]);
  for (const r of before) r.stop.abort(limit);
  await Promise.all([...turnsToStop].map((turn) => live.stopTurn(user, chat, turn).catch(() => false)));
  await Promise.all(before.map((r) => r.over));
  if (activeRphRuns().length > 0) {
    await new Promise<void>((resolve) => {
      const done = () => {
        if (activeRphRuns().length === 0) {
          unsub();
          resolve();
        }
      };
      const unsub = live.subscribe({ user, chat }, done);
      done();
    });
  }
  return stopped;
}

export interface StopTurnDeps {
  runs: Runs;
  harness: Harness;
  files: FilesPort;
  log: Log;
  stopGeneration(generation: string): Promise<boolean>;
}

/**
 * Stops a running or parked turn (even a released turn's stretch or a turn parked in a closed seat
 * database across a restart) and routes the stop through the harness. With `{ only: "owed" }`, stops
 * only post-reply owed work tagged with the turn without aborting an open lead run.
 */
export async function stopTurnThroughHarness(deps: StopTurnDeps, user: string, turn: string, options?: StopTurnOptions): Promise<boolean> {
  const run = deps.runs.running(user, turn);
  if (options?.only === "owed") {
    const chat =
      run?.chat ??
      deps.runs.ofTurn(user, turn).at(-1)?.chat ??
      deps.harness.live.running(user).find((r) => r.scope.turn === turn && r.scope.chat !== undefined)?.scope.chat ??
      (await deps.harness.live.waiting(user).catch(() => [])).find((w) => w.scope.turn === turn && w.scope.chat !== undefined)?.scope.chat;
    if (chat === undefined) return false;
    return await deps.harness.live.stopTurn(user, chat, turn, options);
  }
  if (run !== undefined) {
    if (run.finished === null && run.generation !== null) {
      const generation = run.generation;
      await deps.stopGeneration(generation).catch((error: unknown) =>
        deps.log.warn("Lumiverse could not be told to stop this turn's generation; the turn is stopped on RPE's side.", { turn, generation, error: error instanceof Error ? error.message : String(error) }),
      );
    }
    run.stop.abort(new Error(await turnErrorWords(deps.files, run, "player_stopped")));
    await deps.harness.live.stopTurn(user, run.chat, turn, options).catch((error: unknown) =>
      deps.log.warn("RPH could not stop this turn's remaining pieces.", { turn, chat: run.chat, error: error instanceof Error ? error.message : String(error) }),
    );
    return true;
  }
  const chat =
    deps.runs.ofTurn(user, turn).at(-1)?.chat ??
    deps.harness.live.running(user).find((r) => r.scope.turn === turn && r.scope.chat !== undefined)?.scope.chat ??
    (await deps.harness.live.waiting(user).catch(() => [])).find((w) => w.scope.turn === turn && w.scope.chat !== undefined)?.scope.chat;
  if (chat === undefined) return false;
  return await deps.harness.live.stopTurn(user, chat, turn, options);
}
