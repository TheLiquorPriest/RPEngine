// The Assistant page's routes (DESIGN-agents item 3, "Routes (RPE)"): his threads of a chat or of no chat, a page at a time; a new
// thread with its first message; a thread with a page of its entries (his messages, the agent's answers with their thinking, each
// tool call with its arguments, its answer and the changes it made); a message to a thread, taken at once while the agent works on;
// its Stop and its Close; and the Undo of a change a tool of the thread made. A thread is its user's alone: one of another's is not
// there. The work is RPH's (`harness.talk`, `harness.talks`); what RPE keeps of it is `talk.ts`'s.

import type { CallAuth } from "../app";
import { type Infer, route, RouteError, shape } from "../app";
import { openingThread } from "../app/presses";
import { agentRef } from "../app/live";
import { isRecord } from "../shared/json";
import type { Turns } from "./lane";
import { previewReader } from "./authority/enrollment";
import { serviceLimits } from "./authority/service";
import { ownerPage } from "./authority/owner";
import { ownerThreadView, shown, talkReader } from "./talk-reads";
import { undoAnswer, undoReply } from "./review";
import { changeDescriptions } from "../play/gm-read";
import type { DisplayedCall } from "./talk";
import { steerOps } from "./steer";
import { receiptShape } from "./steer-routes";
import { NO_SESSION } from "./turns";

const T = shape.text();
const N = shape.number();
const opt = shape.optional;
const nullable = shape.nullable;

const talkShape = shape.named(
  "TalkShown",
  "One of his Assistant's threads: its id, the chat it is of (null: of no chat), the agent it talks with, when it opened and was last at work, whether it is closed (a message opens it again), the run going on in it now (null while it is idle; the page follows it on the live socket), and the first line of its first message.",
  shape.object({ id: T, chat: nullable(T), agent: T, opened: N, last: N, state: shape.oneOf("open", "closed"), run: nullable(T), first: T,
    generation: opt(T), epoch: opt(T), rev: opt(T), firstSize: opt(N), firstRevision: opt(T), indexState: opt(T), restartFailures: opt(N),
    stoppable: opt(shape.object({ run: T, generation: T, rev: T, epoch: T })) }),
);

const wordedShape = shape.named(
  "TalkChangeWords",
  "One change a tool call made, as its Undo names it: its id, its kind (the store's op), its own words as GM → Edits words it (null where no line words it: a change of no chat, or of a kind no line tells), and the changes of this call that one Undo takes with it (the edit or the unit it was made in), itself first.",
  shape.object({ change: N, op: T, words: nullable(T), with: shape.list(N), unitSize: opt(N) }),
);

const detail = {
  revision: opt(T), state: opt(T), placement: opt(T), partial: opt(shape.yesNo()),
  sizes: opt(shape.object({ text: opt(N), thinking: opt(N), arguments: opt(N), answer: opt(N) })),
};
const entryShape = shape.named(
  "TalkEntryShown",
  "One entry of a thread, oldest first: his message (`steer` or `followUp` where it joined the agent's work; `unanswered` where no run took it, stopped before its run took it or with the run failed or cut off first, so the thread's next run takes it first; `tooLarge` where its size exceeded the window's remaining room), the agent's answer with its thinking (`error` where it failed or was stopped), or one of its tool calls with its arguments, its answer (empty while it runs), `error` where it failed, the ids of the store's changes it made, which Undo takes, those of them taken back already (an Undo of it, or of another change of the edit or the unit it was made in, which goes with it), and each in its own words.",
  shape.union(
    shape.object({ ...detail, kind: shape.literal("user"), id: T, at: N, text: T, steer: opt(shape.literal(true)), followUp: opt(shape.literal(true)), unanswered: opt(shape.literal(true)), tooLarge: opt(shape.object({ size: N, room: N })) }),
    shape.object({ ...detail, kind: shape.literal("agent"), id: T, at: N, agent: agentRef, text: T, thinking: opt(T), error: opt(shape.literal(true)) }),
    shape.object({ ...detail, kind: shape.literal("tool"), id: T, at: N, agent: agentRef, call: T, tool: T, arguments: shape.json(), answer: T, error: opt(shape.literal(true)), changes: shape.list(N), undone: shape.list(N), worded: shape.list(wordedShape), changeState: opt(shape.oneOf("uncertain", "malformed", "oversize", "pending")), changeNext: opt(N) }),
  ),
);
const talkReply = shape.named("TalkReply", "A thread as it stands.", shape.object({ talk: talkShape }));
const talkRead = shape.named("TalkRead", "A thread and a page of its entries, oldest first. A recent page shows only words delivered during this service run. It cannot establish complete history or permission to act.", shape.object({ talk: talkShape, entries: shape.list(entryShape), before: nullable(T),
  source: opt(shape.literal("recent")),
  pageGeneration: opt(T), next: opt(T), asOf: opt(T), unavailable: opt(T), gaps: opt(shape.list(shape.object({ from: T, to: T, reason: T }))) }));
const workAgent = shape.named(
  "TalkWorker",
  "One stint of an agent in the thread's latest work. A kept helper may be called again. Its own outcome, partial words, result and provider summary are independent of the parent reply. An absent outcome is not success.",
  shape.object({
    id: T, stint: T, name: T, parent: nullable(shape.object({ run: T, agent: T, call: T })),
    status: nullable(shape.oneOf("done", "asked", "limit", "stopped", "failed")),
    model: nullable(shape.object({ name: T, since: N })),
    tools: shape.list(shape.object({ run: T, call: T, name: T, since: N })),
    summary: nullable(T), partial: nullable(T), result: nullable(T), failure: nullable(T),
  }),
);
const workAsk = shape.named(
  "TalkAsk",
  "A question from an agent, timed from its first presentation. Only an exact question in the current work and still waiting in storage has an actionable approval.",
  shape.object({ question: nullable(T), agent: T, callId: T, tool: T, lane: T, since: N, approval: nullable(T), answer: nullable(shape.object({ go: shape.yesNo() })) }),
);
const workShape = shape.named(
  "TalkWork",
  "The current or latest recorded Assistant run, through seq inclusive. Null run means no record was found. Read again on reconnect.",
  shape.object({ run: nullable(T), seq: N, now: opt(N, "Server time in milliseconds when read, for elapsed waits."), ended: shape.yesNo(), unavailable: opt(shape.literal(true)), reason: opt(T), generation: opt(T), high: opt(N), next: opt(T), asOf: opt(T),
    gaps: opt(shape.list(shape.object({ from: N, to: N, reason: T }))), agents: shape.list(workAgent), asks: shape.list(workAsk) }),
);
const opening = shape.named("TalkOpen", "A new thread: the chat it is of (null: of no chat) and his first message.", shape.object({ chat: nullable(T), message: shape.text({ blank: false }) }));
const locator = shape.text({ blank: false });
const correction = shape.object({ id: locator, rev: locator, continuation: opt(shape.object({ run: locator, cursor: locator })) });
const message = shape.named("TalkMessage", "A message to a thread.", shape.object({
  message: shape.text({ blank: false }), correction: opt(correction),
}));
const stopped = shape.named("TalkStopped", "Whether a run of the thread was going on (or one a restart cut off had not been followed by another) and was stopped, and the thread as it stands.", shape.object({ stopped: shape.yesNo(), talk: talkShape, op: T, state: T, receipt: receiptShape }));

export function talkRoutes(turns: Turns) {
  const thread = (user: string, id: string) => {
    const scope = turns.talks.scopeOf(user, id);
    if (!scope) throw new RouteError(404, `There is no thread ${id} of yours.`);
    return scope;
  };
  const send = async (call: { user: string; auth: CallAuth; signal: AbortSignal }, message: string,
    target: { chat: string | null } | { id: string; correction?: Infer<typeof correction> }) => {
    const auth = structuredClone(call.auth);
    if (!turns.authority) ownerPage(turns.app, auth, call.user, call.signal);
    const local = "id" in target && turns.harness.talks?.head && turns.harness.talks.backfill;
    const reader = turns.authority || local ? talkReader(turns, { user: call.user, auth, signal: call.signal }) : undefined;
    const page = { auth, signal: call.signal, view: reader?.view, async checkSelection() {
      if (turns.authority || !("id" in target) || !target.correction) return false;
      const { user } = call;
      const { chat, session } = thread(user, target.id);
      if (!chat) return false;
      const { id, rev } = target.correction;
      const current = await previewReader(turns, { user, chat, session }, serviceLimits(turns.app));
      const choices = turns.app.hooks.assistant.correctionPreview?.()?.choices?.(auth, chat, call.signal);
      return !!current && !!choices?.items.some(item => item.id === id && item.rev === rev);
    } };
    const posted = "id" in target ? turns.talks.send(thread(call.user, target.id), message,
      { ...page, correction: structuredClone(target.correction) })
      : openingThread(call, () => turns.talks.open(call.user, target.chat, message, page));
    return { talk: await (turns.authority && reader ? reader.authorized(posted) : posted) };
  };

  return [
    route({
      method: "GET",
      path: "/api/v1/talks",
      access: "page",
      group: "talks",
      does: "Lists Assistant threads for this chat or for no chat, newest opening first. Stored conversations are indexed on demand. If only an opening is available, its owner can select it separately to inspect unverified local history.",
      query: { chat: shape.field(T, "A chat's id, or `none` for the threads of no chat.") },
      reply: shape.page(shape.union(talkShape, shape.object({
        kind: shape.literal("earlier"), id: T, chat: nullable(T), opened: N, selection: nullable(T),
      }))),
      paged: { filtered: true },
      handle: async call => {
        const chat = call.query.chat === "none" ? null : call.query.chat;
        if (!turns.authority && !turns.harness.talks?.heads && turns.talks.recent) {
          turns.talks.recent.check(call, chat);
          const limit = await turns.talks.threadLimit({ user: call.user, chat: chat ?? undefined, session: NO_SESSION });
          const recent = turns.talks.recent;
          const page = recent.list(call, chat, Math.min(limit, call.query.limit ?? limit), call.query.after);
          const items = [];
          let bytes = Buffer.byteLength(JSON.stringify(page));
          for (const item of page.items) {
            const scope = turns.talks.scopeOf(call.user, item.id);
            const current = scope && (scope.chat ?? null) === chat && await turns.harness.talks?.get(scope);
            recent.check(call, chat);
            if (current && current.session === item.id && (current.chat ?? null) === chat
              && turns.talks.scopeOf(call.user, item.id)?.session === item.id) {
              const value = ownerThreadView(call.user, current);
              bytes += Buffer.byteLength(JSON.stringify(value)) - Buffer.byteLength(JSON.stringify(item));
              if (bytes > turns.app.config.live.boardReadBytes) throw new RouteError(503, "overloaded");
              items.push(value);
            } else items.push(item);
          }
          return { ...page, items };
        }
        return talkReader(turns, call).list(chat, call.query.after, call.query.limit);
      },
    }),
    route({
      method: "POST",
      path: "/api/v1/talks",
      access: "page",
      group: "talks",
      does: "Opens a new thread with his Assistant (the agent `assistant.agent` names), of a chat or of no chat, and sends it his first message. Answers the thread at once; the agent's answer comes on the live socket as it is written.",
      body: opening,
      reply: talkReply,
      handle: call => send(call, call.body.message, { chat: call.body.chat }),
    }),
    route({
      method: "POST",
      path: "/api/v1/talks/:talk/earlier",
      access: "page",
      group: "talks",
      does: "Shows completed plain-text exchanges from an earlier local thread to its owner. The wording and completeness are unverified. Opening this view leaves the thread closed.",
      body: shape.object({ chat: nullable(T), selection: locator, custody: shape.literal(true) }),
      reply: shape.union(shape.object({ kind: shape.literal("unavailable") }), shape.object({
        kind: shape.literal("unverified"), exchanges: shape.list(shape.object({ question: T, answer: T })),
      })),
      handle: async call => {
        if (turns.authority || !turns.talks.recent || call.body.custody !== true) return { kind: "unavailable" as const };
        return turns.talks.recent.inspect(call, call.params.talk, call.body.chat, call.body.selection);
      },
    }),
    route({
      method: "GET",
      path: "/api/v1/talks/:talk",
      access: "page",
      group: "talks",
      does: "A thread and a page of its entries, oldest first.",
      query: {
        changeEntry: opt(T),
        changeAfter: opt(shape.whole({ least: 1 })),
        before: opt(T),
        after: opt(T),
        limit: opt(shape.whole({ least: 1 })),
      },
      reply: talkRead,
      handle: async call => {
        const { user, params, query, signal } = call;
        if (query.before !== undefined && query.after !== undefined) throw new RouteError(409, "stale");
        if (!turns.authority && !turns.harness.talks?.page && turns.talks.recent) {
          signal.throwIfAborted();
          const scope = thread(user, params.talk);
          turns.talks.recent.check(call, scope.chat ?? null);
          if (query.changeEntry !== undefined || query.changeAfter !== undefined) throw new RouteError(503, "unavailable");
          const { entries } = await turns.talks.limits(scope);
          const limit = Math.min(entries, query.limit ?? entries, turns.app.config.live.boardReadRows);
          const before = query.before ?? query.after;
          const api = turns.harness.talks;
          const current = turns.talks.recent;
          const view = await api?.get(scope);
          if (!api || !view) return current.detail(call, scope, limit, before);
          const batch = await api.read(scope, { before, limit }).catch(() => undefined);
          current.check(call, scope.chat ?? null);
          if (thread(user, params.talk).chat !== scope.chat || view.session !== scope.session || view.chat !== scope.chat)
            throw new RouteError(404, "removed");
          if (!batch) return current.detail(call, scope, limit, before);
          const answer = { talk: ownerThreadView(user, view), before: batch.before ?? null,
            entries: batch.entries.map((entry): Infer<typeof entryShape> => entry.kind !== "tool" ? entry : {
              ...entry, changes: [], undone: [], worded: [], changeState: "uncertain",
            }) };
          if (answer.entries.length > limit || Buffer.byteLength(JSON.stringify(answer)) > turns.app.config.live.boardReadBytes)
            throw new RouteError(503, "overloaded");
          return answer;
        }
        const reader = talkReader(turns, call);
        return reader.read({ ...reader.destination(params.talk), operation: "talk-head", depth: "summary" }, async scope => {
          const head = await reader.head(scope);
          if ("unavailable" in head) throw new RouteError(head.unavailable === "forbidden" || head.unavailable === "absent" ? 404 : 503, head.unavailable);
          const talk = shown(head, scope.path.epoch);
          const limits = await turns.talks.limits(scope);
          signal.throwIfAborted();
          const limit = Math.min(query.limit ?? limits.entries, limits.entries);
          const page = await reader.entries(scope, limit, query.after ?? query.before, query.changeEntry);
          if (page.unavailable === "stale" || page.unavailable === "expired") throw new RouteError(409, page.unavailable);
          const calls: DisplayedCall[] = [];
          const uncertain = new Set<string>();
          for (const e of page.items) {
            if (e.kind !== "tool" || (query.changeEntry !== undefined && e.id !== query.changeEntry)) continue;
            const tool = e.tool === "tool_use" ? (isRecord(e.arguments) && typeof e.arguments.name === "string" ? e.arguments.name : undefined) : e.tool;
            if (!e.invocation || !tool) uncertain.add(e.id);
            else if (calls.length < limits.page) calls.push({ id: e.id, call: e.call, invocation: e.invocation, tool });
          }
          if (query.changeAfter !== undefined && (!query.changeEntry || calls.length !== 1)) throw new RouteError(400, "changeEntry");
          const { pages, rows, units, targets } = turns.talks.changePage(scope, calls, limits.page, query.changeAfter, limits);
          const ids = [...pages.values()].flatMap((p) => p.ids);
          const stamps = new Map<string, string>();
          const current = turns.store.user(user);
          for (const id of ids) {
            const chat = targets.get(id);
            if (chat && !stamps.has(chat)) stamps.set(chat, current.undoStamp(chat));
          }
          signal.throwIfAborted();
          const descriptions = await changeDescriptions(turns.store, user, ids, limits.bytes).catch(() => null);
          signal.throwIfAborted();
          const stale = new Set([...stamps].filter(([chat, stamp]) => !stamp || current.undoStamp(chat) !== stamp).map(([chat]) => chat));
          let displayRoom = limits.bytes;
          const entries = page.items.map((e): Infer<typeof entryShape> => {
            if (e.kind !== "tool") return e;
            const { invocation, ...visibleEntry } = e;
            const part = pages.get(e.id);
            const changed = part?.ids.some((id) => stale.has(targets.get(id) ?? ""));
            const made: number[] = [];
            const worded: Infer<typeof wordedShape>[] = [];
            const visible = new Map<readonly number[], { ids: number[]; bytes: number }>();
            let changeState = part?.changeState;
            let changeNext = part?.changeNext;
            if (!part || changed || (!descriptions && part.ids.length)) {
              changeState = uncertain.has(e.id) ? "uncertain" : "pending";
              changeNext = undefined;
            } else for (const id of part.ids) {
              const unit = units.get(id)!;
              const group = visible.get(unit.members) ?? { ids: [], bytes: 0 };
              const item = { change: id, op: rows.get(id)!.op, words: descriptions?.words.get(id) ?? null, with: [id], unitSize: unit.members.length };
              // Each new member also adds an id to all earlier visible siblings.
              // Account for that expansion before constructing the repeated lists.
              const token = String(id).length + 1;
              const size = Buffer.byteLength(JSON.stringify(item)) + 1 + token * (1 + Number(unit.undone) + group.ids.length) + group.bytes;
              if (size > displayRoom || descriptions?.oversized.has(id)) {
                changeNext = made.at(-1);
                if (!changeNext) {
                  if (displayRoom < limits.bytes) changeState = "pending";
                  else {
                    changeState = "oversize";
                    changeNext = id;
                  }
                }
                break;
              }
              displayRoom -= size;
              group.ids.push(id);
              group.bytes += token;
              visible.set(unit.members, group);
              worded.push(item);
              made.push(id);
            }
            for (const item of worded) {
              const group = visible.get(units.get(item.change)!.members)!;
              for (const sibling of group.ids) if (sibling !== item.change) item.with.push(sibling);
            }
            return { ...visibleEntry, changes: made, undone: made.filter((id) => units.get(id)!.undone), worded,
              ...(changeState ? { changeState } : {}), ...(changeNext ? { changeNext } : {}) };
          });
          return { talk, entries, before: page.next ?? null, pageGeneration: scope.generation, next: page.next, asOf: page.asOf, gaps: page.gaps, unavailable: page.unavailable };
        });
      },
    }),
    route({
      method: "GET",
      path: "/api/v1/talks/:talk/work",
      access: "page",
      group: "talks",
      does: "The work of his Assistant and its helpers in this thread's current or latest recorded run, with the questions they asked.",
      query: { after: opt(T), limit: opt(shape.whole({ least: 1 })) },
      reply: workShape,
      handle: async call => talkReader(turns, call).work(call.params.talk, call.query.after, call.query.limit),
    }),
    route({
      method: "GET",
      path: "/api/v1/talks/:talk/entries/:entry/range",
      access: "page",
      group: "talks",
      does: "TalkEntryShown",
      query: {
        field: shape.oneOf("text", "thinking", "arguments", "answer"), revision: T, generation: T, epoch: T,
        from: shape.whole({ least: 0 }), to: shape.whole({ least: 0 }), after: opt(T),
      },
      reply: shape.object({ generation: T, epoch: T, revision: T, field: T, from: N, to: N, total: opt(N),
        text: opt(T), missing: shape.list(shape.object({ from: N, to: N })), unavailable: opt(T), next: opt(N), cursor: opt(T) }),
      handle: async call => {
        const { params, query } = call;
        const reader = talkReader(turns, call);
        const { generation, epoch, field, revision, from, to, total, text, missing, unavailable, next, cursor } =
          await reader.entry(params.talk, params.entry, query);
        return { generation, epoch, field, revision, from, to, total, text, missing, unavailable, next, cursor };
      },
    }),
    route({
      method: "POST",
      path: "/api/v1/talks/:talk/messages",
      access: "page",
      group: "talks",
      does: "Sends a message to one of his threads: a run of its own where the agent is idle (a closed thread opens again), or, where it is at work, a message into that work as `talk.whileBusy` says. Taken at once (202); the answer comes on the live socket.",
      body: message,
      reply: talkReply,
      accepted: true,
      handle: call => send(call, call.body.message, { id: call.params.talk, correction: call.body.correction }),
    }),
    route({
      method: "POST",
      path: "/api/v1/talks/:talk/stop",
      access: "page",
      group: "talks",
      does: "TalkStopped",
      query: { op: opt(T), run: opt(T), generation: opt(T), rev: opt(T), epoch: opt(T) },
      reply: stopped,
      handle: async call => {
        const reader = talkReader(turns, call);
        const { talk: session } = call.params;
        const { run, op, rev, generation, epoch } = call.query;
        const { authority } = turns;
        if (!authority) return reader.ownerThread(session, "stopTalk", Object.keys(call.query).length ? call.query : undefined);
        if (!run || !op || !rev || !generation || !epoch) throw new RouteError(400, "invalid");
        if (authority.openThread && authority.steering) {
          // A lost successful Stop no longer has a stoppable head. Authenticate
          // the immutable selection before looking up that receipt, without
          // issuing another Stop against the replacement run.
          const talk = await reader.view(session);
          if (talk.rev !== rev || talk.stoppable?.run !== run) {
            const saved = await reader.authorized(authority.steering.original(call, op));
            if (saved?.variant.kind !== "stopTalk" || saved.variant.session !== session || saved.variant.run !== run
              || saved.target.chat !== talk.chat || saved.control.epoch !== epoch || saved.control.expectedRev !== rev
              || saved.target.generation !== generation || generation !== talk.generation || epoch !== talk.epoch)
              throw new RouteError(409, "stale");
            const { receipt } = await reader.authorized(steerOps(turns).receipt(call, op));
            return { stopped: receipt.state === "effective", talk, op, state: receipt.state, receipt };
          }
        }
        return reader.stop(session, { run, op, rev, generation, epoch });
      },
    }),
    route({
      method: "POST",
      path: "/api/v1/talks/:talk/close",
      access: "page",
      group: "talks",
      does: "Closes one of his threads and its session, as his own close: it stays listed, and his next message to it opens it again. A run going on in it goes on.",
      query: { op: opt(T), generation: opt(T), rev: opt(T), epoch: opt(T) },
      reply: shape.object({ talk: talkShape, receipt: opt(receiptShape) }),
      handle: async call => {
        call.signal.throwIfAborted();
        const scope = thread(call.user, call.params.talk);
        const { op, generation, rev, epoch } = call.query;
        if (turns.authority) {
          if (!op || !generation || !rev || !epoch) throw new RouteError(400, "invalid");
          return talkReader(turns, call).close(scope.session, op, { generation, rev, epoch });
        }
        const { talk, receipt } = await talkReader(turns, call).ownerThread(scope.session, "closeTalk",
          Object.keys(call.query).length ? call.query : undefined);
        return { talk, receipt };
      },
    }),
    route({
      method: "GET",
      path: "/api/v1/talks/:talk/close/:op",
      access: "page",
      group: "talks",
      does: "Reads one control receipt without sending the command again.",
      reply: shape.object({ receipt: receiptShape }),
      handle: call => talkReader(turns, call).receipt(call.params.talk, call.params.op),
    }),
    route({
      method: "POST",
      path: "/api/v1/talks/:talk/changes/:change/undo",
      access: "page",
      group: "talks",
      does: "Undoes one change a tool call of his thread made, as his own: the changes reversing it are recorded at the chat's head, citing it. Says what was recorded and what is left, as report codes and in the play answers' words.",
      reply: undoReply,
      handle: async call => {
        const { user, params, signal } = call;
        signal.throwIfAborted();
        const scope = thread(user, params.talk);
        if (turns.authority) await talkReader(turns, call).view(scope.session);
        signal.throwIfAborted();
        const id = Number(params.change);
        if (!Number.isSafeInteger(id) || !turns.talks.madeIn(user, params.talk, id)) throw new RouteError(404, `No tool call of thread ${params.talk} made change ${params.change}.`);
        return await undoAnswer(await turns.talks.undoThread(scope, id, signal));
      },
    }),
  ] as const;
}
