// §5.3. Mount the same lane as the authority fixture without opening a listener.
import { expect, spyOn, test } from "bun:test";
import type { StockTraceRecord, TrustedRunScope } from "rp-harness/contract";
import { boardLifecycle } from "../../src/turn/board/active";
import type { App } from "../../src/app";
import { compose } from "../../src/app/compose";
import { bindAuthority, type Admission, type AuthorityMount } from "../../src/turn/authority";
import { EVIDENCE_STEP } from "../../src/turn/evidence-tables";
import { digest, same } from "../../src/turn/evidence/scope";
import { makeBed, OWNER, type Bed } from "../app/helpers";
import { jobRecord, TURN, turnRecords } from "./usage-rig";

const chat = "ship";
const session = "thread";
const generation = "season";
const paths = { chat: "/api/v1/chats/:chat/board", jobs: "/api/v1/jobs/board", run: "/api/v1/runs/:run/board" };

async function fixture(enabled: boolean, existing?: Bed, epoch = generation, tiny = false) {
  const bed = existing ?? await makeBed();
  const composition = compose({ resumeOnStart: false, fetch: async () => { throw Error("offline"); } });
  const state: { barred: boolean; generation: string; writer: string; admitted?: Admission; revoked: boolean } =
    { barred: true, generation: epoch, writer: "first", revoked: false };
  const roots = new Map([[session, chat], ["fleet", chat], ["crew", chat], ["catalog", undefined], ["solo", undefined]]);
  const input: AuthorityMount = {
    limits: () => ({ rows: 50, bytes: 65536, scan: 120, preview: 64, chunk: 100, nodes: 1000, depth: 30, documentBytes: 262144,
      pieces: 8, observers: 3, graph: 12, inputBytes: 4096, minCheckMs: 5, maxCheckMs: 10, retryMs: 20 }),
    registry: () => ({ rev: "list", actions: [], roles: [], predicates: [] }),
    catalog: (_, id) => id === chat ? "fleet" : id === undefined ? "catalog" : undefined,
    store: o => o.user === OWNER && roots.has(o.session) && roots.get(o.session) === o.chat ? "store-" + o.session : undefined,
    seat(owner) {
      const store = input.store(owner);
      if (!store) return;
      return {
        current: () => ({ ...owner, store, writer: state.writer, generation: state.generation }),
        check: () => "unknown", interrupted: () => false,
      };
    },
    inventory: () => ({ scope: { user: OWNER, host: "rpe", principal: "reader", generation: state.generation,
      grant: { space: "bay", kind: "record", id: "grant", digest: digest("grant"), rev: "1" } }, barred: state.barred, state: "ready" }),
    async *pending() { yield []; },
    async recover() { throw Error("unexpected"); },
    open() { state.barred = false; },
    async close() {},
    work: current => ({
      async authorize() { return { allowed: false, reason: "forbidden" }; },
      async resolveRecipient() { return { resolved: false, reason: "unknown" }; },
      checkBasis: (scope, basis) => current()!.evidence.validate(scope, basis),
      record: (scope, event) => current()!.evidence.publish(scope, event),
    }),
    async hold(locator) {
      const admitted = state.admitted;
      if (!admitted || locator.kind !== "producer") return;
      return {
        current: () => state.revoked ? undefined : admitted,
        visible: (_, scope, reader, ref) => reader === scope.principal && scope.user === OWNER && ref.space === scope.path.space,
        external: (_, ref) => same(ref, admitted.scope.grant) ? "current" : "unknown", destination: () => undefined, attest: () => false, observed: () => false,
        intake() { throw Error("unexpected"); }, release() {},
      };
    },
  };
  const areas = composition.areas.map(area => !enabled || area.name !== "turn" ? area : { ...area, async mount(at: App) {
    await at.writes.run(db => {
      if (!db.query("SELECT 1 FROM sqlite_master WHERE name='effect_open'").get()) db.exec(EVIDENCE_STEP.sql);
    });
    bindAuthority(at, input);
    await area.mount!(at);
  } });
  try {
    const app = await bed.open({ areas, config: { lumiverse: { url: null, user: OWNER },
      ...(tiny && { live: { queueEvents: 1, follows: 1 } }) } });
    const turns = composition.turns()!;
    await app.writes.run(db => {
      if (!turns.store.user(OWNER).chat(chat)) turns.store.user(OWNER).createChat({ id: chat });
      db.run("INSERT OR IGNORE INTO talk(user,id,chat,opened) VALUES(?,?,?,?)", [OWNER, session, chat, 30]);
    });
    await turns.chats.place(OWNER, chat, { character: null, chat: { name: "Ship" } });
    const token = await app.auth.mintSession("web shell");
    const auth = app.auth.answer("page", token.token, "tcp")!;
    const routes = app.routes.fix();
    async function read(key: keyof typeof paths, signal = new AbortController().signal, account = auth): Promise<unknown> {
      const route = routes.get(paths[key])?.get("GET")?.route;
      if (!route || "raw" in route) throw Error("missing route");
      return route.handle({ auth: account, user: OWNER, params: { chat, run: "missing" }, signal, body: undefined,
        query: key === "run" ? { chat, session } : {} });
    }
    async function produce(run: string, job: boolean, call: (scope: TrustedRunScope,
      send: (seq: number, event: StockTraceRecord["event"], change?: Partial<StockTraceRecord>) => void) => Promise<void>) {
      const authority = turns.authority!;
      const signal = new AbortController().signal;
      const held = await authority.read(auth, job
        ? { kind: "talks", operation: "talk-heads", chat: null, id: OWNER, depth: "summary" }
        : { kind: "talk", operation: "talk-page", chat, session, id: session, depth: "summary" }, signal, async s => s);
      const root = job ? "solo" : session;
      const path = { ...held.path, attempt: "first" };
      const store = input.store({ user: OWNER, chat: held.chat, session: root })!;
      // The disposable issuer owns this producer grant separately from
      // the catalog used to locate its branch.
      const grant = { space: path.space, kind: "producer", id: root, rev: epoch, digest: digest([store, run, path, epoch]) };
      const scope: TrustedRunScope = { ...held, path, session: root, grant };
      const producer = { store, checkpoint: "entry", submission: "ticket", attempt: path.attempt, run };
      const agent = { id: "lead", definition: "assistant" };
      state.admitted = {
        scope, store, root, producer, agent, actor: agent.id, traceAttempt: 1, run, recipient: scope.principal,
        basis: { scope: path, reads: [], contracts: [], sources: [] }, checkpoint: producer.checkpoint,
        registry: input.registry(), limits: input.limits(),
        origin: { assignment: "work", attempt: path.attempt, run, session: root },
        use: { kind: "evidence", action: "publish", target: {
          space: path.space, kind: "record", id: "entry", digest: digest("entry"), rev: "1",
        } },
      };
      return authority.produce(producer, signal, async trusted => {
        const at = job ? { user: OWNER, session: root } : { user: OWNER, chat, session: root };
        await call(trusted, (seq, event, change) => turns.env.trace.record!({
          scope: at, generation: trusted.generation, path: trusted.path, run, agent, attempt: 1, at: seq, seq, event, ...change,
        }));
      });
    }
    return { app, bed, turns, state, auth, read, produce, close: () => bed.remove() };
  } catch (error) {
    await bed.remove();
    throw error;
  }
}

test("admitted chat and job cuts recheck the mounted grant, writer, generation and page credential", async () => {
  const m = await fixture(true);
  try {
    const queries = spyOn(m.app.db, "query");
    expect(await m.read("chat")).toMatchObject({ scope: { branch: chat }, runs: [], gaps: [{ reason: "unknown" }] });
    expect(await m.read("jobs")).toMatchObject({ scope: { space: "bay" }, runs: [], gaps: [{ reason: "unknown" }] });
    await expect(m.read("chat", undefined, { ...m.auth, credential: null })).rejects.toMatchObject({ status: 403 });
    expect(await m.read("run")).toMatchObject({ rows: [], gaps: [{ run: "missing" }] });
    await m.app.writes.run(db => {
      db.run("INSERT INTO turn(user,id,chat,node,depth,kind,status,created) VALUES(?,?,?,'node',1,'play','done',10)", [OWNER, TURN, chat]);
      db.run("INSERT INTO path_node(user,key,turn,depth) VALUES(?,'node',?,1)", [OWNER, TURN]);
      db.run("UPDATE chat SET head='node' WHERE user=? AND id=?", [OWNER, chat]);
      db.run("INSERT INTO turn_ledger(user,turn,chat,session,message,created) VALUES(?,?,?,'crew','{}',10)", [OWNER, TURN, chat]);
      db.run(`INSERT INTO turn_ledger_piece(user,turn,id,run,agent,definition,state,started)
        VALUES(?,?,'piece','on-deck','lead','lead','done',10)`, [OWNER, TURN]);
      db.run(`INSERT INTO turn_run(user,id,turn,chat,session,trace_run,kind,status,received)
        VALUES(?,'one',?,?,'crew','on-deck','play','done',10)`, [OWNER, TURN, chat]);
    });
    expect(await m.read("chat")).toMatchObject({ rows: [], gaps: [{ reason: "unknown" }, { run: "on-deck", scope: { session: "crew", turn: TURN } }] });
    const statements = new Set(queries.mock.calls.map(([sql]) => sql).filter(s => /path_node|job_by_start|turn_run_turn|FROM turn_ledger_piece p/.test(s)));
    queries.mockRestore();
    const plans = [...statements].flatMap(s => m.app.db.query<{ detail: string }, null[]>("EXPLAIN QUERY PLAN " + s)
      .all(...Array.from(s.matchAll(/\?/g), () => null)).map(row => row.detail));
    expect(plans.some(p => p.includes("job_by_start"))).toBeTrue();
    expect(plans.some(p => p.includes("turn_run_turn"))).toBeTrue();
    expect(plans.some(p => p.includes("turn_ledger_piece"))).toBeTrue();
    expect(plans.some(p => /SCAN |TEMP B-TREE/.test(p))).toBeFalse();
    const job = { ...jobRecord(), scope: { user: OWNER, session: "solo" } };
    await m.app.writes.run(db => db.run("INSERT INTO job(user,id,chat,turn,started,state,value) VALUES(?,?,'',NULL,?,?,?)",
      [OWNER, job.id, job.started, job.state, JSON.stringify(job)]));
    const reads = spyOn(m.turns.authority!, "read");
    try {
      // This seat has no enrolled job. A job may never borrow a talk grant.
      await expect(m.read("jobs")).rejects.toMatchObject({ status: 403 });
      expect(reads.mock.calls.at(-1)?.[1]).toMatchObject({ operation: "run-heads", chat: null, session: "solo", run: job.id });
    } finally { reads.mockRestore(); }
    const pending = m.read("jobs");
    m.state.writer = "second";
    await expect(pending).rejects.toMatchObject({ status: 409 });
    const stop = new AbortController();
    const cancelled = m.read("chat", stop.signal);
    stop.abort();
    await expect(cancelled).rejects.toThrow();
    m.state.barred = true;
    await expect(m.read("jobs")).rejects.toMatchObject({ status: 403 });
    m.state.barred = false;
    m.state.generation = "other";
    await expect(m.read("chat")).rejects.toMatchObject({ status: 403 });
  } finally { await m.close(); }
});

test("an unpaired mount starts with board reads unavailable", async () => {
  const m = await fixture(false);
  try { await expect(m.read("jobs")).rejects.toMatchObject({ status: 503 }); }
  finally { await m.close(); }
});

test("only the original producer can put a lifecycle into the mounted board cut", async () => {
  const m = await fixture(true);
  const run = "deck-run";
  const start = { kind: "run_started", run: "talk", lead: "assistant" } satisfies StockTraceRecord["event"];
  const ended = turnRecords().find(r => r.event.kind === "run_ended")!.event;
  if (ended.kind !== "run_ended") throw Error("terminal");
  try {
    const index = m.turns.trace[boardLifecycle]!;
    const accounted = spyOn(m.turns.calls, "record");
    await m.produce(run, false, async (scope, send) => {
      const before = index.snapshot(scope);
      send(1, start, { generation: "another" });
      send(1, start, { scope: { user: OWNER, chat, session: "other" } });
      send(1, start, { run: "other" });
      expect(before.current()).toBeTrue();
      expect(accounted.mock.calls).toHaveLength(0);
      send(1, start);
      const cut = index.snapshot(scope);
      expect(before.current()).toBeFalse();
      expect(cut.next()).toMatchObject({ view: { run, generation, what: "talk", scope: { session, chat } } });
      expect(cut.get(scope, run)?.generation).toBe(generation);
      expect(cut.get({ ...scope, grant: { ...scope.grant, rev: "changed" } }, run)).toBeUndefined();
      expect(cut.get({ ...scope, session: "crew" }, run)).toBeUndefined();
      expect(index.snapshot({ ...scope, generation: "another" }).next()).toEqual({ reason: "unknown" });
      send(1, start);
      send(2, { kind: "paused", call: 1 });
      send(1, start);
      expect(cut.current()).toBeTrue();
      expect(accounted.mock.calls).toHaveLength(2);
      // No committed head on this fixture seat. Even an admitted hint has
      // no public labels before a scoped durable read succeeds.
      const missing = await m.read("chat");
      expect(missing).toMatchObject({ runs: [], rows: [] });
      expect(JSON.stringify(missing)).not.toContain(run);
      const pending = m.read("chat");
      send(3, ended);
      await expect(pending).rejects.toMatchObject({ status: 409 });
      expect(cut.current()).toBeFalse();
      send(4, { kind: "resumed", call: 1, ms: 1 });
      send(5, start);
      expect(index.snapshot(scope).next()).toEqual({ reason: "unknown" });
    });
    accounted.mockRestore();
    await m.produce("lost", false, async (scope, send) => {
      send(2, start);
      expect(index.snapshot(scope).next()).toEqual({ reason: "unavailable" });
    });
    await m.produce("reset", false, async (scope, send) => {
      send(1, start);
      const cut = index.snapshot(scope);
      send(1, { kind: "paused", call: 1 });
      expect(cut.current()).toBeFalse();
      expect(index.snapshot(scope).get(scope, "reset")).toBeUndefined();
    });
    await m.produce(run, true, async (scope, send) => {
      send(1, { ...start, run: "job" });
      const cut = index.snapshot(scope);
      expect(cut.next()).toMatchObject({ view: { run, what: "job", scope: { session: "solo" } } });
      expect(cut.get(scope, run)?.scope.chat).toBeUndefined();
      const denied = await m.read("jobs");
      expect(JSON.stringify(denied)).not.toContain(run);
      expect(JSON.stringify(denied)).not.toContain("solo");
      m.state.revoked = true;
      expect(cut.current()).toBeFalse();
      expect(index.snapshot(scope).next()).toMatchObject({ reason: "forbidden" });
      expect(await m.read("jobs")).toMatchObject({ gaps: [{ reason: "forbidden" }, { reason: "unknown" }] });
    });
    const closed = index.snapshot(m.state.admitted!.scope);
    await m.app.close();
    expect(m.turns.trace[boardLifecycle]).toBeUndefined();
    expect(closed.current()).toBeFalse();
    expect(() => closed.next()).toThrow("stale");
    const reopened = await fixture(true, m.bed, "other");
    await reopened.produce(run, false, async (scope, send) => {
      const fresh = reopened.turns.trace[boardLifecycle]!;
      expect(fresh.snapshot(scope).next()).toEqual({ reason: "unknown" });
      send(1, start);
      expect(fresh.snapshot(scope).next()).toMatchObject({ view: { run, generation: "other" } });
      send(2, ended);
      expect(fresh.snapshot(scope).next()).toEqual({ reason: "unknown" });
    });
  } finally { await m.close(); }
});

test("the mounted intake reports cursor exhaustion without borrowing another run's session", async () => {
  const m = await fixture(true, undefined, generation, true);
  try {
    const index = m.turns.trace[boardLifecycle]!;
    const start = { kind: "run_started", run: "talk", lead: "assistant" } satisfies StockTraceRecord["event"];
    await m.produce("one", false, async (scope, send) => {
      send(1, start);
      const before = index.snapshot(scope);
      await m.produce("two", true, async (jobs, job) => {
        job(1, { ...start, run: "job" });
        expect(before.current()).toBeTrue();
        expect(index.snapshot(jobs).next()).toMatchObject({ view: { run: "two" } });
        await m.produce("three", false, async (_, overflow) => {
          overflow(1, start);
          expect(before.current()).toBeFalse();
          const now = index.snapshot(scope);
          const entry = now.next();
          if (!entry.key) throw Error("missing");
          expect(now.next(entry.key)).toEqual({ reason: "unavailable" });
          expect(now.get(scope, "three")).toBeUndefined();
          expect(() => index.snapshot(jobs).next(entry.key)).toThrow("stale");
        });
      });
    });
  } finally { await m.close(); }
});
