// §5.revisions and §5.contracts. These capabilities are constructed by the authenticated
// adapter. The scope, peer checks and knowledge predicates never come from tool arguments.
import type { PgDb, PgQueryable, PgTx } from "../../app";
import { createHash } from "node:crypto";
import type { Basis, Delivery, EffectIntent, EvidenceEdge, Fence, Receipt, ReleaseCut, Ref, Sequence, TrustedScope, WorkEvent } from "../../app/host-contracts";
import type { Dependency, RevisionRecord } from "../evidence";
import { removing, unplaced, type SourceLocation } from "../../app/retained";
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
  | { table: "effect_intent"; value: Request; pin: Fence; approval: Approval }
  | { table: "effect_receipt"; value: Request; receipt: Receipt };

// Output of one read authorization, consumed only in its synchronous
// comparison. These refs are visible and current for the exact recipient.
export type ReadWitness = { refs?: readonly Ref[] };

export interface EvidenceHost {
  db: PgDb;
  writes: Pick<WriteQueue, "run">;
  scope: TrustedScope;
  recipient: string;
  // Bounds are supplied from the host's settings. A proof over budget is unknown.
  rows: number;
  bytes: number;
  now(): number;
  store: string;
  authorize(db: PgQueryable, scope: TrustedScope, action: "read" | "write" | "recover", witness?: ReadWitness): boolean | Promise<boolean>;
  visible(db: PgQueryable, scope: TrustedScope, recipient: string, ref: Ref): boolean | Promise<boolean>;
  // Resolve all original locations, including fork parents and external
  // sources, from authenticated producer state in the original transaction.
  provenance(db: PgTx, scope: TrustedScope, origin: Origin): {
    complete: true;
    sources: readonly SourceLocation[];
    peers: readonly { store: string; generation: string; chat: string | undefined; session: string }[];
  } | undefined | Promise<{
    complete: true;
    sources: readonly SourceLocation[];
    peers: readonly { store: string; generation: string; chat: string | undefined; session: string }[];
  } | undefined>;
  // Check the producer's store, seat, submission, attempt, audience and projected payload.
  attest(db: PgTx, record: RevisionRecord | Dependency | Omit<EvidenceEdge, "recordedSeq">): boolean | Promise<boolean>;
  observed(db: PgQueryable, evidence: Delivery | ReleaseCut): boolean | Promise<boolean>;
  producer(db: PgTx, event: WorkEvent): boolean | Promise<boolean>;
  intake(db: PgTx, event: WorkEvent): undefined | Promise<undefined>;
  // Verify non-local stamps, including immutable contract snapshots and external reads.
  external(db: PgQueryable, ref: Ref): "current" | "changed" | "unknown" | { played: Basis["scope"] } | Promise<"current" | "changed" | "unknown" | { played: Basis["scope"] }>;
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
  readonly db: PgDb;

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

  async check(action: "read" | "write" | "recover", scope = this.scope, signal?: AbortSignal, witness?: ReadWitness, db: PgQueryable = this.db): Promise<void> {
    signal?.throwIfAborted();
    requireEvidence(same(scope, this.scope) && (await this.host.authorize(db, this.scope, action, witness)) === true, "forbidden");
    requireEvidence(!(await unplaced(db, this.user)), "unavailable");
  }

  async retain(db: PgTx, origin: Origin, row: number | bigint): Promise<void> {
    requireEvidence(db.inTransaction);
    requireEvidence(!removing(this.db, this.user) && !removing(db, this.user), "unresolved");
    const proof = await this.host.provenance(db, this.host.scope, origin);
    requireEvidence(proof?.complete === true && Array.isArray(proof.sources) && Array.isArray(proof.peers), "unavailable");
    this.bounded(proof, proof.sources.length + proof.peers.length);
    const valid = (value: unknown): value is string =>
      typeof value === "string" && !!value.trim() && value.isWellFormed() && !value.includes("\0");
    const place = async (chat: string | undefined, kind: string, item = "") => {
      requireEvidence(chat === undefined || valid(chat), "unavailable");
      await db.run(
        'INSERT INTO evidence_retention ("user", destination, origin, kind, item) VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING',
        [this.user, this.path, chat ?? "", kind, item],
      );
    };
    await place(this.scope.chat, "placement");
    if (this.scope.path.turn !== undefined) {
      requireEvidence(valid(this.scope.path.turn), "unavailable");
      await place(this.scope.chat, "turn", this.scope.path.turn);
    }
    for (const source of proof.sources) {
      requireEvidence(source && Object.hasOwn(source, "chat"), "unavailable");
      if ("item" in source) {
        requireEvidence(["turn", "session", "job", "run"].includes(source.kind) && valid(source.item), "unavailable");
        await place(source.chat, source.kind, source.item);
      } else {
        requireEvidence(["scope", "notes", "suggestions", "files"].includes(source.kind), "unavailable");
        await place(source.chat, source.kind);
      }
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
      await place(peer.chat, "session", peer.session);
      await db.run('INSERT INTO evidence_peer ("user", store, generation) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [this.user, peer.store, peer.generation]);
    }
    requireEvidence(
      (await db.run('DELETE FROM evidence_unplaced WHERE "user" = $1 AND source = $2 AND record = $3', [this.user, origin.table, Number(row)])).changes === 1,
      "unavailable",
    );
  }

  async write(db: PgTx, signal?: AbortSignal): Promise<void> {
    requireEvidence(db.inTransaction);
    await this.check("write", this.scope, signal, undefined, db);
  }

  protected addressed(ref: Ref) {
    return ref.space === this.scope.path.space && !!ref.id && !!ref.kind && !!ref.rev && !!ref.digest;
  }

  async visible(ref: Ref, recipient = this.host.recipient, db: PgQueryable = this.db): Promise<boolean> {
    return this.addressed(ref) && (await this.host.visible(db, this.scope, recipient, ref)) === true;
  }

  bounded(value: unknown, rows = 1): void {
    requireEvidence(rows <= this.host.rows && Buffer.byteLength(encode(value)) <= this.host.bytes, "unavailable");
  }

  // Call before every corresponding owner, grant, definition, source or lineage mutation.
  // Pin lookup is shared across principals, even though their projections are separate.
  async guard(db: PgTx, resources: readonly string[], own?: number, readOnly = false): Promise<void> {
    await this.write(db);
    const sql = 'SELECT 1 FROM effect_pin WHERE "user" = $1 AND space = $2 AND resource = $3 AND intent <> $4'
      + (readOnly ? " AND exclusive = 1 LIMIT 1" : " LIMIT 1");
    for (const resource of resources) {
      requireEvidence(!(await db.get(sql, [this.user, this.space, resource, own ?? -1])), "unresolved");
    }
  }

  async guardBranch(db: PgTx): Promise<void> {
    await this.write(db);
    requireEvidence(!(await db.get('SELECT 1 FROM effect_pin WHERE "user" = $1 AND space = $2 LIMIT 1', [this.user, this.space])), "unresolved");
  }

  intentKey(intent: Pick<EffectIntent, "op" | "index">): [string, string, string, number] {
    requireEvidence(!!intent.op && Number.isSafeInteger(intent.index) && intent.index >= 0);
    return [this.user, this.owner, intent.op, intent.index];
  }
}
