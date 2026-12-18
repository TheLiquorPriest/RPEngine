// §5.recovery and §5.contracts. Existing domain writers enter the same transaction
// that records their links, typed result, originals, disposition and publication.
import type { PgQueryable, PgTx } from "../app";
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

export type Writer = (db: PgTx, args: JsonValue, intentId: number) => Promise<ChangeSet> | ChangeSet;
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
  async receipt(op: string, index: number): Promise<EffectOutcome | undefined> {
    await this.evidence.check("read");
    const entry = await this.entry({ op, index });
    return entry && (await this.disclose(entry));
  }

  private async match(request: Request, db: PgQueryable = this.db): Promise<Entry> {
    const entry = await this.original(request.intent, db);
    requireEvidence(entry && same(entry.request, request), "conflict");
    return entry;
  }

  private async fresh(db: PgTx, entry: Entry): Promise<void> {
    requireEvidence(same(entry.scope, this.evidence.scope), "stale");
    const approval = await this.assess(db, entry.request, entry.id);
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
    const lockKey = `evidence:${this.user}:${e.path}`;
    const entry = await e.host.writes.run(async (db) => {
      await e.check("read", e.scope, undefined, undefined, db);
      const old = await this.original(request.intent, db);
      if (old) {
        requireEvidence(same(old.request, request), "conflict");
        return;
      }
      await e.check("write", e.scope, signal, undefined, db);
      requireEvidence(!(await this.refused(request, db)), "conflict");
      const approval = await this.assess(db, request);
      requireEvidence(approval.checks.every(c => c.status === "satisfied"), "unresolved");
      return await this.insert(db, request, approval);
    }, "effect reserve", undefined, lockKey);
    if (entry && request.mode === "paired") await this.acquire(entry);
    const now = await this.match(request);
    if (now.outcome.receipt.state === "pending" && entry) {
      await e.check("write", e.scope, signal);
      if (request.mode === "paired") requireEvidence(now.peer, "unresolved");
    }
    return { reserved: !!entry && now.outcome.receipt.state === "pending", outcome: await this.disclose(now) };
  }

  private async save(db: PgTx, entry: Entry, change: ChangeSet): Promise<EffectOutcome> {
    const { unit, state, changes, prior, resultRefs, destinationRef, cause, result, original } = change;
    const { op, index, origin } = entry.request.intent;
    const e = this.evidence;
    requireEvidence(["staged", "applied", "committed", "refused", "declined"].includes(state)
      && original !== undefined && result !== undefined && Array.isArray(changes) && Array.isArray(prior) && Array.isArray(resultRefs));
    if (unit) {
      requireEvidence(unit.group && Number.isSafeInteger(unit.ord) && unit.ord >= 0);
      requireEvidence(
        !(await db.get('SELECT 1 FROM effect_reversal WHERE "user" = $1 AND path = $2 AND unit = $3', [this.user, e.path, unit.group])),
        "changed_since",
      );
      await db.run(
        'INSERT INTO effect_member ("user", path, unit, intent, ord) VALUES ($1, $2, $3, $4, $5)',
        [this.user, e.path, unit.group, entry.id, unit.ord],
      );
    }
    const receipt: Receipt = { op, index, attempt: origin.attempt, state, changes, prior, resultRefs,
      destinationRef, cause, undoGroup: unit?.group, seq: "0" };
    const outcome = await this.record(db, entry, { receipt, result, original });
    if (entry.peer) {
      if (state === "declined" || state === "refused") {
        await this.decide(db, entry, { state: "aborted", fence: entry.pin.id, cause: cause || state });
      } else {
        requireEvidence(state === "committed" && (await this.attributed(entry, outcome.receipt, db)), "conflict");
        await this.decide(db, entry, { state: "committed", fence: entry.pin.id, receipt: { ...outcome.receipt, state: "committed" } });
      }
    } else await this.settle(db, entry);
    return outcome;
  }

  async commitEffect(input: Command, writer: Writer, signal?: AbortSignal): Promise<EffectOutcome> {
    this.evidence.bounded(input);
    const command = structuredClone(input);
    const request = identity(command);
    const e = this.evidence;
    const lockKey = `evidence:${this.user}:${e.path}`;
    const entry = await e.host.writes.run(async (db) => {
      await e.check("read", e.scope, undefined, undefined, db);
      const current = await this.match(request, db);
      if (current.outcome.receipt.state !== "pending") return current;
      await e.write(db, signal);
      requireEvidence(request.mode === "local" || (request.mode === "paired" && current.peer), "unresolved");
      await this.fresh(db, current);
      await db.exec("SAVEPOINT effect_body");
      const change = await writer(db, structuredClone(command.args), current.id);
      if (change.state === "declined" || change.state === "refused") {
        await db.exec("ROLLBACK TO SAVEPOINT effect_body");
        requireEvidence(!change.unit && !change.changes.length && !change.prior.length
          && !change.destinationRef && !change.resultRefs.length);
      }
      await db.exec("RELEASE SAVEPOINT effect_body");
      signal?.throwIfAborted();
      await this.save(db, current, change);
      return current;
    }, "effect commit", undefined, lockKey);
    // A lost acknowledgement cannot change the outcome. The separate recover method
    // also allows a close or restart to finish this exchange without replaying a writer.
    if (entry.peer && !entry.settled) {
      try {
        await this.recover(request.intent.op, request.intent.index);
      } catch {
        // The durable decision and pins remain. A recovery scan can still find them.
      }
    }
    return await this.disclose(await this.match(request));
  }

  // Private restart path. The adapter checks the original conditional operation
  // using the stored identity. This grants neither dispatch nor result access.
  recoverExternal(op: string, index: number, observe: (db: PgTx, request: Request, prior: Receipt) =>
    (Observation & { state: "committed" | "declined" }) | undefined | Promise<(Observation & { state: "committed" | "declined" }) | undefined>): Promise<void> {
    return this.evidence.host.writes.run(async (db) => {
      await this.evidence.check("recover", this.evidence.scope, undefined, undefined, db);
      const entry = await this.original({ op, index }, db);
      requireEvidence(entry && entry.request.mode === "external", "conflict");
      if (entry.settled) return;
      const prior = entry.outcome.receipt;
      requireEvidence(prior.state === "pending" || prior.state === "uncertain", "conflict");
      const observed = await observe(db, structuredClone(entry.request), structuredClone(prior));
      requireEvidence(observed && (observed.state === "committed" || observed.state === "declined"), "unresolved");
      await this.place(db, entry, observed);
    }, "effect recover", undefined, `evidence:${this.user}:${this.evidence.path}`);
  }

  private async place(db: PgTx, entry: Entry, observed: Observation): Promise<void> {
    const old = entry.outcome.receipt;
    const receipt = { ...old, state: observed.state, cause: observed.cause, resultRefs: observed.resultRefs ?? old.resultRefs,
      destinationRef: observed.destinationRef ?? old.destinationRef };
    if (observed.state !== "uncertain") {
      requireEvidence(await this.attributed(entry, receipt, db), "unresolved");
      await this.settle(db, entry);
    }
    await this.record(db, entry, { ...entry.outcome, result: observed.result === undefined ? entry.outcome.result : observed.result, receipt });
  }

  // A trusted conditional destination lookup, never a second dispatch. A new receipt
  // can also place or decline a staged result. Require the exact last receipt version.
  async reconcileEffect(input: Command, expected: Receipt, observation: Observation, signal?: AbortSignal): Promise<EffectOutcome> {
    this.evidence.bounded(input);
    this.evidence.bounded([expected, observation]);
    const request = identity(structuredClone(input));
    const prior = structuredClone(expected);
    const observed = structuredClone(observation);
    return await this.evidence.host.writes.run(async (db) => {
      await this.evidence.write(db, signal);
      const entry = await this.match(request, db);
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
      if (external) await this.fresh(db, entry);
      else {
        const approval = await this.policy.approve(db, this.evidence.scope, entry.request);
        requireEvidence(approval && approval.checks.every(c => c.status === "satisfied"), "forbidden");
        await this.evidence.guard(db, entry.resources);
      }
      await this.place(db, entry, observed);
      return await this.disclose(entry, db);
    }, "effect reconcile", undefined, `evidence:${this.user}:${this.evidence.path}`);
  }

  protected reversal(command: Command, group: string, versions: Receipt[]): boolean {
    return same(command.args, reversalArgs(group, versions));
  }

  // Bind the ordered unit and each member version into the Undo operation's digest.
  // A domain conflict must roll back all earlier inverse writes.
  undoGroup(command: Command, group: string, versions: Receipt[], reverse: (
    db: PgTx, members: readonly UndoMember[], own: number
  ) => (ChangeSet | "changed_since" | "absent_reverse" | "remainder") | Promise<ChangeSet | "changed_since" | "absent_reverse" | "remainder">, signal?: AbortSignal): Promise<EffectOutcome> {
    this.evidence.bounded(versions, versions.length);
    const expected = structuredClone(versions);
    requireEvidence(this.reversal(command, group, expected) && command.intent.target === group, "conflict");
    return this.commitEffect(command, async (db, _, own) => {
      const e = this.evidence;
      const budget = new ReadBudget(e.host);
      const rows = await db.all<{ intent: number }>(`
        SELECT m.intent FROM effect_member m
        WHERE m."user" = $1 AND m.path = $2 AND m.unit = $3 ORDER BY m.ord DESC LIMIT $4`,
      [this.user, e.path, group, e.host.rows + 1]);
      requireEvidence(rows.length, "absent_reverse");
      requireEvidence(rows.length <= e.host.rows, "remainder");
      requireEvidence(rows.length === expected.length, "changed_since");
      const entries: Entry[] = [];
      for (let index = 0; index < rows.length; index++) {
        const member = await this.entry(expected[index], budget, db);
        requireEvidence(member?.id === rows[index]!.intent && member.settled && same((await this.disclose(member, db)).receipt, expected[index]), "changed_since");
        await e.guard(db, member.resources, own);
        const receipt = member.outcome.receipt;
        requireEvidence(["committed", "applied", "placed"].includes(receipt.state) && receipt.prior.length, "absent_reverse");
        entries.push(member);
      }
      const change = await reverse(db, entries.map(m => structuredClone({ ...m.outcome, intent: m.request.intent })), own);
      if (typeof change === "string") throw new EvidenceError(change);
      requireEvidence(change.state === "committed" && change.changes.length, "remainder");
      await db.run('INSERT INTO effect_reversal ("user", path, unit, intent) VALUES ($1, $2, $3, $4)', [this.user, e.path, group, own]);
      for (const member of entries) {
        await this.record(db, member, { ...member.outcome, receipt: { ...member.outcome.receipt, state: "reversed" } });
      }
      return change;
    }, signal);
  }
}
