// Disposable store, ledger and page context. The preceding unregistered
// journal has only the decision projection used by step 37 in this branch.
import { afterEach } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Basis, EffectIntent, Ref, TrustedChatScope } from "rp-harness/contract";
import { openDatabase, WriteQueue } from "../../src/app/database";
import { migrate, Migrations } from "../../src/app/migrations";
import type { DependencyEdit } from "../../src/shared/api/dependencies";
import { STORE_MIGRATIONS } from "../../src/store";
import { HARNESS_MIGRATIONS } from "../../src/turn/tables";
import { DEPENDENCY_STEP } from "../../src/turn/dependency-tables";
import {
  type DependencyCut, type DependencyHost, type DependencyProof, type ReceivingRequest,
  SceneDependencies, dependencyDigest, requireChoice,
} from "../../src/turn/dependencies";
import { testStore, USER } from "../store/fixtures";

export const target = { scene: "hall", beat: "doorway", consumingInput: "entry" };
export const edge = {
  ...target, action: "set", id: "intercept", assignment: "watch", piece: "witness", version: "v1", attempt: "a1",
  mode: "required", stage: "release", minimum: "response", reasonRef: "sight", sourceRefs: ["hint"],
} satisfies DependencyEdit;
export const signal = new AbortController().signal;
export const ref = (id: string): Ref => ({ id, space: "fiction", kind: "source", rev: "one", digest: dependencyDigest(id) });
export const work = { assignment: edge.assignment, piece: edge.piece, attempt: edge.attempt };
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => { while (cleanup.length) await cleanup.pop()!(); });

export async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), "dependencies-"));
  const file = join(dir, "test.db");
  let db = openDatabase(file, 2000);
  cleanup.push(async () => { db.close(); await rm(dir, { recursive: true, force: true }); });
  function upgrade(add: boolean) {
    const registry = new Migrations();
    registry.add("store", STORE_MIGRATIONS);
    const prior = HARNESS_MIGRATIONS.filter(s => s.version < 37);
    registry.add("harness", add ? [...prior, DEPENDENCY_STEP] : prior);
    migrate(db, registry, { user: USER, version: add ? "after" : "before", backups: join(dir, "backups"), now: () => 1 });
  }
  upgrade(false);
  db.exec(`CREATE TABLE IF NOT EXISTS dependency (
    seq INTEGER PRIMARY KEY AUTOINCREMENT, user TEXT NOT NULL, path TEXT NOT NULL,
    id TEXT NOT NULL, rev TEXT NOT NULL, scene TEXT NOT NULL, body TEXT NOT NULL, UNIQUE(user,path,id,rev))`);
  const { s, store, world, revision } = testStore({ db });
  const chat = "inn";
  s.createChat({ id: chat, world: world.id, revision });
  function begin(input: string, turn: string, session?: string): DependencyCut {
    const t = s.beginTurn({ chat, id: turn, kind: "new" });
    const sid = session ?? s.openSession({ chat, scene: target.scene, turn }).id;
    const run = "run-" + turn;
    db.run("INSERT INTO turn_ledger(user,turn,chat,session,message,created) VALUES(?,?,?,?, '{}',0)", [USER, turn, chat, sid]);
    db.run("INSERT INTO turn_run(user,id,turn,chat,session,kind,status,received) VALUES(?,?,?,?,?,'new','running',0)",
      [USER, run, turn, chat, sid]);
    const scope: TrustedChatScope = { user: USER, chat, session: sid, turn, host: "story", principal: "author",
      grant: ref("executive"), generation: "boot", path: { space: "fiction", branch: "east", epoch: "first",
        scene: target.scene, input, turn, attempt: "exec" } };
    return { scope, run, work: { assignment: "executive", attempt: "exec", run }, holdRev: "one", node: t.node, head: s.chat(chat)!.head, reader: "writer", incarnation: "one",
      input: ref(input), stamp: "cut", paused: false };
  }
  let cut = begin(target.consumingInput, "first");
  upgrade(true);
  let writes = new WriteQueue(db, 50);
  cleanup.push(async () => { await writes.close(); });
  const basis = (): Basis => ({ scope: cut.scope.path, sources: [], contracts: [], reads: [] });
  const proof: DependencyProof = { versionRef: { ...ref("attempt"), rev: edge.version }, minimum: ref("minimum"), attempt: work,
    basis: basis(), started: 1, resultHandle: null, head: { id: edge.piece, assignment: edge.assignment, slot: 0, rev: "one",
      changed: 2, freshness: "current", state: "running", lastSeq: "1", detail: ref("detail"),
      current: { attempt: work.attempt, piece: work.piece, generation: "boot", submission: "submission" } } };
  const facts = {
    authorized: true, disclosed: true, clock: 20, rollback: false, hidden: new Set<string>(), stale: new Set<string>(),
    wakes: new Array<string>(), limits: { pageRows: 10, pageBytes: 32768, readBytes: 100000, readSources: 100 },
  };
  let request: ReceivingRequest | undefined;
  let intent: EffectIntent | undefined;
  const host: DependencyHost = {
    evidence: {
      get db() { return db; }, get scope() { return cut.scope; }, path: "east", owner: "author",
      host: { get writes() { return writes; }, now: () => facts.clock, recipient: "writer" },
      visible: r => !facts.hidden.has(r.id),
      compare: b => b.sources.some(r => facts.stale.has(r.id)) ? { status: "conflict", changed: b.sources } : { status: "current" },
      guard: into => requireChoice(into === db && into.inTransaction, "unavailable"),
      depend(into, decision, expected) {
        const last = into.query<{ rev: string }, string[]>(
          "SELECT rev FROM dependency WHERE user=? AND path=? AND id=? ORDER BY seq DESC LIMIT 1"
        ).get(USER, this.path, decision.id);
        requireChoice((last?.rev ?? null) === expected, "stale");
        into.run("INSERT INTO dependency(user,path,id,rev,scene,body) VALUES(?,?,?,?,?,?)",
          [USER, this.path, decision.id, decision.decisionRev, decision.scene, JSON.stringify({ decision, actor: cut.scope.principal })]);
      },
    },
    limits: () => facts.limits,
    currentCut: () => facts.authorized ? cut : undefined,
    admission: () => intent,
    resolve: (_, __, id) => id === "absent" ? undefined : ref(id),
    disclose: () => facts.disclosed,
    proof: () => proof,
    receiving: () => request,
    decision(into) {
      requireChoice(into === db && into.inTransaction && !facts.rollback, "unavailable");
      return undefined;
    },
    wake: (_, rev) => facts.wakes.push(rev),
  };
  function admit(edit: DependencyEdit, op: string) {
    return intent = { op, index: 0, kind: "scene_dependency", actor: "author", target: edit.id, argsDigest: dependencyDigest(edit),
      origin: { assignment: "executive", attempt: "exec", run: cut.run }, basis: basis() };
  }
  function complete(id = "observation"): ReceivingRequest {
    proof.head.state = "completed";
    proof.head.result = { work, result: ref(id), provisional: false };
    proof.resultHandle = id;
    return request = { work, reader: cut.reader, incarnation: cut.incarnation, conversation: "account",
      request: "seen", input: cut.input, receipt: ref("received"), at: 25, delivery: { source: ref(id), id: "material", request: "seen", recipient: cut.reader,
        conversation: "account", status: "response", offeredSeq: "1", responseSeq: "4", mode: "required", form: "whole",
        size: 10, unit: "bytes" } };
  }
  return {
    host, facts, store, dir, proof, admit, complete, chat, get cut() { return cut; },
    get db() { return db; }, get writes() { return writes; }, get service() { return new SceneDependencies(host); },
    async save(edit: DependencyEdit = edge, op = "press") {
      admit(edit, op);
      return new SceneDependencies(host).decide(edit, op, signal);
    },
    async restart() {
      await writes.close();
      db.close();
      db = openDatabase(file, 2000);
      upgrade(true);
      writes = new WriteQueue(db, 50);
    },
    async later() {
      await writes.run(() => {
        s.tieTurn("first", { message: "reply", hash: dependencyDigest("reply"), date: 1 });
        db.run("UPDATE turn_ledger SET released_at=1");
        db.run("UPDATE turn_run SET ended=1,released=1");
        cut = begin("correction", "second", cut.scope.session);
        proof.basis = basis();
      });
    },
  };
}
