// What the Assistant page does with RPE (DESIGN-agents item 3, "Page Assistant"), apart from how it draws it: the threads of the
// chat that is open and of no chat, read a page at a time; one thread opened with a page of its entries, earlier ones on asking; a
// thread started with its first message, a message to one at work (it joins that work), Stop and Close; Undo of a change one of its
// tool calls made, saying what it undid; and the approval asks of its run answered through the approvals route. It follows the
// live socket of the chat and of no chat (`LIVE_JOBS`): what the agent writes is laid after the entries as it comes (`model.ts`), a
// tool beginning or ending reads the entries again, and a run beginning, ending or picking up after a restart reads the lists again,
// so a thread opened before a restart is shown at work again once its run shows live. Nothing polls.

import { LIVE_JOBS, type LiveEvent, type TalkEntryShown, type TalkShown, type TalkWork, type TraceRecord } from "../../../shared/api";
import { advanceWork, emptyWork } from "../../../shared/talk-work";
import { type RpeClient, RpeError } from "../../client";
import type { Timers } from "../../roads";
import { errorWords } from "../../words";
import { applyPiece, atWork, movesEntries, NO_TAIL, type Tail, talkPiece, talkRecord, turnsRun, withTalk } from "./model";

/** One list of threads: of the chat (`chat`) or of no chat (`none`). */
export type ListName = "chat" | "none";

export interface ListShown {
  items: readonly TalkShown[];
  next: string | null;
  loading: boolean;
  problem: string | null;
}

// One page of replay (Build 5 §5.3). On overflow refresh the affected projection.
const REPLAY_ROWS = 100;

const NO_LIST: ListShown = { items: [], next: null, loading: true, problem: null };

export interface ThreadShown {
  talk: TalkShown;
  entries: readonly TalkEntryShown[];
  /** Where the earlier entries end, while there are earlier ones. */
  before: string | null;
  loading: boolean;
  problem: string | null;
  tail: Tail;
  work: TalkWork;
  clockOffset: number;
  workProblem: string | null;
  /** What each Undo said, by the change it undid. */
  undone: Readonly<Record<number, string>>;
  /** Stop and Close, change numbers and namespaced approval ids can be pending together. */
  busy: readonly (number | string)[];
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
  start(message: string, inChat: boolean, opened: (id: string) => void): void;
  /** Sends a message to the open thread: a run of its own, or, while it works, into that work; `sent` hears that RPE took it. */
  say(message: string, sent: () => void): void;
  stop(): void;
  close(): void;
  undo(change: number): void;
  /** His word on an identified approval in the open thread. */
  answer(approval: string, go: boolean): void;
  /** The live socket's events, as a follow hears them (a test gives them by hand). */
  heard(events: readonly LiveEvent[], missed: boolean): void;
  dispose(): void;
}

function unavailableOf(error: unknown): string | null {
  return error instanceof RpeError && error.status === 503 ? `The Assistant is not available here: ${error.message}` : null;
}

/** Opens the page's work with RPE for `chat` (null: none open), telling `onChange` each time what it shows changed. */
export function openDesk(
  client: DeskClient,
  chat: string | null,
  onChange: (shown: AssistantShown) => void,
  cadence?: { timers: Timers; redrawMs(): number },
  page: Pick<Document, "hidden" | "addEventListener" | "removeEventListener"> = globalThis.document,
): Desk {
  let hidden = page?.hidden === true;
  let reads = new AbortController();
  let writes = new AbortController();
  let startingOn: string | null = null;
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
  const listing = new Map<ListName, AbortController>();
  const dirty = new Set<ListName>();
  const readList = (list: ListName, after: string | null): void => {
    const of = list === "chat" ? chat : "none";
    if (of === null || hidden || !alive) return;
    if (listing.has(list)) {
      if (after === null) dirty.add(list);
      return;
    }
    const mine = new AbortController();
    listing.set(list, mine);
    const finished = () => {
      listing.delete(list);
      if (dirty.delete(list)) readList(list, null);
    };
    publish({ ...shown, lists: { ...shown.lists, [list]: { ...shown.lists[list], loading: true } } });
    client.call("GET /api/v1/talks", {}, { signal: mine.signal, query: { chat: of, ...(after === null ? {} : { cursor: after }) } }).then(
      (page) => {
        if (mine.signal.aborted) return;
        if (dirty.has(list)) return finished();
        const items = after === null ? page.items : [...shown.lists[list].items, ...page.items.filter((t) => !shown.lists[list].items.some((s) => s.id === t.id))];
        publish({ ...shown, unavailable: null, lists: { ...shown.lists, [list]: { items, next: page.next, loading: false, problem: null } } });
        finished();
      },
      (error: unknown) => {
        if (mine.signal.aborted) return;
        failed(error);
        publish({ ...shown, lists: { ...shown.lists, [list]: { ...shown.lists[list], loading: false, problem: errorWords(error) } } });
        finished();
      },
    );
  };
  const readLists = (): void => {
    readList("chat", null);
    readList("none", null);
  };

  // ---- the open thread
  // An address can open before either list answers. Hold its events until we
  // know which subscription owns it. A chatless thread shares the jobs feed.
  let pending: LiveEvent[] = [];
  let earlier: AbortController | null = null;
  const cancelEarlier = () => {
    earlier?.abort();
    earlier = null;
  };
  let reading = 0;
  let readingNow = false;
  let readAgain = false;
  // Pieces carry the thread id, not the run. Its parent starts are the live boundaries; an old
  // start replayed after a reset must not take the stream back.
  const pastRuns = new Set<string>();
  // Content identifies the thread, not the run. Across a loss, show the new suffix
  // alone until a fresh work cursor proves no parent boundary could have intervened.
  let loss = 0;
  let gap: { before: TalkWork; prefix: string | null; split: boolean; candidate: TalkWork | null; sawStart: boolean } | null = null;
  const separate = (t: ThreadShown, candidate: TalkWork | null): void => {
    gap = { before: gap?.before ?? t.work, prefix: gap?.prefix ?? null, split: true, candidate: candidate ?? gap?.candidate ?? null, sawStart: false };
    if (candidate === null) {
      loss++;
      setThread(t.talk.id, (current) => ({ ...current, tail: { ...current.tail, incomplete: true } }));
    }
  };
  const advanceRun = (t: ThreadShown, run: string): ThreadShown => {
    cancelEarlier();
    if (t.talk.run !== null) pastRuns.add(t.talk.run);
    if (t.work.run !== null && t.work.run !== run) pastRuns.add(t.work.run);
    const candidate = gap?.candidate?.run === run ? gap.candidate : null;
    const received = gap ? gap.prefix !== null : t.loading;
    const tail = { ...(received ? t.tail : NO_TAIL), incomplete: !(candidate && gap?.sawStart) };
    gap = null;
    savedAfter = null;
    return { ...t, talk: { ...t.talk, run }, work: candidate ?? t.work, tail };
  };
  // Only a read begun after the parent handed off to its tools or finished can replace its live words.
  // An older read can contain a different answer with exactly the same words.
  let savedAfter: number | null = null;
  const readThread = (): void => {
    const thread = shown.thread;
    if (thread === null || hidden || !alive) return;
    cancelEarlier();
    entriesDue = false;
    if (readingNow) {
      readAgain = true;
      return;
    }
    readingNow = true;
    readAgain = false;
    const id = thread.talk.id;
    const mine = ++reading;
    const atLoss = loss;
    client.call("GET /api/v1/talks/:talk", { talk: id }, { signal: reads.signal }).then(
      (read) => {
        if (mine !== reading) return;
        readingNow = false;
        const current = shown.thread?.talk.run;
        // A new run started while this request was out. Neither an idle reply nor the previous
        // active run can settle it. Read again, even if the old request was the initial open.
        if (atLoss !== loss || (current !== thread.talk.run && current !== read.talk.run)) {
          if (!entriesDue) readThread();
          return;
        }
        setThread(id, (t) => {
          // A reset reads committed entries, not the streaming answer. Keep its known words until it commits.
          const first = t.entries.findIndex((entry) => entry.id === read.entries[0]?.id);
          const retain = read.before !== null && first > 0;
          const entries = retain ? [...t.entries.slice(0, first), ...read.entries] : read.entries;
          if (read.talk.run !== null && read.talk.run !== t.talk.run) {
            t = advanceRun(t, read.talk.run);
          }
          let tail = t.tail;
          if (!atWork(read.talk) || (savedAfter !== null && mine > savedAfter)) {
            if (read.talk.run === null && t.talk.run !== null) pastRuns.add(t.talk.run);
            gap = null;
            tail = { ...NO_TAIL, error: tail.error };
            savedAfter = null;
          } else if (gap !== null && gap.prefix === null && tail.content &&
            read.entries.findLast((e) => e.kind === "agent")?.id !== t.entries.findLast((e) => e.kind === "agent")?.id) {
            // A saved answer arrived first. Keep its possible live copy off the page
            // until /work tells us whether the open call was actually the same one.
            gap.prefix = tail.content;
            tail = { ...NO_TAIL, incomplete: true };
          }
          return { ...t, talk: read.talk, entries, before: retain ? t.before : read.before, loading: false, problem: null, tail };
        });
        standing(read.talk);
        if (pending.length > 0) {
          const held = pending;
          pending = [];
          heard(held.filter((e) => e.chat === (read.talk.chat ?? LIVE_JOBS)), false);
        }
        if (readAgain) readThread();
      },
      (error: unknown) => {
        if (mine !== reading) return;
        readingNow = false;
        if (atLoss !== loss) {
          if (!entriesDue) readThread();
          return;
        }
        failed(error);
        setThread(id, (t) => ({ ...t, loading: false, problem: errorWords(error) }));
        if (readAgain) readThread();
      },
    );
  };
  // Follow before reading. A live result can beat the read; replay those records over its cursor, not over the displayed result.
  let during: TraceRecord[] | null = null;
  let workAgain = false;
  const readWork = (): void => {
    const id = shown.open;
    if (id === null || hidden || !alive) return;
    workDue = false;
    // A notification after an approval commits must get a *new* read.
    if (during !== null) {
      workAgain = true;
      return;
    }
    workAgain = false;
    const buffer: TraceRecord[] = [];
    const atLoss = loss;
    const run = shown.thread?.talk.run;
    during = buffer;
    client.call("GET /api/v1/talks/:talk/work", { talk: id }, { signal: reads.signal }).then(
      (snapshot) => {
        if (during !== buffer) return;
        during = null;
        if (atLoss !== loss) {
          if (!workDue) readWork();
          return;
        }
        const clockOffset = snapshot.now === undefined ? 0 : snapshot.now - Date.now();
        let work = snapshot;
        for (const record of buffer.sort((a, b) => a.seq - b.seq)) {
          if (record.run !== work.run || record.seq <= work.seq) continue;
          if (record.seq !== work.seq + 1) {
            workAgain = true;
            break;
          }
          work = advanceWork(work, record);
        }
        setThread(id, (t) => {
          if (t.work.run === work.run && t.work.seq > work.seq) return t;
          if (t.talk.run !== work.run) {
            // The thread read can report idle before the final work of the run we were showing arrives.
            const finishedHere = t.talk.run === null && work.ended && work.run === run && t.work.run === run;
            if (t.talk.run !== run && !finishedHere) return t;
            if (work.run !== null && pastRuns.has(work.run) && !finishedHere && work.run !== t.work.run) return t;
            if (work.run !== null && pastRuns.has(work.run) && !work.ended) return t;
          }
          if (gap?.candidate && workAgain && work.run === t.talk.run) return t;
          if (work.run !== null && !work.ended && work.run !== t.talk.run) {
            t = advanceRun(t, work.run);
          } else if (gap !== null && work.run === t.talk.run) {
            // Compare the cursor before folding records received since the read. Times and
            // even whole answers can be identical in two consecutive calls.
            const { before, prefix } = gap;
            const same = snapshot.run === before.run && snapshot.seq === before.seq &&
              before.agents.some((a) => a.parent === null && a.model !== null);
            if (same && prefix !== null) t = { ...t, tail: { ...t.tail, content: prefix + t.tail.content } };
            if (!same && prefix === null && !work.ended && savedAfter === null) t = { ...t, tail: { ...NO_TAIL, incomplete: true } };
            gap = null;
          }
          return { ...t, work, clockOffset, workProblem: null };
        });
        if (workAgain) readWork();
      },
      (error: unknown) => {
        if (during !== buffer) return;
        during = null;
        if (atLoss !== loss) {
          if (!workDue) readWork();
          return;
        }
        setThread(id, (t) => ({ ...t, workProblem: errorWords(error) }));
        if (workAgain) readWork();
      },
    );
  };

  // ---- the live socket
  // Refresh bursts share one redraw interval. Live progress and text still fold immediately.
  let timer: unknown = null;
  const listsDue = new Set<ListName>();
  let entriesDue = false, workDue = false;
  const flush = () => {
    timer = null;
    const entries = entriesDue, work = workDue;
    entriesDue = workDue = false;
    for (const list of listsDue) readList(list, null);
    listsDue.clear();
    if (entries) readThread();
    if (work) readWork();
  };
  const heard = (events: readonly LiveEvent[], missed: boolean, channel?: string): void => {
    if (!alive || hidden) return;
    const scope = shown.thread?.talk;
    const matches = (source: string) => !scope?.agent || source === (scope.chat ?? LIVE_JOBS);
    const relevant = !channel || matches(channel);
    let lists = missed;
    let entries = missed && relevant;
    let refresh = entries;
    if (entries && shown.thread) {
      cancelEarlier();
      separate(shown.thread, null);
    }
    for (const event of events) {
      if (channel && event.chat !== channel) continue;
      if (event.chat !== chat && event.chat !== LIVE_JOBS) continue;
      if (event.kind === "trace" && (event.data.scope.chat ?? LIVE_JOBS) !== event.chat) continue;
      if (scope && !scope.agent &&
        (talkPiece(event, scope.id) || talkRecord(event)?.scope.session === scope.id)) {
        if (pending.length === REPLAY_ROWS) {
          pending = [];
          entries = refresh = true;
          if (shown.thread) separate(shown.thread, null);
        }
        pending.push(event);
        continue;
      }
      const open = matches(event.chat) ? shown.thread : null;
      const piece = open === null ? null : talkPiece(event, open.talk.id);
      if (open !== null && piece !== null) {
        if (piece.say !== "thinking") setThread(open.talk.id, (t) => {
          if (piece.say === "content") {
            savedAfter = null;
            if (gap?.split) {
              // A second loss can precede both reads. Only the uninterrupted suffix
              // is safe to show; the earlier fragments still need the same cursor.
              gap.prefix = (gap.prefix ?? "") + t.tail.content;
              gap.split = false;
              t = { ...t, tail: { ...NO_TAIL, incomplete: true } };
            }
          }
          return { ...t, tail: applyPiece(t.tail, piece) };
        });
        if (piece.say === "finish" || piece.say === "error") {
          savedAfter ??= reading;
          entries = true;
        }
        continue;
      }
      if (event.kind === "state" && open !== null && (during !== null || open.work.asks.some((a) => a.answer === null))) refresh = true;
      const record = talkRecord(event);
      if (record === null) continue;
      if (turnsRun(record)) lists = true;
      if (open !== null && record.scope.session === open.talk.id) {
        if (turnsRun(record) || (record.parent === undefined && movesEntries(record))) entries = true;
        if (record.event.kind === "approval_asked" || record.event.kind === "resumed") refresh = true;
        // Keep at most one projection page of replay. Overflow requires a newer snapshot.
        if (during && record.seq > open.work.seq && record.run === open.work.run) {
          if (during.length < REPLAY_ROWS) during.push(record);
          else workAgain = true;
        }
        let work = open.work;
        if (record.run !== open.talk.run) {
          if (pastRuns.has(record.run)) continue;
          if (gap !== null && gap.candidate?.run === record.run) {
            if (record.seq > gap.candidate.seq + 1) gap.candidate = null;
            else if (record.seq > gap.candidate.seq) {
              if (record.parent === undefined && record.event.kind === "call_started") gap.sawStart = gap.prefix === null;
              gap.candidate = advanceWork(gap.candidate, record);
            }
            continue;
          }
          if (record.event.kind === "run_started") {
            refresh = true;
            if (record.run === work.run && work.ended) continue;
            // A late open may never have seen this old run. Trace replay alone cannot
            // displace the current answer, even when the previous finish may be missing.
            if (open.talk.run !== null && record.run !== work.run && !work.ended && savedAfter === null) {
              // The reconnect's first work read may already have settled on the old run.
              // Keep this possible successor separate until a read confirms its identity.
              separate(open, advanceWork(emptyWork(record.run), record));
              continue;
            }
            setThread(open.talk.id, (t) => advanceRun(t, record.run));
          } else if (record.run !== work.run) continue;
        }
        if (record.run !== work.run) {
          work = emptyWork(record.run);
          refresh = true;
        }
        if (record.seq > work.seq + 1) {
          if (gap === null) separate(open, null);
          entries = refresh = true;
          continue;
        }
        if (record.seq > work.seq && record.parent === undefined) {
          if (record.event.kind === "call_started") {
            gap = null;
            savedAfter = null;
            setThread(open.talk.id, (t) => ({ ...t, tail: NO_TAIL }));
          } else if (movesEntries(record) || record.event.kind === "run_ended") {
            savedAfter ??= reading;
          }
        }
        const next = advanceWork(work, record);
        if (next !== open.work) setThread(open.talk.id, (t) => ({ ...t, work: next }));
      }
    }
    if (lists) {
      if (!channel || channel === chat) listsDue.add("chat");
      if (!channel || channel === LIVE_JOBS) listsDue.add("none");
    }
    entriesDue ||= entries;
    workDue ||= refresh;
    if (!cadence) flush();
    else if (timer === null && (listsDue.size || entriesDue || workDue)) timer = cadence.timers.setTimeout(flush, cadence.redrawMs());
  };

  const cancelReads = () => {
    pending = [];
    cancelEarlier();
    reads.abort();
    reads = new AbortController();
    reading++;
    during = null;
    readingNow = readAgain = workAgain = entriesDue = workDue = false;
  };
  const cancelLists = () => {
    for (const request of listing.values()) request.abort();
    listing.clear();
    dirty.clear();
  };
  const interruptWrites = () => {
    writes.abort();
    writes = new AbortController();
    startingOn = null;
    if (!shown.sending && !shown.thread?.busy.length) return;
    const uncertain = "The connection changed. Check the thread before trying again.";
    publish({
      ...shown, sending: false, sendProblem: shown.sending ? uncertain : shown.sendProblem,
      thread: shown.thread?.busy.length ? { ...shown.thread, busy: [], said: uncertain } : shown.thread,
    });
  };
  let follows: (() => void)[] = [];
  let subscription = 0;
  const follow = () => {
    const mine = ++subscription;
    for (const channel of new Set(chat === null ? [LIVE_JOBS] : [chat, LIVE_JOBS])) {
      if (!client.follow) break;
      let cursor = 0;
      let attached = false;
      follows.push(client.follow(channel, {
        events: (events, missed) => {
          if (mine !== subscription) return;
          const fresh = events.filter((event) => {
            if (event.chat !== channel || event.seq <= cursor) return false;
            cursor = event.seq;
            return true;
          });
          heard(fresh, missed !== null, channel);
        },
        attached: () => {
          if (mine !== subscription) return;
          // A replacement road has its own sequence. The client already released
          // the previous road's calls. Writes on this one survive a slow follow.
          if (attached) {
            cursor = 0;
            pending = pending.filter((event) => event.chat !== channel);
          }
          attached = true;
          heard([], true, channel);
        },
        reset: () => {
          if (mine !== subscription) return;
          cursor = 0;
          pending = pending.filter((event) => event.chat !== channel);
          // A new socket may point at another boot. No old answer id is portable.
          const talk = shown.thread?.talk;
          const relevant = !talk?.agent || channel === (talk.chat ?? LIVE_JOBS);
          if (talk && relevant) {
            reads.abort();
            reads = new AbortController();
          }
          if (startingOn === null ? relevant : startingOn === channel) interruptWrites();
          const name = channel === LIVE_JOBS ? "none" : "chat";
          listing.get(name)?.abort();
          listing.delete(name);
          dirty.delete(name);
          heard([], true, channel);
        },
        refused: () => undefined,
      }));
    }
  };
  const pause = () => {
    subscription++;
    for (const stop of follows) stop();
    follows = [];
    if (timer !== null) cadence?.timers.clearTimeout(timer);
    timer = null;
    listsDue.clear();
    cancelLists();
    cancelReads();
  };
  const visibility = () => {
    if (hidden === page.hidden) return;
    hidden = page.hidden;
    if (hidden) {
      pause();
      interruptWrites();
    } else {
      follow();
      heard([], true);
    }
  };
  page?.addEventListener("visibilitychange", visibility);
  if (!hidden) {
    follow();
    readLists();
  }

  // A late acknowledgement belongs only to the opening that issued the command.
  const finish = <T>(answer: Promise<T>, accepted: (reply: T) => void, failed: (error: unknown) => void) => {
    const { signal } = writes;
    void answer.then(
      (reply) => { if (!signal.aborted) accepted(reply); },
      (error: unknown) => { if (!signal.aborted) failed(error); },
    );
  };

  // Each completion removes just its own key, even after other controls have settled.
  const begin = (id: string, key: string | number) => {
    setThread(id, (t) => ({ ...t, busy: [...t.busy, key], said: typeof key === "number" ? t.said : null }));
    return (update: (thread: ThreadShown) => Partial<ThreadShown>) =>
      setThread(id, (t) => ({ ...t, ...update(t), busy: t.busy.filter((action) => action !== key) }));
  };

  return {
    open(id) {
      // Both the new-thread form and the list have no id. Leaving that form
      // dismisses its outstanding callback without discarding the draft.
      if (!alive || (id === shown.open && startingOn === null)) return;
      startingOn = null;
      cancelReads();
      writes.abort();
      writes = new AbortController();
      savedAfter = null;
      pastRuns.clear();
      gap = null;
      if (id === null) {
        publish({ ...shown, sending: false, open: null, thread: null, sendProblem: null });
        return;
      }
      const known = [...shown.lists.chat.items, ...shown.lists.none.items].find((t) => t.id === id);
      const talk: TalkShown = known ?? { id, chat: null, agent: "", opened: 0, last: 0, state: "open", run: null, first: "" };
      // Until a live parent call starts, a first fragment may be missing its prefix.
      publish({ ...shown, sending: false, open: id, sendProblem: null, thread: { talk, entries: [], before: null, loading: true, problem: null, tail: { ...NO_TAIL, incomplete: true }, work: emptyWork(talk.run), clockOffset: 0, workProblem: null, undone: {}, busy: [], said: null } });
      readThread();
      readWork();
    },
    earlier() {
      const thread = shown.thread;
      if (!alive || hidden || readingNow || entriesDue || earlier || !thread?.before) return;
      const { id, run } = thread.talk;
      const before = thread.before;
      const mine = new AbortController();
      earlier = mine;
      const current = () => {
        if (earlier !== mine) return false;
        earlier = null;
        return shown.thread?.talk.run === run && shown.thread.before === before;
      };
      client.call("GET /api/v1/talks/:talk", { talk: id }, { query: { before }, signal: mine.signal }).then(
        (read) => {
          if (!current() || read.talk.id !== id || read.talk.run !== run || read.talk.chat !== thread.talk.chat) return;
          setThread(id, (t) => {
            const known = new Set(t.entries.map((entry) => entry.id));
            return { ...t, entries: [...read.entries.filter((e) => !known.has(e.id)), ...t.entries], before: read.before };
          });
        },
        (error: unknown) => {
          if (current()) setThread(id, (t) => ({ ...t, said: errorWords(error) }));
        },
      );
    },
    more(list) {
      const next = shown.lists[list].next;
      if (next !== null) readList(list, next);
    },
    start(message, inChat, opened) {
      if (!alive || shown.sending) return;
      startingOn = inChat && chat !== null ? chat : LIVE_JOBS;
      publish({ ...shown, sending: true, sendProblem: null });
      finish(client.call("POST /api/v1/talks", {}, { signal: writes.signal, singleAttempt: true, body: { chat: inChat ? chat : null, message } }),
        (reply) => {
          startingOn = null;
          publish({ ...shown, sending: false });
          standing(reply.talk);
          opened(reply.talk.id);
        },
        (error: unknown) => {
          startingOn = null;
          failed(error);
          publish({ ...shown, sending: false, sendProblem: errorWords(error) });
        },
      );
    },
    say(message, sent) {
      const thread = shown.thread;
      if (!alive || shown.sending || thread === null) return;
      const id = thread.talk.id;
      const working = atWork(thread.talk);
      publish({ ...shown, sending: true, sendProblem: null });
      finish(client.call("POST /api/v1/talks/:talk/messages", { talk: id }, { signal: writes.signal, singleAttempt: true, body: { message } }),
        (reply) => {
          publish({ ...shown, sending: false });
          sent();
          setThread(id, (t) => ({ ...t, said: working ? "Sent while it works: it joins the work going on, as the setting talk.whileBusy says." : null }));
          if (shown.thread?.talk.run === thread.talk.run) standing(reply.talk);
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
      if (!alive || thread === null || thread.busy.includes("stop")) return;
      const id = thread.talk.id;
      const done = begin(id, "stop");
      finish(client.call("POST /api/v1/talks/:talk/stop", { talk: id }, { signal: writes.signal, singleAttempt: true }),
        (reply) => {
          done(() => ({ said: reply.stopped ? "Stopped: what it had done stays, with its Undo." : "Nothing of it was running." }));
          if (shown.thread?.talk.run === thread.talk.run) standing(reply.talk);
          readThread();
        },
        (error: unknown) => done(() => ({ said: errorWords(error) })),
      );
    },
    close() {
      const thread = shown.thread;
      if (!alive || thread === null || thread.busy.includes("close")) return;
      const id = thread.talk.id;
      const done = begin(id, "close");
      finish(client.call("POST /api/v1/talks/:talk/close", { talk: id }, { signal: writes.signal, singleAttempt: true }),
        (reply) => {
          done(() => ({ said: "Closed. It stays listed, and a message opens it again." }));
          if (shown.thread?.talk.run === thread.talk.run) standing(reply.talk);
        },
        (error: unknown) => done(() => ({ said: errorWords(error) })),
      );
    },
    undo(change) {
      const thread = shown.thread;
      if (!alive || thread === null || thread.busy.includes(change)) return;
      const id = thread.talk.id;
      const done = begin(id, change);
      finish(client.call("POST /api/v1/talks/:talk/changes/:change/undo", { talk: id, change: String(change) }, { signal: writes.signal, singleAttempt: true }),
        (reply) => {
          const words = `${reply.recorded.length === 0 ? "Nothing was recorded to undo it." : `Undone: ${reply.recorded.length === 1 ? "1 change was" : `${reply.recorded.length} changes were`} recorded to reverse it.`}${reply.leftWords.length === 0 ? "" : ` ${reply.leftWords.join(" ")}`}`;
          done((t) => ({ undone: { ...t.undone, [change]: words } }));
          // The rest of its edit went with it: the read says which changes are taken back now.
          readThread();
        },
        (error: unknown) => done((t) => ({ undone: { ...t.undone, [change]: `Not undone: ${errorWords(error)}` } })),
      );
    },
    answer(approval, go) {
      const thread = shown.thread;
      if (!alive || thread === null || thread.busy.includes(`approval:${approval}`) || thread.talk.chat === null || thread.work.ended || thread.workProblem !== null || thread.work.run !== thread.talk.run ||
        !thread.work.asks.some((a) => a.question === approval && a.approval === approval && a.answer === null)) return;
      const id = thread.talk.id;
      const done = begin(id, `approval:${approval}`);
      finish(client.call("POST /api/v1/chats/:chat/approvals/:approval/answer", { chat: thread.talk.chat, approval }, { signal: writes.signal, singleAttempt: true, body: { go } }),
        (reply) =>
          done((t) => ({
            work: t.work.run !== thread.work.run ? t.work : { ...t.work, asks: t.work.asks.map((a) => (a.approval === approval && reply.state === "answered" ? { ...a, answer: { go } } : a)) },
            said: reply.state === "answered" ? (go ? "It goes ahead." : "It does not go ahead.") : reply.state === "settled" ? "That question was settled already." : "No question of that id is waiting.",
          })),
        (error: unknown) => done(() => ({ said: errorWords(error) })),
      );
    },
    heard,
    dispose() {
      alive = false;
      writes.abort();
      page?.removeEventListener("visibilitychange", visibility);
      pause();
    },
  };
}
