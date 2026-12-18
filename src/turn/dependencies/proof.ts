// §5.continuity, §5.delivery. Compare a chosen, immutable attempt with its
// authorized WorkBridge projection. A notification itself proves nothing.
import type { PgQueryable } from "../../app";
import { createHash } from "node:crypto";
import type { Basis, Delivery, EffectIntent, PieceSummary, Ref, SubmissionTarget, TrustedChatScope, WorkRef } from "../../app/host-contracts";
import type { DependencyCommand, DependencyEdit, DependencyFailure, DependencySelection, DependencyTarget, DependencyView } from "../../shared/api/dependencies";
import type { EvidenceService } from "../evidence";
import type { AppConfig } from "../../app/config";
import { isRecord } from "../../shared/json";

export class DependencyError extends Error {
  constructor(readonly code: DependencyFailure) { super(code); }
}

export function requireChoice(condition: unknown, code: DependencyFailure): asserts condition {
  if (!condition) throw new DependencyError(code);
}

// Same compact lexical ordering as the evidence and effect journals.
export function dependencyDigest(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value, (_, v: unknown) =>
    isRecord(v) ? Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]])) : v)).digest("hex");
}

export type DependencyAction = "list" | "set" | "reconsider" | "draft.accept" | "draft.edit" | "reply.release" | "retry";
export type DependencyCut = {
  scope: TrustedChatScope;
  reader: string;
  incarnation: string;
  run: string;
  // Original H work and hold-set revision from the admitted operation.
  work: WorkRef;
  holdRev: string;
  node: string;
  head: string | null;
  input: Ref;
  // Revision of this authorized beat query, including membership and projected work.
  stamp: string;
  paused: boolean;
};

export type DependencyDecision = DependencyTarget & Placement & {
  id: string;
  producer: WorkRef & { piece: string };
  versionRef: Ref;
  stage: DependencySelection["stage"];
  mode: "required" | "reference";
  minimum: Ref;
  reasonRef: Ref;
  sourceRefs: Ref[];
  state: DependencyView["state"];
  decisionRev: string;
  // Extra fields are serialized by EvidenceService.depend with the decision.
  choice: DependencyEdit;
  selection: DependencySelection;
  cut: DependencyCut;
  basis: Basis;
  at: number;
  result: Ref | null;
  request: string | null;
  receipt: Ref | null;
  saved: Pick<DependencyView, "result" | "freshness" | "backgroundMs" | "inputToReleaseMs" | "waitMs">;
};

export type Placement = { anchor: string; submission: SubmissionTarget; versionEvent: string; store: string };

export type DependencyProof = Placement & {
  // The selected version must belong to the actual attempt, even after
  // subsequent transitions moved the piece's live revision.
  versionRef: Ref;
  attempt: WorkRef & { piece: string };
  head: PieceSummary;
  basis: Basis;
  minimum: Ref;
  resultHandle: string | null;
  started: number | null;
};

export type ReceivingStage = Exclude<DependencySelection["minimum"], "result">;
export type ReceivingRequest = {
  event: string;
  work: WorkRef & { piece: string };
  reader: string;
  incarnation: string;
  conversation: string;
  request: string;
  input: Ref;
  delivery: Delivery;
  // Immutable attributed observation of this exact request part.
  receipt: Ref;
  at: number;
};

export type DependencyBudget = { rows: number; bytes: number };

export interface DependencyHost {
  evidence: EvidenceService;
  limits(): Pick<AppConfig["workers"], "readBytes" | "readSources"> & { pageRows: number; pageBytes: number };
  // Look up the authenticated operation and its effective grant independently.
  // Undefined denies access, including during shutdown and on an invisible path.
  currentCut(db: PgQueryable, action: DependencyAction, target: DependencyTarget): DependencyCut | undefined | Promise<DependencyCut | undefined>;
  // The harness digest also covers the Pi identity, approvals and resolved
  // target. Compare the independently approved operation arguments separately.
  approved(db: PgQueryable, command: DependencyCommand): boolean | Promise<boolean>;
  admission(db: PgQueryable, action: "set" | "reconsider"): EffectIntent | undefined | Promise<EffectIntent | undefined>;
  resolve(db: PgQueryable, cut: DependencyCut, handle: string): Ref | undefined | Promise<Ref | undefined>;
  disclose(db: PgQueryable, cut: DependencyCut, decision: DependencyDecision): boolean | Promise<boolean>;
  proof(db: PgQueryable, cut: DependencyCut, selected: DependencySelection, budget: DependencyBudget): DependencyProof | undefined | Promise<DependencyProof | undefined>;
  receiving(db: PgQueryable, cut: DependencyCut, proof: DependencyProof, stage: ReceivingStage, budget: DependencyBudget): ReceivingRequest | undefined | Promise<ReceivingRequest | undefined>;
  // Stage invalidation in the host's existing durable outbox, then notify
  // passive listeners only after the writer has committed.
  decision(db: PgQueryable, row: DependencyDecision): undefined | Promise<undefined>;
  wake(target: DependencyTarget, revision: string): void;
}

export function same(a: unknown, b: unknown): boolean {
  return dependencyDigest(a) === dependencyDigest(b);
}

export function validRef(ref: Ref, space: string): boolean {
  return ref.space === space && [ref.kind, ref.id, ref.rev, ref.digest].every(s => typeof s === "string" && s.trim() !== "");
}

export async function current(host: DependencyHost, action: DependencyAction, target: DependencyTarget, db: PgQueryable = host.evidence.db): Promise<DependencyCut> {
  const { scope, host: binding } = host.evidence;
  const cut = await host.currentCut(db, action, target);
  requireChoice(cut && same(cut.scope, scope) && cut.reader === binding.recipient && cut.reader && cut.incarnation
    && scope.principal && scope.user && scope.host && scope.generation && scope.path.epoch && scope.path.branch
    && validRef(scope.grant, scope.path.space) && validRef(cut.input, scope.path.space), "forbidden");
  const { user, chat, session, turn, path } = cut.scope;
  requireChoice(turn && path.turn === turn && path.attempt && target.scene === path.scene && target.beat
    && cut.work.assignment && cut.work.attempt === path.attempt && cut.holdRev
    && path.input === target.consumingInput && cut.input.id === path.input && cut.stamp && cut.node && cut.run, "stale");
  // An open turn may be on a swipe prefix. The host proves the visible
  // prefix and epoch, and we verify the exact store and ledger identities.
  const match = await db.get(
    `SELECT 1 FROM chat c
     JOIN turn t ON t."user" = c."user" AND t.chat = c.id AND t.id = $3
     JOIN session s ON s."user" = t."user" AND s.chat = c.id AND s.id = $4
     JOIN turn_ledger l ON l."user" = t."user" AND l.turn = t.id AND l.chat = c.id AND l.session = s.id
     JOIN turn_run r ON r."user" = t."user" AND r.id = $5 AND r.turn = t.id AND r.chat = c.id AND r.session = s.id
     WHERE c."user" = $1 AND c.id = $2 AND c.deleted IS NULL AND c.head IS NOT DISTINCT FROM $6
       AND r.id = (SELECT id FROM turn_run WHERE "user" = r."user" AND turn = r.turn ORDER BY received DESC, id DESC LIMIT 1)
       AND t.node = $7 AND s.scene = $8 AND t.status NOT IN ('joined', 'dropped')
       AND ($9::boolean OR (t.status = 'open' AND r.status = 'running' AND r.ended IS NULL AND r.released IS NULL
         AND s.closed_by IS NULL AND l.released_at IS NULL))`,
    [user, chat, turn, session, cut.run, cut.head, cut.node, target.scene, action === "list"],
  );
  requireChoice(match, "stale");
  if (action !== "list") requireChoice(!cut.paused, "unavailable");
  requireChoice(
    (await host.evidence.visible(cut.input, host.evidence.host.recipient, db))
    && (await host.evidence.compare({ scope: path, sources: [cut.input], contracts: [], reads: [] }, db)).status === "current",
    "stale",
  );
  return cut;
}

export function selected(proof: DependencyProof, selection: DependencySelection): boolean {
  const { head, attempt } = proof;
  return proof.versionRef.rev === selection.version && head.id === selection.piece && head.assignment === selection.assignment
    && attempt.assignment === selection.assignment && attempt.piece === selection.piece && attempt.attempt === selection.attempt
    && !!head.current && !!head.current.generation && !!head.current.submission && !!proof.anchor
    && head.current.attempt === selection.attempt && head.current.piece === selection.piece
    && same(head.current, proof.submission) && head.detail.id === head.id && head.detail.rev === head.rev
    && proof.versionRef.kind === "piece" && proof.versionRef.id === head.id
    && (head.rev !== selection.version || same(head.detail, proof.versionRef));
}

function delivered(cut: DependencyCut, proof: DependencyProof, minimum: ReceivingStage, read: ReceivingRequest): boolean {
  const { delivery: d } = read;
  if (!same(read.work, proof.attempt) || read.reader !== cut.reader || read.incarnation !== cut.incarnation
    || !same(read.input, cut.input) || !read.request || !read.conversation || d.request !== read.request
    || d.recipient !== read.reader || d.conversation !== read.conversation || !same(d.source, proof.head.result?.result)
    || d.form !== "whole" || d.unit !== "utf16" || !Number.isSafeInteger(d.size) || d.size <= 0 || d.status !== minimum
    || !d.span?.part || !Number.isSafeInteger(d.span.from) || d.span.from < 0 || !Number.isSafeInteger(d.span.to)
    || d.span.to - d.span.from !== d.size || d.span.digest !== d.source.digest) return false;
  const marks = [d.offeredSeq, d.placedSeq, d.visibleSeq];
  if (minimum !== "request-visible") marks.push(d.sentSeq);
  if (minimum === "response" || d.responseSeq) marks.push(d.responseSeq);
  if (minimum === "acknowledged") marks.push(d.acknowledgedSeq);
  let last = 0n;
  for (const mark of marks) {
    if (!mark || !/^[1-9][0-9]*$/.test(mark) || BigInt(mark) <= last) return false;
    last = BigInt(mark);
  }
  return true;
}

export type Observation = Pick<DependencyView, "state" | "request" | "result"> & {
  receipt: Ref | null; observation: string | null; ended: number | null;
};
export async function observe(host: DependencyHost, cut: DependencyCut, row: Omit<DependencyDecision, "saved">, proof: DependencyProof | undefined,
  budget: DependencyBudget, charge: (read: ReceivingRequest) => void, db: PgQueryable = host.evidence.db): Promise<Observation> {
  const empty = { request: null, result: null, receipt: null, observation: null, ended: null };
  if (row.state === "removed") return { ...empty, state: "removed" };
  if (!same(row.cut.scope, cut.scope) || !same(row.cut.input, cut.input) || row.cut.reader !== cut.reader
    || row.cut.incarnation !== cut.incarnation) return { ...empty, state: "superseded" };
  if (!proof || !selected(proof, row.selection) || !same(row.versionRef, proof.versionRef) || !same(row.minimum, proof.minimum)
    || row.anchor !== proof.anchor || !same(row.submission, proof.submission)
    || !same(row.producer, proof.attempt) || !same(row.basis, proof.basis)
    || proof.head.freshness !== "current") return { ...empty, state: "stale" };
  const basis = { ...row.basis, sources: [...row.basis.sources, cut.input, proof.head.detail, row.versionRef, row.reasonRef, row.minimum, ...row.sourceRefs] };
  if ((await host.evidence.compare(basis, db)).status !== "current") return { ...empty, state: "stale" };
  const { head } = proof;
  if (head.state === "failed" || head.state === "cancelled" || head.state === "refused") return { ...empty, state: "failed", ended: head.changed };
  if (head.state !== "completed") return { ...empty, state: row.result ? "stale" : "pending" };
  const end = head.result;
  if (!end || !validRef(end.result, cut.scope.path.space) || end.provisional || !same(end.work, proof.attempt) || !proof.resultHandle
    || (row.result && !same(row.result, end.result)) || !(await host.evidence.visible(end.result, host.evidence.host.recipient, db))
    || (await host.evidence.compare({ ...basis, sources: [...basis.sources, end.result] }, db)).status !== "current") {
    return { ...empty, state: "stale" };
  }
  if (row.selection.minimum === "result") return { ...empty, result: proof.resultHandle, state: "satisfied", ended: head.changed };
  const read = await host.receiving(db, cut, proof, row.selection.minimum, budget);
  if (read) charge(read);
  if (!read || !delivered(cut, proof, row.selection.minimum, read) || !validRef(read.receipt, cut.scope.path.space) || !(await host.evidence.visible(read.receipt, host.evidence.host.recipient, db))
    || (row.request && (row.request !== read.request || !same(row.receipt, read.receipt)))
    || (await host.evidence.compare({ ...basis, sources: [...basis.sources, read.receipt] }, db)).status !== "current") {
    return { ...empty, state: row.request ? "stale" : "pending" };
  }
  return { state: "satisfied", request: read.request, result: proof.resultHandle, receipt: read.receipt,
    observation: dependencyDigest(read), ended: read.at };
}
