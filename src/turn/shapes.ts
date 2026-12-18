// What the turn lane's routes answer (plan §14): each reply declared field by field, so the generated
// types and the API reference say what a page is sent, and each held to the turn lane's own type (or
// the store's, for the world's tree) so that a change to one stops this compiling until the declaration
// says the same. Written once here, read by the routes (`routes.ts`) and by every page through the
// generated types.

import type { FindStopped } from "../shared/api";
import type { ConsentGrant, GapCheck, HaltCause, LocatedSlices, PromptMapEdit, RebuiltMessage, ResumePoint, ShownSlice, TurnMore } from "../app/host-contracts";
import { agentRef, effort, type Exactly, type Holds, type Infer, jobRow, limitHit, type Mutually, presetRef, promptNotice, replyError, ruleFiring, shape, traceRecord, usage } from "../app";
import type { GoOnAnswer } from "./turns";
import type { NodeView, ValuesShown } from "../store";
import type { AskedLine } from "./requests";
import type { NotGiven, RunKind, RunState, StoppedBy } from "./runs";
import type { TurnLedger } from "./ledger";
import { realitiesHeldShape } from "../play/realities";

const T = shape.text();
const N = shape.number();
const opt = shape.optional;
const field = shape.field;
const nullable = shape.nullable;

// ---------------------------------------------------------------- chats and turns

const runKind = shape.named(
  "TurnRunKind",
  "A run's kind: the kind of turn Lumiverse asked for; a Settle now run, where the player asked the Author to settle an edit now and nothing is written to the chat; a resume, which went on with its turn's work where an earlier run of it stopped before it finished; or a revision's run, a new attempt at a past reply he asked to have revised.",
  shape.oneOf("new", "swipe", "regenerate", "continue", "impersonate", "settle", "resume", "revise"),
);
type RunKindMirrored = Holds<Exactly<Infer<typeof runKind>, RunKind>>;

const runState = shape.named("TurnState", "Where a turn or a run stands: running, or how it ended. A Settle now run owes no reply, so its ending with none (`no-reply`, and no error) is it settled.", shape.oneOf("running", "released", "no-reply", "stopped", "limit", "failed"));
type RunStateMirrored = Holds<Exactly<Infer<typeof runState>, RunState>>;

const span = shape.named("Span", "A stretch of a model's own writing, in milliseconds since 1970: from its first token to its last; `to` null while it began and has not ended (a run stopped inside it).", shape.object({ from: N, to: nullable(N) }));

const stoppedBy = shape.named(
  "StoppedBy",
  "What stopped a run where it stood, its reply going out with what it had: one of RPH's limits (calls, tokens, time), or the hold of a reply asked for whole, in milliseconds from the request's arrival.",
  shape.union(shape.object({ limit: limitHit }), shape.object({ hold: N })),
);
type StoppedByMirrored = Holds<Exactly<Infer<typeof stoppedBy>, StoppedBy>>;

const moments = shape.named(
  "TurnMoments",
  "When a turn's moments happened, in milliseconds since 1970; null for one that has not happened.",
  shape.object({
    received: field(N, "The request reached RPE."),
    started: field(nullable(N), "The lead's run began, after intake and any wait for the turn before it."),
    firstWord: field(nullable(N), "The reply's first words went to the chat."),
    released: field(nullable(N), "The reply was released (plan §10.7)."),
    ended: field(nullable(N), "The lead's run ended; it can go on after the release (plan §10.9)."),
    finished: field(nullable(N), "The reply went out whole; the run after the reply is from here to `ended`."),
    intent: field(nullable(span), "The intent record's own time, its first token to its last; null when none began; to null when it began and did not end."),
    thinking: field(shape.list(span), "Each span of thinking before a model call's first output on the reply's path, in call order; none when no call thought."),
    intake: field(
      nullable(shape.list(shape.object({ step: T, from: N, to: N }))),
      "Intake's own steps in order, from `received` to `started`, none of them holding a wait for the turn before; null for a run with no intake of its own (a Settle now) or one kept before they were.",
    ),
    wait: field(nullable(shape.list(shape.object({ from: N, to: N }))), "Each wait for the turn before, on its own, in order; none when nothing was waited for; null as for `intake`."),
  }),
);

const replySoFar = shape.named("ReplySoFar", "What a run sent to the chat: the reply's text, and the progress lines of its thinking block.", shape.object({ text: T, progress: shape.list(T) }));

const turnMark = shape.named(
  "TurnMark",
  "A mark a turn carries apart from its run's status: interrupted (RPE restarted while a run of it went on), saved otherwise (what Lumiverse saved is not what was released, beyond the prefill in front and a continue's join), edited (its own reply was edited in the chat after it was saved, the Author told the text before and after at the next turn), or standing on a message of the player's he edited, or inserted before it, since it was played; with that message, and when the mark was set.",
  shape.object({ kind: shape.oneOf("interrupted", "saved-otherwise", "edited-reply", "edited-message", "inserted-message"), message: nullable(T), at: N }),
);

/** What a chat's list and a turn's own route both tell of it. */
const rowFields = {
  id: shape.turnId(),
  kind: runKind,
  onPath: field(shape.yesNo(), "On the chat's path; false once a swipe or a regenerate put a sibling in its place, or its message was deleted."),
  message: field(nullable(T), "The Lumiverse message it is tied to (plan §10.8); null until it is."),
  status: field(runState, "Running while a run of it goes on; else how its reply's run ended (its latest run that is not a Settle now run, which writes nothing to the chat and is listed among its runs with its own end)."),
  marks: field(shape.list(turnMark), "Its marks, in the order they were set; none for a turn that carries none."),
  timings: moments,
  usage: field(usage, "Every agent of its runs together: model calls, tokens, and money spent. The jobs it started are not among them: each has its own."),
  preBuildUsage: opt(shape.literal(true), "True when any of the turn's runs carries a pre-build usage row recorded before money was stored."),
  jobs: field(shape.list(jobRow), "The jobs its runs started, the first started first, each by its row as a list of jobs shows it, with what it spent as RPH counts it; none for a turn that started none, or whose jobs' records are no longer kept."),
  weighted: field(
    nullable(shape.object({ runs: field(N, "Its own runs' calls together."), jobs: field(shape.record(N), "Each of its jobs whose calls are kept, by the job's id.") })),
    "What the kept rows of its calls weigh, whole numbers: each token sent fresh counted 1 and the rest by the weights the settings hold as this is read (`usage.weights.*`, a connection's own over them). Tokens weighed, never money. Null where no row of its calls is kept: a turn played before the rows were, and not read in.",
  ),
} as const;

export const chatsReply = shape.named(
  "ChatsReply",
  "The chats of the user RPE belongs to, the most recently played first, then those its store holds that it has not played.",
  shape.object({
    chats: shape.list(
      shape.named(
        "ChatRow",
        "A chat RPE plays, as the web shell lists them.",
        shape.object({
          id: T,
          name: field(T, "The chat's name in Lumiverse."),
          lastTurnAt: field(nullable(N), "When its newest turn on RPE began; null for a chat RPE holds and has not played yet (one a migration imported, one a world was attached to, one a page named before its first turn)."),
          running: field(shape.yesNo(), "Whether a turn of it runs now."),
          played: field(shape.yesNo(), "Whether RPE has played a turn of it."),
          world: field(shape.yesNo(), "Whether it plays a world in RPE's store, attached from its start or taken from its next turn, as the chat's state reads it."),
        }),
      ),
    ),
  }),
);

const turnRunRow = shape.named(
  "TurnRunRow",
  "One run of a turn as the list gives it: its place among the turn's runs, its kind, where it stands, why its reply failed when it did, when its moments happened (its reply released among them) and what it spent.",
  shape.object({
    nth: field(N, "Its place among the turn's runs, from 1."),
    kind: runKind,
    status: runState,
    error: field(nullable(replyError), "Why the reply failed, when it did."),
    timings: moments,
    usage: field(usage, "What this run alone spent: model calls, tokens, and money."),
    preBuildUsage: opt(shape.literal(true), "True when this run's usage row was recorded before money was stored."),
  }),
);

const turnRow = shape.named(
  "TurnRow",
  "A turn as a chat's list shows it: what it is (the kind of the run that made it, which a continue that joined its reply does not change), its reply's status, its reply's times, what all its runs spent, and each of its runs in its own words.",
  shape.object({ ...rowFields, runs: field(shape.list(turnRunRow), "Each of its runs, the first first: the run that answered is the latest that is not a Settle now run.") }),
);
export const turnsReply = shape.named("TurnsReply", "A chat's turns, newest first; and, where the chat holds more than one reality, how many and the scene's.", shape.object({ turns: shape.list(turnRow), more: field(shape.yesNo(), "Older turns remain."), realities: realitiesHeldShape }));

const notGiven = shape.named(
  "NotGiven",
  "Something a run's lead was not given, as a fact its briefing told: pictures its model does not take, or parts that are neither text nor a picture, with the messages of the prompt that held them; or a part of the briefing that could not be made, with why.",
  shape.union(
    shape.object({ what: shape.oneOf("pictures", "parts"), messages: field(shape.list(N), "The messages of the prompt that held them, by place from 0."), count: N }),
    shape.object({ what: shape.oneOf("world-state", "on-stage"), error: field(T, "Why it could not be made.") }),
  ),
);
type NotGivenMirrored = Holds<Exactly<Infer<typeof notGiven>, NotGiven>>;

const runShown = shape.named(
  "RunShown",
  "One run of a turn: its first, or a continue of it, which runs the turn again under a run id of its own; or a Settle now run on it.",
  shape.object({
    id: field(T, "RPE's own id for it."),
    run: field(nullable(T), "RPH's own id for it, which its trace records carry as their `run`; null before its first record."),
    nth: field(N, "Its place among the turn's runs, from 1."),
    kind: runKind,
    status: runState,
    target: field(
      nullable(T),
      "The message its request named: the one a new reply is written into, the reply a swipe or a regenerate writes again, or the one a continue's tag named for it to go on, a first word only. A continue is tied where Lumiverse's end names the message, the turn's `message`: where the two differ, the tag had named another; where this is null, the message was learned at the end.",
    ),
    held: field(nullable(T), "A continue's own turn, which held what it changed until Lumiverse's end decided its turn, and whose folder holds its files (its requests among them): the turn id its files are read under. Null for any other run."),
    intentRecord: field(nullable(T), "A continue's own intent record, kept with its run, never over the intent record of the turn it extended (the turn's `intent`). Null for any other run, whose intent record is its turn's."),
    timings: moments,
    usage,
    preBuildUsage: opt(shape.literal(true), "True when this run's usage row was recorded before money was stored."),
    reply: field(replySoFar, "What this run sent to the chat."),
    saved: field(nullable(T), "What Lumiverse saved for it where that is not what was released (beyond the prefill in front and a continue's join): the saved text whole, beside `reply`; null where it is the same, or nothing is saved yet."),
    error: field(nullable(replyError), "Why the reply failed, when it did."),
    stoppedBy: field(nullable(stoppedBy), "What stopped it where it stood; null for neither a limit nor the hold."),
    lastText: field(shape.yesNo(), "What went out as its reply is the Author's last plain text, sent by the setting `reply.lastText` in place of the error line."),
    notGiven: field(shape.list(notGiven), "What its lead was not given of its prompt and its briefing, each told in its briefing; none when it was given all."),
    trace: field(shape.list(traceRecord), "Its own trace records, numbered from 1 within the run, as far as the read reaches (the turn's `trace`)."),
    requests: field(
      shape.list(shape.object({ agent: T, definition: T, call: N, file: T })),
      "The files of the turn's folder that hold its model calls' requests as sent, where the harness kept them: by agent and call, each named by its path below the folder.",
    ),
  }),
);
export type RunView = Infer<typeof runShown>;

const precision = shape.named("FactPrecision", "How exact a value or a fact is.", shape.oneOf("exact", "approximate", "vague", "unknown"));
const standing = shape.named("FactStanding", "How sure a value or a fact is.", shape.oneOf("established", "proposed", "assumed"));
const source = shape.named("FactSource", "Where a value or a fact came from.", shape.oneOf("prose", "lore", "author", "gm", "character", "player", "import", "default", "improvised"));

const panelAsk = shape.object({
  action: field(nullable(T), "The panel action's id; null where the tap names none."),
  values: field(shape.record(shape.json()), "The action's values."),
  from: field(shape.oneOf("palette", "map", "panel", "chip", "send-now", "command"), "Where the tap was made."),
  what: field(T, "The words of what was pressed."),
  on: field(nullable(T), "What it was pressed on; null for nothing."),
});
const composerAsk = shape.object({ choice: field(T, "The choice made, as its choices file names it."), words: field(nullable(T), "Any words typed with it.") });
const feedbackAsked = shape.object({
  feedback: field(
    shape.object({ text: T, at: N, settled: shape.oneOf("start", "confirmed", "corrected", "completed") }),
    "The feedback he typed in Lumiverse's regenerate dialog (R-198), on a turn's asked lines only: its words, when they were kept, and where they stand: told apart from the prompt at the turn's start with no word of the breakdown on it yet (start), confirmed by the breakdown (confirmed), corrected by it where it disagreed (corrected), or completed from it where the start had no earlier prompt to compare with (completed).",
  ),
});
export const requestShown = shape.named(
  "RequestShown",
  "Something he asked for beside his words: a panel's tap, or a composer control (depth, swipe), with what was asked as data, whether it was played now as a message of its own, the turn it is kept with (null while it waits) and when it was made. A turn's asked lines also give the feedback typed in Lumiverse's regenerate dialog, as kind `feedback`.",
  shape.object({
    id: T,
    chat: T,
    kind: shape.oneOf("panel", "depth", "swipe", "feedback"),
    asked: shape.union(panelAsk, composerAsk, feedbackAsked),
    played: field(shape.yesNo(), "Played now, as a message of its own, rather than with the next message."),
    message: field(nullable(T), "The message it was sent as, where it was played now."),
    turn: field(nullable(shape.turnId()), "The turn it is kept with; null while it waits."),
    at: N,
  }),
);
type RequestMirrored = Holds<Mutually<Infer<typeof requestShown>, AskedLine>>;
export const requestsReply = shape.named("RequestsReply", "Requests, oldest first.", shape.object({ requests: shape.list(requestShown) }));
export const requestAsk = shape.named(
  "RequestAsk",
  "A composer control's ask, for the next message: its kind, the choice made, and any words typed with it.",
  shape.object({ kind: shape.oneOf("depth", "swipe"), choice: shape.text({ blank: false }), words: opt(nullable(T), "Words typed with it; left out, null or blank, none.") }),
);
export const requestHeldReply = shape.named("RequestHeldReply", "The request held: it waits for the next message, in place of one of its kind that waited.", shape.object({ request: requestShown }));
export const requestWithdrawnReply = shape.named("RequestWithdrawnReply", "The request was withdrawn.", shape.object({ withdrawn: shape.literal(true) }));
export const requestDroppedReply = shape.named("RequestDroppedReply", "The press a turn did not carry out was dropped: it is shown no more, nor owed.", shape.object({ dropped: shape.literal(true) }));

const sliceAt = shape.object({ message: field(N, "The prompt's message, by place from 0."), start: N, end: N });
const sliceKind = shape.named("SliceKind", "A slice's kind, from the prompt map's fixed list.", shape.oneOf("instructions", "style", "character", "persona", "world", "note", "lore", "history", "other"));
const promptFront = field(shape.object({ length: N, brokenBy: opt(T) }), "The length of the prompt's front that was the same as the turn before, and the marker of the slice that broke it; no marker when the whole prompt held.");
const locatedSlices = shape.named(
  "LocatedSlices",
  "Where RPH found each slice of the preset's map in a turn's prompt: each slice's marker, kind, places and length; the text that belongs to no slice; the notices of what changed since the turn before; and how much of the prompt's front stayed the same.",
  shape.object({
    preset: nullable(presetRef),
    slices: shape.list(shape.object({ marker: T, kind: sliceKind, at: shape.list(sliceAt), length: N, hash: T })),
    unclaimed: shape.list(sliceAt),
    notices: shape.list(promptNotice),
    front: promptFront,
  }),
);
type LocatedMirrored = Holds<Mutually<Infer<typeof locatedSlices>, LocatedSlices>>;

// ---------------------------------------------------------------- the Prompt page

const shownSlice = shape.named(
  "PromptSliceShown",
  "A slice of the preset's map as found in a turn's prompt: its marker, kind, line and behaviour as the map has them, whether he edited it, its text and places there, how it was found, and what the chat application's breakdown said of it.",
  shape.object({
    marker: T,
    kind: sliceKind,
    line: opt(T, "One line on what it is; absent where the map has none (a slice of the raw layout)."),
    behaviour: opt(shape.oneOf("fixed", "scene", "turn"), "How its text goes from turn to turn; absent as for `line`."),
    edited: opt(shape.literal(true), "He changed it on the Prompt page; a new mapping keeps it."),
    text: T,
    length: N,
    at: shape.list(sliceAt),
    found: opt(shape.oneOf("signature", "block", "place"), "How it was found: by a signature of its text, by the chat application's block name, or by its place among its neighbours."),
    breakdown: opt(shape.oneOf("confirmed", "corrected"), "What the chat application's own breakdown said there: it agreed with the map's finder, or the finder was corrected to it."),
    hint: opt(T, "The breakdown's block the slice was found by."),
  }),
);
type ShownSliceMirrored = Holds<Mutually<Infer<typeof shownSlice>, ShownSlice>>;

const promptClipped = shape.named(
  "PromptClipped",
  "Lumiverse's own clipping inside RPE's window: how many of the window's messages the prompt does not hold, and why (its memory's summary stands for them, its message limit, or the preset's context size; null where it could not be told).",
  shape.object({ count: N, by: nullable(shape.oneOf("memory", "message-limit", "context-size")) }),
);

export const promptShownReply = shape.named(
  "PromptShown",
  "The prompt map of the chat's preset as found in one turn's prompt: its slices, the text no slice claims, the turn's notices and front, whether the prompt's text could be told apart, Lumiverse's clipping, the old engines' blocks the preset still holds, and how many earlier replies Lumiverse sent their thinking back with.",
  shape.object({
    turn: shape.turnId(),
    preset: nullable(presetRef),
    mapped: field(shape.yesNo(), "How the map as it stands now cuts this prompt: the slices are the learned map's; false: the raw layout's, named by the chat application's blocks and by place."),
    playedMapped: field(shape.yesNo(), "How the prompt was known when the turn was played, as recorded then: false for a turn played before the preset had a map, whose notices say it was not mapped yet. It does not change when a map is learned later."),
    complete: field(shape.yesNo(), "The prompt's text could be told apart; false: slices cannot be found in some of it."),
    slices: shape.list(shownSlice),
    unclaimed: shape.list(shape.object({ message: N, start: N, end: N, text: T })),
    notices: shape.list(promptNotice),
    front: promptFront,
    clipped: field(nullable(promptClipped), "Null where the window's messages are all in the prompt."),
    thinkingBack: field(
      shape.whole({ least: 0 }),
      "How many messages of the turn's prompt Lumiverse sent with an earlier reply's thinking beside them (`reasoning_content`), as its Reasoning settings' Keep in history, or the connection's own, keep it. RPE gives none of it to its agents; another connection the chat is switched to is sent it.",
    ),
    old: field(
      shape.list(shape.object({ kind: shape.oneOf("block", "outlet"), name: T, in: T })),
      "The old engines' blocks the preset still holds: a block named `RPEngine · <step>` (its step), or an `{{outlet::lre_…}}` reference left in a block's text (the outlet), each with the block it stands in.",
    ),
  }),
);

export const promptTurnShown = shape.named(
  "PromptTurnShown",
  "One turn's notices and front, as the Prompt page lists them turn by turn: its number on the chat's path (null where it is not on it now), when its request came, and Lumiverse's clipping.",
  shape.object({ turn: shape.turnId(), n: nullable(N), at: N, notices: shape.list(promptNotice), front: promptFront, clipped: nullable(promptClipped) }),
);

export const promptEditAsk = shape.named(
  "PromptEditAsk",
  "One of his edits to the prompt map: rename a marker, merge slices under one, split one where given words begin, correct a line, change a kind.",
  shape.union(
    shape.object({ edit: shape.literal("rename"), marker: T, to: T }),
    shape.object({ edit: shape.literal("merge"), markers: shape.list(T), as: T }),
    shape.object({ edit: shape.literal("split"), marker: T, at: T, second: T }),
    shape.object({ edit: shape.literal("line"), marker: T, line: T }),
    shape.object({ edit: shape.literal("kind"), marker: T, to: sliceKind }),
  ),
);
type PromptEditMirrored = Holds<Mutually<Infer<typeof promptEditAsk>, PromptMapEdit>>;

const reportShown = shape.object({ code: T, values: opt(shape.record(shape.json())) });
const changeShown = shape.named(
  "TurnChange",
  "One change a turn recorded, in its order: the operation and its values, who made it, whether it applied, what it reported, and how exact, how sure and from where it is.",
  shape.object({
    id: N,
    ord: N,
    op: T,
    value: shape.json(),
    by: nullable(T),
    applied: shape.yesNo(),
    reports: shape.list(reportShown),
    source: nullable(source),
    standing: nullable(standing),
    precision: nullable(precision),
    job: field(nullable(T), "The job that recorded it, when a job did."),
  }),
);
/** One change of a turn as its route shows it. */
export type ChangeView = Infer<typeof changeShown>;

const searchHit = shape.object({ ref: T, title: T, snippet: T, how: field(shape.oneOf("words", "meaning"), "How it matched: by the names and words given, or by meaning.") });
const gapCheck = shape.named(
  "GapCheck",
  "A gap check run (plan §10.5): who ran it, on what, by which names and words, each place it searched with what came back there, and where its evidence was saved.",
  shape.object({ id: T, by: agentRef, topic: T, terms: shape.list(T), searched: shape.list(shape.object({ where: T, hits: shape.list(searchHit) })), saved: opt(T) }),
);
type GapMirrored = Holds<Mutually<Infer<typeof gapCheck>, GapCheck>>;
const consentGrant = shape.named(
  "ConsentGrant",
  "Something the lead allowed to be invented (plan §10.5): who allowed it, for whom, how (its own write, or its answer to a sub-agent), what, within what bounds, and the gap check it rests on.",
  shape.object({
    id: T,
    by: agentRef,
    to: opt(agentRef),
    via: shape.union(shape.object({ kind: shape.literal("write"), tool: T, callId: T }), shape.object({ kind: shape.literal("answer"), callId: T })),
    topic: T,
    bounds: opt(T),
    gapCheck: opt(T, "The gap check it rests on; absent when none was cited."),
  }),
);
type ConsentMirrored = Holds<Mutually<Infer<typeof consentGrant>, ConsentGrant>>;

export const turnPicture = shape.named(
  "TurnPicture",
  "One picture kept during a turn: its path in files, the authenticated route serving its bytes, its media type, byte size and pixel size where known, which connection and model drew it, the prompt it asked for, any words the model wrote beside it, who asked for it, whether it went out with the reply, and whether its file is missing.",
  shape.object({
    path: T,
    route: T,
    mimeType: T,
    bytes: N,
    width: opt(N),
    height: opt(N),
    connection: opt(T),
    model: opt(T),
    prompt: opt(T),
    said: opt(T),
    by: opt(agentRef),
    forReply: shape.yesNo(),
    missing: shape.yesNo(),
  }),
);
export const turnLostPicture = shape.named(
  "TurnLostPicture",
  "A picture drawn and paid for during a turn, or recorded kept, that was lost (no `picture_kept` after `picture_drawn`, an unkept report, or a kept file no longer readable).",
  shape.object({
    callId: T,
    connection: T,
    model: T,
    count: N,
    reason: shape.oneOf("not_kept", "unkept", "missing_file"),
    detail: opt(T),
    path: opt(T),
    at: N,
  }),
);
export const turnPictures = shape.named(
  "TurnPictures",
  "Every picture of a turn: those kept (and whether each went with the reply) and any paid-for draw or kept picture that was lost.",
  shape.object({ kept: shape.list(turnPicture), lost: shape.list(turnLostPicture) }),
);
export const toldShown = shape.named(
  "TurnTold",
  "What a turn, or a job he started, was told as it went: each gap check, each consent, each rule that fired with what the agent did next, the attachments each agent was given by name, and each sub-agent's writes the lead dropped, in the order told.",
  shape.object({
    gapChecks: shape.list(shape.object({ check: gapCheck, at: N })),
    consents: shape.list(shape.object({ grant: consentGrant, at: N })),
    rules: shape.list(shape.object({ firing: ruleFiring, at: N })),
    attachments: shape.list(shape.object({ agent: agentRef, refs: shape.json(), purpose: opt(T, "The purpose its start, or the message that went on with it, named (`for`); absent where none was named."), at: N })),
    dropped: shape.list(shape.object({ agent: agentRef, at: N })),
  }),
);
export const jobToldReply = shape.named("JobToldReply", "What a job he started was told as it went.", shape.object({ job: T, told: toldShown }));
export const turnReply = shape.named(
  "TurnReply",
  "One turn, read on from where a page has read to, and each of its runs.",
  shape.object({
    ...rowFields,
    chat: T,
    intent: field(nullable(T), "The lead's intent record as it was written (plan §10.3); null when it wrote none."),
    reply: field(replySoFar, "What its latest run sent to the chat so far."),
    emptyReply: field(
      nullable(T),
      "The message of the empty reply this turn left in the chat, where it ended before a word of its reply went out and that reply still stands there empty (read from Lumiverse now); null for any other turn. It stays unless the setting lumiverse.reply.removeEmpty takes it away.",
    ),
    error: field(nullable(replyError), "Why its reply failed, when it did: its reply's run's, never a Settle now run's (that one is among its runs)."),
    trace: field(shape.list(traceRecord), "Its runs' events as far as the read reaches, in order: of the run asked for (the turn's first when none), those numbered `from` on; and every record of each run that began after it."),
    lore: field(
      shape.object({ activated: shape.list(T), map: shape.list(T) }),
      "The lore of the turn's prompt, by id, as its intake kept it: the entries Lumiverse activated for it (Lumiverse's ids), and the entries its lore map showed the Author (RPE's ids, as the map writes them).",
    ),
    runs: field(shape.list(runShown), "Each of its runs, the first first."),
    prompt: field(nullable(locatedSlices), "Where each slice of the preset's map was in this turn's prompt, with its notices; null where RPH kept none, or no longer keeps it (its folder was pruned)."),
    asked: field(shape.list(requestShown), "What he asked for beside his words that this turn was told and keeps, and what was played as its message."),
    record: field(nullable(shape.record(shape.json())), "The Author's record of the turn as `story_query` shows it, every field; null when it wrote none."),
    found: field(shape.list(T), "The tools its agents reached through `tool_search` and `tool_use`, by name."),
    todos: field(shape.list(shape.object({ agent: T, open: shape.list(T) })), "Each agent's `todo` items still open as its list last stood."),
    changes: field(shape.list(shape.object({ lane: T, changes: shape.list(changeShown) })), "Its changes by lane, each lane's in order."),
    unsettled: field(
      shape.list(
        shape.object({
          change: changeShown,
          lane: T,
          turn: field(nullable(T), "The turn it is of; null for one of his own, or a job's, placed after the turn before the next."),
          about: field(shape.list(T), "The things it is about, by tree ref."),
          why: field(shape.list(shape.oneOf("reported", "not_applied")), "Why it is listed: it carries a report, or did not apply."),
        }),
      ),
      "The Unsettled list: each change of the turn, and each placed after it before the next turn, that carries a report or did not apply.",
    ),
    told: toldShown,
    carried: field(nullable(shape.object({ message: T, swipe: N, record: shape.json() })), "For a turn a migration carried: its message and swipe, and the old engine's record of it as kept; null for any other."),
    card: field(T, "The route of the turn's review card, where each of its changes is reviewed and undone."),
    quests: field(shape.list(shape.object({ id: T, name: T, kind: T })), "The open quests the turn touched: opened, called a stage of, or wrote anything of."),
    threads: field(
      shape.list(shape.object({ id: T, text: nullable(T), state: nullable(T), stakes: nullable(T) })),
      "The threads the turn opened or wrote anything of that stay open, each with its words, its state and its stakes as the story record holds them at the turn.",
    ),
    pictures: field(turnPictures, "Every picture drawn in the turn: those kept (with which went with the reply) and any paid-for draw or kept file that was lost."),
    wholeFiles: opt(shape.list(T), "Definitions from an earlier build kept whole (or keeping a custom system-prompt.md) that ran this turn, people's definitions first."),
    enginePermission: opt(shape.oneOf("auto", "confirm", "never"), "Effective write permission for the engine lane on this chat; when `never`, the Turn page explains why nothing is staged, promised, or delivered."),
    promises: opt(shape.list(shape.object({ ref: T, name: T, kind: T, settled: nullable(T), owed: shape.list(T), delivered: shape.yesNo(), at: opt(N), begun: opt(shape.yesNo()), waitingConfirm: opt(shape.yesNo()), error: opt(T) })), "Promises made by this turn, read directly from the store record."),
  }),
);

export const wholeFileInForceShape = shape.named(
  "WholeFileInForce",
  "One definition from an earlier build still in force for a chat.",
  shape.object({
    name: T,
    path: T,
    level: shape.oneOf("global", "character", "chat"),
    kind: shape.oneOf("whole-file", "kept-body"),
    holdsBack: nullable(T),
  }),
);

export const wholeFilesWaitingReply = shape.named(
  "WholeFilesWaitingReply",
  "Whether a chat's turn is waiting on the user's choice about whole-file definitions from an earlier build.",
  shape.object({
    waiting: shape.yesNo(),
    names: shape.list(T),
    items: shape.list(wholeFileInForceShape),
  }),
);

export const wholeFilesAnswerBody = shape.named(
  "WholeFilesAnswerAsk",
  "The user's answer to the first-message whole-file definition question.",
  shape.object({
    choice: shape.oneOf("bring_up_to_date", "play_as_is"),
  }),
);

export const wholeFilesAnswerReply = shape.named(
  "WholeFilesAnswerReply",
  "Result of answering the first-message whole-file definition question.",
  shape.object({
    answered: shape.yesNo(),
    choice: shape.oneOf("bring_up_to_date", "play_as_is"),
    applied: shape.list(T),
    remaining: shape.list(wholeFileInForceShape),
    openFiles: shape.yesNo(),
  }),
);

export const stopReply = shape.named("StopReply", "True when the turn was running and is being stopped, false when it had already ended.", shape.object({ stopped: shape.yesNo() }));

const folderEntry = shape.named("FolderEntry", "One entry of a turn's folder: its path below the folder, its size (a folder's is what its files hold), and whether it is a folder.", shape.object({ name: T, bytes: N, folder: shape.yesNo() }));
export type TurnFileEntry = Infer<typeof folderEntry>;
const findStopped = shape.named(
  "FindStopped",
  "Why the file host stopped before it had looked everywhere, each way it did with its counts: at the cap on hits with more there, past files too large to search, at lines cut to a length, or out of time.",
  shape.object({
    limit: opt(shape.object({ max: N }), "The hits reached `max`, the host's own cap, and more were there."),
    large: opt(shape.object({ files: N, bytes: N }), "A search passed over `files` files larger than `bytes` bytes."),
    cut: opt(shape.object({ lines: N, chars: N }), "A search cut `lines` of the lines it gave to `chars` characters each."),
    time: opt(shape.object({ ms: N }), "It ran out of the `ms` milliseconds it was given."),
  }),
);
type FindStoppedMirrored = Holds<Exactly<Infer<typeof findStopped>, FindStopped>>;
export const folderReply = shape.named(
  "FolderReply",
  "The whole of a turn's folder, every level down; none for a turn that has no folder. Where the file host stopped short of the whole folder, what it found, and how it stopped.",
  shape.object({ files: shape.list(folderEntry), stopped: opt(findStopped, "How the file host stopped short of the whole folder; absent when it listed it all.") }),
);
export const fileReply = shape.named("FileReply", "One file of a turn's folder, by its path below the folder, as text.", shape.object({ name: T, text: T }));

const rebuiltMessage = shape.named(
  "RebuiltMessage",
  "One message of a rebuilt request as it was sent, with the file of the turn's folder its text points into, as a path in the agents' view (`<turn folder>/briefing.md`); none for text kept inline (the opening, the frame, the run's own conversation).",
  shape.object({ role: T, text: T, block: opt(T, "The block it was placed as; absent for the run's own conversation."), file: opt(T, "The file of the turn's folder its text points into; absent for text kept inline.") }),
);
type RebuiltMessageMirrored = Holds<Exactly<Infer<typeof rebuiltMessage>, RebuiltMessage>>;
export const requestReply = shape.named(
  "RequestReply",
  "One model call's request, by its file below the turn's folder, rebuilt from the pointers the harness kept into the turn's files: every message as it was sent, in order, and each tool declared with the file its words came from. Where what is rebuilt is not what was sent, it says so and shows nothing.",
  shape.object({
    name: T,
    same: field(shape.yesNo(), "What was rebuilt is what was sent, by the hash the file keeps; false where it is not, and nothing is shown."),
    messages: field(shape.list(rebuiltMessage), "Every message as it was sent, in order, each with the file its text points into; none where `same` is false."),
    tools: field(shape.list(shape.object({ name: T, file: opt(T, "The file its description came from; absent for a host's own tool.") })), "Each tool declared, in order; none where `same` is false."),
  }),
);

export const settleReply = shape.named("SettleReply", "The newest turn, and the Settle now run begun on it.", shape.object({ turn: shape.turnId(), run: T }));

// ---------------------------------------------------------------- the turn ledger (patch 4.01 §4.1, task 4.56)

const ledgerTurnState = shape.named("LedgerTurnState", "A turn's lifecycle state on its ledger: open until its reply is released, replied while anything is owed, settled when nothing is owed.", shape.oneOf("open", "replied", "settled"));
const ledgerPieceState = shape.named("LedgerPieceState", "Where a piece of work tagged with a turn stands.", shape.oneOf("working", "waiting", "done", "failed", "stopped"));
const beatMode = shape.named("BeatMode", "A beat's fill mark from its first line in the outline window.", shape.oneOf("told", "asked", "campfire", "tabletop", "ruled"));
const agentOperation = shape.named("AgentOperation", "What kind of work a piece ran as.", shape.oneOf("lead", "sub", "task", "writer", "job", "compaction", "save", "judge", "tag-check", "reader", "warm", "stretch"));

const ledgerMessage = shape.named(
  "LedgerMessage",
  "The message that opened a turn and how the host sent it.",
  shape.object({
    text: field(nullable(T), "The player's message text; null where none was present."),
    id: field(nullable(T), "The host's message id once tied; null before."),
    kind: runKind,
    whole: field(shape.yesNo(), "Whether the host asked for the reply whole rather than streamed."),
    speaker: field(nullable(T), "Who sent the message (name or id), as the host tagged it."),
    target: field(nullable(T), "The host message id targeted by a swipe, regenerate, or continue."),
    swipe: field(nullable(N), "The swipe index targeted, where the host named one."),
    workflow: field(nullable(T), "The workflow or depth choice asked alongside the message, if any."),
    feedback: field(nullable(T), "Feedback typed in the host's regenerate dialog, where separated."),
    received: field(N, "When the request reached RPE, in milliseconds since 1970."),
  }),
);

const ledgerBeat = shape.named(
  "LedgerBeat",
  "One beat (or `end`) of a turn's outline, read from the window `turn.outlineWindow` names: its part name, first line as written, beat mark, weighty flag, people keys only, lock/version, hour and spot.",
  shape.object({
    part: T,
    order: N,
    firstLine: T,
    mode: nullable(beatMode),
    weighty: shape.yesNo(),
    people: shape.list(T),
    locked: shape.yesNo(),
    version: N,
    hour: nullable(T),
    spot: nullable(T),
  }),
);

const ledgerOutline = shape.named(
  "LedgerOutline",
  "The turn's outline read from the shared window `turn.outlineWindow` names.",
  shape.object({ window: T, present: shape.yesNo(), locked: shape.yesNo(), beats: shape.list(ledgerBeat) }),
);

const ledgerPiece = shape.named(
  "LedgerPiece",
  "One piece of work tagged with a turn: whose, woken by whom, state, who waits on it, deduplicated calls/tokens/spend/estimates, and time. Never carries trace records.",
  shape.object({
    id: T,
    run: T,
    agent: T,
    definition: T,
    key: nullable(T),
    plays: nullable(T),
    operation: nullable(agentOperation),
    purpose: nullable(T),
    job: nullable(T),
    owed: shape.yesNo(),
    wokenBy: nullable(T),
    window: nullable(T),
    state: ledgerPieceState,
    waitingOn: shape.list(T),
    waitedOnBy: shape.list(T),
    usage,
    cutShort: N,
    started: N,
    ended: nullable(N),
    ms: N,
    error: nullable(T),
  }),
);

const ledgerSpeech = shape.named(
  "LedgerSpeech",
  "Words said between sessions (or into a shared window) during a turn.",
  shape.object({ from: T, to: T, window: shape.yesNo(), text: T, wait: shape.yesNo(), wake: shape.yesNo(), at: N, run: T }),
);

const ledgerReplyPart = shape.named(
  "LedgerReplyPart",
  "One part of a turn's reply: who wrote it, which beats it tells, when it went out, its length, the words its writer ended with, and what was played for the user's character.",
  shape.object({ part: T, order: N, by: nullable(agentRef), beats: shape.list(T), releasedAt: nullable(N), length: N, writerWords: nullable(T), playedForUser: nullable(T) }),
);

const ledgerHour = shape.named("LedgerHour", "A beat's hour read from `turn.hoursWindow` or recorded on the ledger.", shape.object({ beat: T, hour: T, window: nullable(T) }));
const ledgerSpot = shape.named("LedgerSpot", "A beat's or table's spot recorded on the ledger.", shape.object({ kind: shape.oneOf("beat", "table"), key: T, spot: T, beat: nullable(T) }));

const ledgerOwedClosure = shape.named(
  "LedgerOwedClosure",
  "The piece that closed an owed item, with the turn that piece belongs to.",
  shape.object({ piece: T, run: T, agent: T, turn: T, at: N }),
);

const ledgerOwedItem = shape.named(
  "LedgerOwedItem",
  "One item owed after a reply goes out, resolved against the chat's current path: an item closed by a turn that later leaves the path becomes open again.",
  shape.object({ item: T, lane: T, person: nullable(T), status: shape.oneOf("open", "begun", "closed"), closedBy: nullable(ledgerOwedClosure) }),
);

const ledgerPromise = shape.named(
  "LedgerPromise",
  "A Promise made by a turn, read directly from the store record and held nowhere in the ledger.",
  shape.object({
    ref: T,
    name: T,
    kind: T,
    settled: nullable(T),
    owed: shape.list(T),
    delivered: shape.yesNo(),
    at: opt(N),
    begun: opt(shape.yesNo()),
    waitingConfirm: opt(shape.yesNo()),
    error: opt(T),
  }),
);

const ledgerTrialDraw = shape.named(
  "LedgerTrialDraw",
  "One draw or chance outcome recorded inside a turn's trial, kept on the ledger whether the trial was kept or dropped.",
  shape.object({ op: T, what: T, result: T, at: opt(T) }),
);

const ledgerTrial = shape.named(
  "LedgerTrial",
  "One named trial opened during a turn, with its owner, status (open, kept, or dropped), starting hour, purpose, whether it belongs to a table, and what it drew.",
  shape.object({
    name: T,
    who: T,
    status: shape.oneOf("open", "kept", "dropped"),
    at: nullable(T),
    for: nullable(T),
    table: shape.yesNo(),
    draws: shape.list(ledgerTrialDraw),
  }),
);

const ledgerImprovised = shape.named(
  "LedgerImprovised",
  "One improvised change recorded during a turn, with who made it, what stood near, its box, its kind, and its review status (4.67).",
  shape.object({
    id: N,
    op: T,
    lane: T,
    what: T,
    who: T,
    near: nullable(T),
    box: nullable(T),
    kind: opt(nullable(shape.oneOf("detail", "things", "past", "lore", "commitments", "facts"))),
    status: opt(shape.oneOf("open", "accepted", "mended", "struck")),
  }),
);

const ledgerSaidToPerson = shape.named(
  "LedgerSaidToPerson",
  "One line said by a lane to a person during a turn.",
  shape.object({ personKey: T, personName: T, characterId: opt(T), fromKey: T, fromName: T, text: T, at: N }),
);

const ledgerObjection = shape.named(
  "LedgerObjection",
  "A person's objection to what was settled for them (`cast.objections`, task 4.73 (d)).",
  shape.object({
    id: opt(T),
    who: T,
    characterId: opt(T),
    words: T,
    status: opt(shape.oneOf("open", "kept", "revised")),
    mode: opt(shape.oneOf("kept", "ask", "revise")),
  }),
);

export const objectionActionAsk = shape.named(
  "ObjectionActionAsk",
  "The player's decision on a person's objection when `cast.objections` is `ask`: keep it as theirs (`keep`) or have that part written again (`revise`).",
  shape.object({ action: shape.oneOf("keep", "revise") }),
);

export const objectionActionReply = shape.named(
  "ObjectionActionReply",
  "The settled state of a person's objection after the player's decision.",
  shape.object({ id: T, who: T, words: T, status: shape.oneOf("open", "kept", "revised") }),
);

export const understudySeenReply = shape.named(
  "UnderstudySeenReply",
  "Confirms the chat's first-turn understudy notice has been dismissed.",
  shape.object({ seen: shape.yesNo() }),
);

const ledgerLandedOtherwise = shape.named(
  "LedgerLandedOtherwise",
  "What a person was told had landed otherwise than they played it (seam for 4.72).",
  shape.object({ who: T, characterId: opt(T), what: T }),
);

const ledgerOverwrittenLater = shape.named(
  "LedgerOverwrittenLater",
  "A write that replaced a value a later turn had set (seam for 4.72).",
  shape.object({ who: T, turn: T, what: T }),
);

const ledgerFault = shape.named(
  "LedgerFault",
  "One engine fault line recorded via `friction` (`4.01-means.md` §4.11, task 4.70 (c)).",
  shape.object({ id: opt(T), surface: T, needed: T, instead: opt(T), doneInPlace: T, by: T, at: opt(N) }),
);

export const strikeFaultReply = shape.named(
  "StrikeFaultReply",
  "Result of striking one engine fault line from a turn's ledger.",
  shape.object({ struck: shape.yesNo(), fault: T }),
);

const ledgerNameEntry = shape.named(
  "LedgerNameEntry",
  "Pre-resolved display name and optional Cast sheet link for a session or agent key appearing on the ledger.",
  shape.object({ displayName: T, characterId: opt(T), isUnderstudy: opt(shape.yesNo()) }),
);

export const turnLedgerReply = shape.named(
  "TurnLedgerReply",
  "One turn's structured ledger alone, with no trace embedded (each piece's trace is read on demand by the piece): message, outline, pieces, deduplicated usage, inter-session speech, lane-to-person speech, reply parts, hours, spots, owed items, promises read from the record, named trials, improvised items, and seams for 4.70/4.72/4.73.",
  shape.object({
    turn: shape.turnId(),
    chat: T,
    state: ledgerTurnState,
    active: opt(shape.yesNo(), "Whether any piece or standing stretch belonging to this turn is still active (working or waiting)."),
    releasedAt: nullable(N),
    wholeFiles: shape.list(T),
    engineOff: shape.yesNo(),
    message: ledgerMessage,
    outline: ledgerOutline,
    pieces: shape.list(ledgerPiece),
    usage,
    said: shape.list(ledgerSpeech),
    saidToPeople: shape.list(ledgerSaidToPerson),
    parts: shape.list(ledgerReplyPart),
    hours: shape.list(ledgerHour),
    spots: shape.list(ledgerSpot),
    owed: shape.list(ledgerOwedItem),
    objections: shape.list(ledgerObjection),
    promises: shape.list(ledgerPromise),
    trials: shape.list(ledgerTrial),
    improvised: shape.list(ledgerImprovised),
    landedOtherwise: shape.list(ledgerLandedOtherwise),
    overwrittenLater: shape.list(ledgerOverwrittenLater),
    faults: shape.list(ledgerFault),
    names: shape.record(ledgerNameEntry),
    enginePermission: opt(shape.oneOf("auto", "confirm", "never")),
  }),
);
type TurnLedgerMirrored = Holds<Mutually<Infer<typeof turnLedgerReply>, TurnLedger>>;

export const pieceTraceReply = shape.named(
  "PieceTraceReply",
  "One piece's trace records alone, read on demand by piece id.",
  shape.object({
    piece: T,
    run: T,
    agent: T,
    trace: shape.list(traceRecord),
    total: opt(N, "Total trace records for this piece before tail slicing (present when `tail` is requested)."),
    truncated: opt(shape.yesNo(), "True when `tail` omitted earlier records of this piece."),
  }),
);

// ---------------------------------------------------------------- going on with a stopped turn (`resume.ts`, `TurnLane.goOn`)

const haltCause = shape.named("HaltCause", "Why a turn's run ended without finishing its work: a failure after its tries (a provider's refusal among them), a stop, one of the turn's limits, a restart that cut it off.", shape.oneOf("failed", "stopped", "limit", "restart"));
type HaltCauseMirrored = Holds<Exactly<Infer<typeof haltCause>, HaltCause>>;
export const resumePoint = shape.named("ResumePoint", "A whole answer of the lead's in the work, a point the work can go back to: its call (the lead's whole answers counted from 1), when it ended, and the tools it called.", shape.object({ call: N, at: N, tools: shape.list(T) }));
type PointMirrored = Holds<Exactly<Infer<typeof resumePoint>, ResumePoint>>;

export const haltedShown = shape.named(
  "HaltedTurn",
  "A turn that stopped before it finished and whose work can be gone on with, as RPH keeps it: the turn, the message its reply went to (null where Lumiverse kept none), why it stopped, the error as it was given (for a refusal, broke.failure is refused, detail the provider's words), the limit it reached, when, the lead's calls in the work, what all its runs spent and their time, the reply shown before it stopped, its lead's definition, connection, model and effort, its points, whether its work is whole (false: rebuilt without the lead's thinking), and the Assistant's job that tried it first.",
  shape.object({
    turn: T,
    message: nullable(T),
    cause: haltCause,
    error: opt(replyError),
    limit: opt(limitHit),
    at: N,
    calls: N,
    usage,
    ms: N,
    shown: T,
    lead: shape.object({ definition: T, connection: T, model: T, effort: opt(effort) }),
    points: shape.list(resumePoint),
    whole: shape.yesNo(),
    parked: shape.yesNo(),
    tried: nullable(T),
  }),
);
export type HaltedShown = Infer<typeof haltedShown>;

export const haltedReply = shape.named("HaltedReply", "The chat's turns that stopped before they finished and can be gone on with, the newest first; one where the route names it.", shape.object({ halted: shape.list(haltedShown) }));

const turnMore = shape.named("TurnMore", "More of the turn's own limits for the run that goes on, added to what they are: model calls, tokens sent, tokens written, rounds of tool calls, seconds.", shape.object({ calls: opt(shape.whole({ least: 1 })), tokensIn: opt(shape.whole({ least: 1 })), tokensOut: opt(shape.whole({ least: 1 })), toolRounds: opt(shape.whole({ least: 1 })), seconds: opt(shape.whole({ least: 1 })) }));
type MoreMirrored = Holds<Exactly<Infer<typeof turnMore>, TurnMore>>;

export const goOnAsk = shape.named(
  "GoOnAsk",
  "How a stopped turn goes on, each left out as it stood: the connection (by its name or id) and the model and effort of the lead's calls from here on, a point's call to go back to (what tools wrote after it stands), more of the turn's limits, and optional words to steer the Author when it resumes.",
  shape.object({ connection: opt(shape.text({ blank: false })), model: opt(shape.text({ blank: false })), effort: opt(effort), from: opt(shape.whole({ least: 1 })), more: opt(turnMore), say: opt(T) }),
);

export const goOnReply = shape.named(
  "GoOnReply",
  "What a press to go on with a stopped turn did: the generation Lumiverse began for it, how the reply was asked for (continue the message that holds what went out, regenerate it, or a reply after the player's message) and whether the reply shown is kept and written after (keep) or written whole again (drop); or why nothing began: nothing of the turn can be gone on with, it left the chat's path, a run of the chat goes on, a press of the chat waits already, no such point, or Lumiverse would not begin the reply (with its words).",
  shape.union(
    shape.object({ started: shape.object({ generation: T, as: shape.oneOf("continue", "regenerate", "new"), shown: shape.oneOf("keep", "drop") }) }),
    shape.object({ refused: shape.oneOf("none", "left", "running", "asked") }),
    shape.object({ refused: shape.literal("point"), call: N }),
    shape.object({ refused: shape.literal("not-started"), words: T }),
  ),
);
type GoOnMirrored = Holds<Mutually<Infer<typeof goOnReply>, GoOnAnswer>>;

export const letGoReply = shape.named("LetGoReply", "Whether the turn was kept to go on with and is let go now: an attempt that saved nothing is dropped with its changes, and one whose reply went out in part keeps that reply.", shape.object({ let: shape.yesNo() }));

// ---------------------------------------------------------------- the next-message gate (patch 4.01 §4.6, task 4.58 (d))

export const nextMessagePendingShown = shape.named(
  "NextMessagePendingShown",
  "A chat's pending next-message gate while an earlier turn's owed work is still being recorded.",
  shape.object({
    id: field(T, "The gate's identifier."),
    state: field(shape.oneOf("asking", "waiting"), "Whether the gate is asking the player or holding the message until owed work finishes."),
    owed: field(shape.list(T), "What is still owed, by lane."),
    behind: field(N, "How many unrecorded replies the record is behind."),
    turns: field(shape.list(shape.turnId()), "Turns with active owed work."),
    askedAt: field(N, "When the gate opened, in milliseconds since 1970."),
  }),
);

export const nextMessageReply = shape.named(
  "NextMessageReply",
  "The chat's current next-message gate, or null when no message is waiting on owed work.",
  shape.object({ pending: nullable(nextMessagePendingShown) }),
);

export const nextMessageAnswerAsk = shape.named(
  "NextMessageAnswerAsk",
  "The player's answer to the next-message chip: wait for owed work to finish, or go on now (stopping active owed pieces at their next request), optionally saving the choice as turn.onNextMessage.",
  shape.object({
    choice: field(shape.oneOf("wait", "go on"), "Whether to wait until owed work finishes or go on now."),
    remember: opt(shape.yesNo(), "When true, writes turn.onNextMessage at the chat level so this choice runs every time."),
  }),
);

export const nextMessageAnswerReply = shape.named(
  "NextMessageAnswerReply",
  "Whether the answer reached a waiting next-message gate.",
  shape.object({
    answered: shape.yesNo(),
    state: shape.oneOf("answered", "none"),
  }),
);

// ---------------------------------------------------------------- improvised item actions (task 4.67 (e), §5.1–§5.2)

export const improvisedActionAsk = shape.named(
  "ImprovisedActionAsk",
  "The player's action on an improvised item: accept (clear the improvised mark), mend (update its fields and accept), or strike (remove/drop it from state).",
  shape.object({
    action: field(shape.oneOf("accept", "mend", "strike"), "Which action to take on the improvised item."),
    name: opt(T, "Mended name (for an entity, place, or quest)."),
    description: opt(T, "Mended description (for an entity or place)."),
    text: opt(T, "Mended text or single-field replacement (from the chat chip or Turn page)."),
    value: opt(T, "Mended value (for a world fact)."),
    fields: opt(shape.record(shape.json()), "Additional mended fields to apply to the item."),
  }),
);

export const improvisedActionReply = shape.named(
  "ImprovisedActionReply",
  "Outcome of Accept, Mend, or Strike on an improvised item.",
  shape.object({
    id: N,
    action: shape.oneOf("accept", "mend", "strike"),
    status: shape.oneOf("accepted", "mended", "struck"),
    what: T,
  }),
);

// ---------------------------------------------------------------- the world (the store's tree, plan §6.4, §6.6)

const levelKind = shape.named("LevelKind", "What a level of the world's tree is: the world, a place, an entity, or one of the two levels the tree adds (the groups, and what is elsewhere).", shape.oneOf("world", "place", "entity", "groups", "elsewhere"));
const levelMark = shape.named(
  "LevelMark",
  "The change that last wrote a value: its turn, by id and by its number on the chat's path, and how exact, how sure and from where.",
  shape.object({ turn: shape.turnId(), n: N, precision: nullable(precision), standing: nullable(standing), source: nullable(source) }),
);
const levelValue = shape.named(
  "LevelValue",
  "One value of a level: its key, its value as text (null: none), where it comes from when it is not the level's own (a game system that keeps it, or the level above that sets it), and the change that last wrote it.",
  shape.object({ key: T, value: nullable(T), from: opt(shape.object({ system: opt(T), ref: opt(T), name: opt(T) })), mark: opt(levelMark) }),
);
const levelReflection = shape.named(
  "LevelReflection",
  "What is beneath a level, made from recorded values.",
  shape.object({
    people: N,
    things: N,
    places: N,
    groups: N,
    records: N,
    notable: shape.list(T),
    open: N,
    due: field(
      nullable(shape.object({ n: nullable(N), after: N, kind: T })),
      "What falls due beneath it in the time ahead: how many (null: more than one, uncounted), the minutes until the soonest, and its kind; null when nothing does, or the reading passed no due source.",
    ),
    changed: field(nullable(N), "The number of the last turn that changed something there."),
    note: field(nullable(T), "An agent's own line on the level."),
  }),
);
const levelFact = shape.named(
  "LevelFact",
  "A plain statement recorded about a level, with how exact and how sure it is and where it came from; never merged into the level's values.",
  shape.object({ id: T, about: T, key: T, value: T, precision: nullable(precision), standing: nullable(standing), source: nullable(source), by: nullable(T), turn: shape.turnId(), n: N, replacedBy: opt(T), replacedAt: opt(N) }),
);
const levelNode = shape.named(
  "LevelNode",
  "A level of the world's tree as the world route shows it.",
  shape.object({
    ref: T,
    kind: levelKind,
    name: field(nullable(T), "Its name in the data; null for the groups and for what is elsewhere."),
    what: field(nullable(T), "An entity's kind, by its label; null for any other level."),
    reflection: levelReflection,
    values: shape.list(levelValue),
    facts: shape.list(levelFact),
    children: shape.list(T),
    parent: nullable(T),
    promise: opt(shape.object({ for: nullable(T), settled: shape.list(T), owed: shape.list(T), turn: shape.turnId(), n: N })),
    away: opt(T, "Where an entity is gone to another reality the chat holds, having travelled there from the one the tree is of: that reality's name. Left out where it is not away."),
  }),
);
// The store's node is made of intersections (`Mark` is `Touched` and more), which `Exactly` tells from the flat object the declaration makes.
// `away` is the route's, beside the store's node.
type NodeMirrored = Holds<Mutually<Omit<Infer<typeof levelNode>, "away">, NodeView>>;

export const worldReply = shape.named("WorldReply", "The level asked for, then each level below it to the depth asked for, at the chat's head or as it stood at a turn.", shape.object({ at: T, nodes: shape.list(levelNode) }));

/** Which values each level carries: none, its own (with what game systems keep), or all (with what it inherits). */
export const valuesShown = shape.oneOf("none", "own", "all");
type ValuesMirrored = Holds<Exactly<Infer<typeof valuesShown>, ValuesShown>>;

/** The checks above hold, and are read by no one. */
export type Mirrors = [RunKindMirrored, RunStateMirrored, RequestMirrored, NodeMirrored, ValuesMirrored, LocatedMirrored, GapMirrored, ConsentMirrored, TurnLedgerMirrored];
