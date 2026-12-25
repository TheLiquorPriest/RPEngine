// UX §§2.3, 5.1, 11 and API §3. Only this clock redraws once per second.
// The server owns actor visibility, work phases, elapsed time and released beats.
import { useEffect, useState } from "preact/hooks";
import { Dialog } from "../components";
import { useAction } from "../workshop/state";
import type { ObservableLiveTurnStore, ResolveDecisionRequest, WaitingDecisionItem, ResolveDecisionReply } from "../live-store";
import { explain, StudioError, words } from "../workshop/http";
import type { ActiveTurnSeatSnapshot, ActiveTurnSnapshot } from "./client";

export interface StartingTurn {
  turnSeq: number;
  workflowLabel: string;
  startedAtMs: number;
  reattaching?: boolean;
}

const seats = {
  waiting: ["◔", "muted"], thinking: ["◐", "info"], writing: ["✎", "accent"],
  ready: ["✓", "pos"], faulted: ["✕", "neg"],
} as const;

function Seat({ seat, showRole = false }: { seat: ActiveTurnSeatSnapshot; showRole?: boolean }) {
  const [glyph, tone] = seats[seat.status];
  const name = words(seat.displayName, seat.kind === "narrator" ? "Narrator" : "Character");
  const role = showRole && seat.role && words(seat.role, "Role").replace(/\b(?:gm\b|[a-z])/gi, part => part.toUpperCase());
  return <>
    <span class="pill" data-tone={tone} title={name + " · " + seat.status}>
      <span role="img" aria-label={seat.status}>{glyph}</span> {name}
    </span>
    {role && role.toLowerCase() !== name.toLowerCase() && <small>{role}</small>}
  </>;
}

function clock(ms: number) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
}

function Details({ turn }: { turn: ActiveTurnSnapshot }) {
  return <div class="play-live-details stack">
    <div class="play-live-cards">
      {turn.seats.map(seat => <article class="stack" key={seat.seatId}>
        <div class="row"><Seat seat={seat} showRole />
          {seat.placeName && <span class="pill">{words(seat.placeName, "Location")}</span>}
          {seat.elapsedMs != null && <small>{clock(seat.elapsedMs)}</small>}
        </div>
        <p>{[seat.connectionName, seat.modelId, seat.effort].filter(Boolean).map(s => words(s!, "Unavailable")).join(" · ")}</p>
        {(seat.currentToolLabel || (seat.toolCount ?? 0) > 0) && <small>
          {seat.currentToolLabel && words(seat.currentToolLabel, "Working")}
          {seat.currentToolLabel && !!seat.toolCount && " · "}
          {!!seat.toolCount && seat.toolCount + (seat.toolCount === 1 ? " tool call" : " tool calls")}
        </small>}
        {seat.thinkingPreview && <details><summary>Thinking preview</summary><p>{seat.thinkingPreview}</p></details>}
        {seat.errorSummary && <p data-tone="neg">✕ {words(seat.errorSummary, "This call was interrupted.")}</p>}
      </article>)}
    </div>
    {!!turn.activity?.length && <section><strong>Recent activity</strong>
      <ol>{[...turn.activity].reverse().map((event, i) => <li key={event.atMs + ":" + i}>
        <small>{clock(event.atMs - turn.startedAtMs)}</small>{" "}
        {event.displayName && words(event.displayName, "Character") + " · "}{words(event.summary, "Activity recorded")}
      </li>)}</ol>
    </section>}
  </div>;
}

function heading(current: StartingTurn, turn: ActiveTurnSnapshot | undefined, showrunner: boolean, stopping: boolean) {
  const label = "Turn #" + current.turnSeq;
  if (stopping) return ["◼", "warn", "Stopping " + label + "…"];
  if (current.reattaching) return ["▲", "warn", "Connection interrupted · Reattaching to " + label + "…"];
  switch (turn?.phase) {
    case "cast": return ["◐", "info", label + " · " + words(turn.phaseLabel, "Characters reacting")];
    case "narrator": return ["✎", "accent", label + " · " + words(turn.phaseLabel, "Writing the scene")];
    case "b1": return ["◌", "info", label + " · Updating the world"];
    case "b2": return ["◌", "info", label + " · Settling memories"];
    default: return ["◔", "info", label + (showrunner ? " · " + words(current.workflowLabel, "Writing scene") : "") + " · Setting the scene"];
  }
}

type Store = ObservableLiveTurnStore;
type Decision = Omit<ResolveDecisionRequest, "opId">;
type DecisionProps = {
  item: WaitingDecisionItem;
  count: number;
  store?: Store;
  resolve(input: Decision): Promise<ResolveDecisionReply>;
  refresh(): void;
  notice(text: string): void;
  board?: () => void;
  showrunner: boolean;
  onRequestShowrunner?: () => void;
  stop?: () => void;
  stopping?: boolean;
};

export function NeedsYouNow({ item, count, store, resolve, refresh, notice, board, stop, stopping,
  showrunner, onRequestShowrunner }: DecisionProps) {
  const [expanded, expand] = useState(false);
  const [answer, edit] = useState("");
  const [limit, setLimit] = useState("");
  const action = useAction();
  const { itemId, runId, seatId, callId, revision, digest, kind, choices, spendSnapshot: spend } = item;
  if (!showrunner && (kind === "outline_hold" || kind === "tool_consent" || kind === "claim_contention")) {
    return <section class="play-question" data-tone="warn">
      <div class="play-dock-line">
        <strong class="play-one-line">Needs You Now</strong>
        {stop && <button class="danger" disabled={stopping} onClick={stop}>■ Stop Turn</button>}
      </div>
      {onRequestShowrunner ? <>
        <p>Switch to Showrunner to review this decision.</p>
        <button onClick={onRequestShowrunner}>Switch to Showrunner</button>
      </> : <p role="status">Waiting for the host to review this decision.</p>}
    </section>;
  }
  const nextLimit = limit.trim() ? Number(limit) : undefined;
  const uncertain = store && [...store.commandReceipts.values()].find(r =>
    r.kind === "/needs-you-now/" + encodeURIComponent(itemId) + "/resolve" && r.status === "verify_status");
  const busy = action.busy || !!store?.pendingAnswerPin;
  const approval = kind === "player_question" && choices?.includes("approve") && choices.includes("deny");
  const question = kind === "outline_hold" || kind === "player_question" && !approval;
  const who = words(item.seatDisplayName, "Your table");
  function send(verb: Decision["verb"]) {
    if (busy || uncertain) return;
    void action.run(async () => {
      let status: string;
      try {
        const result = await resolve({ runId, seatId, callId, expectedRevision: revision, digest, verb,
          answerText: verb === "send_answer" ? answer.trim() : undefined,
          nextSpendLimitUsd: verb === "approve_spend_limit" ? nextLimit : undefined });
        status = result.status;
      } catch (e) {
        status = e instanceof StudioError ? e.error.code : "";
        if (status !== "already_answered" && status !== "target_changed") throw e;
      }
      if (status === "already_answered") notice("Already answered — refreshing queue");
      else if (status !== "resolved") notice("This request changed. Review the current question before answering.");
      else notice(verb === "send_answer" ? "Answer sent to " + who + "." : "Decision recorded.");
      refresh();
    });
  }
  const button = (verb: Decision["verb"], label: string, disabled = false) =>
    <button disabled={busy || !!uncertain || disabled} onClick={() => send(verb)}>{label}</button>;
  return <section class="play-question" data-tone="warn">
    <div class="play-dock-line">
      <button class="play-summary" aria-expanded={expanded} onClick={() => expand(!expanded)}>
        Needs You Now{count > 1 && " · " + count + " waiting"} · {who} {expanded ? "▴" : "▾"}
      </button>
      {stop && <button class="danger" disabled={stopping} onClick={stop}>■ Stop Turn</button>}
    </div>
    {!expanded ? <p class="play-one-line">{words(item.promptText, "Review this decision.")}</p> :
      <div class="play-answer stack">
        <p>{words(item.promptText, "Review this decision.")}</p>
        {question ? <>
          {!!choices?.length && <div class="row">{choices.map(choice =>
            <button disabled={busy} aria-pressed={answer === choice} onClick={() => edit(choice)}>{words(choice, "Choice")}</button>)}</div>}
          <label>Answer<textarea rows={2} disabled={busy} value={answer} onInput={e => edit(e.currentTarget.value)}/></label>
          <div class="row">{button("go_on_no_note", "Go on (no note)", !!answer.trim())}
            {button("send_answer", "Send Answer", !answer.trim())}</div>
        </> : kind === "spend_limit" ? <>
          {spend && <p>Spent ${spend.currentUsd} · Limit ${spend.limitUsd} · {spend.tokensUsed} tokens</p>}
          <label>New limit in USD (optional) <input type="number" inputMode="decimal" step="any" min="0" disabled={busy}
            value={limit} onInput={e => setLimit(e.currentTarget.value)}/></label>
          <div class="row">{button("approve_spend_limit", "Approve Spend Limit",
            nextLimit !== undefined && (!Number.isFinite(nextLimit) || nextLimit <= Math.max(spend?.currentUsd ?? 0, spend?.limitUsd ?? 0)))}
            {button("end_job", "End Job")}</div>
        </> : kind === "claim_contention" ? <div class="row">
          {button("resume_holder", "Resume waiting work")}{button("supersede_requeue", "Replace and requeue")}
          {button("hold_turn", "Hold turn")}
        </div> : <div class="row">{button("approve", "Approve")}{button("deny", "Deny")}</div>}
        {board && <button onClick={board}>Live Board ↗</button>}
        {uncertain && store && <button disabled={busy} onClick={() => void action.run(async () => {
          const receipt = await store.verifyReceipt(uncertain.opId);
          if (receipt.status === "needs_check" || receipt.status === "verify_status") notice("Answer still unconfirmed.");
          refresh();
        })}>Check answer status</button>}
        {action.error && <p role="alert">{explain(action.error)}</p>}
      </div>}
  </section>;
}

function Outline({ store, turnSeq, holdNext, board, notice, initiallyArmed }: {
  store: Store; turnSeq: number; holdNext(): void; board(): void; notice(text: string): void; initiallyArmed: boolean;
}) {
  const [locked, lock] = useState<number>();
  const [armed, arm] = useState(initiallyArmed);
  const action = useAction();
  const view = store.snapshot;
  const run = view?.veil === "showrunner" ? view.runEnvelope : null;
  if (run?.turnSeq !== turnSeq) return null;
  if (run.workflowId === "line" || run.workflowId === "ruling")
    return <small>{run.workflowId === "line" ? "Quick line" : "Ruling"} · No outline</small>;
  return <>
    {locked == null ? <button disabled={action.busy} aria-pressed={armed} onClick={() => void action.run(async () => {
      try {
        const result = await store.toggleOutlineHold(!armed);
        if (result.alreadyLocked) {
          if (result.lockedRevision == null) throw Error("Check the locked outline on the Live Board.");
          lock(result.lockedRevision);
        } else if (result.armed != null) {
          arm(result.armed);
          notice(result.armed ? "Hold at Outline is on." : "Outline hold released.");
        } else throw Error("Check the hold on the Live Board.");
      } catch (e) {
        if (e instanceof StudioError && String(e.error.code) === "outline_free_workflow")
          notice("This turn has no outline to hold.");
        else throw e;
      }
    })}>Hold at Outline</button> : <Dialog title={"Outline already locked for Turn #" + turnSeq}
      busy={action.busy} close={() => lock(undefined)}>
      <p>The scene is still running. Amend this outline or pause at the next one.</p>
      <div class="row">
        <button disabled={action.busy} onClick={() => void action.run(async () => {
          const receipt = await store.amendOutline({ action: "begin", expectedRevision: locked });
          if (receipt.lockState === "amending") board();
          else notice("The outline changed. Review it on the Live Board.");
        })}>Amend Outline</button>
        <button disabled={action.busy} onClick={() => { holdNext(); lock(undefined); }}>Hold Next Turn</button>
      </div>
      {action.error && <p role="alert">{explain(action.error)}</p>}
    </Dialog>}
    {locked == null && action.error && <span role="alert">{explain(action.error)}</span>}
  </>;
}

export function LiveTurnStage({ current, turn, owner, showrunner, stopping, stop, board, error, visible, store, onRequestShowrunner,
  holdNext, notice, initiallyArmed, direct }: {
  current: StartingTurn; turn?: ActiveTurnSnapshot; owner: boolean; showrunner: boolean; stopping: boolean;
  direct: boolean; stop(): void; board(): void; error?: unknown; visible: boolean; store?: Store;
  onRequestShowrunner?: () => void;
  holdNext(): void; notice(text: string): void; initiallyArmed: boolean;
}) {
  const [expanded, expand] = useState(false);
  const [now, tick] = useState(Date.now);
  useEffect(() => {
    if (!visible) return;
    let timer: ReturnType<typeof setInterval> | undefined;
    function resume() {
      clearInterval(timer);
      if (!document.hidden) {
        tick(Date.now());
        timer = setInterval(() => tick(Date.now()), 1000);
      }
    }
    resume();
    document.addEventListener("visibilitychange", resume);
    return () => { clearInterval(timer); document.removeEventListener("visibilitychange", resume); };
  }, [visible]);
  const [glyph, tone, text] = heading(current, turn, showrunner, stopping);
  const cast = turn?.seats.filter(seat => showrunner || seat.kind === "character" || seat.kind === "narrator") ?? [];
  const quiet = now - (turn?.lastEventAtMs ?? current.startedAtMs) >= 45000 && !stopping && !current.reattaching;
  return <section class="play-live-stage" aria-label="Live Turn Dock">
    <div class="play-dock-line">
      <strong class="play-one-line" data-tone={tone} title={text}><span aria-hidden="true">{glyph}</span> {quiet ? "Still working · Turn #" + current.turnSeq : text}</strong>
      <span class="play-elapsed" aria-label="Elapsed time">{clock(now - current.startedAtMs)}</span>
      {owner && <button class="danger" disabled={stopping} onClick={stop}>■ Stop Turn</button>}
    </div>
    <div class="play-dock-line play-live-controls">
      {owner && <button onClick={board}>Live Board ↗</button>}
      {owner && !showrunner && onRequestShowrunner && <button onClick={onRequestShowrunner}>Switch to Showrunner</button>}
      {showrunner && !direct && store && <Outline {...{store, holdNext, notice, board, initiallyArmed}} turnSeq={current.turnSeq}/>}
      {showrunner && turn && <button aria-expanded={expanded} onClick={() => expand(!expanded)}>Details {expanded ? "▴" : "▾"}</button>}
      {quiet && <span class="play-reassurance">Longer scenes can take a minute.</span>}
      {cast.map(seat => <Seat key={seat.seatId} seat={seat} />)}
    </div>
    {!!error && <p role="alert">{explain(error)}</p>}
    {expanded && showrunner && turn && <Details turn={turn} />}
  </section>;
}
