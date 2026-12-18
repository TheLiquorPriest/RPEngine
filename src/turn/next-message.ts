// PLAN §3, W5. A decision applies only to the released attempts that were
// active at the time of the question. A later press cannot stop a successor.
import type { Runs } from "./runs";
import type { OnNextMessage } from "./settings";

export type NextMessageChoice = "wait" | "go on";
export interface NextMessagePending {
  id: string; user: string; chat: string; state: "asking" | "waiting"; owed: string[];
  behind: number; turns: string[]; askedAt: number;
}

interface Pending {
  view: NextMessagePending;
  choice: PromiseWithResolvers<NextMessageChoice>;
}

export class NextMessageGate {
  private readonly pendingByChat = new Map<string, Pending>();
  constructor(private readonly d: {
    runs: Runs; clock: { now(): number }; changed(chat: string): void;
    saveSetting(user: string, chat: string, value: NextMessageChoice): Promise<void>;
  }) {}

  pending(user: string, chat: string) {
    return this.pendingByChat.get(JSON.stringify([user, chat]))?.view ?? null;
  }

  async answer(user: string, chat: string, choice: NextMessageChoice, remember = false) {
    const waiting = this.pendingByChat.get(JSON.stringify([user, chat]));
    if (!waiting) return { answered: false, state: "none" as const };
    waiting.choice.resolve(choice);
    if (remember) await this.d.saveSetting(user, chat, choice);
    return { answered: true, state: "answered" as const };
  }

  async gate(user: string, chat: string, mode: OnNextMessage, signal: AbortSignal) {
    signal.throwIfAborted();
    const active = this.d.runs.ofChat(user, chat).filter(r => r.finished !== null && r.ended === null);
    if (!active.length) return;
    const key = JSON.stringify([user, chat]);
    const turns = [...new Set(active.map(r => r.turn))];
    const waiting: Pending = {
      choice: Promise.withResolvers<NextMessageChoice>(),
      view: { id: crypto.randomUUID(), user, chat, state: mode === "ask" ? "asking" : "waiting",
        owed: [...new Set(active.flatMap(r => [...r.owed ?? []]))], turns, behind: turns.length, askedAt: this.d.clock.now() },
    };
    const done = Promise.all(active.map(r => r.over)).then(() => "finished" as const);
    const abort = () => waiting.choice.reject(signal.reason);
    this.pendingByChat.set(key, waiting);
    signal.addEventListener("abort", abort, { once: true });
    try {
      this.d.changed(chat);
      let choice = mode === "ask" ? await Promise.race([waiting.choice.promise, done]) : mode;
      while (choice === "wait") {
        waiting.view.state = "waiting";
        waiting.choice = Promise.withResolvers<NextMessageChoice>();
        this.d.changed(chat);
        choice = await Promise.race([waiting.choice.promise, done]);
      }
      signal.throwIfAborted();
      if (choice !== "finished") for (const run of active)
        if (this.d.runs.running(user, run.turn) === run) run.stop.abort();
      await done;
    } finally {
      signal.removeEventListener("abort", abort);
      if (this.pendingByChat.get(key) === waiting) this.pendingByChat.delete(key);
      this.d.changed(chat);
    }
  }
}

export interface ActiveOwed {
  active: boolean; owedJobs: import("../app/host-contracts").JobView[]; authorCloseTurns: string[];
  takeInRuns: import("../shared/api").RunView[]; what: string[]; behind: number; turns: string[];
}
export interface NextMessageOutcome { choice: "none" | "waited" | "went_on"; notice?: string }
