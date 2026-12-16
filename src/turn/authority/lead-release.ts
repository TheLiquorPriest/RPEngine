// §5.contracts. The host retains the approved bytes and destination
// independently. Only a committed release on the exact cut can place them.
import { createHash } from "node:crypto";
import type { AcceptedPart, Check, Ref, ReplyReleaseCandidate, ReplyRequest } from "rp-harness/contract";
import { digest, same } from "../evidence/scope";
import type { Admission, Unit } from "./types";

export function automatic(a: Admission, request: ReplyRequest, candidate?: ReplyReleaseCandidate): candidate is ReplyReleaseCandidate {
  const lead = a.enrollment?.record.lead?.standing ?? a.enrollment?.record.lead;
  const form = a.leadAccess?.output?.form;
  return !!candidate && !!lead && (form === "tags" || form === "message") && request.action === "release" && request.order === 0
    && typeof candidate.sha256 === "string" && /^[a-f0-9]{64}$/.test(candidate.sha256) && !("file" in candidate) && !("writer" in candidate)
    && same(candidate, { form, final: true, names: [], sha256: candidate.sha256, lead: lead.conversation })
    && request.digest === digest([form, true, [], candidate.sha256, lead.conversation, null, null]);
}

export function releaseUnit(a: Admission, request: ReplyRequest, bindingRev: string, revision: string, candidate: ReplyReleaseCandidate, check?: Check): Unit | undefined {
  if (!automatic(a, request, candidate)) return;
  const hash = candidate.sha256;
  const { agent, run, origin, scope, basis, leadAccess, enrollment } = a;
  const lead = enrollment?.record.lead?.standing ?? enrollment?.record.lead;
  const output = leadAccess?.output;
  const head = request.expected;
  if (!lead || !output || !leadAccess || !agent || !run || "root" in origin || !head
    || head.space !== scope.path.space || head.kind !== "window" || head.id !== leadAccess.draft.target.id
    || head.rev !== revision || head.part || !same(request, { action: "release", order: 0, by: agent, run, expected: head,
      digest: digest([output.form, true, [], hash, lead.conversation, null, null]) })) return;
  const { key, incarnation, conversation } = lead;
  const permit = { op: output.op, sources: output.sources, release: {
    bindingRev, windows: a.beats && leadAccess.output?.window ? ["reply", leadAccess.output.window] : ["reply"], lead: key, sessions: [{ key, incarnation, conversation }],
  } };
  const part: Ref = { space: head.space, kind: "reply-part", id: digest([scope.path, scope.generation, head.id, 0]),
    rev: digest([request, permit]), digest: hash };
  const action = "reply.release";
  const intent = { op: output.op, index: 0, actor: scope.principal, origin, basis, kind: action,
    target: part.id, argsDigest: digest([part, 0]) };
  const { policy } = leadAccess;
  const { empty, workflow } = output.binding;
  const beats = a.beats;
  if (check) {
    if (check.status !== "satisfied" || check.missing.length || check.action !== action
      || check.bindingRev !== bindingRev || !same(check.work, origin) || !same(check.source, workflow)) return;
    return { request: { mode: "peer", action, intent }, policy, beats,
      approval: { checks: [check], bindingRev, resources: [part.id], pinned: [policy, workflow], release: { part, order: 0 } } };
  }
  return { request: { mode: "peer", action, intent }, policy, beats, empty,
    approval: { checks: [], bindingRev, resources: [part.id], pinned: [policy, empty], release: { part, order: 0 } } };
}

export function matchesRelease(a: Admission, unit: Unit, accepted: AcceptedPart, text: string) {
  const { intent, action } = unit.request;
  const { bindingRev, release } = unit.approval;
  const { scope, run, origin } = a;
  if (!release || "root" in origin || !text.isWellFormed()) return false;
  const { part } = release;
  const fence = digest([scope, intent, action, bindingRev]);
  return createHash("sha256").update(text).digest("hex") === part.digest &&
    same(accepted, { scope: scope.path, generation: scope.generation, work: origin, run, part, order: 0,
      decision: { state: "committed", fence, receipt: { state: "committed", op: intent.op, index: 0, attempt: origin.attempt,
        seq: "1", prior: [], changes: [part], resultRefs: [part] } } });
}
