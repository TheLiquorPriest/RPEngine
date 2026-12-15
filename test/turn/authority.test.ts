// §5.revisions and §5.recovery. The existing app fixture mounts the actual
// lane without listening. The inventory holds the test writers through startup and drain.
import { afterEach, expect, spyOn, test } from "bun:test";
import type {
  AuthorityLease, Control, OwnerCommand, Ref, StockTraceRecord, TrustedRunScope, WorkEvent,
} from "rp-harness/contract";
import { compose } from "../../src/app/compose";
import { gate, type Gate, rigModels, scriptedModel } from "rp-harness/testing/rig";
import type { talkRoutes } from "../../src/turn/talk-routes";
import { LIVE_JOBS, type App, type LiveBatch, type RouteReply } from "../../src/app";
import { bindAuthority, type Admission, type AuthorityMount, type Original, type Producer, type ProducerCall, type ReadTarget } from "../../src/turn/authority";
import { observer } from "../../src/turn/authority/recovery";
import { traceScope } from "../../src/turn/trace-projection";
import { TRACE_STEP } from "../../src/turn/trace-tables";
import { EVIDENCE_STEP } from "../../src/turn/evidence-tables";
import { digest } from "../../src/turn/evidence/scope";
import { replyProblems } from "../app/call";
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

async function mounted(bed: Bed, configure?: (input: AuthorityMount) => void, generation = account.generation, tool = false, hold?: Gate) {
  const model = scriptedModel(tool ? [
    { pieces: [{ call: "todo", args: { items: [] } }] }, { pieces: [{ text: "B" }] },
  ] : [{ pieces: [...(hold ? [{ hold }] : []), { text: "A" }, { text: "1" }] }, { pieces: [{ text: "B" }, { text: "2" }] }],
    { contextWindow: 128_000, maxTokens: 4000 });
  const composition = compose({ resumeOnStart: false, fetch: async () => { throw Error("offline"); },
    harness: { models: { models: () => rigModels([model]), agentModel: async () => model.agentModel("off") } } });
  const state: { admitted?: Admission; original?: Original; barred: boolean; revoked: boolean; batches: number;
    hidden?: boolean; closed: number; generation: string; writer: string } = { barred: true, revoked: false, batches: 0,
    closed: 0, generation, writer: "first" };
  const roots = new Map([["thread", "ship"], ["second", "ship"], ["fleet", "ship"],
    ["alone", undefined], ["catalog", undefined], ["journey", "ship"], ["solo", undefined]]);
  // A fresh disposable writer places one talk per empty seat. The storage
  // callback opens that claim. The independently approved tool allows
  // a single follow-up generation on that conversation. Reopens own none.
  const placed = new Map<string, string | null>();
  const conversations = new Map<string, number>();
  const continuation = new Set<string>();
  const { limits, registry } = facts();
  let db: App["db"] | undefined;
  const input: AuthorityMount = {
    limits: () => limits,
    registry: () => registry,
    catalog: (_, chat) => chat ? "fleet" : "catalog",
    store(o) {
      if (o.user !== OWNER) return;
      if (o.session.startsWith("talk-")) {
        if (!db?.query("SELECT 1 FROM talk WHERE user=? AND id=? AND chat IS ?").get(o.user, o.session, o.chat ?? null)) return;
      } else if (!roots.has(o.session) || roots.get(o.session) !== o.chat) return;
      return o.chat ? "dock" : "store-" + o.session;
    },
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
  const areas = composition.areas.map(area => area.name !== "turn" ? area : { ...area, async mount(at: App) {
    await at.writes.run(db => {
      if (!db.query("SELECT 1 FROM sqlite_master WHERE name='effect_open'").get()) db.exec(EVIDENCE_STEP.sql);
      if (!db.query("SELECT 1 FROM sqlite_master WHERE name='trace_projection'").get()) db.exec(TRACE_STEP.sql);
    });
    db = at.db;
    bindAuthority(at, input);
    await area.mount!(at);
  } });
  const app = await bed.open({ areas, config: { lumiverse: { url: null, user: OWNER } } });
  const turns = composition.turns()!;
  await app.writes.run(db => {
    const store = turns.store.user(OWNER);
    if (!store.chat("ship")) store.createChat({ id: "ship" });
    for (const id of ["thread", "second", "alone"]) db.run(
      "INSERT OR IGNORE INTO talk(user,id,chat,opened) VALUES(?,?,?,?)", [OWNER, id, roots.get(id) ?? null, 30]);
  });
  await turns.chats.place(OWNER, "ship", { character: null, chat: { name: "Ship" } });
  const token = await app.auth.mintSession("web shell");
  const auth = app.auth.answer("page", token.token, "tcp")!;
  const authority = turns.authority!;
  const scope = await authority.read(auth, target, signal, async s => s);
  return { app, authority, env: turns.env, harness: turns.harness, auth, state, store: turns.store,
    port: turns.env.authority!, scope, placed, turns, model, continuation };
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
  const sent = new Map<string, StockTraceRecord[]>();
  const read = async ({ auth, authority, harness, app }: typeof first, chat: string | null, session: string) => {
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
    const wrongGrant = await authority.read(auth, thread, signal,
      s => harness.talks!.entryRange!(s, entry.id, "text", entry.revision, 0, 3));
    expect(wrongGrant.unavailable).toBe("forbidden");
    const range = await authority.read(auth, { ...thread, generation, entry: entry.id, rev: entry.revision,
      operation: "talk-entry", depth: "detail", field: "text" }, signal,
      s => harness.talks!.entryRange!(s, entry.id, "text", entry.revision, 0, 3));
    expect(range.text).toBe("bay");
    const selected: ReadTarget = { ...thread, kind: "run", id: run, run, generation, operation: "trace-page" };
    const pageOfTrace = await authority.read(auth, selected, signal, scope =>
      harness.watches.tracePage!({ scope, run, generation }, {}));
    expect(pageOfTrace.unavailable).toBeUndefined();
    expect(pageOfTrace.items.length).toBeGreaterThan(0);
    const delivered = sent.get(session);
    if (!delivered) throw Error("missing callbacks");
    expect(pageOfTrace.items.map(row => [row.seq, row.kind])).toEqual(delivered.map(row => [row.seq, row.event.kind]));
    expect(app.db.query("SELECT run, n FROM call WHERE user = ? AND run = ?").all(OWNER, run)).toEqual([{ run, n: 1 }]);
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
    const recovered = await authority.read(auth, { ...selected, operation: "stream", field: "text",
      depth: "detail", parts: [agent.id, call, attempt] }, signal, scope =>
      harness.watches.streamRange!({ scope, run, generation }, agent.id, call, attempt, "text", 0, 2));
    expect(recovered).toMatchObject({ text: chat ? "A1" : "B2", missing: [] });
    await expect(authority.read(auth, { ...selected, generation: "other" }, signal, async () => true)).rejects.toThrow();
    const catalog = await authority.read(auth, { chat, kind: "talks", id: chat ?? OWNER,
      operation: "talk-heads", depth: "summary" }, signal, scope => harness.talks!.heads!(OWNER, { chat, scope }, {}));
    expect(catalog.items.map(item => item.latestRun)).toContain(run);
    return head;
  };
  for (const session of ["thread", "alone"]) {
    const chat = session === "thread" ? "ship" : LIVE_JOBS;
    const active: LiveBatch[] = [];
    const held: LiveBatch[] = [];
    const denied: LiveBatch[] = [];
    let closed = false;
    const watch = (to: LiveBatch[]) => first.app.live.follow(chat, {
      writable: () => to === active || closed,
      take(batch) { to.push(batch); return true; },
    });
    const fast = watch(active);
    const slow = watch(held);
    const revoked = watch(denied);
    const trace = first.env.trace;
    const record = trace.record!;
    const stream = trace.stream!;
    const records: StockTraceRecord[] = [];
    sent.set(session, records);
    const calls = spyOn(first.turns.calls, "record");
    const ledger = spyOn(first.turns.ledger, "record");
    let pieces = 0;
    trace.record = item => {
      records.push(item);
      record(item);
      record(structuredClone(item));
    };
    trace.stream = piece => {
      pieces++;
      stream(piece);
      stream(structuredClone(piece));
      if (pieces === 2) stream({ ...piece, text: "hole", textAt: 10 });
    };
    try {
      await first.authority.post(first.auth, session, "bay", {
        progress() {}, content() {}, finish() {}, error(e) { throw Error(JSON.stringify({ session, e })); },
      }, signal, () => first.placed.set(session, null));
      closed = true;
      const events = active.flatMap(batch => batch.events);
      expect(records.length).toBeGreaterThan(0);
      expect(pieces).toBe(2);
      expect(events.filter(e => e.kind === "trace")).toHaveLength(records.length);
      expect(events.filter(e => e.kind === "delta")).toHaveLength(pieces);
      expect(calls.mock.calls.length).toBe(records.length);
      expect(ledger.mock.calls.length).toBe(records.length);
      expect(held).toHaveLength(0);
      slow.ready();
      const missing = active.flatMap(batch => batch.missed ?? []);
      const gap = events.filter(e => e.kind === "delta").at(-1)!.seq + 1;
      expect(missing).toEqual([{ from: gap, to: gap, run: records[0]!.run, generation: records[0]!.generation, agent: records[0]!.agent!.id }]);
      expect(held).toHaveLength(1);
      expect(held[0]?.missed).toEqual(missing[0]);
      expect(held[0]?.events.filter(e => e.kind === "delta")).toMatchObject([
        { data: { textAt: 0, text: session === "thread" ? "A1" : "B2" } },
      ]);
      expect(JSON.stringify(held)).not.toContain('"hole"');
      first.state.revoked = true;
      revoked.ready();
      expect(denied).toEqual([{ chat, events: [], missed: { from: events[0]!.seq, to: events.at(-1)!.seq } }]);
      await first.turns.calls.settled();
      expect(first.app.db.query("SELECT through FROM trace_projection WHERE user = ? AND run = ?")
        .get(OWNER, records[0]!.run)).toBeNull();
    } finally {
      first.state.revoked = false;
      fast.stop();
      slow.stop();
      revoked.stop();
      trace.record = record;
      trace.stream = stream;
      calls.mockRestore();
      ledger.mockRestore();
    }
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

test("authenticated trace callbacks account once and preserve repeated call sequences across reopen", async () => {
  // The ordinary mounted harness supplies real trace rows and text pieces.
  // Use their paired envelopes on the authenticated producer entry point.
  const model = scriptedModel([{ pieces: [{ text: "🌊" }, { text: "b" }] }], { contextWindow: 128_000, maxTokens: 4000 });
  const composition = compose({ resumeOnStart: false, fetch: async () => { throw Error("offline"); },
    harness: { models: { models: () => rigModels([model]), agentModel: async () => model.agentModel("off") } } });
  const source = await (await bed()).open({ areas: composition.areas, config: { lumiverse: { url: null, user: OWNER } } });
  const lane = composition.turns()!;
  const scope = { user: OWNER, chat: "ship", session: "thread" };
  await source.writes.run(() => lane.store.user(OWNER).createChat({ id: scope.chat }));
  await lane.chats.place(OWNER, scope.chat, { character: null, chat: { name: "Ship" } });
  const events = spyOn(lane.env.trace, "event");
  const pieces = spyOn(lane.env.trace, "delta");
  await lane.harness.talk!(scope, "assistant", "bay", {
    progress() {}, content() {}, finish() {}, error(e) { throw Error(JSON.stringify(e)); },
  }, signal);
  const records = events.mock.calls.map(([record]) => record);
  const slices = pieces.mock.calls.map(([piece]) => piece);
  events.mockRestore();
  pieces.mockRestore();
  await source.close();
  const { run, agent } = records.find(r => r.event.kind === "run_started")!;
  if (!agent) throw Error("agent");
  expect(slices.map(d => d.text).join("")).toBe("🌊b");
  const b = await bed();
  const first = await mounted(b);
  const live: LiveBatch[] = [];
  const watch = first.app.live.follow("ship", { take(batch) { live.push(batch); return true; } });
  let blocked = true;
  function delayed(batches: LiveBatch[]) {
    return first.app.live.follow("ship", {
      writable: () => !blocked,
      take(batch) { batches.push(batch); return true; },
    });
  }
  const held: LiveBatch[] = [];
  const denied: LiveBatch[] = [];
  const slow = delayed(held);
  const revoked = delayed(denied);
  const calls = spyOn(first.turns.calls, "record");
  const ledger = spyOn(first.turns.ledger, "record");
  const admission = { ...producer, run };
  const original = facts(first.scope.principal);
  const turn = await first.app.writes.run(() => first.store.user(OWNER).beginTurn({ chat: scope.chat, kind: "normal" }).id);
  const runScope = { ...scope, turn };
  const selected = { ...path, turn };
  first.state.admitted = { ...original, producer: admission, run, agent, actor: agent.id, traceAttempt: 1,
    scope: { ...original.scope, ...runScope, path: selected }, basis: { ...original.basis, scope: selected },
    origin: { ...work, run, session: scope.session }, use: { kind: "evidence", action: "publish", target: ref("entry") } };
  const marks = (app: App) => app.db.query("SELECT through FROM trace_projection WHERE user = ? AND run = ? ORDER BY through").all(OWNER, run);
  const rows = (app: App) => app.db.query("SELECT run, agent, n FROM call WHERE user = ? AND run = ?").all(OWNER, run);
  await first.authority.produce(admission, signal, async trusted => {
    const trace = first.env.trace;
    for (const record of records) {
      const { event } = record;
      if (event.kind === "tool_started" || event.kind === "tool_update" || event.kind === "tool_ended") throw Error("tool");
      const item = { ...record, scope: runScope, event, generation: trusted.generation, path: trusted.path, attempt: 1 };
      trace.record!(item);
      trace.record!(structuredClone(item));
      trace.event(record);
      if (event.kind !== "call_started") continue;
      let textAt = 0;
      for (const delta of [...slices, slices[0]!]) {
        if (delta === slices[0]) textAt = 0;
        const piece = { run, agent: agent.id, call: event.call, at: delta.at, text: delta.text!, textAt, scope: runScope,
          path: trusted.path, generation: trusted.generation, attempt: 1, fromSeq: record.seq, toSeq: record.seq };
        trace.stream!(piece);
        trace.stream!(structuredClone(piece));
        trace.delta(delta);
        textAt += piece.text.length;
      }
    }
    expect(marks(first.app)).toEqual([]);
    await trace.flush();
    expect(marks(first.app)).toEqual([{ through: records.length }]);
    blocked = false;
    slow.ready();
    expect(held).toHaveLength(1);
    expect(held[0]?.missed).toBeUndefined();
    expect(held[0]?.events.filter(e => e.kind === "delta")).toMatchObject([{ data: { textAt: 0, text: "🌊b" } }]);
    first.state.revoked = true;
    revoked.ready();
    expect(denied).toEqual([{ chat: scope.chat, events: [], missed: { from: 1, to: records.length + slices.length } }]);
  });
  await Promise.all([first.turns.calls.settled(), first.turns.ledger.settled()]);
  const callsKept = (app: App) => app.db.query("SELECT run, agent, call FROM turn_ledger_call WHERE user = ? AND turn = ?").all(OWNER, turn);
  expect(callsKept(first.app)).toEqual([{ run, agent: agent.id, call: 1 }]);
  const traces = live.flatMap(batch => batch.events.filter(e => e.kind === "trace"));
  const deltas = live.flatMap(batch => batch.events.filter(e => e.kind === "delta"));
  expect(rows(first.app)).toEqual([{ run, agent: agent.id, n: 1 }]);
  expect(traces).toHaveLength(records.length);
  expect(ledger.mock.calls.length).toBe(records.length);
  expect(calls.mock.calls.length).toBe(records.length);
  expect(deltas).toHaveLength(slices.length);
  expect(live.some(batch => batch.missed)).toBe(false);
  expect(first.turns.calls.held()).toEqual({ runs: 0, writes: 0 });
  expect(first.turns.trace.held()).toEqual({ runs: 0, folders: 0, writes: 0 });
  slow.stop();
  revoked.stop();
  watch.stop();
  calls.mockRestore();
  ledger.mockRestore();
  await first.app.close();
  const second = await mounted(b, undefined, "next");
  expect(callsKept(second.app)).toEqual([{ run, agent: agent.id, call: 1 }]);
  expect(rows(second.app)).toEqual([{ run, agent: agent.id, n: 1 }]);
  const fresh: LiveBatch[] = [];
  const after = second.app.live.follow(scope.chat, { take(batch) { fresh.push(batch); return true; } });
  second.state.admitted = { ...first.state.admitted, scope: { ...first.state.admitted.scope, generation: "next" } };
  await second.authority.produce(admission, signal, async trusted => {
    const trace = second.env.trace;
    const base = { scope: runScope, agent, run, path: trusted.path, generation: trusted.generation, attempt: 1, at: 4 };
    const start = { kind: "run_started", run: "talk", lead: agent.definition } satisfies StockTraceRecord["event"];
    trace.record!({ ...base, event: start, seq: 1, generation: account.generation });
    expect(fresh).toHaveLength(0);
    trace.record!({ ...base, event: start, seq: 1 });
    trace.record!({ ...base, event: { kind: "paused", call: 1 }, seq: 3 });
    trace.record!({ ...base, event: { kind: "resumed", call: 1, ms: 1 }, seq: 4 });
    trace.stream!({ ...base, agent: agent.id, fromSeq: 4, toSeq: 4, call: 1, text: "late", textAt: 0 });
    expect(fresh.flatMap(batch => batch.events.map(e => e.seq))).toEqual([1, 3, 4]);
    expect(fresh.flatMap(batch => batch.missed ?? [])).toEqual([2, 5].map(n =>
      ({ from: n, to: n, run, agent: agent.id, generation: "next" })));
    expect(JSON.stringify(fresh)).not.toContain("late");
    const ended = records.find(r => r.event.kind === "run_ended")?.event;
    if (ended?.kind !== "run_ended") throw Error("end");
    trace.record!({ ...base, event: ended, seq: 5 });
    trace.record!({ ...base, event: { kind: "resumed", call: 1, ms: 1 }, seq: 6 });
    trace.stream!({ ...base, agent: agent.id, fromSeq: 6, toSeq: 6, call: 1, thinking: "late", thinkingAt: 0 });
    expect(fresh.slice(-3)).toMatchObject([
      { events: [{ seq: 6, data: { event: { kind: "run_ended" } } }] },
      { events: [{ seq: 7, data: { event: { kind: "resumed", call: 1 } } }] },
      { events: [], missed: { from: 8, to: 8 } },
    ]);
    expect(second.turns.trace.held().runs).toBe(0);
    await trace.flush();
  });
  after.stop();
  const prior = [{ through: records.length }];
  expect(marks(second.app)).toEqual(prior);
  await second.app.close();

  // Re-admit the same producer after each interruption. The first generation
  // has a terminal marker, the second has the same raw ids but missed seq 2.
  const old = first.state.admitted;
  const next = second.state.admitted;
  const keyOf = (facts: Admission) => traceScope(facts, { scope: runScope, generation: facts.scope.generation, path: selected });
  const one = keyOf(old);
  const two = keyOf(next);
  expect(one).not.toBe(two);

  async function replay(owner: Awaited<ReturnType<typeof mounted>>, approved: Admission, beforeFlush?: () => void) {
    owner.state.admitted = approved;
    await owner.authority.produce(admission, signal, async trusted => {
      const trace = owner.env.trace;
      let seq = 0;
      for (const row of records) {
        const stamp = { ...row, scope: runScope, generation: trusted.generation, path: trusted.path, attempt: 1 };
        const { event } = row;
        if (event.kind === "tool_started" || event.kind === "tool_update" || event.kind === "tool_ended") throw Error("tool");
        if (approved === next && event.kind === "agent_started") {
          trace.record!({ ...stamp, seq: ++seq, event: { ...event, sent: [{ name: "chart", tokens: 5, from: "caller" }] } });
          // Two identical utterances at distinct source positions must both survive replay.
          const speech = { kind: "spoke", from: "owner", to: "crew", text: "wave", wait: false, wake: false, urgent: false } satisfies StockTraceRecord["event"];
          trace.record!({ ...stamp, seq: ++seq, event: speech });
          trace.record!({ ...stamp, seq: ++seq, event: speech });
        } else if (approved === next && event.kind === "call_ended") {
          trace.record!({ ...stamp, seq: ++seq, event: { ...event, usage: { ...event.usage, input: 91 } } });
        } else {
          trace.record!({ ...stamp, seq: ++seq, event });
        }
      }
      beforeFlush?.();
      await trace.flush();
    });
  }

  const failed = await mounted(b, undefined, "next");
  await failed.app.writes.run(db => db.exec(`
    CREATE TEMP TRIGGER stop_call BEFORE INSERT ON call BEGIN SELECT RAISE(ABORT,'interrupted'); END;
  `));
  await replay(failed, next);
  expect(rows(failed.app)).toHaveLength(1);
  expect(callsKept(failed.app)).toHaveLength(2);
  expect(marks(failed.app)).toEqual(prior);
  await failed.app.close();

  const interrupted = await mounted(b, undefined, "next");
  await interrupted.app.writes.run(db => db.exec(`
    CREATE TEMP TRIGGER stop_piece BEFORE UPDATE ON turn_ledger_piece BEGIN SELECT RAISE(ABORT,'interrupted'); END;
  `));
  await replay(interrupted, next);
  await Promise.all([interrupted.turns.calls.settled(), interrupted.turns.ledger.settled()]);
  expect(rows(interrupted.app)).toHaveLength(2);
  expect(callsKept(interrupted.app)).toHaveLength(2);
  expect(marks(interrupted.app)).toEqual(prior);
  await interrupted.app.close();

  const revokedAtFlush = await mounted(b, undefined, "next");
  await replay(revokedAtFlush, next, () => { revokedAtFlush.state.revoked = true; });
  expect(marks(revokedAtFlush.app)).toEqual(prior);
  await revokedAtFlush.app.close();

  const unmarked = await mounted(b, undefined, "next");
  await unmarked.app.writes.run(db => db.exec(`
    CREATE TEMP TRIGGER stop_mark BEFORE INSERT ON trace_projection BEGIN SELECT RAISE(ABORT,'interrupted'); END;
  `));
  await expect(replay(unmarked, next)).rejects.toThrow("interrupted");
  expect(rows(unmarked.app)).toHaveLength(2);
  expect(callsKept(unmarked.app)).toHaveLength(2);
  expect(marks(unmarked.app)).toEqual(prior);
  await unmarked.app.close();

  const repaired = await mounted(b, undefined, "next");
  const intake = spyOn(repaired.turns.calls, "record");
  await Promise.all([replay(repaired, next), replay(repaired, next)]);
  const pairedRows = records.map(row => ({ ...row, scope: runScope, generation: "next", path: selected }));
  await expect(repaired.turns.calls.readIn(pairedRows)).rejects.toThrow("forbidden");
  expect(intake.mock.calls.length).toBe(records.length + 2);
  intake.mockRestore();
  const both = [...prior, { through: records.length + 2 }];
  expect(marks(repaired.app)).toEqual(both);
  expect(rows(repaired.app)).toHaveLength(2);
  expect(callsKept(repaired.app)).toHaveLength(2);
  const { calls: usage, ledger: kept } = repaired.turns;
  const queries = spyOn(repaired.app.db, "query");
  expect(() => usage.ofTurns(OWNER, [turn])).toThrow("ambiguous");
  expect(() => usage.sentOfTurns(OWNER, [turn])).toThrow("ambiguous");
  await expect(kept.read(OWNER, scope.chat, turn)).rejects.toThrow("ambiguous");
  const earlier = await kept.read(OWNER, scope.chat, turn, one);
  const later = await kept.read(OWNER, scope.chat, turn, two);
  expect(earlier.pieces).toHaveLength(1);
  expect(later.pieces).toHaveLength(1);
  expect(earlier.pieces[0]!.id).not.toBe(later.pieces[0]!.id);
  expect(earlier.pieces[0]!.usage.input).toBe(usage.ofTurns(OWNER, [turn], one)[0]!.input);
  expect(earlier.usage.input).not.toBe(91);
  expect(later.pieces[0]!.usage.input).toBe(91);
  expect(later.usage.input).toBe(91);
  expect(usage.ofTurns(OWNER, [turn], two)).toMatchObject([{ input: 91 }]);
  expect(usage.sentOfTurns(OWNER, [turn], two)).toMatchObject([{ name: "chart" }]);
  expect(earlier.said).toEqual([]);
  expect(later.said.map(s => s.text)).toEqual(["wave", "wave"]);
  expect(repaired.app.db.query("SELECT source_seq FROM turn_ledger_speech WHERE trace_scope = ? ORDER BY seq").all(two))
    .toEqual([{ source_seq: 3 }, { source_seq: 4 }]);
  expect(() => kept.pieceOf(OWNER, turn, earlier.pieces[0]!.id)).toThrow("ambiguous");
  expect(kept.pieceOf(OWNER, turn, earlier.pieces[0]!.id, two)).toBeNull();
  expect(kept.pieceOf(OWNER, turn, later.pieces[0]!.id, two)).toMatchObject({ run, agent: agent.id });
  const statements = new Set(queries.mock.calls.map(([sql]) => sql).filter(sql =>
    sql.includes("AND trace_scope = ?") && sql.includes("turn IN (SELECT value FROM json_each(?))")));
  queries.mockRestore();
  // A time-ordered index on user alone would walk all the user's history.
  const plans = [...statements].flatMap(sql => repaired.app.db.query<{ detail: string }, null[]>("EXPLAIN QUERY PLAN " + sql)
    .all(...Array.from(sql.matchAll(/\?/g), () => null)).map(row => row.detail));
  for (const table of ["call", "agent_sent", "turn_ledger_piece", "turn_ledger_call", "turn_ledger_speech"]) {
    expect(plans).toContain(`SEARCH ${table} USING INDEX ${table}_turn (user=? AND turn=?)`);
  }
  expect(plans).toContain("SEARCH turn_ledger_piece USING INDEX turn_ledger_piece_id (user=? AND turn=? AND id=?)");
  expect(await usage.prune(OWNER, Number.MAX_SAFE_INTEGER, two)).toBe(2);
  expect(usage.keptOfTurn(OWNER, turn, one)).toBe(1);
  expect(usage.keptOfTurn(OWNER, turn, two)).toBe(0);
  await repaired.app.close();

  for (const approved of [next, old]) {
    const reopened = await mounted(b, undefined, approved.scope.generation);
    const observed = spyOn(reopened.turns.calls, "record");
    const batches: LiveBatch[] = [];
    const stop = reopened.app.live.follow(scope.chat, { take(batch) { batches.push(batch); return true; } });
    await replay(reopened, approved);
    expect(observed.mock.calls.length).toBe(0);
    expect(batches).toEqual([]);
    expect(marks(reopened.app)).toEqual(both);
    expect(rows(reopened.app)).toHaveLength(1);
    expect(callsKept(reopened.app)).toHaveLength(2);
    expect(reopened.turns.calls.sentOfTurns(OWNER, [turn], two)).toEqual([]);
    observed.mockRestore();
    stop.stop();
    await reopened.app.close();
  }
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
  }, undefined, true);
  await first.authority.post(first.auth, "thread", "bay", {
    progress() {}, content() {}, finish() {}, error(e) { throw Error(JSON.stringify(e)); },
  }, signal, () => first.placed.set("thread", null));
  expect(first.model.requests).toHaveLength(2);
  const completed = first.app.db.query<{ run: string; through: number }, [string]>(
    "SELECT run, through FROM trace_projection WHERE user = ?").all(OWNER);
  expect(completed).toHaveLength(1);
  expect(completed[0]!.through).toBeGreaterThan(2);
  expect(first.app.db.query("SELECT n FROM call WHERE user = ? AND run = ? ORDER BY n").all(OWNER, completed[0]!.run))
    .toEqual([{ n: 1 }, { n: 2 }]);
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

function assistant(owner: Awaited<ReturnType<typeof mounted>>) {
  const { app, auth, authority, placed } = owner;
  const routes = app.routes.fix();
  const completions: Promise<void>[] = [];
  const receipts: string[] = [];
  const post = authority.post.bind(authority);
  authority.post = (auth, session, message, sink, signal, stored) => {
    const result = post(auth, session, message, { ...sink, error(e) {
      throw Error(JSON.stringify({ chat: !!app.db.query("SELECT 1 FROM talk WHERE id=? AND chat IS NOT NULL").get(session), calls: owner.model.requests.length, e }));
    } }, signal, () => {
      receipts.push(session);
      placed.set(session, null);
      stored?.();
    });
    completions.push(result);
    return result;
  };
  type RoutesByIndex = ReturnType<typeof talkRoutes>;
  type Routes = RoutesByIndex[number];
  async function call<M extends "GET" | "POST", S extends string>(method: M, suffix: S, talk = "", query = {}, body?: unknown,
    abort = signal, entry = "") {
    const path = "/api/v1/talks" + suffix;
    const route = routes.get(path)!.get(method)!.route;
    if (!("handle" in route)) throw Error(path);
    const reply = await route.handle({ params: { talk, entry }, query, body, user: OWNER, auth, signal: abort });
    type Reply = RouteReply<S extends "" ? M extends "GET" ? RoutesByIndex[0] : RoutesByIndex[1]
      : Extract<Routes, { path: `/api/v1/talks${S}` }>>;
    function valid(value: unknown): value is Reply {
      const problems = replyProblems(app, method + " " + path, value);
      expect(problems).toEqual([]);
      return problems.length === 0;
    }
    const sent: unknown = JSON.parse(JSON.stringify(reply));
    if (!valid(sent)) throw Error(path);
    return sent;
  }
  return { call, completions, receipts };
}

test("mounted Assistant stores one post on each root and reads its indexed pages across reopen", async () => {
  const b = await bed();
  const first = await mounted(b);
  const { call, completions, receipts } = assistant(first);
  const sessions = new Map<string, string | null>();
  for (const chat of ["ship", null]) {
    const created = await call("POST", "", "", {}, { chat, message: "bay" });
    expect(created.talk).toMatchObject({ chat, first: "bay" });
    sessions.set(created.talk.id, chat);
    await completions.at(-1);
  }
  expect(receipts).toEqual([...sessions.keys()]);
  expect(first.model.requests).toHaveLength(2);
  await first.app.close();
  const reopened = await mounted(b);
  const read = assistant(reopened).call;
  for (const [session, chat] of sessions) {
    const list = await read("GET", "", "", { chat: chat ?? "none" });
    expect(list.items).toMatchObject([{ id: session, chat }]);
    const latest = await read("GET", "/:talk", session, { limit: 1 });
    // The rig timestamps its replies at zero. The user's entry has the
    // later timestamp and is the newest recorded item.
    expect(latest.entries).toMatchObject([{ kind: "user", text: "bay" }]);
    expect(latest.next).toBeTruthy();
    const older = await read("GET", "/:talk", session, { limit: 1, after: latest.next });
    expect(older.asOf).toBe(latest.asOf);
    expect(await read("GET", "/:talk", session, { limit: 1, before: latest.before })).toEqual(older);
    expect(older.entries).toMatchObject([{ kind: "agent", text: chat ? "A1" : "B2" }]);
    expect(older.entries[0]!.at).toBeLessThan(latest.entries[0]!.at);
    expect((await read("GET", "/:talk", session)).entries).toEqual([...older.entries, ...latest.entries]);
    const entry = latest.entries[0]!;
    const query = { revision: entry.revision, generation: older.pageGeneration, epoch: older.talk.epoch,
      from: 0, to: 3, field: "text" };
    const range = await read("GET", "/:talk/entries/:entry/range", session, query, undefined, signal, entry.id);
    expect(range.text).toBe("bay");
    const work = await read("GET", "/:talk/work", session);
    expect(work.ended).toBe(true);
    expect(work.unavailable).toBeUndefined();
    expect(work.high).toBe(work.seq);
    await expect(read("POST", "/:talk/stop", session, { op: "late", run: work.run, generation: work.generation,
      rev: latest.talk.rev, epoch: latest.talk.epoch })).rejects.toThrow("stale");
    await expect(read("POST", "/:talk/close", session)).rejects.toThrow("unavailable");
    let partial = await read("GET", "/:talk/work", session, { limit: 2 });
    expect(partial).toMatchObject({ seq: 2, unavailable: true, reason: "indexing" });
    expect(partial.next).toBeTruthy();
    await expect(read("GET", "/:talk/work", session, { limit: 2, after: partial.next + "a" })).rejects.toThrow("stale");
    for (let i = 0; i < work.seq && partial.next; i++) {
      const next = await read("GET", "/:talk/work", session, { limit: 2, after: partial.next });
      expect(next.asOf).toBe(partial.asOf);
      expect(next.seq).toBeGreaterThan(partial.seq);
      partial = next;
    }
    expect(partial).toMatchObject({ agents: work.agents, ended: true, seq: work.seq });
  }

  const session = receipts[0]!;
  const abort = new AbortController();
  const api = reopened.harness.evidence!;
  let details = 0;
  reopened.harness.evidence = { ...api, async range(...args) {
    const part = await api.range(...args);
    expect(part.unavailable).toBeUndefined();
    expect(part.field).toBe("event");
    details++;
    if (details === 1) abort.abort(Error("cancelled"));
    else await reopened.app.auth.endSession(reopened.auth.credential!.hash);
    return part;
  } };
  await expect(read("GET", "/:talk/work", session, {}, undefined, abort.signal)).rejects.toThrow("cancelled");
  expect(details).toBe(1);
  await expect(read("GET", "/:talk/work", session)).rejects.toThrow("stale");
  expect(details).toBe(2);
});

test("mounted Assistant retains a stored post after disconnect and serializes identical admissions", async () => {
  const owner = await mounted(await bed());
  const { harness } = owner;
  const { call, completions, receipts } = assistant(owner);
  const api = harness.talks!;
  const disconnected = new AbortController();
  let first = true;
  harness.talks = { ...api, async head(scope, budget) {
    if (first) {
      first = false;
      expect(receipts).toEqual(["thread"]);
      disconnected.abort(Error("disconnected"));
    }
    return api.head!(scope, budget);
  } };
  const post = (abort?: AbortSignal) => call("POST", "/:talk/messages", "thread", {}, { message: "bay" }, abort);
  const one = post(disconnected.signal);
  const two = post();
  await expect(one).rejects.toThrow("disconnected");
  expect((await two).talk.id).toBe("thread");
  await Promise.all(completions);
  expect(receipts).toEqual(["thread", "thread"]);
  expect(owner.model.requests).toHaveLength(2);
  const detail = await call("GET", "/:talk", "thread");
  expect(detail.entries.filter(e => e.kind === "user").map(e => e.text)).toEqual(["bay", "bay"]);
  await expect(post(disconnected.signal)).rejects.toThrow("disconnected");
  expect(completions).toHaveLength(2);
  await expect(call("POST", "/:talk/messages", "thread", {}, { message: "pier" })).rejects.toThrow("forbidden");
  expect(receipts).toHaveLength(2);
  expect(owner.model.requests).toHaveLength(2);
  const entry = detail.entries.find(item => item.kind === "user")!;
  let revoked = false;
  const old = harness.talks;
  harness.talks = { ...old, async entryRange(...args) {
    const part = await api.entryRange!(...args);
    expect(part.text).toBe("bay");
    await owner.app.auth.endSession(owner.auth.credential!.hash);
    revoked = true;
    return part;
  } };
  await expect(call("GET", "/:talk/entries/:entry/range", "thread", { field: "text", revision: entry.revision,
    generation: detail.pageGeneration, epoch: detail.talk.epoch, from: 0, to: 3 }, undefined, signal, entry.id)).rejects.toThrow("stale");
  expect(revoked).toBe(true);
});

test("mounted Assistant cleans up only an unadmitted opening and retains a lost receipt", async () => {
  const stop = new AbortController();
  let cancel = false;
  const owner = await mounted(await bed(), input => {
    const enroll = input.enroll!;
    input.enroll = async (request, signal) => {
      if (cancel) stop.abort(Error("cancelled"));
      return enroll(request, signal);
    };
  });
  const { app, harness } = owner;
  const { call, receipts, completions } = assistant(owner);
  const rows = () => app.db.query("SELECT id, chat, opened FROM talk WHERE user=? ORDER BY id").all(OWNER);
  const initial = rows();
  const create = (message: string, signal?: AbortSignal) =>
    call("POST", "", "", {}, { message, chat: "ship" }, signal);
  await expect(create("pier")).rejects.toThrow("forbidden");
  expect(rows()).toEqual(initial);
  cancel = true;
  await expect(create("bay", stop.signal)).rejects.toThrow("cancelled");
  await expect(create("bay", stop.signal)).rejects.toThrow("cancelled");
  cancel = false;
  expect(rows()).toEqual(initial);
  expect(receipts).toHaveLength(0);
  expect(owner.model.requests).toHaveLength(0);
  // Simulate loss at the outer side of the durable callback, before the
  // lane could deliver the acknowledgement to the caller.
  const post = harness.talk!;
  let kept = "";
  harness.talk = (scope, agent, text, sink, signal, options) =>
    post(scope, agent, text, sink, signal, { ...options, stored() {
      kept = scope.session;
      throw Error("lost");
    } });
  await expect(create("bay")).rejects.toThrow("unavailable");
  harness.talk = post;
  expect(kept).toBeTruthy();
  expect(rows()).toHaveLength(initial.length + 1);
  expect(owner.turns.talks.scopeOf(OWNER, kept)).toEqual({ user: OWNER, session: kept, chat: "ship" });
  const recovered = await call("GET", "/:talk", kept);
  expect(recovered.entries).toMatchObject([{ kind: "user", text: "bay" }]);
  expect(receipts).toHaveLength(0);
  expect(completions).toHaveLength(3);
  const after = rows();
  await expect(create("pier")).rejects.toThrow("forbidden");
  expect(rows()).toEqual(after);

  const disconnected = new AbortController();
  const api = harness.talks!;
  harness.talks = { ...api, async head(scope, budget) {
    disconnected.abort(Error("disconnected"));
    return api.head!(scope, budget);
  } };
  // The fixture's writer owns just one conversation per open seat.
  // Use a separate root to lose the HTTP reply after a delivered receipt.
  const openAlone = () => call("POST", "", "", {}, { message: "bay", chat: null }, disconnected.signal);
  await expect(openAlone()).rejects.toThrow("disconnected");
  harness.talks = api;
  await completions.at(-1);
  expect(receipts).toHaveLength(1);
  const admitted = receipts[0]!;
  expect(admitted).not.toBe(kept);
  const snapshot = rows();
  expect(snapshot).toHaveLength(after.length + 1);
  await expect(openAlone()).rejects.toThrow("disconnected");
  expect(rows()).toEqual(snapshot);
  expect(owner.turns.talks.scopeOf(OWNER, admitted)).toEqual({ user: OWNER, session: admitted });
  expect((await call("GET", "/:talk", kept)).entries).toEqual(recovered.entries);
  const delivered = await call("GET", "/:talk", admitted);
  expect(delivered.entries.filter(e => e.kind === "user")).toHaveLength(1);
  expect(delivered.entries.filter(e => e.kind === "agent")).toHaveLength(1);
  expect(owner.model.requests).toHaveLength(1);
});

test("mounted Assistant holds the next admission behind its busy owner and shares the indexed board", async () => {
  const hold = gate();
  const owner = await mounted(await bed(), undefined, account.generation, false, hold);
  const { harness, app, auth, model } = owner;
  const { call, completions, receipts } = assistant(owner);
  const post = () => call("POST", "/:talk/messages", "thread", {}, { message: "bay" });
  const started = Promise.withResolvers<void>();
  const send = harness.talk!;
  let sends = 0;
  harness.talk = (...args) => {
    if (++sends === 2) started.resolve();
    return send(...args);
  };
  try {
    await post();
    await model.received(1);
    const busy = await call("GET", "/:talk/work", "thread");
    if (!busy.run) throw Error("missing busy run");
    expect(busy.ended).toBe(false);
    expect(busy.unavailable).toBeUndefined();
    const board = app.routes.fix().get("/api/v1/runs/:run/board")!.get("GET")!.route;
    if (!("handle" in board)) throw Error("board");
    expect(await board.handle({ user: OWNER, auth, signal, params: { run: busy.run },
      query: { chat: "ship", session: "thread" }, body: undefined })).toMatchObject({
      runs: [{ run: busy.run, generation: busy.generation, what: "talk", state: "active", source: "live" }],
    });
    const next = post();
    await Promise.race([started.promise, next]);
    expect(sends).toBe(2);
    expect(receipts).toEqual(["thread"]);
    expect(model.requests).toHaveLength(1);
    hold.open();
    expect((await next).talk.id).toBe("thread");
    expect(receipts).toEqual(["thread", "thread"]);
    await Promise.all(completions);
    expect(model.requests).toHaveLength(2);
    const done = await call("GET", "/:talk/work", "thread");
    expect(done.run).not.toBe(busy.run);
    expect(done.ended).toBe(true);
    expect(done.unavailable).toBeUndefined();
    expect(app.db.query("SELECT run FROM call WHERE user=? AND run IN (?,?)").all(OWNER, busy.run, done.run)).toHaveLength(2);
  } finally {
    hold.open();
    await Promise.allSettled(completions);
    harness.talk = send;
  }
});
