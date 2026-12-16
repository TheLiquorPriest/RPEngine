// §5.revisions, §5.contracts. Only the installed owner can launch an
// approved application run. Harness supplies its actual actor and session.
// A new process can inspect an old placement but cannot send it again.
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomUUID } from "node:crypto";
import type { Database } from "bun:sqlite";
import type { ContractRegistration, ProducerLeadSession, Ref, ReplyReleaseCandidate, ReplyRequest, SourceMaterial, TurnRequest } from "rp-harness/contract";
import type { App } from "../../app";
import type { CallAuth } from "../../app/routes";
import { isRecord } from "../../shared/json";
import { LeadBriefing } from "./lead-briefing";
import { nonblank } from "../evidence/journal";
import { digest, encode, EvidenceError, requireEvidence, same } from "../evidence/scope";
import type { Turns } from "../lane";
import type { RetentionAuthority } from "../retention-install";
import { turnSettings } from "../settings";
import type { Run } from "../runs";
import { placementStatus, registered, reservation } from "./lead-receipt";
import { LeadOutline, type OutlineGrant } from "./lead-outline";
import { matchesRelease, releaseUnit } from "./lead-release";
import { authenticated } from "./owner";
import type { Admission, Catalog, Held, LeadIssuer, LeadLaunch, ProducerCall, Unit } from "./types";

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
  policy: { rev: string; registry: string; registration: string; workflow?: string; settings?: string };
  // A standing assignment pins the session definition, independently
  // of the transient turn ID, producer and conversation opened by Pi.
  standing?: { key: string; version: string };
  workflowTool?: true;
  outline?: OutlineGrant;
  workflow: string;
  rights: ["read", "create", "release"];
  output: { form: "message" | "tags" } & ({ sha256: string } | { approval: "release" });
}

// This is a proposition, never a grant. The owner must independently
// authorize it and retain the decision for every subsequent check.
export interface LeadRelease {
  assignment: string; policy: string; workflow: Ref; writer: string; submission: string;
  session: ProducerLeadSession; command: ReplyRequest; candidate: ReplyReleaseCandidate; unit: Unit;
}

export interface ReleaseDecision {
  digest: string;
  signal: AbortSignal;
}

export type FirstAssignment = Omit<LeadApproval, "run" | "inputDigest" | "scope"> & { scope: Omit<Scope, "turn"> };

export interface LeadOwner {
  turns(): Turns | undefined;
  registration(): ContractRegistration;
  registry?(outline?: OutlineGrant): Admission["registry"];
  // An independently held first-turn assignment. No preceding, parked
  // or owed work may exist in this chat for the lifetime of this claim.
  first?(db: Database, user: string, chat: string, generation: string): {
    assignment: FirstAssignment; idle: true; auth: CallAuth; signal: AbortSignal;
  } | undefined;
  reference?(db: Database, request: Scope,
    recipient: string, source: Ref): string | undefined;
  approve?(db: Database, release: LeadRelease): string | undefined;
  retain?(db: Database, id: string): void;
  decision?(db: Database, id: string): ReleaseDecision | undefined;
  current(db: Database, scope: Scope, offer?: { run: string; inputDigest: string }): { auth: CallAuth; approval: LeadApproval; signal: AbortSignal } | undefined;
}

type Active = {
  run: Run; approval: LeadApproval; purpose?: string; valid(): boolean; closed: boolean;
  emit: Parameters<LeadLaunch>[3]; pending?: Held; entered?: { facts: Admission; held: Held };
};

// The owner can inspect the effective inputs before issuing an assignment.
// This read does not issue any rights or identify a running conversation.
export async function leadChoice(lane: Turns, scope: Omit<Scope, "turn"> & { turn?: string },
  choice: { lead: string; workflow: string; session?: string; purpose?: string },
  limits: Pick<Admission["limits"], "nodes" | "scan" | "documentBytes">, valid: () => boolean) {
  const { lead, workflow, session, purpose } = choice;
  requireEvidence(valid() && (!session || session === lead), "forbidden");
  const definitions = lane.harness.definitions;
  const list = await definitions.list(scope, {
    ...(session && { session, ways: ["session"] }),
    ...(purpose !== undefined && { purpose }),
  });
  requireEvidence(valid() && list.length <= limits.nodes, "forbidden");
  const found = list.filter(d => d.name === lead);
  const actor = found[0];
  requireEvidence(found.length === 1 && actor && !actor.off && Buffer.byteLength(encode(actor)) <= limits.documentBytes, "forbidden");
  requireEvidence(actor.standing ? session === actor.name : session === undefined, "forbidden");
  const workflows = await definitions.workflows(scope);
  requireEvidence(valid() && workflows.length <= limits.nodes, "forbidden");
  const selected = workflows.filter(w => w.name === workflow);
  const entry = selected[0];
  requireEvidence(selected.length === 1 && entry && entry.phases.length <= limits.scan, "forbidden");
  const file = await lane.env.files.readBytes(scope, entry.path, { offset: 0, length: limits.documentBytes });
  requireEvidence(valid() && file.status === "bytes" && file.path === entry.path && file.size === file.data.length
    && file.size <= limits.documentBytes && createHash("sha256").update(file.data).digest("hex") === file.hash, "unresolved");
  // Provision only a single current, conditional turn window. Harness
  // must still resolve its actual schema and check the locked revision.
  const contracts = entry.header.contracts;
  const uses = isRecord(contracts) && contracts.version === 1 && contracts.uses;
  const use = Array.isArray(uses) && uses.length === 1 && uses[0];
  const [plan, tell] = entry.phases;
  let outline: Omit<OutlineGrant, "sources"> | undefined;
  if (isRecord(use) && use.scope === "turn" && use.role === lead && use.require === "locked" && use.fresh === "current"
    && same(use.when, { field: "beatCount", op: "gt", value: 1 }) && nonblank(use.id) && nonblank(use.window)
    && plan?.skills?.includes(use.window) && tell && Array.isArray(use.before) && use.before.every(nonblank)
    && use.before.includes("reply.release")) {
    const rows = actor.sources?.filter(s => s.key === "windows." + use.window && !s.heldBy);
    if (rows?.length === 1 && rows[0].level === "shipped" && rows[0].value === "write")
      outline = { artifact: use.window, window: use.window, use: use.id, role: lead, before: use.before,
        phases: [plan.name, tell.name], rights: ["read", "create", "lock", "pin", "release"], input: true };
  }
  return { outline, source: { kind: "workflow", id: workflow, rev: file.hash,
    digest: digest({ path: entry.path, level: entry.level, hash: file.hash }) },
    release: actor.sources?.some(s => s.key === "reply.release" && s.value === "yes"),
    writable: actor.sources?.filter(s => s.key.startsWith("windows.") && s.value === "write").map(s => s.key.slice(8)),
    connection: actor.runsOn.connection && { id: actor.runsOn.connection.id, name: actor.runsOn.connection.name },
    shipped: entry.level === "shipped" && actor.level === "shipped" && !!entry.when
      && ["reply.release", "windows.reply"].every(key => {
        const rows = actor.sources?.filter(source => source.key === key && !source.heldBy);
        return rows?.length === 1 && rows[0].level === "shipped" && rows[0].value === (key === "reply.release" ? "yes" : "write");
      }),
    empty: same(entry.header.contracts, { version: 1, definitions: {}, uses: [] }),
    contracts: Object.hasOwn(entry.header, "contracts"), version: digest(actor),
    phases: entry.phases.map(p => p.name), workflowTool: actor.tools.includes("workflow"),
    actor: { definition: actor.name, key: session ?? actor.name,
      agentLane: actor.lane === "none" ? undefined : actor.lane, tier: actor.tier === "none" ? undefined : actor.tier } };
}

export async function directSettings(lane: Turns, scope: Omit<Scope, "turn">, lead: string,
  choice: Awaited<ReturnType<typeof leadChoice>>, valid: () => boolean) {
  const { connection } = choice;
  const settings = await turnSettings(lane.files, scope, lane.env.log);
  const form = (connection ? settings.replyForms[connection.id] ?? settings.replyForms[connection.name] : undefined) ?? settings.replyForm;
  requireEvidence(valid() && lead === settings.lead && form === "tags" && choice.shipped && (choice.empty || choice.outline)
    && choice.workflowTool && choice.release && choice.writable?.includes("reply"), "forbidden");
  return digest([lead, connection ?? null, form, choice]);
}

async function declaration(lane: Turns, job: Active, space: string, limits: Admission["limits"], valid: () => boolean) {
  const { scope, lead, workflow, standing, workflowTool, policy } = job.approval;
  const { source, ...choice } = await leadChoice(lane, scope, { lead, workflow, session: standing?.key, purpose: job.purpose }, limits, valid);
  if (policy.settings) requireEvidence(policy.settings === await directSettings(lane, scope, lead, { source, ...choice }, valid), "stale");
  requireEvidence(valid() && (!standing || standing.version === choice.version)
    && (!workflowTool || workflowTool === true && choice.workflowTool), "forbidden");
  requireEvidence(policy.workflow === source.digest || !standing && !workflowTool && !choice.contracts && policy.workflow === undefined, "stale");
  return { ...choice, ref: { space, ...source } };
}

// The configured choice is an upper bound on this read. Neither a
// situation handed in the briefing nor a model argument can replace it.
function selectedWorkflow(call: ProducerCall, selected: Awaited<ReturnType<typeof declaration>>) {
  const { args, gateArgs } = call;
  if (!selected.workflowTool || call.name !== "workflow" || call.from !== "rph" || call.tier !== "read" || call.parent !== undefined
    || call.requiredRight !== undefined || call.right !== undefined || gateArgs !== undefined && !same(args, gateArgs)
    || !args || typeof args !== "object" || Array.isArray(args)) return false;
  const { name, phase } = args;
  return (name === selected.ref.id || name === undefined && phase !== undefined) && same(args, { name, phase })
    && (phase === undefined || typeof phase === "string" && phase.trim() === phase && nonblank(phase)
      && selected.phases.filter(p => p === phase).length === 1);
}

export function issueLeads(app: App, authority: RetentionAuthority, owner: LeadOwner) {
  requireEvidence(!authority.leadIssuer && authority.live?.actor, "conflict");
  const local = new AsyncLocalStorage<Active>();
  const active = new WeakMap<Run, Active>();
  const registration = structuredClone(owner.registration());
  const actor = authority.live.actor;
  const live = authority.live;
  const rights = digest(registration);
  const registryForLead = (outline = local.getStore()?.approval.outline) => owner.registry ? owner.registry(outline) : authority.registry();
  let sign: Seal | undefined;
  let resolve: ((scope: Scope) => Catalog | undefined) | undefined;

  function original(scope: Scope) {
    const run = owner.turns()?.runs.running(scope.user, scope.turn);
    const job = run && active.get(run);
    const producer = job?.entered?.facts.producer;
    if (producer && job && !job.closed && Bun.deepEquals(job.approval.scope, scope, true)) return { ...producer };
  }

  function authorized(s: Scope, offer?: { run: string; inputDigest: string }) {
    if (app.builds.barred || app.builds.stopping.aborted) return;
    const value = owner.current(app.db, { ...s }, offer);
    if (sign && !app.builds.barred && !app.builds.stopping.aborted && value && !value.signal.aborted && value.approval.policy.registration === rights
      && s.user === app.auth.owner && value.auth.user === s.user && authenticated(app, value.auth)
      && Bun.deepEquals(s, value.approval.scope, true) && Bun.deepEquals(registration, owner.registration(), true)) return value;
  }

  const launch: LeadLaunch = (run, request, sink, emit) => answer(run, request, sink, emit);

  async function answer(run: Run, request: TurnRequest, sink: Parameters<LeadLaunch>[2], emit: Active["emit"],
    first?: (approval: LeadApproval, auth: CallAuth, lifetime: AbortSignal) => boolean) {
    const req = structuredClone(request);
    const where = req.scope;
    const lane = owner.turns();
    requireEvidence(lane && lane.runs.running(where.user, where.turn) === run && !active.has(run), "forbidden");
    const initial = authorized(where, { run: run.id, inputDigest: digest([req]) });
    requireEvidence(initial && !active.has(run) && run.traceRun === null && !run.reply && run.firstWord === null, "forbidden");
    const { approval, auth } = structuredClone({ approval: initial.approval, auth: initial.auth });
    const { inputDigest, output } = approval;
    requireEvidence([approval.assignment, approval.principal, approval.policy.rev, approval.workflow, approval.lead, approval.run, approval.store,
      approval.adapterGeneration, approval.attempt, approval.generation].every(nonblank)
      && same(approval.rights, ["read", "create", "release"]) && ["tags", "message"].includes(output.form)
      && ("sha256" in output ? typeof output.sha256 === "string" && /^[a-f0-9]{64}$/.test(output.sha256)
        && same(output, { form: output.form, sha256: output.sha256 })
        : owner.approve && owner.decision && same(output, { form: output.form, approval: "release" }))
      && req.kind === "new" && req.lead === approval.lead
      && Buffer.byteLength(encode(approval)) <= authority.limits().bytes && digest([req]) === inputDigest && !req.resume && registered(app, approval, null), "forbidden");
    requireEvidence(!first || first(approval, auth, initial.signal), "forbidden");
    const abort = run.stop.signal;
    const originalApproval = structuredClone(approval);
    const credential = structuredClone(auth);
    const lifetime = initial.signal;
    const signal = AbortSignal.any([abort, lifetime, app.builds.stopping]);
    const job: Active = {
      run, approval, emit, purpose: req.purpose, closed: false,
      valid() {
        if (job.closed || signal.aborted) return false;
        const now = authorized(where);
        if (now?.signal === lifetime && Bun.deepEquals(now.approval, originalApproval, true) && Bun.deepEquals(now.auth, credential, true)
          && owner.turns() === lane && lane.runs.running(where.user, where.turn) === run
          && run.stop.signal === abort && run.kind === "new" && run.lead === approval.lead && run.status === "running"
          && run.id === approval.run && run.generation === approval.adapterGeneration && run.ended === null
          && Bun.deepEquals(where, { user: run.user, chat: run.chat, session: run.session, turn: run.turn }, true)
          && run.target === approval.destination.target && run.swipe === approval.destination.swipe
          && (run.lvConnection ?? null) === approval.destination.connection && run.base === approval.destination.base
          && (!first || first(approval, auth, lifetime)) && authority.live === live && live.actor === actor) return true;
        job.closed = true;
        return false;
      },
    };
    requireEvidence(job.valid(), "forbidden");
    active.set(run, job);
    try {
      const result = await local.run(job, () => lane.harness.answer(req, {
        progress: sink.progress.bind(sink), finish: sink.finish.bind(sink),
        // Never expose an unaccepted lastText through the legacy error path.
        error({ text: _text, detail: _detail, ...error }) { sink.error(error); },
        thinking: sink.thinking?.bind(sink),
        content() { throw new EvidenceError("forbidden"); },
      }, signal));
      if (!result.error) return result;
      const { text: _text, detail: _detail, ...error } = result.error;
      return { ...result, error };
    } finally {
      job.closed = true;
      active.delete(run);
    }
  }

  const upstream = authority.hold.bind(authority);
  const issuer: LeadIssuer = {
    fresh: true, launch, registry: registryForLead,
    async start(at, reader, moment) {
      const lane = owner.turns();
      const turn = at.turn;
      if (!lane || !turn) return;
      const run = lane.runs.running(at.user, turn);
      const job = run && active.get(run);
      const held = job?.entered?.held;
      if (!job || !held?.briefing) return;
      return held.briefing.field(at, reader, moment, () => job.valid() && !!held.current(app.db),
        () => lane.harness.sessions.stretches(at.user, at.chat, turn));
    },
    first(user, chat, generation) {
      // This installation cannot enumerate other actors via legacy Live
      // filters. Only an exclusive first assignment can prove no prior work.
      const { db } = app;
      const lane = owner.turns();
      const held = owner.first?.(db, user, chat, generation);
      requireEvidence(lane && held?.idle === true && held.assignment.adapterGeneration === generation
        && held.assignment.scope.user === user && held.assignment.scope.chat === chat && nonblank(held.assignment.scope.session)
        && nonblank(held.assignment.assignment) && held.auth.user === user && user === app.auth.owner, "forbidden");
      const { signal } = held;
      const assignment = structuredClone(held.assignment);
      const identity = structuredClone(held.auth);
      const current = () => {
        const now = owner.first?.(db, user, chat, generation);
        return now?.idle === true && now.signal === signal && !signal.aborted
          && !app.builds.barred && !app.builds.stopping.aborted && lane === owner.turns()
          && Bun.deepEquals(now.assignment, assignment, true) && Bun.deepEquals(now.auth, identity, true);
      };
      const empty = (run?: Run) => {
        return !db.query("SELECT 1 FROM job INDEXED BY job_by_chat WHERE user=? AND chat=? LIMIT 1").get(user, chat)
          && lane.runs.ofChat(user, chat).every(other => other === run)
          && !db.query("SELECT 1 FROM turn_run WHERE user=? AND chat=? AND id IS NOT ? LIMIT 1").get(user, chat, run?.id ?? null)
          && !db.query("SELECT 1 FROM turn_ledger WHERE user=? AND chat=? AND turn IS NOT ? LIMIT 1").get(user, chat, run?.turn ?? null)
          && !db.query("SELECT 1 FROM turn_halted WHERE user=? AND chat=? LIMIT 1").get(user, chat);
      };
      const check = (): void => requireEvidence(current() && authenticated(app, held.auth) && empty(), "forbidden");
      check();
      const launch: LeadLaunch = (run, request, sink, emit) => {
        let joined = false;
        return answer(run, request, sink, emit, (a, auth, lifetime) => {
          if (!joined) {
            const { run: _run, inputDigest: _input, scope: { turn: _turn, ...scope }, ...plan } = a;
            if (!same({ ...plan, scope }, assignment) || !same(auth, identity) || lifetime !== signal || !empty(run)) return false;
            joined = true;
          }
          return current();
        });
      };
      return { check, launch, workflow(name) {
        requireEvidence(current() && name === held.assignment.workflow, "forbidden");
      } };
    },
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
    const registry = structuredClone(registryForLead(approval.outline));
    const seal = sign;
    const lane = owner.turns();
    requireEvidence(seal && lane && job.valid() && !stop.aborted && !job.pending && same(lookup.scope, where)
      && root === session && store === approval.store && generation === approval.generation
      && principal === approval.principal && digest(registry) === approval.policy.registry
      && path.attempt === attempt && scope.turn === turn && scope.user === user && scope.chat === chat
      && scope.session === session && nonblank(writer) && registry.actions.includes("reply.release"), "forbidden");
    const saved = reservation(app, approval, lookup.address, seal, limits.bytes);
    let unit: Unit | undefined;
    let decision: { id: string; digest: string; signal: AbortSignal; proposal: LeadRelease } | undefined;
    function approved() {
      if (!decision) return "sha256" in output || !unit;
      const now = owner.decision?.(app.db, decision.id);
      return now?.signal === decision.signal && !decision.signal.aborted && now.digest === decision.digest;
    }
    let trace: string | null = null;
    function current() {
      if (!stop.aborted && job.valid() && job.run.traceRun === trace && saved.current(trace) && approved()) return true;
      job.closed = true;
      return false;
    }
    requireEvidence(current(), "conflict");
    const declared = await declaration(lane, job, path.space, limits, current);
    requireEvidence(current(), "stale");
    const assignmentDigest = digest(approval);
    const grant = approval.outline;
    if (approval.standing) requireEvidence(declared.release && declared.writable?.includes("reply"), "forbidden");
    if (grant) {
      const [plan, tell] = grant.phases;
      requireEvidence(approval.standing && approval.workflowTool && declared.writable?.includes(grant.window)
        && grant.rights.includes("read") && grant.rights.includes("create") && grant.rights.includes("lock")
        && grant.rights.includes("pin") && grant.rights.includes("release")
        && grant.rights.every(r => ["read", "create", "revise", "amend", "lock", "pin", "release"].includes(r))
        && grant.window !== "reply" && [grant.window, grant.role, grant.artifact, grant.use, plan, tell].every(nonblank)
        && declared.phases.indexOf(plan) >= 0 && declared.phases.indexOf(tell) === declared.phases.indexOf(plan) + 1
        && registry.roles.includes(grant.role) && grant.sources.length > 0 && grant.sources.length + 4 <= limits.scan && grant.sources.length + 6 <= limits.rows
        && new Set(grant.sources.map(r => digest([r.kind, r.id]))).size === grant.sources.length
        && grant.sources.every(r => ["person", "place", "session", "reason"].includes(r.kind)
          && [r.id, r.rev].every(nonblank) && /^[a-f0-9]{64}$/.test(r.digest)), "forbidden");
    }
    const origin = { assignment, session, attempt };
    // The window writer checks input references against the original
    // basis. A proof added to the producer after opening cannot pin them.
    const references = grant?.sources.map(r => ({ ...r, space: path.space })) ?? [];
    const sources = grant?.input === true ? references : [];
    const basis: Admission["basis"] = { scope: path, reads: [], contracts: [declared.ref], sources };
    const target = { space: path.space, kind: "turn", id: turn, rev: generation, digest: inputDigest };
    const prior: Admission = { registry, limits, scope, store, root, origin, basis, actor: principal, recipient: principal,
      checkpoint: digest(["absent", path, origin]), use: { kind: "evidence", action: "record", target } };
    let outline: LeadOutline | undefined;
    // Only pass immutable scalar address fields to the owner's repeated
    // reads. Each observation must supply and prove the bytes again.
    const address = Object.freeze({ user, chat, session, turn });
    const read = owner.reference;
    // Only scalar reference fields are exposed. As with the address,
    // freeze the issued value, then ask for its current bytes each time.
    const requested = references.map(r => Object.freeze({ ...r }));
    function available(recipient: string, into?: SourceMaterial[]) {
      for (const source of requested) {
        const bytes = read?.call(owner, app.db, address, recipient, source);
        if (read !== owner.reference || !nonblank(bytes) || !bytes.isWellFormed()) return false;
        const size = Buffer.byteLength(bytes);
        if (size > limits.documentBytes || Bun.SHA256.hash(bytes, "hex") !== source.digest) return false;
        into?.push({ source, mode: "reference", size, unit: "bytes" });
      }
      return true;
    }
    if (sources.length) requireEvidence(available(principal) && current(), "forbidden");
    let head: string | undefined;
    function hold(a: Admission): Held {
      let open = true;
      const requiresInventory = !!grant && (!!a.enrollment || sources.length > 0);
      const live = (db: Database) => {
        if (db !== app.db || !open || requiresInventory && !available(a.recipient)) return false;
        return current();
      };
      // Evidence authorizes the complete synchronous walk before looking up
      // individual refs. This inventory is local to that one held assignment.
      const active = (db: Database) => db === app.db && open && !stop.aborted && !job.closed
        && !job.run.stop.signal.aborted && !app.builds.barred && !app.builds.stopping.aborted;
      const readable = (db: Database) => active(db) && approved();
      const inventory = [scope.grant, declared.ref, ...sources, ...a.enrollment?.record.proofs ?? []];
      const known = (r: Ref) => inventory.some(item => Bun.deepEquals(item, r, true))
        || !!unit?.approval.release && Bun.deepEquals(unit.approval.release.part, r, true)
        || !!a.leadAccess && !!outline?.known(r)
        || !!head && r.kind === "window" && r.space === path.space && r.id === a.leadAccess?.draft.target.id
          && r.rev === head && !r.part;
      return {
        current: db => live(db) ? a : undefined,
        // The pending reader and the entered actor have separate inventories.
        // Finish this walk's authorization after the writer and parent checks.
        // Never promote a requested ref into the issuer's inventory.
        leadRefs(db, s, recipient, selection) {
          if (!sources.length || !decision) return;
          requireEvidence(readable(db) && active(db) && recipient === a.recipient && Bun.deepEquals(s, scope, true), "forbidden");
          const refs = inventory.map(ref => ({ ...ref }));
          if (!a.leadAccess) return refs;
          const { command, unit: issued } = decision.proposal;
          if (command.expected && known(command.expected)) refs.push({ ...command.expected });
          const beats = issued.beats;
          if (selection && beats && Bun.deepEquals(selection, beats, true) && Bun.deepEquals(outline?.content, beats, true)) {
            refs.push({ ...beats.chosen.artifact }, ...beats.revision.parts.map(ref => ({ ...ref })));
            if (beats.window) refs.push({ ...beats.window.head });
          }
          return refs;
        },
        visible: (db, s, recipient, r) => readable(db) && Bun.deepEquals(s, scope, true) && recipient === a.recipient && known(r),
        external: (db, r) => readable(db) && known(r) ? "current" : "unknown",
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
      if (!same(declared, await declaration(lane, job, path.space, limits, valid)) || !valid()) return;
      return {
        // freshTurn always checks the original held operation immediately
        // after this ticket. The signal is the additional ticket lifetime.
        current: () => !signal.aborted && !stop.aborted && !job.closed,
        release() { job.closed = true; },
        async enroll(lead, cancel) {
          if (!valid() || cancel.aborted || job.entered || lead.key !== session) return;
          if (approval.standing?.key !== lead.standing?.key) return;
          const position = lead.standing ?? lead;
          const work = { ...origin, run, conversation: String(position.conversation) };
          const checkpoint = digest(["absent", path, work]);
          const submission = randomUUID();
          const producer = { store, checkpoint, submission, attempt, run };
          const request = { scope, store, root, writer, run, agent, inputDigest };
          const liveActor = actor.call(live, structuredClone(request), structuredClone(lead));
          const member = liveActor?.member();
          if (!liveActor || !member || !same(member, { kind: "lead", scope: where, tag: turn, id: agent.id,
            generation, agent, run, incarnation: position.incarnation })) return;
          const policy = { space: path.space, kind: "policy", id: assignment, rev: approval.policy.rev,
            digest: digest([approval, registry, registration, declared.ref]) };
          const membership = { space: path.space, kind: "membership", id: agent.id, rev: declared.version,
            digest: digest([member, request, lead]) };
          const action = { kind: "make", name: "reply", by: agent, made: { life: "turn", members: [] } };
          const a: Admission = { ...prior, actor: agent.id, recipient: agent.id, agent, origin: work, run, producer, checkpoint,
            // The fresh binding has no artifact yet. This cannot establish
            // a predicate value, including a single beat.
            beats: null,
            enrollment: { request, basis, checkpoint, origin: work, submission,
              record: { lead, role: lead.standing ? "stretch" : "lead", session: lead.standing?.session ?? session, parts: [], proofs: [membership, policy], withdrawn: [] } },
            use: { kind: "evidence", action: "record", target: { ...target, rev: run } },
            leadAccess: { registration, member: structuredClone(member), policy, membership, permissions: [],
              reads: [{ kind: "detail", field: "head", target: { space: path.space, kind: "window-call", id: "reply",
                rev: generation, digest: digest(["head", "reply", {}]) } }],
              draft: { target: { name: "reply", id: randomUUID(), life: "turn", state: "active",
                membership: membership.rev, access: policy.rev }, members: [{ as: "owner", who: "@" + agent.key }],
                rights: [...approval.rights], aliases: [], children: [] },
              make: { request: { by: agent, run, order: 0, action: "make", expected: null, digest: digest([action, null]) },
                permit: { op: randomUUID(), sources: [] } },
              output: { form: output.form, choose: approval.workflowTool, window: grant?.window, op: randomUUID(), sources: [],
                binding: { op: submission, workflow: declared.ref, empty: declared.ref, comparison: declared.ref } } } };
          if (grant) {
            const materials: SourceMaterial[] = [];
            requireEvidence(available(agent.id, sources.length ? materials : undefined) && valid() && !cancel.aborted, "stale");
            const role = { space: path.space, kind: "role", id: grant.artifact, rev: scope.grant.rev, part: grant.role,
              digest: digest([path, grant.artifact, principal, grant.role, scope.grant.rev]) };
            requireEvidence(a.leadAccess && a.enrollment, "forbidden");
            a.leadAccess.role = { name: grant.role, proof: role };
            a.leadAccess.reads.push({ kind: "detail", field: "head", target: { space: path.space, kind: "window-call",
              id: grant.window, rev: generation, digest: digest(["head", grant.window, {}]) } });
            a.enrollment.record = { ...a.enrollment.record, proofs: [membership, policy, role, ...(sources.length ? [] : references)] };
            outline = new LeadOutline(grant, a, a.leadAccess, materials);
          }
          await app.writes.run(db => {
            requireEvidence(available(agent.id) && valid() && !cancel.aborted && same(a.leadAccess?.member, liveActor.member()), "stale");
            saved.claim(db, { run, agent: agent.id, session: lead }, writer, submission, policy.digest);
          });
          if (job.run.traceRun !== null && job.run.traceRun !== run) return;
          job.run.traceRun = trace = run;
          if (!valid() || cancel.aborted || !same(a.leadAccess?.member, liveActor.member())) return;
          const entered = hold(a);
          entered.liveActor = liveActor;
          entered.outline = outline;
          if (sources.length) entered.briefing = new LeadBriefing(request, lead, sources);
          if (outline) requireEvidence(available(agent.id) && valid(), "stale");
          if (approval.workflowTool) {
            entered.prepareRead = async (call, stamp, _dispatch, live) => {
              if (stamp !== checkpoint) return false;
              if (!selectedWorkflow(call, declared)) {
                if (!outline) return false;
                if (call.tier === "write" && (!entered.briefing?.received || !live())) return false;
                if (!outline.prepare(call)) return false;
              }
              return live() && valid() && same(declared, await declaration(lane, job, path.space, limits, valid)) && live() && valid();
            };
            entered.approved = (db, call) => {
              if (db !== app.db || !valid()) return;
              if (selectedWorkflow(call, declared)) {
                return { call, read: { policy }, plan: { approvals: [policy, declared.ref], units: [] } };
              }
              const plan = outline?.calls.get(call.op);
              if (plan && Bun.deepEquals(call, plan.call, true)) return plan;
            };
          }
          entered.inspectDraft = async () => {
            if (head) return;
            requireEvidence(valid() && same(declared, await declaration(lane, job, path.space, limits, valid)) && valid(), "stale");
            const read = await lane.harness.windows.head?.({ ...scope, chat }, "reply");
            requireEvidence(valid() && read && !("unavailable" in read) && nonblank(read.revision)
              && (!head || head === read.revision), "unresolved");
            head = read.revision;
          };
          entered.draftRevision = db => db === app.db && valid() ? head : undefined;
          entered.releaseUnit = (db, command, bindingRev, candidate, check) => {
            if (db !== app.db || !valid() || !head) return;
            if (outline && (!entered.briefing?.received || outline.phase !== outline.grant.phases[1] || !outline.content
              || outline.content.chosen.bindingRev !== bindingRev || !Bun.deepEquals(check, outline.check, true))) return;
            // Recheck the entire signed preimage against its private copy.
            // valid() rereads the assignment and the independent decision,
            // including its original digest and withdrawal signal.
            if (decision && outline) {
              if (!unit || unit.approval.bindingRev !== bindingRev || command.expected?.rev !== head
                || !Bun.deepEquals(unit.beats, outline.content, true)
                || !Bun.deepEquals(unit.approval.checks, [check], true)) return;
              const proposal: LeadRelease = { assignment: assignmentDigest, policy: policy.digest, workflow: declared.ref,
                writer, submission, session: lead, command, candidate, unit };
              return Bun.deepEquals(proposal, decision.proposal, true) && valid() ? unit : undefined;
            }
            const next = releaseUnit({ ...a, beats: outline?.content ?? a.beats }, command, bindingRev, head, candidate, check);
            if (!next || unit && !Bun.deepEquals(next, unit, true)) return;
            if ("sha256" in output) {
              if (candidate.sha256 !== output.sha256) return;
            } else {
              const proposal: LeadRelease = { assignment: assignmentDigest, policy: policy.digest, workflow: declared.ref,
                writer, submission, session: lead, command, candidate, unit: next };
              const hash = digest(proposal);
              if (!decision) {
                const id = owner.approve?.(db, structuredClone(proposal));
                const proof = id && nonblank(id) && Buffer.byteLength(id) <= limits.bytes && valid() && owner.decision?.(db, id);
                if (!id || !proof || proof.digest !== hash || proof.signal.aborted) {
                  job.closed = true;
                  return;
                }
                decision = { id, signal: proof.signal, digest: hash, proposal: structuredClone(proposal) };
              }
              if (decision.digest !== hash || !valid()) return;
            }
            return unit ??= next;
          };
          entered.placeLead = async (check, part, span, text) => {
            const live = () => (!outline || !!entered.briefing?.received) && check() && valid();
            if (!live() || !unit || !matchesRelease(a, unit, part, text) || !same(span, { from: 0, to: text.length })) return "refused";
            if (Buffer.byteLength(text) > limits.bytes) return "refused";
            const receipt = digest([part, span]);
            if (saved.placement) return saved.placement.receipt !== receipt ? "refused"
              : saved.placement.state === "uncertain" ? "uncertain" : "duplicate";
            const latest = await declaration(lane, job, path.space, limits, live);
            if (!live() || !same(declared, latest)) return "refused";
            await app.writes.run(db => {
              requireEvidence(live() && !saved.placement && !job.run.reply, "stale");
              if (decision) owner.retain?.(db, decision.id);
              saved.reserve(db, receipt, part.part.digest, decision && { id: decision.id, digest: decision.digest });
            });
            if (!live() || job.run.reply) return "uncertain";
            let accepted;
            try {
              accepted = job.emit(text, live);
            } catch {
              return "uncertain";
            }
            if ((accepted !== "enqueued" && accepted !== "buffered") || !live()) return "uncertain";
            const state = accepted;
            await app.writes.run(db => {
              requireEvidence(live() && (!job.run.reply || job.run.reply === text), "stale");
              saved.confirm(db, receipt, text, state);
            });
            job.run.reply = text;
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
      if (!at || !sign || !current || current.approval.policy.registry !== digest(registryForLead(current.approval.outline))) return;
      const { approval, auth } = structuredClone({ approval: current.approval, auth: current.auth });
      const result = placementStatus(app, approval, at, sign, authority.limits().bytes, owner);
      const now = authorized(where);
      if (now?.signal === current.signal && same(now.approval, approval) && same(now.auth, auth)) return result;
    } catch { return; }
  }
  return { authority: installed, launch, status };
}
