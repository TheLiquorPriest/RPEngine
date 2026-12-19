// The Sessions page's routes (plan §11, §4.4 "sessions"): a chat's sessions, a page at a time; one session with what its next turn
// would carry and its compactions; the Author's scene closed by him, and that taken back; a compaction asked for, and one undone; and
// the session measurement's reports (§11: the script that plays one scene in each carry mode and counts what each costs and buys),
// which the test-bed script sends and the page shows beside the mode in force. A report is kept whole as it came, and every one is kept.
// Every route is a page's: it answers only for the user this RPE belongs to.
//
// Closing a scene is his change (§6.3 l.632, §10.10): the close is written in the story record as his own, placed after the chat's
// newest turn, and then RPH is told with that turn (`sessions.close` by the user), so the turn's Undo, a swipe or a delete of that
// turn takes the closing back. Nothing is closed while a turn of the chat runs, since that turn reads the record the close changes.

import type { Log } from "rp-harness/contracts";
import type { Carry, CompactionView, SessionView } from "../app/host-contracts";
import { type Exactly, type Holds, type Infer, route, RouteError, seatUnkept, shape } from "../app";
import type { WriteQueue } from "../app/database";
import { portTexts, readConfig } from "../app/config-read";
import { harnessSettings } from "../app/setting-list";
import { pgTextArray } from "../store/pg-sql";
import { SETTINGS as RPH_SETTINGS } from "rp-harness/helpers";
import { closeOpenScene } from "../story";
import type { UserStore } from "../store";
import { effectiveLastTidyAt, listStandingSessions, previewHousekeeping, resolveStandingSession, runHousekeeping, tidyOneSession } from "./housekeeping";
import type { Turns } from "./lane";
import { ChatSessionNamer } from "./session-names";
import { globalConfig } from "./settings";

const T = shape.text();
const N = shape.number();
const opt = shape.optional;
const nullable = shape.nullable;

/** A session's fields as RPH gives them (`SessionView`); the page's `SessionShown` adds the scene a scene's session was opened for. */
const sessionFields = {
  id: T,
  user: T,
  chat: T,
  kind: shape.oneOf("scene", "agent", "job", "talk", "standing"),
  key: opt(T, "For a standing session: its key (character:c-12, gm)."),
  parent: opt(shape.union(shape.object({ session: opt(T), turn: opt(T), agent: T, call: T }), shape.object({ owner: shape.literal(true) }))),
  agent: opt(T),
  offPath: opt(shape.literal(true)),
  state: shape.oneOf("open", "closed"),
  opened: N,
  closedBy: opt(T),
  by: opt(shape.literal("user")),
  closedAt: opt(N),
  closedHow: opt(shape.oneOf("user", "turn", "host", "run", "job")),
  from: opt(shape.object({ chat: T, session: T, turn: T })),
  live: opt(shape.literal(true)),
  unkept: opt(seatUnkept),
  turns: N,
  compactAsked: opt(shape.literal(true)),
  held: opt(shape.object({ hook: T, reason: T })),
  hooked: opt(T),
};
const sessionBase = shape.object(sessionFields);
type SessionMirrored = Holds<Exactly<Infer<typeof sessionBase>, SessionView>>;

const sessionShown = shape.named(
  "SessionShown",
  "A session as the Sessions page shows it: a scene's, a sub-agent's run, a job's run, a talk thread, or a standing session of the chat (its root, keyed by what it plays); open or closed, the turn that closed it (for his own close, the chat's newest turn when he closed it), when it was closed and what closed it (you, a turn's scene change, RPE's own close, the end of its run or of its job), a compaction asked for that waits for its next turn, and, for a scene's, the id of the story record's scene it was opened for.",
  shape.object({
    ...sessionFields,
    scene: opt(T),
    displayName: opt(T, "Human-readable name for a standing session: the played person's name, Your character's understudy, or the lane's canonical name."),
    characterId: opt(T, "Cast character id for linking to the person's sheet."),
    isUnderstudy: opt(shape.yesNo(), "True when this session plays the user's own character."),
  }),
);

const heldWindowItemShown = shape.named(
  "HeldWindowItemShown",
  "One item held in a standing session's window, with its name, kind, description, token size, and state.",
  shape.object({
    name: T,
    kind: T,
    what: T,
    tokens: N,
    state: shape.oneOf("carried", "let_go", "at_hand"),
    line: opt(N),
    note: opt(T),
  }),
);

const standingRoleShape = shape.oneOf("person", "head", "author");

const standingSessionSummary = shape.named(
  "StandingSessionSummary",
  "One standing session of a chat for the Sessions page: human display name, sheet link, current activity, token size, tell threshold, largest items, and last tidy time.",
  shape.object({
    key: T,
    session: T,
    definition: T,
    plays: opt(T),
    displayName: T,
    characterId: opt(T),
    isUnderstudy: opt(shape.yesNo()),
    role: standingRoleShape,
    state: shape.oneOf("idle", "working", "waiting", "listening", "paused"),
    atWork: shape.yesNo(),
    doing: nullable(T),
    tokens: N,
    tellTokens: nullable(N),
    largest: shape.list(shape.object({ name: T, kind: T, what: T, tokens: N, state: shape.oneOf("carried", "let_go", "at_hand") })),
    lastTidyAt: nullable(N),
    stretches: N,
    waiting: shape.object({ words: N, payloads: N }),
  }),
);

const standingSessionsReply = shape.named(
  "StandingSessionsReply",
  "The chat's standing sessions ordered people first, then heads, the Author last.",
  shape.object({ sessions: shape.list(standingSessionSummary) }),
);

const standingHoldingReply = shape.named(
  "StandingHoldingReply",
  "What one standing session currently holds in its window, largest first.",
  shape.object({
    key: T,
    displayName: T,
    characterId: opt(T),
    isUnderstudy: opt(shape.yesNo()),
    tokens: N,
    count: N,
    tellTokens: opt(N),
    atWork: shape.yesNo(),
    on: opt(T),
    lastTidyAt: opt(N),
    items: shape.list(heldWindowItemShown),
  }),
);

const sessionSayAsk = shape.named("SessionSayAsk", "The user's word to one standing session.", shape.object({ text: shape.text({ blank: false }), wake: opt(shape.yesNo()), urgent: opt(shape.yesNo()) }));
const sessionSayReply = shape.named(
  "SessionSayReply",
  "What became of the user's word to a standing session.",
  shape.object({ key: T, displayName: T, became: nullable(shape.oneOf("at-work", "inbox", "woken", "window")) }),
);

const sessionTidyAsk = shape.named(
  "SessionTidyAsk",
  "Ask a standing session to put itself in order (ask or hand), or preview what it would do.",
  shape.object({ how: opt(shape.oneOf("ask", "hand")), preview: opt(shape.yesNo()) }),
);
const sessionTidyReply = shape.named(
  "SessionTidyReply",
  "Preview or result of putting one standing session in order.",
  shape.object({
    preview: shape.yesNo(),
    how: shape.oneOf("ask", "hand"),
    key: T,
    displayName: T,
    role: standingRoleShape,
    tokens: opt(N),
    tellTokens: opt(nullable(N)),
    largest: opt(shape.list(shape.object({ name: T, what: T, tokens: N }))),
    handItems: opt(shape.list(T)),
    handPieces: opt(shape.list(T)),
    handTokens: opt(N),
    handMode: opt(shape.oneOf("let_go", "handoff", "none")),
    calls: opt(N),
    estimatedTokens: opt(N),
    action: opt(shape.oneOf("let_go", "handoff", "tidy", "none")),
    names: opt(shape.list(T)),
    became: opt(nullable(shape.oneOf("at-work", "inbox", "woken", "window"))),
    purpose: opt(shape.literal("tidy")),
  }),
);

const sessionLetGoAsk = shape.named(
  "SessionLetGoAsk",
  "Let named items of a standing session's window go, or hand off to a fresh window with a note (zero model calls).",
  shape.object({ names: opt(shape.list(T)), handoff: opt(shape.yesNo()), note: opt(T), why: opt(T) }),
);
const sessionLetGoReply = shape.named(
  "SessionLetGoReply",
  "Outcome of letting items go or handing off a standing session's window.",
  shape.object({
    ok: shape.yesNo(),
    key: T,
    displayName: T,
    action: shape.oneOf("let_go", "handoff"),
    names: opt(shape.list(T)),
    kept: opt(shape.list(T)),
    tokens: opt(N),
    why: opt(T),
    name: opt(T),
  }),
);

const sessionPauseAsk = shape.named("SessionPauseAsk", "Pause a standing session, or let it go on (`go: true`).", shape.object({ go: opt(shape.yesNo()) }));
const sessionControlReply = shape.named(
  "SessionControlReply",
  "Outcome of pausing, resuming, or stopping a standing session.",
  shape.object({ key: T, displayName: T, done: shape.yesNo() }),
);

const housekeepingPlanRow = shape.named(
  "HousekeepingPlanRow",
  "What Housekeeping now sees and would do for one standing session.",
  shape.object({
    key: T,
    displayName: T,
    characterId: opt(T),
    isUnderstudy: opt(shape.yesNo()),
    role: standingRoleShape,
    tokens: N,
    tellTokens: nullable(N),
    largest: shape.list(shape.object({ name: T, what: T, tokens: N })),
    handItems: shape.list(T),
    handPieces: shape.list(T),
    handTokens: N,
    handMode: shape.oneOf("let_go", "handoff", "none"),
    askCalls: N,
    askTokens: N,
  }),
);

const housekeepingPreviewReply = shape.named(
  "HousekeepingPreviewReply",
  "Preview of Housekeeping now across every standing session of a chat, ordered people first, then heads, the Author last.",
  shape.object({
    totalSessions: N,
    totalTokens: N,
    afterUpdate: shape.yesNo(),
    askEstimate: shape.object({ calls: N, tokens: N }),
    sessions: shape.list(housekeepingPlanRow),
  }),
);

const housekeepingAsk = shape.named(
  "HousekeepingAsk",
  "Run or preview Housekeeping now for the chat: by hand (default, zero model calls) or by each session (for: tidy).",
  shape.object({ how: opt(shape.oneOf("hand", "ask")), preview: opt(shape.yesNo()) }),
);

const housekeepingResultRow = shape.named(
  "HousekeepingResultRow",
  "Outcome of Housekeeping now for one standing session.",
  shape.object({
    key: T,
    displayName: T,
    role: standingRoleShape,
    action: shape.oneOf("let_go", "handoff", "tidy", "none"),
    names: opt(shape.list(T)),
    tokens: opt(N),
    became: opt(nullable(shape.oneOf("at-work", "inbox", "woken", "window"))),
    purpose: opt(shape.literal("tidy")),
  }),
);

const housekeepingReply = shape.named(
  "HousekeepingReply",
  "Preview or execution result of Housekeeping now for a chat.",
  shape.object({
    how: shape.oneOf("hand", "ask"),
    preview: shape.yesNo(),
    afterUpdate: shape.yesNo(),
    totalSessions: N,
    totalTokens: N,
    askEstimate: opt(shape.object({ calls: N, tokens: N })),
    sessions: opt(shape.list(housekeepingPlanRow)),
    results: opt(shape.list(housekeepingResultRow)),
  }),
);

const compactionShown = shape.named(
  "CompactionShown",
  "A compaction of a session: its summary, the turn whose work it was, what it stands for, why it was made, its size before and after in tokens, and whether it still stands; one he undid is marked.",
  shape.object({
    id: T,
    turn: T,
    summary: T,
    at: N,
    of: shape.oneOf("turns", "run"),
    turns: shape.list(T),
    reason: opt(shape.oneOf("would-not-fit", "background", "refused", "asked", "fold")),
    before: opt(N),
    after: opt(N),
    stands: shape.yesNo(),
    undone: opt(shape.literal(true)),
  }),
);
type CompactionMirrored = Holds<Exactly<Infer<typeof compactionShown>, CompactionView>>;

const carryMode = shape.named("CarryMode", "How much of a scene's earlier turns its next turn carries: what the Author did in them (continuing), its record of each (records), or only the summary the scene opened with (nothing).", shape.oneOf("continuing", "records", "nothing"));
type CarryMirrored = Holds<Exactly<Infer<typeof carryMode>, Carry>>;

const sessionRead = shape.named(
  "SessionRead",
  "One session with what its next turn would carry in the mode asked for (block 3 as it would go; empty where it would carry nothing) and each of its compactions in the order written.",
  shape.object({ session: sessionShown, carry: carryMode, carried: T, compactions: shape.list(compactionShown) }),
);
const sessionClosed = shape.named(
  "SessionClosed",
  "A session he closed: the session as it now stands, the scene of the story record closed with it, and the id of his change that closed the scene, which his Undo takes (both null where the record held no scene open).",
  shape.object({ session: sessionShown, scene: nullable(T), change: nullable(shape.whole({ least: 1 })) }),
);
const reopenAsk = shape.named("SessionReopenAsk", "His Undo of a close: the change the close answered with, taken back, so the scene stands open again with its session.", shape.object({ change: opt(shape.whole({ least: 1 })) }));
const sessionOne = shape.named("SessionOne", "A session as it now stands.", shape.object({ session: sessionShown }));
const uncompactAsk = shape.named("SessionUncompactAsk", "A compaction to undo, by its id.", shape.object({ id: shape.text({ blank: false }) }));
const compactionsReply = shape.named("SessionCompactions", "A session's compactions after one was undone, in the order written.", shape.object({ compactions: shape.list(compactionShown) }));
const sessionTurnRow = shape.named(
  "SessionTurnRow",
  "A turn played in a session: its number on the chat's path (none where it left the path), when RPE received it, and the runs of RPE's that ran in this session on it, oldest first.",
  shape.object({ turn: shape.turnId(), n: nullable(shape.whole({ least: 1 })), at: N, runs: shape.list(T) }),
);

const compactAnswer = shape.named(
  "SessionCompactAnswer",
  "What asking for a compaction came to: the session as it now stands, whether a compaction is now waiting for its next turn (no when the session holds too few turns without a summary), the session's turns, how many of its newest turns a summary never stands for, and the answer in words, which says what is so: that it is asked for, was asked for already, or that there is nothing to compact yet and why.",
  shape.object({ session: sessionShown, asked: shape.yesNo(), turns: shape.whole({ least: 0 }), kept: shape.whole({ least: 0 }), words: T }),
);

/** RPH's `compaction.keepTurns`, the newest turns a summary never stands for: what a compaction that found nothing to fold names. */
const KEEP_TURNS =
  RPH_SETTINGS.find((s) => s.key === "compaction.keepTurns") ??
  (() => {
    throw new Error("rp-harness declares no compaction.keepTurns setting.");
  })();

const measureFigures = shape.named(
  "MeasureFigures",
  "What a stretch of turns cost, as the measurement counts it from RPE's own record of each turn: tokens in, out and cached, the time to the reply's end and to the run's end (ms), and the model calls made.",
  shape.object({ tokensIn: shape.whole({ least: 0 }), tokensOut: shape.whole({ least: 0 }), cached: shape.whole({ least: 0 }), replyMs: shape.whole({ least: 0 }), runMs: shape.whole({ least: 0 }), calls: shape.whole({ least: 0 }) }),
);
const measureTurn = shape.named(
  "MeasureTurn",
  "One turn of the measurement's script as played in a mode: its number in the script, and what it cost.",
  shape.object({ n: shape.whole({ least: 1 }), figures: measureFigures }),
);
const measureDecision = shape.named(
  "MeasureDecision",
  "One decision the script plants in the scene, with the check of whether the scene honoured it: what was planted and in which turn, the question put to the judging connection and the turn it tested, the excerpt of the reply and of the Author's records it judged, whether it found the decision honoured, and the judge's own answer.",
  shape.object({ name: T, planted: shape.whole({ least: 1 }), check: T, tested: shape.whole({ least: 1 }), evidence: T, honoured: shape.yesNo(), answer: T }),
);
const measureRepeat = shape.named(
  "MeasureRepeat",
  "A look-up an agent made again: the tool and its arguments as they were made, the turn that repeated it and the turn that made it first.",
  shape.object({ tool: T, args: T, turn: shape.whole({ least: 1 }), first: shape.whole({ least: 1 }) }),
);
const measureMode = shape.named(
  "MeasureMode",
  "The script played in one carry mode: each turn's figures, their totals and medians, each planted decision with its check, and the look-ups made (calls of read tools) and the ones that repeated an earlier turn's, each named.",
  shape.object({
    mode: carryMode,
    turns: shape.list(measureTurn),
    totals: measureFigures,
    medians: measureFigures,
    decisions: shape.list(measureDecision),
    lookups: shape.object({ total: shape.whole({ least: 0 }), repeated: shape.list(measureRepeat) }),
  }),
);
const measurementReport = shape.named(
  "MeasurementReport",
  "A run of the session measurement: when it ran, the Author's connection and model, the judging connection and model, the script's hash, the three carry modes as played, and the recommendation of whoever ran it (blank until they write it; a report with none is kept and the page marks it as waiting for one).",
  shape.object({
    ran: shape.whole({ least: 0 }),
    connection: T,
    model: T,
    judge: shape.object({ connection: T, model: T }),
    script: T,
    modes: shape.list(measureMode),
    recommendation: T,
  }),
);
const measurementKept = shape.named("MeasurementKept", "A report kept: the id RPE gave it and when it received it (ms).", shape.object({ id: T, at: shape.whole({ least: 0 }) }));
const measurementRow = shape.named(
  "MeasurementRow",
  "A kept report in the list: its id, when RPE received it, when it ran, the connection and model it ran on, the judging connection, and whether its recommendation is written.",
  shape.object({ id: T, at: shape.whole({ least: 0 }), ran: shape.whole({ least: 0 }), connection: T, model: T, judge: T, recommended: shape.yesNo() }),
);
const measurementRead = shape.named("MeasurementRead", "A kept report whole, as it was sent, with its id and when RPE received it.", shape.object({ id: T, at: shape.whole({ least: 0 }), report: measurementReport }));

export const SESSIONS_PATH = "/api/v1/chats/:chat/sessions";
export const SESSION_PATH = "/api/v1/chats/:chat/sessions/:session";
export const MEASUREMENTS_PATH = "/api/v1/sessions/measurements";
export const MEASUREMENT_PATH = "/api/v1/sessions/measurements/:id";

export interface SessionRoutesDeps {
  turns: Turns;
  /** The application's write queue: his close of a scene is written through it. */
  writes: WriteQueue;
  /** The files folder and the log, for the page size the Sessions page's lists take (`sessions.page`, RPH's setting). */
  files: string;
  log: Log;
}

/** The turn the chat's path ends at, the one his close hangs after; null where the chat has played none. */
async function newestTurn(s: UserStore, chat: string): Promise<string | null> {
  const row = await s.chat(chat);
  if (row === null || row.head === null) return null;
  return (await s.path(chat)).findLast((e) => e.node === row.head)?.turn ?? null;
}

/**
 * What the Sessions page's routes do to a chat's sessions, as functions, for the parts of RPE that list, read, close, reopen and compact
 * them as the page does (the Assistant's tools): each does what the route did, in the same words of refusal, and the routes call them.
 */
export function sessionOps(deps: SessionRoutesDeps) {
  const { turns, writes } = deps;
  const sessions = turns.harness.sessions;
  /** The session the path names, one of the chat's; a chat RPE does not hold reads as an untouched one, with no session. */
  const found = async (user: string, chat: string, id: string): Promise<SessionView> => {
    const view = await sessions.get({ user, chat, session: id });
    if (view === undefined || view.chat !== chat) throw new RouteError(404, `Chat ${chat} has no session ${id}.`);
    return view;
  };
  /** What RPH refuses of a call (a session it cannot close or open again) is a conflict with where the session stands, in its own words. */
  const asked = async <T>(call: () => Promise<T>): Promise<T> => {
    try {
      return await call();
    } catch (error) {
      throw new RouteError(409, error instanceof Error ? error.message : String(error));
    }
  };
  /** A session as the page shows it: RPH's view (for a closed one, what closed it and when, as RPH says), for a scene's session the id of the scene it was opened for, and for a standing session its human display name and sheet link. */
  const shown = async (user: string, view: SessionView, namer?: ChatSessionNamer): Promise<Infer<typeof sessionShown>> => {
    const scene = view.kind === "scene" ? (await turns.store.user(user).session(view.id))?.scene : undefined;
    const standingName = view.kind === "standing" ? (namer ?? (await ChatSessionNamer.createOffThread(turns.store, user, view.chat))).resolve({ key: view.key ?? null, definition: view.agent ?? null }) : undefined;
    return {
      ...view,
      ...(scene === undefined || scene === "" ? {} : { scene }),
      ...(standingName === undefined
        ? {}
        : {
            displayName: standingName.displayName,
            ...(standingName.characterId !== undefined ? { characterId: standingName.characterId } : {}),
            ...(standingName.isUnderstudy === true ? { isUnderstudy: true } : {}),
          }),
    };
  };
  /** The page size the turns of a session are listed in: RPH's `sessions.page`, at the global level. */
  const pageDef = harnessSettings().find((s) => s.key === "sessions.page");
  const pageSize = (): number => (pageDef === undefined ? 50 : Number(globalConfig(deps.files, deps.log).value(pageDef)));

  return {
    found,
    pageSize,
    /** A chat's sessions in the order they were opened, a page at a time. */
    async list(user: string, chat: string, ask: { after?: string | undefined; limit?: number | undefined }) {
      const page = await sessions.list(user, chat, { ...(ask.after === undefined ? {} : { after: ask.after }), ...(ask.limit === undefined ? {} : { limit: ask.limit }) });
      const namer = page.sessions.some((s) => s.kind === "standing") ? await ChatSessionNamer.createOffThread(turns.store, user, chat) : undefined;
      return { items: await Promise.all(page.sessions.map((s) => shown(user, s, namer))), next: page.next ?? null };
    },
    /** Standing sessions of a chat with display names, sheet links, window sizes, largest items, and last tidy times (ordered people -> heads -> Author). */
    async standing(user: string, chat: string) {
      return { sessions: await listStandingSessions(turns, user, chat) };
    },
    /** What one standing session holds in its window, largest first. */
    async holding(user: string, chat: string, sessionRef: string) {
      const { view, resolved } = await resolveStandingSession(turns, user, chat, sessionRef);
      const held = await sessions.holding(user, chat, view.key);
      const lastTidyAt = effectiveLastTidyAt(held);
      return {
        key: view.key,
        displayName: resolved.displayName,
        ...(resolved.characterId !== undefined ? { characterId: resolved.characterId } : {}),
        ...(resolved.isUnderstudy === true ? { isUnderstudy: true } : {}),
        tokens: held?.tokens ?? 0,
        count: held?.count ?? 0,
        ...(held?.tellTokens !== undefined ? { tellTokens: held.tellTokens } : {}),
        atWork: held?.atWork ?? false,
        ...(held?.on !== undefined ? { on: held.on } : {}),
        ...(lastTidyAt !== null ? { lastTidyAt } : {}),
        items: held?.items ?? [],
      };
    },
    /** Says the user's word to one standing session of the chat. */
    async say(user: string, chat: string, sessionRef: string, text: string, options: { wake?: boolean; urgent?: boolean } = {}) {
      const words = text.trim();
      if (words === "") throw new RouteError(400, "Say something to the session: text cannot be empty.");
      const { view, resolved } = await resolveStandingSession(turns, user, chat, sessionRef);
      const became = await turns.harness.live.tell(user, chat, `@${view.key}`, words, { wake: options.wake === true, ...(options.urgent === true ? { urgent: true } : {}) });
      return { key: view.key, displayName: resolved.displayName, became: became === false ? null : became };
    },
    /** Puts one standing session in order (by ask or by hand), or previews what it would do. */
    async tidy(user: string, chat: string, sessionRef: string, options: { how?: "ask" | "hand"; preview?: boolean } = {}) {
      return await tidyOneSession(turns, user, chat, sessionRef, { how: options.how ?? "ask", preview: options.preview === true });
    },
    /** Lets named items of a standing session's window go, or hands it off to a fresh window with a note (zero model calls). */
    async letGo(user: string, chat: string, sessionRef: string, options: { names?: readonly string[]; handoff?: boolean; note?: string; why?: string }) {
      const { view, resolved } = await resolveStandingSession(turns, user, chat, sessionRef);
      if (options.handoff === true) {
        const res = await sessions.handoff(user, chat, view.key, {
          note: options.note ?? "",
          ...(options.why !== undefined && options.why.trim() !== "" ? { why: options.why.trim() } : {}),
        });
        if (!res.ok) return { ok: false, key: view.key, displayName: resolved.displayName, action: "handoff" as const, why: res.why, ...(res.name !== undefined ? { name: res.name } : {}) };
        return { ok: true, key: view.key, displayName: resolved.displayName, action: "handoff" as const, kept: res.kept };
      }
      const names = (options.names ?? []).map((n) => n.trim()).filter((n) => n !== "");
      if (names.length === 0) throw new RouteError(400, "Name at least one held item to let go, or set handoff: true.");
      const res = await sessions.letGo(
        user,
        chat,
        view.key,
        names.map((name) => ({ name, ...(options.note !== undefined && options.note.trim() !== "" ? { note: options.note.trim() } : {}) })),
        options.why !== undefined && options.why.trim() !== "" ? { why: options.why.trim() } : undefined,
      );
      if (!res.ok) return { ok: false, key: view.key, displayName: resolved.displayName, action: "let_go" as const, why: res.why, ...(res.name !== undefined ? { name: res.name } : {}) };
      return { ok: true, key: view.key, displayName: resolved.displayName, action: "let_go" as const, names: res.names, tokens: res.tokens };
    },
    /** Pauses one standing session, or lets it go on (`go: true`). */
    async pauseStanding(user: string, chat: string, sessionRef: string, options: { go?: boolean } = {}) {
      const { view, resolved } = await resolveStandingSession(turns, user, chat, sessionRef);
      const done = options.go === true ? await turns.harness.live.letGoSession(user, chat, view.key) : await turns.harness.live.pauseSession(user, chat, view.key);
      return { key: view.key, displayName: resolved.displayName, done };
    },
    /** Stops one standing session's current piece of work. */
    async stopStanding(user: string, chat: string, sessionRef: string) {
      const { view, resolved } = await resolveStandingSession(turns, user, chat, sessionRef);
      const done = await turns.harness.live.stopSession(user, chat, view.key);
      return { key: view.key, displayName: resolved.displayName, done };
    },
    /** Preview of Housekeeping now for the chat. */
    async housekeepingPreview(user: string, chat: string) {
      return await previewHousekeeping(turns, user, chat);
    },
    /** Runs or previews Housekeeping now for the chat (by hand = zero model calls; by each session = `for: "tidy"`, people -> heads -> Author). */
    async housekeeping(user: string, chat: string, options: { how?: "hand" | "ask"; preview?: boolean } = {}) {
      const how = options.how ?? "hand";
      if (options.preview === true) {
        const p = await previewHousekeeping(turns, user, chat);
        return { how, preview: true as const, ...p };
      }
      return await runHousekeeping(turns, user, chat, how);
    },
    /** One session with what its next turn would carry in the mode asked for (continuing when none is) and each of its compactions. */
    async read(user: string, chat: string, id: string, mode?: Carry) {
      const view = await found(user, chat, id);
      const scope = { user, chat, session: view.id };
      const carry: Carry = mode ?? "continuing";
      const [carried, compactions] = await Promise.all([sessions.carried(scope, carry), sessions.compactions(scope)]);
      return { session: await shown(user, view), carry, carried, compactions };
    },
    /** Closes the Author's open scene as the user's own change, placed after the chat's newest turn: the close is written in the story record, and the scene's session closes with it. */
    async close(user: string, chat: string, id: string) {
      const s = turns.store.user(user);
      const view = await found(user, chat, id);
      if (view.kind !== "scene") throw new RouteError(409, `Session ${view.id} is not a scene's: only a scene is closed by hand.`);
      if (view.state !== "open") throw new RouteError(409, `Session ${view.id} is closed already.`);
      if (turns.runs.chatsGoing().includes(chat)) throw new RouteError(409, `A turn of chat ${chat} is running: close the scene when it has ended.`);
      const turn = await newestTurn(s, chat);
      if (turn === null) throw new RouteError(409, `Chat ${chat} has played no turn, so a close has no turn to hang after.`);
      if ((await s.turn(turn))?.chat !== chat) throw new RouteError(409, `The newest turn on chat ${chat}'s path is another chat's, which a close would change as well: play a turn here first.`);
      const closed = await writes.run(() => closeOpenScene(turns.store, user, chat), "your close of a scene");
      let after: SessionView;
      try {
        after = await asked(() => sessions.close({ user, chat, session: view.id, turn }, { by: "user" }));
      } catch (error) {
        // The session could not be closed: the record's close is taken back, so the two stand together.
        if (closed !== null) await writes.run(() => turns.store.user(user).undo(closed.change, "player"), "taking back your close of a scene");
        throw error;
      }
      return { session: await shown(user, after), scene: closed?.scene ?? null, change: closed?.change ?? null };
    },
    /** The user's Undo of a close: takes back the change the close answered with, so the scene stands open in the story record, and opens the session again. */
    async reopen(user: string, chat: string, id: string, change?: number) {
      const view = await found(user, chat, id);
      if (view.state !== "closed") throw new RouteError(409, `Session ${view.id} is open.`);
      if (turns.runs.chatsGoing().includes(chat)) throw new RouteError(409, `A turn of chat ${chat} is running: take the close back when it has ended.`);
      if (change !== undefined) await writes.run(() => turns.store.user(user).undo(change, "player"), "taking back your close of a scene");
      return { session: await shown(user, await asked(() => sessions.reopen({ user, chat, session: view.id }))) };
    },
    /** Asks for the open session to be compacted: it runs at the session's next turn. Says whether it was asked, and the page's words for it. */
    async compact(user: string, chat: string, id: string) {
      const view = await found(user, chat, id);
      if (view.state !== "open") throw new RouteError(409, `Session ${view.id} is closed: only an open session is compacted.`);
      const scope = { user, chat, session: view.id };
      // RPH marks the session only when it finds turns to summarize (all but the newest `compaction.keepTurns` it holds without a summary); a session it does not mark is told as it is.
      const kept = Number(readConfig(await portTexts(turns.files, scope), deps.log, [KEEP_TURNS]).value(KEEP_TURNS));
      const after = await asked(() => sessions.compact(scope, kept));
      const name = harnessSettings().find((s) => s.key === KEEP_TURNS.key)?.name ?? KEEP_TURNS.key;
      if (after.compactAsked === true) {
        const words = view.compactAsked === true ? "Compaction was asked for already: it runs at the session's next turn." : "Compaction is asked for: it runs at the session's next turn, the Author first given its chance to save what it wants kept.";
        return { session: await shown(user, after), asked: true, already: view.compactAsked === true, turns: after.turns, kept, words };
      }
      const summarized = (await sessions.compactions(scope)).reduce((sum, c) => (c.stands && c.of === "turns" ? sum + c.turns.length : sum), 0);
      const played = `This session has played ${after.turns} ${after.turns === 1 ? "turn" : "turns"}${summarized > 0 ? `, ${summarized} of them under a summary already` : ""}`;
      const words = `There is nothing to compact yet. ${played}, and the newest ${kept} are always kept as they were, so a compaction waits until more than ${kept} of its turns have no summary. You can change that number on the Settings page, under "${name}".`;
      return { session: await shown(user, after), asked: false, already: false, turns: after.turns, kept, words };
    },
    /** Undoes one compaction of a session by its id: from its next turn the turns the summary stood for are carried whole again; answers the session's compactions. */
    async uncompact(user: string, chat: string, id: string, compaction: string) {
      const view = await found(user, chat, id);
      return { compactions: await asked(() => sessions.uncompact({ user, chat, session: view.id }, compaction)) };
    },
    /** The kept reports of the session measurement, newest received first, a page at a time: `after` is the id of the last report of the page before. */
    async measurements(user: string, query: { after?: string | undefined; limit: number }) {
      const anchor = query.after === undefined
        ? null
        : await turns.store.db.get<{ at: number; id: string }>(
            'SELECT at, id FROM measurement WHERE "user" = $1 AND id = $2',
            [user, query.after],
          );
      const fetchLimit = query.limit + 1;
      const rows = anchor !== null
        ? await turns.store.db.all<{ id: string; at: number; ran: number; connection: string; model: string; judge: string; recommendation: string }>(
            `SELECT id, at, (public.rpe_try_jsonb(report)->>'ran')::double precision AS ran, public.rpe_try_jsonb(report)->>'connection' AS connection, public.rpe_try_jsonb(report)->>'model' AS model, public.rpe_try_jsonb(report)#>>'{judge,connection}' AS judge, public.rpe_try_jsonb(report)->>'recommendation' AS recommendation FROM measurement WHERE "user" = $1 AND (at < $2 OR (at = $3 AND id < $4)) ORDER BY at DESC, id DESC LIMIT $5`,
            [user, anchor.at, anchor.at, anchor.id, fetchLimit],
          )
        : await turns.store.db.all<{ id: string; at: number; ran: number; connection: string; model: string; judge: string; recommendation: string }>(
            `SELECT id, at, (public.rpe_try_jsonb(report)->>'ran')::double precision AS ran, public.rpe_try_jsonb(report)->>'connection' AS connection, public.rpe_try_jsonb(report)->>'model' AS model, public.rpe_try_jsonb(report)#>>'{judge,connection}' AS judge, public.rpe_try_jsonb(report)->>'recommendation' AS recommendation FROM measurement WHERE "user" = $1 ORDER BY at DESC, id DESC LIMIT $2`,
            [user, fetchLimit],
          );
      const hasMore = rows.length > query.limit;
      const page = hasMore ? rows.slice(0, query.limit) : rows;
      const items = page.map((r) => ({ id: r.id, at: r.at, ran: Number(r.ran), connection: r.connection, model: r.model, judge: r.judge, recommended: (r.recommendation ?? "").trim() !== "" }));
      return { items, next: hasMore ? (items[items.length - 1]?.id ?? null) : null };
    },
    /** One kept report of the session measurement, whole as it was sent, with when RPE received it. */
    async measurement(user: string, id: string) {
      const row = await turns.store.db.get<{ id: string; at: number; report: string }>('SELECT id, at, report FROM measurement WHERE "user" = $1 AND id = $2', [user, id]);
      if (row === null) throw new RouteError(404, `RPE holds no report ${id} of the session measurement.`);
      return { id: row.id, at: row.at, report: JSON.parse(row.report) as Infer<typeof measurementReport> };
    },
  };
}

export function sessionRoutes(deps: SessionRoutesDeps) {
  const { turns, writes } = deps;
  const ops = sessionOps(deps);
  const { found, pageSize } = ops;

  return [
    route({
      method: "GET",
      path: SESSIONS_PATH,
      access: "page",
      group: "sessions",
      does: "A chat's sessions in the order they were opened, a page at a time: scenes, and the sessions of its sub-agents, jobs and talks, each with where it stands. Listed from the chat's index; no session file is read.",
      reply: shape.page(sessionShown),
      paged: {},
      handle: async ({ user, params, query }) => {
        return await ops.list(user, params.chat, query);
      },
    }),
    route({
      method: "GET",
      path: `${SESSIONS_PATH}/standing`,
      access: "page",
      group: "sessions",
      does: "The chat's standing sessions for the Sessions page: each named by whom it plays (with Cast sheet link) or its lane, what it is doing, its window size against tellTokens, its largest held items, and when it last put itself in order. Ordered people first, then heads, the Author last.",
      reply: standingSessionsReply,
      handle: async ({ user, params }) => await ops.standing(user, params.chat),
    }),
    route({
      method: "GET",
      path: `${SESSIONS_PATH}/standing/:key/holding`,
      access: "page",
      group: "sessions",
      does: "What one standing session currently holds in its window, largest first, for the Sessions page's Let go… press.",
      reply: standingHoldingReply,
      handle: async ({ user, params }) => await ops.holding(user, params.chat, params.key),
    }),
    route({
      method: "POST",
      path: `${SESSIONS_PATH}/standing/:key/say`,
      access: "page",
      group: "sessions",
      does: "Says the user's own word to one standing session of the chat.",
      body: sessionSayAsk,
      reply: sessionSayReply,
      handle: async ({ user, params, body }) => await ops.say(user, params.chat, params.key, body.text, { ...(body.wake === undefined ? {} : { wake: body.wake }), ...(body.urgent === undefined ? {} : { urgent: body.urgent }) }),
    }),
    route({
      method: "POST",
      path: `${SESSIONS_PATH}/standing/:key/tidy`,
      access: "page",
      group: "sessions",
      does: "Asks one standing session to put itself in order (for: tidy), lets its earlier pieces go by hand with zero model calls, or previews what it would do.",
      body: sessionTidyAsk,
      reply: sessionTidyReply,
      handle: async ({ user, params, body }) => await ops.tidy(user, params.chat, params.key, { ...(body.how === undefined ? {} : { how: body.how }), ...(body.preview === undefined ? {} : { preview: body.preview }) }),
    }),
    route({
      method: "POST",
      path: `${SESSIONS_PATH}/standing/:key/let-go`,
      access: "page",
      group: "sessions",
      does: "Lets named items of one standing session's window go, or hands it off to a fresh window with a note, calling no model.",
      body: sessionLetGoAsk,
      reply: sessionLetGoReply,
      handle: async ({ user, params, body }) =>
        await ops.letGo(user, params.chat, params.key, {
          ...(body.names === undefined ? {} : { names: body.names }),
          ...(body.handoff === undefined ? {} : { handoff: body.handoff }),
          ...(body.note === undefined ? {} : { note: body.note }),
          ...(body.why === undefined ? {} : { why: body.why }),
        }),
    }),
    route({
      method: "POST",
      path: `${SESSIONS_PATH}/standing/:key/pause`,
      access: "page",
      group: "sessions",
      does: "Pauses one standing session before its next call, or resumes it when go is true.",
      body: sessionPauseAsk,
      reply: sessionControlReply,
      handle: async ({ user, params, body }) => await ops.pauseStanding(user, params.chat, params.key, { ...(body.go === undefined ? {} : { go: body.go }) }),
    }),
    route({
      method: "POST",
      path: `${SESSIONS_PATH}/standing/:key/stop`,
      access: "page",
      group: "sessions",
      does: "Stops one standing session's current piece of work.",
      reply: sessionControlReply,
      handle: async ({ user, params }) => await ops.stopStanding(user, params.chat, params.key),
    }),
    route({
      method: "GET",
      path: `${SESSIONS_PATH}/housekeeping`,
      access: "page",
      group: "sessions",
      does: "Preview of Housekeeping now for the chat: each session's size, what by-hand would let go, and what by-each-session would call.",
      reply: housekeepingPreviewReply,
      handle: async ({ user, params }) => await ops.housekeepingPreview(user, params.chat),
    }),
    route({
      method: "POST",
      path: `${SESSIONS_PATH}/housekeeping`,
      access: "page",
      group: "sessions",
      does: "Runs or previews Housekeeping now for the chat: by hand (zero model calls) or by each session (for: tidy, ordered people -> heads -> Author).",
      body: housekeepingAsk,
      reply: housekeepingReply,
      handle: async ({ user, params, body }) =>
        await ops.housekeeping(user, params.chat, {
          ...(body.how === undefined ? {} : { how: body.how }),
          ...(body.preview === undefined ? {} : { preview: body.preview }),
        }),
    }),
    route({
      method: "GET",
      path: SESSION_PATH,
      access: "page",
      group: "sessions",
      does: "One session with what its next turn would carry in the mode asked for (continuing when none is) and each of its compactions, whether it still stands or was undone.",
      query: { carry: opt(carryMode, "Which carry mode to show: continuing, records or nothing; continuing when left out.") },
      reply: sessionRead,
      handle: async ({ user, params, query }) => {
        return await ops.read(user, params.chat, params.session, query.carry);
      },
    }),
    route({
      method: "POST",
      path: `${SESSION_PATH}/close`,
      access: "page",
      group: "sessions",
      does: "Closes the Author's open scene as his own change, placed after the chat's newest turn: the close is written in the story record, and the scene's session closes with it, hung after that turn so that its Undo, a swipe or a delete of that turn takes the closing back. Refused while a turn of the chat runs, for a session that is not a scene's, or one closed already.",
      reply: sessionClosed,
      handle: async ({ user, params }) => {
        return await ops.close(user, params.chat, params.session);
      },
    }),
    route({
      method: "POST",
      path: `${SESSION_PATH}/reopen`,
      access: "page",
      group: "sessions",
      does: "His Undo of a close: takes back the change the close answered with, so the scene stands open in the story record, and opens the session again.",
      body: reopenAsk,
      reply: sessionOne,
      handle: async ({ user, params, body }) => {
        return await ops.reopen(user, params.chat, params.session, body.change);
      },
    }),
    route({
      method: "POST",
      path: `${SESSION_PATH}/compact`,
      access: "page",
      group: "sessions",
      does: "Asks for the open session to be compacted: it runs at the session's next turn, the Author first given its chance to save what it wants kept.",
      reply: compactAnswer,
      handle: async ({ user, params }) => {
        const done = await ops.compact(user, params.chat, params.session);
        return { session: done.session, asked: done.asked, turns: done.turns, kept: done.kept, words: done.words };
      },
    }),
    route({
      method: "POST",
      path: `${SESSION_PATH}/uncompact`,
      access: "page",
      group: "sessions",
      does: "Undoes one compaction of a session by its id: from its next turn the turns the summary stood for are carried whole again, until a later compaction; the file keeps both. Answers the session's compactions.",
      body: uncompactAsk,
      reply: compactionsReply,
      handle: async ({ user, params, body }) => {
        return await ops.uncompact(user, params.chat, params.session, body.id);
      },
    }),
    route({
      method: "GET",
      path: `${SESSION_PATH}/turns`,
      access: "page",
      group: "sessions",
      does: "The turns played in a session, newest first, a page at a time: each with its number on the chat's path (none where it left the path), when RPE received it and the runs of RPE's that ran in this session on it.",
      reply: shape.page(sessionTurnRow),
      // The page's size is RPH's `sessions.page`, the global level's; the most the caller may name is ten pages.
      paged: { sizes: () => ({ default: pageSize(), most: pageSize() * 10 }) },
      handle: async ({ user, params, query }) => {
        const s = turns.store.user(user);
        const view = await found(user, params.chat, params.session);
        const anchor = query.after === undefined
          ? null
          : await turns.store.db.get<{ at: number; turn: string }>(
              'SELECT MIN(received) AS at, turn FROM turn_run WHERE "user" = $1 AND chat = $2 AND session = $3 AND turn = $4 GROUP BY turn',
              [user, params.chat, view.id, query.after],
            );
        const fetchLimit = query.limit + 1;
        const pagedTurns = anchor !== null
          ? await turns.store.db.all<{ turn: string; at: number }>(
              'SELECT turn, MIN(received) AS at FROM turn_run WHERE "user" = $1 AND chat = $2 AND session = $3 GROUP BY turn HAVING MIN(received) < $4 OR (MIN(received) = $4 AND turn < $5) ORDER BY at DESC, turn DESC LIMIT $6',
              [user, params.chat, view.id, anchor.at, anchor.turn, fetchLimit],
            )
          : await turns.store.db.all<{ turn: string; at: number }>(
              'SELECT turn, MIN(received) AS at FROM turn_run WHERE "user" = $1 AND chat = $2 AND session = $3 GROUP BY turn ORDER BY at DESC, turn DESC LIMIT $4',
              [user, params.chat, view.id, fetchLimit],
            );
        const hasMore = pagedTurns.length > query.limit;
        const page = hasMore ? pagedTurns.slice(0, query.limit) : pagedTurns;
        const runsByTurn = new Map<string, string[]>();
        if (page.length > 0) {
          const turnIds = page.map((r) => r.turn);
          for (const r of await turns.store.db.all<{ id: string; turn: string }>(
            `SELECT id, turn FROM turn_run WHERE "user" = $1 AND chat = $2 AND session = $3 AND turn = ANY(${pgTextArray("$4")}) ORDER BY received, id`,
            [user, params.chat, view.id, JSON.stringify(turnIds)],
          )) {
            let list = runsByTurn.get(r.turn);
            if (list === undefined) {
              list = [];
              runsByTurn.set(r.turn, list);
            }
            list.push(r.id);
          }
        }
        const onPath = new Map((await s.path(params.chat)).flatMap((e) => (e.turn === null ? [] : [e.turn])).map((turn, i) => [turn, i + 1]));
        const items = page.map((w) => ({ turn: w.turn, n: onPath.get(w.turn) ?? null, at: w.at, runs: runsByTurn.get(w.turn) ?? [] }));
        return { items, next: hasMore ? (items[items.length - 1]?.turn ?? null) : null };
      },
    }),
    route({
      method: "POST",
      path: MEASUREMENTS_PATH,
      access: "page",
      group: "sessions",
      does: "Keeps a report of the session measurement, whole as it was sent: the three carry modes as played (each turn's tokens, time and calls, totals and medians, each planted decision with its check and the judge's answer, the look-ups and the repeated ones), when and on what it ran, and the recommendation of whoever ran it (blank until they write it). Every report is kept; one that does not fit its type is refused. Nothing here changes a setting: the default carry mode changes only when he presses it on the Sessions page.",
      body: measurementReport,
      reply: measurementKept,
      handle: async ({ user, body }) => {
        const id = crypto.randomUUID();
        const at = Date.now();
        await writes.run((tx) => tx.run('INSERT INTO measurement ("user", id, at, report) VALUES ($1, $2, $3, $4)', [user, id, at, JSON.stringify(body)]), "a session measurement's report");
        return { id, at };
      },
    }),
    route({
      method: "GET",
      path: MEASUREMENTS_PATH,
      access: "page",
      group: "sessions",
      does: "The kept reports of the session measurement, newest received first, a page at a time: each with when it ran, the connection and model it ran on, the judging connection and whether its recommendation is written. One report whole is read by its id.",
      reply: shape.page(measurementRow),
      paged: { sizes: () => ({ default: pageSize(), most: pageSize() * 10 }) },
      handle: ({ user, query }) => ops.measurements(user, query),
    }),
    route({
      method: "GET",
      path: MEASUREMENT_PATH,
      access: "page",
      group: "sessions",
      does: "One kept report of the session measurement, whole as it was sent, with when RPE received it.",
      reply: measurementRead,
      handle: ({ user, params }) => ops.measurement(user, params.id),
    }),
  ] as const;
}
