// §5.recovery and §5.contracts. Existing domain writers enter the same transaction
// that records their links, typed result, originals, disposition and publication.
import type { Database } from "bun:sqlite";
import type { JsonValue } from "rp-harness/contracts";
import type { EffectIntent, Receipt, Ref } from "../app/host-contracts";
import { Participants } from "./evidence/fences";
import type { ChangeSet, Command, EffectOutcome, Entry, Request } from "./evidence/journal";
import { digest, EvidenceError, ReadBudget, requireEvidence, same } from "./evidence/scope";

export type { ChangeSet, Command, EffectOutcome, EffectPolicy } from "./evidence/journal";
export { EvidenceError } from "./evidence/scope";

export function effectIntent(fields: Omit<EffectIntent, "argsDigest">, canonical: JsonValue): EffectIntent {
  return { ...fields, argsDigest: digest(canonical) };
}

export function reversalArgs(group: string, versions: readonly Receipt[]): JsonValue {
  return JSON.parse(JSON.stringify({ group, versions }));
}

export type Writer = (db: Database, args: JsonValue, intentId: number) => ChangeSet;
export interface UndoMember extends EffectOutcome {
  intent: EffectIntent;
}
type Observation = {
  state: "uncertain" | "committed" | "placed" | "declined" | "superseded" | "applied";
  destinationRef?: Ref; cause?: string; result?: JsonValue; resultRefs?: Ref[];
};

function identity(command: Command): Request {
  const { intent, action, mode, args } = command;
  requireEvidence(["local", "paired", "external"].includes(mode) && args !== undefined && digest(args) === intent.argsDigest, "conflict");
  return { intent, action, mode };
}

export class EffectService extends Participants {
  receipt(op: string, index: number): EffectOutcome | undefined {
    this.evidence.check("read");
    const entry = this.entry({ op, index });
    return entry && this.disclose(entry);
  }

  private match(request: Request): Entry {
    const entry = this.original(request.intent);
    requireEvidence(entry && same(entry.request, request), "conflict");
    return entry;
  }

  private fresh(entry: Entry): void {
    requireEvidence(same(entry.scope, this.evidence.scope), "stale");
    const approval = this.assess(entry.request, entry.id);
    requireEvidence(approval.bindingRev === entry.pin.bindingRev && approval.checks.every(c => c.status === "satisfied")
      && same(approval.pinned, entry.pin.pinned) && same(approval.resources, entry.resources), "stale");
  }

  // Only the first reservation authorizes dispatch. A later caller can observe or
  // explicitly recover a pending key, never treat a lookup as a second authorization.
  async reserveIntent(input: Command, signal?: AbortSignal): Promise<{ reserved: boolean; outcome: EffectOutcome }> {
    this.evidence.bounded(input);
    const command = structuredClone(input);
    const request = identity(command);
    const e = this.evidence;
    const entry = await e.host.writes.run(() => {
      e.check("read");
      const old = this.original(request.intent);
      if (old) {
        requireEvidence(same(old.request, request), "conflict");
        return;
      }
      e.check("write", e.scope, signal);
      requireEvidence(!this.refused(request), "conflict");
      const approval = this.assess(request);
      requireEvidence(approval.checks.every(c => c.status === "satisfied"), "unresolved");
      return this.insert(request, approval);
    });
    if (entry && request.mode === "paired") await this.acquire(entry);
    const now = this.match(request);
    if (now.outcome.receipt.state === "pending" && entry) {
      e.check("write", e.scope, signal);
      if (request.mode === "paired") requireEvidence(now.peer, "unresolved");
    }
    return { reserved: !!entry && now.outcome.receipt.state === "pending", outcome: this.disclose(now) };
  }

  private save(entry: Entry, change: ChangeSet): EffectOutcome {
    const { unit, state, changes, prior, resultRefs, destinationRef, cause, result, original } = change;
    const { op, index, origin } = entry.request.intent;
    const e = this.evidence;
    requireEvidence(["staged", "applied", "committed", "refused", "declined"].includes(state)
      && original !== undefined && result !== undefined && Array.isArray(changes) && Array.isArray(prior) && Array.isArray(resultRefs));
    if (unit) {
      requireEvidence(unit.group && Number.isSafeInteger(unit.ord) && unit.ord >= 0);
      requireEvidence(!this.db.query("SELECT 1 FROM effect_reversal WHERE user=? AND path=? AND unit=?")
        .get(this.user, e.path, unit.group), "changed_since");
      this.db.run("INSERT INTO effect_member VALUES(?,?,?,?,?)", [this.user, e.path, unit.group, entry.id, unit.ord]);
    }
    const receipt: Receipt = { op, index, attempt: origin.attempt, state, changes, prior, resultRefs,
      destinationRef, cause, undoGroup: unit?.group, seq: "0" };
    const outcome = this.record(entry, { receipt, result, original });
    if (entry.peer) {
      if (state === "declined" || state === "refused") {
        this.decide(entry, { state: "aborted", fence: entry.pin.id, cause: cause || state });
      } else {
        requireEvidence(state === "committed" && this.attributed(entry, outcome.receipt), "conflict");
        this.decide(entry, { state: "committed", fence: entry.pin.id, receipt: { ...outcome.receipt, state: "committed" } });
      }
    } else this.settle(entry);
    return outcome;
  }

  async commitEffect(input: Command, writer: Writer, signal?: AbortSignal): Promise<EffectOutcome> {
    this.evidence.bounded(input);
    const command = structuredClone(input);
    const request = identity(command);
    const e = this.evidence;
    const entry = await e.host.writes.run(db => {
      e.check("read");
      const current = this.match(request);
      if (current.outcome.receipt.state !== "pending") return current;
      e.write(db, signal);
      requireEvidence(request.mode === "local" || (request.mode === "paired" && current.peer), "unresolved");
      this.fresh(current);
      db.run("SAVEPOINT effect_body");
      const change = writer(db, structuredClone(command.args), current.id);
      if (change.state === "declined" || change.state === "refused") {
        db.run("ROLLBACK TO effect_body");
        requireEvidence(!change.unit && !change.changes.length && !change.prior.length
          && !change.destinationRef && !change.resultRefs.length);
      }
      db.run("RELEASE effect_body");
      signal?.throwIfAborted();
      this.save(current, change);
      return current;
    });
    // A lost acknowledgement cannot change the outcome. The separate recover method
    // also allows a close or restart to finish this exchange without replaying a writer.
    if (entry.peer && !entry.settled) {
      try {
        await this.recover(request.intent.op, request.intent.index);
      } catch {
        // The durable decision and pins remain. A recovery scan can still find them.
      }
    }
    return this.disclose(this.match(request));
  }

  // Private restart path. The adapter checks the original conditional operation
  // using the stored identity. This grants neither dispatch nor result access.
  recoverExternal(op: string, index: number, observe: (db: Database, request: Request, prior: Receipt) =>
    (Observation & { state: "committed" | "declined" }) | undefined): Promise<void> {
    return this.evidence.host.writes.run(db => {
      this.evidence.check("recover");
      const entry = this.original({ op, index });
      requireEvidence(entry && entry.request.mode === "external", "conflict");
      if (entry.settled) return;
      const prior = entry.outcome.receipt;
      requireEvidence(prior.state === "pending" || prior.state === "uncertain", "conflict");
      const observed = observe(db, structuredClone(entry.request), structuredClone(prior));
      requireEvidence(observed && (observed.state === "committed" || observed.state === "declined"), "unresolved");
      this.place(entry, observed);
    });
  }

  private place(entry: Entry, observed: Observation): void {
    const old = entry.outcome.receipt;
    const receipt = { ...old, state: observed.state, cause: observed.cause, resultRefs: observed.resultRefs ?? old.resultRefs,
      destinationRef: observed.destinationRef ?? old.destinationRef };
    if (observed.state !== "uncertain") {
      requireEvidence(this.attributed(entry, receipt), "unresolved");
      this.settle(entry);
    }
    this.record(entry, { ...entry.outcome, result: observed.result === undefined ? entry.outcome.result : observed.result, receipt });
  }

  // A trusted conditional destination lookup, never a second dispatch. A new receipt
  // can also place or decline a staged result. Require the exact last receipt version.
  async reconcileEffect(input: Command, expected: Receipt, observation: Observation, signal?: AbortSignal): Promise<EffectOutcome> {
    this.evidence.bounded(input);
    this.evidence.bounded([expected, observation]);
    const request = identity(structuredClone(input));
    const prior = structuredClone(expected);
    const observed = structuredClone(observation);
    return this.evidence.host.writes.run(db => {
      this.evidence.write(db, signal);
      const entry = this.match(request);
      requireEvidence(request.mode !== "peer", "conflict");
      const old = entry.outcome.receipt;
      requireEvidence(same(old, prior), "changed_since");
      const state = observed.state;
      const external = request.mode === "external" && (old.state === "pending" || old.state === "uncertain");
      const allowed = external ? ["uncertain", "committed", "declined"]
        : old.state === "staged" ? ["applied", "declined", "superseded"]
        : ["applied", "committed"].includes(old.state) ? ["placed", "superseded"]
        : old.state === "placed" ? ["superseded"] : [];
      requireEvidence(allowed.includes(state) && (external || entry.settled), "conflict");
      if (external) this.fresh(entry);
      else {
        const approval = this.policy.approve(db, this.evidence.scope, entry.request);
        requireEvidence(approval && approval.checks.every(c => c.status === "satisfied"), "forbidden");
        this.evidence.guard(db, entry.resources);
      }
      this.place(entry, observed);
      return this.disclose(entry);
    });
  }

  protected reversal(command: Command, group: string, versions: Receipt[]): boolean {
    return same(command.args, reversalArgs(group, versions));
  }

  // Bind the ordered unit and each member version into the Undo operation's digest.
  // A domain conflict must roll back all earlier inverse writes.
  undoGroup(command: Command, group: string, versions: Receipt[], reverse: (
    db: Database, members: readonly UndoMember[], own: number
  ) => ChangeSet | "changed_since" | "absent_reverse" | "remainder", signal?: AbortSignal): Promise<EffectOutcome> {
    this.evidence.bounded(versions, versions.length);
    const expected = structuredClone(versions);
    requireEvidence(this.reversal(command, group, expected) && command.intent.target === group, "conflict");
    return this.commitEffect(command, (db, _, own) => {
      const e = this.evidence;
      const budget = new ReadBudget(e.host);
      const rows = db.query<{ intent: number }, [string, string, string, number]>(`
        SELECT m.intent FROM effect_member m
        WHERE m.user=? AND m.path=? AND m.unit=? ORDER BY m.ord DESC LIMIT ?`
      ).all(this.user, e.path, group, e.host.rows + 1);
      requireEvidence(rows.length, "absent_reverse");
      requireEvidence(rows.length <= e.host.rows, "remainder");
      requireEvidence(rows.length === expected.length, "changed_since");
      const entries = rows.map(({ intent }, index) => {
        const member = this.entry(expected[index], budget);
        requireEvidence(member?.id === intent && member.settled && same(this.disclose(member).receipt, expected[index]), "changed_since");
        e.guard(db, member.resources, own);
        const receipt = member.outcome.receipt;
        requireEvidence(["committed", "applied", "placed"].includes(receipt.state) && receipt.prior.length, "absent_reverse");
        return member;
      });
      const change = reverse(db, entries.map(m => structuredClone({ ...m.outcome, intent: m.request.intent })), own);
      if (typeof change === "string") throw new EvidenceError(change);
      requireEvidence(change.state === "committed" && change.changes.length, "remainder");
      db.run("INSERT INTO effect_reversal VALUES(?,?,?,?)", [this.user, e.path, group, own]);
      for (const member of entries) {
        this.record(member, { ...member.outcome, receipt: { ...member.outcome.receipt, state: "reversed" } });
      }
      return change;
    }, signal);
  }
}
