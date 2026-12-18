// Assistant and job changes on PostgreSQL (plan §6.8, 4.1.1.3 W2). Membership is a store fact,
// independent of which invocation or page shows a member. Expressions match the immutable partial
// indexes defined in `src/store/postgres/ddl-core.ts` verbatim.

import { pgBigintArray, pgBool } from "./pg-sql";
import type { PgQueryable } from "./postgres/client";

export const TAP = "rpe_json_text(cite, 'tap')";
export const GROUP = "rpe_json_text(value, 'group')";
export const UNDOES = "rpe_change_undoes(cite)";
export const INVALID_UNDO = "rpe_change_invalid_undo(cite)";
export const BROKEN_UNIT = "rpe_change_broken_unit(value, cite)";

export interface UnitRow {
  id: number;
  op: string;
  chat: string | null;
  turn: string;
  tap: string | null;
  grp: string | null;
  valid: number;
  [key: string]: unknown;
}

export interface ChangeUnit {
  members: number[];
  undone: boolean;
  issue?: "malformed" | "oversize" | "uncertain";
}

export interface ChangeLimits { members: number; bytes: number }

const sizes = "id, " + [
  "value", "cite", "op", "turn", "chat", "told", "reports", "by", "handle",
  "standing", "precision", "source", "job", "reality", "lane",
].map((field) => `coalesce(octet_length(${field}), 0)`).join(" + ") + " AS bytes";

interface Size { id: number; bytes: number; [key: string]: unknown }

const metadata = `(
  (reports IS NULL OR jsonb_typeof(public.rpe_try_jsonb(reports)) = 'array')
  AND (told IS NULL OR jsonb_typeof(public.rpe_try_jsonb(told)) = 'array')
  AND (
    cite IS NULL
    OR (
      public.rpe_try_jsonb(cite) IS NOT NULL
      AND (
        public.rpe_json_type(cite, 'undoes') IS NULL
        OR public.rpe_json_type(cite, 'undoes') = 'null'
        OR (
          rpe_change_undoes(cite) IS NOT NULL
          AND rpe_change_undoes(cite) BETWEEN 1 AND 9007199254740991
        )
      )
    )
  )
)`;

const keys = `id, op, chat, turn, ${TAP} AS tap, ${GROUP} AS grp`;

function invalid(r: UnitRow): boolean {
  return r.valid !== 1 || (r.chat === null) !== (r.turn !== "");
}

/**
 * Seek each unit once using PostgreSQL's immutable JSON helpers and partial indexes.
 * Preflights record lengths before projecting new rows, on both the page and locked recheck.
 */
export async function changeUnits(
  db: PgQueryable,
  user: string,
  ids: readonly number[],
  budget?: ChangeLimits,
  prove?: (row: UnitRow, members: number[]) => number[][] | "oversize" | "malformed" | null,
) {
  const rows = new Map<number, UnitRow>();
  const units = new Map<number, ChangeUnit>();
  const seen = new Map<number, ChangeUnit>();
  const deferred = new Set<number>();
  if (ids.length === 0) return { rows, units, deferred };

  const fields = budget === undefined
    ? `${keys}, CASE WHEN NOT ${BROKEN_UNIT} AND ${metadata} THEN 1 ELSE 0 END AS valid`
    : `${keys}, CASE WHEN ${metadata} THEN 1 ELSE 0 END AS valid`;

  let room = budget?.bytes ?? Infinity;
  let keyRoom = room;
  let remaining = budget?.members ?? Number.MAX_SAFE_INTEGER - 1;

  const load = async (batch: readonly Size[]): Promise<boolean> => {
    const fresh = batch.filter((r) => !rows.has(r.id));
    if (!fresh.length) return true;
    const bytes = fresh.reduce((sum, r) => sum + r.bytes, 0);
    if (bytes > room) return false;
    room -= bytes;
    const selected = await db.all<UnitRow>(
      `SELECT ${fields} FROM change WHERE "user" = $1 AND id = ANY(${pgBigintArray("$2")})`,
      [user, JSON.stringify(fresh.map((r) => r.id))],
    );
    for (const row of selected) rows.set(row.id, row);
    return true;
  };

  const selected: Size[] = budget === undefined
    ? [...new Set(ids)].map((id) => ({ id, bytes: 0 }))
    : await db.all<Size>(
        `SELECT ${sizes} FROM change WHERE "user" = $1 AND id = ANY(${pgBigintArray("$2")})`,
        [user, JSON.stringify(ids)],
      );

  const oversized: ChangeUnit = { members: [], undone: false, issue: "oversize" };
  const malformed: ChangeUnit = { members: [], undone: false, issue: "malformed" };
  if (!budget) await load(selected);
  const sizesById = new Map(selected.map((r) => [r.id, r]));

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
    if (remaining === 0 || !(await load([picked]))) {
      if (units.size) deferred.add(id);
      else units.set(id, oversized);
      continue;
    }
    const row = rows.get(id);
    if (!row) continue;
    const tap = row.chat !== null ? row.tap : null;
    let unit: ChangeUnit;

    const hasBroken = budget !== undefined
      ? (await db.get<{ id: number }>(
          `SELECT id FROM change WHERE "user" = $1 AND chat IS NOT DISTINCT FROM $2 AND turn = $3 AND ${BROKEN_UNIT} LIMIT 1`,
          [user, row.chat, row.turn],
        )) !== null
      : false;

    if (invalid(row) || hasBroken) {
      units.set(row.id, malformed);
      continue;
    }

    const keyBytes = Buffer.byteLength(tap ?? row.grp ?? "") + Buffer.byteLength(row.chat ?? row.turn);
    const cap = Math.min(remaining, Math.floor(keyRoom / Math.max(1, keyBytes)));
    const candidates = tap !== null
      ? await db.all<Size>(
          `SELECT ${sizes} FROM change WHERE "user" = $1 AND chat = $2 AND ${TAP} = $3 ORDER BY id LIMIT $4`,
          [user, row.chat!, tap, cap + 1],
        )
      : row.grp !== null
        ? await db.all<Size>(
            `SELECT ${sizes} FROM change WHERE "user" = $1 AND turn = $2 AND ${GROUP} = $3 AND chat IS NOT DISTINCT FROM $4 ORDER BY id LIMIT $5`,
            [user, row.turn, row.grp, row.chat, cap + 1],
          )
        : [picked];

    const admitted = candidates.length <= cap && (await load(candidates));
    const list = admitted && row.chat !== null && tap === null && row.grp !== null
      ? candidates.filter((item) => rows.get(item.id)?.tap === null)
      : candidates;

    if (!admitted) {
      unit = oversized;
    } else if (!list.length || list.some(({ id: memberId }) => {
      const member = rows.get(memberId);
      return !member || invalid(member) || member.tap !== row.tap || member.turn !== row.turn;
    })) {
      unit = malformed;
    } else {
      const members = list.map((r) => r.id);
      const groups = prove ? prove(row, members) : [members];
      if (!groups || typeof groups === "string") {
        for (const memberId of members) {
          seen.set(memberId, groups === "oversize" ? oversized : groups === "malformed" ? malformed : { members: [], undone: false, issue: "uncertain" });
        }
      } else {
        for (const group of groups) {
          const part: ChangeUnit = { members: group, undone: false };
          for (const memberId of group) {
            const corrupt = await db.get<{ id: number }>(
              `SELECT id FROM change WHERE "user" = $1 AND ${INVALID_UNDO} = $2 LIMIT 1`,
              [user, memberId],
            );
            if (corrupt) {
              part.issue = "malformed";
              break;
            }
            const reversal = await db.get<{ valid: boolean }>(
              `SELECT (applied = 1 AND chat = coalesce($3, (SELECT t.chat FROM turn t WHERE t."user" = $1 AND t.id = $4))) AS valid
               FROM change WHERE "user" = $1 AND ${UNDOES} = $2 LIMIT 1`,
              [user, memberId, row.chat, row.turn],
            );
            if (!reversal) continue;
            if (!pgBool(reversal.valid)) part.issue = "malformed";
            else part.undone = true;
            break;
          }
          for (const memberId of group) seen.set(memberId, part);
        }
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
    for (const id of rows.keys()) {
      const unit = units.get(id);
      if (!unit || unit.issue) rows.delete(id);
    }
  }
  return { rows, units, deferred };
}
