// PLAN §3. Live and recorded runs share an owner, a scope and a generation.
import { type App, type CallAuth } from "../app";
import type { RunView } from "../shared/api";
import type { BoardPath } from "../shared/board";
import type { Run, Runs } from "./runs";
import { digest, requireEvidence } from "./evidence/scope";

export async function authenticated(app: App, auth: CallAuth): Promise<boolean> {
  const { user, credential } = auth;
  if (auth.listener !== "tcp" || auth.access !== "page" || !credential || user !== app.auth.owner || user !== app.config.lumiverse.user) return false;
  const { kind, hash, madeBy, until } = credential;
  if (!((kind === "web" || kind === "page") && !!madeBy && madeBy !== "mcp server")) return false;
  if ((await app.auth.holdOf(hash)) !== until) return false;
  return !!(await app.db.get(
    'SELECT 1 FROM page_token WHERE "user"=$1 AND hash=$2 AND kind=$3 AND made_by=$4 AND expires IS NOT DISTINCT FROM $5',
    [user, hash, kind, madeBy, until],
  ));
}

/** The route already authenticated the caller. Recheck its lifetime at
 * each read and immediately before handing a control to Harness. */
export async function ownerPage(app: App, auth: CallAuth, user: string, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  requireEvidence(user === auth.user && (await authenticated(app, auth)), "forbidden");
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
