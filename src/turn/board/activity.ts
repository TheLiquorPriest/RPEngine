// §5.2. Match the adapter that actually sent these lines. The generation
// of its saved reply is independent of the Stock execution generation.
import type { Database } from "bun:sqlite";
import type { BoardActivity } from "../../shared/board";
import type { Run } from "../runs";
import type { BoardLimits } from "./binding";

function anchor(db: Database, limits: BoardLimits, current: Run, visible?: string): BoardActivity["release"] {
  const { id, turn, user, chat, session, traceRun, generation, released, target, kind } = current;
  if (visible !== turn || !generation || !traceRun || released === null || !Number.isSafeInteger(released)
    || kind === "settle" || kind === "impersonate" || current.held !== null) return;
  // Only the tied head itself proves the message here. Never walk a path
  // or filter away a second running row before charging the scan.
  const message = db.query<{ message: string }, [string, string, string, string, number]>(`
    SELECT t.message FROM chat c JOIN path_node n ON n.user=c.user AND n.key=c.head
    JOIN turn t ON t.user=n.user AND t.id=n.turn AND t.node=n.key AND t.chat=c.id
    WHERE c.user=? AND c.id=? AND c.deleted IS NULL AND t.id=? AND t.generation=?
      AND t.status IN ('done','cut') AND t.joined IS NULL AND octet_length(t.message)<=?
  `).get(user, chat, turn, generation, limits.boardReadBytes)?.message;
  if (!message?.trim() || target !== null && target !== message) return;
  const rows = db.query<{ active: number; exact: number }, (string | number | null)[]>(`
    SELECT status='running' AS active,
      id=? AND chat=? AND session=? AND generation=? AND trace_run=? AND kind=? AND target IS ?
        AND released=? AND ended IS NULL AND held IS NULL AS exact
    FROM turn_run INDEXED BY turn_run_turn WHERE user=? AND turn=? ORDER BY received LIMIT ?
  `).all(id, chat, session, generation, traceRun, kind, target, released, user, turn, limits.boardReadRows);
  // At the scan limit there is no proof that another run does not follow.
  if (rows.length === limits.boardReadRows) return;
  const active = rows.filter(row => row.active);
  if (active.length === 1 && active[0].exact) return { message, at: released, kind };
}

export function adapterActivity(db: Database, limits: BoardLimits, current: Run, visible?: string): BoardActivity {
  const line = current.progress.length - 1;
  const value = current.progress[line];
  const text = value?.slice(0, limits.traceShownChars).replace(/[\uD800-\uDBFF]$/, "");
  const progress = text && text.isWellFormed() ? { line, text, truncated: text.length < value.length } : undefined;
  return { progress, release: anchor(db, limits, current, visible) };
}
