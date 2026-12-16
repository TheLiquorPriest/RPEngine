// One press, one operation. Interrupted writes survive as observations only.
// A receipt read may settle them but cannot dispatch the command.
import type { DeskClient, ThreadShown } from "./desk";
import type { Receipt, StopTarget } from "./wire";
import { labels } from "./words";
import { uuidV4 } from "../../uuid";

export type Outcome = Pick<Receipt, "op" | "requested" | "target" | "state" | "reason"> &
  { run?: string; generation: string; survivors?: string[]; affected?: string[] };

type Observation = Omit<StopTarget, "run"> & { run?: string };
type Press = Observation & { op: string; chat: string | null };
type Command = {
  id: string;
  opened: number;
  press: Press;
  key: string;
  outcome: Outcome;
  checking?: AbortSignal;
  go?: boolean;
};
const settled = (r: Outcome) => r.state === "effective" || r.state === "refused";
const belongs = (t: ThreadShown, c: Command) => t.talk.id === c.id && t.talk.opened === c.opened && t.talk.chat === c.press.chat;

export function commands(client: DeskClient, thread: () => ThreadShown | null,
  change: (id: string, update: (t: ThreadShown) => ThreadShown) => void, refresh: () => void) {
  const ledger = new Map<string, Command>();
  function display(c: Command) {
    change(c.id, t => {
      if (!belongs(t, c)) return t;
      const { state, requested, target } = c.outcome;
      const same = t.talk.generation === c.press.generation && t.talk.epoch === c.press.epoch &&
        (t.talk.run ?? t.talk.stoppable?.run) === c.press.run;
      const blocked = [...ledger.values()].filter(other => belongs(t, other) &&
        other.press.generation === t.talk.generation && other.press.epoch === t.talk.epoch &&
        (other.outcome.requested === "closeTalk" || other.press.run === (t.talk.run ?? t.talk.stoppable?.run)) && !settled(other.outcome)).map(other => other.key);
      const independent = t.busy.filter(k => k !== "stop" && k !== "close" && !(typeof k === "string" &&
        (k.startsWith("approval:") || k.startsWith("answer:"))));
      const work = same && state === "effective" && requested === "approval" && c.go !== undefined ?
        { ...t.work, asks: t.work.asks.map(a => a.approval === target && a.rev === c.press.rev ? { ...a, answer: { go: c.go! } } : a) } : t.work;
      return { ...t, work, receipts: [...ledger.values()].filter(r => belongs(t, r)).map(r => r.outcome),
        busy: [...independent, ...blocked],
        said: state === "effective" && requested === "stopTalk" && same ? labels.stopped : t.said };
    });
  }
  function apply(c: Command, r?: Receipt) {
    const valid = r && Array.isArray(r.survivors) && Array.isArray(r.affected) && r.op === c.press.op && r.observed === c.press.rev && r.generation === c.press.generation &&
      r.target === c.outcome.target && r.requested === c.outcome.requested && r.argsDigest;
    c.outcome = valid && r ? { ...c.outcome, state: r.state, reason: r.reason,
      survivors: r.survivors, affected: r.affected } : { ...c.outcome, state: "uncertain" };
    display(c);
    if (settled(c.outcome)) refresh();
  }
  function check(op: string, signal: AbortSignal) {
    const c = ledger.get(op), t = thread();
    if (!c || !t || !belongs(t, c) || settled(c.outcome) || signal.aborted || (c.checking && !c.checking.aborted)) return;
    c.checking = signal;
    const finish = (r?: Receipt) => {
      if (signal.aborted) return;
      c.checking = undefined;
      apply(c, r);
    };
    const read = c.outcome.requested === "closeTalk" ?
      client.call("GET /api/v1/talks/:talk/close/:op", { talk: c.id, op }, { signal }) :
      client.call("GET /api/v1/live/receipts/:op", { op }, { signal });
    read.then(r => finish(r.receipt), () => finish());
  }
  return {
    check,
    forget(id: string) {
      for (const [op, c] of ledger) if (c.id === id) ledger.delete(op);
    },
    restore(t: ThreadShown, signal: AbortSignal) {
      for (const c of ledger.values()) if (belongs(t, c)) {
        display(c);
        if (c.checking?.aborted) check(c.press.op, signal);
      }
    },
    issue(t: ThreadShown, key: string, requested: Receipt["requested"], target: string, observed: Observation,
      signal: AbortSignal, send: (press: Press) => Promise<Receipt | undefined>, go?: boolean) {
      if (signal.aborted || t.busy.includes(key) || [...ledger.values()].some(c => belongs(t, c) && c.key === key &&
          c.press.generation === observed.generation && c.press.epoch === observed.epoch && c.press.run === observed.run &&
          (!settled(c.outcome) || c.press.rev === observed.rev))) return;
      if (ledger.size >= 16) {
        const old = [...ledger.values()].find(c => settled(c.outcome));
        if (!old) return change(t.talk.id, t => ({ ...t, said: labels.uncertain }));
        ledger.delete(old.press.op);
      }
      const op = uuidV4();
      const press = { ...observed, chat: t.talk.chat, op };
      const c: Command = { press, id: t.talk.id, opened: t.talk.opened, key, go, checking: signal,
        outcome: { op, requested, target, run: press.run, generation: press.generation, state: "requested" } };
      ledger.set(op, c);
      display(c);
      const finish = (result?: Receipt) => {
        if (signal.aborted) return;
        c.checking = undefined;
        apply(c, result);
        if (!settled(c.outcome)) check(op, signal);
      };
      send(press).then(finish, () => finish());
    },
  };
}
