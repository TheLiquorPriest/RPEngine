// §5.revisions, §5.delivery and §5.continuity. Immutable host facts, not a second
// conversation history. Edges run from a source to the exact revision that used it.
import type { Database } from "bun:sqlite";
import type {
  Basis, BasisCheck, Delivery, EventAck, EvidenceEdge, EvidencePort, Ref, ReleaseCut,
  SourceMaterial, TrustedScope, WorkEvent, WorkRef,
} from "rp-harness/contract";
import { digest, encode, EvidenceError, EvidenceScope, requireEvidence, same, sequence, slot, sources, validSequence } from "./evidence/scope";
import { preview, type PreviewQuery } from "./evidence/preview";

export type RevisionRecord = {
  origin: string;
  material: SourceMaterial;
  author: string;
  producer: WorkRef;
  audience: string[];
  instruction?: Ref;
  fields: { entity: string; field: string }[];
  basis: Basis;
  type: "input" | "lineage" | "attempt" | "take" | "draft" | "edit" | "rationale" | "release" | "saved"
    | "action" | "intent" | "observation" | "interpretation" | "commitment" | "proposal" | "simulation"
    | "collection" | "predicate" | "visibility" | "note" | "summary" | "unknown";
  unavailable?: string;
};

export interface Dependency {
  id: string;
  scene: string;
  beat: string;
  producer: WorkRef | Ref;
  stage: "draft" | "release";
  mode: "required" | "reference";
  minimum: Ref;
  reasonRef: Ref;
  decisionRev: string;
  state: "pending" | "satisfied" | "failed" | "stale" | "superseded" | "removed";
  consumingInput: string;
  sourceRefs: Ref[];
}

type Row = { body: string };
type Edge = Omit<EvidenceEdge, "recordedSeq">;

export function propagates(edge: Edge): boolean {
  return edge.strength !== "candidate" && edge.strength !== "independent"
    && (edge.relation === "use" || edge.relation === "excerpt" || edge.relation === "derivation");
}

export class EvidenceService extends EvidenceScope implements EvidencePort {
  private record(ref: Ref): RevisionRecord | undefined {
    const row = this.db.query<Row, string[]>(
      "SELECT body FROM evidence_revision WHERE user=? AND path=? AND slot=? AND rev=?"
    ).get(this.user, this.path, slot(ref), ref.rev);
    if (!row) return;
    const record: RevisionRecord = JSON.parse(row.body);
    return same(record.material.source, ref) ? record : undefined;
  }

  private head(ref: Ref): string | undefined {
    return this.db.query<{ rev: string }, string[]>(
      "SELECT rev FROM evidence_head WHERE user=? AND path=? AND slot=?"
    ).get(this.user, this.path, slot(ref))?.rev;
  }

  readable(ref: Ref, recipient = this.host.recipient): boolean {
    return this.visible(ref, recipient) && this.record(ref)?.audience.includes(recipient) === true;
  }

  describe(ref: Ref): Pick<RevisionRecord, "type"> & { unavailable: boolean } {
    this.check("read");
    const record = this.record(ref);
    requireEvidence(record && this.visible(ref) && record.audience.includes(this.host.recipient), "unavailable");
    return { type: record.type, unavailable: !!record.unavailable || record.type === "unknown" };
  }

  readBasis(sources: Ref[], reads: Basis["reads"], contracts: Ref[]): Basis {
    const basis = { scope: this.scope.path, sources, reads, contracts };
    const result = this.compare(basis);
    if (result.status !== "current") throw new EvidenceError(result.status);
    return structuredClone(basis);
  }

  // Bound reverse validation too. A forward invalidation can be between pages while a
  // consumer attempts a write. Never take the absence of a stale mark as proof.
  prove(basis: Basis, pins: Ref[]): BasisCheck {
    this.check("read");
    this.bounded(basis, sources(basis).length);
    if (!same(basis.scope, this.scope.path) || basis.reads.some(r => !same(r.scope, basis.scope))) {
      return { status: "forbidden", cause: "scope" };
    }
    let remaining = this.host.rows;
    const queue = sources(basis);
    const seen = new Set<string>();
    const changed: Ref[] = [];
    const incoming = this.db.query<Row, [string, string, string, number]>(
      "SELECT body FROM evidence_edge WHERE user=? AND path=? AND derived=? LIMIT ?");
    const stale = this.db.query("SELECT 1 FROM evidence_stale WHERE user=? AND path=? AND node=?");
    while (queue.length) {
      if (--remaining < 0) return { status: "unknown", cause: "unavailable" };
      const ref = queue.pop()!;
      const node = digest(ref);
      if (seen.has(node)) continue;
      seen.add(node);
      if (!this.visible(ref)) return { status: "forbidden", cause: "access" };
      pins.push(ref);
      const row = this.record(ref);
      if (!row) {
        const external = this.head(ref) ? "changed" : this.host.external(this.db, ref);
        if (external !== "current" && external !== "changed") return { status: "unknown", cause: "unavailable" };
        if (external === "changed") changed.push(ref);
        continue;
      }
      if (!row.audience.includes(this.host.recipient)) return { status: "forbidden", cause: "access" };
      if (row.unavailable || row.type === "unknown") return { status: "unknown", cause: "unavailable" };
      if (this.head(ref) !== ref.rev || stale.get(this.user, this.path, node)) {
        changed.push(ref);
        continue;
      }
      // Local basis parents have indexed edges. External stamps have no host row.
      const parents = sources(row.basis).filter(r => !this.record(r));
      if (parents.length > remaining) return { status: "unknown", cause: "unavailable" };
      for (const parent of parents) queue.push(parent);
      for (const edge of incoming.all(this.user, this.path, node, remaining + 1)) {
        if (--remaining < 0) return { status: "unknown", cause: "unavailable" };
        const link: Edge = JSON.parse(edge.body);
        if (!propagates(link)) continue;
        if (!link.audience.includes(this.host.recipient) || link.strength === "unknown") return { status: "unknown", cause: "dependency" };
        queue.push(link.from);
      }
    }
    // Transitive refs need not be visible in the projection of the original caller.
    return changed.length ? { status: "conflict", changed: sources(basis).filter(r => changed.some(c => same(c, r))) } : { status: "current" };
  }

  compare(basis: Basis): BasisCheck {
    try {
      return this.prove(basis, []);
    } catch (e) {
      if (e instanceof EvidenceError) return { status: e.code === "forbidden" ? "forbidden" : "unknown", cause: "unavailable" };
      throw e;
    }
  }

  async validate(scope: TrustedScope, basis: Basis): Promise<BasisCheck> {
    if (!same(scope, this.scope)) return { status: "forbidden", cause: "scope" };
    return this.compare(basis);
  }

  async resolve(scope: TrustedScope, refs: readonly Ref[], recipient: string): ReturnType<EvidencePort["resolve"]> {
    if (!same(scope, this.scope) || this.host.authorize(this.db, this.scope, "read") !== true) return { status: "forbidden" };
    const result: SourceMaterial[] = [];
    let left = this.host.bytes;
    if (refs.length > this.host.rows) return { status: "unknown" };
    for (const ref of refs) {
      if (!this.visible(ref, recipient) || !this.visible(ref)) return { status: "forbidden" };
      const row = this.record(ref);
      if (!row) return { status: "missing" };
      if (!row.audience.includes(recipient) || !row.audience.includes(this.host.recipient)) return { status: "forbidden" };
      const m = row.material;
      for (const r of [m.requiredBy, m.recoveryRef]) {
        if (r && (!this.visible(r, recipient) || !this.visible(r))) return { status: "forbidden" };
      }
      left -= Buffer.byteLength(encode(m)) + 1;
      if (left < 0 || this.compare({ scope: scope.path, sources: [ref], reads: [], contracts: [] }).status !== "current") {
        return { status: "unknown" };
      }
      result.push(m);
    }
    return { status: "resolved", sources: result };
  }

  append(db: Database, input: RevisionRecord, expected: Ref | null, own?: number): Ref {
    this.write(db);
    this.bounded(input, input.audience.length + sources(input.basis).length);
    requireEvidence(this.host.attest(db, input) === true, "forbidden");
    const { source: ref, size } = input.material;
    requireEvidence(input.origin && input.author && input.audience.length && Number.isSafeInteger(size) && size >= 0);
    requireEvidence(this.visible(ref), "forbidden");
    const saved = db.query<Row, string[]>("SELECT body FROM evidence_revision WHERE user=? AND path=? AND origin=?")
      .get(this.user, this.path, input.origin);
    if (saved) {
      requireEvidence(same(JSON.parse(saved.body), input), "conflict");
      return ref;
    }
    const key = slot(ref);
    this.guard(db, [key], own);
    requireEvidence((!expected || key === slot(expected)) && this.head(ref) === expected?.rev, "stale");
    requireEvidence(this.compare(input.basis).status === "current", "stale");
    if (expected) {
      requireEvidence(this.record(expected), "stale");
      this.mark(db, digest(expected), digest(expected), null);
    }
    db.run("INSERT INTO evidence_revision(user,path,slot,rev,origin,body) VALUES(?,?,?,?,?,?)",
      [this.user, this.path, key, ref.rev, input.origin, encode(input)]);
    db.run("INSERT INTO evidence_head VALUES(?,?,?,?) ON CONFLICT(user,path,slot) DO UPDATE SET rev=excluded.rev",
      [this.user, this.path, key, ref.rev]);
    // Predicate reads are dependencies even when the query returned no rows.
    for (const parent of sources(input.basis)) {
      if (!this.record(parent)) continue;
      this.link(db, {
        id: digest(["basis", parent, ref]), from: parent, to: ref, relation: "use",
        strength: "direct", producer: input.producer, audience: input.audience,
      }, own);
    }
    return ref;
  }

  link(db: Database, edge: Edge, own?: number): EvidenceEdge {
    this.write(db);
    this.bounded(edge, edge.audience.length);
    requireEvidence(this.host.attest(db, edge) === true, "forbidden");
    requireEvidence(edge.id && edge.audience.length && this.record(edge.from) && this.record(edge.to));
    requireEvidence([edge.from, edge.to].every(r => this.visible(r)) && (!edge.reasonRef || this.visible(edge.reasonRef)), "forbidden");
    const old = db.query<Row & { seq: number }, string[]>("SELECT seq,body FROM evidence_edge WHERE user=? AND path=? AND id=?")
      .get(this.user, this.path, edge.id);
    if (old) {
      requireEvidence(same(JSON.parse(old.body), edge), "conflict");
      return { ...edge, recordedSeq: sequence(old.seq) };
    }
    this.guard(db, [slot(edge.to)], own);
    const result = db.run("INSERT INTO evidence_edge(user,path,id,source,derived,body) VALUES(?,?,?,?,?,?)",
      [this.user, this.path, edge.id, digest(edge.from), digest(edge.to), encode(edge)]);
    for (const reader of new Set(edge.audience)) {
      db.run("INSERT INTO evidence_audience VALUES(?,?,?,?,?,?)",
        [this.user, this.path, reader, digest(edge.from), digest(edge.to), result.lastInsertRowid]);
    }
    if (propagates(edge) && (edge.strength === "unknown" ||
      this.compare({ scope: this.scope.path, sources: [edge.from], reads: [], contracts: [] }).status !== "current")) {
      this.mark(db, digest(edge.to), digest(edge.from), edge.id);
    }
    return { ...edge, recordedSeq: sequence(Number(result.lastInsertRowid)) };
  }

  private mark(db: Database, node: string, source: string, via: string | null): void {
    db.run("INSERT INTO evidence_stale(user,path,node,source,via) VALUES(?,?,?,?,?) ON CONFLICT(user,path,node) DO NOTHING",
      [this.user, this.path, node, source, via]);
  }

  // The durable frontier doubles as the visited set. A late link checks its own
  // parent above, so no insertion behind a completed cursor can restore stale input.
  invalidate(db: Database, changed: Ref[], signal?: AbortSignal): { visited: number; more: boolean } {
    this.write(db, signal);
    this.bounded(changed, changed.length);
    for (const ref of changed) {
      requireEvidence(this.readable(ref), "forbidden");
      this.guard(db, [slot(ref)]);
      this.mark(db, digest(ref), digest(ref), null);
    }
    const next = db.query<{ seq: number; node: string; through: number }, string[]>(
      "SELECT seq,node,through FROM evidence_stale WHERE user=? AND path=? AND done=0 ORDER BY seq LIMIT 1");
    const seek = db.query<Row & { seq: number }, [string, string, string, number]>(
      "SELECT seq,body FROM evidence_edge WHERE user=? AND path=? AND source=? AND seq>? ORDER BY seq LIMIT 1");
    let visited = 0;
    while (visited < this.host.rows) {
      signal?.throwIfAborted();
      const work = next.get(this.user, this.path);
      if (!work) break;
      const row = seek.get(this.user, this.path, work.node, work.through);
      if (row) {
        const edge: Edge = JSON.parse(row.body);
        if (propagates(edge)) this.mark(db, digest(edge.to), work.node, edge.id);
      }
      db.run("UPDATE evidence_stale SET through=?,done=? WHERE user=? AND seq=?",
        [row?.seq ?? work.through, row ? 0 : 1, this.user, work.seq]);
      visited++;
    }
    return { visited, more: !!next.get(this.user, this.path) };
  }

  previewCorrection(query: PreviewQuery) {
    return preview(this, query);
  }

  depend(db: Database, decision: Dependency, expected: string | null): void {
    this.write(db);
    this.bounded(decision);
    requireEvidence(this.host.attest(db, decision) === true, "forbidden");
    requireEvidence(decision.id && decision.decisionRev && decision.scene === this.scope.path.scene
      && decision.consumingInput === this.scope.path.input && decision.beat);
    this.guard(db, [digest(["dependency", decision.id])]);
    this.readBasis([decision.minimum, decision.reasonRef, ...decision.sourceRefs,
      ...("kind" in decision.producer ? [decision.producer] : [])], [], []);
    const old = db.query<{ rev: string }, string[]>(
      "SELECT rev FROM dependency WHERE user=? AND path=? AND id=? ORDER BY seq DESC LIMIT 1"
    ).get(this.user, this.path, decision.id);
    requireEvidence((old?.rev ?? null) === expected, "stale");
    db.run("INSERT INTO dependency(user,path,id,rev,scene,body) VALUES(?,?,?,?,?,?)",
      [this.user, this.path, decision.id, decision.decisionRev, decision.scene, encode({ decision, actor: this.scope.principal })]);
  }

  // Only the producer adapter may attest a particular observation. A later status
  // never fills in an earlier one. The same id denotes one immutable request part.
  delivery(db: Database, observation: Delivery): void {
    this.write(db);
    this.bounded(observation);
    const { id, recipient, request, span, form, source } = observation;
    requireEvidence(id && request && recipient && observation.conversation && Number.isSafeInteger(observation.size)
      && observation.size >= 0 && (form !== "range" || span));
    if (span) requireEvidence(Number.isSafeInteger(span.from) && Number.isSafeInteger(span.to)
      && span.from >= 0 && span.to > span.from && span.digest && span.part);
    requireEvidence(this.readable(source, recipient) && this.host.observed(db, observation) === true, "forbidden");
    const old = db.query<Row, string[]>("SELECT body FROM delivery WHERE user=? AND path=? AND id=? ORDER BY seq DESC LIMIT 1")
      .get(this.user, this.path, id);
    const previous: Delivery | undefined = old && JSON.parse(old.body);
    if (same(previous, observation)) return;
    const fields: (keyof Delivery)[] = ["offeredSeq", "placedSeq", "visibleSeq", "sentSeq", "responseSeq", "acknowledgedSeq"];
    const order: Delivery["status"][] = ["offered", "admitted", "request-visible", "transport", "response", "acknowledged"];
    const at = order.indexOf(observation.status);
    requireEvidence(at >= 0 || observation.status === "unknown");
    const before = previous ? order.indexOf(previous.status) : -1;
    requireEvidence(!previous || (before >= 0 && (at === -1 || at > before)), "conflict");
    if (previous) {
      for (const [key, value] of Object.entries(previous)) {
        if (key !== "status") requireEvidence(same(Reflect.get(observation, key), value), "conflict");
      }
    }
    let last = -1n;
    for (const [i, field] of fields.entries()) {
      const value = observation[field];
      if (value === undefined) {
        requireEvidence(i !== at && i !== 0);
        continue;
      }
      requireEvidence(typeof value === "string" && validSequence(value) && BigInt(value) >= last && (at < 0 || i <= at));
      last = BigInt(value);
    }
    db.run("INSERT INTO delivery(user,path,id,recipient,request,body) VALUES(?,?,?,?,?,?)",
      [this.user, this.path, id, recipient, request, encode(observation)]);
  }

  // Persist only a fingerprint of the Pi cut. The harness owns the session data.
  markRelease(db: Database, cut: ReleaseCut, stagedOrd: number, saved?: Ref): void {
    this.write(db);
    this.bounded(cut);
    requireEvidence(same(cut.scope, this.scope.path) && cut.prepare && cut.lead && cut.sessions.length
      && validSequence(cut.high) && Number.isSafeInteger(stagedOrd) && stagedOrd >= 0
      && cut.sessions.every(s => s.key && s.incarnation && s.inbox && Number.isSafeInteger(s.entry)
        && s.entry >= 0 && Number.isSafeInteger(s.conversation) && s.conversation >= 0)
      && cut.sessions.some(s => s.key === cut.lead) && (!cut.writer || cut.sessions.some(s => s.key === cut.writer)));
    requireEvidence(this.host.observed(db, cut) === true && (!saved || this.readable(saved)), "forbidden");
    const { state, completion, ...point } = cut;
    requireEvidence(state !== "unresolved" && (state !== "complete" || completion), "unresolved");
    const proof = digest([point, stagedOrd]);
    const args = [this.user, this.path, cut.prepare];
    const get = db.query<Row, string[]>("SELECT body FROM evidence_cut WHERE user=? AND path=? AND token=? AND mark=?");
    const prior = get.get(...args, "prepared");
    if (state === "complete") requireEvidence(prior && JSON.parse(prior.body).proof === proof, "unresolved");
    const old = get.get(...args, state);
    if (old) {
      const record = JSON.parse(old.body);
      requireEvidence(record.proof === proof && record.completion === completion && same(record.saved, saved), "conflict");
      return;
    }
    const high = db.query<{ high: number }, string[]>(
      "SELECT coalesce(max(seq),0) AS high FROM evidence_revision WHERE user=? AND path=?").get(this.user, this.path)!.high;
    const body = { proof, stagedOrd, saved, completion, high: prior ? JSON.parse(prior.body).high : high, parts: cut.parts };
    db.run("INSERT INTO evidence_cut VALUES(?,?,?,?,?)", [...args, state, encode(body)]);
  }

  carry(cut: ReleaseCut): { stagedOrd: number; high: number; parts: Ref[]; saved?: Ref } {
    this.check("read");
    requireEvidence(cut.state === "complete" && same(cut.scope, this.scope.path), "unresolved");
    const row = this.db.query<Row, string[]>(
      "SELECT body FROM evidence_cut WHERE user=? AND path=? AND token=? AND mark='complete'"
    ).get(this.user, this.path, cut.prepare);
    requireEvidence(row, "unresolved");
    const { state, completion, ...point } = cut;
    const { proof, stagedOrd, high, parts, saved, completion: token } = JSON.parse(row.body);
    requireEvidence(completion === token && proof === digest([point, stagedOrd]), "conflict");
    requireEvidence(cut.parts.every(r => this.visible(r)) && (!saved || this.visible(saved)), "forbidden");
    return { stagedOrd, high, parts, saved };
  }

  async publish(scope: TrustedScope, event: WorkEvent): Promise<EventAck> {
    const value = structuredClone(event);
    const caller = structuredClone(scope);
    return this.host.writes.run(db => {
      this.check("write", caller);
      this.bounded(value);
      const { sourceStore, generation, seq, id } = value;
      requireEvidence(id && sourceStore && validSequence(seq) && generation === caller.generation
        && same(value.scope, caller.path) && this.host.producer(db, value) === true, "forbidden");
      const args = [this.user, this.owner, sourceStore];
      const old = db.query<Row, string[]>("SELECT body FROM event_inbox WHERE user=? AND owner=? AND store=? AND id=?").get(...args, id);
      if (old) {
        requireEvidence(same(JSON.parse(old.body), value), "conflict");
        return { sourceStore, generation, seq, id, status: "duplicate" };
      }
      requireEvidence(!db.query("SELECT 1 FROM event_inbox WHERE user=? AND owner=? AND store=? AND position=?").get(...args, seq), "conflict");
      db.run("INSERT INTO event_inbox VALUES(?,?,?,?,?,?,?,?)", [...args, generation, id, seq, digest(value.work), encode(value)]);
      requireEvidence(this.host.intake(db, value) === undefined);
      return { sourceStore, generation, seq, id, status: "recorded" };
    });
  }
}
