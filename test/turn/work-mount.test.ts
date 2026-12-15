// §5.delegation. Exercise the lane, tokens, store, writer, evidence inbox and
// effect journal. The independent queue and unregistered WorkApi are fixtures.
import { AsyncLocalStorage } from "node:async_hooks";
import { join } from "node:path";
import { afterEach, expect, test } from "bun:test";
import { createHarness } from "rp-harness";
import { createFolderHost } from "rp-harness/hosts/folder";
import type {
  Delivery, Environment, Ref, TrustedRunScope, WorkApi, WorkEvent, WorkLimits, WorkRef,
} from "rp-harness/contract";
import { RouteTable } from "../../src/app";
import { STORE_MIGRATIONS } from "../../src/store/schema";
import { HARNESS_MIGRATIONS } from "../../src/turn/tables";
import { mountAuthority } from "../../src/turn/authority";
import type { Admission, AuthoritySource, LaneAuthority, Producer, Writer } from "../../src/turn/authority";
import { EVIDENCE_STEP } from "../../src/turn/evidence-tables";
import { digest, same } from "../../src/turn/evidence/scope";
import { kvStore } from "../../src/turn/kv";
import { WORK_STEP } from "../../src/turn/work-tables";
import { mountWork, type WorkBinding, type WorkCurrent, type WorkMount, type WorkOutcome,
  type WorkPermit, type WorkRecord, type WorkTarget } from "../../src/turn/work";
import { makeBed, OWNER, type Bed } from "../app/helpers";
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
const account = { user: OWNER, host: "rpe", principal: "holder", generation: "season", grant: ref("grant") };
const producer: Producer = { store: "pier", checkpoint: "check", attempt: "first", run: "run", submission: "letter" };
const origin: WorkRef = { assignment: "route", attempt: "first", run: producer.run };
const task = { kind: "reporter" as const, conversation: 2, task: 7 };
const queue = { task, writer: "local", generation: "season" };
const press = { op: "stop", action: "cancel" as const, revision: "v1", generation: account.generation };
const assignment = "shipment";
const denied = async (): Promise<never> => { throw Error("unexpected"); };
const signal = new AbortController().signal;

async function fixture(b: Bed, kind: "talk" | "turn" | "job" = "talk") {
  const app = await b.open({ config: { lumiverse: { user: OWNER, url: null } }, areas: [{ name: "work", tables: [
    { area: "store", migrations: STORE_MIGRATIONS },
    { area: "harness", migrations: [...HARNESS_MIGRATIONS.filter(m => m.version < 35), EVIDENCE_STEP, WORK_STEP] },
  ] }] });
  const folder = await createFolderHost({ dir: join(b.root, "ports"), user: OWNER });
  const env: Environment = { ...folder, id: "rpe", store: kvStore(app.db, app.writes),
    trace: { ...folder.trace, record() {}, stream() {} } };
  const { store, revision } = testStore({ db: app.db });
  const owner = store.user(OWNER);
  const installed = mountAuthority(app, store, env.clock, env);
  const authority = installed.lane;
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
      owner.tieTurn(turn, { message: "arrival", hash: "first" });
      return { ...account, session, chat, turn, path: { ...base, turn } };
    }
    const session = kind === "job" ? "job-thread" : "talk-thread";
    if (kind === "talk") db.run("INSERT OR IGNORE INTO talk VALUES(?,?,NULL,1)", [OWNER, session]);
    return { ...account, session, chat: undefined, path: base };
  });
  const work: WorkRef = { ...origin, session: scope.session, ...(kind === "job" ? { job: "cargo" } : {}),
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
  const original: WorkRecord = structuredClone({ producer, queue, binding, root: facts.root, actor: facts.actor,
    use: facts.use, grant: null, permit: null, publication: null });
  const target: WorkTarget = { assignment, revision: "v1", current: null, parent: work,
    executor: null, custodian: account.principal, custody: ref("holder") };
  const memo: { memo: ReturnType<WorkMount["memo"]> } = { memo: undefined };
  const state = { ...memo, barred: true, hidden: false, revoked: false, changed: 0, writer: queue.writer, held: false,
    interrupted: false, sent: 0, lose: false, wait: false, fail: false, lost: new AbortController(),
  };
  const writer: Writer = {
    current: () => ({ user: OWNER, session: scope.session, chat: scope.chat,
      writer: state.writer, generation: queue.generation, store: producer.store }),
    check: key => !same(task, key) ? "unknown" : state.held ? "held" : "owned",
    interrupted: () => state.interrupted,
  };
  const source: AuthoritySource = {
    cursorKey: new Uint8Array(32).fill(4), store: () => producer.store, catalog: () => undefined,
    seat: () => writer,
    inventory: () => ({ scope: account, barred: state.barred, state: "ready" }),
    async *pending() { yield []; }, recover: denied,
    async hold(locator) {
      if (locator.kind !== "producer" || !same(locator.producer, producer)) return;
      return {
        current: () => state.revoked ? undefined : facts,
        visible: (_, s, recipient, r) => s.user === OWNER && r.space === base.space && recipient === account.principal,
        external: (_, r) => r.id === "expired" ? "changed" : "current", destination: () => undefined,
        attest: (_, input) => "origin" in input && input.origin === "parcel",
        observed: (_, observation) => same(observation, original.publication?.delivery), intake: () => undefined,
        release() {},
      };
    },
  };
  // This pin passes acquire instead of current. Forward the actual services
  // and the exact lease from produce, for the duration of that callback only.
  const local = new AsyncLocalStorage<NonNullable<ReturnType<WorkCurrent>>>();
  const lane: LaneAuthority = {
    ...authority,
    produce: (p, signal, call) => authority.produce(p, signal, async (scope, services) => {
      const lease = await env.authority!.acquire();
      if (!lease) throw Error("expired");
      try {
        return await local.run({ ...services, facts: structuredClone(facts), current: lease.current },
          () => call(scope, services));
      } finally { lease.release(); }
    }),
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
    lane: () => lane, harness: () => ({ work: api }), limits: () => facts.limits, cursorKey: source.cursorKey,
    inventory: source.inventory,
    seat: () => writer, page: a => a.credential?.hash === auth.credential?.hash ? producer : undefined,
    record: () => ({ record: original, lost: state.lost.signal }),
    target: () => ({ target, queue }), result: () => undefined,
    member: (_, id) => id === "carrier" ? { recipient: id, generation: "current", grant: ref("member") } : undefined,
    disclosure: (_, __, hash) => state.hidden ? undefined : ref("view", hash),
    memo: () => state.memo,
    changed(db) {
      expect(db.inTransaction).toBe(true);
      if (state.fail) throw Error("interrupted");
      state.changed++;
    },
  };
  const mounted = mountWork(app, inputs);
  const port = mounted.work(() => local.getStore());
  env.work = port;
  const harness = createHarness(env);
  async function close() {
    closes.delete(close);
    installed.close();
    await harness.close();
    await folder.close();
    await app.close();
  }
  closes.add(close);
  await authority.activate(source);
  state.barred = false;
  new RouteTable().add("turn", mounted.routes);
  const query = { space: base.space, owner: account.principal, session: scope.session, chat: scope.chat };
  const call = { auth, user: OWNER, query, params: { assignment }, signal };
  const inspect = () => mounted.routes[1].handle({ ...call, body: undefined });
  const cancel = () => mounted.routes[5].handle({ ...call, body: press });
  function command() {
    const permit: WorkPermit = { op: press.op, binding, parent: work, basis: facts.basis, order: { action: "cancel", target: "assignment" },
      observed: { ...press, assignment }, authority: { kind: "owner", intent: ref("mandate") } };
    facts.commandDigest = digest(permit);
    facts = { ...facts, use: { kind: "work", action: "cancel", target: { ...ref(assignment, facts.commandDigest), rev: press.revision } } };
    original.use = structuredClone(facts.use);
    original.permit = structuredClone(permit);
  }
  function record() {
    const event: WorkEvent = { id: "arrived", rev: "v1", at: 5, seq: "1", generation: scope.generation, sourceStore: producer.store,
      kind: "interrupted", work, scope: scope.path, audience: [account.principal] };
    const delivery: Delivery = { source: ref("parcel"), size: 1, unit: "utf16", mode: "required", id: "placed", form: "whole",
      recipient: account.principal, conversation: scope.session, request: producer.submission, status: "admitted", offeredSeq: "1", placedSeq: "2" };
    facts.eventDigest = digest(event);
    facts = { ...facts, use: { kind: "evidence", action: "record", target: { ...ref(event.id, facts.eventDigest), rev: event.rev } } };
    original.use = structuredClone(facts.use);
    original.publication = structuredClone({ event, delivery });
    return { event, delivery };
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
  return { app, close, state, get facts() { return facts; }, original, call, target, binding, mounted, lane, scope, entered, release, port,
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

test("an authenticated event, its delivery and its work link commit once and survive an interrupted writer", async () => {
  const b = await bed();
  const f = await fixture(b);
  const { event, delivery } = f.record();
  await expect(f.port.record(f.scope, event)).rejects.toThrow();
  await f.lane.produce(producer, signal, async (scope, { evidence, effects }) => {
    expect(effects.receipt("absent", 0)).toBeUndefined();
    const { size, mode, unit, source } = delivery;
    await f.app.writes.run(db => evidence.append(db, {
      type: "input", origin: "parcel", author: "carrier", fields: [], basis: f.facts.basis,
      producer: f.work, audience: event.audience, material: { size, mode, unit, source },
    }, null));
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
    expect(next.app.db.query("SELECT count(*) AS n FROM delivery").get()).toEqual({ n: 1 });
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
