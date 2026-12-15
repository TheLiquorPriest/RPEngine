// §5.recovery. Scan the existing partial index, including operations whose
// branch or grant has since disappeared. No retry of an undecided owner.
import type { App } from "../../app";
import { requireEvidence, same } from "../evidence/scope";
import { nonblank, type Entry } from "../evidence/journal";
import type { Recovery, SeatOwner, TaskKey, Writer } from "./types";

export function unsettled(app: App, user: string) {
  return !!app.db.query("SELECT 1 FROM effect_fence INDEXED BY effect_open WHERE user=? AND settled=0 LIMIT 1").get(user);
}

export async function discover(app: App, user: string, visit: (key: Recovery, id: number) => Promise<void>) {
  const { readBytes, readSources } = app.config.workers;
  type Row = { id: number; body: string | null };
  const next = app.db.query<Row, [number, string, number]>(`
    SELECT f.intent AS id, CASE WHEN octet_length(i.body)<=? THEN i.body END AS body
    FROM effect_fence f INDEXED BY effect_open LEFT JOIN effect_intent i ON i.user=f.user AND i.id=f.intent
    WHERE f.user=? AND f.settled=0 AND f.intent>? ORDER BY f.intent LIMIT 1`);
  let after = 0;
  let rows = 0;
  for (;;) {
    const row = next.get(readBytes, user, after);
    if (!row) return;
    requireEvidence(row.body && Number.isSafeInteger(row.id) && row.id > after, "unresolved");
    const { request, store }: Pick<Entry, "request" | "store"> = JSON.parse(row.body);
    const { op, index } = request.intent;
    await visit({ store, op, index }, row.id);
    after = row.id;
    if (++rows >= readSources) {
      rows = 0;
      await new Promise<void>(resolve => setImmediate(resolve));
    }
  }
}

// The writer is bound for one open, independent of the request that opened
// it. A replacement invalidates this observer even if the task id repeats.
export function observer(owner: SeatOwner, writer: Writer, ready: () => boolean) {
  const first = structuredClone(writer.current());
  if (!first || !Object.hasOwn(first, "chat") || first.user !== owner.user || first.session !== owner.session
    || first.chat !== owner.chat || ![first.store, first.generation, first.writer, first.session].every(nonblank)) return;
  let live = true;
  function current() {
    try {
      const now = writer.current();
      if (live && ready() && now && Object.hasOwn(now, "chat") && same(first, now)) return true;
    } catch { /* Lost writer. */ }
    return live = false;
  }
  function check(key: TaskKey) {
    try {
      if (current() && [key.task, key.conversation].every(n => Number.isSafeInteger(n) && n >= 0)
        && ["generation", "reporter", "listen"].includes(key.kind)) {
        const state = writer.check(key);
        if (current() && (state === "held" || state === "owned")) return state;
      }
    } catch { /* Unknown. */ }
    return "unknown";
  }
  return {
    check,
    until(key: TaskKey) {
      try {
        const pending = check(key) === "held" ? writer.until?.(key) : undefined;
        if (pending && current()) return pending;
      } catch { /* No proven release. */ }
    },
    interrupted(run: string) {
      try { return current() && nonblank(run) && writer.interrupted(run) === true && current(); }
      catch { return false; }
    },
  };
}
