// §5.revisions. Pi owns the actual conversation, task and effective call.
// The writer independently holds the submission, destination and approval.
import type { AsyncLocalStorage } from "node:async_hooks";
import type { AuthorityUse, Basis, Clock, ContractFences, ToolAdmission } from "rp-harness/contract";
import type { App } from "../../app";
import { nonblank } from "../evidence/journal";
import { digest, requireEvidence, same } from "../evidence/scope";
import { contractTools } from "./contracts";
import { checkedCut } from "./lead-outline";
import { Operation } from "./operation";
import { sameScope } from "./owner";
import { validate } from "./proof";
import type { Admission, ApprovalPlan, CorrectionGrant, LeadIssuer, ProducerCall, ProducerPort } from "./types";

function index(n: number) {
  return Number.isSafeInteger(n) && n >= 0;
}

export function enrolled(a: Admission, writer: string) {
  const { enrollment, producer, origin, use, scope, agent, run } = a;
  if (!enrollment) return;
  const { request, record, basis, submission, checkpoint } = enrollment;
  requireEvidence(producer && agent && a.recipient === agent.id && use.kind === "evidence" && use.action === "record" && !("root" in origin)
    && sameScope(request.scope, scope) && request.writer === writer && request.run === run && request.root === a.root
    && request.store === a.store && same(request.agent, agent) && request.inputDigest === use.target.digest
    && same(origin, enrollment.origin) && same(basis, a.basis) && nonblank(checkpoint) && nonblank(submission)
    && producer.submission === submission && producer.attempt === origin.attempt && producer.store === a.store
    && producer.run === run && producer.checkpoint === a.checkpoint
    && origin.session === scope.session && origin.job === agent.job && origin.run === run
    && (origin.conversation === undefined || /^[1-9][0-9]*$/.test(origin.conversation))
    && (use.target.kind === "talk" ? origin.talk === scope.session && record.role === "lead"
      : !!origin.conversation && !origin.talk && checkpoint === a.checkpoint)
    && (record.lead?.standing ? !!a.leadAccess && record.lead.key === scope.session
      && record.role === "stretch" && record.session === record.lead.standing.session
      && nonblank(record.session) && agent.key === record.lead.standing.key
      && origin.conversation === String(record.lead.standing.conversation)
      : record.session === scope.session && nonblank(record.role))
    && record.parts.length <= a.limits.scan && record.withdrawn.length <= a.limits.scan
    && record.withdrawn.every(nonblank) && (record.proofs?.length ?? 0) <= a.limits.scan, "forbidden");
  const ids = new Set<string>();
  const materials = new Set(basis.sources.map(digest));
  for (const { id, call, fallback, position, material } of record.parts) {
    const key = digest([call, fallback, id]);
    requireEvidence(!ids.has(key) && nonblank(id) && index(call) && call > 0 && typeof fallback === "boolean"
      && index(position.message) && index(position.block) && (position.entry === undefined || index(position.entry))
      && index(position.span.from) && index(position.span.to) && position.span.to >= position.span.from
      && nonblank(position.part) && nonblank(position.digest) && index(material.size)
      && material.source.space === scope.path.space && materials.has(digest(material.source)), "forbidden");
    ids.add(key);
  }
}

// Harness expands the original basis with the dependencies of mapped
// material. Never admit a different read set or a new source this way.
export function requestBasis(a: Admission, value: Basis) {
  if (same(a.basis, value)) return true;
  if (!a.enrollment || a.use.kind !== "evidence" || a.use.action !== "record"
    || !same({ ...value, sources: a.basis.sources }, a.basis)
    || !same(value.sources.slice(0, a.basis.sources.length), a.basis.sources)) return false;
  const allowed = new Set<string>();
  for (const { material, position } of a.enrollment.record.parts) {
    for (const ref of [material.requiredBy, material.recoveryRef, position.alternative]) if (ref) allowed.add(digest(ref));
  }
  return value.sources.slice(a.basis.sources.length).every(ref => allowed.delete(digest(ref)));
}

function matches(a: Admission, { call, plan }: ApprovalPlan, original: ToolAdmission) {
  const expected = plan.units.flatMap((unit, i) => unit.bindingRev ? [i] : []);
  return sameScope(original.scope, a.scope) && same(original.work, a.origin) && same(original.basis, a.basis)
    && original.op === call.op && original.invocation === call.invocation && original.parent === call.parent
    && same(original.approvals, plan.approvals) && original.intents.length === plan.units.length
    && original.fences.length === expected.length && expected.every((i, position) => {
      const fence = original.fences[position];
      const intent = original.intents[i];
      const unit = plan.units[i];
      return fence && intent && unit && fence.index === i && fence.id === digest([a.scope, intent, unit.action, unit.bindingRev])
        && unit.action === fence.action && unit.bindingRev === fence.bindingRev && fence.op === call.op
        && same(fence.scope, a.scope.path) && same(fence.grant, a.scope.grant) && same(fence.basis, a.basis);
    })
    && plan.units.every((unit, i) => {
      const intent = original.intents[i];
      return intent && intent.index === i && intent.op === call.op && intent.actor === a.scope.principal
        && same(intent.origin, a.origin) && same(intent.basis, a.basis) && intent.kind === unit.kind
        && intent.target === unit.target.id && same(intent.consentRef ?? null, unit.consentRef ?? null);
    });
}

export function preview(call: Omit<ProducerCall, "op" | "invocation">, scope: Admission["scope"],
  grant: Omit<CorrectionGrant, "firstInvocation"> & { firstInvocation?: string }, invocation?: string) {
  const { source, firstInvocation, version } = grant;
  const args = call.args;
  if (!scope.chat || call.name !== "correction_preview" || call.from !== "host" || call.tier !== "read"
    || call.right !== undefined || call.requiredRight !== undefined || call.permission !== undefined
    || call.permissions !== undefined || call.actions !== undefined || call.switchable !== undefined
    || source.space !== scope.path.space || ![source.id, source.kind, source.rev, source.digest, version].every(nonblank)
    || !args || typeof args !== "object" || Array.isArray(args) || args.ref !== source.id || args.rev !== source.rev
    || (call.gateArgs !== undefined && !same(call.gateArgs, args))) return false;
  return Object.keys(args).every(k => ["chat", "ref", "rev", "cursor"].includes(k))
    && (!Object.hasOwn(args, "chat") || args.chat === scope.chat)
    && (Object.hasOwn(args, "cursor") ? nonblank(args.cursor) && nonblank(firstInvocation) && firstInvocation !== invocation
      : firstInvocation === invocation);
}

export function correction(op: Operation | undefined, admission: ToolAdmission) {
  if (!op?.current()) return;
  const approved = op.dispatched(admission.op);
  const grant = approved?.read?.correction;
  if (approved && grant && matches(op.facts, approved, admission) && op.current()) {
    return structuredClone({ ...grant, call: approved.call, checkpoint: op.facts.checkpoint });
  }
}

export function producerPort(app: App, clock: Clock, local: AsyncLocalStorage<Operation>,
  connection: () => ContractFences | undefined, issuer?: LeadIssuer, turn?: ProducerPort["turn"],
  choose?: (op: Operation) => Promise<void>): ProducerPort {
  function source() {
    const op = local.getStore();
    if (op?.facts.enrollment && op.facts.use.kind === "evidence" && op.facts.use.action === "record" && op.current()) return op;
  }

  async function enter<T>(parent: Operation, use: Extract<AuthorityUse, { kind: "effect" | "recover" }>,
    run: () => Promise<T>) {
    const peer = connection();
    const { held, facts } = parent;
    const { op, index } = use.kind === "effect" ? use.intent : use;
    const approval = parent.approval(op);
    requireEvidence(peer && parent.open && parent.retained() && facts.producer, "unresolved");
    const placement = use.kind === "effect" && use.action === "reply.release" && use.local
      && use.intent.kind === use.action && index === 0 && parent.placement?.unit.request.intent.op === op
      ? parent.placement : undefined;
    const original = () => placement ? held.releaseUnit?.(app.db, structuredClone(placement.request), placement.bindingRev,
      structuredClone(placement.candidate), structuredClone(parent.leadBinding?.release))
      : held.unit?.(app.db, op, index);
    const binding = structuredClone(original());
    const next: Admission = { ...facts, use, binding, beats: binding?.beats, catalog: undefined };
    const outline = !binding && use.kind === "recover" && approval?.plan.units.length ? held.outline : undefined;
    const settlement = () => !!outline && !!approval && parent.dispatched(op) === approval
      && outline === held.outline && outline.settles(approval) && parent.current();
    if (use.kind === "effect") {
      const unit = approval?.plan.units[index];
      requireEvidence((placement ? same(binding, placement.unit) && same(binding?.request.intent, use.intent)
        : unit && unit.action === use.action && unit.bindingRev === use.bindingRev && unit.local === use.local
        && unit.target.id === use.intent.target && unit.kind === use.intent.kind
        && same(unit.consentRef, use.intent.consentRef)) && parent.current(), "forbidden");
      validate(next, { kind: "producer", user: facts.scope.user, producer: facts.producer });
    } else if (binding) {
      validate(next, { kind: "recover", user: facts.scope.user, key: { store: facts.store, op, index } });
    } else {
      requireEvidence(index === 0 && approval && (!approval.plan.units.length || settlement()), "unresolved");
    }
    // Only the original held owner can reconcile a reserved key. Harness
    // independently checks its durable invocation, memo and custody first.
    const matches = placement && held.outline
      ? (a: unknown, b: unknown) => Bun.deepEquals(a, b, true) : same;
    const approved = () => placement ? matches(binding, placement.unit)
      : !!approval && same(approval, held.approved?.(app.db, structuredClone(approval.call)));
    const check = (placing?: string) => connection() === peer && parent.open && parent.retained()
      && (use.kind === "recover" ? !outline || settlement() : approved()
        && (placing ? parent.valid(placing) : parent.current()))
      && matches(binding ?? null, original() ?? null) && parent.open && parent.retained();
    const child = new Operation(app, clock, checkedCut(next, placement && parent.held.outline ? binding?.beats : undefined),
      held, peer, check, parent.retained);
    try {
      requireEvidence(child.current(), "unresolved");
      const result = await local.run(child, run);
      requireEvidence(child.current(), "unresolved");
      return result;
    } finally { child.close(); }
  }

  return {
    turn,
    contractTools: issuer && contractTools(app, clock, local, connection, issuer, (op, admission, phase) => {
      const approved = op.dispatched(admission.op);
      return !!approved && matches(op.facts, approved, admission)
        && same(approved, op.held.approved?.(app.db, structuredClone(approved.call)))
        && (op.facts.leadAccess?.output?.choose && approved.call.name === "workflow" && !!approved.read
          || !!op.held.outline?.calls.has(admission.op)
          || !!op.facts.leadAccess?.permissions.some(p => same(p.call, approved.call) && p.phases.includes(phase)));
    }, choose),
    capture() {
      const parent = source();
      if (!parent) return;
      return async run => {
        requireEvidence(parent.open && parent.retained() && connection(), "forbidden");
        if (parent.held.inspectDraft) {
          requireEvidence(parent.current(), "forbidden");
          await local.run(parent, parent.held.inspectDraft);
          requireEvidence(parent.current(), "stale");
        }
        return local.run(parent, run);
      };
    },
    field(name) {
      const op = local.getStore();
      const use = op?.facts.use;
      return nonblank(name) && use?.kind === "evidence" && use.action === "range"
        && op?.facts.field === name && op.current();
    },
    record() {
      const op = source();
      const record = op?.facts.enrollment?.record;
      const head = op?.verifiedDraft();
      if (!head || !record) return structuredClone(record);
      if (!op?.current()) return;
      // The release cut verifies both windows through the original
      // producer record. Only include the checked, bound parts at tell.
      const cut = op.held.outline?.releaseProofs(op.leadBinding?.release);
      const proofs = [...record.proofs ?? [], head, ...cut ?? []];
      if (proofs.length > op.facts.limits.scan) return;
      return structuredClone({ ...record, proofs });
    },
    async authorize(call, original) {
      const op = source();
      if (!op || !nonblank(call.name) || !nonblank(call.op) || !nonblank(call.invocation)) return;
      op.evidence.bounded(call);
      call = structuredClone(call);
      if (original) {
        op.evidence.bounded(original);
        original = structuredClone(original);
      }
      if (op.held.prepareRead && (!await op.held.prepareRead(structuredClone(call), op.facts.checkpoint, !!original, () => op.current())
        || !op.current())) return;
      const approved = structuredClone(op.held.approved?.(app.db, structuredClone(call)));
      if (!approved || !same(approved.call, call) || !op.current()) return;
      op.evidence.bounded(approved);
      const { plan, read } = approved;
      if (call.parent && op.held.outline) {
        const carrier = Array.from(op.held.outline.calls.values()).find(p => p.call.invocation === call.parent);
        if (!carrier || !op.dispatched(carrier.call.op)) return;
      }
      if (op.leadBinding && call.from === "rph" && read) {
        // These tools run in the read tier, but their corresponding draft
        // and release operations still belong to the selected workflow.
        const action = call.name === "write_reply" ? "draft.accept" : call.name === "reply_edit" ? "draft.edit"
          : call.name === "reply_release" ? "reply.release" : undefined;
        if (action) {
          const check = await op.leadBinding.before(action);
          if (!op.current() || check && check.status !== "satisfied") return;
        }
      }
      if (op.leadBinding && call.name === "workflow") {
        const args = call.args;
        if (!read || !args || typeof args !== "object" || Array.isArray(args)
          || args.name !== undefined && args.name !== op.facts.leadAccess?.output?.binding.workflow.id) return;
        if (args.phase !== undefined) {
          if (typeof args.phase !== "string" || !nonblank(args.phase) || args.phase !== args.phase.trim()) return;
          const check = await op.leadBinding.before("phase." + args.phase);
          if (!op.current() || check && check.status !== "satisfied") return;
        }
      }
      if (call.name === "correction_preview" && (!read?.correction || plan.units.length)) return;
      const refs = [...plan.approvals];
      if (!plan.units.length) {
        if (!read || ["say", "delegate", "work_wait"].includes(call.name)
          || call.tier !== "read" || call.actions !== undefined || call.switchable !== undefined
          || call.permission !== undefined || call.permissions !== undefined
          || [call.args, call.gateArgs].some(v => v && typeof v === "object" && Object.hasOwn(v, "into"))
          || read.requiredRight !== call.requiredRight || read.right !== call.right
          || (call.requiredRight === undefined ? call.right !== undefined : !nonblank(call.requiredRight) || !nonblank(call.right))) return;
        if (read.correction) {
          if (!op.held.prepareRead || !op.facts.enrollment?.authorization || op.facts.use.kind !== "evidence"
            || op.facts.use.target.kind !== "talk" || !same(plan.approvals, [read.policy, read.correction.source])
            || !preview(call, op.scope, read.correction, call.invocation)) return;
        } else if (call.from !== "rph") return;
        refs.push(read.policy);
      } else if (read) return;
      for (const unit of plan.units) {
        refs.push(unit.target);
        if (unit.consentRef) refs.push(unit.consentRef);
        if (!op.facts.registry.actions.includes(unit.action) || call.actions && !call.actions.includes(unit.action)
          || unit.target.space !== op.scope.path.space
          || unit.bindingRev && typeof unit.local !== "boolean") return;
        if (op.leadBinding) {
          if (unit.bindingRev !== undefined && unit.bindingRev !== op.leadBinding.revision) return;
          const check = await op.leadBinding.before(unit.action);
          if (!op.current() || check && (check.status !== "satisfied" || unit.bindingRev !== check.bindingRev)) return;
        }
      }
      if (op.leadBinding && !same(approved, op.held.approved?.(app.db, structuredClone(call)))) return;
      if (refs.length && op.evidence.compare({ ...op.facts.basis, sources: refs }).status !== "current") return;
      if (!op.current()) return;
      const prior = op.approval(call.op);
      if (prior && !same(prior, approved) || original && (!prior || !matches(op.facts, approved, original))) return;
      if (original && op.held.dispatchTalk) {
        if (!await op.held.dispatchTalk(structuredClone(call), () => op.current())
          || !op.current() || !same(approved, op.held.approved?.(app.db, structuredClone(call)))
          || op.evidence.compare({ ...op.facts.basis, sources: refs }).status !== "current" || !op.current()) return;
      }
      op.pin(approved, !!original);
      return structuredClone(plan);
    },
    async effect(use, run) {
      const parent = source();
      requireEvidence(parent, "forbidden");
      return enter(parent, structuredClone(use), run);
    },
    async prepare() {
      const active = local.getStore();
      const use = active?.facts.use;
      requireEvidence(active && use?.kind === "effect" && active.current(), "unresolved");
      if (!use.local) return active.effects.reserve();
      return active.effects.prepare(active.scope, use.intent, use.action, { bindingRev: use.bindingRev });
    },
    async refused(id) {
      const active = local.getStore();
      return !!active?.current() && active.facts.use.kind === "effect" && active.effects.denied(id);
    },
    async recover(op, i, run) {
      const active = local.getStore();
      requireEvidence(active && nonblank(op) && index(i), "unresolved");
      const { use } = active.facts;
      if (use.kind === "recover" && use.op === op && use.index === i && active.current()) return run();
      requireEvidence(active.facts.enrollment && (use.kind === "evidence" && use.action === "record"
        || use.kind === "recover" && use.op === op), "unresolved");
      return enter(active, { kind: "recover", op, index: i }, run);
    },
    async reconcile(intent, action, id) {
      const active = local.getStore();
      const request = active?.facts.binding?.request;
      requireEvidence(active && active.facts.use.kind === "recover" && request && same(request.intent, intent)
        && request.action === action && active.current(), "unresolved");
      const answer = await active.effects.recover(intent.op, intent.index);
      requireEvidence(active.current() && answer?.fence === id, "unresolved");
      return answer;
    },
  };
}
