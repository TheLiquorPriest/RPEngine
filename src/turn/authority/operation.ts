// §5.revisions, §5.recovery. The write queue may drain on another request's
// stack. Each instance closes over one hold and rechecks it inside the write.
import { isDeepStrictEqual } from "node:util";
import type {
  AuthorityLease, Check, Clock, ContractFences, EffectIntent, Fence, OwnerCandidate, Receipt, Ref, ReplyReleaseCandidate, ReplyRequest, ToolAdmission, TrustedScope, WorkRef,
} from "rp-harness/contract";
import type { App } from "../../app";
import { EffectService, type Command, type EffectPolicy } from "../effects";
import type { Entry } from "../evidence/journal";
import { EvidenceService } from "../evidence";
import { digest, type ReadWitness, requireEvidence, same } from "../evidence/scope";
import { type press, sameScope } from "./owner";
import { beatProof } from "./proof";
import type { Admission, ApprovalPlan, CancelAdapter, Catalog, ChildPlacement, DeskSlot, Held, ProducerPort, Sponsorship, TraceTarget, Unit } from "./types";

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
    const { approval } = binding;
    requireEvidence(!entry || same(entry.request, binding.request) && entry.pin.bindingRev === approval.bindingRev
      && same(entry.release, approval.release)
      && same(entry.resources, [...new Set([...approval.resources, digest(["target", entry.request.intent.target])])].sort())
      && approval.pinned.every(ref => entry.pin.pinned.some(pin => same(pin, ref))), "conflict");
    return entry;
  }

  protected override reversal(command: Command, group: string, versions: Receipt[]) {
    const b = this.grant;
    if (!b?.desk) return super.reversal(command, group, versions);
    const original = b.desk.approved.desk?.previous;
    return !!original && original.receipt.undoGroup === group && same([original.receipt], versions)
      && same(command, { ...b.request, args: b.args });
  }

  async reserve(): ReturnType<NonNullable<ProducerPort["prepare"]>> {
    const binding = this.grant;
    requireEvidence(binding && binding.request.mode === "paired" && binding.args !== undefined
      && binding.approval.checks.length, "unresolved");
    const { reserved } = await this.reserveIntent({ ...binding.request, mode: "paired", args: binding.args });
    const entry = this.original(binding.request.intent);
    requireEvidence(entry, "unresolved");
    if (this.denied(entry.pin.id)) return { prepared: false, checks: [] };
    requireEvidence(reserved && this.owns(entry.pin), "unresolved");
    return { prepared: true, fence: structuredClone(entry.pin), checks: structuredClone(binding.approval.checks) };
  }

  owns(fence: Fence) {
    this.evidence.check("write");
    const entry = this.original(fence);
    if (!entry?.peer || entry.decision || entry.settled || !same(fence, entry.pin)) return false;
    const approval = this.approval(entry.request);
    return approval.checks.every(c => c.status === "satisfied") && approval.bindingRev === entry.pin.bindingRev
      && same(approval.pinned, entry.pin.pinned) && same(approval.resources, entry.resources);
  }

  denied(id: string) {
    const binding = this.grant;
    if (!binding || id !== this.fence(binding.request, binding.approval.bindingRev).id) return false;
    if (binding.request.mode === "peer") return !!this.refusal(binding.request, id);
    const entry = this.original(binding.request.intent);
    return !!entry?.settled && entry.decision?.state === "aborted" && entry.decision.fence === id
      && entry.outcome.receipt.state === "refused";
  }

  settledDesk(unit: Unit, receipt: Receipt, fence: Fence) {
    const entry = this.entry(unit.request.intent);
    if (unit.desk && entry?.settled && same(entry.pin, fence) && same(entry.request, unit.request) && entry.peer
      && entry.pin.bindingRev === unit.approval.bindingRev && entry.decision?.state === "committed"
      && same(entry.decision.receipt, receipt) && same(entry.outcome.receipt, receipt) && this.attributed(entry, receipt)) {
      return entry.outcome;
    }
  }

  confirmed(a: Admission, intent: EffectIntent, receipt: Receipt) {
    const entry = this.original(intent);
    return !!entry && entry.request.mode === "paired" && same(entry.request, a.binding?.request)
      && entry.pin.bindingRev === a.binding?.approval.bindingRev && entry.decision?.state === "committed"
      && (!a.binding?.desk || same(entry.outcome.receipt, receipt))
      && same(entry.request.intent, intent) && same(entry.decision.receipt, receipt) && this.attributed(entry, receipt);
  }

  // A paired acknowledgement may settle without inserting another receipt.
  // Verify the original writer's closure before contacting the peer and again
  // inside the transaction which releases the durable pins.
  private placed(entry: Entry) {
    const e = this.evidence;
    const proof = e.host.provenance(this.db, entry.scope,
      { table: "effect_receipt", value: entry.request, receipt: entry.outcome.receipt });
    requireEvidence(proof, "unresolved");
    const pinned = this.db.query("SELECT 1 FROM evidence_retention WHERE user=? AND destination=? AND origin=? AND kind=? AND item=?");
    const peer = this.db.query("SELECT 1 FROM evidence_peer WHERE user=? AND store=? AND generation=?");
    for (const p of proof.peers) {
      requireEvidence(peer.get(e.user, p.store, p.generation)
        && pinned.get(e.user, e.path, p.chat ?? "", "session", p.session), "unresolved");
    }
    for (const s of proof.sources) {
      requireEvidence(pinned.get(e.user, e.path, s.chat ?? "", s.kind, "item" in s ? s.item : ""), "unresolved");
    }
  }

  protected override settle(entry: Entry) {
    this.placed(entry);
    super.settle(entry);
  }

  override async recover(op: string, index: number) {
    await this.evidence.host.writes.run(() => {
      this.evidence.check("recover");
      const entry = this.original({ op, index });
      if (entry && !entry.settled) this.placed(entry);
    });
    return super.recover(op, index);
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
  readonly children = new Map<string, Operation>();
  // A completed handover changes which generation can record. It never
  // changes this operation's identity, original admission or read set.
  continuation?: readonly ChildPlacement[];
  // The public port re-enters the writer after awaiting its seat. Recheck
  // every approval made during this lease, including concurrent dispatches.
  readonly #plans = new Map<string, { approved: ApprovalPlan; step: number; dispatched: boolean; slot?: DeskSlot }>();
  // The reader takes a private copy once per lookup. It may recheck that
  // same admission through delivery, but a second lookup cannot reuse it.
  #selection?: ToolAdmission;
  claimSelection(admission: ToolAdmission) {
    return (this.#selection ??= admission) === admission;
  }
  // Tied to this enrollment only. A command or second producer cannot
  // borrow an automatic placement in place of a dispatched tool.
  leadBinding?: {
    revision: string;
    declared: boolean;
    before(action: string): Promise<Check | undefined>;
    release?: Check;
  };
  draft?: Ref;
  placement?: { request: ReplyRequest; candidate: ReplyReleaseCandidate; unit: Unit; bindingRev: string };
  #verified = false;
  #contractParent?: Operation;

  // The contract callbacks below re-enter this exact parent on every
  // observation. Only the requested use changes on an ordinary child.
  contract(app: App, clock: Clock, next: Admission, peer: ContractFences, check: () => boolean) {
    const child = new Operation(app, clock, next, this.held, peer, () => this.open && this.current() && check(), this.retained);
    child.#contractParent = this;
    return child;
  }

  verifiedDraft() {
    const draft = this.draft;
    if (draft && this.held.draftRevision?.(this.evidence.db) === draft.rev) {
      this.#verified = true;
      return draft;
    }
    if (this.#verified) this.#live = false;
  }
  // Only this operation can recognize a lease it actually issued. These
  // closures retain its original cut and lifetime, never a check result.
  readonly #leases = new WeakMap<AuthorityLease, {
    start: number; registered: boolean; outline: Held["outline"]; intact(): boolean; lose(): false;
  }>();
  #step = 0;
  #live = true;
  #admitted = false;
  #stop?: CancelAdapter;
  #effect = false;
  #closed = false;
  #completed = false;
  readonly #stopping: AbortSignal;
  get open() { return !this.#closed; }

  constructor(app: App, clock: Clock, readonly facts: Admission, readonly held: Held, peer: ContractFences,
    private readonly check: (placing?: string, witness?: ReadWitness) => boolean, readonly retained: () => boolean, readonly candidate?: ReturnType<typeof press>, private readonly deliver?: () => boolean,
    readonly sponsor?: { parent: Operation; child?: Operation; capture?: Sponsorship },
    private readonly prior?: { pending: Operation; check(placing?: string): boolean }) {
    const { scope, store, use, recipient, limits, binding, producer } = facts;
    this.scope = candidate?.scope ?? scope;
    this.#stopping = app.builds.stopping;
    const recovery = use.kind === "recover";
    const { provenance, leadRefs, visible, external } = held;
    const lead = !!facts.leadAccess || !!held.admitLead && !producer;
    const priorDesk = use.kind === "effect" && binding?.request.intent.kind === "gm_edit_undo"
      ? binding.desk?.approved.desk?.previous : undefined;
    const evidence = this.evidence = new EvidenceService({
      db: app.db, writes: app.writes, now: () => clock.now(), rows: limits.rows, bytes: limits.bytes,
      scope: this.scope, store, recipient,
      authorize: (db, s, action, witness) => {
        if (db !== app.db || !Object.hasOwn(s, "chat") || !Object.hasOwn(this.scope, "chat")
          || !(lead ? Bun.deepEquals(s, this.scope, true) : same(s, this.scope))) return false;
        // The lead's checkpoint enters this same read authorization before
        // walking any evidence. A draft must still be authorized before inspection.
        if (action === "write" && facts.leadAccess && producer && !recovery && !this.draft && !binding)
          return this.current();
        if (!this.valid(undefined, witness)) return false;
        if (action === "recover") return !!binding;
        if (recovery) return false;
        if (action === "write") return !!producer && this.current();
        if (witness && lead && leadRefs) {
          const refs = leadRefs(db, s, recipient, facts.beats);
          if (!this.open || !this.#live || held.leadRefs !== leadRefs || held.visible !== visible || held.external !== external) return false;
          witness.refs = refs;
        }
        return true;
      },
      provenance: (db, s, origin) => {
        if (db !== app.db || !db.inTransaction || !sameScope(s, this.scope) || !(producer || recovery)) return;
        if (origin.table === "effect_intent" || origin.table === "effect_receipt") {
          const reverse = priorDesk && origin.table === "effect_receipt" && origin.receipt.state === "reversed"
            && same(priorDesk.request, origin.value) && same({ ...priorDesk.receipt, state: "reversed", seq: origin.receipt.seq }, origin.receipt);
          if (!binding || !reverse && !same(binding.request, origin.value)) return;
          const { intent } = origin.value;
          if (origin.table === "effect_receipt" && (origin.receipt.op !== intent.op || origin.receipt.index !== intent.index
            || origin.receipt.attempt !== intent.origin.attempt)) return;
        } else if (recovery) return;
        if (!this.valid(origin.table) || held.provenance !== provenance) return;
        const retained = binding?.desk && origin.table === "effect_intent" ? { ...origin, deskUnit: binding } : origin;
        const proof = structuredClone(provenance.call(held, db, structuredClone(s), structuredClone(retained)));
        if (binding?.desk && origin.table === "effect_intent" && !same(binding, held.unit?.(db, binding.request.intent.op, 0))) return;
        if (proof?.complete !== true || !Array.isArray(proof.sources) || !Array.isArray(proof.peers)) return;
        this.evidence.bounded(proof, proof.sources.length + proof.peers.length);
        const peers = new Set<string>();
        let matched = false;
        for (const p of proof.peers) {
          const key = digest([p.chat ?? null, p.session, p.generation]);
          if (!Object.hasOwn(p, "chat") || peers.has(key)) return;
          peers.add(key);
          if (p.chat === scope.chat && p.session === facts.root && p.generation === scope.generation) {
            if (p.store !== store) return;
            matched = true;
          }
        }
        if (matched && db.inTransaction && this.valid(origin.table) && held.provenance === provenance) return proof;
      },
      visible: (db, s, to, ref) => to === recipient && held.visible(db, s, to, ref),
      external: (db, ref) => held.external(db, ref),
      attest: (db, r) => !!producer && held.attest(db, r),
      observed: (db, r) => !!producer && held.observed(db, r),
      producer: (_, event) => !facts.deliveryProof && use.kind === "evidence" && use.action === "publish" && event.sourceStore === store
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
      disclose: (_, request, outcome) => !recovery && this.valid() && (same(request, binding?.request)
        || !!priorDesk && same(request, priorDesk.request) && same(outcome.receipt, priorDesk.receipt)),
      confirmed: (db, request) => this.valid() && (same(request, binding?.request)
        || same(request, this.slot(request.intent.op)?.unit.request) && !!this.dispatched(request.intent.op)?.desk)
        ? held.destination(db, structuredClone(request.intent)) : undefined,
    }, binding);
    this.effects.connect(peer);
    if (!recovery && facts.beats) {
      requireEvidence(!("root" in facts.origin) && beatProof(facts, facts.origin), "unresolved");
    }
  }

  valid(placing?: string, witness?: ReadWitness): boolean {
    try {
      if (this.#live && this.check(placing, witness) && !this.#closed) return true;
    } catch { /* Lost or unreadable authority is terminal for this operation. */ }
    return this.#live = false;
  }

  current(): boolean {
    return !this.#stopping.aborted && this.checkpoint();
  }

  // Existing leases recheck every dependency through final settlement.
  // The installation permits that path only for the exact stored post.
  checkpoint(): boolean {
    if (!this.#live) return false;
    const { scope, basis, use, origin, binding } = this.facts;
    // compare() calls the same synchronous authority check before walking refs.
    if (use.kind === "recover") return this.valid();
    // valid() crosses the parent's current() (including its evidence
    // walk) synchronously. Never reuse it for a different cut or draft.
    const parent = this.#contractParent?.facts;
    if (parent && !this.draft && !binding && !this.facts.beats
      && parent.scope === scope && parent.store === this.facts.store && parent.recipient === this.facts.recipient
      && parent.limits === this.facts.limits && parent.origin === origin && parent.basis === basis
      && parent.enrollment === this.facts.enrollment && parent.checkpoint === this.facts.checkpoint) return this.valid();
    const refs = [scope.grant, ...basis.sources];
    if (this.draft) {
      try {
        const head = this.verifiedDraft();
        if (head) refs.push(head);
      } catch { return this.#live = false; }
    }
    if ("root" in origin) refs.push(origin.root);
    const record = this.facts.enrollment?.record;
    if (record) {
      refs.push(...record.proofs ?? []);
      for (const { material, position } of record.parts) {
        refs.push(material.source);
        if (material.requiredBy) refs.push(material.requiredBy);
        if (material.recoveryRef) refs.push(material.recoveryRef);
        if (position.alternative) refs.push(position.alternative);
      }
    }
    if (binding) refs.push(...binding.approval.pinned);
    refs.push(...selection(this.facts));
    try {
      if (this.evidence.compare({ ...basis, sources: refs }).status === "current") return this.#live;
    } catch { /* A failed proof must not become current on a later call. */ }
    return this.#live = false;
  }

  authorize(candidate: OwnerCandidate, phase: "admission" | "effect") {
    if (!this.candidate || !sameScope(candidate.scope, this.scope) || !same(this.candidate, candidate)
      || !this.current()) return false;
    if (phase === "admission") this.#admitted = true;
    if (phase === "effect") {
      if (this.facts.receiptOnly || !this.#admitted || this.facts.live && !same(this.held.head?.(), this.facts.live.head)) return false;
      this.#effect = true;
      return this.current();
    }
    return phase === "admission";
  }

  bindStop(cancel: CancelAdapter) {
    const kind = this.candidate?.variant.kind;
    requireEvidence((kind === "stopTurn" || kind === "stopLane") && !this.#stop && !this.#effect
      && this.facts.live?.confirmTurn && this.current(), "forbidden");
    this.#stop = cancel;
  }

  // Only the inserting writer has an effect check and a bound adapter.
  // Consume the callback before crossing the host boundary, even on loss.
  takeStop(candidate: OwnerCandidate) {
    if (!this.#effect || !this.#stop || !same(this.candidate, candidate) || !this.current()) return;
    const cancel = this.#stop;
    this.#stop = undefined;
    return cancel;
  }

  match(scope: TrustedScope, op: string, index: number) {
    const intent = this.facts.binding?.request.intent;
    requireEvidence(intent && intent.op === op && intent.index === index && sameScope(scope, this.scope) && this.current(), "forbidden");
    return this.effects;
  }

  approval(op: string) {
    return this.#plans.get(op)?.approved;
  }

  dispatched(id: string) {
    const entry = this.#plans.get(id);
    if (entry?.dispatched && this.approvalsSince(entry.step - 1)) return entry.approved;
  }

  slot(id: string) {
    return this.#plans.get(id)?.slot;
  }

  pin(approved: ApprovalPlan, dispatched: boolean, slot?: DeskSlot) {
    const id = approved.call.op;
    requireEvidence(this.open && (this.#plans.has(id) || this.#plans.size < this.facts.limits.scan), "unavailable");
    this.#plans.set(id, { approved, step: ++this.#step, dispatched, slot });
  }

  private approvalsSince(start: number, leadLease = false) {
    if (start === this.#step) return !leadLease || this.checkpoint();
    if (leadLease && (!this.#live || this.#closed)) return false;
    const stepAtRead = this.#step;
    // A lead's checkpoint already walks the registered policy proofs
    // and workflow. Read every current approval before that final walk.
    const covered = leadLease && [...this.facts.basis.contracts, ...this.facts.enrollment?.record.proofs ?? []];
    for (const { approved, step, slot } of this.#plans.values()) {
      if (step <= start) continue;
      const current = this.held.approved?.(this.evidence.db, structuredClone(approved.call));
      if (!(this.held.outline ? Bun.deepEquals(approved, current, true) : same(approved, current))) return false;
      if (slot?.fence && !same(slot.unit, this.held.unit?.(this.evidence.db, approved.call.op, 0))) return false;
      if (approved.desk && this.evidence.compare({ ...this.facts.basis,
        sources: [...approved.plan.approvals, ...approved.desk.approval.pinned] }).status !== "current") return false;
      if (!approved.read) continue;
      const sources = [approved.read.policy, ...approved.plan.approvals];
      if (covered && sources.every(ref => covered.some(item => Bun.deepEquals(ref, item, true)))) continue;
      if (this.evidence.compare({ ...this.facts.basis, sources }).status !== "current") return false;
    }
    return leadLease ? this.checkpoint() && this.#step === stepAtRead : this.valid();
  }

  // Two record leases can start at different steps. The earlier cut
  // covers their union on this one operation. Keep registered observers
  // and non-outline approvals on their individual paths.
  currentWith(first: AuthorityLease, second?: AuthorityLease): boolean {
    const a = this.#leases.get(first);
    const b = second && this.#leases.get(second);
    if (!a || second !== undefined && (!b || first === second) || !this.facts.leadAccess || this.#stopping.aborted) return false;
    const step = this.#step;
    const start = Math.min(a.start, b?.start ?? a.start);
    if (a.registered || b?.registered || start !== step && (!a.outline || a.outline !== this.held.outline || b && b.outline !== a.outline))
      return this.current() && first.current() && (!second || second.current());
    if (!a.intact() || b && !b.intact()) return false;
    try {
      if (this.approvalsSince(start, true) && step === this.#step && !this.#stopping.aborted)
        return a.intact() && (!b || b.intact());
    } catch { /* The oldest lease requires the complete comparison. */ }
    // A later lease may not cover the failed approval. Its own next
    // observation still has to verify every dependency from its cut.
    return b && b.start < a.start ? b.lose() : a.lose();
  }

  // The entered writer's check ends by calling this exact admission,
  // which checks the ticket and walks the pending operation in turn.
  currentTurn(parent: Operation, check: () => boolean, pending: AuthorityLease,
    writer: AuthorityLease, bound: AuthorityLease): boolean {
    if (!bound || this.prior?.pending !== parent || this.prior.check !== check) return false;
    const original = parent.#leases.get(pending);
    const step = parent.#step;
    if (!original || !original.intact()) return false;
    if ((original.registered || original.start !== step) && !pending.current()) return false;
    return this.currentWith(writer, bound) && parent.#live && parent.open && !parent.#stopping.aborted
      && step === parent.#step && original.intact();
  }

  lease(key: Uint8Array, registered?: (evidence: EvidenceService) => boolean): AuthorityLease & { catalog?: Catalog } {
    const { root, store, actor, run, agent, origin, checkpoint, basis, use, limits, catalog, binding } = this.facts;
    const start = this.#step;
    // Authentication remains the principal's. Only the addressed runner
    // is exposed as an actor on the Harness command lease.
    const v = this.candidate?.variant;
    const custody = this.facts.live?.custody;
    const id = this.facts.live && v && "agent" in v ? v.agent : custody?.actor;
    const selected = id && run ? this.facts.live?.head.members.find(m => m.run === run && m.agent.id === id) : undefined;
    const snapshot = { scope: this.scope, root, store, actor: id ?? actor, run, agent: selected?.agent ?? agent,
      origin: custody?.origin ?? origin, checkpoint: custody?.checkpoint ?? checkpoint, basis, use, limits, catalog };
    const data = structuredClone(snapshot);
    // A lead's original JSON cut has already passed the canonical
    // comparison. Compare its complete structure on each lease check
    // without sorting and serializing the same two trees again.
    const lead = !!this.facts.leadAccess;
    if (lead) requireEvidence(sameScope(data.scope, snapshot.scope) && same(data, snapshot), "forbidden");
    const cursorKey = Uint8Array.from(key);
    let live = true;
    const outline = !registered && lead && use.kind === "evidence" && use.action === "record" ? this.held.outline : undefined;
    const observed = outline
      ? () => this.approvalsSince(start, true)
      : () => this.checkpoint() && (!registered || registered(this.evidence)) && this.approvalsSince(start);
    const lose = (): false => { live = false; return false; };
    const intact = () => {
      try {
        if (live && (registered ? isDeepStrictEqual(data, snapshot) : lead ? Bun.deepEquals(data, snapshot, true) : sameScope(data.scope, snapshot.scope) && same(data, snapshot))
          && (!data.catalog || Object.hasOwn(data.catalog.scope, "chat"))
          && Buffer.compare(key, cursorKey) === 0) return live;
      } catch { /* Invalidated below. */ }
      return lose();
    };
    const current = () => {
      try {
        if (live && observed()) return intact();
      } catch { /* Invalidated below. */ }
      return lose();
    };
    const lease = Object.freeze({
      ...data, cursorKey, current,
      held: (fence: Fence) => {
        try {
          return current() && use.kind === "effect" && fence.op === use.intent.op
            && fence.index === use.intent.index && fence.bindingRev === use.bindingRev && (use.local ? this.effects.held(fence) : this.effects.owns(fence));
        } catch { return false; }
      },
      confirmed: (intent: EffectIntent, receipt: Receipt) => {
        try {
          const selected = this.slot(intent.op);
          if (selected) return current() && selected.used && !!selected.fence && same(intent, selected.unit.request.intent)
            && !!this.effects.settledDesk(selected.unit, receipt, selected.fence) && current();
          return current() && same(intent, binding?.request.intent) && this.effects.confirmed(this.facts, intent, receipt);
        } catch { return false; }
      },
      release() { live = false; cursorKey.fill(0); },
    });
    if (lead || this.held.admitLead && !this.facts.producer)
      this.#leases.set(lease, { start, registered: !!registered, outline, intact, lose });
    return lease;
  }

  private matches(t: TraceTarget) {
    const { scope, producer, traceAttempt, agent, run } = this.facts;
    const lifecycle = t.agent === undefined && t.attempt === undefined
      && (t.kind === "run_started" || t.kind === "run_ended" || t.kind === "resumed");
    const attempt = this.facts.enrollment && traceAttempt === undefined ? t.attempt === undefined || Number.isSafeInteger(t.attempt) && t.attempt > 0
      : t.attempt === traceAttempt;
    return !!producer && this.facts.use.kind !== "recover" && t.run === run
      && (lifecycle || !!agent && t.agent === agent.id && attempt)
      && t.generation === scope.generation && same(t.path, scope.path) && t.scope.user === scope.user
      && t.scope.chat === scope.chat && t.scope.turn === scope.turn && t.scope.session === scope.session;
  }

  trace(t: TraceTarget) {
    return this.open && this.matches(t) && this.current();
  }

  delivery(t: TraceTarget) {
    try {
      return this.open ? this.trace(t) : this.#completed && this.matches(t) && this.deliver?.() === true;
    } catch { return false; }
  }

  beatCount(scope: TrustedScope, work: WorkRef) {
    if (this.facts.use.kind !== "recover" && sameScope(scope, this.scope) && this.current()) return beatProof(this.facts, work);
  }

  close(completed = false) {
    if (this.#closed) return;
    this.#completed = completed && this.#live;
    this.#closed = true;
    this.#live = false;
    for (const child of this.children.values()) child.close();
    this.children.clear();
    this.#plans.clear();
    this.effects.disconnect();
  }
}
