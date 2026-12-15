// Assistant and job changes (plan §6.8). Membership is a store fact, independent of which
// invocation or page shows a member. Keep the guarded expressions identical to the indexes.

import type { Database } from "bun:sqlite";

export const TAP = "CASE WHEN json_valid(cite) THEN json_extract(cite, '$.tap') END";
export const GROUP = "CASE WHEN json_valid(value) THEN json_extract(value, '$.group') END";
export const UNDOES = "CASE WHEN json_valid(cite) THEN json_extract(cite, '$.undoes') END";

export interface UnitRow {
  id: number;
  op: string;
  chat: string | null;
  turn: string;
  tap: string | null;
  grp: string | null;
  valid: number;
}

export interface ChangeUnit {
  members: number[];
  undone: boolean;
  issue?: "malformed" | "oversize";
}

// Use SQLite's stored lengths to decline giant legacy values before parsing on the
// request thread. Membership seeks still use the complete indexed expression.
export const CHANGE_BYTES = 64 * 1024;
const within = `octet_length(value) + coalesce(octet_length(cite), 0) + octet_length(op) <= ${CHANGE_BYTES}`;
const valid = `CASE WHEN json_valid(value) AND (cite IS NULL OR json_valid(cite))
  THEN coalesce(json_type(cite, '$.tap'), 'text') = 'text' AND coalesce(json_type(value, '$.group'), 'text') = 'text'
  ELSE 0 END`;
const bounded = `id, chat, turn, CASE WHEN ${within} THEN op ELSE '' END AS op,
  CASE WHEN ${within} THEN ${TAP} END AS tap, CASE WHEN ${within} THEN ${GROUP} END AS grp,
  CASE WHEN ${within} THEN ${valid} ELSE -1 END AS valid`;

function invalid(r: UnitRow): boolean {
  return r.valid !== 1 || (r.tap !== null && (typeof r.tap !== "string" || !r.tap)) ||
    (r.grp !== null && (typeof r.grp !== "string" || !r.grp)) || (r.chat === null) !== (r.turn !== "");
}

/** One metadata batch, one seek per distinct unit, then keyed reversal probes. Never
 * interpret a broken citation as proof of singleton membership or a prefix as a unit. */
export function changeUnits(db: Database, user: string, ids: readonly number[], budget?: number) {
  const fields = budget === undefined ? `id, op, chat, turn, ${TAP} AS tap, ${GROUP} AS grp, ${valid} AS valid` : bounded;
  budget ??= Number.MAX_SAFE_INTEGER - 1;
  const rows = new Map<number, UnitRow>();
  const units = new Map<number, ChangeUnit>();
  const seen = new Map<string, ChangeUnit>();
  if (ids.length === 0) return { rows, units };
  const selected = db.query<UnitRow, [string, string]>(`SELECT ${fields} FROM change NOT INDEXED
    WHERE user = ? AND id IN (SELECT value FROM json_each(?))`).all(user, JSON.stringify(ids));
  const reversed = db.query<{ chat: string | null; applied: number }, [string, number]>(`SELECT chat, applied FROM change WHERE user = ? AND ${UNDOES} = ? LIMIT 1`);
  for (const row of selected) {
    rows.set(row.id, row);
    const tap = row.chat !== null ? row.tap : null;
    const key = JSON.stringify([row.chat, row.turn, tap, tap === null ? row.grp : null, tap === null && row.grp === null ? row.id : null]);
    let unit = seen.get(key);
    if (!unit) {
      const list = invalid(row) ? [] : tap !== null
        ? db.query<UnitRow, [string, string, string, number]>(`SELECT ${fields} FROM change WHERE user = ? AND chat = ? AND ${TAP} = ? ORDER BY id LIMIT ?`).all(user, row.chat!, tap, budget + 1)
        : row.grp !== null
          ? db.query<UnitRow, [string, string, string, string | null, number]>(`SELECT ${fields} FROM change WHERE user = ? AND turn = ? AND ${GROUP} = ? AND chat IS ? ORDER BY id LIMIT ?`).all(user, row.turn, row.grp, row.chat, budget + 1)
          : [row];
      if (row.valid === -1 || list.some((r) => r.valid === -1) || list.length > budget) {
        unit = { members: [], undone: false, issue: "oversize" };
      } else if (!list.length || list.some((r) => invalid(r) || r.tap !== row.tap || r.turn !== row.turn)) {
        unit = { members: [], undone: false, issue: "malformed" };
      } else {
        unit = { members: list.map((r) => r.id), undone: false };
        for (const member of list) {
          const reversal = reversed.get(user, member.id);
          if (!reversal) continue;
          if (!reversal.applied || (row.chat !== null && row.chat !== reversal.chat)) unit.issue = "malformed";
          else unit.undone = true;
          break;
        }
      }
      for (const member of list) rows.set(member.id, member);
      budget = Math.max(0, budget - list.length);
      seen.set(key, unit);
    }
    units.set(row.id, unit);
  }
  return { rows, units };
}
