// Authenticate the journal while the original writer still holds the
// admission. Rechecking provenance must never issue an approval on replay.
import type { AgentRef, Fence, FenceDecision, Receipt, Ref, TrustedRunScope } from "rp-harness/contract";
import type { App } from "../app/app";
import type { Admission, Binding, Enrollment, Held } from "./authority";
import { checkDecision, type Entry } from "./evidence/journal";
import { encode, requireEvidence, same, sequence, type EvidenceHost } from "./evidence/scope";
import type { OriginalApproval } from "./retention-physical";
import type { Creator } from "./retention-creator";

type Closure = NonNullable<ReturnType<EvidenceHost["provenance"]>>;
type RecoveryProof = Pick<Admission, "checkpoint" | "run"> & Pick<Binding, "policy" | "empty"> & {
  checks: Binding["approval"]["checks"];
  closure: Closure;
};
export type OriginalLookup = ReturnType<typeof approvals>["lookup"];

type Seal = { intent: number; seq: number; agent: string; seal: string };
type Journal = { intent: number; seq: number; body: string; pin: string; result: string; owner: string; path: string };

export function approvals(app: App, owner: Creator) {
  const { db } = app, { scope: account, sign } = owner;
  const { user, principal, generation } = account;
  const budget = app.config.workers.readBytes;
  const known = db.query<Seal, [number, string, string, string, number]>(`
    SELECT intent,seq,CASE WHEN octet_length(agent)<=? THEN agent END AS agent,
      CASE WHEN octet_length(seal)=64 THEN seal END AS seal FROM retention_original
    WHERE user=? AND store=? AND op=? AND idx=?`);
  const journal = db.query<Journal, [string, number, string, number, number]>(`
    SELECT i.id AS intent,r.seq,i.body,f.pin,r.body AS result,i.owner,i.path
    FROM effect_receipt r JOIN effect_intent i ON i.id=r.intent AND i.user=r.user
    JOIN effect_fence f ON f.intent=i.id AND f.user=i.user
    WHERE r.user=? AND r.seq=? AND i.op=? AND i.idx=?
      AND octet_length(i.body)+octet_length(f.pin)+octet_length(r.body)+octet_length(i.owner)+octet_length(i.path)<=?`);
  const fence = db.query<{ decision: string | null }, [string, number, number]>(
    "SELECT decision FROM effect_fence WHERE user=? AND intent=? AND (decision IS NULL OR octet_length(decision)<=?)");
  const last = db.query<{ seq: number }, [string, number]>(
    "SELECT seq FROM effect_receipt WHERE user=? AND intent=? ORDER BY seq DESC LIMIT 1");
  const prior = db.query<{ seq: number }, [string, number, number]>(
    "SELECT seq FROM effect_receipt WHERE user=? AND intent=? AND seq<? ORDER BY seq DESC LIMIT 1");

  function inspect(store: string, op: string, index: number, row: Journal, agent: string) {
    const birth = owner.byStore(store);
    const data: Pick<Entry, "store" | "request" | "recipient" | "resources" | "release"> & { scope: TrustedRunScope } = JSON.parse(row.body);
    const scope = data.scope.chat === undefined ? { ...data.scope, chat: undefined } : data.scope;
    const { session, path, grant } = scope;
    const { intent } = data.request;
    requireEvidence(birth && data.store === store && scope.user === user && scope.host === account.host &&
      scope.generation === generation && scope.principal === principal && scope.chat === (birth.chat ?? undefined) &&
      path.attempt === birth.attempt && intent.origin.attempt === birth.attempt && intent.actor === principal &&
      intent.op === op && intent.index === index && same(intent.basis.scope, path) &&
      same(grant, { space: path.space, kind: "owner", id: sign([principal, session, store]), rev: generation,
        digest: sign([account, path, session, store]) }), "forbidden");
    const { recovery, destination, ...actor }: {
      agent?: AgentRef; root: string; recovery?: RecoveryProof; destination?: Ref;
    } = JSON.parse(agent);
    // The page principal signed the grant. A delegated runner remains
    // separately bound in actor and must match again on the recovery hold.
    const approval: OriginalApproval = { account, store, root: birth.session, scope, grant, intent, work: intent.origin,
      ...(actor.agent?.id === principal && { agent: actor.agent }) };
    const pin: Fence = JSON.parse(row.pin);
    return { approval, actor, request: data.request, bindingRev: pin.bindingRev, recipient: data.recipient,
      recovery, destination, pinned: pin.pinned, resources: data.resources, release: data.release, id: row.intent };
  }
  function signature(store: string, op: string, index: number, row: Journal, actor: string) {
    return sign(["original", account, store, op, index, row, actor]);
  }
  function verified(store: string, op: string, index: number, saved: Seal, recovering = false) {
    const row = journal.get(user, saved.seq, op, index, budget);
    requireEvidence(row && row.intent === saved.intent && saved.agent &&
      signature(store, op, index, row, saved.agent) === saved.seal, "unresolved");
    const result = inspect(store, op, index, row, saved.agent);
    if (recovering) {
      // A decision is published after its receipt and may carry a peer's
      // sequence. Never accept a substituted receipt inside the decision.
      const current = fence.get(user, row.intent, budget);
      requireEvidence(current, "unresolved");
      const { receipt }: { receipt: Receipt } = JSON.parse(row.result);
      if (current.decision === null) requireEvidence(receipt.state === "pending", "unresolved");
      else {
        const decision: FenceDecision = JSON.parse(current.decision);
        const pin: Fence = JSON.parse(row.pin);
        checkDecision(decision, pin);
        const expected = result.request.mode === "peer" ? receipt : { ...receipt, seq: sequence(row.seq) };
        requireEvidence(decision.state === "committed" && same(decision.receipt, expected) ||
          decision.state === "aborted" && (receipt.state === "refused" || receipt.state === "declined") &&
          decision.cause === (receipt.cause || receipt.state), "unresolved");
      }
    }
    return result;
  }
  function lookup(store: string, op: string, index: number) {
    if (!owner.current()) return;
    const saved = known.get(budget, user, store, op, index);
    if (saved && last.get(user, saved.intent)?.seq === saved.seq) return verified(store, op, index, saved, true);
  }
  function record(held: Admission | Enrollment, origin: Parameters<EvidenceHost["provenance"]>[2],
    closure: Closure, observe?: Held["destination"]) {
    if (origin.table !== "effect_receipt" || origin.value.mode !== "paired" && origin.value.mode !== "peer") return;
    const { scope, store, root, agent } = "request" in held ? held.request : held;
    const { op, index } = origin.value.intent;
    const seq = Number(origin.receipt.seq);
    // The signed journal already contains the request, grant, pins and
    // resources. Only retain the missing proof, never arguments or results.
    const recovery = "binding" in held && held.binding && same(held.binding.request, origin.value) ? {
      checkpoint: held.checkpoint, run: held.run, policy: held.binding.policy, empty: held.binding.empty,
      checks: held.binding.approval.checks, closure,
    } : undefined;
    // A committed paired decision needs independent attribution when Pi
    // asks for confirmation after restart. Observe the destination in this
    // write. Neither a result selected by the caller nor the receipt can
    // identify the destination on its own.
    const paired = origin.value.mode === "paired" && origin.receipt.state === "committed";
    const destination = paired && recovery ? observe?.(db, structuredClone(origin.value.intent)) : undefined;
    if (paired && recovery) requireEvidence(db.inTransaction && destination && destination.id === origin.value.intent.target &&
      destination.space === scope.path.space && (origin.receipt.destinationRef ? same(origin.receipt.destinationRef, destination)
        : [...origin.receipt.changes, ...origin.receipt.resultRefs].some(ref => same(ref, destination))), "unresolved");
    const actor = encode({ agent, root, recovery, destination });
    const row = journal.get(user, seq, op, index, budget);
    requireEvidence(db.inTransaction && row && owner.current() && Buffer.byteLength(actor) <= budget &&
      last.get(user, row.intent)?.seq === seq, "unresolved");
    const saved = known.get(budget, user, store, op, index);
    if (saved?.seq === seq) {
      const existing = verified(store, op, index, saved, true);
      requireEvidence(saved.agent === actor && same(existing.approval.scope, scope) && same(existing.request, origin.value), "unresolved");
      return;
    }
    const before = prior.get(user, row.intent, seq);
    requireEvidence(db.query("SELECT 1 FROM evidence_unplaced WHERE user=? AND source='effect_receipt' AND record=?")
      .get(user, seq), "unresolved");
    if (saved) {
      requireEvidence(saved.seq === before?.seq && saved.intent === row.intent &&
        saved.agent === encode({ agent, root, recovery }), "unresolved");
      verified(store, op, index, saved);
    } else {
      requireEvidence(!before && origin.receipt.state === "pending" &&
        ("request" in held || held.use.kind !== "recover"), "forbidden");
    }
    const { approval, request } = inspect(store, op, index, row, actor);
    const outcome: { receipt: Receipt } = JSON.parse(row.result);
    requireEvidence(same(request, origin.value) && same(scope, approval.scope) && same(held.origin, approval.work) &&
      same({ ...outcome.receipt, seq: sequence(seq) }, origin.receipt), "unresolved");
    db.run(`INSERT INTO retention_original VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(user,store,op,idx) DO UPDATE
      SET seq=excluded.seq,agent=excluded.agent,seal=excluded.seal`, [user, store, op, index, row.intent, seq, actor, signature(store, op, index, row, actor)]);
  }
  return { lookup, record };
}
