// A run as the Live and Turn pages draw it: its head (what it is, how it stands, what it spent), what
// went to the chat, and the tree of its agents, each with every step it took. Built only from the model
// (live-model.ts); no part holds state, so the same parts draw a run as it happens and a run long done.
// Every kind of record has its own words here; a kind this build does not know is drawn as it came.

import type { ComponentChildren } from "preact";
import type { ReleaseForm, RunStatus } from "rp-harness/contract";
import { labels } from "./board/feed-words";
import { Icon, type IconName } from "./icons";
import { Markdown, Written } from "./markdown";
import type { LimitHit, PromptNotice, RunOutcome, ToolResult, TraceRecord, TurnRunKind } from "../shared/api";
import { displayDefinitionName } from "../shared/moves";
import { Badge, Disclosure, drawnOnChange, Pre, type Tone } from "../frontend/components";
import { type AgentNode, type AgentState, agentState, agentUsage, byOf, type CallStep, type EventOf, lanesOf, type NoteStep, type RunNode, runTotals, type SessionNode, type Step, stretchState, type ToolStep } from "./live-model";
import { type NoticeLines, NO_NOTICES, noticeLine } from "./notice-words";
import { JOB_STATE_WORDS, stoppedByWords } from "./pages/jobs/words";
import { bytesWords, counted, duration, json, limitCount, limitName, num, tokenWords, usageCostWords } from "./words";
import { drawFailureCodeWords } from "../shared/picture-failures";

export const TURN_KIND_WORDS: Readonly<Record<TurnRunKind, string>> = { new: "New reply", swipe: "Swipe", regenerate: "Regenerate", continue: "Continue", impersonate: "Impersonation", settle: "Settle run", resume: "Resume", revise: "Revision" };

const RUN_WORDS: Readonly<Record<EventOf<"run_started">["run"], string>> = { turn: "Turn", job: "Job", talk: "Talk with an agent", stretch: "Standing session's stretch, woken by your words" };

export const STATUS_WORDS: Readonly<Record<RunStatus | "running", { words: string; tone: Tone }>> = {
  running: { words: "Running", tone: "accent" },
  released: { words: "Reply released", tone: "pos" },
  "no-reply": { words: "No reply", tone: "neg" },
  stopped: { words: "Stopped", tone: "warn" },
  limit: { words: "Stopped at a limit", tone: "warn" },
  failed: { words: "Failed", tone: "neg" },
};

/** Why a run's reply failed, as RPE's routes give it. */
type ReplyError = NonNullable<RunOutcome["error"]>;

/** How a run of `kind` stands, in words: a settle run writes nothing to the chat, so its ending with no reply is how it is meant to end; a run that released its reply and then failed, stopped or hit a limit says both. */
export function statusWords(kind: TurnRunKind | undefined, status: RunStatus | "running", released = false): { words: string; tone: Tone } {
  if (kind === "settle" && status === "no-reply") return { words: "Settled; nothing written to the chat", tone: "pos" };
  if (released && (status === "failed" || status === "limit" || status === "stopped")) return { words: `Reply released, then ${AFTER_RELEASE[status]}`, tone: STATUS_WORDS[status].tone };
  return STATUS_WORDS[status];
}

const AFTER_RELEASE: Readonly<Record<"failed" | "limit" | "stopped", string>> = { failed: "its run failed", limit: "its run stopped at a limit", stopped: "its run was stopped" };

/** Why a Settle now run ran, and what it does not do. */
export const SETTLE_WHY = "it ran because you pressed Settle now, and it writes nothing to the chat";
export const SETTLE_WORDS = `${SETTLE_WHY.charAt(0).toUpperCase()}${SETTLE_WHY.slice(1)}.`;

/** The run of a turn that answered it: its latest that is not a settle run, which writes nothing to the chat (as RPE takes the turn's reply). */
export function answeringRun<R extends { kind: TurnRunKind }>(runs: readonly R[]): R | undefined {
  return runs.findLast((r) => r.kind !== "settle");
}

const AGENT_WORDS: Readonly<Record<AgentState, { words: string; tone?: Tone }>> = {
  working: { words: "working", tone: "accent" },
  done: { words: "done", tone: "pos" },
  asked: { words: "asked its lead", tone: "gm" },
  limit: { words: "at a limit", tone: "warn" },
  stopped: { words: "stopped", tone: "warn" },
  failed: { words: "failed", tone: "neg" },
  unfinished: { words: "did not finish", tone: "warn" },
};

/** How an agent or a stretch stands, as a mark. */
export function AgentStateBadge(props: { state: AgentState }) {
  return <Badge tone={AGENT_WORDS[props.state].tone}>{AGENT_WORDS[props.state].words}</Badge>;
}

const FORM_WORDS: Readonly<Record<ReleaseForm, string>> = { tags: "its own text, in the reply tags", message: "a message of its own", narrator: "the narrator's draft", "narrator-live": "the narrator, live", file: "a finished file" };

/** A change to a part of the turn's reply draft: which part at which place, written, written again in its place or mended in place, its length after, and the file that holds it. */
export function replyPartWords(event: EventOf<"reply_part">): string {
  const which = `part ${event.order} of the reply, “${event.part}”`;
  const did = event.op === "written" ? `Wrote ${which}` : event.op === "rewritten" ? `Wrote ${which} again in its place` : `Mended ${which} in place`;
  return `${did}: ${counted(event.length, "character")}${event.file === undefined ? "" : ` (${event.file})`}`;
}

/** The parts a released reply draft went out as, in the order they were sent; "" for a reply released whole. */
export function releasedPartsWords(release: { parts?: readonly string[] }): string {
  return release.parts === undefined || release.parts.length === 0 ? "" : `, as its parts in order: ${release.parts.map((part) => `“${part}”`).join(", ")}`;
}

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
export function spokeWords(event: EventOf<"spoke">, by: string): string {
  const who = whoWords(event.from === "owner" ? "owner" : by);
  const to = event.window === true ? `into the window ${event.to}` : `to ${event.to}`;
  const wake = event.window === true ? (event.wake ? "waking its members" : "for its members to take, waking none") : event.wake ? "waking it" : "as a payload that waits, waking nothing";
  const urgent = event.urgent ? ", urgent: before it at its next request" : "";
  const attached = event.attach === undefined || event.attach.length === 0 ? "" : `; attached ${event.attach.join(", ")}`;
  return `${who} said ${to}, ${wake}${urgent}, ${event.wait ? "and waited for the answer" : "and went on without waiting"}${attached}`;
}

const TAKEN_WORDS: Readonly<Record<EventOf<"heard">["taken"], string>> = { start: "as its stretch began", request: "at its next request", listen: "by listening" };

/** One item a session heard: who heard it, from whom, where it was said, and when it took it. */
export function heardWords(event: EventOf<"heard">, by: string): string {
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
export function windowChangedWords(event: EventOf<"window_changed">, by: string): string {
  const who = whoWords(event.by === "owner" ? "owner" : by);
  const part = event.part === undefined ? "" : `, part “${event.part}”${event.version === undefined ? "" : `, version ${event.version}`}`;
  const length = event.length === undefined ? "" : `, ${counted(event.length, "character")}`;
  const added = event.members?.added === undefined || event.members.added.length === 0 ? "" : `; joined: ${event.members.added.map((m) => `${m.who} as ${m.as}`).join(", ")}`;
  const removed = event.members?.removed === undefined || event.members.removed.length === 0 ? "" : `; left: ${event.members.removed.join(", ")}`;
  const reason = event.reason === undefined ? "" : `; the reason given: “${event.reason}”`;
  return `${who} ${WINDOW_OP_WORDS[event.op]} the ${WINDOW_LIFE_WORDS[event.life]} window ${event.window}${part}${length}${added}${removed}${reason}${event.file === undefined ? "" : ` (${event.file})`}`;
}

const REPLY_ERROR_WORDS: Readonly<Record<ReplyError["code"], string>> = {
  "no-reply": "The lead's run ended with no reply released.",
  limit: "A limit was reached.",
  provider: "The model's provider failed.",
  stopped: "The turn was stopped.",
  failed: "The harness failed.",
  "no-definition": "No agent definition in force for the chat defines the turn's lead.",
  "no-tags": "The connection's replies are marked by tags, and no reply contract in force names them.",
  hook: "A hook of yours stopped the reply.",
  resume: "Going on with the turn was refused.",
  closed: "RPE stopped in order while the run worked.",
};

/** Why going on with a turn was refused (`ResumeRefusal`), in words. */
function resumeRefusedWords(refusal: NonNullable<ReplyError["resume"]>): string {
  switch (refusal.refused) {
    case "none":
      return "nothing of the turn can be gone on with any more";
    case "left":
      return "it left the chat's path, or a later run took its place";
    case "running":
      return "a run of the chat was under way";
    case "point":
      return `the turn has no call ${refusal.call} to go back to`;
    case "connection":
      return `${refusal.connection} names none of your connections`;
  }
}

/** What broke a model call that failed, in words. */
const FAILURE_WORDS: Readonly<Record<EventOf<"call_failed">["failure"], string>> = {
  connection: "the connection broke",
  timeout: "it timed out, or its answer went silent too long",
  overloaded: "the provider was busy or asked to slow down",
  server: "the provider's server failed",
  other: "it failed",
  credit: "no credit was left with the provider",
  key: "the provider refused the key",
  invalid: "the provider refused the request as invalid",
  "too-long": "the prompt was too long for the model",
  unmade: "it was never sent",
  refused: "the provider refused the request under its own policy",
  restarted: "RPE stopped while the call was in flight",
};

/** Where in a model call it broke, in words. */
const BROKE_AT_WORDS: Readonly<Record<EventOf<"call_failed">["at"], string>> = {
  before: "before any answer came",
  thinking: "while it was thinking",
  "tool-call": "while it was writing a tool call",
  text: "while it was writing, before any of the reply was shown",
  shown: "after some of the reply was shown",
};

/** The kinds of failure another try cannot help: never made again, whatever the settings say. */
const NEVER_AGAIN: Readonly<Partial<Record<EventOf<"call_failed">["failure"], true>>> = { credit: true, key: true, invalid: true, "too-long": true, unmade: true };

/** A failed model call in words: what broke it, where in the call, the category a provider gave a refusal, and whether it was made again, after what wait, as which try of how many. */
export function callFailedWords(event: EventOf<"call_failed">): string {
  const head = `Call ${event.call} failed ${BROKE_AT_WORDS[event.at]}: ${FAILURE_WORDS[event.failure]}${event.category === undefined ? "" : ` (its category: ${event.category})`}.`;
  if (event.retried) return `${head} Tried again after ${duration(event.wait ?? 0)}${event.asked === undefined ? "" : ` (the provider asked for ${duration(event.asked)})`}: try ${event.tries + 1} of ${event.retries + 1}.`;
  if (NEVER_AGAIN[event.failure] === true) return `${head} Not tried again: another try cannot help.`;
  if (event.tries > event.retries) return `${head} Not tried again${event.failure === "refused" ? " as it was" : ""}: all ${counted(event.tries, "try", "tries")} were made.`;
  return `${head} Not tried again: trying again after this kind of failure is switched off in Settings.`;
}

/** A refused call moved to the connection named for refused calls (`call_fallback`), in words; or why it could not be, so the work ended there. */
export function callFallbackWords(event: EventOf<"call_fallback">): string {
  const from = `${event.from.connection} · ${event.from.model}`;
  if (event.to !== undefined) return `Call ${event.call} went on on the connection for refused calls, ${event.to.connection} · ${event.to.model}, in place of ${from}; the rest of this agent's work runs there.`;
  return `Call ${event.call} could not go on on the connection for refused calls${event.error === undefined ? "" : `: ${event.error}`}. The work ended on the refusal.`;
}

/** A limit's head, in words: reached, or stopped at where it was not passed but too little was left under it for an answer (`floor`). */
function limitHead(hit: LimitHit): string {
  return `${hit.floor === undefined ? "Reached" : "Stopped at"} the limit on ${limitName(hit)}`;
}

/**
 * Why a reply failed, in words; null where the status beside it already says all of it. A limit is named, with how far it went; a provider
 * that failed after its call was made more than once says how many times, and what broke the last.
 */
export function replyErrorWords(error: ReplyError, status: RunStatus | "running"): string | null {
  if (error.code === status && error.detail === undefined && error.broke === undefined && error.limit === undefined) return null;
  const lead = error.agent === undefined ? "" : ` (the lead: ${error.agent})`;
  const detail = error.detail === undefined ? "" : ` ${error.detail}`;
  if (error.code === "limit" && error.limit !== undefined) return `${limitHead(error.limit)}: ${limitCount(error.limit)}${lead}.${detail}`;
  const limit = error.limit === undefined ? "" : `; the limit on ${limitName(error.limit)}: ${limitCount(error.limit)}`;
  const broke =
    error.broke === undefined
      ? ""
      : ` after ${counted(error.broke.tries, "try", "tries")}; the last time, ${FAILURE_WORDS[error.broke.failure]}${error.broke.category === undefined ? "" : ` (its category: ${error.broke.category})`}${error.broke.connection === undefined ? "" : `, on ${error.broke.connection}`}`;
  const said = error.detail === undefined ? "" : error.broke?.failure === "refused" ? ` In the provider's words: “${error.detail}”` : detail;
  const refused = error.resume === undefined ? "" : `: ${resumeRefusedWords(error.resume)}`;
  return `${REPLY_ERROR_WORDS[error.code].replace(/\.$/, "")}${refused}${broke}${limit}${lead}.${said}`;
}

/**
 * Why a run ended as it did, in words (`replyErrorWords`): its error, with the limit it reached where only its outcome or its record names
 * that (a limit reached after its reply went out, whose error says nothing); null where nothing says more than its status.
 */
export function whyEnded(error: ReplyError | null | undefined, status: RunStatus | "running", limit?: LimitHit): string | null {
  const said = error ?? (limit !== undefined ? { code: "limit" as const } : undefined);
  if (said === undefined) return null;
  return replyErrorWords(said.limit === undefined && limit !== undefined ? { ...said, limit } : said, status);
}

/**
 * How a run ended, in a line, from its outcome (the live trace's `run_ended`): why (`whyEnded`, the Turn page's words), after how it stands
 * where its reply had gone out first; how it stands, where nothing says why. The HUD's line for a turn that failed or reached a limit.
 */
export function endedWords(kind: TurnRunKind | undefined, outcome: Pick<RunOutcome, "status" | "released" | "limit" | "error">): string {
  const status = statusWords(kind, outcome.status, outcome.released).words;
  const why = whyEnded(outcome.error, "running", outcome.limit);
  if (why === null) return `${status}.`;
  return outcome.released ? `${status}. ${why}` : why;
}

/** What a run is, in a few words: "New reply, led by author". */
export function runTitle(run: Pick<RunNode, "started">): string {
  const started = run.started;
  if (started === null) return "A run";
  const what = started.run === "turn" ? (started.turn === undefined ? RUN_WORDS.turn : TURN_KIND_WORDS[started.turn]) : RUN_WORDS[started.run];
  return `${what}, led by ${started.lead}`;
}

/** How long a run has gone on, or took. */
export function runSpan(run: RunNode, now: number): number | null {
  const from = run.startedAt ?? run.firstAt;
  if (from === null) return null;
  return (run.endedAt ?? (run.outcome === null ? now : run.lastAt ?? from)) - from;
}

/** A run's head; `kind`, where the page knows it from RPE, names a settle run as one (the harness runs it as a continue) and its ending with no reply as normal. A job's run stands as its job does, in the Jobs page's words. */
export function RunHead(props: { run: RunNode; now: number; kind?: TurnRunKind }) {
  const { run } = props;
  const kind = props.kind ?? run.kind ?? undefined;
  const outcome = run.outcome?.status ?? "running";
  const released = run.released !== null || run.outcome?.released === true;
  const status = run.job === null ? statusWords(kind, outcome, released) : JOB_STATE_WORDS[run.job.state];
  const span = runSpan(run, props.now);
  const totals = runTotals(run);
  const failure = run.outcome?.error === undefined || (kind === "settle" && outcome === "no-reply") ? null : replyErrorWords(run.outcome.error, run.outcome.status);
  return (
    <div class="rpe-runhead" data-run={run.run}>
      <div class="lre-spread">
        <strong class="rpe-runhead-title">{kind === "settle" && run.started !== null ? `${TURN_KIND_WORDS.settle}, led by ${run.started.lead}` : runTitle(run)}</strong>
        <span class="lre-inline">
          <Badge tone={status.tone}>{status.words}</Badge>
          {span === null ? null : <span class="lre-muted lre-num">{run.outcome === null ? `for ${duration(span)}` : `in ${duration(span)}`}</span>}
        </span>
      </div>
      <div class="rpe-stats">
        <span>{counted(totals.agents, "agent")}</span>
        <span>{counted(totals.calls, "model call")}</span>
        <span>{counted(totals.tools, "tool call")}</span>
        <span>{counted(totals.rules, "rule fired", "rules fired")}</span>
        <span class="lre-num">{`${tokenWords(totals.usage)}${totals.usage.calls > 0 || totals.usage.cost !== undefined ? ` · ${usageCostWords(totals.usage)}` : ""}`}</span>
      </div>
      {kind === "settle" ? <p class="rpe-meta" data-settle>{SETTLE_WORDS}</p> : null}
      {failure === null ? null : <p class="lre-neg rpe-line">{failure}</p>}
    </div>
  );
}

/** What went to the chat: the reply's text as it streams, and the progress lines its thinking block was given. */
export function ReplyBox(props: { run: RunNode }) {
  const { reply } = props.run;
  const streaming = props.run.released === null && props.run.outcome === null;
  const progress = reply.progress.filter((line) => line !== "");
  if (reply.text === "" && progress.length === 0) return <p class="lre-muted rpe-line">{streaming ? "Nothing has gone to the chat yet." : "Nothing went to the chat."}</p>;
  return (
    <div class="lre-stack">
      {progress.length === 0 ? null : (
        <ul class="rpe-progress" aria-label="Progress lines in the chat's thinking block">
          {progress.map((line, i) => (
            <li key={i}>{line}</li>
          ))}
        </ul>
      )}
      {reply.text === "" ? null : <Pre text={reply.text} mono={false} live={streaming} />}
    </div>
  );
}

// ---------------------------------------------------------------- the tree

/**
 * The run's agents as a tree, by lane and by standing session: each lane its definitions name (the lead's first), each session in
 * it with its tier as a mark, its stretches in one place and the owner's words said to it, then its agents, each with the helpers it
 * started under it. An agent of no session stands in its lane alone. A run whose agents name no session and no lane is the plain
 * tree: the lead first, each agent under the one that started it. The owner's words in the run said to no session come first.
 * `notices` are the words of the notices file, for the records that are notices.
 */
export function AgentTree(props: { run: RunNode; now: number; notices?: NoticeLines }) {
  const notices = props.notices ?? NO_NOTICES;
  const { run, now } = props;
  const lanes = lanesOf(run);
  const plain = run.sessions.size === 0 && lanes.every((lane) => lane.lane === null);
  const told = run.told.filter((note) => note.record.event.kind !== "spoke" || note.record.event.window === true);
  return (
    <div class="rpe-tree">
      {told.length === 0 ? null : (
        <ol class="rpe-steps" aria-label="Your words in this run">
          {told.map((note) => (
            <li key={note.key} class="rpe-step note" data-seqs={note.seqs.join(",")}>
              <NoteView step={note} notices={notices} />
            </li>
          ))}
        </ol>
      )}
      {plain
        ? run.roots.map((id) => <AgentBox key={id} run={run} id={id} now={now} depth={0} notices={notices} />)
        : lanes.map((lane) => (
            <section key={lane.lane ?? ""} class="rpe-lane" data-lane={lane.lane ?? ""}>
              <p class="rpe-caption">{lane.lane === null ? "The Author and its staff" : `Lane: ${lane.lane}`}</p>
              {lane.items.map((item) =>
                "session" in item ? <SessionBox key={`session:${item.session.key}`} run={run} session={item.session} now={now} notices={notices} /> : <AgentBox key={item.agent.ref.id} run={run} id={item.agent.ref.id} now={now} depth={0} notices={notices} />,
              )}
            </section>
          ))}
    </div>
  );
}

/**
 * One standing session in a run. It is made new whenever anything of it changes (live-model.ts), so one that is the same object as at
 * the last redraw, and has no agent at work while the clock moves, is not drawn again: a redraw costs the session that changed.
 */
const SessionBox = drawnOnChange(
  (props: { run: RunNode; session: SessionNode; now: number; notices: NoticeLines }) => {
    const { run, session } = props;
    const lead = run.started !== null && run.started.lead === session.key;
    const defName = session.definition === null ? null : displayDefinitionName(session.definition);
    const what = defName === null ? null : session.plays === null ? defName : `${defName}, playing ${session.plays}`;
    return (
      <details class="rpe-session" open data-session={session.key}>
        <summary class="rpe-session-head">
          <Icon name={lead ? "wand" : "users"} size={18} />
          <span class="rpe-agent-name">{session.key}</span>
          {session.tier === null ? null : (
            <Badge tone="gm" title="Its tier">
              {session.tier}
            </Badge>
          )}
          <span class="rpe-meta">
            {[lead ? "the run's lead" : "standing session", what, session.stretches.length === 0 ? null : counted(session.stretches.length, "stretch", "stretches")].filter((part) => part !== null).join(" · ")}
          </span>
        </summary>
        <div class="rpe-agent-body">
          {session.stretches.length === 0 ? null : (
            <ul class="rpe-reports" aria-label="Its stretches in this run" data-stretches>
              {session.stretches.map((shown) => (
                <li key={shown.stretch.id} data-stretch={shown.stretch.id}>
                  {stretchLineWords(shown.stretch)}. <AgentStateBadge state={stretchState(run, shown)} />
                </li>
              ))}
            </ul>
          )}
          {session.told.length === 0 ? null : (
            <ol class="rpe-steps" aria-label="Your words to it">
              {session.told.map((note) => (
                <li key={note.key} class="rpe-step note" data-seqs={note.seqs.join(",")}>
                  <NoteView step={note} notices={props.notices} />
                </li>
              ))}
            </ol>
          )}
          {session.roots.map((id) => (
            <AgentBox key={id} run={run} id={id} now={props.now} depth={0} notices={props.notices} />
          ))}
        </div>
      </details>
    );
  },
  (before, after) => before.session === after.session && before.notices === after.notices && before.run.outcome === after.run.outcome && (before.now === after.now || after.session.open === 0 || after.run.outcome !== null),
);

function agentName(agent: AgentNode): string {
  const def = displayDefinitionName(agent.ref.definition);
  return agent.ref.plays === undefined ? def : `${def}, playing ${agent.ref.plays}`;
}

/** An agent another started, under it: drawn whole where it works for the same session, else named, since it is drawn under its own session. */
function Started(props: { run: RunNode; id: string; under: string | null; now: number; depth: number; notices: NoticeLines }) {
  const session = props.run.agents.get(props.id)?.session ?? null;
  if (session !== null && session !== props.under) return <p class="rpe-meta" data-elsewhere={props.id}>Started {props.id}, whose work is under the session {session}.</p>;
  return <AgentBox run={props.run} id={props.id} now={props.now} depth={props.depth} notices={props.notices} />;
}

/**
 * One agent, with the agents it started under it. A change to an agent makes it and every agent it works under new (live-model.ts),
 * so one that is the same object as at the last redraw, and is not at work while the clock moves, is not drawn again.
 */
export const AgentBox = drawnOnChange(
  (props: { run: RunNode; id: string; now: number; depth: number; notices: NoticeLines }) => {
    const agent = props.run.agents.get(props.id);
    if (agent === undefined) return null;
    const state = agentState(agent, props.run);
    const usage = agentUsage(agent);
    const calls = agent.steps.filter((s) => s.kind === "call").length;
    const rules = agent.steps.filter((s) => s.kind === "note" && s.record.event.kind === "rule_fired").length;
    const placed = new Set(agent.steps.flatMap((s) => (s.kind === "tool" ? s.agents : [])));
    const loose = agent.children.filter((id) => !placed.has(id));
    const last = agent.steps.findLast((s) => s.kind === "call")?.key;
    const tier = agent.ref.tier !== undefined && agent.session === null ? agent.ref.tier : null;
    return (
      <details class="rpe-agent" open data-agent={agent.ref.id} data-depth={props.depth}>
        <summary class="rpe-agent-head">
          <Icon name={props.depth === 0 ? "wand" : agent.ref.plays === undefined ? "users" : "user"} size={18} />
          <span class="rpe-agent-name">{agentName(agent)}</span>
          <Badge tone={AGENT_WORDS[state].tone}>{AGENT_WORDS[state].words}</Badge>
          {agent.stretch === null ? null : <Badge>stretch {agent.stretch.id}</Badge>}
          {tier === null ? null : (
            <Badge tone="gm" title="Its tier">
              {tier}
            </Badge>
          )}
          <span class="rpe-meta lre-num">
            {counted(calls, "call")}
            {rules > 0 ? ` · ${counted(rules, "rule fired", "rules fired")}` : ""} · {tokenWords(usage)}
            {usage.calls > 0 || usage.cost !== undefined ? ` · ${usageCostWords(usage)}` : ""}
          </span>
        </summary>
        <div class="rpe-agent-body">
          {agent.todo === null || agent.todo.length === 0 ? null : <TodoList items={agent.todo} />}
          <ol class="rpe-steps">
            {agent.steps.map((step) => (
              <li key={step.key} class={`rpe-step ${step.kind}`} data-seqs={step.seqs.join(",")}>
                <StepView step={step} run={props.run} now={props.now} depth={props.depth} last={step.key === last} under={agent.session} notices={props.notices} />
              </li>
            ))}
          </ol>
          {loose.length === 0 ? null : (
            <div class="rpe-children">
              {loose.map((id) => (
                <Started key={id} run={props.run} id={id} under={agent.session} now={props.now} depth={props.depth + 1} notices={props.notices} />
              ))}
            </div>
          )}
        </div>
      </details>
    );
  },
  (before, after) => {
    const agent = after.run.agents.get(after.id);
    return (
      before.id === after.id &&
      before.depth === after.depth &&
      before.notices === after.notices &&
      before.run.agents.get(before.id) === agent &&
      before.run.outcome === after.run.outcome &&
      (before.now === after.now || agent === undefined || agent.ended !== null || after.run.outcome !== null)
    );
  },
);

function TodoList(props: { items: readonly { text: string; done: boolean }[] }) {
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

/** Whether a step's words still move with the clock: a call not yet answered, a tool not yet ended. */
function moving(step: Step): boolean {
  return step.kind === "call" ? step.answer === null : step.kind === "tool" && step.ended === null;
}

/**
 * One step of an agent. A run changes only along the path of what came (live-model.ts), so a step that
 * is the same object as at the last redraw, and does not move with the clock, is not drawn again: a
 * redraw of a long run costs what changed in it, not all it holds. A tool call that started agents is
 * drawn again when one of those agents changed, since their steps live in the run beside it. `under` is
 * the session the step's agent works for.
 */
export const StepView = drawnOnChange(
  (props: { step: Step; run: RunNode; now: number; depth: number; last: boolean; under: string | null; notices: NoticeLines }) => {
    const { step } = props;
    if (step.kind === "call") return <CallView step={step} open={props.last} now={props.now} />;
    if (step.kind === "tool") return <ToolView step={step} run={props.run} now={props.now} depth={props.depth} under={props.under} notices={props.notices} />;
    return <NoteView step={step} notices={props.notices} />;
  },
  (before, after) =>
    before.step === after.step &&
    before.last === after.last &&
    before.depth === after.depth &&
    before.under === after.under &&
    before.notices === after.notices &&
    (before.now === after.now || !moving(after.step)) &&
    (after.step.kind !== "tool" || after.step.agents.length === 0 || (before.run.outcome === after.run.outcome && after.step.agents.every((id) => before.run.agents.get(id) === after.run.agents.get(id)))),
);

function CallView(props: { step: CallStep; open: boolean; now: number }) {
  const { step } = props;
  const answer = step.answer;
  const thinking = answer?.thinking ?? step.streamed.thinking;
  return (
    <div class="lre-stack">
      <div class="rpe-step-head">
        <Icon name="sparkle" size={16} />
        <span class="rpe-step-title">Model call {step.call}</span>
        <Badge>{answer?.model ?? step.sent.model}</Badge>
        {answer?.stop === "resending" || answer?.cutToFit === true ? <Badge tone="warn">resent smaller</Badge> : null}
        <span class="rpe-meta lre-num">
          {counted(step.sent.messages, "message")} · {counted(step.sent.tools, "tool")}
          {answer === null
            ? step.streamed.text === "" && step.streamed.thinking === ""
              ? ` · sent, no answer yet for ${duration(props.now - step.at)}`
              : ` · writing for ${duration(props.now - step.at)}`
            : ` · ${duration(answer.ms)} · ${tokenWords(answer.usage)}${answer.usage.calls > 0 || answer.usage.cost !== undefined ? ` · ${usageCostWords(answer.usage, answer.cutShort ? { cutShort: true } : undefined)}` : ""} · ${answer.stop}`}
        </span>
      </div>
      {answer?.stop === "resending" || answer?.cutToFit === true ? (
        <p class="rpe-meta">The provider cut the request to fit its window with nothing written: this try was made again smaller.</p>
      ) : answer?.error === undefined ? null : (
        <p class="lre-neg rpe-line">{answer.error}</p>
      )}
      {/* Thinking shows as it arrives, and stays open on an agent's latest call. */}
      {thinking === "" ? null : (
        <Disclosure summary="Thinking" defaultOpen={answer === null || props.open}>
          <Pre text={thinking} mono={false} live={answer === null} />
        </Disclosure>
      )}
      {answer === null ? (
        step.streamed.text === "" ? null : <Pre text={step.streamed.text} mono={false} live />
      ) : answer.text === "" ? null : (
        <Disclosure summary="What it wrote" defaultOpen={props.open}>
          <Markdown text={answer.text} class="lre-md rpe-written" />
        </Disclosure>
      )}
      {answer === null || answer.toolCalls.length === 0 ? null : <p class="rpe-meta">Asked for: {answer.toolCalls.map((c) => c.name).join(", ")}</p>}
    </div>
  );
}

/** A tool's answer as its model was shown it: text as written, a picture by its type. */
export function resultText(result: ToolResult): string {
  return result.content.map((part) => (part.type === "text" ? part.text : `[a picture, ${part.mimeType}]`)).join("\n");
}

function ToolView(props: { step: ToolStep; run: RunNode; now: number; depth: number; under: string | null; notices: NoticeLines }) {
  const { step } = props;
  const ended = step.ended;
  const result = ended?.result;
  return (
    <div class="lre-stack">
      <div class="rpe-step-head">
        <Icon name="wrench" size={16} />
        <span class="rpe-step-title">{step.started.tool}</span>
        {step.started.via === undefined ? null : <Badge>{step.started.via === "codemode" ? "from a script (code mode)" : `through ${step.started.via}`}</Badge>}
        {ended === null ? <Badge tone="accent">running</Badge> : result?.error === true ? <Badge tone="neg">failed</Badge> : ended.clean ? <Badge tone="pos">clean</Badge> : <Badge tone="warn">with reports</Badge>}
        {ended?.endedRun === true ? <Badge>ended the run</Badge> : null}
        <span class="rpe-meta lre-num">{ended === null ? `for ${duration(props.now - step.at)}` : duration(ended.ms)}</span>
      </div>
      <Disclosure summary="Arguments">
        <Pre text={json(step.started.args)} />
      </Disclosure>
      {step.updates.map((update, i) => (
        <Disclosure key={i} summary={`While it ran (${i + 1})`}>
          <Pre text={resultText(update)} />
        </Disclosure>
      ))}
      {step.agents.length === 0 ? null : (
        <div class="rpe-children">
          {step.agents.map((id) => (
            <Started key={id} run={props.run} id={id} under={props.under} now={props.now} depth={props.depth + 1} notices={props.notices} />
          ))}
        </div>
      )}
      {result === undefined ? null : (
        <div class="lre-stack" data-answer>
          <span class="rpe-caption">Its answer</span>
          {step.agents.length === 0 ? <Pre text={resultText(result)} /> : <Written text={resultText(result)} />}
          {result.reports === undefined || result.reports.length === 0 ? null : (
            <ul class="rpe-reports" aria-label="What it reported">
              {result.reports.map((line, i) => (
                <li key={i}>{line}</li>
              ))}
            </ul>
          )}
          {result.marks === undefined || result.marks.length === 0 ? null : (
            <span class="lre-inline">
              {result.marks.map((mark) => (
                <Badge key={mark} tone="gm">
                  {mark}
                </Badge>
              ))}
            </span>
          )}
          {result.details === undefined ? null : (
            <Disclosure summary="Details">
              <Pre text={json(result.details)} />
            </Disclosure>
          )}
        </div>
      )}
    </div>
  );
}

export function noticeWords(notice: PromptNotice): string {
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
export function goneOnWords(event: Extract<TraceRecord["event"], { kind: "resumed"; run: unknown }>): string {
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
      if (f === null) return <NoteHead icon="bolt" title={labels.rule_fired} />;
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
