// §5.revisions. Pi owns the actual conversation, task and effective call.
// The writer independently holds the submission, destination and approval.
import type { AsyncLocalStorage } from "node:async_hooks";
import type { AuthorityUse, Basis, Clock, ContractFences, JsonValue, ToolAdmission } from "rp-harness/contract";
import type { App } from "../../app";
import { nonblank } from "../evidence/journal";
import { deskAnswer, type DeskExecution, deskTool } from "../desk-effects";
import { isRecord } from "../../shared/json";
import { digest, encode, requireEvidence, same } from "../evidence/scope";
import { Operation } from "./operation";
import { sameScope } from "./owner";
import { validate } from "./proof";
import type { Admission, ApprovalPlan, CallProof, CorrectionGrant, DeskGrant, DeskRunner, DeskSlot, ProducerCall, ProducerPort, Unit } from "./types";

function index(n: number) {
  return Number.isSafeInteger(n) && n >= 0;
}

export function enrolled(a: Admission, writer: string) {
  const { enrollment, producer, origin, scope, agent, run } = a;
  const desk = a.binding?.desk;
  if (desk) {
    requireEvidence(a.use.kind === "recover" && enrollment && same(a.binding,
      deskUnit({ ...a, use: desk.record }, desk.approved, desk.proof)), "unresolved");
  }
  if (!enrollment) return;
  const use = desk?.record ?? a.use;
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
    && record.session === scope.session && nonblank(record.role)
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

// The held owner selects the exact operation. Pi's private comparison supplies
// the two inputs which cannot be reconstructed from public tool arguments.
export function deskTarget(space: string, call: ProducerCall, grant: Omit<DeskGrant, "approval">) {
  const { chat, checkpoint, stamp, reality, previous } = grant;
  return { space, kind: "desk", id: previous?.receipt.undoGroup ?? chat, rev: digest(stamp),
    digest: digest([call.op, call.invocation, call.parent ?? null, grant.operation, chat, checkpoint, reality, previous ?? null]) };
}

export function deskResolution(grant: DeskGrant) {
  return { chat: grant.chat, tool: grant.operation.name, args: grant.operation.args, stamp: grant.stamp, reality: grant.reality,
    checkpoint: grant.checkpoint, approval: digest([grant.policy, grant.approval]), previous: grant.previous ? digest(grant.previous) : null };
}

export function deskUnit(a: Pick<Admission, "scope" | "root" | "store" | "actor" | "agent" | "origin" | "use" |
  "checkpoint" | "producer" | "enrollment" | "registry" | "basis">, approved: ApprovalPlan, proof: CallProof | undefined): Unit {
  const { scope, origin, enrollment, producer } = a;
  const { call, plan, desk } = approved;
  const unit = plan.units[0];
  requireEvidence(a.use.kind === "evidence" && a.use.action === "record" && desk && enrollment && producer && !("root" in origin) && proof && /^[a-f0-9]{64}$/.test(proof.identity)
    && proof.argsDigest === digest(call.gateArgs === undefined ? [call.args] : [call.args, call.gateArgs])
    && same(desk.operation, { name: call.name, args: call.args })
    && !approved.read && call.from === "host" && call.tier === "write" && deskTool(call.name)
    && isRecord(call.args) && !Object.hasOwn(call.args, "into") && (call.gateArgs === undefined || same(call.gateArgs, call.args))
    && call.permission === undefined && call.permissions === undefined && call.right === undefined && call.requiredRight === undefined
    && same(call.actions, [call.name]) && !call.switchable && plan.units.length === 1 && unit && unit.local === false
    && unit.action === call.name && unit.kind === call.name && unit.bindingRev === desk.approval.bindingRev
    && nonblank(desk.stamp) && nonblank(desk.reality) && nonblank(desk.chat) && scope.chat === desk.chat && !scope.turn
    && (call.args.chat === undefined || call.args.chat === desk.chat) && desk.checkpoint === enrollment.checkpoint
    && same(unit.target, deskTarget(scope.path.space, call, desk))
    && (!scope.path.reality || scope.path.reality === desk.reality) && same(unit.resolved, deskResolution(desk))
    && unit.consentRef === undefined && plan.approvals.some(ref => same(ref, desk.policy)) && desk.approval.pinned.some(ref => same(ref, unit.target))
    && plan.approvals.every(ref => desk.approval.pinned.some(pin => same(pin, ref)))
    && desk.approval.resources.length && !desk.approval.release && desk.approval.checks.length
    && desk.approval.checks.every(check => check.status === "satisfied"), "forbidden");
  const { previous } = desk;
  if (call.name === "gm_edit_undo") {
    requireEvidence(previous && previous.receipt.undoGroup === unit.target.id && unit.target.id.startsWith("desk:")
      && call.args.edit === unit.target.id && previous.request.intent.op === previous.receipt.op
      && previous.request.intent.index === previous.receipt.index && previous.request.intent.actor === scope.principal
      && previous.request.intent.target === desk.chat && deskTool(previous.request.intent.kind)
      && previous.request.intent.kind !== call.name && previous.request.action === previous.request.intent.kind
      && previous.request.mode === "paired" && previous.receipt.attempt === previous.request.intent.origin.attempt
      && ["committed", "placed"].includes(previous.receipt.state) && previous.receipt.changes.length, "forbidden");
  } else requireEvidence(!previous && unit.target.id === desk.chat, "forbidden");
  const { action, kind, bindingRev, target, local, resolved } = unit;
  const args: JsonValue = JSON.parse(encode([proof.identity, proof.argsDigest, resolved,
    { action, bindingRev, target, local }, digest([plan.approvals])]));
  const intent = { op: call.op, index: 0, actor: scope.principal, origin, basis: a.basis, kind,
    target: target.id, argsDigest: digest(args) };
  const custody = digest([scope, a.root, a.store, a.actor, a.agent, a.checkpoint, producer, enrollment, a.registry, a.use]);
  return { args, policy: desk.policy, approval: desk.approval, beats: null,
    request: { intent, action, mode: "paired" }, desk: { proof, approved, custody, record: a.use } };
}

export function producerPort(app: App, clock: Clock, local: AsyncLocalStorage<Operation>,
  connection: () => ContractFences | undefined): { port: ProducerPort; desk: DeskRunner } {
  const preparing = new WeakMap<Operation, DeskSlot>();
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
    const slot = parent.slot(op);
    const retained = () => held.unit?.(app.db, op, index);
    const known = retained();
    if (known?.desk) parent.evidence.bounded(known);
    const saved = structuredClone(known);
    const binding = slot?.unit ?? saved;
    if (binding?.desk || deskTool(binding?.request.intent.kind ?? "")) {
      requireEvidence(binding?.desk && index === 0 && (saved ? same(saved, binding) : slot && !slot.fence && use.kind === "effect")
        && same(binding, deskUnit(facts, binding.desk.approved, binding.desk.proof))
        && same(binding.desk.approved, held.approved?.(app.db, structuredClone(binding.desk.approved.call))), "forbidden");
    }
    const next: Admission = { ...facts, use, binding, beats: binding?.beats, catalog: undefined };
    if (use.kind === "effect") {
      const unit = approval?.plan.units[index];
      requireEvidence(unit && unit.action === use.action && unit.bindingRev === use.bindingRev && unit.local === use.local
        && unit.target.id === use.intent.target && unit.kind === use.intent.kind
        && same(unit.consentRef, use.intent.consentRef) && parent.current(), "forbidden");
      validate(next, { kind: "producer", user: facts.scope.user, producer: facts.producer });
    } else if (binding) {
      validate(next, { kind: "recover", user: facts.scope.user, key: { store: facts.store, op, index } });
    } else {
      requireEvidence(index === 0 && approval && !approval.plan.units.length, "unresolved");
    }
    // Only the original held owner can reconcile a reserved key. Harness
    // independently checks its durable invocation, memo and custody first.
    const stillBound = () => {
      const now = retained();
      return saved || !binding?.desk ? same(saved, now) : now ? same(binding, now) : !slot?.fence;
    };
    const check = (placing?: string) => {
      if (connection() !== peer || !parent.open || !parent.retained() || !stillBound()) return false;
      const grant = binding?.desk?.approved ?? approval;
      if (use.kind === "effect" || binding?.desk) {
        if (!grant || !same(grant, held.approved?.(app.db, structuredClone(grant.call)))
          || !(placing ? parent.valid(placing) : parent.current())) return false;
        if (use.kind === "recover" && !placing && grant.desk && parent.evidence.compare({
          ...facts.basis, sources: [...grant.plan.approvals, ...grant.desk.approval.pinned],
        }).status !== "current") return false;
      }
      return parent.open && parent.retained();
    };
    const child = new Operation(app, clock, next, held, peer, check, parent.retained);
    if (slot) preparing.set(child, slot);
    try {
      requireEvidence(child.current(), "unresolved");
      const result = await local.run(child, run);
      requireEvidence(child.current(), "unresolved");
      return result;
    } finally { child.close(); }
  }

  const desk: DeskRunner = async (ctx, name, args, run) => {
    const parent = source();
    const { admission, signal } = ctx;
    signal.throwIfAborted();
    requireEvidence(parent && admission, "forbidden");
    const approved = parent.dispatched(admission.op);
    const slot = parent.slot(admission.op);
    const grant = approved?.desk;
    requireEvidence(approved && grant && slot?.fence && !slot.used && same(slot.unit.desk?.approved, approved)
      && matches(parent.facts, approved, admission) && same(admission.fences, [slot.fence])
      && same(admission.intents, [slot.unit.request.intent]) && approved.call.name === name && same(approved.call.args, args)
      && same(parent.facts.agent, ctx.agent) && ctx.run === parent.facts.run && ctx.scope.session === parent.scope.session
      && ctx.scope.user === parent.scope.user && ctx.scope.chat === grant.chat && ctx.scope.turn === undefined, "forbidden");
    slot.used = true;
    const { intent, action } = slot.unit.request;
    const fence = slot.fence;
    return enter(parent, { kind: "effect", intent, action, bindingRev: fence.bindingRev, local: false }, async () => {
      const active = local.getStore();
      requireEvidence(active && active.effects.owns(fence) && slot.unit.args !== undefined, "forbidden");
      const current = () => !signal.aborted && active.current() && active.effects.owns(fence);
      const execution: DeskExecution = {
        target: structuredClone(approved.plan.units[0]!.target), effects: active.effects,
        command: { action, intent: structuredClone(intent), args: structuredClone(slot.unit.args), mode: "paired" },
        stamp: grant.stamp, reality: grant.reality, version: structuredClone(grant.previous?.receipt), current,
      };
      try {
        return await run(execution);
      } finally {
        // An invalid domain operation can return before the writer runs.
        // Give up only this still-owned first reservation.
        if (active.current() && active.effects.owns(fence)) {
          await active.effects.abort(intent.op, intent.index, signal.aborted ? "cancelled" : "refused");
        }
      }
    });
  };

  const port: ProducerPort = {
    capture() {
      const parent = source();
      if (!parent) return;
      return async run => {
        requireEvidence(parent.open && parent.retained() && connection(), "forbidden");
        return local.run(parent, run);
      };
    },
    field(name) {
      const op = local.getStore();
      const use = op?.facts.use;
      return nonblank(name) && use?.kind === "evidence" && use.action === "range"
        && op?.facts.field === name && op.current();
    },
    record() { return structuredClone(source()?.facts.enrollment?.record); },
    async authorize(call, original, proof) {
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
      let slot: DeskSlot | undefined;
      if (deskTool(call.name) || approved.desk) {
        if (!proof) return;
        op.evidence.bounded(proof);
        const unit = deskUnit(op.facts, approved, structuredClone(proof));
        op.evidence.bounded(unit);
        const prior = op.slot(call.op);
        if (prior && !same(prior.unit, unit)) return;
        if (original) {
          if (!same(op.held.unit?.(app.db, call.op, 0), unit) || !same(original.intents, [unit.request.intent]) || !matches(op.facts, approved, original)) return;
          if (prior) {
            if (!prior.fence || !same(original.fences, [prior.fence])) return;
          } else {
            // Re-entry without our live prepare may prove a closed answer.
            // It cannot create a dispatch slot, even with an identical pending row.
            slot = { unit, used: true, fence: original.fences[0] };
          }
        }
        slot ??= prior ?? { unit, used: false };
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
      }
      if (refs.length && op.evidence.compare({ ...op.facts.basis, sources: refs }).status !== "current") return;
      if (!op.current()) return;
      const prior = op.approval(call.op);
      if (prior && !same(prior, approved) || original && (!prior && !slot?.used || !matches(op.facts, approved, original))) return;
      if (original && op.held.dispatchTalk) {
        if (!await op.held.dispatchTalk(structuredClone(call), () => op.current())
          || !op.current() || !same(approved, op.held.approved?.(app.db, structuredClone(call)))
          || op.evidence.compare({ ...op.facts.basis, sources: refs }).status !== "current" || !op.current()) return;
      }
      op.pin(approved, !!original, slot);
      return structuredClone(plan);
    },
    async replay(admission, receipts) {
      const parent = source();
      const slot = parent && parent.slot(admission.op);
      const approved = parent?.dispatched(admission.op);
      const [receipt] = receipts;
      requireEvidence(parent && approved?.desk && slot?.used && slot.fence && receipt && receipts.length === 1
        && same(approved, slot.unit.desk?.approved) && matches(parent.facts, approved, admission)
        && same(admission.intents, [slot.unit.request.intent]) && same(admission.fences, [slot.fence]), "forbidden");
      const outcome = parent.effects.settledDesk(slot.unit, receipt, slot.fence);
      requireEvidence(outcome && parent.current(), "unresolved");
      return deskAnswer(outcome);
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
      if (!use.local) {
        const slot = preparing.get(active);
        requireEvidence(!active.facts.binding?.desk || slot && !slot.fence && !slot.used, "conflict");
        const answer = await active.effects.reserve();
        if (slot && answer.prepared) slot.fence = structuredClone(answer.fence);
        return answer;
      }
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
    async reconcile(intent, action, id, mode) {
      const active = local.getStore();
      const request = active?.facts.binding?.request;
      requireEvidence(active && active.facts.use.kind === "recover" && request && same(request.intent, intent)
        && request.action === action && active.current(), "unresolved");
      if (active.facts.binding?.desk && mode === "cancel") {
        const decision = await active.effects.decision(active.scope, intent.op, intent.index);
        if (decision?.state === "unresolved" && decision.fence === id) {
          await active.effects.abort(intent.op, intent.index, "cancelled");
        }
      }
      const answer = await active.effects.recover(intent.op, intent.index);
      requireEvidence(active.current() && answer?.fence === id, "unresolved");
      return answer;
    },
  };
  return { port, desk };
}
