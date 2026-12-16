// §5.delegation. A scheduled callback enters its own lane operation. The
// Harness locator is only a comparison against the writer's retained packet.
import { createHash } from "node:crypto";
import { lstatSync } from "node:fs";
import type { AssignmentAuthority, AssignmentChild, AssignmentMember, Ref, TrustedScope } from "rp-harness/contract";
import type { App } from "../../app";
import type { ChildPlacement, SeatOwner } from "../authority";
import { sameScope } from "../authority/owner";
import { nonblank } from "../evidence/journal";
import { same } from "../evidence/scope";
import type { WorkBridge } from "../work";
import { current, digest, fits, requireWork, type WorkBinding, type WorkHost } from "./authority";
import type { WorkJournal } from "./issuance";
import type { WorkCurrent, WorkMount, WorkRecord } from "./mount";

type Active = {
  bridge: WorkBridge;
  host: WorkHost;
  binding: WorkBinding;
  original: WorkRecord;
  operation: NonNullable<ReturnType<WorkCurrent>>;
  supervisor?: AssignmentMember;
  verified(ref: Ref): boolean;
  placementsCurrent(entries: readonly ChildPlacement[]): boolean;
};

export function physical(source: WorkMount, owner: SeatOwner, file?: string) {
  if (!Object.hasOwn(owner, "chat") || !nonblank(owner.user) || !nonblank(owner.session) ||
    owner.chat !== undefined && !nonblank(owner.chat)) return;
  const pin = source.file(owner);
  const stamp = source.seat(owner)?.current();
  const inventory = source.inventory(owner.user);
  if (!pin || !stamp || !Object.hasOwn(stamp, "chat") || stamp.user !== owner.user ||
    stamp.session !== owner.session || stamp.chat !== owner.chat || stamp.writer !== pin.writer ||
    stamp.generation !== pin.generation || stamp.store !== pin.store || !nonblank(pin.writer) ||
    !nonblank(pin.store) || !nonblank(pin.generation) || inventory.barred || inventory.state !== "ready" ||
    inventory.scope.user !== owner.user || inventory.scope.generation !== pin.generation ||
    !same(source.lane().current(), inventory.scope) || file !== undefined && pin.path !== file) return;
  try {
    const stat = lstatSync(pin.path, { bigint: true });
    if (stat.isFile() && stat.nlink === 1n && stat.dev === pin.dev && stat.ino === pin.ino) return pin;
  } catch { /* Absent and replaced files have no authority. */ }
}

function check(active: Active) {
  const { host, binding, original, operation } = active;
  const { use } = original;
  requireWork(operation.current() && (use.kind === "work" || use.kind === "evidence" && use.action === "record"));
  current(host, binding, use.kind === "work" ? use.action : "record");
  return use;
}

function sameDomain(scope: TrustedScope, other: TrustedScope) {
  return Object.hasOwn(other, "chat") && other.user === scope.user && other.host === scope.host &&
    other.chat === scope.chat && other.path.space === scope.path.space && other.path.reality === scope.path.reality &&
    other.path.epoch === scope.path.epoch && other.path.branch === scope.path.branch;
}

export function assignments(app: App, source: WorkMount, get: WorkCurrent, open: () => Active,
  outsidePage: <T>(run: () => Promise<T>) => Promise<T>, journal?: WorkJournal): AssignmentAuthority {
  function active() {
    const a = open();
    check(a);
    return a;
  }
  async function bind(input: AssignmentChild, capture?: () => void) {
    const operation = get();
    requireWork(operation && fits(input, operation.facts.limits.inputBytes));
    const { root, store, enrollment, scope } = operation.facts;
    const owner = { user: scope.user, chat: scope.chat, session: root };
    const file = structuredClone(physical(source, owner));
    const placed = operation.facts.assignment;
    const phase = placed && active();
    requireWork(file && file.writer === (placed?.writer ?? enrollment?.request.writer) && file.store === store);
    if (capture && !placed && source.enrollTask && enrollment?.authorization && !scope.turn && !operation.facts.agent?.job)
      await source.enrollTask(operation, structuredClone(input));
    let captured: ReturnType<WorkCurrent>;
    const dispatch = operation.child(structuredClone(input), () => {
      const now = physical(source, owner, file.path);
      return !!now && now.store === store && now.writer === file.writer && now.generation === file.generation &&
        now.dev === file.dev && now.ino === file.ino;
    }, capture && journal && !placed ? () => {
      captured = get();
      capture();
    } : capture, phase ? (entries, right) => {
      check(phase);
      requireWork((!right || phase.original.grant?.limits.rightsLimit.includes(right)) && phase.placementsCurrent(entries));
    } : undefined);
    if (journal && capture && !placed && scope.session === root && !scope.turn && !operation.facts.agent?.job) {
      const held = captured;
      const child = held?.facts.deliveryProof?.child;
      requireWork(held && child && dispatch);
      await app.writes.run(db => {
        requireWork(held.current() && operation.current());
        journal.capture(db, child, dispatch, held.evidence.path);
        requireWork(held.current() && operation.current());
      });
    }
  }
  return {
    child: bind,
    saved: input => bind(input),
    async writer(owner, file) {
      const pin = nonblank(file) && physical(source, owner, file);
      const { retryMs } = source.limits();
      if (pin && Number.isSafeInteger(retryMs) && retryMs > 0) return { store: pin.store, retryMs };
    },
    request() {
      try {
        const { use } = active().original;
        if (use.kind === "work") return structuredClone(use);
      } catch { /* No current work operation. */ }
    },
    async producer(input, run) {
      requireWork(fits(input, source.limits().inputBytes));
      const locator = structuredClone(input);
      const producer = structuredClone(source.scheduled(locator));
      requireWork(producer && producer.store === locator.store && producer.checkpoint === locator.checkpoint);
      return outsidePage(() => source.lane().produce(producer, app.builds.stopping, async (scope, services) => {
        const a = active();
        const { original, operation } = a;
        requireWork(services.evidence === operation.evidence && sameScope(scope, operation.facts.scope) &&
          same(original.producer, producer) && same(original.assignment?.locator ?? original.phase, locator));
        const proof = operation.sponsorship;
        if (journal && proof?.pin.parent.origin.talk) await app.writes.run(db => {
          check(a);
          requireWork(a.placementsCurrent(proof.placements));
          requireWork(original.use.kind === "work");
          journal.place(db, proof, original.use.target, operation.evidence.path, a.supervisor);
          check(a);
        });
        const result = await run(scope, structuredClone(original.use));
        check(a);
        return result;
      }));
    },
    async edge(scope, action, run) {
      const a = active();
      const { producer, use } = a.original;
      requireWork(use.kind === "work" && fits(scope, a.operation.facts.limits.inputBytes) &&
        sameDomain(a.binding.scope, scope));
      if (sameScope(scope, a.binding.scope) && action === use.action) {
        const result = await run();
        check(a);
        return result;
      }
      const second = structuredClone(source.secondary(producer, scope, action));
      requireWork(second);
      return outsidePage(() => source.lane().produce(second, a.host.lost, async subject => {
        const b = active();
        const verify = () => {
          check(a);
          const next = check(b);
          requireWork(next.kind === "work" && next.action === action && sameScope(subject, scope) &&
            same(b.original.producer, second) && same(source.secondary(producer, scope, action), second) &&
            b.binding.store === a.binding.store && b.original.root === a.original.root &&
            b.original.queue.writer === a.original.queue.writer && !b.original.permit);
        };
        verify();
        const result = await run();
        verify();
        return result;
      }));
    },
    async invocation(scope, action, input, writing) {
      const a = active();
      const { caller, use, producer, permit, assignment, phase } = a.original;
      if (!sameScope(scope, a.binding.scope) || use.kind !== "work" || action !== use.action ||
        input === undefined || !fits(input, a.operation.facts.limits.inputBytes)) return;
      let control = false;
      const command = input && typeof input === "object" && "command" in input;
      if (command && !assignment && !phase) {
        if (!permit) return;
        control = a.bridge.commands.atEffect(scope, action, input).control;
      } else {
        // Reads include the query, every row and any refused-piece projection.
        // Internal writes require an independently enrolled scheduled phase.
        if (writing && !(assignment || phase)) return;
        if (Array.isArray(input) && (action === "read" || action === "events" || action === "check") &&
          (input[0] !== action || input[1] !== use.target.id)) return;
        if (assignment?.steering) {
          const { steering, locator, work } = assignment;
          if (!writing || action !== "deliver" || !input || typeof input !== "object" || !("stage" in input) ||
            input.stage !== "sent" && input.stage !== "undeliverable" ||
            !same(input, { c: { op: locator.checkpoint, assignment: locator.assignment, piece: work.piece,
              expectedRev: steering.rev }, key: steering.id, stage: input.stage }) || !a.verified(steering)) return;
        }
        const hash = digest(input);
        const proof = source.invocation(producer, action, writing, hash);
        if (!proof || !fits(proof, a.operation.facts.limits.inputBytes) || proof.digest !== hash || !a.verified(proof)) return;
      }
      check(a);
      if (caller.tool !== undefined && (!Number.isSafeInteger(caller.tool) || caller.tool <= 0)) return;
      return { node: caller.node, task: caller.tool, control };
    },
    async member(id, by) {
      const operation = get();
      const request = operation?.facts.deliveryProof;
      if (operation && request) {
        const { actor, agent, use, producer, limits } = operation.facts;
        if (source.enrollTask && request.child && !request.launch && !request.admission &&
          use.kind === "evidence" && use.action === "coverage" && producer && !by && agent &&
          (id === actor || id === agent.parent)) {
          const route = source.enrollment(producer, id);
          const identity = source.member(producer, id);
          if (route && identity && fits([route, identity], limits.inputBytes) && identity.recipient === id &&
            identity.generation === operation.facts.scope.generation && same(identity.agent, route.agent) &&
            same(identity.grant, id === actor ? operation.facts.scope.grant : route.scope.grant) &&
            route.scope.principal === id && operation.current()) return structuredClone(route);
          return;
        }
        const member = request.admission?.member ?? request.launch?.member;
        if (by || !agent || !producer || !member || use.kind !== "evidence" ||
          member.supervisor.principal !== agent.parent || !same(agent, member.agent)) return;
        if (id !== actor) {
          if (id !== agent.parent || use.action === "record") return;
          const { host, binding, supervisor } = open();
          current(host, binding, "record");
          return supervisor && structuredClone(supervisor);
        }
        if (use.action === "record") {
          const identity = source.member(producer, actor);
          if (!identity || !fits(identity, limits.inputBytes) || identity.recipient !== id ||
            identity.generation !== operation.facts.scope.generation || !same(identity.agent, agent) ||
            !same(identity.grant, operation.facts.scope.grant)) return;
        } else {
          const { host, binding } = open();
          current(host, binding, "record");
        }
        const route = source.enrollment(producer, id);
        if (route && fits(route, limits.inputBytes) && same(route, member) && operation.current()) return structuredClone(route);
        return;
      }
      const a = active();
      const { producer } = a.original;
      const { evidence, facts } = a.operation;
      if (!nonblank(id) || !fits(id, facts.limits.inputBytes)) return;
      const item = source.enrollment(producer, id, by);
      if (!item || !fits(item, facts.limits.inputBytes)) return;
      const { agent, scope, supervisor, custody, expires, node, conversation, parent } = item;
      const actor = agent?.id ?? scope.principal;
      if ((by ? node : actor) !== id || ![actor, node, item.key, scope.session, supervisor.session].every(nonblank) ||
        !sameDomain(facts.scope, scope) || !sameDomain(facts.scope, supervisor) ||
        !(sameScope(scope, facts.scope) || sameScope(supervisor, facts.scope)) ||
        ![conversation, parent, expires].every(n => Number.isSafeInteger(n) && n > 0) ||
        expires <= evidence.host.now() || !a.verified(custody)) return;
      const member = source.member(producer, actor);
      if (!member || !fits(member, facts.limits.inputBytes) || member.recipient !== actor ||
        !nonblank(member.generation) || member.generation !== scope.generation ||
        !same(member.agent, agent) || !same(member.grant, scope.grant) || !a.verified(member.grant) ||
        actor === facts.actor && (node !== a.original.caller.node || !same(agent, facts.agent) || !sameScope(scope, facts.scope) ||
          !!agent && item.run !== facts.run ||
          !!facts.assignment?.placement && facts.assignment.placement.conversation !== conversation)) return;
      check(a);
      return structuredClone(item);
    },
    async material(recipient, input, bytes) {
      const operation = get();
      const child = operation?.facts.deliveryProof?.child;
      const a = child ? undefined : active();
      if (!operation) return;
      const { evidence, facts } = operation;
      const { limits, producer } = facts;
      if (!producer || recipient !== facts.recipient || !Number.isSafeInteger(bytes) || bytes < 1 ||
        !input.length || input.length > Math.min(limits.scan, limits.rows) || !fits(input, limits.inputBytes)) return;
      const refs = structuredClone(input);
      if (child) {
        if (facts.use.kind !== "evidence" || facts.use.action !== "record" || !facts.enrollment ||
          facts.actor !== recipient || child.launch.agent.id !== recipient) return;
        const allowed = new Set(facts.basis.sources.map(digest));
        if (facts.deliveryProof?.admission) for (const ref of facts.enrollment.record.proofs ?? []) allowed.add(digest(ref));
        if (!refs.every(ref => allowed.delete(digest(ref)))) return;
      }
      const live = () => a ? check(a) : requireWork(operation.current());
      const cap = Math.min(bytes, limits.inputBytes, limits.bytes);
      const access = await evidence.resolve(facts.scope, refs, recipient);
      live();
      if (access.status !== "resolved" || access.sources.length !== refs.length) return;
      const rows = source.material(producer, recipient, refs, cap);
      if (!rows || rows.length !== refs.length || !fits(rows, cap)) return;
      const result = [];
      for (const [i, ref] of refs.entries()) {
        const source = access.sources[i];
        const { text, name } = rows[i];
        if (!same(source.source, ref) || !nonblank(name) || !nonblank(text) ||
          source.unit === "tokens" || source.size !== (source.unit === "bytes" ? Buffer.byteLength(text) : text.length) ||
          createHash("sha256").update(text).digest("hex") !== ref.digest || !evidence.readable(ref, recipient)) return;
        result.push({ source, text, name });
      }
      live();
      if (fits(result, cap) && evidence.compare({ scope: facts.scope.path, sources: refs, reads: [], contracts: [] })
        .status === "current") return structuredClone(result);
    },
  };
}
