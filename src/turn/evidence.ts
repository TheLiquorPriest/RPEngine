// §5.revisions, §5.delivery and §5.continuity. Immutable host facts, not a second
// conversation history. Edges run from a source to the exact revision that used it.
import type { PgQueryable, PgTx } from "../app";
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
  private async record(ref: Ref, budget = new ReadBudget(this.host), db: PgQueryable = this.db): Promise<RevisionRecord | undefined> {
    requireEvidence(budget.rows, "unavailable");
    const row = await db.get<{ body: string | null }>(
      'SELECT CASE WHEN octet_length(body) <= $1 THEN body END AS body FROM evidence_revision WHERE "user" = $2 AND path = $3 AND slot = $4 AND rev = $5',
      [budget.bytes, this.user, this.path, slot(ref), ref.rev],
    );
    if (!row) {
      budget.take("");
      return;
    }
    const record: RevisionRecord = JSON.parse(budget.take(row.body));
    return same(record.material.source, ref) ? record : undefined;
  }

  private async head(ref: Ref, db: PgQueryable = this.db): Promise<string | undefined> {
    return (await db.get<{ rev: string }>(
      'SELECT rev FROM evidence_head WHERE "user" = $1 AND path = $2 AND slot = $3',
      [this.user, this.path, slot(ref)],
    ))?.rev;
  }

  async readable(ref: Ref, recipient = this.host.recipient, db: PgQueryable = this.db): Promise<boolean> {
    return (await this.visible(ref, recipient, db)) && (await this.record(ref, new ReadBudget(this.host), db))?.audience.includes(recipient) === true;
  }

  async describe(ref: Ref): Promise<Pick<RevisionRecord, "type"> & { unavailable: boolean }> {
    await this.check("read");
    const record = await this.record(ref);
    requireEvidence(record && (await this.visible(ref)) && record.audience.includes(this.host.recipient), "unavailable");
    return { type: record.type, unavailable: !!record.unavailable || record.type === "unknown" };
  }

  async readBasis(sources: Ref[], reads: Basis["reads"], contracts: Ref[]): Promise<Basis> {
    const basis = { scope: this.scope.path, sources, reads, contracts };
    const result = await this.compare(basis);
    if (result.status !== "current") throw new EvidenceError(result.status);
    return structuredClone(basis);
  }

  // Bound reverse validation too. A forward invalidation can be between pages while a
  // consumer attempts a write. Never take the absence of a stale mark as proof.
  async prove(basis: Basis, pins: Ref[], db: PgQueryable = this.db): Promise<BasisCheck> {
    return await this.walk(basis, pins, new Map(), false, db);
  }

  private async walk(basis: Basis, pins: Ref[], records: Map<string, RevisionRecord | undefined>, comparing = false, db: PgQueryable = this.db): Promise<BasisCheck> {
    const witness: ReadWitness = {};
    await this.check("read", this.scope, undefined, witness, db);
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
    const incomingSql = `SELECT seq, CASE WHEN octet_length(body) <= $1 THEN body END AS body FROM evidence_edge
      WHERE "user" = $2 AND path = $3 AND derived = $4 AND seq > $5 ORDER BY seq LIMIT 1`;
    const staleSql = 'SELECT 1 FROM evidence_stale WHERE "user" = $1 AND path = $2 AND node = $3';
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
        if (!(await this.visible(ref, this.host.recipient, db))) return { status: "forbidden", cause: "access" };
      }
      pins.push(ref);
      const row = await this.record(ref, budget, db);
      records.set(node, row);
      if (!row) {
        const external = (await this.head(ref, db)) ? "changed" : known ? "current" : await this.host.external(db, ref);
        if (external !== "current" && external !== "changed") return { status: "unknown", cause: "unavailable" };
        if (external === "changed") changed.add(node);
        continue;
      }
      if (!row.audience.includes(this.host.recipient)) return { status: "forbidden", cause: "access" };
      if (row.unavailable || row.type === "unknown") return { status: "unknown", cause: "unavailable" };
      if ((await this.head(ref, db)) !== ref.rev || (await db.get(staleSql, [this.user, this.path, node]))) {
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
        && same(await this.host.external(db, ref), { played: original })) continue;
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
        const edge = await db.get<{ seq: number; body: string | null }>(incomingSql, [budget.rows ? budget.bytes : 0, this.user, this.path, node, after]);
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
      const status = await this.host.external(db, parent);
      if (status === "changed") changed.add(key);
      else if (status !== "current") return { status: "unknown", cause: "dependency" };
    }
    // Transitive refs need not be visible in the projection of the original caller.
    return changed.size ? { status: "conflict", changed: roots.filter(r => changed.has(digest(r))) } : { status: "current" };
  }

  async compare(basis: Basis, db: PgQueryable = this.db): Promise<BasisCheck> {
    try {
      return await this.walk(basis, [], new Map(), true, db);
    } catch (e) {
      if (e instanceof EvidenceError) return { status: e.code === "forbidden" ? "forbidden" : "unknown", cause: "unavailable" };
      throw e;
    }
  }

  async validate(scope: TrustedScope, basis: Basis): Promise<BasisCheck> {
    if (!same(scope, this.scope)) return { status: "forbidden", cause: "scope" };
    return await this.compare(basis);
  }

  async resolve(scope: TrustedScope, refs: readonly Ref[], recipient: string): Promise<{ status: "resolved"; sources: SourceMaterial[] } | { status: "missing" | "forbidden" | "unknown" }> {
    if (!same(scope, this.scope) || (await this.host.authorize(this.db, this.scope, "read")) !== true) return { status: "forbidden" };
    const result: SourceMaterial[] = [];
    let left = this.host.bytes;
    if (refs.length > this.host.rows) return { status: "unknown" };
    const records = new Map<string, RevisionRecord | undefined>();
    let proof: BasisCheck;
    try {
      proof = await this.walk({ scope: scope.path, sources: [...refs], reads: [], contracts: [] }, [], records);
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
        if (!(await this.visible(ref, recipient))) return { status: "forbidden" };
        if (!row) return (await this.head(ref)) ? { status: "unknown" } : { status: "missing" };
        if (!row.audience.includes(recipient)) return { status: "forbidden" };
        for (const r of [row.material.requiredBy, row.material.recoveryRef]) {
          if (r && (!(await this.visible(r, recipient)) || !(await this.visible(r)))) return { status: "forbidden" };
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

  async append(db: PgTx, input: RevisionRecord, expected: Ref | null, own?: number): Promise<Ref> {
    await this.write(db);
    this.bounded(input, input.audience.length + sources(input.basis).length);
    requireEvidence((await this.host.attest(db, input)) === true, "forbidden");
    const { source: ref, size } = input.material;
    requireEvidence(input.origin && input.author && input.audience.length && Number.isSafeInteger(size) && size >= 0);
    requireEvidence(await this.visible(ref, this.host.recipient, db), "forbidden");
    const saved = await db.get<{ matches: boolean }>(
      'SELECT (body = $1) AS matches FROM evidence_revision WHERE "user" = $2 AND path = $3 AND origin = $4',
      [encode(input), this.user, this.path, input.origin],
    );
    if (saved) {
      requireEvidence(saved.matches, "conflict");
      return ref;
    }
    const key = slot(ref);
    await this.guard(db, [key], own);
    requireEvidence((!expected || key === slot(expected)) && (await this.head(ref, db)) === expected?.rev, "stale");
    const parents = new Map<string, RevisionRecord | undefined>();
    requireEvidence((await this.walk(input.basis, [], parents, false, db)).status === "current", "stale");
    if (expected) {
      requireEvidence(await this.record(expected, new ReadBudget(this.host), db), "stale");
      await this.mark(db, digest(expected), digest(expected), null);
    }
    const written = await db.get<{ seq: number }>(
      'INSERT INTO evidence_revision ("user", path, slot, rev, origin, body) VALUES ($1, $2, $3, $4, $5, $6) RETURNING seq',
      [this.user, this.path, key, ref.rev, input.origin, encode(input)],
    );
    await this.retain(db, { table: "evidence_revision", value: input }, written!.seq);
    await db.run(
      'INSERT INTO evidence_head ("user", path, slot, rev) VALUES ($1, $2, $3, $4) ON CONFLICT ("user", path, slot) DO UPDATE SET rev = EXCLUDED.rev',
      [this.user, this.path, key, ref.rev],
    );
    // Predicate reads are dependencies even when the query returned no rows.
    const budget = new ReadBudget(this.host);
    for (const parent of sources(input.basis)) {
      const node = digest(parent);
      if (!parents.get(node)) continue;
      parents.delete(node);
      await this.addEdge(db, {
        id: digest(["basis", parent, ref]), from: parent, to: ref, relation: "use",
        strength: "direct", producer: input.producer, audience: input.audience,
      }, budget, true, own);
    }
    return ref;
  }

  async link(db: PgTx, edge: Edge, own?: number): Promise<EvidenceEdge> {
    await this.write(db);
    return await this.addEdge(db, edge, new ReadBudget(this.host), false, own);
  }

  private async addEdge(db: PgTx, edge: Edge, budget: ReadBudget, proven: boolean, own?: number): Promise<EvidenceEdge> {
    const body = budget.take(encode(edge), edge.audience.length);
    requireEvidence((await this.host.attest(db, edge)) === true, "forbidden");
    requireEvidence(edge.id && edge.audience.length && (proven || ((await this.record(edge.from, budget, db)) && (await this.record(edge.to, budget, db)))));
    requireEvidence(
      (await this.visible(edge.from, this.host.recipient, db))
      && (await this.visible(edge.to, this.host.recipient, db))
      && (!edge.reasonRef || (await this.visible(edge.reasonRef, this.host.recipient, db))),
      "forbidden",
    );
    const old = await db.get<{ seq: number; matches: boolean }>(
      'SELECT seq, (body = $1) AS matches FROM evidence_edge WHERE "user" = $2 AND path = $3 AND id = $4',
      [body, this.user, this.path, edge.id],
    );
    if (old) {
      requireEvidence(old.matches, "conflict");
      return { ...edge, recordedSeq: sequence(old.seq) };
    }
    await this.guard(db, [slot(edge.to)], own);
    const result = await db.get<{ seq: number }>(
      'INSERT INTO evidence_edge ("user", path, id, source, derived, body) VALUES ($1, $2, $3, $4, $5, $6) RETURNING seq',
      [this.user, this.path, edge.id, digest(edge.from), digest(edge.to), body],
    );
    const seq = result!.seq;
    await this.retain(db, { table: "evidence_edge", value: edge }, seq);
    for (const reader of new Set(edge.audience)) {
      await db.run(
        'INSERT INTO evidence_audience ("user", path, reader, source, derived, edge) VALUES ($1, $2, $3, $4, $5, $6)',
        [this.user, this.path, reader, digest(edge.from), digest(edge.to), seq],
      );
    }
    if (!proven && propagates(edge) && (edge.strength === "unknown" ||
      (await this.compare({ scope: this.scope.path, sources: [edge.from], reads: [], contracts: [] }, db)).status !== "current")) {
      await this.mark(db, digest(edge.to), digest(edge.from), edge.id);
    }
    return { ...edge, recordedSeq: sequence(Number(seq)) };
  }

  private async mark(db: PgTx, node: string, source: string, via: string | null): Promise<void> {
    await db.run(
      'INSERT INTO evidence_stale ("user", path, node, source, via) VALUES ($1, $2, $3, $4, $5) ON CONFLICT ("user", path, node) DO NOTHING',
      [this.user, this.path, node, source, via],
    );
  }

  // The durable frontier doubles as the visited set. A late link checks its own
  // parent above, so no insertion behind a completed cursor can restore stale input.
  async invalidate(db: PgTx, changed: Ref[], signal?: AbortSignal): Promise<{ visited: number; more: boolean }> {
    await this.write(db, signal);
    this.bounded(changed, changed.length);
    const budget = new ReadBudget(this.host);
    for (const ref of changed) {
      requireEvidence((await this.visible(ref, this.host.recipient, db)) && (await this.record(ref, budget, db))?.audience.includes(this.host.recipient), "forbidden");
      await this.guard(db, [slot(ref)]);
      await this.mark(db, digest(ref), digest(ref), null);
    }
    const nextSql = 'SELECT seq, node, through FROM evidence_stale WHERE "user" = $1 AND path = $2 AND done = 0 ORDER BY seq LIMIT 1';
    const seekSql = `SELECT seq, CASE WHEN octet_length(body) <= $1 THEN body END AS body FROM evidence_edge
      WHERE "user" = $2 AND path = $3 AND source = $4 AND seq > $5 ORDER BY seq LIMIT 1`;
    let visited = 0;
    while (budget.rows) {
      signal?.throwIfAborted();
      const work = await db.get<{ seq: number; node: string; through: number }>(nextSql, [this.user, this.path]);
      if (!work) break;
      const row = await db.get<{ seq: number; body: string | null }>(seekSql, [budget.bytes, this.user, this.path, work.node, work.through]);
      if (row) {
        if (row.body === null && (visited || changed.length)) break;
        const edge: Edge = JSON.parse(budget.take(row.body));
        if (propagates(edge)) await this.mark(db, digest(edge.to), work.node, edge.id);
      } else budget.take("");
      await db.run(
        'UPDATE evidence_stale SET through = $1, done = $2 WHERE "user" = $3 AND seq = $4',
        [row?.seq ?? work.through, row ? 0 : 1, this.user, work.seq],
      );
      visited++;
    }
    return { visited, more: !!(await db.get(nextSql, [this.user, this.path])) };
  }

  async previewCorrection(query: PreviewQuery) {
    const budget = new ReadBudget(this.host);
    const seen = new Map<string, Awaited<ReturnType<EvidenceService["describe"]>> | undefined>();
    return await preview(this, query, budget, async (ref) => {
      const key = digest(ref);
      if (seen.has(key)) return seen.get(key);
      const record = (await this.visible(ref)) ? await this.record(ref, budget) : undefined;
      const info = record && record.audience.includes(this.host.recipient)
        ? { type: record.type, unavailable: !!record.unavailable || record.type === "unknown" } : undefined;
      seen.set(key, info);
      return info;
    });
  }

  async depend(db: PgTx, decision: Dependency, expected: string | null): Promise<void> {
    await this.write(db);
    this.bounded(decision);
    requireEvidence((await this.host.attest(db, decision)) === true, "forbidden");
    requireEvidence(decision.id && decision.decisionRev && decision.scene === this.scope.path.scene
      && decision.consumingInput === this.scope.path.input && decision.beat);
    await this.guard(db, [digest(["dependency", decision.id])]);
    const basis = { scope: this.scope.path, sources: [decision.minimum, decision.reasonRef, ...decision.sourceRefs,
      ...("kind" in decision.producer ? [decision.producer] : [])], reads: [], contracts: [] };
    const check = await this.compare(basis, db);
    if (check.status !== "current") throw new EvidenceError(check.status);
    const old = await db.get<{ rev: string }>(
      'SELECT rev FROM dependency WHERE "user" = $1 AND path = $2 AND id = $3 ORDER BY seq DESC LIMIT 1',
      [this.user, this.path, decision.id],
    );
    requireEvidence((old?.rev ?? null) === expected, "stale");
    const written = await db.get<{ seq: number }>(
      'INSERT INTO dependency ("user", path, id, rev, scene, body) VALUES ($1, $2, $3, $4, $5, $6) RETURNING seq',
      [this.user, this.path, decision.id, decision.decisionRev, decision.scene, encode({ decision, actor: this.scope.principal })],
    );
    await this.retain(db, { table: "dependency", value: decision }, written!.seq);
  }

  // The producer verifies the exact observation, even on replay. An id covers
  // one material in one request. Neither a later stage nor a retry fills a gap.
  async delivery(db: PgTx, observation: Delivery): Promise<void> {
    await this.write(db);
    this.bounded(observation);
    const { id, recipient, request, source } = observation;
    requireEvidence([id, request, recipient, observation.conversation].every(named));
    const budget = new ReadBudget(this.host);
    const record = (await this.visible(source, recipient, db)) ? await this.record(source, budget, db) : undefined;
    requireEvidence(record && record.audience.includes(recipient) && (await this.host.observed(db, observation)) === true, "forbidden");
    const body = encode(observation);
    // At most six stages exist for one id. Replaying an earlier exact stage
    // after a lost answer must neither append nor regress the latest view.
    const old = await db.get<{ body: string | null }>(
      'SELECT CASE WHEN octet_length(body) <= $1 THEN body END AS body FROM delivery WHERE "user" = $2 AND path = $3 AND id = $4 ORDER BY seq DESC LIMIT 1',
      [budget.bytes, this.user, this.path, id],
    );
    const prior: Delivery | undefined = old ? JSON.parse(budget.take(old.body)) : undefined;
    if (prior && !successors[prior.status].includes(observation.status)) {
      requireEvidence(
        await db.get(
          'SELECT 1 FROM (SELECT body FROM delivery WHERE "user" = $1 AND path = $2 AND id = $3 ORDER BY seq DESC LIMIT 6) AS recent WHERE body = $4',
          [this.user, this.path, id, body],
        ),
        "conflict",
      );
      return;
    }
    validateDelivery(record.material, observation, prior);
    const written = await db.get<{ seq: number }>(
      'INSERT INTO delivery ("user", path, id, recipient, request, body) VALUES ($1, $2, $3, $4, $5, $6) RETURNING seq',
      [this.user, this.path, id, recipient, request, body],
    );
    await this.retain(db, { table: "delivery", value: observation }, written!.seq);
  }

  // Persist only a fingerprint of the Pi cut. The harness owns the session data.
  async markRelease(db: PgTx, cut: ReleaseCut, stagedOrd: number, saved?: Ref): Promise<void> {
    await this.write(db);
    this.bounded(cut, cut.parts.length + cut.sessions.length + cut.windows.length);
    requireEvidence(same(cut.scope, this.scope.path) && cut.prepare && cut.lead && cut.sessions.length
      && validSequence(cut.high) && Number.isSafeInteger(stagedOrd) && stagedOrd >= 0
      && cut.sessions.every(s => s.key && s.incarnation && s.inbox && Number.isSafeInteger(s.entry)
        && s.entry >= 0 && Number.isSafeInteger(s.conversation) && s.conversation >= 0)
      && cut.sessions.some(s => s.key === cut.lead) && (!cut.writer || cut.sessions.some(s => s.key === cut.writer)));
    requireEvidence((await this.host.observed(db, cut)) === true && (!saved || (await this.readable(saved, this.host.recipient, db))), "forbidden");
    const { state, completion, ...point } = cut;
    requireEvidence(state !== "unresolved" && (state !== "complete" || completion), "unresolved");
    const proof = digest([this.scope, point, stagedOrd]);
    const budget = new ReadBudget(this.host);
    const get = async (mark: string) => {
      const row = await db.get<{ body: string | null }>(
        'SELECT CASE WHEN octet_length(body) <= $1 THEN body END AS body FROM evidence_cut WHERE "user" = $2 AND path = $3 AND token = $4 AND mark = $5',
        [budget.bytes, this.user, this.path, cut.prepare, mark],
      );
      return row ? JSON.parse(budget.take(row.body)) : undefined;
    };
    const prior = await get("prepared");
    if (state === "complete") requireEvidence(prior?.proof === proof, "unresolved");
    const old = state === "prepared" ? prior : await get(state);
    if (old) {
      requireEvidence(old.proof === proof && old.completion === completion && same(old.saved, saved), "conflict");
      return;
    }
    const high = (await db.get<{ high: number }>(
      'SELECT coalesce(max(seq), 0)::bigint AS high FROM evidence_revision WHERE "user" = $1 AND path = $2',
      [this.user, this.path],
    ))!.high;
    const body = { proof, stagedOrd, saved, completion, high: prior?.high ?? high };
    this.bounded(body);
    await db.run(
      'INSERT INTO evidence_cut ("user", path, token, mark, body) VALUES ($1, $2, $3, $4, $5)',
      [this.user, this.path, cut.prepare, state, encode(body)],
    );
    const gen = await db.get<{ rec: number }>("SELECT currval('public.rpe_evidence_unplaced_seq')::bigint AS rec");
    await this.retain(db, { table: "evidence_cut", value: cut, saved }, gen!.rec);
  }

  async carry(cut: ReleaseCut): Promise<{ stagedOrd: number; high: number; parts: Ref[]; saved?: Ref }> {
    await this.check("read");
    this.bounded(cut, cut.parts.length + cut.sessions.length + cut.windows.length);
    requireEvidence(cut.state === "complete" && same(cut.scope, this.scope.path), "unresolved");
    const budget = new ReadBudget(this.host);
    const row = await this.db.get<{ body: string | null }>(
      'SELECT CASE WHEN octet_length(body) <= $1 THEN body END AS body FROM evidence_cut WHERE "user" = $2 AND path = $3 AND token = $4 AND mark = \'complete\'',
      [budget.bytes, this.user, this.path, cut.prepare],
    );
    requireEvidence(row, "unresolved");
    const { state, completion, ...point } = cut;
    const { proof, stagedOrd, high, saved, completion: token } = JSON.parse(budget.take(row.body));
    requireEvidence(completion === token && proof === digest([this.scope, point, stagedOrd]), "conflict");
    for (const r of cut.parts) requireEvidence(await this.visible(r), "forbidden");
    if (saved) requireEvidence(await this.visible(saved), "forbidden");
    return { stagedOrd, high, parts: structuredClone(cut.parts), saved };
  }

  async publish(scope: TrustedScope, event: WorkEvent): Promise<EventAck> {
    const value = structuredClone(event);
    const caller = structuredClone(scope);
    return await this.host.writes.run(async (db) => {
      await this.check("write", caller, undefined, undefined, db);
      this.bounded(value);
      const { sourceStore, generation, seq, id } = value;
      requireEvidence(id && sourceStore && validSequence(seq) && generation === caller.generation
        && same(value.scope, caller.path) && (await this.host.producer(db, value)) === true, "forbidden");
      const old = await db.get<{ matches: boolean }>(
        'SELECT (body = $1) AS matches FROM event_inbox WHERE "user" = $2 AND owner = $3 AND store = $4 AND id = $5',
        [encode(value), this.user, this.owner, sourceStore, id],
      );
      if (old) {
        requireEvidence(old.matches, "conflict");
        return { sourceStore, generation, seq, id, status: "duplicate" };
      }
      requireEvidence(
        !(await db.get('SELECT 1 FROM event_inbox WHERE "user" = $1 AND owner = $2 AND store = $3 AND position = $4', [this.user, this.owner, sourceStore, seq])),
        "conflict",
      );
      await db.run(
        'INSERT INTO event_inbox ("user", owner, store, generation, id, position, work, body) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)',
        [this.user, this.owner, sourceStore, generation, id, seq, digest(value.work), encode(value)],
      );
      const gen = await db.get<{ rec: number }>("SELECT currval('public.rpe_evidence_unplaced_seq')::bigint AS rec");
      await this.retain(db, { table: "event_inbox", value }, gen!.rec);
      requireEvidence((await this.host.intake(db, value)) === undefined);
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
