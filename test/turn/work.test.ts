// §5.delegation. Invented admissions and a scripted public harness on the
// store fixture, real migration runner, route declarations and application writer.
import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type {
  Basis, Delivery, PieceSummary, Receipt, Ref, ResultTarget, Sequence, Start, TrustedScope,
  WorkApi, WorkEvent, WorkMessage, WorkPage, WorkRequest,
} from "rp-harness/contract";
import { type CallAuth, migrate, Migrations, problemsOf, RouteTable } from "../../src/app";
import { openDatabase, WriteQueue } from "../../src/app/database";
import { STORE_MIGRATIONS } from "../../src/store/schema";
import { HARNESS_MIGRATIONS } from "../../src/turn/tables";
import { EvidenceService } from "../../src/turn/evidence";
import { retainedBackup, retainedSources, unplaced } from "../../src/app/retained";
import { WorkBridge, type WorkBinding, type WorkHost, type WorkPermit, type WorkTarget } from "../../src/turn/work";
import { workRoutes } from "../../src/turn/work-routes";
import { testStore, USER } from "../store/fixtures";

const ref = (id: string): Ref => ({ id, space: "bay", kind: "record", rev: "v1", digest: "hash-" + id });
const work = { assignment: "dispatch", piece: "parcel", attempt: "first" };
const submission = { piece: work.piece, attempt: work.attempt, submission: "request", generation: "worker-1" };
const result: ResultTarget = { result: ref("output"), provisional: true, work };
const piece: PieceSummary = {
  id: work.piece, slot: 0, rev: "p1", assignment: work.assignment, current: submission,
  detail: ref("private"), changed: 12, freshness: "current", state: "waiting", lastSeq: "12", latestPartial: result,
};
const auth: CallAuth = { user: USER, access: "page", listener: "tcp",
  credential: { kind: "web", hash: "fixture", madeBy: null, until: null } };
const receipt = (op: string): Receipt => ({
  op, index: 0, attempt: work.attempt, state: "committed", changes: [], prior: [], resultRefs: [], seq: "13",
});
const refused = async (): Promise<never> => { throw Error("unexpected"); };

function fixture(file = ":memory:", kind: "talk" | "turn" | "chatless" = "talk", backups: string | null = null) {
  const db = openDatabase(file, 1000);
  try {
    const migrations = new Migrations();
    migrations.add("store", STORE_MIGRATIONS);
    migrations.add("harness", HARNESS_MIGRATIONS.filter(m => m.version < 36));
    const options = { user: USER, version: "old", backups: null, now: () => 1 };
    if (backups) migrate(db, migrations, options);
    const upgrade = new Migrations();
    upgrade.add("store", STORE_MIGRATIONS);
    upgrade.add("harness", HARNESS_MIGRATIONS);
    const migrated = migrate(db, upgrade, { ...options, version: "new", backups });
    const { s, revision } = testStore({ db });
    const chat = kind === "chatless" ? undefined : "shore";
    if (chat && !s.chat(chat)) s.createChat({ id: chat, revision });
    let session = "thread";
    const scope: TrustedScope = { user: USER, chat, principal: "child", grant: ref("grant"),
      host: "fixture", generation: "child-1", path: { space: "bay", branch: "west", epoch: "day", reality: "here",
        attempt: "parent-first" } };
    if (kind === "turn") {
      const turn = s.beginTurn({ chat: "shore", kind: "new" });
      scope.path.turn = turn.id;
      session = s.openSession({ chat: "shore", turn: turn.id, scene: "scene" }).id;
      db.run("INSERT INTO turn_ledger(user,turn,chat,session,message,created) VALUES(?,?,'shore',?,'{}',1)", [USER, turn.id, session]);
      db.run("INSERT INTO turn_run(user,id,trace_run,turn,chat,session,kind,status,received) VALUES(?,'run','trace',?,'shore',?,'new','running',1)",
        [USER, turn.id, session]);
      s.tieTurn(turn.id, { message: "sent", hash: "saved" });
    } else db.run("INSERT OR IGNORE INTO talk VALUES(?,?,?,1)", [USER, session, chat ?? null]);
    const writes = new WriteQueue(db, 20);
    const binding: WorkBinding = { scope, session, incarnation: "original", reader: "child", store: "seat",
      seat: kind === "turn" ? { kind: "turn", run: "run" } : { kind: "talk" },
      origin: { assignment: "parent", piece: "route", attempt: "parent-first", session,
        run: "trace", talk: kind === "turn" ? undefined : session } };
    const basis: Basis = { scope: scope.path, reads: [], sources: [], contracts: [] };
    const address = { space: "bay", owner: scope.principal, session, chat };
    const press = { op: "send", action: "steer" as const, revision: "p1", ...submission,
      recipient: "courier", recipientGeneration: "worker-1" };
    const permit: WorkPermit = { op: press.op, binding, parent: binding.origin, basis,
      authority: { kind: "delegator", custody: ref("custody") }, observed: { ...press, assignment: work.assignment },
      order: { action: "steer", body: ref("instruction"), priority: "urgent", recipient: "courier" } };
    const target: WorkTarget = { parent: binding.origin, assignment: work.assignment, piece: work.piece,
      revision: "p1", current: submission, executor: "courier", custodian: "child", custody: ref("custody") };
    const state = { binding: structuredClone(binding), target: structuredClone(target), allow: true, stale: false,
      live: "worker-1", hidden: false, sends: 0, reads: 0, lose: false, held: false, failed: false,
      bytes: 8192, scan: 8, rows: 4, polling: false, continuation: false, otherReader: false };
    let evidence!: EvidenceService;
    const observed = new Map<string, Delivery>();
    const source = new Map<string, { event: WorkEvent; delivery: Delivery | null }>();
    const event = (seq: Sequence, delivery: Delivery | null = null): WorkEvent => {
      const value: WorkEvent = { work, seq, sourceStore: "seat", generation: scope.generation, scope: scope.path,
        id: "event-" + seq, at: 5, audience: ["child"], ...(delivery
          ? { kind: "delivery", rev: delivery.source.rev, causeId: delivery.id, payloadRef: delivery.source }
          : { kind: "waiting", rev: "rev-" + seq }) };
      source.set(value.id, { event: structuredClone(value), delivery });
      return value;
    };
    const page = <T>(items: T[]): WorkPage<T> => ({ items, asOf: "a1", generation: scope.generation, scope: scope.path,
      epoch: "day", high: "900", through: "47", sourceStore: "seat", watermark: "945", oldest: "1", gaps: [],
      ...(state.continuation ? { more: true, next: "private-count" } : { more: false }) });
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const call = { user: USER, auth, signal: new AbortController().signal, query: address, params: { assignment: work.assignment } };
    let bridge: WorkBridge;
    const checkRequest = (q?: WorkRequest) => {
      state.reads++;
      expect(q?.scan).toBe(state.scan);
      expect(q?.bytes).toBe(state.bytes);
      expect(q?.signal).toBe(call.signal);
    };
    const api: WorkApi = {
      async list(_, request) {
        checkRequest(request);
        expect(request.owner).toBe(scope.principal);
        expect(request.session).toBe(session);
        return page([{ assignment: work.assignment, origin: binding.origin, rev: "a1", status: "active" }]);
      },
      async read(_, assignment, __, request) {
        checkRequest(request);
        return { ...page([piece]), assignment, rev: "a1", origin: binding.origin, status: "active" };
      },
      async details(_, section, request) {
        checkRequest(request);
        expect({ ...section }).toMatchObject({ assignment: work.assignment, rev: "a1", section: "waits", piece: work.piece, pieceRev: piece.rev });
        return page([]);
      },
      async events(_, __, ___, request) {
        checkRequest(request);
        const value = event("14");
        const proof = source.get(value.id);
        if (proof && state.otherReader) proof.event.audience = ["other"];
        return page([{ ...value, audience: ["hidden-member"], detail: ref("private") }]);
      },
      async check(caller, assignment, after, request = {}) { return api.events(caller, assignment, after, request); },
      async result(_, __, range) {
        checkRequest(range);
        return { ...result, from: range.from, to: range.to, text: "part", field: "result", revision: "v1",
          epoch: scope.path.epoch, generation: scope.generation, scope: scope.path, missing: [] };
      },
      async steer(caller, command, recipient, bodyRef, priority) {
        expect(db.inTransaction).toBe(false);
        entered.resolve();
        if (state.held) await release.promise;
        const checked = bridge.commands.atEffect(caller, "steer", { command, args: [recipient, bodyRef, priority] });
        expect(checked.control).toBe(false);
        state.sends++;
        await writes.run(db => db.run("INSERT INTO kv VALUES(?,?,?)", [USER, command.op, "admitted"]));
        if (state.lose) throw Error("lost");
        const message: WorkMessage = { from: scope.principal, recipient, id: "sent", request: command.op,
          bodyRef, kind: "steer", priority, rev: "v2", scope: scope.path, state: "admitted", seq: "13", receipt: receipt(command.op) };
        return { ok: true, receipt: receipt(command.op), message };
      },
      async subscribe(_, command, spec) {
        state.polling = spec.checkEveryMs !== undefined;
        state.sends++;
        return { ok: true, receipt: receipt(command.op), subscription: { ...spec, id: "sub", generation: "child-1", rev: "r", lastSeen: "0" } };
      },
      async start(caller, start) {
        expect(bridge.commands.atEffect(caller, "start", { command: start, args: null }).control).toBe(false);
        state.sends++;
        return { ok: true, assignment: "nested", rev: "r", pieces: page([piece]), receipt: receipt(start.op) };
      },
      async cancel(caller, command) {
        expect(command.target).toBe("submission");
        bridge.commands.atEffect(caller, "cancel", { command, args: null });
        state.sends++;
        return { ok: true, receipt: receipt(command.op), survivors: [{ assignment: "job", attempt: "independent" }] };
      },
      join: refused, detach: refused, unsubscribe: refused, resume: refused, transfer: refused, retry: refused, answer: refused,
    };
    const host: WorkHost = {
      db, writes, lost: call.signal, harness: { work: api }, current: () => state.binding, cursorKey: new Uint8Array(32),
      settings: () => ({ rows: state.rows, scan: state.scan, bytes: state.bytes, inputBytes: 8192, minCheckMs: 10, maxCheckMs: 200 }),
      permit: (_, op) => op === permit.op ? permit : null,
      approved: () => state.allow, target: () => state.target,
      receipt: (db, claim) => db.query("SELECT 1 FROM kv WHERE user=? AND key=?").get(USER, claim.op)
        ? { receipt: receipt(claim.op) } : "pending",
      visible: () => !state.hidden,
      result: () => result,
      recipient: (_, id) => id === "courier" ? { resolved: true, generation: state.live, recipient: id }
        : { resolved: false, reason: "unknown" },
      edge: () => state.allow ? { lifetime: "scoped", budgetLimit: { calls: 2 }, rightsLimit: ["read"] } : null,
      producer: (_, id) => source.get(id) ?? null,
      changed: (db, e, through) => {
        db.run("INSERT INTO kv VALUES(?,?,?)", [USER, "seen-" + e.id, through]);
        if (state.failed) throw Error("rollback");
      },
      evidence: projection => {
        evidence = new EvidenceService({
          ...projection, db, writes, scope, recipient: binding.reader, store: binding.store, rows: 12, bytes: 8192,
          now: () => 1, authorize: () => state.allow, visible: (_, __, to) => !state.hidden && to === binding.reader,
          attest: () => true, external: () => "unknown",
          observed: (_, row) => "recipient" in row && Bun.deepEquals(row, observed.get(row.id + "/" + row.status)),
          provenance: () => state.allow ? { complete: true, sources: [],
            peers: [{ store: binding.store, generation: scope.generation, chat, session }] } : undefined,
        });
        return {
          path: evidence.path,
          retain: evidence.retain.bind(evidence),
          compare: () => state.stale ? { status: "conflict", changed: [] } : { status: "current" },
          delivery: evidence.delivery.bind(evidence), publish: evidence.publish.bind(evidence),
        };
      },
    };
    bridge = new WorkBridge(host, binding);
    const routes = workRoutes({ inputBytes: () => 8192, run(a, _, __, signal, call) {
      if (a !== auth) throw Error("unexpected");
      return call(bridge, signal);
    } });
    new RouteTable().add("turn", routes);
    const send = () => routes[5].handle({ ...call, body: press });
    const append = (item: Delivery) => writes.run(db => evidence.append(db, {
      origin: item.source.id, author: "witness", type: "observation", producer: work, audience: [binding.reader],
      material: { source: item.source, size: item.size, unit: item.unit, mode: item.mode }, basis, fields: [],
    }, null));
    return { api, bridge, observed, append, db, s, writes, binding, scope, state, source, event, permit, press, basis, routes, call, send, entered, release,
      migrated, async close() { await writes.close(); db.close(); } };
  } catch (error) {
    db.close();
    throw error;
  }
}

test("backup, reordered verified events, gap repair across reopen and actual delivery only once", async () => {
  const dir = await mkdtemp(join(tmpdir(), "work-"));
  const file = join(dir, "data");
  try {
    const a = fixture(file, "talk", dir);
    try {
      expect(a.migrated.backup).toBeTruthy();
      expect(a.migrated.applied.map(m => m.version)).toEqual([36, 37, 38, 39, 40, 41, 42, 43, 44]);
      const third = a.event("3");
      expect((await a.bridge.port.record(a.scope, third)).status).toBe("recorded");
      expect((await a.bridge.port.record(a.scope, third)).status).toBe("duplicate");
      await a.bridge.port.record(a.scope, a.event("1"));
      expect(a.bridge.watermark()).toEqual({ through: "1", high: "3" });
      expect(a.bridge.status(work)).toEqual({ state: "unknown" });
      await expect(a.bridge.port.record(a.scope, { ...third, seq: "2" })).rejects.toThrow();
      await expect(a.bridge.port.record(a.scope, { ...third, generation: "old" })).rejects.toThrow();
      await expect(a.bridge.port.record(a.scope, { ...third, sourceStore: "other" })).rejects.toThrow();
      await expect(a.bridge.port.record(a.scope, { ...third, id: "invented", seq: "2" })).rejects.toThrow();
      const collision = { ...third, id: "collision" };
      a.source.set(collision.id, { event: collision, delivery: null });
      await expect(a.bridge.port.record(a.scope, collision)).rejects.toThrow();
      expect(a.bridge.watermark().through).toBe("1");
    } finally { await a.close(); }
    const b = fixture(file);
    try {
      const observation: Delivery = { id: "actual", source: ref("word"), size: 4, unit: "utf16", mode: "required",
        recipient: "child", request: "sent", conversation: "thread", status: "offered", form: "unknown", offeredSeq: "1" };
      await b.append(observation);
      b.observed.set("actual/offered", observation);
      const second = b.event("2", observation);
      b.state.failed = true;
      await expect(b.bridge.port.record(b.scope, second)).rejects.toThrow();
      expect(b.bridge.watermark().through).toBe("1");
      b.state.failed = false;
      await b.bridge.port.record(b.scope, second);
      expect((await b.bridge.port.record(b.scope, second)).status).toBe("duplicate");
      expect(b.bridge.watermark()).toEqual({ through: "3", high: "3" });
      expect(b.db.query("SELECT count(*) AS n FROM delivery WHERE id='actual'").get()).toEqual({ n: 1 });
      expect(b.db.query("SELECT count(*) AS n FROM event_inbox WHERE user=?").get(USER)).toEqual({ n: 3 });
      expect(unplaced(b.db, USER)).toBe(false);
      expect(retainedSources(b.db, USER, "shore", "session", "thread")).toBe(true);
      expect(retainedSources(b.db, USER, "shore", "session", "other")).toBe(false);
      b.event("3");
      expect(b.bridge.status(work)?.revision).toBe("rev-3");
      const admitted: Delivery = { ...observation, status: "admitted", form: "whole", placedSeq: "3" };
      b.observed.set("actual/admitted", admitted);
      await b.bridge.port.record(b.scope, b.event("4", admitted));
      expect(b.bridge.status(work)?.revision).toBe("rev-3");
      const later = () => b.routes[3].handle({ ...b.call, query: { ...b.call.query, after: "event-3" }, body: undefined });
      expect((await later()).items[0]?.id).toBe("event-14");
      b.state.hidden = true;
      await expect(later()).rejects.toThrow("forbidden");
      expect(b.bridge.status(work)).toBeNull();
      await b.bridge.port.record(b.scope, b.event("18446744073709551616"));
      expect(b.bridge.watermark()).toEqual({ through: "4", high: "18446744073709551616" });
      b.state.hidden = false;
      expect((await b.send()).state).toBe("committed");
      b.state.allow = false;
      await expect(b.bridge.port.record(b.scope, second)).rejects.toThrow("forbidden");
      const copy = join(dir, "current.db");
      const reader = new Database(file, { readonly: true });
      try { reader.run("VACUUM INTO ?", [copy]); }
      finally { reader.close(); }
      const snapshot = new Database(copy, { readonly: true });
      try {
        expect(retainedBackup(snapshot, USER)).toBe(true);
        expect(() => retainedBackup(snapshot, "other")).toThrow("forbidden");
        for (const table of ["work_claim", "work_link", "work_interval", "event_inbox", "delivery"]) {
          expect(snapshot.query("SELECT 1 FROM " + table + " WHERE user=? LIMIT 1").get(USER)).not.toBeNull();
          const plan = snapshot.query<{ detail: string }, [string]>(
            "EXPLAIN QUERY PLAN SELECT 1 FROM " + table + " WHERE user=? LIMIT 1").all(USER);
          expect(plan.some(row => row.detail.startsWith("SEARCH " + table))).toBe(true);
        }
        expect(retainedSources(snapshot, USER, "shore", "session", "thread")).toBe(true);
      } finally { snapshot.close(); }
    } finally { await b.close(); }
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("scoped pages, immutable range, hidden event metadata and default passive inspection", async () => {
  const f = fixture();
  try {
    const { call, routes, state } = f;
    const count = () => f.db.query("SELECT total_changes() AS n").get();
    const before = count();
    const list = await routes[0].handle({ ...call, body: undefined });
    expect(list.items[0]?.id).toBe(work.assignment);
    const read = await routes[1].handle({ ...call, body: undefined });
    expect(read.items[0]?.partial?.provisional).toBe(true);
    expect(problemsOf(routes[1].reply, JSON.parse(JSON.stringify(read)))).toEqual([]);
    expect(JSON.stringify(read)).not.toContain("private");
    const q = { ...call.query, revision: "a1", section: "waits" as const, piece: work.piece, pieceRev: "p1" };
    expect((await routes[2].handle({ ...call, query: q, body: undefined })).items).toEqual([]);
    const range = { ...call, params: work, body: undefined, query: { ...call.query, revision: "v1", attempt: work.attempt, from: 0, to: 4 } };
    expect((await routes[4].handle(range)).text).toBe("part");
    await expect(routes[4].handle({ ...range, query: { ...range.query, attempt: "later" } })).rejects.toThrow();
    state.continuation = true;
    const events = await routes[3].handle({ ...call, query: { ...call.query, check: true }, body: undefined });
    expect(events.next).toBeTruthy();
    expect(events.next).not.toBe("private-count");
    expect(JSON.stringify({ ...events, next: undefined })).not.toMatch(/private|hidden-member|"900"|"945"|audience|watermark/);
    state.continuation = false;
    await expect(routes[3].handle({ ...call, query: { ...call.query, cursor: events.next }, body: undefined })).rejects.toThrow("stale");
    state.otherReader = true;
    expect((await routes[3].handle({ ...call, body: undefined })).items).toEqual([]);
    state.otherReader = false;
    state.hidden = true;
    expect((await routes[3].handle({ ...call, body: undefined })).items).toEqual([]);
    state.bytes = 20;
    await expect(routes[0].handle({ ...call, body: undefined })).rejects.toThrow("overloaded");
    expect(count()).toEqual(before);
    expect(state.sends).toBe(0);
  } finally { await f.close(); }
});

test("one held dispatch, duplicate and conflicting calls, lost answer and durable receipt rejoin", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rejoin-"));
  const file = join(dir, "state");
  try {
    const f = fixture(file);
    try {
      f.state.held = true;
      f.state.lose = true;
      const first = f.send();
      await f.entered.promise;
      expect((await f.send()).state).toBe("pending");
      expect((await f.routes[5].handle({ ...f.call, body: { ...f.press, recipient: "another" } })).state).toBe("conflict");
      f.release.resolve();
      expect((await first).state).toBe("committed");
      expect(f.state.sends).toBe(1);
    } finally { f.release.resolve(); await f.close(); }
    const g = fixture(file);
    try {
      g.state.target.revision = "advanced";
      expect((await g.send()).state).toBe("committed");
      g.state.hidden = true;
      await expect(g.send()).rejects.toThrow("forbidden");
      expect(g.state.sends).toBe(0);
    } finally { await g.close(); }
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("abort after reservation releases only an unsent operation and keeps its identity", async () => {
  const f = fixture();
  try {
    const stop = new AbortController();
    const pending = f.routes[5].handle({ ...f.call, body: f.press, signal: stop.signal });
    queueMicrotask(() => stop.abort());
    expect((await pending).state).toBe("cancelled");
    expect(f.state.sends).toBe(0);
    expect(unplaced(f.db, USER)).toBe(false);
    expect(retainedSources(f.db, USER, "shore", "session", "thread")).toBe(true);
    const original = f.permit.order;
    f.permit.order = { action: "steer", recipient: "courier", body: ref("other"), priority: "urgent" };
    expect((await f.send()).state).toBe("conflict");
    f.permit.order = original;
    expect((await f.send()).state).toBe("committed");
    expect(f.state.sends).toBe(1);
    expect(unplaced(f.db, USER)).toBe(false);
  } finally { await f.close(); }
});

test("an early cancellation, a stale grant, custody, recipient or parent cannot dispatch", async () => {
  const f = fixture();
  try {
    const { state, press, call, routes } = f;
    await expect(routes[5].handle({ ...call, body: press, signal: AbortSignal.abort() })).rejects.toThrow("cancelled");
    expect(problemsOf(routes[5].body!, { ...press, command: {}, scope: f.scope }).length).toBeGreaterThan(0);
    for (const change of [{ owner: "other" }, { session: "other" }, { space: "else" }, { chat: undefined }]) {
      await expect(routes[5].handle({ ...call, query: { ...call.query, ...change }, body: press })).rejects.toThrow();
    }
    await expect(routes[5].handle({ ...call, body: press, user: "unknown" })).rejects.toThrow();
    await expect(routes[5].handle({ ...call, body: { ...press, recipient: "x".repeat(10000) } })).rejects.toThrow("overloaded");
    state.live = "worker-2";
    expect((await f.send()).state).toBe("stale");
    state.live = "worker-1";
    state.stale = true;
    expect((await f.send()).state).toBe("stale");
    state.stale = false;
    state.target.custodian = "successor";
    await expect(f.send()).rejects.toThrow("forbidden");
    state.target.custodian = "child";
    state.target.parent = { root: ref("wrong") };
    expect((await f.send()).state).toBe("stale");
    state.target.parent = f.binding.origin;
    const pending = f.send();
    state.target.revision = "p2";
    expect((await pending).state).toBe("stale");
    state.target.revision = "p1";
    state.held = true;
    const going = f.send();
    await f.entered.promise;
    state.binding.scope.grant.rev = "revoked";
    f.release.resolve();
    await expect(going).rejects.toThrow("forbidden");
    expect(state.sends).toBe(0);
  } finally { f.release.resolve(); await f.close(); }
});

test("a chatless session stays explicit, rights narrow and an authorized child can start", async () => {
  const f = fixture(":memory:", "chatless");
  try {
    const { bridge, scope, basis, binding, permit, call } = f;
    const limits = { lifetime: "scoped" as const, rightsLimit: ["read", "write"], budgetLimit: { calls: 3 } };
    const edge = { origin: binding.origin, target: "courier", basis };
    expect(await bridge.port.authorize(scope, edge, "start", limits)).toEqual({
      allowed: true, grant: scope.grant, limits: { lifetime: "scoped", rightsLimit: ["read"], budgetLimit: { calls: 2 } },
    });
    expect((await bridge.port.authorize({ ...scope, chat: "shore" }, edge, "start", limits)).allowed).toBe(false);
    Reflect.deleteProperty(f.state.binding.scope, "chat");
    expect((await bridge.port.authorize(scope, edge, "start", limits)).allowed).toBe(false);
    f.state.binding = structuredClone(binding);
    expect((await bridge.port.resolveRecipient(scope, "forged")).resolved).toBe(false);
    const start: Start = { op: "nested", origin: binding.origin, basis,
      pieces: [{ ...limits, slot: 0, briefRef: ref("brief"), material: [], reportTo: "child", target: "courier" }] };
    permit.order = { action: "start", start };
    permit.op = start.op;
    permit.observed = null;
    expect((await bridge.start(start, call.signal)).assignment).toBe("nested");
    await expect(bridge.start({ ...start, origin: { root: ref("forged") } }, call.signal)).rejects.toThrow("conflict");
    await expect(f.routes[0].handle({ ...call, query: { ...call.query, chat: "shore" }, body: undefined })).rejects.toThrow();
    expect(f.state.sends).toBe(1);
  } finally { await f.close(); }
});

test("a changed path, reality or session fences a turn with an actual ledger", async () => {
  const f = fixture(":memory:", "turn");
  try {
    expect((await f.bridge.port.checkBasis(f.scope, f.basis)).status).toBe("current");
    f.state.binding.scope.path.reality = "other";
    expect((await f.bridge.port.checkBasis(f.scope, f.basis)).status).toBe("forbidden");
    f.state.binding = structuredClone(f.binding);
    await f.writes.run(db => db.run("UPDATE turn_ledger SET session='replacement'"));
    expect((await f.send()).state).toBe("stale");
    await f.writes.run(db => {
      db.run("UPDATE turn_ledger SET session=?", [f.binding.session]);
      const swipe = f.s.beginTurn({ chat: "shore", kind: "swipe", target: "sent" });
      f.s.tieTurn(swipe.id, { message: "sent", hash: "replacement" });
    });
    expect((await f.send()).state).toBe("stale");
    expect(f.state.sends).toBe(0);
  } finally { await f.close(); }
});

test("a submission cancellation addresses the original attempt and leaves independent jobs", async () => {
  const f = fixture();
  try {
    const press = { ...submission, op: "stop", revision: "p1", action: "cancel" as const };
    f.permit.op = press.op;
    f.permit.observed = { ...press, assignment: work.assignment };
    f.permit.order = { action: "cancel", target: "submission" };
    f.permit.authority = { kind: "assistant", intent: ref("mandate") };
    const cancel = () => f.routes[5].handle({ ...f.call, body: press });
    f.state.target.current = { ...submission, attempt: "next" };
    expect((await cancel()).state).toBe("stale");
    f.state.target.current = submission;
    f.state.allow = false;
    await expect(cancel()).rejects.toThrow("forbidden");
    f.state.allow = true;
    expect((await cancel()).survivors).toEqual([{ assignment: "job", attempt: "independent" }]);
    expect(f.state.sends).toBe(1);
  } finally { await f.close(); }
});

test("subscription preserves the absent interval and checks configured limits", async () => {
  const f = fixture();
  try {
    const { attempt, submission, piece, ...rest } = f.press;
    const press = { ...rest, generation: f.scope.generation, action: "subscribe" as const };
    f.state.target.current = null;
    delete f.state.target.piece;
    f.permit.observed = { ...press, assignment: work.assignment };
    f.permit.order = { action: "subscribe", spec: { changes: ["answer"], recipient: "courier", mode: "passive", checkEveryMs: 2 } };
    await expect(f.routes[5].handle({ ...f.call, body: press })).rejects.toThrow("invalid");
    delete f.permit.order.spec.checkEveryMs;
    expect((await f.routes[5].handle({ ...f.call, body: press })).subscription).toBe("sub");
    expect(f.state.polling).toBe(false);
  } finally { await f.close(); }
});

test("committed coverage follows the exact event and preserves request and wire positions across restart", async () => {
  const dir = await mkdtemp(join(tmpdir(), "work-delivery-"));
  const file = join(dir, "data");
  let b = fixture(file);
  const source = ref("parcel");
  const offered: Delivery = { id: "sail", source, size: 6, unit: "bytes", mode: "required", recipient: "child",
    request: "first", conversation: "room", status: "offered", form: "unknown", offeredSeq: "1" };
  const admitted: Delivery = { ...offered, status: "admitted", form: "whole", entry: "17", placedSeq: "3" };
  const view: Delivery = { ...admitted, status: "request-visible", size: 4, unit: "utf16", visibleSeq: "5",
    span: { from: 2, to: 6, part: "body", digest: source.digest } };
  const sent: Delivery = { ...view, status: "transport", sentSeq: "7",
    span: { from: 9, to: 13, part: "body", digest: source.digest } };
  const response: Delivery = { ...sent, status: "response", responseSeq: "9" };
  const publish = (seq: Sequence, row: Delivery) => {
    b.observed.set(row.id + "/" + row.status, structuredClone(row));
    return b.bridge.port.record(b.scope, b.event(seq, row));
  };
  const bodies = () => b.db.query<{ body: string }, []>("SELECT body FROM delivery ORDER BY seq").all()
    .map(r => JSON.parse(r.body));
  try {
    await b.append(offered);
    await expect(publish("6", view)).rejects.toThrow();
    for (const forged of [{ kind: "completed" }, { rev: "other" }, { audience: ["other"] },
      { audience: ["child", "other"] }, { payloadRef: ref("unrelated") }, { causeId: "other" }] satisfies Partial<WorkEvent>[]) {
      const event: WorkEvent = { ...b.event("2", offered), ...forged };
      b.observed.set("sail/offered", offered);
      b.source.set(event.id, { event, delivery: offered });
      await expect(b.bridge.port.record(b.scope, event)).rejects.toThrow();
    }
    expect(bodies()).toEqual([]);
    expect(b.bridge.watermark().high).toBe("0");
    expect((await publish("2", offered)).status).toBe("recorded");
    // The same offered event cannot carry a newly valid unknown stage.
    await expect(publish("2", { ...offered, status: "unknown" })).rejects.toThrow("conflict");
    expect(bodies()).toEqual([offered]);
    await publish("4", admitted);
    b.observed.set("sail/request-visible", view);
    const event = b.event("6", view);
    await expect(b.bridge.port.record(b.scope, { ...event, work: { ...work, attempt: "other" } })).rejects.toThrow();
    b.source.set(event.id, { event, delivery: { ...view, span: { from: 0, to: 4, part: "body", digest: source.digest } } });
    await expect(b.bridge.port.record(b.scope, event)).rejects.toThrow();
    await expect(publish("5", view)).rejects.toThrow();
    b.state.failed = true;
    await expect(publish("6", view)).rejects.toThrow("rollback");
    expect(bodies()).toEqual([offered, admitted]);
    b.state.failed = false;
    await publish("6", view);
    await b.close();
    b = fixture(file);
    b.state.binding.scope = { ...b.scope, grant: { ...b.scope.grant, rev: "later" } };
    await expect(publish("2", offered)).rejects.toThrow();
    await expect(publish("8", sent)).rejects.toThrow();
    b.state.binding = structuredClone(b.binding);
    expect((await publish("2", offered)).status).toBe("duplicate");
    await expect(publish("2", { ...offered, request: "elsewhere" })).rejects.toThrow();
    await expect(publish("10", response)).rejects.toThrow();
    b.state.hidden = true;
    await expect(publish("6", view)).rejects.toThrow();
    await expect(publish("8", sent)).rejects.toThrow();
    b.state.hidden = false;
    await publish("8", sent);
    await publish("10", response);
    expect((await publish("8", sent)).status).toBe("duplicate");
    const ack: Delivery = { ...response, status: "acknowledged", acknowledgedSeq: "11" };
    await expect(publish("12", { ...ack, span: view.span })).rejects.toThrow();
    await publish("12", ack);
    expect(bodies()).toEqual([offered, admitted, view, sent, response, ack]);
    expect(b.db.query("SELECT count(*) AS n FROM event_inbox").get()).toEqual({ n: 6 });
    expect(b.db.query("SELECT count(*) AS n FROM work_link").get()).toEqual({ n: 6 });
    expect(unplaced(b.db, USER)).toBe(false);
  } finally {
    await b.close();
    await rm(dir, { recursive: true, force: true });
  }
});
