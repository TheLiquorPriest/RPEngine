// §5.resiliency, §5.3 and §5.7. The Assistant reads one authenticated catalog,
// thread or run at a time. Stock owns the durable cut and the opaque cursors.
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import type {
  CommandReceipt, ReadBudget, ReadRange, ScopeRef,
  TalkEntrySummary, TalkField, TalkHead, TalkView, Target, TracePage, TrustedRunScope, Unavailable,
} from "rp-harness/contract";
import { type CallAuth, problemsOf, RouteError, traceRecord } from "../app";
import type { TalkWork, TraceRecord } from "../shared/api";
import { advanceWork, emptyWork, type WorkEvent } from "../shared/talk-work";
import type { Destination, ReadTarget } from "./authority";
import { digest, EvidenceError, same } from "./evidence/scope";
import type { Turns } from "./lane";
import { ownerPage, ownerScope } from "./authority/owner";
import { NO_SESSION } from "./turns";
import { recorded, saveControl, steerOps } from "./steer";
import { talkShown } from "./talk";

type WorkRow = Omit<TraceRecord, "event"> & {
  event: WorkEvent;
  path: ScopeRef; generation: string; revision: string;
};

export interface TalkReadBinding {
  limits: { boardReadRows: number; boardReadBytes: number };
  // The host joins exact event revisions to their parent and approved work
  // fields. TraceSummary alone cannot prove which helper produced an answer.
  checkpoint?(target: Target, rev: string, budget: ReadBudget): Promise<{
    generation: string; path: ScopeRef; rev: string; work: TalkWork;
    pending?: { stint: string; call: string; invocation: string }[];
  } | undefined>;
  project?(target: Target, page: TracePage, budget: ReadBudget): Promise<(WorkRow | undefined)[] | undefined>;
}
// For the local recorder a verified summary already gives us the
// sequence and run boundaries. No bodies for deltas, logs or other work.
const workDetails = new Set<TraceRecord["event"]["kind"]>([
  "resumed", "call_started", "call_ended", "call_failed",
  "tool_started", "tool_ended", "approval_asked", "approval_answered",
]);

function confirmed(item: TracePage["items"][number]): WorkEvent | undefined {
  if (item.kind === "resumed" && item.lifecycle?.kind === "resumed") {
    const life = item.lifecycle;
    if (!("run" in life)) return { kind: "resumed", call: life.call };
    if (life.run === "talk") return { ...life, run: life.run };
  }
  const facts = item.work;
  if (!facts || facts.kind !== item.kind) return;
  switch (facts.kind) {
    case "call_started": case "call_failed": case "approval_asked": return facts;
    case "approval_answered": return { ...facts, answer: { go: facts.go } };
    case "call_ended": return { kind: facts.kind, stop: facts.stop, cutShort: facts.cutShort,
      ...(facts.failed && { error: true }), hasTools: facts.hasTools };
    case "tool_started": {
      if (item.kind !== facts.kind) return;
      const name = facts.operation ?? facts.tool;
      const display = facts.addresses?.length ? `${name}: ${facts.addresses.join(", ")}` : name;
      return { kind: facts.kind, tool: facts.tool, display, callId: item.callId, invocation: item.invocation };
    }
    case "tool_ended":
      if (item.kind === facts.kind) return { kind: facts.kind, tool: facts.tool, callId: item.callId,
        invocation: item.invocation, resultRef: item.result, result: { error: facts.failed } };
  }
}

type Fragment = { seq: number; rev: string; text: string };
type Projection = ReadBudget & { stopped?: Unavailable; fragment?: Fragment; charged?: boolean };
type PageCall = { user: string; auth: CallAuth; signal: AbortSignal };
type EntryRequest = { field: TalkField; revision: string; generation: string; epoch: string; from: number; to: number; after?: string };
type Position = { generation: string; scope: ScopeRef; epoch: string };
type Press = { op: string; run: string; generation: string; rev: string; epoch: string };
const size = (value: unknown) => Buffer.byteLength(JSON.stringify(value));

function refuse(reason: Unavailable): never {
  throw new RouteError(reason === "stale" || reason === "expired" ? 409 :
    reason === "forbidden" || reason === "removed" || reason === "absent" ? 404 : 503, reason);
}

function check(scope: TrustedRunScope, call: PageCall, target: Destination) {
  call.signal.throwIfAborted();
  if (call.auth.user !== call.user || scope.user !== call.user || scope.chat !== (target.chat ?? undefined) ||
      !Object.hasOwn(scope, "chat") || scope.turn !== undefined || scope.path.turn !== undefined || !scope.session || (target.session && target.session !== scope.session) ||
      !scope.generation || !scope.host || !scope.principal || !scope.path.space || !scope.path.branch || !scope.path.epoch ||
      scope.grant.space !== scope.path.space || !scope.grant.id || !scope.grant.kind || !scope.grant.rev || !scope.grant.digest || !scope.grant.space) refuse("forbidden");
}

function verify(scope: TrustedRunScope, page: Position, generation = scope.generation) {
  if (page.generation !== generation || page.epoch !== scope.path.epoch || !same(page.scope, scope.path)) refuse("stale");
}

function sameReader(a: TrustedRunScope, b: TrustedRunScope) {
  return a.user === b.user && a.session === b.session && a.chat === b.chat && a.generation === b.generation && a.host === b.host && a.principal === b.principal &&
    same(a.path, b.path) && same(a.grant, b.grant);
}

function consistent(head: TalkHead) {
  const target = head.stoppable;
  return !!target?.run && target.run === head.latestRun && target.generation === head.generation &&
    (head.view.run === undefined || head.view.run === target.run) && !!head.rev;
}

export function shown(head: TalkHead, epoch: string) {
  return {
    ...talkShown({ ...head.view, first: head.first?.preview ?? "" }),
    generation: head.generation, rev: head.rev, epoch, indexState: head.indexState, restartFailures: head.restartFailures,
    ...(head.first ? { firstSize: head.first.size, firstRevision: head.first.detail.rev } : {}),
    ...(consistent(head) ? { stoppable: { run: head.stoppable!.run, generation: head.generation, rev: head.rev, epoch } } : {}),
  };
}

export function ownerThreadView(user: string, view: TalkView) {
  const { session, chat, run, opened } = view;
  const epoch = digest({ user, chat, session });
  const generation = digest([epoch, opened]);
  const rev = digest(view);
  return { ...talkShown(view), rev, generation, epoch, stoppable: run ? { run, rev, generation, epoch } : undefined };
}

// The drawer requests the thread and its work together. Stock admits one
// batch per thread. Share only that write, never another page's read or grant.
const batches = new WeakMap<Turns, Map<string, Promise<"ready" | Unavailable>>>();

export function talkReader(turns: Turns, call: PageCall) {
  const { auth, user, signal } = call;
  signal.throwIfAborted();
  const authority = turns.authority;
  const binding = turns.talkRead;
  if (!binding) return refuse("unavailable");
  const { boardReadBytes: bytes, boardReadRows: scan } = binding.limits;
  if (![bytes, scan].every(n => Number.isSafeInteger(n) && n > 0)) refuse("overloaded");
  const budget = { bytes, scan, signal };
  const { talks, watches } = turns.harness;
  function bounded<T>(value: T): T {
    signal.throwIfAborted();
    if (size(value) > bytes) refuse("overloaded");
    return value;
  }
  async function authorized<T>(request: Promise<T>) {
    try {
      return await request;
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof RouteError) throw error;
      if (error instanceof EvidenceError && (error.code === "forbidden" || error.code === "stale")) refuse(error.code);
      return refuse("unavailable");
    }
  }
  function read<T>(target: ReadTarget, action: (scope: TrustedRunScope) => Promise<T>) {
    signal.throwIfAborted();
    const use = async (scope: TrustedRunScope) => {
      check(scope, call, target);
      const result = await action(scope);
      check(scope, call, target);
      if (target.session) {
        const own = turns.talks.scopeOf(user, target.session);
        if (!own || own.chat !== scope.chat) refuse("removed");
      }
      return bounded(result);
    };
    if (authority) return authorized(authority.read(auth, target, signal, use));
    return authorized((async () => {
      ownerPage(turns.app, auth, user, signal);
      const chat = target.chat ?? undefined;
      if (chat && turns.store.user(user).chat(chat)?.deleted !== null) refuse("removed");
      if (target.session && turns.talks.scopeOf(user, target.session)?.session !== target.session) refuse("absent");
      const result = await use(ownerScope({ user, chat, session: target.session ?? NO_SESSION }));
      ownerPage(turns.app, auth, user, signal);
      return result;
    })());
  }
  function destination(id: string) {
    const owned = turns.talks.scopeOf(user, id);
    if (!owned) return refuse("absent");
    return { kind: "talk", id, session: id, chat: owned.chat ?? null };
  }
  async function head(scope: TrustedRunScope) {
    if (!talks?.head) return refuse("unavailable");
    let value = await talks.head(scope, budget);
    signal.throwIfAborted();
    if (!authority && talks.backfill && ("unavailable" in value ? value.unavailable === "unknown"
      : value.indexState === "indexing" && !value.view.run && !value.stoppable)) {
      const pending = batches.get(turns) ?? new Map<string, Promise<"ready" | Unavailable>>();
      batches.set(turns, pending);
      const key = scope.grant.digest;
      // A batch visits one member and one bounded slice of its conversation.
      // Only Stock can say another slice is needed. Resume at its saved cut.
      for (let left = scan; left > 0; left--) {
        ownerPage(turns.app, auth, user, signal);
        if (destination(scope.session).chat !== (scope.chat ?? null) ||
            scope.chat && turns.store.user(user).chat(scope.chat)?.deleted !== null) refuse("removed");
        let batch = pending.get(key);
        if (!batch) {
          batch = talks.backfill(scope, signal).finally(() => pending.delete(key));
          pending.set(key, batch);
        }
        const result = await batch;
        signal.throwIfAborted();
        if (result === "ready" || result === "unknown" || result === "unavailable") break;
        if (result !== "indexing" && result !== "cancelled") return { unavailable: result };
        await new Promise<void>(resolve => setImmediate(resolve));
      }
      value = await talks.head(scope, budget);
      signal.throwIfAborted();
    }
    if ("unavailable" in value) return value;
    if (value.view.session !== scope.session || value.view.chat !== scope.chat || !value.generation || !value.rev) refuse("stale");
    return bounded(value);
  }

  function entry(session: string, id: string, request: EntryRequest, room = budget, parent?: TrustedRunScope): Promise<ReadRange> {
    if (!talks?.entryRange) return refuse("unavailable");
    const { field, revision: rev, generation, epoch, from, to, after: cursor } = request;
    if (!id || !rev || (cursor?.length ?? 0) > bytes || !Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from < 0 || to < from) refuse("stale");
    return read({ ...destination(session), operation: "talk-entry", entry: id, rev, generation, field, depth: "detail" }, async scope => {
      if (scope.generation !== generation || scope.path.epoch !== epoch || (parent && !sameReader(parent, scope))) refuse("stale");
      if (!authority && !parent && talks.head) {
        const value = await head(scope);
        if ("unavailable" in value) return refuse(value.unavailable);
      }
      const part = await talks.entryRange!(scope, id, field, rev, from, to, { ...room, cursor });
      signal.throwIfAborted();
      verify(scope, part);
      if ((part.unavailable && (part.text !== undefined || part.next !== undefined)) ||
          part.revision !== rev || part.field !== field || part.from !== from || part.to < from || part.to > to ||
          (part.next !== undefined && (part.next !== part.to || !part.cursor || part.next <= from)) ||
          (!part.missing.length && (part.text?.length ?? 0) !== part.to - from)) refuse("stale");
      return part;
    });
  }

  async function entries(scope: TrustedRunScope, limit: number, cursor?: string, changesOnly?: string) {
    if ((cursor?.length ?? 0) > bytes) refuse("overloaded");
    if (!talks?.page) return refuse("unavailable");
    const dest = { ...destination(scope.session), generation: scope.generation };
    const page = await read({ ...dest, operation: "talk-page", depth: "summary" }, async current => {
      if (!sameReader(scope, current)) refuse("stale");
      return talks.page!(current, { ...budget, limit: Math.min(limit, scan), cursor });
    });
    verify(scope, page);
    if (page.unavailable && (page.items.length || page.next)) refuse(page.unavailable);
    if (!page.unavailable && !page.asOf) refuse("unknown");
    if (page.items.length > Math.min(limit, scan) || (page.more && !page.next)) refuse("overloaded");
    const seen = new Set<string>();
    let remaining = bytes - size(page);
    let reads = scan;
    // Default pages already include excerpts. Only ask again for a missing
    // field that can fit. Large answers and arguments use explicit ranges.
    async function field(e: TalkEntrySummary, name: TalkField) {
      if (changesOnly && (changesOnly !== e.id || name !== "arguments" || e.role !== "tool" || e.tool !== "tool_use")) return;
      const length = e.truncated?.[name];
      if (length === undefined || !Number.isSafeInteger(length) || length < 0 || length > remaining || reads <= 0) return;
      if (length === 0) return "";
      reads--;
      const part = await entry(scope.session, e.id, {
        field: name, revision: e.revision, generation: scope.generation, epoch: scope.path.epoch, from: 0, to: length,
      }, { bytes: remaining, scan: 1, signal }, scope);
      remaining -= size(part);
      if (part.unavailable || part.next !== undefined || part.missing.length || part.total !== length || part.to !== length) return;
      return part.text;
    }
    const items = [];
    for (const e of page.items) {
      signal.throwIfAborted();
      if (!e.id || seen.has(e.id) || !e.revision || e.detail.id !== e.id || e.detail.rev !== e.revision ||
          !e.detail.digest || e.detail.space !== scope.path.space || e.detail.kind !== "talk") refuse("stale");
      seen.add(e.id);
      const base = { id: e.id, at: e.at, revision: e.revision, placement: e.placement, state: e.state, sizes: e.truncated };
      const error = e.state === "failed" || e.state === "interrupted" ? true as const : undefined;
      if (e.role === "tool") {
        if (e.result && (!e.result.digest || e.result.id !== e.id || e.result.rev !== e.revision || e.result.space !== scope.path.space ||
            e.result.kind !== "talk-result")) refuse("stale");
        const raw = e.excerpt?.length === e.truncated?.arguments ? e.excerpt : await field(e, "arguments");
        let args: import("../shared/json").JsonValue = null;
        let partial = raw === undefined;
        if (raw !== undefined) {
          try {
            args = JSON.parse(raw);
            // Reject deeply nested input that cannot be safely encoded again.
            JSON.stringify(args);
          } catch { args = null; partial = true; }
        }
        const answer = e.result ? await field(e, "answer") : undefined;
        items.push({ ...base, kind: e.role, agent: e.agent, call: e.call, tool: e.tool, arguments: args, answer: answer ?? "",
          error, partial: partial || (answer === undefined && (e.result !== null || e.state !== "pending")), invocation: e.invocation });
      } else {
        // Restore the full message when it fits the page. Oversized fields
        // retain their preview and the same revision-bound range control.
        const text = !authority && e.excerpt?.length !== e.truncated?.text
          ? await field(e, "text") ?? e.excerpt ?? "" : e.excerpt ?? "";
        const partial = text.length !== e.truncated?.text;
        if (e.role === "user") items.push({ ...base, kind: e.role, text, partial,
          steer: e.placement === "steer" ? true as const : undefined,
          followUp: e.placement === "followUp" ? true as const : undefined,
          unanswered: e.placement === "unanswered" ? true as const : undefined });
        else {
          const thinking = await field(e, "thinking");
          items.push({ ...base, kind: e.role, text, agent: e.agent, thinking, error,
            partial: partial || (e.truncated?.thinking !== undefined && thinking === undefined) });
        }
      }
    }
    return { items, next: page.next, gaps: page.gaps, unavailable: page.unavailable, asOf: page.asOf };
  }

  async function project({ scope, run, generation }: Target, page: TracePage, room: Projection) {
    const { evidence } = turns.harness;
    const local = !authority && scope.grant.kind === "local";
    if (!evidence && !local) return;
    let remaining = (room.bytes ?? bytes) - (room.charged ? 0 : size(page));
    const rows: (WorkRow | undefined)[] = [];
    for (const item of page.items) {
      signal.throwIfAborted();
      if (room.stopped || local && !workDetails.has(item.kind)) {
        rows.push(undefined);
        continue;
      }
      const parent = item.parent;
      const ref = item.detail;
      const field = item.truncated?.find(part => part.field === "event");
      // AgentRef.parent alone cannot identify which call started a kept helper.
      if ((item.agent?.parent !== undefined && !parent) || (parent && (!parent.agent || !parent.call ||
          !parent.run || !item.agent || parent.agent !== item.agent.parent)) ||
          !ref || ref.part !== undefined || ref.digest !== ref.rev ||
          !field || !same(field.ref, ref) || !Number.isSafeInteger(field.size) ||
          field.size <= 0) {
        rows.push(undefined);
        continue;
      }
      const identity = { run, generation, parent, path: scope.path, revision: ref.rev, seq: item.seq, at: item.at,
        scope: { user: scope.user, session: scope.session, chat: scope.chat }, agent: item.agent, attempt: item.attempt };
      const fact = local && confirmed(item);
      if (fact) {
        rows.push({ ...identity, event: fact });
        continue;
      }
      if (!evidence || remaining <= 0) {
        room.stopped = evidence ? "indexing" : "unavailable";
        rows.push(undefined);
        continue;
      }
      if (room.fragment && (room.fragment.seq !== item.seq || room.fragment.rev !== ref.rev)) refuse("stale");
      const from = room.fragment?.text.length ?? 0;
      const part = await read({ kind: "run", id: run, session: scope.session, chat: scope.chat ?? null,
        run, generation, operation: "trace-detail", depth: "detail", field: "event", parts: ref }, async current => {
        if (!sameReader(scope, current)) refuse("stale");
        return evidence.range(current, ref, "event", { from, to: field.size, bytes: remaining, scan, signal });
      }).catch(error => {
        signal.throwIfAborted();
        if (local && error instanceof RouteError && error.status === 503) return;
        throw error;
      });
      if (!part) {
        room.stopped = "unavailable";
        rows.push(undefined);
        continue;
      }
      verify(scope, part, generation);
      if (part.unavailable === "forbidden" || part.unavailable === "removed") refuse(part.unavailable);
      remaining -= size(part);
      if (remaining < 0 || part.unavailable || part.missing.length || part.field !== "event" ||
          part.revision !== ref.rev || part.from !== from || part.total !== field.size || part.to > field.size ||
          !part.text || part.text.length !== part.to - from) {
        room.stopped = part.unavailable ?? "unavailable";
        rows.push(undefined);
        continue;
      }
      const text = (room.fragment?.text ?? "") + part.text;
      if (part.next !== undefined || part.to !== field.size) {
        if (part.next === part.to && part.to < field.size) {
          room.fragment = { seq: item.seq, rev: ref.rev, text };
          room.stopped = "indexing";
        } else room.stopped = "unreadable";
        rows.push(undefined);
        continue;
      }
      delete room.fragment;
      let event: unknown;
      try { event = JSON.parse(text); } catch { room.stopped = "unreadable"; rows.push(undefined); continue; }
      const row: unknown = { ...identity, event };
      rows.push(verifiedRow(row) ? row : undefined);
    }
    room.bytes = Math.max(0, remaining);
    return rows;
  }

  async function observe(id: string) {
    const dest = destination(id);
    return read({ ...dest, operation: "talk-head", depth: "summary" }, async scope => {
      const value = await head(scope);
      if ("unavailable" in value) return refuse(value.unavailable);
      return { scope, talk: shown(value, scope.path.epoch) };
    });
  }

  async function ownerThread(id: string, requested: "stopTalk" | "closeTalk", press?: Partial<Press>, lookup?: string) {
    const scope = turns.talks.scopeOf(user, id);
    const check = () => {
      ownerPage(turns.app, auth, user, signal);
      if (!scope || !same(scope, turns.talks.scopeOf(user, id))) refuse("removed");
    };
    check();
    if (!scope || !talks || authority) return refuse("unavailable");
    const view = async () => {
      if (talks.head) return (await observe(id)).talk;
      const v = await talks.get(scope);
      check();
      if (!v || v.session !== id || v.chat !== scope.chat) return refuse("absent");
      return ownerThreadView(user, v);
    };
    const talk = await view();
    const op = lookup ?? press?.op ?? crypto.randomUUID();
    const argsDigest = digest([user, requested, id, press ?? null]);
    const prior = recorded(turns, user, op);
    if (prior) {
      const { receipt } = prior;
      if (receipt.target !== id || receipt.requested !== requested || !lookup && receipt.argsDigest !== argsDigest) refuse("stale");
      return { talk, receipt, op, state: receipt.state, stopped: prior.done === true };
    }
    if (lookup) return refuse("absent");
    if (press && (!press.op || !press.rev || talk.rev !== press.rev || talk.epoch !== press.epoch
      || talk.generation !== press.generation || requested === "stopTalk" &&
      (!press.run || press.run !== talk.stoppable?.run))) refuse("stale");
    const receipt: CommandReceipt = { requested, target: id, op, argsDigest, observed: talk.rev,
      generation: talk.generation, state: "uncertain", affected: [], survivors: [] };
    await saveControl(turns, user, { receipt }, check);
    const now = await view();
    check();
    if (!same(talk, now)) refuse("stale");
    const done = requested === "stopTalk" ? await talks.stop(scope) : !!await talks.close(scope);
    receipt.state = done ? "effective" : "refused";
    if (done) receipt.affected.push(id);
    await saveControl(turns, user, { receipt, done });
    const updated = await view();
    check();
    turns.talks.recent?.closed(user, updated, requested === "stopTalk" && done);
    return bounded({ talk: updated, receipt, op, state: receipt.state, stopped: requested === "stopTalk" && done });
  }

  async function closeReceipt<T>(id: string, op: string, reply: (receipt: CommandReceipt) => Promise<T>,
    press?: Omit<Press, "run" | "op">) {
    if (!authority?.closeIntent || !talks?.closeReceipt || !talks.closeThread) return refuse("unavailable");
    if (size([id, op, press]) > bytes) return refuse("overloaded");
    if (!op?.trim()) return refuse("stale");
    const { talk, scope } = await observe(id);
    const { generation, path: { epoch, attempt } } = scope;
    if (press && (press.epoch !== epoch || press.generation !== generation || !press.rev?.trim())) return refuse("stale");
    const fresh = press && press.rev === talk.rev && talk.generation === generation;
    // A later head can only reconcile an existing receipt. The issuer gets
    // no new selection on lookup or when the observed cut has changed.
    const selected = fresh ? { session: id, chat: talk.chat, generation, epoch, rev: press.rev, attempt } : undefined;
    const original = await authorized(authority.closeIntent(call, op, selected));
    signal.throwIfAborted();
    if (!original) return refuse(press ? "stale" : "absent");
    const { target, control, variant } = original;
    if (variant.kind !== "closeTalk" || !original.close || !sameReader(scope, original.close.scope)
      || target.id !== id || control.op !== op || press && press.rev !== control.expectedRev) return refuse("stale");
    return authorized(authority.command(auth, target, control, variant, signal, async owner => {
      check(owner, call, target);
      if (!sameReader(owner, scope)) return refuse("stale");
      const verify = (receipt: CommandReceipt) => {
        if (receipt.requested !== "closeTalk" || receipt.op !== op || receipt.target !== id ||
          receipt.generation !== generation || receipt.observed !== control.expectedRev ||
          receipt.argsDigest !== digest({ scope: owner, control, variant })) return refuse("stale");
        return bounded(receipt);
      };
      const prior = await talks.closeReceipt!(owner, op);
      signal.throwIfAborted();
      if (prior) {
        verify(prior);
        if (!press || prior.state !== "pending") return reply(prior);
      } else if (!fresh) return refuse(press ? "stale" : "absent");
      return reply(verify(await talks.closeThread!(owner, control, variant.target)));
    }, digest(original)));
  }

  return {
    read, destination, head, entries, entry, authorized, ownerThread,
    async close(id: string, op: string, press: Omit<Press, "run" | "op">) {
      // Keep the command hold through the independent head read. Withdrawal
      // during that read must suppress even a previously committed receipt.
      return closeReceipt(id, op, async receipt => bounded({ talk: (await observe(id)).talk, receipt }), press);
    },
    async receipt(id: string, op: string) {
      if (!authority) return { receipt: (await ownerThread(id, "closeTalk", undefined, op)).receipt };
      return closeReceipt(id, op, async receipt => bounded({ receipt }));
    },
    async view(id: string) {
      return (await observe(id)).talk;
    },
    async list(chat: string | null, after?: string, limit?: number) {
      // Before the first placement there is no seat on which to ask
      // Harness for heads. This proof covers only the no-chat destination.
      if (chat === null && user === auth.user && authority?.firstCatalog?.(auth, signal)) {
        if (after !== undefined) return refuse("stale");
        return bounded({ items: [], next: null });
      }
      return read({ kind: "talks", id: chat ?? user, chat, operation: "talk-heads", depth: "summary" }, async scope => {
        if (!talks?.heads) return refuse("unavailable");
        const empty = authority?.emptyTalks?.(scope);
        const cap = await turns.talks.threadLimit(scope);
        const count = Math.min(limit ?? cap, cap, scan);
        signal.throwIfAborted();
        // Local threads of no chat each have their own seat. Page the owner's
        // openings first, then read each indexed head at its actual session.
        if (!authority && turns.talks.recent) {
          const page = turns.talks.recent.list(call, chat, count, after);
          let used = size(page);
          for (const [index, item] of page.items.entries()) {
            const target = destination(item.id);
            if (target.chat !== chat) return refuse("removed");
            const current = await read({ ...target, operation: "talk-head", depth: "summary" }, async owner => {
              const value = await head(owner);
              if (!("unavailable" in value)) return shown(value, owner.path.epoch);
              if (value.unavailable === "unknown" && "kind" in item) return item;
              return refuse(value.unavailable);
            });
            used += size(current) - size(item);
            if (used > bytes) return refuse("overloaded");
            page.items[index] = current;
          }
          return page;
        }
        if (empty) {
          if (after !== undefined || !empty()) return refuse("stale");
          return { items: [], next: null };
        }
        const page = bounded(await talks.heads(user, { chat, scope }, { ...budget, cursor: after, limit: count }));
        verify(scope, page);
        if (page.unavailable || page.gaps.length) return refuse(page.unavailable ?? page.gaps[0]!.reason);
        if (page.items.length > count || (page.more && !page.next)) refuse("overloaded");
        const items = page.items.map(value => {
          const own = turns.talks.scopeOf(user, value.view.session);
          if (!own || own.chat !== scope.chat || value.view.chat !== scope.chat) refuse("removed");
          return shown(value, scope.path.epoch);
        });
        return { items, next: page.next ?? null };
      });
    },
    async stop(id: string, press: Press) {
      if (size([id, press]) > bytes) return refuse("overloaded");
      const { talk, scope } = await observe(id);
      const { run, generation, rev, epoch, op } = press;
      if (!talk.stoppable || !same(talk.stoppable, { run, generation, rev, epoch }) || scope.generation !== generation)
        return refuse("stale");
      signal.throwIfAborted();
      const steering = steerOps(turns);
      const { receipt, done } = await authorized(steering.page(call, { kind: "stopTalk", session: id, run },
        { op, chat: talk.chat, generation, rev, epoch, run, attempt: scope.path.attempt }));
      const stopped = receipt.state === "effective" && done === true;
      const updated = await observe(id);
      if (!sameReader(scope, updated.scope)) return refuse("stale");
      // The page command has released its hold. Reauthorize a retained
      // result after the independent read. Refusals need not be stored.
      if (receipt.state !== "refused" && !same(receipt, (await authorized(steering.receipt(call, op))).receipt))
        return refuse("stale");
      return bounded({ stopped, talk: updated.talk, op, state: receipt.state, receipt });
    },
    async work(id: string, after?: string, limit = scan) {
      const dest = destination(id);
      if (!authority && !talks?.head) {
        const recent = turns.talks.recent;
        const scope = turns.talks.scopeOf(user, id);
        if (!scope || !recent) return refuse("absent");
        const active = turns.harness.live.running(user).find(v => v.what === "talk" && v.scope.user === user &&
          v.scope.chat === scope.chat && v.scope.session === id);
        const run = recent.latest(call, scope, active?.run);
        if (!run || after) return missing(null, "unknown");
        const records = await turns.trace.records(scope, run);
        if (recent.latest(call, scope) !== run) return refuse("stale");
        if (!records.length || records.length > Math.min(limit, scan)) return missing(run, "unknown");
        let work = emptyWork(run);
        for (const row of records) {
          if (row.run !== run || row.scope.user !== user || row.scope.session !== id
            || row.scope.chat !== scope.chat || row.seq !== work.seq + 1) return missing(run, "unknown");
          work = advanceWork(work, row);
        }
        const asks = work.asks.map(ask => ({ ...ask, approval: !work.ended && ask.answer === null && ask.question
          && turns.talks.waiting(scope, ask, bytes) ? ask.question : null }));
        return bounded({ ...work, asks, now: Date.now() });
      }
      return read({ ...dest, operation: "talk-head", depth: "summary" }, async scope => {
        const value = await head(scope);
        if ("unavailable" in value) return missing(null, value.unavailable);
        const run = value.latestRun;
        // A projected conversation has entries but no recorded execution.
        if (!authority && !run && !value.view.run && !after && value.indexState === "ready")
          return { ...emptyWork(null), now: Date.now() };
        if (!run || (value.view.run && value.view.run !== run)) return missing(null, value.indexState === "preparing" ? "preparing" : "unknown");
        if (!watches.tracePage) return missing(run, "unavailable");
        const target = { run, generation: value.generation };
        return read({ ...dest, ...target, id: run, kind: "run", operation: "trace-page", depth: "summary" }, async current => {
          if (!sameReader(scope, current)) return refuse("stale");
          const work = await workAt(turns, { ...binding, project: binding.project ?? project }, { scope: current, ...target },
            value, { ...budget }, auth, after, Math.min(limit, scan));
          if (!authority && work.asks.some(ask => ask.approval)) {
            const latest = await head(current);
            if ("unavailable" in latest || latest.rev !== value.rev || !consistent(latest) || latest.view.run !== run)
              return missing(run, "stale");
          }
          return work;
        });
      });
    },
  };
}

function verifiedRow(row: unknown): row is WorkRow {
  return problemsOf(traceRecord, row).length === 0;
}

// Work pages must carry the folded prefix and unresolved invocations with
// Stock's pinned cursor. No page may submit its own projection or approvals.
interface Prefix {
  work: TalkWork;
  open: [string, string | null][];
  carried?: string[];
  linked?: boolean;
  after: number;
  cursor?: string;
  predecessor?: string;
  pins?: Fold["pins"];
  fragment?: Fragment;
  single?: boolean;
  asOf: string;
  high: number;
}

// A checkpoint is reusable only after the reader independently proves
// the same run cut. Keep completed folds apart from unparsed event bytes.
type Fold = { work: TalkWork; open: [string, string | null][]; pins: [string, string, number][] };
// Opaque continuations carry a reference, never a nested series of
// serialized predecessor folds. Expiry is explicit and does not confer a grant.
type Held<T> = Map<string, { value: T; bytes: number }>;
const completed = new WeakMap<Turns, Held<Fold>>();
const checkpoints = new WeakMap<Turns, Held<Prefix>>();
function retain<T>(store: WeakMap<Turns, Held<T>>, turns: Turns, key: string, value: T, limit: number) {
  const map = store.get(turns) ?? new Map();
  store.set(turns, map);
  map.delete(key);
  const bytes = size(value);
  const room = turns.app.config.workers.decodedBytes;
  if (bytes > room) return false;
  let total = bytes;
  for (const entry of map.values()) total += entry.bytes;
  while (map.size >= limit || total > room) {
    const first = map.keys().next().value!;
    total -= map.get(first)!.bytes;
    map.delete(first);
  }
  map.set(key, { value, bytes });
  return true;
}

const secret = randomBytes(32);

function seal(turns: Turns, query: Buffer, prefix: Prefix, scan: number) {
  const id = randomBytes(24).toString("base64url");
  if (!retain(checkpoints, turns, id, prefix, scan)) refuse("overloaded");
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", secret, nonce);
  cipher.setAAD(query);
  return Buffer.concat([nonce, cipher.update(id), cipher.final(), cipher.getAuthTag()]).toString("base64url");
}

function resume(turns: Turns, query: Buffer, token: string): Prefix {
  let id: string;
  try {
    const data = Buffer.from(token, "base64url");
    if (data.toString("base64url") !== token) return refuse("stale");
    const cipher = createDecipheriv("aes-256-gcm", secret, data.subarray(0, 12));
    cipher.setAAD(query);
    cipher.setAuthTag(data.subarray(-16));
    id = Buffer.concat([cipher.update(data.subarray(12, -16)), cipher.final()]).toString();
  } catch { return refuse("stale"); }
  return checkpoints.get(turns)?.get(id)?.value ?? refuse("expired");
}

function missing(run: string | null, reason: string) {
  return { ...emptyWork(run), unavailable: true as const, reason, now: Date.now() };
}

// A signed checkpoint owns its restart prefix. Local history can only join
// through an explicit, scoped restart event, never TalkHead.previousRun alone.
async function workAt(turns: Turns, binding: TalkReadBinding, target: Target, head: TalkHead,
  budget: { bytes: number; scan: number; signal: AbortSignal }, auth: CallAuth, token: string | undefined, limit: number,
  history = new Set<string>(), inherited?: Map<string, string | null>, pins: Fold["pins"] = []): Promise<TalkWork> {
  const { scope, generation, run } = target;
  const { signal, bytes, scan } = budget;
  const { watches } = turns.harness;
  const local = !turns.authority && scope.grant.kind === "local";
  const earlier = history.size > 0;
  history.add(run);
  if ((token?.length ?? 0) > bytes) refuse("overloaded");
  const query = Buffer.from(digest([auth, target, head.workRev, bytes, scan, limit]));
  const saved = token === undefined ? undefined : resume(turns, query, token);
  if (history.size > scan) return missing(run, "overloaded");
  const cache = digest([auth, target, bytes, scan, limit]);
  const cached = earlier && local && !saved && completed.get(turns)?.get(cache)?.value;
  const verifyPins = saved?.pins ?? (cached && cached.pins);
  if (verifyPins) {
    let current = true;
    for (const [id, cut, high] of verifyPins) {
      if (history.has(id) && id !== run) return missing(run, "unknown");
      const point = await watches.tracePage!({ ...target, run: id }, { ...budget, limit: 1, after: high - 1, fields: "none" });
      verify(scope, point, generation);
      if (point.run !== id || point.unavailable || point.gaps.length || point.asOf !== cut ||
          point.high !== high || point.items[0]?.seq !== high) { current = false; break; }
    }
    if (!current && saved) refuse("stale");
    if (current && cached) {
      pins.push(...cached.pins);
      for (const [key, value] of cached.open) inherited?.set(key, value);
      return cached.work;
    }
  }
  const ancestors = [...(saved?.pins ?? [])];
  const base = saved ? undefined : await binding.checkpoint?.(target, head.workRev, budget);
  signal.throwIfAborted();
  if (base && (base.work.unavailable || base.work.run !== run || base.generation !== generation || base.rev !== head.workRev ||
      !same(base.path, scope.path) || !Number.isSafeInteger(base.work.seq) || base.work.seq < 1 ||
      base.work.agents.length + base.work.asks.length > scan || size(base) > bytes)) return missing(run, "stale");
  let work = saved?.work ?? base?.work ?? emptyWork(run);
  let linked = saved?.linked ?? false;
  const open = new Map(saved?.open);
  const carried = new Set(saved?.carried);
  if (base) {
    const pending = base.pending ?? [];
    if (pending.length > scan || pending.length !== work.agents.reduce((n, a) => n + a.tools.length, 0)) return missing(run, "unknown");
    for (const edge of pending) {
      const agent = work.agents.find(a => a.stint === edge.stint);
      if (!edge.invocation || !agent?.tools.some(tool => tool.run === run && tool.call === edge.call)) return missing(run, "unknown");
      const key = JSON.stringify([agent.id, agent.parent?.run, agent.parent?.agent, agent.parent?.call, edge.call]);
      if (open.has(key)) return missing(run, "unknown");
      open.set(key, edge.invocation);
    }
  }
  const after = saved?.after ?? work.seq;
  const request = local ? { ...budget, bytes: Math.floor(bytes / 2) } : budget;
  const page = await watches.tracePage!(target, { ...request, limit: saved?.single ? 1 : limit, after, cursor: saved?.cursor, fields: "summary" });
  signal.throwIfAborted();
  verify(scope, page, generation);
  if (page.run !== run || page.items.length > limit || size(page) > bytes) return missing(run, "stale");
  if (page.unavailable === "stale" || page.unavailable === "expired") refuse(page.unavailable);
  if (page.unavailable) return missing(run, page.unavailable);
  if (saved && (saved.asOf !== page.asOf || saved.high !== page.high)) refuse("stale");
  if (page.high === null || page.high < work.seq || !page.asOf) return missing(run, "unknown");
  const first = page.items[0]?.lifecycle;
  if (!saved && !base && (first?.kind !== "run_started" || first.run !== "talk" || page.items[0]?.kind !== first.kind)) return missing(run, "unknown");
  if (page.items.some(item => item.run !== run || (item.detail ? !item.detail.rev || !item.detail.digest ||
      item.detail.kind !== "trace" || item.detail.space !== scope.path.space : !local))) return missing(run, "unknown");
  const room: Projection = { ...budget, fragment: saved?.fragment, charged: local, bytes: local ? bytes - size(page) : bytes };
  // Local detail is fetched only at the contiguous fold boundary. A missing
  // predecessor cannot consume bytes or a fragment belonging to a later row.
  const rows = local ? page.items.map(() => undefined) :
    page.items.length ? await binding.project?.(target, page, room) : [];
  let predecessor: string | undefined;
  signal.throwIfAborted();
  let reason = page.gaps[0]?.reason;
  // A contiguous signed lifecycle still proves completion without detail.
  // Report that independently of the cursor's last fully folded event.
  const terminal = page.items.at(-1);
  const terminalKnown = !local && !page.more && !page.gaps.length && page.through === page.high &&
    terminal?.seq === page.high && terminal.kind === "run_ended" && terminal.lifecycle?.kind === "run_ended" &&
    page.items.every((item, i) => item.run === run && item.seq === work.seq + i + 1);
  if (!rows) {
    reason ??= "unavailable";
  } else if (rows.length !== page.items.length || !local && size(rows) > bytes) reason ??= "unavailable";
  else {
    const gapStart = page.gaps.reduce((first, gap) => Math.min(first, gap.from), Infinity);
    for (const [index, projected] of rows.entries()) {
      signal.throwIfAborted();
      const item = page.items[index]!;
      if (item.seq >= gapStart) break;
      if (item.seq !== work.seq + 1 || item.seq > page.high || work.ended) {
        reason = "unknown";
        break;
      }
      if (local && !workDetails.has(item.kind)) {
        // Local summaries already identify the agent, parent call and final status.
        // Missing parent evidence cannot open a new stint.
        if (item.kind === "agent_started" || item.kind === "agent_ended") {
          if (!item.agent || item.agent.parent !== item.parent?.agent || item.parent && (!item.parent.run || !item.parent.call) ||
              item.kind === "agent_ended" && item.lifecycle?.kind !== "agent_ended") {
            reason ??= "unavailable";
            break;
          } else {
            const event = item.kind === "agent_ended" && item.lifecycle?.kind === "agent_ended" ? item.lifecycle : { kind: "agent_started" as const };
            work = advanceWork(work, { run, seq: item.seq, at: item.at, agent: item.agent, parent: item.parent, event });
          }
          continue;
        }
        if (item.kind === "tool_update") {
          const key = JSON.stringify([item.agent?.id, item.parent?.run, item.parent?.agent, item.parent?.call, item.callId]);
          if (!item.agent || open.get(key) !== item.invocation) { reason ??= "unknown"; break; }
        }
        if (item.kind === "run_started" && work.seq !== 0 ||
            item.kind === "run_ended" && item.lifecycle?.kind !== "run_ended") {
          reason = "unknown";
          break;
        }
        work = { ...work, seq: item.seq, ended: item.kind === "run_ended" };
        continue;
      }
      const row = local ? (await binding.project?.(target, { ...page, items: [item] }, room))?.[0] : projected;
      if (!row) {
        // The next request starts exactly here. Never advance a decision
        // or tool edge on the far side of an unverified event.
        reason ??= room.stopped ?? "unavailable";
        break;
      }
      const event = row.event;
      if (row.seq !== item.seq || row.run !== run || item.parent && !same(item.parent, row.parent ?? null) ||
          row.revision !== item.detail?.rev || row.generation !== generation || !same(row.path, scope.path) || row.attempt !== item.attempt ||
          row.at !== item.at || row.scope.user !== scope.user || row.scope.chat !== scope.chat || row.scope.session !== scope.session ||
          row.scope.turn !== undefined || !same(row.agent ?? null, item.agent ?? null) || event.kind !== item.kind ||
          (event.kind === "run_started" && (event.run !== "talk" || work.seq !== 0)) ||
          (event.kind === "resumed" && "run" in event && event.run !== "talk") ||
          (event.kind === "agent_ended" && (item.lifecycle?.kind !== event.kind || item.lifecycle.status !== event.status)) ||
          (event.kind === "run_ended" && (item.lifecycle?.kind !== event.kind ||
            item.lifecycle.status !== event.outcome.status || item.lifecycle.released !== event.outcome.released))) {
        reason = "unknown";
        break;
      }
      if (event.kind === "resumed" && "run" in event && event.previousRun !== undefined) {
        const previous = event.previousRun;
        const link = item.lifecycle;
        if (!local || linked || !previous || history.has(previous) || (!earlier && head.previousRun !== previous) ||
            event.after !== "restart" || link?.kind !== "resumed" || !("run" in link) || link.run !== "talk" ||
            link.after !== event.after || link.previousRun !== previous ||
            work.asks.length || work.agents.some(a => a.parent || a.tools.length || a.model || a.id !== row.agent?.id)) {
          reason = "unknown";
          break;
        }
        const pending = new Map<string, string | null>();
        await new Promise<void>(resolve => setImmediate(resolve));
        const prior = await workAt(turns, binding, { ...target, run: previous }, head,
          { bytes, scan, signal }, auth, saved?.predecessor, scan, new Set(history), pending, ancestors);
        if (prior.unavailable) {
          predecessor = prior.next;
          reason = (prior.reason as Unavailable) ?? "unavailable";
          break;
        }
        linked = true;
        if (prior.unavailable || prior.ended || prior.run !== previous || !prior.agents.some(a => !a.parent && a.id === row.agent?.id)) {
          reason = "unknown";
          break;
        }
        work = { ...work, agents: prior.agents, asks: prior.asks };
        for (const [key, invocation] of pending) {
          open.set(key, invocation);
          carried.add(key);
        }
      }
      if (event.kind === "tool_started" || event.kind === "tool_update" || event.kind === "tool_ended") {
        // Stock's local recorder deliberately emits null references. The
        // matched pair describes a wait only, never a result link or grant.
        const display = local && event.invocation === null;
        if ((item.kind !== "tool_started" && item.kind !== "tool_update" && item.kind !== "tool_ended") ||
            !row.agent || event.callId !== item.callId ||
            (!display && !item.invocation) || item.invocation !== event.invocation ||
            (event.kind === "tool_ended" && (item.kind !== event.kind || (display
              ? item.result !== null || event.resultRef !== null
              : !item.result || !item.result.id || !item.result.digest || !item.result.rev ||
                item.result.space !== scope.path.space || !same(item.result, event.resultRef ?? null))))) {
          reason = "unknown";
          break;
        }
        const key = JSON.stringify([row.agent?.id, row.parent?.run, row.parent?.agent, row.parent?.call, item.callId]);
        // A resumed local tool may repeat its start or settle directly.
        // Match the first event to the exact outstanding stint either way.
        const resumed = carried.delete(key) && display && open.get(key) === null;
        if (item.kind === "tool_started" ? open.has(key) && !resumed : open.get(key) !== item.invocation) {
          reason = "unknown";
          break;
        }
        if (item.kind === "tool_started") open.set(key, item.invocation);
        else if (item.kind === "tool_ended") open.delete(key);
      }
      if ((event.kind === "approval_answered" || event.kind === "approval_asked") && event.question) {
        const prior = work.asks.find(a => a.question === event.question);
        if (prior ? prior.agent !== row.agent?.id || prior.callId !== event.callId || prior.tool !== event.tool ||
            prior.lane !== event.lane || prior.answer !== null : event.kind === "approval_answered") {
          reason = "unknown";
          break;
        }
      }
      work = advanceWork(work, row);
    }
  }
  if (work.ended && open.size) reason ??= "unknown";
  if (inherited) for (const [key, invocation] of open) inherited.set(key, invocation);
  let next: string | undefined;
  const prefix = { work, open: [...open], carried: [...carried], linked, asOf: page.asOf, high: page.high, pins: ancestors };
  if (!reason && page.more && page.next && work.seq === page.through && !work.ended && work.seq < page.high) {
    next = seal(turns, query, saved?.single ? { ...prefix, after: work.seq } : { ...prefix, after, cursor: page.next }, scan);
  } else if (!page.gaps.length && !work.ended && work.seq < page.high &&
      (predecessor || reason === "indexing" || reason === "unavailable" || reason === "overloaded")) {
    const advanced = work.seq > (saved?.work.seq ?? 0) || (room.fragment?.text.length ?? 0) > (saved?.fragment?.text.length ?? 0);
    if (advanced || predecessor || !saved?.single || reason === "unavailable")
      next = seal(turns, query, { ...prefix, after: work.seq, predecessor, fragment: room.fragment, single: !!predecessor || !!room.fragment || reason === "overloaded" || reason === "indexing" }, scan);
  }
  if (page.more || work.seq !== page.high || (page.through !== null && page.through !== work.seq)) reason ??= "indexing";
  if (!earlier && !work.ended && !consistent(head)) reason ??= "unknown";
  if (!earlier && work.ended && consistent(head)) reason ??= "stale";
  if (earlier && local && !reason && !work.ended) {
    const verified: Fold["pins"] = [[run, page.asOf, page.high], ...ancestors];
    pins.push(...verified);
    retain(completed, turns, cache, { work, open: [...open], pins: verified }, scan);
  }
  const active = !earlier && !reason && !work.ended && head.view.run === run && consistent(head);
  const asks = work.asks.map(ask => ({ ...ask, approval:
    active && ask.answer === null && ask.question && turns.talks.waiting(scope, ask, bytes) ? ask.question : null }));
  return { ...work, ended: work.ended || (terminalKnown && reason === "unavailable"), asks, generation, next, asOf: page.asOf, now: Date.now(), high: page.high, gaps: page.gaps,
    ...(reason ? { unavailable: true as const, reason } : {}) };
}
