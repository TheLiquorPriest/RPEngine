// §5.recovery. The operation key belongs to the authenticated principal across path
// changes. Each receipt version produces exactly one host outbox record in that write.
import type { Database } from "bun:sqlite";
import type {
  Check, ContractsPort, EffectIntent, EventAck, Fence, FenceDecision, JsonValue, Receipt, Ref, TrustedScope, WorkEvent,
} from "rp-harness/contract";
import type { EvidenceService } from "../evidence";
import { digest, encode, requireEvidence, same, sequence, slot } from "./scope";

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
export type Approval = { bindingRev: string; pinned: Ref[]; resources: string[]; checks: Check[] };
export interface EffectPolicy {
  registry: ContractsPort["registry"];
  // Authenticate the actual operation, consent, canonical arguments and target. Include
  // the binding, ACL and every affected resource shared with other principals.
  approve(db: Database, scope: TrustedScope, request: Request): Approval | undefined;
  disclose(db: Database, request: Request, outcome: EffectOutcome): boolean;
  // Verify committed destination, exact revision and digest against the trusted adapter.
  confirmed(db: Database, request: Request, receipt: Receipt): boolean;
}

export type Entry = {
  id: number;
  scope: TrustedScope;
  request: Request;
  resources: string[];
  outcome: EffectOutcome;
  pin: Fence;
  peer?: Fence;
  decision?: FenceDecision;
  settled: boolean;
};

type Key = Pick<EffectIntent, "op" | "index">;

export class Journal {
  readonly db: Database;
  readonly user: string;
  readonly owner: string;

  constructor(readonly evidence: EvidenceService, readonly policy: EffectPolicy) {
    this.db = evidence.db;
    this.user = evidence.user;
    this.owner = evidence.owner;
  }

  protected entry(key: Key): Entry | undefined {
    type Row = { id: number; body: string; pin: string; peer: string | null; decision: string | null; settled: number };
    const row = this.db.query<Row, [string, string, string, number]>(`
      SELECT i.id,i.body,f.pin,f.peer,f.decision,f.settled FROM effect_intent i
      JOIN effect_fence f ON f.user=i.user AND f.intent=i.id
      WHERE i.user=? AND i.owner=? AND i.op=? AND i.idx=?`).get(...this.evidence.intentKey(key));
    if (!row) return;
    const { request, scope, resources, path } = JSON.parse(row.body);
    // Historical receipt reads may be authorized under a renewed grant or boot.
    // A new write still requires the exact admitted scope (including generation).
    requireEvidence(this.evidence.path === path, "forbidden");
    const last = this.db.query<{ seq: number; body: string }, [string, number]>(
      "SELECT seq,body FROM effect_receipt WHERE user=? AND intent=? ORDER BY seq DESC LIMIT 1"
    ).get(this.user, row.id);
    requireEvidence(last, "unresolved");
    const outcome: EffectOutcome = JSON.parse(last.body);
    outcome.receipt.seq = sequence(last.seq);
    return { request, scope, resources, id: row.id, outcome, pin: JSON.parse(row.pin), settled: !!row.settled,
      peer: row.peer ? JSON.parse(row.peer) : undefined, decision: row.decision ? JSON.parse(row.decision) : undefined };
  }

  protected disclose(entry: Entry): EffectOutcome {
    this.evidence.check("read");
    requireEvidence(this.policy.disclose(this.db, entry.request, entry.outcome) === true, "forbidden");
    return entry.outcome;
  }

  protected assess(request: Request, own?: number) {
    const e = this.evidence;
    e.write(this.db);
    const { intent, action } = request;
    requireEvidence(action && intent.actor && intent.kind && intent.origin.attempt && intent.origin.assignment
      && intent.target && intent.argsDigest && same(intent.basis.scope, e.scope.path));
    const approval = this.policy.approve(this.db, e.scope, request);
    requireEvidence(approval && approval.bindingRev, "forbidden");
    e.bounded(approval, approval.pinned.length + approval.resources.length);
    const refs = [...approval.pinned, e.scope.grant, ...(intent.consentRef ? [intent.consentRef] : [])];
    const pinned: Ref[] = [];
    const proof = e.prove({ ...intent.basis, sources: [...intent.basis.sources, ...refs] }, pinned);
    requireEvidence(proof.status === "current", proof.status === "conflict" ? "stale" : "unknown");
    const resources = [...new Set([...approval.resources, digest(["target", intent.target])])].sort();
    e.guard(this.db, resources, own);
    e.guard(this.db, pinned.map(slot), own, true);
    return { ...approval, pinned, resources };
  }

  protected insert(request: Request, approval: Approval): Entry {
    const { intent, action, mode } = request;
    const e = this.evidence;
    const { op, index, origin } = intent;
    const scope = e.scope;
    const pin: Fence = { id: crypto.randomUUID(), op, index, scope: scope.path, action, basis: intent.basis,
      bindingRev: approval.bindingRev, grant: scope.grant, pinned: approval.pinned };
    e.bounded(pin);
    const result = this.db.run("INSERT INTO effect_intent(user,owner,op,idx,path,body) VALUES(?,?,?,?,?,?)",
      [...e.intentKey(intent), e.path, encode({ request, scope, path: e.path, resources: approval.resources })]);
    const id = Number(result.lastInsertRowid);
    this.db.run("INSERT INTO effect_fence(user,intent,pin) VALUES(?,?,?)", [this.user, id, encode(pin)]);
    if (mode !== "local") {
      const add = this.db.query("INSERT INTO effect_pin(user,space,resource,intent,exclusive) VALUES(?,?,?,?,?)");
      const exclusive = new Set(approval.resources);
      for (const resource of [...new Set([...exclusive, ...approval.pinned.map(slot)])].sort()) {
        add.run(this.user, e.space, resource, id, exclusive.has(resource) ? 1 : 0);
      }
    }
    const receipt: Receipt = { op, index, attempt: origin.attempt, state: "pending", changes: [], prior: [], resultRefs: [], seq: "0" };
    const entry: Entry = { id, request, scope, resources: approval.resources, pin, settled: false, outcome: { receipt, original: null, result: null } };
    this.record(entry, entry.outcome);
    return entry;
  }

  protected record(entry: Entry, outcome: EffectOutcome): EffectOutcome {
    const { host } = this.evidence;
    this.evidence.bounded(outcome);
    const result = this.db.run("INSERT INTO effect_receipt(user,intent,body) VALUES(?,?,?)",
      [this.user, entry.id, encode(outcome)]);
    const seq = sequence(Number(result.lastInsertRowid));
    const receipt = { ...outcome.receipt, seq };
    const { intent } = entry.request;
    const event: WorkEvent = {
      id: digest([this.owner, intent.op, intent.index, seq]), generation: entry.scope.generation,
      sourceStore: host.store, scope: entry.scope.path, work: intent.origin, rev: seq,
      kind: "effect", at: host.now(), audience: [host.recipient], causeId: intent.op, seq,
    };
    this.evidence.bounded(event);
    this.db.run("INSERT INTO event_outbox(seq,user,owner,id,work,body,reader) VALUES(?,?,?,?,?,?,?)",
      [Number(seq), this.user, this.owner, event.id, digest(intent.origin), encode(event),
        digest([event.scope, event.generation, host.recipient])]);
    entry.outcome = { ...outcome, receipt };
    return entry.outcome;
  }

  protected settle(entry: Entry): void {
    this.db.run("UPDATE effect_fence SET settled=1 WHERE user=? AND intent=?", [this.user, entry.id]);
    this.db.run("DELETE FROM effect_pin WHERE user=? AND intent=?", [this.user, entry.id]);
    entry.settled = true;
  }

  protected decide(entry: Entry, decision: FenceDecision): void {
    requireEvidence(!entry.decision && decision.state !== "unresolved", "conflict");
    this.db.run("UPDATE effect_fence SET decision=? WHERE user=? AND intent=?", [encode(decision), this.user, entry.id]);
    entry.decision = decision;
  }

  // Called by the trusted recovery owner, not by a user projection. Never treat
  // an empty filtered page as proof that the recovery scan is complete.
  pending(after: number): { keys: { op: string; index: number }[]; through: number; more: boolean } {
    const e = this.evidence;
    e.check("recover");
    requireEvidence(Number.isSafeInteger(after) && after >= 0);
    const rows = this.db.query<{ id: number; owner: string; path: string; op: string; idx: number }, [string, number, number]>(`
      SELECT f.intent AS id,i.owner,i.path,i.op,i.idx FROM effect_fence f
      CROSS JOIN effect_intent i ON i.id=f.intent AND f.user=i.user
      WHERE f.user=? AND f.settled=0 AND f.intent>? ORDER BY f.intent LIMIT ?`).all(this.user, after, e.host.rows);
    const keys = rows.filter(row => row.owner === this.owner && row.path === e.path).map(row => ({ op: row.op, index: row.idx }));
    e.bounded(keys);
    return { keys, through: rows.at(-1)?.id ?? after, more: rows.length === e.host.rows };
  }

  // Trusted publisher only. through advances even over acknowledged rows. The receiver
  // can rebuild by replaying from zero, independently of transport acknowledgement.
  outbox(after: number, replay = false): { events: WorkEvent[]; through: number; more: boolean } {
    const e = this.evidence;
    e.check("recover");
    requireEvidence(Number.isSafeInteger(after) && after >= 0);
    const rows = this.db.query<{ seq: number; body: string; ack: string | null }, [string, string, string, number, number]>(`
      SELECT o.seq,o.body,a.id AS ack FROM event_outbox o
      LEFT JOIN event_ack a ON a.user=o.user AND a.owner=o.owner AND a.id=o.id
      WHERE o.user=? AND o.owner=? AND o.reader=? AND o.seq>? ORDER BY o.seq LIMIT ?`)
      .all(this.user, this.owner, digest([e.scope.path, e.scope.generation, e.host.recipient]), after, e.host.rows);
    const events: WorkEvent[] = [];
    let through = after, left = e.host.bytes;
    for (const row of rows) {
      const event: WorkEvent = JSON.parse(row.body);
      if ((!row.ack || replay) && same(event.scope, e.scope.path) && event.generation === e.scope.generation
        && event.audience.includes(e.host.recipient)) {
        left -= Buffer.byteLength(row.body) + 1;
        if (left < 0) {
          requireEvidence(events.length, "unavailable");
          return { events, through, more: true };
        }
        events.push(event);
      }
      through = row.seq;
    }
    return { events, through, more: rows.length === e.host.rows };
  }

  // A durable event points at one immutable receipt, even after further placement
  // or reversal. Read it by source sequence, never by the latest matching op.
  published(event: WorkEvent): EffectOutcome {
    const e = this.evidence;
    e.check("recover");
    const row = this.db.query<{ body: string; receipt: string; op: string; idx: number }, string[]>(`
      SELECT o.body,r.body AS receipt,i.op,i.idx FROM event_outbox o
      JOIN effect_receipt r ON r.seq=o.seq AND r.user=o.user
      JOIN effect_intent i ON i.id=r.intent AND i.user=r.user AND i.owner=o.owner
      WHERE o.user=? AND o.owner=? AND o.id=? AND o.reader=?`
    ).get(this.user, this.owner, event.id, digest([e.scope.path, e.scope.generation, e.host.recipient]));
    requireEvidence(row && same(event, JSON.parse(row.body)), "forbidden");
    const entry = this.entry({ op: row.op, index: row.idx });
    requireEvidence(entry, "unavailable");
    const outcome: EffectOutcome = JSON.parse(row.receipt);
    outcome.receipt.seq = event.seq;
    return this.disclose({ ...entry, outcome });
  }

  acknowledge(ack: EventAck): Promise<void> {
    const value = structuredClone(ack);
    return this.evidence.host.writes.run(db => {
      this.evidence.check("recover");
      const row = db.query<{ body: string }, string[]>("SELECT body FROM event_outbox WHERE user=? AND owner=? AND id=?")
        .get(this.user, this.owner, value.id);
      requireEvidence(row, "conflict");
      const event: WorkEvent = JSON.parse(row.body);
      requireEvidence(event.generation === value.generation && event.seq === value.seq && event.sourceStore === value.sourceStore
        && same(event.scope, this.evidence.scope.path) && value.generation === this.evidence.scope.generation
        && event.audience.includes(this.evidence.host.recipient) && (value.status === "recorded" || value.status === "duplicate"), "conflict");
      db.run("INSERT OR IGNORE INTO event_ack VALUES(?,?,?)", [this.user, this.owner, event.id]);
    });
  }
}
