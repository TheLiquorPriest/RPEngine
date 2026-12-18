// §5.continuity. Keep NextMessageGate's session boundary, settings and chip.
// A settlement hold belongs to one prior turn. User holds and independent
// jobs and standing stretches are never touched here.
import type { PgTx } from "../../app";
import type { LinesPart } from "../../app/guidance";
import {
  type ActiveOwed, type NextMessageChoice,
  type NextMessageOutcome, type NextMessagePending,
} from "../next-message";
import type { OnNextMessage } from "../settings";
import { requireChoice, same } from "./proof";

type GateProgress = { progress(text:string): void };
type NextMessageDeps = Pick<import("../turns").TurnLaneDeps,"clock"|"log"|"writes"|"ledger"> & {
  changed?(chat:string): void; saveSetting?(user:string,chat:string,choice:NextMessageChoice): Promise<void>;
};
export type SettlementTarget = {
  user: string; chat: string; turn: string; session: string; input: string; epoch: string; revision: string;
};
export type SettlementHold = SettlementTarget & { id: string; reason: "settlement" };
export interface SettlementPort {
  // One authenticated incoming input and its selected prior settlement.
  // Null means verified absence. Unknown, incomplete or revoked throws.
  current(user: string, chat: string, lead: string | null): SettlementTarget | null;
  snapshot(target: SettlementTarget): ActiveOwed;
  // Recover only the original authorized go-on hold from the durable
  // participant, even when it already made the settlement inactive.
  // Unknown or revoked must throw. Null proves there is no such hold.
  recover(target: SettlementTarget): SettlementHold | null;
  // Checkpoint just this settlement, including in-flight deliveries. Keep
  // committed effects and unfinished items. Return the durable hold identity.
  checkpoint(target: SettlementTarget, signal: AbortSignal): Promise<SettlementHold>;
  // Run under the existing writer. Compare the checkpoint, advance the
  // receiving input's owed ledger, then enqueue release of this reason alone.
  held(db: PgTx, hold: SettlementHold): boolean | Promise<boolean>;
  freshOwed(db: PgTx, hold: SettlementHold): undefined | Promise<undefined>;
  release(db: PgTx, hold: SettlementHold): undefined | Promise<undefined>;
}

type Pending = {
  chip: NextMessagePending;
  choice: NextMessageChoice | null;
  wake: ReturnType<typeof Promise.withResolvers<void>>;
  cancelled: boolean;
};

function key(user: string, chat: string) { return JSON.stringify([user, chat]); }

export class ContinuityGate  {
  private readonly open = new Map<string, Pending>();
  private closed = false;

  constructor(private readonly deps: NextMessageDeps, private readonly port: SettlementPort) {

  }

  pending(user: string, chat: string) {
    const w = this.open.get(key(user, chat));
    return w && !w.cancelled ? structuredClone(w.chip) : null;
  }

  notify(user: string, chat: string): void {
    this.open.get(key(user, chat))?.wake.resolve();
  }

  async answer(user: string, chat: string, choice: NextMessageChoice, remember = false) {
    const w = this.open.get(key(user, chat));
    if (!w || w.cancelled || w.choice || (w.chip.state === "waiting" && choice === "wait")) {
      return { answered: false, state: "none" as const };
    }
    w.choice = choice;
    w.wake.resolve();
    if (remember && this.deps.saveSetting) {
      try { await this.deps.saveSetting(user, chat, choice); }
      catch { this.deps.log.warn("turn.onNextMessage", { chat, choice }); }
    }
    return { answered: true, state: "answered" as const };
  }

  async activeOwed(user: string, chat: string, lead: string | null): Promise<ActiveOwed> {
    const target = this.port.current(user, chat, lead);
    if (target) return this.snapshot(target, user, chat);
    return { active: false, owedJobs: [], authorCloseTurns: [], takeInRuns: [], what: [], behind: 0, turns: [] };
  }

  private recover(target: SettlementTarget): SettlementHold | null {
    const hold = this.port.recover(target);
    if (hold === null) return null;
    const { id, reason, ...saved } = hold;
    requireChoice(id && reason === "settlement" && same(target, saved), "stale");
    return structuredClone(hold);
  }

  private snapshot(target: SettlementTarget, user: string, chat: string): ActiveOwed {
    requireChoice(target.user === user && target.chat === chat && target.input && target.session
      && target.epoch && target.turn && target.revision, "forbidden");
    const state = this.port.snapshot(target);
    requireChoice(state.turns.every(t => t === target.turn) && state.authorCloseTurns.every(t => t === target.turn)
      && state.owedJobs.every(j => j.scope.user === user && j.scope.chat === chat && j.scope.turn === target.turn
        && (j.owed || j.for === "owed") && j.for !== "offscreen")
      && state.takeInRuns.every(r => r.scope.user === user && r.scope.chat === chat && r.scope.turn === target.turn), "forbidden");
    return state.active || !this.recover(target) ? state : { ...state, active: true };
  }

  async gate(user: string, chat: string, options: { mode: OnNextMessage; lead: string | null },
    notices: LinesPart | undefined, out: GateProgress, signal: AbortSignal): Promise<NextMessageOutcome | null> {
    if (this.closed || signal.aborted) return null;
    const id = key(user, chat);
    const previous = this.open.get(id);
    if (previous) {
      previous.cancelled = true;
      previous.wake.resolve();
      this.open.delete(id);
    }
    const target = structuredClone(this.port.current(user, chat, options.lead));
    if (!target) return { choice: "none" };
    const first = this.snapshot(target, user, chat);
    if (!first.active) return { choice: "none" };
    const chip: NextMessagePending = { id: crypto.randomUUID(), user, chat, turns: [target.turn],
      state: options.mode === "ask" ? "asking" : "waiting", askedAt: this.deps.clock.now(), owed: first.what, behind: first.behind };
    const waiting: Pending = { chip, choice: options.mode === "go on" ? "go on" : null,
      wake: Promise.withResolvers<void>(), cancelled: false };
    const abort = () => { waiting.cancelled = true; waiting.wake.resolve(); };
    this.open.set(id, waiting);
    signal.addEventListener("abort", abort, { once: true });
    try {
      if (chip.state === "asking") {
        const line = notices?.line("next_asks", { owed: chip.owed.join(", "), behind: chip.behind, one: chip.behind === 1 });
        if (line) out.progress(line);
      }
      this.deps.changed?.(chat);
      for (;;) {
        if (waiting.cancelled || this.closed || signal.aborted) return null;
        const next = structuredClone(this.port.current(user, chat, options.lead));
        if (next && (next.turn !== target.turn || next.session !== target.session || next.epoch !== target.epoch
          || next.input !== target.input)) return null;
        const state = next && this.snapshot(next, user, chat);
        if (!next || !state?.active) {
          await this.deps.ledger?.settled();
          await this.deps.writes.run(() => undefined, "flushing committed settlement");
          if (waiting.cancelled || signal.aborted) return null;
          const fresh = this.port.current(user, chat, options.lead);
          if (fresh && (fresh.input !== target.input || fresh.turn !== target.turn
            || fresh.session !== target.session || fresh.epoch !== target.epoch)) return null;
          if (fresh && this.snapshot(fresh, user, chat).active) continue;
          return { choice: "waited", notice: notices?.line("waited_on") };
        }
        if (waiting.choice === "go on") {
          const hold = this.recover(next) ?? structuredClone(await this.port.checkpoint(structuredClone(next), signal));
          if (waiting.cancelled || this.closed || signal.aborted) return null;
          requireChoice(hold.id && hold.reason === "settlement" && hold.user === user && hold.chat === chat
            && hold.input === next.input && hold.turn === next.turn && hold.session === next.session
            && hold.epoch === next.epoch && hold.revision === next.revision, "stale");
          await this.deps.ledger?.settled();
          await this.deps.writes.run(async (db) => {
            requireChoice(db.inTransaction && !waiting.cancelled && !this.closed && !signal.aborted
              && same(next, this.port.current(user, chat, options.lead)) && same(hold, this.recover(next))
              && (await this.port.held(db, hold)) === true, "stale");
            requireChoice((await this.port.freshOwed(db, hold)) === undefined, "unavailable");
            requireChoice((await this.port.release(db, hold)) === undefined, "unavailable");
          }, "placing new owed work before releasing settlement");
          if (waiting.cancelled || signal.aborted) return null;
          return { choice: "went_on", notice: notices?.line("went_on") };
        }
        if (waiting.choice === "wait" || chip.behind !== state.behind || JSON.stringify(chip.owed) !== JSON.stringify(state.what)) {
          if (waiting.choice === "wait") chip.state = "waiting";
          waiting.choice = null;
          chip.owed = state.what;
          chip.behind = state.behind;
          this.deps.changed?.(chat);
        }
        await waiting.wake.promise;
        waiting.wake = Promise.withResolvers<void>();
      }
    } finally {
      signal.removeEventListener("abort", abort);
      if (this.open.get(id) === waiting) {
        this.open.delete(id);
        this.deps.changed?.(chat);
      }
    }
  }

  close() {
    this.closed = true;
    for (const waiting of this.open.values()) {
      waiting.cancelled = true;
      waiting.wake.resolve();
    }
    this.open.clear();

  }
}
