// §5.3. Mount the same lane as the authority fixture without opening a listener.
import { expect, spyOn, test } from "bun:test";
import type { StockTraceRecord, StreamPiece, TrustedRunScope } from "rp-harness/contract";
import { gate, rigModels, scriptedModel } from "rp-harness/testing/rig";
import { isRecord } from "../../src/shared/json";
import { boardLifecycle } from "../../src/turn/board/active";
import type { App } from "../../src/app";
import { compose } from "../../src/app/compose";
import { bindAuthority, type Admission, type AuthorityMount } from "../../src/turn/authority";
import { TRACE_STEP } from "../../src/turn/trace-tables";
import { traceScope } from "../../src/turn/trace-projection";
import { EVIDENCE_STEP } from "../../src/turn/evidence-tables";
import { digest, same } from "../../src/turn/evidence/scope";
import { makeBed, OWNER, type Bed } from "../app/helpers";
import { jobRecord, TURN, turnRecords } from "./usage-rig";

const chat = "ship";
const session = "thread";
const generation = "season";
const message = "12";
const paths = {
  chat: "/api/v1/chats/:chat/board", jobs: "/api/v1/jobs/board", run: "/api/v1/runs/:run/board",
  whole: "/api/v1/runs/:run/whole", range: "/api/v1/runs/:run/range", stream: "/api/v1/runs/:run/stream",
};

async function fixture(enabled: boolean, existing?: Bed, epoch = generation, tiny = false) {
  const bed = existing ?? await makeBed();
  const hold = gate();
  const model = scriptedModel([{ pieces: [{ text: "A" }, { hold }, { text: "1" }] }],
    { contextWindow: 128_000, maxTokens: 4000 });
  const composition = compose({ resumeOnStart: false, fetch: async () => { throw Error("offline"); },
    harness: { models: { models: () => rigModels([model]), agentModel: async () => model.agentModel("off") } } });
  const placed = new Map<string, string | null>();
  const state: { barred: boolean; generation: string; writer: string; admitted?: Admission; revoked: boolean;
    enrolled?: { run: string; scope: TrustedRunScope } } =
    { barred: true, generation: epoch, writer: "first", revoked: false };
  const roots = new Map([[session, chat], ["fleet", chat], ["crew", chat], ["catalog", undefined], ["solo", undefined]]);
  let currentFacts: () => Admission | undefined;
  let lookup: string | undefined;
  const input: AuthorityMount = {
    limits: () => ({ rows: 50, bytes: 65536, scan: 120, preview: 64, chunk: 100, nodes: 1000, depth: 30, documentBytes: 262144,
      pieces: 8, observers: 3, graph: 12, inputBytes: 4096, minCheckMs: 5, maxCheckMs: 10, retryMs: 20 }),
    registry: () => ({ rev: "list", actions: [], roles: [], predicates: [] }),
    catalog: (_, id) => id === chat ? "fleet" : id === undefined ? "catalog" : undefined,
    store: o => o.user === OWNER && roots.has(o.session) && roots.get(o.session) === o.chat ? o.chat ? "dock" : "store-" + o.session : undefined,
    seat(owner) {
      const store = input.store(owner);
      if (!store) return;
      return {
        current: () => ({ ...owner, store, writer: state.writer, generation: state.generation, attempt: "first" }),
        check(key) {
          if (key.kind !== "generation" || key.task <= 0 || key.conversation <= 0) return "unknown";
          const stamp = digest(key);
          if (placed.get(owner.session) === null) placed.set(owner.session, stamp);
          return placed.get(owner.session) === stamp ? "owned" : "unknown";
        },
        interrupted: () => false,
      };
    },
    inventory: () => ({ scope: { user: OWNER, host: "rpe", principal: "reader", generation: state.generation,
      grant: { space: "bay", kind: "record", id: "grant", digest: digest("grant"), rev: "1" } }, barred: state.barred, state: "ready" }),
    async *pending() { yield []; },
    async recover() { throw Error("unexpected"); },
    open() { state.barred = false; },
    async close() {},
    lead: (_, definition) => definition === "assistant" ? { id: "assistant-1", definition } : undefined,
    async enroll(request) {
      const { run, agent, scope } = request;
      if (scope.session !== session || request.inputDigest !== digest([session, run, agent.definition, message, null])) return;
      state.enrolled = { run, scope };
      return {
        current: () => state.revoked ? undefined : {
          request, origin: { assignment: "voyage", attempt: "first", session, run, talk: session },
          submission: "ticket", checkpoint: "entry", basis: { scope: scope.path, reads: [], contracts: [], sources: [] },
          record: { role: "lead", session, withdrawn: [], parts: [] },
        },
        visible: () => false, external: () => "unknown", delivery: () => !state.revoked, release() {},
      };
    },
    work(current) {
      currentFacts = () => current()?.facts;
      return {
        async authorize() { return { allowed: false, reason: "forbidden" }; },
        async resolveRecipient() { return { resolved: false, reason: "unknown" }; },
        checkBasis: (scope, basis) => current()!.evidence.validate(scope, basis),
        record: (scope, event) => current()!.evidence.publish(scope, event),
      };
    },
    async hold(locator) {
      const admitted = state.admitted;
      if (!admitted || locator.kind !== "producer") return;
      return {
        current: () => state.revoked ? undefined : admitted,
        visible: (_, scope, reader, ref) => scope.user === OWNER && reader === admitted.recipient
          && same(scope, admitted.scope) && same(ref, admitted.scope.grant),
        external: (_, ref) => same(ref, admitted.scope.grant) ? "current" : "unknown", destination: () => undefined, attest: () => false, observed: () => false,
        intake() { throw Error("unexpected"); }, release() {},
      };
    },
  };
  const areas = composition.areas.map(area => !enabled || area.name !== "turn" ? area : { ...area, async mount(at: App) {
    await at.writes.run(db => {
      if (!db.query("SELECT 1 FROM sqlite_master WHERE name='effect_open'").get()) db.exec(EVIDENCE_STEP.sql);
      if (!db.query("SELECT 1 FROM sqlite_master WHERE name='trace_projection'").get()) db.exec(TRACE_STEP.sql);
    });
    bindAuthority(at, input);
    const queries = spyOn(at.db, "query");
    try {
      await area.mount!(at);
      lookup = queries.mock.calls.find(([sql]) => sql.includes("FROM trace_projection"))?.[0];
    } finally { queries.mockRestore(); }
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
    async function read(key: keyof typeof paths, signal = new AbortController().signal, account = auth,
      run = "missing", query: Record<string, string | number> = key === "run" ? { chat, session } : {}): Promise<unknown> {
      const route = routes.get(paths[key])?.get("GET")?.route;
      if (!route || "raw" in route) throw Error("missing route");
      return route.handle({ auth: account, user: OWNER, params: { chat, run }, signal, body: undefined, query });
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
    async function post() {
      const token = await app.auth.mintSession("web shell");
      const writer = app.auth.answer("page", token.token, "tcp")!;
      expect(writer.credential?.hash).not.toBe(auth.credential?.hash);
      const signal = new AbortController().signal;
      const posted = turns.authority!.post(writer, session, message, {
        progress() {}, content() {}, finish() {}, error(e) { throw Error(JSON.stringify(e)); },
      }, signal, () => placed.set(session, null));
      return { posted };
    }
    return { app, bed, turns, state, auth, read, produce, model, hold, post, lookup, facts: () => currentFacts(), close: () => bed.remove() };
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
    await expect(m.read("run")).rejects.toMatchObject({ status: 503, message: "unavailable" });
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
      // The job has an indexed owner but no committed Stock head.
      expect(await m.read("jobs")).toMatchObject({ rows: [], gaps: [{ reason: "unknown" }, { run: job.id, reason: "unavailable" }] });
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
      const revoked = await m.read("jobs");
      expect(revoked).toMatchObject({ runs: [], rows: [], gaps: [{ reason: "forbidden" }, { reason: "unknown" }] });
      expect(JSON.stringify(revoked)).not.toContain(run);
      expect(JSON.stringify(revoked)).not.toContain("solo");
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
      const focused = index.snapshot(scope, { scope, run: "one" });
      expect(focused.get(scope, "one")?.run).toBe("one");
      expect(() => focused.next()).toThrow("stale");
      await m.produce("two", true, async (jobs, job) => {
        job(1, { ...start, run: "job" });
        expect(before.current()).toBeTrue();
        expect(index.snapshot(jobs).next()).toMatchObject({ view: { run: "two" } });
        await m.produce("three", false, async (_, overflow) => {
          overflow(1, start);
          expect(before.current()).toBeFalse();
          expect(focused.current()).toBeTrue();
          expect(focused.get(scope, "three")).toBeUndefined();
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

async function history(m: Awaited<ReturnType<typeof fixture>>, run: string) {
  const page = await m.read("run", undefined, m.auth, run);
  expect(page).toMatchObject({ runs: [{ run, generation, source: "history", state: "ended", what: "talk" }], gaps: [] });
  const exact = { session, chat, generation };
  const trace = await m.turns.authority!.read(m.auth, { ...exact, kind: "run", operation: "trace-page", depth: "summary",
    id: run, run }, new AbortController().signal, scope => m.turns.harness.watches.tracePage!({ scope, run, generation }, { limit: 50 }));
  expect(page).toMatchObject({ rows: trace.items.map(({ seq, kind, detail }) => ({ seq, kind, detail, run, generation })) });
  const end = trace.items.find(row => row.kind === "call_ended");
  if (!end?.detail || !end.agent || !end.call || !end.attempt) throw Error("missing call");
  const { seq, detail, agent, call, attempt } = end;
  const whole = await m.read("whole", undefined, m.auth, run, { ...exact, seqs: String(seq) });
  expect(whole).toMatchObject({ rows: [{ run, generation, seq, detail, gist: "A1" }], gaps: [] });
  const missing = await m.read("whole", undefined, m.auth, run, { ...exact, seqs: "999" });
  expect(missing).toMatchObject({ rows: [], gaps: [{ reason: "absent", from: 999, to: 1000 }] });
  const field = { ...exact, seq, rev: detail.rev, field: "text", from: 1, to: 2 };
  expect(await m.read("range", undefined, m.auth, run, field)).toMatchObject({
    run, generation, seq, text: "1", revision: detail.rev, from: 1, to: 2, total: 2, missing: [],
  });
  expect(await m.read("range", undefined, m.auth, run, { ...field, rev: "old" })).toMatchObject({ unavailable: "stale" });
  const stream = { ...exact, agent: agent.id, call, attempt, field: "text", from: 0, to: 2 };
  expect(await m.read("stream", undefined, m.auth, run, stream)).toMatchObject({ text: "A1", from: 0, to: 2, missing: [] });
  await expect(m.read("stream", undefined, m.auth, run, { ...stream, generation: "other" })).rejects.toMatchObject({ status: 503 });
  return { seq, detail };
}

test("an enrolled talk is visible to a separate page while held and persists across reopen", async () => {
  const m = await fixture(true);
  const port = m.turns.env.trace;
  const record = port.record!;
  const stream = port.stream!;
  const feed: (StockTraceRecord | StreamPiece)[] = [];
  const observed: { facts?: Admission } = {};
  port.record = item => {
    observed.facts ??= m.facts();
    feed.push(structuredClone(item));
    record(item);
  };
  port.stream = piece => {
    feed.push(structuredClone(piece));
    stream(piece);
  };
  try {
    const { posted } = await m.post();
    const signal = new AbortController().signal;
    const authority = m.turns.authority!;
    try {
      await Promise.race([m.model.received(1), posted.then(() => { throw Error("premature"); })]);
      const { run, scope } = m.state.enrolled!;
      const hint = m.turns.trace[boardLifecycle]!.snapshot(scope);
      expect(hint.get(scope, run)).toMatchObject({ run, generation, what: "talk" });
      expect(m.app.db.query("SELECT through FROM trace_projection WHERE user = ? AND run = ?").get(OWNER, run)).toBeNull();
      const active = await m.read("chat");
      expect(active).toMatchObject({ runs: [{ generation, run, source: "live", state: "active", what: "talk" }] });
      if (!isRecord(active)) throw Error("missing");
      const heads = await authority.read(m.auth, { kind: "run", operation: "run-heads", depth: "summary",
        session, chat, run, id: run, generation }, signal, page => {
        expect(page.path).toEqual(scope.path);
        expect(page.grant).toEqual(scope.grant);
        return m.turns.harness.watches.runHeads!(page, run, { limit: 1, signal });
      });
      const head = heads.items[0]!;
      expect(head).toMatchObject({ run, generation, state: "active" });
      expect(active.runs).toMatchObject([{ scope: { session, chat, user: OWNER }, path: scope.path,
        rev: head.rev, liveRev: head.rev }]);
      expect(active.watermarks).toMatchObject([{ run, generation, high: head.high, through: head.high }]);
      expect(active.rows).toContainEqual(expect.objectContaining({ run, generation, seq: 1, kind: "run_started" }));
      expect(JSON.stringify(active)).not.toContain(scope.grant.digest);
      expect(JSON.stringify(active)).not.toContain(m.auth.credential!.hash);
      if (typeof active.next !== "string") throw Error("missing cursor");
      const extra = await m.app.auth.mintSession("web shell");
      const reader = m.app.auth.answer("page", extra.token, "tcp")!;
      await expect(m.read("chat", signal, reader, run, { cursor: active.next })).rejects.toMatchObject({ status: 409 });
      expect(await m.read("chat", signal, m.auth, run, { cursor: active.next })).toMatchObject({
        gaps: [{ reason: "unknown" }], runs: [], more: false,
      });
      const request = { chat, session, generation };
      await expect(m.read("run", signal, m.auth, run, { ...request, session: "crew" })).rejects.toMatchObject({ status: 403 });
      const stop = new AbortController();
      const reason = Error("cancelled");
      expect(await m.read("chat", signal, reader)).toMatchObject({ runs: [{ run, source: "live" }] });
      // Cut access after the real read releases its lease but before the
      // board can publish. Neither cancellation nor revocation can return rows.
      const read = authority.read;
      authority.read = async (auth, target, signal, call) => {
        const answer = await read(auth, target, signal, call);
        if (target.operation === "trace-page") {
          if (signal === stop.signal) stop.abort(reason);
          else await m.app.auth.endSession(reader.credential!.hash);
        }
        return answer;
      };
      try {
        await expect(m.read("chat", stop.signal)).rejects.toBe(reason);
        await expect(m.read("chat", signal, reader)).rejects.toMatchObject({ status: 409 });
      } finally { authority.read = read; }
      await expect(m.read("chat", signal, reader)).rejects.toMatchObject({ status: 403 });
      expect(await m.read("run", signal, m.auth, run)).toMatchObject({ runs: [{ run, generation, source: "live" }] });
      expect(await m.read("run", signal, m.auth, run, request)).toMatchObject({
        runs: [{ run, generation, source: "live", state: "active" }],
      });
    } finally {
      m.hold.open();
      await posted;
    }
    const { run } = m.state.enrolled!;
    expect(await m.read("chat")).toMatchObject({ runs: [], rows: [], gaps: [{ reason: "unknown" }] });
    const saved = await history(m, run);
    expect(m.model.requests).toHaveLength(1);
    const { facts } = observed;
    const terminal = feed.at(-1);
    if (!facts?.producer || !terminal || !("event" in terminal)) throw Error("missing producer");
    expect(terminal.event.kind).toBe("run_ended");
    expect(feed.filter(item => !("event" in item))).toHaveLength(2);
    const partition = traceScope(facts, terminal);
    if (!m.lookup) throw Error("missing lookup");
    const plan = m.app.db.query<{ detail: string }, string[]>("EXPLAIN QUERY PLAN " + m.lookup).all(OWNER, partition, run);
    expect(plan).toHaveLength(1);
    expect(plan[0]!.detail).toMatch(/SEARCH trace_projection USING INDEX .*\(user=\? AND trace_scope=\? AND run=\?\)/);
    const rows = (app: App) => app.db.query(`SELECT p.through, c.n FROM trace_projection p JOIN call c
      ON p.user = c.user AND p.trace_scope = c.trace_scope AND p.run = c.run
      WHERE p.user = ? AND p.trace_scope = ? AND p.run = ?`).all(OWNER, partition, run);
    expect(rows(m.app)).toEqual([{ through: terminal.seq, n: 1 }]);
    await m.app.close();

    // Use the original authenticated enrollment on a fresh in-memory index.
    // The first replayed start must already be invisible, even before the end.
    const sameGeneration = await fixture(true, m.bed);
    const { turns } = sameGeneration;
    const calls = spyOn(turns.calls, "record");
    const ledger = spyOn(turns.ledger, "record");
    sameGeneration.state.admitted = facts;
    try {
      const authority = turns.authority!;
      await authority.produce(facts.producer, signal, async scope => {
        const index = turns.trace[boardLifecycle]!;
        const before = index.snapshot(scope);
        for (const item of feed) {
          const { path, run, generation, attempt } = item;
          const target = { path, run, generation, attempt, scope: item.scope };
          if ("event" in item) {
            expect(authority.trace({ ...target, agent: item.agent?.id, kind: item.event.kind })).toBeTrue();
            turns.env.trace.record!(item);
          } else {
            expect(authority.trace({ ...target, agent: item.agent })).toBeTrue();
            turns.env.trace.stream!(item);
          }
          expect(before.current()).toBeTrue();
          expect(index.snapshot(scope).next()).toEqual({ reason: "unknown" });
        }
        await turns.env.trace.flush();
      });
      expect(await history(sameGeneration, run)).toEqual(saved);
      expect(await sameGeneration.read("chat")).toMatchObject({ runs: [], rows: [], gaps: [{ reason: "unknown" }] });
      expect(calls.mock.calls).toHaveLength(0);
      expect(ledger.mock.calls).toHaveLength(0);
      expect(rows(sameGeneration.app)).toEqual([{ through: terminal.seq, n: 1 }]);
      expect(sameGeneration.model.requests).toHaveLength(0);
    } finally {
      calls.mockRestore();
      ledger.mockRestore();
      await sameGeneration.app.close();
    }

    const reopened = await fixture(true, m.bed, "next");
    expect(await reopened.read("chat")).toMatchObject({ runs: [], rows: [], gaps: [{ reason: "unknown" }] });
    expect(await history(reopened, run)).toEqual(saved);
    expect(await reopened.read("run", undefined, reopened.auth, run, { chat, session, generation: "next" }))
      .toMatchObject({ runs: [], rows: [], watermarks: [], gaps: [{ reason: "unknown" }] });
    expect(reopened.model.requests).toHaveLength(0);
  } finally {
    port.record = record;
    port.stream = stream;
    await m.close();
  }
});

test("a lost live offset hides the enrolled label while the committed stream remains recoverable", async () => {
  const m = await fixture(true);
  const port = m.turns.env.trace;
  const stream = port.stream!;
  try {
    // Displace the first delivery on the existing relay only. The writer
    // commits the original data and the board never consumes it a second time.
    const lost = Promise.withResolvers<{ agent: string; call: number; attempt: number }>();
    port.stream = piece => {
      port.stream = stream;
      if (piece.text === undefined) throw Error("missing text");
      stream({ ...piece, textAt: 10 });
      lost.resolve({ agent: piece.agent, call: piece.call, attempt: piece.attempt });
    };
    const { posted } = await m.post();
    try {
      const call = await Promise.race([lost.promise, posted.then(() => { throw Error("premature"); })]);
      const page = await m.read("chat");
      expect(page).toMatchObject({ rows: [], runs: [], watermarks: [], gaps: [{ reason: "unavailable" }] });
      expect(JSON.stringify(page)).not.toContain(m.state.enrolled!.run);
      expect(JSON.stringify(page)).not.toContain(session);
      const { run } = m.state.enrolled!;
      const slice = { ...call, chat, session, generation, field: "text", from: 0, to: 1 };
      const recover = () => m.read("stream", undefined, m.auth, run, slice);
      // Stock may still have this first piece queued. A reader cannot
      // manufacture a span from the relay or force the writer to flush.
      const first = await recover();
      const saved = { ...call, run, generation, from: 0, to: 1, text: "A", missing: [] };
      if (isRecord(first) && first.unavailable === "unknown") {
        expect(first).toMatchObject({ ...call, run, generation, from: 0, to: 0, missing: [] });
        expect(first.text).toBeUndefined();
      } else expect(first).toMatchObject(saved);
      m.hold.open();
      await posted;
      expect(await recover()).toMatchObject(saved);
    } finally {
      if (!m.hold.isOpen) {
        m.hold.open();
        await posted;
      }
    }
    await history(m, m.state.enrolled!.run);
    expect(m.app.db.query("SELECT through FROM trace_projection WHERE user = ?").get(OWNER)).toBeNull();
  } finally {
    port.stream = stream;
    await m.close();
  }
});
