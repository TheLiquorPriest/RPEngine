// The live hub (plan §4.4): pages follow a chat's live events and state pushes over one socket,
// `/api/v1/live`. Whatever runs a chat publishes to it by chat; a chat's events are numbered from 1,
// and every reader gets them in that order. Publishing never waits. A reader that keeps up gets each
// event as it is published; one that falls behind gets what it missed in one batch when it is ready
// again. Keyed pushes replace older ones. Adjacent compatible slices join. Each stream has a limit,
// and all the streams on one connection share a byte budget. A loss names what needs a fresh read.
//
// Each kind the socket carries is declared once, with what its data is and the key it is coalesced by: the
// app's below (`LIVE_KINDS`), and an area's own in its area file (`liveKind`, `Area.liveKinds`); a kind
// declared twice stops the app at composition. The hub takes no other kind, and the pages' types and the API
// reference are written from the same declarations (`bun run api`).
//
// A page follows chats, and besides them three names no chat id has (no chat id begins with `~`): the user's
// jobs in every chat and in none (`LIVE_JOBS`), what concerns the user and no one chat (`LIVE_USER`: the
// extension's status), and an address an area gave a caller (`LIVE_ADDRESS_PREFIX` and the address: an
// outside client's check-in), which a socket follows only when the area that gave it says its caller holds it.
// Each counts toward `liveSocket.maxFollows`; an event published to one reaches the sockets that follow it alone.
//
// The socket itself is declared once too (`liveSocketDeclaration`): where it is, the protocol a page offers,
// how a page that cannot set a header gives its token (as a second protocol, `rpe.token.<token>`), what a
// page sends (follow or unfollow), what it is sent (that following began, events with what was missed, or a
// refusal), and the code and reason RPE closes it with once the token it opened with has run out or been
// replaced. The server reads what a page sends by that declaration, and the generated types and the
// reference are written from it. A socket keeps what auth answered for it, its credential's hash and end,
// never the credential's text; RPE keeps at most `liveSocket.atOnce` open, and a chat id longer than
// `liveSocket.maxChatIdChars` is refused.

import type { ServerWebSocket, WebSocketHandler } from "bun";
import type { JobQuestionTarget, JobRefusal, JobTarget, RunView, RunWait, SessionAtWork, StreamPiece, TraceDelta, TraceRecord, WaitOn, WaitView } from "./host-contracts";
import { CONFIG_DEFAULTS } from "./config";
import { isRecord, type JsonObject, type JsonValue } from "../shared/json";
import { type AnyShape, type CallAuth, type Exactly, type Holds, type Infer, type Mutually, problemsOf, rawRoute, shape } from "./routes";

export const LIVE_PATH = "/api/v1/live";
export const LIVE_PROTOCOL = "rpe.live";
export const TOKEN_PROTOCOL_PREFIX = "rpe.token.";
/** The close code a page is given when the credential its socket opened with no longer holds (a code of an application's own: 4000-4999). */
export const LIVE_TOKEN_ENDED = 4401;
const TOKEN_ENDED_WORDS = "The page's token has run out or was replaced: open the live socket again with a new one.";

// ---------------------------------------------------------------- the kinds the socket carries

// RPH's trace, as the turn lane hands it on whole: its record of every event of a run, and the text of
// a model call as it streams. Declared here field by field so that the pages' types and the reference say
// what a page is sent; each is held to RPH's own type below, so a change to it in RPH stops this
// compiling until the declaration says the same.
const T = shape.text();
const N = shape.number();
const opt = shape.optional;
export const scope = shape.named("Scope", "Where work is: the user, the chat, the session, and the turn where it belongs to one.", shape.object({ user: T, chat: T, session: T, turn: opt(T) }));
const userSessionScope = shape.named(
  "UserSessionScope",
  "Where a job the owner started for no chat runs: the user and the job's own session, at the user's level; no chat and no turn.",
  shape.object({ user: T, session: T, chat: opt(shape.nothing()), turn: opt(shape.nothing()) }),
);
export const runScope = shape.named("RunScope", "Where a run's work happens: a chat's, or that of a job of no chat.", shape.union(scope, userSessionScope));
export const hookEvent = shape.named("HookEvent", "A moment a hook of his runs at, as his hooks file writes it.", shape.oneOf("turn-start", "before-tool", "after-tool", "before-release", "after-release", "run-end", "session-close", "before-compaction", "job-start", "job-end"));
export const agentRef = shape.named(
  "AgentRef",
  "One agent of a run: its handle, its definition, the agent that started it, its job, the character it plays, the standing session it is (or for a turn's lead its definition's name), and its definition's lane and tier.",
  shape.object({
    id: T,
    definition: T,
    parent: opt(T),
    job: opt(T),
    plays: opt(T),
    key: opt(T, "The standing session it is (character:c-12, gm), or for a turn's lead its definition's name: the address it is spoken to by. Absent for a one-off helper, a job's agent of a definition that does not stand, and a talk's agent."),
    agentLane: opt(T, "Its definition's lane, as its header names it."),
    tier: opt(T, "Its definition's tier, as its header names it."),
  }),
);
export const usageCost = shape.named(
  "UsageCost",
  "What model calls cost, in US dollars: tokens sent fresh, written, read from and written to the cache, their total, whether every call was billed by its provider, how many were billed, and how many had no price.",
  shape.object({
    input: N,
    output: N,
    cacheRead: N,
    cacheWrite: N,
    total: N,
    totalFromProvider: opt(shape.literal(true)),
    billed: opt(N),
    unpriced: opt(N),
  }),
);
export const usage = shape.named(
  "Usage",
  "Model calls and their tokens: sent (cached ones included), read from and written to the cache, written, and of those the reasoning and picture tokens, their cost in US dollars where priced, and calls whose provider reported no usage.",
  shape.object({
    calls: N,
    input: N,
    cacheRead: N,
    cacheWrite: N,
    output: N,
    reasoning: opt(N),
    imageOutput: opt(N),
    cost: opt(usageCost),
    estimated: opt(shape.object({ calls: N, input: N, output: N })),
  }),
);
export const effort = shape.named("Effort", "How hard a model reasons on a call.", shape.oneOf("off", "minimal", "low", "medium", "high", "xhigh", "max"));
const sampling = shape.named("Sampling", "Sampling by its usual names, as a preset sets it; each one absent is the connection's own.", shape.object({ temperature: opt(N), top_p: opt(N), top_k: opt(N), min_p: opt(N), frequency_penalty: opt(N), presence_penalty: opt(N), repetition_penalty: opt(N), seed: opt(N), stop: opt(shape.list(T)) }));
const toolCall = shape.named("ToolCallView", "A tool call a model made: the model's id for it, the tool, its arguments, and when the model began writing it, where the provider gave it in pieces.", shape.object({ id: T, name: T, args: shape.json(), began: opt(N) }));
const toolContent = shape.union(shape.object({ type: shape.literal("text"), text: T }), shape.object({ type: shape.literal("image"), data: T, mimeType: T }));
const toolResult = shape.named(
  "ToolResult",
  "A tool's answer: what the model is shown, whether it failed, what it reports beyond it, its marks, data for the live view, structured data for code mode, the path of the file that holds it whole where one does, and whether it was cut without being kept.",
  shape.object({ content: shape.list(toolContent), error: opt(shape.literal(true)), reports: opt(shape.list(T)), marks: opt(shape.list(T)), details: opt(shape.json()), data: opt(shape.json()), kept: opt(T), notKept: opt(shape.literal(true)) }),
);
export const layerLevel = shape.named("LayerLevel", "A level of the agents' tree: what ships, the user's own, a character's, a chat's.", shape.oneOf("shipped", "global", "character", "chat"));
const factValue = shape.object({ count: N, names: opt(shape.list(T)), by: opt(shape.record(N)), namesBy: opt(shape.record(shape.list(T))), rowGroups: opt(shape.record(shape.list(shape.list(T)))), fields: opt(shape.record(shape.json())) });
const ruleThen = shape.union(shape.object({ did: shape.literal("called"), tools: shape.list(T) }), shape.object({ did: shape.literal("wrote") }), shape.object({ did: shape.literal("released") }), shape.object({ did: shape.literal("ended") }));
export const ruleFiring = shape.named(
  "RuleFiring",
  "A rule that fired: which, from where, at what moment, on what, what it did, and what the agent did next.",
  shape.object({
    rule: T,
    title: opt(T, "What the rule is called in a person's words, its file's title; absent where its file gives none, and it goes by its name."),
    path: T,
    level: layerLevel,
    moment: shape.oneOf("stream", "tool-call", "tool-result", "after-message", "run-end", "turn-start", "run-start", "before-compaction", "interval"),
    watched: opt(shape.oneOf("text", "thinking", "reply", "arguments", "result")),
    agent: agentRef,
    callId: opt(T),
    tool: opt(T),
    matched: opt(T),
    fact: opt(shape.object({ name: T, value: factValue })),
    reminded: opt(shape.literal("connection")),
    action: shape.oneOf("cut", "remind", "hold", "follow-up", "briefing", "call"),
    dropped: opt(T),
    then: opt(ruleThen),
  }),
);
export const presetRef = shape.object({ id: T, name: opt(T), revision: opt(T) });
export const promptNotice = shape.named(
  "PromptNotice",
  "What changed in the prompt's shape since the turn before, or that it is not mapped or could not be told apart.",
  shape.union(
    shape.object({ kind: shape.literal("changed"), marker: T }),
    shape.object({ kind: shape.literal("gone"), marker: T }),
    shape.object({ kind: shape.literal("unclaimed"), message: N, start: N, end: N }),
    shape.object({ kind: shape.literal("order"), markers: shape.list(T) }),
    shape.object({ kind: shape.literal("preset"), was: shape.nullable(presetRef), now: shape.nullable(presetRef) }),
    shape.object({ kind: shape.literal("unmapped") }),
    shape.object({ kind: shape.literal("incomplete") }),
  ),
);
export const limitHit = shape.named(
  "LimitHit",
  "A limit reached: which, over what, the limit and the count; whose, for a limit per agent; which connection, for a day's count of its jobs or its throttle; and, where the limit was not passed but too little was left under it for an answer, the least room an answer is given.",
  shape.object({
    limit: shape.oneOf("calls", "tokensIn", "tokensOut", "tokens", "time", "depth", "agents", "jobs", "callTokensIn", "callTokensOut", "callTime", "toolRounds", "repeats", "tokensPerMinute"),
    per: shape.oneOf("turn", "agent", "job", "day", "connection"),
    max: N,
    value: N,
    agent: opt(agentRef),
    connection: opt(T),
    floor: opt(N, "Set where what was left under the limit, max less value (value counting the next call's prompt, for tokens), was under the least room an answer is given (limits.minAnswerTokens), so the next call was not made: that least room, in tokens."),
  }),
);
const release = shape.named(
  "Release",
  "The reply's release: whose text, in which form, the file for a file released, its length, for the reply draft released its parts' names in the order they were sent, and any pictures drawn to go with the reply.",
  shape.object({ by: agentRef, form: shape.oneOf("tags", "message", "narrator", "narrator-live", "file"), path: opt(T), length: N, parts: opt(shape.list(T)), pictures: opt(shape.list(T)) }),
);
const approvalAnswer = shape.union(shape.object({ go: shape.literal(true) }), shape.object({ go: shape.literal(false), reason: opt(T) }));
const callPermission = shape.named(
  "CallPermission",
  "The permission a write or external tool's call ran under: the lane its tier puts it under (external for a tool of the external tier), the user's setting for that lane, and under Confirm the user's word on the call.",
  shape.object({ lane: T, setting: shape.oneOf("auto", "confirm", "never"), answer: opt(approvalAnswer) }),
);
/** A thing that runs a command or calls out, as its file names it: its kind, its name (what `rpe allow` takes) and what it runs or calls. */
const switchThing = shape.object({ kind: shape.oneOf("hook", "rule-command", "command-tool", "mcp-server", "http-tool", "mcp-sign-in", "connection", "code-mode"), name: T, target: T });
const callRefusal = shape.named(
  "CallRefusal",
  "Why a tool call never ran: a limit spent before it started, past the most tool calls one answer of its agent may make, the thing it calls out to not switched on for the user, its lane set to Never, the user's no with his reason, a rule that held it, a permission or rule that could not be asked, a hook of his that blocked it with its reason, or a right closed to the calling agent.",
  shape.union(
    shape.object({ by: shape.literal("limit"), hit: limitHit }),
    shape.object({ by: shape.literal("answer"), max: N }),
    shape.object({ by: shape.literal("switch"), thing: switchThing, state: shape.oneOf("on", "waiting", "off") }),
    shape.object({ by: shape.literal("never"), lane: T }),
    shape.object({ by: shape.literal("declined"), lane: T, reason: opt(T) }),
    shape.object({ by: shape.literal("hold"), rule: T }),
    shape.object({ by: shape.literal("unasked"), error: T }),
    shape.object({ by: shape.literal("hook"), hook: T, reason: T }),
    shape.object({ by: shape.literal("right"), right: T }),
  ),
);
export const seatUnkept = shape.named(
  "SeatUnkept",
  "Why a session's database could not be opened or carried, as a code and its data.",
  shape.object({
    code: shape.oneOf("seat_copy_failed", "seat_behind", "seat_migration_refused", "seat_unopened", "seat_uncarried", "seat_changed_in_copy", "seat_carry_pending", "seat_held", "seat_carried_in_part"),
    path: opt(T),
    to: opt(T),
    version: opt(N),
    current: opt(N),
    cause: opt(T),
    lines: opt(shape.record(N)),
  }),
);
export const carryProgressFields = { root: T, of: N, done: N, bytes: N } as const;
export const runWaitShape = shape.named(
  "RunWait",
  "What a run waits on now: the carry of its chat's earlier databases (`carry`), or another process reading its chat's database (`held`), and since when it waits.",
  shape.union(shape.object({ on: shape.literal("carry"), since: N, ...carryProgressFields }), shape.object({ on: shape.literal("held"), since: N })),
);
type RunWaitMirrored = Holds<Mutually<Infer<typeof runWaitShape>, RunWait>>;

export const sessionAtWorkShape = shape.named(
  "SessionAtWork",
  "A standing session working in a run now: its key, agent handle, lane, tier, current state, stretch id, and when its stretch began.",
  shape.object({
    key: T,
    agent: T,
    agentLane: opt(T),
    tier: opt(T),
    state: shape.oneOf("working", "waiting", "listening", "paused"),
    stretch: T,
    since: N,
  }),
);
type SessionAtWorkMirrored = Holds<Exactly<Infer<typeof sessionAtWorkShape>, SessionAtWork>>;

export const waitOnShape = shape.named(
  "WaitOn",
  "What a run or call waits on before its next step: restart recovery (`taken-up`), pause/job hold (`hold`), chat concurrency slot (`place`), tool or helper answer (`answer`), or user approval (`approval`).",
  shape.union(
    shape.object({ on: shape.literal("taken-up") }),
    shape.object({ on: shape.literal("hold"), reason: shape.oneOf("paused", "all", "asking") }),
    shape.object({ on: shape.literal("place") }),
    shape.object({ on: shape.literal("answer"), call: T, tool: T, from: shape.list(T) }),
    shape.object({ on: shape.literal("approval"), call: T, id: T }),
  ),
);
type WaitOnMirrored = Holds<Exactly<Infer<typeof waitOnShape>, WaitOn>>;

export const scopeRef = shape.named("ScopeRef", "The path and epoch of one execution.",
  shape.object({ space: T, branch: T, epoch: T, reality: opt(T), scene: opt(T), input: opt(T), turn: opt(T), attempt: opt(T), take: opt(T) }));
export const workRef = shape.named("WorkRef", "The assignment and attempt that produced this work.",
  shape.object({ assignment: T, attempt: T, piece: opt(T), parentPiece: opt(T), run: opt(T), conversation: opt(T), job: opt(T), session: opt(T), talk: opt(T) }));
export const ref = shape.named("Ref", "An immutable reference to authorized detail.",
  shape.object({ space: T, kind: T, id: T, rev: T, part: opt(T), digest: T }));
const playerAsk = shape.named("PlayerAsk", "An open question for the player.",
  shape.object({ agent: agentRef, call: T, text: T, attach: opt(shape.list(T)), at: N, id: T, run: T, work: opt(workRef), rev: T, state: shape.literal("open") }));
const holdReason = shape.named("HoldReason", "One reason work is on hold.", shape.oneOf("run", "turn", "session", "lane", "user", "job", "settlement"));
const waitFields = { id: T, scope: runScope, run: T, what: shape.oneOf("turn", "job", "talk", "stretch"), work: opt(workRef), parent: opt(T), since: N, ended: opt(N), rev: T };
const waitRecord = shape.named("WaitRecord", "A wait and its revision. Database waits have no agent.", shape.union(
  shape.object({ ...waitFields, reason: shape.union(shape.object({ on: shape.literal("carry"), ...carryProgressFields }), shape.object({ on: shape.literal("held") })) }),
  shape.object({ ...waitFields, agent: agentRef, reason: shape.union(waitOnShape, shape.object({ on: shape.literal("player"), call: T, question: T }), shape.object({ on: shape.literal("join"), join: T, pieces: shape.list(T) })) }),
));

export const runViewShape = shape.named(
  "RunView",
  "A run currently live in RPH: its scope, kind, agents, start time, hold state, working standing sessions, and what it waits on while carry or database access settles.",
  shape.object({
    run: T,
    scope: runScope,
    what: shape.oneOf("turn", "job", "talk", "stretch"),
    agents: shape.list(agentRef),
    started: N,
    held: shape.yesNo(),
    sessions: shape.list(sessionAtWorkShape),
    waiting: opt(runWaitShape),
    generation: opt(T),
    rev: opt(T),
    asking: opt(shape.list(playerAsk)),
    holds: opt(shape.list(holdReason)),
    waits: opt(shape.list(waitRecord)),
  }),
);
type RunViewMirrored = Holds<Mutually<Infer<typeof runViewShape>, RunView>>;

export const waitViewShape = shape.named(
  "WaitView",
  "A run or call currently waiting as recorded by RPH, including across restarts.",
  shape.object({
    run: T,
    scope: runScope,
    what: shape.oneOf("turn", "job", "talk", "stretch"),
    agent: agentRef,
    wait: waitOnShape,
    since: N,
  }),
);
type WaitViewMirrored = Holds<Exactly<Infer<typeof waitViewShape>, WaitView>>;

export const liveWatchToolShape = shape.object({
  callId: T,
  name: T,
  status: shape.oneOf("pending", "running", "sleeping", "waiting", "done"),
});
export const liveWatchSummaryShape = shape.named(
  "LiveWatchSummary",
  "Compact snapshot of a conversation's `pi.live` document from `harness.watches.watchLive`, including retry backoff, waiting/active tool slots, and newest run failure.",
  shape.object({
    run: T,
    retry: opt(shape.object({ attempt: N, at: N, error: T })),
    tools: shape.list(liveWatchToolShape),
    failure: opt(shape.object({ taskId: N, reason: T, detail: opt(T) })),
  }),
);
export const taskGraphNodeShape = shape.named(
  "TaskGraphNodeSummary",
  "One task node from `harness.watches.watchTaskGraph`, showing helper/sub-task execution state after a restart or late join.",
  shape.object({
    id: N,
    kind: T,
    status: shape.oneOf("pending", "running", "waiting", "sleeping", "completing"),
    phase: opt(T),
    owner: opt(N),
    blocked: opt(shape.oneOf("missing_task", "task_too_old", "migration_failed")),
  }),
);
const jobLimits = shape.named(
  "JobLimits",
  "Limits of one job's own run, each holding only where it is tighter than the setting's: model calls, tokens sent, tokens written, tokens together as the day's job tokens are counted, seconds, and the tokens at which the job is held and the owner asked whether to go on.",
  shape.object({ calls: opt(N), tokensIn: opt(N), tokensOut: opt(N), tokens: opt(N), time: opt(N), askAt: opt(N) }),
);
const jobState = shape.named("JobState", "Where a job stands.", shape.oneOf("queued", "held", "running", "asking", "done", "failed", "cancelled", "off-path", "interrupted"));
const jobStopper = shape.named(
  "JobStopper",
  "Who ended a job before its agent was done: an agent, by its job_cancel, with the run it worked in; the owner, by his own press; or RPH itself, and why: a limit reached, the turn that started it left the path, RPE stopping, or a restart that found it cut off.",
  shape.union(
    shape.object({ by: shape.literal("agent"), agent: agentRef, run: T }),
    shape.object({ by: shape.literal("user") }),
    shape.object({ by: shape.literal("engine"), reason: shape.oneOf("limit", "off-path", "stopping", "restart") }),
  ),
);
const jobKeys = { job: T, generation: T, rev: T };
const jobTarget = shape.object({ ...jobKeys, run: shape.nullable(T) });
const jobQuestionTarget = shape.object({ ...jobKeys, run: T, question: T, questionRev: T });
type JobTargetMirror = Holds<Exactly<Infer<typeof jobTarget>, JobTarget>>;
type JobQuestionTargetMirror = Holds<Exactly<Infer<typeof jobQuestionTarget>, JobQuestionTarget>>;
export const jobView = shape.named(
  "JobView",
  "A job: its agent, what it was asked, where it stands, its scope, who started it, when, what it spent, its report, the limit it ended at, who ended it, what its start named and gave, the character its agent plays, what it was not given, what it wrote, the job it repeats, where it asks, and what the owner gave it beyond its limits.",
  shape.object({
    id: T,
    agent: T,
    brief: T,
    state: jobState,
    target: opt(jobTarget),
    scope: runScope,
    startedBy: shape.union(agentRef, shape.literal("user")),
    startedIn: opt(T, "The session it was started in."),
    started: N,
    ended: opt(N),
    usage,
    counted: opt(usage, "What its limits had counted when it was last kept."),
    report: opt(T),
    limit: opt(limitHit),
    stoppedBy: opt(jobStopper, "For a job ended before its agent was done (cancelled, at a limit, off the path, interrupted): who ended it."),
    attach: opt(shape.list(T), "The attachments its start named, by name."),
    for: opt(T, "The purpose its start named, which chose what its definition handed it."),
    leave: opt(shape.list(T), "The names of its definition's list for that purpose that its start left out."),
    plays: opt(T, "The character its agent plays, as its start named it."),
    key: opt(T, "The standing session its agent ran as, where its definition stands: the job's run is that session's stretch."),
    owed: opt(shape.literal(true), "True where this job is work owed, tied to its turn."),
    limits: opt(jobLimits, "The limits of its own its start gave."),
    missing: opt(shape.list(T), "The names in attach nobody could find."),
    wrote: opt(shape.list(shape.named("JobWrite", "A write a job made: the tool, the lane it writes to where it names one, and the first line of the tool's own answer.", shape.object({ tool: T, lane: opt(T), line: T }))), "Each write it made, its sub-agents' included, in order."),
    repeats: opt(T, "For a job the owner started again: the job it repeats."),
    asks: opt(shape.object({ at: N, tokens: N, target: opt(jobQuestionTarget) }), "For a job that asks: the ask point it reached, and the tokens it had spent when it did."),
    more: opt(jobLimits, "What the owner gave it beyond its limits by carrying it on, added up over every time he did."),
    check: opt(shape.object({ connection: T }), "For a tag check: the connection it measures, by id."),
    afterRestart: opt(shape.literal("interrupted"), "What its start said becomes of it after a restart that cuts it off: never taken up again, listed as interrupted."),
    unkept: opt(seatUnkept, "For a job a restart cut off that could not be gone on with because its session's database could not be opened: why."),
  }),
);
/**
 * A job as a list of jobs shows it, and no more: a list reads its rows, and a page reads the job whole by its id when it opens one. Its
 * brief is the first line of what it was asked, cut at the characters the Jobs list shows (`pages.briefChars`); what its start named and
 * its own limits are kept for the mark of a bootstrap job and its ask point.
 */
export const jobRow = shape.named(
  "JobRow",
  "A job as a list shows it: its id, its agent, the first line of what it was asked (cut at the characters the Jobs list shows), where it stands, its scope (its chat and the turn that started it), who started it, when it started and ended, what it spent, the limit it ended at, who ended it, the attachments its start named and the limits of its own its start gave. The whole job is read by its id.",
  shape.object({
    id: T,
    agent: T,
    brief: T,
    state: jobState,
    scope: runScope,
    startedBy: shape.union(agentRef, shape.literal("user")),
    started: N,
    ended: opt(N),
    usage,
    limit: opt(limitHit),
    stoppedBy: opt(jobStopper),
    attach: opt(shape.list(T)),
    limits: opt(jobLimits),
  }),
);
export const jobRefusal = shape.named(
  "JobRefusal",
  "Why a job was not started or a control did not apply: jobs switched off; the day's count or tokens reached; a limit that is no whole number above 0; no such agent or no model for it; no such job; a job not in a state the control applies to, or not stopped at one of its own limits; his job-start hook, with its reason; a tag check of none of his connections, or whose part is missing or not as it needs; a point the job's work does not hold; or a lead whose start is larger than its model's window less the room kept for the answer, with both sizes in tokens.",
  shape.union(
    shape.object({ refused: shape.literal("off") }),
    shape.object({ refused: shape.literal("day-count"), max: N, value: N, connection: opt(T) }),
    shape.object({ refused: shape.literal("day-tokens"), max: N, value: N }),
    shape.object({ refused: shape.literal("limit"), limit: shape.oneOf("calls", "tokensIn", "tokensOut", "tokens", "time", "askAt"), value: N }),
    shape.object({ refused: shape.literal("agent"), agent: T }),
    shape.object({ refused: shape.literal("no-job"), id: T }),
    shape.object({ refused: shape.literal("state"), id: T, state: jobState, applies: shape.list(jobState) }),
    shape.object({ refused: shape.literal("not-at-limit"), id: T }),
    shape.object({ refused: shape.literal("hook"), hook: T, reason: T }),
    shape.object({ refused: shape.literal("connection"), connection: T }),
    shape.object({ refused: shape.literal("part"), part: shape.oneOf("tag-check", "reply-contract") }),
    shape.object({ refused: shape.literal("point"), id: T, call: N }),
    shape.object({ refused: shape.literal("too-large"), agent: T, start: N, room: N }),
  ),
);
type RefusalMirrored = Holds<Exactly<Infer<typeof jobRefusal>, JobRefusal>>;
const callFailureKind = shape.named(
  "CallFailureKind",
  "What broke a model call that failed. Made again as the settings say: connection (refused, reset, cut, or the stream ended early), timeout (timed out, or went silent too long), overloaded (the provider is busy or asks to slow down), server (a fault of the provider's server), other. Never made again: credit, key, invalid, too-long, unmade (never sent). refused (the provider refused the request under its own policy) is made again as its own settings say, then goes on on the connection named for refused calls, where one is. restarted: the host stopped while the call was in flight.",
  shape.oneOf("connection", "timeout", "overloaded", "server", "other", "credit", "key", "invalid", "too-long", "unmade", "refused", "restarted"),
);
const callBreakPoint = shape.named(
  "CallBreakPoint",
  "Where in a model call it broke: before any answer came, while it thought, while it wrote a tool call, while it wrote text none of which was shown, or after some of the reply was shown.",
  shape.oneOf("before", "thinking", "tool-call", "text", "shown"),
);
export const resumeRefusal = shape.named(
  "ResumeRefusal",
  "Why going on with a turn did not go on: nothing of the turn can be gone on with; it left the chat's path or a later run let it go; a run of its session is under way; no such point; a connection that names none of his.",
  shape.union(
    shape.object({ refused: shape.literal("none") }),
    shape.object({ refused: shape.literal("left") }),
    shape.object({ refused: shape.literal("running") }),
    shape.object({ refused: shape.literal("point"), call: N }),
    shape.object({ refused: shape.literal("connection"), connection: T }),
  ),
);
export const replyError = shape.object({
  code: shape.oneOf("no-reply", "limit", "provider", "stopped", "failed", "no-definition", "no-tags", "hook", "resume", "closed"),
  resume: opt(resumeRefusal, "For resume: why the request's going on with its turn did not go on; nothing of the turn ran."),
  hook: opt(T, "For hook: the turn-start hook that blocked the turn; detail is its reason."),
  limit: opt(limitHit),
  detail: opt(T),
  agent: opt(T, "For no-definition and no-tags: the agent definition the turn named as its lead."),
  text: opt(T),
  broke: opt(
    shape.object({ failure: callFailureKind, tries: N, category: opt(T), connection: opt(T) }),
    "For provider: what broke the lead's last call, and how many times that call was made, its retries among them; for refused, the category the provider gave where one came, and the connection the last try was made on.",
  ),
});
const runOutcome = shape.named(
  "RunOutcome",
  "How a run ended, whether a reply was released, the limit or the failure, and what every agent of it spent.",
  shape.object({ status: shape.oneOf("released", "no-reply", "stopped", "limit", "failed"), released: shape.yesNo(), limit: opt(limitHit), error: opt(replyError), usage }),
);
export const agentOperation = shape.named(
  "AgentOperation",
  "What an agent's calls are for: a lead's turn, a sub-agent's work, an instance of a task, the reply's writer, a job's agent, a compaction's summary, the save before one, a judging model's question, a tag check's turn, a reader's answer about what it read, a read that keeps the provider's cache warm, a standing session's stretch.",
  shape.oneOf("lead", "sub", "task", "writer", "job", "compaction", "save", "judge", "tag-check", "reader", "warm", "stretch"),
);
export const sentItem = shape.named(
  "SentItem",
  "One item an agent was handed as it started: its name, its size in tokens by RPH's own estimate, and who chose it: its definition's given, the call that started it, a file pinned for it, its definition's opening, or an item given again as a message continues the agent, its text having changed.",
  shape.object({ name: T, tokens: N, from: shape.oneOf("definition", "caller", "pin", "opening", "again") }),
);
export const requestPartKind = shape.named(
  "RequestPartKind",
  "A part of a model call's request: the agent's opening block, its tools as declared, the line that frames the chat's prompt, the chat's prompt, what the session carries, the briefing, an item given by name, the brief, a rule's text, a reminder; and of the agent's own work what it said, its thinking, its tool calls, their results, and a compaction's summary of its older work.",
  shape.oneOf("opening", "tools", "frame", "prompt", "carry", "briefing", "given", "brief", "rule", "reminder", "said", "thinking", "calls", "results", "summary"),
);
export const requestPart = shape.named(
  "RequestPart",
  "One part of a model call's request, in characters and in tokens by RPH's own estimate. Its name says which: for the prompt, the kind of the slice its text is in; for the briefing, its block; for an item given, the item; for tool calls and results, the tool.",
  shape.object({ part: requestPartKind, name: opt(T), chars: N, tokens: N }),
);
export const partSpend = shape.named(
  "PartSpend",
  "One part of a model call's request as its provider counted it: total sent, read from cache, written to cache, and its share of the call's cost.",
  shape.object({ part: requestPartKind, name: opt(T), tokens: N, cacheRead: N, cacheWrite: N, cost: opt(N) }),
);
export const callCache = shape.named(
  "CallCache",
  "What a model call asked of its provider's cache, and what came of it: the lifetime asked, where the request placed its marks, whether it ran cold and why, expected and missed cached tokens, miss cost, and the first differing part.",
  shape.object({
    asked: shape.oneOf("none", "short", "long"),
    marks: opt(shape.list(shape.object({ at: shape.oneOf("system", "tools", "messages"), index: N, lifetime: shape.oneOf("short", "long") }))),
    cold: opt(shape.literal(true)),
    cause: opt(shape.oneOf("lapsed", "changed")),
    expected: opt(N),
    missed: opt(N),
    missCost: opt(N),
    differs: opt(shape.object({ part: requestPartKind, name: opt(T) })),
  }),
);
const unmadeCode = shape.oneOf("connection_gone", "connection_waits", "secrets_unread", "no_key", "no_signin", "signin_unrenewed", "signin_store", "redirected", "writes_none");
const drawFailureCode = shape.oneOf(
  "connection",
  "timeout",
  "overloaded",
  "server",
  "other",
  "credit",
  "key",
  "invalid",
  "too-long",
  "unmade",
  "refused",
  "restarted",
  "draws_none",
  "unknown_model",
  "takes_no_pictures",
  "connection_gone",
  "connection_waits",
  "secrets_unread",
  "no_key",
  "no_signin",
  "signin_unrenewed",
  "signin_store",
  "redirected",
  "writes_none",
  "too_big",
  "failed",
  "no_picture",
  "stopped",
);
const classifyFailure = shape.named(
  "ClassifyFailure",
  "Why a rule's question was not answered by the classifier named for rules' questions.",
  shape.union(
    shape.object({ code: shape.literal("part") }),
    shape.object({ code: shape.literal("classifies_none"), connection: T, provider: T }),
    shape.object({ code: shape.literal("unknown_model"), connection: T, model: T, apis: shape.list(T), api: opt(T) }),
    shape.object({ code: unmadeCode, connection: T }),
    shape.object({ code: shape.literal("too_long"), connection: T, model: T, window: N, tokens: N }),
    shape.object({ code: shape.literal("too_big"), connection: T, max: N, value: N }),
    shape.object({ code: shape.literal("failed"), connection: T, model: T, kind: callFailureKind, status: opt(N), said: opt(T), tries: N }),
    shape.object({ code: shape.literal("no_answer"), connection: T, model: T, tries: N, probability: opt(N) }),
    shape.object({ code: shape.literal("stopped") }),
  ),
);
export const windowLife = shape.named("WindowLife", "How long a shared window lives: the turn, the scene, or the chat.", shape.oneOf("turn", "scene", "chat"));
export const stretchCause = shape.named(
  "StretchCause",
  "What began a standing session's stretch: a run (a turn's, a job's), or the owner's words.",
  shape.union(shape.object({ run: T, turn: opt(T), job: opt(T) }), shape.object({ owner: shape.literal(true) })),
);
export const stretchBegan = shape.named(
  "StretchBegan",
  "A standing session's stretch as it begins: its id, the session's key, the turn it is recorded under, what began it, the stretch it goes on from, the stretches laid after its start by their own work, and what it took from its inbox.",
  shape.object({
    id: T,
    key: T,
    turn: T,
    cause: stretchCause,
    base: opt(T, "The stretch whose end it goes on from; absent for the session's first."),
    replayed: opt(shape.list(T), "Stretches laid after its start by their own work alone (they were made on another line)."),
    took: shape.object({ words: N, payloads: N }),
  }),
);
const traceEvent = shape.named(
  "TraceEvent",
  "What RPH did; each kind's fields are the facts of it.",
  shape.union(
    shape.object({
      kind: shape.literal("run_started"),
      run: shape.oneOf("turn", "job", "talk", "stretch"),
      turn: opt(shape.named("TurnKind", "What a generation asks for.", shape.oneOf("new", "swipe", "regenerate", "continue", "impersonate"))),
      lead: T,
      resumes: opt(
        shape.object({ after: shape.named("HaltCause", "Why a turn's run ended without finishing its work: a failure after its tries (a provider's refusal among them), a stop, one of the turn's limits, a restart that cut it off.", shape.oneOf("failed", "stopped", "limit", "restart")), from: opt(N, "The lead's call it goes back to, where the request named one.") }),
        "The run goes on with a turn's run that ended unfinished: why that one had stopped, and the lead's call it goes back to.",
      ),
    }),
    shape.object({
      kind: shape.literal("resumed"),
      run: shape.oneOf("turn", "job", "talk"),
      previousRun: opt(T, "The earlier talk run whose parked work this run actually took up after restart."),
      agents: shape.list(T),
      after: shape.oneOf("restart", "failed", "stopped", "limit", "cancelled"),
      changed: opt(shape.object({ connection: opt(T), model: opt(T), effort: opt(effort) }), "What the press changed for the run's main agent."),
      back: opt(shape.object({ call: N, writes: N }), "The point of its work it went back to, and how many writes of tools after it stand."),
      whole: opt(shape.literal(false), "The work was rebuilt without its thinking."),
    }),
    shape.object({
      kind: shape.literal("agent_started"),
      definition: T,
      connection: T,
      model: T,
      effort: opt(effort),
      set: opt(effort),
      session: T,
      given: shape.list(T),
      tools: opt(shape.object({ tokens: N, most: N })),
      judges: opt(shape.object({ rule: T, agent: T })),
      operation: opt(agentOperation, "What its calls are for; absent in a record made before RPH named it."),
      for: opt(T, "The purpose it was started for, where one is known."),
      sent: opt(shape.list(sentItem), "Each item it was handed, with its size and who chose it; `given` names them."),
      api: opt(T, "The model layer's name for the API its connection's provider speaks."),
      resumed: opt(shape.literal(true), "Its work went on after RPH started again, from where its database kept it."),
    }),
    shape.object({ kind: shape.literal("tool_unheld"), tool: T, definition: T, reason: shape.oneOf("unregistered", "shadowed", "withdrawn") }),
    shape.object({ kind: shape.literal("intent_began") }),
    shape.object({ kind: shape.literal("intent"), text: T }),
    shape.object({
      kind: shape.literal("call_started"),
      call: N,
      connection: T,
      model: T,
      deferred: opt(shape.union(shape.literal(true), shape.oneOf("15m", "1h", "24h"))),
      sampling: opt(sampling),
      maxTokens: opt(N),
      messages: N,
      tools: N,
      request: opt(T),
      toolTokens: opt(N),
      openingTokens: opt(N),
      parts: opt(shape.list(requestPart), "The request by part, whose characters add up to the whole request."),
      sinceLast: opt(N, "Milliseconds since this agent's last request ended; absent on its first."),
    }),
    shape.object({ kind: shape.literal("call_deferred"), call: N, model: T, pollAt: N, expiresAt: opt(N) }),
    shape.object({ kind: shape.literal("call_deferred_fallback"), call: N, waitedMs: N, reason: shape.oneOf("wait", "expired") }),
    shape.object({
      kind: shape.literal("call_ended"),
      call: N,
      model: T,
      text: T,
      thinking: opt(T),
      thinkingSummary: opt(T, "A provider's explicit thinking summary, where one was given and kept. The thinking itself is not a summary."),
      toolCalls: shape.list(toolCall),
      stop: T,
      usage,
      ms: N,
      error: opt(T),
      cache: opt(callCache),
      parts: opt(shape.list(partSpend)),
      answerCost: opt(N),
      pastWindow: opt(shape.literal(true)),
      cutToFit: opt(shape.literal(true)),
      cutShort: opt(shape.literal(true)),
      deferred: opt(shape.object({ waitedMs: N, billed: opt(shape.literal(true)), fallback: opt(shape.literal(true)) })),
    }),
    shape.object({ kind: shape.literal("call_failed"), call: N, failure: callFailureKind, words: T, at: callBreakPoint, status: opt(N), tries: N, retries: N, retried: shape.yesNo(), wait: opt(N), asked: opt(N), category: opt(T), kept: opt(T), stop: opt(T) }),
    shape.object({
      kind: shape.literal("call_fallback"),
      call: N,
      failure: callFailureKind,
      from: shape.object({ connection: T, model: T }),
      to: opt(shape.object({ connection: T, model: T })),
      error: opt(T, "Why the connection named for it could not be had; the work ended on the failure."),
    }),
    shape.object({ kind: shape.literal("connection_wait"), connection: T, for: shape.oneOf("minute", "place"), ms: opt(N) }),
    shape.object({ kind: shape.literal("picture_drawn"), callId: T, connection: T, model: T, pictures: N, usage, ms: N, said: opt(T), tries: N }),
    shape.object({
      kind: shape.literal("picture_kept"),
      callId: T,
      kept: shape.list(shape.object({ path: T, mimeType: T, bytes: N, width: opt(N), height: opt(N), reply: shape.yesNo() })),
      unkept: opt(shape.object({ pictures: N, reason: T })),
    }),
    shape.object({
      kind: shape.literal("picture_failed"),
      callId: T,
      connection: opt(T),
      model: opt(T),
      failure: drawFailureCode,
      status: opt(N),
      said: opt(T),
      tries: N,
      retries: N,
      retried: shape.yesNo(),
      wait: opt(N),
      asked: opt(N),
      usage: opt(usage),
    }),
    shape.object({ kind: shape.literal("waiting"), for: shape.oneOf("tool", "agent"), callId: T, tool: T, ms: opt(N) }),
    shape.object({ kind: shape.literal("connection_stand_in"), named: T, used: T }),
    shape.object({ kind: shape.literal("effort_lowered"), connection: T, model: T, asked: effort, sent: effort }),
    shape.object({ kind: shape.literal("warm_unmade"), why: shape.oneOf("unreplayable") }),
    shape.object({ kind: shape.literal("warm_judged"), made: shape.yesNo(), tokens: N, counted: shape.oneOf("reported", "estimated"), warmCost: N, missCost: N, savings: N, least: N }),
    shape.object({ kind: shape.literal("warm_unjudged"), why: shape.literal("unpriced") }),
    shape.object({ kind: shape.literal("tool_started"), invocation: opt(shape.nullable(T)), callId: T, tool: T, args: shape.json(), via: opt(shape.oneOf("tool_use", "codemode")) }),
    shape.object({ kind: shape.literal("tool_update"), invocation: opt(shape.nullable(T)), callId: T, tool: T, partial: toolResult }),
    shape.object({ kind: shape.literal("tool_ended"), invocation: opt(shape.nullable(T)), resultRef: opt(shape.nullable(ref)), callId: T, tool: T, result: toolResult, clean: shape.yesNo(), endedRun: shape.yesNo(), ms: N, permission: opt(callPermission), permissions: opt(shape.list(callPermission)), refused: opt(callRefusal) }),
    shape.object({ kind: shape.literal("rule_fired"), firing: shape.nullable(ruleFiring) }),
    shape.object({ kind: shape.literal("rule_failed"), rule: T, path: T, why: shape.literal("time"), length: N }),
    shape.object({ kind: shape.literal("rule_failed"), rule: T, path: T, why: shape.literal("command"), detail: T }),
    shape.object({ kind: shape.literal("rule_failed"), rule: T, path: T, why: shape.literal("judge"), detail: T }),
    shape.object({ kind: shape.literal("rule_classified"), rule: T, path: T, probability: N, bar: N, fired: shape.yesNo() }),
    shape.object({ kind: shape.literal("rule_unclassified"), rule: T, path: T, failure: classifyFailure }),
    shape.object({ kind: shape.literal("rule_waiting"), rule: T, path: T, thing: switchThing, state: shape.oneOf("waiting", "off") }),
    shape.object({
      kind: shape.literal("hook"),
      hook: T,
      on: hookEvent,
      outcome: shape.oneOf("ok", "added", "changed", "blocked", "failed", "timed-out"),
      ms: N,
      callId: opt(T),
      text: opt(T),
    }),
    shape.object({ kind: shape.literal("approval_asked"), question: opt(T), callId: T, tool: T, lane: T }),
    shape.object({ kind: shape.literal("approval_answered"), question: opt(T), callId: T, tool: T, lane: T, answer: approvalAnswer }),
    shape.object({ kind: shape.literal("prompt_notices"), notices: shape.list(promptNotice), pictures: opt(shape.list(shape.object({ message: N, count: N }))) }),
    shape.object({ kind: shape.literal("todo"), items: shape.list(shape.object({ text: T, done: shape.yesNo() })) }),
    shape.object({ kind: shape.literal("workflow"), workflow: T, by: shape.oneOf("chosen", "situation"), phase: opt(T), situations: opt(shape.list(T)), skills: opt(shape.list(T)) }),
    shape.object({ kind: shape.literal("limit"), hit: limitHit }),
    shape.object({ kind: shape.literal("player_answered"), call: T, text: T }),
    shape.object({ kind: shape.literal("tried_again"), call: N, how: shape.oneOf("now", "again") }),
    shape.object({ kind: shape.literal("runs_on"), call: N, connection: opt(T), model: opt(T), effort: opt(effort) }),
    shape.object({ kind: shape.literal("paused"), call: N }),
    shape.object({ kind: shape.literal("resumed"), call: N, ms: N }),
    shape.object({ kind: shape.literal("said"), call: N, text: T }),
    shape.object({ kind: shape.literal("released"), release }),
    shape.object({ kind: shape.literal("part_released"), part: T, order: N, text: T, beats: opt(shape.list(T)), by: opt(agentRef), final: shape.yesNo() }),
    shape.object({
      kind: shape.literal("reply_part"),
      part: T,
      order: shape.whole({ least: 1 }),
      op: shape.oneOf("written", "rewritten", "edited"),
      by: agentRef,
      callId: T,
      length: N,
      file: opt(T, "The file of the turn's folder that holds the part whole, in the agents' view."),
    }),
    shape.object({ kind: shape.literal("progress_missing"), time: N }),
    shape.object({
      kind: shape.literal("compacted"),
      session: T,
      reason: shape.oneOf("would-not-fit", "background", "refused", "asked", "fold"),
      of: shape.oneOf("turns", "run"),
      before: N,
      after: N,
      keptTurns: opt(N),
    }),
    shape.object({
      kind: shape.literal("compaction_unplaced"),
      session: T,
      reason: shape.literal("background"),
      of: shape.oneOf("turns", "run"),
      before: N,
    }),
    shape.object({
      kind: shape.literal("window"),
      action: shape.oneOf("let_go", "note", "restore", "handoff", "replaced", "rescued"),
      items: shape.list(shape.object({ id: T, tokens: N })),
      sparedTokens: N,
      costTokens: N,
    }),
    shape.object({
      kind: shape.literal("session"),
      session: T,
      change: shape.oneOf("opened", "closed", "forked", "reopened", "unreadable"),
      from: opt(T),
      turn: opt(T),
      by: opt(shape.literal("user")),
      reason: opt(T),
      key: opt(T, "A standing session's key, where it is one."),
    }),
    shape.object({
      kind: shape.literal("session"),
      session: T,
      change: shape.literal("unkept"),
      turn: opt(T),
      key: opt(T),
      code: shape.oneOf("seat_copy_failed", "seat_behind", "seat_migration_refused", "seat_unopened", "seat_uncarried", "seat_changed_in_copy", "seat_carry_pending", "seat_held", "seat_carried_in_part"),
      path: opt(T),
      to: opt(T),
      version: opt(N),
      current: opt(N),
      cause: opt(T),
      lines: opt(shape.record(N)),
    }),
    shape.object({ kind: shape.literal("carry"), ...carryProgressFields }),
    shape.object({ kind: shape.literal("job"), job: jobView }),
    shape.object({ kind: shape.literal("agent_ended"), status: shape.oneOf("done", "asked", "limit", "stopped", "failed"), limit: opt(limitHit), usage }),
    shape.object({ kind: shape.literal("stretch_began"), stretch: stretchBegan }),
    shape.object({
      kind: shape.literal("spoke"),
      to: T,
      window: opt(shape.literal(true), "Said into a shared window, which `to` names."),
      text: T,
      attach: opt(shape.list(T)),
      wait: shape.yesNo(),
      wake: shape.yesNo(),
      urgent: shape.yesNo(),
      callId: opt(T),
      from: opt(shape.literal("owner"), "The owner's words, on a record of no agent."),
    }),
    shape.object({
      kind: shape.literal("heard"),
      item: T,
      from: T,
      text: T,
      wake: shape.yesNo(),
      urgent: shape.yesNo(),
      window: opt(T, "The window it was said into."),
      taken: shape.oneOf("start", "request", "listen"),
    }),
    shape.object({
      kind: shape.literal("window_changed"),
      window: T,
      life: windowLife,
      op: shape.oneOf("made", "opened", "closed", "wrote", "edited", "locked", "amended", "said", "members"),
      part: opt(T),
      version: opt(N),
      reason: opt(T),
      length: opt(N),
      file: opt(T, "Where a turn's window keeps the part's newest text."),
      members: opt(shape.object({ added: opt(shape.list(shape.object({ who: T, as: shape.oneOf("owner", "writer", "reader") }))), removed: opt(shape.list(T)) })),
      by: opt(shape.literal("owner"), "The owner's words said into it."),
      callId: opt(T),
    }),
    shape.object({ kind: shape.literal("turn_settled"), turn: T }),
    shape.object({ kind: shape.literal("run_ended"), outcome: runOutcome }),
  ),
);
const traceFields = { seq: N, run: T, scope: runScope, at: N, agent: opt(agentRef), parent: opt(shape.object({ agent: T, run: T, call: T })) };
export const traceRecord = shape.named(
  "TraceRecord",
  "An event of RPH's, numbered within its run, with who did it and where; for a sub-agent or a job, the agent, run and tool call that started it. No agent for a record of the host's word outside any agent's work (a session opened, closed, forked or opened again by a call of the sessions API).",
  shape.object({ ...traceFields, event: traceEvent,
    path: opt(scopeRef), generation: opt(T), attempt: opt(N), work: opt(workRef), revision: opt(T) }),
);
const traceDelta = shape.named(
  "TraceDelta",
  "A call's streaming text or thinking. Positioned pieces carry inclusive sequence bounds and independent UTF-16 start offsets.",
  shape.object({ run: T, agent: T, call: N, text: opt(T), thinking: opt(T), at: N, key: opt(T),
    scope: opt(runScope), path: opt(scopeRef), generation: opt(T), attempt: opt(N), fromSeq: opt(N), toSeq: opt(N), textAt: opt(N), thinkingAt: opt(N) }),
);
export type StockTraceRecord = TraceRecord & Pick<StreamPiece,"generation" | "attempt" | "path">;
export interface TracePort {
  event(record: TraceRecord): void;
  delta(delta: TraceDelta): void;
  flush(): Promise<void>;
  record?(item: StockTraceRecord): void;
  stream?(item: StreamPiece): void;
}
type WireTrace = Omit<TraceRecord, "event"> & { event: StockTraceRecord["event"] | TraceRecord["event"] }
  & Partial<Omit<StockTraceRecord, keyof TraceRecord | "sources">>;
type TraceMirrored = Holds<Mutually<Infer<typeof traceRecord>, WireTrace>>;
type DeltaMirrored = Holds<Mutually<Infer<typeof traceDelta>, TraceDelta & Partial<Omit<StreamPiece, keyof TraceDelta>>>>;

/** A kind the live socket carries: what its data is, what it says, and the key a newer event of it replaces an older one by, for a reader that fell behind. */
export interface LiveKindDeclaration {
  readonly data: AnyShape;
  readonly does: string;
  readonly key?: string;
}

/** Every kind a chat's live socket carries, each declared once. The hub publishes no other. */
export const LIVE_KINDS = {
  trace: { data: traceRecord, does: "A record of RPH's trace, for a run played in the chat (on ~jobs, for a job of no chat): every event of the run, as RPH gave it." },
  delta: { data: traceDelta, does: "A piece of a model call's text as it streams, for the live view; the call's call_ended record holds it whole." },
  reply: {
    data: shape.named(
      "ReplyPiece",
      "What went to the chat: a piece of the reply's text at its offset in the reply (UTF-16 code units), or one progress line of the chat's thinking block, counted from 0.",
      shape.union(shape.object({ run: T, from: N, text: T }), shape.object({ run: T, line: N, progress: T })),
    ),
    does: "What went to the chat as the reply was written: its text, and the progress lines of its thinking block.",
  },
  released: {
    data: shape.named("ReplyReleased", "A run's reply began to go out to the chat: the run, by RPH's own id for it, and when, epoch ms.", shape.object({ run: T, at: N })),
    does: "A run's reply began to go out to the chat (its first text, or the harness's release, whichever came first), told at that moment while the run may go on.",
  },
  state: { data: shape.object({}), key: "state", does: "The chat's state changed, and a page reads it again." },
  handler_failed: {
    data: shape.object({ op: T, error: T, turn: T, change: shape.nullable(N) }),
    does: "An engine handler failed on a change of this chat, which is recorded as not applied: the operation, the handler's error, the turn and the change (null for one never kept).",
  },
} as const satisfies Readonly<Record<string, LiveKindDeclaration>>;

export type LiveKind = keyof typeof LIVE_KINDS;
/** What an event of a kind carries. */
export type LiveData<K extends LiveKind> = Infer<(typeof LIVE_KINDS)[K]["data"]>;

/** The user's jobs, in every chat and in none: followed and published to by this name, which no chat id has. A job of no chat's trace and streaming text are told here, as a chat's runs are told to the chat. */
export const LIVE_JOBS = "~jobs";
/** What concerns the user and no one chat or job (the extension's status): followed and published to by this name. */
export const LIVE_USER = "~user";
/** An address an area gave a caller is followed and published to as this, then the address. */
export const LIVE_ADDRESS_PREFIX = "~to:";

/** An area's own live kind, declared in its area file: its name, its declaration, and the typed handle it publishes through. */
export interface AreaLiveKind<D extends AnyShape = AnyShape> {
  readonly name: string;
  readonly declaration: LiveKindDeclaration & { readonly data: D };
  /** Publishes an event of this kind to `to`: a chat, `LIVE_JOBS`, `LIVE_USER`, or `LIVE_ADDRESS_PREFIX` and an address. */
  publish(hub: LiveHub, to: string, data: Infer<D>): LiveEvent;
}

/** Declares an area's own live kind, for its area file's `liveKinds`. */
export function liveKind<const D extends AnyShape>(name: string, declaration: { readonly data: D; readonly does: string; readonly key?: string }): AreaLiveKind<D> {
  return {
    name,
    declaration,
    // A kind's data is declared in shapes, which describe JSON values only.
    publish: (hub, to, data) => hub.publishKind(to, name, data as JsonValue),
  };
}

/** Every kind the hub carries: the app's, and each area's own, each declared once; a kind declared twice stops the app. */
export function gatherLiveKinds(areas: readonly { readonly name: string; readonly liveKinds?: readonly AreaLiveKind[] }[]): Readonly<Record<string, LiveKindDeclaration>> {
  const kinds: Record<string, LiveKindDeclaration> = { ...LIVE_KINDS };
  const by = new Map<string, string>(Object.keys(LIVE_KINDS).map((kind) => [kind, "the app"]));
  for (const area of areas) {
    for (const kind of area.liveKinds ?? []) {
      const before = by.get(kind.name);
      if (before !== undefined) throw new Error(`The live kind "${kind.name}" is declared by ${before} and by the ${area.name} area: a kind is declared once.`);
      by.set(kind.name, `the ${area.name} area`);
      kinds[kind.name] = kind.declaration;
    }
  }
  return kinds;
}

// ---------------------------------------------------------------- the socket's own messages

const missedRange = shape.named(
  "LiveMissed",
  "Inclusive bounds of possible loss. Refresh the named stream or the whole follow when no stream is named.",
  shape.object({ from: N, to: N, run: opt(T), agent: opt(T), talk: opt(T), generation: opt(T) }),
);

/** The live socket as a page meets it. */
export interface LiveSocketDeclaration {
  readonly path: string;
  /** The protocol a page offers to open it. */
  readonly protocol: string;
  /** A page that cannot set a header offers its token as a second protocol: this, then the token. */
  readonly tokenProtocolPrefix: string;
  /** How RPE closes a page's socket once the token it opened with has run out or been replaced. */
  readonly tokenEnded: { readonly code: number; readonly reason: string };
  /** The names a page follows besides chats: the user's jobs, the user's own events, an address's prefix. */
  readonly names: { readonly jobs: string; readonly user: string; readonly addressPrefix: string };
  /** What a page sends. */
  readonly asks: AnyShape;
  /** What a page is sent. */
  readonly answers: AnyShape;
  /** A chat's events in order, as an `events` message carries them and the relay hands them on. */
  readonly batch: AnyShape;
}

/** The live socket, declared once over the kinds it carries: the server reads what a page sends by it, and the generated types and the reference are written from it. */
export function liveSocketDeclaration(kinds: Readonly<Record<string, LiveKindDeclaration>>) {
  /** One event of each kind as the socket sends it: the kind's data, and the key only where its kind is declared with one. */
  const liveEvent = shape.named(
    "LiveEvent",
    `One event as the live socket sends it: of a chat (or of ${LIVE_JOBS}, ${LIVE_USER}, or an address), numbered from 1 for each, of one of the kinds the socket carries, with that kind's data; an event of a kind declared with a key carries it.`,
    shape.union(...Object.entries(kinds).map(([kind, declared]) => shape.object({ chat: T, seq: N, kind: shape.literal(kind), ...(declared.key === undefined ? {} : { key: shape.literal(declared.key) }), at: N, data: declared.data }))),
  );
  return {
    path: LIVE_PATH,
    protocol: LIVE_PROTOCOL,
    tokenProtocolPrefix: TOKEN_PROTOCOL_PREFIX,
    tokenEnded: { code: LIVE_TOKEN_ENDED, reason: TOKEN_ENDED_WORDS },
    names: { jobs: LIVE_JOBS, user: LIVE_USER, addressPrefix: LIVE_ADDRESS_PREFIX },
    asks: shape.named(
      "LiveAsk",
      `What a page sends on the live socket: to follow a chat's events from its next one, or to stop; in \`chat\`, a chat's id, or ${LIVE_JOBS} for the user's jobs, ${LIVE_USER} for his own events, or ${LIVE_ADDRESS_PREFIX} and an address RPE gave the caller.`,
      shape.object({ op: shape.oneOf("follow", "unfollow"), chat: shape.text({ blank: false }) }),
    ),
    answers: shape.named(
      "LiveMessage",
      "What the live socket sends a page: that following a chat (or a name) began, with the number of its last event then; its events in order, with the numbers of those the hub dropped before them for a page that fell behind; or why it did not take what the page sent.",
      shape.union(
        shape.object({ type: shape.literal("following"), chat: T, seq: N }),
        shape.object({ type: shape.literal("events"), chat: T, events: shape.list(liveEvent), missed: opt(missedRange) }),
        shape.object({ type: shape.literal("refused"), message: T }),
      ),
    ),
    batch: shape.named("LiveBatch", "A chat's events in order, and the numbers of those the hub dropped before them for a page that fell behind: an events message without its type, as the relay hands it on.", shape.object({ chat: T, events: shape.list(liveEvent), missed: opt(missedRange) })),
  } as const satisfies LiveSocketDeclaration;
}

/** The live socket over the app's own kinds. */
export const LIVE_SOCKET = liveSocketDeclaration(LIVE_KINDS);

/** What the live socket sends a page, typed by its declaration. */
type LiveMessage = Infer<typeof LIVE_SOCKET.answers>;

export interface LiveEvent {
  chat: string;
  /** Rises by one with each of the chat's events, from 1. */
  seq: number;
  /** What happened: one of the kinds declared above. */
  kind: string;
  /** Present on a kind declared with a key: a newer event with the same key replaces this one for a reader that has not taken it yet. */
  key?: string;
  at: number;
  data: JsonValue;
}

/** An event as an area publishes it: a declared kind, and the data that kind carries. */
export interface LivePublish<K extends LiveKind = LiveKind> {
  kind: K;
  data: LiveData<K>;
}

/** What a reader is given: a chat's events in order, and the numbers of those dropped before them when it fell behind. */
export interface LiveBatch {
  chat: string;
  events: LiveEvent[];
  missed?: Infer<typeof missedRange>;
}

export interface LiveReader {
  /**
   * Takes a batch (and the same as the socket's message). False: the batch was taken but the reader
   * is full now, and the hub holds what comes next until the following's `ready()`.
   */
  take(batch: LiveBatch, message: string): boolean;
  /** A reader of RPE's own, no page: it is not counted among the pages that follow a chat (`LiveHub.presence`). */
  readonly own?: true;
  readonly budget?: LiveBudget;
  writable?(): boolean;
  /** Recheck authority while blocked too, before retaining an event. */
  active?(): boolean;
}

/** §5.3. Walk only the public declaration, including nested tool results,
 * release records and agent references. Stock traffic details are separate
 * authorized reads. Never forward opaque tool arguments or result objects. */
function project(s: AnyShape, value: unknown, stock: boolean): JsonValue | undefined {
  if (value === undefined) return;
  switch (s.kind) {
    case "object": {
      if (!isRecord(value)) return;
      const out: JsonObject = {};
      for (const [key, field] of Object.entries(s.fields)) {
        if (key === "members" || (stock && s === toolResult && (key === "details" || key === "data"))) continue;
        if (!Object.hasOwn(value, key)) {
          if (field.kind === "field" && field.optional) continue;
          return;
        }
        const v = project(field.kind === "field" ? field.of : field, value[key], stock);
        if (v !== undefined) out[key] = v;
        else if (field.kind !== "field" || !field.optional) return;
      }
      return out;
    }
    case "union":
      for (const option of s.of) {
        const v = project(option, value, stock);
        if (v !== undefined) return v;
      }
      return;
    case "list":
      if (Array.isArray(value)) {
        const out: JsonValue[] = [];
        for (const item of value) {
          const v = project(s.of, item, stock);
          if (v === undefined) return;
          out.push(v);
        }
        return out;
      }
      return;
    case "record":
      if (isRecord(value)) {
        const out: JsonObject = {};
        for (const [key, item] of Object.entries(value)) {
          const v = project(s.of, item, stock);
          if (v === undefined) return;
          Object.defineProperty(out, key, { value: v, enumerable: true });
        }
        return out;
      }
      return;
    case "json":
      if (stock) return null;
      return JSON.parse(JSON.stringify(value, (key, v) =>
        ["sources", "receipts", "admission", "boundary", "membershipRev", "members"].includes(key) ? undefined : v));
    case "text": return typeof value === "string" ? value : undefined;
    case "literal": return s.value === value ? s.value : undefined;
    case "oneOf": return typeof value === "string" && s.values.includes(value) ? value : undefined;
    case "yesNo": return typeof value === "boolean" ? value : undefined;
    case "number": return typeof value === "number" && Number.isFinite(value) ? value : undefined;
    default: return;
  }
}

type TraceTarget = Pick<StockTraceRecord, "scope" | "path" | "generation" | "run" | "attempt"> & { agent?: string; kind?: StockTraceRecord["event"]["kind"] };
type Authorize = (target: TraceTarget) => boolean;

function positioned(piece: StreamPiece): boolean {
  const index = (n: number | undefined) => n !== undefined && Number.isSafeInteger(n) && n >= 0;
  const field = (s?: string, at?: number) => s === undefined ? at === undefined : index(at) && Number.isSafeInteger(at! + s.length);
  return index(piece.attempt) && index(piece.fromSeq) && index(piece.toSeq) && piece.fromSeq <= piece.toSeq &&
    (piece.text !== undefined || piece.thinking !== undefined) && field(piece.text, piece.textAt) && field(piece.thinking, piece.thinkingAt);
}

export type TraceIntake = (item: StockTraceRecord | StreamPiece) => "accept" | "duplicate" | "gap" | "reset";

/** Capture the publisher once. A completed producer may still authorize
 * delivery of prior events, never publication of new ones. Historic callers
 * with a single predicate must still pass it at every delivery. */
export function liveTrace(hub: LiveHub, legacy: TracePort, publisher: Authorize | { trace: Authorize; delivery?: Authorize }, ingest?: TraceIntake): Required<TracePort> {
  const authorize = typeof publisher === "function" ? publisher : publisher.trace.bind(publisher);
  const deliver = typeof publisher === "function" ? publisher : publisher.delivery?.bind(publisher) ?? authorize;
  function send(item: StockTraceRecord | StreamPiece): void {
    const { run, generation, attempt, agent, scope, path } = item;
    const target: TraceTarget = {
      ...("event" in item && { kind: item.event.kind }),
      run, generation, attempt, agent: typeof agent === "string" ? agent : agent?.id,
      scope: scope.chat === undefined ? { user: scope.user, session: scope.session } :
        { user: scope.user, session: scope.session, chat: scope.chat, turn: scope.turn },
      path: { space: path.space, branch: path.branch, epoch: path.epoch, reality: path.reality, scene: path.scene,
        input: path.input, turn: path.turn, attempt: path.attempt, take: path.take },
    };
    if (!authorize(target)) return;
    const chat = scope.chat ?? LIVE_JOBS;
    const kind = "event" in item ? "trace" : "delta";
    const data = project(LIVE_KINDS[kind].data, item, true);
    if (!isRecord(data) || !data.path || !data.scope || !data.generation ||
        ("event" in item ? !Number.isSafeInteger(item.seq) || item.seq < 1 : !positioned(item))) {
      throw new Error("live.trace");
    }
    const result = ingest?.(item);
    if (result === "duplicate") return;
    const fence = { authorize: deliver, target };
    if (result === "gap" || result === "reset") hub.publishKind(chat, kind, data, fence, true);
    if (result !== "reset") hub.publishKind(chat, kind, data, fence);
  }
  return {
    event: (record) => legacy.event(record),
    delta: (delta) => legacy.delta(delta),
    flush: () => legacy.flush(),
    record: send,
    stream: send,
  };
}

type Missed = Infer<typeof missedRange>;
type Check = () => boolean;
interface Fence { authorize: Authorize; target: TraceTarget }
function current(fence: Fence): boolean {
  return fence.authorize(fence.target);
}

interface Held {
  event: LiveEvent;
  first: number;
  bytes: number;
  check?: Fence;
  lane: Lane;
}

interface Lane {
  items: Set<Held>;
  bytes: number;
  evict(): void;
}

/** Shared across a socket or relay page. Charge actual serialized bytes and
 * evict from the largest backlog first. Ties go to the oldest lane. */
export class LiveBudget {
  private lanes = new Set<Lane>();
  private used = 0;
  constructor(private readonly limit: () => number) {}

  fits(bytes: number): boolean {
    return bytes <= this.limit();
  }

  move(lane: Lane, budget: LiveBudget): void {
    if (!this.lanes.delete(lane)) return;
    this.used -= lane.bytes;
    budget.lanes.add(lane);
    budget.used += lane.bytes;
  }

  charge(lane: Lane, change: number): void {
    this.used += change;
    lane.bytes += change;
    if (lane.items.size === 0) this.lanes.delete(lane);
    else this.lanes.add(lane);
  }

  trim(reserve?: () => number): void {
    const max = this.limit();
    while (this.used + (reserve?.() ?? 0) > max) {
      let largest: Lane | undefined;
      for (const lane of this.lanes) if (!largest || lane.bytes > largest.bytes) largest = lane;
      if (!largest) break;
      largest.evict();
    }
  }
}

function streamOf({ kind, data }: LiveEvent): Omit<Missed, "from" | "to"> {
  if (!isRecord(data)) return {};
  const agent = typeof data.agent === "string" ? data.agent : isRecord(data.agent) ? data.agent.id : undefined;
  const who = typeof agent === "string" ? { agent } : {};
  if (kind === "talk" && typeof data.talk === "string") return { talk: data.talk, ...who };
  if (typeof data.run !== "string") return {};
  const lifecycle = isRecord(data.event) && (data.event.kind === "run_started" || data.event.kind === "run_ended" ||
    (data.event.kind === "resumed" && "run" in data.event));
  return { run: data.run, ...(!lifecycle && who), ...(typeof data.generation === "string" && { generation: data.generation }) };
}

/** Return the new suffix only if every shared code unit agrees.
 * An overlap must not put the join inside a surrogate pair. */
function suffix(a: JsonValue | undefined, start: JsonValue | undefined, b: JsonValue | undefined, next: JsonValue | undefined): string | undefined {
  if (b === undefined) return "";
  if (typeof b !== "string") return;
  if (a === undefined) return b;
  if (typeof a !== "string" || typeof start !== "number" || typeof next !== "number") return;
  const overlap = start + a.length - next;
  if (overlap === 0) return b;
  if (overlap < 0 || next < start || overlap > b.length || !a.endsWith(b.slice(0, overlap))) return;
  if (overlap < b.length && b.charCodeAt(overlap) >= 0xdc00 && b.charCodeAt(overlap) <= 0xdfff) return;
  return b.slice(overlap);
}

/** Measure only new text and changed header bytes. Re-encoding the entire
 * accumulated call at every append would make long generations quadratic. */
function header(event: LiveEvent): number {
  if (!isRecord(event.data)) return 0;
  const data = { ...event.data };
  if (typeof data.text === "string") data.text = "";
  if (typeof data.thinking === "string") data.thinking = "";
  return Buffer.byteLength(JSON.stringify({ ...event, data }));
}

function appended(tail: Held, event: LiveEvent, text: string, thinking = "") {
  const added = Buffer.byteLength(JSON.stringify(text)) + Buffer.byteLength(JSON.stringify(thinking)) - 4;
  return { event, bytes: tail.bytes + header(event) - header(tail.event) + added };
}

/** Only adjacent transport events can join. The paired sequence is
 * inclusive. Offsets, unlike sequences, are independent for the two fields. */
function joined(tail: Held, next: LiveEvent) {
  const previous = tail.event;
  const a = previous.data;
  const b = next.data;
  if (previous.seq + 1 !== next.seq || previous.kind !== next.kind || !isRecord(a) || !isRecord(b)) return;
  if (a.run !== b.run || a.generation !== b.generation || a.attempt !== b.attempt || a.agent !== b.agent || a.call !== b.call) return;
  if (next.kind === "delta") {
    if (typeof a.toSeq !== "number" || a.key !== b.key || JSON.stringify(a.path) !== JSON.stringify(b.path) ||
        JSON.stringify(a.scope) !== JSON.stringify(b.scope)) return;
    const text = suffix(a.text, a.textAt, b.text, b.textAt);
    const thinking = suffix(a.thinking, a.thinkingAt, b.thinking, b.thinkingAt);
    if (typeof b.fromSeq === "number" && typeof a.fromSeq === "number" && b.fromSeq >= a.fromSeq &&
        b.toSeq === a.toSeq && text === "" && thinking === "") {
      return appended(tail, { ...next, data: { ...a, at: b.at } }, "");
    }
    // The durable Talk producer stamps every piece with call_started.seq.
    // Accept progress within that sequence when both offsets still agree.
    const sameCall = a.toSeq === b.fromSeq && b.fromSeq === b.toSeq;
    if ((!sameCall && a.toSeq + 1 !== b.fromSeq) || text === undefined || thinking === undefined) return "gap";
    const data = {
      ...a, ...b, fromSeq: a.fromSeq,
      ...(typeof a.text === "string" && { text: a.text + text, textAt: a.textAt }),
      ...(typeof a.thinking === "string" && { thinking: a.thinking + thinking, thinkingAt: a.thinkingAt }),
    };
    return appended(tail, { ...next, data }, text, thinking);
  }
  if (typeof a.text !== "string" || typeof b.text !== "string") return;
  const reply = next.kind === "reply" && typeof a.from === "number" && a.from + a.text.length === b.from;
  const talk = next.kind === "talk" && a.talk === b.talk && a.say === b.say && (a.say === "thinking" || a.say === "content");
  if (reply || talk) return appended(tail, { ...next, data: { ...a, text: a.text + b.text } }, b.text);
}

/** One reader following one chat. Both sets are insertion ordered and
 * delete in place, even during a long stall with millions of replacements. */
export class Following {
  private readonly held = new Set<Held>();
  private readonly keyed = new Map<string, Held>();
  private readonly lanes = new Map<string, Lane>();
  private tail?: Held;
  private missed?: Missed;
  private missedFence?: Fence;
  private full = false;
  private stopped = false;
  private notify?: () => void;
  private budget: LiveBudget;

  constructor(
    readonly chat: string,
    private readonly reader: LiveReader,
    private readonly limit: number,
    private readonly onStop: (following: Following) => void,
    private readonly initial: number,
  ) {
    this.budget = reader.budget ?? new LiveBudget(() => limit * CONFIG_DEFAULTS.live.messageBytes);
  }

  /** The relay pulls once per flush. Share its page budget from subscription. */
  buffer(budget: LiveBudget, notify: () => void): void {
    // Gaining presence can itself publish during follow(), just before
    // this relay attaches. Move those charges with the subscription.
    for (const lane of this.lanes.values()) this.budget.move(lane, budget);
    this.budget = budget;
    this.notify = notify;
    // A new relay subscription has no socket "following" watermark. After
    // expiry or reconnect the page must recover everything before it.
    const through = Math.max(this.initial + Number(this.full), this.missed?.to ?? 0);
    if (through) this.missed = { from: 1, to: through };
    budget.trim();
    if (this.missed || this.held.size) notify();
  }

  /** @internal The hub's: one event of the chat. */
  give(event: LiveEvent, json: string, check?: Fence, lost = false): void {
    if (this.stopped || this.reader.active?.() === false) return;
    if (lost) {
      this.tail = undefined;
      this.loss(event.seq, event, check);
      if (this.notify) this.notify();
      else if (!this.full) this.ready();
      return;
    }
    if (!this.full && !this.notify && !this.held.size && !this.missed && this.reader.writable?.() !== false) {
      if ((check && !current(check)) || !this.budget.fits(Buffer.byteLength(json))) {
        this.loss(event.seq, event, check);
        this.ready();
        return;
      }
      this.full = !this.reader.take({ chat: this.chat, events: [event] },
        `{"type":"events","chat":${JSON.stringify(this.chat)},"events":[${json}]}`);
      return;
    }
    if (!this.notify) this.full = true;
    const key = event.key;
    if (key !== undefined) {
      const older = this.keyed.get(key);
      if (older) this.remove(older);
    }
    const name = key === undefined ? JSON.stringify(streamOf(event)) : JSON.stringify(["key", key]);
    const lane = this.lanes.get(name) ?? this.newLane();
    let bytes = Buffer.byteLength(json);
    let first = event.seq;
    const tail = this.tail;
    if (tail && tail.lane === lane && tail.check?.authorize === check?.authorize && (!tail.check || current(tail.check))) {
      const merged = joined(tail, event);
      if (merged === "gap") this.loss(tail.first, event, check);
      else if (merged) {
        first = tail.first;
        event = merged.event;
        bytes = merged.bytes;
        this.remove(tail);
      }
    }
    const item = { event, first, bytes, check, lane };
    this.lanes.set(name, lane);
    lane.items.add(item);
    this.held.add(item);
    this.tail = item;
    if (key !== undefined) this.keyed.set(key, item);
    this.budget.charge(lane, bytes);
    if (lane.items.size > this.limit) lane.evict();
    this.budget.trim();
    this.notify?.();
  }

  private newLane(): Lane {
    const lane: Lane = {
      items: new Set(), bytes: 0,
      evict: () => {
        const oldest = lane.items.values().next().value;
        if (oldest) this.remove(oldest, true);
      },
    };
    return lane;
  }

  private remove(item: Held, lost = false): void {
    const { lane, event, first, bytes } = item;
    const stream = streamOf(event);
    this.held.delete(item);
    if (item === this.tail) this.tail = undefined;
    if (event.key !== undefined) this.keyed.delete(event.key);
    lane.items.delete(item);
    if (!lane.items.size) this.lanes.delete(event.key === undefined ? JSON.stringify(stream) : JSON.stringify(["key", event.key]));
    this.budget.charge(lane, -bytes);
    if (!lost) return;
    this.loss(first, event, item.check);
  }

  private loss(first: number, event: LiveEvent, fence?: Fence): void {
    const stream = streamOf(event);
    const old = this.missed;
    const same = !old || (old.run === stream.run && old.agent === stream.agent && old.talk === stream.talk && old.generation === stream.generation);
    const scoped = same && this.budget.fits(Buffer.byteLength(JSON.stringify(stream))) && (stream.generation !== undefined || stream.talk !== undefined || event.kind !== "delta") && (!old || this.missedFence?.authorize === fence?.authorize);
    this.missedFence = scoped ? fence : undefined;
    this.missed = { from: Math.min(old?.from ?? first, first), to: Math.max(old?.to ?? event.seq, event.seq), ...(scoped && stream) };
  }

  private drain(): { text: string; valid: Check; batch: LiveBatch; first: number } | undefined {
    if (this.stopped || (!this.held.size && !this.missed)) return;
    const first = this.held.values().next().value?.first ?? Infinity;
    const events: LiveEvent[] = [];
    const checks: Fence[] = [];
    for (const item of this.held) {
      const valid = !item.check || current(item.check);
      if (valid) {
        events.push(item.event);
        if (item.check) checks.push(item.check);
      }
      this.remove(item, !valid);
    }
    if (this.missed && this.missedFence) {
      if (current(this.missedFence)) checks.push(this.missedFence);
      else this.missed = { from: this.missed.from, to: this.missed.to };
    }
    this.missedFence = undefined;
    const batch = { chat: this.chat, events, ...(this.missed && { missed: this.missed }) };
    this.missed = undefined;
    return { batch, first, text: JSON.stringify({ type: "events", ...batch }), valid: () => !this.stopped && checks.every(current) };
  }

  /** Pull a single batch with its grant fence for every part of a relay frame. */
  pull(): { text: string; valid: Check; missed: string } | undefined {
    // Reserve the wrapper before detaching any lane. Otherwise a large
    // list moves out of contention and its overhead evicts a quiet slot.
    this.budget.trim(() => Buffer.byteLength(JSON.stringify([{
      type: "events", chat: this.chat, events: [], missed: this.missed,
    }])) + Math.max(0, this.held.size - 1));
    const item = this.drain();
    if (!item) return;
    const { events, missed } = item.batch;
    const from = Math.min(item.first, missed?.from ?? Infinity);
    const to = Math.max(events.at(-1)?.seq ?? 0, missed?.to ?? 0);
    return { text: item.text, valid: item.valid, missed: JSON.stringify({ type: "events", chat: this.chat, events: [], missed: { from, to } }) };
  }

  ready(): void {
    if (this.stopped || this.notify || this.reader.active?.() === false || this.reader.writable?.() === false) return;
    this.full = false;
    const next = this.drain();
    if (next) this.full = !this.reader.take(next.batch, next.text);
  }

  get behind(): boolean {
    return !this.stopped && (this.full || this.held.size > 0 || this.missed !== undefined);
  }

  get waiting(): number {
    return this.held.size;
  }

  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    for (const item of this.held) this.remove(item);
    this.missed = undefined;
    this.missedFence = undefined;
    this.notify = undefined;
    this.onStop(this);
  }
}

export interface LiveHubOptions {
  /** Plain events held per stream for one reader. */
  queueEvents: number;
  now: () => number;
  /** Every kind the hub carries (`gatherLiveKinds`); the app's alone where absent. */
  kinds?: Readonly<Record<string, LiveKindDeclaration>>;
}

/** Whether a caller holds an address an area gave: each area that gives addresses says so of its own. */
export type AddressHolder = (address: string, caller: CallAuth) => boolean;

export class LiveHub {
  private readonly seqs = new Map<string, number>();
  private readonly followers = new Map<string, Set<Following>>();
  private readonly holders: AddressHolder[] = [];
  /** How many pages follow each chat, RPE's own readers left out; and who is told when a chat gains its first or loses its last. */
  private readonly pages = new Map<string, number>();
  private readonly watchers: ((chat: string, present: boolean) => void)[] = [];
  /** Every kind the hub carries, the app's and the areas' own. */
  readonly kinds: Readonly<Record<string, LiveKindDeclaration>>;
  /** The live socket as a page meets it, over every kind the hub carries. */
  readonly socket: LiveSocketDeclaration;

  constructor(private readonly options: LiveHubOptions) {
    this.kinds = options.kinds ?? LIVE_KINDS;
    this.socket = liveSocketDeclaration(this.kinds);
  }

  /**
   * Publishes an event of a declared kind to everyone following `chat` (or `LIVE_JOBS`, `LIVE_USER`, an address), and returns it
   * with its number. Never waits. A kind the declarations do not hold is refused, so nothing reaches a page that its types and the
   * reference do not describe.
   */
  publish<K extends LiveKind>(chat: string, event: LivePublish<K>): LiveEvent {
    // A kind's data is declared in shapes, which describe JSON values only.
    return this.publishKind(chat, event.kind, event.data as JsonValue);
  }

  /** @internal `publish` for any declared kind: an area's own publishes through its kind's handle (`liveKind`). */
  publishKind(chat: string, kind: string, data: JsonValue, check?: Fence, lost = false): LiveEvent {
    const declared = Object.hasOwn(this.kinds, kind) ? this.kinds[kind] : undefined;
    if (declared === undefined) throw new Error(`The live socket carries no "${kind}" events: the kinds it carries are declared in src/app/live.ts and in the areas' files (${Object.keys(this.kinds).join(", ")}).`);
    if (kind === "trace" || kind === "delta") {
      const paired = isRecord(data) && data.generation !== undefined;
      if (paired && !check) throw new Error("live.scope");
      if (!check) data = project(declared.data, data, false) ?? null;
      if (!isRecord(data) || (isRecord(data.scope) && (data.scope.chat ?? LIVE_JOBS) !== chat)) {
        throw new Error("live.scope");
      }
    }
    const seq = (this.seqs.get(chat) ?? 0) + 1;
    this.seqs.set(chat, seq);
    const out: LiveEvent = { chat, seq, kind, ...(declared.key === undefined ? {} : { key: declared.key }), at: this.options.now(), data };
    const followers = this.followers.get(chat);
    if (followers === undefined) return out;
    const json = lost ? "" : JSON.stringify(out);
    for (const following of followers) following.give(out, json, check, lost);
    return out;
  }

  /** An area that gives callers addresses says here whether a caller holds one, when a socket asks to follow it. */
  addresses(holds: AddressHolder): void {
    this.holders.push(holds);
  }

  /** Whether `caller` holds `address`: an area that gave it says so. */
  holdsAddress(address: string, caller: CallAuth): boolean {
    return this.holders.some((holds) => holds(address, caller));
  }

  get queueEvents(): number {
    return this.options.queueEvents;
  }

  /** The number of `chat`'s last event; 0 before any. */
  seq(chat: string): number {
    return this.seqs.get(chat) ?? 0;
  }

  /** `reader` follows `chat` from its next event. */
  follow(chat: string, reader: LiveReader): Following {
    let followers = this.followers.get(chat);
    if (followers === undefined) this.followers.set(chat, (followers = new Set()));
    const page = reader.own !== true;
    const following = new Following(chat, reader, this.options.queueEvents, (done) => {
      const set = this.followers.get(chat);
      set?.delete(done);
      if (set?.size === 0) this.followers.delete(chat);
      if (page) this.paged(chat, -1);
    }, this.seq(chat));
    followers.add(following);
    if (page) this.paged(chat, 1);
    return following;
  }

  /**
   * Tells `watcher` each time a page begins to follow a chat (or a name) no page followed (`present` true), and each time the last page
   * following one stops following it, its lease run out or let go (`present` false). RPE's own readers count for neither.
   */
  presence(watcher: (chat: string, present: boolean) => void): void {
    this.watchers.push(watcher);
  }

  private paged(chat: string, by: 1 | -1): void {
    const now = (this.pages.get(chat) ?? 0) + by;
    if (now > 0) this.pages.set(chat, now);
    else this.pages.delete(chat);
    if (now === 1 && by === 1) for (const watcher of this.watchers) watcher(chat, true);
    else if (now === 0) for (const watcher of this.watchers) watcher(chat, false);
  }

  /** What the hub holds now: every reader's follow of a chat, and the events held for readers that fell behind. */
  heldNow(): { follows: number; held: number } {
    let follows = 0;
    let held = 0;
    for (const set of this.followers.values()) {
      follows += set.size;
      for (const following of set) held += following.waiting;
    }
    return { follows, held };
  }

  /** How many readers follow `chat`. */
  readers(chat: string): number {
    return this.followers.get(chat)?.size ?? 0;
  }

  /** How many of `chat`'s readers fell behind, so that the hub holds its events for them until each is ready again. */
  behind(chat: string): number {
    let count = 0;
    for (const following of this.followers.get(chat) ?? []) if (following.behind) count++;
    return count;
  }
}

/**
 * What a live socket keeps: the chats it follows, what auth answered for it (its credential's hash and end, never the
 * credential's text), the timer that closes it when that runs out, the catch-up it has coming on the event loop's next turn, and
 * whether it is counted among the sockets open.
 */
export interface LiveSocketData {
  follows: Map<string, Following>;
  auth: CallAuth;
  ends: Timer | undefined;
  catchUp: ReturnType<typeof setImmediate> | undefined;
  counted: boolean;
  chord?: import("./routes").ChordSocketHandlers;
}

/** Fixed: the longest delay a timer takes; a later end is looked at again then. */
const LONGEST_TIMER_MS = 2_147_483_647;
/** The close code a socket past `liveSocket.atOnce` is given: try again later (RFC 6455). */
const TOO_MANY_SOCKETS = 1013;

export interface LiveSocketOptions {
  /** The largest message a page may send, in bytes (`liveSocket.maxMessageBytes`). */
  messageBytes: number;
  /** The most chats (and names) one socket may follow at once (`liveSocket.maxFollows`). */
  follows: number;
  /** The most characters of a chat id a socket may follow (`liveSocket.maxChatIdChars`). */
  chatIdChars: number;
  /** The most sockets open at once (`liveSocket.atOnce`). */
  sockets: number;
  /** Seconds a socket may send and be sent nothing (`server.idleSeconds`; 0: no bound): RPE pings it inside them, and a page that answers stays open. */
  idleSeconds: number;
  /** When a credential, by its hash, runs out (null: no end), or false when it holds no longer: retired, run out, or never one. */
  holds(hash: string): Promise<number | null | false> | number | null | false;
  now(): number;
}

/** Sends a page one of the socket's own messages, as its declaration holds them. */
function sendTo(ws: ServerWebSocket<LiveSocketData>, message: LiveMessage): void {
  ws.send(JSON.stringify(message));
}

function refuse(ws: ServerWebSocket<LiveSocketData>, message: string): void {
  sendTo(ws, { type: "refused", message });
}

/**
 * The server's socket handlers for the live hub. A socket is held to the credential it opened with: once that no longer holds, it is
 * closed, and sent nothing more. Past `liveSocket.atOnce` open, a new one is closed at once with the reason.
 */
export function liveSockets(hub: LiveHub, options: LiveSocketOptions): WebSocketHandler<LiveSocketData> {
  let open = 0;
  const budgets = new WeakMap<LiveSocketData, LiveBudget>();
  const backedUp = new WeakSet<LiveSocketData>();
  const knownExpires = new WeakMap<LiveSocketData, number | null | false>();
  const queues = new WeakMap<LiveSocketData, Promise<void>>();
  const enqueue = (ws: ServerWebSocket<LiveSocketData>, work: () => Promise<void> | void): void => {
    const prev = queues.get(ws.data) ?? Promise.resolve();
    const next = prev.then(work, work).catch(() => {});
    queues.set(ws.data, next);
  };
  const capacity = Math.min(0xffff_ffff, options.messageBytes * hub.queueEvents);
  const endSocket = (ws: ServerWebSocket<LiveSocketData>): void => {
    knownExpires.set(ws.data, false);
    clearTimeout(ws.data.ends);
    ws.data.ends = undefined;
    for (const following of ws.data.follows.values()) following.stop();
    ws.data.follows.clear();
    ws.close(LIVE_SOCKET.tokenEnded.code, LIVE_SOCKET.tokenEnded.reason);
  };
  /** Whether the socket's credential still holds; else the socket is closed. A credential's end does not move, so one timer looks again then. */
  const holding = async (ws: ServerWebSocket<LiveSocketData>): Promise<boolean> => {
    const credential = ws.data.auth.credential;
    const until = credential === null ? false : await options.holds(credential.hash);
    knownExpires.set(ws.data, until);
    if (until === false) {
      endSocket(ws);
      return false;
    }
    if (until !== null && ws.data.ends === undefined) {
      ws.data.ends = setTimeout(() => {
        ws.data.ends = undefined;
        void holding(ws);
      }, Math.min(Math.max(until - options.now(), 1), LONGEST_TIMER_MS));
    }
    return true;
  };
  /** Why a socket may not follow `name`, or null when it may: a chat id within its bound, one of the user's own names, or an address its caller holds. */
  const refusalOf = (ws: ServerWebSocket<LiveSocketData>, name: string): string | null => {
    if (name.length > options.chatIdChars) return `A chat id is at most ${options.chatIdChars} characters (the setting liveSocket.maxChatIdChars), and this one is ${name.length}.`;
    if (!name.startsWith("~") || name === LIVE_JOBS || name === LIVE_USER) return null;
    if (name.startsWith(LIVE_ADDRESS_PREFIX) && hub.holdsAddress(name.slice(LIVE_ADDRESS_PREFIX.length), ws.data.auth)) return null;
    return `${name} is no chat id, and not ${LIVE_JOBS}, ${LIVE_USER} or an address RPE gave this socket's caller.`;
  };
  return {
    maxPayloadLength: options.messageBytes,
    // A page that falls behind is held to its batch by the hub, never cut off.
    backpressureLimit: capacity,
    closeOnBackpressureLimit: false,
    // Bun pings a socket that has been quiet, inside this bound; a page that answers stays open (0: no bound).
    idleTimeout: options.idleSeconds,
    sendPings: true,
    open(ws) {
      if (ws.data.chord) {
        enqueue(ws, async () => {
          if (!(await holding(ws))) return;
          ws.data.chord?.onOpen((bytes) => {
            try { ws.send(bytes); } catch { /* closed */ }
          }, () => {
            try { ws.close(); } catch { /* closed */ }
          });
        });
        return;
      }
      if (open >= options.sockets) {
        ws.close(TOO_MANY_SOCKETS, `RPE has ${open} live sockets open, the most it keeps (the setting liveSocket.atOnce): close another page's first.`);
        return;
      }
      open++;
      budgets.set(ws.data, new LiveBudget(() => capacity));
      ws.data.counted = true;
      enqueue(ws, async () => {
        await holding(ws);
      });
    },
    message(ws, message) {
      // Copy synchronously into a fresh ArrayBuffer before enqueueing (`Buffer.slice()` only returns a view).
      const copied: string | Uint8Array = typeof message === "string"
        ? message
        : message instanceof Uint8Array
          ? Uint8Array.from(message)
          : new Uint8Array(message as ArrayBuffer).slice();
      enqueue(ws, async () => {
        if (!(await holding(ws))) return;
        if (ws.data.chord) {
          const bytes = typeof copied === "string" ? new TextEncoder().encode(copied) : copied;
          ws.data.chord.onMessage(bytes);
          return;
        }
        let asked: unknown;
        try {
          asked = JSON.parse(typeof copied === "string" ? copied : new TextDecoder().decode(copied));
        } catch {
          refuse(ws, "Messages on the live socket are JSON.");
          return;
        }
        if (problemsOf(hub.socket.asks, asked).length > 0) {
          refuse(ws, `Send {"op":"follow","chat":"<chat id>"} or {"op":"unfollow","chat":"<chat id>"}; in place of a chat id, ${LIVE_JOBS} follows your jobs and ${LIVE_USER} your own events.`);
          return;
        }
        // Held to the declaration just above.
        const ask = asked as Infer<typeof LIVE_SOCKET.asks>;
        const chat = ask.chat;
        const follows = ws.data.follows;
        if (ask.op === "unfollow") {
          follows.get(chat)?.stop();
          follows.delete(chat);
          return;
        }
        if (follows.has(chat)) return;
        const refused = refusalOf(ws, chat);
        if (refused !== null) {
          refuse(ws, refused);
          return;
        }
        if (follows.size >= options.follows) {
          refuse(ws, `This socket follows ${follows.size} chats and names, the most one socket may (the setting liveSocket.maxFollows): unfollow one first.`);
          return;
        }
        sendTo(ws, { type: "following", chat, seq: hub.seq(chat) });
        // Bun takes a message it cannot write at once and says so (-1); 0 means the socket is going.
        follows.set(chat, hub.follow(chat, {
          budget: budgets.get(ws.data),
          writable: () => !backedUp.has(ws.data),
          active: () => {
            const known = knownExpires.get(ws.data);
            if (known === false || (typeof known === "number" && known <= options.now())) {
              endSocket(ws);
              return false;
            }
            void holding(ws);
            const refusal = refusalOf(ws, chat);
            if (refusal === null) return true;
            follows.get(chat)?.stop();
            follows.delete(chat);
            refuse(ws, refusal);
            return false;
          },
          take: (_batch, text) => {
            const sent = ws.send(text);
            if (sent === 0) ws.close(TOO_MANY_SOCKETS);
            if (sent < 0) backedUp.add(ws.data);
            return sent > 0;
          },
        }));
      });
    },
    drain(ws) {
      // A page that fell behind is caught up once its socket has sent everything it held, so the hub, not the
      // socket, holds what came meanwhile, to its own bound, with what it dropped named. And never from inside
      // this callback: Bun 1.4.0 does not send what is sent here once that backs up, when the socket's first
      // backlog came from a send outside any socket handler, as every publish of a turn's is; sent on the event
      // loop's next turn, it goes whatever made the backlog.
      if (ws.data.catchUp !== undefined || ws.getBufferedAmount() > 0) return;
      ws.data.catchUp = setImmediate(() => {
        ws.data.catchUp = undefined;
        if (!ws.data.counted) return;
        const known = knownExpires.get(ws.data);
        if (known === false || (typeof known === "number" && known <= options.now())) {
          endSocket(ws);
          return;
        }
        void holding(ws);
        backedUp.delete(ws.data);
        const follows = ws.data.follows;
        for (const [chat, following] of follows) {
          following.ready();
          if (backedUp.has(ws.data)) {
            // Begin the next drain with another chat.
            follows.delete(chat);
            follows.set(chat, following);
            break;
          }
        }
      });
    },
    close(ws) {
      clearTimeout(ws.data.ends);
      ws.data.ends = undefined;
      if (ws.data.chord) {
        enqueue(ws, () => {
          ws.data.chord?.onClose();
        });
        return;
      }
      if (ws.data.counted) {
        ws.data.counted = false;
        open--;
      }
      clearImmediate(ws.data.catchUp);
      ws.data.catchUp = undefined;
      for (const following of ws.data.follows.values()) following.stop();
      ws.data.follows.clear();
    },
  };
}

/** The live socket's route: a page's request made into a socket. */
export const liveRoute = rawRoute({
  method: "GET",
  path: LIVE_PATH,
  access: "page",
  group: "live",
  does: `The live socket: a page follows chats on it (and ${LIVE_JOBS}, ${LIVE_USER}, or an address RPE gave it), and is sent each one's events in order (the live kinds), held to the token it opened with.`,
  answers: "a WebSocket on the protocol rpe.live; 426 when the request is not a socket's, 400 when it offers protocols and not rpe.live",
  raw(request, { openLiveSocket }) {
    const offered = (request.headers.get("sec-websocket-protocol") ?? "").split(",").map((p) => p.trim()).filter((p) => p !== "");
    if (offered.length > 0 && !offered.includes(LIVE_PROTOCOL)) return Response.json({ error: `Offer the protocol ${LIVE_PROTOCOL} to open the live socket.` }, { status: 400 });
    // A page that offered protocols must be answered with one of them, never with its token's.
    const opened = openLiveSocket(offered.length > 0 ? { "Sec-WebSocket-Protocol": LIVE_PROTOCOL } : undefined);
    return opened ? undefined : Response.json({ error: "This is the live socket: open it as a WebSocket." }, { status: 426 });
  },
});
