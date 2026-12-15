// Assistant and job changes (plan §6.8). Membership is a store fact, independent of which
// invocation or page shows a member. Keep the guarded expressions identical to the indexes.

import type { Database } from "bun:sqlite";

export const TAP = "CASE WHEN json_valid(cite) THEN json_extract(cite, '$.tap') END";
export const GROUP = "CASE WHEN json_valid(value) THEN json_extract(value, '$.group') END";
export const UNDOES = "CASE WHEN json_valid(cite) THEN json_extract(cite, '$.undoes') END";

// Numeric strings and non-integral references must not evade the typed seek.
export const INVALID_UNDO = `CASE WHEN json_valid(cite) THEN CASE WHEN json_type(cite, '$.undoes') <> 'integer'
  THEN CAST(json_extract(cite, '$.undoes') AS INTEGER) END END`;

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
export interface ChangeLimits { members: number; bytes: number }
const sizes = "id, " + ["value", "cite", "op", "turn", "chat", "told", "reports", "by", "handle", "standing",
  "precision", "source", "job", "reality", "lane"].map((field) => `coalesce(octet_length(${field}), 0)`).join(" + ") + " AS bytes";
interface Size { id: number; bytes: number }

// A broken citation can remove a sibling from the tap seek altogether. Index only
// the bad rows at migration/write time, so an exact scope check needs no JSON scan.
export const BROKEN_UNIT = `CASE WHEN json_valid(value) AND (cite IS NULL OR json_valid(cite))
  THEN coalesce(json_type(cite, '$.tap'), 'text') <> 'text' OR json_extract(cite, '$.tap') = ''
    OR coalesce(json_type(value, '$.group'), 'text') <> 'text' OR json_extract(value, '$.group') = ''
  ELSE 1 END`;

const metadata = `(CASE WHEN reports IS NULL THEN 1 WHEN json_valid(reports) THEN json_type(reports) = 'array' ELSE 0 END
  AND CASE WHEN told IS NULL THEN 1 WHEN json_valid(told) THEN json_type(told) = 'array' ELSE 0 END
  AND CASE WHEN cite IS NULL THEN 1 WHEN json_valid(cite) THEN json_type(cite, '$.undoes') IS NULL OR
    (json_type(cite, '$.undoes') = 'integer' AND json_extract(cite, '$.undoes') BETWEEN 1 AND 9007199254740991) ELSE 0 END)`;
const keys = `id, op, chat, turn, ${TAP} AS tap, ${GROUP} AS grp`;

function invalid(r: UnitRow): boolean {
  return r.valid !== 1 || (r.chat === null) !== (r.turn !== "");
}

/** Seek each unit once. Preflight record lengths before projecting any new rows,
 * on both the page and the locked recheck. Legacy job callers supply no budget. */
export function changeUnits(db: Database, user: string, ids: readonly number[], budget?: ChangeLimits, prove?: (row: UnitRow, members: number[]) => number[][] | "oversize" | "malformed" | null) {
  const rows = new Map<number, UnitRow>();
  const units = new Map<number, ChangeUnit>();
  const seen = new Map<number, ChangeUnit>();
  const deferred = new Set<number>();
  if (ids.length === 0) return { rows, units, deferred };
  // The scoped partial index checks validity for bounded callers. Legacy job reads
  // validate individual records without requiring unrelated history to be healthy.
  const fields = budget === undefined ? `${keys}, CASE WHEN ${BROKEN_UNIT} THEN 0 ELSE ${metadata} END AS valid` : `${keys}, ${metadata} AS valid`;
  let room = budget?.bytes ?? Infinity;
  let keyRoom = room;
  let remaining = budget?.members ?? Number.MAX_SAFE_INTEGER - 1;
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
  if (!budget) load(selected);
  const sizesById = new Map(selected.map((r) => [r.id, r]));
  const broken = db.query<{ id: number }, [string, string | null, string]>(`SELECT id FROM change INDEXED BY change_broken_unit
    WHERE user = ? AND chat IS ? AND turn = ? AND ${BROKEN_UNIT} LIMIT 1`);
  const corrupt = db.query<{ id: number }, [string, number]>(`SELECT id FROM change INDEXED BY change_invalid_undo
    WHERE user = ? AND ${INVALID_UNDO} = ? LIMIT 1`);
  const reversed = db.query<{ valid: number }, [string, number, string | null, string]>(`SELECT
    applied = 1 AND chat = coalesce(?3, (SELECT t.chat FROM turn t WHERE t.user = ?1 AND t.id = ?4)) AS valid
    FROM change INDEXED BY change_undo WHERE user = ?1 AND ${UNDOES} = ?2 LIMIT 1`);
  // Consume in invocation order (the rowid seek need not return that order).
  // A later unit that cannot fit starts the next page, even if its first row fit.
  for (const id of ids) {
    if (deferred.size) {
      deferred.add(id);
      continue;
    }
    const known = seen.get(id);
    if (known) {
      units.set(id, known);
      continue;
    }
    const picked = sizesById.get(id);
    if (!picked) {
      units.set(id, malformed);
      continue;
    }
    if (remaining === 0 || !load([picked])) {
      if (units.size) deferred.add(id);
      else units.set(id, oversized);
      continue;
    }
    const row = rows.get(id);
    if (!row) continue;
    const tap = row.chat !== null ? row.tap : null;
    let unit: ChangeUnit;
    if (invalid(row) || (budget !== undefined && broken.get(user, row.chat, row.turn))) {
      units.set(row.id, malformed);
      continue;
    }
    // An index range also compares its key for each match. A repeated giant key
    // alone can exhaust the allowance before the row limit. Read one extra to
    // prove overflow without comparing hundreds of copies of that key.
    const keyBytes = Buffer.byteLength(tap ?? row.grp ?? "") + Buffer.byteLength(row.chat ?? row.turn);
    const cap = Math.min(remaining, Math.floor(keyRoom / Math.max(1, keyBytes)));
    const candidates = tap !== null
      ? db.query<Size, [string, string, string, number]>(`SELECT ${sizes} FROM change INDEXED BY change_tap
        WHERE user = ? AND chat = ? AND ${TAP} = ? ORDER BY id LIMIT ?`).all(user, row.chat!, tap, cap + 1)
      : row.grp !== null
        ? db.query<Size, [string, string, string, string | null, number]>(`SELECT ${sizes} FROM change INDEXED BY change_group
          WHERE user = ? AND turn = ? AND ${GROUP} = ? AND chat IS ? ORDER BY id LIMIT ?`).all(user, row.turn, row.grp, row.chat, cap + 1)
        : [picked];
    const admitted = candidates.length <= cap && load(candidates);
    // A tapped owner edit can have the same content hash as an untapped
    // transfer. Its own tap, never that hash, determines its membership.
    const list = admitted && row.chat !== null && tap === null && row.grp !== null
      ? candidates.filter((item) => rows.get(item.id)?.tap === null) : candidates;
    if (!admitted) {
      unit = oversized;
    } else if (!list.length || list.some(({ id }) => {
      const member = rows.get(id);
      return !member || invalid(member) || member.tap !== row.tap || member.turn !== row.turn;
    })) {
      unit = malformed;
    } else {
      const members = list.map((r) => r.id);
      const groups = prove ? prove(row, members) : [members];
      if (!groups || typeof groups === "string") {
        for (const id of members) seen.set(id, groups === "oversize" ? oversized : groups === "malformed" ? malformed : { members: [], undone: false, issue: "uncertain" });
      } else for (const group of groups) {
        const part: ChangeUnit = { members: group, undone: false };
        for (const id of group) {
          if (corrupt.get(user, id)) {
            part.issue = "malformed";
            break;
          }
          const reversal = reversed.get(user, id, row.chat, row.turn);
          if (!reversal) continue;
          if (!reversal.valid) part.issue = "malformed";
          else part.undone = true;
          break;
        }
        for (const id of group) seen.set(id, part);
      }
      unit = seen.get(row.id) ?? malformed;
    }
    keyRoom = Math.max(0, keyRoom - keyBytes * candidates.length);
    remaining = Math.max(0, remaining - candidates.length);
    if (unit.issue === "oversize" && units.size) {
      deferred.add(id);
      continue;
    }
    for (const item of list) if (!seen.has(item.id)) seen.set(item.id, unit);
    units.set(row.id, unit);
  }
  if (budget !== undefined) {
    // Hidden siblings and refused keys are internal to membership resolution.
    for (const id of rows.keys()) {
      const unit = units.get(id);
      if (!unit || unit.issue) rows.delete(id);
    }
  }
  return { rows, units, deferred };
}
