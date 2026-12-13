// Mobile-safe, ledger-first Live page (RPE 3.2.2.4.09, plan §14): watches the active turn of a chat
// without downloading full-turn trace JSON (`trace=none` + `GET .../ledger` + `GET .../live/runs`)
// and without folding thousands of trace/delta events across hundreds of pieces into memory.
// Surfaces clear turn phase (`Writing reply`, `Settling post-reply work`, `Settled — ready for next message`,
// `Stopped` / `Failed`), top-of-page controls (`Pause`/`Resume`, `Stop`, `Stop what is owed`, inline
// `Steer the Author`), bottleneck/waits, aggregated post-reply `Owed` settling progress, reply draft & parts,
// active pieces first with completed pieces collapsed, on-demand bounded piece traces (`?tail=60`) that
// unmount cleanly on close, and collapsed secondary drawers (`Standing sessions`, `Shared windows`,
// `Background jobs`, and lazy `Turn files`).

import { useEffect, useRef, useState } from "preact/hooks";
import {
  LIVE_JOBS,
  type JobRow,
  type JobShownReply,
  type LedgerOwedItem,
  type LedgerPiece,
  type LiveEvent,
  type LiveRunsReply,
  type PieceTraceReply,
  type TraceRecord,
  type TurnLedgerReply,
  type TurnLiveState,
  type TurnReply,
  type Usage,
} from "../../../shared/api";
import { isRecord } from "../../../shared/json";
import { sessionDisplayName } from "../../../shared/session-name";
import { Badge, Banner, Button, Disclosure, Empty, PageHeader, Section, type Tone } from "../../../frontend/components";
import { useApp, useNow } from "../../app";
import { replyOf, walk } from "../../client";
import { applyRecord, EMPTY_LIVE, runsOf, type ReplySoFar } from "../../live-model";
import { type FailureShown } from "../../live-watch";
import { NO_NOTICES, type NoticeLines, useNoticeLines } from "../../notice-words";
import { AgentTree } from "../../trace-view";
import { useUiSetting } from "../../ui-settings";
import { WaitStatusList } from "../../wait-view";
import { counted, duration, errorWords, num, tokenWords, usageCostWords } from "../../words";
import { JOB_STATE_WORDS } from "../jobs/words";
import { pieceMetricsWords, pieceStateWords, waitingOnSummary } from "../turns/ledger-view";
import { TurnFilesDrawer } from "./controls";
import { FailureLines } from "./failures";
import { StandingSessions } from "./sessions";
import { LIVE_REFETCH_THROTTLE_MS, useThrottledRead } from "./throttled-read";

/** Default bounded tail size for on-demand piece trace inspection on the Live page. */
export const LIVE_PIECE_TRACE_TAIL = 60;

/** Lightweight live run lifecycle snapshot extracted from `client.follow` without folding full trace trees. */
export interface LiveRunPulse {
  readonly run: string;
  readonly turn: string;
  readonly active: boolean;
  readonly startedAt: number | null;
  readonly endedAt: number | null;
  readonly status: "released" | "no-reply" | "stopped" | "limit" | "failed" | null;
  readonly error: string | null;
}

/** Lightweight live window change line captured from `window_changed` events. */
interface LiveWindowNote {
  readonly key: string;
  readonly window: string;
  readonly op: string;
  readonly by: string;
  readonly at: number;
}

/** State of one piece's on-demand bounded trace panel. */
export interface BoundedPieceTrace {
  readonly loading: boolean;
  readonly data: PieceTraceReply | null;
  readonly problem: string | null;
  readonly full: boolean;
}

/** Computed top-level turn phase shown in the Live page's status badge. */
export interface LivePhase {
  readonly kind: "writing" | "settling" | "settled" | "stopped" | "failed" | "working" | "ended";
  readonly label: string;
  readonly tone: Tone | undefined;
}

/** Grouped post-reply owed items: top-level lanes directly + character take-ins aggregated into one compact row. */
export interface GroupedOwed {
  readonly total: number;
  readonly done: number;
  readonly lanes: readonly LedgerOwedItem[];
  readonly takeIns: readonly LedgerOwedItem[];
  readonly takeInsDone: number;
  readonly takeInsWorking: number;
}

/** Streaming reply state tracked per active run so a new turn or swipe run never hides behind a prior run's saved text. */
interface LiveReplyState extends ReplySoFar {
  readonly chat: string | null;
  readonly run: string | null;
}

const NO_USAGE: Usage = { calls: 0, input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };
const EMPTY_REPLY: LiveReplyState = { chat: null, run: null, text: "", progress: [], held: [] };

/** Settles a single streaming `reply` live event into `LiveReplyState` without touching `LiveModel`. */
function applyReplyPiece(prev: LiveReplyState, chat: string, data: unknown): LiveReplyState {
  if (!isRecord(data) || typeof data.run !== "string") return prev;
  const base: LiveReplyState =
    prev.chat !== chat || (prev.run !== null && prev.run !== data.run)
      ? { ...EMPTY_REPLY, chat, run: data.run }
      : { ...prev, chat, run: data.run };
  if (typeof data.progress === "string" && typeof data.line === "number") {
    if (base.progress[data.line] === data.progress && base.run === prev.run && base.chat === prev.chat) return prev;
    const progress = [...base.progress];
    progress[data.line] = data.progress;
    return { ...base, progress: Array.from(progress, (line) => line ?? "") };
  }
  if (typeof data.from !== "number" || typeof data.text !== "string") {
    return base.run === prev.run && base.chat === prev.chat ? prev : base;
  }
  let out = base.text;
  let waiting = [...base.held, { from: data.from, text: data.text }].sort((a, b) => a.from - b.from);
  for (;;) {
    const at = waiting.findIndex((p) => p.from <= out.length);
    if (at < 0) break;
    const piece = waiting[at]!;
    out = out.slice(0, piece.from) + piece.text + out.slice(piece.from + piece.text.length);
    waiting = waiting.filter((_, i) => i !== at);
  }
  return { chat, run: data.run, text: out, progress: base.progress, held: waiting };
}

/** Resolves a display name from `ledger.names` with clean fallback formatting. */
function ledgerNameOf(ledger: TurnLedgerReply | null, raw: string | null | undefined, fallback?: { definition?: string | null; plays?: string | null }): string {
  const clean = (raw ?? "").trim().replace(/^@/, "");
  if (ledger !== null && clean !== "" && Object.hasOwn(ledger.names, clean)) {
    return ledger.names[clean]!.displayName;
  }
  const def = fallback?.definition ?? null;
  if (ledger !== null && def !== null && def !== "" && Object.hasOwn(ledger.names, def)) {
    return ledger.names[def]!.displayName;
  }
  return sessionDisplayName({
    key: clean || null,
    definition: def,
    plays: fallback?.plays ?? null,
  });
}

/** Whether an owed item belongs to character/ensemble take-in work (aggregated so dozens of cast members stay compact on mobile). */
function isTakeInOwed(item: LedgerOwedItem): boolean {
  if (item.person !== null && item.person !== "") return true;
  const lane = item.lane.trim().replace(/^@/, "").toLowerCase();
  if (lane.startsWith("character:") || lane.startsWith("ensemble:") || lane === "cast") return true;
  return item.item.toLowerCase().includes("take-in") || item.item.toLowerCase().includes("take in");
}

/** Groups `ledger.owed` into direct lane rows plus one aggregated `Character take-in` group. */
export function groupOwedItems(owed: readonly LedgerOwedItem[]): GroupedOwed {
  const lanes: LedgerOwedItem[] = [];
  const takeIns: LedgerOwedItem[] = [];
  let done = 0;
  let takeInsDone = 0;
  let takeInsWorking = 0;
  for (const item of owed) {
    if (item.status === "closed") done += 1;
    if (isTakeInOwed(item)) {
      takeIns.push(item);
      if (item.status === "closed") takeInsDone += 1;
      else if (item.status === "begun") takeInsWorking += 1;
    } else {
      lanes.push(item);
    }
  }
  return { total: owed.length, done, lanes, takeIns, takeInsDone, takeInsWorking };
}

/** Computes the user-facing turn phase badge from ledger state, turn metadata, and live run pulses. */
export function livePhaseOf(input: {
  ledger: TurnLedgerReply | null;
  turn: TurnReply | null;
  liveStatus: TurnLiveState | null;
  liveRun: LiveRunPulse | null;
}): LivePhase {
  const { ledger, turn, liveStatus, liveRun } = input;
  const owed = ledger?.owed ?? [];
  const owedTotal = owed.length;
  const owedDone = owed.filter((o) => o.status === "closed").length;
  const hasOwedPiecesActive = ledger?.pieces.some((p) => p.owed && (p.state === "working" || p.state === "waiting")) ?? false;
  const hasAnyPiecesActive = ledger?.pieces.some((p) => p.state === "working" || p.state === "waiting") ?? false;
  const hasOwedRemaining = owedDone < owedTotal || hasOwedPiecesActive;
  const running = liveStatus?.running === true || ledger?.active === true || hasAnyPiecesActive || liveRun?.active === true;

  const latestRunStatus = turn?.runs.at(-1)?.status ?? turn?.status ?? (liveRun?.active ? "running" : liveRun?.status ?? null);

  if (!running && latestRunStatus === "failed") {
    return { kind: "failed", label: "Failed", tone: "neg" };
  }
  if (!running && (latestRunStatus === "stopped" || latestRunStatus === "limit")) {
    return { kind: "stopped", label: "Stopped", tone: "warn" };
  }
  if (ledger?.state === "open" || (ledger === null && running)) {
    return { kind: "writing", label: "Writing reply", tone: "accent" };
  }
  if (ledger?.state === "replied" || hasOwedRemaining) {
    const label = owedTotal > 0 ? `Settling post-reply work (${owedDone} of ${owedTotal} done)` : "Settling post-reply work";
    return { kind: "settling", label, tone: "gm" };
  }
  if (ledger?.state === "settled" && !hasAnyPiecesActive && !running) {
    return { kind: "settled", label: "Settled — ready for next message", tone: "pos" };
  }
  if (running) {
    return { kind: "working", label: "Writing reply", tone: "accent" };
  }
  return { kind: "ended", label: "Settled — ready for next message", tone: "pos" };
}

/** Owed item status badge label & tone (`working` / `open` / `done`). */
function owedStatusBadge(status: LedgerOwedItem["status"]): { words: string; tone?: Tone } {
  if (status === "closed") return { words: "done", tone: "pos" };
  if (status === "begun") return { words: "working", tone: "accent" };
  return { words: "open", tone: "warn" };
}

/** Renders one piece's on-demand bounded trace panel (`?tail=60`) with `"Load full trace"` when truncated. */
function BoundedPieceTraceBody(props: {
  state: BoundedPieceTrace | undefined;
  now: number;
  notices: NoticeLines;
  onLoadFull(): void;
}) {
  const { state } = props;
  if (state === undefined || (state.loading && state.data === null)) {
    return <p class="lre-muted rpe-line">Reading this piece's trace…</p>;
  }
  if (state.problem !== null && state.data === null) {
    return <p class="lre-neg rpe-line">{state.problem}</p>;
  }
  const data = state.data;
  const records: readonly TraceRecord[] = data?.trace ?? [];
  if (records.length === 0) {
    return <p class="lre-muted rpe-line">No trace records kept for this piece yet.</p>;
  }
  const model = records.reduce(applyRecord, EMPTY_LIVE);
  const runs = runsOf(model, records[0]?.scope.turn ?? "");
  const total = data?.total ?? records.length;
  const truncated = data?.truncated === true && !state.full;
  return (
    <div class="lre-stack rpe-live-piece-trace" data-piece-trace={data?.piece ?? ""}>
      {truncated ? (
        <div class="lre-spread rpe-wrap">
          <span class="rpe-meta lre-num">{`Showing last ${records.length} of ${total} records`}</span>
          <Button size="sm" variant="ghost" busy={state.loading} onClick={props.onLoadFull}>
            Load full trace
          </Button>
        </div>
      ) : null}
      {state.problem !== null ? <p class="lre-neg rpe-line">{state.problem}</p> : null}
      {runs.map((run) => (
        <AgentTree key={run.run} run={run} now={props.now} notices={props.notices} />
      ))}
    </div>
  );
}

/** One piece row with tap-to-inspect bounded trace panel that unmounts completely when closed. */
function LivePieceRow(props: {
  ledger: TurnLedgerReply;
  piece: LedgerPiece;
  now: number;
  open: boolean;
  trace: BoundedPieceTrace | undefined;
  notices: NoticeLines;
  onToggle(): void;
  onLoadFull(): void;
}) {
  const { ledger, piece, now, open } = props;
  const who = ledgerNameOf(ledger, piece.key ?? piece.agent, { definition: piece.definition, plays: piece.plays });
  const wokenBy = piece.wokenBy === null ? null : ledgerNameOf(ledger, piece.wokenBy);
  const badgeTone: Tone | undefined =
    piece.state === "done" ? "pos" : piece.state === "failed" ? "neg" : piece.state === "working" ? "accent" : "warn";
  const subtitleParts = [
    piece.purpose ?? (piece.operation !== null ? piece.operation : null),
    wokenBy === null ? null : `woken by ${wokenBy}`,
  ].filter((part): part is string => part !== null && part !== "");

  return (
    <li class="lre-listrow" data-piece={piece.id} data-piece-state={piece.state}>
      <button type="button" class="lre-listrow-hit" aria-expanded={open} onClick={props.onToggle}>
        <span class="lre-listrow-content">
          <span class="lre-listrow-text">
            <span class="lre-listrow-title">
              {who}
              {subtitleParts.length > 0 ? ` · ${subtitleParts.join(" · ")}` : ""}
            </span>
            <span class="lre-listrow-sub lre-num">
              {pieceStateWords(ledger, piece)} · {pieceMetricsWords(piece, now)}
            </span>
          </span>
          <span class="lre-inline rpe-wrap">
            {piece.owed ? <Badge>owed</Badge> : null}
            <Badge tone={badgeTone}>{piece.state}</Badge>
          </span>
        </span>
      </button>
      {open ? (
        <BoundedPieceTraceBody state={props.trace} now={now} notices={props.notices} onLoadFull={props.onLoadFull} />
      ) : null}
    </li>
  );
}

/** One background job summary card: loads full job trace ONLY if the user explicitly opens its trace disclosure. */
function BackgroundJobCard(props: { job: JobRow; now: number; notices: NoticeLines; onChanged(): void }) {
  const app = useApp();
  const { job } = props;
  const [traceOpen, setTraceOpen] = useState(false);
  const [traceState, setTraceState] = useState<{ loading: boolean; data: JobShownReply | null; problem: string | null } | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [cancelErr, setCancelErr] = useState<string | null>(null);

  useEffect(() => {
    if (!traceOpen) {
      setTraceState(null);
      return;
    }
    let alive = true;
    setTraceState({ loading: true, data: null, problem: null });
    app.client
      .call("GET /api/v1/jobs/:job", { job: job.id }, { query: { trace: "all" } })
      .then(
        (data) => {
          if (alive) setTraceState({ loading: false, data, problem: null });
        },
        (error: unknown) => {
          if (alive) setTraceState({ loading: false, data: null, problem: errorWords(error) });
        },
      );
    return () => {
      alive = false;
    };
  }, [job.id, traceOpen]);

  const active = job.state === "running" || job.state === "queued" || job.state === "held" || job.state === "asking" || job.state === "interrupted";
  const stateWord = JOB_STATE_WORDS[job.state];
  const cancel = (): void => {
    if (cancelling) return;
    setCancelling(true);
    setCancelErr(null);
    app.client.call("POST /api/v1/jobs/:job/cancel", { job: job.id }).then(
      () => {
        setCancelling(false);
        props.onChanged();
      },
      (error: unknown) => {
        setCancelling(false);
        setCancelErr(errorWords(error));
      },
    );
  };

  return (
    <div class="rpe-standing lre-stack" data-live-job={job.id}>
      <div class="lre-spread rpe-wrap">
        <span class="lre-inline rpe-wrap">
          <strong class="rpe-agent-name">{job.agent}</strong>
          <Badge tone={stateWord.tone}>{stateWord.words}</Badge>
          <span class="rpe-meta lre-num">{counted(job.usage.calls, "call")}</span>
        </span>
        {active ? (
          <Button size="sm" variant="danger" busy={cancelling} onClick={cancel}>
            Cancel
          </Button>
        ) : null}
      </div>
      {job.brief ? <p class="rpe-meta">{job.brief}</p> : null}
      {cancelErr !== null ? <p class="lre-neg rpe-line">{cancelErr}</p> : null}
      <Disclosure summary="Inspect job trace" open={traceOpen} onToggle={setTraceOpen}>
        {traceState === null || traceState.loading ? (
          <p class="lre-muted rpe-line">Reading this job's trace…</p>
        ) : traceState.problem !== null ? (
          <p class="lre-neg rpe-line">{traceState.problem}</p>
        ) : (traceState.data?.trace.length ?? 0) === 0 ? (
          <p class="lre-muted rpe-line">No trace records kept for this job.</p>
        ) : (
          <div class="lre-stack" data-job-trace={job.id}>
            {traceState.data!.trace
              .reduce(applyRecord, EMPTY_LIVE)
              .runs.map((run) => (
                <AgentTree key={run.run} run={run} now={props.now} notices={props.notices} />
              ))}
          </div>
        )}
      </Disclosure>
    </div>
  );
}

/** Primary snapshot read for a chat's Live page (never requests `trace=all`). */
interface ChatLiveSnapshot {
  readonly chat: string;
  readonly turnId: string | null;
  readonly turn: TurnReply | null;
  readonly ledger: TurnLedgerReply | null;
  readonly liveStatus: TurnLiveState | null;
}

/** Ledger-first, mobile-safe Live page for one chat (`chat !== null`). */
export function ChatLivePage(props: { chat: string }) {
  const app = useApp();
  const { chat } = props;
  const notices = useNoticeLines(chat);
  const keepFailures = useUiSetting("keepFailures");
  const keepFailuresRef = useRef(keepFailures);
  keepFailuresRef.current = keepFailures;

  // Lightweight live stream state from a single `client.follow(chat, ...)` subscription.
  const [pulse, setPulse] = useState(0);
  const [folderStamp, setFolderStamp] = useState(0);
  const [liveTurnState, setLiveTurnState] = useState<{ chat: string; turn: string } | null>(null);
  const [liveRunState, setLiveRunState] = useState<{ chat: string; pulse: LiveRunPulse } | null>(null);
  const [livePaused, setLivePaused] = useState<boolean | null>(null);
  const [liveReplyState, setLiveReplyState] = useState<LiveReplyState>(EMPTY_REPLY);
  const [liveWindows, setLiveWindows] = useState<readonly LiveWindowNote[]>([]);
  const [failures, setFailures] = useState<readonly FailureShown[]>([]);
  const [dismissed, setDismissed] = useState<ReadonlySet<number>>(new Set());
  const [behind, setBehind] = useState(0);
  const [followProblem, setFollowProblem] = useState<string | null>(null);

  const liveTurnId = liveTurnState?.chat === chat ? liveTurnState.turn : null;
  const liveRun = liveRunState?.chat === chat ? liveRunState.pulse : null;
  const liveReply = liveReplyState.chat === chat ? liveReplyState : EMPTY_REPLY;

  // Top action controls state.
  const [stopping, setStopping] = useState(false);
  const [stoppingOwed, setStoppingOwed] = useState(false);
  const [pausing, setPausing] = useState(false);
  const [controlMsg, setControlMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [steerText, setSteerText] = useState("");
  const [steering, setSteering] = useState(false);
  const [steerStatus, setSteerStatus] = useState<{ ok: boolean; text: string } | null>(null);

  // On-demand bounded piece trace state (unmounted & cleared on close).
  const [openPieces, setOpenPieces] = useState<ReadonlySet<string>>(new Set());
  const [pieceTraces, setPieceTraces] = useState<ReadonlyMap<string, BoundedPieceTrace>>(new Map());
  const openPiecesRef = useRef(openPieces);
  openPiecesRef.current = openPieces;
  const pieceTracesRef = useRef(pieceTraces);
  pieceTracesRef.current = pieceTraces;
  const liveTurnRef = useRef<string | null>(null);
  liveTurnRef.current = liveTurnId;
  const liveRunIdRef = useRef<string | null>(null);
  liveRunIdRef.current = liveRun?.run ?? null;

  // Reset per-chat state when switching chats.
  useEffect(() => {
    liveTurnRef.current = null;
    liveRunIdRef.current = null;
    setPulse(0);
    setFolderStamp(0);
    setLiveTurnState(null);
    setLiveRunState(null);
    setLivePaused(null);
    setLiveReplyState(EMPTY_REPLY);
    setLiveWindows([]);
    setFailures([]);
    setDismissed(new Set());
    setBehind(0);
    setFollowProblem(null);
    setStopping(false);
    setStoppingOwed(false);
    setPausing(false);
    setControlMsg(null);
    setSteerText("");
    setSteering(false);
    setSteerStatus(null);
    setOpenPieces(new Set());
    setPieceTraces(new Map());
  }, [chat]);

  // Single `client.follow(chat, ...)` subscription for the entire Live page.
  useEffect(() => {
    return app.client.follow(chat, {
      events(events: readonly LiveEvent[], missed) {
        let shouldPulse = missed !== null;
        let folderChanged = false;
        const newFailures: FailureShown[] = [];
        const newWindows: LiveWindowNote[] = [];

        for (const event of events) {
          if (event.kind === "handler_failed") {
            newFailures.push({ seq: event.seq, at: event.at, ...event.data });
            continue;
          }
          if (event.kind === "delta") {
            // Never fold streaming token deltas into a giant in-memory agent tree on LivePage.
            continue;
          }
          if (event.kind === "reply") {
            const data = event.data;
            setLiveReplyState((prev) => applyReplyPiece(prev, chat, data));
            continue;
          }
          if (event.kind === "folder") {
            folderChanged = true;
            continue;
          }
          if (event.kind === "state") {
            shouldPulse = true;
            continue;
          }
          if (event.kind === "trace" && isRecord(event.data)) {
            shouldPulse = true;
            const rec = event.data;
            const scope = isRecord(rec.scope) ? rec.scope : null;
            const turn = scope !== null && typeof scope.turn === "string" ? scope.turn : null;
            const run = typeof rec.run === "string" ? rec.run : null;
            const at = typeof rec.at === "number" ? rec.at : Date.now();
            const ev: Record<string, unknown> | null = isRecord(rec.event) ? rec.event : null;
            const kind = ev !== null && typeof ev.kind === "string" ? ev.kind : null;

            if (turn !== null && turn !== liveTurnRef.current) {
              liveTurnRef.current = turn;
              liveRunIdRef.current = null;
              setLiveTurnState({ chat, turn });
              setLiveReplyState(EMPTY_REPLY);
              setLivePaused(null);
              setControlMsg(null);
              setOpenPieces(new Set());
              setPieceTraces(new Map());
            }

            if (kind === "run_started" && run !== null && turn !== null) {
              if (liveRunIdRef.current !== run) {
                liveRunIdRef.current = run;
                setLiveReplyState((prev) => (prev.chat === chat && prev.run === run ? prev : { ...EMPTY_REPLY, chat, run }));
              }
              setLiveRunState({ chat, pulse: { run, turn, active: true, startedAt: at, endedAt: null, status: null, error: null } });
              setLivePaused(false);
            } else if (kind === "run_ended" && run !== null && turn !== null) {
              const outcome = isRecord(ev?.outcome) ? ev.outcome : null;
              const rawStatus = typeof outcome?.status === "string" ? outcome.status : "released";
              const status: LiveRunPulse["status"] =
                rawStatus === "released" || rawStatus === "no-reply" || rawStatus === "stopped" || rawStatus === "limit" || rawStatus === "failed"
                  ? rawStatus
                  : "released";
              const errObj = isRecord(outcome?.error) ? outcome.error : null;
              const errMsg = typeof errObj?.detail === "string" ? errObj.detail : typeof errObj?.code === "string" ? errObj.code : null;
              setLiveRunState((prev) => {
                const prevPulse = prev?.chat === chat ? prev.pulse : null;
                return {
                  chat,
                  pulse: {
                    run,
                    turn,
                    active: false,
                    startedAt: prevPulse?.run === run ? prevPulse.startedAt : at,
                    endedAt: at,
                    status,
                    error: errMsg,
                  },
                };
              });
              setLivePaused(false);
            } else if (kind === "paused") {
              setLivePaused(true);
            } else if (kind === "resumed") {
              setLivePaused(false);
            } else if (kind === "window_changed" && typeof ev?.window === "string" && typeof ev?.op === "string") {
              const agent = isRecord(rec.agent) ? rec.agent : null;
              const by = typeof agent?.key === "string" ? agent.key : typeof agent?.definition === "string" ? agent.definition : "owner";
              const seq = typeof rec.seq === "number" ? rec.seq : at;
              newWindows.push({ key: `${run ?? "w"}:${seq}:${ev.window}`, window: ev.window, op: ev.op, by, at });
            }
          }
        }

        if (newFailures.length > 0) {
          setFailures((prev) => [...prev, ...newFailures].slice(-Math.max(1, keepFailuresRef.current)));
        }
        if (newWindows.length > 0) {
          setLiveWindows((prev) => [...prev, ...newWindows].slice(-40));
        }
        if (missed !== null) {
          setBehind((n) => n + missed.to - missed.from + 1);
        }
        if (folderChanged) {
          setFolderStamp((n) => n + 1);
        }
        if (shouldPulse) {
          setPulse((n) => n + 1);
        }
      },
      reset() {
        setFollowProblem(null);
        setPulse((n) => n + 1);
      },
      refused(words) {
        setFollowProblem(words);
      },
    });
  }, [chat, app.client]);

  // Throttled primary snapshot: latest turn id + `turn?trace=none` + `ledger` + `live` (ZERO `trace=all`!).
  const snapRead = useThrottledRead<ChatLiveSnapshot>(
    async () => {
      const listed = replyOf(await app.client.call("GET /api/v1/chats/:chat/turns", { chat }, { query: { limit: 1 } }));
      const turnId = liveTurnRef.current ?? listed.turns[0]?.id ?? null;
      if (turnId === null) {
        return { chat, turnId: null, turn: null, ledger: null, liveStatus: null };
      }
      const [turnRes, ledgerRes] = await Promise.all([
        app.client
          .call("GET /api/v1/chats/:chat/turns/:turn", { chat, turn: turnId }, { query: { trace: "none" } })
          .then(replyOf)
          .catch(() => null),
        app.client
          .call("GET /api/v1/chats/:chat/turns/:turn/ledger", { chat, turn: turnId })
          .then(replyOf)
          .catch(() => null),
      ]);
      const maybeRunning =
        turnRes?.status === "running" ||
        ledgerRes?.active === true ||
        ledgerRes?.state === "open" ||
        ledgerRes?.state === "replied" ||
        (ledgerRes?.pieces.some((p) => p.state === "working" || p.state === "waiting") ?? false);
      const liveStatus = maybeRunning
        ? await app.client
            .call("GET /api/v1/chats/:chat/turns/:turn/live", { chat, turn: turnId })
            .then(replyOf)
            .catch(() => null)
        : null;
      return { chat, turnId, turn: turnRes, ledger: ledgerRes, liveStatus };
    },
    [chat, liveTurnId],
    [pulse],
    app.timers,
    LIVE_REFETCH_THROTTLE_MS,
  );

  // Throttled live runs / waits read.
  const liveRunsRead = useThrottledRead<LiveRunsReply | null>(
    () =>
      app.client
        .call("GET /api/v1/live/runs", {}, { query: { chat } })
        .catch(() => null),
    [chat],
    [pulse],
    app.timers,
    LIVE_REFETCH_THROTTLE_MS,
  );

  // Throttled background / chat jobs summary list (NO full job traces fetched!).
  const jobsRead = useThrottledRead<JobRow[]>(
    async () => {
      try {
        const [going, recent] = await Promise.all([
          walk(app.client, "GET /api/v1/jobs", {}, { query: { chat, state: "queued,held,running,asking,interrupted" } }),
          app.client.call("GET /api/v1/jobs", {}, { query: { chat, limit: 5 } }).then((page) => page.items),
        ]);
        const seen = new Set<string>();
        const out: JobRow[] = [];
        for (const j of [...going, ...recent]) {
          if (seen.has(j.id)) continue;
          seen.add(j.id);
          out.push(j);
        }
        return out;
      } catch {
        return [];
      }
    },
    [chat],
    [pulse],
    app.timers,
    LIVE_REFETCH_THROTTLE_MS,
  );

  const chatSnap = snapRead.value?.chat === chat ? snapRead.value : null;
  const turnId = liveTurnId ?? chatSnap?.turnId ?? null;
  const snap = turnId !== null && chatSnap?.turnId === turnId ? chatSnap : null;
  const turn = snap?.turn ?? null;
  const ledger = snap?.ledger ?? null;
  const liveStatus = snap?.liveStatus ?? null;
  const liveRuns = liveRunsRead.value ?? null;
  const jobs = jobsRead.value ?? [];

  // Clear `liveReply.run` once a matching `snap` for that run settles or `savedReplyText` catches up.
  useEffect(() => {
    const activeRun = liveReply.run;
    if (activeRun === null || snap === null || snap.turn === null) return;
    const matchedRun = snap.turn.runs.find((r) => r.run === activeRun || r.id === activeRun);
    if (matchedRun === undefined) return;
    const savedLen = (snap.turn.reply.text ?? "").length;
    const runSettled = matchedRun.status !== "running";
    const caughtUp = liveReply.text.length > 0 && savedLen >= liveReply.text.length;
    if (runSettled || caughtUp) {
      setLiveReplyState((prev) => (prev.chat === chat && prev.run === activeRun ? { ...prev, run: null } : prev));
    }
  }, [chat, snap, liveReply.run, liveReply.text.length]);

  const phase = livePhaseOf({ ledger, turn, liveStatus, liveRun });
  const hasActivePieces = ledger?.pieces.some((p) => p.state === "working" || p.state === "waiting") ?? false;
  const isActive =
    liveStatus?.running === true ||
    ledger?.active === true ||
    hasActivePieces ||
    liveRun?.active === true ||
    turn?.status === "running";
  const paused = livePaused ?? liveStatus?.paused ?? false;
  const groupedOwed = groupOwedItems(ledger?.owed ?? []);
  const hasOwedActive =
    groupedOwed.done < groupedOwed.total ||
    (ledger?.pieces.some((p) => p.owed && (p.state === "working" || p.state === "waiting")) ?? false);

  const now = useNow(isActive);

  // Fetch one piece's bounded (`?tail=60`) or full trace on demand.
  const fetchPieceTrace = (pieceId: string, full: boolean): void => {
    if (turnId === null) return;
    setPieceTraces((prev) => {
      const next = new Map(prev);
      const cur = prev.get(pieceId);
      next.set(pieceId, { loading: true, data: cur?.data ?? null, problem: null, full });
      return next;
    });
    const req = full
      ? app.client.call("GET /api/v1/chats/:chat/turns/:turn/pieces/:piece/trace", { chat, turn: turnId, piece: pieceId })
      : app.client.call("GET /api/v1/chats/:chat/turns/:turn/pieces/:piece/trace", { chat, turn: turnId, piece: pieceId }, { query: { tail: LIVE_PIECE_TRACE_TAIL } });
    req.then(replyOf).then(
      (data) => {
        if (!openPiecesRef.current.has(pieceId)) return;
        setPieceTraces((prev) => {
          const next = new Map(prev);
          next.set(pieceId, { loading: false, data, problem: null, full });
          return next;
        });
      },
      (error: unknown) => {
        if (!openPiecesRef.current.has(pieceId)) return;
        setPieceTraces((prev) => {
          const next = new Map(prev);
          const cur = prev.get(pieceId);
          next.set(pieceId, { loading: false, data: cur?.data ?? null, problem: errorWords(error), full });
          return next;
        });
      },
    );
  };

  // Toggle piece inspection: fetches bounded trace on open, completely unmounts & clears trace state on close.
  const togglePiece = (pieceId: string): void => {
    if (openPiecesRef.current.has(pieceId)) {
      setOpenPieces((prev) => {
        const next = new Set(prev);
        next.delete(pieceId);
        return next;
      });
      setPieceTraces((prev) => {
        if (!prev.has(pieceId)) return prev;
        const next = new Map(prev);
        next.delete(pieceId);
        return next;
      });
      return;
    }
    setOpenPieces((prev) => {
      const next = new Set(prev);
      next.add(pieceId);
      return next;
    });
    fetchPieceTrace(pieceId, false);
  };

  // Keep any open *active* piece's bounded trace refreshed gently when ledger refreshes.
  const lastPieceRefresh = useRef(0);
  useEffect(() => {
    if (turnId === null || ledger === null || openPiecesRef.current.size === 0) return;
    const t = app.timers.now();
    if (t - lastPieceRefresh.current < LIVE_REFETCH_THROTTLE_MS) return;
    const activeIds = new Set(ledger.pieces.filter((p) => p.state === "working" || p.state === "waiting").map((p) => p.id));
    let refreshed = false;
    for (const id of openPiecesRef.current) {
      if (activeIds.has(id)) {
        const cur = pieceTracesRef.current.get(id);
        if (cur?.loading !== true) {
          fetchPieceTrace(id, cur?.full === true);
          refreshed = true;
        }
      }
    }
    if (refreshed) lastPieceRefresh.current = t;
  }, [pulse, ledger]);

  // Action handlers.
  const openTurn = (target: string): void => {
    app.go({ page: "turns", chat, at: [target] });
  };

  const pressStop = (): void => {
    if (turnId === null || stopping) return;
    setStopping(true);
    setControlMsg(null);
    app.client
      .call("POST /api/v1/chats/:chat/turns/:turn/stop", { chat, turn: turnId })
      .then(replyOf)
      .then(
        (ans) => {
          setStopping(false);
          setControlMsg({ ok: true, text: ans.stopped ? "Stopped." : "Nothing was running." });
          snapRead.again();
        },
        (error: unknown) => {
          setStopping(false);
          setControlMsg({ ok: false, text: errorWords(error) });
        },
      );
  };

  const pressStopOwed = (): void => {
    if (turnId === null || stoppingOwed) return;
    setStoppingOwed(true);
    setControlMsg(null);
    app.client
      .call("POST /api/v1/chats/:chat/turns/:turn/stop", { chat, turn: turnId }, { query: { only: "owed" } })
      .then(replyOf)
      .then(
        (ans) => {
          setStoppingOwed(false);
          setControlMsg({ ok: true, text: ans.stopped ? "Stopped what this turn still owed." : "No owed work of this turn was running." });
          snapRead.again();
        },
        (error: unknown) => {
          setStoppingOwed(false);
          setControlMsg({ ok: false, text: errorWords(error) });
        },
      );
  };

  const pressPauseResume = (resume: boolean): void => {
    if (turnId === null || pausing) return;
    setPausing(true);
    setControlMsg(null);
    const route = resume ? "POST /api/v1/chats/:chat/turns/:turn/resume" : "POST /api/v1/chats/:chat/turns/:turn/pause";
    app.client
      .call(route, { chat, turn: turnId })
      .then(replyOf)
      .then(
        () => {
          setPausing(false);
          setLivePaused(!resume);
          setControlMsg({ ok: true, text: resume ? "Resumed." : "Held before its next model call; the one in flight finishes." });
          snapRead.again();
        },
        (error: unknown) => {
          setPausing(false);
          setControlMsg({ ok: false, text: errorWords(error) });
        },
      );
  };

  const sendSteer = (): void => {
    const trimmed = steerText.trim();
    if (turnId === null || steering || trimmed === "") return;
    setSteering(true);
    setSteerStatus(null);
    app.client
      .call("POST /api/v1/chats/:chat/turns/:turn/say", { chat, turn: turnId }, { body: { text: trimmed } })
      .then(replyOf)
      .then(
        (res) => {
          setSteering(false);
          if (res.done === true) {
            setSteerText("");
            setSteerStatus({ ok: true, text: "Said: the Author hears it at its next step." });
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

  // Derived metrics & piece groupings.
  const usage: Usage = ledger?.usage ?? turn?.usage ?? NO_USAGE;
  const startedAt =
    ledger !== null && ledger.pieces.length > 0
      ? Math.min(...ledger.pieces.map((p) => p.started))
      : (turn?.timings.started ?? liveRun?.startedAt ?? ledger?.message.received ?? null);
  const endedAt = isActive
    ? null
    : ledger !== null && ledger.pieces.length > 0
      ? Math.max(...ledger.pieces.map((p) => p.ended ?? p.started))
      : (turn?.timings.ended ?? liveRun?.endedAt ?? null);
  const elapsedMs = startedAt === null ? null : Math.max(0, (endedAt ?? now) - startedAt);

  const pieces = ledger?.pieces ?? [];
  const activePieces = pieces.filter((p) => p.state === "working" || p.state === "waiting");
  const failedPieces = pieces.filter((p) => p.state === "failed");
  const completedPieces = pieces.filter((p) => p.state === "done" || p.state === "stopped");

  const waiting = ledger === null ? { primary: null, multi: [] } : waitingOnSummary(ledger, now);
  const activeOwedSummary =
    phase.kind === "settling" && activePieces.length > 0
      ? (() => {
          const laneNames: string[] = [];
          let takeInActive = 0;
          for (const p of activePieces) {
            const key = (p.key ?? p.definition).replace(/^@/, "");
            if (p.definition === "character" || p.definition === "ensemble" || key.startsWith("character:") || key.startsWith("ensemble:")) {
              takeInActive += 1;
            } else {
              const name = ledgerNameOf(ledger, p.key ?? p.agent, { definition: p.definition, plays: p.plays });
              if (!laneNames.includes(name)) laneNames.push(name);
            }
          }
          if (takeInActive > 0) laneNames.push(`${takeInActive} character ${takeInActive === 1 ? "take-in" : "take-ins"}`);
          return laneNames.length > 0 ? `Working on: ${laneNames.join(", ")}` : null;
        })()
      : null;

  // Reply text merges live streaming buffer with `turn?trace=none`'s saved reply.
  const savedReplyText = turn?.reply.text ?? "";
  const replyText =
    liveReply.run !== null && liveReply.text.length > 0
      ? liveReply.text
      : liveReply.text.length >= savedReplyText.length
        ? liveReply.text
        : savedReplyText;
  const replyProgress =
    liveReply.run !== null && liveReply.progress.length > 0
      ? liveReply.progress
      : liveReply.progress.length >= (turn?.reply.progress.length ?? 0)
        ? liveReply.progress
        : (turn?.reply.progress ?? []);
  const parts = ledger?.parts ?? [];
  const hasReplySection = parts.length > 0 || replyText !== "" || replyProgress.length > 0;
  const replyExpandedByDefault = ledger === null || ledger.state === "open" || (liveReply.run !== null && liveReply.text.length > 0);

  const hasWaitInfo =
    waiting.primary !== null ||
    activeOwedSummary !== null ||
    (liveRuns?.runs.some((r) => r.waiting !== undefined) ?? false) ||
    (liveRuns?.waits.length ?? 0) > 0 ||
    (liveRuns?.live.length ?? 0) > 0 ||
    (liveRuns?.tasks.length ?? 0) > 0;

  const shownFailures = failures.filter((f) => !dismissed.has(f.seq));
  const problem = followProblem ?? snapRead.problem;
  const hasAnyTurn = turnId !== null;

  return (
    <div class="lre-stack rpe-page" data-page="live" data-live-mode="ledger">
      <PageHeader title="Live" subtitle="Watch what runs in this chat as it runs." />

      {problem === null ? null : (
        <Banner tone="neg" icon="alert" title="Part of this chat could not be read">
          <span>{problem}</span>
        </Banner>
      )}

      <FailureLines failures={shownFailures} onOpenTurn={openTurn} onDismiss={(seq) => setDismissed((held) => new Set([...held, seq]))} />

      {behind === 0 ? null : (
        <Banner
          tone="warn"
          icon="alert"
          title="This view fell behind and refreshed"
          actions={
            turnId === null ? undefined : (
              <Button size="sm" onClick={() => openTurn(turnId)}>
                Turn page
              </Button>
            )
          }
        >
          <span>{counted(behind, "event")} were skipped while catching up; the ledger has been refreshed.</span>
        </Banner>
      )}

      {!hasAnyTurn ? (
        <>
          {snapRead.loading ? (
            <p class="lre-muted rpe-line">Reading this chat's turns…</p>
          ) : problem === null ? (
            <Empty icon="pulse" title="No turn has run on RPE in this chat yet">
              <span>When one starts, it shows here as it runs.</span>
            </Empty>
          ) : null}
          {liveRuns === null ? null : (
            <WaitStatusList
              waiting={liveRuns.runs.find((r) => r.waiting !== undefined)?.waiting ?? null}
              waits={liveRuns.waits}
              live={liveRuns.live}
              tasks={liveRuns.tasks}
            />
          )}
          <StandingSessions chat={chat} touched={pulse} />
        </>
      ) : (
        <>
          {/* 1. Top Turn Status & Action Card */}
          <div class="rpe-live-card" data-live-status-card data-turn={turnId}>
            <div class="lre-spread rpe-wrap">
              <span class="lre-inline rpe-wrap">
                <span data-live-phase={phase.kind}>
                  <Badge tone={phase.tone}>{phase.label}</Badge>
                </span>
                {paused ? <Badge tone="warn">Paused</Badge> : null}
              </span>
              <Button size="sm" variant="ghost" onClick={() => openTurn(turnId)}>
                Turn page
              </Button>
            </div>

            <div class="rpe-stats lre-num" data-live-metrics>
              {elapsedMs === null ? null : <span>{duration(elapsedMs)}</span>}
              <span>{counted(usage.calls, "call")}</span>
              <span>{tokenWords(usage)}</span>
              {usage.calls > 0 || usage.cost !== undefined ? <span>{usageCostWords(usage)}</span> : null}
            </div>

            {liveRun?.error !== null && liveRun?.error !== undefined && !isActive ? (
              <p class="lre-neg rpe-line">{liveRun.error}</p>
            ) : turn?.error !== null && turn?.error !== undefined && !isActive ? (
              <p class="lre-neg rpe-line">{turn.error}</p>
            ) : null}

            {/* Immediate Controls Row */}
            {isActive || hasOwedActive || phase.kind === "stopped" || phase.kind === "failed" ? (
              <div class="lre-inline rpe-wrap" data-live-controls>
                {isActive ? (
                  paused ? (
                    <Button size="sm" busy={pausing} onClick={() => pressPauseResume(true)}>
                      Resume
                    </Button>
                  ) : (
                    <Button size="sm" variant="ghost" busy={pausing} onClick={() => pressPauseResume(false)}>
                      Pause
                    </Button>
                  )
                ) : null}
                {isActive ? (
                  <Button size="sm" variant="danger" busy={stopping} onClick={pressStop}>
                    {stopping ? "Stopping…" : "Stop"}
                  </Button>
                ) : null}
                {hasOwedActive ? (
                  <Button size="sm" variant="danger" busy={stoppingOwed} onClick={pressStopOwed}>
                    Stop what is owed
                  </Button>
                ) : null}
                {!isActive && (phase.kind === "stopped" || phase.kind === "failed") ? (
                  <Button size="sm" variant="primary" onClick={() => openTurn(turnId)}>
                    Resume on Turn page
                  </Button>
                ) : null}
              </div>
            ) : null}

            {controlMsg === null ? null : (
              <span class={controlMsg.ok ? "rpe-meta" : "lre-neg rpe-line"} role="status" data-live-control-status>
                {controlMsg.text}
              </span>
            )}

            {/* Compact inline Steer the Author right at the top while active */}
            {isActive ? (
              <div class="lre-stack" data-live-steer>
                <div class="rpe-live-steer">
                  <textarea
                    class="lre-input"
                    rows={1}
                    aria-label="Steer the Author"
                    placeholder="Steer the Author…"
                    value={steerText}
                    disabled={steering}
                    onInput={(e) => setSteerText((e.currentTarget as HTMLTextAreaElement).value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.shiftKey) {
                        e.preventDefault();
                        sendSteer();
                      }
                    }}
                  />
                  <Button size="sm" variant="primary" busy={steering} disabled={steering || steerText.trim() === ""} onClick={sendSteer}>
                    Steer
                  </Button>
                </div>
                {steerStatus === null ? null : (
                  <span class={steerStatus.ok ? "rpe-meta" : "lre-neg rpe-line"} role="status" data-live-steer-status>
                    {steerStatus.text}
                  </span>
                )}
              </div>
            ) : null}
          </div>

          {/* 2. "Happening Right Now" Bottleneck & Waits */}
          {!hasWaitInfo ? null : (
            <Section id="live-now" title="Happening right now">
              <div class="lre-stack" data-live-now>
                {waiting.primary === null ? null : (
                  <p class="rpe-line" data-waiting-primary>
                    {waiting.primary.sentence}
                  </p>
                )}
                {waiting.multi.map((m) => (
                  <p key={m.who} class="rpe-meta" data-waiting-multi>
                    {m.sentence}
                  </p>
                ))}
                {activeOwedSummary === null ? null : (
                  <p class="rpe-line" data-active-owed-summary>
                    {activeOwedSummary}
                  </p>
                )}
                {liveRuns === null ? null : (
                  <WaitStatusList
                    waiting={liveRuns.runs.find((r) => r.waiting !== undefined)?.waiting ?? null}
                    waits={liveRuns.waits}
                    live={liveRuns.live}
                    tasks={liveRuns.tasks}
                  />
                )}
              </div>
            </Section>
          )}

          {/* 3. Post-Reply Settling (Owed) Progress Card */}
          {groupedOwed.total === 0 ? null : (
            <Section
              id="live-owed"
              title={
                groupedOwed.done < groupedOwed.total
                  ? `Post-reply settling: ${groupedOwed.done} of ${groupedOwed.total} complete`
                  : `All post-reply work settled (${groupedOwed.total} of ${groupedOwed.total})`
              }
            >
              <div class="lre-stack" data-live-owed>
                <div class="rpe-gauge" aria-hidden="true">
                  <div class="rpe-gauge-held" style={{ width: `${Math.round((groupedOwed.done / Math.max(1, groupedOwed.total)) * 100)}%` }} />
                </div>
                {groupedOwed.lanes.length > 0 ? (
                  <div class="lre-stack" data-live-owed-lanes>
                    {groupedOwed.lanes.map((item) => {
                      const laneLabel = `@${item.lane.replace(/^@/, "")}`;
                      const badge = owedStatusBadge(item.status);
                      return (
                        <div key={`${item.lane}:${item.item}`} class="rpe-live-owed-row" data-owed-lane={item.lane}>
                          <span class="rpe-line">
                            <strong>{laneLabel}</strong>
                            {item.item !== item.lane ? ` · ${item.item}` : ""}
                          </span>
                          <Badge tone={badge.tone}>{badge.words}</Badge>
                        </div>
                      );
                    })}
                  </div>
                ) : null}
                {groupedOwed.takeIns.length > 0 ? (
                  <div data-live-owed-takeins>
                    <Disclosure
                      summary={
                        <span class="lre-inline rpe-wrap">
                          <span>{`Character take-in: ${groupedOwed.takeInsDone} of ${groupedOwed.takeIns.length} done`}</span>
                          <Badge
                            tone={
                              groupedOwed.takeInsDone === groupedOwed.takeIns.length
                                ? "pos"
                                : groupedOwed.takeInsWorking > 0
                                  ? "accent"
                                  : "warn"
                            }
                          >
                            {groupedOwed.takeInsDone === groupedOwed.takeIns.length
                              ? "done"
                              : groupedOwed.takeInsWorking > 0
                                ? `${groupedOwed.takeInsWorking} working`
                                : "open"}
                          </Badge>
                        </span>
                      }
                    >
                      <div class="lre-stack">
                        {groupedOwed.takeIns.map((item) => {
                          const who = ledgerNameOf(ledger, item.person ?? item.lane);
                          const badge = owedStatusBadge(item.status);
                          return (
                            <div key={`${item.lane}:${item.item}`} class="rpe-live-owed-row">
                              <span class="rpe-line">{who}</span>
                              <Badge tone={badge.tone}>{badge.words}</Badge>
                            </div>
                          );
                        })}
                      </div>
                    </Disclosure>
                  </div>
                ) : null}
              </div>
            </Section>
          )}

          {/* 4. Reply Draft & Parts */}
          {!hasReplySection ? null : (
            <Section id="live-reply" title="Reply">
              <div class="lre-stack" data-live-reply>
                {parts.length === 0 ? null : (
                  <div class="rpe-live-pills" data-live-reply-parts>
                    {parts.map((part) => {
                      const writer =
                        part.by === null
                          ? "Author"
                          : ledgerNameOf(ledger, part.by.key ?? part.by.definition, { definition: part.by.definition, plays: part.by.plays ?? null });
                      return (
                        <span key={part.part} class="rpe-live-pill">
                          <strong>{part.part}</strong>
                          <span class="rpe-meta">{`${writer} · ${num(part.length)} chars`}</span>
                          {part.releasedAt !== null ? <Badge tone="pos">out</Badge> : <Badge tone="accent">draft</Badge>}
                        </span>
                      );
                    })}
                  </div>
                )}
                {replyProgress.length === 0 ? null : (
                  <ul class="rpe-progress">
                    {replyProgress.map((line, i) => (
                      <li key={i}>{line}</li>
                    ))}
                  </ul>
                )}
                {replyText === "" ? null : replyExpandedByDefault ? (
                  <pre class={isActive ? "rpe-pre prose rpe-stream" : "rpe-pre prose"} data-live-reply-text>
                    {replyText}
                  </pre>
                ) : (
                  <Disclosure summary={`Reply text (${num(replyText.length)} chars)`} defaultOpen={false}>
                    <pre class="rpe-pre prose" data-live-reply-text>
                      {replyText}
                    </pre>
                  </Disclosure>
                )}
              </div>
            </Section>
          )}

          {/* 5. Pieces — Active Now First, Failed Next, Completed Collapsed, On-Demand Bounded Trace */}
          {ledger === null || pieces.length === 0 ? null : (
            <Section id="live-pieces" title="Work" aside={<span class="rpe-meta lre-num">{`${activePieces.length} active · ${completedPieces.length} done`}</span>}>
              <div class="lre-stack" data-live-pieces>
                {activePieces.length > 0 ? (
                  <div class="lre-stack" data-live-active-pieces>
                    <p class="rpe-caption">{`Active now (${activePieces.length})`}</p>
                    <ul class="lre-rowlist">
                      {activePieces.map((piece) => (
                        <LivePieceRow
                          key={piece.id}
                          ledger={ledger}
                          piece={piece}
                          now={now}
                          open={openPieces.has(piece.id)}
                          trace={pieceTraces.get(piece.id)}
                          notices={notices}
                          onToggle={() => togglePiece(piece.id)}
                          onLoadFull={() => fetchPieceTrace(piece.id, true)}
                        />
                      ))}
                    </ul>
                  </div>
                ) : null}

                {failedPieces.length > 0 ? (
                  <div class="lre-stack" data-live-failed-pieces>
                    <p class="rpe-caption">{`Failed (${failedPieces.length})`}</p>
                    <ul class="lre-rowlist">
                      {failedPieces.map((piece) => (
                        <LivePieceRow
                          key={piece.id}
                          ledger={ledger}
                          piece={piece}
                          now={now}
                          open={openPieces.has(piece.id)}
                          trace={pieceTraces.get(piece.id)}
                          notices={notices}
                          onToggle={() => togglePiece(piece.id)}
                          onLoadFull={() => fetchPieceTrace(piece.id, true)}
                        />
                      ))}
                    </ul>
                  </div>
                ) : null}

                {completedPieces.length > 0 ? (
                  <div data-live-completed-pieces>
                    <Disclosure summary={`Completed pieces (${completedPieces.length})`}>
                      <ul class="lre-rowlist">
                        {completedPieces.map((piece) => (
                          <LivePieceRow
                            key={piece.id}
                            ledger={ledger}
                            piece={piece}
                            now={now}
                            open={openPieces.has(piece.id)}
                            trace={pieceTraces.get(piece.id)}
                            notices={notices}
                            onToggle={() => togglePiece(piece.id)}
                            onLoadFull={() => fetchPieceTrace(piece.id, true)}
                          />
                        ))}
                      </ul>
                    </Disclosure>
                  </div>
                ) : null}
              </div>
            </Section>
          )}

          {/* 6. Secondary Drawers at Bottom */}
          <StandingSessions chat={chat} touched={pulse} />

          {liveWindows.length === 0 ? null : (
            <Section id="live-windows" title="Shared windows">
              <Disclosure summary={`Window changes (${liveWindows.length})`}>
                <ul class="rpe-reports">
                  {liveWindows.map((w) => (
                    <li key={w.key}>{`${w.by} ${w.op} window ${w.window}`}</li>
                  ))}
                </ul>
              </Disclosure>
            </Section>
          )}

          {jobs.length === 0 ? null : (
            <Section id="live-jobs" title="Background jobs" aside={<span class="rpe-meta lre-num">{jobs.length}</span>}>
              <Disclosure summary={`Jobs (${jobs.length})`} defaultOpen={jobs.some((j) => j.state === "running" || j.state === "asking")}>
                <div class="lre-stack">
                  {jobs.map((job) => (
                    <BackgroundJobCard key={job.id} job={job} now={now} notices={notices} onChanged={jobsRead.again} />
                  ))}
                </div>
              </Disclosure>
            </Section>
          )}

          <TurnFilesDrawer chat={chat} turn={turnId} stamp={folderStamp} />
        </>
      )}
    </div>
  );
}

/** Mobile-safe Live page for jobs of no chat (`chat === null`): fetches summaries only and loads job traces on demand. */
export function NoChatJobsLivePage() {
  const app = useApp();
  const notices = useNoticeLines(null);
  const [pulse, setPulse] = useState(0);
  const [followProblem, setFollowProblem] = useState<string | null>(null);

  useEffect(() => {
    return app.client.follow(LIVE_JOBS, {
      events() {
        setPulse((n) => n + 1);
      },
      reset() {
        setFollowProblem(null);
        setPulse((n) => n + 1);
      },
      refused(words) {
        setFollowProblem(words);
      },
    });
  }, [app.client]);

  const jobsRead = useThrottledRead<JobRow[]>(
    async () => {
      const [going, recent] = await Promise.all([
        walk(app.client, "GET /api/v1/jobs", {}, { query: { state: "queued,held,running,asking,interrupted" } }),
        app.client.call("GET /api/v1/jobs", {}, { query: { limit: 10 } }).then((page) => page.items),
      ]);
      const seen = new Set<string>();
      const out: JobRow[] = [];
      for (const j of [...going, ...recent]) {
        if (j.scope.chat !== undefined || seen.has(j.id)) continue;
        seen.add(j.id);
        out.push(j);
      }
      return out;
    },
    [],
    [pulse],
    app.timers,
    LIVE_REFETCH_THROTTLE_MS,
  );

  const liveRunsRead = useThrottledRead<LiveRunsReply | null>(
    () => app.client.call("GET /api/v1/live/runs", {}, {}).catch(() => null),
    [],
    [pulse],
    app.timers,
    LIVE_REFETCH_THROTTLE_MS,
  );

  const jobs = jobsRead.value ?? [];
  const anyActive = jobs.some((j) => j.state === "running" || j.state === "queued" || j.state === "held" || j.state === "asking" || j.state === "interrupted");
  const now = useNow(anyActive);
  const problem = followProblem ?? jobsRead.problem;

  return (
    <div class="lre-stack rpe-page" data-page="live" data-live-mode="jobs">
      <PageHeader title="Live" subtitle="Watch your jobs of no chat as they run." />
      {problem === null ? null : (
        <Banner tone="neg" icon="alert" title="Part of your jobs could not be read">
          <span>{problem}</span>
        </Banner>
      )}
      {jobs.length === 0 ? (
        jobsRead.loading ? (
          <p class="lre-muted rpe-line">Reading your jobs of no chat…</p>
        ) : problem === null ? (
          <Empty icon="pulse" title="None of your jobs of no chat runs now">
            <span>When one starts, it shows here as it runs.</span>
          </Empty>
        ) : null
      ) : (
        <div class="lre-stack">
          {jobs.map((job) => (
            <BackgroundJobCard key={job.id} job={job} now={now} notices={notices} onChanged={jobsRead.again} />
          ))}
        </div>
      )}
      {liveRunsRead.value === null ? null : (
        <WaitStatusList
          waiting={liveRunsRead.value.runs.find((r) => r.waiting !== undefined)?.waiting ?? null}
          waits={liveRunsRead.value.waits}
          live={liveRunsRead.value.live}
          tasks={liveRunsRead.value.tasks}
        />
      )}
    </div>
  );
}
