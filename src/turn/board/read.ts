// §5.3. Each Stock read runs under the lane's current grant, including a
// historical generation. The caller generation on TrustedRunScope stays intact.
import type { Database } from "bun:sqlite";
import type {
  EvidenceApi, PageRequest, ReadRange, RunHead, RunScope, Target, TracePage, TraceSummary,
  TrustedRunScope, WatchesApi,
} from "rp-harness/contract";
import type { CallAuth } from "../../app";
import type { BoardKey, BoardRange, BoardRead, BoardRow, BoardRun } from "../../shared/board";
import { EvidenceError, requireEvidence, same } from "../evidence/scope";
import type { TurnTrace } from "../trace";
import type { BoardBinding, BoardProjection, BoardSnapshot, ReadTarget } from "./binding";
import type { Candidate, Cursor } from "./inventory";

export interface BoardSources {
  db: Database;
  trace: Pick<TurnTrace, "legacyFolder">;
  watches: Pick<WatchesApi, "runHeads" | "tracePage" | "streamRange">;
  evidence?: Pick<EvidenceApi, "range">;
}

export interface Filter {
  from: number;
  seqs?: number[];
  agent?: string;
}

export type Range = { from: number; to: number; cursor?: string } & (
  | { seq: number; rev: string; field: BoardRange["field"] }
  | { agent: string; call: number; attempt: number; field: "text" | "thinking" }
);

export const size = (value: unknown) => Buffer.byteLength(JSON.stringify(value));

function shown(text: string | undefined, chars: number) {
  return chars && text ? text.slice(0, chars).replace(/[\uD800-\uDBFF]$/, "") : undefined;
}

function belongs(scope: RunScope, actual: RunScope) {
  return scope.user === actual.user && scope.chat === actual.chat && scope.turn === actual.turn && scope.session === actual.session;
}

// Stock returns either material or a run of missing units. A continuation
// starts exactly at the end of that segment and keeps the original upper bound.
function covered(range: ReadRange, end: number): boolean {
  const { from, to, text, total, missing, next, cursor } = range;
  if (!Number.isSafeInteger(to) || !range.revision || !Array.isArray(missing)
    || total !== undefined && (!Number.isSafeInteger(total) || total < to)) return false;
  const stop = Math.min(end, total ?? end);
  if (next === undefined ? cursor !== undefined || to !== stop : !cursor || next !== to || to <= from || to >= stop) return false;
  if (text !== undefined) return typeof text === "string" && !missing.length && text.length === to - from
    && !/[\uD800-\uDFFF]/u.test(text);
  let at = from;
  for (const gap of missing) {
    if (!gap || gap.from !== at || !Number.isSafeInteger(gap.to) || gap.to <= at || gap.to > to) return false;
    at = gap.to;
  }
  return at === to;
}

// Enumerate the public fields. A private source, receipt or grant cannot ride
// along on a summary or the scope of a live projection.
export function summary(key: BoardKey, row: TraceSummary, chars: number): BoardRow {
  const { seq, at, kind, agent, attempt, call, usage, lifecycle, detail, truncated } = row;
  return {
    ...key, seq, at, kind, agent, attempt, call, usage, lifecycle, detail, truncated, gist: shown(row.gist, chars),
    ...("callId" in row ? { callId: row.callId, invocation: row.invocation } : {}),
    ...(kind === "tool_ended" ? { result: row.result } : {}),
  };
}

export class BoardReader {
  constructor(
    readonly sources: BoardSources, readonly binding: BoardBinding, readonly pin: BoardSnapshot,
    readonly auth: CallAuth, readonly signal: AbortSignal,
  ) {}

  check() {
    this.signal.throwIfAborted();
    requireEvidence(this.pin.current(), "stale");
  }

  async read<T>(candidate: Candidate, access: Pick<ReadTarget, "depth" | "field" | "operation" | "parts">, call: (scope: TrustedRunScope) => Promise<T>) {
    this.check();
    const { run, generation, scope } = candidate;
    const result = await this.binding.authority.read(this.auth, {
      ...access, rev: generation, kind: "run", id: run, run, generation, session: scope.session, turn: scope.turn, chat: scope.chat ?? null,
    }, this.signal, async trusted => {
      this.check();
      requireEvidence(belongs(scope, trusted) && trusted.user === this.auth.user && trusted.path.space === this.pin.path.space
        && trusted.path.branch === this.pin.path.branch && trusted.path.epoch === this.pin.path.epoch, "forbidden");
      const result = await call(trusted);
      this.check();
      return result;
    });
    this.check();
    return result;
  }

  async heads(scope: TrustedRunScope, run: string, cursor?: string) {
    const { watches } = this.sources;
    if (!watches.runHeads) throw new EvidenceError("unavailable");
    this.check();
    const page = await watches.runHeads(scope, run, {
      limit: 1, scan: 1, bytes: Math.floor(this.binding.limits.boardReadBytes / 2), signal: this.signal, cursor,
    });
    this.check();
    requireEvidence(same(page.scope, scope.path) && page.epoch === scope.path.epoch && page.generation === scope.generation
      && page.items.length + page.gaps.length <= 1 && page.items.every(h => h.run === run && !!h.generation), "stale");
    return page;
  }

  async traces(target: Target, request: PageRequest<number>): Promise<TracePage> {
    const { watches } = this.sources;
    if (!watches.tracePage) throw new EvidenceError("unavailable");
    this.check();
    const page = await watches.tracePage(target, { ...request, signal: this.signal });
    this.check();
    requireEvidence(page.run === target.run && page.generation === target.generation && same(page.scope, target.scope.path)
      && page.epoch === target.scope.path.epoch && page.items.length <= (request.limit ?? 0), "stale");
    // Each visited slot may also explain a preceding sequence hole.
    if (page.gaps.length + page.items.length > 2 * (request.scan ?? 0) || (page.next?.length ?? 0) > (request.bytes ?? 0)) {
      return { ...page, gaps: [], items: [], more: false, next: undefined, unavailable: "overloaded", through: null };
    }
    let prior = request.after ?? 0;
    for (const row of page.items) {
      requireEvidence(row.run === target.run && row.seq > prior && row.seq <= (page.through ?? 0)
        && (request.agent === undefined || row.agent?.id === request.agent) && (!request.seqs || request.seqs.includes(row.seq)), "stale");
      prior = row.seq;
    }
    if (page.unavailable) requireEvidence(!page.more && !page.items.length, "stale");
    if (page.more) requireEvidence(page.next && page.through !== null && page.next !== request.cursor, "stale");
    return page;
  }

  run(scope: TrustedRunScope, key: BoardKey, c: Candidate, info: BoardProjection, head?: RunHead): BoardRun {
    const { what, live, previousRun, usage, reply, progress, legacy } = info;
    if (live) requireEvidence(!legacy && live.generation === key.generation && live.run === key.run && live.what === what &&
      belongs(scope, live.scope) && head?.state !== "ended", "stale");
    const { traceShownChars } = this.binding.limits;
    const asking = live?.asking?.map(({ id, run, agent, at, call, rev, text, attach }) => {
      requireEvidence(run === key.run, "stale");
      return { id, agent, at, call, rev, attach, size: text.length, preview: shown(text, traceShownChars) };
    });
    const waits = live?.waits?.map(({ id, run, scope: where, since, rev, ended, agent, reason }) => {
      requireEvidence(run === key.run && belongs(scope, where), "stale");
      return { id, since, rev, ended, agent, reason };
    });
    return {
      ...key, what, activity: live ? info.activity : undefined, path: info.attempt ? { ...scope.path, attempt: info.attempt } : scope.path,
      source: live ? "live" : legacy ? "legacy" : "history",
      rev: head?.rev ?? legacy?.revision, liveRev: live?.rev, turn: c.turn ?? key.scope.turn, kind: info.kind ?? c.kind,
      started: live?.started ?? info.started, ended: info.ended,
      state: head?.state ?? (live ? "active" : info.ended !== undefined ? "ended" : "unknown"),
      previousRun, usage, reply, progress, sessions: live?.sessions ?? info.sessions, held: live?.held,
      agents: live?.agents, holds: live?.holds, waiting: live?.waiting, asking, waits: info.waits ?? waits,
    };
  }

  async rows(target: Target, key: BoardKey, filter: Filter, scan: number, prior: Cursor["trace"], page: BoardRead, head?: RunHead) {
    const { from, agent, seqs } = filter;
    const { boardReadBytes, traceShownChars } = this.binding.limits;
    const last = seqs?.at(-1);
    const cut = last === undefined ? head?.high ?? undefined : Math.min(last, head?.high ?? last);
    const part = await this.traces(target, {
      fields: "summary", after: from - 1, at: cut === undefined ? undefined : Math.max(from - 1, cut),
      agent, seqs, cursor: prior?.cursor, bytes: Math.floor(boardReadBytes / 2), scan, limit: scan,
    });
    const { asOf, oldest, high, through, epoch } = part;
    if (prior && !part.unavailable) requireEvidence(asOf === prior.asOf && (through === null || through > prior.through)
      && part.items.every(r => r.seq > prior.through), "stale");
    if (part.unavailable && page.runs[0]?.source === "live") {
      // The head and the live intake cannot authorize a refused child.
      page.runs.length = page.streamHeads.length = 0;
      page.gaps = [{ reason: part.unavailable }];
      return;
    }
    page.watermarks.push({ ...key, asOf, oldest, high, through, epoch });
    if (part.unavailable) page.gaps.push({ ...key, reason: part.unavailable });
    for (const { from, to, reason } of part.gaps) {
      // Stock uses equal endpoints for a single missing index slot. Board
      // spans are half-open, including a damaged slot at the requested seek.
      requireEvidence(Number.isSafeInteger(from) && Number.isSafeInteger(to) && from > 0 && to >= from, "stale");
      page.gaps.push({ ...key, from, to: from === to ? from + 1 : to, reason });
    }
    const view = page.runs[0];
    for (const row of part.items) {
      page.rows.push(summary(key, row, traceShownChars));
      const life = row.lifecycle;
      if (!view || !life) continue;
      // Only a lifecycle row bound to this generation can supply these times.
      if (life.kind === "run_started" || life.kind === "resumed" && "run" in life) {
        view.what = life.run;
        view.started ??= row.at;
        if (life.kind === "resumed") view.previousRun = life.previousRun;
      } else if (life.kind === "run_ended") {
        view.ended = row.at;
        view.state = "ended";
      }
    }
    if (!part.more && !part.unavailable && seqs) {
      // A seek ending inside a hole has no following slot from which the
      // source can infer the gap. Only report the requested suffix.
      const scanned = through ?? prior?.through ?? from - 1;
      for (const seq of seqs) if (seq > scanned) {
        page.gaps.push({ ...key, reason: high !== null && seq > high ? "absent" : "unknown", from: seq, to: seq + 1 });
      }
    }
    if (part.more) {
      requireEvidence(through !== null && through > (prior?.through ?? from - 1), "stale");
      return { cursor: part.next, asOf, through };
    }
  }

  async range(c: Candidate, request: Range): Promise<BoardRange> {
    const { from, to, field, cursor } = request;
    const { run, generation } = c;
    requireEvidence(generation && [from, to].every(Number.isSafeInteger) && from < to);
    const { boardReadRows: scan, boardReadBytes: bytes } = this.binding.limits;
    const { watches, evidence } = this.sources;
    const budget = { scan: "seq" in request ? scan - 1 : scan, bytes: Math.floor(bytes / 2), cursor, signal: this.signal };
    const identity = "seq" in request ? { seq: request.seq } : { agent: request.agent, call: request.call, attempt: request.attempt };
    const blank = (unavailable: BoardRange["unavailable"]): BoardRange => ({
      ...identity, run, generation, scope: this.pin.path, epoch: this.pin.path.epoch, revision: "seq" in request ? request.rev : "",
      field, from, to: from, missing: [], unavailable,
    });
    const resolve = async () => {
      if ("seq" in request) {
        const { seq, rev } = request;
        requireEvidence(Number.isSafeInteger(seq));
        if (!watches.tracePage || !evidence) return blank("unavailable");
        if (budget.scan < 1) return blank("overloaded");
        // Resolve the immutable reference under a summary lease, then acquire
        // detail authority for that exact reference and field.
        const page = await this.read(c, { depth: "summary", operation: "trace-page" }, async scope => {
          const info = await this.pin.project(scope, run, generation);
          this.check();
          if (!info || info.legacy) return;
          return this.traces({ scope, run, generation }, { fields: "summary", seqs: [seq], after: seq - 1, at: seq, limit: 1, scan: 1, bytes: budget.bytes });
        });
        if (!page) return blank("unavailable");
        if (page.unavailable) return blank(page.unavailable);
        const row = page.items[0];
        if (!row) return blank(page.gaps[0]?.reason ?? (page.high !== null && seq > page.high ? "absent" : "unknown"));
        const ref = row.detail;
        if (!ref) return blank("unavailable");
        if (ref.rev !== rev || ref.space !== page.scope.space || ref.kind !== "trace" || ref.part !== undefined || ref.digest !== rev) return blank("stale");
        const entry = row.truncated?.find(entry => entry.field === field && same(entry.ref, ref));
        if (!entry) return blank("absent");
        return this.read(c, { depth: "detail", field, operation: "trace-detail", parts: ref }, async scope => {
          if (!same(page.scope, scope.path)) return blank("stale");
          const range = await evidence.range(scope, ref, field, { ...budget, from, to });
          this.check();
          if (!range.unavailable && range.revision !== rev) return blank("stale");
          if (!range.unavailable && range.total !== entry.size) return blank("unreadable");
          return checked(scope, range);
        });
      }
      const { agent, call, attempt } = request;
      requireEvidence([call, attempt].every(Number.isSafeInteger));
      return this.read(c, { depth: "detail", field, operation: "stream", parts: [agent, call, attempt] }, async scope => {
        const info = await this.pin.project(scope, run, generation);
        if (!info || info.legacy || !watches.streamRange) return blank("unavailable");
        this.check();
        const stream = await watches.streamRange({ scope, run, generation }, agent, call, attempt, request.field, from, to, budget);
        this.check();
        if (stream.run !== run || stream.agent !== agent || stream.call !== call || stream.attempt !== attempt) return blank("stale");
        return checked(scope, stream);
      });
    };
    const checked = (scope: TrustedRunScope, range: ReadRange): BoardRange => {
      this.check();
      if (range.generation !== generation || !same(range.scope, scope.path) || range.epoch !== scope.path.epoch
          || range.field !== field || range.from !== from || range.to > to || range.to < from) return blank("stale");
      if (range.unavailable) return blank(range.unavailable);
      const { epoch, revision, text, total, missing, next } = range;
      if (missing?.length > budget.scan || text !== undefined && text.length > bytes || (range.cursor?.length ?? 0) > bytes) return blank("oversize");
      if (!covered(range, to)) return blank("unreadable");
      if (range.cursor && size([c, { ...request, from: next, cursor: range.cursor }]) > bytes) return blank("oversize");
      const result = { ...identity, run, generation, scope: scope.path, epoch, revision, field, from, to: range.to,
        text, total, missing, next, cursor: range.cursor };
      return size(result) <= bytes ? result : blank("oversize");
    };
    return resolve();
  }
}
