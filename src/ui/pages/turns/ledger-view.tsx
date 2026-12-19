// The ledger-backed Turn page (`4.01-means.md` §6.1, `4.01-tasks.md` §4.60 (a), §5.2):
// renders a turn directly from `TurnLedgerReply` without loading any trace records by default.
// Clicking a piece's row fetches and expands that piece's trace on demand via `GET .../pieces/:piece/trace`.
// Headings appear in the exact order of §5.2, each shown only when it holds something.

import type {
  ImprovisedActionAsk,
  LedgerImprovised,
  LedgerPiece,
  LedgerReplyPart,
  PieceTraceReply,
  TraceRecord,
  TurnLedgerReply,
  TurnLiveState,
} from "../../../shared/api";
import { sessionDisplayName } from "../../../shared/session-name";
import { Badge, Banner, Button, PageHeader, Section } from "../../../frontend/components";
import { HaltedOffer, type HaltedOfferProps } from "../../halted";
import { applyRecord, EMPTY_HISTORY, runsOf } from "../../live/types";
import type { NoticeLines } from "../../notice-words";
import { AgentTree } from "./history";
import { TURN_KIND_WORDS } from "../../live/turn-words";
import { cut, counted, duration, num, usageCostWords, when } from "../../words";
import type { SettleShown } from "./index";

/** State of one piece's on-demand trace read. */
export interface PieceTraceState {
  loading: boolean;
  data: PieceTraceReply | null;
  problem: string | null;
}

export interface LedgerTurnViewProps {
  ledger: TurnLedgerReply;
  number?: number;
  now: number;
  liveStatus?: TurnLiveState | null;
  notices?: NoticeLines;
  problem?: string | null;
  /** On-demand traces opened by the user, keyed by `piece.id`. Empty until a piece row is opened. */
  pieceTraces?: ReadonlyMap<string, PieceTraceState>;
  /** Currently expanded piece ids. */
  openPieces?: ReadonlySet<string>;
  onTogglePiece?(pieceId: string): void;
  onOpenCharacter?(characterId: string): void;
  onBack(): void;
  onLive?(): void;
  onRead?(): void;
  onStop?(): void;
  onPause?(): void;
  onResume?(): void;
  onStopOwed?(): void;
  stopping?: boolean;
  pausing?: boolean;
  stoppingOwed?: boolean;
  controlMessage?: string | null;
  settle?: { shown: SettleShown; running: boolean; onSettle(): void };
  halted?: Omit<HaltedOfferProps, "onOpenTurn">;
  onGoOn?(): void;
  /** Called when the player presses Accept, Mend, or Strike on an improvised row (§4.67 (e), §5.2). */
  onImprovised?(id: number, body: ImprovisedActionAsk): void;
  /** Id of the improvised row currently submitting an action, if any. */
  actingImprovised?: number | null;
  /** Controlled inline mend state for an improvised row (lifted to `TurnPage` so `LedgerTurnView` stays hook-free). */
  mendingImprovised?: { id: number; text: string } | null;
  onStartMend?(id: number, initial: string): void;
  onChangeMend?(text: string): void;
  onCancelMend?(): void;
  onStrikeFault?(faultId: string): void;
  /** Controlled inline "Steer the Author" state while the turn is running (lifted to `TurnPage` so `LedgerTurnView` stays hook-free). */
  steer?: {
    text: string;
    busy: boolean;
    status: { ok: boolean; text: string } | null;
    onChange(text: string): void;
    onSend(): void;
  };
}

/** Looks up a display name and optional Cast sheet character id from the ledger's pre-resolved name table. */
function nameEntryOf(ledger: TurnLedgerReply, raw: string | null | undefined, fallback?: { definition?: string | null; plays?: string | null }): { displayName: string; characterId?: string } {
  const clean = (raw ?? "").trim().replace(/^@/, "");
  if (clean !== "" && Object.hasOwn(ledger.names, clean)) {
    return ledger.names[clean]!;
  }
  const def = fallback?.definition ?? null;
  if (def !== null && def !== "" && Object.hasOwn(ledger.names, def)) {
    return ledger.names[def]!;
  }
  return {
    displayName: sessionDisplayName({
      key: clean || null,
      definition: def,
      plays: fallback?.plays ?? null,
    }),
  };
}

/** Human-readable name for a ledger piece. */
function pieceName(ledger: TurnLedgerReply, piece: LedgerPiece): { displayName: string; characterId?: string } {
  return nameEntryOf(ledger, piece.key ?? piece.agent, { definition: piece.definition, plays: piece.plays });
}

/** Exact §5.2 state line for a piece of work: working, waiting on {whom}, done, failed: {why}, stopped. */
export function pieceStateWords(ledger: TurnLedgerReply, piece: LedgerPiece): string {
  if (piece.state === "waiting") {
    if (piece.waitingOn.length > 0) {
      const whom = piece.waitingOn.map((w) => nameEntryOf(ledger, w).displayName).join(", ");
      return `waiting on ${whom}`;
    }
    return "waiting";
  }
  if (piece.state === "failed") {
    return `failed: ${piece.error ?? "unknown error"}`;
  }
  return piece.state;
}

/**
 * Exact §5.2 spend line for a piece of work: `"{calls} calls, {tokens} tokens, {time}"`.
 * Holds strictly to 4.87's ruling: a call cut short with spend unknown shows its estimate as an estimate,
 * never as money (`$`).
 */
export function pieceMetricsWords(piece: LedgerPiece, now: number): string {
  const calls = piece.usage.calls;
  const reportedTokens = piece.usage.input + piece.usage.cacheRead + piece.usage.cacheWrite + piece.usage.output;
  const ms = piece.ended === null ? Math.max(piece.ms, now - piece.started) : piece.ms;
  const est = piece.usage.estimated;
  const estTokens = est === undefined ? 0 : est.input + est.output;
  const unknownCutShort = piece.cutShort > 0 && est !== undefined && piece.usage.cost === undefined;

  let tokenPart: string;
  if (unknownCutShort && reportedTokens === 0) {
    tokenPart = `~${num(estTokens)} tokens (estimate)`;
  } else if (unknownCutShort && estTokens > 0) {
    tokenPart = `${num(reportedTokens)} tokens (+ ~${num(estTokens)} tokens estimate)`;
  } else if (est !== undefined && reportedTokens === 0 && estTokens > 0) {
    tokenPart = `~${num(estTokens)} tokens (estimate)`;
  } else {
    tokenPart = `${num(reportedTokens)} tokens`;
  }

  const base = `${counted(calls, "call")}, ${tokenPart}, ${duration(ms)}`;
  // Show known money only when cost is actually recorded; never render money for an unknown-spend cut-short estimate.
  if (piece.usage.cost !== undefined && !unknownCutShort) {
    return `${base} · ${usageCostWords(piece.usage, { cutShort: piece.cutShort > 0 })}`;
  }
  return base;
}

/**
 * Computes what the reply is currently waiting on while `ledger.state === "open"` (§5.2):
 * - Primary waiting line: `"The reply is waiting on {who}: {what}, for {time}."`
 * - Multi-waiter lines: `"{n} are waiting on {who}."` where more than one active piece waits on one head.
 */
export function waitingOnSummary(
  ledger: TurnLedgerReply,
  now: number,
): { primary: { who: string; what: string; time: string; sentence: string } | null; multi: { who: string; count: number; sentence: string }[] } {
  if (ledger.state !== "open") return { primary: null, multi: [] };
  const active = ledger.pieces.filter((p) => !p.owed && (p.state === "working" || p.state === "waiting"));
  if (active.length === 0) return { primary: null, multi: [] };

  // Count how many active pieces are waiting on each target key/head.
  const waitersByTarget = new Map<string, Set<string>>();
  for (const p of active) {
    const waiterKey = p.key ?? p.agent;
    for (const target of p.waitingOn) {
      const clean = target.trim().replace(/^@/, "");
      if (clean === "") continue;
      let set = waitersByTarget.get(clean);
      if (set === undefined) {
        set = new Set();
        waitersByTarget.set(clean, set);
      }
      set.add(waiterKey);
    }
    if (p.waitedOnBy.length > 0) {
      const selfKey = p.key ?? p.definition;
      let set = waitersByTarget.get(selfKey);
      if (set === undefined) {
        set = new Set();
        waitersByTarget.set(selfKey, set);
      }
      for (const w of p.waitedOnBy) set.add(w);
    }
  }

  const multi: { who: string; count: number; sentence: string }[] = [];
  for (const [target, waiters] of waitersByTarget) {
    if (waiters.size > 1) {
      const who = nameEntryOf(ledger, target).displayName;
      multi.push({ who, count: waiters.size, sentence: `${waiters.size} are waiting on ${who}.` });
    }
  }

  // Pick the leaf/bottleneck piece the reply is waiting on:
  // 1) An active working piece that others (especially the Author) are waiting on;
  // 2) Any active working non-Author piece;
  // 3) Any active piece waited on by others;
  // 4) The first active piece (e.g., Author itself working).
  const isAuthor = (p: LedgerPiece): boolean => p.definition === "author" || p.key === "author" || p.operation === "lead";
  const blocker =
    active.find((p) => p.state === "working" && p.waitedOnBy.length > 0) ??
    active.find((p) => p.state === "working" && !isAuthor(p)) ??
    active.find((p) => p.waitedOnBy.length > 0) ??
    active.find((p) => p.state === "working") ??
    active[0]!;

  // If the only active piece is waiting on someone else (who hasn't started a piece row yet), name that target.
  if (blocker.state === "waiting" && blocker.waitingOn.length > 0 && blocker.waitedOnBy.length === 0) {
    const target = blocker.waitingOn[0]!;
    const who = nameEntryOf(ledger, target).displayName;
    const what = blocker.purpose ?? blocker.window ?? "its answer";
    const time = duration(Math.max(0, now - blocker.started));
    return {
      primary: { who, what, time, sentence: `The reply is waiting on ${who}: ${what}, for ${time}.` },
      multi,
    };
  }

  const who = pieceName(ledger, blocker).displayName;
  const what = blocker.purpose ?? blocker.window ?? (blocker.operation === "lead" ? "the turn" : "its work");
  const time = duration(Math.max(blocker.ms, now - blocker.started));
  return {
    primary: { who, what, time, sentence: `The reply is waiting on ${who}: ${what}, for ${time}.` },
    multi,
  };
}

/** Finds table names associated with a reply part's beats (`Played at {table}`, §5.2). */
function tablesForPart(ledger: TurnLedgerReply, part: LedgerReplyPart): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const beat of part.beats) {
    for (const spot of ledger.spots) {
      if (spot.kind === "table" && spot.beat === beat) {
        const label = spot.spot || spot.key;
        if (!seen.has(label)) {
          seen.add(label);
          out.push(label);
        }
      }
    }
  }
  return out;
}

/** Renders one piece's on-demand trace records using the shared `AgentTree` view. */
function PieceTraceBody(props: { state: PieceTraceState | undefined; now: number; notices?: NoticeLines }) {
  const { state } = props;
  if (state === undefined || state.loading) {
    return <p class="lre-muted rpe-line">Reading this piece's trace…</p>;
  }
  if (state.problem !== null) {
    return <p class="lre-neg rpe-line">{state.problem}</p>;
  }
  const records: readonly TraceRecord[] = state.data?.trace ?? [];
  if (records.length === 0) {
    return <p class="lre-muted rpe-line">No trace records kept for this piece.</p>;
  }
  const model = records.reduce(applyRecord, EMPTY_HISTORY);
  const runs = runsOf(model, records[0]?.scope.turn ?? "");
  return (
    <div class="lre-stack" data-piece-trace={state.data?.piece ?? ""}>
      {runs.map((run) => (
        <AgentTree key={run.run} run={run} now={props.now} notices={props.notices} />
      ))}
    </div>
  );
}

/** Clickable character sheet name if `characterId` is known, else plain text. */
function PersonLabel(props: { name: string; characterId?: string; onOpenCharacter?(id: string): void }) {
  const { name, characterId, onOpenCharacter } = props;
  if (characterId !== undefined && onOpenCharacter !== undefined) {
    return (
      <Button size="sm" variant="ghost" onClick={() => onOpenCharacter(characterId)}>
        {name}
      </Button>
    );
  }
  return <strong>{name}</strong>;
}

/** One improvised row on the Turn page (`4.01-tasks.md` §5.2): "{what}, by {who}", "Near it: {near}", "Box: {box}", with Accept, Mend, Strike. */
function ImprovisedRow(props: {
  item: LedgerImprovised;
  busy: boolean;
  mending: { id: number; text: string } | null;
  onAction?(id: number, body: ImprovisedActionAsk): void;
  onStartMend?(id: number, initial: string): void;
  onChangeMend?(text: string): void;
  onCancelMend?(): void;
}) {
  const { item, busy, mending, onAction, onStartMend, onChangeMend, onCancelMend } = props;
  const isMending = mending !== null && mending.id === item.id;
  const draft = isMending ? mending.text : item.what;
  const status = item.status ?? "open";
  return (
    <li class="rpe-entry" data-improvised-id={item.id} data-improvised-status={status}>
      <div class="lre-inline rpe-wrap">
        <p class="rpe-line">{`${item.what}, by ${item.who}`}</p>
        {status !== "open" ? <Badge tone={status === "struck" ? "neg" : "pos"}>{status}</Badge> : null}
      </div>
      {item.near !== null && item.near !== "" ? <p class="rpe-meta">{`Near it: ${item.near}`}</p> : null}
      {item.box !== null && item.box !== "" ? <p class="rpe-meta">{`Box: ${item.box}`}</p> : null}
      {status === "open" ? (
        <div class="lre-stack">
          <div class="lre-inline rpe-wrap" data-improvised-presses={item.id}>
            <Button size="sm" variant="primary" busy={busy} disabled={busy} onClick={() => onAction?.(item.id, { action: "accept" })}>
              Accept
            </Button>
            <Button
              size="sm"
              disabled={busy}
              onClick={() => (isMending ? onCancelMend?.() : onStartMend?.(item.id, item.what))}
            >
              Mend
            </Button>
            <Button size="sm" variant="danger" busy={busy} disabled={busy} onClick={() => onAction?.(item.id, { action: "strike" })}>
              Strike
            </Button>
          </div>
          {isMending ? (
            <form
              class="lre-inline rpe-wrap"
              data-improvised-mend-form={item.id}
              onSubmit={(event) => {
                event.preventDefault();
                const text = draft.trim();
                if (text === "") return;
                onAction?.(item.id, { action: "mend", text });
                onCancelMend?.();
              }}
            >
              <input
                type="text"
                class="lre-input"
                aria-label={`Mend ${item.what}`}
                value={draft}
                disabled={busy}
                onInput={(event) => onChangeMend?.(event.currentTarget.value)}
              />
              <Button type="submit" size="sm" variant="primary" disabled={busy || draft.trim() === ""}>
                Save
              </Button>
              <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => onCancelMend?.()}>
                Cancel
              </Button>
            </form>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

/** The 13 ordered headings of `4.01-tasks.md` §5.2, each shown only when it holds something. */
export const LEDGER_HEADINGS = [
  "Waiting on",
  "The message",
  "The outline",
  "Work",
  "The reply",
  "Improvised",
  "Trials",
  "Promises",
  "Owed",
  "What landed otherwise",
  "Said to each person",
  "Written over a later turn",
  "The engine's faults",
] as const;

export function LedgerTurnView(props: LedgerTurnViewProps) {
  const { ledger, now } = props;
  const waiting = waitingOnSummary(ledger, now);
  const running = props.liveStatus?.running === true || ledger.active === true || ledger.pieces.some((p) => p.state === "working" || p.state === "waiting");
  const paused = props.liveStatus?.paused === true;
  const badgeLabel = running && ledger.state === "settled" ? "working" : ledger.state;
  const badgeTone = badgeLabel === "settled" ? "pos" : badgeLabel === "replied" || badgeLabel === "working" ? "accent" : "warn";
  const hasOwedActive = ledger.owed.some((o) => o.status === "open" || o.status === "begun") || ledger.pieces.some((p) => p.owed && (p.state === "working" || p.state === "waiting"));
  const hasMessage = ledger.message.text !== null || ledger.message.workflow !== null || ledger.message.feedback !== null || ledger.message.target !== null || ledger.message.kind !== "new";
  const engineOffText = props.notices?.get("engine_off_page") ?? "The engine's side is switched off by your own setting: nothing is staged, promised or delivered.";

  // Group `saidToPeople` by person in order of first speech.
  const speechByPerson = new Map<string, { personName: string; characterId?: string; lines: { fromName: string; text: string; at: number }[] }>();
  for (const s of ledger.saidToPeople) {
    let group = speechByPerson.get(s.personKey);
    if (group === undefined) {
      group = { personName: s.personName, ...(s.characterId !== undefined ? { characterId: s.characterId } : {}), lines: [] };
      speechByPerson.set(s.personKey, group);
    }
    group.lines.push({ fromName: s.fromName, text: s.text, at: s.at });
  }

  return (
    <div class="lre-stack rpe-page" data-page="turn" data-turn={ledger.turn} data-ledger-view="yes">
      <PageHeader
        title={`Turn${props.number ? ` #${props.number}` : ""} · ${TURN_KIND_WORDS[ledger.message.kind]} · ${when(ledger.message.received)}`}
        subtitle={
          <span class="lre-inline">
            <Badge tone={badgeTone}>{badgeLabel}</Badge>
            <span>{cut(ledger.outline.beats[0]?.firstLine || ledger.message.text || ledger.parts[0]?.writerWords || "", 180)}</span>
          </span>
        }
        onBack={props.onBack}
        backLabel="the turns"
        actions={
          <span class="lre-inline rpe-wrap" data-turn-presses>
            {running && props.onStop !== undefined ? (
              <Button size="sm" variant="danger" busy={props.stopping === true} onClick={props.onStop}>
                Stop
              </Button>
            ) : null}
            {running && !paused && props.onPause !== undefined ? (
              <Button size="sm" variant="ghost" busy={props.pausing === true} onClick={props.onPause}>
                Pause
              </Button>
            ) : null}
            {running && paused && props.onResume !== undefined ? (
              <Button size="sm" busy={props.pausing === true} onClick={props.onResume}>
                Resume
              </Button>
            ) : null}
            {props.onGoOn !== undefined ? (
              <Button size="sm" title="Tells each session with unfinished work of this turn that the turn goes on." onClick={props.onGoOn}>
                Go on
              </Button>
            ) : null}
            {props.settle !== undefined ? (
              <Button size="sm" busy={props.settle.shown.busy} disabled={props.settle.running} title="Completes outstanding work without adding a chat message." onClick={props.settle.onSettle}>
                Run Pending Updates
              </Button>
            ) : null}
            {hasOwedActive && props.onStopOwed !== undefined ? (
              <Button size="sm" variant="danger" busy={props.stoppingOwed === true} onClick={props.onStopOwed}>
                Stop what is owed
              </Button>
            ) : null}
            {running && props.onLive !== undefined ? (
              <Button size="sm" variant="ghost" onClick={props.onLive}>
                Watch it live
              </Button>
            ) : props.onRead !== undefined ? (
              <Button size="sm" variant="ghost" onClick={props.onRead}>
                Refresh
              </Button>
            ) : null}
          </span>
        }
      />

      {props.settle && <small>Run Pending Updates completes outstanding work without adding a chat message.</small>}
      <details class="rpe-meta"><summary>Technical IDs</summary>
        <div>Turn {ledger.turn}</div>
        {ledger.message.id && <div>Message {ledger.message.id}</div>}
        {ledger.message.target && <div>Target {ledger.message.target}</div>}
      </details>
      {/* Top banner 1: while the reply waits (§5.2) */}
      {waiting.primary === null ? null : (
        <Banner tone="info" icon="pulse" title="Waiting on">
          <div class="lre-stack" data-waiting-banner>
            <span>{waiting.primary.sentence}</span>
            {waiting.multi.map((m) => (
              <span key={m.who}>{m.sentence}</span>
            ))}
          </div>
        </Banner>
      )}
      {/* Top banner 2: definitions from an earlier build (§5.2 / 4.62) */}
      {ledger.wholeFiles.length === 0 ? null : (
        <Banner tone="warn" icon="alert" title="Files from an earlier build">
          <span data-turn-whole-files>{`This build's shape is not in force in this chat: ${ledger.wholeFiles.join(", ")} run on files from an earlier build. Nothing this build is held to can be read from this turn.`}</span>
        </Banner>
      )}
      {/* Top banner 3: engine lane switched off at Never (§5.2 / notices.md engine_off_page) */}
      {!ledger.engineOff && ledger.enginePermission !== "never" ? null : (
        <Banner tone="warn" icon="alert" title="Engine lane off">
          <span data-engine-off-banner>{engineOffText}</span>
        </Banner>
      )}

      {props.problem != null ? (
        <Banner tone="neg" icon="alert" title="Part of this turn could not be read">
          <span>{props.problem}</span>
        </Banner>
      ) : null}

      {props.controlMessage != null ? (
        <Banner tone="info" icon="info" title="Turn control">
          <span>{props.controlMessage}</span>
        </Banner>
      ) : null}

      {running && props.steer !== undefined ? (
        <div class="lre-stack" data-turn-steer>
          <div class="lre-inline rpe-wrap">
            <textarea
              class="lre-input"
              rows={1}
              aria-label="Steer the Author"
              placeholder="Steer the Author…"
              value={props.steer.text}
              disabled={props.steer.busy}
              onInput={(e) => props.steer!.onChange((e.currentTarget as HTMLTextAreaElement).value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  if (!props.steer!.busy && props.steer!.text.trim() !== "") props.steer!.onSend();
                }
              }}
            />
            <Button
              size="sm"
              variant="primary"
              busy={props.steer.busy}
              disabled={props.steer.busy || props.steer.text.trim() === ""}
              onClick={props.steer.onSend}
            >
              Steer
            </Button>
          </div>
          {props.steer.status === null ? null : (
            <span class={props.steer.status.ok ? "rpe-meta" : "lre-neg rpe-line"} role="status" data-turn-steer-status>
              {props.steer.status.text}
            </span>
          )}
        </div>
      ) : null}

      {props.halted === undefined ? null : (
        <Banner tone="warn" icon="route" title="Go on">
          <p class="rpe-meta">Tells each session with unfinished work of this turn that the turn goes on.</p>
          <HaltedOffer {...props.halted} />
        </Banner>
      )}
      {/* 1. Waiting on */}
      {waiting.primary === null ? null : (
        <Section id="waiting-on" title="Waiting on">
          <p class="rpe-line" data-waiting-primary>{waiting.primary.sentence}</p>
          {waiting.multi.map((m) => (
            <p key={m.who} class="rpe-line" data-waiting-multi>{m.sentence}</p>
          ))}
        </Section>
      )}
      {/* 2. The message */}
      {!hasMessage ? null : (
        <Section id="the-message" title="The message">
          {ledger.message.text === null ? null : <p class="rpe-line" data-message-text>{ledger.message.text}</p>}
          <p class="rpe-meta">
            Kind: {ledger.message.kind}
            {ledger.message.whole ? " · asked whole" : ""}
            {ledger.message.workflow !== null ? ` · workflow: ${ledger.message.workflow}` : ""}
            {ledger.message.feedback !== null ? ` · feedback: ${ledger.message.feedback}` : ""}
          </p>
        </Section>
      )}
      {/* 3. The outline */}
      {ledger.outline.beats.length === 0 ? null : (
        <Section id="the-outline" title="The outline">
          <ul class="rpe-plain lre-stack" data-outline-beats>
            {ledger.outline.beats.map((beat) => (
              <li key={beat.part} class="rpe-entry" data-beat={beat.part}>
                <div class="lre-inline rpe-wrap">
                  <strong>{beat.part}</strong>
                  {beat.mode !== null ? <Badge>{beat.mode}</Badge> : null}
                  {beat.weighty ? <Badge tone="warn">weighty</Badge> : null}
                  {beat.hour !== null ? <span class="rpe-meta">{beat.hour}</span> : null}
                  {beat.spot !== null ? <span class="rpe-meta">@ {beat.spot}</span> : null}
                </div>
                {beat.firstLine !== "" ? <p class="rpe-line">{beat.firstLine}</p> : null}
                {beat.people.length > 0 ? (
                  <p class="rpe-meta">People: {beat.people.map((k) => nameEntryOf(ledger, k).displayName).join(", ")}</p>
                ) : null}
              </li>
            ))}
          </ul>
        </Section>
      )}
      {/* 4. Work */}
      {ledger.pieces.length === 0 ? null : (
        <Section id="work" title="Work">
          <ul class="lre-rowlist" data-work-pieces>
            {ledger.pieces.map((piece) => {
              const who = pieceName(ledger, piece);
              const wokenBy = piece.wokenBy === null ? null : nameEntryOf(ledger, piece.wokenBy).displayName;
              const isOpen = props.openPieces?.has(piece.id) === true;
              const traceState = props.pieceTraces?.get(piece.id);
              return (
                <li key={piece.id} class="lre-listrow" data-piece={piece.id} data-run={piece.run}>
                  <button
                    type="button"
                    class="lre-listrow-hit"
                    aria-expanded={isOpen}
                    onClick={() => props.onTogglePiece?.(piece.id)}
                  >
                    <span class="lre-listrow-content">
                      <span class="lre-listrow-text">
                        <span class="lre-listrow-title">
                          {who.displayName}
                          {wokenBy === null ? "" : ` · woken by ${wokenBy}`}
                        </span>
                        <span class="lre-listrow-sub lre-num">
                          {pieceStateWords(ledger, piece)} · {pieceMetricsWords(piece, now)}
                        </span>
                      </span>
                      <span class="lre-inline">
                        {piece.owed ? <Badge>owed</Badge> : null}
                        <Badge tone={piece.state === "done" ? "pos" : piece.state === "failed" ? "neg" : piece.state === "working" ? "accent" : "warn"}>
                          {piece.state}
                        </Badge>
                      </span>
                    </span>
                  </button>
                  {isOpen ? (
                    <div class="rpe-entry">
                      <PieceTraceBody state={traceState} now={now} notices={props.notices} />
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </Section>
      )}
      {/* 5. The reply */}
      {ledger.parts.length === 0 ? null : (
        <Section id="the-reply" title="The reply">
          <ul class="rpe-plain lre-stack" data-reply-parts>
            {ledger.parts.map((part) => {
              const by = part.by === null ? null : nameEntryOf(ledger, part.by.key ?? part.by.definition, { definition: part.by.definition, plays: part.by.plays ?? null }).displayName;
              const tables = tablesForPart(ledger, part);
              return (
                <li key={part.part} class="rpe-entry" data-reply-part={part.part}>
                  <p class="rpe-line">
                    <strong>{part.part}{by === null ? "" : `, by ${by}`}</strong>
                    {" · "}
                    <span>{part.releasedAt !== null ? `out at ${when(part.releasedAt)}` : "not out yet"}</span>
                    {tables.length > 0 ? tables.map((t) => <span key={t}>{` · Played at ${t}`}</span>) : null}
                  </p>
                  {part.playedForUser !== null && part.playedForUser !== "" ? (
                    <p class="rpe-meta" data-played-for>{`Played for your character: ${part.playedForUser}`}</p>
                  ) : null}
                  {part.writerWords !== null && part.writerWords !== "" ? <p class="rpe-meta">{part.writerWords}</p> : null}
                </li>
              );
            })}
          </ul>
        </Section>
      )}
      {/* 6. Improvised */}
      {ledger.improvised.length === 0 ? null : (
        <Section id="improvised" title="Improvised">
          <ul class="rpe-plain lre-stack" data-improvised>
            {ledger.improvised.map((item) => (
              <ImprovisedRow
                key={item.id}
                item={item}
                busy={props.actingImprovised === item.id}
                mending={props.mendingImprovised ?? null}
                onAction={props.onImprovised}
                onStartMend={props.onStartMend}
                onChangeMend={props.onChangeMend}
                onCancelMend={props.onCancelMend}
              />
            ))}
          </ul>
        </Section>
      )}
      {/* 7. Trials */}
      {ledger.trials.length === 0 ? null : (
        <Section id="trials" title="Trials">
          <ul class="rpe-plain lre-stack" data-trials>
            {ledger.trials.map((trial) => {
              const who = nameEntryOf(ledger, trial.who).displayName;
              const draws = trial.draws.map((d) => `${d.what}: ${d.result}`).join("; ");
              return (
                <li key={`${trial.who}:${trial.name}`} class="rpe-entry" data-trial={trial.name}>
                  <p class="rpe-line">
                    <strong>{`${trial.name}, ${who}'s`}</strong>
                    {" · "}
                    <Badge tone={trial.status === "kept" ? "pos" : trial.status === "dropped" ? undefined : "warn"}>{trial.status}</Badge>
                  </p>
                  {draws !== "" ? <p class="rpe-meta">{`It drew: ${draws}`}</p> : null}
                </li>
              );
            })}
          </ul>
        </Section>
      )}
      {/* 8. Promises */}
      {ledger.promises.length === 0 ? null : (
        <Section id="promises" title="Promises">
          <ul class="rpe-plain lre-stack" data-promises>
            {ledger.promises.map((p) => (
              <li key={p.ref} class="rpe-entry" data-promise={p.ref}>
                <p class="rpe-line">
                  {`${p.name}: settled, ${p.settled ?? "none"}; owed, ${p.owed.join(", ") || "none"}`}
                  {" · "}
                  <span>{p.delivered ? "delivered" : `outstanding for ${duration(Math.max(0, now - (p.at ?? ledger.message.received)))}`}</span>
                </p>
                {p.begun === true || p.waitingConfirm === true || p.error !== undefined ? (
                  <p class="rpe-meta">
                    {p.begun === true ? <Badge tone="warn">delivery begun</Badge> : null}
                    {p.waitingConfirm === true ? <> <Badge tone="warn">waiting on your word</Badge></> : null}
                    {p.error !== undefined ? <> <Badge tone="neg">{`failed: ${p.error}`}</Badge></> : null}
                  </p>
                ) : null}
              </li>
            ))}
          </ul>
        </Section>
      )}
      {/* 9. Owed */}
      {ledger.owed.length === 0 && ledger.objections.length === 0 ? null : (
        <Section id="owed" title="Owed">
          <ul class="rpe-plain lre-stack" data-owed>
            {ledger.owed.map((o) => {
              const lane = nameEntryOf(ledger, o.lane).displayName;
              const statusText =
                o.status === "closed" && o.closedBy !== null
                  ? `closed by ${nameEntryOf(ledger, o.closedBy.agent).displayName}`
                  : o.status;
              return (
                <li key={`${o.lane}:${o.item}`} class="rpe-entry" data-owed-item={o.item}>
                  <p class="rpe-line">
                    {`${o.item}, to ${lane}`}
                    {" · "}
                    <span>{statusText}</span>
                  </p>
                </li>
              );
            })}
            {ledger.objections.map((obj, idx) => (
              <li key={`obj-${idx}`} class="rpe-entry" data-objection>
                <p class="rpe-line">{`${obj.who} says it is not what they would have done: ${obj.words}`}</p>
              </li>
            ))}
          </ul>
        </Section>
      )}
      {/* 10. What landed otherwise */}
      {ledger.landedOtherwise.length === 0 ? null : (
        <Section id="what-landed-otherwise" title="What landed otherwise">
          <ul class="rpe-plain lre-stack" data-landed-otherwise>
            {ledger.landedOtherwise.map((item, idx) => (
              <li key={idx} class="rpe-entry">
                <p class="rpe-line">{`${item.who} was told: ${item.what}`}</p>
              </li>
            ))}
          </ul>
        </Section>
      )}
      {/* 11. Said to each person */}
      {speechByPerson.size === 0 ? null : (
        <Section id="said-to-each-person" title="Said to each person">
          <ul class="rpe-plain lre-stack" data-said-to-people>
            {[...speechByPerson.entries()].map(([personKey, group]) => (
              <li key={personKey} class="rpe-entry" data-said-person={personKey}>
                <div class="lre-inline">
                  <PersonLabel name={group.personName} characterId={group.characterId} onOpenCharacter={props.onOpenCharacter} />
                </div>
                <ul class="rpe-reports">
                  {group.lines.map((line, i) => (
                    <li key={i}>
                      <strong>{line.fromName}:</strong> {line.text}
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        </Section>
      )}
      {/* 12. Written over a later turn */}
      {ledger.overwrittenLater.length === 0 ? null : (
        <Section id="written-over-a-later-turn" title="Written over a later turn">
          <ul class="rpe-plain lre-stack" data-overwritten-later>
            {ledger.overwrittenLater.map((item, idx) => (
              <li key={idx} class="rpe-entry">
                <p class="rpe-line">{`${item.who} replaced a later value for ${item.what}`}</p><details><summary>Technical IDs</summary>Turn {item.turn}</details>
              </li>
            ))}
          </ul>
        </Section>
      )}
      {/* 13. The engine's faults */}
      {ledger.faults.length === 0 ? null : (
        <Section id="the-engines-faults" title="The engine's faults">
          <ul class="rpe-plain lre-stack" data-engine-faults>
            {ledger.faults.map((f, idx) => {
              const instead = f.instead ?? f.doneInPlace;
              return (
                <li key={f.id ?? idx} class="rpe-entry" data-engine-fault={f.id ?? String(idx)}>
                  <div class="lre-spread">
                    <p class="rpe-line">
                      <strong>{f.surface}</strong>
                      {f.by !== "" ? ` (${f.by})` : ""}: needed {f.needed}
                      {instead !== "" ? `; done in place: ${instead}` : ""}
                    </p>
                    {props.onStrikeFault !== undefined && f.id !== undefined ? (
                      <Button size="sm" variant="ghost" onClick={() => props.onStrikeFault!(f.id!)}>
                        Strike
                      </Button>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
        </Section>
      )}
    </div>
  );
}
