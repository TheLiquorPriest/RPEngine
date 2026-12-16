// §5.revisions, §5.contracts. Only the installed owner can launch an
// approved application run. Harness supplies its actual actor and session.
// A new process can inspect an old placement but cannot send it again.
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import type { Database } from "bun:sqlite";
import type { ContractRegistration, ProducerLeadSession, Ref, TurnRequest } from "rp-harness/contract";
import type { App } from "../../app";
import type { CallAuth } from "../../app/routes";
import { nonblank } from "../evidence/journal";
import { digest, encode, EvidenceError, requireEvidence, same } from "../evidence/scope";
import type { Turns } from "../lane";
import type { RetentionAuthority } from "../retention-install";
import type { Run } from "../runs";
import { placementStatus, registered, reservation } from "./lead-receipt";
import { matchesRelease, releaseUnit } from "./lead-release";
import { authenticated } from "./owner";
import type { Admission, Catalog, Held, LeadIssuer, LeadLaunch, Unit } from "./types";

type Scope = TurnRequest["scope"];
type Turn = Extract<Parameters<RetentionAuthority["hold"]>[0], { kind: "turn" }>;
type Seal = (value: unknown) => string;

// A separate, revocable selection by the authenticated owner. Neither
// TurnRequest nor any tool or page body supplies these grants.
export interface LeadApproval {
  scope: Scope;
  assignment: string;
  principal: string;
  run: string;
  adapterGeneration: string;
  destination: { target: string | null; swipe: number | null; connection: string | null; base: string };
  store: string;
  generation: string;
  attempt: string;
  inputDigest: string;
  lead: string;
  policy: { rev: string; registry: string; registration: string };
  workflow: string;
  rights: ["read", "create", "release"];
  output: { form: "message" | "tags"; sha256: string };
}

export interface LeadOwner {
  turns(): Turns | undefined;
  registration(): ContractRegistration;
  current(db: Database, scope: Scope): { auth: CallAuth; approval: LeadApproval; signal: AbortSignal } | undefined;
}

type Active = {
  run: Run; approval: LeadApproval; valid(): boolean; closed: boolean;
  emit(text: string): void; pending?: Held; entered?: { facts: Admission; held: Held };
};

async function declaration(lane: Turns, approval: LeadApproval, space: string, limits: Admission["limits"], valid: () => boolean) {
  const { scope, lead, workflow } = approval;
  const definitions = lane.harness.definitions;
  const list = await definitions.list(scope);
  requireEvidence(valid() && list.length <= limits.nodes, "forbidden");
  const found = list.filter(d => d.name === lead);
  const actor = found[0];
  requireEvidence(found.length === 1 && actor && !actor.off && !actor.standing && Buffer.byteLength(encode(actor)) <= limits.documentBytes, "forbidden");
  const workflows = await definitions.workflows(scope);
  requireEvidence(valid() && workflows.length <= limits.nodes, "forbidden");
  const selected = workflows.filter(w => w.name === workflow);
  const entry = selected[0];
  requireEvidence(selected.length === 1 && entry && !entry.header.contracts, "forbidden");
  const file = await lane.env.files.readBytes(scope, entry.path, { offset: 0, length: limits.documentBytes });
  requireEvidence(valid() && file.status === "bytes" && file.size === file.data.length, "unresolved");
  const ref = { space, kind: "workflow", id: workflow, rev: file.hash,
    digest: digest({ path: entry.path, level: entry.level, hash: file.hash }) };
  return { ref, actor: { definition: lead, key: lead, agentLane: actor.lane === "none" ? undefined : actor.lane, tier: actor.tier },
    version: digest(actor) };
}

export function issueLeads(app: App, authority: RetentionAuthority, owner: LeadOwner) {
  requireEvidence(!authority.leadIssuer && authority.live?.actor, "conflict");
  const local = new AsyncLocalStorage<Active>();
  const active = new WeakMap<Run, Active>();
  const registration = structuredClone(owner.registration());
  const actor = authority.live.actor;
  const live = authority.live;
  const rights = digest(registration);
  let sign: Seal | undefined;
  let resolve: ((scope: Scope) => Catalog | undefined) | undefined;

  function original(scope: Scope) {
    const run = owner.turns()?.runs.running(scope.user, scope.turn);
    const job = run && active.get(run);
    if (job && !job.closed && same(job.approval.scope, scope)) return structuredClone(job.entered?.facts.producer);
  }

  function authorized(s: Scope) {
    if (app.builds.barred || app.builds.stopping.aborted) return;
    const value = owner.current(app.db, structuredClone(s));
    if (sign && value && !value.signal.aborted && value.approval.policy.registration === rights
      && s.user === app.auth.owner && value.auth.user === s.user && authenticated(app, value.auth)
      && same(s, value.approval.scope) && same(registration, owner.registration())) return value;
  }

  const launch: LeadLaunch = async (run, request, sink, emit) => {
    const req = structuredClone(request);
    const where = req.scope;
    const lane = owner.turns();
    const initial = authorized(where);
    requireEvidence(lane && initial && !active.has(run) && run.traceRun === null && !run.reply && run.firstWord === null, "forbidden");
    const { approval, auth } = structuredClone({ approval: initial.approval, auth: initial.auth });
    const { inputDigest, output } = approval;
    requireEvidence([approval.assignment, approval.principal, approval.policy.rev, approval.workflow, approval.lead, approval.run, approval.store,
      approval.adapterGeneration, approval.attempt, approval.generation].every(nonblank)
      && same(approval.rights, ["read", "create", "release"]) && ["tags", "message"].includes(output.form)
      && /^[a-f0-9]{64}$/.test(output.sha256) && req.kind === "new" && req.lead === approval.lead
      && Buffer.byteLength(encode(approval)) <= authority.limits().bytes && digest([req]) === inputDigest && !req.resume && registered(app, approval, null), "forbidden");
    const abort = run.stop.signal;
    const originalApproval = encode(approval);
    const credential = encode(auth);
    const lifetime = initial.signal;
    const signal = AbortSignal.any([abort, lifetime, app.builds.stopping]);
    const job: Active = {
      run, approval, emit, closed: false,
      valid() {
        if (job.closed || signal.aborted) return false;
        const now = authorized(where);
        if (now?.signal === lifetime && encode(now.approval) === originalApproval && encode(now.auth) === credential
          && owner.turns() === lane && lane.runs.running(where.user, where.turn) === run
          && run.stop.signal === abort && run.kind === "new" && run.lead === approval.lead && run.status === "running"
          && run.id === approval.run && run.generation === approval.adapterGeneration && run.ended === null
          && same(where, { user: run.user, chat: run.chat, session: run.session, turn: run.turn })
          && run.target === approval.destination.target && run.swipe === approval.destination.swipe
          && (run.lvConnection ?? null) === approval.destination.connection && run.base === approval.destination.base
          && authority.live === live && live.actor === actor) return true;
        job.closed = true;
        return false;
      },
    };
    requireEvidence(job.valid(), "forbidden");
    active.set(run, job);
    try {
      return await local.run(job, () => lane.harness.answer(req, {
        progress: sink.progress.bind(sink), finish: sink.finish.bind(sink),
        // Never expose an unaccepted lastText through the legacy error path.
        error({ text: _text, ...error }) { sink.error(error); },
        thinking: sink.thinking?.bind(sink),
        content() { throw new EvidenceError("forbidden"); },
      }, signal));
    } finally {
      job.closed = true;
      active.delete(run);
    }
  };

  const upstream = authority.hold.bind(authority);
  const issuer: LeadIssuer = {
    fresh: true, launch,
    registration: () => owner.registration(),
    connect(seal, address) {
      requireEvidence(!sign, "conflict");
      sign = seal;
      resolve = address;
    },
    original: s => s.turn && s.chat ? original({ user: s.user, chat: s.chat, session: s.session, turn: s.turn }) : undefined,
  };

  async function pending(job: Active, lookup: Turn, stop: AbortSignal): Promise<Held> {
    const { address: { scope, root, store }, writer } = lookup;
    const { principal, path, generation } = scope;
    const { approval } = job;
    const { assignment, scope: where, attempt, inputDigest, output } = approval;
    const { user, session, chat, turn } = where;
    const limits = structuredClone(authority.limits());
    const registry = structuredClone(authority.registry());
    const seal = sign;
    const lane = owner.turns();
    requireEvidence(seal && lane && job.valid() && !stop.aborted && !job.pending && same(lookup.scope, where)
      && root === session && store === approval.store && generation === approval.generation
      && principal === approval.principal && digest(registry) === approval.policy.registry
      && path.attempt === attempt && scope.turn === turn && scope.user === user && scope.chat === chat
      && scope.session === session && nonblank(writer) && registry.actions.includes("reply.release"), "forbidden");
    const saved = reservation(app, approval, lookup.address, seal, limits.bytes);
    let trace: string | null = null;
    function current() {
      if (!stop.aborted && job.valid() && job.run.traceRun === trace && saved.current(trace)) return true;
      job.closed = true;
      return false;
    }
    requireEvidence(current(), "conflict");
    const declared = await declaration(lane, approval, path.space, limits, current);
    requireEvidence(current(), "stale");
    const origin = { assignment, session, attempt };
    const basis: Admission["basis"] = { scope: path, reads: [], contracts: [declared.ref], sources: [] };
    const target = { space: path.space, kind: "turn", id: turn, rev: generation, digest: inputDigest };
    const prior: Admission = { registry, limits, scope, store, root, origin, basis, actor: principal, recipient: principal,
      checkpoint: digest(["absent", path, origin]), use: { kind: "evidence", action: "record", target } };
    let unit: Unit | undefined;
    let head: string | undefined;
    function hold(a: Admission): Held {
      let open = true;
      const live = (db: Database) => db === app.db && open && current();
      const known = (r: Ref) =>
        [scope.grant, declared.ref, ...a.enrollment?.record.proofs ?? [], unit?.approval.release?.part]
          .some(item => item && same(item, r)) || !!head && r.kind === "window" && r.space === path.space
            && r.id === a.leadAccess?.draft.target.id && r.rev === head && !r.part;
      return {
        current: db => live(db) ? a : undefined,
        visible: (db, s, recipient, r) => live(db) && same(s, scope) && recipient === a.recipient && known(r),
        external: (db, r) => live(db) && known(r) ? "current" : "unknown",
        destination: (db, intent) => live(db) && unit && same(intent, unit.request.intent) ? unit.approval.release?.part : undefined,
        provenance(db, s, event) {
          if (db.inTransaction && live(db) && unit && same(s, scope) && same(event.value, unit.request)
            && (event.table === "effect_intent" || event.table === "effect_receipt"))
            return { complete: true, sources: [{ chat, kind: "scope" }], peers: [{ store, generation, session, chat }] };
        },
        attest: () => false, observed: () => false,
        intake() { throw new EvidenceError("forbidden"); },
        release() { open = false; },
      };
    }

    const held = hold(prior);
    job.pending = held;
    held.admitLead = async (input, signal) => {
      const { run, agent } = input;
      if (!current() || signal.aborted || !same(input.scope, scope) || digest([input.request]) !== inputDigest
        || !same(agent, { ...declared.actor, id: agent.id })) return;
      const valid = () => current() && !signal.aborted;
      if (!same(declared, await declaration(lane, approval, path.space, limits, valid)) || !valid()) return;
      return {
        current: valid,
        release() { job.closed = true; },
        async enroll(lead, cancel) {
          if (!valid() || cancel.aborted || job.entered || lead.key !== session) return;
          const work = { ...origin, run, conversation: String(lead.conversation) };
          const checkpoint = digest(["absent", path, work]);
          const submission = randomUUID();
          const producer = { store, checkpoint, submission, attempt, run };
          const request = { scope, store, root, writer, run, agent, inputDigest };
          const liveActor = actor.call(live, structuredClone(request), structuredClone(lead));
          const member = liveActor?.member();
          if (!liveActor || !member || !same(member, { kind: "lead", scope: where, tag: turn, id: agent.id,
            generation, agent, run, incarnation: lead.incarnation })) return;
          const policy = { space: path.space, kind: "policy", id: assignment, rev: approval.policy.rev,
            digest: digest([approval, registry, registration, declared.ref]) };
          const membership = { space: path.space, kind: "membership", id: agent.id, rev: declared.version,
            digest: digest([member, request, lead]) };
          const action = { kind: "make", name: "reply", by: agent, made: { life: "turn", members: [] } };
          const a: Admission = { ...prior, actor: agent.id, recipient: agent.id, agent, origin: work, run, producer, checkpoint,
            enrollment: { request, basis, checkpoint, origin: work, submission,
              record: { lead, role: "lead", session, parts: [], proofs: [membership, policy], withdrawn: [] } },
            use: { kind: "evidence", action: "record", target: { ...target, rev: run } },
            leadAccess: { registration, member: structuredClone(member), policy, membership, permissions: [],
              reads: [{ kind: "detail", field: "head", target: { space: path.space, kind: "window-call", id: "reply",
                rev: generation, digest: digest(["head", "reply", {}]) } }],
              draft: { target: { name: "reply", id: randomUUID(), life: "turn", state: "active",
                membership: membership.rev, access: policy.rev }, members: [{ as: "owner", who: "@" + agent.key }],
                rights: [...approval.rights], aliases: [], children: [] },
              make: { request: { by: agent, run, order: 0, action: "make", expected: null, digest: digest([action, null]) },
                permit: { op: randomUUID(), sources: [] } },
              output: { form: output.form, op: randomUUID(), sources: [],
                binding: { op: submission, workflow: declared.ref, empty: declared.ref, comparison: declared.ref } } } };
          await app.writes.run(db => {
            requireEvidence(valid() && !cancel.aborted && same(a.leadAccess?.member, liveActor.member()), "stale");
            saved.claim(db, { run, agent: agent.id, session: lead }, writer, submission, policy.digest);
          });
          if (job.run.traceRun !== null && job.run.traceRun !== run) return;
          job.run.traceRun = trace = run;
          if (!valid() || cancel.aborted || !same(a.leadAccess?.member, liveActor.member())) return;
          const entered = hold(a);
          entered.liveActor = liveActor;
          entered.inspectDraft = async () => {
            if (head) return;
            requireEvidence(valid() && same(declared, await declaration(lane, approval, path.space, limits, valid)) && valid(), "stale");
            const read = await lane.harness.windows.head?.({ ...scope, chat }, "reply");
            requireEvidence(valid() && read && !("unavailable" in read) && nonblank(read.revision)
              && (!head || head === read.revision), "unresolved");
            head = read.revision;
          };
          entered.draftRevision = db => db === app.db && valid() ? head : undefined;
          entered.releaseUnit = (db, command, bindingRev) => {
            if (db !== app.db || !valid() || !head) return;
            const next = releaseUnit(a, command, bindingRev, head, output.sha256);
            if (!next || unit && !same(next, unit)) return;
            return unit ??= next;
          };
          entered.placeLead = async (check, part, span, text) => {
            const live = () => check() && valid();
            if (!live() || !unit || !matchesRelease(a, unit, part, text) || !same(span, { from: 0, to: text.length })) return "refused";
            if (Buffer.byteLength(text) > limits.bytes) return "refused";
            const receipt = digest([part, span]);
            if (saved.placement) return saved.placement.receipt !== receipt ? "refused"
              : saved.placement.state === "placed" ? "duplicate" : "uncertain";
            const latest = await declaration(lane, approval, path.space, limits, live);
            if (!live() || !same(declared, latest)) return "refused";
            await app.writes.run(db => {
              requireEvidence(live() && !saved.placement && !job.run.reply, "stale");
              saved.reserve(db, receipt, text);
            });
            if (!live() || job.run.reply) return "uncertain";
            try {
              await job.emit(text);
            } catch {
              return "uncertain";
            } finally {
              job.run.reply = text;
            }
            if (!live()) return "uncertain";
            await app.writes.run(db => {
              requireEvidence(live() && job.run.reply === text, "stale");
              saved.confirm(db, receipt);
            });
            return live() ? "placed" : "uncertain";
          };
          job.entered = { facts: a, held: entered };
          return producer;
        },
      };
    };
    return held;
  }

  const installed: RetentionAuthority = {
    ...authority, leadIssuer: issuer,
    async hold(lookup, stop) {
      const job = local.getStore();
      if (lookup.kind === "turn") return job && pending(job, lookup, stop);
      if (job && lookup.kind === "producer") {
        const entered = job.entered;
        if (entered && job.valid() && same(entered.facts.producer, lookup.producer)) return entered.held;
        return;
      }
      return upstream(lookup, stop);
    },
  };

  function status(where: Scope) {
    try {
      const current = authorized(where);
      const at = current && resolve?.(where);
      if (!at || !sign || !current || current.approval.policy.registry !== digest(authority.registry())) return;
      return placementStatus(app, current.approval, at, sign, authority.limits().bytes);
    } catch { return; }
  }
  return { authority: installed, launch, status };
}
