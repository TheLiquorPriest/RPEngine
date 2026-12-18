// PLAN §2B. Render a single saved event in a turn’s history.
import { RUN_WORDS, STATUS_WORDS, TURN_KIND_WORDS, callFailedWords, callFallbackWords, limitHead, releasedPartsWords, replyPartWords } from "../../live/turn-words";
import type { ComponentChildren } from "preact";
import { Icon, type IconName } from "../../icons";
import { Written } from "../../markdown";
import type { PromptNotice, TraceRecord } from "../../../shared/api";
import { displayDefinitionName } from "../../../shared/moves";
import { Badge, Disclosure, Pre, type Tone } from "../../../frontend/components";
import { byOf, type AgentState, type EventOf, type NoteStep } from "../../live/types";
import { type NoticeLines, noticeLine } from "../../notice-words";
import { JOB_STATE_WORDS, stoppedByWords } from "../jobs/words";
import { bytesWords, counted, duration, json, limitCount, limitName, num, tokenWords, usageCostWords } from "../../words";
import { drawFailureCodeWords } from "../../../shared/picture-failures";
type ReleaseForm = import("../../../shared/api").Release["form"];

export const AGENT_WORDS: Readonly<Record<AgentState, { words: string; tone?: Tone }>> = {
  working: { words: "working", tone: "accent" },
  done: { words: "done", tone: "pos" },
  asked: { words: "asked its lead", tone: "gm" },
  limit: { words: "at a limit", tone: "warn" },
  stopped: { words: "stopped", tone: "warn" },
  failed: { words: "failed", tone: "neg" },
  unfinished: { words: "did not finish", tone: "warn" },
};

export function TodoList(props: { items: readonly { text: string; done: boolean }[] }) {
  return (
    <ul class="rpe-todo" aria-label="Its todo list">
      {props.items.map((item, i) => (
        <li key={i} data-done={item.done ? "true" : "false"}>
          <Icon name={item.done ? "check" : "minus"} size={14} />
          <span>{item.text}</span>
        </li>
      ))}
    </ul>
  );
}

const FORM_WORDS: Readonly<Record<ReleaseForm, string>> = { tags: "its own text, in the reply tags", message: "a message of its own", narrator: "the narrator's draft", "narrator-live": "the narrator, live", file: "a finished file" };

const COMPACTED_WORDS: Readonly<Record<EventOf<"compacted">["reason"], string>> = { "would-not-fit": "it would not have fit", background: "a background summary ahead of the limit", refused: "the model refused it", asked: "asked for", fold: "its records passed their size" };

/** What an agent did to its own window, in words, before the things it touched. */
const WINDOW_WORDS: Readonly<Record<EventOf<"window">["action"], string>> = { let_go: "Let go of", note: "Put its own note in place of", restore: "Brought back", handoff: "Went on in a fresh window with", replaced: "A newer copy took the place of", rescued: "Shortened to fit the window:" };

const UNHELD_WORDS: Readonly<Record<EventOf<"tool_unheld">["reason"], string>> = { unregistered: "its definition lists it, and nobody registered it", shadowed: "a host's tool took a name of the harness's own and was left out", withdrawn: "the host withdrew it since the session opened, and it answers that it is gone" };

/** What began a stretch: the owner's words, a job, or a turn's run. */
function stretchCauseWords(cause: EventOf<"stretch_began">["stretch"]["cause"]): string {
  if ("owner" in cause) return "woken by your words";
  if (cause.job !== undefined) return `for job ${cause.job}`;
  return cause.turn === undefined ? `for run ${cause.run}` : `for turn ${cause.turn}`;
}

/** A stretch in a line: what caused it, the stretch it went on from, and what it took from its inbox. */
export function stretchLineWords(stretch: EventOf<"stretch_began">["stretch"]): string {
  const from = stretch.base === undefined ? "the session's first" : `going on from stretch ${stretch.base}`;
  const replayed = stretch.replayed === undefined || stretch.replayed.length === 0 ? "" : `, ${counted(stretch.replayed.length, "stretch", "stretches")} of another line laid again after its start`;
  return `Stretch ${stretch.id}, ${stretchCauseWords(stretch.cause)}, under turn ${stretch.turn} (${from}${replayed}); it took ${counted(stretch.took.words, "message")} that woke it and ${counted(stretch.took.payloads, "payload")}`;
}

/** Who did what a record says, in words: you for the host's word, else the agent's key or handle. */
function whoWords(by: string): string {
  return by === "owner" ? "You" : by;
}

/** Words said to a session or into a shared window: who said them to whom, whether they woke it or wait, put first, and whether the speaker waited for the answer. */
function spokeWords(event: EventOf<"spoke">, by: string): string {
  const who = whoWords(event.from === "owner" ? "owner" : by);
  const to = event.window === true ? `into the window ${event.to}` : `to ${event.to}`;
  const wake = event.window === true ? (event.wake ? "waking its members" : "for its members to take, waking none") : event.wake ? "waking it" : "as a payload that waits, waking nothing";
  const urgent = event.urgent ? ", urgent: before it at its next request" : "";
  const attached = event.attach === undefined || event.attach.length === 0 ? "" : `; attached ${event.attach.join(", ")}`;
  return `${who} said ${to}, ${wake}${urgent}, ${event.wait ? "and waited for the answer" : "and went on without waiting"}${attached}`;
}

const TAKEN_WORDS: Readonly<Record<EventOf<"heard">["taken"], string>> = { start: "as its stretch began", request: "at its next request", listen: "by listening" };

/** One item a session heard: who heard it, from whom, where it was said, and when it took it. */
function heardWords(event: EventOf<"heard">, by: string): string {
  const from = event.from === "owner" ? "your words" : `words from ${event.from}`;
  return `${whoWords(by)} heard ${from}${event.window === undefined ? "" : ` in the window ${event.window}`}, ${TAKEN_WORDS[event.taken]}${event.wake ? "" : " (a payload)"}${event.urgent ? " (urgent)" : ""}`;
}

const WINDOW_LIFE_WORDS: Readonly<Record<EventOf<"window_changed">["life"], string>> = { turn: "turn's", scene: "scene's", chat: "chat's" };
const WINDOW_OP_WORDS: Readonly<Record<EventOf<"window_changed">["op"], string>> = {
  made: "made",
  opened: "opened",
  closed: "closed",
  wrote: "wrote in",
  edited: "mended",
  locked: "locked",
  amended: "amended",
  said: "spoke into",
  members: "changed the members of",
};

/** A shared window changed: who did what to which window, the part and its version, its length, who joined or left, and an amendment's reason. */
function windowChangedWords(event: EventOf<"window_changed">, by: string): string {
  const who = whoWords(event.by === "owner" ? "owner" : by);
  const part = event.part === undefined ? "" : `, part “${event.part}”${event.version === undefined ? "" : `, version ${event.version}`}`;
  const length = event.length === undefined ? "" : `, ${counted(event.length, "character")}`;
  const added = event.members?.added === undefined || event.members.added.length === 0 ? "" : `; joined: ${event.members.added.map((m) => `${m.who} as ${m.as}`).join(", ")}`;
  const removed = event.members?.removed === undefined || event.members.removed.length === 0 ? "" : `; left: ${event.members.removed.join(", ")}`;
  const reason = event.reason === undefined ? "" : `; the reason given: “${event.reason}”`;
  return `${who} ${WINDOW_OP_WORDS[event.op]} the ${WINDOW_LIFE_WORDS[event.life]} window ${event.window}${part}${length}${added}${removed}${reason}${event.file === undefined ? "" : ` (${event.file})`}`;
}

function noticeWords(notice: PromptNotice): string {
  switch (notice.kind) {
    case "changed":
      return `The part marked ${notice.marker} changed.`;
    case "gone":
      return `The part marked ${notice.marker} is gone.`;
    case "unclaimed":
      return `Text no part claims: message ${notice.message}, characters ${notice.start} to ${notice.end}.`;
    case "order":
      return `The parts came in a new order: ${notice.markers.join(", ")}.`;
    case "preset":
      return `The preset changed${notice.now === null ? "" : ` to ${notice.now.name}`}.`;
    case "unmapped":
      return "This preset has no prompt map yet.";
    case "incomplete":
      return "The prompt map does not cover the whole prompt.";
  }
}

function NoteHead(props: { icon: IconName; title: string; children?: ComponentChildren }) {
  return (
    <div class="rpe-step-head">
      <Icon name={props.icon} size={16} />
      <span class="rpe-step-title">{props.title}</span>
      {props.children}
    </div>
  );
}

/** A run that went on after RPE started again (`resumed`), in the notices file's words (`run_resumed`); undefined where the file holds no line for it. */
export function resumedWords(event: Extract<TraceRecord["event"], { kind: "resumed"; run: unknown }>, notices: NoticeLines): string | undefined {
  return noticeLine(notices, "run_resumed", { run: RUN_WORDS[event.run].toLowerCase(), ...(event.agents.length === 0 ? {} : { agents: event.agents.join(", ") }) });
}

const AFTER_WORDS: Readonly<Record<Exclude<Extract<TraceRecord["event"], { kind: "resumed"; run: unknown }>["after"], "restart">, string>> = {
  failed: "it failed",
  stopped: "it was stopped",
  limit: "it reached a limit",
  cancelled: "it was cancelled",
};

/** A run that went on with work that stopped, at his press (Resume): what it went on after, on what, from which point, and whether its work was whole. */
function goneOnWords(event: Extract<TraceRecord["event"], { kind: "resumed"; run: unknown }>): string {
  const after = event.after === "restart" ? "RPE started again" : AFTER_WORDS[event.after];
  const on = event.changed === undefined ? "" : `, on ${[event.changed.connection, event.changed.model, event.changed.effort === undefined ? undefined : `effort ${event.changed.effort}`].filter((part) => part !== undefined).join(" · ")}`;
  const back = event.back === undefined ? "" : `, from call ${event.back.call}; ${counted(event.back.writes, "write")} of its tools after it stand`;
  return `Went on with the ${RUN_WORDS[event.run].toLowerCase()}'s work after ${after}${on}${back}${event.whole === false ? ". Its work was rebuilt without its thinking" : ""}.`;
}

/** One record drawn in its own words: a step of an agent, or a record of the host's word. */
export function NoteView(props: { step: NoteStep; notices: NoticeLines }) {
  const record: TraceRecord = props.step.record;
  const { notices } = props;
  const event = record.event;
  switch (event.kind) {
    case "run_started":
      return <NoteHead icon="route" title={`The run began: ${event.run === "turn" && event.turn !== undefined ? TURN_KIND_WORDS[event.turn].toLowerCase() : RUN_WORDS[event.run].toLowerCase()}, led by ${event.lead}`} />;
    case "agent_started":
      return (
        <div class="lre-stack">
          <NoteHead icon="user-plus" title="Began work">
            <span class="rpe-meta">
              {event.connection} · {event.model}
              {event.effort === undefined ? "" : event.set !== undefined && event.set !== event.effort ? ` · set to think at ${event.set}; this model has no level so high and is sent ${event.effort}` : ` · effort ${event.effort}`} · session {event.session}
            </span>
          </NoteHead>
          {event.given.length === 0 ? null : <p class="rpe-meta">Given: {event.given.join(", ")}</p>}
        </div>
      );
    case "effort_lowered":
      return <NoteHead icon="alert" title={`The provider refused effort ${event.asked} on ${event.connection} · ${event.model}: sent ${event.sent}`} />;
    case "warm_unmade":
      return <NoteHead icon="alert" title="No warm read of its requests can be made: its model thinks to a budget, and the read would not read the provider's cache as the request did" />;
    case "call_failed":
      return (
        <div class="lre-stack">
          <NoteHead icon="alert" title={callFailedWords(event)} />
          <p class="rpe-meta">In the provider's words: {event.words}</p>
          {event.kept === undefined ? null : <p class="rpe-meta">The refused request is kept whole in the turn's folder: {event.kept}</p>}
        </div>
      );
    case "call_fallback":
      return <NoteHead icon={event.to === undefined ? "alert" : "route"} title={callFallbackWords(event)} />;
    case "intent":
      return (
        <div class="lre-stack">
          <NoteHead icon="flag" title="Wrote its intent record" />
          <Written text={event.text} />
        </div>
      );
    case "rule_fired": {
      const f = event.firing;
      if (f === null) return <NoteHead icon="bolt" title={"Rule fired"} />;
      return (
        <div class="lre-stack">
          <NoteHead icon="bolt" title={`Rule fired: ${f.title === undefined ? f.rule : `${f.title} (${f.rule})`}`}>
            <Badge tone="gm">{f.action}</Badge>
            <span class="rpe-meta">at {f.moment}</span>
          </NoteHead>
          <p class="rpe-meta">
            {f.tool === undefined ? "" : `On ${f.watched === undefined ? "a call" : `the ${f.watched}`} of ${f.tool}${f.callId === undefined ? "" : ` (${f.callId})`}. `}
            From {f.path} ({f.level}).
          </p>
          {f.matched === undefined ? null : <p class="rpe-line">Matched: {f.matched}</p>}
          {f.fact === undefined ? null : (
            <p class="rpe-line">
              Fact {f.fact.name}: {num(f.fact.value.count)}
              {f.fact.value.names === undefined ? "" : ` (${f.fact.value.names.join(", ")})`}
            </p>
          )}
          {f.dropped === undefined ? null : (
            <Disclosure summary="What it cut before it was shown">
              <Pre text={f.dropped} mono={false} />
            </Disclosure>
          )}
        </div>
      );
    }
    case "hook":
      return <NoteHead icon="link" title={`Hook ${event.hook} at ${event.on}: ${event.outcome}, ${duration(event.ms)}`} />;
    case "approval_asked":
      return <NoteHead icon="lock" title={`Waited for your word before ${event.tool} (${event.lane})`} />;
    case "approval_answered":
      return <NoteHead icon="lock" title={`Your word on ${event.tool}: ${event.answer.go ? "go ahead" : `no${event.answer.reason === undefined ? "" : `: ${event.answer.reason}`}`}`} />;
    case "prompt_notices":
      return (
        <div class="lre-stack">
          <NoteHead icon="info" title="What changed in the prompt" />
          <ul class="rpe-reports">
            {event.notices.map((notice, i) => (
              <li key={i}>{noticeWords(notice)}</li>
            ))}
          </ul>
        </div>
      );
    case "todo":
      return (
        <div class="lre-stack">
          <NoteHead icon="checklist" title="Its todo list now" />
          <TodoList items={event.items} />
        </div>
      );
    case "workflow": {
      // A workflow chosen, a phase of it entered with the skills it gave whole, or one handed to the briefing for the turn's situations.
      const title =
        event.by === "situation"
          ? `Handed the workflow ${event.workflow} for this turn's situation${(event.situations?.length ?? 0) === 1 ? "" : "s"}${event.situations === undefined || event.situations.length === 0 ? "" : `: ${event.situations.join(", ")}`}`
          : event.phase === undefined
            ? `Chose the workflow ${event.workflow}`
            : `Entered the phase ${event.phase} of the workflow ${event.workflow}${event.skills === undefined || event.skills.length === 0 ? "" : `, given whole the skill${event.skills.length === 1 ? "" : "s"} ${event.skills.join(", ")}`}`;
      return <NoteHead icon="route" title={title} />;
    }
    case "limit":
      return <NoteHead icon="alert" title={`${limitHead(event.hit)}: ${limitCount(event.hit)}`} />;
    case "progress_missing": {
      // Its words are the notices file's, whatever they are; a line the file no longer holds leaves the event drawn as it came.
      const words = noticeLine(notices, "progress_missing", { time: event.time });
      if (words === undefined) return <NoteHead icon="code" title={`${event.kind}: ${json(event)}`} />;
      return <NoteHead icon="alert" title={words} />;
    }
    case "released":
      return <NoteHead icon="send" title={`Released the reply: ${FORM_WORDS[event.release.form]}, ${counted(event.release.length, "character")}${releasedPartsWords(event.release)}${(event.release.pictures?.length ?? 0) === 0 ? "" : `, with ${counted(event.release.pictures!.length, "picture")}`}${event.release.path === undefined ? "" : ` (${event.release.path})`}`} />;
    case "picture_drawn":
      return (
        <div class="lre-stack" data-trace-picture-drawn={event.callId}>
          <NoteHead icon="sparkle" title={`Drew ${counted(event.pictures, "picture")} on ${event.connection} · ${event.model} in ${duration(event.ms)} (${counted(event.tries, "try", "tries")}), ${tokenWords(event.usage)}`} />
          {event.said === undefined || event.said === "" ? null : <p class="rpe-line">{event.said}</p>}
        </div>
      );
    case "picture_kept":
      return (
        <div class="lre-stack" data-trace-picture-kept={event.callId}>
          <NoteHead
            icon={event.unkept === undefined ? "check" : "alert"}
            title={
              event.kept.length === 0
                ? "No drawn picture could be kept"
                : `Kept ${counted(event.kept.length, "picture")}${event.kept.some((k) => k.reply) ? ` (${counted(event.kept.filter((k) => k.reply).length, "picture")} with reply)` : ""}`
            }
          />
          {event.kept.length === 0 ? null : (
            <ul class="rpe-reports">
              {event.kept.map((item) => (
                <li key={item.path}>
                  <code>{item.path}</code> ({item.mimeType}, {bytesWords(item.bytes)}
                  {item.width !== undefined && item.height !== undefined ? `, ${item.width}×${item.height}` : ""}
                  {item.reply ? ", goes with reply" : ""})
                </li>
              ))}
            </ul>
          )}
          {event.unkept === undefined ? null : (
            <p class="lre-neg rpe-line" data-picture-unkept>
              {counted(event.unkept.pictures, "picture")} drawn and paid for could not be kept: {event.unkept.reason}.
            </p>
          )}
        </div>
      );
    case "picture_failed":
      return (
        <NoteHead
          icon="alert"
          title={drawFailureCodeWords(event.failure, {
            ...(event.connection !== undefined ? { connection: event.connection } : {}),
            ...(event.model !== undefined ? { model: event.model } : {}),
            ...(event.status !== undefined ? { status: event.status } : {}),
            ...(event.said !== undefined ? { said: event.said } : {}),
            tries: event.tries,
            retries: event.retries,
            retried: event.retried,
          })}
        />
      );
    case "reply_part":
      return <NoteHead icon="edit" title={replyPartWords(event)} />;
    case "compacted":
      return <NoteHead icon="shrink" title={`Compacted session ${event.session}: ${num(event.before)} to ${num(event.after)} tokens (${COMPACTED_WORDS[event.reason]}; ${event.of === "turns" ? "its earlier turns" : "the run's older calls"}${event.keptTurns === undefined ? "" : `, ${counted(event.keptTurns, "turn")} kept as they were`})`} />;
    case "window":
      return (
        <NoteHead
          icon="shrink"
          title={`${WINDOW_WORDS[event.action]} ${counted(event.items.length, "thing")} of its window (${num(event.items.reduce((sum, item) => sum + item.tokens, 0))} tokens): ${num(event.sparedTokens)} tokens spared on each later call, ${num(event.costTokens)} spent once`}
        />
      );
    case "session":
      if (event.change === "unkept") {
        const why =
          event.code === "seat_copy_failed"
            ? `its database copy could not be made${event.to === undefined ? "" : ` to ${event.to}`}${event.cause === undefined ? "" : `: ${event.cause}`}`
            : event.code === "seat_behind"
              ? `its database is at schema ${event.version ?? "?"} (current ${event.current ?? "?"}) and this process reads alone`
              : event.code === "seat_migration_refused"
                ? `its database migration was refused${event.cause === undefined ? "" : `: ${event.cause}`}`
                : event.code === "seat_unopened"
                  ? `its database could not be opened${event.cause === undefined ? "" : `: ${event.cause}`}`
                  : event.code === "seat_uncarried"
                    ? `an earlier build's database could not be carried into the chat's database${event.cause === undefined ? "" : `: ${event.cause}`}`
                    : event.code === "seat_changed_in_copy"
                      ? "an earlier build's database changed while it was being copied into the chat's database"
                      : event.code === "seat_carried_in_part"
                        ? "an earlier build's database was written again after carry; its new lines were carried in part"
                        : event.code === "seat_carry_pending"
                          ? "an earlier build's database waits for a writing host to carry it into the chat's database"
                          : `another process holds the database${event.path === undefined ? "" : ` (${event.path})`}`;
        return <NoteHead icon="alert" title={`Session ${event.session}${event.key === undefined ? "" : ` (${event.key})`} unkept: ${why}`} />;
      }
      return <NoteHead icon="book" title={`Session ${event.session}${event.key === undefined ? "" : ` (${event.key})`} ${event.change}${event.from === undefined ? "" : ` from ${event.from}`}${event.turn === undefined ? "" : `, for turn ${event.turn}`}${event.by === undefined ? "" : ", by your press"}${event.reason === undefined ? "" : `: ${event.reason}`}`} />;
    case "carry":
      return <NoteHead icon="route" title={`Carried earlier database of session ${event.root} (${event.done} of ${event.of}, ${num(event.bytes)} bytes)`} />;
    case "turn_settled":
      return <NoteHead icon="check" title={`Every piece of work for turn ${event.turn} has ended`} />;
    case "tool_unheld":
      return <NoteHead icon="alert" title={`Tool ${event.tool} of ${displayDefinitionName(event.definition)}: ${UNHELD_WORDS[event.reason]}`} />;
    case "rule_failed":
      return <NoteHead icon="alert" title={event.why === "time" ? `Rule ${event.rule} (${event.path}) ran out of time on a text of ${counted(event.length, "character")}: counted as no match` : `Rule ${event.rule} (${event.path}) could not run its command: ${event.detail}`} />;
    case "rule_waiting":
      return (
        <div class="lre-stack">
          <NoteHead
            icon="alert"
            title={`Your rule ${event.rule} (${event.path}) matched, but its command ${event.state === "waiting" ? "waits for you to allow it" : "is switched off"}, so it did not run and the rule did not fire. To allow it, type on the server: rpe allow ${event.thing.name}`}
          />
          <p class="rpe-meta">Its command: {event.thing.target}</p>
        </div>
      );
    case "job": {
      const stopped = stoppedByWords(event.job);
      return (
        <div class="lre-stack">
          <NoteHead icon="briefcase" title={`Job ${event.job.id} (${event.job.agent}): ${JOB_STATE_WORDS[event.job.state].words}`} />
          <p class="rpe-line">{event.job.brief}</p>
          {stopped === null ? null : <p class="rpe-meta">{stopped}</p>}
          {event.job.report === undefined ? null : <Written text={event.job.report} />}
        </div>
      );
    }
    case "resumed": {
      // A run that went on after RPE started again: the notices file's words, or the event as it came where the file holds no line for it.
      // A run that went on with work that stopped, at his press: what it went on after, and what the press changed.
      if ("run" in event && event.after !== "restart") return <NoteHead icon="route" title={goneOnWords(event)} />;
      const words = "run" in event ? resumedWords(event, notices) : undefined;
      if (words === undefined) return <NoteHead icon="code" title={`${event.kind}: ${json(event)}`} />;
      return <NoteHead icon="route" title={words} />;
    }
    case "agent_ended":
      return <NoteHead icon="check" title={`Ended: ${AGENT_WORDS[event.status].words}${event.limit === undefined ? "" : ` (at its limit on ${limitName(event.limit)}: ${limitCount(event.limit)})`}, ${counted(event.usage.calls, "call")}, ${tokenWords(event.usage)}${event.usage.calls > 0 || event.usage.cost !== undefined ? `, ${usageCostWords(event.usage)}` : ""}`} />;
    case "stretch_began":
      return <NoteHead icon="route" title={`Session ${event.stretch.key} began: ${stretchLineWords(event.stretch).replace(/^S/, "s")}`} />;
    case "spoke":
      return (
        <div class="lre-stack">
          <NoteHead icon="send" title={spokeWords(event, byOf(record))} />
          <Written text={event.text} />
        </div>
      );
    case "heard":
      return (
        <div class="lre-stack">
          <NoteHead icon="info" title={heardWords(event, byOf(record))} />
          <Written text={event.text} />
        </div>
      );
    case "window_changed":
      return <NoteHead icon="edit" title={windowChangedWords(event, byOf(record))} />;
    case "run_ended":
      return <NoteHead icon="flag" title={`The run ended: ${STATUS_WORDS[event.outcome.status].words.toLowerCase()}, ${counted(event.outcome.usage.calls, "call")}, ${tokenWords(event.outcome.usage)}${event.outcome.usage.calls > 0 || event.outcome.usage.cost !== undefined ? `, ${usageCostWords(event.outcome.usage)}` : ""}`} />;
    default:
      // A start whose step is missing here, or a kind this build does not know: drawn as it came.
      return (
        <div class="lre-stack">
          <NoteHead icon="code" title={event.kind} />
          <Pre text={json(event)} />
        </div>
      );
  }
}
