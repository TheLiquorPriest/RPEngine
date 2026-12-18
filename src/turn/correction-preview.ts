// §5.revisions. Only the authenticated adapter resolves an opaque id to a
// revision, a reader and an indexed view of that reader's writer coverage.
import { createCipheriv, createDecipheriv, createHmac, randomBytes } from "node:crypto";
import type { AgentRef, Basis, Delivery, Ref, ToolCtx, TrustedRunScope } from "../app/host-contracts";
import type { CallAuth } from "../app/routes";
import type { EvidenceService, RevisionRecord } from "./evidence";
import { preview } from "./evidence/preview";
import type { CorrectionImpact } from "./evidence-routes";
import { digest, encode, EvidenceError, ReadBudget, requireEvidence, same, slot } from "./evidence/scope";

export type CorrectionCaller = { kind: "page"; auth: CallAuth }
  | ({ kind: "assistant" } & Pick<ToolCtx, "scope" | "agent" | "callId" | "admission"> & { run?: string });
export type CorrectionQuery = { ref: string; rev: string; cursor?: string };
type Writer = { id: string; source: Ref; recipient: string; delivery?: Delivery };
type Coverage = { active: Writer[]; owed: Writer[]; unknown: boolean };

export interface CorrectionReader {
  evidence: EvidenceService;
  selected?: CorrectionQuery;
  firstInvocation?: string;
  release?(): void;
  // Recheck the authenticated binding on every call. Change this scoped
  // stamp on any change to grants, projection, resolution or writer coverage.
  version(): string | undefined;
  revision(id: string, rev: string): Ref | undefined;
  // Synchronous indexed reads in the evidence snapshot. Return only visible
  // writer handles for this exact revision, unknown for any incomplete proof.
  coverage(source: Ref, bounds: { rows: number; bytes: number }, signal: AbortSignal): Coverage | undefined;
}

type Authenticate = (caller: CorrectionCaller, chat: string, signal: AbortSignal, query: CorrectionQuery | null) =>
  CorrectionReader | undefined | Promise<CorrectionReader | { impact: CorrectionImpact } | undefined>;
type Failure = { code: "correction_invalid" | "correction_stale" | "correction_unavailable" };
type Page = { items: [CorrectionImpact]; next: string | null };
type Link = Awaited<ReturnType<EvidenceService["previewCorrection"]>>["items"][number];

// Keep the two opaque adjacency positions and a parent edge per discovered
// node. Never cache results, permissions or caller-supplied traversal state.
type Focus = { index: number; ref: Ref; from?: string | null; to?: string | null };
type Walk = { queue: Focus[]; seen: { hash: string; parent: number; edge: string }[]; truncated: boolean };

export function correctionVersion(version: string, writer: string, stamp: string, basis: Basis, first?: string) {
  return digest([version, writer, stamp, basis, first ?? null]);
}

type AssistantPosition = {
  scope: TrustedRunScope; agent: AgentRef; first: string; store: string;
  source: Ref; version: string; rows: number; bytes: number;
};

type PositionCaller = Extract<CorrectionCaller, { kind: "page" }>
  | { kind: "assistant"; scope: ToolCtx["scope"]; agent: AgentRef; run?: string };

function bindingFor(caller: PositionCaller, first: string | undefined, scope: EvidenceService["scope"],
  host: Pick<EvidenceService["host"], "recipient" | "store" | "rows" | "bytes">,
  source: Ref, version: string) {
  const identity = caller.kind === "page" ? caller.auth
    : [caller.scope, caller.agent, first ? { first } : { run: caller.run }];
  const { recipient, store, rows, bytes } = host;
  return digest([caller.kind, identity, scope, recipient, store, source, version, rows, bytes]);
}

function position(key: Buffer, binding: string, walk: Walk): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(binding));
  const body = cipher.update(JSON.stringify(walk));
  return Buffer.concat([iv, body, cipher.final(), cipher.getAuthTag()]).toString("base64url");
}

function resume(key: Buffer, binding: string, token: string): Walk {
  try {
    const data = Buffer.from(token, "base64url");
    requireEvidence(data.toString("base64url") === token);
    const cipher = createDecipheriv("aes-256-gcm", key, data.subarray(0, 12));
    cipher.setAAD(Buffer.from(binding));
    cipher.setAuthTag(data.subarray(-16));
    return JSON.parse(Buffer.concat([cipher.update(data.subarray(12, -16)), cipher.final()]).toString());
  } catch {
    throw new EvidenceError("stale");
  }
}

function reference({ id, kind, rev, part }: Ref) {
  return { id, kind, rev, ...(part === undefined ? {} : { part }) };
}

function category({ relation, strength, related }: Link): CorrectionImpact["edges"][number]["category"] {
  if (relation === "possible_match" || strength === "candidate") return "candidate";
  if (strength === "independent") return "independent";
  if (related.unavailable || strength === "unknown") return "unknown";
  if (relation === "use" || relation === "excerpt" || relation === "derivation") return "dependent";
  return "context";
}

// Use the same indexed adjacency reader as EvidenceService.previewCorrection.
// Share one budget and cache across the root, both directions and coverage.
function snapshot(e: EvidenceService) {
  const budget = new ReadBudget(e.host);
  const cache = new Map<string, RevisionRecord | undefined>();
  async function record(ref: Ref) {
    const key = digest(ref);
    if (!cache.has(key)) {
      requireEvidence(budget.rows > 0, "unavailable");
      const row = (await e.visible(ref)) ? await e.db.get<{ body: string | null }>(
        `SELECT CASE WHEN octet_length(body)<=$1 THEN body END AS body FROM evidence_revision
         WHERE "user"=$2 AND path=$3 AND slot=$4 AND rev=$5`,
        [budget.bytes, e.user, e.path, slot(ref), ref.rev],
      ) : null;
      const r: RevisionRecord | undefined = row ? JSON.parse(budget.take(row.body)) : undefined;
      if (!row) budget.take("");
      cache.set(key, r && same(ref, r.material.source) && r.audience.includes(e.host.recipient) ? r : undefined);
    }
    return cache.get(key);
  }
  async function describe(ref: Ref) {
    const r = await record(ref);
    if (r) return { type: r.type, unavailable: !!r.unavailable || r.type === "unknown" };
  }
  async function node(ref: Ref) {
    const info = await describe(ref);
    requireEvidence(info, "unavailable");
    return { ref: reference(ref), ...info };
  }
  return { budget, describe, node, record };
}

type Snapshot = ReturnType<typeof snapshot>;

async function writers(reader: CorrectionReader, source: Ref, signal: AbortSignal, view: Snapshot) {
  const e = reader.evidence;
  const { budget } = view;
  const { rows, bytes } = budget;
  const coverage = reader.coverage(source, { rows, bytes }, signal);
  if (!coverage) return { active: [], owed: [], coverageUnknown: true };
  const count = coverage.active.length + coverage.owed.length;
  requireEvidence(count <= rows, "unavailable");
  budget.take(encode(coverage), count);
  const seen = new Set<string>();
  let coverageUnknown = coverage.unknown;
  async function project({ id, source: basis, recipient, delivery }: Writer) {
    signal.throwIfAborted();
    requireEvidence(id.trim() && !seen.has(id) && recipient.trim() && same(basis, source), "unavailable");
    seen.add(id);
    const record = await view.record(source);
    requireEvidence(record && record.audience.includes(recipient) && (await e.visible(source, recipient)), "unavailable");
    if (!delivery) {
      coverageUnknown = true;
      return { id };
    }
    requireEvidence(same(delivery.source, source) && delivery.recipient === recipient, "unavailable");
    // An observation is useful only at its exact request and latest stage.
    // Intake validates the sequence. Check the retained prefix too in case
    // an earlier stage has been pruned since the producer issued its proof.
    const stages: Delivery[] = [];
    let after = 0;
    for (;;) {
      requireEvidence(budget.rows > 0, "unavailable");
      const row = await e.db.get<{ seq: number; body: string | null }>(
        `SELECT seq, CASE WHEN octet_length(body)<=$1 THEN body END AS body FROM delivery
         WHERE "user"=$2 AND path=$3 AND id=$4 AND seq>$5 ORDER BY seq LIMIT 1`,
        [budget.bytes, e.user, e.path, delivery.id, after],
      );
      if (!row) break;
      requireEvidence(stages.length < 6 && row.seq > after, "unavailable");
      after = row.seq;
      const item: Delivery = JSON.parse(budget.take(row.body));
      requireEvidence(item.id === delivery.id && item.recipient === recipient && item.request === delivery.request
        && item.conversation === delivery.conversation && same(item.source, source)
        && item.offeredSeq === delivery.offeredSeq, "unavailable");
      stages.push(item);
    }
    const { status, form, span } = delivery;
    const [offer, admission, request, wire] = stages;
    if (!offer || offer.status !== "offered" || !same(stages.at(-1), delivery) || !(await e.host.observed(e.db, delivery))) {
      coverageUnknown = true;
      return { id };
    }
    requireEvidence(offer.form === "unknown" && offer.size === record.material.size && offer.unit === record.material.unit
      && offer.mode === record.material.mode, "unavailable");
    if (delivery.sentSeq) {
      requireEvidence(admission?.status === "admitted" && admission.form === form && admission.placedSeq === delivery.placedSeq
        && request?.status === "request-visible" && request.form === form && request.visibleSeq === delivery.visibleSeq
        && wire?.status === "transport" && wire.sentSeq === delivery.sentSeq && wire.form === form
        && span && same(wire.span, span) && request.span?.digest === span.digest && request.span.part === span.part
        && request.size === delivery.size && wire.size === delivery.size && span.to - span.from === delivery.size
        && (form === "whole") === (span.digest === source.digest), "unavailable");
    } else coverageUnknown = true;
    if (form !== "whole") coverageUnknown = true;
    return { id, delivery: { form, status } };
  }
  const active = [];
  for (const w of coverage.active) active.push(await project(w));
  const owed = [];
  for (const w of coverage.owed) owed.push(await project(w));
  return { active, owed, coverageUnknown };
}

export class CorrectionPreview {
  readonly #pageKey = randomBytes(32);
  readonly #cursorKey?: Uint8Array;

  constructor(private readonly authenticate: Authenticate, cursorKey?: Uint8Array,
    readonly choices?: (auth: CallAuth, chat: string, signal: AbortSignal) =>
      { message: string; items: { type: RevisionRecord["type"]; id: string; rev: string }[] } | undefined) {
    this.#cursorKey = cursorKey;
  }

  // Only a signed Talk position needs to survive a writer reopen. Use a
  // separate domain of the mounted authority key and keep GET pages local.
  #toolKey() {
    return createHmac("sha256", this.#cursorKey ?? this.#pageKey).update("correction_preview").digest();
  }

  // Check a requested position before signing a new Talk. The tool still
  // opens it again under the newly dispatched reader's own live projection.
  continues(cursor: string, position: AssistantPosition) {
    if (!cursor || cursor.length > position.bytes) return false;
    try {
      const { scope, agent, first, store, source, version, rows, bytes } = position;
      const { user, chat, session } = scope;
      if (!chat || scope.turn) return false;
      const binding = bindingFor({ kind: "assistant", scope: { user, chat, session }, agent }, first, scope,
        { recipient: agent.id, store, rows, bytes }, source, version);
      return resume(this.#toolKey(), binding, cursor).queue.length > 0;
    } catch { return false; }
  }

  read(caller: CorrectionCaller, chat: string, query: CorrectionQuery, signal: AbortSignal): Promise<Page | Failure> {
    if (!query) return Promise.resolve({ code: "correction_invalid" });
    return this.#read<Page>(caller, chat, structuredClone(query), signal, (item, next) => ({ items: [item], next }));
  }

  // A thread keeps tool answers across later sends. Return only facts
  // about visible relationships, never coordinates or a traversal handle.
  selected(caller: Extract<CorrectionCaller, { kind: "assistant" }>, chat: string, signal: AbortSignal) {
    return this.#read(caller, chat, null, signal, (item, next) => ({
      source: { type: item.source.type, unavailable: item.source.unavailable },
      edges: item.edges.map(({ direction, related, relation, strength, category }) =>
        ({ direction, type: related.type, unavailable: related.unavailable, relation, strength, category })),
      active: item.active.length, owed: item.owed.length, coverageUnknown: item.coverageUnknown,
      truncated: item.truncated, uncertain: item.uncertain, more: next !== null,
    }));
  }

  async #read<T>(caller: CorrectionCaller, chat: string, requested: CorrectionQuery | null, signal: AbortSignal,
    project: (item: CorrectionImpact, next: string | null) => T): Promise<T | Failure> {
    let held: CorrectionReader | undefined;
    try {
      signal.throwIfAborted();
      const reader = await this.authenticate(caller, chat, signal, requested);
      signal.throwIfAborted();
      if (reader && "impact" in reader) return project(reader.impact, null);
      held = reader;
      const user = caller.kind === "page" ? caller.auth.user : caller.scope.user;
      if (!reader || reader.evidence.user !== user || reader.evidence.scope.chat !== chat) return { code: "correction_unavailable" };
      const query = requested ?? reader.selected;
      requireEvidence(query && (requested === null) === !!reader.selected && (!reader.selected || query.cursor === undefined), "forbidden");
      const e = reader.evidence;
      const { ref, rev, cursor } = query;
      if ([chat, ref, rev, ...(cursor === undefined ? [] : [cursor])].some(s =>
        !s || s.length > e.host.bytes || s.trim() !== s)) return { code: "correction_invalid" };
      e.bounded(query);
      return await e.db.tx(async (): Promise<T> => {
        await e.check("read", e.scope, signal);
        const version = reader.version();
        requireEvidence(version, "forbidden");
        const source = reader.revision(ref, rev);
        requireEvidence(source && source.id === ref && source.rev === rev, "unavailable");
        e.bounded(source);
        // Check audience before distinguishing a bad position from an
        // unavailable source, including on pages focused on a child.
        const view = snapshot(e);
        const root = await view.node(source);
        const { bytes } = e.host;
        const binding = bindingFor(caller, reader.firstInvocation, e.scope, e.host, source, version);
        const key = caller.kind === "page" ? this.#pageKey : this.#toolKey();
        const walk: Walk = cursor ? resume(key, binding, cursor) : {
          queue: [{ index: 0, ref: source }], seen: [{ hash: digest(source), parent: -1, edge: "" }], truncated: false,
        };
        const firstNew = walk.seen.length;
        const item = await this.slice(reader, root, walk, signal, view);
        // Keep the links themselves even when a wide fan-out cannot fit
        // every child position. Prune only newly queued branches and say so.
        // Account for GCM framing and both unpadded base64url encodings,
        // including the server's dot and SHA-256 seal.
        const available = bytes - Buffer.byteLength(JSON.stringify({ items: [item], next: "" })) - 44;
        const capacity = Math.floor(Math.floor(available * 3 / 4) * 3 / 4) - 28;
        let size = Buffer.byteLength(JSON.stringify(walk));
        while (walk.seen.length > firstNew && size > capacity) {
          size -= Buffer.byteLength(JSON.stringify(walk.queue.pop())) + Buffer.byteLength(JSON.stringify(walk.seen.pop())) + 2;
          item.truncated = item.uncertain = walk.truncated = true;
        }
        const next = walk.queue.length ? position(key, binding, walk) : null;
        const seal = next ? Math.ceil(next.length / 3) + 44 : 0;
        requireEvidence(Buffer.byteLength(JSON.stringify({ items: [item], next })) + seal <= bytes, "unavailable");
        await e.check("read", e.scope, signal);
        requireEvidence(reader.version() === version, "stale");
        return project(item, next);
      }, { readOnly: true, repeatableRead: true });
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof EvidenceError && error.code === "stale") return { code: "correction_stale" };
      if (error instanceof EvidenceError && error.code === "invalid") return { code: "correction_invalid" };
      return { code: "correction_unavailable" };
    } finally {
      held?.release?.();
    }
  }

  private async slice(reader: CorrectionReader, root: CorrectionImpact["source"], walk: Walk, signal: AbortSignal, view: Snapshot): Promise<CorrectionImpact> {
    const e = reader.evidence;
    const focus = walk.queue.shift()!;
    const node = focus.index === 0 ? root : await view.node(focus.ref);
    const coverage = await writers(reader, focus.ref, signal, view);
    const path: string[] = [];
    for (let i = focus.index; i > 0; i = walk.seen[i].parent) path.push(walk.seen[i].edge);
    path.reverse();
    const known = new Set(walk.seen.map(entry => entry.hash));
    const edges: CorrectionImpact["edges"] = [];
    // The first two positions share this PostgreSQL snapshot. Every later one
    // descends from an EvidenceService cursor at that same high watermark.
    async function visit(direction: "from" | "to") {
      const cursor = focus[direction];
      if (cursor === null) return;
      const { budget } = view;
      // Pin both directions on the initial snapshot. Leave room for one
      // incoming edge with an endpoint and a reason, even on a wide fan-out.
      const reserve = direction === "from" && focus.to !== null;
      const rows = reserve ? Math.min(3, Math.floor(budget.rows / 2)) : 0;
      const bytes = reserve ? Math.floor(budget.bytes / 2) : 0;
      budget.rows -= rows;
      budget.bytes -= bytes;
      const page = await preview(e, { source: focus.ref, direction, cursor, signal }, budget, view.describe);
      budget.rows += rows;
      budget.bytes += bytes;
      focus[direction] = page.next ?? null;
      for (const link of page.items) {
        const { id, from, to, related, reasonRef, relation, strength } = link;
        const ref = direction === "from" ? to : from;
        const kind = category(link);
        edges.push({ id, direction, relation, strength, category: kind, related: { ref: reference(ref), ...related },
          ...(reasonRef ? { reason: reference(reasonRef) } : {}) });
        if (direction !== "from" || kind !== "dependent") continue;
        const hash = digest(ref);
        if (known.has(hash)) continue;
        if (known.size >= e.host.rows) {
          walk.truncated = true;
          continue;
        }
        known.add(hash);
        walk.queue.push({ index: walk.seen.length, ref, from: link.descendants, to: link.supports });
        walk.seen.push({ hash, parent: focus.index, edge: id });
      }
    }
    await visit("from");
    await visit("to");
    if (focus.from || focus.to) walk.queue.unshift(focus);
    const uncertain = walk.truncated || root.unavailable || node.unavailable || coverage.coverageUnknown
      || edges.some(edge => edge.related.unavailable || edge.strength === "unknown");
    return { source: root, focus: node, path, edges, ...coverage, truncated: walk.truncated, uncertain };
  }
}
