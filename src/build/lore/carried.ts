// A secrecy undo copy carried from legacy `secrecy/<hash>.json` (plan §15.2; PlanChatUI-B3), on PostgreSQL.

import type { PgQueryable } from "../../app";
import type { UserId } from "../../shared/ids";
import { isRecord } from "../../shared/json";

export async function writeCarriedSecrecy(db: PgQueryable, user: UserId, text: string): Promise<string | null> {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(raw) || typeof raw.bookId !== "string" || raw.bookId === "") return null;
  await db.run(
    'INSERT INTO build_secrecy ("user", book, body) VALUES ($1, $2, $3) ON CONFLICT ("user", book) DO UPDATE SET body = EXCLUDED.body',
    [user, raw.bookId, text],
  );
  return raw.bookId;
}
