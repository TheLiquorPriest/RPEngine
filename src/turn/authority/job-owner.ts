// Harness allocates the names. Only the enclosing authenticated start can
// reserve them, and only its committed writer can enter the second lease.
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import type { AgentRef, JobResumeOptions, JobStart, JobTarget, JobView, ProducerJob, ProducerJobStart, Scope, UserScope } from "rp-harness/contract";
import type { App, CallAuth } from "../../app";
import { jobOpening } from "../../app/presses";
import type { Store } from "../../store";
import { nonblank } from "../evidence/journal";
import { digest, encode, requireEvidence, same } from "../evidence/scope";
import { jobPoint } from "../job-record";
import type { OwnJobs } from "../own-jobs";
import type { SteerCall } from "../steer-binding";
import { jobDecisions } from "./job-decisions";
import { authenticated } from "./owner";
import type { Admission, AuthorityMount, Catalog, Held, LaneAuthority, Producer, ProducerPort, SeatOwner } from "./types";

type Previous = { placement: ProducerJob; target: JobTarget; writer: string; store: string; request: string };
export type ReserveJob = (owner: SeatOwner, run: string, signal: AbortSignal, previous: Previous | undefined,
  auth: CallAuth, request: string) => Promise<{
  current(): boolean;
  placed(input: ProducerJob): boolean;
  approved?: Held["approved"];
  release(): void;
} | undefined>;

type Binding = {
  facts: Admission;
  request: string;
  previous?: ProducerJob;
  restore?: () => void;
  current(): boolean;
  placed(input: ProducerJob): boolean;
  approved?: Held["approved"];
};
type Start = { call: SteerCall; chat?: string; account?: Catalog; opening?: ReturnType<typeof jobOpening>; start: JobStart; request: string; own: OwnJobs; claimed: boolean };

export function jobOwner(app: App, store: Store, mount: AuthorityMount, reserve: ReserveJob,
  catalog: (user: string, chat?: string) => Catalog | undefined, resolve: (owner: SeatOwner) => Catalog,
  available: () => boolean, sign: (value: unknown) => string) {
  const starts = new AsyncLocalStorage<Start>();
  const prior = new AsyncLocalStorage<Binding>();
  const issued = new AsyncLocalStorage<{ held: Held; producer: Producer; taken: boolean }>();
  const placements = new Map<string, Omit<Previous, "target"> & { ended?: string }>();
  const failed = new Map<string, Previous>();
  // The terminal notification and the subsequent point read must agree.
  // A public job row alone cannot enroll a replacement or an older seat.
  function told(view: JobView) {
    const saved = placements.get(view.id);
    const target = view.target;
    if (!saved || view.ended === undefined || !target || target.generation !== saved.placement.scope.generation
      || view.scope.session !== saved.placement.scope.session || view.scope.user !== saved.placement.scope.user
      || view.scope.chat !== saved.placement.scope.chat || view.startedBy !== "user" || view.scope.turn) return;
    // The writer queues its terminal commit before notifying the host,
    // then retires the actor. Carry only that exact notification to commit.
    if (mount.jobRegistration) saved.ended = digest(view);
    else placements.delete(view.id);
    if (view.state === "failed" && target.job === view.id && target.run === view.id) {
      if (failed.size >= mount.limits().scan) failed.delete(failed.keys().next().value!);
      failed.set(view.id, { ...saved, target: structuredClone(target) });
    }
  }
  const decisions = jobDecisions(app, store, mount, resolve, available, sign);
  const valid = ({ auth, user, signal }: SteerCall) => !signal.aborted && available() && user === auth.user
    && mount.reserveJob === reserve && authenticated(app, auth);

  async function start<T>(call: SteerCall, at: Scope | UserScope, request: JobStart, own: OwnJobs, launch: () => Promise<T>) {
    const chat = "chat" in at ? at.chat : undefined;
    const account = catalog(at.user, chat);
    const opening = jobOpening(call);
    requireEvidence(valid(call) && call.user === at.user && (account || opening) && !("turn" in at && at.turn)
      && Buffer.byteLength(encode(request)) <= mount.limits().inputBytes, "forbidden");
    const registration = mount.jobRegistration;
    if (registration) {
      requireEvidence(opening, "forbidden");
      if (chat !== undefined) await opening.chat(() => registration.prepare(call.auth, chat, call.signal));
      requireEvidence(valid(call), "stale");
    }
    return starts.run({ call: { user: call.user, signal: call.signal, auth: structuredClone(call.auth) }, chat, account, opening, start: structuredClone(request),
      own, request: digest([at, request]), claimed: false }, launch);
  }

  function port(produce: LaneAuthority["produce"]) {
    // Registration must finish before enter returns. Keep the operation
    // alive separately until Harness retires the assignment or placement.
    async function enter(binding: Binding, signal: AbortSignal, register: () => Promise<void>, actor?: Held["liveActor"]) {
      const { facts, current } = binding;
      const { scope, recipient, producer } = facts;
      requireEvidence(producer && current(), "stale");
      const held: Held = {
        approved: actor && binding.approved,
        current: () => current() ? facts : undefined, liveActor: actor,
        visible: (_, s, to, ref) => current() && same(s, scope) && to === recipient && same(ref, scope.grant),
        external: (_, ref) => current() && same(ref, scope.grant) ? "current" : "unknown",
        attest: () => false, observed: () => false, intake() { requireEvidence(false, "forbidden"); },
        destination: () => undefined, provenance: () => undefined, delivery: current, release() {},
      };
      const ready = Promise.withResolvers<void>();
      const retired = Promise.withResolvers<void>();
      signal.addEventListener("abort", () => retired.resolve(), { once: true });
      const running = issued.run({ held, producer, taken: false }, () => produce(producer, signal, async () => {
        await register();
        requireEvidence(current(), "stale");
        ready.resolve();
        await retired.promise;
      }));
      void running.catch(ready.reject);
      return ready.promise;
    }

    async function assignJob(input: ProducerJobStart, stop: AbortSignal) {
      const start = starts.getStore();
      if (!start || start.claimed || !valid(start.call) || start.request !== input.requestDigest || stop.aborted) return;
      start.claimed = true;
      return reserveStart(start, input.run, input.session, stop);
    }

    async function reserveStart(start: Start, run: string, session: string, stop: AbortSignal,
      resume?: { saved: Previous; options: JobResumeOptions; row: ReturnType<typeof jobPoint>; retire(): void }) {
      const { call, own, chat } = start;
      const { user } = call;
      const owner = { user, chat, session };
      const pending = new AbortController();
      const cancel = () => pending.abort();
      const signal = AbortSignal.any([stop, pending.signal, app.builds.stopping, app.builds.withdrawing]);
      if (signal.aborted || !valid(call) || !nonblank(run) || !nonblank(session) || session === start.account?.root) return;
      if (!resume && (mount.store(owner) || app.db.query("SELECT 1 FROM job WHERE user=? AND id=?").get(user, run))) return;
      const claim = () => reserve.call(mount, structuredClone(owner), run, signal, structuredClone(resume?.saved),
        structuredClone(call.auth), start.request);
      call.signal.addEventListener("abort", cancel, { once: true });
      const seat = await (start.opening ? start.opening.seat(claim) : claim()).catch(error => {
        call.signal.removeEventListener("abort", cancel);
        throw error;
      });
      if (!seat) { call.signal.removeEventListener("abort", cancel); return; }
      let released = false;
      let forget: (() => void) | undefined;
      function release() {
        if (released) return;
        released = true;
        call.signal.removeEventListener("abort", cancel);
        forget?.();
        seat?.release();
      }
      try {
        const account = catalog(user, chat);
        requireEvidence(account && account.root !== session && (!start.account || same(account, start.account)), "stale");
        const at = resolve(owner);
        const { scope, store } = at;
        const writer = mount.seat(owner)?.current()?.writer;
        const { attempt, space } = scope.path;
        requireEvidence(attempt && writer && scope.generation === account.scope.generation && scope.principal === account.scope.principal
          && space === account.scope.path.space && scope.path.epoch === account.scope.path.epoch
          && (chat === undefined ? store !== account.store : store === account.store), "forbidden");
        if (resume) requireEvidence(resume.row.current() && failed.get(run) === resume.saved
          && same(resume.saved.placement.scope, scope) && resume.saved.store === store && resume.saved.writer === writer, "stale");
        const current = () => !released && !signal.aborted && available() && authenticated(app, call.auth) && seat.current()
          && same(account, catalog(user, chat)) && same(at, resolve(owner)) && writer === mount.seat(owner)?.current()?.writer;
        requireEvidence(current(), "stale");
        const assignment = randomUUID(), submission = randomUUID();
        const request = start.start;
        const normalized = { ...request, attach: request.attach?.length ? request.attach : undefined };
        const inputDigest = resume ? digest({ ...normalized, previous: resume.saved.target, resume: resume.options,
          more: resume.row.job.more }) : digest(normalized);
        if (!resume) forget = own.assign(owner, run, request.agent, current);
        signal.addEventListener("abort", release, { once: true });
        let entered = false;
        return { current, release, async enter(agent: AgentRef, bind: () => Promise<void>) {
          requireEvidence(!entered && current() && agent.job === run && agent.definition === request.agent
            && !agent.parent && !agent.key && nonblank(agent.id) && agent.plays === request.plays, "forbidden");
          entered = true;
          const origin = { assignment, attempt, session, run, job: run };
          const checkpoint = sign(["job", start.request, at, writer, origin, submission, agent, call.auth.credential?.hash]);
          const producer = { attempt, checkpoint, submission, run, store };
          const facts: Admission = { ...at, agent: structuredClone(agent), actor: agent.id, recipient: agent.id, run, origin,
            producer, checkpoint, basis: { scope: scope.path, sources: [], contracts: [], reads: [] },
            registry: structuredClone(mount.registry()), limits: structuredClone(mount.limits()),
            use: { kind: "evidence", action: "record", target: { space, kind: "job", id: run, rev: run, digest: inputDigest } } };
          const binding: Binding = { facts, current, request: digest(normalized), previous: resume?.saved.placement,
            restore: resume?.retire, approved: seat.approved?.bind(seat), placed: placement => seat.placed(placement) };
          await prior.run(binding, () => enter(binding, signal, bind));
          call.signal.removeEventListener("abort", cancel);
        } };
      } catch (error) { release(); throw error; }
    }

    const placed = new WeakSet<Binding>();
    const job: NonNullable<ProducerPort["job"]> = async (input, signal) => {
      const binding = prior.getStore();
      if (!binding || placed.has(binding) || !binding.current() || signal.aborted || input.resumed) return;
      placed.add(binding);
      const { facts } = binding;
      const { agent, origin, run, scope, root, store, basis, producer, checkpoint, use } = facts;
      const writer = mount.seat(scope)?.current()?.writer;
      if (!agent || !run || !writer || !producer || "root" in origin || use.kind !== "evidence" || use.action !== "record"
        || run !== input.run || !same(agent, input.agent) || !same(scope, input.scope)
        || ![input.task, input.conversation].every(n => Number.isSafeInteger(n) && n > 0)
        || binding.previous && (input.task === binding.previous.task || input.conversation === binding.previous.conversation)
        || !binding.placed(structuredClone(input))) return;
      if (binding.restore) signal.addEventListener("abort", binding.restore, { once: true });
      const work = { ...origin, conversation: String(input.conversation) };
      const request = { agent, run, scope, root, store, writer, inputDigest: use.target.digest };
      const enrolled: Admission = { ...facts, origin: work, enrollment: { request, origin: work, basis, checkpoint,
        submission: producer.submission, record: { role: "job", session: root, parts: [], withdrawn: [] } } };
      let entered = false, closed = false;
      const current = () => !closed && !signal.aborted && binding.current() && writer === mount.seat(scope)?.current()?.writer;
      const actor = decisions.actor(request, { origin: work, actor: agent.id, checkpoint, basis }, current);
      return { current, release() { closed = true; actor.release(); },
        async enter(register) {
          requireEvidence(!entered && current(), "stale");
          entered = true;
          await enter({ ...binding, facts: enrolled, current }, signal, register, actor);
          failed.delete(run);
          if (placements.size >= mount.limits().scan) placements.delete(placements.keys().next().value!);
          placements.set(run, { placement: structuredClone(input), store, writer, request: binding.request });
        } };
    };

    async function resume<T>(call: SteerCall, run: string, options: JobResumeOptions, own: OwnJobs, launch: () => Promise<T>) {
      const saved = failed.get(run);
      requireEvidence(saved && valid(call) && !options.more, "unavailable");
      const { scope, agent } = saved.placement;
      const account = catalog(call.user, scope.chat);
      const row = jobPoint(store, call.user, run, Math.min(mount.limits().documentBytes, app.config.live.boardReadBytes));
      const old = row.job;
      const request = { agent: old.agent, brief: old.brief, attach: old.attach, leave: old.leave, for: old.for,
        plays: old.plays, limits: old.limits, afterRestart: old.afterRestart };
      requireEvidence(account && old.state === "failed" && !old.unkept && old.startedBy === "user"
        && old.scope.session === scope.session && same(old.target, saved.target) && digest(request) === saved.request, "stale");
      const stop = new AbortController();
      const retire = () => stop.abort();
      const assignment = await reserveStart({ call, account, chat: scope.chat, start: request, request: digest([saved, options]), own, claimed: true },
        run, scope.session, stop.signal, { saved, row, options, retire });
      requireEvidence(assignment, "unavailable");
      try {
        const result = Promise.withResolvers<T>();
        await assignment.enter(agent, async () => {
          requireEvidence(row.current() && failed.get(run) === saved, "stale");
          result.resolve(await launch());
        });
        if (failed.get(run) === saved) retire();
        return result.promise;
      } catch (error) { retire(); throw error; }
    }
    return { assignJob, job, resume };
  }

  const registration = mount.jobRegistration;
  const commit = registration && ((db: App["db"], job: JobView, fresh: boolean) => {
    const saved = placements.get(job.id);
    if (!saved) return;
    if (job.ended !== undefined) {
      placements.delete(job.id);
      const { memberIds: _, ...view } = job;
      requireEvidence(saved.ended === digest(view), "stale");
    }
    registration.commit(db, job, fresh, saved.placement);
  });
  return { start, port, told, commit, ...decisions, hold(producer: Producer) {
    const saved = issued.getStore();
    if (!saved || !same(saved.producer, producer)) return;
    requireEvidence(!saved.taken && saved.held.current(app.db), "forbidden");
    saved.taken = true;
    return saved.held;
  } };
}
