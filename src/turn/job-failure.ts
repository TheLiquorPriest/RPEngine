// §5.7. The authenticated writer commits the digest of failedCall as the
// failed job revision only after checking the final, non-retried call.
// Each mark binds its execution revision in the immutable record digest.
import type { CallFailureKind, TracePage, TraceSummary, TrustedRunScope } from "rp-harness/contract";
import type { CallAuth, Infer, jobView } from "../app";
import { isRecord } from "../shared/json";
import type { LaneAuthority } from "./authority";
import { nonblank } from "./evidence/journal";
import { digest, same } from "./evidence/scope";
import type { Turns } from "./lane";

const failures: CallFailureKind[] = ["connection", "timeout", "overloaded", "server", "other", "credit",
  "key", "invalid", "too-long", "unmade", "refused", "restarted"];

function failure(value: unknown): value is CallFailureKind {
  return failures.some(code => code === value);
}

function hash(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
}

function positive(n: unknown): n is number {
  return typeof n === "number" && Number.isSafeInteger(n) && n > 0;
}

function mark(value: unknown): value is { seq: number; rev: string } {
  return isRecord(value) && Object.keys(value).length === 2 && positive(value.seq) && hash(value.rev);
}

function spentKey(id: string) {
  return "jobs/spent/" + (/^[A-Za-z0-9._-]+$/.test(id) && id !== "." && id !== ".." && !id.startsWith("x--")
    ? id : "x--" + Buffer.from(id).toString("hex"));
}

export async function jobFailure(turns: Turns, authority: LaneAuthority, auth: CallAuth, signal: AbortSignal,
  scope: TrustedRunScope, job: Infer<typeof jobView>, remaining: number) {
  const { id: run, target, ended } = job;
  if (job.state !== "failed" || ended === undefined || target?.job !== run || target.run !== run || !hash(target.rev)) return;
  const { generation } = target;
  const { rows, documentBytes, preview } = authority.jobReadLimits();
  // Two job and two spend seeks, two one-row trace pages and one
  // bounded head page for the issuer's generation check.
  const limit = rows - 6;
  if (limit < 1 || remaining <= 0) return;
  const { user, session, chat, turn } = scope;
  const key = spentKey(run);
  const seek = turns.store.db.query<{ value: string | null }, [number, string, string]>(
    "SELECT CASE WHEN octet_length(value)<=?1 THEN value END AS value FROM kv WHERE user=?2 AND key=?3");
  signal.throwIfAborted();
  const raw = seek.get(Math.min(documentBytes, remaining), user, key)?.value;
  if (!raw) return;
  const spent: unknown = JSON.parse(raw);
  if (!isRecord(spent) || !isRecord(spent.failedCall) || !isRecord(spent.through)
    || !same(spent.usage, job.usage) || !job.counted || !same(spent.counted, job.counted)) return;
  const proof = spent.failedCall;
  const { agent, call, attempt, error, ended: end, failed, terminal } = proof;
  if (Object.keys(proof).length !== 12 || proof.run !== run || proof.generation !== generation || !same(proof.path, scope.path)
    || !hash(proof.execution) || !nonblank(proof.member) || !nonblank(agent) || !positive(call) || !positive(attempt)
    || spent.through[agent] !== call || !failure(error) || error.length > preview
    || !mark(end) || !mark(failed) || !mark(terminal) || end.seq >= failed.seq || failed.seq >= terminal.seq
    || digest(proof) !== target.rev) return;

  // The head page carries no detail references. Reserve twice its
  // allowance for each one-row trace summary, including its envelope.
  const size = Buffer.byteLength(raw);
  const share = Math.floor((remaining - size - error.length) / 5);
  if (share <= 0) return;
  const watches = turns.harness.watches;
  const confirmed = await authority.read(auth, {
    kind: "run", operation: "trace-page", depth: "summary", id: run, run, session, turn, chat: chat ?? null, generation,
  }, signal, async reader => {
    if (!same(reader, scope)) return false;
    let cut: string | undefined;
    let lead: TraceSummary["agent"];
    for (const [kind, { seq, rev }] of [["call_ended", end], ["call_failed", failed]] as const) {
      signal.throwIfAborted();
      const page: TracePage | undefined = await watches.tracePage?.({ scope: reader, run, generation },
        { after: seq - 1, at: seq, seqs: [seq], agent, fields: "summary", limit: 1, scan: 1, bytes: 2 * share, signal });
      if (!page || page.unavailable || page.gaps.length || page.more || page.items.length !== 1
        || !same(page.scope, scope.path) || page.epoch !== scope.path.epoch || page.generation !== generation
        || page.run !== run || page.through !== seq || page.high !== terminal.seq || !page.asOf
        || cut !== undefined && page.asOf !== cut) return false;
      cut = page.asOf;
      const row: TraceSummary = page.items[0]!;
      const ref = row.detail;
      if (row.kind !== kind || row.seq !== seq || row.run !== run || row.call !== call || row.attempt !== attempt
        || row.agent?.id !== agent || row.agent.job !== run || row.agent.definition !== job.agent
        || lead && !same(lead, row.agent) || ref?.kind !== "trace" || ref.part !== undefined
        || ref.space !== scope.path.space || ref.rev !== rev || ref.digest !== rev) return false;
      lead = row.agent;
    }
    return true;
  }, { limit, bytes: share, high: terminal.seq, rev: terminal.rev });
  signal.throwIfAborted();
  if (!confirmed) return;

  // Compare in SQLite so the second seek transfers no document.
  const current = turns.store.db.query(
    "SELECT 1 FROM kv WHERE user=? AND key=? AND CASE WHEN octet_length(value)=? THEN value=? END");
  return () => {
    try { return current.get(user, key, size, raw) ? error : null; }
    catch { return null; }
  };
}
