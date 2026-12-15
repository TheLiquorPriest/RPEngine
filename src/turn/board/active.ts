// §5.3. A candidate is a hint from the original operation, never a grant.
// Keep only lifecycle coordinates and a weak check. The reader must still
// acquire the selected seat and confirm the exact active Stock head.
import type { AuthorityLease, RunScope, RunView, StockTraceRecord, StreamPiece, TrustedRunScope } from "rp-harness/contract";
import type { TraceIntake } from "../../app/live";
import { digest, requireEvidence, same } from "../evidence/scope";

export const boardLifecycle = Symbol("board");
export interface TraceOwner {
  readonly facts: Pick<AuthorityLease, "store" | "scope" | "run">;
  current(): boolean;
}

type Hint = Pick<RunView, "run" | "scope" | "what"> & { generation: string };
interface Entry {
  key: string;
  view: Hint;
  owner: WeakRef<TraceOwner>;
  stamp: string;
  high: number;
  next?: Entry;
  previous?: Entry;
}
interface Chain { first?: Entry; last?: Entry; revision: number }

function group(scope: TrustedRunScope) {
  const { host, principal, user, chat, generation, path } = scope;
  return digest([host, principal, user, chat ?? null, generation, path.space, path.branch, path.epoch]);
}

const keyOf = (group: string, scope: RunScope, run: string) => digest([group, scope.session, scope.turn ?? null, run]);
const stamp = ({ facts }: TraceOwner) => digest([facts.store, facts.scope, facts.run ?? null]);

function current(entry: Entry) {
  try {
    const owner = entry.owner.deref();
    return !!owner && owner.current() && stamp(owner) === entry.stamp;
  } catch { return false; }
}

export function activeIndex(capacity: number) {
  const lists = new Map<string, Chain>();
  const entries = new Map<string, Entry>();
  const retired = new Set<string>();
  const lost = new Set<string>();
  let revision = 0;
  let cut = false;
  let closed = false;

  function remove(list: Chain, key: string) {
    const entry = entries.get(key);
    if (entry) {
      if (entry.previous) entry.previous.next = entry.next;
      else list.first = entry.next;
      if (entry.next) entry.next.previous = entry.previous;
      else list.last = entry.previous;
      entries.delete(key);
      list.revision = ++revision;
    }
    // A late start or run-level resume cannot undo a terminal observation.
    // When bounded ordinal history rolls over, only a current Stock head
    // can distinguish a new candidate from replay.
    if (retired.size >= capacity) {
      const oldest = retired.values().next().value;
      if (oldest !== undefined) retired.delete(oldest);
    }
    retired.add(key);
  }

  function observe(owner: TraceOwner, item: StockTraceRecord | StreamPiece, result: ReturnType<TraceIntake>) {
    if (closed || result === "duplicate" || result === "accept" && !("event" in item)) return;
    const { scope, run, generation, path } = item;
    const trusted = owner.facts.scope;
    if (owner.facts.run !== run || !run || !scope.session || scope.user !== trusted.user || scope.chat !== trusted.chat
      || scope.session !== trusted.session || scope.turn !== trusted.turn || generation !== trusted.generation
      || !same(path, trusted.path)) return;
    const lane = group(trusted);
    const key = keyOf(lane, scope, run);
    if (retired.has(key)) return;
    const list: Chain = lists.get(lane) ?? { revision: 0 };
    const entry = entries.get(key);
    const lose = () => {
      remove(list, key);
      if (!list.first) lists.delete(lane);
      if (lost.size < capacity) lost.add(lane);
      else if (!lost.has(lane)) cut = true;
    };
    if (result === "reset" || result === "gap") return lose();
    if (!("event" in item)) return;
    const { seq, event } = item;
    if (entry && seq <= entry.high) return;
    if (entry && (entry.stamp !== stamp(owner) || seq !== entry.high + 1)) return lose();
    if (event.kind === "run_ended" || event.kind === "job" && event.job.id === run && event.job.ended !== undefined) {
      if (event.kind === "job" && !same(event.job.scope, scope)) return lose();
      remove(list, key);
      if (!list.first) lists.delete(lane);
      return;
    }
    if (entry) entry.high = seq;
    if (event.kind !== "run_started" && !(event.kind === "resumed" && "run" in event)) return;
    if (scope.chat === undefined && event.run !== "job") return;
    if (entry) {
      if (entry.view.what !== event.run || entry.owner.deref() !== owner) lose();
      return;
    }
    if (seq !== 1 || entries.size >= capacity) return lose();
    const { user, chat, session, turn } = scope;
    const view: Hint = { scope: chat === undefined ? { user, session } : { user, chat, session, turn }, run, generation, what: event.run };
    const added: Entry = { key, view, owner: new WeakRef(owner), stamp: stamp(owner), high: seq, previous: list.last };
    if (list.last) list.last.next = added;
    else list.first = added;
    list.last = added;
    lists.set(lane, list);
    entries.set(key, added);
    list.revision = ++revision;
  }

  function snapshot(account: TrustedRunScope, target?: Pick<Hint, "scope" | "run">) {
    const lane = group(account);
    // A change to another run must not invalidate an exact page or field.
    const focus = target && keyOf(lane, target.scope, target.run);
    const position = () => focus ? entries.get(focus)?.stamp ?? "" : [lists.get(lane)?.revision ?? 0, cut || lost.has(lane)].join("/");
    const rev = position();
    const held = new Set<Entry>();
    return {
      revision: rev,
      current: () => !closed && rev === position() && [...held].every(current),
      next(after?: string) {
        requireEvidence(!focus && !closed && rev === position(), "stale");
        const prior = after && entries.get(after);
        if (after) requireEvidence(prior && keyOf(lane, prior.view.scope, prior.view.run) === after, "stale");
        const list = lists.get(lane);
        const entry = prior ? prior.next : list?.first;
        // Until a durable startup inventory is supplied, silence cannot
        // certify that no earlier work is still running.
        if (!entry) return { reason: cut || lost.has(lane) ? "unavailable" as const : "unknown" as const };
        if (!current(entry)) return { key: entry.key, reason: "forbidden" as const };
        held.add(entry);
        return { key: entry.key, view: entry.view };
      },
      get(scope: TrustedRunScope, run: string) {
        if (closed || rev !== position() || group(scope) !== lane) return;
        const key = keyOf(lane, scope, run);
        if (focus && focus !== key) return;
        const entry = entries.get(key);
        if (!entry || !current(entry)) return;
        const original = entry.owner.deref()?.facts.scope;
        if (!original || !same(original.path, scope.path) || !same(original.grant, scope.grant)) return;
        held.add(entry);
        return entry.view;
      },
    };
  }

  function close() {
    closed = true;
    lost.clear();
    lists.clear();
    entries.clear();
    retired.clear();
  }
  return { observe, snapshot, close };
}
