// Live's controls of a turn going on (plan §14 Live: "Stop, pause, say something to the Author"; C-19): his pause holds the run before
// its agents' next model call (the call in flight finishes, and Stop still stops it), his resume lets it go, and a line he says reaches
// the lead at its next call as his words. Each is RPH's (`LiveApi.pause`, `letGo`, `say`, his own presses) on the run's own id; RPH tells
// each in the trace (`paused`, `resumed`, `said`), which the live hub carries, and a page opened while a run is held reads that at once
// here. A file written into a turn's folder is told on the chat's live socket (`FOLDER_KIND`), so the page shows the folder as it grows.
//
// The chat's standing sessions as Live shows them: each as its records say it stands (`SessionsApi.standing`), with where it works now
// read from the runs going on (`RunView.sessions`). His words to one session or into a shared window, and his pause, let go and stop of
// one session, are RPH's owner-only calls (`LiveApi.tell`, `pauseSession`, `letGoSession`, `stopSession`), each answered with what it did.

import type { RunView, SessionAtWork, StandingView, WaitView } from "rp-harness/contract";
import { type Exactly, type Holds, type Infer, liveKind, liveWatchSummaryShape, route, RouteError, runViewShape, runWaitShape, seatUnkept, shape, taskGraphNodeShape, usage, waitViewShape } from "../app";
import { JoinedTurnError } from "../store";
import type { Turns } from "./lane";
import { ChatSessionNamer } from "./session-names";
import { readLiveDoc, readTaskGraph, summarizeLiveDoc, summarizeTaskGraph } from "./watches";

const T = shape.text();
const N = shape.number();
const opt = shape.optional;
const field = shape.field;

/** A turn's folder gained or changed a file: the turn and the file's path in the agents' view; a page reads the folder again. */
export const FOLDER_KIND = liveKind("folder", {
  data: shape.object({ turn: T, path: T }),
  does: "A turn's folder gained or changed a file: the turn and the file's path; a page reads the folder again.",
});

const liveState = shape.named(
  "TurnLiveState",
  "Whether a turn runs now, whether his pause holds its run, any carry/held wait on the run, recorded wait reasons (including post-restart `taken-up`, approval, and tool waits), active `watchLive` state (retry/tool slots), task graph nodes, and whether a post-restart run is parked or has resumable work.",
  shape.object({
    running: shape.yesNo(),
    paused: shape.yesNo(),
    waiting: opt(shape.nullable(runWaitShape)),
    waits: opt(shape.list(waitViewShape)),
    live: opt(shape.nullable(liveWatchSummaryShape)),
    tasks: opt(shape.list(taskGraphNodeShape)),
    parked: opt(shape.yesNo()),
    resumable: opt(shape.yesNo()),
  }),
);
const liveRunsReply = shape.named(
  "LiveRunsReply",
  "Runs currently live or waiting (including `RunView.waiting` on carry/held), recorded waits across restarts, and current `watchLive` / `watchTaskGraph` summaries.",
  shape.object({
    runs: shape.list(runViewShape),
    waits: shape.list(waitViewShape),
    live: shape.list(liveWatchSummaryShape),
    tasks: shape.list(taskGraphNodeShape),
  }),
);
const controlled = shape.named("TurnControlled", "Whether the control took: false when the turn's run is not going on (or, for resume, was not held by his pause; for say, the words were empty).", shape.object({ done: shape.yesNo() }));
const said = shape.named("TurnSay", "What he says to the Author while the turn runs: it reaches the lead at its next model call, as his words.", shape.object({ text: T }));

const stretchStatus = shape.named("StretchStatus", "How a standing session's stretch ended, or that it is at work; cut: a restart cut it off, its work kept.", shape.oneOf("working", "done", "asked", "limit", "stopped", "failed", "cut"));
const atWorkFields = {
  key: T,
  agent: field(T, "Its stretch's agent's handle in the run."),
  agentLane: opt(T, "Its definition's lane."),
  tier: opt(T, "Its definition's tier."),
  state: shape.oneOf("working", "waiting", "listening", "paused"),
  stretch: field(T, "The stretch's id."),
  since: field(N, "When its stretch began, epoch ms."),
};
const atWork = shape.object(atWorkFields);
type AtWorkMirrored = Holds<Exactly<Infer<typeof atWork>, SessionAtWork>>;
const standingFields = {
  key: T,
  session: field(T, "Its root session's id."),
  definition: T,
  plays: opt(T, "The host's id of the character or group it plays."),
  state: shape.oneOf("idle", "working", "waiting", "listening", "paused"),
  stretches: field(N, "Stretches recorded, on every line."),
  last: opt(shape.object({ stretch: T, turn: T, job: opt(T), status: stretchStatus, began: N, ended: opt(N), usage, words: T, error: opt(T, "Where it failed, its cause, whole, as its record keeps it.") }), "Its newest stretch on the chat's line at its head that has ended, whole."),
  window: opt(shape.object({ tokens: N, of: shape.nullable(N) }), "The tokens of its own work at that stretch's last request, and its model's window (null: not known)."),
  waiting: field(shape.object({ words: N, payloads: N }), "Words no stretch took that stand on the chat's line at its head."),
  live: opt(shape.literal(true)),
  unkept: opt(seatUnkept, "The last open of its database that failed, as the code and its data."),
};
const standingBase = shape.object(standingFields);
type StandingMirrored = Holds<Exactly<Infer<typeof standingBase>, StandingView>>;
const standingShown = shape.named(
  "StandingShown",
  "A standing session of the chat as Live shows it: as its records say it stands (its definition, what it plays, its human display name and Cast sheet link, how many stretches, its last that ended, the words that wait for its next), and, while a stretch of it works in a run going on, that run and where the stretch stands.",
  shape.object({
    ...standingFields,
    displayName: opt(T, "Human-readable name: the played person's name, Your character's understudy, or the lane's canonical name."),
    characterId: opt(T, "Cast character id for linking to the person's sheet."),
    isUnderstudy: opt(shape.yesNo(), "True when this session plays the user's own character."),
    atWork: opt(shape.object({ run: T, ...atWorkFields, waiting: opt(runWaitShape) }), "Where it works now: the run its stretch counts to, its agent there, whether it works, waits, listens or is held, and whether that run waits on carry or another reader."),
  }),
);
const liveSessions = shape.named("LiveSessions", "The chat's standing sessions, in the order the harness lists them.", shape.object({ sessions: shape.list(standingShown) }));
const tellBody = shape.named(
  "LiveTell",
  "His words to a standing session or into a shared window: to as an agent's say writes it (@ and a session's key, or a window's name); wake false leaves them waiting without waking it (into a window, true wakes its members); urgent puts them before a session at work at its next request.",
  shape.object({ to: T, words: T, wake: opt(shape.yesNo()), urgent: opt(shape.yesNo()) }),
);
const told = shape.named(
  "LiveTold",
  "What became of his words: at-work, heard at the session's next request; inbox, taken at its next stretch; woken, a stretch began for them; window, said into the window; null where to names no standing session and no window.",
  shape.object({ became: shape.nullable(shape.oneOf("at-work", "inbox", "woken", "window")) }),
);
const sessionControlled = shape.named("SessionControlled", "Whether his press took: false where the session was held already (pause), was not held (let go), had no stretch at work (stop), or is not one of the chat's.", shape.object({ done: shape.yesNo() }));

type StandingShown = Infer<typeof standingShown>;

/** The chat's standing sessions as Live shows them: each as `standing` gives it, enriched with its display name and sheet link, and with the run its stretch works in now where one does (`RunView.sessions`). */
export function sessionsShown(standing: readonly StandingView[], running: readonly RunView[], namer?: ChatSessionNamer): StandingShown[] {
  const working = new Map<string, NonNullable<StandingShown["atWork"]>>();
  for (const run of running) for (const at of run.sessions) working.set(at.key, { run: run.run, ...at, ...(run.waiting === undefined ? {} : { waiting: run.waiting }) });
  return standing.map((view) => {
    const at = working.get(view.key);
    const named = namer?.resolve(view);
    return {
      ...view,
      ...(named === undefined
        ? {}
        : {
            displayName: named.displayName,
            ...(named.characterId !== undefined ? { characterId: named.characterId } : {}),
            ...(named.isUnderstudy === true ? { isUnderstudy: true } : {}),
          }),
      ...(at === undefined ? {} : { atWork: at }),
    };
  });
}

/**
 * What Live does to a turn going on, as functions, for the parts of RPE that read the runs going on and pause, resume and speak to a turn's
 * run as the page does (the Assistant's tools): each does what its route did, in the same words of refusal, and the routes call them.
 */
export function liveOps(turns: Turns) {
  /** The RPH run of the turn going on now; null when none runs. A turn of another chat is not there; a joined one is answered as a fact. */
  const runOf = (user: string, chat: string, turn: string): string | null => {
    const row = turns.store.user(user).turn(turn);
    if (row === null || row.chat !== chat) throw new RouteError(404, `Chat ${chat} has no turn ${turn}.`);
    if (row.joined !== null) throw new JoinedTurnError(turn, row.joined);
    return turns.runs.running(user, turn)?.traceRun ?? null;
  };
  return {
    /** The runs going on now (a turn's, a job's, a talk's), of one chat or of every chat: each with the agents at work in it, when it started, whether it is held, and what it waits on. */
    running(user: string, chat?: string): RunView[] {
      return turns.harness.live.running(user).filter((r) => chat === undefined || r.scope.chat === chat);
    },
    /** Live runs, waits, `watchLive`, and `watchTaskGraph` state across active and post-restart runs (for Live and Jobs pages). */
    async liveOverview(user: string, chat?: string) {
      const runs = turns.harness.live.running(user).filter((r) => chat === undefined || r.scope.chat === chat);
      const waits: WaitView[] = await turns.harness.live.waiting(user, chat);
      const runTargets = new Map<string, { chat?: string; session?: string }>();
      for (const r of runs) {
        if (!runTargets.has(r.run)) runTargets.set(r.run, r.scope.chat !== undefined ? { chat: r.scope.chat } : { session: r.scope.session });
      }
      for (const w of waits) {
        if (!runTargets.has(w.run)) runTargets.set(w.run, w.scope.chat !== undefined ? { chat: w.scope.chat } : { session: w.scope.session });
      }
      const liveDocs = await Promise.all(
        [...runTargets.entries()].map(async ([run, target]) => summarizeLiveDoc(run, await readLiveDoc(turns.harness.watches, { user, ...target, run }))),
      );
      const seatKeys = new Map<string, { user: string; chat: string } | { user: string; session: string }>();
      if (chat !== undefined) {
        seatKeys.set(`chat:${chat}`, { user, chat });
      } else {
        for (const r of runs) {
          if (r.scope.chat !== undefined) seatKeys.set(`chat:${r.scope.chat}`, { user, chat: r.scope.chat });
          else seatKeys.set(`session:${r.scope.session}`, { user, session: r.scope.session });
        }
        for (const w of waits) {
          if (w.scope.chat !== undefined) seatKeys.set(`chat:${w.scope.chat}`, { user, chat: w.scope.chat });
          else seatKeys.set(`session:${w.scope.session}`, { user, session: w.scope.session });
        }
      }
      const graphs = await Promise.all([...seatKeys.values()].map((target) => readTaskGraph(turns.harness.watches, target)));
      const tasks = graphs.flatMap((g) => summarizeTaskGraph(g));
      return {
        runs,
        waits,
        live: liveDocs.filter((doc): doc is NonNullable<typeof doc> => doc !== null),
        tasks,
      };
    },
    /** Whether a turn runs now, whether his pause holds its run, and its post-restart/watch wait, retry, tool, and task state. */
    async state(user: string, chat: string, turn: string) {
      const row = turns.store.user(user).turn(turn);
      if (row === null || row.chat !== chat) throw new RouteError(404, `Chat ${chat} has no turn ${turn}.`);
      if (row.joined !== null) throw new JoinedTurnError(turn, row.joined);
      const run = turns.runs.running(user, turn)?.traceRun ?? null;
      const turnRuns = turns.runs.ofTurn(user, turn).filter((r) => r.chat === chat);
      const underTurns = new Set<string>([turn, ...turnRuns.map((r) => r.turn)]);
      const allLive = turns.harness.live.running(user);
      const own = run === null ? undefined : allLive.find((r) => r.run === run);
      const taggedByTurn = allLive.filter((r) => r.scope.chat === chat && r.scope.turn !== undefined && underTurns.has(r.scope.turn) && (r.what === "turn" || r.what === "stretch" || r.what === "job"));
      const tagged = own !== undefined && !taggedByTurn.some((r) => r.run === own.run) ? [own, ...taggedByTurn] : taggedByTurn;
      const waiting = tagged.find((r) => r.waiting !== undefined)?.waiting ?? null;
      const latestRecord = run ?? turnRuns.at(-1)?.traceRun ?? null;
      const latestSession = turnRuns.at(-1)?.session;
      const [allWaits, graph, liveDoc, halted, resumableView] = await Promise.all([
        turns.harness.live.waiting(user, chat),
        readTaskGraph(turns.harness.watches, { user, chat }),
        latestRecord === null ? Promise.resolve(null) : readLiveDoc(turns.harness.watches, { user, chat, run: latestRecord }),
        turns.lane.halted(user, chat, turn),
        latestSession === undefined ? Promise.resolve(undefined) : turns.harness.resumable({ user, chat, session: latestSession }).catch(() => undefined),
      ]);
      const runIds = new Set([...tagged.map((r) => r.run), ...(latestRecord === null ? [] : [latestRecord])]);
      const waits = allWaits.filter((w) => w.scope.turn === turn || runIds.has(w.run));
      const live = latestRecord === null ? null : summarizeLiveDoc(latestRecord, liveDoc);
      const tasks = summarizeTaskGraph(graph);
      const hasResumable = halted.length > 0 || (resumableView !== undefined && resumableView.scope.turn === turn);
      const parked = waits.some((w) => w.wait.on === "taken-up") || halted.length > 0 || (resumableView !== undefined && resumableView.scope.turn === turn && resumableView.parked === true);
      return {
        running: tagged.length > 0,
        paused: tagged.length > 0 && tagged.every((r) => r.held === true),
        waiting,
        waits,
        live,
        tasks,
        parked,
        resumable: hasResumable,
      };
    },
    /** Holds every piece tagged with a turn before its next model call (the call in flight finishes; Stop still stops it). */
    async pause(user: string, chat: string, turn: string) {
      const run = runOf(user, chat, turn);
      const tagged = turns.harness.live.running(user).some((r) => r.scope.chat === chat && r.scope.turn === turn);
      if (run === null && !tagged) return { done: false };
      if (await turns.harness.live.pauseTurn(user, chat, turn)) return { done: true };
      return { done: run !== null && (await turns.harness.live.pause(user, run)) };
    },
    /** Lets every piece tagged with a turn go on where his pause held it. */
    async resume(user: string, chat: string, turn: string) {
      const run = runOf(user, chat, turn);
      if (await turns.harness.live.letGoTurn(user, chat, turn)) return { done: true };
      return { done: run !== null && (await turns.harness.live.letGo(user, run)) };
    },
    /** Says something to the Author while the turn runs: routes through Pi Durable standing tell first (waking a parked lead if needed), falling back to legacy in-memory run say for custom non-standing leads. */
    async say(user: string, chat: string, turn: string, text: string) {
      const run = runOf(user, chat, turn);
      if (text.trim() === "") return { done: false };
      const lead = turns.runs.running(user, turn)?.lead ?? "author";
      const became = await turns.harness.live.tell(user, chat, `@${lead}`, text, { turn, wake: true, urgent: true });
      if (became !== false) return { done: true };
      return { done: run !== null && turns.harness.live.say(user, run, text) };
    },
    /** The chat's standing sessions, each with its display name, sheet link, and the run its stretch works in now. */
    async standing(user: string, chat: string) {
      const standing = await turns.harness.sessions.standing(user, chat);
      const namer = await ChatSessionNamer.createOffThread(turns.store, user, chat);
      return { sessions: sessionsShown(standing, turns.harness.live.running(user).filter((r) => r.scope.chat === chat), namer) };
    },
    /** His words to a standing session (`@<key>`) or into a shared window (its name), answered with what became of them. */
    async tell(user: string, chat: string, to: string, words: string, options: { wake?: boolean; urgent?: boolean }) {
      const became = await turns.harness.live.tell(user, chat, to, words, options);
      return { became: became === false ? null : became };
    },
    /** Holds one standing session before its agent's next request. */
    pauseSession: async (user: string, chat: string, key: string) => ({ done: await turns.harness.live.pauseSession(user, chat, key) }),
    /** Lets his hold of one standing session go. */
    letGoSession: async (user: string, chat: string, key: string) => ({ done: await turns.harness.live.letGoSession(user, chat, key) }),
    /** Stops the stretch of one standing session under way; its inbox and its work so far stay. */
    stopSession: async (user: string, chat: string, key: string) => ({ done: await turns.harness.live.stopSession(user, chat, key) }),
  };
}

export function liveRoutes(turns: Turns) {
  const ops = liveOps(turns);
  return [
    route({
      method: "GET",
      path: "/api/v1/live/runs",
      access: "page",
      group: "turns",
      does: "The runs currently live (with carry/held waiting states), active waits (including post-restart `taken-up`, approval, and tool waits), and `watchLive` / `watchTaskGraph` summaries.",
      query: { chat: opt(T) },
      reply: liveRunsReply,
      handle: ({ user, query }) => ops.liveOverview(user, query.chat),
    }),
    route({
      method: "GET",
      path: "/api/v1/chats/:chat/turns/:turn/live",
      access: "page",
      group: "turns",
      does: "Whether a turn runs now and whether his pause holds it, read at once, for a page opened while it runs.",
      reply: liveState,
      joined: true,
      handle: ({ user, params }) => ops.state(user, params.chat, params.turn),
    }),
    route({
      method: "POST",
      path: "/api/v1/chats/:chat/turns/:turn/pause",
      access: "page",
      group: "turns",
      does: "Holds a turn's run before its next model call (the call in flight finishes; Stop still stops it).",
      reply: controlled,
      joined: true,
      handle: ({ user, params }) => ops.pause(user, params.chat, params.turn),
    }),
    route({
      method: "POST",
      path: "/api/v1/chats/:chat/turns/:turn/resume",
      access: "page",
      group: "turns",
      does: "Lets a turn's run go on where his pause held it.",
      reply: controlled,
      joined: true,
      handle: ({ user, params }) => ops.resume(user, params.chat, params.turn),
    }),
    route({
      method: "POST",
      path: "/api/v1/chats/:chat/turns/:turn/say",
      access: "page",
      group: "turns",
      does: "Says something to the Author while the turn runs: the lead hears it at its next model call as his words, and the trace shows it.",
      body: said,
      reply: controlled,
      joined: true,
      handle: ({ user, params, body }) => ops.say(user, params.chat, params.turn, body.text),
    }),
    route({
      method: "GET",
      path: "/api/v1/chats/:chat/live/sessions",
      access: "page",
      group: "turns",
      does: "The chat's standing sessions as Live shows them: each as its records say it stands, the words that wait for its next stretch, and, where a stretch of it works in a run going on, that run and whether it works, waits, listens or is held.",
      reply: liveSessions,
      handle: ({ user, params }) => ops.standing(user, params.chat),
    }),
    route({
      method: "POST",
      path: "/api/v1/chats/:chat/live/tell",
      access: "page",
      group: "turns",
      does: "His words to a standing session (@ and its key) or into a shared window (its name), as an agent's say puts words: to a session into its inbox, waking it unless wake is false, before it at its next request where urgent and it is at work; into a window as a line of its conversation. Answers what became of them once they are stored.",
      body: tellBody,
      reply: told,
      handle: ({ user, params, body }) => ops.tell(user, params.chat, body.to, body.words, { ...(body.wake === undefined ? {} : { wake: body.wake }), ...(body.urgent === undefined ? {} : { urgent: body.urgent }) }),
    }),
    route({
      method: "POST",
      path: "/api/v1/chats/:chat/live/sessions/:key/pause",
      access: "page",
      group: "turns",
      does: "Holds one standing session: its agent waits before its next request, and a stretch begun meanwhile before its first.",
      reply: sessionControlled,
      handle: ({ user, params }) => ops.pauseSession(user, params.chat, params.key),
    }),
    route({
      method: "POST",
      path: "/api/v1/chats/:chat/live/sessions/:key/let-go",
      access: "page",
      group: "turns",
      does: "Lets his hold of one standing session go: its agent goes on where it waited.",
      reply: sessionControlled,
      handle: ({ user, params }) => ops.letGoSession(user, params.chat, params.key),
    }),
    route({
      method: "POST",
      path: "/api/v1/chats/:chat/live/sessions/:key/stop",
      access: "page",
      group: "turns",
      does: "Stops the stretch of one standing session under way, and what it started; its inbox and its work so far stay.",
      reply: sessionControlled,
      handle: ({ user, params }) => ops.stopSession(user, params.chat, params.key),
    }),
  ] as const;
}
