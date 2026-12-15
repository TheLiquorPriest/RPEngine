// §5.revisions and §5.recovery. The existing app fixture mounts the actual
// lane without listening. The inventory holds the test writers through startup and drain.
import { afterEach, expect, test } from "bun:test";
import type {
  AuthorityLease, Control, Delivery, OwnerCommand, Ref, ToolAdmission, TrustedRunScope, WorkEvent,
} from "rp-harness/contract";
import { compose } from "../../src/app/compose";
import { rigModels, scriptedModel } from "rp-harness/testing/rig";
import type { App } from "../../src/app";
import { bindAuthority, type Admission, type AuthorityMount, type Original, type Producer, type ProducerCall, type ReadTarget } from "../../src/turn/authority";
import { observer } from "../../src/turn/authority/recovery";
import { EVIDENCE_STEP } from "../../src/turn/evidence-tables";
import { bindCorrection, type CorrectionHold } from "../../src/turn/correction-reader";
import { EvidenceService } from "../../src/turn/evidence";
import { family } from "../../src/assistant/tools/revisions";
import { isRecord } from "../../src/shared/json";
import { replyProblems } from "../app/call";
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

function facts(principal = account.principal): Admission {
  const chat = "ship";
  const session = "thread";
  const scope: TrustedRunScope = { ...account, principal, path, chat, session };
  const kind = "talk-page";
  return {
    scope, root: session, store: "dock", actor: principal, recipient: principal,
    basis: { scope: path, sources: [], reads: [], contracts: [] }, checkpoint: "entry", origin: work, run: work.run,
    registry: { rev: "list", actions: ["post"], roles: [], predicates: ["beatCount"] },
    limits: { rows: 50, bytes: 65536, scan: 120, preview: 64, chunk: 100, nodes: 1000, depth: 30, documentBytes: 262144,
      pieces: 8, observers: 3, graph: 12, inputBytes: 4096, minCheckMs: 5, maxCheckMs: 10, retryMs: 20 },
    use: { kind: "summary", target: { space: path.space, kind, id: session, rev: account.generation,
      digest: digest([kind, session, account.generation, null, null]) } },
  };
}

async function mounted(bed: Bed, configure?: (input: AuthorityMount) => void, tool = false,
  correction?: Parameters<typeof bindCorrection>[1]) {
  const model = scriptedModel(tool ? [
    { pieces: [{ call: "todo", args: { items: [] } }] }, { pieces: [{ text: "B" }] },
  ] : [{ pieces: [{ text: "A" }, { text: "1" }] }, { pieces: [{ text: "B" }, { text: "2" }] }],
    { contextWindow: 128_000, maxTokens: 4000 });
  const composition = compose({ resumeOnStart: false, fetch: async () => { throw Error("offline"); },
    harness: { models: { models: () => rigModels([model]), agentModel: async () => model.agentModel("off") } } });
  const state: { admitted?: Admission; original?: Original; barred: boolean; revoked: boolean; batches: number;
    hidden?: boolean; closed: number; generation: string; writer: string } = { barred: true, revoked: false, batches: 0,
    closed: 0, generation: account.generation, writer: "first" };
  const roots = new Map([["thread", "ship"], ["second", "ship"], ["fleet", "ship"],
    ["alone", undefined], ["catalog", undefined], ["journey", "ship"], ["solo", undefined]]);
  // A fresh disposable writer places one talk per empty seat. The storage
  // callback opens that claim. The independently approved tool allows
  // a single follow-up generation on that conversation. Reopens own none.
  const placed = new Map<string, string | null>();
  const conversations = new Map<string, number>();
  const continuation = new Set<string>();
  const { limits, registry } = facts();
  const input: AuthorityMount = {
    limits: () => limits,
    registry: () => registry,
    catalog: (_, chat) => chat ? "fleet" : "catalog",
    store: o => o.user === OWNER && roots.has(o.session) && roots.get(o.session) === o.chat
      ? o.chat ? "dock" : "store-" + o.session : undefined,
    seat(owner) {
      const store = input.store(owner);
      if (!store) return;
      return {
        current: () => ({ ...owner, store, writer: state.writer, generation: state.generation, attempt: "one" }),
        check(key) {
          if (key.kind !== "generation" || key.task <= 0 || key.conversation <= 0) return "unknown";
          const stamp = digest(key);
          if (placed.get(owner.session) === null) {
            conversations.set(owner.session, key.conversation);
            placed.set(owner.session, stamp);
          } else if (placed.get(owner.session) !== stamp && conversations.get(owner.session) === key.conversation
            && continuation.delete(owner.session)) placed.set(owner.session, stamp);
          return placed.get(owner.session) === stamp ? "owned" : "unknown";
        },
        interrupted: () => false,
      };
    },
    inventory: () => ({ scope: { ...account, generation: state.generation }, barred: state.barred, state: "ready" }),
    async *pending() { yield []; state.batches++; },
    async recover() { throw Error("unexpected"); },
    open() { state.barred = false; },
    async close() { state.closed++; },
    async original(_, op) {
      if (state.original?.control.op !== op) return;
      return { current: () => state.revoked ? undefined : state.original, release() {} };
    },
    lead: (_, definition) => definition === "assistant" ? { id: "assistant-1", definition } : undefined,
    async enroll(request) {
      const { run, agent, scope } = request;
      const { session } = scope;
      if (request.inputDigest !== digest([session, run, agent.definition, "bay", null])) return;
      return {
        current: () => state.revoked ? undefined : {
          request, origin: { assignment: "voyage", attempt: "one", session, run, talk: session },
          submission: "ticket", checkpoint: "entry",
          basis: { scope: scope.path, reads: [], contracts: [], sources: [] },
          record: { role: "lead", session, withdrawn: [], parts: [] },
        },
        visible: () => false, external: () => "unknown",
        delivery: () => !state.revoked,
        release() {},
      };
    },
    work: current => ({
      async authorize() { return { allowed: false, reason: "forbidden" }; },
      async resolveRecipient() { return { resolved: false, reason: "unknown" }; },
      checkBasis: (scope, basis) => current()!.evidence.validate(scope, basis),
      record: (scope, event) => current()!.evidence.publish(scope, event),
    }),
    async hold(locator) {
      return {
        current: () => state.revoked && locator.kind !== "recover" ? undefined : state.admitted,
        visible: (_, s, recipient, r) => s.user === OWNER && recipient === s.principal && r.space === path.space,
        external: (_, r) => r.id === "lost" ? "unknown" : "current",
        destination(db) {
          if (state.hidden && !db.inTransaction) return;
          return db.query("SELECT 1 FROM kv WHERE user=? AND key='docked' AND value='yes'").get(OWNER)
            ? ref("port") : undefined;
        },
        attest: () => false, observed: () => false,
        intake(db, event) { db.run("INSERT INTO kv VALUES(?,?,?)", [OWNER, event.id, event.seq]); },
        release() {},
      };
    },
  };
  configure?.(input);
  if (correction) roots.set("talk-preview", "ship");
  const areas = composition.areas.map(area => area.name !== "turn" ? area : { ...area, async mount(at: App) {
    await at.writes.run(db => {
      if (!db.query("SELECT 1 FROM sqlite_master WHERE name='effect_open'").get()) db.exec(EVIDENCE_STEP.sql);
    });
    bindAuthority(at, input);
    if (correction) bindCorrection(at, correction);
    await area.mount!(at);
  } });
  const app = await bed.open({ areas, config: { lumiverse: { url: null, user: OWNER } } });
  const turns = composition.turns()!;
  await app.writes.run(db => {
    const store = turns.store.user(OWNER);
    if (!store.chat("ship")) store.createChat({ id: "ship" });
    for (const id of ["thread", "second", "alone", ...(correction ? ["talk-preview"] : [])]) db.run(
      "INSERT OR IGNORE INTO talk(user,id,chat,opened) VALUES(?,?,?,?)", [OWNER, id, roots.get(id) ?? null, 30]);
  });
  await turns.chats.place(OWNER, "ship", { character: null, chat: { name: "Ship" } });
  const token = await app.auth.mintSession("web shell");
  const auth = app.auth.answer("page", token.token, "tcp")!;
  const authority = turns.authority!;
  const scope = await authority.read(auth, target, signal, async s => s);
  return { app, authority, env: turns.env, harness: turns.harness, auth, state, store: turns.store,
    port: turns.env.authority!, scope, placed, model, continuation };
}

async function bed() {
  const b = await makeBed();
  beds.push(b);
  return b;
}

test("the mounted lane isolates concurrent presses, rejects cross-chat scopes and expires escaped operations", async () => {
  const { authority, port, auth, env, state, app, harness } = await mounted(await bed());
  const ok = async () => true;
  expect(await port.acquire()).toBeUndefined();
  await expect(authority.activate()).rejects.toThrow("unavailable");
  expect(state.batches).toBe(1);
  expect(port.inventory({ ...account, principal: "other" })).toBe("stale");
  expect(harness.activity!(authority.current()!).state).toBe("unknown");
  state.barred = true;
  expect(harness.activity!(authority.current()!).state).toBe("idle");
  await expect(authority.read(auth, target, signal, ok)).rejects.toThrow("forbidden");
  state.barred = false;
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

test("a composed lane with no seat installs no partial ports", async () => {
  const composition = compose({ seat: false, resumeOnStart: false });
  const app = await (await bed()).open({ areas: composition.areas, config: { lumiverse: { url: null, user: OWNER } } });
  const { env, authority } = composition.turns()!;
  expect([authority, env.authority, env.owner, env.work, env.contracts, env.evidence, env.trace.record, env.trace.stream]
    .every(port => port === undefined)).toBe(true);
  await app.close();
});

test("stock thread, entry, catalog and trace reads survive reopen on both owner roots", async () => {
  const b = await bed();
  const first = await mounted(b);
  const read = async ({ auth, authority, harness }: typeof first, chat: string | null, session: string) => {
    const thread: ReadTarget = { ...target, chat, session, id: session };
    const head = await authority.read(auth, { ...thread, operation: "talk-head" }, signal, s => harness.talks!.head!(s));
    if ("unavailable" in head || !head.latestRun) throw Error(JSON.stringify(head));
    const { latestRun: run, generation } = head;
    const page = await authority.read(auth, thread, signal, s => harness.talks!.page!(s, {}));
    expect(page.unavailable).toBeUndefined();
    const denied = await authority.read(auth, thread, signal, s =>
      harness.talks!.page!({ ...s, principal: "other" }, {}));
    expect(denied.unavailable).toBe("forbidden");
    const unrelated = await authority.read(auth, thread, signal, s => harness.talks!.head!(s));
    expect(unrelated).toMatchObject({ unavailable: "forbidden" });
    const entry = page.items.find(item => item.role === "user")!;
    const range = await authority.read(auth, { ...thread, generation, entry: entry.id, rev: entry.revision,
      operation: "talk-entry", depth: "detail", field: "text" }, signal,
      s => harness.talks!.entryRange!(s, entry.id, "text", entry.revision, 0, 3));
    expect(range.text).toBe("bay");
    const selected: ReadTarget = { ...thread, kind: "run", id: run, run, generation, operation: "trace-page" };
    const pageOfTrace = await authority.read(auth, selected, signal, scope =>
      harness.watches.tracePage!({ scope, run, generation }, {}));
    expect(pageOfTrace.unavailable).toBeUndefined();
    expect(pageOfTrace.items.length).toBeGreaterThan(0);
    // Keep the actual authenticated head on the second page. The first
    // page contributes no association or proof of its own.
    const watches = harness.watches;
    let followed = false;
    harness.watches = {
      ...watches,
      async runHeads(at, id, request) {
        const rows = await watches.runHeads!(at, id, { signal: request.signal });
        if (!request.cursor) return { ...rows, items: [], more: true, next: "later" };
        expect(request.cursor).toBe("later");
        followed = true;
        return rows;
      },
    };
    try {
      const after = await authority.read(auth, selected, signal, scope =>
        harness.watches.tracePage!({ scope, run, generation }, {}));
      expect(followed).toBe(true);
      expect(after.items).toEqual(pageOfTrace.items);
    } finally { harness.watches = watches; }
    const record = pageOfTrace.items.find(item => item.kind === "call_started")!;
    const { call, attempt, agent } = record;
    if (!call || !attempt || !agent) throw Error("missing call");
    const stream = await authority.read(auth, { ...selected, operation: "stream", field: "text",
      depth: "detail", parts: [agent.id, call, attempt] }, signal, scope =>
      harness.watches.streamRange!({ scope, run, generation }, agent.id, call, attempt, "text", 0, 1));
    expect(stream.unavailable).toBeUndefined();
    expect(stream.text).toBe(chat ? "A" : "B");
    await expect(authority.read(auth, { ...selected, generation: "other" }, signal, async () => true)).rejects.toThrow();
    const catalog = await authority.read(auth, { chat, kind: "talks", id: chat ?? OWNER,
      operation: "talk-heads", depth: "summary" }, signal, scope => harness.talks!.heads!(OWNER, { chat, scope }, {}));
    expect(catalog.items.map(item => item.latestRun)).toContain(run);
    return head;
  };
  for (const session of ["thread", "alone"]) {
    await first.authority.post(first.auth, session, "bay", {
      progress() {}, content() {}, finish() {}, error(e) { throw Error(JSON.stringify({ session, e })); },
    }, signal, () => first.placed.set(session, null));
  }
  const a = await read(first, "ship", "thread");
  const c = await read(first, null, "alone");
  const control: Control = { op: "press", expectedRev: a.rev, attempt: first.scope.path.attempt, epoch: first.scope.path.epoch, run: a.latestRun! };
  const variant: OwnerCommand = { kind: "say", run: a.latestRun!, text: "Harbor" };
  const destination = { chat: "ship", session: "thread", kind: "run", id: a.latestRun!, run: a.latestRun!,
    generation: a.generation, rev: a.rev };
  const { auth, authority, state, env } = first;
  const command = async () => true;
  await expect(authority.command(auth, destination, control, variant, signal, command)).rejects.toThrow();
  state.original = structuredClone({ target: destination, control, variant });
  await expect(authority.command(auth, destination, control, { ...variant, text: "Pier" }, signal, command)).rejects.toThrow();
  await expect(authority.command(auth, destination, { ...control, expectedRev: "2" }, variant, signal, command)).rejects.toThrow();
  await authority.command(auth, destination, control, variant, signal, async scope => {
    const candidate = { scope, control, variant, argsDigest: digest({ scope, control, variant }) };
    const owner = env.owner!;
    expect(await owner.authorize(candidate, "effect")).toBe(false);
    expect(await owner.authorize(candidate, "admission")).toBe(true);
    expect(await owner.authorize({ ...candidate, variant: { ...variant, text: "Other" } }, "effect")).toBe(false);
    expect(await owner.authorize(candidate, "effect")).toBe(true);
  });
  await expect(authority.command(auth, destination, control, variant, signal, async scope => {
    const candidate = { scope, control, variant, argsDigest: digest({ scope, control, variant }) };
    expect(await env.owner!.authorize(candidate, "admission")).toBe(true);
    state.revoked = true;
    expect(await env.owner!.authorize(candidate, "effect")).toBe(false);
  })).rejects.toThrow("stale");
  state.revoked = false;
  await expect(authority.command(auth, destination, control, variant, signal, async scope => {
    const candidate = { scope, control, variant, argsDigest: digest({ scope, control, variant }) };
    expect(await env.owner!.authorize(candidate, "admission")).toBe(true);
    await first.app.auth.endSession(auth.credential!.hash);
    expect(await env.owner!.authorize(candidate, "effect")).toBe(false);
  })).rejects.toThrow("stale");
  await first.app.close();
  expect(first.state.closed).toBe(1);
  expect(first.authority.current()).toBeUndefined();
  const second = await mounted(b);
  expect((await read(second, "ship", "thread")).rev).toBe(a.rev);
  expect((await read(second, null, "alone")).rev).toBe(c.rev);
});

test("the page cannot substitute an input, runner or seat for the held enrollment", async () => {
  type Change = "attempt" | "input" | "agent" | "role" | "revoked" | "writer";
  let change: Change = "attempt";
  let released = 0;
  const owner = await mounted(await bed(), input => {
    const issue = input.enroll!;
    input.enroll = async (request, signal) => {
      const hold = await issue(request, signal);
      if (!hold) return;
      if (change === "writer") owner.state.writer = "other";
      return {
        ...hold,
        current(db) {
          const now = hold.current(db);
          if (!now || change === "revoked") return;
          if (change === "attempt") now.origin.attempt = "other";
          if (change === "input") now.request.inputDigest = "other";
          if (change === "role") now.record.role = "sub";
          if (change === "agent") now.request.agent.id = "other";
          return now;
        },
        release() { released++; hold.release(); },
      };
    };
  });
  const send = (message: string) => owner.authority.post(owner.auth, "thread", message, {
    progress() {}, content() {}, finish() {}, error(e) { throw Error(JSON.stringify(e)); },
  }, signal);
  await expect(send("B")).rejects.toThrow("forbidden");
  const changes: Change[] =
    ["attempt", "input", "role", "agent", "revoked", "writer"];
  for (change of changes) await expect(send("bay")).rejects.toThrow("forbidden");
  expect(released).toBe(changes.length);
  expect(owner.model.requests).toHaveLength(0);
  expect(owner.port.producer!.capture()).toBeUndefined();
  expect(owner.port.producer!.record()).toBeUndefined();
});

test("the actual runner checks the approved effective call again before dispatch", async () => {
  const seen: string[] = [];
  const first = await mounted(await bed(), input => {
    const issue = input.enroll!;
    input.enroll = async (request, signal) => {
      const hold = await issue(request, signal);
      if (!hold) return;
      hold.approved = (_, call) => {
        if (call.name !== "todo" || call.from !== "rph" || call.tier !== "read" || call.parent
          || digest(call.args) !== digest({ items: [] }) || call.gateArgs !== undefined) return;
        seen.push(digest(call));
        if (seen.length === 2 && seen[1] === seen[0]) first.continuation.add(request.scope.session);
        return { call, plan: { approvals: [], units: [] } };
      };
      return hold;
    };
  }, true);
  await first.authority.post(first.auth, "thread", "bay", {
    progress() {}, content() {}, finish() {}, error(e) { throw Error(JSON.stringify(e)); },
  }, signal, () => first.placed.set("thread", null));
  expect(first.model.requests).toHaveLength(2);
  expect(seen.length).toBeGreaterThanOrEqual(2);
  expect(new Set(seen).size).toBe(1);
});

test("only the captured submission can reuse its approved arguments and reconcile its own key", async () => {
  const call: ProducerCall = { name: "todo", args: { items: [] }, tier: "read", from: "rph",
    op: "unit", invocation: "task" };
  const plan = { approvals: [], units: [] };
  const { authority, port, state } = await mounted(await bed(), input => {
    const resolve = input.hold;
    input.hold = async (locator, signal) => {
      const held = await resolve(locator, signal);
      if (held) {
        held.approved = () => ({ call, plan });
        held.visible = (_, scope, recipient, ref) => recipient === "worker" && digest(scope.grant) === digest(ref);
      }
      return held;
    };
  });
  const service = port.producer!;
  const a = facts();
  const { scope, root, store, basis } = a;
  const { run, checkpoint, submission } = producer;
  const agent = { id: "worker", definition: "keeper" };
  const origin = { ...work, session: scope.session, conversation: "2" };
  const inputDigest = digest([submission]);
  const use: Admission["use"] = { kind: "evidence", action: "record", target: { ...ref("input"), digest: inputDigest } };
  const request = { scope, root, store, writer: "first", run, agent, inputDigest };
  state.admitted = { ...a, agent, actor: agent.id, recipient: agent.id, origin, use, producer, enrollment: { request, origin, submission,
    checkpoint, basis, record: { session: scope.session, role: "lead", parts: [], withdrawn: [] } } };
  const capture = await authority.produce(producer, signal, async () => {
    const restore = service.capture()!;
    const admission = { scope, work: origin, basis, op: call.op, invocation: call.invocation,
      approvals: [], intents: [], fences: [] };
    expect(await service.authorize(call, admission)).toBeUndefined();
    expect(await service.authorize(call)).toEqual(plan);
    expect(await service.authorize({ ...call, gateArgs: {} }, admission)).toBeUndefined();
    expect(await service.authorize({ ...call, args: {} }, admission)).toBeUndefined();
    expect(await service.authorize(call, { ...admission, parent: "other" })).toBeUndefined();
    expect(await service.authorize(call, { ...admission, work: { ...origin, conversation: "3" } })).toBeUndefined();
    expect(await restore(() => service.authorize(call, admission))).toEqual(plan);
    await expect(service.recover("other", 0, async () => true)).rejects.toThrow();
    state.revoked = true;
    expect(await service.authorize(call, admission)).toBeUndefined();
    expect(service.record()).toBeUndefined();
    await restore(() => service.recover(call.op, 0, async () => {
      const lease = await port.acquire();
      expect(lease?.use).toEqual({ kind: "recover", op: call.op, index: 0 });
      expect(lease?.origin).toEqual(origin);
      expect(service.capture()).toBeUndefined();
      expect(await service.authorize(call)).toBeUndefined();
      lease?.release();
    }));
    return restore;
  });
  state.revoked = false;
  await expect(capture(async () => true)).rejects.toThrow("forbidden");
});

test("run heads use the stored job session and recheck the original owner after awaits", async () => {
  const { env, harness, authority, auth } = await mounted(await bed());
  for (const { key, owner } of [{ key: "journey", owner: "ship" }, { key: "solo", owner: undefined }]) {
    const scope = { user: OWNER, chat: owner, session: key };
    const run = "job-" + key;
    const jobs = env.store.jobs;
    await jobs.set(scope, { scope, id: run, agent: "keeper", brief: "A", started: 30, startedBy: "user",
      state: "done", usage: { input: 0, output: 0, calls: 0, cacheRead: 0, cacheWrite: 0 } });
    const query: ReadTarget = { kind: "run", id: run, run, chat: owner ?? null, session: key,
      generation: account.generation, operation: "run-heads", depth: "summary" };
    await authority.read(auth, query, signal, async trusted => {
      expect(trusted.session).toBe(key);
      expect(trusted.chat).toBe(owner);
      expect(Object.hasOwn(trusted, "chat")).toBe(true);
      const heads = await harness.watches.runHeads!(trusted, run, {});
      expect(heads.items).toEqual([]);
    });
    await expect(authority.read(auth, { ...query, operation: "trace-page" }, signal, async () => true)).rejects.toThrow("unavailable");
    await expect(authority.read(auth, { ...query, session: owner === undefined ? "alone" : "thread" }, signal, async () => true)).rejects.toThrow();
    await expect(authority.read(auth, { ...query, chat: owner === undefined ? "ship" : null }, signal, async () => true)).rejects.toThrow();
    await expect(authority.read(auth, query, signal, async () => jobs.delete(scope, run))).rejects.toThrow("stale");
  }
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

function effect(local: boolean, principal: string) {
  const a = facts(principal);
  const intent = { op: "post", index: 0, actor: principal, origin: work, basis: a.basis,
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

test("reopen discovers the Engine pin and refuses admission without its missing Harness decision", async () => {
  const b = await bed();
  const first = await mounted(b);
  const { admission, intent, action } = effect(true, first.scope.principal);
  first.state.admitted = admission;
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
    expect((await port.decision(scope, intent.op, intent.index))?.state).toBe("unresolved");
    first.state.revoked = true;
    expect(lease.held(result.fence)).toBe(false);
  });
  expect(first.app.db.query("SELECT 1 FROM effect_pin LIMIT 1").get()).toBeTruthy();
  await first.app.close();
  expect(first.port.inventory(account)).toBe("closed");
  let visited = 0;
  let opened = 0;
  await expect(mounted(b, input => {
    const resolve = input.hold;
    input.open = () => { opened++; };
    input.hold = async (locator, signal) => {
      if (locator.kind !== "recover") throw Error("unexpected");
      expect(locator.key).toEqual({ store: producer.store, op: intent.op, index: intent.index });
      visited++;
      const held = (await resolve(locator, signal))!;
      held.current = () => ({ ...admission, use: { kind: "recover", op: intent.op, index: intent.index } });
      return held;
    };
  })).rejects.toThrow("unresolved");
  expect(visited).toBe(1);
  expect(opened).toBe(0);
});

test("the actual private participant binds artifact reads and rejects a changed call", async () => {
  const { authority, scope: { principal }, state, harness } = await mounted(await bed());
  const a = facts(principal);
  state.admitted = { ...a, producer, use: { kind: "artifact", action: "list", target: {
    space: path.space, kind: "artifact-call", id: "list", rev: account.generation, digest: digest(["list", {}]),
  } } };
  await authority.produce(producer, signal, async scope => {
    await expect(harness.artifacts!.list(scope, { limit: 1 })).rejects.toThrow("forbidden");
    expect((await harness.artifacts!.list(scope, {})).items).toEqual([]);
  });
});

test("an Engine write commits once through the factory's private participant", async () => {
  const b = await bed();
  const { authority, scope: { principal }, state, port, harness, env, app } = await mounted(b);
  const a = facts(principal);
  const owner = { user: OWNER, chat: "ship", session: "thread" };
  const declared = (await harness.definitions.workflows(owner)).find(row => row.name === "request" && !row.header.contracts)!;
  const file = await env.files.readBytes(owner, declared.path, { offset: 0, length: a.limits.documentBytes });
  if (file.status !== "bytes" || file.data.length !== file.size) throw Error("unresolved");
  const workflow = { space: path.space, kind: "workflow", id: declared.name, rev: file.hash,
    digest: digest({ path: declared.path, level: declared.level, hash: file.hash }) };
  const proof = ref("empty");
  const basis = { ...a.basis, contracts: [workflow], sources: [proof] };
  const contracts = harness.contracts!;
  const checkpoint = digest(["absent", path, work]);
  const binding = { ...producer, checkpoint };
  const action = (id: "rebind" | "resolve", ...args: unknown[]): Admission => ({
    ...a, basis, checkpoint, producer: binding, use: { kind: "artifact", action: id, target: {
      space: path.space, kind: "artifact-call", id, rev: account.generation, digest: digest([id, ...args]),
    } },
  });
  state.admitted = action("resolve", workflow);
  const resolved = await authority.produce(binding, signal, scope => contracts.resolve(scope, workflow));
  if (resolved.status !== "resolved") throw Error(resolved.status);
  const selection = { work, workflow, contractDigest: resolved.digest, basis, state: "empty", proof, comparison: proof } satisfies Parameters<typeof contracts.rebind>[3];
  state.admitted = action("rebind", "bind", null, selection);
  const book = await authority.produce(binding, signal, scope => contracts.rebind(scope, "bind", null, selection));
  if (!book.ok) throw Error(book.status);
  const { bindingRev } = book;
  const { admission, intent: previous } = effect(false, principal);
  const intent = { ...previous, basis };
  const grant = admission.binding!;
  state.admitted = { ...admission, basis, use: { kind: "effect", intent, action: "post", bindingRev, local: false },
    binding: { ...grant, request: { ...grant.request, intent }, approval: { ...grant.approval, bindingRev } } };
  await authority.produce(producer, signal, async (_, { effects }) => {
    const lease = (await port.acquire())!;
    const command = { intent, action: "post", args: ["dock"], mode: "paired" } satisfies Parameters<typeof effects.reserveIntent>[0];
    expect((await effects.reserveIntent(command)).reserved).toBe(true);
    const outcome = await effects.commitEffect(command, db => {
      db.run("INSERT INTO kv VALUES(?,?,?)", [OWNER, "docked", "yes"]);
      return { state: "committed", changes: [ref("port")], prior: [], resultRefs: [], original: null, result: true };
    });
    expect(lease.confirmed(intent, outcome.receipt)).toBe(true);
    expect(lease.confirmed(intent, { ...outcome.receipt, seq: "123" })).toBe(false);
    expect((await effects.reserveIntent(command)).reserved).toBe(false);
    expect(app.db.query("SELECT 1 FROM effect_fence WHERE settled=0").get()).toBeNull();
  });
  // The writer sees the committed destination, then the independent
  // acknowledgement lookup loses it until the next process opens the seat.
  const later = { ...intent, op: "next" };
  const next: Admission = { ...admission, basis, use: { kind: "effect", intent: later, action: "post", bindingRev, local: false },
    binding: { ...grant, request: { ...grant.request, intent: later }, approval: { ...grant.approval, bindingRev } } };
  state.admitted = next;
  state.hidden = true;
  await authority.produce(producer, signal, async (_, { effects }) => {
    const command = { intent: later, action: "post", args: ["dock"], mode: "paired" } satisfies Parameters<typeof effects.reserveIntent>[0];
    expect((await effects.reserveIntent(command)).reserved).toBe(true);
    await effects.commitEffect(command, db => {
      db.run("INSERT INTO kv VALUES(?,?,?)", [OWNER, "visits", "1"]);
      return { state: "committed", changes: [ref("port")], prior: [], resultRefs: [], original: null, result: true };
    });
    expect(app.db.query("SELECT 1 FROM effect_fence WHERE settled=0").get()).toBeTruthy();
  });
  await app.close();
  let recovered = 0;
  const reopened = await mounted(b, input => {
    const hold = input.hold;
    input.hold = async (locator, signal) => {
      if (locator.kind !== "recover" || locator.key.op !== later.op) return;
      recovered++;
      const held = (await hold(locator, signal))!;
      held.current = db => db.query("SELECT 1 FROM kv WHERE user=? AND key='visits' AND value='1'").get(OWNER)
        ? { ...next, use: { kind: "recover", op: later.op, index: later.index } } : undefined;
      return held;
    };
  });
  expect(recovered).toBe(1);
  expect(reopened.app.db.query("SELECT 1 FROM effect_fence WHERE settled=0").get()).toBeNull();
  expect(reopened.app.db.query("SELECT value FROM kv WHERE user=? AND key='visits'").get(OWNER)).toEqual({ value: "1" });
});

test("a producer can publish only the observed event and a current ordered selection", async () => {
  const { env, app, authority, state, scope: { principal }, port } = await mounted(await bed());
  const event: WorkEvent = { id: "arrival", sourceStore: producer.store, generation: account.generation, seq: "1",
    scope: path, work, kind: "progress", at: 50, audience: [principal], rev: "1" };
  const a: Admission = { ...facts(principal), producer, eventDigest: digest(event),
    use: { kind: "evidence", action: "publish", target: ref(event.id) } };
  state.admitted = a;
  await authority.produce(producer, signal, async scope => {
    expect(authority.beatCount(scope, work)).toBeUndefined();
    const trace = { scope, run: work.run, generation: scope.generation, path };
    expect(authority.trace({ ...trace, kind: "run_started" })).toBe(true);
    expect(authority.trace(trace)).toBe(false);
    expect(authority.trace({ ...trace, agent: "unknown" })).toBe(false);
    await expect(env.evidence!.publish(scope, { ...event, sourceStore: "other" })).rejects.toThrow();
    await expect(env.evidence!.publish(scope, { ...event, at: 51 })).rejects.toThrow();
    expect((await env.evidence!.publish(scope, event)).status).toBe("recorded");
    expect((await env.work!.record(scope, event)).status).toBe("duplicate");
    expect(app.db.query("SELECT value FROM kv WHERE user=? AND key=?").get(OWNER, event.id)).toEqual({ value: "1" });
  });
  const keys = ["b01", "b02"];
  const artifact = { ...ref("plan"), kind: "artifact" };
  const head = { ...ref("window"), kind: "window" };
  const members = ["end", ...keys].map(part => ({ ...head, part, kind: "window-part", rev: "p-" + part, digest: digest(part) }));
  const parts = members.slice(1);
  const chosen = { work, bindingRev: "v", use: "u", artifact, parts };
  const checkpoint = digest([path, work, "v", "beatCount", "u", artifact, keys]);
  const p = { ...producer, checkpoint };
  const revision = { scope: path, origin: work, artifact: artifact.id, rev: artifact.rev,
    contentDigest: artifact.digest, parts: members };
  const beats = { chosen, revision, window: { artifact, head, parts: structuredClone(members) } };
  state.admitted = { ...a, checkpoint, producer: p, beats };
  await authority.produce(p, signal, async scope => {
    const lease = (await port.acquire())!;
    expect(authority.beatCount(scope, work)?.value).toBe(2);
    expect(authority.beatCount(scope, { ...work, attempt: "two" })).toBeUndefined();
    beats.window.parts.reverse();
    expect(lease.current()).toBe(false);
    expect(authority.beatCount(scope, work)).toBeUndefined();
  });
  await expect(authority.produce(p, signal, async () => true)).rejects.toThrow();
});

test("a partial inventory, changed writer or unverified pending item cannot open admission", async () => {
  const b = await bed();
  let opened = 0;
  let closed = 0;
  let visited = 0;
  await expect(mounted(b, input => {
    input.inventory = () => ({ scope: account, barred: true, state: "unavailable" });
    input.open = () => { opened++; };
    input.close = async () => { closed++; };
  })).rejects.toThrow("unresolved");
  expect(opened).toBe(0);
  expect(closed).toBe(1);
  await expect(mounted(b, input => {
    input.pending = async function* () {
      yield [];
      yield [{ store: "dock", op: "pending", index: 0 }];
      yield [];
      visited++;
    };
    input.open = () => { opened++; };
    input.close = async () => { closed++; };
  })).rejects.toThrow("unresolved");
  expect(visited).toBe(1);
  expect(opened).toBe(0);
  expect(closed).toBe(2);
  const { authority, auth, port, state, app, store } = await mounted(b);
  await expect(authority.read(auth, target, signal, async () => {
    const held = (await port.acquire())!;
    state.generation = "other";
    expect(authority.current()).toBeUndefined();
    expect(held.current()).toBe(false);
    state.generation = account.generation;
    expect(held.current()).toBe(false);
  })).rejects.toThrow("stale");
  const turn = await app.writes.run(db => {
    const t = store.user(OWNER).beginTurn({ chat: "ship", kind: "normal" });
    db.run("INSERT INTO turn_ledger(user,turn,chat,session,message,created) VALUES(?,?,?,?,?,?)",
      [OWNER, t.id, "ship", "thread", "entry", 1]);
    db.run(`INSERT INTO turn_ledger_piece(user,turn,id,run,agent,definition,state,started)
      VALUES(?,?,?,?,?,?,?,?)`, [OWNER, t.id, "piece", "watch", "lead", "pilot", "working", 2]);
    return t.id;
  });
  const head: ReadTarget = { kind: "run", id: "watch", run: "watch", turn, chat: "ship", session: "thread",
    operation: "run-heads", generation: account.generation, depth: "summary" };
  expect(await authority.read(auth, head, signal, async s => s.path.turn)).toBe(turn);
  for (const wrong of [{ turn: "another" }, { session: "second" }, { run: "another" }, { chat: null }]) {
    await expect(authority.read(auth, { ...head, ...wrong }, signal, async () => true)).rejects.toThrow();
  }
  await app.writes.run(db => {
    db.run(`INSERT INTO turn_ledger_piece(user,turn,id,run,agent,definition,state,started)
      VALUES(?,?,?,?,?,?,?,?)`, [OWNER, "other", "extra", "watch", "second", "pilot", "working", 3]);
  });
  await expect(authority.read(auth, head, signal, async () => true)).rejects.toThrow();
  const abort = new AbortController();
  await expect(authority.read(auth, target, abort.signal, async () => {
    const lease = (await port.acquire())!;
    abort.abort();
    expect(lease.current()).toBe(false);
  })).rejects.toThrow("stale");
  await expect(authority.read(auth, target, signal, async () => {
    const held = (await port.acquire())!;
    state.writer = "second";
    expect(held.current()).toBe(false);
  })).rejects.toThrow("stale");
  await expect(authority.read(auth, target, signal, async () => {
    const held = (await port.acquire())!;
    await app.writes.run(db => { db.run("UPDATE talk SET chat=NULL WHERE user=? AND id=?", [OWNER, target.id]); });
    expect(held.current()).toBe(false);
  })).rejects.toThrow("stale");
});

test("mounted correction reads hold the page or admitted Assistant through projection and reopen", async () => {
  const b = await bed();
  const example = family.tools.find(t => t.name === "correction_preview")!.example;
  const { ref: id, rev } = example;
  if (typeof id !== "string" || typeof rev !== "string") throw Error();
  const chat = "ship";
  const session = "talk-preview";
  const agent = { id: "assistant-1", definition: "assistant" };
  const origin = { ...work, session, talk: session };
  const selector = { ref: id, rev };
  const path = "/api/v1/chats/:chat/evidence/:id/impact";
  async function open() {
    let admission: ReturnType<CorrectionHold["current"]>;
    let evidence: EvidenceService;
    let released = 0;
    let acquired = 0;
    let onAcquire: (() => Promise<void>) | undefined;
    let onRead: (() => void) | undefined;
    let observed: Delivery | undefined;
    const owner = await mounted(b, input => {
      const hold = input.hold;
      input.hold = async (locator, abort) => {
        const held = await hold(locator, abort);
        if (held) held.visible = (_, scope, to, item) => to === agent.id && digest(item) === digest(scope.grant);
        return held;
      };
    }, false, async () => {
      acquired++;
      await onAcquire?.();
      return {
        evidence, current: () => admission, release: () => { released++; },
        coverage(source) {
          onRead?.();
          if (source.id !== id) return;
          return { unknown: false,
            active: [{ id: "caller", source, recipient: "reader", delivery: observed }],
            owed: [{ id: "clerk", source, recipient: "reader" }] };
        },
      };
    });
    const { app, auth, authority } = owner;
    const catalog = await authority.read(auth, { kind: "talks", operation: "talk-heads", id: chat, chat, depth: "summary" }, signal, async s => s);
    const thread = await authority.read(auth, { ...target, session, id: session }, signal, async s => s);
    const source = { ...ref(selector.ref), rev: selector.rev, space: catalog.path.space };
    const child = { ...ref("copy"), space: source.space };
    const material = { source, size: 20, mode: "reference", unit: "utf16" } satisfies Pick<Delivery, "source" | "size" | "mode" | "unit">;
    const offered: Delivery = { ...material, recipient: "reader", request: "request-origin", id: "submission-part",
      conversation: "private-seat", status: "offered", form: "unknown", offeredSeq: "1" };
    const admitted: Delivery = { ...offered, status: "admitted", form: "range", placedSeq: "2" };
    const visible: Delivery = { ...admitted, status: "request-visible", visibleSeq: "3", size: 3,
      span: { part: "private-position", from: 12, to: 15, digest: "slice-hash" } };
    const sent: Delivery = { ...visible, status: "transport", sentSeq: "4" };
    observed = sent;
    function records(scope: TrustedRunScope, recipient: string) {
      return new EvidenceService({
        db: app.db, writes: app.writes, now: () => 1, store: producer.store, scope, recipient,
        rows: 40, bytes: 60000, authorize: () => !owner.state.revoked, visible: (_, s, to, r) =>
          s.path.space === source.space && [account.principal, agent.id].includes(to) && r.space === source.space,
        external: () => "unknown", attest: () => true, producer: () => false, intake() { throw Error(); },
        observed: (_, row) => [offered, admitted, visible, sent].some(d => digest(d) === digest(row)),
      });
    }
    function page(after?: string) {
      evidence = records(catalog, account.principal);
      admission = { scope: catalog, store: producer.store, writer: "first", recipient: account.principal, source, version: "one",
        request: { chat, caller: { kind: "page", auth }, query: { ...selector, cursor: after } } };
    }
    page();
    const e = records(catalog, account.principal);
    const audience = [account.principal, agent.id];
    await app.writes.run(db => {
      for (const record of [source, child]) e.append(db, { origin: record.digest, type: "observation", author: "keeper",
        producer: origin, material: { ...material, source: record }, fields: [], audience,
        basis: { scope: catalog.path, sources: [], reads: [], contracts: [] } }, null);
      e.link(db, { id: "used", from: source, to: child, producer: origin, relation: "use", strength: "direct", audience });
      for (const row of [offered, admitted, visible, sent]) e.delivery(db, row);
    });
    const route = app.routes.fix().get(path)!.get("GET")!.route;
    async function read(after?: string, revision = selector.rev, selected = chat) {
      if (!("handle" in route)) throw Error();
      const reply = await route.handle({ auth, user: OWNER, params: { id: selector.ref, chat: selected }, query: { rev: revision, after },
        signal, body: undefined });
      const value: unknown = JSON.parse(JSON.stringify(reply));
      expect(replyProblems(app, "GET " + path, value)).toEqual([]);
      if (!isRecord(value) || !Array.isArray(value.items)) throw Error();
      return { item: value.items[0], next: value.next };
    }
    const tool = (await owner.env.tools.all({ user: OWNER, session, chat })).find(t => t.name === "correction_preview");
    if (!tool) throw Error();
    expect(tool.description.length).toBeGreaterThan(0);
    const scope = { user: OWNER, session, chat };
    const basis = { scope: thread.path, sources: [], reads: [], contracts: [] };
    const approved: ToolAdmission = { scope: thread, op: "preview", invocation: "invocation", work: origin,
      basis, approvals: [], intents: [], fences: [] };
    const { run, checkpoint, submission } = producer;
    const caller = { scope, agent, run, callId: "call", admission: approved };
    function arm(change: Partial<ProducerCall> = {}, cursor?: string, firstInvocation = approved.invocation) {
      const request = { scope: thread, root: session, store: producer.store, writer: "first", run, agent, inputDigest: "opening" };
      owner.state.admitted = { ...facts(), ...request, actor: agent.id, agent, origin, basis, recipient: agent.id, checkpoint, producer,
        enrollment: { request, origin, basis, submission, checkpoint, record: { session, role: "lead", parts: [], withdrawn: [] } },
        use: { kind: "evidence", action: "record", target: { ...source, kind: "talk", id: session, rev: run, digest: request.inputDigest } } };
      evidence = records(thread, agent.id);
      const next = cursor ? { ...approved, op: "following", invocation: "continued" } : approved;
      const query = cursor ? { ...selector, cursor } : selector;
      admission = { scope: thread, store: producer.store, writer: "first", recipient: agent.id, source, version: "one", checkpoint,
        firstInvocation, call: { name: "correction_preview", tier: "read", from: "host", args: query, op: next.op,
          invocation: next.invocation, ...change },
        request: { chat, caller: { kind: "assistant", ...caller, admission: next }, query } };
      return next;
    }
    const call = (change: Partial<typeof caller> = {}, args = example) =>
      tool.run(args, { ...caller, ...change, signal, onUpdate() {} });
    return { app, auth, authority, state: owner.state, read, page, arm, approved, call,
      balanced: () => acquired === released, change: (change: Partial<Delivery>) => { observed = { ...sent, ...change }; },
      during: (fn?: () => void) => { onRead = fn; }, before: (fn: () => Promise<void>) => { onAcquire = fn; } };
  }

  const first = await open();
  const changed = () => first.app.db.query("SELECT total_changes() AS n").get();
  const before = changed();
  const head = await first.read();
  if (typeof head.next !== "string") throw Error();
  const cursor = head.next;
  expect(head.item).toMatchObject({ coverageUnknown: true,
    active: [{ id: "caller", delivery: { status: "transport", form: "range" } }], owed: [{ id: "clerk" }] });
  expect(JSON.stringify(head)).not.toMatch(/request-origin|private-position|private-seat|slice-hash|submission-part|digest|checkpoint/);
  first.page(cursor);
  expect((await first.read(cursor)).item).toMatchObject({ path: ["used"] });
  first.page();
  first.change({ form: "whole" });
  expect((await first.read()).item.active).toEqual([{ id: "caller" }]);
  first.change({ request: "different" });
  await expect(first.read()).rejects.toThrow("correction_unavailable");
  first.change({});
  await expect(first.read(undefined, "other")).rejects.toThrow("correction_unavailable");
  await expect(first.read(undefined, rev, "elsewhere")).rejects.toThrow("correction_unavailable");
  first.during(() => { first.state.writer = "replaced"; });
  await expect(first.read()).rejects.toThrow("correction_unavailable");
  first.state.writer = "first";
  first.during();
  first.arm();
  expect((await first.call()).error).toBe(true);
  await first.authority.produce(producer, signal, async () => {
    const reply = await first.call();
    expect(reply.error).toBeUndefined();
    expect(reply.content[0]).toMatchObject({ type: "text" });
    expect(reply.data).toMatchObject({ items: [head.item] });
    expect((await first.call()).data).toMatchObject({ items: [head.item] });
    expect((await first.call({ admission: { ...first.approved, invocation: "other" } })).error).toBe(true);
    expect((await first.call({ admission: { ...first.approved, op: "other" } })).error).toBe(true);
    expect((await first.call({ run: "other" })).error).toBe(true);
    expect((await first.call({}, { ...example, chat: "elsewhere" })).error).toBe(true);
    if (!isRecord(reply.data) || typeof reply.data.next !== "string") throw Error();
    const after = reply.data.next;
    const nextArgs = { ...example, cursor: after };
    const other = first.arm({}, after, "unrelated");
    expect((await first.call({ admission: other }, nextArgs)).error).toBe(true);
    const next = first.arm({}, after);
    expect((await first.call({ admission: next }, nextArgs)).data).toMatchObject({ items: [{ path: ["used"] }] });
    first.arm({ name: "turn_revision_read" });
    expect((await first.call()).error).toBe(true);
    first.arm({ args: { ...example, rev: "different" } });
    expect((await first.call()).error).toBe(true);
    first.arm();
    first.during(() => { first.state.revoked = true; });
    expect((await first.call()).error).toBe(true);
  });
  expect((await first.call()).error).toBe(true);
  expect(changed()).toEqual(before);
  first.state.revoked = false;
  first.during();
  first.page();
  first.before(() => first.app.auth.endSession(first.auth.credential!.hash));
  await expect(first.read()).rejects.toThrow("correction_unavailable");
  expect(first.balanced()).toBe(true);
  await first.app.close();
  const reopened = await open();
  reopened.page(cursor);
  await expect(reopened.read(cursor)).rejects.toThrow("correction_stale");
  reopened.page();
  expect((await reopened.read()).item).toEqual(head.item);
  expect(reopened.balanced()).toBe(true);
});
