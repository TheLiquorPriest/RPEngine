// What the Assistant page does with RPE (DESIGN-agents item 3, "Page Assistant"), apart from how it draws it: the threads of the
// chat that is open and of no chat, read a page at a time; one thread opened with a page of its entries, earlier ones on asking; a
// thread started with its first message, a message to one at work (it joins that work), Stop and Close; Undo of a change one of its
// tool calls made, saying what it undid; and the approval asks of its run answered through the approvals route. It follows the
// live socket of the chat and of no chat (`LIVE_JOBS`): what the agent writes is laid after the entries as it comes (`model.ts`), a
// tool beginning or ending reads the entries again, and a run beginning, ending or picking up after a restart reads the lists again,
// so a thread opened before a restart is shown at work again once its run shows live. Nothing polls.

import { LIVE_JOBS, type LiveEvent, type TalkEntryShown, type TalkShown } from "../../../shared/api";
import { replyOf, type RpeClient, RpeError } from "../../client";
import { errorWords } from "../../words";
import { afterRead, type Ask, applyAsk, applyPiece, atWork, markOf, matchAsks, movesEntries, NO_TAIL, type Tail, talkPiece, talkRecord, turnsRun, withTalk } from "./model";

/** One list of threads: of the chat (`chat`) or of no chat (`none`). */
export type ListName = "chat" | "none";

export interface ListShown {
  items: readonly TalkShown[];
  next: string | null;
  loading: boolean;
  problem: string | null;
}

const NO_LIST: ListShown = { items: [], next: null, loading: true, problem: null };

export interface ThreadShown {
  talk: TalkShown;
  entries: readonly TalkEntryShown[];
  /** Where the earlier entries end, while there are earlier ones. */
  before: string | null;
  loading: boolean;
  problem: string | null;
  tail: Tail;
  asks: readonly Ask[];
  /** What each Undo said, by the change it undid. */
  undone: Readonly<Record<number, string>>;
  /** The change or the ask (its call) a press is waiting on. */
  busy: number | string | null;
  /** What the newest press on the thread said (a message given at work, a stop, a close, a refusal). */
  said: string | null;
}

export interface AssistantShown {
  chat: string | null;
  lists: Readonly<Record<ListName, ListShown>>;
  /** The thread open, by its id; null where none is. */
  open: string | null;
  thread: ThreadShown | null;
  /** RPE's harness keeps no threads (the routes' 503), in RPE's words; null while it does. */
  unavailable: string | null;
  /** A message on its way. */
  sending: boolean;
  /** Why the newest message was not taken. */
  sendProblem: string | null;
}

export type DeskClient = Pick<RpeClient, "call"> & Partial<Pick<RpeClient, "follow">>;

export interface Desk {
  /** Opens a thread by its id (null: none, the lists alone). */
  open(id: string | null): void;
  /** Reads the thread's earlier entries. */
  earlier(): void;
  /** Reads the next page of a list. */
  more(list: ListName): void;
  /** Starts a thread of the chat (`inChat`) or of no chat with its first message; `opened` hears its id. */
  start(message: string, inChat: boolean, gate: boolean, opened: (id: string) => void): void;
  /** Sends a message to the open thread: a run of its own, or, while it works, into that work; `sent` hears that RPE took it. */
  say(message: string, gate: boolean, sent: () => void): void;
  stop(): void;
  close(): void;
  undo(change: number): void;
  /** His word on an ask of the open thread's run, by the call it waits on. */
  answer(callId: string, go: boolean): void;
  /** The live socket's events, as a follow hears them (a test gives them by hand). */
  heard(events: readonly LiveEvent[], missed: boolean): void;
  dispose(): void;
}

function unavailableOf(error: unknown): string | null {
  return error instanceof RpeError && error.status === 503 ? `The Assistant is not available here: ${error.message}` : null;
}

/** Opens the page's work with RPE for `chat` (null: none open), telling `onChange` each time what it shows changed. */
export function openDesk(client: DeskClient, chat: string | null, onChange: (shown: AssistantShown) => void): Desk {
  let alive = true;
  let shown: AssistantShown = { chat, lists: { chat: chat === null ? { ...NO_LIST, loading: false } : NO_LIST, none: NO_LIST }, open: null, thread: null, unavailable: null, sending: false, sendProblem: null };
  const publish = (next: AssistantShown): void => {
    if (!alive) return;
    shown = next;
    onChange(shown);
  };
  const setThread = (id: string, change: (thread: ThreadShown) => ThreadShown): void => {
    if (shown.thread === null || shown.thread.talk.id !== id) return;
    publish({ ...shown, thread: change(shown.thread) });
  };
  const failed = (error: unknown): boolean => {
    const words = unavailableOf(error);
    if (words !== null) publish({ ...shown, unavailable: words });
    return words !== null;
  };
  /** A thread as it now stands, in its list and as the open one. */
  const standing = (talk: TalkShown): void => {
    const list: ListName = talk.chat === null ? "none" : "chat";
    const lists = talk.chat === null || talk.chat === chat ? { ...shown.lists, [list]: { ...shown.lists[list], items: withTalk(shown.lists[list].items, talk) } } : shown.lists;
    publish({ ...shown, lists, thread: shown.thread?.talk.id === talk.id ? { ...shown.thread, talk } : shown.thread });
  };

  // ---- the lists
  const listing: Record<ListName, number> = { chat: 0, none: 0 };
  const readList = (list: ListName, after: string | null): void => {
    const of = list === "chat" ? chat : "none";
    if (of === null) return;
    const mine = ++listing[list];
    publish({ ...shown, lists: { ...shown.lists, [list]: { ...shown.lists[list], loading: true } } });
    client.call("GET /api/v1/talks", {}, { query: { chat: of, ...(after === null ? {} : { cursor: after }) } }).then(
      (page) => {
        if (mine !== listing[list]) return;
        const items = after === null ? page.items : [...shown.lists[list].items, ...page.items.filter((t) => !shown.lists[list].items.some((s) => s.id === t.id))];
        publish({ ...shown, unavailable: null, lists: { ...shown.lists, [list]: { items, next: page.next, loading: false, problem: null } } });
      },
      (error: unknown) => {
        if (mine !== listing[list]) return;
        failed(error);
        publish({ ...shown, lists: { ...shown.lists, [list]: { ...shown.lists[list], loading: false, problem: errorWords(error) } } });
      },
    );
  };
  const readLists = (): void => {
    readList("chat", null);
    readList("none", null);
  };

  // ---- the open thread
  let reading = 0;
  let readingNow = false;
  let readAgain = false;
  const readThread = (): void => {
    const thread = shown.thread;
    if (thread === null) return;
    if (readingNow) {
      readAgain = true;
      return;
    }
    readingNow = true;
    const id = thread.talk.id;
    const mine = ++reading;
    const mark = markOf(thread.tail);
    client.call("GET /api/v1/talks/:talk", { talk: id }).then(
      (read) => {
        readingNow = false;
        if (mine !== reading) return;
        setThread(id, (t) => ({ ...t, talk: read.talk, entries: read.entries, before: read.before, loading: false, problem: null, tail: atWork(read.talk) ? afterRead(t.tail, mark) : { ...NO_TAIL, error: t.tail.error } }));
        standing(read.talk);
        if (readAgain) {
          readAgain = false;
          readThread();
        }
      },
      (error: unknown) => {
        readingNow = false;
        if (mine !== reading) return;
        failed(error);
        setThread(id, (t) => ({ ...t, loading: false, problem: errorWords(error) }));
      },
    );
  };
  /** The chat's waiting questions of work tied to no turn, matched to the open thread's asks. */
  const readAsks = (): void => {
    const thread = shown.thread;
    if (thread === null || thread.talk.chat === null || !thread.asks.some((a) => a.approval === null && a.answer === null)) return;
    const id = thread.talk.id;
    client.call("GET /api/v1/chats/:chat/state", { chat: thread.talk.chat }).then(replyOf).then(
      (state) => {
        const waiting = state.chips.flatMap((c) => (c.id.startsWith("approval:") && (c.turns === undefined || c.turns.length === 0) ? [{ id: c.id.slice("approval:".length), tool: c.label, lane: c.detail ?? "" }] : []));
        setThread(id, (t) => ({ ...t, asks: matchAsks(t.asks, waiting) }));
      },
      (error: unknown) => setThread(id, (t) => ({ ...t, said: `The question it waits on could not be read: ${errorWords(error)}` })),
    );
  };

  // ---- the live socket
  const heard = (events: readonly LiveEvent[], missed: boolean): void => {
    if (missed) {
      readLists();
      readThread();
      return;
    }
    let lists = false;
    let entries = false;
    let asks = false;
    for (const event of events) {
      const open = shown.thread;
      const piece = open === null ? null : talkPiece(event, open.talk.id);
      if (open !== null && piece !== null) {
        setThread(open.talk.id, (t) => ({ ...t, tail: applyPiece(t.tail, piece) }));
        if (piece.say === "finish" || piece.say === "error") entries = true;
        continue;
      }
      const record = talkRecord(event);
      if (record === null) continue;
      if (turnsRun(record)) lists = true;
      if (open !== null && record.scope.session === open.talk.id) {
        if (turnsRun(record) || movesEntries(record)) entries = true;
        const next = applyAsk(open.asks, record);
        if (next !== open.asks) {
          setThread(open.talk.id, (t) => ({ ...t, asks: next }));
          asks = true;
        }
      }
    }
    if (lists) readLists();
    if (entries) readThread();
    if (asks) readAsks();
  };
  const follows = [...new Set([chat, LIVE_JOBS].flatMap((c) => (c === null ? [] : [c])))].map((channel) =>
    client.follow === undefined
      ? () => undefined
      : client.follow(channel, {
          events: (events, missed) => heard(events, missed !== null),
          reset: () => heard([], true),
          refused: () => undefined,
        }),
  );

  readLists();

  return {
    open(id) {
      if (id === shown.open) return;
      reading++;
      readingNow = false;
      readAgain = false;
      if (id === null) {
        publish({ ...shown, open: null, thread: null, sendProblem: null });
        return;
      }
      const known = [...shown.lists.chat.items, ...shown.lists.none.items].find((t) => t.id === id);
      const talk: TalkShown = known ?? { id, chat: null, agent: "", opened: 0, last: 0, state: "open", run: null, first: "" };
      publish({ ...shown, open: id, sendProblem: null, thread: { talk, entries: [], before: null, loading: true, problem: null, tail: NO_TAIL, asks: [], undone: {}, busy: null, said: null } });
      readThread();
    },
    earlier() {
      const thread = shown.thread;
      if (thread === null || thread.before === null) return;
      const id = thread.talk.id;
      const before = thread.before;
      client.call("GET /api/v1/talks/:talk", { talk: id }, { query: { before } }).then(
        (read) => setThread(id, (t) => ({ ...t, entries: [...read.entries, ...t.entries.filter((e) => !read.entries.some((r) => r.id === e.id))], before: read.before })),
        (error: unknown) => setThread(id, (t) => ({ ...t, said: errorWords(error) })),
      );
    },
    more(list) {
      const next = shown.lists[list].next;
      if (next !== null) readList(list, next);
    },
    start(message, inChat, gate, opened) {
      publish({ ...shown, sending: true, sendProblem: null });
      client.call("POST /api/v1/talks", {}, { body: { chat: inChat ? chat : null, message, gate } }).then(
        (reply) => {
          publish({ ...shown, sending: false });
          standing(reply.talk);
          opened(reply.talk.id);
        },
        (error: unknown) => {
          failed(error);
          publish({ ...shown, sending: false, sendProblem: errorWords(error) });
        },
      );
    },
    say(message, gate, sent) {
      const thread = shown.thread;
      if (thread === null) return;
      const id = thread.talk.id;
      const working = atWork(thread.talk);
      publish({ ...shown, sending: true, sendProblem: null });
      client.call("POST /api/v1/talks/:talk/messages", { talk: id }, { body: { message, gate } }).then(
        (reply) => {
          publish({ ...shown, sending: false });
          sent();
          setThread(id, (t) => ({ ...t, said: working ? "Sent while it works: it joins the work going on, as the setting talk.whileBusy says." : null }));
          standing(reply.talk);
          readThread();
        },
        (error: unknown) => {
          failed(error);
          publish({ ...shown, sending: false, sendProblem: errorWords(error) });
        },
      );
    },
    stop() {
      const thread = shown.thread;
      if (thread === null) return;
      const id = thread.talk.id;
      setThread(id, (t) => ({ ...t, busy: "stop", said: null }));
      client.call("POST /api/v1/talks/:talk/stop", { talk: id }).then(
        (reply) => {
          setThread(id, (t) => ({ ...t, busy: null, said: reply.stopped ? "Stopped: what it had done stays, with its Undo." : "Nothing of it was running." }));
          standing(reply.talk);
          readThread();
        },
        (error: unknown) => setThread(id, (t) => ({ ...t, busy: null, said: errorWords(error) })),
      );
    },
    close() {
      const thread = shown.thread;
      if (thread === null) return;
      const id = thread.talk.id;
      setThread(id, (t) => ({ ...t, busy: "close", said: null }));
      client.call("POST /api/v1/talks/:talk/close", { talk: id }).then(
        (reply) => {
          setThread(id, (t) => ({ ...t, busy: null, said: "Closed. It stays listed, and a message opens it again." }));
          standing(reply.talk);
        },
        (error: unknown) => setThread(id, (t) => ({ ...t, busy: null, said: errorWords(error) })),
      );
    },
    undo(change) {
      const thread = shown.thread;
      if (thread === null) return;
      const id = thread.talk.id;
      setThread(id, (t) => ({ ...t, busy: change }));
      client.call("POST /api/v1/talks/:talk/changes/:change/undo", { talk: id, change: String(change) }).then(
        (reply) => {
          const words = `${reply.recorded.length === 0 ? "Nothing was recorded to undo it." : `Undone: ${reply.recorded.length === 1 ? "1 change was" : `${reply.recorded.length} changes were`} recorded to reverse it.`}${reply.leftWords.length === 0 ? "" : ` ${reply.leftWords.join(" ")}`}`;
          setThread(id, (t) => ({ ...t, busy: null, undone: { ...t.undone, [change]: words } }));
          // The rest of its edit went with it: the read says which changes are taken back now.
          readThread();
        },
        (error: unknown) => setThread(id, (t) => ({ ...t, busy: null, undone: { ...t.undone, [change]: `Not undone: ${errorWords(error)}` } })),
      );
    },
    answer(callId, go) {
      const thread = shown.thread;
      const ask = thread?.asks.find((a) => a.callId === callId);
      if (thread === null || thread.talk.chat === null || ask === undefined || ask.approval === null) return;
      const id = thread.talk.id;
      setThread(id, (t) => ({ ...t, busy: callId }));
      client.call("POST /api/v1/chats/:chat/approvals/:approval/answer", { chat: thread.talk.chat, approval: ask.approval }, { body: { go } }).then(
        (reply) =>
          setThread(id, (t) => ({
            ...t,
            busy: null,
            asks: t.asks.map((a) => (a.callId === callId && reply.state === "answered" ? { ...a, answer: { go } } : a)),
            said: reply.state === "answered" ? (go ? "It goes ahead." : "It does not go ahead.") : reply.state === "settled" ? "That question was settled already." : "No question of that id is waiting.",
          })),
        (error: unknown) => setThread(id, (t) => ({ ...t, busy: null, said: errorWords(error) })),
      );
    },
    heard,
    dispose() {
      alive = false;
      for (const stop of follows) stop();
    },
  };
}
