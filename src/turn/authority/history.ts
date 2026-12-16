// One startup pass over existing thread keys. A row is only a candidate.
// Each bounded batch must acquire its own current physical writer proof.
import type { App } from "../../app";
import { nonblank } from "../evidence/journal";
import { digest, requireEvidence, same } from "../evidence/scope";
import type { Admission, AuthorityMount, AuthoritySource, Held, ThreadWriter } from "./types";

export function historyPass(app: App, user: string, available: () => boolean): NonNullable<AuthoritySource["history"]> {
  return async (signal, batch) => {
    if (signal.aborted || !available()) return;
    const { db } = app;
    const bytes = app.config.workers.readBytes;
    const id = "CASE WHEN octet_length(id)<=? THEN id END AS session";
    const end = db.query<{ session: string }, [number, string]>(
      `SELECT ${id} FROM talk WHERE user=? ORDER BY id DESC LIMIT 1`).get(bytes, user)?.session;
    if (!end) return;
    const next = db.query<{ session: string }, [number, string, string, string]>(
      `SELECT ${id} FROM talk WHERE user=? AND id>? AND id<=? ORDER BY id LIMIT 1`);
    let after = "";
    let more = false;
    while (!signal.aborted && db === app.db && available()) {
      if (!more) {
        const row = next.get(bytes, user, after, end);
        if (!row?.session) return;
        after = row.session;
      }
      // Only an explicit indexing result schedules another batch for this
      // thread. An unavailable thread stays intact for a later startup.
      more = await batch(after);
      await new Promise<void>(resolve => setImmediate(resolve));
    }
  };
}

export function historyHold(app: App, input: AuthorityMount, select: ThreadWriter["current"],
  sign: ThreadWriter["seal"], session: string, signal: AbortSignal): Held | undefined {
  const history = input.history;
  const at = select(session);
  if (!history || !at || signal.aborted) return;
  const { scope, store, writer, catalog } = at;
  const { principal, generation, path } = scope;
  const primary = history(writer, store);
  const mirror = catalog && history(catalog.writer, catalog.store);
  if (!nonblank(primary) || (scope.chat === undefined && (!catalog || !nonblank(mirror)))) return;
  const root = { space: path.space, kind: "talk-index", id: session, rev: generation,
    digest: sign(["talk-index", at, primary, mirror ?? null]) };
  const registry = input.registry(), limits = input.limits();
  const facts: Admission = {
    scope, store, root: session, actor: principal, recipient: principal, origin: { root },
    catalog: catalog && { scope: catalog.scope, store: catalog.store, root: catalog.root },
    checkpoint: sign(["history", root, registry, limits]), limits, registry,
    basis: { scope: path, reads: [], contracts: [], sources: [] },
    use: { kind: "evidence", action: "record", target: { ...root, digest: digest(["talk-index", session, generation]) } },
  };
  let live = true;
  const known = (ref: typeof scope.grant) => live && !signal.aborted &&
    (same(ref, root) || same(ref, scope.grant) || !!catalog && same(ref, catalog.scope.grant));
  return {
    current(db) {
      if (live && db === app.db && !signal.aborted && input.history === history && same(select(session), at)
        && history(writer, store) === primary && (!catalog || history(catalog.writer, catalog.store) === mirror)) return facts;
      live = false;
    },
    visible: (db, s, to, ref) => db === app.db && to === principal && known(ref)
      && (same(s, scope) || !!catalog && same(s, catalog.scope) && same(ref, catalog.scope.grant)),
    external: (db, ref) => db === app.db && known(ref) ? "current" : "unknown",
    provenance: () => undefined, destination: () => undefined,
    attest: () => false, observed: () => false, intake() { requireEvidence(false, "forbidden"); },
    release() { live = false; },
  };
}
