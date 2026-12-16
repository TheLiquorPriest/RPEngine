// §5.revisions and §5.contracts. These capabilities are constructed by the authenticated
// adapter. The scope, peer checks and knowledge predicates never come from tool arguments.
import type { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import type { Basis, Delivery, EffectIntent, EvidenceEdge, Fence, Receipt, ReleaseCut, Ref, Sequence, TrustedScope, WorkEvent } from "rp-harness/contract";
import type { Dependency, RevisionRecord } from "../evidence";
import { removing, unplaced, type SourceLocation } from "../../app/retained";
import type { WorkPermit } from "../work/authority";
import type { Approval, Request } from "./journal";
import type { WriteQueue } from "../../app/database";

export class EvidenceError extends Error {
  constructor(readonly code: "forbidden" | "stale" | "invalid" | "conflict" | "unknown" | "unresolved"
    | "changed_since" | "absent_reverse" | "remainder" | "unavailable") {
    super(code);
  }
}

export function requireEvidence(ok: unknown, code: EvidenceError["code"] = "invalid"): asserts ok {
  if (!ok) throw new EvidenceError(code);
}

export function encode(value: unknown): string {
  return JSON.stringify(value, function (_, item: unknown) {
    if (typeof item === "number") requireEvidence(Number.isFinite(item));
    requireEvidence(typeof item !== "function" && typeof item !== "symbol" && typeof item !== "bigint"
      && !(item === undefined && Array.isArray(this)));
    if (!item || typeof item !== "object" || Array.isArray(item)) return item;
    requireEvidence(Object.getPrototypeOf(item) === Object.prototype || Object.getPrototypeOf(item) === null);
    return Object.fromEntries(Object.entries(item).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
  });
}

export function digest(value: unknown): string {
  return createHash("sha256").update(encode(value)).digest("hex");
}

export function same(a: unknown, b: unknown): boolean {
  return encode(a) === encode(b);
}

export function slot(ref: Ref): string {
  return digest([ref.space, ref.kind, ref.id, ref.part ?? null]);
}

export function sequence(n: number): Sequence {
  requireEvidence(Number.isSafeInteger(n) && n >= 0);
  return `${BigInt(n)}`;
}

export function validSequence(n: string): boolean {
  return typeof n === "string" && /^(0|[1-9][0-9]*)$/.test(n);
}

export function sources(basis: Basis): Ref[] {
  return [...basis.sources, ...basis.contracts, ...basis.reads.flatMap(r => [r.query, r.collection, r.visibility])];
}

type Origin =
  | { table: "evidence_revision"; value: RevisionRecord }
  | { table: "evidence_edge"; value: Omit<EvidenceEdge, "recordedSeq"> }
  | { table: "dependency"; value: Dependency }
  | { table: "delivery"; value: Delivery }
  | { table: "evidence_cut"; value: ReleaseCut; saved?: Ref }
  | { table: "event_inbox"; value: WorkEvent }
  | { table: "work_claim"; value: WorkPermit; claim: string }
  | { table: "effect_intent"; value: Request; pin: Fence; approval: Approval }
  | { table: "effect_receipt"; value: Request; receipt: Receipt };

// Output of one read authorization, consumed only in its synchronous
// comparison. These refs are visible and current for the exact recipient.
export type ReadWitness = { refs?: readonly Ref[] };

export interface EvidenceHost {
  db: Database;
  writes: Pick<WriteQueue, "run">;
  scope: TrustedScope;
  recipient: string;
  // Bounds are supplied from the host's settings. A proof over budget is unknown.
  rows: number;
  bytes: number;
  now(): number;
  store: string;
  authorize(db: Database, scope: TrustedScope, action: "read" | "write" | "recover", witness?: ReadWitness): boolean;
  visible(db: Database, scope: TrustedScope, recipient: string, ref: Ref): boolean;
  // Resolve all original locations, including fork parents and external
  // sources, from authenticated producer state in the original transaction.
  provenance(db: Database, scope: TrustedScope, origin: Origin): {
    complete: true;
    sources: readonly SourceLocation[];
    peers: readonly { store: string; generation: string; chat: string | undefined; session: string }[];
  } | undefined;
  // Check the producer's store, seat, submission, attempt, audience and projected payload.
  attest(db: Database, record: RevisionRecord | Dependency | Omit<EvidenceEdge, "recordedSeq">): boolean;
  observed(db: Database, evidence: Delivery | ReleaseCut): boolean;
  producer(db: Database, event: WorkEvent): boolean;
  intake(db: Database, event: WorkEvent): undefined;
  // Verify non-local stamps, including immutable contract snapshots and external reads.
  external(db: Database, ref: Ref): "current" | "changed" | "unknown" | { played: Basis["scope"] };
}

// Charge a whole operation, including nested reads. Select body columns with
// octet_length guards so a smaller configuration never decodes an oversized row.
export class ReadBudget {
  rows: number;
  bytes: number;

  constructor(host: EvidenceHost) {
    this.rows = host.rows;
    this.bytes = host.bytes;
  }

  take(body: string | null, rows = 1): string {
    requireEvidence(body !== null && rows <= this.rows, "unavailable");
    this.rows -= rows;
    this.bytes -= Buffer.byteLength(body);
    requireEvidence(this.bytes >= 0, "unavailable");
    return body;
  }
}

function freeze(value: unknown): void {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const item of Object.values(value)) freeze(item);
  }
}

export class EvidenceScope {
  readonly scope: TrustedScope;
  readonly user: string;
  readonly owner: string;
  readonly path: string;
  readonly space: string;
  readonly db: Database;

  constructor(readonly host: EvidenceHost) {
    const { host: installation, user, chat, principal, path, generation } = host.scope;
    requireEvidence([installation, user, principal, path.space, path.branch, path.epoch, generation, host.recipient, host.store].every(Boolean));
    for (const limit of [host.rows, host.bytes]) requireEvidence(Number.isSafeInteger(limit) && limit > 0);
    requireEvidence(Object.hasOwn(host.scope, "chat") && (chat === undefined ||
      (typeof chat === "string" && !!chat.trim() && chat.isWellFormed() && !chat.includes("\0"))));
    this.scope = structuredClone(host.scope);
    freeze(this.scope);
    this.host = Object.freeze({ ...host, scope: this.scope });
    this.user = user;
    this.db = host.db;
    this.space = digest([installation, user, chat ?? null, path.space]);
    this.owner = digest([this.space, principal]);
    this.path = digest([this.owner, path.branch, path.reality ?? null, path.epoch]);
  }

  check(action: "read" | "write" | "recover", scope = this.scope, signal?: AbortSignal, witness?: ReadWitness): void {
    signal?.throwIfAborted();
    requireEvidence(same(scope, this.scope) && this.host.authorize(this.db, this.scope, action, witness) === true, "forbidden");
    requireEvidence(!unplaced(this.db, this.user), "unavailable");
  }

  retain(db: Database, origin: Origin, row: number | bigint): void {
    requireEvidence(db === this.db && db.inTransaction);
    requireEvidence(!removing(db, this.user), "unresolved");
    const proof = this.host.provenance(db, this.host.scope, origin);
    requireEvidence(proof?.complete === true && Array.isArray(proof.sources) && Array.isArray(proof.peers), "unavailable");
    this.bounded(proof, proof.sources.length + proof.peers.length);
    const valid = (value: unknown): value is string =>
      typeof value === "string" && !!value.trim() && value.isWellFormed() && !value.includes("\0");
    const pin = db.query("INSERT OR IGNORE INTO evidence_retention(user,destination,origin,kind,item) VALUES(?,?,?,?,?)");
    const place = (chat: string | undefined, kind: string, item = "") => {
      requireEvidence(chat === undefined || valid(chat), "unavailable");
      pin.run(this.user, this.path, chat ?? "", kind, item);
    };
    place(this.scope.chat, "placement");
    if (this.scope.path.turn !== undefined) {
      requireEvidence(valid(this.scope.path.turn), "unavailable");
      place(this.scope.chat, "turn", this.scope.path.turn);
    }
    for (const source of proof.sources) {
      requireEvidence(source && Object.hasOwn(source, "chat"), "unavailable");
      if ("item" in source) {
        requireEvidence(["turn", "session", "job", "run"].includes(source.kind) && valid(source.item), "unavailable");
        place(source.chat, source.kind, source.item);
      } else {
        requireEvidence(["scope", "notes", "suggestions", "files"].includes(source.kind), "unavailable");
        place(source.chat, source.kind);
      }
    }
    if (origin.table === "work_claim") {
      const { scope, store, session, seat } = origin.value.binding;
      requireEvidence(same(scope, this.scope) && valid(session) && valid(origin.claim) &&
        proof.peers.some(p => p.store === store && p.generation === scope.generation && p.chat === scope.chat &&
          p.session === session), "unavailable");
      place(scope.chat, "session", session);
      if (seat.kind === "job") place(scope.chat, "job", seat.job);
      if (seat.kind === "turn") place(scope.chat, "run", seat.run);
    }
    if (origin.table === "event_inbox") {
      requireEvidence(proof.peers.some(peer => peer.store === origin.value.sourceStore && peer.generation === origin.value.generation), "unavailable");
    }
    if (origin.table === "delivery" || origin.table === "evidence_cut" ||
        (origin.table === "effect_intent" && (origin.value.mode === "peer" || origin.value.mode === "paired"))) {
      requireEvidence(proof.peers.length > 0, "unavailable");
    }
    for (const peer of proof.peers) {
      requireEvidence(valid(peer.store) && valid(peer.generation) && valid(peer.session) && Object.hasOwn(peer, "chat"), "unavailable");
      place(peer.chat, "session", peer.session);
      db.run("INSERT OR IGNORE INTO evidence_peer VALUES(?,?,?)", [this.user, peer.store, peer.generation]);
    }
    requireEvidence(db.run("DELETE FROM evidence_unplaced WHERE user=? AND source=? AND record=?",
      [this.user, origin.table, row]).changes === 1, "unavailable");
  }

  write(db: Database, signal?: AbortSignal): void {
    requireEvidence(db === this.db && db.inTransaction);
    this.check("write", this.scope, signal);
  }

  protected addressed(ref: Ref) {
    return ref.space === this.scope.path.space && !!ref.id && !!ref.kind && !!ref.rev && !!ref.digest;
  }

  visible(ref: Ref, recipient = this.host.recipient): boolean {
    return this.addressed(ref) && this.host.visible(this.db, this.scope, recipient, ref) === true;
  }

  bounded(value: unknown, rows = 1): void {
    requireEvidence(rows <= this.host.rows && Buffer.byteLength(encode(value)) <= this.host.bytes, "unavailable");
  }

  // Call before every corresponding owner, grant, definition, source or lineage mutation.
  // Pin lookup is shared across principals, even though their projections are separate.
  guard(db: Database, resources: readonly string[], own?: number, readOnly = false): void {
    this.write(db);
    const query = "SELECT 1 FROM effect_pin WHERE user=? AND space=? AND resource=? AND intent<>?";
    const pin = db.query(readOnly ? query + " AND exclusive=1 LIMIT 1" : query + " LIMIT 1");
    for (const resource of resources) {
      requireEvidence(!pin.get(this.user, this.space, resource, own ?? -1), "unresolved");
    }
  }

  guardBranch(db: Database): void {
    this.write(db);
    requireEvidence(!db.query("SELECT 1 FROM effect_pin WHERE user=? AND space=? LIMIT 1").get(this.user, this.space), "unresolved");
  }

  intentKey(intent: Pick<EffectIntent, "op" | "index">): [string, string, string, number] {
    requireEvidence(!!intent.op && Number.isSafeInteger(intent.index) && intent.index >= 0);
    return [this.user, this.owner, intent.op, intent.index];
  }
}
