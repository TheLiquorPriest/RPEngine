// A chat's turns, and one turn (plan §14, Turn): its timings and token counts, each of its runs by its
// own id (a continue runs a turn again) and what each sent to the chat, its
// intent record, the trace of each run, what each agent's first call was sent, and the turn's folder,
// each file opened on demand; kept up to date while it runs. The Turn page is a list of sections
// (`TURN_SECTIONS`): what later lanes add (the prompt by slice, the changes in each lane, perceptions)
// are sections of their own in that list. Both pages offer Settle
// now on the newest turn. A revision’s attempt is named in the list as a revision of the
// turn it revises, with what he asked and what came of it (`revision.tsx`).

import { useEffect, useRef, useState } from "preact/hooks";
import type { CarriedTurnsReply, ImprovisedActionAsk, RevisionShown, SettleReply, StageTurn, TurnLiveState, TurnLoreRow, TurnReply, TurnRow, TurnUseReply, Usage } from "../../../shared/api";
import type { RealitiesHeld } from "../../../shared/state-view";
import { useApp, useNow } from "../../app";
import { replyOf, type RpeClient, RpeError } from "../../client";
import { Badge, Banner, Button, Empty, PageHeader, Section } from "../../../frontend/components";
import { type RunNode } from "../../live/types";
import { onChatChange } from "../../live/chat-refresh";
import { type NoticeLines, useNoticeLines } from "../../notice-words";
import { answeringRun, statusWords, TURN_KIND_WORDS, whyEnded } from "../../live/turn-words";
import { WaitStatusList } from "../../wait-view";
import { GONE_ON_WORDS } from "./parts";
import { useUiSetting } from "../../ui-settings";
import { addUsage } from "../../live/types";
import { counted, duration, errorWords, num, tokenWords, usageCostWords, when } from "../../words";
import type { PageEntry } from "../../page-entry";
import { type JobsReader, type JobsShown, JobsView, NO_JOBS, readJobs } from "../jobs";
import { useRead } from "../../reading";
import { HaltedOffer, type HaltedOfferProps } from "../../halted";
import { readFolder } from "./folder";
import { laterWords, LaterRuns } from "./later";
import { LEDGER_HEADINGS, LedgerTurnView, type LedgerTurnViewProps, pieceMetricsWords, pieceStateWords, type PieceTraceState, waitingOnSummary } from "./ledger-view";
import { type ReviewShown } from "./review";
import { readRevisions, RevisionBadge, RevisionReport, revisionTitle } from "./revision";
import { CarriedRecord, ENGINE_WORDS } from "./sections/carried";
import { MARK_BADGES, markWords } from "./sections/marks";
import { TURN_SECTIONS } from "./sections/list";
import { type FolderShown, NO_FOLDER, type RequestShown, type TurnParts, type TurnSection } from "./types";

export { LEDGER_HEADINGS, LedgerTurnView, NO_FOLDER, pieceMetricsWords, pieceStateWords, readFolder, TURN_SECTIONS, waitingOnSummary };
export type { FolderShown, OpenShown, RequestShown, TurnParts, TurnSection } from "./types";
export type { LedgerTurnViewProps, PieceTraceState };

/** A turn the migration carried, as the carried route lists it. */
export type CarriedRow = CarriedTurnsReply["turns"][number];

/** What the migration kept of one carried turn, in a line: the engine that played it, why no turn was played, how many lines say something against it. */
export function carriedWords(row: CarriedRow): string {
  const engine = row.engine === null ? "engine not read" : ENGINE_WORDS[row.engine];
  return `carried from the previous build, played by ${engine}${row.unplayed === null ? "" : `; no turn was played: ${row.unplayed}`}${row.departures === 0 ? "" : `; ${counted(row.departures, "line")} say something against its turn`}`;
}

/** The setting that has RPE take away the empty reply a failed or stopped turn left (`lumiverse.reply.removeEmpty`, the door's settings). */
const REMOVE_EMPTY_SETTING = "lumiverse.reply.removeEmpty";

/** What a turn is, in words: the kind of the run that made it, "continued" where a continue joined its reply (plan §10.10: the same turn, extended), and "gone on with" where a Resume went on with it after it stopped. */
export function turnKindWords(turn: { kind: TurnRow["kind"]; runs: readonly { kind: TurnRow["kind"] }[] }): string {
  const continued = turn.kind !== "continue" && turn.runs.some((run) => run.kind === "continue");
  const resumed = turn.kind !== "resume" && turn.runs.some((run) => run.kind === "resume");
  return `${turn.kind === "resume" ? GONE_ON_WORDS : TURN_KIND_WORDS[turn.kind]}${continued ? ", continued" : ""}${resumed ? `, ${GONE_ON_WORDS.toLowerCase()}` : ""}`;
}

/**
 * What the kept rows of a turn's own runs' calls weigh, said after tokens; nothing where no row is kept. The figure is of every
 * run of the turn: after one run's own tokens (`ofAll` false) it says so.
 */
export function weighsWords(turn: Pick<TurnRow, "weighted">, ofAll = true): string {
  return turn.weighted === null ? "" : ` · ${num(turn.weighted.runs)} weighted tokens${ofAll ? "" : " across all runs"}`;
}

/**
 * The jobs a turn's runs started, in one line beside the turn's own: how many, how many have not ended, what RPH counted for them
 * together, and what the kept rows of their calls weigh. A job has its own use: none of this is in the turn's figures. Null for a turn
 * that started none.
 */
export function jobsWords(turn: Pick<TurnRow, "jobs" | "weighted">): string | null {
  const { jobs, weighted } = turn;
  if (jobs.length === 0) return null;
  let all: Usage = { calls: 0, input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };
  for (const job of jobs) all = addUsage(all, job.usage);
  const going = jobs.filter((job) => job.ended === undefined).length;
  const weighed = weighted === null ? [] : jobs.flatMap((job) => weighted.jobs[job.id] ?? []);
  const weighs = weighed.length === 0 ? "" : ` · ${num(weighed.reduce((sum, each) => sum + each, 0))} weighted tokens`;
  const money = all.calls > 0 || all.cost !== undefined ? ` · ${usageCostWords(all)}` : "";
  return `${jobs.length === 1 ? "The job" : `The ${num(jobs.length)} jobs`} it started${going === 0 ? "" : `, ${going === jobs.length ? "not ended yet" : `${num(going)} not ended yet`}`}: ${counted(all.calls, "call")} · ${tokenWords(all)}${weighs}${money}`;
}

function TurnLine(props: { turn: TurnRow; carried?: CarriedRow | undefined; revision?: RevisionShown | undefined; onOpen: () => void }) {
  const { turn, revision } = props;
  // What became of its reply is the run that answered's; a later run (Settle now) is said beside it in its own words, with its own time and spend, and the turn's total is said as one. What the turn is, is its own.
  const answering = answeringRun(turn.runs);
  const head = answering ?? turn.runs.at(-1);
  const kind = head?.kind ?? turn.kind;
  const status = statusWords(kind, head?.status ?? turn.status, (head?.timings.released ?? turn.timings.released) !== null);
  const own = head?.usage ?? turn.usage;
  const end = (head?.timings ?? turn.timings).ended ?? (head?.timings ?? turn.timings).released;
  const later = answering === undefined ? [] : turn.runs.filter((r) => r.nth > answering.nth);
  const jobs = jobsWords(turn);
  return (
    <li class="lre-listrow">
      <button type="button" class="lre-listrow-hit" onClick={props.onOpen} data-turn={turn.id}>
        <span class="lre-listrow-content">
          <span class="lre-listrow-text">
            <span class="lre-listrow-title">
              {revision === undefined ? turnKindWords(turn) : revisionTitle(revision)} · {when(turn.timings.received)}
            </span>
            <span class="lre-listrow-sub lre-num">
              {end === null ? "" : `${duration(end - turn.timings.received)} · `}
              {counted(own.calls, "call")} · {tokenWords(own)}
              {later.length === 0 ? weighsWords(turn, turn.runs.length <= 1) : ""}
              {own.calls > 0 || own.cost !== undefined ? ` · ${usageCostWords(own, { preBuild: head?.preBuildUsage ?? turn.preBuildUsage })}` : ""}
            </span>
            {later.map((run) => (
              <span key={run.nth} class="lre-listrow-sub lre-num" data-later-run={run.nth}>
                {laterWords(run)}
              </span>
            ))}
            {later.length === 0 ? null : (
              <span class="lre-listrow-sub lre-num" data-turn-total>
                {`In all, every run: ${counted(turn.usage.calls, "call")} · ${tokenWords(turn.usage)}${weighsWords(turn)}${turn.usage.calls > 0 || turn.usage.cost !== undefined ? ` · ${usageCostWords(turn.usage, { preBuild: turn.preBuildUsage })}` : ""}`}
              </span>
            )}
            {jobs === null ? null : (
              <span class="lre-listrow-sub lre-num" data-turn-jobs={turn.jobs.length}>
                {jobs}
              </span>
            )}
            {props.carried === undefined ? null : <span class="lre-listrow-sub" data-carried-line>{carriedWords(props.carried)}</span>}
          </span>
          <span class="lre-inline">
            {props.carried === undefined ? null : <Badge title={carriedWords(props.carried)}>carried</Badge>}
            {turn.onPath ? null : <Badge>off the path</Badge>}
            {[...new Map(turn.marks.map((mark) => [mark.kind, mark])).values()].map((mark) => (
              <Badge key={mark.kind} title={markWords(mark)}>
                {MARK_BADGES[mark.kind]}
              </Badge>
            ))}
            {revision === undefined ? null : <RevisionBadge revision={revision} />}
            <Badge tone={status.tone}>{status.words}</Badge>
          </span>
        </span>
      </button>
      {revision === undefined ? null : <RevisionReport revision={revision} />}
    </li>
  );
}

/** What an old engine recorded on a carried turn, read when it is opened. */
function CarriedBody(props: { chat: string; turn: string }) {
  const app = useApp();
  const { chat, turn } = props;
  const read = useRead(() => app.client.call("GET /api/v1/chats/:chat/turns/:turn/carried", { chat, turn }).then(replyOf), [chat, turn]);
  if (read.problem !== null) return <p class="rpe-line">{read.problem}</p>;
  return read.value === null ? <p class="lre-muted rpe-line">Reading the old record…</p> : <CarriedRecord carried={read.value} />;
}

/** A turn the migration carried that the chat's list of runs does not hold: the engine that played it and why no turn was played; opened, what the old record kept of it. */
function CarriedLine(props: { chat: string; row: CarriedRow }) {
  const { row } = props;
  const [open, setOpen] = useState(false);
  return (
    <li class="lre-listrow">
      <button type="button" class="lre-listrow-hit" onClick={() => setOpen(!open)} data-carried-turn={row.turn} aria-expanded={open}>
        <span class="lre-listrow-content">
          <span class="lre-listrow-text">
            <span class="lre-listrow-title">Message {row.message}, swipe {row.swipe + 1}</span>
            <span class="lre-listrow-sub">
              {carriedWords(row)} · {counted(row.texts, "text")} kept
            </span>
          </span>
          <Badge>carried</Badge>
        </span>
      </button>
      {open ? <CarriedBody chat={props.chat} turn={row.turn} /> : null}
    </li>
  );
}

/** Settle now as a page holds it: a request out, the run it began, or RPE's refusal in its own words. */
export interface SettleShown {
  busy: boolean;
  started: SettleReply | null;
  problem: string | null;
}

export const NO_SETTLE: SettleShown = { busy: false, started: null, problem: null };

/** Asks RPE to settle the newest turn of the chat's path now; `onChange` hears the request go out and what came of it. */
export function settleNow(client: Pick<RpeClient, "call">, chat: string, onChange: (shown: SettleShown) => void): void {
  onChange({ busy: true, started: null, problem: null });
  client.call("POST /api/v1/chats/:chat/settle", { chat }).then(
    (started) => onChange({ busy: false, started, problem: null }),
    (error: unknown) => onChange({ busy: false, started: null, problem: errorWords(error) }),
  );
}

/** The newest turn on the chat's path, the one Settle now settles, read at once; null where the chat has no turn of its own on its path. */
export async function newestOnPath(client: Pick<RpeClient, "call">, chat: string): Promise<Pick<TurnRow, "id" | "status"> | null> {
  try {
    const turn = replyOf(await client.call("GET /api/v1/chats/:chat/newest", { chat }, { query: { trace: "none" } }));
    return { id: turn.id, status: turn.status };
  } catch (error) {
    if (error instanceof RpeError && error.status === 404) return null;
    throw error;
  }
}

/** Run Pending Updates: the button, disabled while a run of the chat goes on, and what came of the last press (4.01-tasks §5.2). */
export function SettleControl(props: { shown: SettleShown; running: boolean; onSettle(): void }) {
  return (
    <span class="lre-stack"><Button size="sm" busy={props.shown.busy} disabled={props.running} title={props.running ? "A run of this chat is going on." : "Completes outstanding work without adding a chat message."} onClick={props.onSettle}>
      Run Pending Updates
    </Button><small>Completes outstanding work without adding a chat message.</small></span>
  );
}

/** What came of the last Settle now: the run it began, or RPE's refusal in its own words. */
export function SettleNotice(props: { shown: SettleShown; onOpen?(turn: string): void }) {
  const { started, problem } = props.shown;
  if (problem !== null) {
    return (
      <Banner tone="neg" icon="alert" title="Not settled">
        <span>{problem}</span>
      </Banner>
    );
  }
  if (started === null) return null;
  const open = props.onOpen;
  return (
    <Banner tone="info" icon="check" title="A settle run began" actions={open === undefined ? undefined : <Button onClick={() => open(started.turn)}>Watch it</Button>}>
      <span>
        No chat message will be added. <details><summary>Technical IDs</summary>Run {started.run} · Turn {started.turn}</details>
      </span>
    </Banner>
  );
}

export interface TurnsViewProps {
  turns: readonly TurnRow[];
  more: boolean;
  loading: boolean;
  /** The chat the list is of, where it lists carried turns that open in place. */
  chat?: string;
  problem: string | null;
  /** How many turns of this chat the last migration carried from today's build; null where it carried none, or that is not known. */
  carried?: number | null;
  /** The turns the migration carried into this chat, each as the carried route lists it. */
  carriedTurns?: readonly CarriedRow[];
  carriedPage?: CarriedPage;
  /** The chat's revisions of past turns: each names its attempt's row, with what he asked and what came of it. */
  revisions?: readonly RevisionShown[];
  settle?: { shown: SettleShown; onSettle(): void };
  /** The chat's jobs, with Cancel. */
  jobs?: { shown: JobsShown; onCancel(job: string): void };
  onOpen(turn: string): void;
  onMore(): void;
}

export function TurnsView(props: TurnsViewProps) {
  const { settle } = props;
  const running = props.turns.some((turn) => turn.status === "running");
  const carried = props.carried ?? null;
  const carriedById = new Map((props.carriedTurns ?? []).map((row) => [row.turn, row] as const));
  const revisionByTurn = new Map((props.revisions ?? []).map((revision) => [revision.turn, revision] as const));
  const listed = new Set(props.turns.map((t) => t.id));
  // Older turns of the list may yet hold some of them: the rest are listed once the list has been read to its oldest.
  const unlisted = props.more || props.chat === undefined ? [] : (props.carriedTurns ?? []).filter((row) => !listed.has(row.turn));
  return (
    <div class="lre-stack rpe-page" data-page="turns">
      <PageHeader title="Turns" subtitle="Every turn RPE has played in this chat, newest first." actions={settle === undefined || (props.turns.length === 0 && carried === null) ? undefined : <SettleControl shown={settle.shown} running={running} onSettle={settle.onSettle} />} />
      {settle === undefined ? null : <SettleNotice shown={settle.shown} onOpen={props.onOpen} />}
      {props.problem === null ? null : (
        <Banner tone="neg" icon="alert" title="The turns could not be read">
          <span>{props.problem}</span>
        </Banner>
      )}
      {props.turns.length === 0 ? (
        props.loading ? (
          <p class="lre-muted rpe-line">Reading this chat's turns…</p>
        ) : props.problem === null ? (
          <Empty icon="list" title="No turn played on RPE yet">
            <span>A turn shows here once RPE plays a reply in this chat.</span>
            {carried === null ? null : <span>The migration carried {counted(carried, "turn")} of it from the previous build: they made its world, cast and story as they stand{unlisted.length > 0 ? ", and each is listed below." : ", and are not runs of RPE's, so none is listed here."}</span>}
          </Empty>
        ) : null
      ) : (
        <div class="lre-section flush">
          <ul class="lre-section-body lre-rowlist rpe-turns">
            {props.turns.map((turn) => (
              <TurnLine key={turn.id} turn={turn} carried={carriedById.get(turn.id)} revision={revisionByTurn.get(turn.id)} onOpen={() => props.onOpen(turn.id)} />
            ))}
          </ul>
        </div>
      )}
      {unlisted.length === 0 ? null : (
        <Section id="carried" title="Carried from the previous build">
          <p class="rpe-meta">Turns the migration carried that RPE holds no run of: each opens to what the old engine recorded of it.</p>
          <ul class="lre-rowlist" data-carried-turns>
            {unlisted.map((row) => (
              <CarriedLine key={row.turn} chat={props.chat ?? ""} row={row} />
            ))}
          </ul>
        </Section>
      )}
      {props.more ? (
        <Button busy={props.loading} onClick={props.onMore}>
          Older turns
        </Button>
      ) : null}
      {props.carriedPage?.problem && <Banner tone="neg" icon="alert" title="Carried turns could not be read">{props.carriedPage.problem}</Banner>}
      {props.carriedPage?.more && (
        <Button busy={props.carriedPage.loading} onClick={props.carriedPage.next}>More carried turns</Button>
      )}
      {props.jobs === undefined ? null : <JobsView shown={props.jobs.shown} everyChat={false} onCancel={props.jobs.onCancel} />}
    </div>
  );
}

/** A chat's turns as read so far, newest first. */
export interface TurnsRead {
  turns: TurnRow[];
  /** Older turns remain to be read. */
  more: boolean;
  loading: boolean;
  problem: string | null;
  /** Where the chat holds more than one reality, how many and the scene's, as its newest page said; null or absent for one alone. */
  realities?: RealitiesHeld | null;
}

/**
 * The newest page of a chat's turns put in front of those held: a turn run again since moves up, and what was read further back
 * stays. A page that does not reach back to the turns held (more turns came meanwhile than a page holds) leaves a gap between
 * them, so it stands alone, and older turns are read from it.
 */
export function withNewest(held: TurnsRead, page: { turns: readonly TurnRow[]; more: boolean }): Pick<TurnsRead, "turns" | "more"> {
  const oldest = page.turns.at(-1);
  const reached = oldest === undefined ? -1 : held.turns.findIndex((t) => t.id === oldest.id);
  if (!page.more || reached < 0) return { turns: [...page.turns], more: page.more };
  const fresh = new Set(page.turns.map((t) => t.id));
  const tail = held.turns.slice(reached + 1).filter((t) => !fresh.has(t.id));
  return { turns: [...page.turns, ...tail], more: tail.length === 0 ? page.more : held.more };
}

/**
 * Reads a chat's turns, newest first, older ones on `more()`, and the newest again on `refresh()`, merged in front of those held
 * (`withNewest`) so the list never empties while it reads. Every answer is for this chat alone: once `stop()` is called (the page
 * has left the chat), what comes back is let go.
 */
export function readTurns(client: Pick<RpeClient, "call">, chat: string, limit: number, onChange: (read: TurnsRead) => void): { more(): void; refresh(): void; stop(): void } {
  let read: TurnsRead = { turns: [], more: false, loading: true, problem: null };
  let alive = true;
  let pending = false;
  let changed = false;
  const controller = new AbortController();
  const show = (next: Partial<TurnsRead>): void => {
    if (!alive) return;
    read = { ...read, ...next };
    onChange(read);
  };
  const page = async (before: string | undefined) => replyOf(await client.call("GET /api/v1/chats/:chat/turns", { chat }, { signal: controller.signal, query: { limit, ...(before === undefined ? {} : { before }) } }));
  /** `first`: the first read, the one `loading` waits for before any turn is held. */
  const newest = (first: boolean): void => {
    if (pending) {
      changed = true;
      return;
    }
    pending = true;
    page(undefined).then(
      (list) => show({ ...withNewest(read, list), realities: list.realities ?? null, problem: null, ...(first ? { loading: false } : {}) }),
      (error: unknown) => show({ problem: errorWords(error), ...(first ? { loading: false } : {}) }),
    ).finally(() => {
      pending = false;
      if (alive && changed) {
        changed = false;
        newest(false);
      }
    });
  };
  // A page moving to this chat shows it as unread at once, not the last chat's turns.
  onChange(read);
  newest(true);
  return {
    more() {
      const last = read.turns.at(-1);
      if (read.loading || !read.more || last === undefined) return;
      show({ loading: true, problem: null });
      page(last.id).then(
        (list) => {
          // A refresh can replace a disconnected tail while this page is in flight.
          if (read.turns.at(-1)?.id !== last.id) return show({ loading: false });
          const held = new Set(read.turns.map((t) => t.id));
          show({ turns: [...read.turns, ...list.turns.filter((t) => !held.has(t.id))], more: list.more, loading: false, problem: null });
        },
        (error: unknown) => show({ loading: false, problem: errorWords(error) }),
      );
    },
    refresh() {
      newest(false);
    },
    stop() {
      alive = false;
      controller.abort();
    },
  };
}

interface CarriedPage {
  rows: CarriedRow[];
  total: number;
  more: boolean;
  loading: boolean;
  problem: string | null;
  next(): void;
}

/** Migration order differs from run order. Page it independently on request. */
export function readCarried(client: Pick<RpeClient, "call">, chat: string, limit: number, show: (page: CarriedPage) => void) {
  const controller = new AbortController();
  const { signal } = controller;
  let page: CarriedPage = { rows: [], total: 0, more: true, loading: false, problem: null, next };
  async function next() {
    if (signal.aborted || page.loading || !page.more) return;
    show(page = { ...page, loading: true, problem: null });
    try {
      const read = await client.call("GET /api/v1/chats/:chat/carried", { chat }, { signal, query: { from: page.rows.length, limit } });
      if (!signal.aborted) show(page = { ...page, loading: false, rows: [...page.rows, ...read.turns], total: read.total, more: read.more && read.turns.length > 0 });
    } catch (error) {
      if (!signal.aborted) show(page = { ...page, loading: false, problem: errorWords(error) });
    }
  }
  void next();
  return () => controller.abort();
}

export function TurnsPage(props: { chat: string }) {
  const app = useApp();
  const { chat } = props;
  const turnsAtATime = useUiSetting("turnsAtATime");
  const [read, setRead] = useState<TurnsRead>({ turns: [], more: false, loading: true, problem: null });
  const [settle, setSettle] = useState<SettleShown>(NO_SETTLE);
  const [carried, setCarried] = useState<CarriedPage>();
  useEffect(() => readCarried(app.client, chat, turnsAtATime, setCarried), [chat, turnsAtATime]);
  const reader = useRef<{ more(): void } | null>(null);
  // The chat's revisions of past turns, read with the list and again as it changes: each names its attempt's row.
  const [changes, setChanges] = useState(0);
  const revisionsRead = useRead(() => readRevisions(app.client, chat), [chat, changes]);
  const [jobs, setJobs] = useState<JobsShown>(NO_JOBS);
  const jobsReader = useRef<JobsReader | null>(null);
  useEffect(() => {
    setSettle(NO_SETTLE);
    setJobs(NO_JOBS);
    let reading: ReturnType<typeof readTurns> | undefined;
    let jobsReading: JobsReader | undefined;
    // The first follow acknowledgement starts the list. Later resets or changes
    // catch up. If following fails, the page can still be read.
    const start = () => {
      if (reading) return;
      reader.current = reading = readTurns(app.client, chat, turnsAtATime, setRead);
      jobsReader.current = jobsReading = readJobs(app.client, chat, setJobs);
    };
    setRead({ turns: [], more: false, loading: true, problem: null });
    const off = onChatChange({ follow: (id, listener) => app.client.follow(id, { ...listener, refused: start }) }, chat, () => {
      if (!reading) return start();
      reading.refresh();
      jobsReading?.refresh();
      setChanges((n) => n + 1);
    }, true);
    return () => {
      off();
      reading?.stop();
      jobsReading?.stop();
      reader.current = jobsReader.current = null;
    };
  }, [chat, turnsAtATime]);
  const total = carried?.total ?? 0;
  return (
    <TurnsView
      {...read}
      chat={chat}
      carried={total > 0 ? total : null}
      carriedTurns={carried?.rows ?? []}
      {...(carried ? { carriedPage: carried } : {})}
      revisions={revisionsRead.value ?? []}
      settle={{ shown: settle, onSettle: () => settleNow(app.client, chat, setSettle) }}
      jobs={{ shown: jobs, onCancel: (job) => jobsReader.current?.cancel(job) }}
      onOpen={(turn) => app.go({ page: "turns", chat, at: [turn] })}
      onMore={() => reader.current?.more()}
    />
  );
}

function SectionsOf(props: { parts: TurnParts; sections: readonly TurnSection[] }) {
  return (
    <>
      {props.sections.map((section) => {
        const body = section.body(props.parts);
        return body === null ? null : (
          <Section key={section.id} id={section.id} title={section.title}>
            {body}
          </Section>
        );
      })}
    </>
  );
}

export interface TurnViewProps {
  turn: TurnReply;
  /** Its runs, the first first: more than one when it was continued. */
  runs: readonly RunNode[];
  now: number;
  /** What a later read could not read, in RPE's words; null when all was. */
  problem: string | null;
  /** The turn's folder. */
  folder: FolderShown;
  onBack(): void;
  onLive(): void;
  onRead(): void;
  onOpenFile(name: string): void;
  onOpenFolder?(): void;
  /** The notices file's words, for the records of a run's trace that are notices. */
  notices?: NoticeLines;
  /** The lead's first request, rebuilt as it was sent; null until read. */
  lead?: RequestShown | null;
  /** The lore Lumiverse activated for the turn's prompt, entry by entry; null until read. */
  loreRows?: readonly TurnLoreRow[] | null;
  /** Who was on stage for the turn and who has a perception of it; null until read. */
  stage?: StageTurn | null;
  /** The turn's review card and, for a turn carried in, the record an old engine kept. */
  review?: ReviewShown;
  /** Where the turn's tokens went, from the rows kept of its model calls; null until read. */
  use?: TurnUseReply | null;
  onOpenQuest?(id: string): void;
  /** Opens a setting on the Settings page, by its key. */
  onOpenSetting?(key: string): void;
  onOpenRequest(name: string, held: string | null): void;
  onCloseFile(): void;
  sections?: readonly TurnSection[];
  /** Settle now, where this turn is the newest on the chat's path: what came of the last press, and whether a run of the chat goes on. */
  settle?: { shown: SettleShown; running: boolean; onSettle(): void };
  /** Where the turn stopped before it finished and its work is kept: the offer to go on with it (`HaltedOffer`). */
  halted?: Omit<HaltedOfferProps, "onOpenTurn">;
  /** Live wait, watchLive retry/tool, and task-graph state from `GET /api/v1/chats/:chat/turns/:turn/live`. */
  liveStatus?: TurnLiveState | null;
}

export function TurnView(props: TurnViewProps) {
  const { turn, settle } = props;
  const sections = props.sections ?? TURN_SECTIONS;
  // What became of its reply is the run that answered's (a Settle now run writes nothing to the chat): a swipe whose reply was released
  // and whose run then failed stays that, and a Settle now run after it is said in its own line below. What the turn is, is its own.
  const answering = answeringRun(turn.runs);
  const head = answering ?? turn.runs.at(-1);
  const kind = head?.kind ?? turn.kind;
  const replied = (head?.timings.released ?? turn.timings.released) !== null;
  const status = head === undefined ? statusWords(turn.kind, turn.status, replied) : statusWords(head.kind, head.status, replied);
  const error = head === undefined ? turn.error : head.error;
  // A limit reached after the reply went out is in the run's record of what stopped it alone: it is named as one reached before.
  const reached = head?.stoppedBy != null && "limit" in head.stoppedBy ? head.stoppedBy.limit : undefined;
  const failure = kind === "settle" && (head?.status ?? turn.status) === "no-reply" ? null : whyEnded(error, head?.status ?? turn.status, reached);
  const later = answering === undefined ? [] : turn.runs.filter((r) => r.nth > answering.nth);
  // A stopped turn's reply is the halted record's: RPH keeps the message it went to there, where the run's record may hold none.
  const message = turn.message ?? props.halted?.halted.message ?? null;
  const parts: TurnParts = { turn, runs: props.runs, now: props.now, folder: props.folder, notices: props.notices, lead: props.lead, loreRows: props.loreRows, stage: props.stage, review: props.review, use: props.use, onOpenQuest: props.onOpenQuest, onOpenSetting: props.onOpenSetting, onOpenFile: props.onOpenFile, onOpenFolder: props.onOpenFolder, onOpenRequest: props.onOpenRequest, onCloseFile: props.onCloseFile };
  return (
    <div class="lre-stack rpe-page" data-page="turn" data-turn={turn.id}>
      <PageHeader
        title={`${turnKindWords(turn)} · ${when(turn.timings.received)}`}
        subtitle={
          <span class="lre-inline">
            <span class={`lre-badge ${status.tone}`}>{status.words}</span>
            {turn.onPath ? null : <span class="lre-badge">off the path</span>}
            {message !== null ? <details><summary>Technical IDs</summary>Turn {turn.id} · Message {message}</details> : turn.status === "running" || turn.timings.released !== null ? <span>not tied to a message yet</span> : <span>no message</span>}
          </span>
        }
        onBack={props.onBack}
        backLabel="the turns"
        actions={
          <>
            {settle === undefined ? null : <SettleControl shown={settle.shown} running={settle.running} onSettle={settle.onSettle} />}
            {turn.status === "running" ? (
              <Button size="sm" onClick={props.onLive}>
                Watch it live
              </Button>
            ) : (
              <Button size="sm" variant="ghost" onClick={props.onRead}>
                Refresh
              </Button>
            )}
          </>
        }
      />
      {settle === undefined ? null : <SettleNotice shown={settle.shown} />}
      {turn.wholeFiles === undefined || turn.wholeFiles.length === 0 ? null : (
        <Banner tone="warn" icon="alert" title="Files from an earlier build">
          <span data-turn-whole-files>{`This build's shape is not in force in this chat: ${turn.wholeFiles.join(", ")} run on files from an earlier build. Nothing this build is held to can be read from this turn.`}</span>
        </Banner>
      )}
      {turn.enginePermission === "never" ? (
        <Banner tone="warn" icon="alert" title="The engine's side is switched off">
          <span data-turn-engine-off>The engine's side is switched off by your own setting: nothing is staged, promised or delivered.</span>
        </Banner>
      ) : null}
      <LaterRuns runs={later} />
      {props.problem === null ? null : (
        <Banner tone="neg" icon="alert" title="Part of this turn could not be read">
          <span>{props.problem}</span>
        </Banner>
      )}
      {props.liveStatus == null ? null : (
        <WaitStatusList
          waiting={props.liveStatus.waiting ?? null}
          waits={props.liveStatus.waits}
          live={props.liveStatus.live == null ? undefined : [props.liveStatus.live]}
          tasks={props.liveStatus.tasks}
          parked={props.liveStatus.parked}
          resumable={props.liveStatus.resumable}
        />
      )}
      {failure === null ? null : (
        <Banner tone="neg" icon="alert" title={replied ? "Why its run ended after the reply" : "Why it ended"}>
          <span>{failure}</span>
        </Banner>
      )}
      {props.halted === undefined ? null : (
        <Banner tone="warn" icon="route" title="Go on with this turn">
          <HaltedOffer {...props.halted} />
        </Banner>
      )}
      {turn.emptyReply === null ? null : (
        <Banner
          tone="warn"
          icon="alert"
          title="Its empty reply is still in your chat"
          actions={props.onOpenSetting === undefined ? undefined : <Button onClick={() => props.onOpenSetting?.(REMOVE_EMPTY_SETTING)}>Take away an empty reply a failed or stopped turn left</Button>}
        >
          <span data-empty-reply={turn.emptyReply}>
            This turn ended before a word of its reply went out, and Lumiverse kept an empty reply for it, whose thinking holds RPE's progress lines and why it ended. Swipe it or delete it in Lumiverse. Where that setting is on (as shipped), RPE takes such replies away itself once Lumiverse says their generation ended; this one it did not take, because a restart cut its turn, the delete failed, or the setting is off.
          </span>
        </Banner>
      )}
      <SectionsOf parts={parts} sections={sections} />
    </div>
  );
}

/** One turn, backed by its structured ledger (`GET .../ledger`) and loading no trace records until a piece row is opened (`GET .../pieces/:piece/trace`). */
export function TurnPage(props: { chat: string; turn: string }) {
  const app = useApp();
  const { chat, turn } = props;
  const [reads, setReads] = useState(0);
  const [newest, setNewest] = useState<Pick<TurnRow, "id" | "status"> | null>(null);
  const [settle, setSettle] = useState<SettleShown>(NO_SETTLE);
  const [openPieces, setOpenPieces] = useState<ReadonlySet<string>>(new Set());
  const [pieceTraces, setPieceTraces] = useState<ReadonlyMap<string, PieceTraceState>>(new Map());
  const [stopping, setStopping] = useState(false);
  const [pausing, setPausing] = useState(false);
  const [stoppingOwed, setStoppingOwed] = useState(false);
  const [actingImprovised, setActingImprovised] = useState<number | null>(null);
  const [mendingImprovised, setMendingImprovised] = useState<{ id: number; text: string } | null>(null);
  const [controlMessage, setControlMessage] = useState<string | null>(null);
  const [steerText, setSteerText] = useState("");
  const [steering, setSteering] = useState(false);
  const [steerStatus, setSteerStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const notices = useNoticeLines(chat);

  // Refresh ledger & live status when the chat's runs or state change — never fetching full trace records by default.
  useEffect(() => {
    setOpenPieces(new Set());
    setPieceTraces(new Map());
    setSettle(NO_SETTLE);
    setControlMessage(null);
    setSteerText("");
    setSteerStatus(null);
    return onChatChange(app.client, chat, () => setReads((n) => n + 1));
  }, [chat, turn]);
  const ordinal = useRead(() => app.client.call("GET /api/v1/chats/:chat/state/overview", { chat },
    { query: { turn, tokens: 0 } }).then(replyOf), [chat, turn]);
  const ledgerRead = useRead(
    async () => replyOf(await app.client.call("GET /api/v1/chats/:chat/turns/:turn/ledger", { chat, turn })),
    [chat, turn, reads],
  );
  const liveStatus = useRead(
    () => app.client.call("GET /api/v1/chats/:chat/turns/:turn/live", { chat, turn }).then(replyOf),
    [chat, turn, reads],
  );
  const halted = useRead(
    async () => replyOf(await app.client.call("GET /api/v1/chats/:chat/turns/:turn/halted", { chat, turn })).halted[0] ?? null,
    [chat, turn, reads],
  );

  useEffect(() => {
    setNewest(null);
    let alive = true;
    newestOnPath(app.client, chat).then(
      (found) => {
        if (alive) setNewest(found);
      },
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [chat, turn, reads]);

  const ledger = ledgerRead.value;
  const active = liveStatus.value?.running === true || ledger?.active === true || ledger?.state === "open" || (ledger?.pieces.some((p) => p.state === "working" || p.state === "waiting") ?? false);
  const now = useNow(active);

  const togglePiece = (pieceId: string): void => {
    setOpenPieces((prev) => {
      const next = new Set(prev);
      if (next.has(pieceId)) {
        next.delete(pieceId);
        return next;
      }
      next.add(pieceId);
      // Fetch trace on demand only when a piece row is opened for the first time (or after a failed load).
      const existing = pieceTraces.get(pieceId);
      if (existing === undefined || (existing.problem !== null && !existing.loading)) {
        setPieceTraces((map) => new Map(map).set(pieceId, { loading: true, data: null, problem: null }));
        app.client
          .call("GET /api/v1/chats/:chat/turns/:turn/pieces/:piece/trace", { chat, turn, piece: pieceId })
          .then(replyOf)
          .then(
            (data) => setPieceTraces((map) => new Map(map).set(pieceId, { loading: false, data, problem: null })),
            (error: unknown) => setPieceTraces((map) => new Map(map).set(pieceId, { loading: false, data: null, problem: errorWords(error) })),
          );
      }
      return next;
    });
  };

  const stopTurn = (): void => {
    if (stopping) return;
    setStopping(true);
    setControlMessage(null);
    app.client
      .call("POST /api/v1/chats/:chat/turns/:turn/stop", { chat, turn })
      .then(replyOf)
      .then(
        (ans) => {
          setStopping(false);
          setControlMessage(ans.stopped ? "Stopped." : "Nothing of this turn was running.");
          setReads((n) => n + 1);
        },
        (error: unknown) => {
          setStopping(false);
          setControlMessage(errorWords(error));
        },
      );
  };

  const stopOwed = (): void => {
    if (stoppingOwed) return;
    setStoppingOwed(true);
    setControlMessage(null);
    app.client
      .call("POST /api/v1/chats/:chat/turns/:turn/stop", { chat, turn }, { query: { only: "owed" } })
      .then(replyOf)
      .then(
        (ans) => {
          setStoppingOwed(false);
          setControlMessage(ans.stopped ? "Stopped what this turn still owed." : "No owed work of this turn was running.");
          setReads((n) => n + 1);
        },
        (error: unknown) => {
          setStoppingOwed(false);
          setControlMessage(errorWords(error));
        },
      );
  };

  const pauseOrResume = (resume: boolean): void => {
    if (pausing) return;
    setPausing(true);
    setControlMessage(null);
    const routeKey = resume ? "POST /api/v1/chats/:chat/turns/:turn/resume" : "POST /api/v1/chats/:chat/turns/:turn/pause";
    app.client
      .call(routeKey, { chat, turn })
      .then(replyOf)
      .then(
        (ans) => {
          setPausing(false);
          setControlMessage(ans.done ? (resume ? "Resumed." : "Paused.") : resume ? "This turn was not paused." : "Nothing of this turn was running.");
          setReads((n) => n + 1);
        },
        (error: unknown) => {
          setPausing(false);
          setControlMessage(errorWords(error));
        },
      );
  };

  const actImprovised = (id: number, body: ImprovisedActionAsk): void => {
    if (actingImprovised !== null) return;
    setActingImprovised(id);
    setControlMessage(null);
    app.client
      .call("POST /api/v1/chats/:chat/turns/:turn/improvised/:id", { chat, turn, id: String(id) }, { body })
      .then(replyOf)
      .then(
        () => {
          setActingImprovised(null);
          setReads((n) => n + 1);
        },
        (error: unknown) => {
          setActingImprovised(null);
          setControlMessage(errorWords(error));
        },
      );
  };

  const strikeFault = (faultId: string): void => {
    setControlMessage(null);
    app.client
      .call("POST /api/v1/chats/:chat/turns/:turn/faults/:fault/strike", { chat, turn, fault: faultId })
      .then(replyOf)
      .then(
        () => setReads((n) => n + 1),
        (error: unknown) => setControlMessage(errorWords(error)),
      );
  };

  const sendSteer = (): void => {
    const trimmed = steerText.trim();
    if (steering || trimmed === "") return;
    setSteering(true);
    setSteerStatus(null);
    app.client
      .call("POST /api/v1/chats/:chat/turns/:turn/say", { chat, turn }, { body: { text: trimmed } })
      .then(replyOf)
      .then(
        (ans) => {
          setSteering(false);
          if (ans.done === true) {
            setSteerText("");
            setSteerStatus({ ok: true, text: "Sent to the Author." });
            setReads((n) => n + 1);
          } else {
            setSteerStatus({ ok: false, text: "Could not reach the Author right now." });
          }
        },
        (error: unknown) => {
          setSteering(false);
          setSteerStatus({ ok: false, text: errorWords(error) });
        },
      );
  };

  const back = (): void => app.go({ page: "turns", chat });
  if (ledger === null) {
    return (
      <div class="lre-stack rpe-page" data-page="turn">
        <PageHeader title="Turn" onBack={back} backLabel="the turns" />
        {ledgerRead.problem === null ? (
          <p class="lre-muted rpe-line">Reading the turn…</p>
        ) : (
          <Banner tone="neg" icon="alert" title="The turn could not be read" actions={<Button onClick={() => setReads((n) => n + 1)}>Try again</Button>}>
            <span>{ledgerRead.problem}</span>
          </Banner>
        )}
      </div>
    );
  }

  const canRecordNow = newest?.id === turn || ledger.owed.some((o) => o.status === "open");
  return (
    <LedgerTurnView
      ledger={ledger} number={ordinal.value?.turn === ledger.turn ? ordinal.value.n : undefined}
      now={now}
      liveStatus={liveStatus.value}
      notices={notices}
      problem={ledgerRead.problem}
      pieceTraces={pieceTraces}
      openPieces={openPieces}
      onTogglePiece={togglePiece}
      onOpenCharacter={(id) => app.go({ page: "cast", chat, at: [id] })}
      onBack={back}
      onLive={() => app.go({ page: "live", chat, at: ["turn", turn] })}
      onRead={() => setReads((n) => n + 1)}
      onStop={stopTurn}
      onPause={() => pauseOrResume(false)}
      onResume={() => pauseOrResume(true)}
      onStopOwed={stopOwed}
      onImprovised={actImprovised}
      actingImprovised={actingImprovised}
      mendingImprovised={mendingImprovised}
      onStartMend={(id, initial) => setMendingImprovised({ id, text: initial })}
      onChangeMend={(text) => setMendingImprovised((prev) => (prev === null ? null : { ...prev, text }))}
      onCancelMend={() => setMendingImprovised(null)}
      onStrikeFault={strikeFault}
      stopping={stopping}
      pausing={pausing}
      stoppingOwed={stoppingOwed}
      controlMessage={controlMessage}
      steer={{ text: steerText, busy: steering, status: steerStatus, onChange: setSteerText, onSend: sendSteer }}
      settle={
        !canRecordNow
          ? undefined
          : {
              shown: settle,
              running: newest?.status === "running",
              onSettle: () =>
                settleNow(app.client, chat, (shown) => {
                  setSettle(shown);
                  if (shown.started !== null) setReads((n) => n + 1);
                }),
            }
      }
      {...(halted.value == null ? {} : { halted: { halted: halted.value, chat, client: app.client, onOpenJob: (job: string) => app.go({ page: "jobs", chat, at: [job] }), onDone: () => setReads((n) => n + 1) } })}
    />
  );
}

/** The Turns page: the chat's turns, and a turn's own page as its inner place (`at: [turn]`), which is part of its address. */
export const entry: PageEntry = {
  id: "turns",
  title: "Turns",
  icon: "list",
  shells: ["web", "drawer"],
  needsChat: true,
  often: true,
  order: 30,
  render: (route) => {
    const turn = route.at?.[0];
    return turn === undefined ? <TurnsPage chat={route.chat} /> : <TurnPage chat={route.chat} turn={turn} />;
  },
};
