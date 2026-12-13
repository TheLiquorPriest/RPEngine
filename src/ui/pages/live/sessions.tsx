// Live's standing sessions, shared windows and the host's word outside any run (plan §6, build 3). Each of the chat's standing sessions
// as its records say it stands, read again whenever a record says how one stands may have moved: at work in a run (working, waiting
// for an answer, listening, held) or idle, the words that wait for its next stretch, its last stretch, and its stretches the page holds,
// each with what caused it and the stretch it went on from. His presses on one session (say something to it, pause it, let it go, stop
// its stretch) and his words into a shared window are RPH's owner-only calls through RPE's routes, and what each did is shown from its
// answer. The windows the page's records changed, each change in words; and the records of the host's word outside any agent's work.

import { useState } from "preact/hooks";
import { useApp } from "../../app";
import { Badge, Banner, Button, Disclosure, drawnOnChange, Pre, Section, type Tone } from "../../../frontend/components";
import type { LiveTold, StandingShown } from "../../../shared/api";
import { sessionDisplayName } from "../../../shared/session-name";
import { replyOf } from "../../client";
import { type RunNode, type SessionSeen, sessionsSeen, stretchState, type ToldRun, type WindowChange, windowsSeen } from "../../live-model";
import type { NoticeLines } from "../../notice-words";
import { useThrottledRead } from "./throttled-read";
import { AgentStateBadge, NoteView, stretchLineWords, windowChangedWords } from "../../trace-view";
import { runWaitWords } from "../../wait-view";
import { counted, errorWords } from "../../words";

const STATE_WORDS: Readonly<Record<StandingShown["state"], { words: string; tone?: Tone }>> = {
  idle: { words: "idle" },
  working: { words: "working", tone: "accent" },
  waiting: { words: "waiting for an answer", tone: "gm" },
  listening: { words: "listening", tone: "gm" },
  paused: { words: "held by you", tone: "warn" },
};

const BECAME_WORDS: Readonly<Record<NonNullable<LiveTold["became"]>, string>> = {
  "at-work": "It is at work: it hears them at its next request.",
  inbox: "They wait in its inbox for its next stretch.",
  woken: "They woke it: a stretch of it began.",
  window: "Said into the window.",
};

/** How a session's last stretch ended. */
const LAST_WORDS: Readonly<Record<NonNullable<StandingShown["last"]>["status"], string>> = {
  working: "still at work",
  done: "done",
  asked: "it asked its waker",
  limit: "stopped at a limit",
  stopped: "stopped",
  failed: "failed",
  cut: "cut off by a restart, its work kept",
};

/** What a press on one session did, by its answer. */
const PRESS_WORDS: Readonly<Record<"pause" | "let-go" | "stop", { done: string; not: string }>> = {
  pause: { done: "Held: it waits before its next request, and a stretch that begins waits before its first.", not: "It was held already, or it is not one of this chat's sessions." },
  "let-go": { done: "Let go: it goes on where it waited.", not: "It was not held." },
  stop: { done: "Stopped: its stretch ends; its inbox and its work so far stay.", not: "No stretch of it was at work." },
};

/** His words to a session (`@` and its key) or into a window (its name): the box, whether they wake and whether they go first, and what became of them. */
function SayForm(props: { chat: string; to: string; window: boolean; onTold(): void }) {
  const app = useApp();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [wake, setWake] = useState(!props.window);
  const [urgent, setUrgent] = useState(true);
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState<{ words: string; ok: boolean } | null>(null);
  if (!open) {
    return (
      <div class="lre-stack">
        <div class="lre-inline rpe-wrap">
          <Button size="sm" variant="ghost" icon="send" onClick={() => setOpen(true)}>
            {props.window ? "Say into it" : "Say to it"}
          </Button>
        </div>
        {answer === null ? null : <span class={answer.ok ? "rpe-meta" : "lre-neg rpe-line"} data-told>{answer.words}</span>}
      </div>
    );
  }
  const send = (): void => {
    if (busy || text.trim() === "") return;
    setBusy(true);
    setAnswer(null);
    app.client
      .call("POST /api/v1/chats/:chat/live/tell", { chat: props.chat }, { body: { to: props.window ? props.to : `@${props.to}`, words: text, wake, ...(props.window ? {} : { urgent }) } })
      .then(replyOf)
      .then(
        (told) => {
          setBusy(false);
          if (told.became === null) setAnswer({ words: props.window ? "No window of that name is open in this chat now." : "No standing session of that key is in this chat.", ok: false });
          else {
            setAnswer({ words: BECAME_WORDS[told.became], ok: true });
            setText("");
            setOpen(false);
          }
          props.onTold();
        },
        (error: unknown) => {
          setBusy(false);
          setAnswer({ words: errorWords(error), ok: false });
        },
      );
  };
  return (
    <div class="lre-stack" data-say={props.to}>
      <label class="lre-field">
        <span class="label">{props.window ? `Your words into the window ${props.to}` : `Your words to ${props.to}`}</span>
        <textarea class="lre-input" rows={2} value={text} onInput={(e) => setText((e.currentTarget as HTMLTextAreaElement).value)} />
      </label>
      <label class="lre-inline">
        <input type="checkbox" checked={wake} onChange={(e) => setWake((e.currentTarget as HTMLInputElement).checked)} /> {props.window ? "Wake its members" : "Wake it (else they wait for its next stretch)"}
      </label>
      {props.window ? null : (
        <label class="lre-inline">
          <input type="checkbox" checked={urgent} onChange={(e) => setUrgent((e.currentTarget as HTMLInputElement).checked)} /> Urgent: before it at its next request, while it works
        </label>
      )}
      <div class="lre-inline rpe-wrap">
        <Button size="sm" busy={busy} disabled={text.trim() === ""} onClick={send}>
          Send
        </Button>
        <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>
          Close
        </Button>
      </div>
      {answer === null ? null : <span class={answer.ok ? "rpe-meta" : "lre-neg rpe-line"} data-told>{answer.words}</span>}
    </div>
  );
}

/** A session's last stretch that ended, as a line; one that failed says so and gives its cause whole, as the harness recorded it. */
export function LastStretch(props: { last: NonNullable<StandingShown["last"]> }) {
  const { last } = props;
  return (
    <div class="lre-stack" data-last>
      <p class="rpe-meta">
        Its last stretch that ended: {last.stretch}, under turn {last.turn}
        {last.job === undefined ? "" : ` for job ${last.job}`}: {LAST_WORDS[last.status]}.
      </p>
      {last.error === undefined ? null : (
        <Banner tone="neg" icon="alert" title="That stretch failed. Its cause, as it was recorded:">
          <Pre text={last.error} />
        </Banner>
      )}
    </div>
  );
}

/** One standing session: how it stands, the words that wait for it, its stretches on the page, and his presses on it. */
function SessionCard(props: { chat: string; view: StandingShown; seen: SessionSeen | undefined; onPressed(): void }) {
  const app = useApp();
  const { view, seen } = props;
  const [busy, setBusy] = useState<string | null>(null);
  const [said, setSaid] = useState<{ words: string; ok: boolean } | null>(null);
  const at = view.atWork;
  const lane = at?.agentLane ?? seen?.lane ?? null;
  const tier = at?.tier ?? seen?.tier ?? null;
  const state = STATE_WORDS[view.state];
  const waiting = view.waiting.words + view.waiting.payloads;
  const press = (what: "pause" | "let-go" | "stop"): void => {
    if (busy !== null) return;
    setBusy(what);
    setSaid(null);
    app.client
      .call(`POST /api/v1/chats/:chat/live/sessions/:key/${what}`, { chat: props.chat, key: view.key })
      .then(replyOf)
      .then(
        (answer) => {
          setBusy(null);
          setSaid({ words: answer.done ? PRESS_WORDS[what].done : PRESS_WORDS[what].not, ok: answer.done });
          props.onPressed();
        },
        (error: unknown) => {
          setBusy(null);
          setSaid({ words: errorWords(error), ok: false });
        },
      );
  };
  const label = sessionDisplayName({
    displayName: view.displayName,
    key: view.key,
    definition: view.definition,
    plays: view.plays,
    isUnderstudy: view.isUnderstudy,
  });
  return (
    <div class="rpe-standing lre-stack" data-standing={view.key}>
      <div class="lre-inline rpe-wrap">
        {view.characterId !== undefined ? (
          <Button size="sm" variant="ghost" onClick={() => app.go({ page: "cast", chat: props.chat, at: [view.characterId!] })} data-sheet-link={view.characterId}>
            {label}
          </Button>
        ) : (
          <strong class="rpe-agent-name">{label}</strong>
        )}
        <Badge tone={state.tone}>{state.words}</Badge>
        {lane === null ? null : <Badge title="Its lane">{lane}</Badge>}
        {tier === null ? null : (
          <Badge tone="gm" title="Its tier">
            {tier}
          </Badge>
        )}
      </div>
      <p class="rpe-meta">
        {view.plays === undefined ? view.definition : `${view.definition}, playing ${view.plays}`} · {counted(view.stretches, "stretch", "stretches")} recorded
      </p>
      {at === undefined ? null : (
        <p class="rpe-line" data-at-work>
          At work: stretch {at.stretch}, its agent {at.agent} in run {at.run}
          {at.waiting === undefined ? "." : ` · ${runWaitWords(at.waiting)}.`}
        </p>
      )}
      {waiting === 0 ? null : (
        <p class="rpe-line" data-waiting>
          {counted(view.waiting.words, "message")} and {counted(view.waiting.payloads, "payload")} wait for its next stretch.
        </p>
      )}
      {view.last === undefined ? null : <LastStretch last={view.last} />}
      {seen === undefined || seen.stretches.length === 0 ? null : (
        <Disclosure summary={`Its stretches on this page (${seen.stretches.length})`}>
          <ul class="rpe-reports" data-stretches>
            {seen.stretches.map(({ run, shown }) => (
              <li key={`${run.run}:${shown.stretch.id}`}>
                {stretchLineWords(shown.stretch)}. <AgentStateBadge state={stretchState(run, shown)} />
              </li>
            ))}
          </ul>
        </Disclosure>
      )}
      <div class="lre-inline rpe-wrap">
        {view.state === "paused" ? (
          <Button size="sm" busy={busy === "let-go"} onClick={() => press("let-go")}>
            Let go
          </Button>
        ) : (
          <Button size="sm" variant="ghost" busy={busy === "pause"} onClick={() => press("pause")}>
            Pause
          </Button>
        )}
        {at === undefined ? null : (
          <Button size="sm" variant="danger" busy={busy === "stop"} onClick={() => press("stop")}>
            Stop its stretch
          </Button>
        )}
      </div>
      {said === null ? null : <span class={said.ok ? "rpe-meta" : "lre-neg rpe-line"} data-pressed>{said.words}</span>}
      <SayForm chat={props.chat} to={view.key} window={false} onTold={props.onPressed} />
    </div>
  );
}

/** The chat's standing sessions, read again whenever the page's records say how one stands may have moved (`touched`) and after each press. Active/inbox-waiting sessions show directly; idle sessions stay collapsed so large casts never flood narrow screens. */
export function StandingSessions(props: { chat: string; runs?: readonly RunNode[]; touched: number }) {
  const app = useApp();
  const { chat } = props;
  const read = useThrottledRead(
    () => app.client.call("GET /api/v1/chats/:chat/live/sessions", { chat }).then(replyOf),
    [chat],
    [props.touched],
    app.timers,
  );
  const sessions = read.value?.sessions ?? [];
  if (sessions.length === 0 && read.problem === null) return null;
  const seen = sessionsSeen(props.runs ?? []);
  const active = sessions.filter((view) => view.state !== "idle" || view.atWork !== undefined || view.waiting.words + view.waiting.payloads > 0);
  const idle = sessions.filter((view) => !active.includes(view));
  const summaryMeta = `${active.length} at work, ${idle.length} idle`;
  return (
    <Section id="standing" title="Standing sessions" aside={<span class="rpe-meta lre-num">{summaryMeta}</span>}>
      {read.problem === null ? null : (
        <Banner tone="neg" icon="alert" title="The chat's standing sessions could not be read">
          <span>{read.problem}</span>
        </Banner>
      )}
      <div class="lre-stack">
        {active.map((view) => (
          <SessionCard key={view.key} chat={chat} view={view} seen={seen.get(view.key)} onPressed={read.again} />
        ))}
        {idle.length === 0 ? null : (
          <Disclosure summary={`Idle sessions (${idle.length})`}>
            <div class="lre-stack" data-idle-sessions>
              {idle.map((view) => (
                <SessionCard key={view.key} chat={chat} view={view} seen={seen.get(view.key)} onPressed={read.again} />
              ))}
            </div>
          </Disclosure>
        )}
      </div>
    </Section>
  );
}

/** A window's last change in words, and every change the page holds of it. */
function WindowCard(props: { chat: string | null; name: string; changes: readonly WindowChange[] }) {
  const { changes } = props;
  const last = changes.at(-1);
  return (
    <div class="rpe-standing lre-stack" data-window={props.name}>
      <div class="lre-inline rpe-wrap">
        <strong class="rpe-agent-name">{props.name}</strong>
        {last === undefined ? null : <Badge>{`the ${last.event.life}'s`}</Badge>}
      </div>
      {last === undefined ? null : <p class="rpe-line">{windowChangedWords(last.event, last.by)}.</p>}
      {changes.length < 2 ? null : (
        <Disclosure summary={`Its changes on this page (${changes.length})`}>
          <ul class="rpe-reports">
            {changes.map((change) => (
              <li key={`${change.seq}:${change.at}:${change.by}`}>{windowChangedWords(change.event, change.by)}</li>
            ))}
          </ul>
        </Disclosure>
      )}
      {props.chat === null ? null : <SayForm chat={props.chat} to={props.name} window onTold={() => undefined} />}
    </div>
  );
}

/**
 * The shared windows the page's records changed, each with who changed what. Drawn again only when a run's windows or the host's word
 * outside the runs changed, so a redraw does not grow with the changes already drawn.
 */
export const SharedWindows = drawnOnChange(
  (props: { chat: string | null; runs: readonly RunNode[]; outside: readonly ToldRun[] }) => {
    const windows = windowsSeen(props.runs, props.outside);
    if (windows.size === 0) return null;
    return (
      <Section id="windows" title="Shared windows">
        <div class="lre-stack">
          {[...windows].map(([name, changes]) => (
            <WindowCard key={name} chat={props.chat} name={name} changes={changes} />
          ))}
        </div>
      </Section>
    );
  },
  (before, after) => before.chat === after.chat && before.outside === after.outside && before.runs.length === after.runs.length && before.runs.every((run, i) => run.windows === after.runs[i]?.windows),
);

/** The records of the host's word outside any agent's work (his words to a session between turns, into a window, a session opened or closed), oldest first. */
export const OutsideRuns = drawnOnChange(
  (props: { outside: readonly ToldRun[]; notices: NoticeLines }) => {
    if (props.outside.length === 0) return null;
    return (
      <Section id="outside" title="Outside any agent's work">
        <ol class="rpe-steps">
          {props.outside.flatMap((told) =>
            told.notes.map((note) => (
              <li key={`${told.run}:${note.key}`} class="rpe-step note" data-outside={told.run}>
                <NoteView step={note} notices={props.notices} />
              </li>
            )),
          )}
        </ol>
      </Section>
    );
  },
  (before, after) => before.outside === after.outside && before.notices === after.notices,
);
