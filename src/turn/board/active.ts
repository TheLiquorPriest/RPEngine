// §5.3. The public Live subscription supplies hints only. A hint never
// authorizes a read or identifies a generation. Rejoin it to Stock runHeads
// inside the owner's read. Retain no traffic or historical run list.
import type { LiveApi, RunScope, RunView } from "rp-harness/contract";
import { digest, requireEvidence } from "../evidence/scope";

type Hint = Pick<RunView, "run" | "scope" | "what">;
interface Entry { key: string; view: Hint; next?: Entry; previous?: Entry }
interface Chain { first?: Entry; last?: Entry }

const id = (scope: RunScope, run: string) => digest([scope.user, scope.chat ?? null, scope.session, scope.turn ?? null, run]);

export function activeIndex(live: LiveApi, user: string, capacity: number, stopping: AbortSignal) {
  const lists = new Map<string | null, Chain>();
  const entries = new Map<string, Entry>();
  let revision = 0;
  let complete = true;
  const stop = live.subscribe({ user }, item => {
    if (!complete) return;
    if (item.type === "cut") { complete = false; return; }
    if (item.type !== "event") return;
    const { scope, run, event } = item.record;
    if (scope.user !== user || !scope.session || !run) return;
    const chat = scope.chat ?? null;
    if (event.kind === "run_started" || event.kind === "resumed" && "run" in event) {
      if (chat === null && event.run !== "job") return;
      const key = id(scope, run);
      if (entries.has(key)) return;
      if (entries.size >= capacity) { complete = false; return; }
      const list: Chain = lists.get(chat) ?? {};
      const entry: Entry = { key, view: { scope: { ...scope }, run, what: event.run }, previous: list.last };
      if (list.last) list.last.next = entry;
      else list.first = entry;
      list.last = entry;
      lists.set(chat, list);
      entries.set(key, entry);
      revision++;
    } else if (event.kind === "run_ended" || event.kind === "job" && event.job.id === run && event.job.ended !== undefined) {
      const key = id(scope, run);
      const entry = entries.get(key);
      const list = lists.get(chat);
      if (!entry || !list) return;
      if (entry.previous) entry.previous.next = entry.next;
      else list.first = entry.next;
      if (entry.next) entry.next.previous = entry.previous;
      else list.last = entry.previous;
      entries.delete(key);
      if (!list.first) lists.delete(chat);
      revision++;
    }
  });
  function close() {
    complete = false;
    stop();
    lists.clear();
    entries.clear();
  }
  if (stopping.aborted) close();
  else stopping.addEventListener("abort", close, { once: true });
  return {
    get revision() { return complete ? revision : null; },
    next(chat: string | null, after?: string) {
      requireEvidence(complete, "unavailable");
      const prior = after && entries.get(after);
      if (after) requireEvidence(prior && (prior.view.scope.chat ?? null) === chat, "stale");
      const entry = prior ? prior.next : lists.get(chat)?.first;
      return entry ? { key: entry.key, view: entry.view } : null;
    },
    get(scope: RunScope, run: string) { return complete ? entries.get(id(scope, run))?.view : undefined; },
  };
}
