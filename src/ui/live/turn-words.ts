// PLAN §2B. Shared wording for Play, Live and the recorded turn.
import type { LimitHit, RunOutcome, TurnRunKind } from "../../shared/api";
import type { Tone } from "../../frontend/components";
import type { EventOf, RunNode } from "./types";
import { counted, duration, limitCount, limitName } from "../words";
type RunStatus = RunOutcome["status"];

export const TURN_KIND_WORDS: Readonly<Record<TurnRunKind, string>> = { new: "New reply", swipe: "Swipe", regenerate: "Regenerate", continue: "Continue", impersonate: "Impersonation", settle: "Settle run", resume: "Resume", revise: "Revision" };

export const RUN_WORDS: Readonly<Record<EventOf<"run_started">["run"], string>> = { turn: "Turn", job: "Job", talk: "Talk with an agent", stretch: "Standing session's stretch, woken by your words" };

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
export function limitHead(hit: LimitHit): string {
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
