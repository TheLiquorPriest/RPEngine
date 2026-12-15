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
    const rows = db.query<{ storage: string; expiry: unknown }, [string, number]>(
      "SELECT typeof(expiresAt) AS storage, substr(expiresAt,1,25) AS expiry FROM session WHERE userId = ? COLLATE BINARY LIMIT ?"
    ).all(user, limit);
    return rows.some(({ storage, expiry }) => {
      if (storage !== "text" || typeof expiry !== "string" || expiry.length !== 24) return false;
      const time = Date.parse(expiry);
      return time > now && new Date(time).toISOString() === expiry;
    }) ? "active" : "inactive";
  } catch (error) {
    // A readable but incompatible schema or programming error cannot authorize recovery.
    if (error instanceof Error && "code" in error && ["SQLITE_CANTOPEN", "SQLITE_BUSY", "SQLITE_LOCKED", "SQLITE_IOERR", "SQLITE_READONLY"].includes(String(error.code))) return "unavailable";
    throw error;
  } finally {
    db?.close();
  }
}
