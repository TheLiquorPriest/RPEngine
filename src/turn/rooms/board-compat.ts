// PLAN §3. Live and recorded runs share an owner, a scope and a generation.
import { type App, type CallAuth, RouteError } from "../../app";
import type { RunView } from "../../shared/api";
import type { BoardPath, BoardRead, BoardRange, BoardRun } from "../../shared/board";
import type { Run, Runs } from "../runs";
import type { Turns } from "../lane";
import { digest, requireEvidence } from "../evidence/scope";

export function authenticated(app: App, auth: CallAuth): boolean {
  const { user, credential } = auth;
  if (auth.listener !== "tcp" || auth.access !== "page" || !credential || user !== app.auth.owner || user !== app.config.lumiverse.user) return false;
  const { kind, hash, madeBy, until } = credential;
  return (kind === "web" || kind === "page") && !!madeBy && madeBy !== "mcp server"
    && app.auth.holdOf(hash) === until && !!app.db.query(
      "SELECT 1 FROM page_token WHERE user=? AND hash=? AND kind=? AND made_by=? AND expires IS ?"
    ).get(user, hash, kind, madeBy, until);
}

/** The route already authenticated the caller. Recheck its lifetime at
 * each read and immediately before handing a control to Harness. */
export function ownerPage(app: App, auth: CallAuth, user: string, signal: AbortSignal) {
  signal.throwIfAborted();
  requireEvidence(user === auth.user && authenticated(app, auth), "forbidden");
  requireEvidence(!app.builds.barred && !app.builds.stopping.aborted, "unavailable");
}

export function ownerScope({ user, session, chat, turn }: { user: string; session: string; chat?: string; turn?: string }) {
  requireEvidence(chat !== undefined || turn === undefined, "forbidden");
  const host = "rpe";
  const space = digest([host, user, chat ?? null]);
  const generation = digest(["local", space]);
  const path: BoardPath = { space, branch: chat ?? space, epoch: generation, ...(turn && { turn }) };
  const grant = { space, kind: "local", id: user, rev: generation, digest: digest([path, session, user]) };
  return { user, chat, session, turn, host, principal: user, generation, path, grant };
}

export function turnAttempt(runs: Runs, view: RunView) {
  const { user, chat, session, turn } = view.scope;
  if (!turn || !chat || view.what !== "turn" && view.what !== "stretch") return;
  const active = runs.running(user, turn);
  const sessions = view.sessions.filter(s => s.key === active?.lead);
  if (view.what === "stretch" || sessions.length) {
    if (sessions.length !== 1 || !sessions[0].stretch.trim()
      || !view.agents.some(a => a.id === sessions[0].agent && a.key === sessions[0].key)) return;
  }
  if (active && active.user === user && active.chat === chat && active.session === session && active.turn === turn
    && active.traceRun === view.run && active.status === "running" && active.ended === null && !active.stop.signal.aborted)
    return active;
}

export function livePress(view: RunView, active?: Run) {
  const { generation, path } = ownerScope(view.scope);
  const { chat, turn } = view.scope;
  return { chat: chat ?? null, turn, run: view.run, generation: view.generation ?? generation,
    epoch: path.epoch, attempt: active?.id ?? path.attempt ?? (view.what === "job" ? view.generation ?? generation : undefined),
    rev: active ? digest([view, active.id, active.generation, active.finished, active.lead ?? null]) : view.rev ?? digest(view) };
}


type Query = { chat: string | null; turn?: string; run?: string; session?: string; generation?: string };
type Page = { cursor?: string; seqs?: string; from?: number; agent?: string };
type Range = Pick<BoardRange, "from" | "to" | "agent" | "field" | "attempt" | "seq" | "call" | "cursor"> & { rev?: string };

export function boardReader(turns: Turns, auth: CallAuth, signal: AbortSignal, q: Omit<Query, "chat"> & { chat?: string }) {
  const { user } = auth;
  signal.throwIfAborted();
  if (!authenticated(turns.app, auth)) throw new RouteError(403, "forbidden");
  if (q.turn && (!q.chat || turns.store.user(user).turn(q.turn)?.chat !== q.chat)) throw new RouteError(404, "missing");
  if (q.chat && turns.store.user(user).chat(q.chat)?.deleted !== null) throw new RouteError(404, "missing");
  const { path: scope } = ownerScope({ user, ...q, session: q.session ?? "" });
  const target = q.run && q.session && q.generation ? { run: q.run, session: q.session, generation: q.generation } : undefined;
  if (q.run && !target) throw new RouteError(400, "invalid");
  return { user, chat: q.chat ?? null, scope, access: digest([user, auth.credential?.hash ?? null]), target,
    expires: auth.credential?.until ?? undefined };
}

function checkSize(turns: Turns, answer: unknown) {
  if (Buffer.byteLength(JSON.stringify(answer)) > turns.app.config.live.boardReadBytes) throw new RouteError(413, "oversize");
}

export const readBoard = (turns: Turns) => async (auth: CallAuth, signal: AbortSignal, q: Query, page: Page): Promise<BoardRead> => {
  const { user } = auth, chat = q.chat ?? undefined;
  const { access, scope } = boardReader(turns, auth, signal, { chat, turn: q.turn });
  const { epoch } = scope;
  const { boardReadRows: limit } = turns.app.config.live;
  const active = turns.harness.live.running(user).filter(r => r.scope.chat === chat && (!q.turn || q.turn === r.scope.turn));
  const runs: BoardRun[] = [];
  const choices: NonNullable<BoardRead["choices"]> = [];
  const matches = (run: string, session: string, generation: string) =>
    (!q.run || q.run === run) && (!q.session || q.session === session) && (!q.generation || q.generation === generation);
  for (const view of active) {
    const held = turnAttempt(turns.runs, view);
    const press = livePress(view, held);
    if (!matches(view.run, view.scope.session, press.generation)) continue;
    const { asking, waits, ...rest } = view;
    runs.push({ ...rest, path: scope, generation: press.generation, source: "live", state: "active", liveRev: press.rev });
    if (held) choices.push({ kind: "turn", press: { ...press, sessionIncarnation: held.id },
      stop: { affected: [held.id], survivors: [], lead: { run: held.id, turn: held.turn } } });
  }
  let next: string | undefined;
  if (chat) {
    const selected = q.run && turns.app.db.query<{ turn: string }, [string, string, string]>(
      "SELECT turn FROM turn_run WHERE user=? AND chat=? AND id=?").get(user, chat, q.run);
    const turn = selected ? selected.turn : q.turn;
    if (turn && q.turn && q.turn !== turn) throw new RouteError(409, "stale");
    const past = turn ? turns.runs.ofTurn(user, turn) : q.run ? [] : turns.runs.ofChatKept(user, chat, limit + 1, page.cursor);
    if (!turn && past.length > limit) next = past[limit - 1].turn;
    for (const r of past.slice(0, limit)) {
      const generation = r.generation ?? r.id;
      if (r.chat !== chat || !matches(r.id, r.session, generation) || runs.some(v => v.run === r.id)) continue;
      runs.push({ run: r.id, scope: { user, chat, turn: r.turn, session: r.session }, generation, path: scope,
        source: "history", state: r.ended ? "ended" : "unknown", started: r.received, ended: r.ended ?? undefined,
        turn: r.turn, what: "turn", usage: r.usage ?? undefined, activity: { lead: r.lead ?? undefined } });
    }
  } else {
    const jobs = await turns.harness.jobs.list({ user, chat: "", limit, cursor: page.cursor });
    next = jobs.next;
    for (const job of jobs.jobs) {
      const generation = job.target?.generation ?? job.id;
      if (job.scope.chat || !matches(job.id, job.scope.session, generation)) continue;
      runs.push({ run: job.id, scope: job.scope, generation, path: scope, source: "history",
        state: job.ended ? "ended" : "unknown", started: job.started, ended: job.ended, what: "job", usage: job.usage });
    }
  }
  if (q.run && !runs.length) throw new RouteError(404, "missing");
  const asOf = digest([scope, runs]);
  const answer: BoardRead = { scope, access, asOf, epoch, activeComplete: true, choices, runs, waitingRev: null,
    watermarks: [], streamHeads: [], rows: [], gaps: [], more: !!next, next };
  const include = page.seqs?.split(",").map(Number);
  if (include && (include.length > limit || include.some(n => !Number.isSafeInteger(n) || n < 1))) throw new RouteError(400, "invalid");
  for (const { run, scope, generation, started, ended, what } of runs) {
    const key = { run, scope, generation };
    const high = ended ? 2 : 1;
    answer.watermarks.push({ ...key, asOf, epoch, oldest: 1, high, through: high });
    if (page.agent) continue;
    if (started && (page.from ?? 1) <= 1 && (!include || include.includes(1)))
      answer.rows.push({ ...key, seq: 1, at: started, kind: "run_started", lifecycle: { kind: "run_started", run: what } });
    if (ended && (page.from ?? 1) <= 2 && (!include || include.includes(2)))
      answer.rows.push({ ...key, seq: 2, at: ended, kind: "run_ended" });
  }
  boardReader(turns, auth, signal, { chat });
  checkSize(turns, answer);
  return answer;
};

export const boardField = (turns: Turns) => async (auth: CallAuth, signal: AbortSignal, q: Query, range: Range): Promise<BoardRange> => {
  const { from, to, field, seq } = range;
  if (from > to || !q.run || !q.generation) throw new RouteError(400, "invalid");
  const { scope, epoch, rows } = await readBoard(turns)(auth, signal, q, {});
  const row = rows.find(r => r.seq === seq);
  const value = row && field === "event" ? JSON.stringify(row) : undefined;
  const revision = digest(value ?? null);
  if (value && range.rev !== revision) throw new RouteError(409, "stale");
  const end = Math.min(to, from + turns.app.config.live.traceShownChars);
  return { scope, epoch, run: q.run, generation: q.generation, revision, from, to: end, field, seq,
    text: value?.slice(from, end), total: value?.length, missing: value ? [] : [{ from, to }], unavailable: value ? undefined : "absent",
    next: value && end < Math.min(to, value.length) ? end : undefined };
};
