// CORE §§3.1, 5.4, 7.2. Match branch and world mysteries inside the same write fence as the claim.
import type { ProtectedUnknownLock } from "../types";
import { kernelValidators } from "../types";
import { mutate, type WriteRequest } from "../cow/write";
import { lineage, readCut, type Cut, type Database, type Scope } from "../cow/read";

export class ProtectedUnknownLockedError extends Error {
  readonly status = 409;
  readonly code = "protected_unknown_locked";
  readonly diagnostic = "ERR_PROTECTED_UNKNOWN_VIOLATION";
  constructor(readonly lockId: string) {
    super("This question is still protected.");
    this.name = "ProtectedUnknownLockedError";
  }
}

// Resolve first, then filter. A release in a child shadows its frozen parent.
export function lockRevisions(sql: Database, cut: Cut, lockId?: string, after?: string) {
  return sql`
      SELECT DISTINCT ON (u.lock_id) u.* FROM rpe_v5.rpe_protected_unknown u
      LEFT JOIN (${lineage(sql, cut)}) l USING(branch_id)
      WHERE u.world_id=${cut.worldId} AND ((u.branch_id='' AND u.state_seq<=${cut.seq}) OR u.state_seq<=l.max_seq)
        ${lockId !== undefined ? sql`AND u.lock_id=${lockId}` : sql`AND u.lock_id>${after ?? ""}`}
      ORDER BY u.lock_id,(u.branch_id=${cut.branchId}) DESC,l.ord DESC NULLS LAST,u.state_seq DESC`;
}

function activeLocks(sql: Database, cut: Cut, lockId?: string, after?: string) {
  return sql`SELECT * FROM (${lockRevisions(sql,cut,lockId,after)}) current_locks WHERE status='locked' ORDER BY lock_id LIMIT 100`;
}

const normalize = (s: string) => s.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const tentative = /\b(?:whether|if|wonder\w*|suspect\w*|speculat\w*|perhaps|maybe|possibly|might|could|would|may|rumou?rs?|theory|guess\w*|allegedly|investigat\w*|question\w*|ask\w*|search\w*|examin\w*|discuss\w*|mention\w*|talk\w* about|speaking about|looking into|look into|trying to|not|unknown|unresolved)\b/u;
const predicate = /\b(?:is|are|am|was|were|did|killed|murdered|slew|slayed|assassinated|poisoned|stabbed|shot|stole|betrayed|took|hid|caused|committed|responsible|proves?|confirms?|reveals?|confessed|turns out|really|actually|resolved)\b/u;
const filler = /^(?:the|a|an|by|to|of|in|at|for|and|or|on|from|s|it|he|she|they|his|her|their|this|that|death|murder|true|secret|mystery|resolution)$/u;
const anchors = (text: string) => new Set(normalize(text).split(" ").filter(w =>
  w && !filler.test(w) && !predicate.test(w) && !tentative.test(w)));

function resolves(sentence: string, subject: string, forbidden: readonly string[], tagged: boolean) {
  if (sentence.includes("?")) return false;
  const claim = normalize(sentence);
  if (!claim || tentative.test(claim) || /^(?:who|what|where|when|why|how|can|do|does|did|is|was|are|were|tell me|find out|explore)\b/u.test(claim)) return false;
  const mystery = normalize(subject);
  if (claim === mystery) return false;
  const tokens = new Set(claim.split(" "));
  const overlap = (terms: Set<string>) => [...terms].filter(word => tokens.has(word)).length;
  const declarative = predicate.test(claim) || /\S\s*[:=]\s*\S/u.test(sentence);
  const homicide = /\b(?:kill\w*|murder\w*|assassin\w*|death|slew|slain|died|slayer)\b/u;
  const culprit = /\b(?:culprit|responsible|stabbed|shot|poisoned|did it|slew|slain|slayer|killer|murderer|assassin|assassinated|killed|murdered|caused the death)\b/u.test(claim);
  for (const answer of forbidden) {
    const phrase = normalize(answer);
    if (!phrase || phrase === mystery) continue;
    if ((" " + claim + " ").includes(" " + phrase + " ") && (predicate.test(phrase) || declarative || claim === phrase)) return true;
    if (declarative && (!homicide.test(phrase) || culprit) && overlap(anchors(answer)) >= 2) return true;
  }
  if (!declarative || /\b(?:clue|lead|evidence|case|trail|looking for|mentioned|about|unsolved|open question)\b/u.test(claim)) return false;
  if (/\b(?:on my mind|on their mind|still a mystery|remain\w* a mystery|no one knows|unconfirmed)\b/u.test(claim)) return false;
  // A named victim plus an asserted culprit also covers an unlisted answer.
  const topic = anchors(subject), mentioned = overlap(topic);
  if (!mentioned) return false;
  if (homicide.test(mystery) && !culprit) return false;
  return tagged || anchors(claim).size > mentioned || mentioned >= 2;
}

function mayResolve(q: { callerRole?: string; actorSeat?: string; confirmProtectedUnlock?: boolean },
  tier: ProtectedUnknownLock["lockTier"]) {
  const role = q.callerRole?.toLowerCase();
  const human = role === "owner" || role === "showrunner" || (role == null && q.actorSeat === "owner");
  return human && (tier === "cast_improv_lock" || q.confirmProtectedUnlock === true);
}

export async function checkProtectedUnknowns(sql: Database, q: Scope & {
  claimSummary: string; scopeTags?: readonly string[]; proposedName?: string; actorSeat?: string; callerRole?: string; confirmProtectedUnlock?: boolean;
}, lockedCut?: Cut) {
  const claims = [q.proposedName ?? "", q.claimSummary].flatMap(text => text.split(/[\n.!;]+|(?<=\?)|,\s*but\s+/iu));
  const tags = new Set(q.scopeTags);
  const cut = lockedCut ?? await readCut(sql, q);
  let cursor: string | undefined;
  for (;;) {
    const rows = await sql`${activeLocks(sql, cut, undefined, cursor)}`;
    for (const row of rows) {
      if (mayResolve(q,row.lock_tier)) continue;
      const tagged = row.scope_tags.some((tag: string) => tags.has(tag));
      if (claims.some(text => resolves(text, row.subject, row.forbidden_resolution_claims, tagged))) {
        return { verdict: "LOCKED_UNKNOWN" as const, lockId: String(row.lock_id),
          lockTier: row.lock_tier as ProtectedUnknownLock["lockTier"], citations: [String(row.lock_id)] };
      }
    }
    if (rows.length < 100) return { verdict: "clear" as const, citations: [] as string[] };
    cursor = rows.at(-1)!.lock_id;
  }
}

export function createProtectedUnknown(sql: Database, q: WriteRequest & {
  lock: Omit<ProtectedUnknownLock, "status" | "releasedAtTurnSeq">;
}) {
  return mutate(sql, q, "unknown.create", async (tx, c) => {
    const lock: ProtectedUnknownLock = { ...q.lock, lockTier: q.lock.lockTier ?? "hard_mystery_lock", status: "locked" };
    if (!kernelValidators.protectedUnknownLock.check(lock) || !lock.lockId.trim() || !lock.subject.trim() || lock.worldId !== c.worldId ||
        (lock.branchId !== c.branchId && (lock.branchId !== null || c.disposition === "rehearsal"))) {
      throw new Error("Invalid lock scope");
    }
    const [exists] = await tx`SELECT 1 FROM rpe_v5.rpe_protected_unknown WHERE world_id=${c.worldId} AND lock_id=${lock.lockId} LIMIT 1`;
    if (exists) throw new Error("Lock already exists");
    return { before: { lock: { ...lock, status: "released" } }, after: { lock } };
  });
}

export function releaseProtectedUnknown(sql: Database, q: WriteRequest & { lockId: string }) {
  return mutate(sql, q, "unknown.release", async (tx, c) => {
    const [row] = await tx`${activeLocks(tx, c, q.lockId)}`;
    if (!row || (row.branch_id === "" && c.disposition === "rehearsal")) throw new Error("Active lock not found");
    if (!mayResolve(q,row.lock_tier)) throw new ProtectedUnknownLockedError(q.lockId);
    const lock: ProtectedUnknownLock = { lockId: q.lockId, worldId: c.worldId, branchId: row.branch_id ? c.branchId : null,
      lockTier: row.lock_tier, subject: row.subject, scopeTags: row.scope_tags, forbiddenResolutionClaims: row.forbidden_resolution_claims,
      lockedBy: row.locked_by, status: "locked" };
    return { before: { lock }, after: { lock: { ...lock, status: "released", releasedAtStateSeq: c.headSeq, releasedAtTurnSeq: c.headTurnSeq } } };
  });
}
