// A single turn window, provisioned by the owner. Only the mounted writer
// can advance the content, lock and selection observed here.
import { randomUUID } from "node:crypto";
import type { ArtifactReply, AuthorityUse, Check, ContractGrant, JsonValue, Ref, Resolution, SourceMaterial, WindowDirectoryEntry } from "rp-harness/contract";
import { nonblank } from "../evidence/journal";
import { digest, requireEvidence, same } from "../evidence/scope";
import type { Admission, ApprovalPlan, BeatProof, LeadAccess, ProducerCall } from "./types";

export interface OutlineGrant {
  artifact: string;
  window: string;
  use: string;
  role: string;
  phases: [string, string];
  before?: string[];
  rights: ("read" | "create" | "lock" | "pin" | "release" | "revise" | "amend")[];
  sources: Omit<Ref, "space">[];
  // An inventory alone permits no part writes. Pin the input set before
  // launch and confirm receipt separately under the actual lead.
  input?: true;
}

type Action = "create" | "lock" | "bind" | "amend" | "revise";
type Edit = { action: Action; call: ProducerCall; input: unknown; changes?: Map<string, { digest: string; sources: Ref[] }> };
type ArtifactUse = Extract<AuthorityUse, { kind: "artifact" }>;
type ResolutionOf = Extract<Resolution, { status: "resolved" }>;

function record(v: JsonValue | undefined) {
  return v && typeof v === "object" && !Array.isArray(v) ? v : undefined;
}

export function artifactCall(a: Admission, action: ArtifactUse["action"], args: unknown[]): ArtifactUse {
  return { kind: "artifact", action, target: { space: a.scope.path.space, kind: "artifact-call",
    id: action, rev: a.scope.generation, digest: digest([action, ...args]), part: a.leadAccess?.role?.name } };
}

export function checkedCut(a: Admission, beats?: BeatProof | null): Admission {
  if (!beats) return a;
  const { chosen, role } = beats;
  const { work, bindingRev, use, artifact, parts } = chosen;
  const proof = digest([a.scope.path, work, bindingRev, "beatCount", use, artifact, parts.map(r => r.part)]);
  const checkpoint = role ? digest([proof, role.digest]) : proof;
  requireEvidence(a.producer && same(a.origin, work), "forbidden");
  // Only the child lease takes this comparison. The entered producer and
  // all Pi tool invocations retain their original custody and checkpoint.
  return { ...a, beats, checkpoint };
}

export class LeadOutline {
  entry?: WindowDirectoryEntry;
  resolution?: ResolutionOf;
  revision?: string;
  content?: BeatProof;
  lock?: Ref;
  phase?: string;
  check?: Check;
  private inspection?: Ref;
  readonly calls = new Map<string, ApprovalPlan>();
  readonly writes = new Map<string, Edit>();
  private readonly receipts = new Map<string, Ref>();
  private readonly heads = new Map<string, Ref>();
  private readonly changes = new Map<string, { digest: string; sources: Ref[] }>();

  constructor(readonly grant: OutlineGrant, readonly a: Admission, readonly access: LeadAccess, readonly materials: SourceMaterial[]) {}

  get references() { return this.a.basis.sources; }

  resolve(result: ResolutionOf) {
    const { grant, a, access } = this;
    const { effective, origins } = result;
    const [use] = effective.uses;
    requireEvidence(use && effective.uses.length === 1 && use.window === grant.window && use.role === grant.role
      && use.id === grant.use && use.scope === "turn" && use.require === "locked" && use.fresh === "current"
      && (!grant.before || same(use.before, grant.before)) && use.before.includes("reply.release") && use.when?.field === "beatCount"
      && use.when.op === "gt" && typeof use.when.value === "number"
      && a.registry.predicates.includes(use.when.field) && a.agent?.key, "unresolved");
    const id = use.definition.split("@")[0]!;
    const schema = effective.definitions[id];
    const source = origins[id];
    requireEvidence(schema?.storage === "window" && source && use.definition === id + "@" + schema.version, "unresolved");
    const ref = { space: source.space, id, kind: "definition", rev: String(schema.version), digest: digest([source, schema]) };
    if (this.entry) {
      requireEvidence(same(result, this.resolution), "stale");
      return;
    }
    this.resolution = structuredClone(result);
    this.entry = { target: { name: grant.window, id: randomUUID(), artifact: grant.artifact, life: "turn",
      state: "active", membership: access.membership.rev, access: access.policy.rev },
      members: [{ who: "@" + a.agent.key, as: "owner" }], aliases: [], children: [],
      rights: [...grant.rights], definition: { ref, schema } };
  }

  known(ref: Ref) {
    const { content } = this;
    return [this.entry?.definition?.ref, content?.chosen.artifact, content?.window?.head, ...content?.revision.parts ?? [],
      ...Array.from(this.calls.values(), c => c.plan.units[0]?.target)].some(r => r && Bun.deepEquals(r, ref, true));
  }

  field(row: Parameters<ContractGrant["field"]>[1]) {
    const target = this.entry?.target;
    if (!target) return false;
    if ("section" in row) {
      if (row.section === "members") return this.entry?.members.some(m => same({ section: "members", ...m }, row));
      if (row.section === "history") return row.by === this.a.scope.principal && row.turn === this.a.scope.turn
        && row.detail.id === target.id && row.detail.part === row.part;
      return row.section === "parts" && row.detail.id === target.id && row.detail.part === row.name;
    }
    if (this.lock && same(this.lock, row)) return true;
    if (row.space !== this.a.scope.path.space || row.id !== target.id || !nonblank(row.digest) || !nonblank(row.rev)) return false;
    if (row.kind === "window" && !row.part) {
      if (!this.heads.has(row.rev) && this.heads.size < this.a.limits.scan) this.heads.set(row.rev, structuredClone(row));
      return same(this.heads.get(row.rev), row);
    }
    return row.kind === "window-part" && nonblank(row.part);
  }

  // A lock advances the inspection head without changing the content
  // head. Pin the exact public head read after the binding check.
  inspect(revision: string, bindingRev: string) {
    const head = this.heads.get(revision);
    requireEvidence(head && this.content?.chosen.bindingRev === bindingRev && this.revision === bindingRev
      && (!this.inspection || same(this.inspection, head)), "stale");
    this.inspection = head;
  }

  releaseProofs(check?: Check) {
    const { content, inspection } = this;
    if (!inspection || !content || this.phase !== this.grant.phases[1] || !this.entry?.rights.includes("read")
      || check?.status !== "satisfied" || check.action !== "reply.release" || check.bindingRev !== content.chosen.bindingRev
      || check.bindingRev !== this.revision || !Bun.deepEquals(check, this.check, true)) return;
    return [inspection, ...content.revision.parts];
  }

  releaseField(row: Parameters<ContractGrant["field"]>[1], beats: BeatProof) {
    if (!this.content?.chosen.bindingRev || !Bun.deepEquals(this.content, beats, true)) return false;
    if (!("section" in row) && row.kind === "window") return same(this.inspection, row);
    if ("section" in row && row.section !== "parts" && row.section !== "history") return false;
    const ref = "section" in row ? row.detail : row;
    return this.field(row) && beats.revision.parts.some(part => same(part, ref));
  }

  witness(proof: Parameters<NonNullable<ContractGrant["witness"]>>[1]) {
    const role = this.access.role?.proof;
    const content = this.content;
    if (!role || !content || proof.by !== this.a.scope.principal || proof.role !== this.grant.role
      || !same(proof.artifact, content.chosen.artifact) || !same(proof.definition, this.entry?.definition?.ref)
      || !same(proof.scope, this.a.scope.path) || proof.kind !== "lock") return;
    const sources: Ref[][] = [];
    for (const part of content.revision.parts) {
      const change = part.part && this.changes.get(part.part);
      if (!change || part.digest !== change.digest) return;
      sources.push(structuredClone(change.sources));
    }
    return { role, membership: "owner", sources };
  }

  prepare(call: ProducerCall) {
    const { a, access, grant, resolution, revision } = this;
    const { name, invocation, op, parent } = call;
    const args = record(call.args);
    if (!args || !revision || !resolution || call.from !== "rph" || call.switchable || call.permissions || call.tier !== "write" && call.permission
      || call.gateArgs !== undefined && !same(call.args, call.gateArgs)) return;
    const existing = this.calls.get(op);
    if (existing) return same(existing.call, call) && (!existing.plan.units.length || !!this.edit(call, args));
    if (this.calls.size >= a.limits.scan) return;
    const plan: ApprovalPlan = { call, plan: { approvals: [access.policy, resolution.source], units: [] } };
    const allowed = ["contract_check", "artifact_create", "artifact_lock", "artifact_bind", "artifact_revise", "artifact_amend"];
    if (name === "tool_search" && !parent && call.tier === "read" && !call.right && !call.requiredRight
      && typeof args.words === "string" && same(args, { words: args.words })
      && args.words.split(/\s+/).every(tool => allowed.includes(tool))) {
      plan.read = { policy: access.policy };
    } else if (name === "tool_use") {
      if (parent || call.tier !== "read" || call.right || call.requiredRight || !record(args.args)
        || typeof args.name !== "string" || !same(args, { name: args.name, args: args.args })
        || !allowed.includes(args.name)) return;
      plan.read = { policy: access.policy };
    } else {
      const carrier = Array.from(this.calls.values()).find(p => p.call.invocation === parent);
      if (parent && (!carrier || !same(carrier.call.args, { name, args }) || invocation === parent)
        || call.requiredRight !== "windows." + grant.window || call.right !== "write") return;
      if (name === "contract_check") {
        if (call.tier !== "read" || access.registration.rights.contract_check !== call.requiredRight ||
          !(same(args, { mode: "bindings", limit: 1 }) || same(args, { mode: "resolve", name: resolution.source.id })
            || same(args, { mode: "check", action: "reply.release", bindingRev: revision }))) return;
        plan.read = { policy: access.policy, right: call.right, requiredRight: call.requiredRight };
      } else {
        if (this.phase !== grant.phases[0] || call.tier !== "write" ||
          !(name === "artifact_create" || name === "artifact_lock" || name === "artifact_bind"
            || name === "artifact_revise" || name === "artifact_amend")) return;
        const policy = access.registration.policy[name];
        const [action] = policy.actions;
        if (!same(call.permission, { lane: policy.lane, setting: "auto" }) || !action || policy.actions.length !== 1 || access.registration.rights[name] !== call.requiredRight
          || !same(call.actions, policy.actions)) return;
        const edit = this.edit(call, args);
        if (!edit) return;
        const resolved = digest([name, args]);
        const target = { kind: "artifact-effect", space: a.scope.path.space, id: digest([a.scope, op, 0, resolved]),
          rev: digest([op, 0]), digest: resolved };
        plan.plan.units.push({ target, action, kind: action, resolved });
        this.writes.set(digest(artifactCall(a, edit.action, [edit.input])), edit);
      }
    }
    this.calls.set(op, structuredClone(plan));
    return true;
  }

  // Only the result of the exact action inside ContractFacet.enter reaches
  // here. Neither the model-visible rendering nor its next arguments count.
  committed(edit: Edit, value: unknown) {
    const { a, access, grant } = this;
    const target = this.calls.get(edit.call.op)?.plan.units[0]?.target;
    requireEvidence(target && committed(value) && value.receipt.op === edit.call.op
      && value.receipt.index === 0 && value.receipt.attempt === a.origin.attempt
      && same(value.receipt.destinationRef, target) && same(value.receipt.changes, [target]), "unresolved");
    const { revision: r, attestation, affected } = value;
    requireEvidence(!("root" in a.origin) && r.artifact === grant.artifact && r.author === a.scope.principal
      && r.space === a.scope.path.space && same(r.scope, a.scope.path) && same(r.basis, a.basis)
      && same(r.definition, this.entry?.definition?.ref) && nonblank(r.rev) && r.parts.length <= a.limits.rows, "stale");
    const artifact = { space: r.space, kind: "artifact", id: r.artifact, rev: r.rev, digest: r.contentDigest };
    const changes = edit.changes ?? this.changes;
    const fields = r.parts.map(p => [p, changes.get(p.part!)?.sources]);
    const head = Array.from(this.heads.values()).find(h => digest([r.definition, fields, h]) === r.contentDigest);
    requireEvidence(head && r.parts.length === changes.size && r.parts.every(p => p.kind === "window-part"
      && p.id === head.id && nonblank(p.part) && changes.get(p.part)?.digest === p.digest), "stale");
    if (edit.changes) {
      requireEvidence(r.parent === this.content?.revision.rev && !attestation, "stale");
      this.changes.clear();
      for (const [name, change] of changes) this.changes.set(name, change);
      this.lock = undefined;
      this.check = undefined;
      this.content = { revision: r, window: { artifact, head, parts: r.parts }, role: access.role?.proof,
        chosen: { work: a.origin, use: grant.use, artifact, parts: r.parts.filter(p => p.part && /^b[0-9]{2}$/.test(p.part)),
          bindingRev: "" } };
    } else {
      requireEvidence(this.content && same(artifact, this.content.chosen.artifact), "stale");
      if (edit.action === "lock") {
        requireEvidence(attestation && attestation.op === edit.call.op && this.witness(attestation), "unresolved");
        this.lock = attestation.ref;
      }
    }
    if (edit.action === "bind") {
      const [row] = affected;
      requireEvidence(row && affected.length === 1 && row.state === "bound" && same(row.artifact, artifact)
        && same(row.work, a.origin) && same(row.basis, a.basis) && same(row.scope, a.scope.path)
        && same(row.use, this.resolution?.effective.uses[0]) && same(row.workflow, this.resolution?.source)
        && row.contractDigest === this.resolution?.digest && nonblank(row.rev) && this.content, "stale");
      this.revision = this.content.chosen.bindingRev = row.rev;
    }
    this.receipts.set(edit.call.op, structuredClone(target));
    this.writes.delete(digest(artifactCall(a, edit.action, [edit.input])));
  }

  // Harness settles local writes under the originating producer. It
  // independently checks the Pi operation, custody and stored receipt.
  settles(approval: ApprovalPlan) {
    const { call, plan } = approval;
    const [unit] = plan.units;
    const target = this.receipts.get(call.op);
    return !!target && !!unit && plan.units.length === 1 && unit.bindingRev === undefined
      && unit.local === undefined && Bun.deepEquals(unit.target, target, true) && Bun.deepEquals(this.calls.get(call.op), approval, true);
  }

  private edit(call: ProducerCall, args: Record<string, JsonValue>): Edit | undefined {
    const { content, a, grant, revision, resolution } = this;
    const { op, name } = call;
    const { basis, origin: work } = a;
    if (!grant.input || this.phase !== grant.phases[0] || !same(args.definition, this.entry?.definition?.ref) || args.artifact !== grant.artifact || !resolution) return;
    if (name === "artifact_create" ? content || "expectedRev" in args : !content || args.expectedRev !== content.revision.rev) return;
    const input = { ...args, basis, op };
    if (name === "artifact_bind") {
      const { digest, workflow, contractDigest, use, ...head } = args;
      const condition = resolution.effective.uses[0]?.when;
      if (!content || !condition || typeof condition.value !== "number" || content.chosen.bindingRev
        || !content.chosen.parts.length || content.chosen.parts.length > condition.value && !this.lock
        || !same(workflow, resolution.source) || use !== grant.use || args.bindingRev !== revision
        || contractDigest !== resolution.digest || digest !== content.chosen.artifact.digest) return;
      return { call, action: "bind" as const, input: { ...head, basis, op, selection: { state: "bound",
        artifact: content.chosen.artifact, use, workflow, contractDigest, work, basis } } };
    }
    if (name === "artifact_lock") {
      if (content?.chosen.bindingRev) return;
      if (this.lock || args.role !== grant.role || !same(args.parts, content?.revision.parts)) return;
      return { call, action: "lock" as const, input };
    }
    const action = name === "artifact_create" ? "create" : name === "artifact_revise" ? "revise" : "amend";
    // A new book for an already bound revision requires a fresh comparison.
    // This owner only authorizes changes before the first binding.
    if (content?.chosen.bindingRev || !grant.rights.includes(action)) return;
    if (action === "amend" ? !this.lock || !same(args.lock, this.lock) || args.relock
      || !this.references.some(r => r.kind === "reason" && same(r, args.reasonRef)) : !!this.lock) return;
    const known = (kind: string, ref: JsonValue | undefined) => this.references.some(r => r.kind === kind && same(r, ref));
    const changes = new Map(this.changes);
    if (!Array.isArray(args.parts) || !args.parts.length || args.parts.length > a.limits.rows) return;
    for (const part of args.parts) {
      const change = record(part);
      if (!change || !nonblank(change.key) || change.value === undefined || !Array.isArray(change.sources) || !change.sources.length) return;
      if (/^b[0-9]{2}$/.test(change.key)) {
        const beat = record(change.value);
        if (!beat || !Array.isArray(beat.people) || !beat.people.length
          || !beat.people.every(who => known("person", who)) || !known("place", beat.place) || !known("session", beat.teller)) return;
      }
      const sources: Ref[] = [];
      for (const item of change.sources) {
        const source = this.references.find(r => same(item, r));
        if (!source) return;
        sources.push(source);
      }
      changes.set(change.key, { digest: digest(change.value), sources });
    }
    return { action, call, changes, input: action === "create" ? { ...input, expectedRev: null } : input };
  }
}

function committed(v: unknown): v is Extract<ArtifactReply, { ok: true }> {
  return !!v && typeof v === "object" && "ok" in v && v.ok === true && "receipt" in v
    && !!v.receipt && typeof v.receipt === "object" && "state" in v.receipt && v.receipt.state === "committed"
    && "revision" in v && !!v.revision && typeof v.revision === "object"
    && "parts" in v.revision && Array.isArray(v.revision.parts) && "affected" in v && Array.isArray(v.affected);
}
