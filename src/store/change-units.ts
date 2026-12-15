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
  issue?: "malformed" | "oversize" | "uncertain";
}

// The thread page (including all hidden siblings) shares one byte allowance.
// octet_length on stored columns uses SQLite's record lengths without decoding JSON.
export const CHANGE_BYTES = 64 * 1024;
const sizes = `id, octet_length(value) + coalesce(octet_length(cite), 0) +
  octet_length(op) + octet_length(turn) + coalesce(octet_length(chat), 0) AS bytes`;
interface Size { id: number; bytes: number }

// A broken citation can remove a sibling from the tap seek altogether. Index only
// the bad rows at migration/write time, so an exact scope check needs no JSON scan.
export const BROKEN_UNIT = `CASE WHEN json_valid(value) AND (cite IS NULL OR json_valid(cite))
  THEN coalesce(json_type(cite, '$.tap'), 'text') <> 'text' OR json_extract(cite, '$.tap') = ''
    OR coalesce(json_type(value, '$.group'), 'text') <> 'text' OR json_extract(value, '$.group') = ''
  ELSE 1 END`;

const keys = `id, op, chat, turn, ${TAP} AS tap, ${GROUP} AS grp`;

function invalid(r: UnitRow): boolean {
  return r.valid !== 1 || (r.chat === null) !== (r.turn !== "");
}

/** Seek each unit once. Preflight record lengths before projecting any new rows,
 * on both the page and the locked recheck. Legacy job callers supply no budget. */
export function changeUnits(db: Database, user: string, ids: readonly number[], budget?: number, prove?: (row: UnitRow, members: number[]) => number[][] | null) {
  const rows = new Map<number, UnitRow>();
  const units = new Map<number, ChangeUnit>();
  const seen = new Map<string, Map<number, ChangeUnit>>();
  if (ids.length === 0) return { rows, units };
  // The scoped partial index checks validity for bounded callers. Legacy job reads
  // validate individual records without requiring unrelated history to be healthy.
  const fields = budget === undefined ? `${keys}, CASE WHEN ${BROKEN_UNIT} THEN 0 ELSE 1 END AS valid` : `${keys}, 1 AS valid`;
  let room = budget === undefined ? Infinity : CHANGE_BYTES;
  let keyRoom = room;
  let remaining = budget ?? Number.MAX_SAFE_INTEGER - 1;
  const load = (batch: readonly Size[]) => {
    const fresh = batch.filter((r) => !rows.has(r.id));
    if (!fresh.length) return true;
    const bytes = fresh.reduce((sum, r) => sum + r.bytes, 0);
    if (bytes > room) return false;
    room -= bytes;
    const selected = db.query<UnitRow, [string, string]>(`SELECT ${fields} FROM change NOT INDEXED
      WHERE user = ? AND id IN (SELECT value FROM json_each(?))`).all(user, JSON.stringify(fresh.map((r) => r.id)));
    for (const row of selected) rows.set(row.id, row);
    return true;
  };
  const selected = budget === undefined ? [...new Set(ids)].map((id) => ({ id, bytes: 0 })) :
    db.query<Size, [string, string]>(`SELECT ${sizes} FROM change NOT INDEXED
    WHERE user = ? AND id IN (SELECT value FROM json_each(?))`).all(user, JSON.stringify(ids));
  const oversized: ChangeUnit = { members: [], undone: false, issue: "oversize" };
  const malformed: ChangeUnit = { members: [], undone: false, issue: "malformed" };
  if (selected.length > remaining || !load(selected)) {
    for (const id of ids) units.set(id, oversized);
    return { rows, units };
  }
  const broken = db.query<{ id: number }, [string, string | null, string]>(`SELECT id FROM change INDEXED BY change_broken_unit
    WHERE user = ? AND chat IS ? AND turn = ? AND ${BROKEN_UNIT} LIMIT 1`);
  const reversed = db.query<{ chat: string | null; applied: number }, [string, number]>(`SELECT chat, applied FROM change INDEXED BY change_undo
    WHERE user = ? AND ${UNDOES} = ? LIMIT 1`);
  for (const picked of selected) {
    const row = rows.get(picked.id);
    if (!row) continue;
    const tap = row.chat !== null ? row.tap : null;
    const key = JSON.stringify([row.chat, row.turn, tap, tap === null ? row.grp : null, tap === null && row.grp === null ? row.id : null]);
    let unit = seen.get(key)?.get(row.id);
    if (!unit) {
      if (invalid(row) || (budget !== undefined && broken.get(user, row.chat, row.turn))) {
        units.set(row.id, malformed);
        continue;
      }
      // An index range also compares its key for each match. A repeated giant key
      // alone can exhaust the allowance before the row limit. Read one extra to
      // prove overflow without comparing hundreds of copies of that key.
      const keyBytes = Buffer.byteLength(tap ?? row.grp ?? "") + Buffer.byteLength(row.chat ?? row.turn);
      const cap = Math.min(remaining, Math.floor(keyRoom / Math.max(1, keyBytes)));
      const list = tap !== null
        ? db.query<Size, [string, string, string, number]>(`SELECT ${sizes} FROM change INDEXED BY change_tap
          WHERE user = ? AND chat = ? AND ${TAP} = ? ORDER BY id LIMIT ?`).all(user, row.chat!, tap, cap + 1)
        : row.grp !== null
          ? db.query<Size, [string, string, string, string | null, number]>(`SELECT ${sizes} FROM change INDEXED BY change_group
            WHERE user = ? AND turn = ? AND ${GROUP} = ? AND chat IS ? ORDER BY id LIMIT ?`).all(user, row.turn, row.grp, row.chat, cap + 1)
          : [picked];
      if (list.length > cap || !load(list)) {
        unit = oversized;
      } else if (!list.length || list.some(({ id }) => {
        const member = rows.get(id);
        return !member || invalid(member) || member.tap !== row.tap || member.turn !== row.turn;
      })) {
        unit = malformed;
      } else {
        const members = list.map((r) => r.id);
        const groups = prove ? prove(row, members) : [members];
        const resolved = new Map<number, ChangeUnit>();
        if (!groups) {
          for (const id of members) resolved.set(id, { members: [], undone: false, issue: "uncertain" });
        } else for (const group of groups) {
          const part: ChangeUnit = { members: group, undone: false };
          for (const id of group) {
            const reversal = reversed.get(user, id);
            if (!reversal) continue;
            if (!reversal.applied || (row.chat !== null && row.chat !== reversal.chat)) part.issue = "malformed";
            else part.undone = true;
            break;
          }
          for (const id of group) resolved.set(id, part);
        }
        seen.set(key, resolved);
        unit = resolved.get(row.id) ?? malformed;
      }
      keyRoom = Math.max(0, keyRoom - keyBytes * list.length);
      remaining = Math.max(0, remaining - list.length);
      if (!seen.has(key)) seen.set(key, new Map(list.map(({ id }) => [id, unit!])));
    }
    units.set(row.id, unit);
  }
  if (budget !== undefined) {
    // Hidden siblings and refused keys are internal to membership resolution.
    for (const id of rows.keys()) {
      const unit = units.get(id);
      if (!unit || unit.issue) rows.delete(id);
    }
  }
  return { rows, units };
}
