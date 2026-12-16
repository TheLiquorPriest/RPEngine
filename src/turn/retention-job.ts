// Job assignments originate inside the authenticated Jobs.start call. Keep
// their signed names separate from thread submissions and command receipts.
import { AsyncLocalStorage } from "node:async_hooks";
import type { Database } from "bun:sqlite";
import type { HostUserScope, JobView, ProducerJob, TrustedRunScope } from "rp-harness/contract";
import type { App, CallAuth } from "../app";
import { removing, unplaced } from "../app/retained";
import { authenticated } from "./authority/owner";
import type { Original } from "./authority";
import type { ReserveJob } from "./authority/job-owner";
import { digest, encode, requireEvidence, same } from "./evidence/scope";
import type { Birth, Creator, Publisher } from "./retention-creator";
import type { Installation, RetentionAuthority } from "./retention-install";
import type { RetentionOwner } from "./retention-issuer";

const assigning = new AsyncLocalStorage<() => Database | undefined>();
export function assigningJob(db: Database) {
  return assigning.getStore()?.() === db;
}

type Issuer = Pick<Creator, "scope" | "sign">;
type Seat = { session: string; chat: string | null; store: string; run: string; request: string; issuer: string };
type Decision = { original: Original; credential: string; placement: string; registry: string };

function read(app: App, issuer: Issuer, key: string) {
  const row = app.db.query<{ original: string; seal: string; state: string }, [number, string, string]>(
    `SELECT CASE WHEN octet_length(original)<=? THEN original END AS original,
      CASE WHEN octet_length(seal)=64 THEN seal END AS seal,state FROM talk_authorization WHERE user=? AND run=?`
  ).get(app.config.workers.readBytes, issuer.scope.user, key);
  if (!row) return;
  requireEvidence(row.original && row.state === "closed"
    && row.seal === issuer.sign(["job", issuer.scope, key, row.original]), "forbidden");
  return row.original;
}

function keep(app: App, issuer: Issuer, key: string, value: unknown, seat: Seat) {
  const { db } = app;
  const { user, generation } = issuer.scope;
  const body = encode(value);
  requireEvidence(db.inTransaction && Buffer.byteLength(body) <= app.config.workers.readBytes
    && !unplaced(db, user) && !removing(db, user), "unavailable");
  const saved = db.run("INSERT INTO talk_authorization(user,run,original,seal,state) VALUES(?,?,?,?,'closed')",
    [user, key, body, issuer.sign(["job", issuer.scope, key, body])]);
  for (const [kind, item] of [["job", seat.run], ["session", seat.session], ["placement", ""]])
    db.run("INSERT OR IGNORE INTO evidence_retention VALUES(?,?,?,?,?)", [user, seat.store, seat.chat ?? "", kind, item]);
  requireEvidence(db.query("SELECT 1 FROM evidence_peer WHERE user=? AND store=? AND generation=?").get(user, seat.store, generation)
    && db.run("DELETE FROM evidence_unplaced WHERE user=? AND source='talk_authorization' AND record=?",
      [user, saved.lastInsertRowid]).changes === 1, "unavailable");
}

function reservation(app: App, issuer: Issuer, session: string) {
  const raw = read(app, issuer, "job-seat:" + digest(session));
  if (!raw) return;
  const seat: Seat = JSON.parse(raw);
  requireEvidence(seat.session === session && seat.run, "conflict");
  return seat;
}

export function reservedSeat(app: App, scope: HostUserScope, sign: Issuer["sign"], item: Birth, session: string) {
  const seat = reservation(app, { scope, sign }, session);
  if (!seat) return;
  requireEvidence(seat.store === item.store && seat.chat === item.chat, "conflict");
  const issued = read(app, { scope, sign }, "job-placement:" + digest(session));
  // The physical root has the same identity before and after the
  // first insert. Verify the signed placement without changing its origin.
  const row = app.db.query<{ started: number }, [string, string]>("SELECT started FROM job WHERE user=? AND id=?")
    .get(scope.user, seat.run);
  if (issued) {
    const { at, started }: { at: ProducerJob; started: number } = JSON.parse(issued);
    requireEvidence(at.run === seat.run && at.scope.session === session && at.scope.generation === scope.generation
      && row?.started === started, "conflict");
  } else requireEvidence(!row, "conflict");
  return { kind: "job-seat" as const, job: seat.run };
}

export type JobRegistration = {
  prepare(auth: CallAuth, chat: string, signal: AbortSignal): Promise<void>;
  commit(db: Database, job: JobView, fresh: boolean, at: ProducerJob): void;
  verify(scope: TrustedRunScope, job: JobView): boolean;
  read(op: string, auth: CallAuth): Decision | undefined;
  save(original: Original, auth: CallAuth, signal: AbortSignal, current: () => boolean): Promise<void>;
  owns(op: string): boolean;
};

export function retainedJobs(app: App, source: Creator, owner: RetentionOwner, inputs: RetentionAuthority,
  select: Installation["chat"] | undefined, publish: Publisher) {
  const { user, generation } = source.scope;
  const live = () => source.valid() && !app.builds.barred && same(owner.current()?.scope, source.scope);
  const page = (auth: CallAuth) => auth.user === user && authenticated(app, auth) && inputs.threads?.issued?.(auth);
  const active = new Map<string, { seat: Seat; placement?: ProducerJob }>();
  const reserveJob: ReserveJob = async (address, run, signal, previous, auth, request) => {
    const { session, chat } = address;
    if (address.user !== user || !page(auth) || !live() || active.has(run) || !auth.credential
      || !/^[a-zA-Z0-9_-]{1,128}$/.test(session)) return;
    const issuer = source.sign(["credential", auth.credential.hash]);
    if (!previous) {
      let opening = true;
      try {
        await assigning.run(() => opening && !signal.aborted && page(auth) ? app.db : undefined,
          () => publish(auth, chat ?? null, signal, { session, reserve(store) {
            requireEvidence(page(auth) && !signal.aborted, "forbidden");
            const seat = { session, chat: chat ?? null, store, run, request, issuer };
            keep(app, source, "job-seat:" + digest(session), seat, seat);
          } }));
      } finally { opening = false; }
    }
    const seat = reservation(app, source, session);
    if (!seat || seat.run !== run || seat.chat !== (chat ?? null) || !page(auth) || !live()
      || (!previous && (request !== seat.request || seat.issuer !== issuer)) || active.has(run)) return;
    const entry: { seat: Seat; placement?: ProducerJob } = { seat };
    active.set(run, entry);
    const current = () => !signal.aborted && active.get(run) === entry && live()
      && same(seat, reservation(app, source, session));
    return {
      current,
      placed(input) {
        if (entry.placement || !current() || input.scope.user !== user || input.scope.generation !== generation
          || input.scope.chat !== chat || input.scope.session !== session || input.run !== run) return false;
        entry.placement = structuredClone(input);
        return true;
      },
      release() { if (active.get(run) === entry) active.delete(run); },
    };
  };

  const placement = (seat: Seat) => read(app, source, "job-placement:" + digest(seat.session));
  const jobRegistration: JobRegistration = {
    // Harness asks for this chat's files before assigning the job. Only
    // the verified installation can add the chat and its folder mapping.
    async prepare(auth, chat, signal) {
      requireEvidence(page(auth) && live() && !signal.aborted, "forbidden");
      if (app.db.query("SELECT 1 FROM chat WHERE user=? AND id=? AND deleted IS NULL").get(user, chat)) return;
      requireEvidence(owner.placeChat && select, "unavailable");
      const hold = { id: crypto.randomUUID(), until: app.now() + app.config.service.drainWaitMs };
      const allowed = () => !!page(auth) && !signal.aborted && source.valid();
      try {
        requireEvidence(await app.builds.refreshWork(hold, allowed) === "idle", "unavailable");
        const selected = await select(chat, signal);
        const held = () => app.builds.held(hold.id) && allowed() && selected.current();
        requireEvidence(held(), "forbidden");
        await owner.placeChat(chat, selected.place);
        requireEvidence(held(), "stale");
      } finally { app.builds.release(hold.id); }
    },
    commit(db, job, fresh, at) {
      const seat = reservation(app, source, at.scope.session);
      requireEvidence(db === app.db && db.inTransaction && seat && job.startedBy === "user"
        && at.run === seat.run && at.scope.generation === generation && at.scope.user === user
        && job.agent === at.agent.definition && same(job.scope, { user, chat: seat.chat ?? undefined, session: seat.session })
        && job.target?.generation === generation && job.target.job === seat.run
        && job.id === seat.run, "stale");
      if (fresh) {
        requireEvidence(owner.placedJob, "unavailable");
        keep(app, source, "job-placement:" + digest(seat.session), { at, started: job.started }, seat);
        owner.placedJob(user, job.id, seat.session);
      }
      if (job.ended !== undefined) keep(app, source, "job-ended:" + digest(job.target),
        { at, stamp: digest(job) }, seat);
    },
    verify(scope, job) {
      const { session } = scope;
      const seat = reservation(app, source, session);
      const at = seat && placement(seat);
      if (!seat || !at || job.id !== seat.run || job.scope.session !== session || job.scope.user !== user
        || job.scope.chat !== (seat.chat ?? undefined) || job.target?.generation !== generation || job.target.job !== seat.run
        || job.startedBy !== "user") return false;
      const origin: { at: ProducerJob; started: number } = JSON.parse(at);
      if (origin.started !== job.started || origin.at.agent.definition !== job.agent || !same(origin.at.scope, scope)) return false;
      if (job.ended === undefined) return same(active.get(job.id)?.placement?.scope, scope);
      const end = read(app, source, "job-ended:" + digest(job.target));
      if (!end) return false;
      const terminal: { at: ProducerJob; stamp: string } = JSON.parse(end);
      return terminal.stamp === digest(job) && same(terminal.at.scope, scope) && terminal.at.run === seat.run;
    },
    owns: op => !!read(app, source, "job-press:" + digest(op)),
    async save(original, auth, signal, current) {
      const op = original.control.op;
      const proof = original.live;
      requireEvidence(proof && auth.credential && page(auth), "forbidden");
      const credential = source.sign(["credential", auth.credential.hash]);
      await app.writes.run(() => {
        const seat = reservation(app, source, proof.scope.session);
        const at = seat && placement(seat);
        requireEvidence(seat && at && seat.run === proof.head.run && seat.store === proof.store
          && page(auth) && current() && live() && !signal.aborted, "stale");
        keep(app, source, "job-press:" + digest(op),
          { original, credential, placement: digest(at), registry: digest(inputs.registry()) }, seat);
      }, undefined, signal);
    },
    read(op, auth) {
      const raw = read(app, source, "job-press:" + digest(op));
      if (!raw) return;
      const saved: Decision = JSON.parse(raw);
      const proof = saved.original.live;
      requireEvidence(proof && live() && page(auth) && saved.original.control.op === op
        && saved.registry === digest(inputs.registry()), "forbidden");
      proof.scope.chat ??= undefined;
      const seat = reservation(app, source, proof.scope.session);
      const at = seat && placement(seat);
      requireEvidence(seat && at && seat.run === proof.head.run && seat.store === proof.store
        && saved.placement === digest(at), "stale");
      return saved;
    },
  };
  return { reserveJob, jobRegistration };
}
