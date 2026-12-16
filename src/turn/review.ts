// The turn's one review card and its undo (plan §6.8, §14 the Turn row; READINGS R-72): what a turn changed, lane by lane, each change
// applied or not with its reports and provenance and its undo (what undoing would record and what would be left), the questions that
// wait for his word under a lane set to Confirm (the card is the question), and, for a turn carried in from the earlier engine, the
// card as it was. The routes read the store's own `reviewCard` and call its `undo`; his word on a question is the approvals port's
// `answer`. Every route is a page's.

import { type Infer, route, RouteError, shape } from "../app";
import { leftLines, playAnswers } from "../play/service";
import { JoinedTurnError, LANES, type Report, type UserStore } from "../store";
import { RPE_GUIDANCE } from "../tree";
import { relaySteer, type SteerContext } from "./steer";
import { pressShape, receiptShape } from "./steer-routes";
import { answerOf, jobQuestions, type ApprovalRow } from "./approvals";
import { SERVER_SETTING_DEFS } from "../app/config";
import { EvidenceError, requireEvidence, same } from "./evidence/scope";
import { jobPoint } from "./job-record";
import type { JobRoutesDeps } from "./job-routes";
import type { SteerCall } from "./steer-binding";
import type { Turns } from "./lane";
import { changeWords, engineAnswers, reportWords, undoWords } from "./card-words";

const T = shape.text();
const N = shape.number();
const opt = shape.optional;
const nullable = shape.nullable;

export const report = shape.named(
  "ReportShown",
  "What a change did not add up to, or why it did not apply: a code and its values, never words.",
  shape.object({ code: T, values: opt(shape.record(shape.json())) }),
);

const changeShown = shape.named(
  "CardChange",
  "One change of a turn on its card: its id, its operation, the change in words (as the GM view words it), whether it applied, who decided it, where it came from, how sure it is, its value as written, its reports as codes and each in the engine's answers' words, its undo (the operations undoing it would record, what would be left as report codes and, each part one sentence, in the play answers' words: its kind, what it was done to and why it stays; and one sentence of what the undo does) and the changes that already undid it.",
  shape.object({
    id: T,
    op: T,
    words: T,
    applied: shape.yesNo(),
    by: nullable(T),
    source: nullable(T),
    standing: nullable(T),
    value: shape.json(),
    reports: shape.list(report),
    reportWords: shape.list(T),
    undo: shape.object({ ops: shape.list(T), left: shape.list(report), leftWords: shape.list(T), words: T }),
    undoneBy: shape.list(T),
  }),
);

const question = shape.named(
  "CardQuestion",
  "A call held for his word under a lane set to Confirm: its id, the agent, the tool, the lane and the arguments, when it was asked, where it stands (waiting, answered, or taken down when the turn stopped), and his answer once given.",
  shape.object({
    id: T,
    agent: T,
    tool: T,
    lane: T,
    args: shape.json(),
    asked: N,
    state: shape.oneOf("waiting", "answered", "taken_down"),
    answer: nullable(shape.object({ go: shape.yesNo(), reason: opt(T) })),
  }),
);

const cardReply = shape.named(
  "ReviewCardReply",
  "A turn's one card: whether the turn was dropped with nothing saved (none of its changes stands then: each reads not applied, with no undo), its changes by lane, the questions asked on it (those waiting first), and, for a turn carried in, the cards the earlier engine kept for it.",
  shape.object({
    turn: T,
    dropped: shape.yesNo(),
    lanes: shape.list(shape.object({ lane: shape.oneOf("story", "engine"), changes: shape.list(changeShown) })),
    questions: shape.list(question),
    imported: shape.list(shape.object({ id: T, kind: T, at: N, data: shape.json() })),
  }),
);

export const undoReply = shape.named(
  "UndoReply",
  "What undoing a change of a turn recorded (the ids of the changes that reverse it, his own, citing it) and what is left, as report codes (a part a later change has written since, or one with no reversal) and, each part one sentence, in the play answers' words: its kind, what it was done to and why it stays.",
  shape.object({ recorded: shape.list(T), left: shape.list(report), leftWords: shape.list(T) }),
);

/** An undo's answer (`UndoReply`): the changes it recorded, and what it left, as report codes and in the play answers' words. */
export async function undoAnswer(undone: { changes: readonly { id: number }[]; left: readonly Report[] }): Promise<Infer<typeof undoReply>> {
  return { recorded: undone.changes.map((c) => String(c.id)), left: [...undone.left], leftWords: leftLines(await playAnswers(RPE_GUIDANCE), undone.left) };
}

const answerBody = shape.named("ApprovalAnswerBody", "His word on a question: go ahead, or not, with a reason the agent is given.", shape.object({ go: shape.yesNo(), reason: opt(T), press: opt(pressShape) }));

const answerReply = shape.named("ApprovalAnswerReply", "Whether his word reached a question that was waiting.", shape.object({ receipt: opt(receiptShape), answered: shape.yesNo(), state: shape.oneOf("answered", "settled", "unknown") }));

/** A question as the card shows it. */
function questionOf(row: ApprovalRow): {
  id: string;
  agent: string;
  tool: string;
  lane: string;
  args: ApprovalRow["args"];
  asked: number;
  state: ApprovalRow["state"];
  answer: { go: boolean; reason?: string } | null;
} {
  const agent = typeof row.agent === "object" && row.agent !== null && !Array.isArray(row.agent) && typeof row.agent.id === "string" ? row.agent.id : "";
  return { id: row.id, agent, tool: row.tool, lane: row.lane, args: row.args, asked: row.asked, state: row.state, answer: row.answer === null ? null : row.answer.go ? { go: true } : { go: false, ...(row.answer.reason !== undefined ? { reason: row.answer.reason } : {}) } };
}

/**
 * What the review card does with a turn's changes, as functions, for the parts of RPE that read a turn's card and undo one of its changes
 * as the page does (the Assistant's tools): each does what its route did, in the same words of refusal, and the routes call them.
 */
export function reviewOps(turns: Turns) {
  /** A turn of the chat that is not joined to another (a joined one is answered as the fact it is); a chat RPE does not hold has none. */
  const held = (user: string, chat: string, turn: string): UserStore => {
    const s = turns.store.user(user);
    const row = s.turn(turn);
    if (row === null || row.chat !== chat) throw new RouteError(404, `Chat ${chat} has no turn ${turn}.`);
    if (row.joined !== null) throw new JoinedTurnError(turn, row.joined);
    return s;
  };

  return {
    /** A turn's one review card: whether the turn was dropped with nothing saved, its changes by lane with each one's undo, and the questions asked on it. */
    async card(user: string, chat: string, turn: string) {
      const s = held(user, chat, turn);
      // A turn dropped with nothing saved took its staged changes with it (plan §6.3): the card says that none stands, and offers no undo.
      const dropped = s.turn(turn)?.status === "dropped";
      // What an undo would leave is said in the play answers' words, as the play page says it; each change in the GM view's words, with the names the world has where the turn stands, and each report in the engine's answers' words.
      const words = await playAnswers(RPE_GUIDANCE);
      const engine = await engineAnswers(RPE_GUIDANCE);
      const lanes = await turns.store.afar(() => {
        const at = s.stateAt(turn).state.world;
        const doc = turns.store.env.worlds(at.revision);
        return s.reviewCard(turn).map((l) => ({
          lane: l.lane,
          changes: l.changes.map(({ change, undo, undoneBy }) => ({
            id: String(change.id),
            op: change.op,
            words: changeWords(words, turns.store.env.registry, doc, at, change),
            applied: change.applied && !dropped,
            by: change.by,
            source: change.source,
            standing: change.standing,
            value: change.value,
            reports: change.reports,
            reportWords: change.reports.map((r) => reportWords(engine, words, change.applied && !dropped, r)),
            undo: dropped ? { ops: [], left: [], leftWords: [], words: "" } : { ...undo, leftWords: leftLines(words, undo.left), words: undoWords(words, undo.ops) },
            undoneBy: undoneBy.map(String),
          })),
        }));
      });
      const imported = turns.approvals.chipsOf(user, chat, turn);
      return { turn, dropped, lanes, questions: turns.approvals.ofTurn(user, chat, turn).map(questionOf), imported };
    },
    /** Undoes one change of a turn as the user's own (source player): records the changes that reverse it, citing it, at the chat's head; nothing recorded is taken away. */
    async undoChange(user: string, chat: string, turn: string, change: string) {
      const s = held(user, chat, turn);
      const id = Number(change);
      if (!Number.isInteger(id) || !s.changes(turn).some((c) => c.op !== "cast.observe" && LANES.includes(c.lane) && c.id === id)) throw new RouteError(404, `Turn ${turn} has no change ${change}.`);
      const turnRow = s.turn(turn);
      if (turnRow?.status === "dropped") throw new RouteError(409, "This turn was dropped with nothing saved, so none of its changes stands, and there is nothing of it to undo.");
      if (turnRow?.status !== "open") {
        await turns.store.afar(() => {
          s.startOf(turn);
          s.headState(chat);
        });
      }
      const undone = await turns.writes.run(() => s.undo(id), "undoing a change from the turn's card");
      return await undoAnswer(undone);
    },
    /** The user's word on a question a lane set to Confirm is waiting on: go ahead (`go` true), or not, with a reason the agent is given. Says whether it reached a question that was waiting. */
    async answer(user: string, approval: string, body: unknown, origin?: { chat: string } | { job: string }, context?: SteerContext) {
      const word = answerOf(body);
      if (word === null) throw new RouteError(400, "Your word is go, true or false, and with false a reason.");
      if (!origin) throw new RouteError(403, "forbidden");
      if (context && "call" in context && !context.press && context.call.user === user) {
        const row = turns.store.db.query<{ chat: string; job: string | null; state: string }, [string, string]>(
          "SELECT chat,job,state FROM approval WHERE user=? AND id=?",
        ).get(user, approval);
        if (!row || ("job" in origin ? row.job !== origin.job : row.chat !== origin.chat || row.job !== null))
          return { answered: false, state: "unknown" as const };
        if (row.state !== "waiting") return { answered: false, state: "settled" as const };
      }
      const { answered, receipt, settled } = await relaySteer(turns, user, { kind: "approval", ...origin, id: approval, answer: word }, context);
      return { answered: answered === true, receipt, state: answered ? "answered" as const : settled ? "settled" as const : "unknown" as const };
    },
    /** The questions that wait for the user's word now, in whichever chat or talk they were asked, each with the chat and the turn it was asked in (none for work tied to no turn). */
    waiting(user: string) {
      return turns.approvals.waitingOf(user).map((row) => ({ ...questionOf(row), chat: row.chat, turn: row.turn }));
    },
    /** The questions a job of his asked (the Assistant's lane waits for his word there), waiting first, then in the order asked. */
    ofJob(user: string, job: string) {
      return turns.approvals.ofJob(user, job).map(questionOf);
    },
  };
}

const approval = shape.object({ id: T, call: T, press: shape.object({
  generation: T, epoch: T, attempt: T, rev: T, run: T, turn: opt(T), chat: nullable(T), sessionIncarnation: opt(T),
}) });

async function questionsFor(turns: Turns, shared: JobRoutesDeps["shared"] | undefined, call: SteerCall, id: string) {
  const { authority, store } = turns;
  const { user, auth, signal } = call;
  try {
    signal.throwIfAborted();
    const owner = authority?.current();
    requireEvidence(auth.user === user && (!authority || auth.credential && owner?.user === user), "forbidden");
    const limits = authority?.jobReadLimits();
    const settings = !authority ? shared?.() : undefined;
    const rows = limits?.rows ?? settings?.value(SERVER_SETTING_DEFS.boardReadRows);
    const bytes = limits?.bytes ?? settings?.value(SERVER_SETTING_DEFS.boardReadBytes);
    requireEvidence(typeof rows === "number" && rows > 0 && Number.isSafeInteger(rows)
      && typeof bytes === "number" && bytes > 0 && Number.isSafeInteger(bytes), "unavailable");
    if (Buffer.byteLength(id) > bytes) throw new RouteError(413, "oversize");
    const { job, current } = jobPoint(store, user, id, Math.min(bytes, limits?.documentBytes ?? bytes));
    const { session, chat, turn } = job.scope;
    const proof = authority && owner && await authority.read(auth, {
      kind: "run", operation: "run-heads", depth: "summary", id, run: id, session, turn, chat: chat ?? null,
      generation: owner.generation,
    }, signal, async scope => {
      requireEvidence(scope.user === user && scope.session === session && scope.chat === chat && scope.turn === turn
        && scope.generation === owner.generation, "stale");
      if (job.target?.generation === owner.generation && job.target.run === id && job.ended === undefined)
        return authority.jobApproval(call, id);
    });
    signal.throwIfAborted();
    requireEvidence(current() && (!authority || same(owner, authority.current())), "stale");
    const history = jobQuestions(store.db, job.scope, id, rows, bytes);
    // A full waiting slice must fit. After settlement prefer the bounded
    // answers over expired history, without losing the omission marker.
    let page = history ?? jobQuestions(store.db, job.scope, id, rows, bytes, "waiting");
    if (!history && page?.length === 0) page = jobQuestions(store.db, job.scope, id, rows, bytes, "answered");
    if (!page || !history && !page.length) throw new RouteError(413, "oversize");
    let selected;
    try { if (proof?.current(page)) selected = proof.selection; }
    catch { signal.throwIfAborted(); }
    const reply = { questions: page.map(questionOf), ...(selected && { approval: selected }) };
    if (history && Buffer.byteLength(JSON.stringify(reply)) <= bytes) return reply;
    const questions = history ? reply.questions.filter(q => q.state === "waiting") : reply.questions;
    const pending = { ...reply, questions, historyOmitted: true };
    if (!questions.length || Buffer.byteLength(JSON.stringify(pending)) > bytes) throw new RouteError(413, "oversize");
    return pending;
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof RouteError) throw error;
    if (error instanceof EvidenceError && error.code === "forbidden") throw new RouteError(403, error.code);
    if (error instanceof EvidenceError && error.code === "stale") throw new RouteError(409, error.code);
    throw new RouteError(503, "unavailable");
  }
}

export function reviewRoutes(turns: Turns, shared?: JobRoutesDeps["shared"]) {
  const ops = reviewOps(turns);

  return [
    route({
      method: "GET",
      path: "/api/v1/chats/:chat/turns/:turn/card",
      access: "page",
      group: "turns",
      does: "A turn's one review card: whether the turn was dropped with nothing saved, so that none of its changes stands; its changes by lane (the story's and the engine's, every area's), each applied or not with its reports and who decided it, its undo and the changes that undid it; the questions asked on it, those waiting for his word first; and the cards the earlier engine kept for a turn carried in.",
      reply: cardReply,
      joined: true,
      handle: ({ user, params }) => ops.card(user, params.chat, params.turn),
    }),
    route({
      method: "POST",
      path: "/api/v1/chats/:chat/turns/:turn/changes/:change/undo",
      access: "page",
      group: "turns",
      does: "Undoes one change of a turn as his own (source player): records the changes that reverse it, citing it, at the chat's head; nothing recorded is taken away. Says what was recorded and what is left, as report codes (a part a later change wrote since, a change with no reversal) and in the play answers' words.",
      reply: undoReply,
      joined: true,
      handle: ({ user, params }) => ops.undoChange(user, params.chat, params.turn, params.change),
    }),
    route({
      method: "POST",
      path: "/api/v1/chats/:chat/approvals/:approval/answer",
      access: "page",
      group: "turns",
      does: "His word on a question a lane set to Confirm is waiting on: go ahead, or not with a reason the agent is given. Says whether it reached a question that was waiting.",
      body: answerBody,
      reply: answerReply,
      handle: call => ops.answer(call.user, call.params.approval, call.body, { chat: call.params.chat }, { call, press: call.body.press }),
    }),
    route({
      method: "GET",
      path: "/api/v1/jobs/:job/questions",
      access: "page",
      group: "jobs",
      does: "The questions a job of his asked: each call held for his word (in a job he started himself, the Assistant's tools that destroy or stop wait for it), waiting first, then in the order asked, with his answer once given.",
      reply: shape.object({ questions: shape.list(question), approval: opt(approval), historyOmitted: opt(shape.yesNo()) }),
      handle: call => questionsFor(turns, shared, call, call.params.job),
    }),
    route({
      method: "POST",
      path: "/api/v1/jobs/:job/questions/:question/answer",
      access: "page",
      group: "jobs",
      does: "His word on a question a job of his waits on: go ahead, or not with a reason the agent is given. Says whether it reached a question that was waiting.",
      body: answerBody,
      reply: answerReply,
      handle: call => ops.answer(call.user, call.params.question, call.body, { job: call.params.job }, { call, press: call.body.press }),
    }),
  ] as const;
}
