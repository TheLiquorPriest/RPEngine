// §5.continuity. Only an explicit executive choice adds an edge. The same
// scope-bound service handles page and tool edits and the protected writers.
import { placeDerived, unplaced } from "../app/retained";
import type { Database } from "bun:sqlite";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import type { Ref } from "../app/host-contracts";
import type {
  DependencyEdit, DependencyPage, DependencyQuery, DependencySelection, DependencyTarget, DependencyView,
} from "../shared/api/dependencies";
import { deepFreeze } from "../shared/json";
import { checkBytes } from "../app/workers/reads";
import {
  current, dependencyDigest, DependencyError, observe, requireChoice, same, selected, validRef,
  type DependencyCut, type DependencyDecision, type DependencyHost, type DependencyProof,
} from "./dependencies/proof";

export * from "./dependencies/proof";

type Stage = "draft.accept" | "draft.edit" | "reply.release";
type Row = { seq: number; digest: string; body: string | null };
type Stored = { decision: DependencyDecision; actor: string };
type Budget = { rows: number; bytes: number; pageRows: number; pageBytes: number };

export type DependencyGate = {
  ready: boolean;
  // Revalidate this complete stamp under the writer lock, including a
  // previously empty set. Only the private fence participant uses resources.
  stamp: string;
  resources: string[];
  pins: Ref[];
  blocked: DependencyView[];
};

const cursorKey = randomBytes(32);
function cursor(binding: string, seq: number): string {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", cursorKey, nonce);
  cipher.setAAD(Buffer.from(binding));
  const data = Buffer.alloc(8);
  data.writeBigUInt64BE(BigInt(seq));
  return Buffer.concat([nonce, cipher.update(data), cipher.final(), cipher.getAuthTag()]).toString("base64url");
}

function position(binding: string, token: string): number {
  try {
    const bytes = Buffer.from(token, "base64url");
    if (bytes.length !== 36 || bytes.toString("base64url") !== token) throw new DependencyError("stale");
    const decipher = createDecipheriv("aes-256-gcm", cursorKey, bytes.subarray(0, 12));
    decipher.setAAD(Buffer.from(binding));
    decipher.setAuthTag(bytes.subarray(20));
    const data = decipher.update(bytes.subarray(12, 20));
    decipher.final();
    return Number(data.readBigUInt64BE());
  } catch { throw new DependencyError("stale"); }
}

function budgetOf(host: DependencyHost): Budget {
  const { readSources: rows, readBytes: bytes, pageRows, pageBytes } = host.limits();
  requireChoice([rows, bytes, pageRows, pageBytes].every(n => Number.isSafeInteger(n) && n > 0), "unavailable");
  return { rows, bytes, pageRows, pageBytes };
}

function charge(b: Budget, value: unknown, rows = 1): void {
  requireChoice((b.rows -= rows) >= 0, "unavailable");
  try { b.bytes -= checkBytes(value, { readBytes: b.bytes }); }
  catch { throw new DependencyError("unavailable"); }
}

function selectedFields(s: DependencySelection): DependencySelection {
  const { assignment, piece, attempt, version, stage, mode, minimum } = s;
  return { assignment, piece, attempt, version, stage, mode, minimum };
}

function targetOf(t: DependencyTarget): DependencyTarget {
  return { scene: t.scene, beat: t.beat, consumingInput: t.consumingInput };
}

function resource(path: string, t: DependencyTarget, stage: DependencySelection["stage"]): string {
  return dependencyDigest(["dependencies", path, targetOf(t), stage]);
}

type DecisionBody = Omit<DependencyDecision, "saved">;

function view(d: DecisionBody, result: Pick<DependencyView, "state" | "request">, saved: DependencyDecision["saved"]): DependencyView {
  const { id, choice, decisionRev, selection, cut } = d;
  return { id, ...targetOf(d), ...selection, decisionRev, owner: cut.scope.principal,
    reasonRef: choice.reasonRef, sourceRefs: choice.sourceRefs, state: result.state, request: result.request, ...saved,
    repair: result.state === "failed" ? ["retry", "reconsider"] : result.state === "pending"
      ? ["wait", "reconsider"] : result.state === "stale" || result.state === "superseded" ? ["reconsider"] : [] };
}

const SELECT = `SELECT c.seq,c.digest,CASE WHEN octet_length(d.body)<=? THEN d.body END AS body
  FROM dependency_choice c LEFT JOIN dependency d ON d.user=c.user AND d.path=c.path AND d.id=c.id AND d.rev=c.rev
  WHERE c.user=?`;

export class SceneDependencies {
  constructor(private readonly host: DependencyHost) {}

  private read(row: Row, b: Budget): DependencyDecision {
    const { db, scope } = this.host.evidence;
    requireChoice(!unplaced(db, scope.user), "unavailable");
    requireChoice(row.body !== null && --b.rows >= 0 && (b.bytes -= Buffer.byteLength(row.body)) >= 0, "unavailable");
    const { decision, actor }: Stored = JSON.parse(row.body);
    requireChoice(actor === this.host.evidence.scope.principal && decision.cut.scope.principal === actor, "forbidden");
    requireChoice((b.rows -= decision.sourceRefs.length + 4) >= 0, "unavailable");
    return decision;
  }

  private allowed(cut: DependencyCut, d: DependencyDecision): boolean {
    const { evidence: e } = this.host;
    return d.cut.reader === cut.reader && d.cut.incarnation === cut.incarnation
      && d.cut.scope.principal === cut.scope.principal && d.cut.scope.user === cut.scope.user
      && this.host.disclose(e.db, cut, d) === true && e.visible(d.reasonRef) && e.visible(d.minimum)
      && e.visible(d.versionRef) && d.sourceRefs.every(r => e.visible(r)) && e.visible(d.cut.input) && (!d.result || e.visible(d.result));
  }

  private proof(cut: DependencyCut, s: DependencySelection, b: Budget): DependencyProof | undefined {
    const p = this.host.proof(this.host.evidence.db, cut, s, b);
    if (p) charge(b, p, 1 + p.basis.sources.length + p.basis.contracts.length + p.basis.reads.length * 3);
    return p;
  }

  private summary(d: DecisionBody, observed: ReturnType<typeof observe>, p: DependencyProof | undefined): DependencyDecision["saved"] {
    const { evidence: e } = this.host;
    const now = e.host.now();
    const run = e.db.query<{ duration: number | null }, string[]>(`SELECT released-received duration FROM turn_run
      WHERE user=? AND id=? AND turn=? AND chat=? AND session=?`).get(e.scope.user, d.cut.run,
        d.cut.scope.turn!, d.cut.scope.chat, d.cut.scope.session);
    const finished = p?.head.state === "completed" || p?.head.state === "failed" || p?.head.state === "cancelled"
      || p?.head.state === "refused";
    return {
      result: observed.result,
      freshness: observed.state === "stale" ? "stale" : p?.head.freshness ?? "unknown",
      inputToReleaseMs: run?.duration == null ? null : Math.max(0, run.duration),
      backgroundMs: p?.started == null ? null : Math.max(0, (finished ? p.head.changed : now) - p.started),
      waitMs: d.mode === "required" && (observed.ended !== null || observed.state === "pending")
        ? Math.max(0, (observed.ended ?? now) - d.at) : 0,
    };
  }

  private inspect(cut: DependencyCut, d: DependencyDecision, b: Budget) {
    const p = d.state !== "removed" && same(d.cut.input, cut.input) ? this.proof(cut, d.selection, b) : undefined;
    const state = observe(this.host, cut, d, p, b, value => charge(b, value));
    return { item: view(d, state, this.summary(d, state, p)), proof: p, receipt: state.receipt, observation: state.observation };
  }

  list(query: DependencyQuery, signal: AbortSignal): DependencyPage {
    signal.throwIfAborted();
    const b = budgetOf(this.host);
    charge(b, query, 0);
    const cut = current(this.host, "list", targetOf(query));
    const { db, path, scope: { user } } = this.host.evidence;
    requireChoice(this.host.approved(db, query), "forbidden");
    const args = [user, path, query.scene, query.beat];
    const high = db.query<{ high: number | null }, string[]>(`SELECT MAX(seq) high FROM dependency_choice
      WHERE user=? AND path=? AND scene=? AND beat=? AND current=1`).get(...args)?.high;
    const binding = dependencyDigest([cut, targetOf(query), high]);
    let after = query.cursor === undefined ? 0 : position(binding, query.cursor);
    const items: DependencyView[] = [];
    const get = db.query<Row, (string | number)[]>(SELECT + ` AND c.path=? AND c.scene=? AND c.beat=? AND c.current=1
      AND c.seq>? ORDER BY c.seq LIMIT 1`);
    const start = after;
    let bytes = b.pageBytes - Buffer.byteLength(JSON.stringify({ items, next: cursor(binding, after) }));
    while (items.length < b.pageRows && b.rows > 0 && b.bytes > 0) {
      signal.throwIfAborted();
      const row = get.get(b.bytes, ...args, after);
      if (!row) break;
      if (!row.body && after !== start) break;
      let item: DependencyView | undefined;
      try {
        const d = this.read(row, b);
        if (this.allowed(cut, d)) item = this.inspect(cut, d, b).item;
      } catch (error) {
        if (after !== start && error instanceof DependencyError && error.code === "unavailable") break;
        throw error;
      }
      if (item) {
        const size = Buffer.byteLength(JSON.stringify(item)) + (items.length ? 1 : 0);
        if (size > bytes) {
          requireChoice(items.length, "unavailable");
          break;
        }
        bytes -= size;
        items.push(item);
      }
      after = row.seq;
    }
    requireChoice(!high || after > start || after >= high, "unavailable");
    const page = { items, next: high && after < high ? cursor(binding, after) : null };
    requireChoice(Buffer.byteLength(JSON.stringify(page)) <= b.pageBytes, "unavailable");
    return page;
  }

  private resolve(cut: DependencyCut, handle: string): Ref {
    const e = this.host.evidence;
    const ref = this.host.resolve(e.db, cut, handle);
    requireChoice(ref && validRef(ref, cut.scope.path.space) && e.visible(ref), "forbidden");
    return ref;
  }

  private prepare(edit: DependencyEdit, op: string, signal: AbortSignal) {
    signal.throwIfAborted();
    const b = budgetOf(this.host);
    charge(b, edit, edit.sourceRefs.length);
    requireChoice(edit.sourceRefs.length && new Set(edit.sourceRefs).size === edit.sourceRefs.length, "invalid");
    const e = this.host.evidence;
    const cut = current(this.host, edit.action, targetOf(edit));
    const intent = this.host.admission(e.db, edit.action);
    requireChoice(intent && intent.op && intent.op === op && intent.kind === "scene_dependency"
      && intent.target === edit.id && intent.actor === cut.scope.principal && same(intent.origin, cut.work)
      && Number.isSafeInteger(intent.index) && intent.index >= 0 && same(intent.basis.scope, cut.scope.path)
      && intent.argsDigest && this.host.approved(e.db, edit), "forbidden");
    charge(b, intent, 1 + intent.basis.sources.length + intent.basis.contracts.length + intent.basis.reads.length * 3);
    const digest = dependencyDigest([intent, cut.scope, cut.reader, cut.incarnation, cut.input, edit]);
    const replay = e.db.query<Row, (string | number)[]>(SELECT + " AND c.owner=? AND c.op=? AND c.part=?")
      .get(b.bytes, cut.scope.user, e.owner, op, intent.index);
    if (replay) {
      requireChoice(replay.digest === digest, "conflict");
      const d = this.read(replay, b);
      requireChoice(this.allowed(cut, d), "forbidden");
      requireChoice(!d.receipt || e.visible(d.receipt), "forbidden");
      const item = view(d, d, d.saved);
      requireChoice(Buffer.byteLength(JSON.stringify(item)) <= b.pageBytes, "unavailable");
      return { replay: item, digest };
    }
    requireChoice(e.compare(intent.basis).status === "current", "stale");
    const last = e.db.query<Row, (string | number)[]>(SELECT + " AND c.path=? AND c.id=? AND c.current=1")
      .get(b.bytes, cut.scope.user, e.path, edit.id);
    const old = last ? this.read(last, b) : null;
    if (old) requireChoice(old.scene === edit.scene && old.beat === edit.beat && this.allowed(cut, old), "forbidden");
    const expected = "expectedRev" in edit ? edit.expectedRev : null;
    requireChoice((old?.decisionRev ?? null) === expected, "stale");
    const drop = edit.action === "reconsider" && edit.choice === "drop";
    if (drop) requireChoice(old && old.state !== "removed", "stale");
    const selection = "piece" in edit ? selectedFields(edit) : old!.selection;
    const reasonRef = this.resolve(cut, edit.reasonRef);
    const sourceRefs = edit.sourceRefs.map(key => this.resolve(cut, key));
    const p = drop ? undefined : this.proof(cut, selection, b);
    if (!drop) requireChoice(p && selected(p, selection) && validRef(p.minimum, cut.scope.path.space)
      && e.visible(p.minimum) && validRef(p.versionRef, cut.scope.path.space) && e.visible(p.versionRef)
      && same(p.basis.scope, cut.scope.path), "stale");
    // Dropping a broken link cites the new decision evidence. Never require
    // the obsolete producer to become current before allowing removal.
    const minimum = p?.minimum ?? reasonRef;
    const basis = p?.basis ?? intent.basis;
    requireChoice(e.compare({ ...basis, sources: [...basis.sources, cut.input, minimum, reasonRef, ...sourceRefs, ...(p ? [p.versionRef] : [])] }).status === "current", "stale");
    const body: DecisionBody = {
      ...targetOf(edit), id: edit.id, selection, producer: p?.attempt ?? old!.producer,
      store: p?.store ?? old!.store, versionEvent: p?.versionEvent ?? old!.versionEvent,
      anchor: p?.anchor ?? old!.anchor, submission: p?.submission ?? old!.submission,
      versionRef: p?.versionRef ?? old!.versionRef, stage: selection.stage,
      mode: selection.mode === "required" ? "required" : "reference", minimum, reasonRef, sourceRefs,
      decisionRev: dependencyDigest([digest, expected]), state: drop ? "removed" : "pending",
      choice: edit, cut, basis, at: e.host.now(), result: null, request: null, receipt: null,
    };
    const observed = observe(this.host, cut, body, p, b, value => charge(b, value));
    requireChoice(observed.state !== "stale" && observed.state !== "superseded", "stale");
    const d: DependencyDecision = { ...body, state: observed.state, request: observed.request,
      receipt: observed.receipt, saved: this.summary(body, observed, p) };
    d.result = p?.head.state === "completed" ? p.head.result?.result ?? null : null;
    charge(b, d);
    requireChoice(this.allowed(cut, d), "forbidden");
    const item = view(d, observed, d.saved);
    requireChoice(Buffer.byteLength(JSON.stringify(item)) <= b.pageBytes, "unavailable");
    return { digest, old, expected, d, item, intent, stamp: dependencyDigest([cut, p ?? null, observed, reasonRef, sourceRefs]) };
  }

  async decide(input: DependencyEdit, op: string, signal: AbortSignal): Promise<DependencyView> {
    signal.throwIfAborted();
    charge(budgetOf(this.host), [input, op], 0);
    const edit = deepFreeze(structuredClone(input));
    const before = this.prepare(edit, op, signal);
    if (before.replay) return before.replay;
    const e = this.host.evidence;
    const result = await e.host.writes.run(db => {
      requireChoice(db === e.db && db.inTransaction, "unavailable");
      const now = this.prepare(edit, op, signal);
      requireChoice(before.digest === now.digest, "conflict");
      if (now.replay) return { item: now.replay, changed: false };
      requireChoice(before.stamp === now.stamp, "stale");
      const { d, intent, expected, old } = now;
      const resources = [resource(e.path, d, d.stage)];
      if (old) resources.push(resource(e.path, old, old.stage));
      e.guard(db, resources);
      e.depend(db, d, expected);
      if (old) requireChoice(db.run(`UPDATE dependency_choice SET current=0
        WHERE user=? AND path=? AND id=? AND rev=? AND current=1`,
        [e.scope.user, e.path, d.id, expected]).changes === 1, "stale");
      const choice = db.run(`INSERT INTO dependency_choice(user,owner,path,op,part,digest,id,rev,scene,beat,session,input,stage,blocking)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, [e.scope.user, e.owner, e.path, op, intent.index, now.digest, d.id, d.decisionRev,
        d.scene, d.beat, d.cut.scope.session, d.consumingInput, d.stage, Number(d.mode === "required" && d.state !== "removed")]);
      placeDerived(db, d.cut.scope, e.path, d.cut.scope.session,
        { table: "dependency_choice", row: choice.lastInsertRowid, run: d.cut.run });
      requireChoice(this.host.decision(db, d) === undefined, "unavailable");
      return { item: now.item, changed: true };
    }, "recording a scene dependency", signal);
    if (result.changed) this.host.wake(targetOf(edit), result.item.decisionRev);
    return result.item;
  }

  // Both draft and release check draft requirements. Only release checks
  // release requirements. Reference rows never consume this reader's budget.
  gate(target: DependencyTarget, action: Stage): DependencyGate {
    const b = budgetOf(this.host);
    charge(b, target, 0);
    const cut = current(this.host, action, targetOf(target));
    const e = this.host.evidence;
    const blocked: DependencyView[] = [];
    const stamps: string[] = [];
    const resources: string[] = [];
    const pins: Ref[] = [cut.input, cut.scope.grant];
    const stages: DependencySelection["stage"][] = action === "reply.release" ? ["draft", "release"] : ["draft"];
    const next = e.db.query<Row, (string | number)[]>(SELECT + ` AND c.path=? AND c.scene=? AND c.beat=? AND c.input=?
      AND c.stage=? AND c.current=1 AND c.blocking=1 AND c.seq>? ORDER BY c.seq LIMIT 1`);
    for (const stage of stages) {
      resources.push(resource(e.path, target, stage));
      let after = 0;
      for (;;) {
        const row = next.get(b.bytes, cut.scope.user, e.path, target.scene, target.beat, target.consumingInput, stage, after);
        if (!row) break;
        const d = this.read(row, b);
        requireChoice(this.allowed(cut, d), "forbidden");
        const { item, proof, receipt, observation } = this.inspect(cut, d, b);
        if (item.state !== "satisfied") blocked.push(item);
        else {
          pins.push(d.versionRef, d.reasonRef, d.minimum, ...d.sourceRefs, ...d.basis.sources, ...d.basis.contracts);
          for (const read of d.basis.reads) pins.push(read.query, read.collection, read.visibility);
          if (receipt) pins.push(receipt);
          if (proof?.head.result) pins.push(proof.head.detail, proof.head.result.result);
        }
        stamps.push(dependencyDigest([d.decisionRev, proof ?? null, item.state, item.request, receipt, observation]));
        resources.push(dependencyDigest(["dependency", d.id]));
        after = row.seq;
      }
    }
    requireChoice(blocked.length <= b.pageRows && Buffer.byteLength(JSON.stringify(blocked)) <= b.pageBytes, "unavailable");
    return { ready: !blocked.length, blocked, resources, pins, stamp: dependencyDigest([action, targetOf(target), cut, stamps]) };
  }

  atWriter(db: Database, target: DependencyTarget, action: Stage, expectedStamp: string): void {
    requireChoice(db.inTransaction && db === this.host.evidence.db, "unavailable");
    const fresh = this.gate(target, action);
    requireChoice(fresh.ready && fresh.stamp === expectedStamp, "stale");
  }

  // Re-enter through WorkBridge's authorized retry, never through a new
  // assignment. No replacement attempt inherits the decision.
  retry(db: Database, target: DependencyTarget, id: string, decisionRev: string) {
    const e = this.host.evidence;
    requireChoice(db.inTransaction && db === e.db, "unavailable");
    const cut = current(this.host, "retry", targetOf(target));
    const b = budgetOf(this.host);
    const row = db.query<Row, (string | number)[]>(SELECT + " AND c.path=? AND c.id=? AND c.current=1")
      .get(b.bytes, cut.scope.user, e.path, id);
    requireChoice(row, "forbidden");
    const d = this.read(row, b);
    requireChoice(this.allowed(cut, d) && same(targetOf(d), targetOf(target)), "forbidden");
    const { item, proof } = this.inspect(cut, d, b);
    requireChoice(proof && decisionRev === d.decisionRev && item.state === "failed", "stale");
    return { work: proof.attempt, expectedRev: proof.head.rev, basis: proof.basis };
  }
}
