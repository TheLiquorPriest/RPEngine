// The next-message gate (`turn.onNextMessage`, patch 4.01 §4.6, 4.01-means §5.3, 4.01-workflows §11,
// task 4.58 (d)): when the user sends their next message while the last turn's record is still being
// written (an active owed piece, the Author's post-release close, or a person taking in — never
// off-stage tables, which run beside turns and are never paused or waited on), RPE either:
//   - `ask` (as shipped): shows a chip under the last reply naming what is still owed and how many
//     replies behind the record is, offering Wait, Go on, and "Do this every time";
//   - `wait`: holds the message until active owed work empties, showing what is still owed with a
//     Go on button, and records `waited_on`;
//   - `go on`: tells each active owed piece (and its helpers) to stop at its next request
//     (`atNextRequest: true`), marks any begun delivery on the ledger as `begun`, stops the Author's
//     post-release close if still running, leaves off-stage tables untouched, lets any person taking
//     in finish, waits for stopped owed pieces' writes to take effect before turn N+1 opens
//     (`src/store/store.ts:3501-3505`), leaves unfinished items owed on the ledger, and passes
//     `went_on` to turn N+1's start.

import type { Clock, JobView, LiveApi, Log, RunView } from "rp-harness/contract";
import type { LinesPart } from "../app/guidance";
import type { Store } from "../store";
import type { Writes } from "./kv";
import type { TurnLedgerStore } from "./ledger";
import type { OnNextMessage } from "./settings";

/** Choice the user makes on the next-message chip. */
export type NextMessageChoice = "wait" | "go on";

/** One chat's active next-message gate, shown as a chip under the last reply while the message waits. */
export interface NextMessagePending {
  id: string;
  user: string;
  chat: string;
  state: "asking" | "waiting";
  owed: string[];
  behind: number;
  turns: string[];
  askedAt: number;
}

/** Snapshot of active owed work in a chat (excluding off-stage tables). */
export interface ActiveOwed {
  active: boolean;
  owedJobs: JobView[];
  authorCloseTurns: string[];
  takeInRuns: RunView[];
  what: string[];
  behind: number;
  turns: string[];
}

/** Result of passing through the next-message gate before opening turn N+1. */
export type NextMessageOutcome =
  | { choice: "none" }
  | { choice: "waited"; notice?: string }
  | { choice: "went_on"; notice?: string };

/** Minimal progress sink needed during the gate. */
export interface GateProgress {
  progress(line: string): void;
}

export interface NextMessageDeps {
  ledger: TurnLedgerStore;
  store: Store;
  writes: Writes;
  clock: Clock;
  log: Log;
  jobs(): { list(filter: { user: string; chat?: string; limit?: number }): Promise<{ jobs: JobView[] }> };
  live(): Pick<LiveApi, "running" | "stopTurn" | "stopSession">;
  /** Called whenever a chat's pending next-message chip opens, updates, or clears. */
  changed?(chat: string): void;
  /** Writes `turn.onNextMessage` at the chat level when the user ticks "Do this every time". */
  saveSetting?(user: string, chat: string, value: NextMessageChoice): Promise<void>;
}

const ACTIVE_JOB_STATES = new Set(["queued", "held", "running", "asking"]);

/** Human-readable label for a lane in the next-message chip (`{what}`). */
function labelForLane(lane: string): string {
  if (lane === "keeper" || lane === "story" || lane === "cast") return "the keeper";
  if (lane === "clerk" || lane === "engine") return "the Clerk";
  if (lane === "author" || lane === "close") return "the Author's close";
  if (lane.startsWith("character:") || lane.startsWith("ensemble:") || lane.startsWith("take-in:")) return "people taking in";
  return lane;
}

/** Whether a job is an off-stage table (never paused or waited on by the next-message gate). */
function isOffstageJob(job: JobView): boolean {
  return job.for === "offscreen" || job.agent === "director";
}

interface Waiter {
  pending: NextMessagePending;
  resolveChoice: (choice: NextMessageChoice) => void;
  choicePromise: Promise<NextMessageChoice>;
  onWake: () => void;
  answered: boolean;
}

export class NextMessageGate {
  readonly #waiters = new Map<string, Waiter>();
  readonly #watchers = new Map<string, Set<() => void>>();

  constructor(private readonly d: NextMessageDeps) {}

  #key(user: string, chat: string): string {
    return `${user}\0${chat}`;
  }

  /** Current pending next-message chip for `(user, chat)`, or null when none is open. */
  pending(user: string, chat: string): NextMessagePending | null {
    const w = this.#waiters.get(this.#key(user, chat));
    return w === undefined ? null : { ...w.pending, owed: [...w.pending.owed], turns: [...w.pending.turns] };
  }

  /** Wakes any asking/waiting gate for `(user, chat)` to re-check active owed work immediately. */
  notify(user: string, chat: string): void {
    const k = this.#key(user, chat);
    const w = this.#waiters.get(k);
    if (w !== undefined) w.onWake();
    const set = this.#watchers.get(k);
    if (set !== undefined) {
      for (const fn of [...set]) fn();
    }
  }

  /** Records the user's answer to a pending next-message chip, optionally persisting `turn.onNextMessage`. */
  async answer(user: string, chat: string, choice: NextMessageChoice, remember = false): Promise<{ answered: boolean; state: "answered" | "none" }> {
    if (remember && this.d.saveSetting !== undefined) {
      try {
        await this.d.saveSetting(user, chat, choice);
      } catch (error) {
        this.d.log.warn("Could not save turn.onNextMessage setting.", { chat, choice, error: error instanceof Error ? error.message : String(error) });
      }
    }
    const w = this.#waiters.get(this.#key(user, chat));
    if (w === undefined) return { answered: false, state: "none" };
    if (w.pending.state === "waiting" && choice === "wait") return { answered: true, state: "answered" };
    w.answered = true;
    w.resolveChoice(choice);
    w.onWake();
    return { answered: true, state: "answered" };
  }

  /**
   * Inspects active owed work for `(user, chat)`:
   * - queued/held/running/asking owed jobs (excluding off-stage tables);
   * - Author's post-release close if still running on a released turn;
   * - person sessions taking in on a released turn.
   */
  async activeOwed(user: string, chat: string, lead: string | null): Promise<ActiveOwed> {
    await this.d.ledger.settled();
    const page = await this.d.jobs().list({ user, chat, limit: 100 }).catch(() => ({ jobs: [] as JobView[] }));
    const owedJobs = page.jobs.filter(
      (j) => ACTIVE_JOB_STATES.has(j.state) && (j.owed === true || j.for === "owed") && !isOffstageJob(j),
    );

    const running = this.d.live().running(user).filter((r) => r.scope.chat === chat && r.what === "stretch" && r.scope.turn !== undefined);
    const authorCloseTurns: string[] = [];
    const takeInRuns: RunView[] = [];
    for (const r of running) {
      const turn = r.scope.turn!;
      const led = await this.d.ledger.read(user, chat, turn).catch(() => null);
      if (led === null || led.releasedAt === null) continue;
      const isAuthor = lead !== null && r.sessions.some((s) => s.key === lead || s.key.startsWith(`${lead}:`));
      const isPerson = r.sessions.some((s) => s.key.startsWith("character:") || s.key.startsWith("ensemble:"));
      if (isAuthor && !authorCloseTurns.includes(turn)) authorCloseTurns.push(turn);
      else if (isPerson) takeInRuns.push(r);
    }

    const active = owedJobs.length > 0 || authorCloseTurns.length > 0 || takeInRuns.length > 0;
    const owedTurnsSet = new Set<string>();
    const whatSet = new Set<string>();
    for (const j of owedJobs) {
      if (j.scope.turn !== undefined) owedTurnsSet.add(j.scope.turn);
      whatSet.add(labelForLane(j.key ?? j.agent));
    }
    for (const t of authorCloseTurns) {
      owedTurnsSet.add(t);
      whatSet.add(labelForLane("author"));
    }
    for (const r of takeInRuns) {
      if (r.scope.turn !== undefined) owedTurnsSet.add(r.scope.turn);
      whatSet.add("people taking in");
    }

    // Supplement with all unclosed non-offstage owed turns on the chat's path to compute exact `behind`.
    const pathOwed = this.d.ledger
      .owedOnPath(user, chat)
      .filter((o) => o.item !== "offstage" && o.lane !== "director" && o.item !== "close" && o.item !== "intent");
    const behindTurns = new Set<string>(owedTurnsSet);
    for (const o of pathOwed) {
      behindTurns.add(o.turn);
      if (active) whatSet.add(labelForLane(o.lane));
    }

    return {
      active,
      owedJobs,
      authorCloseTurns,
      takeInRuns,
      what: [...whatSet],
      behind: active ? Math.max(1, behindTurns.size) : behindTurns.size,
      turns: [...owedTurnsSet],
    };
  }

  /**
   * Runs the next-message gate before opening turn N+1.
   * Returns `null` if `signal` aborts while asking or waiting.
   */
  async gate(
    user: string,
    chat: string,
    options: { mode: OnNextMessage; lead: string | null },
    notices: LinesPart | undefined,
    out: GateProgress,
    signal: AbortSignal,
  ): Promise<NextMessageOutcome | null> {
    let snapshot = await this.activeOwed(user, chat, options.lead);
    if (!snapshot.active) return { choice: "none" };

    const k = this.#key(user, chat);
    let choice: NextMessageChoice | "finished" = options.mode === "wait" ? "wait" : options.mode === "go on" ? "go on" : "wait";

    const id = `nm-${crypto.randomUUID().slice(0, 8)}`;
    const askedAt = this.d.clock.now();
    let choiceResolvers = Promise.withResolvers<NextMessageChoice>();
    let wakeResolvers = Promise.withResolvers<void>();
    const bumpWake = (): void => {
      const prev = wakeResolvers;
      wakeResolvers = Promise.withResolvers<void>();
      prev.resolve();
    };
    const pending: NextMessagePending = {
      id,
      user,
      chat,
      state: options.mode === "ask" ? "asking" : "waiting",
      owed: snapshot.what,
      behind: snapshot.behind,
      turns: snapshot.turns,
      askedAt,
    };
    const waiter: Waiter = {
      pending,
      resolveChoice: (c) => choiceResolvers.resolve(c),
      choicePromise: choiceResolvers.promise,
      onWake: bumpWake,
      answered: false,
    };

    const waitNextWake = (): Promise<void> => {
      const p = wakeResolvers.promise;
      return new Promise<void>((resolve) => {
        const timer = this.d.clock.setTimeout(resolve, 100);
        void p.then(() => {
          this.d.clock.clearTimeout(timer);
          resolve();
        });
      });
    };

    const onAbort = (): void => bumpWake();
    signal.addEventListener("abort", onAbort, { once: true });

    try {
      if (options.mode === "ask") {
        this.#waiters.set(k, waiter);
        this.d.changed?.(chat);
        const askLine = notices?.line("next_asks", {
          owed: snapshot.what.join(", "),
          behind: snapshot.behind,
          one: snapshot.behind === 1,
        });
        if (askLine !== undefined && askLine.trim() !== "") out.progress(askLine);

        let decided: NextMessageChoice | "finished" | "aborted" | null = null;
        while (decided === null) {
          if (signal.aborted) {
            decided = "aborted";
            break;
          }
          const race = await Promise.race([
            waiter.choicePromise.then((c) => ({ kind: "choice" as const, choice: c })),
            waitNextWake().then(() => ({ kind: "wake" as const })),
          ]);
          if (race.kind === "choice") {
            decided = race.choice;
            break;
          }
          if (signal.aborted) {
            decided = "aborted";
            break;
          }
          snapshot = await this.activeOwed(user, chat, options.lead);
          if (!snapshot.active) {
            decided = "finished";
            break;
          }
          if (snapshot.what.join(",") !== pending.owed.join(",") || snapshot.behind !== pending.behind) {
            pending.owed = snapshot.what;
            pending.behind = snapshot.behind;
            pending.turns = snapshot.turns;
            this.d.changed?.(chat);
          }
        }

        if (decided === "aborted") return null;
        if (decided === "finished") {
          await this.#flushCommitted(user);
          return { choice: "waited", notice: notices?.line("waited_on") };
        }
        choice = decided;
      }

      if (choice === "wait") {
        // Reset choice promise so pressing "Go on" while waiting breaks immediately into the "go on" branch.
        choiceResolvers = Promise.withResolvers<NextMessageChoice>();
        waiter.resolveChoice = (c) => choiceResolvers.resolve(c);
        waiter.choicePromise = choiceResolvers.promise;
        pending.state = "waiting";
        pending.owed = snapshot.what;
        pending.behind = snapshot.behind;
        pending.turns = snapshot.turns;
        this.#waiters.set(k, waiter);
        this.d.changed?.(chat);
        out.progress(`Holding your message until the last turn is recorded. Still owed: ${snapshot.what.join(", ")}.`);

        let switchedToGoOn = false;
        while (true) {
          if (signal.aborted) return null;
          snapshot = await this.activeOwed(user, chat, options.lead);
          if (!snapshot.active) break;
          if (snapshot.what.join(",") !== pending.owed.join(",") || snapshot.behind !== pending.behind) {
            pending.owed = snapshot.what;
            pending.behind = snapshot.behind;
            pending.turns = snapshot.turns;
            this.d.changed?.(chat);
          }
          const race = await Promise.race([
            waiter.choicePromise.then((c) => ({ kind: "choice" as const, choice: c })),
            waitNextWake().then(() => ({ kind: "wake" as const })),
          ]);
          if (race.kind === "choice" && race.choice === "go on") {
            switchedToGoOn = true;
            break;
          }
        }

        if (!switchedToGoOn) {
          await this.#flushCommitted(user);
          return { choice: "waited", notice: notices?.line("waited_on") };
        }
        choice = "go on";
      }

      // `choice === "go on"`:
      // Stop every active owed piece (and its helpers) at its next request (`only: "owed"`, `atNextRequest: true`),
      // leaving off-stage tables and characters taking in untouched; stop the Author's post-release close if still running;
      // mark begun deliveries on the ledger; wait for stopped pieces' writes to take effect before turn N+1 opens.
      snapshot = await this.activeOwed(user, chat, options.lead);
      const owedJobTurns = [...new Set(snapshot.owedJobs.flatMap((j) => (j.scope.turn !== undefined ? [j.scope.turn] : [])))];

      // Mark any active owed delivery helper on the ledger as `begun` (4.01-means §5.3, task 4.69 (g)).
      for (const j of snapshot.owedJobs) {
        if (j.scope.turn === undefined) continue;
        const led = await this.d.ledger.read(user, chat, j.scope.turn).catch(() => null);
        if (led === null) continue;
        for (const p of led.pieces) {
          if (p.ended === null && p.job === j.id && p.purpose === "deliver") {
            const key = p.plays ?? p.key ?? p.agent;
            await this.d.ledger.markOwedBegun(user, j.scope.turn, key, `delivery begun (${p.definition})`);
            await this.d.ledger.markDeliveryBegun(user, j.scope.turn, key, `delivery begun (${p.definition})`);
          }
        }
      }

      const live = this.d.live();
      await Promise.all(
        owedJobTurns.map((turn) => live.stopTurn(user, chat, turn, { only: "owed", atNextRequest: true })),
      );

      // Stop Author's post-release close if still running (never touching off-stage tables or characters taking in).
      if (snapshot.authorCloseTurns.length > 0 && options.lead !== null) {
        await live.stopSession(user, chat, options.lead);
      }

      // Ensure every stopped owed job's end is recorded in `store` and strictly earlier than turn N+1's `created` (`store.ts:3520`).
      await this.#flushCommitted(user, snapshot.owedJobs.map((j) => j.id));
      return { choice: "went_on", notice: notices?.line("went_on") };
    } finally {
      signal.removeEventListener("abort", onAbort);
      if (this.#waiters.get(k) === waiter) {
        this.#waiters.delete(k);
        this.d.changed?.(chat);
      }
    }
  }

  /** Ensures stopped/finished owed jobs are committed to `store` and `clock.now()` has ticked past `job.ended`. */
  async #flushCommitted(user: string, jobIds: readonly string[] = []): Promise<void> {
    if (jobIds.length > 0) {
      await this.d.writes.run(() => {
        const u = this.d.store.user(user);
        for (const id of jobIds) u.endJob(id);
      }, "committing stopped owed jobs before next turn");
    } else {
      await this.d.writes.run(() => undefined, "flushing owed job writes before next turn");
    }
    await this.d.ledger.settled();
    // `store.ts:3520` places a job's changes before the first turn with `p.created > c.ended` (strictly greater).
    // Wait briefly so the next turn's `created` timestamp is strictly greater than any just-recorded `job.ended`.
    const maxEnded =
      jobIds.length === 0
        ? null
        : this.d.store.db
            .query<{ m: number | null }, [string, string]>("SELECT MAX(ended) AS m FROM job WHERE user = ? AND id IN (SELECT value FROM json_each(?))")
            .get(user, JSON.stringify(jobIds))?.m ?? null;
    if (maxEnded !== null && this.d.clock.now() <= maxEnded) {
      await new Promise<void>((resolve) => this.d.clock.setTimeout(resolve, 2));
    }
  }

  /** Dismisses all open waiters cleanly on shutdown. */
  close(): void {
    for (const w of this.#waiters.values()) w.onWake();
    this.#waiters.clear();
    this.#watchers.clear();
  }
}
