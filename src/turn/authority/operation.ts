// §5.revisions, §5.recovery. The write queue may drain on another request's
// stack. Each instance closes over one hold and rechecks it inside the write.
import type {
  AuthorityLease, Clock, ContractFences, EffectIntent, Fence, OwnerCandidate, Receipt, TrustedScope, WorkRef,
} from "rp-harness/contract";
import type { App } from "../../app";
import { EffectService, type EffectPolicy } from "../effects";
import { EvidenceService } from "../evidence";
import { digest, requireEvidence, same } from "../evidence/scope";
import { type press, sameScope } from "./owner";
import { beatProof } from "./proof";
import type { Admission, Catalog, Held, TraceTarget } from "./types";

function selection(a: Admission) {
  if (!a.beats) return [];
  const { chosen, revision, window, role } = a.beats;
  return [chosen.artifact, ...revision.parts, ...(window ? [window.head] : []), ...(role ? [role] : [])];
}

class Effects extends EffectService {
  constructor(evidence: EvidenceService, policy: EffectPolicy, private readonly grant: Admission["binding"]) {
    super(evidence, policy);
  }

  protected override original(key: Pick<EffectIntent, "op" | "index">) {
    const binding = this.grant;
    requireEvidence(binding && key.op === binding.request.intent.op && key.index === binding.request.intent.index, "forbidden");
    const entry = super.original(key);
    requireEvidence(!entry || same(entry.request, binding.request) && entry.pin.bindingRev === binding.approval.bindingRev, "conflict");
    return entry;
  }

  confirmed(a: Admission, intent: EffectIntent, receipt: Receipt) {
    const entry = this.original(intent);
    return !!entry && entry.request.mode === "paired" && same(entry.request, a.binding?.request)
      && entry.pin.bindingRev === a.binding?.approval.bindingRev && entry.decision?.state === "committed"
      && same(entry.request.intent, intent) && same(entry.decision.receipt, receipt) && this.attributed(entry, receipt);
  }

  async settleOriginal(a: Admission, id: number) {
    const { use, binding } = a;
    requireEvidence(use.kind === "recover" && binding, "unresolved");
    const entry = this.original(use);
    requireEvidence(entry?.id === id && same(entry.request, binding.request) && entry.pin.bindingRev === binding.approval.bindingRev
      && (entry.request.mode === "peer" || entry.decision), "unresolved");
    await this.recover(use.op, use.index);
    requireEvidence(this.original(use)?.settled, "unresolved");
  }
}

export class Operation {
  readonly evidence: EvidenceService;
  readonly effects: Effects;
  readonly scope;
  #live = true;
  #admitted = false;

  constructor(app: App, clock: Clock, readonly facts: Admission, held: Held, peer: ContractFences,
    readonly check: () => boolean, readonly candidate?: ReturnType<typeof press>) {
    const { scope, store, use, recipient, limits, binding, producer } = facts;
    this.scope = candidate?.scope ?? scope;
    const recovery = use.kind === "recover";
    const evidence = this.evidence = new EvidenceService({
      db: app.db, writes: app.writes, now: () => clock.now(), rows: limits.rows, bytes: limits.bytes,
      scope: this.scope, store, recipient,
      authorize: (db, s, action) => db === app.db && sameScope(s, this.scope) && this.valid()
        && (action === "recover" ? !!binding : !recovery && (action === "read" || !!producer && this.current())),
      visible: (db, s, to, ref) => to === recipient && held.visible(db, s, to, ref),
      external: (db, ref) => held.external(db, ref),
      attest: (db, r) => !!producer && held.attest(db, r),
      observed: (db, r) => !!producer && held.observed(db, r),
      producer: (_, event) => use.kind === "evidence" && use.action === "publish" && event.sourceStore === store
        && event.id === use.target.id && event.rev === use.target.rev && same(event.work, facts.origin)
        && event.audience.includes(recipient) && digest(event) === facts.eventDigest,
      intake: (db, event) => held.intake(db, event),
    });
    evidence.bounded(facts);
    this.effects = new Effects(evidence, {
      releaseAction: "reply.release",
      registry: async () => structuredClone(facts.registry),
      approve: (db, s, request) => {
        if (db !== app.db || !binding || recovery || !sameScope(s, scope)
          || !same(request, binding.request) || !this.current()) return;
        const approval = structuredClone(binding.approval);
        approval.pinned.push(...structuredClone(selection(facts)));
        return approval;
      },
      disclose: (_, request) => !recovery && same(request, binding?.request) && this.valid(),
      confirmed: (db, request) => this.valid() && same(request, binding?.request) ? held.destination(db) : undefined,
    }, binding);
    this.effects.connect(peer);
    if (!recovery && facts.beats) {
      requireEvidence(!("root" in facts.origin) && beatProof(facts, facts.origin), "unresolved");
    }
  }

  private valid(): boolean {
    try {
      if (this.#live && this.check()) return true;
    } catch { /* Lost or unreadable authority is terminal for this operation. */ }
    return this.#live = false;
  }

  current(): boolean {
    if (!this.valid()) return false;
    const { scope, basis, use, origin, binding } = this.facts;
    if (use.kind === "recover") return true;
    const refs = [scope.grant, ...basis.sources];
    if ("root" in origin) refs.push(origin.root);
    if (binding) refs.push(...binding.approval.pinned);
    refs.push(...selection(this.facts));
    try {
      if (this.evidence.compare({ ...basis, sources: refs }).status === "current") return true;
    } catch { /* A failed proof must not become current on a later call. */ }
    return this.#live = false;
  }

  authorize(candidate: OwnerCandidate, phase: "admission" | "effect") {
    if (!this.candidate || !sameScope(candidate.scope, this.scope) || !same(this.candidate, candidate)
      || !this.current()) return false;
    if (phase === "admission") this.#admitted = true;
    return this.#admitted && (phase === "admission" || phase === "effect");
  }

  match(scope: TrustedScope, op: string, index: number) {
    const intent = this.facts.binding?.request.intent;
    requireEvidence(intent && intent.op === op && intent.index === index && sameScope(scope, this.scope) && this.current(), "forbidden");
    return this.effects;
  }

  lease(key: Uint8Array): AuthorityLease & { catalog?: Catalog } {
    const { root, store, actor, run, agent, origin, checkpoint, basis, use, limits, catalog, binding } = this.facts;
    const snapshot = { scope: this.scope, root, store, actor, run, agent, origin, checkpoint, basis, use, limits, catalog };
    const data = structuredClone(snapshot);
    const cursorKey = Uint8Array.from(key);
    let live = true;
    const current = () => {
      try {
        if (live && this.current() && sameScope(data.scope, snapshot.scope) && same(data, snapshot)
          && (!data.catalog || Object.hasOwn(data.catalog.scope, "chat")) && Buffer.compare(key, cursorKey) === 0) return true;
      } catch { /* Invalidated below. */ }
      return live = false;
    };
    return Object.freeze({
      ...data, cursorKey, current,
      held: (fence: Fence) => {
        try {
          return current() && use.kind === "effect" && use.local && fence.op === use.intent.op
            && fence.index === use.intent.index && fence.bindingRev === use.bindingRev && this.effects.held(fence);
        } catch { return false; }
      },
      confirmed: (intent: EffectIntent, receipt: Receipt) => {
        try {
          return current() && same(intent, binding?.request.intent) && this.effects.confirmed(this.facts, intent, receipt);
        } catch { return false; }
      },
      release() { live = false; cursorKey.fill(0); },
    });
  }

  trace(t: TraceTarget) {
    const { scope, producer, traceAttempt, agent, run } = this.facts;
    const post = "root" in this.facts.origin && this.facts.use.kind === "evidence" && this.facts.use.target.kind === "talk";
    const attempt = post ? t.attempt === undefined || Number.isSafeInteger(t.attempt) && t.attempt > 0
      : !!producer && t.attempt === traceAttempt;
    return attempt && t.run === run && t.agent === agent?.id
      && t.generation === scope.generation && same(t.path, scope.path) && t.scope.user === scope.user
      && t.scope.chat === scope.chat && t.scope.turn === scope.turn && t.scope.session === scope.session && this.current();
  }

  beatCount(scope: TrustedScope, work: WorkRef) {
    if (this.facts.use.kind !== "recover" && sameScope(scope, this.scope) && this.current()) return beatProof(this.facts, work);
  }

  close() {
    this.#live = false;
    this.effects.disconnect();
  }
}
