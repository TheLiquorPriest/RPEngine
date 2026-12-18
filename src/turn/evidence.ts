// §5.revisions, §5.delivery and §5.continuity. Immutable host facts, not a second
// conversation history. Edges run from a source to the exact revision that used it.
import type { Database } from "bun:sqlite";
import type { Basis, BasisCheck, Delivery, EventAck, EvidenceEdge, Ref, ReleaseCut, SourceMaterial, TrustedScope, WorkEvent, WorkRef } from "../app/host-contracts";
import { digest, encode, EvidenceError, EvidenceScope, ReadBudget, type ReadWitness, requireEvidence, same, sequence, slot, sources, validSequence } from "./evidence/scope";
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

type Edge = Omit<EvidenceEdge, "recordedSeq">;

export function propagates(edge: Edge): boolean {
  return edge.strength !== "candidate" && edge.strength !== "independent"
    && (edge.relation === "use" || edge.relation === "excerpt" || edge.relation === "derivation");
}

export class EvidenceService extends EvidenceScope {
  private record(ref: Ref, budget = new ReadBudget(this.host)): RevisionRecord | undefined {
    requireEvidence(budget.rows, "unavailable");
    const row = this.db.query<{ body: string | null }, [number, string, string, string, string]>(
      "SELECT CASE WHEN octet_length(body)<=? THEN body END AS body FROM evidence_revision WHERE user=? AND path=? AND slot=? AND rev=?"
    ).get(budget.bytes, this.user, this.path, slot(ref), ref.rev);
    if (!row) {
      budget.take("");
      return;
    }
    const record: RevisionRecord = JSON.parse(budget.take(row.body));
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
    return this.walk(basis, pins, new Map());
  }

  private walk(basis: Basis, pins: Ref[], records: Map<string, RevisionRecord | undefined>, comparing = false): BasisCheck {
    const witness: ReadWitness = {};
    this.check("read", this.scope, undefined, witness);
    let current = witness.refs;
    this.bounded(basis, basis.sources.length + basis.contracts.length + basis.reads.length * 3);
    if (!same(basis.scope, this.scope.path) || basis.reads.some(r => !same(r.scope, basis.scope))) {
      return { status: "forbidden", cause: "scope" };
    }
    const budget = new ReadBudget(this.host);
    const roots = sources(basis);
    const queue = [...roots];
    const seen = new Set<string>();
    const changed = new Set<string>();
    const unindexed = new Map<string, Ref>();
    const incoming = this.db.query<{ seq: number; body: string | null }, [number, string, string, string, number]>(
      `SELECT seq,CASE WHEN octet_length(body)<=? THEN body END AS body FROM evidence_edge
        WHERE user=? AND path=? AND derived=? AND seq>? ORDER BY seq LIMIT 1`);
    const stale = this.db.query("SELECT 1 FROM evidence_stale WHERE user=? AND path=? AND node=?");
    while (queue.length) {
      const ref = queue.pop()!;
      const node = digest(ref);
      if (seen.has(node)) continue;
      seen.add(node);
      // Only exact owner refs were established by this walk's check.
      // Drop the observation before any delegated visibility callback.
      const known = current?.some(item => same(item, ref)) && this.addressed(ref);
      if (!known) {
        current = undefined;
        if (!this.visible(ref)) return { status: "forbidden", cause: "access" };
      }
      pins.push(ref);
      const row = this.record(ref, budget);
      records.set(node, row);
      if (!row) {
        const external = this.head(ref) ? "changed" : known ? "current" : this.host.external(this.db, ref);
        if (external !== "current" && external !== "changed") return { status: "unknown", cause: "unavailable" };
        if (external === "changed") changed.add(node);
        continue;
      }
      if (!row.audience.includes(this.host.recipient)) return { status: "forbidden", cause: "access" };
      if (row.unavailable || row.type === "unknown") return { status: "unknown", cause: "unavailable" };
      if (this.head(ref) !== ref.rev || stale.get(this.user, this.path, node)) {
        changed.add(node);
        continue;
      }
      // An explicitly selected Talk can compare the signed turn projection.
      // The issuer validates the whole chain in that original scope. This
      // does not permit importing the source into a write, pin or resolution.
      const original = row.basis.scope;
      if (comparing && !basis.scope.turn && original.turn && original.space === basis.scope.space
        && original.branch === basis.scope.branch && original.epoch === basis.scope.epoch
        && original.reality === basis.scope.reality && ref.kind === row.type && ["input", "release", "saved"].includes(row.type)
        && same(this.host.external(this.db, ref), { played: original })) continue;
      // An external stamp may have gained a local row since append. Its absence
      // from the edge index says nothing about whether it is still current.
      const count = row.basis.sources.length + row.basis.contracts.length + 3 * row.basis.reads.length;
      if (count > budget.rows || !same(row.basis.scope, this.scope.path)
        || row.basis.reads.some(r => !same(r.scope, row.basis.scope))) return { status: "unknown", cause: "dependency" };
      budget.take("", count);
      const parents = new Map<string, Ref>();
      for (const parent of sources(row.basis)) {
        queue.push(parent);
        parents.set(digest(parent), parent);
      }
      let after = 0;
      for (;;) {
        const edge = incoming.get(budget.rows ? budget.bytes : 0, this.user, this.path, node, after);
        if (!edge) break;
        after = edge.seq;
        const link: Edge = JSON.parse(budget.take(edge.body));
        if (!propagates(link)) continue;
        if (!link.audience.includes(this.host.recipient) || link.strength === "unknown") return { status: "unknown", cause: "dependency" };
        if (link.relation === "use" && link.strength === "direct" && link.id === digest(["basis", link.from, link.to])) {
          parents.delete(digest(link.from));
        }
        queue.push(link.from);
      }
      for (const [key, parent] of parents) unindexed.set(key, parent);
    }
    // A later local import must not replace the original external predicate.
    // A missing local edge with no independent witness is incomplete coverage.
    for (const [key, parent] of unindexed) {
      if (!records.get(key) || changed.has(key)) continue;
      const status = this.host.external(this.db, parent);
      if (status === "changed") changed.add(key);
      else if (status !== "current") return { status: "unknown", cause: "dependency" };
    }
    // Transitive refs need not be visible in the projection of the original caller.
    return changed.size ? { status: "conflict", changed: roots.filter(r => changed.has(digest(r))) } : { status: "current" };
  }

  compare(basis: Basis): BasisCheck {
    try {
      return this.walk(basis, [], new Map(), true);
    } catch (e) {
      if (e instanceof EvidenceError) return { status: e.code === "forbidden" ? "forbidden" : "unknown", cause: "unavailable" };
      throw e;
    }
  }

  async validate(scope: TrustedScope, basis: Basis): Promise<BasisCheck> {
    if (!same(scope, this.scope)) return { status: "forbidden", cause: "scope" };
    return this.compare(basis);
  }

  async resolve(scope: TrustedScope, refs: readonly Ref[], recipient: string): Promise<{ status: "resolved"; sources: SourceMaterial[] } | { status: "missing" | "forbidden" | "unknown" }> {
    if (!same(scope, this.scope) || this.host.authorize(this.db, this.scope, "read") !== true) return { status: "forbidden" };
    const result: SourceMaterial[] = [];
    let left = this.host.bytes;
    if (refs.length > this.host.rows) return { status: "unknown" };
    const records = new Map<string, RevisionRecord | undefined>();
    let proof: BasisCheck;
    try {
      proof = this.walk({ scope: scope.path, sources: [...refs], reads: [], contracts: [] }, [], records);
    } catch (error) {
      if (error instanceof EvidenceError) return { status: error.code === "forbidden" ? "forbidden" : "unknown" };
      throw error;
    }
    if (proof.status === "forbidden") return { status: "forbidden" };
    const lengths = new Map<string, number>();
    for (const ref of refs) {
      const node = digest(ref);
      const row = records.get(node);
      if (!records.has(node)) return { status: "unknown" };
      let length = lengths.get(node);
      if (!length) {
        if (!this.visible(ref, recipient)) return { status: "forbidden" };
        if (!row) return this.head(ref) ? { status: "unknown" } : { status: "missing" };
        if (!row.audience.includes(recipient)) return { status: "forbidden" };
        for (const r of [row.material.requiredBy, row.material.recoveryRef]) {
          if (r && (!this.visible(r, recipient) || !this.visible(r))) return { status: "forbidden" };
        }
        length = Buffer.byteLength(encode(row.material)) + 1;
        lengths.set(node, length);
      }
      left -= length;
      if (!row || left < 0 || proof.status !== "current") return { status: "unknown" };
      result.push(row.material);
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
    const saved = db.query<{ matches: number }, string[]>(
      "SELECT body=? AS matches FROM evidence_revision WHERE user=? AND path=? AND origin=?"
    ).get(encode(input), this.user, this.path, input.origin);
    if (saved) {
      requireEvidence(saved.matches, "conflict");
      return ref;
    }
    const key = slot(ref);
    this.guard(db, [key], own);
    requireEvidence((!expected || key === slot(expected)) && this.head(ref) === expected?.rev, "stale");
    const parents = new Map<string, RevisionRecord | undefined>();
    requireEvidence(this.walk(input.basis, [], parents).status === "current", "stale");
    if (expected) {
      requireEvidence(this.record(expected), "stale");
      this.mark(db, digest(expected), digest(expected), null);
    }
    const written = db.run("INSERT INTO evidence_revision(user,path,slot,rev,origin,body) VALUES(?,?,?,?,?,?)",
      [this.user, this.path, key, ref.rev, input.origin, encode(input)]);
    this.retain(db, { table: "evidence_revision", value: input }, written.lastInsertRowid);
    db.run("INSERT INTO evidence_head VALUES(?,?,?,?) ON CONFLICT(user,path,slot) DO UPDATE SET rev=excluded.rev",
      [this.user, this.path, key, ref.rev]);
    // Predicate reads are dependencies even when the query returned no rows.
    const budget = new ReadBudget(this.host);
    for (const parent of sources(input.basis)) {
      const node = digest(parent);
      if (!parents.get(node)) continue;
      parents.delete(node);
      this.addEdge(db, {
        id: digest(["basis", parent, ref]), from: parent, to: ref, relation: "use",
        strength: "direct", producer: input.producer, audience: input.audience,
      }, budget, true, own);
    }
    return ref;
  }

  link(db: Database, edge: Edge, own?: number): EvidenceEdge {
    this.write(db);
    return this.addEdge(db, edge, new ReadBudget(this.host), false, own);
  }

  private addEdge(db: Database, edge: Edge, budget: ReadBudget, proven: boolean, own?: number): EvidenceEdge {
    const body = budget.take(encode(edge), edge.audience.length);
    requireEvidence(this.host.attest(db, edge) === true, "forbidden");
    requireEvidence(edge.id && edge.audience.length && (proven || this.record(edge.from, budget) && this.record(edge.to, budget)));
    requireEvidence([edge.from, edge.to].every(r => this.visible(r)) && (!edge.reasonRef || this.visible(edge.reasonRef)), "forbidden");
    const old = db.query<{ seq: number; matches: number }, string[]>(
      "SELECT seq,body=? AS matches FROM evidence_edge WHERE user=? AND path=? AND id=?"
    ).get(body, this.user, this.path, edge.id);
    if (old) {
      requireEvidence(old.matches, "conflict");
      return { ...edge, recordedSeq: sequence(old.seq) };
    }
    this.guard(db, [slot(edge.to)], own);
    const result = db.run("INSERT INTO evidence_edge(user,path,id,source,derived,body) VALUES(?,?,?,?,?,?)",
      [this.user, this.path, edge.id, digest(edge.from), digest(edge.to), body]);
    this.retain(db, { table: "evidence_edge", value: edge }, result.lastInsertRowid);
    for (const reader of new Set(edge.audience)) {
      db.run("INSERT INTO evidence_audience VALUES(?,?,?,?,?,?)",
        [this.user, this.path, reader, digest(edge.from), digest(edge.to), result.lastInsertRowid]);
    }
    if (!proven && propagates(edge) && (edge.strength === "unknown" ||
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
    const budget = new ReadBudget(this.host);
    for (const ref of changed) {
      requireEvidence(this.visible(ref) && this.record(ref, budget)?.audience.includes(this.host.recipient), "forbidden");
      this.guard(db, [slot(ref)]);
      this.mark(db, digest(ref), digest(ref), null);
    }
    const next = db.query<{ seq: number; node: string; through: number }, string[]>(
      "SELECT seq,node,through FROM evidence_stale WHERE user=? AND path=? AND done=0 ORDER BY seq LIMIT 1");
    const seek = db.query<{ seq: number; body: string | null }, [number, string, string, string, number]>(
      `SELECT seq,CASE WHEN octet_length(body)<=? THEN body END AS body FROM evidence_edge
        WHERE user=? AND path=? AND source=? AND seq>? ORDER BY seq LIMIT 1`);
    let visited = 0;
    while (budget.rows) {
      signal?.throwIfAborted();
      const work = next.get(this.user, this.path);
      if (!work) break;
      const row = seek.get(budget.bytes, this.user, this.path, work.node, work.through);
      if (row) {
        if (row.body === null && (visited || changed.length)) break;
        const edge: Edge = JSON.parse(budget.take(row.body));
        if (propagates(edge)) this.mark(db, digest(edge.to), work.node, edge.id);
      } else budget.take("");
      db.run("UPDATE evidence_stale SET through=?,done=? WHERE user=? AND seq=?",
        [row?.seq ?? work.through, row ? 0 : 1, this.user, work.seq]);
      visited++;
    }
    return { visited, more: !!next.get(this.user, this.path) };
  }

  previewCorrection(query: PreviewQuery) {
    const budget = new ReadBudget(this.host);
    const seen = new Map<string, ReturnType<EvidenceService["describe"]> | undefined>();
    return preview(this, query, budget, ref => {
      const key = digest(ref);
      if (seen.has(key)) return seen.get(key);
      const record = this.visible(ref) && this.record(ref, budget);
      const info = record && record.audience.includes(this.host.recipient)
        ? { type: record.type, unavailable: !!record.unavailable || record.type === "unknown" } : undefined;
      seen.set(key, info);
      return info;
    });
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
    const written = db.run("INSERT INTO dependency(user,path,id,rev,scene,body) VALUES(?,?,?,?,?,?)",
      [this.user, this.path, decision.id, decision.decisionRev, decision.scene, encode({ decision, actor: this.scope.principal })]);
    this.retain(db, { table: "dependency", value: decision }, written.lastInsertRowid);
  }

  // The producer verifies the exact observation, even on replay. An id covers
  // one material in one request. Neither a later stage nor a retry fills a gap.
  delivery(db: Database, observation: Delivery): void {
    this.write(db);
    this.bounded(observation);
    const { id, recipient, request, source } = observation;
    requireEvidence([id, request, recipient, observation.conversation].every(named));
    const budget = new ReadBudget(this.host);
    const record = this.visible(source, recipient) && this.record(source, budget);
    requireEvidence(record && record.audience.includes(recipient) && this.host.observed(db, observation) === true, "forbidden");
    const body = encode(observation);
    // At most six stages exist for one id. Replaying an earlier exact stage
    // after a lost answer must neither append nor regress the latest view.
    const old = db.query<{ body: string | null }, [number, string, string, string]>(
      "SELECT CASE WHEN octet_length(body)<=? THEN body END AS body FROM delivery WHERE user=? AND path=? AND id=? ORDER BY seq DESC LIMIT 1"
    ).get(budget.bytes, this.user, this.path, id);
    const prior: Delivery | undefined = old && JSON.parse(budget.take(old.body));
    if (prior && !successors[prior.status].includes(observation.status)) {
      requireEvidence(db.query(`SELECT 1 FROM (
        SELECT body FROM delivery WHERE user=? AND path=? AND id=? ORDER BY seq DESC LIMIT 6
      ) WHERE body=?`).get(this.user, this.path, id, body), "conflict");
      return;
    }
    validateDelivery(record.material, observation, prior);
    const written = db.run("INSERT INTO delivery(user,path,id,recipient,request,body) VALUES(?,?,?,?,?,?)",
      [this.user, this.path, id, recipient, request, body]);
    this.retain(db, { table: "delivery", value: observation }, written.lastInsertRowid);
  }

  // Persist only a fingerprint of the Pi cut. The harness owns the session data.
  markRelease(db: Database, cut: ReleaseCut, stagedOrd: number, saved?: Ref): void {
    this.write(db);
    this.bounded(cut, cut.parts.length + cut.sessions.length + cut.windows.length);
    requireEvidence(same(cut.scope, this.scope.path) && cut.prepare && cut.lead && cut.sessions.length
      && validSequence(cut.high) && Number.isSafeInteger(stagedOrd) && stagedOrd >= 0
      && cut.sessions.every(s => s.key && s.incarnation && s.inbox && Number.isSafeInteger(s.entry)
        && s.entry >= 0 && Number.isSafeInteger(s.conversation) && s.conversation >= 0)
      && cut.sessions.some(s => s.key === cut.lead) && (!cut.writer || cut.sessions.some(s => s.key === cut.writer)));
    requireEvidence(this.host.observed(db, cut) === true && (!saved || this.readable(saved)), "forbidden");
    const { state, completion, ...point } = cut;
    requireEvidence(state !== "unresolved" && (state !== "complete" || completion), "unresolved");
    const proof = digest([this.scope, point, stagedOrd]);
    const args = [this.user, this.path, cut.prepare];
    const budget = new ReadBudget(this.host);
    const get = (mark: string) => {
      const row = db.query<{ body: string | null }, (string | number)[]>(
        "SELECT CASE WHEN octet_length(body)<=? THEN body END AS body FROM evidence_cut WHERE user=? AND path=? AND token=? AND mark=?"
      ).get(budget.bytes, ...args, mark);
      return row && JSON.parse(budget.take(row.body));
    };
    const prior = get("prepared");
    if (state === "complete") requireEvidence(prior?.proof === proof, "unresolved");
    const old = state === "prepared" ? prior : get(state);
    if (old) {
      requireEvidence(old.proof === proof && old.completion === completion && same(old.saved, saved), "conflict");
      return;
    }
    const high = db.query<{ high: number }, string[]>(
      "SELECT coalesce(max(seq),0) AS high FROM evidence_revision WHERE user=? AND path=?").get(this.user, this.path)!.high;
    const body = { proof, stagedOrd, saved, completion, high: prior?.high ?? high };
    this.bounded(body);
    const written = db.run("INSERT INTO evidence_cut VALUES(?,?,?,?,?)", [...args, state, encode(body)]);
    this.retain(db, { table: "evidence_cut", value: cut, saved }, written.lastInsertRowid);
  }

  carry(cut: ReleaseCut): { stagedOrd: number; high: number; parts: Ref[]; saved?: Ref } {
    this.check("read");
    this.bounded(cut, cut.parts.length + cut.sessions.length + cut.windows.length);
    requireEvidence(cut.state === "complete" && same(cut.scope, this.scope.path), "unresolved");
    const budget = new ReadBudget(this.host);
    const row = this.db.query<{ body: string | null }, [number, string, string, string]>(
      "SELECT CASE WHEN octet_length(body)<=? THEN body END AS body FROM evidence_cut WHERE user=? AND path=? AND token=? AND mark='complete'"
    ).get(budget.bytes, this.user, this.path, cut.prepare);
    requireEvidence(row, "unresolved");
    const { state, completion, ...point } = cut;
    const { proof, stagedOrd, high, saved, completion: token } = JSON.parse(budget.take(row.body));
    requireEvidence(completion === token && proof === digest([this.scope, point, stagedOrd]), "conflict");
    requireEvidence(cut.parts.every(r => this.visible(r)) && (!saved || this.visible(saved)), "forbidden");
    return { stagedOrd, high, parts: structuredClone(cut.parts), saved };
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
      const old = db.query<{ matches: number }, string[]>(
        "SELECT body=? AS matches FROM event_inbox WHERE user=? AND owner=? AND store=? AND id=?"
      ).get(encode(value), ...args, id);
      if (old) {
        requireEvidence(old.matches, "conflict");
        return { sourceStore, generation, seq, id, status: "duplicate" };
      }
      requireEvidence(!db.query("SELECT 1 FROM event_inbox WHERE user=? AND owner=? AND store=? AND position=?").get(...args, seq), "conflict");
      const written = db.run("INSERT INTO event_inbox VALUES(?,?,?,?,?,?,?,?)", [...args, generation, id, seq, digest(value.work), encode(value)]);
      this.retain(db, { table: "event_inbox", value }, written.lastInsertRowid);
      requireEvidence(this.host.intake(db, value) === undefined);
      return { sourceStore, generation, seq, id, status: "recorded" };
    });
  }
}

type Stage = Delivery["status"];
const successors: Record<Stage, Stage[]> = {
  offered: ["admitted", "unknown"], admitted: ["request-visible", "unknown"],
  "request-visible": ["transport", "response"], unknown: ["transport", "response"],
  transport: ["response", "acknowledged"], response: ["acknowledged"], acknowledged: [],
};

function named(value: unknown): boolean {
  return typeof value === "string" && !!value.trim();
}

function identityOf({ source, mode, requiredBy, recoveryRef }: SourceMaterial) {
  return { source, mode, requiredBy, recoveryRef };
}

function validateDelivery(material: SourceMaterial, row: Delivery, prior?: Delivery): void {
  const { status, form, size, unit, entry, span, source, mode } = row;
  requireEvidence(Number.isSafeInteger(size) && size >= 0 && (mode === "required" || mode === "reference")
    && ["bytes", "utf16", "tokens"].includes(unit) && (entry === undefined || named(entry)));
  requireEvidence(same(identityOf(row), identityOf(material)), "conflict");
  requireEvidence(prior ? prior.id === row.id && prior.request === row.request && prior.recipient === row.recipient
    && prior.conversation === row.conversation && same(identityOf(prior), identityOf(row)) : status === "offered", "conflict");

  // The two unproved stages have no sequence field of their own. Only
  // the current stage can add a mark. No older mark may appear or disappear.
  const marks: [keyof Delivery, Stage][] = [
    ["offeredSeq", "offered"], ["placedSeq", "admitted"], ["visibleSeq", "request-visible"],
    ["sentSeq", "transport"], ["responseSeq", "response"], ["acknowledgedSeq", "acknowledged"],
  ];
  let last = 0n;
  for (const [field, stage] of marks) {
    const value = row[field];
    const added = stage === status && !(status === "transport" && form === "unknown");
    if (!added) requireEvidence(value === prior?.[field], "conflict");
    if (!added && value === undefined) continue;
    requireEvidence(typeof value === "string" && validSequence(value) && BigInt(value) > last, "conflict");
    last = BigInt(value);
  }

  if (form === "unknown") {
    requireEvidence(["offered", "unknown", "transport", "response"].includes(status)
      && !row.sentSeq && entry === undefined && span === undefined && size === material.size && unit === material.unit, "conflict");
    return;
  }
  requireEvidence(prior && ["whole", "range", "outline", "pointer"].includes(form), "conflict");
  if (status === "admitted") {
    requireEvidence(span === undefined && size === material.size && unit === material.unit, "conflict");
    return;
  }
  requireEvidence(entry === prior.entry && form === prior.form && unit === "utf16" && span
    && named(span.part) && named(span.digest) && Number.isSafeInteger(span.from) && Number.isSafeInteger(span.to)
    && span.from >= 0 && size > 0 && span.to - span.from === size, "conflict");
  if (status === "request-visible") {
    requireEvidence((form === "whole") === (span.digest === source.digest), "conflict");
    if (material.unit === "utf16" && form === "whole") requireEvidence(size === material.size, "conflict");
    if (material.unit === "utf16" && form === "range") requireEvidence(size < material.size, "conflict");
    if (material.unit === "bytes" && form === "whole") requireEvidence(size <= material.size && material.size <= 3 * size, "conflict");
    if (material.unit === "bytes" && form === "range") requireEvidence(size < material.size, "conflict");
    return;
  }
  // Only the request-to-wire transform can move the proved slice. An
  // answer alone proves neither transport nor any mapping lost on the way.
  requireEvidence(row.visibleSeq && row.sentSeq && prior.span && prior.size === size
    && prior.span.part === span.part && prior.span.digest === span.digest
    && (status === "transport" || same(span, prior.span)), "conflict");
}
