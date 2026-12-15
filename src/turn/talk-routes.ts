// The Assistant page's routes (DESIGN-agents item 3, "Routes (RPE)"): his threads of a chat or of no chat, a page at a time; a new
// thread with its first message; a thread with a page of its entries (his messages, the agent's answers with their thinking, each
// tool call with its arguments, its answer and the changes it made); a message to a thread, taken at once while the agent works on;
// its Stop and its Close; and the Undo of a change a tool of the thread made. A thread is its user's alone: one of another's is not
// there. The work is RPH's (`harness.talk`, `harness.talks`); what RPE keeps of it is `talk.ts`'s.

import type { RunScope, TalkEntry, TalkView } from "rp-harness/contract";
import { type Exactly, type Holds, type Infer, type Mutually, route, RouteError, shape } from "../app";
import { agentRef } from "../app/live";
import { isRecord } from "../shared/json";
import { advanceWork, emptyWork } from "../shared/talk-work";
import type { Turns } from "./lane";
import { undoAnswer, undoReply } from "./review";
import { changeDescriptions } from "../play/gm-read";
import { talkShown, type DisplayedCall } from "./talk";

const T = shape.text();
const N = shape.number();
const opt = shape.optional;
const nullable = shape.nullable;

const talkShape = shape.named(
  "TalkShown",
  "One of his Assistant's threads: its id, the chat it is of (null: of no chat), the agent it talks with, when it opened and was last at work, whether it is closed (a message opens it again), the run going on in it now (null while it is idle; the page follows it on the live socket), and the first line of its first message.",
  shape.object({ id: T, chat: nullable(T), agent: T, opened: N, last: N, state: shape.oneOf("open", "closed"), run: nullable(T), first: T }),
);

const wordedShape = shape.named(
  "TalkChangeWords",
  "One change a tool call made, as its Undo names it: its id, its kind (the store's op), its own words as GM → Edits words it (null where no line words it: a change of no chat, or of a kind no line tells), and the changes of this call that one Undo takes with it (the edit or the unit it was made in), itself first.",
  shape.object({ change: N, op: T, words: nullable(T), with: shape.list(N), unitSize: opt(N) }),
);

const entryShape = shape.named(
  "TalkEntryShown",
  "One entry of a thread, oldest first: his message (`steer` or `followUp` where it joined the agent's work; `unanswered` where no run took it, stopped before its run took it or with the run failed or cut off first, so the thread's next run takes it first; `tooLarge` where its size exceeded the window's remaining room), the agent's answer with its thinking (`error` where it failed or was stopped), or one of its tool calls with its arguments, its answer (empty while it runs), `error` where it failed, the ids of the store's changes it made, which Undo takes, those of them taken back already (an Undo of it, or of another change of the edit or the unit it was made in, which goes with it), and each in its own words.",
  shape.union(
    shape.object({ kind: shape.literal("user"), id: T, at: N, text: T, steer: opt(shape.literal(true)), followUp: opt(shape.literal(true)), unanswered: opt(shape.literal(true)), tooLarge: opt(shape.object({ size: N, room: N })) }),
    shape.object({ kind: shape.literal("agent"), id: T, at: N, agent: agentRef, text: T, thinking: opt(T), error: opt(shape.literal(true)) }),
    shape.object({ kind: shape.literal("tool"), id: T, at: N, agent: agentRef, call: T, tool: T, arguments: shape.json(), answer: T, error: opt(shape.literal(true)), changes: shape.list(N), undone: shape.list(N), worded: shape.list(wordedShape), changeState: opt(shape.oneOf("uncertain", "malformed", "oversize", "pending")), changeNext: opt(N) }),
  ),
);
type UserTalkEntryMirrored = Holds<Mutually<Extract<Infer<typeof entryShape>, { kind: "user" }>, Extract<TalkEntry, { kind: "user" }>>>;
type AgentTalkEntryMirrored = Holds<Mutually<Extract<Infer<typeof entryShape>, { kind: "agent" }>, Extract<TalkEntry, { kind: "agent" }>>>;

const talkReply = shape.named("TalkReply", "A thread as it stands.", shape.object({ talk: talkShape }));
const talkRead = shape.named("TalkRead", "A thread and a page of its entries, oldest first, ending before the entry `before` asked for; `before`, where the page before this one ends, while earlier entries are left.", shape.object({ talk: talkShape, entries: shape.list(entryShape), before: nullable(T) }));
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
  shape.object({ run: nullable(T), seq: N, now: opt(N, "Server time in milliseconds when read, for elapsed waits."), ended: shape.yesNo(), unavailable: opt(shape.literal(true)), agents: shape.list(workAgent), asks: shape.list(workAsk) }),
);
const opening = shape.named("TalkOpen", "A new thread: the chat it is of (null: of no chat) and his first message.", shape.object({ chat: nullable(T), message: shape.text({ blank: false }) }));
const message = shape.named("TalkMessage", "A message to a thread.", shape.object({ message: shape.text({ blank: false }) }));
const stopped = shape.named("TalkStopped", "Whether a run of the thread was going on (or one a restart cut off had not been followed by another) and was stopped, and the thread as it stands.", shape.object({ stopped: shape.yesNo(), talk: talkShape }));

/** .21's serialized receipt is a hint only. It cannot grant access to a change.
 * Read a bounded tail and verify the id against the stored origin in changePage. */
function displayed(entry: Extract<TalkEntry, { kind: "tool" }>, unique: boolean, room: { bytes: number }): DisplayedCall | undefined {
  const args = entry.arguments;
  const tool = entry.tool === "tool_use" && isRecord(args) && typeof args.name === "string" ? args.name : entry.tool;
  if (entry.id.length + entry.call.length + tool.length > room.bytes) return;
  room.bytes -= Buffer.byteLength(entry.id) + Buffer.byteLength(entry.call) + Buffer.byteLength(tool);
  if (room.bytes < 0) return;
  let tail = entry.answer.slice(Math.max(0, entry.answer.length - room.bytes));
  if (Buffer.byteLength(tail) > room.bytes) {
    // A UTF-16 code unit accounts for at most three UTF-8 bytes.
    tail = entry.answer.slice(entry.answer.length - Math.floor(room.bytes / 3));
    room.bytes = 0;
  } else room.bytes -= Buffer.byteLength(tail);
  const start = tail.lastIndexOf('{"receipt":');
  let anchor: number | undefined;
  if (start >= 0) {
    try {
      const parsed: unknown = JSON.parse(tail.slice(start));
      if (isRecord(parsed) && isRecord(parsed.receipt) && Array.isArray(parsed.receipt.changes) && Number.isSafeInteger(parsed.receipt.changes[0])) anchor = parsed.receipt.changes[0];
    } catch { /* A partial or non-receipt answer is not a link. */ }
  }
  return { id: entry.id, call: entry.call, tool, anchor, unique };
}

export function talkRoutes(turns: Turns) {
  /** RPH's talks; refused where the harness has none. */
  const api = () => {
    const talks = turns.harness.talks;
    if (talks === undefined || turns.harness.talk === undefined) throw new RouteError(503, "This RPE's harness keeps no threads: the Assistant needs RPH's build 3.");
    return talks;
  };
  /** The user's thread of that id and its view; another's, or one never opened, is not there. */
  const thread = async (user: string, id: string): Promise<{ scope: RunScope; view: TalkView }> => {
    const scope = turns.talks.scopeOf(user, id);
    const view = scope === null ? undefined : await api().get(scope);
    if (scope === null || view === undefined) throw new RouteError(404, `There is no thread ${id} of yours.`);
    return { scope, view };
  };

  return [
    route({
      method: "GET",
      path: "/api/v1/talks",
      access: "page",
      group: "talks",
      does: "His Assistant's threads of one chat, or of no chat, the newest opened first, a page at a time: each with its agent, when it opened and was last at work, whether it is closed, its first line, and the run going on in it now.",
      query: { chat: shape.field(T, "A chat's id, or `none` for the threads of no chat.") },
      reply: shape.page(talkShape),
      paged: {},
      handle: async ({ user, query }) => {
        const page = await api().list(user, { chat: query.chat === "none" ? null : query.chat }, { ...(query.after !== undefined ? { after: query.after } : {}), ...(query.limit !== undefined ? { limit: query.limit } : {}) });
        return { items: page.talks.map(talkShown), next: page.next ?? null };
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
      handle: async ({ user, body }) => ({ talk: await turns.talks.open(user, body.chat, body.message) }),
    }),
    route({
      method: "GET",
      path: "/api/v1/talks/:talk",
      access: "page",
      group: "talks",
      does: "One of his threads and a page of its entries, oldest first: the newest `talk.entriesPage` of them, or `limit`, ending before the entry `before` names. Each tool call comes with the ids of the store's changes it made.",
      query: {
        changeEntry: opt(T),
        changeAfter: opt(shape.whole({ least: 1 })),
        before: opt(T, "An entry's id: the page ends before it; the newest entries when left out."),
        limit: opt(shape.whole({ least: 1 }), "How many entries; `talk.entriesPage` when left out."),
      },
      reply: talkRead,
      handle: async ({ user, params, query, signal }) => {
        signal.throwIfAborted();
        const { scope, view } = await thread(user, params.talk);
        signal.throwIfAborted();
        const limits = await turns.talks.limits(scope);
        signal.throwIfAborted();
        const limit = Math.min(query.limit ?? limits.entries, limits.entries);
        const page = await api().read(scope, { ...(query.before !== undefined ? { before: query.before } : {}), limit });
        signal.throwIfAborted();
        const counts = new Map<string, number>();
        let complete = !query.before && !page.before;
        let keys = limits.bytes;
        for (const e of page.entries) if (complete && e.kind === "tool") {
          if (e.call.length > keys || (keys -= Buffer.byteLength(e.call)) < 0) complete = false;
          else counts.set(e.call, (counts.get(e.call) ?? 0) + 1);
        }
        const calls: DisplayedCall[] = [];
        const room = { bytes: limits.bytes };
        const oversized = new Set<TalkEntry>();
        let attempts = 0;
        for (const e of page.entries) {
          if (e.kind !== "tool" || (query.changeEntry !== undefined && e.id !== query.changeEntry)) continue;
          if (attempts >= limits.page || room.bytes <= 0) break;
          attempts++;
          const fresh = room.bytes === limits.bytes;
          const call = displayed(e, complete && counts.get(e.call) === 1, room);
          if (!call && fresh) oversized.add(e);
          if (call) calls.push(call);
        }
        if (query.changeAfter !== undefined && (query.changeEntry === undefined || (calls.length !== 1 && !oversized.size))) throw new RouteError(400, "changeEntry");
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
        const entries = page.entries.map((e): Infer<typeof entryShape> => {
          if (e.kind !== "tool") return e;
          const part = oversized.has(e) ? undefined : pages.get(e.id);
          const changed = part?.ids.some((id) => stale.has(targets.get(id) ?? ""));
          const made: number[] = [];
          const worded: Infer<typeof wordedShape>[] = [];
          const visible = new Map<readonly number[], { ids: number[]; bytes: number }>();
          let changeState = part?.changeState;
          let changeNext = part?.changeNext;
          if (!part || changed || (!descriptions && part.ids.length)) {
            changeState = oversized.has(e) ? "oversize" : "pending";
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
          return { ...e, changes: made, undone: made.filter((id) => units.get(id)!.undone), worded,
            ...(changeState ? { changeState } : {}), ...(changeNext ? { changeNext } : {}) };
        });
        return { talk: talkShown(view), entries, before: page.before ?? null };
      },
    }),
    route({
      method: "GET",
      path: "/api/v1/talks/:talk/work",
      access: "page",
      group: "talks",
      does: "The work of his Assistant and its helpers in this thread's current or latest recorded run, with the questions they asked.",
      reply: workShape,
      handle: async ({ user, params, signal }) => {
        signal.throwIfAborted();
        const { scope, view } = await thread(user, params.talk);
        signal.throwIfAborted();
        const run = view.run ?? turns.talks.lastRun(scope);
        if (!run) return { ...emptyWork(null), unavailable: true as const, now: Date.now() };
        const limits = await turns.talks.limits(scope);
        signal.throwIfAborted();
        const records = await turns.trace.records(scope, run);
        signal.throwIfAborted();
        const belongs = (r: (typeof records)[number]) => r.scope.user === user && r.scope.chat === scope.chat && r.scope.session === scope.session && r.scope.turn === undefined;
        // Only a claim of parked work joins runs. A new message in the same session can reuse every agent and call id.
        const chain = new Map<string, typeof records>();
        let source = records;
        let id: string | undefined = run;
        while (id !== undefined && !chain.has(id)) {
          const part = source.filter((r) => r.run === id && belongs(r)).sort((a, b) => a.seq - b.seq);
          if (!part.some((r) => r.event.kind === "run_started" && r.event.run === "talk")) break;
          chain.set(id, part);
          const link = part.find((r) => r.event.kind === "resumed" && "run" in r.event && r.event.run === "talk" && r.event.after === "restart" && r.event.previousRun !== undefined);
          id = link?.event.kind === "resumed" && "run" in link.event ? link.event.previousRun : undefined;
          if (id !== undefined && (!id || chain.has(id) || chain.size >= limits.entries)) {
            return { ...emptyWork(run), unavailable: true as const, now: Date.now() };
          }
          if (id) source = await turns.trace.records(scope, id);
          signal.throwIfAborted();
        }
        if (!chain.size || id !== undefined) return { ...emptyWork(run), unavailable: true as const, now: Date.now() };
        let work = emptyWork(run);
        for (const [part, rows] of [...chain].reverse()) {
          work = { ...work, run: part, seq: 0, ended: false };
          for (const record of rows) work = advanceWork(work, record);
        }
        // Ordinary talks close through the reply sink, not run_ended. Idle ends waits, not individual helper outcomes.
        if (view.run === undefined) work.ended = true;
        if (scope.chat !== undefined && !work.ended && work.asks.some((a) => a.answer === null && a.question !== null)) {
          const rows = turns.approvals.waitingIn(user, scope.chat);
          for (const ask of work.asks) {
            if (ask.answer !== null || ask.question === null) continue;
            const row = rows.find((r) => r.id === ask.question);
            if (row && row.turn === null && row.job === null && row.call === ask.callId && row.tool === ask.tool && row.lane === ask.lane && isRecord(row.agent) && row.agent.id === ask.agent) ask.approval = row.id;
          }
        }
        work.now = Date.now();
        return work;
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
      handle: async ({ user, params, body }) => {
        const { scope } = await thread(user, params.talk);
        return { talk: await turns.talks.send(scope, body.message) };
      },
    }),
    route({
      method: "POST",
      path: "/api/v1/talks/:talk/stop",
      access: "page",
      group: "talks",
      does: "Stops the run going on in one of his threads and waits for it to end; after a restart, the run the restart cut off.",
      reply: stopped,
      handle: async ({ user, params }) => {
        const { scope } = await thread(user, params.talk);
        const done = await api().stop(scope);
        const now = await api().get(scope);
        if (now === undefined) throw new RouteError(404, `There is no thread ${params.talk} of yours.`);
        return { stopped: done, talk: talkShown(now) };
      },
    }),
    route({
      method: "POST",
      path: "/api/v1/talks/:talk/close",
      access: "page",
      group: "talks",
      does: "Closes one of his threads and its session, as his own close: it stays listed, and his next message to it opens it again. A run going on in it goes on.",
      reply: talkReply,
      handle: async ({ user, params }) => {
        const { scope } = await thread(user, params.talk);
        return { talk: talkShown(await api().close(scope)) };
      },
    }),
    route({
      method: "POST",
      path: "/api/v1/talks/:talk/changes/:change/undo",
      access: "page",
      group: "talks",
      does: "Undoes one change a tool call of his thread made, as his own: the changes reversing it are recorded at the chat's head, citing it. Says what was recorded and what is left, as report codes and in the play answers' words.",
      reply: undoReply,
      handle: async ({ user, params, signal }) => {
        signal.throwIfAborted();
        const { scope } = await thread(user, params.talk);
        signal.throwIfAborted();
        const id = Number(params.change);
        if (!Number.isSafeInteger(id) || !turns.talks.madeIn(user, params.talk, id)) throw new RouteError(404, `No tool call of thread ${params.talk} made change ${params.change}.`);
        return await undoAnswer(await turns.talks.undoThread(scope, id, signal));
      },
    }),
  ] as const;
}
