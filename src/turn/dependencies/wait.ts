// §5.continuity. Pi owns joins, timers and restart. This adapter reattaches
// one passive observation to a claimed checkpoint, then reads the current
// gate again. A wake never submits a request or marks work complete.
import type { Interruption, Join, WorkEvent } from "../../app/host-contracts";
import type { DependencyTarget } from "../../shared/api/dependencies";
import { type DependencyGate, SceneDependencies } from "../dependencies";
import { dependencyDigest, requireChoice } from "./proof";

export type DependencySignal =
  | { kind: "work"; event: WorkEvent }
  | { kind: "choice"; target: DependencyTarget; revision: string }
  | { kind: "interrupt"; reason: Interruption | "detached" };

export interface DependencyCheckpoint {
  join: Join;
  sourceStore: string;
  // The WorkBridge listener authenticates the store, generation, path and
  // current claim, replays ordered events after the join's watermark and
  // forwards input, hold, source and deadline interruptions on this claim.
  listen(receive: (signal: DependencySignal) => void): () => void;
  current(join: Join, target: DependencyTarget): Interruption | "detached" | null;
}

export type DependencyOutcome = { gate: DependencyGate } | { interrupted: Interruption | "detached" };

export class DependencyWaits {
  private readonly active = new Set<string>();

  async wait(service: SceneDependencies, target: DependencyTarget, stage: "draft.accept" | "draft.edit" | "reply.release",
    port: DependencyCheckpoint, signal: AbortSignal): Promise<DependencyOutcome> {
    const { join, sourceStore } = port;
    const key = dependencyDigest([sourceStore, join.generation, join.checkpoint]);
    requireChoice(sourceStore && join.checkpoint && join.generation && join.state === "waiting"
      && /^(0|[1-9][0-9]*)$/.test(join.watermark) && !this.active.has(key), "conflict");
    this.active.add(key);
    const finish = Promise.withResolvers<DependencyOutcome>();
    let stop: (() => void) | undefined;
    let selected: DependencyGate | undefined;
    let through = BigInt(join.watermark);
    const interrupt = (interrupted: Interruption | "detached") => finish.resolve({ interrupted });
    const abort = () => interrupt("cancel");
    const scan = async () => {
      try {
        const reason = port.current(join, target);
        if (reason) return interrupt(reason);
        const fresh = await service.gate(target, stage);
        if (fresh.ready || fresh.blocked.some(row => row.state !== "pending")
          || (selected && dependencyDigest(fresh.blocked.map(row => row.decisionRev))
            !== dependencyDigest(selected.blocked.map(row => row.decisionRev)))) finish.resolve({ gate: fresh });
        else if (!fresh.blocked.some(row => row.assignment === join.assignment)) interrupt("stale");
        selected = fresh;
      } catch { interrupt("unavailable"); }
    };
    try {
      if (signal.aborted) return { interrupted: "cancel" };
      signal.addEventListener("abort", abort, { once: true });
      await scan();
      if (!selected || selected.ready || selected.blocked.some(row => row.state !== "pending")
        || !selected.blocked.some(row => row.assignment === join.assignment)) return await finish.promise;
      stop = port.listen(update => {
        if (update.kind === "interrupt") return interrupt(update.reason);
        if (update.kind === "choice") {
          const t = update.target;
          if (target.scene === t.scene && target.beat === t.beat && target.consumingInput === t.consumingInput) void scan();
          return;
        }
        const { event } = update;
        if (event.sourceStore !== sourceStore || event.generation !== join.generation || !/^(0|[1-9][0-9]*)$/.test(event.seq)) return;
        if (BigInt(event.seq) <= through) return;
        through = BigInt(event.seq);
        if (selected && !selected.blocked.some(row => row.assignment === event.work.assignment
          && row.piece === event.work.piece && row.attempt === event.work.attempt)) return;
        if (event.kind === "question") return interrupt("question");
        if (event.kind === "paused") return interrupt("pause");
        void scan();
      });
      await scan();
      return await finish.promise;
    } finally {
      this.active.delete(key);
      signal.removeEventListener("abort", abort);
      stop?.();
    }
  }
}
