// §5.3. Keep the inventory grant separate from each historical read. Only
// the activated lane and its original held writers may supply a board cut.
import type { Database } from "bun:sqlite";
import type { TrustedRunScope } from "rp-harness/contract";
import type { App } from "../../app";
import { JoinedTurnError } from "../../store";
import type { AuthoritySource, SeatOwner } from "../authority";
import { authenticated } from "../authority/owner";
import { digest, requireEvidence, same } from "../evidence/scope";
import type { Turns } from "../lane";
import { boardLifecycle } from "./active";
import type { BoardBinding, BoardProjection, BoardSelection } from "./binding";
import { exact } from "./inventory";

function selection(db: Database, user: string, q: BoardSelection) {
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
    requireEvidence(row && row.chat === q.chat, "forbidden");
    if (!q.run && row.joined) throw new JoinedTurnError(turn, row.joined);
  }
  const latest = turn && !q.run ? db.query<{ received: number; tie: number; run: string | null }, [string, string]>(`
    SELECT received,rowid AS tie,trace_run AS run FROM turn_run INDEXED BY turn_run_turn
    WHERE user=? AND turn=? ORDER BY received DESC,rowid DESC LIMIT 1`).get(user, turn) : null;
  return { turn, head: chat.head, latest };
}

// Turn and job metadata are indexed by run but predate Stock generations.
// Use them to verify ownership, never to attribute the latest payload or
// timestamps to a historical generation with the same run id.
function kind(db: Database, scope: TrustedRunScope, run: string, bytes: number): BoardProjection["what"] | undefined {
  const { user, session, chat, turn } = scope;
  const job = db.query<{ session: string | null; chat: string; turn: string | null }, [number, string, string]>(`
    SELECT chat, turn, CASE WHEN octet_length(value)<=? THEN
      CASE WHEN json_valid(value) THEN json_extract(value,'$.scope.session') END END AS session
    FROM job WHERE user=? AND id=? AND value IS NOT NULL`).get(bytes, user, run);
  if (job) {
    if (job.session === session && job.chat === (chat ?? "") && job.turn === (turn ?? null)) return "job";
    return;
  }
  if (!turn) {
    const thread = db.query<{ chat: string | null }, [string, string]>(
      "SELECT chat FROM talk WHERE user=? AND id=?").get(user, session);
    if (thread && thread.chat === (chat ?? null)) return "talk";
    return;
  }
  const piece = db.query<{ chat: string | null; session: string | null; turn: string; operation: string | null }, [string, string]>(`
    SELECT l.chat,l.session,p.turn,p.operation FROM turn_ledger_piece p
    LEFT JOIN turn_ledger l ON l.user=p.user AND l.turn=p.turn
    WHERE p.user=? AND p.run=? ORDER BY p.agent LIMIT 1`).get(user, run);
  if (piece && piece.turn === turn && piece.chat === chat && piece.session === session) return piece.operation === "stretch" ? "stretch" : "turn";
}

export function boardBinding(app: App, turns: Pick<Turns, "authority" | "trace">,
  source?: AuthoritySource): BoardBinding | undefined {
  const lane = turns.authority;
  if (!lane || !source) return;
  const owner = lane.current();
  requireEvidence(owner, "unavailable");
  const { user } = owner;
  const ceiling = structuredClone(source.limits());
  const live = app.config.live;
  const limits = {
    boardReadRows: Math.min(live.boardReadRows, ceiling.rows, ceiling.scan),
    boardReadBytes: Math.min(live.boardReadBytes, ceiling.bytes),
    traceShownChars: Math.min(live.traceShownChars, ceiling.preview),
  };
  const index = turns.trace[boardLifecycle];
  requireEvidence(index, "unavailable");
  const db = app.db;
  return {
    limits, authority: lane,
    async snapshot(auth, q, signal) {
      const admitted = () => {
        if (signal.aborted || app.builds.stopping.aborted || app.builds.barred || auth.user !== user
          || !authenticated(app, auth) || !same(owner, lane.current())) return false;
        const view = source.inventory(user);
        return !view.barred && view.state === "ready" && same(owner, view.scope) && same(ceiling, source.limits());
      };
      requireEvidence(admitted(), "forbidden");
      const account = source.catalog(user, q.chat ?? undefined);
      requireEvidence(account && account.scope.user === user && account.scope.chat === (q.chat ?? undefined)
        && account.scope.generation === owner.generation && account.scope.principal === owner.principal
        && account.scope.host === owner.host, "unavailable");
      const { path } = account.scope;
      const writer = (seat: SeatOwner) => {
        const store = source.store(seat);
        const writer = source.writer(seat);
        requireEvidence(store && writer, "forbidden");
        return digest([store, writer]);
      };
      const root = { user, chat: account.scope.chat, session: account.root };
      const held = writer(root);
      const selected = selection(db, user, q);
      const active = q.generation && q.generation !== owner.generation ? undefined
        : index.snapshot(account.scope, q.run ? exact(user, q) : undefined);
      const latest = () => q.run ? null : db.query<{ id: string; started: number }, [string]>(`
        SELECT id,started FROM job INDEXED BY job_by_start WHERE user=? AND started IS NOT NULL
        ORDER BY started DESC,id DESC LIMIT 1`).get(user);
      const job = latest();
      const cut = digest([owner, account, held, selected, active?.revision ?? null, job]);
      const seats = new Map<string, { seat: SeatOwner; stamp: string }>();
      const stamp = (scope: SeatOwner) => {
        const seat = { user, chat: scope.chat, session: scope.session };
        const value = writer(seat);
        const previous = seats.get(seat.session);
        if (previous) requireEvidence(value === previous.stamp, "stale");
        else seats.set(seat.session, { seat, stamp: value });
        return value;
      };
      const check = () => {
        if (!admitted() || !same(account, source.catalog(user, root.chat)) || held !== writer(root)
          || !same(selected, selection(db, user, q)) || !same(job, latest()) || active && !active.current()) return false;
        for (const { seat, stamp } of seats.values()) if (writer(seat) !== stamp) return false;
        return true;
      };
      return {
        path, asOf: cut, turn: selected.turn, waitingRev: null, current: check,
        callerGeneration: async () => owner.generation,
        writerRev: scope => stamp({ user, chat: scope.chat, session: scope.session }),
        active: async after => active?.next(after) ?? null,
        async project(scope, run, generation, head) {
          requireEvidence(scope.host === owner.host && scope.principal === owner.principal && scope.generation === owner.generation
            && scope.user === user && scope.chat === root.chat && scope.path.branch === path.branch
            && scope.path.space === path.space && scope.path.epoch === path.epoch, "forbidden");
          stamp(scope);
          // No directory, filename or user-supplied generation proves legacy
          // ownership. The mounted lane only admits indexed Stock targets.
          const what = kind(db, scope, run, limits.boardReadBytes);
          if (!what) return null;
          if (!generation) return { what };
          if (head?.state === "active" && generation === owner.generation) {
            const hint = active?.get(scope, run);
            if (hint?.what === what) return { what, live: { ...hint, rev: head.rev } };
          }
          return { what };
        },
      };
    },
  };
}
