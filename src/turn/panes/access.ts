// §5.3–5.5. Charge the encoded page, preserve the exact reader and release
// every hold. A stale result cannot replace a selected revision after an await.
import type { ArtifactsApi, AuthorityUse, ContractsApi, Page, ReadRange, Ref, TrustedRunScope, Unavailable } from "rp-harness/contract";
import { type CallAuth, RouteError, shape } from "../../app";
import { isRecord } from "../../shared/json";
import type { PaneLocation, PaneRange } from "../../shared/panes";
import { JoinedTurnError } from "../../store";
import { nonblank } from "../evidence/journal";
import { digest, EvidenceError, requireEvidence, same } from "../evidence/scope";
import type { PaneBinding, PaneHold, PaneRequest } from "./binding";

export const id = shape.text({ blank: false });
export const opt = shape.optional(id);
export const location = {
  session: id, generation: id, space: id, branch: id, epoch: id, reality: opt, scene: opt, input: opt, attempt: opt, take: opt, turn: shape.optional(shape.turnId()),
};
export const span = { from: shape.whole({ least: 0 }), to: shape.whole({ least: 0 }), cursor: opt };
export const get = { method: "GET", access: "page", group: "live", joined: true } as const;
export const rangeReply = shape.carried<PaneRange>("PaneRange", "../panes", "A field of an immutable revision at UTF-16 offsets.",
  "a field range", (v): v is PaneRange => isRecord(v) && isRecord(v.scope) && typeof v.revision === "string"
    && typeof v.from === "number" && typeof v.to === "number" && Array.isArray(v.missing)
    && (v.next === undefined ? v.cursor === undefined : typeof v.cursor === "string"));

type Call = { auth: CallAuth; user: string; signal: AbortSignal };
type Target<T = PaneRequest> = T extends PaneRequest ? Omit<T, "location" | "rows" | "bytes"> : never;
export type Context = { hold: PaneHold; scope: TrustedRunScope; signal: AbortSignal; rows: number; bytes: number };
const size = (value: unknown) => Buffer.byteLength(JSON.stringify(value));

export function unavailable(reason: Unavailable = "unavailable"): never {
  throw new Failure(reason === "stale" || reason === "expired" ? 409 : reason === "forbidden" || reason === "absent"
    || reason === "removed" || reason === "redacted" ? 404 : 503, reason);
}
class Failure extends RouteError {}

export function reference(ref: Ref, space: string): Ref {
  const { kind, id, rev, part, digest } = ref;
  requireEvidence(ref.space === space && [kind, id, rev, digest].every(nonblank) && (part === undefined || nonblank(part)), "forbidden");
  return { space, kind, id, rev, part, digest };
}

export async function pane<T>(binding: PaneBinding | undefined, call: Call, query: PaneLocation, target: Target,
  serve: (ctx: Context) => Promise<T>): Promise<T> {
  const { auth, user, signal } = call;
  signal.throwIfAborted();
  if (!binding) unavailable();
  const { boardReadRows: rows, boardReadBytes: bytes } = binding.limits;
  if (![rows, bytes].every(n => Number.isSafeInteger(n) && n > 0)) unavailable("overloaded");
  const { space, branch, epoch, reality, scene, input, turn, attempt, take, generation, session, chat } = query;
  const path = { space, branch, epoch, reality, scene, input, turn, attempt, take };
  const location = { ...path, generation, session, chat };
  const request: PaneRequest = { location, rows, bytes, ...target };
  try {
    if (size(request) > bytes) throw new Failure(413, "oversize");
    const credential = auth.credential;
    requireEvidence(auth.user === user && auth.access === "page" && auth.listener === "tcp" && credential
      && (credential.kind === "web" || credential.kind === "page") && nonblank(credential.hash)
      && nonblank(credential.madeBy) && credential.madeBy !== "mcp server", "forbidden");
    requireEvidence([space, branch, epoch, generation, session].every(nonblank) && (!turn || chat));
    if ("range" in target) {
      const { from, to } = target.range;
      requireEvidence(Number.isSafeInteger(from) && Number.isSafeInteger(to) && from >= 0 && from <= to);
    }
    const hold = await binding.hold(auth, structuredClone(request), signal);
    if (!hold) unavailable("forbidden");
    try {
      signal.throwIfAborted();
      const scope = hold.scope;
      const pinned = digest(scope);
      requireEvidence(hold.current() && hold.requestDigest === digest(request)
        && scope.host === "rpe" && scope.user === user && nonblank(scope.principal) && hold.actor === scope.principal && Object.hasOwn(scope, "chat")
        && scope.chat === chat && scope.session === session && scope.turn === turn && !("intent" in scope), "forbidden");
      if (scope.grant.kind === "local" && !scope.path.attempt && attempt === generation) delete path.attempt;
      requireEvidence(scope.generation === generation && Object.values(scope.path).every(nonblank) && same(scope.path, path), "stale");
      reference(scope.grant, space);
      const result = await serve({ hold, scope, rows, bytes, signal });
      signal.throwIfAborted();
      requireEvidence(hold.current() && pinned === digest(scope), "stale");
      if (size(result) > bytes) throw new Failure(413, "oversize");
      return result;
    } finally { hold.release(); }
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof Failure || error instanceof JoinedTurnError) throw error;
    if (error instanceof EvidenceError) {
      if (error.code === "forbidden" || error.code === "stale") unavailable(error.code);
      if (error.code === "invalid" || error.code === "conflict") throw new RouteError(error.code === "invalid" ? 400 : 409, error.code);
    }
    unavailable();
  }
}

// Compare the actual Harness arguments with the independently admitted use.
// Only the continuation token and signal are outside the Stock action digest.
export function artifact<T>(ctx: Context, action: keyof ArtifactsApi | keyof ContractsApi, args: unknown[],
  invoke: () => Promise<T>, role?: string): Promise<T> {
  const { scope } = ctx;
  const key = { space: scope.path.space, kind: "artifact-call", id: action, rev: scope.generation,
    digest: digest([action, ...args]), part: role };
  return bound(ctx, { kind: "artifact", action, target: key }, invoke);
}

export function bound<T>(ctx: Context, expected: AuthorityUse, invoke: () => Promise<T>): Promise<T> {
  let entered = false;
  return ctx.hold.run(async use => {
    ctx.signal.throwIfAborted();
    requireEvidence(!entered && ctx.hold.current() && same(use, expected), "forbidden");
    entered = true;
    return invoke();
  }, expected);
}

function verify(ctx: Context, item: Pick<ReadRange, "scope" | "epoch" | "generation" | "unavailable">) {
  ctx.signal.throwIfAborted();
  requireEvidence(ctx.hold.current() && item.generation === ctx.scope.generation && item.epoch === ctx.scope.path.epoch
    && same(item.scope, ctx.scope.path), "stale");
  if (item.unavailable) unavailable(item.unavailable);
}

export function page<T, U>(ctx: Context, value: Page<T>, project: (row: T) => U, cursor?: string) {
  verify(ctx, value);
  requireEvidence(value.items.length <= ctx.rows && value.gaps.length <= ctx.rows
    && (value.more ? nonblank(value.next) && value.next !== cursor : value.next === undefined), "stale");
  return {
    scope: ctx.scope.path, generation: value.generation, asOf: value.asOf,
    oldest: value.oldest, high: value.high, through: value.through,
    items: value.items.map(project), gaps: value.gaps.map(({ from, to, reason }) => ({ from, to, reason })),
    more: value.more, next: value.next,
  };
}

export function range(ctx: Context, value: ReadRange, rev: string, key: string,
  requested: { from: number; to: number; cursor?: string }): PaneRange {
  verify(ctx, value);
  const { generation, revision, field, from, to, text, total, next, cursor, missing } = value;
  requireEvidence(revision === rev && field === key && from === requested.from && Number.isSafeInteger(to)
    && to >= from && to <= requested.to && (total === undefined || Number.isSafeInteger(total) && total >= to)
    && (next === undefined ? cursor === undefined && (to === Math.min(requested.to, total ?? requested.to) || missing.length)
      : next === to && next > from && next < Math.min(requested.to, total ?? requested.to) && nonblank(cursor) && cursor !== requested.cursor)
    && missing.length <= ctx.rows && missing.every(m => Number.isSafeInteger(m.from) && Number.isSafeInteger(m.to)
      && m.from >= from && m.to >= m.from && m.to <= requested.to)
    && (text === undefined ? from === to || missing.length : text.length === to - from && text.isWellFormed()), "stale");
  return { scope: ctx.scope.path, generation, revision, field, from, to, text, total, next, cursor,
    missing: missing.map(({ from, to }) => ({ from, to })) };
}
