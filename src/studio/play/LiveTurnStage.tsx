// UX §§2.3, 5.1, 11 and API §3. Only this clock redraws once per second.
// The server owns actor visibility, work phases, elapsed time and released beats.
import { useEffect, useState } from "preact/hooks";
import { useMedia } from "../shell/SheetStack";
import { explain, words } from "../workshop/http";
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
      <ol>{turn.activity.slice(-20).reverse().map((event, i) => <li key={event.atMs + ":" + i}>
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

export function LiveTurnStage({ current, turn, owner, showrunner, stopping, stop, stage, error, visible }: {
  current: StartingTurn; turn?: ActiveTurnSnapshot; owner: boolean; showrunner: boolean; stopping: boolean;
  stop(): void; stage: string; error?: unknown; visible: boolean;
}) {
  const [expanded, expand] = useState(false);
  const [now, tick] = useState(Date.now);
  const limit = useMedia("(max-width: 767px)") ? 4 : 6;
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
  const quiet = Math.floor((now - (turn?.lastEventAtMs ?? current.startedAtMs)) / 1000);
  const waiting = showrunner && cast.find(s => s.status === "writing" || s.status === "thinking");
  return <section class="play-live-stage stack" aria-label="Turn progress">
    <div class="play-live-header row">
      <strong data-tone={tone}><span aria-hidden="true">{glyph}</span> {text}</strong>
      <div class="play-live-controls row">
        <span class="play-elapsed" aria-label="Elapsed time">{clock(now - current.startedAtMs)}</span>
        {(owner || turn?.canStop) && <button class="danger" disabled={stopping} onClick={stop}>■ Stop Turn</button>}
        {showrunner && <>
          {turn && <button aria-expanded={expanded} onClick={() => expand(!expanded)}>{expanded ? "Details ▴" : "Details ▾"}</button>}
          <a href={stage}>Stage ↗</a>
        </>}
      </div>
    </div>
    {!!cast.length && <div class="play-seat-pills row">
      {cast.slice(0, limit).map(seat => <Seat key={seat.seatId} seat={seat} />)}
      {showrunner && cast.length > limit && <button class="pill" aria-expanded={expanded}
        onClick={() => expand(true)}>+{cast.length - limit} more</button>}
    </div>}
    {quiet >= 45 && !stopping && !current.reattaching && <p>
      {waiting ? "Waiting on " + words(waiting.displayName, "the scene") +
        (waiting.modelId ? " (" + words(waiting.modelId, "model") + ")" : "") +
        " for " + quiet + "s with no new tool or text output." :
        "Still working on Turn #" + current.turnSeq + " — longer scenes can take a minute."}
      {(owner || turn?.canStop) && " You can Stop Turn anytime."}
    </p>}
    {!!error && <p role="alert">{explain(error)}</p>}
    {expanded && showrunner && turn && <Details turn={turn} />}
  </section>;
}
