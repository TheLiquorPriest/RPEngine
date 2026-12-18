// §5.recovery. The operation key belongs to the authenticated principal across path
// changes. Each receipt version produces exactly one host outbox record in that write.
import type { PgDb, PgQueryable, PgTx } from "../../app";
import type {
  Check, ContractsPort, EffectIntent, EventAck, Fence, FenceDecision, JsonValue, Receipt, Ref, TrustedScope, WorkEvent,
} from "../../app/host-contracts";
import type { EvidenceService } from "../evidence";
import { digest, encode, ReadBudget, requireEvidence, same, sequence, slot, validSequence } from "./scope";

export interface Command {
  intent: EffectIntent;
  action: string;
  mode: "local" | "paired" | "external";
  args: JsonValue;
}

export interface EffectOutcome {
  receipt: Receipt;
  result: JsonValue;
  original: JsonValue;
}

export interface ChangeSet {
  state: "staged" | "committed" | "applied" | "declined" | "refused";
  changes: Ref[];
  prior: Ref[];
  resultRefs: Ref[];
  result: JsonValue;
  original: JsonValue;
  cause?: string;
  destinationRef?: Ref;
  unit?: { group: string; ord: number };
}

export type Request = Omit<Command, "args" | "mode"> & { mode: Command["mode"] | "peer" };
type Release = { part: Ref; order: number };
export type Approval = { bindingRev: string; pinned: Ref[]; resources: string[]; checks: Check[]; release?: Release };
export interface EffectPolicy {
  registry: ContractsPort["registry"];
  releaseAction: string;
  // Authenticate the actual operation, consent, canonical arguments and target. Include
  // the binding, ACL and every affected resource shared with other principals.
  // For an authenticated peer denial return the original binding and negative
  // checks. An absent approval cannot authenticate a durable refusal.
  approve(db: PgQueryable, scope: TrustedScope, request: Request): Approval | undefined | Promise<Approval | undefined>;
  disclose(db: PgQueryable, request: Request, outcome: EffectOutcome): boolean | Promise<boolean>;
  // Return the independently observed target revision, including its immutable digest.
  confirmed(db: PgQueryable, request: Request, receipt: Receipt): Ref | undefined | Promise<Ref | undefined>;
}

export type Entry = {
  id: number;
  scope: TrustedScope;
  recipient: string;
  store: string;
  request: Request;
  resources: string[];
  outcome: EffectOutcome;
  pin: Fence;
  peer: boolean;
  release?: Release;
  decision?: FenceDecision;
  settled: boolean;
};

type Key = Pick<EffectIntent, "op" | "index">;
type RecoveryKey = Key & Pick<Entry, "scope" | "recipient" | "store"> & { mode: Request["mode"] };

export function nonblank(value: unknown): value is string {
  return typeof value === "string" && value.isWellFormed() && value.trim().length > 0;
}

function reference(ref: Ref): boolean {
  return !!ref && [ref.space, ref.kind, ref.id, ref.rev, ref.digest].every(nonblank)
    && (ref.part === undefined || nonblank(ref.part))
    && Object.keys(ref).every(k => ["space", "kind", "id", "rev", "digest", "part"].includes(k));
}

function list<T>(items: T[], valid: (item: T) => boolean): boolean {
  return Array.isArray(items) && Object.keys(items).length === items.length && items.every(valid);
}

export function checksFor(checks: Check[], fence: Fence, intent: EffectIntent): void {
  requireEvidence(list(checks, c => !!c && !Array.isArray(c) && c.action === fence.action && c.bindingRev === fence.bindingRev
    && same(c.work, intent.origin) && (!Object.hasOwn(c, "fence") || c.fence === fence.id)
    && Number.isFinite(c.checkedAt) && list(c.expected, reference) && (c.actual === undefined || list(c.actual, reference))
    && (c.owner === null || nonblank(c.owner)) && list(c.fixers, nonblank) && (c.source === null || reference(c.source))
    && list(c.missing, m => !!m && [m.field, m.code, m.remedy].every(nonblank)
      && (m.ref === undefined || reference(m.ref)))), "conflict");
  const known = ["satisfied", "missing", "invalid", "forbidden", "unlocked", "approval_needed", "stale", "changed_definition"];
  requireEvidence(checks.every(c => known.includes(c.status)), "unresolved");
}

export function checkDecision(value: FenceDecision, fence: Fence): void {
  requireEvidence(value && typeof value === "object" && !Array.isArray(value) && nonblank(value.fence), "unresolved");
  requireEvidence(value.fence === fence.id, "conflict");
  const count = Object.keys(value).length;
  requireEvidence(value.state === "unresolved" && count === 2
    || value.state === "aborted" && count === 3 && nonblank(value.cause)
    || value.state === "committed" && count === 3 && value.receipt?.state === "committed"
      && Array.isArray(value.receipt.changes) && Array.isArray(value.receipt.prior) && Array.isArray(value.receipt.resultRefs),
    "unresolved");
}

export class Journal {
  readonly db: PgDb;
  readonly user: string;
  readonly owner: string;

  constructor(readonly evidence: EvidenceService, readonly policy: EffectPolicy) {
    this.db = evidence.db;
    this.user = evidence.user;
    this.owner = evidence.owner;
  }

  // The same exclusion key protects ordinary admission and abort recovery.
  // Earlier request-only digests cannot prove which binding was refused.
  protected async refusal(request: Request, fence: string, db: PgQueryable = this.db): Promise<{ abort?: string } | undefined> {
    const row = await db.get<{ identity: string | null }>(
      'SELECT CASE WHEN octet_length(identity) <= 197 THEN identity END AS identity FROM effect_refusal WHERE "user" = $1 AND owner = $2 AND op = $3 AND idx = $4',
      this.evidence.intentKey(request.intent),
    );
    if (!row) return;
    requireEvidence(row.identity && fence, "conflict");
    const fields = row.identity.split(":");
    const [version, identity, denied, abort] = fields;
    requireEvidence(version === "v2" && identity === digest([this.evidence.scope, request]) && denied === fence
      && (fields.length === 3 || fields.length === 4 && /^[a-f0-9]{64}$/.test(abort)), "conflict");
    return { abort };
  }

  protected async refused(request: Request, db: PgQueryable = this.db): Promise<boolean> {
    return !!(await db.get(
      'SELECT 1 FROM effect_refusal WHERE "user" = $1 AND owner = $2 AND op = $3 AND idx = $4',
      this.evidence.intentKey(request.intent),
    ));
  }

  protected async refuse(db: PgTx, request: Request, fence: string, abort?: string): Promise<void> {
    const existing = await this.refusal(request, fence, db);
    const key = this.evidence.intentKey(request.intent);
    const identity = ["v2", digest([this.evidence.scope, request]), fence].join(":");
    if (!existing) {
      await db.run('INSERT INTO effect_refusal ("user", owner, op, idx, identity) VALUES ($1, $2, $3, $4, $5)', [...key, abort ? identity + ":" + abort : identity]);
    } else if (abort && !existing.abort) {
      await db.run('UPDATE effect_refusal SET identity = $1 WHERE "user" = $2 AND owner = $3 AND op = $4 AND idx = $5',
        [identity + ":" + abort, ...key]);
    } else requireEvidence(!abort || abort === existing.abort, "conflict");
  }

  protected async entry(key: Key, budget = new ReadBudget(this.evidence.host), db: PgQueryable = this.db): Promise<Entry | undefined> {
    requireEvidence(budget.rows >= 3, "unavailable");
    type Row = { id: number; body: string | null; pin: string; peer: number; decision: string | null; settled: number };
    const row = await db.get<Row>(`
      SELECT i.id, CASE WHEN octet_length(i.body) + octet_length(f.pin) + coalesce(octet_length(f.decision), 0) <= $1
        THEN i.body END AS body,
        CASE WHEN octet_length(f.pin) <= $1 THEN f.pin END AS pin, f.peer,
        CASE WHEN octet_length(f.decision) <= $1 THEN f.decision END AS decision, f.settled
      FROM effect_intent i
      LEFT JOIN effect_fence f ON f."user" = i."user" AND f.intent = i.id
      WHERE i."user" = $2 AND i.owner = $3 AND i.op = $4 AND i.idx = $5`, [budget.bytes, ...this.evidence.intentKey(key)]);
    if (!row) return;
    const { request, scope, resources, path, release, recipient, store } = JSON.parse(budget.take(row.body));
    budget.take(row.pin);
    if (row.decision !== null) budget.take(row.decision, 0);
    // Historical receipt reads may be authorized under a renewed grant or boot.
    // A new write still requires the exact admitted scope (including generation).
    requireEvidence(this.evidence.path === path, "forbidden");
    const last = await db.get<{ seq: number; body: string | null }>(
      'SELECT seq, CASE WHEN octet_length(body) <= $1 THEN body END AS body FROM effect_receipt WHERE "user" = $2 AND intent = $3 ORDER BY seq DESC LIMIT 1',
      [budget.bytes, this.user, row.id],
    );
    requireEvidence(last, "unresolved");
    const outcome: EffectOutcome = JSON.parse(budget.take(last.body));
    outcome.receipt.seq = sequence(last.seq);
    return { request, scope: { chat: undefined, ...scope }, resources, release, recipient, store, id: row.id, outcome, pin: JSON.parse(row.pin),
      settled: !!row.settled, peer: !!row.peer, decision: row.decision === null ? undefined : JSON.parse(row.decision) };
  }

  protected async original(key: Key, db: PgQueryable = this.db): Promise<Entry | undefined> {
    const entry = await this.entry(key, new ReadBudget(this.evidence.host), db);
    const { host } = this.evidence;
    requireEvidence(!entry || (same(entry.scope, this.evidence.scope)
      && host.recipient === entry.recipient && host.store === entry.store), "forbidden");
    if (entry && (entry.request.mode === "paired" || entry.request.mode === "peer")) {
      const expected = this.fence(entry.request, entry.pin.bindingRev);
      requireEvidence(expected.op === key.op && expected.index === key.index && Array.isArray(entry.pin.pinned)
        && same({ ...entry.pin, pinned: [] }, expected) && !(await this.refused(entry.request, db)), "conflict");
      if (entry.decision !== undefined) {
        checkDecision(entry.decision, expected);
        requireEvidence(entry.decision.state !== "unresolved", "conflict");
      } else requireEvidence(!entry.settled, "conflict");
    }
    return entry;
  }

  protected fence(request: Request, bindingRev: string): Fence {
    const { intent, action } = request;
    const { scope } = this.evidence;
    const { op, index, basis, origin, consentRef } = intent;
    if (request.mode === "paired" || request.mode === "peer") {
      const scoped = (r: Ref) => reference(r) && r.space === scope.path.space;
      this.evidence.intentKey(intent);
      requireEvidence([scope.host, scope.user, scope.principal, scope.generation, scope.path.space, scope.path.branch,
        scope.path.epoch, action, bindingRev, op, intent.kind, intent.target, intent.argsDigest,
        origin?.attempt, origin?.assignment].every(nonblank) && (scope.chat === undefined || nonblank(scope.chat))
        && intent.actor === scope.principal && scoped(scope.grant) && (consentRef === undefined || scoped(consentRef))
        && [...Object.values(origin), ...Object.values(scope.path)].every(v => v === undefined || nonblank(v))
        && same(basis?.scope, scope.path) && Array.isArray(basis.sources) && Array.isArray(basis.contracts)
        && Array.isArray(basis.reads), "conflict");
      this.evidence.bounded([scope, intent, action, { bindingRev }], basis.sources.length + basis.contracts.length + 3 * basis.reads.length);
      requireEvidence(basis.sources.every(scoped) && basis.contracts.every(scoped)
        && basis.reads.every(r => same(r?.scope, scope.path) && [r.query, r.visibility, r.collection].every(scoped)), "conflict");
    }
    return { id: digest([scope, intent, action, bindingRev]), op, index, action, basis, scope: scope.path,
      bindingRev, grant: scope.grant, pinned: [] };
  }

  protected async attributed(entry: Entry, receipt: Receipt, db: PgQueryable = this.db): Promise<boolean> {
    const { intent } = entry.request;
    if (receipt.op !== intent.op || receipt.index !== intent.index || receipt.attempt !== intent.origin.attempt
      || !validSequence(receipt.seq)) return false;
    const expected = await this.policy.confirmed(db, entry.request, receipt);
    if (!expected || expected.space !== entry.scope.path.space || expected.id !== intent.target
      || !expected.kind || !expected.rev || !expected.digest) return false;
    const target = encode(expected);
    if (receipt.destinationRef && encode(receipt.destinationRef) !== target) return false;
    const result = receipt.resultRefs.some(r => encode(r) === target);
    if (entry.release) return result && same(expected, entry.release.part);
    return !!receipt.destinationRef || result || receipt.changes.some(r => encode(r) === target);
  }

  protected async disclose(entry: Pick<Entry, "request" | "outcome">, db: PgQueryable = this.db): Promise<EffectOutcome> {
    await this.evidence.check("read", this.evidence.scope, undefined, undefined, db);
    requireEvidence((await this.policy.disclose(db, entry.request, entry.outcome)) === true, "forbidden");
    return entry.outcome;
  }

  protected async assess(db: PgTx, request: Request, own?: number, admitted?: Approval) {
    await this.evidence.write(db);
    const approval = await this.approval(db, request, admitted);
    await this.evidence.guard(db, approval.resources, own);
    await this.evidence.guard(db, approval.pinned.map(slot), own, true);
    return approval;
  }

  protected async approval(db: PgQueryable, request: Request, admitted?: Approval) {
    const e = this.evidence;
    const { intent, action } = request;
    requireEvidence(action && intent.actor === e.scope.principal && intent.kind && intent.origin.attempt && intent.origin.assignment
      && intent.target && intent.argsDigest && same(intent.basis.scope, e.scope.path));
    const approval = admitted ?? (await this.policy.approve(db, e.scope, request));
    requireEvidence(approval && approval.bindingRev, "forbidden");
    if (request.mode === "paired") {
      e.bounded(approval, approval.checks.length);
      checksFor(approval.checks, this.fence(request, approval.bindingRev), intent);
    }
    requireEvidence((action === this.policy.releaseAction) === !!approval.release, "conflict");
    if (approval.release) {
      const { part, order } = approval.release;
      requireEvidence(request.mode === "peer" && intent.origin.run && part.space === e.scope.path.space
        && part.id === intent.target && Number.isSafeInteger(order) && order >= 0
        && intent.argsDigest === digest([part, order]), "conflict");
    }
    e.bounded(approval, approval.pinned.length + approval.resources.length);
    const refs = [...approval.pinned, e.scope.grant, ...(intent.consentRef ? [intent.consentRef] : [])];
    const pinned: Ref[] = [];
    const proof = await e.prove({ ...intent.basis, sources: [...intent.basis.sources, ...refs] }, pinned, db);
    requireEvidence(proof.status === "current", proof.status === "conflict" ? "stale" : "unknown");
    const resources = [...new Set([...approval.resources, digest(["target", intent.target])])].sort();
    return { ...approval, pinned, resources };
  }

  protected async insert(db: PgTx, request: Request, approval: Approval): Promise<Entry> {
    const { intent, mode } = request;
    const e = this.evidence;
    const { op, index, origin } = intent;
    const scope = e.scope;
    const { recipient, store } = e.host;
    const pin = { ...this.fence(request, approval.bindingRev), pinned: approval.pinned };
    e.bounded(pin);
    const result = await db.get<{ id: number }>(
      'INSERT INTO effect_intent ("user", owner, op, idx, path, body) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id',
      [...e.intentKey(intent), e.path, encode({ request, scope, recipient, store, path: e.path,
        resources: approval.resources, release: approval.release })],
    );
    const id = Number(result!.id);
    await e.retain(db, { table: "effect_intent", value: request, pin, approval }, id);
    await db.run('INSERT INTO effect_fence ("user", intent, pin) VALUES ($1, $2, $3)', [this.user, id, encode(pin)]);
    if (mode !== "local") {
      const exclusive = new Set(approval.resources);
      for (const resource of [...new Set([...exclusive, ...approval.pinned.map(slot)])].sort()) {
        await db.run(
          'INSERT INTO effect_pin ("user", space, resource, intent, exclusive) VALUES ($1, $2, $3, $4, $5)',
          [this.user, e.space, resource, id, exclusive.has(resource) ? 1 : 0],
        );
      }
    }
    const receipt: Receipt = { op, index, attempt: origin.attempt, state: "pending", changes: [], prior: [], resultRefs: [], seq: "0" };
    const entry: Entry = { id, request, scope, recipient, store, resources: approval.resources, release: approval.release,
      pin, peer: false, settled: false, outcome: { receipt, original: null, result: null } };
    await this.record(db, entry, entry.outcome);
    return entry;
  }

  protected async record(db: PgTx, entry: Entry, outcome: EffectOutcome): Promise<EffectOutcome> {
    const { host } = this.evidence;
    this.evidence.bounded(outcome);
    const result = await db.get<{ seq: number }>(
      'INSERT INTO effect_receipt ("user", intent, body) VALUES ($1, $2, $3) RETURNING seq',
      [this.user, entry.id, encode(outcome)],
    );
    const rawSeq = result!.seq;
    const seq = sequence(Number(rawSeq));
    const receipt = { ...outcome.receipt, seq };
    await this.evidence.retain(db, { table: "effect_receipt", value: entry.request, receipt }, rawSeq);
    const { intent } = entry.request;
    const event: WorkEvent = {
      id: digest([this.owner, intent.op, intent.index, seq]), generation: entry.scope.generation,
      sourceStore: entry.store, scope: entry.scope.path, work: intent.origin, rev: seq,
      kind: "effect", at: host.now(), audience: [entry.recipient], causeId: intent.op, seq,
    };
    this.evidence.bounded(event);
    await db.run(
      'INSERT INTO event_outbox (seq, "user", owner, id, work, body, reader) VALUES ($1, $2, $3, $4, $5, $6, $7)',
      [Number(seq), this.user, this.owner, event.id, digest(intent.origin), encode(event),
        digest([event.scope, event.generation, entry.recipient, entry.store])],
    );
    entry.outcome = { ...outcome, receipt };
    // Never admit a write that the same configured recovery reader cannot reload.
    await this.checkSize(db, entry);
    return entry.outcome;
  }

  private async checkSize(db: PgQueryable, entry: Entry): Promise<void> {
    const row = await db.get<{ bytes: number }>(`
      SELECT octet_length(i.body) + octet_length(f.pin) + coalesce(octet_length(f.decision), 0) + octet_length(r.body) AS bytes
      FROM effect_intent i JOIN effect_fence f ON f."user" = i."user" AND f.intent = i.id
      JOIN effect_receipt r ON r."user" = i."user" AND r.intent = i.id
      WHERE i."user" = $1 AND i.id = $2 ORDER BY r.seq DESC LIMIT 1`, [this.user, entry.id]);
    requireEvidence(row && row.bytes <= this.evidence.host.bytes, "unavailable");
  }

  protected async settle(db: PgTx, entry: Entry): Promise<void> {
    await db.run('UPDATE effect_fence SET settled = 1 WHERE "user" = $1 AND intent = $2', [this.user, entry.id]);
    await db.run('DELETE FROM effect_pin WHERE "user" = $1 AND intent = $2', [this.user, entry.id]);
    entry.settled = true;
  }

  protected async decide(db: PgTx, entry: Entry, decision: FenceDecision): Promise<void> {
    requireEvidence(!entry.decision && decision.state !== "unresolved" && decision.fence === entry.pin.id, "conflict");
    if (decision.state === "aborted") {
      const { cause } = entry.outcome.receipt;
      requireEvidence(nonblank(decision.cause) && (cause === undefined || cause === decision.cause), "conflict");
      const { bindingRev } = entry.pin;
      const { intent, action } = entry.request;
      this.evidence.bounded([entry.scope, intent, action, { bindingRev, decision }]);
    }
    await db.run('UPDATE effect_fence SET decision = $1 WHERE "user" = $2 AND intent = $3', [encode(decision), this.user, entry.id]);
    entry.decision = decision;
    await this.checkSize(db, entry);
  }

  // Called by the trusted recovery owner, not by a user projection. Never treat
  // an empty filtered page as proof that the recovery scan is complete.
  async pending(after: number): Promise<{ keys: RecoveryKey[]; through: number; more: boolean }> {
    const e = this.evidence;
    await e.check("recover");
    requireEvidence(Number.isSafeInteger(after) && after >= 0);
    const seekSql = `
      SELECT f.intent AS id, CASE WHEN i.owner <> $1 THEN '' WHEN octet_length(i.body) <= $2 THEN i.body END AS body
      FROM effect_fence f
      INNER JOIN effect_intent i ON i.id = f.intent AND f."user" = i."user"
      WHERE f."user" = $3 AND f.settled = 0 AND f.intent > $4 ORDER BY f.intent LIMIT 1`;
    const keys: RecoveryKey[] = [];
    const budget = new ReadBudget(e.host);
    let through = after;
    while (budget.rows) {
      const row = await this.db.get<{ id: number; body: string | null }>(seekSql, [this.owner, budget.bytes, this.user, through]);
      if (!row) return { keys, through, more: false };
      if (row.body === "") {
        budget.take("");
        through = row.id;
        continue;
      }
      if (row.body === null && through !== after) break;
      const stored: Pick<Entry, "scope" | "recipient" | "store" | "request"> = JSON.parse(budget.take(row.body));
      const scope = { ...stored.scope, chat: stored.scope.chat };
      const { intent: { op, index }, mode } = stored.request;
      if ((await e.host.authorize(this.db, scope, "recover")) === true) {
        keys.push({ op, index, scope, mode, recipient: stored.recipient, store: stored.store });
      }
      through = row.id;
    }
    return { keys, through, more: true };
  }

  // Trusted publisher only. through advances even over acknowledged rows. The receiver
  // can rebuild by replaying from zero, independently of transport acknowledgement.
  async outbox(after: number, replay = false): Promise<{ events: WorkEvent[]; through: number; more: boolean }> {
    const e = this.evidence;
    await e.check("recover");
    requireEvidence(Number.isSafeInteger(after) && after >= 0);
    const seekSql = `
      SELECT o.seq, CASE WHEN octet_length(o.body) <= $1 THEN o.body END AS body, a.id AS ack
      FROM event_outbox o
      LEFT JOIN event_ack a ON a."user" = o."user" AND a.owner = o.owner AND a.id = o.id
      WHERE o."user" = $2 AND o.owner = $3 AND o.reader = $4 AND o.seq > $5 ORDER BY o.seq LIMIT 1`;
    const reader = digest([e.scope.path, e.scope.generation, e.host.recipient, e.host.store]);
    const events: WorkEvent[] = [];
    const budget = new ReadBudget(e.host);
    let through = after;
    while (budget.rows) {
      const row = await this.db.get<{ seq: number; body: string | null; ack: string | null }>(seekSql, [budget.bytes, this.user, this.owner, reader, through]);
      if (!row) return { events, through, more: false };
      if (row.body === null && through !== after) break;
      const event: WorkEvent = JSON.parse(budget.take(row.body));
      if ((!row.ack || replay) && same(event.scope, e.scope.path) && event.generation === e.scope.generation
        && event.audience.includes(e.host.recipient)) events.push(event);
      through = row.seq;
    }
    return { events, through, more: true };
  }

  // A durable event points at one immutable receipt, even after further placement
  // or reversal. Read it by source sequence, never by the latest matching op.
  async published(event: WorkEvent): Promise<EffectOutcome> {
    const e = this.evidence;
    await e.check("recover");
    const budget = new ReadBudget(e.host);
    const row = await this.db.get<{ matches: boolean; receipt: string | null; intent: string | null }>(`
      SELECT (o.body = $1) AS matches, CASE WHEN octet_length(r.body) <= $2 THEN r.body END AS receipt,
        CASE WHEN octet_length(r.body) + octet_length(i.body) <= $3 THEN i.body END AS intent
      FROM event_outbox o
      JOIN effect_receipt r ON r.seq = o.seq AND r."user" = o."user"
      JOIN effect_intent i ON i.id = r.intent AND i."user" = r."user" AND i.owner = o.owner
      WHERE o."user" = $4 AND o.owner = $5 AND o.id = $6 AND o.reader = $7`,
    [budget.take(encode(event)), budget.bytes, budget.bytes, this.user, this.owner, event.id,
      digest([e.scope.path, e.scope.generation, e.host.recipient, e.host.store])]);
    requireEvidence(row?.matches, "forbidden");
    const outcome: EffectOutcome = JSON.parse(budget.take(row.receipt));
    const { request, path } = JSON.parse(budget.take(row.intent));
    requireEvidence(path === e.path, "forbidden");
    outcome.receipt.seq = event.seq;
    return await this.disclose({ request, outcome });
  }

  acknowledge(ack: EventAck): Promise<void> {
    const value = structuredClone(ack);
    return this.evidence.host.writes.run(async (db) => {
      await this.evidence.check("recover", this.evidence.scope, undefined, undefined, db);
      const budget = new ReadBudget(this.evidence.host);
      const row = await db.get<{ body: string | null }>(
        'SELECT CASE WHEN octet_length(body) <= $1 THEN body END AS body FROM event_outbox WHERE "user" = $2 AND owner = $3 AND id = $4',
        [budget.bytes, this.user, this.owner, value.id],
      );
      requireEvidence(row, "conflict");
      const event: WorkEvent = JSON.parse(budget.take(row.body));
      requireEvidence(event.generation === value.generation && event.seq === value.seq && event.sourceStore === value.sourceStore
        && event.sourceStore === this.evidence.host.store
        && same(event.scope, this.evidence.scope.path) && value.generation === this.evidence.scope.generation
        && event.audience.includes(this.evidence.host.recipient) && (value.status === "recorded" || value.status === "duplicate"), "conflict");
      await db.run('INSERT INTO event_ack ("user", owner, id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [this.user, this.owner, event.id]);
    });
  }
}
