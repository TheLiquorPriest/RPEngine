// §5.delegation. Exercise the lane, tokens, store, writer, evidence inbox and
// effect journal. The external writer credentials and roster are fixtures.
import { Database } from "bun:sqlite";
import { createHash, createHmac } from "node:crypto";
import { mkdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { afterEach, expect, test } from "bun:test";
import { gate, scriptedModel, rigModels, type ScriptedModel } from "rp-harness/testing/rig";
import { createHarness } from "rp-harness";
import { createFolderHost } from "rp-harness/hosts/folder";
import type {
  AssignmentChild, AssignmentLocator, AssignmentMember, Delivery, DeliveryPacket, Environment, EventAck, Ref, Start, TrustedRunScope, WorkApi, WorkEvent, WorkLimits, WorkRef,
} from "rp-harness/contract";
import { retainedBackup, retainedLink } from "../../src/app/retained";
import { RouteTable } from "../../src/app";
import { TreeChats, treeFiles } from "../../src/tree";
import { turnTrace } from "../../src/turn/trace";
import { sessionDatabases } from "../../src/tree/session-database";
import { STORE_MIGRATIONS } from "../../src/store/schema";
import { HARNESS_MIGRATIONS } from "../../src/turn/tables";
import { mountAuthority } from "../../src/turn/authority";
import type { Admission, ApprovalPlan, AuthoritySource, ChildHold, ChildPlacement, ChildProof, Producer, SavedLaunch, TaskKey, Writer } from "../../src/turn/authority";
import { mountDependencies, type DependencyLease, type ProducerPiece } from "../../src/turn/dependencies/mount";
import type { DependencyCut } from "../../src/turn/dependencies";
import { EvidenceService } from "../../src/turn/evidence";
import { digest, same } from "../../src/turn/evidence/scope";
import { kvStore } from "../../src/turn/kv";
import { mountWork, registerWork, type WorkService, type WorkSelection, type WorkBinding, type WorkMount, type WorkOutcome,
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
const holder = account;
const producer: Producer = { store: "pier", checkpoint: "check", attempt: "first", run: "run", submission: "letter" };
const origin: WorkRef = { assignment: "route", attempt: "first", run: producer.run };
const task = { kind: "reporter" as const, conversation: 2, task: 7 };
const queue = { task, writer: "local", generation: "season" };
const press = { op: "stop", action: "cancel" as const, revision: "v1", generation: account.generation };
const assignment = "shipment";
const denied = async (): Promise<never> => { throw Error("unexpected"); };
const signal = new AbortController().signal;

type External = Pick<WorkService, "compare" | "original"> & Pick<WorkMount, "member" | "enrollment" | "target"> & {
  guarded(key: TaskKey): boolean;
};

async function fixture(b: Bed, kind: "talk" | "turn" | "job" = "talk", joined = false, model?: ScriptedModel, sponsored = false, round = false, external?: External, separate = false) {
  // The sponsored run belongs to the lead agent. Ordinary owner fixtures
  // continue to use their distinct account.
  const account = sponsored && !separate ? { ...holder, principal: "assistant-1", grant: ref("lead") } : holder;
  const app = await b.open({ config: { lumiverse: { user: OWNER, url: null } }, areas: [{ name: "work", tables: [
    { area: "store", migrations: STORE_MIGRATIONS },
    { area: "harness", migrations: HARNESS_MIGRATIONS },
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
  const reads: string[] = [];
  if (round) env.tools = { async all() { return [{
    name: "world_query", family: "world", tier: "read", right: "records.world",
    description: "", parameters: { type: "object", properties: {} },
    async run(_, ctx) {
      reads.push(ctx.agent.id);
      lead.handover = true;
      return { content: [{ type: "text", text: "17" }] };
    },
  }]; } };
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
      return { ...account, session, chat, path: base, ...(separate && { grant: ref("parent-request") }) };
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
  if (sponsored) {
    facts.registry.actions.push("start");
    Object.assign(facts.limits, { scan: 384, bytes: 65536, documentBytes: 65536, nodes: 1000, depth: 30 });
  }
  const original: WorkRecord = structuredClone({ caller: { node: "route" }, producer, queue, binding, deliveryStore: "coverage",
    root: facts.root, actor: facts.actor, use: facts.use, grant: null, permit: null, publication: null });
  const target: WorkTarget = { assignment, revision: "v1", current: null, parent: work,
    executor: null, custodian: account.principal, custody: ref("holder") };
  const memo: { memo: ReturnType<WorkMount["memo"]> } = { memo: undefined };
  const lease = external ? "reopened" : queue.writer;
  const state = { ...memo, barred: true, hidden: false, revoked: false, changed: 0, writer: lease, held: false,
    interrupted: false, sent: 0, lose: false, revokeOnAck: false, wait: false, fail: false, lost: new AbortController(),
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
  const lead: { child?: number; first?: TaskKey; successor?: TaskKey; handover?: boolean;
    current?: TaskKey; continuation: boolean } = { continuation: false };
  const writer: Writer = {
    current: () => ({ user: OWNER, session: scope.session, chat: scope.chat,
      writer: state.writer, generation: queue.generation, store: producer.store }),
    check(key) {
      if (external) return external.guarded(key) ? "owned" : "unknown";
      if (model && key.kind === "generation" && key.conversation > 0 && key.task > 0) {
        if (key.conversation === lead.child) {
          lead.first ??= { ...key };
          if (isDeepStrictEqual(key, lead.first) || owned.some(t => isDeepStrictEqual(t, key))) return "owned";
          // Only the one new Pi task following the approved handler can
          // enter this slot. The placement must independently name it.
          if (lead.handover && !lead.successor) {
            lead.successor = { ...key };
            lead.handover = false;
          }
          return same(key, lead.successor) ? "owned" : "unknown";
        }
        if (!lead.current) lead.current = { ...key };
        else if (lead.continuation && key.conversation === lead.current.conversation && key.task !== lead.current.task) {
          lead.current = { ...key };
          lead.continuation = false;
        }
        return same(key, lead.current) ? "owned" : "unknown";
      }
      return !owned.some(t => isDeepStrictEqual(t, key)) ? "unknown" : state.held ? "held" : "owned";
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
      const ticket = tickets.get(digest(locator.producer)) ?? tickets.get(locator.producer.checkpoint);
      if (!same(locator.producer, ticket?.facts.producer ?? producer)) return;
      return {
        current: () => state.revoked ? undefined : ticket?.facts ?? facts,
        visible: (_, s, recipient, r) => s.user === OWNER && r.space === base.space && recipient === (ticket?.facts.recipient ?? facts.recipient),
        external: (_, r) => r.id === "expired" ? "changed" : "current", destination: () => undefined,
        attest: (_, input) => "origin" in input && (input.origin === "parcel" || !!model && ["change", "extra", "next"].includes(input.origin)) ||
          "decisionRev" in input && input.scene === "day" && input.consumingInput === "entry",
        observed: (_, observation) => "id" in observation && same(observation, observations.get(digest(observation))),
        provenance(db, s, origin) {
          const active = ticket?.facts ?? facts;
          if (!db.inTransaction || state.revoked || !same(s, active.scope)) return;
          const { chat, generation } = s;
          const peers = [{ chat, session: active.root, store: active.store, generation }];
          if (origin.table === "event_inbox" && origin.value.sourceStore === "coverage" || origin.table === "delivery") {
            peers.push({ chat, session: "coverage", store: "coverage", generation });
          }
          return { complete: true, sources: [{ chat, kind: "scope" }], peers };
        },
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
    file: () => ({ path: file, dev, ino, writer: lease, generation: account.generation, store: producer.store }),
    scheduled(locator) {
      if (locator.event?.kind === "cancelled") cancellation.resolve(structuredClone(locator));
      else if (locator.event) observed.resolve(structuredClone(locator));
      return tickets.get(locator.checkpoint)?.facts.producer;
    },
    secondary: () => undefined, enrollment: () => undefined, material: () => undefined,
    invocation: (_, __, writing, hash) => writing || state.hidden ? undefined : ref("view", hash),
    observation: (_, store, position, id) => deliveries.get(digest([store, position, id])),
    seat: () => writer, page: a => a.credential?.hash === auth.credential?.hash ? producer : undefined,
    record: p => ({ record: (tickets.get(digest(p)) ?? tickets.get(p.checkpoint))?.record ?? original, lost: state.lost.signal }),
    target: () => ({ target, queue }), result: () => undefined,
    member: (_, id) => id === reader.id ? { recipient: id, agent: reader, generation: account.generation, grant: readerGrant } :
      id === "carrier" ? { recipient: id, generation: "current", grant: ref("member") } : undefined,
    disclosure: (_, __, hash) => state.hidden ? undefined : ref("view", hash),
    memo: () => state.memo,
    changed(db, event) {
      if (joined && event.kind !== "delivery") recorded.resolve(event);
      expect(db.inTransaction).toBe(true);
      if (state.fail) throw Error("interrupted");
      state.changed++;
    },
  };
  if (external) {
    inputs.target = external.target;
    inputs.enrollment = external.enrollment;
    inputs.member = external.member;
  }
  const continuity = { birth: "first-cut" };
  const service: WorkService = {
    seal: (store, body) => createHmac("sha256", "issued").update(digest([account, store, body])).digest("hex"),
    continuity: (lease, store) => lease === state.writer && store === producer.store ? continuity.birth : undefined,
    compare: (...args) => external?.compare(...args) ?? "unknown",
    original: (...args) => external?.original(...args),
    outbox: () => installed.deliveries,
    evidence: () => harness.evidence!,
  };
  const registered = round || separate ? registerWork(app, inputs, {
    hold: (...args) => issuer.hold(...args), registry: issuer.registry,
  }, service) : undefined;
  const mounted = registered ?? mountWork(app, inputs);
  const installed = mountAuthority(app, store, env.clock, env, {
    ...issuer, work: mounted.work,
    hold: (locator, signal, ...rest) => registered && locator.kind === "producer"
      ? registered.hold(locator, signal) : issuer.hold(locator, signal, ...rest),
  }, () => harness, denied);
  const acknowledgements: EventAck[] = [];
  const reply: { after?: () => void } = {};
  const publish = env.evidence!.publish;
  env.evidence!.publish = async (s, event) => {
    const ack = await publish(s, event);
    acknowledgements.push(ack);
    if (ack.deliveryDigest) reply.after?.();
    if (state.revokeOnAck && ack.deliveryDigest) state.hidden = true;
    if (state.lose && ack.deliveryDigest) throw Error("lost");
    return ack;
  };
  const lane = installed.lane;
  let serial = 0;
  const harness = createHarness(env, model ? { ids: () => "id-" + ++serial, models: {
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
  return { app, close, reads, registered, continuity, acknowledgements, reply, account, outbox: installed.deliveries, issuer, lead, state, start, prepare, enroll, file, tickets, owned, inputs, observed, cancellation, recorded, deliveries, observations, assignments, harness,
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

type ChildFault = "missing" | "parent" | "scope" | "writer" | "piece" | "slot" | "grant" | "revoked";
async function approvedTalk(b: Bed, issue: boolean, fault?: ChildFault, round = false, separate = false) {
  const hold = gate();
  const argsForTask = { pieces: [{ brief: "7", keep: true }] };
  const model = scriptedModel([{ pieces: [{ call: "task", id: "test", args: argsForTask }] },
    { pieces: [{ text: "2" }] }, { pieces: [{ hold }, { text: "3" }] },
    ...(round ? [{ pieces: [{ call: "world_query", id: "step", args: {} }] }] : []),
    { pieces: [{ text: "4" }] }, ...(round ? [{ pieces: [{ text: "5" }] }] : [])], { contextWindow: 128_000, maxTokens: 4000 });
  const f = await fixture(b, "talk", true, model, true, round, undefined, separate);
  const { scope, tickets, issuer } = f;
  const agent = { id: "assistant-1", definition: "assistant" };
  const input = "1";
  const p = { ...producer, checkpoint: "talk" };
  const inputDigest = digest([scope.session, p.run, agent.definition, input, null]);
  const use: Admission["use"] = { kind: "evidence", action: "record", target: {
    ...ref(scope.session, inputDigest), kind: "talk", rev: p.run } };
  const facts: Admission = { ...f.facts, producer: p, checkpoint: p.checkpoint, agent, actor: agent.id, recipient: agent.id, use,
    enrollment: { request: { scope, root: scope.session, store: p.store, writer: queue.writer, agent, run: p.run, inputDigest },
      submission: p.submission, checkpoint: p.checkpoint, origin: f.work, basis: f.facts.basis,
      record: { session: scope.session, role: "lead", parts: [], withdrawn: [] } } };
  tickets.set(p.checkpoint, { facts, record: f.original });
  // Simulate the external issuer for exactly one approved piece. Pi allocates
  // the numeric ids. The signed call already pins the parent and task digest.
  // The test writer pins the first matching allocation for later comparisons.
  const expected = { scope: { user: OWNER, chat: scope.chat, session: scope.session }, run: p.run,
    slot: 0, call: "test", session: "id-2", role: "task" as const,
    kept: true, fork: false, agent: { id: "assistant-2", definition: "assistant", parent: agent.id } };
  let approved: ApprovalPlan | undefined;
  const placements = new Map<string, ChildPlacement>();
  let firstAdmission: AssignmentLocator | undefined;
  const steps: ApprovalPlan[] = [];
  const state: { proof?: ChildProof; saved: number; revoked: boolean; hold?: ChildHold; launch?: SavedLaunch;
    placement?: ChildPlacement; missing?: boolean; revokedRead?: boolean } = { saved: 0, revoked: false };
  const approvals: string[] = [];
  const originalHold = issuer.hold;
  issuer.hold = async (...args) => {
    const held = await originalHold(...args);
    if (!held || args[0].kind !== "producer" || !same(args[0].producer, p)) return held;
    held.approved = (_, call) => {
      if (call.name !== "task" || call.requiredRight !== "start" || call.from !== "rph" || call.parent ||
        call.tier !== "read" || call.gateArgs !== undefined || !same(call.args, argsForTask)) return;
      approvals.push(digest(call));
      if (approvals.length === 2 && approvals[0] === approvals[1]) f.lead.continuation = true;
      if (issue) {
        approved ??= { call, task: { call: expected.call }, plan: { approvals: [], units: [] } };
        return approved;
      }
      return { call, plan: { approvals: [], units: [
        { action: "start", kind: "task", target: scope.grant, resolved: "7" }
      ] } };
    };
    held.child = (_, invocation, slot, ids) => {
      if (!approved || approved.call.invocation !== invocation || slot !== 0 ||
        invocation !== digest([scope, ids.parent, ids.task]) || ids.parent !== f.lead.current?.conversation) return;
      const child: AssignmentChild = { ...expected, ...ids };
      const parent = facts.enrollment!;
      const childScope = { ...scope, principal: child.agent.id, grant: fault === "grant" ? scope.grant : ref("child"),
        session: fault === "scope" ? "borrowed" : scope.session };
      state.proof ??= { approval: approved, launch: fault === "slot" ? { ...child, slot: 1 } : child,
        parent: fault === "parent" ? { ...parent, checkpoint: "stale" } : parent, enrollment: {
          request: { ...parent.request, agent: child.agent, scope: childScope,
            writer: fault === "writer" ? "another" : parent.request.writer,
            inputDigest: digest(fault === "piece" ? { brief: "8", keep: true } : argsForTask.pieces[0]) },
          origin: { ...origin, session: scope.session, conversation: String(child.conversation) },
          submission: "child", checkpoint: invocation, basis: { ...parent.basis, sources: fault ? [] : [source] },
          record: { role: child.role, session: child.session, parts: [], withdrawn: [] },
        } };
      f.lead.child = state.proof.launch.conversation;
      return state.hold = {
        launch: () => state.launch,
        placement: (_, locator) => {
          const item = state.missing ? undefined : placements.get(digest(locator));
          if (item && !item.previous) firstAdmission ??= structuredClone(locator);
          return item;
        },
        approved: (_, locator, call) => {
          if (!round || state.revokedRead || state.revoked || call.name !== "world_query" || call.from !== "host" || call.tier !== "read" ||
            call.requiredRight !== "records.world" || call.right !== "yes" || call.parent || !same(call.args, {}) ||
            !isDeepStrictEqual(locator, firstAdmission)) return;
          const plan = { call, read: { policy: childScope.grant, requiredRight: call.requiredRight, right: call.right }, plan: { approvals: [], units: [] } };
          if (steps.length && !isDeepStrictEqual(steps[0], plan)) return;
          if (steps.length < 2) steps.push(plan);
          return plan;
        },
        current: () => state.revoked || fault === "missing" ? undefined : state.proof,
        visible: (_, s, to, r) => {
          if (fault === "revoked") state.revoked = true;
          return isDeepStrictEqual(s, childScope) && to === child.agent.id && r.space === scope.path.space;
        },
        external: () => "current", saved() { state.saved++; },
      };
    };
    return held;
  };
  const source = ref("private", createHash("sha256").update("7").digest("hex"));
  const personalScope = { ...scope, principal: expected.agent.id, grant: ref("child") };
  const initial = { name: "private", text: "7", source };
  f.inputs.material = (owner, to, refs) => owner.checkpoint === state.proof?.enrollment.checkpoint &&
    to === expected.agent.id && same(refs, [source]) && !state.revoked ? [initial] : undefined;
  if (issue && !fault) await f.lane.produce(producer, signal, async (_, { evidence }) => f.app.writes.run(db => {
    const personal = new EvidenceService({ ...evidence.host, scope: personalScope, recipient: expected.agent.id,
      authorize: (d, s, action) => d === db && same(s, personalScope) && action !== "recover",
      visible: (d, s, to, r) => d === db && same(s, personalScope) && to === expected.agent.id && same(r, source),
      attest: (d, row) => d === db && "origin" in row && row.origin === source.id,
      provenance: (d, s) => d === db && same(s, personalScope)
        ? { complete: true, sources: [], peers: [{ chat: s.chat, session: scope.session, store: producer.store, generation: s.generation }] }
        : undefined,
    });
    personal.append(db, { type: "input", origin: source.id, author: expected.agent.id, fields: [], basis: f.facts.basis,
      producer: f.work, audience: [expected.agent.id], material: { source, unit: "utf16", size: 1, mode: "reference" } }, null);
  }));
  const talk = f.lane.produce(p, signal, async () => f.harness.talk!({ user: OWNER, chat: scope.chat, session: scope.session }, agent.definition, input, {
    progress() {}, content() {}, finish() {}, error(e) { throw Error(e.code); },
  }));
  return { f, p, state, facts, talk, hold, model, approvals, initial, steps, placements };
}

test("an authenticated Talk approval does not enroll the kept child as a producer", async () => {
  const { f, talk, hold, model, approvals } = await approvedTalk(await bed(), false);
  hold.open();
  await talk;
  expect(approvals.length).toBeGreaterThanOrEqual(2);
  expect(new Set(approvals).size).toBe(1);
  expect(model.requests).toHaveLength(2);
  expect(model.requests[1].messages.at(-1)).toMatchObject({ role: "toolResult", toolName: "task", isError: true });
  expect(f.app.db.query("SELECT 1 FROM work_claim").get()).toBeNull();
  expect(f.app.db.query("SELECT 1 FROM work_link").get()).toBeNull();
});

for (const fault of ["missing", "parent", "scope", "writer", "piece", "slot", "grant", "revoked"] as const) {
  test("the Talk child fails closed on invalid producer evidence " + fault, async () => {
    const { talk, hold, model, state } = await approvedTalk(await bed(), true, fault);
    hold.open();
    await talk;
    expect(state.proof).toBeDefined();
    expect(state.revoked).toBe(fault === "revoked");
    expect(state.saved).toBe(0);
    expect(model.requests).toHaveLength(2);
    expect(model.requests[1].messages.at(-1)).toMatchObject({ role: "toolResult", toolName: "task", isError: true });
  });
}

test("a kept Talk child captures its own admission through the original writer", () => keptChild(false));
test("a kept Talk child replays its launch before any sponsorship", () => keptChild(true));

test("a sponsored tool successor and a further placement retain their own writer proofs", () => keptChild(false, true));

test("the signed Talk account, Task operation and supervising Assistant have distinct grants", () => keptChild(false, false, true));

async function keptChild(reopenLaunch: boolean, round = false, separate = false) {
  const b = await bed();
  const { f, talk, model, hold, state, p, initial: firstBrief, placements, steps } = await approvedTalk(b, true, undefined, round, separate);
  try {
    await Promise.race([model.received(3), talk]);
    expect(model.requests[2]?.messages.at(-1)).toMatchObject({ role: "toolResult", toolName: "task", isError: false });
    expect(state.saved).toBe(1);
    const { launch } = state.proof!;
    const { agent, parent, conversation, run } = launch;
    const { scope, inputs, original, facts, account } = f;
    const limits: WorkLimits = { lifetime: "scoped", budgetLimit: { calls: 2 }, rightsLimit: round ? ["records.world"] : [] };
    const supervisor = separate ? { ...scope, principal: agent.parent!, grant: ref("supervisor") } : scope;
    const common = { supervisor, run, limits, parent, peer: false, owed: false, expires: Number.MAX_SAFE_INTEGER };
    const executor = { ...scope, principal: agent.id, session: launch.session, grant: ref("executor") };
    const member: AssignmentMember = { ...common, agent, scope: executor, conversation,
      node: agent.id, key: agent.id, custody: ref("child-custody") };
    const owner: AssignmentMember = { ...common, scope: supervisor, conversation: parent, node: supervisor.principal,
      key: "talk:" + scope.session + ":assistant", custody: ref("sponsor") };
    const own = state.proof!.enrollment;
    const child: Producer = { ...producer, checkpoint: own.checkpoint, submission: own.submission };
    let childRecord = false;
    inputs.enrollment = (_, id) => state.revoked ? undefined : id === agent.id ? member : id === supervisor.principal ? owner : undefined;
    inputs.member = (p, id) => {
      if (isDeepStrictEqual(p, child) && id === agent.id && !state.revoked) {
        childRecord = true;
        return { recipient: id, agent, generation: scope.generation, grant: own.request.scope.grant };
      }
      const enrolled = inputs.enrollment(p, id);
      if (enrolled) return { recipient: id, agent: enrolled.agent, generation: scope.generation, grant: enrolled.scope.grant };
    };
    const first = f.lead.first!;
    expect(first).toMatchObject({ kind: "generation", conversation });
    const saved = { task: first.task, member, issuer: account };
    state.launch = structuredClone(saved);
    const pin = structuredClone(state.proof!);
    const roster = inputs.member;
    const lookup = inputs.enrollment;
    let placementGrant: ChildPlacement | undefined;
    const issuedHistory = new Map<string, ChildPlacement>();
    function historyOf(grant: ChildPlacement) {
      const chain = [grant];
      while (chain.at(-1)?.previous) {
        if (chain.length >= issuedHistory.size) throw Error("cycle");
        chain.push(issuedHistory.get(digest(chain.at(-1)!.previous))!);
      }
      return structuredClone(chain);
    }
    function attach(g: typeof f) {
      const hold = g.issuer.hold;
      g.issuer.hold = async (...args) => {
        const held = await hold(...args);
        const locator = args[0];
        if (!held || locator.kind !== "producer" || !same(locator.producer, child)) return held;
        held.approved = (_, call) => isDeepStrictEqual(call, pin.approval.call) && !state.revoked ? pin.approval : undefined;
        held.child = (db, invocation, slot, ids) => db === g.app.db && invocation === pin.approval.call.invocation &&
          slot === pin.launch.slot && isDeepStrictEqual(ids, { parent, task: pin.launch.task, conversation }) ? state.hold : undefined;
        return held;
      };
      g.inputs.member = roster;
      g.inputs.enrollment = lookup;
      g.lead.child = conversation;
      g.lead.first = first;
      Object.assign(g.facts.limits, f.facts.limits);
      Object.assign(g.facts.registry, f.facts.registry);
    }
    attach(f);
    function issue(g: typeof f, packet?: DeliveryPacket, grant: ChildPlacement | null = placementGrant ?? null) {
      const s = own.request.scope;
      const event = packet?.event;
      const use: Admission["use"] = event ? { kind: "evidence", action: "publish", target: {
        space: s.path.space, kind: "delivery", id: event.id, rev: event.rev, digest: digest(event), part: digest(packet) } }
        : { kind: "evidence", action: "coverage", target: { space: s.path.space, kind: "coverage", id: agent.id,
          rev: s.generation, digest: digest(["coverage", agent.id, [own.origin, agent.id, null]]) } };
      const history = grant ? historyOf(grant) : undefined;
      const deliveryProof = { child: pin, launch: saved, admission: grant?.admission ?? null, placements: history, packet };
      const proofs = history?.flatMap((entry, i) => i && entry.admission.locator.submission ===
        history[i - 1].admission.locator.submission ? [] : entry.proofs);
      const enrollment = grant ? { ...own, record: { ...own.record, proofs } } : own;
      const held: Admission = { ...g.facts, scope: s, use, origin: own.origin, basis: own.basis, actor: agent.id, agent,
        enrollment, producer: child, recipient: agent.id, checkpoint: own.checkpoint, deliveryProof,
        eventDigest: event && digest(event), commandDigest: undefined };
      const record: WorkRecord = { ...g.original, actor: agent.id, agent, producer: child, deliveryProof, enrollment,
        binding: { ...g.binding, scope: s, reader: agent.id, origin: f.work }, use, deliveryStore: child.store,
        queue: { ...queue, task: { kind: "generation", conversation, task: grant?.admission.locator.generationTask ?? first.task } },
        caller: { node: agent.id, tool: launch.task }, grant: null, permit: null,
        publication: packet ? { event: packet.event, delivery: packet.delivery } : null };
      const ticket = structuredClone({ facts: held, record });
      g.tickets.set(digest(child), ticket);
      return ticket;
    }
    // Once both processes close, only the registered service can request
    // coverage or publication. No admission or WorkRecord escapes it.
    const selection = (generationTask: number): WorkSelection => ({
      user: OWNER, chat: scope.chat, session: scope.session, store: producer.store,
      invocation: pin.approval.call.invocation, slot: launch.slot, generationTask,
    });
    const sessions = new Map<number, ReturnType<NonNullable<typeof f.registered>["resume"]>>();
    const resume = (g: typeof f) => {
      const task = placementGrant?.admission.locator.generationTask ?? first.task;
      let current = sessions.get(task);
      if (!current) {
        current = g.registered!.resume(g.call.auth, selection(task), signal);
        sessions.set(task, current);
      }
      return current;
    };
    const inspectHead = (g: typeof f) => g.lane.produce(child, signal, s => g.outbox.pending(s, signal));
    const pending = async (g: typeof f) => {
      if (round && g !== f) return resume(g).pending();
      issue(g);
      return inspectHead(g);
    };
    const coverage = async (g: typeof f, cursor?: string) => {
      if (round && g !== f) return resume(g).coverage(cursor);
      issue(g);
      return g.lane.produce(child, signal, s => g.harness.evidence!.coverage(s, { work: own.origin, recipient: agent.id, cursor }));
    };
    const history = async (g: typeof f) => {
      const items: Delivery[] = [];
      let cursor: string | undefined;
      do {
        const page = await coverage(g, cursor);
        items.push(...page.items);
        expect(items.length).toBeLessThanOrEqual(33);
        if (!page.more) return items;
        expect(page.items.length).toBeGreaterThan(0);
        cursor = page.next;
      } while (cursor);
      throw Error("missing cursor");
    };
    const flush = (g: typeof f, packet: DeliveryPacket) => {
      if (round && g !== f) return resume(g).flush();
      issue(g, packet);
      const { delivery, event } = packet;
      g.deliveries.set(digest([event.sourceStore, event.seq, event.id]), packet);
      g.observations.set(digest(delivery), delivery);
      return g.lane.produce(child, signal, s => g.outbox.flush(s, signal));
    };
    if (separate) {
      expect(account.principal).not.toBe(supervisor.principal);
      expect(supervisor.principal).toBe(agent.parent!);
      expect(pin.approval.call.invocation).toBe(digest([scope, parent, launch.task]));
      expect(new Set([account.grant, scope.grant, supervisor.grant, executor.grant, own.request.scope.grant].map(digest)).size).toBe(5);
      const route = () => {
        issue(f);
        return f.lane.produce(child, signal, async () => {
          expect(await f.assignments.member(agent.id)).toEqual(member);
          return f.assignments.member(supervisor.principal);
        });
      };
      expect(await route()).toEqual(owner);
      inputs.enrollment = (p, id) => id === supervisor.principal ? { ...owner, scope } : lookup(p, id);
      await expect(route()).rejects.toThrow();
      inputs.enrollment = lookup;
      member.supervisor = { ...supervisor, grant: scope.grant };
      state.launch = structuredClone(saved);
      await expect(route()).rejects.toThrow();
      member.supervisor = supervisor;
      state.launch = structuredClone(saved);
      const prior = pin.approval.call.invocation;
      pin.approval.call.invocation = digest([supervisor, parent, launch.task]);
      await expect(route()).rejects.toThrow();
      pin.approval.call.invocation = prior;
      expect(await route()).toEqual(owner);
      // This Harness pin does not seal a Talk launch with its original
      // operation. Its unsealed replay requires the supervisor invocation.
      await expect(pending(f)).rejects.toThrow("forbidden");
      expect(f.app.db.query("SELECT 1 FROM delivery").get()).toBeNull();
      return;
    }
    const firstPacket = await pending(f);
    if (!firstPacket) throw Error("missing");
    expect(firstPacket.task).toBe(first.task);
    expect(firstPacket.delivery).toMatchObject({ recipient: agent.id, status: "offered", source: firstBrief.source });
    expect(firstPacket.event.audience).toEqual([agent.id]);
    expect((await coverage(f)).items.map(item => item.status)).toEqual(["offered", "admitted", "request-visible"]);
    expect(state.placement).toBeUndefined();
    state.launch = undefined;
    await expect(pending(f)).rejects.toThrow();
    state.launch = saved;
    const wrong = issue(f);
    wrong.facts = { ...wrong.facts, scope: { ...wrong.facts.scope, grant: scope.grant } };
    await expect(inspectHead(f)).rejects.toThrow();
    const wrongTask = issue(f);
    wrongTask.record.queue.task.task++;
    await expect(inspectHead(f)).rejects.toThrow();
    const wrongCaller = issue(f);
    wrongCaller.record.caller.tool = launch.task + 1;
    await expect(inspectHead(f)).rejects.toThrow();
    state.launch = { ...saved, issuer: { ...account, grant: ref("other") } };
    await expect(pending(f)).rejects.toThrow();
    state.launch = saved;
    const originalPin = state.proof!;
    state.proof = { ...pin, launch: { ...pin.launch, task: pin.launch.task + 1 } };
    await expect(pending(f)).rejects.toThrow();
    state.proof = originalPin;
    expect(await pending(f)).toEqual(firstPacket);
    if (reopenLaunch) {
      f.state.lose = true;
      await expect(flush(f, firstPacket)).rejects.toThrow("lost");
      expect(f.acknowledgements.at(-1)).toMatchObject({ status: "recorded", deliveryDigest: digest(firstPacket) });
      hold.open();
      await talk;
      await f.close();
      const g = await fixture(b, "talk", true, model, true);
      attach(g);
      expect(g.file).toBe(f.file);
      expect(await pending(g)).toEqual(firstPacket);
      expect(await flush(g, firstPacket)).toBe(1);
      expect(g.acknowledgements.at(-1)).toMatchObject({ status: "duplicate", deliveryDigest: digest(firstPacket) });
      expect(g.state.changed).toBe(0);
      expect((await pending(g))?.delivery.status).toBe("admitted");
      expect(model.requests).toHaveLength(3);
      return;
    }
    for (const status of ["offered", "admitted", "request-visible"]) {
      const packet = (await pending(f))!;
      expect(packet).toMatchObject({ task: first.task, input: firstPacket.input, delivery: { source: firstBrief.source, status } });
      expect(await flush(f, packet)).toBe(1);
    }
    expect(await pending(f)).toBeUndefined();
    const text = (id: string, value: string) => ({ name: id, text: value,
      source: ref(id, createHash("sha256").update(value).digest("hex")) });
    const brief = text("parcel", "123");
    brief.source = { ...brief.source, id: firstBrief.source.id, part: "placement", rev: "two" };
    const extra = text("extra", "5🍋");
    const change = text("change", "456");
    const next = text("next", "8");
    const materials = round ? [brief, extra, change, next] : [brief, extra, change];
    inputs.material = (owner, to, refs) => {
      if (to !== agent.id || state.revoked) return;
      if (same(owner, child)) {
        const held = state.placement?.proofs[0].id === next.source.id ? [firstBrief, next, brief, extra] : [firstBrief, brief, extra];
        return same(refs, held.map(m => m.source)) ? held : undefined;
      }
      return materials.filter(m => refs.some(r => same(r, m.source)));
    };
    const basis = { ...facts.basis, sources: [brief.source, extra.source, change.source] };
    await f.lane.produce(producer, signal, async (_, { evidence }) => f.app.writes.run(db => {
      const personal = new EvidenceService({ ...evidence.host, scope: executor, recipient: agent.id,
        provenance: (d, s) => d === db && same(s, executor) && !state.revoked
          ? { complete: true, sources: [], peers: [{ chat: s.chat, session: scope.session, store: producer.store, generation: s.generation }] }
          : undefined,
        authorize: (d, s, action) => d === db && same(s, executor) && !state.revoked && action !== "recover",
        visible: (d, s, to, r) => d === db && same(s, executor) && to === agent.id && materials.some(m => same(m.source, r)),
      });
      for (const service of [evidence, personal]) for (const { source, text, name } of materials) service.append(db, {
        type: "input", origin: name, author: scope.principal, fields: [], basis: facts.basis, producer: f.work,
        audience: [agent.id, scope.principal], material: { source, unit: "utf16", size: text.length, mode: "required" }
      }, null);
    }));
    const root = { root: ref("request") };
    const policies = new Map<string, WorkRecord["grant"]>();
    const targets = new Map<string, WorkTarget>();
    const select = inputs.target;
    inputs.target = (p, id, piece) => targets.has(id) ? { target: targets.get(id)!, queue } : select(p, id, piece);
    const seen = new Map<string, Producer>();
    const publications = new Map<string, AssignmentLocator>();
    const scheduled = inputs.scheduled;
    const inspect = inputs.invocation;
    const originalHold = f.issuer.hold;
    const changed = inputs.changed;
    // The policy, Task approval, roster and writer are independently
    // controlled service inputs. They hold no lane tickets or outbox rows.
    let altered = false, missing = false, lost = false, memberLost = false, changedTask = false;
    const external: External = {
      member: (p, id) => memberLost ? undefined : roster(p, id),
      enrollment: (p, id, by) => {
        const found = lookup(p, id, by);
        return altered && found ? { ...found, custody: ref("new") } : found;
      },
      target: (_, id) => {
        const target = targets.get(id);
        const entry = [...placements.values()].find(x => x.admission.work.assignment === id);
        if (target && entry) return { target, queue: { ...queue, writer: "reopened", task: entry.admission.reporter } };
      },
      guarded(key) {
        return !lost && (isDeepStrictEqual(key, first) || [...placements.values()].some(({ admission }) =>
          isDeepStrictEqual(key, admission.reporter) || isDeepStrictEqual(key, { kind: "generation", task: admission.locator.generationTask, conversation })));
      },
      compare(seat, writer, query) {
        if (seat.session !== scope.session || writer !== "reopened" || lost) return "unknown";
        if (query.kind === "task") return this.guarded(query.key) ? "completed" : "unknown";
        if (query.kind === "launch") return isDeepStrictEqual(query.child, launch) && query.task === first.task ? "completed" : "unknown";
        if (query.kind === "placement") {
          const row = [...placements.values()].find(p => isDeepStrictEqual(p.admission.locator, query.locator));
          return row && isDeepStrictEqual(row.previous, query.previous) && isDeepStrictEqual(row.admission.work, query.work) &&
            isDeepStrictEqual(query.member, member) ? "completed" : "unknown";
        }
        const { packet } = query;
        const rows = [...placements.values()];
        let row = rows.find(p => p.admission.locator.generationTask === packet.task);
        if (!isDeepStrictEqual(query.scope, own.request.scope) || packet.delivery.recipient !== agent.id ||
          packet.input !== row?.admission.locator.input || packet.delivery.conversation !== String(conversation)) return "unknown";
        if (isDeepStrictEqual(packet.delivery.source, firstBrief.source)) return "completed";
        for (let n = rows.length; row && n > 0; n--) {
          if (row.proofs.some(r => isDeepStrictEqual(r, packet.delivery.source))) return "completed";
          const prior: AssignmentLocator | undefined = row.previous;
          row = prior && rows.find(p => isDeepStrictEqual(prior, p.admission.locator));
        }
        return "unknown";
      },
      original(db, seat, writer, dispatch, receipt) {
        if (missing || !receipt || writer !== "reopened" || seat.session !== scope.session || !same(dispatch, {
          invocation: pin.approval.call.invocation, op: pin.approval.call.op, slot: launch.slot,
          parent, task: launch.task, conversation, session: launch.session, call: launch.call, lead: p, runner: child,
        })) return;
        return {
          enrolled(d, key) {
            const entry = same(key, p) ? pin.parent : same(key, child) ? own : undefined;
            if (entry && d === db && !state.revoked) return { ...entry, request: { ...entry.request, writer } };
          },
          visible: (d, s, to, r) => d === db && isDeepStrictEqual(s, own.request.scope) &&
            to === agent.id && r.space === s.path.space && !state.revoked,
          external: () => state.revoked ? "changed" : "current",
          continued(d, locator, operation) {
            if (state.revokedRead || d !== db || !same(locator, take)) return;
            return steps.find(p => p.call.invocation === operation.invocation && p.call.op === operation.op);
          },
          approval: (d, op) => d === db && !state.revoked && op.invocation === pin.approval.call.invocation &&
            op.op === pin.approval.call.op ? changedTask ? { ...pin.approval, task: { call: "other" } } : pin.approval : undefined,
          grant: (d, locator) => d === db && !state.revoked ? policies.get(locator.assignment) : undefined,
          current: () => !state.revoked && !missing,
          lost: signal, incarnation: "inc", release() {}, intake: () => undefined,
          provenance: (d, s) => d === db && d.inTransaction && same(s, own.request.scope) ? {
            complete: true, sources: [{ chat: scope.chat, kind: "scope" }],
            peers: [{ chat: scope.chat, session: seat.session, store: producer.store, generation: s.generation }],
          } : undefined,
        };
      },
    };
    async function place(second: boolean) {
      const before = f.state.changed;
      const facts = f.facts;
      const basis = { ...facts.basis, sources: second ? [next.source] : [brief.source, extra.source, change.source] };
      const start: Start = { op: second ? "next" : "offer", origin: root, basis, pieces: [{ ...limits, slot: 0, target: agent.id,
        briefRef: second ? next.source : brief.source, reportTo: scope.principal, material: second ? [] : [extra.source] }] };
      const sponsor = { id: "assistant-1", definition: "assistant" };
      const binding = { ...f.binding, reader: agent.id, origin: root };
      const permit: WorkPermit = { op: start.op, binding, parent: root, basis,
        order: { action: "start", start }, observed: null, authority: { kind: "delegator", custody: owner.custody } };
      const commandDigest = digest(permit);
      const use: Admission["use"] = { kind: "work", action: "start", target: ref(agent.id, commandDigest) };
      const edge = { origin: root, basis, target: agent.id };
      Object.assign(original, { agent: sponsor, actor: sponsor.id, binding, permit, use,
        grant: { edge, limits }, caller: { node: scope.principal } });
      Object.assign(facts, { agent: sponsor, actor: sponsor.id, recipient: agent.id, origin: root, basis, use, commandDigest });
      let issued: Parameters<NonNullable<WorkMount["started"]>>[1] | undefined;
      inputs.started = (_, r) => { issued = r; };
      const decision = await f.lane.produce(producer, signal, async () => f.mounted.bridge().start(start, signal));
      expect(decision.state).toBe("committed");
      if (!issued) throw Error("missing receipt");
      const item = issued.pieces.items[0];
      expect(item.state).toBe("queued");
      const current = item.current!;
      expect(current).toBeTruthy();
      Object.assign(f.target, { assignment: issued.assignment, current, piece: current.piece, revision: item.rev,
        parent: root, executor: agent.id });
      const grant = { edge: { ...edge, submission: current }, limits, assignment: issued.assignment };
      original.grant = grant;
      policies.set(issued.assignment, structuredClone(grant));
      const receipt = await f.lane.produce(producer, signal, s => f.harness.work!.start(s, start));
      if (!receipt.ok) throw Error(receipt.cause);
      expect(receipt).toEqual(issued);
      const id = receipt.assignment;
      f.prepare(id, "events");
      const events = await f.lane.produce(producer, signal, s => f.harness.work!.events(s, id, "0", { signal }));
      expect(events.items[0].kind).toBe("queued");
      const supervisor = (action: "admit" | "deliver" | "settle", phase?: AssignmentLocator) => {
        const checkpoint = phase?.checkpoint ?? "check-" + action;
        const ticket = { ...producer, checkpoint };
        const use: Admission["use"] = { kind: "work", action, target: ref(agent.id) };
        const reporter = phase ? { ...task, task: phase.task } : task;
        f.owned.push(reporter);
        const ceiling = action !== "deliver" ? grant : { ...grant, edge: { ...grant.edge, recipient: agent.id } };
        f.tickets.set(digest(ticket), {
          facts: { ...f.facts, use, producer: ticket, checkpoint, recipient: agent.id },
          record: { ...original, phase, grant: ceiling, queue: { ...queue, task: reporter }, use, producer: ticket,
            binding: { ...f.binding, reader: agent.id } },
        });
        return ticket;
      };
      const admit = supervisor("admit"), deliver = supervisor("deliver"), settle = supervisor("settle");
      inputs.secondary = (_, s, a) => same(s, scope) && (a === "admit" || a === "deliver" || a === "settle")
        ? { admit, deliver, settle }[a] : undefined;
      const placement = { executor: agent.id, conversation, submission: current.submission, generation: current.generation };
      const placed = { assignment: id, piece: current.piece, attempt: current.attempt, run,
        session: launch.session, conversation: String(conversation) };
      let reporter: AssignmentLocator | undefined;
      let took: AssignmentLocator | undefined;
      const settled = Promise.withResolvers<void>();
      inputs.invocation = (p, a, writing, hash) => {
        if (!writing) return inspect(p, a, writing, hash);
        const ticket = f.tickets.get(digest(p));
        if (ticket?.facts.assignment?.locator.action === a && (a === "deliver" || a === "settle") &&
          p.submission === current.submission && !state.revoked) return ref("invocation", hash);
      };
      const { detail, ...summary } = events.items[0];
      const queued = { ...summary, audience: [scope.principal] };
      expect(digest(queued)).toBe(detail.digest);
      const initial = second ? publications.get(queued.id)! : await f.observed.promise;
      expect(initial.event).toEqual(queued);
      f.enroll(initial, queued, placement);
      if (!second) expect(await f.recorded.promise).toEqual(queued);
      let message: string | undefined;
      if (!second) {
        const press = { action: "steer" as const, op: "redirect", ...current, revision: item.rev,
          recipient: agent.id, recipientGeneration: current.generation };
        const mandate: WorkPermit = { binding: f.binding, op: press.op, order: { action: "steer", body: change.source,
          priority: "urgent", recipient: agent.id }, observed: { ...press, assignment: id }, basis, parent: root,
          authority: { kind: "owner", intent: ref("steer") } };
        const steer: Admission["use"] = { kind: "work", action: "steer", target: { ...ref(id, digest(mandate)), rev: item.rev } };
        Object.assign(f.facts, { use: steer, commandDigest: digest(mandate) });
        Object.assign(original, { use: steer, permit: mandate });
        const steered = await f.mounted.routes[5].handle({ ...f.call, params: { assignment: id }, body: press });
        expect(steered.state).toBe("committed");
        expect(steered.delivery).toBe("queued");
        message = steered.message;
        f.prepare(id, "events");
      }
      let notice: AssignmentLocator | undefined;
      const delivered = Promise.withResolvers<Ref>();
      const sent = Promise.withResolvers<void>();
      let steering: Ref | undefined;
      f.issuer.hold = async (...args) => {
        const [lookup] = args;
        if (!second && !steering && lookup.kind === "producer" && took && same(lookup.producer, seen.get(digest(took)))) {
          const offered = await delivered.promise;
          const page = await f.lane.produce(producer, signal, s => f.harness.work!.events(s, id, "0", { signal }));
          steering = page.items.find(e => e.kind === "delivery" && e.causeId === message && same(e.payloadRef, offered))?.payloadRef;
          if (!steering) return;
        }
        return originalHold(...args);
      };
      // Simulate the external writer's phase credentials. Keep the same
      // reporter and immutable input even when phases overlap at settlement.
      inputs.scheduled = locator => {
        const key = digest(locator);
        if (seen.has(key)) return seen.get(key);
        if (locator.event) {
          publications.set(locator.event.id, structuredClone(locator));
          if (locator.event.kind === "completed") settled.resolve();
          if (locator.event.kind === "delivery" && locator.event.causeId === message && locator.event.payloadRef) {
            if (steering && !same(steering, locator.event.payloadRef)) sent.resolve();
            delivered.resolve(locator.event.payloadRef);
          }
          return scheduled(locator);
        }
        if (locator.store !== producer.store || locator.assignment !== id) return;
        if (locator.action === "deliver" && !locator.reporting && took) {
          notice ??= locator;
          if (!same(notice, locator)) return;
          const ticket = supervisor("deliver", locator);
          seen.set(key, ticket);
          return ticket;
        }
        const reporting = locator.action === "deliver" && locator.reporting && notice && steering && took &&
          locator.checkpoint === notice.checkpoint && locator.task === notice.task;
        if (!reporting && locator.submission !== current.submission) return;
        if (!locator.input && locator.action === "admit" && !locator.reporting) {
          reporter ??= locator;
          if (!same(reporter, locator)) return;
          const ticket = supervisor("admit", locator);
          seen.set(key, ticket);
          return ticket;
        }
        if (!reporting && (locator.checkpoint !== reporter?.checkpoint || locator.task !== reporter.task)) return;
        if (locator.input && locator.action === "admit" && locator.conversation === conversation && locator.generationTask) {
          took ??= structuredClone(locator);
          if (!same(took, locator) && !(round && !second && locator.generationTask === f.lead.successor?.task &&
            same({ ...took, generationTask: locator.generationTask }, locator))) return;
        } else if (!took || !reporting && (locator.action !== "settle" || !locator.reporting)) return;
        const { checkpoint, action } = locator;
        if (action !== "deliver" && action !== "admit" && action !== "settle") return;
        const ticket: Producer = { ...producer, checkpoint, submission: current.submission, phase: action, generationTask: locator.generationTask };
        const use: Admission["use"] = { kind: "work", action, target: ref(agent.id, digest(locator)) };
        const proof = { issuer: account, writer: queue.writer, locator, reporter: { ...task, task: locator.task }, original: f.work,
          steering: reporting ? steering : undefined, grantDigest: action === "admit" ? digest(grant) : undefined,
          work: placed, member, sponsor: p, placement: { ...placement, input: took.input, generationTask: locator.generationTask ?? took.generationTask } };
        if (locator.input && action === "admit") {
          state.placement = structuredClone({ admission: proof, proofs: second ? [next.source] : [brief.source, extra.source],
            previous: state.placement?.admission.locator,
            continued: locator.generationTask === f.lead.successor?.task ? steps[0] : undefined });
          use.target.digest = digest(state.placement);
          placements.set(key, state.placement);
          issuedHistory.set(key, structuredClone(state.placement));
          f.owned.push({ kind: "generation", conversation, task: locator.generationTask! });
        }
        const identity = { producer: ticket, agent, actor: agent.id, use, assignment: proof };
        f.tickets.set(digest(ticket), {
          facts: { ...f.facts, ...identity, scope: executor, checkpoint, recipient: agent.id, origin: placed },
          record: { ...original, ...identity, queue: { ...queue, task: proof.reporter },
            grant: reporting ? { ...grant, edge: { ...grant.edge, recipient: agent.id } } : grant,
            caller: { node: agent.id }, binding: { ...f.binding, scope: executor, reader: agent.id } },
        });
        seen.set(key, ticket);
        return ticket;
      };
      if (!second) {
        await Promise.race([model.received(4), talk]);
        expect(JSON.stringify(model.requests[3].messages)).toContain(brief.text);
        expect(JSON.stringify(model.requests[3].messages)).toContain(change.text);
      }
      if (round) await model.received(second ? 6 : 5);
      expect(model.requests).toHaveLength(round ? second ? 6 : 5 : 4);
      await Promise.all(second ? [settled.promise] : [settled.promise, sent.promise]);
      f.prepare(id, "read");
      const page = await f.lane.produce(producer, signal, s => f.harness.work!.read(s, id));
      expect(page).toMatchObject({ items: [{ state: "completed", current }] });
      expect(state.saved).toBe(1);
      expect(took).toMatchObject({ submission: current.submission, task: reporter!.task, conversation,
        checkpoint: reporter!.checkpoint, assignment: id });
      expect(took!.generationTask).not.toBe(reporter!.task);
      f.prepare(id, "events");
      const done = await f.lane.produce(producer, signal, s => f.harness.work!.events(s, id, "0", { signal }));
      expect(done.items.filter(e => e.kind === "completed")).toHaveLength(1);
      if (!second) expect(done.items.filter(e => e.kind === "delivery" && e.causeId === message)).toHaveLength(2);
      const retained = new Map<string, WorkEvent>();
      const recorded = Promise.withResolvers<void>();
      inputs.changed = (db, event, through) => {
        changed(db, event, through);
        retained.set(event.id, event);
        if (through === done.items.at(-1)?.seq) recorded.resolve();
      };
      for (const { detail, ...summary } of done.items.slice(1)) {
        const event = { ...summary, audience: [scope.principal] };
        expect(digest(event)).toBe(detail.digest);
        const locator = publications.get(event.id)!;
        expect(locator.event).toEqual(event);
        f.enroll(locator, event, placement);
      }
      await recorded.promise;
      expect(retained.size).toBe(done.items.length - 1);
      expect(f.state.changed - before).toBe(done.items.length);
      expect((await f.assignments.producer(initial, s => f.port.record(s, queued))).status).toBe("duplicate");
      const take = took!;
      const ticket = f.tickets.get(digest(seen.get(digest(take))))!;
      const repeat = () => f.assignments.producer(take, async () => f.assignments.request());
      expect(same(await repeat(), ticket.facts.use)).toBe(true);
      const proof = ticket.facts.assignment!;
      return { proof, take, ticket, repeat, grant, placed, done, id, current, initial, queued, placement };
    }
    const { proof, take, ticket, repeat, grant, placed, done, id, current, initial, queued, placement } = await place(false);
    if (round) {
      expect(steps.length).toBeGreaterThanOrEqual(2);
      expect(model.requests[4].messages.at(-1)).toMatchObject({ role: "toolResult", toolName: "world_query", isError: false });
      expect(placements.size).toBe(2);
      targets.set(id, structuredClone(f.target));
      const second = await place(true);
      expect(second.id).not.toBe(id);
      expect(second.current.piece).not.toBe(current.piece);
      expect(placements.size).toBe(3);
      targets.set(second.id, structuredClone(f.target));
      const [original, successor, further] = [...placements.values()];
      expect(successor.admission.locator).toEqual({ ...take, generationTask: f.lead.successor!.task });
      expect(successor.admission.locator.generationTask).not.toBe(take.generationTask);
      expect(second.take.input).not.toBe(take.input);
      expect(second.take.submission).not.toBe(take.submission);
      expect(f.reads).toEqual([agent.id]);
      const results = (i: number) => model.requests[i].messages.filter(m => m.role === "toolResult");
      expect(results(4)).toMatchObject([{ toolCallId: "step", isError: false, content: [{ type: "text", text: "17" }] }]);
      expect(results(5)).toMatchObject([{ toolCallId: "step", isError: false, content: results(4)[0].content }]);
      expect(new Set(steps.map(step => digest(step.call))).size).toBe(1);
      expect(model.requests[5].messages.at(-1)?.content).toContain(next.text);
      placementGrant = further;
      const page = await history(f);
      const visible = page.filter(i => i.status === "request-visible");
      const launch = firstBrief.source;
      const earlier = [launch, brief.source, extra.source];
      expect(visible.map(i => i.source)).toEqual([launch, ...earlier, ...earlier, launch, next.source, brief.source, extra.source]);
      expect(new Set(visible.map(i => i.request)).size).toBe(4);
      for (const i of [4, 7]) expect(visible[i].entry).toEqual(visible[0].entry);
      for (const i of [5, 9]) expect(visible[i].entry).toEqual(visible[2].entry);
      const drain = async (g: typeof f, selected: ChildPlacement, sources: Ref[], request: string, replay?: DeliveryPacket) => {
        placementGrant = selected;
        const { input, generationTask: task } = selected.admission.locator;
        for (const source of sources) for (const status of ["offered", "admitted", "request-visible"]) {
          const head = (await pending(g))!;
          expect(head).toMatchObject({ task, input, delivery: { source, request, status, recipient: agent.id } });
          expect(head.event.audience).toEqual([agent.id]);
          expect(await flush(g, head)).toBe(1);
          expect(g.acknowledgements.at(-1)).toMatchObject({ status: same(head, replay) ? "duplicate" : "recorded",
            deliveryDigest: digest(head) });
        }
      };
      await drain(f, original, earlier, visible[1].request);
      placementGrant = successor;
      const head = (await pending(f))!;
      expect(head.task).toBe(f.lead.successor!.task);
      await expect(f.assignments.producer(successor.admission.locator, denied)).rejects.toThrow("forbidden");
      const selected = f.tickets.get(digest(seen.get(digest(successor.admission.locator))))!;
      const assignment = selected.record.assignment!;
      selected.record.assignment = original.admission;
      await expect(pending(f)).rejects.toThrow();
      selected.record.assignment = assignment;
      const key = digest(successor.admission.locator);
      const changed = structuredClone(successor);
      changed.proofs = [change.source];
      placements.set(key, changed);
      placementGrant = changed;
      await expect(pending(f)).rejects.toThrow();
      placements.set(key, successor);
      placementGrant = successor;
      await expect(flush(f, { ...head, task: take.generationTask! })).rejects.toThrow();
      await expect(flush(f, { ...head, delivery: { ...head.delivery, source: extra.source } })).rejects.toThrow();
      for (const item of [original, successor]) {
        const key = digest(item.admission.locator);
        placements.delete(key);
        await expect(flush(f, head)).rejects.toThrow();
        placements.set(key, item);
        const selected = f.tickets.get(digest(seen.get(key)))!;
        const grant = selected.record.grant!;
        selected.record.grant = { ...grant, limits: { ...grant.limits, rightsLimit: [] } };
        await expect(pending(f)).rejects.toThrow();
        selected.record.grant = null;
        await expect(pending(f)).rejects.toThrow();
        selected.record.grant = grant;
      }
      state.revokedRead = true;
      await expect(pending(f)).rejects.toThrow();
      state.revokedRead = false;
      expect(await pending(f)).toEqual(head);
      f.state.lose = true;
      await expect(flush(f, head)).rejects.toThrow("lost");
      expect(f.acknowledgements.at(-1)).toMatchObject({ status: "recorded", deliveryDigest: digest(head) });
      hold.open();
      await talk;
      await f.close();
      state.hold = state.proof = state.launch = state.placement = undefined;
      const g = await fixture(b, "talk", true, model, true, true, external);
      expect(g.file).toBe(f.file);
      expect(g.state.writer).not.toBe(f.state.writer);
      expect(g.tickets.size).toBe(0);
      expect(g.deliveries.size).toBe(0);
      expect(g.observations.size).toBe(0);
      expect(g.owned).toEqual([task]);
      expect(retainedBackup(g.app.db, OWNER)).toBe(true);
      expect(() => retainedBackup(g.app.db, "other")).toThrow("forbidden");
      expect(retainedLink(g.app.db, OWNER, "session", pin.launch.session)).toBe(true);
      const db = g.app.db;
      expect(db.query("SELECT 1 FROM work_issuance WHERE entry LIKE 'task.%'").all()).toHaveLength(3);
      await g.app.writes.run(writer => {
        expect(() => writer.run("UPDATE work_issuance SET seal='changed'")).toThrow("conflict");
        expect(() => writer.run("INSERT OR REPLACE INTO work_issuance SELECT * FROM work_issuance")).toThrow("conflict");
      });
      placementGrant = further;
      const priorGrant = policies.get(id)!;
      policies.delete(id);
      await expect(coverage(g)).rejects.toThrow();
      policies.set(id, priorGrant);
      missing = true;
      await expect(coverage(g)).rejects.toThrow();
      missing = false;
      altered = true;
      await expect(coverage(g)).rejects.toThrow();
      altered = false;
      memberLost = true;
      await expect(coverage(g)).rejects.toThrow();
      memberLost = false;
      changedTask = true;
      await expect(coverage(g)).rejects.toThrow();
      changedTask = false;
      state.revokedRead = true;
      await expect(coverage(g)).rejects.toThrow();
      state.revokedRead = false;
      lost = true;
      await expect(coverage(g)).rejects.toThrow();
      lost = false;
      g.continuity.birth = "other";
      await expect(coverage(g)).rejects.toThrow();
      g.continuity.birth = "first-cut";
      await expect(g.registered!.resume(g.call.auth, selection(pin.launch.task), signal).pending()).rejects.toThrow();
      await expect(g.registered!.resume(f.call.auth, { ...selection(first.task), store: "other" }, signal).pending()).rejects.toThrow();
      expect(await history(g)).toEqual(page);
      placementGrant = successor;
      expect(await pending(g)).toEqual(head);
      for (const item of [original, successor]) {
        const key = digest(item.admission.locator);
        g.reply.after = () => { placements.delete(key); };
        await expect(flush(g, head)).rejects.toThrow();
        placements.set(key, item);
        g.reply.after = undefined;
        expect(g.state.changed).toBe(0);
        expect(await pending(g)).toEqual(head);
      }
      await drain(g, successor, earlier, visible[4].request, head);
      await drain(g, further, [launch, next.source, brief.source, extra.source], visible[7].request);
      expect(await pending(g)).toBeUndefined();
      expect(g.acknowledgements.filter(a => a.status === "duplicate")).toMatchObject(
        Array(3).fill({ deliveryDigest: digest(head) }));
      expect(g.app.db.query("SELECT recipient FROM delivery").all()).toEqual(Array(33).fill({ recipient: agent.id }));
      expect(model.requests).toHaveLength(6);
      expect(g.reads).toEqual([]);
      expect(g.tickets.size).toBe(0);
      expect(g.observations.size).toBe(0);
      expect(db.query("SELECT 1 FROM work_issuance WHERE entry LIKE 'event.%'").all()).toHaveLength(33);
      expect(db.query("SELECT 1 FROM work_issuance WHERE body LIKE '%\"args\"%' OR body LIKE '%\"grant\"%'").get()).toBeNull();
      await expect(g.registered!.withdraw(g.call.auth, { ...selection(first.task), session: "other" })).rejects.toThrow();
      await g.registered!.withdraw(g.call.auth, selection(first.task));
      await expect(coverage(g)).rejects.toThrow();
      expect(db.query("SELECT 1 FROM evidence_unplaced").get()).toBeNull();
      await g.app.writes.run(writer => {
        expect(() => writer.run("UPDATE work_issuance SET withdrawn=NULL WHERE entry='dispatch'")).toThrow("conflict");
        writer.run("SAVEPOINT broken");
        writer.run("DELETE FROM work_issuance WHERE entry='launch'");
        expect(() => retainedBackup(writer, OWNER)).toThrow("unavailable");
        writer.run("ROLLBACK TO broken");
        writer.run("DROP TRIGGER immutable_work_issuance");
        expect(() => retainedBackup(writer, OWNER)).toThrow("unavailable");
        writer.run("ROLLBACK TO broken");
        writer.run("RELEASE broken");
      });
      return;
    }
    expect(childRecord).toBe(true);
    placementGrant = structuredClone(state.placement!);
    const historyBefore = await coverage(f);
    const offers = historyBefore.items.filter(i => i.status === "offered");
    expect(offers.map(i => i.source)).toEqual([firstBrief.source, firstBrief.source, brief.source, extra.source]);
    expect(offers[0].request).not.toBe(offers[1].request);
    inputs.member = (p, id) => same(p, child) ? { recipient: id, agent, generation: scope.generation, grant: executor.grant }
      : roster(p, id);
    await expect(coverage(f)).rejects.toThrow();
    inputs.member = roster;
    f.target.executor = "another";
    await expect(coverage(f)).rejects.toThrow();
    f.target.executor = agent.id;
    const parentTicket = proof.sponsor!;
    proof.sponsor = { ...parentTicket, checkpoint: "another" };
    await expect(repeat()).rejects.toThrow();
    proof.sponsor = parentTicket;
    inputs.enrollment = () => ({ ...member, scope: { ...executor, grant: ref("rotated") } });
    await expect(repeat()).rejects.toThrow();
    inputs.enrollment = lookup;
    state.revoked = true;
    await expect(coverage(f)).rejects.toThrow();
    await expect(repeat()).rejects.toThrow();
    state.revoked = false;
    expect(own.record.proofs).toBeUndefined();
    expect(own.basis.sources).toEqual([firstBrief.source]);
    const visible = historyBefore.items.filter(item => item.status === "request-visible");
    expect(visible.map(item => item.source)).toEqual([firstBrief.source, firstBrief.source, brief.source, extra.source]);
    expect(visible[1].entry).toBe(visible[0].entry);
    expect(visible[2].entry).toBe(visible[3].entry);
    expect(visible[2].entry).not.toBe(visible[0].entry);
    // Steering follows the placed entry in this request.
    const messages = model.requests[3].messages.filter(m => m.role === "user");
    expect(messages.at(-1)?.content).toContain(change.text);
    const inbox = messages.at(-2)?.content;
    if (typeof inbox !== "string") throw Error("missing");
    for (const [i, body] of [brief, extra].entries()) {
      const { span } = visible[i + 2];
      expect(span?.digest).toBe(body.source.digest);
      expect(inbox.slice(span!.from, span!.to)).toBe(body.text);
    }
    await expect(f.lane.produce(producer, signal, s => f.outbox.pending(s, signal))).rejects.toThrow();
    expect(await f.lane.produce(producer, signal, () =>
      f.assignments.material(agent.id, [firstBrief.source, brief.source], facts.limits.inputBytes))).toBeUndefined();
    issue(f, undefined, null);
    await expect(inspectHead(f)).rejects.toThrow();
    await expect(flush(f, firstPacket)).rejects.toThrow();
    for (const status of ["offered", "admitted", "request-visible"]) {
      const packet = (await pending(f))!;
      expect(packet).toMatchObject({ task: take.generationTask, input: take.input,
        delivery: { source: firstBrief.source, request: offers[1].request, status } });
      expect(await flush(f, packet)).toBe(1);
    }
    const later = (await pending(f))!;
    expect(later).toMatchObject({ task: take.generationTask, input: take.input,
      delivery: { source: brief.source, request: offers[1].request, status: "offered" } });
    expect(later.task).not.toBe(firstPacket.task);
    expect(later.input).not.toBe(firstPacket.input);
    const incomplete = issue(f);
    incomplete.facts.enrollment!.record.proofs = [];
    await expect(inspectHead(f)).rejects.toThrow();
    state.missing = true;
    await expect(pending(f)).rejects.toThrow();
    await expect(flush(f, later)).rejects.toThrow();
    state.missing = false;
    const approved = state.placement!;
    placements.set(digest(take), { ...approved, proofs: [extra.source] });
    await expect(coverage(f)).rejects.toThrow();
    const substituted = structuredClone(approved);
    substituted.admission.locator.input = firstPacket.input;
    placements.set(digest(take), substituted);
    await expect(flush(f, later)).rejects.toThrow();
    placements.set(digest(take), approved);
    await expect(flush(f, { ...later, task: first.task })).rejects.toThrow();
    await expect(flush(f, { ...later, input: firstPacket.input })).rejects.toThrow();
    expect(await pending(f)).toEqual(later);
    f.state.lose = true;
    await expect(flush(f, later)).rejects.toThrow("lost");
    expect(f.acknowledgements.at(-1)).toMatchObject({ status: "recorded", deliveryDigest: digest(later) });
    hold.open();
    await talk;
    await expect(repeat()).rejects.toThrow();
    await f.close();
    const reopened = await fixture(b, "talk", true, model, true);
    expect(reopened.file).toBe(f.file);
    reopened.prepare(id, "read");
    Object.assign(reopened.target, f.target);
    reopened.original.grant = grant;
    Object.assign(reopened.facts, { basis });
    await reopened.lane.produce(producer, signal, async s => {
      const snapshot = await reopened.harness.work!.read(s, id);
      expect(snapshot).toMatchObject({ items: [{ state: "completed", current }] });
      expect(reopened.mounted.bridge().status(placed)?.state).toBe("completed");
      expect(reopened.mounted.bridge().watermark()).toEqual({ through: done.items.at(-1)!.seq, high: done.items.at(-1)!.seq });
    });
    reopened.prepare(id, "events");
    const replay = await reopened.lane.produce(producer, signal, s => reopened.harness.work!.events(s, id, "0", { signal }));
    expect(replay.items).toEqual(done.items);
    reopened.enroll(initial, queued, placement);
    expect((await reopened.assignments.producer(initial, s => reopened.port.record(s, queued))).status).toBe("duplicate");
    expect(reopened.state.changed).toBe(0);
    attach(reopened);
    reopened.owned.push({ kind: "generation", task: take.generationTask!, conversation });
    reopened.tickets.set(digest(ticket.facts.producer), structuredClone(ticket));
    reopened.inputs.scheduled = locator => same(take, locator) ? ticket.facts.producer : undefined;
    await expect(coverage(reopened)).rejects.toThrow();
    reopened.owned.push(proof.reporter);
    expect((await coverage(reopened)).items).toEqual(historyBefore.items);
    reopened.inputs.enrollment = () => undefined;
    await expect(pending(reopened)).rejects.toThrow();
    reopened.inputs.enrollment = lookup;
    expect(await pending(reopened)).toEqual(later);
    reopened.reply.after = () => { state.missing = true; };
    await expect(flush(reopened, later)).rejects.toThrow();
    state.missing = false;
    reopened.reply.after = () => { state.revoked = true; };
    await expect(flush(reopened, later)).rejects.toThrow();
    state.revoked = false;
    reopened.reply.after = undefined;
    expect(await pending(reopened)).toEqual(later);
    expect(await flush(reopened, later)).toBe(1);
    expect(reopened.acknowledgements).toMatchObject(Array(3).fill({ status: "duplicate", deliveryDigest: digest(later) }));
    expect(reopened.state.changed).toBe(0);
    for (const source of [brief.source, extra.source]) {
      for (const status of source === brief.source ? ["admitted", "request-visible"] : ["offered", "admitted", "request-visible"]) {
        const packet = (await pending(reopened))!;
        expect(packet).toMatchObject({ task: later.task, input: later.input,
          delivery: { request: later.delivery.request, source, status } });
        expect(packet.event.audience).toEqual([agent.id]);
        expect(await flush(reopened, packet)).toBe(1);
      }
    }
    expect(await pending(reopened)).toBeUndefined();
    expect(reopened.app.db.query("SELECT recipient FROM delivery").all()).toEqual(Array(12).fill({ recipient: agent.id }));
    expect(reopened.app.db.query("SELECT 1 FROM evidence_unplaced").get()).toBeNull();
    expect(model.requests).toHaveLength(4);
  } finally {
    hold.open();
    await talk;
  }
}

test("the registered agent keeps the same private packet across a lost acknowledgement and reopen", async () => {
  const b = await bed();
  const model = scriptedModel([{ pieces: [{ text: "2" }] }], { contextWindow: 128_000, maxTokens: 4000 });
  const f = await fixture(b, "talk", true, model);
  const agent = { id: "assistant-1", definition: "assistant" };
  const input = "7";
  const scope = { ...f.scope, grant: ref("own") };
  const identity = { ...producer, checkpoint: "original" };
  const source = ref("parcel", createHash("sha256").update(input).digest("hex"));
  const basis = { ...f.facts.basis, sources: [source] };
  const inputDigest = digest([scope.session, identity.run, agent.definition, input, null]);
  const enrollment: Admission["enrollment"] = { request: { scope, root: scope.session, store: identity.store, writer: queue.writer,
    agent, run: identity.run, inputDigest }, submission: identity.submission, checkpoint: identity.checkpoint,
    origin: f.work, basis, record: { session: scope.session, role: "lead", parts: [], withdrawn: [] } };
  const facts: Admission = { ...f.facts, producer: identity, checkpoint: identity.checkpoint, actor: agent.id, agent,
    recipient: agent.id, scope, basis, enrollment, use: { kind: "evidence", action: "record", target: {
      ...ref(scope.session, inputDigest), kind: "talk", rev: identity.run } } };
  function attach(g: typeof f) {
    Object.assign(g.facts.limits, { scan: 256, bytes: 65536, documentBytes: 65536, nodes: 1000, depth: 30 });
    g.inputs.member = (p, id) => same(p, identity) && id === agent.id && !g.state.hidden ?
      { recipient: id, agent, generation: scope.generation, grant: scope.grant } : undefined;
  }
  attach(f);
  f.tickets.set(digest(identity), { facts, record: f.original });
  await f.lane.produce(identity, signal, async (_, { evidence }) => f.app.writes.run(db => {
    evidence.append(db, { type: "input", origin: source.id, author: agent.id, fields: [], basis: f.facts.basis, producer: f.work,
      audience: [agent.id], material: { source, unit: "utf16", size: 1, mode: "reference" } }, null);
  }));
  await f.lane.produce(identity, signal, async () => f.harness.talk!({ user: OWNER, chat: scope.chat, session: scope.session },
    agent.definition, input, { progress() {}, content() {}, finish() {}, error(e) { throw Error(e.code); } }));
  expect(model.requests).toHaveLength(1);
  const generation = f.lead.current!;
  // The disposable issuer pins the first input of the empty scripted seat
  // independently of pending(). A changed allocation must fail closed.
  const lead = { conversation: generation.conversation, task: generation.task, input: 20 };
  function issue(g: typeof f, packet?: DeliveryPacket) {
    const event = packet?.event;
    const use: Admission["use"] = event ? { kind: "evidence", action: "publish", target: {
      space: scope.path.space, kind: "delivery", id: event.id, rev: event.rev, digest: digest(event), part: digest(packet) } }
      : { kind: "evidence", action: "coverage", target: { space: scope.path.space, kind: "coverage", id: agent.id,
        rev: scope.generation, digest: digest(["coverage", agent.id, [f.work, agent.id, null]]) } };
    const deliveryProof = { admission: null, lead, packet };
    const record: WorkRecord = { ...g.original, actor: agent.id, agent, producer: identity, enrollment, deliveryProof,
      binding: { ...g.binding, scope, reader: agent.id }, use, deliveryStore: identity.store,
      queue: { ...queue, task: generation }, caller: { node: agent.id }, grant: null, permit: null,
      publication: packet ? { event: packet.event, delivery: packet.delivery } : null };
    const ticket = structuredClone({ facts: { ...facts, use, deliveryProof, eventDigest: event && digest(event) }, record });
    g.tickets.set(digest(identity), ticket);
    return ticket;
  }
  const pending = (g: typeof f) => g.lane.produce(identity, signal, s => g.outbox.pending(s, signal));
  const flush = (g: typeof f) => g.lane.produce(identity, signal, s => g.outbox.flush(s, signal));
  issue(f);
  const packet = await pending(f);
  if (!packet) throw Error("missing");
  expect(packet.event.audience).toEqual([agent.id]);
  expect(packet.delivery.status).toBe("offered");
  expect(packet.delivery.source).toEqual(source);
  function observe(g: typeof f) {
    const { event, delivery } = packet!;
    g.observations.set(digest(delivery), delivery);
    g.deliveries.set(digest([event.sourceStore, event.seq, event.id]), packet!);
  }
  for (const changed of [
    { ...packet, input: packet.input + 1 }, { ...packet, task: packet.task + 1 },
    { ...packet, delivery: { ...packet.delivery, recipient: scope.principal } },
    { ...packet, event: { ...packet.event, audience: [agent.id, scope.principal] } },
    { ...packet, event: { ...packet.event, generation: "later" } },
  ]) {
    issue(f, changed);
    await expect(flush(f)).rejects.toThrow();
  }
  issue(f, packet);
  await expect(flush(f)).rejects.toThrow();
  observe(f);
  const wrong = issue(f, packet);
  wrong.facts.use.target.part = digest(packet.event);
  await expect(flush(f)).rejects.toThrow();
  issue(f, packet);
  f.state.hidden = true;
  await expect(flush(f)).rejects.toThrow();
  f.state.hidden = false;
  f.state.writer = "other";
  await expect(flush(f)).rejects.toThrow();
  f.state.writer = queue.writer;
  f.state.fail = true;
  await expect(flush(f)).rejects.toThrow("interrupted");
  f.state.fail = false;
  expect(f.app.db.query("SELECT 1 FROM work_link").get()).toBeNull();
  expect(f.app.db.query("SELECT 1 FROM delivery").get()).toBeNull();
  expect(f.app.db.query("SELECT 1 FROM event_inbox").get()).toBeNull();
  issue(f);
  expect(await pending(f)).toEqual(packet);
  issue(f, packet);
  f.state.lose = true;
  await expect(flush(f)).rejects.toThrow("lost");
  expect(f.acknowledgements).toMatchObject([{ status: "recorded", deliveryDigest: digest(packet) }]);
  await f.close();
  const reopened = await fixture(b, "talk", true, model);
  attach(reopened);
  reopened.lead.current = generation;
  issue(reopened);
  expect(await pending(reopened)).toEqual(packet);
  observe(reopened);
  issue(reopened, packet);
  reopened.observations.clear();
  await expect(flush(reopened)).rejects.toThrow();
  observe(reopened);
  reopened.state.revokeOnAck = true;
  await expect(flush(reopened)).rejects.toThrow();
  reopened.state.hidden = reopened.state.revokeOnAck = false;
  issue(reopened);
  expect(await pending(reopened)).toEqual(packet);
  issue(reopened, packet);
  expect(await flush(reopened)).toBe(1);
  expect(reopened.acknowledgements).toMatchObject([
    { status: "duplicate", deliveryDigest: digest(packet) }, { status: "duplicate", deliveryDigest: digest(packet) },
  ]);
  expect(reopened.state.changed).toBe(0);
  expect(reopened.app.db.query("SELECT reader,position FROM work_link").all()).toEqual([{ reader: agent.id, position: packet.event.seq }]);
  expect(reopened.app.db.query("SELECT recipient FROM delivery").all()).toEqual([{ recipient: agent.id }]);
  expect(reopened.app.db.query("SELECT 1 FROM evidence_unplaced").get()).toBeNull();
  issue(reopened);
  await expect(pending(reopened)).rejects.toThrow("unknown");
  reopened.original.deliveryStore = producer.store;
  const { event } = packet;
  const read = () => reopened.lane.produce(producer, signal, async () =>
    reopened.mounted.dependencies().work.producer(reopened.app.db, event.sourceStore, event.seq, event));
  reopened.agentRead(agent, scope.grant);
  reopened.inputs.member = (_, id) => id === agent.id ? { recipient: id, agent, generation: scope.generation, grant: scope.grant } : undefined;
  expect(await read()).toEqual({ event, delivery: packet.delivery });
  reopened.agentRead(agent, account.grant);
  expect(await read()).toBeNull();
  reopened.agentRead(reader);
  expect(await read()).toBeNull();
  expect(model.requests).toHaveLength(1);
});
