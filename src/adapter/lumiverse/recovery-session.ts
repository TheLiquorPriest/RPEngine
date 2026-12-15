// 5.resiliency, D29. Read at most the expiry and its storage class for the
// permitted account. A separate login can satisfy this account-level check.
import { Database } from "bun:sqlite";

export function sessionState(file: string | null, enrolled: string, user: string, now: number, limit: number): "inactive" | "active" | "unavailable" {
  if (!enrolled || enrolled !== user) return "inactive";
  if (file === null) return "unavailable";
  if (!Number.isSafeInteger(limit) || limit <= 0) throw new RangeError("Invalid session limit.");
  let db: Database | undefined;
  try {
    db = new Database(file, { readonly: true });
    db.run("PRAGMA busy_timeout = 0");
    db.run("PRAGMA trusted_schema = OFF");
    // Filter before LIMIT. SQLite normalizes invalid dates with +0 seconds.
    // Never truncate the account's history and mistake the prefix for absence.
    const rows = db.query<{ expiry: string }, [string, string, number]>(`
      SELECT expiresAt AS expiry FROM session WHERE userId = ? COLLATE BINARY
        AND typeof(expiresAt) = 'text' AND length(CAST(expiresAt AS BLOB)) = 24
        AND expiresAt COLLATE BINARY > ?
        AND strftime('%Y-%m-%dT%H:%M:%fZ', expiresAt, '+0 seconds') = expiresAt COLLATE BINARY
      LIMIT ?`).all(user, new Date(now).toISOString(), limit);
    for (const { expiry } of rows) {
      const time = Date.parse(expiry);
      if (time > now && new Date(time).toISOString() === expiry) return "active";
    }
    if (rows.length === limit) throw new Error("Inconclusive session check.");
    return "inactive";
  } catch (error) {
    // A readable but incompatible schema or programming error cannot authorize recovery.
    if (error instanceof Error && "code" in error && ["SQLITE_CANTOPEN", "SQLITE_BUSY", "SQLITE_LOCKED", "SQLITE_IOERR", "SQLITE_READONLY"].includes(String(error.code))) return "unavailable";
    throw error;
  } finally {
    db?.close();
  }
}
