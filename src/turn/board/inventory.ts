// §5.3. Walk active targets, selected turn runs and the latest job. These are
// candidates only. Resolve every one at the lane authority before publication.
import type { Database } from "bun:sqlite";
import type { RunHead, RunScope } from "rp-harness/contract";
import type { BoardMissing, BoardRun } from "../../shared/board";
import { EvidenceError } from "../evidence/scope";
import type { BoardSelection, BoardSnapshot } from "./binding";

export interface Candidate {
  scope: RunScope;
  run: string;
  generation?: string;
  activeGeneration?: string;
  turn?: string;
  kind?: BoardRun["kind"];
}

export type Position =
  | { source: "single" }
  | { source: "active"; after?: string }
  | { source: "turn"; after?: [number, number] }
  | { source: "job"; after?: [number, string] };

export interface Cursor {
  position: Position;
  candidate?: string;
  heads?: string;
  head?: RunHead;
  trace?: { cursor: string; asOf: string; through: number };
  scan?: number;
  file?: { offset: number; stamp: string; through: number | null };
}

interface Discovery {
  target?: Candidate;
  next?: Position;
  reason?: BoardMissing;
}

export function exact(user: string, q: BoardSelection): Candidate {
  const { chat, session, turn, run, generation } = q;
  if (!session || !run || (chat === null && turn !== undefined)) throw new EvidenceError("invalid");
  return { scope: chat === null ? { user, session } : { user, chat, session, turn }, run, generation };
}

interface TurnRow {
  run: string | null;
  chat: string;
  session: string;
  held: string | null;
  kind: BoardRun["kind"];
  received: number;
  tie: number;
}

interface JobRow {
  id: string;
  started: number;
  chat: string;
  turn: string | null;
  size: number;
}

export async function discover(db: Database, user: string, q: BoardSelection, pin: BoardSnapshot, pos: Position, bytes: number): Promise<Discovery> {
  const { chat } = q;
  switch (pos.source) {
    case "single":
      return { target: exact(user, q) };
    case "active": {
      const following: Position = { source: chat !== null && pin.turn ? "turn" : "job" };
      const entry = await pin.active(pos.after);
      if (!entry) return { next: following };
      if ("reason" in entry) return {
        reason: entry.reason, next: entry.key ? { source: "active", after: entry.key } : following,
      };
      const { view, key } = entry;
      if (!key || key === pos.after || view.scope.user !== user || (view.scope.chat ?? null) !== chat) throw new EvidenceError("forbidden");
      const next: Position = { source: "active", after: key };
      if (chat === null && view.what === "talk") return { next };
      if (chat === null && view.what !== "job") throw new EvidenceError("forbidden");
      if (!view.run || !view.scope.session || !view.generation) return { next, reason: "unknown" };
      const { session, turn } = view.scope;
      const scope = chat === null ? { user, session } : { user, chat, session, turn };
      return { next, target: { run: view.run, scope, activeGeneration: view.generation } };
    }
    case "turn": {
      if (!pin.turn || chat === null) throw new EvidenceError("stale");
      // In an ordinary SQLite index rowid is the final tie breaker.
      const row = db.query<TurnRow, (number | string)[]>(`
        SELECT trace_run AS run, chat, session, held, kind, received, rowid AS tie
        FROM turn_run INDEXED BY turn_run_turn WHERE user = ? AND turn = ?
        ${pos.after ? "AND (received, rowid) > (?, ?)" : ""}
        ORDER BY received, rowid LIMIT 1`).get(user, pin.turn, ...pos.after ?? []);
      if (!row) return { next: { source: "job" } };
      if (row.chat !== chat) throw new EvidenceError("forbidden");
      const next: Position = { source: "turn", after: [row.received, row.tie] };
      if (!row.run || !row.session) return { next, reason: "unknown" };
      return { next, target: {
        run: row.run, scope: { user, chat, session: row.session, turn: row.held ?? pin.turn },
        turn: pin.turn, kind: row.kind,
      } };
    }
    case "job": {
      // The existing start index spans chats. Charge each skipped key, never
      // chase an unbounded WHERE chat filter or read a carried transcript.
      const row = db.query<JobRow, (number | string)[]>(`
        SELECT id, started, chat, turn, octet_length(value) AS size FROM job INDEXED BY job_by_start
        WHERE user = ? AND started IS NOT NULL ${pos.after ? "AND (started, id) < (?, ?)" : ""}
        ORDER BY started DESC, id DESC LIMIT 1`).get(user, ...pos.after ?? []);
      if (!row) return {};
      if (row.chat !== (chat ?? "") || row.size === null) return { next: { source: "job", after: [row.started, row.id] } };
      if (row.size > bytes) return { reason: "oversize" };
      const job = db.query<{ session: unknown }, [string, string, number]>(`
        SELECT CASE WHEN octet_length(value) <= ?3 AND json_valid(value)
          THEN json_extract(value, '$.scope.session') END AS session FROM job
        WHERE user = ?1 AND id = ?2`).get(user, row.id, bytes);
      if (!row.id || !job || typeof job.session !== "string" || !job.session || (chat === null && row.turn !== null)) return { reason: "unreadable" };
      return { target: {
        run: row.id, scope: chat === null ? { user, session: job.session }
          : { user, chat, session: job.session, turn: row.turn ?? undefined },
      } };
    }
  }
}
