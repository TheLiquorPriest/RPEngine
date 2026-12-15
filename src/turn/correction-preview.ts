// §5.revisions. Only the authenticated adapter resolves an opaque id to a
// revision, a reader and an indexed view of that reader's writer coverage.
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import type { AgentRef, Delivery, Ref, RunScope } from "rp-harness/contract";
import type { CallAuth } from "../app/routes";
import type { EvidenceService } from "./evidence";
import type { CorrectionImpact } from "./evidence-routes";
import { digest, EvidenceError, requireEvidence, same } from "./evidence/scope";

type Caller = { kind: "page"; auth: CallAuth }
  | { kind: "assistant"; scope: RunScope; agent: AgentRef; callId: string };
type Query = { ref: string; rev: string; cursor?: string };
type Writer = { id: string; source: Ref; delivery?: Pick<Delivery, "source" | "form" | "status" | "span"> };
type Coverage = { active: Writer[]; owed: Writer[]; unknown: boolean };

export interface CorrectionReader {
  evidence: EvidenceService;
  // Recheck the authenticated binding on every call. Change this scoped
  // stamp on any change to grants, projection, resolution or writer coverage.
  version(): string | undefined;
  revision(id: string, rev: string): Ref | undefined;
  // Synchronous indexed reads in the evidence snapshot. Return only visible
  // writer handles for this exact revision, unknown for any incomplete proof.
  coverage(source: Ref, bounds: { rows: number; bytes: number }, signal: AbortSignal): Coverage | undefined;
}

type Authenticate = (caller: Caller, chat: string, signal: AbortSignal) =>
  CorrectionReader | undefined | Promise<CorrectionReader | undefined>;
type Answer = { items: [CorrectionImpact]; next: string | null }
  | { code: "correction_invalid" | "correction_stale" | "correction_unavailable" };
type Link = ReturnType<EvidenceService["previewCorrection"]>["items"][number];

// Keep the two opaque adjacency positions and a parent edge per discovered
// node. Never cache results, permissions or caller-supplied traversal state.
type Focus = { index: number; ref: Ref; from?: string | null; to?: string | null };
type Walk = { queue: Focus[]; seen: { hash: string; parent: number; edge: string }[]; truncated: boolean };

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

function writers(reader: CorrectionReader, source: Ref, signal: AbortSignal) {
  const e = reader.evidence;
  const { rows, bytes } = e.host;
  const coverage = reader.coverage(source, { rows, bytes }, signal);
  if (!coverage) return { active: [], owed: [], coverageUnknown: true };
  e.bounded(coverage, coverage.active.length + coverage.owed.length);
  let coverageUnknown = coverage.unknown;
  function project({ id, source: basis, delivery }: Writer) {
    requireEvidence(id && same(basis, source) && (!delivery || same(delivery.source, source)), "unavailable");
    if (!delivery) {
      coverageUnknown = true;
      return { id };
    }
    const { form, status, span } = delivery;
    requireEvidence(form !== "range" || span, "unavailable");
    if (span) requireEvidence(span.part && span.digest && Number.isSafeInteger(span.from) && Number.isSafeInteger(span.to)
      && span.from >= 0 && span.from < span.to, "unavailable");
    if (form === "unknown" || form === "missing" || status === "unknown") coverageUnknown = true;
    return { id, delivery: { form, status, ...(span ? { span: { part: span.part, from: span.from, to: span.to } } : {}) } };
  }
  return { active: coverage.active.map(project), owed: coverage.owed.map(project), coverageUnknown };
}

export class CorrectionPreview {
  private readonly key = randomBytes(32);

  constructor(private readonly authenticate: Authenticate) {}

  async read(caller: Caller, chat: string, query: Query, signal: AbortSignal): Promise<Answer> {
    try {
      signal.throwIfAborted();
      const reader = await this.authenticate(caller, chat, signal);
      const user = caller.kind === "page" ? caller.auth.user : caller.scope.user;
      if (!reader || reader.evidence.user !== user || reader.evidence.scope.chat !== chat) return { code: "correction_unavailable" };
      const e = reader.evidence;
      const { ref, rev, cursor } = query;
      if ([chat, ref, rev, ...(cursor === undefined ? [] : [cursor])].some(s =>
        !s || s.length > e.host.bytes || s.trim() !== s)) return { code: "correction_invalid" };
      e.bounded(query);
      return e.db.transaction((): Answer => {
        e.check("read", e.scope, signal);
        const version = reader.version();
        requireEvidence(version, "forbidden");
        const source = reader.revision(ref, rev);
        requireEvidence(source && source.id === ref && source.rev === rev, "unavailable");
        e.bounded(source);
        // Check audience before distinguishing a bad position from an
        // unavailable source, including on pages focused on a child.
        const root = { ref: reference(source), ...e.describe(source) };
        const identity = caller.kind === "page" ? caller.auth : [caller.scope, caller.agent];
        const { recipient, store, rows, bytes } = e.host;
        const binding = digest([caller.kind, identity, e.scope, recipient, store, source, version, rows, bytes]);
        const walk: Walk = cursor ? resume(this.key, binding, cursor) : {
          queue: [{ index: 0, ref: source }], seen: [{ hash: digest(source), parent: -1, edge: "" }], truncated: false,
        };
        const firstNew = walk.seen.length;
        const item = this.slice(reader, root, walk, signal);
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
        const next = walk.queue.length ? position(this.key, binding, walk) : null;
        const seal = next ? Math.ceil(next.length / 3) + 44 : 0;
        requireEvidence(Buffer.byteLength(JSON.stringify({ items: [item], next })) + seal <= bytes, "unavailable");
        requireEvidence(reader.version() === version, "stale");
        e.check("read", e.scope, signal);
        return { items: [item], next };
      })();
    } catch (error) {
      signal.throwIfAborted();
      return { code: error instanceof EvidenceError && error.code === "stale" ? "correction_stale" : "correction_unavailable" };
    }
  }

  private slice(reader: CorrectionReader, root: CorrectionImpact["source"], walk: Walk, signal: AbortSignal): CorrectionImpact {
    const e = reader.evidence;
    const focus = walk.queue.shift()!;
    const node = focus.index === 0 ? root : { ref: reference(focus.ref), ...e.describe(focus.ref) };
    const path: string[] = [];
    for (let i = focus.index; i > 0; i = walk.seen[i].parent) path.push(walk.seen[i].edge);
    path.reverse();
    const known = new Set(walk.seen.map(entry => entry.hash));
    const edges: CorrectionImpact["edges"] = [];
    // The first two positions share this SQLite snapshot. Every later one
    // descends from an EvidenceService cursor at that same high watermark.
    function visit(direction: "from" | "to") {
      const cursor = focus[direction];
      if (cursor === null) return;
      const page = e.previewCorrection({ source: focus.ref, direction, cursor, signal });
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
    visit("from");
    visit("to");
    if (focus.from || focus.to) walk.queue.unshift(focus);
    const coverage = writers(reader, focus.ref, signal);
    const uncertain = walk.truncated || root.unavailable || node.unavailable || coverage.coverageUnknown
      || edges.some(edge => edge.related.unavailable || edge.strength === "unknown");
    return { source: root, focus: node, path, edges, ...coverage, truncated: walk.truncated, uncertain };
  }
}
