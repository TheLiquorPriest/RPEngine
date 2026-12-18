// Invented producer facts, real evidence journal, migrations and turn store.
import { afterEach } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Basis, Delivery, EffectIntent, PieceSummary, Ref, Sequence, SourceMaterial, TrustedChatScope, WorkEvent } from "../../src/shared/host-contracts";
import { openDatabase, WriteQueue } from "../../src/app/database";
import { migrate, Migrations } from "../../src/app/migrations";
import type { DependencyCommand, DependencyEdit } from "../../src/shared/api/dependencies";
import { STORE_MIGRATIONS } from "../../src/store";
import { HARNESS_MIGRATIONS } from "../../src/turn/tables";
import { EvidenceService } from "../../src/turn/evidence";
import {
  type DependencyCut, type ReceivingRequest,
  dependencyDigest, requireChoice,
} from "../../src/turn/dependencies";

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
export const ref = (id: string): Ref => ({ id, space: "fiction", kind: "source", rev: "one", digest: createHash("sha256").update(id).digest("hex") });
export const work = { assignment: edge.assignment, piece: edge.piece, attempt: edge.attempt };
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => { while (cleanup.length) await cleanup.pop()!(); });

// A different recipient's unverified private delivery. This fixture exercises
// the receiving journal without depending on the retired Talk producer.
export async function protectedReference(text: string) {
  const material: SourceMaterial = { source: ref(text), unit: "bytes", size: Buffer.byteLength(text), mode: "required" };
  const recipient = "assistant-1";
  const offered: Delivery = { ...material, id: "other", request: "request", recipient, conversation: "first",
    status: "offered", form: "unknown", offeredSeq: "1" };
  const items: Delivery[] = [offered, { ...offered, status: "unknown" }];
  return { material, history: { items }, recipient };
}

export async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), "dependencies-"));
  const file = join(dir, "test.db");
  let db = openDatabase(file, 2000);
  cleanup.push(async () => { db.close(); await rm(dir, { recursive: true, force: true }); });
  function upgrade(add: boolean) {
    const registry = new Migrations();
    registry.add("store", STORE_MIGRATIONS);
    const prior = HARNESS_MIGRATIONS.filter(s => s.version < 37);
    registry.add("harness", add ? HARNESS_MIGRATIONS : prior);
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
    db.run("INSERT INTO turn_run(user,id,trace_run,turn,chat,session,kind,status,received) VALUES(?,?,?,?,?,?,'new','running',0)",
      [USER, run, run, turn, chat, sid]);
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
    released: 0, visible: true, target: true, stamp: "one",
  };
  const requests = new Map<Delivery["status"], ReceivingRequest>();
  const results = new Map<string, Ref>();
  let position = 0n;
  let coverage = 0n;

  let intent: EffectIntent | undefined;
  let command: DependencyCommand | null = null;
  const events = new Map<string, { event: WorkEvent; delivery: Delivery | null }>();
  const forbidden = (): never => { throw Error("unexpected"); };
  let evidence: EvidenceService;
  let bridge: DependencyLease["bridge"];
  let host: DependencyLease["work"];
  let receiving: EvidenceService;
  function connect() {
    const binding = { scope: cut.scope, session: cut.scope.session, reader: cut.reader, store: "events",
      incarnation: cut.incarnation, origin: cut.work, seat: { kind: "turn", run: cut.run } };
    host = {
      current: () => facts.authorized ? binding : null,
      visible: () => facts.visible,
      target: () => !facts.target ? null : ({ assignment: work.assignment, piece: work.piece,
        revision: facts.stamp, current: placement }),
      producer: (_, store, position, event) => {
        const source = events.get(event.id);
        return source && source.event.sourceStore === store && source.event.seq === position &&
          Bun.deepEquals(source.event, event) ? source : null;
      },
      result: () => proof.head.result ?? null,
    };
    const make = (store: string) => new EvidenceService({
        db, writes, scope: cut.scope, store, recipient: cut.reader, rows: 200, bytes: 100000,
        producer: (_, event) => Bun.deepEquals(events.get(event.id)?.event, event),
        now: () => facts.clock, authorize: () => facts.authorized, attest: () => facts.authorized,
        external: (_, r) => facts.stale.has(r.id) ? "changed" : "current",
        visible: (_, __, recipient, r) => recipient === "writer" && !facts.hidden.has(r.id),
        observed: (_, observation) => "recipient" in observation && observation.recipient === "writer"
          && [...events.values()].some(row => Bun.deepEquals(row.delivery, observation)),
        provenance: (into, scope, origin) => {
          if (!facts.authorized || !into.inTransaction || !Bun.deepEquals(scope, cut.scope)) return;
          const store = origin.table === "event_inbox" ? events.get(origin.value.id)?.event.sourceStore
            : origin.table === "delivery" ? "coverage" : "local";
          if (!store) return;
          return { complete: true, sources: [], peers: [{ chat, session: cut.scope.session, store, generation: scope.generation }] };
        },
        intake(db, event) {
          const entry = events.get(event.id);
          if (entry?.delivery) receiving.delivery(db, entry.delivery);
          return undefined;
        },
      });
    evidence = make("events");
    receiving = make("coverage");
    bridge = {
      matches: (user, address) => user === cut.scope.user && address.session === cut.scope.session,
      status: attempt => {
        const event = [...events.values()].reverse().find(item => Bun.deepEquals(item.event.work, attempt))?.event;
        return event ? { state: event.kind, event: event.id, revision: event.rev } : null;
      },
    };
  }
  function lease(locator: DependencyLocator, beat = target.beat, operation: EffectIntent | null = intent ?? null): DependencyLease {
    const original = locator.kind === "page" && locator.op === null
      ? { ...target, action: "list" as const } : command;
    return {
      evidence, bridge, work: host, limits: () => facts.limits,
      current: () => facts.authorized ? { locator, cut, command: original, intent: operation, workStore: "events", deliveryStore: "coverage",
        target: { ...target, consumingInput: cut.input.id, beat },
        actions: ["set", "list", "reconsider", "draft.accept", "draft.edit", "reply.release", "retry"] } : undefined,
      resolve: (_, __, id) => id === "absent" ? undefined : results.get(id) ?? ref(id),
      disclose: () => facts.disclosed,
      piece: () => proof,
      request: (_, __, stage) => requests.get(stage),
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
    const seq = delivery ? ++coverage : ++position;
    const event: WorkEvent = { id: (delivery ? "delivery-" : "event-") + seq, seq: `${seq}`, work: delivery ? cut.work : work,
      generation: cut.scope.generation, scope: cut.scope.path, sourceStore: delivery ? "coverage" : "events", audience: [cut.reader],
      rev: delivery ? delivery.source.rev : "assignment-" + seq, kind, at: delivery ? 25 : proof.head.changed,
      ...(delivery ? { causeId: delivery.id, payloadRef: delivery.source } : proof.head.result ? { payloadRef: proof.head.result.result } : {}) };
    events.set(event.id, structuredClone({ event, delivery }));
    await (delivery ? receiving : evidence).publish(cut.scope, event);
    return event;
  }
  async function transition(state: PieceSummary["state"], rev = "piece-" + (position + 1n)) {
    facts.stamp = rev;
    Object.assign(proof.head, { state, rev, detail: detail(rev), changed: 2 + Number(position), lastSeq: String(position + 1n) });
    await publish(state);
  }
  async function result(id = "observation", material: SourceMaterial = {
    source: ref(id), size: id.length, unit: "utf16", mode: "required",
  }) {
    requests.clear();
    const { source } = material;
    results.set(id, source);
    proof.head.result = { work, result: source, provisional: false };
    proof.resultHandle = id;
    await transition("completed");
    await writes.run(into => evidence.append(into, { origin: id, author: "witness", type: "observation",
      producer: work, audience: [cut.reader], fields: [], basis: basis(), material }, null));
    // H reserves a mark, then the event position on its evidence clock.
    const mark = (offset: bigint): Sequence => `${coverage + offset}`;
    const offered: Delivery = { ...material, id: "material-" + id, request: "seen-" + id, recipient: cut.reader,
      conversation: "1", status: "offered", offeredSeq: mark(1n), form: "unknown" };
    const admitted: Delivery = { ...offered, status: "admitted", form: "whole", entry: "2", placedSeq: mark(3n) };
    const span = (from: number) => ({ from, to: from + id.length, part: "body", digest: source.digest });
    const visible: Delivery = { ...admitted, status: "request-visible", visibleSeq: mark(5n),
      size: id.length, unit: "utf16", span: span(5) };
    const transport: Delivery = { ...visible, status: "transport", sentSeq: mark(7n), span: span(2) };
    const response: Delivery = { ...transport, status: "response", responseSeq: mark(9n) };
    return { offered, admitted, visible, transport, response };
  }
  async function receive(delivery: Delivery): Promise<ReceivingRequest> {
    coverage++;
    const event = await publish("delivery", delivery);
    const request = { work, reader: cut.reader, incarnation: cut.incarnation, conversation: delivery.conversation,
      request: delivery.request, input: cut.input, receipt: ref("received-" + delivery.source.id), at: event.at,
      delivery: structuredClone(delivery), event: event.id };
    requests.set(delivery.status, request);
    return request;
  }
  async function complete(id = "observation") {
    const { offered, admitted, visible, transport, response } = await result(id);
    for (const stage of [offered, admitted, visible, transport]) await receive(stage);
    return receive(response);
  }
  connect();
  await transition("running", "v1");
  return {
    facts, store, dir, proof, admit, complete, result, receive, requests, chat, mounted, transition, events, placement,
    approveList() { command = { ...target, action: "list" }; },
    get cut() { return cut; },
    get evidence() { return evidence; }, get db() { return db; }, get writes() { return writes; }, get receiver() { return { port: { record: receiving.publish.bind(receiving) } }; },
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
