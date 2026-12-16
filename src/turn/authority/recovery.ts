// §5.recovery. Scan the existing partial index, including operations whose
// branch or grant has since disappeared. No retry of an undecided owner.
import type { App } from "../../app";
import { requireEvidence, same } from "../evidence/scope";
import { nonblank, type Entry } from "../evidence/journal";
import type { OriginalLookup } from "../retention-original";
import type { Admission, AuthorityMount, Held, Recovery, SeatOwner, TaskKey, Writer } from "./types";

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

// Only the original writer can supply the sealed policy and source closure.
// A recovery operation has no read audience or authority to issue a call.
export function originalRecovery(app: App, lookup: OriginalLookup,
  policy: Pick<AuthorityMount, "limits" | "registry">): Pick<AuthorityMount, "hold" | "recover"> {
  function original({ store, op, index }: Recovery) {
    const row = lookup(store, op, index);
    if (row?.recovery && app.auth.owner === row.approval.scope.user &&
      app.config.lumiverse.user === app.auth.owner) return { ...row, recovery: row.recovery };
  }
  return {
    async hold(locator, signal): Promise<Held | undefined> {
      if (locator.kind !== "recover" || signal.aborted) return;
      const saved = original(locator.key);
      if (!saved || locator.user !== saved.approval.scope.user) return;
      const { approval, actor, recipient, recovery, request, bindingRev, resources, release, pinned } = saved;
      const { store, scope, work: origin, intent } = approval;
      const { run, checkpoint, checks, empty, policy: pin, closure } = recovery;
      const { op, index } = intent;
      const facts: Admission = {
        ...actor, actor: actor.agent?.id ?? scope.principal, scope, store, recipient, origin, run, checkpoint,
        basis: intent.basis, use: { kind: "recover", op, index }, limits: policy.limits(), registry: policy.registry(),
        binding: { request, policy: pin, empty, approval: { bindingRev, resources, release, pinned, checks } },
      };
      let released = false;
      return {
        current: db => !released && !signal.aborted && db === app.db ? facts : undefined,
        provenance(db, who, origin) {
          if (released || signal.aborted || db !== app.db || !db.inTransaction || !same(who, scope) ||
            origin.table !== "effect_receipt" || !same(origin.value, request)) return;
          // Canonical JSON omits the undefined chat on chatless locations.
          return { complete: true, sources: closure.sources.map(s => ({ ...s, chat: s.chat })),
            peers: closure.peers.map(p => ({ ...p, chat: p.chat })) };
        },
        visible: () => false, external: () => "unknown",
        destination(db, proposed) {
          if (!released && !signal.aborted && db === app.db && same(proposed, intent) &&
            saved.destination && same(original(locator.key), saved)) return structuredClone(saved.destination);
        },
        attest: () => false, observed: () => false, intake() { throw Error("forbidden"); },
        release() { released = true; },
      };
    },
    async recover(scope, key, settle) {
      const saved = original(key);
      if (!saved || !same(saved.approval.scope, scope)) return "unresolved";
      await settle(saved.id);
      return same(original(key), saved) ? "settled" : "unresolved";
    },
  };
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
  const { work, reporter } = writer;
  const compare: Pick<Writer, "work" | "reporter"> = {};
  if (work) compare.work = query => {
    try {
      if (current() && writer.work === work) {
        const result = work.call(writer, query);
        if (current() && writer.work === work && (result === "live" || result === "completed")) return result;
      }
    } catch { /* Missing or replaced holder. */ }
    return "unknown";
  };
  if (reporter) compare.reporter = locator => {
    try {
      if (current() && writer.reporter === reporter) {
        const result = reporter.call(writer, locator);
        if (current() && writer.reporter === reporter && result?.task === locator.task) return result;
      }
    } catch { /* Missing or replaced holder. */ }
  };
  return {
    ...compare, check,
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
