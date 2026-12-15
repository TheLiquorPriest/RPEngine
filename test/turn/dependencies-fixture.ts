// Invented producer facts, real evidence journal, WorkBridge, migrations and turn store.
import { afterEach } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Basis, Delivery, EffectIntent, PieceSummary, Ref, TrustedChatScope, WorkEvent } from "rp-harness/contract";
import { openDatabase, WriteQueue } from "../../src/app/database";
import { migrate, Migrations } from "../../src/app/migrations";
import type { DependencyCommand, DependencyEdit } from "../../src/shared/api/dependencies";
import { STORE_MIGRATIONS } from "../../src/store";
import { HARNESS_MIGRATIONS } from "../../src/turn/tables";
import { DEPENDENCY_STEP } from "../../src/turn/dependency-tables";
import {
  type DependencyCut, type ReceivingRequest,
  dependencyDigest, requireChoice,
} from "../../src/turn/dependencies";
import { EvidenceService } from "../../src/turn/evidence";
import { EVIDENCE_STEP } from "../../src/turn/evidence-tables";
import { WorkBridge, type WorkBinding, type WorkHost } from "../../src/turn/work";
import { WORK_STEP } from "../../src/turn/work-tables";
import {
  mountDependencies, type DependencyLease, type DependencyLocator, type ProducerPiece,
} from "../../src/turn/dependencies/mount";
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
    const prior = HARNESS_MIGRATIONS.filter(s => s.version < 35);
    registry.add("harness", add ? [...prior, EVIDENCE_STEP, WORK_STEP, DEPENDENCY_STEP] : prior);
    migrate(db, registry, { user: USER, version: add ? "after" : "before", backups: join(dir, "backups"), now: () => 1 });
  }
  upgrade(false);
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
    return { scope, run, work: { assignment: "executive", piece: "lead", attempt: "exec", session: sid, run }, holdRev: "one", node: t.node, head: s.chat(chat)!.head, reader: "writer", incarnation: "one",
      input: ref(input), stamp: "cut", paused: false };
  }
  let cut = begin(target.consumingInput, "first");
  upgrade(true);
  let writes = new WriteQueue(db, 50);
  cleanup.push(async () => { await writes.close(); });
  const basis = (): Basis => ({ scope: cut.scope.path, sources: [], contracts: [], reads: [] });
  const placement = { attempt: work.attempt, piece: work.piece, generation: "child", submission: "submission" };
  const detail = (rev: string): Ref => ({ ...ref(edge.piece), kind: "piece", rev });
  const initial: PieceSummary = { id: work.piece, assignment: work.assignment, slot: 0, rev: "v1", changed: 2,
    freshness: "current", state: "running", lastSeq: "1", detail: detail("v1"), current: { ...placement } };
  const proof: ProducerPiece = { minimum: ref("minimum"), attempt: work, basis: basis(), started: 1, resultHandle: null,
    head: structuredClone(initial), version: structuredClone(initial) };
  const facts = {
    authorized: true, disclosed: true, clock: 20, rollback: false, hidden: new Set<string>(), stale: new Set<string>(),
    wakes: new Array<string>(), limits: { pageRows: 10, pageBytes: 32768, readBytes: 100000, readSources: 100 },
    released: 0, visible: true, stamp: "one",
  };
  let request: ReceivingRequest | undefined;
  let intent: EffectIntent | undefined;
  let command: DependencyCommand | null = null;
  const events = new Map<string, { event: WorkEvent; delivery: Delivery | null }>();
  const forbidden = (): never => { throw Error("unexpected"); };
  let evidence: EvidenceService;
  let bridge: WorkBridge;
  let host: WorkHost;
  function connect() {
    const binding: WorkBinding = { scope: cut.scope, session: cut.scope.session, reader: cut.reader, store: "events",
      incarnation: cut.incarnation, origin: cut.work, seat: { kind: "turn", run: cut.run } };
    host = {
      db, writes, cursorKey: new Uint8Array(32), current: () => facts.authorized ? binding : null,
      settings: () => ({ scan: 100, rows: 20, inputBytes: 8192, bytes: 8192, minCheckMs: 1, maxCheckMs: 50 }),
      harness: { work: {
        list: forbidden, read: forbidden, details: forbidden, events: forbidden, result: forbidden, check: forbidden,
        join: forbidden, detach: forbidden, start: forbidden, steer: forbidden, answer: forbidden, cancel: forbidden,
        transfer: forbidden, subscribe: forbidden, unsubscribe: forbidden, resume: forbidden, retry: forbidden,
      } },
      approved: forbidden, edge: forbidden, permit: forbidden, receipt: forbidden, recipient: forbidden,
      changed: () => undefined, visible: () => facts.visible,
      target: () => ({ parent: cut.work, assignment: work.assignment, piece: work.piece,
        revision: facts.stamp, current: placement, executor: "witness", custodian: "lead", custody: ref("custody") }),
      producer: (_, id) => events.get(id) ?? null, result: () => proof.head.result ?? null,
      evidence: projection => evidence = new EvidenceService({
        db, writes, scope: cut.scope, store: "local", recipient: cut.reader, rows: 200, bytes: 100000,
        now: () => facts.clock, authorize: () => facts.authorized, attest: () => facts.authorized,
        external: (_, r) => facts.stale.has(r.id) ? "changed" : "current",
        visible: (_, __, recipient, r) => recipient === "writer" && !facts.hidden.has(r.id),
        observed: (_, observation) => "recipient" in observation && observation.recipient === "writer",
        ...projection,
      }),
    };
    bridge = new WorkBridge(host, binding);
  }
  function lease(locator: DependencyLocator, beat = target.beat, operation: EffectIntent | null = intent ?? null): DependencyLease {
    const original = locator.kind === "page" && locator.op === null
      ? { ...target, action: "list" as const } : command;
    return {
      evidence, bridge, work: host, limits: () => facts.limits,
      current: () => facts.authorized ? { locator, cut, command: original, intent: operation, workStore: "events", deliveryStore: "events",
        target: { ...target, consumingInput: cut.input.id, beat },
        actions: ["set", "list", "reconsider", "draft.accept", "draft.edit", "reply.release", "retry"] } : undefined,
      resolve: (_, __, id) => id === "absent" ? undefined : ref(id),
      disclose: () => facts.disclosed,
      piece: () => proof,
      request: () => request,
      decision(into) {
        requireChoice(into === db && into.inTransaction && !facts.rollback, "unavailable");
        return undefined;
      },
      wake: (_, rev) => facts.wakes.push(rev),
      release() { facts.released++; },
    };
  }
  const mounted = mountDependencies({ acquire: async locator => {
    if (locator.kind === "page" && (locator.auth.credential?.hash !== "fixture" || locator.chat !== chat ||
      (locator.op !== null && locator.op !== intent?.op))) return;
    if (locator.kind === "tool" && (locator.agent.id !== "lead" || locator.callId !== "call" ||
      locator.admission.invocation !== "call" || locator.admission.op !== intent?.op)) return;
    return lease(locator);
  } });
  function admit(edit: DependencyEdit, op: string) {
    command = structuredClone(edit);
    return intent = { op, index: 0, kind: "scene_dependency", actor: "author", target: edit.id, argsDigest: dependencyDigest([op, "approved", edit]),
      origin: cut.work, basis: basis() };
  }
  async function publish(kind: WorkEvent["kind"], delivery: Delivery | null = null) {
    const seq = BigInt(events.size + 1);
    const event: WorkEvent = { id: "event-" + seq, seq: `${seq}`, work: delivery ? cut.work : work,
      generation: cut.scope.generation, scope: cut.scope.path, sourceStore: "events", audience: [cut.reader],
      rev: delivery ? delivery.source.rev : "assignment-" + seq, kind, at: delivery ? 25 : proof.head.changed,
      ...(delivery ? { causeId: delivery.id, payloadRef: delivery.source } : proof.head.result ? { payloadRef: proof.head.result.result } : {}) };
    events.set(event.id, structuredClone({ event, delivery }));
    await bridge.port.record(cut.scope, event);
    return event;
  }
  async function transition(state: PieceSummary["state"], rev = "piece-" + (events.size + 1)) {
    facts.stamp = rev;
    Object.assign(proof.head, { state, rev, detail: detail(rev), changed: 2 + events.size, lastSeq: String(events.size + 1) });
    await publish(state);
  }
  async function complete(id = "observation", fields: Partial<Delivery> = {}): Promise<ReceivingRequest> {
    proof.head.result = { work, result: ref(id), provisional: false };
    proof.resultHandle = id;
    await transition("completed");
    await writes.run(into => evidence.append(into, { origin: id, author: "witness", type: "observation",
      producer: work, audience: [cut.reader], fields: [], basis: basis(),
      material: { source: ref(id), size: 10, unit: "utf16", mode: "required" } }, null));
    const delivery: Delivery = { source: ref(id), id: "material-" + id, request: "seen", recipient: cut.reader,
      conversation: "account", status: "response", offeredSeq: "1", placedSeq: "2", visibleSeq: "3", responseSeq: "6",
      mode: "required", form: "whole", size: 10, unit: "utf16", span: { from: 5, to: 15, part: "body", digest: ref(id).digest }, ...fields };
    const event = await publish("delivery", delivery);
    return request = { work, reader: cut.reader, incarnation: cut.incarnation, conversation: "account",
      request: "seen", input: cut.input, receipt: ref("received"), at: 25, delivery, event: event.id };
  }
  connect();
  await transition("running", "v1");
  return {
    facts, store, dir, proof, admit, complete, chat, mounted, transition, events, placement,
    approveList() { command = { ...target, action: "list" }; },
    get cut() { return cut; },
    get db() { return db; }, get writes() { return writes; }, get bridge() { return bridge; },
    forBeat(beat: string) { return mounted.service(lease({ kind: "gate" }, beat)); },
    get service() { return mounted.service(lease({ kind: "gate" })); },
    async save(edit: DependencyEdit = edge, op = "press") {
      admit(edit, op);
      return mounted.service(lease({ kind: "gate" })).decide(edit, op, signal);
    },
    async restart() {
      await writes.close();
      db.close();
      db = openDatabase(file, 2000);
      upgrade(true);
      writes = new WriteQueue(db, 50);
      connect();
    },
    async later() {
      await writes.run(() => {
        s.tieTurn("first", { message: "reply", hash: dependencyDigest("reply"), date: 1 });
        db.run("UPDATE turn_ledger SET released_at=1");
        db.run("UPDATE turn_run SET ended=1,released=1");
        cut = begin("correction", "second", cut.scope.session);
        proof.basis = basis();
      });
      connect();
      delete proof.head.result;
      proof.resultHandle = null;
      await transition("running", "v2");
      proof.version = structuredClone(proof.head);
    },
  };
}
