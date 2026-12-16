// A signed submission binds one independently selected desk operation.
// Keep arguments out of the authorization table. A readback needs both the
// original private comparison and the owner's current exact selection.
import type { Database } from "bun:sqlite";
import type { AuthorityLimits, Basis, WorkRef } from "rp-harness/contract";
import { isRecord } from "../../shared/json";
import { changeUnits } from "../../store/change-units";
import { deskMembers, deskTool } from "../desk-effects";
import type { EffectOutcome } from "../effects";
import { nonblank } from "../evidence/journal";
import { digest, encode, same, sequence } from "../evidence/scope";
import type { Turns } from "../lane";
import type { OriginalTalk, ReadBinding } from "./enrollment";
import { deskResolution, deskTarget, deskUnit } from "./producer";
import type { Admission, ApprovalPlan, CallProof, DeskGrant, ProducerCall, RunnerRequest, TalkReceipt, Unit } from "./types";

type Choice = Pick<DeskGrant, "operation" | "stamp" | "reality" | "approval"> & {
  version: string; basis: Basis; previous?: { key: TalkReceipt; seq: string };
};
export interface DeskIssuer {
  select(request: RunnerRequest, work: WorkRef, signal: AbortSignal): Promise<Choice | undefined>;
  current(db: Database, request: RunnerRequest, version: string): DeskGrant["operation"] | undefined;
}
export type DeskRecord = Omit<Choice, "operation" | "basis" | "previous"> & {
  name: string; operationDigest: string; previous?: DeskGrant["previous"];
};
export type DeskMemo = ReadBinding & { desk?: { proof: CallProof; unit: string; pin: string } };

export function selection(choice: Choice, request: RunnerRequest, turns: Turns, limits: AuthorityLimits,
  previous?: DeskGrant["previous"]): DeskRecord | undefined {
  const { operation, version, approval, reality, stamp, basis } = choice;
  const { name, args } = operation;
  const { user, chat, path } = request.scope;
  if (!chat || !deskTool(name) || ![version, stamp, reality, approval.bindingRev].every(nonblank)
    || !isRecord(args) || Object.hasOwn(args, "into") || (args.chat !== undefined && args.chat !== chat)
    || Buffer.byteLength(encode(args)) > limits.inputBytes || stamp !== turns.store.user(user).undoStamp(chat)
    || approval.release || !approval.resources.includes(chat) || !approval.pinned.length
    || !approval.pinned.every(ref => ref.space === path.space) || !approval.checks.length
    || approval.checks.length + approval.resources.length + approval.pinned.length > limits.scan
    || !same(path, basis.scope) || basis.reads.length || basis.sources.length || !basis.contracts.length
    || basis.contracts.length > limits.scan || !basis.contracts.every(r => r.space === path.space)
    || (name === "gm_edit_undo" ? !previous || previous.receipt.undoGroup !== args.edit : !!choice.previous)) return;
  return { name, version, approval, reality, stamp, operationDigest: digest(operation), previous };
}

export function deskPlan(original: OriginalTalk, call: ProducerCall, operation: DeskGrant["operation"]): ApprovalPlan | undefined {
  const { desk, policy, checkpoint, request: { scope } } = original;
  if (!desk || !scope.chat || desk.name !== operation.name || desk.operationDigest !== digest(operation)
    || !nonblank(call.op) || !nonblank(call.invocation)) return;
  const { op, invocation, name } = call;
  if (!same(call, { name: desk.name, args: operation.args, tier: "write", from: "host", actions: [desk.name], op, invocation })) return;
  const { stamp, reality, previous, approval } = desk;
  const selected = { chat: scope.chat, stamp, reality, previous, operation, policy, checkpoint };
  const target = deskTarget(scope.path.space, call, selected);
  const grant = { ...selected, approval: { ...approval, pinned: [...approval.pinned, policy, target] } };
  return { call, desk: grant, plan: { approvals: [policy], units: [
    { action: name, kind: name, target, bindingRev: approval.bindingRev, local: false, resolved: deskResolution(grant) },
  ] } };
}

export function restoreDesk(original: OriginalTalk, memo: DeskMemo, operation: DeskGrant["operation"], registry: Admission["registry"]) {
  const { request, basis, origin, record, policy, submission } = original;
  const { scope, agent, store, root, run } = request;
  const { op, invocation, authorization, checkpoint, desk } = memo;
  const approved = deskPlan(original, { ...operation, op, invocation, tier: "write", from: "host", actions: [operation.name] }, operation);
  if (!approved || !desk) return;
  const enrollment = { request, basis, checkpoint: original.checkpoint, origin, submission, authorization,
    record: { ...record, proofs: [...record.proofs ?? [], policy] } };
  const unit = deskUnit({ scope, root, store, agent, actor: agent.id, checkpoint, origin, enrollment, registry, basis,
    producer: { store, run, submission, checkpoint, attempt: origin.attempt },
    use: { kind: "evidence", action: "record", target: { space: scope.path.space, id: scope.session,
      kind: "talk", rev: run, digest: request.inputDigest } } }, approved, desk.proof);
  if (digest(unit) === desk.unit) return unit;
}

// Resolve the retained intent through its unique owner index. Validate the
// latest version, each actual change and its original Talk link. A pending
// reservation cannot satisfy this check, even if its pin is still held.
export function deskDestination(db: Database, turns: Turns, original: OriginalTalk, memo: DeskMemo, unit: Unit,
  limits: AuthorityLimits, settled: boolean) {
  const { scope, agent, store } = original.request;
  const { user, chat, session, path, principal } = scope;
  const target = unit.desk?.approved.plan.units[0]?.target;
  if (!chat || !memo.desk || !target || !original.desk
    || db.query("SELECT 1 FROM own_job WHERE user=? AND session=?").get(user, session)) return;
  const owner = digest([digest([scope.host, user, chat, path.space]), principal]);
  const location = digest([owner, path.branch, path.reality ?? null, path.epoch]);
  const row = db.query<{ id: number; body: string; pin: string; seq: number; outcome: string; decision: string | null; settled: number },
    [string, string, string, string, number]>(`SELECT i.id,i.body,f.pin,r.seq,r.body AS outcome,f.decision,f.settled
    FROM effect_intent i JOIN effect_fence f ON f.user=i.user AND f.intent=i.id AND f.peer=1
    JOIN effect_receipt r ON r.user=i.user AND r.intent=i.id AND r.seq=(
      SELECT max(seq) FROM effect_receipt WHERE user=i.user AND intent=i.id)
    WHERE i.user=? AND i.owner=? AND i.op=? AND i.idx=0 AND i.path=? AND
      octet_length(i.body)+octet_length(f.pin)+octet_length(r.body)+coalesce(octet_length(f.decision),0)<=?`
  ).get(user, owner, memo.op, location, limits.bytes);
  if (!row || settled && !row.settled) return;
  const saved = JSON.parse(row.body);
  const pin = JSON.parse(row.pin);
  if (!same(saved.request, unit.request) || !same(saved.scope, scope) || saved.recipient !== agent.id
    || saved.store !== store || saved.path !== location || digest(pin) !== memo.desk.pin || saved.release
    || !same(saved.resources, [...new Set([...unit.approval.resources, digest(["target", target.id])])].sort())) return;
  const outcome: EffectOutcome = JSON.parse(row.outcome);
  const { receipt, original: source } = outcome;
  receipt.seq = sequence(row.seq);
  if (receipt.state !== "committed" || receipt.op !== memo.op || receipt.index !== 0 || receipt.attempt !== original.origin.attempt
    || !same(receipt.destinationRef, target) || !same(receipt.changes, [target]) || receipt.prior[0]?.rev !== target.rev
    || (settled || row.decision) && (!row.decision || !same(JSON.parse(row.decision), { state: "committed", fence: pin.id, receipt }))
    || !isRecord(source) || source.chat !== chat) return;
  const undo = original.desk.previous;
  const who = undo ? source.attribution : source;
  if (!undo && (source.from !== chat || source.reality !== original.desk.reality)) return;
  if (!isRecord(who) || who.session !== session || who.tool !== original.desk.name || who.invocation !== memo.invocation
    || who.job !== null || who.parent !== null || !nonblank(who.call)) return;
  const refs = deskMembers(outcome);
  if (!refs.length || refs.length > limits.rows) return;
  const ids = refs.map(r => Number(r.id));
  if (new Set(ids).size !== ids.length) return;
  const { units, deferred } = changeUnits(db, user, ids, { bytes: limits.bytes, members: limits.rows });
  if (deferred.size || ids.some(id => !units.has(id) || units.get(id)?.issue || units.get(id)?.undone)) return;
  if (undo) {
    if (source.group !== undo.receipt.undoGroup || !db.query("SELECT 1 FROM effect_reversal WHERE user=? AND path=? AND unit=? AND intent=?")
      .get(user, location, source.group, row.id)) return;
  } else if (!receipt.undoGroup || !same(units.get(ids[0]!)?.members, ids) ||
    !db.query("SELECT 1 FROM effect_member WHERE user=? AND path=? AND intent=? AND unit=?").get(user, location, row.id, receipt.undoGroup)) return;
  const changes = turns.store.user(user).checkedMembers(ids);
  if (!changes || changes.length !== ids.length || !changes.every((c, i) => c.chat === chat && c.applied && !c.turn && c.job === null
    && c.reality === original.desk?.reality && (undo || isRecord(c.cite) && c.cite.tap === receipt.undoGroup)
    && same(refs[i], { space: path.space, kind: "change", id: String(c.id), rev: String(c.ord), digest: digest(c) }))) return;
  const links = db.query<{ id: number; bytes: number; ok: number }, [string, string, string, string, string, string, string, number]>(`
    SELECT l.change AS id, octet_length(talk)+octet_length(tool)+octet_length(call)+octet_length(invocation)+octet_length(target) AS bytes,
      talk=? AND tool=? AND call=? AND invocation=? AND target=? AS ok
    FROM json_each(?) AS selected CROSS JOIN talk_change AS l INDEXED BY talk_change_origin
    WHERE l.user=? AND l.change=selected.value LIMIT ?`
  ).all(session, original.desk.name, who.call, memo.invocation, chat, JSON.stringify(ids), user, ids.length + 1);
  if (links.length === ids.length && new Set(links.map(l => l.id)).size === ids.length && links.every(l => l.ok)
    && links.reduce((sum, l) => sum + l.bytes, 0) <= limits.bytes) return { target, previous: { request: unit.request, receipt } };
}
