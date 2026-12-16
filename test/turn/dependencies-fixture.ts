// Invented producer facts, real evidence journal, WorkBridge, migrations and turn store.
import { afterEach } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHarness } from "rp-harness";
import { createFolderHost, type FolderController, type FolderEnrollment } from "rp-harness/hosts/folder";
import { rigModels, scriptedModel } from "rp-harness/testing/rig";
import type { Basis, Delivery, EffectIntent, PieceSummary, Ref, Sequence, SourceMaterial, TrustedChatScope, WorkEvent } from "rp-harness/contract";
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
import { WorkBridge, type WorkBinding, type WorkHost } from "../../src/turn/work";
import {
  mountDependencies, type DependencyLease, type DependencyLocator, type ProducerPiece,
} from "../../src/turn/dependencies/mount";
import { openSet, shippedTexts } from "../guidance/set";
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

// A real signed reference and coverage read. Folder enrollment cannot stamp
// a durable Pi entry. Supplying the same bytes and a position does not bind it.
export async function protectedReference(text: string) {
  const files = await openSet(shippedTexts());
  cleanup.push(() => files.close());
  await files.harness.close();
  files.put("global", "17.md", text);
  let controller!: FolderController;
  const { user, chat, session } = files.scope;
  const host = await createFolderHost({ dir: files.host.dir, user, durable: true, authority: {
    key: crypto.getRandomValues(new Uint8Array(32)), connect(c) { controller = c; },
    registry: () => ({ rev: "1", actions: [], roles: [], predicates: [] }),
    limits: () => ({ rows: 32, bytes: 65536, scan: 64, preview: 128, chunk: 256, nodes: 1000, depth: 30,
      documentBytes: 65536, pieces: 8, observers: 4, graph: 20, inputBytes: 2048, minCheckMs: 100, maxCheckMs: 500, retryMs: 500 }),
    hold: async () => ({ current: () => true, release() {} }),
    inventory: async () => ({ current: () => true, release() {} }),
  } });
  cleanup.push(() => host.close());
  const model = scriptedModel([{ pieces: [{ text: "42" }] }]);
  const harness = createHarness(host, { models: {
    agentModel: async () => model.agentModel("off"), models: () => rigModels([model]), ended() {},
  } });
  cleanup.push(() => harness.close());
  const run = "step", space = "fiction", recipient = "assistant-1", generation = "g1", agent = "assistant";
  const origin = { assignment: "trial", attempt: "first", run, session, talk: session };
  const setup = { user, chat, session, root: session, space, principal: "owner", generation, revision: "v1",
    expires: host.clock.now() + 100000, checkpoint: "step", origin, workflows: [], files: ["@global/17.md"], run,
    agent: { id: recipient, definition: agent }, rights: [{ right: "start", state: "yes" }] };
  const admission: FolderEnrollment = { ...setup, grant: "resolve", access: { kind: "evidence", action: "record",
    target: { space, id: session, kind: "talk", rev: run, digest: dependencyDigest([session, run, agent, text, null]) } } };
  const grant = await controller.enroll(admission);
  const resolved = await grant.run(scope => host.evidence!.resolve(scope, grant.basis.sources, recipient));
  requireChoice(resolved.status === "resolved" && resolved.sources.length === 1, "unavailable");
  const [material] = resolved.sources;
  const position = { message: 1, block: 0, part: "body", form: "whole", span: { from: 0, to: text.length },
    digest: material.source.digest } as const;
  const parts = [{ call: 1, fallback: false, role: "user", id: "file", material, position }];
  const writer = { ...admission, grant: "write", producer: { session, role: "lead", parts, withdrawn: [], reads: [] } };
  const sender = await controller.enroll(writer);
  await sender.run(() => harness.talk!(files.scope, agent, text, {
    progress() {}, content() {}, finish() {}, error() { throw Error("unexpected"); },
  }));
  const read = await controller.enroll({ ...setup, grant: "read", access: { kind: "evidence", action: "coverage",
    target: { space, kind: "coverage", id: recipient, rev: generation,
      digest: dependencyDigest(["coverage", recipient, [origin, recipient, null]]) } } });
  const history = await read.run(scope => harness.evidence!.coverage(scope, { work: origin, recipient }));
  const message = model.requests[0].messages[position.message];
  const content = message.content;
  const part = typeof content === "string" ? content : content[position.block];
  const body = typeof part === "string" ? part : part.type === "text" ? part.text : undefined;
  return { material, history, recipient, role: message.role, body };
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
  let receiver: WorkBridge;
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
      db, writes, lost: signal, cursorKey: new Uint8Array(32), current: () => facts.authorized ? binding : null,
      settings: () => ({ scan: 100, rows: 20, inputBytes: 8192, bytes: 8192, minCheckMs: 1, maxCheckMs: 50 }),
      harness: { work: {
        list: forbidden, read: forbidden, details: forbidden, events: forbidden, result: forbidden, check: forbidden,
        join: forbidden, detach: forbidden, start: forbidden, steer: forbidden, answer: forbidden, cancel: forbidden,
        transfer: forbidden, subscribe: forbidden, unsubscribe: forbidden, resume: forbidden, retry: forbidden,
      } },
      approved: forbidden, edge: forbidden, permit: forbidden, receipt: forbidden, recipient: forbidden,
      changed: () => undefined, visible: () => facts.visible,
      target: () => !facts.target ? null : ({ parent: cut.work, assignment: work.assignment, piece: work.piece,
        revision: facts.stamp, current: placement, executor: "witness", custodian: "lead", custody: ref("custody") }),
      producer: (_, id) => events.get(id) ?? null, result: () => proof.head.result ?? null,
      evidence: projection => evidence = new EvidenceService({
        db, writes, scope: cut.scope, store: "local", recipient: cut.reader, rows: 200, bytes: 100000,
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
        ...projection,
      }),
    };
    const delivery = { ...binding, store: "coverage" };
    receiver = new WorkBridge({ ...host, current: () => facts.authorized ? delivery : null }, delivery);
    bridge = new WorkBridge(host, binding);
  }
  function lease(locator: DependencyLocator, beat = target.beat, operation: EffectIntent | null = intent ?? null): DependencyLease {
    const original = locator.kind === "page" && locator.op === null
      ? { ...target, action: "list" as const } : command;
    return {
      evidence, bridge, work: { ...host, producer(db, store, position, event) {
        const source = host.producer(db, event.id);
        return source && source.event.sourceStore === store && source.event.seq === position &&
          Bun.deepEquals(source.event, event) ? source : null;
      } }, limits: () => facts.limits,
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
    await (delivery ? receiver : bridge).port.record(cut.scope, event);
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
    get evidence() { return evidence; }, get db() { return db; }, get writes() { return writes; }, get receiver() { return receiver; },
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
