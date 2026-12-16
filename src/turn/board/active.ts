// §5.3. A candidate is a hint from the original operation, never a grant.
// Keep only lifecycle coordinates and a weak check. The reader must still
// acquire the selected seat and confirm the exact active Stock head.
import type { AuthorityLease, RunScope, RunView, StockTraceRecord, StreamPiece, TrustedRunScope } from "rp-harness/contract";
import type { BoardStream } from "../../shared/board";
import type { TraceIntake } from "../../app/live";
import { digest, requireEvidence, same } from "../evidence/scope";

export const boardLifecycle = Symbol("board");
export interface TraceOwner {
  readonly facts: Pick<AuthorityLease, "store" | "scope" | "run" | "limits">;
  current(): boolean;
}

type Hint = Pick<RunView, "run" | "scope" | "what"> & { generation: string };
type Open = Readonly<{ agent: string; call: number; attempt: number; text: number; thinking: number }>;
interface Entry {
  // Borrow the original cursor's bounded counters. Never retain a delta.
  calls: ReadonlyMap<string, Open>;
  version: number;
  started: number;
  lead?: string;
  chosen?: { seq: number; workflow: string; phase?: string };
  key: string;
  view: Hint;
  owner: WeakRef<TraceOwner>;
  stamp: string;
  high: number;
  next?: Entry;
  previous?: Entry;
}
interface Chain { first?: Entry; last?: Entry; count: number; revision: number }

export function boardGroup(scope: TrustedRunScope) {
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
      list.count--;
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

  function observe(owner: TraceOwner, item: StockTraceRecord | StreamPiece, result: ReturnType<TraceIntake>,
    calls?: ReadonlyMap<string, Open>) {
    if (closed || result === "duplicate") return;
    const { scope, run, generation, path } = item;
    const trusted = owner.facts.scope;
    if (owner.facts.run !== run || !run || !scope.session || scope.user !== trusted.user || scope.chat !== trusted.chat
      || scope.session !== trusted.session || scope.turn !== trusted.turn || generation !== trusted.generation
      || !same(path, trusted.path)) return;
    const lane = boardGroup(trusted);
    const key = keyOf(lane, scope, run);
    if (retired.has(key)) return;
    const list: Chain = lists.get(lane) ?? { revision: 0, count: 0 };
    const entry = entries.get(key);
    const lose = () => {
      remove(list, key);
      if (!list.first) lists.delete(lane);
      if (lost.size < capacity) lost.add(lane);
      else if (!lost.has(lane)) cut = true;
    };
    if (result === "reset" || result === "gap") return lose();
    if (!calls || entry && (entry.calls !== calls || entry.stamp !== stamp(owner))) return lose();
    if (!("event" in item)) {
      if (entry) entry.version++;
      return;
    }
    const { seq, event } = item;
    if (entry && seq <= entry.high) return;
    if (entry && seq !== entry.high + 1) return lose();
    if (event.kind === "run_ended" || event.kind === "job" && event.job.id === run && event.job.ended !== undefined) {
      if (event.kind === "job" && !same(event.job.scope, scope)) return lose();
      remove(list, key);
      if (!list.first) lists.delete(lane);
      return;
    }
    if (entry) {
      entry.high = seq;
      if (event.kind === "call_started" || event.kind === "call_ended" || event.kind === "call_failed"
        || event.kind === "waiting" || event.kind === "paused" || event.kind === "resumed" || event.kind === "player_answered"
        || event.kind === "approval_asked" || event.kind === "approval_answered" || event.kind === "agent_ended") entry.version++;
      if (event.kind === "agent_started" && event.operation === "lead" && item.agent) {
        if (entry.lead && entry.lead !== item.agent.id) return lose();
        entry.lead = item.agent.id;
        entry.version++;
      }
      if (event.kind === "workflow" && event.by === "chosen" && entry.lead && item.agent?.id === entry.lead) {
        const { workflow, phase } = event;
        const preview = owner.facts.limits.preview;
        entry.chosen = workflow && workflow.length <= preview && (!phase || phase.length <= preview)
          ? { seq, workflow, phase } : undefined;
        entry.version++;
      }
    }
    if (event.kind !== "run_started" && !(event.kind === "resumed" && "run" in event)) return;
    if (scope.chat === undefined && event.run !== "job" && event.run !== "talk") return;
    if (entry) {
      if (entry.view.what !== event.run || entry.owner.deref() !== owner) return lose();
      entry.chosen = undefined;
      entry.lead = item.agent?.id;
      entry.version++;
      return;
    }
    if (seq !== 1 || entries.size >= capacity) return lose();
    const { user, chat, session, turn } = scope;
    const view: Hint = { scope: chat === undefined ? { user, session } : { user, chat, session, turn }, run, generation, what: event.run };
    const added: Entry = { key, view, calls, version: 0, started: item.at, lead: item.agent?.id,
      owner: new WeakRef(owner), stamp: stamp(owner), high: seq, previous: list.last };
    if (list.last) list.last.next = added;
    else list.first = added;
    list.last = added;
    list.count++;
    lists.set(lane, list);
    entries.set(key, added);
    list.revision = ++revision;
  }

  function snapshot(account: TrustedRunScope, target?: Pick<Hint, "scope" | "run">) {
    const lane = boardGroup(account);
    // A change to another run must not invalidate an exact page or field.
    const focus = target && keyOf(lane, target.scope, target.run);
    const position = () => focus ? entries.get(focus)?.stamp ?? "" : [lists.get(lane)?.revision ?? 0, cut || lost.has(lane)].join("/");
    const rev = position();
    const held = new Map<Entry, number>();
    function pin(entry: Entry) {
      if (!held.has(entry)) held.set(entry, entry.version);
    }
    return {
      revision: rev,
      count: lists.get(lane)?.count ?? 0,
      current: () => !closed && rev === position() && [...held].every(([entry, v]) => entry.version === v && current(entry)),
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
        pin(entry);
        return { key: entry.key, view: entry.view };
      },
      get(scope: TrustedRunScope, run: string) {
        if (closed || rev !== position() || boardGroup(scope) !== lane) return;
        const key = keyOf(lane, scope, run);
        if (focus && focus !== key) return;
        const entry = entries.get(key);
        if (!entry || !current(entry)) return;
        const original = entry.owner.deref()?.facts.scope;
        if (!original || !same(original.path, scope.path) || !same(original.grant, scope.grant)) return;
        pin(entry);
        return entry.view;
      },
      details(scope: TrustedRunScope, run: string, rows: number, bytes: number) {
        const view = this.get(scope, run);
        if (!view) return;
        const entry = entries.get(keyOf(lane, scope, run))!;
        const streams: BoardStream[] = [];
        let used = 0;
        if (entry.calls.size > rows) return { omitted: "oversize" as const };
        for (const { agent, call, attempt, text, thinking } of entry.calls.values()) {
          const head = { run, generation: view.generation, scope: view.scope, agent, call, attempt,
            textAt: text, thinkingAt: thinking };
          used += Buffer.byteLength(JSON.stringify(head)) + 1;
          if (used > bytes) return { omitted: "oversize" as const };
          streams.push(head);
        }
        return { streams, started: entry.started, lead: entry.lead, chosen: entry.chosen };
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
