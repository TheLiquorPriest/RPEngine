// §5.revisions and §5.recovery. The existing app fixture mounts the actual
// lane without listening. Only the external writer and private peer are scripted.
import { afterEach, expect, test } from "bun:test";
import type {
  AuthorityLease, ContractFences, Control, FenceDecision, OwnerCommand, Ref, TrustedRunScope, WorkEvent,
} from "rp-harness/contract";
import { compose } from "../../src/app/compose";
import type { Admission, AuthoritySource, Producer, ReadTarget } from "../../src/turn/authority";
import { observer } from "../../src/turn/authority/recovery";
import { EVIDENCE_STEP } from "../../src/turn/evidence-tables";
import { digest } from "../../src/turn/evidence/scope";
import { makeBed, OWNER, type Bed } from "../app/helpers";

const beds: Bed[] = [];
afterEach(async () => { for (const b of beds.splice(0)) await b.remove(); });
const path = { space: "bay", branch: "south", epoch: "tide", attempt: "one" };
const ref = (id: string): Ref => ({ space: path.space, kind: "record", id, digest: digest(id), rev: "1" });
const account = { user: OWNER, host: "rpe", principal: "reader", generation: "season", grant: ref("grant") };
const signal = new AbortController().signal;
const work = { assignment: "voyage", attempt: "one", run: "run" };
const producer: Producer = { store: "dock", checkpoint: "entry", submission: "ticket", attempt: "one", run: "run" };
const target: ReadTarget = { kind: "talk", operation: "talk-page", id: "thread", session: "thread", chat: "ship", depth: "summary" };

function facts(chat: string | undefined = "ship", session = "thread"): Admission {
  const scope: TrustedRunScope = { ...account, path, chat, session };
  const kind = "talk-page";
  return {
    scope, root: session, store: "dock", actor: account.principal, recipient: account.principal,
    basis: { scope: path, sources: [], reads: [], contracts: [] }, checkpoint: "entry", origin: work, run: work.run,
    registry: { rev: "list", actions: ["post"], roles: [], predicates: ["beatCount"] },
    limits: { rows: 50, bytes: 16000, scan: 12, preview: 64, chunk: 100, nodes: 20, depth: 3, documentBytes: 16000,
      pieces: 8, observers: 3, graph: 12, inputBytes: 4096, minCheckMs: 5, maxCheckMs: 10, retryMs: 20 },
    use: { kind: "summary", target: { space: path.space, kind, id: session, rev: account.generation,
      digest: digest([kind, session, account.generation, null, null]) } },
  };
}

async function mounted(bed: Bed, admitted: Admission, peer?: ContractFences) {
  const composition = compose({ resumeOnStart: false, fetch: async () => { throw Error("offline"); } });
  const app = await bed.open({ areas: composition.areas, config: { lumiverse: { url: null, user: OWNER } } });
  const turns = composition.turns()!;
  await app.writes.run(db => {
    if (!db.query("SELECT 1 FROM sqlite_master WHERE name='effect_open'").get()) db.exec(EVIDENCE_STEP.sql);
    const store = turns.store.user(OWNER);
    if (!store.chat("ship")) store.createChat({ id: "ship" });
  });
  const { authority, env } = turns;
  const token = await app.auth.mintSession("web shell");
  const auth = app.auth.answer("page", token.token, "tcp")!;
  const state = { admitted, second: facts("ship", "second"), barred: true, revoked: false, batches: 0, destination: ref("port"),
    catalog: { scope: { ...account, path, chat: undefined, session: "catalog" }, root: "catalog", store: "aggregate" } };
  const source: AuthoritySource = {
    cursorKey: new Uint8Array(32).fill(5),
    catalog: () => state.catalog,
    store: owner => owner.session === "catalog" ? "aggregate" : "dock",
    async hold(locator) {
      return {
        current: () => state.revoked && locator.kind !== "recover" ? undefined
          : locator.kind === "page" && locator.target.id === "second" ? state.second : state.admitted,
        visible: (_, s, recipient, r) => s.user === OWNER && recipient === account.principal && r.space === path.space,
        external: (_, r) => r.id === "lost" ? "unknown" : "current",
        destination: () => state.destination, attest: () => false, observed: () => false,
        intake(db, event) { db.run("INSERT INTO kv VALUES(?,?,?)", [OWNER, event.id, event.seq]); },
        release() {},
      };
    },
    inventory: () => ({ scope: account, barred: state.barred, state: "ready" }),
    async *pending() { yield []; state.batches++; },
    async recover() { throw Error("unexpected"); },
  };
  env.contracts!.connect(peer ?? {
    async prepare() { throw Error("unexpected"); },
    async decision() { return undefined; },
    async finish() { throw Error("unexpected"); },
  });
  return { app, authority, env, auth, state, source, port: env.authority! };
}

async function bed() {
  const b = await makeBed();
  beds.push(b);
  return b;
}

test("the mounted lane isolates concurrent presses, rejects cross-chat scopes and expires escaped operations", async () => {
  const { authority, port, auth, env, state, source, app } = await mounted(await bed(), facts());
  const ok = async () => true;
  expect(await port.acquire()).toBeUndefined();
  await expect(authority.read(auth, target, signal, ok)).rejects.toThrow("unavailable");
  await authority.activate(source);
  expect(state.batches).toBe(1);
  expect(port.inventory(account)).toBe("ready");
  state.barred = false;
  expect(port.inventory(account)).toBe("unresolved");
  for (const bad of [{ chat: "pier" }, { chat: null }, { session: "other" }, { generation: "another" }]) {
    await expect(authority.read(auth, { ...target, ...bad }, signal, ok)).rejects.toThrow();
  }
  await expect(authority.read({ ...auth, credential: null }, target, signal, ok)).rejects.toThrow();
  await expect(authority.read({ ...auth, user: "foreign" }, target, signal, ok)).rejects.toThrow();
  const gate = Promise.withResolvers<void>();
  let escaped: Promise<AuthorityLease | undefined> | undefined;
  const leases = await Promise.all(["thread", "second"].map(id =>
    authority.read(auth, { ...target, id, session: id }, signal, async scope => {
      const lease = (await port.acquire())!;
      await Promise.resolve();
      expect(scope.session).toBe(id);
      expect(lease.scope).toEqual(scope);
      expect(JSON.stringify(scope)).not.toContain(auth.credential!.hash);
      expect(lease.current()).toBe(true);
      expect((await env.evidence!.validate(scope, lease.basis)).status).toBe("current");
      await expect(env.evidence!.validate({ ...scope, chat: "pier" }, lease.basis)).rejects.toThrow();
      const other = (await port.acquire())!;
      other.use.kind = "detail";
      expect(other.current()).toBe(false);
      expect(lease.current()).toBe(true);
      if (id === "thread") escaped = gate.promise.then(() => port.acquire());
      return lease;
    })));
  gate.resolve();
  expect(await escaped).toBeUndefined();
  expect(leases.every(l => !l.current())).toBe(true);
  await expect(authority.read(auth, target, signal, async () => {
    const lease = (await port.acquire())!;
    await app.auth.endSession(auth.credential!.hash);
    expect(lease.current()).toBe(false);
  })).rejects.toThrow("stale");
});

test("chatless heads use the catalog root and owner authorization compares the whole original press twice", async () => {
  const a: Admission = {
    ...facts(), scope: { ...account, path, chat: undefined, session: "catalog" },
    root: "catalog", store: "aggregate", run: undefined, origin: { root: ref("catalog") },
    use: { kind: "summary", target: { space: path.space, kind: "talk-heads", id: path.branch, rev: path.epoch,
      digest: digest(["talk-heads", path.branch, path.epoch, null, null]) } },
  };
  const { auth, authority, env, state, source } = await mounted(await bed(), a);
  await authority.activate(source);
  const heads: ReadTarget = { chat: null, kind: "talks", operation: "talk-heads", id: OWNER, depth: "summary" };
  state.barred = false;
  await authority.read(auth, heads, signal, async scope => {
    expect(Object.hasOwn(scope, "chat")).toBe(true);
    expect(scope.session).toBe("catalog");
  });
  await expect(authority.read(auth, { ...heads, session: "thread" }, signal, async () => true)).rejects.toThrow();
  const control: Control = { op: "press", expectedRev: "1", epoch: path.epoch, run: "run", attempt: "one" };
  const variant: OwnerCommand = { kind: "say", run: "run", text: "Harbor" };
  const b: Admission = { ...facts(), use: { kind: "command", op: control.op, action: variant.kind,
    target: { ...ref("run"), kind: "run" } } };
  state.admitted = b;
  const dest = { ...target, kind: "run", id: "run", run: "run", generation: account.generation, rev: "1" };
  const intent = { space: path.space, kind: "command", id: control.op, rev: "1", digest: digest([b.scope, control, variant]) };
  b.commandDigest = digest({ scope: { ...b.scope, intent }, control, variant });
  await expect(authority.command(auth, dest, control, { ...variant, text: "Elsewhere" }, signal, async () => true)).rejects.toThrow();
  await expect(authority.command(auth, dest, { ...control, expectedRev: "2" }, variant, signal, async () => true)).rejects.toThrow();
  await authority.command(auth, dest, control, variant, signal, async scope => {
    const candidate = { scope, control, variant, argsDigest: digest({ scope, control, variant }) };
    const owner = env.owner!;
    expect(await owner.authorize(candidate, "effect")).toBe(false);
    expect(await owner.authorize(candidate, "admission")).toBe(true);
    expect(await owner.authorize({ ...candidate, variant: { ...variant, text: "Other" } }, "effect")).toBe(false);
    expect(await owner.authorize(candidate, "effect")).toBe(true);
    state.revoked = true;
    expect(await owner.authorize(candidate, "effect")).toBe(false);
  });
});

function effect(local: boolean) {
  const a = facts();
  const intent = { op: "post", index: 0, actor: account.principal, origin: work, basis: a.basis,
    kind: "post", argsDigest: digest(["dock"]), target: "port" };
  const action = "post";
  const policy = ref("policy");
  const empty = ref("empty");
  const admission: Admission = {
    ...a, producer, beats: null, use: { kind: "effect", intent, action, bindingRev: "original", local },
    binding: {
      request: { intent, action, mode: local ? "peer" : "paired" }, policy, empty,
      approval: { bindingRev: "original", pinned: [policy, empty], checks: [], resources: ["harbor"] },
    },
  };
  return { admission, intent, action };
}

test("a lost peer acknowledgement is discoverable after reopen without a new grant or a repeated writer", async () => {
  const b = await bed();
  const { admission, intent, action } = effect(true);
  let decision: FenceDecision | undefined;
  let attempts = 0;
  const peer: ContractFences = {
    async prepare() { attempts++; throw Error("replay"); },
    async decision() { return decision; },
    async finish() { throw Error("unexpected"); },
  };
  const first = await mounted(b, admission, peer);
  await first.authority.activate(first.source);
  first.state.barred = false;
  await expect(first.authority.produce({ ...producer, submission: "other" }, signal, async () => true)).rejects.toThrow();
  await first.authority.produce(producer, signal, async scope => {
    const port = first.env.contracts!;
    await expect(port.prepare(scope, intent, action, { bindingRev: "new" })).rejects.toThrow();
    await expect(port.prepare(scope, { ...intent, actor: "other" }, action, { bindingRev: "original" })).rejects.toThrow();
    const result = await port.prepare(scope, intent, action, { bindingRev: "original" });
    if (!result.prepared) throw Error("missing reservation");
    const lease = (await first.port.acquire())!;
    expect(result.fence.pinned).toEqual([]);
    expect(lease.held(result.fence)).toBe(true);
    expect(lease.held({ ...result.fence, index: 1 })).toBe(false);
    await expect(port.decision(scope, intent.op, 1)).rejects.toThrow();
    decision = { state: "unresolved", fence: result.fence.id };
    first.state.revoked = true;
    expect(lease.held(result.fence)).toBe(false);
  });
  first.state.barred = true;
  expect(first.port.inventory(account)).toBe("unresolved");
  await first.app.close();
  expect(first.port.inventory(account)).toBe("closed");

  const next = await mounted(b, { ...admission, use: { kind: "recover", op: intent.op, index: intent.index } }, peer);
  next.state.revoked = true;
  await expect(next.authority.activate(next.source)).rejects.toThrow("unresolved");
  expect(next.app.db.query("SELECT 1 FROM effect_pin LIMIT 1").get()).toBeTruthy();
  await expect(next.authority.read(next.auth, target, signal, async () => true)).rejects.toThrow();
  decision = { state: "committed", fence: digest([admission.scope, intent, action, "original"]),
    receipt: { state: "committed", op: intent.op, index: intent.index, attempt: work.attempt,
      prior: [], changes: [ref("port")], resultRefs: [], seq: "4" } };
  next.state.destination = ref("wrong");
  await expect(next.authority.activate()).rejects.toThrow();
  next.state.destination = ref("port");
  await next.authority.activate();
  expect(next.port.inventory(account)).toBe("ready");
  expect(attempts).toBe(0);
  expect(next.app.db.query("SELECT 1 FROM effect_pin LIMIT 1").get()).toBeNull();
  next.state.barred = false;
  await expect(next.authority.produce(producer, signal, async () => true)).rejects.toThrow();
});

test("the Engine writer authenticates private prepare and confirms only the actual committed result", async () => {
  const { admission, intent, action } = effect(false);
  let decision: FenceDecision | undefined;
  let writes = 0;
  const { authority, source, state, port } = await mounted(await bed(), admission, {
    async prepare(scope, original, id, proof) {
      expect(proof).toEqual({ bindingRev: "original" });
      const fence = { id: digest([scope, original, id, proof.bindingRev]), op: original.op, index: original.index,
        scope: scope.path, action: id, bindingRev: proof.bindingRev, basis: original.basis, grant: scope.grant, pinned: [] };
      decision = { state: "unresolved", fence: fence.id };
      return { prepared: true, fence, checks: [] };
    },
    async decision() { return decision; },
    async finish(_, __, ___, answer) { return decision = answer; },
  });
  await authority.activate(source);
  state.barred = false;
  await authority.produce(producer, signal, async (_, { effects }) => {
    const lease = (await port.acquire())!;
    const command = { intent, action, args: ["dock"], mode: "paired" } satisfies Parameters<typeof effects.reserveIntent>[0];
    expect((await effects.reserveIntent(command)).reserved).toBe(true);
    const outcome = await effects.commitEffect(command, db => {
      writes++;
      db.run("INSERT INTO kv VALUES(?,?,?)", [OWNER, "docked", "yes"]);
      return { state: "committed", changes: [ref("port")], prior: [], resultRefs: [], original: null, result: true };
    });
    expect(lease.confirmed(intent, outcome.receipt)).toBe(true);
    expect(lease.confirmed(intent, { ...outcome.receipt, seq: "123" })).toBe(false);
    expect((await effects.reserveIntent(command)).reserved).toBe(false);
    expect(writes).toBe(1);
  });
});

test("a producer can publish only the observed event and a current ordered selection", async () => {
  const event: WorkEvent = { id: "arrival", sourceStore: producer.store, generation: account.generation, seq: "1",
    scope: path, work, kind: "progress", at: 50, audience: [account.principal], rev: "1" };
  const a: Admission = { ...facts(), producer, eventDigest: digest(event),
    use: { kind: "evidence", action: "publish", target: ref(event.id) } };
  const { env, app, authority, state, source, port } = await mounted(await bed(), a);
  await authority.activate(source);
  state.barred = false;
  await authority.produce(producer, signal, async scope => {
    expect(authority.beatCount(scope, work)).toBeUndefined();
    const trace = { scope, run: work.run, generation: scope.generation, path };
    expect(authority.trace(trace)).toBe(true);
    expect(authority.trace({ ...trace, agent: "unknown" })).toBe(false);
    await expect(env.evidence!.publish(scope, { ...event, sourceStore: "other" })).rejects.toThrow();
    await expect(env.evidence!.publish(scope, { ...event, at: 51 })).rejects.toThrow();
    expect((await env.evidence!.publish(scope, event)).status).toBe("recorded");
    expect((await env.evidence!.publish(scope, event)).status).toBe("duplicate");
    expect(app.db.query("SELECT value FROM kv WHERE user=? AND key=?").get(OWNER, event.id)).toEqual({ value: "1" });
  });
  const keys = ["b01", "b02"];
  const artifact = ref("plan");
  const parts = keys.map(part => ({ ...artifact, part, kind: "part", rev: digest(part), digest: digest(part) }));
  const chosen = { work, bindingRev: "v", use: "u", artifact, parts };
  const checkpoint = digest([path, work, "v", "beatCount", "u", artifact, keys]);
  const p = { ...producer, checkpoint };
  state.admitted = { ...a, checkpoint, producer: p, beats: { chosen, window: structuredClone(chosen) } };
  await authority.produce(p, signal, async scope => {
    const lease = (await port.acquire())!;
    expect(authority.beatCount(scope, work)?.value).toBe(2);
    expect(authority.beatCount(scope, { ...work, attempt: "two" })).toBeUndefined();
    state.admitted.beats!.window!.parts.reverse();
    expect(lease.current()).toBe(false);
    expect(authority.beatCount(scope, work)).toBeUndefined();
  });
  await expect(authority.produce(p, signal, async () => true)).rejects.toThrow();
});

test("a writer replacement cannot retain a task or interrupt an unrelated run", () => {
  const owner = { user: OWNER, chat: undefined, session: "catalog" };
  const stamp = { ...owner, store: "catalog-store", generation: "one", writer: "writer" };
  const key = { task: 2, conversation: 3, kind: "listen" } satisfies Parameters<NonNullable<ReturnType<typeof observer>>["check"]>[0];
  const gate = Promise.withResolvers<void>();
  const watch = observer(owner, {
    current: () => stamp, check: k => k.task === 2 ? "held" : "unknown",
    until: () => gate.promise, interrupted: run => run === "owned",
  }, () => true)!;
  expect(watch.until(key)).toBe(gate.promise);
  expect(watch.interrupted("other")).toBe(false);
  expect(watch.interrupted("owned")).toBe(true);
  stamp.writer = "replacement";
  expect(watch.check(key)).toBe("unknown");
  expect(watch.until(key)).toBeUndefined();
  expect(watch.interrupted("owned")).toBe(false);
  gate.resolve();
});

test("historical trace details and talk entry ranges retain the original field and exact target", async () => {
  const detail = ref("detail");
  const { authority, auth, state, port, source } = await mounted(await bed(), {
    ...facts(), use: { kind: "detail", field: "event", target: { space: path.space, kind: "trace-detail",
      id: "run", rev: "past", digest: digest(["trace-detail", "run", "past", "event", detail]) } },
  });
  await authority.activate(source);
  state.barred = false;
  const read: ReadTarget = { ...target, kind: "run", id: "run", run: "run", generation: "past",
    depth: "detail", field: "event", operation: "trace-detail", parts: detail };
  const get = async (scope: TrustedRunScope) => {
    expect(scope.generation).toBe(account.generation);
    return (await port.acquire())!.use;
  };
  expect(await authority.read(auth, read, signal, get)).toEqual(state.admitted.use);
  await expect(authority.read(auth, { ...read, parts: ref("other") }, signal, get)).rejects.toThrow();
  await expect(authority.read(auth, { ...read, field: "text" }, signal, get)).rejects.toThrow();
  state.admitted = { ...facts(), use: { kind: "detail", field: "arguments", target: { space: path.space, kind: "talk-entry",
    id: "row", rev: "7", digest: digest(["talk-entry", "row", "7", "arguments", "thread"]) } } };
  const entry: ReadTarget = { ...target, operation: "talk-entry", entry: "row", field: "arguments",
    rev: "7", generation: account.generation, depth: "detail" };
  expect(await authority.read(auth, entry, signal, get)).toEqual(state.admitted.use);
  await expect(authority.read(auth, { ...entry, entry: "other" }, signal, get)).rejects.toThrow();
});

test("chatless producer and catalog have independent grants, stores and current checks", async () => {
  const agent = { id: "lead", definition: "pilot" };
  const a: Admission = {
    ...facts(), producer, agent, actor: agent.id, scope: { ...account, chat: undefined, session: "thread", path },
    use: { kind: "evidence", action: "record", target: { space: path.space, id: "thread", kind: "talk",
      rev: "run", digest: digest(["thread", "run", agent.definition, "arrival", null]) } },
  };
  const { authority, state, source, port } = await mounted(await bed(), a);
  await authority.activate(source);
  state.barred = false;
  state.admitted.catalog = structuredClone(state.catalog);
  const get = async () => (await port.acquire())!;
  await expect(authority.produce(producer, signal, get)).rejects.toThrow();
  state.catalog.scope.grant = ref("catalog-grant");
  state.admitted.catalog = structuredClone(state.catalog);
  await authority.produce(producer, signal, async () => {
    const lease = await get();
    expect(lease).toMatchObject({ catalog: state.catalog });
    expect(lease.current()).toBe(true);
    state.catalog.store = "replacement";
    expect(lease.current()).toBe(false);
  });
  await expect(authority.produce(producer, signal, get)).rejects.toThrow();
});

test("startup consumes empty batches and admits no work under a recovery lease", async () => {
  const { admission, intent } = effect(false);
  const key = { store: producer.store, op: intent.op, index: intent.index };
  const { authority, source, port, env, state } = await mounted(await bed(),
    { ...admission, use: { kind: "recover", op: key.op, index: key.index } });
  let passed = false;
  let count = 0;
  state.revoked = true;
  source.pending = async function* () { yield []; yield [key]; yield []; count++; };
  source.recover = async (scope, found) => {
    expect(found).toEqual(key);
    expect((await port.acquire())?.use).toEqual({ kind: "recover", op: key.op, index: key.index });
    await expect(env.evidence!.validate(scope, intent.basis)).rejects.toThrow("forbidden");
    await expect(env.contracts!.decision(scope, intent.op, 4)).rejects.toThrow("forbidden");
    await expect(authority.produce(producer, signal, async () => true)).rejects.toThrow("unavailable");
    return passed ? "settled" : "unresolved";
  };
  await expect(authority.activate(source)).rejects.toThrow("unresolved");
  expect(port.inventory(account)).toBe("unavailable");
  passed = true;
  await authority.activate();
  expect(count).toBe(2);
  expect(port.inventory(account)).toBe("ready");
  state.revoked = false;
  state.barred = false;
  state.admitted = { ...admission, beats: undefined };
  await expect(authority.produce(producer, signal, async () => true)).rejects.toThrow("unresolved");
  state.admitted = { ...admission, binding: undefined };
  await expect(authority.produce(producer, signal, async () => true)).rejects.toThrow("unresolved");
});
