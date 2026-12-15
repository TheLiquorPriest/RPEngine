// §5.revisions and §5.recovery. The existing app fixture mounts the actual
// lane without listening. The inventory holds the test writers through startup and drain.
import { afterEach, expect, spyOn, test } from "bun:test";
import type {
  AuthorityLease, Control, Delivery, OwnerCommand, Ref, StockTraceRecord, ToolAdmission, TrustedRunScope, WorkEvent,
} from "rp-harness/contract";
import { dirname, join } from "node:path";
import { lstat, mkdir } from "node:fs/promises";
import * as applicationAuthority from "../../src/turn/authority";
import type { RetentionConnect } from "../../src/turn/retention-install";
import { takeFolderLock } from "../../src/app/data-folder";
import { physicalOwner, type FileEnrollment } from "../../src/turn/retention-physical";
import type { PhysicalWriter, RetentionOwner } from "../../src/turn/retention-issuer";
import { admitBackup, mountRetention, type RetentionRoot } from "../../src/turn/retention";
import type { AppFile } from "../../src/app/update";
import { recoveryActivity } from "../../src/turn/area";
import type { Turns } from "../../src/turn/lane";
import { compose } from "../../src/app/compose";
import { rigModels, scriptedModel } from "rp-harness/testing/rig";
import { LIVE_JOBS, type App, type Area, type LiveBatch } from "../../src/app";
import { bindAuthority, type Admission, type ApprovalPlan, type AuthorityMount, type Held, type Original, type Producer, type ProducerCall, type ReadTarget, type RunnerHold } from "../../src/turn/authority";
import { observer } from "../../src/turn/authority/recovery";
import { bindCorrection, type CorrectionHold } from "../../src/turn/correction-reader";
import { EvidenceService } from "../../src/turn/evidence";
import { family } from "../../src/assistant/tools/revisions";
import { isRecord } from "../../src/shared/json";
import { replyProblems } from "../app/call";
import { traceScope } from "../../src/turn/trace-projection";
import { digest, same } from "../../src/turn/evidence/scope";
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

function placement(a: Admission): Held["provenance"] {
  const { scope, store, binding, eventDigest } = structuredClone(a);
  const { generation, chat, session } = scope;
  return (db, who, origin) => {
    if (!db.inTransaction || !same(scope, who) || store !== "dock" || session !== "thread" || chat !== "ship") return;
    if (origin.table === "effect_intent" || origin.table === "effect_receipt") {
      if (!binding || !same(binding.request, origin.value)) return;
    } else if (origin.table !== "event_inbox" || digest(origin.value) !== eventDigest) return;
    return { complete: true, sources: [{ chat, kind: "scope" }], peers: [{ store, generation, chat, session }] };
  };
}

type WriterState = { generation: string; grant: typeof account.grant; unavailable?: boolean };

async function mounted(
  bed: Bed,
  configure?: (input: AuthorityMount, at: App, turns: () => Turns | null) => void,
  options: {
    generation?: string; appFile?: AppFile; after?: Area; file?: RetentionRoot["file"]; retained?: ReadonlyMap<string, FileEnrollment>;
    pending?(app: App, state: WriterState, owner: RetentionOwner,
      after: Parameters<PhysicalWriter["pending"]>[1]): ReturnType<PhysicalWriter["pending"]>;
  } = {},
  tool = false,
  correction?: Parameters<typeof bindCorrection>[1],
) {
  const model = scriptedModel(tool ? [
    { pieces: [{ call: "todo", args: { items: [] } }] }, { pieces: [{ text: "B" }] },
  ] : [{ pieces: [{ text: "A" }, { text: "1" }] }, { pieces: [{ text: "B" }, { text: "2" }] }],
    { contextWindow: 128_000, maxTokens: 4000 });
  const state: WriterState & { admitted?: Admission; original?: Original; barred: boolean; revoked: boolean; batches: number;
    hidden?: boolean; closed: number; writer: string } = { barred: true, revoked: false, batches: 0,
    closed: 0, generation: options.generation ?? account.generation, grant: account.grant, writer: "first" };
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
    inventory: () => ({ scope: { ...account, generation: state.generation }, barred: state.barred, state: state.unavailable ? "unavailable" : "ready" }),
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
        provenance: () => undefined,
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
        provenance: state.admitted ? placement(state.admitted) : () => undefined,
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
  if (correction) roots.set("talk-preview", "ship");
  const retained = options.retained;
  const connect: RetentionConnect = async (at, stop) => {
    if (!retained) throw Error("missing inventory");
    configure?.(input, at, composition.turns);
    const owner = await physicalOwner(at, auth => auth === at.auth && auth.owner === OWNER && !state.unavailable
      ? { ...account, generation: state.generation, grant: state.grant } : undefined, {
      current: () => ({ scope: account, stamp: state.writer, stores: retained.size }),
      enrolled: file => [...retained.values()].find(item => item.file.dev === file.dev && item.file.ino === file.ino),
      original: () => undefined,
      async observe(hold) {
        const first = hold.current();
        if (!first?.barred) throw Error("missing held writer");
        const seat = input.seat({ user: OWNER, chat: first.chat, session: first.session });
        const initial = seat?.current();
        if (!seat || !initial || initial.store !== first.store || initial.generation !== first.scope.generation ||
          initial.attempt !== first.attempt) throw Error("missing seat");
        let closed = false;
        return {
          writer: {
            ...seat,
            current() {
              const held = hold.current();
              if (!closed && held && same(initial, seat.current())) return { ...initial, writer: held.writer };
            },
          },
          async pending(_, after) {
            if (closed || !hold.current()?.barred) throw Error("lost writer");
            state.batches++;
            return options.pending?.(at, state, owner, after) ?? { items: [], done: true };
          },
          close() { closed = true; },
        };
      },
      close: input.close,
    }, stop);
    return { owner, authority: input };
  };
  const composition = compose({ resumeOnStart: false, fetch: async () => { throw Error("offline"); },
    ...(retained && { retention: connect }),
    harness: { models: { models: () => rigModels([model]), agentModel: async () => model.agentModel("off") } } });
  const areas = composition.areas.map(area => area.name !== "turn" || retained ? area : { ...area, async mount(at: App) {
    configure?.(input, at, composition.turns);
    const file = options.file;
    if (file) {
      const owner = { user: OWNER, chat: "ship", session: "thread" };
      const writer = input.seat(owner)!;
      const { hold, enroll, close } = input;
      const retained = await mountRetention(at, {
        current: () => ({ scope: account, revision: "first", state: "ready" }),
        async *roots() {
          yield { owner, store: "dock", generation: account.generation, aliases: [], file, writer };
        },
        async *pending() { yield { keys: [], done: true }; },
        close,
      }, signal);
      Object.assign(input, retained);
      input.hold = async (...args) => {
        const held = await hold(...args);
        if (held) held.provenance = retained.provenance(held.provenance);
        return held;
      };
      input.enroll = async (...args) => {
        const held = await enroll?.(...args);
        if (held) held.provenance = retained.provenance(held.provenance);
        return held;
      };
    }
    const inventory = input.inventory;
    input.inventory = user => {
      const view = inventory(user);
      return { ...view, barred: view.barred || at.builds.barred };
    };
    bindAuthority(at, input);
    if (correction) bindCorrection(at, correction);
    await area.mount!(at);
  } });
  if (options.after) areas.push(options.after);
  const lock = retained && await takeFolderLock(bed.paths.root, "rpe serve", { waitMs: 0 });
  if (lock) areas.unshift({ name: "folder", stopping: () => lock.release() });
  const app = await bed.open({ areas, appFile: options.appFile, config: { lumiverse: { url: null, user: OWNER } } })
    .catch(error => { lock?.release(); throw error; });
  const turns = composition.turns()!;
  if (!retained) await app.writes.run(db => {
    const store = turns.store.user(OWNER);
    if (!store.chat("ship")) store.createChat({ id: "ship" });
    for (const id of ["thread", "second", "alone", ...(correction ? ["talk-preview"] : [])]) db.run(
      "INSERT OR IGNORE INTO talk(user,id,chat,opened) VALUES(?,?,?,?)", [OWNER, id, roots.get(id) ?? null, 30]);
  });
  const folders = await turns.chats.place(OWNER, "ship", { character: null, chat: { name: "Ship" } });
  const { created, seed } = turns.store.user(OWNER).chat("ship")!;
  const chatPlacement = { character: folders.character, folder: folders.chat, created, seed };
  const token = await app.auth.mintSession("web shell");
  const auth = app.auth.answer("page", token.token, "tcp")!;
  const authority = turns.authority!;
  const scope = await authority.read(auth, target, signal, async s => s);
  return { app, authority, lane: turns.lane, env: turns.env, harness: turns.harness, auth, state, store: turns.store,
    port: turns.env.authority!, scope, placed, turns, model, continuation, placement: chatPlacement };
}

async function bed() {
  const b = await makeBed();
  beds.push(b);
  return b;
}

function fileEnrollment(session: string, file: FileEnrollment["file"], placement: FileEnrollment["placement"]): FileEnrollment {
  const chat = session === "thread" || session === "fleet" ? "ship" : undefined;
  const aliases = session === "fleet" ? ["second", "thread"] : chat ? ["second"] : [];
  return {
    scope: structuredClone(account), session, file, chat, placement, store: chat ? "dock" : "store-" + session,
    earlier: false, attempt: "one", history: [], members: aliases.length + 1,
    origin: session === "catalog" || session === "fleet" ? { kind: "catalog" } : { kind: "talk", opened: 30 },
    async aliases(after, rows) {
      const remaining = aliases.filter(id => !after || id > after);
      return { items: remaining.slice(0, rows).map(session => ({ session, origin: { kind: "talk", opened: 30 } })),
        done: remaining.length <= rows };
    },
  };
}

async function retainedFiles(b: Bed) {
  const seed = await mounted(b);
  const locations = new Map<string, string>();
  try {
    for (const session of ["thread", "alone", "catalog"]) {
      const chat = { user: OWNER, chat: "ship" };
      const file = await seed.env.durable!.file(session === "thread" ? chat : { user: OWNER, session });
      if (session === "thread") await seed.harness.sessions.opensWith({ ...chat, session }, session);
      else {
        await mkdir(dirname(file), { recursive: true });
        expect((await seed.harness.sessions.copyStore(chat, file)).copied).toBeTrue();
      }
      locations.set(session, file);
    }
  } finally {
    await seed.app.close();
  }
  const files = new Map<string, FileEnrollment>();
  for (const [session, path] of locations) {
    const { dev, ino } = await lstat(path, { bigint: true });
    files.set(session, fileEnrollment(session, { dev, ino }, session === "thread" ? seed.placement : null));
  }
  return files;
}

test("the installed writer guards independent runner holds on chat and chatless Talk through reopen", async () => {
  const b = await bed();
  const retained = await retainedFiles(b);
  let releases = 0;
  let foreign = false;
  let withdraw = false;
  const bound = spyOn(applicationAuthority, "bindAuthority");
  let binding: AuthorityMount | undefined;
  let current: Parameters<AuthorityMount["work"]>[0];
  const first = await mounted(b, input => {
    const work = input.work;
    input.work = read => {
      current = read;
      return work(read);
    };
    const issue = input.enroll!;
    input.enroll = async (request, signal) => {
      const issued = await issue(request, signal);
      if (!issued) return;
      const { scope, store } = structuredClone(request);
      const { generation, session, chat } = scope;
      return {
        ...issued,
        provenance: (db, who, origin) => {
          if (!db.inTransaction || !same(who, scope) || origin.table !== "event_inbox"
            || origin.value.work.run !== request.run || origin.value.sourceStore !== store) return;
          if (withdraw) state.revoked = true;
          return { complete: true, sources: [], peers: [{ store: foreign ? "absent" : store, generation, session, chat }] };
        },
        release() { releases++; issued.release(); },
      };
    };
  }, { retained }).finally(() => {
    binding = bound.mock.calls[0]?.[1];
    bound.mockRestore();
  });
  const { app, authority, auth, state } = first;
  expect(state.batches).toBe(3);
  expect(await app.builds.recoveryWork()).toBe("idle");
  const hold = { id: "activity", until: app.now() + app.config.service.managerStopMs };
  const observed: RunnerHold[] = [];
  const posts = new Map<string, { run: string; generation: string; partition: string }>();
  if (!binding?.enroll) throw Error("missing installed enrollment");
  const enroll = binding.enroll;
  binding.enroll = async (request, signal) => {
    const runner = await enroll(request, signal);
    if (!runner) return;
    observed.push(runner);
    try {
      expect(await app.builds.busy()).toBe(1);
      expect(await app.builds.recoveryWork(hold)).toBe("busy");
      const { scope, store, run } = request;
      const { generation, chat, session } = scope;
      const event: WorkEvent = { id: "entry", sourceStore: store, generation, seq: "1", scope: scope.path,
        work: { ...work, run }, kind: "progress", at: 50, audience: [scope.principal], rev: "1" };
      await app.writes.run(db => {
        const origin = { table: "event_inbox", value: event } as const;
        if (withdraw) {
          expect(runner.provenance(db, scope, origin)).toBeUndefined();
          expect(state.revoked).toBeTrue();
          state.revoked = false;
          expect(runner.current(db)).toBeUndefined();
          return;
        }
        posts.set(session, { run, generation, partition: traceScope(request, { scope, path: scope.path, generation }) });
        expect(runner.provenance(db, scope, origin)?.sources).toEqual([{ chat, kind: "session", item: session }]);
        expect(runner.provenance(db, { ...scope, principal: "other" }, origin)).toBeUndefined();
        foreign = true;
        expect(runner.provenance(db, scope, origin)).toBeUndefined();
        foreign = false;
      });
      return runner;
    } catch (error) {
      runner.release();
      throw error;
    }
  };
  const originals = new Map<string, Admission>();
  const records: StockTraceRecord[] = [];
  const record = first.env.trace.record!;
  first.env.trace.record = item => {
    const facts = current()?.facts;
    if (facts && !originals.has(facts.scope.session)) originals.set(facts.scope.session, facts);
    records.push(structuredClone(item));
    record(item);
  };
  try {
    for (const session of ["thread", "alone"]) {
      await authority.post(auth, session, "bay", {
        progress() {}, content() {}, finish() {}, error(e) { throw Error(JSON.stringify(e)); },
      }, signal, () => first.placed.set(session, null));
    }
  } finally { first.env.trace.record = record; }
  expect(first.model.requests).toHaveLength(2);
  expect(observed).toHaveLength(2);
  withdraw = true;
  await expect(authority.post(auth, "thread", "bay", {
    progress() {}, content() {}, finish() {}, error(e) { throw Error(JSON.stringify(e)); },
  }, signal)).rejects.toThrow("forbidden");
  expect(first.model.requests).toHaveLength(2);
  expect(observed).toHaveLength(3);
  for (const runner of observed) {
    expect(runner.current(app.db)).toBeUndefined();
    runner.release();
  }
  expect(releases).toBe(3);
  expect(await app.builds.recoveryWork(hold)).toBe("idle");
  expect(app.builds.held(hold.id)).toBeTrue();
  state.writer = "withdrawn";
  expect(app.builds.held(hold.id)).toBeFalse();
  app.builds.release(hold.id);
  expect(await app.builds.recoveryWork()).toBe("unknown");
  expect(await app.builds.busy()).toBe(1);
  await app.close();
  expect(state.closed).toBe(1);
  expect(await app.builds.recoveryWork()).toBe("unknown");
  const next = await mounted(b, undefined, { retained });
  const readBoard = async ({ app, auth }: typeof first, session: string) => {
    const board = app.routes.fix().get("/api/v1/runs/:run/board")?.get("GET")?.route;
    if (!board || "raw" in board) throw Error("missing route");
    const { run, generation } = posts.get(session)!;
    const query = { session, generation, chat: session === "thread" ? "ship" : undefined };
    return board.handle({ auth, user: OWNER, signal, body: undefined, params: { run }, query });
  };
  for (const session of ["thread", "alone"]) {
    const thread = { ...target, chat: session === "thread" ? "ship" : null, session, id: session };
    const page = await next.authority.read(next.auth, thread, signal, scope => next.harness.talks!.page!(scope, {}));
    expect(page.items.some(item => item.role === "user")).toBeTrue();
    const { run, partition } = posts.get(session)!;
    expect(next.app.db.query(`SELECT c.n FROM call c JOIN trace_projection p
      ON p.user=c.user AND p.run=c.run AND p.trace_scope=c.trace_scope
      WHERE c.user=? AND c.run=? AND c.trace_scope=? AND p.through>0`).all(OWNER, run, partition)).toEqual([{ n: 1 }]);
  }
  expect(next.app.db.query("SELECT 1 FROM evidence_unplaced WHERE user=?").get(OWNER)).toBeNull();
  expect(next.model.requests).toHaveLength(0);
  expect(await next.app.builds.recoveryWork()).toBe("idle");
  await expect(readBoard(next, "thread")).rejects.toMatchObject({ status: 503 });
  await next.app.close();

  // A thread grant alone cannot identify the chat's aggregate. The same
  // physical store now has an independently issued catalog and two members.
  const catalogs = new Map(retained);
  const seed = retained.get("thread")!;
  catalogs.set("fleet", fileEnrollment("fleet", seed.file, seed.placement));
  catalogs.delete("thread");
  const restored = await mounted(b, undefined, { retained: catalogs });
  const calls = spyOn(restored.turns.calls, "record");
  const ledger = spyOn(restored.turns.ledger, "record");
  try {
    const second = { ...target, session: "second", id: "second" };
    expect(await restored.authority.read(restored.auth, second, signal, async scope => scope.session)).toBe("second");
    for (const session of ["thread", "alone"]) {
      const { run, generation, partition } = posts.get(session)!;
      const feed = records.filter(item => item.run === run && item.scope.session === session);
      const ended = feed.find(item => item.event.kind === "call_ended")?.event;
      if (ended?.kind !== "call_ended") throw Error("missing call");
      const original = originals.get(session);
      if (!original?.producer || !original.enrollment) throw Error("missing enrollment");
      // The original writer no longer holds this file. A repeated submission
      // cannot enter the callback while the current reader can recover history.
      expect(original.enrollment.request).toMatchObject({ run, scope: { session, generation } });
      restored.state.admitted = original;
      let entered = false;
      await expect(restored.authority.produce(original.producer, signal, async () => {
        entered = true;
        for (const item of feed) restored.env.trace.record!(item);
      })).rejects.toThrow("forbidden");
      expect(entered).toBeFalse();
      const history = { runs: [{ run, generation, source: "history", state: "ended", what: "talk" }], gaps: [],
        rows: feed.map(item => ({ run, generation, seq: item.seq, kind: item.event.kind })) };
      expect(await readBoard(restored, session)).toMatchObject(history);
      expect(await readBoard(restored, session)).toMatchObject(history);
      expect(restored.app.db.query(`SELECT c.n, c.input, c.output, p.through FROM call c JOIN trace_projection p
        ON p.user=c.user AND p.run=c.run AND p.trace_scope=c.trace_scope
        WHERE c.user=? AND c.run=? AND c.trace_scope=?`).all(OWNER, run, partition))
        .toEqual([{ n: 1, input: ended.usage.input, output: ended.usage.output, through: feed.at(-1)!.seq }]);
    }
    expect(calls.mock.calls).toHaveLength(0);
    expect(ledger.mock.calls).toHaveLength(0);
  } finally {
    calls.mockRestore();
    ledger.mockRestore();
  }
  expect(restored.model.requests).toHaveLength(0);
  expect(await restored.app.builds.recoveryWork()).toBe("idle");
});

test("the installed writer releases revoked, replaced and cancelled enrollments once before dispatch", async () => {
  const b = await bed();
  const retained = await retainedFiles(b);
  let released = 0;
  let mode = "";
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  let missing = false;
  const first = await mounted(b, input => {
    const seat = input.seat;
    input.seat = owner => {
      const writer = seat(owner);
      if (writer) return { ...writer, current: () => missing ? undefined : writer.current() };
    };
    const issue = input.enroll!;
    input.enroll = async (request, signal) => {
      const held = await issue(request, signal);
      if (!held) return;
      const read = held.current;
      if (mode === "missing") missing = true;
      if (mode === "pending") {
        entered.resolve();
        await resume.promise;
      }
      if (mode === "replaced") request.writer = "replacement";
      if (mode === "cancelled") abort.abort();
      return {
        ...held,
        current(db) {
          if (mode === "failed") throw Error("lost reader");
          return read(db);
        },
        release() { released++; held.release(); },
      };
    };
  }, { retained });
  let abort = new AbortController();
  const send = () => first.authority.post(first.auth, "thread", "bay", {
    progress() {}, content() {}, finish() {}, error(e) { throw Error(JSON.stringify(e)); },
  }, abort.signal);
  mode = "pending";
  const sending = send();
  try {
    await Promise.race([sending, entered.promise]);
    expect(await first.app.builds.recoveryWork()).toBe("busy");
    first.state.revoked = true;
  } finally {
    resume.resolve();
  }
  await expect(sending).rejects.toThrow();
  expect(released).toBe(1);
  first.state.revoked = false;
  for (mode of ["failed", "replaced", "cancelled"]) await expect(send()).rejects.toThrow();
  expect(released).toBe(4);
  expect(await first.app.builds.recoveryWork()).toBe("idle");
  mode = "missing";
  abort = new AbortController();
  await expect(send()).rejects.toThrow();
  expect(released).toBe(5);
  expect(first.model.requests).toHaveLength(0);
  expect(await first.app.builds.recoveryWork()).toBe("unknown");
});

test("the installed writer keeps recovery closed through service return", async () => {
  const b = await bed();
  const retained = await retainedFiles(b);
  let returning = true;
  const appFile: AppFile = {
    path: join(b.root, "app.js"), service: async () => true, returning: () => returning,
    restart() { throw Error("unexpected"); }, async buildOf() { throw Error("unexpected"); },
    async startsOn() { throw Error("unexpected"); }, async settings() { throw Error("unexpected"); },
    async sleep() { throw Error("unexpected"); },
  };
  const after: Area = { name: "return", async mount({ builds }) {
    expect(builds.barred).toBeTrue();
    expect(await builds.busy()).toBe(1);
    expect(await builds.recoveryWork()).toBe("unknown");
    returning = false;
  } };
  const { app, authority } = await mounted(b, undefined, { retained, appFile, after });
  expect(authority.current()).toEqual(account);
  expect(await app.builds.busy()).toBe(0);
  expect(await app.builds.recoveryWork()).toBe("idle");
  await app.close();
  expect(await app.builds.busy()).toBe(1);
  expect(await app.builds.recoveryWork()).toBe("unknown");
});

function returningFile(b: Bed, returning: () => boolean): AppFile {
  return {
    path: join(b.root, "app.js"), service: async () => true, returning,
    restart() { throw Error("unexpected"); }, async buildOf() { throw Error("unexpected"); },
    async startsOn() { throw Error("unexpected"); }, async settings() { throw Error("unexpected"); },
    async sleep() { throw Error("unexpected"); },
  };
}

test("the installed return walks every writer behind the gate and admits only after release", async () => {
  const b = await bed();
  const retained = await retainedFiles(b);
  let returning = true;
  let lane!: () => Turns | null;
  let walked = 0;
  let physical!: RetentionOwner;
  let admitted = 0;
  const after: Area = { name: "return", async mount(app) {
    const { builds } = app;
    const turns = lane()!;
    const authority = turns.authority!;
    expect(walked).toBe(retained.size);
    expect(() => physical.opened()).toThrow("unresolved");
    expect(authority.current()).toEqual(account);
    expect(turns.env.authority!.inventory(account)).toBe("ready");
    expect(builds.barred).toBeTrue();
    expect(builds.maintenance).toBeTrue();
    const token = await app.auth.mintSession("web shell");
    const auth = app.auth.answer("page", token.token, "tcp")!;
    await expect(authority.read(auth, target, signal, async () => ++admitted)).rejects.toThrow("unavailable");
    await expect(authority.post(auth, "thread", "bay", {
      progress() {}, content() {}, finish() {}, error(e) { throw Error(JSON.stringify(e)); },
    }, signal, () => { admitted++; })).rejects.toThrow("unavailable");
    const hold = { id: "competing", until: app.now() + app.config.service.managerStopMs };
    expect(await builds.recoveryWork(hold)).toBe("unknown");
    expect(builds.held(hold.id)).toBeFalse();
    expect((await builds.restartHere()).restart).toBe("none");
    expect((await builds.arrived("other", true)).taken).toBeFalse();
    await expect(admitBackup(app)).rejects.toThrow();
    expect(builds.barred).toBeTrue();
    returning = false;
  } };
  const ready = await mounted(b, (_, __, turns) => { lane = turns; }, {
    retained, after, appFile: returningFile(b, () => returning),
    async pending(app, _, owner) {
      physical = owner;
      expect(() => owner.opened()).toThrow("unresolved");
      walked++;
      expect(app.builds.barred).toBeTrue();
      expect(lane()!.authority!.current()).toBeUndefined();
      expect(await app.builds.recoveryWork()).toBe("unknown");
      return { items: [], done: true };
    },
  });
  const { app, authority, auth } = ready;
  expect(admitted).toBe(0);
  expect(ready.model.requests).toHaveLength(0);
  expect(() => physical.opened()).toThrow("unresolved");
  expect(app.builds.barred).toBeFalse();
  expect(await authority.read(auth, target, signal, async () => ++admitted)).toBe(1);
  const hold = { id: "new", until: app.now() + app.config.service.managerStopMs };
  expect(await app.builds.recoveryWork(hold)).toBe("idle");
  expect(app.builds.held(hold.id)).toBeTrue();
  expect(app.builds.inventoryStartup).toBe("blocked");
  await expect(authority.read(auth, target, signal, async () => ++admitted)).rejects.toThrow();
  app.builds.release(hold.id);
  await app.close();
  expect(ready.state.closed).toBe(1);
  expect(admitted).toBe(1);
});

test.each(["replacement", "cleared", "interrupted", "shutdown", "admission", "grant", "generation", "missing", "pending", "partial"])(
  "the installed return refuses lost startup proof (%s)", async failure => {
    const b = await bed();
    const retained = await retainedFiles(b);
    let returning = true;
    const appFile = returningFile(b, () => returning);
    let walked = false;
    let continued = false;
    let closed = 0;
    let reached = false;
    let stopped!: AbortSignal;
    const after: Area = { name: "return", mount() { reached = true; } };
    await expect(mounted(b, (input, app) => {
      stopped = app.builds.stopping;
      input.close = async () => { closed++; };
    }, { retained, appFile, after, async pending(app, state, _, cursor) {
      walked = true;
      if (failure === "replacement") appFile.returning = () => true;
      if (failure === "cleared") returning = false;
      if (failure === "interrupted") {
        returning = false;
        void app.builds.barred;
        returning = true;
      }
      if (failure === "shutdown") app.builds.close();
      if (failure === "admission") app.builds.admitted();
      if (failure === "grant") state.grant = ref("another");
      if (failure === "generation") state.generation = "another";
      if (failure === "missing") state.unavailable = true;
      if (failure === "pending" || failure === "partial") {
        if (!cursor) return { items: [{ op: "unknown", index: 1 }], done: false };
        continued = cursor.op === "unknown" && cursor.index === 1;
        if (failure === "partial") return { items: [], done: false };
      }
      return { items: [], done: true };
    } })).rejects.toThrow();
    expect(walked).toBeTrue();
    if (failure === "pending" || failure === "partial") expect(continued).toBeTrue();
    expect(reached).toBeFalse();
    expect(stopped.aborted).toBeTrue();
    expect(closed).toBe(1);
  },
);

test.each(["grant", "activity", "transaction"])("the installed return rechecks the physical owner at open (%s)", async change => {
  const b = await bed();
  const retained = await retainedFiles(b);
  let pages = 0;
  let attempted = false;
  let accepted = false;
  let reached = false;
  await expect(mounted(b, undefined, {
    retained, appFile: returningFile(b, () => true),
    after: { name: "return", mount() { reached = true; } },
    async pending(app, state, owner) {
      if (++pages === retained.size) {
        const open = owner.opened;
        owner.opened = () => {
          attempted = true;
          if (change === "grant") state.grant = ref("withdrawn");
          if (change === "activity") app.builds.admitted();
          if (change === "transaction") app.db.transaction(open)();
          else open();
          accepted = true;
        };
      }
      return { items: [], done: true };
    },
  })).rejects.toThrow("unresolved");
  expect(attempted).toBeTrue();
  expect(accepted).toBeFalse();
  expect(reached).toBeFalse();
});

test("the installed return cannot borrow a recovery hold, Update or a late return flag", async () => {
  const b = await bed();
  const retained = await retainedFiles(b);
  const seen: string[] = [];
  let returning = false;
  let reached = false;
  await expect(mounted(b, undefined, {
    retained, appFile: returningFile(b, () => returning),
    after: { name: "return", mount() { reached = true; } },
    async pending({ builds, now, config }) {
      seen.push(builds.inventoryStartup);
      const hold = builds.recoveryWork({ id: "other", until: now() + config.service.managerStopMs });
      if (builds.barred) seen.push(builds.inventoryStartup);
      await hold;
      seen.push(builds.inventoryStartup);
      const update = builds.arrived(null);
      if (builds.maintenance) seen.push(builds.inventoryStartup);
      await update;
      seen.push(builds.inventoryStartup);
      returning = true;
      if (builds.barred) seen.push(builds.inventoryStartup);
      return { items: [], done: true };
    },
  })).rejects.toThrow("unresolved");
  expect(seen).toEqual(["open", "blocked", "open", "blocked", "open", "blocked"]);
  expect(reached).toBeFalse();
});

test("the installed return checks the original grant again after inventory open", async () => {
  const b = await bed();
  const retained = await retainedFiles(b);
  const bound = spyOn(applicationAuthority, "bindAuthority");
  let wrapped = false;
  let opened = false;
  let reached = false;
  try {
    await expect(mounted(b, undefined, {
      retained, appFile: returningFile(b, () => true),
      after: { name: "return", mount() { reached = true; } },
      async pending(_, state) {
        if (wrapped) return { items: [], done: true };
        wrapped = true;
        const binding = bound.mock.calls[0]![1];
        const open = binding.open;
        binding.open = () => {
          open();
          opened = true;
          state.grant = ref("withdrawn");
        };
        return { items: [], done: true };
      },
    })).rejects.toThrow();
  } finally {
    bound.mockRestore();
  }
  expect(opened).toBeTrue();
  expect(reached).toBeFalse();
});

test("the installed return cannot use a barred view as proof that an unrelated inventory opened", async () => {
  const b = await bed();
  let reached = false;
  await expect(mounted(b, undefined, {
    appFile: returningFile(b, () => true),
    after: { name: "return", mount() { reached = true; } },
  })).rejects.toThrow("unresolved");
  expect(reached).toBeFalse();
});

test("the installed writer keeps recovery closed under the service return gate after activation", async () => {
  const b = await bed();
  const retained = await retainedFiles(b);
  let returning = false;
  const appFile: AppFile = {
    path: join(b.root, "app.js"), service: async () => true, returning: () => returning,
    restart() { throw Error("unexpected"); }, async buildOf() { throw Error("unexpected"); },
    async startsOn() { throw Error("unexpected"); }, async settings() { throw Error("unexpected"); },
    async sleep() { throw Error("unexpected"); },
  };
  const { app, authority, auth } = await mounted(b, undefined, {
    retained, appFile, async pending(_, __, owner) {
      expect(() => owner.opened()).toThrow("unresolved");
      return { items: [], done: true };
    },
  });
  returning = true;
  expect(app.builds.barred).toBeTrue();
  expect(await app.builds.busy()).toBe(1);
  expect(await app.builds.recoveryWork()).toBe("unknown");
  await expect(authority.read(auth, target, signal, async () => true)).rejects.toThrow();
  returning = false;
  expect(authority.current()).toEqual(account);
  expect(await app.builds.busy()).toBe(0);
  expect(await app.builds.recoveryWork()).toBe("idle");
  await app.close();
  expect(await app.builds.busy()).toBe(1);
  expect(await app.builds.recoveryWork()).toBe("unknown");
});

test("the installed inventory gates observations, holds and ordinary restarts until close", async () => {
  const b = await bed();
  let restarts = 0;
  const { app, state, authority, auth, harness } = await mounted(b, (input, at) => {
    const walk = input.pending;
    input.pending = async function* (...args) {
      expect(await at.builds.recoveryWork()).toBe("busy");
      yield* walk(...args);
    };
  }, { appFile: {
    path: join(b.root, "app.js"), service: async () => true, restart: () => { restarts++; },
    async buildOf() { throw Error("unexpected"); }, async startsOn() { throw Error("unexpected"); },
    async settings() { throw Error("unexpected"); }, async sleep() { throw Error("unexpected"); },
  } });
  const { builds } = app;
  const hold = { id: "held", until: app.now() + app.config.service.managerStopMs };
  expect(authority.current()).toEqual(account);
  expect(harness.activity?.(account)).toMatchObject({ state: "unknown", reason: "unresolved" });
  expect(await builds.recoveryWork()).toBe("idle");
  expect(builds.barred).toBeFalse();
  await authority.read(auth, target, signal, async () => {
    expect(await builds.recoveryWork()).toBe("busy");
    expect(await builds.recoveryWork(hold)).toBe("busy");
    expect(builds.barred).toBeFalse();
  });
  expect(await builds.recoveryWork(hold)).toBe("idle");
  expect(builds.held(hold.id)).toBeTrue();
  expect(harness.activity?.(account)).toMatchObject({ state: "idle" });
  await expect(authority.read(auth, target, signal, async () => true)).rejects.toThrow();
  expect((await builds.restartHere()).restart).toBe("none");
  state.unavailable = true;
  expect(builds.held(hold.id)).toBeFalse();
  builds.release(hold.id);
  expect(await builds.recoveryWork()).toBe("unknown");
  expect(await builds.recoveryWork(hold)).toBe("unknown");
  expect(builds.barred).toBeFalse();
  await builds.restartHere();
  await builds.drained();
  expect(restarts).toBe(0);
  state.unavailable = false;
  expect(await builds.recoveryWork()).toBe("idle");
  await builds.restartHere();
  await builds.drained();
  expect(restarts).toBe(1);
  expect(builds.barred).toBeTrue();
  await app.close();
  expect(state.closed).toBe(1);
  expect(authority.current()).toBeUndefined();
  expect(harness.activity?.(account)).toMatchObject({ state: "unknown", reason: "closed" });
  expect(await builds.recoveryWork()).toBe("unknown");
});

test("losing the inventory at the final live count cannot certify idle", async () => {
  let sampled = false;
  const { app } = await mounted(await bed(), (input, at) => {
    const inventory = input.inventory;
    input.inventory = user => {
      const view = inventory(user);
      if (at.builds.barred) sampled = true;
      else if (sampled) return { ...view, state: "unavailable" };
      return view;
    };
  });
  expect(await app.builds.recoveryWork()).toBe("unknown");
  expect(sampled).toBeTrue();
});

test("a paired job probe uses only the installed owner's index, including on reopen", async () => {
  const b = await bed();
  const { app, harness } = await mounted(b);
  const jobs = spyOn(harness.jobs, "list");
  const live = spyOn(harness.live, "running");
  try {
    await app.writes.run(db => {
      db.run("INSERT INTO job(user,id,state) VALUES(?,?,?)", ["other", "waiting", "queued"]);
      db.run("INSERT INTO job(user,id,state) VALUES(?,?,?)", [OWNER, "past", "done"]);
    });
    expect(await app.builds.busy()).toBe(0);
    const hold = { id: "job", until: app.now() + app.config.service.managerStopMs };
    expect(await app.builds.recoveryWork(hold)).toBe("idle");
    await app.writes.run(db => db.run("INSERT INTO job(user,id,state) VALUES(?,?,?)", [OWNER, "waiting", "queued"]));
    expect(app.builds.held(hold.id)).toBeFalse();
    app.builds.release(hold.id);
    expect(await app.builds.recoveryWork()).toBe("busy");
    expect(await app.builds.busy()).toBe(1);
    expect(await app.builds.recoveryWork(hold)).toBe("busy");
    expect(app.builds.barred).toBeFalse();
    expect(jobs).not.toHaveBeenCalled();
    expect(live).not.toHaveBeenCalled();
  } finally {
    jobs.mockRestore();
    live.mockRestore();
  }
  await app.close();
  const reopened = await mounted(b);
  expect(await reopened.app.builds.recoveryWork()).toBe("busy");
  await reopened.app.writes.run(db => db.run("UPDATE job SET state='running' WHERE user=? AND id='waiting'", [OWNER]));
  expect(await reopened.app.builds.recoveryWork()).toBe("busy");
  await reopened.app.writes.run(db => db.run("DELETE FROM job WHERE user=? AND id='waiting'", [OWNER]));
  expect(await reopened.app.builds.recoveryWork()).toBe("idle");
});

test("a paired job probe refuses a missing index without recovering or scanning job history", async () => {
  const { app, harness } = await mounted(await bed());
  const jobs = spyOn(harness.jobs, "list");
  const live = spyOn(harness.live, "running");
  try {
    const hold = { id: "index", until: app.now() + app.config.service.managerStopMs };
    expect(await app.builds.recoveryWork(hold)).toBe("idle");
    await app.writes.run(db => db.exec("DROP INDEX job_by_state"));
    expect(app.builds.held(hold.id)).toBeFalse();
    app.builds.release(hold.id);
    expect(await app.builds.recoveryWork()).toBe("unknown");
    expect(await app.builds.recoveryWork(hold)).toBe("unknown");
    expect(await app.builds.busy()).toBe(1);
    expect(jobs).not.toHaveBeenCalled();
    expect(live).not.toHaveBeenCalled();
  } finally {
    jobs.mockRestore();
    live.mockRestore();
  }
});

test("a paired job read loses its result when the writer disappears at the indexed lookup", async () => {
  let lost = () => false;
  const { app, authority } = await mounted(await bed(), input => {
    const inventory = input.inventory;
    const seat = input.seat;
    input.seat = owner => lost() ? undefined : seat(owner);
    input.inventory = user => {
      const view = inventory(user);
      return input.seat({ user, chat: "ship", session: "thread" }) ? view : { ...view, state: "unavailable" };
    };
  });
  await app.writes.run(db => db.run("INSERT INTO job(user,id,state) VALUES(?,?,?)", [OWNER, "waiting", "queued"]));
  expect(await app.builds.recoveryWork()).toBe("busy");
  const queries = spyOn(app.db, "query");
  let barred = false;
  const probe = () => queries.mock.calls.find(([sql]) => sql.includes("INDEXED BY job_by_state"))?.[0];
  try {
    lost = () => {
      if (!probe()) return false;
      if (app.builds.barred) barred = true;
      return true;
    };
    expect(await app.builds.recoveryWork()).toBe("unknown");
    expect(barred).toBeTrue();
    expect(authority.current()).toBeUndefined();
    expect(await app.builds.busy()).toBe(1);
    expect(await app.builds.recoveryWork({ id: "lost", until: app.now() + app.config.service.managerStopMs })).toBe("unknown");
    const sql = probe();
    if (!sql) throw Error("Missing job probe");
    const plan = app.db.query<{ detail: string }, [string]>("EXPLAIN QUERY PLAN " + sql).all(OWNER);
    expect(plan.map(row => row.detail)).toEqual([expect.stringContaining("SEARCH job USING COVERING INDEX job_by_state")]);
  } finally {
    queries.mockRestore();
  }
});

test("a paired pending turn and fresh generation invalidate an idle decision", async () => {
  const { app, lane } = await mounted(await bed());
  const hold = { id: "lane", until: app.now() + app.config.service.managerStopMs };
  const event = { chat: "ship", generation: "fresh" };
  expect(await app.builds.recoveryWork(hold)).toBe("idle");
  lane.changed({ ...event, kind: "feedback-told", feedback: null, message: null });
  expect(lane.pending).toBeGreaterThan(0);
  expect(app.builds.held(hold.id)).toBeFalse();
  await lane.settled();
  expect(app.builds.held(hold.id)).toBeFalse();
  app.builds.release(hold.id);
  const checking = app.builds.recoveryWork();
  lane.changed({ ...event, kind: "generation-started", model: null });
  expect(await checking).toBe("busy");
  expect(await app.builds.busy()).toBe(1);
  expect(await app.builds.recoveryWork(hold)).toBe("busy");
  lane.changed({ ...event, kind: "generation-ended", message: null });
  await lane.settled();
  expect(await app.builds.recoveryWork()).toBe("idle");
});

test("an owner change cannot redirect activity probes to another account", async () => {
  const { app, harness } = await mounted(await bed());
  const jobs = spyOn(harness.jobs, "list");
  const runs = spyOn(harness.live, "running");
  const queries = spyOn(app.db, "query");
  try {
    app.config.lumiverse.user = "other";
    expect(await app.builds.recoveryWork()).toBe("unknown");
    expect(await app.builds.busy()).toBe(1);
    expect(jobs).not.toHaveBeenCalled();
    expect(runs).not.toHaveBeenCalled();
    expect(queries.mock.calls.some(([sql]) => sql.includes("job_by_state"))).toBeFalse();
  } finally {
    queries.mockRestore();
    app.config.lumiverse.user = OWNER;
    jobs.mockRestore();
    runs.mockRestore();
  }
  expect(await app.builds.recoveryWork()).toBe("unknown");
});

test("a real uncheckpointed seat blocks observations, holds and an earlier idle decision", async () => {
  const { app, harness, env } = await mounted(await bed());
  const root = { user: OWNER, chat: "ship", session: "thread" };
  await harness.sessions.opensWith(root, root.session);
  const hold = { id: "held", until: app.now() + app.config.service.managerStopMs };
  expect(await app.builds.recoveryWork(hold)).toBe("idle");
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const read = env.files.read.bind(env.files);
  const files = spyOn(env.files, "read").mockImplementation(async (...args) => {
    if ("session" in args[0] && args[0].session === root.session) {
      entered.resolve();
      await release.promise;
    }
    return read(...args);
  });
  const reading = harness.sessions.get(root);
  try {
    await Promise.race([entered.promise, reading]);
    expect(harness.activity?.(account)).toMatchObject({ state: "busy", uncheckpointed: 1 });
    expect(app.builds.held(hold.id)).toBeFalse();
    app.builds.release(hold.id);
    expect(await app.builds.recoveryWork()).toBe("busy");
    expect(await app.builds.busy()).toBe(1);
    expect(await app.builds.recoveryWork(hold)).toBe("busy");
    expect(app.builds.barred).toBeFalse();
  } finally {
    release.resolve();
    files.mockRestore();
    await reading;
  }
  expect(await app.builds.recoveryWork()).toBe("idle");
});

test("a changed installed generation invalidates a live recovery hold", async () => {
  const { app, authority, state } = await mounted(await bed());
  const hold = { id: "held", until: app.now() + app.config.service.managerStopMs };
  expect(await app.builds.recoveryWork(hold)).toBe("idle");
  state.generation = "another";
  expect(authority.current()).toBeUndefined();
  expect(app.builds.held(hold.id)).toBeFalse();
  app.builds.release(hold.id);
  expect(await app.builds.recoveryWork(hold)).toBe("unknown");
  expect(await app.builds.recoveryWork()).toBe("unknown");
});

test.each(["turn", "later"])("a failed mount closes the installed reader before the Harness (%s)", async failure => {
  let reads = 0;
  let disconnected = false;
  let closed = 0;
  const after: Area = { name: "later", mount() { throw Error("later area"); } };
  await expect(mounted(await bed(), (input, at, turns) => {
    const inventory = input.inventory;
    input.inventory = user => { reads++; return inventory(user); };
    const open = input.open;
    input.open = () => {
      open();
      const lane = turns()!;
      const read = recoveryActivity(lane, () => OWNER, () => 0);
      const close = lane.harness.close;
      lane.harness.close = () => {
        const before = reads;
        disconnected = read() === "unknown" && reads === before;
        return close();
      };
      if (failure === "turn") at.routes.fix();
    };
    input.close = async () => { closed++; };
  }, { after })).rejects.toThrow(failure === "turn" ? "routes came after" : "later area");
  expect(closed).toBe(1);
  expect(disconnected).toBeTrue();
});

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
  expect(await app.builds.recoveryWork()).toBe("unknown");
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
  const second = await mounted(b, undefined, { generation: "next" });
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

  const failed = await mounted(b, undefined, { generation: "next" });
  await failed.app.writes.run(db => db.exec(`
    CREATE TEMP TRIGGER stop_call BEFORE INSERT ON call BEGIN SELECT RAISE(ABORT,'interrupted'); END;
  `));
  await replay(failed, next);
  expect(rows(failed.app)).toHaveLength(1);
  expect(callsKept(failed.app)).toHaveLength(2);
  expect(marks(failed.app)).toEqual(prior);
  await failed.app.close();

  const interrupted = await mounted(b, undefined, { generation: "next" });
  await interrupted.app.writes.run(db => db.exec(`
    CREATE TEMP TRIGGER stop_piece BEFORE UPDATE ON turn_ledger_piece BEGIN SELECT RAISE(ABORT,'interrupted'); END;
  `));
  await replay(interrupted, next);
  await Promise.all([interrupted.turns.calls.settled(), interrupted.turns.ledger.settled()]);
  expect(rows(interrupted.app)).toHaveLength(2);
  expect(callsKept(interrupted.app)).toHaveLength(2);
  expect(marks(interrupted.app)).toEqual(prior);
  await interrupted.app.close();

  const revokedAtFlush = await mounted(b, undefined, { generation: "next" });
  await replay(revokedAtFlush, next, () => { revokedAtFlush.state.revoked = true; });
  expect(marks(revokedAtFlush.app)).toEqual(prior);
  await revokedAtFlush.app.close();

  const unmarked = await mounted(b, undefined, { generation: "next" });
  await unmarked.app.writes.run(db => db.exec(`
    CREATE TEMP TRIGGER stop_mark BEFORE INSERT ON trace_projection BEGIN SELECT RAISE(ABORT,'interrupted'); END;
  `));
  await expect(replay(unmarked, next)).rejects.toThrow("interrupted");
  expect(rows(unmarked.app)).toHaveLength(2);
  expect(callsKept(unmarked.app)).toHaveLength(2);
  expect(marks(unmarked.app)).toEqual(prior);
  await unmarked.app.close();

  const repaired = await mounted(b, undefined, { generation: "next" });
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
    const reopened = await mounted(b, undefined, { generation: approved.scope.generation });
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
      const policy = { ...ref("reader"), space: request.scope.path.space };
      hold.visible = (_, scope, to, value) => same(scope, request.scope) && to === request.agent.id && same(value, policy);
      hold.external = (_, value) => same(value, policy) ? "current" : "unknown";
      hold.approved = (_, call) => {
        if (call.name !== "todo" || call.from !== "rph" || call.tier !== "read" || call.parent
          || digest(call.args) !== digest({ items: [] }) || call.gateArgs !== undefined) return;
        seen.push(digest(call));
        if (seen.length === 2 && seen[1] === seen[0]) first.continuation.add(request.scope.session);
        return { call, plan: { approvals: [], units: [] }, read: { policy } };
      };
      return hold;
    };
  }, {}, true);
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

function enrollment() {
  const a = facts();
  const { scope, root, store, basis } = a;
  const { run, checkpoint, submission } = producer;
  const agent = { id: "worker", definition: "keeper" };
  const origin = { ...work, session: scope.session, conversation: "2" };
  const inputDigest = digest([submission]);
  const use: Admission["use"] = { kind: "evidence", action: "record", target: { ...ref("input"), digest: inputDigest } };
  const request = { scope, root, store, writer: "first", run, agent, inputDigest };
  const admitted: Admission = { ...a, agent, actor: agent.id, recipient: agent.id, origin, use, producer,
    enrollment: { request, origin, submission, checkpoint, basis, record: { session: scope.session, role: "lead", parts: [], withdrawn: [] } } };
  return { admitted, scope, origin, basis };
}

test("only the captured submission can reuse its approved arguments and reconcile its own key", async () => {
  const call: ProducerCall = { name: "todo", args: { items: [] }, tier: "read", from: "rph",
    op: "unit", invocation: "task" };
  const plan = { approvals: [], units: [] };
  const { authority, port, state } = await mounted(await bed(), input => {
    const resolve = input.hold;
    input.hold = async (locator, signal) => {
      const held = await resolve(locator, signal);
      if (held) {
        const policy = ref("reader");
        held.approved = () => ({ call, plan, read: { policy } });
        held.visible = (_, scope, recipient, value) => recipient === "worker" && (same(scope.grant, value) || same(policy, value));
      }
      return held;
    };
  });
  const service = port.producer!;
  const { admitted, scope, origin, basis } = enrollment();
  state.admitted = admitted;
  const capture = await authority.produce(producer, signal, async () => {
    const restore = service.capture()!;
    const lease = (await port.acquire())!;
    lease.release();
    expect(lease.current()).toBe(false);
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

test("registered reads require the exact policy and effective right through dispatch", async () => {
  const { admitted, scope, origin, basis } = enrollment();
  let approved: ApprovalPlan | undefined;
  let policyCurrent = true;
  const policy = ref("reader");
  const { authority, port, state } = await mounted(await bed(), input => {
    const issue = input.hold;
    input.hold = async (...args) => {
      const held = (await issue(...args))!;
      held.approved = () => approved;
      held.visible = (_, s, to, r) => same(s, scope) && to === admitted.recipient && (same(r, policy) || same(r, scope.grant));
      held.external = (_, r) => same(r, policy) && !policyCurrent ? "changed" : "current";
      return held;
    };
  });
  const service = port.producer!;
  state.admitted = admitted;
  await authority.produce(producer, signal, async () => {
    for (const name of ["contract_check", "artifact_list", "work_list"]) {
      const call: ProducerCall = { name, requiredRight: "start", right: "yes", tier: "read", from: "rph",
        op: name, invocation: "check", args: name === "contract_check" ? { mode: "bindings" } : {} };
      const admission = { scope, work: origin, basis, op: call.op, invocation: call.invocation, approvals: [], intents: [], fences: [] };
      const read = { policy, requiredRight: "start", right: "yes" };
      const plan = { approvals: [], units: [] };
      approved = { call, plan };
      expect(await service.authorize(call)).toBeUndefined();
      const before = (await port.acquire())!;
      approved = { call, plan, read };
      expect(await service.authorize(call)).toEqual(plan);
      expect(before.current()).toBe(true);
      expect(await service.authorize(call, admission)).toEqual(plan);
      expect(await service.authorize({ ...call, args: { limit: 9 } }, admission)).toBeUndefined();
      expect(await service.authorize({ ...call, right: "other" }, admission)).toBeUndefined();
      approved = { call, plan, read: { ...read, requiredRight: "other" } };
      expect(await service.authorize(call, admission)).toBeUndefined();
      approved = { call, plan, read };
      await Promise.resolve();
      policyCurrent = false;
      expect(before.current()).toBe(false);
      expect(await service.authorize(call, admission)).toBeUndefined();
      policyCurrent = true;
      expect(before.current()).toBe(false);
      before.release();
      const bad: Partial<ProducerCall>[] = [{ tier: "write" }, { actions: ["post"] }, { args: { into: "copy" } },
        { gateArgs: { into: "copy" } }, { switchable: { kind: "command-tool", name: "move", target: "move" } },
        { right: undefined }, { permissions: {} }];
      for (const [i, change] of bad.entries()) {
        const other = { ...call, ...change, op: name + i };
        approved = { call: other, plan, read };
        expect(await service.authorize(other)).toBeUndefined();
      }
    }
  });
});

test("each bound unit needs its own fence and a live independent approval", async () => {
  const { admitted, scope, origin, basis } = enrollment();
  const call: ProducerCall = { name: "post", tier: "write", from: "rph", args: {}, op: "post", invocation: "task" };
  const units = ["first", "second"].map(id => ({ kind: "post", action: "post", target: ref(id),
    bindingRev: "original", local: true, resolved: {} }));
  const plan = { approvals: [], units };
  const intents = units.map(({ kind, target }, index) => ({ kind, target: target.id, index, actor: scope.principal,
    op: call.op, origin, basis, argsDigest: digest([index]) }));
  const fences = intents.map((intent, index) => ({ index, action: "post", bindingRev: "original", op: call.op,
    id: digest([scope, intent, "post", "original"]), scope: scope.path, basis, grant: scope.grant, pinned: [] }));
  const admission = { scope, work: origin, basis, op: call.op, invocation: call.invocation, approvals: [], intents, fences };
  let allowed = true;
  const { authority, port, state } = await mounted(await bed(), input => {
    const issue = input.hold;
    input.hold = async (...args) => {
      const held = (await issue(...args))!;
      held.approved = () => allowed ? { call, plan } : undefined;
      held.visible = (_, s, to, r) => same(s, scope) && to === admitted.recipient && r.space === path.space;
      const binding = effect(true, scope.principal).admission.binding!;
      const unit = { ...binding, beats: null, request: { ...binding.request, intent: intents[0]! } };
      held.provenance = placement({ ...admitted, binding: unit });
      held.unit = (_, op, i) => op === call.op && i === 0 ? unit : undefined;
      return held;
    };
  });
  state.admitted = admitted;
  const service = port.producer!;
  await authority.produce(producer, signal, async () => {
    expect(await service.authorize(call)).toEqual(plan);
    const dispatch = (await port.acquire())!;
    expect(await service.authorize(call, admission)).toEqual(plan);
    expect(dispatch.current()).toBe(true);
    for (const wrong of [[fences[0]!, { ...fences[1]!, index: 7 }], [fences[0]!, fences[0]!],
      [...fences].reverse(), [fences[0]!, { ...fences[1]!, id: "other" }]]) {
      expect(await service.authorize(call, { ...admission, fences: wrong })).toBeUndefined();
    }
    const use = { kind: "effect", intent: intents[0]!, action: "post", bindingRev: "original", local: true } satisfies Extract<Admission["use"], { kind: "effect" }>;
    await expect(service.effect!(use, async () => {
      const lease = (await port.acquire())!;
      expect(lease.current()).toBe(true);
      const answer = await service.prepare!();
      if (!answer.prepared) throw Error("missing reservation");
      expect(answer.fence).toEqual(fences[0]!);
      expect(lease.held(answer.fence)).toBe(true);
      await Promise.resolve();
      allowed = false;
      expect(dispatch.current()).toBe(false);
      dispatch.release();
      expect(lease.current()).toBe(false);
      return true;
    })).rejects.toThrow("unresolved");
    expect(await service.authorize(call, admission)).toBeUndefined();
  });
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

test.each(["direct", "installed"])("missing, ambiguous, moved or revoked evidence rolls back the reservation (%s)", async mode => {
  const b = await bed();
  const retained = mode === "installed" ? await retainedFiles(b) : undefined;
  let released = 0;
  const { admission, intent, action } = effect(true, account.principal);
  let problem = "";
  const owner = await mounted(b, input => {
    const issue = input.hold;
    input.hold = async (...args) => {
      const held = (await issue(...args))!;
      const release = held.release;
      held.release = () => { released++; release(); };
      const prove = held.provenance;
      held.provenance = (db, scope, origin) => {
        const proof = prove(db, scope, origin);
        if (!proof || origin.table !== "effect_receipt") return proof;
        const peer = proof.peers[0]!;
        if (problem === "missing") return;
        if (problem === "incomplete") return { ...proof, peers: [] };
        if (problem === "ambiguous") return { ...proof, peers: [peer, { ...peer, store: "other" }] };
        if (problem === "moved") return { ...proof, peers: [{ ...peer, session: "another" }] };
        if (problem === "foreign") return { ...proof, peers: [{ ...peer, generation: "old" }] };
        if (problem === "extra") return { ...proof, peers: [peer, { ...peer, store: "lost", session: "lost" }] };
        if (problem === "revoked") owner.state.revoked = true;
        return proof;
      };
      return held;
    };
  }, { retained });
  owner.state.admitted = admission;
  const cases = ["missing", "incomplete", "ambiguous", "moved", "foreign", ...(retained ? ["extra"] : []), "revoked"];
  for (problem of cases) {
    await expect(owner.authority.produce(producer, signal,
      scope => owner.env.contracts!.prepare(scope, intent, action, { bindingRev: "original" }))).rejects.toThrow("unavailable");
    for (const table of ["effect_intent", "effect_receipt", "evidence_peer", "evidence_retention", "evidence_unplaced"]) {
      expect(owner.app.db.query("SELECT 1 FROM " + table + " LIMIT 1").get()).toBeNull();
    }
  }
  expect(released).toBe(cases.length);
});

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

test.each(["direct", "installed"])("an Engine write commits once through the factory's private participant (%s)", async mode => {
  const b = await bed();
  const seed = await mounted(b);
  seed.state.admitted = { ...facts(), producer, use: { kind: "artifact", action: "list", target: {
    space: path.space, kind: "artifact-call", id: "list", rev: account.generation, digest: digest(["list", {}]),
  } } };
  await seed.authority.produce(producer, signal, scope => seed.harness.artifacts!.list(scope, {}));
  const filePath = await seed.env.durable!.file({ user: OWNER, chat: "ship" });
  await seed.app.close();
  const { dev, ino } = await lstat(filePath, { bigint: true });
  const options = mode === "direct" ? { file: { dev, ino } } : { retained: new Map([["thread", fileEnrollment("thread", { dev, ino }, seed.placement)]]) };
  const { authority, scope: { principal }, state, port, harness, env, app } = await mounted(b, undefined, options);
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
    expect(app.db.query("SELECT store,generation FROM evidence_peer WHERE user=?").all(OWNER))
      .toEqual([{ store: producer.store, generation: account.generation }]);
    expect(app.db.query("SELECT item FROM evidence_retention WHERE user=? AND origin=? AND kind='session'").all(OWNER, "ship"))
      .toEqual([{ item: "thread" }]);
    expect(app.db.query("SELECT 1 FROM evidence_unplaced").get()).toBeNull();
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
  let missing = true;
  let interrupted = false;
  const recover = (input: AuthorityMount) => {
    const hold = input.hold;
    input.hold = async (locator, signal) => {
      if (locator.kind !== "recover" || locator.key.op !== later.op) return;
      const held = (await hold(locator, signal))!;
      const prove = placement(next);
      held.provenance = (db, scope, source) => {
        if (missing || interrupted && recovered > 0) return;
        const proof = prove(db, scope, source);
        if (source.table === "effect_receipt" && source.receipt.attempt === work.attempt && source.receipt.state === "committed"
          && source.value.intent.op === later.op && proof) recovered++;
        return proof;
      };
      held.current = db => db.query("SELECT 1 FROM kv WHERE user=? AND key='visits' AND value='1'").get(OWNER)
        ? { ...next, use: { kind: "recover", op: later.op, index: later.index } } : undefined;
      return held;
    };
  };
  await expect(mounted(b, recover, options)).rejects.toThrow("unresolved");
  // The original receipt is proven at lookup but the hold disappears
  // during peer acknowledgement. The local fence must remain for restart.
  missing = false;
  interrupted = true;
  await expect(mounted(b, recover, options)).rejects.toThrow("unresolved");
  expect(recovered).toBe(1);
  interrupted = false;
  const reopened = await mounted(b, recover, options);
  expect(recovered).toBeGreaterThanOrEqual(3);
  expect(reopened.app.db.query("SELECT 1 FROM effect_fence WHERE settled=0").get()).toBeNull();
  expect(reopened.app.db.query("SELECT item FROM evidence_retention WHERE user=? AND origin=? AND kind='session'").all(OWNER, "ship"))
    .toEqual([{ item: "thread" }]);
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
    }, {}, false, async () => {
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
