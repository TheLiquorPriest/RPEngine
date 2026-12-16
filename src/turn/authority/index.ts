// §5.revisions. One environment per lane, a separate closed-over authority
// per operation. The private participant never appears on the Harness.
import { isDeepStrictEqual } from "node:util";
import { AsyncLocalStorage } from "node:async_hooks";
import type {
  AuthorityPort, Clock, ContractFences, Control, DeliveryOutbox, Environment, EvidencePort, Harness, HostUserScope, RunScope, OwnerCommand, TrustedScope,
} from "rp-harness/contract";
import type { App } from "../../app";
import type { CallAuth } from "../../app/routes";
import { liveTrace } from "../../app/live";
import type { Store } from "../../store";
import { boardGroup } from "../board/active";
import { nonblank } from "../evidence/journal";
import { digest, EvidenceError, type ReadWitness, requireEvidence, same } from "../evidence/scope";
import { installedPanes } from "../panes/installed";
import { reads, retainSelection } from "../panes/selection";
import type { Turns } from "../lane";
import { bindReply, leadCurrent } from "./contracts";
import { deferred, liveAuthority, presented } from "./live";
import { jobApprovals } from "./job-approval";
import { freshTurn } from "./lead";
import { Operation } from "./operation";
import { authenticated, chatStamp, press, readDestination, sameScope } from "./owner";
import { correction, deliveryCurrent, enrolled, producerPort, requestBasis, sponsorOf } from "./producer";
import { validate } from "./proof";
import { discover, observer, unsettled } from "./recovery";
import type { AuthoritySource, Catalog, Held, LaneAuthority, Lookup, Press, ReadTarget, Recovery, SeatOwner } from "./types";

export type * from "./types";
export { bindAuthority, takeAuthority } from "./source";

type Page = { auth: CallAuth } & ({ target: ReadTarget } | { target: Press; control: Control; variant: OwnerCommand });

export function mountAuthority(app: App, store: Store, clock: Clock, env: Environment, source: AuthoritySource,
  harness: () => Harness, definition: (scope: RunScope) => Promise<string>) {
  const local = new AsyncLocalStorage<Operation>();
  const stop = new AbortController();
  const active = new Set<Operation>();
  const questions = jobApprovals(app, source);
  // Index only enrolled producer holds. Reads and command leases for
  // the same run must never become additional members.
  const talks = new Map<string, Set<Operation>>();
  const counts = new Map<string, number>();
  function track(op: Operation) {
    if (!source.observeTalk || !op.facts.enrollment || !op.facts.run || op.facts.agent?.job) return;
    const group = boardGroup(op.scope);
    const key = digest([op.scope, op.facts.run]);
    const set = talks.get(key) ?? new Set<Operation>();
    talks.set(key, set.add(op));
    counts.set(group, (counts.get(group) ?? 0) + 1);
    return () => {
      set.delete(op);
      if (!set.size) talks.delete(key);
      const left = counts.get(group)! - 1;
      if (left) counts.set(group, left);
      else counts.delete(group);
    };
  }
  source.observeTalk?.((scope, run) => {
    if (!ready || draining) return;
    const matching = talks.get(digest([scope, run]));
    if (matching?.size !== 1) return;
    const [op] = matching;
    if (!sameScope(op.scope, scope) || !op.current()) return;
    const { actor, basis, checkpoint, origin, agent } = op.facts;
    const member = op.held.liveActor?.member();
    if (!member || !same(member.agent, agent) || member.kind !== "talk" || member.run !== run
      || "root" in origin || !op.current()) return;
    return structuredClone({ member, custody: { actor, basis, checkpoint, origin } });
  }, stop.signal, scope => counts.get(boardGroup(scope)) ?? 0, questions);
  const legacy = env.trace;
  let peer: ContractFences | undefined;
  let outbox: DeliveryOutbox | undefined;
  let publishDelivery: EvidencePort["publish"] | undefined;
  let checkDelivery: ((evidence: Operation["evidence"]) => boolean) | undefined;
  requireEvidence(env.durable && !env.durable.readOnly && source.cursorKey.length >= 32, "unavailable");
  const cursorKey = Uint8Array.from(source.cursorKey);
  let draining = false;
  let starting = false;
  let installation: HostUserScope | undefined;
  let ready = false;
  let opening = 0;
  const drained = Promise.withResolvers<void>();

  async function close() {
    // Harness has drained its seats. A stored post may still be sealing
    // the original after talk() returned. Its signal includes withdrawal
    // and the caller's cancellation, even while we wait for that write.
    if (draining && opening && app.builds.stopping.aborted && !app.builds.writerBarred) await drained.promise;
    stop.abort();
    ready = false;
    peer = undefined;
    installation = undefined;
    cursorKey.fill(0);
    for (const op of active) op.close();
    if (opening) await drained.promise;
    await source.close();
  }

  function user() {
    const owner = app.config.lumiverse.user;
    requireEvidence(nonblank(owner), "forbidden");
    return owner;
  }

  function bound(scope: TrustedScope) {
    const op = local.getStore();
    requireEvidence(op && sameScope(op.scope, scope) && op.current(), "forbidden");
    return op;
  }

  function address(resolver: AuthoritySource, selection: Catalog) {
    const { user, chat } = selection.scope;
    return resolver.store({ user, chat, session: selection.root }) === selection.store;
  }

  function catalog(resolver: AuthoritySource, selection: Catalog) {
    const { user, chat } = selection.scope;
    const actual = resolver.catalog(user, chat);
    return actual && sameScope(actual.scope, selection.scope) && same(actual, selection) && address(resolver, selection);
  }

  const issuer = source.leadIssuer;
  type TurnStamp = { original: string; pending?: string; writer: string; retainedWriter?: (owner: SeatOwner, store: string) => boolean };
  const stamps = new WeakMap<Operation, TurnStamp>();
  const bind = (op: Operation, chosen = false) => bindReply(app, clock, local, op, () => peer, harness(), chosen);
  const handoff = issuer?.fresh && freshTurn(local, (producer, signal, check, play, pending) =>
    run({ kind: "producer", user: user(), producer }, signal, play, undefined, undefined, { check, pending }),
    bind);
  // TurnEvents keeps the lead's intent before placement. Pin only that
  // exact change for the pending assignment and its entered producer.
  if (handoff) {
    const intent = env.events.intent.bind(env.events);
    env.events.intent = async (scope, text) => {
      const op = local.getStore();
      const stamp = op && stamps.get(op);
      if (!op || !stamp) return intent(scope, text);
      requireEvidence(!stamp.pending && op.current() && op.facts.enrollment?.record.lead
        && same(op.facts.leadAccess?.member.scope, scope), "forbidden");
      const next = chatStamp(store, op.scope, text);
      stamp.pending = next;
      try {
        await intent(scope, text);
        requireEvidence(chatStamp(store, op.scope) === next, "stale");
        stamp.original = next;
      } finally { delete stamp.pending; }
    };
  }
  const { producer, child, dispatch, desk } = producerPort(app, clock, local, () => peer, issuer, handoff, op => bind(op, true));
  const jobs = source.jobs?.port((...args) => lane.produce(...args));
  const port = {
    producer: { ...producer,
      ...(jobs && { assignJob: jobs.assignJob, job: jobs.job }) },
    async acquire() {
      const op = local.getStore();
      if (op?.current()) return op.lease(cursorKey, op.facts.deliveryProof && op.facts.use.kind === "evidence"
        && op.facts.use.action !== "record" ? evidence => local.getStore() === op &&
          (source.tasks && op.facts.deliveryProof?.child && !op.facts.deliveryProof.admission
            ? source.tasks.inspect(op.facts) : checkDelivery?.(evidence) === true) : undefined);
    },
    inventory(scope) {
      if (stop.signal.aborted) return "closed";
      if (draining || !ready || !peer) return "unavailable";
      try {
        if (scope.user !== user() || scope.host !== env.id) return "forbidden";
        const view = source.inventory(scope.user);
        if (!same(scope, view.scope) || !same(view.scope, installation)) return "stale";
        if (!view.barred || opening || active.size || app.db.inTransaction || app.writes.waiting
          || unsettled(app, scope.user)) return "unresolved";
        return view.state;
      } catch { return "unavailable"; }
    },
    seat(owner: SeatOwner) {
      try {
        if (app.builds.stopping.aborted || !(starting || ready) || owner.user !== user() || !Object.hasOwn(owner, "chat")) return;
        const frozen = structuredClone(owner);
        const writer = source.seat(structuredClone(frozen));
        if (writer) {
          const store = source.store(frozen);
          const identity = writer.current();
          if (store && identity && identity.store === store && identity.generation === installation?.generation
            && identity.writer === source.writer(frozen)) {
            const id = identity.writer;
            const watch = observer(frozen, writer, () => {
              const view = source.inventory(frozen.user);
              return (starting || ready && view.state === "ready") && user() === frozen.user
                && same(installation, view.scope) && source.store(frozen) === store && source.writer(frozen) === id;
            });
            // Coverage may span several previously admitted generations.
            // Only tasks in this operation's authenticated chain qualify.
            const operation = local.getStore();
            const request = operation?.facts.deliveryProof;
            const member = request?.launch?.member ?? request?.admission?.member;
            if (!watch || !operation || !request || !member) return watch;
            const tasks = request.launch
              ? new Set([request.launch.task, ...(request.placements ?? []).map(p => p.admission.locator.generationTask)])
              : new Set([(operation.continuation?.[0].admission ?? request.admission)?.locator.generationTask]);
            const compare = watch.work;
            return { ...watch, work: compare && (query => {
              if (local.getStore() !== operation || !operation.current()) return "unknown";
              const task = query.kind === "task" ? query.key.task : query.kind === "delivery" ? query.packet.task :
                query.kind === "placement" ? query.locator.generationTask : query.task;
              if (!task || !tasks.has(task)) return "unknown";
              const state = compare(query);
              return operation.current() ? state : "unknown";
            }), check(key) {
              if (local.getStore() === operation && key.kind === "generation" && key.conversation === member.conversation &&
                !tasks.has(key.task)) return "unknown";
              return watch.check(key);
            } };
          }
        }
      } catch { /* No verified writer. */ }
    },
  } satisfies AuthorityPort & { seat(owner: SeatOwner): ReturnType<typeof observer> };
  env.authority = port;
  const controls = source.activation && liveAuthority(source, () => local.getStore(), cursorKey,
    () => ready && !draining && !stop.signal.aborted && !app.builds.barred && !!installation
      && same(installation, source.inventory(user()).scope), questions);
  env.owner = {
    live: controls?.live,
    async authorize(candidate, phase) {
      try {
        const op = local.getStore();
        if (!op) return false;
        if (op.candidate) return (phase !== "effect" || questions.allowed(op)) && op.authorize(candidate, phase);
        return !!source.activation && phase === "effect" && !draining && deferred(op, candidate);
      }
      catch { return false; }
    },
  };
  const approvals = env.approvals;
  if (source.activation && approvals) env.approvals = {
    permission: (scope, lane) => approvals.permission(scope, lane),
    settled: (scope, id, how) => approvals.settled(scope, id, how),
    async asked(scope, ask) {
      const op = local.getStore();
      const proof = presented(op, scope, ask);
      const immediate = await approvals.asked(scope, ask);
      requireEvidence(immediate === undefined && op && op.current(), "forbidden");
      if (proof.member.job) questions.show(op, proof);
      return undefined;
    },
  };
  env.evidence = {
    connectOutbox(handle) {
      requireEvidence(!outbox && !stop.signal.aborted, "conflict");
      outbox = handle;
    },
    async validate(scope, basis) {
      const child = controls?.attaching(scope);
      if (child) {
        requireEvidence(same(child.facts.basis, basis), "forbidden");
        return child.evidence.validate(scope, basis);
      }
      const op = bound(scope);
      requireEvidence(op.facts.use.kind !== "recover" && requestBasis(op.facts, basis), "forbidden");
      return op.evidence.validate(scope, basis);
    },
    async resolve(scope, refs, recipient) {
      const op = bound(scope);
      requireEvidence(op.facts.use.kind !== "recover" && op.facts.recipient === recipient, "forbidden");
      const outline = op.held.outline;
      if (outline?.materials.length && op.facts.use.kind === "evidence" && op.facts.use.action === "record"
        && Bun.deepEquals(refs, op.facts.basis.sources, true)) {
        // bound() has just proved the whole enrolled cut for this recipient.
        // Only external references come from this issuer. A local revision
        // may carry stricter material requirements and cannot be replaced.
        requireEvidence(op.facts.enrollment && same(outline.materials.map(m => m.source), refs)
          && refs.every(ref => !op.evidence.readable(ref, recipient)) && op.current(), "forbidden");
        op.evidence.bounded(outline.materials, refs.length);
        return { status: "resolved", sources: structuredClone(outline.materials) };
      }
      return op.evidence.resolve(scope, refs, recipient);
    },
    async publish(scope, event) {
      const op = bound(scope);
      if (op.facts.deliveryProof) {
        const { packet } = op.facts.deliveryProof;
        requireEvidence(publishDelivery && packet && same(event, packet.event), "forbidden");
        if (!op.facts.deliveryProof.child?.approval.task?.settlement) return publishDelivery(scope, event);
        const tasks = source.tasks;
        requireEvidence(tasks && await tasks.permitted(op.facts) && op.current(), "forbidden");
        const receipt = await publishDelivery(scope, event);
        requireEvidence(await tasks.permitted(op.facts) && op.current(), "forbidden");
        return receipt;
      }
      return op.evidence.publish(scope, event);
    },
  };
  env.contracts = {
    connect(handle) {
      requireEvidence(!peer && !stop.signal.aborted && handle !== env.contracts, "conflict");
      peer = handle;
    },
    async registry(scope) { return bound(scope).effects.registry(scope); },
    async prepare(scope, intent, action, proof) {
      const op = bound(scope);
      const { binding, use } = op.facts;
      requireEvidence(binding && binding.request.mode === "peer" && same(intent, binding.request.intent)
        && action === binding.request.action && proof?.bindingRev === binding.approval.bindingRev
        && (use.kind === "effect" && use.local || use.kind === "recover" && proof.decision?.state === "aborted"), "forbidden");
      return op.effects.prepare(scope, intent, action, proof);
    },
    async finish(s, op, i, answer) { return bound(s).match(s, op, i).finish(s, op, i, answer); },
    async decision(s, op, i) { return bound(s).match(s, op, i).decision(s, op, i); },
  };

  async function run<T>(locator: Lookup, signal: AbortSignal, call: (op: Operation, markStored: () => void) => Promise<T>, page?: Page, auth = page?.auth,
    prior?: { check(placing?: string): boolean; pending: Operation }, pane?: Held) {
    const resolver = source;
    const handle = peer;
    const recovery = locator.kind === "recover";
    const history = locator.kind === "history" ? harness().talks : undefined;
    const backfill = history?.backfill;
    requireEvidence(!draining && handle && (recovery ? starting : ready && !app.builds.barred), "unavailable");
    let stored = false;
    // A fresh turn and its enrolled producer compare the complete
    // installation captured at startup on every observation.
    const matches = locator.kind === "turn" || prior
      ? (a: unknown, b: unknown) => Bun.deepEquals(a, b, true) : same;
    const allowed = (placing?: string) => {
      if (app.builds.stopping.aborted && (!stored || app.builds.writerBarred)) return false;
      if (!(recovery ? starting : ready) || handle !== peer
        || locator.user !== user() || signal.aborted || stop.signal.aborted || auth && !authenticated(app, auth)
        || Buffer.compare(cursorKey, resolver.cursorKey) !== 0) return false;
      if (locator.kind === "history" && (!backfill || harness().talks !== history || history?.backfill !== backfill
        || app.builds.barred || draining)) return false;
      const inventory = resolver.inventory(locator.user);
      // The insert trigger marks the new row before retain() removes it.
      // Only that proof can run while its own single marker is outstanding.
      if (!recovery && inventory.state !== "ready") {
        if (!placing || inventory.state !== "unresolved" || !app.db.inTransaction) return false;
        const rows = app.db.query<{ source: string }, [string]>(
          "SELECT source FROM evidence_unplaced WHERE user=? LIMIT 2").all(locator.user);
        if (rows.length !== 1 || rows[0]?.source !== placing) return false;
      }
      return matches(installation, inventory.scope) && inventory.barred === recovery
        && inventory.scope.user === locator.user && inventory.scope.host === env.id;
    };
    requireEvidence(allowed(), "forbidden");
    if (!recovery) app.builds.admitted();
    opening++;
    // Only a post that already received its storage callback keeps the
    // original hold. Cancel an opening still awaiting its owner or grant.
    const pending = locator.kind === "post" ? new AbortController() : undefined;
    const cancel = () => { if (!stored) pending?.abort(); };
    if (pending) app.builds.stopping.addEventListener("abort", cancel, { once: true });
    try {
      const interrupts = [signal, stop.signal, app.builds.withdrawing, pending?.signal ?? app.builds.stopping];
      const held: Awaited<ReturnType<AuthoritySource["hold"]>> = pane ?? await resolver.hold(structuredClone(locator), AbortSignal.any(interrupts), auth, definition);
      requireEvidence(held, "forbidden");
      let op: Operation | undefined;
      let untrack: (() => void) | undefined;
      let completed = false;
      try {
        requireEvidence(!draining && (recovery || !app.builds.barred) && allowed(), "forbidden");
        const facts = structuredClone(held.current(app.db));
        requireEvidence(facts, "forbidden");
        requireEvidence(typeof held.provenance === "function", "unavailable");
        const read = pane && reads.get(pane);
        requireEvidence(!pane || read, "forbidden");
        validate(facts, locator, read);
        const writer = ({ scope, root }: Catalog) =>
          resolver.writer({ user: scope.user, chat: scope.chat, session: root });
        const owner = writer(facts);
        const aggregate = facts.catalog && writer(facts.catalog);
        requireEvidence(owner && (!facts.catalog || aggregate), "unavailable");
        const historical = !!facts.deliveryProof?.child?.approval.task?.settlement && source.tasks?.inspect(facts);
        enrolled(facts, owner, facts.deliveryProof?.launch?.member.scope.session, historical);
        requireEvidence(!facts.deliveryProof || publishDelivery && checkDelivery, "forbidden");
        const sponsor = sponsorOf(app, active, facts);
        const stamp = facts.deliveryProof?.child || facts.assignment?.member ? structuredClone(facts) : digest(facts);
        const registration = env.authority?.producer?.contractTools?.registration;
        const lead = facts.leadAccess && structuredClone(facts);
        const turn = locator.kind === "turn" && held.turnWriter !== undefined && structuredClone(facts);
        if (turn) requireEvidence(held.turnWriter === owner, "stale");
        if (lead) requireEvidence(registration && issuer && leadCurrent(lead, issuer, registration), "forbidden");
        const original = recovery ? undefined : chatStamp(store, facts.scope);
        const stampOfTurn: TurnStamp | undefined = prior ? stamps.get(prior.pending) :
          locator.kind === "turn" && original ? { original, writer: owner, retainedWriter: held.retainedWriter } : undefined;
        if (prior) {
          const pending = prior.pending.facts;
          requireEvidence(lead && stampOfTurn?.original === original && stampOfTurn?.writer === owner
            && facts.root === pending.root && facts.store === pending.store && !facts.catalog
            && sameScope(facts.scope, { ...pending.scope, grant: facts.scope.grant }), "stale");
        }
        const check = (placing?: string, witness?: ReadWitness) => {
          if (!allowed(placing) || !deliveryCurrent(app, facts, held) ||
            sponsor && (!(sponsor.child ?? sponsor.parent).current() || sponsor.current && !sponsor.current())) return false;
          if (locator.kind === "turn" && (!issuer?.fresh || source.leadIssuer !== issuer || !registration
            || !Bun.deepEquals(registration, issuer.registration(), true))) return false;
          const pageRead: ReadWitness | undefined = locator.kind === "page" ? {} : undefined;
          const now = held.current(app.db, placing, pageRead);
          const originalFacts = lead || turn;
          if (!now || (originalFacts ? !Bun.deepEquals(now, originalFacts, true)
            || !Bun.deepEquals(facts, originalFacts, true) : typeof stamp === "string"
            ? !sameScope(facts.scope, now.scope) || digest(now) !== stamp : !isDeepStrictEqual(now, stamp))
            || !prior && !turn && (!address(resolver, now) || writer(now) !== owner)
            || now.catalog && writer(now.catalog) !== aggregate) return false;
          if (now.leadAccess && (!registration || !issuer || issuer !== source.leadIssuer || !lead
            || !Bun.deepEquals(now.leadAccess.registration, registration, true)
            || !Bun.deepEquals(registration, issuer.registration(), true)
            || !Bun.deepEquals(issuer.original(now.leadAccess.member.scope), now.producer, true)
            || !Bun.deepEquals(held.liveActor?.member(), now.leadAccess.member, true))) return false;
          if (facts.binding?.desk) {
            const { approved } = facts.binding.desk;
            if (!recovery || !same(facts.binding, held.unit?.(app.db, approved.call.op, 0))
              || !same(approved, held.approved?.(app.db, structuredClone(approved.call)))) return false;
          }
          if (!recovery) {
            const account = resolver.inventory(locator.user).scope;
            const issued = now.assignment?.member ? now.assignment.issuer : now.deliveryProof?.launch?.issuer;
            if (!matches(now.registry, read ? read.facts.registry : (turn || lead) && issuer?.registry ? issuer.registry() : source.registry()) || !matches(now.limits, source.limits())
              || account.host !== env.id || account.user !== now.scope.user
              || (issued ? !same(issued, account) : account.principal !== now.scope.principal)
              || account.generation !== now.scope.generation) return false;
            if (page?.target.kind === "talks" && !catalog(resolver, { scope: now.scope, store: now.store, root: now.root })) return false;
          }
          const c = now.catalog?.scope;
          if (pageRead?.refs) {
            // The signed reader resolved the catalog independently of the
            // thread in this admission. Both writer ids matched above.
            if (now.live?.action.kind !== "stopTalk" || !auth || !authenticated(app, auth) || signal.aborted
              || now.recipient !== now.scope.principal || c && (!Object.hasOwn(c, "chat") || c.user !== locator.user
                || c.principal !== now.recipient || !pageRead.refs.some(ref => same(ref, c.grant)))) return false;
            if (witness) witness.refs = pageRead.refs;
          } else {
            if (now.catalog && !catalog(resolver, now.catalog)) return false;
            if (c && (!Object.hasOwn(c, "chat") || !held.visible(app.db, c, now.recipient, c.grant)
              || held.external(app.db, c.grant) !== "current")) return false;
          }
          if (recovery) return true;
          // Both holds address the same registered writer and chat. Check
          // the pending operation last on every call, including placement.
          // It resolves that writer and chat stamp again on this stack.
          if (prior) return prior.check(placing);
          const nowStamp = chatStamp(store, facts.scope);
          return stampOfTurn ? nowStamp === stampOfTurn.original || nowStamp === stampOfTurn.pending : nowStamp === original;
        };
        const candidate = page && "control" in page ? press(facts, page.target, page.control, page.variant) : undefined;
        if (page && !("control" in page)) readDestination(facts, page.target, read);
        const retainedWriter = prior && stampOfTurn?.retainedWriter;
        const currentWriter = () => {
          if (!lead) return writer(facts) === owner && address(resolver, facts);
          const at = { user: facts.scope.user, chat: facts.scope.chat, session: facts.root };
          return retainedWriter ? retainedWriter(at, facts.store) : resolver.writer(at, facts.store) === owner;
        };
        const retained = () => !app.builds.stopping.aborted && peer === handle && currentWriter()
          && matches(installation, resolver.inventory(locator.user).scope);
        const deliver = () => !draining && allowed() && retained()
          && chatStamp(store, facts.scope) === original && held.delivery?.(app.db) === true;
        op = new Operation(app, clock, facts, held, handle, check, retained, candidate, deliver, sponsor, prior);
        requireEvidence(op.current(), "forbidden");
        if (stampOfTurn) stamps.set(op, stampOfTurn);
        active.add(op);
        questions.track(op, true);
        untrack = track(op);
        const result = await local.run(op, async (operation: Operation, storedNow: () => void) => {
          requireEvidence(!facts.deliveryProof || checkDelivery?.(operation.evidence), "forbidden");
          return call(operation, storedNow);
        }, op, () => {
          requireEvidence(pending && !stored && op?.current(), "stale");
          stored = true;
        });
        if (auth) requireEvidence(op.checkpoint(), "stale");
        sponsor?.advance?.();
        completed = true;
        return result;
      } finally {
        if (op) {
          questions.track(op, false);
          untrack?.();
          active.delete(op);
          op.close(completed);
        }
        held.release();
      }
    } finally {
      if (pending) app.builds.stopping.removeEventListener("abort", cancel);
      if (--opening === 0 && (draining || stop.signal.aborted)) drained.resolve();
    }
  }

  env.work = source.work(() => {
    const op = local.getStore();
    if (!op?.facts.producer || op.facts.use.kind === "recover" || !op.current()) return;
    return { child, dispatched: id => dispatch(op, id), sponsorship: structuredClone(op.sponsor?.capture),
      facts: structuredClone(op.facts), evidence: op.evidence, effects: op.effects, current: () => op.current() };
  }, (publish, check) => {
    requireEvidence(!publishDelivery, "conflict");
    publishDelivery = publish;
    checkDelivery = check;
  });
  const prepare = source.history;
  const lane: LaneAuthority = {
    firstCatalog(auth, signal) {
      if (!ready || draining || !peer || signal.aborted || stop.signal.aborted || app.builds.barred ||
        !source.firstCatalog?.(auth) || !authenticated(app, auth) || !lane.current() ||
        Buffer.compare(cursorKey, source.cursorKey) !== 0) return false;
      app.builds.admitted();
      return true;
    },
    emptyTalks(scope) {
      const op = bound(scope);
      const { use } = op.facts;
      requireEvidence(use.kind === "summary" && use.target.kind === "talk-heads", "forbidden");
      const confirm = source.emptyTalks?.(scope);
      if (confirm) return () => local.getStore() === op && op.current() && confirm();
    },
    ...(prepare && {
      async prepareHistory() {
        const api = harness().talks;
        const backfill = api?.backfill;
        if (!api || !backfill || !ready || draining) return;
        const signal = AbortSignal.any([stop.signal, app.builds.stopping, app.builds.withdrawing]);
        let failure: unknown;
        let previous: { session: string; checkpoint: string } | undefined;
        await prepare(signal, async session => {
          if (signal.aborted || harness().talks !== api || api.backfill !== backfill) return false;
          return run({ kind: "history", user: user(), session }, signal, async op => {
            if (active.size > op.facts.limits.scan || [...active].some(other => other !== op &&
              other.scope.session === session && (other.facts.enrollment || other.candidate))) return false;
            const { checkpoint } = op.facts;
            if (previous?.session === session && previous.checkpoint !== checkpoint || !op.current()) return false;
            previous = { session, checkpoint };
            const result = await backfill.call(api, structuredClone(op.scope), signal);
            return op.current() && result === "indexing";
          }).catch(error => {
            failure ??= error;
            return false;
          });
        });
        if (failure) throw failure;
      },
    }),
    ...(source.openThread && {
      async openThread(auth, chat, signal) {
        requireEvidence(ready && peer && !draining && !app.builds.barred && authenticated(app, auth), "forbidden");
        const made = await source.openThread!(structuredClone(auth), chat,
          AbortSignal.any([signal, stop.signal, app.builds.stopping]));
        requireEvidence(ready && peer && !draining && !signal.aborted && authenticated(app, auth), "stale");
        return made;
      },
      withdrawThread: source.withdrawThread,
    }),
    steering: source.steering, closeIntent: source.closeIntent,
    current() {
      if (!ready || draining || app.builds.stopping.aborted) return;
      try {
        const view = source.inventory(user());
        if (view.state === "ready" && same(installation, view.scope)) return structuredClone(view.scope);
      } catch { /* A lost grant cannot certify idle. */ }
    },
    async activate() {
      requireEvidence(peer && !starting && !ready && !draining && !stop.signal.aborted, "unavailable");
      const resolver = source;
      const owner = user();
      const scan = app.config.workers.readSources;
      const gate = app.builds.inventoryStartup;
      const current = () => gate !== "blocked" && app.builds.inventoryStartup === gate &&
        !stop.signal.aborted && !draining && user() === owner;
      const barrier = () => {
        const state = resolver.inventory(owner);
        const { principal, generation, grant } = state.scope;
        requireEvidence(current() && state.barred && state.scope.user === owner
          && state.scope.host === env.id && [principal, generation, grant?.space,
            grant?.id, grant?.kind, grant?.rev, grant?.digest].every(nonblank), "unresolved");
        return state;
      };
      const identity = structuredClone(barrier().scope);
      installation = identity;
      starting = true;
      try {
        let unresolved = false;
        const recover = async (key: Recovery, id?: number) => {
          requireEvidence(same(identity, barrier().scope) && nonblank(key.store) && nonblank(key.op)
            && Number.isSafeInteger(key.index) && key.index >= 0, "unresolved");
          try {
            await run({ kind: "recover", user: owner, key: structuredClone(key) }, stop.signal, async op => {
              if (id !== undefined) await op.effects.settleOriginal(op.facts, id);
              else requireEvidence(await resolver.recover(structuredClone(op.scope), structuredClone(key),
                async intent => {
                  await op.effects.settleOriginal(op.facts, intent);
                  // A local settled bit cannot clear a key still observed on Pi.
                  const own = await op.effects.decision(op.scope, key.op, key.index);
                  requireEvidence(own && own.state !== "unresolved" && peer && op.current() &&
                    same(own, await peer.decision(op.scope, key.op, key.index)) && op.current(), "unresolved");
                }) === "settled", "unresolved");
            });
          } catch { unresolved = true; }
        };
        await discover(app, owner, recover);
        const signal = AbortSignal.any([stop.signal, app.builds.stopping]);
        for await (const batch of resolver.pending(owner, scan, signal)) {
          requireEvidence(!signal.aborted && same(identity, barrier().scope), "unresolved");
          requireEvidence(batch.length <= scan, "unavailable");
          for (const key of batch) await recover(key);
        }
        const end = barrier();
        const verified = (view: typeof end) => view.state === "ready" && same(identity, view.scope)
          && !unsettled(app, owner) && !app.db.inTransaction && !app.writes.waiting && !opening && current();
        requireEvidence(!unresolved && verified(end), "unresolved");
        if (gate === "return") requireEvidence(app.builds.openReturningInventory(() => resolver.open()), "unresolved");
        else resolver.open();
        const opened = resolver.inventory(owner);
        requireEvidence(opened.barred === (gate === "return") && verified(opened), "unresolved");
        ready = true;
      } catch (error) {
        throw error instanceof EvidenceError ? error : new EvidenceError("unresolved");
      } finally {
        starting = false;
        if (!ready) installation = undefined;
      }
    },
    async receipt(auth, key, action, signal) {
      const target = structuredClone(key);
      const caller = structuredClone(auth);
      // The page checks the destination. Only the signed original can be withdrawn.
      const stopReceipt = AbortSignal.any([signal, stop.signal, app.builds.stopping]);
      return lane.read(caller, { kind: "talk", operation: "talk-page", depth: "summary",
        id: target.session, chat: target.chat, session: target.session }, stopReceipt,
        async () => await source.receipt?.(caller, target, action, stopReceipt) === true);
    },
    async post(auth, session, message, sink, signal, stored, read) {
      const locator = { kind: "post", user: user(), session, run: crypto.randomUUID(), message, read: structuredClone(read) } satisfies Lookup;
      // A selected read needs its own idle thread. Never attach it to a
      // busy run or admit it behind an earlier still active enrollment.
      const idle = (self?: Operation) => active.size <= source.limits().scan && ![...active].some(op =>
        op !== self && op.facts.enrollment && op.scope.user === locator.user && op.scope.session === session);
      if (locator.read?.kind === "correction") requireEvidence(idle(), "conflict");
      await run(locator, signal, async (op, markStored) => {
        const api = harness();
        const { user, chat, session } = op.scope;
        if (locator.read?.kind === "correction") requireEvidence(chat === locator.read.chat && idle(op), "conflict");
        requireEvidence(api.talk && op.facts.agent, "unavailable");
        let placed = false;
        await api.talk({ user, session, ...(chat && { chat }) }, op.facts.agent.definition, message, sink, signal,
          { stored: () => {
            requireEvidence(!placed && op.current(), "stale");
            markStored();
            placed = true;
            stored?.();
          } });
        requireEvidence(placed, "unavailable");
        if (source.tasks && op.children.size) {
          const tasks = source.tasks;
          requireEvidence(outbox && peer && op.current(), "forbidden");
          for (const child of op.children.values()) {
            const pin = child.facts.deliveryProof?.child;
            if (!pin) continue;
            requireEvidence(tasks.saved(pin), "forbidden");
            const { scope, actor, origin } = child.facts;
            const facts = { ...child.facts, use: { kind: "evidence", action: "coverage",
              target: { space: scope.path.space, kind: "coverage", id: actor, rev: scope.generation,
                digest: digest(["coverage", actor, [origin, actor, null]]) } } } satisfies typeof child.facts;
            // The first pending read discovers the generation. It cannot
            // publish, and only the original saved child can inspect it.
            const probe = new Operation(app, clock, facts, child.held, peer,
              () => child.current() && tasks.inspect(facts), child.retained);
            try {
              const head: DeliveryOutbox = outbox;
              const packet = await local.run(probe, () => head.pending(scope, signal));
              requireEvidence(probe.current() && head === outbox, "stale");
              if (packet) await tasks.deliver(auth, pin, packet, child.evidence.path, signal);
            } finally { probe.close(); }
          }
        }
        // A dispatch attempt is durable before its last authorization
        // check. Seal a read only after this operation pinned that grant.
        await op.held.finishTalk?.(readOp => op.checkpoint() && (readOp === undefined || !!op.dispatched(readOp)));
      }, undefined, structuredClone(auth));
    },
    startJob: source.jobs?.start, resumeJob: jobs?.resume,
    async jobApproval(call, job) {
      const op = local.getStore();
      if (!op) return;
      try { return await questions.select(op, call, job, lane.jobReadLimits()); }
      catch { call.signal.throwIfAborted(); }
    },
    jobReadLimits() {
      const { rows, scan, bytes, preview, documentBytes } = source.limits();
      const live = app.config.live;
      return { rows: Math.min(rows, scan, live.boardReadRows), bytes: Math.min(bytes, live.boardReadBytes),
        preview: Math.min(preview, live.traceShownChars), documentBytes };
    },
    async read(auth, target, signal, call, expectedHead) {
      const page = structuredClone({ auth, target, expectedHead });
      const selected = page.target;
      if (selected.kind === "run" && selected.operation !== "run-heads") {
        const { chat, session, turn, run: trace, id, generation } = selected;
        requireEvidence(trace && trace === id && authenticated(app, page.auth), "forbidden");
        requireEvidence(generation, "unavailable");
        const heads: ReadTarget = { chat, session, turn, run: trace, kind: "run", id, depth: "summary",
          operation: "run-heads", generation: source.inventory(user()).scope.generation };
        const found = await run({ kind: "page", user: user(), target: heads }, signal, async op => {
          const scope = structuredClone(op.scope);
          let cursor: string | undefined;
          // A point read can pin a single bounded head page for this check.
          const budget = page.expectedHead;
          let cut: string | undefined;
          const limit = budget ? 1 : op.facts.limits.scan;
          for (let index = 0; index < limit; index++) {
            signal.throwIfAborted();
            const rows = await harness().watches.runHeads?.(scope, trace, { cursor, signal,
              ...(budget && { limit: budget.limit, scan: budget.limit, bytes: budget.bytes }) });
            requireEvidence(rows && !rows.unavailable && !rows.gaps.length, "unavailable");
            requireEvidence(op.current() && same(rows.scope, scope.path) && rows.epoch === scope.path.epoch
              && rows.generation === scope.generation && (cut === undefined || cut === rows.asOf), "stale");
            if (budget) {
              const matches = rows.items.filter(row => row.generation === generation);
              const head = matches[0];
              requireEvidence(rows.asOf && matches.length === 1 && head?.run === trace && head.state === "ended"
                && head.high === budget.high && head.rev === budget.rev, "stale");
              return op.facts;
            }
            if (rows.items.some(row => row.run === trace && row.generation === generation)) return op.facts;
            requireEvidence(rows.more && rows.next && rows.next !== cursor, "unavailable");
            cut = rows.asOf;
            cursor = rows.next;
          }
          throw new EvidenceError("unavailable");
        }, { auth: page.auth, target: heads });
        return run({ kind: "page", user: user(), target: selected }, signal, op => {
          requireEvidence(sameScope(op.scope, found.scope) && same(op.facts.origin, found.origin), "stale");
          return call(structuredClone(op.scope));
        }, page);
      }
      return run({ kind: "page", user: user(), target: selected }, signal, async op => {
        const scope = structuredClone(op.scope);
        if (scope.chat && selected.operation === "talk-page" && selected.generation && source.tasks) {
          await source.tasks.settle(page.auth, scope, op.facts.store, signal);
          requireEvidence(op.current(), "stale");
        }
        if (op.facts.threadRun) {
          const rows = await harness().watches.runHeads?.(scope, selected.id, { limit: 1, signal });
          requireEvidence(rows && !rows.unavailable && rows.items[0]?.run === selected.id, "unavailable");
          requireEvidence(op.current() && same(rows.scope, scope.path) && rows.epoch === scope.path.epoch
            && rows.generation === scope.generation, "stale");
        }
        return call(scope);
      }, page);
    },
    async command(auth, target, control, variant, signal, call, witness) {
      const page = structuredClone({ auth, target, control, variant });
      return run({ kind: "page", user: user(), target: page.target, op: page.control.op, witness }, signal, op => {
        requireEvidence(op.candidate, "forbidden");
        return call(structuredClone(op.candidate.scope), cancel => op.bindStop(cancel));
      }, page);
    },
    async produce(producer, signal, call) {
      return run({ kind: "producer", user: user(), producer: structuredClone(producer) }, signal,
        op => call(structuredClone(op.scope), { evidence: op.evidence, effects: op.effects }));
    },
    desk,
    correction: admission => correction(local.getStore(), admission),
    trace: target => local.getStore()?.trace(target) === true,
    beatCount: (scope, work) => local.getStore()?.beatCount(scope, work),
  };
  app.builds.pending(() => opening + Number(starting));
  // A receiver can drain a buffered event on a different async stack.
  // Keep the original publisher's predicate through that final delivery.
  const receiver: import("../trace").TraceReceiver = legacy;
  requireEvidence(receiver.bindTrace, "unavailable");
  const ingest = receiver.bindTrace(app.config.live, app);
  const traces = new WeakMap<Operation, Required<Environment["trace"]>>();
  function trace() {
    const op = local.getStore();
    if (!op) return;
    let port = traces.get(op);
    if (!port) {
      port = liveTrace(app.live, legacy, op, item => ingest(op, item));
      traces.set(op, port);
    }
    return port;
  }
  env.trace = {
    event: record => legacy.event(record), delta: delta => legacy.delta(delta),
    async flush() {
      const op = local.getStore();
      if (op) await ingest.flush(op);
      await legacy.flush();
    },
    record: item => trace()?.record(item), stream: item => trace()?.stream(item),
  };
  // Only the original producer can inspect a head. Its independently issued
  // publication hold selects a single immutable packet, including on retry.
  const deliveries: DeliveryOutbox = {
    async pending(scope, signal) {
      const op = bound(scope);
      const { use, deliveryProof: request } = op.facts;
      requireEvidence(outbox && request && use.kind === "evidence" && use.action === "coverage", "forbidden");
      const packet = await outbox.pending(scope, signal);
      requireEvidence(op.current() && checkDelivery?.(op.evidence), "forbidden");
      if (packet) {
        const { admission, lead, launch } = request;
        requireEvidence(packet.task === (lead?.task ?? admission?.locator.generationTask ?? launch?.task) &&
          (lead || admission ? packet.input === (lead?.input ?? admission?.locator.input) :
            Number.isSafeInteger(packet.input) && packet.input > 0), "forbidden");
      }
      return packet;
    },
    async flush(scope, signal) {
      const { use, deliveryProof: request } = bound(scope).facts;
      requireEvidence(outbox && request?.packet && use.kind === "evidence" && use.action === "publish", "forbidden");
      return outbox.flush(scope, signal);
    },
  };
  source.tasks?.connect(deliveries);
  function enrolledAnswer(answer: Harness["answer"]): Harness["answer"] {
    return async (request, sink, signal) => {
      const req = structuredClone(request);
      const { user, chat, session, turn } = req.scope;
      if (handoff) {
        const accepted = sink.accepted;
        requireEvidence(user === app.config.lumiverse.user && !signal.aborted && (issuer?.launch || typeof accepted === "function"), "forbidden");
        return run({ kind: "turn", user, scope: structuredClone(req.scope) }, signal, async op => {
          const { use, origin, basis } = op.facts;
          requireEvidence(use.kind === "evidence" && use.action === "record" && use.target.digest === digest([req])
            && (!req.work || same(req.work, origin)) && (!req.basis || same(req.basis, basis)), "forbidden");
          return answer(req, {
            progress: sink.progress.bind(sink), thinking: sink.thinking?.bind(sink),
            finish: sink.finish.bind(sink), error: sink.error.bind(sink),
            content() { throw new EvidenceError("forbidden"); },
            async accepted(part, span, delta) {
              const writer = local.getStore();
              requireEvidence(sink.accepted === accepted && writer && op.current()
                && writer.current() && writer.facts.run === part.run && writer.facts.use.kind === "effect"
                && writer.facts.use.action === "reply.release" && same(writer.facts.binding?.approval.release?.part, part.part), "forbidden");
              if (writer.held.placeLead) {
                const state = await writer.held.placeLead(() => sink.accepted === accepted && op.current() && writer.current(), part, span, delta);
                if (state === "placed" && writer.held.outline) {
                  // Failure to retain a read selection cannot undo an accepted answer.
                  try { await retainSelection(app, store, source, writer); } catch { /* No selection is available for this reply. */ }
                }
                return state;
              }
              requireEvidence(!issuer?.launch && accepted, "forbidden");
              return accepted.call(sink, part, span, delta);
            },
          }, signal);
        });
      }
      const producer = issuer?.original(structuredClone(req.scope));
      requireEvidence(issuer && issuer === source.leadIssuer && producer && user === app.config.lumiverse.user, "forbidden");
      return run({ kind: "producer", user, producer: structuredClone(producer) }, signal, async op => {
        const { scope, agent, origin, basis, enrollment, leadAccess } = op.facts;
        requireEvidence(leadAccess && enrollment && agent && scope.chat === chat && scope.session === session
          && scope.turn === turn && req.lead === agent.definition && enrollment.request.inputDigest === digest(req)
          && (!req.work || same(req.work, origin)) && (!req.basis || same(req.basis, basis))
          && same(issuer.original(structuredClone(req.scope)), producer)
          && env.authority?.producer?.contractTools?.current()?.current(), "forbidden");
        return answer(req, sink, signal);
      });
    };
  }
  const panes = (turns: Turns) => installedPanes(app, turns, source, (auth, target, signal, held, call) =>
    run({ kind: "page", user: user(), target }, signal, op => call(op.facts.use), { auth, target }, auth, undefined, held));
  return { lane, panes, enrolledAnswer, deliveries, drain() { draining = true; }, close };
}
