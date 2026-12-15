// §5.delegation. Exercise the lane, tokens, store, writer, evidence inbox and
// effect journal. The external writer credentials and roster are fixtures.
import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { mkdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, expect, test } from "bun:test";
import { scriptedModel, rigModels, type ScriptedModel } from "rp-harness/testing/rig";
import { createHarness } from "rp-harness";
import { createFolderHost } from "rp-harness/hosts/folder";
import type {
  AssignmentLocator, AssignmentMember, Delivery, Environment, Ref, Start, TrustedRunScope, WorkApi, WorkEvent, WorkLimits, WorkRef,
} from "rp-harness/contract";
import { RouteTable } from "../../src/app";
import { TreeChats, treeFiles } from "../../src/tree";
import { turnTrace } from "../../src/turn/trace";
import { sessionDatabases } from "../../src/tree/session-database";
import { STORE_MIGRATIONS } from "../../src/store/schema";
import { HARNESS_MIGRATIONS } from "../../src/turn/tables";
import { mountAuthority } from "../../src/turn/authority";
import type { Admission, AuthoritySource, Producer, TaskKey, Writer } from "../../src/turn/authority";
import { DEPENDENCY_STEP } from "../../src/turn/dependency-tables";
import { mountDependencies, type DependencyLease, type ProducerPiece } from "../../src/turn/dependencies/mount";
import type { DependencyCut } from "../../src/turn/dependencies";
import { EVIDENCE_STEP } from "../../src/turn/evidence-tables";
import { digest, same } from "../../src/turn/evidence/scope";
import { kvStore } from "../../src/turn/kv";
import { WORK_STEP } from "../../src/turn/work-tables";
import { mountWork, type WorkBinding, type WorkMount, type WorkOutcome,
  type WorkPermit, type WorkRecord, type WorkTarget } from "../../src/turn/work";
import { makeBed, OWNER, type Bed } from "../app/helpers";
import { CHAT, openSet, shippedTexts } from "../guidance/set";
import { testStore } from "../store/fixtures";

const beds: Bed[] = [];
const closes = new Set<() => Promise<void>>();
afterEach(async () => {
  for (const close of closes) await close();
  for (const bed of beds.splice(0)) await bed.remove();
});
const bed = async () => {
  const b = await makeBed();
  beds.push(b);
  return b;
};
const ref = (id: string, hash = digest(id)): Ref => ({ id, space: "bay", kind: "record", rev: "one", digest: hash });
const reader = { id: "reader", definition: "scribe" };
const readerGrant = ref("reader-grant");
const account = { user: OWNER, host: "rpe", principal: "holder", generation: "season", grant: ref("grant") };
const producer: Producer = { store: "pier", checkpoint: "check", attempt: "first", run: "run", submission: "letter" };
const origin: WorkRef = { assignment: "route", attempt: "first", run: producer.run };
const task = { kind: "reporter" as const, conversation: 2, task: 7 };
const queue = { task, writer: "local", generation: "season" };
const press = { op: "stop", action: "cancel" as const, revision: "v1", generation: account.generation };
const assignment = "shipment";
const denied = async (): Promise<never> => { throw Error("unexpected"); };
const signal = new AbortController().signal;

async function fixture(b: Bed, kind: "talk" | "turn" | "job" = "talk", joined = false, model?: ScriptedModel) {
  const app = await b.open({ config: { lumiverse: { user: OWNER, url: null } }, areas: [{ name: "work", tables: [
    { area: "store", migrations: STORE_MIGRATIONS },
    { area: "harness", migrations: [...HARNESS_MIGRATIONS.filter(m => m.version < 35), EVIDENCE_STEP, WORK_STEP, DEPENDENCY_STEP] },
  ] }] });
  const texts = model && await openSet(shippedTexts());
  if (texts) await texts.harness.close();
  const folder = await createFolderHost({ dir: texts?.host.dir ?? join(b.root, "ports"), user: OWNER });
  const files = treeFiles({ files: app.paths.files, user: OWNER, writes: app.writes,
    chats: new TreeChats(app.db, app.writes, app.paths.files), turnFolder: async () => null, now: Date.now });
  const trace = turnTrace({ live: app.live, files, log: app.log, runs: { record() {}, delta() {} }, calls: { record() {} } });
  const env: Environment = { ...folder, id: "rpe", store: kvStore(app.db, app.writes),
    durable: sessionDatabases({ files: app.paths.files, folders: () => null }),
    trace };
  const { store, revision } = testStore({ db: app.db });
  const owner = store.user(OWNER);
  const base = { space: "bay", branch: "south", reality: "shore", epoch: "high", attempt: producer.attempt };
  const scope = await app.writes.run((db): TrustedRunScope => {
    if (kind === "turn") {
      const chat = "trip";
      owner.createChat({ id: chat, revision });
      const turn = owner.beginTurn({ chat, kind: "new" }).id;
      const session = owner.openSession({ chat, turn, scene: "day" }).id;
      db.run("INSERT INTO turn_ledger(user,turn,chat,session,message,created) VALUES(?,?,?,?, '{}',1)", [OWNER, turn, chat, session]);
      db.run("INSERT INTO turn_run(user,id,trace_run,turn,chat,session,kind,status,received) VALUES(?,?,?,?,?,?,'new','running',1)",
        [OWNER, "local-run", producer.run, turn, chat, session]);
      if (!joined) owner.tieTurn(turn, { message: "arrival", hash: "first" });
      return { ...account, session, chat, turn, path: { ...base, turn, scene: "day", input: "entry" } };
    }
    const session = kind === "job" ? "job-thread" : "talk-thread";
    if (model) {
      const chat = CHAT;
      if (!owner.chat(chat)) owner.createChat({ id: chat, revision });
      db.run("INSERT OR IGNORE INTO talk VALUES(?,?,?,1)", [OWNER, session, chat]);
      return { ...account, session, chat, path: base };
    }
    if (kind === "talk") db.run("INSERT OR IGNORE INTO talk VALUES(?,?,NULL,1)", [OWNER, session]);
    return { ...account, session, chat: undefined, path: base };
  });
  const work: WorkRef = { ...origin, session: scope.session, ...(kind === "job" ? { job: "cargo" } : {}),
    ...(kind === "turn" && joined ? { conversation: "2" } : {}),
    ...(kind === "talk" ? { talk: scope.session } : {}) };
  if (kind === "job") await kvStore(app.db, app.writes).jobs!.set(account, {
    id: "cargo", agent: "carrier", brief: "parcel", state: "running", startedBy: "user", started: 1, work,
    scope: { user: OWNER, session: scope.session },
    usage: { calls: 0, input: 0, cacheRead: 0, cacheWrite: 0, output: 0 },
  });
  const token = await app.auth.mintSession("web shell");
  const auth = app.auth.answer("page", token.token, "tcp")!;
  const binding: WorkBinding = {
    scope, origin: work, session: scope.session, store: producer.store, incarnation: "inc", reader: account.principal,
    seat: kind === "turn" ? { kind, run: "local-run" } : kind === "job" ? { kind, job: "cargo" } : { kind },
  };
  const read = { action: "read", assignment };
  let facts: Admission = {
    scope, root: scope.session, store: producer.store, actor: account.principal, recipient: binding.reader,
    incarnation: binding.incarnation, producer, origin: work, checkpoint: producer.checkpoint, run: producer.run,
    basis: { scope: scope.path, sources: [], reads: [], contracts: [] },
    limits: { rows: 50, bytes: 16000, scan: 12, preview: 64, chunk: 100, nodes: 20, depth: 3, documentBytes: 16000,
      pieces: 8, observers: 3, graph: 12, inputBytes: 4096, minCheckMs: 5, maxCheckMs: 10, retryMs: 20 },
    registry: { rev: "one", actions: [], predicates: [], roles: [] },
    use: { kind: "work", action: "read", target: ref(assignment, digest(read)) },
  };
  const original: WorkRecord = structuredClone({ caller: { node: "route" }, producer, queue, binding, deliveryStore: "coverage",
    root: facts.root, actor: facts.actor, use: facts.use, grant: null, permit: null, publication: null });
  const target: WorkTarget = { assignment, revision: "v1", current: null, parent: work,
    executor: null, custodian: account.principal, custody: ref("holder") };
  const memo: { memo: ReturnType<WorkMount["memo"]> } = { memo: undefined };
  const state = { ...memo, barred: true, hidden: false, revoked: false, changed: 0, writer: queue.writer, held: false,
    interrupted: false, sent: 0, lose: false, wait: false, fail: false, lost: new AbortController(),
  };
  const file = await env.durable!.file(scope.chat ? { user: OWNER, chat: scope.chat } : { user: OWNER, session: scope.session });
  mkdirSync(dirname(file), { recursive: true });
  new Database(file).close();
  const { dev, ino } = statSync(file, { bigint: true });
  const tickets = new Map<string, { facts: Admission; record: WorkRecord }>();
  const observed = Promise.withResolvers<AssignmentLocator>();
  const cancellation = Promise.withResolvers<AssignmentLocator>();
  const recorded = Promise.withResolvers<WorkEvent>();
  const deliveries = new Map<string, { event: WorkEvent; delivery: Delivery }>();
  const observations = new Map<string, Delivery>();
  const owned: TaskKey[] = [task];
  // The scripted Talk owns the first generation on an empty seat and one
  // continuation on the same conversation after the exact tool approval.
  const lead: { current?: TaskKey; continuation: boolean } = { continuation: false };
  const writer: Writer = {
    current: () => ({ user: OWNER, session: scope.session, chat: scope.chat,
      writer: state.writer, generation: queue.generation, store: producer.store }),
    check(key) {
      if (model && key.kind === "generation" && key.conversation > 0 && key.task > 0) {
        if (!lead.current) lead.current = { ...key };
        else if (lead.continuation && key.conversation === lead.current.conversation && key.task !== lead.current.task) {
          lead.current = { ...key };
          lead.continuation = false;
        }
        return same(key, lead.current) ? "owned" : "unknown";
      }
      return !owned.some(t => same(t, key)) ? "unknown" : state.held ? "held" : "owned";
    },
    interrupted: () => state.interrupted,
  };
  const issuer: Omit<AuthoritySource, "work"> = {
    writer: () => state.writer, limits: () => facts.limits, registry: () => facts.registry,
    open() { state.barred = false; }, async close() {},
    cursorKey: new Uint8Array(32).fill(4), store: () => producer.store, catalog: () => undefined,
    seat: () => writer,
    inventory: () => ({ scope: account, barred: state.barred, state: "ready" }),
    async *pending() { yield []; }, recover: denied,
    async hold(locator) {
      if (locator.kind !== "producer") return;
      const ticket = tickets.get(locator.producer.checkpoint);
      if (!same(locator.producer, ticket?.facts.producer ?? producer)) return;
      return {
        current: () => state.revoked ? undefined : ticket?.facts ?? facts,
        visible: (_, s, recipient, r) => s.user === OWNER && r.space === base.space && recipient === (ticket?.facts.recipient ?? facts.recipient),
        external: (_, r) => r.id === "expired" ? "changed" : "current", destination: () => undefined,
        attest: (_, input) => "origin" in input && input.origin === "parcel" ||
          "decisionRev" in input && input.scene === "day" && input.consumingInput === "entry",
        observed: (_, observation) => "id" in observation && same(observation, observations.get(digest(observation))),
        intake: () => undefined,
        release() {},
      };
    },
  };
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const api: WorkApi = {
    start: denied, join: denied, detach: denied, check: denied, events: denied, details: denied, list: denied,
    result: denied, subscribe: denied, unsubscribe: denied, transfer: denied, steer: denied, answer: denied,
    resume: denied, retry: denied,
    async read(_, id, __, request) {
      if (state.wait) {
        entered.resolve();
        await new Promise<void>(resolve => request!.signal!.addEventListener("abort", () => resolve(), { once: true }));
      }
      return { assignment: id, origin: work, status: "active", rev: "v1", asOf: "v1", sourceStore: producer.store,
        generation: scope.generation, scope: scope.path, epoch: base.epoch, high: null, through: null, oldest: null,
        watermark: "0", gaps: [], items: [], more: false };
    },
    async cancel(caller, command) {
      entered.resolve();
      if (state.wait) await release.promise;
      expect(mounted.atEffect(caller, "cancel", { command, args: null }).control).toBe(true);
      state.sent++;
      const outcome: WorkOutcome = { receipt: { op: command.op, state: "committed", index: 0, attempt: assignment,
        seq: "2", changes: [], prior: [], resultRefs: [] }, survivors: [] };
      state.memo = { producer, permitDigest: digest(original.permit), assignment, outcome, proof: ref("memo", digest(outcome)) };
      if (state.lose) throw Error("reply lost");
      return { ok: true, receipt: outcome.receipt, survivors: [] };
    },
  };
  const inputs: WorkMount = {
    lane: () => lane, harness: () => ({ work: joined ? harness.work! : api }), limits: issuer.limits, cursorKey: issuer.cursorKey,
    inventory: issuer.inventory,
    file: () => ({ path: file, dev, ino, writer: queue.writer, generation: account.generation, store: producer.store }),
    scheduled(locator) {
      if (locator.event?.kind === "cancelled") cancellation.resolve(structuredClone(locator));
      else if (locator.event) observed.resolve(structuredClone(locator));
      return tickets.get(locator.checkpoint)?.facts.producer;
    },
    secondary: () => undefined, enrollment: () => undefined, material: () => undefined,
    invocation: (_, __, writing, hash) => writing || state.hidden ? undefined : ref("view", hash),
    observation: (_, store, position, id) => deliveries.get(digest([store, position, id])),
    seat: () => writer, page: a => a.credential?.hash === auth.credential?.hash ? producer : undefined,
    record: p => ({ record: tickets.get(p.checkpoint)?.record ?? original, lost: state.lost.signal }),
    target: () => ({ target, queue }), result: () => undefined,
    member: (_, id) => id === reader.id ? { recipient: id, agent: reader, generation: account.generation, grant: readerGrant } :
      id === "carrier" ? { recipient: id, generation: "current", grant: ref("member") } : undefined,
    disclosure: (_, __, hash) => state.hidden ? undefined : ref("view", hash),
    memo: () => state.memo,
    changed(db, event) {
      if (joined) recorded.resolve(event);
      expect(db.inTransaction).toBe(true);
      if (state.fail) throw Error("interrupted");
      state.changed++;
    },
  };
  const mounted = mountWork(app, inputs);
  const installed = mountAuthority(app, store, env.clock, env, { ...issuer, hold: (...args) => issuer.hold(...args), work: mounted.work }, () => harness, denied);
  const lane = installed.lane;
  const harness = createHarness(env, model ? { models: {
    models: () => rigModels([model]), agentModel: async () => model.agentModel("off"),
  } } : {});
  const port = env.work!;
  if (!port.assignments || !harness.work) throw Error("unmounted");
  const assignments = port.assignments;
  async function close() {
    closes.delete(close);
    await harness.close();
    await installed.close();
    await folder.close();
    await texts?.close();
    await app.close();
  }
  closes.add(close);
  await lane.activate();
  new RouteTable().add("turn", mounted.routes);
  const query = { space: base.space, owner: account.principal, session: scope.session, chat: scope.chat };
  const call = { auth, user: OWNER, query, params: { assignment }, signal };
  const inspect = () => mounted.routes[1].handle({ ...call, body: undefined });
  const cancel = () => mounted.routes[5].handle({ ...call, body: press });
  function command(assignment = target.assignment, revision = press.revision) {
    const permit: WorkPermit = { op: press.op, binding, parent: target.parent, basis: facts.basis, order: { action: "cancel", target: "assignment" },
      observed: { ...press, assignment, revision }, authority: { kind: "owner", intent: ref("mandate") } };
    facts.commandDigest = digest(permit);
    facts = { ...facts, use: { kind: "work", action: "cancel", target: { ...ref(assignment, facts.commandDigest), rev: revision } } };
    original.use = structuredClone(facts.use);
    original.permit = structuredClone(permit);
  }
  function agentRead(agent = reader, grant = readerGrant) {
    prepare(assignment, "read");
    facts = { ...facts, scope: { ...scope, grant }, actor: agent.id, recipient: agent.id, agent };
    original.binding.scope = structuredClone(facts.scope);
    binding.scope = facts.scope;
    original.actor = agent.id;
    original.agent = structuredClone(agent);
    original.binding.reader = binding.reader = agent.id;
  }
  function record(delivery?: Delivery, position: WorkEvent["seq"] = "1",
    { store = "coverage", action = "record", audience }: { store?: string; action?: "publish" | "record"; audience?: string[] } = {}) {
    const event: WorkEvent = { id: "arrived", rev: "v1", at: 5, seq: "1", generation: scope.generation, sourceStore: producer.store,
      kind: "interrupted", work, scope: scope.path, audience: [account.principal] };
    if (delivery) {
      event.sourceStore = store;
      event.audience = audience ?? [delivery.recipient];
      event.id = "packet-" + position;
      event.seq = position;
      event.kind = "delivery";
      event.causeId = delivery.id;
      event.payloadRef = delivery.source;
      event.rev = delivery.source.rev;
    }
    const eventDigest = digest(event);
    facts = { ...facts, eventDigest, use: { kind: "evidence", action, target: { ...ref(event.id, eventDigest), rev: event.rev } } };
    if (delivery && work.conversation && facts.agent) {
      facts.enrollment = {
        request: { scope: facts.scope, root: facts.root, store: producer.store, writer: queue.writer,
          agent: facts.agent, run: producer.run, inputDigest: eventDigest },
        checkpoint: producer.checkpoint, submission: producer.submission, origin: work, basis: facts.basis,
        record: { session: scope.session, role: "lead", parts: [], withdrawn: [] },
      };
    }
    original.use = structuredClone(facts.use);
    original.publication = structuredClone({ event, delivery: delivery ?? null });
    return event;
  }
  async function reserve() {
    const previous = facts;
    const action = "post";
    const intent = { op: "reserved", actor: scope.principal, index: 0, origin: work, basis: facts.basis,
      target: assignment, kind: action, argsDigest: digest([assignment]) };
    const policy = ref("policy");
    const empty = ref("empty");
    const bindingRev = "original";
    facts = { ...facts, use: { kind: "effect", action, intent, local: true, bindingRev },
      registry: { ...facts.registry, actions: [action] }, binding: {
        request: { intent, action, mode: "peer" }, policy, empty,
        approval: { bindingRev, pinned: [policy, empty], resources: ["shipment"], checks: [] },
      } };
    try {
      await lane.produce(producer, signal, async (scope, { effects }) => {
        const held = await env.contracts!.prepare(scope, intent, action, { bindingRev });
        expect(held.prepared).toBe(true);
        expect(effects.receipt(intent.op, 0)?.receipt.state).toBe("pending");
      });
    } finally { facts = previous; }
  }
  function edge(root: boolean) {
    const parent = root ? { root: ref("request") } : work;
    const limits: WorkLimits = { lifetime: "scoped", rightsLimit: ["read"], budgetLimit: { calls: 2 } };
    const submission = { piece: "parcel", attempt: "child", submission: "separate", generation: "current" };
    const edge = { origin: parent, basis: facts.basis, target: "carrier", recipient: "carrier",
      submission: root ? undefined : submission };
    facts = { ...facts, origin: parent, use: { kind: "work", action: "start", target: ref("carrier") } };
    original.use = structuredClone(facts.use);
    original.binding.origin = structuredClone(parent);
    original.grant = { limits, assignment, edge: structuredClone(edge) };
    target.executor = "carrier";
    target.current = structuredClone(submission);
    target.piece = submission.piece;
    return { edge, limits };
  }
  function child(piece?: string) {
    const origin = { ...work, piece };
    const agent = { id: "carrier", definition: "porter", parent: "lead" };
    facts = { ...facts, actor: agent.id, agent, origin };
    original.actor = agent.id;
    original.agent = structuredClone(agent);
    original.binding.origin = structuredClone(origin);
    target.assignment = work.assignment;
    target.piece = piece;
    target.executor = agent.id;
    target.current = piece ? { piece, attempt: work.attempt, submission: producer.submission, generation: scope.generation } : null;
  }
  function prepare(id: string, action: "read" | "events") {
    facts = { ...facts, scope, actor: account.principal, agent: undefined, recipient: account.principal, origin: work,
      enrollment: undefined, commandDigest: undefined,
      use: { kind: "work", action, target: ref(id, digest({ action, assignment: id })) } };
    original.binding.reader = binding.reader = account.principal;
    original.binding.scope = structuredClone(scope);
    binding.scope = scope;
    original.actor = facts.actor;
    delete original.agent;
    original.binding.origin = structuredClone(work);
    original.use = structuredClone(facts.use);
    original.permit = null;
    original.publication = null;
    target.assignment = id;
  }
  function start() {
    const agent = { id: "lead", definition: "porter" };
    const origin = { root: ref("request") };
    const { basis } = facts;
    const limits: WorkLimits = { lifetime: "scoped", rightsLimit: ["read"], budgetLimit: { calls: 2 } };
    const start: Start = { op: "offer", origin, basis, pieces: [{ ...limits, slot: 0, target: "carrier",
      briefRef: ref("parcel"), reportTo: "carrier", material: [] }] };
    target.parent = origin;
    original.agent = structuredClone(agent);
    original.actor = agent.id;
    original.binding.origin = structuredClone(origin);
    original.grant = { edge: { origin, basis, target: "carrier" }, limits };
    original.permit = { op: start.op, binding: structuredClone(original.binding), parent: origin, basis,
      order: { action: "start", start }, observed: null, authority: { kind: "delegator", custody: ref("lead") } };
    const commandDigest = digest(original.permit);
    facts = { ...facts, agent, actor: agent.id, origin, commandDigest,
      use: { kind: "work", action: "start", target: ref("carrier", commandDigest) } };
    original.use = structuredClone(facts.use);
    return lane.produce(producer, signal, async () => mounted.bridge().start(start, signal));
  }
  function enroll(locator: AssignmentLocator, event: WorkEvent, placement: NonNullable<Admission["assignment"]>["placement"] = null) {
    const reporter: TaskKey = { ...task, task: locator.task };
    const proof = { locator, work: event.work, original: work, issuer: account, writer: queue.writer, reporter, placement };
    const scheduled = { ...producer, checkpoint: locator.checkpoint };
    const use: Admission["use"] = { kind: "evidence", action: "record",
      target: { ...ref(event.id, digest(event)), kind: "event", rev: event.rev } };
    const ticket: { facts: Admission; record: WorkRecord } = {
      facts: structuredClone({ ...facts, producer: scheduled, checkpoint: scheduled.checkpoint, use,
        assignment: proof, origin: event.work, eventDigest: digest(event) }),
      record: structuredClone({ ...original, producer: scheduled, use, queue: { ...queue, task: reporter },
        assignment: proof, publication: { event, delivery: null }, permit: null }),
    };
    owned.push(reporter);
    tickets.set(locator.checkpoint, ticket);
    return ticket;
  }
  return { app, close, issuer, lead, state, start, prepare, enroll, file, tickets, owned, inputs, observed, cancellation, recorded, deliveries, observations, assignments, harness,
    get facts() { return facts; }, get scope() { return facts.scope; }, agentRead, original, call, target, binding,
    mounted, lane, entered, release, port, evidencePort: env.evidence!,
    inspect, cancel, command, record, work, reserve, edge, child };
}

test("a nested actor must still own the original piece, attempt and submission", async () => {
  const f = await fixture(await bed());
  const check = () => f.lane.produce(producer, signal, scope => f.port.checkBasis(scope, f.facts.basis));
  f.child();
  expect((await check()).status).toBe("forbidden");
  f.child("parcel");
  expect((await check()).status).toBe("current");
  const current = f.target.current!;
  for (const changed of [{ piece: "other" }, { attempt: "later" }, { submission: "another" }, { generation: "next" }]) {
    f.target.current = { ...current, ...changed };
    expect((await check()).status).toBe("forbidden");
  }
  f.target.current = current;
  f.target.executor = "other";
  expect((await check()).status).toBe("forbidden");
});

test("a genuine root and a delegated child have distinct submission and recipient proofs", async () => {
  const f = await fixture(await bed());
  for (const root of [true, false]) {
    const { edge, limits } = f.edge(root);
    await f.lane.produce(producer, signal, async scope => {
      expect((await f.port.authorize(scope, edge, "start", limits)).allowed).toBe(true);
      expect((await f.port.authorize(scope, { ...edge, recipient: "unknown" }, "start", limits)).allowed).toBe(false);
      expect((await f.port.resolveRecipient(scope, "carrier")).resolved).toBe(true);
      expect((await f.port.checkBasis(scope, f.facts.basis)).status).toBe("current");
      expect((await f.port.checkBasis(scope, { ...f.facts.basis, sources: [ref("other")] })).status).toBe("forbidden");
      if (!root) {
        f.target.current = { ...f.target.current!, piece: "sibling" };
        expect((await f.port.authorize(scope, edge, "start", limits)).allowed).toBe(false);
      }
    });
  }
});

test("an unresolved effect at the assignment excludes a competing owner mutation", async () => {
  const f = await fixture(await bed());
  f.command();
  await f.reserve();
  await expect(f.cancel()).rejects.toThrow("forbidden");
  expect(f.state.sent).toBe(0);
  expect(f.app.db.query("SELECT 1 FROM work_claim").get()).toBeNull();
});

test("a chatless Talk and a native job require the exact root, actor, queue, attempt and session", async () => {
  for (const kind of ["talk", "job"] as const) {
    const f = await fixture(await bed(), kind);
    expect((await f.inspect()).revision).toBe("v1");
    const saved = structuredClone(f.original);
    for (const change of [
      () => { f.original.producer.attempt = "next"; },
      () => { f.original.binding.session = "other"; },
      () => { f.original.root = "replacement"; },
      () => { f.original.actor = "other"; },
      () => { f.original.queue.task.task++; },
      () => { f.original.binding.seat = { kind: "turn", run: producer.run }; },
      () => { f.original.binding.origin = { ...f.work, piece: "unowned" }; },
      () => { delete f.original.binding.scope.path.attempt; },
    ]) {
      change();
      await expect(f.inspect()).rejects.toThrow();
      Object.assign(f.original, structuredClone(saved));
    }
    f.state.held = true;
    await expect(f.inspect()).rejects.toThrow();
    f.state.held = false;
    f.state.hidden = true;
    await expect(f.inspect()).rejects.toThrow("stale");
    f.state.hidden = false;
    if (kind === "job") {
      await f.app.writes.run(db => db.run("UPDATE job SET value=json_remove(value,'$.work') WHERE user=?", [OWNER]));
      await expect(f.inspect()).rejects.toThrow("forbidden");
    }
    await expect(f.mounted.routes[1].handle({ ...f.call, auth: { ...f.call.auth, listener: "command" }, body: undefined }))
      .rejects.toThrow("forbidden");
    await f.app.auth.endSession(f.call.auth.credential!.hash);
    await expect(f.inspect()).rejects.toThrow("forbidden");
  }
});

test("the identity of a real turn follows its ledger and a pending reader observes loss", async () => {
  const f = await fixture(await bed(), "turn");
  expect((await f.inspect()).revision).toBe("v1");
  f.state.wait = true;
  const reading = f.inspect();
  await f.entered.promise;
  f.state.lost.abort();
  await expect(reading).rejects.toThrow();
  f.state.wait = false;
  f.state.lost = new AbortController();
  await f.app.writes.run(db => db.run("UPDATE turn_run SET trace_run='different' WHERE user=?", [OWNER]));
  await expect(f.inspect()).rejects.toThrow("stale");
  await f.app.writes.run(db => db.run("UPDATE turn_run SET trace_run=? WHERE user=?", [producer.run, OWNER]));
  await f.app.writes.run(db => db.run("UPDATE turn_ledger SET session='different' WHERE user=?", [OWNER]));
  await expect(f.inspect()).rejects.toThrow("stale");
});

test("an authenticated event and its work link commit once and survive an interrupted writer", async () => {
  const b = await bed();
  const f = await fixture(b);
  const event = f.record();
  await expect(f.port.record(f.scope, event)).rejects.toThrow();
  await f.lane.produce(producer, signal, async (scope, { evidence, effects }) => {
    expect(effects.receipt("absent", 0)).toBeUndefined();
    await expect(f.port.record(scope, { ...event, seq: "2" })).rejects.toThrow();
    await expect(f.port.record(scope, { ...event, work: { ...event.work, piece: "other" } })).rejects.toThrow();
    f.state.fail = true;
    await expect(f.port.record(scope, event)).rejects.toThrow("interrupted");
    expect(f.app.db.query("SELECT 1 FROM event_inbox").get()).toBeNull();
    expect(f.app.db.query("SELECT 1 FROM delivery").get()).toBeNull();
    f.state.fail = false;
    expect((await f.port.record(scope, event)).status).toBe("recorded");
    expect((await f.port.record(scope, event)).status).toBe("duplicate");
    expect(f.state.changed).toBe(1);
  });
  await f.close();
  const next = await fixture(b);
  await next.lane.produce(producer, signal, async () => {
    expect(next.mounted.bridge().status(next.work)?.state).toBe("interrupted");
    next.state.hidden = true;
    expect(next.mounted.bridge().status(next.work)).toBeNull();
    next.state.hidden = false;
    expect(next.app.db.query("SELECT 1 FROM delivery").get()).toBeNull();
    await next.app.writes.run(db => db.run("DELETE FROM event_inbox WHERE user=? AND id=?", [OWNER, event.id]));
    expect(next.mounted.bridge().status(next.work)).toBeNull();
  });
});

test("a verified owner press uses the current revision and a lost response rejoins its durable claim", async () => {
  const b = await bed();
  const f = await fixture(b);
  f.command();
  f.target.revision = "v2";
  expect((await f.cancel()).state).toBe("stale");
  f.target.revision = "v1";
  f.state.interrupted = true;
  await expect(f.cancel()).rejects.toThrow("forbidden");
  f.state.interrupted = false;
  f.state.lose = true;
  expect((await f.cancel()).state).toBe("committed");
  expect(f.state.sent).toBe(1);
  await f.close();
  const next = await fixture(b);
  next.command();
  next.target.revision = "later";
  expect((await next.cancel()).state).toBe("uncertain");
  const memo = f.state.memo;
  if (!memo || memo === "pending") throw Error("missing memo");
  next.state.memo = { ...memo, permitDigest: "different" };
  expect((await next.cancel()).state).toBe("conflict");
  next.state.memo = memo;
  expect((await next.cancel()).state).toBe("committed");
  next.state.hidden = true;
  await expect(next.cancel()).rejects.toThrow();
  expect(next.state.sent).toBe(0);
});

test("revocation after dispatch is checked before the destination commits", async () => {
  for (const revoke of ["writer", "credential", "grant"]) {
    const f = await fixture(await bed());
    f.command();
    f.state.wait = true;
    const pending = f.cancel();
    await f.entered.promise;
    if (revoke === "credential") await f.app.auth.endSession(f.call.auth.credential!.hash);
    if (revoke === "writer") f.state.writer = "replaced";
    if (revoke === "grant") f.state.revoked = true;
    f.release.resolve();
    await expect(pending).rejects.toThrow();
    expect(f.state.sent).toBe(0);
  }
});

test("the installed work service commits, publishes under a new hold and reopens the same assignment", async () => {
  const b = await bed();
  const f = await fixture(b, "talk", true);
  const decision = await f.start();
  expect(decision.state).toBe("committed");
  const id = decision.assignment!;
  expect(id).toBeTruthy();
  const permit = f.original.permit!;
  const { order } = permit;
  if (order.action !== "start") throw Error("missing start");
  // Reopen the same public operation under its original checkpoint. The
  // issuer fixture attests the actual memo response for Engine's claim.
  const replayed = await f.lane.produce(producer, signal, s => f.harness.work!.start(s, order.start));
  if (!replayed.ok) throw Error(replayed.cause);
  expect(replayed.assignment).toBe(id);
  expect(decision.attempt).toBe(replayed.receipt.attempt);
  const outcome = { assignment: id, receipt: replayed.receipt };
  f.state.memo = { producer, permitDigest: digest(permit), assignment: id, outcome, proof: ref("memo", digest(outcome)) };
  expect(await f.start()).toEqual(decision);
  expect(f.app.db.query("SELECT count(*) AS n FROM work_claim").get()).toEqual({ n: 1 });
  f.prepare(id, "read");
  const params = { assignment: id };
  const view = await f.mounted.routes[1].handle({ ...f.call, params, body: undefined });
  expect(view.items[0].state).toBe("refused");
  f.prepare(id, "events");
  await f.lane.produce(producer, signal, async scope => {
    expect(await f.assignments.invocation(scope, "events", ["events", "other", "0"], false)).toBeUndefined();
    expect(await f.assignments.invocation({ ...scope, chat: "other" }, "events", ["events", id, "0"], false))
      .toBeUndefined();
  });
  const page = await f.lane.produce(producer, signal, scope => f.harness.work!.events(scope, id, "0", { signal }));
  expect(page.items).toHaveLength(1);
  // Reconstruct the signed event from an independent authorized read. Only
  // the queue's task and checkpoint credentials are simulated in this bed.
  const { detail, ...summary } = page.items[0];
  const event: WorkEvent = { ...summary, audience: [account.principal] };
  expect(digest(event)).toBe(detail.digest);
  const locator = await f.observed.promise;
  expect(locator.event).toEqual(event);
  expect(locator.assignment).toBe(id);
  const ticket = f.enroll(locator, event);
  expect(await f.recorded.promise).toEqual(event);
  expect(f.state.changed).toBe(1);
  const again = () => f.assignments.producer(locator, s => f.port.record(s, event));
  expect((await again()).status).toBe("duplicate");
  for (const changed of [{ task: locator.task + 1 }, { store: "another" }, { reporting: true },
    { assignment: "sibling" }, { checkpoint: "reused" }, { event: { ...event, rev: "changed" } },
    { event: { ...event, audience: ["stranger"] } }, { event: { ...event, scope: { ...event.scope, branch: "other" } } }]) {
    await expect(f.assignments.producer({ ...locator, ...changed }, denied)).rejects.toThrow("forbidden");
  }
  const saved = structuredClone(ticket);
  for (const change of [
    () => { delete ticket.facts.assignment; },
    () => { delete ticket.record.assignment; },
    () => { ticket.facts.producer!.attempt = event.work.attempt; },
    () => { ticket.facts.assignment!.original.attempt = "another"; },
    () => { ticket.record.assignment!.work.attempt = "sibling"; },
    () => { ticket.record.assignment!.reporter.conversation++; },
    () => { ticket.record.binding.reader = "other"; },
    () => { ticket.record.assignment!.issuer.grant.rev = "old"; },
    () => { ticket.record.assignment!.writer = "another"; },
    () => { ticket.facts.assignment!.locator.event!.scope.branch = "other"; },
  ]) {
    change();
    await expect(again()).rejects.toThrow();
    Object.assign(ticket, structuredClone(saved));
  }
  f.state.revoked = true;
  await expect(again()).rejects.toThrow();
  f.state.revoked = false;
  expect(f.state.changed).toBe(1);
  f.prepare(id, "read");
  f.target.revision = view.revision;
  f.command(id, view.revision);
  const result = await f.mounted.routes[5].handle({ ...f.call, params, body: { ...press, revision: view.revision } });
  expect(result.state).toBe("committed");
  const unacknowledged = await f.cancellation.promise;
  expect(f.state.changed).toBe(1);
  await f.close();
  const next = await fixture(b, "talk", true);
  next.prepare(id, "read");
  const reopened = await next.mounted.routes[1].handle({ ...next.call, params, body: undefined });
  expect(reopened.revision).not.toBe(view.revision);
  expect(reopened.items[0].id).toBe(view.items[0].id);
  next.prepare(id, "events");
  const events = await next.lane.produce(producer, signal, scope => next.harness.work!.events(scope, id, "0", { signal }));
  expect(events.items).toHaveLength(2);
  const { detail: stamp, ...last } = events.items[1];
  const cancelled: WorkEvent = { ...last, audience: [account.principal] };
  expect(digest(cancelled)).toBe(stamp.digest);
  const replay = await next.cancellation.promise;
  expect(replay).toEqual(unacknowledged);
  next.enroll(replay, cancelled);
  expect(await next.recorded.promise).toEqual(cancelled);
  next.prepare(id, "read");
  await next.lane.produce(producer, signal, async () => {
    expect(next.mounted.bridge().status(cancelled.work)?.state).toBe("cancelled");
    expect(next.mounted.bridge().watermark()).toEqual({ through: "2", high: "2" });
    expect(next.mounted.bridge().status(event.work)?.event).toBe(event.id);
  });
});

test("the current physical writer, member, reader and bounded retained material must agree", async () => {
  const f = await fixture(await bed());
  const { assignments, scope, inputs } = f;
  const owner = { user: OWNER, session: scope.session, chat: scope.chat };
  expect(await assignments.writer(owner, f.file)).toEqual({ store: producer.store, retryMs: f.facts.limits.retryMs });
  expect(await assignments.writer(owner, f.file + ".other")).toBeUndefined();
  expect(await assignments.writer({ ...owner, session: "other" }, f.file)).toBeUndefined();
  expect(await assignments.writer({ ...owner, chat: "other" }, f.file)).toBeUndefined();
  const file = inputs.file(owner)!;
  inputs.file = () => ({ ...file, ino: file.ino + 1n });
  expect(await assignments.writer(owner, f.file)).toBeUndefined();
  inputs.file = () => file;
  f.state.writer = "different";
  expect(await assignments.writer(owner, f.file)).toBeUndefined();
  f.state.writer = queue.writer;
  expect(assignments.request()).toBeUndefined();
  const item: AssignmentMember = { scope, supervisor: scope, custody: ref("custody"), node: "route", key: "ship",
    peer: true, owed: false, conversation: 2, parent: 2, expires: Number.MAX_SAFE_INTEGER,
    limits: { rightsLimit: ["read"], lifetime: "scoped", budgetLimit: { calls: 1 } } };
  inputs.enrollment = () => item;
  inputs.member = () => ({ recipient: scope.principal, generation: scope.generation, grant: scope.grant });
  const text = "123";
  const source = ref("parcel", createHash("sha256").update(text).digest("hex"));
  const material = { source, unit: "utf16" as const, size: text.length, mode: "required" as const };
  const body = { name: "parcel", text };
  let reads = 0;
  inputs.material = () => { reads++; return [body]; };
  await f.lane.produce(producer, signal, async (s, { evidence }) => {
    expect(same(f.facts.use, assignments.request())).toBe(true);
    expect(await assignments.member("route", "node")).toEqual(item);
    expect(await assignments.member("other", "node")).toBeUndefined();
    expect(await assignments.member(scope.principal)).toEqual(item);
    expect(await assignments.member("other")).toBeUndefined();
    item.scope = { ...s, path: { ...s.path, branch: "other" } };
    expect(await assignments.member(scope.principal)).toBeUndefined();
    item.scope = scope;
    item.expires = 1;
    expect(await assignments.member(scope.principal)).toBeUndefined();
    await f.app.writes.run(db => evidence.append(db, {
      type: "input", origin: "parcel", author: "carrier", fields: [], basis: f.facts.basis,
      producer: f.work, audience: [s.principal], material,
    }, null));
    const read = () => assignments.material(s.principal, [source], 1000);
    expect(await assignments.material("other", [source], 1000)).toBeUndefined();
    expect(await assignments.material(s.principal, Array(20).fill(source), 1000)).toBeUndefined();
    expect(await assignments.material(s.principal, [ref("lost")], 1000)).toBeUndefined();
    expect(reads).toBe(0);
    expect(await read()).toEqual([{ ...body, source: material }]);
    expect(await assignments.material(s.principal, [source], 4)).toBeUndefined();
    body.text = "321";
    expect(await read()).toBeUndefined();
    body.text = text;
    const reading = read();
    f.state.revoked = true;
    await expect(reading).rejects.toThrow();
    expect(assignments.request()).toBeUndefined();
  });
});

test("the secondary grant reenters a distinct hold and cannot outlive the original", async () => {
  const f = await fixture(await bed());
  const secondary = { ...producer, checkpoint: "secondary" };
  const scope = { ...f.scope, grant: ref("other-grant") };
  const use: Admission["use"] = { kind: "work", action: "admit", target: ref("parcel") };
  f.tickets.set(secondary.checkpoint, {
    facts: { ...f.facts, producer: secondary, checkpoint: secondary.checkpoint, scope, use },
    record: { ...f.original, binding: { ...f.binding, scope }, producer: secondary, use },
  });
  f.inputs.secondary = () => secondary;
  await f.lane.produce(producer, signal, async () => {
    const edge = () => f.assignments.edge(scope, "admit", async () => f.assignments.request());
    expect(await edge()).toEqual(use);
    expect(same(f.facts.use, f.assignments.request())).toBe(true);
    await expect(f.assignments.edge({ ...scope, chat: "wrong" }, "admit", denied)).rejects.toThrow("forbidden");
    await expect(f.assignments.edge(scope, "settle", denied)).rejects.toThrow("forbidden");
    await expect(f.assignments.edge(scope, "admit", async () => {
      f.original.caller.node = "substitute";
    })).rejects.toThrow();
    expect(f.assignments.request()).toBeUndefined();
  });
});

test("placed take-up requires the original reporter and a distinct owned generation throughout", async () => {
  const b = await bed();
  const f = await fixture(b, "talk", true);
  const agent = { id: "carrier", definition: "porter", parent: "lead" };
  const work: WorkRef = { assignment, piece: "parcel", attempt: "placed", conversation: "9", session: f.scope.session };
  const placement = { executor: agent.id, generation: account.generation, conversation: 9,
    input: 12, generationTask: 23, submission: "placed-input" };
  const locator: AssignmentLocator = { store: producer.store, assignment, task: task.task, checkpoint: "placed-checkpoint",
    reporting: false, action: "admit", submission: placement.submission, conversation: placement.conversation,
    input: placement.input, generationTask: placement.generationTask };
  const scheduled = { ...producer, checkpoint: locator.checkpoint, submission: placement.submission };
  const proof = { locator, original: f.work, work, reporter: task, placement, writer: queue.writer, issuer: account };
  const use: Admission["use"] = { kind: "work", action: "admit", target: ref(assignment, digest(locator)) };
  const ticket = {
    facts: structuredClone({ ...f.facts, producer: scheduled, use, actor: agent.id, agent, assignment: proof,
      origin: work, checkpoint: scheduled.checkpoint }),
    record: structuredClone({ ...f.original, producer: scheduled, use, actor: agent.id, agent, assignment: proof }),
  };
  f.tickets.set(locator.checkpoint, ticket);
  f.target.piece = work.piece;
  f.target.executor = agent.id;
  f.target.current = { piece: "parcel", attempt: work.attempt, generation: placement.generation, submission: placement.submission };
  const take = () => f.assignments.producer(locator, async () => f.assignments.request());
  await expect(take()).rejects.toThrow();
  f.owned.push({ kind: "generation", task: placement.generationTask, conversation: placement.conversation });
  expect(await take()).toEqual(use);
  for (const different of [{ generationTask: 24 }, { input: 14 }, { task: 8 }, { submission: "other" }, { reporting: true }]) {
    await expect(f.assignments.producer({ ...locator, ...different }, denied)).rejects.toThrow("forbidden");
  }
  const saved = structuredClone(ticket);
  for (const change of [
    () => { ticket.record.assignment.placement.input++; },
    () => { ticket.facts.assignment.placement.generationTask++; },
    () => { ticket.facts.assignment.placement.executor = "other"; },
    () => { ticket.facts.assignment.placement.generation = "next"; },
    () => { ticket.facts.assignment.work.attempt = "replacement"; },
    () => { ticket.facts.assignment.original.session = "other"; },
  ]) {
    change();
    await expect(take()).rejects.toThrow();
    Object.assign(ticket, structuredClone(saved));
  }
  f.target.executor = "other";
  await expect(take()).rejects.toThrow();
  f.target.executor = agent.id;
  await expect(f.assignments.producer(locator, async () => { f.owned.pop(); })).rejects.toThrow();
  const generation: TaskKey = { kind: "generation", task: placement.generationTask, conversation: placement.conversation };
  f.owned.push(generation);
  const event: WorkEvent = { id: "placed-event", seq: "1", at: 7, rev: "placed-revision", kind: "running",
    sourceStore: producer.store, work, generation: account.generation, scope: f.scope.path, audience: [account.principal] };
  // Publication has its own outbox task. The dispatch reporter and the
  // placed generation must still be re-acquired separately on reopen.
  const outbox: AssignmentLocator = { store: producer.store, assignment, task: 30, action: "record",
    reporting: false, event, checkpoint: "placed-publication" };
  const publication = f.enroll(outbox, event, placement);
  const publish = (g: typeof f) => g.assignments.producer(outbox, s => g.port.record(s, event));
  expect((await publish(f)).status).toBe("recorded");
  await f.close();
  const next = await fixture(b, "talk", true);
  const resume = () => next.assignments.producer(locator, async () => next.assignments.request());
  await expect(resume()).rejects.toThrow();
  next.tickets.set(locator.checkpoint, structuredClone(ticket));
  Object.assign(next.target, structuredClone(f.target));
  await expect(resume()).rejects.toThrow();
  next.owned.push({ ...generation, conversation: 10 });
  await expect(resume()).rejects.toThrow();
  next.owned.pop();
  next.owned.push(generation);
  next.owned.shift();
  await expect(resume()).rejects.toThrow();
  next.owned.push(task);
  expect(await resume()).toEqual(use);
  next.tickets.set(outbox.checkpoint, structuredClone(publication));
  await expect(publish(next)).rejects.toThrow();
  next.owned.push(publication.record.queue.task);
  expect((await publish(next)).status).toBe("duplicate");
  expect(next.state.changed).toBe(0);
  await next.lane.produce(producer, signal, async () => {
    const { bridge, work: source } = next.mounted.dependencies();
    expect(bridge.status(work)).toEqual({ state: "running", event: event.id, revision: event.rev });
    expect(source.producer(next.app.db, producer.store, event.seq, event)).toEqual({ event, delivery: null });
    expect(source.producer(next.app.db, producer.store, event.seq, { ...event, rev: "later" })).toBeNull();
    expect(bridge.status({ ...work, attempt: "sibling" })).toBeNull();
  });
});

async function coverage(f: Awaited<ReturnType<typeof fixture>>, attempt = f.work) {
  f.agentRead();
  const source = ref("parcel");
  const material = { source, size: 1, mode: "required" as const, unit: "utf16" as const };
  const offered: Delivery = { ...material, id: "placed", form: "unknown", recipient: reader.id,
    conversation: f.scope.session, request: producer.submission, status: "offered", offeredSeq: "1" };
  const admitted: Delivery = { ...offered, form: "whole", entry: "42", status: "admitted", placedSeq: "3" };
  const span = (from: number) => ({ from, to: from + 1, part: "body", digest: source.digest });
  const visible: Delivery = { ...admitted, status: "request-visible", visibleSeq: "5", span: span(5) };
  const transport: Delivery = { ...visible, status: "transport", sentSeq: "7", span: span(2) };
  const response: Delivery = { ...transport, status: "response", responseSeq: "9" };
  const packets: { event: WorkEvent; delivery: Delivery }[] = [];
  for (const [index, delivery] of [offered, admitted, visible, transport, response].entries()) {
    const event = f.record(delivery, `${BigInt(2 * index + 2)}`);
    expect(event.audience).toEqual([reader.id]);
    expect(reader.id).not.toBe(f.scope.principal);
    f.deliveries.set(digest([event.sourceStore, event.seq, event.id]), { event, delivery });
    f.observations.set(digest(delivery), delivery);
    await f.lane.produce(producer, signal, async (scope, { evidence }) => {
      if (!index) await f.app.writes.run(db => evidence.append(db, {
        type: "input", origin: "parcel", author: "carrier", fields: [], basis: f.facts.basis,
        producer: attempt, audience: event.audience, material,
      }, null));
      if (delivery.status === "request-visible") {
        await expect(f.evidencePort.publish(scope, event)).rejects.toThrow("forbidden");
        const member = f.inputs.member;
        const pending = f.port.record(scope, event);
        f.inputs.member = () => undefined;
        await expect(pending).rejects.toThrow("forbidden");
        f.inputs.member = member;
        const key = digest([event.sourceStore, event.seq, event.id]);
        f.deliveries.delete(key);
        await expect(f.port.record(scope, event)).rejects.toThrow("forbidden");
        f.deliveries.set(key, { event, delivery });
        f.observations.delete(digest(delivery));
        await expect(f.port.record(scope, event)).rejects.toThrow("forbidden");
        f.observations.set(digest(delivery), delivery);
        f.state.fail = true;
        await expect(f.port.record(scope, event)).rejects.toThrow("interrupted");
        f.state.fail = false;
        expect(f.app.db.query("SELECT count(*) AS n FROM delivery").get()).toEqual({ n: index });
        expect(f.app.db.query("SELECT 1 FROM work_link WHERE store=? AND event=?").get(event.sourceStore, event.id)).toBeNull();
      }
      expect((await f.port.record(scope, event)).status).toBe("recorded");
    });
    packets.push({ event, delivery });
  }
  return packets;
}

test("the evidence inbox alone cannot acknowledge or disclose a retained work delivery", async () => {
  const f = await fixture(await bed(), "talk", true);
  f.agentRead();
  const delivery: Delivery = { source: ref("parcel"), size: 1, mode: "required", unit: "utf16",
    id: "offered", form: "unknown", recipient: reader.id, conversation: f.scope.session,
    request: producer.submission, status: "offered", offeredSeq: "1" };
  // EvidencePort.publish accepts only the lease store and its own publish
  // hold. A subsequent record must not backfill an unproved work link.
  f.original.deliveryStore = producer.store;
  const event = f.record(delivery, "2", { store: producer.store, action: "publish" });
  await f.lane.produce(producer, signal, async scope => {
    await expect(f.port.record(scope, event)).rejects.toThrow("forbidden");
    await expect(f.evidencePort.publish(scope, { ...event, audience: [scope.principal] })).rejects.toThrow("forbidden");
    expect((await f.evidencePort.publish(scope, event)).status).toBe("recorded");
    expect((await f.evidencePort.publish(scope, event)).status).toBe("duplicate");
  });
  f.deliveries.set(digest([event.sourceStore, event.seq, event.id]), { event, delivery });
  f.observations.set(digest(delivery), delivery);
  f.record(delivery, "2", { store: producer.store });
  await expect(f.lane.produce(producer, signal, scope => f.port.record(scope, event))).rejects.toThrow("conflict");
  f.agentRead();
  await f.lane.produce(producer, signal, async () => {
    expect(f.mounted.dependencies().work.producer(f.app.db, event.sourceStore, event.seq, event)).toBeNull();
  });
  expect(f.app.db.query("SELECT 1 FROM work_link").get()).toBeNull();
  expect(f.app.db.query("SELECT 1 FROM delivery").get()).toBeNull();
  expect(f.state.changed).toBe(0);

  // For a separately enrolled packet, the retained writer goes first. A
  // later evidence acknowledgement cannot change the original audience.
  const item: Delivery = { ...delivery, id: "second", offeredSeq: "3" };
  const wide = f.record(item, "4", { store: producer.store, audience: [reader.id, account.principal] });
  f.deliveries.set(digest([wide.sourceStore, wide.seq, wide.id]), { event: wide, delivery: item });
  f.observations.set(digest(item), item);
  await expect(f.lane.produce(producer, signal, scope => f.port.record(scope, wide))).rejects.toThrow("forbidden");
  const next = f.record(item, "4", { store: producer.store });
  f.deliveries.set(digest([next.sourceStore, next.seq, next.id]), { event: next, delivery: item });
  await f.lane.produce(producer, signal, async (scope, { evidence }) => {
    await f.app.writes.run(db => evidence.append(db, {
      type: "input", origin: "parcel", author: "carrier", fields: [], basis: f.facts.basis,
      producer: f.work, audience: [reader.id], material: { source: item.source, mode: item.mode, size: item.size, unit: item.unit },
    }, null));
    expect((await f.port.record(scope, next)).status).toBe("recorded");
  });
  f.record(item, "4", { store: producer.store, action: "publish" });
  await f.lane.produce(producer, signal, async scope => {
    expect((await f.evidencePort.publish(scope, next)).status).toBe("duplicate");
  });
  f.agentRead();
  await f.lane.produce(producer, signal, async () => {
    const { work } = f.mounted.dependencies();
    expect(work.producer(f.app.db, next.sourceStore, next.seq, next)).toEqual({ event: next, delivery: item });
    expect(work.producer(f.app.db, event.sourceStore, event.seq, event)).toBeNull();
  });
  expect(f.state.changed).toBe(1);
});

test("the dependency reader rejoins an observed delivery only while the exact evidence is retained", async () => {
  const b = await bed();
  const f = await fixture(b);
  const packets = await coverage(f);
  const prior = packets[2];
  f.record(prior.delivery, prior.event.seq);
  f.original.deliveryStore = null;
  const replay = () => f.lane.produce(producer, signal, scope => f.port.record(scope, prior.event));
  await expect(replay()).rejects.toThrow();
  f.original.deliveryStore = "coverage";
  expect((await replay()).status).toBe("duplicate");
  const original = f.inputs.member;
  f.inputs.member = () => undefined;
  await expect(replay()).rejects.toThrow("forbidden");
  f.inputs.member = original;
  expect(f.state.changed).toBe(5);
  await f.close();
  const next = await fixture(b);
  next.agentRead();
  const key = digest([prior.event.sourceStore, prior.event.seq, prior.event.id]);
  next.deliveries.set(key, prior);
  next.observations.set(digest(prior.delivery), prior.delivery);
  const { limits } = next.facts;
  const { scan, inputBytes } = limits;
  const retained = () => next.lane.produce(producer, signal, async () =>
    next.mounted.dependencies().work.producer(next.app.db, prior.event.sourceStore, prior.event.seq, prior.event));
  limits.scan = 2;
  expect(await retained()).toBeNull();
  limits.scan = scan;
  limits.inputBytes = 64;
  expect(await retained()).toBeNull();
  limits.inputBytes = inputBytes;
  expect(await retained()).toEqual(prior);
  const member = next.inputs.member;
  const enrolled = member(producer, reader.id)!;
  for (const wrong of [{ recipient: "other" }, { generation: "revoked" }, { grant: account.grant },
    { agent: { ...reader, definition: "other" } }, { agent: undefined }]) {
    next.inputs.member = () => ({ ...enrolled, ...wrong });
    expect(await retained()).toBeNull();
  }
  next.inputs.member = member;
  next.prepare(assignment, "read");
  expect(await retained()).toBeNull();
  next.agentRead(reader, account.grant);
  expect(await retained()).toBeNull();
  next.agentRead({ ...reader, id: "other" }, ref("other-grant"));
  expect(await retained()).toBeNull();
  // Neither a different actor nor a principal may borrow the reader label.
  next.original.binding.reader = next.facts.recipient = reader.id;
  expect(await retained()).toBeNull();
  next.prepare(assignment, "read");
  next.original.binding.reader = next.facts.recipient = reader.id;
  expect(await retained()).toBeNull();
  next.agentRead();
  expect(await retained()).toEqual(prior);
  next.deliveries.clear();
  next.observations.clear();
  await next.lane.produce(producer, signal, async () => {
    const { work } = next.mounted.dependencies();
    for (const { event, delivery } of packets.slice(2)) {
      const key = digest([event.sourceStore, event.seq, event.id]);
      const read = () => work.producer(next.app.db, event.sourceStore, event.seq, event);
      expect(read()).toBeNull();
      next.deliveries.set(key, { event, delivery });
      expect(read()).toBeNull();
      next.observations.set(digest(delivery), delivery);
      expect(read()).toEqual({ event, delivery });
      for (const wrong of [{ request: "other" }, { recipient: "other" }, { source: ref("other") }]) {
        next.deliveries.set(key, { event, delivery: { ...delivery, ...wrong } });
        expect(read()).toBeNull();
      }
      next.deliveries.set(key, { event, delivery });
      await next.app.writes.run(db => db.run("DELETE FROM delivery WHERE user=? AND id=? AND json_extract(body,'$.status')=?",
        [OWNER, delivery.id, delivery.status]));
      expect(read()).toBeNull();
    }
  });
});

test("the mounted scene gate keeps identical event ids on independent work and coverage clocks", async () => {
  const f = await fixture(await bed(), "turn", true);
  f.agentRead();
  const { scope, app, work, binding, target } = f;
  const { chat, turn } = scope;
  if (!turn || !chat) throw Error("missing turn");
  const attempt = { assignment, piece: "piece", attempt: "child", conversation: "8", session: scope.session };
  const result = { work: attempt, result: ref("parcel"), provisional: false };
  const placement = { executor: "carrier", conversation: 8, generation: scope.generation, submission: "child-input" };
  const event: WorkEvent = { id: "packet-6", rev: "assignment-rev", at: 4, seq: "1", generation: scope.generation,
    sourceStore: producer.store, work: attempt, scope: scope.path, audience: [scope.principal, binding.reader], kind: "completed",
    payloadRef: result.result };
  const locator: AssignmentLocator = { store: producer.store, assignment, task: 9, reporting: false,
    action: "record", event, checkpoint: "complete" };
  for (const audience of [[scope.principal], [binding.reader]]) {
    const missing = { ...event, audience };
    const claim = { ...locator, event: missing };
    f.enroll(claim, missing, placement);
    await expect(f.assignments.producer(claim, s => f.port.record(s, missing))).rejects.toThrow("forbidden");
  }
  f.enroll(locator, event, placement);
  const publish = () => f.assignments.producer(locator, s => f.port.record(s, event));
  expect((await publish()).status).toBe("recorded");
  expect((await publish()).status).toBe("duplicate");
  const packets = await coverage(f, attempt);
  const visible = packets[2];
  expect(visible.event.id).toBe(event.id);
  f.agentRead();
  f.inputs.result = () => result;
  target.piece = attempt.piece;
  target.executor = placement.executor;
  target.current = { piece: attempt.piece, attempt: attempt.attempt, generation: placement.generation, submission: placement.submission };
  const version: ProducerPiece["version"] = { id: attempt.piece, assignment, slot: 0, lastSeq: event.seq, changed: event.at,
    rev: target.revision, detail: { ...ref(attempt.piece), kind: "piece", rev: target.revision },
    current: target.current, state: "completed", freshness: "current", result };
  const scene = { scene: "day", beat: "pier", consumingInput: "entry" };
  const row = app.db.query<{ node: string; head: string | null }, string[]>(`SELECT t.node,c.head FROM turn t
    JOIN chat c ON c.user=t.user AND c.id=t.chat WHERE t.user=? AND t.id=?`).get(OWNER, turn)!;
  const cut: DependencyCut = { ...row, scope: { ...scope, chat, turn }, reader: binding.reader, incarnation: binding.incarnation,
    run: "local-run", work, holdRev: "hold", input: ref(scene.consumingInput), stamp: "one", paused: false };
  const { basis } = f.facts;
  const dependencies = mountDependencies({ acquire: denied });
  await f.lane.produce(producer, signal, async (_, { evidence }) => {
    const links = f.mounted.dependencies();
    const read = links.work.producer;
    expect(read(app.db, producer.store, event.seq, event)).toEqual({ event, delivery: null });
    expect(read(app.db, "coverage", "6", visible.event)).toEqual(visible);
    expect(read(app.db, producer.store, "6", visible.event)).toBeNull();
    expect(read(app.db, "coverage", event.seq, visible.event)).toBeNull();
    expect(read(app.db, "coverage", "6", { ...visible.event, rev: "foreign" })).toBeNull();
    expect(read(app.db, "coverage", "6", { ...visible.event, sourceStore: "foreign" })).toBeNull();
    expect(read(app.db, "coverage", "6", { ...visible.event, generation: "foreign" })).toBeNull();
    expect(read(app.db, "coverage", "6", { ...visible.event, scope: { ...scope.path, branch: "other" } })).toBeNull();
    f.state.hidden = true;
    expect(read(app.db, "coverage", "6", visible.event)).toBeNull();
    f.state.hidden = false;
    const service = (minimum: "request-visible" | "transport" | "response") => {
      const edit = { ...scene, action: "set" as const, id: minimum, minimum, assignment, piece: attempt.piece,
        version: version.rev, attempt: attempt.attempt, mode: "required" as const, stage: "release" as const,
        reasonRef: "reason", sourceRefs: ["hint"] };
      const lease: DependencyLease = {
        ...links, evidence, current: () => ({ cut, target: scene, locator: { kind: "gate" }, command: edit,
          workStore: producer.store, deliveryStore: "coverage", actions: ["set", "list", "reply.release"],
          intent: { op: minimum, kind: "scene_dependency", actor: scope.principal, target: edit.id,
            index: 0, basis, origin: work, argsDigest: digest(edit) } }),
        limits: () => ({ pageRows: 10, pageBytes: 16384, readSources: 100, readBytes: 100000 }),
        piece: () => ({ attempt, version, head: version, basis, minimum: ref("minimum"), started: 1, resultHandle: "parcel" }),
        request(_, __, stage) {
          const packet = packets.find(p => p.delivery.status === stage);
          if (!packet) return;
          const { delivery, event } = packet;
          return { delivery, reader: cut.reader, incarnation: cut.incarnation, work: attempt,
            input: cut.input, request: delivery.request, conversation: delivery.conversation, event: event.id,
            receipt: ref("receipt"), at: event.at };
        },
        resolve: (_, __, id) => ref(id), disclose: () => true, decision: () => undefined, wake() {}, release() {},
      };
      return { edit, api: dependencies.service(lease) };
    };
    for (const stage of ["request-visible", "transport", "response"] as const) {
      const { api, edit } = service(stage);
      expect((await api.decide(edit, stage, signal)).state).toBe("satisfied");
    }
    const { api } = service("response");
    const gate = () => api.gate(scene, "reply.release");
    const ready = gate();
    expect(ready.ready).toBeTrue();
    await app.writes.run(db => api.atWriter(db, scene, "reply.release", ready.stamp));
    const key = digest(["coverage", "6", event.id]);
    f.deliveries.set(key, packets[4]);
    expect(gate().blocked.map(i => i.minimum)).toEqual(["request-visible"]);
    await expect(app.writes.run(db => api.atWriter(db, scene, "reply.release", ready.stamp))).rejects.toThrow("stale");
    f.deliveries.set(key, visible);
    target.revision = "other";
    expect(gate().ready).toBeFalse();
    target.revision = version.rev;
    expect(gate().ready).toBeTrue();
    f.state.revoked = true;
    expect(read(app.db, "coverage", "6", visible.event)).toBeNull();
    expect(() => gate()).toThrow();
  });
});

test("an authenticated Talk approval does not enroll the kept child as a producer", async () => {
  const argsForTask = { pieces: [{ brief: "7", keep: true }] };
  const model = scriptedModel([{ pieces: [{ call: "task", id: "test", args: argsForTask }] },
    { pieces: [{ text: "2" }] }, { pieces: [{ text: "3" }] }], { contextWindow: 128_000, maxTokens: 4000 });
  const f = await fixture(await bed(), "talk", true, model);
  const { scope, tickets, issuer } = f;
  const agent = { id: "assistant-1", definition: "assistant" };
  const input = "1";
  const p = { ...producer, checkpoint: "talk" };
  const inputDigest = digest([scope.session, p.run, agent.definition, input, null]);
  const use: Admission["use"] = { kind: "evidence", action: "record", target: {
    ...ref(scope.session, inputDigest), kind: "talk", rev: p.run } };
  f.facts.registry.actions.push("start");
  const facts: Admission = { ...f.facts, producer: p, checkpoint: p.checkpoint, agent, actor: agent.id, recipient: agent.id, use,
    enrollment: { request: { scope, root: scope.session, store: p.store, writer: queue.writer, agent, run: p.run, inputDigest },
      submission: p.submission, checkpoint: p.checkpoint, origin: f.work, basis: f.facts.basis,
      record: { session: scope.session, role: "lead", parts: [], withdrawn: [] } } };
  tickets.set(p.checkpoint, { facts, record: f.original });
  const approvals: string[] = [];
  const hold = issuer.hold;
  issuer.hold = async (...args) => {
    const held = await hold(...args);
    if (!held || args[0].kind !== "producer" || !same(args[0].producer, p)) return held;
    held.approved = (_, call) => {
      if (call.name !== "task" || call.requiredRight !== "start" || call.from !== "rph" || call.parent ||
        call.tier !== "read" || call.gateArgs !== undefined || !same(call.args, argsForTask)) return;
      approvals.push(digest(call));
      if (approvals.length === 2 && approvals[0] === approvals[1]) f.lead.continuation = true;
      return { call, plan: { approvals: [], units: [
        { action: "start", kind: "task", target: scope.grant, resolved: "7" }
      ] } };
    };
    return held;
  };
  await f.lane.produce(p, signal, async () => f.harness.talk!({ user: OWNER, chat: scope.chat, session: scope.session }, agent.definition, input, {
    progress() {}, content() {}, finish() {}, error(e) { throw Error(e.code); },
  }));
  expect(approvals.length).toBeGreaterThanOrEqual(2);
  expect(new Set(approvals).size).toBe(1);
  expect(model.requests).toHaveLength(2);
  expect(model.requests[1].messages.at(-1)).toMatchObject({ role: "toolResult", toolName: "task", isError: true });
  expect(f.app.db.query("SELECT 1 FROM work_claim").get()).toBeNull();
  expect(f.app.db.query("SELECT 1 FROM work_link").get()).toBeNull();
});
