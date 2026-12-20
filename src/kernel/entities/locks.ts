// CORE §3.1 and §7.2. Match branch and world mysteries inside the same write fence as the claim.
import type { ProtectedUnknownLock } from "../types";
import { kernelValidators } from "../types";
import { mutate, type WriteRequest } from "../cow/write";
import type { BranchKey, Database } from "../cow/read";

export class ProtectedUnknownLockedError extends Error {
  readonly status = 409;
  readonly code = "protected_unknown_locked";
  readonly diagnostic = "ERR_PROTECTED_UNKNOWN_VIOLATION";
  constructor(readonly lockId: string) {
    super("This question is still protected.");
    this.name = "ProtectedUnknownLockedError";
  }
}

export async function checkProtectedUnknowns(sql: Database, q: BranchKey & {
  claimSummary: string; scopeTags?: string[]; proposedName?: string;
}) {
  const claim = [q.proposedName, q.claimSummary].join(" ").replace(/\s+/gu, " ").trim();
  const [hit] = await sql`SELECT lock_id FROM rpe_v5.rpe_protected_unknown l WHERE world_id=${q.worldId}
    AND status='locked' AND (branch_id IS NULL OR branch_id=${q.branchId}
      OR EXISTS (SELECT FROM rpe_v5.rpe_branch a JOIN rpe_v5.rpe_branch b ON a.lineage_path @> b.lineage_path
        WHERE a.world_id=l.world_id AND a.branch_id=l.branch_id AND b.world_id=l.world_id AND b.branch_id=${q.branchId}))
    AND (scope_tags && ${q.scopeTags ?? []}::text[] OR EXISTS (
      SELECT FROM unnest(array_prepend(subject,forbidden_resolution_claims)) term
        WHERE trim(term)<>'' AND strpos(lower(${claim}),lower(regexp_replace(trim(term),'[[:space:]]+',' ','g')))>0))
    ORDER BY lock_id LIMIT 1`;
  return hit ? { verdict: "LOCKED_UNKNOWN" as const, lockId: String(hit.lock_id), citations: [String(hit.lock_id)] }
    : { verdict: "clear" as const, citations: [] as string[] };
}

export function createProtectedUnknown(sql: Database, q: WriteRequest & {
  lock: Omit<ProtectedUnknownLock, "status" | "releasedAtTurnSeq">;
}) {
  return mutate(sql, q, "unknown.create", async (tx, c) => {
    const lock: ProtectedUnknownLock = { ...q.lock, status: "locked" };
    if (!kernelValidators.protectedUnknownLock.check(lock) || !lock.subject.trim() || lock.worldId !== c.worldId ||
        (lock.branchId !== c.branchId && (lock.branchId !== null || c.disposition === "rehearsal"))) {
      throw new Error("Invalid lock scope");
    }
    const [exists] = await tx`SELECT 1 FROM rpe_v5.rpe_protected_unknown WHERE lock_id=${lock.lockId} LIMIT 1`;
    if (exists) throw new Error("Lock already exists");
    return { before: { lock: { ...lock, status: "released" } }, after: { lock } };
  });
}

export function releaseProtectedUnknown(sql: Database, q: WriteRequest & { lockId: string }) {
  return mutate(sql, q, "unknown.release", async (tx, c) => {
    const [row] = await tx`SELECT * FROM rpe_v5.rpe_protected_unknown WHERE lock_id=${q.lockId}
      AND world_id=${c.worldId} AND (branch_id=${c.branchId} OR (branch_id IS NULL AND ${c.disposition !== "rehearsal"}))
      AND status='locked' LIMIT 1 FOR UPDATE`;
    if (!row) throw new Error("Active lock not found");
    const lock: ProtectedUnknownLock = { lockId: q.lockId, worldId: c.worldId, branchId: row.branch_id,
      subject: row.subject, scopeTags: row.scope_tags, forbiddenResolutionClaims: row.forbidden_resolution_claims,
      lockedBy: row.locked_by, status: "locked" };
    return { before: { lock }, after: { lock: { ...lock, status: "released", releasedAtTurnSeq: c.headSeq } } };
  });
}
