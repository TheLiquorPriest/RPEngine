// What the Assistant page does with RPE (DESIGN-agents item 3, "Page Assistant"), apart from how it draws it: the threads of the
// chat that is open and of no chat, read a page at a time; one thread opened with a page of its entries, earlier ones on asking; a
// thread started with its first message, a message to one at work (it joins that work), Stop and Close; Undo of a change one of its
// tool calls made, saying what it undid; and the approval asks of its run answered through the approvals route. It follows the
// live socket of the chat and of no chat (`LIVE_JOBS`): what the agent writes is laid after the entries as it comes (`model.ts`), a
// tool beginning or ending reads the entries again, and a run beginning, ending or picking up after a restart reads the lists again,
// so a thread opened before a restart is shown at work again once its run shows live. Nothing polls.

import { LIVE_JOBS, type LiveEvent, type ServiceMemory, type TraceRecord } from "../../../shared/api";
import type { Saved as TalkEntryShown, Head as TalkShown, Work as TalkWork, Page, Field, Part, Question, Ask, StopTarget, Receipt, Locator, Inspection } from "./wire";
import { commands, type Outcome } from "./commands";
import type { UiApp } from "../../app";
import { PAGE_DEFAULTS } from "../../../shared/page-settings";
import { approvalOf, approvalRevisions, canAnswer, complete, currentWork, recent, samePage, sameThread, stopTarget, usable, waiting, type Waiting } from "./proof";
import { recordPicker, type RecordAction, type Selection } from "./selection";
import { labels } from "./words";
import { advanceWork, emptyWork } from "../../../shared/talk-work";
import { type RpeClient, RpeError, replyOf } from "../../client";
import type { Timers } from "../../roads";
import { errorWords } from "../../words";
import { applyPiece, LIVE_CHARS, atWork, CHANGE_ROWS, changeRows, movesEntries, NO_TAIL, projected, readableAnswer, type Tail, talkPiece, talkRecord, type Tool, turnsRun, withTalk } from "./model";

/** One list of threads: of the chat (`chat`) or of no chat (`none`). */
export type ListName = "chat" | "none";

export type Earlier = Omit<Locator, "selection"> & { eligible: boolean };
export type History = { row: Earlier; position: number; custody: boolean; loading: boolean; result?: Inspection };

export interface ListShown {
  offset?: number;
  displaced?: boolean;
  items: readonly (TalkShown | Earlier)[];
  next: string | null;
  loading: boolean;
  problem: string | null;
}

// One page of replay (Build 5 §5.3). On overflow refresh the affected projection.
const REPLAY_ROWS = 100;

const NO_LIST: ListShown = { items: [], next: null, loading: true, problem: null };

export interface ThreadShown {
  talk: TalkShown;
  recent?: boolean;
  pageGeneration?: string;
  asOf?: string;
  displaced?: boolean;
  limit?: number;
  checked?: number;
  board?: Waiting;
  memory?: ServiceMemory["service"];
  part?: { source: TalkEntryShown; field: Field; value?: Part; loading: boolean; problem?: string };
  receipts?: readonly Outcome[];
  entries: readonly TalkEntryShown[];
  /** Where the earlier entries end, while there are earlier ones. */
  before: string | null;
  loading: boolean;
  problem: string | null;
  tail: Tail;
  work: TalkWork;
  clockOffset: number;
  workProblem: string | null;
  moreWork?: () => void;
  drill?: { source: Tool; page: Tool; loading: boolean; problem?: string };
  stale?: boolean;
  /** Lock the change through reread. Show its reply only on the issuing page,
   * without retaining discarded projections while that read is outstanding. */
  undone: Readonly<Record<number, WeakMap<Tool, string>>>;
  /** Stop and Close, change numbers and namespaced approval ids can be pending together. */
  busy: readonly (number | string)[];
  /** What the newest press on the thread said (a message given at work, a stop, a close, a refusal). */
  said: string | null;
}

export interface AssistantShown {
  history?: History;
  selection?: Selection;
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
  /** A URL is only a request to find a current catalog item. */
  address(id: string | null): void;
  choose(row: Earlier): void;
  custody(row: Earlier, kept: boolean): void;
  inspect(row: Earlier): void;
  position(row: Earlier, at: number): void;
  leave(): void;
  /** Opens a thread by its id (null: none, the lists alone). */
  open(id: string | null): void;
  /** Reads the thread's earlier entries. */
  earlier(): void;
  /** Reads the next page of a list. */
  more(list: ListName): void;
  /** Starts a thread of the chat (`inChat`) or of no chat with its first message; `opened` hears its id. */
  start(message: string, inChat: boolean, opened: (id: string) => void): void;
  record(action: RecordAction, before?: Selection): void;
  changedDraft(): void;
  /** Sends a message to the open thread: a run of its own, or, while it works, into that work; `sent` hears that RPE took it. */
  say(message: string, sent: () => void, selection?: Selection): void;
  refresh(): void;
  newest(list: ListName): void;
  range(source: TalkEntryShown, field: Field, next?: boolean): void;
  dismiss(): void;
  stop(observed?: StopTarget): void;
  respond(question: Question, text: string): void;
  check(op: string): void;
  close(): void;
  changes(page: Tool, back?: boolean): void;
  undo(change: number, page: Tool): void;
  /** His word on an identified approval in the open thread. */
  answer(approval: string, go: boolean, observed?: Ask): void;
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
  cadence?: { timers: Timers; redrawMs(): number; toolMs?(): number; rows?(): number },
  page: Pick<Document, "hidden" | "addEventListener" | "removeEventListener"> = globalThis.document,
  shell?: Pick<UiApp, "webSession" | "shell" | "route" | "client" | "timers">,
): Desk {
  const rows = () => Math.max(1, cadence?.rows?.() ?? PAGE_DEFAULTS.boardRows);
  const limit = () => Math.min(REPLAY_ROWS, rows());
  const now = () => cadence?.timers.now() ?? Date.now();
  let hidden = page?.hidden === true;
  let reads = new AbortController();
  let writes = new AbortController();
  let startingOn: string | null = null;
  // The opening acknowledges storage before the run index exists. A start
  // can also beat that acknowledgement. Keep only bounded refresh hints
  // until the first signed detail taken after the boundary agrees with it.
  type Boundary = { id: string; generation: string; epoch: string; run: string; ended: boolean; after: number };
  let opening: { channel: string; talk?: TalkShown; hints: Boundary[]; projecting?: boolean; lastRun?: string } | undefined;
  const waitingForRun = () => !!opening?.talk && !opening.projecting && opening.talk.id === shown.open;
  let alive = true;
  let shown: AssistantShown = { chat, lists: { chat: chat === null ? { ...NO_LIST, loading: false } : NO_LIST, none: NO_LIST }, open: null, thread: null, unavailable: null, sending: false, sendProblem: null };
  let sendingRecord = false;
  const picker = recordPicker(client, () => shown, selection => publish({ ...shown, selection }), limit);
  let folding = false, redraw = false;
  const publish = (next: AssistantShown): void => {
    if (!alive) return;
    shown = picker.reconcile(next);
    if (cadence && folding) redraw = true;
    else onChange(shown);
  };
  const setThread = (id: string, change: (thread: ThreadShown) => ThreadShown): void => {
    if (shown.thread === null || shown.thread.talk.id !== id) return;
    publish({ ...shown, thread: change(shown.thread) });
  };
  // The seal lives only alongside the exact visible catalog row. It cannot be
  // copied into a thread, URL, reply, draft or retry queue.
  let seals = new WeakMap<Earlier, string>();
  let inspection: AbortController | undefined;
  let address: string | null = null;
  const eligible = () => shell?.client.state.get().phase === "direct" && !hidden && alive &&
    (shell.shell === "drawer" || (shell.webSession?.get()?.ends ?? 0) > now());
  const leave = () => {
    picker.invalidate();
    inspection?.abort();
    inspection = undefined;
    if (shown.history) publish({ ...shown, history: undefined });
  };
  const located = (row: Earlier) => {
    const list = shown.lists[row.chat === null ? "none" : "chat"];
    return alive && !hidden && !list.problem && !list.loading && list.items.includes(row);
  };
  const disabledList = (list: ListShown): ListShown => ({
    ...list, items: list.items.map(row => "kind" in row ? { ...row, eligible: false } : row),
  });
  const invalidate = () => {
    leave();
    seals = new WeakMap();
    publish({ ...shown, lists: { chat: disabledList(shown.lists.chat), none: disabledList(shown.lists.none) } });
  };
  const denied = (error: unknown) => error instanceof RpeError && [401, 403, 404].includes(error.status);
  function revoke(channel: string) {
    leave();
    if (startingOn === channel) interruptWrites();
    const name = channel === LIVE_JOBS ? "none" : "chat";
    listing.get(name)?.abort();
    listing.delete(name);
    dirty.delete(name);
    const t = shown.thread;
    if (t && (!t.talk.agent || (t.talk.chat ?? LIVE_JOBS) === channel)) {
      cancelReads();
      controls.forget(t.talk.id);
      interruptWrites();
      gap = null;
      savedAfter = null;
      pending = [];
      publish({ ...shown, thread: null, open: null, unavailable: labels.denied });
    }
    publish({ ...shown, lists: { ...shown.lists, [name]: { ...NO_LIST, loading: false, problem: labels.denied } } });
  }
  const failed = (error: unknown): boolean => {
    const words = unavailableOf(error);
    if (words !== null) publish({ ...shown, unavailable: words });
    return words !== null;
  };
  /** A thread as it now stands, in its list and as the open one. */
  const standing = (talk: TalkShown): void => {
    const open = shown.thread;
    if (open && open.talk.id === talk.id && (open.talk.state !== talk.state || open.talk.run !== talk.run || open.talk.rev !== talk.rev || open.talk.generation !== talk.generation)) {
      cancelChanges();
      cancelEarlier();
      cancelPart();
      cancelBoard();
      revision++;
      setThread(talk.id, (t) => ({ ...t, board: undefined, drill: undefined, part: undefined }));
    }
    const list: ListName = talk.chat === null ? "none" : "chat";
    const items = withTalk(shown.lists[list].items, talk);
    const lists = talk.chat === null || talk.chat === chat ? { ...shown.lists, [list]: { ...shown.lists[list], items: items.slice(0, rows()), displaced: shown.lists[list].displaced || items.length > rows() } } : shown.lists;
    publish({ ...shown, lists, thread: shown.thread?.talk.id === talk.id ? { ...shown.thread, talk } : shown.thread });
  };

  const beforeOf = new WeakMap<TalkEntryShown, string>();
  let rangeRequest: AbortController | undefined;
  const cancelPart = () => {
    rangeRequest?.abort();
    rangeRequest = undefined;
  };
  let continuation: AbortController | undefined;
  const cancelChanges = () => {
    continuation?.abort();
    continuation = undefined;
  };
  const sourceOf = (thread: ThreadShown, page: Tool) => {
    const source = thread.drill?.page === page ? thread.drill.source : page;
    if (!alive || hidden || thread.stale || thread.talk.state !== "open" || thread.problem ||
        !thread.pageGeneration || !thread.asOf || !source.revision || !thread.entries.includes(source) || (thread.drill?.source === source && thread.drill.page !== page)) return;
    return source;
  };
  const pendingTool = (e: Tool): Tool => ({ ...e, changeState: "pending", changes: [], undone: [], worded: [], changeNext: undefined });
  // Keep a bounded total across earlier windows. A displaced call remains
  // readable and can still be selected by its original entry and window.
  const entriesOf = (entries: TalkEntryShown[], before?: string, retained: readonly TalkEntryShown[] = []) => {
    let room = CHANGE_ROWS;
    for (const e of retained) if (e.kind === "tool") room -= e.changes.length;
    return entries.map((e) => {
      if (e.kind !== "tool") return e;
      const page = projected({ ...e, answer: readableAnswer(e.answer) });
      const tool = page.changes.length > room ? pendingTool(page) : page;
      room -= tool.changes.length;
      const cursor = beforeOf.get(e) ?? before;
      if (cursor) beforeOf.set(tool, cursor);
      return tool;
    });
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
    const size = limit();
    client.call("GET /api/v1/talks", {}, { signal: mine.signal, query: { chat: of, limit: size, ...(after === null ? {} : { cursor: after }) } }).then(
      (page) => {
        if (mine.signal.aborted) return;
        if (dirty.has(list)) return finished();
        if (page.items.length > size || page.items.some(t => t.chat !== (list === "chat" ? chat : null)) || (after && page.next === after)) {
          revoke(of === "none" ? LIVE_JOBS : of);
          return;
        }
        const selected = shown.history?.row;
        if (after === null && selected && selected.chat === (list === "chat" ? chat : null)) leave();
        const incoming = page.items.map(item => {
          if (!("kind" in item)) return item;
          const { selection, ...opening } = item;
          const row: Earlier = { ...opening, eligible: !!selection && eligible() };
          if (selection && row.eligible) seals.set(row, selection);
          return row;
        });
        const previous = shown.lists[list];
        const items = after === null ? incoming : [...previous.items, ...incoming.filter(t => !previous.items.some(s => s.id === t.id))];
        const offset = (after === null ? 0 : previous.offset ?? 0) + Math.max(0, items.length - rows());
        if (incoming.some(t => "kind" in t && t.id === shown.open)) desk.open(null);
        publish({ ...shown, unavailable: null, lists: { ...shown.lists, [list]: { offset, displaced: items.length > rows() || (after !== null && shown.lists[list].displaced), items: items.slice(-rows()), next: page.next, loading: false, problem: null } } });
        finished();
        if (address && !shown.open && incoming.some(t => t.id === address && !("kind" in t))) desk.open(address);
      },
      (error: unknown) => {
        if (mine.signal.aborted) return;
        if (denied(error)) return revoke(of === "none" ? LIVE_JOBS : of);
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
  let revision = 0;
  let readingNow = false;
  let readAgain = false;
  // Pieces carry the thread id, not the run. Its parent starts are the live boundaries; an old
  // start replayed after a reset must not take the stream back.
  const pastRuns = new Set<string>();
  function remember(run: string) {
    if (pastRuns.size >= REPLAY_ROWS) pastRuns.delete(pastRuns.values().next().value!);
    pastRuns.add(run);
  }
  // Content identifies the thread, not the run. Across a loss, show the new suffix
  // alone until a fresh work cursor proves no parent boundary could have intervened.
  let loss = 0;
  let gap: { before: TalkWork; prefix: string | null; split: boolean; candidate: TalkWork | null; sawStart: boolean } | null = null;
  const separate = (t: ThreadShown, candidate: TalkWork | null): void => {
    gap = { before: gap?.before ?? t.work, prefix: gap?.prefix ?? null, split: true, candidate: candidate ?? gap?.candidate ?? null, sawStart: false };
    if (candidate === null) {
      loss++;
      cancelChanges();
      cancelPart();
      cancelBoard();
      setThread(t.talk.id, (current) => ({ ...current, stale: true, memory: undefined, board: undefined, part: undefined, drill: undefined, undone: {}, tail: { ...current.tail, incomplete: true } }));
    }
  };
  const advanceRun = (t: ThreadShown, run: string): ThreadShown => {
    cancelEarlier();
    cancelChanges();
    cancelPart();
    cancelBoard();
    if (t.talk.run !== null) remember(t.talk.run);
    if (t.work.run !== null && t.work.run !== run) remember(t.work.run);
    const candidate = gap?.candidate?.run === run ? gap.candidate : null;
    const received = gap ? gap.prefix !== null : t.loading;
    const tail = { ...(received ? t.tail : NO_TAIL), incomplete: !(candidate && gap?.sawStart) };
    gap = null;
    savedAfter = null;
    return { ...t, board: undefined, part: undefined, drill: undefined, moreWork: undefined, stale: true, undone: {}, talk: { ...t.talk, stoppable: undefined, run }, work: candidate ?? t.work, tail };
  };
  // Only a read begun after the parent handed off to its tools or finished can replace its live words.
  // An older read can contain a different answer with exactly the same words.
  let savedAfter: number | null = null;
  const readThread = (): void => {
    const thread = shown.thread;
    if (thread === null || hidden || !alive) return;
    cancelEarlier();
    entriesDue = toolEntries = false;
    if (readingNow) {
      readAgain = true;
      return;
    }
    readingNow = true;
    readAgain = false;
    const id = thread.talk.id;
    const mine = ++reading;
    const issued = revision;
    const atLoss = loss;
    const size = limit();
    client.call("GET /api/v1/talks/:talk", { talk: id }, { signal: reads.signal, query: { limit: size } }).then(
      (read: Page) => {
        if (mine !== reading) return;
        readingNow = false;
        const current = shown.thread?.talk.run;
        // A new run started while this request was out. Neither an idle reply nor the previous
        // active run can settle it. Read again, even if the old request was the initial open.
        if (issued !== revision || atLoss !== loss || (current !== thread.talk.run && current !== read.talk.run)) {
          if (!entriesDue && (issued === revision || shown.thread?.talk.state !== "closed")) readThread();
          return;
        }
        if (read.talk.id !== id || (read.talk.chat !== null && read.talk.chat !== chat) ||
            (thread.talk.agent && !sameThread(thread.talk, read.talk)) || read.unavailable === "forbidden") {
          revoke(thread.talk.chat ?? LIVE_JOBS);
          return;
        }
        if (recent(thread, read, size)) {
          cancelChanges();
          cancelPart();
          cancelBoard();
          gap = null;
          pending = [];
          savedAfter = null;
          const talk = { ...read.talk, run: null };
          setThread(id, t => ({ ...t, talk, recent: true, limit: size, loading: false, stale: false, problem: null,
            entries: read.entries, before: read.before, displaced: false, tail: NO_TAIL,
            work: emptyWork(null), workProblem: null, board: undefined, part: undefined, drill: undefined }));
          standing(talk);
          if (readAgain) readThread();
          return;
        }
        if (thread.recent || !usable(read, size)) {
          if (deferred) { deferred = undefined; during = null; }
          separate(thread, null);
          setThread(id, t => ({ ...t, loading: false, problem: read.unavailable ?? labels.gap }));
          return;
        }
        cancelPart();
        setThread(id, (t) => {
          const replaced = t.pageGeneration && (t.pageGeneration !== read.pageGeneration ||
            t.talk.generation !== read.talk.generation || t.talk.epoch !== read.talk.epoch);
          if (replaced) {
            gap = null;
            savedAfter = null;
            pastRuns.clear();
            pending = [];
            cancelBoard();
            t = { ...t, tail: { ...NO_TAIL, incomplete: true }, work: emptyWork(null), board: undefined };
          }
          // A reset reads committed entries, not the streaming answer. Keep its known words until it commits.
          const first = t.entries.findIndex((entry) => entry.id === read.entries[0]?.id);
          const retain = !!read.next && first > 0 && samePage(t, read) && size === t.limit && first + read.entries.length <= rows() && !t.displaced;
          cancelChanges();
          const latest = entriesOf(read.entries);
          const prefix = retain ? t.entries.slice(0, first) : [];
          // A formerly latest entry may now need an earlier window. After a
          // gap, retain readable history but require a new projection for it.
          const history = prefix.map((e): TalkEntryShown => {
            if (e.kind !== "tool") return e;
            const before = beforeOf.get(e) ?? read.next!;
            const kept: Tool = t.stale || t.talk.run !== read.talk.run || e.changes.some((id) => t.undone[id])
              ? pendingTool(e) : e;
            beforeOf.set(kept, before);
            return kept;
          });
          const entries = entriesOf(history, read.next, latest).concat(latest);
          if (read.talk.run !== null && read.talk.run !== t.talk.run) {
            t = advanceRun(t, read.talk.run);
          }
          let tail = t.tail;
          if (!atWork(read.talk) || (savedAfter !== null && mine > savedAfter)) {
            if (read.talk.run === null && t.talk.run !== null) remember(t.talk.run);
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
          const missing = !!read.gaps?.length;
          return { ...t, stale: missing, displaced: false, checked: now(), limit: size,
            pageGeneration: read.pageGeneration, asOf: read.asOf, part: undefined,
            board: !missing && samePage(t, read) ? t.board : undefined,
            drill: undefined, undone: {}, talk: read.talk, entries, before: retain ? t.before : read.next ?? null,
            loading: false, problem: missing ? labels.gap : null, tail };
        });
        standing(read.talk);
        const heldWork = deferred;
        deferred = undefined;
        heldWork?.();
        const head = read.talk;
        const fresh = opening?.talk && sameThread(opening.talk, head) && !read.gaps?.length &&
          opening.talk.generation === head.generation && opening.talk.epoch === head.epoch ? opening : undefined;
        if (fresh && head.run) fresh.lastRun = head.run;
        if (fresh && !fresh.projecting && fresh.hints.some(h =>
          h.id === id && h.generation === head.generation && h.epoch === head.epoch && mine > h.after &&
          (h.ended ? head.run === null && (!fresh.lastRun || h.run === fresh.lastRun) : h.run === head.run))) {
          fresh.projecting = true;
          readWork();
        } else if (address && !thread.talk.generation) {
          readWork();
          readHealth();
        } else if (!heldWork && during === null && thread.pageGeneration &&
            (thread.talk.generation !== read.talk.generation || thread.talk.epoch !== read.talk.epoch || thread.pageGeneration !== read.pageGeneration)) readWork();
        if (shown.thread) {
          controls.restore(shown.thread, writes.signal);
          if (!shown.thread.board && !board && during === null && currentWork(shown.thread)) readBoard();
        }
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
        if (issued !== revision || atLoss !== loss) {
          if (!entriesDue && (issued === revision || shown.thread?.talk.state !== "closed")) readThread();
          return;
        }
        if (denied(error)) return revoke(thread.talk.chat ?? LIVE_JOBS);
        failed(error);
        if (deferred) { deferred = undefined; during = null; }
        separate(thread, null);
        setThread(id, (t) => ({ ...t, loading: false, problem: errorWords(error) }));
        if (readAgain) readThread();
      },
    );
  };
  // Follow before reading. A live result can beat the read; replay those records over its cursor, not over the displayed result.
  let deferred: (() => void) | undefined;
  let board: AbortController | undefined;
  const cancelBoard = () => {
    board?.abort();
    board = undefined;
  };
  const readBoard = () => {
    cancelBoard();
    const t = shown.thread;
    if (!t || !currentWork(t) || !t.talk.run || !t.talk.generation) return;
    const { run, generation, chat, id } = t.talk;
    const mine = board = new AbortController();
    const query = { session: id, ...(chat === null ? {} : { chat }), generation, from: t.work.seq + 1 };
    client.call("GET /api/v1/runs/:run/board", { run }, { signal: mine.signal, query }).then(replyOf).then(page => {
      if (board !== mine) return;
      board = undefined;
      setThread(id, current => {
        if (current.work !== t.work || current.talk.rev !== t.talk.rev) return current;
        const matched = waiting(current, page, rows());
        if (!matched) return { ...current, board: undefined };
        return { ...current, board: { run, generation, asking: matched.asking, waits: matched.waits,
          approvals: approvalRevisions(current, page) } };
      });
    }, () => { if (board === mine) board = undefined; });
  };
  let health: AbortController | undefined;
  const readHealth = () => {
    if (shown.thread?.recent || health || !shown.open || hidden) return;
    const id = shown.open;
    const mine = health = new AbortController();
    client.call("GET /api/v1/service", {}, { signal: mine.signal }).then(service => {
      if (health !== mine) return;
      health = undefined;
      setThread(id, t => ({ ...t, memory: service.memory?.service ?? null }));
    }, () => {
      if (health !== mine) return;
      health = undefined;
      setThread(id, t => ({ ...t, memory: null }));
    });
  };
  const fits = (work: TalkWork) => work.agents.length + work.asks.length +
    work.agents.reduce((n, a) => n + a.tools.length, 0) <= rows();
  let during: TraceRecord[] | null = null;
  let workAgain = false;
  const readWork = (after?: string): void => {
    if (waitingForRun() || shown.thread?.recent || (address && !shown.thread?.talk.generation)) return;
    const id = shown.open;
    if (id === null || hidden || !alive) return;
    workDue = toolWork = false;
    // A notification after an approval commits must get a *new* read.
    if (during !== null) {
      workAgain = true;
      return;
    }
    workAgain = false;
    const buffer: TraceRecord[] = [];
    const atLoss = loss;
    const run = shown.thread?.talk.run;
    const issuedHead = shown.thread?.talk;
    during = buffer;
    client.call("GET /api/v1/talks/:talk/work", { talk: id }, { signal: reads.signal, query: after ? { after } : undefined }).then(
      function accept(snapshot: TalkWork) {
        if (during !== buffer) return;
        if (shown.thread?.loading && readingNow && loss === atLoss) {
          deferred = () => accept(snapshot);
          return;
        }
        during = null;
        if (atLoss !== loss) {
          if (!workDue) readWork();
          return;
        }
        const head = shown.thread?.talk;
        if (issuedHead?.generation && (head?.epoch !== issuedHead.epoch || head?.generation !== issuedHead.generation)) {
          readWork();
          return;
        }
        if (snapshot.reason === "forbidden") return revoke(head?.chat ?? LIVE_JOBS);
        if (snapshot.unavailable || !fits(snapshot) || snapshot.gaps?.length ||
            (head?.run && snapshot.run !== head.run && !shown.thread?.stale && head.run === run) ||
            (snapshot.high !== undefined && snapshot.high !== snapshot.seq) ||
            (snapshot.run !== null && (!snapshot.generation || snapshot.generation !== head?.generation))) {
          setThread(id, t => {
            if (t.talk.run !== run && t.talk.run !== snapshot.run) return t;
            // The server can still prove a prefix when a detail has not
            // landed. Keep the newest matching observation, without actions.
            const same = snapshot.run === t.work.run && snapshot.generation === t.work.generation;
            const take = !!snapshot.run && !!snapshot.generation && snapshot.generation === t.talk.generation &&
              (snapshot.run === t.talk.run || !t.talk.run && (snapshot.ended || snapshot.run === t.talk.stoppable?.run)) &&
              fits(snapshot) && snapshot.seq > 0 && (snapshot.high === undefined || snapshot.seq <= snapshot.high) &&
              (same ? !t.work.ended && (snapshot.seq > t.work.seq || snapshot.seq === t.work.seq && !!after && !!snapshot.next &&
                snapshot.next !== after && snapshot.asOf === t.work.asOf && snapshot.high === t.work.high) : !pastRuns.has(snapshot.run));
            const kept = take ? snapshot : t.work;
            // A later, incomplete read may lack an older helper's parent
            // edge. Keep already verified stints apart from the lead.
            const retained = take && same ? t.work.agents.filter(a => a.parent &&
              !snapshot.agents.some(b => b.stint === a.stint)) : [];
            const merged = { ...kept, agents: kept.agents.concat(retained) };
            const display = fits(merged) ? merged : t.work;
            const work = { ...display, asks: display.asks.map(a => ({ ...a, approval: null })) };
            const cursor = take && display === merged && !snapshot.gaps?.length && snapshot.next;
            const moreWork = cursor ? () => {
              if (shown.thread?.work === work && shown.thread.moreWork === moreWork &&
                  shown.thread.talk.generation === work.generation && !shown.thread.stale && !during) readWork(cursor);
            } : undefined;
            return { ...t, board: undefined, work, moreWork, workProblem: moreWork ? labels.more : snapshot.reason ?? labels.unavailable };
          });
          if (workAgain) readWork();
          return;
        }
        const clockOffset = snapshot.now === undefined ? 0 : snapshot.now - Date.now();
        let work = snapshot;
        for (const record of buffer.sort((a, b) => a.seq - b.seq)) {
          if (record.run !== work.run || record.generation !== work.generation || record.seq <= work.seq) continue;
          if (record.seq !== work.seq + 1) {
            workAgain = true;
            break;
          }
          work = advanceWork(work, record);
        }
        setThread(id, (t) => {
          if (!fits(work)) return { ...t, board: undefined, workProblem: labels.more };
          if (t.work.run === work.run && t.work.generation === work.generation && t.work.seq > work.seq) return t;
          if (t.talk.run !== work.run) {
            // The thread read can report idle before the final work of the run we were showing arrives.
            // Stop can settle before the first work read. Only a signed
            // run seen here can match its late terminal projection.
            const firstFinish = opening?.projecting && opening.talk?.generation === t.talk.generation &&
              opening.talk?.epoch === t.talk.epoch && opening.lastRun === work.run;
            const finishedHere = t.talk.run === null && work.ended && (firstFinish || work.run === run && t.work.run === run);
            if (t.talk.run !== run && !finishedHere) return t;
            if (work.run !== null && pastRuns.has(work.run) && !finishedHere && work.run !== t.work.run) return t;
            if (work.run !== null && pastRuns.has(work.run) && !work.ended) return t;
          }
          if (gap?.candidate && workAgain && work.run === t.talk.run) return t;
          if (work.run !== null && !work.ended && work.run !== t.talk.run && t.talk.stoppable?.run !== work.run) {
            t = advanceRun(t, work.run);
          } else if (gap !== null && work.run === t.talk.run) {
            // Compare the cursor before folding records received since the read. Times and
            // even whole answers can be identical in two consecutive calls.
            const { before, prefix } = gap;
            const same = snapshot.run === before.run && snapshot.generation === before.generation && snapshot.seq === before.seq &&
              before.agents.some((a) => a.parent === null && a.model !== null);
            if (same && prefix !== null) t = { ...t, tail: { ...t.tail, content: (prefix + t.tail.content).slice(-LIVE_CHARS) } };
            if (!same && prefix === null && !work.ended && savedAfter === null) t = { ...t, tail: { ...NO_TAIL, incomplete: true } };
            gap = null;
          }
          if (opening?.projecting) opening = undefined;
          return { ...t, board: undefined, work, clockOffset, moreWork: undefined, workProblem: null };
        });
        if (workAgain) readWork();
        else readBoard();
      },
      (error: unknown) => {
        if (during !== buffer) return;
        during = null;
        if (atLoss !== loss) {
          if (!workDue) readWork();
          return;
        }
        if (denied(error)) return revoke(shown.thread?.talk.chat ?? LIVE_JOBS);
        setThread(id, (t) => ({ ...t, board: undefined, moreWork: undefined, workProblem: errorWords(error) }));
        if (workAgain) readWork();
      },
    );
  };

  // ---- the live socket
  // Refresh bursts share one redraw interval. Live progress and text still fold immediately.
  let timer: unknown = null;
  const listsDue = new Set<ListName>();
  let entriesDue = false, workDue = false;
  // A burst of helper operations changes the live projection on every record.
  // Reconcile with storage once per poll interval, independently of painting.
  let toolTimer: unknown = null;
  let toolEntries = false, toolWork = false;
  const cancelTools = () => {
    if (toolTimer !== null) cadence?.timers.clearTimeout(toolTimer);
    toolTimer = null;
    toolEntries = toolWork = false;
  };
  const flush = () => {
    timer = null;
    if (redraw) {
      redraw = false;
      onChange(shown);
    }
    const entries = entriesDue, work = workDue;
    entriesDue = workDue = false;
    for (const list of listsDue) readList(list, null);
    listsDue.clear();
    if (entries) readThread();
    if (work) readWork();
  };
  const heard = (events: readonly LiveEvent[], missed: boolean, channel?: string): void => {
    if (!alive || hidden) return;
    if (missed && (!channel || channel === opening?.channel)) opening = undefined;
    if (missed && (!channel || channel === chat)) picker.invalidate();
    if (missed && shell) {
      invalidate();
      listsDue.add("chat");
      listsDue.add("none");
    }
    const selected = shown.history?.row;
    if (selected && (missed || events.some(event => {
      if (channel && event.chat !== channel) return false;
      if (event.kind !== "talk" && !(event.kind === "trace" && turnsRun(event.data))) return false;
      // A chat shares its file. Threads outside chat have separate files
      // even though they all use the same live channel.
      const session = event.kind === "talk" ? event.data.talk : event.data.scope.session;
      if (session === selected.id) return true;
      return event.chat === (selected.chat ?? LIVE_JOBS) && (selected.chat !== null || !session);
    }))) leave();
    if (address && missed && shown.thread && (!channel || channel === (shown.thread.talk.chat ?? LIVE_JOBS))) {
      desk.open(null);
    }
    folding = true;
    const scope = shown.thread?.talk;
    const matches = (source: string) => !scope?.agent || source === (scope.chat ?? LIVE_JOBS);
    const relevant = !channel || matches(channel);
    let lists = missed;
    let entries = missed && relevant;
    let refresh = entries;
    const reconcile = (record: TraceRecord, parent: boolean) => {
      if (cadence && (record.event.kind === "tool_started" || record.event.kind === "tool_ended" || record.event.kind === "tool_update")) {
        toolEntries ||= parent && movesEntries(record);
        toolWork = true;
        if (toolTimer === null) toolTimer = cadence.timers.setTimeout(() => {
          toolTimer = null;
          const entries = toolEntries, work = toolWork;
          toolEntries = toolWork = false;
          if (entries && continuation && scope) {
            cancelChanges();
            setThread(scope.id, t => ({ ...t, drill: undefined }));
          }
          if (entries && !entriesDue) readThread();
          if (work && !workDue) readWork();
        }, cadence.toolMs?.() ?? PAGE_DEFAULTS.jobPollMs);
      } else {
        refresh = true;
        entries ||= turnsRun(record) || parent && movesEntries(record);
      }
    };
    if (entries && shown.thread) {
      cancelEarlier();
      separate(shown.thread, null);
    }
    for (const event of events) {
      if (channel && event.chat !== channel) continue;
      if (event.chat !== chat && event.chat !== LIVE_JOBS) continue;
      if (event.kind === "trace" && (event.data.scope.chat ?? LIVE_JOBS) !== event.chat) continue;
      if (shown.selection && event.chat === chat && (event.kind === "released" || event.kind === "history_hide" ||
          event.kind === "state" || event.kind === "talk" && event.data.talk === shown.open ||
          event.kind === "trace" && event.data.scope.session === shown.open)) picker.invalidate();
      if (opening && !opening.projecting && event.chat === opening.channel && event.kind === "trace") {
        const { scope, run, generation, path, parent, event: what } = event.data;
        const end = what.kind === "run_ended";
        const start = what.kind === "run_started" && what.run === "talk";
        if (scope.session && (!opening.talk || scope.session === opening.talk.id) &&
            scope.turn === undefined && path?.turn === undefined && !parent && run && generation && path?.epoch && (start || end)) {
          if (opening.hints.length === REPLAY_ROWS) opening.hints.shift();
          opening.hints.push({ id: scope.session, generation, epoch: path.epoch, run, ended: end, after: reading });
        }
      }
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
      if (open?.recent || (address && open?.loading && !open.talk.generation)) {
        if (piece?.say === "finish" || piece?.say === "error") entries = true;
        if (event.kind === "trace" && turnsRun(event.data)) lists = true;
        continue;
      }
      if (open !== null && piece !== null) {
        if ((piece.agent && piece.agent !== open.talk.agent) || (piece.generation && piece.generation !== open.talk.generation) ||
            (piece.epoch && piece.epoch !== open.talk.epoch) || (piece.run && piece.run !== open.talk.run)) continue;
        if (piece.say !== "thinking") setThread(open.talk.id, (t) => {
          if (piece.say === "content") {
            savedAfter = null;
            if (gap?.split) {
              // A second loss can precede both reads. Only the uninterrupted suffix
              // is safe to show; the earlier fragments still need the same cursor.
              gap.prefix = ((gap.prefix ?? "") + t.tail.content).slice(-LIVE_CHARS);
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
      if (event.kind === "state" && open?.talk.run) {
        refresh = true;
        cancelBoard();
        if (open.board || open.work.asks.some(a => a.approval)) setThread(open.talk.id, t => ({ ...t, board: undefined,
          work: { ...t.work, asks: t.work.asks.map(a => ({ ...a, approval: null })) } }));
      }
      const record = event.kind === "trace" && event.data.scope.session === open?.talk.id ? event.data : talkRecord(event);
      if (record === null) continue;
      if (turnsRun(record)) {
        if (shown.history?.row.chat === null && event.chat === LIVE_JOBS) {
          // An independent thread changed. Offer the newest list without
          // replacing the selected window while the owner reads it.
          const { lists } = shown;
          if (!lists.none.displaced) publish({ ...shown, lists: { ...lists, none: { ...lists.none, displaced: true } } });
        } else lists = true;
      }
      if (open !== null && record.scope.session === open.talk.id) {
        if (waitingForRun()) {
          // Never promote a socket identity to the signed head or fill work
          // from it. A call can start after an initial idle detail returned.
          if (turnsRun(record) || movesEntries(record) || (!record.parent && record.event.kind === "call_started")) entries = true;
          continue;
        }
        if (record.scope.turn || record.generation && record.generation !== open.talk.generation ||
            record.path && record.path.epoch !== open.talk.epoch) {
          entries = refresh = true;
          continue;
        }
        // Unpositioned local trace records invalidate reads only. A
        // helper's traffic never enters the lead's message stream.
        if (!record.generation || record.agent?.parent && record.agent.parent !== record.parent?.agent) {
          reconcile(record, !record.parent && !record.agent?.parent);
          continue;
        }
        if (movesEntries(record) || turnsRun(record) || open.board) reconcile(record, record.parent === undefined);
        // Keep at most one projection page of replay. Overflow requires a newer snapshot.
        const first = opening?.projecting && record.run === open.talk.run;
        if (during && (first || record.seq > open.work.seq && record.run === open.work.run)) {
          if (during.length < REPLAY_ROWS) during.push(record);
          else workAgain = true;
          // No predecessor yet. Replay only against the checked work cursor.
          if (first) continue;
        }
        let work = open.work;
        if (record.run !== open.talk.run) {
          if (pastRuns.has(record.run)) continue;
          if (gap !== null && gap.candidate?.run === record.run) {
            if (record.seq > gap.candidate.seq + 1 || !fits(gap.candidate)) gap.candidate = null;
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
              separate(open, { ...advanceWork(emptyWork(record.run), record), generation: record.generation });
              continue;
            }
            setThread(open.talk.id, (t) => advanceRun(t, record.run));
          } else if (record.run !== work.run) continue;
        }
        if (record.run !== work.run) {
          work = { ...emptyWork(record.run), generation: record.generation };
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
        if (work.unavailable || work.gaps?.length) {
          refresh = true;
          continue;
        }
        const next = advanceWork(work, record);
        if (!fits(next)) {
          if (!open.workProblem) setThread(open.talk.id, t => ({ ...t, board: undefined, workProblem: labels.more }));
          refresh = true;
        } else if (next !== open.work) setThread(open.talk.id, (t) => ({ ...t, board: undefined, work: next }));
      }
    }
    if (lists) {
      if (!channel || channel === chat) listsDue.add("chat");
      if (!channel || channel === LIVE_JOBS) listsDue.add("none");
    }
    if (entries && continuation && scope) {
      cancelChanges();
      setThread(scope.id, (t) => ({ ...t, drill: undefined }));
    }
    folding = false;
    entriesDue ||= entries;
    workDue ||= refresh;
    if (!cadence) flush();
    else if (timer === null && (listsDue.size || entriesDue || workDue || redraw)) timer = cadence.timers.setTimeout(flush, cadence.redrawMs());
  };

  const cancelReads = () => {
    cancelTools();
    pending = [];
    cancelChanges();
    cancelEarlier();
    cancelBoard();
    cancelPart();
    deferred = undefined;
    health?.abort();
    health = undefined;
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
    opening = undefined;
    if (!shown.sending && !shown.thread?.busy.length) return;
    const selected = sendingRecord;
    sendingRecord = false;
    const uncertain = "The connection changed. Check the thread before trying again.";
    publish({
      ...shown, sending: false, sendProblem: shown.sending && !selected ? uncertain : shown.sendProblem,
      selection: selected ? { kind: "problem", reason: "uncertain" } : shown.selection,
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
            cancelReads();
            if (!address) readHealth();
          }
          if (startingOn === null ? relevant : startingOn === channel) interruptWrites();
          const name = channel === LIVE_JOBS ? "none" : "chat";
          listing.get(name)?.abort();
          listing.delete(name);
          dirty.delete(name);
          heard([], true, channel);
        },
        refused: () => { if (mine === subscription) revoke(channel); },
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
    redraw = false;
    cancelLists();
    cancelReads();
  };
  const visibility = () => {
    if (hidden === page.hidden) return;
    hidden = page.hidden;
    if (hidden) {
      invalidate();
      pause();
      interruptWrites();
    } else {
      follow();
      if (!address) readHealth();
      heard([], true);
    }
  };

  // A late acknowledgement belongs only to the opening that issued the command.
  const finish = <T>(answer: Promise<T>, accepted: (reply: T) => void, failed: (error: unknown) => void) => {
    const { signal } = writes;
    void answer.then(
      (reply) => { if (!signal.aborted) accepted(reply); },
      (error: unknown) => { if (!signal.aborted) failed(error); },
    );
  };

  // Each completion removes just its own key, even after other controls have settled.
  const begin = (id: string, key: string | number, keys: (string | number)[] = [key]) => {
    setThread(id, (t) => ({ ...t, busy: [...t.busy, ...keys], said: typeof key === "number" ? t.said : null }));
    return (update: (thread: ThreadShown) => Partial<ThreadShown>) =>
      setThread(id, (t) => ({ ...t, ...update(t), busy: t.busy.filter((action) => !keys.includes(action)) }));
  };

  // A user refresh or settled command also recovers a missed start.
  const refreshThread = () => {
    if (opening?.talk) opening.projecting = true;
    readThread();
    readWork();
  };
  const controls = commands(client, () => shown.thread, setThread, refreshThread);
  const expire = (t: ThreadShown, reason: string) => {
    separate(t, null);
    setThread(t.talk.id, current => ({ ...current, before: null, problem: reason }));
  };
  const readFailure = (t: ThreadShown, error: unknown) => {
    if (denied(error)) revoke(t.talk.chat ?? LIVE_JOBS);
    else if (error instanceof RpeError && [409, 410].includes(error.status)) expire(t, labels.expired);
    else return false;
    return true;
  };
  let expiry: unknown;
  const changedSession = () => {
    if (!shell) return;
    if (sendingRecord) interruptWrites();
    cancelLists();
    invalidate();
    shell.timers.clearTimeout(expiry);
    const session = shell.webSession?.get();
    if (!session || session.ends <= now()) {
      if (opening) desk.open(null);
      return;
    }
    expiry = shell.timers.setTimeout(changedSession, Math.min(2147483647, session.ends - now()));
    if (eligible()) readLists();
  };
  const clearOnLoss = () => {
    cancelLists();
    invalidate();
    if (shown.open || startingOn !== null) desk.open(null);
  };
  const cleanup: (() => void)[] = [];
  const desk: Desk = {
    leave,
    address(id) {
      leave();
      address = id;
      const listed = [...shown.lists.chat.items, ...shown.lists.none.items].find(t => t.id === id);
      desk.open(listed && !("kind" in listed) ? id : null);
    },
    choose(row) {
      if (!located(row)) return;
      address = null;
      desk.open(null);
      leave();
      publish({ ...shown, history: { row, position: 0, custody: false, loading: false } });
    },
    custody(row, kept) {
      const history = shown.history;
      if (history?.row !== row || !located(row) || !eligible() || !seals.has(row)) return;
      if (!kept && (history.loading || history.result)) return leave();
      publish({ ...shown, history: { ...history, custody: kept } });
    },
    position(row, at) {
      const h = shown.history;
      if (h?.row === row && h.result?.kind === "unverified" && eligible() && h.result.exchanges[at])
        publish({ ...shown, history: { ...h, position: at } });
    },
    inspect(row) {
      const history = shown.history;
      const selection = seals.get(row);
      if (!history?.custody || history.row !== row || history.result || inspection ||
          !selection || !eligible() || !located(row)) return;
      const mine = inspection = new AbortController();
      publish({ ...shown, history: { ...history, loading: true } });
      const finish = (result: Inspection) => {
        if (inspection !== mine || mine.signal.aborted) return;
        inspection = undefined;
        if (shown.history?.row !== row || !eligible() || !located(row)) return leave();
        publish({ ...shown, history: { row, position: 0, custody: true, result, loading: false } });
      };
      client.call("POST /api/v1/talks/:talk/earlier", { talk: row.id }, {
        body: { chat: row.chat, selection, custody: true }, singleAttempt: true, signal: mine.signal,
      }).then(result => finish(result?.kind === "unverified" && Array.isArray(result.exchanges) && result.exchanges.length &&
        result.exchanges.every(pair => pair && typeof pair.question === "string" && typeof pair.answer === "string")
        ? result : { kind: "unavailable" }), () => finish({ kind: "unavailable" }));
    },
    refresh() {
      if (!alive || hidden) return;
      leave();
      refreshThread();
      readHealth();
      readLists();
    },
    check(op) {
      if (alive && !hidden) controls.check(op, writes.signal);
    },
    newest(list) { leave(); readList(list, null); },
    dismiss() {
      cancelPart();
      if (shown.open) setThread(shown.open, t => ({ ...t, part: undefined }));
    },
    range(source, field, next) {
      const t = shown.thread;
      const to = source.sizes?.[field];
      if (!alive || hidden || !t || t.stale || t.problem || !t.entries.includes(source) ||
          !source.revision || !t.pageGeneration || !t.talk.epoch || !to || !Number.isSafeInteger(to) || to < 1 ||
          (source.kind === "tool" ? field === "text" : field !== "text")) return;
      const prior = t.part;
      if (next && (prior?.source !== source || prior.field !== field || !prior.value?.next || !prior.value.cursor)) return;
      const from = next ? prior!.value!.next! : 0;
      const query = { field, revision: source.revision, generation: t.pageGeneration, epoch: t.talk.epoch,
        from, to, ...(next ? { after: prior!.value!.cursor } : {}) };
      cancelPart();
      const mine = rangeRequest = new AbortController();
      const talk = t.talk.id;
      setThread(talk, t => ({ ...t, part: { source, field, loading: true } }));
      const finish = (value?: Part, problem?: string) => {
        if (mine !== rangeRequest) return;
        rangeRequest = undefined;
        setThread(talk, current => current.part?.source === source && current.entries.includes(source) ?
          { ...current, part: { source, field, value, problem, loading: false } } : current);
      };
      client.call("GET /api/v1/talks/:talk/entries/:entry/range", { talk, entry: source.id }, { query, signal: mine.signal }).then(
        part => {
          if (rangeRequest !== mine) return;
          if (part.unavailable === "forbidden") return revoke(t.talk.chat ?? LIVE_JOBS);
          if (part.unavailable === "expired") return expire(t, labels.expired);
          if (!complete(part, query)) return finish(undefined, labels.missing);
          finish(part);
        },
        error => { if (mine === rangeRequest && !readFailure(t, error)) finish(undefined, labels.missing); },
      );
    },
    open(id) {
      leave();
      // Both the new-thread form and the list have no id. Leaving that form
      // dismisses its outstanding callback without discarding the draft.
      if (!id || opening?.talk?.id !== id) opening = undefined;
      if (!alive || (id === shown.open && startingOn === null)) return;
      startingOn = null;
      sendingRecord = false;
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
      if (known && "kind" in known) {
        publish({ ...shown, open: null, thread: null, sending: false, sendProblem: null });
        return;
      }
      const talk: TalkShown = known ?? { id, chat: null, agent: "", opened: 0, last: 0, state: "open", run: null, first: "" };
      if (opening?.talk && (!sameThread(opening.talk, talk) || opening.talk.generation !== talk.generation ||
          opening.talk.epoch !== talk.epoch)) opening = undefined;
      // Until a live parent call starts, a first fragment may be missing its prefix.
      publish({ ...shown, sending: false, open: id, sendProblem: null, thread: { talk, entries: [], before: null, loading: true, problem: null, tail: { ...NO_TAIL, incomplete: true }, work: emptyWork(talk.run), clockOffset: 0, workProblem: null, undone: {}, busy: [], said: null } });
      readThread();
      readWork();
      if (!address || talk.generation) readHealth();
    },
    earlier() {
      const thread = shown.thread;
      if (!alive || hidden || readingNow || entriesDue || earlier || !thread?.before || !thread.limit || thread.stale || thread.problem) return;
      const { id, run } = thread.talk;
      const before = thread.before;
      const mine = new AbortController();
      earlier = mine;
      const current = () => {
        if (earlier !== mine) return false;
        earlier = null;
        return shown.thread?.talk.run === run && shown.thread.before === before;
      };
      const query = { after: before, limit: thread.limit };
      client.call("GET /api/v1/talks/:talk", { talk: id }, { query, signal: mine.signal }).then(
        (read: Page) => {
          if (!current()) return;
          if (read.unavailable === "forbidden") return revoke(thread.talk.chat ?? LIVE_JOBS);
          if (thread.recent && recent(thread, read, query.limit) && sameThread(thread.talk, read.talk) &&
              read.before !== before && shown.thread?.recent) {
            setThread(id, t => {
              const known = new Set(t.entries.map(e => e.id));
              const entries = [...read.entries.filter(e => !known.has(e.id)), ...t.entries];
              return { ...t, entries: entries.slice(0, rows()), displaced: t.displaced || entries.length > rows(), before: read.before };
            });
            return;
          }
          if (!samePage(thread, read) || !usable(read, query.limit) || read.next === before ||
              !shown.thread || !samePage(shown.thread, read)) return expire(thread, labels.expired);
          cancelChanges();
          cancelPart();
          setThread(id, t => {
            const known = new Set(t.entries.map(entry => entry.id));
            const entries = [...entriesOf(read.entries.filter(e => !known.has(e.id)), before, t.entries), ...t.entries];
            return { ...t, entries: entries.slice(0, rows()), displaced: t.displaced || entries.length > rows(),
              before: read.next ?? null, drill: undefined, part: undefined };
          });
        },
        (error: unknown) => {
          if (current() && !readFailure(thread, error)) setThread(id, t => ({ ...t, said: errorWords(error) }));
        },
      );
    },
    more(list) {
      leave();
      const next = shown.lists[list].next;
      if (next !== null) readList(list, next);
    },
    start(message, inChat, opened) {
      if (shown.history || !alive || hidden || shown.sending) return;
      startingOn = inChat && chat !== null ? chat : LIVE_JOBS;
      opening = client.follow ? { channel: startingOn, hints: [] } : undefined;
      publish({ ...shown, sending: true, sendProblem: null });
      finish(client.call("POST /api/v1/talks", {}, { signal: writes.signal, singleAttempt: true, body: { chat: inChat ? chat : null, message } }),
        (reply) => {
          startingOn = null;
          if (opening && reply.talk.generation && reply.talk.epoch && (reply.talk.chat ?? LIVE_JOBS) === opening.channel)
            opening.talk = reply.talk;
          else opening = undefined;
          publish({ ...shown, sending: false });
          standing(reply.talk);
          opened(reply.talk.id);
        },
        (error: unknown) => {
          startingOn = null;
          opening = undefined;
          failed(error);
          publish({ ...shown, sending: false, sendProblem: errorWords(error) });
        },
      );
    },
    record(action, before) {
      if (!alive || hidden || action !== "cancel" && opening) return;
      picker.act(action, before);
    },
    changedDraft() {
      if (shown.selection?.kind === "attached" || shown.selection?.kind === "checking") picker.invalidate();
    },
    say(message, sent, selection) {
      const thread = shown.thread;
      if (!alive || hidden || shown.sending || thread === null || thread.problem || thread.stale || thread.loading) return;
      const id = thread.talk.id;
      if (shown.selection !== selection) return;
      const working = !thread.recent && atWork(thread.talk);
      const send = (correction?: { id: string; rev: string }) => {
        sendingRecord = !!correction;
        publish({ ...shown, selection: undefined, sending: true, sendProblem: null });
        finish(client.call("POST /api/v1/talks/:talk/messages", { talk: id }, {
          signal: writes.signal, singleAttempt: true, body: correction ? { message, correction } : { message },
        }),
          (reply) => {
            sendingRecord = false;
            publish({ ...shown, sending: false });
            sent();
            setThread(id, (t) => ({ ...t, said: working ? "Sent while it works: it joins the work going on, as the setting talk.whileBusy says." : null }));
            if (!thread.recent && shown.thread?.talk === thread.talk && sameThread(thread.talk, reply.talk)) standing(reply.talk);
            readThread();
          },
          (error: unknown) => {
            sendingRecord = false;
            if (correction) {
              const refused = error instanceof RpeError && [400, 401, 403, 404, 409, 410, 422].includes(error.status);
              publish({ ...shown, sending: false, selection: { kind: "problem", reason: refused ? "unavailable" : "uncertain" } });
              return;
            }
            failed(error);
            publish({ ...shown, sending: false, sendProblem: errorWords(error) });
          },
        );
      };
      if (selection) void picker.check(selection, send);
      else send();
    },
    stop(observed) {
      const t = shown.thread;
      const target = t && stopTarget(t);
      if (!alive || hidden || !t || !target || (observed && target !== observed)) return;
      const { signal } = writes;
      controls.issue(t, "stop", "stopTalk", t.talk.id, target, signal, async ({ op }) => {
        const { run, generation, rev, epoch } = target;
        const r = await client.call("POST /api/v1/talks/:talk/stop", { talk: t.talk.id },
          { query: { run, generation, rev, epoch, op }, signal, singleAttempt: true });
        const head: TalkShown = r.talk;
        if (r.op !== op || !sameThread(t.talk, head) || head.generation !== target.generation ||
            head.epoch !== target.epoch || head.rev !== target.rev) return;
        if (r.receipt?.state === r.state && (r.state === "effective") === r.stopped) return r.receipt;
      });
    },
    close() {
      const thread = shown.thread;
      if (!alive || hidden || thread === null || thread.problem || thread.stale || thread.loading || thread.busy.includes("close")) return;
      const id = thread.talk.id;
      if (!thread.recent) {
        const { generation, epoch, rev } = thread.talk;
        if (!generation || !epoch || !rev || !thread.pageGeneration) return;
        const { signal } = writes;
        controls.issue(thread, "close", "closeTalk", id, { generation, epoch, rev }, signal, async ({ op }) => {
          const result = await client.call("POST /api/v1/talks/:talk/close", { talk: id },
            { signal, singleAttempt: true, query: { generation, epoch, rev, op } });
          if (sameThread(thread.talk, result.talk)) return result.receipt;
        });
        return;
      }
      const done = begin(id, "close");
      finish(client.call("POST /api/v1/talks/:talk/close", { talk: id }, { signal: writes.signal, singleAttempt: true }),
        (reply) => {
          done(() => ({ said: "Closed. It stays listed, and a message opens it again." }));
          if (shown.thread?.talk === thread.talk && sameThread(thread.talk, reply.talk)) standing(reply.talk);
          readThread();
        },
        (error: unknown) => done(() => ({ said: errorWords(error) })),
      );
    },
    changes(page, back) {
      const thread = shown.thread;
      if (!thread) return;
      const source = sourceOf(thread, page);
      if (!source) return;
      const { id, run, chat } = thread.talk;
      if (back && thread.drill?.page === page) {
        cancelChanges();
        setThread(id, (t) => ({ ...t, drill: undefined }));
        return;
      }
      const after = page.changeNext;
      if (back || continuation || (after === undefined && page.changeState !== "pending")) return;
      const before = beforeOf.get(source);
      const mine = new AbortController();
      continuation = mine;
      const drill = { source, page, loading: true };
      setThread(id, (t) => ({ ...t, drill }));
      const settle = (next: Tool, problem?: string) => {
        if (mine !== continuation) return;
        continuation = undefined;
        setThread(id, (t) => {
          if (t.drill !== drill || t.talk.run !== run || t.talk.chat !== chat || !sourceOf(t, page)) return { ...t, drill: undefined };
          return { ...t, drill: { source, page: next, loading: false, problem } };
        });
      };
      client.call("GET /api/v1/talks/:talk", { talk: id }, { signal: mine.signal, query: {
        changeEntry: source.id, limit: thread.limit, ...(before ? { after: before } : {}), ...(after === undefined ? {} : { changeAfter: after }),
      } }).then((read: Page) => {
        if (mine.signal.aborted) return;
        if (read.unavailable === "forbidden") return revoke(thread.talk.chat ?? LIVE_JOBS);
        const matches = read.entries.filter((e) => e.id === source.id);
        const next = matches[0];
        if (!samePage(thread, read) || !usable(read, thread.limit!) || next?.revision !== source.revision ||
            read.talk.state !== "open" || matches.length !== 1 || next?.kind !== "tool" || next.at !== source.at ||
            next.call !== source.call || next.tool !== source.tool || next.agent.id !== source.agent.id ||
            !Array.isArray(next.changes) || (after !== undefined && (next.changeNext === after || next.changes.includes(after)))) {
          settle(page, "Changes unavailable. Refresh the thread.");
          return;
        }
        // Never retain another copy of the answer or replace adjacent calls.
        const { changes, worded, undone, changeState, changeNext } = next;
        if (changeState === "pending") return settle(page, "Changes pending. Try again.");
        settle(projected({ ...source, changes, worded, undone, changeState, changeNext }));
      }, (error: unknown) => { if (!mine.signal.aborted && !readFailure(thread, error)) settle(page, errorWords(error)); });
    },
    undo(change, page) {
      const thread = shown.thread;
      if (!thread || !sourceOf(thread, page) || page.changeState || thread.undone[change] ||
          (thread.drill?.page === page && (thread.drill.loading || thread.drill.problem))) return;
      const row = changeRows(page).find((r) => r.change === change);
      if (!row || row.undone || row.ids.length !== row.size || row.ids.some((n) => thread.busy.includes(n))) return;
      const id = thread.talk.id;
      const done = begin(id, change, row.ids);
      const report = (words: string) => {
        // A read already in flight predates this outcome. Fence it and keep
        // the target locked until a fresh projection replaces the row.
        revision++;
        cancelChanges();
        done((t) => {
          const same = sourceOf(t, page) && t.talk.run === thread.talk.run;
          const outcome = new WeakMap<Tool, string>();
          if (same) outcome.set(page, words);
          const undone = { ...t.undone, [change]: outcome };
          return { undone, drill: t.drill?.loading ? undefined : t.drill };
        });
        readThread();
      };
      finish(client.call("POST /api/v1/talks/:talk/changes/:change/undo", { talk: id, change: String(change) }, { signal: writes.signal, singleAttempt: true }),
        (reply) => {
          const complete = Array.isArray(reply?.recorded) && reply.recorded.length === row.size &&
            reply.recorded.every((v) => typeof v === "string" && v.length > 0) && new Set(reply.recorded).size === row.size &&
            Array.isArray(reply.left) && !reply.left.length && Array.isArray(reply.leftWords) && !reply.leftWords.length;
          report(complete ? `Undone: ${row.size === 1 ? "1 change was" : `${row.size} changes were`} recorded to reverse it.`
            : `Undo not confirmed. ${Array.isArray(reply?.leftWords) ? reply.leftWords.join(" ") : ""}`);
        },
        (error: unknown) => report(`Undo not confirmed. ${errorWords(error)}`),
      );
    },
    answer(approval, go, observed) {
      const t = shown.thread;
      if (!alive || hidden || !t || !t.talk.chat || !t.talk.run || !t.talk.generation || !t.talk.epoch) return;
      const ask = observed ?? t.work.asks.find(a => a.approval === approval);
      const rev = ask && (ask.rev ?? t.board?.approvals?.get(ask));
      if (!ask || !rev || approvalOf(t, ask) !== approval) return;
      const { chat, run, generation, epoch } = t.talk;
      const { signal } = writes;
      controls.issue(t, `approval:${approval}`, "approval", approval,
        { run, generation, epoch, rev }, signal, async press => {
          const body = { go, press };
          const r: { state: string; receipt?: Receipt } = await client.call("POST /api/v1/chats/:chat/approvals/:approval/answer",
            { chat, approval }, { signal, singleAttempt: true, body });
          return r.receipt;
        }, go);
    },
    respond(question, text) {
      const t = shown.thread;
      if (!alive || hidden || !t || !t.talk.run || !t.talk.generation || !t.talk.epoch || !canAnswer(t, question)) return;
      const { run, generation, epoch } = t.talk;
      const { signal } = writes;
      controls.issue(t, `answer:${question.id}`, "answer", question.id,
        { run, generation, epoch, rev: question.rev }, signal, async press =>
          (await client.call("POST /api/v1/runs/:run/agents/:agent/answer", { run, agent: question.agent.id },
            { signal, singleAttempt: true, body: { press, question: question.id, call: question.call, text } })).receipt);
    },
    heard,
    dispose() {
      alive = false;
      picker.clear();
      opening = undefined;
      inspection?.abort();
      seals = new WeakMap();
      for (const off of cleanup) off();
      writes.abort();
      page?.removeEventListener("visibilitychange", visibility);
      pause();
    },
  };
  page?.addEventListener("visibilitychange", visibility);
  if (shell) {
    cleanup.push(shell.route.subscribe(leave), shell.client.state.subscribe(s => {
      if (s.phase !== "direct" && s.phase !== "relay") clearOnLoss();
      else if (!hidden) readLists();
    }));
    if (shell.webSession) {
      cleanup.push(shell.webSession.subscribe(changedSession), () => shell.timers.clearTimeout(expiry));
      const session = shell.webSession.get();
      if (session && session.ends > now())
        expiry = shell.timers.setTimeout(changedSession, Math.min(2147483647, session.ends - now()));
    }
  }
  if (!hidden) {
    follow();
    readLists();
  }
  return desk;
}
