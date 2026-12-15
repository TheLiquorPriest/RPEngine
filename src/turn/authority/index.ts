// §5.revisions. One environment per lane, a separate closed-over authority
// per operation. The private participant never appears on the Harness.
import { AsyncLocalStorage } from "node:async_hooks";
import type {
  AuthorityPort, Clock, ContractFences, Control, Environment, HostUserScope, OwnerCommand, TrustedScope,
} from "rp-harness/contract";
import type { App } from "../../app";
import type { CallAuth } from "../../app/routes";
import type { Store } from "../../store";
import { nonblank } from "../evidence/journal";
import { digest, EvidenceError, requireEvidence, same } from "../evidence/scope";
import { Operation } from "./operation";
import { authenticated, chatStamp, press, readDestination, sameScope } from "./owner";
import { validate } from "./proof";
import { discover, observer, unsettled } from "./recovery";
import type { AuthoritySource, Catalog, LaneAuthority, Lookup, Press, ReadTarget, Recovery, SeatOwner } from "./types";

export type * from "./types";

type Page = { auth: CallAuth } & ({ target: ReadTarget } | { target: Press; control: Control; variant: OwnerCommand });

export function mountAuthority(app: App, store: Store, clock: Clock, env: Environment, initial?: AuthoritySource) {
  const local = new AsyncLocalStorage<Operation>();
  const stop = new AbortController();
  const active = new Set<Operation>();
  const legacy = env.trace;
  let peer: ContractFences | undefined;
  let source: AuthoritySource | undefined;
  let cursorKey: Uint8Array | undefined;
  let starting = false;
  let startup: HostUserScope | undefined;
  let ready = false;
  let opening = 0;

  function close() {
    stop.abort();
    ready = false;
    peer = undefined;
    cursorKey?.fill(0);
    for (const op of active) op.close();
  }
  app.builds.stopping.addEventListener("abort", close, { once: true });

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

  const port = {
    async acquire() {
      const op = local.getStore();
      if (cursorKey && op?.current()) return op.lease(cursorKey);
    },
    inventory(scope) {
      if (stop.signal.aborted) return "closed";
      if (!source || !ready || !peer) return "unavailable";
      try {
        if (scope.user !== user() || scope.host !== env.id) return "forbidden";
        const view = source.inventory(scope.user);
        if (!same(scope, view.scope)) return "stale";
        if (!view.barred || opening || active.size || app.db.inTransaction || app.writes.waiting
          || unsettled(app, scope.user)) return "unresolved";
        return view.state;
      } catch { return "unavailable"; }
    },
    seat(owner: SeatOwner) {
      try {
        if (!ready || owner.user !== user() || !Object.hasOwn(owner, "chat")) return;
        const frozen = structuredClone(owner);
        const writer = source?.seat?.(structuredClone(frozen));
        if (writer) {
          const store = source?.store(frozen);
          if (store && writer.current()?.store === store) return observer(frozen, writer,
            () => ready && user() === frozen.user && !app.builds.barred && source?.store(frozen) === store);
        }
      } catch { /* No verified writer. */ }
    },
  } satisfies AuthorityPort & { seat(owner: SeatOwner): ReturnType<typeof observer> };
  env.authority = port;
  env.owner = {
    async authorize(candidate, phase) {
      try { return local.getStore()?.authorize(candidate, phase) === true; }
      catch { return false; }
    },
  };
  env.evidence = {
    async validate(scope, basis) {
      const op = bound(scope);
      requireEvidence(op.facts.use.kind !== "recover" && same(op.facts.basis, basis), "forbidden");
      return op.evidence.validate(scope, basis);
    },
    async resolve(scope, refs, recipient) {
      const op = bound(scope);
      requireEvidence(op.facts.use.kind !== "recover" && op.facts.recipient === recipient, "forbidden");
      return op.evidence.resolve(scope, refs, recipient);
    },
    async publish(scope, event) {
      return bound(scope).evidence.publish(scope, event);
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

  async function run<T>(locator: Lookup, signal: AbortSignal, call: (op: Operation) => Promise<T>, page?: Page) {
    const resolver = source;
    const handle = peer;
    const recovery = locator.kind === "recover";
    requireEvidence(resolver && handle && (recovery ? starting : ready), "unavailable");
    const allowed = () => {
      if (!(recovery ? starting : ready) || resolver !== source || handle !== peer || app.builds.barred
        || locator.user !== user() || signal.aborted || stop.signal.aborted || page && !authenticated(app, page.auth)
        || !cursorKey || Buffer.compare(cursorKey, resolver.cursorKey) !== 0) return false;
      const inventory = resolver.inventory(locator.user);
      return inventory.barred === recovery && (recovery || inventory.state === "ready")
        && inventory.scope.user === locator.user && inventory.scope.host === env.id;
    };
    requireEvidence(allowed(), "forbidden");
    opening++;
    try {
      const held = await resolver.hold(structuredClone(locator), AbortSignal.any([signal, stop.signal]));
      requireEvidence(held, "forbidden");
      let op: Operation | undefined;
      try {
        requireEvidence(allowed(), "forbidden");
        const facts = structuredClone(held.current(app.db));
        requireEvidence(facts, "forbidden");
        validate(facts, locator);
        const stamp = digest(facts);
        const original = recovery ? undefined : chatStamp(store, facts.scope);
        const check = () => {
          if (!allowed()) return false;
          const now = held.current(app.db);
          if (!now || !sameScope(facts.scope, now.scope) || digest(now) !== stamp || !address(resolver, now)) return false;
          if (page) {
            const account = resolver.inventory(locator.user).scope;
            if (account.host !== env.id || account.user !== now.scope.user || account.principal !== now.scope.principal
              || account.generation !== now.scope.generation) return false;
            if (page.target.kind === "talks" && !catalog(resolver, { scope: now.scope, store: now.store, root: now.root })) return false;
          }
          const c = now.catalog?.scope;
          if (now.catalog && !catalog(resolver, now.catalog)) return false;
          if (c && (!Object.hasOwn(c, "chat") || !held.visible(app.db, c, now.recipient, c.grant)
            || held.external(app.db, c.grant) !== "current")) return false;
          return recovery ? same(resolver.inventory(locator.user).scope, startup)
            : chatStamp(store, facts.scope) === original;
        };
        const candidate = page && "control" in page ? press(facts, page.target, page.control, page.variant) : undefined;
        if (page && !("control" in page)) readDestination(facts, page.target);
        op = new Operation(app, clock, facts, held, handle, check, candidate);
        requireEvidence(op.current(), "forbidden");
        active.add(op);
        const result = await local.run(op, call, op);
        if (page && !candidate) requireEvidence(op.current(), "stale");
        return result;
      } finally {
        if (op) {
          active.delete(op);
          op.close();
        }
        held.release();
      }
    } finally { opening--; }
  }

  function attach(input: AuthoritySource) {
    requireEvidence(!source && input.cursorKey instanceof Uint8Array && input.cursorKey.length >= 32, "unavailable");
    source = input;
    cursorKey = Uint8Array.from(input.cursorKey);
    if (input.work) env.work = input.work(port.acquire);
    if (input.trace) env.trace = input.trace(legacy, lane.trace);
  }

  const lane: LaneAuthority = {
    async activate(input) {
      requireEvidence(!starting && !ready && !stop.signal.aborted && env.durable && !env.durable.readOnly, "unavailable");
      if (input && input !== source) attach(input);
      const resolver = source;
      requireEvidence(resolver && peer, "unavailable");
      const owner = user();
      const scan = app.config.workers.readSources;
      const barrier = () => {
        const state = resolver.inventory(owner);
        const { principal, generation, grant } = state.scope;
        requireEvidence(!stop.signal.aborted && state.barred && state.scope.user === owner
          && state.scope.host === env.id && user() === owner && [principal, generation, grant?.space,
            grant?.id, grant?.kind, grant?.rev, grant?.digest].every(nonblank), "unresolved");
        return state;
      };
      const identity = structuredClone(barrier().scope);
      startup = identity;
      starting = true;
      try {
        let unresolved = false;
        const recover = async (key: Recovery, id?: number) => {
          requireEvidence(same(identity, barrier().scope) && nonblank(key.store) && nonblank(key.op)
            && Number.isSafeInteger(key.index) && key.index >= 0, "unresolved");
          try {
            await run({ kind: "recover", user: owner, key: structuredClone(key) }, stop.signal, async op => {
              if (id !== undefined) await op.effects.settleOriginal(op.facts, id);
              else requireEvidence(await resolver.recover(structuredClone(op.scope), structuredClone(key)) === "settled",
                "unresolved");
            });
          } catch { unresolved = true; }
        };
        await discover(app, owner, recover);
        for await (const batch of resolver.pending(owner, scan, stop.signal)) {
          requireEvidence(batch.length <= scan, "unavailable");
          for (const key of batch) await recover(key);
        }
        const end = barrier();
        requireEvidence(!unresolved && end.state === "ready" && same(identity, end.scope) && !unsettled(app, owner)
          && !app.db.inTransaction && !app.writes.waiting && !opening, "unresolved");
        ready = true;
      } catch (error) {
        throw error instanceof EvidenceError ? error : new EvidenceError("unresolved");
      } finally {
        starting = false;
        startup = undefined;
      }
    },
    async read(auth, target, signal, call) {
      const page = structuredClone({ auth, target });
      return run({ kind: "page", user: user(), target: page.target }, signal, op => call(structuredClone(op.scope)), page);
    },
    async command(auth, target, control, variant, signal, call) {
      const page = structuredClone({ auth, target, control, variant });
      return run({ kind: "page", user: user(), target: page.target, op: page.control.op }, signal, op => {
        requireEvidence(op.candidate, "forbidden");
        return call(structuredClone(op.candidate.scope));
      }, page);
    },
    async produce(producer, signal, call) {
      return run({ kind: "producer", user: user(), producer: structuredClone(producer) }, signal,
        op => call(structuredClone(op.scope), { evidence: op.evidence, effects: op.effects }));
    },
    trace: target => local.getStore()?.trace(target) === true,
    beatCount: (scope, work) => local.getStore()?.beatCount(scope, work),
  };
  if (initial) attach(initial);
  return { lane, close };
}
