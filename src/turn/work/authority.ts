// §5.delegation, §5.delivery. Only the authenticated adapter constructs these
// capabilities. They are bound to one admission, including on an outbox replay.
import type { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import type {
  AssignmentSummary, Basis, BasisCheck, Command, Delivery, EvidencePort, Harness, Receipt, Ref, ResultTarget, Selector,
  Start, SubmissionTarget, TrustedScope, WatchSpec, WorkAction, WorkEdge, WorkEvent, WorkLimits,
  WorkEventSummary, WorkMessage, WorkOrigin, WorkPort, WorkPriority, WorkRef, WorkRow,
} from "rp-harness/contract";
import { unplaced } from "../../app/retained";
import type { EvidenceScope } from "../evidence/scope";
import type { WriteQueue } from "../../app/database";
import type { WorkPress } from "../../shared/api/work";

export interface WorkBinding {
  scope: TrustedScope;
  session: string;
  incarnation: string;
  reader: string;
  store: string;
  origin: WorkOrigin;
  seat: { kind: "talk" } | { kind: "job"; job: string } | { kind: "turn"; run: string };
}

export interface WorkBounds {
  rows: number;
  bytes: number;
  scan: number;
  inputBytes: number;
  minCheckMs: number;
  maxCheckMs: number;
}

export type WorkOrder =
  | { action: "start"; start: Start }
  | { action: "join"; selector: Selector }
  | { action: "detach"; join: string }
  | { action: "subscribe"; spec: WatchSpec }
  | { action: "unsubscribe"; subscription: string }
  | { action: "steer"; recipient: string; body: Ref; priority: WorkPriority }
  | { action: "answer"; question: Ref; choice: Ref }
  | { action: "transfer"; to: string; limits: WorkLimits & { acceptance: Ref } }
  | { action: "cancel"; target: "piece" | "assignment" | "submission" }
  | { action: "resume"; cut: Ref }
  | { action: "retry"; basis: Basis };

export interface WorkPermit {
  binding: WorkBinding;
  op: string;
  order: WorkOrder;
  observed: WorkPress & { assignment: string } | null;
  basis: Basis;
  parent: WorkOrigin;
  authority: { kind: "owner" | "assistant"; intent: Ref } | { kind: "delegator"; custody: Ref };
}

export interface WorkTarget {
  parent: WorkOrigin;
  assignment: string;
  revision: string;
  piece?: string;
  current: SubmissionTarget | null;
  executor: string | null;
  custodian: string;
  custody: Ref;
}

export interface WorkOutcome {
  receipt: Receipt;
  assignment?: string;
  message?: WorkMessage;
  join?: { id: string };
  subscription?: { id: string };
  survivors?: WorkRef[];
}

export interface WorkClaim {
  identity: string;
  claim: string;
  op: string;
}

export type WorkDisclosure = AssignmentSummary | WorkRow[keyof WorkRow] | WorkEvent | WorkEventSummary | WorkOutcome;

export interface WorkProjection {
  producer(db: Database, event: WorkEvent): boolean;
  intake(db: Database, event: WorkEvent): undefined;
}

export interface WorkEvidence extends Pick<EvidencePort, "publish">, Pick<EvidenceScope, "retain" | "path"> {
  compare(basis: Basis): BasisCheck;
  delivery(db: Database, observation: Delivery): void;
}

export interface WorkHost {
  db: Database;
  writes: WriteQueue;
  harness: Required<Pick<Harness, "work">>;
  // Re-resolve the original authenticated identity, grant, active audience,
  // session incarnation, path epoch, reality and close barrier on each call.
  current(db: Database, action: WorkAction | "record" | "recipient" | "basis"): WorkBinding | null;
  settings(): WorkBounds;
  cursorKey: Uint8Array;
  evidence(projection: WorkProjection): WorkEvidence;
  recipient(db: Database, id: string): Awaited<ReturnType<WorkPort["resolveRecipient"]>>;
  edge(db: Database, edge: WorkEdge, action: WorkAction): WorkLimits | null;
  // Independent proof of the exact committed outbox item, including generation,
  // placement, attempt, audience and any observed delivery (never inferred).
  producer(db: Database, id: string): { event: WorkEvent; delivery: Delivery | null } | null;
  changed(db: Database, event: WorkEvent, through: string): undefined;
  // Authenticated ledger lookup, never derived from the submitted body.
  permit(db: Database, op: string): WorkPermit | null;
  target(db: Database, assignment: string, piece?: string): WorkTarget | null;
  approved(db: Database, permit: WorkPermit): boolean;
  receipt(db: Database, claim: WorkClaim): WorkOutcome | "pending" | "uncertain";
  visible(db: Database, action: WorkAction, item: WorkDisclosure): boolean;
  result(db: Database, assignment: string, piece: string, attempt: string, revision: string): ResultTarget | null;
}

export type WorkInvocation = {
  command: Command | Start;
  args: null | Selector | string | WatchSpec | [string, WorkLimits & { acceptance: Ref }]
    | [string, Ref, WorkPriority] | [Ref, Ref] | Ref | Basis;
  existing?: never;
};

export class WorkError extends Error {
  constructor(readonly code: "forbidden" | "stale" | "conflict" | "unavailable" | "cancelled" | "invalid" | "overloaded") {
    super(code);
  }
}

export function requireWork(value: unknown, code: WorkError["code"] = "forbidden"): asserts value {
  if (!value) throw new WorkError(code);
}

export function digest(value: unknown): string {
  return createHash("sha256").update(JSON.stringify([value], (_, v: unknown) => {
    if (typeof v === "number") requireWork(Number.isFinite(v), "invalid");
    if (!v || typeof v !== "object" || Array.isArray(v)) return v;
    return Object.fromEntries(Object.entries(v).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
  })).digest("hex");
}

export function fits(value: unknown, bytes: number): boolean {
  return Buffer.byteLength(JSON.stringify(value)) <= bytes;
}

export function limits(host: WorkHost): WorkBounds {
  const b = host.settings();
  requireWork([b.scan, b.rows, b.bytes, b.inputBytes, b.minCheckMs, b.maxCheckMs]
    .every(n => Number.isSafeInteger(n) && n > 0) && b.minCheckMs <= b.maxCheckMs, "unavailable");
  return b;
}

// Read indexed columns only. A path stamp from the in-memory store does not
// survive restart. The current host epoch also fences a rollback to the same head.
export function current(host: WorkHost, binding: WorkBinding, action: Parameters<WorkHost["current"]>[1]) {
  const db = host.db;
  const b = limits(host);
  const { scope, session, incarnation, seat, store, reader, origin } = binding;
  const { user, chat, path, generation, grant, principal } = scope;
  requireWork(Object.hasOwn(scope, "chat") && [user, scope.host, principal, session, incarnation, reader, store,
    generation, path.space, path.branch, path.epoch, grant.id, grant.rev, grant.digest].every(Boolean));
  requireWork(!unplaced(db, user), "unavailable");
  const resolved = host.current(db, action);
  requireWork(grant.space === path.space && resolved && Object.hasOwn(resolved.scope, "chat") &&
    digest(resolved) === digest(binding));
  if (origin.assignment !== undefined) requireWork(origin.piece && origin.attempt && (!origin.session || origin.session === session));
  else requireWork(origin.root.space === path.space && origin.root.rev && origin.root.digest);
  if (seat.kind === "talk") {
    requireWork(db.query("SELECT 1 FROM talk WHERE user=? AND id=? AND chat IS ?").get(user, session, chat ?? null));
  } else if (seat.kind === "job") {
    requireWork(db.query(`SELECT 1 FROM job WHERE user=? AND id=? AND chat IS ? AND turn IS ?
      AND CASE WHEN octet_length(value)<=? THEN CASE WHEN json_valid(value) THEN json_extract(value,'$.scope.session') END END=?`)
      .get(user, seat.job, chat ?? null, path.turn ?? null, b.inputBytes, session));
  } else requireWork(chat && path.turn);
  if (chat === undefined) {
    requireWork(!path.turn && !path.attempt);
    return b;
  }
  const row = db.query<{ head: string | null }, string[]>(
    "SELECT head FROM chat WHERE user=? AND id=? AND deleted IS NULL").get(user, chat);
  requireWork(chat && row);
  if (!path.turn) return b;
  const turn = db.query<{ node: string; prev: string | null; status: string }, string[]>(`
    SELECT t.node, n.prev, t.status FROM turn t JOIN path_node n ON n.user=t.user AND n.key=t.node AND n.turn=t.id
    WHERE t.user=? AND t.chat=? AND t.id=? AND t.joined IS NULL`).get(user, chat, path.turn);
  requireWork(turn && ["open", "done", "cut"].includes(turn.status), "stale");
  if (seat.kind === "turn") {
    requireWork(db.query(`SELECT 1 FROM turn_run r JOIN turn_ledger l ON l.user=r.user AND l.turn=r.turn
      AND l.chat=r.chat AND l.session=r.session JOIN session s ON s.user=r.user AND s.id=r.session AND s.chat=r.chat
      WHERE r.user=? AND r.chat=? AND r.turn=? AND r.session=? AND r.id=?
      AND r.id=(SELECT id FROM turn_run WHERE user=r.user AND turn=r.turn ORDER BY received DESC,rowid DESC LIMIT 1)`)
      .get(user, chat, path.turn, session, seat.run), "stale");
  }
  const anchor = turn.status === "open" ? turn.prev : turn.node;
  let head = row.head;
  const node = db.query<{ prev: string | null }, string[]>("SELECT prev FROM path_node WHERE user=? AND key=?");
  for (let left = b.scan; head !== anchor && head !== null && left > 0; left--) {
    const parent = node.get(user, head);
    requireWork(parent, "stale");
    head = parent.prev;
  }
  requireWork(head === anchor, "stale");
  return b;
}

export function workKey(work: WorkRef) {
  return digest([work.assignment, work.piece, work.attempt]);
}
