// §5.1, §5.3. A local idle press must still belong to the same authenticated
// chat head and turn attempt when it reaches the command handler.
import type { Database } from "bun:sqlite";
import type { CallAuth } from "../../app";
import { JoinedTurnError } from "../../store";
import { livePress, ownerScope, turnAttempt } from "../authority/owner";
import { digest, requireEvidence } from "../evidence/scope";
import type { Turns } from "../lane";
import { NO_SESSION } from "../turns";
import type { BoardSelection } from "./binding";

export function selection(db: Database, user: string, q: BoardSelection, inherited = false) {
  if (q.chat === null) return { turn: undefined, head: null };
  const chat = db.query<{ head: string | null; turn: string | null }, [string, string]>(`
    SELECT c.head, n.turn FROM chat c LEFT JOIN path_node n ON n.user=c.user AND n.key=c.head
    WHERE c.user=? AND c.id=? AND c.deleted IS NULL`).get(user, q.chat);
  requireEvidence(chat && (!chat.head || chat.turn), "forbidden");
  // An exact job or talk lookup without a turn is not a request for the head.
  const turn = q.turn ?? (q.run ? undefined : chat.turn ?? undefined);
  if (turn) {
    const row = db.query<{ chat: string; joined: string | null }, [string, string]>(
      "SELECT chat, joined FROM turn WHERE user=? AND id=?").get(user, turn);
    if (inherited && !q.turn && row && row.chat !== q.chat) return { turn: undefined, head: chat.head };
    requireEvidence(row && row.chat === q.chat, "forbidden");
    if (!q.run && row.joined) throw new JoinedTurnError(turn, row.joined);
  }
  const latest = turn && !q.run ? db.query<{ received: number; tie: number; run: string | null; session: string; id: string; generation: string | null }, [string, string]>(`
    SELECT received,rowid AS tie,trace_run AS run,session,id,generation FROM turn_run INDEXED BY turn_run_turn
    WHERE user=? AND turn=? ORDER BY received DESC,rowid DESC LIMIT 1`).get(user, turn) : null;
  return { turn, head: chat.head, latest };
}

export function ownerSelection(db: Database, auth: CallAuth, q: BoardSelection) {
  const { user } = auth;
  const selected = selection(db, user, q, true);
  const session = q.session ?? selected.latest?.session ?? NO_SESSION;
  const { path } = ownerScope({ user, chat: q.chat ?? undefined, session, turn: selected.turn });
  const access = digest([auth.credential?.hash, user, path.space, path.epoch]);
  return { path, access, selected };
}

// A turn may already have an adapter but no Stock head yet. Its absence
// from running() cannot certify a quiet chat or authorize an idle command.
export function ownerCut(turns: Pick<Turns, "harness" | "runs">, user: string, q: BoardSelection,
  { access, selected, path }: ReturnType<typeof ownerSelection>) {
  const views = turns.harness.live.running(user).filter(v => v.scope.user === user
    && (v.scope.chat ?? null) === q.chat && (!q.run || v.run === q.run));
  const adapters = q.chat && !q.run ? turns.runs.ofChat(user, q.chat) : [];
  const matches = views.map(view => turnAttempt(turns.runs, view));
  const seen = new Set(matches);
  const missing = adapters.filter(run => !seen.has(run)).map(run => [run.id, run.generation, run.traceRun]);
  const live = views.map((view, i) => livePress(view, matches[i]));
  // The first live reply can precede its tie to the chat head. Keep the
  // committed head for historical discovery, and pin the reader and page
  // to the same unique adapter while it owns the current turn.
  const active = adapters.length === 1 && !missing.length && !q.turn ? adapters[0] : undefined;
  if (active?.lead && active.generation && active.id)
    path = { ...ownerScope(active).path, attempt: active.id };
  function busyKeys() {
    const busy = new Set<string>();
    for (const view of views) {
      for (const session of view.sessions) busy.add(session.key);
      for (const agent of view.agents) if (agent.key) busy.add(agent.key);
    }
    return busy;
  }
  return { path, views, busyKeys, missing: !!missing.length, asOf: digest([user, q.chat, access, selected, live, missing]) };
}
