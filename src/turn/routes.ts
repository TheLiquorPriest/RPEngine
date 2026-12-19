// The routes the Turn and World pages read (plan §14), declared in the route form (`src/app/routes.ts`)
// with the shapes of `./shapes.ts`, so that the pages' types and the API reference are written from them:
// the chats RPE played, then those its store holds that it has not (a migration's);
// a chat's turns newest first, each with what its runs spent together and the jobs they started, a page as long as the settings
// say; one turn, or the newest on the chat's path in one read, with its intent record, what went to the
// chat, the lore of its prompt, its trace, each of its runs (the first, each continue, each Settle now)
// with its own trace and the request files the harness kept for it, its timings with intake's steps and
// the waits apart, where each slice of its prompt was, what he asked for, the Author's record, the tools
// it found, its changes by lane, each agent's open todo items, what it was told (gap checks, consents,
// rules fired, attachments, drops) and, for a carried turn, the old engine's record; the Stop of a turn
// going on now; Settle now, a run on the chat's newest
// turn that writes nothing into the chat; the files of a turn's folder, listed and read, none outside it;
// the world's tree for a chat, at its head or at a turn, from the store's own view; and what he asks for
// beside his words (`request-routes.ts`). The jobs are `job-routes.ts`'s. Every
// route is a page's: it answers only for the user this RPE belongs to. A route that is handed a turn's
// id answers a turn joined to another (a continue's held turn) as a fact: the turn it joined (`joined`).

import type { AgentRef, Scope, TraceRecord, Usage, UsageCost } from "../app/host-contracts";
import type { StopTurnOptions } from "./waits";
import { type Infer, jobRow, lineLog, type PgDb, rawRoute, route, RouteError, shape } from "../app";
import { ConfigRead } from "../app/config-read";
import { PAGE_SETTINGS } from "../app/page-settings";
import { TurnMarks } from "./marks";
import type { Store, StoreState } from "../store";
import { marksOf } from "../quests/record";
import { isRecord, type JsonValue } from "../shared/json";
import { shownChange } from "../shared/cast-projection";
import { safePictureMime } from "../shared/picture-failures";
import { addUsage } from "../shared/usage-sum";
import { cleanPicturePath, collectTurnPictures } from "./pictures";
import { type ChangeRow, JoinedTurnError, type NodeView, type ValuesShown } from "../store";
import { pgTextArray } from "../store/pg-sql";
import { storyAt } from "../story/path";
import { StoryRecord } from "../story/record";
import { toldOf, toldRows } from "./events";
import { TURN_FILES } from "./folder";
import { jobRowOf, jobsOfTurns } from "./jobs";
import type { Turns } from "./lane";
import { listChats } from "./chats";
import { turnRecordFields } from "./record";
import { CARRIED_SESSION, playedUnder, listedRuns, type ListedRun, type RunRecord } from "./runs";
import { turnSettings } from "./settings";
import { CallRows, type UsageWeights } from "./usage";
import { givenRoutes } from "./given-routes";
import { artifactRoutes } from "./artifact-routes";
import { windowRoutes } from "./window-routes";

import { sceneRoutes } from "./scene-routes";
import { paneCatalog, readOwnerScene } from "./scene-routes";
import { activityRoutes } from "./activity-routes";
import { steerOps } from "./rooms/controls";
import { queryPress, receiptShape, turnPressQuery } from "./rooms/controls";
import { liveRoutes } from "./live-routes";
import { rulesRoutes } from "./rules-routes";
import { promptRoutes } from "./prompt-routes";
import { requestRoutes } from "./request-routes";
import type { AskedLine, FeedbackSettled } from "./requests";
import { reviewRoutes } from "./review";
import { replyRoutes } from "./replies";
import { stateRoutes } from "./state-routes";
import { worldRoutes } from "./world-routes";
import { type ChangeView, chatsReply, fileReply, folderReply, goOnAsk, goOnReply, haltedReply, improvisedActionAsk, improvisedActionReply, letGoReply, nextMessageAnswerAsk, nextMessageAnswerReply, nextMessageReply, objectionActionAsk, objectionActionReply, pieceTraceReply, requestReply, type RunView, settleReply, stopReply, strikeFaultReply, type TurnFileEntry, turnLedgerReply, turnReply, turnsReply, understudySeenReply, valuesShown, wholeFilesAnswerBody, wholeFilesAnswerReply, wholeFilesWaitingReply, worldReply } from "./shapes";
import { turnWholeFiles } from "./whole-files";
import { haltedShownOf } from "./resume";
import { realitiesShown, stateIn } from "../play/realities";
import { awayTo } from "../engine/scope";
import { FEEDBACK_CONFIRMED, FEEDBACK_CORRECTED, FEEDBACK_TOLD, NO_SESSION } from "./turns";

/** What the world's tree shows when the page names nothing: the world, one level in, each level with its own values. */
export const WORLD_VIEW = { at: "world", depth: 1, values: "own" } as const satisfies { at: string; depth: number; values: ValuesShown };

const NO_USAGE: Usage = { calls: 0, input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };

export interface TurnRoutesDeps {
  turns: Turns;
  /** A chat's name in Lumiverse; null when it cannot be read. */
  chatName(chat: string): Promise<string | null>;
  /** The levels every chat shares, read now: how much of a job's brief a list shows. */
  shared(): ConfigRead;
  /** The weights of the weighted figure as the settings hold them now, for the user's connections. */
  weights(user: string): Promise<UsageWeights>;
}

/** What the kept rows of the calls recorded under each turn weigh, not rounded: its own runs' together, and each of its jobs' by id (`CallRows.weighedOfTurns`). */
type Weighed = ReadonlyMap<string, { runs: number; jobs: ReadonlyMap<string, number> }>;

/** Strings among a value's items; none when it is no list. */
function idsOf(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : [];
}

interface PieceCallUsage {
  run: string;
  input: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
  reasoning: number | null;
  imageOutput: number;
  cost: UsageCost | null;
  costKnown: boolean;
  estimated: Usage["estimated"] | null;
}

/** What a turn's runs and every standing piece's run tagged with the turn spent together (4.44). */
function spent(runs: readonly ListedRun[], pieceCalls: readonly PieceCallUsage[] = []): Usage {
  const sum: Usage = { ...NO_USAGE };
  if (pieceCalls.length === 0) {
    for (const { usage } of runs) {
      if (usage !== null) addUsage(sum, usage);
    }
    return sum;
  }
  // `pieceCalls` (`call_row`, `job IS NULL`) records every non-job model call once across the turn's
  // own run(s) and all standing/subagent stretches tagged with the turn. Summing `runs[i].usage`
  // alongside `pieceCalls` would double-count standing/subagent calls already aggregated in
  // `runs[i].usage` under child run ids; only migrated/pre-call-row runs with `traceRun === null`
  // are added from `runs`.
  for (const { traceRun, usage } of runs) {
    if (traceRun === null && usage !== null) addUsage(sum, usage);
  }
  for (const c of pieceCalls) {
    addUsage(sum, {
      calls: 1,
      input: c.input,
      cacheRead: c.cacheRead,
      cacheWrite: c.cacheWrite,
      output: c.output,
      ...(c.reasoning !== null ? { reasoning: c.reasoning } : {}),
      ...(c.imageOutput > 0 ? { imageOutput: c.imageOutput } : {}),
      ...(c.cost !== null ? { cost: c.cost } : {}),
      ...(c.estimated !== null ? { estimated: c.estimated } : {}),
    });
  }
  return sum;
}

/** A turn's trace records by the run that made them, by RPH's own id for each (`record.run`): the runs in the order each began, each run's records in order. */
function byRun(records: readonly TraceRecord[]): Map<string, TraceRecord[]> {
  const runs = new Map<string, TraceRecord[]>();
  for (const record of records) {
    const of = runs.get(record.run);
    if (of === undefined) runs.set(record.run, [record]);
    else of.push(record);
  }
  return runs;
}

/** A run's moments as the pages read them. */
function momentsOf(r: ListedRun) {
  return { received: r.received, started: r.started, firstWord: r.firstWord, released: r.released, ended: r.ended, finished: r.finished, intent: r.intent, thinking: r.thinking, intake: r.intake, wait: r.wait };
}

/** The tools a turn's agents reached through `tool_use` (a tool `tool_search` found), by name, each once, in the order first reached. */
function foundTools(records: readonly TraceRecord[]): string[] {
  return [...new Set(records.flatMap((t) => (t.event.kind === "tool_started" && t.event.via === "tool_use" ? [t.event.tool] : [])))];
}

/** Each agent's `todo` items still open as its list last stood; an agent with none open is left out. */
function openTodos(records: readonly TraceRecord[]): { agent: string; open: string[] }[] {
  const last = new Map<string, string[]>();
  for (const t of records) if (t.event.kind === "todo" && t.agent !== undefined) last.set(t.agent.id, t.event.items.flatMap((item) => (item.done ? [] : [item.text])));
  return [...last].flatMap(([agent, open]) => (open.length === 0 ? [] : [{ agent, open }]));
}

/** One change of a turn as its route shows it. */
function changeOf(c: ChangeRow): ChangeView {
  return { id: c.id, ord: c.ord, op: c.op, value: c.value, by: c.by, applied: c.applied, reports: c.reports, source: c.source, standing: c.standing, precision: c.precision, job: c.job };
}

/**
 * Which of a turn's records a read gives, going on from where a page has read to: of the run `run` names (the turn's first run, `first`,
 * when none), those numbered `from` on; and every record of each run that began after it. A record of the host's own word outside any
 * agent's work (a session opened) is a run of its own that RPH numbers from 1: one that came before the named run is given by a read
 * from the start alone. A run the turn's records do not hold is a 404.
 */
function readFrom(turn: string, runs: ReadonlyMap<string, readonly TraceRecord[]>, run: string | undefined, first: string | undefined, from: number): (record: TraceRecord) => boolean {
  const order = [...runs.keys()];
  const at = run !== undefined ? order.indexOf(run) : Math.max(0, first === undefined ? 0 : order.indexOf(first));
  if (at < 0) throw new RouteError(404, `Turn ${turn} has no run ${run}.`);
  const asked = order[at];
  const before = new Set(run === undefined && from <= 1 ? order.slice(0, at) : []);
  const later = new Set(order.slice(at + 1));
  return (record) => before.has(record.run) || later.has(record.run) || (record.run === asked && record.seq >= from);
}

/** The path below a turn's folder a file route names, its segments as the server decoded them: none may be empty, `.` or `..`, or hold a backslash. */
function fileName(rest: string): string {
  const names = rest.split("/");
  if (names.length === 0 || names.some((n) => n === "" || n === "." || n === ".." || n.includes("\\"))) throw new RouteError(400, "A file is named by its path inside the turn's folder, and no path leaves it.");
  return names.join("/");
}

/** Trace event kinds needed by the chat activity line (`src/ui/kept/play/activity.ts`). */
const LINE_TRACE_KINDS = new Set(["run_started", "agent_started", "paused", "resumed", "run_ended"]);

/** Which trace records `turnRead` loads: `"all"` (default), `"line"` (lifecycle events for the chat activity banner), or `"none"`. */
export type TurnTraceMode = "all" | "line" | "none";

function turnRows(turns: Pick<Turns, "store" | "marks" | "calls">, settings: () => ConfigRead) {
  /**
   * A turn as the list gives it: what it is (the kind of the run that made it: a continue that joined its reply makes it no continue,
   * plan §10.10, and a Settle now run none), its state, and the times of its reply (its latest run that wrote into the chat; a Settle
   * now run's own times are among its runs). Its state is running while a run of it goes on, else its reply's: a Settle now run writes
   * nothing to the chat, so how it ended is its own, said among the turn's runs, and never what became of the turn's reply. With it, the
   * jobs its runs started (`jobs`, by the turn each was started under) and what the kept rows of its calls weigh (`weighed`, the same).
   */
  const summary = async (user: string, chat: string, r: ListedRun, all: ListedRun[], jobs: ReadonlyMap<string, Infer<typeof jobRow>[]>, weighed: Weighed, pieceCalls: ReadonlyMap<string, readonly PieceCallUsage[]>, page?: { messages: Map<string, string | null>; path: Set<string>; marks: Awaited<ReturnType<TurnMarks["of"]>> }) => {
    const store = turns.store.user(user);
    const message = page ? page.messages.get(r.turn) : (await store.turn(r.turn))?.message;
    const onPath = r.status === "running" || (page ? page.path.has(r.turn) : (await store.path(chat)).some((e) => e.turn === r.turn));
    const said = all.findLast(run => run.kind !== "settle") ?? r;
    const under = playedUnder(r.turn, all);
    const kept = under.flatMap((each) => weighed.get(each) ?? []);
    const pieces = under.flatMap((each) => pieceCalls.get(each) ?? []);
    const preBuildUsage =
      pieces.length > 0
        ? all.some((run) => run.traceRun === null && run.usage !== null && run.usageCostKnown === false) || pieces.some((c) => !c.costKnown)
        : all.some((run) => run.usage !== null && run.usageCostKnown === false);
    const byJob = new Map<string, number>();
    for (const each of kept) for (const [job, weighs] of each.jobs) byJob.set(job, (byJob.get(job) ?? 0) + weighs);
    return {
      id: r.turn,
      kind: all.find((run) => run.kind !== "settle")?.kind ?? r.kind,
      onPath,
      message: message ?? null,
      status: r.status === "running" ? r.status : said.status,
      marks: page ? page.marks.get(r.turn) ?? [] : await turns.marks.ofTurn(user, r.turn),
      timings: momentsOf(said),
      usage: spent(all, pieces),
      ...(preBuildUsage ? { preBuildUsage: true as const } : {}),
      jobs: under.flatMap((each) => jobs.get(each) ?? []).sort((a, b) => a.started - b.started || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
      weighted: kept.length === 0 ? null : { runs: Math.round(kept.reduce((sum, each) => sum + each.runs, 0)), jobs: Object.fromEntries([...byJob].map(([job, weighs]) => [job, Math.round(weighs)])) },
    };
  };

  /** Calls recorded under these turns by non-job runs (the turn's own runs and standing pieces tagged with the turn), grouped by turn. */
  const callsByTurn = async (user: string, under: readonly string[]) => {
    const by = new Map<string, PieceCallUsage[]>();
    for (const c of await turns.calls.ofTurns(user, under)) {
      if (c.job !== null || c.turn === null) continue;
      const of = by.get(c.turn);
      if (of === undefined) by.set(c.turn, [c]);
      else of.push(c);
    }
    return by;
  };

  /**
   * The jobs started under these turns (`playedUnder`: a turn, and the held turn of each continue that joined it), by the turn each
   * was started under, each by its row as a list of jobs shows it: a job is tied to its turn through its own record, read once for
   * all the turns a reply lists.
   */
  const jobsUnder = async (user: string, under: readonly string[]): Promise<Map<string, Infer<typeof jobRow>[]>> => {
    const shared = settings();
    const by = new Map<string, Infer<typeof jobRow>[]>();
    for (const job of await jobsOfTurns(turns.store.db, user, under)) {
      const turn = job.scope.turn;
      if (turn === undefined) continue;
      const of = by.get(turn);
      if (of === undefined) by.set(turn, [jobRowOf(job, shared)]);
      else of.push(jobRowOf(job, shared));
    }
    return by;
  };

  return { summary, callsByTurn, jobsUnder };
}

export interface TurnPage {
  user: string;
  chat: string;
  limit: number;
  before: string | undefined;
  weights: UsageWeights;
  live: ListedRun[];
  briefChars: number;
}

async function projected(store: Store, user: string, chat: string) {
  return (await store.user(user).projectedHead(chat)).state;
}

async function prepareHead(store: Store, user: string, chat: string) {
  await store.projections.ensureReady(user, chat);
}

export async function projectTurnPage(store: Store, _head: () => Promise<StoreState> | StoreState, input: TurnPage): Promise<Infer<typeof turnsReply>> {
  const { user, chat, limit, before, live, weights, briefChars } = input;
  const db = store.db as PgDb;
  const { ids, runs, more } = await listedRuns(db, user, chat, limit, before, live);
  const under = ids.flatMap((id) => playedUnder(id, runs.get(id)!));
  // Query-only page projection: no writes are enqueued.
  const noWrites = { run: <T>() => Promise.reject(new Error("read_only")) as Promise<T> };
  const calls = new CallRows(db, noWrites, lineLog(() => {}));
  const marks = new TurnMarks(db, noWrites);
  const { summary, callsByTurn, jobsUnder } = turnRows({ store, calls, marks }, () =>
    new ConfigRead([{ level: "global", file: "", config: { pages: { briefChars } }, problem: null }], null));
  const [jobs, weighed, pieces] = await Promise.all([
    jobsUnder(user, under),
    calls.weighedOfTurns(user, under, weights),
    callsByTurn(user, under),
  ]);
  const selected = JSON.stringify(ids);
  const messages = ids.length === 0 ? [] : await db.all<{ id: string; message: string | null }>(
    `SELECT id, message FROM turn WHERE "user" = $1 AND id = ANY(${pgTextArray("$2")})`,
    [user, selected],
  );
  const path = ids.length === 0 ? [] : await db.all<{ id: string }>(
    `SELECT e->>'turn' AS id FROM chat c CROSS JOIN LATERAL jsonb_array_elements(public.rpe_try_jsonb(c.path)) e
     WHERE c."user" = $1 AND c.id = $2 AND (e->>'turn') = ANY(${pgTextArray("$3")})`,
    [user, chat, selected],
  );
  const page = { messages: new Map(messages.map((r) => [r.id, r.message])), path: new Set(path.map((r) => r.id)), marks: await marks.of(user, ids) };
  const held = await db.get<{ count: number; scene: string }>(
    `SELECT count(*)::int AS count, max(m.reality) FILTER (WHERE m.scene = 1) AS scene
     FROM store_proj_mark m JOIN chat c ON c."user" = m."user" AND c.id = m.chat AND m.node = COALESCE(c.head, '~')
     WHERE m."user" = $1 AND m.chat = $2 AND c.world IS NOT NULL HAVING count(*) > 1 AND max(m.scene) = 1`,
    [user, chat]);
  const turns = [];
  for (const id of ids) {
    const all = runs.get(id)!;
    const latest = all.findLast((run) => run.status === "running" && live.includes(run)) ?? all.at(-1)!;
    turns.push({
      ...(await summary(user, chat, latest, all, jobs, weighed, pieces, page)),
      runs: all.map((run, i) => ({ nth: i + 1, kind: run.kind, status: run.status, error: run.error, timings: momentsOf(run), usage: run.usage ?? NO_USAGE, ...(run.usageCostKnown === false ? { preBuildUsage: true as const } : {}) })),
    });
  }
  return { turns, more, ...(held === null ? {} : { realities: held }) };
}

/**
 * What the turn routes read of a chat's turns, as functions, for the parts of RPE that list a chat's turns, read one and list its folder as
 * the page does (the Assistant's tools): each does what its route did, in the same words of refusal, and the routes call them.
 */
export function turnOps(deps: TurnRoutesDeps) {
  const { turns } = deps;

  /**
   * A turn of the chat asked for by id that was joined to another (a continue's held turn) is answered as a fact, naming the turn
   * it joined: thrown as the store throws it, for the server to answer in its one place. A turn the chat does not hold is for
   * the route's own 404.
   */
  const notJoined = async (user: string, chat: string, turn: string): Promise<void> => {
    const row = await turns.store.user(user).turn(turn);
    if (row !== null && row.chat === chat && row.joined !== null) throw new JoinedTurnError(turn, row.joined);
  };

  /** The turn of the chat as kept (its latest run); a 404 for a turn the chat does not have, a run whose turn the store no longer holds among them. */
  const checkedTurn = async (user: string, chat: string, turn: string) => {
    const [row, r] = await Promise.all([turns.store.user(user).turn(turn), turns.runs.record(user, turn)]);
    if (row && row.chat === chat && row.joined !== null) throw new JoinedTurnError(turn, row.joined);
    if (!row || row.chat !== chat || !r || r.chat !== chat) throw new RouteError(404, `Chat ${chat} has no turn ${turn}.`);
    return { row, r };
  };
  const turnOf = async (user: string, chat: string, turn: string) => (await checkedTurn(user, chat, turn)).r;

  /** The scope a turn's folder is read in, and the folder in the agents' view; null for a turn that has none (a carried turn's run, which RPE never played). */
  const folderOf = async (r: Pick<RunRecord, "user" | "chat" | "session" | "turn">): Promise<{ scope: Scope & { turn: string }; folder: string | null }> => {
    const scope = { user: r.user, chat: r.chat, session: r.session, turn: r.turn };
    if (r.session === CARRIED_SESSION) return { scope, folder: null };
    return { scope, folder: (await turns.files.places(scope)).turn ?? null };
  };

  /** The folder a run played in: its turn's, or a continue's own held turn's, which holds the run's files after it joined another (R-192). */
  const runFolder = (run: RunRecord) => folderOf({ ...run, turn: run.held ?? run.turn });

  /**
   * The folder a page reads a turn's files in, by the turn's id: the turn's own; for a continue's held turn that joined the turn it
   * extended, the folder its run played in, which holds the run's files, as `RunView.held` names it.
   */
  const filesOf = async (user: string, chat: string, turn: string): Promise<{ scope: Scope & { turn: string }; folder: string | null }> => {
    const row = await turns.store.user(user).turn(turn);
    const held = row !== null && row.chat === chat && row.joined !== null ? await turns.runs.byHeld(user, turn) : null;
    return held !== null ? runFolder(held) : folderOf(await turnOf(user, chat, turn));
  };

  /**
   * The lore of a turn's prompt as its intake kept it in the turn's folder (`turn.json`): the ids of the entries Lumiverse activated
   * for it, and of those the Author's lore map named. None where the folder holds no such file, or one that cannot be read.
   */
  const keptLore = async (r: RunRecord): Promise<{ activated: string[]; map: string[] }> => {
    const { scope, folder } = await folderOf(r);
    const read = folder === null ? null : await turns.files.read(scope, `${folder}${TURN_FILES.turn}`);
    let data: unknown = null;
    try {
      data = read?.status === "read" ? JSON.parse(read.text) : null;
    } catch {
      // A file that does not parse holds nothing the page can show.
    }
    return isRecord(data) ? { activated: idsOf(data.lore), map: idsOf(data.loreMap) } : { activated: [], map: [] };
  };

  /** Each of a turn's runs, oldest first, with its own records as far as the read reaches and the request files named in all of them, below the folder it played in. */
  const runsOf = async (all: RunRecord[], runs: ReadonlyMap<string, readonly TraceRecord[]>, within: (record: TraceRecord) => boolean): Promise<RunView[]> => {
    return Promise.all(
      all.map(async (run, i) => {
        const { folder } = await runFolder(run);
        const trace = run.traceRun === null ? [] : (runs.get(run.traceRun) ?? []);
        const requests = trace.flatMap((t) =>
          t.event.kind === "call_started" && t.event.request !== undefined && t.agent !== undefined
            ? [{ agent: t.agent.id, definition: t.agent.definition, call: t.event.call, file: folder !== null && t.event.request.startsWith(folder) ? t.event.request.slice(folder.length) : t.event.request }]
            : [],
        );
        return {
          id: run.id,
          run: run.traceRun,
          nth: i + 1,
          kind: run.kind,
          status: run.status,
          target: run.target,
          held: run.held,
          intentRecord: run.intentRecord,
          timings: momentsOf(run),
          usage: run.usage ?? NO_USAGE,
          ...(run.usageCostKnown === false ? { preBuildUsage: true as const } : {}),
          reply: { text: run.reply, progress: [...run.progress] },
          saved: run.saved,
          error: run.error,
          stoppedBy: run.stoppedBy,
          lastText: run.lastText,
          notGiven: run.notGiven,
          trace: trace.filter(within),
          requests,
        };
      }),
    );
  };

  const { summary, callsByTurn, jobsUnder } = turnRows(turns, deps.shared);

  /**
   * What the kept rows of the calls recorded under these turns weigh, by turn, by the weights the settings hold now. A call that
   * ended a moment ago has its row queued: the read waits for it, so a turn that has just ended is weighed whole.
   */
  const weighedUnder = async (user: string, under: readonly string[]): Promise<Weighed> => {
    await turns.calls.settled();
    return turns.calls.weighedOfTurns(user, under, await deps.weights(user));
  };

  /**
   * What a turn, or a job he started (R-27), was told as it went: its gap checks, consents and rules fired from their tables; a
   * turn's attachments and drops from what else RPH told of it.
   */
  const toldTo = async (user: string, of: { turn: string } | { job: string }) => {
    const { db } = turns.store;
    const other = "turn" in of ? await toldOf(db, user, of.turn) : [];
    const [gapChecks, consents, rules] = await Promise.all([
      toldRows(db, user, "gap-check", of),
      toldRows(db, user, "consent", of),
      toldRows(db, user, "rule", of),
    ]);
    return {
      gapChecks: gapChecks.map((r) => ({ check: r.body, at: r.at })),
      consents: consents.map((r) => ({ grant: r.body, at: r.at })),
      rules: rules.map((r) => ({ firing: r.body, at: r.at })),
      attachments: other.flatMap((t) => {
        if (t.kind !== "attachments" || !isRecord(t.body)) return [];
        // The purpose its start named is kept in the moment RPH told; a record from before purposes has none.
        const purpose = isRecord(t.body.moment) && typeof t.body.moment.purpose === "string" ? t.body.moment.purpose : undefined;
        return [{ agent: t.body.agent as AgentRef, refs: (t.body.refs ?? []) as JsonValue, ...(purpose !== undefined ? { purpose } : {}), at: t.at }];
      }),
      dropped: other.flatMap((t) => (t.kind === "dropped" && isRecord(t.body) ? [{ agent: t.body.agent as AgentRef, at: t.at }] : [])),
    };
  };

  /**
   * A turn's changes by lane, each lane's in the order recorded, the lanes in the order first written to. A turn dropped with nothing
   * saved took its staged changes with it (plan §6.3): none of them reads as applied.
   */
  const changesByLane = async (user: string, turn: string): Promise<{ lane: string; changes: ChangeView[] }[]> => {
    const store = turns.store.user(user);
    const dropped = (await store.turn(turn))?.status === "dropped";
    const lanes = new Map<string, ChangeView[]>();
    for (const c of await store.changes(turn)) {
      if (c.op === "cast.observe") continue;
      const shown = changeOf(shownChange(c));
      if (dropped) shown.applied = false;
      const of = lanes.get(c.lane);
      if (of === undefined) lanes.set(c.lane, [shown]);
      else of.push(shown);
    }
    return [...lanes].map(([lane, changes]) => ({ lane, changes }));
  };

  /** For a turn a migration carried: its message and swipe, and the old engine's record of it as the migration kept it; null for any other. */
  const carriedOf = async (user: string, turn: string): Promise<{ message: string; swipe: number; record: JsonValue } | null> => {
    const { db } = turns.store;
    const row = await db.get<{ message: string; swipe: number; record: string }>(
      'SELECT message, swipe, record FROM imported_record WHERE "user" = $1 AND turn = $2',
      [user, turn],
    );
    return row === null ? null : { message: row.message, swipe: Number(row.swipe), record: JSON.parse(row.record) as JsonValue };
  };

  /**
   * The feedback a swipe or a regenerate was asked with (R-198), as the turn keeps it: the newest kept word, where it holds words, and where
   * it stands by the breakdown's word on it. None where no feedback with words stands.
   */
  const feedbackAsked = async (user: string, chat: string, turn: string): Promise<AskedLine[]> => {
    const told = await toldOf(turns.store.db, user, turn);
    const kept = told.findLast((t) => t.kind === FEEDBACK_TOLD);
    const body = kept?.body;
    if (kept === undefined || !isRecord(body) || body.found !== "separated" || typeof body.text !== "string") return [];
    const corrected = told.findLast((t) => t.kind === FEEDBACK_CORRECTED);
    const settled: FeedbackSettled =
      corrected !== undefined ? (isRecord(corrected.body) && corrected.body.was === null ? "completed" : "corrected") : told.some((t) => t.kind === FEEDBACK_CONFIRMED) ? "confirmed" : "start";
    return [{ id: `feedback-${turn}`, chat, kind: "feedback", asked: { feedback: { text: body.text, at: kept.at, settled } }, played: false, message: null, turn, at: kept.at }];
  };

  /** One turn of the chat as its route gives it, read on from record `from` of the run `run` names. */
  const turnRead = async (user: string, chat: string, turn: string, run: string | undefined, from: number, traceMode: TurnTraceMode | "selected" = "all", newest = false) => {
    const { r, row: turnRow } = await checkedTurn(user, chat, turn);
    const turnRuns = await turns.runs.ofTurn(user, r.turn);
    // Its runs' records, each kept in the folder it played in: a continue that joined this turn played in its own held turn's.
    const folders = playedUnder(r.turn, turnRuns);
    let records: TraceRecord[] = [];
    if (r.session !== CARRIED_SESSION && traceMode !== "none") {
      if (traceMode === "selected") {
        // A desk lookup opens only the named run in the folder where it played.
        const selected = turnRuns.find(each => run === undefined ? each.traceRun !== null : each.traceRun === run || each.id === run);
        if (run && !selected) throw new RouteError(404, `Turn ${r.turn} has no run ${run}.`);
        if (selected?.traceRun) {
          records = await turns.trace.records({ user, chat: r.chat, session: r.session, turn: selected.held ?? selected.turn }, selected.traceRun);
          records = records.filter(rec => rec.run === selected.traceRun && rec.seq >= from);
        }
      } else if (traceMode === "line") {
        const ownRunIds = turnRuns.length > 0 && turnRuns.every((each) => each.traceRun !== null) ? [...new Set(turnRuns.map((each) => each.traceRun as string))] : null;
        if (ownRunIds !== null) {
          const perRun = await Promise.all(
            ownRunIds.map(async (runId) => {
              for (const each of folders) {
                const got = await turns.trace.kept({ user, chat: r.chat, session: r.session, turn: each }, runId);
                if (got.length > 0) return got;
              }
              return [];
            }),
          );
          records = perRun
            .flat()
            .filter((rec) => LINE_TRACE_KINDS.has(rec.event.kind))
            .sort((a, b) => a.at - b.at || a.seq - b.seq);
        } else {
          records = (await Promise.all(folders.map((each) => turns.trace.kept({ user, chat: r.chat, session: r.session, turn: each }))))
            .flat()
            .filter((rec) => LINE_TRACE_KINDS.has(rec.event.kind))
            .sort((a, b) => a.at - b.at || a.seq - b.seq);
        }
      } else {
        records = (await Promise.all(folders.map((each) => turns.trace.records({ user, chat: r.chat, session: r.session, turn: each }))))
          .flat()
          .sort((a, b) => a.at - b.at || a.seq - b.seq);
      }
    }
    const runs = byRun(records);
    let within: (record: TraceRecord) => boolean;
    if (run !== undefined && traceMode !== "all") {
      const matched = turnRuns.find((tr) => tr.traceRun === run || tr.id === run);
      if (matched === undefined && !runs.has(run)) throw new RouteError(404, `Turn ${r.turn} has no run ${run}.`);
      const targetRun = matched?.traceRun ?? run;
      within = (record) => record.run === targetRun && record.seq >= from;
    } else {
      within = readFrom(r.turn, runs, run, turnRuns.find((each) => each.traceRun !== null)?.traceRun ?? undefined, from);
    }
    // What went to the chat is the reply's: a Settle now run writes nothing there.
    const said = turnRuns.findLast(run => run.kind !== "settle") ?? r;
    const u = turns.store.user(user);
    const [turnSummary, inventory, promises, enginePermission, story, record, open, turnChanges, turnTold, turnCarried, requests, feedback,
      turnWhole, emptyReply, lore, runViews, prompt] = await Promise.all([
      Promise.all([jobsUnder(user, folders), weighedUnder(user, folders), callsByTurn(user, folders)]).then(
        ([jobs, weighed, calls]) => summary(user, chat, r, turnRuns, jobs, weighed, calls)),
      Promise.all([folderOf(r), toldOf(turns.store.db, user, r.turn)]).then(([{ scope, folder }, toldRows]) =>
        collectTurnPictures({ chat: r.chat, turn: r.turn, primaryScope: scope, primaryFolder: folder, records, toldRows,
          files: turns.files, verifyFiles: !newest && traceMode === "all" })),
      turns.ledger.readPromises(user, r.chat, r.turn).catch(() => []),
      turnSettings(turns.files, { user, chat: r.chat, session: r.session, turn: r.turn }, turns.env.log)
        .then(s => s.permissions.engine).catch(() => undefined),
      storyAt(u, r.chat, r.turn).then(at => StoryRecord.read(turns.store, user, at)),
      turnRecordFields(turns.store, { user, chat: r.chat, session: r.session, turn: r.turn }),
      u.unsettledOf(r.chat, r.turn), changesByLane(user, r.turn), toldTo(user, { turn: r.turn }), carriedOf(user, r.turn),
      turns.requests.ofTurn(user, r.turn, turnRow.message), feedbackAsked(user, r.chat, r.turn),
      turnWholeFiles(turns.store.db as PgDb, user, r.turn), turns.lane.emptyReplyLeft(user, r.turn), keptLore(r),
      runsOf(turnRuns, runs, within), turns.prompts.located(user, r.turn),
    ]);
    const quests = questsTouchedOf(story, r.turn);
    const threads = threadsTouchedOf(story, r.turn);
    const unsettled = open.map(item => ({ change: changeOf(item.change), lane: item.change.lane, turn: item.turn, about: item.about, why: item.why }));
    const runsInReply = new Set(runViews.map(row => row.run));
    return {
      ...turnSummary,
      chat: r.chat,
      intent: turnRow?.intent ?? null,
      reply: { text: said.reply, progress: [...said.progress] },
      emptyReply,
      error: said.error,
      // On newest, the run records already carry each trace event. Keep any unassigned events here.
      trace: newest ? records.filter(rec => within(rec) && !runsInReply.has(rec.run)) : records.filter(within),
      lore, runs: runViews, prompt, asked: [...requests, ...feedback],
      record,
      found: foundTools(records),
      todos: openTodos(records),
      changes: turnChanges,
      unsettled,
      told: turnTold,
      carried: turnCarried,
      card: `/api/v1/chats/${encodeURIComponent(r.chat)}/turns/${encodeURIComponent(r.turn)}/card`,
      quests,
      threads,
      pictures: {
        kept: inventory.kept.map(({ path, route, mimeType, bytes, width, height, connection, model, prompt, said: pictureSaid, by, forReply, missing }) => ({
          path,
          route,
          mimeType,
          bytes,
          ...(width !== undefined ? { width } : {}),
          ...(height !== undefined ? { height } : {}),
          ...(connection !== undefined ? { connection } : {}),
          ...(model !== undefined ? { model } : {}),
          ...(prompt !== undefined ? { prompt } : {}),
          ...(pictureSaid !== undefined ? { said: pictureSaid } : {}),
          ...(by !== undefined ? { by } : {}),
          forReply,
          missing,
        })),
        lost: inventory.lost,
      },
      wholeFiles: turnWhole,
      ...(enginePermission !== undefined ? { enginePermission } : {}),
      promises,
    };
  };

  /** The open quests a turn touched, read along its own line: one it opened, called a stage of or wrote anything of. */
  const questsTouchedOf = (record: StoryRecord, turn: string): { id: string; name: string; kind: string }[] => {
    const { quests: slice } = record;
    return Object.values(slice.quests).flatMap((q) => {
      const marks = marksOf(slice, q.id);
      const touched = q.opened === turn || q.touched === turn || marks.touched === turn || q.rows.some((row) => row.turn === turn);
      return marks.closed === null && touched ? [{ id: q.id, name: q.name, kind: q.kind }] : [];
    });
  };

  /** The threads a turn touched that stay open, read along its own line: one it opened or wrote anything of, with its words, state and stakes. */
  const threadsTouchedOf = (record: StoryRecord, turn: string): { id: string; text: string | null; state: string | null; stakes: string | null }[] => {
    const said = (value: JsonValue | undefined): string | null => (typeof value === "string" ? value : null);
    return record
      .of("thread")
      .filter((t) => t.closedBy === null && (t.opened === turn || t.touched === turn || t.rows.some((row) => row.turn === turn)))
      .map((t) => ({ id: t.id, text: said(t.fields.text), state: said(t.fields.state), stakes: said(t.fields.stakes) }));
  };
  return {
    notJoined,
    turnOf,
    filesOf,
    read: turnRead,
    /**
     * A chat's turns, newest first, each with what its runs spent together, the jobs its runs started, what the kept rows of its calls
     * weigh, and each of its runs by itself; `before` is a turn's id, and older ones follow it. Where the chat holds more than one reality,
     * how many and the scene's beside them, which the World page offers its realities on.
     */
    async list(user: string, chat: string, ask: { limit?: number | undefined; before?: string | undefined }, signal?: AbortSignal) {
      const { turnsPage } = await turnSettings(turns.files, { user, chat, session: NO_SESSION }, turns.env.log);
      const limit = Math.min(ask.limit ?? turnsPage.size, turnsPage.most);
      if (ask.before !== undefined) await notJoined(user, chat, ask.before);
      await turns.calls.settled();
      const weights = await deps.weights(user);
      signal?.throwIfAborted();
      const live = turns.runs.ofChat(user, chat).map((r): ListedRun => ({
        id: r.id, turn: r.turn, held: r.held, kind: r.kind, status: r.status, error: r.error, usage: r.usage,
        ...(r.usageCostKnown === undefined ? {} : { usageCostKnown: r.usageCostKnown }), traceRun: r.traceRun, ...momentsOf(r),
      }));
      const briefChars = Number(deps.shared().value(PAGE_SETTINGS.find(s => s.key === "pages.briefChars")!));
      const input = { user, chat, limit, before: ask.before, weights, live, briefChars };
      await prepareHead(turns.store, user, chat);
      return await projectTurnPage(turns.store, () => projected(turns.store, user, chat), input);
    },
    /** The whole of a turn's folder, every level down, each entry with its size; none for a turn that has no folder. */
    async files(user: string, chat: string, turn: string) {
      const { scope, folder } = await filesOf(user, chat, turn);
      if (folder === null) return { files: [] as TurnFileEntry[] };
      // The whole folder, every level down: it holds what one turn wrote. Where the file host stopped short of it, what it found is
      // listed and how it stopped is said.
      const found = await turns.files.find(scope, { by: "list", path: folder, depth: Number.POSITIVE_INFINITY, limit: Number.POSITIVE_INFINITY });
      const listed = (found.status === "found" ? found.hits : [])
        .filter((hit) => hit.path.startsWith(folder) && hit.path.length > folder.length)
        .map((hit) => ({ name: hit.path.slice(folder.length).replace(/\/$/, ""), bytes: hit.bytes ?? 0, folder: hit.type === "folder" }));
      const files: TurnFileEntry[] = turns.app ? await turns.app.workers.run("turnTotals", listed)
        : (await import("../app/workers/tasks")).TASKS.turnTotals(listed);
      const stopped = found.status === "found" ? found.stopped : undefined;
      if (!stopped) return { files };
      const { large, cut, ...rest } = stopped;
      return { files, stopped: { ...rest, large: typeof large === "number" ? { files: large, bytes: 0 } : large,
        cut: typeof cut === "number" ? { lines: cut, chars: 0 } : cut } };
    },
    /** Stops a turn going on now (or, with `{ only: "owed" }`, only its post-reply owed pieces); says whether anything was stopped. */
    async stop(user: string, chat: string, turn: string, options?: StopTurnOptions) {
      await turnOf(user, chat, turn);
      return { stopped: await turns.lane.stop(user, turn, options) };
    },
    /** Settle now: a run on the chat's newest turn that writes nothing into the chat; the turn and the run begun, or a refusal in the turn-errors part's words (409). */
    async settle(user: string, chat: string) {
      const settling = await turns.lane.settle(user, chat);
      if ("refused" in settling) throw new RouteError(409, settling.refused);
      return settling;
    },
    /** The chat's turns that stopped before they finished and can be gone on with, the newest first; or one of them. */
    async halted(user: string, chat: string, turn?: string) {
      if (turn !== undefined) await notJoined(user, chat, turn);
      return { halted: (await turns.lane.halted(user, chat, turn)).map((found) => haltedShownOf(found.row, found.resumable)) };
    },
    /** Goes on with a stopped turn (Resume): Lumiverse is asked for the reply again, which goes on with the turn's work; or why nothing began. */
    async goOn(user: string, chat: string, turn: string, ask: Infer<typeof goOnAsk>) {
      await notJoined(user, chat, turn);
      return await turns.lane.goOn(user, chat, turn, ask);
    },
    /** Lets a stopped turn go (Discard this attempt): an attempt that saved nothing is dropped with what it staged. */
    async letGo(user: string, chat: string, turn: string) {
      await notJoined(user, chat, turn);
      return { let: await turns.lane.letGo(user, chat, turn) };
    },
    /** One file of a turn's folder, by its path below the folder, as text; no path leaves the folder. */
    async file(user: string, chat: string, turn: string, path: string) {
      const { scope, folder } = await filesOf(user, chat, turn);
      const name = fileName(path);
      const read = folder === null ? null : await turns.files.read(scope, `${folder}${name}`);
      if (folder === null || read?.status !== "read" || !read.path.startsWith(folder)) throw new RouteError(404, `Turn ${turn}'s folder has no file ${name}.`);
      return { name, text: read.text };
    },
    /** One model call's request, by its file below the turn's folder (a run's `requests`), rebuilt exactly as it was sent; where it cannot be, it says so and shows nothing. */
    async request(user: string, chat: string, turn: string, path: string) {
      const { scope, folder } = await filesOf(user, chat, turn);
      const name = fileName(path);
      const rebuilt = folder === null ? undefined : await turns.harness.rebuildRequest(scope, `${folder}${name}`);
      if (rebuilt === undefined) throw new RouteError(404, `Turn ${turn}'s folder has no request ${name}.`);
      return rebuilt.same ? { name, same: true, messages: rebuilt.messages, tools: rebuilt.tools } : { name, same: false, messages: [], tools: [] };
    },
    /** The structured ledger for one turn, with no trace embedded (4.56). */
    async ledger(user: string, chat: string, turn: string) {
      await turnOf(user, chat, turn);
      return await turns.ledger.read(user, chat, turn);
    },
    /** Strikes one `friction` fault line from `turn`'s ledger on the user's word (§4.11, task 4.70 (c)). */
    async strikeFault(user: string, chat: string, turn: string, faultId: string) {
      await turnOf(user, chat, turn);
      const struck = await turns.ledger.strikeFriction(user, turn, faultId);
      if (!struck) throw new RouteError(404, `Turn ${turn} has no engine fault ${faultId}.`);
      return { struck, fault: faultId };
    },
    /** One piece's trace records alone, read on demand by piece id (4.56 (e)); optional `tail` caps the response to the newest N records. */
    async pieceTrace(user: string, chat: string, turn: string, pieceId: string, tail?: number) {
      const r = await turnOf(user, chat, turn);
      const piece = await turns.ledger.pieceOf(user, turn, pieceId);
      if (piece === null) throw new RouteError(404, `Turn ${turn} has no piece ${pieceId}.`);
      const folders = playedUnder(r.turn, await turns.runs.ofTurn(user, r.turn));
      let raw: TraceRecord[] = [];
      if (r.session !== CARRIED_SESSION) {
        for (const each of folders) {
          raw = await turns.trace.records({ user, chat: r.chat, session: r.session, turn: each }, piece.run);
          if (raw.length > 0) break;
        }
      }
      const records = raw
        .filter((rec) => rec.run === piece.run && rec.agent?.id === piece.agent)
        .sort((a, b) => a.at - b.at || a.seq - b.seq);
      if (tail !== undefined) {
        const truncated = records.length > tail;
        const trace = truncated ? records.slice(-tail) : records;
        return { piece: piece.id, run: piece.run, agent: piece.agent, trace, total: records.length, truncated };
      }
      return { piece: piece.id, run: piece.run, agent: piece.agent, trace: records };
    },
    /** Reads bytes of a kept picture belonging to `turn`, verifying ownership, picture membership, and allowed picture MIME type. */
    async picture(user: string, chat: string, turn: string, path: string): Promise<{ bytes: Uint8Array; mimeType: string }> {
      const sub = cleanPicturePath(path);
      if (sub === null) throw new RouteError(400, "A picture path stays inside the turn's output or session folder and cannot leave it.");
      const r = await turnOf(user, chat, turn);
      if (r.session === CARRIED_SESSION) throw new RouteError(404, `Turn ${turn} has no kept picture ${sub}.`);
      const folders = playedUnder(r.turn, await turns.runs.ofTurn(user, r.turn));
      const records = (await Promise.all(folders.map((each) => turns.trace.records({ user, chat: r.chat, session: r.session, turn: each })))).flat().sort((a, b) => a.at - b.at || a.seq - b.seq);
      const { scope, folder } = await folderOf(r);
      const toldRowsList = await toldOf(turns.store.db, user, r.turn);
      const inventory = await collectTurnPictures({ chat: r.chat, turn: r.turn, primaryScope: scope, primaryFolder: folder, records, toldRows: toldRowsList, verifyFiles: false });
      const matched = inventory.kept.find((k) => k.sub === sub || k.path === sub);
      if (matched === undefined) throw new RouteError(404, `Turn ${turn} has no kept picture ${sub}.`);
      const places = await turns.files.places(scope);
      const inTurn = places.turn !== undefined && matched.path.startsWith(`${places.turn}output/`);
      const inSession = places.session !== undefined && matched.path.startsWith(places.session);
      if (!inTurn && !inSession) throw new RouteError(404, `Turn ${turn} has no kept picture ${sub}.`);
      const read = await turns.files.readBytes!(scope, matched.path);
      if (read.status !== "bytes") throw new RouteError(404, `Turn ${turn}'s kept picture ${sub} is missing from storage.`);
      const mimeType = safePictureMime(read.data, matched.mimeType);
      if (mimeType === null) throw new RouteError(415, "That file is not a supported picture.");
      return { bytes: read.data, mimeType };
    },
  };
}

/** What the turn routes read of a chat's turns, as functions (`turnOps`). */
export type TurnOps = ReturnType<typeof turnOps>;

export function turnRoutes(deps: TurnRoutesDeps) {
  const { turns } = deps;

  const ops = turnOps(deps);
  const { notJoined, turnOf, read: turnRead } = ops;

  const runQuery = {
    run: shape.optional(shape.text(), "One of the turn's runs, by RPH's own id for it (its records' `run`), that `from` counts in; the turn's first when left out. Every record of each run that began after it is given whole."),
    from: shape.optional(shape.whole({ least: 1 }), "The named run's records are given from the one with this number; 1 when left out."),
    trace: shape.optional(shape.oneOf("all", "line", "none"), 'Which trace records to include: "all" (default) returns the full trace; "line" returns only run/agent lifecycle records needed for the chat activity line without model traffic; "none" omits trace records.'),
  };

  return [
    route({
      method: "GET",
      path: "/api/v1/chats",
      access: "page",
      group: "chats",
      does: "The chats RPE played, the most recently played first, then the chats its store holds that it has not played (one a migration carried, one a world was attached to, one where something of it was kept before its first turn: a change, a setting, a job), by name. A chat a page only read is not among them.",
      reply: chatsReply,
      // The one list of chats, which the Assistant's `chats_list` reads too (`chats.ts`).
      handle: async ({ user }) => ({ chats: await listChats(turns, user, deps.chatName) }),
    }),
    route({
      method: "GET",
      path: "/api/v1/chats/:chat/turns",
      access: "page",
      group: "turns",
      does: "A chat's turns, newest first, each with what its runs spent together, the jobs its runs started with what each spent, what the kept rows of its calls weigh, and each of its runs by itself (its kind, where it stands, its error, its moments and its own spend); `before` is a turn's id, and older ones follow it. The settings `turns.page` and `turns.maxPage` give a page's length.",
      query: {
        limit: shape.optional(shape.whole({ least: 1 }), "How many turns to give: the setting `turns.page` when left out, and at most `turns.maxPage`."),
        before: shape.optional(shape.turnId(), "A turn's id: the turns older than it are given."),
      },
      reply: turnsReply,
      joined: true,
      handle: ({ user, params, query, signal }) => ops.list(user, params.chat, query, signal),
    }),
    route({
      method: "GET",
      path: "/api/v1/chats/:chat/turns/:turn",
      access: "page",
      group: "turns",
      does: "One turn, read on from where a page has read to: its intent record, what went to the chat, the lore of its prompt, its runs' records from the record numbered `from` of the run named, each of its runs, and all it holds besides (its prompt by slice, what he asked for, the Author's record, the tools it found, its changes by lane, open todo items, what it was told, and the old engine's record of a carried turn).",
      query: runQuery,
      reply: turnReply,
      joined: true,
      handle: ({ user, params, query }) => turnRead(user, params.chat, params.turn, query.run, query.from ?? 1, query.trace ?? "all"),
    }),
    route({
      method: "GET",
      path: "/api/v1/chats/:chat/turns/:turn/ledger",
      access: "page",
      group: "turns",
      does: "One turn's structured ledger alone, with no trace embedded: message, outline from `turn.outlineWindow`, pieces tagged with the turn, deduplicated usage, inter-session speech, reply parts, beat hours and spots, owed items resolved against the chat's path, promises read from the store, and engine fault lines.",
      reply: turnLedgerReply,
      joined: true,
      handle: ({ user, params }) => ops.ledger(user, params.chat, params.turn),
    }),
    route({
      method: "POST",
      path: "/api/v1/chats/:chat/turns/:turn/faults/:fault/strike",
      access: "page",
      group: "turns",
      does: "Strikes one engine fault line recorded via `friction` from a turn's ledger on the user's word.",
      reply: strikeFaultReply,
      joined: true,
      handle: ({ user, params }) => ops.strikeFault(user, params.chat, params.turn, params.fault),
    }),
    route({
      method: "GET",
      path: "/api/v1/chats/:chat/turns/:turn/pieces/:piece/trace",
      access: "page",
      group: "turns",
      does: "One piece's trace records alone, read on demand by the piece id shown on the turn's ledger.",
      query: {
        tail: shape.optional(shape.whole({ least: 1 }), "When set, return at most the last `tail` trace records of this piece, with `total` and `truncated` indicating whether earlier records were omitted."),
      },
      reply: pieceTraceReply,
      joined: true,
      handle: ({ user, params, query }) => ops.pieceTrace(user, params.chat, params.turn, params.piece, query.tail),
    }),
    route({
      method: "POST",
      path: "/api/v1/chats/:chat/turns/:turn/improvised/:id",
      access: "page",
      group: "turns",
      does: "Accepts, mends, or strikes an improvised item recorded during a turn (or from its chat chip): accept clears the improvised mark, mend updates its fields and clears the mark, and strike removes or drops the improvised record from state.",
      body: improvisedActionAsk,
      reply: improvisedActionReply,
      joined: true,
      handle: async ({ user, params, body }) => {
        const store = turns.store.user(user);
        const turnId = params.turn === "-" ? "" : params.turn;
        if (turnId !== "" && (await store.turn(turnId))?.chat === params.chat) await notJoined(user, params.chat, turnId);
        const id = Number(params.id);
        if (!Number.isInteger(id) || id < 0) throw new RouteError(400, `Invalid improvised item id ${params.id}.`);
        const result = await turns.improvised.act(user, params.chat, turnId, id, {
          action: body.action,
          ...(body.name !== undefined ? { name: body.name } : {}),
          ...(body.description !== undefined ? { description: body.description } : {}),
          ...(body.text !== undefined ? { text: body.text } : {}),
          ...(body.value !== undefined ? { value: body.value } : {}),
          ...(body.fields !== undefined ? { fields: body.fields as Record<string, JsonValue> } : {}),
        });
        if (result === null) throw new RouteError(404, `No improvised item ${id} was found on turn ${params.turn} of chat ${params.chat}.`);
        return result;
      },
    }),
    route({
      method: "POST",
      path: "/api/v1/chats/:chat/turns/:turn/objections/:id",
      access: "page",
      group: "turns",
      does: "Answers a person's objection when `cast.objections` is `ask`: keeps it as theirs (`keep`) or asks the Co-writer to have that part written again (`revise`).",
      body: objectionActionAsk,
      reply: objectionActionReply,
      joined: true,
      handle: async ({ user, params, body }) => {
        const turnId = params.turn === "-" ? "" : params.turn;
        if (turnId !== "" && (await turns.store.user(user).turn(turnId))?.chat === params.chat) await notJoined(user, params.chat, turnId);
        const resolved = await turns.ledger.resolveObjection(user, params.chat, turnId, params.id, body.action);
        if (resolved === null) throw new RouteError(404, `No objection ${params.id} was found on chat ${params.chat}.`);
        return { id: resolved.id, who: resolved.who, words: resolved.words, status: resolved.status };
      },
    }),
    route({
      method: "POST",
      path: "/api/v1/chats/:chat/understudy/seen",
      access: "page",
      group: "turns",
      does: "Marks the chat's first-turn understudy notice chip as seen.",
      reply: understudySeenReply,
      handle: async ({ user, params }) => {
        await turns.ledger.markUnderstudyNoticeSeen(user, params.chat);
        return { seen: true };
      },
    }),
    route({
      method: "GET",
      path: "/api/v1/chats/:chat/newest",
      access: "page",
      group: "turns",
      does: "The newest turn on the chat's path in one read, as the turn's own route gives it: a turn going on now, else the newest of the chat's own on its path, however far back it was swiped.",
      query: runQuery,
      reply: turnReply,
      handle: async ({ user, params, query }) => {
        const going = turns.runs.ofChat(user, params.chat).sort((a, b) => b.received - a.received)[0];
        const newest = going?.turn ?? (await turns.store.db.get<{ id: string }>(
          `SELECT t.id FROM chat c
           CROSS JOIN LATERAL jsonb_array_elements(public.rpe_try_jsonb(c.path)) WITH ORDINALITY AS p(entry, n)
           JOIN turn t ON t."user" = c."user" AND t.chat = c.id AND t.id = p.entry->>'turn'
           WHERE c."user" = $1 AND c.id = $2 AND p.entry->>'node' IS NOT NULL ORDER BY p.n DESC LIMIT 1`,
          [user, params.chat]))?.id;
        if (newest === undefined) throw new RouteError(404, `Chat ${params.chat} has no turn of its own on its path.`);
        return turnRead(user, params.chat, newest, query.run, query.from ?? 1, query.trace ?? "all", true);
      },
    }),
    route({
      method: "POST",
      path: "/api/v1/chats/:chat/turns/:turn/stop",
      access: "page",
      group: "turns",
      does: "Stops a turn going on now (or, with only=owed, only its post-reply owed work); says whether anything was stopped.",
      query: {
        ...turnPressQuery,
        only: shape.optional(shape.oneOf("owed"), 'When "owed", stops only post-reply owed pieces tagged with this turn.'),
        atNextRequest: shape.optional(shape.yesNo(), "When true, stops each piece before its next model request, keeping the call in flight."),
      },
      reply: shape.named(stopReply.name!, stopReply.doc!, shape.object({ stopped: shape.yesNo(), receipt: shape.optional(receiptShape) })),
      joined: true,
      handle: async call => {
        const { user, params: { chat, turn } } = call;
        const { only, atNextRequest, ...observation } = call.query;
        const press = queryPress(observation, chat, turn);
        if (!press) {
          // An unobserved whole-turn Stop would cancel the adapter before the registered owner could refuse it.
          return ops.stop(user, chat, turn, only === undefined && atNextRequest === undefined ? undefined : call.query);
        }
        if (only !== undefined || atNextRequest !== undefined || !press.run?.trim() || !press.attempt?.trim() ||
            press.confirmTurn !== turn) throw new RouteError(400, "invalid");
        await turnOf(user, chat, turn);
        const { receipt, done } = await steerOps(turns).page(call, { kind: "stopTurn", run: press.run }, press);
        return { stopped: receipt.state === "effective" && done === true, receipt };
      },
    }),
    route({
      method: "POST",
      path: "/api/v1/chats/:chat/settle",
      access: "page",
      group: "turns",
      does: "Record now: begins whatever the chat's newest turn still owes (or on legacy whole-file definitions, runs a settle run on the newest turn that writes nothing into the chat); answers the turn and the run begun, or a refusal in the turn-errors part's words.",
      reply: settleReply,
      // The run begins and goes on after the answer, which names it; a refusal is told in the turn-errors part's words.
      handle: ({ user, params }) => ops.settle(user, params.chat),
    }),
    route({
      method: "GET",
      path: "/api/v1/chats/:chat/next-message",
      access: "page",
      group: "turns",
      does: "The chat's current next-message gate when a message arrived while an earlier turn's owed work was still being recorded, or null when none is waiting.",
      reply: nextMessageReply,
      handle: ({ user, params }) => {
        const p = turns.nextMessage.pending(user, params.chat);
        return {
          pending:
            p === null
              ? null
              : { id: p.id, state: p.state, owed: p.owed, behind: p.behind, turns: p.turns, askedAt: p.askedAt },
        };
      },
    }),
    route({
      method: "POST",
      path: "/api/v1/chats/:chat/next-message/answer",
      access: "page",
      group: "turns",
      does: "Delivers the player's answer (wait or go on, optionally saving turn.onNextMessage) to a waiting next-message chip.",
      body: nextMessageAnswerAsk,
      reply: nextMessageAnswerReply,
      handle: ({ user, params, body }) => turns.nextMessage.answer(user, params.chat, body.choice, body.remember === true),
    }),
    route({
      method: "GET",
      path: "/api/v1/chats/:chat/halted",
      access: "page",
      group: "turns",
      does: "The chat's turns that stopped before they finished and whose work can be gone on with, the newest first, each as RPH keeps it: why it stopped, the error's own words, the work that stands, its lead, and the points it can go back to. One RPH no longer keeps is let go as it is read.",
      reply: haltedReply,
      handle: ({ user, params }) => ops.halted(user, params.chat),
    }),
    route({
      method: "GET",
      path: "/api/v1/chats/:chat/turns/:turn/halted",
      access: "page",
      group: "turns",
      does: "One turn of the chat that stopped before it finished, as the chat's list gives it; an empty list where it cannot be gone on with.",
      reply: haltedReply,
      joined: true,
      handle: ({ user, params }) => ops.halted(user, params.chat, params.turn),
    }),
    route({
      method: "POST",
      path: "/api/v1/chats/:chat/turns/:turn/go-on",
      access: "page",
      group: "turns",
      does: "Goes on with a turn that stopped before it finished (Resume): Lumiverse is asked for the chat's reply again, as a continue of the message that holds what went out where it still shows it, else a regenerate of it, or a reply after the player's message where it is gone; the request it sends goes on with the turn's work, on another connection, model or effort, from an earlier point, with more of its limits, or with steer words for the Author, as the body says. Answers the generation begun, or why nothing began.",
      body: goOnAsk,
      reply: goOnReply,
      joined: true,
      handle: ({ user, params, body }) => ops.goOn(user, params.chat, params.turn, body),
    }),
    route({
      method: "POST",
      path: "/api/v1/chats/:chat/turns/:turn/let-go",
      access: "page",
      group: "turns",
      does: "Lets a turn that stopped before it finished go (Discard this attempt): an attempt that saved nothing is dropped with its changes that were not yet applied, and its empty reply taken away where lumiverse.reply.removeEmpty is on; one whose reply went out in part keeps that reply and its changes. Says whether the turn was kept to go on with.",
      reply: letGoReply,
      joined: true,
      handle: ({ user, params }) => ops.letGo(user, params.chat, params.turn),
    }),
    route({
      method: "GET",
      path: "/api/v1/chats/:chat/turns/:turn/files",
      access: "page",
      group: "turns",
      does: "The whole of a turn's folder, every level down, each entry with its size; none for a turn that has no folder.",
      reply: folderReply,
      joined: true,
      handle: ({ user, params }) => ops.files(user, params.chat, params.turn),
    }),
    route({
      method: "GET",
      path: "/api/v1/chats/:chat/turns/:turn/files/*",
      access: "page",
      group: "turns",
      does: "One file of a turn's folder, by its path below the folder, as text; no path leaves the folder.",
      reply: fileReply,
      joined: true,
      handle: ({ user, params }) => ops.file(user, params.chat, params.turn, params["*"]),
    }),
    route({
      method: "GET",
      path: "/api/v1/chats/:chat/turns/:turn/requests/*",
      access: "page",
      group: "turns",
      does: "One model call's request, by its file below the turn's folder (a run's `requests`), rebuilt exactly as it was sent; where it cannot be, it says so and shows nothing.",
      reply: requestReply,
      joined: true,
      handle: ({ user, params }) => ops.request(user, params.chat, params.turn, params["*"]),
    }),
    rawRoute({
      method: "GET",
      path: "/api/v1/chats/:chat/turns/:turn/pictures/*",
      access: "page",
      group: "turns",
      does: "Reads bytes of a picture kept during a turn of the chat.",
      answers: "the picture's bytes with verified image content-type and nosniff; 400 for an unsafe path, 404 when not kept for this turn or missing",
      joined: true,
      raw: async (_request, { user, params }) => {
        const pic = await ops.picture(user, params.chat, params.turn, params["*"]);
        return new Response(new Uint8Array(pic.bytes), {
          headers: { "content-type": pic.mimeType, "x-content-type-options": "nosniff", "cache-control": "private, no-store" },
        });
      },
    }),
    route({
      method: "GET",
      path: "/api/v1/chats/:chat/world",
      access: "page",
      group: "state",
      does: "The world's tree for a chat: the level asked for, then each level below it to the depth asked for, at the chat's head or as it stood at a turn; in the scene's reality, or one the page looks into.",
      query: {
        at: shape.optional(shape.text(), `The level to start at, by its ref; \`${WORLD_VIEW.at}\` when left out.`),
        depth: shape.optional(shape.whole({ least: 0 }), `How many levels below it to give; ${WORLD_VIEW.depth} when left out.`),
        values: shape.optional(valuesShown, `Which values each level carries: none, its own, or all; \`${WORLD_VIEW.values}\` when left out.`),
        turn: shape.optional(shape.turnId(), "A turn's id: the world as it stood at that turn; left out, at the chat's head."),
        reality: shape.optional(shape.text(), "A reality the chat holds, by its id: the world as it is there, which the page only looks at. Left out, the scene's."),
      },
      reply: worldReply,
      joined: true,
      async handle({ user, params, query }) {
        const turn = query.turn ?? null;
        if (turn === null) await prepareHead(turns.store, user, params.chat);
        const store = turns.store.user(user);
        if (turn !== null && (await store.turn(turn))?.chat !== params.chat) throw new RouteError(404, `Chat ${params.chat} has no turn ${turn}.`);
        if (turn !== null) await notJoined(user, params.chat, turn);
        const values: ValuesShown = query.values ?? WORLD_VIEW.values;
        const depth = query.depth ?? WORLD_VIEW.depth;
        const state = turn === null ? await projected(turns.store, user, params.chat) : (await store.stateAt(turn)).state;
        const shown = query.reality === undefined ? state : stateIn(state, params.chat, query.reality, turns.store.env.worlds);
        await store.loadWorld(shown.world.revision);
        const view = turns.store.viewOf(shown);
        const at = query.at ?? WORLD_VIEW.at;
        const ref = view.resolve(at);
        if (ref === null) throw new RouteError(404, `Nothing in the world of chat ${params.chat} is called ${at}.`);
        // The level asked for, then each level below it to the depth asked for, each with the values asked for. One who travelled from the
        // reality the tree is of is away there, named with the reality they went to, as Browse's row names it.
        let names: ReadonlyMap<string, string> | null = null;
        const awayOf = (node: NodeView): { away?: string } => {
          const went = node.kind === "entity" ? awayTo(view.state.world.entities[node.ref.slice("entity:".length)]) : null;
          if (went === null) return {};
          names ??= new Map(realitiesShown(view.state, turns.store.env.worlds).map((r) => [r.id, r.name]));
          return { away: names.get(went) ?? went };
        };
        const nodes: (NodeView & { away?: string })[] = [];
        const walk = (level: string, down: number): void => {
          const node = view.node(level);
          if (node === null) return;
          nodes.push({ ...node, values: values === "none" ? [] : view.values(level, values === "all"), ...awayOf(node) });
          if (down < depth) for (const child of node.children) walk(child, down + 1);
        };
        walk(ref, 0);
        return { at: ref, nodes };
      },
    }),
    route({
      method: "GET",
      path: "/api/v1/chats/:chat/whole-files",
      access: "page",
      group: "turns",
      does: "Whether a chat's turn is currently waiting on the user's choice about whole-file definitions from an earlier build.",
      reply: wholeFilesWaitingReply,
      handle: async ({ user, params }) => {
        const w = await turns.wholeFiles.waiting(user, params.chat);
        return w === null ? { waiting: false, names: [], items: [] } : { waiting: true, names: w.names, items: w.items };
      },
    }),
    route({
      method: "POST",
      path: "/api/v1/chats/:chat/whole-files/answer",
      access: "page",
      group: "turns",
      does: "Answers the first-message whole-file definition question for a chat: bring clean files up to date, or play as they are.",
      body: wholeFilesAnswerBody,
      reply: wholeFilesAnswerReply,
      handle: async ({ user, params, body }) => await turns.wholeFiles.answer(user, params.chat, body.choice),
    }),
    ...requestRoutes(turns),
    ...promptRoutes(turns),
    ...stateRoutes(turns),
    ...worldRoutes(turns),
    ...givenRoutes(turns),
    ...activityRoutes(turns),
    ...windowRoutes(turns),
    ...artifactRoutes(turns),
    paneCatalog(turns),
    ...sceneRoutes(readOwnerScene(turns)),
    ...liveRoutes(turns),
    ...rulesRoutes(turns),
    ...reviewRoutes(turns, deps.shared),
    ...replyRoutes(turns),
  ] as const;
}
